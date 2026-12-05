/**
 * Glass balls N1 (G3) and M5 + N5 (G2), second independent evaluation 2026-12-05 21:30Z on 5cbd678, 3 of 3 cash goals.
 *
 * #1660 read a card fact's own sentence for a contradiction (`sourceContradiction`), and the plan still held PROVEN
 * grades its own card contradicted. The reader saw only some of what a card says against itself:
 *   - one field at a time, and each contradiction as reaching the field that stated it — so "the source does not state
 *     what Eyebobs paid any consultant" on the buyer's evidence left the $750 price PROVEN (wst_2e93);
 *   - no negation of existence — "the proposed 'Upwork community forums' channel appears to not exist" was a held
 *     channel graded P (wst_2e93);
 *   - no comparison between fields — a channel whose source is "Market: US interstate motor carriers" for Texas HVAC
 *     contractors (wst_2e93); a vendor case study of "a subscription, not a one-time setup" for a one-time installed
 *     chat assistant (wst_a532, cop_b91a); a supplier whose own price ($1,250–$2,750, or a $79 Thumbtack listing) is not
 *     below the sale price or is above the fulfil cost the card states (wst_2e93, wst_5e3a);
 *   - only the card facts, never the opening's own columns, and no clock — MWDOC's "the population does not match" and
 *     "Proposals were due December 17, 2025" sat on the payer column, and the sale still "contributes" (wst_a532).
 * M5: a tool was a fulfiller when its sales copy named its customers ("for agencies") or an absent person ("without a
 * person"), or when only the offer said it was the instrument ("using Merchynt's Paige"); "Brain produces it:
 * programming" stood for Google Business Profile work because the offer mentioned the software it is done with; "The
 * owner, personally" fulfilled goals that state none of the owner's hours. N5: a channel stored as the word "null" was a
 * channel, so the opening read "gaps none" and READY.
 *
 * Each case shape below is built from those readings; the positive controls are consistent cards that must keep their
 * PROVEN facts.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { contestedCard, modelOpportunity, supplierPriceContests, type ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import { deadlinePassed, fulfillerIsATool, marketMismatch, namesOnlyATool, offerShapeContradiction, sourceContradictions } from '../server/services/cash/sourceFit.ts';
import { brainProduces, legFeasibility, pathwayOf } from '../server/services/goals/pathways.ts';
import { researchBeforeSale } from '../server/services/goals/plan.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import type { CashCardFact } from '../server/domain/types.ts';

const NOW = new Date('2026-12-05T21:30:00Z');

const fact = (field: string, value: string, kind: CashCardFact['kind'] = 'EVIDENCE'): CashCardFact => ({
  id: `ccf_${field}`, projectId: 'p', opportunityId: 'cop_x', field, kind, value, claimId: kind === 'EVIDENCE' ? `clm_${field}` : null,
  needId: null, basis: null, assumptions: null, uncertainty: null, decidedBy: 'BRAIN', createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z',
});

/* ------------------------------------------------------------------ */
/* The readers, pure                                                    */
/* ------------------------------------------------------------------ */

describe('what a sentence says against its card', () => {
  it('wst_2e93: a channel that does not exist contests that field', () => {
    const c = sourceContradictions("The proposed 'Upwork community forums' channel appears to not exist as a place where freelancers buy profile help.");
    expect(c).toEqual([expect.objectContaining({ scope: 'FIELD' })]);
    expect(c[0]!.field).toBeUndefined();
    for (const text of ['No such forum is run by the platform.', 'The directory could not be found at the address given.', 'The group no longer exists.']) expect(sourceContradictions(text)[0]?.scope).toBe('FIELD');
  });

  it.each([
    ['wst_2e93: the buyer\'s evidence says what it paid is not stated', 'Its consent decree required it to retain an accessibility consultant. The source does not state what Eyebobs paid any consultant.'],
    ['novel: a UK council award whose value is undisclosed', 'Leeds City Council awarded the cleaning contract in 2026; the contract value is undisclosed.'],
    ['novel: an amount not disclosed', 'A Bavarian clinic group bought translation support; the amount paid was not disclosed.'],
  ])('%s → it reaches the price, whatever field states it', (_name, text) => {
    expect(sourceContradictions(text)).toContainEqual(expect.objectContaining({ scope: 'FIELD', field: 'price' }));
  });

  it('wst_a532: a deadline that has passed closes the opening; one still to come, or read with no clock, does not', () => {
    const text = 'MWDOC issued an RFP on November 18, 2025 for a consultant. Proposals were due December 17, 2025.';
    expect(sourceContradictions(text, NOW)).toEqual([expect.objectContaining({ scope: 'OPENING', quote: expect.stringMatching(/December 17, 2025/) })]);
    expect(deadlinePassed('Bids are due by 2025-11-30 at noon.', NOW)?.scope).toBe('OPENING');
    expect(deadlinePassed('Applications closed on 3 October 2026.', NOW)?.scope).toBe('OPENING');
    expect(deadlinePassed('Proposals are due January 15, 2027.', NOW)).toBeNull();
    expect(deadlinePassed('Proposals are due December 5, 2026.', NOW)).toBeNull();
    expect(sourceContradictions(text)).toEqual([]);
  });

  it('ordinary evidence still says nothing against its card', () => {
    for (const text of [
      'Small Shopify stores pay $800–$1,500 for a done-for-you holiday email campaign (agency price page, 2026-11-02).',
      'The council paid £4,200 for the 2025 audit (published spend over £500).',
      'The firm states it exists to serve rural water systems.',
      'Proposals are due January 15, 2027.',
    ]) expect(sourceContradictions(text, NOW)).toEqual([]);
  });
});

