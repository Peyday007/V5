/**
 * The shared failure memory's run-time rows (`failure_events`, migration 166 / pg 157; `domain/failureMemory.ts`).
 *
 * Append-only. Two write shapes:
 *
 *  - **one row per event** — a prevention, detection, repair, resumption, reopening or false positive is written at
 *    once, with its goal, so it is evidence the moment it happens;
 *  - **coalesced rows** — a check's invocations and a recurring investigation are counted into one row per key and
 *    hour (`occurrences`, `overhead_ms`), the same coalescing `infra_incidents` uses, so a check that runs on every
 *    planning pass is measurable without a row per pass. Check invocations are held in memory and flushed at most
 *    once a minute and before every read; a crash can lose under a minute of counts, never a prevention.
 */
import crypto from 'node:crypto';
import { getDb } from '../db/database.ts';
import { newId, nowIso } from './util.ts';
import type { FailureEventRow } from '../domain/types.ts';
import type { EventKind, ExecutionInvestigation, FailureEventView, OpenInvestigation, FailureClass, Cycle } from '../domain/failureMemory.ts';
import { AGED_ACKNOWLEDGEMENT_OPERATION, AGED_ACKNOWLEDGEMENT_PREFIX, EXECUTION_OPERATIONS } from '../domain/failureMemory.ts';

export interface FailureEventInput {
  mechanismId?: string | null;
  observationRef?: string | null;
  kind: EventKind;
  cycle: Cycle | 'SHARED';
  entryPoint: string;
  checkId?: string | null;
  goalId?: string | null;
  projectId?: string | null;
  operation?: string | null;
  resourceRef?: string | null;
  failureCode?: string | null;
  classification?: FailureClass | null;
  causeStatus?: 'CONFIRMED' | 'SUSPECTED' | 'UNKNOWN';
  signature?: Record<string, unknown>;
  evidenceRef?: string | null;
  detail?: string | null;
  workRef?: string | null;
  overheadMs?: number;
}

const hourOf = (iso: string) => iso.slice(0, 13);
const keyId = (key: string) => `fev_${crypto.createHash('sha256').update(key).digest('hex').slice(0, 24)}`;

async function insert(id: string, e: FailureEventInput, occurrences: number, at: string, coalesce: boolean): Promise<void> {
  await getDb().run(
    `INSERT INTO failure_events
       (id, mechanism_id, observation_ref, kind, cycle, entry_point, check_id, goal_id, project_id, operation, resource_ref,
        failure_code, classification, cause_status, signature, evidence_ref, detail, work_ref, occurrences, overhead_ms,
        first_at, last_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ${coalesce ? `ON CONFLICT (id) DO UPDATE SET
       occurrences = failure_events.occurrences + excluded.occurrences,
       overhead_ms = failure_events.overhead_ms + excluded.overhead_ms,
       last_at = CASE WHEN excluded.last_at > failure_events.last_at THEN excluded.last_at ELSE failure_events.last_at END,
       detail = excluded.detail` : ''}`,
    [
      id, e.mechanismId ?? null, e.observationRef ?? null, e.kind, e.cycle, e.entryPoint, e.checkId ?? null, e.goalId ?? null,
      e.projectId ?? null, e.operation ?? null, e.resourceRef ?? null, e.failureCode ?? null, e.classification ?? null,
      e.causeStatus ?? 'UNKNOWN', JSON.stringify(e.signature ?? {}), e.evidenceRef ?? null, (e.detail ?? '').slice(0, 2000) || null,
      e.workRef ?? null, occurrences, Math.max(0, Math.round(e.overheadMs ?? 0)), at, at, at,
    ],
  );
}

/** One event, written now. */
export async function recordFailureEvent(e: FailureEventInput): Promise<string> {
  const id = newId('fev');
  await insert(id, e, 1, nowIso(), false);
  return id;
}

/** Whether an event of this kind already names this work for this operation: a per-run record that makes a report safe to repeat. */
export async function hasFailureEventFor(kind: FailureEventInput['kind'], operation: string, workRef: string): Promise<boolean> {
  const row = await getDb().get<{ id: string }>(`SELECT id FROM failure_events WHERE kind = ? AND operation = ? AND work_ref = ?`, [kind, operation, workRef]);
  return !!row;
}

/** One event counted into its key's row for this hour (a recurring investigation, a resumption per goal and hour). */
export async function recordCoalesced(key: string, e: FailureEventInput, at = nowIso()): Promise<string> {
  const id = keyId(`${key}|${hourOf(at)}`);
  await insert(id, e, 1, at, true);
  return id;
}

// ------------------------------------------------------------------ check invocations, held and flushed

interface Held { e: FailureEventInput; n: number; ms: number; at: string }
const held = new Map<string, Held>();
let lastFlush = 0;
const FLUSH_EVERY_MS = 60_000;

