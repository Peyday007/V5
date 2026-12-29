/**
 * The distributed work queue.
 *
 * Everything in this file exists to answer one question safely: **who owns this
 * work item right now?** The answer is never what a caller says it is. It comes
 * from a row, inside the same statement that changes it.
 *
 * ---------------------------------------------------------------------------
 * The one idea
 * ---------------------------------------------------------------------------
 *
 * A claim is a compare-and-swap on `lease_generation`.
 *
 *   1. Read some candidates and their current generation.
 *   2. `UPDATE ... WHERE id = ? AND lease_generation = ?`
 *   3. `changes === 1` means you won. `0` means somebody else did.
 *
 * Two workers can both read generation 7 and both attempt the swap. Exactly one
 * matches, because the winner's update made it 8 before the loser's statement
 * ran. The loser is not an error and is not retried against the same row; it
 * moves to the next candidate.
 *
 * This works identically on SQLite and Postgres because both drivers report
 * `changes` the same way, which is the entire reason the queue does not need
 * `SELECT ... FOR UPDATE` to be correct. Postgres additionally gets
 * `FOR UPDATE SKIP LOCKED` on the *candidate select* — that reduces the number
 * of losers under contention, and if it were deleted tomorrow the queue would
 * be slower and still correct.
 *
 * ---------------------------------------------------------------------------
 * Fencing
 * ---------------------------------------------------------------------------
 *
 * The generation is also the fencing token. Every later operation by the owner
 * — heartbeat, complete, fail, release — presents the lease id and the
 * generation it was given, and every one of them is a single guarded `UPDATE`
 * whose `WHERE` carries the whole proof: the item, the lease id, the
 * generation, the worker id taken from the *authenticated principal*, the
 * `LEASED` state, and an expiry still in the future.
 *
 * There is no read-then-write window for a race to live in. A worker whose
 * lease expired while it was busy comes back holding generation 7 against a row
 * now on 8, and matches nothing. It cannot resurrect the item, cannot overwrite
 * the new owner's result, and cannot report success for work somebody else is
 * already redoing.
 *
 * ---------------------------------------------------------------------------
 * What this is not
 * ---------------------------------------------------------------------------
 *
 * Not exactly-once execution. A lease can expire after a worker performed an
 * effect and before it recorded completion, so the item is redelivered and the
 * effect happens twice. Fencing protects the *queue state*; protecting the
 * *effect* is Step 6. Until Step 6 exists, the only work this queue may carry
 * is work that is safe to perform more than once.
 */
import { getDb } from '../db/database.ts';
import { classifyInfraFailure } from '../db/infra.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../domain/systemCommercialScope.ts';
import { recordEvent } from './events.ts';
import type { SqlParam } from '../db/types.ts';
import { newId, nowIso, parseJson, toJson } from './util.ts';
import { cachedLiveGoalWorkItemClause, liveGoalWorkItemClause } from '../services/goals/goalWork.ts';
import type {
  ActorType,
  ClaimedWork,
  LeaseOutcome,
  LeaseRejection,
  WorkFailureCategory,
  WorkItem,
  WorkItemCheckpoint,
  WorkItemCheckpointRow,
  WorkItemRow,
  WorkItemState,
  WorkLease,
  WorkLeaseRow,
  WorkerScope,
} from '../domain/types.ts';

/* ------------------------------------------------------------------------- */
/* Time                                                                       */
/* ------------------------------------------------------------------------- */

/**
 * The one clock, so there is one place to read when arguing about it.
 *
 * Lease decisions use the Brain's own clock and never a worker-supplied time —
 * that is the property that matters, and it is absolute. What it is *not* is
 * the database's clock: timestamps in this project are ISO-8601 text in both
 * backends by deliberate design (see docs/CLOUD.md), and reaching for `now()`
 * or `CURRENT_TIMESTAMP` would add a fifth difference between the two schemas
 * for a benefit measured in milliseconds.
 *
 * The assumption is therefore that Brain instances agree on the time to within
 * far less than a lease duration. Fly machines run NTP; the exposure is bounded
 * by `leaseMs`; and if it is ever wrong the failure is a lease reclaimed early
 * or late, not a lease with two owners — because ownership is decided by the
 * generation swap, not by the clock.
 */
export function queueNow(): string {
  return nowIso();
}

function plusMs(from: string, ms: number): string {
  return new Date(new Date(from).getTime() + ms).toISOString();
}

/* ------------------------------------------------------------------------- */
/* Bounds                                                                     */
/* ------------------------------------------------------------------------- */

/** A queue is a dispatcher. Nothing here should ever be large. */
export const MAX_PAYLOAD_BYTES = 16 * 1024;
export const MAX_DETAIL_CHARS = 2000;
export const MAX_SUMMARY_CHARS = 2000;
export const MAX_RESULT_REF_CHARS = 512;
export const MAX_CLAIM_BATCH = 25;

/** Bounded so a caller cannot ask for a lease that never expires. */
export const MIN_LEASE_MS = 5_000;
export const MAX_LEASE_MS = 60 * 60 * 1000;
export const DEFAULT_LEASE_MS = 5 * 60 * 1000;

export function clampLeaseMs(ms: number | undefined): number {
  if (!Number.isFinite(ms ?? NaN)) return DEFAULT_LEASE_MS;
  return Math.min(MAX_LEASE_MS, Math.max(MIN_LEASE_MS, Math.floor(ms as number)));
}

