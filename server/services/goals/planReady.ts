/**
 * Telling the owner the moment a cash goal has a viable, actionable plan (owner, 2026-11-13).
 *
 * Nothing here plans, scores or tracks anything of its own. It reads what Brain already
 * keeps — the goal's plan reading and §95's acceptance (`plan.ts`), the quant portfolio, the
 * stored readings in `goal_plan_readings`, and the operator's committed ADOPT_PLAN decision
 * with its challenge (`operator/decisions.ts`, §108) — asks `planReady` whether the plan
 * qualifies, and records one owner notice (`ownerNotices.ts`) carrying the completion response.
 * Nothing is sent outward: the owner's own Claude Code conversation reads the notice and
 * announces it (owner, 2026-11-13: no Instantly, no Resend, no email). Once per accepted plan:
 * the key is the goal and the set of openings the plan stands on.
 *
 * It stops nothing: an accepted plan's openings stay linked PURSUES, a SQUEEZE goal keeps
 * widening its search until the target is collected, and Hermes keeps directing it.
 */
import { createHash } from 'node:crypto';
import { getDb } from '../../db/database.ts';
import { getWorkstream, recordWorkstreamEvent } from '../../repos/register.ts';
import { planReady, planReadyNotice, type PlanReadyFacts, type PlanReadyCondition } from '../../domain/planReady.ts';
import type { PlanReading } from './plan.ts';
import { executorLine } from './stepExecutor.ts';


export interface PlanReadyResult {
  goalId: string;
  status: 'RECORDED' | 'ALREADY_RECORDED' | 'NOT_READY' | 'NO_READING' | 'BUSY';
  detail: string;
  conditions?: Record<PlanReadyCondition, string | null>;
}

const inFlight = new Set<string>();

function setKey(ids: string[]): string {
  return [...ids].sort().join(',');
}

export function planReadyKey(goalId: string, opportunityIds: string[]): string {
  return `plan-ready.${goalId}.${createHash('sha256').update(setKey(opportunityIds)).digest('hex').slice(0, 16)}`;
}

/** When this accepted plan (the same openings) was first read as ACCEPTED, from the stored readings. */
async function acceptedSince(goalId: string, opportunityIds: string[]): Promise<string | null> {
  const want = setKey(opportunityIds);
  const rows = await getDb().all<{ forecast: string | null; created_at: string }>(
    `SELECT forecast, created_at FROM goal_plan_readings WHERE workstream_id = ? ORDER BY created_at ASC, id ASC`,
    [goalId],
  );
  for (const row of rows) {
    try {
      const a = (JSON.parse(row.forecast ?? '{}') as { acceptance?: { status?: string; accepted?: { opportunityIds?: string[] } | null } }).acceptance;
      if (a?.status === 'ACCEPTED' && setKey(a.accepted?.opportunityIds ?? []) === want) return row.created_at;
    } catch {
      /* an unreadable row is not an acceptance */
    }
  }
  return null;
}

