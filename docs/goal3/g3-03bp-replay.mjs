/** Controlled native source slices, real local SQLite immutable row writes/reads; no provider, market or private evidence. */
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const [learningPath,domainPath,journeyPath,actionPath,effectsPath,cashModePath,outreachPath,performPath] = process.argv.slice(2);
const paths = {learning:learningPath,domain:domainPath,journey:journeyPath,actions:actionPath,effects:effectsPath,cashMode:cashModePath,outreach:outreachPath,perform:performPath};
const x=Object.fromEntries(Object.entries(paths).map(([k,p])=>[k,readFileSync(resolve(p),'utf8')]));
const sha=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
function slice(s,a,b){ const i=s.indexOf(a),j=s.indexOf(b,i);assert(i>=0&&j>i,a);return s.slice(i,j); }
const source=[
 slice(x.learning,'export const LESSON_MIN_SAMPLE','/**\n * How far to mark'),
 slice(x.domain,'type ContactMoment','/** An ambiguous reply'),
 slice(x.journey,'function mapObservation(','/* ------------------------------------------------------------------------- */\n/* Agreements'),
 slice(x.journey,'function mapAgreement(','/* ------------------------------------------------------------------------- */\n/* Outcomes'),
 slice(x.journey,'function mapOutcome(','/** Opportunities in a project'),
 slice(x.actions,'function mapAction(','/**\n * The contact a provider'),
 slice(x.effects,'export function effectCorrelation(','export interface CommercialOperation'),
 slice(x.effects,'export const EFFECT_INTENT_KIND','/** The first intent recorded'),
 slice(x.cashMode,'export async function recordCashEvent(','/** One immutable reading'),
 slice(x.cashMode,'function mapEvent(','export async function listCashEventsFor('),
 x.outreach.slice(x.outreach.indexOf('const EMAIL_IN_TEXT')),
 slice(x.perform,'export function offerVersion(','/* ------------------------------------------------------------------------- */'),
].join('\n').replace(/^export /gm,'');
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE cash_events(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,kind TEXT,actor_ref TEXT,summary TEXT,detail TEXT,created_at TEXT);CREATE TABLE cash_outcomes(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,kind TEXT,mechanism TEXT,channel TEXT,value_cents INTEGER,value_ms INTEGER,value_text TEXT,currency TEXT,basis TEXT,request_key TEXT,created_at TEXT,UNIQUE(project_id,request_key));
CREATE TABLE cash_actions(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,authority_id TEXT,action TEXT,performed_by TEXT,reference TEXT,detail TEXT,confirmed_by TEXT,request_key TEXT,created_at TEXT,UNIQUE(project_id,request_key));
CREATE TABLE cash_agreements(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,amount_cents INTEGER,currency TEXT,deliverable TEXT,acceptance_condition TEXT,evidence_kind TEXT,evidence_ref TEXT,observation_id TEXT,state TEXT,released_reason TEXT,released_by TEXT,released_at TEXT,request_key TEXT,recorded_by TEXT,created_at TEXT,updated_at TEXT,UNIQUE(project_id,request_key));
CREATE TABLE cash_observations(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,kind TEXT,source TEXT,channel TEXT,evidence_ref TEXT,amount_cents INTEGER,currency TEXT,note TEXT,observed_at TEXT,recorded_by TEXT,request_key TEXT,created_at TEXT,UNIQUE(project_id,request_key));`);
let now='2026-12-29T10:00:00.000Z',seq=1000,api,descending=false;
const dbAdapter={all:async(q,p=[])=>db.prepare(q).all(...p),get:async(q,p=[])=>db.prepare(q).get(...p),run:async(q,p=[])=>db.prepare(q).run(...p)};
const cards=new Map();
const deps={getOpportunity:async id=>cards.get(id)??null,createHash,getDb:()=>dbAdapter,newId:p=>p+(descending?100000-(++seq):++seq).toString().padStart(6,'0'),journeyNow:()=>now,nowIso:()=>now,cashNow:()=>now,toJson:JSON.stringify,parseJson:(raw,fallback)=>{try{return JSON.parse(raw)}catch{return fallback}},
s:v=>String(v),nn:v=>v==null?null:Number(v),ns:v=>v==null?null:String(v),
inReadScope:()=>false,dealPosition:async({opportunity})=>({agreements:await api.agreementsFor(opportunity.id),observations:await api.observationsFor(opportunity.id),obligations:[]}),
ADDRESS:/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/};
const openCards=cards;
const position=deps.dealPosition;
Object.assign(deps,{
  serializeCash:async(p,c,fn)=>fn(),getOpportunity:async id=>openCards.get(id),
  entriesOfKinds:async()=>[{id:'control',kind:'CUSTOMER_PAYMENT',amountCents:120,occurredAt:now,createdAt:now}],
  scopedGoalMoneyTotals:async({opportunityIds})=>new Map(opportunityIds.map(id=>[id,{all:{CUSTOMER_PAYMENT:120}}])),
  dealPosition:async args=>({...await position(args),invoices:[],unattributedPayments:[],paymentState:'PAID',receiptPending:false,delivered:true,
    pnl:{currency:'USD',customerPaymentsCents:120,incrementalCostsCents:0,unpaidCommitmentsCents:0,refundsCents:0,contributionCents:120}})
});

api=Function(...Object.keys(deps),stripTypeScriptTypes(source,{mode:'transform'})+'\nreturn {recordOutcomes,cashOutcomeLessons,insertOutcome,insertObservation,recordAction,actionsFor,observationsFor,outcomesFor,insertAgreement,agreementsFor,recordCashEvent,contactLearningScopes,effectCorrelation,composeBuyerMessage,offerVersion};')(...Object.values(deps));
const cases=[],details=[];
const test=(name,fn)=>{try{fn();cases.push({name,pass:true})}catch(e){cases.push({name,pass:false,error:e.message})}};
const op=(id,m='service',c='email')=>({id,projectId:'p',mechanism:m,reachableChannel:c,state:'EXECUTING',priceCents:null,currency:'USD'});
async function contact(o,projectId='p'){return (await api.recordAction({projectId,opportunityId:o.id,authorityId:'CONTROLLED',action:'CONTACT_BUYER',performedBy:'BRAIN',reference:null,detail:'controlled',confirmedBy:'controlled',requestKey:'contact:'+seq})).action;}
async function outcome(o,a,kind='CONTACT_RESULT',suffix='',projectId='p',extra={}){return api.insertOutcome({projectId,opportunityId:o.id,kind,mechanism:o.mechanism,channel:o.reachableChannel,valueText:'BUYER_SILENT',basis:'CONTROLLED historical row',requestKey:'outcome:'+o.id+':'+kind+':'+suffix+a.id,...extra});}
async function obs(o,a,label='BUYER_REPLIED',suffix=''){const mail='controlled'+seq+suffix;return api.insertObservation({projectId:'p',opportunityId:o.id,kind:label,source:'PROVIDER',channel:'controlled',evidenceRef:'instantly:email:'+mail+';contact='+encodeURIComponent(a.id),observedAt:now,recordedBy:'BRAIN',requestKey:'observation:instantly:'+mail+(label==='BUYER_REPLIED'?'':':'+label)});}
async function lessons(){return api.cashOutcomeLessons('p');}
async function agreement(o,extra={}){return (await api.insertAgreement({projectId:o.projectId,opportunityId:o.id,amountCents:120,currency:'USD',deliverable:'controlled',acceptanceCondition:'controlled',evidenceKind:'WRITTEN_ACCEPTANCE',evidenceRef:'controlled:written',recordedBy:'CONTROLLED',requestKey:'controlled:agreement:'+seq,...extra})).row;}
async function historicalAcceptance(o,a){ await api.insertOutcome({projectId:'p',opportunityId:o.id,kind:'ACCEPTED_PRICE',mechanism:o.mechanism,channel:o.reachableChannel,valueCents:a.amountCents,currency:a.currency,basis:'agreement '+a.id,requestKey:'outcome:'+o.id+':ACCEPTED_PRICE:'+a.id});await api.insertOutcome({projectId:'p',opportunityId:o.id,kind:'TIME_TO_AGREEMENT',mechanism:o.mechanism,channel:o.reachableChannel,valueMs:60000,basis:'old controlled time',requestKey:'outcome:'+o.id+':TIME_TO_AGREEMENT:'+a.id});}
const row=(l,mechanism,channel)=>l.find(v=>v.mechanism===mechanism&&v.channel===channel);
const stats=(l,m,c)=>{const r=row(l,m,c);return [r?.contacts??0,r?.answered??0,r?.contactScopeHeld??false,r?.medianAcceptedOverOfferedBp??null];};
const snap=()=>JSON.stringify(db.prepare('SELECT * FROM cash_outcomes ORDER BY id').all());
const exact=(r,a)=>assert.deepEqual(r,a);
const fresh=()=>{db.exec('DELETE FROM cash_events; DELETE FROM cash_outcomes; DELETE FROM cash_actions; DELETE FROM cash_observations; DELETE FROM cash_agreements');now='2026-12-29T10:00:00.000Z';descending=false;cards.clear();};
for (const variant of ['single','same','conflict','absent','unknown','mixed']) {
  fresh(); const o=op(variant),a=await contact(o);if(variant!=='absent') await outcome(o,a);
  const changed={...op(o.id,'retail','direct'),state:'COLLECTED'};openCards.set(o.id,changed);
  if(variant==='conflict')await outcome(changed,a,'CONTACT_RESULT','bad:');
  if(['unknown','same','mixed'].includes(variant)){
    const b=await contact(o);if(variant!=='unknown')await outcome(variant==='same'?o:changed,b);
  }
  await agreement(o);await api.recordOutcomes(changed,'USD');
  const before=snap(),l=await lessons(),money=JSON.parse(before).filter(v=>['REALIZED_CONTRIBUTION','REFUNDED','ACTUAL_COST'].includes(v.kind));
  const known=['single','same'].includes(variant);
  test(variant+' first terminal triplet',()=>{assert.equal(money.length,3); for(const r of money)exact([r.mechanism,r.channel],known?['service','email']:[null,null])});
  test(variant+' first terminal lesson',()=>{assert.equal(l.reduce((n,r)=>n+r.completed,0),known?1:0);assert.equal(row(l,'service','email')?.realizedContributionCents??0,known?120:0);assert.equal(row(l,'retail','direct')?.completed??0,0)});
  const count=await api.recordOutcomes(changed,'USD');test(variant+' idempotent',()=>{assert.equal(count,0);assert.equal(snap(),before)});
}
for(const withPrice of [false,true])for(const matching of [false,true]){
  fresh();const o=op('legacy'),a=await contact(o);await outcome(o,a);const ag=await agreement(o);if(withPrice)await historicalAcceptance(o,ag);
  const card=matching?o:op(o.id,'retail','direct');
  await outcome(card,{id:'COLLECTED'},'REALIZED_CONTRIBUTION','','p',{valueCents:120,currency:'USD',valueText:null});
  const before=snap(),l=await lessons(),r=row(l,card.mechanism,card.reachableChannel);
  test('legacy '+matching+' price '+withPrice,()=>{exact([r.completed,r.realizedContributionCents,r.economicReadingHeld],[matching?1:0,matching?120:0,!matching]);assert.equal(snap(),before)});
}

async function nativeContact(o,occurrence='1',extra={}) {
 return (await api.recordAction({projectId:o.projectId,opportunityId:o.id,authorityId:'CONTROLLED',action:'CONTACT_BUYER',performedBy:'BRAIN',reference:'CONTROLLED_PROVIDER_RECEIPT',detail:'controlled',confirmedBy:'controlled',requestKey:'action:'+o.id+':CONTACT_BUYER:'+occurrence,...extra})).action;
}
async function intent(o,occurrence='1',scope={mechanism:o.mechanism,channel:o.reachableChannel},retry=0,override={}) {
 return api.recordCashEvent({projectId:o.projectId,opportunityId:o.id,kind:'CASH_EFFECT_INTENT',actorRef:'BRAIN',summary:'controlled',detail:{action:'CONTACT_BUYER',occurrence,retry,correlationId:api.effectCorrelation(o.id,'CONTACT_BUYER',occurrence,retry),contactScope:scope},...override});
}
for (const conflict of [false,true]) {
 fresh();const old=op('native-first');await intent(old);
 now='2026-12-29T10:01:00.000Z';const a=await nativeContact(old);
 now='2026-12-29T11:00:00.000Z';await obs(old,a);await agreement(old);
 const changed={...op(old.id,'retail','direct'),state:'COLLECTED'};cards.set(old.id,changed);
 if(conflict)await outcome(changed,a,'CONTACT_RESULT','bad:');
 await api.recordOutcomes(changed,'USD');const pre=snap(),l=await lessons();
 const money=JSON.parse(pre).filter(v=>['REALIZED_CONTRIBUTION','REFUNDED','ACTUAL_COST'].includes(v.kind));
 test('native money '+conflict,()=>{assert.equal(money.length,3);for(const m of money)exact([m.mechanism,m.channel],conflict?[null,null]:['service','email'])});
 test('native lessons '+conflict,()=>{exact([l.reduce((n,r)=>n+r.completed,0),row(l,'service','email')?.realizedContributionCents??0],conflict?[0,0]:[1,120])});
 const count=await api.recordOutcomes(changed,'USD');test('native retry '+conflict,()=>{assert.equal(count,0);assert.equal(snap(),pre)});
}
for(const variant of ['missing','otherCurrency','noReceipt']){
 fresh();const old=op('native-'+variant);await intent(old);
 now='2026-12-29T10:01:00.000Z';const a=await nativeContact(old);
 now='2026-12-29T11:00:00.000Z';await obs(old,a);
 if(variant!=='missing')await agreement(old,variant==='otherCurrency'?{currency:'EUR'}:{evidenceRef:''});
 const changed={...op(old.id,'retail','direct'),state:'COLLECTED'};cards.set(old.id,changed);
 await api.recordOutcomes(changed,'USD');const pre=snap(),l=await lessons();
 const money=JSON.parse(pre).filter(v=>['REALIZED_CONTRIBUTION','REFUNDED','ACTUAL_COST'].includes(v.kind));
 test(variant+' raw unassigned',()=>{assert.equal(money.length,3);for(const m of money)exact([m.mechanism,m.channel],[null,null])});
 test(variant+' no false credit',()=>{exact([row(l,'retail','direct')?.completed??0,row(l,'retail','direct')?.realizedContributionCents??0],[0,0])});
 const count=await api.recordOutcomes(changed,'USD');test(variant+' retry',()=>{assert.equal(count,0);assert.equal(snap(),pre)});
 fresh();const prev=op('legacy-'+variant);await intent(prev);const act=await nativeContact(prev);await obs(prev,act);await outcome(prev,act);
 if(variant!=='missing')await agreement(prev,variant==='otherCurrency'?{currency:'EUR'}:{evidenceRef:''});
 await outcome(op(prev.id,'retail','direct'),{id:'COLLECTED'},'REALIZED_CONTRIBUTION','','p',{valueCents:120,currency:'USD',valueText:null});
 const frozen=snap(),rr=row(await lessons(),'retail','direct');
 test(variant+' hold legacy wrong scope',()=>{exact([rr.completed,rr.realizedContributionCents,rr.economicReadingHeld],[0,0,true]);assert.equal(snap(),frozen)});
}
for(const variant of ['later','future','earlier']){
 fresh();const o=op('clock-'+variant);
 if(variant==='later')await outcome(o,{id:'COLLECTED'},'REALIZED_CONTRIBUTION','','p',{valueCents:120,currency:'USD',valueText:null});
 now='2026-12-29T10:01:00.000Z';await intent(o);const a=await nativeContact(o);await obs(o,a);
 now='2026-12-29T10:02:00.000Z';await agreement(o);
 if(variant!=='later'){
   now=variant==='future'?'2026-12-29T10:01:30.000Z':'2026-12-29T10:03:00.000Z';
   const changed={...o,state:'COLLECTED'};cards.set(o.id,changed);await api.recordOutcomes(changed,'USD');
   const money=JSON.parse(snap()).filter(v=>v.kind==='REALIZED_CONTRIBUTION');
   test(variant+' writer time',()=>{exact(money.map(v=>v.channel),[variant==='earlier'?'email':null])});
 }
 const before=snap(),l=await lessons();
 test(variant+' reader time',()=>{exact(row(l,'service','email')?.realizedContributionCents??0,variant==='earlier'?120:0);assert.equal(snap(),before)});
}
const failed=cases.filter(c=>!c.pass).length;
console.log(JSON.stringify({kind:'CONTROLLED_NATIVE_SQLITE_TERMINAL_SCOPE',head:'c0ed3375c692a49960a612f70ea861bd5a81017f',sources:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,sha(v)])),actualMarketEvidence:false,passed:cases.length-failed,failed,total:cases.length,cases,details},null,2));
if(failed)process.exitCode=1;
