/**
 * Glass ball 2 (2026-12-05): a plan's combination counted a leg the allocator excluded.
 *
 * The one-unit-at-a-time allocation over the plan's openings marked production opening cop_257f5b63 "no tranche has
 * positive pessimistic value", yet the quant portfolio's combination still counted it, and `judgeAcceptance`'s
 * `brokenIn` never read the allocator's exclusions. A member the allocator excluded on value is now broken in the
 * combination: a qualified strategy is held over it, and without one the combination states no reach and cannot be
 * accepted or constructed on it.
 */
import { describe, expect, it } from 'vitest';
import { allocate, NO_POSITIVE_TRANCHE } from '../server/services/quant/allocation.ts';
import { allocationSummary, allocatorExcluded } from '../server/services/goals/allocationReading.ts';
import { judgeAcceptance, legsOf, type StrategyReading } from '../server/services/goals/plan.ts';
import type { PathwayReading } from '../server/services/goals/pathways.ts';
import type { GoalPortfolio } from '../server/services/goals/portfolio.ts';

const EXCLUDED = 'cop_257f5b63';
const KEPT = 'cop_kept';

const portfolio = (ids: string[], notRun: Array<{ id: string; limitedBy: string }>, basis: GoalPortfolio['basis'] = 'COVERAGE'): GoalPortfolio => ({
  basis,
  worlds: 2_000,
  best: { members: ids.map((id) => ({ opportunityId: id, title: id, share: 1 })), reach: 0.95, settledP10: 5_000, settledP50: 7_000, settledP90: 9_000, capitalShort: 0, overSpend: 0 },
  alternatives: [],
  demand: [],
  limits: { target: 5_000, deadlineDays: 30, startingCapital: 0, perArrangement: 0, spendCeiling: 0, contactsPerDay: { value: null, low: 10, high: 60, source: 'swept' }, correlation: 0.5 },
  missing: [],
  searched: 1,
  allocation: { preferred: 'SINGLE', levels: [{ id: KEPT, level: 1 }], notRun },
});

const qualified: StrategyReading = {
  key: 'only_kept',
  label: 'Only: the kept opening',
  verdict: 'NEEDS_EVIDENCE',
  opportunityIds: [KEPT],
  links: [],
  constraintsFailed: [],
  sweep: { goalMetShare: 1, settledP50: 6_000, settledP90: 6_000, infeasibleShare: 0, probabilistic: false },
  conservativeSettled: 6_000,
  chainComplete: true,
  nextTest: null,
};

const considered = [
  { opportunityId: KEPT, missing: [] as never[] },
  { opportunityId: EXCLUDED, missing: [] as never[] },
];

describe('the allocator states its exclusion in the reading the plan carries', () => {
  it('marks an opening with no positive pessimistic tranche, and the summary carries it as not run', () => {
    const tranche = { units: 1, capitalPerUnit: 0, ownerHoursPerUnit: 0, daysToCash: 5 };
    const result = allocate({
      opportunities: [
        { id: KEPT, title: 'kept', tranches: [{ ...tranche, netPerUnit: { low: 3_000, high: 4_000 } }] },
        { id: EXCLUDED, title: 'excluded', tranches: [{ ...tranche, netPerUnit: { low: -200, high: 900 } }] },
      ],
      target: 5_000,
      horizonDays: 30,
      startingCapital: 10_000,
      ownerHours: null,
    });
    expect(result.allocations.find((a) => a.id === EXCLUDED)?.limitedBy).toBe(NO_POSITIVE_TRANCHE);
    const summary = allocationSummary({ result, unmodelled: [], unit: 'MAJOR' });
    expect([...allocatorExcluded({ allocation: summary })]).toEqual([EXCLUDED]);
  });
  it('excludes nothing without an allocation, and nothing a stronger use merely outranked', () => {
    expect(allocatorExcluded(null).size).toBe(0);
    expect(allocatorExcluded({ allocation: null }).size).toBe(0);
    expect(allocatorExcluded({ allocation: { notRun: [{ id: EXCLUDED, limitedBy: 'a stronger use of the shared resources exists' }] } }).size).toBe(0);
  });
});