/** The operator's latest committed ADOPT_PLAN decision on this goal (§108's record, never edited). */
async function adoption(goalId: string): Promise<PlanReadyFacts['hermes']> {
  const rows = await getDb().all<{ entity_id: string; payload: string }>(
    `SELECT entity_id, payload FROM project_events WHERE event_type = 'OPERATOR_DECISION' AND payload LIKE ? ORDER BY created_at DESC LIMIT 20`,
    ['%"ADOPT_PLAN"%'],
  );
  for (const row of rows) {
    const p = JSON.parse(row.payload) as Record<string, unknown>;
    const input = (p['input'] ?? {}) as Record<string, unknown>;
    if (input['kind'] !== 'ADOPT_PLAN' || input['goalId'] !== goalId) continue;
    const options = Array.isArray(input['options']) ? (input['options'] as { action?: string }[]) : [];
    const chosen = Number(input['chosen']);
    const challenge = typeof p['challenge'] === 'object' && p['challenge'] !== null ? (p['challenge'] as Record<string, unknown>) : null;
    const prediction = (input['prediction'] ?? {}) as Record<string, unknown>;
    return {
      decisionId: row.entity_id,
      committedAt: String(p['committedAt'] ?? ''),
      chosenAction: String(options[chosen]?.action ?? ''),
      // By the brief's convention option 0 is "execute the accepted plan as it stands".
      adopted: chosen === 0,
      challenge: challenge
        ? {
            verdict: String(challenge['verdict'] ?? ''),
            model: String(challenge['model'] ?? ''),
            reasons: String(challenge['reasons'] ?? ''),
            hiddenAssumptions: Array.isArray(challenge['hiddenAssumptions']) ? (challenge['hiddenAssumptions'] as unknown[]).map(String) : [],
            missingVariables: Array.isArray(challenge['missingVariables']) ? (challenge['missingVariables'] as unknown[]).map(String) : [],
            strongerAlternative: typeof challenge['strongerAlternative'] === 'string' ? (challenge['strongerAlternative'] as string) : null,
          }
        : null,
      answeredChallenge: typeof input['answeredChallenge'] === 'string' ? (input['answeredChallenge'] as string) : null,
      prediction: { outcome: String(prediction['outcome'] ?? ''), probability: typeof prediction['probability'] === 'number' && Number.isFinite(prediction['probability']) ? (prediction['probability'] as number) : null, horizonDays: Number(prediction['horizonDays'] ?? 0) },
    };
  }
  return null;
}

/** Everything `planReady` judges, from one plan reading and the rows beside it. */
export async function planReadyFacts(goalId: string, reading: PlanReading): Promise<PlanReadyFacts> {
  const goal = await getWorkstream(goalId);
  const accepted = reading.acceptance.accepted;
  const pf = reading.portfolio;
  const best = pf?.best ?? null;
  const demand = new Map((pf?.demand ?? []).map((d) => [d.opportunityId, d]));
  /*
   * The members judged are the accepted plan's openings, never whichever combination the portfolio
   * ranked best: §95 also accepts the chosen strategy on Brain's record of finished plans
   * (MEASURED_RECORD), whose openings need not be `best`'s, and reading `best` judged that plan on
   * another combination's unestablished inputs on every reading (OPERATOR:CAPABILITY_BELOW_TARGET:
   * c8d28bf24aa7992c). An accepted opening with no estimate in the reading stays unestablished.
   */
  const bestTitles = new Map((best?.members ?? []).map((m) => [m.opportunityId, m.title]));
  const judged = accepted && accepted.opportunityIds.length > 0
    ? accepted.opportunityIds.map((id) => ({ opportunityId: id, title: demand.get(id)?.title ?? bestTitles.get(id) ?? id }))
    : (best?.members ?? []);
  const members = judged.map((m) => {
    const d = demand.get(m.opportunityId);
    return {
      opportunityId: m.opportunityId,
      title: m.title,
      revenue: d ? { p10: d.revenue.p10, p50: d.revenue.p50, p90: d.revenue.p90 } : null,
      price: d ? { p50: d.price.p50 } : null,
      deals: d ? { p50: d.deals.p50 } : null,
      spend: d ? { p50: d.spend.p50 } : null,
      days: d ? { p50: d.days.p50, p90: d.days.p90 } : null,
      capitalAtStart: d ? d.capitalAtStart : null,
      justified: d?.justified === true,
      unestablished: d?.unestablished ?? ['no demand estimate'],
    };
  });
  const steps = [
    // The adopted plan's execution sequence first (C-8): what, when, who, and what stops it.
    ...(reading.steps ?? []).map((s) => ({
      title: `${s.order}. ${s.label}`,
      step: `${s.detail}${s.startDay ? ` Day ${s.startDay.low}${s.startDay.high !== s.startDay.low ? `–${s.startDay.high}` : ''}.` : ''}${s.cost === null ? ' Cost not yet established.' : s.cost > 0 ? ` Cost ${Math.round(s.cost)}.` : ''} Basis ${s.basis.toLowerCase()}.${s.dependsOn ? ` After step ${s.dependsOn}.` : ''} Stop if ${s.kill}.${s.execution.length ? ` To execute: ${s.execution.join(', ')}.` : ''}${s.executor ? ` ${executorLine(s.executor).replace(/^p/, 'P')}.` : ''}`,
      by: s.owner,
      blocker: s.owner === 'PERSON' ? s.ownerReason : null,
    })),
    ...reading.sales.map((s) => ({ title: s.title, step: s.test.test, by: s.test.by, blocker: s.test.blocker })),
    ...(reading.nextTest ? [{ title: 'Next test', step: reading.nextTest.test, by: reading.nextTest.by, blocker: reading.nextTest.blocker }] : []),
  ];
  return {
    goalId,
    goalTitle: goal?.title ?? goalId,
    targetAmount: reading.target.targetCents / 100,
    remainingAmount: reading.target.remainingCents / 100,
    currency: reading.target.currency,
    daysLeft: reading.target.daysLeft,
    achieved: reading.target.achieved,
    verdict: reading.verdict,
    acceptance: {
      status: reading.acceptance.status,
      required: reading.acceptance.required,
      probability: reading.acceptance.probability,
      accepted,
      sentence: reading.acceptance.sentence,
    },
    summary: reading.summary,
    portfolio:
      pf && best
        ? { basis: pf.basis, worlds: pf.worlds, reach: best.reach, settledP10: best.settledP10, settledP50: best.settledP50, settledP90: best.settledP90, correlation: pf.limits.correlation, missing: pf.missing }
        : null,
    members,
    steps,
    hermes: await adoption(goalId),
    // An app-session plan's independent review, bound to the revision digest (sessionPlanning.ts).
    ...(await (await import('../planning/sessionPlanning.ts')).sessionReviewFor(goalId)),
    acceptedSince: accepted ? await acceptedSince(goalId, accepted.opportunityIds) : null,
    capitalCeiling: reading.target.capitalCeilingCents !== null ? reading.target.capitalCeilingCents / 100 : null,
    integrity: reading.integrity ?? [],
  };
}

