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
let testRefund=0;
const receiptTime="2026-12-29T10:00:00.000Z";
const refundTime="2026-12-29T13:00:00.000Z";
Object.assign(deps,{
  serializeCash:async(p,c,fn)=>fn(),getOpportunity:async id=>openCards.get(id),
  entriesOfKinds:async()=>[{id:'control',kind:'CUSTOMER_PAYMENT',amountCents:120,occurredAt:receiptTime,createdAt:receiptTime}, ...testRefund ? [{id:'refund',kind:'REFUND',amountCents:testRefund,occurredAt:refundTime,createdAt:refundTime}] : []],
  scopedGoalMoneyTotals:async({opportunityIds})=>new Map(opportunityIds.map(id=>[id,{all:{CUSTOMER_PAYMENT:120,REFUND:testRefund}}])),
  dealPosition:async args=>({...await position(args),invoices:[],unattributedPayments:[],paymentState:'PAID',receiptPending:false,delivered:true,
    pnl:{currency:'USD',customerPaymentsCents:120,incrementalCostsCents:0,unpaidCommitmentsCents:0,refundsCents:testRefund,contributionCents:120-testRefund}})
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
const fresh=()=>{db.exec('DELETE FROM cash_events; DELETE FROM cash_outcomes; DELETE FROM cash_actions; DELETE FROM cash_observations; DELETE FROM cash_agreements');now='2026-12-29T10:00:00.000Z';descending=false;cards.clear();testRefund=0;};
async function nativeContact(o,occurrence='1',extra={}) {
 return (await api.recordAction({projectId:o.projectId,opportunityId:o.id,authorityId:'CONTROLLED',action:'CONTACT_BUYER',performedBy:'BRAIN',reference:'CONTROLLED_PROVIDER_RECEIPT',detail:'controlled',confirmedBy:'controlled',requestKey:'action:'+o.id+':CONTACT_BUYER:'+occurrence,...extra})).action;
}
async function intent(o,occurrence='1',scope={mechanism:o.mechanism,channel:o.reachableChannel},retry=0,override={}) {
 return api.recordCashEvent({projectId:o.projectId,opportunityId:o.id,kind:'CASH_EFFECT_INTENT',actorRef:'BRAIN',summary:'controlled',detail:{action:'CONTACT_BUYER',occurrence,retry,correlationId:api.effectCorrelation(o.id,'CONTACT_BUYER',occurrence,retry),contactScope:scope},...override});
}

for (const established of [false,true]) {
 fresh();
 const o=op('revision-cutoff-'+established);
 const changed={...o,state:'COLLECTED'};
 cards.set(o.id,changed);
 if(established) {
   await intent(o,'1'); const a=await nativeContact(o,'1'); await obs(o,a);
   now='2026-12-29T10:01:00.000Z'; await agreement(o);
   await api.recordOutcomes(changed,'USD');
 } else {
   await outcome(o,{id:'COLLECTED'},'REALIZED_CONTRIBUTION','','p',{valueCents:120,currency:'USD',valueText:null});
 }
 const raw0=snap(); const first=row(await lessons(),'service','email');
 test('initial '+established,()=>{exact([first?.completed??0,first?.realizedContributionCents??0,first?.economicReadingHeld],[established?1:0,established?120:0,!established]);assert.equal(snap(),raw0)});
 now='2026-12-29T11:00:00.000Z';
 const later=established?op(o.id,'retail','direct'):o;
 await intent(later,'2'); const b=await nativeContact(later,'2'); await obs(later,b);
 now='2026-12-29T12:00:00.000Z'; await agreement(later);
 const raw1=snap();
 const r=row(await lessons(),'service','email');
 // Changed position must hold its previous material reading until the ordinary writer reconciles; no immediate recredit by later agreement.
 test('later acceptance '+established,()=>{exact([r?.completed??0,r?.realizedContributionCents??0,r?.economicReadingHeld],[0,0,true]);assert.equal(snap(),raw1)});
 // New actual refund yields a fresh revision without moving the acquisition cutoff.
 now=refundTime; testRefund=40;
 await api.recordOutcomes(changed,'USD');
 const raw2=snap(), after=row(await lessons(),'service','email');
 test('refund/new snapshot '+established,()=>{exact([after?.completed??0,after?.realizedContributionCents??0,after?.economicReadingHeld],[established?1:0,established?80:0,!established]);
   const rows=JSON.parse(raw2); assert.equal(rows.filter(v=>v.kind==='REALIZED_CONTRIBUTION').length,2);
   assert.equal(rows.filter(v=>v.kind==='REALIZED_CONTRIBUTION').at(-1).value_cents,80);
   assert.deepEqual(rows.filter(v=>JSON.parse(raw0).some(w=>w.id===v.id)),JSON.parse(raw0)); assert.equal(snap(),raw2)});
 const written=await api.recordOutcomes(changed,'USD');
 test('repeat '+established,()=>{assert.equal(written,0);assert.equal(snap(),raw2)});
}
const failed=cases.filter(c=>!c.pass).length;
console.log(JSON.stringify({kind:'CONTROLLED_NATIVE_SQLITE_TERMINAL_REVISION_CUTOFF_CHALLENGE',head:'c0ed3375c692a49960a612f70ea861bd5a81017f',sources:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,sha(v)])),actualMarketEvidence:false,passed:cases.length-failed,failed,total:cases.length,cases,details},null,2));
if(failed)process.exitCode=1;
