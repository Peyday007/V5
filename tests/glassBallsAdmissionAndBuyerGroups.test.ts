/**
 * Glass balls M2 (G1 discovery) and M3 (G6 combination), repaired at their source (2026-12-05).
 *
 * The 21:30 independent evaluation of production 5cbd678 — after #1654 shipped a combination gate and a fold of one
 * offering — still found, in all three cash goals (wst_a5329340d2314da7b898, wst_2e937999ee3e4a83a7bb,
 * wst_5e3a85b8ae854e2a9cc4):
 *
 *   M2 — near-duplicates not merged: four Amazon A+ records with one fulfiller and one $1,200 price (cop_d894,
 *        cop_82c0, cop_e018, cop_1988), eight GBP records, five lead-safe records, SBIR twins cop_93e3 / cop_7b16, four
 *        HVAC chatbot records. #1654's identity compared whole columns by containment, so "Amazon Sellers" (read as one
 *        token) never contained anything, and two deliverables each carrying a detail never contained each other.
 *   M3 — the pathways' leading combination, the quant engine's simulated demand and "best", and the held plan
 *        admitting legs with no channel (cop_95f4, cop_6814), no price (cop_1fb4), a source that does not fit
 *        (cop_4648), cost above price (cop_6f9d: 200 against 149), none of the three (cop_bd15), and a channel of
 *        "null" (cop_8517). #1654's gate judged the plan's held combination only; every combination was built from
 *        every opening before it.
 *
 * The cases below are shaped like each goal's own records (their payers, offers, fulfillers and prices, from the
 * readings), plus novel objectives that must not merge.
 */
