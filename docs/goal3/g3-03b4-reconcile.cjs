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
const files=process.argv.slice(2,6); const green=process.argv[6]==='green';
if(files.length!==4) throw Error('usage: node replay.cjs plan.ts planSet.ts target.ts cashLedger.ts');
const [plan,ps,targetSource,repo]=files.map(p=>fs.readFileSync(p,'utf8'));
const sourceBlobs=Object.fromEntries(files.map((p,i)=>{const b=fs.readFileSync(p);return [path.basename(p),createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex')]}));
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
 const getDb=()=>({all:async(sql,params)=>db.prepare(sql).all(...params)});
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
 let rows=[];
 const run=async(name,metric,monthly,at,pathways,expected,expectReportEqual)=>{
  const goal={id:'g',monthly,target:{projectId:'p',currency:'USD',metric,setAt:ns,amountCents:100000,capitalCeilingCents:10000}};
  const target=await readTarget(goal,at);
  const ledger=await native.readOpeningLedger(target,at);
  const out=native.composeGoalReadings({objective:{requiredConfidence:{value:null},targets:{upside:{source:'INFERRED'},downsideProtection:{source:'INFERRED'}}},target,portfolio:null,pathways:{pathways},arrangements:[],reconstruction:null,acceptance:{status:'PROVISIONAL',accepted:null,candidate:null,probability:null},ledger});
  const persisted=native.readingsSummary({timelines:out.timelines,objective:out.objective,planSet:out.planSet,continuation:null}).planSet;
  const report=Number((persisted.collections.observed+(persisted.observedReconciliation?.adjustment??persisted.unattributedObserved)).toFixed(2));
  const held=target.achievedCents/100;
  if(held!==expected)throw Error('fixture ledger expectation differs '+name+' '+held);
  rows.push({name,metric,monthly,held,remaining:target.remainingCents/100,planObserved:persisted.collections.observed,unattributed:persisted.unattributedObserved,reportedTotal:report,observedByOpening:Object.fromEntries(ledger),planAttempts:persisted.attempts,plans:out.planSet.plans.map(x=>({id:x.id,score:x.score,observed:x.observedCollections,repeatability:x.repeatability})),rendered:set.renderPlanSet(out.planSet)[1],observedReconciliation:persisted.observedReconciliation??null,pass:report===held && (!green || (persisted.observedReconciliation?.projectObserved===held && persisted.observedReconciliation?.planObserved===persisted.collections.observed && set.renderPlanSet(out.planSet)[1].includes('not unassigned receipts'))),expectReportEqual});
 };
 const reset=()=>db.exec('DELETE FROM cash_money_entries');
 add('a','A','CUSTOMER_PAYMENT',10000);
 add('b','B','COST',5000,t0,t1); // same adverse receipt becomes known only at later clock
 await run('positive before late COST known','CONTRIBUTION',false,now,[route('A'),route('B')],100,true);
 await run('adverse COST becomes known: held net 50 but published positive opening remains 100','CONTRIBUTION',false,later,[route('A'),route('B')],50,false);
 add('c','B','COST',8000);
 await run('project net negative, plan report unchanged','CONTRIBUTION',false,later,[route('A'),route('B')],-30,false);
 add('d',null,'CUSTOMER_PAYMENT',17000);
 await run('positive unassigned ledger offsets loss, total at aggregate target','CONTRIBUTION',false,later,[route('A'),route('B')],140,true);
 reset();add('a','A','CUSTOMER_PAYMENT',10000);add('b','B','REFUND',5000);
 await run('cross-opening refund collected cash','COLLECTED_CASH',false,now,[route('A'),route('B')],50,false);
 reset();add('a','A','SETTLEMENT',10000);add('b','B','REFUND',5000);
 await run('cross-opening refund settled cash','SETTLED_CASH',false,now,[route('A'),route('B')],50,false);
 reset();add('a','A','CUSTOMER_PAYMENT',10000);add('b','B','COST',5000);
 await run('monthly inflow withheld, known cost retained by target','CONTRIBUTION',true,now,[route('A'),route('B')],-50,false);
 reset();add('a','A','CUSTOMER_PAYMENT',9000);add('b','B','CUSTOMER_PAYMENT',1100);
 await run('two positive distinct openings','CONTRIBUTION',false,now,[route('A'),route('B')],101,true);
 reset();add('a','A','CUSTOMER_PAYMENT',10000);add('b','A','COST',5000);
 await run('same-opening netting works','CONTRIBUTION',false,now,[route('A')],50,true);
 console.log(JSON.stringify({head:'a32690b5ed758a05096ceed292286ae2818d4758',sourceBlobs,classification:'controlled source-slice native ledger/plan composer (SQLite), no actual market or external effect',passed:rows.filter(x=>x.pass).length,total:rows.length,rows},null,2));
 if(rows.some(x=>x.pass!==(green||x.expectReportEqual)))process.exitCode=2;
}
main().catch(e=>{console.error(e);process.exitCode=1});
