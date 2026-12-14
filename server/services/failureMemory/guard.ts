/**
 * The one door both cycles go through to consult and add to the shared failure memory (`domain/failureMemory.ts`).
 *
 *  - `applyChecks` is called at an operating entry point with the results of the deterministic checks that entry point
 *    ran over its own data. It counts every invocation (so a check nobody calls shows up as never invoked — an
 *    integration defect), writes each prevention and detection at once, and opens an investigation for a detection
 *    that is a defect in Brain. It never throws into the caller: a failure of the memory is logged and the cycle's
 *    work goes on, because a lesson that stopped the work it protects would be the outage it exists to prevent.
 *  - `reportFailure` is the reactive half: a failure at any entry point — familiar or never seen — is classified,
 *    matched by structure (a suggestion, never a certificate), routed, and recorded with its goal. A broken-software
 *    route on a live goal becomes engineering work on the improvement loop's next pass (`failureMemoryWeaknesses`);
 *    a research outcome stays an open question; an owner-only need is named exactly. The interrupted goal is never
 *    discarded: its next scheduled pass resumes it, and its unaffected work continues meanwhile.
 *  - `afterRepairDelivered` closes the loop: when engineering for a failure-memory blocker is delivered, the repair is
 *    recorded against its mechanism and goal, the goal's planning is continued at once, and the next run of the check
 *    that detected it verifies (or reopens) the repair.
 */
import {
  checkFirstBlockedTransition,
  investigate,
  failureCodeOf,
  mechanism,
  type CheckResult,
  type Cycle,
  type EntryPoint,
  type FailureReport,
  type Investigation,
} from '../../domain/failureMemory.ts';
import { noteCheck, priorInvestigations, recordCoalesced, recordFailureEvent } from '../../repos/failureMemory.ts';

export interface GuardContext {
  cycle: Cycle;
  entryPoint: EntryPoint;
  goalId: string | null;
  projectId?: string | null;
  operation: string;
  workRef?: string | null;
}

function warn(what: string, error: unknown): void {
  console.warn(`failure memory: ${what}: ${String((error as Error)?.message ?? error).slice(0, 300)}`);
}

/** Record the checks an entry point ran. Returns the results unchanged, so a caller can enforce a PREVENTED one. */
export async function applyChecks(ctx: GuardContext, results: readonly CheckResult[], startedAtMs: number = Date.now()): Promise<readonly CheckResult[]> {
  const perCheckMs = results.length ? Math.max(0, Date.now() - startedAtMs) / results.length : 0;
  for (const r of results) {
    try {
      const base = { mechanismId: r.mechanismId, cycle: ctx.cycle, entryPoint: ctx.entryPoint, checkId: r.checkId, goalId: ctx.goalId, projectId: ctx.projectId ?? null, operation: ctx.operation, workRef: ctx.workRef ?? null };
      noteCheck({ ...base, kind: 'CHECKED', overheadMs: perCheckMs });
      if (r.outcome === 'PASS') noteCheck({ ...base, kind: 'ALLOWED' });
      if (r.outcome === 'PREVENTED' || r.outcome === 'DETECTED') {
        await recordFailureEvent({ ...base, kind: r.outcome, classification: r.classification ?? null, causeStatus: mechanism(r.mechanismId)?.causeStatus ?? 'UNKNOWN', failureCode: r.checkId, detail: r.detail, signature: r.evidence ?? {} });
        // A detection that is a defect in Brain is investigated now; a prevention already did its job.
        if (r.outcome === 'DETECTED') {
          await reportFailure({ cycle: ctx.cycle, entryPoint: ctx.entryPoint, goalId: ctx.goalId, operation: ctx.operation, message: r.detail, failureCode: r.checkId, classification: r.classification ?? null, workRef: ctx.workRef ?? null }, { mechanismId: r.mechanismId, projectId: ctx.projectId ?? null });
        }
      }
    } catch (error) {
      warn(`recording ${r.checkId} at ${ctx.entryPoint}`, error);
    }
  }
  return results;
}

