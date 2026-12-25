/** Controlled actual-vs-forecast cost receipts. No genuine market ledger is asserted. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as spending from '../server/services/goals/spending.ts';
const io=vi.hoisted(()=>{
 const goal={id:'g',title:'goal',target:{projectId:'p',currency:'USD',setAt:'2026-12-01T00:00:00Z'}};
 const candidate={id:'new',projectId:'p',currency:'USD',state:'READY',peakFundingCents:10000};
 return {goal,candidate,target:{projectId:'p',currency:'USD',capitalCeilingCents:100000,capitalBeforeProofCents:30000,capitalPerWeekCents:null,proven:false,achieved:false,since:'2026-12-01T00:00:00Z'} as any,
  links:[] as any[],liveGoalIds:['g'],publications:[] as any[],opps:new Map<string,any>(),ledger:new Map<string,any>(),holds:[] as any[],
  reads:vi.fn(async (input:any)=>new Map(input.opportunityIds.map((id:string)=>[id,{all:io.ledger.get(id)??{},goal:io.ledger.get(id)??{},proof:io.ledger.get(id)??{}}]))),
 };
});
vi.mock('../server/repos/register.ts',()=>({
 listLinks:async(_goal:string,options:any)=>io.links.filter(l=>options?.includeSuperseded||!l.supersededAt),
 getWorkstream:async()=>io.goal,workstreamsForRef:async()=>io.liveGoalIds,workstreamEventsMentioning:async()=>io.publications,allWorkstreamEventsOfKind:async()=>io.publications
}));
vi.mock('../server/repos/cashPortfolio.ts',()=>({getOpportunity:async(id:string)=>io.opps.get(id)??null,getOpportunitiesByIds:async(ids:string[])=>new Map(ids.filter(id=>io.opps.has(id)).map(id=>[id,io.opps.get(id)]))}));
vi.mock('../server/repos/cashActions.ts',()=>({actionsFor:async()=>[]}));
// The existing scenario owner reserves arr_ for modeled arrangements, never persisted opening rows.
vi.mock('../server/services/cash/goalScenario.ts',()=>({isArrangementId:(id:string)=>id.startsWith('arr_')}));
vi.mock('../server/services/goals/target.ts',()=>({readTarget:async()=>io.target}));
vi.mock('../server/repos/cashLedger.ts',()=>({scopedGoalMoneyTotals:io.reads}));
vi.mock('../server/repos/cashAuthority.ts',()=>({listCommitments:async()=>io.holds}));
const at='2026-12-24T00:00:00Z';
const link=(id:string, supersededAt:string|null=null,relation='PURSUES')=>({kind:'OPPORTUNITY',ref:id,relation,supersededAt,createdAt:'2026-12-01T00:00:00Z'});
beforeEach(()=>{vi.clearAllMocks();io.links=[link('new')];io.liveGoalIds=['g'];io.publications=[];io.opps=new Map([['new',io.candidate]]);io.ledger=new Map();io.holds=[];io.target={...io.target,proven:false,achieved:false,capitalCeilingCents:100000,capitalBeforeProofCents:30000,capitalPerWeekCents:null};});
describe('goal pre-proof exposure',()=>{
 it('failed superseded pursuit cost cannot repeatedly reset a test budget',async()=>{
  io.links.push(link('old',at));io.opps.set('old',{...io.candidate,id:'old',state:'DECLINED',peakFundingCents:25000});io.ledger.set('old',{COST:25000});
  expect(await spending.goalSpendingRefusal({opportunity:io.candidate as any,neededCents:10000,now:new Date(at)})).toMatch(/pre-proof/i);
 });
 it('duplicate links and active actual cost/peak are not charged twice',async()=>{
  io.links.push(link('active'),link('active'));
  io.opps.set('active',{...io.candidate,id:'active',state:'EXECUTING',peakFundingCents:15000});io.ledger.set('active',{COST:8000});
  expect(await spending.goalSpendingRefusal({opportunity:io.candidate as any,neededCents:10000,now:new Date(at)})).toBeNull();
 });
 it('a project-level payment is not scoped proof and a refund eliminates scoped proof',async()=>{
  io.target.proven=true;io.links.push(link('old'));io.opps.set('old',{...io.candidate,id:'old',state:'DECLINED'});io.ledger.set('old',{COST:25000,CUSTOMER_PAYMENT:5000,REFUND:5000});
  expect(await spending.goalSpendingRefusal({opportunity:io.candidate as any,neededCents:10000,now:new Date(at)})).toMatch(/pre-proof/i);
  io.ledger.set('old',{COST:25000,CUSTOMER_PAYMENT:5000,REFUND:0});
  expect(await spending.goalSpendingRefusal({opportunity:io.candidate as any,neededCents:10000,now:new Date(at)})).toBeNull();
 });
 it('actual provisional hold plus prior irreversible costs is caught before commit',async()=>{
  io.links.push(link('old',at));io.opps.set('old',{...io.candidate,id:'old',state:'DECLINED'});io.ledger.set('old',{COST:25000});
  io.holds=[{opportunityId:'new',projectId:'p',currency:'USD',state:'HELD',amountCents:10000}];
  expect(await (spending as any).goalCommitmentRefusal({opportunity:io.candidate,currency:'USD',now:new Date(at)})).toMatch(/pre-proof/i);
  io.holds[0].amountCents=5000;
  expect(await (spending as any).goalCommitmentRefusal({opportunity:io.candidate,currency:'USD',now:new Date(at)})).toBeNull();
 });
 it('actual simultaneous and weekly caps remain independent of proof and already settled cost',async()=>{
  io.target.proven=true;io.target.capitalBeforeProofCents=null;io.target.capitalCeilingCents=20000;io.target.capitalPerWeekCents=25000;
  io.links.push(link('old'));io.opps.set('old',{...io.candidate,id:'old',state:'DECLINED'});io.ledger.set('old',{CUSTOMER_PAYMENT:5000,COST:5000});
  io.holds=[{opportunityId:'new',projectId:'p',currency:'USD',state:'HELD',amountCents:21000,createdAt:at}];
  expect(await (spending as any).goalCommitmentRefusal({opportunity:io.candidate,currency:'USD',now:new Date(at)})).toMatch(/held and unpaid/);
  io.holds[0].amountCents=15000;io.holds.push({opportunityId:'old',projectId:'p',currency:'USD',state:'SETTLED',amountCents:11000,createdAt:at});
  expect(await (spending as any).goalCommitmentRefusal({opportunity:io.candidate,currency:'USD',now:new Date(at)})).toMatch(/seven days/);
  io.holds[1].createdAt='2026-12-02T00:00:00Z';
  expect(await (spending as any).goalCommitmentRefusal({opportunity:io.candidate,currency:'USD',now:new Date(at)})).toBeNull();
 });
 it('material historical attribution changes the spending basis; empty research links and duplicates do not',async()=>{
  const read=()=> (spending as any).goalFundingBasis(io.goal,io.target,new Date(at));
  const initial=await read();
  io.links.push(link('research',null,'SOURCE'));io.opps.set('research',{...io.candidate,id:'research',state:'DISCOVERED'});
  expect(await read()).toEqual(initial);
  io.links.push(link('old',at));io.opps.set('old',{...io.candidate,id:'old',state:'DECLINED'});io.ledger.set('old',{COST:25000});
  const material=await read();
  expect(material.rows).toEqual([{id:'old',spent:25000,held:0,unpaid:0,payments:0,refunds:0,peak:0}]);
  expect(material).not.toEqual(initial);
  io.links.push(link('old',at));expect(await read()).toEqual(material);
 });
 it('a published opening with no live relation still carries its goal budget, including superseded published attempts',async()=>{
  io.liveGoalIds=[];io.links=[];
  io.publications=[
    {workstreamId:'g',detail:{plan:{strategy:{opportunityIds:['new']},chain:[]}}},
    {workstreamId:'g',detail:{plan:{strategy:{opportunityIds:['old']},chain:[]}}},
  ];
  io.opps.set('old',{...io.candidate,id:'old',state:'DECLINED'});io.ledger.set('old',{COST:25000});
  io.holds=[{opportunityId:'new',projectId:'p',currency:'USD',state:'HELD',amountCents:10000}];
  expect(await (spending as any).goalCommitmentRefusal({opportunity:io.candidate,currency:'USD',now:new Date(at)})).toMatch(/pre-proof/i);
  expect(await spending.goalSpendingRefusal({opportunity:io.candidate as any,neededCents:10000,now:new Date(at)})).toMatch(/pre-proof/i);
  expect((await (spending as any).goalFundingBasis(io.goal,io.target,new Date(at))).rows.map((row:any)=>row.id)).toEqual(['new','old']);
 });
 it('a provisional revision weighs existing actual funding even before its opening is linked or first published',async()=>{
  io.links=[];io.ledger.set('new',{COST:7500});
  const plain=await (spending as any).goalFundingBasis(io.goal,io.target,new Date(at));
  const weighed=await (spending as any).goalFundingBasis(io.goal,io.target,new Date(at),['new']);
  expect(plain.rows).toEqual([]);expect(weighed.rows).toMatchObject([{id:'new',spent:7500}]);
 });
 it('superseding a plan cannot release a still-executing historical opening or change the funding digest by itself',async()=>{
  io.liveGoalIds=[];io.links=[];io.target.capitalCeilingCents=20000;
  io.opps.set('old',{...io.candidate,id:'old',state:'EXECUTING',peakFundingCents:15000});
  const old={workstreamId:'g',detail:{plan:{strategy:{opportunityIds:['old']},chain:[]}}};
  const fresh={workstreamId:'g',detail:{plan:{strategy:{opportunityIds:['new']},chain:[]}}};
  io.publications=[old];
  const proposed=await spending.goalFundingBasis(io.goal as any,io.target,new Date(at),['new']);
  io.publications=[fresh,old];
  expect(await spending.goalFundingBasis(io.goal as any,io.target,new Date(at),['new'])).toEqual(proposed);
  expect(await spending.goalSpendingRefusal({opportunity:io.candidate as any,neededCents:10000,now:new Date(at)})).toMatch(/tie up/i);
 });
 it('a virtual arrangement in a proposed or historical plan is not an unreadable persisted opening or fabricated cash receipt',async()=>{
  io.publications=[{workstreamId:'g',detail:{plan:{strategy:{opportunityIds:['new','arr_market:cohort']},chain:[]}}}];
  io.ledger.set('new',{COST:1000});
  const basis=await spending.goalFundingBasis(io.goal as any,io.target,new Date(at),['new','arr_model']);
  expect(basis?.rows).toEqual([{id:'new',spent:1000,held:0,unpaid:0,payments:0,refunds:0,peak:0}]);
  expect(await spending.goalSpendingRefusal({opportunity:io.candidate as any,neededCents:10000,now:new Date(at)})).toBeNull();
  expect(await spending.goalCommitmentRefusal({opportunity:io.candidate as any,currency:'USD',now:new Date(at)})).toBeNull();
 });
 it('unreadable target or a missing published dependency cannot silently approve new spending',async()=>{
  io.liveGoalIds=[];io.links=[];io.publications=[{workstreamId:'g',detail:{plan:{strategy:{opportunityIds:['new','missing']},chain:[]}}}];
  io.target.capitalBeforeProofCents=null;
  expect(await spending.goalSpendingRefusal({opportunity:io.candidate as any,neededCents:10000,now:new Date(at)})).toMatch(/reconcile/i);
  io.publications=[{workstreamId:'g',detail:{plan:{strategy:{opportunityIds:['new']},chain:[]}}}];
  const target=io.target;io.target=null;
  expect(await spending.goalCommitmentRefusal({opportunity:io.candidate as any,currency:'USD',now:new Date(at)})).toMatch(/reconcile/i);
  expect(await spending.goalSpendingRefusal({opportunity:io.candidate as any,neededCents:10000,now:new Date(at)})).toMatch(/reconcile/i);
  io.target=target;
 });
 it('out-of-scope costs and other currency holds are not converted or charged',async()=>{
  io.links.push(link('foreign',at));io.opps.set('foreign',{...io.candidate,id:'foreign',projectId:'other',state:'DECLINED'});io.ledger.set('foreign',{COST:800000});
  io.holds=[{opportunityId:'new',projectId:'p',currency:'CAD',state:'HELD',amountCents:500000}];
  expect(await (spending as any).goalCommitmentRefusal({opportunity:io.candidate,currency:'USD',now:new Date(at)})).toBeNull();
  expect(io.reads.mock.calls.every(([x])=>x.projectId==='p'&&x.currency==='USD'&&!x.opportunityIds.includes('foreign'))).toBe(true);
 });
});