describe('marketMismatch: a source about another population', () => {
  it('wst_2e93: motor-carrier census data is not a channel to Texas HVAC contractors', () => {
    expect(marketMismatch('Market: US interstate motor carriers. The FMCSA Company Census File lists every carrier with an email.', 'Contractors and subcontractors in Texas HVAC; monthly permit monitoring report')?.scope).toBe('FIELD');
    expect(marketMismatch('Market: Dutch dairy farms. RVO publishes the register.', 'Belgian bakeries buying flour')?.scope).toBe('FIELD');
  });

  it('controls: the same population in other words, a generic market, and a fact that names no market', () => {
    expect(marketMismatch('Market: US interstate motor carriers. The FMCSA Company Census File lists every carrier.', "Market: US IFTA licensees (Florida-based). Data job: Brain pulls the quarter's trip data from the carrier's ELD and prepares the IFTA return")).toBeNull();
    expect(marketMismatch('Market: US small businesses. The SBA counts 33 million.', 'Texas HVAC contractors')).toBeNull();
    expect(marketMismatch('The FMCSA Company Census File lists every carrier.', 'Texas HVAC contractors')).toBeNull();
    expect(marketMismatch('Market: Texas HVAC contractors. The TDLR licence search lists them.', 'Contractors and subcontractors in Texas HVAC')).toBeNull();
  });
});

describe('offerShapeContradiction: a purchase of another shape is read against this offer\'s', () => {
  const podium = "Premier Heating and Air is named by Podium as a customer. This shows a named US HVAC business paying a vendor for website chat and after-hours lead capture on a subscription, not a one-time setup. The source is the vendor's own case study.";
  it('wst_a532 cop_b91a: a subscription case study against a one-time installed assistant', () => {
    expect(offerShapeContradiction(podium, 'Installed website chat assistant trained on their site content and FAQs, with lead capture to email')?.scope).toBe('OPENING');
    expect(offerShapeContradiction('Clients keep the agency on a monthly retainer rather than a one-off project fee.', 'One-off brand audit, fixed price')?.scope).toBe('OPENING');
  });
  it('controls: the same words support an offer of the shape they describe, and an offer of no clear shape is not judged', () => {
    expect(offerShapeContradiction(podium, 'Managed website chat on a monthly subscription')).toBeNull();
    expect(offerShapeContradiction('Clinics buy a one-time setup, not a subscription.', 'One-time chatbot setup for dental clinics')).toBeNull();
    expect(offerShapeContradiction(podium, 'Website chat assistant')).toBeNull();
  });
});

