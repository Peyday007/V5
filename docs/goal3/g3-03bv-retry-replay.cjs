const fs=require('node:fs'), {stripTypeScriptTypes:strip}=require('node:module'), {DatabaseSync}=require('node:sqlite'), assert=require('node:assert/strict'), {createHash}=require('node:crypto');
const files=process.argv.slice(2), [oper,repoSrc,external,effects,perform,auth,mode]=files.map(f=>fs.readFileSync(f,'utf8'));
function sourceFn(s,n){const a=s.search(new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m'));if(a===-1)throw Error(n);return s.slice(a,s.indexOf('\n}\n',a)+3).replace(/^export /,'')}
function compile(s,d,n){return Function(...Object.keys(d),strip(s.replaceAll('await import(','await moduleRead(').replace(/^export /gm,''),{mode:'transform'})+'\nreturn {'+n.join(',')+'}')(...Object.values(d))}
function compileFns(s,d,n){return compile(n.map(x=>sourceFn(s,x)).join('\n'),d,n)}
const checks=[];function ck(name,a,b){try{assert.deepEqual(a,b);checks.push({name,pass:true})}catch{checks.push({name,pass:false,actual:a,expected:b})}}
async function fixture(opt={}){
 const db=new DatabaseSync(':memory:'), table=(n,cols)=>db.exec('CREATE TABLE '+n+' ('+cols+')');
 table('idempotency_operations','id TEXT PRIMARY KEY,scope_hash,key_fingerprint,namespace,namespace_version,project_id,created_by_type,created_by_id,correlation_id,work_item_id,lease_generation,request_fingerprint,fingerprint_version,state,attempt_count INTEGER,failure_category,uncertainty_reason,recover_after,result_ref,result_status,result_summary,retention_class,reserved_at,started_at,completed_at,created_at,updated_at,UNIQUE(scope_hash,key_fingerprint)');
 table('effect_attempts','id TEXT PRIMARY KEY,operation_id,attempt_number INTEGER,executor_type,executor_id,work_item_id,lease_id,lease_generation,adapter,provider_key,phase,receipt_ref,receipt_meta,started_at,ended_at,outcome,detail,request_id,UNIQUE(operation_id,attempt_number)');
 table('cash_events','id,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at');
 let at='2026-12-31T08:00:00.000Z',idx=0,calls=0,late=opt.late!==false,stop=false,heldPlan=false,grant='g',failRead=false,confirmed=false,invocations=0,recordedActions=[],seen=[];
 const clock=()=>at, tick=()=>{at=new Date(Date.parse(at)+1000).toISOString()};
 const dbapi={get:async(q,p)=>db.prepare(q).get(...p),all:async(q,p)=>{if(failRead&&q.includes('FROM effect_attempts'))throw Error('controlled unreadable ledger');return db.prepare(q).all(...p)},run:async(q,p)=>db.prepare(q).run(...p)};
 const repoNames=['mapOperation','mapAttempt','getOperation','listAttempts','operationNow','reserveOperation','retakeReleasedOperation','takeOverOperation','beginAttemptOn','armRecovery','openAttempt','markAttemptSent','closeAttempt','latestSentAttempt','failOperation','succeedOperation','markUncertain','resolveUncertain'];
 const repo=compile(repoSrc.slice(repoSrc.indexOf('export function operationNow')),{getDb:()=>dbapi,newId:p=>p+'-'+ ++idx,nowIso:clock,parseJson:JSON.parse,toJson:JSON.stringify},repoNames);
 const cashrepo=compileFns(mode,{getDb:()=>dbapi,newId:p=>p+'-'+ ++idx,nowIso:clock,parseJson:JSON.parse,toJson:JSON.stringify},['cashNow','mapEvent','recordCashEvent','cashEventsOfKind','cashEventsOfKindInProject']);
 const authority=compileFns(auth,{...cashrepo,EMERGENCY_STOP_KIND:'AUTHORITY_EMERGENCY_STOP',EMERGENCY_RESUME_KIND:'AUTHORITY_EMERGENCY_RESUME'},['setEmergencyStop','emergencyStopOn']);
 const setStop=async(on)=>{stop=on;await authority.setEmergencyStop({projectId:'p',on,actorUserId:'CONTROLLED',reason:'controlled'});};
 const adapter={name:'mock',effectClass:'EXTERNAL_OPAQUE',validate:x=>x,fingerprintInputs:x=>x,send:async()=>{calls++;return {kind:'CONFIRMED',receiptRef:'mock-confirmation'}}};
 const ext=compile(external.slice(external.indexOf('export interface ExternalRunInput')),{...repo,assertValidKey:()=>{},scopeHash:x=>JSON.stringify(x),BRAIN_BOUNDARY:'fixture',fingerprintKey:x=>x,fingerprintRequest:x=>JSON.stringify(x),FINGERPRINT_VERSION:1,openCircuit:async()=>null,deriveProviderKey:()=>null,OperationConflict:Error,OperationInProgress:Error,markAttemptSent:async id=>{await repo.markAttemptSent(id);tick();if(late){late=false;await setStop(true)}}},['runExternalEffect']);
 const api=compileFns(effects,{...cashrepo,createHash,PERFORMABLE_ACTIONS:['CONTACT_BUYER'],EFFECT_INTENT_KIND:'CASH_EFFECT_INTENT',COMMERCIAL_EFFECTS:{CONTACT_BUYER:{doing:'contact'}},performedNamespace:()=>({name:'mock',version:1,principalScope:'PROJECT'}),usableAdapter:()=>adapter,principalIdFor:()=> 'controlled',moduleRead:async p=> p.includes('contactAdmission')?{publishedPlanContactHold:async()=>heldPlan?'plan held':null}:p.includes('cashAuthority')?{liveAuthority:async()=>({id:grant,allowedActions:['CONTACT_BUYER'],prohibitions:[]})}:{emergencyStopOn:async p=>authority.emergencyStopOn(p)},runExternalEffect:ext.runExternalEffect},['effectCorrelation','commercialEffectKey','termsFrom','isPerformable','intentFor','contactScopeFrom','contactOfferFrom','preparedContactOffer','sendCommercialEffect']);
 const allOps=async()=>db.prepare('SELECT * FROM idempotency_operations').all().map(row=>({action:'CONTACT_BUYER',occurrence:'1',retry:0,operation:repo.mapOperation(row)}));
 const gate=compileFns(perform,{COMMERCIAL_EFFECTS:{CONTACT_BUYER:{doing:'contact'}},actionsFor:async()=>recordedActions,commercialOperationsFor:allOps,actionKey:()=> 'record-key',operationNow:clock,refuse:reason=>({ok:false,reason})},['sendGate']);
 const o={id:'o',projectId:'p',state:'READY',mechanism:'service',reachableChannel:'email'};
 const send=async input=>{invocations++;seen.push(input.retry);return api.sendCommercialEffect({...input})};
 const own=[...(oper.includes('function authorizationHoldNeverSent(')?['authorizationHoldNeverSent']:[]),'advanceWithinAuthority'];
 const tickFn=compileFns(oper,{...gate,listAttempts:repo.listAttempts,BRAIN:'BRAIN',CONTACT_ACTION:'CONTACT_BUYER',CONTACT_CAPABILITY:'SEND_A_MESSAGE',MAX_CONTACTS_PER_PASS:10,getCashMode:async()=>({state:'ACTIVE'}),listOpportunities:async({states})=>states.includes('READY')?[o]:[],moduleRead:async()=>({salesOrderForProject:()=>[],currentDecisionsForProject:async()=>[],publishedPlanContactHold:async()=>heldPlan?'plan held':null}),readyContactOrder:x=>x,losesMoneyOnItsFigures:()=>false,cashEngineCard:()=>({}),cardFactsFor:async()=>[],composeBuyerMessage:()=>({ok:true,to:'buyer@example.test',subject:'controlled',text:'Price: 1.00 USD'}),offerVersion:()=> 'controlled-digest',checkCommercialAuthority:async()=>!stop?{ok:true,authority:{id:grant},decisionId:'decision'}:{ok:false,reason:'stop'},actionContext:()=>({}),readCapability:async()=>({state:'PRESENT'}),alreadyContacted:async()=>confirmed,commercialOperationsFor:allOps,continuationGate:async()=>({ok:true,value:{via:null}}),prepare:async()=>({ok:true,value:{payload:{channel:'email',to:'buyer@example.test',text:'Price: 1.00 USD'},subjectRef:'controlled-digest'}}),sendCommercialEffect:send,recordEffectReceipt:async()=>{},effectDispositionOf:()=> 'controlled',applyEffectOutcome:async({outcome})=>{if(outcome.status==='CONFIRMED'){confirmed=true;recordedActions=[{requestKey:'record-key'}];}return outcome.status==='CONFIRMED'?{kind:'RECORDED',message:'mock confirmed'}:{kind:'HOLD',reason:'held'}},beginExecution:async()=>({ok:true})},own).advanceWithinAuthority;
 if(opt.early){late=false;await setStop(true);await api.sendCommercialEffect({action:'CONTACT_BUYER',occurrence:'1',retry:0,projectId:'p',opportunityId:'o',payload:{channel:'email',to:'buyer@example.test',text:'Price: 1.00 USD'},authorityId:grant,amountCents:null,stateAtSend:'READY',subjectRef:'controlled-digest',contactScope:{mechanism:'service',channel:'email'}});}
 else await tickFn('p');
 const first=(await allOps())[0]?.operation, firstRows=first?await repo.listAttempts(first.id):[];
 if(opt.mutate)await opt.mutate(db,first);
 if(opt.resume!==false){tick();await setStop(false);}
 if(opt.grantChange)grant='g2'; if(opt.planHold)heldPlan=true;
 if(opt.readFail)failRead=true; if(opt.repeatLate)late=true;
 const before={calls,invocations};
 const result=await tickFn('p');
 failRead=false; const second=(await allOps())[0]?.operation, rows=second?await repo.listAttempts(second.id):[];
 const after={calls,invocations}; const intentCount=db.prepare("SELECT count(*) n FROM cash_events WHERE kind='CASH_EFFECT_INTENT'").get().n;
 return {first,firstRows,second,rows,before,after,result,intentCount,seen};
}
(async()=>{
 let r=await fixture();ck('late stop closes exact attempt before provider invocation',[r.first.state,r.first.failureCategory,r.first.attemptCount,r.firstRows.map(x=>[x.phase,x.outcome]),r.before.calls],['RESERVED','NOT_AUTHORIZED',1,[['INTENT','FAILED']],0]);
 ck('resumed late stop reuses same occurrence and operation, exactly one mock send',[r.after.calls,r.second.id,r.second.state,r.rows.map(x=>[x.attemptNumber,x.phase]),r.intentCount,r.seen],[1,r.first.id,'SUCCEEDED',[[1,'INTENT'],[2,'CONFIRMED']],1,[0,0]]);
 r=await fixture({early:true});ck('early hold zero attempt remains resumable',[r.first.attemptCount,r.after.calls,r.second.id,r.intentCount],[0,1,r.first.id,1]);
 r=await fixture({resume:false});ck('active stop holds both provider and downstream invocation',[r.after,r.before],[r.before,r.before].slice(0,2));
 r=await fixture({planHold:true});ck('fresh plan hold still blocks resumed send',[r.after,r.before],[r.before,r.before]);
 r=await fixture({grantChange:true});ck('replacement grant cannot borrow earlier intent',[r.after.calls,r.second.failureCategory],[0,'NOT_AUTHORIZED']);
 r=await fixture({repeatLate:true});ck('repeated late stop persists second unsent row, no provider',[r.after.calls,r.second.attemptCount,r.rows.map(x=>x.phase)],[0,2,['INTENT','INTENT']]);
 for(const [name,sql] of [
 ['provider rejection NOT_AUTHORIZED',"UPDATE effect_attempts SET phase='FAILED'"],
 ['prior possibly-sent row',"UPDATE effect_attempts SET phase='SENT',ended_at=NULL,outcome=NULL"],
 ['confirmed receipt contradiction',"UPDATE effect_attempts SET receipt_ref='contradictory'"],
 ['missing row',"DELETE FROM effect_attempts"],
 ['unclosed intent',"UPDATE effect_attempts SET ended_at=NULL"],
 ['wrong correlation',"UPDATE effect_attempts SET request_id='cash:foreign:CONTACT_BUYER:1'"],
 ['bad attempt number',"UPDATE effect_attempts SET attempt_number=2"],
 ['unproved closure detail',"UPDATE effect_attempts SET detail='legacy unknown'"],
 ['backwards clock',"UPDATE effect_attempts SET ended_at='2026-01-01T00:00:00Z'"],
 ['other failure category',"UPDATE idempotency_operations SET failure_category='DEPENDENCY_UNAVAILABLE'"],
 ['terminal failure new key',"UPDATE idempotency_operations SET state='FAILED'"],
 ['zero count contradictory history',"UPDATE idempotency_operations SET attempt_count=0"],
 ]){r=await fixture({mutate:async db=>db.exec(sql)});ck(name+' remains blocked at automatic gate',r.after,r.before)}
 r=await fixture({readFail:true});ck('unavailable attempt ledger fails closed',r.after,r.before);
 r=await fixture({late:false});ck('confirmed contact history not resent on following pass',r.after.calls,1);
 console.log(JSON.stringify({classification:'CONTROLLED exact native advanceWithinAuthority/sendGate/runExternalEffect/repository operation+attempt+cash-event SQLite source slices, no real provider, mocked plan, authority grants, preparation and ancillary gates; injected stop at exact markAttemptSent boundary',sources:files.map((path,i)=>{const s=[oper,repoSrc,external,effects,perform,auth,mode][i];return {path,blob:createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex')}}),passed:checks.filter(x=>x.pass).length,total:checks.length,checks},null,2));if(checks.some(x=>!x.pass))process.exitCode=1
})().catch(e=>{console.error(e);process.exitCode=1})
