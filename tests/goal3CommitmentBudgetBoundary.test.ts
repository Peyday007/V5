import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import ts from 'typescript';
import { commit } from '../server/repos/cashAuthority.ts';
const io=vi.hoisted(()=>{
 const authority={id:'grant',project_id:'p',currency:'USD',state:'ACTIVE',starts_at:'2026-12-01',expires_at:null,max_per_action_cents:100000,max_committed_cents:100000,allowed_actions:'[]',prohibitions:'[]'};
 return {authority,rows:[] as any[],next:0,inside:false};
});
vi.mock('../server/repos/util.ts',()=>({newId:()=>String(++io.next),nowIso:()=> '2026-12-24T00:00:00Z',parseJson:(s:string,d:any)=>{try{return JSON.parse(s);}catch{return d;}},toJson:JSON.stringify}));
vi.mock('../server/repos/cashLock.ts',()=>({serializeCash:async(_p:string,_c:string,fn:()=>Promise<any>)=>{
 const snapshot=[...io.rows];io.inside=true;try{return await fn();}catch(error){io.rows=snapshot;throw error;}finally{io.inside=false;}
}}));
vi.mock('../server/db/database.ts',()=>({getDb:()=>({
 all:async(sql:string,params:any[])=>{
  if(sql.includes('FROM cash_authorities'))return [io.authority];
  if(sql.includes('SUM(CASE WHEN'))return [{total:io.rows.reduce((n,x)=>n+x.amount_cents,0)}];
  if(sql.includes('idempotency_key = ?'))return io.rows.filter(x=>x.project_id===params[0]&&x.idempotency_key===params[1]);
  if(sql.includes('cash_commitments WHERE id = ?'))return io.rows.filter(x=>x.id===params[0]);
  throw Error('unexpected SQL: '+sql);
 },
 run:async(sql:string,p:any[])=>{
  if(!sql.includes('INSERT INTO cash_commitments')||!io.inside)throw Error('expected transactional insert');
  const [id,authority_id,project_id,opportunity_id,amount_cents,currency,purpose,expected_result,stop_condition,idempotency_key,payload_fingerprint,created_by,created_at,updated_at]=p;
  if(io.rows.some(x=>x.project_id===project_id&&x.idempotency_key===idempotency_key))return {changes:0};
  io.rows.push({id,authority_id,project_id,opportunity_id,amount_cents,currency,purpose,expected_result,stop_condition,idempotency_key,payload_fingerprint,created_by,created_at,updated_at,state:'HELD'});return {changes:1};
 }
})}));
const request=()=>({authorityId:'grant',projectId:'p',opportunityId:'o',amountCents:10000,currency:'USD',purpose:'test',expectedResult:'receipt',stopCondition:'stop',idempotencyKey:'key',createdBy:'owner',deployableAfter:async()=>10000});
beforeEach(()=>{io.rows=[];io.inside=false;io.next=0;});
describe('new goal limit checked while provisional commitment is locked',()=>{
 it('refusal rolls back the new hold, with no claim an equivalent one exists',async()=>{
  const hook=vi.fn(async()=>{expect(io.inside).toBe(true);expect(io.rows).toHaveLength(1);return 'pre-proof budget exhausted';});
  const result=await commit({...request(),goalLimitAfter:hook} as any);
  expect(result).toMatchObject({ok:false,refusedBy:'GOAL_LIMIT',commitment:null,replayed:false});expect(io.rows).toHaveLength(0);
 });
 it('a stale or superseded plan holds fresh discretionary commitment before provisional insertion',async()=>{
  const hook=vi.fn(async()=>{expect(io.inside).toBe(true);expect(io.rows).toHaveLength(0);return 'stale financial basis';});
  const result=await commit({...request(),goalAdmissionBefore:hook} as any);
  expect(result).toMatchObject({ok:false,refusedBy:'PLAN_HOLD',commitment:null,replayed:false});
  expect(hook).toHaveBeenCalledOnce();expect(io.rows).toHaveLength(0);
 });
 it('fresh current approval is checked pre-insert, but mismatched, released and exact replay keys never consult the new-plan gate',async()=>{
  const hook=vi.fn(async()=>{expect(io.rows).toHaveLength(0);return null;});
  expect(await commit({...request(),goalAdmissionBefore:hook} as any)).toMatchObject({ok:true,replayed:false});
  const denied=vi.fn(async()=> 'later evidence stale');
  expect(await commit({...request(),goalAdmissionBefore:denied} as any)).toMatchObject({ok:true,replayed:true});
  expect(await commit({...request(),amountCents:20000,goalAdmissionBefore:denied} as any)).toMatchObject({ok:false,replayed:false});
  io.rows[0].state='RELEASED';
  expect(await commit({...request(),goalAdmissionBefore:denied} as any)).toMatchObject({ok:false,replayed:true});
  expect(hook).toHaveBeenCalledOnce();expect(denied).not.toHaveBeenCalled();expect(io.rows).toHaveLength(1);
 });
 it('a successful exact replay does not create a second hold or re-judge prior obligation',async()=>{
  const hook=vi.fn(async()=>null);
  expect(await commit({...request(),goalLimitAfter:hook} as any)).toMatchObject({ok:true,replayed:false});
  const denied=vi.fn(async()=> 'later evidence changed');
  expect(await commit({...request(),goalLimitAfter:denied} as any)).toMatchObject({ok:true,replayed:true});
  expect(hook).toHaveBeenCalledOnce();expect(denied).not.toHaveBeenCalled();expect(io.rows).toHaveLength(1);
 });
});