describe('a tool is not a fulfiller, however its copy reads', () => {
  it.each([
    ['wst_a532: Chatbase, whose copy names an absent person', 'Chatbase publishes self-serve no-code AI agents trained on supplied content, with website Widgets, WordPress integration and model access. A supplier can configure an agent without a person on the vendor side; Enterprise adds white-labeling.'],
    ['wst_5e3a: Paige, declared a tool and sold to agencies', "Cost input / fulfiller tool: Merchynt's Paige software is listed at $99/month for agencies"],
    ['novel: a scheduling platform built for consultants', 'Calendly is a scheduling platform built for consultants, $12 per seat'],
  ])('%s', (_name, text) => {
    expect(namesOnlyATool(text)).toBe(true);
  });

  it('wst_5e3a: a bare product name the offer uses as its instrument', () => {
    expect(fulfillerIsATool('Merchynt Paige (F59)', { offer: 'One‑time GBP setup and optimization using Merchynt’s Paige software' })).toBe(true);
    expect(fulfillerIsATool('Merchynt Paige (F59)', { description: "Merchynt's Paige is AI software that posts to a Google Business Profile on a schedule." })).toBe(true);
  });

  it('controls: somebody who works stays a fulfiller, whatever tools the offer uses', () => {
    expect(fulfillerIsATool('A Toronto bookkeeper (quoted $120 a month per client)', { offer: 'Monthly reconciliation using QuickBooks Online' })).toBe(false);
    expect(fulfillerIsATool('Acme Local, a GBP agency whose team uses BrightLocal software', { offer: 'GBP optimisation using BrightLocal' })).toBe(false);
    expect(fulfillerIsATool('Lead Safe Resources (certified technician)', { offer: 'Lead dust-wipe certification' })).toBe(false);
    expect(namesOnlyATool('Upwork freelancers who write Klaviyo flows for Shopify stores')).toBe(false);
  });
});

describe('brainProduces: what is sold, not what it is done with', () => {
  const caps = { delivers: ['programming', 'business document'], puzzleFormats: [] };
  it('M5: Google Business Profile work is operated in the buyer\'s account, and software it uses is not what it sells', () => {
    expect(brainProduces('Done-for-you Google Business Profile setup and optimization for Philadelphia plumbers', caps)).toBeNull();
    expect(brainProduces("One‑time GBP setup and optimization using Merchynt's Paige software", caps)).toBeNull();
    expect(brainProduces('Monthly social media management for dentists', caps)).toBeNull();
    expect(brainProduces('Bookkeeping clean-up delivered via the Xero API integration tool', caps)).toBeNull();
  });
  it('controls: a script, an integration or a document Brain hands over is still Brain\'s', () => {
    expect(brainProduces('Fixed-price, Brain-built DROP integration: a script/service that pulls the deletion list and posts confirmations', caps)).toBe('programming');
    expect(brainProduces('Zapier automation build for a dental clinic intake form', caps)).toBe('programming');
    expect(brainProduces('Grant proposal for a small foundation', caps)).toBe('business document');
  });
});

describe('supplierPriceContests: a supplier\'s own price against the sale and the fulfil cost', () => {
  it('wst_2e93: Accessible.org at $1,250–$2,750 against a $750 price leaves nothing per sale', () => {
    const s = supplierPriceContests([], { fulfillmentOwner: 'Accessible.org is a named US supplier that publishes that it performs WCAG audits ($1,250-$2,750 typical) and remediation ($750-$4,500 typical).', priceCents: 75_000, currency: 'USD' });
    expect(s.contests).toHaveLength(1);
    expect(s.floor).toBe(750);
  });
  it('wst_5e3a: a $79 Thumbtack listing is both the price and the floor, and a $10 cost is below it', () => {
    const s = supplierPriceContests([fact('directCosts', '$10 lab fee for the dust-wipe samples.')], { fulfillmentOwner: 'Lead Safe Resources lists itself on Thumbtack (Philadelphia, PA): lead dust-wipe clearance testing from $79.', priceCents: 7_900, currency: 'USD' });
    expect(s.contests).toHaveLength(2);
    expect(s.floor).toBe(79);
  });
  it('controls: a supplier priced below the sale, at the cost the card states, and monthly plans and hourly rates are not job prices', () => {
    expect(supplierPriceContests([fact('directCosts', '$79 per certification paid to the technician.')], { fulfillmentOwner: 'Lead Safe Resources (certified technician) – cost $79 per certification', priceCents: 39_900, currency: 'USD' })).toEqual({ contests: [], floor: null });
    expect(supplierPriceContests([], { fulfillmentOwner: 'PermitGrab subscription cost $149/month', priceCents: 50_000, currency: 'USD' })).toEqual({ contests: [], floor: null });
    expect(supplierPriceContests([], { fulfillmentOwner: 'Upwork accessibility testers charge $45/hour', priceCents: 30_000, currency: 'USD' })).toEqual({ contests: [], floor: null });
  });
});

