/** Controlled exact cash/owed-back source against native SQLite receipts.
 * No transaction, grant, payment provider or live business action. */
import { DatabaseSync } from 'node:sqlite';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2]||'.', mode=process.argv[3]||'green';
const read=p=>readFileSync(resolve(root,p),'utf8');
const ledger=read('server/repos/cashLedger.ts'), money=read('server/services/cash/money.ts'), position=read('server/services/cash/journey/position.ts');
const strip=s=>stripTypeScriptTypes(s,{mode:'transform'}), sha=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
for(const s of [ledger,money,position])strip(s);
const declaration=(s,start,end)=>s.slice(s.indexOf(start),s.indexOf(end,s.indexOf(start)));
const source=[ledger.slice(ledger.indexOf('export function ledgerNow')),
declaration(money,'function sum(','export async function cashPosition'),declaration(money,'export async function cashPosition','export interface MoneyRefusal').replace(/  const \{ owedBackForProject \} = await import\('\.\/journey\/position\.ts'\);/,''),
declaration(position,'export function agreementLedgerKey','/** Billed, or on its way'),declaration(position,'async function entriesFor','export async function invoiceableAgreements'),declaration(position,'export async function owedBackReading','/**\n * Owed-back money no refund'),declaration(position,'export async function owedBackForProject','export async function dealPosition')].join('\n').replace(/^export /gm,'');
let db,api,seq,agreements,invoices,now;
const getDb=()=>({all:async(q,p=[])=>db.prepare(q).all(...p)});
const actual='2026-12-29T08:00:00.000Z', first='2026-12-29T10:00:00.000Z', later='2026-12-29T12:00:00.000Z';
const deps={getDb,heldCurrenciesForProject:async()=>[],heldCentsForProject:async()=>0,agreementsInProject:async()=>agreements,agreementsFor:async id=>agreements.filter(a=>a.opportunityId===id),listInvoices:async()=>invoices,fulfillmentsForOpportunity:async()=>[],Date:class extends Date{constructor(...args){super(...(args.length?args:[now]))}static now(){return now}}};
const nativeTable=read('server/db/migrations/109_cash_post_sale.sql').match(/CREATE TABLE cash_money_entries_rebuilt \([\s\S]*?\n\);/)[0].replace('cash_money_entries_rebuilt','cash_money_entries');
function reset(){db?.close();db=new DatabaseSync(':memory:');db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES('p');");db.exec(nativeTable);seq=0;agreements=[];invoices=[];now=Date.parse(first);api=Function(...Object.keys(deps),strip(source)+'\nreturn {cashPosition,owedBackReading,owedBackForProject};')(...Object.values(deps))}
const row=(kind,cents,occurred=actual,known=actual,opening=null,key=null)=>{const id='m'+String(++seq).padStart(6,'0');db.prepare('INSERT INTO cash_money_entries(id,project_id,opportunity_id,kind,amount_cents,currency,occurred_at,created_at,recorded_by,idempotency_key) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,'p',opening,kind,cents,'USD',occurred,known,'CONTROLLED',key);return id};
const cash=()=>api.cashPosition({projectId:'p',currency:'USD'});
const owed=()=>api.owedBackForProject({projectId:'p',currency:'USD',opportunityId:null,asOf:new Date(now).toISOString()});
const reading=()=>api.owedBackReading({projectId:'p',opportunityId:'o',currency:'USD',asOf:new Date(now).toISOString()});
const agreement=(state='RELEASED')=>{agreements=[{id:'a',projectId:'p',opportunityId:'o',currency:'USD',state,amountCents:100,createdAt:actual}];return row('PIPELINE_AGREED',100,actual,actual,'o','agreement:a')};
const cases=[];
async function test(name,f){reset();try{await f();cases.push({name,pass:true})}catch(e){cases.push({name,pass:false,error:e.message})}}
await test('future occurring capital and settlement not already deployable',async()=>{row('CAPITAL_IN',100,later,actual);row('SETTLEMENT',200,later,actual);assert.equal((await cash()).deployableCents,0);now=Date.parse(later);assert.equal((await cash()).deployableCents,300)});
await test('delayed known capital does not backfill current cash',async()=>{row('CAPITAL_IN',100,actual,later);assert.equal((await cash()).deployableCents,0);now=Date.parse(later);assert.equal((await cash()).deployableCents,100)});
await test('future supplier release cannot create deployable money now',async()=>{row('CAPITAL_IN',100);row('UNPAID_COMMITMENT',80);row('COMMITMENT_RELEASED',80,later,actual);assert.equal((await cash()).deployableCents,20);now=Date.parse(later);assert.equal((await cash()).deployableCents,100)});
await test('future refund leaves owed-back amount and settled money unavailable',async()=>{agreement();row('CUSTOMER_PAYMENT',100,actual,actual,'o');row('SETTLEMENT',100,actual,actual,'o');row('REFUND',100,later,actual,'o');assert.deepEqual(await owed(),{owedBack:100,inAccount:100});assert.equal((await cash()).availableFundsCents,100);assert.equal((await cash()).deployableCents,0);now=Date.parse(later);assert.deepEqual(await owed(),{owedBack:0,inAccount:0});assert.equal((await cash()).availableFundsCents,0)});
await test('late-known refund does not prematurely clear owed-back money',async()=>{agreement();row('CUSTOMER_PAYMENT',100,actual,actual,'o');row('SETTLEMENT',100,actual,actual,'o');row('REFUND',100,actual,later,'o');assert.deepEqual(await owed(),{owedBack:100,inAccount:100});assert.equal((await cash()).deployableCents,0);now=Date.parse(later);assert.deepEqual(await owed(),{owedBack:0,inAccount:0})});
await test('a released invoice marked paid cannot create owed-back before receipt is known',async()=>{const entry=agreement();const pay=row('CUSTOMER_PAYMENT',100,actual,later,'o','invoice-payment:inv');invoices=[{id:'inv',projectId:'p',opportunityId:'o',currency:'USD',pipelineEntryId:entry,paymentEntryId:pay,state:'PAID',amountCents:100}];assert.equal((await reading()).grossCents,0);assert.deepEqual(await owed(),{owedBack:0,inAccount:0});now=Date.parse(later);assert.equal((await reading()).owedBackCents,100)});
await test('future live invoice receipt cannot hide a known excess hand payment',async()=>{const entry=agreement('AGREED');row('CUSTOMER_PAYMENT',200,actual,actual,'o');row('SETTLEMENT',200,actual,actual,'o');const pay=row('CUSTOMER_PAYMENT',100,actual,later,'o','invoice-payment:inv');invoices=[{id:'inv',projectId:'p',opportunityId:'o',currency:'USD',pipelineEntryId:entry,paymentEntryId:pay,state:'PAID',amountCents:100}];assert.equal((await reading()).owedBackCents,100);assert.equal((await cash()).deployableCents,100);now=Date.parse(later);assert.equal((await reading()).owedBackCents,200)});
await test('unbounded existing owed-back API keeps its prior current-state behavior',async()=>{const entry=agreement();const pay=row('CUSTOMER_PAYMENT',100,actual,later,'o','invoice-payment:inv');invoices=[{id:'inv',projectId:'p',opportunityId:'o',currency:'USD',pipelineEntryId:entry,paymentEntryId:pay,state:'PAID',amountCents:100}];assert.equal((await api.owedBackReading({projectId:'p',opportunityId:'o',currency:'USD'})).owedBackCents,100)});
await test('actual current capital and known liability arithmetic preserved',async()=>{row('CAPITAL_IN',200);row('UNPAID_COMMITMENT',70);row('COST',20);assert.equal((await cash()).deployableCents,110)});
await test('malformed known occurrence holds rather than crediting actual money',async()=>{row('CAPITAL_IN',100,'invalid');await assert.rejects(cash(),/occurrence timestamp/)});
const failed=cases.filter(x=>!x.pass).length;console.log(JSON.stringify({kind:'controlled_native_sqlite_cash_position_clock',sources:{ledger:sha(ledger),money:sha(money),position:sha(position)},passed:cases.length-failed,total:cases.length,failed,cases},null,2));if(mode==='green'&&failed)process.exitCode=1;
