/**
 * A census is the market's size, never reachable buyers (production 2026-12-04,
 * goals wst_5e3a and wst_a532). Research asked for "number of <buyers> United
 * States" answered with a published population — 111,207 establishments — and
 * `readVolume` took it as 111,207 reachable buyers each buying once in the
 * window. Filed as EVIDENCE, the volume became PROVEN, and the investment
 * committee's QUANT check rebuilt 111,207 × $960 = $106,727,877 "from proven
 * facts alone". A count of everyone of a kind in an economy or region is now
 * read as an upper bound — swept, never proven — while a buyer list the plan
 * can reach, or a stated order rate, reads exactly as before.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { MAX_BUYERS_OFFERED, modelOpportunity } from '../server/services/cash/goalScenario.ts';
import { readVolume } from '../server/services/cash/volume.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';

const CENSUS = [
  'There are 111,207 establishments of this kind in the United States (Census Bureau, County Business Patterns 2022).',
  '111,207 businesses of this kind in the census.',
  'County Business Patterns counts 111,207 employer establishments in NAICS 238220.',
  'Roughly 111,207 HVAC contractors operate nationwide.',
  'In total, 111,207 property management firms operate in the US.',
  'A total market of 111,207 companies.',
  '111,207 firms in NAICS 531311 (SUSB 2021).',
  '111,207 establishments in the US, each buying once a year.',
];

const REACHABLE = [
  ['The state dental board lists 2,140 independent dental practices, each closing its books every year.', 365],
  ['400 property managers are listed in the state directory; each orders monthly.', 30],
  ['600 property managers are listed.', 30],
  ['12,400 licensed notaries in the state', 30],
  ['140 dental offices in the county each need their filters changed weekly.', 30],
] as const;

describe('readVolume: a census of a kind is a market size, never reachable buyers', () => {
  it.each(CENSUS)('%s → marked a census', (text) => {
    const read = readVolume(text, 30, 'Property managers');
    expect(read).not.toBeNull();
    expect(read!.census).toBeTruthy();
    expect(read!.basis).toMatch(/upper bound/);
  });

  it.each(REACHABLE)('%s → reads as before, not a census', (text, window) => {
    const read = readVolume(text, window);
    expect(read).not.toBeNull();
    expect(read!.census).toBeUndefined();
  });

  it('keeps the 2,140 reachable buyers reading exactly as it was', () => {
    expect(readVolume('The state dental board lists 2,140 independent dental practices, each closing its books every year.', 365)).toEqual({
      deals: 2140,
      buyers: 2140,
      everyDays: 365,
      counted: 'BUYERS',
      basis: '2140 reachable buyers, each buying about every 365 days, so 1 purchase(s) each in 365 days',
    });
  });

  it('keeps a stated order rate an order rate', () => {
    expect(readVolume('about 40 orders a month are placed in the US', 30)).toMatchObject({ deals: 40, counted: 'ORDERS' });
    expect(readVolume('120 firms ship 3 orders a month', 30)).toEqual(expect.not.objectContaining({ census: expect.anything() }));
  });

  it('reads the census beside a reachable subset as a census, and the subset as reachable', () => {
    expect(readVolume('Of the 111,207 establishments in the US (County Business Patterns 2022), only some buy.', 30)!.census).toBeTruthy();
    const read = readVolume('Of the 111,207 establishments in the US, 2,140 firms are listed in the state directory.', 30);
    expect(read).toMatchObject({ deals: 2140, buyers: 2140 });
    expect(read!.census).toBeUndefined();
  });
});

describe('through the real card read: a census volume on evidence is not a proven deal count', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `census-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function model(volume: string) {
    const opp = await createOpportunity({
      projectId, cashModeId, ownerUserId: userId, title: 'Monthly reports for property managers', mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
      sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: [],
    });
    const fact = (field: string, value: string) => recordCardFact({ projectId, opportunityId: opp.id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${opp.id}`, decidedBy: 'BRAIN' });
    await fact(CAPTURE_KEY, 'Sell the work.');
    await updateOpportunity(opp.id, { price_cents: 96_000, offer_scope: 'One job', payer: 'Property managers' });
    await fact('price', '$960');
    await fact('buyerVolume', volume);
    const modelled = await modelOpportunity((await getOpportunity(opp.id))!, 0, 'QUALIFIED', 'USD', [], null, new Date(), 30);
    if ('reason' in modelled) throw new Error(modelled.reason);
    return modelled;
  }

  it('sweeps a census up to a bound instead of proving 111,207 deals', async () => {
    const modelled = await model('There are 111,207 property management establishments in the United States (Census Bureau, County Business Patterns 2022).');
    expect(modelled.repeatable).toBe(true);
    expect(modelled.volume.value).toBeNull();
    expect(modelled.volume.provenance).not.toBe('EVIDENCE');
    expect(modelled.volume.high).toBeLessThanOrEqual(MAX_BUYERS_OFFERED);
    expect(modelled.prospects).toBeNull();
  });

  it('still reads a reachable buyer list as the prospects outreach can ask', async () => {
    const modelled = await model('400 property managers are listed in the state directory; each orders monthly.');
    // Changed with the glass-ball M1 repair (GB2 G4, 2026-12-06): this assertion used to require volume 400 PROVEN,
    // which is the defect itself — a count of buyers is the population that can be asked, never the deals it takes
    // (2e93's 785,000, 5e3a's 55,000, a532's licence counts). The list still bounds the prospects; the volume is
    // derived only once a funnel is measured (tests/quantityMeasureNotVolume.test.ts).
    expect(modelled.prospects).toBe(400);
    expect(modelled.population).toBe(400);
    expect(modelled.volume.measures).toBe('POPULATION');
    expect(modelled.volume.provenance).not.toBe('EVIDENCE');
  });
});