describe('contestedCard: the opening\'s own columns and a contradiction that reaches another field', () => {
  it('wst_a532: the payer column carries the contradiction when no payer fact does', () => {
    const card = contestedCard([fact('price', '$625 per member-agency report.'), fact('timeToFirstCash', 'Net 30.')], {
      title: 'CCR Preparation Resale for Small Community Water Systems', payer: 'MWDOC is a large regional water district, not a system serving under 10,000 people, so the population does not match the opening\'s segment. Proposals were due December 17, 2025.',
      buyingSignal: null, reachableChannel: null, offerScope: 'CCR preparation and delivery', fulfillmentOwner: null, priceCents: 62_500, currency: 'USD',
    }, NOW);
    expect(card.contests.some((c) => c.field === 'payer' && c.scope === 'OPENING')).toBe(true);
    expect(card.fact('price')!.kind).toBe('RECOMMENDATION');
  });

  it('wst_2e93: "does not state what Eyebobs paid" on the buyer contests the price fact, not the buyer', () => {
    const card = contestedCard([fact('payer', 'Eyebobs, LLC was sued over website accessibility. The source does not state what Eyebobs paid any consultant.'), fact('price', '$750 for a 15-template audit.')]);
    expect(card.contests).toEqual([expect.objectContaining({ field: 'price', scope: 'FIELD' })]);
    expect(card.fact('price')!.kind).toBe('RECOMMENDATION');
    expect(card.fact('payer')!.kind).toBe('EVIDENCE');
  });
});

/* ------------------------------------------------------------------ */
/* Through the real card read and the pathway                          */
/* ------------------------------------------------------------------ */

interface Shape {
  name: string;
  title: string;
  payer: string;
  priceCents: number;
  facts: Record<string, string>;
  columns?: { reachable_channel?: string; fulfillment_owner?: string; buying_signal?: string; offer_scope?: string };
}

const ctx = { remaining: 10_000, daysLeft: 30, currency: 'USD', perArrangement: null, outreachPerDay: 300, permissionsMissing: [], now: NOW, capabilities: null };

