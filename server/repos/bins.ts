/**
 * Bins: the durable mission a worker is handed, and who owns it right now.
 *
 * This module is Step 5's queue repository one level up, and deliberately so.
 * The claim is the same compare-and-swap on a generation number, the fence is
 * the same generation carried in every guarded `UPDATE`, and an expired lease
 * is claimable work for the same reason — recovery must not depend on any
 * process staying alive.
 *
 * What is different is *what* is being owned. A work item is one unit of doing;
 * a bin is one complete idea, with a manifest that fully specifies it and a
 * contract that decides whether it was finished. A worker leases the bin, then
 * drains the bin's own work items through the machinery that already existed.
 *
 * Two rules are worth stating here because every function below depends on
 * them and neither is visible from any single one:
 *
 *   1. **The bin is read from the lease, never from the request.** A worker
 *      checking in names nothing. What it is given comes out of a swap the
 *      server performed. So there is no argument anywhere in this file by which
 *      a caller could reach a bin it does not own.
 *
 *   2. **`worker_id` comes from the authenticated principal.** Never from a
 *      body field. A worker saying it is a worker is not evidence that it is
 *      that worker.
 */
import { createHash } from 'node:crypto';
import { getDb } from '../db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../domain/systemCommercialScope.ts';
import type { SqlParam } from '../db/types.ts';
import { newId, nowIso, parseJson, retryAtWithin, toJson } from './util.ts';
import { bindRoutineWorker, getRoutine, recordRoutineCheckIn, recordWorkerSession } from './fleet.ts';
import { normalizeSessionRef, sameProviderSession, sessionSpellings } from '../domain/sessionRef.ts';
import { contractLeaseFloorMs } from '../domain/binLease.ts';
import { classifyBinPurpose, ownerDirectedGoalIdsSql as ownerDirectedGoalIdsFromRows, type PurposeDecision } from '../domain/binPurpose.ts';
import { goalLinksLiveSql, goalPacketIdsSql, LIVE_GOAL_IDS_SQL, liveGoalPacketIdsSql } from '../services/goals/goalWork.ts';

export { liveGoalPacketIdsSql };
import { repositoryIdOf } from '../services/bins/routing.ts';
import { observeConnectorArrival } from '../services/fleet/connectorBinding.ts';
import { chargesToAuth, connectorHealth } from '../services/fleet/connectorHealth.ts';
import type { BinConfinement } from './workQueue.ts';
import type {
  Bin,
  BinDispatch,
  CapacityEvidence,
  BinDispatchRow,
  BinDispatchState,
  BinEvent,
  BinEventRow,
  BinManifest,
  BinRow,
  BinState,
  BinUnitResult,
  BinUnitResultRow,
  CompletionContract,
} from '../domain/types.ts';

/**
 * Brain's clock, never a worker's.
 *
 * The same assumption `queueNow` documents: instances agree on the time to far
 * less than a lease duration, and if they ever do not, the failure is a lease
 * reclaimed early or late rather than a lease with two owners — because
 * ownership is decided by the generation swap and not by the clock.
 */
/** A stable id for a fact, so two callers naming the same fact collide. */
function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function binNow(): string {
  return nowIso();
}

function plusMs(from: string, ms: number): string {
  return new Date(new Date(from).getTime() + ms).toISOString();
}

/* ------------------------------------------------------------------------- */
/* Bounds                                                                     */
/* ------------------------------------------------------------------------- */

export const MIN_BIN_LEASE_MS = 30_000;
export const MAX_BIN_LEASE_MS = 4 * 60 * 60 * 1000;
/**
 * Fifteen minutes.
 *
 * Long enough that a worker doing real research is not fighting its own lease
 * between heartbeats, short enough that a session which died silently is
 * recoverable inside one activation rather than at the end of the day. The
 * acceptance run measures whether it is right; this is the starting point, not
 * a conclusion.
 */
export const DEFAULT_BIN_LEASE_MS = 15 * 60 * 1000;

export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_CHECKPOINT_BYTES = 8 * 1024;
/*
 * How much one unit's answer may be.
 *
 * 4 000 was right for the only thing that submitted one when it was written — a
 * research unit's short answer — and wrong for a factory plan, which is a
 * decomposition of an objective into units each carrying an objective, acceptance
 * statements, owned paths and verification commands. A realistic three-unit plan
 * is several times that, so in production the value was silently cut mid-JSON and
 * Brain then told the worker "no plan was submitted … or it was not valid JSON"
 * — true of what was stored and useless about why. The worker re-submitted the
 * same correct plan until the bin ran out of attempts.
 *
 * Raised, and still bounded well inside `MAX_REQUEST_BYTES`, so a value this large
 * can actually arrive. What matters more than the number is the sentence below it.
 */
export const MAX_UNIT_VALUE_CHARS = 64_000;
export const MAX_REASON_CHARS = 2_000;

export function clampBinLeaseMs(ms: number | undefined): number {
  if (!Number.isFinite(ms ?? NaN)) return DEFAULT_BIN_LEASE_MS;
  return Math.min(MAX_BIN_LEASE_MS, Math.max(MIN_BIN_LEASE_MS, Math.floor(ms as number)));
}