/**
 * Why the engine's own challenge stops this plan, or null when it does not. This guards one failure class: an
 * ACCEPTED reading announced as ready beside the challenge's refusal. It was added under OPERATOR:CAPABILITY_BELOW_TARGET:
 * b584478dc470a6b5 but is not that deficiency's cause or fix: those readings were NEEDS_EVIDENCE, which the cheap
 * refusal in `notifyPlanReady` already stops before this is read, so this neither creates nor clears them. A REFUSE means an invariant failed and the conclusion cannot stand as computed; a challenge
 * that could not run is not a pass. `applyChallengeToAssurance` withdraws only a claim of at least 90%, so a goal
 * whose acceptance needs no such claim could be ACCEPTED beside a refusal, and nothing here read it. The assurance
 * judged is only one computed on the accepted combination: the priced search's when `pricedBest` was accepted, the
 * best combination's when `best` was; neither when the acceptance holds some other set (a measured-record acceptance).
 * The report names each blocking finding's assumption and the evidence that would test it.
 */
export function challengeRefusal(reading: Pick<PlanReading, 'portfolio' | 'acceptance'>): string | null {
  const pf = reading.portfolio;
  if (!pf) return null;
  const accepted = setKey(reading.acceptance.accepted?.opportunityIds ?? []);
  /*
   * Only the assurance computed on the accepted combination itself is judged: the best combination's for `best`, the
   * priced search's for `pricedBest`. An acceptance on this Brain's measured record (or the target already met) holds
   * the chosen strategy's openings, which need not be either combination, and a REFUSE about another combination says
   * nothing about it (review F5).
   */
  const isAccepted = (combination: { members: { opportunityId: string }[] } | null | undefined) =>
    !!combination && setKey(combination.members.map((m) => m.opportunityId)) === accepted;
  const judged = [isAccepted(pf.pricedBest) ? pf.pricedAssurance : null, isAccepted(pf.best) ? pf.assurance : null];
  for (const assurance of judged) {
    const challenge = assurance?.challenge;
    if (!challenge || (challenge.verdict !== 'REFUSE' && challenge.verdict !== 'CHALLENGE_FAILED')) continue;
    const missing = (challenge.findings ?? [])
      .filter((f) => f.severity === 'BLOCKING')
      .slice(0, 4)
      .map((f) => `${f.assumption} (missing evidence: ${f.test})`);
    const research = (challenge.researchNeeds ?? []).slice(0, 4);
    return [
      `the plan challenge said ${challenge.verdict}${challenge.verdict === 'CHALLENGE_FAILED' && challenge.error ? ` (${challenge.error.slice(0, 160)})` : ''}: the plan is not finalized`,
      missing.length ? `blocking: ${missing.join('; ')}` : '',
      research.length ? `research owed: ${research.join('; ')}` : '',
    ].filter(Boolean).join('. ').slice(0, 800);
  }
  return null;
}