describe('a card its own evidence contradicts cannot be READY, held or counted as PROVEN', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `reach-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function model(shape: Shape, factKind: (field: string) => CashCardFact['kind'] = () => 'EVIDENCE'): Promise<ModelledOpportunity> {
    const opp = await createOpportunity({
      projectId, cashModeId, ownerUserId: userId, title: shape.title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
      sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: [],
    });
    await recordCardFact({ projectId, opportunityId: opp.id, field: CAPTURE_KEY, kind: 'EVIDENCE', value: 'Sell the work.', claimId: `clm_cap_${opp.id}`, decidedBy: 'BRAIN' });
    await updateOpportunity(opp.id, {
      price_cents: shape.priceCents, offer_scope: shape.columns?.offer_scope ?? shape.facts['offer'] ?? shape.title, payer: shape.payer,
      reachable_channel: shape.columns?.reachable_channel ?? shape.facts['access'] ?? null,
      ...(shape.columns?.fulfillment_owner ?? shape.facts['fulfillment'] ? { fulfillment_owner: shape.columns?.fulfillment_owner ?? shape.facts['fulfillment'] } : {}),
      ...(shape.columns?.buying_signal ? { buying_signal: shape.columns.buying_signal } : {}),
    });
    for (const [field, value] of Object.entries(shape.facts)) {
      const kind = factKind(field);
      await recordCardFact({ projectId, opportunityId: opp.id, field, kind, value, claimId: kind === 'EVIDENCE' ? `clm_${field}_${opp.id}` : null, decidedBy: kind === 'PERSON' ? userId : 'BRAIN' });
    }
    const modelled = await modelOpportunity((await getOpportunity(opp.id))!, 0, 'QUALIFIED', 'USD', [], null, NOW, 30);
    if ('reason' in modelled) throw new Error(modelled.reason);
    return modelled;
  }

  const CONTESTED: (Shape & { reaches: 'channel' | 'revenuePerDeal' | 'fulfilmentCost' | 'buyer' })[] = [
    {
      name: "wst_2e93 cop_f442: a held channel whose own text says it does not exist",
      title: 'Complete Upwork profile optimization for individual freelancers', payer: 'Individual Upwork freelancers buying profile help', priceCents: 15_000,
      facts: { payer: 'Individual Upwork freelancers buy profile reviews (published gig listings, 2026-11).', price: 'Profile optimization gigs sell at $150 (published gig listings, 2026-11).', access: "The proposed 'Upwork community forums' channel appears to not exist as a place where freelancers buy profile help.", timeToFirstCash: 'Paid on delivery within 14 days.', fulfillment: 'Liaba I., a freelance profile writer who publishes that she does this work ($60 per profile)' },
      reaches: 'channel',
    },
    {
      name: 'wst_2e93 cop_0271: a channel to Texas HVAC contractors drawn from motor-carrier data',
      title: 'Monthly permit monitoring report for Texas HVAC contractors', payer: 'Contractors and subcontractors in Texas HVAC', priceCents: 50_000,
      facts: { payer: 'Texas HVAC contractors pull mechanical permits weekly (city permit portals, 2026-11).', price: 'Permit-data subscriptions sell at $500 a month to contractors (vendor price page).', access: 'Market: US interstate motor carriers. The FMCSA Company Census File lists every registered carrier with an email address.', timeToFirstCash: 'Paid monthly in advance.', fulfillment: 'A Houston permit researcher (quoted $150 a report)' },
      reaches: 'channel',
    },
    {
      name: 'wst_2e93 cop_4f2c: a $750 price where the buyer\'s evidence says what it paid is not stated',
      title: 'Fixed-price WCAG 2.1 AA issue audit for small e-commerce defendants', payer: 'Eyebobs, LLC, an online eyeglasses retailer', priceCents: 75_000,
      facts: { payer: 'Eyebobs was sued over website accessibility; its consent decree required it to retain an accessibility consultant. The source does not state what Eyebobs paid any consultant.', price: 'A 15-template audit is priced at $750.', access: 'Eyebobs publishes a press contact address on its site.', timeToFirstCash: 'Paid on delivery within 12 days.', fulfillment: 'A US WCAG auditor (quoted $300 an audit)' },
      reaches: 'revenuePerDeal',
    },
    {
      name: 'wst_2e93 cop_4f2c: a supplier charging $1,250–$2,750 against a $750 price',
      title: 'Fixed-price WCAG 2.1 AA audit for online retailers', payer: 'US online retailers sued over accessibility', priceCents: 75_000,
      facts: { payer: 'US online retailers sued under the ADA buy audits (court dockets, 2026).', price: 'Retailers pay $750 for a template audit (published audit price list).', access: 'Defendants are listed on the public docket with counsel addresses.', timeToFirstCash: 'Paid on delivery within 12 days.', fulfillment: 'Accessible.org is a named US supplier that publishes that it performs WCAG audits ($1,250-$2,750 typical) and remediation ($750-$4,500 typical).' },
      reaches: 'fulfilmentCost',
    },
    {
      name: 'wst_5e3a cop_1aef: a $79 Thumbtack listing read as both the price and a $10 fulfil cost',
      title: 'Lead-safe certification via Thumbtack for Philadelphia landlords', payer: 'Philadelphia landlords of pre-1978 rental properties', priceCents: 7_900,
      facts: { payer: 'Philadelphia landlords of pre-1978 rentals must obtain lead-safe certification to renew a rental licence (city code).', price: 'Lead Safe Resources lists dust-wipe clearance testing on Thumbtack at $79.', access: 'The City publishes a property-level rental licence dataset with owner mailing addresses.', timeToFirstCash: 'Paid at booking.', fulfillment: 'Lead Safe Resources lists itself on Thumbtack (Philadelphia, PA): lead dust-wipe clearance testing from $79.', directCosts: '$10 lab fee for the dust-wipe samples.' },
      reaches: 'fulfilmentCost',
    },
    {
      name: 'wst_a532 cop_b91a: a vendor case study of a subscription for a one-time installed assistant',
      title: 'Fixed-price AI chat/FAQ assistant setup for local service businesses', payer: 'Premier Heating and Air, a Denver-metro HVAC company', priceCents: 99_900,
      facts: { payer: "Premier Heating and Air is named by Podium as a customer since June 2018. This shows a named US HVAC business paying a vendor for website chat and after-hours lead capture on a subscription, not a one-time setup. The source is the vendor's own case study.", price: 'Local service businesses pay $999 for a chat assistant install (agency price page).', access: 'The company publishes an office email on its website.', timeToFirstCash: 'Paid on delivery within 7 days.', offer: 'Installed website chat assistant trained on their site content and FAQs, with lead capture to email', fulfillment: 'A Denver web developer (quoted $300 an install)' },
      reaches: 'buyer',
    },
  ];

  it.each(CONTESTED)('$name: contested, with a gap, never executable, and the fact it reaches is not PROVEN', async (shape) => {
    const modelled = await model(shape);
    expect(modelled.contested?.length ?? 0).toBeGreaterThan(0);
    const p = pathwayOf(modelled, null, ctx);
    expect(p.gaps).toContain('SOURCE_CONTRADICTS');
    expect(p.executable).toBe(false);
    expect(p.moves.some((m) => m.action === 'SELL')).toBe(false);
    expect(p[shape.reaches].status).not.toBe('PROVEN');
    expect(p[shape.reaches].contested).toBeTruthy();
    expect(legFeasibility(p.opportunityId, p).supported).toBe(false);
    expect(researchBeforeSale(modelled)).toMatch(/own evidence contradicts it/);
  });

  it('wst_2e93 / wst_5e3a: a supplier price not below the sale price leaves no margin, and the net is not PROVEN', async () => {
    for (const shape of CONTESTED.filter((s) => s.reaches === 'fulfilmentCost')) {
      const modelled = await model(shape);
      // The fulfil cost is read at least at the supplier's own price, never at the card's lower figure.
      expect(modelled.directCost.value).toBeGreaterThanOrEqual(shape.priceCents / 100);
      const p = pathwayOf(modelled, null, ctx);
      expect(p.gaps).toContain('NO_MARGIN');
      expect(p.net.status).not.toBe('PROVEN');
    }
  });

  it('wst_2e93: the $750 price whose buyer evidence states no payment is an assumption to settle', async () => {
    const modelled = await model(CONTESTED[2]!);
    expect(modelled.price.provenance).toBe('ASSUMPTION');
    expect(modelled.price.note).toMatch(/^contested: .*does not state what Eyebobs paid/);
  });

  it('wst_a532 CCR: a payer outside the population whose RFP closed, on the column alone, is not sold and does not contribute', async () => {
    const modelled = await model({
      name: 'ccr', title: 'CCR Preparation Resale for Small Community Water Systems', priceCents: 62_500,
      payer: "A named payer buys third-party CCR services. The Municipal Water District of Orange County (MWDOC, California) issued an RFP on November 18, 2025 for a consultant. Proposals were due December 17, 2025. MWDOC is a large regional water district acting for multiple retail agencies, not a system serving under 10,000 people, so the population does not match the opening's segment.",
      facts: { price: 'Delaware Rural Water Association publishes CCR preparation at $625 per report.', timeToFirstCash: 'Net 14.' },
    });
    expect(modelled.contested?.some((c) => c.field === 'payer' && c.scope === 'OPENING')).toBe(true);
    expect(modelled.price.provenance).not.toBe('EVIDENCE');
    const p = pathwayOf(modelled, null, ctx);
    expect(p.gaps).toContain('SOURCE_CONTRADICTS');
    expect(p.executable).toBe(false);
    expect(researchBeforeSale(modelled)).toMatch(/research first: the card's own evidence contradicts it on payer/);
  });

  it('wst_a532 cop_85178 (N5): a channel stored as the word "null" is no channel', async () => {
    const modelled = await model({
      name: 'klaviyo', title: 'Klaviyo Flow Setup for Shopify Stores via Upwork', payer: 'Shopify store owners', priceCents: 50_000,
      facts: { payer: 'Shopify store owners buy Klaviyo flow setups (published gig listings).', price: 'Flow setups sell at $500 (published gig listings).', timeToFirstCash: 'Paid within 14 days.', fulfillment: 'Upwork freelancer who builds Klaviyo flows ($200 a setup)' },
      columns: { reachable_channel: 'null' },
    });
    expect(modelled.opportunity.reachableChannel).toBeNull();
    const p = pathwayOf(modelled, null, ctx);
    expect(p.channel.status).toBe('UNKNOWN');
    expect(p.gaps).toContain('NO_CHANNEL');
    expect(p.executable).toBe(false);
  });

  it('M5: a tool the offer uses, Google Business Profile work read as programming, and the owner on a goal that offered no labour name nobody', async () => {
    const paige = await model({
      name: 'paige', title: 'One‑time Google Business Profile setup and optimization', payer: 'Local businesses with Google Business Profiles', priceCents: 30_000,
      facts: { payer: 'Local businesses buy GBP optimisation (agency price pages).', price: 'GBP setups sell at $300 (agency price page).', access: 'The chamber directory lists members with emails.', timeToFirstCash: 'Paid within 2 days.', offer: "One‑time GBP setup and optimization using Merchynt's Paige software", fulfillment: 'Merchynt Paige (F59)' },
    });
    expect(paige.fulfilledBy).toBeNull();
    const caps = { delivers: ['programming'], puzzleFormats: [] };
    const p = pathwayOf(paige, null, { ...ctx, capabilities: caps });
    expect(p.fulfiller.status).toBe('UNKNOWN');
    expect(p.fulfiller.value ?? '').not.toMatch(/Brain produces it/);
    expect(p.gaps).toContain('NO_SUPPLIER');
    expect(p.executable).toBe(false);

    const owner = await model({
      name: 'owner', title: 'Ten AI-staged property photos for listing agents', payer: 'US listing agents who pay for home staging', priceCents: 30_000,
      facts: { payer: 'Listing agents pay for virtual staging (NAR 2025 survey).', price: 'Virtual staging sells at $30 a photo (vendor price page); ten photos $300.', access: 'Brokerage directories list agents with emails.', timeToFirstCash: 'Paid within 7 days.' },
      columns: { fulfillment_owner: 'The owner, personally' },
    });
    const none = pathwayOf(owner, null, { ...ctx, ownerWorks: false });
    expect(none.fulfiller.status).toBe('UNKNOWN');
    expect(none.fulfiller.basis).toMatch(/states none of the owner's hours/);
    expect(none.gaps).toContain('NO_SUPPLIER');
    // Control: a goal that states the owner's hours keeps the owner as fulfiller.
    expect(pathwayOf(owner, null, { ...ctx, ownerWorks: true }).fulfiller.status).not.toBe('UNKNOWN');
  });

  it('control: a person who put the owner on the card is the owner\'s word, and it stands', async () => {
    const said = await model({
      name: 'said', title: 'Grant proposal for small foundations', payer: 'Small nonprofits posting grant-writing jobs', priceCents: 50_000,
      facts: { payer: 'Small nonprofits post grant-writing jobs (job board).', price: 'Grant proposals sell at $500 (job board budgets).', access: 'The job board accepts proposals on each post.', timeToFirstCash: 'Paid within 30 days.', fulfillment: 'The owner, personally' },
    }, (field) => (field === 'fulfillment' ? 'PERSON' : 'EVIDENCE'));
    expect(pathwayOf(said, null, { ...ctx, ownerWorks: false }).fulfiller.status).not.toBe('UNKNOWN');
  });

  it('positive control: a consistent card keeps every PROVEN fact, with no contest and no gap from this rule', async () => {
    const modelled = await model({
      name: 'ifta', title: 'Quarterly IFTA return preparation for small trucking carriers', payer: 'Market: US IFTA licensees (Florida-based). Small interstate trucking carriers', priceCents: 39_900,
      facts: {
        payer: 'Florida HSMV lists IFTA licensees; small carriers file quarterly returns.',
        price: 'Carriers pay $399 a quarter for IFTA return preparation, a one-time job each quarter, not a subscription (filing service price list, 2026-10).',
        access: 'Market: US interstate motor carriers. The FMCSA Company Census File lists every registered carrier with an email address.',
        timeToFirstCash: 'Paid within 7 days of each return.',
        offer: "Data job: Brain pulls the quarter's trip data from the carrier's ELD and prepares the IFTA return",
        fulfillment: 'A Tampa IFTA filing specialist (quoted $79 a return)',
        directCosts: '$79 a return paid to the filing specialist.',
      },
    });
    expect(modelled.contested).toBeUndefined();
    expect(modelled.price.provenance).toBe('EVIDENCE');
    expect(modelled.directCost.value).toBe(79);
    const p = pathwayOf(modelled, null, ctx);
    expect(p.gaps).not.toContain('SOURCE_CONTRADICTS');
    expect(p.gaps).not.toContain('NO_MARGIN');
    expect(p.revenuePerDeal.status).toBe('PROVEN');
    expect(p.channel.status).toBe('PROVEN');
    expect(p.fulfiller.status).toBe('PROVEN');
    expect(researchBeforeSale(modelled)).toBeNull();
  });
});
