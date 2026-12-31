const fs=require('node:fs'), {stripTypeScriptTypes:strip}=require('node:module'), {DatabaseSync}=require('node:sqlite'), assert=require('node:assert/strict'), {createHash}=require('node:crypto');
const files=process.argv.slice(2), [opps,repoSrc,auth,mode,contact,register,session,model,ledgerSrc,moneySrc,spendingSrc]=files.map(f=>fs.readFileSync(f,'utf8'));
function sourceFn(s,n){const a=s.search(new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m'));if(a===-1)throw Error(n);return s.slice(a,s.indexOf('\n}\n',a)+3).replace(/^export /,'')}
function compile(s,d,n){return Function(...Object.keys(d),strip(s.replace(/^export /gm,'').replaceAll('await import(', 'await moduleRead('),{mode:'transform'})+'\nreturn {'+n.join(',')+'}')(...Object.values(d))}
function compileFns(s,d,n){return compile(n.map(x=>sourceFn(s,x)).join('\n'),d,n)}
const checks=[];function ck(name,a,b){try{assert.deepEqual(a,b);checks.push({name,pass:true})}catch{checks.push({name,pass:false,actual:a,expected:b})}}
async function fixture(opt={}){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE cash_commitments (id TEXT PRIMARY KEY,authority_id,project_id,opportunity_id,amount_cents INTEGER,currency,purpose,expected_result,stop_condition,idempotency_key,payload_fingerprint,state,spent_cents,settled_at,released_at,release_reason,created_by,created_at,updated_at,UNIQUE(project_id,idempotency_key));
 CREATE TABLE cash_events(id,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at);
 CREATE TABLE cash_authorities(id TEXT PRIMARY KEY,project_id,currency,policy_version,state,starts_at,expires_at,max_per_action_cents INTEGER,max_committed_cents INTEGER);
 INSERT INTO cash_authorities VALUES('g','p','USD','v','ACTIVE','2026-01-01',NULL,10000,10000);`);
 let at='2026-12-31T08:00:00.000Z',idx=0,stop=false,grant='g',checksRead=0,cashRead=0,planRead=0,limitRead=0,failStop=false,failEvent=!!opt.failEvent;
 const dbapi={all:async(q,p)=>db.prepare(q).all(...p),run:async(q,p)=>db.prepare(q).run(...p)};
 const authorityRow={id:'g',projectId:'p',currency:'USD',state:'ACTIVE',policyVersion:'v',startsAt:'2026-01-01',expiresAt:null,maxPerActionCents:10000,maxCommittedCents:10000};
 const repoNames=['commit','commitmentFingerprint','mapCommitment','heldThroughMine','heldCentsForProject','heldCurrenciesForProject','listCommitments',...(repoSrc.includes('function cashAuthorityTimeState(')?['authorityInstant','cashAuthorityTimeState']:[])];
 const commitRefused=repoSrc.slice(repoSrc.indexOf('class CommitRefused'),repoSrc.indexOf('\n}\n',repoSrc.indexOf('class CommitRefused'))+3);
 if(opt.grantStart!==undefined)authorityRow.startsAt=opt.grantStart;
 if(opt.grantExpiry!==undefined)authorityRow.expiresAt=opt.grantExpiry;
 db.prepare('UPDATE cash_authorities SET starts_at=?,expires_at=? WHERE id=?').run(authorityRow.startsAt,authorityRow.expiresAt,'g');
 const repo=compile(repoNames.map(x=>sourceFn(repoSrc,x)).join('\n')+'\n'+commitRefused,{getDb:()=>dbapi,newId:p=>p+'-'+ ++idx,cashAuthorityNow:()=>at,getAuthority:async()=>authorityRow,serializeCash:async(p,c,f)=>{db.exec('BEGIN');try{let r=await f();if(opt.failCommit)throw Error('controlled commit failure');db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}},createHash},repoNames);
 // Independent controlled SQLite stop ledger simulates another control writer's committed rows,
 // kept outside the cash rollback. Both the native reader and native event writer run.
 const stopDb=new DatabaseSync(':memory:');
 stopDb.exec('CREATE TABLE cash_events(id,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at)');
 const stopApi={all:async(q,p)=>{if(failStop)throw Error('controlled inaccessible stop ledger');return stopDb.prepare(q).all(...p)},run:async(q,p)=>stopDb.prepare(q).run(...p)};
 const cashrepo=compileFns(mode,{getDb:()=>stopApi,newId:p=>p+'-'+ ++idx,nowIso:()=>at,parseJson:JSON.parse,toJson:JSON.stringify},['cashNow','mapEvent','recordCashEvent','cashEventsOfKindInProject']);
 const auditRepo=compileFns(mode,{getDb:()=>dbapi,newId:p=>p+'-'+ ++idx,nowIso:()=>at,parseJson:JSON.parse,toJson:JSON.stringify},['cashNow','recordCashEvent']);
 const authority=compileFns(auth,{...cashrepo,cashAuthorityTimeState:repo.cashAuthorityTimeState,EMERGENCY_STOP_KIND:'AUTHORITY_EMERGENCY_STOP',EMERGENCY_RESUME_KIND:'AUTHORITY_EMERGENCY_RESUME'},['setEmergencyStop','emergencyStopOn']);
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
 let intentNow={intentId:'INT-PLANNING-SYSTEM',version:1,digest:'intent-1'},intentPublished={...intentNow},intentReadFailed=false;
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
 const imports={'../../repos/cashJourney.ts':{agreementsForMany:async ids=>new Map(ids.map(id=>[id,agreements.get(id)??[]]))},'./revisionModel.ts':{revisionEvidenceFingerprint:async()=>{if(failQuant)throw Error('controlled unreadable forecast inputs');return quantKey}},'./sessionPlanning.ts':{}};
 const canonical=compileFns(model,{createHash},['canonicalJson','sha256']);
 const sessionDeps={...nativeLedger,...cash,...spend,heldCentsForProject:repo.heldCentsForProject,readTarget,createHash,liveGoal:async id=>goals.get(id),storedTerms:async()=>({projectId:'p',currency:'USD',proven:false,actualProgressCents:0}),Date:ClockDate,moduleRead:async p=>{if(!(p in imports))throw Error(p);return imports[p]},...canonical,
   getOpportunitiesByIds:async ids=>new Map(ids.filter(id=>cards.has(id)).map(id=>[id,cards.get(id)])),cardFactsForMany:async ids=>{if(failFacts)throw Error('controlled unavailable facts');return new Map(ids.map(id=>[id,materialFacts.get(id)??[]]))},
   fidelity:async()=>({intentHeaders:async()=>{if(intentReadFailed)throw Error('controlled owner intent unreadable');return {governing:intentNow}}}),workstreamEventsOfKind:async(...args)=>reg.workstreamEventsOfKind(...args),PLANNING_EVENTS:{revision:'PLANNING_REVISION'},SINCE_EVER:'1970-01-01T00:00:00.000Z',
   claimSources:async ids=>new Map(ids.filter(id=>sources.has(id)).map(id=>[id,sources.get(id)])),readinessOfCard:()=>null};
 if(session.includes('function publishedPlanEvidenceIdentity(')){
  const names=['recordOf','openingRecords','claimDateBoundary','claimSourceAdmissible','openingBasisKey','publishedPlanEvidenceIdentity',...(session.includes('function publishedPlanFinancialIdentity(')?['planFinancialFeedback','publishedPlanFinancialIdentity']:[]),...(session.includes('function publishedPlanIntentIdentity(')?['events','revisionIntentStamp','intentDrift','admissionIntentIdentity','publishedPlanIntentIdentity']:[])];
  imports['./sessionPlanning.ts']=compile(session.match(/^const OPENING_FIELDS = .*$/m)[0]+'\n'+names.map(n=>sourceFn(session,n)).join('\n'),sessionDeps,names);
 }

 function publish(goalId, ids){ if(!pubDb.prepare("SELECT 1 FROM workstream_events WHERE workstream_id = ? AND kind = 'PLANNING_REVISION'").get(goalId)) planningEvent(goalId,'PLANNING_REVISION',{revision:{revisionId:'rev-1'},intent:intentPublished}); const n=++pubAt;pubDb.prepare('INSERT INTO workstream_events VALUES(?,?,?,?,?,?,?)').run('pub-'+n,goalId,'PLANNING_FINAL','controlled',JSON.stringify({revisionId:'rev-1',plan:{strategy:{opportunityIds:ids},chain:opt.includeOther&&goalId==='goal'?[{opportunityId:'other'}]:[]},...(opt.quant&&goalId==='goal'?{basis:{quantProjectId:'p',quantEvidence:'quant-original'}}:{})}),'CONTROLLED','2026-12-31T08:00:'+String(n).padStart(2,'0')+'.000Z')}
 function goal(goalId){goals.set(goalId,{id:goalId,projectId:'p',target:{projectId:'p',setAt:'2026-12-01T00:00:00.000Z',metric:'CASH',capitalPerWeekCents:5000},executionStartedAt:'2026-12-01T00:00:00.000Z',updatedAt:'2026-12-31T08:00:00.000Z',archivedAt:null,cancelledAt:null,pausedAt:null})}
 if(!opt.independent){goal('goal');publish('goal',['o'])}
 let changed=false; function changePublication(change){if(changed)return;changed=true;switch(change){case 'replace':publish('goal',[]);break;case 'new-scope':goal('new');publish('new',['o']);break;case 'new-final-same-opening':publish('goal',['o']);break;case 'pause':goals.get('goal').pausedAt='2026-12-31T08:01:00.000Z';break;case 'cancel':goals.get('goal').cancelledAt='2026-12-31T08:01:00.000Z';break;case 'unreadable':failPub=true;break;case 'unrelated':goal('unrelated');publish('unrelated',['elsewhere']);break;
 case 'new-revision':planningEvent('goal','PLANNING_REVISION',{revision:{revisionId:'rev-2'}});break;
 case 'new-contract':planningEvent('goal','PLANNING_CONTRACT',{contract:{digest:'contract-2'}});break;
 case 'new-check':planningEvent('goal','PLANNING_CHECK',{revisionId:'rev-1',brain:{completed:false,financial:{status:'EVALUATION_PENDING'}}});break;
 case 'new-dissent':planningEvent('goal','PLANNING_REVIEW',{review:{revisionId:'rev-1',revisionDigest:'revision-1',verdict:'REVISE'}});break;
 case 'new-invalidation':planningEvent('goal','PLANNING_INVALIDATED',{revisions:['rev-1']});break;
 case 'unrelated-revision':planningEvent('unrelated','PLANNING_REVISION',{revision:{revisionId:'rev-3'}});break;
 case 'continuation':planningEvent('goal','PLANNING_CONTINUATION',{phase:'STATE'});break;
 case 'planning-read-failure':failPlanningRead=true;break;
 case 'price-drift':cards.get('o').priceCents=525;break;
 case 'second-weighed-price':cards.get('other').priceCents=525;break;
 case 'excluded-price':cards.get('elsewhere').priceCents=525;break;
 case 'supplier-cost':materialFacts.get('o')[0].value='150 cents';break;
 case 'source-invalidated':sources.get('claim-o').invalidationMetAt=at;break;
 case 'source-expired':sources.get('claim-o').validUntil='2026-12-31T07:59:59.000Z';break;
 case 'source-contested':sources.get('claim-o').contradictionState='CONTRADICTED';break;
 case 'source-unreadable':sources.delete('claim-o');break;
 case 'source-witness-change':sources.get('claim-o').sourceUrl='https://example.invalid/other-witness';break;
 case 'agreement-changed':agreements.get('o')[0].amountCents=160;break;
 case 'same-fact-replay':materialFacts.get('o')[0].updatedAt='2026-12-31T08:00:00Z';break;
 case 'fact-read-failure':failFacts=true;break;
 case 'quant-changed':quantKey='quant-different';break;
 case 'quant-unreadable':failQuant=true;break;
 case 'cash-loss':moneyRow('COST',300);break;
 case 'cash-gain':moneyRow('SETTLEMENT',300);break;
 case 'collection':moneyRow('CUSTOMER_PAYMENT',300);break;
 case 'obligation':liability=200;break;
 case 'scope-drift':fundingLinks.push({kind:'OPPORTUNITY',ref:'elsewhere',supersededAt:null,relation:'PURSUES'});break;
 case 'foreign-money':moneyRow('COST',300,'other','USD');break;
 case 'other-currency':moneyRow('COST',300,'p','EUR');break;
 case 'basis-read-failure':financialFailed=true;break;
 case 'governing-correction':intentNow={...intentNow,version:2,digest:'intent-2'};break;
 case 'governing-read-failure':intentReadFailed=true;break;
 case 'governing-withdrawn':intentNow=null;break;
 case 'governing-same-meaning':intentNow={...intentNow,version:2};break;
 case 'other-hold':db.exec("INSERT INTO cash_commitments VALUES('otherhold','g','p','other',250,'USD','other','e','s','otherkey',NULL,'HELD',NULL,NULL,NULL,NULL,'CONTROLLED','2026-12-31T08:00:00.000Z','2026-12-31T08:00:00.000Z')");break;

 }}
 function planningEvent(goalId,kind,detail){const n=++pubAt;pubDb.prepare('INSERT INTO workstream_events VALUES(?,?,?,?,?,?,?)').run('event-'+n,goalId,kind,'controlled',JSON.stringify(detail),'CONTROLLED','2026-12-31T08:00:'+String(n).padStart(2,'0')+'.000Z')}
 const reg=compileFns(register,{getDb:()=>({all:async(q,p)=>{if(failPub)throw Error('controlled publication read failure');if(failPlanningRead&&q.includes('kind IN'))throw Error('controlled planning transition read failure');return pubDb.prepare(q).all(...p)}}),parseJson:JSON.parse},['mapEvent','workstreamEventsOfKind','workstreamEventsMentioning','allWorkstreamEventsOfKind',...(register.includes('function planningAdmissionEventIds(')?['planningAdmissionEventIds']:[])]);
 let identity=async()=>{publicationReads++;return 'native helper absent'};
 if(contact.includes('function spendPublicationIdentity(')){
 const gate=compileFns(contact,{...reg,PUBLISHED_PLAN_EVENT:'PLANNING_FINAL',moduleRead:sessionDeps.moduleRead,getWorkstream:async id=>goals.get(id)??null},['weighedBy','openingIdsOfPublication','publishedOpeningGoalIds','spendPublicationIdentity']);
 identity=async (id,excluded)=>{publicationReads++;return gate.spendPublicationIdentity(id,excluded)};
 }
 const commitSpend=compileFns(opps,{checkCommercialAuthority:check,emergencyStopOn:authority.emergencyStopOn,actionContext:()=>({}),getOpportunity:async id=>({id,projectId:'p'}),commitCents:repo.commit,refuse:reason=>({ok:false,reason}),cashPosition:async()=>{cashRead++;if(opt.clockDuringCash)at=opt.clockDuringCash;if(opt.stopDuringCash)await setStop(true);if(opt.failStopDuringCash)failStop=true;if(opt.changeGrantDuringCash)grant='g2';if(opt.pubDuringCash)changePublication(opt.pubDuringCash);return {deployableCents:opt.overCapital?-1:2000}},spendPublicationIdentity:identity,publishedPlanSpendHold:async()=>{planRead++;if(opt.pubDuringPlan)changePublication(opt.pubDuringPlan);return opt.planHeld?'stale plan':null},goalCommitmentRefusal:async()=>{limitRead++;if(opt.stopDuringLimit)await setStop(true);return opt.goalHeld?'goal limit':null},recordCashEvent:async x=>{if(failEvent)throw Error('controlled event write error');await auditRepo.recordCashEvent(x);if(opt.clockDuringAudit)at=opt.clockDuringAudit;if(opt.stopDuringEvent)await setStop(true);if(opt.pubDuringEvent)changePublication(opt.pubDuringEvent)}},['commitSpend']).commitSpend;
 const args={projectId:'p',opportunityId:opt.unlinked?null:'o',action:'SPEND_FROM_ALLOWANCE',amountCents:100,purpose:'controlled obstacle',expectedResult:'controlled evidence',stopCondition:'controlled cap',idempotencyKey:'key',actorRef:'CONTROLLED'};
 if(opt.earlyStop)await setStop(true);
 let first=await commitSpend(args).catch(e=>({ok:false,reason:'throw '+e.message,threw:true}));
 const firstPubReads=publicationReads;const firstRows=db.prepare('SELECT * FROM cash_commitments').all();const firstEvents=db.prepare('SELECT * FROM cash_events').all();
 if(opt.recoverAudit)failEvent=false;if(opt.pubAfterFirst)changePublication(opt.pubAfterFirst);
 if(opt.resume){await setStop(false);opt.stopDuringCash=false;opt.stopDuringLimit=false;opt.failStopDuringCash=false;failStop=false;}
 let second=opt.retry?await commitSpend(opt.keyMismatch?{...args,amountCents:101}:args).catch(e=>({ok:false,reason:'throw '+e.message,threw:true})):null;
 const eventRows=db.prepare('SELECT * FROM cash_events').all();
 return {first,second,firstRows,firstEvents,rows:db.prepare('SELECT * FROM cash_commitments').all(),eventRows,events:eventRows.length,firstPubReads,publicationReads,checksRead,cashRead,planRead,limitRead};
}
(async()=>{
 for(const [name,opt] of [
 ['linked stop during cash-position await',{stopDuringCash:true}],
 ['unlinked stop during cash-position await',{stopDuringCash:true,unlinked:true}],
 ['linked stop during goal-limit await',{stopDuringLimit:true}],
 ['unlinked stop during final authority judgment',{stopDuringFinalAuthorityRead:true,unlinked:true}],
 ['linked stop during final authority judgment',{stopDuringFinalAuthorityRead:true}],
 ['late stop reader failure',{failStopDuringCash:true}],
 ['late replacement grant',{changeGrantDuringCash:true}],
 ['initial stop',{earlyStop:true}],
 ['current stale plan',{planHeld:true}],
 ['over capital',{overCapital:true}],
 ['goal limit',{goalHeld:true}],
 ]){const r=await fixture(opt);ck(name+' leaves no hold, event or uncaught error',[r.first.ok,r.first.threw??false,r.rows.length,r.events],[false,false,0,0]);}
 for(const [name,opt] of [['linked fresh',{}],['unlinked fresh',{unlinked:true}]]){const r=await fixture(opt);ck(name+' keeps one authorized hold/event',[r.first.ok,r.rows.length,r.events],[true,1,1]);}
 let r=await fixture({stopDuringCash:true,retry:true,resume:true});ck('later authorized resume retries same key after rollback',[r.first.ok,r.second.ok,r.rows.length,r.events,r.cashRead],[false,true,1,1,2]);
 r=await fixture({retry:true});ck('equivalent replay never reads cash/plan/limit again or appends event',[r.first.ok,r.second.ok,r.rows.length,r.events,r.cashRead,r.planRead,r.limitRead],[true,true,1,1,1,1,1]);
 r=await fixture({retry:true,unlinked:true});ck('equivalent unlinked replay never reads cash again or appends event',[r.first.ok,r.second.ok,r.rows.length,r.events,r.cashRead],[true,true,1,1,1]);
 r=await fixture({retry:true,keyMismatch:true});ck('different payload same key remains refused',[r.first.ok,r.second.ok,r.rows.length,r.events],[true,false,1,1]);
 r=await fixture({failEvent:true});ck('failed event write rolls back the fresh new reservation and event',[r.first.ok,r.first.threw,r.rows.length,r.events],[false,true,0,0]);
 r=await fixture({failEvent:true,recoverAudit:true,retry:true});ck('same key after recovered audit write creates one matching hold+event',[r.first.ok,r.firstRows.length,r.firstEvents.length,r.second.ok,r.rows.length,r.events,r.eventRows[0]?.kind,r.eventRows[0]?.opportunity_id],[false,0,0,true,1,1,'CASH_COMMITTED','o']);
 r=await fixture({stopDuringEvent:true});ck('stop arriving during provisional event write rolls back hold and notice',[r.first.ok,r.first.threw??false,r.rows.length,r.events],[false,false,0,0]);
 r=await fixture({failCommit:true});ck('interruption after final gate but before transaction commit leaves neither row',[r.first.ok,r.first.threw,r.rows.length,r.events],[false,true,0,0]);
 r=await fixture({retry:true});ck('event content preserved once on successful replay',[r.eventRows[0]?.kind,r.eventRows[0]?.project_id,r.eventRows[0]?.opportunity_id,JSON.parse(r.eventRows[0]?.detail??'{}').amountCents,r.events],['CASH_COMMITTED','p','o',100,1]);
 for(const [name,opt] of [
 ['replacement during cash read',{pubDuringCash:'replace'}],
 ['new publication of same opening during cash read',{pubDuringCash:'new-final-same-opening'}],
 ['new dependent publication during cash read',{pubDuringCash:'new-scope',independent:true}],
 ['goal paused during cash read',{pubDuringCash:'pause'}],
 ['goal cancelled during cash read',{pubDuringCash:'cancel'}],
 ['publication read fails during cash read',{pubDuringCash:'unreadable'}],
 ['publication replaces while preflight is awaiting',{pubDuringPlan:'replace'}],
 ['publication replaces while audit write awaits',{pubDuringEvent:'replace'}],
 ]){const r=await fixture(opt);ck(name+' refuses the provisional hold',[r.first.ok,r.first.threw??false,r.rows.length,r.events],[false,false,0,0]);}
 for(const [name,opt] of [
 ['new pending revision after preflight',{pubDuringCash:'new-revision'}],
 ['new review objection while audit awaits',{pubDuringEvent:'new-dissent'}],
 ['new contract after identity read',{pubDuringPlan:'new-contract'}],
 ['new pending forecast check after preflight',{pubDuringCash:'new-check'}],
 ['new explicit invalidation after preflight',{pubDuringCash:'new-invalidation'}],
 ['planning transition query becomes unreadable after preflight',{pubDuringCash:'planning-read-failure'}],
 ]){const r=await fixture(opt);ck(name+' refuses provisional hold despite unchanged publication/goal IDs',[r.first.ok,r.first.threw??false,r.rows.length,r.events],[false,false,0,0]);}
 for(const [name,opt] of [
 ['unrelated new revision',{pubDuringCash:'unrelated-revision'}],
 ['same-goal unrelated continuation',{pubDuringCash:'continuation'}],
 ]){const r=await fixture(opt);ck(name+' does not spuriously hold',[r.first.ok,r.rows.length,r.events],[true,1,1]);}
 r=await fixture({retry:true,pubAfterFirst:'new-dissent'});ck('same-key replay after dissent remains original hold/event and performs no new planning reads',[r.first.ok,r.second.ok,r.rows.length,r.events,r.planRead,r.publicationReads===r.firstPubReads],[true,true,1,1,1,true]);
 for(const [name,opt] of [['independent opening',{independent:true}],['unrelated added publication',{pubDuringCash:'unrelated'}]]){const r=await fixture(opt);ck(name+' retains current independent/authorized hold',[r.first.ok,r.rows.length,r.events],[true,1,1]);}
 r=await fixture({retry:true,pubAfterFirst:'replace'});ck('existing key replay after publication replacement remains the one original hold/event and does not re-read the plan',[r.first.ok,r.second.ok,r.rows.length,r.events,r.planRead,r.publicationReads===r.firstPubReads],[true,true,1,1,1,true]);
 r=await fixture({retry:true,unlinked:true});ck('unlinked replay performs no publication read',[r.first.ok,r.second.ok,r.publicationReads],[true,true,0]);
 for(const [name,opt,ok] of [
 ['future start 1 us UTC',{grantStart:'2026-12-31T08:00:00.000001Z'},false],
 ['future start 999 us offset',{grantStart:'2026-12-31T10:00:00.000999+02:00'},false],
 ['valid expiry 1 us UTC',{grantExpiry:'2026-12-31T08:00:00.000001Z'},true],
 ['valid expiry 999 us offset',{grantExpiry:'2026-12-31T10:00:00.000999+02:00'},true],
 ['exact start padded fraction',{grantStart:'2026-12-31T08:00:00.000000Z'},true],
 ['past start 1ms padded',{grantStart:'2026-12-31T07:59:59.999000Z'},true],
 ['exact expiry padded fraction',{grantExpiry:'2026-12-31T10:00:00.000000+02:00'},false],
 ['future start 1ns',{grantStart:'2026-12-31T08:00:00.000000001Z'},false],
 ['invalid 24-hour fractional start',{grantStart:'2026-12-30T24:00:00.000001Z'},false],
 ['valid 24-hour midnight start',{grantStart:'2026-12-30T24:00:00.000000Z'},true],
 ['expired offset',{grantExpiry:'2026-12-31T09:00:00+02:00'},false],
 ['future offset',{grantStart:'2026-12-31T07:00:00-02:00'},false],
 ['live offset start',{grantStart:'2026-12-31T09:00:00+02:00'},true],
 ['live offset expiry',{grantExpiry:'2026-12-31T07:00:00-02:00'},true],
 ['unreadable grant expiry',{grantExpiry:'bad'},false],
 ['expiry during cash read',{grantExpiry:'2026-12-31T10:00:01+02:00',clockDuringCash:'2026-12-31T08:00:02.000Z'},false],
 ['expiry during audit',{grantExpiry:'2026-12-31T08:00:01.000Z',clockDuringAudit:'2026-12-31T08:00:02.000Z'},false]
 ]){const r=await fixture(opt);ck(name+' actual native hold/audit',[r.first.ok,r.rows.length,r.events],ok?[true,1,1]:[false,0,0]);}
 for(const [name,opt] of [
 ['price changes after preflight',{pubDuringCash:'price-drift'}],
 ['second weighed opening changes after preflight',{includeOther:true,pubDuringCash:'second-weighed-price'}],
 ['supplier costs change during audit',{pubDuringEvent:'supplier-cost'}],
 ['claim invalidated after preflight',{pubDuringCash:'source-invalidated'}],
 ['claim expires during audit',{pubDuringEvent:'source-expired'}],
 ['claim becomes contested after preflight',{pubDuringCash:'source-contested'}],
 ['claim unreadable after preflight',{pubDuringCash:'source-unreadable'}],
 ['source witness changes with stable field value',{pubDuringEvent:'source-witness-change'}],
 ['supplier agreement changes during audit',{pubDuringEvent:'agreement-changed'}],
 ['fact read fails during audit',{pubDuringEvent:'fact-read-failure'}],
 ['exact forecast evidence input changes',{quant:true,pubDuringCash:'quant-changed'}],
 ['exact forecast evidence unreadable',{quant:true,pubDuringCash:'quant-unreadable'}]
 ]){const r=await fixture(opt);ck(name+' holds despite unchanged publication/transition identity',[r.first.ok,r.first.threw??false,r.rows.length,r.events],[false,false,0,0]);}
 for(const [name,opt] of [
 ['unweighed opening changes',{pubDuringCash:'excluded-price'}],
 ['same fact replay touches row timestamp only',{pubDuringCash:'same-fact-replay'}],
 ['conditional experiment churns unrelated forecast',{pubDuringCash:'quant-changed'}],
 ['exact forecast stable',{quant:true}]
 ]){const r=await fixture(opt);ck(name+' retains current permission',[r.first.ok,r.rows.length,r.events],[true,1,1]);}
 r=await fixture({retry:true,pubAfterFirst:'source-invalidated'});ck('original commitment replay after source reversal is not a new decision',[r.first.ok,r.second.ok,r.rows.length,r.events,r.publicationReads===r.firstPubReads],[true,true,1,1,true]);
 for(const [name,opt] of [['late project cost',{pubDuringEvent:'cash-loss'}],['late settled cash',{pubDuringEvent:'cash-gain'}],['late collection',{pubDuringCash:'collection'}],['late buyer refund liability',{pubDuringEvent:'obligation'}],['late attribution of historical spend',{pubDuringEvent:'scope-drift'}],['late distinct native hold',{pubDuringEvent:'other-hold'}],['unreadable financial basis late',{pubDuringEvent:'basis-read-failure'}]]){const r=await fixture(opt);ck(name+' rolls back provisional hold and audit',[r.first.ok,r.first.threw??false,r.rows.length,r.events],[false,false,0,0]);}
 for(const [name,opt] of [['unrelated project receipt',{pubDuringEvent:'foreign-money'}],['other currency receipt',{pubDuringEvent:'other-currency'}]]){const r=await fixture(opt);ck(name+' permits stable same-scope basis',[r.first.ok,r.rows.length,r.events],[true,1,1]);}

 for(const change of ['governing-correction','governing-read-failure','governing-withdrawn']){
   const r=await fixture({pubDuringCash:change});
   ck('intent fence '+change,[r.first.ok,r.first.threw??false,r.rows.length,r.events],[false,false,0,0]);
 }
 r=await fixture({pubDuringCash:'governing-same-meaning'});ck('same owner intent material identity',[r.first.ok,r.rows.length,r.events],[true,1,1]);
 r=await fixture({retry:true,pubAfterFirst:'governing-correction'});ck('existing reservation replay despite owner correction',[r.first.ok,r.second.ok,r.rows.length,r.events,r.publicationReads],[true,true,1,1,2]);
 console.log(JSON.stringify({classification:'CONTROLLED exact native commitSpend + cashAuthority.commit SQL and SQLite rollback, independent controlled SQLite emergency-stop writer/read, native publication identity + exact SQL event-scope reads on independent controlled publication SQLite DB, mocked goal and preflight reads; no real spending. Native cash event INSERT on same controlled SQLite cash transaction. Independent stop ledger. Planning event additions are controlled late-event perturbations of immutable publication/goal preimages, not actual plan events; preflight is controlled and not full planningState. Added native openingRecords and source admissibility/canonical basis via controlled read-only card/fact/claim/agreement dependencies; quantitative fingerprint read is controlled adapter, not full native quant repo. Governing header availability/change controlled double; native revisionIntentStamp and event readers on SQLite. Not proof of PG serialization or cross-final-read stop ordering.',sources:files.map((path,i)=>{const s=[opps,repoSrc,auth,mode,contact,register,session,model,ledgerSrc,moneySrc,spendingSrc][i];return {path,blob:createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex')}}),passed:checks.filter(x=>x.pass).length,total:checks.length,checks},null,2));if(checks.some(x=>!x.pass))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1})
