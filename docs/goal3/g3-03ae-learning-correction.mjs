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
let seq=0,api;
const getDb=()=>({all:async(q,p=[])=>db.prepare(q).all(...p),get:async(q,p=[])=>db.prepare(q).get(...p),run:async(q,p=[])=>db.prepare(q).run(...p)});
const scope={projectId:'p',opportunityId:'o',currency:'USD'};
const admitted=()=>api.totalsByKind({...scope,asOf:now});
const deps={createHash,getDb,newId:p=>p+(++seq).toString().padStart(5,'0'),journeyNow:()=>now,
  s:v=>String(v??''),nn:v=>v==null?null:Number(v),ns:v=>v==null?null:String(v),
  dealPosition:async()=>{
    const x=await admitted();
    return {
      agreements:[{id:'a',amountCents:100,createdAt:clock('08'),state:'AGREED'}],
      observations:[],obligations:[],
      pnl:{incrementalCostsCents:0,unpaidCommitmentsCents:0,refundsCents:x.REFUND??0,contributionCents:x.CUSTOMER_PAYMENT-(x.REFUND??0)},
    };
  },actionsFor:async()=>[]};
api=Function(...Object.keys(deps),stripTypeScriptTypes(source,{mode:'transform'})+'\nreturn {recordOutcomes,cashOutcomeLessons,totalsByKind};')(...Object.values(deps));
const op={projectId:'p',id:'o',mechanism:'CONTROLLED',reachableChannel:'CONTROLLED',state:'COLLECTED',priceCents:null};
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
const failed=cases.filter(x=>!x.pass).length;
const receipt={kind:'CONTROLLED_NATIVE_SQLITE_DELAYED_ADMISSION_LEARNING',baselineRef:'ccf715acf0fe940e693db2b621eb8814113bf852',
  sources:Object.fromEntries(Object.entries(s).map(([k,v])=>[k,sha(v)])),
  sourcePaths:files,actualMarketEvidence:false,passed:cases.length-failed,failed,total:cases.length,timeline,cases};
console.log(JSON.stringify(receipt,null,2));
if(mode==='green'&&failed)process.exitCode=1;
if(mode==='red'&&!failed)process.exitCode=1;
