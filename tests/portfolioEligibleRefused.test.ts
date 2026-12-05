/**
 * Glass ball 2 (2026-12-05): the engine's eligible search excludes an opening the allocation of the same pass refused
 * ("no tranche has positive pessimistic value"), so the priced combination a plan holds never counts it. Production
 * wst_5e3a85b8, wst_2e937999 and wst_a5329340 each held a refused leg and wrote sale, delivery and collection steps for it.
 */
import { describe, expect, it } from 'vitest';
import { evaluateGoalPortfolio } from '../server/services/goals/portfolio.ts';
import { allocatorExcluded } from '../server/services/goals/allocationReading.ts';
import type { ModelInput, ModelledOpportunity } from '../server/services/cash/goalScenario.ts';

const fixed = (value: number): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: null, note: '' });
const range = (low: number, high: number): ModelInput => ({ value: null, low, high, provenance: 'EVIDENCE', source: null, note: '' });

/** A repeatable opening of ten deals; its net per deal is the price less a direct cost. */
function opening(id: string, price: ModelInput, cost: number): ModelledOpportunity {
  return {
    opportunity: { id, title: `Opening ${id}`, projectId: 'prj_test' } as ModelledOpportunity['opportunity'],
    index: 1,
    tier: 'QUALIFIED',
    repeatable: true,
    price,
    capital: fixed(0),
    hours: fixed(1),
    daysToCash: fixed(5),
    close: fixed(0.5),
    respond: fixed(0.5),
    directCost: fixed(cost),
    volume: fixed(10),
    agreed: false,
    agreedValue: 0,
    agreedDeals: 0,
    fulfilledBy: null,
    competitiveAward: false,
  };
}

describe('evaluateGoalPortfolio: an opening the allocation refuses is not eligible for the priced search', () => {
  const read = () =>
    evaluateGoalPortfolio({ remaining: 10_000, daysLeft: 24, capitalCeiling: 3000, beforeProof: 375, perWeek: 750, resources: null, worlds: 300, seed: 3, openings: [opening('cop_good', fixed(2_000), 0), opening('cop_loss', range(500, 3_000), 1_000)] });

  it('the allocation of the same pass refuses the loss-making opening', () => {
    expect([...allocatorExcluded(read())]).toEqual(['cop_loss']);
  });

  it('the best combination still counts it, and the priced combination the plan holds does not', () => {
    const p = read();
    expect(p.best!.members.map((m) => m.opportunityId).sort()).toEqual(['cop_good', 'cop_loss']);
    expect(p.pricedBest).not.toBeNull();
    expect(p.pricedBest!.members.map((m) => m.opportunityId)).toEqual(['cop_good']);
  });
});
