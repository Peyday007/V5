const fs=require('fs'),vm=require('vm'),ts=require('typescript'),crypto=require('crypto');
const [root,mode]=process.argv.slice(2);
const src=fs.readFileSync(root+'/server/services/cash/deliverables/exceptions.ts','utf8');
const code=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
const time='2026-12-30T01:00:00.000Z',old='2026-12-29T01:00:00.000Z';
function create(){
 let state={risk:100,grant:100,allow:false,valid:false,absent:false,stopped:false,owner:'owner',source:'controlled-source',currency:'USD',project:'p',readings:0,flipOnRead:false};
 const rows=[],needs=[],effects=[],refunds=[],money=new Map(),resolvedNeeds=new Map();
 const agreement={id:"a",projectId:"p",opportunityId:"o",currency:"USD"},fulfillment={id:"f",projectId:"p",opportunityId:"o",agreementId:"a"};
 const obligation=()=>({opportunityId:"o",agreement:{...agreement},fulfillment:{...fulfillment},refunds});
 const ledgerKey=(fid,key)=>`refund:${fid}:${key}`;
 const confirm=(r,at="2026-12-30T02:00:00.000Z")=>{r.state="CONFIRMED";r.reference="controlled-provider-reference";r.confirmedAt=at;const key=ledgerKey("f",r.refundKey);money.set(key,{idempotencyKey:key,projectId:"p",opportunityId:"o",kind:"REFUND",currency:"USD",amountCents:r.amountCents,verifiedReference:r.reference,note:r.reason,occurredAt:at})};let n=0,tail=Promise.resolve();
 const reading=()=>{
  state.readings++;if(state.unreadable)throw Error('controlled commitment read failure');
  const stages=Object.fromEntries(['CONTRACT_SIGNED','PAYMENT_AUTHORIZED','FUNDS_SETTLED','WORK_ACCEPTED'].map(stage=>[stage,{stage,state:stage==='WORK_ACCEPTED'&&!state.valid?'REVERSED':'REACHED',amountCents:stage==='FUNDS_SETTLED'?state.risk:100,missing:[]}]));
  return {opportunityId:'o',currency:state.currency,stages,transitions:state.absent?[]:[{stage:'WORK_ACCEPTED',kind:'acceptance',id:'t',outcome:'REJECTED',at:old,deadline:null,parties:[{role:'agreement',ref:'a'}],duty:{holder:null,action:'accept'},evidence:['controlled-history'],amountCents:state.risk,outcomeDetail:'controlled recorded reversal'}],parties:[],dependencies:[{kind:'partial milestone',detail:'controlled partial option',satisfied:null}],owedToSuppliers:[],owedToCustomers:{totalCents:state.valid?0:state.risk,unconfirmedRefundCents:0,receivedBeyondAgreedCents:0},otherCurrencies:[],overdue:[],nextStage:null};
 };
 const eventApi={cashEventsOfKind:async(id,kind)=>rows.filter(x=>x.opportunityId===id&&x.kind===kind).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id)),recordCashEvent:async(x)=>{const event={...x,id:String(9999-++n),createdAt:time};rows.push(event);return event}};
 const req={projectId:'p',opportunityId:'o',currency:'USD',now:time};
 const api={
 '../journey/fulfillment.ts':{authorizeRefund:async x=>{
   if(x.remedyGuard){if(x.remedyGuard.opportunityId!=='o'||(x.remedyGuard.currency&&x.remedyGuard.currency!==state.currency))return {ok:false,message:'controlled scope mismatch'};
    const held=await x.remedyGuard.beforeFreshAuthorize();if(held!==null)return {ok:false,message:held};}
   effects.push(x);
   const stateName=state.refundState??'CONFIRMED';
   const receipt={refundKey:'exact-refund-key',amountCents:x.amountCents,reason:x.reason,state:stateName,reference:null,authorizedAt:time,outcomeDetail:null};refunds.push(receipt);if(stateName==='CONFIRMED')confirm(receipt,time);
   if(state.noLedger)money.clear();if(state.wrongLedger&&money.size)money.values().next().value.currency='EUR';if(state.noReference)receipt.reference=null;
   const exact={...receipt,projectId:'p',opportunityId:'o',agreementId:'a',fulfillmentId:'f',currency:'USD',...(state.receiptOverride??{})};
   return {ok:true,value:obligation(),message:'controlled '+stateName,...(state.omitReceipt?{}:{refundReceipt:exact})};
  },readObligations:async()=>{if(state.unreadableRefunds)throw Error('controlled read failure');return [obligation()]},refundLedgerKey:ledgerKey},
 '../authority.ts':{BRAIN_PRINCIPAL:'BRAIN',actionContext:x=>x,checkCommercialAuthority:async({action})=>({ok:state.allow&&action==='QUOTE_AND_INVOICE' ,authority:{id:'grant',name:'existing',policyVersion:1,maxPerActionCents:state.grant,currency:state.currency}}),emergencyStopOn:async()=>state.stopped},
 '../../../repos/cashAuthority.ts':{listCommitments:async()=>[],heldCentsForProject:async()=>0},
 '../../../repos/cashLock.ts':{serializeCash:async(_p,_c,fn)=>{const oldTail=tail;let release;tail=new Promise(r=>release=r);await oldTail;const size=rows.length,needsSize=needs.length;try{return await fn()}catch(e){rows.length=size;needs.length=needsSize;throw e}finally{release()}}},
 '../../../repos/cashMode.ts':{...eventApi,getCashMode:async()=>({ownerUserId:state.owner,currency:state.currency})},
 '../../../repos/cashLedger.ts':{moneyEntryByKey:async(p,k)=>money.get(k)??null,listMoneyEntries:async()=>[{id:'m',kind:'PAYMENT_SETTLED',amountCents:state.risk,currency:state.currency,occurredAt:old}]},
 '../../../repos/cashPortfolio.ts':{getNeed:async id=>resolvedNeeds.get(id)??null,getOpportunity:async()=>({id:'o',projectId:state.project,currency:state.currency,source:state.source,sourceClaimId:null,createdAt:'2026-12-28T00:00:00Z',title:'controlled'})},
 '../../../repos/cashJourney.ts':{observationsFor:async()=>[]},
 '../../../repos/identity.ts':{getMembership:async()=>null},'../needs.ts':{raiseNeed:async x=>{needs.push(x);return {ok:true}}},
 './commitments.ts':{readCommitments:async()=>reading()}
 };
 const module={exports:{}};vm.runInNewContext(code.outputText,{require:x=>api[x]??require(x),module,exports:module.exports,Date,console,Map,Set,Promise});
 const run=async()=>({d:await module.exports.recordDetectedExceptions(req),r:await module.exports.rehearseCaseOnTick(req)});
 return {state,rows,needs,effects,refunds,money,resolvedNeeds,confirm,agreement,fulfillment,req,run,m:module.exports};
}
(async()=>{
 const checks=[];const check=(name,pass,actual)=>checks.push({name,pass:Boolean(pass),actual});
 async function setup(){
  const s=create();await s.run();if(s.needs.length!==1)throw Error('initial fixture did not produce one request');
  const need={...s.needs[0],id:'need1',state:'RESOLVED',resolvedByUserId:'owner',resolution:'controlled approval',createdAt:time,resolvedAt:time,updatedAt:time};
  s.resolvedNeeds.set(need.id,need);return {s,need};
 }
 async function scenario(name,change,expected,{tick=false}={}){
  const {s,need}=await setup();change(s,need);if(tick)await s.run();
  const result=await s.m.carryOutApprovedRemedy(need);
  check(name,result.ok===expected&&s.effects.length===(expected?1:0),{result,effectAttempts:s.effects.length,requests:s.needs.length});
 }

 for(const [label,stateName,omitReceipt,expected] of [
 ['confirmed exact receipt','CONFIRMED',false,true],['pending authorization','PENDING',false,false],['unknown outcome','UNKNOWN',false,false],['provider failed','FAILED',false,false],['no exact authorization receipt','CONFIRMED',true,false]]){
  const {s,need}=await setup();s.state.refundState=stateName;s.state.omitReceipt=omitReceipt;
  const result=await s.m.carryOutApprovedRemedy(need);const recovered=await s.m.recoveredRemedies('o','p');
  check(label,result.ok===expected&&recovered.length===(expected?1:0),{result,recovered,effectAttempts:s.effects.length});
 }

 for(const [label,change] of [
  ['wrong refund key',s=>s.state.receiptOverride={refundKey:'other'}],['wrong receipt currency',s=>s.state.receiptOverride={currency:'EUR'}],
  ['wrong receipt amount',s=>s.state.receiptOverride={amountCents:999}],['wrong receipt reason',s=>s.state.receiptOverride={reason:'other'}],
  ['wrong receipt opening',s=>s.state.receiptOverride={opportunityId:'other'}],['wrong fulfillment',s=>s.state.receiptOverride={fulfillmentId:'other'}],
  ['confirmed label without reference',s=>s.state.noReference=true],['missing exact ledger',s=>s.state.noLedger=true],['wrong ledger currency',s=>s.state.wrongLedger=true]
 ]){const {s,need}=await setup();change(s);const result=await s.m.carryOutApprovedRemedy(need);const recovered=await s.m.recoveredRemedies('o','p');check(label,!result.ok&&!recovered.length&&s.effects.length===1,{result,recovered,effects:s.effects.length})}
 for(const initial of ['PENDING','UNKNOWN']){const {s,need}=await setup();s.state.refundState=initial;const result=await s.m.carryOutApprovedRemedy(need);const before=await s.m.recoveredRemedies('o','p');s.confirm(s.refunds[0]);const after=await s.m.recoveredRemedies('o','p');check(initial+' later exact receipt confirmed without new effect',!result.ok&&!before.length&&after.length===1&&after[0].at==='2026-12-30T02:00:00.000Z'&&s.effects.length===1&&s.needs.length===1,{result,before,after,effects:s.effects.length})}
 {const {s,need}=await setup();s.state.refundState='UNKNOWN';await s.m.carryOutApprovedRemedy(need);s.refunds[0].state='FAILED';const recovered=await s.m.recoveredRemedies('o','p');check('unknown later failed not recovered',!recovered.length&&s.effects.length===1,{recovered,effects:s.effects.length})}
 {const {s,need}=await setup();await s.m.carryOutApprovedRemedy(need);const event=s.rows.find(r=>r.kind==='remedy.carried_out');s.rows.push({...event,id:'dup'});const recovered=await s.m.recoveredRemedies('o','p');check('same receipt duplicate event counted once',recovered.length===1,recovered)}
 for(const [label,change,expected] of [
  ['legacy unique scoped exact authorization',()=>{},true],
  ['legacy missing original need',s=>s.resolvedNeeds.clear(),false],
  ['legacy ambiguous matching retries',s=>s.refunds.push({...s.refunds[0],refundKey:'retry',state:'FAILED'}),false],
  ['legacy authorization is later than historical event',s=>s.refunds[0].authorizedAt='2026-12-30T03:00:00.000Z',false],
  ['legacy wrong currency scope',s=>s.agreement.currency='EUR',false],
  ['legacy matching confirmed but missing ledger',s=>s.money.clear(),false],
 ]){const {s,need}=await setup();await s.m.carryOutApprovedRemedy(need);const event=s.rows.find(r=>r.kind==='remedy.carried_out');delete event.detail.refund;change(s);const recovered=await s.m.recoveredRemedies('o','p');check(label,recovered.length===(expected?1:0),recovered)}
 {const {s,need}=await setup();await s.m.carryOutApprovedRemedy(need);s.state.unreadableRefunds=true;check('unreadable obligations fail closed',(await s.m.recoveredRemedies('o','p')).length===0,null)}
 {const {s,need}=await setup();await s.m.carryOutApprovedRemedy(need);s.fulfillment.projectId='other';check('foreign fulfillment cannot recover',(await s.m.recoveredRemedies('o','p')).length===0,null)}
 {const {s,need}=await setup();await s.m.carryOutApprovedRemedy(need);const event=s.rows.find(r=>r.kind==='remedy.carried_out');if(event.detail.refund)event.detail.refund.refundKey='other';check('explicit wrong link never falls back to legacy',(await s.m.recoveredRemedies('o','p')).length===0,null)}
 // Independent linked receipt provenance controls. A legitimate provider/ledger receipt is not proof of any named exception or approval.
 for(const [label,change] of [
  ['explicit link names unrelated exception',e=>e.detail.exceptionId='unrelated-exception'],
  ['explicit link names missing approval',e=>e.detail.needId='unrelated-need'],
  ['explicit link names other approver',e=>e.detail.approvedBy='other-approver'],
  ['explicit link revision fingerprint tampered',e=>e.detail.decisionBinding={...e.detail.decisionBinding,fingerprint:'f'.repeat(64)}],
  ['explicit null link cannot fall back',e=>e.detail.refund=null],
 ]){const {s,need}=await setup();await s.m.carryOutApprovedRemedy(need);const event=s.rows.find(r=>r.kind==='remedy.carried_out');change(event);const recovered=await s.m.recoveredRemedies('o','p');check(label,recovered.length===0&&s.effects.length===1,{recovered,effects:s.effects.length})}
 const passed=checks.filter(c=>c.pass).length,total=checks.length;
 console.log(JSON.stringify({classification:'CONTROLLED exact native approved remedy path with mocked effect call, no actual financial action or new outcome',source:crypto.createHash('sha1').update('blob '+Buffer.byteLength(src)+'\0'+src).digest('hex'),passed,total,checks},null,2));
 if((mode==='green'&&passed!==total)||(mode==='red'&&passed===total))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
