'use strict';
// Controlled native SQLite source-slice only. No live/personal/market evidence.
const fs=require('node:fs'), crypto=require('node:crypto'), {DatabaseSync}=require('node:sqlite'), {stripTypeScriptTypes:strip}=require('node:module');
const [ledgerPath,planPath,targetPath]=process.argv.slice(2);
if(!targetPath) throw Error('usage: node replay.cjs ledger.ts plan.ts target.ts');
const repo=fs.readFileSync(ledgerPath,'utf8'),plan=fs.readFileSync(planPath,'utf8'),target=fs.readFileSync(targetPath,'utf8');
const sha=src=>crypto.createHash('sha256').update(src).digest('hex');
function fn(s,n){const m=new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m').exec(s);if(!m)throw Error(n);return s.slice(m.index,s.indexOf('\n}\n',m.index)+3).replace(/^export /,'')}
const constLine=(s,n)=>s.match(new RegExp('^(?:export )?const '+n+' = [^\\n]+','m'))[0].replace(/^export /,'');
const block=(s,n)=>{const i=s.indexOf('export const '+n+':');return s.slice(i,s.indexOf('\n};',i)+3).replace(/^export /,'')};
async function main(){
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE cash_money_entries(id TEXT PRIMARY KEY,project_id,opportunity_id,commitment_id,idempotency_key,payload_fingerprint,kind,amount_cents,currency,verified_reference,funds_available_at,occurred_at,note,recorded_by,created_at,UNIQUE(project_id,idempotency_key)); CREATE TABLE cash_opportunities(project_id,updated_at,created_at); CREATE TABLE cash_value_layers(project_id,updated_at); CREATE TABLE workstreams(id,updated_at); CREATE TABLE construction_facts(source_claim_id,project_id,workstream_id,created_at); CREATE TABLE workstream_events(workstream_id,kind);');
 let counter=0,queries=[],time='2026-12-30T10:00:00.000Z';
 const getDb=()=>({all:async(q,p)=>{queries.push(q);return db.prepare(q).all(...p)},get:async(q,p)=>{queries.push(q);return db.prepare(q).get(...p)},run:async(q,p)=>{queries.push(q);return db.prepare(q).run(...p)}});
 const names=['ledgerNow','mapEntry','moneyFingerprint','canonicalMoneyOccurrence','recordMoney','knownMoneyOccurrence','addKnownMoneyCents','totalsByKind'];
 const api=new Function('getDb','crypto','newId','nowIso',strip(names.map(n=>fn(repo,n)).join('\n'))+'\nreturn {recordMoney,totalsByKind};')(getDb,crypto,()=>String(++counter).padStart(4,'0'),()=>time);
 const metrics=strip(block(target,'METRIC_RULES')+'\n'+['achievedFrom','countedKinds'].map(n=>fn(target,n)).join('\n'))+'\nreturn {achievedFrom,countedKinds};';
 const {achievedFrom,countedKinds}=new Function(metrics)();
 const targetAPI=new Function('totalsByKind','goalScope','daysLeftOf','achievedFrom','countedKinds','GOAL_METRIC_LABEL','RUN_RATE_DAYS','DAY',strip(fn(target,'readTarget'))+'\nreturn readTarget;')(api.totalsByKind,()=>({recurring:null}),()=>10,achievedFrom,countedKinds,{SETTLED_CASH:'settled',COLLECTED_CASH:'collected',CONTRIBUTION:'contribution'},30,86400000);
 const goal={id:'g',target:{projectId:'p',currency:'USD',metric:'SETTLED_CASH',setAt:'2026-12-30T09:00:00.000Z',amountCents:1000000,capitalCeilingCents:1000},dueAt:'2026-12-31T00:00:00.000Z'};
 const guard=plan.split('\n').find(l=>l.includes("due === 'REFRESH' && held?.acceptance.status === 'NOT_SUPPORTED'"));
 const capture=plan.split('\n').find(l=>l.includes('if (await recordGoalOutcome(id, now, (current) => reconcileHeldTarget'));
 const captureDecl=plan.split('\n').find(l=>l.includes('let admittedClockCount: number | undefined;'))??'';
 const fingerprint=plan.split('\n').find(l=>l.includes('const fingerprint = async (): Promise<string | null>'));
 const constants=['PLAN_EVIDENCE_FLOOR_MS','PLAN_REFRESH_MS','ARRIVAL_PARTS'].map(n=>constLine(plan,n)).join('\n');
 const scopeCode=constants+'\n'+['planInputsFingerprint','planDue','inputsTakenOver','recordGoalOutcome','reconcileHeldTarget'].map(n=>fn(plan,n)).join('\n')+'\n'+
 'const lastReadings=new Map();const lastInputs=new Map();let observed=null;\nasync function tickSnapshot(now, id, projectId, since, prior, targetPrior){\n if(targetPrior) lastReadings.set(id,{target:targetPrior,acceptance:{status:"NOT_SUPPORTED"}}); else lastReadings.delete(id);\n if(prior!==undefined) lastInputs.set(id,prior);else lastInputs.delete(id);\n'+captureDecl+'\n'+capture+' }\n'+fingerprint+';\n const inputs=await fingerprint();let due=planDue({now:now.getTime(),since,inputs,lastInputs:lastInputs.get(id)});const held=lastReadings.get(id);\n'+guard+'\nreturn {inputs,due,held:!!held};}\n';
 // Preserve the actual callback capture, fingerprint closure and held condition; 
 // no call to advanceGoalPlans/route effects or user data. Track the existing target observer separately.
 const native = new Function('getDb','cardFactsForProject','restructureEvidenceOf','sha256','canonicalJson','getWorkstream','readTarget','newId','workstreamEventsOfKind','recordWorkstreamEvent',strip(scopeCode)+'\nreturn {tickSnapshot,recordGoalOutcome,inputsTakenOver,PLAN_REFRESH_MS,PLAN_EVIDENCE_FLOOR_MS};')(getDb,async()=>[],async()=>new Map(),sha,JSON.stringify,async()=>goal,targetAPI,()=>{throw Error('unexpected outcome write')},async()=>[],async()=>{throw Error('unexpected event')});
 const checks=[]; const check=(name,actual,expected)=>checks.push({name,actual,expected,pass:JSON.stringify(actual)===JSON.stringify(expected)});
 const write=(key,occurredAt,extra={})=>api.recordMoney({projectId:'p',opportunityId:'o',kind:'COST',amountCents:25000,currency:'USD',occurredAt,recordedBy:'controlled-fixture',idempotencyKey:key,...extra});
 const snapshot=async(at,since,prior,heldTarget)=>{queries=[];let targetReading;const now=new Date(at);const s=await native.tickSnapshot(now,'g','p',Date.parse(since),prior,heldTarget);const tickReads=queries.slice();const sums=await api.totalsByKind({projectId:'p',currency:'USD',asOf:at});targetReading=await targetAPI(goal,now);return {...s,sums,targetReading,tickReads}};
 const start='2026-12-30T10:00:00.000Z';
 const occurrence='2026-12-30T11:00:00.000Z';
 const receipt=await write('future-cost',occurrence),again=await write('future-cost',occurrence);
 check('same-count future COST accepted by exact prior repository writer',receipt.ok,true);
 check('duplicate is same receipt and row',again.replayed&&again.entry?.id===receipt.entry?.id,true);
 // Foreign future events are present before baseline; their later clock transition must not wake this goal.
 await write('foreign-currency','2026-12-30T10:30:00.000Z',{currency:'EUR'});
 await write('foreign-project','2026-12-30T10:30:00.000Z',{projectId:'p-other'});
 const initial=await snapshot(start,start,undefined,null);
 check('future cost not admitted at earlier snapshot',initial.sums.COST??0,0);
 check('no additional ledger reads in ordinary target-scan/fingerprint tick',initial.tickReads.filter(q=>q.includes('SELECT id, opportunity_id, kind, amount_cents')).length,1);
 const shield=await snapshot('2026-12-30T10:30:00.000Z',start,initial.inputs,initial.targetReading);
 check('foreign project/currency clock transition does not wake',shield.due,null);
 check('still no own future receipt admitted',shield.inputs===initial.inputs,true);
 const entered=await snapshot(occurrence,start,initial.inputs,initial.targetReading);
 check('own cost becomes admitted exactly at occurrence',entered.sums.COST,25000);
 check('settled metric still unchanged despite cost arrival',entered.targetReading.achievedCents,initial.targetReading.achievedCents);
 check('held target remains same metric so adaptation depends on fingerprint',entered.held,true);
 check('same-count clock arrival changes input',entered.inputs!==initial.inputs,true);
 check('held refresh no longer suppressed',entered.due,'REFRESH');
 check('no additional scans; only old held guard rereads compact fingerprint',entered.tickReads.filter(q=>q.includes('SELECT id, opportunity_id, kind, amount_cents')).length,1);
 const stable=await snapshot('2026-12-30T11:30:00.000Z',occurrence,entered.inputs,entered.targetReading);
 check('after re-read identical admitted count does not repeat held refresh',stable.due,null);
 // Earlier than two-minute floor: the crossing stays pending, and is taken once floor passes.
 time='2026-12-30T12:00:00.000Z';
 const s2=time;
 await write('short-clock','2026-12-30T12:01:00.000Z',{kind:'REFUND',amountCents:500});
 const base=await snapshot(s2,s2,undefined,null);
 // Use native target same amount by a cost, not refund (refund changes settled metric); here evaluate route hold with prior null.
 const short=await snapshot('2026-12-30T12:01:00.000Z',s2,base.inputs,null);
 check('before evidence floor, new clock arrival does not re-read',short.due,null);
 const floor=await snapshot('2026-12-30T12:02:00.000Z',s2,base.inputs,null);
 check('at floor clock admission wakes EVIDENCE',floor.due,'EVIDENCE');
 check('arrival not consumed at floor',native.inputsTakenOver(base.inputs,floor.inputs),base.inputs);
 // Backdated known-later receipt and offset occurrence clock. Both have immutable count and use exact legacy normalizer.
 time='2026-12-30T13:00:00.000Z';
 await write('late-knowledge','2026-12-30T08:00:00.000Z');
 await write('legacy-occurrence','2026-12-30T13:15:00.000Z');
 db.prepare('UPDATE cash_money_entries SET occurred_at=? WHERE idempotency_key=?').run('2026-12-30T08:15:00-05:00','legacy-occurrence');
 const early='2026-12-30T12:55:00.000Z';
 const k0=await snapshot(early,early,undefined,null);
 const k1=await snapshot(time,early,k0.inputs,null);
 check('same-count future-known backdated receipt wakes when actually known',k1.due,'EVIDENCE');
 check('known earlier expense enters all-time cost but not target-so-far',k1.sums.COST,k0.sums.COST+25000);
 const k2=await snapshot('2026-12-30T13:14:59.999Z',time,k1.inputs,null);
 check('offset occurs one millisecond later; no early wake',k2.due,null);
 const k3=await snapshot('2026-12-30T13:15:00.000Z',time,k1.inputs,null);
 check('offset instant recognized at exact boundary',k3.due,'EVIDENCE');
 check('offset actual cost admitted at exact boundary',k3.sums.COST,k1.sums.COST+25000);
 // Native paged scan callback/legacy closure shape; one query per page, not per row.
 time='2026-12-30T14:00:00.000Z';for(let i=0;i<501;i++)await write('page-'+i,time,{amountCents:1});
 queries=[];let clockCount,ledgerScope;
 await api.totalsByKind({projectId:'p',currency:'USD',asOf:time,onAsOfScope:s=>ledgerScope=s,onAdmittedClockCount:n=>clockCount=n});
 check('preserves existing closure scope field shape',Object.keys(ledgerScope).sort(),['allKnown','rowCount']);
 check('two clock scope pages for over 500 rows',queries.filter(q=>q.includes('SELECT id, opportunity_id, kind, amount_cents')).length,2);
 check('all in-scope known/occurred rows count exactly once',clockCount,ledgerScope.rowCount);
 // Malformed known occurrence fails closed, not a published count (a historical imported row in the isolated fixture).
 db.prepare('UPDATE cash_money_entries SET occurred_at=? WHERE idempotency_key=?').run('bad','legacy-occurrence');
 let refused=false,reported=false;
 try{await api.totalsByKind({projectId:'p',currency:'USD',asOf:time,onAdmittedClockCount:()=>reported=true})}catch{refused=true}
 check('invalid known timestamp fails before clock observer',refused&&!reported,true);
 // The unscoped legacy digest and existing ordinary receipt count still remain useful independently.
 check('native append-only project count part still stable during clock test',entered.inputs.split('|')[5],initial.inputs.split('|')[5]);
 const result={classification:'Controlled exact native repository/target/outcome/scheduler source slices, SQLite fixture; no real market receipt/outcome or release.',sourceSha256:{ledger:sha(repo),plan:sha(plan),target:sha(target)},pass:checks.filter(c=>c.pass).length,total:checks.length,checks};
 console.log(JSON.stringify(result,null,2));if(result.pass!==result.total)process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=2});
