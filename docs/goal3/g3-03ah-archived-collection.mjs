import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
const [root,mode]=process.argv.slice(2);
const paths=['server/services/cash/journey/position.ts','server/services/cash/journey/view.ts','client/src/russell/CashJourney.tsx','server/repos/cashMode.ts'];
const [position,view,client,repo]=paths.map(p=>readFileSync(root+'/'+p,'utf8'));
const cut=(s,a,b)=>{let i=s.indexOf(a),j=s.indexOf(b,i);assert(i>=0&&j>i);return s.slice(i,j)};
const stage=cut(position,'  let stage: JourneyStage;','\n  return {');
const collectable=position.slice(position.indexOf('export function collectable')).replace(/^export /gm,'');
const next=cut(view,'export function nextFor','export async function journeyView').replace(/^export /gm,'');
const eventReader=cut(repo,'export async function cashEventsOfKind(','export async function listCashEventsFor').replace(/^export /gm,'');
const mapEvent=cut(repo,'function mapEvent(','export async function listCashEvents(');
const db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE cash_events(id TEXT,project_id TEXT, opportunity_id TEXT, kind TEXT, actor_ref TEXT,summary TEXT, detail TEXT,created_at TEXT)');
const append=db.prepare('INSERT INTO cash_events VALUES(?,?,?,?,?,?,?,?)');
const parsed=Function('getDb','parseJson','formatMoney',stripTypeScriptTypes(collectable+'\n'+next+'\n'+eventReader+'\n'+mapEvent+'\n'+
 'async function stageReading(position,asOf){const {pnl,delivered,receiptPending,paymentInFlight,paymentState,state}=position;const opportunity={state,id:"o",projectId:"p"};const fulfilling=false,paidNet=pnl.paidNetCents,invoiced=pnl.invoicedCents,agreedRevenue=pnl.agreedRevenueCents,responded=false,contacted=true;'+stage+'\nreturn stage;}',{mode:'transform'})+'\nreturn {stageReading,nextFor,collectable};')(()=>({all:async(s,args)=>db.prepare(s).all(...args)}),(s,f)=>s?JSON.parse(s):f,(n,c)=>c+' '+n);
