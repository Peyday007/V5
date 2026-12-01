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
 * Investigate one failure and record it. Familiar or unfamiliar alike: an unmatched failure is classified and routed,
 * never dropped. Returns the investigation (null only when the memory itself could not be written).
 */
export async function reportFailure(r: FailureReport, extra: { mechanismId?: string | null; projectId?: string | null } = {}): Promise<Investigation | null> {
  const started = Date.now();
  try {
    const failureCode = failureCodeOf(r);
    const prior = await priorInvestigations(r.goalId, failureCode, r.operation).catch(() => 0);
    const inv = investigate({ ...r, failureCode, priorSameInput: prior });
    const mechanismId = extra.mechanismId ?? inv.matches.find((m) => m.certified)?.mechanismId ?? null;
    // FIRST_BLOCKED_TRANSITION (M-MISLEADING-DIAGNOSIS): did the diagnosis start from what the component reported?
    // Recorded directly, never through applyChecks, so judging an investigation cannot open another one.
    const transition = checkFirstBlockedTransition(r);
    const tbase = { mechanismId: transition.mechanismId, cycle: r.cycle, entryPoint: r.entryPoint, checkId: transition.checkId, goalId: r.goalId, projectId: extra.projectId ?? null, operation: r.operation, workRef: r.workRef ?? null };
    noteCheck({ ...tbase, kind: 'CHECKED', overheadMs: 0 });
    if (transition.outcome === 'PASS') noteCheck({ ...tbase, kind: 'ALLOWED' });
    else await recordFailureEvent({ ...tbase, kind: 'DETECTED', classification: transition.classification ?? null, causeStatus: mechanism(transition.mechanismId)?.causeStatus ?? 'UNKNOWN', failureCode: transition.checkId, detail: `${transition.detail} — first blocked transition as reported: ${inv.firstBlockedTransition}`, signature: {} });
    await recordCoalesced(`INVESTIGATION|${r.goalId ?? ''}|${mechanismId ?? ''}|${failureCode}|${r.operation}`, {
      kind: 'INVESTIGATION',
      mechanismId,
      cycle: r.cycle,
      entryPoint: r.entryPoint,
      goalId: r.goalId,
      projectId: extra.projectId ?? null,
      operation: r.operation,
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
      const after = await getDb().all<{ kind: string; n: number }>(
        `SELECT kind, SUM(occurrences) AS n FROM failure_events WHERE check_id = ? AND last_at > ? AND ${r.goal_id ? 'goal_id = ?' : 'goal_id IS NULL'} AND kind IN ('ALLOWED', 'DETECTED', 'PREVENTED') GROUP BY kind`,
        r.goal_id ? [r.failure_code, r.last_at, r.goal_id] : [r.failure_code, r.last_at],
      );
      const again = after.filter((a) => a.kind !== 'ALLOWED').reduce((s, a) => s + (Number(a.n) || 0), 0);
      const passed = after.filter((a) => a.kind === 'ALLOWED').reduce((s, a) => s + (Number(a.n) || 0), 0);
      if (again > 0) {
        await recordFailureEvent({ kind: 'REOPENED', cycle: 'SHARED', entryPoint: 'RECOVERY', goalId: r.goal_id, mechanismId: r.mechanism_id, failureCode: r.failure_code, workRef: r.work_ref, detail: `the check ${r.failure_code} detected the failure again after the repair (${again} time(s))` });
        out.reopened.push(r.work_ref ?? r.id);
      } else if (passed > 0) {
        await recordFailureEvent({ kind: 'VERIFIED', cycle: 'SHARED', entryPoint: 'RECOVERY', goalId: r.goal_id, mechanismId: r.mechanism_id, failureCode: r.failure_code, workRef: r.work_ref, detail: `the check ${r.failure_code} passed ${passed} time(s) on the goal after the repair` });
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