function bounded(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/* ------------------------------------------------------------------------- */
/* Mapping                                                                    */
/* ------------------------------------------------------------------------- */

const EMPTY_MANIFEST: BinManifest = {
  objective: '',
  why: '',
  lineage: { projectId: '', layerId: null, goal: null, orchestrationId: null },
  units: [],
  acceptableSources: [],
  excludedSources: [],
  evidence: [],
  outputs: [],
  authorizedActions: [],
  prohibitedActions: [],
  budgetUnits: null,
  retry: { maxAttempts: 3, backoffSeconds: 60 },
  stoppingConditions: [],
};

export function mapBin(row: BinRow): Bin {
  return {
    id: row.id,
    projectId: row.project_id,
    layerId: row.layer_id,
    kind: row.kind,
    title: row.title,
    objective: row.objective,
    rationale: row.rationale,
    manifest: parseJson<BinManifest>(row.manifest, EMPTY_MANIFEST),
    completionContract: row.completion_contract as CompletionContract,
    contractVersion: row.contract_version,
    state: row.state as BinState,
    priority: row.priority,
    orchestrationId: row.orchestration_id,
    budgetUnits: row.budget_units,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    dispatchNotBefore: row.dispatch_not_before ?? null,
    heldByWorkstreamId: row.held_by_workstream_id ?? null,
    goalId: row.goal_id ?? null,
    heldReason: row.held_reason ?? null,
    leaseGeneration: row.lease_generation,
    leaseId: row.lease_id,
    workerId: row.worker_id,
    leaseCredentialId: row.lease_credential_id,
    leaseSessionRef: row.lease_session_ref,
    leasedAt: row.leased_at,
    heartbeatAt: row.heartbeat_at,
    leaseExpiresAt: row.lease_expires_at,
    leaseRenewals: row.lease_renewals,
    checkpoint: row.checkpoint ? parseJson<Record<string, unknown>>(row.checkpoint, {}) : null,
    checkpointAt: row.checkpoint_at,
    terminalReason: row.terminal_reason,
    // Migration 026 added both columns; nothing read them through a type until
    // Step 12A, and the router reached one of them through a cast. A cast is
    // not a mapping: it asserts a shape rather than reading one, so a bin that
    // declared a capability routed as if it had declared none.
    requiredCapabilities: parseJson<string[]>(row.required_capabilities ?? '[]', []),
    workloadClass: row.workload_class,
    pinnedRoutineId: row.pinned_routine_id ?? null,
    lastRefusal: row.last_refusal,
    refusalCount: row.refusal_count,
    createdByType: row.created_by_type,
    createdById: row.created_by_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    readyAt: row.ready_at,
    completedAt: row.completed_at,
    factoryCampaignId: row.factory_campaign_id ?? null,
    purpose: (row.purpose ?? null) as Bin['purpose'],
    purposeBasis: row.purpose_basis ?? null,
  };
}

export function mapBinDispatch(row: BinDispatchRow): BinDispatch {
  return {
    id: row.id,
    binId: row.bin_id,
    leaseGeneration: row.lease_generation,
    state: row.state as BinDispatchState,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    nextAttemptAt: row.next_attempt_at,
    routineRef: row.routine_ref,
    routineVersion: row.routine_version,
    fireEventId: row.fire_event_id,
    sessionRef: row.session_ref,
    lastErrorKind: row.last_error_kind,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sentAt: row.sent_at,
  };
}

export function mapBinUnitResult(row: BinUnitResultRow): BinUnitResult {
  return {
    id: row.id,
    binId: row.bin_id,
    unitKey: row.unit_key,
    workItemId: row.work_item_id,
    value: row.value,
    contentHash: row.content_hash,
    leaseId: row.lease_id,
    leaseGeneration: row.lease_generation,
    submittedBy: row.submitted_by,
    createdAt: row.created_at,
  };
}

export function mapBinEvent(row: BinEventRow): BinEvent {
  return {
    id: row.id,
    eventType: row.event_type,
    at: row.at,
    binId: row.bin_id,
    projectId: row.project_id,
    layerId: row.layer_id,
    orchestrationId: row.orchestration_id,
    workItemId: row.work_item_id,
    workerId: row.worker_id,
    sessionRef: row.session_ref,
    routineRef: row.routine_ref,
    routineVersion: row.routine_version,
    fireEventId: row.fire_event_id,
    provider: row.provider,
    leaseId: row.lease_id,
    leaseGeneration: row.lease_generation,
    attempt: row.attempt,
    durationMs: row.duration_ms,
    measures: parseJson<Record<string, unknown>>(row.measures, {}),
    outcome: row.outcome,
    reason: row.reason,
    isProxy: row.is_proxy === 1,
    accountId: row.account_id,
    routineId: row.routine_id,
    evidenceClass: row.evidence_class,
    workloadClass: row.workload_class,
  };
}

/* ------------------------------------------------------------------------- */
/* Telemetry                                                                  */
/* ------------------------------------------------------------------------- */

export interface RecordBinEventInput {
  eventType: string;
  binId?: string | null;
  projectId?: string | null;
  layerId?: string | null;
  orchestrationId?: string | null;
  workItemId?: string | null;
  workerId?: string | null;
  sessionRef?: string | null;
  routineRef?: string | null;
  routineVersion?: string | null;
  fireEventId?: string | null;
  provider?: string | null;
  leaseId?: string | null;
  leaseGeneration?: number | null;
  attempt?: number | null;
  durationMs?: number | null;
  measures?: Record<string, unknown>;
  outcome?: string | null;
  reason?: string | null;
  isProxy?: boolean;
  /* Step 11 attribution. Which surface the event belongs to, and what kind of
   * fact it is — see `CAPACITY_EVIDENCE`. All nullable: most Step 10 events
   * belong to a bin rather than to a surface, and an event with no capacity
   * meaning has no evidence class rather than a defaulted one. */
  accountId?: string | null;
  routineId?: string | null;
  evidenceClass?: CapacityEvidence | null;
  workloadClass?: string | null;
}

/**
 * One raw observation, appended.
 *
 * Step 11 is not being built here. These rows are the facts it will need and
 * which cannot be reconstructed afterwards from application logs, so they are
 * written at the moment the thing happens rather than derived later from
 * something that survived.
 *
 * Never throws. A telemetry write that could fail an operation would make the
 * measurement change the thing being measured, and losing one observation is a
 * far smaller loss than failing a bin because a counter would not insert.
 */
export async function recordBinEvent(input: RecordBinEventInput): Promise<void> {
  try {
    await getDb().run(
      `INSERT INTO bin_events (id, event_type, at, bin_id, project_id, layer_id,
         orchestration_id, work_item_id, worker_id, session_ref, routine_ref, routine_version,
         fire_event_id, provider, lease_id, lease_generation, attempt, duration_ms,
         measures, outcome, reason, is_proxy, account_id, routine_id, evidence_class,
         workload_class)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId('bev'),
        input.eventType,
        binNow(),
        input.binId ?? null,
        input.projectId ?? null,
        input.layerId ?? null,
        input.orchestrationId ?? null,
        input.workItemId ?? null,
        input.workerId ?? null,
        input.sessionRef ?? null,
        input.routineRef ?? null,
        input.routineVersion ?? null,
        input.fireEventId ?? null,
        input.provider ?? null,
        input.leaseId ?? null,
        input.leaseGeneration ?? null,
        input.attempt ?? null,
        input.durationMs ?? null,
        toJson(input.measures ?? {}),
        bounded(input.outcome, 200),
        bounded(input.reason, MAX_REASON_CHARS),
        input.isProxy ? 1 : 0,
        input.accountId ?? null,
        input.routineId ?? null,
        input.evidenceClass ?? null,
        input.workloadClass ?? null,
      ],
    );
  } catch {
    // Deliberately swallowed. See the note above.
  }
}

export async function listBinEvents(binId: string, limit = 500): Promise<BinEvent[]> {
  const rows = await getDb().all<BinEventRow>(
    `SELECT * FROM bin_events WHERE bin_id = ? ORDER BY at, rowid LIMIT ?`,
    [binId, Math.min(5000, Math.max(1, limit))],
  );
  return rows.map(mapBinEvent);
}

/**
 * The item leases a bin lease took, read from its own claim events.
 *
 * A handback gives back exactly these and nothing else: a packet's untagged
 * items are reachable from every bin built for it, and one worker id serves
 * several accounts, so "leased by this worker, reachable from this bin" names
 * other sessions' work too.
 */
export async function itemLeasesClaimedUnder(binId: string, binLeaseId: string): Promise<Set<string>> {
  const rows = await getDb().all<{ measures: string | null }>(
    `SELECT measures FROM bin_events
      WHERE bin_id = ? AND event_type = 'BIN_ITEM_CLAIMED' AND lease_id = ?`,
    [binId, binLeaseId],
  );
  const out = new Set<string>();
  for (const row of rows) {
    const id = parseJson<Record<string, unknown>>(row.measures, {}).itemLeaseId;
    if (typeof id === 'string' && id) out.add(id);
  }
  return out;
}

export async function countBinEvents(binId: string, eventType: string): Promise<number> {
  const row = await getDb().get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM bin_events WHERE bin_id = ? AND event_type = ?`,
    [binId, eventType],
  );
  return Number(row?.n ?? 0);
}

/* ------------------------------------------------------------------------- */
/* Reading                                                                    */
/* ------------------------------------------------------------------------- */

export async function getBin(id: string): Promise<Bin | null> {
  const row = await getDb().get<BinRow>(`SELECT * FROM bins WHERE id = ?`, [id]);
  return row ? mapBin(row) : null;
}

/**
 * The routing and state columns of a bin, without its manifest, objective,
 * rationale or checkpoint.
 *
 * Hot loops — the dispatch tick, the reconcile pass — read a page of bins every
 * few seconds and use only these. A full row is several kilobytes, almost all
 * of it the manifest, and reading it hundreds of times a minute to look at the
 * state column was measured as a large share of database egress. A caller that
 * needs more reads the one bin it chose with `getBin`.
 */
export interface BinHead {
  id: string;
  projectId: string;
  state: BinState;
  leaseGeneration: number;
  leaseExpiresAt: string | null;
  attemptCount: number;
  maxAttempts: number;
  completionContract: CompletionContract;
  orchestrationId: string | null;
}

const BIN_HEAD_COLUMNS =
  'id, project_id, state, lease_generation, lease_expires_at, attempt_count, max_attempts, ' +
  'completion_contract, orchestration_id';

function mapBinHead(row: BinRow): BinHead {
  return {
    id: row.id,
    projectId: row.project_id,
    state: row.state as BinState,
    leaseGeneration: row.lease_generation,
    leaseExpiresAt: row.lease_expires_at,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    completionContract: row.completion_contract as CompletionContract,
    orchestrationId: row.orchestration_id,
  };
}

/** `listBins`, reading only the head columns. Same filter, same order. */
export async function listBinHeads(filter: {
  projectId?: string;
  states?: BinState[];
  limit?: number;
  /**
   * Only bins whose attempts are spent. A page of 500 in priority order once
   * hid two exhausted Factory bins behind 500 READY research bins, so the
   * reconcile pass never saw them and their campaigns waited for ten hours.
   */
  exhausted?: boolean;
}): Promise<BinHead[]> {
  const clauses: string[] = [];
  const params: SqlParam[] = [];
  if (filter.projectId) {
    clauses.push('project_id = ?');
    params.push(filter.projectId);
  }
  if (filter.states && filter.states.length > 0) {
    clauses.push(`state IN (${filter.states.map(() => '?').join(', ')})`);
    params.push(...filter.states);
  }
  if (filter.exhausted) clauses.push('attempt_count >= max_attempts');
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(Math.min(500, Math.max(1, filter.limit ?? 100)));
  const rows = await getDb().all<BinRow>(
    `SELECT ${BIN_HEAD_COLUMNS} FROM bins ${where} ORDER BY priority DESC, created_at, rowid LIMIT ?`,
    params,
  );
  return rows.map(mapBinHead);
}

/** One bin's head, re-read: the race check a hot loop makes before acting. */
export async function getBinHead(id: string): Promise<BinHead | null> {
  const row = await getDb().get<BinRow>(`SELECT ${BIN_HEAD_COLUMNS} FROM bins WHERE id = ?`, [id]);
  return row ? mapBinHead(row) : null;
}

export async function listBins(filter: {
  projectId?: string;
  states?: BinState[];
  limit?: number;
  /** Only bins whose kind starts with this, e.g. `FACTORY_`; filtered before the limit. */
  kindPrefix?: string;
}): Promise<Bin[]> {
  const clauses: string[] = [];
  const params: SqlParam[] = [];
  if (filter.projectId) {
    clauses.push('project_id = ?');
    params.push(filter.projectId);
  }
  if (filter.states && filter.states.length > 0) {
    clauses.push(`state IN (${filter.states.map(() => '?').join(', ')})`);
    params.push(...filter.states);
  }
  if (filter.kindPrefix) {
    clauses.push('substr(kind, 1, ?) = ?');
    params.push(filter.kindPrefix.length, filter.kindPrefix);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(Math.min(500, Math.max(1, filter.limit ?? 100)));
  const rows = await getDb().all<BinRow>(
    `SELECT * FROM bins ${where} ORDER BY priority DESC, created_at, rowid LIMIT ?`,
    params,
  );
  return rows.map(mapBin);
}

/**
 * The bin this worker currently holds, if any.
 *
 * Used to confine `brain_claim_work`: a worker inside a bin must not be able to
 * reach into the wider queue, and the confinement has to be derived from the
 * server's own rows rather than from the worker remembering to stay put.
 *
 * A worker can hold at most one bin because assignment leases exactly one, so
 * the first row is the answer rather than an arbitrary pick.
 */
export async function activeBinForWorker(workerId: string): Promise<Bin | null> {
  const row = await getDb().get<BinRow>(
    `SELECT * FROM bins WHERE state = 'LEASED' AND worker_id = ? AND lease_expires_at > ?
      ORDER BY leased_at DESC LIMIT 1`,
    [workerId, binNow()],
  );
  return row ? mapBin(row) : null;
}

/**
 * What a worker holding this bin may claim from the queue.
 *
 * A bin naming an orchestration is a lease on that packet, so its worker may
 * take the packet's queued work — which is where research work actually lives,
 * because `advancePacket` creates it knowing nothing about bins. A bin naming
 * none confines to the items tagged with it, exactly as before.
 */
export function confinementFor(bin: Bin): BinConfinement {
  return { id: bin.id, orchestrationId: bin.orchestrationId };
}

/**
 * The bin a named creator made, if it is still there.
 *
 * Exact where `binForOrchestration` is not: a packet can have more than one bin
 * over its life — the spent one a finished round used and the one a reopened
 * round needs — and a `SELECT` with no `ORDER BY` over two rows returns
 * whichever the backend feels like. A creator id is unique to the operation
 * that made it, so this answers about *that* bin or about none.
 */
export async function binByCreator(createdById: string): Promise<Bin | null> {
  const row = await getDb().get<BinRow>(
    `SELECT * FROM bins WHERE created_by_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
    [createdById],
  );
  return row ? mapBin(row) : null;
}

/**
 * The bin this packet can still be sent for, or the last one it had.
 *
 * The paragraph above `binByCreator` names this function's defect and left it
 * standing: a `SELECT` with no `ORDER BY` returns whichever row the backend
 * feels like, and a packet has more than one bin as soon as a round is
 * reopened. Production showed both costs within the hour —
 * `orc_abab7d7130d545eaa1a1` had a live `LEASED` bin doing its replacement
 * PRIMARY review while `packet-report` picked the spent one and printed
 * **"nothing can be sent for this packet"**. A warning that cries wolf is worse
 * than no warning: it teaches a reader to stop believing the one place that
 * tells them a packet is genuinely stranded. `creditPacketProgress` had the
 * quieter half of it, refunding an attempt to whichever bin came back rather
 * than the one doing the work.
 *
 * So the order is the answer: a bin that can still deliver first, then the
 * newest. `NEEDS_HUMAN` sits with the terminal states here because
 * `DISPATCHABLE_SQL` does not offer it either — for *can this packet be sent
 * for*, a bin out of attempts is as spent as a finished one.
 *
 * The `CASE` is sayable in both dialects, and the tiebreak is `created_at` and
 * `id` rather than `rowid`, which is the rule this repository has been caught
 * by three times.
 */
export async function binForOrchestration(orchestrationId: string): Promise<Bin | null> {
  const row = await getDb().get<BinRow>(
    `SELECT * FROM bins WHERE orchestration_id = ?
      ORDER BY CASE WHEN state IN ('COMPLETE','FAILED','CANCELLED','NEEDS_HUMAN') THEN 1 ELSE 0 END,
               created_at DESC, id DESC
      LIMIT 1`,
    [orchestrationId],
  );
  return row ? mapBin(row) : null;
}

/* ------------------------------------------------------------------------- */
/* Authoring                                                                  */
/* ------------------------------------------------------------------------- */

export interface CreateBinInput {
  projectId: string;
  layerId?: string | null;
  kind: string;
  title: string;
  objective: string;
  rationale?: string | null;
  manifest: BinManifest;
  completionContract: CompletionContract;
  contractVersion?: number;
  priority?: number;
  orchestrationId?: string | null;
  budgetUnits?: number | null;
  maxAttempts?: number;
  createdByType: string;
  createdById?: string | null;
  /**
   * Capability tags a Routine must carry to be eligible for this bin, and the
   * class of work it is. Both reach `fleet_routines.capabilities` in the router
   * and `bin_events.workload_class` in the capacity ledger; a bin that names a
   * capability nothing in the fleet has parks truthfully rather than being
   * handed to a surface that cannot do it.
   */
  requiredCapabilities?: string[];
  workloadClass?: string | null;
  /**
   * The one Routine this bin may be fired at, for a surface probe.
   *
   * Restrictive only and never widening: the pinned Routine still has to clear
   * state, project, family, repository, capability, rate limit and target, and
   * admission is still decided on the authenticated worker. Its whole purpose is
   * that a pool of interchangeable surfaces can be proved one member at a time —
   * see `067_routine_pin.sql`.
   */
  pinnedRoutineId?: string | null;
  /**
   * The factory campaign this bin serves, for a bin that is software work.
   *
   * Its own field rather than `orchestrationId`, which already means a research
   * packet: one column carrying two meanings makes every query about either
   * ambiguous, and the one nobody reads is the one that drifts.
   */
  factoryCampaignId?: string | null;
  /** The goal the bin serves (a one-goal planning bin); admits it under the owner's §118 exception when the goal is owner-directed. */
  goalId?: string | null;
  /** Author it already dispatchable. Used by every caller that has finished planning. */
  ready?: boolean;
}

export class ManifestTooLarge extends Error {
  constructor(public readonly bytes: number) {
    super(`The manifest is ${bytes} bytes; the limit is ${MAX_MANIFEST_BYTES}.`);
  }
}

/**
 * The purpose a bin is born with, from its own input and its project's row.
 * Exported for the retag pass, which asks the same question of an existing bin.
 */
export async function purposeFor(input: {
  projectId: string;
  kind: string;
  workloadClass?: string | null;
  completionContract?: string | null;
  title: string;
  objective: string;
  rationale?: string | null;
  manifest: Partial<BinManifest> | null | undefined;
}): Promise<PurposeDecision> {
  const project = await getDb().get<{ slug: string; purpose: string }>(
    'SELECT slug, purpose FROM projects WHERE id = ?',
    [input.projectId],
  );
  const manifest = (input.manifest ?? {}) as Partial<BinManifest>;
  return classifyBinPurpose({
    kind: input.kind,
    workloadClass: input.workloadClass ?? null,
    completionContract: input.completionContract ?? null,
    title: input.title,
    objective: input.objective,
    rationale: input.rationale ?? null,
    goal: typeof manifest.lineage?.goal === 'string' ? manifest.lineage.goal : null,
    repositoryId: repositoryIdOf({ manifest: manifest as BinManifest }),
    project: project ?? null,
  });
}

async function purposeForNewBin(input: CreateBinInput): Promise<PurposeDecision> {
  return purposeFor({
    projectId: input.projectId,
    kind: input.kind,
    workloadClass: input.workloadClass ?? null,
    completionContract: input.completionContract,
    title: input.title,
    objective: input.objective,
    rationale: input.rationale ?? null,
    manifest: input.manifest,
  });
}

export async function createBin(input: CreateBinInput): Promise<Bin> {
  const manifest = toJson(input.manifest);
  const bytes = Buffer.byteLength(manifest, 'utf8');
  if (bytes > MAX_MANIFEST_BYTES) throw new ManifestTooLarge(bytes);

  const id = newId('bin');
  const at = binNow();
  const ready = input.ready === true;
  // What the bin is for, decided here and only here (§84): at creation, from
  // the rows that created it, never at check-in from what a worker sent.
  const purpose = await purposeForNewBin(input);
  await getDb().run(
    `INSERT INTO bins (id, project_id, layer_id, kind, title, objective, rationale, manifest,
       completion_contract, contract_version, state, priority, orchestration_id, budget_units,
       attempt_count, max_attempts, lease_generation, lease_id, worker_id, lease_credential_id,
       lease_session_ref, leased_at, heartbeat_at, lease_expires_at, lease_renewals,
       checkpoint, checkpoint_at, terminal_reason, last_refusal, refusal_count,
       required_capabilities, workload_class, pinned_routine_id, factory_campaign_id,
       created_by_type, created_by_id, created_at, updated_at, ready_at, completed_at,
       purpose, purpose_basis, goal_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, NULL, NULL, NULL,
             NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, 0,
             ?, ?, ?, ?,
             ?, ?, ?, ?, ?, NULL,
             ?, ?, ?)`,
    [
      id,
      input.projectId,
      input.layerId ?? null,
      input.kind,
      input.title,
      input.objective,
      input.rationale ?? null,
      manifest,
      input.completionContract,
      Math.max(1, input.contractVersion ?? 1),
      ready ? 'READY' : 'DRAFT',
      Math.min(9, Math.max(0, input.priority ?? 5)),
      input.orchestrationId ?? null,
      input.budgetUnits ?? null,
      Math.max(1, input.maxAttempts ?? 3),
      toJson(input.requiredCapabilities ?? []),
      input.workloadClass ?? null,
      /*
       * Written by Brain, from a Routine an operator named, and by nothing a
       * caller sent. It only ever narrows the candidate list — see
       * `067_routine_pin.sql`.
       */
      input.pinnedRoutineId ?? null,
      input.factoryCampaignId ?? null,
      input.createdByType,
      input.createdById ?? null,
      at,
      at,
      ready ? at : null,
      purpose.purpose,
      purpose.basis,
      input.goalId ?? null,
    ],
  );
  const created = await getBin(id);
  if (!created) throw new Error('The bin disappeared immediately after being written.');
  await recordBinEvent({
    eventType: ready ? 'BIN_READY' : 'BIN_CREATED',
    binId: id,
    projectId: input.projectId,
    layerId: input.layerId ?? null,
    orchestrationId: input.orchestrationId ?? null,
    measures: { units: input.manifest.units.length, priority: created.priority },
    outcome: created.state,
  });
  return created;
}

/**
 * Give a bin more assignments, because a platform fault spent the ones it had.
 *
 * An attempt is an assignment (see `assignNextBin`), which is right: a worker
 * that died still cost the bin a go at it. But that accounting assumes the
 * attempts were spent *on the work*. When Brain itself handed a worker a bin it
 * had made undrainable, the budget records a fault in Brain, and letting it
 * exhaust would retire a live packet for a reason that is not about the packet.
 *
 * So this is deliberately narrow, and each restriction is load-bearing:
 *
 *   - It **raises the ceiling and never resets the count**. §5: the failed
 *     attempts stay in the history where a reader can see them.
 *   - It **only ever raises**. A call that would lower the ceiling changes
 *     nothing, so it cannot be used to strand a bin.
 *   - It **refuses a terminal bin**, matching on the states that are still
 *     live, so a finished bin cannot be quietly reopened by widening a number.
 *   - It **records why**, as an ordinary bin event. An operator action with no
 *     audit row is invariant 3 again.
 */
export async function regrantBinAttempts(input: {
  binId: string;
  maxAttempts: number;
  reason: string;
}): Promise<{ bin: Bin | null; raised: boolean }> {
  const at = binNow();
  const result = await getDb().run(
    `UPDATE bins SET max_attempts = ?, updated_at = ?
      WHERE id = ? AND max_attempts < ?
        AND state IN ('DRAFT', 'READY', 'LEASED', 'NEEDS_HUMAN')`,
    [input.maxAttempts, at, input.binId, input.maxAttempts],
  );
  const bin = await getBin(input.binId);
  if (result.changes === 1 && bin) {
    await recordBinEvent({
      eventType: 'BIN_ATTEMPTS_REGRANTED',
      binId: bin.id,
      projectId: bin.projectId,
      orchestrationId: bin.orchestrationId,
      leaseGeneration: bin.leaseGeneration,
      attempt: bin.attemptCount,
      measures: { maxAttempts: bin.maxAttempts },
      outcome: 'REGRANTED',
      reason: input.reason,
    });
  }
  return { bin, raised: result.changes === 1 };
}

/**
 * An assignment that produced work is credited back.
 *
 * ---------------------------------------------------------------------------
 * What the attempt budget is actually for
 * ---------------------------------------------------------------------------
 *
 * `isDispatchable` says it in its own comment: a bin out of attempts must not
 * earn an activation, because "firing at it spends the routine's limited budget
 * to start a worker that will be handed nothing." The budget exists to stop
 * Brain bouncing workers off work that is not moving. It was never meant to
 * measure how *long* a piece of work legitimately is.
 *
 * For a research packet those are wildly different numbers, and the difference
 * is not incidental — it is forced by another rule in this same codebase.
 * `auditEligibility` requires the three audit roles to run in three distinct
 * sessions, so a packet cannot finish in fewer than three activations after its
 * research is done, however well everything goes. A packet that also has a
 * fragment, a verification and a synthesis needs six at the very least, and a
 * repaired or multi-fragment one needs many more. `step10.ts`'s regrant command
 * had already written this down — "a long research packet is inherently many
 * assignments: four fragments, their verifications, a synthesis and three audit
 * roles" — and raised a real bin's ceiling to 100 for exactly that reason,
 * while `launch()` went on creating Russell's mission bins with five.
 *
 * Production found it, as a silent stall rather than a refusal:
 * `bin_75bea12e15534ba4b93f` reached `5/5` having filed its document and
 * completed the primary audit, with the adversarial and judge roles still
 * queued and claimable. Nothing was wrong with the packet, nothing was retried,
 * nothing escalated, and no further activation could ever be fired at it.
 *
 * ---------------------------------------------------------------------------
 * So the budget counts assignments that achieved nothing
 * ---------------------------------------------------------------------------
 *
 * One credit per completed work item, which turns `attempt_count` from a
 * lifetime allowance into a stall counter: five *consecutive* fruitless
 * assignments still exhaust a bin, and a bin that is visibly progressing is
 * never retired for the length of its own work. A larger constant would only
 * move the number at which the same silent stall happens.
 *
 * Exactly once, and the arbiter is the database rather than a read. The event
 * id is derived from the bin and the item, so every equivalent caller — a
 * replayed completion, a second observer, a boot sweep re-deriving the same
 * facts from rows — collides on the primary key and credits nothing. That is
 * §20's `INSERT ... ON CONFLICT DO NOTHING` at a smaller scale and for the
 * identical reason: a `SELECT` first would leave a window, and the window is
 * where the duplicate lives.
 *
 * It can never credit more than was spent: an attempt is only ever added by an
 * assignment, a completed item required one, and the decrement floors at zero.
 */
export async function creditBinAttempt(input: {
  binId: string;
  /** What was achieved. One credit per key, for the life of the bin. */
  key: string;
  orchestrationId?: string | null;
  workItemId?: string | null;
  /**
   * Why the attempt is being given back, in Brain's own words.
   *
   * There are two reasons and they are different facts: an assignment that
   * completed a work item achieved something, and an assignment Brain refused
   * itself never got the chance to. Recording them identically would leave the
   * ledger unable to say which.
   */
  reason?: string;
}): Promise<boolean> {
  const id = `bev_credit_${sha256Hex(`${input.binId}\u0000${input.key}`).slice(0, 32)}`;
  const at = binNow();
  let inserted: number;
  try {
    const result = await getDb().run(
      `INSERT INTO bin_events (id, event_type, at, bin_id, orchestration_id, work_item_id,
         measures, outcome, reason, is_proxy)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT DO NOTHING`,
      [
        id,
        'BIN_ATTEMPT_CREDITED',
        at,
        input.binId,
        input.orchestrationId ?? null,
        input.workItemId ?? null,
        toJson({ key: input.key }),
        'CREDITED',
        input.reason ??
          'An assignment that completed a work item is not an assignment that achieved nothing.',
      ],
    );
    inserted = result.changes;
  } catch {
    // A telemetry table must never fail the work it observes. Nothing is
    // credited, which is the safe direction: the bin keeps the attempt.
    return false;
  }
  if (inserted !== 1) return false;
  const updated = await getDb().run(
    `UPDATE bins SET attempt_count = attempt_count - 1, updated_at = ?
      WHERE id = ? AND attempt_count > 0`,
    [at, input.binId],
  );
  return updated.changes === 1;
}

/**
 * Of these bins, the ones `creditRefusedAssignments` would find anything to
 * consider for — one statement for the page instead of one per bin.
 */
export async function binsWithWithheldUnclaimed(binIds: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let start = 0; start < binIds.length; start += 500) {
    const slice = binIds.slice(start, start + 500);
    if (slice.length === 0) continue;
    const rows = await getDb().all<{ bin_id: string }>(
      `SELECT DISTINCT w.bin_id AS bin_id
         FROM bin_events w
        WHERE w.bin_id IN (${slice.map(() => '?').join(', ')})
          AND w.event_type = 'BIN_ITEM_WITHHELD'
          AND w.outcome = 'REFUSED_BY_ADMISSION'
          AND w.lease_generation IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM bin_events c
             WHERE c.bin_id = w.bin_id
               AND c.event_type = 'BIN_ITEM_CLAIMED'
               AND c.lease_generation = w.lease_generation
          )`,
      slice,
    );
    for (const row of rows) found.add(row.bin_id);
  }
  return found;
}

/**
 * Give back the attempts that were charged for assignments Brain refused.
 *
 * The forward fix stops this happening: `assignNextBin` asks the admission hook
 * before the swap that charges the attempt, so a refused session is skipped for
 * free. This is the same rule applied backwards, to bins that were charged
 * before it existed — and it is derived entirely from `bin_events`, which is
 * append-only, so nothing is reset, rewritten or deleted.
 *
 * An assignment qualifies when its generation recorded a `BIN_ITEM_WITHHELD`
 * refused by admission and recorded no `BIN_ITEM_CLAIMED`. That is precisely
 * "the worker arrived, Brain handed it nothing, and it was Brain's own guard
 * that said no" — the seventy-one in production. A generation that claimed
 * something is left alone however it ended, because it did get the chance.
 *
 * Exactly once per generation, through `creditBinAttempt`'s deterministic id:
 * running it on every tick for ever credits the same assignment once.
 */
export async function creditRefusedAssignments(binId: string): Promise<number> {
  const rows = await getDb().all<{ lease_generation: number }>(
    `SELECT DISTINCT w.lease_generation AS lease_generation
       FROM bin_events w
      WHERE w.bin_id = ?
        AND w.event_type = 'BIN_ITEM_WITHHELD'
        AND w.outcome = 'REFUSED_BY_ADMISSION'
        AND w.lease_generation IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM bin_events c
           WHERE c.bin_id = w.bin_id
             AND c.event_type = 'BIN_ITEM_CLAIMED'
             AND c.lease_generation = w.lease_generation
        )`,
    [binId],
  );

  let credited = 0;
  for (const row of rows) {
    const ok = await creditBinAttempt({
      binId,
      key: `admission-refusal:${row.lease_generation}`,
      reason:
        'An assignment Brain refused itself is not an attempt the bin spent. Brain\'s own ' +
        'admission rule (audit independence or workload scope) withheld every open item from ' +
        'the session that arrived — correctly, and at no cost to the bin.',
    });
    if (ok) credited += 1;
  }
  return credited;
}

/** Why a reopen was refused, or that it happened. */
export type ReopenOutcome =
  | { ok: true; bin: Bin; previousState: string; previousGeneration: number; generation: number }
  | { ok: false; refusal: 'NOT_FOUND' | 'WRONG_STATE' | 'STALE_GENERATION' | 'NO_ATTEMPTS_LEFT'; reason: string };

/**
 * A person answers the escalation a bin raised, and the bin goes back to work.
 *
 * The state machine had no edge here, and the gap was the same shape as the one
 * `advancePacket` had: a bin escalates to `NEEDS_HUMAN` naming a condition, the
 * person resolves that condition, and nothing can act on the resolution.
 * `markBinReady` matches `DRAFT` only, and `resolveNeedsHumanBin` offers
 * `CANCELLED` or `FAILED` — so the only answers available were to destroy the
 * work. **A state that says "waiting for a person" which that person cannot
 * resolve is not waiting; it is stuck.**
 *
 * Deliberately its own statement rather than a widening of `markBinReady`.
 * That function's `DRAFT` guard is what stops two callers both believing they
 * were the transition that created dispatch intent, and adding a second state
 * to it would weaken that for every existing caller to serve one new one.
 *
 * Four properties make it safe rather than an override:
 *
 *   - **It matches exactly one source state.** `DRAFT`, `READY`, `LEASED`,
 *     `COMPLETE`, `CANCELLED` and `FAILED` all match nothing, so this can
 *     neither race a live worker nor rewrite a finished bin.
 *   - **It is a compare-and-swap on the generation**, which is §19's rule and
 *     not a special case here: a caller reasoning about generation 7 writes
 *     only if the bin is still at 7.
 *   - **It advances the generation**, so every worker that held this bin before
 *     the escalation is fenced — a late completion from one of them matches
 *     nothing, exactly as cancellation fences one.
 *   - **It requires budget.** Reopening a bin with no attempt left produces a
 *     bin nothing can assign, which is the stuck state again wearing `READY`.
 *     The refusal names the exhausted budget so the operator knows the remedy
 *     is a regrant rather than another reopen.
 *
 * Nothing is reset. `attempt_count`, the completion refusals, the unit results
 * and every event stay exactly where they are: the escalation is answered, not
 * erased. The `BIN_REOPENED` row records who answered it, why, what state it
 * came from, both generations, and the evidence they resolved it on — because
 * a reopen nobody can later explain is indistinguishable from a bin that
 * quietly un-parked itself.
 */
export async function reopenNeedsHumanBin(input: {
  binId: string;
  /** The generation the caller believes it is acting on. */
  leaseGeneration: number;
  /** Who is answering the escalation. Recorded, never inferred. */
  operator: string;
  reason: string;
  /** What the operator resolved it on — an id, a status, a run. */
  resolutionEvidence: Record<string, unknown>;
}): Promise<ReopenOutcome> {
  const before = await getBin(input.binId);
  if (!before) return { ok: false, refusal: 'NOT_FOUND', reason: `No bin ${input.binId}.` };
  if (before.state !== 'NEEDS_HUMAN') {
    return {
      ok: false,
      refusal: 'WRONG_STATE',
      reason:
        `Bin ${input.binId} is ${before.state}, not NEEDS_HUMAN. This answers an escalation and ` +
        'nothing else: a drafted, ready, leased or finished bin is not one waiting for a person.',
    };
  }
  if (before.attemptCount >= before.maxAttempts) {
    return {
      ok: false,
      refusal: 'NO_ATTEMPTS_LEFT',
      reason:
        `Bin ${input.binId} has used ${before.attemptCount} of ${before.maxAttempts} assignment ` +
        'attempts, so reopening it would produce a bin nothing can assign. Regrant its budget ' +
        'first, with the reason the budget went.',
    };
  }

  const at = binNow();
  const nextGeneration = input.leaseGeneration + 1;
  // The whole proof in one statement: the item, the generation the caller
  // reasoned about, and the one state this may act on. Never read-then-write.
  const result = await getDb().run(
    `UPDATE bins
        SET state = 'READY', ready_at = ?, updated_at = ?,
            lease_generation = lease_generation + 1,
            lease_id = NULL, worker_id = NULL, lease_expires_at = NULL,
            leased_at = NULL, heartbeat_at = NULL,
            terminal_reason = NULL, completed_at = NULL,
            -- The escalation has been answered, so the backoff that preceded it
            -- is history too. Nothing about the refusals themselves is touched.
            dispatch_not_before = NULL
      WHERE id = ? AND state = 'NEEDS_HUMAN' AND lease_generation = ?`,
    [at, at, input.binId, input.leaseGeneration],
  );
  if (result.changes !== 1) {
    return {
      ok: false,
      refusal: 'STALE_GENERATION',
      reason:
        `Bin ${input.binId} is not at generation ${input.leaseGeneration} any more, so this ` +
        'reopen was reasoning about a bin that has since moved. Read it again and decide again.',
    };
  }

  await recordBinEvent({
    eventType: 'BIN_REOPENED',
    binId: before.id,
    projectId: before.projectId,
    orchestrationId: before.orchestrationId,
    leaseGeneration: nextGeneration,
    attempt: before.attemptCount,
    outcome: 'READY',
    reason: input.reason,
    measures: {
      operator: input.operator,
      previousState: before.state,
      previousGeneration: input.leaseGeneration,
      generation: nextGeneration,
      attemptCount: before.attemptCount,
      maxAttempts: before.maxAttempts,
      resolutionEvidence: input.resolutionEvidence,
    },
  });

  const bin = (await getBin(input.binId))!;
  return {
    ok: true,
    bin,
    previousState: before.state,
    previousGeneration: input.leaseGeneration,
    generation: nextGeneration,
  };
}

/**
 * Take a bin out of service, whatever state it is in, and fence its last owner.
 *
 * The existing terminal transitions are each guarded on the one state they are
 * about: `terminateUnleasedBin` matches `READY`/`DRAFT`, `resolveNeedsHumanBin`
 * matches `NEEDS_HUMAN`, and `finishBin` needs the lease. None of them is what an
 * operator retiring obsolete work has — a bin may be `LEASED` to a session that
 * will never come back, and the operator holds no lease to prove.
 *
 * Four properties make it a retirement rather than an override, and they are the
 * same four the reopen has:
 *
 *   - **It matches only non-terminal states.** A `COMPLETE`, `CANCELLED` or
 *     `FAILED` bin matches nothing, so this can never rewrite a finished one or
 *     turn a completion into a cancellation.
 *   - **It is a compare-and-swap on the generation**, so an operator acting on a
 *     bin that has since moved writes nothing and is told to look again.
 *   - **It advances the generation**, which is what makes it win: a late
 *     completion from the session that held it matches nothing, exactly as
 *     cancellation fences one everywhere else in this file.
 *   - **It records why, with the actor.** `BIN_TERMINAL` carries both, because a
 *     bin that stopped for a reason nobody wrote down is a bin somebody will
 *     reopen by mistake.
 *
 * Nothing is deleted. The unit results, the completion refusals, the dispatch
 * rows and every event stay exactly where they are — §5 — so a retired bin is
 * still readable as the history of what was attempted.
 */
export async function retireBin(input: {
  binId: string;
  /** The generation the caller believes it is acting on. */
  leaseGeneration: number;
  operator: string;
  reason: string;
}): Promise<{ ok: boolean; refusal?: 'NOT_FOUND' | 'ALREADY_TERMINAL' | 'STALE_GENERATION'; bin?: Bin }> {
  const before = await getBin(input.binId);
  if (!before) return { ok: false, refusal: 'NOT_FOUND' };
  if (['COMPLETE', 'CANCELLED', 'FAILED'].includes(before.state)) {
    return { ok: false, refusal: 'ALREADY_TERMINAL', bin: before };
  }
  const at = binNow();
  const result = await getDb().run(
    `UPDATE bins
        SET state = 'CANCELLED', lease_generation = lease_generation + 1,
            lease_id = NULL, worker_id = NULL, lease_credential_id = NULL,
            lease_session_ref = NULL, leased_at = NULL, heartbeat_at = NULL,
            lease_expires_at = NULL, dispatch_not_before = NULL,
            terminal_reason = ?, completed_at = ?, updated_at = ?
      WHERE id = ? AND lease_generation = ?
        AND state NOT IN ('COMPLETE', 'CANCELLED', 'FAILED')`,
    [bounded(input.reason, MAX_REASON_CHARS), at, at, input.binId, input.leaseGeneration],
  );
  if (result.changes !== 1) return { ok: false, refusal: 'STALE_GENERATION', bin: before };

  await recordBinEvent({
    eventType: 'BIN_TERMINAL',
    binId: before.id,
    projectId: before.projectId,
    orchestrationId: before.orchestrationId,
    leaseGeneration: before.leaseGeneration + 1,
    attempt: before.attemptCount,
    outcome: 'CANCELLED',
    reason: input.reason,
    measures: {
      operator: input.operator,
      previousState: before.state,
      previousGeneration: before.leaseGeneration,
      retired: true,
    },
  });
  return { ok: true, bin: (await getBin(input.binId)) ?? undefined };
}

/**
 * Make a drafted bin dispatchable.
 *
 * Guarded on `DRAFT` so two callers cannot both "make it ready" and both
 * believe they were the transition that did it — which matters because the
 * transition is what creates dispatch intent.
 *
 * Deliberately still `DRAFT` only. Answering a `NEEDS_HUMAN` escalation is
 * `reopenNeedsHumanBin` above, which fences and audits; widening this one to
 * reach that state would give every existing caller a power none of them mean
 * to have.
 */
/**
 * Re-prioritize a Factory campaign's *waiting* bins (§109): READY or DRAFT,
 * never LEASED — work in progress keeps what it has, since interrupting it
 * would waste more than the reorder saves. One statement; the state guard is
 * in it, so a bin leased between the read and the write is not touched.
 */
export async function reprioritizeWaitingCampaignBins(campaignId: string, priority: number): Promise<number> {
  const bounded = Math.min(9, Math.max(0, Math.trunc(priority)));
  const result = await getDb().run(
    `UPDATE bins SET priority = ?, updated_at = ?
      WHERE factory_campaign_id = ? AND state IN ('READY', 'DRAFT') AND priority <> ?`,
    [bounded, binNow(), campaignId, bounded],
  );
  return Number(result.changes ?? 0);
}

export async function markBinReady(id: string): Promise<Bin | null> {
  const at = binNow();
  const result = await getDb().run(
    `UPDATE bins SET state = 'READY', ready_at = ?, updated_at = ? WHERE id = ? AND state = 'DRAFT'`,
    [at, at, id],
  );
  const bin = await getBin(id);
  if (result.changes === 1 && bin) {
    await recordBinEvent({
      eventType: 'BIN_READY',
      binId: bin.id,
      projectId: bin.projectId,
      orchestrationId: bin.orchestrationId,
      leaseGeneration: bin.leaseGeneration,
      outcome: 'READY',
    });
  }
  return bin;
}

/* ------------------------------------------------------------------------- */
/* Assignment — the compare-and-swap                                          */
/* ------------------------------------------------------------------------- */

/* ------------------------------------------------------------------------- */
/* Admission refusals, and the backoff they earn                              */
/* ------------------------------------------------------------------------- */

/**
 * How long before a refused session is worth asking about this bin again.
 *
 * Not a ceiling and not a quota: nothing is ever refused *because* of these
 * numbers, and no work is lost when they elapse. They decide only how often
 * Brain re-asks a question whose answer it has just been given, and the last
 * value repeats for ever, so a permanently ineligible pairing settles at one
 * check every half hour rather than one every ten seconds.
 */
const REFUSAL_BACKOFF_MS = [60_000, 120_000, 300_000, 900_000, 1_800_000] as const;

/**
 * The floor under a clamped backoff: one dispatcher tick.
 *
 * A bound can be in the past — a credential that has already expired, a clock
 * that has moved — and a retry point in the past is a bin fired at on every
 * tick for ever, which is the exact loop the ladder exists to prevent. Stated
 * as a duration here rather than imported from `services/dispatch/loop.ts`,
 * because a repository reaching into a service to learn its own floor is the
 * dependency this layer does not have.
 */
const MIN_REFUSAL_BACKOFF_MS = 10_000;

export function refusalBackoffMs(refusals: number): number {
  const index = Math.min(Math.max(1, refusals), REFUSAL_BACKOFF_MS.length) - 1;
  return REFUSAL_BACKOFF_MS[index]!;
}

export interface BinSessionRefusal {
  binId: string;
  sessionRef: string;
  firstAt: string;
  lastAt: string;
  refusals: number;
  retryAt: string;
  reason: string;
}

/** Every session this bin has refused, newest refusal first. Read-only. */
export async function listSessionRefusals(binId: string): Promise<BinSessionRefusal[]> {
  const rows = await getDb().all<{
    bin_id: string;
    session_ref: string;
    first_at: string;
    last_at: string;
    refusals: number;
    retry_at: string;
    reason: string;
  }>(
    `SELECT * FROM bin_session_refusals WHERE bin_id = ? ORDER BY last_at DESC, session_ref`,
    [binId],
  );
  return rows.map((row) => ({
    binId: row.bin_id,
    sessionRef: row.session_ref,
    firstAt: row.first_at,
    lastAt: row.last_at,
    refusals: row.refusals,
    retryAt: row.retry_at,
    reason: row.reason,
  }));
}

/**
 * Is this session inside the backoff this bin already gave it?
 *
 * A pre-filter and never the authority. The live admission check still runs
 * whenever this says no, and it is what actually decides — so an expired row
 * costs one re-check rather than a wrong answer, and a session that has become
 * eligible is never held out longer than the backoff.
 */
async function insideRefusalBackoff(
  binId: string,
  sessionRef: string,
  now: string,
): Promise<string | null> {
  const row = await getDb().get<{ retry_at: string }>(
    'SELECT retry_at FROM bin_session_refusals WHERE bin_id = ? AND session_ref = ?',
    [binId, sessionRef],
  );
  if (!row || row.retry_at <= now) return null;
  return row.retry_at;
}

/**
 * Do not spend a fire on this bin before `until`.
 *
 * Only ever moves the point forward, so two callers racing settle on the later
 * one and neither can shorten a backoff the other set. Read by the dispatcher's
 * `FIREABLE_SQL` and by nothing else — the assigner does not consult it, so the
 * bin stays instantly available to any eligible session that turns up.
 */
async function deferFire(binId: string, until: string): Promise<void> {
  await getDb().run(
    `UPDATE bins
        SET dispatch_not_before = ?, updated_at = ?
      WHERE id = ? AND (dispatch_not_before IS NULL OR dispatch_not_before < ?)`,
    [until, binNow(), binId, until],
  );
}

/** `deferFire` for the dispatcher's re-fire guard: no new session before `now + ms`. */
export async function deferBinFires(binId: string, ms: number): Promise<void> {
  await deferFire(binId, new Date(Date.now() + ms).toISOString());
}

/**
 * Write down that this bin refused this session, and when to ask again.
 *
 * Append-in-place: the row keeps its first refusal, counts every one since, and
 * carries Brain's own reason. §5 — the history of a refusal is the evidence
 * that the guard did its job, and collapsing it would leave seventy-one
 * refusals looking like one.
 *
 * The bin's fire backoff moves with it. Deliberately the *first* step of the
 * ladder rather than the session's current one: a bin must stop being fired at
 * on a tight loop, and must not become hard to reach for a session that could
 * take it.
 */
export async function recordSessionRefusal(input: {
  binId: string;
  sessionRef: string;
  reason: string;
  projectId?: string | null;
  orchestrationId?: string | null;
  workerId?: string | null;
  /**
   * The moment this refusal stops being able to be true, when the caller knows
   * one. See `services/research/sessionWindow.ts`.
   */
  notLaterThan?: string | null;
}): Promise<BinSessionRefusal> {
  const db = getDb();
  const now = binNow();
  const existing = await db.get<{ refusals: number; first_at: string }>(
    'SELECT refusals, first_at FROM bin_session_refusals WHERE bin_id = ? AND session_ref = ?',
    [input.binId, input.sessionRef],
  );
  const refusals = (existing?.refusals ?? 0) + 1;
  /*
   * The ladder, then clamped to the moment the answer can change.
   *
   * Both halves matter. Without the ladder a bin is fired at on a tight loop;
   * without the clamp a refusal that expires in four minutes is honoured for
   * thirty, and a packet whose remaining audit roles are waiting on nothing but
   * a credential clock finishes at the pace of that clock. The clamp can only
   * move a retry *earlier* — `retryAtWithin` takes the earlier of the two and
   * then floors it — so no existing refusal is honoured for longer than it was
   * and none is honoured for less than one dispatcher tick.
   */
  const retryAt = retryAtWithin(
    plusMs(now, refusalBackoffMs(refusals)),
    input.notLaterThan ?? null,
    plusMs(now, MIN_REFUSAL_BACKOFF_MS),
  );
  const reason = bounded(input.reason, MAX_REASON_CHARS) ?? 'refused by admission';

  if (existing) {
    await db.run(
      `UPDATE bin_session_refusals
          SET last_at = ?, refusals = ?, retry_at = ?, reason = ?
        WHERE bin_id = ? AND session_ref = ?`,
      [now, refusals, retryAt, reason, input.binId, input.sessionRef],
    );
  } else {
    await db.run(
      `INSERT INTO bin_session_refusals
         (bin_id, session_ref, first_at, last_at, refusals, retry_at, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      [input.binId, input.sessionRef, now, now, refusals, retryAt, reason],
    );
  }

  /*
   * And stop spending fires on it until then.
   *
   * The same instant as the session's own retry point, because in a fleet whose
   * arriving session is not knowable in advance, firing earlier produces the
   * refused session again. It costs nothing: the assigner ignores this column,
   * so a session that *can* take the bin is handed it the moment it asks.
   */
  await deferFire(input.binId, retryAt);

  /*
   * The ledger entry. `BIN_ITEM_WITHHELD` records that a *holder* was handed
   * nothing; this records that a bin was never handed over at all, which is a
   * different fact with a different remedy and was previously invisible.
   */
  await recordBinEvent({
    eventType: 'BIN_ASSIGNMENT_REFUSED',
    binId: input.binId,
    projectId: input.projectId ?? null,
    orchestrationId: input.orchestrationId ?? null,
    workerId: input.workerId ?? null,
    sessionRef: input.sessionRef,
    outcome: 'REFUSED_BY_ADMISSION',
    reason,
    measures: { refusals, retryAt, attemptsCharged: 0 },
  });

  return {
    binId: input.binId,
    sessionRef: input.sessionRef,
    firstAt: existing?.first_at ?? now,
    lastAt: now,
    refusals,
    retryAt,
    reason,
  };
}

export interface AssignBinInput {
  /** From the authenticated principal. Never from anything the caller sent. */
  workerId: string;
  credentialId?: string | null;
  /** Projects this worker may take work from, read this request. */
  projectIds: string[];
  /** The provider's own session identity, for telemetry only. Never authority. */
  sessionRef?: string | null;
  leaseMs?: number;
  /**
   * May this worker be given this bin at all — asked *before* the swap that
   * charges it an attempt.
   *
   * Injected for the reason §23 gives for `claimWork`'s hook: the question is a
   * service-layer one (it reads work items, execution lineage and the audit
   * round) and the repository must not learn any of that. It is optional, so
   * every existing caller behaves exactly as before.
   *
   * A refusal here is Brain refusing itself. It consumes no attempt, no lease,
   * no generation and no history — the candidate is simply skipped, exactly as
   * losing the compare-and-swap skips it.
   */
  admit?: (
    bin: Bin,
  ) => Promise<{
    ok: boolean;
    reason?: string;
    /**
     * The latest instant this refusal is worth honouring, when the caller can
     * establish one.
     *
     * An upper bound on the ladder and never a replacement for it: the refusal
     * is recorded exactly as before and the backoff is computed exactly as
     * before, then clamped to this. It exists because one refusal has a
     * knowable expiry — a session that may not take a second audit role stops
     * being that session when its credential does — and walking a ladder to
     * half-hourly polls past the moment the condition clears is waiting longer
     * than the answer is true for. It carries an instant and never a credential.
     */
    retryNotLaterThan?: string | null;
    /**
     * Skip without recording a session refusal or deferring the bin's fire.
     * For a refusal about the arriving session's surface rather than the bin.
     */
    quiet?: boolean;
  }>;
  /**
   * The workload classes this worker may be offered, as prefixes, and whether a
   * bin with no class at all may be offered.
   *
   * This narrows the **candidate query**, which is the difference between a
   * scope-aware assignment and "hand over the oldest ready bin and hope something
   * downstream refuses it". `admit` still asks the rest — repository, capability,
   * independence — but a worker must never even be *considered* for a family it
   * does not serve, because the list is capped at twenty-five and a queue full of
   * another family's work would otherwise hide its own.
   *
   * Optional, and absent means unscoped, so every existing caller behaves exactly
   * as before. `services/bins/service.ts` is the caller that supplies it, from
   * `classesForFamilies`.
   */
  families?: { prefixes: string[]; allowsNull: boolean };
}

export interface AssignedBin {
  bin: Bin;
  leaseId: string;
  leaseGeneration: number;
  leaseExpiresAt: string;
  /** True when this bin was picked up from an expired lease rather than fresh. */
  takeover: boolean;
}

/**
 * Hand exactly one ready bin to a worker that named nothing.
 *
 * The whole of Step 10's isolation guarantee is the `WHERE` clause below. Two
 * workers can both read generation 4 and both attempt the swap; exactly one
 * matches, because the winner made it 5 before the loser's statement ran. The
 * loser is not an error — it takes the next candidate, and if there are none it
 * is told there is nothing to do and exits cheaply.
 *
 * An expired lease is a candidate. That is what makes a dead worker's bin
 * recoverable without any process staying alive to notice, and it is why
 * `attempt_count` advances here rather than at release: the attempt is the
 * assignment, whether or not whoever held it last ever came back.
 */
/**
 * What "there is work for a worker" means, in one place.
 *
 * This predicate was written out four times — the assigner, the dispatcher's
 * ensure pass, its pre-fire re-read, and the supersede pass — and three of them
 * said `state = 'READY'` while the assigner said READY *or* a LEASED bin whose
 * lease has run out. The disagreement is not cosmetic: a worker that dies
 * leaves a bin the assigner will happily hand to the next caller and the
 * dispatcher will never start anyone for. If nothing else is ready, nothing
 * ever comes, and the bin waits forever.
 *
 * Fixed here rather than by calling the sweeper on a timer, because §19 is
 * explicit that an expired lease is claimable work and recovery must never
 * depend on one process staying alive. A sweeper that has to run for stranded
 * work to be recovered is that dependency wearing a different hat.
 *
 * The attempt budget is part of it, and that was the second lesson rather than
 * the first. `listDispatchableBins` and `assignNextBin` each carried
 * `attempt_count < max_attempts` as a separate line while the dispatcher's
 * pre-fire re-read and the supersede pass did not — so an intent created just
 * before a bin exhausted itself would still be fired, starting a worker the
 * assigner would then refuse. That spends the routine's limited fire budget to
 * achieve nothing, which is the one resource this step found is actually
 * scarce. One predicate, four callers, no copies.
 *
 * One `?`, bound to now.
 *
 * **There was a fifth reader, and it wrote `state = 'READY'` too.** The
 * paragraph above predicted it and the constant did not prevent it, because
 * `reopenNoShowDispatches` sits in a query that aliases `bins` and a bare
 * string starting `state =` cannot be dropped into one. So the rule is a
 * function of the alias now rather than a constant plus a copy, and
 * `DISPATCHABLE_SQL` is composed from it — which is the only arrangement in
 * which a sixth reader gets the same sentence for free.
 *
 * What that fifth reader cost is in `reopenNoShowDispatches`' own comment:
 * `bin_43915e4f93ca4e3db111`, a factory integration whose worker's session
 * ended mid-stage, fired again correctly when the lease lapsed, never answered,
 * and then sat LEASED for nineteen hours with nothing in the Brain that could
 * ever fire for it again.
 */
export function claimableStateSql(prefix: string): string {
  // A bin held by a goal somebody paused, cancelled or made wait is not
  // claimable work, however expired its lease — and the hold is asked here,
  // in the one predicate every reader composes, because a hold asked by one of
  // five readers is a hold four of them walk straight past.
  return (
    `(${prefix}held_by_workstream_id IS NULL AND ${purposeAdmitsSql(prefix)} AND (${prefix}state = 'READY'` +
    ` OR (${prefix}state = 'LEASED' AND ${prefix}lease_expires_at <= ?)))`
  );
}

/**
 * Brain-only mode, asked in the statement that offers or fires a bin (§84).
 *
 * In `claimableStateSql` for the reason the goal hold is: every assigner,
 * dispatcher, re-arm and supersede pass composes that one predicate, so a
 * filter placed here cannot be walked past by a sixth reader. The switch is
 * read from `brain_switches` inside the same statement, so there is no cached
 * copy of it to be stale. A legal bin is never claimable, whatever the mode;
 * under the mode only BRAIN_IMPROVEMENT is, and an unclassified bin is not.
 * No parameters, so every caller's `?` count is unchanged.
 */
export function purposeAdmitsSql(prefix: string): string {
  return (
    // System GB2 uses the in-process free lane, whose workers claim items rather than bins.
    `(${prefix}project_id <> '${SYSTEM_COMMERCIAL_PROJECT_ID}' AND COALESCE(${prefix}purpose, '') <> 'BLOCKED_LEGAL' AND (${prefix}purpose = 'BRAIN_IMPROVEMENT'` +
    ` OR NOT EXISTS (SELECT 1 FROM brain_switches bs WHERE bs.name = 'brain_only_mode' AND bs.enabled = 1)` +
    ` OR ${ownerDirectedGoalBinSql(prefix)}))`
  );
}

/**
 * The owner’s one exception to brain-only mode (§118): a bin the owner-directed
 * goal links to — its packet, its campaign, or the bin or packet of a mission it
 * links directly or through a candidate, read the way the goal model resolves
 * them (`goals/model.ts`) — may go to an idle
 * routine. The free lane stays its first consumer; this only stops twelve paid
 * routines sitting idle beside the plan the owner said to put resources on.
 *
 * With no prefix the outer table is `bins` itself, qualified, because a bare
 * `id` inside these subqueries would resolve to the inner table's own.
 *
 * **Uncorrelated, so it is evaluated once per statement, not once per bin.**
 * The first form was one correlated `EXISTS` per bin, joining the goal's links
 * to `russell_missions` on `CASE WHEN gl.kind = 'MISSION' THEN gm.id ELSE
 * gm.candidate_id END = gl.ref` — an expression no index serves — and then on
 * `gm.bin_id = bin OR gm.orchestration_id = packet`. Production, 2026-11-24
 * 03:55Z (dispatch-diagnose `query-times`): 363 claimable bins, 4,727 missions,
 * and `COUNT(*)` of claimable bins under this predicate ran into the 120 s
 * statement timeout, while the same count without it took 15 ms. Every
 * statement that composes `claimableStateSql` timed out with it: the dispatch
 * tick and boot re-drive (`listDispatchableBinHeads`), the assigner, and the
 * capacity reader's ROUTINES pool — 0 fires and 0 assignments in 24 h beside
 * 12 eligible Routines, and `brain_operator_capacity` serving no reading. So
 * the goal's bins and packets are named by three uncorrelated `IN` lists (each
 * a hashed set the database builds once), each join on an indexed key, and the
 * bin is only looked up in them. Every list drops NULLs, so the predicate is
 * TRUE or FALSE and never NULL: `NOT purposeAdmitsSql(…)` (brain-only mode's
 * release pass) depends on that.
 */
/**
 * The ids of every packet an owner-directed goal reaches — linked directly, or
 * through a mission the goal links by id or by candidate — as one uncorrelated
 * sub-select (see above for why it is never correlated). With no such goal it
 * selects nothing.
 */
export function ownerDirectedPacketIdsSql(): string {
  const goals = ownerDirectedGoalIdsSql();
  return goals === null ? 'SELECT NULL WHERE 1 = 0' : goalPacketIdsSql(goals);
}

export function ownerDirectedGoalBinSql(prefix: string): string {
  const goals = ownerDirectedGoalIdsSql();
  return goals === null ? '(1 = 0)' : goalBinSql(prefix, goals);
}

/**
 * The owner-directed goals for `IN (…)`: every live goal a person owns and set
 * a target for, read from rows (§119), never a hard-coded list. One
 * uncorrelated set, so it is never null.
 */
function ownerDirectedGoalIdsSql(): string | null {
  return ownerDirectedGoalIdsFromRows();
}

/**
 * A bin any approved, live goal reaches, by `ownerDirectedGoalBinSql`'s
 * resolution. Boolean, never NULL, no parameters. An ordering key only: it
 * never admits a bin brain-only mode holds back (`purposeAdmitsSql` keeps the
 * owner's one exception), so it moves the goal's work ahead of untargeted
 * backlog without widening who may run it.
 */
export function liveGoalBinSql(prefix: string): string {
  return goalBinSql(prefix, LIVE_GOAL_IDS_SQL);
}

/** An `ORDER BY` key over `bins`: 0 for a bin a live goal reaches, 1 otherwise. */
export function liveGoalBinFirstSql(prefix: string): string {
  return `CASE WHEN ${liveGoalBinSql(prefix)} THEN 0 ELSE 1 END`;
}

function goalBinSql(prefix: string, goals: string): string {
  const outer = prefix === '' ? 'bins.' : prefix;
  const live = goalLinksLiveSql(goals);
  // A mission the goal links directly (by its id) or through its candidate (by `candidate_id`), as `goals/model.ts` reads them.
  const missions = (column: 'bin_id' | 'orchestration_id'): string =>
    `SELECT gm.${column} FROM workstream_links gl JOIN russell_missions gm ON gm.id = gl.ref` +
    ` WHERE ${live} AND gl.kind = 'MISSION' AND gm.${column} IS NOT NULL` +
    ` UNION SELECT gm.${column} FROM workstream_links gl JOIN russell_missions gm ON gm.candidate_id = gl.ref` +
    ` WHERE ${live} AND gl.kind = 'CANDIDATE' AND gm.${column} IS NOT NULL`;
  return (
    `((${outer}orchestration_id IS NOT NULL AND ${outer}orchestration_id IN (${goalPacketIdsSql(goals)}))` +
    ` OR (${outer}factory_campaign_id IS NOT NULL AND ${outer}factory_campaign_id IN (` +
    `SELECT gl.ref FROM workstream_links gl WHERE ${live} AND gl.kind = 'CAMPAIGN' AND gl.ref IS NOT NULL))` +
    ` OR ${outer}id IN (${missions('bin_id')})` +
    // A bin made for one goal's planning names the goal itself (`164_bin_goal.sql`).
    ` OR (${outer}goal_id IS NOT NULL AND ${outer}goal_id IN (${goals})))`
  );
}

/** That question plus the attempt budget, for a query with no join. */
export const DISPATCHABLE_SQL = `(${claimableStateSql('')} AND attempt_count < max_attempts)`;

/**
 * The dispatcher's extra question, on top of `DISPATCHABLE_SQL`.
 *
 * "May the assigner hand this out" and "may Brain spend a fire on it right
 * now" are different questions, and conflating them is what produced a tight
 * loop in production: a bin whose only work the arriving session could not take
 * stayed perfectly assignable — which is correct, another session could take it
 * — and the dispatcher therefore fired for it again every tick.
 *
 * So the backoff lives here and nowhere else. `assignNextBin` never reads it,
 * which is the whole point: a fresh eligible session arriving for any reason is
 * handed the bin immediately, and only the *starting* of new activations waits.
 *
 * One `?`, bound to now, matching `DISPATCHABLE_SQL`'s shape.
 */
export const FIREABLE_SQL = '(dispatch_not_before IS NULL OR dispatch_not_before <= ?)';

/** How long an admission refusal holds a bin out of the idle reading before it counts as executable again. */
export const ADMISSION_REFUSED_WINDOW_MS = 6 * 60 * 60_000;

/**
 * A Factory review bin whose last arrival was refused by admission — a review
 * no free surface can give independently (`reviewLineage`) — is waiting on a
 * named limit, not on idle capacity: firing
 * the surfaces Brain has again only brings back a session admission refuses.
 * Production, 2026-11-20: Factory review bin_53bf8c50… was refused twelve
 * times (REFUSED_BY_ADMISSION: "a review from a surface on a different Claude
 * connector") because the one enabled repository surface was its
 * implementer's connector; from 15:19Z the ROUTINES and FACTORY pools both
 * read "unexplainedly idle — a fault" over it, and the watchdog fired a
 * dispatch pass at it every interval. Counted again once the window passes,
 * so a surface added meanwhile is tried.
 *
 * Only a review: any other bin a session was refused for may be stranded with
 * another surface able to take it, and the watchdog must still see it
 * (`dispatchRearmStranded.test.ts`).
 *
 * One `?`: the window's start.
 */
export function notAdmissionRefusedSql(prefix: string): string {
  return (
    `(${prefix}kind <> 'FACTORY_REVIEW' OR NOT EXISTS (SELECT 1 FROM bin_events re WHERE re.bin_id = ${prefix}id` +
    ` AND re.event_type = 'BIN_ASSIGNMENT_REFUSED' AND re.outcome = 'REFUSED_BY_ADMISSION' AND re.at > ?` +
    ` AND NOT EXISTS (SELECT 1 FROM bin_events le WHERE le.bin_id = ${prefix}id AND le.at > re.at` +
    ` AND le.event_type IN ('BIN_ASSIGNED', 'BIN_TAKEOVER'))))`
  );
}

/** Of these bins, those admission refused within the window: waiting on a named limit (`notAdmissionRefusedSql`). */
export async function admissionRefusedBinIds(ids: readonly string[], now: Date = new Date()): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const since = new Date(now.getTime() - ADMISSION_REFUSED_WINDOW_MS).toISOString();
  const rows = await getDb().all<{ id: string }>(
    `SELECT b.id FROM bins b WHERE b.id IN (${ids.map(() => '?').join(', ')}) AND NOT (${notAdmissionRefusedSql('b.')})`,
    [...ids, since],
  );
  return new Set(rows.map((one) => one.id));
}

