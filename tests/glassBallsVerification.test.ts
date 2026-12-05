/**
 * Glass balls G3 verification (N1) and G2 investigation (M5 regression), independent evaluation 2026-12-05 17:00Z,
 * 3 of 3 cash goals.
 *
 * N1: a card's evidence said its own source contradicts the offer — "a $2,500/month part-time job post, not the
 * proposed one-time fixed-price pack; … roles are already filled" (wst_5e3a), "MWDOC is not a system serving under
 * 10,000 people, so the population does not match … its RFP closed 2025-12-17" (wst_a532), "the proposal's fulfilment
 * mode (3D model) does not match this work" (wst_2e93) — while the plan's `ready` line showed buyer, price and cash
 * PROVEN, the opening was counted as supported and the committee passed. The one mechanism: a gated claim reached a
 * card field as its own sentence, and the field read as PROVEN because a claim stood behind it, whatever the sentence
 * said. The judgement was recorded and never read back.
 *
 * M5: "Klaviyo publishes a free plan …" became the fulfiller "Klaviyo" (a tool the merchant holds; nobody named writes
 * the campaigns), and a leg lacking FULFILMENT still emitted "The owner delivers the work to each buyer personally".
 *
 * Shapes, differing in industry, mechanism and geography: US e-commerce email campaigns from a job post (wst_5e3a),
 * a California public water agency's report under an RFP (wst_a532), a US knowledge-work Notion build whose source is a
 * 3D-model job (wst_2e93), and two the planner never saw: a German dental clinic translation tender that is closed and an
 * Australian landscaping subcontract whose channel names no address. A clean Canadian bookkeeping card is the control
 * that must keep its PROVEN facts.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { contestedCard, fulfillerIsOwner, modelOpportunity, type ModelInput, type ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import { namesOnlyATool, sourceContradiction } from '../server/services/cash/sourceFit.ts';
import { contestedRequirements, legFeasibility, pathwayOf } from '../server/services/goals/pathways.ts';
import { openingMember, recordFulfiller } from '../server/services/goals/arrangementSteps.ts';
import { reviewRole, type CommitteeInput } from '../server/services/goals/committee.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import type { CashCardFact } from '../server/domain/types.ts';

/* ------------------------------------------------------------------ */
/* The reading of what a card's evidence says against its opening      */
/* ------------------------------------------------------------------ */

describe('sourceContradiction: a sentence that says its source does not fit the opening', () => {
  it.each([
    ['wst_5e3a: another offer shape, roles filled', 'The source is a $2,500/month part-time job post dated 2026-07-17, not the proposed one-time fixed-price pack; copywriting and strategy roles are already filled.'],
    ['wst_a532: another population', 'MWDOC is a wholesale water district; it is not a system serving under 10,000 people, so the population does not match.'],
    ['wst_a532: the request is closed', 'MWDOC issued the CCR support request; its RFP closed 2025-12-17.'],
    ['wst_2e93: another fulfilment mode', "The proposal's fulfilment mode (3D model) does not match this work."],
    ['novel: a German dental tender that is closed', 'Zahnärztekammer Nordrhein translation services: the tender closed on 2026-09-30 and was awarded.'],
    ['novel: a mismatch stated plainly', 'Mismatch: the listing is for commercial lawn contracts, not residential garden design.'],
  ])('%s → the whole opening', (_name, text) => {
    const c = sourceContradiction(text);
    expect(c?.scope).toBe('OPENING');
    expect(c!.quote.length).toBeGreaterThan(0);
  });

  it.each([
    ['wst_5e3a: a channel that names no address', 'The posting is on a job board; the channel names no email address.'],
    ['wst_5e3a: delivery unknown', 'Shopify store owners pay for campaign work; delivery unknown.'],
    ['novel: an Australian subcontract whose payer is unverified', 'A Brisbane landscaping firm subcontracts maintenance; the payer is unverified.'],
  ])('%s → that field only', (_name, text) => {
    expect(sourceContradiction(text)?.scope).toBe('FIELD');
  });

  it.each([
    'Small Shopify stores pay $800–$1,500 for a done-for-you holiday email campaign (agency price page, 2026-11-02).',
    'The 2024 RFP closed with 4 bids between $9,000 and $14,000 (bid tabulation).',
    'Ontario bookkeeping clients pay CAD 350 a month for monthly reconciliation (firm price list, 2026-10).',
    'Payment is net-15 by bank transfer after delivery.',
    'The listing asks for a three-page Notion workspace for a 12-person consultancy, budget $600.',
  ])('ordinary evidence says nothing against its opening: %s', (text) => {
    expect(sourceContradiction(text)).toBeNull();
  });
});

