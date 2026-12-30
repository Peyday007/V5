/** CONTROLLED delayed-admission regression. Actual source recordOutcomes,
 * cashOutcomeLessons, insertOutcome/outcomesFor, ledger admission/list SQL,
 * actual 109 ledger-table DDL. Controlled SQLite outcome schema, deal-position
 * adapter, contacts, clock, IDs. No provider or real cash/outcome evidence. */
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const root=resolve(process.argv[2]||'baseline');
const mode=process.argv[3]||'green';
const files={
  learning:'server/services/cash/journey/learning.ts',
  journey:'server/repos/cashJourney.ts',
  ledger:'server/repos/cashLedger.ts',
  migration:'server/db/migrations/109_cash_post_sale.sql',
};
const s=Object.fromEntries(Object.entries(files).map(([k,v])=>[k,readFileSync(resolve(root,v),'utf8')]));
const sha=x=>createHash('sha1').update('blob '+Buffer.byteLength(x)+'\0'+x).digest('hex');
const slice=(x,a,b)=>{const i=x.indexOf(a),j=x.indexOf(b,i);assert(i>=0&&j>i,a);return x.slice(i,j)};
const source=[
  slice(s.learning,'export const LESSON_MIN_SAMPLE','/**\n * How far to mark'),
  slice(s.journey,'function mapOutcome(','/** Opportunities in a project'),
  s.ledger.slice(s.ledger.indexOf('export function ledgerNow')),
].join('\n').replace(/^export /gm,'');
const db=new DatabaseSync(':memory:');
const schema=s.migration.match(/CREATE TABLE cash_money_entries_rebuilt \([\s\S]*?\n\);/)[0].replace('cash_money_entries_rebuilt','cash_money_entries');
db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('p');");
db.exec(schema);
db.exec("CREATE TABLE cash_outcomes(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,kind TEXT,mechanism TEXT,channel TEXT,value_cents INTEGER,value_ms INTEGER,value_text TEXT,currency TEXT,basis TEXT,request_key TEXT,created_at TEXT,UNIQUE(project_id,request_key))");
const insert=db.prepare("INSERT INTO cash_money_entries(id,project_id,opportunity_id,kind,amount_cents,currency,occurred_at,created_at,recorded_by,idempotency_key) VALUES(?,'p','o',?,?,'USD',?,?,'CONTROLLED',?)");
const clock=hour=>'2026-12-29T'+hour+':00:00.000Z';
let now=clock('10');
// Both future refunds already exist, but admission is controlled by occurrence.
insert.run('m01','CUSTOMER_PAYMENT',100,clock('08'),clock('08'),'m01');
insert.run('m02','SETTLEMENT',100,clock('08'),clock('08'),'m02');
insert.run('m03','REFUND',20,clock('11'),clock('09'),'m03');
insert.run('m04','REFUND',30,clock('12'),'2026-12-29T09:01:00.000Z','m04');
let seq=0,api,reverse=false,failAfter=0,queue=Promise.resolve();
const getDb=()=>({all:async(q,p=[])=>db.prepare(q).all(...p),get:async(q,p=[])=>db.prepare(q).get(...p),run:async(q,p=[])=>{if(q.includes('INSERT INTO cash_outcomes')&&failAfter>0&&--failAfter===0)throw Error('controlled receipt write failure');return db.prepare(q).run(...p)}});
const scope={projectId:'p',opportunityId:'o',currency:'USD'};
const admitted=()=>api.totalsByKind({...scope,asOf:now});
const deps={createHash,getDb,newId:p=>p+(reverse?99999-(++seq):++seq).toString().padStart(5,'0'),journeyNow:()=>now,
  s:v=>String(v??''),nn:v=>v==null?null:Number(v),ns:v=>v==null?null:String(v),
  getOpportunity:async()=>({...op}),
  serializeCash:async(project,currency,fn)=>{const previous=queue;let release;queue=new Promise(r=>release=r);await previous;db.exec('BEGIN');try{const result=await fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}finally{release()}},
  dealPosition:async()=>{
    const x=await admitted();
    return {
      agreements:[{id:'a',amountCents:100,createdAt:clock('08'),state:'AGREED'}],
      observations:[],obligations:[], invoices:[],unattributedPayments:[],paymentState:'SETTLED',receiptPending:false,delivered:true,
      pnl:{currency:'USD',customerPaymentsCents:x.CUSTOMER_PAYMENT??0,settledCashCents:x.SETTLEMENT??0,incrementalCostsCents:x.COST??0,unpaidCommitmentsCents:0,refundsCents:x.REFUND??0,contributionCents:x.CUSTOMER_PAYMENT-(x.REFUND??0)-(x.COST??0)},
    };
  },actionsFor:async()=>[]};