/**
 * Whether a bin has work a fired session could actually start, right now.
 *
 * A research packet's bin is a container; the work is its queue items. When
 * none of them is claimable — every open item is waiting on a dependency, a
 * backoff, or another lease, or the packet is between stages — a fired session
 * arrives, is handed the bin, finds nothing, and hands it back. The hand-back
 * advances the generation, the new generation earns a new dispatch intent, and
 * the next Routine is fired for the same nothing.
 *
 * Production, 2026-10-17: `bin_63116d5b02044be6ae4c` was fired five times in
 * 2 min 29 s (Airyn 2-A, Caleb 3-A, Airyn 2-D, Airyn 2-C, Airyn 2-A), each
 * session's checkpoint reading "brain_bin_next_item returned no claimable item
 * (open work waiting on dependency/backoff). No research or submissions made",
 * and the bin exhausted its five attempts on nothing. Over that week 5,615 such
 * hand-backs, 97% of one account's assignments.
 *
 * So the dispatcher asks the claim's own question — `CLAIMABLE_SQL`, over the
 * same `binScopeSql` confinement `claimWork` uses — before it spends a fire.
 * The assigner does not read this: a session that is already running is still
 * handed the bin the moment it asks, so nothing becomes harder to *take*; only
 * *starting* a new session waits for work to exist. The condition is re-derived
 * on every tick, so the first tick after an item becomes claimable (its backoff
 * passes, its dependency is enqueued, a lease lapses, a person answers the
 * packet's question) creates the intent and fires.
 *
 * Fail-open in exactly two shapes, both deliberately: a bin of any other
 * contract, and a research or review bin whose scope holds no work items at
 * all (nothing is known about it, so it routes as it always did). And one
 * positive case besides claimable work: a packet that has filed with nothing
 * left open needs one session to close its bin, so that still fires.
 *
 * A planning review bin (`PLAN_REVIEW_V1`) is the same container — its one
 * PLAN_VERIFY or review item is the work — and asks the same question. The free
 * lane leases that item from the queue, never the bin, so when it completes it
 * there is nobody holding the bin and it stays READY with nothing open in it.
 * Read as fail-open, that empty bin was ROUTINES executable work: the watchdog
 * counted it beside idle capacity ("B-1: ROUTINES pool idle with 42 waiting
 * items, 0 running, capacity 12", OPERATOR:RECURRING_OPERATIONAL_FAILURE:
 * cb2275f23a4f3ba9) and the dispatcher spent a Routine fire that found nothing
 * to claim. A review bin is ready only while an item in it is claimable; its
 * close is the free lane's `closeAnsweredReviewBins` (or a holder's
 * `brain_bin_complete`), never a fired session's empty hand-back. Nothing is
 * harder to take: the assigner does not read this.
 *
 * Two `?`, both bound to now: the queued branch and the lapsed-lease branch.
 */
export function workReadySql(prefix: string): string {
  const scope =
    `(w.bin_id = ${prefix}id OR (w.bin_id IS NULL AND ${prefix}orchestration_id IS NOT NULL` +
    ` AND w.orchestration_id = ${prefix}orchestration_id))`;
  return (
    `(${prefix}completion_contract NOT IN ('RESEARCH_PACKET_V1', 'PLAN_REVIEW_V1')` +
    ` OR (${prefix}completion_contract = 'RESEARCH_PACKET_V1' AND ${prefix}orchestration_id IS NULL)` +
    ` OR NOT EXISTS (SELECT 1 FROM work_items w WHERE ${scope})` +
    ` OR EXISTS (SELECT 1 FROM work_items w WHERE ${scope}` +
    ` AND ((w.state = 'QUEUED' AND w.available_at <= ?) OR (w.state = 'LEASED' AND w.lease_expires_at <= ?))` +
    ` AND w.attempt_count < w.max_attempts)` +
    ` OR (${prefix}completion_contract = 'RESEARCH_PACKET_V1'` +
    ` AND NOT EXISTS (SELECT 1 FROM work_items w WHERE ${scope} AND w.state IN ('QUEUED', 'LEASED'))` +
    ` AND EXISTS (SELECT 1 FROM research_orchestrations o WHERE o.id = ${prefix}orchestration_id` +
    ` AND o.status IN ('COMPLETE', 'COMPLETE_WITH_GAPS'))))`
  );
}

/** The same question for one bin already in memory. */
export async function binWorkReady(bin: { id: string }, now: string = binNow()): Promise<boolean> {
  const row = await getDb().get<{ ready: number }>(
    `SELECT 1 AS ready FROM bins b WHERE b.id = ? AND ${workReadySql('b.')}`,
    [bin.id, now, now],
  );
  return row !== undefined && row !== null;
}

/** The queue work types whose answer has to be read from a source on the web. */
export const WEB_WORK_TYPES = ['RESEARCH_FRAGMENT', 'RESEARCH_VERIFY'] as const;

/**
 * Whether the open work in this bin needs the open web.
 *
 * A research packet's bin holds its fragments, verification, synthesis and the
 * three audit roles; only the first two read sources. The rest read what Brain
 * hands them (the assignment, the claims, the filed document), so a session
 * whose environment cannot reach a source can still do them.
 *
 * Conservative everywhere it cannot tell: any bin that is not a research
 * packet with a known orchestration needs the web, and so does a packet whose
 * claimable work includes a fragment or a verification. Only a packet whose
 * claimable work is entirely planning, synthesis or audit answers false. A
 * wrong `false` would waste one session; a wrong `true` only keeps today's
 * behaviour.
 */