/** Run checks that must not fail the caller: a check that throws is itself a failure, investigated, and the work goes on. */
export async function guarded(ctx: GuardContext, run: () => CheckResult[] | Promise<CheckResult[]>): Promise<readonly CheckResult[]> {
  const started = Date.now();
  let results: CheckResult[];
  try {
    results = await run();
  } catch (error) {
    await reportFailure({ ...ctx, message: `a failure-memory check failed: ${String((error as Error)?.message ?? error)}`, classification: null });
    return [];
  }
  return applyChecks(ctx, results, started);
}

/**
 * How many earlier investigations saw this failure on this same input. A report that names its resource (a release
 * gate names `repository@sha`) is compared only with investigations of that resource: thirteen Postgres suite failures
 * on thirteen commits are thirteen inputs, and counting them as one input repeated routed a release gate to
 * REASSESS_STRATEGY on a failure no run had repeated (EXECUTION:release:full_gate, 2026-12-04 → 12-11). A report with
 * no resource keeps the goal-, code- and operation-wide count.
 */
async function priorSameInput(goalId: string | null, failureCode: string, operation: string, resource: string | null): Promise<number> {
  if (!resource) return priorInvestigations(goalId, failureCode, operation);
  const { getDb } = await import('../../db/database.ts');
  const row = await getDb().get<{ n: number | string | null }>(
    `SELECT SUM(occurrences) AS n FROM failure_events WHERE kind = 'INVESTIGATION' AND failure_code = ? AND operation = ? AND resource_ref = ? AND ${goalId ? 'goal_id = ?' : 'goal_id IS NULL'}`,
    goalId ? [failureCode, operation, resource, goalId] : [failureCode, operation, resource],
  );
  return Number(row?.n ?? 0) || 0;
}

/**
 * Investigate one failure and record it. Familiar or unfamiliar alike: an unmatched failure is classified and routed,
 * never dropped. Returns the investigation (null only when the memory itself could not be written).
 */