const base={state:'ARCHIVED',pnl:{currency:'USD',agreedRevenueCents:100,creditedPaymentsCents:100,owedByBuyerCents:0,owedBackCents:0,unsettledCents:0,paidNetCents:100,invoicedCents:100,customerPaymentsCents:100,refundsCents:0,settledCashCents:100,unpaidCommitmentsCents:0,heldCommitmentsCents:0},delivered:true,receiptPending:false,paymentInFlight:false,paymentState:'SETTLED'};
const past=['e','p','o','CASH_COLLECTED','person','recorded','{}','2026-12-30T01:00:00.000Z'];
const zero=p=>{p.delivered=false;p.paymentState='NOTHING_OWED';for(const k of Object.keys(p.pnl))if(k.endsWith('Cents'))p.pnl[k]=0};
const refund=p=>{p.pnl.creditedPaymentsCents=50;p.pnl.paidNetCents=50;p.pnl.refundsCents=50;p.paymentState='PARTIALLY_PAID'};
const debt=p=>{p.pnl.owedBackCents=20};
const cases=[
 ['historical collected archive remains proved',()=>{},[past],'COMPLETE',false],
 ['archived valid collection independent of historical marker',()=>{},[],'COMPLETE',false],
 ['archived after historical collection + partial refund',refund,[past],'COLLECTION_RECONCILIATION',true],
 ['archived after collection + total refund',p=>{zero(p);p.pnl.customerPaymentsCents=100;p.pnl.refundsCents=100},[past],'COLLECTION_RECONCILIATION',true],
 ['archived after historical collection + delivery revocation',p=>p.delivered=false,[past],'COLLECTION_RECONCILIATION',true],
 ['archived after historical collection + overpayment owed',debt,[past],'COLLECTION_RECONCILIATION',true],
 ['archived after historical collection + unsettled',p=>{p.pnl.unsettledCents=30;p.paymentState='PAID_UNSETTLED'},[past],'COLLECTION_RECONCILIATION',true],
 ['archived after historical collection + uncertain receipt',p=>{p.receiptPending=true;p.paymentState='PAYMENT_PENDING'},[past],'COLLECTION_RECONCILIATION',true],
 ['archived after historical collection + uncertain effect',p=>{p.paymentInFlight=true;p.paymentState='PAYMENT_PENDING'},[past],'COLLECTION_RECONCILIATION',true],
 ['archived before any sale, no event',zero,[],'ENDED_WITHOUT_SALE',false],
 ['wrong-project event cannot assert prior collection',zero,[[past[0],'foreign',...past.slice(2)]],'ENDED_WITHOUT_SALE',false],
 ['wrong-opportunity event cannot assert prior collection',zero,[[...past.slice(0,2),'foreign',...past.slice(3)]],'ENDED_WITHOUT_SALE',false],
 ['unrelated archive event cannot assert prior collection',zero,[[...past.slice(0,3),'CASH_OPPORTUNITY_ARCHIVED',...past.slice(4)]],'ENDED_WITHOUT_SALE',false],
 ['future collection event beyond snapshot cannot assert history',zero,[[...past.slice(0,7),'2026-12-30T05:00:00.000Z']],'ENDED_WITHOUT_SALE',false],
 ['archived owed-back amount without collection event',debt,[],'ARCHIVED_RECONCILIATION',true],
 ['archived still owes fulfillment without collection event',p=>p.delivered=false,[],'ARCHIVED_RECONCILIATION',true],
 ['archived unsettled money without historical event',p=>{p.pnl.unsettledCents=30;p.paymentState='PAID_UNSETTLED'},[],'ARCHIVED_RECONCILIATION',true],
 ['archived never collected with unresolved receipt',p=>{zero(p);p.receiptPending=true},[],'ARCHIVED_RECONCILIATION',true],
 ['archived never collected with unpaid commitment',p=>{zero(p);p.pnl.unpaidCommitmentsCents=30},[],'ARCHIVED_RECONCILIATION',true],
 ['unchanged historical COLLECTED policy',p=>{p.state='COLLECTED';refund(p)},[],'COLLECTION_RECONCILIATION',true],
 ['DECLINED remains no sale and no effect',p=>{zero(p);p.state='DECLINED'},[past],'ENDED_WITHOUT_SALE',false],
 ['cost-only negative contribution does not invalidate collection',p=>{p.pnl.contributionCents=-100},[past],'COMPLETE',false]
];
const results=[];
for(const [label,mutate,events,expected,hold] of cases){
 db.exec('DELETE FROM cash_events');events.forEach(e=>append.run(...e));
 const p=structuredClone(base);mutate(p);const original=p.state;
 let actual=await parsed.stageReading(p,'2026-12-30T03:00:00.000Z');p.stage=actual;
 let steps=parsed.nextFor(p,undefined,p.state);
 for(const [name,verify] of [
 ['correct current stage',()=>assert.equal(actual,expected)],
 ['no automatic effect, current scoped reconciliation only',()=>{assert.equal(steps.length,hold?1:0);assert(steps.every(s=>s.owner==='PERSON'&&['COLLECT','PAYMENT_UNKNOWN'].includes(s.kind)));if(expected==='ARCHIVED_RECONCILIATION')assert(steps.every(s=>!/previously collected/i.test(s.step)))}],
 ['original lifecycle immutable',()=>assert.equal(p.state,original)]
 ]){try{verify();results.push({label,name,pass:true})}catch(e){results.push({label,name,pass:false,error:e.message})}}
}
for(const label of ['COLLECTION_RECONCILIATION','ARCHIVED_RECONCILIATION'])results.push({name:'explicit UI label '+label,pass:client.includes(label+": '")});
const failed=results.filter(r=>!r.pass).length;
console.log(JSON.stringify({classification:'CONTROLLED exact native source stage/next, SQLite scoped event query; no actual new market outcome',sources:Object.fromEntries(paths.map((p,i)=>{let s=[position,view,client,repo][i];return[p,createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex')]})),passed:results.length-failed,total:results.length,failed,results},null,2));
if(mode==='green'&&failed||mode==='red'&&!failed)process.exitCode=1;