export async function binNeedsWeb(
  bin: { id: string; completionContract?: string | null; orchestrationId?: string | null },
  now: string = binNow(),
): Promise<boolean> {
  if (bin.completionContract !== 'RESEARCH_PACKET_V1' || !bin.orchestrationId) return true;
  const scope = '(w.bin_id = ? OR (w.bin_id IS NULL AND w.orchestration_id = ?))';
  const claimable =
    "((w.state = 'QUEUED' AND w.available_at <= ?) OR (w.state = 'LEASED' AND w.lease_expires_at <= ?))" +
    ' AND w.attempt_count < w.max_attempts';
  const rows = await getDb().all<{ work_type: string }>(
    `SELECT DISTINCT w.work_type AS work_type FROM work_items w WHERE ${scope} AND ${claimable}`,
    [bin.id, bin.orchestrationId, now, now],
  );
  if (rows.length === 0) return true;
  return rows.some((row) => (WEB_WORK_TYPES as readonly string[]).includes(row.work_type));
}

/**
 * How many fires one bin may earn inside `BIN_REFIRE_WINDOW_MS` before the
 * dispatcher stops starting sessions for it.
 *
 * A backstop under `workReadySql`, not a replacement for it: whatever the
 * reason a bin keeps being handed back — a source the surface cannot reach, a
 * role the arriving session may not take, a gate this predicate does not know
 * about — three sessions in half an hour is enough to learn it, and a fourth is
 * an activation out of somebody's fixed allowance spent learning it again.
 */
export const BIN_REFIRE_LIMIT = 3;
export const BIN_REFIRE_WINDOW_MS = 30 * 60_000;
/** How long a bin that hit the limit waits before it may earn another fire. */
export const BIN_REFIRE_COOLDOWN_MS = 30 * 60_000;

/**
 * Sessions Brain started for this bin within the window that have not been
 * followed by progress.
 *
 * "Without finishing" is what the guard is about, and a session that completed
 * an item in this bin finished something. Counting every fire made a packet that
 * was moving correctly — a synthesis, then three independent audit roles, each
 * from its own session and each needing its own fire — hit the limit at its
 * third role and wait half an hour before its judge could be fired for. So a
 * completed item resets the count: only fires since the bin last made progress
 * are evidence that sessions keep returning it unfinished.
 */
