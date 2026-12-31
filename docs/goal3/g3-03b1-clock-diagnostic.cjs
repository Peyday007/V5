'use strict';
// Controlled repository writer and exact scheduling projection, no actual market claim.
const fs=require('node:fs'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite'),{stripTypeScriptTypes:strip}=require('node:module');
const [ledgerPath,planPath]=process.argv.slice(2);
if(!ledgerPath||!planPath)throw Error('usage: node clock-diagnostic.cjs ledger.ts plan.ts');
const repo=fs.readFileSync(ledgerPath,'utf8'),plan=fs.readFileSync(planPath,'utf8');
function fn(s,n){const m=new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m').exec(s);if(!m)throw Error(n);return s.slice(m.index,s.indexOf('\n}\n',m.index)+3).replace(/^export /,'')}
(async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE cash_money_entries(id TEXT PRIMARY KEY,project_id,opportunity_id,commitment_id,idempotency_key,payload_fingerprint,kind,amount_cents,currency,verified_reference,funds_available_at,occurred_at,note,recorded_by,created_at,UNIQUE(project_id,idempotency_key)); CREATE TABLE cash_opportunities(project_id,updated_at,created_at); CREATE TABLE cash_value_layers(project_id,updated_at); CREATE TABLE workstreams(id,updated_at); CREATE TABLE construction_facts(source_claim_id,project_id,workstream_id,created_at); CREATE TABLE workstream_events(workstream_id,kind);');
 let counter=0,time='2026-12-30T10:00:00.000Z';
 const getDb=()=>({all:async(q,p)=>db.prepare(q).all(...p),get:async(q,p)=>db.prepare(q).get(...p),run:async(q,p)=>db.prepare(q).run(...p)});
 const names=['ledgerNow','mapEntry','moneyFingerprint','canonicalMoneyOccurrence','recordMoney','knownMoneyOccurrence','addKnownMoneyCents','totalsByKind'];
 const api=new Function('getDb','crypto','newId','nowIso',strip(names.map(n=>fn(repo,n)).join('\n'))+'\nreturn {recordMoney,totalsByKind};')(getDb,crypto,()=>String(++counter),()=>time);
 const guard=plan.split('\n').find(l=>l.includes("due === 'REFRESH' && held?.acceptance.status === 'NOT_SUPPORTED'"));
 const constants=['PLAN_EVIDENCE_FLOOR_MS','PLAN_REFRESH_MS'].map(n=>plan.match(new RegExp('^(?:export )?const '+n+' = [^\\n]+','m'))[0].replace(/^export /,'')).join('\n');
 const schedule=new Function('getDb','cardFactsForProject','restructureEvidenceOf','sha256','canonicalJson',strip(constants+'\n'+['planInputsFingerprint','planDue'].map(n=>fn(plan,n)).join('\n')+'\nasync function holdGuard(due,held,projectId,fingerprint,lastInputs,id){'+guard+';return due;}')+'\nreturn {planInputsFingerprint,planDue,holdGuard,PLAN_REFRESH_MS,PLAN_EVIDENCE_FLOOR_MS};')(getDb,async()=>[],async()=>new Map(),s=>crypto.createHash('sha256').update(s).digest('hex'),JSON.stringify);
 const write={projectId:'p',opportunityId:'o',kind:'COST',amountCents:25000,currency:'USD',occurredAt:'2026-12-30T11:00:00.000Z',recordedBy:'controlled-fixture',idempotencyKey:'receipt'};
 const receipt=await api.recordMoney(write); const again=await api.recordMoney(write);
 const f=()=>schedule.planInputsFingerprint('p','g');
 const before=await f(), beforeMoney=await api.totalsByKind({projectId:'p',currency:'USD',asOf:time});
 time='2026-12-30T11:01:00.000Z';
 const later=await f(), laterMoney=await api.totalsByKind({projectId:'p',currency:'USD',asOf:time});
 const since=Date.parse('2026-12-30T10:00:00.000Z');
 const due=schedule.planDue({now:Date.parse(time),since,inputs:later,lastInputs:before});
 const held=await schedule.holdGuard(due,{acceptance:{status:'NOT_SUPPORTED'}},'p',f,new Map([['g',before]]),'g');
 const result={controlledDiagnostic:true,sourceSha256:{ledger:crypto.createHash('sha256').update(repo).digest('hex'),plan:crypto.createHash('sha256').update(plan).digest('hex')},nativeWriterAcceptedFutureOccurrence:receipt.ok,duplicateReplayed:again.replayed,count:db.prepare('SELECT COUNT(*) n FROM cash_money_entries').get().n,beforeMoney,laterMoney,fingerprintUnchanged:before===later,refreshDue:due,heldRefreshAfterGuard:held,scope:'repository native writer permits future occurrence; higher-level production caller admission not established'};
 console.log(JSON.stringify(result,null,2));
 if(!receipt.ok||!again.replayed||before!==later||laterMoney.COST!==25000||beforeMoney.COST!==undefined||due!=='REFRESH'||held!==null)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
