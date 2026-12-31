/** CONTROLLED release-reversal regression extending 03ae delayed admission. Actual source recordOutcomes,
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
  domain:'server/domain/cashJourney.ts',
  journey:'server/repos/cashJourney.ts',
  ledger:'server/repos/cashLedger.ts',
  migration:'server/db/migrations/109_cash_post_sale.sql',
  position:'server/services/cash/journey/position.ts',
  money:'server/services/cash/money.ts',
};
const s=Object.fromEntries(Object.entries(files).map(([k,v])=>[k,readFileSync(resolve(root,v),'utf8')]));
const sha=x=>createHash('sha1').update('blob '+Buffer.byteLength(x)+'\0'+x).digest('hex');
const slice=(x,a,b)=>{const i=x.indexOf(a),j=x.indexOf(b,i);assert(i>=0&&j>i,a);return x.slice(i,j)};
const source=[
  slice(s.learning,'export const LESSON_MIN_SAMPLE','/**\n * How far to mark'),
  slice(s.domain,'type ContactMoment','/** An ambiguous reply'),
  slice(s.journey,'function mapOutcome(','/** Opportunities in a project'),
  s.ledger.slice(s.ledger.indexOf('export function ledgerNow')),
  slice(s.position,'async function owedBackWithReceipts','\nconst num ='),
  slice(s.money,'export function contributionFrom','export async function cashPosition'),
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
let agreementState='AGREED', delivered=true, failPosition=false, wrongScope=false, positionReads=0;
const getDb=()=>({all:async(q,p=[])=>db.prepare(q).all(...p),get:async(q,p=[])=>db.prepare(q).get(...p),run:async(q,p=[])=>{if(q.includes('INSERT INTO cash_outcomes')&&failAfter>0&&--failAfter===0)throw Error('controlled receipt write failure');return db.prepare(q).run(...p)}});
const scope={projectId:'p',opportunityId:'o',currency:'USD'};
const admitted=()=>api.totalsByKind({...scope,asOf:now});
const deps={createHash,getDb,newId:p=>p+(reverse?99999-(++seq):++seq).toString().padStart(5,'0'),journeyNow:()=>now,
  s:v=>String(v??''),nn:v=>v==null?null:Number(v),ns:v=>v==null?null:String(v),
  getOpportunity:async()=>({...op,projectId:wrongScope?'other':'p'}),
  agreementsFor:async()=>[{id:'a',projectId:'p',opportunityId:'o',evidenceRef:'controlled:written',observationId:null,amountCents:100,createdAt:clock('08'),state:agreementState,currency:'USD'}], observationsFor:async()=>[],
  entriesFor:async()=>new Map(),listInvoices:async()=>[],fulfillmentsForOpportunity:async()=>[],BILLED_INVOICE_STATES:[],
  serializeCash:async(project,currency,fn)=>{const previous=queue;let release;queue=new Promise(r=>release=r);await previous;db.exec('BEGIN');try{const result=await fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}finally{release()}},
  dealPosition:async()=>{
    ++positionReads;
    if(failPosition)throw Error('controlled unavailable position');
    const x=await admitted();
    const {reading,receiptPending}=await api.owedBackWithReceipts({...scope,asOf:now});
    const payments=x.CUSTOMER_PAYMENT??0, refunds=x.REFUND??0, costs=x.COST??0, owedBack=reading.owedBackCents;
    return {
      agreements:await deps.agreementsFor(),
      observations:[],obligations:[],invoices:[],unattributedPayments:[],paymentState:'SETTLED',receiptPending,delivered,
      pnl:{currency:'USD',customerPaymentsCents:payments,settledCashCents:x.SETTLEMENT??0,incrementalCostsCents:costs,unpaidCommitmentsCents:0,refundsCents:refunds,owedBackCents:owedBack,contributionCents:api.contributionFrom({payments,refunds,costs,unpaidCommitments:0,owedBack})},
    };
  },actionsFor:async()=>[]};
api=Function(...Object.keys(deps),stripTypeScriptTypes(source,{mode:'transform'})+'\nreturn {recordOutcomes,cashOutcomeLessons,totalsByKind,owedBackWithReceipts,contributionFrom};')(...Object.values(deps));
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
const value=x=>x.reduce((n,v)=>n+v.realizedContributionCents,0);
const held=x=>x.some(v=>v.economicReadingHeld);
const currentBefore=allOutcomes();
const stable=await lessons();
test('stable 50 cents current before reversal',()=>{assert.equal(value(stable),50);assert(!held(stable));});
const rawBefore=await admitted();
agreementState='RELEASED';
insert.run('m05','PIPELINE_RELEASED',100,now,now,'m05');
const rawAfter=await admitted();
const actual=await deps.dealPosition();
const beforeReversalReplay=await lessons();
test('release changes owed-back contribution despite unchanged raw channels',()=>{assert.equal(actual.pnl.owedBackCents,50);assert.equal(actual.pnl.contributionCents,0); for(const k of ['CUSTOMER_PAYMENT','REFUND','COST','UNPAID_COMMITMENT'])assert.equal(rawBefore[k],rawAfter[k]);});
test('stale contribution held immediately before writer',()=>{assert.equal(value(beforeReversalReplay),0);assert(held(beforeReversalReplay));});
test('reader does not write economic revision',()=>assert.deepEqual(allOutcomes(),currentBefore));
const repeated=await lessons();
test('repeated read stays held and does not write',()=>{assert(held(repeated));assert.deepEqual(allOutcomes(),currentBefore);});
const written=await api.recordOutcomes(op,'USD');
const revised=await lessons(), next=history();
test('ordinary writer appends complete corrected revision',()=>{assert.equal(written,4);assert.equal(value(revised),0);assert(revised.some(r=>r.failures.some(f=>f.reason==='released')));assert(!held(revised));assert.deepEqual(next.map(r=>r.value_cents),[100,80,50,0]);});
const beforeUnavailable=allOutcomes();failPosition=true;
const unavailable=await lessons();
test('position read error fails closed without writer',()=>{assert(held(unavailable));assert.deepEqual(allOutcomes(),beforeUnavailable);});
failPosition=false;wrongScope=true;
const badScope=await lessons();
test('mismatched project fails closed',()=>assert(held(badScope)));
wrongScope=false;delivered=false;
const delivery=await lessons();
test('changed delivery is held pending exact revised snapshot',()=>assert(held(delivery)));
delivered=true;
const readsBefore=positionReads; const recovered=await lessons();
test('stable exact position remains readable without revision',()=>{assert(!held(recovered));assert.equal(value(recovered),0);assert.deepEqual(allOutcomes(),beforeUnavailable);});
timeline.push({kind:'release',rawBefore,rawAfter,owedBack:actual.pnl.owedBackCents,actual:actual.pnl.contributionCents,priorRead:beforeReversalReplay,corrected:revised,history:next.map(r=>r.value_cents),positionReads,stablePositionReadCount:positionReads-readsBefore});
const failed=cases.filter(x=>!x.pass).length;
const receipt={kind:'CONTROLLED_NATIVE_SQLITE_TERMINAL_LESSON_FRESHNESS',sourceHead:'0e8a8d5a',sources:Object.fromEntries(Object.entries(s).map(([k,v])=>[k,sha(v)])),sourcePaths:files,actualMarketEvidence:false,passed:cases.length-failed,failed,total:cases.length,timeline,cases};
console.log(JSON.stringify(receipt,null,2));if(mode==='green'&&failed)process.exitCode=1;if(mode==='red'&&!failed)process.exitCode=1;
