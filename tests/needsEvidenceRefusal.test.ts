/**
 * A plan the engine's challenge REFUSED is never announced as ready.
 *
 * Scope, stated so this file is not read as more than it is (repair F2): this reproduces ONE failure class — an
 * ACCEPTED reading beside a challenge REFUSE reaching the PLAN_READY notice. It is NOT a reproduction of
 * OPERATOR:CAPABILITY_BELOW_TARGET:b584478dc470a6b5, whose recorded readings (dfx_f43341455318, dfx_2b3162168954,
 * dfx_59a123ffe23d, dfx_95c76e385169) stayed NEEDS_EVIDENCE; that class was not reproduced. The last case below pins
 * what the flow does with such a reading: it is refused before any challenge is read, its missing evidence is named,
 * and nothing is recorded.
 *
 * The challenge (`quant/challenge.ts`) refuses a plan when an invariant fails, and `applyChallengeToAssurance`
 * withdraws only a claim of at least 90%. A goal whose acceptance needs no such claim can therefore carry an
 * ACCEPTED acceptance beside a REFUSE, and `notifyPlanReady` read neither the assurance nor its challenge: it
 * recorded the PLAN_READY notice — the finalized plan — on a conclusion the challenge said cannot stand. The
 * refusal must stop the flow there, name what is missing, and record nothing.
 *
 * Review F1: the refusal is judged where the reading's acceptance is (`gateIntegrity`, plan.ts), not only where the
 * owner would be told, so the reading itself is stored NEEDS_EVIDENCE with no accepted plan and every consumer that
 * reads `acceptance.status === 'ACCEPTED'` sees it as not finalized. Every reading below goes through that gate first,
 * as `readGoalPlan` does on production.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { recordEvent } from '../server/repos/events.ts';
import { createWorkstream } from '../server/repos/register.ts';
import { challengeRefusal, gateIntegrity, type PlanReading } from '../server/services/goals/plan.ts';

/** The reading as `readGoalPlan` stores it: through the integrity gate, its composed fields kept as they are. */
function gated(r: PlanReading): PlanReading {
  return gateIntegrity(r, () => ({ timelines: r.timelines, objective: r.objective, planSet: r.planSet, continuation: r.continuation }));
}

