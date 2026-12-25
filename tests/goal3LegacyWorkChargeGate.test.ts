/** Controlled production entry-point checks, never send or create actual work. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { prepare } from '../server/services/cash/perform.ts';
import { advanceFulfillment, declare, retryWork } from '../server/services/cash/journey/fulfillment.ts';
const io=vi.hoisted(()=>({
  agreement:{id:'a',projectId:'p',opportunityId:'o',amountCents:7500,currency:'USD',state:'AGREED',observationId:'status',evidenceRef:'instantly:email:em:i_status:4;contact=c',deliverable:'scope',acceptanceCondition:'accept'},
  observation:{id:'status',projectId:'p',opportunityId:'o',kind:'BUYER_ACCEPTED',source:'PROVIDER',requestKey:'observation:instantly:em:BUYER_ACCEPTED',evidenceRef:'instantly:email:em:i_status:4;contact=c'},
  opp:{id:'o',projectId:'p',currency:'USD',state:'EXECUTING',payer:'buyer',title:'piece'},
  need:vi.fn(async (_:unknown)=>({ok:true,value:{id:'need'}})),
  declare:vi.fn(async()=>{throw Error('no new fulfillment');}),create:vi.fn(async()=>{throw Error('no actual work');}),release:vi.fn(async()=>{throw Error('no actual retry');}),
}));
vi.mock('../server/repos/cashJourney.ts',()=>({agreementsFor:async()=>[io.agreement],agreementsInProject:async()=>[io.agreement],getAgreement:async()=>io.agreement,getObservation:async()=>io.observation}));
vi.mock('../server/repos/cashPortfolio.ts',()=>({getOpportunity:async()=>io.opp,listNeeds:async()=>[],needForKey:async()=>null,openNeedForKey:async()=>null,transitionOpportunity:vi.fn()}));
vi.mock('../server/repos/cashMode.ts',()=>({getCashMode:async()=>({currency:'USD'}),recordCashEvent:vi.fn(),cashEventsOfKind:vi.fn()}));
vi.mock('../server/repos/cashFulfillment.ts',()=>({claimFulfillmentWork:io.create,declareFulfillment:io.declare,fulfillmentEvents:vi.fn(),fulfillmentForAgreement:async()=>null,getFulfillment:vi.fn(),recordFulfillmentEvent:vi.fn(),releaseFulfillmentWork:io.release,unresolvedRefundCents:vi.fn()}));
vi.mock('../server/db/database.ts',()=>({getDb:()=>{throw Error('database unavailable');}}));
vi.mock('../server/repos/cashLedger.ts',()=>({listMoneyEntries:vi.fn(),totalsByKind:vi.fn(),customerPaymentByReference:vi.fn(),moneyEntryByKey:vi.fn()}));
vi.mock('../server/repos/cashLock.ts',()=>({serializeCash:vi.fn()}));
vi.mock('../server/repos/factory.ts',()=>({getCampaignByChangeRequest:vi.fn(),getChangeRequest:vi.fn()}));
vi.mock('../server/repos/russellCandidates.ts',()=>({getCandidate:vi.fn()}));
vi.mock('../server/repos/russellMissions.ts',()=>({latestMissionForCandidate:vi.fn()}));
vi.mock('../server/repos/idempotency.ts',()=>({listAttempts:vi.fn(),operationsByCorrelation:vi.fn(),resolveUncertain:vi.fn(),getOperation:vi.fn(),operationNow:vi.fn()}));
vi.mock('../server/services/factory/contract.ts',()=>({ContractError:Error,submitObjective:io.create}));
vi.mock('../server/services/russell/judgment.ts',()=>({capture:io.create}));
vi.mock('../server/services/cash/needs.ts',()=>({closeNeed:vi.fn(),raiseNeed:io.need}));
vi.mock('../server/services/cash/conditions.ts',()=>({readNeedCondition:vi.fn()}));
vi.mock('../server/services/cash/effects.ts',()=>({REFUND_NAMESPACE:{name:'refund'},refundAdapter:vi.fn(),sendRefund:vi.fn(),COMMERCIAL_EFFECTS:{},commercialOperationsFor:vi.fn(),adapterForNamespace:vi.fn(),commercialOperationsInProject:vi.fn(),intentFor:vi.fn(),isPerformable:vi.fn(),receiptOf:vi.fn(),sendCommercialEffect:vi.fn(),usableAdapter:vi.fn()}));
vi.mock('../server/services/cash/opportunities.ts',()=>({recordMoneyEvent:vi.fn(),refuse:(reason:string)=>({ok:false,reason}),actionKey:vi.fn(),beginExecution:vi.fn()}));
vi.mock('../server/services/effects/engine.ts',()=>({OperationConflict:Error,OperationInProgress:Error}));
vi.mock('../server/services/effects/external.ts',()=>({reconcileInterruptedEffect:vi.fn(),recoverExternalEffect:vi.fn()}));
vi.mock('../server/services/effects/posture.ts',()=>({decideCommitmentContinuation:vi.fn()}));
vi.mock('../server/services/cash/authority.ts',()=>({actionContext:vi.fn(),checkCommercialAuthority:vi.fn(),recordEffectReceipt:vi.fn()}));
vi.mock('../server/services/cash/capabilities.ts',()=>({readCapability:vi.fn()}));
vi.mock('../server/repos/cashActions.ts',()=>({actionsFor:vi.fn(),recordAction:vi.fn()}));
vi.mock('../server/services/cash/outreach.ts',()=>({composeBuyerMessage:vi.fn()}));
vi.mock('../server/services/cash/invoicing.ts',()=>({emptyInvoicingPass:vi.fn(),issueOne:vi.fn()}));
vi.mock('../server/repos/cashInvoices.ts',()=>({listInvoices:vi.fn()}));
vi.mock('../server/services/cash/alternatives.ts',()=>({continuationAlternativesFor:vi.fn(),primaryChannel:vi.fn()}));
vi.mock('../server/services/cash/journey/deal.ts',()=>({agreementsFor:async()=>[io.agreement],recordAgreement:vi.fn()}));
vi.mock('../server/services/cash/journey/position.ts',()=>({dealPosition:async()=>({
  agreements:[io.agreement],observations:[io.observation],invoices:[],
  pnl:{agreedRevenueCents:7500,invoicedCents:0,creditedGrossCents:0,owedByBuyerCents:0}
})}));
vi.mock('../server/domain/cashFulfillment.ts',()=>({FULFILLMENT_KINDS:['PERSON','SUPPLIER','SOFTWARE','RESEARCH'],RECORDABLE_FULFILLMENT_EVENTS:[]}));
beforeEach(()=>{io.need.mockClear();io.declare.mockClear();io.create.mockClear();io.release.mockClear()});
describe('legacy unsupported agreement holds new charge and work',()=>{
 it('refuses aggregate direct charge rather than billing the legacy status amount or falling back to card price',async()=>{
  const result=await prepare('ACCEPT_PAYMENT',io.opp as never);
  expect(result).toMatchObject({ok:false,reason:expect.stringMatching(/status|evidence/i)});
 });
 it('direct declaration and retry are refused and the tick routes to a reconciliation need',async()=>{
  const declaration=await declare({projectId:'p',agreementId:'a',kind:'SOFTWARE',performer:'Factory',repositoryRemote:'local',actorRef:'OWNER'});
  expect(declaration).toMatchObject({ok:false,reason:expect.stringMatching(/status|evidence/i)});
  const retry=await retryWork({projectId:'p',agreementId:'a',reason:'try again',actorRef:'OWNER'});
  expect(retry).toMatchObject({ok:false,reason:expect.stringMatching(/status|evidence/i)});
  const pass=await advanceFulfillment('p');
  expect(pass.workCreated).toEqual([]);
  expect(io.need.mock.calls[0]?.[0]).toMatchObject({requestKey:'agreement-evidence:a'});
  expect(io.declare).not.toHaveBeenCalled();expect(io.create).not.toHaveBeenCalled();expect(io.release).not.toHaveBeenCalled();
  expect(io.agreement.state).toBe('AGREED');
 });
});
