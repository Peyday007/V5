'use strict';
// Controlled diagnostic SQLite fixture only; real branch function bodies and
// SQL execute unmodified apart from proposed patch. No market or live records.
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { stripTypeScriptTypes } = require('node:module');
const { createHash } = require('node:crypto');
const hash = s => createHash('sha256').update(s).digest('hex');
function extract(s,name) {
 const m=new RegExp('^(?:export )?(?:async )?function '+name+'\\(','m').exec(s);
 if(!m) throw Error('source function '+name);
 return s.slice(m.index,s.indexOf('\n}\n',m.index)+3).replace(/^export /,'');
}
const paths = process.argv.slice(2);
if (paths.length !== 5) throw Error('usage: node replay.cjs parent-plan parent-ledger current-plan current-ledger target');
const files = Object.fromEntries(['plan.before.ts','cashLedger.before.ts','plan.after.ts','cashLedger.after.ts','target.ts'].map((n,i)=>[n,paths[i]]));
const load=n=>fs.readFileSync(files[n],'utf8');
const targetSource=load('target.ts');
const targetConsts=targetSource.match(/^export const METRIC_RULES =[^\n]+/m)?.[0] ?? targetSource.slice(targetSource.indexOf('export const METRIC_RULES:'),targetSource.indexOf('\n};',targetSource.indexOf('export const METRIC_RULES:'))+3).replace(/^export /,'');
const decl=targetConsts.replace(/^export /,'');
const metrics=stripTypeScriptTypes(decl+'\n'+['achievedFrom','countedKinds'].map(n=>extract(targetSource,n)).join('\n'))+'\nreturn {achievedFrom,countedKinds};';
const {achievedFrom,countedKinds}=new Function(metrics)();
async function main(){
 const results=[];
 for(const phase of ['before','after']){
  const plan=load('plan.'+phase+'.ts'), repo=load('cashLedger.'+phase+'.ts');
  const db=new DatabaseSync(':memory:'); let queryCount=0;
  db.exec('CREATE TABLE cash_money_entries(id TEXT PRIMARY KEY,project_id TEXT, opportunity_id TEXT, currency TEXT, kind TEXT, amount_cents, occurred_at TEXT, created_at TEXT);');
  const getDb=()=>({all:async(sql,params)=>{queryCount++;return db.prepare(sql).all(...params)}});
  const repoNames=['canonicalMoneyOccurrence','knownMoneyOccurrence','addKnownMoneyCents','totalsByKind',...(phase==='after'?['openingTotalsByKind']:[])];
  const repoAPI=new Function('getDb',stripTypeScriptTypes(repoNames.map(n=>extract(repo,n)).join('\n'))+'\nreturn {'+repoNames.join(',')+'};')(getDb);
  const planAPI=new Function('getDb','achievedFrom','openingTotalsByKind',stripTypeScriptTypes(plan.match(/^const EXECUTED_KINDS = .*$/m)[0]+'\n'+['openingLedgerFrom','readOpeningLedger'].map(n=>extract(plan,n)).join('\n'))+'\nreturn {readOpeningLedger};')(getDb,achievedFrom,repoAPI.openingTotalsByKind);
  const targetAPI=new Function('totalsByKind','goalScope','daysLeftOf','achievedFrom','countedKinds','GOAL_METRIC_LABEL','RUN_RATE_DAYS','DAY',stripTypeScriptTypes(extract(targetSource,'readTarget'))+'\nreturn readTarget;')(repoAPI.totalsByKind,g=>({recurring:g.monthly?'MONTHLY':null}),()=>10,achievedFrom,countedKinds,{SETTLED_CASH:'settled',COLLECTED_CASH:'collected',CONTRIBUTION:'contribution'},30,86400000);
  const since='2026-12-30T00:00:00.000Z', now=new Date('2026-12-30T12:00:00.000Z'), before='2026-12-30T10:00:00.000Z', late='2026-12-30T12:01:00.000Z';
  const add=(id,o,k,a,occurred=before,created=before,p='p',c='USD')=>db.prepare('INSERT INTO cash_money_entries VALUES(?,?,?,?,?,?,?,?)').run(id,p,o,c,k,a,occurred,created);
  add('01','known','CUSTOMER_PAYMENT',10000);
  add('02','known','REFUND',3000,before,late); // later knowledge: cannot retroactively reduce current observed
  add('03','late','CUSTOMER_PAYMENT',80000,before,late); // backdated occurrence, late recording
  add('04','future','SETTLEMENT',50000,late,before);
  add('05','offset-admitted','CUSTOMER_PAYMENT',20000,'2026-12-29T23:57:00-01:00',before);
  add('06','offset-prestart','CUSTOMER_PAYMENT',40000,'2026-12-30T00:30:00+01:00',before);
  add('07','scope','CUSTOMER_PAYMENT',90000,before,before,'foreign','USD');
  add('08','scope','CUSTOMER_PAYMENT',90000,before,before,'p','EUR');
  add('09',null,'CUSTOMER_PAYMENT',1000);
  add('10','agreed','PIPELINE_AGREED',5000);
  add('11','known','COST',1500);
  add('12','known','SETTLEMENT',9000);
  const target=(metric,monthly=false,at=now)=>targetAPI({id:'g',monthly,target:{projectId:'p',currency:'USD',metric,setAt:since,amountCents:1000000,capitalCeilingCents:1000}},at);
  const ledger=(reading,at=now)=>planAPI.readOpeningLedger(reading,at);
  const checks=[];
  const check=(name,actual,expected)=>checks.push({name,actual,expected,pass:JSON.stringify(actual)===JSON.stringify(expected)});
  const read=await target('COLLECTED_CASH'), l=await ledger(read);
  const one=(m,k)=>m.get(k)??null;
  check('native target scoped admitted cents',read.achievedCents,31000);
  check('unseen late refund does not reduce observed',one(l,'known'),{observed:100,executed:true});
  check('unseen late payment cannot mark observed or executed',one(l,'late'),null);
  check('future occurrence cannot mark observed or executed',one(l,'future'),null);
  check('legacy positive offset normalization includes within scope',one(l,'offset-admitted'),{observed:200,executed:true});
  check('legacy offset normalization excludes before target',one(l,'offset-prestart'),null);
  check('foreign project/currency ignored; project-only not opening',one(l,'scope'),null);
  check('non-cash pipeline agreed remains executed, zero collections',one(l,'agreed'),{observed:0,executed:true});
  check('settled cash admitted only',one(await ledger(await target('SETTLED_CASH')),'known'),{observed:90,executed:true});
  check('contribution excludes known costs, not late refunds',one(await ledger(await target('CONTRIBUTION')),'known'),{observed:85,executed:true});
  const monthly=await target('COLLECTED_CASH',true);
  check('native monthly target withholds positive unclassified',monthly.achievedCents,0);
  check('monthly unclassified money withheld while actual sale evidence remains',one(await ledger(monthly),'known'),{observed:0,executed:true});
  const later=new Date('2026-12-30T12:02:00.000Z'), l2=await ledger(await target('COLLECTED_CASH',false,later),later);
  check('late payment admitted on later read',one(l2,'late'),{observed:800,executed:true});
  check('late refund admitted on later read',one(l2,'known'),{observed:70,executed:true});
  check('future occurrence admitted on later read',one(l2,'future'),{observed:0,executed:true});
  // Material malformed known amount/time are refused even if SQL would include them.
  add('13','bad','CUSTOMER_PAYMENT',10,'not-a-time',before);
  let hold=false; try{await ledger(read)}catch{hold=true}
  check('known unresolved timestamp fails closed',hold,true);
  db.exec("DELETE FROM cash_money_entries WHERE id='13'");
  add('13','bad','CUSTOMER_PAYMENT','bad',before,before);
  hold=false; try{await ledger(read)}catch{hold=true}
  check('known unresolved amount fails closed',hold,true);
  db.exec("DELETE FROM cash_money_entries WHERE id='13'");
  // No per-opening queries. 501 rows exercise native keyset continuation.
  for(let i=0;i<501;i++)add('page'+String(i).padStart(4,'0'),'paginated','COST',1);
  const beforeCount=queryCount; const paged=await ledger(read); const scans=queryCount-beforeCount;
  check('zero-positive cost-only opening is retained',one(paged,'paginated'),{observed:0,executed:false});
  check('at most two scope queries despite many opening rows',scans<=2,true);
  results.push({phase,sourceSha256:{plan:hash(plan),ledger:hash(repo),target:hash(targetSource)},passed:checks.filter(c=>c.pass).length,total:checks.length,checks,diagnostic:'controlled fixture; not a live market outcome'});
 }
 console.log(JSON.stringify(results,null,2));
 if(results[1].passed!==results[1].total||results[0].passed===results[0].total)process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1});