describe('namesOnlyATool: a tool is not a fulfiller', () => {
  it.each([
    'Klaviyo publishes a free plan (up to 250 active profiles, 500 emails/month) and paid Email plans from $20/month for 500 contacts',
    'A self-serve tool that could fulfil the work: Hyperleap publishes an HVAC AI website front desk at $40/month (Plus), $10',
    'Canva Pro subscription with a template library',
    'Notion AI app on the Plus plan, $10 per seat',
  ])('names only a tool: %s', (text) => {
    expect(namesOnlyATool(text)).toBe(true);
  });

  it.each([
    'Upwork freelancers who write Klaviyo flows for Shopify stores',
    'A Klaviyo-certified email agency (quoted $400 a campaign)',
    'Mountaineer Heating and Cooling, a 15-employee HVAC installer',
    'Acme Translation Ltd',
    'A Brisbane landscaping subcontractor',
  ])('names somebody who does the work: %s', (text) => {
    expect(namesOnlyATool(text)).toBe(false);
  });
});

describe('contestedCard: a contested fact is a proposal, never evidence', () => {
  const fact = (field: string, value: string, kind: CashCardFact['kind'] = 'EVIDENCE'): CashCardFact => ({
    id: `ccf_${field}`, projectId: 'p', opportunityId: 'cop_x', field, kind, value, claimId: kind === 'EVIDENCE' ? `clm_${field}` : null,
    needId: null, basis: null, assumptions: null, uncertainty: null, decidedBy: 'BRAIN', createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z',
  });

  it('a whole-opening contradiction demotes every EVIDENCE fact on the card, and leaves a person\'s word alone', () => {
    const card = contestedCard([
      fact('price', 'The source is a $2,500/month part-time job post, not the proposed one-time fixed-price pack.'),
      fact('payer', 'Shopify store owners'),
      fact('timeToFirstCash', 'Paid within 7 days'),
      fact('fulfillment', 'The owner, personally', 'PERSON'),
    ]);
    expect(card.contests).toEqual([expect.objectContaining({ field: 'price', scope: 'OPENING' })]);
    expect(card.fact('price')!.kind).toBe('RECOMMENDATION');
    expect(card.fact('payer')!.kind).toBe('RECOMMENDATION');
    expect(card.fact('timeToFirstCash')!.kind).toBe('RECOMMENDATION');
    expect(card.fact('payer')!.basis).toMatch(/^contested: /);
    expect(card.fact('fulfillment')!.kind).toBe('PERSON');
  });

  it('a field contradiction demotes its own fact only', () => {
    const card = contestedCard([fact('access', 'A job board posting; the channel names no email address.'), fact('price', '$1,000 a pack'), fact('payer', 'Shopify store owners')]);
    expect(card.fact('access')!.kind).toBe('RECOMMENDATION');
    expect(card.fact('price')!.kind).toBe('EVIDENCE');
    expect(card.fact('payer')!.kind).toBe('EVIDENCE');
  });

  it('a clean card is untouched', () => {
    const card = contestedCard([fact('price', 'CAD 350 a month'), fact('payer', 'Ontario small businesses')]);
    expect(card.contests).toEqual([]);
    expect(card.fact('price')!.kind).toBe('EVIDENCE');
  });

  it('contested requirements: the whole opening loses its purchase and its offer, and each field its own requirement', () => {
    expect(contestedRequirements([{ field: 'price', scope: 'OPENING' }])).toEqual(['MECHANISM', 'OFFER']);
    expect(contestedRequirements([{ field: 'fulfillment', scope: 'OPENING' }])).toEqual(['MECHANISM', 'OFFER', 'FULFILMENT']);
    expect(contestedRequirements([{ field: 'access', scope: 'FIELD' }])).toEqual(['ACQUISITION']);
    expect(contestedRequirements([{ field: 'timeToFirstCash', scope: 'FIELD' }])).toEqual(['PAYMENT']);
  });
});

/* ------------------------------------------------------------------ */
/* Through the real card read, the pathway, the leg and the committee  */
/* ------------------------------------------------------------------ */

interface Shape {
  name: string;
  title: string;
  payer: string;
  priceCents: number;
  currency: string;
  facts: Record<string, string>;
  fulfillmentOwner?: string;
  /** Expected: the card's own evidence contests it. */
  contested: 'OPENING' | 'FIELD' | null;
}

