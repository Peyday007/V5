/** Controlled native commitment release admission replay. SQLite 109 actual money-table SQL; synthetic rows only, no external effects. */
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import crypto,{createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2],mode=process.argv[3]||'green',read=p=>readFileSync(resolve(root,p),'utf8');
const files={ledger:'server/repos/cashLedger.ts',opportunities:'server/services/cash/opportunities.ts',money:'server/services/cash/money.ts'};
const s=Object.fromEntries(Object.entries(files).map(([k,v])=>[k,read(v)]));
const strip=x=>stripTypeScriptTypes(x,{mode:'transform'}),sha=x=>createHash('sha1').update('blob '+Buffer.byteLength(x)+'\0'+x).digest('hex');
for(const x of Object.values(s))strip(x);
const between=(x,a,b)=>{const i=x.indexOf(a),j=x.indexOf(b,i);assert(i>=0&&j>i,a);return x.slice(i,j)};
const source=[between(s.money,'export function checkMoneyEntry','/**\n * The worked illustration'),
  s.ledger.slice(s.ledger.indexOf('export function ledgerNow')),
  between(s.opportunities,'export function refuse','export function isMechanism'),
  between(s.opportunities,'export async function recordMoneyEvent','/**\n * The spend happened'),
].join('\n').replace(/^export /gm,'');
const code=strip(source)+'\nreturn {recordMoneyEvent};';
let db,api,seq,now,events;
const early='2026-12-29T08:00:00.000Z',first='2026-12-29T10:00:00.000Z',later='2026-12-29T12:00:00.000Z';
const getDb=()=>({all:async(q,p=[])=>db.prepare(q).all(...p),get:async(q,p=[])=>db.prepare(q).get(...p),run:async(q,p=[])=>({changes:Number(db.prepare(q).run(...p).changes)})});
const iso=()=>new Date(now).toISOString();
const deps={crypto,getDb,nowIso:iso,newId:p=>p+String(++seq).padStart(5,'0'),Date:class extends Date{constructor(...a){super(...(a.length?a:[now]))}static now(){return now}},
  getCashMode:async()=>({currency:'USD'}),getOpportunity:async id=>({id,projectId:'p',state:'EXECUTING'}),
  // Only the controlled clock, DB, opportunity existence, lock and event sink
  // are substituted. Unrelated provider/effect calls have no doubles here.
  recordCashEvent:async e=>{events.push(e.kind)},
  serializeCash:async(p,c,f)=>{db.exec('BEGIN');try{const v=await f();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}}};