export async function recentFiresForBin(binId: string, nowMs: number = Date.now()): Promise<number> {
  const windowStart = new Date(nowMs - BIN_REFIRE_WINDOW_MS).toISOString();
  const progress = await getDb().get<{ at: string | null }>(
    `SELECT MAX(l.ended_at) AS at FROM work_leases l JOIN work_items w ON w.id = l.work_item_id
      WHERE w.bin_id = ? AND l.outcome = 'SUCCEEDED' AND l.ended_at >= ?`,
    [binId, windowStart],
  );
  const since = progress?.at && progress.at > windowStart ? progress.at : windowStart;
  const row = await getDb().get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM bin_dispatch WHERE bin_id = ? AND state = 'SENT' AND sent_at >= ?`,
    [binId, since],
  );
  return Number(row?.n ?? 0);
}

/**
 * READY bins pinned to a Routine routing will never fire (production,
 * 2026-11-23): `bin_a7a6e6a9b2ff42278baa` and `bin_621b1421d4134e09aa25`, two
 * surface probes pinned to the QUARANTINED Factory surface 1 since 2026-09-26,
 * were refused ALL_SURFACES_INELIGIBLE on every dispatch tick for two months
 * and read as "1 executable item, capacity unexplainedly idle" in the Routines
 * and Factory pools. A pin is a promise that one Routine answers; when that
 * Routine is quarantined, retired, unavailable or gone, the promise is broken
 * and the bin must not wait on it. Older than `before` only, so a recovery
 * probe that is firing at a quarantined Routine right now is left alone.
 */
export async function strandedPinnedBins(
  before: string,
): Promise<{ id: string; kind: string; leaseGeneration: number; pinnedRoutineId: string; routineState: string | null }[]> {
  const rows = await getDb().all<{ id: string; kind: string; lease_generation: number; pinned_routine_id: string; routine_state: string | null }>(
    `SELECT b.id, b.kind, b.lease_generation, b.pinned_routine_id, r.state AS routine_state
       FROM bins b LEFT JOIN fleet_routines r ON r.id = b.pinned_routine_id
      WHERE b.state = 'READY' AND b.pinned_routine_id IS NOT NULL AND b.created_at < ?
        AND (r.id IS NULL OR r.state IN ('QUARANTINED', 'RETIRED', 'UNAVAILABLE'))
      ORDER BY b.created_at
      LIMIT 200`,
    [before],
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    leaseGeneration: Number(row.lease_generation),
    pinnedRoutineId: row.pinned_routine_id,
    routineState: row.routine_state,
  }));
}

/** Release a READY bin's pin, guarded on its generation, so any eligible Routine may take it. */
export async function unpinBin(binId: string, leaseGeneration: number, reason: string): Promise<boolean> {
  const result = await getDb().run(
    `UPDATE bins SET pinned_routine_id = NULL, updated_at = ?
      WHERE id = ? AND lease_generation = ? AND state = 'READY' AND pinned_routine_id IS NOT NULL`,
    [binNow(), binId, leaseGeneration],
  );
  if (result.changes !== 1) return false;
  await recordBinEvent({ eventType: 'BIN_UNPINNED', binId, leaseGeneration, outcome: 'UNPINNED', reason });
  return true;
}

/** `purposeAdmitsSql` for one bin, for a reader holding the row in memory. */
export async function binPurposeAdmits(binId: string): Promise<boolean> {
  const row = await getDb().get<{ id: string }>(
    `SELECT id FROM bins WHERE id = ? AND ${purposeAdmitsSql('')}`,
    [binId],
  );
  return row !== undefined && row !== null;
}

/** The same question asked of a row already in memory. */
export function isDispatchable(bin: Bin, now: string = binNow()): boolean {
  // The fire backoff, asked of the dispatcher's own readers only. See
  // `FIREABLE_SQL`.
  if (bin.dispatchNotBefore !== null && bin.dispatchNotBefore > now) return false;
  // Held by a goal: see `claimableStateSql`.
  if (bin.heldByWorkstreamId !== null) return false;
  // Out of attempts is out of work. A bin the assigner will refuse must not
  // earn an activation: firing at it spends the routine's limited budget to
  // start a worker that will be handed nothing. `reconcileBins` is what turns
  // an exhausted bin into a decision, and `regrantBinAttempts` is the answer
  // it names.
  if (bin.attemptCount >= bin.maxAttempts) return false;
  if (bin.state === 'READY') return true;
  if (bin.state !== 'LEASED') return false;
  return bin.leaseExpiresAt !== null && bin.leaseExpiresAt <= now;
}

/**
 * The bins `listDispatchableBins` would return, as heads, optionally only those
 * with no dispatch intent at their current generation yet.
 *
 * The tick's only use of the page is `ensureDispatchIntent`, an insert keyed on
 * (bin, generation) that does nothing when the intent exists — so a bin that
 * already has one is skipped here rather than re-inserted every ten seconds.
 * Same predicate, same order; the skipped inserts were no-ops.
 */
export async function listDispatchableBinHeads(
  limit = 200,
  options: { onlyWithoutIntent?: boolean } = {},
): Promise<BinHead[]> {
  const now = binNow();
  /*
   * The bins that already hold an intent at their generation are left out *before* the page is taken, never after.
   *
   * It used to take the page exactly as `listDispatchableBins` takes it and filter it afterwards. Production,
   * 2026-12-01 21:33Z (dispatch-diagnose `idle-why`): about a thousand READY bins in thirty planning-evaluation
   * projects held PENDING intents deferred on NO_SURFACE_SERVES_THIS_PROJECT, and they ranked first — so every tick's
   * 200-row page was all of them, the filter left nothing, and 61 lower-ranked bins (Factory plans, Brain-improvement
   * research, grunt work) never earned an intent, were never routed and never fired, while the ROUTINES pool read
   * "58 executable, 9 eligible, 0 active: capacity is unexplainedly idle". The order among the bins without an intent
   * is unchanged; `idx_bin_dispatch_intent` (bin_id, lease_generation) answers the exclusion.
   *
   * A SUPERSEDED intent is not one: `ensureDispatchIntent` puts it back when its bin is dispatchable again at the same
   * generation, so such a bin stays on the page rather than reading as executable work nothing will ever fire.
   */
  const withoutIntent = options.onlyWithoutIntent
    ? " AND NOT EXISTS (SELECT 1 FROM bin_dispatch held WHERE held.bin_id = bins.id AND held.lease_generation = bins.lease_generation AND held.state <> 'SUPERSEDED')"
    : '';
  const rows = await getDb().all<BinRow>(
    `SELECT ${BIN_HEAD_COLUMNS} FROM bins
      WHERE ${DISPATCHABLE_SQL} AND ${FIREABLE_SQL} AND ${workReadySql('bins.')}${withoutIntent}
      ORDER BY priority DESC, ${liveGoalBinFirstSql('')}, created_at, rowid
      LIMIT ?`,
    [now, now, now, now, Math.min(500, Math.max(1, limit))],
  );
  return rows.map(mapBinHead);
}

/**
 * Every bin that deserves an activation, in the order a worker would be given
 * them. Bounded: the dispatcher reads a page, not the world.
 */
export async function listDispatchableBins(limit = 200): Promise<Bin[]> {
  const now = binNow();
  const rows = await getDb().all<BinRow>(
    `SELECT * FROM bins
      WHERE ${DISPATCHABLE_SQL} AND ${FIREABLE_SQL} AND ${workReadySql('bins.')}
      ORDER BY priority DESC, ${liveGoalBinFirstSql('')}, created_at, rowid
      LIMIT ?`,
    [now, now, now, now, Math.min(500, Math.max(1, limit))],
  );
  return rows.map(mapBin);
}

/**
 * The SQL that keeps another family's work out of the candidate list.
 *
 * `null` means this worker may be offered nothing at all — distinct from an
 * absent filter, which means it may be offered anything its projects hold. The
 * two are easy to conflate and conflating them fails open, so they are different
 * return values rather than an empty string.
 *
 * Prefix matching because `workload_class` is a family plus a stage
 * (`FACTORY_INTEGRATE`, `RESEARCH`, `RUSSELL_TURN`), and a stage nobody has
 * invented yet still belongs to the family whose name it starts with. A fixed
 * list of classes would silently admit a new stage to every worker.
 */
/** How many pages of 25 one assignment may look through before answering "nothing". */
const ASSIGN_ROUNDS = 4;

/**
 * Within one priority, a packet close to finished is offered first.
 *
 * A bin whose packet is being audited or synthesized holds a report that is
 * one or a few independent sessions from accepted, and every research packet
 * already spent its research to get there. Offering it before fresh research —
 * to a session the claim admits for it — is what turns work already paid for
 * into a finished packet. It is an ordering and nothing else: a session that
 * cannot take the audit is refused exactly as before and is handed the next
 * bin, so fresh research is not starved, only made to come after.
 */
const STAGE_RANK_SQL = `COALESCE((SELECT CASE o.status WHEN 'AUDITING' THEN 0 WHEN 'SYNTHESIZING' THEN 1 ELSE 2 END
    FROM research_orchestrations o WHERE o.id = bins.orchestration_id), 2)`;

function familyWhereClause(
  families: { prefixes: string[]; allowsNull: boolean } | undefined,
): { sql: string; params: SqlParam[] } | null {
  if (!families) return { sql: '', params: [] };
  const clauses: string[] = [];
  const params: SqlParam[] = [];
  for (const prefix of families.prefixes) {
    clauses.push('workload_class LIKE ?');
    params.push(`${prefix}%`);
  }
  if (families.allowsNull) clauses.push('workload_class IS NULL');
  if (clauses.length === 0) return null;
  return { sql: `AND (${clauses.join(' OR ')})`, params };
}

/**
 * The lease this bin is actually handed, which is never shorter than its own
 * contract's work.
 *
 * A worker chooses `lease_ms` and cannot know what the work costs; the contract
 * can, because it is the thing that says what must be satisfied. So the floor is
 * applied to whatever arrives, in both places a lease is written — the
 * assignment and the heartbeat — because the heartbeat is an *assignment* of
 * `lease_expires_at` rather than an extension, and is therefore how a worker
 * shortens its own lease under the work it is about to block on. See
 * `domain/binLease.ts` for the measurement this is set from.
 *
 * A worker asking for more still gets more. The clamp to `MAX_BIN_LEASE_MS`
 * happens either way, so this can never produce a lease the queue would refuse.
 */
function leaseForContract(contract: string, requested?: number): number {
  const asked = clampBinLeaseMs(requested);
  const floor = contractLeaseFloorMs(contract);
  if (floor === null) return asked;
  return clampBinLeaseMs(Math.max(asked, floor));
}

export async function assignNextBin(input: AssignBinInput): Promise<AssignedBin | null> {
  const db = getDb();
  if (input.projectIds.length === 0) return null;

  /*
   * The family filter, built once: a worker that serves nothing is handed
   * nothing, which is the one case where an empty scope must not read as "no
   * filter". `classesForFamilies` never returns that for a real worker, and a
   * caller that passed it deliberately means it.
   */
  const familyClause = familyWhereClause(input.families);
  if (familyClause === null) return null;

  /*
   * A session a recovery probe started is offered its probe bin and nothing
   * else, ever (`services/fleet/recoveryProbe.ts`).
   *
   * A probe fires a surface Brain has taken out of routing, for the one purpose
   * of learning which connector its sessions authenticate through. Without this
   * the arriving session would be handed the oldest ready bin in its scope —
   * real engineering or research work — on a surface nobody has yet shown can
   * do it, and the probe bin would sit unclaimed. Matched on the provider
   * session the fire returned, which only the fired session can report; an
   * arrival that reports none is not narrowed here, and the pinned-bin guard
   * below still refuses it the probe.
   */
  const recoveryOnly = input.sessionRef
    ? await recoveryBinForSession(input.sessionRef)
    : await sessionlessDuringRecovery(input.workerId, input.credentialId ?? null);

  /*
   * Bins this call has already looked at and passed over.
   *
   * Each round used to re-read the same 25 oldest bins, so a session the first
   * 25 all refused — the author of every packet waiting at the head of the queue,
   * or a reviewer who already argued each of them — was told there was nothing,
   * while an eligible bin sat at position 26. Excluding what was already judged
   * lets the later rounds reach it. Bounded by the rounds and by the caller's
   * own deadline on admission.
   */
  const passedOver: string[] = [];
  for (let round = 0; round < ASSIGN_ROUNDS; round += 1) {
    const now = binNow();
    const params: SqlParam[] = [now, ...input.projectIds, ...familyClause.params];

    // Deterministic baseline ordering: priority first, then oldest first, then
    // the insertion counter so the order is total rather than merely mostly
    // decided. Two workers see the same list and the swap settles the rest.
    //
    // Scoped before it is ordered. The ordering decides which of the bins this
    // worker may be given comes first; it never decides which family it is in.
    const candidates = await db.all<BinRow>(
      `SELECT * FROM bins
        WHERE ${DISPATCHABLE_SQL}
          AND project_id IN (${input.projectIds.map(() => '?').join(', ')})
          ${familyClause.sql}
          ${recoveryOnly ? 'AND id = ?' : ''}
          ${passedOver.length > 0 ? `AND id NOT IN (${passedOver.map(() => '?').join(', ')})` : ''}
        ORDER BY priority DESC, ${liveGoalBinFirstSql('')}, ${STAGE_RANK_SQL}, created_at, rowid
        LIMIT 25`,
      [...(recoveryOnly ? [...params, recoveryOnly] : params), ...passedOver],
    );

    if (candidates.length === 0) return null;
    passedOver.push(...candidates.map((row) => row.id));

    for (const row of candidates) {
      /*
       * A pinned bin is answered by the surface it names, or by nobody.
       *
       * `bins.pinned_routine_id` was introduced to make a probe prove *one*
       * surface, and it was read by `routeBin` alone — so it bounded the fire
       * and not the claim. §34 says the pin "narrows the candidate list to one
       * and changes nothing else", which is true of the router and was taken to
       * mean the whole mechanism was sound. It is not: any eligible session that
       * is already awake takes the bin first, and on a pool where four Routines
       * share one connector every sibling is eligible.
       *
       * **Production, 2026-09-19.** `bin_16c5e13d832a44cfb7f7`, "Surface
       * self-test for Brain Research 1-D", went READY at 08:52:20.721Z and was
       * ASSIGNED at 08:52:22.159Z to session
       * `claude-code-session_01NHKxvEWmtqBAvNxuLWcr1t` — the session Brain had
       * fired at **1-C** twenty-seven seconds earlier for a different probe. Its
       * own `DISPATCH` block is empty: Brain never fired 1-D at all, because the
       * bin was gone before the next tick. The probe completed, the contract
       * evaluated true, and it proved nothing whatsoever about 1-D.
       *
       * The damage is not a lost probe. `proveSurface` reads the sessions
       * `creditDispatchArrival` attributed to *this* Routine's dispatches, so a
       * substituted probe leaves the pinned surface's chain open for ever —
       * however many probes are sent, each one is taken by whichever sibling
       * happens to be awake, and each one looks like it worked because the bin
       * reaches COMPLETE. That is exactly the reading 1-B and 1-D carried: 35
       * fires, arrivals, and no closed chain, on two surfaces that are healthy.
       *
       * So the claim is asked the same question the fire is: the bin is offered
       * only to the session Brain actually fired at the pinned Routine, compared
       * against `bin_dispatch` — a row Brain wrote — at this bin's current
       * generation. It **fails closed**, because the unknown here is one that
       * would let something false be recorded: an unproven surface reported as
       * proven is the one outcome a surface proof may never produce. The cost of
       * over-refusing is that a probe waits for its own fire and, if that never
       * arrives, retires honestly through the no-show path and its own
       * `max_attempts`.
       *
       * Restrictive only, and only for pinned bins. Nothing here can offer a bin
       * to anybody who was not already eligible for it, and nothing but a probe
       * is ever pinned.
       *
       * Ahead of the admission hook and its refusal memory on purpose: this is
       * not a judgement about the session, it is the pin. A skip costs no
       * attempt, no lease, no generation and writes nothing — indistinguishable
       * from losing the compare-and-swap, which is what §23 requires of every
       * decision taken before the accounting.
       */
      if (row.pinned_routine_id) {
        const fired = await db.get<{ session_ref: string | null }>(
          `SELECT session_ref FROM bin_dispatch
            WHERE bin_id = ? AND lease_generation = ? AND routine_id = ? AND state = 'SENT'`,
          [row.id, row.lease_generation, row.pinned_routine_id],
        );
        if (!sameProviderSession(fired?.session_ref, input.sessionRef)) {
          /*
           * Skipped — and **said**, which the first version of this guard did
           * not, and that was the same defect one layer along.
           *
           * The skip is deliberately as cheap as losing the compare-and-swap:
           * no attempt, no lease, no generation, no refusal row and no fire
           * backoff. Writing *nothing at all* is a different thing, and
           * production showed the cost within the hour:
           * `bin_5922df8c521a421cb9de` was fired at 11:03:24.954Z to session
           * `cse_01UHrnKDgJeez7e6mZt27sQf` and was still READY at 0/2 attempts
           * fourteen minutes later, with no event anywhere saying whether the
           * fired session had never arrived or had arrived and been refused
           * here. Those two have completely different remedies and nothing
           * could tell them apart.
           *
           * §27 records the identical shape — a worker omitting `session_ref`
           * refused every review silently, because `bin_session_refusals` is
           * keyed by the session and the missing one left no row, so a bin sat
           * READY at nought attempts "with nothing anywhere naming a reason".
           * A guard that cannot be diagnosed is one an operator eventually
           * turns off.
           *
           * So it records what it saw. Both values are session identifiers that
           * every `step10 trace` already prints, and neither is a credential.
           * It is an event and not a `bin_session_refusals` row on purpose: that
           * table drives a fire backoff, and deferring the *fire* of a bin whose
           * whole problem is that it is waiting for its own fire is the loop
           * this pin exists to avoid.
           */
          await recordBinEvent({
            eventType: 'BIN_ASSIGNMENT_REFUSED',
            binId: row.id,
            projectId: row.project_id,
            orchestrationId: row.orchestration_id,
            leaseGeneration: row.lease_generation,
            workerId: input.workerId,
            sessionRef: input.sessionRef ?? null,
            workloadClass: row.workload_class,
            outcome: 'PINNED_TO_ANOTHER_SESSION',
            reason:
              `This bin is pinned to ${row.pinned_routine_id} and is answerable only by the ` +
              `session Brain fired at it, ` +
              `${fired?.session_ref ? `which was ${fired.session_ref}` : 'which has not been fired yet'}. ` +
              `The caller reported ${input.sessionRef ?? 'no session at all'}.`,
            // Brain read two rows it wrote itself and compared them. Nothing
            // here is inferred and nothing was taken from the caller.
            evidenceClass: 'MEASURED',
          });
          continue;
        }
      }

      /*
       * A review this session already had a go at is somebody else's now.
       *
       * The review stage creates one bin per round, named
       * `factory:review:<campaign>:<round>`, and the round only advances when a
       * verdict is accepted. So a second bin with the same name exists only
       * because an earlier one ended — failed, expired, handed back or its report
       * refused — with nothing recorded. Offered again to the session that held
       * that earlier bin, the same session meets the same obstacle and the stage
       * spends its bins on one reviewer: production handed one session four
       * "Review round 3" bins against one SHA, and no independent review could
       * ever be gathered from it. The replacement is for a different session.
       *
       * Restrictive only, and only for a factory review the arriving session
       * demonstrably held before: nothing here offers anybody a bin they were not
       * already eligible for. Skipped as cheaply as the pin above — no attempt,
       * no lease, no generation, no refusal row and no fire deferral, because the
       * bin is not the problem and must still be fired at the next session — and
       * said, so the wait is diagnosable.
       */
      if (row.kind === 'FACTORY_REVIEW' && row.created_by_id && input.sessionRef) {
        const spellings = sessionSpellings(input.sessionRef);
        const earlier =
          spellings.length === 0
            ? undefined
            : await db.get<{ id: string; state: string }>(
                `SELECT id, state FROM bins
                  WHERE kind = 'FACTORY_REVIEW'
                    AND created_by_id = ?
                    AND id <> ?
                    AND state IN ('COMPLETE', 'FAILED', 'CANCELLED')
                    AND lease_session_ref IN (${spellings.map(() => '?').join(', ')})
                  ORDER BY created_at DESC
                  LIMIT 1`,
                [row.created_by_id, row.id, ...spellings],
              );
        if (earlier) {
          await recordBinEvent({
            eventType: 'BIN_ASSIGNMENT_REFUSED',
            binId: row.id,
            projectId: row.project_id,
            orchestrationId: row.orchestration_id,
            leaseGeneration: row.lease_generation,
            workerId: input.workerId,
            sessionRef: input.sessionRef,
            workloadClass: row.workload_class,
            outcome: 'REVIEW_ALREADY_ATTEMPTED_BY_SESSION',
            reason:
              `This session already held ${earlier.id}, an earlier bin for the same review ` +
              `(${row.created_by_id}), which ended ${earlier.state} without an accepted verdict. ` +
              'The replacement is offered to a different session.',
            evidenceClass: 'MEASURED',
          });
          continue;
        }
      }

      /*
       * Eligibility first, accounting second. This ordering is the whole fix.
       *
       * `attempt_count = attempt_count + 1` lives in the swap below, so asking
       * afterwards — or asking at the *next* boundary, when the worker requests
       * an item — meant a bin was charged for every arrival Brain then refused
       * itself. Production spent seventy-one of one bin's hundred assignments
       * that way, on a session that had already performed a role in the audit
       * round and could not correctly be given another.
       *
       * Asked here, a refusal is indistinguishable from losing the race: the
       * candidate is skipped and nothing about the bin changes except the
       * refusal Brain writes down about itself.
       */
      if (input.admit) {
        const sessionRef = input.sessionRef ?? null;
        if (sessionRef) {
          const backoff = await insideRefusalBackoff(row.id, sessionRef, now);
          if (backoff) {
            /*
             * Skipped without re-asking — and the fire backoff is pushed out
             * again, because this branch is exactly where a loop would live
             * otherwise: the pre-filter is cheap, so without this the
             * dispatcher would fire, be skipped for free, and fire again on the
             * next tick for ever.
             */
            await deferFire(row.id, backoff);
            continue;
          }
        }
        const verdict = await input.admit(mapBin(row));
        if (!verdict.ok && verdict.quiet) {
          // A refusal about *this session's surface*, not about the bin: skipped
          // as losing the race is, with no refusal row and no fire deferral, so
          // a surface that can do the work is fired as soon as it would have
          // been. Deferring here would let a session that keeps asking push the
          // right surface's fire back for as long as it asked.
          continue;
        }
        if (!verdict.ok) {
          if (sessionRef) {
            await recordSessionRefusal({
              binId: row.id,
              sessionRef,
              reason: verdict.reason ?? 'No open item in this bin is admissible for this session.',
              projectId: row.project_id,
              orchestrationId: row.orchestration_id,
              workerId: input.workerId,
              notLaterThan: verdict.retryNotLaterThan ?? null,
            });
          }
          continue;
        }
      }

      const leaseId = newId('bls');
      const at = binNow();
      const leaseMs = leaseForContract(row.completion_contract, input.leaseMs);
      const expires = plusMs(at, leaseMs);
      const nextGeneration = row.lease_generation + 1;
      const takeover = row.state === 'LEASED';
      /*
       * The session this lease is recorded as, which every lineage reader takes
       * as *who did the work*: the factory review floor at ingest, the
       * implementing-session set it is compared against, and the capability
       * audit. `session_ref` is optional on `brain_check_in`, and admission
       * already falls back to the session Brain fired for this bin — so storing
       * only the reported value let a reviewer be admitted on that fallback and
       * then refused at ingest for having "recorded no session", with a
       * COMPLETE bin nothing retries and a fresh review bin fired every tick;
       * and an implementer that omitted it was absent from the set its reviewer
       * must be independent of. Brain's own record of the fire is the identity
       * §24 says a session comes from. With neither, it stays null and every
       * reader still fails closed.
       */
      const leaseSession =
        input.sessionRef ??
        (await firedSessionForArrival(row.id, row.lease_generation, input.credentialId));

      // Everything that decides ownership is in this one statement. There is no
      // read-then-write window for a race to live in, and the generation the
      // caller last saw is carried in the clause rather than trusted.
      const result = await db.run(
        `UPDATE bins
            SET state = 'LEASED',
                lease_generation = ?,
                lease_id = ?,
                worker_id = ?,
                lease_credential_id = ?,
                lease_session_ref = ?,
                leased_at = ?,
                heartbeat_at = ?,
                lease_expires_at = ?,
                lease_renewals = 0,
                attempt_count = attempt_count + 1,
                -- Somebody eligible took it, so the fire backoff has done its
                -- job and must not outlive the condition that set it.
                dispatch_not_before = NULL,
                updated_at = ?
          WHERE id = ?
            AND lease_generation = ?
            AND ${DISPATCHABLE_SQL}`,
        [
          nextGeneration,
          leaseId,
          input.workerId,
          input.credentialId ?? null,
          bounded(leaseSession, 200),
          at,
          at,
          expires,
          at,
          row.id,
          row.lease_generation,
          at,
        ],
      );

      if (result.changes !== 1) continue; // Somebody else won it. Ordinary.

      /*
       * The lease is committed. From here nothing may turn the assignment into
       * an error, because the caller would then tell the worker it was given
       * nothing while the bin sits LEASED to it with an attempt spent, stranded
       * until the lease expires. The re-read falls back to the row this pass
       * already holds with the lease written onto it, and the event and the
       * arrival credit are best effort: losing a ledger row to a database that
       * did not answer is a smaller harm than losing the bin.
       */
      let bin: Bin | null = null;
      try {
        bin = await getBin(row.id);
      } catch (error) {
        console.warn('[bins] assigned, and the re-read failed; answering from the claimed row:', (error as Error).message);
      }
      bin ??= mapBin({
        ...row,
        state: 'LEASED',
        lease_generation: nextGeneration,
        lease_id: leaseId,
        worker_id: input.workerId,
        lease_credential_id: input.credentialId ?? null,
        leased_at: at,
        heartbeat_at: at,
        lease_expires_at: expires,
        attempt_count: row.attempt_count + 1,
      } as BinRow);

      await recordBinEvent({
        eventType: takeover ? 'BIN_TAKEOVER' : 'BIN_ASSIGNED',
        binId: bin.id,
        projectId: bin.projectId,
        layerId: bin.layerId,
        orchestrationId: bin.orchestrationId,
        workerId: input.workerId,
        sessionRef: input.sessionRef ?? null,
        leaseId,
        leaseGeneration: nextGeneration,
        attempt: bin.attemptCount,
        durationMs: bin.readyAt ? new Date(at).getTime() - new Date(bin.readyAt).getTime() : null,
        // The credential id — an identifier, never the secret — is what lets a
        // later arrival be told apart from the activation already holding this
        // lease (`firedSessionForArrival`).
        measures: {
          leaseMs,
          queueWaitMs: bin.readyAt ? new Date(at).getTime() - new Date(bin.readyAt).getTime() : null,
          credentialId: input.credentialId ?? null,
        },
        outcome: takeover ? 'TAKEOVER' : 'ASSIGNED',
      }).catch(async (error: unknown) => {
        console.warn('[bins] assigned, and the assignment event could not be written:', (error as Error).message);
        await keepArrivalEvidence(error, input.workerId, input.sessionRef ?? null);
      });

      await creditDispatchArrival(
        row.id,
        row.lease_generation,
        input.workerId,
        input.credentialId ?? null,
        input.sessionRef ?? null,
      ).catch(async (error: unknown) => {
        console.warn('[bins] assigned, and the arrival credit could not be written:', (error as Error).message);
        await keepArrivalEvidence(error, input.workerId, input.sessionRef ?? null);
      });

      return { bin, leaseId, leaseGeneration: nextGeneration, leaseExpiresAt: expires, takeover };
    }
  }
  return null;
}

/**
 * A session took a lease and the row saying so could not be written.
 *
 * The `BIN_ASSIGNED` event is what tells the no-show pass that a fired session
 * arrived and took *other* work (`refusedOnArrival`), and the arrival credit is
 * the other half. Losing both to a pool timeout left the fire reading as
 * unanswered, so a session that was working charged its surface a no-show. The
 * arrival is held in memory as evidence instead — the same row an unserved
 * arrival writes, scoped to the session — and the failure is noted where it was
 * felt. Never throws: it runs inside a failure it is reporting.
 */
async function keepArrivalEvidence(error: unknown, workerId: string, sessionRef: string | null): Promise<void> {
  try {
    const { classifyInfraFailure, noteInfraFailure } = await import('../db/infra.ts');
    const kind = classifyInfraFailure(error);
    if (!kind) return;
    noteInfraFailure(kind, 'check_in:assign');
    const { recordUnservedArrival } = await import('../services/infra/incidents.ts');
    recordUnservedArrival({ workerId, sessionRef, kind: 'ARRIVED_ASSIGNMENT_UNRECORDED' });
  } catch {
    // Evidence is a convenience on top of the lease, which is already taken.
  }
}

/**
 * The fired session arrived. Credit it to the surface that was fired.
 *
 * A no-show streak only means something if something clears it, and until this
 * existed nothing did. Every successful fire advanced `consecutive_no_shows`
 * and no production path ever recorded an arrival, so three fires at a
 * perfectly healthy Routine made it a quarantine candidate — a health signal
 * pointing the opposite way to reality. `bindRoutineWorker` said "the check-in
 * path fills it in" about a check-in path that was never wired.
 *
 * Attribution is from the dispatch that produced this worker — the SENT intent
 * at the generation this assignment has just superseded — and never from
 * anything the worker said about itself. A body field naming a Routine would be
 * the same mistake §19 already refuses for queue ownership.
 *
 * A takeover of an expired lease credits nothing, because the intent at *that*
 * generation was the previous owner's and its session genuinely did not finish.
 * The lookup finding no row is the ordinary case for a bin that was never
 * dispatched at all, and it is silent on purpose.
 */
async function creditDispatchArrival(
  binId: string,
  leaseGeneration: number,
  workerId: string,
  credentialId: string | null,
  sessionRef: string | null,
): Promise<void> {
  const row = await getDb().get<{ routine_id: string | null; session_ref: string | null }>(
    `SELECT routine_id, session_ref FROM bin_dispatch
      WHERE bin_id = ? AND lease_generation = ? AND state = 'SENT' AND routine_id IS NOT NULL`,
    [binId, leaseGeneration],
  );
  const routineId = row?.routine_id;
  if (!routineId) return;

  /*
   * Whoever took the bin is not necessarily whom Brain fired for it.
   *
   * With one worker identity on every surface that difference was invisible
   * and harmless. With four people each holding their own connector it is the
   * ordinary case: a session that finished its own bin asks for another and is
   * handed the oldest ready one — which Brain has just fired at somebody
   * else's Routine. Crediting that arrival to the fired Routine cleared a
   * no-show nobody answered and, worse, wrote the arriving credential into
   * `worker_sessions` as executing under the *other person's account*, first
   * observation winning for ever — the lineage every audit tier, every
   * `executor_account_id` and every surface proof is read from.
   *
   * So a worker that is not the one this Routine is bound to is credited only
   * when it is provably the session Brain fired: the provider session it
   * reports matches the one on the dispatch row, both written by Brain or by
   * the provider and neither supplied as a claim about ownership. That keeps
   * the one case the surface proof exists for — a Routine configured with the
   * wrong connector, whose fire genuinely ran on this account under another
   * identity — and it is what `proveSurface` reads to call it a FAULT.
   * Anything else is left uncredited, which is the fail-closed direction: an
   * attribution that cannot be established reads as absent, never as a guess.
   * The assignment itself is untouched and `BIN_ASSIGNED` already records who
   * took the bin.
   */
  const fired = await getRoutine(routineId);
  const sameFire = sameProviderSession(row.session_ref, sessionRef);
  if (fired?.workerId && fired.workerId !== workerId && !sameFire) return;
  /*
   * The pooled half of the same defect. One Factory worker served by four
   * accounts is one worker id — but four connectors, so four credentials, and
   * a sibling account's session taking a bin fired at this Routine is the
   * ordinary case there too. Where both sides name a provider session and they
   * differ, this is provably not the fired session, and crediting it would
   * write the sibling's credential into `worker_sessions` under this account.
   * Where either side names none, nothing is known and the old behaviour —
   * credit the surface that was fired — stands.
   */
  if (
    normalizeSessionRef(row.session_ref) !== null &&
    normalizeSessionRef(sessionRef) !== null &&
    !sameFire
  ) {
    return;
  }

  await recordRoutineCheckIn(routineId);
  // Observed, not declared. Refused rather than re-pointed when the row already
  // names a different identity; the operator's `bind-worker` is for that case
  // and a silent overwrite here would hide it.
  await bindRoutineWorker(routineId, workerId);

  /*
   * And which account this authenticated session is executing under.
   *
   * The same dispatch row, the same rule, one more fact — and it is the fact
   * `research_passes.executor_account_id` needed and never had. The static
   * worker -> Routine binding cannot answer it once one worker is bound to
   * more than one Routine, which is exactly the shape production is in; the
   * dispatch always could, because Brain chose the surface it fired.
   *
   * Nothing is written when the Routine does not resolve to an account: an
   * attribution that cannot be established must read as absent rather than as
   * a guess, which is the fail-closed rule `lineageForWorker` already applies.
   */
  if (!credentialId) return;
  const routine = fired;
  if (!routine?.accountId) return;
  await recordWorkerSession({
    sessionRef: credentialId,
    workerId,
    routineId,
    accountId: routine.accountId,
    binId,
    leaseGeneration,
  });
  /*
   * And which connector this Routine's sessions authenticate through — the
   * OAuth client of the credential, attributed to this Routine's account. Only
   * from proof: a matched provider session, or a worker whose Routines are all
   * in one account. A failure here must never undo the assignment it rides on.
   */
  try {
    await observeConnectorArrival({ routineId, workerId, credentialId, proven: sameFire });
  } catch {
    // Attribution is evidence, not a precondition; the tick's reconciliation retries it.
  }
}

/* ------------------------------------------------------------------------- */
/* Ownership-sensitive operations                                             */
/* ------------------------------------------------------------------------- */

export interface BinProof {
  binId: string;
  leaseId: string;
  leaseGeneration: number;
  /** From the authenticated principal. */
  workerId: string;
}

export type BinLeaseOutcome = 'OK' | 'NOT_OWNER';

/**
 * The clause every ownership-sensitive statement carries.
 *
 * Item, lease, generation, the worker from the principal, the LEASED state and
 * an unexpired lease. A worker whose lease expired while it was busy comes back
 * holding generation 4 against a row now on 5 and matches nothing: it cannot
 * resurrect the bin, overwrite the new owner's work, or report success for a
 * mission somebody else is already redoing.
 */
function ownershipClause(): string {
  return `id = ? AND state = 'LEASED' AND lease_id = ? AND lease_generation = ?
            AND worker_id = ? AND lease_expires_at > ?`;
}

function ownershipParams(proof: BinProof, now: string): SqlParam[] {
  return [proof.binId, proof.leaseId, proof.leaseGeneration, proof.workerId, now];
}

export async function proveBinOwnership(proof: BinProof): Promise<Bin | null> {
  const now = binNow();
  const row = await getDb().get<BinRow>(
    `SELECT * FROM bins WHERE ${ownershipClause()}`,
    ownershipParams(proof, now),
  );
  return row ? mapBin(row) : null;
}

export async function heartbeatBin(
  proof: BinProof,
  leaseMs?: number,
): Promise<{ outcome: BinLeaseOutcome; expiresAt: string | null }> {
  const now = binNow();
  /*
   * The contract's floor applies here too, and this is the place it actually
   * had to.
   *
   * This statement *assigns* `lease_expires_at` rather than extending it, so a
   * worker that heartbeats asking for less than it asked for at check-in
   * shortens its own lease — and the only clamp underneath was
   * `MIN_BIN_LEASE_MS`, thirty seconds. That is how
   * `bin_43915e4f93ca4e3db111` came to be retired at 08:09:41 having been
   * taken over at 07:56:35 under a fifteen-minute lease: four renewals, and an
   * expiry earlier than the takeover's own. The worker was still working; its
   * next heartbeat is on the events as a stale write.
   *
   * One read by primary key, which is what it costs to ask the row what its
   * work is rather than trusting the caller's number for it.
   */
  const row = await getDb().get<{ completion_contract: string }>(
    `SELECT completion_contract FROM bins WHERE id = ?`,
    [proof.binId],
  );
  const expires = plusMs(now, leaseForContract(row?.completion_contract ?? '', leaseMs));
  const result = await getDb().run(
    `UPDATE bins SET heartbeat_at = ?, lease_expires_at = ?, lease_renewals = lease_renewals + 1,
       updated_at = ? WHERE ${ownershipClause()}`,
    [now, expires, now, ...ownershipParams(proof, now)],
  );
  if (result.changes !== 1) {
    await recordBinEvent({
      eventType: 'BIN_STALE_WRITE',
      binId: proof.binId,
      workerId: proof.workerId,
      leaseId: proof.leaseId,
      leaseGeneration: proof.leaseGeneration,
      outcome: 'REJECTED',
      reason: 'heartbeat after lease loss',
    });
    return { outcome: 'NOT_OWNER', expiresAt: null };
  }
  await recordBinEvent({
    eventType: 'BIN_HEARTBEAT',
    binId: proof.binId,
    workerId: proof.workerId,
    leaseId: proof.leaseId,
    leaseGeneration: proof.leaseGeneration,
    outcome: 'RENEWED',
  });
  return { outcome: 'OK', expiresAt: expires };
}

export async function checkpointBin(
  proof: BinProof,
  checkpoint: Record<string, unknown>,
): Promise<BinLeaseOutcome> {
  const body = toJson(checkpoint);
  if (Buffer.byteLength(body, 'utf8') > MAX_CHECKPOINT_BYTES) {
    throw new Error(`A checkpoint may be at most ${MAX_CHECKPOINT_BYTES} bytes.`);
  }
  const now = binNow();
  const result = await getDb().run(
    `UPDATE bins SET checkpoint = ?, checkpoint_at = ?, updated_at = ? WHERE ${ownershipClause()}`,
    [body, now, now, ...ownershipParams(proof, now)],
  );
  if (result.changes !== 1) {
    await recordBinEvent({
      eventType: 'BIN_STALE_WRITE',
      binId: proof.binId,
      workerId: proof.workerId,
      leaseId: proof.leaseId,
      leaseGeneration: proof.leaseGeneration,
      outcome: 'REJECTED',
      reason: 'checkpoint after lease loss',
    });
    return 'NOT_OWNER';
  }
  await recordBinEvent({
    eventType: 'BIN_CHECKPOINT',
    binId: proof.binId,
    workerId: proof.workerId,
    leaseId: proof.leaseId,
    leaseGeneration: proof.leaseGeneration,
    outcome: 'RECORDED',
  });
  return 'OK';
}

/**
 * Give the bin back without finishing it.
 *
 * The generation advances, which is what makes the release immediate: the
 * releasing worker's own proof stops matching the moment it succeeds, and the
 * bin earns a fresh dispatch intent because the intent key contains the
 * generation. Recovery and voluntary release are therefore the same path.
 */
export async function releaseBin(proof: BinProof, reason?: string | null): Promise<BinLeaseOutcome> {
  const now = binNow();
  const result = await getDb().run(
    `UPDATE bins
        SET state = 'READY', lease_generation = lease_generation + 1,
            lease_id = NULL, worker_id = NULL, lease_credential_id = NULL,
            leased_at = NULL, heartbeat_at = NULL, lease_expires_at = NULL,
            ready_at = ?, updated_at = ?
      WHERE ${ownershipClause()}`,
    [now, now, ...ownershipParams(proof, now)],
  );
  if (result.changes !== 1) return 'NOT_OWNER';
  await recordBinEvent({
    eventType: 'BIN_RELEASED',
    binId: proof.binId,
    workerId: proof.workerId,
    leaseId: proof.leaseId,
    leaseGeneration: proof.leaseGeneration,
    outcome: 'RELEASED',
    reason: reason ?? null,
  });
  return 'OK';
}

/**
 * Finish a bin, in whichever terminal state the *contract* decided.
 *
 * Never called because a worker said it was done. The only caller is the
 * completion service, after its contract evaluated true against durable rows.
 */
export async function finishBin(
  proof: BinProof,
  input: { state: Extract<BinState, 'COMPLETE' | 'FAILED' | 'NEEDS_HUMAN'>; reason: string },
): Promise<BinLeaseOutcome> {
  const now = binNow();

  /*
   * Read `leased_at` before the swap clears it.
   *
   * This is a read-then-write and is deliberately not part of any decision:
   * the UPDATE below still carries the whole ownership proof, so a stale read
   * here cannot let anyone finish a bin they do not hold. It buys the one
   * number an activation report cannot reconstruct afterwards — how long the
   * execution actually took — because the columns it would be derived from are
   * cleared by this very statement. Without it `medianActivationMs` is null
   * forever and the simulator has no observed sample to replay, which is
   * exactly what production showed.
   */
  const before = await getBin(proof.binId);
  const result = await getDb().run(
    `UPDATE bins
        SET state = ?, lease_generation = lease_generation + 1,
            lease_id = NULL, worker_id = NULL, lease_credential_id = NULL,
            leased_at = NULL, heartbeat_at = NULL, lease_expires_at = NULL,
            terminal_reason = ?, completed_at = ?, updated_at = ?
      WHERE ${ownershipClause()}`,
    [input.state, bounded(input.reason, MAX_REASON_CHARS), now, now, ...ownershipParams(proof, now)],
  );
  if (result.changes !== 1) return 'NOT_OWNER';
  const durationMs =
    before?.leasedAt && before.leaseId === proof.leaseId
      ? Math.max(0, new Date(now).getTime() - new Date(before.leasedAt).getTime())
      : null;
  await recordBinEvent({
    eventType: 'BIN_TERMINAL',
    binId: proof.binId,
    workerId: proof.workerId,
    leaseId: proof.leaseId,
    leaseGeneration: proof.leaseGeneration,
    durationMs,
    outcome: input.state,
    reason: input.reason,
  });
  return 'OK';
}

/**
 * A completion the contract refused.
 *
 * The bin stays leased and the worker keeps working; what changes is that the
 * reason is written down and counted. A verdict nobody can trace is not
 * auditable, and a worker that asks to finish four times without the records
 * changing is a fact worth having.
 */
export async function recordBinRefusal(proof: BinProof, reason: string): Promise<BinLeaseOutcome> {
  const now = binNow();
  const result = await getDb().run(
    `UPDATE bins SET last_refusal = ?, refusal_count = refusal_count + 1, updated_at = ?
      WHERE ${ownershipClause()}`,
    [bounded(reason, MAX_REASON_CHARS), now, ...ownershipParams(proof, now)],
  );
  if (result.changes !== 1) return 'NOT_OWNER';
  await recordBinEvent({
    eventType: 'BIN_COMPLETION_REFUSED',
    binId: proof.binId,
    workerId: proof.workerId,
    leaseId: proof.leaseId,
    leaseGeneration: proof.leaseGeneration,
    outcome: 'REFUSED',
    reason,
  });
  return 'OK';
}

/**
 * Terminalize a bin nobody currently holds.
 *
 * For the reconciliation pass, which decides what to do with a bin that is
 * nonterminal, unleased and out of attempts. Guarded on the generation so it
 * cannot race an assignment that happened a moment ago.
 *
 * ---------------------------------------------------------------------------
 * "Unleased" has to mean *nobody holds it*, and for a long time it meant READY
 * ---------------------------------------------------------------------------
 *
 * The match was `state IN ('READY','DRAFT')`, and §19 is explicit that **an
 * expired lease is claimable work** — a bin whose holder died is not held, and
 * every other reader in this file already treats it that way:
 * `DISPATCHABLE_SQL` offers it, `isDispatchable` offers it, and `reconcileBins`
 * counts it as healthy *while it still has attempts*.
 *
 * So the one state this could not reach was the one it existed for: a bin whose
 * **final** attempt ended by the lease lapsing rather than by an explicit
 * release. It is LEASED, its lease is dead, and its budget is spent — refused
 * by the assigner, refused by the dispatcher, and unreachable by the pass whose
 * whole job is to turn exactly that into one decision. `reconcileBins` then
 * read the failed UPDATE as *somebody assigned it between the read and the
 * write. Ordinary.* and counted it healthy, every tick, for ever.
 *
 * That is §24's sentence at yet another altitude, and worse than the usual
 * shape: there was no state saying a person was needed, so nothing was waiting
 * and nothing was stuck — the bin simply stopped existing as far as every
 * surface was concerned.
 *
 * The widening is narrow. An expired lease only, compared to the clock in the
 * statement that makes the change; the fencing generation still guards it, so a
 * real assignment a moment ago (which advances the generation) matches nothing;
 * and the lease columns are cleared in the same statement, because a terminal
 * bin carrying a dead lease id is a row two readers would disagree about.
 */
export async function terminateUnleasedBin(
  binId: string,
  leaseGeneration: number,
  state: Extract<BinState, 'FAILED' | 'NEEDS_HUMAN' | 'CANCELLED'>,
  reason: string,
): Promise<boolean> {
  const now = binNow();
  const result = await getDb().run(
    `UPDATE bins SET state = ?, terminal_reason = ?, completed_at = ?, updated_at = ?,
            lease_id = NULL, worker_id = NULL, lease_credential_id = NULL,
            leased_at = NULL, heartbeat_at = NULL, lease_expires_at = NULL
      WHERE id = ? AND lease_generation = ?
        AND (state IN ('READY', 'DRAFT')
             OR (state = 'LEASED' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))`,
    [state, bounded(reason, MAX_REASON_CHARS), now, now, binId, leaseGeneration, now],
  );
  if (result.changes !== 1) return false;
  await recordBinEvent({
    eventType: 'BIN_TERMINAL',
    binId,
    leaseGeneration,
    outcome: state,
    reason,
  });
  return true;
}

/**
 * Close a bin nobody holds because its contract is already satisfied (§85).
 *
 * The free research lane drains a packet's work items from the queue without
 * leasing the bin, so when the packet files there is no session to call
 * `brain_bin_complete`. The caller has evaluated the contract against Brain's
 * own rows first; this is only the guarded write, on the generation it read.
 */
export async function completeUnleasedBin(binId: string, leaseGeneration: number, reason: string): Promise<boolean> {
  const now = binNow();
  const result = await getDb().run(
    `UPDATE bins SET state = 'COMPLETE', terminal_reason = ?, completed_at = ?, updated_at = ?
      WHERE id = ? AND lease_generation = ? AND state IN ('READY', 'DRAFT', 'NEEDS_HUMAN')`,
    [bounded(reason, MAX_REASON_CHARS), now, now, binId, leaseGeneration],
  );
  if (result.changes !== 1) return false;
  await recordBinEvent({ eventType: 'BIN_TERMINAL', binId, leaseGeneration, outcome: 'COMPLETE', reason });
  return true;
}

/**
 * Expired leases, for metrics.
 *
 * Deliberately not load-bearing: an expired lease is already claimable work, so
 * deleting this function changes nothing about recovery. It exists so that a
 * report can say how often it happened.
 */
/**
 * A person has decided what happens to a bin that asked for one.
 *
 * Deliberately not folded into `terminateUnleasedBin`. That function matches
 * only READY or DRAFT, and that narrowness is what makes it safe to point at a
 * list — it cannot take a bin a worker is holding, and it cannot rewrite one
 * that finished. Adding NEEDS_HUMAN to its match would widen every existing
 * caller to reach a state none of them mean to touch.
 *
 * So this is its own statement, guarded the same way and matching exactly the
 * one state that means "waiting for a human": the bin keeps its events, its
 * unit results and its whole failure history, and gains a terminal reason
 * saying who ended it and why. Escalation is not erased by being answered.
 */
export async function resolveNeedsHumanBin(
  binId: string,
  leaseGeneration: number,
  state: Extract<BinState, 'CANCELLED' | 'FAILED'>,
  reason: string,
): Promise<boolean> {
  const now = binNow();
  const result = await getDb().run(
    `UPDATE bins SET state = ?, terminal_reason = ?, completed_at = ?, updated_at = ?
      WHERE id = ? AND lease_generation = ? AND state = 'NEEDS_HUMAN'`,
    [state, bounded(reason, MAX_REASON_CHARS), now, now, binId, leaseGeneration],
  );
  if (result.changes !== 1) return false;
  await recordBinEvent({
    eventType: 'BIN_TERMINAL',
    binId,
    leaseGeneration,
    outcome: state,
    reason,
  });
  return true;
}

export async function sweepExpiredBinLeases(): Promise<number> {
  const now = binNow();
  const rows = await getDb().all<BinRow>(
    `SELECT * FROM bins WHERE state = 'LEASED' AND lease_expires_at <= ?`,
    [now],
  );
  for (const row of rows) {
    await recordBinEvent({
      eventType: 'BIN_LEASE_EXPIRED',
      binId: row.id,
      projectId: row.project_id,
      workerId: row.worker_id,
      leaseId: row.lease_id,
      leaseGeneration: row.lease_generation,
      attempt: row.attempt_count,
      outcome: 'EXPIRED',
    });
  }
  return rows.length;
}

/* ------------------------------------------------------------------------- */
/* Unit results                                                               */
/* ------------------------------------------------------------------------- */

export interface PutUnitResultInput {
  binId: string;
  unitKey: string;
  workItemId?: string | null;
  value: string;
  contentHash: string;
  leaseId: string | null;
  leaseGeneration: number | null;
  submittedBy?: string | null;
}

/**
 * Store one unit's answer, once.
 *
 * `UNIQUE (bin_id, unit_key)` and `ON CONFLICT DO NOTHING`: a redelivered
 * submission collides with the row it already wrote rather than producing a
 * second, which is the Step 6 shape applied to the smallest possible effect.
 * Returns whether this call was the one that inserted.
 */
export interface PutUnitResultOutcome {
  stored: boolean;
  corrected: boolean;
  previousHash: string | null;
  /** Set when the value was refused for its size, with the limit that refused it. */
  tooLarge?: { limit: number; received: number };
}

/**
 * Store a unit's answer, or correct one already stored.
 *
 * Originally this was `ON CONFLICT DO NOTHING`, on the reasoning that a stored
 * result is a record and records are not overwritten. Production disagreed in
 * the most direct way available: a worker submitted a truncated sha-256 for one
 * unit, Brain correctly refused the bin's completion three times, and the
 * worker could not fix it — every correction came back DUPLICATE. It released
 * the bin saying so, exhausted its attempts, and the bin was permanently dead
 * from one transcription slip.
 *
 * First-write-wins is the wrong rule here, and the reason it is safe to change
 * is the same reason the refusal worked: **Brain recomputes the value itself.**
 * A correction cannot launder a wrong answer past the contract — it only lets a
 * worker try again at the thing Brain will check anyway. Refusing corrections
 * does not buy integrity; it only converts a recoverable mistake into a dead
 * bin.
 *
 * §17 — no new evidence silently overwriting old evidence — is honoured by the
 * word *silently*: the replaced content hash is returned and written into the
 * append-only `bin_events` row, so every value a unit ever held stays in the
 * history even though only the current one is in this table.
 *
 * A correction is refused once the bin is no longer leased by the caller, so a
 * completed bin's results are immutable and a worker that lost its lease cannot
 * rewrite the winner's work. That proof lives inside both statements rather
 * than in a check before them — the ownership the caller last saw is carried in
 * the clause, so there is no read-then-write window for a race to live in.
 */
export async function putBinUnitResult(
  input: PutUnitResultInput,
): Promise<PutUnitResultOutcome> {
  const db = getDb();
  const at = binNow();
  /*
   * Refused rather than truncated.
   *
   * Truncating is the one behaviour that cannot be recovered from: the worker is
   * told its answer is stored, Brain cannot read it, and the reason it gives names
   * the symptom. A refusal that carries the limit is something a worker can act
   * on, and nothing is written — so the attempt it would otherwise have spent on
   * an unreadable value is still there to spend on a shorter one.
   */
  if (input.value.length > MAX_UNIT_VALUE_CHARS) {
    return {
      stored: false,
      corrected: false,
      previousHash: null,
      tooLarge: { limit: MAX_UNIT_VALUE_CHARS, received: input.value.length },
    };
  }
  const value = input.value;

  const inserted = await db.run(
    `INSERT INTO bin_unit_results (id, bin_id, unit_key, work_item_id, value, content_hash,
       lease_id, lease_generation, submitted_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (bin_id, unit_key) DO NOTHING`,
    [
      newId('bur'),
      input.binId,
      input.unitKey,
      input.workItemId ?? null,
      value,
      input.contentHash,
      input.leaseId,
      input.leaseGeneration,
      input.submittedBy ?? null,
      at,
    ],
  );
  if (inserted.changes === 1) return { stored: true, corrected: false, previousHash: null };

  // Something is already there. Read what it was, so the event can say what the
  // correction replaced, then swap it under the caller's own lease.
  const existing = await db.get<BinUnitResultRow>(
    `SELECT * FROM bin_unit_results WHERE bin_id = ? AND unit_key = ?`,
    [input.binId, input.unitKey],
  );
  if (!existing) return { stored: false, corrected: false, previousHash: null };
  if (existing.content_hash === input.contentHash) {
    return { stored: false, corrected: false, previousHash: existing.content_hash };
  }

  const updated = await db.run(
    `UPDATE bin_unit_results
        SET value = ?, content_hash = ?, work_item_id = ?,
            lease_id = ?, lease_generation = ?, submitted_by = ?, created_at = ?
      WHERE bin_id = ? AND unit_key = ? AND content_hash = ?
        AND EXISTS (
          SELECT 1 FROM bins b
           WHERE b.id = bin_unit_results.bin_id
             AND b.state = 'LEASED'
             AND b.lease_id = ?
             AND b.lease_generation = ?
             AND b.worker_id = ?
             AND b.lease_expires_at > ?
        )`,
    [
      value,
      input.contentHash,
      input.workItemId ?? null,
      input.leaseId,
      input.leaseGeneration,
      input.submittedBy ?? null,
      at,
      input.binId,
      input.unitKey,
      existing.content_hash,
      input.leaseId,
      input.leaseGeneration,
      input.submittedBy ?? null,
      at,
    ],
  );
  if (updated.changes !== 1) {
    return { stored: false, corrected: false, previousHash: existing.content_hash };
  }
  return { stored: true, corrected: true, previousHash: existing.content_hash };
}

export async function listBinUnitResults(binId: string): Promise<BinUnitResult[]> {
  const rows = await getDb().all<BinUnitResultRow>(
    `SELECT * FROM bin_unit_results WHERE bin_id = ? ORDER BY unit_key`,
    [binId],
  );
  return rows.map(mapBinUnitResult);
}

/* ------------------------------------------------------------------------- */
/* Dispatch intent                                                            */
/* ------------------------------------------------------------------------- */

/**
 * Record that this bin, at this generation, deserves a worker.
 *
 * `ON CONFLICT DO NOTHING` on `(bin_id, lease_generation)` is the whole
 * idempotency story. While a bin sits READY at generation 4, every dispatcher
 * tick attempts this insert and every one after the first does nothing. When a
 * lease expires the generation advances and the bin legitimately earns a fresh
 * intent — recovery expressed by the same key rather than by a special path.
 *
 * **A superseded intent is not an intent, and the key must not say it is.**
 * `supersedeStaleIntents` retires a PENDING intent the moment its bin stops
 * being dispatchable — but several things make a bin undispatchable *without
 * advancing its generation*: brain-only mode admitting only BRAIN_IMPROVEMENT
 * (`purposeAdmitsSql`), an owner-directed goal not yet reaching the bin, the
 * attempt budget running out before `regrantBinAttempts` or
 * `creditBinAttempt` gives some back, a goal hold. When that passes the bin is
 * READY, admitted and fireable at the same generation, and the insert above
 * collided with the SUPERSEDED row and wrote nothing, for ever: the assigner
 * would hand the bin out, the watchdog counted it as ROUTINES executable work,
 * and the tick had nothing to fire — "B-1: ROUTINES pool idle with 42 waiting
 * items, 0 running, capacity 12"; "bin assignment and dispatch tick missing"
 * (OPERATOR:RECURRING_OPERATIONAL_FAILURE:cb2275f23a4f3ba9). `releaseGoalHold`
 * answered one of those causes by hand; this answers all of them at the one
 * place every intent is made. The supersede is put back to PENDING, due now,
 * guarded in the statement on the bin being dispatchable at that generation,
 * its attempt history untouched — so a bin that flaps is bounded by the
 * intent's own ceiling, and an ABANDONED intent (which gave up for its own
 * reason, owned by `rearmStrandedIntents`) is never touched here.
 *
 * Returns true when this call created the intent or put a superseded one back.
 */
export async function ensureDispatchIntent(
  bin: Pick<Bin, 'id' | 'projectId' | 'leaseGeneration'>,
): Promise<boolean> {
  const at = binNow();
  const result = await getDb().run(
    `INSERT INTO bin_dispatch (id, bin_id, lease_generation, state, attempt_count, max_attempts,
       next_attempt_at, created_at, updated_at)
     VALUES (?, ?, ?, 'PENDING', 0, ?, ?, ?, ?)
     ON CONFLICT (bin_id, lease_generation) DO NOTHING`,
    [newId('bdp'), bin.id, bin.leaseGeneration, 5, at, at, at],
  );
  let revived = false;
  if (result.changes !== 1) {
    const put = await getDb().run(
      `UPDATE bin_dispatch SET state = 'PENDING', next_attempt_at = ?, updated_at = ?
        WHERE bin_id = ? AND lease_generation = ? AND state = 'SUPERSEDED'
          AND EXISTS (SELECT 1 FROM bins WHERE bins.id = bin_dispatch.bin_id
                        AND bins.lease_generation = bin_dispatch.lease_generation AND ${DISPATCHABLE_SQL})`,
      [at, at, bin.id, bin.leaseGeneration, at],
    );
    revived = put.changes === 1;
  }
  if (result.changes === 1 || revived) {
    await recordBinEvent({
      eventType: 'DISPATCH_INTENT',
      binId: bin.id,
      projectId: bin.projectId,
      leaseGeneration: bin.leaseGeneration,
      outcome: 'PENDING',
      ...(revived
        ? { reason: 'The intent superseded while this bin was not dispatchable is put back: the bin is dispatchable again at the same generation.' }
        : {}),
    });
  }
  return result.changes === 1 || revived;
}

/**
 * The bin a recovery probe's session may take, or null when this session was
 * not started by a probe. Read in any probe state: once a session is a
 * probe's, it is never handed other work, even after the probe settled.
 */
async function recoveryBinForSession(sessionRef: string): Promise<string | null> {
  const key = normalizeSessionRef(sessionRef);
  if (!key) return null;
  const row = await getDb().get<{ bin_id: string | null }>(
    'SELECT bin_id FROM connector_recovery_probes WHERE session_key = ?',
    [key],
  );
  // A probe whose session matched but has no bin offers nothing at all.
  return row ? (row.bin_id ?? '__none__') : null;
}

/**
 * A check-in that reports no session, while a recovery probe of this worker is
 * waiting, from a credential no connector has been attributed.
 *
 * It may be the probe's own session, which left `session_ref` out — the field is
 * optional, and §27 records workers doing exactly that. Brain cannot tell, so it
 * fails closed: the arrival is offered nothing (a probe must never dispatch real
 * work on a surface Brain has quarantined), nothing is attributed from it, and
 * it is recorded on the probe's bin so the probe settles as AMBIGUOUS rather
 * than claiming that nothing it started reached Brain. A credential whose client
 * already belongs to a connector is some other surface's, and is unaffected.
 */
async function sessionlessDuringRecovery(workerId: string, credentialId: string | null): Promise<string | null> {
  const probe = await getDb().get<{ id: string; bin_id: string | null }>(
    `SELECT id, bin_id FROM connector_recovery_probes
      WHERE state = 'FIRED' AND worker_id = ?
        AND NOT EXISTS (SELECT 1 FROM oauth_tokens t JOIN connector_clients cc ON cc.client_id = t.client_id
                         WHERE t.id = ?)
      LIMIT 1`,
    [workerId, credentialId ?? ''],
  );
  if (!probe) return null;
  // One event per probe and credential: a session that keeps polling inside
  // the window must not write a row every time it asks.
  const seen = await getDb().get<{ hit: number }>(
    `SELECT 1 AS hit FROM bin_events
      WHERE bin_id = ? AND event_type = 'RECOVERY_PROBE_SESSIONLESS_ARRIVAL' AND worker_id = ? AND measures LIKE ?
      LIMIT 1`,
    [probe.bin_id, workerId, `%${credentialId ?? 'null'}%`],
  );
  if (seen) return '__none__';
  await recordBinEvent({
    eventType: 'RECOVERY_PROBE_SESSIONLESS_ARRIVAL',
    binId: probe.bin_id,
    workerId,
    outcome: 'OFFERED_NOTHING',
    reason:
      'A check-in by this worker reported no provider session while a recovery probe of it was waiting. ' +
      'It may be the probe’s own session, so it was offered nothing and nothing was attributed from it.',
    measures: { probeId: probe.id, credentialId },
  });
  return '__none__';
}

/**
 * A recovery probe's fire, recorded where every arrival reader already looks.
 *
 * A SENT `bin_dispatch` row at the bin's current generation is what
 * `creditDispatchArrival` and the pinned-bin guard read to decide that the
 * arriving session is the fired one. Written already SENT, with one attempt of
 * one, so the dispatcher never claims it and never fires the bin again: a
 * probe is one activation, and a second one would be a fire nobody asked for.
 * It writes `RECOVERY_PROBE_FIRED` rather than `DISPATCH_SENT`, because the
 * capacity ledger counts the second as useful-work activations and a probe is
 * not one.
 */
export async function recordRecoveryDispatch(input: {
  binId: string;
  projectId: string;
  routineId: string;
  routineRef: string;
  accountId: string;
  sessionRef: string;
  fireEventId: string | null;
  probeId: string;
}): Promise<string> {
  const bin = await getBin(input.binId);
  if (!bin) throw new Error(`No bin ${input.binId}.`);
  const id = newId('bdp');
  const at = binNow();
  await getDb().run(
    `INSERT INTO bin_dispatch (id, bin_id, lease_generation, state, attempt_count, max_attempts,
       next_attempt_at, routine_ref, routine_id, session_ref, fire_event_id, sent_at, created_at, updated_at)
     VALUES (?, ?, ?, 'SENT', 1, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.binId,
      bin.leaseGeneration,
      at,
      input.routineRef,
      input.routineId,
      bounded(input.sessionRef, 200),
      bounded(input.fireEventId, 200),
      at,
      at,
      at,
    ],
  );
  await recordBinEvent({
    eventType: 'RECOVERY_PROBE_FIRED',
    binId: input.binId,
    projectId: input.projectId,
    leaseGeneration: bin.leaseGeneration,
    routineRef: input.routineRef,
    routineId: input.routineId,
    accountId: input.accountId,
    sessionRef: input.sessionRef,
    provider: 'claude-routine',
    outcome: 'SENT',
    evidenceClass: 'MEASURED',
    measures: { probeId: input.probeId },
  });
  return id;
}

