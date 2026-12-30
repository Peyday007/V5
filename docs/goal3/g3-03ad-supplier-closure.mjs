/** Controlled native supplier-payment and liability-closure replay. SQLite 108/109 actual SQL; all provider readings are fixtures. No external effect. */
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import crypto,{createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2],mode=process.argv[3]||'green',read=p=>readFileSync(resolve(root,p),'utf8');
const files={ledger:'server/repos/cashLedger.ts',invoices:'server/repos/cashInvoices.ts',opportunities:'server/services/cash/opportunities.ts',invoicing:'server/services/cash/invoicing.ts',position:'server/services/cash/journey/position.ts',money:'server/services/cash/money.ts',fulfillment:'server/services/cash/journey/fulfillment.ts'};
const s=Object.fromEntries(Object.entries(files).map(([k,v])=>[k,read(v)]));
const strip=x=>stripTypeScriptTypes(x,{mode:'transform'}),sha=x=>createHash('sha1').update('blob '+Buffer.byteLength(x)+'\0'+x).digest('hex');
for(const x of Object.values(s))strip(x);
const between=(x,a,b)=>{const i=x.indexOf(a),j=x.indexOf(b,i);assert(i>=0&&j>i,a);return x.slice(i,j)};
const source=[s.ledger.slice(s.ledger.indexOf('export function ledgerNow')),s.invoices.slice(s.invoices.indexOf('function map(')),
between(s.fulfillment,'class RefusedInLock','export function isFulfillmentKind'),
between(s.fulfillment,'async function agreementInProject','async function newWorkEvidenceHold'),
between(s.fulfillment,'export const FULFILLMENT_COST_KINDS','/* --------------------------------------------------------------------------\n * Refunds'),
between(s.money,'export function checkMoneyEntry','/**\n * The worked illustration'),
between(s.opportunities,'export function refuse','export function isMechanism'),
between(s.opportunities,'export async function recordMoneyEvent','/**\n * The spend happened'),
s.opportunities.slice(s.opportunities.indexOf('export async function attributePayment')),
between(s.invoicing,'async function holdWithReason','/** The same need'),
between(s.invoicing,'export function emptyInvoicingPass','/** One project'),
between(s.position,'export function agreementLedgerKey','/**\n * Live agreements'),
between(s.position,'export async function owedBackReading','const num =')].join('\n').replace(/^export /gm,'');
const code=strip(source)+'\nreturn {recordCost,attributePayment,recordMoneyEvent,paymentPass,emptyInvoicingPass,owedBackWithReceipts,getInvoice,getMoneyEntry,unattributedPersonPayments};';
let db,api,seq,now,reading,events,needs,transactions,eventFail,depth,ops,unresolved;
const early='2026-12-29T08:00:00.000Z',first='2026-12-29T10:00:00.000Z',later='2026-12-29T12:00:00.000Z';
const getDb=()=>({all:async(q,p=[])=>db.prepare(q).all(...p),get:async(q,p=[])=>db.prepare(q).get(...p),run:async(q,p=[])=>({changes:Number(db.prepare(q).run(...p).changes)})});
const iso=()=>new Date(now).toISOString();
const deps={crypto,createHash,getDb,nowIso:iso,newId:p=>p+String(++seq).padStart(5,'0'),Date:class extends Date{constructor(...a){super(...(a.length?a:[now]))}static now(){return now}},
BRAIN:'BRAIN',PAYMENT_READ_INTERVAL_MS:300000,COMMERCIAL_EFFECTS:{ACCEPT_PAYMENT:{namespace:{name:'accept'}}},PAYMENT_LINK_NAMESPACE:{name:'link'},
getCashMode:async()=>({currency:'USD'}),getOperation:async()=>null,getOpportunity:async id=>({id,projectId:'p',state:'EXECUTING'}),checkCommercialAuthority:async()=>({ok:true}),actionContext:x=>x,
getAgreement:async id=>id==='a'?{id:'a',projectId:'p',opportunityId:'o',currency:'USD'}:null,getFulfillment:async id=>id==='f_1'?{id:'f_1',projectId:'p',agreementId:'a',kind:'SUPPLIER',supplierName:'CONTROLLED',performer:'CONTROLLED'}:null,fulfillmentForAgreement:async id=>id==='a'?{id:'f_1',projectId:'p',agreementId:'a',kind:'SUPPLIER',supplierName:'CONTROLLED',performer:'CONTROLLED'}:null,readObligation:async()=>({}),agreementsFor:async()=>[],fulfillmentsForOpportunity:async()=>[],commercialOperationsFor:async()=>ops,needForKey:async()=>null,unresolvedRefundCents:async()=>unresolved,
voidUncoveredDrafts:async()=>[],raiseNeed:async n=>{needs.push(n.requestKey);return {ok:true}},recordCashEvent:async e=>{if(eventFail===true||eventFail===e.detail?.kind)throw Error('CONTROLLED event failure');events.push(e.kind)},
usablePaymentReader:()=>({provider:'CONTROLLED',read:async()=>reading}),
serializeCash:async(p,c,f)=>{transactions++;if(depth)return f();db.exec('BEGIN');depth++;try{const v=await f();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}finally{depth--}}};
const m=read('server/db/migrations/109_cash_post_sale.sql').match(/CREATE TABLE cash_money_entries_rebuilt \([\s\S]*?\n\);/)[0].replace('cash_money_entries_rebuilt','cash_money_entries');
const i=read('server/db/migrations/108_cash_invoices.sql');
function reset(){db?.close();db=new DatabaseSync(':memory:');db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('p'),('foreign');");db.exec(m);db.exec('CREATE UNIQUE INDEX idx_cash_money_key ON cash_money_entries(project_id,idempotency_key)');db.exec(i);seq=0;now=Date.parse(first);events=[];needs=[];transactions=0;depth=0;eventFail=false;ops=[];unresolved=0;reading={kind:'READ',status:'paid',amountPaidCents:100,currency:'USD',chargeId:'ref',paidAt:early,hostedUrl:null,balance:null};api=Function(...Object.keys(deps),code)(...Object.values(deps))}
function invoice(id='i',o={}){const v={project:'p',opening:'o',amount:100,currency:'USD',state:'ISSUED',entry:null,provider:'CONTROLLED',providerId:'provider-i',...o};db.prepare("INSERT INTO cash_invoices(id,project_id,opportunity_id,pipeline_entry_id,amount_cents,currency,customer_name,customer_email,tax_treatment,due_date,description,provider,state,provider_invoice_id,payment_entry_id,requested_by,created_at,updated_at) VALUES(?,?,?,?,?,?,'CONTROLLED','CONTROLLED','NO_TAX_CHARGED',?,'CONTROLLED',?,?,?,?,'CONTROLLED',?,?)").run(id,v.project,v.opening,'pipe-'+id,v.amount,v.currency,early,v.provider,v.state,v.providerId,v.entry,early,early);return id}
function payment(o={}){const v={project:'p',opening:'o',amount:100,currency:'USD',kind:'CUSTOMER_PAYMENT',key:'key-'+(++seq),ref:'ref',actor:'PERSON',occurred:early,known:early,...o};const id='m'+(++seq);db.prepare('INSERT INTO cash_money_entries(id,project_id,opportunity_id,kind,amount_cents,currency,occurred_at,created_at,recorded_by,idempotency_key,verified_reference) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,v.project,v.opening,v.kind,v.amount,v.currency,v.occurred,v.known,v.actor,v.key,v.ref);return id}
const attr=(entry,id='i')=>api.attributePayment({projectId:'p',opportunityId:'o',entryId:entry,invoiceId:id,actorRef:'PERSON'});
const inv=()=>api.getInvoice('i'),rows=(kind='CUSTOMER_PAYMENT')=>db.prepare('SELECT * FROM cash_money_entries WHERE kind=? ORDER BY id').all(kind);
const pass=async()=>{const p=api.emptyInvoicingPass();await api.paymentPass('p',p,new Date(now));return p};
const providerWrite=async(extra={})=>api.recordMoneyEvent({projectId:'p',opportunityId:'o',kind:'CUSTOMER_PAYMENT',amountCents:100,currency:'USD',verifiedReference:'ref',occurredAt:early,idempotencyKey:'invoice-payment:i',actorRef:'BRAIN',paidInvoiceId:'i',...extra});
const receipt=()=>api.owedBackWithReceipts({projectId:'p',opportunityId:'o',currency:'USD',asOf:iso()});
const cases=[];async function test(name,f){reset();try{await f();cases.push({name,pass:true})}catch(e){cases.push({name,pass:false,error:e.message})}}
const supplierKey=(kind='SUPPLIER_COMMITMENT')=>'fulfillment-cost:f_1:'+kind+':fixture';
const obligation=(o={})=>payment({kind:'UNPAID_COMMITMENT',key:supplierKey(),ref:null,...o});
const cost=(kind,amount,detail='CONTROLLED',reference=null)=>api.recordCost({projectId:'p',agreementId:'a',kind,amountCents:amount,detail,reference,actorRef:'PERSON'});
const closes=(extra={})=>api.recordMoneyEvent({projectId:'p',opportunityId:'o',kind:'COMMITMENT_PAID',currency:'USD',amountCents:100,verifiedReference:'cost-ref',idempotencyKey:'direct-close',actorRef:'PERSON',...extra});
await test('unbacked direct liability closure refused',async()=>{obligation();assert.equal((await closes()).ok,false);assert.equal(rows('COMMITMENT_PAID').length,0)});
await test('forged supplier key alone is not a cost receipt',async()=>{obligation();assert.equal((await closes({idempotencyKey:'fulfillment-cost:f_1:SUPPLIER_PAYMENT:forged:closes'})).ok,false)});
await test('paid cost alone is not arbitrary authority for a liability closure',async()=>{obligation();payment({kind:'COST',ref:'cost-ref'});assert.equal((await closes()).ok,false)});
await test('native supplier cost reduction cannot use future occurrence',async()=>{obligation({occurred:later});assert.equal((await cost('SUPPLIER_COST_REDUCED',100)).ok,false);assert.equal(rows('COMMITMENT_RELEASED').length,0)});
await test('future-known supplier commitment cannot close liability when real payment recorded',async()=>{obligation({known:later});assert.equal((await cost('SUPPLIER_PAYMENT',100,'Actual cost','bank')).ok,true);assert.equal(rows('COST').length,1);assert.equal(rows('COMMITMENT_PAID').length,0)});
await test('wrong currency supplier commitment cannot fund closure',async()=>{obligation({currency:'EUR'});assert.equal((await cost('SUPPLIER_PAYMENT',100,'Actual cost','bank')).ok,true);assert.equal(rows('COMMITMENT_PAID').length,0)});
await test('wrong opening supplier commitment cannot fund closure',async()=>{obligation({opening:'other'});assert.equal((await cost('SUPPLIER_PAYMENT',100,'Actual cost','bank')).ok,true);assert.equal(rows('COMMITMENT_PAID').length,0)});
await test('SQL LIKE wildcard in obligation ID cannot borrow sibling commitment',async()=>{obligation({key:'fulfillment-cost:fx1:SUPPLIER_COMMITMENT:fixture'});assert.equal((await cost('SUPPLIER_PAYMENT',100,'Actual cost','bank')).ok,true);assert.equal(rows('COMMITMENT_PAID').length,0)});
await test('future recorded closure reserves supplier liability',async()=>{obligation();payment({kind:'COMMITMENT_RELEASED',key:supplierKey('SUPPLIER_COST_REDUCED'),occurred:later,amount:70});assert.equal((await cost('SUPPLIER_PAYMENT',50,'Part payment','bank')).ok,true);assert.equal(rows('COMMITMENT_PAID')[0].amount_cents,30);assert.equal(rows('COST')[0].amount_cents,50)});
await test('valid supplier payment writes cost and exact closed liability only once',async()=>{obligation();assert.equal((await cost('SUPPLIER_PAYMENT',140,'Actual cost','bank')).ok,true);assert.equal((await cost('SUPPLIER_PAYMENT',140,'Actual cost','bank')).ok,true);assert.equal(rows('COST').length,1);assert.equal(rows('COST')[0].amount_cents,140);assert.equal(rows('COMMITMENT_PAID').length,1);assert.equal(rows('COMMITMENT_PAID')[0].amount_cents,100)});
await test('valid exact supplier reduction succeeds; unrelated sibling liability remains',async()=>{obligation();obligation({key:'fulfillment-cost:other:SUPPLIER_COMMITMENT:fixture',amount:50});assert.equal((await cost('SUPPLIER_COST_REDUCED',40)).ok,true);assert.equal(rows('COMMITMENT_RELEASED')[0].amount_cents,40)});
await test('closure cannot consume supplier payment proof from a different opening',async()=>{obligation();const key='fulfillment-cost:f_1:SUPPLIER_PAYMENT:fixture';payment({kind:'COST',key,opening:'other',ref:'cost-ref'});assert.equal((await closes({idempotencyKey:key+':closes',confirmsSupplierPayment:{fulfillmentId:'f_1',costLedgerKey:key}})).ok,false)});
await test('closure amount may not exceed the matching cost',async()=>{obligation();const key='fulfillment-cost:f_1:SUPPLIER_PAYMENT:fixture';payment({kind:'COST',key,amount:40,ref:'cost-ref'});assert.equal((await closes({idempotencyKey:key+':closes',confirmsSupplierPayment:{fulfillmentId:'f_1',costLedgerKey:key}})).ok,false)});
await test('duplicate bank reference with changed detail cannot create second paid cost',async()=>{obligation({amount:200});assert.equal((await cost('SUPPLIER_PAYMENT',100,'Actual cost','bank')).ok,true);assert.equal((await cost('SUPPLIER_PAYMENT',100,'Changed detail','bank')).ok,false);assert.equal(rows('COST').length,1);assert.equal(rows('COMMITMENT_PAID').length,1)});
await test('closure cannot predate its matched cost occurrence',async()=>{obligation();const key='fulfillment-cost:f_1:SUPPLIER_PAYMENT:fixture';payment({kind:'COST',key,occurred:first,ref:'cost-ref'});assert.equal((await closes({occurredAt:early,idempotencyKey:key+':closes',confirmsSupplierPayment:{fulfillmentId:'f_1',costLedgerKey:key}})).ok,false)});
await test('failure after writing cost but before complete closure rolls back both entries',async()=>{obligation();eventFail='COMMITMENT_PAID';await assert.rejects(cost('SUPPLIER_PAYMENT',100,'Actual cost','bank'),/CONTROLLED event failure/);assert.equal(rows('COST').length,0);assert.equal(rows('COMMITMENT_PAID').length,0)});
const failed=cases.filter(x=>!x.pass).length;console.log(JSON.stringify({kind:'CONTROLLED_NATIVE_SQLITE_SUPPLIER_CLOSURE',sources:Object.fromEntries(Object.entries(s).map(([k,v])=>[k,sha(v)])),passed:cases.length-failed,total:cases.length,failed,cases},null,2));if(mode==='green'&&failed)process.exitCode=1;