const migration=read('server/db/migrations/109_cash_post_sale.sql');
const m=migration.match(/CREATE TABLE cash_money_entries_rebuilt \([\s\S]*?\n\);/)[0].replace('cash_money_entries_rebuilt','cash_money_entries');
function reset(){db?.close();db=new DatabaseSync(':memory:');db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('p'),('foreign');");db.exec(m);db.exec('CREATE UNIQUE INDEX idx_cash_money_key ON cash_money_entries(project_id,idempotency_key)');seq=0;now=Date.parse(first);events=[];api=Function(...Object.keys(deps),code)(...Object.values(deps))}
function payment(o={}){const v={project:'p',opening:'o',amount:100,currency:'USD',kind:'CUSTOMER_PAYMENT',key:'key-'+(++seq),ref:'ref',actor:'PERSON',occurred:early,known:early,...o};const id='m'+(++seq);db.prepare('INSERT INTO cash_money_entries(id,project_id,opportunity_id,kind,amount_cents,currency,occurred_at,created_at,recorded_by,idempotency_key,verified_reference) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,v.project,v.opening,v.kind,v.amount,v.currency,v.occurred,v.known,v.actor,v.key,v.ref);return id}
const rows=kind=>db.prepare('SELECT * FROM cash_money_entries WHERE kind=? ORDER BY id').all(kind);
const release=(extra={})=>api.recordMoneyEvent({projectId:'p',opportunityId:'o',kind:'COMMITMENT_RELEASED',amountCents:100,currency:'USD',occurredAt:early,idempotencyKey:'release',actorRef:'PERSON',...extra});
const liability=(extra={})=>payment({kind:'UNPAID_COMMITMENT',...extra});
const released=()=>rows('COMMITMENT_RELEASED');
const cases=[];async function test(name,f){reset();try{await f();cases.push({name,pass:true})}catch(e){cases.push({name,pass:false,error:e.message})}}

await test('current admitted matching liability can be reduced exactly once',async()=>{liability();assert.equal((await release()).ok,true);assert.equal((await release()).ok,true);assert.equal(released().length,1);assert.equal(events.length,1);assert.equal((await release({amountCents:50})).ok,false);assert.equal((await release({idempotencyKey:'new-release',amountCents:1})).ok,false)});
await test('future-occurrence liability cannot fund a fresh reduction; can once it occurs',async()=>{liability({occurred:later});assert.equal((await release()).ok,false);assert.equal(released().length,0);now=Date.parse(later);assert.equal((await release({occurredAt:later})).ok,true)});
await test('future-known liability cannot fund a fresh reduction; can once known',async()=>{liability({known:later});assert.equal((await release()).ok,false);assert.equal(released().length,0);now=Date.parse(later);assert.equal((await release({occurredAt:later})).ok,true)});
await test('unassigned reduction cannot borrow named-opening room',async()=>{liability();assert.equal((await release({opportunityId:null})).ok,false);assert.equal(released().length,0)});
await test('named-opening reduction cannot borrow unassigned room',async()=>{liability({opening:null});assert.equal((await release()).ok,false);assert.equal(released().length,0)});
await test('matching unassigned liability reduction excludes other openings',async()=>{liability({opening:null,amount:30});liability({opening:'o',amount:70});assert.equal((await release({opportunityId:null,amountCents:40})).ok,false);assert.equal((await release({opportunityId:null,amountCents:30})).ok,true);assert.equal(released().length,1)});
await test('unassigned reduction unaffected by sibling opening closures',async()=>{liability({opening:null});liability({opening:'o',kind:'COMMITMENT_PAID',amount:100});assert.equal((await release({opportunityId:null})).ok,true)});
await test('other project, opening or currency cannot fund reduction',async()=>{liability({project:'foreign'});liability({opening:'other'});liability({currency:'EUR'});assert.equal((await release()).ok,false);assert.equal(released().length,0)});
await test('future paid liability closure still reserves its amount',async()=>{liability();liability({kind:'COMMITMENT_PAID',amount:70,occurred:later});assert.equal((await release({amountCents:31})).ok,false);assert.equal((await release({amountCents:30})).ok,true)});
await test('future-known release still reserves its amount',async()=>{liability();liability({kind:'COMMITMENT_RELEASED',amount:60,known:later});assert.equal((await release({amountCents:41})).ok,false);assert.equal((await release({amountCents:40})).ok,true)});
await test('malformed closure time retains reservation',async()=>{liability();liability({kind:'COMMITMENT_PAID',amount:70,occurred:'2030-02-30T00:00:00Z'});assert.equal((await release({amountCents:31})).ok,false);assert.equal((await release({amountCents:30})).ok,true)});
await test('invalid known positive occurrence fails closed, no write',async()=>{liability({occurred:'2030-02-30T00:00:00Z'});await assert.rejects(release(),/occurrence timestamp/);assert.equal(released().length,0)});
await test('unsafe aggregate positive amount fails closed, no write',async()=>{liability({amount:5000000000000000});liability({amount:5000000000000000});await assert.rejects(release(),/safe integer|too large to be represented/);assert.equal(released().length,0)});
await test('valid UTC offset positive admits same instant',async()=>{liability({occurred:'2026-12-29T03:00:00-05:00',known:'2026-12-29T03:00:00-05:00'});assert.equal((await release()).ok,true)});
await test('replay keeps its original accepted cap after later liability changes',async()=>{liability();assert.equal((await release()).ok,true);liability({kind:'COMMITMENT_PAID',amount:100,known:later});assert.equal((await release()).ok,true);assert.equal(released().length,1);assert.equal((await release({idempotencyKey:'new-release',amountCents:1})).ok,false)});
const failed=cases.filter(x=>!x.pass).length;console.log(JSON.stringify({kind:'CONTROLLED_NATIVE_SQLITE_COMMITMENT_RELEASE_ADMISSION',sources:{...Object.fromEntries(Object.entries(s).map(([k,v])=>[k,sha(v)])),migration:sha(migration)},passed:cases.length-failed,total:cases.length,failed,cases},null,2));if(mode==='green'&&failed)process.exitCode=1;
