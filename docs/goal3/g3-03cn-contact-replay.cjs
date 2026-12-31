const fs=require('fs'), {stripTypeScriptTypes:strip}=require('node:module'), {DatabaseSync}=require('node:sqlite'), assert=require('assert/strict'),{createHash}=require('node:crypto');
const files=process.argv.slice(2); const [effects,external,authority,mode,perform,outreach,portfolio,clock]=files.map(f=>fs.readFileSync(f,'utf8'));
function sourceFn(s,n){const a=s.search(new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m'));if(a===-1)throw Error(n);return s.slice(a,s.indexOf('\n}\n',a)+3).replace(/^export /,'')}
function compile(s,d,n){return Function(...Object.keys(d),strip(s.replaceAll('await import(','await moduleRead('))+'\nreturn {'+n.join(',')+'}')(...Object.values(d))}
function compileFuncs(s,d,n){return compile(n.map(x=>sourceFn(s,x)).join('\n'),d,n)}
const checks=[]; function check(name,a,b){try{assert.deepEqual(a,b);checks.push({name,pass:true})}catch{checks.push({name,pass:false,actual:a,expected:b})}}
async function scenario(options){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE cash_events (id,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at)');let at='2026-12-31T00:00:00Z',id=0,provider=0,reconcile=0,grant='g',planHold=null,stopReads=0,lateRaceArmed=false,lateRaceInjected=false,stopQueries=0,failClass=null,failTerminal=null;
 const card={id:'o',projectId:'p',payer:'Buyer',reachableChannel:'buyer@example.invalid',mechanism:'DIRECT_SERVICE',title:'controlled opening',offerScope:'Controlled offer',acceptanceCondition:'accept',deliveryMethod:'email',paymentTerms:'net 7',priceCents:10000,currency:'USD',peakFundingCents:2000,state:'READY',duplicateOfId:null,updatedAt:at};
 db.exec('CREATE TABLE cash_opportunities (id, card)');
 db.prepare('INSERT INTO cash_opportunities VALUES (?,?)').run(card.id,JSON.stringify(card));
 const putPatch=patch=>{const row=db.prepare('SELECT card FROM cash_opportunities WHERE id = ?').get('o');db.prepare('UPDATE cash_opportunities SET card=? WHERE id=?').run(JSON.stringify({...JSON.parse(row.card),...patch}),'o')};
 let cardReads=0;
 const readCard=compileFuncs(portfolio,{getDb:()=>({all:async(q,p)=>{cardReads++;if(options.cardUnavailable)throw Error('controlled card read unavailable');return db.prepare(q).all(...p)}}),mapOpportunity:row=>JSON.parse(row.card)},['getOpportunity']).getOpportunity;
 const compose=compileFuncs(outreach,{EMAIL_IN_TEXT:/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,ADDRESS:/^[^@]+@[^@]+\.[^@]+$/},['recipientFromChannel','money','composeBuyerMessage']).composeBuyerMessage;
 const cardDigest=effects.includes('function contactCardDigest(')?compileFuncs(effects,{createHash},['contactCardDigest']).contactCardDigest:undefined;
 const prep=compileFuncs(perform,{composeBuyerMessage:compose,contactCardDigest:cardDigest,createHash,refuse:r=>({ok:false,reason:r})},['prepare','offerVersion']).prepare;
 const prepared=await prep('CONTACT_BUYER',card);if(!prepared.ok)throw Error(prepared.reason);
 if(options.initialPatch)putPatch(options.initialPatch);
 const seedIntent=(patch={},project='p',actor='BRAIN',when='2026-12-30T23:59:59Z')=>{
   const detail={correlationId:'cash:o:CONTACT_BUYER:one',action:'CONTACT_BUYER',occurrence:'one',retry:0,authorityId:'g',amountCents:null,stateAtSend:'READY',subjectRef:prepared.value.subjectRef,via:null,terms:null,contactScope:{mechanism:card.mechanism,channel:card.reachableChannel},contactOffer:prepared.value.contactOffer,...patch};
   db.prepare('INSERT INTO cash_events VALUES (?,?,?,?,?,?,?,?)').run('seed-'+(++id),project,'o','CASH_EFFECT_INTENT',actor,'controlled intent',JSON.stringify(detail),when);
 };
 if(options.seedIntents) for(const row of options.seedIntents)seedIntent(...row);
 const attempts=[],op={id:'controlled-op',recoverAfter:'2026-12-31T00:15:00Z',correlationId:'mock'},rf=['cashNow','mapEvent','recordCashEvent','cashEventsOfKind','cashEventsOfKindInProject'];
 const repo=compileFuncs(mode,{nowIso:()=>at,newId:()=>String(++id),toJson:JSON.stringify,parseJson:JSON.parse,getDb:()=>({all:async(q,p)=>{const stopQuery=q.includes('WHERE project_id = ?')&&p.includes('AUTHORITY_EMERGENCY_STOP');
if(stopQuery||(q.includes('WHERE project_id = ?')&&p.includes('AUTHORITY_EMERGENCY_RESUME')))stopQueries++;
if(options.readUnavailable&&stopQuery)throw Error('controlled read failure');
const rows=db.prepare(q).all(...p);
if(options.tornStop&&lateRaceArmed&&!lateRaceInjected&&stopQuery){
 lateRaceInjected=true;
 // A resume with an earlier captured clock arrives after a second stop committed.
 // At no point after the first stop did the newest durable control say resumed.
 const ins=db.prepare('INSERT INTO cash_events VALUES (?,?,?,?,?,?,?,?)');
 ins.run('race-stop','p',null,'AUTHORITY_EMERGENCY_STOP','CONTROLLED_OWNER','second stop','{}','2026-12-31T00:00:04Z');
 ins.run('race-resume','p',null,'AUTHORITY_EMERGENCY_RESUME','CONTROLLED_OWNER','delayed resume','{}','2026-12-31T00:00:03Z');
}
return rows},run:async(q,p)=>db.prepare(q).run(...p)})},rf);
 const {cashAuthorityTimeState}=compileFuncs(clock,{},['authorityInstant','cashAuthorityTimeState']);
 const auth=compileFuncs(authority,{...repo,serializeCash:async (_project,_scope,fn)=>fn(),cashAuthorityTimeState,EMERGENCY_STOP_KIND:'AUTHORITY_EMERGENCY_STOP',EMERGENCY_RESUME_KIND:'AUTHORITY_EMERGENCY_RESUME'},['setEmergencyStop','emergencyStopOn']);
 const stop=async(on=true,projectId='p')=>auth.setEmergencyStop({projectId,on,actorUserId:'CONTROLLED_OWNER',reason:'controlled'});
 if(options.before)await stop(); if(options.foreign)await stop(true,'foreign'); if(options.resumeTie){await stop();await stop(false)} if(options.resumed){await stop();at='2026-12-31T00:00:01Z';await stop(false)}
 if(options.offsetOlder){at='2026-12-31T00:00:05Z';await stop();at='2026-12-31T01:00:04+01:00';await stop(false);at='2026-12-31T00:00:06Z'}
 if(options.offsetNewer){at='2026-12-31T00:00:05Z';await stop();at='2026-12-30T19:00:06-05:00';await stop(false);at='2026-12-31T00:00:07Z'}
 if(options.offsetTie){at='2026-12-31T00:00:05Z';await stop();at='2026-12-31T01:00:05+01:00';await stop(false);at='2026-12-31T00:00:06Z'}
 if(options.badResume){await stop();at='unreadable';await stop(false);at='2026-12-31T00:00:06Z'}
 
 if(options.stopPair){at=options.stopPair[0];await stop();at=options.stopPair[1];await stop(false);at='2026-12-31T00:00:01Z'}
 if(options.priorPossible)attempts.push({id:'prior',phase:'SENT',endedAt:null,outcome:null});
 let healthy=true,healthReads=0;
 const adapter={name:'controlled-provider',namespace:'controlled',validate:x=>x,fingerprintInputs:x=>x,health:()=>{healthReads++;return {usable:healthy,reason:'controlled configuration'}},send:async()=>{provider++;return {kind:'CONFIRMED',receiptRef:'controlled-receipt'}}};
 let registry=[adapter];
 const capabilityChange=()=>{if(options.healthChanged)healthy=false;if(options.adapterChanged)registry=[{...adapter}];if(options.adapterRemoved)registry=[]};
 const usable=compileFuncs(effects,{listAdapters:()=>registry},['usableAdapter']).usableAdapter;
 class OperationInProgress extends Error{}
 const reserveOutcome=options.replay?'REPLAY':options.uncertain?'UNCERTAIN':'RESERVED';
 const ex=compileFuncs(external,{
  OperationInProgress,assertValidKey:()=>{},scopeHash:()=> 'scope',BRAIN_BOUNDARY:'fixture',fingerprintKey:()=> 'key',fingerprintRequest:()=> 'request',FINGERPRINT_VERSION:1,nextLease:()=>op.recoverAfter,
  reserveOperation:async()=>{if(options.earlyCapabilityChange)capabilityChange();return {outcome:reserveOutcome,operation:op}},resumeUncertain:async()=>{reconcile++;return {status:'RECONCILED',operation:op,receiptRef:'prior-receipt'}},
  openCircuit:async()=>null,latestSentAttempt:async()=>attempts.filter(x=>x.phase==='SENT').at(-1)||null,
  askAboutUnknown:async()=>{reconcile++;return {status:'RECONCILED',operation:op,receiptRef:'prior-receipt'}},
  failOperation:async(i,x)=>{failClass=x.category;failTerminal=x.terminal;},getOperation:async()=>op,
  beginAttemptOn:async()=>1,armRecovery:async()=>true,deriveProviderKey:()=> 'provider-key',
  openAttempt:async()=>{const a={id:'a',phase:'INTENT',endedAt:null,outcome:null};attempts.push(a);return a},
  markAttemptSent:async()=>{attempts.at(-1).phase='SENT';at='2026-12-31T00:00:02Z';if(options.late||options.tornStop)await stop();if(options.tornStop)lateRaceArmed=true;if(options.lateGrant)grant='g2';if(options.latePlan)planHold='current plan held';if(options.latePatch)putPatch(options.latePatch);if(options.lateDelete)db.prepare('DELETE FROM cash_opportunities WHERE id=?').run('o');if(options.lateClock)at=options.lateClock;if(options.lateIntent)seedIntent(...options.lateIntent);if(options.removeIntent)db.prepare("DELETE FROM cash_events WHERE project_id='p' AND kind='CASH_EFFECT_INTENT'").run();if(!options.earlyCapabilityChange)capabilityChange();},
  operationNow:()=>at,closeAttempt:async(id,x)=>{const a=attempts.find(x=>x.id===id);Object.assign(a,x,{endedAt:at})},boundedSend:async f=>f(),sendTimeoutMs:300_000,SEND_TIMED_OUT:Symbol(),recordConfirmed:async()=>{Object.assign(attempts.at(-1),{phase:'CONFIRMED',outcome:'CONFIRMED',endedAt:at})}
 },['runExternalEffect']);
 const api=compileFuncs(effects,{...repo,createHash,PERFORMABLE_ACTIONS:['CONTACT_BUYER'],EFFECT_INTENT_KIND:'CASH_EFFECT_INTENT',COMMERCIAL_EFFECTS:{CONTACT_BUYER:{doing:'contact'}},performedNamespace:()=>({name:'controlled',version:1,principalScope:'PROJECT'}),usableAdapter:usable,principalIdFor:()=> 'controlled',moduleRead:async p=> p.includes('cashPortfolio')?{getOpportunity:readCard}:p.includes('outreach')?{composeBuyerMessage:compose}:p.includes('contactAdmission')?{publishedPlanContactHold:async()=>planHold}:p.includes('cashAuthority')?{liveAuthority:async()=>({id:grant,allowedActions:['CONTACT_BUYER'],prohibitions:[]})}:{emergencyStopOn:async p=>{stopReads++;const held=await auth.emergencyStopOn(p);if(stopReads===2&&options.finalGateClock)at=options.finalGateClock;return held}},runExternalEffect:ex.runExternalEffect},['effectCorrelation','commercialEffectKey','termsFrom','isPerformable','intentFor','contactScopeFrom','contactOfferFrom','preparedContactOffer','sendCommercialEffect','sendContactBuyer',...(cardDigest?['contactCardDigest']:[])]);
 let result;try{result=options.legacy?await api.sendContactBuyer({projectId:'p',opportunityId:'o',occurrence:'one',retry:0,payer:card.payer,channel:card.reachableChannel,authorityId:'g',stateAtSend:'READY',message:{to:prepared.value.payload.to,subject:prepared.value.payload.subject,text:prepared.value.payload.text}}):await api.sendCommercialEffect({action:'CONTACT_BUYER',projectId:'p',opportunityId:'o',occurrence:'one',retry:0,payload:prepared.value.payload,authorityId:'g',amountCents:null,stateAtSend:'READY',subjectRef:prepared.value.subjectRef,contactOffer:prepared.value.contactOffer,contactScope:{mechanism:card.mechanism,channel:card.reachableChannel},...(options.legacy?{}:{contactCardDigest:prepared.value.contactCardDigest})});}catch(e){if(!(e instanceof OperationInProgress))throw e;result={status:'IN_PROGRESS'}}
 const intentCount=db.prepare("SELECT count(*) AS n FROM cash_events WHERE kind='CASH_EFFECT_INTENT'").get().n;
 const localIntents=db.prepare("SELECT count(*) AS n FROM cash_events WHERE project_id='p' AND kind='CASH_EFFECT_INTENT'").get().n;
 const stopState=options.readUnavailable?'unavailable':await auth.emergencyStopOn('p');
 return {localIntents,cardReads,status:result.status,provider,reconcile,intentCount,attempts:attempts.map(x=>({phase:x.phase,outcome:x.outcome})),failClass,failTerminal,stopState,stopReads,stopQueries,lateRaceInjected,healthReads};
}
(async()=>{
 let r=await scenario({before:true});check('actual stop row active with standing grant',r.stopState,true);check('stop after original authorization: zero new provider calls',r.provider,0);check('initial stop: no contact intent',r.intentCount,0);check('initial stop: no attempt',r.attempts,[]);check('initial stop is releasable, not provider rejection',[r.failClass,r.failTerminal],['NOT_AUTHORIZED',false]);
 r=await scenario({late:true});check('stop after markAttemptSent persisted: zero provider invocations',r.provider,0);check('late stop retains one original contact intent',r.intentCount,1);check('late stop closed as unsent intent, not uncertain provider send',r.attempts,[{phase:'INTENT',outcome:'FAILED'}]);check('late stop is recoverable',[r.failClass,r.failTerminal],['NOT_AUTHORIZED',false]);
 r=await scenario({before:true,priorPossible:true});check('stop with prior possibly-sent operation: reconcile not resend',[r.provider,r.reconcile,r.status],[0,1,'RECONCILED']);check('prior send record retained',r.attempts,[{phase:'SENT',outcome:null}]);
 r=await scenario({resumeTie:true});check('native same-clock stop/resume ties are stopped',r.stopState,true);check('same-clock tie prevents contact',r.provider,0);
 r=await scenario({resumed:true});check('later authorized resume positive control',[r.provider,r.status,r.stopState],[1,'CONFIRMED',false]);
 r=await scenario({foreign:true});check('other-project stop not borrowed',[r.provider,r.status,r.stopState],[1,'CONFIRMED',false]);
 r=await scenario({readUnavailable:true});check('stop reader unavailable fail closed',[r.provider,r.failClass],[0,'NOT_AUTHORIZED']);check('unavailable stop reader creates no contact intent',r.intentCount,0);
 r=await scenario({before:true,replay:true});check('confirmed replay stays readable during stop, no new IO',[r.status,r.provider,r.intentCount,r.stopReads],['REPLAYED',0,0,0]);
 r=await scenario({before:true,uncertain:true});check('uncertain attempt reconcile during stop without new IO',[r.status,r.provider,r.reconcile,r.intentCount,r.stopReads],['RECONCILED',0,1,0,0]);
 r=await scenario({lateGrant:true});check('existing late grant replacement stays held',[r.provider,r.failClass],[0,'NOT_AUTHORIZED']);
 r=await scenario({latePlan:true});check('existing late plan invalidation stays held',[r.provider,r.failClass],[0,'NOT_AUTHORIZED']);
 r=await scenario({});check('no stop positive control',[r.provider,r.status,r.intentCount],[1,'CONFIRMED',1]);
 r=await scenario({tornStop:true});check('split-read race reached exact boundary',r.lateRaceInjected,true);check('concurrent delayed resume cannot erase newer stop',[r.provider,r.status,r.stopState],[0,'FAILED',true]);
 r=await scenario({offsetOlder:true});check('earlier offset resume does not lift stop',[r.provider,r.stopState],[0,true]);
 r=await scenario({offsetNewer:true});check('later offset resume lifts stop',[r.provider,r.stopState],[1,false]);
 r=await scenario({offsetTie:true});check('equal instant offset still stopped',[r.provider,r.stopState],[0,true]);
 r=await scenario({badResume:true});check('unreadable resume never clears stop',[r.provider,r.stopState],[0,true]);
 for(const [label,pair,expected] of [
 ['precise later resume',['2026-12-30T23:59:59.000001Z','2026-12-30T23:59:59.000002Z'],[1,false]],
 ['precise older resume',['2026-12-30T23:59:59.000002Z','2026-12-30T23:59:59.000001Z'],[0,true]],
 ['precise offset tie',['2026-12-30T23:59:59.000001Z','2026-12-30T18:59:59.0000010-05:00'],[0,true]],
 ['invalid calendar resume',['2026-02-28T00:00:00Z','2026-02-30T00:00:00Z'],[0,true]],
 ['timezone absent resume',['2026-12-30T00:00:00Z','2026-12-30T00:01:00'],[0,true]]]){
   r=await scenario({stopPair:pair});check(label+' at native effect boundary',[r.provider,r.stopState],expected);
 }
 r=await scenario({resumed:true});check('one snapshot query per admission/read, no extra scan',r.stopQueries,r.stopReads+1);
 for(const [label,patch] of [['state',{state:'ABANDONED'}],['recipient/channel',{reachableChannel:'changed@example.invalid'}],['payer',{payer:'Different buyer'}],['scope',{offerScope:'Different scope'}],['price',{priceCents:11000}],['currency',{currency:'CAD'}],['changed exposure',{peakFundingCents:3000}],['loss',{peakFundingCents:11000}],['identity/project',{projectId:'other'}],['mechanism',{mechanism:'OTHER'}],['duplicate',{duplicateOfId:'other'}],['delivery',{deliveryMethod:'changed method'}]]){
  r=await scenario({latePatch:patch}); check('late '+label+' change: never invoke adapter and recoverable unsent attempt',[r.provider,r.attempts,r.failClass,r.failTerminal],[0,[{phase:'INTENT',outcome:'FAILED'}],'NOT_AUTHORIZED',false]);
 }
 r=await scenario({initialPatch:{peakFundingCents:3000}});check('native prepare before late profitable exposure revision: hold before intent',[r.provider,r.intentCount,r.attempts],[0,0,[]]);
 r=await scenario({initialPatch:{priceCents:11000}});check('native prepare before price revision: hold before intent',[r.provider,r.intentCount,r.attempts],[0,0,[]]);
 r=await scenario({lateDelete:true});check('missing card after prepare is unsent',[r.provider,r.failClass],[0,'NOT_AUTHORIZED']);
 r=await scenario({cardUnavailable:true});check('card read unavailable holds before sending',[r.provider,r.intentCount,r.failClass],[0,0,'NOT_AUTHORIZED']);
 r=await scenario({latePatch:{updatedAt:'2026-12-31T00:00:02Z'}});check('unchanged content and updatedAt-only bookkeeping is admissible',[r.provider,r.status],[1,'CONFIRMED']);
 r=await scenario({legacy:true});check('legacy exact message baseline remains admissible',[r.provider,r.status],[1,'CONFIRMED']);
 r=await scenario({legacy:true,latePatch:{peakFundingCents:3000}});check('legacy first-read bound against late exposure change',[r.provider,r.failClass],[0,'NOT_AUTHORIZED']);
 r=await scenario({legacy:true,initialPatch:{priceCents:12000}});check('legacy stale message held before first intent',[r.provider,r.intentCount],[0,0]);
 r=await scenario({legacy:true,cardUnavailable:true,replay:true});check('unreadable card does not suppress confirmed replay',[r.status,r.cardReads,r.provider],['REPLAYED',0,0]);
 r=await scenario({legacy:true,cardUnavailable:true,uncertain:true});check('unreadable card does not prevent uncertain reconciliation',[r.status,r.cardReads,r.provider,r.reconcile],['RECONCILED',0,0,1]);
 for(const [label,clock] of [['less than send timeout left','2026-12-31T00:10:01Z'],['exactly send timeout left','2026-12-31T00:10:00Z'],['already past lease','2026-12-31T00:15:00Z'],['unreadable final gate clock','unreadable']]){
  r=await scenario({finalGateClock:clock});check('slow final authorization '+label+': no provider; conservative SENT awaits recovery',[r.provider,r.status,r.attempts,r.intentCount],[0,'IN_PROGRESS',[{phase:'SENT',outcome:null}],1]);
 }
 r=await scenario({finalGateClock:'2026-12-31T00:09:59Z'});check('slow final authorization with more than full send timeout remaining remains admissible',[r.provider,r.status],[1,'CONFIRMED']);
 r=await scenario({lateClock:'2026-12-31T00:10:01Z',latePlan:true});check('known current hold near lease end remains unsent and releasable; timeout budget is not required to reject',[r.provider,r.status,r.attempts,r.failClass,r.failTerminal],[0,'FAILED',[{phase:'INTENT',outcome:'FAILED'}],'NOT_AUTHORIZED',false]);
 r=await scenario({lateClock:'2026-12-31T00:15:00Z',latePlan:true});check('known current hold at expired lease must not rewrite recoverer-owned attempt',[r.provider,r.status,r.attempts],[0,'IN_PROGRESS',[{phase:'SENT',outcome:null}]]);
 for(const [name,flag] of [['unusable configuration','healthChanged'],['replaced registered adapter','adapterChanged'],['removed registered adapter','adapterRemoved']]){
  r=await scenario({[flag]:true});check('after final attempt marker '+name+': no adapter call, preserve recoverable unsent attempt',[r.provider,r.status,r.attempts,r.failClass,r.failTerminal],[0,'FAILED',[{phase:'INTENT',outcome:'FAILED'}],'NOT_AUTHORIZED',false]);
  r=await scenario({[flag]:true,earlyCapabilityChange:true});check('after reserve '+name+': no intent, no provider invocation',[r.provider,r.status,r.intentCount,r.attempts],[0,'FAILED',0,[]]);
 }
 r=await scenario({earlyCapabilityChange:true,healthChanged:true,replay:true});check('confirmed replay after capability loss still readable, no new IO',[r.status,r.provider,r.intentCount],['REPLAYED',0,0]);
 r=await scenario({earlyCapabilityChange:true,healthChanged:true,uncertain:true});check('uncertain recovery after capability loss still reconciles through original adapter',[r.status,r.provider,r.reconcile],['RECONCILED',0,1]);
 r=await scenario({earlyCapabilityChange:true,healthChanged:true,priorPossible:true});check('held new send preserves prior possibly-sent evidence and reconciles',[r.status,r.provider,r.reconcile,r.attempts],['RECONCILED',0,1,[{phase:'SENT',outcome:null}]]);
 for(const [label,seed,expected] of [
  ['foreign same grant cannot replace local original intent',[[{},'foreign']],[1,1]],
  ['foreign different grant cannot veto local new attempt',[[{authorityId:'g-foreign'},'foreign']],[1,1]],
  ['same scope native intent can be reused',[[{}]],[1,1]],
  ['equal duplicate native intents do not select new evidence',[[{}],[{}]],[1,2]],
  ['prior same authority but wrong mechanism held',[[{contactScope:{mechanism:'OTHER',channel:cardChannel()}}]],[0,1]],
  ['prior same authority but wrong offer seal held',[[{contactOffer:{amountCents:1,currency:'USD',messageDigest:'offer-0000000000000000'}}]],[0,1]],
  ['prior unstamped manually written intent held',[[{},'p','CONTROLLED']],[0,1]],
  ['contradictory later grant does not hide behind first valid row',[[{}],[{authorityId:'g2'}]],[0,2]],
  ['same occurrence/retry with contradictory correlation held',[[{correlationId:'cash:o:CONTACT_BUYER:other'}]],[0,1]],
  ['other retry is not borrowed nor a veto',[[{correlationId:'cash:o:CONTACT_BUYER:one:1',retry:1,authorityId:'g2'}]],[1,2]],
 ]){r=await scenario({seedIntents:seed});check(label,[r.provider,r.localIntents],expected)}
 function cardChannel(){return 'buyer@example.invalid'}
 r=await scenario({lateIntent:[{authorityId:'g2'},'p','BRAIN','2026-12-31T00:00:01Z']});check('late contradictory grant leaves durable intent but no new send',[r.provider,r.localIntents,r.failClass],[0,2,'NOT_AUTHORIZED']);
 r=await scenario({removeIntent:true});check('disappearing own persisted intent never calls provider',[r.provider,r.localIntents,r.failClass],[0,0,'NOT_AUTHORIZED']);
 r=await scenario({seedIntents:[[{contactScope:{mechanism:'OTHER',channel:cardChannel()}}]],priorPossible:true});check('bad earlier scope with possible send reconciles rather than resends',[r.provider,r.reconcile,r.status],[0,1,'RECONCILED']);
 r=await scenario({seedIntents:[[{authorityId:'g2'}]],replay:true});check('confirmed replay survives conflicting intent without new IO',[r.provider,r.status,r.localIntents],[0,'REPLAYED',1]);
 const out={classification:'CONTROLLED exact native prepare/outreach/sendCommercialEffect/runExternalEffect/stop reader and writer/opportunity SELECT and SQLite, native usableAdapter; controlled opportunity row mapper, operation persistence, adapter register list/health/IO and ADDRESS validator doubles; no actual provider',sources:files.map((path,i)=>{const s=[effects,external,authority,mode,perform,outreach,portfolio,clock][i];return {path,blob:createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex')}}),passed:checks.filter(c=>c.pass).length,total:checks.length,checks};console.log(JSON.stringify(out,null,2));if(out.passed!==out.total)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1})