/** Count one invocation of a check (kind CHECKED or ALLOWED). Never throws. */
export function noteCheck(e: FailureEventInput, now = nowIso()): void {
  const key = [e.kind, e.mechanismId, e.checkId, e.entryPoint, e.cycle, e.goalId ?? '', hourOf(now)].join('|');
  const h = held.get(key);
  if (h) { h.n += 1; h.ms += e.overheadMs ?? 0; h.at = now; }
  else held.set(key, { e, n: 1, ms: e.overheadMs ?? 0, at: now });
  if (Date.now() - lastFlush >= FLUSH_EVERY_MS) void flushChecks().catch(() => undefined);
}

let flushing: Promise<number> | null = null;

/** Write the held counts. Rows that fail to write are kept for the next flush. A flush in flight is waited for first. */
export async function flushChecks(): Promise<number> {
  while (flushing) await flushing.catch(() => 0);
  flushing = flushOnce();
  try {
    return await flushing;
  } finally {
    flushing = null;
  }
}

async function flushOnce(): Promise<number> {
  lastFlush = Date.now();
  const batch = [...held.entries()];
  held.clear();
  let written = 0;
  for (const [key, h] of batch) {
    try {
      await insert(keyId(key), { ...h.e, overheadMs: h.ms }, h.n, h.at, true);
      written += 1;
    } catch {
      const again = held.get(key);
      if (again) { again.n += h.n; again.ms += h.ms; } else held.set(key, h);
    }
  }
  return written;
}

export function heldCheckCount(): number {
  return [...held.values()].reduce((s, h) => s + h.n, 0);
}

// ------------------------------------------------------------------ reads

function view(r: FailureEventRow): FailureEventView {
  return {
    mechanismId: r.mechanism_id, kind: r.kind as EventKind, cycle: r.cycle, entryPoint: r.entry_point, checkId: r.check_id,
    goalId: r.goal_id, classification: r.classification, failureCode: r.failure_code, detail: r.detail,
    occurrences: Number(r.occurrences) || 0, overheadMs: Number(r.overhead_ms) || 0, lastAt: r.last_at,
  };
}

export async function listFailureEvents(filter: { sinceIso?: string; goalId?: string | null; kinds?: readonly EventKind[]; mechanismIds?: readonly string[]; limit?: number } = {}): Promise<FailureEventView[]> {
  await flushChecks().catch(() => undefined);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.sinceIso) { where.push('last_at >= ?'); params.push(filter.sinceIso); }
  if (filter.goalId) { where.push('(goal_id = ? OR goal_id IS NULL)'); params.push(filter.goalId); }
  if (filter.kinds?.length) { where.push(`kind IN (${filter.kinds.map(() => '?').join(', ')})`); params.push(...filter.kinds); }
  if (filter.mechanismIds?.length) { where.push(`mechanism_id IN (${filter.mechanismIds.map(() => '?').join(', ')})`); params.push(...filter.mechanismIds); }
  params.push(filter.limit ?? 2000);
  const rows = await getDb().all<FailureEventRow>(
    `SELECT * FROM failure_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY last_at DESC, id LIMIT ?`,
    params,
  );
  return rows.map(view);
}

/** How many investigations of this signature on this goal were already recorded: what an unchanged retry would repeat. */
export async function priorInvestigations(goalId: string | null, failureCode: string, operation: string): Promise<number> {
  const row = await getDb().get<{ n: number | null }>(
    `SELECT SUM(occurrences) AS n FROM failure_events WHERE kind = 'INVESTIGATION' AND failure_code = ? AND operation = ? AND ${goalId ? 'goal_id = ?' : 'goal_id IS NULL'}`,
    goalId ? [failureCode, operation, goalId] : [failureCode, operation],
  );
  return Number(row?.n ?? 0) || 0;
}

/**
 * Goal-less execution investigations (cycle ENGINEERING: a stalled tick, idle capacity, stale supervision), per
 * operation since `sinceIso`, with when each was last closed and how many episodes were closed in the window. What the
 * improvement loop's execution-defect detector reads (`executionDefectWeaknesses`).
 */
