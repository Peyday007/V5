/** Exact-source controlled native SQLite replay. No live provider, spend or claimed market outcome. */
import { DatabaseSync } from 'node:sqlite';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2]||'.', mode=process.argv[3]||'green';
const read=p=>readFileSync(resolve(root,p),'utf8');
const repo=read('server/repos/idempotency.ts'), external=read('server/services/effects/external.ts'), cash=read('server/services/cash/effects.ts'), admission=read('server/services/planning/contactAdmission.ts'), posture=read('server/services/effects/posture.ts');
const hash=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
const strip=s=>stripTypeScriptTypes(s,{mode:'transform'});
for(const s of [repo,external,cash,admission,posture]) strip(s);
function cut(s,a,b){const i=s.indexOf(a),j=b?s.indexOf(b,i+1):s.length;if(i<0||j<0)throw Error(a);return s.slice(i,j)}
const source=[
 cut(repo,'export function operationNow'),
 cut(external,'export interface ExternalRunInput'),
 cut(admission,'export const PUBLISHED_PLAN_EVENT').replaceAll("await import('./sessionPlanning.ts')","sessionPlanning"),
 cut(cash,'export async function sendCommercialEffect','/** The receipt an outcome').replaceAll("await import('../planning/contactAdmission.ts')","contactAdmission").replaceAll("await import('../../repos/cashAuthority.ts')","cashAuthority"),
 cut(posture,'export function outcomesOf','/** Pure: the health'),
 'const contactAdmission={publishedPlanContactHold};',
].join('\n').replace(/^export /gm,'');
let db, now, seq, api, state, sendCount, queryCount, grantReads, planReads, intentReads, reconcileCount, hooks, records, providerOutcome, reconcileOutcome, providerKey;
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const getDb=()=>({
 get:async(q,p=[])=>{queryCount++;return db.prepare(q).get(...p)},
 all:async(q,p=[])=>{queryCount++;return db.prepare(q).all(...p)},
 run:async(q,p=[])=>{queryCount++;const r=db.prepare(q).run(...p);
   if(q.includes("SET phase = 'SENT'")) hooks.mark?.();
   if(q.includes('INSERT INTO effect_attempts')) hooks.open?.();
   if(q.includes('SET attempt_count = attempt_count + 1')) hooks.begin?.();
   return {changes:Number(r.changes)};
 },
});
const adapter={name:'controlled.provider',effectClass:'EXTERNAL_IDEMPOTENT',validate:x=>x,fingerprintInputs:x=>x,send:async({providerKey:key})=>{sendCount++;providerKey=key;return providerOutcome},reconcile:async()=>{reconcileCount++;return reconcileOutcome}};
const ns={name:'controlled.contact',version:1,principalScope:'PRINCIPAL',retention:'PERMANENT'};
const contact={action:'CONTACT_BUYER',projectId:'p',opportunityId:'o',occurrence:'trial',authorityId:'grant-1',amountCents:null,stateAtSend:'READY',payload:{to:'controlled.invalid'}};
const sessionPlanning={planningState:async()=>{planReads++;if(state.planError)throw Error('unreadable proof');const stale=db.prepare("SELECT COUNT(*) n FROM measured_receipts WHERE material=1").get().n>0;return {final:stale?null:{digest:'d',contractDigest:'c',basis:{},plan:{strategy:{opportunityIds:['o']}}},currentCheck:{digest:'d',contractDigest:'c',basis:{},brain:{financial:{status:'ACCEPTED'}},problems:[]},staleBecause:stale?['material recorded receipt reversed projected cash']:[]}}};
const cashAuthority={liveAuthority:async()=>{grantReads++;if(state.grantError)throw Error('grant read failed');return state.grant}};
const deps={getDb,newId:p=>p+'_'+(++seq),nowIso:()=>new Date(now).toISOString(),parseJson:(s,d)=>s?JSON.parse(s):d,toJson:JSON.stringify,FINGERPRINT_VERSION:1,assertValidKey:()=>{},fingerprintKey:sha,fingerprintRequest:sha,scopeHash:sha,deriveProviderKey:({operationId})=>operationId,BRAIN_BOUNDARY:'controlled',
 OperationConflict:Error,OperationInProgress:Error,openCircuit:async()=>state.circuit?{}:null,withheldReason:()=> 'circuit open',
 getWorkstream:async()=>({projectId:'p',target:{projectId:'p'}}),workstreamEventsMentioning:async()=>[{workstreamId:'g',detail:{plan:{strategy:{opportunityIds:['o']}}}}],allWorkstreamEventsOfKind:async()=>[],sessionPlanning,
 COMMERCIAL_EFFECTS:{CONTACT_BUYER:{doing:'controlled contact'}},performedNamespace:()=>ns,usableAdapter:()=>adapter,effectCorrelation:(o,a,occ,r)=>[o,a,occ,r].join('.'),commercialEffectKey:(...x)=>x.join('.'),principalIdFor:()=> 'cash',EFFECT_INTENT_KIND:'CONTACT_INTENT',
 intentFor:async()=>{intentReads++;return records[0]?.detail??null},recordCashEvent:async r=>{records.push(r);hooks.intent?.()},cashAuthority};
