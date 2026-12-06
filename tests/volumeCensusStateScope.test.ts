/**
 * A state is a region: a count of everyone of a kind in one state is a census
 * (production 2026-12-05, goal wst_a5329340d2314da7b898). The committee QUANT
 * role's rebuild read "cop_6814e1126b3e4587a1ea 27537×2186" — a count of Florida
 * condo associations taken as 27,537 proven deals — because `censusAt` knew
 * only whole-country scopes, so "Florida has about 27,537 condominium
 * associations" read as 27,537 reachable buyers, filed as EVIDENCE, and the
 * rebuild multiplied it by the price. A state-scoped census is now an upper
 * bound, swept from one deal; the rebuild takes the one deal its proven buyer
 * makes, never the census.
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
import { pathwayOf } from '../server/services/goals/pathways.ts';
import { evidencedReach } from '../server/services/goals/committee.ts';

const PAYER = 'Florida condo associations 25+ units';

const STATE_CENSUS = [
  'Florida has about 27,537 condominium associations; those with 25 or more units must keep a statutory records website.',
  'The Division reports 27,537 condominium associations in the state of Florida.',
  'About 27,537 associations across Florida must comply with HB 1203.',
  'There are 27,537 condominium associations statewide.',
  'Texas has 27,537 homeowner associations, each renewing yearly.',
];

const STILL_REACHABLE = [
  '12,400 licensed notaries in the state',
  '140 dental offices in the county each need their filters changed weekly.',
  '400 property managers are listed in the Florida directory; each orders monthly.',
  '600 condominium associations in Miami-Dade.',
];

describe('readVolume: a count of a kind across a whole state is a census', () => {
  it.each(STATE_CENSUS)('%s → marked a census', (text) => {
    const read = readVolume(text, 30, PAYER);
    expect(read).not.toBeNull();
    expect(read!.census).toBeTruthy();
    expect(read!.basis).toMatch(/upper bound/);
  });

  it.each(STILL_REACHABLE)('%s → not a census', (text) => {
    const read = readVolume(text, 30);
    expect(read).not.toBeNull();
    expect(read!.census).toBeUndefined();
  });
});

describe('through the card read and the committee rebuild: a state census is not a proven deal count', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `census-state-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function model(volume: string) {
    const opp = await createOpportunity({
      projectId, cashModeId, ownerUserId: userId, title: 'Recurring outsourced work: Florida condo associations 25+ units · statutory records website', mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
      sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: [],
    });
    const fact = (field: string, value: string) => recordCardFact({ projectId, opportunityId: opp.id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${opp.id}`, decidedBy: 'BRAIN' });
    await fact(CAPTURE_KEY, 'Sell the work.');
    await updateOpportunity(opp.id, { price_cents: 218_600, offer_scope: 'A statutory records website', payer: PAYER });
    await fact('price', '$2,186');
    await fact('buyerVolume', volume);
    const modelled = await modelOpportunity((await getOpportunity(opp.id))!, 0, 'QUALIFIED', 'USD', [], null, new Date(), 30);
    if ('reason' in modelled) throw new Error(modelled.reason);
    return modelled;
  }

  const ctx = { remaining: 1, daysLeft: 30, currency: 'USD', perArrangement: null, outreachPerDay: 60, permissionsMissing: [], now: new Date('2026-12-05T04:17:00Z'), capabilities: null };

  it('sweeps 27,537 Florida condo associations from one deal, and the rebuild never counts 27,537 deals', async () => {
    const modelled = await model('Florida has about 27,537 condominium associations; those with 25 or more units must keep a statutory records website.');
    expect(modelled.volume.value).toBeNull();
    expect(modelled.volume.provenance).not.toBe('EVIDENCE');
    expect(modelled.volume.high).toBeLessThanOrEqual(MAX_BUYERS_OFFERED);
    expect(modelled.prospects).toBeNull();

    const pathway = pathwayOf(modelled, null, ctx);
    expect(pathway.volume.status).not.toBe('PROVEN');
    const rebuilt = evidencedReach([{ opportunityId: modelled.opportunity.id, scope: 'COUNTED', pathway, demand: null }]);
    expect(rebuilt.byLeg[0]!.deals).toBeLessThanOrEqual(1);
    expect(rebuilt.total).toBeLessThanOrEqual(2186);
  });

  it('still reads a reachable list in the same state as its prospects, not as census', async () => {
    const modelled = await model('400 condominium associations are listed in the Florida directory; each orders yearly.');
    // Changed with the glass-ball M1 repair (GB2 G4, 2026-12-06): volume 400 PROVEN encoded the defect — a list of
    // buyers is a population, not a deal count. What this test protects is that a same-state list is not swept as a
    // census: it is still the 400 the plan can ask.
    expect(modelled.population).toBe(400);
    expect(modelled.volume.measures).toBe('POPULATION');
    expect(modelled.volume.provenance).not.toBe('EVIDENCE');
  });
});
