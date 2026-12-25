/** Controlled publication/feedback receipts; no genuine market observation is asserted. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { publishedPlanContactHold, publishedPlanSpendHold } from '../server/services/planning/contactAdmission.ts';
import { sendCommercialEffect } from '../server/services/cash/effects.ts';
const io=vi.hoisted(()=>{
 const oldPlan={strategy:{opportunityIds:['o']},chain:[]};
 const publication={workstreamId:'g',detail:{plan:oldPlan}};
 const final={digest:'digest',contractDigest:'contract',basis:{financialFeedback:'current'},plan:oldPlan};
 const check={digest:'digest',contractDigest:'contract',basis:final.basis,problems:[],brain:{}};
 const current=()=>({final, currentCheck:check,staleBecause:[]});
 return {oldPlan,publication,final,check,current,publications:[publication] as any[],goal:{projectId:'p'} as any,state:current() as any,
   failRead:false,
   authority:{id:'grant',allowedActions:['CONTACT_BUYER'],prohibitions:[]} as any,
   intent:[] as any[],record:vi.fn(async (event:any)=>{io.intent.push(event);}),
   states:vi.fn(async (_id:string,_options:unknown)=>io.state),
   send:vi.fn(),
 };
});
vi.mock('../server/repos/register.ts',()=>({
 workstreamEventsMentioning:async()=>{if(io.failRead)throw Error('unreadable');return io.publications;},
 getWorkstream:async()=>io.goal
}));
// The existing publication state reader is the IO boundary here. Its actual
// financial-basis invalidation was tested separately; no DB is touched.
vi.mock('../server/services/planning/sessionPlanning.ts',()=>({planningState:io.states}));
vi.mock('../server/repos/cashMode.ts',()=>({
 cashEventsOfKind:async()=>io.intent,cashEventsOfKindInProject:async()=>[],recordCashEvent:io.record
}));
vi.mock('../server/repos/cashAuthority.ts',()=>({liveAuthority:async()=>io.authority}));
vi.mock('../server/services/effects/adapter.ts',()=>({listAdapters:()=>[{name:'test',namespace:'cash.contact_buyer'}]}));
vi.mock('../server/repos/idempotency.ts',()=>({operationsByCorrelation:async()=>[]}));
vi.mock('../server/services/effects/external.ts',()=>({findExternalOperation:vi.fn(),runExternalEffect:async(input:any)=>{
 const held=await input.beforeNewSend?.();
 if(held)return {status:'FAILED',withheld:held};
 io.send();return {status:'CONFIRMED'};
}}));
const request=()=>({action:'CONTACT_BUYER',projectId:'p',opportunityId:'o',occurrence:'1',payload:{},authorityId:'grant',amountCents:null,stateAtSend:'READY'} as const);
beforeEach(()=>{vi.clearAllMocks();io.publications=[io.publication];io.goal={projectId:'p'};io.state=io.current();io.failRead=false;io.authority={id:'grant',allowedActions:['CONTACT_BUYER'],prohibitions:[]};io.intent=[];});
describe('exact published dependency holds new contact',()=>{
 it('stale actual financial basis prevents outbound contact and writes no send intent',async()=>{
  io.state={final:null,currentCheck:io.check,staleBecause:['the actual project cash changed']};
  const result=await sendCommercialEffect(request());
  expect(result).toMatchObject({status:'FAILED',withheld:expect.stringMatching(/actual project cash changed/)});
  expect(io.send).not.toHaveBeenCalled();expect(io.record).not.toHaveBeenCalled();
  expect(io.states).toHaveBeenCalledWith('g',{resumePending:false});
 });
 it('new revision excluded the formerly selected opening, even without a live goal link',async()=>{
  io.state={...io.current(),final:{...io.final,plan:{strategy:{opportunityIds:['other']},chain:[]}}};
  expect(await publishedPlanContactHold(request())).toMatch(/excluded/);
 });
 it('only exact structured plan membership matters, not SQL substring or unrelated prose',async()=>{
  io.publications=[{workstreamId:'g',detail:{note:'o',plan:{strategy:{opportunityIds:['other']},chain:[]}}}];
  io.state={final:null,currentCheck:null,staleBecause:['unrelated']};io.goal=null;
  expect(await publishedPlanContactHold(request())).toBeNull();
  expect(io.states).not.toHaveBeenCalled();
 });
 it('an exactly matched fresh checked plan permits only the original grant and intent',async()=>{
  expect(await sendCommercialEffect(request())).toMatchObject({status:'CONFIRMED'});
  expect(io.record).toHaveBeenCalledTimes(1);expect(io.send).toHaveBeenCalledTimes(1);
  io.authority={...io.authority,id:'replacement'};
  expect(await sendCommercialEffect(request())).toMatchObject({status:'FAILED',withheld:expect.stringMatching(/grant/)});
  expect(io.send).toHaveBeenCalledTimes(1);
 });
 it('paused goal, changed project, missing basis and unreadable history hold',async()=>{
  io.goal={projectId:'p',pausedAt:'now'};
  expect(await publishedPlanContactHold(request())).toMatch(/live matching/);
  io.goal={projectId:'other'};
  expect(await publishedPlanContactHold(request())).toMatch(/live matching/);
  io.goal={projectId:'p'};io.state={...io.current(),final:{...io.final,basis:null}};
  expect(await publishedPlanContactHold(request())).toMatch(/unchecked/);
  io.state={...io.current(),currentCheck:{...io.check,brain:{financial:{status:'EVALUATION_PENDING'}}}};
  expect(await publishedPlanContactHold(request())).toMatch(/unchecked/);
  io.failRead=true;expect(await publishedPlanContactHold(request())).toMatch(/could not be read/);
 });
 it('discretionary spend uses the same current-publication gate but never grants authority',async()=>{
  expect(await publishedPlanSpendHold(request())).toBeNull();
  io.state={final:null,currentCheck:io.check,staleBecause:['the actual project cash changed']};
  expect(await publishedPlanSpendHold(request())).toMatch(/discretionary commitment held.*actual project cash changed/);
  io.state=io.current();io.goal={projectId:'p',cancelledAt:'now'};
  expect(await publishedPlanSpendHold(request())).toMatch(/live matching goal/);
  io.goal={projectId:'p'};io.state={...io.current(),final:{...io.final,plan:{strategy:{opportunityIds:['other']},chain:[]}}};
  expect(await publishedPlanSpendHold(request())).toMatch(/excluded/);
  io.publications=[{workstreamId:'g',detail:{note:'o',plan:{strategy:{opportunityIds:['other']},chain:[]}}}];
  const reads=io.states.mock.calls.length;
  expect(await publishedPlanSpendHold(request())).toBeNull();expect(io.states.mock.calls).toHaveLength(reads);
  expect(io.record).not.toHaveBeenCalled();expect(io.send).not.toHaveBeenCalled();
 });
 it('an earlier intent under another grant must not be relabelled as a fresh effect',async()=>{
  await sendCommercialEffect(request());io.authority={...io.authority,id:'new-grant'};
  expect(await sendCommercialEffect({...request(),authorityId:'new-grant'})).toMatchObject({status:'FAILED',withheld:expect.stringMatching(/earlier contact intent/)});
  expect(io.send).toHaveBeenCalledTimes(1);expect(io.record).toHaveBeenCalledTimes(1);
 });
});