/**
 * Tell the owner once a goal's plan qualifies. Called with the reading just taken by the goal
 * tick, and — without one — the moment the operator commits its ADOPT_PLAN decision, when the
 * reading the tick holds (or a fresh, unpersisted one) is judged.
 */
export async function notifyPlanReady(goalId: string, given?: PlanReading | null): Promise<PlanReadyResult> {
  let reading = given ?? null;
  if (!reading) {
    const { heldReading, readGoalPlan } = await import('./plan.ts');
    reading = heldReading(goalId);
    if (!reading) {
      try {
        reading = await readGoalPlan({ goalId, persist: false });
      } catch (error) {
        return { goalId, status: 'BUSY', detail: String((error as Error)?.message ?? error).slice(0, 200) };
      }
    }
  }
  if (!reading) return { goalId, status: 'NO_READING', detail: 'no plan reading for this goal' };
  // The cheap refusal first: nothing short of §95's acceptance is a plan to tell anyone about.
  if (reading.acceptance.status !== 'ACCEPTED' || !reading.acceptance.accepted) {
    return { goalId, status: 'NOT_READY', detail: `the plan is ${reading.acceptance.status}: ${reading.acceptance.sentence.slice(0, 200)}` };
  }
  const refusal = challengeRefusal(reading);
  if (refusal) return { goalId, status: 'NOT_READY', detail: refusal };
  const key = planReadyKey(goalId, reading.acceptance.accepted.opportunityIds);
  const { readOwnerNotice, recordOwnerNotice } = await import('../ownerNotices.ts');
  const done = await readOwnerNotice(key);
  if (done) return { goalId, status: 'ALREADY_RECORDED', detail: `READY at ${done.readyAt}${done.deliveredAt ? `, delivered ${done.deliveredAt}` : ''}` };
  const facts = await planReadyFacts(goalId, reading);
  const judged = planReady(facts);
  if (!judged.ready) {
    return {
      goalId,
      status: 'NOT_READY',
      detail: Object.entries(judged.conditions).filter(([, why]) => why).map(([c, why]) => `${c}: ${why}`).join('; ').slice(0, 800),
      conditions: judged.conditions,
    };
  }
  if (inFlight.has(key)) return { goalId, status: 'BUSY', detail: 'this plan is being recorded' };
  inFlight.add(key);
  try {
    const notice = planReadyNotice(facts);
    const recorded = await recordOwnerNotice({
      kind: 'PLAN_READY',
      projectId: reading.target.projectId,
      noticeId: key,
      subject: notice.subject,
      text: notice.text,
      detail: { goalId, decisionId: facts.hermes?.decisionId ?? null, probability: facts.acceptance.probability },
    });
    if (recorded.created) {
      await recordWorkstreamEvent({
        workstreamId: goalId,
        kind: 'OWNER_NOTIFIED_PLAN_READY',
        summary: `The plan qualified; the completion response waits for the owner's conversation: ${notice.subject}`.slice(0, 400),
        detail: { key },
        actorRef: 'BRAIN',
      });
    }
    return { goalId, status: recorded.created ? 'RECORDED' : 'ALREADY_RECORDED', detail: notice.subject };
  } finally {
    inFlight.delete(key);
  }
}
