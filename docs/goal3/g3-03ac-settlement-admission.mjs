/** Controlled native settlement admission replay. SQLite 108/109 actual SQL; all provider readings are fixtures. No external effect. */
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import crypto,{createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2],mode=process.argv[3]||'green',read=p=>readFileSync(resolve(root,p),'utf8');
const files={ledger:'server/repos/cashLedger.ts',invoices:'server/repos/cashInvoices.ts',opportunities:'server/services/cash/opportunities.ts',invoicing:'server/services/cash/invoicing.ts',position:'server/services/cash/journey/position.ts',money:'server/services/cash/money.ts'};
const s=Object.fromEntries(Object.entries(files).map(([k,v])=>[k,read(v)]));
const strip=x=>stripTypeScriptTypes(x,{mode:'transform'}),sha=x=>createHash('sha1').update('blob '+Buffer.byteLength(x)+'\0'+x).digest('hex');
for(const x of Object.values(s))strip(x);
const between=(x,a,b)=>{const i=x.indexOf(a),j=x.indexOf(b,i);assert(i>=0&&j>i,a);return x.slice(i,j)};
const source=[s.ledger.slice(s.ledger.indexOf('export function ledgerNow')),s.invoices.slice(s.invoices.indexOf('function map(')),
between(s.money,'export function checkMoneyEntry','/**\n * The worked illustration'),
between(s.opportunities,'export function refuse','export function isMechanism'),
between(s.opportunities,'export async function recordMoneyEvent','/**\n * The spend happened'),
s.opportunities.slice(s.opportunities.indexOf('export async function attributePayment')),
between(s.invoicing,'async function holdWithReason','/** The same need'),
between(s.invoicing,'export function emptyInvoicingPass','/** One project'),
between(s.position,'export function agreementLedgerKey','/**\n * Live agreements'),
between(s.position,'export async function owedBackReading','const num =')].join('\n').replace(/^export /gm,'');
const code=strip(source)+'\nreturn {attributePayment,recordMoneyEvent,paymentPass,emptyInvoicingPass,owedBackWithReceipts,getInvoice,getMoneyEntry,unattributedPersonPayments};';
let db,api,seq,now,reading,events,needs,transactions,eventFail,depth,ops,unresolved;
const early='2026-12-29T08:00:00.000Z',first='2026-12-29T10:00:00.000Z',later='2026-12-29T12:00:00.000Z';
const getDb=()=>({all:async(q,p=[])=>db.prepare(q).all(...p),get:async(q,p=[])=>db.prepare(q).get(...p),run:async(q,p=[])=>({changes:Number(db.prepare(q).run(...p).changes)})});
const iso=()=>new Date(now).toISOString();
const deps={crypto,getDb,nowIso:iso,newId:p=>p+String(++seq).padStart(5,'0'),Date:class extends Date{constructor(...a){super(...(a.length?a:[now]))}static now(){return now}},
BRAIN:'BRAIN',PAYMENT_READ_INTERVAL_MS:300000,COMMERCIAL_EFFECTS:{ACCEPT_PAYMENT:{namespace:{name:'accept'}}},PAYMENT_LINK_NAMESPACE:{name:'link'},
getCashMode:async()=>({currency:'USD'}),getOperation:async()=>null,getOpportunity:async id=>({id,projectId:'p',state:'EXECUTING'}),checkCommercialAuthority:async()=>({ok:true}),actionContext:x=>x,
agreementsFor:async()=>[],fulfillmentsForOpportunity:async()=>[],commercialOperationsFor:async()=>ops,needForKey:async()=>null,unresolvedRefundCents:async()=>unresolved,
voidUncoveredDrafts:async()=>[],raiseNeed:async n=>{needs.push(n.requestKey);return {ok:true}},recordCashEvent:async e=>{if(eventFail)throw Error('CONTROLLED event failure');events.push(e.kind)},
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
const settle=(extra={})=>api.recordMoneyEvent({projectId:'p',opportunityId:'o',kind:'SETTLEMENT',amountCents:100,currency:'USD',verifiedReference:'balance',occurredAt:first,idempotencyKey:'settle',actorRef:'PERSON',...extra});
await test('unallocated settlement without paid money is refused',async()=>{assert.equal((await settle({opportunityId:null})).ok,false);assert.equal(rows('SETTLEMENT').length,0)});
await test('unallocated scope cannot use paid money from named opening',async()=>{payment();assert.equal((await settle({opportunityId:null})).ok,false)});
await test('unallocated paid money permits exact settlement, once',async()=>{payment({opening:null});assert.equal((await settle({opportunityId:null})).ok,true);assert.equal((await settle({opportunityId:null})).ok,true);assert.equal(rows('SETTLEMENT').length,1)});
await test('unallocated refund without matching payment is refused',async()=>{payment();assert.equal((await settle({opportunityId:null,kind:'REFUND'})).ok,false)});
await test('unallocated valid refund stays available',async()=>{payment({opening:null});assert.equal((await settle({opportunityId:null,kind:'REFUND'})).ok,true)});
await test('future payment occurrence cannot fund current settlement',async()=>{payment({occurred:later});assert.equal((await settle()).ok,false);now=Date.parse(later);assert.equal((await settle({occurredAt:later})).ok,true)});
await test('late-known payment cannot fund present settlement',async()=>{payment({known:later});assert.equal((await settle()).ok,false);now=Date.parse(later);assert.equal((await settle({occurredAt:later})).ok,true)});
await test('backdated settlement before payment occurrence refused',async()=>{payment({occurred:first});assert.equal((await settle({occurredAt:early})).ok,false)});
await test('future availability not counted as settled now',async()=>{payment();assert.equal((await settle({fundsAvailableAt:later})).ok,false)});
await test('future settlement occurrence not a current cash fact',async()=>{payment();assert.equal((await settle({occurredAt:later})).ok,false)});
await test('untraceable positive receipt does not fund settlement',async()=>{payment({ref:null});assert.equal((await settle()).ok,false)});
await test('same balance reference under another key cannot double credit',async()=>{payment({amount:200});assert.equal((await settle()).ok,true);assert.equal((await settle({idempotencyKey:'other',verifiedReference:' balance '})).ok,false);assert.equal(rows('SETTLEMENT').length,1)});
await test('same balance reference cannot double credit across openings',async()=>{payment();payment({opening:'other',ref:'other-charge'});assert.equal((await settle()).ok,true);assert.equal((await settle({idempotencyKey:'other',opportunityId:'other'})).ok,false)});
await test('future recorded settlement reserves its amount',async()=>{payment({amount:200});payment({kind:'SETTLEMENT',ref:'prior-balance',occurred:later,amount:120});assert.equal((await settle()).ok,false)});
await test('pending refund reserves amount',async()=>{payment();unresolved=40;assert.equal((await settle({amountCents:61})).ok,false);assert.equal((await settle({amountCents:60})).ok,true)});
await test('recorded refund reserves even when future-dated',async()=>{payment();payment({kind:'REFUND',ref:'refund',occurred:later,amount:40});assert.equal((await settle({amountCents:61})).ok,false);assert.equal((await settle({amountCents:60})).ok,true)});
await test('exact partial settlement plus replay does not double count',async()=>{payment();assert.equal((await settle({amountCents:40})).ok,true);assert.equal((await settle({amountCents:40})).ok,true);assert.equal((await settle({amountCents:60,idempotencyKey:'other',verifiedReference:'balance2'})).ok,true);assert.equal(rows('SETTLEMENT').length,2)});
await test('wrong project, currency or opening payment excluded',async()=>{payment({project:'foreign'});payment({currency:'EUR'});payment({opening:'other'});assert.equal((await settle()).ok,false)});
await test('invalid known payment clock holds rather than credits',async()=>{payment({occurred:'2026-02-30T00:00:00Z'});assert.equal((await settle()).ok,false)});
await test('unsafe amount refused',async()=>{payment();assert.equal((await settle({amountCents:Number.MAX_SAFE_INTEGER+1})).ok,false)});
function paidInvoice(){const p=payment();invoice('i',{state:'PAID',entry:p});reading.balance={status:'available',amountCents:100,currency:'USD',id:'balance',feeCents:3,availableOn:early}}
await test('valid provider balance gross and fee recorded once',async()=>{paidInvoice();await pass();assert.equal((await inv()).state,'SETTLED');assert.equal(rows('SETTLEMENT')[0].amount_cents,100);assert.equal(rows('COST')[0].amount_cents,3)});
await test('provider amount mismatch held without cash credit',async()=>{paidInvoice();reading.balance.amountCents=60;await pass();assert.equal((await inv()).state,'PAID');assert.equal(rows('SETTLEMENT').length,0)});
await test('provider fee above gross held before credit',async()=>{paidInvoice();reading.balance.feeCents=110;await pass();assert.equal((await inv()).state,'PAID');assert.equal(rows('SETTLEMENT').length,0)});
await test('provider future availableOn held without current credit',async()=>{paidInvoice();reading.balance.availableOn=later;await pass();assert.equal((await inv()).state,'PAID');assert.equal(rows('SETTLEMENT').length,0)});
const failed=cases.filter(x=>!x.pass).length;console.log(JSON.stringify({kind:'CONTROLLED_NATIVE_SQLITE_SETTLEMENT_ADMISSION',sources:Object.fromEntries(Object.entries(s).map(([k,v])=>[k,sha(v)])),passed:cases.length-failed,total:cases.length,failed,cases},null,2));if(mode==='green'&&failed)process.exitCode=1;