function reset(){db?.close();db=new DatabaseSync(':memory:');db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES('p'); CREATE TABLE work_items(id TEXT PRIMARY KEY); CREATE TABLE measured_receipts(id TEXT PRIMARY KEY,material INTEGER NOT NULL);");db.exec(read('server/db/migrations/016_idempotency.sql'));seq=0;now=Date.parse('2026-12-29T12:00:00Z');state={grant:{id:'grant-1',allowedActions:['CONTACT_BUYER'],prohibitions:[]}};sendCount=queryCount=grantReads=planReads=intentReads=reconcileCount=0;hooks={};records=[];providerOutcome={kind:'CONFIRMED',receiptRef:'controlled-receipt'};reconcileOutcome={kind:'UNKNOWN'};providerKey=null;api=Function(...Object.keys(deps),strip(source)+'\nreturn {sendCommercialEffect,runExternalEffect,listAttempts,latestSentAttempt,outcomesOf,getOperation,recoverExternalEffect,findOperation};')(...Object.values(deps))}
const reverse=()=>db.prepare('INSERT INTO measured_receipts VALUES(?,1)').run('refund-'+(++seq));
const getAttempts=async op=>api.listAttempts(op.id);
const send=()=>api.sendCommercialEffect(contact);
const caseResults=[];
async function test(name,f){reset();try{await f();caseResults.push({name,pass:true})}catch(e){caseResults.push({name,pass:false,error:e.message})}}
const hold=async(result)=>{assert.equal(result.status,'FAILED');assert.match(result.withheld,/hold new buyer contact|New buyer contact held|no longer authorizes|authorization dependency|published plan dependency/);assert.equal(sendCount,0);assert.equal(result.operation.failureCategory,'NOT_AUTHORIZED')};
await test('fresh checked plan sends once; replay bypasses gate even after change',async()=>{const result=await send();assert.equal(result.status,'CONFIRMED');assert.equal(sendCount,1);assert.equal(records.length,1);const checks=planReads;reverse();const replay=await send();assert.equal(replay.status,'REPLAYED');assert.equal(sendCount,1);assert.equal(planReads,checks);assert.equal((await getAttempts(result.operation)).length,1)});
await test('known stale publication refuses before effect attempt, including provider health',async()=>{reverse();const result=await send();await hold(result);assert.equal(records.length,0);assert.equal((await getAttempts(result.operation)).length,0)});
await test('receipt arrives while recording commercial intent',async()=>{hooks.intent=reverse;await hold(await send())});
await test('receipt arrives during beginAttempt durable write',async()=>{hooks.begin=reverse;await hold(await send())});
await test('receipt arrives during openAttempt durable write',async()=>{hooks.open=reverse;await hold(await send())});
await test('receipt arrives at SENT marker, late guard refuses and classifies only intent',async()=>{hooks.mark=reverse;const result=await send();await hold(result);const attempts=await getAttempts(result.operation);assert.equal(attempts.length,1);assert.equal(attempts[0].phase,'INTENT');assert.equal(attempts[0].outcome,'FAILED');assert(attempts[0].endedAt);assert.equal(await api.latestSentAttempt(result.operation.id),null);assert.deepEqual(api.outcomesOf(result.operation,attempts),[]);assert.equal(reconcileCount,0)});
await test('revoked grant at SENT marker holds contact before provider invocation',async()=>{hooks.mark=()=>{state.grant=null};await hold(await send())});
await test('replacement grant is not substituted at final boundary',async()=>{hooks.mark=()=>{state.grant={...state.grant,id:'grant-2'}};await hold(await send())});
await test('new contact prohibition after early grant validation is enforced',async()=>{hooks.mark=()=>{state.grant.prohibitions=['CONTACT_BUYER']};await hold(await send())});
await test('failed current planning read at final boundary holds instead of sending',async()=>{hooks.mark=()=>{state.planError=true};await hold(await send())});
await test('thrown late grant read is a negative authorization result',async()=>{hooks.mark=()=>{state.grantError=true};await hold(await send())});
await test('expired reservation during final dependency read cannot invoke provider',async()=>{hooks.mark=()=>{now+=16*60*1000};await assert.rejects(send());assert.equal(sendCount,0);const row=db.prepare('SELECT phase,outcome FROM effect_attempts').get();assert.equal(row.phase,'SENT');assert.equal(row.outcome,null)});
await test('late refusal can retry only after actual revalidation; same logical intent no duplicate',async()=>{hooks.mark=reverse;const blocked=await send();await hold(blocked);hooks={};now+=1000;db.exec('DELETE FROM measured_receipts');const success=await send();assert.equal(success.status,'CONFIRMED');assert.equal(sendCount,1);assert.equal(records.length,1);assert.equal(success.operation.id,blocked.operation.id);const attempts=await getAttempts(success.operation);assert.equal(attempts.length,2);assert.equal(attempts.filter(a=>a.phase!=='INTENT').length,1)});
await test('recoverable native-idempotent prior possible send remains uncertain after late hold',async()=>{const first=await send();const op=first.operation.id;db.prepare("UPDATE idempotency_operations SET state='RESERVED', completed_at=NULL,recover_after=?,result_ref=NULL WHERE id=?").run(new Date(now-1000).toISOString(),op);db.prepare("UPDATE effect_attempts SET phase='SENT',outcome=NULL,ended_at=NULL,receipt_ref=NULL WHERE operation_id=?").run(op);hooks.mark=reverse;const next=await send();assert.equal(next.status,'UNCERTAIN');assert.equal(sendCount,1);assert.equal(reconcileCount,1);const attempts=await getAttempts(next.operation);assert.equal(attempts.length,2);assert.equal(attempts.find(a=>a.attemptNumber===2).phase,'INTENT');assert.equal((await api.latestSentAttempt(op)).attemptNumber,1)});
await test('late hold may reconcile an actual earlier confirmed provider receipt; never another send',async()=>{const first=await send();const op=first.operation.id;db.prepare("UPDATE idempotency_operations SET state='RESERVED', completed_at=NULL,recover_after=?,result_ref=NULL WHERE id=?").run(new Date(now-1000).toISOString(),op);db.prepare("UPDATE effect_attempts SET phase='SENT',outcome=NULL,ended_at=NULL,receipt_ref=NULL WHERE operation_id=?").run(op);hooks.mark=reverse;reconcileOutcome={kind:'FOUND',receiptRef:'original-provider-receipt'};const next=await send();assert.equal(next.status,'RECONCILED');assert.equal(next.receiptRef,'original-provider-receipt');assert.equal(sendCount,1);assert.equal(reconcileCount,1);assert.equal((await api.latestSentAttempt(op)).attemptNumber,1)});
await test('circuit hold precedes any contact intent or provider call',async()=>{state.circuit=true;const result=await send();assert.equal(result.status,'FAILED');assert.match(result.withheld,/circuit/);assert.equal(sendCount,0);assert.equal(planReads,0);assert.equal(records.length,0);assert.equal((await getAttempts(result.operation)).length,0)});
await test('generic noncontact/no authorization hook path is unchanged',async()=>{const result=await api.runExternalEffect({adapter,namespace:ns,projectId:'p',key:'generic',businessId:'generic',payload:{note:'x'},principalType:'SYSTEM',principalId:'generic'});assert.equal(result.status,'CONFIRMED');assert.equal(sendCount,1);assert.equal(planReads,0)});
const fail=caseResults.filter(c=>!c.pass);console.log(JSON.stringify({kind:'controlled_native_sqlite_effect_gate',sourceBlobs:{repo:hash(repo),external:hash(external),cash:hash(cash),admission:hash(admission),posture:hash(posture)},total:caseResults.length,passed:caseResults.length-fail.length,failed:fail.length,cases:caseResults},null,2));if(mode==='green'&&fail.length)process.exitCode=1;