describe('a REFUSE from the plan challenge ends the plan-ready flow with a missing-evidence report', () => {
  let projectId = '';
  let goalId = '';

  function reading(challenge: Record<string, unknown> | null, where: 'assurance' | 'pricedAssurance' = 'assurance'): PlanReading {
    const ids = ['opp_1', 'opp_2'];
    const spread = (p50: number) => ({ p10: p50 * 0.7, p50, p90: p50 * 1.3 });
    const assurance = { status: 'RANGE', range: { low: 0.6, high: 0.8 }, claimsAtLeast90: false, coverage: 0.94, validationProblems: [], tailSettledP10: 10400, ...(challenge ? { challenge } : {}) };
    return {
      goalId,
      verdict: 'RECOMMENDABLE',
      summary: 'Two evidenced offers reach the target.',
      acceptance: {
        status: 'ACCEPTED',
        required: null,
        probability: { value: 0.94, lowerBound: 0.92, basis: 'EVIDENCED_PORTFOLIO', sample: 2000, note: 'every input on evidence' },
        accepted: { label: 'Dental audits + agency referrals', opportunityIds: ids },
        candidate: null,
        shortfalls: [],
        sentence: 'ACCEPTED: the combination reaches the target in 94% of 2000 worlds.',
      },
      portfolio: {
        basis: 'PROBABILITY',
        worlds: 2000,
        best: { members: ids.map((id, i) => ({ opportunityId: id, title: `Offer ${i + 1}`, share: 0.5 })), reach: 0.94, settledP10: 10400, settledP50: 13800, settledP90: 17500, capitalShort: 0, overSpend: 0 },
        alternatives: [],
        demand: ids.map((id, i) => ({
          opportunityId: id, title: `Offer ${i + 1}`, repeatable: true,
          contacted: spread(400), interested: spread(20), deals: spread(4), revenue: spread(7000), spend: spread(200), days: spread(16), price: spread(1500), respond: spread(0.05), close: spread(0.2),
          capitalAtStart: 0, justified: true, unestablished: [], refused: null,
        })),
        limits: { target: 10000, deadlineDays: 30, startingCapital: 3000, perArrangement: null, spendCeiling: null, contactsPerDay: { value: 100, low: 80, high: 120, source: 'workspace' }, correlation: 0.3 },
        missing: [],
        searched: 4,
        [where]: assurance,
        ...(where === 'pricedAssurance' ? { pricedBest: { members: ids.map((id, i) => ({ opportunityId: id, title: `Offer ${i + 1}`, share: 0.5 })), reach: 0.94, settledP10: 10400, settledP50: 13800, settledP90: 17500, capitalShort: 0, overSpend: 0 } } : {}),
      },
      sales: [{ opportunityId: ids[0]!, title: 'Offer 1', potentialReach: 7000, test: { link: 'CONVERSION', test: 'Send the offer to the verified buyers', by: 'BRAIN', blocker: null } }],
      nextTest: null,
      steps: [],
      target: { metric: 'COLLECTED_REVENUE', metricLabel: 'collected revenue', currency: 'USD', projectId, targetCents: 1_000_000, achievedCents: 0, remainingCents: 1_000_000, achieved: false, daysLeft: 30, capitalCeilingCents: 300_000 },
    } as unknown as PlanReading;
  }

  const refused = {
    verdict: 'REFUSE',
    findings: [
      {
        mode: 'INVARIANT',
        subject: 'opp_1',
        assumption: 'the reply rate measured on the owner’s earlier campaigns transfers to this offer',
        test: 'a reply rate measured on this offer’s own verified list',
        saferStructure: 'run the offer on a 500-send verified list before committing the plan',
        severity: 'BLOCKING',
        method: 'DATA_SHAPE',
      },
    ],
    improvements: [],
    researchNeeds: ['reply rate of opp_1 on its own list'],
  };

  async function hermesAdopts(): Promise<void> {
    await recordEvent({
      projectId,
      entityType: 'PROJECT',
      entityId: `opd_${Math.random().toString(16).slice(2, 10)}`,
      eventType: 'OPERATOR_DECISION',
      payload: {
        input: {
          kind: 'ADOPT_PLAN',
          goalId,
          question: 'Adopt the accepted $10K plan?',
          options: [{ action: 'Execute the accepted plan as it stands' }, { action: 'Keep constructing' }],
          chosen: 0,
          prediction: { outcome: '$10,000 collected by the deadline', probability: 0.9, horizonDays: 30 },
        },
        challenge: { verdict: 'PROCEED', model: 'qwen', reasons: 'The evidence holds.', hiddenAssumptions: [], missingVariables: [], strongerAlternative: null },
        committedAt: new Date().toISOString(),
      },
    });
  }

  beforeEach(async () => {
    ({ project: { id: projectId } } = await freshProject());
    goalId = (await createWorkstream({ projectId, title: 'Collect $10,000 in 30 days', intent: 'Collect $10,000 in 30 days', purpose: 'REVENUE_DIRECT', createdByUserId: null })).id;
    vi.stubGlobal('fetch', vi.fn());
    await hermesAdopts();
  });

  async function readOwnerNoticeFor(key: string): Promise<unknown> {
    const { readOwnerNotice } = await import('../server/services/ownerNotices.ts');
    return readOwnerNotice(key);
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  for (const where of ['assurance', 'pricedAssurance'] as const) {
    it(`refuses on the challenge's REFUSE (${where}), names the missing evidence, and records no notice`, async () => {
      const { notifyPlanReady, planReadyKey } = await import('../server/services/goals/planReady.ts');
      const { readOwnerNotice } = await import('../server/services/ownerNotices.ts');
      const stored = gated(reading(refused, where));
      // The reading itself is not finalized: no accepted plan, no probability, not RECOMMENDABLE (review F1).
      expect(stored.acceptance.status).not.toBe('ACCEPTED');
      expect(stored.acceptance.accepted).toBeNull();
      expect(stored.acceptance.probability).toBeNull();
      expect(stored.verdict).toBe('NEEDS_EVIDENCE');
      expect(stored.acceptance.shortfalls[0]).toContain('a reply rate measured on this offer’s own verified list');
      expect(stored.summary).toMatch(/^Not accepted: the plan challenge said REFUSE/);
      const result = await notifyPlanReady(goalId, stored);
      expect(result.status).toBe('NOT_READY');
      expect(result.detail).toMatch(/REFUSE/);
      expect(result.detail).toContain('a reply rate measured on this offer’s own verified list');
      expect(await readOwnerNotice(planReadyKey(goalId, ['opp_1', 'opp_2']))).toBeNull();
    });
  }

  it('a challenge that could not run is not a pass either', async () => {
    const { notifyPlanReady } = await import('../server/services/goals/planReady.ts');
    const stored = gated(reading({ verdict: 'CHALLENGE_FAILED', findings: [], improvements: [], researchNeeds: [], error: 'timeout' }));
    expect(stored.acceptance.status).not.toBe('ACCEPTED');
    expect(stored.verdict).toBe('NEEDS_EVIDENCE');
    expect(stored.acceptance.shortfalls[0]).toMatch(/plan challenge said CHALLENGE_FAILED \(timeout\)/);
    const result = await notifyPlanReady(goalId, stored);
    expect(result.status).toBe('NOT_READY');
    expect(result.detail).toMatch(/CHALLENGE_FAILED/);
  });

  it('a REFUSE about a combination the acceptance does not hold does not stop a measured-record acceptance (review F5)', async () => {
    const { notifyPlanReady, planReadyKey } = await import('../server/services/goals/planReady.ts');
    const base = reading(refused);
    // Accepted on this Brain's measured record: the chosen strategy's opening, not the portfolio's best combination.
    const portfolio = base.portfolio!;
    const measured = {
      ...base,
      // opp_3 is modelled like the others (its demand on evidence), but it is not a member of either refused combination.
      portfolio: { ...portfolio, demand: [...portfolio.demand, { ...portfolio.demand[0]!, opportunityId: 'opp_3', title: 'Offer 3' }] },
      acceptance: {
        ...base.acceptance,
        probability: { value: 0.93, lowerBound: 0.91, basis: 'MEASURED_RECORD', sample: 40, note: 'accepted plans like it' },
        accepted: { label: 'Agency referrals on the measured record', opportunityIds: ['opp_3'] },
      },
    } as unknown as PlanReading;
    // The gate does not refuse it for the challenge (this fixture's committee may still refuse it on its own grounds).
    expect(challengeRefusal(measured)).toBeNull();
    expect(gated(measured).acceptance.shortfalls.join(' ')).not.toMatch(/plan challenge/);
    const result = await notifyPlanReady(goalId, measured);
    expect(result.status).toBe('RECORDED');
    expect(await readOwnerNoticeFor(planReadyKey(goalId, ['opp_3']))).not.toBeNull();
  });

  it('the same refusal still stops a measured-record acceptance that holds the refused combination itself', async () => {
    const { notifyPlanReady } = await import('../server/services/goals/planReady.ts');
    const base = reading(refused);
    const measured = {
      ...base,
      acceptance: { ...base.acceptance, probability: { value: 0.93, lowerBound: 0.91, basis: 'MEASURED_RECORD', sample: 40, note: 'accepted plans like it' } },
    } as unknown as PlanReading;
    const stored = gated(measured);
    expect(stored.acceptance.status).not.toBe('ACCEPTED');
    expect(stored.acceptance.shortfalls[0]).toMatch(/plan challenge said REFUSE/);
    const result = await notifyPlanReady(goalId, stored);
    expect(result.status).toBe('NOT_READY');
    expect(result.detail).toMatch(/REFUSE/);
  });

  it('the same plan without a refusal still qualifies: the gate adds a refusal, it lowers no bar', async () => {
    const { notifyPlanReady } = await import('../server/services/goals/planReady.ts');
    const passed = reading({ verdict: 'PASS', findings: [], improvements: [], researchNeeds: [] });
    expect(challengeRefusal(passed)).toBeNull();
    // Whatever else refuses this fixture (its committee reads no evidence record), the challenge is not among the reasons.
    expect(gated(passed).acceptance.shortfalls.join(' ')).not.toMatch(/plan challenge/);
    // And the notifier holds no second challenge check of its own: an ACCEPTED reading it is handed still qualifies.
    const result = await notifyPlanReady(goalId, passed);
    expect(result.status).toBe('RECORDED');
  });

  it('a NEEDS_EVIDENCE reading (the recorded deficiency class) is refused before any challenge is read, names its missing evidence, and records nothing', async () => {
    const { notifyPlanReady, planReadyKey } = await import('../server/services/goals/planReady.ts');
    const { readOwnerNotice } = await import('../server/services/ownerNotices.ts');
    const base = reading({ verdict: 'PASS', findings: [], improvements: [], researchNeeds: [] });
    const stuck = {
      ...base,
      verdict: 'NEEDS_EVIDENCE',
      acceptance: {
        ...base.acceptance,
        status: 'CANDIDATE_ONLY',
        accepted: null,
        candidate: { label: 'Dental audits + agency referrals', opportunityIds: ['opp_1', 'opp_2'] },
        sentence: 'Not accepted: the reply rate of opp_1 is not measured on its own list.',
      },
    } as unknown as PlanReading;
    const result = await notifyPlanReady(goalId, gated(stuck));
    expect(result.status).toBe('NOT_READY');
    expect(result.detail).toContain('CANDIDATE_ONLY');
    expect(result.detail).toContain('the reply rate of opp_1 is not measured on its own list');
    expect(await readOwnerNotice(planReadyKey(goalId, ['opp_1', 'opp_2']))).toBeNull();
  });
});
