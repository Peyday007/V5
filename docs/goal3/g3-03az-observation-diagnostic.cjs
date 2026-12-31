'use strict';
// Native source slices over projected in-memory SQLite; controlled fixture only.
const fs=require('node:fs');const path=require('node:path');const {DatabaseSync}=require('node:sqlite'); const {stripTypeScriptTypes}=require('node:module');const {createHash}=require('node:crypto');
const local=(f)=>fs.readFileSync(path.join(__dirname,f),'utf8');
const source={plan:local('../g3ax-arrival-readonly/plan-after.ts'),model:local('../g3-compose-native-readonly/model.ts'),scenario:local('../g3-compose-native-readonly/scenario.ts'),repo:local('../g3ax-lesson-readonly/after/server/repos/cashJourney.ts'),learning:local('../g3ax-lesson-readonly/after/server/services/cash/journey/learning.ts'),domain:local('domain.ts'),deal:local('deal.ts'),mode:local('cashMode.ts'),actions:local('cashActions.ts'),tick:local('tick.ts'),knowledge:local('knowledge.ts')};
const fn=(s,n)=>{const m=new RegExp('^(?:export )?(?:async )?function '+n+'(?:<[^\\n]*>)?\\(','m').exec(s);if(!m)throw Error(n);return s.slice(m.index,s.indexOf('\n}\n',m.index)+3).replace(/^export /,'')};
const plain=s=>stripTypeScriptTypes(s.replace(/^export /gm,''));
const sha256=s=>createHash('sha256').update(s).digest('hex');
function api(args,body,returns){return new Function(...Object.keys(args),plain(body)+'\nreturn {'+returns.join(',')+'};')(...Object.values(args))}
async function main(){
 const c=source;const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE cash_opportunities(id TEXT PRIMARY KEY,project_id,updated_at,created_at,reachable_channel);
 CREATE TABLE cash_value_layers(project_id,updated_at); CREATE TABLE cash_money_entries(project_id,id,kind,amount_cents); CREATE TABLE workstreams(id,updated_at); CREATE TABLE construction_facts(source_claim_id,project_id,workstream_id,created_at); CREATE TABLE cash_card_facts(project_id,updated_at); CREATE TABLE workstream_events(workstream_id,kind);
 CREATE TABLE cash_observations(id TEXT PRIMARY KEY,project_id,opportunity_id,kind,source,channel,evidence_ref,amount_cents,currency,note,observed_at,recorded_by,request_key,created_at,UNIQUE(project_id,request_key));
 CREATE TABLE cash_outcomes(id TEXT PRIMARY KEY,project_id,opportunity_id,kind,mechanism,channel,value_cents,value_ms,value_text,currency,basis,request_key,created_at,UNIQUE(project_id,request_key));
 CREATE TABLE cash_actions(id TEXT PRIMARY KEY,project_id,opportunity_id,authority_id,action,performed_by,reference,detail,confirmed_by,request_key,created_at,UNIQUE(project_id,request_key));
 CREATE TABLE cash_events(id TEXT PRIMARY KEY,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at);
 INSERT INTO workstreams VALUES('g','initial'); INSERT INTO cash_opportunities VALUES('opening','p','initial','initial','email'); INSERT INTO cash_opportunities VALUES('foreign-opening','other','initial','initial','email');`);
 let seq=0,queries=0,at='2026-12-30T07:13:00.000Z';const nowIso=()=>at,newId=k=>k+(++seq);
 const getDb=()=>({get:async(sql,p)=>{queries++;return db.prepare(sql).get(...p)},all:async(sql,p)=>{queries++;return db.prepare(sql).all(...p)},run:async(sql,p)=>{queries++;return db.prepare(sql).run(...p)}});
 const constants=['ARRIVAL_PARTS','PLAN_EVIDENCE_FLOOR_MS','PLAN_REFRESH_MS'].map(n=>c.plan.match(new RegExp('^(?:export )?const '+n+' = [^\\n]+','m'))[0].replace(/^export /,'')).join('\n');
 const guard=c.plan.split('\n').find(l=>l.includes("due === 'REFRESH' && held?.acceptance.status === 'NOT_SUPPORTED'"));
 const plan=api({getDb,restructureEvidenceOf:async()=>new Map(),sha256},[fn(c.model,'canonicalJson'),constants,...['planInputsFingerprint','inputsTakenOver','planDue'].map(n=>fn(c.plan,n)),'async function heldDue(due,held,projectId,fingerprint,lastInputs,id){'+guard+';return due;}'].join('\n'),['planInputsFingerprint','inputsTakenOver','planDue','heldDue','PLAN_EVIDENCE_FLOOR_MS','PLAN_REFRESH_MS']);
 const domain=api({},c.domain,['isOneOf','OBSERVATION_KINDS','observationContact','isProviderInterestLabel','acceptanceContested']);
 const journeyRepo=api({getDb,newId,nowIso},[...c.repo.matchAll(/^(?:const (?:s|ns|nn) = .*|type Row = .*)$/gm)].map(m=>m[0]).concat(['journeyNow','mapObservation','insertObservation','observationsFor','mapOutcome','insertOutcome','outcomesFor'].map(n=>fn(c.repo,n))).join('\n'),['journeyNow','insertObservation','observationsFor','insertOutcome','outcomesFor']);
 const actions=api({getDb,newId,nowIso},['mapAction','actionsFor','recordAction'].map(n=>fn(c.actions,n)).join('\n'),['actionsFor','recordAction']);
 const mode=api({getDb,newId,cashNow:nowIso,toJson:JSON.stringify},fn(c.mode,'recordCashEvent'),['recordCashEvent']);
 const service=api({getOpportunity:async id=>{const r=db.prepare('SELECT * FROM cash_opportunities WHERE id=?').get(id);return r?{id,projectId:r.project_id,reachableChannel:r.reachable_channel}:null},getCashMode:async()=>({currency:'USD'}),refuse:reason=>({ok:false,reason}),...journeyRepo,...domain,...mode,createHash},['required','digest','recordObservation'].map(n=>fn(c.deal,n)).join('\n'),['recordObservation']);
 const moneyConstants=c.learning.match(/^const MONEY_OUTCOMES = .*$/m)?.[0];if(!moneyConstants)throw Error('MONEY_OUTCOMES');
 const lessonsApi=api({outcomesFor:journeyRepo.outcomesFor,observationsFor:journeyRepo.observationsFor,actionsFor:actions.actionsFor,...domain},[c.learning.match(/^export const LESSON_MIN_SAMPLE = .*$/m)[0],moneyConstants,c.learning.match(/^const MONEY_OUTCOME_SET = .*$/m)[0],...['median','contactResult','cashOutcomeLessons','measuredByMechanism'].map(n=>fn(c.learning,n))].join('\n'),['cashOutcomeLessons','measuredByMechanism','LESSON_MIN_SAMPLE']);
 const checks=[];const eq=(n,a,b)=>checks.push({name:n,actual:a,expected:b,pass:JSON.stringify(a)===JSON.stringify(b)});
 const f=()=>plan.planInputsFingerprint('p','g');const since=1,now=since+plan.PLAN_EVIDENCE_FLOOR_MS;
 const due=(inputs,lastInputs,t=now)=>plan.planDue({now:t,since,inputs,lastInputs});const held=(last)=>plan.heldDue('REFRESH',{acceptance:{status:'NOT_SUPPORTED'}},'p',f,new Map([['g',last]]),'g');
 const read=async()=>{const [l]=await lessonsApi.cashOutcomeLessons('p');return {contacts:l.contacts,answered:l.answered,anecdote:l.anecdote,agreements:l.agreements,rank:lessonsApi.measuredByMechanism([l])}};
 const write=async(kind,ref,extras={})=>service.recordObservation({opportunityId:'opening',kind,source:'PROVIDER',actorRef:'BRAIN',evidenceRef:ref,observedAt:'2026-12-30T07:13:02.000Z',...extras});
 const action=(await actions.recordAction({projectId:'p',opportunityId:'opening',authorityId:'fixture',action:'CONTACT_BUYER',performedBy:'BRAIN',reference:'fixture-channel',detail:'control',confirmedBy:'BRAIN',requestKey:'contact:fixture'})).action;
 await journeyRepo.insertOutcome({projectId:'p',opportunityId:'opening',kind:'OFFERED_PRICE',mechanism:'service',channel:'email',basis:'controlled prior offer row',requestKey:`outcome:opening:OFFERED_PRICE:${action.id}`,valueCents:100,currency:'USD'});
 const initial=await f(),before=await read();eq('context only, before observation',before,{contacts:1,answered:0,anecdote:true,agreements:0,rank:{}});
 at='2026-12-30T08:00:00.000Z';let r=await write('BUYER_REPLIED','instantly:email:fixture;contact='+action.id,{requestKey:'observation:instantly:fixture'});eq('ordinary admissible delayed reply creates row',r.message,'Recorded.');
 eq('observation is delayed by occurrence vs record time',r.value.observedAt,r.value.observedAt<'2026-12-30T08:00:00.000Z'?'2026-12-30T07:13:02.000Z':'delayed failed');
 eq('native writer appends cash event only',db.prepare('SELECT COUNT(*) c FROM cash_events').get().c,1);
 const after=await f(),changed=await read();eq('all 13 planning fingerprint slots unchanged',after,initial);eq('held remains held on refresh',await held(initial),null);eq('below floor bounded',due(after,initial,now-1),null);eq('at floor no plan reread',due(after,initial),null);
 eq('late reply updates diagnostic before outcome writer',changed,{...before,answered:1});eq('no qualified model context change (contacts/floor unchanged)',[before.contacts>=lessonsApi.LESSON_MIN_SAMPLE,changed.contacts>=lessonsApi.LESSON_MIN_SAMPLE],[false,false]);
 r=await write('BUYER_REPLIED','instantly:email:fixture;contact='+action.id,{requestKey:'observation:instantly:fixture'});eq('native idempotent replay',r.message,'This observation was already recorded.');eq('duplicate leaves diagnostic',await read(),changed);eq('duplicate leaves event count',db.prepare('SELECT COUNT(*) c FROM cash_events').get().c,1);
 await write('CONTACT_UNDELIVERABLE','instantly:email:foreign;contact='+action.id,{opportunityId:'foreign-opening',requestKey:'observation:instantly:foreign:CONTACT_UNDELIVERABLE'});eq('foreign project opportunity excluded',await read(),changed);eq('foreign project fingerprint unchanged',await f(),initial);
 await journeyRepo.insertObservation({projectId:'other',opportunityId:'opening',kind:'CONTACT_UNDELIVERABLE',source:'PROVIDER',channel:'email',evidenceRef:'instantly:email:foreign-mismatched;contact='+action.id,observedAt:'2026-12-30T07:13:03.000Z',recordedBy:'BRAIN',requestKey:'observation:instantly:foreign-mismatched:CONTACT_UNDELIVERABLE'});eq('mismatched project corruption fixture excluded',await read(),changed);
 await write('BUYER_DECLINED','instantly:email:status:i_status:-1;contact='+action.id,{requestKey:'observation:instantly:status:BUYER_DECLINED'});eq('mutable actual-status label not adjudicated as reply or contradiction',await read(),changed);
 r=await write('BUYER_SILENT','fixture absence');eq('ordinary writer refuses inferred silence',r.ok,false);eq('silence refusal does not change diagnostic',await read(),changed);
 await write('CONTACT_UNDELIVERABLE','instantly:email:bounce;contact='+action.id,{requestKey:'observation:instantly:bounce:CONTACT_UNDELIVERABLE'});eq('conflicting receipt removes the answer count without counting silence',await read(),before);eq('conflict no conversion authority',lessonsApi.measuredByMechanism(await lessonsApi.cashOutcomeLessons('p')),{});eq('fingerprint remains unchanged',await f(),initial);eq('outcome rows unchanged',db.prepare('SELECT COUNT(*) c FROM cash_outcomes').get().c,1);
 // Execute the unmodified modelOpportunity conversion reading; other parts of
 // the model are outside this seam. Deliberately no qualifying card conversion
 // fact and no other scoped knowledge, so the exact fallback is the authority.
 const conversionSlice=c.scenario.slice(c.scenario.indexOf('  const lesson = lessons.find'),c.scenario.indexOf("  const volumeFact = fact('buyerVolume')"));
 const modelConversion=new Function('lessons','opportunity','LESSON_MIN_SAMPLE','INBOUND_MIN_VISITORS',plain(['const fact = () => null, knowledge = null, now = new Date(0);',...['known','unknown','inferOr'].map(n=>fn(c.scenario,n)),conversionSlice].join('\n'))+'\nreturn {close,respond};');
 const reading=async()=>modelConversion(await lessonsApi.cashOutcomeLessons('p'),{mechanism:'service',reachableChannel:'email'},lessonsApi.LESSON_MIN_SAMPLE,20);
 const below=await reading();eq('actual below-floor model fallback not qualified',[below.close.provenance,below.respond.provenance,below.close.low,below.close.high,below.respond.low,below.respond.high],['UNKNOWN','UNKNOWN',0.02,0.5,0.002,0.15]);
 at='2026-12-30T08:00:01.000Z'; const later=[];
 for(const suffix of ['b','c']){
   const a=(await actions.recordAction({projectId:'p',opportunityId:'opening',authorityId:'fixture',action:'CONTACT_BUYER',performedBy:'BRAIN',reference:'fixture-channel',detail:'control',confirmedBy:'BRAIN',requestKey:'contact:fixture-'+suffix})).action;later.push(a);
   await journeyRepo.insertOutcome({projectId:'p',opportunityId:'opening',kind:'OFFERED_PRICE',mechanism:'service',channel:'email',basis:'controlled prior offer row',requestKey:`outcome:opening:OFFERED_PRICE:${a.id}`,valueCents:100,currency:'USD'});
 }
 const floorDiagnostic=await read(),floorModel=await reading();eq('actual contact floor reached, no conversion or agreement',[floorDiagnostic.contacts,floorDiagnostic.answered,floorDiagnostic.anecdote,floorDiagnostic.agreements,floorDiagnostic.rank],[3,0,false,0,{}]);
 eq('actual floor model adds context only',floorModel.close.note.endsWith('observation window are reconciled'),true);
 eq('actual floor model numeric/provenance unchanged',({...floorModel.close,note:below.close.note}),below.close);
 at='2026-12-30T08:30:00.000Z';await write('BUYER_REPLIED','instantly:email:late-fixture2;contact='+later[0].id,{requestKey:'observation:instantly:late-fixture2',observedAt:'2026-12-30T08:00:02.000Z'});
 eq('reply on third-contact floor updates diagnostic only',await read(),{...floorDiagnostic,answered:1});eq('actual model at reached floor unchanged after delayed reply',await reading(),floorModel);
 const inputEvidence=c.scenario.split('\n').filter(l=>l.includes('const lesson = lessons.find')||l.includes('if (lesson) close ='));eq('exact plan lesson gate and contextual output only',inputEvidence.length,2);
 const hashes=Object.fromEntries(Object.entries(c).map(([k,v])=>[k,{sha256:sha256(v),gitBlob:createHash('sha1').update(`blob ${Buffer.byteLength(v)}\0`).update(v).digest('hex')}]))
 console.log(JSON.stringify({case:'controlled source-slice fixture, no actual market claim or effects',checks,passed:checks.filter(x=>x.pass).length,total:checks.length,queries,hashes,inputEvidence,runtime:process.version},null,2));if(checks.some(x=>!x.pass))process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=2});