import { describe, expect, it } from 'vitest';
import { offeringGroups, offeringTwins, sameBuyers, sameOffering, type OfferingCard } from '../server/services/cash/offeringIdentity.ts';
import { buyerGroupTwins } from '../server/services/goals/legAdmission.ts';
import { legAdmissionOf, livingPortfolio, pathwayOf, readPathways, type BrainCapabilities, type TransactionPathway } from '../server/services/goals/pathways.ts';
import { evaluateGoalPortfolio, type PlannedOpening } from '../server/services/goals/portfolio.ts';
import { judgeAcceptance, legOfferings, type StrategyReading } from '../server/services/goals/plan.ts';
import type { CardContest, ModelInput, ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import type { CashOpportunity } from '../server/domain/types.ts';

type Row = { id: string } & OfferingCard;
const row = (id: string, payer: string, offerScope: string, extra: Partial<OfferingCard> = {}): Row => ({ id, payer, offerScope, currency: 'USD', ...extra });
const groupIds = (rows: Row[]) => offeringGroups(rows).map((g) => g.map((r) => r.id).sort()).sort((a, b) => a[0]!.localeCompare(b[0]!));

/* ------------------------------------------------------------------ */
/* M2: near-duplicates are one buyer group                             */
/* ------------------------------------------------------------------ */

describe('M2 offering identity: the records each goal held as separate buyers are one buyer group', () => {
  it('wst_a532 / wst_5e3a: four A+ content records with one fulfiller are one offering', () => {
    const rows = [
      row('cop_d894', 'Amazon Sellers', 'A+ content design (one design) for Amazon product listings', { fulfillmentOwner: 'Diya Malik (Dribbble)', priceCents: 120_000, title: 'A+ Content Design for Amazon Sellers' }),
      row('cop_82c0', 'Amazon third‑party sellers with no A+ content', 'One‑time A+ content design (5–7 modules)', { fulfillmentOwner: 'Dribbble designer Diya Malik (F76)', priceCents: 120_000, title: 'Amazon A+ Content Design' }),
      row('cop_e018', 'Amazon sellers', 'A+ content design package (5‑7 modules)', { fulfillmentOwner: 'Diya Malik on Dribbble, $110 per 5‑7 modules (F134)', priceCents: 200_000, title: 'Amazon A+ Content Design' }),
      row('cop_1988', 'Amazon sellers with brand registry', 'Standard A+ content design (5 modules)', { fulfillmentOwner: 'Dribbble designer – $110 per design (F54)', priceCents: 100_000, title: 'A+ Content Design for Amazon Sellers' }),
      row('cop_9f1c', 'Local businesses in Philadelphia (e.g., HVAC, plumbing)', 'Resale of community card ad slot (6x11 postcard)', { priceCents: 200_000 }),
    ];
    // The pair the evaluation named: the leading portfolio counted them as two buyer groups.
    expect(sameOffering(rows[0]!, rows[1]!)).toBe(true);
    expect(groupIds(rows)).toEqual([['cop_1988', 'cop_82c0', 'cop_d894', 'cop_e018']]);
  });

  it('wst_a532 / wst_5e3a: GBP optimization records sold at one price, however each names its local buyers, are one offering', () => {
    const rows = [
      row('cop_74d6', 'Local businesses in Philadelphia', 'One‑time Google Business Profile setup and optimization', { fulfillmentOwner: 'Merchynt Paige (F59)', priceCents: 30_000 }),
      row('cop_e499', 'Local businesses with Google Business Profiles', 'One‑time Google Business Profile setup and optimization', { fulfillmentOwner: "Cost input / fulfiller tool: Merchynt's Paige software is licensed", priceCents: 30_000 }),
      row('cop_be4e', 'Local businesses needing GBP optimization', 'One‑time GBP optimization', { fulfillmentOwner: 'Upwork freelancer', priceCents: 30_000 }),
      row('cop_7a94', 'Local service businesses (plumbers, HVAC, contractors) in Philadelphia', 'Done-for-you Google Business Profile setup and optimization for $300', { priceCents: 30_000 }),
      row('cop_45c3', 'Maine small businesses needing GBP setup/optimization', 'One‑time GBP setup and optimization using Merchynt’s Paige software', { priceCents: 30_000 }),
      row('cop_ce39', 'Small local businesses needing Google Business Profile optimization', 'Google Business Profile optimization', { fulfillmentOwner: "A Fiverr seller (gmb_special) offered a 'Google Business Profile' package", priceCents: 30_000 }),
      row('cop_85b2', 'Market: US local service businesses (Albuquerque, NM). 1 Internet', 'Done-for-you Google Business Profile optimization and review-request system', { priceCents: 30_000 }),
      // A different deliverable to the same local buyers stays apart.
      row('cop_c825', 'Local businesses in Philadelphia', 'AI chatbot setup (chatbot configuration, integration, training)', { fulfillmentOwner: 'Upwork freelancer', priceCents: 50_000 }),
    ];
    expect(groupIds(rows)).toEqual([['cop_45c3', 'cop_74d6', 'cop_7a94', 'cop_85b2', 'cop_be4e', 'cop_ce39', 'cop_e499']]);
  });

  it('wst_a532 / wst_5e3a: lead-safe certification records performed by one named supplier are one offering', () => {
    const rows = [
      row('cop_cd80', 'Philadelphia rental landlords needing lead‑safe certification', 'One‑time lead‑dust‑wipe certification (24‑48 h rush) performed by a certified technician', { fulfillmentOwner: 'Lead Safe Resources (certified technician) – cost $79', priceCents: 39_900 }),
      row('cop_44d6', 'Philadelphia rental landlords of pre-1978 buildings', 'Lead-safe certification booking service - I handle the entire process', { fulfillmentOwner: 'Named fulfiller: Lead Safe Resources (Philadelphia 19123)', priceCents: 35_000 }),
      row('cop_e109', 'Philadelphia landlords renewing rental licenses', 'Lead‑safe certification (inspection + dust wipe + certificate)', { fulfillmentOwner: 'Lead Safe Resources (901 N Penn Street, Philadelphia PA 19123)', priceCents: 20_000 }),
      row('cop_514d', 'Landlords with upcoming rental license renewal', 'Lead‑safe certification service (booking certified technician)', { fulfillmentOwner: 'Lead Safe Resources (901 N Penn Street, Philadelphia PA 19123)', priceCents: 20_000 }),
      row('cop_1aef', 'Philadelphia landlords of pre-1978 rental properties must obtain a certificate', 'Lead‑Safe certification for rental properties', { fulfillmentOwner: 'Lead Safe Resources lists itself on Thumbtack (Philadelphia)', priceCents: 7_900 }),
    ];
    expect(groupIds(rows)).toEqual([['cop_1aef', 'cop_44d6', 'cop_514d', 'cop_cd80', 'cop_e109']]);
  });

  it('wst_2e93: the SBIR twins (one harvested request read twice) and four HVAC chatbot records are one offering each', () => {
    const sbir = 'Closing opening: SBIR/STTR applicant small businesses · Phase I proposal writing';
    const rows = [
      row('cop_93e3', 'SBIR/STTR applicant small businesses', 'Deliver exactly what the published request asks for: The Department of Energy Phase I proposal', { title: sbir, priceCents: 15_000_000 }),
      row('cop_7b16', 'SBIR/STTR applicant small businesses', 'Deliver exactly what the published request asks for: Hawaii Phase 0 proposal support', { title: sbir, priceCents: 15_000_000 }),
      row('cop_c85b', 'A named HVAC contractor that deployed an AI website assistant', 'Done‑for‑you AI website chat assistant (Frontline AI) – one‑time setup plus monthly', { priceCents: 37_900, title: 'HVAC AI Chatbot Resell' }),
      row('cop_f8be', "Aaron's Services (Georgia) is a named US HVAC contractor that deployed an AI assistant", 'AI website chatbot assistant (Hyperleap or Frontline AI) setup', { priceCents: 29_700, title: 'HVAC AI Chatbot Resell via Cold Email' }),
      row('cop_7787', 'HVAC contractors', 'Done‑for‑you AI chatbot setup for $297/month', { fulfillmentOwner: 'Hyperleap (free plan) + subcontractor setup', priceCents: 29_700, title: 'HVAC AI Chatbot Setup' }),
      row('cop_412d', 'HVAC contractors in Texas', 'Frontline AI chat assistant with $379 upfront setup and $79/month', { fulfillmentOwner: 'Frontline AI', priceCents: 37_900, title: 'Frontline AI Chat Assistant' }),
      // A different deliverable to HVAC contractors stays its own offering.
      row('cop_ade2', 'HVAC contractors', 'Manual J residential load calculation report', { fulfillmentOwner: 'Cool Calc', priceCents: 25_000 }),
    ];
    expect(groupIds(rows)).toEqual([
      ['cop_412d', 'cop_7787', 'cop_c85b', 'cop_f8be'],
      ['cop_7b16', 'cop_93e3'],
    ]);
  });

  it('novel objectives stay apart: another place, another niche, another deliverable, another currency, a market word alone', () => {
    // Two places are two populations, vouched or not.
    expect(sameOffering(row('a', 'Philadelphia landlords', 'lead-safe certification', { priceCents: 20_000 }), row('b', 'Baltimore landlords', 'lead-safe certification', { priceCents: 20_000 }))).toBe(false);
    expect(sameOffering(row('a', 'Maine small businesses', 'GBP optimization', { priceCents: 30_000 }), row('b', 'Vermont small businesses', 'GBP optimization', { priceCents: 30_000 }))).toBe(false);
    // Two niches of one deliverable with nothing vouching for them stay two offerings.
    expect(sameOffering(row('a', 'Amazon sellers', 'A+ content design for apparel'), row('b', 'Amazon sellers', 'A+ content design for supplements'))).toBe(false);
    // EUR: one dental population buying two services is one buyer population, not one offering.
    const recall = { ...row('a', 'Zahnarztpraxen in München', 'patient recall SMS campaigns', { priceCents: 40_000 }), currency: 'EUR' };
    const reviews = { ...row('b', 'Zahnarztpraxen in München', 'Google review reply writing', { priceCents: 40_000 }), currency: 'EUR' };
    expect(sameOffering(recall, reviews)).toBe(false);
    expect(sameBuyers(recall, reviews)).toBe(true);
    // AUD vs CAD: the same words in two currencies are two markets.
    expect(sameOffering({ ...row('a', 'Toronto restaurant owners', 'menu allergen labelling pack'), currency: 'CAD' }, { ...row('b', 'Toronto restaurant owners', 'menu allergen labelling pack'), currency: 'AUD' })).toBe(false);
    // A single market word is joined only where a second identity vouches for it, and never across two places.
    expect(sameOffering(row('a', 'Landlords with expiring licences', 'lead-safe certification'), row('b', 'Philadelphia landlords', 'lead-safe certification'))).toBe(false);
    // Two different harvested requests to one population with different titles stay two openings.
    expect(sameOffering(row('a', 'City of Austin departments', 'Deliver exactly what the published request asks for: janitorial RFP 26-114', { title: 'Closing opening: City of Austin · janitorial services' }), row('b', 'City of Austin departments', 'Deliver exactly what the published request asks for: landscaping RFP 26-120', { title: 'Closing opening: City of Austin · landscaping services' }))).toBe(false);
  });

  it('offeringTwins keeps the caller\'s first record of each group and maps the others to it, without touching their records', () => {
    const rows = [
      row('cop_82c0', 'Amazon third‑party sellers with no A+ content', 'One‑time A+ content design (5–7 modules)', { fulfillmentOwner: 'Dribbble designer Diya Malik (F76)', priceCents: 120_000 }),
      row('cop_d894', 'Amazon Sellers', 'A+ content design (one design) for Amazon product listings', { fulfillmentOwner: 'Diya Malik (Dribbble)', priceCents: 120_000 }),
    ];
    const twins = offeringTwins(rows, (r) => r, (a, b) => (a.id === 'cop_d894' ? -1 : b.id === 'cop_d894' ? 1 : 0));
    expect([...twins]).toEqual([['cop_82c0', 'cop_d894']]);
    expect(rows).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ */
/* Modelled openings shaped like the readings                          */
/* ------------------------------------------------------------------ */

const fixed = (value: number, provenance: ModelInput['provenance'] = 'EVIDENCE'): ModelInput => ({ value, low: value, high: value, provenance, source: null, note: '' });
const swept = (low: number, high: number): ModelInput => ({ value: null, low, high, provenance: 'UNKNOWN', source: null, note: '' });
const CAPS: BrainCapabilities = { delivers: [], puzzleFormats: [] };

interface Shape {
  id: string;
  title: string;
  payer: string;
  offer: string;
  channel: string | null;
  fulfiller: string | null;
  price: ModelInput;
  cost?: ModelInput;
  contested?: CardContest[];
}

function modelled(s: Shape, index: number): ModelledOpportunity {
  return {
    opportunity: {
      id: s.id,
      projectId: 'prj_gb',
      title: s.title,
      payer: s.payer,
      offerScope: s.offer,
      reachableChannel: s.channel,
      fulfillmentOwner: s.fulfiller,
      buyingSignal: null,
      signalObservedAt: null,
      currency: 'USD',
      priceCents: s.price.value === null ? null : Math.round(s.price.value * 100),
      requiredCapabilities: [],
      opportunitySignal: null,
      expiresAt: null,
      state: 'EVIDENCE_CARD',
      validationRounds: 0,
      createdAt: '2026-12-01T00:00:00.000Z',
    } as unknown as CashOpportunity,
    index,
    tier: 'QUALIFIED',
    repeatable: true,
    price: s.price,
    capital: fixed(0),
    hours: fixed(1),
    daysToCash: fixed(7),
    close: fixed(0.25),
    respond: fixed(0.08),
    directCost: s.cost ?? fixed(50),
    volume: fixed(200),
    agreed: false,
    agreedValue: 0,
    agreedDeals: 0,
    fulfilledBy: null,
    competitiveAward: false,
    ...(s.contested ? { contested: s.contested } : {}),
  };
}

/** As the goal compose reads them: each leg's admission stamped with Brain's capabilities (`composeGoalModel`). */
it('reads a proved deliverable from the evidenced delivery statement without admitting physical or account work', () => {
  const caps = { delivers: ['spreadsheet'], puzzleFormats: [] };
  const opening = modelled({
    id: 'delivery-proof', title: 'Permit packages for solar installers', payer: 'Solar installers',
    offer: 'Interconnection permit packages', channel: 'Published installer email', fulfiller: null,
    price: fixed(400), cost: fixed(20),
  }, 1);
  const withDelivery = { ...opening, delivery: 'A spreadsheet Brain produces.' };
  expect(legAdmissionOf(opening, caps).lacks).toContain('FULFILLER');
  expect(legAdmissionOf(withDelivery, caps)).toEqual({ admitted: true, lacks: [] });
  expect(legAdmissionOf({ ...opening, delivery: 'Brain cannot produce the spreadsheet.' }, caps).lacks).toContain('FULFILLER');
  for (const offerScope of ['Solar panel installation', 'Google Business Profile management']) {
    const differentOffer = { ...withDelivery, opportunity: { ...withDelivery.opportunity, offerScope } };
    expect(legAdmissionOf(differentOffer, caps).lacks).toContain('FULFILLER');
  }
});

const composed = (shapes: Shape[]): PlannedOpening[] => shapes.map((s, i) => modelled(s, i + 1)).map((one) => ({ ...one, admission: legAdmissionOf(one, CAPS) }));

// wst_a532 (contribution of $1 in 30 days; Pennsylvania): the legs the leading combination and the held plan carried.
const A532: Shape[] = [
  { id: 'cop_95f4', title: 'Recurring outsourced work: PA insurance agencies & financial advisors', payer: 'PA insurance agencies & financial advisors', offer: 'done-for-you recurring back-office work', channel: null, fulfiller: 'Brain, with a person reviewing', price: fixed(499), cost: fixed(18.49) },
  { id: 'cop_6814', title: 'Recurring outsourced work: Florida condo associations 25+ units', payer: 'Florida condo associations 25+ units', offer: 'statutory record-keeping work', channel: null, fulfiller: 'Brain, with a person reviewing', price: fixed(2195), cost: fixed(81.47) },
  { id: 'cop_1fb4', title: 'Shopify Klaviyo Setup via Upwork', payer: 'Shopify store owners needing Klaviyo email flows', offer: 'Klaviyo email flow setup', channel: 'Cold email under US CAN-SPAM', fulfiller: 'Upwork freelancer at $500 per month', price: swept(1000, 2500), cost: fixed(500, 'ASSUMPTION') },
  { id: 'cop_4648', title: 'Missed-call text-back / AI receptionist setup', payer: 'Mountain home-service contractors', offer: 'missed-call text-back and AI receptionist setup', channel: 'Cold email via Instantly with a demo page', fulfiller: 'HighLevel agency partner', price: fixed(1000, 'ASSUMPTION'), cost: fixed(46, 'ASSUMPTION'), contested: [{ field: 'offer', scope: 'OPENING', quote: 'the source describes a different offer' } as CardContest] },
  { id: 'cop_6f9d', title: 'Lead Safe Certification VIP (24‑48h rush) via Thumbtack', payer: 'Landlords facing a licence deadline this week', offer: 'VIP rush lead-safe certification', channel: "Thumbtack 'Lead' category urgent listings", fulfiller: 'CertifyPro (VIP rush service)', price: fixed(149, 'ASSUMPTION'), cost: fixed(200, 'ASSUMPTION') },
  { id: 'cop_8517', title: 'Klaviyo Flow Setup for Shopify Stores via Upwork', payer: 'Shopify store owners', offer: 'Klaviyo welcome, abandoned cart, and win‑back flow setup', channel: 'null', fulfiller: 'Upwork freelancer', price: fixed(500, 'ASSUMPTION'), cost: fixed(200, 'ASSUMPTION') },
  { id: 'cop_d894', title: 'A+ Content Design for Amazon Sellers', payer: 'Amazon Sellers', offer: 'A+ content design (one design) for Amazon product listings', channel: 'Cold email to Amazon sellers via Instantly', fulfiller: 'Diya Malik (Dribbble)', price: fixed(1200), cost: fixed(110) },
  { id: 'cop_82c0', title: 'Amazon A+ Content Design', payer: 'Amazon third‑party sellers with no A+ content', offer: 'One‑time A+ content design (5–7 modules)', channel: 'Amazon Seller Central Service Provider Network', fulfiller: 'Dribbble designer Diya Malik (F76)', price: fixed(1200, 'ASSUMPTION'), cost: fixed(110, 'ASSUMPTION') },
  { id: 'cop_5ed5', title: 'Philly Lead‑Safe Cert via Thumbtack', payer: 'Philadelphia landlords with pre‑1978 rentals', offer: 'Lead‑Safe Certification and City filing assistance (flat $349)', channel: "Buyers are reached through Thumbtack's lead-testing category", fulfiller: 'Direct LDST price in Philadelphia: 99 Lead Safe publishes flat fees', price: fixed(349), cost: fixed(198) },
];
// wst_2e93 ($10,000 in 30 days): no channel, no price and no fulfiller on one leg, and the SBIR twins.
const E2E93: Shape[] = [
  { id: 'cop_bd15', title: 'Recurring outsourced work: US listing agents · per-file transaction coordination', payer: 'US listing agents', offer: 'per-file transaction coordination', channel: null, fulfiller: null, price: swept(12_500, 12_500), cost: fixed(735, 'ASSUMPTION') },
  { id: 'cop_93e3', title: 'Closing opening: SBIR/STTR applicant small businesses · Phase I proposal writing', payer: 'SBIR/STTR applicant small businesses', offer: 'Deliver exactly what the published request asks for: The Department of Energy Phase I proposal', channel: 'Phase 0 micro-grant programmes list applicants', fulfiller: 'Brain, with a person reviewing', price: fixed(1500), cost: fixed(340, 'ASSUMPTION') },
  { id: 'cop_7b16', title: 'Closing opening: SBIR/STTR applicant small businesses · Phase I proposal writing', payer: 'SBIR/STTR applicant small businesses', offer: 'Deliver exactly what the published request asks for: Hawaii Phase 0 proposal support', channel: 'Phase 0 micro-grant programmes list applicants', fulfiller: 'Brain, with a person reviewing', price: fixed(1500), cost: fixed(340, 'ASSUMPTION') },
  { id: 'cop_739f', title: 'CCPA ADMT compliance pack', payer: 'California covered businesses (HR, compliance or privacy lead)', offer: 'Fixed-price document pack: ADMT inventory worksheet and pre-use notice', channel: 'Instantly outreach to California privacy leads', fulfiller: 'Brain, with a person reviewing', price: fixed(1200), cost: fixed(60, 'ASSUMPTION') },
];
// wst_5e3a ($10,000 in 30 days, Philadelphia): a source misfit, a contested price, and the executable lead-safe leg.
const E5E3A: Shape[] = [
  { id: 'cop_aa5a', title: 'Community Card Ad Slot Resale', payer: 'small local businesses (HVAC, plumbing, restaurants) in Philadelphia', offer: 'community card ad slot resale', channel: 'Free cold outreach using Google Maps business lists', fulfiller: 'Community Shoppers Card', price: fixed(250, 'ASSUMPTION'), cost: fixed(23.97, 'ASSUMPTION'), contested: [{ field: 'price', scope: 'FIELD', quote: 'the source prices a different slot' } as CardContest] },
  { id: 'cop_1aef', title: 'Lead‑Safe Certification via Thumbtack', payer: 'Philadelphia landlords of pre-1978 rental properties', offer: 'Lead‑Safe certification for rental properties', channel: 'the City publishes a property-level dataset of rentals', fulfiller: 'Lead Safe Resources lists itself on Thumbtack (Philadelphia)', price: fixed(79), cost: fixed(10) },
  { id: 'cop_e109', title: 'Lead‑Safe Certification Service', payer: 'Philadelphia landlords renewing rental licenses', offer: 'Lead‑safe certification (inspection + dust wipe + certificate)', channel: 'Cold email to landlords from the public rental licence list', fulfiller: 'Lead Safe Resources (901 N Penn Street, Philadelphia PA 19123)', price: fixed(200, 'ASSUMPTION'), cost: fixed(150, 'ASSUMPTION') },
];

const limits = { remaining: 10_000, daysLeft: 30, capitalCeiling: 2_000, beforeProof: 300, perWeek: null, resources: '60 emails a day', worlds: 600, seed: 11, knowledge: null };

describe('M3 the one admission rule, read from each leg', () => {
  it('refuses each leg the evaluation named, for the link it lacks, and admits the executable ones', () => {
    const lacks = new Map([...A532, ...E2E93, ...E5E3A].map((s, i) => [s.id, legAdmissionOf(modelled(s, i + 1), CAPS).lacks]));
    expect(lacks.get('cop_95f4')).toEqual(['CHANNEL']);
    expect(lacks.get('cop_6814')).toEqual(['CHANNEL']);
    expect(lacks.get('cop_1fb4')).toEqual(['PRICE']);
    expect(lacks.get('cop_4648')).toEqual(['SOURCE_FIT']);
    expect(lacks.get('cop_6f9d')).toEqual(['MARGIN']);
    expect(lacks.get('cop_bd15')).toEqual(['CHANNEL', 'PRICE', 'FULFILLER']);
    // A channel the model wrote as "null" is no channel (production cop_85178: "gaps none").
    expect(lacks.get('cop_8517')).toEqual(['CHANNEL']);
    expect(lacks.get('cop_aa5a')).toEqual(['SOURCE_FIT']);
    for (const id of ['cop_5ed5', 'cop_d894', 'cop_82c0', 'cop_93e3', 'cop_739f', 'cop_1aef', 'cop_e109']) expect(lacks.get(id)).toEqual([]);
  });

  it('the pathway reading and the admission are one reading: the same gaps, the same verdict', () => {
    for (const [i, s] of [...A532, ...E2E93].entries()) {
      const one = modelled(s, i + 1);
      const p = pathwayOf(one, null, { remaining: 10_000, daysLeft: 30, currency: 'USD', perArrangement: null, outreachPerDay: 60, permissionsMissing: [], now: new Date('2026-12-05T00:00:00Z'), capabilities: CAPS });
      const admission = legAdmissionOf(one, CAPS);
      expect(p.admission).toEqual(admission);
      expect(p.gaps.includes('NO_CHANNEL')).toBe(admission.lacks.includes('CHANNEL'));
      expect(p.gaps.includes('NO_PRICE')).toBe(admission.lacks.includes('PRICE'));
      expect(p.gaps.includes('NO_SUPPLIER')).toBe(admission.lacks.includes('FULFILLER'));
      expect(p.gaps.includes('NO_MARGIN')).toBe(admission.lacks.includes('MARGIN'));
      if (!admission.admitted) expect(p.executable).toBe(false);
    }
  });
});

describe('M3 the quant engine: no demand drawn, no "best", no alternative and no priced combination counts an unadmitted leg or a twin', () => {
  for (const [goal, shapes] of [['wst_a532', A532], ['wst_2e93', E2E93], ['wst_5e3a', [...E5E3A, ...A532.slice(6, 8)]]] as const) {
    it(`${goal}: refused legs keep their demand row and their reason, and no combination holds them`, () => {
      const openings = composed([...shapes]);
      const portfolio = evaluateGoalPortfolio({ ...limits, openings });
      const unadmitted = new Set(openings.filter((one) => !one.admission!.admitted).map((one) => one.opportunity.id));
      const twins = buyerGroupTwins(openings);
      const out = new Set([...unadmitted, ...twins.keys()]);
      expect(out.size).toBeGreaterThan(0);
      for (const id of out) {
        const row = portfolio.demand.find((d) => d.opportunityId === id)!;
        // Invariant 47: the record stays, with why it is out of every combination.
        expect(row).toBeDefined();
        expect(row.refused).toMatch(/not admitted to any combination|one buyer group, counted once/);
      }
      const combos = [portfolio.best, portfolio.pricedBest, ...portfolio.alternatives].filter((c) => !!c);
      expect(combos.length).toBeGreaterThan(0);
      for (const c of combos) for (const m of c!.members) expect(out.has(m.opportunityId)).toBe(false);
    });
  }

  it('wst_a532 / wst_5e3a: of the two A+ records with one fulfiller and one price, only the better-evidenced is counted', () => {
    const openings = composed([A532[6]!, A532[7]!]);
    expect([...buyerGroupTwins(openings)]).toEqual([['cop_82c0', 'cop_d894']]);
    const portfolio = evaluateGoalPortfolio({ ...limits, openings });
    expect(portfolio.demand.find((d) => d.opportunityId === 'cop_82c0')!.refused).toContain('cop_d894');
    expect(portfolio.best?.members.map((m) => m.opportunityId)).toEqual(['cop_d894']);
  });

  it('a strategy that gives an unreachable leg a channel of its own (a partner) is no longer refused for want of one', () => {
    const [noChannel] = composed([A532[0]!]);
    const withPartner: PlannedOpening = { ...noChannel!, opportunity: { ...noChannel!.opportunity, id: 'cop_95f4~partner' }, channel: { label: 'partner referrals', perDay: swept(1, 3), resource: 'channel:partner', riskGroup: 'channel:partner' }, marketKey: 'cop_95f4' };
    const portfolio = evaluateGoalPortfolio({ ...limits, openings: [noChannel!, withPartner] });
    expect(portfolio.demand.find((d) => d.opportunityId === 'cop_95f4')!.refused).toMatch(/no way to reach the buyer/);
    expect(portfolio.demand.find((d) => d.opportunityId === 'cop_95f4~partner')!.refused).toBeNull();
  });
});

describe('M3 the pathways\' leading combination and fallback, and the held plan', () => {
  const read = (shapes: Shape[]) => {
    const openings = composed(shapes);
    return readPathways({
      modelled: openings,
      considered: [],
      target: { remainingCents: 1_000_000, daysLeft: 30, currency: 'USD', capitalCeilingCents: null, capitalBeforeProofCents: null },
      portfolio: null,
      permissionsMissing: ['CONTACT_BUYER'],
      rounds: [],
      now: new Date('2026-12-05T00:00:00Z'),
      capabilities: CAPS,
    });
  };

  for (const [goal, shapes] of [['wst_a532', A532], ['wst_2e93', E2E93], ['wst_5e3a', [...E5E3A, ...A532.slice(6, 8)]]] as const) {
    it(`${goal}: the leading combination and its fallback hold only admitted legs, one record of each offering`, () => {
      const reading = read([...shapes]);
      const byId = new Map(reading.pathways.map((p) => [p.opportunityId, p]));
      const lead = reading.portfolio.leading;
      expect(lead).not.toBeNull();
      for (const c of [lead, reading.portfolio.fallback]) {
        for (const id of c?.members ?? []) {
          const p = byId.get(id)!;
          expect(p.admission?.admitted).toBe(true);
          expect(p.sameOfferingAs).toBeUndefined();
        }
      }
    });
  }

  it('livingPortfolio itself never combines an unadmitted pathway, whatever its contribution', () => {
    const reading = read(A532);
    const loud = reading.pathways.map((p) => (p.admission?.admitted ? p : { ...p, contribution: { p10: 1e6, p50: 1e6, p90: 1e6 } })) as TransactionPathway[];
    const portfolio = livingPortfolio(loud, { remaining: 10_000, capitalCeiling: null });
    for (const id of portfolio.leading?.members ?? []) expect(loud.find((p) => p.opportunityId === id)!.admission?.admitted).toBe(true);
  });

  it('wst_a532: the held plan is an executable leg (cop_5ed5 among them), never cop_95f4 with no channel', () => {
    const openings = composed(A532);
    const portfolio = evaluateGoalPortfolio({ ...limits, remaining: 1, capitalCeiling: null, beforeProof: null, openings });
    const reading = read(A532);
    // A strategy over the leg with no channel is no fallback either.
    const strategy: StrategyReading = {
      key: 'only_o1', label: 'Only: Recurring outsourced work: PA insurance agencies', verdict: 'NEEDS_EVIDENCE', opportunityIds: ['cop_95f4'], links: [], constraintsFailed: [],
      sweep: { goalMetShare: 0.99, settledP50: 5_000, settledP90: 9_000, infeasibleShare: 0, probabilistic: false }, conservativeSettled: null, chainComplete: false, nextTest: null,
    };
    const a = judgeAcceptance({ achieved: false, chosen: strategy, portfolio, measuredChance: null, considered: openings.map((o) => ({ opportunityId: o.opportunity.id, missing: [] as never[] })), pathways: reading, required: null, offerings: legOfferings(openings) });
    const unadmitted = new Set(openings.filter((one) => !one.admission!.admitted).map((one) => one.opportunity.id));
    expect(a.candidate).not.toBeNull();
    expect(a.candidate!.opportunityIds.length).toBeGreaterThan(0);
    for (const id of a.candidate!.opportunityIds) expect(unadmitted.has(id)).toBe(false);
    expect(a.candidate!.opportunityIds).not.toContain('cop_95f4');
    expect(a.candidate!.opportunityIds).not.toContain('cop_82c0');
  });
});
