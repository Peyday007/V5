import { describe, it, expect, beforeEach, vi } from 'vitest';
import { recordOutcomes, cashOutcomeLessons, measuredByMechanism } from '../server/services/cash/journey/learning.ts';
import { advanceJourney } from '../server/services/cash/journey/tick.ts';
import { type CashObservation, type CashOutcome } from '../server/domain/cashJourney.ts';
const io = vi.hoisted(() => {
  const opp = { id: 'o', projectId: 'p', currency: 'USD', state: 'DECLINED', mechanism: 'OTHER', reachableChannel: 'email', priceCents: null as number | null, offerScope:'scope', acceptanceCondition:'accept', declinedReason: 'owner paused' };
  const contact = { id: 'c', action: 'CONTACT_BUYER', reference: 'lead-added',requestKey:'action:c:first', createdAt: '2026-11-01T00:00:00Z', projectId: 'p', opportunityId: 'o' };
  return { opp, contact, obs: [] as any[], rows: [] as any[], agreements: [] as any[],
    insertObservation: vi.fn(async () => ({created:true})), recordAgreement: vi.fn(async () => ({ok:false,reason:'controlled no write'})),
    position: vi.fn(async () => ({ agreements: [], observations: [], obligations: [], pnl: { incrementalCostsCents: 0, unpaidCommitmentsCents: 0, refundsCents: 0, contributionCents: 0 } })),
  };
});
vi.mock('../server/repos/cashActions.ts', () => ({ actionsFor: async () => [io.contact] }));
vi.mock('../server/repos/cashJourney.ts', () => ({
  insertObservation: io.insertObservation, observationsFor: async () => io.obs,
  agreementsFor: async () => io.agreements, agreementsInProject: async () => [], opportunitiesInJourney: async () => [],
  outcomesFor: async () => io.rows, insertOutcome: async (r: any) => {
    if (io.rows.some(row => row.requestKey === r.requestKey)) return false;
    io.rows.push({...r, id: 'row-'+io.rows.length, createdAt: new Date().toISOString()}); return true;
  }
}));
vi.mock('../server/repos/cashPortfolio.ts', () => ({ getOpportunity: async () => io.opp, transitionOpportunity: vi.fn(), listOpportunities: async ({states}: any) => states.includes(io.opp.state) ? [io.opp] : [] }));
vi.mock('../server/repos/cashMode.ts', () => ({ getCashMode: async () => ({currency:'USD'}), recordCashEvent: vi.fn() }));
vi.mock('../server/repos/cashLedger.ts', () => ({ listMoneyEntries: async () => [] }));
vi.mock('../server/services/cash/journey/deal.ts', () => ({ recordAgreement: io.recordAgreement, ensureAgreementLedger: vi.fn() }));
vi.mock('../server/services/cash/journey/position.ts', () => ({ dealPosition: async () => ({ ...await io.position(), observations: io.obs, agreements: io.agreements }), collectable: () => ({ok:false}) }));
vi.mock('../server/services/cash/journey/fulfillment.ts', () => ({ advanceFulfillment: async () => ({workCreated:[], needsRaised:[],needsSettled:[],refundsSettled:[]}), moveToDelivering: async () => false }));
vi.mock('../server/services/cash/needs.ts', () => ({ raiseNeed: vi.fn(async () => { throw Error('unexpected need'); }) }));
vi.mock('../server/services/cash/effects.ts', () => ({ contactOfferVersions: async () => ['offer'] }));
vi.mock('../server/services/cash/outreach.ts', () => ({ composeBuyerMessage: () => ({ok:true,to:'x',subject:'s',text:'t'}) }));
vi.mock('../server/services/cash/perform.ts', () => ({ offerVersion: () => 'offer' }));
vi.mock('../server/services/cash/deliverables/exceptions.ts', () => ({ recordDetectedExceptions: async () => ({detected:0,recorded:0}), rehearseCaseOnTick: async () => ({rehearsed:false}) }));
vi.mock('../server/services/cash/deliverables/realization.ts', () => ({ recordRealization: async () => ({recorded:false,aftercare:0}) }));
vi.mock('../server/services/cash/deliverables/commitments.ts', () => ({ recordRowDependencies: vi.fn() }));
const observation = (over: Partial<CashObservation> = {}): CashObservation => ({
  projectId:'p',opportunityId:'o',id:'silent',kind:'BUYER_SILENT',source:'BRAIN',channel:'email',evidenceRef:'contact c unanswered after 7 days',amountCents:null,currency:null,note:null,observedAt:'2026-11-08T00:00:00Z',recordedBy:'BRAIN',requestKey:'silent:c',createdAt:'2026-11-08T00:00:00Z',...over
});
const legacy = (over: Partial<CashOutcome> = {}): CashOutcome => ({
  id:'old-outcome',projectId:'p',opportunityId:'o',kind:'CONTACT_RESULT',mechanism:'OTHER',channel:'email',valueCents:null,valueMs:null,valueText:'BUYER_SILENT',currency:null,basis:'action c; observation silent',requestKey:'outcome:o:CONTACT_RESULT:c',createdAt:'2026-11-09T00:00:00Z',...over
});
beforeEach(() => { io.opp.state = 'DECLINED'; io.opp.priceCents=null; io.obs.length=0;io.rows.length=0;io.agreements.length=0;io.insertObservation.mockClear();io.recordAgreement.mockClear(); });
describe('contact feedback reconciliation (controlled local fixtures)', () => {
  it('never creates a no-response observation just because a lead-add action is old', async () => {
    io.opp.state = 'EXECUTING';
    await advanceJourney('p', new Date('2026-12-24T00:00:00Z'));
    expect(io.insertObservation).not.toHaveBeenCalled();
  });
  it('never learns an old derived silence as verified no-response on a terminated deal', async () => {
    io.obs.push(observation());
    await recordOutcomes(io.opp as never, 'USD');
    expect(io.rows.some(r=>r.kind === 'CONTACT_RESULT' && r.valueText === 'BUYER_SILENT')).toBe(false);
  });
  it('retains legacy silence but a late real reply corrects the current lesson without double-counting', async () => {
    io.rows.push(legacy()); io.obs.push(observation(), observation({id:'reply',kind:'BUYER_REPLIED',source:'PROVIDER',evidenceRef:'message-id',requestKey:'receipt:reply',observedAt:'2026-11-20T00:00:00Z'}));
    await recordOutcomes(io.opp as never,'USD');
    const rowsBefore = io.rows.length;
    await recordOutcomes(io.opp as never,'USD');
    expect(io.rows.length).toBe(rowsBefore);
    expect(io.rows.some(r=>r.id==='old-outcome' && r.valueText==='BUYER_SILENT')).toBe(true);
    expect((await cashOutcomeLessons('p'))[0]).toMatchObject({contacts:1, answered:1});
    expect(io.rows.some(r=>r.kind==='CONTACT_RESULT' && r.valueText==='BUYER_REPLIED')).toBe(true);
  });
  it('holds legacy Instantly won label even when the current card matches the exact outbound offer', async () => {
    io.opp.state='EXECUTING'; io.opp.priceCents=100;
    io.obs.push(observation({id:'won',kind:'BUYER_ACCEPTED',source:'PROVIDER',evidenceRef:'instantly:email:em:i_status:4;contact=c',requestKey:'observation:instantly:em:BUYER_ACCEPTED',observedAt:'2026-11-08T00:00:00Z'}));
    const r=await advanceJourney('p',new Date('2026-12-24T00:00:00Z'));
    expect(r.acceptances.agreed).toBe(0);expect(io.recordAgreement).not.toHaveBeenCalled();
    expect(r.acceptances.refused[0]?.reason).toMatch(/status|label/i);
  });
  it('does not treat pooled historical action counts as an eligible economic sample', () => {
    const pooled = {mechanism:'OTHER',channel:'email',contacts:6,answered:4,agreements:3,medianTimeToAgreementMs:null,medianAcceptedOverOfferedBp:null,completed:3,realizedContributionCents:6000,failures:[],anecdote:false};
    expect(measuredByMechanism([pooled])).toEqual({});
  });
});
it('late contrary delivery evidence holds the prior response reading without deleting it', async () => {
  io.obs.push(observation({id:'reply',kind:'BUYER_REPLIED',source:'PROVIDER',evidenceRef:'message-id',requestKey:'receipt:reply'}));
  await recordOutcomes(io.opp as never,'USD');
  expect((await cashOutcomeLessons('p'))[0]).toMatchObject({contacts:1,answered:1});
  io.obs.push(observation({id:'bounce',kind:'CONTACT_UNDELIVERABLE',source:'PROVIDER',evidenceRef:'bounce-id',requestKey:'receipt:bounce'}));
  expect((await cashOutcomeLessons('p'))[0]).toMatchObject({contacts:1,answered:0});
  expect(io.rows.some(r=>r.kind==='CONTACT_RESULT' && r.valueText==='BUYER_REPLIED')).toBe(true);
});
