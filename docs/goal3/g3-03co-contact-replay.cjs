'use strict';
const fs=require('node:fs'),{stripTypeScriptTypes:strip}=require('node:module'),{DatabaseSync}=require('node:sqlite'),path=require('node:path');
const d=__dirname,tag=process.argv[2]||'before',src=n=>fs.readFileSync(path.join(d,n),'utf8');
const effects=src('effects-'+tag+'.ts'),perform=src('perform-'+tag+'.ts'),mode=src('cashMode.ts'),acts=src('cashActions.ts'),opps=src('opportunities-current.ts'),authority=src('authority-current.ts');
const fn=(s,n)=>{let a=s.search(new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m'));if(a<0)throw Error(n);return s.slice(a,s.indexOf('\n}\n',a)+3).replace(/^export /,'')};
const comp=(s,deps,n)=>Function(...Object.keys(deps),strip(n.map(x=>fn(s,x)).join('\n'))+'\nreturn {'+n.join(',')+'}')(...Object.values(deps));
const checks=[],ck=(n,a,e)=>checks.push({name:n,actual:a,expected:e,pass:JSON.stringify(a)===JSON.stringify(e)});
const P='p',O='o',K='action:o:CONTACT_BUYER:one',R='controlled-confirmed',C='cash:o:CONTACT_BUYER:one',G='original';
const detail={correlationId:C,action:'CONTACT_BUYER',occurrence:'one',retry:0,authorityId:G,amountCents:null,stateAtSend:'READY',subjectRef:'offer-0000000000000000',terms:null,contactScope:{mechanism:'DIRECT',channel:'controlled'},contactOffer:null};
async function fixture(opt={}){
 const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE cash_events(id,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at);
 CREATE TABLE cash_actions(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,authority_id TEXT,action TEXT,performed_by TEXT,reference TEXT,detail TEXT,confirmed_by TEXT,request_key TEXT,created_at TEXT,UNIQUE(project_id,request_key));`);
 const events=opt.intents===undefined?[[{}]]:opt.intents;
 for(let i=0;i<events.length;i++){const [patch={},project=P,actor='BRAIN',opening=O]=events[i];db.prepare('INSERT INTO cash_events VALUES (?,?,?,?,?,?,?,?)').run('ev'+i,project,opening,'CASH_EFFECT_INTENT',actor,'controlled',JSON.stringify({...detail,...patch}),'2026-12-30T00:00:0'+i+'Z')}
 const row={projectId:P,opportunityId:O,authorityId:G,action:'CONTACT_BUYER',performedBy:'BRAIN',reference:R,detail:'controlled',confirmedBy:'BRAIN',requestKey:K};
 let count=0;const insert=(patch)=>{const a={...row,...patch};db.prepare('INSERT INTO cash_actions VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('prior'+(++count),a.projectId,a.opportunityId,a.authorityId,a.action,a.performedBy,a.reference,a.detail,a.confirmedBy,a.requestKey,'2026-12-30T00:00:00Z')};
 for(const a of opt.prior||[])insert(a);
 const getDb=()=>({all:async(q,p)=>db.prepare(q).all(...p),run:async(q,p)=>db.prepare(q).run(...p),transaction:async f=>f()});
 const repo=comp(mode,{getDb,parseJson:JSON.parse},['mapEvent','cashEventsOfKind']);
 let id=0; const ar=comp(acts,{getDb,newId:()=> 'write'+(++id),nowIso:()=> '2026-12-31T00:00:00Z'},['mapAction','recordAction','actionsFor','countActions']);
 const ef=comp(effects,{...repo,EFFECT_INTENT_KIND:'CASH_EFFECT_INTENT',PERFORMABLE_ACTIONS:['CONTACT_BUYER']},['isPerformable','termsFrom','parseCorrelation','contactScopeFrom','contactOfferFrom','intentFor']);
 const actctx=comp(authority,{},['actionContext']).actionContext,k=comp(opps,{},['actionKey']).actionKey;
 let card={id:O,projectId:P,title:'controlled',state:opt.ready?'READY':'EXECUTING',peakFundingCents:0},needs=[],closed=[],audit=[],moves=0,authReads=0,paths=[],race=false;
 const checkCommercialAuthority=async input=>{authReads++;paths.push(input.path);return {ok:!opt.deny,reason:'controlled refusal',authority:opt.deny?null:{id:'current',maxConcurrent:3},policyVersion:'controlled'}};
 const getOpportunity=async()=>card,recordCashEvent=async input=>audit.push(input);
 const recordAction=async input=>{if(opt.race&&!race){race=true;insert(opt.race)}return ar.recordAction(input)};
 const begin=comp(opps,{getOpportunity,evidenceCard:()=>({readiness:{ready:true}}),isCommercialAction:()=>true,COMMERCIAL_ACTIONS:['CONTACT_BUYER'],checkCommercialAuthority,actionContext:actctx,listOpportunities:async()=>[],getCashMode:async()=>null,cashPosition:async()=>({deployableCents:100}),goalSpendingRefusal:async()=>null,getDb,...ar,recordAction,recordCashEvent,transitionOpportunity:async()=>{moves++;card={...card,state:'EXECUTING'};return true},Refused:class extends Error{constructor(reason){super(reason);this.reason=reason}},refuse:reason=>({ok:false,reason})},['beginExecution']).beginExecution;
 const operation={id:'op',projectId:opt.opProject??P,correlationId:opt.nullCorrelation?null:C,state:'SUCCEEDED',resultRef:R};
 const deps={COMMERCIAL_EFFECTS:{CONTACT_BUYER:{doing:'contact'}},getOpportunity,intentFor:ef.intentFor,checkCommercialAuthority,actionContext:actctx,BRAIN:'BRAIN',raiseNeed:async n=>{if(!needs.some(x=>x.requestKey===n.requestKey))needs.push(n)},closeNeed:async n=>closed.push(n.needId),unattributedEffectKey:(o,id)=>'effect-unattributed:'+o+':'+id,actionKey:k,detailFor:()=> 'controlled receipt',...ar,recordAction,beginExecution:begin,IN_FLIGHT:new Set(['EXECUTING','DELIVERING']),recordCashEvent,unappliedEffectKey:()=> 'effect-unapplied:o:CONTACT_BUYER:op',openNeedForKey:async()=>({id:'uncertain'}),uncertainEffectKey:()=> 'effect-uncertain:o:op',commercialOperationsInProject:async()=>[{opportunityId:O,action:'CONTACT_BUYER',occurrence:'one',operation}],listNeeds:async()=>[],readNeedCondition:async()=>null};
 const api=comp(perform,deps,['recordConfirmedEffect','reconcileConfirmedEffects']);
 const input={opportunityId:O,action:'CONTACT_BUYER',occurrence:'one',operation,receiptRef:R,actorRef:'BRAIN'};
 let result;
 if(opt.tick){result=await api.reconcileConfirmedEffects(P);if(opt.twice)await api.reconcileConfirmedEffects(P);}
 else {result=await api.recordConfirmedEffect(input);if(opt.twice)await api.recordConfirmedEffect(input);}
 const local=db.prepare('SELECT * FROM cash_actions WHERE project_id=? AND opportunity_id=? AND request_key=?').all(P,O,K).map(a=>[a.authority_id,a.action,a.performed_by,a.reference]);
 const records=audit.filter(e=>e.kind==='CASH_ACTION_RECORDED').map(a=>a.detail.authorizedAt);
 const kind=opt.tick?(result[0]?.result??'SKIP'):result.result.kind;
 return {kind,local,needs:needs.map(n=>n.requestKey),closed:closed.length,moves,authReads,paths,records,foreign:db.prepare('SELECT COUNT(*) AS n FROM cash_actions WHERE project_id<>?').get(P).n};
}
(async()=>{
 const A=[G,'CONTACT_BUYER','BRAIN',R],B=['current','CONTACT_BUYER','BRAIN',R],Cnf='effect-attribution-conflict:o:op';
 let r;const conflict=async(name,opt)=>{r=await fixture(opt);ck(name,[r.kind,r.needs,r.closed,r.moves,r.records,r.authReads],['PERFORMED_NOT_RECORDED',[Cnf],0,0,[],0])};
 await conflict('same-key different receipt in executing state',{prior:[{reference:'other'}]});
 await conflict('same-key different original grant',{prior:[{authorityId:'current'}]});
 await conflict('same-key person action in ready state',{prior:[{performedBy:'PERSON'}],ready:true});
 await conflict('same-key different action',{prior:[{action:'QUOTE_AND_INVOICE'}]});
 await conflict('same-key insert winner is different receipt',{race:{reference:'other'}});
 await conflict('same-project key occupied by another opening',{prior:[{opportunityId:'other'}]});
 await conflict('foreign-only matching native intent is not legacy',{intents:[[{},'foreign']]});
 r=await fixture({opProject:'foreign',nullCorrelation:true});ck('foreign project no correlation must never assign receipt to this project',[r.kind,r.local,r.needs,r.closed,r.authReads],['PERFORMED_NOT_RECORDED',[],[],0,0]);
 r=await fixture({opProject:'foreign'});ck('foreign operation with correlation also stays out of local needs',[r.kind,r.local,r.needs,r.closed,r.authReads],['PERFORMED_NOT_RECORDED',[],[],0,0]);
 r=await fixture({prior:[{projectId:'foreign'}]});ck('foreign same-key action cannot suppress valid local receipt',[r.kind,r.local,r.records,r.foreign],['RECORDED',[A],['SEND'],1]);
 r=await fixture({intents:[[{},'foreign'],[{}]]});ck('foreign intent does not shadow correct local original grant',[r.kind,r.local,r.records],['RECORDED',[A],['SEND']]);
 r=await fixture({prior:[{}],ready:true});ck('exact original-key READY continuation uses current API authority without rewriting',[r.kind,r.local,r.moves,r.paths,r.records],['RECORDED',[A],1,['API'],[]]);
 r=await fixture({prior:[{}],ready:true,deny:true});ck('revoked current grant stops continuation, fact retained',[r.kind,r.local,r.moves,r.paths,r.records],['RECORDED',[A],0,['API'],[]]);
 r=await fixture({intents:[],ready:true,deny:true,prior:[{}]});ck('already-recorded genuine legacy receipt retains recorded grant, never rewrites under today',[r.kind,r.local,r.moves,r.paths,r.records],['RECORDED',[A],0,['API'],[]]);
 r=await fixture({intents:[]});ck('genuinely absent intent uses explicitly RECORD-time current grant',[r.kind,r.local,r.records],['RECORDED',[B],['RECORD']]);
 r=await fixture({intents:[[{authorityId:'foreign',correlationId:'cash:o:CONTACT_BUYER:two',occurrence:'two'},'foreign']]});ck('unrelated foreign occurrence does not block genuine legacy',[r.kind,r.local,r.records],['RECORDED',[B],['RECORD']]);
 r=await fixture({race:{}});ck('identical insert collision is valid idempotent receipt',[r.kind,r.local,r.records],['RECORDED',[A],[]]);
 r=await fixture({tick:true,prior:[{reference:'other'}]});ck('tick sees conflicting bare-key receipt instead of skipping',[r.kind,r.needs,r.closed,r.moves],['PERFORMED_NOT_RECORDED',[Cnf],0,0]);
 r=await fixture({tick:true,prior:[{}],ready:true});ck('tick resumes original READY contact without duplicate action or audit',[r.kind,r.local,r.moves,r.paths,r.records],['SKIP',[A],1,['API'],[]]);
 r=await fixture({twice:true});ck('legitimate confirmed replay writes exact once and retains original grant',[r.kind,r.local,r.records],['RECORDED',[A],['SEND']]);
 console.log(JSON.stringify({classification:'Controlled actual recordConfirmedEffect, reconcileConfirmedEffects, intentFor, beginExecution/actionContext/actionKey extracted from exact native source, actual cashEventsOfKind and native recordAction/actionsFor SQL on isolated SQLite, controlled grant/transition/needs and provider receipt, no real provider/market.',passed:checks.filter(x=>x.pass).length,total:checks.length,checks},null,2));if(checks.some(x=>!x.pass))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
