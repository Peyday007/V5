/**
 * Glass balls M1 (GB2 layer G4, quantification), second pass, 2026-12-05. #1656/#1661 stopped the committee's proven
 * rebuild counting a population as deals, but the one step that reads a card's quantities (`modelOpportunity`) still
 * handed the pathway, the variables pass and the support figure a population as a PROVEN deal volume, and an award or
 * a contract total as a unit price:
 *
 *   - volume P 785,000 (wst_2e93, Upwork freelancers), 55,000 (wst_5e3a, Philadelphia landlords), and 22,782 / 58,069 /
 *     97,216 licences and businesses (wst_a532) — population counts read as the deals the plan closes;
 *   - an SBIR Phase I award of $150,000 as the PROVEN price of writing the proposal (wst_2e93);
 *   - a PA DGS contract total of $1,000,000–$5,000,000 and PA Preferred grants of $10,000–$500,000 as price bounds wide
 *     enough to "bring it into the leading combination" (wst_a532);
 *   - a $599/month subscription carried at $10,000 (wst_2e93);
 *   - and so "SUPPORTED", "supported 10000" and an as-held mean of $12,922 while proven facts supported $150 of $10,000.
 *   - N4 (L1): an unstated capital limit read as a $0 ceiling in the volume pass (wst_a532).
 *
 * Every quantity is now tagged with what it measures (`QuantityMeasure`), and only a per-transaction price and a
 * measured or derived transaction volume reach the arithmetic. Positive controls: a real per-unit price, an order rate
 * and a population × a measured rate still count.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { bestCaseReach, modelOpportunity, priceMeasure, type ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import { informationValue, legFeasibility, pathwayOf } from '../server/services/goals/pathways.ts';
import { evidencedReach } from '../server/services/goals/committee.ts';
import { outcomeSupport, volumeCheck } from '../server/services/goals/plan.ts';
import { ACQUISITION_LEVERS, dailyVolumePlan } from '../server/services/goals/acquisitionLevers.ts';
import { paymentNatureOf, readPriceEvidence } from '../server/domain/paymentNature.ts';

interface Card {
  title: string;
  payer: string;
  priceCents?: number | null;
  price?: string;
  revenueRange?: string;
  revenueRangeKind?: 'EVIDENCE' | 'RECOMMENDATION';
  volume?: string;
  conversionRates?: string;
}

const ctx = { remaining: 10_000, daysLeft: 30, currency: 'USD', perArrangement: null, outreachPerDay: 300, permissionsMissing: [], now: new Date('2026-12-05T12:10:00Z'), capabilities: null };

describe('a quantity is tagged with what it measures, and only a transaction reaches the arithmetic', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `measure-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Collect $10,000 in customer payments within 30 days.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function model(card: Card): Promise<ModelledOpportunity> {
    const opp = await createOpportunity({
      projectId, cashModeId, ownerUserId: userId, title: card.title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
      sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: [],
    });
    const fact = (field: string, value: string, kind: 'EVIDENCE' | 'RECOMMENDATION' = 'EVIDENCE') => recordCardFact({ projectId, opportunityId: opp.id, field, kind, value, claimId: kind === 'EVIDENCE' ? `clm_${field}_${opp.id}` : null, decidedBy: 'BRAIN' });
    await fact(CAPTURE_KEY, 'Sell the work.');
    await fact('payer', card.payer);
    await updateOpportunity(opp.id, { ...(card.priceCents ? { price_cents: card.priceCents } : {}), offer_scope: card.title, payer: card.payer });
    if (card.price) await fact('price', card.price);
    if (card.revenueRange) await fact('revenueRange', card.revenueRange, card.revenueRangeKind ?? 'EVIDENCE');
    if (card.volume) await fact('buyerVolume', card.volume);
    if (card.conversionRates) await fact('conversionRates', card.conversionRates);
    const modelled = await modelOpportunity((await getOpportunity(opp.id))!, 0, 'QUALIFIED', 'USD', [], null, new Date(), 30);
    if ('reason' in modelled) throw new Error(modelled.reason);
    return modelled;
  }

  /*
   * The population shapes, each a production reading. A count of buyers is a POPULATION: never an EVIDENCE volume, so
   * the pathway's volume is not PROVEN, the leg lacks "a real purchase … at an evidenced volume", and the population
   * still bounds who can be asked.
   */
  const POPULATIONS: Array<Card & { name: string; population: number }> = [
    {
      name: 'wst_2e93 volume P 785,000: Upwork freelancers buying profile help at $150',
      title: 'Upwork Profile Optimization Package', payer: 'Individual Upwork freelancers buying profile help',
      priceCents: 15_000, price: 'A named supplier sold the complete Upwork profile optimization for $150 to 40 freelancers.',
      volume: 'Upwork reports 785,000 freelancers active on the platform.', population: 785_000,
    },
    {
      name: 'wst_5e3a volume P 55,000: Philadelphia landlords of pre-1978 rentals at $79',
      title: 'Lead-Safe Certification via Thumbtack', payer: 'Philadelphia landlords of pre-1978 rental properties',
      priceCents: 7_900, price: 'Landlords paid $79 for the lead-safe certification on Thumbtack.',
      volume: 'The City counts about 55,000 landlords who must certify their older rentals.', population: 55_000,
    },
    {
      name: 'wst_a532 volume P 22,782: PA insurance agencies at $499',
      title: 'Recurring outsourced work: PA insurance agencies', payer: 'PA insurance agencies',
      priceCents: 49_900, price: 'Agencies paid $499 for the compliance filing.',
      volume: 'Pennsylvania lists 22,782 licensed insurance agencies.', population: 22_782,
    },
    {
      name: 'wst_a532 volume P 58,069: Philadelphia local businesses at $500',
      title: 'AI Chatbot Setup for Local Businesses', payer: 'Local businesses in Philadelphia',
      priceCents: 50_000, price: 'Local businesses paid $500 for a chatbot setup.',
      volume: 'Philadelphia has 58,069 businesses with a published email.', population: 58_069,
    },
    {
      name: 'wst_a532 97,216 licences: Philadelphia rental licence holders',
      title: 'Lead-safe certification paperwork for rental license holders', payer: 'Philadelphia rental license holders',
      priceCents: 30_000, price: 'Rental license holders paid $300 for the certification paperwork.',
      volume: 'Philadelphia lists 97,216 rental license holders on its open-data register.', population: 97_216,
    },
  ];

  it.each(POPULATIONS)('$name: the count is a population, never a proven deal volume', async (card) => {
    const one = await model(card);
    expect(one.population).toBe(card.population);
    expect(one.volume.measures).toBe('POPULATION');
    expect(one.volume.value).toBeNull();
    expect(['EVIDENCE', 'HISTORICAL']).not.toContain(one.volume.provenance);
    // The price beside it is a real per-transaction price, and still counts: only the volume was wrong.
    expect(one.price.measures).toBe('PER_TRANSACTION');
    expect(one.price.provenance).toBe('EVIDENCE');

    const pathway = pathwayOf(one, null, ctx);
    expect(pathway.volume.status).not.toBe('PROVEN');
    expect(pathway.volume.value).toBeNull();
    // Before: "gaps none"; now the leg lacks a purchase at an evidenced volume, so it cannot be SUPPORTED.
    expect(pathway.gaps.some((g) => g === 'SMALL_TICKET_VOLUME_UNKNOWN' || g === 'VOLUME_UNEVIDENCED')).toBe(true);
    const leg = legFeasibility(one.opportunity.id, pathway);
    expect(leg.supported).toBe(false);
    expect(leg.lacks).toContain('MECHANISM');

    // The market-volume link waits on a measured rate rather than reading the population as deals.
    expect(volumeCheck(one, 20).ok).toBe(false);
    // The proven rebuild and the "supported" figure both stay at the one deal the buyer proves.
    const rebuilt = evidencedReach([{ opportunityId: one.opportunity.id, scope: 'COUNTED', pathway, demand: null }], 'GROSS_RECEIPTS');
    expect(rebuilt.byLeg[0]!.deals).toBeLessThanOrEqual(1);
    expect(bestCaseReach(one, 10_000, 30, true)).toBeLessThanOrEqual((one.price.high ?? one.price.value ?? 0) + 1e-6);
  });

  it('wst_2e93: a plan held on the census-scaled Upwork leg cannot read SUPPORTED, and its support is the proven reach', async () => {
    const one = await model(POPULATIONS[0]!);
    const pathway = pathwayOf(one, null, ctx);
    const legs = [legFeasibility(one.opportunity.id, pathway)];
    const read = (d: { reach: number }) => ({ expected: 0, adverse: 0, reach: d.reach }) as never;
    const support = outcomeSupport({
      objective: { kind: 'CASH' } as never, held: 0, remaining: 10_000, ids: [one.opportunity.id], legs,
      full: { reach: 0.384, settledP10: 0, settledP50: 12_922, settledP90: 20_000 }, fullOutcome: { expected: 12_922, adverse: 0 } as never,
      supported: null, read,
    });
    expect(support!.basis).not.toBe('SUPPORTED');
    expect(support!.basis).toBe('ASSUMPTION_ONLY');
    // On proven facts alone: one buyer × $150, the "$150 of the $10,000" the owner's proxy reported.
    const rebuilt = evidencedReach([{ opportunityId: one.opportunity.id, scope: 'COUNTED', pathway, demand: null }], 'GROSS_RECEIPTS');
    expect(rebuilt.total).toBe(150);
  });

  it('wst_2e93: an SBIR Phase I award of $150,000 is an award, never the price of writing the proposal', async () => {
    const one = await model({
      title: 'Closing opening: SBIR/STTR applicant small businesses · Phase I proposal writing', payer: 'SBIR/STTR applicant small businesses',
      priceCents: 15_000_000, price: 'NIH SBIR Phase I awards are up to $150,000 for six to twelve months of feasibility research.',
    });
    expect(one.price.measures).toBe('AWARD');
    expect(one.price.provenance).toBe('UNKNOWN');
    expect(one.price.value).toBeNull();
    // No bounds: an award is not a range the buyer's price falls in.
    expect(one.price.low).toBeNull();
    expect(one.price.high).toBeNull();
    const pathway = pathwayOf(one, null, ctx);
    expect(pathway.revenuePerDeal.status).not.toBe('PROVEN');
    expect(evidencedReach([{ opportunityId: one.opportunity.id, scope: 'COUNTED', pathway, demand: null }], 'GROSS_RECEIPTS').total).toBe(0);
    expect(paymentNatureOf('The SBIR Phase I award of $150,000 funds the feasibility study.').nature).toBe('GRANT');
    expect(paymentNatureOf('$150,000 Phase I awards are made to about 400 small businesses a year.').nature).toBe('GRANT');
  });

  it('wst_a532: a PA DGS contract total and PA Preferred grants are no price bounds, so no unknown "brings it into the leading combination"', async () => {
    const dgs = await model({
      title: 'Pennsylvania DGS (Commonwealth of Pennsylvania) has a statewide document services need', payer: 'Pennsylvania DGS',
      revenueRange: 'The PA DGS contract total is $1,000,000–$5,000,000 over the term.',
    });
    expect(dgs.price.measures).toBe('AGGREGATE');
    expect([dgs.price.value, dgs.price.low, dgs.price.high]).toEqual([null, null, null]);
    const grants = await model({
      title: 'Buyer request: PA Preferred licensees · grant-funded marketing', payer: 'PA Preferred licensees',
      revenueRange: 'PA Preferred grants of $10,000 to $500,000 are available to licensees.',
    });
    expect(grants.price.measures).toBe('AWARD');
    expect([grants.price.value, grants.price.low, grants.price.high]).toEqual([null, null, null]);
    const pathways = [pathwayOf(dgs, null, ctx), pathwayOf(grants, null, ctx)];
    const swings = informationValue(pathways, { remaining: 1, daysLeft: 30, outreachPerDay: 300, leaders: new Set(), marginal: 0 });
    expect(swings.filter((s) => s.variable === 'price')).toEqual([]);
    expect(readPriceEvidence('The PA DGS contract total is $1,000,000–$5,000,000.').direction).toBe('AGGREGATE_VALUE');
  });

  it('wst_2e93: a $599/month subscription is one period at $599, so a card carrying it at $10,000 is contested', async () => {
    const one = await model({
      title: 'Permit data subscription (Austin building permits)', payer: 'Contractors',
      priceCents: 1_000_000, revenueRange: 'Shovels sells the permit data subscription at $599/month (Basic plan).', revenueRangeKind: 'RECOMMENDATION',
    });
    expect(one.price.measures).toBe('PER_PERIOD');
    expect(one.price.value).toBeNull();
    expect(one.price.contested).toEqual({ card: 10_000, stated: 599 });
    expect(one.price.low).toBe(599);
    expect(pathwayOf(one, null, ctx).revenuePerDeal.status).not.toBe('PROVEN');
  });

  it('N4 (wst_a532): an unstated capital limit is not a $0 ceiling in the volume pass', () => {
    const lever = ACQUISITION_LEVERS.find((l) => l.kind === 'SENDING_CAPACITY')!;
    const plan = dailyVolumePlan(lever, 10, 30, { beforeProof: null, perWeek: null, capitalCeiling: null });
    expect(plan.sentence).not.toMatch(/\$0\b/);
    expect(plan.sentence).toMatch(/stated no capital limit/);
    // A limit the owner did state still binds as before.
    const stated = dailyVolumePlan(lever, 10, 30, { beforeProof: 0, perWeek: null, capitalCeiling: 50 });
    expect(stated.feasible).toBe(false);
    expect(stated.sentence).toMatch(/before proof/);
  });

  describe('positive controls: a real transaction still reaches the arithmetic', () => {
    it('a per-unit price with an order rate is PROVEN on both, and the leg can be supported', async () => {
      const one = await model({
        title: 'Monthly compliance audit pack for dental clinics', payer: 'Dental clinics',
        priceCents: 120_000, price: 'Clinics paid $1,200 per audit pack; 14 clinics bought it last quarter.',
        volume: 'About 40 orders a month are placed for this audit pack.',
      });
      expect(one.price.measures).toBe('PER_TRANSACTION');
      expect(one.price.provenance).toBe('EVIDENCE');
      expect(one.volume.measures).toBe('TRANSACTIONS');
      expect(one.volume.provenance).toBe('EVIDENCE');
      expect(one.population).toBeNull();
      const pathway = pathwayOf(one, null, ctx);
      expect(pathway.revenuePerDeal.status).toBe('PROVEN');
      expect(pathway.volume.status).toBe('PROVEN');
      expect(pathway.gaps).not.toContain('VOLUME_UNEVIDENCED');
      expect(pathway.gaps).not.toContain('SMALL_TICKET_VOLUME_UNKNOWN');
    });

    it('a population × a rate measured on this offer is a derived transaction volume', async () => {
      const one = await model({
        title: 'Monthly compliance report for property managers', payer: 'Property managers',
        priceCents: 400_000, price: 'Property managers paid $4,000 for the compliance report.',
        volume: '400 property managers are listed in the state directory.',
        conversionRates: '12 signed from 60 quotes sent to listed property managers.',
      });
      expect(one.population).toBe(400);
      expect(one.close.provenance).toBe('HISTORICAL');
      expect(one.volume.measures).toBe('TRANSACTIONS');
      expect(one.volume.provenance).toBe('HISTORICAL');
      expect(one.volume.value).toBeGreaterThanOrEqual(1);
      expect(one.volume.value).toBeLessThan(400);
      expect(one.volume.note).toMatch(/derived/);
      expect(pathwayOf(one, null, ctx).volume.status).toBe('PROVEN');
    });

    it('the price classifier leaves real prices alone', () => {
      expect(priceMeasure({ direction: 'SALE' }, { nature: 'PURCHASE' }, 'Clinics paid $1,200 per audit pack.', 'Audit pack', 'USD')).toBe('PER_TRANSACTION');
      expect(priceMeasure({ direction: 'SALE' }, { nature: 'PURCHASE' }, 'Contractors pay $149 a month for the feed.', 'Permit feed', 'USD')).toBe('PER_PERIOD');
      // A contract award is a purchase by the awarding body; a writer's fee for an award application is a price.
      expect(paymentNatureOf('The state awarded a $480,000 contract for road resurfacing after a bid.').nature).toBe('PURCHASE');
      expect(paymentNatureOf('Proposal writers charge $5,000 to prepare an SBIR application for a Phase I award of up to $150,000.').nature).toBe('PURCHASE');
      expect(readPriceEvidence('Applicants paid a consultant $4,500 per SBIR proposal.').direction).not.toBe('PAYOUT');
    });
  });
});
