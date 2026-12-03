/**
 * The failure memory at each operating entry point of the two cycles: what each entry point reads from its own rows,
 * which deterministic checks it runs, and the one guard every result is recorded through (`guard.ts`). The callers are
 * the cycles' own code paths — nothing here is scheduled separately:
 *
 *   entry point   planning cycle (sessionPlanning.ts)           research cycle (researchOperation.ts, cash/answers.ts)
 *   ASSIGNMENT    continuePlanning → CONTRACT_TERMS_SOURCED      runResearchFunnel → CONTRACT_TERMS_SOURCED
 *   ACCEPTANCE    verifyResearch / answerResearch →              applyResearchAnswers → PRICE_IS_A_PURCHASE (refuses)
 *                 ACCEPTED_EVIDENCE_CONSUMED                     (the same pass both cycles' research lands through),
 *                                                                and → ACCEPTED_EVIDENCE_CONSUMED (consumedOnResearchPath)
 *                 gateFragment → SCOPE_MATCH_AT_GATE             gateFragment → SCOPE_MATCH_AT_GATE (the one gate)
 *   MONITORING    continuePlanning → BINLESS_PLANNING_WORK,      runResearchFunnel → OUTCOME_PROGRESS
 *                 DEPENDENCY_STILL_LIVE, OUTCOME_PROGRESS,       runResearchFunnel → PRESSURE_DEFERRAL
 *                 PRESSURE_DEFERRAL
 *                 planningReport → EXHAUSTED_NOT_SATISFIED
 *   COMPLETION    finalizePlan → ORIGINAL_OUTCOME_BOUND,         researchReport → STRUCTURAL_ZERO
 *                 ACCEPTED_EVIDENCE_CONSUMED
 *   RECOVERY      the goal tick's continuation failure,          the funnel tick's per-goal failure
 *                 → reportFailure                                → reportFailure
 *
 * Every function here returns normally whatever happens: the memory is recorded beside the work, never in its way —
 * except PRICE_IS_A_PURCHASE, whose refusal the caller enforces.
 */
import {
  checkAcceptedConsumed,
  checkBinlessWork,
  checkDependenciesLive,
  checkExhaustedNotSatisfied,
  checkOutcomeProgress,
  checkPlanReadsEvidence,
  checkPressureDeferral,
  checkPriceIsPurchase,
  checkScopeAtGate,
  checkStructuralZero,
  checkTermsSourced,
  type CheckResult,
  type Cycle,
} from '../../domain/failureMemory.ts';
import { applyChecks, guarded } from './guard.ts';

/**
 * How often one goal's checks re-read what they read, per process. The terms check reads the stored goal (its ledger,
 * exclusions and confidence bar); the monitoring checks read the goal's queue and continuation history. Both run inside
 * calls that recur many times a minute while research is verified (`verifyResearch` continues planning after every
 * verdict), and re-reading unchanged rows each time cost the cycle time it exists to protect: under CPU load the
 * positive rehearsal's research rounds ran out (CI 46571216532, 46576689501). A changed contract is re-checked at once.
 */
export const TERMS_RECHECK_MS = 60 * 60_000;
export const MONITOR_RECHECK_MS = 5 * 60_000;
const termsCheckedAt = new Map<string, number>();
const monitoredAt = new Map<string, number>();

/** Forget the per-process throttles (tests, and a restart is the same as a fresh map). */
export function resetFailureMemoryThrottles(): void {
  termsCheckedAt.clear();
  monitoredAt.clear();
  reportedHandoffs.clear();
}