/**
 * A fire that nobody answered, and the bin it left with nothing coming for it.
 *
 * `services/dispatch/loop.ts` opens by saying why a fire is not sent at the
 * moment a bin becomes READY: *"The bin would sit READY forever with nothing
 * coming for it."* Production reached that state anyway, by a route the intent
 * table makes unavoidable.
 *
 * An intent is one row per `(bin_id, lease_generation)` — a UNIQUE index says
 * so — and `ensureDispatchIntent` is `ON CONFLICT DO NOTHING`, so a second row
 * at the same generation is impossible. `claimDispatchIntent` selects only
 * `PENDING` and `SENDING`, so a `SENT` one is never claimed again. And the
 * generation advances only when a worker takes a lease. Put those together and
 * a fired session that never arrives is terminal: no arrival, so no lease, so
 * no new generation, so no new intent, so no second fire. Ever.
 *
 * `bin_99775b55ce7d40549287` is the row. Fired 2026-09-10T22:22:08Z, no worker
 * checked in, `attempts 0/5`, `READY`, `gen 4`, fleet reporting
 * `in flight 0 · 1 eligible now` forty minutes later. Capacity available, work
 * waiting, and nothing that could connect them — with a filed report sitting
 * one audit role short of a verdict.
 *
 * The remedy is the shape everything else here uses: derive it from rows. A
 * `SENT` intent is a no-show when its bin is **still claimable at the very
 * generation that intent was created for** — a worker that arrived would have
 * taken a lease and advanced it, so same generation means nothing has been
 * handed out since — and when the fire is older than the in-flight window, so
 * this can never race an activation Brain still believes is running. The window
 * is passed in rather than read here, because `inFlightByRoutine` owns it and
 * two places holding the same number is how they come to disagree.
 *
 * **Claimable, not READY, and the correction is recorded rather than quietly
 * applied.** This asked `b.state = 'READY'`, which is the narrower sentence
 * the constant above `DISPATCHABLE_SQL` was written to stop being written a
 * fifth time — and is not the set a worker could be given, because §19's rule
 * is that an expired lease is claimable work. So the very condition this
 * function exists for has a second shape, and it is the one that costs more:
 * a worker that *arrives*, takes the lease, works, and then has its session
 * end mid-stage leaves the bin `LEASED` rather than `READY`. The lease lapses,
 * the dispatcher correctly fires again — and if *that* session never arrives,
 * this read could not see it, so the intent stayed `SENT` at a generation
 * nothing would ever advance.
 *
 * `bin_43915e4f93ca4e3db111` is the row, and it is a worse instance than the
 * one above because everything about it worked. Fired 14:32:41Z, assigned
 * 14:33:01Z, thirty-seven heartbeats, then nothing; lease expired 15:07:18Z;
 * refired 15:07:45Z at a session that never checked in. Nineteen hours later:
 * `LEASED`, `gen 1`, `attempts 1/2` — an attempt still unspent, a healthy
 * fleet beside it, and a factory campaign one integration short of its pull
 * request with nothing in the Brain that could fire for it again.
 *
 * Widening it changes nothing about what happens next. The reopened intent
 * goes back to `PENDING`, and the dispatcher's pre-fire re-read asks
 * `isDispatchable` again before spending anything — so a bin somebody took in
 * the meantime is refused there, as it always was. What the arriving worker
 * does with an expired lease is `assignNextBin`'s ordinary takeover: the
 * generation advances, the attempt is charged because the previous one
 * genuinely did not finish, and a late completion from the dead session
 * matches nothing.
 *
 * Bounded by the intent's own `max_attempts`, which was always there and had
 * nothing that could reach it. At the ceiling the row becomes `ABANDONED` —
 * the state the schema already defines as *attempts exhausted; recorded, never
 * silently dropped* — because five fires that all went unanswered is a surface
 * problem a person has to fix, and it must be legible rather than quiet.
 *
 * The swap is on `state = 'SENT'`, a value the claimant does not supply, so two
 * dispatchers reopening at once produce one reopen. Nothing else is touched:
 * the bin keeps its state, its generation and its refusals, and the intent
 * keeps its `session_ref`, its attempt count and its history.
 */
