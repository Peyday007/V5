import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const [root,mode]=process.argv.slice(2);
const read=p=>readFileSync(root+'/'+p,'utf8');
const paths=['server/services/cash/journey/position.ts','server/services/cash/journey/view.ts','client/src/russell/CashJourney.tsx'];
const [position,view,client]=paths.map(read);
const cut=(s,a,b)=>{let i=s.indexOf(a),j=s.indexOf(b,i);assert(i>=0&&j>i);return s.slice(i,j)};
const stage=cut(position,'  let stage: JourneyStage;','\n  return {');
const collectable=position.slice(position.indexOf('export function collectable')).replace(/^export /gm,'');
const next=cut(view,'export function nextFor','export async function journeyView').replace(/^export /gm,'');
const scoped=Function('formatMoney',stripTypeScriptTypes(collectable+'\n'+next+'\n'+
 'function stageReading(position){const {pnl,delivered,receiptPending,paymentInFlight,paymentState,state}=position;const opportunity={state};const fulfilling=false,paidNet=pnl.paidNetCents,invoiced=pnl.invoicedCents,agreedRevenue=pnl.agreedRevenueCents,responded=false,contacted=true;'+stage+'\nreturn stage;}',{mode:'transform'})+'\nreturn {stageReading,nextFor,collectable};')((n,c)=>c+' '+n);
const base={state:'COLLECTED',pnl:{currency:'USD',agreedRevenueCents:100,creditedPaymentsCents:100,owedByBuyerCents:0,owedBackCents:0,unsettledCents:0,paidNetCents:100,invoicedCents:100},delivered:true,receiptPending:false,paymentInFlight:false,paymentState:'SETTLED'};
const results=[];
for(const [label,mutate,shouldHold] of [
 ['verified collected no reversal',()=>{},false],
 ['late refund reverses paid amount',p=>{p.pnl.creditedPaymentsCents=50;p.pnl.paidNetCents=50;p.paymentState='PARTIALLY_PAID'},true],
 ['supplier/delivery acceptance revoked',p=>{p.delivered=false},true],
 ['duplicate payment owed back',p=>{p.pnl.owedBackCents=20},true],
 ['settlement reversal unpaid cash',p=>{p.pnl.unsettledCents=50;p.paymentState='PAID_UNSETTLED'},true],
 ['unresolved receipt',p=>{p.receiptPending=true;p.paymentState='PAYMENT_PENDING'},true],
 ['payment in flight unknown',p=>{p.paymentInFlight=true;p.paymentState='PAYMENT_PENDING'},true],
 ['agreement released',p=>{p.pnl.agreedRevenueCents=0},true],
 ['billed remains owed',p=>{p.pnl.owedByBuyerCents=40},true],
 ['economics changed but paid/delivered true',p=>{p.pnl.incrementalCostsCents=200;p.pnl.contributionCents=-100},false],
]){
 const p=structuredClone(base);mutate(p);
 const stage=scoped.stageReading(p),steps=scoped.nextFor(p,undefined,p.state),proof=scoped.collectable(p);
 for(const [name,assertion] of [
 ['expected current collection predicate',()=>assert.equal(proof.ok,!shouldHold)],
 ['current stage preserves history and reflects reversal',()=>{assert.equal(stage,shouldHold?'COLLECTION_RECONCILIATION':'COMPLETE');assert.equal(p.state,'COLLECTED')}],
 ['safe next step only, never auto repeat',()=>{assert.equal(steps.length,shouldHold?1:0);assert(steps.every(s=>s.owner==='PERSON'&&['COLLECT','PAYMENT_UNKNOWN'].includes(s.kind)))}]
 ]){try{assertion();results.push({label,name,pass:true})}catch(e){results.push({label,name,pass:false,error:e.message})}}
}
try{assert(client.includes("COLLECTION_RECONCILIATION: 'Previously collected"));results.push({name:'readback UI explicit label',pass:true})}catch(e){results.push({name:'readback UI explicit label',pass:false,error:e.message})}
const failed=results.filter(r=>!r.pass).length;
console.log(JSON.stringify({classification:'CONTROLLED native source stage/next/collection predicate; not actual market outcome',sources:Object.fromEntries(paths.map((p,i)=>{const s=[position,view,client][i];return[p,createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex')]})),passed:results.length-failed,total:results.length,failed,results},null,2));
if(mode==='green'&&failed||mode==='red'&&!failed)process.exitCode=1;
