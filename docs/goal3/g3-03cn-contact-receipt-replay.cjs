const fs=require('node:fs'),{stripTypeScriptTypes:strip}=require('node:module'),{DatabaseSync}=require('node:sqlite'),{createHash}=require('node:crypto');
const [effects,perform,mode]=process.argv.slice(2).map(p=>fs.readFileSync(p,'utf8'));
const fn=(s,n)=>{let a=s.search(new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m'));if(a<0)throw Error(n);return s.slice(a,s.indexOf('\n}\n',a)+3).replace(/^export /,'')};
const compile=(s,d,n)=>Function(...Object.keys(d),strip(n.map(x=>fn(s,x)).join('\n'))+'\nreturn {'+n.join(',')+'}')(...Object.values(d));
const checks=[], ck=(n,a,e)=>checks.push({name:n,actual:a,expected:e,pass:JSON.stringify(a)===JSON.stringify(e)});
async function fixture(rows,{ready=false,prior=false}={}){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE cash_events(id,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at)');
 const detail={correlationId:'cash:o:CONTACT_BUYER:one',action:'CONTACT_BUYER',occurrence:'one',retry:0,authorityId:'original',amountCents:null,stateAtSend:'READY',subjectRef:'offer-0000000000000000',terms:null,contactScope:{mechanism:'DIRECT',channel:'controlled'},contactOffer:null};
 for(let i=0;i<rows.length;i++){const [patch={},project='p',actor='BRAIN']=rows[i];db.prepare('INSERT INTO cash_events VALUES (?,?,?,?,?,?,?,?)').run(String(i),project,'o','CASH_EFFECT_INTENT',actor,'controlled',JSON.stringify({...detail,...patch}),'2026-12-30T00:00:0'+i+'Z')}
 const repo=compile(mode,{getDb:()=>({all:async(q,p)=>db.prepare(q).all(...p)}),parseJson:JSON.parse},['mapEvent','cashEventsOfKind']);
 const ef=compile(effects,{...repo,EFFECT_INTENT_KIND:'CASH_EFFECT_INTENT',PERFORMABLE_ACTIONS:['CONTACT_BUYER']},['isPerformable','termsFrom','parseCorrelation','contactScopeFrom','contactOfferFrom','intentFor']);
 let card={id:'o',projectId:'p',title:'controlled',state:ready?'READY':'EXECUTING'}, actions=prior?[{requestKey:'key',authorityId:'original'}]:[], events=[],needs=0,transition=0,authReads=0;
 const api=compile(perform,{COMMERCIAL_EFFECTS:{CONTACT_BUYER:{doing:'contact'}},getOpportunity:async()=>card,intentFor:ef.intentFor,checkCommercialAuthority:async()=>{authReads++;return {ok:true,authority:{id:'current'}}},actionContext:()=>({}),BRAIN:'BRAIN',raiseNeed:async()=>{needs++},unattributedEffectKey:()=> 'unattributed',actionKey:()=> 'key',detailFor:()=> 'controlled receipt',actionsFor:async()=>actions,beginExecution:async (input,continuation)=>{transition++;if(!input.firstAction&&(continuation?.requestKey!=='key'||continuation?.authorityId!=='original'||continuation?.receiptRef!=='controlled-confirmed'))throw Error('wrong continuation authority path');if(input.firstAction)actions.push({...input.firstAction,authorityId:'current'});card={...card,state:'EXECUTING'};return {ok:true,value:card}},IN_FLIGHT:new Set(['EXECUTING','DELIVERING']),recordAction:async input=>{actions.push(input);return {created:true,action:{id:'a'}}},recordCashEvent:async input=>events.push(input.detail),unappliedEffectKey:()=> 'unapplied',openNeedForKey:async()=>null,uncertainEffectKey:()=> 'uncertain'},['recordConfirmedEffect']);
 let result;
 try{result=await api.recordConfirmedEffect({opportunityId:'o',action:'CONTACT_BUYER',occurrence:'one',operation:{id:'op',projectId:'p',correlationId:detail.correlationId},receiptRef:'controlled-confirmed',actorRef:'BRAIN'});}catch(e){return {error:e.message}}
 return {kind:result.result.kind,created:result.created,authority:actions.map(a=>a.authorityId),needs,transition,authReads,audit:events.map(e=>e.authorizedAt)};
}
(async()=>{
 let r=await fixture([[{authorityId:'foreign'},'foreign'],[{}]]);ck('confirmed receipt uses local original grant, not foreign first',[r.kind,r.authority,r.audit],['RECORDED',['original'],['SEND']]);
 r=await fixture([[{}],[{authorityId:'different'}]]);ck('conflicting native receipt authority remains visible on a need',[r.kind,r.authority,r.needs,r.authReads],['PERFORMED_NOT_RECORDED',[],1,0]);
 r=await fixture([[{},'p','CONTROLLED']]);ck('non-native intent cannot establish original grant',[r.kind,r.authority,r.needs,r.authReads],['PERFORMED_NOT_RECORDED',[],1,0]);
 r=await fixture([[{}]],{ready:true});ck('confirmed action persisted under original grant before present execution transition',[r.kind,r.authority,r.transition,r.audit],['RECORDED',['original'],1,['SEND']]);
 r=await fixture([[{}]],{ready:true,prior:true});ck('prior actual action resumes transition without a duplicate',[r.kind,r.authority,r.transition],['RECORDED',['original'],1]);
 r=await fixture([]);ck('legacy absent intent stays explicit record-time attribution',[r.kind,r.authority,r.audit],['RECORDED',['current'],['RECORD']]);
 const r0={classification:'CONTROLLED exact native recordConfirmedEffect and intent SQL, state transition and action write doubles, no actual receipt or provider',passed:checks.filter(x=>x.pass).length,total:checks.length,checks};console.log(JSON.stringify(r0,null,2));if(r0.passed!==r0.total)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
