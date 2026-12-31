/** Controlled native source slices, real local SQLite immutable row writes/reads; no provider, market or private evidence. */
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const [learningPath,domainPath,journeyPath,actionPath] = process.argv.slice(2);
const paths = {learning:learningPath,domain:domainPath,journey:journeyPath,actions:actionPath};
const x=Object.fromEntries(Object.entries(paths).map(([k,p])=>[k,readFileSync(resolve(p),'utf8')]));
const sha=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
function slice(s,a,b){ const i=s.indexOf(a),j=s.indexOf(b,i);assert(i>=0&&j>i,a);return s.slice(i,j); }
const source=[
 slice(x.learning,'export const LESSON_MIN_SAMPLE','/**\n * How far to mark'),
 slice(x.domain,'type ContactMoment','/** An ambiguous reply'),
 slice(x.journey,'function mapObservation(','/* ------------------------------------------------------------------------- */\n/* Agreements'),
 slice(x.journey,'function mapOutcome(','/** Opportunities in a project'),
 slice(x.actions,'function mapAction(','/**\n * The contact a provider'),
].join('\n').replace(/^export /gm,'');
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE cash_outcomes(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,kind TEXT,mechanism TEXT,channel TEXT,value_cents INTEGER,value_ms INTEGER,value_text TEXT,currency TEXT,basis TEXT,request_key TEXT,created_at TEXT,UNIQUE(project_id,request_key));
CREATE TABLE cash_actions(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,authority_id TEXT,action TEXT,performed_by TEXT,reference TEXT,detail TEXT,confirmed_by TEXT,request_key TEXT,created_at TEXT,UNIQUE(project_id,request_key));
CREATE TABLE cash_observations(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,kind TEXT,source TEXT,channel TEXT,evidence_ref TEXT,amount_cents INTEGER,currency TEXT,note TEXT,observed_at TEXT,recorded_by TEXT,request_key TEXT,created_at TEXT,UNIQUE(project_id,request_key));`);
let now='2026-12-29T10:00:00.000Z',seq=1000,api,descending=false;
const dbAdapter={all:async(q,p=[])=>db.prepare(q).all(...p),get:async(q,p=[])=>db.prepare(q).get(...p),run:async(q,p=[])=>db.prepare(q).run(...p)};
const deps={createHash,getDb:()=>dbAdapter,newId:p=>p+(descending?100000-(++seq):++seq).toString().padStart(6,'0'),journeyNow:()=>now,nowIso:()=>now,
s:v=>String(v),nn:v=>v==null?null:Number(v),ns:v=>v==null?null:String(v),
dealPosition:async({opportunity})=>({agreements:[],observations:await api.observationsFor(opportunity.id),obligations:[]}),
contactOfferVersions:async()=>[],composeBuyerMessage:()=>({ok:false}),offerVersion:()=>''};
api=Function(...Object.keys(deps),stripTypeScriptTypes(source,{mode:'transform'})+'\nreturn {recordOutcomes,cashOutcomeLessons,insertOutcome,insertObservation,recordAction,actionsFor,observationsFor,outcomesFor};')(...Object.values(deps));
const cases=[],details=[];
const test=(name,fn)=>{try{fn();cases.push({name,pass:true})}catch(e){cases.push({name,pass:false,error:e.message})}};
const op=(id,m='service',c='email')=>({id,projectId:'p',mechanism:m,reachableChannel:c,state:'EXECUTING',priceCents:null,currency:'USD'});
async function contact(o,projectId='p'){return (await api.recordAction({projectId,opportunityId:o.id,authorityId:'CONTROLLED',action:'CONTACT_BUYER',performedBy:'BRAIN',reference:null,detail:'controlled',confirmedBy:'controlled',requestKey:'contact:'+seq})).action;}
async function outcome(o,a,kind='CONTACT_RESULT',suffix='',projectId='p',extra={}){return api.insertOutcome({projectId,opportunityId:o.id,kind,mechanism:o.mechanism,channel:o.reachableChannel,valueText:'BUYER_SILENT',basis:'CONTROLLED historical row',requestKey:'outcome:'+o.id+':'+kind+':'+suffix+a.id,...extra});}
async function obs(o,a,label='BUYER_REPLIED',suffix=''){const mail='controlled'+seq+suffix;return api.insertObservation({projectId:'p',opportunityId:o.id,kind:label,source:'PROVIDER',channel:'controlled',evidenceRef:'instantly:email:'+mail+';contact='+encodeURIComponent(a.id),observedAt:now,recordedBy:'BRAIN',requestKey:'observation:instantly:'+mail+(label==='BUYER_REPLIED'?'':':'+label)});}
async function lessons(){return api.cashOutcomeLessons('p');}
const row=(l,mechanism,channel)=>l.find(v=>v.mechanism===mechanism&&v.channel===channel);
const stats=(l,m,c)=>{const r=row(l,m,c);return [r?.contacts??0,r?.answered??0,r?.contactScopeHeld??false,r?.medianAcceptedOverOfferedBp??null];};
const snap=()=>JSON.stringify(db.prepare('SELECT * FROM cash_outcomes ORDER BY id').all());
const exact=(r,a)=>assert.deepEqual(r,a);
const fresh=()=>{db.exec('DELETE FROM cash_outcomes; DELETE FROM cash_actions; DELETE FROM cash_observations');now='2026-12-29T10:00:00.000Z';descending=false;};
{
 fresh();const o=op('late'),a=await contact(o);await outcome(o,a);
 now='2026-12-29T12:00:00.000Z';await obs(o,a);
 const changed=op(o.id,'service','direct'),written=await api.recordOutcomes(changed,'USD'),pre=snap(),l=await lessons();
 details.push({case:'late source and changed channel',written,lessons:l});
 test('late reply correction preserves old receipt',()=>{assert.equal(written,1);assert.equal(JSON.parse(pre).length,2)});
 test('historic old channel unresolved, not a fabricated current answer',()=>exact(stats(l,'service','email'),[0,0,true,null]));
 test('new mutable channel receives no unproved reply count',()=>exact(stats(l,'service','direct'),[0,0,true,null]));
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
 fresh();descending=true;const o=op('tie'),a=await contact(o);await obs(o,a);await api.recordOutcomes(o,'USD');
 const changed=op('tie','retail','direct');await obs(o,a);await api.recordOutcomes(changed,'USD');
 const l=await lessons();
 test('same time opposite IDs do not break attribution tie',()=>{exact(stats(l,'service','email'),[0,0,true,null]);exact(stats(l,'retail','direct'),[0,0,true,null])});
 const verified=op('verified'),b=await contact(verified);await obs(verified,b);await api.recordOutcomes(verified,'USD');
 const l2=await lessons();test('valid unrelated contact survives in held group',()=>exact(stats(l2,'service','email'),[1,1,true,null]));
 const foreign=await contact(verified,'foreign');await outcome(verified,foreign,'CONTACT_RESULT','bad:');await outcome(op('verified','retail','direct'),b,'CONTACT_RESULT','foreign:','foreign');
 const l3=await lessons();test('foreign action and outcome cannot poison scope',()=>{exact(stats(l3,'service','email'),[1,1,true,null]);exact(stats(l3,'retail','direct'),[0,0,true,null])});
}
{
 fresh();const o=op('offer'),a=await contact(o);await obs(o,a);await api.recordOutcomes(o,'USD');
 await outcome(o,a,'OFFERED_PRICE','','p',{valueCents:100,currency:'USD',valueText:null});
 await api.insertOutcome({projectId:'p',opportunityId:o.id,kind:'ACCEPTED_PRICE',mechanism:o.mechanism,channel:o.reachableChannel,valueCents:120,currency:'USD',basis:'controlled agreement row',requestKey:'control:agreed'});
 const initial=await lessons();test('same-scope historical price ratio and contact preserved',()=>exact(stats(initial,'service','email'),[1,1,false,12000]));
 await obs(o,a);await api.recordOutcomes(op('offer','service','direct'),'USD');const l=await lessons();
 test('held contact cannot supply scoped offered-price statistic',()=>{exact(stats(l,'service','email'),[0,0,true,null]);exact(stats(l,'service','direct'),[0,0,true,null]);assert.equal(row(l,'service','email').agreements,1)});
}
{
 fresh();const o=op('multi'),a=await contact(o);await obs(o,a);await api.recordOutcomes(o,'USD');
 now='2026-12-29T12:00:00.000Z';const b=await contact(o);await obs(o,b);
 await outcome(op('multi','service','direct'),b,'CONTACT_RESULT','historical:');const l=await lessons();
 test('different contact IDs in one opening may have distinct scopes',()=>{exact(stats(l,'service','email'),[1,1,false,null]);exact(stats(l,'service','direct'),[1,1,false,null])});
}
const failed=cases.filter(c=>!c.pass).length;
console.log(JSON.stringify({kind:'CONTROLLED_NATIVE_SQLITE_SCOPED_CONTACT_CORRECTION',head:'41d974505ef5e9690ef3edb59bb34dab6bc15a74',sources:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,sha(v)])),actualMarketEvidence:false,passed:cases.length-failed,failed,total:cases.length,cases,details},null,2));
if(failed)process.exitCode=1;
