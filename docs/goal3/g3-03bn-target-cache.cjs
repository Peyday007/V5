'use strict';
// Controlled ledger/plan fixtures, no live or private data; exact native producer,
// plan composer, plan-set builder and persistence projection. Only unrelated
// timeline construction/empty objective tradeoffs supply neutral stubs.
const fs=require('fs');
const {DatabaseSync}=require('node:sqlite');
const {stripTypeScriptTypes}=require('node:module');
const {createHash}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const path=require('path');
const files=process.argv.slice(2,10);
if(files.length!==8) throw Error('usage: node replay.cjs plan.ts planSet.ts target.ts cashLedger.ts model.ts actions.ts parent-plan.ts actual-prior-target-plan.ts');
const [plan,ps,targetSource,repo,modelSource,actionsSource,parentPlan,priorTargetPlan]=files.map(p=>fs.readFileSync(p,'utf8'));
const sourceBlobs=Object.fromEntries(files.map((p,i)=>{const b=fs.readFileSync(p);return [['plan','planSet','target','cashLedger','model','operator','parentPlan','priorTargetPlan'][i],createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex')]}));
function extract(s,n) {
 const m=new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m').exec(s);
 if(!m) throw Error('missing native function '+n);
 return s.slice(m.index,s.indexOf('\n}\n',m.index)+3).replace(/^export /,'');
}
function moduleOf(s,names,dependencies,preamble=''){
 return new Function(...Object.keys(dependencies),stripTypeScriptTypes(preamble+'\n'+names.map(n=>extract(s,n)).join('\n'))+'\nreturn { '+names.join(', ')+' };')(...Object.values(dependencies));
}
async function main(){
 const set=await import(pathToFileURL(path.resolve(files[1])));
 const mdecl=targetSource.slice(targetSource.indexOf('export const METRIC_RULES:'),targetSource.indexOf('\n};',targetSource.indexOf('export const METRIC_RULES:'))+3).replace(/^export /,'');
 const {achievedFrom,countedKinds}=moduleOf(targetSource,['achievedFrom','countedKinds'],{},mdecl);
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE cash_money_entries(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,currency TEXT,kind TEXT,amount_cents,occurred_at TEXT,created_at TEXT)');
 db.exec('CREATE TABLE goal_plan_readings(id TEXT PRIMARY KEY,workstream_id TEXT,digest TEXT,scenario_model_id TEXT,scenario_run_id TEXT,verdict TEXT,chosen_strategy TEXT,strategies TEXT,next_test TEXT,forecast TEXT,created_at TEXT)');
 const getDb=()=>({all:async(sql,params)=>db.prepare(sql).all(...params),get:async(sql,params)=>db.prepare(sql).get(...params),run:async(sql,params)=>db.prepare(sql).run(...params)});
 const ledgerApi=moduleOf(repo,['canonicalMoneyOccurrence','knownMoneyOccurrence','addKnownMoneyCents','totalsByKind','openingTotalsByKind'],{getDb});
 const {readTarget}=moduleOf(targetSource,['readTarget'],{totalsByKind:ledgerApi.totalsByKind,goalScope:g=>({recurring:g.monthly?'MONTHLY':null}),daysLeftOf:()=>10,achievedFrom,countedKinds,GOAL_METRIC_LABEL:{COLLECTED_CASH:'cash',SETTLED_CASH:'settled',CONTRIBUTION:'contribution'},RUN_RATE_DAYS:30,DAY:86400000});
 const native=moduleOf(plan,['openingLedgerFrom','readOpeningLedger','composeGoalReadings','planCalibration','heldDistribution','simulatedCombination','outcomeSupport','legsOf','readingsSummary'],{getDb,achievedFrom,openingTotalsByKind:ledgerApi.openingTotalsByKind,
  allocatorExcluded:p=>{if(p)throw Error('unexpected portfolio');return new Set()},readTimelines:()=>({shortestCovered:null,horizons:[]}), tradeOffs:(_o,cs)=>{if(cs.length)throw Error('unexpected modelled combination');return []},
  buildPlanSet:set.buildPlanSet,candidateFromPathway:set.candidateFromPathway,candidateFromStrategy:set.candidateFromStrategy,candidateFromArrangement:set.candidateFromArrangement,rebuildAfter:set.rebuildAfter,calibrationFor:set.calibrationFor,
 },plan.match(/^const EXECUTED_KINDS = .*$/m)[0]);
 const ns='2026-12-30T00:00:00.000Z',t0='2026-12-30T10:00:00.000Z',t1='2026-12-30T12:01:00.000Z',now=new Date('2026-12-30T12:00:00Z'),later=new Date('2026-12-30T12:02:00Z');
 const p=(value)=>({value,status:'PROVEN',low:null,high:null,basis:'controlled'});
 const route=(id,buyer=id)=>({opportunityId:id,title:'Controlled '+id,producedBy:null,origin:'BUYER',acquisition:{method:'channel '+id,basis:'controlled'},fulfiller:p('fulfiller '+id),channel:p('channel '+id),buyer:p('buyer '+buyer),frequency:p('once'),correlationGroup:'risk '+id,acquisitionCost:p(1),fulfilmentCost:p(1),capital:p(2),daysToCash:p(3),rights:p('allowed'),counts:{unknown:0,estimated:0,proven:7},permissionsMissing:[],contribution:{p10:500,p50:1000,p90:2000},executable:true,motivation:p('need'),moves:[],notExecutable:[]});
 const add=(id,o,k,a,occ=t0,created=t0,project='p',currency='USD')=>db.prepare('INSERT INTO cash_money_entries VALUES(?,?,?,?,?,?,?,?)').run(id,project,o,currency,k,a,occ,created);
 const rows=[];
 const {canonicalJson,sha256}=moduleOf(modelSource,['canonicalJson','sha256'],{createHash});
 // Exact native database persistence and digest; unrelated downstream side effects are neutral.
 let idCounter=0;
 const goalMap=new Map(); let lookupFail=false, targetFail=false, targetQueries=0;
 const deps={getDb,canonicalJson,sha256,assessedAt:new Map(),getWorkstream:async(id)=>{if(lookupFail)throw Error("controlled lookup failure");return goalMap.get(id)??null},readTarget:async(g)=>{targetQueries++;if(targetFail)throw Error("controlled target failure");return readTarget(g,later)},
  currentMeasuredAcceptance:async()=>true,storedDefectKeys:()=>null,readingDefectKeys:()=>[],defectIteration:()=>({controlled:true}),
  newId:()=>String(++idCounter).padStart(5,'0'),recordWorkstreamEvent:async()=>{},
  recordReadingEvaluations:async()=>{},ARRANGEMENT_ID_PREFIX:'arr_',listLinks:async()=>[],
  linkWorkstream:async()=>{throw Error('unexpected pursuit')},isArrangementId:()=>false};
 const names=[...(plan.includes('function targetMetEvidence(')?['targetMetEvidence']:[]),'readingsSummary','planProgress','reconstructionSummary','reconstructionDigest','readingDigest','persistableVerdict','storableAcceptance','forecastCarriesAllocation','forecastCarriesAcceptance','latestRecordedReading','latestReading','openingsToPursue','persistReading'];
 const live=moduleOf(plan,[...names,...(plan.includes('function currentTargetMetEvidence(')?['currentTargetMetEvidence']:[])],deps);
 const heldMap=new Map(), lastInputs=new Map();
 const held=moduleOf(plan,[...(plan.includes('function currentTargetMetEvidence(')?['currentTargetMetEvidence']:[]),'targetMetEvidence','heldReading','currentHeldReading'],{...deps,lastReadings:heldMap,lastInputs});
 const parent=moduleOf(parentPlan,names.filter(n=>n!=='targetMetEvidence'),deps);
 const legacyTarget=moduleOf(priorTargetPlan,names.filter(n=>n!=='targetMetEvidence'),deps);
 // Replace only dynamic import binding of native MCP-facing summary with exact
 // local latestReading adapter. Access against external data not exercised.
 const summary=extract(actionsSource,'readGoalPlanSummary').replace("const { latestReading } = await import('../goals/plan.ts');",'').replace("const { latestObjectiveReading } = await import('../../repos/objectiveReadings.ts');",'const latestObjectiveReading=async()=>null;');
 const operator=new Function('latestReading',stripTypeScriptTypes(summary)+'\nreturn readGoalPlanSummary;')(live.latestReading);
 const goal={id:'g',monthly:false,target:{projectId:'p',currency:'USD',metric:'CONTRIBUTION',setAt:ns,amountCents:100000,capitalCeilingCents:10000}};
 async function read(at,pathways=[route('A'),route('B')],mode=goal) {
  const target=await readTarget(mode,at);
  const ledger=await native.readOpeningLedger(target,at);
  const out=native.composeGoalReadings({objective:{requiredConfidence:{value:null},targets:{upside:{source:'INFERRED'},downsideProtection:{source:'INFERRED'}}},target,portfolio:null,pathways:{pathways},arrangements:[],reconstruction:null,acceptance:{status:'CANDIDATE_ONLY',accepted:null,candidate:null,probability:null},ledger});
  return {...out,target,verdict:'NEEDS_EVIDENCE',chosen:null,strategies:[],nextTest:null,refusal:null,sales:[],considered:[],ladder:{},researchDiagnosis:[],bestReach:null,portfolio:null,pathways:null,acceptance:{status:'CANDIDATE_ONLY',accepted:null,candidate:null,probability:null},adoption:null,reconstruction:null,continuation:null,committee:null,integrity:[],scenarioModelId:null,scenarioRunId:null,summary:'Controlled stable strategy',degraded:[],steps:[]};
 }
 const count=()=>db.prepare('SELECT COUNT(*) AS n FROM goal_plan_readings').get().n;
 async function assess(name,reading,expectWrite,expectObserved=true) {
  const n=count();
  await live.persistReading(goal,reading,null);
  const latest=await operator(goal.id);
  const f=latest.forecast;
  const actualWrite=count()===n+1;
  const actualRec=f?.planSet?.observedReconciliation??null;
  const expectedRec=reading.planSet?.observedReconciliation??null;
  const matches=JSON.stringify(actualRec)===JSON.stringify(expectedRec);
  const remainingMatches=f?.remainingCents===reading.target.remainingCents;
  const pass=actualWrite===expectWrite && (!expectObserved || (matches&&remainingMatches));
  rows.push({name,expectWrite,actualWrite,expectedRec,actualRec,expectedRemaining:reading.target.remainingCents,actualRemaining:f?.remainingCents??null,pass});
 }
 // Preserve prior signed reconciliation replay's controlled original receipts
 // and make ordinary persistence + operator summary execute.
 add('a','A','CUSTOMER_PAYMENT',10000);
 add('b','B','COST',5000,t0,t1);
 const before=await read(now);
 const legacy={...before,planSet:{...before.planSet}};
 delete legacy.planSet.observedReconciliation;
 await parent.persistReading(goal,legacy,null);
 const legacyStored=db.prepare('SELECT * FROM goal_plan_readings WHERE id=?').get('00001');
 const old=(await operator(goal.id)).forecast;
 if(old.planSet.observedReconciliation!==undefined)throw Error('legacy row fixture not legacy');
 await assess('same economics legacy forecast acquires signed reconciliation',before,true);
 await assess('identical current snapshot suppresses duplicate publication',before,false);
 const adverse=await read(later);
 if(adverse.target.achievedCents!==5000)throw Error('actual test scope changed');
 await assess('late-known cost changes signed target from +100 to +50 with stable verdict/model',adverse,true);
 await assess('replay of same adverse receipt is stable',adverse,false);
 add('c','B','COST',8000);
 const negative=await read(later);
 if(negative.target.achievedCents!==-3000)throw Error('actual test scope changed');
 await assess('further cost reverses target to -30 with signed adverse opening',negative,true);
 add('d','A','COST',2500); add('e','B','CUSTOMER_PAYMENT',2500);
 const redistributed=await read(later);
 // G2 signed composition intentionally leaves both aggregate comparisons unchanged.
 // Preserve the original receipts but verify the now-correct opening attribution.
 if(redistributed.target.achievedCents!==negative.target.achievedCents || redistributed.planSet.observedReconciliation.planObserved!==negative.planSet.observedReconciliation.planObserved)throw Error('same-project-net fixture invalid after G2 signed composition');
 const planMoney=r=>r.planSet.plans.map(p=>[p.id,p.observedCollections]).sort();
 rows.push({name:'same-net redistribution changes native per-plan money',before:planMoney(negative),after:planMoney(redistributed),pass:JSON.stringify(planMoney(negative))!==JSON.stringify(planMoney(redistributed))});
 await assess('offsetting receipts change opening attribution without changing either signed aggregate',redistributed,true);
 const redistributedForecast=(await operator(goal.id)).forecast.planSet;
 const expectedOpenings=[{opportunityId:'A',observedCents:7500,executed:true,collected:true},{opportunityId:'B',observedCents:-10500,executed:true,collected:true}];
 rows.push({name:'stable IDs bind exact signed cents and historical execution/collection in new forecast',expected:expectedOpenings,actual:redistributedForecast.openingObservations??null,pass:JSON.stringify(redistributedForecast.openingObservations)===JSON.stringify(expectedOpenings)});
 rows.push({name:'new compact per-plan cash is published rather than hidden in current in-memory reading',expected:planMoney(redistributed),actual:redistributedForecast.plans.map(p=>[p.id,p.observedCollections]).sort(),pass:JSON.stringify(redistributedForecast.plans.map(p=>[p.id,p.observedCollections]).sort())===JSON.stringify(planMoney(redistributed))});
 await assess('same net and plan-view repeat suppresses duplicate',redistributed,false);
 const reversedOrder=await read(later,[route('B'),route('A')]);
 await assess('pathway ordering alone cannot churn stable opening observations',reversedOrder,false);
 add('foreign','A','CUSTOMER_PAYMENT',50000,t0,t0,'foreign','USD');
 add('currency','A','CUSTOMER_PAYMENT',50000,t0,t0,'p','EUR');
 await assess('foreign project and currency receipts do not alter digest or forecast',await read(later),false);
 await assess('modelled median-only churn remains suppressed',{...redistributed,planSet:{...redistributed.planSet,collections:{...redistributed.planSet.collections,modelledP50:12345}}},false);
 const without={...redistributed,planSet:null};
 await assess('plan-set absent on a held reading must not carry earlier comparison',without,true);
 add('f','A','COST',100);
 await assess('target-only reading still publishes exact new remaining when no plan set exists',{...(await read(later)),planSet:null},true);
 const final={...(await read(later)),planSet:null,verdict:'NOT_VIABLE'};
 await assess('ordinary verdict change still persists',final,true);
 await assess('identical target-only conclusion does not churn',final,false);
 // Independent prior schema-upgrade controls: simulate missing metadata on
 // the newest fixture row (not the retained historical legacy row).
 function removeNewest(field) {
  const row=db.prepare('SELECT * FROM goal_plan_readings ORDER BY created_at DESC,id DESC LIMIT 1').get();
  const f=JSON.parse(row.forecast);
  delete f[field];
  db.prepare('UPDATE goal_plan_readings SET forecast=? WHERE id=?').run(JSON.stringify(f),row.id);
 }
 removeNewest('acceptance');
 await assess('existing acceptance upgrade forces append even on same digest',final,true);
 if((await operator(goal.id)).forecast?.acceptance?.status!=='CANDIDATE_ONLY')throw Error('acceptance upgrade lost');
 const allocated={...final,portfolio:{allocation:{controlled:'existing allocation marker'}}};
 removeNewest('allocation');
 await assess('existing allocation upgrade forces append even on same digest',allocated,true);
 if((await operator(goal.id)).forecast?.allocation?.controlled!=='existing allocation marker')throw Error('allocation upgrade lost');
 await assess('same acknowledged allocation and observed receipt do not duplicate',allocated,false);
 add('cent','A','COST',1);
 await assess('one-cent adverse change remains exact on target-only held reading',{...(await read(later)),planSet:null,verdict:'NOT_VIABLE',portfolio:{allocation:{controlled:'existing allocation marker'}}},true);
 const immutable=JSON.stringify(db.prepare('SELECT * FROM goal_plan_readings WHERE id=?').get('00001'))===JSON.stringify(legacyStored);
 rows.push({name:'original history row preserved byte-for-byte',pass:immutable});

 const judge=moduleOf(plan,['judgeAcceptance','legsOf','withLegSupport','withoutUntransactableReach','constructionOf'],{allocatorExcluded:p=>{if(p)throw Error('unexpected portfolio');return new Set()}}).judgeAcceptance;
 const goal2={...goal,id:'g2',target:{...goal.target,projectId:'p2',amountCents:10000}};
 goalMap.set(goal2.id,goal2);
 async function attained() {
   const r=await read(later,[],goal2);
   const acceptance=judge({achieved:r.target.achieved,chosen:null,portfolio:null,measuredChance:null,considered:[],required:null});
   if(acceptance.probability?.basis!=='TARGET_MET')throw Error('native target fixture not met');
   return {...r,verdict:'RECOMMENDABLE',acceptance};
 }
 const rowCount=()=>db.prepare('SELECT COUNT(*) AS n FROM goal_plan_readings WHERE workstream_id=?').get(goal2.id).n;
 const rows2=()=>db.prepare('SELECT * FROM goal_plan_readings WHERE workstream_id=? ORDER BY created_at,id').all(goal2.id);
 async function visible(name,expected){const r=await operator(goal2.id);const b=r.forecast?.acceptance?.probability?.basis==='TARGET_MET' && r.verdict==='RECOMMENDABLE';rows.push({name,expectedVisible:expected,actualVisible:b,pass:b===expected});}
 add('p2payment',null,'CUSTOMER_PAYMENT',12000,t0,t0,'p2');
 const earned=await attained();
 // Historical target-met row from before evidence binding is not sufficient current proof.
 await legacyTarget.persistReading(goal2,earned,null);
 const historical=JSON.stringify(rows2()[0]);
 await visible('old target-met row lacks bound target identity',false);
 await live.persistReading(goal2,earned,null);
 const prior=rows2()[rows2().length-1];
 await visible('native fresh target-met row on unchanged exact target',true);
 const stableCount=rowCount();await live.persistReading(goal2,earned,null);
 rows.push({name:'identical bound target-met reading does not churn',pass:rowCount()===stableCount});
 add('foreign2',null,'COST',50000,t0,t0,'foreign2'); add('currency2',null,'COST',50000,t0,t0,'p2','EUR');
 await visible('foreign project and currency cannot invalidate target met',true);
 lookupFail=true;await visible('goal lookup failure withholds current target-met',false);lookupFail=false;
 targetFail=true;await visible('ledger failure withholds current target-met',false);targetFail=false;
 goalMap.set(goal2.id,{...goal2,target:{...goal2.target,metric:'COLLECTED_CASH'}});
 await visible('changed metric with same numeric collected amount is not same proof',false);
 goalMap.set(goal2.id,{...goal2,target:{...goal2.target,amountCents:11000}});await visible('changed yet satisfied target amount is not same proof',false);
 goalMap.set(goal2.id,{...goal2,target:{...goal2.target,setAt:'2026-12-30T01:00:00.000Z'}});await visible('changed ledger window with same amount is not same proof',false);
 add('altProjectPayment',null,'CUSTOMER_PAYMENT',12000,t0,t0,'altproject');
 add('altCurrencyPayment',null,'CUSTOMER_PAYMENT',62000,t0,t0,'p2','EUR');
 goalMap.set(goal2.id,{...goal2,target:{...goal2.target,projectId:'altproject'}});await visible('changed project with same signed balance cannot reuse proof',false);
 goalMap.set(goal2.id,{...goal2,target:{...goal2.target,currency:'EUR'}});await visible('changed currency cannot reuse proof',false);
 goalMap.set(goal2.id,{...goal2,monthly:true});await visible('monthly attribution change cannot reuse one-time receipt proof',false);
 goalMap.set(goal2.id,{...goal2,target:null});await visible('deleted financial target cannot reuse proof',false);
 goalMap.delete(goal2.id);await visible('missing goal cannot reuse proof',false);
 goalMap.set(goal2.id,goal2);
 add('p2cost',null,'COST',1000,t0,t0,'p2');await visible('actual signed above-target balance change invalidates stale report',false);
 await live.persistReading(goal2,await attained(),null);await visible('recomposed target still met by current signed balance is visible',true);
 add('p2refund',null,'REFUND',3000,t0,t0,'p2');await visible('actual refund reverses target below threshold and hides stale approval',false);
 const reversed=await read(later,[],goal2);
 rows.push({name:'actual replay signed target now 8000 cents and not achieved',pass:reversed.target.achievedCents===8000&&reversed.target.remainingCents===2000&&!reversed.target.achieved});
 await live.persistReading(goal2,reversed,null);
 const queries=targetQueries;const candidate=await operator(goal2.id);
 rows.push({name:'revised candidate verdict visible with no ordinary target lookup',pass:candidate.verdict==='NEEDS_EVIDENCE'&&targetQueries===queries});
 rows.push({name:'historical TARGET_MET row remains byte-for-byte unchanged',pass:historical===JSON.stringify(rows2()[0])});

 // Actual native held cache readers, with real SQLite signed ledger changes.
 const goal3={...goal2,id:'g3',target:{...goal2.target,projectId:'p3'}};
 goalMap.set(goal3.id,goal3);
 add('p3earned',null,'CUSTOMER_PAYMENT',12000,t0,t0,'p3');
 const cashReading=await read(later,[],goal3);
 const completed={...cashReading,acceptance:{...cashReading.acceptance,status:'ACCEPTED',probability:{basis:'TARGET_MET',value:1,lowerBound:1,sample:1}}};
 const cache=()=>{heldMap.set(goal3.id,completed);lastInputs.set(goal3.id,'cached input basis')};
 const heldCase=async(name,expected,evicts=false)=>{
   cache();const actual=await held.currentHeldReading(goal3.id,later);
   rows.push({name,expected,actual:!!actual,heldAfter:heldMap.has(goal3.id),inputAfter:lastInputs.has(goal3.id),pass:!!actual===expected && (evicts?(!heldMap.has(goal3.id)&&!lastInputs.has(goal3.id)):heldMap.has(goal3.id)&&lastInputs.has(goal3.id))});
 };
 cache();rows.push({name:'synchronous target-met cache has no current ledger verification',pass:held.heldReading(goal3.id)===null});
 await heldCase('unchanged target-met cache exposes current verified signed ledger',true);
 add('p3other',null,'REFUND',100000,t0,t0,'outside'); await heldCase('unrelated project refund does not hold target-met cache',true);
 lookupFail=true;await heldCase('lookup failure evicts cached target met rather than certifying it',false,true);lookupFail=false;
 targetFail=true;await heldCase('ledger failure evicts cached target met rather than certifying it',false,true);targetFail=false;
 goalMap.set(goal3.id,{...goal3,target:{...goal3.target,amountCents:11000}});await heldCase('same balance and still achieved but changed target cannot use cached conclusion',false,true);
 goalMap.set(goal3.id,{...goal3,target:{...goal3.target,setAt:'2026-12-30T01:00:00.000Z'}});await heldCase('changed target window with identical amounts evicts stale target',false,true);
 goalMap.set(goal3.id,{...goal3,target:{...goal3.target,metric:'COLLECTED_CASH'}});await heldCase('changed metric with identical amounts evicts stale target',false,true);
 goalMap.set(goal3.id,{...goal3,monthly:true});await heldCase('changed recurring attribution cannot use one-time paid target cache',false,true);
 goalMap.set(goal3.id,goal3);
 add('p3cost',null,'COST',1000,t0,t0,'p3');await heldCase('still above target but signed amount changed: evict cached report',false,true);
 add('p3refund',null,'REFUND',2000,t0,t0,'p3');await heldCase('actual scoped refund flips target attainment: evict stale cache and input basis',false,true);
 const changed=await read(later,[],goal3);
 rows.push({name:'native ledger correction reports 9000/10000, not target met',pass:changed.target.achievedCents===9000&&!changed.target.achieved});
 heldMap.set(goal3.id,changed);lastInputs.set(goal3.id,'new candidate basis');
 const nBefore=targetQueries;
 rows.push({name:'ordinary candidate cache remains available without extra target query',pass:held.heldReading(goal3.id)===changed&&(await held.currentHeldReading(goal3.id,later))===changed&&targetQueries===nBefore});
 const measured={...changed,acceptance:{...changed.acceptance,status:'ACCEPTED',probability:{basis:'MEASURED_RECORD'}}};
 heldMap.set(goal3.id,measured);
 rows.push({name:'existing synchronous measured proof remains withheld',pass:held.heldReading(goal3.id)===null});
 const zeroGoal={...goal,id:'zero-g',target:{...goal.target,projectId:'zero-p'}};
 const denied={...route('X'),permissionsMissing:['budget invalid'],executable:false};
 const zeroBefore=await read(later,[denied],zeroGoal);
 await live.persistReading(zeroGoal,zeroBefore,null);
 const zCount=()=>db.prepare('SELECT COUNT(*) AS n FROM goal_plan_readings WHERE workstream_id=?').get(zeroGoal.id).n;
 const zBase=zCount();
 add('zpay','X','CUSTOMER_PAYMENT',5000,t0,t0,'zero-p');
 add('zrefund','X','REFUND',5000,t0,t0,'zero-p');
 const zeroAfter=await read(later,[denied],zeroGoal);
 await live.persistReading(zeroGoal,zeroAfter,null);
 const zForecast=(await operator(zeroGoal.id)).forecast.planSet;
 rows.push({name:'zero-net payment and refund write history without claiming current authority',before:zeroBefore.target.achievedCents,after:zeroAfter.target.achievedCents,forecast:zForecast,pass:zeroBefore.target.achievedCents===0&&zeroAfter.target.achievedCents===0&&zCount()===zBase+1&&JSON.stringify(zForecast.openingObservations)===JSON.stringify([{opportunityId:'X',observedCents:0,executed:true,collected:true}])&&zForecast.plans[0].attempts?.authorized===false&&zForecast.plans[0].attempts?.executed===true});
 const zStable=zCount(); await live.persistReading(zeroGoal,zeroAfter,null);
 rows.push({name:'same zero-net historical receipt replay cannot append duplicate',pass:zCount()===zStable});
 // A lost scoped ledger result must be distinguishable from a successful empty read.
 const withheld=await native.composeGoalReadings({objective:{requiredConfidence:{value:null},targets:{upside:{source:'INFERRED'},downsideProtection:{source:'INFERRED'}}},target:zeroAfter.target,portfolio:null,pathways:{pathways:[denied]},arrangements:[],reconstruction:null,acceptance:zeroAfter.acceptance,ledger:null});
 const heldZero={...zeroAfter,...withheld};
 await live.persistReading(zeroGoal,heldZero,null);
 const withheldForecast=(await operator(zeroGoal.id)).forecast.planSet;
 rows.push({name:'unavailable opening ledger is unknown, not measured zero nor authorized',actual:withheldForecast.openingObservations??null,hasField:Object.hasOwn(withheldForecast,'openingObservations'),pass:withheldForecast.openingObservations===null&&withheldForecast.plans[0].attempts?.authorized===false&&zCount()===zStable+1});
 console.log(JSON.stringify({sourceBlobs,classification:'controlled exact source-slice native ledger/plan composer/reading persistence and operator forecast consumer (SQLite), no actual market or external effect',passed:rows.filter(x=>x.pass).length,total:rows.length,rows},null,2));
 if(rows.some(x=>!x.pass))process.exitCode=2;
}
main().catch(e=>{console.error(e);process.exitCode=1});