export async function reopenNoShowDispatches(
  staleAfterMs: number,
  limit: number,
): Promise<{ dispatchId: string; binId: string; outcome: 'REOPENED' | 'ABANDONED' }[]> {
  const now = binNow();
  const before = new Date(Date.parse(now) - Math.max(0, staleAfterMs)).toISOString();
  const rows = await getDb().all<{
    id: string;
    bin_id: string;
    project_id: string;
    lease_generation: number;
    attempt_count: number;
    max_attempts: number;
    bin_attempt_count: number;
    bin_max_attempts: number;
    routine_id: string | null;
    routine_ref: string | null;
    workload_class: string | null;
    sent_at: string;
    session_ref: string | null;
  }>(
    `SELECT d.id AS id,
            d.bin_id AS bin_id,
            b.project_id AS project_id,
            d.routine_id AS routine_id,
            d.routine_ref AS routine_ref,
            b.workload_class AS workload_class,
            d.lease_generation AS lease_generation,
            d.attempt_count AS attempt_count,
            d.max_attempts AS max_attempts,
            b.attempt_count AS bin_attempt_count,
            b.max_attempts AS bin_max_attempts,
            d.sent_at AS sent_at,
            d.session_ref AS session_ref
       FROM bin_dispatch d
       JOIN bins b ON b.id = d.bin_id
      WHERE d.state = 'SENT'
        AND d.sent_at IS NOT NULL
        AND d.sent_at <= ?
        AND ${claimableStateSql('b.')}
        AND b.lease_generation = d.lease_generation
        -- A recovery probe's fire is not ordinary work: an unanswered one is
        -- settled by the probe as NO_MCP and never charged to the surface.
        AND NOT EXISTS (SELECT 1 FROM connector_recovery_probes p WHERE p.bin_id = b.id)
      ORDER BY d.sent_at, d.rowid
      LIMIT ?`,
    [before, now, Math.max(1, limit)] as never[],
  );

  const out: { dispatchId: string; binId: string; outcome: 'REOPENED' | 'ABANDONED' }[] = [];
  for (const row of rows) {
    /*
     * Two budgets, and this read only ever asked about one of them.
     *
     * The intent's own `attempt_count` bounds how many times Brain will fire
     * for it. The **bin's** bounds whether there is any work left to fire for
     * at all — `DISPATCHABLE_SQL` carries `attempt_count < max_attempts`, so a
     * bin at its ceiling is refused by the assigner and by every one of the
     * dispatcher's four readers.
     *
     * Asking only the first one produced a loop that looked like progress and
     * was not: a bin whose own attempts were spent, still `READY` because
     * `reconcileBins` had not yet turned it into a decision, had its unanswered
     * intent put back to `PENDING` every window, for ever. Nothing was ever
     * fired — the pre-fire re-read correctly refused it — so the only visible
     * effect was a `DISPATCH_INTENT` row every thirty minutes on a bin nobody
     * could be sent for, and an intent that could never reach a terminal state
     * because the thing that advances its attempt counter is the claim it would
     * never get.
     *
     * Abandoning is strictly better than skipping. A skip leaves the row `SENT`
     * and the condition invisible; this closes the intent, says which budget
     * ran out, and leaves `reconcileBins` to turn the bin into the one decision
     * a person can answer. Every attempt and every event keeps its row.
     */
    const dispatchSpent = row.attempt_count >= row.max_attempts;
    const binSpent = row.bin_attempt_count >= row.bin_max_attempts;
    let exhausted = dispatchSpent || binSpent;
    /*
     * The session arrived and Brain refused it the bin — that is not a no-show.
     *
     * Production, 2026-09-29: Airyn's new Factory surface was fired for review
     * bins, and each fired session started, checked in and was refused by the
     * review-independence admission (`BIN_ASSIGNMENT_REFUSED`, same session id
     * as the fire). The bin stayed claimable at the fire's generation, so this
     * pass read each one as a surface that never answered, wrote
     * `DISPATCH_NO_SHOW`, and three of them quarantined a surface that was
     * starting sessions perfectly well — "cannot authorize", about a connector
     * that had authorized every one of them. The intent is still put back,
     * because the bin still needs a session that may take it; what is withheld
     * is the charge against the surface, since the refusal was Brain's.
     */
    /*
     * And the session arrived and took *other* work — not a no-show either.
     *
     * Production, 2026-09-30: the same surface was fired at 04:17 for three
     * review bins; each fired session checked in, was handed an implementation
     * bin instead (the assigner offers the oldest ready bin in scope, §27), and
     * implemented and pushed a unit two minutes later. The review bins stayed
     * claimable at the fire's generation, so all three read as unanswered and
     * the surface was quarantined at 04:47 for sessions that had just written
     * code. Brain has the fired session's id on the dispatch row, so an
     * arrival under that id on any bin, after the fire, is the answer.
     */
    const spellings = sessionSpellings(row.session_ref);
    const refusedOnArrival = await getDb().get<{ hit: number }>(
      `SELECT 1 AS hit FROM bin_events e
        -- DISPATCH_SESSION_ARRIVED and DISPATCH_WRONG_WORKER are written at
        -- check-in by services/fleet/arrivalIdentity.ts: the fired session
        -- arrived and took nothing (a lost race, or a Routine whose Claude
        -- connector authenticates as another worker). Either answered the fire;
        -- the second has its own quarantine with its own reason.
        WHERE e.event_type IN ('BIN_ASSIGNMENT_REFUSED', 'BIN_ASSIGNED', 'BIN_TAKEOVER',
                               'DISPATCH_SESSION_ARRIVED', 'DISPATCH_WRONG_WORKER')
          AND e.at >= ?
          AND e.session_ref IS NOT NULL
          AND e.session_ref IN (${spellings.length > 0 ? spellings.map(() => '?').join(', ') : "''"})
        LIMIT 1`,
      // Every spelling of the fired session: the worker reports it as
      // `claude-code-session_…` as well as `session_…`, and an arrival under
      // a spelling this did not list read as no arrival at all.
      [row.sent_at, ...spellings] as never[],
    );
    /*
     * Brain's own outage is not the surface's no-show, nor the connector's.
     *
     * A session that could not authenticate because the database did not
     * answer, that checked in and could not be served, or that arrived while
     * the machine was being replaced never claims its bin — and every one of
     * those used to be written here as DISPATCH_NO_SHOW, three of which
     * quarantine a healthy Routine. When an arrival-path incident
     * (`services/infra/incidents.ts`) overlaps the window this fire's session
     * had to arrive in, the miss is DISPATCH_INFRA_NO_SHOW — counted by neither
     * the quarantine nor the connector's auth health — and the fire's own
     * attempt is refunded, because the attempt was spent on Brain's outage.
     */
    let infraIncident: { id: string; kind: string } | null = null;
    let refund = false;
    /*
     * Reopened with no charge at all: the pass could not read its evidence for
     * longer than it is willing to wait. Deferring for ever would strand the bin
     * (the intent is unique per generation) and, fifty such rows later, block
     * every newer row from being judged.
     */
    let unjudged = false;
    const deferLimit = new Date(Date.parse(now) - 2 * Math.max(0, staleAfterMs)).toISOString();
    if (row.routine_id && !refusedOnArrival) {
      const { arrivalIncidentDuring, heldArrivalEvidence, restartWindowPending, unservedArrivalFor } = await import(
        '../services/infra/incidents.ts'
      );
      // The window a restart left unserved is not known yet: judging now would
      // charge exactly the fires it exists to excuse.
      if (restartWindowPending()) {
        if (row.sent_at > deferLimit) continue;
        unjudged = true;
      }
      const { classifyInfraFailure } = await import('../db/infra.ts');
      // The worker the fire was for, so a session that checked in without
      // naming itself still matches held evidence by worker. A read that fails
      // here leaves it unknown; the held check then matches by session only.
      let firedWorker: string | null = null;
      try {
        firedWorker = (await getRoutine(row.routine_id))?.workerId ?? null;
      } catch {
        firedWorker = null;
      }
      // What this process already knows, before any read that could fail.
      infraIncident = heldArrivalEvidence(row.session_ref, row.sent_at, firedWorker);
      const heldInMemory = infraIncident !== null;
      try {
        if (!infraIncident) {
          // This fire's own session arriving and going unserved is the most
          // direct evidence; a fleet-wide authentication outage or a restart is
          // the other.
          infraIncident =
            (await unservedArrivalFor(row.session_ref, row.sent_at, firedWorker)) ??
            (await arrivalIncidentDuring(row.sent_at));
        }
        if (infraIncident) {
          /*
           * Refunded a bounded number of times. Without a bound an intent
           * re-fires every window for as long as Brain is having a bad day,
           * each fire a real activation out of a fixed allowance; after three
           * the dispatch budget applies as usual — still never charged to the
           * surface — and an exhausted intent leaves the bin to the decision
           * `reconcileBins` makes of it.
           */
          const prior = await getDb().get<{ n: number }>(
            `SELECT COUNT(*) AS n FROM bin_events
              WHERE event_type = 'DISPATCH_INFRA_NO_SHOW' AND bin_id = ? AND lease_generation = ?`,
            [row.bin_id, row.lease_generation],
          );
          refund = Number(prior?.n ?? 0) < MAX_INFRA_REFUNDS;
        }
      } catch (error) {
        /*
         * The pass cannot read its own evidence because the database is
         * failing. Judging now would charge a surface for exactly the pressure
         * it cannot see, so the row is left SENT and asked again next tick.
         * Anything that is not infrastructure is charged as before, so a dead
         * surface cannot hide behind a broken query.
         */
        if (classifyInfraFailure(error)) {
          if (row.sent_at > deferLimit) {
            console.warn(`[dispatch] no-show of ${row.id} left unjudged: its evidence could not be read`);
            continue;
          }
          unjudged = true;
        }
        // Evidence already found in memory stands; only the refund is lost.
        if (!heldInMemory) infraIncident = null;
        refund = false;
      }
    }
    let chargedToAuth = false;
    if (row.routine_id && !refusedOnArrival && !infraIncident && !unjudged) {
      try {
        const fired = await getRoutine(row.routine_id);
        chargedToAuth = fired?.connectorId ? chargesToAuth(await connectorHealth(fired.connectorId)) : false;
      } catch (error) {
        // Read before the intent moves, so a health read the database could
        // not answer leaves the row SENT for the next tick rather than charging
        // the surface; anything else charges the surface, as before.
        const { classifyInfraFailure } = await import('../db/infra.ts');
        if (classifyInfraFailure(error)) {
          if (row.sent_at > deferLimit) continue;
          unjudged = true;
        }
        chargedToAuth = false;
      }
    }
    // A refunded infra miss never exhausts the *dispatch*: only the bin's own
    // budget can still end it.
    if (refund) exhausted = binSpent;
    // The refund rides in the reopening statement itself, so no concurrent
    // claim can land between the two and have its real fire's attempt undone.
    const refundSql = refund ? ', attempt_count = CASE WHEN attempt_count > 0 THEN attempt_count - 1 ELSE 0 END' : '';
    const result = await getDb().run(
      exhausted
        ? `UPDATE bin_dispatch SET state = 'ABANDONED', updated_at = ?,
             last_error_kind = 'NO_SHOW',
             last_error = ?
            WHERE id = ? AND state = 'SENT'`
        : `UPDATE bin_dispatch SET state = 'PENDING', next_attempt_at = ?, updated_at = ?,
             last_error_kind = 'NO_SHOW',
             last_error = 'Fired, and no worker ever claimed the bin before the in-flight window closed.'${refundSql}
            WHERE id = ? AND state = 'SENT'`,
      (exhausted
        ? [
            now,
            binSpent
              ? 'Fired, and no worker ever claimed the bin. The BIN is out of attempts ' +
                `(${row.bin_attempt_count}/${row.bin_max_attempts}), so nothing can be sent for ` +
                'it and reopening this intent would fire at work the assigner already refuses.'
              : 'Fired, and no worker ever claimed the bin. Attempts exhausted.',
            row.id,
          ]
        : [now, now, row.id]) as never[],
    );
    if (result.changes !== 1) continue;
    /*
     * Which surface did not answer, written at the moment it is established.
     *
     * The two events below say a fire went unanswered and said nothing about
     * *whose* — §23's rule that an activation nobody can attribute is not a
     * ledger entry, at the row that means an account has stopped working. It
     * matters here more than it does for a fire, because the fire's own
     * attribution can be overwritten: `markDispatchRoutine` rewrites
     * `bin_dispatch.routine_id` when a reopened intent is re-routed to a
     * different surface, so an attribution read back from the dispatch row
     * afterwards would credit this no-show to whichever surface came next.
     * `bin_events` is append-only, so this cannot happen to it.
     *
     * `MEASURED`, because Brain fired and then observed, from its own rows,
     * that nothing arrived before that fire stopped counting as a live
     * activation. It is a reading rather than an inference.
     *
     * Its own event type rather than a flag inside `measures`: the count that
     * reads it is a SQL aggregate, and a JSON predicate would be written twice
     * in two dialects — and *why did this surface stop being chosen* is a
     * different question from *why is this intent pending again*.
     */
    /*
     * An unanswered fire at a connector Brain already knows cannot authenticate
     * — its last rotation's answer was never picked up, or it holds a refused
     * credential — is the connector's, not the surface's. Charging it as a
     * no-show is how a lost refresh reply used to end in a quarantine: the
     * surface was fine, the client had stopped presenting a credential. It is
     * written as DISPATCH_AUTH_NO_SHOW, which the quarantine count does not
     * read and the connector's own health does.
     */
    if (infraIncident) {
      await recordBinEvent({
        eventType: 'DISPATCH_INFRA_NO_SHOW',
        binId: row.bin_id,
        projectId: row.project_id,
        leaseGeneration: row.lease_generation,
        routineRef: row.routine_ref,
        routineId: row.routine_id,
        workloadClass: row.workload_class,
        evidenceClass: 'MEASURED',
        outcome: exhausted ? 'ABANDONED' : 'PENDING',
        reason:
          `Brain fired this surface and no session claimed the bin, during Brain's own infrastructure incident ` +
          `${infraIncident.id} (${infraIncident.kind}). Charged to neither the surface nor its connector.`,
      });
    }
    if (row.routine_id && !refusedOnArrival && !infraIncident && !unjudged && chargedToAuth) {
      await recordBinEvent({
        eventType: 'DISPATCH_AUTH_NO_SHOW',
        binId: row.bin_id,
        projectId: row.project_id,
        leaseGeneration: row.lease_generation,
        routineRef: row.routine_ref,
        routineId: row.routine_id,
        workloadClass: row.workload_class,
        evidenceClass: 'MEASURED',
        outcome: exhausted ? 'ABANDONED' : 'PENDING',
        reason:
          'Brain fired this surface while its connector could not authenticate, and no session ever claimed the bin. ' +
          'Charged to the connector, not to the surface.',
      });
    }
    if (row.routine_id && !refusedOnArrival && !infraIncident && !unjudged && !chargedToAuth) {
      await recordBinEvent({
        eventType: 'DISPATCH_NO_SHOW',
        binId: row.bin_id,
        projectId: row.project_id,
        leaseGeneration: row.lease_generation,
        routineRef: row.routine_ref,
        routineId: row.routine_id,
        workloadClass: row.workload_class,
        evidenceClass: 'MEASURED',
        outcome: exhausted ? 'ABANDONED' : 'PENDING',
        reason:
          'Brain fired this surface and no session it started ever claimed the bin before the ' +
          'in-flight window closed.',
      });
    }
    await recordBinEvent({
      eventType: exhausted ? 'DISPATCH_ABANDONED' : 'DISPATCH_INTENT',
      binId: row.bin_id,
      projectId: row.project_id,
      leaseGeneration: row.lease_generation,
      routineRef: row.routine_ref,
      routineId: row.routine_id,
      outcome: exhausted ? 'ABANDONED' : 'PENDING',
      measures: {
        noShow: !refusedOnArrival && !chargedToAuth && !infraIncident && !unjudged,
        ...(unjudged ? { unjudged: true } : {}),
        ...(chargedToAuth ? { chargedToAuth: true } : {}),
        ...(infraIncident ? { infraIncident: infraIncident.id } : {}),
        ...(refusedOnArrival ? { refusedOnArrival: true } : {}),
        attempt: row.attempt_count,
        maxAttempts: row.max_attempts,
        binAttempt: row.bin_attempt_count,
        binMaxAttempts: row.bin_max_attempts,
      },
    });
    out.push({
      dispatchId: row.id,
      binId: row.bin_id,
      outcome: exhausted ? 'ABANDONED' : 'REOPENED',
    });
  }
  return out;
}

/**
 * How long an intent that gave up on unanswered fires waits before Brain asks
 * once more, and how many times it may.
 */
// Twenty minutes, not two hours: Factory campaign plans waited 2 h 07 m on this
// cool-off with surfaces healthy again long before. Still bounded by
// MAX_ABANDONED_REVIVALS, so a dead surface costs two more rounds, not a loop.
export const ABANDONED_REVIVE_AFTER_MS = 20 * 60_000;
export const MAX_ABANDONED_REVIVALS = 2;
/** What one revival adds to the intent's ceiling: one more intent's worth of fires. */
const REVIVAL_STEP = 5;
/** `ensureDispatchIntent` creates every intent at 5; past this it has no revival left. */
const REVIVED_CEILING = 5 + REVIVAL_STEP * MAX_ABANDONED_REVIVALS;
/**
 * An intent abandoned on `SUPERSEDED` gets two more rounds than any other.
 *
 * Its charged attempts were for the bin's own momentary state (a fire backoff, a hold), never a fire at anybody:
 * until the tick deferred such an intent uncharged, five ticks inside one refusal backoff abandoned it, and the
 * re-arms that followed reached the ceiling on the same cause. Production, 2026-12-02 22:09Z (dispatch-diagnose
 * idle-why): BRAIN_IMPROVEMENT research bins READY at their generation with intents ABANDONED on SUPERSEDED at 15/15 —
 * executable work nothing would ever fire for again. Still a bound, not a loop.
 */
export const SUPERSEDED_REARM_CEILING = REVIVED_CEILING + 2 * REVIVAL_STEP;

/**
 * An intent that gave up with no re-arm or revival left — the one state in which nothing will fire for its bin at
 * that generation again. Shared by `dispatchExhaustedFor`, the re-arm pass, the idle watchdog and the lifecycle report,
 * so none of them reads "executable" or "re-armable" where another reads "exhausted". No parameters.
 */
export function intentCeiling(lastErrorKind: string | null): number {
  return lastErrorKind === 'SUPERSEDED' ? SUPERSEDED_REARM_CEILING : REVIVED_CEILING;
}

export function exhaustedIntentSql(d: string): string {
  return (
    `(${d}state = 'ABANDONED' AND ${d}max_attempts >= CASE WHEN COALESCE(${d}last_error_kind, '') = 'SUPERSEDED'` +
    ` THEN ${SUPERSEDED_REARM_CEILING} ELSE ${REVIVED_CEILING} END)`
  );
}

/**
 * Give an intent that gave up on unanswered fires a bounded second life.
 *
 * `reopenNoShowDispatches` abandons an intent after five unanswered fires, and
 * that used to be the end: the bin stayed READY at the same generation, the
 * intent is unique per (bin, generation), and nothing could ever fire for it
 * again — while `reconcileBins` counted a READY bin with attempts left as
 * healthy. A Factory plan bin sat like that indefinitely. Five unanswered fires
 * are usually a surface that has since been quarantined, so the next fire goes
 * to a different one, or to none and is deferred uncharged.
 *
 * Bounded twice: a cool-off, and `MAX_ABANDONED_REVIVALS` per (bin, generation)
 * counted from the append-only `DISPATCH_REVIVED` rows. The ceiling is raised,
 * never reset, so the attempt history stays readable. Past the bound the bin
 * is escalated by `reconcileBins` as the one decision it now is.
 */
export async function reviveAbandonedNoShowDispatches(
  limit: number,
  afterMs: number = ABANDONED_REVIVE_AFTER_MS,
): Promise<{ dispatchId: string; binId: string }[]> {
  const now = binNow();
  const before = new Date(Date.parse(now) - Math.max(0, afterMs)).toISOString();
  const rows = await getDb().all<{
    id: string;
    bin_id: string;
    project_id: string;
    lease_generation: number;
  }>(
    `SELECT d.id AS id, d.bin_id AS bin_id, b.project_id AS project_id,
            d.lease_generation AS lease_generation
       FROM bin_dispatch d
       JOIN bins b ON b.id = d.bin_id
      WHERE d.state = 'ABANDONED'
        AND d.last_error_kind = 'NO_SHOW'
        AND d.updated_at <= ?
        AND ${claimableStateSql('b.')}
        AND b.attempt_count < b.max_attempts
        AND b.lease_generation = d.lease_generation
        -- The bound is in the selection, on the column the revival itself
        -- raises: an intent with no revival left is never selected, so it
        -- cannot crowd the page and starve one abandoned after it, and the
        -- bound does not rest on an event write that may be swallowed.
        AND d.max_attempts < ?
        AND NOT EXISTS (SELECT 1 FROM connector_recovery_probes p WHERE p.bin_id = b.id)
      ORDER BY d.updated_at, d.id
      LIMIT ?`,
    [before, now, REVIVED_CEILING, Math.max(1, limit)] as never[],
  );
  const out: { dispatchId: string; binId: string }[] = [];
  for (const row of rows) {
    const result = await getDb().run(
      `UPDATE bin_dispatch
          SET state = 'PENDING', max_attempts = max_attempts + ?, next_attempt_at = ?, updated_at = ?,
              last_error = 'Revived after unanswered fires: the surfaces that did not answer may since have been taken out of routing.'
        WHERE id = ? AND state = 'ABANDONED' AND max_attempts < ?`,
      [REVIVAL_STEP, now, now, row.id, REVIVED_CEILING] as never[],
    );
    if (result.changes !== 1) continue;
    await recordBinEvent({
      eventType: 'DISPATCH_REVIVED',
      binId: row.bin_id,
      projectId: row.project_id,
      leaseGeneration: row.lease_generation,
      outcome: 'PENDING',
      reason: 'An intent abandoned on unanswered fires, asked once more after a cool-off.',
    });
    out.push({ dispatchId: row.id, binId: row.bin_id });
  }
  return out;
}

/** How many times the intent for this (bin, generation) has been revived. */
export async function abandonedRevivals(binId: string, leaseGeneration: number): Promise<number> {
  const row = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM bin_events
      WHERE bin_id = ? AND lease_generation = ? AND event_type = 'DISPATCH_REVIVED'`,
    [binId, leaseGeneration],
  );
  return Number(row?.n ?? 0);
}

/**
 * Whether this bin's intent at its current generation gave up and has no
 * revival left — the state in which nothing will ever fire for it again.
 */
export async function dispatchExhaustedFor(binId: string, leaseGeneration: number): Promise<boolean> {
  const row = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM bin_dispatch d
      WHERE d.bin_id = ? AND d.lease_generation = ? AND ${exhaustedIntentSql('d.')}`,
    [binId, leaseGeneration],
  );
  return Number(row?.n ?? 0) > 0;
}

/** How many times one intent's attempt is refunded for Brain's own outage. */
export const MAX_INFRA_REFUNDS = 3;

export async function getDispatch(id: string): Promise<BinDispatch | null> {
  const row = await getDb().get<BinDispatchRow>(`SELECT * FROM bin_dispatch WHERE id = ?`, [id]);
  return row ? mapBinDispatch(row) : null;
}

export async function listDispatchesForBin(binId: string): Promise<BinDispatch[]> {
  const rows = await getDb().all<BinDispatchRow>(
    `SELECT * FROM bin_dispatch WHERE bin_id = ? ORDER BY lease_generation, rowid`,
    [binId],
  );
  return rows.map(mapBinDispatch);
}

/**
 * The session Brain itself fired for this bin at the generation it is on.
 *
 * Read from Brain's own `bin_dispatch` row rather than from anything the arriving
 * worker says about itself — the same linkage `creditDispatchArrival` already
 * credits an arrival from, and §24's rule in one line: *Brain fired one Routine for
 * one bin, and the session that arrived and took that bin is that fire's session.*
 *
 * It exists because `brain_check_in`'s `session_ref` is an **optional** argument,
 * and the factory's review-independence floor decides on it. A worker that simply
 * omits the field is therefore refused every review, silently and for ever, with
 * nothing in `bin_session_refusals` to say so because that table is keyed by the
 * session that is missing. In production a fired reviewer did exactly that: Brain
 * chose the surface correctly, fired it, the provider created the session, and the
 * bin stayed `READY` at nought attempts with no row anywhere naming the reason.
 *
 * Null when Brain did not fire this generation — an arrival nobody sent, which is
 * ordinary for a scheduled worker — so it supplements the reported session and
 * never replaces a judgement. It is deliberately scoped to `SENT`: a `PENDING` or
 * `SENDING` intent has no session yet, and one at another generation belongs to a
 * different assignment.
 */
export async function dispatchedSessionForBin(
  binId: string,
  leaseGeneration: number,
): Promise<string | null> {
  const row = await getDb().get<{ session_ref: string | null }>(
    `SELECT session_ref FROM bin_dispatch
      WHERE bin_id = ? AND lease_generation = ? AND state = 'SENT'`,
    [binId, leaseGeneration],
  );
  return row?.session_ref ?? null;
}

/**
 * The connector credential that held one lease, read from the assignment event.
 *
 * `finishBin` clears `lease_credential_id`, so a completed bin cannot say which
 * connector did its work; the `BIN_ASSIGNED` / `BIN_TAKEOVER` row written when
 * the lease was taken can. An identifier, never the secret. Null for a lease
 * taken before the assignment event carried it, which a caller must read as
 * *we could not tell*.
 */
/**
 * The worker that took the lease at one generation, from Brain's own
 * assignment event — the authenticated principal, never anything it reported.
 *
 * `finishBin` clears `bins.worker_id`, and `worker_sessions` is written only for
 * a session Brain can prove it fired for that bin, so a bin taken by a session
 * fired for some other bin — the ordinary case once a surface runs several at
 * once — finished with nobody named, and its campaign recorded
 * `unknown-worker` for every unit of six campaigns on 2026-09-30. The
 * assignment event names the worker in the statement that handed the lease
 * over, so it is exact rather than inferred.
 */
export async function leaseWorkerFor(
  binId: string,
  leaseGeneration: number | null | undefined,
): Promise<string | null> {
  if (leaseGeneration === null || leaseGeneration === undefined) return null;
  // At or before, for `leaseCredentialFor`'s reason: finishing advances it.
  const row = await getDb().get<{ worker_id: string | null }>(
    `SELECT worker_id FROM bin_events
      WHERE bin_id = ? AND lease_generation <= ?
        AND event_type IN ('BIN_ASSIGNED', 'BIN_TAKEOVER')
      ORDER BY lease_generation DESC, at DESC LIMIT 1`,
    [binId, leaseGeneration],
  );
  return row?.worker_id ?? null;
}

export async function leaseCredentialFor(
  binId: string,
  leaseGeneration: number | null | undefined,
): Promise<string | null> {
  if (leaseGeneration === null || leaseGeneration === undefined) return null;
  /*
   * The last assignment at or before this generation, not *at* it. `finishBin`
   * advances the generation as its fence, so a finished bin's own generation
   * names no assignment at all — and asking at it returned null for every
   * finished implementation bin, which `implementingSessions` reads as an
   * implementer Brain cannot name, which refuses every reviewer of every
   * campaign. The last lease handed out is the one that finished it: finishing
   * requires proving that very lease.
   */
  const row = await getDb().get<{ measures: string | null }>(
    `SELECT measures FROM bin_events
      WHERE bin_id = ? AND lease_generation <= ?
        AND event_type IN ('BIN_ASSIGNED', 'BIN_TAKEOVER')
      ORDER BY lease_generation DESC, at DESC LIMIT 1`,
    [binId, leaseGeneration],
  );
  const measures = parseJson<Record<string, unknown>>(row?.measures ?? null, {});
  return typeof measures['credentialId'] === 'string' ? (measures['credentialId'] as string) : null;
}

/**
 * The session Brain fired for this bin, **only when the arriving worker can be
 * that session** — otherwise null.
 *
 * `dispatchedSessionForBin` answers *whom Brain fired for this bin*, and a
 * caller that stamps that onto whoever took the bin is asserting they are the
 * same. They are not, in the ordinary case: an activation that finishes one bin
 * checks in again, reports no `session_ref`, and is handed the next ready bin —
 * which Brain has just fired at some other Routine. Production, campaign
 * `fcp_03a8a0ad`: one activation implemented, integrated and then reviewed its
 * own change, the review bin's lease was stamped with the session Brain fired
 * at Airyn, and review independence read `SESSION_SEPARATED`. The same stamp is
 * what delivery evidence credits a Routine from, so it would also have proved a
 * surface by a push another surface made.
 *
 * The arrival is attributable to the fire only when this credential held no
 * other bin's lease at or after the moment Brain fired this one. A credential
 * that did is an activation already running — the continuing session, or a
 * sibling session on the same connector — and which of them arrived cannot be
 * told, so nothing is attributed. Unknown fails closed here because what it
 * would record is lineage every independence tier and every delivery proof is
 * read from. A worker that reports its own `session_ref` never reaches this.
 */
/** How far back an assignment can still be a session in use when Brain fired. */
const OVERLAP_LOOKBACK_MS = 24 * 3_600_000;

export async function firedSessionForArrival(
  binId: string,
  leaseGeneration: number,
  credentialId: string | null | undefined,
): Promise<string | null> {
  if (!credentialId) return null;
  const db = getDb();
  const fire = await db.get<{ session_ref: string | null; sent_at: string | null }>(
    `SELECT session_ref, sent_at FROM bin_dispatch
      WHERE bin_id = ? AND lease_generation = ? AND state = 'SENT'`,
    [binId, leaseGeneration],
  );
  if (!fire?.session_ref || !fire.sent_at) return null;
  // A lease this credential holds right now, on another bin.
  const live = await db.get<{ id: string }>(
    `SELECT id FROM bins WHERE lease_credential_id = ? AND id <> ? AND state = 'LEASED' LIMIT 1`,
    [credentialId, binId],
  );
  if (live) return null;
  // A lease this credential held on another bin that was still in use at or
  // after the fire: assigned after it, or with any event of that lease after it.
  /*
   * Bounded to assignments in the day before the fire, and the inner probe
   * goes through the lease's own bin. Both keep the answer and lose the cost:
   * this ran on every check-in, scanned every assignment ever recorded with a
   * LIKE and probed `bin_events` by an unindexed `lease_id` per row — 121 s a
   * statement on 2026-10-12, which is most of a 148 s check-in. A lease belongs
   * to exactly one bin, so `b.bin_id = a.bin_id` changes nothing it matches;
   * and no activation runs for a day, so an assignment older than that cannot
   * be the session still in use when Brain fired.
   */
  const since = new Date(Date.parse(fire.sent_at) - OVERLAP_LOOKBACK_MS).toISOString();
  const overlapped = await db.get<{ id: string }>(
    `SELECT a.id FROM bin_events a
      WHERE a.event_type IN ('BIN_ASSIGNED', 'BIN_TAKEOVER')
        AND a.at >= ?
        AND a.bin_id <> ?
        AND a.lease_id IS NOT NULL
        AND a.measures LIKE ?
        AND (a.at >= ?
             OR EXISTS (SELECT 1 FROM bin_events b
                         WHERE b.bin_id = a.bin_id AND b.lease_id = a.lease_id AND b.at >= ?))
      LIMIT 1`,
    [since, binId, `%"credentialId":${JSON.stringify(credentialId)}%`, fire.sent_at, fire.sent_at],
  );
  if (overlapped) return null;
  return fire.session_ref;
}

/**
 * The session Brain fired for the lease a submission was made under.
 *
 * **A dispatch generation and a lease generation are one apart, and reading one
 * as the other resolves nothing, always.** `assignNextBin` claims with a
 * compare-and-swap that sets `lease_generation = row.lease_generation + 1`, and
 * credits the arrival against `row.lease_generation` — the generation *before*
 * the claim, which is the one the intent carries. So a caller holding a lease,
 * or a unit result submitted under one, is holding `G + 1` while the dispatch
 * that produced it sits at `G`.
 *
 * Two callers had this wrong in opposite directions, and only a walk found
 * either. `services/design/judge.ts` asked at the lease's own generation, got
 * null every time, and refused **every** judged review for "no resolvable
 * lineage" — a guard that fails closed, so the symptom was a lane that never
 * worked rather than one that lied. `services/capability/independence.ts` asked
 * the same way while building the set of sessions an audit must be independent
 * *of*, and a session missing from that set is a session allowed to audit its
 * own reading: the same defect failing open, which is the expensive direction.
 *
 * So this is a second function rather than an argument, because the two
 * questions are genuinely different and a boolean would put the choice where
 * the mistake already was. `dispatchedSessionForBin` stays exactly as it is for
 * the callers that ask *before* a claim — the admission hook holds the bin at
 * its pre-claim generation, and it is right.
 */