describe('actual commitSpend caller: focused source slice, controlled database and permission reads',()=>{
 const source=fs.readFileSync('server/services/cash/opportunities.ts','utf8');
 const start=source.indexOf('export async function commitSpend(');
 const end=source.indexOf('/**\n * Whether a PIPELINE',start);
 const js=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const req={projectId:'p',opportunityId:'o',action:'TEST',amountCents:10000,purpose:'test',expectedResult:'receipt',stopCondition:'stop',idempotencyKey:'key',actorRef:'owner'};
 const caller=(hold:()=>Promise<string|null>,grantRead=vi.fn(async()=>({ok:true,authority:{id:'grant',currency:'USD'}})))=>{
   const notify=vi.fn(async()=>{});
   const fn=new Function('checkCommercialAuthority','actionContext','getOpportunity','commitCents','cashPosition','goalCommitmentRefusal','publishedPlanSpendHold','recordCashEvent','refuse','exports',js+'\nreturn commitSpend;')(
     grantRead,()=>({}),async()=>({id:'o',projectId:'p'}),commit,async()=>({deployableCents:10000}),async()=>null,hold,notify,(reason:string)=>({ok:false,reason}),{});
   return {fn,notify,grantRead};
 };
 it('the actual caller withholds stale, previously published spend without inserting or emitting committed receipt',async()=>{
   const hold=vi.fn(async()=> 'stale financial basis');const {fn,notify}=caller(hold);
   expect(await fn(req)).toMatchObject({ok:false,reason:'stale financial basis'});
   expect(io.rows).toHaveLength(0);expect(notify).not.toHaveBeenCalled();
   expect(hold).toHaveBeenCalledWith({projectId:'p',opportunityId:'o'});
 });
 it('an equivalent prior commitment remains an exact replay after evidence changed, without new receipt',async()=>{
   const first=caller(async()=>null);expect(await first.fn(req)).toMatchObject({ok:true});expect(first.notify).toHaveBeenCalledOnce();
   const hold=vi.fn(async()=> 'stale now');const retry=caller(hold);
   expect(await retry.fn(req)).toMatchObject({ok:true,message:'This commitment already existed.'});
   expect(hold).not.toHaveBeenCalled();expect(retry.notify).not.toHaveBeenCalled();expect(io.rows).toHaveLength(1);
 });
 it('a replaced grant during plan admission cannot mint a new commitment',async()=>{
   const grantRead=vi.fn().mockResolvedValueOnce({ok:true,authority:{id:'grant',currency:'USD'}}).mockResolvedValue({ok:true,authority:{id:'different',currency:'USD'}});
   const {fn,notify}=caller(async()=>null,grantRead);
   expect(await fn(req)).toMatchObject({ok:false,reason:expect.stringMatching(/grant|authority/i)});
   expect(io.rows).toHaveLength(0);expect(notify).not.toHaveBeenCalled();
 });
});
