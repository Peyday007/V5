/**
 * Glass ball M4 (L3 strategy construction / G5 prioritization) and M12 (L5 decomposition), 2026-12-05.
 *
 * The 17:00Z independent evaluation found, in 3 of 3 cash goals (wst_a5329340d2314da7b898, wst_2e937999ee3e4a83a7bb,
 * wst_5e3a85b8ae854e2a9cc4), that the verdict, the candidate, the outcome, the steps, the variables pass, the exploration
 * and the committee read different selections:
 *
 *   wst_a532 — the held combination's legs lacked a mechanism, offer, fulfiller and payment while an executable ranked
 *              strategy and 22 executable pathways existed; the variables pass called a leg no plan held "supported", and
 *              graded reply, close and market SUPPORTED while the plan listed each "not established";
 *   wst_2e93 — the held leg read 0% on assumptions under two stronger ranked strategies, and the only step researched
 *              another opening (no sell, deliver or collect step for the held leg);
 *   wst_5e3a — the exploration said it "replaced §99's plan" while the plan held was unchanged, and "as held" in the
 *              variables pass meant every opening at once.
 *
 * Objective shapes, differing in industry, mechanism and geography:
 *   A. production failure (wst_a532): US local-business marketing resale in Maine — reseller, outreach;
 *   B. production failure (wst_2e93): US B2B compliance and HVAC services — broker, price gap;
 *   C. novel: German dental practices, EUR — a productized bookkeeping service sold direct;
 *   D. novel: Australian construction subcontractors, AUD — a referral commission beside a document service.
 */
