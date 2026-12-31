'use strict';
// Exact native source-slice diagnostic; controlled SQLite and read-only adapter stubs. No external effects.
const fs = require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const {stripTypeScriptTypes}=require('node:module');
const [sessionPath,admissionPath,repoPath,effectsPath,modelPath]=process.argv.slice(2);
const [session,admission,repo,effects,model]=[sessionPath,admissionPath,repoPath,effectsPath,modelPath].map(p=>fs.readFileSync(p,'utf8'));
const hash=s=>createHash('sha256').update(s).digest('hex');
const fn=(s,n)=>{let m=new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m').exec(s); if(!m)throw Error(n);return s.slice(m.index,s.indexOf('\n}\n',m.index)+3).replace(/^export /,'');};
const bare=s=>stripTypeScriptTypes(s.replace(/^import .*$/gm,'').replace(/^export /gm,''));
async function main(){
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE cash_card_facts(id TEXT PRIMARY KEY, project_id TEXT, opportunity_id TEXT, field TEXT, kind TEXT, value TEXT, claim_id TEXT, need_id TEXT, basis TEXT, assumptions TEXT, uncertainty TEXT, decided_by TEXT, created_at TEXT, updated_at TEXT, UNIQUE(opportunity_id,field));');
 const getDb=()=>({get:async(s,p)=>db.prepare(s).get(...p),all:async(s,p)=>db.prepare(s).all(...p),run:async(s,p)=>db.prepare(s).run(...p)});
 let stamp='2026-12-30T07:12:04.000Z';let seq=0;
 const nativeRepo=new Function('getDb','newId','nowIso','inReadScope','scopedRead',bare(repo)+'\nreturn {recordCardFact,cardFactsForMany,cardFactsFor,withdrawEvidenceFact,recordEvidenceFact};')(getDb,()=>String(++seq),()=>stamp,()=>false,()=>{throw Error('unexpected scope')});
 const checks=[],check=(name,actual,expected)=>checks.push({name,actual,expected,pass:Object.is(actual,expected)});
 const opening={id:'opening',projectId:'p',payer:'Buyer fixture',reachableChannel:'channel-fixture',offerScope:'scope-fixture',currency:'USD',state:'READY'};
 const goal={id:'g',projectId:'p',intent:'fixture objective',target:null};
 const plan={revisionId:'r1',digest:'revision-1',contractDigest:'contract-1',strategy:{opportunityIds:['opening']},chain:[],author:{id:'fixture-author'},stance:'CONDITIONAL'};
 const contract={digest:'contract-1',terms:{targetCents:100}};
 let originalBasis,currentFinal,currentCheck;
 const reviews=[{revisionId:'r1',revisionDigest:'revision-1',verdict:'PASS',reviewer:{id:'fixture-reviewer'}}];
 const eventKinds={check:'CHECK',review:'REVIEW',final:'FINAL'};
 const events=async(id,kind)=>kind===eventKinds.check?[{detail:currentCheck}]:kind===eventKinds.final?[{detail:currentFinal}]:kind===eventKinds.review?reviews.map(review=>({detail:{review}})):[];
 const publications=async()=>[{detail:{plan},workstreamId:'g'}];
 const stableAgreementRows=[
 {amountCents:100,currency:'USD',deliverable:'first fixture',evidenceKind:'EVIDENCE',state:'LIVE',recordedBy:'TEST'},
 {amountCents:200,currency:'USD',deliverable:'second fixture',evidenceKind:'EVIDENCE',state:'LIVE',recordedBy:'TEST'}
 ];
 let reverseOrder=false,failFacts=false,failAgreements=false;
 const factsRead=async ids=>{
   if (failFacts) throw Error('controlled unreadable fact read');
   const rows=await nativeRepo.cardFactsForMany(ids);
   if(reverseOrder) for(const r of rows.values())r.reverse();
   return rows;
 };
 const agreementsRead=async ids=>{
   if(failAgreements)throw Error('controlled unreadable agreement read');
   return new Map(ids.map(id=>[id,reverseOrder?[...stableAgreementRows].reverse():[...stableAgreementRows]]));
 };
 const canonical=new Function('createHash',stripTypeScriptTypes(fn(model,'canonicalJson')+'\n'+fn(model,'sha256'))+'\nreturn {canonicalJson,sha256}')(createHash);
 const checkedAuthority={id:'original-grant',allowedActions:['CONTACT_BUYER'],prohibitions:[]};
 const imports={
 '../../repos/cashJourney.ts':{agreementsForMany:agreementsRead},
 '../goals/plan.ts':{requiredProbabilityFor:async()=>null},
 './sessionPlanning.ts':{},
 '../planning/contactAdmission.ts':{},
 '../../repos/cashAuthority.ts':{liveAuthority:async()=>liveAuthority}
 };
 let liveAuthority=checkedAuthority;
 const injected={
 createHash,...canonical,getWorkstream:async(id)=>id==='g'?goal:null,workstreamEventsMentioning:publications,allWorkstreamEventsOfKind:publications,
 cardFactsForMany:factsRead,getOpportunitiesByIds:async(ids)=>new Map(ids.filter(v=>v===opening.id).map(id=>[id,opening])),
 readinessOfCard:()=>({stage:'SUPPORTED'}),liveGoal:async()=>goal,storedTerms:async()=>({projectId:'p',proven:false,actualProgressCents:0,currency:'USD',targetCents:100}),cashPlanningBasis:async()=>[],heldCentsForProject:async()=>0,
 currentContract:async()=>contract,revisions:async()=>[plan],events,PLANNING_EVENTS:eventKinds,
 activeIndependentReviews:r=>r, fidelity:async()=>({intentHeaders:async()=>({governing:{intentId:'i',digest:'i1',version:1}})}),revisionIntentStamp:async()=>({intentId:'i',digest:'i1',version:1}),
 financialQualification:()=>({qualifies:false,reasons:['controlled conditional experiment']}),
 moduleRead:async p=>{if(!(p in imports))throw Error(p);return imports[p];}
 };
 const sessionFns=[...(session.includes('function openingBasisKey(')?['openingBasisKey']:[]),'recordOf','openingRecords','planBasis','basisChanges','planningState','intentDrift'];
 const code=[session.match(/^const OPENING_FIELDS = .*$/m)[0],session.match(/^const fingerprint = .*$/m)[0],...sessionFns.map(n=>fn(session,n)),bare(admission)].join('\n');
 const api=new Function(...Object.keys(injected),stripTypeScriptTypes(code.replaceAll('await import(', 'await moduleRead('))+'\nreturn {planBasis,planningState,basisChanges,publishedPlanContactHold,publishedPlanSpendHold,openingRecords,recordOf,fingerprint};')(...Object.values(injected));
 imports['./sessionPlanning.ts'].planningState=api.planningState;
 imports['../planning/contactAdmission.ts'].publishedPlanContactHold=api.publishedPlanContactHold;
 // Central send entrypoint. Fake durable runtime executes both actual gate callbacks and counts mock provider-admission edges.
 let intents=0,mockProviderEdges=0;
 const injectedEffect={
 COMMERCIAL_EFFECTS:{CONTACT_BUYER:{doing:'contact',capability:'CONTACT'}},performedNamespace:()=>({name:'controlled-no-adapter'}),usableAdapter:()=>({}),effectCorrelation:()=> 'corr',intentFor:async()=>null,recordCashEvent:async()=>{intents++},EFFECT_INTENT_KIND:'intent',commercialEffectKey:()=> 'key',principalIdFor:()=> 'controlled',moduleRead:injected.moduleRead,
 runExternalEffect:async options=>{const first=await options.beforeNewSend();if(first)return {held:first};const again=await options.recheckBeforeSend();if(again)return {held:again};mockProviderEdges++;return {mockProviderEdge:true}}
 };
 const send=new Function(...Object.keys(injectedEffect),stripTypeScriptTypes(fn(effects,'sendCommercialEffect').replaceAll('await import(', 'await moduleRead('))+'\nreturn sendCommercialEffect;')(...Object.values(injectedEffect));
 const common={projectId:'p',opportunityId:'opening',field:'supplierCost',kind:'PERSON',value:'100 cents',basis:'source-old-fixture',assumptions:'normal terms',uncertainty:'bounded estimate',decidedBy:'reviewer-fixture'};
 const input={projectId:'p',opportunityId:'opening',action:'CONTACT_BUYER',occurrence:'fixture-occurrence',authorityId:'original-grant',amountCents:null,stateAtSend:'READY',payload:{}};
 let baselineRow=await nativeRepo.recordCardFact(common);
 await nativeRepo.recordEvidenceFact({projectId:'p',opportunityId:'opening',field:'paymentTerms',value:'Net seven fixture',claimId:'source-A'});

 originalBasis=await api.planBasis('g',['opening']);
 currentFinal={revisionId:'r1',digest:'revision-1',contractDigest:'contract-1',plan,basis:originalBasis,qualification:{qualifies:false}};
 currentCheck={revisionId:'r1',digest:'revision-1',contractDigest:'contract-1',basis:originalBasis,problems:[],brain:{financial:{status:'NOT_REQUIRED',revisionForecast:null}}};
 async function trial(label,expectHold,expectBasisChange=true){
   let state=await api.planningState('g',{resumePending:false});
   check(label+' stale published state',!state.final,expectHold);
   check(label+' actual basis changed',!!(await api.basisChanges('g',originalBasis,plan,false)).length,expectBasisChange);
   check(label+' contact hold',Boolean(await api.publishedPlanContactHold(input)),expectHold);
   check(label+' discretionary hold',Boolean(await api.publishedPlanSpendHold(input)),expectHold);
   const n=mockProviderEdges,i=intents;
   const sendResult=await send(input);
   check(label+' mock send edge withheld',mockProviderEdges===n,expectHold);
   check(label+' intent withheld',intents===i,expectHold);
 }
 await trial('unchanged conditional check',false,false);
 // Public/session projection continues to carry only what it previously disclosed.
 const publicRecord=(await api.openingRecords(['opening'])).get('opening');
 check('session fact shape unchanged',Object.keys(publicRecord.facts[0]).sort().join(','),'field,kind,value');
 check('public record contains no extra internal proof key','basisKey' in publicRecord,false);
 reverseOrder=true;
 await trial('benign fact and agreement reordering',false,false);
 reverseOrder=false;
 await nativeRepo.recordCardFact({...common,value:'150 cents'});
 await trial('same timestamp changed value',true);
 await nativeRepo.recordCardFact({...common,kind:'RECOMMENDATION'});
 await trial('same timestamp changed evidence role',true);
 const corrected=await nativeRepo.recordCardFact({...common,basis:'source-revised-fixture',decidedBy:'reviewer-revised-fixture'});
 check('same time correction persisted',corrected.updatedAt,baselineRow.updatedAt);
 check('same field/value/kind persisted',JSON.stringify([corrected.field,corrected.value,corrected.kind]),JSON.stringify([baselineRow.field,baselineRow.value,baselineRow.kind]));
 check('different source persisted',corrected.basis,'source-revised-fixture');
 check('different decision provenance persisted',corrected.decidedBy,'reviewer-revised-fixture');
 await trial('same timestamp corrected provenance',true);
 await nativeRepo.recordCardFact({...common,uncertainty:'unbounded; supplier no longer confirmed'});
 await trial('same timestamp corrected uncertainty',true);
 await nativeRepo.recordCardFact({...common,assumptions:'supplier minimum commitment changed'});
 await trial('same timestamp corrected economic assumptions',true);
 await nativeRepo.recordCardFact(common);
 await trial('identical replay',false,false);
 stamp='2026-12-30T07:12:05.000Z';
 await nativeRepo.recordCardFact(common);
 await trial('timestamp-only identical content replay',false,false);
 const pay={projectId:'p',opportunityId:'opening',field:'paymentTerms',value:'Net seven fixture'};
 await nativeRepo.withdrawEvidenceFact({...pay,claimId:'source-A'});
 await nativeRepo.recordEvidenceFact({...pay,claimId:'source-B'});
 await trial('replacement of evidence source identity',true);
 await nativeRepo.withdrawEvidenceFact({...pay,claimId:'source-B'});
 await nativeRepo.recordEvidenceFact({...pay,claimId:'source-A'});
 await trial('restored identical content with new physical row',false,false);
 const exactCurrentBasis=originalBasis;
 const legacyRecord=await api.recordOf(opening,stableAgreementRows,await nativeRepo.cardFactsFor('opening'));
 const legacy={...originalBasis,openings:{opening:api.fingerprint(legacyRecord)}};
 originalBasis=currentCheck.basis=currentFinal.basis=legacy;
 await trial('legacy snapshot lacks provenance',true);
 originalBasis=currentCheck.basis=currentFinal.basis=exactCurrentBasis;
 await trial('fresh versioned snapshot',false,false);
 failFacts=true;
 await trial('unreadable current fact scope',true);
 failFacts=false;
 failAgreements=true;
 await trial('unreadable current agreement scope',true);
 failAgreements=false;
 // A new diagnostic check while the evidence read is unavailable is not an approval.
 failFacts=true;
 const unreadable=await api.planBasis('g',['opening']);
 originalBasis=currentCheck.basis=currentFinal.basis=unreadable;
 await trial('unreadable snapshot cannot approve itself',true);
 failFacts=false;
 originalBasis=currentCheck.basis=currentFinal.basis=exactCurrentBasis;
 await trial('valid restored read',false,false);
 // No amendment on selected opening: foreign scope is not a dependency.
 await nativeRepo.recordCardFact({...common,projectId:'foreign',opportunityId:'foreign-opening',basis:'foreign change'});
 await trial('unrelated opening',false,false);
 liveAuthority={id:'revoked-or-replaced',allowedActions:['CONTACT_BUYER'],prohibitions:[]};
 const before=mockProviderEdges;
 check('changed live grant blocks mock contact',!!(await send(input)).held,true);
 check('changed live grant never reaches provider edge',mockProviderEdges,before);
 const passed=checks.filter(c=>c.pass).length;
 process.stdout.write(JSON.stringify({classification:'CONTROLLED_NATIVE_SOURCE_SLICE_NOT_REAL_OUTCOME',sources:{session:hash(session),admission:hash(admission),repo:hash(repo),effects:hash(effects),model:hash(model)},passed,total:checks.length,checks},null,2)+'\n');
 process.exitCode= Number(passed!==checks.length);
}
main().catch(e=>{console.error(e);process.exitCode=2});