const SHAPES: Shape[] = [
  {
    name: 'wst_5e3a: US e-commerce email pack whose source is a part-time job post',
    title: 'Done-for-you holiday/January email campaigns for small Shopify stores',
    payer: 'Small Shopify store owners',
    priceCents: 100_000,
    currency: 'USD',
    facts: {
      payer: 'A Shopify apparel store hiring for email marketing.',
      price: 'The source is a $2,500/month part-time job post dated 2026-07-17, not the proposed one-time fixed-price pack; copywriting and strategy roles are already filled.',
      timeToFirstCash: 'Paid within 7 days of each monthly invoice.',
      access: 'The posting is on a job board; the channel names no email address.',
      offer: 'Holiday and January Klaviyo campaign pack',
    },
    fulfillmentOwner: 'Klaviyo publishes a free plan (up to 250 active profiles, 500 emails/month) and paid Email plans from $20/month',
    contested: 'OPENING',
  },
  {
    name: 'wst_a532: California water agency CCR whose payer is outside the population and whose RFP closed',
    title: 'Consumer Confidence Report preparation for small community water systems',
    payer: 'Community water systems serving under 10,000 people',
    priceCents: 62_500,
    currency: 'USD',
    facts: {
      payer: 'MWDOC is a wholesale water district; it is not a system serving under 10,000 people, so the population does not match.',
      price: 'MWDOC budgeted $625 per member-agency CCR; its RFP closed 2025-12-17.',
      timeToFirstCash: 'Net-30 after acceptance.',
      access: 'Procurement portal of the district',
      offer: 'Annual CCR drafted to the state template',
    },
    fulfillmentOwner: 'The water system owner prepares and certifies the report',
    contested: 'OPENING',
  },
  {
    name: 'wst_2e93: US Notion workspace build whose source is a 3D-model job',
    title: 'Notion operations workspace for small consultancies',
    payer: 'Small consultancies',
    priceCents: 60_000,
    currency: 'USD',
    facts: {
      payer: 'A 12-person consultancy posting on a freelance board',
      price: 'Budget $600 for the job.',
      timeToFirstCash: 'Marketplace releases payment 5 days after approval.',
      access: 'Freelance marketplace listing',
      offer: 'Notion workspace build',
      fulfillment: "The proposal's fulfilment mode (3D model) does not match this work.",
    },
    fulfillmentOwner: 'A Notion-certified consultant (quoted)',
    contested: 'OPENING',
  },
  {
    name: 'novel: Australian landscaping subcontract whose channel names no address',
    title: 'Garden maintenance subcontracting for Brisbane strata managers',
    payer: 'Brisbane strata managers',
    priceCents: 45_000,
    currency: 'USD',
    facts: {
      payer: 'Brisbane strata managers buy recurring garden maintenance.',
      price: 'Strata managers pay AUD 450 a visit (published rate card of a strata services firm, 2026-10).',
      timeToFirstCash: 'Invoices paid within 14 days.',
      access: 'The strata directory lists firms; the channel names no email address.',
      offer: 'Monthly garden maintenance visit',
    },
    fulfillmentOwner: 'A Brisbane landscaping subcontractor (quoted AUD 250 a visit)',
    contested: 'FIELD',
  },
  {
    name: 'control: Canadian bookkeeping card with clean evidence',
    title: 'Monthly bookkeeping reconciliation for Ontario small businesses',
    payer: 'Ontario small businesses',
    priceCents: 35_000,
    currency: 'USD',
    facts: {
      payer: 'Ontario small businesses buy monthly bookkeeping.',
      price: 'Clients pay $350 a month for monthly reconciliation (firm price list, 2026-10).',
      timeToFirstCash: 'Paid within 7 days of the monthly invoice.',
      access: 'The Ontario chamber of commerce member directory, with emails',
      offer: 'Monthly reconciliation',
      fulfillment: 'A Toronto bookkeeper (quoted $120 a month per client)',
    },
    fulfillmentOwner: 'A Toronto bookkeeper (quoted $120 a month per client)',
    contested: null,
  },
];

const committee = (legs: CommitteeInput['evidence']['legs']): CommitteeInput => ({
  evidence: { goalId: 'wst_x', objective: 'settled cash of $10,000 more within 30 days', remaining: 10_000, daysLeft: 30, capitalCeiling: 2000, currency: 'USD', legs },
  claims: { reach: 0.9, reachBasis: 'COVERAGE', probability: null, portfolioBasis: 'COVERAGE', settledP50: 12_000, presentedHigh: 12_000, adverse: 75, pathwayP10: 1200, keptP50: 12_000, modelChallenge: null },
  tier: 'ROUTINE',
});

