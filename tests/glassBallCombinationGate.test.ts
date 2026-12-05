/**
 * Glass balls M2 + M3 (2026-12-05): discovery (G1) and combination (G6).
 *
 * The 12:10 independent evaluation found, in all three cash goals (wst_a5329340d2314da7b898, wst_2e937999ee3e4a83a7bb,
 * wst_5e3a85b8ae854e2a9cc4):
 *
 *   M2 — one offering held as several openings ("GBP Optimization via Paige", "Google Business Profile Optimization
 *        via Paige", "One-Time GBP Optimization via Upwork"; ten lead-safe certification records), each counted,
 *        ranked and combined as a separate buyer;
 *   M3 — the held QUANT_PORTFOLIO combination counting legs its own `legs[]` read unsupported (wst_2e93: "HVAC AI
 *        Chatbot Resell" lacks MECHANISM, an Amazon ASIN price gap lacks every link), or one buyer population twice.
 *
 * Objective shapes covered, differing in industry, mechanism and geography:
 *   A. the production failure: US local-business marketing resale (GBP optimization, Maine), outreach + reseller;
 *   B. US B2B services (HVAC contractors, Amazon sellers), broker / price gap — wst_2e93's held legs;
 *   C. novel: German dental practices, EUR, a productized service sold twice to one buyer population;
 *   D. novel: Australian construction subcontractors, AUD, a referral commission next to a document service.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { candidateSentence, combinationAdmission, executableSales, judgeAcceptance, legOfferings, type LegOffering, type StrategyReading } from '../server/services/goals/plan.ts';
import { foldSameOffering, offeringRecordFoldable, offeringSurvivorFirst, sameBuyers, sameOffering } from '../server/services/cash/duplicates.ts';
import type { PathwayReading } from '../server/services/goals/pathways.ts';
import type { GoalPortfolio, PortfolioCombination } from '../server/services/goals/portfolio.ts';
import type { CashOpportunity } from '../server/domain/types.ts';
import type { ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { createWorkstream, getWorkstream } from '../server/repos/register.ts';
import { setTerms } from '../server/services/goals/decide.ts';
import { readTarget, setTarget } from '../server/services/goals/target.ts';
import { composeGoalModel } from '../server/services/cash/goalScenario.ts';
import { forgetKnowledge } from '../server/services/quant/knowledge.ts';
import { getDb } from '../server/db/database.ts';
import { reconstruct } from '../server/services/quant/reconstruct.ts';
import { inputSample, toScenarioInput } from '../server/services/quant/export.ts';
import { evaluateGoalPortfolio } from '../server/services/goals/portfolio.ts';
import type { ModelInput } from '../server/services/cash/goalScenario.ts';
import type { QuantityNode } from '../server/domain/quant.ts';

const card = (payer: string, offerScope: string, currency = 'USD') => ({ payer, offerScope, currency });
const offering = (opportunityId: string, payer: string, offerScope: string, currency = 'USD'): LegOffering => ({ opportunityId, payer, offerScope, currency });
const member = (id: string) => ({ opportunityId: id, title: id, share: 1 });
const combo = (ids: string[], reach: number): PortfolioCombination => ({ members: ids.map(member), reach, settledP10: 1_000, settledP50: 6_000, settledP90: 9_000, capitalShort: 0, overSpend: 0 });

function portfolioOf(best: PortfolioCombination, alternatives: PortfolioCombination[] = [], basis: GoalPortfolio['basis'] = 'COVERAGE'): GoalPortfolio {
  return {
    basis,
    worlds: 2_000,
    best,
    alternatives,
    demand: [],
    limits: { target: 10_000, deadlineDays: 30, startingCapital: 0, perArrangement: 0, spendCeiling: 0, contactsPerDay: { value: null, low: 10, high: 60, source: 'swept' }, correlation: 0.5 },
    missing: [],
    searched: 1,
  } as GoalPortfolio;
}

const pathwaysOf = (rows: Array<{ id: string; title: string; gaps: string[] }>) =>
  ({ portfolio: { leading: null }, pathways: rows.map((r) => ({ opportunityId: r.id, title: r.title, gaps: r.gaps, permissionsMissing: ['CONTACT_BUYER'] })) }) as unknown as PathwayReading;

const notQualified: StrategyReading = {
  key: 'only_x',
  label: 'Only: x',
  verdict: 'NEEDS_EVIDENCE',
  opportunityIds: ['cop_none'],
  links: [],
  constraintsFailed: [],
  sweep: { goalMetShare: 0.2, settledP50: 1_000, settledP90: 2_000, infeasibleShare: 0, probabilistic: false },
  conservativeSettled: null,
  chainComplete: false,
  nextTest: null,
};

/* ------------------------------------------------------------------ */
/* G1: one offering is one opening                                     */
/* ------------------------------------------------------------------ */