/** ASSIGNMENT: every term binding the goal's work is the stored goal's or explained (R22). Both cycles. */
export async function termsSourcedAtAssignment(cycle: Cycle, goalId: string, projectId: string | null, operation: string, now = Date.now()): Promise<void> {
  const svc = await import('../planning/sessionPlanning.ts');
  const contract = await svc.currentContract(goalId).catch(() => null);
  const key = `${cycle}|${goalId}|${contract?.digest ?? 'none'}`;
  if (now - (termsCheckedAt.get(key) ?? -Infinity) < TERMS_RECHECK_MS) return;
  termsCheckedAt.set(key, now);
  await guarded({ cycle, entryPoint: 'ASSIGNMENT', goalId, projectId, operation }, async () => {
    const { contractMismatches } = await import('../../domain/sessionPlanning.ts');
    if (!contract) return [checkTermsSourced({ goalId, mismatches: [], contract: false })];
    const stored = await svc.storedTerms(goalId);
    return [checkTermsSourced({ goalId, mismatches: contractMismatches(contract.terms, stored, contract.explanations), contract: true })];
  });
}

/** ACCEPTANCE: accepted research reaches the card, or the reason it does not is stated (R07 shape). Both cycles. */
export async function consumedAtAcceptance(cycle: Cycle, input: { goalId: string; projectId: string | null; needId: string; acceptedClaims: number; applied: boolean; unanswered: { state: string; detail: string } | null; submittedUnanswered?: boolean; workRef?: string | null }, entryPoint: 'ACCEPTANCE' | 'COMPLETION' = 'ACCEPTANCE'): Promise<CheckResult | null> {
  const results = await guarded({ cycle, entryPoint, goalId: input.goalId, projectId: input.projectId, operation: entryPoint === 'ACCEPTANCE' ? 'verify_research' : 'finalize_plan', workRef: input.workRef ?? input.needId }, () => [checkAcceptedConsumed(input)]);
  return results[0] ?? null;
}

/** One accepted-evidence handoff the research path's application pass judged (release 04, F-12). */
export interface ResearchHandoff {
  /** The need (or pathway ask) the evidence was gathered for: the work reference a detection names. */
  ref: string;
  opportunityId: string | null;
  /** The opening's field the evidence is owed to; null when it is owed to none (retained for reuse). */
  field: string | null;
  claimIds: readonly string[];
  applied: boolean;
  /** The reason recorded for not applying it, when one was. */
  unanswered: { state: string; detail: string } | null;
}

/** Broken handoffs already written, per process; the rows themselves are the durable record (see below). */
const reportedHandoffs = new Set<string>();

/**
 * ACCEPTANCE (research cycle): after `applyResearchAnswers`, each accepted claim set owed to an opening's field either
 * reached the card or has its reason recorded; otherwise the handoff is broken and DETECTED. Evidence owed to no field
 * is retained, never a detection. The application pass runs every tick over the same rows, so one broken handoff (the
 * same need and the same claims) is written once — per process by memory, across restarts by the row already written.
 */
export async function consumedOnResearchPath(projectId: string, handoffs: readonly ResearchHandoff[]): Promise<readonly CheckResult[]> {
  if (handoffs.length === 0) return [];
  const started = Date.now();
  const goalId = await goalOfProject(projectId);
  const out: CheckResult[] = [];
  for (const h of handoffs) {
    const result = checkAcceptedConsumed({ needId: h.ref, acceptedClaims: h.claimIds.length, applied: h.applied, unanswered: h.unanswered, expectedField: h.field, opportunityId: h.opportunityId });
    if (result.outcome === 'DETECTED') {
      const key = `${h.ref}|${[...h.claimIds].sort().join(',')}`;
      if (reportedHandoffs.has(key)) continue;
      const { getDb } = await import('../../db/database.ts');
      const written = await getDb()
        .get<{ id: string }>(`SELECT id FROM failure_events WHERE kind = 'DETECTED' AND check_id = 'ACCEPTED_EVIDENCE_CONSUMED' AND work_ref = ? AND detail = ? LIMIT 1`, [h.ref, result.detail])
        .catch(() => null);
      reportedHandoffs.add(key);
      if (written) continue;
    }
    out.push(...(await applyChecks({ cycle: 'RESEARCH', entryPoint: 'ACCEPTANCE', goalId, projectId, operation: 'apply_research_answers', workRef: h.ref }, [result], started)));
  }
  return out;
}

