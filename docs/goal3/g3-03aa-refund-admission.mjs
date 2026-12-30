/** Controlled exact fresh refund authorization + locked manual refund gate against native SQLite.
 * The external refund settlement step is a no-effect double; no real money, provider or contact. */
import { DatabaseSync } from 'node:sqlite';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2]||'.',mode=process.argv[3]||'green';
const read=p=>readFileSync(resolve(root,p),'utf8');
const ledger=read('server/repos/cashLedger.ts'),position=read('server/services/cash/journey/position.ts'),fulfillment=read('server/services/cash/journey/fulfillment.ts'),opportunities=read('server/services/cash/opportunities.ts'),fulfillmentRepo=read('server/repos/cashFulfillment.ts');
const strip=s=>stripTypeScriptTypes(s,{mode:'transform'}),sha=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
for(const s of [ledger,position,fulfillment,opportunities,fulfillmentRepo])strip(s);
const between=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i,a);return s.slice(i,j)};
const lockStart='  const written = await serializeCash(input.projectId, input.currency, async () => {';
const lockEnd="    /*\n     * A payment on an agreed deal is never more than was agreed.";
const manual='async function manualGate(input,refundOnlyOwedBack=false){\n'+between(opportunities,lockStart,lockEnd)+'return {ok:true};\n}); return written; }';
const source=[ledger.slice(ledger.indexOf('export function ledgerNow')),
between(position,'export function agreementLedgerKey','/** Billed, or on its way'),
between(position,'async function entriesFor','export async function invoiceableAgreements'),
between(position,'export async function owedBackReading','/**\n * Money owed back across a project'),
between(fulfillment,'function digest','export function isFulfillmentKind'),
between(fulfillment,'function readRefunds','/** How many rejections'),
between(fulfillment,'export async function refundableCents',"/** The refund's effect operation").replace("        const { owedBackUnclaimedCents } = await import('./position.ts');",""),
between(fulfillmentRepo,'export async function unresolvedRefundCents','\n}\n')+'\n}',manual].join('\n').replace(/^export /gm,'');
let db,api,seq,now,agreement,inv,externalAttempts;
const actual='2026-12-29T08:00:00.000Z',first='2026-12-29T10:00:00.000Z',later='2026-12-29T12:00:00.000Z';
const getDb=()=>({all:async(q,p=[])=>db.prepare(q).all(...p)});
const fixture={id:'f',projectId:'p',opportunityId:'o',agreementId:'a'};
const events=()=>db.prepare("SELECT * FROM cash_fulfillment_events ORDER BY rowid").all().map(r=>({kind:r.kind,refundKey:r.refund_key,amountCents:r.amount_cents,detail:r.detail,createdAt:r.created_at,evidenceRef:r.evidence_ref}));
const event=(kind,key,cents,detail='reason')=>db.prepare("INSERT INTO cash_fulfillment_events(id,project_id,fulfillment_id,opportunity_id,kind,detail,amount_cents,refund_key,recorded_by,request_key,created_at) VALUES(?, 'p','f','o',?,?,?,?,?,'CONTROLLED',?)").run('e'+(++seq),kind,detail,cents,key,kind+':'+key,actual);
const deps={getDb,createHash,agreementsFor:async()=>[agreement],listInvoices:async()=>inv,fulfillmentsForOpportunity:async()=>[fixture],agreementInProject:async()=>agreement,fulfillmentForAgreement:async()=>fixture,getCashMode:async()=>({currency:'USD'}),serializeCash:async(p,c,f)=>f(),fulfillmentEvents:async()=>events(),recordFulfillmentEvent:async input=>{event(input.kind,input.refundKey,input.amountCents,input.detail);return {created:true}},recordCashEvent:async()=>{},settleRefund:async()=>{externalAttempts++},refuse:reason=>({ok:false,reason}),readObligation:async()=>({refunds:events().filter(x=>x.kind==='REFUND_AUTHORIZED').map(x=>({refundKey:x.refundKey,state:'PENDING'}))}),Date:class extends Date{constructor(...args){super(...(args.length?args:[now]))}static now(){return now}}};
const migration=read('server/db/migrations/109_cash_post_sale.sql');
const moneyTable=migration.match(/CREATE TABLE cash_money_entries_rebuilt \([\s\S]*?\n\);/)[0].replace('cash_money_entries_rebuilt','cash_money_entries');
function reset(state='AGREED'){db?.close();db=new DatabaseSync(':memory:');db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY);INSERT INTO projects VALUES('p');");db.exec(moneyTable);for(const t of ['cash_agreements','cash_fulfillments','cash_fulfillment_events'])db.exec(migration.match(new RegExp('CREATE TABLE IF NOT EXISTS '+t+' \\([\\s\\S]*?\\n\\);'))[0]);db.exec("INSERT INTO cash_agreements(id,project_id,opportunity_id,amount_cents,currency,deliverable,acceptance_condition,evidence_kind,evidence_ref,state,request_key,recorded_by,created_at,updated_at) VALUES('a','p','o',100,'USD','fixture','fixture','SIGNED_AGREEMENT','fixture','AGREED','a','CONTROLLED','"+actual+"','"+actual+"');INSERT INTO cash_fulfillments(id,project_id,opportunity_id,agreement_id,kind,performer,declared_by,created_at,updated_at) VALUES('f','p','o','a','PERSON','fixture','CONTROLLED','"+actual+"','"+actual+"');");seq=0;externalAttempts=0;now=Date.parse(first);agreement={id:'a',projectId:'p',opportunityId:'o',currency:'USD',state,amountCents:100,createdAt:actual};inv=[];api=Function(...Object.keys(deps),strip(source)+'\nreturn {refundableCents,authorizeRefund,manualGate,owedBackUnclaimedCents,digest,unresolvedRefundCents};')(...Object.values(deps));row('PIPELINE_AGREED',100,actual,actual,'o','agreement:a')}
const row=(kind,cents,occurred=actual,known=actual,opening='o',key=null)=>{const id='m'+String(++seq).padStart(6,'0');db.prepare('INSERT INTO cash_money_entries(id,project_id,opportunity_id,kind,amount_cents,currency,occurred_at,created_at,recorded_by,idempotency_key) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,'p',opening,kind,cents,'USD',occurred,known,'CONTROLLED',key);return id};
const auth=(amount=100,reason='reason')=>api.authorizeRefund({projectId:'p',agreementId:'a',amountCents:amount,reason,actorRef:'CONTROLLED'});
const manualRefund=(amount=100,extra={},owed=false)=>api.manualGate({projectId:'p',opportunityId:'o',idempotencyKey:'manual',currency:'USD',kind:'REFUND',amountCents:amount,...extra},owed);
const room=()=>api.refundableCents('p','o','USD');
const cases=[];async function test(name,f,state='AGREED'){reset(state);try{await f();cases.push({name,pass:true})}catch(e){cases.push({name,pass:false,error:e.message})}}
await test('future-only payment cannot authorize a fresh refund',async()=>{row('CUSTOMER_PAYMENT',100,later,actual);assert.equal((await room()).refundable,0);assert.equal((await auth()).ok,false);assert.equal(events().length,0);assert.equal(externalAttempts,0);now=Date.parse(later);assert.equal((await auth()).ok,true);assert.equal(events().length,1)});
await test('late-recorded payment cannot enable fresh refund early',async()=>{row('CUSTOMER_PAYMENT',100,actual,later);assert.equal((await auth()).ok,false);assert.equal(events().length,0)});
await test('existing future-dated refund claim and unknown operation still consume room',async()=>{row('CUSTOMER_PAYMENT',100);row('CUSTOMER_PAYMENT',100,later,actual);row('REFUND',70,later,actual);event('REFUND_AUTHORIZED','other',20);event('REFUND_UNKNOWN','other',20);assert.deepEqual(await room(),{paid:100,refunded:70,unresolved:20,refundable:10});assert.equal((await auth(11)).ok,false);assert.equal((await auth(10)).ok,true)});
await test('released agreement future payment cannot create owed-back authorization',async()=>{row('CUSTOMER_PAYMENT',100,later,actual);assert.equal(await api.owedBackUnclaimedCents({projectId:'p',opportunityId:'o',currency:'USD'}),0);assert.equal((await auth()).ok,false)},'RELEASED');
await test('released known payment reserved by future posted refund cannot be authorized twice',async()=>{row('CUSTOMER_PAYMENT',100);row('REFUND',100,later,actual);assert.equal((await auth()).ok,false);assert.equal(externalAttempts,0)},'RELEASED');
await test('ordinary known payment less confirmed and pending refund permits only remaining amount',async()=>{row('CUSTOMER_PAYMENT',100);row('REFUND',25);event('REFUND_AUTHORIZED','other',25);assert.equal((await auth(51)).ok,false);assert.equal((await auth(50)).ok,true)});
await test('idempotent previously confirmed authorization remains replay, even with excluded payment',async()=>{row('CUSTOMER_PAYMENT',100,later,actual);const key=api.digest('refund',100,'reason');event('REFUND_AUTHORIZED',key,100);event('REFUND_CONFIRMED',key,100);assert.equal((await auth()).ok,true);assert.equal(events().length,2);assert.equal(externalAttempts,0)});
await test('fresh manual refund with future payment fails closed; confirmed provider reconciliation remains recordable',async()=>{row('CUSTOMER_PAYMENT',100,later,actual);event('REFUND_AUTHORIZED','prior',100);assert.equal((await manualRefund(1)).ok,false);assert.equal((await manualRefund(100,{confirmsRefund:{fulfillmentId:'f',refundKey:'prior'}})).ok,true)});
await test('fresh manual refund cannot use future-only payment or future extra balance',async()=>{row('CUSTOMER_PAYMENT',50);row('CUSTOMER_PAYMENT',100,later,actual);assert.equal((await manualRefund(51)).ok,false);assert.equal((await manualRefund(50)).ok,true)});
await test('fresh manual owed-back cap refuses future named cash',async()=>{row('CUSTOMER_PAYMENT',100,later,actual);assert.equal((await manualRefund(100,{},true)).ok,false)},'RELEASED');
await test('existing ledger idempotency key is not re-authorized by fresh cap',async()=>{row('REFUND',100,later,actual,'o','manual');assert.equal((await manualRefund(100)).ok,true)});
await test('wrong opening excluded rather than financing refund',async()=>{row('CUSTOMER_PAYMENT',100,actual,actual,'other');assert.equal((await auth()).ok,false)});
const failed=cases.filter(x=>!x.pass).length;console.log(JSON.stringify({kind:'controlled_native_sqlite_refund_admission',sources:{ledger:sha(ledger),position:sha(position),fulfillment:sha(fulfillment),opportunities:sha(opportunities),fulfillmentRepo:sha(fulfillmentRepo)},passed:cases.length-failed,total:cases.length,failed,cases},null,2));if(mode==='green'&&failed)process.exitCode=1;
