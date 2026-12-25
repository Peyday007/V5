/** Controlled actual invoice read/draft-send boundary; no network or live DB. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoiceableAgreements } from '../server/services/cash/journey/position.ts';
import { emptyInvoicingPass, issueOne } from '../server/services/cash/invoicing.ts';
import type { CashAgreement, CashObservation } from '../server/domain/cashJourney.ts';
const io = vi.hoisted(() => ({
  agreements: [] as CashAgreement[], observations: [] as CashObservation[],
  invoice: { id:'inv', projectId:'p', opportunityId:'o', currency:'USD', state:'DRAFTED', stateReason:null, pipelineEntryId:'entry-a', amountCents:7500 },
  send: vi.fn(async () => { throw Error('no real send allowed'); }),
  move: vi.fn(async (_x:unknown) => true),
  authority: vi.fn(async () => ({ok:false,reason:'controlled authorization refusal'})),
}));
vi.mock('../server/repos/cashJourney.ts', () => ({
  agreementsFor: async () => io.agreements,
  observationsFor: async () => io.observations,
  agreementsInProject: async () => io.agreements,
  getObservation: async (id:string) => io.observations.find(o=>o.id===id)??null
}));
vi.mock('../server/repos/cashLedger.ts', () => ({moneyEntryByKey: async (_p:string,key:string)=>({id:'entry-'+key.split(':').at(-1)}),entriesOfKinds:vi.fn(),totalsByKind:vi.fn(),unattributedPersonPayments:vi.fn(),customerPaymentByReference:vi.fn(),getMoneyEntry:vi.fn()}));
vi.mock('../server/repos/cashInvoices.ts', () => ({listInvoices:async()=>[],draftInvoice:vi.fn(),getInvoice:async()=>io.invoice,moveInvoice:io.move}));
vi.mock('../server/repos/cashFulfillment.ts', () => ({fulfillmentsForOpportunity:vi.fn(),unresolvedRefundCents:vi.fn()}));
vi.mock('../server/repos/cashAuthority.ts', () => ({listCommitments:vi.fn()}));
vi.mock('../server/repos/cashActions.ts', () => ({actionsFor:vi.fn(),recordAction:vi.fn()}));
vi.mock('../server/repos/cashPortfolio.ts', () => ({getOpportunity:vi.fn(),needForKey:vi.fn()}));
vi.mock('../server/repos/cashMode.ts', () => ({getCashMode:vi.fn(),recordCashEvent:vi.fn()}));
vi.mock('../server/services/cash/journey/fulfillment.ts', () => ({readObligation:vi.fn()}));
vi.mock('../server/services/cash/money.ts', () => ({contributionFrom:vi.fn()}));
vi.mock('../server/services/cash/effects.ts', () => ({
  commercialOperationsFor:vi.fn(), ISSUE_INVOICE_NAMESPACE:{name:'invoice'}, issueInvoiceOperation:vi.fn(),issueInvoiceReserved:vi.fn(),sendIssueInvoice:io.send,adapterStatus:vi.fn()
}));
vi.mock('../server/services/cash/authority.ts', () => ({actionContext:()=>({}),checkCommercialAuthority:io.authority}));
vi.mock('../server/services/cash/capabilities.ts', () => ({readCapability:vi.fn()}));
vi.mock('../server/repos/idempotency.ts', () => ({listAttempts:vi.fn()}));
vi.mock('../server/services/cash/needs.ts', () => ({raiseNeed:vi.fn()}));
vi.mock('../server/services/cash/opportunities.ts', () => ({recordMoneyEvent:vi.fn(),voidUncoveredDrafts:vi.fn()}));
vi.mock('../server/services/cash/providers/payments.ts', () => ({usablePaymentReader:vi.fn()}));
vi.mock('../server/services/cash/providers/stripe.ts', () => ({TAX_TREATMENTS:[],dueDateSeconds:vi.fn()}));
vi.mock('../server/repos/cashLock.ts', () => ({serializeCash:async (_p:string,_c:string,fn:()=>Promise<unknown>)=>fn()}));
const agreement=(over:Partial<CashAgreement>={}):CashAgreement=>({id:'a',projectId:'p',opportunityId:'o',amountCents:7500,currency:'USD',deliverable:'scope',acceptanceCondition:'accept',evidenceKind:'WRITTEN_ACCEPTANCE',evidenceRef:'instantly:email:em:i_status:4;contact=c',observationId:'status',state:'AGREED',releasedReason:null,releasedBy:null,releasedAt:null,requestKey:'agreement:a',recordedBy:'BRAIN',createdAt:'2026-11-02T00:00:00Z',updatedAt:'2026-11-02T00:00:00Z',...over});
const obs=(over:Partial<CashObservation>={}):CashObservation=>({id:'status',projectId:'p',opportunityId:'o',kind:'BUYER_ACCEPTED',source:'PROVIDER',channel:'email',evidenceRef:'instantly:email:em:i_status:4;contact=c',amountCents:null,currency:null,note:null,observedAt:'2026-11-02T00:00:00Z',recordedBy:'BRAIN',requestKey:'observation:instantly:em:BUYER_ACCEPTED',createdAt:'2026-11-02T00:00:00Z',...over});
beforeEach(()=>{io.agreements.splice(0);io.observations.splice(0);io.move.mockClear();io.authority.mockClear();io.send.mockClear();});
describe('new effect admission for an already recorded legacy agreement',()=>{
  it('excludes status-only pipeline from new invoice selection without deleting original commitments',async()=>{
    io.agreements.push(agreement());io.observations.push(obs());
    expect(await invoiceableAgreements({projectId:'p',opportunityId:'o'})).toEqual([]);
    expect(io.agreements).toHaveLength(1);expect(io.agreements[0]!.state).toBe('AGREED');
  });
  it('holds an already drafted invoice before authority/capability or send; does not void it',async()=>{
    io.agreements.push(agreement());io.observations.push(obs());
    const pass=emptyInvoicingPass();await issueOne(io.invoice as never,pass);
    expect(pass.withheld[0]?.because).toMatch(/status|evidence/i);
    expect(io.authority).not.toHaveBeenCalled();expect(io.send).not.toHaveBeenCalled();
    expect(io.move.mock.calls[0]?.[0]).toMatchObject({from:'DRAFTED',to:'DRAFTED'});
  });
  it('allows separately evidenced agreement; refuses missing linked or different scope receipt',async()=>{
    io.agreements.push(agreement({id:'b',evidenceRef:'signed document',observationId:null,evidenceKind:'SIGNED_AGREEMENT'}),agreement({id:'c',evidenceRef:'other reply',observationId:'missing'}),agreement({id:'d',evidenceRef:'other reply',observationId:'other'}));
    io.observations.push(obs({id:'other',projectId:'elsewhere',evidenceRef:'actual message',requestKey:'receipt:other'}));
    expect((await invoiceableAgreements({projectId:'p',opportunityId:'o'})).map(x=>x.agreement.id)).toEqual(['b']);
  });
});
