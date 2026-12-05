/**
 * Glass balls M1 (G4/L4 quantification), 2026-12-05: a count of buyers — a list a
 * plan can reach, a register, or a census of a whole economy — was read as the
 * number of deals the plan closes. In wst_5e3a and wst_a532 "12 reachable buyers,
 * each buying about every 30 days" became 12 deals in the allocator's pessimistic
 * tranche ($11,820 = 12 × $985) and "12×985" in the committee's rebuild "from
 * proven facts alone"; in wst_2e93 an Economic Census count of 92,572 HVAC firms
 * stood behind the deals the plan counted.
 *
 * The one mechanism: the count sat in the deal cap (`volume`), and the contacts a
 * strategy makes were bounded by nothing, so contacts × reply × close exceeded the
 * cap in nearly every world and the cap — the population — was the deal count.
 * Now the population bounds the prospects asked (`contactsWithin`), so a counted
 * market's deals are its buyers × reply × close, and a rebuild from proven facts
 * counts its buyers as one proven deal unless a conversion is measured.
 *
 * Shapes: a consumer-facing e-commerce service sold to a US store list (the
 * production failure), a B2B trade-services census (US Economic Census), a public
 * procurement register (UK councils on a framework), a consumer newsletter
 * marketplace (Australia), and an order rate that must keep its old reading.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { modelOpportunity, type ModelInput, type ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import { contactsWithin } from '../server/services/cash/volume.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import { agreedProven, pathwayOf } from '../server/services/goals/pathways.ts';
import { evidencedReach } from '../server/services/goals/committee.ts';
import { demandWorlds } from '../server/services/goals/portfolio.ts';
import { conservative } from '../server/services/goals/plan.ts';

const fixed = (value: number): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: null, note: 'fixed' });

interface Shape {
  name: string;
  title: string;
  payer: string;
  industry: string | null;
  price: string;
  priceCents: number;
  volume: string;
  population: number;
  census: boolean;
}

const SHAPES: Shape[] = [
  {
    name: 'production shape: a US Shopify store list (wst_5e3a / wst_a532)',
    title: 'Done-for-you holiday/January email campaigns for small Shopify stores',
    payer: 'Small Shopify store owners',
    industry: 'E-commerce marketing',
    price: '$985',
    priceCents: 98_500,
    volume: '12 Shopify store owners are listed in the partner directory; each buys monthly.',
    population: 12,
    census: false,
  },
  {
    name: 'B2B trade-services census: US HVAC contractors in the Economic Census (wst_2e93)',
    title: 'AI chat assistant for HVAC contractors',
    payer: 'HVAC contractors',
    industry: 'HVAC contracting',
    price: '$275',
    priceCents: 27_500,
    volume: 'The Economic Census counts 92,572 HVAC contractors in the United States.',
    population: 92_572,
    census: true,
  },
  {
    name: 'public procurement register: UK councils on a framework supplier list',
    title: 'Accessibility remediation of council PDF documents',
    payer: 'UK local councils',
    industry: 'Public sector document services',
    price: '£1,200',
    priceCents: 120_000,
    volume: '40 councils are registered on the framework list; each orders quarterly.',
    population: 40,
    census: false,
  },
  {
    name: 'consumer marketplace: an Australian newsletter of craft buyers (never seen before)',
    title: 'Printable craft pattern bundles for newsletter subscribers',
    payer: 'Craft hobbyists',
    industry: 'Consumer crafts',
    price: '$19',
    priceCents: 1_900,
    volume: '900 subscribers are on the Australian craft newsletter list; each buys monthly.',
    population: 900,
    census: false,
  },
];

describe('a counted population bounds the prospects asked, never the deals', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `population-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function model(shape: Pick<Shape, 'title' | 'payer' | 'industry' | 'price' | 'priceCents' | 'volume'>): Promise<ModelledOpportunity> {
    const opp = await createOpportunity({
      projectId, cashModeId, ownerUserId: userId, title: shape.title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
      sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: [],
    });
    const fact = (field: string, value: string) => recordCardFact({ projectId, opportunityId: opp.id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${opp.id}`, decidedBy: 'BRAIN' });
    await fact(CAPTURE_KEY, 'Sell the work.');
    await updateOpportunity(opp.id, { price_cents: shape.priceCents, offer_scope: shape.title, payer: shape.payer, ...(shape.industry ? { industry: shape.industry } : {}) });
    await fact('price', shape.price);
    await fact('buyerVolume', shape.volume);
    const modelled = await modelOpportunity((await getOpportunity(opp.id))!, 0, 'QUALIFIED', 'USD', [], null, new Date(), 30);
    if ('reason' in modelled) throw new Error(modelled.reason);
    return modelled;
  }

  const ctx = { remaining: 10_000, daysLeft: 30, currency: 'USD', perArrangement: null, outreachPerDay: 300, permissionsMissing: [], now: new Date('2026-12-05T12:10:00Z'), capabilities: null };

  it.each(SHAPES)('$name: the card read carries the population', async (shape) => {
    const modelled = await model(shape);
    expect(modelled.repeatable).toBe(true);
    expect(modelled.population).toBe(shape.population);
    if (shape.census) {
      // A census is never an established volume, and its note names the conversion the deals rest on.
      expect(modelled.volume.provenance).not.toBe('EVIDENCE');
      expect(modelled.volume.note).toMatch(/reply rate × close rate/);
    }
  });

  it.each(SHAPES)('$name: the demand worlds never ask more buyers than exist, and the pessimistic deals are a share of them', async (shape) => {
    const modelled = await model(shape);
    // Generous outreach, and an unmeasured conversion at the model's own swept bounds.
    const w = demandWorlds({ ...modelled, daysToCash: fixed(1) }, 1, 30, fixed(500), 2000, 7);
    for (const contacted of w.contacted) expect(contacted).toBeLessThanOrEqual(shape.population);
    const sorted = [...w.deals].sort((a, b) => a - b);
    const p10 = sorted[Math.floor(sorted.length * 0.1)]!;
    // Before the repair the list shapes read p10 = the whole population (12 of 12 in production).
    expect(p10).toBeLessThan(Math.min(shape.population, 200));
  });

  it('the production shape: 12 listed stores at an unmeasured conversion never make 12 pessimistic deals', async () => {
    const modelled = await model(SHAPES[0]!);
    const w = demandWorlds({ ...modelled, daysToCash: fixed(1) }, 1, 30, fixed(500), 4000, 3);
    const all = w.deals.filter((d) => d >= 12).length;
    // Every store agreeing needs every one to reply and close: a tail world, never the floor.
    expect(all / w.deals.length).toBeLessThan(0.1);
  });

  it.each(SHAPES)('$name: the rebuild from proven facts counts the buyers as one proven deal, not the population', async (shape) => {
    const modelled = await model(shape);
    const pathway = pathwayOf(modelled, null, ctx);
    expect(pathway.population).toBe(shape.population);
    const rebuilt = evidencedReach([{ opportunityId: modelled.opportunity.id, scope: 'COUNTED', pathway, demand: null }], 'GROSS_RECEIPTS');
    expect(rebuilt.byLeg[0]!.deals).toBeLessThanOrEqual(1);
  });

  it('a measured conversion turns the population into its measured share at the favourable end', async () => {
    const modelled = await model(SHAPES[3]!);
    const pathway = pathwayOf(modelled, null, ctx);
    const measured = { ...pathway, conversion: { value: 0.02, low: 0.01, high: 0.02, status: 'PROVEN' as const, basis: '18 orders from 900 subscribers' } };
    const rebuilt = evidencedReach([{ opportunityId: modelled.opportunity.id, scope: 'COUNTED', pathway: measured, demand: null }], 'GROSS_RECEIPTS');
    expect(rebuilt.byLeg[0]!.deals).toBe(18);
  });

  it('a measured funnel held as a range counts like a measured point; an unmeasured estimate does not (release gate, 2026-12-05)', async () => {
    const modelled = await model(SHAPES[3]!);
    const pathway = pathwayOf(modelled, null, ctx);
    const leg = (conversion: typeof pathway.conversion, volumeHigh: number) => evidencedReach([{ opportunityId: modelled.opportunity.id, scope: 'COUNTED', pathway: { ...pathway, conversion, volume: { ...pathway.volume, value: volumeHigh, low: volumeHigh, high: volumeHigh, status: 'PROVEN' } }, demand: null }], 'GROSS_RECEIPTS').byLeg[0]!.deals;
    // A sized funnel (reply × close read from a published measurement) is a range, so its status is ESTIMATED.
    const range = { value: 0.03, low: 0.02, high: 0.04, status: 'ESTIMATED' as const, basis: 'reply estimated × close estimated: a published funnel', measured: true };
    expect(leg(range, 900)).toBe(Math.floor(900 * 0.04));
    // The volume (the deals the window holds) caps the buyers' share; the conversion is not applied to it again.
    expect(leg(range, 10)).toBe(10);
    // An unmeasured estimate (a convention range nobody published) is still only the one deal the buyer proves.
    expect(leg({ ...range, measured: false }, 900)).toBeLessThanOrEqual(1);
    expect(leg({ ...range, measured: undefined }, 900)).toBeLessThanOrEqual(1);
  });

  it('the conservative reading offers no more buyers than the population holds', async () => {
    const modelled = await model(SHAPES[2]!);
    // No `prospects` (the established-list cap): the population alone must bound who is offered.
    const one = { ...modelled, prospects: null, close: { ...fixed(0.5), provenance: 'HISTORICAL' as const }, daysToCash: fixed(1), capital: fixed(0), hours: fixed(0), directCost: fixed(0), price: fixed(1200), volume: fixed(200) };
    const read = conservative([{ one, deals: 200 }], { daysLeft: 30, capitalCeilingCents: null });
    // 40 councils at a measured 50% are 20 deals, never 200 × 50% capped at the volume.
    expect(read.settled).toBe(20 * 1200);
  });

  it('an order rate is not a population: its reading is unchanged', async () => {
    const modelled = await model({ ...SHAPES[0]!, volume: 'About 40 orders a month are placed for this service.' });
    expect(modelled.population).toBeNull();
    expect(contactsWithin(modelled, 5000)).toBe(5000);
    const pathway = pathwayOf(modelled, null, ctx);
    const rebuilt = evidencedReach([{ opportunityId: modelled.opportunity.id, scope: 'COUNTED', pathway, demand: null }], 'GROSS_RECEIPTS');
    expect(rebuilt.byLeg[0]!.deals).toBe(pathway.volume.high);
  });
});

describe('agreed money in the rebuild from proven facts: counted, at the conservative net, never on an unknown cost', () => {
  const unknownCost: ModelInput = { value: null, low: 0, high: 400, provenance: 'UNKNOWN', source: null, note: 'nobody established the cost' };
  const justifiedCost: ModelInput = {
    value: null, low: 100, high: 500, provenance: 'ASSUMPTION', source: null, note: 'reconstructed from comparables',
    inferred: { tier: 'COMPARABLE', justified: true, p10: 100, p50: 300, p90: 500, observations: 3 },
  };
  const terms = (directCost: ModelInput) => ({ agreedDeals: 3, agreedValue: 12_000, price: fixed(4_000), directCost });

  it('agreedProven holds the conservative net: the higher justified cost, never the lower', () => {
    // 3 agreed deals of work at the p90 cost of 500: 12,000 − 1,500, never 12,000 − 300.
    expect(agreedProven(terms(justifiedCost))).toEqual({ deals: 3, gross: 12_000, net: 10_500 });
    expect(agreedProven(terms(fixed(200)))!.net).toBe(12_000 - 600);
  });

  it('agreedProven gives no net when nobody established the cost, and nothing when no agreement is held', () => {
    expect(agreedProven(terms(unknownCost))).toEqual({ deals: 3, gross: 12_000, net: null });
    expect(agreedProven({ ...terms(fixed(200)), agreedDeals: 0, agreedValue: 0 })).toBeNull();
  });

  describe('through evidencedReach, on a counted market of 400 listed buyers at $4,000', () => {
    let projectId = '';
    let userId = '';
    let cashModeId = '';
    beforeEach(async () => {
      projectId = (await freshProject()).project.id;
      userId = (await createUser({ email: `agreed-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
      expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
      cashModeId = (await getCashMode(projectId))!.id;
    });

    async function listed() {
      const opp = await createOpportunity({
        projectId, cashModeId, ownerUserId: userId, title: 'Monthly compliance report for property managers', mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
        sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: [],
      });
      const fact = (field: string, value: string) => recordCardFact({ projectId, opportunityId: opp.id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${opp.id}`, decidedBy: 'BRAIN' });
      await fact(CAPTURE_KEY, 'Sell the report.');
      await updateOpportunity(opp.id, { price_cents: 400_000, offer_scope: 'One report', payer: 'Property managers' });
      await fact('price', '$4,000');
      await fact('buyerVolume', '400 property managers are listed in the state directory; each orders monthly.');
      const modelled = await modelOpportunity((await getOpportunity(opp.id))!, 0, 'QUALIFIED', 'USD', [], null, new Date(), 30);
      if ('reason' in modelled) throw new Error(modelled.reason);
      return pathwayOf(modelled, null, { remaining: 10_000, daysLeft: 30, currency: 'USD', perArrangement: null, outreachPerDay: 300, permissionsMissing: [], now: new Date('2026-12-05T12:10:00Z'), capabilities: null });
    }
    const rebuild = (pathway: Awaited<ReturnType<typeof listed>>, metric: 'GROSS_RECEIPTS' | 'NET_CASH') =>
      evidencedReach([{ opportunityId: 'cop_listed', scope: 'COUNTED', pathway, demand: null }], metric).byLeg[0]!;

    it('(a) agreed money larger than what the listed buyers prove is counted, never the 400 buyers × price', async () => {
      const pathway = await listed();
      expect(pathway.population).toBe(400);
      const without = rebuild(pathway, 'GROSS_RECEIPTS');
      expect(without.amount).toBeLessThanOrEqual(4_000);
      const read = rebuild({ ...pathway, agreed: agreedProven(terms(fixed(200))) }, 'GROSS_RECEIPTS');
      expect(read.amount).toBe(12_000);
      expect(read.deals).toBe(3);
    });

    it('(b) on a net target the agreed money counts at its conservative net', async () => {
      const pathway = await listed();
      const read = rebuild({ ...pathway, agreed: agreedProven(terms(justifiedCost)) }, 'NET_CASH');
      expect(read.amount).toBe(10_500);
    });

    it('(c) an agreement whose net nobody established is not proven net money', async () => {
      const pathway = await listed();
      const base = rebuild(pathway, 'NET_CASH');
      const read = rebuild({ ...pathway, agreed: agreedProven(terms(unknownCost)) }, 'NET_CASH');
      expect(read.amount).toBe(base.amount);
      expect(read.amount).toBeLessThan(12_000);
      // An absent net reads the same way.
      expect(rebuild({ ...pathway, agreed: { deals: 3, gross: 12_000, net: null } }, 'NET_CASH').amount).toBe(base.amount);
    });
  });
});

describe('contactsWithin', () => {
  it('bounds contacts by a population and leaves them alone without one', () => {
    expect(contactsWithin({ population: 12 }, 6900)).toBe(12);
    expect(contactsWithin({ population: 92_572 }, 6900)).toBe(6900);
    expect(contactsWithin({ population: null }, 6900)).toBe(6900);
    expect(contactsWithin({}, 6900)).toBe(6900);
  });
});
