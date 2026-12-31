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
{
 fresh();const o=op('late'),a=await contact(o);await outcome(o,a);
 now='2026-12-29T12:00:00.000Z';await obs(o,a);
 const changed=op(o.id,'service','direct'),written=await api.recordOutcomes(changed,'USD'),pre=snap(),l=await lessons();
 details.push({case:'late source and changed channel',written,lessons:l});
 test('late reply correction preserves old receipt',()=>{assert.equal(written,1);assert.equal(JSON.parse(pre).length,2)});
 test('late immutable old channel keeps valid contact and reply',()=>exact(stats(l,'service','email'),[1,1,false,null]));
 test('new mutable channel receives no unproved reply count',()=>assert.equal(row(l,'service','direct'),undefined));
 const repeated=await api.recordOutcomes(changed,'USD'),l2=await lessons();
 test('same receipt replay and lesson idempotent',()=>{assert.equal(repeated,0);assert.equal(snap(),pre);assert.deepEqual(l2,l)});
 test('reading hold preserves immutable historic rows',()=>assert.equal(snap(),pre));
}
{
 fresh();const o=op('same'),a=await contact(o);await outcome(o,a);
 now='2026-12-29T12:00:00.000Z';await obs(o,a);await api.recordOutcomes(o,'USD');
 let l=await lessons(),pre=snap();
 test('same-scope late response corrects old silence: one action/sample',()=>exact(stats(l,'service','email'),[1,1,false,null]));
 await api.recordOutcomes(op('same','unrelated','direct'),'USD');l=await lessons();
 test('card edit alone cannot rewrite immutable contact scope',()=>{exact(stats(l,'service','email'),[1,1,false,null]);assert.equal(l.length,1);assert.equal(snap(),pre)});
 await obs(o,a,'CONTACT_UNDELIVERABLE');await api.recordOutcomes(o,'USD');l=await lessons();
 test('same-scope conflicting response/delivery failure holds answer',()=>exact(stats(l,'service','email'),[1,0,false,null]));
}
{
 fresh();descending=true;const o=op('tie'),a=await contact(o);await obs(o,a);await outcome(o,a);await api.recordOutcomes(o,'USD');
 const changed=op('tie','retail','direct');await obs(o,a);await outcome(changed,a,'CONTACT_RESULT','legacy-conflict:');
 const l=await lessons();
 test('same time opposite IDs do not break attribution tie',()=>{exact(stats(l,'service','email'),[0,0,true,null]);exact(stats(l,'retail','direct'),[0,0,true,null])});
 const verified=op('verified'),b=await contact(verified);await obs(verified,b);await outcome(verified,b);await api.recordOutcomes(verified,'USD');
 const l2=await lessons();test('valid unrelated contact survives in held group',()=>exact(stats(l2,'service','email'),[1,1,true,null]));
 const foreign=await contact(verified,'foreign');await outcome(verified,foreign,'CONTACT_RESULT','bad:');await outcome(op('verified','retail','direct'),b,'CONTACT_RESULT','foreign:','foreign');
 const l3=await lessons();test('foreign action and outcome cannot poison scope',()=>{exact(stats(l3,'service','email'),[1,1,true,null]);exact(stats(l3,'retail','direct'),[0,0,true,null])});
}
{
 fresh();const o=op('offer'),a=await contact(o);await obs(o,a);await api.recordOutcomes(o,'USD');
 await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 await agreement(o);await api.recordOutcomes(o,'USD');
 const initial=await lessons();test('same-scope historical price ratio and contact preserved',()=>exact(stats(initial,'service','email'),[1,1,false,12000]));
 await obs(o,a);await outcome(op('offer','service','direct'),a,'CONTACT_RESULT','legacy-conflict:');const l=await lessons();
 test('held contact cannot supply scoped offered-price statistic',()=>{exact(stats(l,'service','email'),[0,0,true,null]);exact(stats(l,'service','direct'),[0,0,true,null]);assert.equal(row(l,'service','email').agreements,0)});
}
{
 fresh();const o=op('multi'),a=await contact(o);await obs(o,a);await outcome(o,a);await api.recordOutcomes(o,'USD');
 now='2026-12-29T12:00:00.000Z';const b=await contact(o);await obs(o,b);
 await outcome(op('multi','service','direct'),b,'CONTACT_RESULT','historical:');const l=await lessons();
 test('different contact IDs in one opening may have distinct scopes',()=>{exact(stats(l,'service','email'),[1,1,false,null]);exact(stats(l,'service','direct'),[1,1,false,null])});
}
{
 fresh();const o=op('held-acceptance'),a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 const bad=await agreement(o,{evidenceKind:'PROVIDER_RECORD',evidenceRef:'instantly:email:controlled:i_status:1'});
 await api.recordOutcomes(o,'USD');let l=await lessons();
 test('status-only agreement cannot create acceptance or elapsed-time learning',()=>{assert.equal(row(l,'service','email').agreements,0);assert.equal(row(l,'service','email').medianAcceptedOverOfferedBp,null);assert.equal(row(l,'service','email').medianTimeToAgreementMs,null);});
 await historicalAcceptance(o,bad);const pre=snap();l=await lessons();
 test('legacy status-only acceptance row is retained but cannot count or price a purchase',()=>{const r=row(l,'service','email');assert.deepEqual([r.agreements,r.medianAcceptedOverOfferedBp,r.medianTimeToAgreementMs,r.agreementReadingHeld],[0,null,null,true]);assert.equal(snap(),pre);});
}
{
 fresh(); const o=op('mismatch'),a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 const counter=(await api.insertObservation({projectId:'p',opportunityId:o.id,kind:'BUYER_COUNTERED',source:'PERSON',amountCents:80,currency:'USD',evidenceRef:'controlled:counter',observedAt:now,recordedBy:'CONTROLLED',requestKey:'counter'})).row;
 const bad=await agreement(o,{observationId:counter.id});await historicalAcceptance(o,bad);
 const good=await agreement(o,{amountCents:110,requestKey:'control:good'});await api.recordOutcomes(o,'USD');
 const l=await lessons();test('counter mismatch held but genuine written agreement retained',()=>{const r=row(l,'service','email');assert.deepEqual([r.agreements,r.medianAcceptedOverOfferedBp,r.agreementReadingHeld],[1,11000,true]);});
 db.prepare("UPDATE cash_agreements SET state='RELEASED' WHERE id=?").run(good.id);
 const after=await lessons();test('release does not retrospectively deny genuine acceptance',()=>assert.equal(row(after,'service','email').agreements,1));
}
{
 fresh(); const o=op('ambiguous-offers'),a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 now='2026-12-29T11:00:00.000Z';const b=await contact(o);await outcome(o,b,'OFFERED_PRICE','','p',{valueCents:200,currency:'USD',valueText:null});
 now='2026-12-29T12:00:00.000Z';await agreement(o);await api.recordOutcomes(o,'USD');
 const r=row(await lessons(),'service','email');
 test('unlinked agreement after two distinct offers cannot select arbitrary price or first contact timing',()=>assert.deepEqual([r.agreements,r.medianAcceptedOverOfferedBp,r.medianTimeToAgreementMs],[1,null,null]));
}
{
 fresh();const o=op('wrong-currency'),a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'EUR',valueText:null});
 now='2026-12-29T11:00:00.000Z';await agreement(o);await api.recordOutcomes(o,'USD');
 const r=row(await lessons(),'service','email');
 test('agreement and offer different currencies cannot produce price ratio',()=>assert.deepEqual([r.agreements,r.medianAcceptedOverOfferedBp,r.medianTimeToAgreementMs],[1,null,3600000]));
}
{
 fresh();const o=op('linked-earlier'),a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 now='2026-12-29T10:30:00.000Z';const accepted=(await api.insertObservation({projectId:'p',opportunityId:o.id,kind:'BUYER_ACCEPTED',source:'PERSON',evidenceRef:'controlled:accepted',observedAt:now,recordedBy:'CONTROLLED',requestKey:'accepted'})).row;
 now='2026-12-29T11:00:00.000Z';const b=await contact(o);await outcome(o,b,'OFFERED_PRICE','','p',{valueCents:200,currency:'USD',valueText:null});
 now='2026-12-29T12:00:00.000Z';await agreement(o,{observationId:accepted.id});await api.recordOutcomes(o,'USD');
 const r=row(await lessons(),'service','email');
 test('linked acceptance before follow-up reuses exact earlier offered price',()=>assert.deepEqual([r.agreements,r.medianAcceptedOverOfferedBp,r.medianTimeToAgreementMs],[1,12000,7200000]));
}
{
 fresh();const o=op('agreement-before-contact');await agreement(o);
 now='2026-12-29T11:00:00.000Z';const a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});await api.recordOutcomes(o,'USD');
 const r=row(await lessons(),'service','email');
 test('later contact cannot scope earlier accepted terms and duration is not clamped to zero',()=>assert.deepEqual([r.agreements,r.medianAcceptedOverOfferedBp,r.medianTimeToAgreementMs],[0,null,null]));
}