describe('a card whose own evidence contradicts it is contested, not supported', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `verify-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function model(shape: Shape): Promise<ModelledOpportunity> {
    const opp = await createOpportunity({
      projectId, cashModeId, ownerUserId: userId, title: shape.title, mechanism: 'PRODUCTIZED_SERVICE', currency: shape.currency,
      sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: [],
    });
    const fact = (field: string, value: string) => recordCardFact({ projectId, opportunityId: opp.id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${opp.id}`, decidedBy: 'BRAIN' });
    await fact(CAPTURE_KEY, 'Sell the work.');
    await updateOpportunity(opp.id, {
      price_cents: shape.priceCents, offer_scope: shape.facts['offer'] ?? shape.title, payer: shape.payer, reachable_channel: shape.facts['access'] ?? null,
      ...(shape.fulfillmentOwner ? { fulfillment_owner: shape.fulfillmentOwner } : {}),
    });
    for (const [field, value] of Object.entries(shape.facts)) await fact(field, value);
    if (shape.fulfillmentOwner && !shape.facts['fulfillment']) await fact('fulfillment', shape.fulfillmentOwner);
    const modelled = await modelOpportunity((await getOpportunity(opp.id))!, 0, 'QUALIFIED', shape.currency, [], null, new Date(), 30);
    if ('reason' in modelled) throw new Error(modelled.reason);
    return modelled;
  }

  const ctx = { remaining: 10_000, daysLeft: 30, currency: 'USD', perArrangement: null, outreachPerDay: 300, permissionsMissing: [], now: new Date('2026-12-05T17:00:00Z'), capabilities: null };

  it.each(SHAPES.filter((s) => s.contested === 'OPENING'))('$name: no input it reaches is PROVEN, it is not supported or sellable, and the committee fails it', async (shape) => {
    const modelled = await model(shape);
    expect(modelled.contested?.some((c) => c.scope === 'OPENING')).toBe(true);
    // The price is an assumption the plan must settle, never a price buyers are shown to pay.
    // (Where the price reader already refused the figure as no price at all, it stays UNKNOWN, which is stronger.)
    expect(['ASSUMPTION', 'UNKNOWN']).toContain(modelled.price.provenance);
    if (modelled.price.provenance === 'ASSUMPTION') expect(modelled.price.note).toMatch(/^contested: /);
    expect(modelled.daysToCash.provenance).not.toBe('EVIDENCE');
    const p = pathwayOf(modelled, null, ctx);
    for (const f of [p.buyer, p.offer, p.revenuePerDeal, p.daysToCash, p.fulfiller]) expect(f.status).not.toBe('PROVEN');
    // Every fact it reaches that holds a value is marked contested; an unknown one states nothing to contest.
    for (const f of [p.buyer, p.offer, p.revenuePerDeal, p.daysToCash]) if (f.status !== 'UNKNOWN') expect(f.contested).toBeTruthy();
    expect(p.buyer.contested).toBeTruthy();
    expect(p.gaps).toContain('SOURCE_CONTRADICTS');
    expect(p.executable).toBe(false);
    expect(p.moves.some((m) => m.action === 'SELL')).toBe(false);
    const leg = legFeasibility(p.opportunityId, p);
    expect(leg.supported).toBe(false);
    expect(leg.lacks).toEqual(expect.arrayContaining(['MECHANISM', 'OFFER']));
    const skeptic = reviewRole('SKEPTIC', committee([{ opportunityId: p.opportunityId, scope: 'COUNTED', pathway: p, demand: null }]));
    expect(skeptic.verdict).toBe('FAIL');
    expect(skeptic.defects.some((d) => d.critical && /own evidence contradicts it/.test(d.why))).toBe(true);
  });

  it('novel: a field contradiction contests that field only, and the leg lacks exactly what it reaches', async () => {
    const shape = SHAPES.find((s) => s.contested === 'FIELD')!;
    const modelled = await model(shape);
    expect(modelled.contested).toEqual([expect.objectContaining({ field: 'access', scope: 'FIELD' })]);
    expect(modelled.price.provenance).toBe('EVIDENCE');
    const p = pathwayOf(modelled, null, ctx);
    expect(p.channel.contested).toBeTruthy();
    expect(p.channel.status).not.toBe('PROVEN');
    expect(p.revenuePerDeal.status).toBe('PROVEN');
    const leg = legFeasibility(p.opportunityId, p);
    expect(leg.lacks).toContain('ACQUISITION');
    expect(leg.lacks).not.toContain('OFFER');
  });

  it('control: a clean card keeps its PROVEN facts and is supported on them', async () => {
    const shape = SHAPES.find((s) => s.contested === null)!;
    const modelled = await model(shape);
    expect(modelled.contested).toBeUndefined();
    expect(modelled.price.provenance).toBe('EVIDENCE');
    const p = pathwayOf(modelled, null, ctx);
    expect(p.gaps).not.toContain('SOURCE_CONTRADICTS');
    expect(p.revenuePerDeal.status).toBe('PROVEN');
    expect(p.fulfiller.status).toBe('PROVEN');
    expect(p.revenuePerDeal.contested).toBeUndefined();
    const skeptic = reviewRole('SKEPTIC', committee([{ opportunityId: p.opportunityId, scope: 'COUNTED', pathway: p, demand: null }]));
    expect(skeptic.defects.some((d) => /own evidence contradicts it/.test(d.why))).toBe(false);
  });

  it('wst_5e3a: a tool named as the fulfiller names nobody, so the leg lacks FULFILMENT and no supplier delivers', async () => {
    // The tool alone, on an otherwise clean card, so only M5 decides the fulfiller.
    const shape: Shape = { ...SHAPES[0]!, facts: { payer: 'Small Shopify store owners buy holiday campaigns.', price: 'Stores pay $1,000 for a holiday campaign pack (agency price page, 2026-11).', timeToFirstCash: 'Paid within 7 days.', access: 'Shopify Partner directory, with emails', offer: 'Holiday campaign pack' }, contested: null };
    const modelled = await model(shape);
    // The FULFILMENT link never reads "a source says so" for a tool.
    expect(modelled.fulfilledBy).toBeNull();
    const p = pathwayOf(modelled, null, ctx);
    expect(p.fulfiller.status).toBe('UNKNOWN');
    expect(p.fulfiller.basis).toMatch(/names a tool/);
    expect(p.gaps).toContain('NO_SUPPLIER');
    expect(legFeasibility(p.opportunityId, p).lacks).toContain('FULFILMENT');
    expect(openingMember(modelled, p, null).fulfils.by).toBe('NOBODY');
  });
});

