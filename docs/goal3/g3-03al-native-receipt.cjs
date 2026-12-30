'use strict';
const fs=require('node:fs'),ts=require('typescript'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{AsyncLocalStorage}=require('node:async_hooks');
const [file,mode]=process.argv.slice(2);
const src=fs.readFileSync(file,'utf8');
const ast=ts.createSourceFile(file,src,ts.ScriptTarget.Latest,true);
assert.equal(ast.parseDiagnostics.length,0);
const names=['digest','agreementInProject','readRefunds','authorizeRefund'];
const declarations=names.map(name=>{const fn=ast.statements.find(x=>ts.isFunctionDeclaration(x)&&x.name?.text===name);if(!fn)throw Error('missing exact declaration '+name);return fn.getText(ast).replace(/^export /,'').replace(/\bimport\(/g,'readModule(')}).join('\n');
const compiled=ts.transpileModule(declarations+'\nreturn {authorizeRefund,digest,readRefunds};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
assert.equal(compiled.diagnostics.length,0);
const amount=100,reason='Approved remedy for dispute:controlled: controlled approval',at='2026-12-30T01:00:00.000Z',confirmedAt='2026-12-30T02:00:00.000Z';
function create({prior=null,agreementState='AGREED',guardDecision=null,guardThrows=false,opportunityId='o',currency='USD',expectedCurrency='USD',expectedOpportunity='o',room=1000,guard=true,changeDuringRoom=false,settlementState=null,receiptProjection='all',unrelated=false}={}){
 const rows=[],recorded=[],cashEvents=[],settlements=[],trace=[],lockContext=new AsyncLocalStorage();let locked=false,guardCalls=0,lockTail=Promise.resolve(),decision=guardDecision,selectedKey=null;
 const agreement={id:'a',projectId:'p',opportunityId,currency,state:agreementState};
 const fulfillment={id:'f',projectId:'p',agreementId:'a',opportunityId};
 const modeRow={projectId:'p',currency,ownerUserId:'owner'};
 let api;
 const deps={
  createHash:crypto.createHash,
  getAgreement:async id=>{trace.push('read agreement');return id===agreement.id?{...agreement}:null},
  fulfillmentForAgreement:async id=>{trace.push('read fulfillment');return id===agreement.id?{...fulfillment}:null},
  getFulfillment:async id=>id===fulfillment.id?{...fulfillment}:null,
  getOpportunity:async id=>id===agreement.opportunityId?{id,projectId:agreement.projectId,currency:agreement.currency}:null,
  getCashMode:async()=>{trace.push('read mode');return {...modeRow}},
  serializeCash:async(projectId,curr,fn)=>{
   const previous=lockTail;let release;lockTail=new Promise(r=>release=r);await previous;assert.equal(locked,false);
   locked=true;trace.push('lock '+projectId+' '+curr);
   const oldRows=rows.length,oldWrites=recorded.length;
   try{return await lockContext.run(true,fn)}catch(e){rows.length=oldRows;recorded.length=oldWrites;throw e}finally{locked=false;trace.push('unlock');release()}
  },
  fulfillmentEvents:async()=>rows.map(x=>({...x})),
  readModule:async name=>{assert.equal(name,'./position.ts');return {owedBackUnclaimedCents:async()=>{assert(lockContext.getStore());trace.push('released bound');return room}}},
  refundableCents:async()=>{assert(lockContext.getStore());trace.push('room');if(changeDuringRoom)decision='controlled change during room read';return {paid:1000,refunded:0,unresolved:0,refundable:room}},
  recordFulfillmentEvent:async x=>{assert(lockContext.getStore());trace.push('authorize insert');assert.equal(x.kind,'REFUND_AUTHORIZED');recorded.push(x);rows.push({...x,createdAt:at});return {created:true}},
  recordCashEvent:async x=>{assert(!lockContext.getStore());trace.push('cash event');cashEvents.push(x)},
  settleRefund:async x=>{assert(!lockContext.getStore(),'provider boundary must not be under the cash lock');trace.push('mock settlement');selectedKey=x.refundKey;settlements.push({refundKey:x.refundKey,state:api.readRefunds(rows).find(r=>r.refundKey===x.refundKey)?.state}); /* Controlled event projection only: no provider or real ledger. */ if(settlementState)rows.push({kind:'REFUND_'+settlementState,refundKey:x.refundKey,detail:'controlled '+settlementState,evidenceRef:settlementState==='CONFIRMED'?'controlled settled receipt':null,createdAt:confirmedAt})},
  readObligation:async()=>{const refunds=api.readRefunds(rows),k=selectedKey??priorKey; if(receiptProjection==='missing')return {refunds:refunds.filter(r=>r.refundKey!==k)}; if(receiptProjection==='duplicate')return {refunds:[...refunds,...refunds.filter(r=>r.refundKey===k)]}; if(receiptProjection==='wrong-amount')return {refunds:refunds.map(r=>r.refundKey===k?{...r,amountCents:999}:r)};if(receiptProjection==='wrong-reason')return {refunds:refunds.map(r=>r.refundKey===k?{...r,reason:'foreign reason'}:r)};return {refunds}} ,
  refuse:reason=>({ok:false,reason})
 };
 api=new Function(...Object.keys(deps),compiled.outputText)(...Object.values(deps));
 let priorKey;
 if(prior){
  priorKey=api.digest('refund',amount,reason);
  rows.push({kind:'REFUND_AUTHORIZED',refundKey:priorKey,amountCents:amount,detail:reason,createdAt:at});
  if(prior!=='PENDING')rows.push({kind:'REFUND_'+prior,refundKey:priorKey,detail:'controlled '+prior,evidenceRef:prior==='CONFIRMED'?'controlled retained receipt':null,createdAt:at});
 }
 if(unrelated){rows.push({kind:'REFUND_AUTHORIZED',refundKey:'unrelated',amountCents:amount,detail:reason,createdAt:at});rows.push({kind:'REFUND_CONFIRMED',refundKey:'unrelated',detail:'controlled unrelated',evidenceRef:'unrelated-ref',createdAt:confirmedAt})}
 const input={projectId:'p',agreementId:'a',actorRef:'owner',amountCents:amount,reason};
 if(guard)input.remedyGuard={opportunityId:expectedOpportunity,currency:expectedCurrency,beforeFreshAuthorize:async()=>{trace.push('guard');guardCalls++;assert(lockContext.getStore(),'fresh guard outside the cash lock');if(guardThrows)throw Error('controlled unreadable guard');return decision}};
 const run=async()=>{try{return await api.authorizeRefund(input)}catch(e){return {ok:false,threw:String(e?.message??e)}}};
 const snapshot=()=>({trace:[...trace],guardCalls,authorizations:recorded.map(x=>x.refundKey),cashEvents:cashEvents.length,settlements:[...settlements],priorKey,refunds:api.readRefunds(rows).map(r=>({key:r.refundKey,state:r.state}))});
 return {run,snapshot,api,input,priorKey};
}
let checks=[];
async function test(name,opts,validate){
 const h=create(opts),result=await h.run(),data=h.snapshot();
 try {validate(result,data);checks.push({name,pass:true,result,data})}catch(e){checks.push({name,pass:false,error:e.message,result,data})}
}
const noFresh=(r,d)=>{assert.equal(r.ok,false);assert.deepEqual(d.authorizations,[]);assert.equal(d.cashEvents,0);assert.deepEqual(d.settlements,[])};
const fresh=(r,d)=>{assert.equal(r.ok,true);assert.equal(d.authorizations.length,1);assert.equal(d.cashEvents,1);assert.equal(d.settlements.length,1);assert(d.trace.indexOf('room')<d.trace.indexOf('guard'));assert(d.trace.indexOf('guard')<d.trace.indexOf('authorize insert'));assert(d.trace.indexOf('unlock')<d.trace.indexOf('mock settlement'));assert.equal(d.guardCalls,1)};
(async()=>{
 await test('fresh unchanged bound approval validates inside lock after room read',{},fresh);
 await test('fresh stale approval never appends or settles',{guardDecision:'controlled stale revised decision'},(r,d)=>{noFresh(r,d);assert.equal(d.guardCalls,1)});
 await test('fresh unreadable approval guard fails closed',{guardThrows:true},(r,d)=>{noFresh(r,d);assert.equal(d.guardCalls,1)});
 await test('approval changes during refund-room read before append',{changeDuringRoom:true},(r,d)=>{noFresh(r,d);assert.equal(d.guardCalls,1);assert(d.trace.indexOf('room')<d.trace.indexOf('guard'))});
 await test('matching confirmed historical refund never re-authorizes',{prior:'CONFIRMED',guardDecision:'stale'},(r,d)=>{assert(r.ok);assert.equal(d.guardCalls,0);assert.deepEqual(d.authorizations,[]);assert.deepEqual(d.settlements,[]);assert.equal(d.refunds[0].state,'CONFIRMED')});
 await test('matching unknown historical refund never re-authorizes',{prior:'UNKNOWN',guardDecision:'stale'},(r,d)=>{assert(r.ok);assert.equal(d.guardCalls,0);assert.deepEqual(d.authorizations,[]);assert.equal(d.settlements.length,1);assert.equal(d.settlements[0].state,'UNKNOWN');assert.equal(d.settlements[0].refundKey,d.priorKey)});
 await test('matching pending historical refund joins same reservation',{prior:'PENDING',guardDecision:'stale'},(r,d)=>{assert(r.ok);assert.equal(d.guardCalls,0);assert.deepEqual(d.authorizations,[]);assert.equal(d.settlements.length,1);assert.equal(d.settlements[0].state,'PENDING');assert.equal(d.settlements[0].refundKey,d.priorKey)});
 await test('prior failed refund requires fresh current approval before retry',{prior:'FAILED',guardDecision:'stale'},(r,d)=>{noFresh(r,d);assert.equal(d.guardCalls,1);assert.equal(d.refunds[0].state,'FAILED')});
 await test('prior failed refund with valid approval creates next occurrence',{prior:'FAILED'},(r,d)=>{fresh(r,d);assert.notEqual(d.authorizations[0],d.priorKey);assert.equal(d.refunds[0].state,'FAILED')});
 await test('same-project wrong opening refuses fresh authorization',{opportunityId:'other-opening'},(r,d)=>{noFresh(r,d)});
 await test('same-project wrong opening refuses matching pending replay',{opportunityId:'other-opening',prior:'PENDING'},(r,d)=>{noFresh(r,d)});
 await test('wrong currency refuses fresh authorization',{currency:'EUR'},(r,d)=>{noFresh(r,d)});
 await test('wrong currency refuses matching pending replay',{currency:'EUR',prior:'PENDING'},(r,d)=>{noFresh(r,d)});
 await test('ordinary direct refund without remedy guard remains existing path',{guard:false},(r,d)=>{assert(r.ok);assert.equal(d.authorizations.length,1);assert.equal(d.guardCalls,0);assert.equal(d.settlements.length,1)});
 await test('insufficient ordinary refund room still refuses',{room:50},(r,d)=>{noFresh(r,d)});
 await test('released-agreement owed-back bound retained',{agreementState:'RELEASED',room:50},(r,d)=>{noFresh(r,d);assert(d.trace.includes('released bound'))});
 {
   const name='concurrent duplicate bound refund creates only one authorization with one guard';
   const h=create(),results=await Promise.all([h.run(),h.run()]),d=h.snapshot();
   try{assert(results.every(r=>r.ok));assert.equal(d.authorizations.length,1);assert.equal(d.guardCalls,1);assert.equal(d.cashEvents,1);assert(d.settlements.every(s=>s.refundKey===d.authorizations[0]));checks.push({name,pass:true,results,data:d})}catch(e){checks.push({name,pass:false,error:e.message,results,data:d})}
 }
 // New exact-return tests. 17 prior lock/authority/replay cases above unchanged.
 const scoped=(r,d,state,key,reference=null,confirmation=undefined)=>{assert(r.ok);const receipt=r.refundReceipt;assert(receipt,'exact receipt missing');assert.deepEqual({projectId:receipt.projectId,opportunityId:receipt.opportunityId,agreementId:receipt.agreementId,fulfillmentId:receipt.fulfillmentId,currency:receipt.currency},{projectId:'p',opportunityId:'o',agreementId:'a',fulfillmentId:'f',currency:'USD'});assert.equal(receipt.refundKey,key);assert.equal(receipt.amountCents,amount);assert.equal(receipt.reason,reason);assert.equal(receipt.authorizedAt,at);assert.equal(receipt.state,state);assert.equal(receipt.reference,reference);assert.equal(receipt.confirmedAt,confirmation);assert.equal(r.value.refunds.filter(x=>x.refundKey===key).length,1)};
 await test('confirmed replay returns only scoped original receipt and confirmation time',{prior:'CONFIRMED',guardDecision:'stale',unrelated:true},(r,d)=>{scoped(r,d,'CONFIRMED',d.priorKey,'controlled retained receipt',at);assert.equal(d.guardCalls,0);assert.equal(d.settlements.length,0)});
 for(const state of ['PENDING','UNKNOWN']) await test(state+' replay returns scoped unresolved original receipt, not unrelated confirmed',{prior:state,guardDecision:'stale',unrelated:true},(r,d)=>{scoped(r,d,state,d.priorKey);assert.equal(d.guardCalls,0);assert.equal(d.authorizations.length,0);assert.equal(d.settlements[0].refundKey,d.priorKey)});
 await test('fresh pending authorization returns exact scoped pending receipt',{unrelated:true},(r,d)=>{fresh(r,d);scoped(r,d,'PENDING',d.authorizations[0])});
 for(const state of ['UNKNOWN','FAILED','CONFIRMED']) await test('fresh controlled '+state+' result returns exact scoped receipt',{settlementState:state,unrelated:true},(r,d)=>{fresh(r,d);scoped(r,d,state,d.authorizations[0],state==='CONFIRMED'?'controlled settled receipt':null,state==='CONFIRMED'?confirmedAt:undefined)});
 await test('valid retry after failed selects new receipt not old failure',{prior:'FAILED',settlementState:'CONFIRMED'},(r,d)=>{fresh(r,d);scoped(r,d,'CONFIRMED',d.authorizations[0],'controlled settled receipt',confirmedAt);assert.notEqual(d.authorizations[0],d.priorKey)});
 for(const projection of ['missing','duplicate','wrong-amount','wrong-reason']) await test('fresh '+projection+' selected projection never substitutes unrelated receipt',{receiptProjection:projection,unrelated:true},(r,d)=>{fresh(r,d);assert.equal(r.refundReceipt,undefined);assert(d.refunds.some(x=>x.key==='unrelated'&&x.state==='CONFIRMED'))});
 await test('confirmed replay selected receipt missing does not substitute unrelated',{prior:'CONFIRMED',guardDecision:'stale',receiptProjection:'missing',unrelated:true},(r,d)=>{assert(r.ok);assert.equal(r.refundReceipt,undefined);assert.equal(d.guardCalls,0);assert.equal(d.authorizations.length,0);assert.equal(d.settlements.length,0)});
 const passed=checks.filter(c=>c.pass).length,total=checks.length;
 console.log(JSON.stringify({classification:'CONTROLLED exact native authorizeRefund/readRefunds/agreementInProject/digest selected receipt identity; 17 prior controls retained; cash lock/repositories/settlement mocked, no provider call or financial effects; not native PG concurrency',source:crypto.createHash('sha1').update('blob '+Buffer.byteLength(src)+'\0'+src).digest('hex'),passed,total,checks},null,2));
 if((mode==='green'&&passed!==total)||(mode==='red'&&passed===total))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