{
 fresh();const o=op('explicit-accepted-mismatch'),a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 now='2026-12-29T11:00:00.000Z';const accepted=(await api.insertObservation({projectId:'p',opportunityId:o.id,kind:'BUYER_ACCEPTED',source:'PERSON',amountCents:85,currency:'USD',evidenceRef:'controlled:written-85',observedAt:now,recordedBy:'CONTROLLED',requestKey:'accepted'})).row;
 const bad=await agreement(o,{amountCents:120,observationId:accepted.id});await api.recordOutcomes(o,'USD');
 let l=await lessons();test('explicit acceptance amount disagreement cannot create learned agreement',()=>assert.equal(row(l,'service','email').agreements,0));
 await historicalAcceptance(o,bad);const pre=snap();l=await lessons();
 test('legacy contradictory accepted-price history held without deletion',()=>{assert.deepEqual([row(l,'service','email').agreements,row(l,'service','email').agreementReadingHeld],[0,true]);assert.equal(snap(),pre)});
}
{
 fresh();const o=op('explicit-accepted-currency'),a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 now='2026-12-29T11:00:00.000Z';const accepted=(await api.insertObservation({projectId:'p',opportunityId:o.id,kind:'BUYER_ACCEPTED',source:'PERSON',amountCents:120,currency:'EUR',evidenceRef:'controlled:written-EUR',observedAt:now,recordedBy:'CONTROLLED',requestKey:'accepted'})).row;
 const bad=await agreement(o,{observationId:accepted.id});await historicalAcceptance(o,bad);await api.recordOutcomes(o,'USD');
 const r=row(await lessons(),'service','email');test('explicit accepted currency mismatch cannot count or price agreement',()=>assert.deepEqual([r.agreements,r.medianAcceptedOverOfferedBp,r.agreementReadingHeld],[0,null,true]));
}
{
 fresh();const o=op('future-accepted'),a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 const accepted=(await api.insertObservation({projectId:'p',opportunityId:o.id,kind:'BUYER_ACCEPTED',source:'PERSON',amountCents:120,currency:'USD',evidenceRef:'controlled:future-written',observedAt:'2026-12-29T12:00:00.000Z',recordedBy:'CONTROLLED',requestKey:'accepted'})).row;
 now='2026-12-29T11:00:00.000Z';const bad=await agreement(o,{observationId:accepted.id});await historicalAcceptance(o,bad);await api.recordOutcomes(o,'USD');
 const r=row(await lessons(),'service','email');test('later observation cannot establish earlier agreement acceptance',()=>assert.deepEqual([r.agreements,r.medianTimeToAgreementMs,r.agreementReadingHeld],[0,null,true]));
}
{
 fresh();const o=op('late-arrived-valid-acceptance'),a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 now='2026-12-29T12:00:00.000Z';const accepted=(await api.insertObservation({projectId:'p',opportunityId:o.id,kind:'BUYER_ACCEPTED',source:'PERSON',amountCents:120,currency:'USD',evidenceRef:'controlled:written-120',observedAt:'2026-12-29T11:00:00.000Z',recordedBy:'CONTROLLED',requestKey:'accepted'})).row;
 const verified=await agreement(o,{observationId:accepted.id});await api.recordOutcomes(o,'USD');
 const r=row(await lessons(),'service','email');test('valid delayed receipt matches independent observed chronology and terms',()=>assert.deepEqual([r.agreements,r.medianAcceptedOverOfferedBp,r.medianTimeToAgreementMs],[1,12000,7200000]));
 const pre=snap();test('valid delayed receipt remains idempotent',()=>assert.equal(JSON.parse(pre).filter(x=>x.kind==='ACCEPTED_PRICE').length,1));
}
{
 fresh();const o=op('accepted-invalid-time'),a=await contact(o);await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 const accepted=(await api.insertObservation({projectId:'p',opportunityId:o.id,kind:'BUYER_ACCEPTED',source:'PERSON',evidenceRef:'controlled:written',observedAt:'invalid-date',recordedBy:'CONTROLLED',requestKey:'accepted'})).row;
 const bad=await agreement(o,{observationId:accepted.id});await historicalAcceptance(o,bad);const r=row(await lessons(),'service','email');
 test('malformed linked observation chronology cannot certify a historical agreement',()=>assert.deepEqual([r.agreements,r.agreementReadingHeld],[0,true]));
}