/* ------------------------------------------------------------------ */
/* "The owner delivers" is never emitted where FULFILMENT is lacking   */
/* ------------------------------------------------------------------ */

describe('the owner is given the delivery only where a fulfiller is established', () => {
  const input = (value: number | null): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: value === null ? null : { kind: 'CLAIM', ref: 'clm_x' }, note: '' });
  const opening = (fulfillmentOwner: string | null) =>
    ({
      opportunity: { id: 'cop_ccr', title: 'CCR preparation', sourceClaimId: 'clm_src', fulfillmentOwner, requiredCapabilities: [] },
      price: input(625), directCost: input(null), daysToCash: input(30), hours: input(3), close: input(null), respond: input(null), fulfilledBy: null, agreedDeals: 0,
    }) as unknown as ModelledOpportunity;
  const pathway = (status: 'PROVEN' | 'ESTIMATED' | 'UNKNOWN', basis = 'who does the work') => ({ producedBy: null, fulfiller: { value: null, low: null, high: null, status, basis }, acquisitionCost: { value: 0, low: 0, high: 0, status: 'ESTIMATED' as const, basis: 'owned channel' } });

  it('wst_a532: an owner-worded fulfiller on a leg whose pathway found nobody is nobody, never the owner', () => {
    const m = openingMember(opening('The owner, personally'), pathway('UNKNOWN', 'the card names the buyer itself as who does the work, which names nobody') as never, null);
    expect(m.fulfils).toEqual({ by: 'NOBODY', why: 'the card names the buyer itself as who does the work, which names nobody' });
  });

  it('no transaction record read: the owner is not given the delivery', () => {
    expect(openingMember(opening('The owner, personally'), null, null).fulfils.by).toBe('NOBODY');
  });

  it('a fulfiller established as the owner is still the owner', () => {
    expect(openingMember(opening('The owner, personally'), pathway('ESTIMATED') as never, null).fulfils).toEqual({ by: 'OWNER', hours: 3 });
  });

  it("somebody else's owner is not the goal's owner", () => {
    expect(fulfillerIsOwner('The water system owner prepares and certifies the report')).toBe(false);
    expect(fulfillerIsOwner('Each store owner writes their own campaigns')).toBe(false);
    expect(fulfillerIsOwner('The owner, personally')).toBe(true);
    expect(fulfillerIsOwner('Our owner')).toBe(true);
  });

  it('the record reading: a tool names nobody', () => {
    expect(recordFulfiller({ fulfillmentOwner: 'Klaviyo publishes a free plan (up to 250 active profiles)', requiredCapabilities: [] }).by).toBe('NOBODY');
    expect(recordFulfiller({ fulfillmentOwner: 'Upwork freelancers who write Klaviyo flows', requiredCapabilities: [] }).by).toBe('PROVIDER');
  });
});