/** Bounded exponential backoff, so a poisonous item cannot spin the fleet. */
export function retryDelayMs(attemptCount: number): number {
  const base = 2_000;
  const capped = Math.min(attemptCount, 10);
  return Math.min(5 * 60_000, base * 2 ** Math.max(0, capped - 1));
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

export function mapWorkItem(row: WorkItemRow): WorkItem {
  return {
    id: row.id,
    projectId: row.project_id,
    workType: row.work_type,
    state: row.state as WorkItemState,
    priority: row.priority,
    availableAt: row.available_at,
    payload: parseJson<Record<string, unknown>>(row.payload, {}),
    requiredScopes: parseJson<WorkerScope[]>(row.required_scopes, []),
    targetWorkerId: row.target_worker_id,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    leaseGeneration: row.lease_generation,
    leaseId: row.lease_id,
    workerId: row.worker_id,
    leaseCredentialId: row.lease_credential_id,
    leasedAt: row.leased_at,
    heartbeatAt: row.heartbeat_at,
    leaseExpiresAt: row.lease_expires_at,
    resultRef: row.result_ref,
    resultSummary: row.result_summary,
    failureCategory: row.failure_category as WorkFailureCategory | null,
    cancelledReason: row.cancelled_reason,
    correlationId: row.correlation_id,
    orchestrationId: row.orchestration_id,
    fragmentId: row.fragment_id,
    binId: row.bin_id ?? null,
    createdByType: row.created_by_type as ActorType,
    createdById: row.created_by_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

export function mapWorkLease(row: WorkLeaseRow): WorkLease {
  return {
    id: row.id,
    workItemId: row.work_item_id,
    projectId: row.project_id,
    attemptNumber: row.attempt_number,
    leaseGeneration: row.lease_generation,
    workerId: row.worker_id,
    credentialId: row.credential_id,
    claimedAt: row.claimed_at,
    expiresAt: row.expires_at,
    lastHeartbeatAt: row.last_heartbeat_at,
    heartbeatCount: row.heartbeat_count,
    endedAt: row.ended_at,
    outcome: row.outcome as LeaseOutcome | null,
    detail: row.detail,
    requestId: row.request_id,
  };
}

/* ------------------------------------------------------------------------- */
/* Reading                                                                    */
/* ------------------------------------------------------------------------- */

export async function getWorkItem(id: string): Promise<WorkItem | null> {
  const row = await getDb().get<WorkItemRow>('SELECT * FROM work_items WHERE id = ?', [id]);
  return row ? mapWorkItem(row) : null;
}

/**
 * The raw row, for the one caller that needs the shape the queue's own
 * `admit` hook is written against rather than the view type.
 *
 * Deliberately not a second way to read an item: `getWorkItem` stays the
 * reader for everything that displays or reasons about one. This exists
 * because `admit` is handed a `WorkItemRow` by `claimWork`, so anything asking
 * that same question outside a claim — a diagnostic recording *why* a holder
 * was handed nothing — has to ask it about the same shape, or it is answering
 * a different question from the one the claim asked.
 */
export async function getWorkItemRow(id: string): Promise<WorkItemRow | null> {
  const row = await getDb().get<WorkItemRow>('SELECT * FROM work_items WHERE id = ?', [id]);
  return row ?? null;
}

/** Rows by id, in the ids' order, in one statement per 200 ids (not one pool checkout each). */
export async function getWorkItemRows(ids: readonly string[]): Promise<WorkItemRow[]> {
  const byId = new Map<string, WorkItemRow>();
  for (let at = 0; at < ids.length; at += 200) {
    const chunk = ids.slice(at, at + 200);
    for (const row of await getDb().all<WorkItemRow>(`SELECT * FROM work_items WHERE id IN (${chunk.map(() => '?').join(', ')})`, chunk)) byId.set(row.id, row);
  }
  return ids.map((id) => byId.get(id)).filter((row): row is WorkItemRow => row !== undefined);
}

export async function listWorkItems(
  projectId: string,
  options: { states?: WorkItemState[]; limit?: number } = {},
): Promise<WorkItem[]> {
  const limit = Math.min(500, Math.max(1, options.limit ?? 100));
  const states = options.states ?? [];
  const where = states.length
    ? `project_id = ? AND state IN (${states.map(() => '?').join(', ')})`
    : 'project_id = ?';
  const rows = await getDb().all<WorkItemRow>(
    `SELECT * FROM work_items WHERE ${where}
      ORDER BY priority DESC, available_at, created_at, id LIMIT ${limit}`,
    [projectId, ...states],
  );
  return rows.map(mapWorkItem);
}

/**
 * What a worker holding this bin may reach, as one SQL predicate.
 *
 * Single-sourced for the reason the dispatchable predicate is: the claim and
 * the "is there anything left" read must agree exactly, and the first version
 * of this — `bin_id = ?` written out twice — disagreed with reality in both
 * places at once. A bin whose packet had queued work reported no items and no
 * open work, so three dispatched workers concluded it was finished and
 * released it.
 *
 * A bin naming an orchestration is a lease on that packet, so it reaches the
 * packet's untagged work; a bin naming none reaches only what carries its id.
 * Neither reaches another bin's items or the project's wider queue.
 */
export function binScopeSql(bin: BinConfinement): { clause: string; params: SqlParam[] } {
  return bin.orchestrationId
    ? {
        clause: '(bin_id = ? OR (bin_id IS NULL AND orchestration_id = ?))',
        params: [bin.id, bin.orchestrationId],
      }
    : { clause: 'bin_id = ?', params: [bin.id] };
}

/**
 * Every unit a bin reaches, whatever state it is in.
 *
 * A bin's units are ordinary queue rows; this is the only thing that gathers
 * them, and it is a read. Nothing here decides ownership.
 */
export async function listWorkItemsForBin(bin: BinConfinement): Promise<WorkItem[]> {
  const scope = binScopeSql(bin);
  const rows = await getDb().all<WorkItemRow>(
    `SELECT * FROM work_items WHERE ${scope.clause}
      ORDER BY priority DESC, available_at, created_at, id LIMIT 500`,
    scope.params,
  );
  return rows.map(mapWorkItem);
}

/**
 * Every unit of one research packet, whatever state it is in.
 *
 * Unbounded on purpose. This is the one read that decides whether a packet's
 * work exists, and a packet's own work is small; reading it as a filter over a
 * project-wide window (`listWorkItems(projectId, { limit: 500 })`) made a
 * packet in a busy project look as though it had none — Cash Mode 1's
 * researching packets read "0 work items" with their fragment item QUEUED
 * outside the window. Indexed by `idx_work_items_orchestration` on both
 * backends.
 */
export async function listWorkItemsForOrchestration(orchestrationId: string): Promise<WorkItem[]> {
  const rows = await getDb().all<WorkItemRow>(
    `SELECT * FROM work_items WHERE orchestration_id = ?
      ORDER BY priority DESC, available_at, created_at, id`,
    [orchestrationId],
  );
  return rows.map(mapWorkItem);
}

/** Whether this packet has a work item in the given states, or any history when states are omitted. */
export async function hasWorkItemsForOrchestration(orchestrationId: string, states?: readonly WorkItemState[]): Promise<boolean> {
  if (states?.length === 0) return false;
  const stateClause = states ? ` AND state IN (${states.map(() => '?').join(', ')})` : '';
  const row = await getDb().get<{ present: number }>(
    `SELECT 1 AS present FROM work_items WHERE orchestration_id = ?${stateClause} LIMIT 1`,
    [orchestrationId, ...(states ?? [])],
  );
  return !!row;
}

/** The attempt history for one item, oldest first. */
export async function listLeases(workItemId: string): Promise<WorkLease[]> {
  const rows = await getDb().all<WorkLeaseRow>(
    'SELECT * FROM work_leases WHERE work_item_id = ? ORDER BY lease_generation',
    [workItemId],
  );
  return rows.map(mapWorkLease);
}

/* ------------------------------------------------------------------------- */
/* Enqueue                                                                    */
/* ------------------------------------------------------------------------- */

export interface EnqueueInput {
  projectId: string;
  workType: string;
  payload?: Record<string, unknown>;
  priority?: number;
  requiredScopes?: WorkerScope[];
  targetWorkerId?: string | null;
  maxAttempts?: number;
  availableAt?: string;
  correlationId?: string | null;
  /**
   * The research assignment this item belongs to. A pointer, never a copy of
   * the assignment: what the worker must research is read from the fragment
   * row through a scoped tool, not from the payload.
   */
  orchestrationId?: string | null;
  fragmentId?: string | null;
  /** Fragments safely researched in one session share this name. */
  bundleKey?: string | null;
  /** The bin this unit belongs to. A bin's units are ordinary queue rows. */
  binId?: string | null;
  createdByType: ActorType;
  createdById?: string | null;
}

export class PayloadTooLarge extends Error {
  constructor(bytes: number) {
    super(`A work payload may be at most ${MAX_PAYLOAD_BYTES} bytes; this one is ${bytes}.`);
    this.name = 'PayloadTooLarge';
  }
}

export async function enqueueWork(input: EnqueueInput): Promise<WorkItem> {
  const payload = toJson(input.payload ?? {});
  const bytes = Buffer.byteLength(payload, 'utf8');
  if (bytes > MAX_PAYLOAD_BYTES) throw new PayloadTooLarge(bytes);

  const id = newId('wki');
  const at = queueNow();
  await getDb().run(
    `INSERT INTO work_items (id, project_id, work_type, state, priority, available_at, payload,
       required_scopes, target_worker_id, attempt_count, max_attempts, lease_generation,
       lease_id, worker_id, lease_credential_id, leased_at, heartbeat_at, lease_expires_at,
       result_ref, result_summary, failure_category, cancelled_reason, correlation_id,
       orchestration_id, fragment_id, bundle_key, bin_id,
       created_by_type, created_by_id, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, 'QUEUED', ?, ?, ?, ?, ?, 0, ?, 0,
             NULL, NULL, NULL, NULL, NULL, NULL,
             NULL, NULL, NULL, NULL, ?,
             ?, ?, ?, ?,
             ?, ?, ?, ?, NULL)`,
    [
      id,
      input.projectId,
      input.workType,
      Math.min(9, Math.max(0, input.priority ?? 5)),
      input.availableAt ?? at,
      payload,
      toJson(input.requiredScopes ?? []),
      input.targetWorkerId ?? null,
      Math.max(1, input.maxAttempts ?? 3),
      input.correlationId ?? null,
      input.orchestrationId ?? null,
      input.fragmentId ?? null,
      input.bundleKey ?? null,
      input.binId ?? null,
      input.createdByType,
      input.createdById ?? null,
      at,
      at,
    ],
  );
  const created = await getWorkItem(id);
  if (!created) throw new Error('The work item disappeared immediately after being written.');
  return created;
}

/* ------------------------------------------------------------------------- */
/* Claiming                                                                   */
/* ------------------------------------------------------------------------- */

/** One project this worker may take work from, and what it holds there. */
export interface ClaimScope {
  projectId: string;
  scopes: WorkerScope[];
}

/**
 * The bin a claiming worker is inside, as the server read it.
 *
 * One object rather than two parameters because both halves must come from the
 * same bin row — `confinementFor` in `repos/bins.ts` is the only thing that
 * builds one, and it builds it from a bin the server itself looked up.
 */
export interface BinConfinement {
  id: string;
  orchestrationId: string | null;
}

export interface ClaimInput {
  workerId: string;
  credentialId?: string | null;
  /** Server-side free-lane caller only. External connectors cannot claim this project. */
  systemCommercialFreeLane?: true;
  /** Existing native standing producer preference over one claimable continuation. */
  standingProducerReplacementId?: string;
  /** One filtered native verifier page after a full window of producer-principal refusals. */
  excludeResearchProducer?: boolean;
  /** An extra already-scoped native verifier page after the spillover turn found no work. */
  standingVerifierFallback?: true;
  /** Aggregate observation of the bounded standing-only rank read. */
  onStandingVerifierRead?: (outcome: 'cacheMiss' | 'empty' | 'rows') => void;
  /** Optional native preference only: record a classified failure before offering any candidate. */
  onStandingVerifierTransientReadFailure?: () => void;
  /** Live membership, read this request. Never anything the caller sent. */
  scopes: ClaimScope[];
  workTypes?: string[];
  /**
   * Narrow a claim to one packet, and optionally to one bundle within it.
   *
   * An activation started to drain a particular packet should not be able to
   * pick up somebody else's work because it happened to be higher priority.
   * Both are filters over rows the *server* holds — the caller names a packet
   * it may already reach, it does not gain reach by naming one. Authorization
   * is still membership and scopes, checked per item, unchanged.
   */
  orchestrationId?: string | null;
  bundleKey?: string | null;
  /**
   * Confine a claim to the bin the worker is holding.
   *
   * Step 10's worker never passes this itself: the bin is read from the lease
   * the worker holds, so naming one is not a way to reach another. It is a
   * filter over rows the server already decided the caller may see.
   *
   * Both fields come from one bin row — see `BinConfinement`.
   */
  bin?: BinConfinement | null;
  limit?: number;
  leaseMs?: number;
  requestId?: string | null;
  /**
   * An extra, asynchronous eligibility question asked *before* the swap.
   *
   * Injected rather than imported so this repository keeps knowing nothing
   * about research, audits or fleets — the caller supplies the rule and this
   * supplies the only place it can be applied without cost.
   *
   * "Before the swap" is the whole point. The compare-and-swap below is what
   * increments `attempt_count`, so a candidate rejected here consumes no
   * attempt, no lease, no generation and no history: it is simply not this
   * worker's to take, and the next candidate is considered. A guard applied
   * after the claim would burn one of an item's two attempts every time an
   * ineligible worker looked at it, and an audit item would exhaust itself
   * against the very rule meant to protect it.
   */
  admit?: (item: WorkItemRow) => Promise<{ ok: boolean; reason?: string }>;
  /**
   * Told about each candidate the admission rule turned away.
   *
   * Without it a refused worker is answered "no work", which is true and
   * useless: it cannot tell "the queue is empty" from "this role is waiting for
   * a surface that is not you", and neither can an operator reading the logs.
   */
  onSkip?: (item: WorkItemRow, reason: string) => void;
  /** Release a transient admission reservation if the queue compare-and-swap loses. */
  onClaimLost?: (item: WorkItemRow) => void;
}

function eligibleFor(item: WorkItemRow, held: Set<string>): boolean {
  const required = parseJson<string[]>(item.required_scopes, []);
  return required.every((scope) => held.has(scope));
}

/**
 * Take up to `limit` items, atomically.
 *
 * Returns an empty array when there is nothing to do. That is a normal answer
 * and not an error: an idle fleet asks this constantly.
 */
/**
 * What a worker could actually be handed, as one string.
 *
 * `DISPATCHABLE_SQL` is this fragment one object up, and it exists for the
 * same reason: the claim and the reading that reports how much claimable work
 * there is must not be two different opinions. They were, the moment the
 * ceiling went into the claim — `queueMetrics.claimable` would have gone on
 * counting items no worker can be given, which is a diagnostic lying about
 * exactly the state the ceiling creates.
 *
 * Two placeholders, both the current time: one for the queued branch and one
 * for the expired-lease branch.
 */
export const CLAIMABLE_SQL = `( (state = 'QUEUED' AND available_at <= ?)
       OR (state = 'LEASED' AND lease_expires_at <= ?) )
      AND attempt_count < max_attempts`;

function standingProducerExhaustionSql(fragmentMatch: string): string {
  return `EXISTS (
  SELECT 1 FROM work_items spent
   WHERE spent.orchestration_id = replacement.orchestration_id AND spent.project_id = replacement.project_id
     AND (${fragmentMatch}) AND spent.work_type = replacement.work_type
     AND spent.created_at <= replacement.created_at
     AND spent.state = 'FAILED' AND spent.failure_category = 'ATTEMPTS_EXHAUSTED'
     AND spent.attempt_count >= spent.max_attempts
)`;
}

/** Whether the `replacement` row continues an exhausted producer on the same fragment. */
export const STANDING_REPLACEMENT_EXHAUSTION_SQL = standingProducerExhaustionSql('spent.fragment_id = replacement.fragment_id');

/** The existing native preference also reaches the repair minted for that very fragment.
 * A retry is a new fragment id (retryFragment); the direct parent, stable key and
 * consecutive attempt bind it to the exhausted producer, not another packet question.
 */
export const STANDING_PRODUCER_CONTINUATION_SQL = standingProducerExhaustionSql(`spent.fragment_id = replacement.fragment_id OR EXISTS (
  SELECT 1 FROM research_fragments repair
   JOIN research_fragments prior ON prior.id = repair.parent_fragment_id
      AND prior.orchestration_id = repair.orchestration_id AND prior.project_id = repair.project_id
      AND prior.layer_id = repair.layer_id AND prior.fragment_key = repair.fragment_key
      AND prior.attempt + 1 = repair.attempt
   WHERE repair.id = replacement.fragment_id AND repair.orchestration_id = replacement.orchestration_id
     AND repair.project_id = replacement.project_id AND repair.status = 'QUEUED'
     AND prior.id = spent.fragment_id AND prior.status = 'BLOCKED'
)`);

/** Any prior fragment lease counts, even a refunded one. Only static SQL references are accepted here. */
export function researchProducerLeaseSql(fragment: '?' | 'work_items.fragment_id'): string {
  return `SELECT 1 FROM work_items f JOIN work_leases l ON l.work_item_id = f.id
           WHERE f.fragment_id = ${fragment} AND f.work_type = 'RESEARCH_FRAGMENT' AND l.worker_id = ?
           LIMIT 1`;
}

export async function claimWork(input: ClaimInput): Promise<ClaimedWork[]> {
  const db = getDb();
  const limit = Math.min(MAX_CLAIM_BATCH, Math.max(1, input.limit ?? 1));
  const leaseMs = clampLeaseMs(input.leaseMs);
  const projectIds = input.scopes.map((scope) => scope.projectId).filter((projectId) =>
    projectId !== SYSTEM_COMMERCIAL_PROJECT_ID || (input.systemCommercialFreeLane === true && !input.credentialId),
  );
  if (projectIds.length === 0) return [];

  const heldByProject = new Map<string, Set<string>>();
  for (const scope of input.scopes) heldByProject.set(scope.projectId, new Set(scope.scopes));

  const claimed: ClaimedWork[] = [];
  // Look at more rows than are needed, because some will be lost to other
  // workers and some will be filtered out by scope. Bounded, so a worker
  // cannot ask the database to sort the world.
  const candidateLimit = Math.min(200, limit * 8);

  /*
   * Rows already looked at, so the next round reads the next page.
   *
   * Production, 2026-11-04 20:56Z → 00:05Z: the free lane claimed nothing for
   * three hours while 34 commercial fragments waited. It claims one item at a
   * time with an `admit` rule, so each round read the same top eight rows by
   * priority — work its rule declines (another lane's, one cooling down after
   * a provider failure, one it may not audit) — refused all eight, and the
   * "another round would give the same answer" break below ended the claim.
   * Nothing past the eighth row was ever offered to it. Each round now skips
   * what it saw and reads a page twice as large, so declined work at the head
   * of the queue cannot hide claimable work behind it.
   */
  const seen: string[] = [];
  const filterResearchProducer = input.systemCommercialFreeLane && input.excludeResearchProducer &&
    input.workTypes?.length === 1 && input.workTypes[0] === 'RESEARCH_VERIFY';
  if (input.standingProducerReplacementId &&
      (!input.systemCommercialFreeLane || input.credentialId || !input.admit || limit !== 1 ||
        !input.orchestrationId || input.workTypes?.length !== 1 || input.workTypes[0] !== 'RESEARCH_FRAGMENT' ||
        !projectIds.includes(SYSTEM_COMMERCIAL_PROJECT_ID))) return [];
  if (input.standingVerifierFallback &&
      (!filterResearchProducer || input.credentialId || !input.admit || limit !== 1 ||
        projectIds.length !== 1 || projectIds[0] !== SYSTEM_COMMERCIAL_PROJECT_ID)) {
    return [];
  }
  // An explicit packet makes this tier constant throughout the ranked page.
  // Keep the standing fallback's cache requirement and global cross-packet ordering.
  const tier = input.standingVerifierFallback
    ? cachedLiveGoalWorkItemClause()
    : input.orchestrationId
      ? { sql: '(1 = 0)', params: [] }
      : await liveGoalWorkItemClause();
  if (!tier) {
    input.onStandingVerifierRead?.('cacheMiss');
    return [];
  }
  const maxPages = filterResearchProducer ? 1 : 3;
  for (let round = 0; round < maxPages && claimed.length < limit; round += 1) {
    const now = queueNow();
    // The tier's placeholders come first: it is in the select list, ahead of the WHERE.
    const params: SqlParam[] = [...tier.params, now, now, ...projectIds];
    let typeClause = '';
    if (input.workTypes && input.workTypes.length > 0) {
      typeClause = ` AND work_type IN (${input.workTypes.map(() => '?').join(', ')})`;
      params.push(...input.workTypes);
    }
    if (filterResearchProducer) {
      // The scalar LIMIT keeps the lookup on each ready candidate's existing fragment/lease
      // indexes rather than building a history-wide producer set. The final admit rule still runs.
      typeClause += ` AND (${researchProducerLeaseSql('work_items.fragment_id')}) IS NULL`;
      params.push(input.workerId);
    }
    if (input.orchestrationId) {
      typeClause += ' AND orchestration_id = ?';
      params.push(input.orchestrationId);
    }
    if (input.standingProducerReplacementId) {
      typeClause += " AND id = ? AND project_id = ?";
      params.push(input.standingProducerReplacementId, SYSTEM_COMMERCIAL_PROJECT_ID);
    }
    if (input.bundleKey) {
      typeClause += ' AND bundle_key = ?';
      params.push(input.bundleKey);
    }
    if (input.bin) {
      /*
       * The confinement, from `binScopeSql` so that it cannot drift from the
       * read that answers "is this bin finished".
       *
       * The first version was `AND bin_id = ?` inline, and against a research
       * packet it confined the worker to the empty set. Nothing sets `bin_id`
       * on a research work item and nothing should: `startPacket` enqueues the
       * planning job before the bin exists, and `advancePacket` — Step 9's,
       * correctly ignorant of Step 10 — creates every later fragment,
       * verification, synthesis and audit item with no bin at all.
       */
      const scope = binScopeSql(input.bin);
      typeClause += ` AND ${scope.clause}`;
      params.push(...scope.params);
    }
    params.push(input.workerId);
    const seenClause = seen.length > 0 ? ` AND id NOT IN (${seen.map(() => '?').join(', ')})` : '';
    params.push(...seen);
    const pageLimit = Math.min(200, candidateLimit * 2 ** round);

    // An expired lease is claimable work. That is what makes recovery
    // independent of any process staying alive: the next worker to ask picks it
    // up, whether or not a sweeper ever ran.
    //
    // Deliberately *not* `FOR UPDATE SKIP LOCKED`. Outside a transaction those
    // row locks are released the moment the statement ends, so they would skip
    // nothing and mean nothing; inside one, they would buy contention avoidance
    // at the price of holding locks across the whole batch. The compare-and-swap
    // below is what makes the claim correct either way, and one code path that
    // is provable on both backends is worth more here than a second one that is
    // faster under a contention level this fleet does not yet have.
    /*
     * Within one priority, each project takes its turn before any project's
     * next (`project_turn`), and only then does age decide. The launch pass
     * already gives each goal's project its turn (`nextLaunchable`), and this
     * scan undid it: oldest-first across the Brain meant a project's research
     * waited behind every older project's whole queue. Production, 2026-11-26
     * 01:35Z: fragments start only while web search can feed them, 845
     * evaluation items waited at priority 8–9, and a goal created six hours
     * earlier (dec1125c p10) had not had one item started — while older goals'
     * later fragments ran. Fair across projects, a new goal's decisive question
     * is asked within a turn, and no project's backlog holds another's.
     */
    // Rank only the scheduling fields, then load payloads for the bounded
    // page. The join is in the same statement and preserves the ranked order.
    const candidates = await db.all<WorkItemRow>(
      `SELECT work_items.*
         FROM (
           SELECT id, priority, available_at, created_at,
                  CASE WHEN ${tier.sql} THEN 0 ELSE 1 END AS claim_tier,
                  ROW_NUMBER() OVER (PARTITION BY project_id, priority ORDER BY available_at, created_at, id) AS project_turn
             FROM work_items
            WHERE ${CLAIMABLE_SQL}
              AND project_id IN (${projectIds.map(() => '?').join(', ')})${typeClause}
              AND (target_worker_id IS NULL OR target_worker_id = ?)${seenClause}
            ORDER BY priority DESC, claim_tier, project_turn, available_at, created_at, id
            LIMIT ${pageLimit}
         ) turns
         JOIN work_items ON work_items.id = turns.id
        ORDER BY turns.priority DESC, turns.claim_tier, turns.project_turn, turns.available_at, turns.created_at, turns.id`,
      params,
    ).catch((error: unknown) => {
      // A rejected SELECT has not attempted a lease. Never fall through on
      // admission or write errors, where retrying may duplicate ownership.
      if (!input.standingVerifierFallback || !input.onStandingVerifierTransientReadFailure ||
          !classifyInfraFailure(error)) throw error;
      input.onStandingVerifierTransientReadFailure();
      return null;
    });
    if (candidates === null) return claimed;
    if (input.standingVerifierFallback) {
      input.onStandingVerifierRead?.(candidates.length === 0 ? 'empty' : 'rows');
    }
    if (candidates.length === 0) break;
    for (const candidate of candidates) seen.push(candidate.id);

    let wonThisRound = 0;
    for (const candidate of candidates) {
      if (claimed.length >= limit) break;
      const held = heldByProject.get(candidate.project_id);
      if (!held || !eligibleFor(candidate, held)) continue;

      // The caller's rule, asked before anything is spent. A refusal here is
      // indistinguishable from "somebody else won it": the item stays QUEUED at
      // the same generation with the same attempt count, and another worker may
      // take it a moment later.
      if (input.admit) {
        const admitted = await input.admit(candidate);
        if (!admitted.ok) {
          input.onSkip?.(candidate, admitted.reason ?? 'not admitted');
          continue;
        }
      }

      const swapAt = queueNow();
      const leaseId = newId('wls');
      const expiresAt = plusMs(swapAt, leaseMs);

      // The compare-and-swap. Everything that must happen exactly once happens
      // in this one statement: ownership, the attempt count, and the fencing
      // generation — and the ceiling, in the same statement that spends it.
      //
      // `attempt_count < max_attempts` is in both the candidate read and here,
      // and it is here that it binds: two claimants racing for an item's last
      // attempt must not both get one.
      //
      // It was in neither, and the ceiling therefore meant nothing on the path
      // that actually needs it. `failWork` honours it, so an item a worker
      // *reports* failed retires correctly — but an item whose lease merely
      // **expires** was re-offered forever, charged another attempt each time,
      // and nothing ever looked at the number again. Production, Cash Mode 1:
      // `wki_207ff7c14abf46c19fd8` at 4/2 and `wki_7b51a43e958f42f7b5ba` at
      // 5/2, both LEASED on leases that lapsed days earlier, both still
      // candidates. A bin cannot reach that state, because §23 put the same
      // clause in `DISPATCHABLE_SQL`; the work item inside the bin could,
      // because it never got one. That asymmetry is the whole defect.
      //
      // An exhausted item now stops being offered instead of cycling, which is
      // what lets `concludeUnworkablePackets` see it: that sweep selects a live
      // packet holding only work past its own ceilings, and its answering
      // transition is what turns the stop into a decision rather than a stall.
      const generation = candidate.lease_generation + 1;
      const attemptNumber = candidate.attempt_count + 1;

      // Publish ownership and its attempt/producer history together. A rejected history
      // write must not leave a worker-less lease that spent the last attempt.
      // Do not hold a transaction across candidate reads, admission, or other items.
      const won = await db.transaction(async () => {
        const result = await db.run(
          `UPDATE work_items
              SET state = 'LEASED',
                  worker_id = ?,
                  lease_id = ?,
                  lease_credential_id = ?,
                  lease_generation = lease_generation + 1,
                  attempt_count = attempt_count + 1,
                  leased_at = ?, heartbeat_at = ?, lease_expires_at = ?, updated_at = ?
            WHERE id = ?
              AND lease_generation = ?
              AND available_at <= ?
              AND attempt_count < max_attempts
              AND ( state = 'QUEUED'
                 OR (state = 'LEASED' AND lease_expires_at <= ?) )`,
          [
            input.workerId,
            leaseId,
            input.credentialId ?? null,
            swapAt,
            swapAt,
            expiresAt,
            swapAt,
            candidate.id,
            candidate.lease_generation,
            swapAt,
            swapAt,
          ],
        );
        if (result.changes !== 1) return false;

        // The previous lease, if there was one, ended because it ran out. Record
        // that before opening the new one, so the history reads in order.
        if (candidate.state === 'LEASED' && candidate.lease_id) {
          await db.run(
            `UPDATE work_leases
                SET ended_at = ?, outcome = 'EXPIRED',
                    detail = COALESCE(detail, 'The lease expired and the item was reclaimed.')
              WHERE work_item_id = ? AND lease_generation = ? AND ended_at IS NULL`,
            [swapAt, candidate.id, candidate.lease_generation],
          );
        }

        await db.run(
          `INSERT INTO work_leases (id, work_item_id, project_id, attempt_number, lease_generation,
             worker_id, credential_id, claimed_at, expires_at, last_heartbeat_at, heartbeat_count,
             ended_at, outcome, detail, request_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, NULL, NULL, ?)`,
          [
            leaseId,
            candidate.id,
            candidate.project_id,
            attemptNumber,
            generation,
            input.workerId,
            input.credentialId ?? null,
            swapAt,
            expiresAt,
            input.requestId ?? null,
          ],
        );
        return true;
      });
      if (!won) {
        input.onClaimLost?.(candidate);
        continue; // somebody else won it; not an error
      }

      claimed.push({
        workItemId: candidate.id,
        projectId: candidate.project_id,
        workType: candidate.work_type,
        payload: parseJson<Record<string, unknown>>(candidate.payload, {}),
        priority: candidate.priority,
        attemptNumber,
        maxAttempts: candidate.max_attempts,
        leaseId,
        leaseGeneration: generation,
        leaseExpiresAt: expiresAt,
        correlationId: candidate.correlation_id,
      });
      wonThisRound += 1;
    }
    // Every row of the queue there is has been read: nothing further to offer.
    if (candidates.length < pageLimit) break;
    // Without an admit rule, a round that won nothing lost every row to other
    // workers or to scope, and the next page is as contended: stop, as before.
    if (wonThisRound === 0 && !input.admit) break;
  }

  return claimed;
}

/* ------------------------------------------------------------------------- */
/* Proving ownership                                                          */
/* ------------------------------------------------------------------------- */

export interface OwnershipProof {
  workItemId: string;
  workerId: string;
  leaseId: string;
  leaseGeneration: number;
}

export type LeaseResult =
  | { ok: true; item: WorkItem }
  | { ok: false; rejection: LeaseRejection };

/**
 * Why the guarded update matched nothing.
 *
 * Only ever called *after* an operation already failed, and only for a caller
 * the route layer has already authorized for this project — so reading the row
 * here reveals nothing that caller could not already see.
 */
async function classifyRejection(proof: OwnershipProof): Promise<LeaseRejection> {
  const row = await getDb().get<WorkItemRow>('SELECT * FROM work_items WHERE id = ?', [
    proof.workItemId,
  ]);
  if (!row) return 'NOT_FOUND';
  if (row.state === 'CANCELLED') return 'CANCELLED';
  if (row.state === 'SUCCEEDED' || row.state === 'FAILED') return 'ALREADY_TERMINAL';
  if (row.state !== 'LEASED') return 'NOT_LEASED';
  if (row.lease_generation !== proof.leaseGeneration) return 'STALE_GENERATION';
  if (row.worker_id !== proof.workerId || row.lease_id !== proof.leaseId) return 'NOT_THE_OWNER';
  if (row.lease_expires_at && row.lease_expires_at <= queueNow()) return 'LEASE_EXPIRED';
  return 'NOT_THE_OWNER';
}

/** The `WHERE` every ownership-sensitive operation shares. */
const OWNED = `id = ? AND state = 'LEASED' AND worker_id = ? AND lease_id = ?
   AND lease_generation = ? AND lease_expires_at > ?`;

function ownedParams(proof: OwnershipProof, now: string): SqlParam[] {
  return [proof.workItemId, proof.workerId, proof.leaseId, proof.leaseGeneration, now];
}

async function settle(proof: OwnershipProof, changes: number): Promise<LeaseResult> {
  if (changes !== 1) return { ok: false, rejection: await classifyRejection(proof) };
  const item = await getWorkItem(proof.workItemId);
  if (!item) return { ok: false, rejection: 'NOT_FOUND' };
  return { ok: true, item };
}

/* ------------------------------------------------------------------------- */
/* Heartbeat                                                                  */
/* ------------------------------------------------------------------------- */

export async function heartbeatWork(
  proof: OwnershipProof,
  options: { leaseMs?: number } = {},
): Promise<LeaseResult> {
  const db = getDb();
  const now = queueNow();
  // The extension is server-decided. A worker asking to hold something for a
  // week is asking, not deciding.
  const expiresAt = plusMs(now, clampLeaseMs(options.leaseMs));

  const result = await db.run(
    `UPDATE work_items SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ?
      WHERE ${OWNED}`,
    [now, expiresAt, now, ...ownedParams(proof, now)],
  );
  if (result.changes === 1) {
    // A counter and a timestamp, not a new row. A heartbeat every few seconds
    // across a fleet would otherwise be the largest table in the database.
    await db.run(
      `UPDATE work_leases
          SET last_heartbeat_at = ?, heartbeat_count = heartbeat_count + 1, expires_at = ?
        WHERE work_item_id = ? AND lease_generation = ?`,
      [now, expiresAt, proof.workItemId, proof.leaseGeneration],
    );
  }
  return await settle(proof, result.changes);
}

/* ------------------------------------------------------------------------- */
/* Terminal transitions                                                       */
/* ------------------------------------------------------------------------- */

async function endLease(
  proof: OwnershipProof,
  at: string,
  outcome: LeaseOutcome,
  detail: string | null,
): Promise<void> {
  await getDb().run(
    `UPDATE work_leases SET ended_at = ?, outcome = ?, detail = ?
      WHERE work_item_id = ? AND lease_generation = ?`,
    [at, outcome, bounded(detail, MAX_DETAIL_CHARS), proof.workItemId, proof.leaseGeneration],
  );
}

/**
 * The submission namespace whose committed operation *is* a research item's
 * whole output. Other namespaces on the same item (a blocker, a contradiction)
 * do not finish it.
 */
const ITEM_OUTPUT_NAMESPACE: Record<string, string> = {
  RESEARCH_PLAN: 'research.plan',
  RESEARCH_FRAGMENT: 'research.claims',
  RESEARCH_VERIFY: 'research.verify',
  RESEARCH_SYNTHESIZE: 'research.synthesis',
  RESEARCH_AUDIT: 'research.audit',
};

/**
 * Whether this exact work item's output has already committed.
 *
 * Read from Step 6's own record rather than from the packet: the operation key
 * is derived from the work item, so a SUCCEEDED row in the item's output
 * namespace is an exact statement that *this item* recorded its effect — never
 * "not applicable", which is what `researchItemRecorded` answers for several
 * cases and why it is unsafe for a retirement.
 */
export async function itemOutputRecorded(item: { id: string; workType: string }): Promise<boolean> {
  const ns = ITEM_OUTPUT_NAMESPACE[item.workType];
  if (!ns) return false;
  const row = await getDb().get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM idempotency_operations
      WHERE work_item_id = ? AND namespace = ? AND state = 'SUCCEEDED'`,
    [item.id, ns],
  );
  return Number(row?.n ?? 0) > 0;
}

export async function completeWork(
  proof: OwnershipProof,
  result: { resultRef?: string | null; summary?: string | null } = {},
): Promise<LeaseResult> {
  const now = queueNow();
  // The lease fields are cleared because the schema's own CHECK says a lease
  // exists if and only if the item is LEASED. Who did the work is not lost —
  // it is in work_leases, which is the append-only record of exactly that.
  const updated = await getDb().run(
    `UPDATE work_items
        SET state = 'SUCCEEDED', result_ref = ?, result_summary = ?,
            lease_id = NULL, worker_id = NULL, lease_expires_at = NULL,
            completed_at = ?, updated_at = ?
      WHERE ${OWNED}`,
    [
      bounded(result.resultRef, MAX_RESULT_REF_CHARS),
      bounded(result.summary, MAX_SUMMARY_CHARS),
      now,
      now,
      ...ownedParams(proof, now),
    ],
  );
  if (updated.changes === 1) await endLease(proof, now, 'SUCCEEDED', result.summary ?? null);
  return await settle(proof, updated.changes);
}

export interface FailInput {
  category: WorkFailureCategory;
  detail?: string | null;
  /** A worker may say "do not try this again"; policy still decides. */
  retryable?: boolean;
}

export async function failWork(proof: OwnershipProof, input: FailInput): Promise<LeaseResult> {
  const db = getDb();
  const now = queueNow();

  const current = await db.get<WorkItemRow>('SELECT * FROM work_items WHERE id = ?', [
    proof.workItemId,
  ]);
  if (!current) return { ok: false, rejection: 'NOT_FOUND' };

  // Whether another attempt is allowed is decided from the row, not from the
  // worker's opinion of it — but a worker saying "this input will never work"
  // is respected as a ceiling, never as a floor.
  const attemptsLeft = current.attempt_count < current.max_attempts;
  const retry = input.retryable !== false && attemptsLeft;

  const updated = retry
    ? await db.run(
        `UPDATE work_items
            SET state = 'QUEUED', failure_category = ?, available_at = ?,
                lease_id = NULL, worker_id = NULL, lease_expires_at = NULL,
                leased_at = NULL, heartbeat_at = NULL, updated_at = ?
          WHERE ${OWNED}`,
        [
          input.category,
          plusMs(now, retryDelayMs(current.attempt_count)),
          now,
          ...ownedParams(proof, now),
        ],
      )
    : await db.run(
        `UPDATE work_items
            SET state = 'FAILED', failure_category = ?,
                result_summary = ?,
                lease_id = NULL, worker_id = NULL, lease_expires_at = NULL,
                completed_at = ?, updated_at = ?
          WHERE ${OWNED}`,
        [
          attemptsLeft ? input.category : 'ATTEMPTS_EXHAUSTED',
          bounded(input.detail, MAX_SUMMARY_CHARS),
          now,
          now,
          ...ownedParams(proof, now),
        ],
      );

  if (updated.changes === 1) await endLease(proof, now, 'FAILED', input.detail ?? null);
  return await settle(proof, updated.changes);
}

/**
 * Give the work back, and give the attempt back with it.
 *
 * This docstring used to say the opposite — that the attempt is spent at claim
 * time and a release does not refund it — and the body below stopped being
 * that function before the sentence was changed. Corrected here rather than
 * deleted: a reader who believes it concludes that a clean release costs a
 * packet one of its attempts, which is exactly the reasoning the body's own
 * comment records as having cost the first real packet its Texas verification.
 */
export async function releaseWork(
  proof: OwnershipProof,
  detail?: string | null,
): Promise<LeaseResult> {
  const db = getDb();
  const now = queueNow();
  const current = await db.get<WorkItemRow>('SELECT * FROM work_items WHERE id = ?', [
    proof.workItemId,
  ]);
  if (!current) return { ok: false, rejection: 'NOT_FOUND' };

  /**
   * A release hands the attempt back. It never terminates the item.
   *
   * This used to fail the item with ATTEMPTS_EXHAUSTED when the budget was
   * spent, and that was wrong in the one situation the budget was never about.
   *
   * The attempt budget exists to bound *involuntary* redelivery — a worker that
   * crashes, or whose lease expires, being handed the same item forever. A
   * worker that hands the item back cleanly, having checkpointed what it
   * established, is the opposite of a runaway loop: it is precisely what the
   * worker contract asks for when an allowance runs out mid-item, and that
   * contract says in as many words that releasing costs the packet nothing.
   *
   * It cost the first real packet its Texas verification. The worker ran out of
   * budget on the item's second claim, did the right thing, released — and the
   * queue killed the item on the way out. So the honest options were to change
   * the sentence or change the code, and the sentence was right.
   *
   * Giving the attempt back is what makes it true rather than merely
   * survivable. An expiry and a failure still count, so redelivery is still
   * bounded by exactly what it was meant to bound; a claim-and-release pair is
   * now a no-op on the budget, as it should be, because nothing was tried.
   *
   * Written as a CASE rather than MAX/GREATEST: those are spelled differently
   * on the two backends and the dialect layer rewrites placeholders and rowid,
   * not scalar functions.
   */
  const updated = await db.run(
    `UPDATE work_items
        SET state = 'QUEUED', available_at = ?,
            attempt_count = CASE WHEN attempt_count > 0 THEN attempt_count - 1 ELSE 0 END,
            lease_id = NULL, worker_id = NULL, lease_expires_at = NULL,
            leased_at = NULL, heartbeat_at = NULL, updated_at = ?
      WHERE ${OWNED}`,
    [now, now, ...ownedParams(proof, now)],
  );

  if (updated.changes === 1) await endLease(proof, now, 'RELEASED', detail ?? null);
  return await settle(proof, updated.changes);
}

/* ------------------------------------------------------------------------- */
/* Cancellation                                                               */
/* ------------------------------------------------------------------------- */

export type CancelResult =
  | { ok: true; item: WorkItem }
  | { ok: false; reason: 'NOT_FOUND' | 'ALREADY_TERMINAL' | 'CLAIMED' };

/**
 * Give one work item more attempts, because a fault outside the work spent
 * the ones it had.
 *
 * `regrantBinAttempts` is this function one object up, and its argument is
 * inherited verbatim: the budget exists to stop Brain bouncing workers off
 * work that is not moving, and it was never meant to measure how *long* a
 * piece of work legitimately is. What is new is that the ceiling now binds at
 * the claim as well as at `failWork`, so an item that used to be re-offered
 * for ever now stops — correctly, and with no way past it. An escalation with
 * no answering transition is stuck rather than waiting, for the umpteenth
 * time in this repository, so here is the transition.
 *
 * Every restriction is load-bearing and every one of them is `regrantBinAttempts`'s:
 *
 *   - It **raises the ceiling and never resets the count**. §5: the spent
 *     attempts stay in the history, where a reader can see how this happened.
 *   - It **only ever raises**, so it cannot be used to strand an item.
 *   - It **refuses a terminal item**, so a finished, failed or cancelled one
 *     cannot be quietly reopened by widening a number.
 *   - It **records why**, on the project's own append-only history. An
 *     operator action with no audit row is invariant 3.
 *
 * It is not a retry and it performs no effect: an item whose lease is live
 * stays exactly where it is, and one that is `QUEUED` becomes claimable again
 * the next time somebody asks, through the ordinary path and with the ordinary
 * admission checks.
 */
export async function regrantWorkAttempts(input: {
  workItemId: string;
  maxAttempts: number;
  reason: string;
  actorType: ActorType;
  actorId?: string | null;
}): Promise<{ item: WorkItem | null; raised: boolean }> {
  const db = getDb();
  const now = queueNow();
  const result = await db.run(
    `UPDATE work_items SET max_attempts = ?, updated_at = ?
      WHERE id = ? AND max_attempts < ?
        AND state IN ('QUEUED', 'LEASED')`,
    [input.maxAttempts, now, input.workItemId, input.maxAttempts],
  );
  const item = await getWorkItem(input.workItemId);
  if (result.changes === 1 && item) {
    await recordEvent({
      projectId: item.projectId,
      entityType: 'RUN',
      entityId: item.id,
      eventType: 'WORK_ATTEMPTS_REGRANTED',
      payload: {
        // The actor travels in the payload because `project_events` records
        // one, and an operator action with no author answers nothing later.
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        workItemId: item.id,
        workType: item.workType,
        attemptCount: item.attemptCount,
        maxAttempts: item.maxAttempts,
        reason: input.reason,
      },
    });
  }
  return { item, raised: result.changes === 1 };
}

/**
 * Cancellation wins, deterministically.
 *
 * It advances the fencing generation, which is what makes it win: whatever the
 * current owner does next presents the old generation and matches nothing. A
 * completion already in flight cannot resurrect the item, and a heartbeat
 * cannot keep it alive.
 *
 * It does not claim that an effect already in flight was undone. Nothing here
 * can promise that, and Step 6 is where that conversation belongs. An automatic
 * retirement may require that no worker ever leased the item. In that mode a
 * concurrent claim wins if it changes the generation first.
 */
export async function cancelWork(
  workItemId: string,
  reason: string,
  options?: { onlyNeverLeased?: boolean },
): Promise<CancelResult> {
  const db = getDb();
  const now = queueNow();
  const updated = await db.run(
    `UPDATE work_items
        SET state = 'CANCELLED',
            cancelled_reason = ?,
            lease_generation = lease_generation + 1,
            lease_id = NULL, worker_id = NULL, lease_expires_at = NULL,
            leased_at = NULL, heartbeat_at = NULL,
            completed_at = ?, updated_at = ?
      WHERE id = ? AND state IN ('QUEUED', 'LEASED')
        ${options?.onlyNeverLeased ? `
          AND state = 'QUEUED' AND attempt_count = 0 AND lease_generation = 0
          AND NOT EXISTS (SELECT 1 FROM work_leases WHERE work_item_id = work_items.id)
        ` : ''}`,
    [bounded(reason, MAX_SUMMARY_CHARS) ?? 'cancelled', now, now, workItemId],
  );
  if (updated.changes !== 1) {
    const row = await db.get<Pick<WorkItemRow, 'state'>>('SELECT state FROM work_items WHERE id = ?', [workItemId]);
    if (!row) return { ok: false, reason: 'NOT_FOUND' };
    return { ok: false, reason: options?.onlyNeverLeased && (row.state === 'QUEUED' || row.state === 'LEASED')
      ? 'CLAIMED'
      : 'ALREADY_TERMINAL' };
  }
  await db.run(
    `UPDATE work_leases SET ended_at = ?, outcome = 'CANCELLED', detail = ?
      WHERE work_item_id = ? AND ended_at IS NULL`,
    [now, bounded(reason, MAX_DETAIL_CHARS), workItemId],
  );
  const item = await getWorkItem(workItemId);
  return item ? { ok: true, item } : { ok: false, reason: 'NOT_FOUND' };
}

/**
 * Re-prove ownership as a *write*, for use inside somebody else's transaction.
 *
 * This is the fence at the commit boundary, and it is the reason Step 6 can
 * promise that a stale worker cannot commit an effect. Checking ownership with
 * a SELECT and then writing would leave a window: the lease can expire, or the
 * item be reclaimed or cancelled, between the check and the commit.
 *
 * So it is a guarded UPDATE. Called inside the same transaction as the domain
 * mutation, it either matches — in which case this worker still owns the item
 * and the row is locked for the rest of the transaction — or it does not, and
 * the caller aborts. There is no interval in between.
 *
 * The `updated_at` touch is deliberate: an UPDATE that changes nothing is not a
 * lock, and the point of this statement is to take one.
 */
export async function proveLeaseOwnership(proof: OwnershipProof): Promise<boolean> {
  const now = queueNow();
  const result = await getDb().run(
    `UPDATE work_items SET updated_at = ? WHERE ${OWNED}`,
    [now, ...ownedParams(proof, now)],
  );
  return result.changes === 1;
}

/* ------------------------------------------------------------------------- */
/* Expiry sweeping — visibility only                                          */
/* ------------------------------------------------------------------------- */

/**
 * Close the lease rows of leases that have run out.
 *
 * Purely for visibility and metrics. Correctness does not depend on this ever
 * running: `claimWork` treats an expired lease as claimable work, so the next
 * worker to ask recovers the item whether or not a sweeper exists. That is what
 * "recovery must not depend on one process staying alive" means in practice.
 */
export async function sweepExpiredLeases(): Promise<number> {
  const now = queueNow();
  const result = await getDb().run(
    `UPDATE work_leases
        SET ended_at = ?, outcome = 'EXPIRED',
            detail = COALESCE(detail, 'The lease expired.')
      WHERE ended_at IS NULL AND expires_at <= ?`,
    [now, now],
  );
  return result.changes;
}

/**
 * Fail a lapsed lease that was the item's last attempt.
 *
 * `claimWork` recovers an expired lease by re-leasing it, and since the
 * ceiling went into `CLAIMABLE_SQL` it does so only while `attempt_count <
 * max_attempts`. That was right, and it left a state with no owner: an item
 * whose *last* lease lapsed is no longer claimable, `failWork` needs a worker
 * holding a live lease, and `sweepExpiredLeases` closes only the lease row. So
 * the item stayed `LEASED` for ever — neither re-offered nor finished — and
 * `advancePacket`'s `stillRunning` kept answering "waiting on it". Production,
 * Cash Mode 1, 2026-11-17: `wki_4d8c4039a4634ab194dc` and
 * `wki_89af110a238a4beeb88a`, both `RESEARCH_SYNTHESIZE` at 2/2 on leases that
 * lapsed at 16:56Z, still `LEASED` at 23:20Z while their goal's rounds sat OPEN
 * without a report. `concludeUnworkablePackets` reaches such an item only when
 * *every* other item on its packet is spent too.
 *
 * This is the missing transition, and it is `failWork`'s exhausted branch
 * performed by the queue instead of a worker: `FAILED` with `LEASE_EXPIRED`,
 * the lease row closed `EXPIRED`, an event on the project's history. Nothing
 * is reset or deleted (§5). Whether the target gets a replacement item is the
 * packet's own decision — `mayReplace` already counts a `LEASE_EXPIRED`
 * failure as spent, and a redo is a new item.
 *
 * The guard is in the statement that makes the change (§19): still `LEASED`,
 * still at the generation read, still expired, still at its ceiling. A worker
 * trying to finish afterwards is refused by its ownership proof, exactly as it
 * already is on any expired lease.
 */
export async function failExhaustedExpiredLeases(
  limit: number,
): Promise<{ workItemId: string; projectId: string; orchestrationId: string | null }[]> {
  const db = getDb();
  const now = queueNow();
  const rows = await db.all<WorkItemRow>(
    `SELECT * FROM work_items
      WHERE state = 'LEASED' AND lease_expires_at <= ? AND attempt_count >= max_attempts
      ORDER BY lease_expires_at, id
      LIMIT ?`,
    [now, Math.max(1, limit)],
  );
  const out: { workItemId: string; projectId: string; orchestrationId: string | null }[] = [];
  for (const row of rows) {
    const detail =
      `The lease on this item's last attempt (${row.attempt_count} of ${row.max_attempts}) ` +
      'expired with nothing recorded, so no further attempt can be made.';
    const updated = await db.run(
      `UPDATE work_items
          SET state = 'FAILED', failure_category = 'LEASE_EXPIRED',
              result_summary = COALESCE(result_summary, ?),
              lease_id = NULL, worker_id = NULL, lease_expires_at = NULL,
              completed_at = ?, updated_at = ?
        WHERE id = ? AND state = 'LEASED' AND lease_generation = ?
          AND lease_expires_at <= ? AND attempt_count >= max_attempts`,
      [bounded(detail, MAX_SUMMARY_CHARS), now, now, row.id, row.lease_generation, now],
    );
    if (updated.changes !== 1) continue;
    await db.run(
      `UPDATE work_leases SET ended_at = ?, outcome = 'EXPIRED', detail = COALESCE(detail, ?)
        WHERE work_item_id = ? AND lease_generation = ? AND ended_at IS NULL`,
      [now, bounded(detail, MAX_DETAIL_CHARS), row.id, row.lease_generation],
    );
    await recordEvent({
      projectId: row.project_id,
      entityType: 'RUN',
      entityId: row.id,
      eventType: 'WORK_LEASE_EXHAUSTED',
      payload: {
        workItemId: row.id,
        workType: row.work_type,
        orchestrationId: row.orchestration_id,
        attemptCount: row.attempt_count,
        maxAttempts: row.max_attempts,
        leaseExpiredAt: row.lease_expires_at,
      },
    });
    out.push({ workItemId: row.id, projectId: row.project_id, orchestrationId: row.orchestration_id });
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* Metrics                                                                    */
/* ------------------------------------------------------------------------- */

export interface QueueMetrics {
  queued: number;
  claimable: number;
  /** Still open, and past its own attempt ceiling, so no worker will be given it. */
  exhausted: number;
  leased: number;
  expiredLeases: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  oldestQueuedAt: string | null;
  oldestLeaseAt: string | null;
}

export async function queueMetrics(projectId: string): Promise<QueueMetrics> {
  const db = getDb();
  const now = queueNow();
  const counts = await db.all<{ state: string; n: number }>(
    'SELECT state, COUNT(*) AS n FROM work_items WHERE project_id = ? GROUP BY state',
    [projectId],
  );
  const by = (state: string): number =>
    Number(counts.find((row) => row.state === state)?.n ?? 0);

  // From the same string the claim reads, so the number and the behaviour
  // cannot disagree about what "claimable" means.
  const claimable = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM work_items
      WHERE project_id = ? AND ${CLAIMABLE_SQL}`,
    [projectId, now, now],
  );
  /*
   * And the items the ceiling now stops, counted separately.
   *
   * They used to be inside `claimable`, because nothing stopped them being
   * handed out; folding them back in would make the metric agree with the old
   * behaviour rather than with the new one, and leaving them out entirely
   * would hide the one number an operator needs to decide whether to regrant.
   * Two facts, two fields.
   */
  const exhausted = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM work_items
      WHERE project_id = ?
        AND state IN ('QUEUED', 'LEASED')
        AND attempt_count >= max_attempts`,
    [projectId],
  );
  const expired = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM work_items
      WHERE project_id = ? AND state = 'LEASED' AND lease_expires_at <= ?`,
    [projectId, now],
  );
  const oldestQueued = await db.get<{ at: string }>(
    `SELECT MIN(available_at) AS at FROM work_items WHERE project_id = ? AND state = 'QUEUED'`,
    [projectId],
  );
  const oldestLease = await db.get<{ at: string }>(
    `SELECT MIN(leased_at) AS at FROM work_items WHERE project_id = ? AND state = 'LEASED'`,
    [projectId],
  );

  return {
    queued: by('QUEUED'),
    claimable: Number(claimable?.n ?? 0),
    exhausted: Number(exhausted?.n ?? 0),
    leased: by('LEASED'),
    expiredLeases: Number(expired?.n ?? 0),
    succeeded: by('SUCCEEDED'),
    failed: by('FAILED'),
    cancelled: by('CANCELLED'),
    oldestQueuedAt: oldestQueued?.at ?? null,
    oldestLeaseAt: oldestLease?.at ?? null,
  };
}

/* ------------------------------------------------------------------------- */
/* Checkpoints                                                                */
/* ------------------------------------------------------------------------- */

/** Long enough to say where the work got to; far too short to hold a source. */
export const MAX_CHECKPOINT_CHARS = 2000;

/** How many notes one attempt may leave, so a loop cannot fill the table. */
export const MAX_CHECKPOINTS_PER_ATTEMPT = 50;

export class TooManyCheckpoints extends Error {
  constructor(limit: number) {
    super(`One attempt may write at most ${limit} checkpoints.`);
    this.name = 'TooManyCheckpoints';
  }
}

/**
 * Write a durable note against work this worker currently owns.
 *
 * The ownership proof is inside the `INSERT`, not in a `SELECT` before it. An
 * `INSERT ... SELECT` whose source row is the work item under the full `OWNED`
 * guard inserts exactly one row when the lease is current and zero rows when it
 * is not — so a worker whose lease expired mid-research cannot append to the
 * record of the attempt that replaced it. Reading first and inserting second
 * would leave the window between them, which is the window this whole queue is
 * built to not have.
 *
 * `project_id`, `attempt_number`, `lease_generation` and `worker_id` all come
 * from the item's own row rather than from the caller. A worker that could name
 * its own generation could forge the authorship of a note.
 */
export async function checkpointWork(
  proof: OwnershipProof,
  note: string,
): Promise<LeaseResult> {
  const trimmed = bounded(note, MAX_CHECKPOINT_CHARS);
  if (!trimmed) return { ok: false, rejection: 'NOT_FOUND' };

  const db = getDb();
  const now = queueNow();

  const existing = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM work_item_checkpoints
      WHERE work_item_id = ? AND lease_generation = ?`,
    [proof.workItemId, proof.leaseGeneration],
  );
  if (Number(existing?.n ?? 0) >= MAX_CHECKPOINTS_PER_ATTEMPT) {
    throw new TooManyCheckpoints(MAX_CHECKPOINTS_PER_ATTEMPT);
  }

  const written = await db.run(
    `INSERT INTO work_item_checkpoints
       (id, work_item_id, project_id, attempt_number, lease_generation, worker_id, note, created_at)
     SELECT ?, id, project_id, attempt_count, lease_generation, worker_id, ?, ?
       FROM work_items
      WHERE ${OWNED}`,
    [newId('wkc'), trimmed, now, ...ownedParams(proof, now)],
  );

  return await settle(proof, written.changes);
}

/**
 * Every note left on this item, oldest first.
 *
 * Deliberately not filtered by generation. The next claimant is supposed to
 * read what earlier attempts found — that is the entire reason the table
 * exists — and each row says which attempt wrote it, so nothing is confused
 * about whose finding is whose.
 */
/**
 * Every checkpoint on an item, in the order they were written.
 *
 * `rowid` rather than `id` as the tiebreaker, and the difference is not
 * cosmetic. Timestamps are ISO-8601 at millisecond resolution, two checkpoints
 * from one attempt are routinely written inside the same millisecond, and `id`
 * is a random identifier — so ordering by it returns an arbitrary permutation
 * of the notes whenever the clock does not separate them.
 *
 * That is exactly wrong for the one thing this table is for: the next attempt
 * reads these to find out what the last one established, and a log out of order
 * is worse than no log. `rowid` is the insertion counter, `dialect.ts` maps it
 * to `seq` on Postgres, and thirty-odd other queries in this codebase already
 * use it for this reason.
 *
 * Found by CI after passing locally many times, which is the signature of an
 * ordering that depends on how fast the machine is.
 */
export async function listCheckpoints(workItemId: string): Promise<WorkItemCheckpoint[]> {
  const rows = await getDb().all<WorkItemCheckpointRow>(
    `SELECT * FROM work_item_checkpoints WHERE work_item_id = ? ORDER BY created_at, rowid`,
    [workItemId],
  );
  return rows.map((row) => ({
    id: row.id,
    workItemId: row.work_item_id,
    projectId: row.project_id,
    attemptNumber: row.attempt_number,
    leaseGeneration: row.lease_generation,
    workerId: row.worker_id,
    note: row.note,
    createdAt: row.created_at,
  }));
}
