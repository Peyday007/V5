'use strict';
// Exact native source-slice diagnostic; controlled SQLite and read-only adapter stubs. No external effects.
const fs = require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const {stripTypeScriptTypes}=require('node:module');
const [sessionPath,admissionPath,repoPath,effectsPath,modelPath,researchPath,domainPath]=process.argv.slice(2);
const [session,admission,repo,effects,model,research]=[sessionPath,admissionPath,repoPath,effectsPath,modelPath,researchPath].map(p=>fs.readFileSync(p,'utf8'));
const hash=s=>createHash('sha256').update(s).digest('hex');
const fn=(s,n)=>{let m=new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m').exec(s); if(!m)throw Error(n);return s.slice(m.index,s.indexOf('\n}\n',m.index)+3).replace(/^export /,'');};
const domain=fs.readFileSync(domainPath,'utf8');
const domainContinuation=new Function('digestOf',stripTypeScriptTypes(domain.replace(/^export /gm,''))+'\nreturn planningContinuationOf;')(v=>hash(JSON.stringify(v)));
const bare=s=>stripTypeScriptTypes(s.replace(/^import .*$/gm,'').replace(/^export /gm,''));
async function main(){
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE cash_card_facts(id TEXT PRIMARY KEY, project_id TEXT, opportunity_id TEXT, field TEXT, kind TEXT, value TEXT, claim_id TEXT, need_id TEXT, basis TEXT, assumptions TEXT, uncertainty TEXT, decided_by TEXT, created_at TEXT, updated_at TEXT, UNIQUE(opportunity_id,field));');
 db.exec('CREATE TABLE research_claims(id TEXT PRIMARY KEY, source_url TEXT, source_publisher TEXT, source_date TEXT, measurement_method TEXT, sample_size INTEGER, valid_until TEXT, invalidated_by TEXT, invalidation_met_at TEXT, invalidation_note TEXT, contradiction_state TEXT DEFAULT \'UNCHALLENGED\', contradiction_note TEXT);');
 const claimInsert=db.prepare('INSERT INTO research_claims(id,source_url,source_date,valid_until,invalidated_by) VALUES(?,?,?,?,?)');
 for(const id of ['source-A','source-B','foreign-source','discovery-A','discovery-B'])claimInsert.run(id,'https://example.invalid/'+id,'2026-12-29','2027-01-01','supplier terms changed');
 const seenClaimReads=[]; let failSourceRead=false, afterClaimRead=null;
 const getDb=()=>({get:async(s,p)=>db.prepare(s).get(...p),all:async(s,p)=>{if(s.includes('FROM research_claims')){seenClaimReads.push(p);if(failSourceRead)throw Error('controlled source read failure');if(afterClaimRead)afterClaimRead();}return db.prepare(s).all(...p)},run:async(s,p)=>db.prepare(s).run(...p)});
 let stamp='2026-12-30T07:12:04.000Z';let seq=0;
 const nativeRepo=new Function('getDb','newId','nowIso','inReadScope','scopedRead',bare(repo)+'\nreturn {recordCardFact,cardFactsForMany,cardFactsFor,withdrawEvidenceFact,recordEvidenceFact};')(getDb,()=>String(++seq),()=>stamp,()=>false,()=>{throw Error('unexpected scope')});
 let touchCount=0;
 const claimNative=new Function('getDb','getClaim','nowIso','touchSharedFindingForClaim',stripTypeScriptTypes([fn(research,'claimSources'),fn(research,'recordClaimInvalidationMet'),fn(research,'markContradiction')].join('\n'))+'\nreturn {claimSources,recordClaimInvalidationMet,markContradiction};')(getDb,async id=>db.prepare('SELECT * FROM research_claims WHERE id=?').get(id),()=>stamp,async()=>{touchCount++});
 const checks=[],check=(name,actual,expected)=>checks.push({name,actual,expected,pass:Object.is(actual,expected)});
 const opening={id:'opening',title:'fixture opening',projectId:'p',payer:'Buyer fixture',reachableChannel:'channel-fixture',offerScope:'scope-fixture',currency:'USD',state:'READY',sourceClaimId:'discovery-A'};
 const goal={id:'g',projectId:'p',intent:'fixture objective',target:null};
 const plan={revisionId:'r1',digest:'revision-1',contractDigest:'contract-1',strategy:{opportunityIds:['opening']},chain:[],author:{id:'fixture-author'},stance:'CONDITIONAL'};
 const contract={digest:'contract-1',terms:{targetCents:100}};
 let originalBasis,currentFinal,currentCheck;
 let planningWorkItems=[],forecastResumes=0;
 const reviews=[{revisionId:'r1',revisionDigest:'revision-1',verdict:'PASS',reviewer:{id:'fixture-reviewer'}}];
 const eventKinds={check:'CHECK',review:'REVIEW',final:'FINAL',continuation:'CONTINUATION',stopReview:'STOP_REVIEW'};
 const events=async(id,kind)=>kind===eventKinds.check?[{detail:currentCheck}]:kind===eventKinds.final&&currentFinal?[{detail:currentFinal}]:kind===eventKinds.review?reviews.map(review=>({detail:{review}})):[];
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
 '../../repos/cashPortfolio.ts':{getNeed:async()=>null},
 '../goals/pathResearch.ts':{researchAlive:async()=>false,MAX_ASKINGS:3},
 '../../repos/cashJourney.ts':{agreementsForMany:agreementsRead},
 '../goals/plan.ts':{requiredProbabilityFor:async()=>null},
 './sessionPlanning.ts':{},
 '../planning/contactAdmission.ts':{},
 '../../repos/cashAuthority.ts':{liveAuthority:async()=>liveAuthority}
 };
 let liveAuthority=checkedAuthority;
 let wallTime='2026-12-30T07:12:04.000Z';
 class ClockDate extends Date { constructor(...args){super(...(args.length ? args:[wallTime]));} static now(){return new Date(wallTime).getTime();} }
 const injected={
 principalOf:id=>id, refusedPasses:async()=>new Set(), refusedPassDefects:async()=>null, planningItems:async()=>planningWorkItems,isOpen:()=>true,completeRevisionCheck:async()=>{forecastResumes++},AUTHORITY_ACTION:{},reviewHoldOf:async()=>null,reviewCorrelation:id=>id,instructionDefects:()=>null,latestBrainSummary:async()=>null,handedOpenings:async()=>[],accountForIds:async()=>['opening'],openQuestions:async()=>[],attemptsOf:()=>[],compareArrangements:()=>null,planningContinuationOf:domainContinuation,PLAN_REVIEW_WORK:'PLAN_REVIEW',PLAN_VERIFY_WORK:'PLAN_VERIFY',
 Date:ClockDate,createHash,...canonical,claimSources:claimNative.claimSources,getWorkstream:async(id)=>id==='g'?goal:null,workstreamEventsMentioning:publications,allWorkstreamEventsOfKind:publications,
 cardFactsForMany:factsRead,getOpportunitiesByIds:async(ids)=>new Map(ids.filter(v=>v===opening.id).map(id=>[id,opening])),
 readinessOfCard:()=>({stage:'SUPPORTED'}),liveGoal:async()=>goal,storedTerms:async()=>({projectId:'p',proven:false,actualProgressCents:0,currency:'USD',targetCents:100}),cashPlanningBasis:async()=>[],heldCentsForProject:async()=>0,
 currentContract:async()=>contract,revisions:async()=>[plan],events,PLANNING_EVENTS:eventKinds,
 activeIndependentReviews:r=>r, fidelity:async()=>({intentHeaders:async()=>({governing:{intentId:'i',digest:'i1',version:1}})}),revisionIntentStamp:async()=>({intentId:'i',digest:'i1',version:1}),
 financialQualification:()=>({qualifies:false,reasons:['controlled conditional experiment']}),
 moduleRead:async p=>{if(!(p in imports))throw Error(p);return imports[p];}
 };
 const sessionFns=[...(session.includes('function openingBasisKey(')?['openingBasisKey']:[]),...['claimDateBoundary','claimSourceAdmissible'].filter(n=>session.includes('function '+n+'(')),'recordOf','openingRecords','planBasis','basisChanges','planningState','intentDrift','sessionReviewFor','planningContinuation'];
 const code=[session.match(/^const OPENING_FIELDS = .*$/m)[0],session.match(/^const fingerprint = .*$/m)[0],...sessionFns.map(n=>fn(session,n)),bare(admission)].join('\n');
 const api=new Function(...Object.keys(injected),stripTypeScriptTypes(code.replaceAll('await import(', 'await moduleRead('))+'\nreturn {planBasis,planningState,basisChanges,publishedPlanContactHold,publishedPlanSpendHold,openingRecords,recordOf,fingerprint,sessionReviewFor,planningContinuation};')(...Object.values(injected));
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
 liveAuthority=checkedAuthority;
 const cardBefore=JSON.stringify(await nativeRepo.cardFactsFor('opening'));
 const invalidated=await claimNative.recordClaimInvalidationMet('source-A','controlled supplier terms changed receipt',stamp);
 check('native invalidation recorded',invalidated.invalidation_met_at,stamp);
 check('card identical after exact native invalidation',JSON.stringify(await nativeRepo.cardFactsFor('opening')),cardBefore);
 await trial('same-claim native source invalidated',true);
 const invalidBasis=await api.planBasis('g',['opening']);
 originalBasis=currentCheck.basis=currentFinal.basis=invalidBasis;
 await trial('already invalidated cannot reapprove itself',true);
 originalBasis=currentCheck.basis=currentFinal.basis=exactCurrentBasis;
 // Reset controlled fixture state, not actual production reversal.
 db.prepare('UPDATE research_claims SET invalidation_met_at=NULL,invalidation_note=NULL WHERE id=?').run('source-A');
 await trial('original source state fixture reset',false,false);
 await claimNative.recordClaimInvalidationMet('foreign-source','unrelated controlled change',stamp);
 await trial('unrelated claim invalidation',false,false);
 db.prepare('UPDATE research_claims SET source_date=? WHERE id=?').run('2027-01-01','source-A');
 await trial('source chronology metadata correction',true);
 db.prepare('UPDATE research_claims SET source_date=? WHERE id=?').run('2026-12-29','source-A');
 const claimRow=db.prepare('SELECT * FROM research_claims WHERE id=?').get('source-A');
 db.prepare('DELETE FROM research_claims WHERE id=?').run('source-A');
 await trial('selected source cannot be resolved',true);
 claimInsert.run('source-A',claimRow.source_url,claimRow.source_date,claimRow.valid_until,claimRow.invalidated_by);
 failSourceRead=true;
 await trial('selected source read failed',true);
 failSourceRead=false;
 await trial('source read recovered',false,false);
 const openingSourceCard=JSON.stringify((await api.openingRecords(['opening'])).get('opening').card);
 await claimNative.recordClaimInvalidationMet('discovery-A','controlled discovery source reversal',stamp);
 check('opening card display identical after discovery-source invalidation',JSON.stringify((await api.openingRecords(['opening'])).get('opening').card),openingSourceCard);
 await trial('opening discovery source invalidated',true);
 const invalidDiscovery=await api.planBasis('g',['opening']);
 originalBasis=currentCheck.basis=currentFinal.basis=invalidDiscovery;
 await trial('invalidation of discovery source cannot reapprove itself',true);
 originalBasis=currentCheck.basis=currentFinal.basis=exactCurrentBasis;
 db.prepare('UPDATE research_claims SET invalidation_met_at=NULL,invalidation_note=NULL WHERE id=?').run('discovery-A');
 opening.sourceClaimId='discovery-B';
 await trial('discovery claim identity correction',true);
 opening.sourceClaimId='discovery-A';
 await trial('discovery source fixture reset',false,false);
 // A corrupt mismatched-project fact on a selected opening must not read
 // the foreign claim ID even though ordinary raw card query returned that row.
 await nativeRepo.recordCardFact({...common,field:'foreignScopedFixture',projectId:'foreign',claimId:'foreign-source'});
 await trial('mismatched scope card claim',true);
 db.prepare("DELETE FROM cash_card_facts WHERE opportunity_id=? AND field=?").run('opening','foreignScopedFixture');
 await trial('mismatched scope fixture removed',false,false);
 check('no unselected source ID read',seenClaimReads.every(ids=>ids.every(id=>['source-A','source-B','discovery-A','discovery-B'].includes(id))),true);
 const countBefore=seenClaimReads.length;
 await api.openingRecords(['opening']);
 check('ordinary public context adds no source query',seenClaimReads.length,countBefore);
 const lastRecord=(await api.openingRecords(['opening'],true)).get('opening');
 check('approval projection retains no raw source fields',Object.keys(lastRecord.facts[0]).sort().join(','),'field,kind,value');
 check('approval key contains no raw source URL',String(lastRecord.basisKey).includes('example.invalid'),false);


 const sameClaimRows=JSON.stringify(db.prepare('SELECT * FROM research_claims').all());
 const sameCardRows=JSON.stringify(await nativeRepo.cardFactsFor('opening'));
 wallTime='2027-01-01T23:59:59.999Z';
 await trial('inclusive date-only validity endpoint',false,false);
 wallTime='2027-01-02T00:00:00.000Z';
 await trial('elapsed validity expiry without row mutation',true);
 check('elapsed clock did not mutate claim rows',JSON.stringify(db.prepare('SELECT * FROM research_claims').all()),sameClaimRows);
 check('elapsed clock did not mutate card rows',JSON.stringify(await nativeRepo.cardFactsFor('opening')),sameCardRows);
 async function recheckHeld(label){
   originalBasis=currentCheck.basis=currentFinal.basis=await api.planBasis('g',['opening']);
   await trial(label,true);
   originalBasis=currentCheck.basis=currentFinal.basis=exactCurrentBasis;
 }
 await recheckHeld('expired source cannot reapprove itself');
 wallTime='2026-12-30T07:12:04.000Z';
 await trial('reset controlled wall clock',false,false);
 // Distinguish each dependency from the other selected sources.
 db.prepare('UPDATE research_claims SET valid_until=? WHERE id=?').run('2027-01-02','source-A');
 originalBasis=currentCheck.basis=currentFinal.basis=await api.planBasis('g',['opening']);
 wallTime='2027-01-02T00:00:00.000Z';
 await trial('discovery source alone expired without mutation',true);
 wallTime='2026-12-30T07:12:04.000Z';
 db.prepare('UPDATE research_claims SET valid_until=? WHERE id=?').run('2027-01-01','source-A');
 db.prepare('UPDATE research_claims SET valid_until=? WHERE id=?').run('2027-01-02','discovery-A');
 originalBasis=currentCheck.basis=currentFinal.basis=await api.planBasis('g',['opening']);
 wallTime='2027-01-02T00:00:00.000Z';
 await trial('card claim alone expired without mutation',true);
 wallTime='2026-12-30T07:12:04.000Z';
 db.prepare('UPDATE research_claims SET valid_until=? WHERE id=?').run('2027-01-01','discovery-A');
 originalBasis=currentCheck.basis=currentFinal.basis=exactCurrentBasis;
 wallTime='2027-01-01T23:59:59.999Z';
 afterClaimRead=()=>{wallTime='2027-01-02T00:00:00.000Z'};
 check('expiry while source query in progress blocks first current read', (await api.planBasis('g',['opening'])).openings.opening,'inadmissible-source');
 afterClaimRead=null;
 wallTime='2026-12-30T07:12:04.000Z';
 await trial('source query fixture reset',false,false);
 const contradiction=await claimNative.markContradiction('source-A','CONTESTED','controlled disputed supplier terms');
 check('native contradiction state written',contradiction.contradiction_state,'CONTESTED');
 check('native contradiction shared finding refresh called',touchCount,1);
 check('native contradiction preserves card rows',JSON.stringify(await nativeRepo.cardFactsFor('opening')),sameCardRows);
 await trial('native contested claim',true);
 await recheckHeld('contested source cannot reapprove itself');
 await claimNative.markContradiction('source-A','REFUTED','controlled refuted supplier terms');
 await trial('native refuted claim',true);
 await recheckHeld('refuted source cannot reapprove itself');
 await claimNative.markContradiction('source-A','UNCHALLENGED',null);
 await trial('reset controlled contradiction',false,false);
 await claimNative.markContradiction('foreign-source','REFUTED','unrelated controlled change');
 await trial('unrelated refuted claim',false,false);
 await claimNative.markContradiction('discovery-A','CONTESTED','controlled opening source challenge');
 await trial('native contested discovery claim',true);
 await recheckHeld('contested discovery claim cannot reapprove itself');
 await claimNative.markContradiction('discovery-A','UNCHALLENGED',null);
 const setSource=(key,value)=>db.prepare('UPDATE research_claims SET '+key+'=? WHERE id=?').run(value,'source-A');
 for(const [label,key,value] of [
   ['invalid explicit expiry','valid_until','not a date'],
   ['invalid calendar expiry','valid_until','2027-02-30'],
   ['unbounded timezone expiry','valid_until','2027-01-01T00:00:00'],
   ['future source date','source_date','2026-12-31'],
   ['validity ends before source','valid_until','2026-12-28'],
   ['unknown contradiction','contradiction_state','UNKNOWN']
 ]){
   const old=db.prepare('SELECT '+key+' FROM research_claims WHERE id=?').get('source-A')[key];
   setSource(key,value);
   await recheckHeld(label+' cannot reapprove itself');
   setSource(key,old);
 }
 setSource('valid_until','2026-12-30T02:12:04-05:00');
 originalBasis=currentCheck.basis=currentFinal.basis=await api.planBasis('g',['opening']);
 await trial('offset timestamp inclusive boundary',false,false);
 wallTime='2026-12-30T07:12:04.001Z';
 await trial('offset timestamp expiry without mutation',true);
 wallTime='2026-12-30T07:12:04.000Z';
 setSource('valid_until','2027-01-01');
 originalBasis=currentCheck.basis=currentFinal.basis=exactCurrentBasis;
 await trial('restored selected source validity',false,false);
 for(const date of ['2026','2026-12']){
   setSource('source_date',date);
   originalBasis=currentCheck.basis=currentFinal.basis=await api.planBasis('g',['opening']);
   await trial('known research source precision '+date,false,false);
 }
 setSource('source_date',null);
 setSource('valid_until',null);
 setSource('contradiction_state',null);
 originalBasis=currentCheck.basis=currentFinal.basis=await api.planBasis('g',['opening']);
 await trial('legacy absent date/state allowed without fabricating dates',false,false);
 setSource('source_date','2026-12-29');
 setSource('valid_until','2027-01-01');
 setSource('contradiction_state','UNCHALLENGED');
 await claimNative.markContradiction('source-A','SUPPORTED',null);
 originalBasis=currentCheck.basis=currentFinal.basis=await api.planBasis('g',['opening']);
 await trial('fresh supported state allowed',false,false);
 await claimNative.markContradiction('source-A','SUPPORTED','benign note edit');
 await trial('supported note alone does not churn approval',false,false);
 check('quant read shape unchanged','contradictionState' in (await claimNative.claimSources(['source-A'])).get('source-A'),false);
 check('approval-specific read captures state',(await claimNative.claimSources(['source-A'],true)).get('source-A').contradictionState,'SUPPORTED');
 
 currentFinal=null; originalBasis=currentCheck.basis=await api.planBasis('g',['opening']);
 async function reviewTrial(label,stale){
   const state=await api.planningState('g',{resumePending:false});
   const readiness=await api.sessionReviewFor('g');
   const continuation=await api.planningContinuation('g',state);
   check(label+' stale checked basis',!!state.staleCheckBecause?.length,stale);
   check(label+' readiness counts PASS',readiness.review?.verdict==='PASS',!stale);
   check(label+' continuation REPLAN_STALE',continuation.actions.some(a=>a.kind==='REPLAN_STALE'&&a.state==='READY'),stale);
   check(label+' historical review retained',state.reviews[0].verdict,'PASS');
   check(label+' historical check retained',state.currentCheck.digest,'revision-1');
 }
 await reviewTrial('prepublication current check',false);
 await claimNative.markContradiction('source-A','CONTESTED','controlled contradiction');
 await reviewTrial('prepublication adverse source',true);
 await claimNative.markContradiction('source-A','SUPPORTED','corrected note');
 await reviewTrial('prepublication evidence exact restoration',false);
 await nativeRepo.recordCardFact({...common,value:'420 cents'});
 await reviewTrial('prepublication supplier terms reversal',true);
 const historicalBasis=currentCheck.basis;
 await nativeRepo.recordCardFact(common);
 await reviewTrial('prepublication restored supplier terms',false);
 const actualIntent=goal.intent;
 goal.intent='corrected owner objective fixture';
 await reviewTrial('prepublication changed objective',true);
 goal.intent=actualIntent;
 const actualContract=contract.digest;
 contract.digest='superseding contract fixture';
 await reviewTrial('prepublication superseding contract',true);
 contract.digest=actualContract;
 currentCheck.basis=undefined;
 await reviewTrial('prepublication legacy missing evidence snapshot',true);
 currentCheck.basis=historicalBasis;
 failFacts=true;
 await reviewTrial('prepublication unreadable evidence',true);
 failFacts=false;
 await reviewTrial('prepublication evidence available',false);
 reviews.length=0;
 planningWorkItems=[{id:'pending-review',workType:'PLAN_REVIEW',payload:{revisionId:'r1'}}];
 plan.ownerAction={kind:'CHANGE_GOAL',gap:'controlled previous authority request'};
 let live=await api.planningContinuation('g',await api.planningState('g',{resumePending:false}));
 check('unchanged pending review retained',live.actions.some(a=>a.kind==='REVIEW_REVISION'&&a.state==='WAITING'),true);
 check('unchanged authority requirement retained',live.actions.some(a=>a.kind==='OWNER_AUTHORIZATION'&&a.state==='BLOCKED'),true);
 await nativeRepo.recordCardFact({...common,value:'600 cents'});
 live=await api.planningContinuation('g',await api.planningState('g',{resumePending:false}));
 check('stale pending review no longer waited on',live.actions.some(a=>a.kind==='REVIEW_REVISION'),false);
 check('stale owner authority not requested on obsolete plan',live.actions.some(a=>a.kind==='OWNER_AUTHORIZATION'),false);
 check('stale plan awaiting review replans instead',live.actions.some(a=>a.kind==='REPLAN_STALE'&&a.state==='READY'),true);
 currentCheck.brain.financial.status='EVALUATION_PENDING';
 currentCheck.trace={};
 await api.planningState('g');
 check('obsolete pending forecast not resumed',forecastResumes,0);
 await nativeRepo.recordCardFact(common);
 await api.planningState('g');
 check('unchanged pending forecast still resumed',forecastResumes,1);

 // Published current revisions use the same evidence-safe presentation boundary as a checked unpublished revision.
 const publishedReview={revisionId:'r1',revisionDigest:'revision-1',verdict:'PASS',reviewer:{id:'fixture-reviewer'}};
 reviews.push(publishedReview);
 planningWorkItems=[];
 delete plan.ownerAction;
 currentCheck.brain.financial.status='NOT_REQUIRED';
 currentCheck.basis=await api.planBasis('g',['opening']);
 currentFinal={revisionId:'r1',digest:'revision-1',contractDigest:'contract-1',plan:{...plan},basis:currentCheck.basis,qualification:{qualifies:false},review:publishedReview};
 const publishedBasis=currentFinal.basis;
 async function publishedReviewTrial(label,stale){
   const state=await api.planningState('g',{resumePending:false});
   const readiness=await api.sessionReviewFor('g');
   const continuation=await api.planningContinuation('g',state);
   check(label+' published plan current',!!state.final,!stale);
   check(label+' current readiness counts PASS',readiness.review?.verdict==='PASS',!stale);
   check(label+' continuation REPLAN_STALE',continuation.actions.some(a=>a.kind==='REPLAN_STALE'&&a.state==='READY'),stale);
   check(label+' historical review retained',state.reviews[0].verdict,'PASS');
   check(label+' historical published record retained',(state.final??state.staleFinal)?.digest,'revision-1');
   check(label+' readiness exact digest',readiness.planDigest,'revision-1');
 }
 await publishedReviewTrial('published unchanged plan',false);
 await claimNative.markContradiction('source-A','CONTESTED','controlled published contradiction');
 await publishedReviewTrial('published adverse source',true);
 await claimNative.markContradiction('source-A','SUPPORTED','corrected note');
 await publishedReviewTrial('published exact source restoration',false);
 await nativeRepo.recordCardFact({...common,value:'420 cents'});
 await publishedReviewTrial('published supplier reversal',true);
 await nativeRepo.recordCardFact(common);
 await publishedReviewTrial('published restored supplier terms',false);
 goal.intent='corrected published objective fixture';
 await publishedReviewTrial('published changed objective',true);
 goal.intent=actualIntent;
 contract.digest='superseding published contract fixture';
 await publishedReviewTrial('published superseding contract',true);
 contract.digest=actualContract;
 currentFinal.basis=undefined;
 await publishedReviewTrial('published legacy missing evidence snapshot',true);
 currentFinal.basis=publishedBasis;
 failFacts=true;
 await publishedReviewTrial('published unreadable evidence',true);
 failFacts=false;
 await publishedReviewTrial('published evidence available',false);
 // Controlled historical malformed/in-flight presentation: the publication record remains history while a
 // pending review / forecast or authorization request from this exact revision survives in the records.
 reviews.length=0;
 planningWorkItems=[{id:'pending-published-review',workType:'PLAN_REVIEW',payload:{revisionId:'r1'}}];
 plan.ownerAction={kind:'CHANGE_GOAL',gap:'controlled previous published authority request'};
 currentCheck.brain.financial.status='EVALUATION_PENDING';
 currentCheck.trace={};
 const beforeResume=forecastResumes;
 live=await api.planningContinuation('g',await api.planningState('g',{resumePending:false}));
 check('published unchanged requested authority retained',live.actions.some(a=>a.kind==='OWNER_AUTHORIZATION'&&a.state==='BLOCKED'),true);
 check('published unchanged pending review retained',live.actions.some(a=>a.kind==='REVIEW_REVISION'&&a.state==='WAITING'),true);
 await api.planningState('g');
 check('published unchanged forecast still resumed',forecastResumes,beforeResume+1);
 await nativeRepo.recordCardFact({...common,value:'650 cents'});
 live=await api.planningContinuation('g',await api.planningState('g',{resumePending:false}));
 check('published stale owner authority not requested',live.actions.some(a=>a.kind==='OWNER_AUTHORIZATION'||a.kind==='REVISE_ON_AUTHORITY'),false);
 check('published stale pending review no longer waited on',live.actions.some(a=>a.kind==='REVIEW_REVISION'),false);
 check('published stale continuation replans',live.actions.some(a=>a.kind==='REPLAN_STALE'&&a.state==='READY'),true);
 await api.planningState('g');
 check('published stale forecast not resumed',forecastResumes,beforeResume+1);
 // The old publication cannot suppress a different, independently checked current revision.
 await nativeRepo.recordCardFact(common);
 plan.revisionId='r2'; plan.digest='revision-2'; delete plan.ownerAction;
 currentCheck={...currentCheck,revisionId:'r2',digest:'revision-2',basis:await api.planBasis('g',['opening'])};
 currentCheck.brain.financial.status='NOT_REQUIRED';
 reviews.push({...publishedReview,revisionId:'r2',revisionDigest:'revision-2'});
 const newerState=await api.planningState('g',{resumePending:false});
 const newerRead=await api.sessionReviewFor('g');
 const newerContinuation=await api.planningContinuation('g',newerState);
 check('older publication historical with new current revision',newerState.staleFinal?.revisionId,'r1');
 check('new exact current check remains admissible',newerRead.review?.verdict,'PASS');
 check('new exact current digest remains selected',newerRead.planDigest,'revision-2');
 check('new exact revision not forced to replan old publication',newerContinuation.actions.some(a=>a.kind==='REPLAN_STALE'),false);
 const passed=checks.filter(c=>c.pass).length;
 process.stdout.write(JSON.stringify({classification:'CONTROLLED_NATIVE_SOURCE_SLICE_NOT_REAL_OUTCOME',sources:{session:hash(session),admission:hash(admission),repo:hash(repo),effects:hash(effects),model:hash(model),research:hash(research),domain:hash(domain)},passed,total:checks.length,checks},null,2)+'\n');
 process.exitCode= Number(passed!==checks.length);
}
main().catch(e=>{console.error(e);process.exitCode=2});