{
 fresh(); const old=op('delayed-scope','service','email'),a=await contact(old);
 await outcome(old,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 now='2026-12-29T11:00:00.000Z'; await obs(old,a);
 const changed=op(old.id,'retail','direct'); await agreement(changed); const pre=snap();
 await api.recordOutcomes(changed,'USD'); const l=await lessons(), after=snap();
 test('delayed acceptance retains original offer mechanism/channel, not mutable card',()=>exact([row(l,'service','email').contacts,row(l,'service','email').answered,row(l,'service','email').agreements,row(l,'service','email').medianAcceptedOverOfferedBp,row(l,'service','email').medianTimeToAgreementMs,row(l,'retail','direct')],[1,1,1,12000,3600000,undefined]));
 test('all delayed scalar outcomes use original scope',()=>assert.ok(JSON.parse(after).every(r=>r.mechanism==='service'&&r.channel==='email')));
 test('immutable original offer row preserved and replay idempotent',()=>assert.deepEqual(JSON.parse(after).slice(0,1),JSON.parse(pre)));
 const replay=await api.recordOutcomes(changed,'USD');test('delayed replay does not duplicate rows',()=>{assert.equal(replay,0);assert.equal(snap(),after)});
}
{
 fresh(); const old=op('legacy-wrong-scope','service','email'),a=await contact(old);
 await outcome(old,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null}); await obs(old,a);
 now='2026-12-29T11:00:00.000Z';const changed=op(old.id,'retail','direct'),ag=await agreement(changed);
 await historicalAcceptance(changed,ag);const pre=snap();const l=await lessons();
 test('legacy wrong-scope acceptance held; old contact and raw rows preserved',()=>{assert.deepEqual([row(l,'service','email').contacts,row(l,'service','email').answered,row(l,'retail','direct').agreements,row(l,'retail','direct').agreementReadingHeld],[1,1,0,true]);assert.equal(snap(),pre)});
}
{
 fresh();const original=op('first-unscoped','service','email'),a=await contact(original);
 now='2026-12-29T11:00:00.000Z';await obs(original,a);
 const changed=op(original.id,'retail','direct'),g=await agreement(changed);
 const rawBefore=JSON.stringify([await api.actionsFor(original.id),await api.observationsFor(original.id),await api.agreementsFor(original.id)]);
 const n=await api.recordOutcomes(changed,'USD'),l=await lessons();
 details.push({case:'first event after mutable card edit',written:n,lessons:l});
 test('first result with no historical scope never assigns current card',()=>assert.equal(l.reduce((n,r)=>n+r.contacts+r.answered,0),0));
 test('first acceptance with no scope never assigns current card or timing',()=>assert.equal(l.reduce((n,r)=>n+r.agreements,0),0));
 test('first scope hold preserves original action, receipt, agreement',()=>assert.equal(JSON.stringify([db.prepare('SELECT * FROM cash_actions').all().length,db.prepare('SELECT * FROM cash_observations').all().length,db.prepare('SELECT * FROM cash_agreements').all().length]),'[1,1,1]'));
 test('no false immutable scope row is manufactured',()=>assert.equal(JSON.parse(snap()).length,0));
 const before=snap();const repeat=await api.recordOutcomes(op(original.id,'different','phone'),'USD');
 test('unscoped replay after further card edits is a no-op',()=>assert.equal(repeat,0));
 const rawAfter=JSON.stringify([await api.actionsFor(original.id),await api.observationsFor(original.id),await api.agreementsFor(original.id)]);test('raw source remains unchanged after unscoped replay',()=>assert.equal(rawAfter,rawBefore));
 test('no scoped rows on retry',()=>assert.equal(snap(),before));
 await historicalAcceptance(changed,g);const prior=snap(),legacy=await lessons();
 test('legacy acceptance with no separately known contact scope remains held',()=>assert.deepEqual([row(legacy,'retail','direct')?.agreements,row(legacy,'retail','direct')?.agreementReadingHeld],[0,true]));
 test('legacy hold is read-only',()=>assert.equal(snap(),prior));
}
{
 fresh();const old=op('ambiguous-cross','service','email'),a=await contact(old);await outcome(old,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 now='2026-12-29T11:00:00.000Z';const newer=op(old.id,'retail','direct'),b=await contact(newer);await outcome(newer,b,'OFFERED_PRICE','','p',{valueCents:200,currency:'USD',valueText:null});
 now='2026-12-29T12:00:00.000Z';const g=await agreement(newer);const before=snap();await api.recordOutcomes(newer,'USD');let l=await lessons();
 details.push({case:'two possible contacts, different historical scopes',lessons:l});
 test('new unlinked acceptance across two scopes is not credited to current card',()=>assert.equal(l.reduce((n,r)=>n+r.agreements,0),0));
 test('cross-scope hold writes no attributed agreement or time rows',()=>assert.equal(snap(),before));
 await historicalAcceptance(newer,g);const legacy=snap();l=await lessons();
 test('legacy unlinked acceptance credited to either contradictory scope is held',()=>assert.deepEqual([row(l,'retail','direct').agreements,row(l,'retail','direct').agreementReadingHeld],[0,true]));
 test('cross-scope independent historical offers survive',()=>assert.deepEqual([row(l,'service','email').contacts,row(l,'retail','direct').contacts],[1,1]));
 test('cross-scope historical hold preserves rows',()=>assert.equal(snap(),legacy));
}
{
 fresh();const old=op('ambiguous-same','service','email'),a=await contact(old);await outcome(old,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 now='2026-12-29T11:00:00.000Z';const b=await contact(old);await outcome(old,b,'OFFERED_PRICE','','p',{valueCents:200,currency:'USD',valueText:null});
 now='2026-12-29T12:00:00.000Z';const changed=op(old.id,'retail','direct');await agreement(changed);await api.recordOutcomes(changed,'USD');const l=await lessons();
 test('unlinked acceptance with all preceding contacts known same scope retains scoped count without inferred price/time',()=>assert.deepEqual([row(l,'service','email').agreements,row(l,'service','email').medianAcceptedOverOfferedBp,row(l,'service','email').medianTimeToAgreementMs,row(l,'retail','direct')],[1,null,null,undefined]));
}
{
 fresh();const old=op('ambiguous-unknown','service','email'),a=await contact(old);await outcome(old,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 now='2026-12-29T11:00:00.000Z';const changed=op(old.id,'retail','direct');await contact(changed);
 now='2026-12-29T12:00:00.000Z';const g=await agreement(changed);await api.recordOutcomes(changed,'USD');let l=await lessons();
 test('one scope-known contact cannot speak for another scope-unknown possible contact',()=>assert.equal(l.reduce((n,r)=>n+r.agreements,0),0));
 await historicalAcceptance(old,g);l=await lessons();
 test('legacy acceptance in the known scope still held if another possible contact lacks scope',()=>assert.deepEqual([row(l,'service','email').agreements,row(l,'service','email').agreementReadingHeld],[0,true]));
}
async function nativeContact(o,occurrence='1',extra={}) {
 return (await api.recordAction({projectId:o.projectId,opportunityId:o.id,authorityId:'CONTROLLED',action:'CONTACT_BUYER',performedBy:'BRAIN',reference:'CONTROLLED_PROVIDER_RECEIPT',detail:'controlled',confirmedBy:'controlled',requestKey:'action:'+o.id+':CONTACT_BUYER:'+occurrence,...extra})).action;
}
async function intent(o,occurrence='1',scope={mechanism:o.mechanism,channel:o.reachableChannel},retry=0,override={}) {
 return api.recordCashEvent({projectId:o.projectId,opportunityId:o.id,kind:'CASH_EFFECT_INTENT',actorRef:'BRAIN',summary:'controlled',detail:{action:'CONTACT_BUYER',occurrence,retry,correlationId:api.effectCorrelation(o.id,'CONTACT_BUYER',occurrence,retry),contactScope:scope},...override});
}
{
 fresh();const old=op('native-first');await intent(old);
 now='2026-12-29T10:01:00.000Z';const a=await nativeContact(old);
 now='2026-12-29T11:00:00.000Z';await obs(old,a);await agreement(old);
 const changed=op(old.id,'retail','direct');const n=await api.recordOutcomes(changed,'USD'),pre=snap(),l=await lessons();
 test('native original seal scopes first result and accepted agreement after card change',()=>assert.deepEqual([n,stats(l,'service','email'),row(l,'service','email')?.agreements,row(l,'retail','direct')],[3,[1,1,false,null],1,undefined]));
 test('first native outcome immutable old scope only',()=>{assert.equal(JSON.parse(pre).length,3);assert.ok(JSON.parse(pre).every(r=>r.mechanism==='service'&&r.channel==='email'))});
 const again=await api.recordOutcomes(changed,'USD');test('native first result idempotent replay',()=>assert.deepEqual([again,snap()],[0,pre]));
}
{
 fresh();const o=op('native-conflict');await intent(o);await intent(o,'1',{mechanism:'retail',channel:'direct'},1);
 const a=await nativeContact(o);await obs(o,a);await agreement(o);
 await api.recordOutcomes(o,'USD');test('contradictory native retry scopes held before first attribution',()=>assert.equal(JSON.parse(snap()).length,0));
 await outcome(o,a);const l=await lessons();test('native retry conflict holds even previously attributed legacy count',()=>assert.deepEqual(stats(l,'service','email'),[0,0,true,null]));
}
{
 fresh();const o=op('native-malformed');await intent(o,'1',{mechanism:'service',channel:''});const a=await nativeContact(o);await obs(o,a);
 await api.recordOutcomes(o,'USD');test('malformed native scope held before first result',()=>assert.equal(JSON.parse(snap()).length,0));
 await outcome(o,a);const l=await lessons();test('malformed native scope holds prior attribution',()=>assert.deepEqual(stats(l,'service','email'),[0,0,true,null]));
}
{
 fresh();const o=op('native-no-action');await intent(o);await api.recordOutcomes(o,'USD');
 test('native intent without confirmed action does not create outcome',()=>assert.equal(JSON.parse(snap()).length,0));
}
{
 fresh();const o=op('native-coincident-manual');await intent(o);
 const a=await nativeContact(o,'1',{requestKey:'manual:1',performedBy:'OWNER',reference:'CONTROLLED_MANUAL'});await obs(o,a);
 await api.recordOutcomes(o,'USD');test('manual coincident suffix cannot acquire native intent scope',()=>assert.equal(JSON.parse(snap()).length,0));
}
{
 fresh();const o=op('native-foreign');await intent({...o,projectId:'foreign'});const a=await nativeContact(o);await obs(o,a);await api.recordOutcomes(o,'USD');
 test('foreign intent cannot originate local scope',()=>assert.equal(JSON.parse(snap()).length,0));
}
{
 fresh();const o=op('native-legacy');await intent(o,'1',null);const a=await nativeContact(o);await obs(o,a);await api.recordOutcomes(o,'USD');
 test('legacy unsealed native intent held',()=>assert.equal(JSON.parse(snap()).length,0));
}
{
 fresh();const o=op('native-history-divergence');await intent(o);const a=await nativeContact(o);await obs(o,a);await outcome(op(o.id,'retail','direct'),a);await api.recordOutcomes(o,'USD');
 const l=await lessons();test('original seal disagreement with immutable prior scope does not invent a new reading',()=>assert.deepEqual([JSON.parse(snap()).length,stats(l,'retail','direct'),row(l,'service','email')],[1,[0,0,true,null],undefined]));
}
{
 fresh();const o=op('native-late-seal');const a=await nativeContact(o);
 now='2026-12-29T10:01:00.000Z';await intent(o);await obs(o,a);await api.recordOutcomes(o,'USD');
 test('post-action seal cannot prove earlier send scope',()=>assert.equal(JSON.parse(snap()).length,0));
}


// Controlled native message composer and exact digest; no actual provider/recipient.
const priced=id=>{const card={...op(id,'service','test@example.invalid'),title:'controlled',payer:'controlled',offerScope:'controlled deliverable',priceCents:100};cards.set(id,card);return card};
const versionFor=o=>{const m=api.composeBuyerMessage(o);assert.ok(m.ok);return api.offerVersion(m.to+'\n'+m.subject+'\n'+m.text)};
const offerInt=(o,extra={},row={})=>intent(o,'1',{mechanism:o.mechanism,channel:o.reachableChannel},extra.retry??0,{detail:{action:'CONTACT_BUYER',occurrence:'1',retry:extra.retry??0,correlationId:api.effectCorrelation(o.id,'CONTACT_BUYER','1',extra.retry??0),contactScope:{mechanism:o.mechanism,channel:o.reachableChannel},subjectRef:versionFor(o),...extra},...row});
const offers=()=>JSON.parse(snap()).filter(r=>r.kind==='OFFERED_PRICE');
const claimOffer=(o,a)=>api.insertOutcome({projectId:o.projectId,opportunityId:o.id,kind:'OFFERED_PRICE',mechanism:o.mechanism,channel:o.reachableChannel,valueCents:100,currency:'USD',basis:'action '+a.id+'; offer '+versionFor(o),requestKey:'outcome:'+o.id+':OFFERED_PRICE:'+a.id});
{
 fresh();const o=priced('offer-native-valid');
 await offerInt(o);const a=await nativeContact(o);await obs(o,a);await api.recordOutcomes(o,'USD');await agreement(o);await api.recordOutcomes(o,'USD');
 const prior=snap(),l=await lessons();
 test('exact native scoped intent proves one sent offer and price ratio',()=>assert.deepEqual([offers().length,offers()[0]?.value_cents,row(l,o.mechanism,o.reachableChannel)?.medianAcceptedOverOfferedBp],[1,100,12000]));
 await api.recordOutcomes(o,'USD');test('native price receipt replay idempotent',()=>assert.equal(snap(),prior));
}
{
 fresh();const o=priced('offer-manual-collision');await offerInt(o);
 const a=await nativeContact(o,'1',{requestKey:'manual:1',performedBy:'OWNER',reference:'MANUAL'});await outcome(o,a);await obs(o,a);await api.recordOutcomes(o,'USD');
 test('legacy manual suffix cannot borrow native offer',()=>assert.equal(offers().length,0));
 await claimOffer(o,a);await agreement(o);await api.recordOutcomes(o,'USD');const l=await lessons();
 test('false native offer claim raw preserved but ratio held and genuine result survives',()=>assert.deepEqual([offers().length,row(l,o.mechanism,o.reachableChannel)?.contacts,row(l,o.mechanism,o.reachableChannel)?.agreements,row(l,o.mechanism,o.reachableChannel)?.medianAcceptedOverOfferedBp],[1,1,1,null]));
}
{
 fresh();const o=priced('offer-foreign');await offerInt({...o,projectId:'foreign'});
 const a=await nativeContact(o);await outcome(o,a);await obs(o,a);await api.recordOutcomes(o,'USD');
 test('foreign same-opportunity occurrence cannot prove local offered price',()=>assert.equal(offers().length,0));
 await claimOffer(o,a);await agreement(o);await api.recordOutcomes(o,'USD');const l=await lessons();
 test('historical foreign offer claim cannot make accepted/offer ratio',()=>assert.equal(row(l,o.mechanism,o.reachableChannel)?.medianAcceptedOverOfferedBp,null));
}
{
 fresh();const o=priced('offer-retry-project');await offerInt(o);await offerInt({...o,projectId:'foreign'},{subjectRef:'offer-0000000000000000'});
 const a=await nativeContact(o);await obs(o,a);await api.recordOutcomes(o,'USD');
 test('foreign conflicting intent cannot veto genuine native offer proof',()=>assert.equal(offers().length,1));
}
{
 fresh();const o=priced('offer-retry-conflict');await offerInt(o);await offerInt(o,{retry:1,subjectRef:'offer-0000000000000000'});
 const a=await nativeContact(o);await obs(o,a);await api.recordOutcomes(o,'USD');
 test('conflicting in-scope retry digests do not prove price',()=>assert.equal(offers().length,0));
}
{
 fresh();const o=priced('offer-wrong-correlation');await offerInt(o,{correlationId:'wrong'});
 const a=await nativeContact(o);await outcome(o,a);await obs(o,a);await api.recordOutcomes(o,'USD');test('wrong correlation does not prove exact scoped offer',()=>assert.equal(offers().length,0));
}
{
 fresh();const o=priced('offer-late');const a=await nativeContact(o);await outcome(o,a);now='2026-12-29T11:00:00.000Z';await offerInt(o);await obs(o,a);await api.recordOutcomes(o,'USD');test('later offer seal cannot establish earlier send',()=>assert.equal(offers().length,0));
}
{
 fresh();const o=priced('offer-currency');await offerInt(o);const a=await nativeContact(o);await obs(o,a);await api.recordOutcomes(o,'EUR');test('native composed USD price cannot be recorded as EUR',()=>assert.equal(offers().length,0));
}
{
 fresh();const o=priced('offer-changed');await offerInt(o);const a=await nativeContact(o);await obs(o,a);await api.recordOutcomes({...o,priceCents:200},'USD');test('changed price after send is held',()=>assert.equal(offers().length,0));
}

{
 fresh();const o=priced('old-native-currency');await offerInt(o);const a=await nativeContact(o);await obs(o,a);
 await api.insertOutcome({projectId:'p',opportunityId:o.id,kind:'OFFERED_PRICE',mechanism:o.mechanism,channel:o.reachableChannel,valueCents:100,currency:'EUR',basis:'action '+a.id+'; offer '+versionFor(o),requestKey:'outcome:'+o.id+':OFFERED_PRICE:'+a.id});
 await agreement(o,{currency:'EUR'});await api.recordOutcomes(o,'EUR');
 const l=await lessons();
 test('historical native claim valid digest but currency contradicts unchanged original text must not count ratio',()=>assert.deepEqual([offers().length,row(l,o.mechanism,o.reachableChannel)?.medianAcceptedOverOfferedBp],[1,null]));
}
{
 fresh();const o=priced('old-native-value');await offerInt(o);const a=await nativeContact(o);await obs(o,a);
 await api.insertOutcome({projectId:'p',opportunityId:o.id,kind:'OFFERED_PRICE',mechanism:o.mechanism,channel:o.reachableChannel,valueCents:500,currency:'USD',basis:'action '+a.id+'; offer '+versionFor(o),requestKey:'outcome:'+o.id+':OFFERED_PRICE:'+a.id});
 await agreement(o);await api.recordOutcomes(o,'USD');
 const l=await lessons();test('historical native claim valid digest but amount contradicts unchanged original text must not count ratio',()=>assert.deepEqual([offers().length,row(l,o.mechanism,o.reachableChannel)?.medianAcceptedOverOfferedBp],[1,null]));
}
{
 fresh();const o=priced('old-native-changed');await offerInt(o);const a=await nativeContact(o);await obs(o,a);
 await api.recordOutcomes(o,'USD');await agreement(o);await api.recordOutcomes(o,'USD');
 cards.set(o.id,{...o,priceCents:200});const l=await lessons();test('historical native amount cannot be re-proved after card changes; preserve raw receipt and actual acceptance',()=>assert.deepEqual([offers().length,row(l,o.mechanism,o.reachableChannel)?.agreements,row(l,o.mechanism,o.reachableChannel)?.medianAcceptedOverOfferedBp],[1,1,null]));
}
const seal=o=>({amountCents:o.priceCents,currency:o.currency,messageDigest:versionFor(o)});
{
 fresh();const o=priced('sealed-delayed');await offerInt(o,{contactOffer:seal(o)});const a=await nativeContact(o);
 now='2026-12-29T11:00:00.000Z';await obs(o,a);await agreement(o);
 const edited={...o,priceCents:700,mechanism:'retail',reachableChannel:'edited@example.invalid',offerScope:'edited offer'};
 cards.set(o.id,edited);await api.recordOutcomes(edited,'USD');const old=snap(),l=await lessons(),r=row(l,o.mechanism,o.reachableChannel);
 test('valid original seal writes delayed old price and ratio after changed buyer offer',()=>assert.deepEqual([offers().length,offers()[0]?.value_cents,offers()[0]?.currency,offers()[0]?.channel,r?.contacts,r?.agreements,r?.medianAcceptedOverOfferedBp],[1,100,'USD',o.reachableChannel,1,1,12000]));
 test('edited cohort receives no historic ratio',()=>assert.equal(row(l,edited.mechanism,edited.reachableChannel),undefined));
 const repeated=await api.recordOutcomes(edited,'USD');test('sealed delayed receipt is idempotent',()=>{assert.equal(repeated,0);assert.equal(snap(),old)});
}
{
 fresh();const o=priced('sealed-read-later');await offerInt(o,{contactOffer:seal(o)});const a=await nativeContact(o);await obs(o,a);await api.recordOutcomes(o,'USD');await agreement(o);await api.recordOutcomes(o,'USD');
 const old=snap();cards.set(o.id,{...o,priceCents:500,currency:'EUR'});const l=await lessons();
 test('original immutable sealed USD ratio survives card currency and amount edit',()=>{assert.equal(row(l,o.mechanism,o.reachableChannel)?.medianAcceptedOverOfferedBp,12000);assert.equal(snap(),old)});
}
{
 fresh();const o=priced('sealed-retry');await offerInt(o,{contactOffer:seal(o)});await offerInt(o,{retry:1,contactOffer:seal(o)});
 const a=await nativeContact(o);await obs(o,a);await agreement(o);cards.delete(o.id);await api.recordOutcomes({...o,priceCents:200},'USD');const l=await lessons();
 test('same exact sealed retries preserve original numeric terms without card',()=>assert.deepEqual([offers().length,offers()[0]?.value_cents,row(l,o.mechanism,o.reachableChannel)?.medianAcceptedOverOfferedBp],[1,100,12000]));
}
for(const [label, mutate] of [
 ['explicit invalid null',s=>null],['malformed missing numeric',s=>({messageDigest:s.messageDigest,currency:'USD'})],
 ['nonpositive cents',s=>({...s,amountCents:0})],['fractional cents',s=>({...s,amountCents:1.25})],
 ['unsafe cents',s=>({...s,amountCents:Number.MAX_SAFE_INTEGER+1})],['empty currency',s=>({...s,currency:''})],
 ['wrong digest',s=>({...s,messageDigest:'offer-0000000000000000'})]
]){
 fresh();const o=priced('sealed-invalid-'+label);await offerInt(o,{contactOffer:mutate(seal(o))});const a=await nativeContact(o);await obs(o,a);await agreement(o);await api.recordOutcomes(o,'USD');
 const l=await lessons(),r=row(l,o.mechanism,o.reachableChannel);
 test(label+' does not fall back to current correct-looking card',()=>assert.deepEqual([offers().length,r?.contacts,r?.agreements,r?.medianAcceptedOverOfferedBp],[0,1,1,null]));
}
for(const label of ['amount','currency','mixed-unsealed']){
 fresh();const o=priced('sealed-conflict-'+label);await offerInt(o,{contactOffer:seal(o)});
 const extra=label==='mixed-unsealed'?{}:{contactOffer:label==='amount'?{...seal(o),amountCents:200}:{...seal(o),currency:'EUR'}};
 await offerInt(o,{retry:1,...extra});const a=await nativeContact(o);await obs(o,a);await agreement(o);await api.recordOutcomes(o,'USD');
 const l=await lessons(),r=row(l,o.mechanism,o.reachableChannel);
 test('retry '+label+' holds numeric only while actual agreement stays',()=>assert.deepEqual([offers().length,r?.contacts,r?.agreements,r?.medianAcceptedOverOfferedBp],[0,1,1,null]));
}
for(const label of ['amount','currency']){
 fresh();const o=priced('sealed-wrong-claim-'+label);await offerInt(o,{contactOffer:seal(o)});const a=await nativeContact(o);await obs(o,a);
 await api.insertOutcome({projectId:'p',opportunityId:o.id,kind:'OFFERED_PRICE',mechanism:o.mechanism,channel:o.reachableChannel,valueCents:label==='amount'?200:100,currency:label==='currency'?'EUR':'USD',basis:'action '+a.id+'; offer '+versionFor(o),requestKey:'outcome:'+o.id+':OFFERED_PRICE:'+a.id});
 await agreement(o);await api.recordOutcomes(o,'USD');const old=snap(),l=await lessons(),r=row(l,o.mechanism,o.reachableChannel);
 test('sealed historical wrong '+label+' holds ratio without rewriting row',()=>{assert.deepEqual([offers().length,r?.contacts,r?.agreements,r?.medianAcceptedOverOfferedBp],[1,1,1,null]);assert.equal(snap(),old)});
}
{
 fresh();const o=priced('sealed-foreign');await offerInt(o,{contactOffer:seal(o)});await offerInt({...o,projectId:'foreign'},{contactOffer:{...seal(o),amountCents:500}});
 const a=await nativeContact(o);await obs(o,a);await agreement(o);cards.delete(o.id);await api.recordOutcomes({...o,priceCents:500},'USD');const l=await lessons();
 test('foreign same occurrence cannot poison original sealed price',()=>assert.deepEqual([offers().length,offers()[0]?.value_cents,row(l,o.mechanism,o.reachableChannel)?.medianAcceptedOverOfferedBp],[1,100,12000]));
}
{
 fresh();const o=priced('sealed-later');const a=await nativeContact(o);await outcome(o,a);now='2026-12-29T11:00:00.000Z';await offerInt(o,{contactOffer:seal(o)});await obs(o,a);await agreement(o);await api.recordOutcomes(o,'USD');
 test('late original-seeming numeric seal cannot prove prior contact',()=>assert.equal(offers().length,0));
}
{
 fresh();const o=priced('sealed-no-receipt');await offerInt(o,{contactOffer:seal(o)});const a=await nativeContact(o,'1',{reference:''});await obs(o,a);await agreement(o);await api.recordOutcomes(o,'USD');
 test('unconfirmed contact cannot establish sealed price',()=>assert.equal(offers().length,0));
}

{
 fresh(); const o={...priced('legacy-rounded-cent'),priceCents:9007199254740990};cards.set(o.id,o);
 await offerInt(o);const a=await nativeContact(o);await obs(o,a);await agreement(o);await api.recordOutcomes(o,'USD');
 test('legacy digest cannot verify amount whose composed decimal is not exact cents',()=>assert.equal(offers().length,0));
}
const failed=cases.filter(c=>!c.pass).length;
console.log(JSON.stringify({kind:'CONTROLLED_NATIVE_SQLITE_ORIGINAL_NUMERIC_OFFER_SEAL',head:'c0ed3375c692a49960a612f70ea861bd5a81017f',sources:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,sha(v)])),actualMarketEvidence:false,passed:cases.length-failed,failed,total:cases.length,cases,details},null,2));
if(failed)process.exitCode=1;