/**
 * ACCEPTANCE, enforced: a field that says what buyers pay takes only a purchase (§116, R18/R20). Returns the claims that may be applied;
 * each refused one is recorded PREVENTED. Called by the one application pass every research answer goes through.
 */
export async function purchasesOnly<T extends { id: string; claim: string }>(input: { projectId: string; goalId?: string | null; field: string; claims: readonly T[]; cycle?: Cycle }): Promise<{ allowed: T[]; refused: CheckResult[] }> {
  const { PRICE_SHOWN_FIELDS } = await import('../cash/construct.ts');
  if (!PRICE_SHOWN_FIELDS.includes(input.field) || input.claims.length === 0) return { allowed: [...input.claims], refused: [] };
  const { paymentNatureOf } = await import('../../domain/paymentNature.ts');
  const started = Date.now();
  const results = input.claims.map((c) => {
    const reading = paymentNatureOf(c.claim);
    return { claim: c, result: checkPriceIsPurchase({ field: input.field, priceField: true, claimId: c.id, nature: reading.nature, cue: reading.cue }) };
  });
  const goalId = input.goalId === undefined ? await goalOfProject(input.projectId) : input.goalId;
  await applyChecks({ cycle: input.cycle ?? 'RESEARCH', entryPoint: 'ACCEPTANCE', goalId, projectId: input.projectId, operation: 'apply_research_answers' }, results.map((r) => r.result), started);
  return { allowed: results.filter((r) => r.result.outcome !== 'PREVENTED').map((r) => r.claim), refused: results.filter((r) => r.result.outcome === 'PREVENTED').map((r) => r.result) };
}

/**
 * ACCEPTANCE (both cycles): what the evidence gate refused for scope (§14). Called by `gateFragment`, the single place
 * a fragment's claims are accepted or refused, so every acceptance path records it.
 */
export async function scopeAtAcceptance(cycle: Cycle, projectId: string, judgements: readonly { claimId: string; accepted: boolean; failedCondition: string | null }[], workRef: string | null = null): Promise<void> {
  const goalId = await goalOfProject(projectId);
  await guarded({ cycle, entryPoint: 'ACCEPTANCE', goalId, projectId, operation: 'gate_fragment', workRef }, () => [checkScopeAtGate(judgements)]);
}

/** The database pressure reading a MONITORING pass judges its own timings against (§63). */
async function pressureCheck() {
  const { databasePressure } = await import('../../db/pressure.ts');
  return checkPressureDeferral(databasePressure());
}

/** Which goal a project's research serves, when exactly one live goal targets it (else none: no goal is guessed). */
export async function goalOfProject(projectId: string): Promise<string | null> {
  const { getDb } = await import('../../db/database.ts');
  const rows = await getDb().all<{ id: string }>(`SELECT id FROM workstreams WHERE target_project_id = ? AND archived_at IS NULL AND cancelled_at IS NULL LIMIT 2`, [projectId]).catch(() => []);
  return rows.length === 1 ? rows[0]!.id : null;
}

/** The prefix every queue row's id carries (`enqueueWork`: `newId('wki')`). */
const WORK_ITEM_ID_PREFIX = 'wki_';
/** The prefix a research candidate's id carries (`createCandidate`: `newId('rcn')`). */
const RESEARCH_CANDIDATE_ID_PREFIX = 'rcn_';

/**
 * The state of the research a candidate stands for, in the queue's vocabulary so DEPENDENCY_STILL_LIVE judges it as it
 * judges a queue row. Read exactly as `researchAlive` (goals/pathResearch.ts) reads it — the candidate, then its latest
 * mission: a missing candidate is missing (null); a candidate turned away or a mission that FAILED (its work lost to
 * lease expiry, R15) or was CANCELLED ended without finishing; a merged, done or person-parked one is not lost software
 * work and keeps its own state. Null for a missing candidate, never for an unreadable one — that throws to the caller.
 */