api=Function(...Object.keys(deps),stripTypeScriptTypes(source,{mode:'transform'})+'\nreturn {recordOutcomes,cashOutcomeLessons,totalsByKind};')(...Object.values(deps));
const op={projectId:'p',id:'o',mechanism:'CONTROLLED',reachableChannel:'CONTROLLED',state:'COLLECTED',priceCents:null,currency:'USD'};
const lessons=()=>api.cashOutcomeLessons('p');
const history=()=>db.prepare("SELECT request_key,value_cents,basis FROM cash_outcomes WHERE kind='REALIZED_CONTRIBUTION' ORDER BY created_at,id").all();
const allOutcomes=()=>db.prepare("SELECT request_key,kind,value_cents FROM cash_outcomes ORDER BY request_key").all();
const cases=[],timeline=[];
function test(name,f){try{f();cases.push({name,pass:true})}catch(e){cases.push({name,pass:false,error:e.message})}}
for(const [hour,expected] of [['10',100],['11',80],['12',50]]){
  now=clock(hour);
  const previous=history();
  const written=await api.recordOutcomes(op,'USD');
  const actual=100-((await admitted()).REFUND??0);
  const lesson=(await lessons())[0].realizedContributionCents;
  const next=history();
  timeline.push({now,written,actual,lesson,history:next});
  test('admitted economics '+hour,()=>assert.equal(actual,expected));
  test('learning follows admission '+hour,()=>assert.equal(lesson,expected));
  test('append-only history '+hour,()=>assert.deepEqual(next.map(x=>x.value_cents),hour==='10'?[100]:hour==='11'?[100,80]:[100,80,50]));
  test('previous facts unchanged '+hour,()=>assert.deepEqual(next.slice(0,previous.length),previous));
  const beforeReplay=allOutcomes();
  const replayed=await api.recordOutcomes(op,'USD');
  test('same-snapshot replay inserts no outcome '+hour,()=>assert.equal(replayed,0));
  test('same-snapshot replay preserves ledger facts and keys '+hour,()=>assert.deepEqual(allOutcomes(),beforeReplay));
}
const current=async()=> (await lessons()).reduce((n,x)=>n+x.realizedContributionCents,0);
const totalCompleted=async()=> (await lessons()).reduce((n,x)=>n+x.completed,0);
const revisions=()=>history().map(r=>{try{return JSON.parse(r.basis)}catch{return null}}).filter(Boolean).sort((a,b)=>a.revision-b.revision);
const currentKind=kind=>db.prepare("SELECT value_cents,basis FROM cash_outcomes WHERE kind=?").all(kind).map(r=>{try{return {...r,version:JSON.parse(r.basis).revision}}catch{return {...r,version:0}}}).sort((a,b)=>a.version-b.version).at(-1);
test('initial complete zero refund row',()=>assert(revisions().length&&db.prepare("SELECT COUNT(*) n FROM cash_outcomes WHERE kind='REFUNDED' AND value_cents=0").get().n===1));
reverse=true;
insert.run('m05','CUSTOMER_PAYMENT',10,now,now,'m05');insert.run('m06','COST',10,now,now,'m06');
await api.recordOutcomes(op,'USD');
let n=await current();
test('same contribution but different gross and cost produces new complete version',()=>{assert.equal(n,50);assert.equal(revisions().length,4);assert.equal(currentKind('ACTUAL_COST').value_cents,10)});
insert.run('m07','REFUND',5,now,now,'m07');
await api.recordOutcomes(op,'USD');n=await current();
test('same-millisecond descending id order uses explicit successor',()=>{assert.equal(n,45);assert.equal(revisions().length,5)});
const a=revisions().at(-1)?.digest;
op.reachableChannel='changed';
await api.recordOutcomes(op,'USD');let count=await totalCompleted();
test('mutable card does not reattribute or double count old economics',()=>{assert.equal(count,1);assert.equal(revisions().at(-1)?.snapshot.channel,'CONTROLLED')});
op.reachableChannel='CONTROLLED';
await api.recordOutcomes(op,'USD');
test('A to B to A exact snapshot digest appends new revision',()=>{assert.equal(revisions().length,7);assert.equal(revisions().at(-1).digest,a)});
insert.run('m08','COST',2,now,now,'m08');
const beforeRace=revisions().length;
const race=await Promise.all([api.recordOutcomes(op,'USD'),api.recordOutcomes(op,'USD')]); n=await current();
test('same-snapshot concurrent writers append once',()=>{assert.equal(n,43);assert.equal(revisions().length,beforeRace+1);assert.deepEqual(race.sort(),[0,3])});
const beforeFailure=allOutcomes();
insert.run('m09','REFUND',3,now,now,'m09');
failAfter=2;let refused=false;try{await api.recordOutcomes(op,'USD')}catch{refused=true}
test('partial financial revision failure rolls back all rows',()=>{assert(refused);assert.deepEqual(allOutcomes(),beforeFailure)});
await api.recordOutcomes(op,'USD');n=await current();
test('retry complete revision after rollback',()=>assert.equal(n,40));
op.state='ARCHIVED';await api.recordOutcomes(op,'USD');
test('archive after collection not a second failure',()=>{assert.equal(revisions().at(-1)?.snapshot.ending,'COLLECTED');assert.equal(db.prepare("SELECT COUNT(*) n FROM cash_outcomes WHERE request_key LIKE '%:FAILURE_REASON:ended-%'").get().n,0)});
const tip=revisions().at(-1);
if(tip)db.prepare("DELETE FROM cash_outcomes WHERE kind='ACTUAL_COST' AND basis=?").run(JSON.stringify(tip));
const tornLessons=await lessons();
test('torn revision held, no stale economic total',()=>{assert(tornLessons.some(x=>x.economicReadingHeld));assert.equal(tornLessons.reduce((n,x)=>n+x.completed,0),0)});
// Legacy contradictory same-clock values must not become current via UUID
// order. A fresh admitted reconstruction is explicit, no history rewritten.
db.exec('DELETE FROM cash_outcomes');
const legacyInsert=db.prepare("INSERT INTO cash_outcomes(id,project_id,opportunity_id,kind,mechanism,channel,value_cents,value_ms,value_text,currency,basis,request_key,created_at) VALUES(?,'p','o','REALIZED_CONTRIBUTION','CONTROLLED','CONTROLLED',?,NULL,NULL,?,'legacy',?,?)");
legacyInsert.run('oldA',80,'USD','outcome:o:REALIZED_CONTRIBUTION:COLLECTED',now);
legacyInsert.run('oldB',60,'USD','outcome:o:REALIZED_CONTRIBUTION:after-m03',now);
let legacyLessons=await lessons();
test('ambiguous same-clock legacy held',()=>{assert(legacyLessons.some(x=>x.economicReadingHeld));assert.equal(legacyLessons.reduce((n,x)=>n+x.completed,0),0)});
await api.recordOutcomes(op,'USD');n=await current();
test('ambiguous legacy superseded by admitted current revision without rewriting history',()=>{assert.equal(n,40);assert.equal(history().length,3);assert.equal(revisions().length,1);assert.equal(revisions()[0]?.snapshot.ending,'COLLECTED')});
legacyInsert.run('oldEUR',200,'EUR','outcome:o:REALIZED_CONTRIBUTION:after-eur',now);
let mixed=await lessons();
test('mixed currency history withheld rather than summed',()=>{assert(mixed.some(x=>x.economicReadingHeld));assert.equal(mixed.reduce((n,x)=>n+x.completed,0),0)});
const beforeMismatch=allOutcomes();
await api.recordOutcomes(op,'EUR');
test('mismatched mode currency cannot create new outcomes',()=>assert.deepEqual(allOutcomes(),beforeMismatch));
const failed=cases.filter(x=>!x.pass).length;
const receipt={kind:'CONTROLLED_NATIVE_SQLITE_DELAYED_ADMISSION_LEARNING',baselineRef:'ccf715acf0fe940e693db2b621eb8814113bf852',
  sources:Object.fromEntries(Object.entries(s).map(([k,v])=>[k,sha(v)])),
  sourcePaths:files,actualMarketEvidence:false,passed:cases.length-failed,failed,total:cases.length,timeline,cases};
console.log(JSON.stringify(receipt,null,2));
if(mode==='green'&&failed)process.exitCode=1;
if(mode==='red'&&!failed)process.exitCode=1;
