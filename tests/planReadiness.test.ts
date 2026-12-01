/**
 * "When will Brain be ready to produce good, actionable plans that satisfy my requirements?" (owner, 2026-12-01).
 * `planReadiness` answers it against the recorded criteria only: the planner by COMPLETION-SPEC §4 (public + hidden,
 * independently evaluated), the current plan by §2/§3b and the goal contract — never the 90% financial verdict, never
 * an invented target, budget, probability or deadline — and forecasts the strongest candidates' decisive research,
 * not every question on every opening.
 */
import { describe, expect, it } from 'vitest';
import { planReadiness, type ReadinessInput } from '../server/domain/planningCycle.ts';

const LINK: Record<string, string> = { payer: 'REACHABLE_BUYER', access: 'REACHABLE_BUYER', buyingEvidence: 'CURRENT_DEMAND', revenueRange: 'OFFER_AND_PRICE', conversionRates: 'CONVERSION', buyerVolume: 'MARKET_VOLUME', fulfillment: 'FULFILMENT', directCosts: 'ECONOMICS', timeToFirstCash: 'SETTLES_IN_TIME' };
const NOW = '2026-12-01T05:00:00.000Z';

function input(over: Partial<ReadinessInput> = {}): ReadinessInput {
  return {
    now: NOW,
    contract: { targetCents: 100, targetIsStandIn: true, requiredProbability: null, windowDays: null, totalSpendCapCents: 200_000, preProofSpendCapCents: 30_000, ownerPhysicalWork: 'FORBIDDEN', exclusions: ['WEBSITE_REPAIR'] },
    current: { revisionId: 'rev_1', stance: 'CONDITIONAL', opportunityIds: ['cop_sel'], revisionMissing: ['CONVERSION'], estimates: [] },
    checkProblems: 0,
    review: 'PASS',
    openings: [
      { opportunityId: 'cop_sel', title: 'Selected', missing: ['CONVERSION'], excluded: null },
      { opportunityId: 'cop_a', title: 'One link short', missing: ['CONVERSION', 'OFFER_AND_PRICE'], excluded: null },
      { opportunityId: 'cop_far', title: 'Far', missing: ['CONVERSION', 'REACHABLE_BUYER', 'MARKET_VOLUME', 'FULFILMENT', 'ECONOMICS'], excluded: null },
      { opportunityId: 'cop_x', title: 'Excluded', missing: ['CONVERSION'], excluded: 'its fulfiller is the owner personally' },
    ],
    questions: [],
    research: { resolvedMin: [60, 80, 110, 300, 590, 800], answered: 6, exhausted: 2, reaskHours: 24, maxAskings: 3 },
    cycle: { revisionToReviewMin: [17, 21, 30], evidenceToRevisionMin: [25, 40, 90] },
    planner: { result: { passed: 36, cases: 40, critical: 0, sha: '7894ba256abb', ranAt: '2026-12-01T03:11:47Z', hiddenEvaluated: 0, heldOut: 0.86, failures: { UNJUSTIFIED_REFUSAL: 2 } }, hiddenCases: 0 },
    linkOfField: (f) => LINK[f] ?? null,
    ...over,
  };
}

describe('the criteria are the recorded ones', () => {
  it('names the spec and the contract, and never the financial verdict, a target, a probability or a window it was not given', () => {
    const r = planReadiness(input());
    const text = r.criteria.map((c) => c.text).join(' | ');
    expect(r.criteria.map((c) => c.id)).toEqual(expect.arrayContaining(['PLANNER_RELIABILITY', 'USABLE_CHAIN', 'NO_ESTIMATE_AS_EVIDENCE', 'WITHIN_CONTRACT', 'CHECKED_AND_REVIEWED', 'NOT_A_CRITERION']));
    expect(text).toMatch(/total spend ≤ \$2,000, before proof ≤ \$300/);
    expect(text).toMatch(/no revenue target \(the \$1 stand-in is the planner's, not the owner's\), no probability threshold, no window/);
    expect(text).toMatch(/90% financial-reach verdict .* not criteria/);
  });
});

