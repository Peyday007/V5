/**
 * Invariant 39 in plan acceptance (glass ball 1, 2026-12-04): an unknown price never stands between a plan and the
 * priced combination it holds.
 *
 * Production: four goal plans stayed NEEDS_EVIDENCE across every reading with "the best combination counts money from
 * cop_…, whose price nobody has established". The optimizer ranked a combination counting an unpriced opening first,
 * read its assurance and challenge on that combination only, and the plan blocked on the price, while the priced
 * combination it held as its candidate was never judged. The priced search now carries its own assurance, and the
 * plan judges the priced candidate on it.
 */
import { describe, expect, it } from 'vitest';
import { evaluateGoalPortfolio, type GoalPortfolio } from '../server/services/goals/portfolio.ts';
import { judgeAcceptance, type StrategyReading } from '../server/services/goals/plan.ts';
import type { ModelInput, ModelledOpportunity } from '../server/services/cash/goalScenario.ts';

const swept = (low: number, high: number): ModelInput => ({ value: null, low, high, provenance: 'UNKNOWN', source: null, note: '' });
const fixed = (value: number): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: null, note: '' });

function opening(id: string, index: number, over: Partial<ModelledOpportunity>): ModelledOpportunity {
  return {
    opportunity: { id, title: `Opening ${id}` } as ModelledOpportunity['opportunity'],
    index,
    tier: 'QUALIFIED',
    repeatable: true,
    price: fixed(400),
    capital: fixed(0),
    hours: fixed(0),
    daysToCash: fixed(7),
    close: swept(0.05, 0.25),
    respond: swept(0.005, 0.03),
    directCost: fixed(20),
    volume: swept(20, 300),
    agreed: false,
    agreedValue: 0,
    agreedDeals: 0,
    fulfilledBy: null,
    competitiveAward: false,
    ...over,
  };
}

const LIMITS = { remaining: 10_000, daysLeft: 30, capitalCeiling: 3000, beforeProof: 375, perWeek: 750, resources: '', measuredCapacity: { perDay: 945, accounts: 13 } };
const priced = opening('cop_priced', 1, {});
// Its price is unknown, swept across a range whose centre would carry the target on its own.
const unpriced = opening('cop_unpriced', 2, { price: swept(2000, 9000) });

describe('the priced combination a plan holds is judged on its own assurance', () => {
  it('the portfolio carries the priced search’s assurance for pricedBest when best counts an unpriced member', () => {
    const p = evaluateGoalPortfolio({ ...LIMITS, openings: [priced, unpriced], worlds: 600, seed: 7 });
    const ids = (c: { members: { opportunityId: string }[] } | null | undefined) => (c?.members ?? []).map((m) => m.opportunityId);
    // The search still ranks the unpriced member first: every reader of `best` is unchanged.
    expect(ids(p.best)).toContain('cop_unpriced');
    expect(ids(p.pricedBest)).toEqual(['cop_priced']);
    expect(p.pricedAssurance).toBeTruthy();
  });

  it('carries none when the best combination is already priced', () => {
    const p = evaluateGoalPortfolio({ ...LIMITS, openings: [priced], worlds: 600, seed: 7 });
    expect(p.pricedAssurance).toBeUndefined();
  });

  const strategy: StrategyReading = {
    key: 'only_o1', label: 'Priced', verdict: 'RECOMMENDABLE', opportunityIds: ['cop_priced'], links: [], constraintsFailed: [],
    sweep: { goalMetShare: 0.2, settledP50: 3000, settledP90: 6000, infeasibleShare: 0, probabilistic: false },
    conservativeSettled: 3000, chainComplete: false, nextTest: null,
  };
  const portfolio = (pricedAssurance: unknown): GoalPortfolio =>
    ({
      basis: 'COVERAGE',
      worlds: 400,
      best: { members: [{ opportunityId: 'cop_priced', title: 'Priced', share: 1 }, { opportunityId: 'cop_unpriced', title: 'Unpriced', share: 1 }], reach: 1, settledP10: 6000, settledP50: 12_000, settledP90: 15_000, capitalShort: 0, overSpend: 0 },
      pricedBest: { members: [{ opportunityId: 'cop_priced', title: 'Priced', share: 1 }], reach: 0.95, settledP10: 9000, settledP50: 11_000, settledP90: 13_000, capitalShort: 0, overSpend: 0 },
      ...(pricedAssurance ? { pricedAssurance } : {}),
      alternatives: [],
      demand: [
        { opportunityId: 'cop_priced', title: 'Priced', unestablished: [], justified: true },
        { opportunityId: 'cop_unpriced', title: 'Unpriced', unestablished: ['price'], justified: false },
      ],
      limits: { target: 10_000, deadlineDays: 30, startingCapital: 0, perArrangement: null, spendCeiling: null, contactsPerDay: { value: 60, low: 60, high: 60, source: 'measured' }, correlation: 0.5 },
      missing: [],
      searched: 3,
    }) as unknown as GoalPortfolio;
  const considered = [
    { opportunityId: 'cop_priced', missing: [] },
    { opportunityId: 'cop_unpriced', missing: [] },
  ];

  it('without the priced assurance the plan can only name the unknown price (the production stall)', () => {
    const a = judgeAcceptance({ achieved: false, chosen: strategy, portfolio: portfolio(null), measuredChance: null, considered });
    expect(a.candidate?.opportunityIds).toEqual(['cop_priced']);
    expect(a.shortfalls.join(' ')).toMatch(/cop_unpriced, whose price nobody has established/);
  });

  it('with it, the priced candidate is judged on its own evidence and the unknown price no longer blocks it', () => {
    const assurance = { status: 'RANGE', claimsAtLeast90: false, reason: 'priced search', range: { low: 0.8, high: 0.99 }, researchNeeds: [], parameterInterval: { low: 0.8, high: 0.99, p50: 0.95, basis: 'EVIDENCE', draws: 50 } };
    const a = judgeAcceptance({ achieved: false, chosen: strategy, portfolio: portfolio(assurance), measuredChance: null, considered });
    expect(a.candidate?.opportunityIds).toEqual(['cop_priced']);
    expect(a.shortfalls.join(' ')).not.toMatch(/whose price nobody has established/);
    // What now stands between it and acceptance is its own evidence: the priced search's interval, not a price nobody set.
    expect(a.shortfalls.join(' ')).toMatch(/5th–95th percentile of 80%–99%/);
  });
});
