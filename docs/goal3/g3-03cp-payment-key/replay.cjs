'use strict';
const fs=require('node:fs'),{stripTypeScriptTypes:strip}=require('node:module'),{DatabaseSync}=require('node:sqlite'),path=require('node:path');
const src=n=>fs.readFileSync(path.join(__dirname,n),'utf8'),tag=process.argv[2]||'before';
const perform=src('perform-'+tag+'.ts'),effects=src('effects-'+tag+'.ts'),acts=src('cashActions.ts'),mode=src('cashMode.ts'),ledger=src('cashLedger.ts'),idemp=src('idempotency.ts'),opps=src('opportunities-current.ts');
const fn=(s,n)=>{const a=s.search(new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m'));if(a<0)throw Error(n);return s.slice(a,s.indexOf('\n}\n',a)+3).replace(/^export /,'')};
const comp=(s,deps,n)=>Function(...Object.keys(deps),strip(n.map(x=>fn(s,x)).join('\n'))+'\nreturn {'+n.join(',')+'}')(...Object.values(deps));
const P='p',O='o',A='ACCEPT_PAYMENT',K='action:o:ACCEPT_PAYMENT:1',C='cash:o:ACCEPT_PAYMENT:1',R='controlled-charge-1',G='original',CUR='USD',AMT=4500;
const checks=[],ck=(name,actual,expected)=>checks.push({name,actual,expected,pass:JSON.stringify(actual)===JSON.stringify(expected)});
async function fixture(opt={}){
 const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE cash_events(id,project_id,opportunity_id,kind,actor_ref,summary,detail,created_at);
 CREATE TABLE cash_actions(id TEXT PRIMARY KEY,project_id,opportunity_id,authority_id,action,performed_by,reference,detail,confirmed_by,request_key,created_at,UNIQUE(project_id,request_key));
 CREATE TABLE idempotency_operations(id TEXT PRIMARY KEY,project_id,namespace,correlation_id,state,result_ref,created_at,updated_at);
 CREATE TABLE cash_money_entries(id,project_id,opportunity_id,commitment_id,idempotency_key,payload_fingerprint,kind,amount_cents,currency,verified_reference,funds_available_at,occurred_at,note,recorded_by,created_at);`);
 const start='2026-12-30T00:00:00Z';
 for(const [i,intent] of (!opt.legacy?(opt.intents??[{}]):[]).entries())db.prepare('INSERT INTO cash_events VALUES (?,?,?,?,?,?,?,?)').run('intent'+i,intent.project??P,O,'CASH_EFFECT_INTENT','BRAIN','controlled',JSON.stringify({correlationId:C,action:A,occurrence:'1',retry:0,authorityId:G,amountCents:AMT,stateAtSend:'EXECUTING',terms:null,...intent.detail}),start);
 if(opt.prior){const a={project:P,opening:O,grant:G,action:A,actor:'BRAIN',ref:R,...opt.priorPatch};db.prepare('INSERT INTO cash_actions VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('prior',a.project,a.opening,a.grant,a.action,a.actor,a.ref,'controlled','BRAIN',K,start)}
 if(opt.manualAudit)db.prepare('INSERT INTO cash_events VALUES (?,?,?,?,?,?,?,?)').run('manual-audit',P,O,'CASH_ACTION_RECORDED','BRAIN','confirmed',JSON.stringify({actionId:'prior',reference:R,authorityId:G,operationId:'op',paymentAmountCents:opt.manualAudit}),start);
 const operation={id:'op',projectId:opt.opProject??P,correlationId:C,state:'SUCCEEDED',resultRef:R};
 db.prepare('INSERT INTO idempotency_operations VALUES (?,?,?,?,?,?,?,?)').run('op',operation.projectId,'cash.take_payment',C,'SUCCEEDED',R,start,start);
 const m={projectId:P,opportunityId:O,currency:CUR,amount:AMT,reference:R,...opt.money};
 if(!opt.noMoney)db.prepare('INSERT INTO cash_money_entries VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('entry',m.projectId,m.opportunityId,null,'manual-key',null,'CUSTOMER_PAYMENT',m.amount,m.currency,m.reference,null,start,null,'PERSON',start);
 const getDb=()=>({all:async(q,p)=>db.prepare(q).all(...p),run:async(q,p)=>db.prepare(q).run(...p),transaction:async f=>f()});
 let seq=0;const repo=comp(mode,{getDb,parseJson:JSON.parse,toJson:JSON.stringify,newId:()=> 'event'+(++seq),nowIso:()=>start},['mapEvent','cashEventsOfKind','recordCashEvent','cashNow']);
 const ar=comp(acts,{getDb,newId:()=> 'action'+(++seq),nowIso:()=>start},['mapAction','actionsFor','recordAction']);
 const money=comp(ledger,{getDb},['mapEntry','customerPaymentByReference','moneyEntryByKey']);
 const idrepo=comp(idemp,{getDb},['mapOperation','operationsByCorrelation']);
 const ef=comp(effects,{...repo,EFFECT_INTENT_KIND:'CASH_EFFECT_INTENT',PERFORMABLE_ACTIONS:[A]},['isPerformable','termsFrom','contactScopeFrom','contactOfferFrom','parseCorrelation','intentFor']);
 const ops=comp(effects,{...idrepo,PERFORMABLE_ACTIONS:[A],NAMESPACES:['cash.take_payment'],alternativeNamespacesIn:async()=>[]},['isPerformable','parseCorrelation','commercialOperations','commercialOperationsFor','commercialOperationsInProject']);
 const card={id:O,projectId:P,currency:CUR,title:'controlled payment',state:'EXECUTING'};
 let agreements=0,closed=0,attemptedMoneyWrites=0,needs=[];
 const deps={...repo,...ar,...money,...ops,actionKey:comp(opps,{},['actionKey']).actionKey,COMMERCIAL_EFFECTS:{[A]:{doing:'taking the payment'}},BRAIN:'BRAIN',getOpportunity:async()=>card,detailFor:()=> 'controlled',intentFor:ef.intentFor,checkCommercialAuthority:async()=>({ok:true,authority:{id:'current'}}),actionContext:()=>({}),getCashMode:async()=>({currency:opt.modeCurrency??CUR}),IN_FLIGHT:new Set(['EXECUTING']),agreementFromPayment:async()=>agreements++,recordMoneyEvent:async()=>{attemptedMoneyWrites++;return {ok:false,reason:'controlled writer refusal'}},raiseNeed:async n=>needs.push(n.requestKey),closeNeed:async()=>closed++,openNeedForKey:async()=>({id:'unknown'}),unattributedEffectKey:(o,id)=>'effect-unattributed:'+o+':'+id,uncertainEffectKey:(o,id)=>'effect-uncertain:'+o+':'+id,paymentKey:(o,r)=>'payment:'+o+':'+r,listNeeds:async()=>[],readNeedCondition:async()=>null,refuse:reason=>({ok:false,reason}),operationNow:()=>start};
 const names=['recordConfirmedEffect','reconcileConfirmedEffects','sendGate','effectAttemptsFor','statusOf','toView','contactIdentityMatches','contactOperationWitness','confirmedContactOnRecord',...['paymentReceiptMatches','recordedPaymentAmount','confirmedPaymentOnLedger','paymentActionMatches','paymentActionWitness','confirmedPaymentOnRecord','paymentAttributionConflict'].filter(n=>perform.includes('function '+n+'('))];
 const api=comp(perform,deps,names);
 let result=null;
 if(opt.reader){const gate=await api.sendGate(card,A),views=await api.effectAttemptsFor(P,O);return {gate:gate.ok,...(gate.ok?{slot:gate.value.occurrence}:{}),status:views[0].status}}
 if(opt.tick){const done=await api.reconcileConfirmedEffects(P);result=done[0]?.result??'SKIP';}
 else {const done=await api.recordConfirmedEffect({opportunityId:O,action:A,occurrence:'1',operation,receiptRef:R,actorRef:'BRAIN',amountCents:opt.explicit});result=done.result.kind;}
 if(opt.afterReader){const gate=await api.sendGate(card,A),views=await api.effectAttemptsFor(P,O);const events=await repo.cashEventsOfKind(O,'CASH_ACTION_RECORDED');return {result,gate:gate.ok,status:views[0].status,amountWitness:events[0]?.detail.paymentAmountCents??null};}
 const locals=(await ar.actionsFor(O)).filter(a=>a.projectId===P);if(opt.grantCheck)return {result,grants:locals.map(a=>a.authorityId),needs};const n=locals.length;const moneyCount=db.prepare('SELECT COUNT(*) AS n FROM cash_money_entries').get().n;
 return {result,actions:n,moneyCount,agreements,closed,attemptedMoneyWrites,needs};
}
(async()=>{
 const hold={result:'PERFORMED_NOT_RECORDED',actions:0,moneyCount:1,agreements:0,closed:0,attemptedMoneyWrites:0,needs:['effect-payment-attribution-conflict:o:op']};
 const readerHold={gate:false,status:'UNRECORDED'}, readerPass={gate:true,slot:'2',status:'PERFORMED'};
 for(const [name,money] of [['other opening',{opportunityId:'other'}],['unassigned opening',{opportunityId:null}],['other currency',{currency:'EUR'}],['different sent amount',{amount:AMT+1}]]){
   ck('writer '+name,await fixture({money}),hold);
   ck('reader/send '+name,await fixture({money,prior:true,reader:true}),readerHold);
   ck('tick existing action '+name,await fixture({money,prior:true,tick:true}),{...hold,actions:1});
 }
 ck('verified exact payment row under alternate manual key',await fixture(),{result:'RECORDED',actions:1,moneyCount:1,agreements:1,closed:1,attemptedMoneyWrites:0,needs:[]});
 ck('exact verified alternate key clears next send',await fixture({prior:true,reader:true}),readerPass);
 ck('exact verified payment tick no duplicate',await fixture({prior:true,tick:true}),{result:'SKIP',actions:1,moneyCount:1,agreements:0,closed:0,attemptedMoneyWrites:0,needs:[]});
 ck('legacy amount unknown exact opening remains recordable',await fixture({legacy:true}),{result:'RECORDED',actions:1,moneyCount:1,agreements:0,closed:1,attemptedMoneyWrites:0,needs:[]});
 ck('manual verified amount differs from intent, exact ledger and recorded operation audit permits replay',{...await fixture({money:{amount:AMT+100},explicit:AMT+100,afterReader:true})},{result:'RECORDED',gate:true,status:'PERFORMED',amountWitness:AMT+100});
 ck('exact persisted manual verified amount survives later tick',{...await fixture({money:{amount:AMT+100},prior:true,manualAudit:AMT+100,tick:true})},{result:'SKIP',actions:1,moneyCount:1,agreements:0,closed:0,attemptedMoneyWrites:0,needs:[]});
 ck('manual confirmed amount conflicts with existing ledger',await fixture({explicit:AMT+100}),hold);
 ck('mode currency mismatch holds without writing agreement/action',await fixture({modeCurrency:'EUR'}),hold);
 ck('foreign project operation cannot assign local payment receipt',await fixture({opProject:'foreign'}),{result:'PERFORMED_NOT_RECORDED',actions:0,moneyCount:1,agreements:0,closed:0,attemptedMoneyWrites:0,needs:[]});
 ck('foreign project receipt does not falsely satisfy local ledger',await fixture({money:{projectId:'foreign'}}),{result:'PERFORMED_NOT_RECORDED',actions:0,moneyCount:1,agreements:0,closed:0,attemptedMoneyWrites:1,needs:[]});
 for(const [name,priorPatch] of [['wrong action',{action:'CONTACT_BUYER'}],['wrong reference',{ref:'other'}],['wrong grant',{grant:'other'}],['wrong actor',{actor:'PERSON'}]]){
   ck('payment witness writer '+name,await fixture({prior:true,priorPatch}),{...hold,actions:1});
   ck('payment witness reader/send '+name,await fixture({prior:true,priorPatch,reader:true}),readerHold);
   ck('payment witness tick '+name,await fixture({prior:true,priorPatch,tick:true}),{...hold,actions:1});
 }
 ck('foreign same-key payment action is not local witness',await fixture({prior:true,priorPatch:{project:'foreign'},reader:true}),{gate:true,slot:'1',status:'UNRECORDED'});
 ck('foreign same-key payment action cannot suppress actual local recording',await fixture({prior:true,priorPatch:{project:'foreign'},grantCheck:true}),{result:'RECORDED',grants:[G],needs:[]});
 ck('foreign-only intent cannot set local payment grant',await fixture({intents:[{project:'foreign',detail:{authorityId:'foreign'}}],grantCheck:true}),{result:'PERFORMED_NOT_RECORDED',grants:[],needs:['effect-payment-attribution-conflict:o:op']});
 ck('foreign intent first cannot shadow matching actual local intent',await fixture({intents:[{project:'foreign',detail:{authorityId:'foreign'}},{}],grantCheck:true}),{result:'RECORDED',grants:[G],needs:[]});
 console.log(JSON.stringify({classification:'Controlled actual native recordConfirmedEffect/reconcileConfirmedEffects/sendGate/effectAttemptsFor and actual cashLedger customerPaymentByReference/mapEntry, operationsByCorrelation, action/event SQL. Agreement and money mutation endpoints instrumented (no native real money or external call).',passed:checks.filter(c=>c.pass).length,total:checks.length,checks},null,2));if(checks.some(c=>!c.pass))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
