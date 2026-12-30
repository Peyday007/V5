/** Controlled native receipt clock/attribution replay. SQLite 108/109 actual SQL; all provider readings are fixtures. No external effect. */
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import crypto,{createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2],mode=process.argv[3]||'green',read=p=>readFileSync(resolve(root,p),'utf8');
const files={ledger:'server/repos/cashLedger.ts',invoices:'server/repos/cashInvoices.ts',opportunities:'server/services/cash/opportunities.ts',invoicing:'server/services/cash/invoicing.ts',position:'server/services/cash/journey/position.ts'};
const s=Object.fromEntries(Object.entries(files).map(([k,v])=>[k,read(v)]));
const strip=x=>stripTypeScriptTypes(x,{mode:'transform'}),sha=x=>createHash('sha1').update('blob '+Buffer.byteLength(x)+'\0'+x).digest('hex');
for(const x of Object.values(s))strip(x);
const between=(x,a,b)=>{const i=x.indexOf(a),j=x.indexOf(b,i);assert(i>=0&&j>i,a);return x.slice(i,j)};
const source=[s.ledger.slice(s.ledger.indexOf('export function ledgerNow')),s.invoices.slice(s.invoices.indexOf('function map(')),
between(s.opportunities,'export function refuse','export function isMechanism'),
between(s.opportunities,'export async function recordMoneyEvent','/**\n * The spend happened'),
s.opportunities.slice(s.opportunities.indexOf('export async function attributePayment')),
between(s.invoicing,'async function holdWithReason','/** The same need'),
between(s.invoicing,'export function emptyInvoicingPass','/** One project'),
between(s.position,'export function agreementLedgerKey','/**\n * Live agreements'),
between(s.position,'export async function owedBackReading','const num =')].join('\n').replace(/^export /gm,'');
const code=strip(source)+'\nreturn {attributePayment,recordMoneyEvent,paymentPass,emptyInvoicingPass,owedBackWithReceipts,getInvoice,getMoneyEntry,unattributedPersonPayments};';
let db,api,seq,now,reading,events,needs,transactions,eventFail,depth,ops;
const early='2026-12-29T08:00:00.000Z',first='2026-12-29T10:00:00.000Z',later='2026-12-29T12:00:00.000Z';
const getDb=()=>({all:async(q,p=[])=>db.prepare(q).all(...p),get:async(q,p=[])=>db.prepare(q).get(...p),run:async(q,p=[])=>({changes:Number(db.prepare(q).run(...p).changes)})});
const iso=()=>new Date(now).toISOString();
const deps={crypto,getDb,nowIso:iso,newId:p=>p+String(++seq).padStart(5,'0'),Date:class extends Date{constructor(...a){super(...(a.length?a:[now]))}static now(){return now}},
BRAIN:'BRAIN',PAYMENT_READ_INTERVAL_MS:300000,COMMERCIAL_EFFECTS:{ACCEPT_PAYMENT:{namespace:{name:'accept'}}},PAYMENT_LINK_NAMESPACE:{name:'link'},
getCashMode:async()=>({currency:'USD'}),getOperation:async()=>null,getOpportunity:async id=>({id,projectId:'p',state:'EXECUTING'}),checkMoneyEntry:()=>({ok:true}),checkCommercialAuthority:async()=>({ok:true}),actionContext:x=>x,
agreementsFor:async()=>[],fulfillmentsForOpportunity:async()=>[],commercialOperationsFor:async()=>ops,needForKey:async()=>null,unresolvedRefundCents:async()=>0,
voidUncoveredDrafts:async()=>[],raiseNeed:async n=>{needs.push(n.requestKey);return {ok:true}},recordCashEvent:async e=>{if(eventFail)throw Error('CONTROLLED event failure');events.push(e.kind)},
usablePaymentReader:()=>({provider:'CONTROLLED',read:async()=>reading}),
serializeCash:async(p,c,f)=>{transactions++;if(depth)return f();db.exec('BEGIN');depth++;try{const v=await f();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}finally{depth--}}};
const m=read('server/db/migrations/109_cash_post_sale.sql').match(/CREATE TABLE cash_money_entries_rebuilt \([\s\S]*?\n\);/)[0].replace('cash_money_entries_rebuilt','cash_money_entries');
const i=read('server/db/migrations/108_cash_invoices.sql');
function reset(){db?.close();db=new DatabaseSync(':memory:');db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('p'),('foreign');");db.exec(m);db.exec('CREATE UNIQUE INDEX idx_cash_money_key ON cash_money_entries(project_id,idempotency_key)');db.exec(i);seq=0;now=Date.parse(first);events=[];needs=[];transactions=0;depth=0;eventFail=false;ops=[];reading={kind:'READ',status:'paid',amountPaidCents:100,currency:'USD',chargeId:'ref',paidAt:early,hostedUrl:null,balance:null};api=Function(...Object.keys(deps),code)(...Object.values(deps))}
function invoice(id='i',o={}){const v={project:'p',opening:'o',amount:100,currency:'USD',state:'ISSUED',entry:null,provider:'CONTROLLED',providerId:'provider-i',...o};db.prepare("INSERT INTO cash_invoices(id,project_id,opportunity_id,pipeline_entry_id,amount_cents,currency,customer_name,customer_email,tax_treatment,due_date,description,provider,state,provider_invoice_id,payment_entry_id,requested_by,created_at,updated_at) VALUES(?,?,?,?,?,?,'CONTROLLED','CONTROLLED','NO_TAX_CHARGED',?,'CONTROLLED',?,?,?,?,'CONTROLLED',?,?)").run(id,v.project,v.opening,'pipe-'+id,v.amount,v.currency,early,v.provider,v.state,v.providerId,v.entry,early,early);return id}
function payment(o={}){const v={project:'p',opening:'o',amount:100,currency:'USD',kind:'CUSTOMER_PAYMENT',key:'key-'+(++seq),ref:'ref',actor:'PERSON',occurred:early,known:early,...o};const id='m'+(++seq);db.prepare('INSERT INTO cash_money_entries(id,project_id,opportunity_id,kind,amount_cents,currency,occurred_at,created_at,recorded_by,idempotency_key,verified_reference) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,v.project,v.opening,v.kind,v.amount,v.currency,v.occurred,v.known,v.actor,v.key,v.ref);return id}
const attr=(entry,id='i')=>api.attributePayment({projectId:'p',opportunityId:'o',entryId:entry,invoiceId:id,actorRef:'PERSON'});
const inv=()=>api.getInvoice('i'),rows=(kind='CUSTOMER_PAYMENT')=>db.prepare('SELECT * FROM cash_money_entries WHERE kind=? ORDER BY id').all(kind);
const pass=async()=>{const p=api.emptyInvoicingPass();await api.paymentPass('p',p,new Date(now));return p};
const providerWrite=async(extra={})=>api.recordMoneyEvent({projectId:'p',opportunityId:'o',kind:'CUSTOMER_PAYMENT',amountCents:100,currency:'USD',verifiedReference:'ref',occurredAt:early,idempotencyKey:'invoice-payment:i',actorRef:'BRAIN',paidInvoiceId:'i',...extra});
const receipt=()=>api.owedBackWithReceipts({projectId:'p',opportunityId:'o',currency:'USD',asOf:iso()});
const cases=[];async function test(name,f){reset();try{await f();cases.push({name,pass:true})}catch(e){cases.push({name,pass:false,error:e.message})}}
await test('manual future receipt held until occurrence arrives',async()=>{invoice();const p=payment({occurred:later});assert.equal((await attr(p)).ok,false);assert.equal((await inv()).state,'ISSUED');assert.equal(events.length,0);now=Date.parse(later);assert.equal((await attr(p)).ok,true);assert.equal((await inv()).paymentEntryId,p)});
await test('manual late-known receipt held until record clock arrives',async()=>{invoice();const p=payment({known:later});assert.equal((await attr(p)).ok,false);assert.equal((await inv()).state,'ISSUED');now=Date.parse(later);assert.equal((await attr(p)).ok,true)});
await test('manual invalid timestamp refused',async()=>{invoice();const p=payment({occurred:'2026-02-30T00:00:00Z'});assert.equal((await attr(p)).ok,false);assert.equal((await inv()).state,'ISSUED')});
await test('manual foreign invoice project refused despite same opening id',async()=>{invoice('i',{project:'foreign'});const p=payment();assert.equal((await attr(p)).ok,false);assert.equal((await inv()).state,'ISSUED')});
await test('manual wrong mode currency refused',async()=>{invoice('i',{currency:'EUR'});const p=payment({currency:'EUR'});assert.equal((await attr(p)).ok,false)});
await test('manual amount mismatch refused',async()=>{invoice();const p=payment({amount:50});assert.equal((await attr(p)).ok,false)});
await test('manual previously named receipt cannot pay another invoice',async()=>{invoice();const p=payment();invoice('other',{state:'PAID',entry:p});assert.equal((await attr(p)).ok,false)});
await test('manual accepted exact amount and offset, no second marker',async()=>{invoice();const p=payment({occurred:'2026-12-29T03:00:00-05:00'});assert.equal((await attr(p)).ok,true);assert.equal((await inv()).state,'PAID');assert.equal((await attr(p)).ok,false);assert.equal(events.length,1);assert.equal(rows().length,1)});
await test('manual failed receipt append rolls back marker',async()=>{invoice();const p=payment();eventFail=true;await assert.rejects(attr(p),/CONTROLLED event failure/);assert.equal((await inv()).state,'ISSUED');assert.equal((await inv()).paymentEntryId,null)});
await test('native provider writer retains future receipt, does not mark paid',async()=>{invoice();assert.equal((await providerWrite({occurredAt:later})).ok,true);assert.equal(rows().length,1);assert.equal((await inv()).state,'ISSUED')});
await test('native provider writer retains actual mismatched amount without full invoice marker',async()=>{invoice();assert.equal((await providerWrite({amountCents:60})).ok,true);assert.equal(rows()[0].amount_cents,60);assert.equal((await inv()).state,'ISSUED')});
await test('native ordinary provider writer marks exact current whole amount, once',async()=>{invoice();assert.equal((await providerWrite()).ok,true);assert.equal((await inv()).state,'PAID');assert.equal((await providerWrite()).ok,true);assert.equal(rows().length,1)});
await test('provider duplicate reference collision wrong amount remains issued, no extra ledger credit',async()=>{invoice();payment({amount:70});const p=await pass();assert.equal((await inv()).state,'ISSUED');assert.equal(rows().length,1);assert.equal(p.paid.length,0)});
await test('provider duplicate reference collision wrong currency remains issued, no extra credit',async()=>{invoice();payment({currency:'EUR'});const p=await pass();assert.equal((await inv()).state,'ISSUED');assert.equal(rows().length,1);assert.equal(p.paid.length,0)});
await test('provider duplicate reference on wrong opening remains issued',async()=>{invoice();payment({opening:'different'});await pass();assert.equal((await inv()).state,'ISSUED');assert.equal(rows().length,1)});
await test('provider same reference future receipt never adopted early; later exact read adopts once',async()=>{invoice();const p=payment({occurred:later});reading.paidAt=later;assert.equal((await pass()).paid.length,0);assert.equal((await inv()).state,'ISSUED');assert.equal(rows().length,1);now=Date.parse(later);assert.equal((await pass()).paid.length,1);assert.equal((await inv()).paymentEntryId,p);assert.equal(rows().length,1)});
await test('provider same reference but contradictory explicit occurrence remains issued',async()=>{invoice();payment();reading.paidAt='2026-12-29T09:00:00.000Z';await pass();assert.equal((await inv()).state,'ISSUED');assert.equal(rows().length,1)});
await test('provider receipt already named by foreign opening invoice held',async()=>{invoice();const p=payment();invoice('other',{opening:'other',entry:p,state:'PAID'});await pass();assert.equal((await inv()).state,'ISSUED');assert.equal(rows().length,1)});
await test('provider reference already recorded under another invoice key stays held',async()=>{invoice();payment({key:'invoice-payment:other',actor:'BRAIN'});await pass();assert.equal((await inv()).state,'ISSUED');assert.equal(rows().length,1)});
await test('provider exact previously hand recorded receipt adopts once; no new payment',async()=>{invoice();const p=payment();assert.equal((await pass()).paid.length,1);assert.equal((await inv()).paymentEntryId,p);assert.equal(rows().length,1)});
await test('provider new future payment retained but not named; exact subsequent read adopted',async()=>{invoice();reading.paidAt=later;assert.equal((await pass()).paid.length,0);assert.equal(rows().length,1);assert.equal((await inv()).state,'ISSUED');now=Date.parse(later);assert.equal((await pass()).paid.length,1);assert.equal(rows().length,1)});
function brainCharge(){const p=payment({ref:'brain-ref',actor:'BRAIN',key:'brain-charge'});invoice('i',{state:'PAID',entry:p});ops=[{action:'ACCEPT_PAYMENT',operation:{state:'SUCCEEDED',resultRef:'brain-ref'}}]}
await test('second provider reference wrong amount never opens refund request',async()=>{brainCharge();payment({amount:60});await pass();assert(!needs.includes('invoice-paid-twice:i'));assert.equal(rows().length,2)});
await test('second future provider receipt is retained but refund request waits',async()=>{brainCharge();reading.paidAt=later;await pass();assert(!needs.includes('invoice-paid-twice:i'));assert.equal(rows().length,2);now=Date.parse(later);await pass();assert(needs.includes('invoice-paid-twice:i'));assert.equal(rows().length,2)});
await test('second exact current provider receipt opens one refund reconciliation need',async()=>{brainCharge();payment({actor:'PERSON'});await pass();assert(needs.includes('invoice-paid-twice:i'));assert.equal(rows().length,2)});
await test('legacy invalid PAID marker cannot proceed to settlement',async()=>{const p=payment({amount:70});invoice('i',{state:'PAID',entry:p});reading.balance={status:'available',amountCents:60,currency:'USD',id:'balance',feeCents:0,availableOn:early};await pass();assert.equal((await inv()).state,'PAID');assert.equal(rows('SETTLEMENT').length,0)});
await test('legacy wrong amount invoice marker holds current decision',async()=>{const p=payment({amount:70});invoice('i',{state:'PAID',entry:p});assert.equal((await receipt()).receiptPending,true)});
await test('legacy two invoices naming same ledger receipt hold',async()=>{const p=payment();invoice('i',{state:'PAID',entry:p});invoice('other',{state:'PAID',entry:p});assert.equal((await receipt()).receiptPending,true)});
await test('legacy exact marker admits normally',async()=>{const p=payment();invoice('i',{state:'PAID',entry:p});assert.equal((await receipt()).receiptPending,false)});
const failed=cases.filter(x=>!x.pass).length;console.log(JSON.stringify({kind:'CONTROLLED_NATIVE_SQLITE_RECEIPT_ADMISSION',sources:Object.fromEntries(Object.entries(s).map(([k,v])=>[k,sha(v)])),passed:cases.length-failed,total:cases.length,failed,cases},null,2));if(mode==='green'&&failed)process.exitCode=1;
