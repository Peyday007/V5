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
import { committeeInputOf, reviewRole } from '../server/services/goals/committee.ts';
import { optimizePortfolio, type Activity, type PortfolioProblem } from '../server/services/quant/portfolio.ts';
import { challengePlan } from '../server/services/quant/challenge.ts';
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
    // Read on the very combination `pricedBest` names, on the same worlds: its coverage is that combination's reach.
    expect(p.pricedAssurance!.coverage).toBeCloseTo(p.pricedBest!.reach, 6);
    expect(p.pricedBasis).toBeDefined();
  });

  it('the priced combination is challenged as it would be alone: an unpriced combination ranked above it never lowers its review', () => {
    const held = evaluateGoalPortfolio({ ...LIMITS, openings: [priced, unpriced], worlds: 600, seed: 7 });
    const alone = evaluateGoalPortfolio({ ...LIMITS, openings: [priced], worlds: 600, seed: 7 });
    type Challenged = { challenge?: { action: { decisionImpact: number }; scrutiny?: unknown } };
    const heldChallenge = (held.pricedAssurance as Challenged | null | undefined)?.challenge;
    const aloneChallenge = (alone.assurance as Challenged | null | undefined)?.challenge;
    expect(heldChallenge).toBeTruthy();
    expect(heldChallenge!.action.decisionImpact).toBeCloseTo(aloneChallenge!.action.decisionImpact, 6);
    expect(heldChallenge!.action.decisionImpact).toBeGreaterThan(0);
    expect(heldChallenge!.scrutiny).toEqual(aloneChallenge!.scrutiny);
  });

  it('on the greedy path the held eligible combination is challenged against the runner-up an eligible-only search finds', () => {
    // 13 priced activities (over the exhaustive limit of 12, so both runs are greedy) and one unpriced one that dominates.
    const priced13: Activity[] = Array.from({ length: 13 }, (_, i) => ({
      key: `p${i}`, label: `p${i}`, cash: [5 + i * 3, 20 + i * 5, 40 + i * 6], days: [2, 4, 6], justified: true, capital: 1, evidence: { sampleSize: 30 },
    }));
    const u: Activity = { key: 'u', label: 'u', cash: [900], days: [1], justified: false, capital: 1 };
    const base: Omit<PortfolioProblem, 'activities'> = { target: 220, deadlineDays: 10, startingCapital: 100, worlds: 400, seed: 5 } as Omit<PortfolioProblem, 'activities'>;
    const mixed = optimizePortfolio({ ...base, activities: [...priced13, u], eligible: (k) => k !== 'u' });
    const alone = optimizePortfolio({ ...base, activities: priced13 });
    expect(mixed.best!.keys).toContain('u');
    expect([...mixed.bestEligible!.keys].sort()).toEqual([...alone.best!.keys].sort());
    expect(mixed.bestEligible!.keys.length).toBeGreaterThan(1);
    const heldAction = mixed.eligibleAssurance!.challenge!.action;
    const aloneAction = alone.assurance!.challenge!.action;
    expect(heldAction.decisionImpact).toBeCloseTo(aloneAction.decisionImpact, 6);
  });

  it('a combination read twice is not its own runner-up', () => {
    // On the greedy path a single is read among the singles and again as the search's first step: two readings of one
    // combination. Its twin is not a competing plan, so the decision impact is read against the next distinct one.
    const act = (key: string, cash: number[]): Activity => ({ key, label: key, cash, days: cash.map(() => 2), justified: true, capital: 1, evidence: { sampleSize: 30 } });
    const problem: PortfolioProblem = { target: 120, deadlineDays: 10, startingCapital: 100, worlds: 400, seed: 3, activities: [act('a', [100, 150, 200]), act('b', [10, 20, 30])] } as PortfolioProblem;
    const r = optimizePortfolio({ ...problem, challenge: false });
    const best = r.best!;
    const distinct = r.ranked.find((one) => one.feasible && [...one.keys].sort().join('|') !== [...best.keys].sort().join('|'))!;
    expect(best.reach - distinct.reach).toBeGreaterThan(0);
    const withTwin = { ...r, ranked: [best, { ...best }, ...r.ranked.filter((one) => one !== best)] };
    const summary = challengePlan(problem, withTwin);
    expect(summary.action.decisionImpact).toBeCloseTo(best.reach - distinct.reach, 6);
  });

  it('on the greedy path (more openings than the exhaustive limit) the priced assurance is still read on pricedBest', () => {
    const many = Array.from({ length: 14 }, (_, i) => opening(`cop_p${i}`, i + 1, { price: fixed(200 + i * 25) }));
    const p = evaluateGoalPortfolio({ ...LIMITS, openings: [...many, opening('cop_unpriced', 99, { price: swept(20_000, 90_000) })], worlds: 300, seed: 11 });
    const ids = (c: { members: { opportunityId: string }[] } | null | undefined) => (c?.members ?? []).map((m) => m.opportunityId);
    if (!ids(p.best).includes('cop_unpriced')) return expect(p.pricedAssurance).toBeUndefined();
    expect(ids(p.pricedBest)).not.toContain('cop_unpriced');
    expect(p.pricedAssurance!.coverage).toBeCloseTo(p.pricedBest!.reach, 6);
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
  const portfolio = (
    pricedAssurance: unknown,
    over: { pricedBasis?: 'PROBABILITY' | 'COVERAGE'; assurance?: unknown; pricedJustified?: boolean; pricedBest?: 'absent' } = {},
  ): GoalPortfolio =>
    ({
      basis: 'COVERAGE',
      worlds: 400,
      ...(over.assurance ? { assurance: over.assurance } : {}),
      best: { members: [{ opportunityId: 'cop_priced', title: 'Priced', share: 1 }, { opportunityId: 'cop_unpriced', title: 'Unpriced', share: 1 }], reach: 1, settledP10: 6000, settledP50: 12_000, settledP90: 15_000, capitalShort: 0, overSpend: 0 },
      ...(over.pricedBest === 'absent' ? {} : { pricedBest: PRICED_BEST }),
      ...(pricedAssurance ? { pricedAssurance, pricedBasis: over.pricedBasis ?? 'PROBABILITY' } : {}),
      alternatives: over.pricedBest === 'absent' ? [PRICED_BEST] : [],
      demand: [
        {
          opportunityId: 'cop_priced', title: 'Priced', unestablished: over.pricedJustified === false ? ['close rate'] : [], justified: over.pricedJustified !== false,
          deals: { p10: 25, p50: 30, p90: 40 }, price: { value: 400, low: 400, high: 400, provenance: 'EVIDENCE' }, capitalAtStart: 0,
        },
        { opportunityId: 'cop_unpriced', title: 'Unpriced', unestablished: ['price'], justified: false, deals: { p10: 1, p50: 2, p90: 3 }, price: { value: null, low: 2000, high: 9000, provenance: 'UNKNOWN' }, capitalAtStart: 0 },
      ],
      limits: { target: 10_000, deadlineDays: 30, startingCapital: 0, perArrangement: null, spendCeiling: null, contactsPerDay: { value: 60, low: 60, high: 60, source: 'measured' }, correlation: 0.5 },
      missing: [],
      searched: 3,
    }) as unknown as GoalPortfolio;
  const PRICED_BEST = { members: [{ opportunityId: 'cop_priced', title: 'Priced', share: 1 }], reach: 0.95, settledP10: 9000, settledP50: 11_000, settledP90: 13_000, capitalShort: 0, overSpend: 0 };
  const strong = { status: 'CALIBRATED', claimsAtLeast90: true, reason: 'priced search', coverage: 0.95, range: { low: 0.92, high: 0.99 }, researchNeeds: [], sample: { events: 200 } };
  const weak = { status: 'RANGE', claimsAtLeast90: false, reason: 'priced search', coverage: 0.95, range: { low: 0.8, high: 0.99 }, researchNeeds: [], parameterInterval: { low: 0.8, high: 0.99, p50: 0.95, basis: 'EVIDENCE', draws: 50 } };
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
    // `best`'s own assurance claims 90%: the priced candidate is never judged on it.
    const a = judgeAcceptance({ achieved: false, chosen: strategy, portfolio: portfolio(weak, { assurance: strong }), measuredChance: null, considered });
    expect(a.status).not.toBe('ACCEPTED');
    expect(a.candidate?.opportunityIds).toEqual(['cop_priced']);
    expect(a.shortfalls.join(' ')).not.toMatch(/whose price nobody has established/);
    // What now stands between it and acceptance is its own evidence: the priced search's interval, not a price nobody set.
    expect(a.shortfalls.join(' ')).toMatch(/5th–95th percentile of 80%–99%/);
  });

  it('a priced candidate whose own assurance claims 90% is accepted, and the committee reads its basis, not best\'s coverage', () => {
    const p = portfolio(strong);
    const a = judgeAcceptance({ achieved: false, chosen: strategy, portfolio: p, measuredChance: null, considered });
    expect(a.status).toBe('ACCEPTED');
    expect(a.accepted?.opportunityIds).toEqual(['cop_priced']);
    expect(a.candidate?.reachBasis).toBe('PROBABILITY');
    const input = committeeInputOf({ goalId: 'wst_t', target: { metricLabel: 'revenue', remainingCents: 1_000_000, daysLeft: 30, capitalCeilingCents: null, currency: 'USD' }, acceptance: a, portfolio: p, pathways: null, objective: null } as unknown as Parameters<typeof committeeInputOf>[0]);
    expect(input.claims.portfolioBasis).toBe('PROBABILITY');
    const quant = reviewRole('QUANT', input);
    expect(quant.defects.filter((d) => d.fact === 'probability')).toEqual([]);
  });

  it('a REVISE from the priced combination\'s own model challenge reaches the committee, named as its source', () => {
    const revised = { ...strong, challenge: { modelChallenge: { required: true, verdict: 'REVISE', due: false } } };
    const p = portfolio(revised);
    const a = judgeAcceptance({ achieved: false, chosen: strategy, portfolio: p, measuredChance: null, considered });
    const input = committeeInputOf({ goalId: 'wst_t', target: { metricLabel: 'revenue', remainingCents: 1_000_000, daysLeft: 30, capitalCeilingCents: null, currency: 'USD' }, acceptance: a, portfolio: p, pathways: null, objective: null } as unknown as Parameters<typeof committeeInputOf>[0]);
    expect(input.claims.modelChallenge?.verdict).toBe('REVISE');
    const skeptic = reviewRole('SKEPTIC', input);
    expect(skeptic.defects.some((d) => d.evidenceRef === 'portfolio.pricedAssurance.challenge.modelChallenge')).toBe(true);
  });

  it('an unjustified held member leaves the priced candidate at coverage, named as the held combination', () => {
    const a = judgeAcceptance({ achieved: false, chosen: strategy, portfolio: portfolio(strong, { pricedBasis: 'COVERAGE', pricedJustified: false }), measuredChance: null, considered });
    expect(a.status).not.toBe('ACCEPTED');
    expect(a.shortfalls.join(' ')).toMatch(/the priced combination the plan holds reaches the target in 95% of worlds, which is coverage/);
    expect(a.shortfalls.join(' ')).toMatch(/close rate not established/);
  });

  it('a missing link on the held combination blocks acceptance', () => {
    const a = judgeAcceptance({ achieved: false, chosen: strategy, portfolio: portfolio(strong), measuredChance: null, considered: [{ opportunityId: 'cop_priced', missing: ['REACHABLE_BUYER'] }, { opportunityId: 'cop_unpriced', missing: [] }] });
    expect(a.status).not.toBe('ACCEPTED');
    expect(a.shortfalls.join(' ')).toMatch(/chain is incomplete: cop_priced/);
  });

  it('an unsupported leg on the held combination blocks acceptance', () => {
    const pathways = { portfolio: { leading: null }, pathways: [] } as unknown as Parameters<typeof judgeAcceptance>[0]['pathways'];
    const a = judgeAcceptance({ achieved: false, chosen: strategy, portfolio: portfolio(strong), measuredChance: null, considered, pathways });
    expect(a.status).not.toBe('ACCEPTED');
    expect(a.shortfalls.join(' ')).toMatch(/legs that cannot be executed yet/);
  });

  it('an assurance is never read for a combination it was not computed on (a portfolio without pricedBest)', () => {
    const a = judgeAcceptance({ achieved: false, chosen: strategy, portfolio: portfolio(strong, { pricedBest: 'absent' }), measuredChance: null, considered });
    expect(a.status).not.toBe('ACCEPTED');
    expect(a.shortfalls.join(' ')).toMatch(/whose price nobody has established/);
  });
});