describe('G1 sameOffering: abbreviations and the route an offering is sold through do not split it', () => {
  it('A (production): GBP optimization for Maine small businesses, via Paige, via Upwork and spelled out, is one offering', () => {
    const paige = card('small businesses in Maine', 'GBP optimization via Paige');
    const spelled = card('Maine small businesses', 'Google Business Profile optimisation via Paige');
    const upwork = card('Maine small businesses', 'one-time GBP optimization through Upwork');
    const gmb = card('Maine small businesses', 'Google My Business optimization');
    expect(sameOffering(paige, spelled)).toBe(true);
    expect(sameOffering(paige, upwork)).toBe(true);
    expect(sameOffering(spelled, gmb)).toBe(true);
  });

  it('A (production): Philly and Philadelphia landlords buying lead-safe certification are one buyer population', () => {
    expect(sameOffering(card('Philly landlords', 'lead-safe certification booking'), card('Philadelphia rental landlords', 'lead-safe certification'))).toBe(true);
  });

  it('merge judge #1654: a place or a name that holds a count word is never stripped from the payer', () => {
    expect(sameOffering(card('New York landlords', 'lead-safe certification'), card('York landlords', 'lead-safe certification'))).toBe(false);
    expect(sameBuyers(card('New York landlords', 'x y'), card('York landlords', 'x y'))).toBe(false);
    expect(sameOffering(card('New Jersey restaurants', 'menu translation'), card('Jersey restaurants', 'menu translation'))).toBe(false);
    expect(sameOffering(card('New Mexico clinics', 'billing audit'), card('Mexico clinics', 'billing audit'))).toBe(false);
    // Written in lower case too: a place prefix holds its place together.
    expect(sameOffering(card('new jersey restaurants', 'menu translation'), card('jersey restaurants', 'menu translation'))).toBe(false);
    expect(sameOffering(card('new york rental landlords', 'lead-safe certification'), card('New York landlords', 'lead-safe certification'))).toBe(true);
    // A named business carrying a count or cadence word is that business, not another one.
    expect(sameOffering(card('One Medical clinics', 'patient intake forms'), card('Medical clinics', 'patient intake forms'))).toBe(false);
    expect(sameOffering(card('Time Warner subcontractors', 'cable install scheduling'), card('Warner subcontractors', 'cable install scheduling'))).toBe(false);
    expect(sameBuyers(card('Monthly Review subscribers', 'x y'), card('Review subscribers', 'x y'))).toBe(false);
    expect(sameBuyers(card('Per Scholas graduates', 'x y'), card('Scholas graduates', 'x y'))).toBe(false);
    // The same place written two ways still joins (a spelling, not a stripped word).
    expect(sameOffering(card('NYC landlords', 'lead-safe certification'), card('New York City landlords', 'lead-safe certification'))).toBe(true);
    // And the production fold still happens.
    expect(sameOffering(card('small businesses in Maine', 'GBP optimization via Paige'), card('Maine small businesses', 'one-time Google Business Profile optimisation through Upwork'))).toBe(true);
  });

  it('keeps a different buyer, a different deliverable and a different geography apart', () => {
    expect(sameOffering(card('Maine small businesses', 'GBP optimization'), card('Vermont small businesses', 'GBP optimization'))).toBe(false);
    expect(sameOffering(card('Maine small businesses', 'GBP optimization'), card('Maine small businesses', 'payroll processing'))).toBe(false);
    expect(sameOffering(card('Maine small businesses', 'GBP optimization'), card('Maine small businesses', 'GBP optimization', 'CAD'))).toBe(false);
    // A count or a cadence is not a deliverable: "one report" names a market of reports, not an offering.
    expect(sameOffering(card('Property managers', 'One report'), card('Property managers', 'One monthly report'))).toBe(false);
    // A word that is not a route ("for", "on") stays part of the deliverable.
    expect(sameOffering(card('Amazon sellers', 'A+ content design for apparel'), card('Amazon sellers', 'A+ content design for supplements'))).toBe(false);
  });

  it('C (novel, EUR): one buyer population of two different services shares buyers but is not one offering', () => {
    const recall = card('Zahnarztpraxen in München', 'patient recall SMS campaigns', 'EUR');
    const reviews = card('Zahnarztpraxen in München', 'Google review reply writing', 'EUR');
    expect(sameOffering(recall, reviews)).toBe(false);
    expect(sameBuyers(recall, reviews)).toBe(true);
    expect(sameBuyers(recall, card('Zahnarztpraxen in Hamburg', 'patient recall SMS campaigns', 'EUR'))).toBe(false);
  });
});