describe('the planner', () => {
  it('public cases alone do not demonstrate the standard, whatever they score', () => {
    const r = planReadiness(input());
    expect(r.planner.status).toBe('NOT_DEMONSTRATED');
    expect(r.planner.dependency).toMatch(/hidden cases authored independently/);
  });
  it('a result that includes hidden cases at ≥ 0.90 with no critical failure is MET; below, or with a critical failure, NOT_MET', () => {
    const base = input().planner.result!;
    const run = (over: Partial<typeof base>) => planReadiness(input({ planner: { result: { ...base, ...over }, hiddenCases: 10 } })).planner;
    expect(run({ passed: 45, cases: 50, hiddenEvaluated: 10 }).status).toBe('MET');
    const below = run({ passed: 42, cases: 50, hiddenEvaluated: 10, failures: { UNJUSTIFIED_REFUSAL: 5, UNSUPPORTED_REACH: 3 } });
    expect(below.status).toBe('NOT_MET');
    expect(below.dependency).toMatch(/lift 3 more case\(s\)/);
    expect(below.measured).toMatch(/42\/50 = 0\.84.*10 of them hidden.*UNJUSTIFIED_REFUSAL 5/);
    expect(run({ passed: 48, cases: 50, hiddenEvaluated: 10, critical: 1 }).status).toBe('NOT_MET');
    // Hidden cases stored but not yet in an evaluated result: still not demonstrated, and the dependency is the evaluation.
    const pending = run({ hiddenEvaluated: 0 });
    expect(pending.status).toBe('NOT_DEMONSTRATED');
    expect(pending.dependency).toMatch(/Evolution eval/);
  });
});