async function researchDependencyState(candidateId: string): Promise<string | null> {
  const { getCandidate } = await import('../../repos/russellCandidates.ts');
  const { latestMissionForCandidate } = await import('../../repos/russellMissions.ts');
  const candidate = await getCandidate(candidateId);
  if (!candidate) return null;
  if (candidate.state === 'REJECTED') return 'CANCELLED';
  const mission = await latestMissionForCandidate(candidateId);
  return mission ? mission.state : candidate.state;
}

interface ContinuationView {
  status: string;
  actions: readonly { key: string; kind: string; state: string; dependency?: { kind: string; ref: string } }[];
}

/**
 * MONITORING (planning): after each continuation pass — queued planning work every routine can be handed (R05), each
 * waiting action on live work (R15), and outcome progress across the recorded passes (R23/R29).
 */
export async function planningMonitoring(goalId: string, projectId: string, after: ContinuationView, now = Date.now()): Promise<void> {
  /*
   * The throttle skips re-reading unchanged rows, never a changed dependency: the work each waiting action stands on,
   * and that work's state, are part of the key, as a changed contract is part of the terms check's. Keyed on the goal
   * and status alone, a lease that expired out of attempts (R15) or a repair that pointed an action at new work went
   * unchecked by the pass that saw it (OPERATOR:CAPABILITY_BELOW_TARGET:40f37b94da145ed0). Reading the states is one
   * primary-key lookup of the waited-on items, only when there are any.
   */
  const { getDb } = await import('../../db/database.ts');
  /*
   * A queue row's id is judged against the queue. A settled research attempt is carried as a WORK_ITEM dependency whose
   * ref is its research candidate (`rcn_…`, `planningContinuationOf`), which no work_items row can ever match: it is
   * judged by the research that candidate stands for (`researchDependencyState`), so research lost to lease expiry
   * behind a candidate (R15) is detected and a live one is never a false lost handoff. A need id (no research launched
   * yet) has nothing to be lost and is not judged.
   */
  const waiting = after.actions
    .filter((a) => (a.state === 'WAITING' || a.state === 'IN_PROGRESS') && a.dependency?.kind === 'WORK_ITEM' && typeof a.dependency.ref === 'string')
    .map((a) => ({ actionKey: a.key, ref: a.dependency!.ref }));
  const queueRefs = waiting.filter((r) => r.ref.startsWith(WORK_ITEM_ID_PREFIX));
  const researchRefs = waiting.filter((r) => r.ref.startsWith(RESEARCH_CANDIDATE_ID_PREFIX));
  const refs = [...queueRefs, ...researchRefs];
  const rows = queueRefs.length
    ? await getDb().all<{ id: string; state: string }>(`SELECT id, state FROM work_items WHERE id IN (${queueRefs.map(() => '?').join(', ')})`, queueRefs.map((r) => r.ref)).catch(() => null)
    : [];
  const research = await Promise.all([...new Set(researchRefs.map((r) => r.ref))].map(async (id) => [id, await researchDependencyState(id)] as const)).catch(() => null);
  // An unreadable queue or research record is not lost work: no pass is recorded rather than a false detection, and the memory stays out of the way.
  if (rows === null || research === null) return;
  const states = new Map<string, string>(rows.map((r) => [r.id, r.state]));
  for (const [id, state] of research) if (state !== null) states.set(id, state);
  const dependencies = refs.map((r) => `${r.actionKey}>${r.ref}=${states.get(r.ref) ?? 'missing'}`).sort().join(',');
  const key = `${goalId}|${after.status}|${dependencies}`;
  if (now - (monitoredAt.get(key) ?? -Infinity) < MONITOR_RECHECK_MS) return;
  monitoredAt.set(key, now);
  await guarded({ cycle: 'PLANNING', entryPoint: 'MONITORING', goalId, projectId, operation: 'continue_planning' }, async () => {
    const items = await getDb().all<{ id: string; work_type: string; state: string; bin_id: string | null; payload: unknown }>(
      `SELECT id, work_type, state, bin_id, payload FROM work_items WHERE project_id = ? AND work_type IN ('PLAN_REVIEW', 'PLAN_VERIFY', 'PLAN_CONTINUE') AND state IN ('QUEUED', 'LEASED')`,
      [projectId],
    );
    const mine = items.filter((r) => {
      const p = (typeof r.payload === 'string' ? JSON.parse(r.payload || '{}') : (r.payload ?? {})) as { goalId?: string };
      return p.goalId === goalId;
    });
    const { workstreamEventsOfKind } = await import('../../repos/register.ts');
    const history = (await workstreamEventsOfKind(goalId, 'PLANNING_CONTINUATION', '1970-01-01T00:00:00.000Z', 200)).filter((e) => e.detail['phase'] === 'STATE').reverse();
    return [
      checkBinlessWork(mine.map((r) => ({ id: r.id, state: r.state, binId: r.bin_id, workType: r.work_type }))),
      checkDependenciesLive(refs.map((r) => ({ ...r, itemState: states.get(r.ref) ?? null }))),
      checkOutcomeProgress(progressFromStates(history.map((e) => ({ at: e.createdAt, unfinished: (e.detail['unfinished'] as { key: string }[] | undefined) ?? [], exhausted: (e.detail['exhausted'] as { key: string }[] | undefined) ?? [] })))),
      await planReadsEvidence(goalId, projectId, now),
      await pressureCheck(),
    ];
  });
}