describe('judgeAcceptance: a combination member the allocator excluded is broken', () => {
  it('holds the qualified strategy, not the combination that counts the excluded leg', () => {
    const a = judgeAcceptance({ achieved: false, chosen: qualified, portfolio: portfolio([KEPT, EXCLUDED], [{ id: EXCLUDED, limitedBy: NO_POSITIVE_TRANCHE }]), measuredChance: null, considered });
    expect(a.candidate?.source).toBe('STRATEGY');
    expect(a.candidate?.opportunityIds).toEqual([KEPT]);
  });

  /*
   * Production wst_5e3a85b8 (2026-12-05T06:5xZ, after #1627): without a qualified strategy the combination was still
   * held, refused leg and all, and the plan wrote sale, delivery and collection steps for cop_257f5b63. A refused leg is
   * now ineligible for the held combination exactly as an unpriced one is: the plan holds no combination counting it.
   */
  it('without a qualified strategy, holds no combination that counts the refused leg', () => {
    const a = judgeAcceptance({
      achieved: false,
      chosen: { ...qualified, chainComplete: false },
      portfolio: portfolio([KEPT, EXCLUDED], [{ id: EXCLUDED, limitedBy: NO_POSITIVE_TRANCHE }]),
      measuredChance: null,
      considered,
    });
    expect(a.candidate).toMatchObject({ source: 'STRATEGY', opportunityIds: [KEPT], label: 'Only: the kept opening' });
    expect(a.status).toBe('CANDIDATE_ONLY');
    expect(a.verdict).toBe('IMPROVEMENT_REQUIRED');
    expect(a.shortfalls).toContain(`the best combination counts legs, which the plan does not hold, the allocator refused to run: ${EXCLUDED}: excluded by the allocator (${NO_POSITIVE_TRANCHE})`);
    expect(a.shortfalls.join(' ')).toMatch(/coverage of assumed inputs/);
  });

  it('holds the engine\'s eligible combination when the best one counts the refused leg', () => {
    const eligible = { members: [{ opportunityId: KEPT, title: KEPT, share: 1 }], reach: 0.6, settledP10: 2_000, settledP50: 4_000, settledP90: 6_000, capitalShort: 0, overSpend: 0 };
    const a = judgeAcceptance({
      achieved: false,
      chosen: { ...qualified, chainComplete: false },
      portfolio: { ...portfolio([KEPT, EXCLUDED], [{ id: EXCLUDED, limitedBy: NO_POSITIVE_TRANCHE }]), pricedBest: eligible },
      measuredChance: null,
      considered,
    });
    expect(a.candidate).toMatchObject({ source: 'QUANT_PORTFOLIO', opportunityIds: [KEPT], reach: 0.6 });
    expect(a.candidate?.unsupported ?? []).not.toContain(EXCLUDED);
    expect(a.status).toBe('CANDIDATE_ONLY');
    expect(a.verdict).toBe('IMPROVEMENT_REQUIRED');
  });

  it('names the exclusion as the evidenced combination\'s shortfall', () => {
    const a = judgeAcceptance({
      achieved: false,
      chosen: { ...qualified, chainComplete: false },
      portfolio: portfolio([KEPT, EXCLUDED], [{ id: EXCLUDED, limitedBy: NO_POSITIVE_TRANCHE }], 'PROBABILITY'),
      measuredChance: null,
      considered,
    });
    expect(a.status).not.toBe('ACCEPTED');
    expect(a.shortfalls.join(' ')).toContain(`${EXCLUDED}: excluded by the allocator (${NO_POSITIVE_TRANCHE})`);
  });

  it('leaves a combination whose members the allocator did not exclude as it was', () => {
    const a = judgeAcceptance({
      achieved: false,
      chosen: qualified,
      portfolio: portfolio([KEPT, EXCLUDED], [{ id: EXCLUDED, limitedBy: 'a stronger use of the shared resources exists' }]),
      measuredChance: null,
      considered,
    });
    expect(a.candidate?.source).toBe('QUANT_PORTFOLIO');
    expect(a.candidate?.reach).toBe(0.95);
  });
});

/*
 * Production wst_a5329340d2314da7b898 (plan read 2026-12-05T04:17Z): the candidate was the priced combination the
 * plan held (QUANT_PORTFOLIO, judged on its own COVERAGE basis because the best combination counted an unpriced member),
 * and the allocation of the same pass listed cop_257f5b63 "no tranche has positive pessimistic value". The exclusion
 * reached `unsupported`, but no shortfall named it — it lived only in the chain-incomplete branch, which a coverage
 * reading never reaches — and `legs[]` read the excluded leg "lacks nothing, supported".
 */
