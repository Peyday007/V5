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
  const stages=Object.fromEntries(['CONTRACT_SIGNED','PAYMENT_AUTHORIZED','FUNDS_SETTLED','WORK_ACCEPTED'].map(stage=>[stage,{stage,state:stage==='WORK_ACCEPTED'&&!state.valid?'REVERSED':'REACHED',amountCents:stage==='FUNDS_SETTLED'?state.risk:100,missing:[],evidence:stage==='WORK_ACCEPTED'&&state.valid&&!state.absent?['t']:[]}]));
  return {opportunityId:'o',currency:state.currency,stages,transitions:state.absent?[]:[{stage:'WORK_ACCEPTED',kind:'acceptance',id:'t',outcome:state.corrected?'DONE':'REJECTED',at:old,deadline:null,parties:[{role:'agreement',ref:'a'}],duty:{holder:null,action:'accept'},evidence:['controlled-history'],amountCents:state.risk,outcomeDetail:'controlled recorded reversal'}],parties:[],dependencies:[{kind:'partial milestone',detail:'controlled partial option',satisfied:null}],owedToSuppliers:[],owedToCustomers:{totalCents:state.valid?0:state.risk,unconfirmedRefundCents:0,receivedBeyondAgreedCents:0},otherCurrencies:[],overdue:[],nextStage:null};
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

 {const {s,need}=await setup();const initial=s.rows.length;
 s.state.valid=true;s.state.corrected=true;const correction=await s.run();
 s.state.valid=false;s.state.corrected=false;const relapse=await s.run();
 const result=await s.m.carryOutApprovedRemedy(need);
 check('explicit corrected then same-id rejection must invalidate original approval',!result.ok&&s.effects.length===0,{initial,correction,relapse,result,effects:s.effects.length,kinds:s.rows.map(r=>r.kind),requests:s.needs.length});
 }
 const passed=checks.filter(c=>c.pass).length,total=checks.length;
 console.log(JSON.stringify({classification:'CONTROLLED exact native approved remedy path with mocked effect call, no actual financial action or new outcome',source:crypto.createHash('sha1').update('blob '+Buffer.byteLength(src)+'\0'+src).digest('hex'),passed,total,checks},null,2));
 if((mode==='green'&&passed!==total)||(mode==='red'&&passed===total))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