describe('G1 foldSameOffering: the plan reads one offering once, on the record that carries it', () => {
  const row = (id: string, payer: string, offer: string, over: Partial<CashOpportunity> = {}) =>
    ({ id, payer, offerScope: offer, currency: 'USD', state: 'EVIDENCE_CARD', validationState: null, validationRounds: 0, priceCents: null, createdAt: '2026-12-01T00:00:00.000Z', duplicateOfId: null, ...over }) as CashOpportunity;

  it('folds every foldable record into the most researched one and keeps the rest', () => {
    const a = row('cop_a', 'Maine small businesses', 'GBP optimization via Paige', { priceCents: 29_900, createdAt: '2026-12-03T00:00:00.000Z' });
    const b = row('cop_b', 'small businesses in Maine', 'Google Business Profile optimization', { validationRounds: 2 });
    const c = row('cop_c', 'Maine small businesses', 'one-time GBP optimization via Upwork', { state: 'READY' });
    const d = row('cop_d', 'Maine small businesses', 'GBP optimization', { validationState: 'RUNNING', createdAt: '2026-11-01T00:00:00.000Z' });
    const other = row('cop_e', 'Philadelphia landlords', 'lead-safe certification');
    const out = foldSameOffering([a, b, c, d, other], offeringSurvivorFirst, offeringRecordFoldable);
    // READY is a record somebody took past its card: it carries the offering, and the researched card folds into it.
    expect(out.folded.map((f) => [f.one.id, f.into.id]).sort()).toEqual([
      ['cop_a', 'cop_c'],
      ['cop_b', 'cop_c'],
    ]);
    // A record whose dive is running is not folded; it stays its own opening (and the combination gate keeps it out of a combination with its twin).
    expect(out.kept.map((one) => one.id).sort()).toEqual(['cop_c', 'cop_d', 'cop_e']);
  });
});

