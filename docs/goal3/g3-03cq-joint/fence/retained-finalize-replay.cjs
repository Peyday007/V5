const fs=require('node:fs'), {stripTypeScriptTypes:strip}=require('node:module'), {DatabaseSync}=require('node:sqlite'), assert=require('node:assert/strict'), {createHash}=require('node:crypto');
const {SqliteAdapter}=require('./before/server/db/adapters/sqlite.ts'),{openDriver}=require('./before/server/db/driver.ts');
const lockSource=fs.readFileSync(require('node:path').join(__dirname,'./before/server/repos/cashLock.ts'),'utf8');
const files=process.argv.slice(2), [opps,repoSrc,auth,mode,contact,register,session,model,ledgerSrc,moneySrc,spendingSrc,domainSrc]=files.map(f=>fs.readFileSync(f,'utf8'));
function sourceFn(s,n){const a=s.search(new RegExp('^(?:export )?(?:async )?function '+n+'(?:<[^>]+>)?\\(','m'));if(a===-1)throw Error(n);return s.slice(a,s.indexOf('\n}\n',a)+3).replace(/^export /,'')}
function compile(s,d,n){return Function(...Object.keys(d),strip(s.replace(/^export /gm,'').replaceAll('await import(', 'await moduleRead('),{mode:'transform'})+'\nreturn {'+n.join(',')+'}')(...Object.values(d))}
function compileFns(s,d,n){return compile(n.map(x=>sourceFn(s,x)).join('\n'),d,n)}
const checks=[];function ck(name,a,b){try{assert.deepEqual(a,b);checks.push({name,pass:true})}catch{checks.push({name,pass:false,actual:a,expected:b})}}
async function fixture(opt={}){
 const driver=openDriver(':memory:');
 const db={exec:q=>driver.exec(q),prepare:q=>({all:(...args)=>driver.all(q,args),get:(...args)=>driver.get(q,args),run:(...args)=>driver.run(q,args)})};
 const adapter=new SqliteAdapter(driver);
 db.exec(`CREATE TABLE cash_commitments (id TEXT PRIMARY KEY,authority_id,project_id,opportunity_id,amount_cents INTEGER,currency,purpose,expected_result,stop_condition,idempotency_key,payload_fingerprint,state,spent_cents,settled_at,released_at,release_reason,created_by,created_at,updated_at,UNIQUE(project_id,idempotency_key));
 CREATE TABLE cash_locks(project_id TEXT,currency TEXT,ticket INTEGER,updated_at TEXT,PRIMARY KEY(project_id,currency));
 CREATE TABLE cash_events(id,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at);
 CREATE TABLE cash_authorities(id TEXT PRIMARY KEY,project_id,currency,policy_version,state,starts_at,expires_at,max_per_action_cents INTEGER,max_committed_cents INTEGER);
 INSERT INTO cash_authorities VALUES('g','p','USD','v','ACTIVE','2026-01-01',NULL,10000,10000);`);
 let at='2026-12-31T08:00:00.000Z',idx=0,stop=false,grant='g',checksRead=0,cashRead=0,planRead=0,limitRead=0,failStop=false,failEvent=!!opt.failEvent;
 const dbapi=adapter;
 const actualLock=compileFns(lockSource,{getDb:()=>adapter,nowIso:()=>at},['serializeCash']).serializeCash;
 const authorityRow={id:'g',projectId:'p',currency:'USD',state:'ACTIVE',policyVersion:'v',startsAt:'2026-01-01',expiresAt:null,maxPerActionCents:10000,maxCommittedCents:10000};
 const repoNames=['commit','commitmentFingerprint','mapCommitment','heldThroughMine','heldCentsForProject','heldCurrenciesForProject','listCommitments',...(repoSrc.includes('function cashAuthorityTimeState(')?['authorityInstant','cashAuthorityTimeState']:[])];
 const commitRefused=repoSrc.slice(repoSrc.indexOf('class CommitRefused'),repoSrc.indexOf('\n}\n',repoSrc.indexOf('class CommitRefused'))+3);
 if(opt.grantStart!==undefined)authorityRow.startsAt=opt.grantStart;
 if(opt.grantExpiry!==undefined)authorityRow.expiresAt=opt.grantExpiry;
 db.prepare('UPDATE cash_authorities SET starts_at=?,expires_at=? WHERE id=?').run(authorityRow.startsAt,authorityRow.expiresAt,'g');
 const repo=compile(repoNames.map(x=>sourceFn(repoSrc,x)).join('\n')+'\n'+commitRefused,{getDb:()=>dbapi,newId:p=>p+'-'+ ++idx,cashAuthorityNow:()=>at,getAuthority:async()=>authorityRow,serializeCash:async(p,c,f)=>actualLock(p,c,async()=>{let r=await f();if(opt.failCommit)throw Error('controlled commit failure');return r}),createHash},repoNames);
 // Independent controlled SQLite stop ledger simulates another control writer's committed rows,
 // kept outside the cash rollback. Both the native reader and native event writer run.
 const stopDb=new DatabaseSync(':memory:');
 stopDb.exec('CREATE TABLE cash_events(id,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at)');
 const stopApi={all:async(q,p)=>{if(failStop)throw Error('controlled inaccessible stop ledger');return stopDb.prepare(q).all(...p)},run:async(q,p)=>stopDb.prepare(q).run(...p)};
 const cashrepo=compileFns(mode,{getDb:()=>stopApi,newId:p=>p+'-'+ ++idx,nowIso:()=>at,parseJson:JSON.parse,toJson:JSON.stringify},['cashNow','mapEvent','recordCashEvent','cashEventsOfKindInProject']);
 const auditRepo=compileFns(mode,{getDb:()=>dbapi,newId:p=>p+'-'+ ++idx,nowIso:()=>at,parseJson:JSON.parse,toJson:JSON.stringify},['cashNow','recordCashEvent']);
 const authority=compileFns(auth,{...cashrepo,serializeCash:async (_p,_s,f)=>f(),cashAuthorityTimeState:repo.cashAuthorityTimeState,EMERGENCY_STOP_KIND:'AUTHORITY_EMERGENCY_STOP',EMERGENCY_RESUME_KIND:'AUTHORITY_EMERGENCY_RESUME'},['setEmergencyStop','emergencyStopOn']);
 async function setStop(on){stop=on; at=new Date(Date.parse(at)+1000).toISOString();await authority.setEmergencyStop({projectId:'p',on,actorUserId:'CONTROLLED',reason:'controlled'})}
 const check=async(p,o)=>{checksRead++;if(opt.stopDuringFinalAuthorityRead&&checksRead===(opt.unlinked?2:3)){const prior=await authority.emergencyStopOn('p');await setStop(true);return {ok:!prior,authority:authorityRow,policyVersion:'v',reason:'controlled'}}; if(!o?.record&&o&&opt.failAuth)throw Error('controlled unavailable authority');return {ok:!await authority.emergencyStopOn('p'),authority:{...authorityRow,id:grant},policyVersion:'v',reason:'controlled stop'}};
 // Separate controlled publication database uses native exact event-scope readers;
 // no actual planning producers, no real commit or contact.
 const pubDriver=openDriver(':memory:');
 const pubAdapter=new SqliteAdapter(pubDriver);
 pubDriver.exec("CREATE TABLE workstreams(id TEXT PRIMARY KEY, updated_at TEXT NOT NULL); INSERT INTO workstreams VALUES ('goal','2026-12-31T08:00:00Z'); CREATE TABLE workstream_events(id,workstream_id,kind,summary,detail,actor_ref,created_at)");
 const pubDb={prepare:q=>({all:(...args)=>pubDriver.all(q,args),get:(...args)=>pubDriver.get(q,args),run:(...args)=>pubDriver.run(q,args)})};
 let pubAt=0, publicationReads=0, failPub=false, failPlanningRead=false;
 const goals=new Map();
 const cards=new Map(['o','other','elsewhere'].map(id=>[id,{id,projectId:'p',offerScope:'controlled scope',priceCents:350,currency:'USD',sourceClaimId:'claim-'+id,state:'READY'}]));
 const sources=new Map([...cards.keys()].map(id=>['claim-'+id,{sourceDate:'2026-12-29',validUntil:'2027-01-01',contradictionState:'UNCHALLENGED',invalidationMetAt:null,sourceUrl:'https://example.invalid/'+id}]));
 const materialFacts=new Map([...cards.keys()].map(id=>[id,[{projectId:'p',opportunityId:id,field:'supplierCost',value:'100 cents',kind:'EVIDENCE',claimId:'claim-'+id,updatedAt:'2026-12-31T07:59:00Z'}]]));
 const agreements=new Map([...cards.keys()].map(id=>[id,[{amountCents:100,currency:'USD',deliverable:'controlled',evidenceKind:'EVIDENCE',state:'LIVE',recordedBy:'CONTROLLED'}]]));
 let failFacts=false,quantKey='quant-original',failQuant=false;
 let storedCap=500; let intentNow={intentId:'INT-PLANNING-SYSTEM',version:1,digest:'intent-1'},intentPublished={...intentNow},intentReadFailed=false;
 class ClockDate extends Date { constructor(...args){super(...(args.length?args:[at]))} static now(){return new Date(at).getTime()} }
 const financeDb=new DatabaseSync(':memory:');
 financeDb.exec("CREATE TABLE cash_money_entries(id TEXT,project_id TEXT,opportunity_id TEXT,currency TEXT,kind TEXT,amount_cents INTEGER,occurred_at TEXT,created_at TEXT)");
 let liability=0, fundingLinks=[], financialFailed=false, financeIdx=0;
 function moneyRow(kind, amount, project='p',currency='USD',opportunity='o'){financeDb.prepare('INSERT INTO cash_money_entries VALUES(?,?,?,?,?,?,?,?)').run('money-'+ ++financeIdx,project,opportunity,currency,kind,amount,'2026-12-30T08:00:00.000Z','2026-12-30T08:00:00.000Z')}
 moneyRow('CAPITAL_IN',10000);
 if(opt.pubDuringEvent==='scope-drift')moneyRow('COST',300,'p','USD','elsewhere');
 const nativeLedger=compileFns(ledgerSrc,{crypto:{createHash},getDb:()=>({all:async(q,p)=>{if(financialFailed)throw Error('controlled ledger inaccessible');return financeDb.prepare(q).all(...p)}}),Date:ClockDate},['cashPlanningBasis','currenciesInLedger','canonicalMoneyOccurrence','knownMoneyOccurrence','addKnownMoneyCents','totalsByKind','scopedGoalMoneyTotals']);
 const cash=compileFns(moneySrc,{...repo,...nativeLedger,Date:ClockDate,moduleRead:async p=>({'owedBackForProject':async()=>({owedBack:liability,inAccount:liability})})},['sum','contributionFrom','cashPosition']);
 const target={projectId:'p',currency:'USD',capitalBeforeProofCents:5000,capitalCeilingCents:5000,capitalPerWeekCents:5000,proven:false,since:'2026-12-01T00:00:00.000Z'};
 const readTarget=async()=>target;
 const spend=compileFns(spendingSrc,{...nativeLedger,...repo,Date:ClockDate,WEEK:604800000,IN_FLIGHT:new Set(['EXECUTING','DELIVERING']),listLinks:async()=>fundingLinks,publishedGoalOpeningScope:async()=>({latest:['o'],historical:['o']}),getOpportunitiesByIds:async ids=>new Map(ids.map(id=>[id,cards.get(id)])),moduleRead:async()=>({isArrangementId:()=>false})},['cents','sumCents','fundingOpeningScope','goalFundingReading','weeklyCommitments','goalFundingBasis']);
 let probCalls=0,transitioned=false,transitions=[],continueCalls=0,finalBinds=0,noticeCalls=0,afterAudit=false,lateStoredReads=0;
 const transition=async()=>{if(transitioned)return;transitioned=true;transitions.push(await contract(1000),await contract(500));};
 const onLateProbability=async()=>{probCalls++;return null;};
 const planReadySrc=fs.readFileSync(require('node:path').join(__dirname,'before/server/domain/planReady.ts'),'utf8');
 const reviewNative=compileFns(planReadySrc,{},['sameExecutor','reviewProblem']);
 const imports={'../../domain/planReady.ts':reviewNative,'../goals/planReady.ts':{notifyPublishedPlanReady:async()=>{noticeCalls++}},'../failureMemory/cycles.ts':{planningCompletion:async()=>null},'../intent/planning.ts':{finalizationClaim:()=>({}),producerOf:()=> 'BRAIN'},'../../repos/cashJourney.ts':{agreementsForMany:async ids=>new Map(ids.map(id=>[id,agreements.get(id)??[]]))},'./revisionModel.ts':{revisionEvidenceFingerprint:async()=>{if(failQuant)throw Error('controlled unreadable forecast inputs');return quantKey}},'./sessionPlanning.ts':{},'../goals/plan.ts':{requiredProbabilityFor:onLateProbability},'../../domain/instructionFidelity.ts':{contractTermViolations:()=>[],contractWeakenings:()=>[],headerOf:x=>x,milestoneOf:()=>null}};
 const canonical=compileFns(model,{createHash},['canonicalJson','sha256']);
 const sessionDeps={...nativeLedger,...cash,...spend,heldCentsForProject:repo.heldCentsForProject,readTarget,createHash,liveGoal:async id=>goals.get(id),storedTerms:async()=>{if(afterAudit&&!transitioned){lateStoredReads++;if(lateStoredReads===2&&opt.transition==='late-basis')await transition();if(lateStoredReads===2&&opt.transition==='material-basis'){transitioned=true;storedCap=900;}}return {projectId:'p',currency:'USD',proven:false,actualProgressCents:0,capitalBeforeProofCents:storedCap}},Date:ClockDate,moduleRead:async p=>{if(!(p in imports))throw Error(p);return imports[p]},...canonical,
   getOpportunitiesByIds:async ids=>new Map(ids.filter(id=>cards.has(id)).map(id=>[id,cards.get(id)])),cardFactsForMany:async ids=>{if(failFacts)throw Error('controlled unavailable facts');return new Map(ids.map(id=>[id,materialFacts.get(id)??[]]))},
   fidelity:async()=>({governing:async()=>intentNow,intentGate:async()=>({verdict:'PASS',intent:intentNow,structural:'CONTROLLED',violations:[]}),bindArtifact:async kind=>{if(kind==='PLAN')finalBinds++},reportIntentBlock:async()=>({bound:[]}),referee:async()=>({verdict:'ACCEPTED'}),refereePlanningEvaluator:async()=>({verdict:'ACCEPTED'}),refereeRef:{plan:()=> 'controlled-plan'},auditAndRoute:async()=>{if(opt.transition==='audit')await transition();afterAudit=true;if(opt.transition==='new-check'&&!transitioned){transitioned=true;await reg.recordWorkstreamEvent({workstreamId:'goal',kind:'PLANNING_CHECK',summary:'controlled replacement check',detail:{...lastCheckDetail},actorRef:'brain:session-planning'})}return null},intentHeaders:async()=>{if(intentReadFailed)throw Error('controlled owner intent unreadable');return {governing:intentNow}}}),workstreamEventsOfKind:async(...args)=>reg.workstreamEventsOfKind(...args),allWorkstreamEventsOfKind:async(...args)=>reg.allWorkstreamEventsOfKind(...args),PLANNING_EVENTS:{revision:'PLANNING_REVISION',contract:'PLANNING_CONTRACT',invalidated:'PLANNING_INVALIDATED',check:'PLANNING_CHECK',review:'PLANNING_REVIEW',final:'PLANNING_FINAL'},SINCE_EVER:'1970-01-01T00:00:00.000Z',
   claimSources:async ids=>new Map(ids.filter(id=>sources.has(id)).map(id=>[id,sources.get(id)])),readinessOfCard:()=>null};
 const domain=compile(domainSrc.replace(/^import .*$/gm,'').replace(/^export type \{.*$/gm,''),{createHash},['canonical','digestOf','contractDigest','sameTerms','contractChanges','financialQualification']);
 const weighed=compileFns(contact,{},['weighedBy']);
 function planningEvent(goalId,kind,detail){
  const n=++pubAt;
  pubDb.prepare('INSERT INTO workstream_events VALUES(?,?,?,?,?,?,?)').run('event-'+String(n).padStart(5,'0'),goalId,kind,'controlled',JSON.stringify(detail),'CONTROLLED',pubClock(n))
 }
 function pubClock(n){return new Date(Date.parse('2026-12-31T08:00:00.000Z')+n*1000).toISOString()}
 let failKind=null,writeInterrupted=false,dropLegacyInvalidation=false;const pubApi={all:async(q,p)=>pubAdapter.all(q,p),get:async(q,p)=>pubAdapter.get(q,p),run:async(q,p)=>{if(failKind && Array.isArray(p) && p.includes(failKind)){failKind=null;throw Error('controlled interruption before writer append')}return pubAdapter.run(q,p)},transaction:async fn=>pubAdapter.transaction(fn)};
 const reg=compileFns(register,{getDb:()=>pubApi,parseJson:JSON.parse,newId:()=> 'event-'+String(++pubAt).padStart(5,'0'),nowIso:()=>pubClock(pubAt),toJson:JSON.stringify},['mapEvent','recordWorkstreamEvent','workstreamEventsOfKind','workstreamEventsMentioning','allWorkstreamEventsOfKind','planningAdmissionEventIds','serializePlanningAuthority']);
 let lastCheckDetail=null;
 const names=['checkedEvent','recordedReview','reviewCheckProblem','checkedIndependentReviews','refusedPassesFrom','recordOf','openingRecords','claimDateBoundary','claimSourceAdmissible','openingBasisKey','publishedPlanEvidenceIdentity','planFinancialFeedback','publishedPlanFinancialIdentity','events','revisionIntentStamp','intentDrift','admissionIntentIdentity','publishedPlanIntentIdentity','planBasis','basisChanges','currentContract','revisions','activeIndependentReviews','planningState','establishContract','finalizePlan','refusedPasses',...(session.includes('function revisionContractEpochProblem(')?['revisionContractEpochProblem']:[])];
 const sessionText=session.match(/^const OPENING_FIELDS = .*$/m)[0]+'\n'+session.match(/^const fingerprint = .*$/m)[0]+'\n'+session.match(/^const actorOf = .*$/m)[0]+'\n'+names.map(n=>sourceFn(session,n)).join('\n');
 // Contract interpretation, owner/referee and qualification are permissive controlled
 // doubles: only actual contract state/identity, planning basis, history and action
 // admission are under test. No commercial claim is made.
 Object.assign(sessionDeps,domain,weighed,{recordWorkstreamEvent:reg.recordWorkstreamEvent,serializePlanningAuthority:reg.serializePlanningAuthority,
  contractMismatches:()=>[],wordMismatches:()=>[],readContractTerms:async()=>({}),ownerWordsFor:async(_g,words)=>words,refereeHold:async()=>null,
  PlanningRefusal:class extends Error{},principalOf:x=>x,sameExecutor:reviewNative.sameExecutor,withExecutors:async steps=>steps,fulfilmentOf:async()=>[],continuePlanning:async()=>{continueCalls++;return {continuation:'controlled read'}}});
 const planning=imports['./sessionPlanning.ts']=compile(sessionText,sessionDeps,names);
 const gate=compileFns(contact,{...reg,PUBLISHED_PLAN_EVENT:'PLANNING_FINAL',moduleRead:sessionDeps.moduleRead,getWorkstream:async id=>goals.get(id)??null},['weighedBy','openingIdsOfPublication','publishedOpeningGoalIds','spendPublicationIdentity','publishedPlanSpendHold','publishedPlanNewActionHold']);
 const identity=async (id,excluded)=>{publicationReads++;return gate.spendPublicationIdentity(id,excluded)};
 function goal(goalId){goals.set(goalId,{id:goalId,projectId:'p',intent:'controlled owner outcome',target:{projectId:'p',setAt:'2026-12-01T00:00:00.000Z',metric:'CASH',capitalPerWeekCents:5000},executionStartedAt:'2026-12-01T00:00:00.000Z',updatedAt:'2026-12-31T08:00:00.000Z',archivedAt:null,cancelledAt:null,pausedAt:null})}
 goal('goal');
 const contract=async (cap,words='controlled original owner outcome')=>{
  storedCap=cap;
  return planning.establishContract({goalId:'goal',words,source:{kind:'OWNER_MESSAGE',ref:'controlled-message',at:'2026-12-31T07:00:00.000Z'},terms:{targetCents:1000,currency:'USD',metric:'CASH',windowDays:14,totalSpendCapCents:5000,preProofSpendCapCents:cap,exposureCapCents:5000,proofCondition:null,ownerHoursPerWeek:5,ownerPhysicalWork:'FORBIDDEN',exclusions:[],evidenceExclusions:[]},explanations:{preProofSpendCapCents:'controlled changed term'},actor:{kind:'OWNER',id:'CONTROLLED'}})
 }
 async function checkedRevision(revisionId,native=true){
  const current=await planning.currentContract('goal');
  const plan={revisionId,digest:'digest-'+revisionId,contractDigest:current.digest,stance:opt.qualifies?'EXECUTABLE':'CONDITIONAL',author:{kind:'BRAIN',id:'CONTROLLED'},strategy:{title:'controlled',why:'controlled',opportunityIds:['o']},chain:[{opportunityId:'o',missing:[]}],steps:[]};
  const basis=await planning.planBasis('goal',['o']);
  if(native){
   const line=sourceFn(session,'submitRevision').match(/^\s*await recordWorkstreamEvent\(\{ workstreamId: goalId, kind: PLANNING_EVENTS.revision,.*$/m)[0];
   const append=Function('recordWorkstreamEvent','goalId','PLANNING_EVENTS','revision','r','intentStamp','actorOf','input','contract',`return (async()=>{${line}})()`);
   await append(reg.recordWorkstreamEvent,'goal',sessionDeps.PLANNING_EVENTS,plan,plan,intentPublished,e=>`${e.kind}:${e.id}`,{actor:{kind:'BRAIN',id:'CONTROLLED'}},current);
  }else planningEvent('goal','PLANNING_REVISION',{revision:plan,intent:intentPublished});
  const key='a'.repeat(24);
  const financial=opt.qualifies?{status:'ACCEPTED',probability:{basis:'EVIDENCED_PORTFOLIO',value:0.95,lowerBound:0.9,sample:100},required:null,acceptedIds:['o'],revisionForecast:{revisionDigest:plan.digest,contractDigest:current.digest,scope:'WHOLE_PLAN',inputsKey:key,engine:{basis:'PROBABILITY',worlds:100,reach:0.9,members:['o']}}}:null;
  lastCheckDetail={revisionId,digest:plan.digest,contractDigest:current.digest,problems:[],basis,trace:{collectedInWindowCents:opt.qualifies?1200:0},brain:{completed:true,error:null,financial,...(financial?{revisionEvaluation:{modelIdentity:key,financial:structuredClone(financial),gaps:[],grounds:[]}}:{})}};
  const checkRow=await reg.recordWorkstreamEvent({workstreamId:'goal',kind:'PLANNING_CHECK',summary:'controlled checked revision',detail:lastCheckDetail,actorRef:'brain:session-planning'});
  await reg.recordWorkstreamEvent({workstreamId:'goal',kind:'PLANNING_REVIEW',summary:'controlled independent role review',detail:{review:{revisionId,revisionDigest:plan.digest,checkId:opt.wrongCheck?'wrong-check':checkRow.id,author:plan.author,reviewer:{kind:'OWNER',id:'CONTROLLED-REVIEWER'},verdict:'PASS',reasons:'controlled role only',findings:[],resolution:null,at:pubClock(pubAt+1)}},actorRef:opt.wrongActor?'owner:other':'owner:CONTROLLED-REVIEWER'});
 }
 const v1=await contract(500);await checkedRevision('rev-1');
 const before=await planning.planningState('goal',{resumePending:false});
 const initialGeneration=before.contract.version;
 const finalize=revisionId=>planning.finalizePlan({goalId:'goal',revisionId,actor:{kind:'BRAIN',id:'CONTROLLED'}});
 const result=await finalize('rev-1');
 const latest=await planning.planningState('goal',{resumePending:false});
 const firstRows=(await reg.allWorkstreamEventsOfKind('goal','PLANNING_FINAL')).length;
 const firstContinue=continueCalls,firstBinds=finalBinds,firstNotice=noticeCalls;
 let fresh=null,freshState=null;
 if(opt.transition==='late-basis'||opt.transition==='audit'){afterAudit=false;await checkedRevision('rev-2');fresh=await finalize('rev-2');freshState=await planning.planningState('goal',{resumePending:false});}
 return {qualifies:opt.qualifies,transitioned,initialGeneration,currentGeneration:latest.contract.version,restoredDigest:latest.contract.digest===v1.contract.digest,epochBefore:before.contractEpochProblem,epochAfter:latest.contractEpochProblem,result,firstRows,firstContinue,firstBinds,firstNotice,currentFinal:latest.final?.revisionId??null,staleFinal:latest.staleFinal?.revisionId??null,fresh,freshFinal:freshState?.final?.revisionId??null,finalRows:(await reg.allWorkstreamEventsOfKind('goal','PLANNING_FINAL')).length,continueCalls,finalBinds,noticeCalls,probCalls,transitions,lateStoredReads};
}
(async()=>{
 const details=[];
 for(const [name,opt] of [
 ['conditional stable',{qualifies:false}],['qualifying stable',{qualifies:true}],
 ['conditional A-B-A during completion audit',{qualifies:false,transition:'audit'}],
 ['qualifying A-B-A during last saved-basis read',{qualifies:true,transition:'late-basis'}],
 ['qualifying current check replaced during audit',{qualifies:true,transition:'new-check'}],
 ['qualifying saved-basis drift during last read',{qualifies:true,transition:'material-basis'}],
 ['qualifying wrong review check ID',{qualifies:true,wrongCheck:true}],['qualifying unauthenticated ledger actor mismatch',{qualifies:true,wrongActor:true}]
 ]){
  const r=await fixture(opt);details.push({name,...r});
  const epo=opt.transition==='late-basis'||opt.transition==='audit';
  const holds=!!(opt.transition||opt.wrongCheck||opt.wrongActor);
  ck(name+' initial valid generation',[r.initialGeneration,r.epochBefore],[1,null]);
  ck(name+' exact generation and digest',[r.transitioned,r.currentGeneration,r.restoredDigest],[!!opt.transition,epo?3:1,true]);
  ck(name+' result, final rows, continuation, artifact binding, plan notice',[r.result.published,r.result.qualifies??null,r.firstRows,r.firstContinue,r.firstBinds,r.firstNotice,r.currentFinal],holds?[false,null,0,0,0,0,null]:[true,opt.qualifies,1,1,1,opt.qualifies?1:0,'rev-1']);
  if(epo){ck(name+' old final history not appended and current generation holds old revision',[r.staleFinal,!!r.epochAfter],[null,true]);ck(name+' fresh checked current generation publishes once',[r.fresh?.published,r.fresh?.qualifies,r.freshFinal,r.finalRows,r.continueCalls,r.finalBinds,r.noticeCalls],[true,opt.qualifies,'rev-2',1,1,1,opt.qualifies?1:0]);}
 }
 console.log(JSON.stringify({classification:'CONTROLLED exact projected G2 finalizePlan, exact native check and reviewer actorRef/checkId binding, native domain financialQualification and actual registered event ledger. Controlled all evidence, reviewer principal, referee, execution capability adapter, notice/continuation/artifact effects; not authentic qualification nor PG transaction. Shared planReady native helper and SQLite driver copied from retained exact G3 local source, not independently verified G2 projection paths.',sources:files.map(path=>{const s=fs.readFileSync(path);return {path,blob:createHash('sha1').update('blob '+s.length+'\0').update(s).digest('hex')}}),passed:checks.filter(x=>x.pass).length,total:checks.length,checks,details},null,2));if(checks.some(x=>!x.pass))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1})