/**
 * PLAN_READS_EVIDENCE over the rows: the goal's lifecycle, its last plan assessment (the stored reading, or a later
 * in-process read whose conclusion matched it) and the project's research validated since then.
 */
export async function planReadsEvidence(goalId: string, projectId: string, now = Date.now()): Promise<CheckResult> {
  const { getDb } = await import('../../db/database.ts');
  const db = getDb();
  const goal = await db.get<{ paused_at: string | null; archived_at: string | null; cancelled_at: string | null }>('SELECT paused_at, archived_at, cancelled_at FROM workstreams WHERE id = ?', [goalId]);
  const live = !!goal && !goal.paused_at && !goal.archived_at && !goal.cancelled_at;
  const stored = (await db.get<{ at: string | null }>('SELECT MAX(created_at) AS at FROM goal_plan_readings WHERE workstream_id = ?', [goalId]))?.at ?? null;
  const { lastAssessedInProcess } = await import('../goals/plan.ts');
  const held = lastAssessedInProcess(goalId);
  const lastAssessedAt = [stored, held].filter((x): x is string => !!x).sort().pop() ?? null;
  const unread = await db.get<{ n: number | string; earliest: string | null }>(
    'SELECT COUNT(*) AS n, MIN(accepted_at) AS earliest FROM research_fragments WHERE project_id = ? AND accepted_at IS NOT NULL AND accepted_at > ?',
    [projectId, lastAssessedAt ?? ''],
  );
  return checkPlanReadsEvidence({ goalId, live, lastAssessedAt, unread: { count: Number(unread?.n ?? 0), earliestAt: unread?.earliest ?? null }, now });
}

/**
 * Outcome progress per recorded continuation state: an action key that was unfinished and has since left both lists
 * was resolved (satisfied); one that moved to exhausted was spent. Pure.
 */
export function progressFromStates(states: readonly { at: string; unfinished: readonly { key: string }[]; exhausted: readonly { key: string }[] }[]): { at: string; satisfied: number; exhausted: number }[] {
  const seen = new Set<string>();
  const out: { at: string; satisfied: number; exhausted: number }[] = [];
  for (const s of [...states].sort((a, b) => a.at.localeCompare(b.at))) {
    const now = new Set(s.unfinished.map((u) => u.key));
    const spent = new Set(s.exhausted.map((x) => x.key));
    for (const k of now) seen.add(k);
    const satisfied = [...seen].filter((k) => !now.has(k) && !spent.has(k)).length;
    out.push({ at: s.at, satisfied, exhausted: spent.size });
  }
  return out;
}

