const fs=require('node:fs'), {stripTypeScriptTypes:strip}=require('node:module'), {DatabaseSync}=require('node:sqlite'), assert=require('node:assert/strict'), {createHash}=require('node:crypto');
const files=process.argv.slice(2), [opps,repoSrc,auth,mode]=files.map(f=>fs.readFileSync(f,'utf8'));
function sourceFn(s,n){const a=s.search(new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m'));if(a===-1)throw Error(n);return s.slice(a,s.indexOf('\n}\n',a)+3).replace(/^export /,'')}
function compile(s,d,n){return Function(...Object.keys(d),strip(s.replace(/^export /gm,''),{mode:'transform'})+'\nreturn {'+n.join(',')+'}')(...Object.values(d))}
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
 const repoNames=['commit','commitmentFingerprint','mapCommitment','heldThroughMine'];
 const commitRefused=repoSrc.slice(repoSrc.indexOf('class CommitRefused'),repoSrc.indexOf('\n}\n',repoSrc.indexOf('class CommitRefused'))+3);
 const repo=compile(repoNames.map(x=>sourceFn(repoSrc,x)).join('\n')+'\n'+commitRefused,{getDb:()=>dbapi,newId:p=>p+'-'+ ++idx,cashAuthorityNow:()=>at,getAuthority:async()=>authorityRow,serializeCash:async(p,c,f)=>{db.exec('BEGIN');try{let r=await f();if(opt.failCommit)throw Error('controlled commit failure');db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}},createHash},repoNames);
 // Independent controlled SQLite stop ledger simulates another control writer's committed rows,
 // kept outside the cash rollback. Both the native reader and native event writer run.
 const stopDb=new DatabaseSync(':memory:');
 stopDb.exec('CREATE TABLE cash_events(id,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at)');
 const stopApi={all:async(q,p)=>{if(failStop)throw Error('controlled inaccessible stop ledger');return stopDb.prepare(q).all(...p)},run:async(q,p)=>stopDb.prepare(q).run(...p)};
 const cashrepo=compileFns(mode,{getDb:()=>stopApi,newId:p=>p+'-'+ ++idx,nowIso:()=>at,parseJson:JSON.parse,toJson:JSON.stringify},['cashNow','mapEvent','recordCashEvent','cashEventsOfKindInProject']);
 const auditRepo=compileFns(mode,{getDb:()=>dbapi,newId:p=>p+'-'+ ++idx,nowIso:()=>at,parseJson:JSON.parse,toJson:JSON.stringify},['cashNow','recordCashEvent']);
 const authority=compileFns(auth,{...cashrepo,EMERGENCY_STOP_KIND:'AUTHORITY_EMERGENCY_STOP',EMERGENCY_RESUME_KIND:'AUTHORITY_EMERGENCY_RESUME'},['setEmergencyStop','emergencyStopOn']);
 async function setStop(on){stop=on; at=new Date(Date.parse(at)+1000).toISOString();await authority.setEmergencyStop({projectId:'p',on,actorUserId:'CONTROLLED',reason:'controlled'})}
 const check=async(p,o)=>{checksRead++;if(opt.stopDuringFinalAuthorityRead&&checksRead===(opt.unlinked?2:3)){const prior=await authority.emergencyStopOn('p');await setStop(true);return {ok:!prior,authority:authorityRow,policyVersion:'v',reason:'controlled'}}; if(!o?.record&&o&&opt.failAuth)throw Error('controlled unavailable authority');return {ok:!await authority.emergencyStopOn('p'),authority:{...authorityRow,id:grant},policyVersion:'v',reason:'controlled stop'}};
 const commitSpend=compileFns(opps,{checkCommercialAuthority:check,emergencyStopOn:authority.emergencyStopOn,actionContext:()=>({}),getOpportunity:async id=>({id,projectId:'p'}),commitCents:repo.commit,refuse:reason=>({ok:false,reason}),cashPosition:async()=>{cashRead++;if(opt.stopDuringCash)await setStop(true);if(opt.failStopDuringCash)failStop=true;if(opt.changeGrantDuringCash)grant='g2';return {deployableCents:opt.overCapital?-1:2000}},publishedPlanSpendHold:async()=>{planRead++;return opt.planHeld?'stale plan':null},goalCommitmentRefusal:async()=>{limitRead++;if(opt.stopDuringLimit)await setStop(true);return opt.goalHeld?'goal limit':null},recordCashEvent:async x=>{if(failEvent)throw Error('controlled event write error');await auditRepo.recordCashEvent(x);if(opt.stopDuringEvent)await setStop(true)}},['commitSpend']).commitSpend;
 const args={projectId:'p',opportunityId:opt.unlinked?null:'o',action:'SPEND_FROM_ALLOWANCE',amountCents:100,purpose:'controlled obstacle',expectedResult:'controlled evidence',stopCondition:'controlled cap',idempotencyKey:'key',actorRef:'CONTROLLED'};
 if(opt.earlyStop)await setStop(true);
 let first=await commitSpend(args).catch(e=>({ok:false,reason:'throw '+e.message,threw:true}));
 const firstRows=db.prepare('SELECT * FROM cash_commitments').all();const firstEvents=db.prepare('SELECT * FROM cash_events').all();
 if(opt.recoverAudit)failEvent=false;
 if(opt.resume){await setStop(false);opt.stopDuringCash=false;opt.stopDuringLimit=false;opt.failStopDuringCash=false;failStop=false;}
 let second=opt.retry?await commitSpend(opt.keyMismatch?{...args,amountCents:101}:args).catch(e=>({ok:false,reason:'throw '+e.message,threw:true})):null;
 const eventRows=db.prepare('SELECT * FROM cash_events').all();
 return {first,second,firstRows,firstEvents,rows:db.prepare('SELECT * FROM cash_commitments').all(),eventRows,events:eventRows.length,checksRead,cashRead,planRead,limitRead};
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
 console.log(JSON.stringify({classification:'CONTROLLED exact native commitSpend + cashAuthority.commit SQL and SQLite rollback, independent controlled SQLite emergency-stop writer/read, mocked external readers; no real spending. Native cash event INSERT on same controlled SQLite cash transaction. Independent stop ledger. Not proof of PG serialization or cross-final-read stop ordering.',sources:files.map((path,i)=>{const s=[opps,repoSrc,auth,mode][i];return {path,blob:createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex')}}),passed:checks.filter(x=>x.pass).length,total:checks.length,checks},null,2));if(checks.some(x=>!x.pass))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1})