export async function dispatchedSessionForLease(
  binId: string,
  leaseGeneration: number,
): Promise<string | null> {
  if (!Number.isInteger(leaseGeneration) || leaseGeneration < 1) return null;
  return dispatchedSessionForBin(binId, leaseGeneration - 1);
}

/**
 * The whole of what Brain knows about the fire behind one lease.
 *
 * The session and the Routine together, because an attribution assembled from
 * two reads at two generations is how §23's ledger came to hold `activations:
 * 124` against a single `{accountId: null}` — the columns were there and
 * nothing could join them. It carries the same one-apart correction as
 * `dispatchedSessionForLease` and for the same reason, in one place rather than
 * at each caller.
 *
 * Null when Brain did not fire this generation. That is ordinary rather than
 * wrong — a scheduled worker arrives without an intent — and a caller that
 * needs an account must treat it as *we could not tell* rather than as absent.
 */
export async function dispatchAttributionForLease(
  binId: string,
  leaseGeneration: number,
): Promise<{ sessionRef: string | null; routineId: string | null } | null> {
  if (!Number.isInteger(leaseGeneration) || leaseGeneration < 1) return null;
  const row = await getDb().get<{ session_ref: string | null; routine_id: string | null }>(
    `SELECT session_ref, routine_id FROM bin_dispatch
      WHERE bin_id = ? AND lease_generation = ? AND state = 'SENT'`,
    [binId, leaseGeneration - 1],
  );
  return row ? { sessionRef: row.session_ref ?? null, routineId: row.routine_id ?? null } : null;
}

/**
 * How long a tick may hold an intent while it makes the HTTP call.
 *
 * Doubles as the recovery bound: a SENDING intent older than this is claimable
 * again, so a dispatcher that died mid-call strands nothing. Comfortably longer
 * than the fire request's own 20-second timeout.
 */
export const DISPATCH_CLAIM_MS = 120_000;

/**
 * Take one sendable intent, atomically.
 *
 * The swap is `state = 'PENDING'` → `'SENDING'`, and the *old* value is what
 * makes it safe: both racing ticks name `PENDING` in their `WHERE` regardless
 * of what either of them read, so exactly one matches.
 *
 * This was originally a swap on `attempt_count`, which looked equivalent and is
 * not. Two ticks that read at different moments read *different* counts, and
 * each one's `WHERE attempt_count = <what I read>` then matches its own read —
 * so both claimed the same intent and both fired. SQLite never showed it,
 * because its writers serialise and both reads happened before either write.
 * Postgres, with genuinely concurrent connections, failed it on the first run.
 * The lesson is the one the queue already documents: a compare-and-swap has to
 * be on a value the claimant does not supply.
 *
 * A stuck SENDING intent is reclaimed the same way an expired lease is — by
 * being a candidate again once its deadline passes — so recovery needs no
 * sweeper and no process staying alive.
 */
export async function claimDispatchIntent(): Promise<BinDispatch | null> {
  const db = getDb();
  const now = binNow();
  const deadline = plusMs(now, DISPATCH_CLAIM_MS);
  const candidates = await db.all<BinDispatchRow>(
    /*
     * The most important work fires first (Brain-wide resource rule, §98).
     * The intent queue was ordered by time alone, so a burst of five could be
     * spent on whatever was queued first while a goal's higher-priority bin
     * waited a tick; the bin's own priority now leads, time breaks ties.
     */
    `SELECT d.* FROM bin_dispatch d LEFT JOIN bins b ON b.id = d.bin_id
      WHERE (d.state = 'PENDING' OR d.state = 'SENDING') AND d.next_attempt_at <= ?
      ORDER BY COALESCE(b.priority, 0) DESC, d.next_attempt_at, d.rowid LIMIT 10`,
    [now],
  );
  for (const row of candidates) {
    const result = await db.run(
      `UPDATE bin_dispatch
          SET state = 'SENDING', attempt_count = attempt_count + 1,
              next_attempt_at = ?, updated_at = ?
        WHERE id = ?
          AND ((state = 'PENDING' AND next_attempt_at <= ?)
            OR (state = 'SENDING' AND next_attempt_at <= ?))`,
      [deadline, now, row.id, now, now],
    );
    if (result.changes === 1) {
      const claimed = await getDispatch(row.id);
      if (claimed) return claimed;
    }
  }
  return null;
}

/**
 * Record which registered Routine a dispatch is going to.
 *
 * Written after routing and before firing, so a dispatch that fails still says
 * where it was aimed. `routine_ref` already held the provider's trigger id;
 * this holds the row, so a capacity report joins to the account without parsing
 * strings out of a text column.
 */
export async function markDispatchRoutine(id: string, routineId: string): Promise<void> {
  await getDb().run(
    'UPDATE bin_dispatch SET routine_id = ?, updated_at = ? WHERE id = ?',
    [routineId, binNow(), id],
  );
}

/**
 * The activation happened. Record it, and record *whose* it was.
 *
 * The four attribution fields are the point of this signature and were the
 * defect. §23 says the capacity ledger is `bin_events` rather than a second
 * table, and `DISPATCH_SENT` is the row that ledger counts as an activation —
 * but it was written from the dispatch alone, so it carried no project, no
 * account, no Routine and no workload class. In production that made
 * `workloadProfile` report `activations: 0` for **every** project and a single
 * `perAccount` entry of `{accountId: null, activations: 124}` for the whole
 * fleet: a ledger that recorded that 124 activations happened and nothing about
 * what any of them was for.
 *
 * They are supplied by the caller rather than looked up here on purpose. The
 * dispatcher already holds the bin it re-read and the routing decision it
 * acted on, and re-reading them would be a second opinion about facts the
 * caller has — the same reasoning that keeps `listDispatchableBins` the
 * assigner's own predicate rather than a copy of it.
 *
 * They are attribution, never authorization: nothing reads these columns to
 * decide anything, and a wrong one costs a wrong report rather than a wrong
 * grant.
 */
export async function markDispatchSent(
  id: string,
  input: {
    routineRef: string;
    routineVersion?: string | null;
    sessionRef?: string | null;
    fireEventId?: string | null;
    projectId?: string | null;
    accountId?: string | null;
    routineId?: string | null;
    workloadClass?: string | null;
  },
): Promise<void> {
  const at = binNow();
  await getDb().run(
    `UPDATE bin_dispatch SET state = 'SENT', routine_ref = ?, routine_version = ?,
       session_ref = ?, fire_event_id = ?, sent_at = ?, updated_at = ? WHERE id = ?`,
    [
      input.routineRef,
      input.routineVersion ?? null,
      bounded(input.sessionRef, 200),
      bounded(input.fireEventId, 200),
      at,
      at,
      id,
    ],
  );
  const dispatch = await getDispatch(id);
  await recordBinEvent({
    eventType: 'DISPATCH_SENT',
    binId: dispatch?.binId ?? null,
    leaseGeneration: dispatch?.leaseGeneration ?? null,
    routineRef: input.routineRef,
    routineVersion: input.routineVersion ?? null,
    sessionRef: input.sessionRef ?? null,
    fireEventId: input.fireEventId ?? null,
    provider: 'claude-routine',
    attempt: dispatch?.attemptCount ?? null,
    outcome: 'SENT',
    projectId: input.projectId ?? null,
    accountId: input.accountId ?? null,
    // Null when the fire went out with no routing decision — the pre-fleet
    // fallback path, which genuinely has no Routine row to name. Unknown stays
    // unknown rather than being filled in with the only Routine there is.
    routineId: input.routineId ?? null,
    workloadClass: input.workloadClass ?? null,
    // Brain watched this fire leave and the provider accept it. That is a
    // measurement, not a projection.
    evidenceClass: 'MEASURED',
  });
}

/** Bounded exponential backoff, so a provider outage cannot spin the loop. */
export function dispatchBackoffMs(attemptCount: number): number {
  const base = 5_000;
  const capped = Math.min(attemptCount, 8);
  return Math.min(10 * 60_000, base * 2 ** Math.max(0, capped - 1));
}

/**
 * How long a dispatch waits when the fleet simply had no room for it.
 *
 * A minute rather than the exponential backoff a failure gets, because this is
 * not a failure: the condition it is waiting on is another activation
 * finishing, which takes about that long. Long enough not to spin, short enough
 * that a person is not left waiting for capacity that freed up seconds later.
 */
export const DISPATCH_DEFER_MS = 60_000;

/**
 * The fleet had nowhere to put this. Wait, and do not spend an attempt on it.
 *
 * ---------------------------------------------------------------------------
 * The defect this closes, observed in production
 * ---------------------------------------------------------------------------
 *
 * `attempt_count` is incremented by `claimDispatchIntent`, at the moment a tick
 * picks the intent up — before anything is routed and long before anything is
 * fired. So a tick that claimed an intent, asked the router, and was told
 * `ACCOUNT_TARGETS_REACHED` had already spent one of the intent's five
 * attempts. Five ticks of a busy fleet exhausted them, and the intent was
 * `ABANDONED`.
 *
 * That is exactly what happened to the frozen acceptance message on
 * 2026-09-04: five `DISPATCH_UNROUTED / ACCOUNT_TARGETS_REACHED` refusals in
 * four minutes and forty-one seconds, then `DISPATCH_ABANDONED`, and a person
 * left looking at a pending turn that nothing was ever going to answer again.
 *
 * **A full fleet is not a broken dispatch.** Attempts exist to stop Brain
 * retrying something that will not work; "every capable surface is at its
 * configured target" is a condition that resolves by itself the moment an
 * activation finishes. §23 already says a refusal is not misconduct, about
 * accounts and quarantine. This is the same sentence one level down, about an
 * intent and its attempt budget.
 *
 * So the attempt is given back — guarded at zero, because a counter that could
 * go negative is a worse bug than the one being fixed — the state returns to
 * `PENDING`, and the intent waits. The bin's own `attempt_count` is untouched
 * and still bounds how many times a *worker* may hold it, which is the bound
 * that matters for spending.
 */
export async function markDispatchDeferred(
  id: string,
  input: { refusal: string; message: string; retryAfterMs?: number | null },
): Promise<void> {
  const at = binNow();
  const current = await getDispatch(id);
  if (!current) return;
  const next = plusMs(at, input.retryAfterMs ?? DISPATCH_DEFER_MS);
  await getDb().run(
    `UPDATE bin_dispatch
        SET state = 'PENDING',
            attempt_count = CASE WHEN attempt_count > 0 THEN attempt_count - 1 ELSE 0 END,
            next_attempt_at = ?, last_error_kind = ?, last_error = ?, updated_at = ?
      WHERE id = ?`,
    [next, bounded(input.refusal, 80), bounded(input.message, 500), at, id],
  );
  await recordBinEvent({
    eventType: 'DISPATCH_DEFERRED',
    binId: current.binId,
    leaseGeneration: current.leaseGeneration,
    attempt: current.attemptCount,
    provider: 'claude-routine',
    outcome: input.refusal,
    reason: input.message,
    measures: { backoffMs: input.retryAfterMs ?? DISPATCH_DEFER_MS },
    // The provider was never asked. Brain read its own capacity rows and
    // decided to wait, which is a measurement of Brain rather than of anybody's
    // allowance — never PROVIDER_ENFORCED.
    evidenceClass: 'MEASURED',
  });
}

export async function markDispatchFailed(
  id: string,
  input: {
    kind: string;
    message: string;
    retryAfterMs?: number | null;
    /**
     * Whether the bin should be charged for this fire.
     *
     * ---------------------------------------------------------------------
     * Why a refusal by a surface is not the bin's fault
     * ---------------------------------------------------------------------
     *
     * `claimDispatchIntent` increments `attempt_count`, and this function is
     * where an intent either keeps that charge or abandons at `max_attempts`.
     * With one Routine that was the right accounting: a fire the provider
     * refused was the only fire there was, and five of them meant the surface
     * was not going to answer.
     *
     * With a pool it is wrong, and wrong in the direction that destroys work.
     * `AUTH`, `NOT_FOUND`, `PAUSED`, `RATE_LIMIT`, `SERVER` and `NETWORK`
     * against a *chosen* surface are facts about that surface, and the
     * dispatcher acts on each of them immediately — a non-retryable one
     * quarantines the Routine, a rate limit advances its `retry_at` — so the
     * very next routing decision is a different one. Charging the bin means
     * five bad surfaces in a pool retire a bin that nothing was ever wrong
     * with, and the operator sees `ABANDONED` on work whose only crime was
     * being first in the queue while somebody's token was stale.
     *
     * §23 already says this about the surface: *a refusal is not misconduct*.
     * This is the same sentence one row along, about the bin.
     *
     * Refunding is safe because it is not unbounded. The thing that stops a
     * refused fire looping is that the surface leaves routing — quarantined,
     * or rate-limited until its own `retry_at` — so once every surface has
     * refused, routing itself returns `ALL_SURFACES_INELIGIBLE` or
     * `ALL_SURFACES_RATE_LIMITED`, which are deferrals with long backoffs and
     * an operator's write as their answering transition. The bin waits for a
     * person instead of dying, which is the outcome this codebase wants
     * everywhere else.
     *
     * Defaults to charging, so every existing caller keeps the behaviour it
     * had and only a failure the dispatcher can attribute to a surface is
     * refunded.
     */
    refundAttempt?: boolean;
  },
): Promise<BinDispatchState> {
  const at = binNow();
  const current = await getDispatch(id);
  if (!current) return 'ABANDONED';
  const refund = input.refundAttempt === true;
  /*
   * Read against the charge this fire actually leaves behind. A refunded
   * attempt is one the bin never spent, so it must not count toward
   * exhaustion — otherwise the refund would be cosmetic and the bin would
   * abandon on exactly the schedule it did before.
   */
  const charged = refund ? Math.max(0, current.attemptCount - 1) : current.attemptCount;
  const exhausted = charged >= current.maxAttempts;
  const delay = input.retryAfterMs ?? dispatchBackoffMs(charged);
  const next = plusMs(at, delay);
  const state: BinDispatchState = exhausted ? 'ABANDONED' : 'PENDING';
  await getDb().run(
    `UPDATE bin_dispatch SET state = ?, next_attempt_at = ?, last_error_kind = ?,
       last_error = ?,
       attempt_count = CASE WHEN ? = 1 AND attempt_count > 0 THEN attempt_count - 1
                            ELSE attempt_count END,
       updated_at = ? WHERE id = ?`,
    [state, next, bounded(input.kind, 80), bounded(input.message, 500), refund ? 1 : 0, at, id],
  );
  await recordBinEvent({
    eventType: exhausted ? 'DISPATCH_ABANDONED' : 'DISPATCH_RETRY',
    binId: current.binId,
    leaseGeneration: current.leaseGeneration,
    attempt: current.attemptCount,
    provider: 'claude-routine',
    outcome: state,
    reason: `${input.kind}: ${input.message}`,
    // Said rather than implied: a reader counting attempts off the ledger must
    // be able to tell a fire the bin paid for from one it did not.
    measures: { backoffMs: delay, ...(refund ? { attemptRefunded: true } : {}) },
  });
  return state;
}

/**
 * Put back a dispatch intent whose blocker was about a *surface*, once the fleet
 * has changed.
 *
 * `AUTH`, `NOT_FOUND` and `PAUSED` are facts about one Routine, and the dispatcher
 * defers an intent that meets one — briefly, because it also takes that surface
 * out of routing, so the next decision is a different one. But a backoff is a
 * *timestamp*, and the condition it stands for can stop being true long before it
 * lapses: an operator corrects the deployment secret and re-enables the surface, a
 * capability is declared, a new Routine is registered. None of those can reach into
 * a row that says "try again in a day".
 *
 * **This is the fix-after-the-damage case, which is its own defect.** The first
 * version of the dispatcher wrote a twenty-four-hour backoff for every
 * non-retryable failure. Correcting that to thirty seconds helped every *future*
 * failure and left the intents already written sitting behind a wall — in
 * production, a factory review bin `READY` with its only intent deferred until the
 * following day, and no transition anywhere that could answer it. A remedy that
 * cannot reach the state it exists for is not a remedy.
 *
 * So the condition is derived rather than scheduled: an intent deferred on a
 * surface-specific error is re-armed when any Routine row **or any
 * `worker_routing` row** has been written since that intent was. Both tables,
 * because a surface is two facts now — which Routine Brain may fire, and what the
 * worker behind it may be handed — and onboarding a repository writes only the
 * second. It is self-limiting: the re-arm stamps the intent, so it cannot fire
 * again until the fleet changes again. It never touches an intent deferred for any
 * other reason, never revives an `ABANDONED` one, and never changes an attempt
 * count.
 */
/**
 * Put back what an operator's write could have made routable.
 *
 * The watermark is the fleet's own last write — to `fleet_routines` or to
 * `worker_routing`, because onboarding a repository touches the second and no
 * Routine at all. An intent deferred before that write is reconsidered; one
 * deferred after it has already been asked.
 */
export async function rearmSurfaceDeferredIntents(input: {
  /**
   * Which recorded refusals a fleet write could have answered.
   *
   * Passed in rather than listed here, and required rather than defaulted. It
   * used to be a constant in this module, and the moment the router grew a
   * refusal the two disagreed: the loop deferred an intent on a word this filter
   * had never heard of, so the intent sat out a day-long wall that no operator
   * write could shorten. One list, derived from the classification beside the
   * type it classifies (`OPERATOR_RESOLVED_REFUSALS`), and a repository that
   * holds no opinion about routing at all.
   */
  kinds: readonly string[];
  /**
   * Would this bin route *now*?
   *
   * Injected rather than computed here, for `claimWork`'s reason: this module
   * knows about rows and the dispatcher knows about the fleet, and a repository
   * layer that could answer a routing question would be a second router. The
   * caller passes the same `routeBin` it is about to use, so the recheck and the
   * decision are one function — an intent cannot be put back on a judgement the
   * fire would then disagree with.
   *
   * Omitted, every candidate is put back. That is the older behaviour and it is
   * wrong in a way worth naming: registering a factory surface would have
   * re-armed every stranded bin in the Brain — research packets included — each
   * of which then re-defers on the next pass having spent a routing decision and
   * rewritten its own reason. Correct, wasteful, and it makes the ledger read as
   * though something changed for work where nothing did.
   *
   * What the recheck decides on is exactly what the *fire* decides on, because
   * it is the same function: the family, the repository the manifest names and
   * the capabilities the surface declares.
   */
  routesNow?: (bin: Bin) => Promise<boolean>;
}): Promise<number> {
  const { kinds, routesNow } = input;
  if (kinds.length === 0) return 0;
  const at = binNow();
  /*
   * The watermark is read in TypeScript and passed as a parameter rather than
   * written as a subquery over both tables.
   *
   * `MAX(updated_at)` over a UNION is sayable in both dialects only with care, and
   * this codebase has now paid three times for an `ORDER BY` or an aggregate that
   * was true in SQLite and false on the database production runs. Two indexed
   * single-row reads cost nothing on a tick that already does several.
   */
  const routines = await getDb().get<{ at: string | null }>(
    'SELECT MAX(updated_at) AS at FROM fleet_routines',
  );
  const routing = await getDb().get<{ at: string | null }>(
    'SELECT MAX(updated_at) AS at FROM worker_routing',
  );
  /*
   * And memberships, because the project dimension is authorized by them.
   *
   * `NO_SURFACE_SERVES_THIS_PROJECT` is answered by granting a worker the
   * project — an `INSERT`/`UPDATE` on `project_memberships` and on neither
   * table above. Without this row the intent would sit out its whole
   * operator-scale backoff while the very write that fixed it went unnoticed,
   * which is the defect this watermark exists to prevent, one table along.
   * Both `grantMembership` and `revokeMembership` set `updated_at`, so a
   * revocation moves it too — and the recheck below is `routeBin` itself, so a
   * revocation simply re-defers rather than waking anything wrongly.
   *
   * **The comparison below is strict, and a write in the same millisecond as a
   * deferral is therefore missed by that write.** Measured while building
   * `tests/projectRouting.test.ts`: a deferral at `…350` against a membership
   * grant at `…350`, about one run in three on a machine where the two were
   * 0.3ms apart. It is left strict on purpose — `<=` is what reintroduces the
   * unbounded rescan described below, where a candidate this pass stamps
   * matches its own stamp for ever — and the cost is bounded rather than
   * silent: the intent keeps its own `next_attempt_at`, so it retries by
   * itself, and any later fleet or membership write re-arms it. In production
   * the two events are a dispatch tick and a person typing a command.
   */
  const memberships = await getDb().get<{ at: string | null }>(
    'SELECT MAX(updated_at) AS at FROM project_memberships',
  );
  const marks = [routines?.at ?? null, routing?.at ?? null, memberships?.at ?? null].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  if (marks.length === 0) return 0;
  const watermark = marks.reduce((latest, value) => (value > latest ? value : latest));
  const placeholders = kinds.map(() => '?').join(', ');
  const candidates = await getDb().all<BinDispatchRow>(
    `SELECT * FROM bin_dispatch
      WHERE state = 'PENDING'
        AND last_error_kind IN (${placeholders})
        AND next_attempt_at > ?
        AND updated_at < ?
      ORDER BY created_at
      LIMIT 200`,
    [...kinds, at, watermark],
  );

  let rearmed = 0;
  for (const row of candidates) {
    let putBack = true;
    if (routesNow) {
      const bin = await getBin(row.bin_id);
      // A bin that has moved on is somebody else's problem: `supersedeStaleIntents`
      // retires the intent, and putting it back first would only fire at a bin
      // nobody can be given.
      putBack = bin !== null && (await routesNow(bin));
    }

    /*
     * Considered is recorded, not just put back — and leaving that out was a
     * defect with a production cost rather than an inefficiency.
     *
     * The candidate query is `updated_at < watermark`, so an intent this pass
     * *skipped* still matched it on the next pass, and the one after that. With
     * the recheck reading a bin per candidate, every ten-second tick re-read and
     * re-routed up to two hundred intents that had already been answered "not
     * yet" — for ever, because nothing about skipping them changed a row. It
     * showed up as a deploy failing its post-restart verification: an audit step
     * that normally takes seconds ran past five minutes and the work item's
     * lease lapsed underneath it, `brain_complete_work: FENCE_LOST`.
     *
     * Stamping a skipped candidate is exactly as correct as stamping a re-armed
     * one and says the same thing: *we asked, against this state of the fleet.*
     * The watermark is the newest fleet write, so the next operator write is
     * newer than this stamp and the intent is asked again then — which is the
     * only moment the answer could have changed. `next_attempt_at` is untouched,
     * so nothing about when it would next fire moves.
     */
    const updated = await getDb().run(
      putBack
        ? /*
           * Guarded on the same two facts the candidate query matched, so a
           * concurrent tick that already put this one back changes nothing here
           * — and the fire it leads to is still claimed by a compare-and-swap,
           * so two re-arms cannot become two activations.
           */
          `UPDATE bin_dispatch
              SET next_attempt_at = ?, updated_at = ?
            WHERE id = ? AND state = 'PENDING' AND next_attempt_at > ?`
        : `UPDATE bin_dispatch
              SET updated_at = ?
            WHERE id = ? AND state = 'PENDING' AND next_attempt_at > ?`,
      putBack ? [at, at, row.id, at] : [at, row.id, at],
    );
    if (putBack) rearmed += updated.changes;
  }
  return rearmed;
}

/**
 * Retire intents for bins that have moved on.
 *
 * A bin that was leased, completed or cancelled while an intent sat pending no
 * longer needs a worker. Sending anyway would only burn an activation, so the
 * intent is marked rather than fired — and marked rather than deleted, because
 * "we decided not to send this" is a fact Step 11 will want.
 */
export async function supersedeStaleIntents(): Promise<number> {
  const at = binNow();
  const result = await getDb().run(
    `UPDATE bin_dispatch SET state = 'SUPERSEDED', updated_at = ?
      WHERE state = 'PENDING'
        AND bin_id IN (
          SELECT id FROM bins
           WHERE NOT ${DISPATCHABLE_SQL}
              OR lease_generation <> bin_dispatch.lease_generation
        )`,
    [at, at],
  );
  return result.changes;
}

export async function countDispatches(binId: string, state: BinDispatchState): Promise<number> {
  const row = await getDb().get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM bin_dispatch WHERE bin_id = ? AND state = ?`,
    [binId, state],
  );
  return Number(row?.n ?? 0);
}

/**
 * The Routines Brain fired that produced a provider session, read from Brain's
 * own dispatch rows.
 *
 * A dispatch row stores the provider's session as `cse_<id>`, and a worker
 * checking in reports the same session as `session_<id>` or
 * `claude-code-session_<id>`; every spelling is asked. This is Brain's record of which surface started the session, never
 * anything the worker said about itself — the reported id only selects which
 * of Brain's rows to read. Empty when Brain fired nothing that produced it (a
 * scheduled arrival, or a session id nobody reported).
 */
export async function routineRefsForSession(sessionRef: string): Promise<string[]> {
  // `cse_<id>`, `session_<id>` and `claude-code-session_<id>` are all seen in
  // production for one provider session; the id is what follows the last prefix.
  const bare = sessionRef.replace(/^(?:.*session_|cse_)/, '');
  if (!bare || bare === sessionRef && !/^[A-Za-z0-9]{8,}$/.test(bare)) return [];
  const rows = await getDb().all<{ routine_ref: string | null }>(
    `SELECT DISTINCT routine_ref FROM bin_dispatch
      WHERE state = 'SENT' AND routine_ref IS NOT NULL AND session_ref IN (?, ?, ?, ?)`,
    [sessionRef, `cse_${bare}`, `session_${bare}`, `claude-code-session_${bare}`],
  );
  return rows.map((row) => row.routine_ref).filter((ref): ref is string => !!ref);
}
