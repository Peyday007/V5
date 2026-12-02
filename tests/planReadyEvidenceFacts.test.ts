/**
 * planReadyFacts judges the plan §95 accepted, not whichever combination the portfolio ranked best
 * (OPERATOR:CAPABILITY_BELOW_TARGET:c8d28bf24aa7992c — goals "repeatedly rejected with NEEDS_EVIDENCE
 * despite multiple readings", "same evidence types missing each time").
 *
 * §95 accepts on two paths (`plan.ts` acceptance): the evidenced portfolio's best combination, or —
 * on Brain's own record of finished plans — the chosen strategy, whose openings need not be the
 * portfolio's best. The members were always read from `portfolio.best`, so an accepted plan whose
 * openings are fully evidenced in the reading's `demand` was judged on another combination's
 * unestablished inputs, on every reading. The bar itself is unchanged: an accepted member with no
 * justified demand estimate in the reading is still unestablished.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createWorkstream } from '../server/repos/register.ts';
import { planReady } from '../server/domain/planReady.ts';
import type { PlanReading } from '../server/services/goals/plan.ts';

describe('planReadyFacts reads the accepted plan\'s members from the reading\'s demand', () => {
  let projectId = '';
  let goalId = '';

  beforeEach(async () => {
    ({ project: { id: projectId } } = await freshProject());
    goalId = (await createWorkstream({ projectId, title: 'Collect $10,000 in 30 days', intent: 'Collect $10,000 in 30 days', purpose: 'REVENUE_DIRECT', createdByUserId: null })).id;
  });

  const spread = (p50: number) => ({ p10: p50 * 0.7, p50, p90: p50 * 1.3 });
  const estimate = (id: string, title: string, justified: boolean) => ({
    opportunityId: id, title, repeatable: true,
    contacted: spread(400), interested: spread(20), deals: spread(4), revenue: spread(7000), spend: spread(200), days: spread(16), price: spread(1500), respond: spread(0.05), close: spread(0.2),
    capitalAtStart: 0, justified, unestablished: justified ? [] : ['reply rate', 'close rate'], refused: null,
  });

  /** Accepted on the MEASURED_RECORD path: the chosen strategy's openings, beside a portfolio whose best is another combination. */
  function reading(accepted: string[], demand: ReturnType<typeof estimate>[]): PlanReading {
    return {
      goalId,
      verdict: 'RECOMMENDABLE',
      summary: 'Accepted on the record of finished plans.',
      acceptance: {
        status: 'ACCEPTED',
        required: 0.9,
        probability: { value: 0.93, lowerBound: 0.91, basis: 'MEASURED_RECORD', sample: 40, note: 'cohort' },
        accepted: { label: 'Dental audits + agency referrals', opportunityIds: accepted },
        candidate: null,
        shortfalls: [],
        sentence: 'Accepted: every link established.',
      },
      portfolio: {
        basis: 'PROBABILITY',
        worlds: 2000,
        best: { members: [{ opportunityId: 'opp_best', title: 'Unproven cold offer', share: 1 }], reach: 0.94, settledP10: 10400, settledP50: 13800, settledP90: 17500, capitalShort: 0, overSpend: 0 },
        alternatives: [],
        demand,
        limits: { target: 10000, deadlineDays: 30, startingCapital: 3000, perArrangement: null, spendCeiling: null, contactsPerDay: { value: 100, low: 80, high: 120, source: 'workspace' }, correlation: 0.3 },
        missing: [],
        searched: 4,
      },
      sales: [],
      nextTest: null,
      target: { metric: 'COLLECTED_REVENUE', metricLabel: 'collected revenue', currency: 'USD', projectId, targetCents: 1_000_000, achievedCents: 0, remainingCents: 1_000_000, achieved: false, daysLeft: 30, capitalCeilingCents: 300_000 },
    } as unknown as PlanReading;
  }

  it('judges the accepted openings on the evidence the reading holds for them, not the portfolio best\'s', async () => {
    const { planReadyFacts } = await import('../server/services/goals/planReady.ts');
    const facts = await planReadyFacts(goalId, reading(['opp_1', 'opp_2'], [estimate('opp_1', 'Dental audits', true), estimate('opp_2', 'Agency referrals', true), estimate('opp_best', 'Unproven cold offer', false)]));
    expect(facts.members.map((m) => m.opportunityId)).toEqual(['opp_1', 'opp_2']);
    expect(facts.members.map((m) => m.title)).toEqual(['Dental audits', 'Agency referrals']);
    expect(facts.members.every((m) => m.justified)).toBe(true);
    expect(planReady(facts).conditions.EVIDENCE_FOR_ASSUMPTIONS).toBeNull();
  });

  it('still holds an accepted opening with no justified estimate in the reading unestablished', async () => {
    const { planReadyFacts } = await import('../server/services/goals/planReady.ts');
    const facts = await planReadyFacts(goalId, reading(['opp_1', 'opp_missing'], [estimate('opp_1', 'Dental audits', true), estimate('opp_best', 'Unproven cold offer', false)]));
    expect(facts.members.map((m) => m.opportunityId)).toEqual(['opp_1', 'opp_missing']);
    const missing = facts.members.find((m) => m.opportunityId === 'opp_missing')!;
    expect(missing.justified).toBe(false);
    expect(missing.unestablished).toEqual(['no demand estimate']);
    expect(planReady(facts).conditions.EVIDENCE_FOR_ASSUMPTIONS).toMatch(/no demand estimate/);
    expect(planReady(facts).ready).toBe(false);

    const unjustified = await planReadyFacts(goalId, reading(['opp_1', 'opp_best'], [estimate('opp_1', 'Dental audits', true), estimate('opp_best', 'Unproven cold offer', false)]));
    expect(planReady(unjustified).conditions.EVIDENCE_FOR_ASSUMPTIONS).toMatch(/Unproven cold offer: reply rate/);
  });
});
