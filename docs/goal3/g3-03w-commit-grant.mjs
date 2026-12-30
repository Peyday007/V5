/** Controlled native SQLite transaction challenge of exact spend repository and grant writer. No real grants or money. */
import { DatabaseSync } from 'node:sqlite';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2]||'.',mode=process.argv[3]||'green';
const read=p=>readFileSync(resolve(root,p),'utf8');
const repo=read('server/repos/cashAuthority.ts'),lock=read('server/repos/cashLock.ts');
const sha=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
const strip=s=>stripTypeScriptTypes(s,{mode:'transform'});
strip(repo);strip(lock);
const source=[repo.slice(repo.indexOf('export function cashAuthorityNow')),lock.slice(lock.indexOf('export async function serializeCash'))].join('\n').replace(/^export /gm,'');
let db,api,now,seq,hookBeforeLock;
const getDb=()=>({
 all:async(q,p=[])=>db.prepare(q).all(...p),
 run:async(q,p=[])=>{const r=db.prepare(q).run(...p);return {changes:Number(r.changes)}},
 transaction:async(fn)=>{await hookBeforeLock?.();db.exec('BEGIN IMMEDIATE');try{const r=await fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
});
const deps={getDb,newId:p=>p+'_'+(++seq),nowIso:()=>new Date(now).toISOString(),parseJson:(x,d)=>x?JSON.parse(x):d,toJson:JSON.stringify,createHash};
const orig=Date.parse('2026-12-29T12:00:00Z');
const amount=50;
let a;
const rowCount=()=>db.prepare('SELECT COUNT(*) n FROM cash_commitments').get().n;
const table=(p,name)=>read(p).match(new RegExp('CREATE TABLE IF NOT EXISTS '+name+' \\([\\s\\S]*?\\n\\);'))[0];
async function reset(){db?.close();db=new DatabaseSync(':memory:');db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES('p');");db.exec(table('server/db/migrations/052_cash_mode.sql','cash_authorities'));db.exec(table('server/db/migrations/052_cash_mode.sql','cash_commitments'));db.exec(table('server/db/migrations/056_cash_serialization.sql','cash_locks'));db.exec("CREATE UNIQUE INDEX idx_cash_commitments_key ON cash_commitments(project_id,idempotency_key); ALTER TABLE cash_commitments ADD COLUMN spent_cents INTEGER; ALTER TABLE cash_commitments ADD COLUMN payload_fingerprint TEXT;");now=orig;seq=0;hookBeforeLock=null;api=Function(...Object.keys(deps),strip(source)+'\nreturn {commit,createAuthority,revokeAuthority,getAuthority,listCommitments};')(...Object.values(deps));a=await api.createAuthority({projectId:'p',ownerUserId:'owner',createdByUserId:'owner',name:'controlled',allowedActions:['COMMIT'],prohibitions:[],maxCommittedCents:100,maxPerActionCents:90,maxConcurrent:1,currency:'USD',expiresAt:new Date(now+60000).toISOString()})}
const reserve=(extra={})=>api.commit({authorityId:a.id,projectId:'p',amountCents:amount,currency:'USD',purpose:'controlled',expectedResult:'controlled',stopCondition:'controlled',idempotencyKey:'k',createdBy:'owner',...extra});
const revoke=()=>api.revokeAuthority({authorityId:a.id,actorUserId:'owner',reason:'controlled revocation'});
const assertDenied=async r=>{assert.equal(r.ok,false);assert.equal(r.replayed,false);assert.equal(r.refusedBy,'AUTHORITY_CHANGED');assert.equal(rowCount(),0)};
const cases=[];
async function test(name,f){await reset();try{await f();cases.push({name,pass:true})}catch(e){cases.push({name,pass:false,error:e.message})}}
await test('current grant succeeds without changing grant fields',async()=>{const before=await api.getAuthority(a.id);const r=await reserve();assert.equal(r.ok,true);assert.equal(rowCount(),1);assert.deepEqual(await api.getAuthority(a.id),before)});
await test('actual committed revocation before cash lock prevents new unlinked hold',async()=>{hookBeforeLock=revoke;await assertDenied(await reserve());assert.equal((await api.getAuthority(a.id)).state,'REVOKED')});
await test('expired original grant while waiting for cash lock prevents new hold',async()=>{hookBeforeLock=()=>{now+=61000};await assertDenied(await reserve())});
await test('expires during deployable cash read; provisional row rolled back',async()=>{await assertDenied(await reserve({deployableAfter:async()=>{now+=61000;return 50}}))});
await test('controlled revoked original row during scoped final cap callback rolls back hold',async()=>{await assertDenied(await reserve({opportunityId:'o',goalAdmissionBefore:async()=>null,goalLimitAfter:async()=>{await revoke();return null}}))});
await test('changed policy version after admission cannot authorize the old judgment',async()=>{await assertDenied(await reserve({goalAdmissionBefore:async()=>null,goalLimitAfter:async()=>{db.prepare('UPDATE cash_authorities SET policy_version=2 WHERE id=?').run(a.id);return null}}))});
await test('original grant cannot substitute a changed policy with a smaller cap',async()=>{await assertDenied(await reserve({deployableAfter:async()=>{db.prepare('UPDATE cash_authorities SET max_per_action_cents=20 WHERE id=?').run(a.id);return 50}}))});
await test('valid equivalent replay does not rerun plan/goal or new grant lock',async()=>{const r=await reserve({goalAdmissionBefore:async()=>null});assert(r.ok);const again=await reserve({goalAdmissionBefore:async()=>{throw Error('replay consulted stale gate')}});assert(again.ok&&again.replayed);assert.equal(again.commitment.id,r.commitment.id);assert.equal(rowCount(),1)});
await test('existing scoped budget refusal remains independently decisive',async()=>{const r=await reserve({goalLimitAfter:async()=> 'controlled goal limit'});assert.equal(r.refusedBy,'GOAL_LIMIT');assert.equal(rowCount(),0)});
await test('existing per-action cap refusal unchanged',async()=>{const r=await reserve({amountCents:91});assert.equal(r.refusedBy,'PER_ACTION');assert.equal(rowCount(),0)});
await test('held commitment survives later revocation; no retroactive deletion',async()=>{const r=await reserve();assert(r.ok);await revoke();assert.equal(rowCount(),1);assert.equal((await api.listCommitments('p'))[0].state,'HELD')});
const failed=cases.filter(x=>!x.pass).length;console.log(JSON.stringify({kind:'controlled_native_sqlite_commit_grant_gate',sourceBlobs:{authority:sha(repo),lock:sha(lock)},passed:cases.length-failed,total:cases.length,failed,cases},null,2));if(mode==='green'&&failed)process.exitCode=1;
