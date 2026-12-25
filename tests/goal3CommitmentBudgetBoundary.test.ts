import { beforeEach, describe, expect, it, vi } from 'vitest';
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
 it('a successful exact replay does not create a second hold or re-judge prior obligation',async()=>{
  const hook=vi.fn(async()=>null);
  expect(await commit({...request(),goalLimitAfter:hook} as any)).toMatchObject({ok:true,replayed:false});
  const denied=vi.fn(async()=> 'later evidence changed');
  expect(await commit({...request(),goalLimitAfter:denied} as any)).toMatchObject({ok:true,replayed:true});
  expect(hook).toHaveBeenCalledOnce();expect(denied).not.toHaveBeenCalled();expect(io.rows).toHaveLength(1);
 });
});
