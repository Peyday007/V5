/**
 * QUANT's "proven facts alone" rebuild (independent evaluation of production
 * plans, 2026-12-05). Two defects let it pass "92572×275 + 1×4499536 + … =
 * $34,742,994" against a $10,000 goal:
 *
 *   (a) a federal award's total value was filed as the opening's price, so one
 *       deal of it rebuilt $4,499,536. The price reader (`readPriceEvidence`)
 *       now reads a figure its own words call a total — a contract's or award's
 *       total, obligated or ceiling value, a budget, a market — as no price per
 *       sale, and the card read (`modelOpportunity`) holds the price unknown, so
 *       the rebuild never counts it. A single contract's price still counts.
 *   (b) QUANT passed while the plausibility critic had already flagged the same
 *       reading's reconstruction ("83×" its basis). A flagged reading is now a
 *       critical QUANT finding, read through the critic's own verdict
 *       (`reconstructionImplausibility`).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { modelOpportunity } from '../server/services/cash/goalScenario.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import { aggregateValueCue, readPriceEvidence } from '../server/domain/paymentNature.ts';
import { committeeFingerprint, committeeInputOf, evidencedReach, reviewPlan, reviewRole, type CommitteeInput, type CommitteeLeg } from '../server/services/goals/committee.ts';
import { reconstructionImplausibility } from '../server/services/goals/reconstruction.ts';
import type { PathFact } from '../server/services/goals/pathways.ts';

const TOTALS = [
  'USAspending: total obligated amount $4,499,536 to Acme Facilities LLC for janitorial services.',
  'The contract has a total contract value of $4,499,536 over five years.',
  'Potential total award value $4,499,536 (base and all options).',
  'An IDIQ with a ceiling of $4,499,536 for facility support.',
  'The district’s annual budget for custodial supplies is $4,499,536.',
  'The janitorial services market size is $4,499,536 in the county.',
  // Production cop_30489605 (2026-12-05): a cooperative contract's stated worth filed as one sale's price.
  'Washington DES cooperative contract 02024 for document remediation took effect May 1, 2026, with a stated annual worth of $4,500,000 and 45 bids received.',
  'The aggregator lists a value band of $500,000-$2,000,000 for the remediation contract.',
  'The janitorial contract is worth $4.5 million a year to the county.',
];

const SALES = [
  'The district awarded a $48,000 contract for custodial supplies last year, payable net 30.',
  'Average contract value is $3,000 for a janitorial clean-out.',
  'Facilities managers paid $750 per engagement for a janitorial clean-out.',
  'A clean-out worth $750 to the facilities manager was paid on delivery.',
  'Under the state cooperative contract, units pay $5.50 per page for simple documents.',
  'The district awarded a contract worth $48,000 for custodial supplies last year.',
];

const district = { title: 'Janitorial services for a county facility', payer: 'County facilities department', offerScope: 'Janitorial services' };

describe('the price reader: a total is not a price per sale', () => {
  it.each(TOTALS)('%s → AGGREGATE_VALUE, does not count', (text) => {
    const read = readPriceEvidence(text, district);
    expect(read.direction).toBe('AGGREGATE_VALUE');
    expect(read.counts).toBe(false);
    expect(read.why).toMatch(/a total, not a price per sale/);
  });

  it.each(SALES)('%s → still a sale', (text) => {
    expect(aggregateValueCue(text)).toBeNull();
    expect(readPriceEvidence(text, district).direction).not.toBe('AGGREGATE_VALUE');
  });
});

describe('through the real card read: a total contract value is no proven price', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `aggregate-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function model(cents: number, priceEvidence: string) {
    const opp = await createOpportunity({
      projectId, cashModeId, ownerUserId: userId, title: 'Janitorial services for a county facility', mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
      sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: [],
    });
    const fact = (field: string, value: string) => recordCardFact({ projectId, opportunityId: opp.id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${opp.id}`, decidedBy: 'BRAIN' });
    await fact(CAPTURE_KEY, 'Sell the work.');
    await updateOpportunity(opp.id, { price_cents: cents, offer_scope: 'Janitorial services', payer: 'County facilities department' });
    await fact('price', priceEvidence);
    const modelled = await modelOpportunity((await getOpportunity(opp.id))!, 0, 'QUALIFIED', 'USD', [], null, new Date(), 30);
    if ('reason' in modelled) throw new Error(modelled.reason);
    return modelled;
  }

  it('holds an award total unknown instead of proving one deal at $4,499,536', async () => {
    const modelled = await model(449_953_600, 'USAspending: total obligated amount $4,499,536 to Acme Facilities LLC for janitorial services at the county facility.');
    expect(modelled.price.value).toBeNull();
    expect(modelled.price.provenance).toBe('UNKNOWN');
    expect(modelled.price.note).toMatch(/not a price per sale/);
    // A total is no range for one sale either: no bound for a pathway's net to be read from.
    expect(modelled.price.low).toBeNull();
    expect(modelled.price.high).toBeNull();
  });

  it('still proves a single contract’s price on evidence', async () => {
    const modelled = await model(4_800_000, 'The county facilities department awarded a $48,000 contract for janitorial services last year, payable net 30.');
    expect(modelled.price.value).toBe(48_000);
    expect(modelled.price.provenance).toBe('EVIDENCE');
  });
});

const fact = (value: number | string | null, status: PathFact['status'] = 'PROVEN', basis = 'evidence on the card', low: number | null = typeof value === 'number' ? value : null, high: number | null = low): PathFact => ({ value, low, high, status, basis });
const leg = (path: Record<string, unknown> = {}): CommitteeLeg => ({
  opportunityId: 'cop_list',
  scope: 'COUNTED',
  pathway: {
    title: 'Year-end close for independent dental practices',
    origin: 'FOUND',
    buyer: fact('Independent dental practices'),
    channel: fact('The state dental board list'),
    offer: fact('Year-end close', 'ESTIMATED'),
    fulfiller: fact('A quoted bookkeeping contractor', 'ESTIMATED'),
    revenuePerDeal: fact(750),
    fulfilmentCost: fact(150),
    acquisitionCost: fact(0),
    volume: fact(2140, 'PROVEN', 'The state dental board lists 2,140 independent dental practices'),
    daysToCash: fact(7),
    capital: fact(150),
    gaps: [],
    contribution: { p10: 1500, p50: 3000, p90: 4500 },
    permissionsMissing: [],
    ...path,
  } as CommitteeLeg['pathway'],
  demand: { deals: { p10: 2, p50: 4, p90: 6 }, price: { p10: 750, p50: 750, p90: 750 }, unestablished: [], capitalAtStart: 150, repeatable: true } as CommitteeLeg['demand'],
});
const input = (legs: CommitteeLeg[], claims: Partial<CommitteeInput['claims']> = {}): CommitteeInput => ({
  evidence: { goalId: 'wst_x', objective: 'collected cash of $3,000 more within 30 days', remaining: 3000, daysLeft: 30, capitalCeiling: 500, currency: 'USD', legs },
  claims: { reach: 0.6, reachBasis: 'COVERAGE', probability: null, portfolioBasis: 'COVERAGE', settledP50: 3000, presentedHigh: 4500, adverse: null, pathwayP10: null, keptP50: 2400, modelChallenge: null, ...claims },
  tier: 'ROUTINE',
});

describe('QUANT: the rebuild', () => {
  it('counts nothing for a price the card read holds unknown (a total read as no price)', () => {
    const award = leg({ revenuePerDeal: fact(null, 'UNKNOWN', 'not a price per sale: the only figure on record is a total', 4_499_536, 4_499_536), volume: fact(null, 'UNKNOWN', 'no established volume', 1, 200) });
    expect(evidencedReach([award]).total).toBe(0);
  });

  it('keeps a proven reachable list × a proven price passing when nothing flags the reading', () => {
    const q = reviewRole('QUANT', input([leg()]));
    expect(q.verdict).toBe('PASS');
    expect(q.defects).toHaveLength(0);
  });

  it('fails, critically, a rebuild the plausibility critic already flagged on the same reading', () => {
    const flagged = input([leg()], { implausible: 'RETURN: median kept $166,000 is 83× the $2,000 behind it (bound ×20)' });
    const q = reviewRole('QUANT', flagged);
    expect(q.verdict).toBe('FAIL');
    expect(q.critical).toBe(true);
    expect(q.defects[0]).toMatchObject({ fact: 'reach', critical: true });
    expect(q.defects[0]!.evidenceRef).toMatch(/^reconstruction\.flags: RETURN: .*83×/);
    expect(q.defects[0]!.why).toMatch(/428× what remains, past the 100× bound/);
    const review = reviewPlan(flagged);
    expect(review.blocks).toBe(true);
    expect(review.criticalDefects).toBeGreaterThan(0);
  });

  it('keeps passing a flagged reading whose rebuild is within the bound (a no-capital plan flagged against $1 of capital)', () => {
    const small = leg({ volume: fact(6, 'PROVEN', 'six practices signed letters of intent') });
    const q = reviewRole('QUANT', input([small], { implausible: 'RETURN: median kept $3,600 is 3600× the $1 behind it (bound ×20)' }));
    expect(q.verdict).toBe('PASS');
  });
});

describe('committeeInputOf reads the critic’s verdict on the reading’s reconstruction', () => {
  const best = { key: 'PRICE:price×2', implausible: [] as Array<{ kind: 'RETURN'; detail: string }> };
  const reading = (reconstruction: unknown) => ({ goalId: 'wst_x', target: null, acceptance: null, portfolio: null, pathways: null, objective: null, reconstruction }) as never;

  it('carries the flag when the critic flagged the strongest plan, and nothing otherwise', () => {
    const flaggedRecon = { best, flags: [{ key: 'PRICE:price×2', reach: 0.9, settledP50: 166_000, flags: [{ kind: 'RETURN', detail: 'median kept $166,000 is 83× the $2,000 behind it (bound ×20)' }] }] };
    expect(reconstructionImplausibility(flaggedRecon as never)).toMatch(/^RETURN: .*83×/);
    expect(committeeInputOf(reading(flaggedRecon)).claims.implausible).toMatch(/83×/);
    const clean = { best, flags: [{ key: 'other', reach: 0.9, settledP50: 166_000, flags: [{ kind: 'RETURN', detail: 'x' }] }] };
    expect(committeeInputOf(reading(clean)).claims).not.toHaveProperty('implausible');
    // An unflagged reading's input, and so its fingerprint, is what it was without a reconstruction at all.
    expect(committeeFingerprint(committeeInputOf(reading(clean)))).toBe(committeeFingerprint(committeeInputOf(reading(null))));
  });
});