describe('G1 on the database: composeGoalModel plans one offering once and keeps the other record visible', () => {
  let projectId = '';
  let userId = '';
  beforeEach(async () => {
    forgetKnowledge();
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `gb-m2-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Collect usable cash.' })).ok).toBe(true);
  });

  async function route(title: string, payer: string, offer: string, price: number, at: string) {
    const cashModeId = (await getCashMode(projectId))!.id;
    const created = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', requiredCapabilities: [] });
    await updateOpportunity(created.id, { payer, offer_scope: offer, price_cents: price * 100 });
    await getDb().run('UPDATE cash_opportunities SET created_at = ? WHERE id = ?', [at, created.id]);
    await recordCardFact({ projectId, opportunityId: created.id, field: 'price', kind: 'EVIDENCE', value: `$${price} per profile`, claimId: `clm_${created.id}`, decidedBy: 'BRAIN' });
    return (await getOpportunity(created.id))!;
  }

  it('A (production): three records of GBP optimization are one opening; a person-confirmed record is not folded', async () => {
    const g = await createWorkstream({ projectId, title: 'Collect cash', intent: 'Collect $1 of customer revenue within 30 days.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    await setTerms(g.id, { dueAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), ownerUserId: userId }, `person:${userId}`);
    expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 100, currency: 'USD', projectId, capitalCeilingCents: null, now: new Date(Date.now() - 60_000) })).ok).toBe(true);
    const first = await route('GBP Optimization via Paige', 'Maine small businesses', 'GBP optimization via Paige', 299, '2026-11-20T00:00:00.000Z');
    const second = await route('Google Business Profile Optimization via Paige', 'small businesses in Maine', 'Google Business Profile optimization via Paige', 149, '2026-11-21T00:00:00.000Z');
    const third = await route('One-Time GBP Optimization via Upwork', 'Maine small businesses', 'one-time GBP optimization via Upwork', 99, '2026-11-22T00:00:00.000Z');
    const confirmed = await route('GBP optimization a person priced', 'Maine small businesses', 'GBP optimization', 250, '2026-11-23T00:00:00.000Z');
    await recordCardFact({ projectId, opportunityId: confirmed.id, field: 'payer', kind: 'PERSON', value: 'Maine small businesses', decidedBy: userId });

    const w = (await getWorkstream(g.id))!;
    const model = await composeGoalModel({ goal: w, target: (await readTarget(w))! });
    const merged = model.excluded.filter((one) => one.rule === 'SAME_OFFERING');
    expect(merged.map((one) => one.opportunityId).sort()).toEqual([second.id, third.id].sort());
    for (const one of merged) expect(one.reason).toContain(first.id);
    // Merge is identity, not deletion: the rows stay live and unlinked; nothing was written.
    for (const one of [second, third]) expect((await getOpportunity(one.id))?.duplicateOfId).toBeNull();
    // Each folded record says its price contests the survivor's (invariant 17); the contest itself is pinned in sameOfferingDedup.test.ts.
    for (const one of merged) expect(one.reason).toContain("its price contests that record's");
    // Neither folded record is planned as an opening of its own.
    expect(model.considered.some((one) => one.opportunity.id === second.id || one.opportunity.id === third.id)).toBe(false);
    expect(merged.some((one) => one.opportunityId === confirmed.id)).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* G6: the combination admits only supported, distinct legs           */
/* ------------------------------------------------------------------ */

describe('G6 combinationAdmission (pure)', () => {
  const offerings = new Map(
    [
      offering('cop_gbp_paige', 'Maine small businesses', 'GBP optimization via Paige'),
      offering('cop_gbp_upwork', 'small businesses in Maine', 'Google Business Profile optimization via Upwork'),
      offering('cop_ccr', 'small community water systems', 'consumer confidence report preparation'),
    ].map((o) => [o.opportunityId, o]),
  );

  it('A (production): two records of one offering count once — the better-evidenced one is kept', () => {
    const legs = [
      { opportunityId: 'cop_gbp_paige', lacks: ['ACQUISITION' as const], permissions: [], supported: true },
      { opportunityId: 'cop_gbp_upwork', lacks: [], permissions: [], supported: true },
      { opportunityId: 'cop_ccr', lacks: [], permissions: [], supported: true },
    ];
    // `supported` with a lack cannot occur from legFeasibility; it stands in for "more lacking" in the ordering.
    const out = combinationAdmission(['cop_gbp_paige', 'cop_gbp_upwork', 'cop_ccr'], legs, offerings);
    expect(out.admitted).toEqual(['cop_gbp_upwork', 'cop_ccr']);
    expect(out.heldOut).toEqual([{ opportunityId: 'cop_gbp_paige', reason: expect.stringContaining('the same buyers paying for the same thing as') }]);
    expect(out.sharedFailures).toEqual([]);
  });

  it('B (production): an unsupported leg is held out with what it lacks', () => {
    const out = combinationAdmission(['cop_hvac', 'cop_asin'], [
      { opportunityId: 'cop_hvac', lacks: ['MECHANISM'], permissions: [], supported: false },
      { opportunityId: 'cop_asin', lacks: [], permissions: [], supported: true },
    ], new Map());
    expect(out.admitted).toEqual(['cop_asin']);
    expect(out.heldOut[0]).toMatchObject({ opportunityId: 'cop_hvac' });
    expect(out.heldOut[0]!.reason).toMatch(/^unsupported: it lacks a real purchase/);
  });

  it('C (novel, EUR): two services to one buyer population are both kept, and their shared failure is stated', () => {
    const munich = new Map([
      ['cop_recall', offering('cop_recall', 'Zahnarztpraxen in München', 'patient recall SMS campaigns', 'EUR')],
      ['cop_reviews', offering('cop_reviews', 'Zahnarztpraxen in München', 'Google review reply writing', 'EUR')],
    ]);
    const out = combinationAdmission(['cop_recall', 'cop_reviews'], null, munich);
    expect(candidateSentence({ label: 'x', opportunityIds: ['cop_recall', 'cop_reviews'], source: 'QUANT_PORTFOLIO', settledP50: null, reach: null, reachBasis: null, sharedFailures: out.sharedFailures }, null)).toContain('legs that fail together, not independently');
    expect(out.admitted).toEqual(['cop_recall', 'cop_reviews']);
    expect(out.heldOut).toEqual([]);
    expect(out.sharedFailures).toHaveLength(1);
    expect(out.sharedFailures[0]).toMatch(/sell to one buyer population .*not independent/);
  });

  it('legOfferings reads the card columns of each modelled opening', () => {
    const modelled = [{ opportunity: { id: 'cop_1', payer: 'Brisbane builders', offerScope: 'tender document prep', currency: 'AUD' } }] as unknown as ModelledOpportunity[];
    expect(legOfferings(modelled)).toEqual([{ opportunityId: 'cop_1', payer: 'Brisbane builders', offerScope: 'tender document prep', currency: 'AUD' }]);
  });
});

describe('G6 judgeAcceptance: the held combination admits only supported, distinct legs', () => {
  /*
   * B (production wst_2e937999ee3e4a83a7bb, 10:05 reading): the QUANT_PORTFOLIO candidate was "HVAC AI Chatbot Resell
   * via Cold Email + Price gap: Amazon 3P sellers with removed ASINs", legs[] supported=false for both. A combination
   * of supported legs the engine also simulated is held instead; with none, no combination is held.
   */
  const HVAC = 'cop_f8be9687';
  const ASIN = 'cop_f22d922a';
  const DOCS = 'cop_739f957f';
  const pathways = pathwaysOf([
    { id: HVAC, title: 'HVAC AI Chatbot Resell via Cold Email', gaps: ['VOLUME_UNEVIDENCED'] },
    { id: ASIN, title: 'Price gap: Amazon 3P sellers with removed ASINs', gaps: ['NO_BUYER', 'NO_OFFER', 'NO_SUPPLIER', 'SLOW_OR_UNKNOWN_CASH', 'VOLUME_UNEVIDENCED'] },
    { id: DOCS, title: 'CCPA ADMT compliance pack', gaps: [] },
  ]);
  const considered = [HVAC, ASIN, DOCS].map((opportunityId) => ({ opportunityId, missing: [] as never[] }));

  it('holds the strongest simulated combination whose every leg is supported, and keeps the others as heldOut', () => {
    const a = judgeAcceptance({ achieved: false, chosen: notQualified, portfolio: portfolioOf(combo([HVAC, ASIN], 0.97), [combo([DOCS], 0.45), combo([HVAC, DOCS], 0.9)]), measuredChance: null, considered, pathways, required: null });
    expect(a.candidate).toMatchObject({ source: 'QUANT_PORTFOLIO', opportunityIds: [DOCS], reach: 0.45, reachBasis: 'COVERAGE' });
    expect(a.candidate?.unsupported).toEqual([]);
    expect(a.legs?.every((l) => l.supported)).toBe(true);
    expect(a.candidate?.heldOut?.map((one) => one.opportunityId).sort()).toEqual([ASIN, HVAC].sort());
    expect(a.shortfalls.join(' ')).toContain('the strongest combination counts legs the plan does not hold');
    expect(a.status).toBe('CANDIDATE_ONLY');
  });

  it('with no admissible combination, falls back to a strategy whose every leg is admitted', () => {
    const supportedStrategy: StrategyReading = { ...notQualified, key: 'only_docs', label: 'Only: CCPA ADMT compliance pack', opportunityIds: [DOCS] };
    const a = judgeAcceptance({ achieved: false, chosen: supportedStrategy, portfolio: portfolioOf(combo([HVAC, ASIN], 0.97)), measuredChance: null, considered, pathways, required: null });
    expect(a.candidate).toMatchObject({ source: 'STRATEGY', opportunityIds: [DOCS] });
    expect(a.candidate?.heldOut?.map((one) => one.opportunityId).sort()).toEqual([ASIN, HVAC].sort());
    expect(a.legs?.every((l) => l.supported)).toBe(true);
  });

  it('never falls back to a strategy carrying the same defect: with nothing admissible, the combination is held provisionally and says so', () => {
    const unsupportedStrategy: StrategyReading = { ...notQualified, opportunityIds: [HVAC] };
    for (const chosen of [null, unsupportedStrategy]) {
      const a = judgeAcceptance({ achieved: false, chosen, portfolio: portfolioOf(combo([HVAC, ASIN], 0.97)), measuredChance: null, considered, pathways, required: null });
      expect(a.candidate).toMatchObject({ source: 'QUANT_PORTFOLIO', opportunityIds: [HVAC, ASIN] });
      expect(a.candidate?.unsupported?.sort()).toEqual([ASIN, HVAC].sort());
      // Explicitly no plan: marked provisional, said so in the reading, never constructed, and no step executes its legs.
      expect(a.candidate?.provisional).toBe(true);
      expect(a.candidate?.heldOut?.map((one) => one.opportunityId).sort()).toEqual([ASIN, HVAC].sort());
      expect(a.shortfalls.join(' ')).toContain('no executable combination exists: no combination the engine simulated, and no fallback strategy, admits every leg');
      expect(a.sentence).toMatch(/^NOT ACCEPTED: no executable combination exists\. .* is kept only provisionally, to name what must be constructed — it is not the plan/);
      expect(a.sentence).not.toMatch(/The strongest candidate is/);
      expect(a.verdict).toBe('IMPROVEMENT_REQUIRED');
      const sales = [{ opportunityId: HVAC }, { opportunityId: ASIN }, { opportunityId: DOCS }];
      expect(executableSales(sales, a.candidate)).toEqual([{ opportunityId: DOCS }]);
      expect(a.status).not.toBe('ACCEPTED');
    }
  });

  it('A (production wst_a5329340): one GBP offering held twice is held once', () => {
    const PAIGE = 'cop_gbp_paige';
    const SPELLED = 'cop_gbp_spelled';
    const CCR = 'cop_ccr';
    const offerings = [
      offering(PAIGE, 'Maine small businesses', 'GBP optimization via Paige'),
      offering(SPELLED, 'small businesses in Maine', 'Google Business Profile optimization via Paige'),
      offering(CCR, 'small community water systems', 'CCR preparation'),
    ];
    const rows = pathwaysOf([PAIGE, SPELLED, CCR].map((id) => ({ id, title: id, gaps: [] })));
    const a = judgeAcceptance({
      achieved: false,
      chosen: null,
      portfolio: portfolioOf(combo([PAIGE, SPELLED, CCR], 1), [combo([PAIGE, CCR], 0.99), combo([PAIGE], 0.8)]),
      measuredChance: null,
      considered: [PAIGE, SPELLED, CCR].map((opportunityId) => ({ opportunityId, missing: [] as never[] })),
      pathways: rows,
      required: null,
      offerings,
    });
    expect(a.candidate).toMatchObject({ source: 'QUANT_PORTFOLIO', opportunityIds: [PAIGE, CCR], reach: 0.99 });
    expect(a.candidate?.heldOut).toEqual([{ opportunityId: SPELLED, reason: expect.stringContaining('one buyer population, counted once') }]);
  });

  it('D (novel, AUD): a referral commission and a document service to one buyer population are held with their shared failure stated', () => {
    const REFERRAL = 'cop_au_referral';
    const TENDER = 'cop_au_tender';
    const offerings = [
      offering(REFERRAL, 'Brisbane construction subcontractors', 'insurance broker referral commission', 'AUD'),
      offering(TENDER, 'construction subcontractors in Brisbane', 'tender document preparation', 'AUD'),
    ];
    const a = judgeAcceptance({
      achieved: false,
      chosen: null,
      portfolio: portfolioOf(combo([REFERRAL, TENDER], 0.7)),
      measuredChance: null,
      considered: [REFERRAL, TENDER].map((opportunityId) => ({ opportunityId, missing: [] as never[] })),
      pathways: pathwaysOf([REFERRAL, TENDER].map((id) => ({ id, title: id, gaps: [] }))),
      required: null,
      offerings,
    });
    expect(a.candidate).toMatchObject({ source: 'QUANT_PORTFOLIO', opportunityIds: [REFERRAL, TENDER] });
    expect(a.candidate?.heldOut).toBeUndefined();
    expect(a.candidate?.sharedFailures).toHaveLength(1);
    expect(a.sentence).toContain('legs that fail together, not independently');
  });

  it('without offerings or a pathway reading nothing is judged, and the combination stands as before', () => {
    const a = judgeAcceptance({ achieved: false, chosen: null, portfolio: portfolioOf(combo([HVAC, ASIN], 0.97)), measuredChance: null, considered, required: null });
    expect(a.candidate).toMatchObject({ source: 'QUANT_PORTFOLIO', opportunityIds: [HVAC, ASIN], reach: 0.97 });
    expect(a.candidate?.heldOut).toBeUndefined();
  });
});

describe('G6 verdict consistency (merge judge #1654, D8): a combination counting one buyer population twice is never QUANTITATIVELY_CONSTRUCTED', () => {
  /*
   * E (novel, CAD): Toronto restaurant owners buying a menu-allergen labelling pack, sold through two channels and
   * so held as two records. The fixture is the lens-Q one (tests/planningConfidence.test.ts) that reads
   * QUANTITATIVELY_CONSTRUCTED on a single opening; here the engine holds both records as independent legs.
   */
  const now = new Date('2026-11-14T00:00:00Z');
  const fixed = (value: number): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: null, note: '' });
  function counts(key: string, pairs: Array<[number, number]>): ModelInput {
    const node: QuantityNode = {
      key, label: key, unit: 'share', kind: 'RATE', min: 0, max: 1,
      context: { opportunity: 'target', mechanism: 'SERVICE_FEE', industry: 'restaurants' },
      material: ['mechanism'],
      freshDays: 1095,
      observations: pairs.map(([successes, trials], i) => ({
        id: `${key}-src${i}`,
        value: { kind: 'COUNT' as const, successes, trials },
        context: { opportunity: `other${i}`, mechanism: 'SERVICE_FEE', industry: `industry${i}` },
        lineage: [`url:publisher${i}.example/study`],
        source: { kind: 'CLAIM' as const, ref: `claim-${key}-${i}` },
        observedAt: '2026-06-01T00:00:00Z',
      })),
    };
    const est = reconstruct({ nodes: [node] }, key, now).estimates[key]!;
    const exported = toScenarioInput(est);
    return {
      value: null, low: est.p05, high: est.p95, provenance: exported.provenance, source: exported.sources[0] ?? null, note: `inferred: ${exported.note}`, distribution: exported.spec,
      inferred: { tier: est.tier, justified: exported.provenance === 'EVIDENCE', p10: est.p10, p50: est.p50, p90: est.p90, observations: est.used.length, ...inputSample(est) },
    };
  }
  const opening = (id: string, index: number): ModelledOpportunity => ({
    opportunity: { id, title: id, projectId: 'p' } as ModelledOpportunity['opportunity'],
    index, tier: 'QUALIFIED', repeatable: true,
    price: fixed(1500), capital: fixed(60), hours: fixed(2), daysToCash: fixed(3),
    close: counts('close', [[40, 200], [46, 200], [36, 200]]), respond: counts('respond', [[40, 200], [44, 200], [38, 200]]),
    directCost: fixed(10), volume: fixed(500), agreed: false, agreedValue: 0, agreedDeals: 0, fulfilledBy: null, competitiveAward: false,
  });
  const ONE = 'cop_allergen_direct';
  const TWO = 'cop_allergen_marketplace';
  const limits = { remaining: 10_000, daysLeft: 24, capitalCeiling: 3000, beforeProof: 375, perWeek: 750, resources: '10 emails a day', worlds: 2000, seed: 7, knowledge: null };
  const portfolio = evaluateGoalPortfolio({ ...limits, openings: [opening(ONE, 1), opening(TWO, 2)] });
  const considered = [ONE, TWO].map((opportunityId) => ({ opportunityId, missing: [] as never[] }));
  const twins: LegOffering[] = [
    offering(ONE, 'Toronto restaurant owners', 'menu allergen labelling pack', 'CAD'),
    offering(TWO, 'Toronto restaurant owners', 'one-time menu allergen labelling pack via Fiverr', 'CAD'),
  ];

  it('the same engine reading, with nothing marking the legs as one offering, is QUANTITATIVELY_CONSTRUCTED (control)', () => {
    const a = judgeAcceptance({ achieved: false, chosen: null, portfolio, measuredChance: null, considered });
    expect(portfolio.best?.members.map((m) => m.opportunityId).sort()).toEqual([ONE, TWO].sort());
    expect(a.verdict).toBe('QUANTITATIVELY_CONSTRUCTED');
  });

  it('when the two legs are one offering to one buyer population, the verdict is not QUANTITATIVELY_CONSTRUCTED', () => {
    const a = judgeAcceptance({ achieved: false, chosen: null, portfolio, measuredChance: null, considered, offerings: twins });
    expect(a.verdict).not.toBe('QUANTITATIVELY_CONSTRUCTED');
    expect(a.verdict).toBe('IMPROVEMENT_REQUIRED');
    expect(a.status).not.toBe('ACCEPTED');
  });
});