/**
 * MONITORING (planning report): no key is both satisfied and exhausted (R23), and the report's timings and forecast
 * are read against the database's pressure at the moment it was built (§63: a slow report is contention, not work).
 */
export async function reportProgressHonest(goalId: string, satisfied: readonly string[], exhausted: readonly string[]): Promise<void> {
  await guarded({ cycle: 'PLANNING', entryPoint: 'MONITORING', goalId, operation: 'planning_report' }, async () => [checkExhaustedNotSatisfied(satisfied, exhausted), await pressureCheck()]);
}

/** MONITORING (research): outcome progress across the funnel's recorded passes (R29). */
export async function researchMonitoring(goalId: string, projectId: string, passes: readonly { at: string; ready: readonly string[]; rejected: readonly unknown[]; deferred: readonly unknown[] }[]): Promise<void> {
  await guarded({ cycle: 'RESEARCH', entryPoint: 'MONITORING', goalId, projectId, operation: 'research_funnel' }, async () => [
    checkOutcomeProgress(passes.map((p) => ({ at: p.at, satisfied: p.ready.length, exhausted: p.rejected.length + p.deferred.length }))),
    await pressureCheck(),
  ]);
}

/** COMPLETION (research report): a figure that reads zero over non-zero activity is a broken producer (R07). */
export async function researchReportHonest(goalId: string, readings: readonly { name: string; value: number | null; activity: number }[]): Promise<void> {
  await guarded({ cycle: 'RESEARCH', entryPoint: 'COMPLETION', goalId, operation: 'research_report' }, () => [checkStructuralZero(readings)]);
}

/**
 * COMPLETION (planning): the plan is bound to the current statement of the owner's objective (R08/R30 — enforced by
 * finalizePlan's own blocker, recorded here), and no research the gate accepted for the plan's openings was left
 * unconsumed.
 */
export async function planningCompletion(goalId: string, projectId: string | null, input: { blockers: readonly string[]; revisionPresent: boolean; openings: readonly string[] }): Promise<void> {
  await guarded({ cycle: 'PLANNING', entryPoint: 'COMPLETION', goalId, projectId, operation: 'finalize_plan' }, async () => {
    const superseded = input.blockers.find((b) => /superseded contract|does not bind this exact revision and current contract/.test(b));
    const out: CheckResult[] = [
      input.revisionPresent
        ? superseded
          ? { checkId: 'ORIGINAL_OUTCOME_BOUND', mechanismId: 'M-ANSWER-DRIFT', outcome: 'PREVENTED', classification: 'INVALID_EVIDENCE_OR_REASONING', detail: `publication refused: ${superseded}` }
          : { checkId: 'ORIGINAL_OUTCOME_BOUND', mechanismId: 'M-ANSWER-DRIFT', outcome: 'PASS', detail: 'the revision is bound to the current contract' }
        : { checkId: 'ORIGINAL_OUTCOME_BOUND', mechanismId: 'M-ANSWER-DRIFT', outcome: 'NOT_APPLICABLE', detail: 'no current revision' },
    ];
    const { workstreamEventsOfKind } = await import('../../repos/register.ts');
    const verified = (await workstreamEventsOfKind(goalId, 'PLANNING_RESEARCH', '1970-01-01T00:00:00.000Z', 500)).filter((e) => e.detail['phase'] === 'VERIFIED' && input.openings.includes(String(e.detail['opportunityId'])));
    const latest = new Map<string, Record<string, unknown>>();
    for (const e of verified.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) latest.set(String(e.detail['needId']), e.detail);
    for (const [needId, d] of latest) {
      const accepted = ((d['claims'] as { accepted: boolean }[] | undefined) ?? []).filter((c) => c.accepted).length;
      out.push(checkAcceptedConsumed({ needId, acceptedClaims: accepted, applied: !!d['answered'], unanswered: (d['unanswered'] as { state: string; detail: string } | null) ?? null }));
    }
    return out;
  });
}