describe('the current plan', () => {
  it('is READY when the selected opening lacks only CONVERSION, checks clean, passes review and rests on no estimate', () => {
    const r = planReadiness(input());
    expect(r.currentPlan.unmet).toEqual([]);
    expect(r.currentPlan.forecast).toMatchObject({ status: 'READY', kind: 'MEASURED', at: NOW });
  });
  it('an estimate counted as evidence, a missing review or a missing link each keeps it NOT_READY, and says which', () => {
    const est = planReadiness(input({ current: { ...input().current!, estimates: ['price'] } }));
    expect(est.currentPlan.unmet.join(' ')).toMatch(/NO_ESTIMATE_AS_EVIDENCE: rests on price/);
    expect(est.currentPlan.forecast.status).toBe('NOT_READY');
    expect(planReadiness(input({ review: 'REVISE' })).currentPlan.unmet.join(' ')).toMatch(/independent review REVISE/);
    const brainDisagrees = planReadiness(input({ openings: [{ opportunityId: 'cop_sel', title: 'Selected', missing: ['CONVERSION', 'ECONOMICS'], excluded: null }] }));
    expect(brainDisagrees.currentPlan.unmet.join(' ')).toMatch(/Brain's planner finds ECONOMICS missing/);
  });
});

describe('the forecast traces the strongest candidates, from measured durations', () => {
  const blocked = { current: { ...input().current!, estimates: ['price'] } };
  it('composes research, the re-ask wait, evidence → revision and revision → review for a candidate one link short', () => {
    const r = planReadiness(input({
      ...blocked,
      openings: [{ opportunityId: 'cop_sel', title: 'Selected', missing: ['CONVERSION', 'OFFER_AND_PRICE'], excluded: null }],
      questions: [{ opportunityId: 'cop_sel', field: 'revenueRange', state: 'WAITING', asking: 2 }],
    }));
    const f = r.currentPlan.forecast;
    expect(f.kind).toBe('FORECAST');
    // p50: 24 h re-ask + research p50 110 + evidence→revision p50 40 + review p50 21 = 1611 min.
    expect(Date.parse(f.earliest!) - Date.parse(NOW)).toBe((1440 + 110 + 40 + 21) * 60_000);
    // p90: 24 h + research p90 800 + 90 + 30.
    expect(Date.parse(f.latest!) - Date.parse(NOW)).toBe((1440 + 800 + 90 + 30) * 60_000);
    // Confidence: the measured answer rate (6 of 8 questions that ended were answered), once per decisive question.
    expect(f.confidence).toBeCloseTo(0.75, 5);
  });
  it('questions on openings far from usable, and on excluded ones, do not decide the date', () => {
    const r = planReadiness(input({
      ...blocked,
      openings: [
        { opportunityId: 'cop_sel', title: 'Selected', missing: ['CONVERSION', 'OFFER_AND_PRICE'], excluded: null },
        ...input().openings.slice(2),
      ],
      questions: [
        { opportunityId: 'cop_sel', field: 'revenueRange', state: 'IN_PROGRESS', asking: 1 },
        { opportunityId: 'cop_far', field: 'payer', state: 'WAITING', asking: 3 },
        { opportunityId: 'cop_x', field: 'buyerVolume', state: 'WAITING', asking: 3 },
      ],
    }));
    expect(r.candidates.map((c) => c.opportunityId)).not.toContain('cop_x');
    expect(r.candidates.find((c) => c.opportunityId === 'cop_sel')!.decisive).toHaveLength(1);
    expect(Date.parse(r.currentPlan.forecast.earliest!) - Date.parse(NOW)).toBe((110 + 40 + 21) * 60_000);
  });
  it('an unmeasured input or an unasked link leaves the date UNKNOWN with the dependency and checkpoint named — never a manufactured date', () => {
    const few = planReadiness(input({ ...blocked, research: { ...input().research, resolvedMin: [60] } }));
    expect(few.currentPlan.forecast).toMatchObject({ kind: 'UNKNOWN', at: null });
    expect(few.currentPlan.forecast.dependency).toMatch(/research answer durations \(have 1\)/);
    const unasked = planReadiness(input({ ...blocked, openings: [{ opportunityId: 'cop_sel', title: 'Selected', missing: ['CONVERSION', 'FULFILMENT'], excluded: null }], questions: [] }));
    expect(unasked.currentPlan.forecast).toMatchObject({ kind: 'UNKNOWN', at: null });
    expect(unasked.currentPlan.forecast.dependency).toMatch(/cop_sel: no question asks for FULFILMENT/);
  });

  it('an estimate the selected plan rests on is an open link to research, or a named unscheduled measurement', () => {
    const price = planReadiness(input({ current: { ...input().current!, estimates: ['price'] }, questions: [{ opportunityId: 'cop_sel', field: 'revenueRange', state: 'IN_PROGRESS', asking: 1 }] }));
    const sel = price.candidates.find((c) => c.opportunityId === 'cop_sel')!;
    expect(sel.missing).toContain('OFFER_AND_PRICE');
    expect(sel.decisive).toHaveLength(1);
    // An operational estimate no chain link names is reported beside the candidate, never made a criterion.
    const unmapped = planReadiness(input({ current: { ...input().current!, estimates: ['bounceRate'] }, openings: [input().openings[0]!] }));
    expect(unmapped.currentPlan.unmet).toEqual([]);
    expect(unmapped.candidates[0]!.notes.join(' ')).toMatch(/bounceRate, which no chain link names/);
    // A chain estimate with no question asking for it leaves the date UNKNOWN and names the unscheduled link.
    const unasked = planReadiness(input({ current: { ...input().current!, estimates: ['price'] }, openings: [input().openings[0]!], questions: [] }));
    expect(unasked.currentPlan.forecast).toMatchObject({ kind: 'UNKNOWN', at: null });
    expect(unasked.currentPlan.forecast.dependency).toMatch(/cop_sel: no question asks for OFFER_AND_PRICE/);
  });

  it('a conversion estimate is what the plan\'s own test measures, so it does not block readiness', () => {
    const r = planReadiness(input({ current: { ...input().current!, estimates: ['warmRequests'] } }));
    expect(r.currentPlan.unmet).toEqual([]);
    expect(r.currentPlan.forecast.status).toBe('READY');
  });
});
