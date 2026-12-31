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
 const pubDb=new DatabaseSync(':memory:');
 pubDb.exec('CREATE TABLE workstream_events(id,workstream_id,kind,summary,detail,actor_ref,created_at)');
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
 const imports={'../../repos/cashJourney.ts':{agreementsForMany:async ids=>new Map(ids.map(id=>[id,agreements.get(id)??[]]))},'./revisionModel.ts':{revisionEvidenceFingerprint:async()=>{if(failQuant)throw Error('controlled unreadable forecast inputs');return quantKey}},'./sessionPlanning.ts':{},'../goals/plan.ts':{requiredProbabilityFor:async()=>null},'../../domain/instructionFidelity.ts':{contractTermViolations:()=>[],contractWeakenings:()=>[],headerOf:x=>x}};
 const canonical=compileFns(model,{createHash},['canonicalJson','sha256']);
 const sessionDeps={...nativeLedger,...cash,...spend,heldCentsForProject:repo.heldCentsForProject,readTarget,createHash,liveGoal:async id=>goals.get(id),storedTerms:async()=>({projectId:'p',currency:'USD',proven:false,actualProgressCents:0,capitalBeforeProofCents:storedCap}),Date:ClockDate,moduleRead:async p=>{if(!(p in imports))throw Error(p);return imports[p]},...canonical,
   getOpportunitiesByIds:async ids=>new Map(ids.filter(id=>cards.has(id)).map(id=>[id,cards.get(id)])),cardFactsForMany:async ids=>{if(failFacts)throw Error('controlled unavailable facts');return new Map(ids.map(id=>[id,materialFacts.get(id)??[]]))},
   fidelity:async()=>({governing:async()=>intentNow,intentGate:async()=>null,bindArtifact:async()=>null,intentHeaders:async()=>{if(intentReadFailed)throw Error('controlled owner intent unreadable');return {governing:intentNow}}}),workstreamEventsOfKind:async(...args)=>reg.workstreamEventsOfKind(...args),allWorkstreamEventsOfKind:async(...args)=>reg.allWorkstreamEventsOfKind(...args),PLANNING_EVENTS:{revision:'PLANNING_REVISION',contract:'PLANNING_CONTRACT',invalidated:'PLANNING_INVALIDATED',check:'PLANNING_CHECK',review:'PLANNING_REVIEW',final:'PLANNING_FINAL'},SINCE_EVER:'1970-01-01T00:00:00.000Z',
   claimSources:async ids=>new Map(ids.filter(id=>sources.has(id)).map(id=>[id,sources.get(id)])),readinessOfCard:()=>null};
 const domain=compileFns(domainSrc,{createHash},['canonical','digestOf','contractDigest','sameTerms','contractChanges']);
 const weighed=compileFns(contact,{},['weighedBy']);
 function planningEvent(goalId,kind,detail){
  const n=++pubAt;
  pubDb.prepare('INSERT INTO workstream_events VALUES(?,?,?,?,?,?,?)').run('event-'+String(n).padStart(5,'0'),goalId,kind,'controlled',JSON.stringify(detail),'CONTROLLED',pubClock(n))
 }
 function pubClock(n){return new Date(Date.parse('2026-12-31T08:00:00.000Z')+n*1000).toISOString()}
 let failKind=null,writeInterrupted=false,dropLegacyInvalidation=false;const pubApi={all:async(q,p)=>pubDb.prepare(q).all(...p),run:async(q,p)=>{if(failKind && Array.isArray(p) && p.includes(failKind)){failKind=null;throw Error('controlled interruption before writer append')}return pubDb.prepare(q).run(...p)},get:async(q,p)=>pubDb.prepare(q).get(...p)};
 const reg=compileFns(register,{getDb:()=>pubApi,parseJson:JSON.parse,newId:()=> 'event-'+String(++pubAt).padStart(5,'0'),nowIso:()=>pubClock(pubAt),toJson:JSON.stringify},['mapEvent','recordWorkstreamEvent','workstreamEventsOfKind','workstreamEventsMentioning','allWorkstreamEventsOfKind','planningAdmissionEventIds']);
 const names=['recordOf','openingRecords','claimDateBoundary','claimSourceAdmissible','openingBasisKey','publishedPlanEvidenceIdentity','planFinancialFeedback','publishedPlanFinancialIdentity','events','revisionIntentStamp','intentDrift','admissionIntentIdentity','publishedPlanIntentIdentity','planBasis','basisChanges','currentContract','revisions','activeIndependentReviews','checkedEvent','recordedReview','reviewCheckProblem','checkedIndependentReviews','planningState','establishContract',...(session.includes('function revisionContractEpochProblem(')?['revisionContractEpochProblem']:[])];
 const sessionText=session.match(/^const OPENING_FIELDS = .*$/m)[0]+'\n'+session.match(/^const fingerprint = .*$/m)[0]+'\n'+session.match(/^const actorOf = .*$/m)[0]+'\n'+names.map(n=>sourceFn(session,n)).join('\n');
 // Contract interpretation, owner/referee and qualification are permissive controlled
 // doubles: only actual contract state/identity, planning basis, history and action
 // admission are under test. No commercial claim is made.
 Object.assign(sessionDeps,domain,weighed,{recordWorkstreamEvent:reg.recordWorkstreamEvent,
  contractMismatches:()=>[],wordMismatches:()=>[],readContractTerms:async()=>({}),ownerWordsFor:async(_g,words)=>words,refereeHold:async()=>null,
  PlanningRefusal:class extends Error{},principalOf:x=>x,financialQualification:()=>({qualifies:false,reasons:['controlled conditional experiment']})});
 const planning=imports['./sessionPlanning.ts']=compile(sessionText,sessionDeps,names);
 const gate=compileFns(contact,{...reg,PUBLISHED_PLAN_EVENT:'PLANNING_FINAL',moduleRead:sessionDeps.moduleRead,getWorkstream:async id=>goals.get(id)??null},['weighedBy','openingIdsOfPublication','publishedOpeningGoalIds','spendPublicationIdentity','publishedPlanSpendHold','publishedPlanNewActionHold']);
 const identity=async (id,excluded)=>{publicationReads++;return gate.spendPublicationIdentity(id,excluded)};
 function goal(goalId){goals.set(goalId,{id:goalId,projectId:'p',intent:'controlled owner outcome',target:{projectId:'p',setAt:'2026-12-01T00:00:00.000Z',metric:'CASH',capitalPerWeekCents:5000},executionStartedAt:'2026-12-01T00:00:00.000Z',updatedAt:'2026-12-31T08:00:00.000Z',archivedAt:null,cancelledAt:null,pausedAt:null})}
 goal('goal');
 const contract=async (cap,words='controlled original owner outcome')=>{
  storedCap=cap;
  return planning.establishContract({goalId:'goal',words,source:{kind:'OWNER_MESSAGE',ref:'controlled-message',at:'2026-12-31T07:00:00.000Z'},terms:{targetCents:1000,currency:'USD',metric:'CASH',windowDays:14,totalSpendCapCents:5000,preProofSpendCapCents:cap,exposureCapCents:5000,proofCondition:null,ownerHoursPerWeek:5,ownerPhysicalWork:'FORBIDDEN',exclusions:[],evidenceExclusions:[]},explanations:{preProofSpendCapCents:'controlled changed term'},actor:{kind:'OWNER',id:'CONTROLLED'}})
 }
 async function publish(revisionId,native=false){
  const current=await planning.currentContract('goal');
  const plan={revisionId,digest:'digest-'+revisionId,contractDigest:current.digest,stance:'CONDITIONAL',author:{kind:'BRAIN',id:'CONTROLLED'},strategy:{opportunityIds:['o']},chain:[],steps:[]};
  const basis=await planning.planBasis('goal',['o']);
  if(native){
   const line=sourceFn(session,'submitRevision').match(/^\s*await recordWorkstreamEvent\(\{ workstreamId: goalId, kind: PLANNING_EVENTS.revision,.*$/m)[0];
   const append=Function('recordWorkstreamEvent','goalId','PLANNING_EVENTS','revision','r','intentStamp','actorOf','input','contract',`return (async()=>{${line}})()`);
   await append(reg.recordWorkstreamEvent,'goal',sessionDeps.PLANNING_EVENTS,plan,plan,intentPublished,e=>`${e.kind}:${e.id}`,{actor:{kind:'BRAIN',id:'CONTROLLED'}},current);
  }else planningEvent('goal','PLANNING_REVISION',{revision:plan,intent:intentPublished});
  planningEvent('goal','PLANNING_CHECK',{revisionId,digest:plan.digest,contractDigest:current.digest,problems:[],basis,brain:{completed:true,error:null,financial:null}});
  planningEvent('goal','PLANNING_FINAL',{revisionId,digest:plan.digest,contractDigest:current.digest,plan,basis,qualification:{qualifies:false}});
 }
 const v1=await contract(500);await publish('rev-1');const publicationBefore=await planning.planningState('goal',{resumePending:false});
 let transitions=[],changed=false;
 async function changePublication(change){
  if(changed)return;changed=true;
  if(change==='torn-history'){
   // Controlled legacy persisted state: the old writer committed each new contract before its invalidation append.
   // Replay actual current contract builder to derive exact digests/versions, then preserve only the native rows
   // the historical crash would have committed; no alteration to any real ledger.
   transitions.push(await contract(1000),await contract(500));
   pubDb.prepare("DELETE FROM workstream_events WHERE workstream_id=? AND kind=?").run('goal','PLANNING_INVALIDATED');
  } else if(change==='restatement'){
   transitions.push(await contract(500,'controlled equivalent owner terms'));
  } else if(change==='malformed-history'){
   const old=(await planning.currentContract('goal'));
   planningEvent('goal','PLANNING_CONTRACT',{contract:{...old,version:'1'},previous:null});
   planningEvent('goal','PLANNING_CONTRACT',{contract:old,previous:old.digest,restated:{words:'controlled'}});
  } else if(change==='conflicting-version'){
   const old=(await planning.currentContract('goal'));
   const other={...old,words:'different terms',terms:{...old.terms,preProofSpendCapCents:999}};other.digest=domain.contractDigest(other);
   planningEvent('goal','PLANNING_CONTRACT',{contract:other,previous:null});
   planningEvent('goal','PLANNING_CONTRACT',{contract:old,previous:old.digest,restated:{words:'controlled'}});
  } else if(change==='restore-contract'){
   transitions.push(await contract(1000),await contract(500));
  } else if(change==='interrupted-contract'||change==='interrupted-contract-publication'){
   failKind=change==='interrupted-contract'?'PLANNING_INVALIDATED':'PLANNING_CONTRACT';
   try { await contract(1000); } catch(e){writeInterrupted=String(e.message).includes('controlled interruption');if(!writeInterrupted)throw e;}
   const mid=await planning.currentContract('goal');transitions.push({contract:mid,writeInterrupted},await contract(500));
  } else if(change==='direct-invalidation')planningEvent('goal','PLANNING_INVALIDATED',{revisions:['rev-1']});
  else if(change==='unrelated-invalidation')planningEvent('goal','PLANNING_INVALIDATED',{revisions:['foreign-revision']});
  else if(change==='foreign-goal-invalidation')planningEvent('another-goal','PLANNING_INVALIDATED',{revisions:['rev-1']});
  else if(change==='malformed')planningEvent('goal','PLANNING_INVALIDATED',{unreadable:true});
  else throw Error('unknown case '+change);
  if(opt.contractDistractors){const cur=await planning.currentContract('goal');for(let i=0;i<501;i++)planningEvent('goal','PLANNING_CONTRACT',{contract:cur,previous:cur.digest,restated:{words:'controlled '+i}});}
  if(opt.distractors)for(let i=0;i<501;i++)planningEvent('goal','PLANNING_INVALIDATED',{revisions:['distractor-'+i]});
 }
 const commitSpend=compileFns(opps,{serializeCash:actualLock,checkCommercialAuthority:check,emergencyStopOn:authority.emergencyStopOn,actionContext:()=>({}),getOpportunity:async id=>({id,projectId:'p'}),commitCents:repo.commit,refuse:reason=>({ok:false,reason}),cashPosition:async()=>{cashRead++;if(opt.clockDuringCash)at=opt.clockDuringCash;if(opt.stopDuringCash)await setStop(true);if(opt.failStopDuringCash)failStop=true;if(opt.changeGrantDuringCash)grant='g2';if(opt.pubDuringCash)changePublication(opt.pubDuringCash);return {deployableCents:opt.overCapital?-1:2000}},spendPublicationIdentity:identity,publishedPlanSpendHold:async input=>{planRead++;return gate.publishedPlanSpendHold(input)},goalCommitmentRefusal:async()=>{limitRead++;if(opt.stopDuringLimit)await setStop(true);return opt.goalHeld?'goal limit':null},recordCashEvent:async x=>{if(failEvent)throw Error('controlled event write error');await auditRepo.recordCashEvent(x);if(opt.clockDuringAudit)at=opt.clockDuringAudit;if(opt.stopDuringEvent)await setStop(true);if(opt.pubDuringEvent)await changePublication(opt.pubDuringEvent)}},['commitSpend']).commitSpend;
 const args={projectId:'p',opportunityId:'o',action:'SPEND_FROM_ALLOWANCE',amountCents:100,purpose:'controlled obstacle',expectedResult:'controlled evidence',stopCondition:'controlled cap',idempotencyKey:'key',actorRef:'CONTROLLED'};
 const rowCount=()=>db.prepare('SELECT count(*) AS n FROM cash_commitments').get().n;
 const eventCount=()=>db.prepare('SELECT count(*) AS n FROM cash_events WHERE kind=\'CASH_COMMITTED\'').get().n;
 const first=await commitSpend(args).catch(e=>({ok:false,reason:'throw '+e.message,threw:true}));
 const firstRows=rowCount(),firstEvents=eventCount();
 const stateAfter=await planning.planningState('goal',{resumePending:false});
 const second=await commitSpend(args).catch(e=>({ok:false,reason:'throw '+e.message,threw:true}));
 const secondRows=rowCount(),secondEvents=eventCount();
 let third=null,replay=null,replacementState=null;
 if(opt.replacement){
  await publish('rev-2',opt.stampedReplacement===true);replacementState=await planning.planningState('goal',{resumePending:false});
  third=await commitSpend(args).catch(e=>({ok:false,reason:'throw '+e.message,threw:true}));
  replay=await commitSpend(args).catch(e=>({ok:false,reason:'throw '+e.message,threw:true}));
 }
 return {beforeFinal:publicationBefore.final?.revisionId??null,afterFinal:stateAfter.final?.revisionId??null,afterStale:stateAfter.staleBecause,first,firstRows,firstEvents,second,secondRows,secondEvents,third,replay,replacementFinal:replacementState?.final?.revisionId??null,finalRows:rowCount(),finalEvents:eventCount(),contractHistory:(await reg.allWorkstreamEventsOfKind('goal','PLANNING_CONTRACT')).length, v1,v2:transitions[0],v3:transitions[1],history:(await reg.allWorkstreamEventsOfKind('goal','PLANNING_INVALIDATED')).length,cappedHistory:(await reg.workstreamEventsOfKind('goal','PLANNING_INVALIDATED','1970-01-01',500)).length,cappedRev1:(await reg.workstreamEventsOfKind('goal','PLANNING_INVALIDATED','1970-01-01',500)).some(e=>Array.isArray(e.detail.revisions)&&e.detail.revisions.includes('rev-1')),allRev1:(await reg.allWorkstreamEventsOfKind('goal','PLANNING_INVALIDATED')).some(e=>Array.isArray(e.detail.revisions)&&e.detail.revisions.includes('rev-1'))};
}
(async()=>{
 const details=[];
 for(const [name,opt,expected] of [
 ['stable baseline',{},{first:true,retry:true,after:null,rows:1,events:1}],
 ['same-version equivalent restatement remains legitimate',{pubDuringEvent:'restatement'},{first:false,retry:true,after:'rev-1',rows:1,events:1}],
 ['same-version equivalent restatements over 500 remain legitimate',{pubDuringEvent:'restatement',contractDistractors:true},{first:false,retry:true,after:'rev-1',rows:1,events:1}],
 ['malformed historical generation behind latest valid contract',{pubDuringEvent:'malformed-history'},{first:false,retry:false,after:null,rows:0,events:0}],
 ['conflicting historical generation behind latest valid contract',{pubDuringEvent:'conflicting-version'},{first:false,retry:false,after:null,rows:0,events:0}],
 ['legacy torn A-B-A hidden by over 500 same-generation restatements',{pubDuringEvent:'torn-history',contractDistractors:true},{first:false,retry:false,after:null,rows:0,events:0}],
 ['legacy torn A-B-A with absent invalidation and fresh stamped revision',{pubDuringEvent:'torn-history',replacement:true,stampedReplacement:true},{first:false,retry:false,after:null,rows:0,events:0}],
 ['direct explicit invalidation',{pubDuringEvent:'direct-invalidation'},{first:false,retry:false,after:null,rows:0,events:0}],
 ['interrupted invalidation append then same terms requested',{pubDuringEvent:'interrupted-contract'},{interrupted:true}],
 ['interrupted contract publication append then same terms requested',{pubDuringEvent:'interrupted-contract-publication',replacement:true},{interrupted:true}]
 ]){
 const r=await fixture(opt);details.push({name,...r});
 ck(name+' initial publication is current',r.beforeFinal,'rev-1');
 if(expected.interrupted){
   ck(name+' actual interrupted writer and exact digest restored',[r.v2?.writeInterrupted,r.v3?.contract?.digest===r.v1?.contract?.digest],[true,true]);
   ck(name+' no externally visible changed authority without durably invalidating old revision',r.v2?.contract?.version===1 || r.allRev1,true);
   const hold=r.allRev1 || r.v2?.contract?.version!==1;
   ck(name+' first transaction atomically wrote expected rows',[r.firstRows,r.firstEvents],hold?[0,0]:[1,1]);
   ck(name+' stale admission held or unchanged contract stable and replayed',[r.first.ok,r.second.ok,r.afterFinal,r.secondRows,r.secondEvents],hold?[false,false,null,0,0]:[true,true,null,1,1]);
 } else {
   ck(name+' first transaction atomically wrote expected row counts',[r.firstRows,r.firstEvents],expected.first?[1,1]:[0,0]);
   ck(name+' outcome',[r.first.ok,r.second.ok,r.afterFinal,r.secondRows,r.secondEvents],[expected.first,expected.retry,expected.after,expected.rows,expected.events]);
 }
 if(opt.pubDuringEvent==='torn-history')ck(name+' actual native chain restored digest with no surviving rev-1 invalidation',[r.v3?.contract.digest===r.v1.contract.digest,r.v3?.contract.version,r.allRev1,r.history],[true,3,false,0]);
 if(opt.contractDistractors)ck(name+' actual contract rows exceed display cap',r.contractHistory>500,true);
 if(opt.pubDuringEvent==='restore-contract')ck(name+' actual native contract restored prior digest and previously invalidated revision',[r.v3?.contract.digest===r.v1.contract.digest,r.v3?.contract.version,r.v2?.invalidated?.includes('rev-1')],[true,3,true]);
 if(opt.distractors)ck(name+' scoped history extends beyond display cap',[r.history,r.cappedHistory,r.cappedRev1,r.allRev1],[502,500,false,true]);
 if(opt.replacement)ck(name+' replacement fresh checks on same key, idempotent one hold/audit',[r.replacementFinal,r.third?.ok,r.replay?.ok,!!r.third?.value?.id&&r.third.value.id===r.replay?.value?.id,r.third?.message,r.replay?.message,r.finalRows,r.finalEvents],['rev-2',true,true,true,'Committed.','This commitment already existed.',1,1]);
 }
 console.log(JSON.stringify({classification:'Exact native SqliteAdapter + current openDriver + serializeCash cash lock SQL and nested transaction (controlled separate planning/stop/finance databases; not shared PG stop order). CONTROLLED local exact-source G3 commitSpend, cashAuthority commit SQL/audit SQLite rollback, native register event writer/read + establishContract, digest/changes, planningState/planBasis/basisChanges, spendPublicationIdentity and publishedPlanSpendHold. Controlled goal, contract interpretation, intent/referee, qualification, capability, commercial authority and treasury serialization adapter; not actual reviewer/market/PG/effect proof. Prior fixture STOP_CONTROL pass-through, distinct native supervisor PG proof not rerun.',sources:files.map(path=>{const s=fs.readFileSync(path);return {path,blob:createHash('sha1').update('blob '+s.length+'\0').update(s).digest('hex')}}),passed:checks.filter(x=>x.pass).length,total:checks.length,checks,details},null,2));if(checks.some(x=>!x.pass))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1})