export async function executionInvestigations(sinceIso: string, operations: readonly string[] = EXECUTION_OPERATIONS): Promise<ExecutionInvestigation[]> {
  if (operations.length === 0) return [];
  const marks = operations.map(() => '?').join(', ');
  // The coordinator's execution-owned findings (`coordinator:<code>`) are execution defects whatever cycle their pass
  // recorded them under: until the coordinator recorded them under ENGINEERING it filed them as PLANNING, and requiring
  // ENGINEERING here left every reopened recurrence of them with no consumer.
  const rows = await getDb().all<{ operation: string; detail: string | null; n: number | string; first_at: string; last_at: string }>(
    `SELECT operation, MAX(detail) AS detail, SUM(occurrences) AS n, MIN(first_at) AS first_at, MAX(last_at) AS last_at
       FROM failure_events
      WHERE kind = 'INVESTIGATION' AND (cycle = 'ENGINEERING' OR operation LIKE 'coordinator:%') AND goal_id IS NULL AND operation IN (${marks}) AND last_at >= ?
      GROUP BY operation`,
    [...operations, sinceIso],
  );
  // A goal-less finding acknowledged past its bound (`escalateAged`) has no goal-keyed consumer: read here, one row
  // per finding code, so the improvement loop's execution-defect route turns it into corrective work.
  if (operations === EXECUTION_OPERATIONS) {
    const aged = await getDb().all<{ failure_code: string; detail: string | null; n: number | string; first_at: string; last_at: string }>(
      `SELECT failure_code, MAX(detail) AS detail, SUM(occurrences) AS n, MIN(first_at) AS first_at, MAX(last_at) AS last_at
         FROM failure_events
        WHERE kind = 'INVESTIGATION' AND operation = ? AND goal_id IS NULL AND failure_code IS NOT NULL AND last_at >= ?
        GROUP BY failure_code`,
      [AGED_ACKNOWLEDGEMENT_OPERATION, sinceIso],
    );
    for (const a of aged) rows.push({ operation: `${AGED_ACKNOWLEDGEMENT_PREFIX}${a.failure_code}`, detail: a.detail, n: a.n, first_at: a.first_at, last_at: a.last_at });
  }
  if (rows.length === 0) return [];
  const closes = await getDb().all<{ operation: string; kind: string; n: number | string; last_at: string }>(
    `SELECT operation, kind, COUNT(*) AS n, MAX(last_at) AS last_at FROM failure_events
      WHERE kind IN ('RESUMED', 'VERIFIED', 'REPAIRED', 'REOPENED') AND goal_id IS NULL AND operation IN (${marks}) AND last_at >= ?
      GROUP BY operation, kind`,
    [...operations, sinceIso],
  );
  return rows.map((r) => {
    const of = (kind: string) => closes.find((c) => c.operation === r.operation && c.kind === kind);
    const closedAt = [of('VERIFIED')?.last_at, of('REPAIRED')?.last_at].filter((x): x is string => !!x).sort().pop() ?? null;
    return {
      operation: r.operation,
      detail: r.detail ?? '',
      occurrences: Number(r.n) || 0,
      firstAt: r.first_at,
      lastAt: r.last_at,
      resumedAt: of('RESUMED')?.last_at ?? null,
      closedAt,
      verifiedAt: of('VERIFIED')?.last_at ?? null,
      episodesClosed: Number(of('VERIFIED')?.n ?? 0) || 0,
      reopenedAt: of('REOPENED')?.last_at ?? null,
      reopenedCount: Number(of('REOPENED')?.n ?? 0) || 0,
    };
  });
}

/**
 * Investigations still open: grouped by goal, mechanism and failure code, with whether the goal is live and whether a
 * repair has been recorded since the last occurrence. What the improvement loop's failure-memory detector reads.
 */
export async function openInvestigations(sinceIso: string): Promise<OpenInvestigation[]> {
  const rows = await getDb().all<{ goal_id: string; mechanism_id: string | null; failure_code: string; classification: string; cycle: string; detail: string | null; n: number; first_at: string; last_at: string }>(
    `SELECT goal_id, mechanism_id, failure_code, classification, cycle, MAX(detail) AS detail, SUM(occurrences) AS n, MIN(first_at) AS first_at, MAX(last_at) AS last_at
       FROM failure_events
      WHERE kind = 'INVESTIGATION' AND goal_id IS NOT NULL AND failure_code IS NOT NULL AND classification IS NOT NULL AND last_at >= ?
      GROUP BY goal_id, mechanism_id, failure_code, classification, cycle`,
    [sinceIso],
  );
  if (rows.length === 0) return [];
  const repairs = await getDb().all<{ goal_id: string | null; mechanism_id: string | null; failure_code: string | null; last_at: string }>(
    `SELECT goal_id, mechanism_id, failure_code, last_at FROM failure_events WHERE kind IN ('REPAIRED', 'VERIFIED') AND last_at >= ?`,
    [sinceIso],
  );
  const goals = await getDb().all<{ id: string; archived_at: string | null; cancelled_at: string | null }>(
    `SELECT id, archived_at, cancelled_at FROM workstreams WHERE id IN (${[...new Set(rows.map((r) => r.goal_id))].map(() => '?').join(', ')})`,
    [...new Set(rows.map((r) => r.goal_id))],
  );
  const live = new Set(goals.filter((g) => !g.archived_at && !g.cancelled_at).map((g) => g.id));
  return rows.map((r) => ({
    key: `${r.goal_id}|${r.mechanism_id ?? ''}|${r.failure_code}`,
    goalId: r.goal_id,
    goalLive: live.has(r.goal_id),
    classification: r.classification as FailureClass,
    failureCode: r.failure_code,
    mechanismId: r.mechanism_id,
    cycle: (r.cycle === 'RESEARCH' ? 'RESEARCH' : r.cycle === 'ENGINEERING' ? 'ENGINEERING' : 'PLANNING') as Cycle,
    detail: r.detail ?? '',
    occurrences: Number(r.n) || 0,
    firstAt: r.first_at,
    lastAt: r.last_at,
    repaired: repairs.some((p) => p.goal_id === r.goal_id && p.failure_code === r.failure_code && (p.mechanism_id ?? '') === (r.mechanism_id ?? '') && p.last_at >= r.last_at),
  }));
}
