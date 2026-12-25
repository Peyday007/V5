/** Controlled exact external-effect engine test. No provider, database or real market action. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runExternalEffect } from '../server/services/effects/external.ts';
const io=vi.hoisted(()=>{
 const make=()=>({id:'operation',state:'RESERVED',recoverAfter:'2026-12-24T00:00:00Z',attemptCount:0, failureCategory:null});
 return {make,operation:make() as any,outcome:'RESERVED',latest:null as any,circuit:false,
   fail:vi.fn(async (_id:string, decision:any)=>{io.operation.failureCategory=decision.category;return true;}),
   begin:vi.fn(async()=>1),open:vi.fn(async()=>({id:'attempt'})),mark:vi.fn(async()=>true),
   send:vi.fn(async()=>({kind:'REJECTED',category:'PROVIDER_REJECTED',retryable:false})),
   closed:vi.fn(async()=>true),uncertain:vi.fn(async()=>true),
 };
});
vi.mock('../server/repos/idempotency.ts',()=>({
 armRecovery:vi.fn(async()=>true),closeAttempt:io.closed,failOperation:io.fail,getOperation:async()=>io.operation,
 latestSentAttempt:async()=>io.latest,markAttemptSent:io.mark,markUncertain:io.uncertain,openAttempt:io.open,
 operationNow:()=> '2026-12-24T01:00:00Z',resolveUncertain:vi.fn(async()=>true),
 reserveOperation:async()=>({outcome:io.outcome,operation:io.operation}),succeedOperation:vi.fn(async()=>true),
 takeOverOperation:vi.fn(async()=>true),retakeReleasedOperation:vi.fn(async()=>{io.operation.failureCategory=null;return true;}),beginAttemptOn:io.begin,findOperation:vi.fn()
}));
vi.mock('../server/services/effects/fingerprint.ts',()=>({
 FINGERPRINT_VERSION:1,assertValidKey:vi.fn(),fingerprintKey:()=> 'key',fingerprintRequest:()=> 'request',scopeHash:()=> 'scope'
}));
vi.mock('../server/services/effects/adapter.ts',()=>({deriveProviderKey:()=> 'provider-key'}));
vi.mock('../server/services/effects/engine.ts',()=>({BRAIN_BOUNDARY:'brain',OperationConflict:Error,OperationInProgress:Error}));
vi.mock('../server/db/database.ts',()=>({getDb:()=>{throw Error('no database in diagnostic');}}));
vi.mock('../server/services/effects/posture.ts',()=>({openCircuit:async()=>io.circuit?{}:null,withheldReason:()=> 'circuit'}));
function input(hold:()=>Promise<string|null>){return {
 adapter:{name:'test',effectClass:'EXTERNAL_IDEMPOTENT',validate:(x:unknown)=>x,fingerprintInputs:(x:unknown)=>x,send:io.send},
 namespace:{name:'cash.contact_buyer',version:1,principalScope:'PROJECT'},projectId:'p',key:'key',businessId:'b',payload:{},
 principalType:'SYSTEM',principalId:'brain',beforeNewSend:hold
} as any;}
beforeEach(()=>{vi.clearAllMocks();io.operation=io.make();io.outcome='RESERVED';io.latest=null;io.circuit=false;});
describe('fresh authority applies only before a new provider send',()=>{
 it('holds a stale plan before any sent attempt',async()=>{
  const result=await runExternalEffect(input(async()=> 'actual financial basis changed'));
  expect(result).toMatchObject({status:'FAILED',withheld:'actual financial basis changed'});
  expect(io.send).not.toHaveBeenCalled();expect(io.open).not.toHaveBeenCalled();expect(io.mark).not.toHaveBeenCalled();
  expect(io.fail).toHaveBeenCalledWith('operation',{category:'NOT_AUTHORIZED',terminal:false,detail:'actual financial basis changed'});
 });
 it('denies an unreadable guard without calling the provider',async()=>{
  const result=await runExternalEffect(input(async()=>{throw Error('unavailable');}));
  expect(result).toMatchObject({status:'FAILED',withheld:expect.stringMatching(/could not/i)});
  expect(io.send).not.toHaveBeenCalled();
 });
 it('allows a fresh action, still governed by the ordinary provider outcome',async()=>{
  const result=await runExternalEffect(input(async()=>null));
  expect(result.status).toBe('FAILED');expect(io.send).toHaveBeenCalledTimes(1);expect(io.mark).toHaveBeenCalledTimes(1);
 });
 it('finished replay never executes a new gate and never resends',async()=>{
  io.outcome='REPLAY';io.operation.state='SUCCEEDED';
  const guard=vi.fn(async()=> 'stale');
  const result=await runExternalEffect(input(guard));
  expect(result.status).toBe('REPLAYED');expect(guard).not.toHaveBeenCalled();expect(io.send).not.toHaveBeenCalled();
 });
 it('retry after revalidation clears the released hold before another attempt',async()=>{
  io.outcome='RECOVERABLE';io.operation.failureCategory='NOT_AUTHORIZED';
  await runExternalEffect(input(async()=>null));
  expect(io.send).toHaveBeenCalledTimes(1);
  const {retakeReleasedOperation}=await import('../server/repos/idempotency.ts');
  expect(retakeReleasedOperation).toHaveBeenCalledTimes(1);
 });
 it('an already uncertain send stays reconcilable when the circuit is open',async()=>{
  io.outcome='RECOVERABLE';io.latest={id:'old',endedAt:null,outcome:null};io.circuit=true;
  const result=await runExternalEffect(input(async()=> 'stale'));
  expect(result).toMatchObject({status:'UNCERTAIN'});
  expect(io.send).not.toHaveBeenCalled();expect(io.fail).not.toHaveBeenCalled();
 });
 it('a circuit without a previous send still reports a withheld dependency, not uncertainty',async()=>{
  io.circuit=true;
  const outcome=await runExternalEffect(input(async()=>null));
  expect(outcome).toMatchObject({status:'FAILED',withheld:'circuit'});
  expect(io.send).not.toHaveBeenCalled();expect(io.fail).toHaveBeenCalledTimes(1);
 });
 it('old uncertain idempotent attempt is not turned into a definite failure when new send is held',async()=>{
  io.outcome='RECOVERABLE';io.latest={id:'old',endedAt:null,outcome:null};
  const result=await runExternalEffect(input(async()=> 'stale'));
  expect(result).toMatchObject({status:'UNCERTAIN'});
  expect(io.send).not.toHaveBeenCalled();expect(io.fail).not.toHaveBeenCalled();
 });
});