import { describe, expect, it } from 'vitest';
import {
  adoptionRefusal,
  candidateStrategyReading,
  countedLegs,
  judgeAcceptance,
  planSteps,
  resolveSelection,
  selectionOfRecord,
  selectionStrength,
  strategyOfSelection,
  strongerSelection,
  summaryRanked,
  unprovenHead,
  type LegOffering,
  type MarketTest,
  type PlanAcceptance,
  type StrategyReading,
} from '../server/services/goals/plan.ts';
import type { PathwayReading } from '../server/services/goals/pathways.ts';
import type { GoalPortfolio, PortfolioCombination } from '../server/services/goals/portfolio.ts';
import type { OpeningChainMember } from '../server/services/goals/arrangementSteps.ts';
import { explorationAdoption, type Exploration } from '../server/services/goals/reasoning/directions.ts';
import { sweepVariables } from '../server/services/goals/reasoning/variables.ts';
import { buildOperators, type StrategyState } from '../server/services/goals/reconstruction.ts';
import { evaluateGoalPortfolio } from '../server/services/goals/portfolio.ts';
import type { ModelInput, ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import { NO_POSITIVE_TRANCHE } from '../server/services/quant/allocation.ts';

const member = (id: string, title = id) => ({ opportunityId: id, title, share: 1 });
const combo = (ids: Array<[string, string]>, reach: number): PortfolioCombination => ({ members: ids.map(([id, t]) => member(id, t)), reach, settledP10: 100, settledP50: 900, settledP90: 2_000, capitalShort: 0, overSpend: 0 });

function portfolioOf(best: PortfolioCombination, opts: { alternatives?: PortfolioCombination[]; excluded?: string[] } = {}): GoalPortfolio {
  return {
    basis: 'COVERAGE',
    worlds: 2_000,
    best,
    alternatives: opts.alternatives ?? [],
    demand: [],
    limits: { target: 10_000, deadlineDays: 30, startingCapital: 0, perArrangement: 0, spendCeiling: 0, contactsPerDay: { value: null, low: 10, high: 60, source: 'swept' }, correlation: 0.5 },
    missing: [],
    searched: 1,
    ...(opts.excluded ? { allocation: { notRun: opts.excluded.map((id) => ({ id, limitedBy: NO_POSITIVE_TRANCHE })) } } : {}),
  } as unknown as GoalPortfolio;
}

type Row = { id: string; title: string; gaps: string[]; executable?: boolean; p50?: number };
const pathwaysOf = (rows: Row[]) =>
  ({
    portfolio: { leading: null },
    pathways: rows.map((r) => ({ opportunityId: r.id, title: r.title, gaps: r.gaps, permissionsMissing: ['CONTACT_BUYER'], executable: r.executable ?? r.gaps.length === 0, contribution: { p10: 0, p50: r.p50 ?? 0, p90: 0 } })),
  }) as unknown as PathwayReading;

const strat = (key: string, label: string, ids: string[], over: Partial<StrategyReading> = {}): StrategyReading => ({
  key,
  label,
  verdict: 'NEEDS_EVIDENCE',
  opportunityIds: ids,
  links: [],
  constraintsFailed: [],
  sweep: { goalMetShare: 0.4, settledP50: 800, settledP90: 2_000, infeasibleShare: 0, probabilistic: false },
  conservativeSettled: null,
  chainComplete: false,
  nextTest: null,
  ...over,
});

const offerings = (rows: Array<[string, string, string, string?]>): LegOffering[] => rows.map(([opportunityId, payer, offerScope, currency]) => ({ opportunityId, payer, offerScope, currency: currency ?? 'USD' }));

/** The acceptance the plan read holds, then the selection of record over it, exactly as `readGoalPlan` composes them. */
function select(input: { portfolio: GoalPortfolio; pathways: PathwayReading; ranked: StrategyReading[]; offerings: LegOffering[] }) {
  const acceptance = judgeAcceptance({ achieved: false, chosen: input.ranked[0] ?? null, portfolio: input.portfolio, measuredChance: null, considered: [], pathways: input.pathways, objective: { requiredConfidence: { value: null, source: 'UNSTATED', statement: '' } } as never, offerings: input.offerings });
  return { first: acceptance, ...resolveSelection({ acceptance, ranked: input.ranked, pathways: input.pathways.pathways, portfolio: input.portfolio, considered: [], offerings: input.offerings }) };
}

/* ------------------------------------------------------------------ */
/* A. production failure: wst_a532, Maine local-business marketing     */
/* ------------------------------------------------------------------ */

describe('A (wst_a532 shape): an executable ranked strategy is the selection when the hold cannot be executed', () => {
  const card = 'cop_aa5ab';
  const ccr = 'cop_257f';
  const gbp = 'cop_gbp_paige';
  const pathways = pathwaysOf([
    { id: card, title: 'Community Card Ad Slot Resale', gaps: ['VOLUME_UNEVIDENCED', 'NO_CHANNEL', 'NO_PRICE', 'NO_SUPPLIER', 'SLOW_OR_UNKNOWN_CASH'] },
    { id: ccr, title: 'CCR Preparation Resale for Small Community Water Systems', gaps: [] },
    { id: gbp, title: 'GBP Optimization via Paige', gaps: [] },
  ]);
  const portfolio = portfolioOf(combo([[card, 'Community Card Ad Slot Resale'], [ccr, 'CCR Preparation Resale for Small Community Water Systems']], 0.998));
  // The ranking's head counts the unexecutable card; the executable GBP strategy ranks below it.
  const ranked = [strat('only_o1', 'Only: Community Card Ad Slot Resale', [card]), strat('only_o4', 'Only: GBP Optimization via Paige', [gbp], { sweep: { goalMetShare: 1, settledP50: 1_200, settledP90: 2_400, infeasibleShare: 0, probabilistic: false } })];
  const offers = offerings([[card, 'Maine small businesses', 'community card ad slot'], [ccr, 'small community water systems', 'consumer confidence report preparation'], [gbp, 'Maine small businesses', 'GBP optimization via Paige']]);
  const { first, acceptance, strategy } = select({ portfolio, pathways, ranked, offerings: offers });

  it('before: the acceptance alone keeps the unexecutable combination provisionally (the production reading)', () => {
    expect(first.candidate!.opportunityIds).toEqual([card, ccr]);
    expect(first.candidate!.provisional).toBe(true);
  });

  it('the selection of record is the executable strategy, every leg supported, with the hold it replaced and why', () => {
    expect(acceptance.candidate!.opportunityIds).toEqual([gbp]);
    expect(acceptance.candidate!.source).toBe('STRATEGY');
    expect(acceptance.candidate!.provisional).toBeUndefined();
    expect(acceptance.candidate!.unsupported).toEqual([]);
    expect(acceptance.legs!.every((l) => l.supported)).toBe(true);
    expect(acceptance.candidate!.selectedOver!.opportunityIds).toEqual([card, ccr]);
    expect(acceptance.candidate!.selectedOver!.reason).toMatch(/cannot be executed .*"Only: GBP Optimization via Paige" can/);
    expect(acceptance.shortfalls[0]).toMatch(/^the plan holds "Only: GBP Optimization via Paige" in place of the combination first held/);
    expect(acceptance.shortfalls.some((s) => s.startsWith('no executable combination exists'))).toBe(false);
    expect(acceptance.sentence).not.toMatch(/provisionally/);
  });

  it('the plan\'s strategy is the one holding exactly the selection, so the summary names one plan', () => {
    expect(strategy!.key).toBe('only_o4');
    const head = unprovenHead(acceptance, summaryRanked(acceptance.candidate, strategy, null));
    expect(head).toContain('The plan held is "Only: GBP Optimization via Paige"');
    expect(head).not.toMatch(/is not the plan held/);
  });

  it('a reconstruction that counts an unexecutable leg is not adopted over the executable selection', () => {
    const judge = (ids: readonly string[]) => ids.map((id) => ({ opportunityId: id, lacks: id === card ? (['FULFILMENT'] as const).slice() : [], permissions: [], supported: id !== card }));
    const reconstructed: PlanAcceptance['candidate'] = { label: 'r', opportunityIds: [card, gbp], source: 'RECONSTRUCTED', settledP50: 1, reach: 0.9, reachBasis: 'COVERAGE' };
    expect(adoptionRefusal(reconstructed, acceptance.candidate, judge as never)).toMatch(/counts legs that cannot be executed yet .* so it is not the plan/);
    // An executable reconstruction may still replace it.
    expect(adoptionRefusal({ ...reconstructed!, opportunityIds: [gbp] }, acceptance.candidate, judge as never)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* B. production failure: wst_2e93, US B2B compliance / HVAC services  */
/* ------------------------------------------------------------------ */

describe('B (wst_2e93 shape): a hold weaker on its own evidence than a ranked strategy is not the selection', () => {
  const hvac = 'cop_f8be_hvac';
  const ccpa = 'cop_ccpa_admt';
  const broker = 'cop_data_broker';
  const pathways = pathwaysOf([
    { id: hvac, title: 'HVAC AI Chatbot Resell', gaps: ['VOLUME_UNEVIDENCED', 'NO_PRICE', 'NO_SUPPLIER'] },
    { id: ccpa, title: 'CCPA ADMT risk-assessment drafting', gaps: ['SLOW_OR_UNKNOWN_CASH'] },
    { id: broker, title: 'Data-broker registration filings', gaps: ['NO_SUPPLIER', 'NO_CHANNEL'] },
  ]);
  const portfolio = portfolioOf(combo([[hvac, 'HVAC AI Chatbot Resell']], 0));
  const ranked = [strat('only_o2', 'Only: CCPA ADMT risk-assessment drafting', [ccpa], { sweep: { goalMetShare: 0.44, settledP50: 900, settledP90: 2_000, infeasibleShare: 0, probabilistic: false } }), strat('only_o3', 'Only: Data-broker registration filings', [broker], { sweep: { goalMetShare: 0.41, settledP50: 800, settledP90: 1_800, infeasibleShare: 0, probabilistic: false } })];
  const offers = offerings([[hvac, 'US HVAC contractors', 'AI chatbot resale'], [ccpa, 'California businesses subject to CCPA', 'ADMT risk assessment'], [broker, 'US data brokers', 'state registration filing']]);
  const { acceptance, strategy } = select({ portfolio, pathways, ranked, offerings: offers });

  it('with no executable selection anywhere, the one whose legs lack least is held, never the weakest', () => {
    expect(selectionStrength(acceptance.legs!, true)![0]).toBe(0);
    expect(acceptance.candidate!.opportunityIds).toEqual([ccpa]);
    expect(acceptance.candidate!.selectedOver!.opportunityIds).toEqual([hvac]);
    expect(acceptance.candidate!.selectedOver!.reason).toMatch(/stronger on its own evidence/);
    expect(strategy!.key).toBe('only_o2');
  });

  it('M12: the steps sell, deliver and collect every counted leg, even with no sale of its own', () => {
    const m = (id: string, title: string): OpeningChainMember => ({
      id,
      title,
      fulfils: { by: 'PROVIDER', name: 'A privacy consultancy' },
      price: 2_500,
      directCost: { low: 900, high: 1_200, standing: 'estimated, not established' },
      reachCost: null,
      cash: { span: { low: 14, high: 21 }, standing: 'assumed' },
      evidence: { offer: [id], deliver: [id], collect: [id] },
    });
    const members = new Map([[ccpa, m(ccpa, 'CCPA ADMT risk-assessment drafting')], [hvac, m(hvac, 'HVAC AI Chatbot Resell')]]);
    // The goal's next test researches another opening, as production's did.
    const research = { link: 'OFFER_AND_PRICE' as const, test: 'Research first: the deep dive on "Data-broker registration filings".', by: 'BRAIN' as const, blocker: null };
    const steps = planSteps({ adoption: { source: 'BASELINE', hypothetical: false, reason: 'x' }, reconstruction: null, sales: [], nextTest: research, permissionsMissing: [], members, lead: acceptance.candidate!.opportunityIds, counted: countedLegs(acceptance.candidate), daysLeft: 30 });
    expect(steps.map((s) => s.stage?.stage)).toEqual(['OFFER', 'DELIVER', 'COLLECT']);
    expect(steps.every((s) => s.openings?.includes(ccpa))).toBe(true);
    expect(steps.some((s) => s.detail.includes('Data-broker'))).toBe(false);
    // Before: with no sale and no counted legs, the plan's only step was the research on another opening.
    const before = planSteps({ adoption: { source: 'BASELINE', hypothetical: false, reason: 'x' }, reconstruction: null, sales: [], nextTest: research, permissionsMissing: [], members, lead: acceptance.candidate!.opportunityIds, daysLeft: 30 });
    expect(before.map((s) => s.stage?.stage)).toEqual(['RESEARCH']);
  });

  it('M12: a two-leg selection with a sale for one leg still transacts the other', () => {
    const m = (id: string): OpeningChainMember => ({ id, title: id, fulfils: { by: 'BRAIN', capability: 'PRODUCE_DOCUMENT' }, price: 400, directCost: { low: 0, high: 0, standing: 'established' }, reachCost: null, cash: { span: { low: 3, high: 3 }, standing: 'proven' }, evidence: { offer: [id], deliver: [id], collect: [id] } });
    const sale: MarketTest = { opportunityId: 'opp_a', title: 'opp_a', potentialReach: 400, test: { link: 'CONVERSION', test: 'Sell "opp_a".', by: 'BRAIN', blocker: null } };
    const steps = planSteps({ adoption: { source: 'BASELINE', hypothetical: false, reason: 'x' }, reconstruction: null, sales: [sale], nextTest: null, permissionsMissing: [], members: new Map([['opp_a', m('opp_a')], ['opp_b', m('opp_b')]]), lead: ['opp_a', 'opp_b'], counted: ['opp_a', 'opp_b'], daysLeft: 30 });
    for (const id of ['opp_a', 'opp_b']) expect(steps.filter((s) => s.openings?.includes(id)).map((s) => s.stage?.stage)).toEqual(['OFFER', 'DELIVER', 'COLLECT']);
  });

  it('the summary never names research on an opening the plan does not hold', () => {
    const elsewhere = strat('only_o3', 'Only: Data-broker registration filings', [broker], { nextTest: { link: 'OFFER_AND_PRICE', test: 'Research first: the deep dive on "Data-broker registration filings".', by: 'BRAIN', blocker: null } });
    expect(summaryRanked(acceptance.candidate, elsewhere, null)!.research).toBeNull();
    const own = { ...elsewhere, opportunityIds: [ccpa], nextTest: { ...elsewhere.nextTest!, test: 'Research first: the deep dive on "CCPA ADMT risk-assessment drafting".' } };
    expect(summaryRanked(acceptance.candidate, own, null)!.research).toMatch(/CCPA ADMT/);
  });
});

/* ------------------------------------------------------------------ */
/* C. novel: German dental practices, EUR — an executable hold stands  */
/* ------------------------------------------------------------------ */

describe('C (novel, DE dental bookkeeping, EUR): an executable hold no ranked strategy beats stands, and no second plan is named', () => {
  const books = 'cop_de_books';
  const payroll = 'cop_de_payroll';
  const recall = 'cop_de_recall';
  const pathways = pathwaysOf([
    { id: books, title: 'Monatliche Buchhaltung für Zahnarztpraxen', gaps: [] },
    { id: payroll, title: 'Lohnabrechnung für Zahnarztpraxen', gaps: [] },
    { id: recall, title: 'Patienten-Recall-Kampagnen', gaps: [] },
  ]);
  const portfolio = portfolioOf(combo([[books, 'Monatliche Buchhaltung für Zahnarztpraxen'], [payroll, 'Lohnabrechnung für Zahnarztpraxen']], 0.7));
  const ranked = [strat('only_o3', 'Only: Patienten-Recall-Kampagnen', [recall]), strat('only_o1', 'Only: Monatliche Buchhaltung', [books])];
  const offers = offerings([[books, 'Zahnarztpraxen in Bayern', 'monatliche Buchhaltung', 'EUR'], [payroll, 'Zahnarztpraxen in Bayern', 'Lohnabrechnung', 'EUR'], [recall, 'Zahnarztpraxen in Bayern', 'Recall-Kampagnen', 'EUR']]);
  const { first, acceptance, strategy } = select({ portfolio, pathways, ranked, offerings: offers });

  it('the hold is unchanged, and no strategy holds exactly it', () => {
    expect(acceptance).toBe(first);
    expect(acceptance.candidate!.opportunityIds).toEqual([books, payroll]);
    expect(acceptance.candidate!.selectedOver).toBeUndefined();
    expect(strategy).toBeNull();
  });

  it('the summary names the plan held only, never "the best-ranked strategy … is not the plan held"', () => {
    const head = unprovenHead(acceptance, summaryRanked(acceptance.candidate, ranked[0]!, null));
    expect(head).toContain('The plan held is "Monatliche Buchhaltung für Zahnarztpraxen + Lohnabrechnung für Zahnarztpraxen"');
    expect(head).not.toMatch(/is not the plan held/);
  });

  it('an accepted plan is never re-selected', () => {
    const accepted = { ...acceptance, status: 'ACCEPTED' as const, accepted: { label: 'x', opportunityIds: [books] } };
    const r = resolveSelection({ acceptance: accepted, ranked, pathways: pathways.pathways, portfolio, considered: [], offerings: offers });
    expect(r.acceptance).toBe(accepted);
    expect(r.strategy!.key).toBe('only_o1');
  });
});

/* ------------------------------------------------------------------ */
/* D. novel: Australian construction subcontractors, AUD              */
/* ------------------------------------------------------------------ */

describe('D (novel, AU construction subcontractors, AUD): with no executable strategy, an executable pathway is the selection', () => {
  const referral = 'cop_au_referral';
  const swms = 'cop_au_swms';
  const insure = 'cop_au_insurance';
  const pathways = pathwaysOf([
    { id: referral, title: 'Subcontractor referral commission', gaps: ['NO_CHANNEL', 'SLOW_OR_UNKNOWN_CASH'] },
    { id: swms, title: 'SWMS safety document drafting for NSW subcontractors', gaps: [], p50: 3_000 },
    { id: insure, title: 'Public liability certificate chasing', gaps: [], p50: 1_000 },
  ]);
  const portfolio = portfolioOf(combo([[referral, 'Subcontractor referral commission']], 0.3), { alternatives: [combo([[swms, 'SWMS safety document drafting for NSW subcontractors']], 0.62)] });
  // Every ranked strategy fails a limit: the scenario model ranks none of the executable pathways.
  const ranked = [strat('only_o1', 'Only: Subcontractor referral commission', [referral], { verdict: 'NOT_VIABLE', constraintsFailed: ['x'] })];
  const offers = offerings([[referral, 'NSW builders', 'subcontractor referral', 'AUD'], [swms, 'NSW subcontractors', 'SWMS drafting', 'AUD'], [insure, 'NSW subcontractors', 'certificate chasing', 'AUD']]);
  const acceptance = judgeAcceptance({ achieved: false, chosen: null, portfolio, measuredChance: null, considered: [], pathways, objective: { requiredConfidence: { value: null, source: 'UNSTATED', statement: '' } } as never, offerings: offers });
  // The engine's alternative is admissible, so the acceptance already holds it: force the production shape (nothing simulated admissible).
  const provisional: PlanAcceptance = { ...acceptance, candidate: { label: 'Subcontractor referral commission', opportunityIds: [referral], source: 'QUANT_PORTFOLIO', settledP50: 900, reach: null, reachBasis: null, provisional: true, heldOut: [{ opportunityId: referral, reason: 'unsupported' }] } };
  const r = resolveSelection({ acceptance: provisional, ranked, pathways: pathways.pathways, portfolio, considered: [], offerings: offers });

  it('holds the executable pathway with the strongest contribution, on the engine\'s figures for exactly that leg', () => {
    expect(r.acceptance.candidate!.opportunityIds).toEqual([swms]);
    expect(r.acceptance.candidate!.source).toBe('PATHWAYS');
    expect(r.acceptance.candidate!.reach).toBe(0.62);
    expect(r.acceptance.candidate!.label).toBe('SWMS safety document drafting for NSW subcontractors');
    expect(r.acceptance.candidate!.provisional).toBeUndefined();
    expect(r.strategy).toBeNull();
  });

  it('countedLegs: a provisional hold\'s held-out legs are never executed; a held selection\'s legs all are', () => {
    expect(countedLegs(provisional.candidate)).toEqual([]);
    expect(countedLegs(r.acceptance.candidate)).toEqual([swms]);
    expect(countedLegs(null)).toBeNull();
  });

  it('reading.chosen names the held pathway (its own candidate reading), never the ranking\'s head', () => {
    // As readGoalPlanUnscoped composes it: the candidate's reading joins the strategies, then the record is read once.
    const strategies: StrategyReading[] = [...ranked];
    const own = candidateStrategyReading(r.acceptance, strategies);
    expect(own).not.toBeNull();
    strategies.push(own!);
    const record = selectionOfRecord(r.acceptance, strategies, ranked[0]!);
    expect(record!.key).toBe('candidate:pathways');
    expect(record!.label).toBe('SWMS safety document drafting for NSW subcontractors');
    expect(record!.opportunityIds).toEqual([swms]);
    expect(record!.key).not.toBe(ranked[0]!.key);
    // Before: the plan's chosen strategy was the ranking's head, a strategy over a leg the plan does not hold.
    expect(ranked[0]!.opportunityIds).not.toContain(swms);
  });
});

describe('selection of record: what reading.chosen names', () => {
  const a = 'cop_nz_a';
  const b = 'cop_nz_b';
  const c = 'cop_nz_c';
  const head = strat('only_o1', 'Only: Farm-gate dairy cold-chain audits', [a]);
  const pair = strat('pair_o2_o3', 'Both: Kiwifruit packhouse labour sourcing + Orchard spray records', [b, c]);
  const cand = (ids: string[], source: 'QUANT_PORTFOLIO' | 'STRATEGY' = 'QUANT_PORTFOLIO'): PlanAcceptance['candidate'] => ({ label: 'Portfolio: Kiwifruit packhouse labour sourcing + Orchard spray records + Farm-gate audits', opportunityIds: ids, source, settledP50: 4_000, reach: 0.7, reachBasis: 'COVERAGE' });

  it('a held portfolio no ranked strategy holds is named by its own candidate reading', () => {
    const acceptance = { status: 'CANDIDATE_ONLY', accepted: null, candidate: cand([a, b, c]) } as unknown as PlanAcceptance;
    const strategies = [head, pair];
    strategies.push(candidateStrategyReading(acceptance, strategies)!);
    const record = selectionOfRecord(acceptance, strategies, head);
    expect(record!.key).toBe('candidate:quant_portfolio');
    expect(record!.label).toMatch(/^Portfolio: /);
  });

  it('a held selection a ranked strategy holds is named by that strategy, even below the head', () => {
    const acceptance = { status: 'CANDIDATE_ONLY', accepted: null, candidate: cand([c, b], 'STRATEGY') } as unknown as PlanAcceptance;
    expect(candidateStrategyReading(acceptance, [head, pair])).toBeNull();
    expect(selectionOfRecord(acceptance, [head, pair], head)!.key).toBe('pair_o2_o3');
  });

  it('an accepted plan is named by the strategy holding it; an accepted portfolio no strategy holds names none', () => {
    expect(selectionOfRecord({ status: 'ACCEPTED', accepted: { label: 'x', opportunityIds: [b, c] }, candidate: null }, [head, pair], head)!.key).toBe('pair_o2_o3');
    expect(selectionOfRecord({ status: 'ACCEPTED', accepted: { label: 'x', opportunityIds: [a, b] }, candidate: null }, [head, pair], head)).toBeNull();
  });

  it('only when nothing is held does the ranking\'s head name the plan: no candidate, or a goal infeasible as stated', () => {
    expect(selectionOfRecord({ status: 'CANDIDATE_ONLY', accepted: null, candidate: null }, [head, pair], head)!.key).toBe('only_o1');
    // NOT_SUPPORTED keeps its candidate as information; no plan is held or stepped, so the gate's strategy is reported.
    expect(selectionOfRecord({ status: 'NOT_SUPPORTED', accepted: null, candidate: cand([a, b, c]) }, [head, pair], head)!.key).toBe('only_o1');
  });
});

/* ------------------------------------------------------------------ */
/* Strength, matching                                                  */
/* ------------------------------------------------------------------ */

describe('selection strength and matching', () => {
  const leg = (id: string, lacks: string[]) => ({ opportunityId: id, lacks: lacks as never, permissions: [], supported: lacks.length === 0 });
  it('executable beats any unexecutable; then the share supported; then fewer things lacking; equal is not stronger', () => {
    expect(strongerSelection(selectionStrength([leg('a', [])], true), selectionStrength([leg('b', ['OFFER'])], true))).toBe(true);
    // Every leg supported but one buyer counted twice is not executable.
    expect(selectionStrength([leg('a', []), leg('b', [])], false)![0]).toBe(0);
    expect(strongerSelection(selectionStrength([leg('a', []), leg('b', ['OFFER'])], true), selectionStrength([leg('c', ['OFFER'])], true))).toBe(true);
    expect(strongerSelection(selectionStrength([leg('a', ['OFFER'])], true), selectionStrength([leg('b', ['OFFER', 'FULFILMENT'])], true))).toBe(true);
    expect(strongerSelection(selectionStrength([leg('a', ['OFFER'])], true), selectionStrength([leg('b', ['PAYMENT'])], true))).toBe(false);
    expect(strongerSelection(null, selectionStrength([leg('b', ['PAYMENT'])], true))).toBe(false);
  });
  it('a strategy holds a selection only on exactly its legs, arrangements included', () => {
    const s = [strat('k1', 'a', ['x']), { ...strat('k2', 'b', ['x']), arrangementIds: ['arr_1'] }];
    expect(strategyOfSelection(['x'], s)!.key).toBe('k1');
    expect(strategyOfSelection(['arr_1', 'x'], s)!.key).toBe('k2');
    expect(strategyOfSelection(['y'], s)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* The exploration says what the plan did with its winner              */
/* ------------------------------------------------------------------ */

describe('explorationAdoption (wst_5e3a: "replaced §99\'s plan" beside an unchanged plan)', () => {
  const exploration = {
    winner: { direction: { name: 'Variables (best): focus:1', from: 'BASELINE' } },
    replaced: true,
    sentence: '12 distinct direction(s) across 3 stance(s) (0 from Brain\'s model, 2 from what worked before, 4 by combining and modifying leaders) over 2 generation(s); "Variables (best): focus:1" (VARIABLE:BEST) replaced §99\'s plan: reach 40.0% and 20.0% with its conversion halved, against 10.0% and 5.0%. 40 evaluation(s) in 3 s; stopped when nothing improved.',
  } as unknown as Exploration;

  it('not adopted: it says the winner is not the plan held and why, and does not claim to replace it', () => {
    const e = explorationAdoption(exploration, false, 'the reconstruction is flagged implausible');
    expect(e.replaced).toBe(false);
    expect(e.adopted).toBe(false);
    expect(e.sentence).not.toMatch(/replaced §99's plan/);
    expect(e.sentence).toContain('read stronger than §99\'s plan in the search, and is not the plan held (the reconstruction is flagged implausible)');
  });

  it('adopted: unchanged, and marked', () => {
    const e = explorationAdoption(exploration, true, 'x');
    expect(e.replaced).toBe(true);
    expect(e.adopted).toBe(true);
    expect(e.sentence).toBe(exploration.sentence);
  });
});

/* ------------------------------------------------------------------ */
/* The variables pass reads the selection of record                    */
/* ------------------------------------------------------------------ */

describe('the variables pass reads the plan held, supports only executable legs, and grades as the plan grades', () => {
  const fixed = (value: number): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: { kind: 'CLAIM', ref: 'clm_fixture' }, note: 'evidenced' });
  const opening = (id: string, title: string, payer: string, price: number, index: number): ModelledOpportunity => ({
    opportunity: { id, title, payer, offerScope: title } as ModelledOpportunity['opportunity'],
    index,
    tier: 'QUALIFIED',
    repeatable: true,
    price: fixed(price),
    capital: fixed(0),
    hours: fixed(0),
    daysToCash: fixed(5),
    close: fixed(0.3),
    respond: fixed(0.05),
    directCost: fixed(price * 0.2),
    volume: fixed(40),
    agreed: false,
    agreedValue: 0,
    agreedDeals: 0,
    fulfilledBy: null,
    competitiveAward: false,
  });
  // Mexican restaurants in Monterrey (MXN-sized figures in a USD model): menu translation beside a delivery-app listing service.
  const openings = [opening('cop_mx_menu', 'Menu translation for Monterrey restaurants', 'Monterrey restaurants', 300, 1), opening('cop_mx_listing', 'Delivery-app listing management', 'Monterrey restaurants', 900, 2)];
  const LIMITS = { remaining: 500, daysLeft: 30, capitalCeiling: 200_000, beforeProof: 200_000, perWeek: 200_000, resources: null, contactsPerDay: fixed(200), worlds: 300, seed: 7 };
  const base: StrategyState = { openings, committed: 0, changes: [] };
  const input = { openings, portfolio: LIMITS, baseline: evaluateGoalPortfolio({ ...LIMITS, openings }), required: 0.5 };
  const sweep = (more: Partial<Parameters<typeof sweepVariables>[0]>) =>
    sweepVariables({
      base,
      greedy: base,
      operators: buildOperators({ input, base, levers: [] }),
      operatorsFor: (t) => buildOperators({ input, base, levers: [], target: t }),
      remaining: LIMITS.remaining,
      daysLeft: LIMITS.daysLeft,
      required: 0.5,
      contactsPerDay: LIMITS.contactsPerDay,
      limits: LIMITS,
      maxMs: 2_000,
      maxVariations: 4_000,
      ...more,
    });

  it('"as held" is the selection\'s legs, read beside every opening swept', async () => {
    const x = await sweep({ held: ['cop_mx_menu'] });
    expect(x.held).toBeTruthy();
    expect(x.held!.mean).toBeLessThan(x.baseline.mean);
    expect(x.sentence).toMatch(/as held \(the plan's 1 selected leg\(s\)\) mean \$[\d,]+, reach [\d.]+%; every opening swept at current terms/);
    const without = await sweep({});
    expect(without.held).toBeUndefined();
    expect(without.sentence).toMatch(/fast reading: as held mean/);
  });

  it('a strategy is supported only when it sells from executable legs alone', async () => {
    const free = await sweep({});
    expect(free.bestSupported).not.toBeNull();
    const none = await sweep({ executable: [] });
    expect(none.bestSupported).toBeNull();
    expect(none.sentence).toContain('strongest supported (executable legs only) none');
  });

  it('a condition the plan grades not established is never SUPPORTED, whatever its own range says', async () => {
    const graded = await sweep({});
    const reply = graded.requirements.find((r) => r.condition === 'reply')!;
    expect(reply.needed).not.toBeNull();
    // On evidenced inputs the same conditions are inside evidence: the plan's grading is what changes the answer.
    for (const name of ['reply', 'close', 'market']) expect(graded.requirements.find((r) => r.condition === name)!.inEvidence, name).toBe(true);
    const asPlan = await sweep({ unestablished: new Map([['cop_mx_menu', ['reply rate', 'close rate', 'deals the market can take']], ['cop_mx_listing', ['reply rate', 'close rate', 'deals the market can take']]]) });
    for (const name of ['reply', 'close', 'market']) expect(asPlan.requirements.find((r) => r.condition === name)!.inEvidence, name).toBe(false);
    // An input the plan does establish is unaffected.
    expect(asPlan.requirements.find((r) => r.condition === 'ticket')!.inEvidence).toBe(graded.requirements.find((r) => r.condition === 'ticket')!.inEvidence);
  });
});