describe('production shape: the priced QUANT_PORTFOLIO candidate on coverage, with the allocation of the same pass', () => {
  const UNPRICED = 'cop_unpriced';
  const OTHER = 'cop_aa5ab4c3';
  const tranche = { units: 1, capitalPerUnit: 0, ownerHoursPerUnit: 0, daysToCash: 5 };
  const result = allocate({
    opportunities: [
      { id: OTHER, title: 'other', tranches: [{ ...tranche, netPerUnit: { low: 3_000, high: 4_000 } }] },
      { id: EXCLUDED, title: 'excluded', tranches: [{ ...tranche, netPerUnit: { low: -200, high: 900 } }] },
    ],
    target: 5_000,
    horizonDays: 30,
    startingCapital: 10_000,
    ownerHours: null,
  });
  const allocation = allocationSummary({ result, unmodelled: [], unit: 'MAJOR' });
  const member = (id: string) => ({ opportunityId: id, title: id, share: 1 });
  const priced = { members: [member(OTHER), member(EXCLUDED)], reach: 0.998, settledP10: 1, settledP50: 4_750, settledP90: 9_000, capitalShort: 0, overSpend: 0 };
  const held: GoalPortfolio = {
    ...portfolio([UNPRICED, OTHER, EXCLUDED], []),
    demand: [{ opportunityId: UNPRICED, title: UNPRICED, unestablished: ['price'], justified: false } as unknown as GoalPortfolio['demand'][number]],
    pricedBest: priced,
    pricedBasis: 'COVERAGE',
    pricedAssurance: { status: 'RANGE', claimsAtLeast90: false, range: null, coverage: 0.998, validationProblems: [], tailSettledP10: null, sample: null, reason: 'samples are not evidence-backed' } as unknown as GoalPortfolio['pricedAssurance'],
    allocation,
  };
  const pathways = {
    portfolio: { leading: null },
    pathways: [
      { opportunityId: OTHER, title: 'Community Card Ad Slot Resale', gaps: ['NO_CHANNEL', 'NO_SUPPLIER'], permissionsMissing: [] },
      { opportunityId: EXCLUDED, title: 'CCR Preparation Resale', gaps: [], permissionsMissing: ['CONTACT_BUYER'] },
    ],
  } as unknown as PathwayReading;
  const read = () =>
    judgeAcceptance({
      achieved: false,
      chosen: null,
      portfolio: held,
      measuredChance: null,
      considered: [UNPRICED, OTHER, EXCLUDED].map((opportunityId) => ({ opportunityId, missing: [] as never[] })),
      pathways,
      required: null,
    });

  it('the allocation of the same pass excludes the leg', () => {
    expect([...allocatorExcluded(held)]).toEqual([EXCLUDED]);
  });

  it('a qualified strategy that itself counts the refused leg is named as the plan counting it', () => {
    const counting = { ...qualified, opportunityIds: [KEPT, EXCLUDED] };
    const a = judgeAcceptance({ achieved: false, chosen: counting, portfolio: portfolio([KEPT, EXCLUDED], [{ id: EXCLUDED, limitedBy: NO_POSITIVE_TRANCHE }]), measuredChance: null, considered });
    expect(a.candidate?.opportunityIds).toContain(EXCLUDED);
    expect(a.candidate?.unsupported).toContain(EXCLUDED);
    expect(a.candidate?.reach).toBeNull();
    expect(a.shortfalls.join(' ')).toContain(`the plan counts legs the allocator refused to run: ${EXCLUDED}: excluded by the allocator (${NO_POSITIVE_TRANCHE})`);
    expect(a.status).not.toBe('ACCEPTED');
  });

  it('a priced combination read before the engine excluded the leg is not held, and nothing counts the leg', () => {
    const a = read();
    // The engine's priced combination counts the refused leg (read before the engine excluded it), so nothing is held.
    expect(a.candidate).toBeNull();
    expect(a.status).toBe('NO_CANDIDATE');
    expect(a.verdict).toBe('IMPROVEMENT_REQUIRED');
    expect(a.shortfalls).toContain(`the best combination counts legs, which the plan does not hold, the allocator refused to run: ${EXCLUDED}: excluded by the allocator (${NO_POSITIVE_TRANCHE})`);
  });

  it('every leg reading of the plan reads the exclusion (legsOf)', () => {
    const legs = legsOf([OTHER, EXCLUDED], pathways.pathways, held);
    expect(legs?.find((l) => l.opportunityId === EXCLUDED)).toMatchObject({ supported: false, lacks: ['POSITIVE_VALUE'], permissions: ['CONTACT_BUYER'] });
    expect(legsOf([EXCLUDED], pathways.pathways, { demand: [] })?.[0]?.supported).toBe(true);
  });
});