export async function reportFailure(r: FailureReport, extra: { mechanismId?: string | null; projectId?: string | null } = {}): Promise<Investigation | null> {
  const started = Date.now();
  try {
    const failureCode = failureCodeOf(r);
    const prior = await priorSameInput(r.goalId, failureCode, r.operation, r.resource ?? null).catch(() => 0);
    const inv = investigate({ ...r, failureCode, priorSameInput: prior });
    const mechanismId = extra.mechanismId ?? inv.matches.find((m) => m.certified)?.mechanismId ?? null;
    // FIRST_BLOCKED_TRANSITION (M-MISLEADING-DIAGNOSIS): did the diagnosis start from what the component reported?
    // Recorded directly, never through applyChecks, so judging an investigation cannot open another one.
    const transition = checkFirstBlockedTransition(r);
    const tbase = { mechanismId: transition.mechanismId, cycle: r.cycle, entryPoint: r.entryPoint, checkId: transition.checkId, goalId: r.goalId, projectId: extra.projectId ?? null, operation: r.operation, workRef: r.workRef ?? null };
    noteCheck({ ...tbase, kind: 'CHECKED', overheadMs: 0 });
    if (transition.outcome === 'PASS') noteCheck({ ...tbase, kind: 'ALLOWED' });
    else await recordFailureEvent({ ...tbase, kind: 'DETECTED', classification: transition.classification ?? null, causeStatus: mechanism(transition.mechanismId)?.causeStatus ?? 'UNKNOWN', failureCode: transition.checkId, detail: `${transition.detail} — first blocked transition as reported: ${inv.firstBlockedTransition}`, signature: {} });
    // The input is part of the row's identity: a failure on another resource (a release gate on another commit) is a
    // new input, so it is counted beside, never into, the row of an earlier input.
    await recordCoalesced(`INVESTIGATION|${r.goalId ?? ''}|${mechanismId ?? ''}|${failureCode}|${r.operation}${r.resource ? `|${r.resource}` : ''}`, {
      kind: 'INVESTIGATION',
      mechanismId,
      cycle: r.cycle,
      entryPoint: r.entryPoint,
      goalId: r.goalId,
      projectId: extra.projectId ?? null,
      operation: r.operation,
      resourceRef: r.resource ?? null,
      failureCode,
      classification: inv.classification,
      causeStatus: mechanismId ? (mechanism(mechanismId)?.causeStatus ?? 'UNKNOWN') : 'UNKNOWN',
      signature: { route: inv.route, familiar: inv.familiar, suggestions: inv.matches.slice(0, 3), firstBlockedTransition: inv.firstBlockedTransition, priorSameInput: prior },
      detail: `${inv.route}: ${r.message.slice(0, 600)} — ${inv.next}`,
      workRef: r.workRef ?? null,
      overheadMs: Date.now() - started,
    });
    return inv;
  } catch (error) {
    warn(`investigating ${r.operation}`, error);
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Execution findings: investigated → resumed → verified (§129, assignment §5) */
/* ------------------------------------------------------------------------- */

/**
 * Where one goal-less execution finding (a stalled tick, idle capacity, stale supervision) stands: the last time it
 * was investigated, and whether the affected work was resumed and the transition verified since then. A finding is
 * open while no VERIFIED follows its last investigation. A REPAIRED is a delivery, not an outcome (release 03: a
 * correction does not count as verified without outcome evidence): it is reported as `repairedAt` and leaves the
 * finding open — repaired, awaiting verification — until the transition is seen holding again.
 */
export async function executionFindingState(operation: string): Promise<{ open: boolean; investigatedAt: string | null; resumedAt: string | null; repairedAt: string | null; verifiedAt: string | null }> {
  const { getDb } = await import('../../db/database.ts');
  const row = await getDb().get<{ investigated: string | null; resumed: string | null; repaired: string | null; verified: string | null }>(
    `SELECT MAX(CASE WHEN kind = 'INVESTIGATION' THEN last_at END) AS investigated,
            MAX(CASE WHEN kind = 'RESUMED' THEN last_at END) AS resumed,
            MAX(CASE WHEN kind = 'REPAIRED' THEN last_at END) AS repaired,
            MAX(CASE WHEN kind = 'VERIFIED' THEN last_at END) AS verified
       FROM failure_events WHERE operation = ? AND goal_id IS NULL`,
    [operation],
  );
  const investigatedAt = row?.investigated ?? null;
  const verifiedAt = row?.verified ?? null;
  return { open: !!investigatedAt && !(verifiedAt && verifiedAt >= investigatedAt), investigatedAt, resumedAt: row?.resumed ?? null, repairedAt: row?.repaired ?? null, verifiedAt };
}

/** The affected work of an open finding was sent on again by its own continuation: recorded once per episode. */
export async function noteExecutionResumed(operation: string, detail: string): Promise<boolean> {
  try {
    const s = await executionFindingState(operation);
    if (!s.open || (s.resumedAt && s.investigatedAt && s.resumedAt >= s.investigatedAt)) return false;
    await recordFailureEvent({ kind: 'RESUMED', cycle: 'ENGINEERING', entryPoint: 'RECOVERY', operation, detail });
    return true;
  } catch (error) {
    warn(`recording ${operation} resumed`, error);
    return false;
  }
}

/**
 * The formerly broken transition holds again: VERIFIED, but only for an open finding whose work was resumed after it
 * was investigated — a finding nothing resumed stays open (and, past its bound, becomes repair work).
 */
export async function verifyExecutionFinding(operation: string, detail: string, signature: Record<string, unknown> = {}): Promise<boolean> {
  try {
    const s = await executionFindingState(operation);
    if (!s.open || !s.investigatedAt || !s.resumedAt || s.resumedAt < s.investigatedAt) return false;
    await recordFailureEvent({ kind: 'VERIFIED', cycle: 'ENGINEERING', entryPoint: 'MONITORING', operation, detail, signature });
    return true;
  } catch (error) {
    warn(`verifying ${operation}`, error);
    return false;
  }
}

/** The improvement-loop key of an execution defect: `EXECUTION:<operation>`. */
export function operationOfExecutionKey(key: string): string | null {
  const m = /^EXECUTION:([^#]+)/.exec(key);
  return m ? m[1]! : null;
}

/** How long a delivered execution repair is watched before it is verified; a recurrence inside it reopens it. */
export const EXECUTION_REPAIR_WATCH_MS = 6 * 3_600_000;

/**
 * Engineering for an execution defect was delivered: record the repair, send the affected work on through the
 * dispatcher's guarded pass, and record that. The repair is verified by `verifyExecutionRepairs` once it has held for
 * its watch window, and reopened if the finding recurs inside it.
 */
export async function afterExecutionRepairDelivered(candidate: { id: string; weaknessKey: string; deliveredRef: string | null; deliveredAt: string | null }): Promise<{ resumed: boolean; detail: string } | null> {
  const operation = operationOfExecutionKey(candidate.weaknessKey);
  if (!operation) return null;
  try {
    const { getDb } = await import('../../db/database.ts');
    const done = await getDb().get<{ id: string }>(`SELECT id FROM failure_events WHERE kind = 'REPAIRED' AND work_ref = ?`, [candidate.id]);
    if (done) return { resumed: false, detail: 'already recorded' };
    await recordFailureEvent({ kind: 'REPAIRED', cycle: 'ENGINEERING', entryPoint: 'RECOVERY', operation, failureCode: `EXECUTION:${operation}`, workRef: candidate.id, evidenceRef: candidate.deliveredRef, detail: `engineering delivered ${candidate.deliveredRef ?? '(no ref)'} at ${candidate.deliveredAt ?? 'unknown'} for ${candidate.weaknessKey}` });
    const { dispatchTickIfIdle } = await import('../dispatch/loop.ts');
    const ran = await dispatchTickIfIdle({});
    const detail = ran ? 'a dispatch pass ran after the repair' : 'the dispatch loop was already running a pass';
    await recordFailureEvent({ kind: 'RESUMED', cycle: 'ENGINEERING', entryPoint: 'RECOVERY', operation, failureCode: `EXECUTION:${operation}`, workRef: candidate.id, detail });
    return { resumed: true, detail };
  } catch (error) {
    warn(`resuming ${operation} after ${candidate.id}`, error);
    return null;
  }
}

/**
 * A delivered execution repair is VERIFIED once its watch window passed with no recurrence AND the operation's own
 * monitor saw the transition hold after the repair; REOPENED if the finding recurred. Neither: it stays unverified.
 */
export async function verifyExecutionRepairs(nowMs = Date.now()): Promise<{ verified: string[]; reopened: string[] }> {
  const out = { verified: [] as string[], reopened: [] as string[] };
  try {
    const { getDb } = await import('../../db/database.ts');
    const repairs = await getDb().all<{ operation: string | null; work_ref: string | null; last_at: string }>(
      `SELECT r.operation, r.work_ref, r.last_at FROM failure_events r
        WHERE r.kind = 'REPAIRED' AND r.failure_code LIKE 'EXECUTION:%'
          AND NOT EXISTS (SELECT 1 FROM failure_events v WHERE v.kind IN ('VERIFIED', 'REOPENED') AND v.work_ref = r.work_ref)`,
    );
    for (const r of repairs) {
      if (!r.operation || !r.work_ref) continue;
      const again = await getDb().get<{ n: number | string | null }>(
        `SELECT SUM(occurrences) AS n FROM failure_events WHERE kind = 'INVESTIGATION' AND operation = ? AND goal_id IS NULL AND last_at > ?`,
        [r.operation, r.last_at],
      );
      const recurred = Number(again?.n ?? 0) || 0;
      // Silence is not verification: the operation's own monitor must have seen the transition hold after the repair
      // (`verifyExecutionFinding` — a tick that settled, idle capacity cleared after its work resumed, supervision read
      // within bounds), which it records as a VERIFIED with no work ref. A window in which the operation never ran
      // proves nothing, and the repair stays unverified.
      const held = await getDb().get<{ at: string | null }>(
        `SELECT MAX(last_at) AS at FROM failure_events WHERE kind = 'VERIFIED' AND operation = ? AND goal_id IS NULL AND work_ref IS NULL AND last_at > ?`,
        [r.operation, r.last_at],
      );
      const base = { cycle: 'ENGINEERING' as const, entryPoint: 'RECOVERY', operation: r.operation, failureCode: `EXECUTION:${r.operation}`, workRef: r.work_ref };
      if (recurred > 0) {
        await recordFailureEvent({ ...base, kind: 'REOPENED', detail: `${r.operation} was investigated again ${recurred} time(s) after the repair` });
        out.reopened.push(r.work_ref);
      } else if (nowMs - Date.parse(r.last_at) >= EXECUTION_REPAIR_WATCH_MS && held?.at) {
        await recordFailureEvent({ ...base, kind: 'VERIFIED', detail: `${r.operation} was seen holding at ${held.at} after the repair and did not recur in the ${EXECUTION_REPAIR_WATCH_MS / 3_600_000} h after it` });
        out.verified.push(r.work_ref);
      }
    }
  } catch (error) {
    warn('verifying execution repairs', error);
  }
  return out;
}

/** The key the improvement loop's failure-memory weaknesses carry: `FAILURE:<goal>:<mechanism>:<code>`. */
export function goalOfFailureKey(key: string): string | null {
  const m = /^FAILURE:([^:]+):/.exec(key);
  return m ? m[1]! : null;
}

/**
 * Engineering for a failure-memory blocker was delivered: record the repair against its goal and mechanism, continue
 * the goal's planning now (the original goal resumes — its earlier work kept), and record the resumption. Idempotent
 * per candidate. The repair is VERIFIED only when the check that detected it passes again (`verifyRepairs`).
 */
export async function afterRepairDelivered(candidate: { id: string; weaknessKey: string; deliveredRef: string | null; deliveredAt: string | null }): Promise<{ resumed: boolean; detail: string } | null> {
  const goalId = goalOfFailureKey(candidate.weaknessKey);
  if (!goalId) return null;
  const [, , mechanismId, ...code] = candidate.weaknessKey.replace(/#\d+$/, '').split(':');
  const failureCode = code.join(':') || null;
  try {
    const { getDb } = await import('../../db/database.ts');
    const done = await getDb().get<{ id: string }>(`SELECT id FROM failure_events WHERE kind = 'REPAIRED' AND work_ref = ?`, [candidate.id]);
    if (done) return { resumed: false, detail: 'already recorded' };
    await recordFailureEvent({ kind: 'REPAIRED', cycle: 'SHARED', entryPoint: 'RECOVERY', goalId, mechanismId: mechanismId === 'UNFAMILIAR' ? null : mechanismId ?? null, failureCode, workRef: candidate.id, evidenceRef: candidate.deliveredRef, detail: `engineering delivered ${candidate.deliveredRef ?? '(no ref)'} at ${candidate.deliveredAt ?? 'unknown'} for ${candidate.weaknessKey}` });
    const planned = await getDb().get<{ id: string }>(`SELECT id FROM workstream_events WHERE workstream_id = ? AND kind = 'PLANNING_CONTRACT' LIMIT 1`, [goalId]);
    let detail = 'no planning contract: the goal\'s own tick resumes it';
    if (planned) {
      const { continuePlanning } = await import('../planning/sessionPlanning.ts');
      const c = await continuePlanning(goalId);
      detail = `planning continued after the repair: ${c.continuation.status} — ${c.continuation.reason.slice(0, 200)}`;
    }
    await recordFailureEvent({ kind: 'RESUMED', cycle: 'SHARED', entryPoint: 'RECOVERY', goalId, mechanismId: mechanismId === 'UNFAMILIAR' ? null : mechanismId ?? null, failureCode, workRef: candidate.id, detail });
    return { resumed: true, detail };
  } catch (error) {
    warn(`resuming ${goalId} after ${candidate.id}`, error);
    return null;
  }
}

/**
 * A repair is verified when the check that detected the failure passes on that goal after the repair; it is REOPENED
 * when the check detects it again. Read from the rows; written once per repair.
 */
export async function verifyRepairs(): Promise<{ verified: string[]; reopened: string[] }> {
  const out = { verified: [] as string[], reopened: [] as string[] };
  try {
    const { getDb } = await import('../../db/database.ts');
    await (await import('../../repos/failureMemory.ts')).flushChecks();
    const repairs = await getDb().all<{ id: string; goal_id: string | null; mechanism_id: string | null; failure_code: string | null; work_ref: string | null; last_at: string }>(
      `SELECT r.id, r.goal_id, r.mechanism_id, r.failure_code, r.work_ref, r.last_at FROM failure_events r
        WHERE r.kind = 'REPAIRED' AND NOT EXISTS (SELECT 1 FROM failure_events v WHERE v.kind IN ('VERIFIED', 'REOPENED') AND v.work_ref = r.work_ref)`,
    );
    for (const r of repairs) {
      if (!r.failure_code) continue;
      // The checks that judge the repair: the one whose id is the failure code (a check's own DETECTED), and the checks
      // the repair's mechanism declares. A failure reported reactively carries a signature code (ACCEPTED_NOT_CONSUMED)
      // while its mechanism's check at the consumer records under its own id (ACCEPTED_EVIDENCE_CONSUMED); reading only
      // `check_id = failure_code` never consulted that check, so such a repair could be neither verified nor reopened
      // whatever the consumer saw (tests/failureMemoryRepairReachesConsumer.test.ts).
      const checkIds = [...new Set([r.failure_code, ...((r.mechanism_id ? mechanism(r.mechanism_id)?.checks : undefined) ?? []).map((c) => c.id)])];
      const after = await getDb().all<{ check_id: string; kind: string; n: number }>(
        `SELECT check_id, kind, SUM(occurrences) AS n FROM failure_events WHERE check_id IN (${checkIds.map(() => '?').join(', ')}) AND ${r.mechanism_id ? '(check_id = ? OR mechanism_id = ?)' : 'check_id = ?'} AND last_at > ? AND ${r.goal_id ? 'goal_id = ?' : 'goal_id IS NULL'} AND kind IN ('ALLOWED', 'DETECTED', 'PREVENTED') GROUP BY check_id, kind`,
        [...checkIds, r.failure_code, ...(r.mechanism_id ? [r.mechanism_id] : []), r.last_at, ...(r.goal_id ? [r.goal_id] : [])],
      );
      // A failure also recurs through the reactive door (`reportFailure`: an INVESTIGATION with this failure code and no
      // check id) — the way a FREE_LANE_FAILURE, PACKET_STALL or CAPABILITY_BROKEN comes back. Reading only the check
      // rows left such a repair open forever, or VERIFIED it on a check that passed elsewhere while the failure recurred.
      // Benchmark case asg-failure-memory-UHJldmVudC (tests/failureMemoryRecurrencePrevention.test.ts) holds this in both cycles.
      // Investigations are coalesced per key and hour, so a row that began before the repair carries occurrences from
      // before it: such a row proves one recurrence after the repair, not its whole count (a lower bound, said so).
      const reactive = await getDb().get<{ n: number | string | null; straddling: number | string | null }>(
        `SELECT SUM(CASE WHEN first_at > ? THEN occurrences ELSE 1 END) AS n, SUM(CASE WHEN first_at > ? THEN 0 ELSE 1 END) AS straddling
           FROM failure_events WHERE kind = 'INVESTIGATION' AND failure_code = ? AND last_at > ? AND ${r.goal_id ? 'goal_id = ?' : 'goal_id IS NULL'}`,
        r.goal_id ? [r.last_at, r.last_at, r.failure_code, r.last_at, r.goal_id] : [r.last_at, r.last_at, r.failure_code, r.last_at],
      );
      // A check's DETECTED is investigated by `applyChecks` through `reportFailure` (one INVESTIGATION occurrence each,
      // under the check's id as its failure code): when that id is this failure code, that occurrence is the same
      // recurrence, already counted by the check, so only the excess came by the other door. A mechanism check under
      // another id is investigated under that id, never under this code, so it is not subtracted.
      const detected = after.filter((a) => a.kind === 'DETECTED' && a.check_id === r.failure_code).reduce((s, a) => s + (Number(a.n) || 0), 0);
      const recurredBy = after.filter((a) => a.kind !== 'ALLOWED');
      const byCheck = recurredBy.reduce((s, a) => s + (Number(a.n) || 0), 0);
      const checkNames = (rows: typeof after) => [...new Set(rows.map((a) => a.check_id))].join(', ');
      const byReport = Math.max(0, (Number(reactive?.n ?? 0) || 0) - detected);
      const atLeast = (Number(reactive?.straddling ?? 0) || 0) > 0 && byReport > 0;
      const again = byCheck + byReport;
      const passed = after.filter((a) => a.kind === 'ALLOWED').reduce((s, a) => s + (Number(a.n) || 0), 0);
      if (again > 0) {
        const doors = [
          byCheck > 0 ? `the check ${checkNames(recurredBy)} detected it ${byCheck} time(s)` : null,
          byReport > 0 ? `it was reported again through reportFailure ${atLeast ? 'at least ' : ''}${byReport} time(s)` : null,
        ].filter(Boolean).join('; ');
        await recordFailureEvent({ kind: 'REOPENED', cycle: 'SHARED', entryPoint: 'RECOVERY', goalId: r.goal_id, mechanismId: r.mechanism_id, failureCode: r.failure_code, workRef: r.work_ref, detail: `${r.failure_code} recurred after the repair: ${doors}` });
        out.reopened.push(r.work_ref ?? r.id);
      } else if (passed > 0) {
        await recordFailureEvent({ kind: 'VERIFIED', cycle: 'SHARED', entryPoint: 'RECOVERY', goalId: r.goal_id, mechanismId: r.mechanism_id, failureCode: r.failure_code, workRef: r.work_ref, detail: `the check ${checkNames(after.filter((a) => a.kind === 'ALLOWED'))} passed ${passed} time(s) on the goal after the repair` });
        out.verified.push(r.work_ref ?? r.id);
      }
    }
  } catch (error) {
    warn('verifying repairs', error);
  }
  return out;
}

/**
 * The engineering preflight's consultation (entry point 1): the lessons for the change's paths are counted as
 * consulted, the authority check is recorded, and the run-time history of those mechanisms — recurrences, open
 * investigations, repairs — is returned beside the catalog entries, so a worker sees what happened since the lesson
 * was written. Bounded to the mechanisms the paths name: nothing else is loaded.
 */
export async function consultAtPreflight(input: { known: readonly { mechanismId: string }[]; humanAuthorityRequired: boolean; taskRef?: string | null }): Promise<{ consulted: string[]; history: { mechanismId: string | null; kind: string; failureCode: string | null; goalId: string | null; occurrences: number; lastAt: string; detail: string | null }[] }> {
  const results: CheckResult[] = [
    { checkId: 'AUTHORITY_AT_PREFLIGHT', mechanismId: 'M-DESTINATION-AUTHORITY', outcome: input.humanAuthorityRequired ? 'PREVENTED' : 'PASS', detail: input.humanAuthorityRequired ? 'the task asks for authority a person holds (secret, credential, repository, spend or protected merge): it is not assumed' : 'no new authority asked for' },
    ...input.known.map((k): CheckResult => ({ checkId: 'LESSON_SHOWN', mechanismId: k.mechanismId, outcome: 'PASS', detail: `lesson ${k.mechanismId} shown at preflight` })),
  ];
  await applyChecks({ cycle: 'ENGINEERING', entryPoint: 'PREFLIGHT', goalId: null, operation: 'engineering_preflight', workRef: input.taskRef ?? null }, results);
  const ids = input.known.map((k) => k.mechanismId);
  if (ids.length === 0) return { consulted: [], history: [] };
  try {
    const { listFailureEvents } = await import('../../repos/failureMemory.ts');
    const rows = await listFailureEvents({ mechanismIds: ids, kinds: ['INVESTIGATION', 'DETECTED', 'PREVENTED', 'REPAIRED', 'VERIFIED', 'REOPENED', 'INVALIDATED'], limit: 30 });
    return { consulted: ids, history: rows.map((r) => ({ mechanismId: r.mechanismId, kind: r.kind, failureCode: r.failureCode, goalId: r.goalId, occurrences: r.occurrences, lastAt: r.lastAt, detail: r.detail })) };
  } catch (error) {
    warn('reading preflight history', error);
    return { consulted: ids, history: [] };
  }
}
