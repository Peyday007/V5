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
  const stages=Object.fromEntries(['CONTRACT_SIGNED','PAYMENT_AUTHORIZED','FUNDS_SETTLED','WORK_ACCEPTED'].map(stage=>[stage,{stage,state:stage==='WORK_ACCEPTED'&&!state.valid?'REVERSED':'REACHED',amountCents:stage==='FUNDS_SETTLED'?state.risk:100,missing:[],evidence:stage==='WORK_ACCEPTED'&&state.valid&&!state.absent&&!state.noStageEvidence?['t']:[]}]));
  let transitions=state.absent?[]:[{stage:'WORK_ACCEPTED',kind:'acceptance',id:'t',outcome:state.outcomeOverride??(state.corrected?'DONE':'REJECTED'),at:old,deadline:null,parties:[{role:'agreement',ref:state.agreementOverride??'a'}],duty:{holder:null,action:'accept'},evidence:state.evidenceOverride??['controlled-history'],amountCents:state.risk,outcomeDetail:'controlled recorded reversal'}];if(state.other) transitions.push({...transitions[0],id:'other-t',outcome:'REJECTED',parties:[{role:'agreement',ref:'other-a'}]});if(state.duplicate) transitions=[...transitions,...transitions.map(t=>({...t}))];return {opportunityId:'o',currency:state.currency,stages,transitions,parties:[],dependencies:[{kind:'partial milestone',detail:'controlled partial option',satisfied:null}],owedToSuppliers:[],owedToCustomers:{totalCents:state.valid?0:state.risk,unconfirmedRefundCents:0,receivedBeyondAgreedCents:0},otherCurrencies:[],overdue:[],nextStage:null};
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

 const exceptionEvents=s=>s.rows.filter(r=>r.detail?.exceptionId==='dispute:t'&&Number.isInteger(r.detail?.decisionRevision));
 const traces=s=>s.rows.filter(r=>r.kind==='rehearsal.traced'||r.kind==='rehearsal.refused');
 const change=(s,extra={})=>Object.assign(s.state,{valid:true,corrected:true,...extra});
 const reverse=(s)=>Object.assign(s.state,{valid:false,corrected:false,outcomeOverride:undefined,evidenceOverride:undefined,agreementOverride:undefined,duplicate:false,absent:false,unreadable:false,noStageEvidence:false,other:false,project:'p',currency:'USD'});
 {const {s,need}=await setup();
 change(s); await s.run(); const observed=exceptionEvents(s).length;
 await s.run(); const repeated=exceptionEvents(s).length;
 reverse(s);const relapse=await s.run();
 const result=await s.m.carryOutApprovedRemedy(need);
 check('positive recorded correction advances exactly one revision, relapse advances again, no stale effect or duplicate need',
   observed===2&&repeated===2&&exceptionEvents(s).length===3&&relapse.d.recorded===1&&!result.ok&&s.effects.length===0&&s.needs.length===1,
   {observed,repeated,events:exceptionEvents(s).map(r=>({kind:r.kind,revision:r.detail.decisionRevision})),relapse,result,effects:s.effects.length,requests:s.needs.length});}
 for(const [name,extra] of [['missing',{absent:true}],['pending',{outcomeOverride:'PENDING'}],['unknown',{outcomeOverride:'UNKNOWN'}],['duplicate',{duplicate:true}],['no canonical stage evidence',{noStageEvidence:true}],['missing evidence',{evidenceOverride:[]}],['blank evidence',{evidenceOverride:['  ']}],['foreign project',{project:'q'}],['foreign currency',{currency:'EUR'}],['changed agreement',{agreementOverride:'other'}]]){
 const {s,need}=await setup();
 change(s,extra);await s.run();
 const interim=exceptionEvents(s).length;
 const blocked=await s.m.carryOutApprovedRemedy(need);
 check(name+' cannot become authoritative correction or authorize a fresh refund',interim===1&&!blocked.ok&&s.effects.length===0&&s.needs.length===1,{interim,blocked,effects:s.effects.length,requests:s.needs.length});
 reverse(s);await s.run();
 check(name+' → unchanged original observation does not create false new episode',exceptionEvents(s).length===1,{events:exceptionEvents(s).map(r=>({kind:r.kind,revision:r.detail.decisionRevision})),requests:s.needs.length});
 }
 {const {s}=await setup();change(s,{unreadable:true});let threw=false;try{await s.run()}catch{threw=true}
 check('unreadable commitment does not write authoritative correction',threw&&exceptionEvents(s).length===1,{threw,events:exceptionEvents(s).length});
 reverse(s);await s.run();check('unreadable → unchanged original observation does not fabricate new episode',exceptionEvents(s).length===1,{events:exceptionEvents(s).length});}
 {const {s,need}=await setup();const done=await s.m.carryOutApprovedRemedy(need);await s.run();
 const before=await s.m.recoveredRemedies('o','p'); const baseline=traces(s).at(-1);
 change(s);await s.run();reverse(s);await s.run();
 const after=await s.m.recoveredRemedies('o','p');const latest=traces(s).at(-1);
 check('previous exact confirmed receipt remains in history, never same-id relapse recovery',
    done.ok&&before.length===1&&after.length===1&&s.effects.length===1&&s.needs.length===1&&
    baseline?.detail.steps.some(x=>x.kind==='RECOVERY')&&latest?.id!==baseline.id&&
    !latest?.detail.steps.some(x=>x.kind==='RECOVERY'),
    {done,before,after,baseline:baseline?.detail.steps.filter(x=>x.kind==='RECOVERY'),latest:latest?.detail.steps.filter(x=>x.kind==='RECOVERY'),newTrace:latest?.id!==baseline?.id,requests:s.needs.length,effects:s.effects.length});}
 {const {s,need}=await setup();const done=await s.m.carryOutApprovedRemedy(need);await s.run();
 s.state.risk=50;const changed=await s.run();const latest=traces(s).at(-1);
 check('confirmed recovery remains attached during material changed decision in same unresolved episode',
 done.ok&&changed.d.recorded===1&&latest?.detail.steps.some(x=>x.kind==='RECOVERY')&&s.effects.length===1,
 {done,changed,recovery:latest?.detail.steps.filter(x=>x.kind==='RECOVERY'),effects:s.effects.length});}
 {const {s,need}=await setup();change(s,{other:true});await s.run(); const corrected=exceptionEvents(s).length;
 reverse(s);s.state.other=true;await s.run();const result=await s.m.carryOutApprovedRemedy(need);
 check('explicit correction of original dispute is recorded even with unrelated active exception',corrected===2&&exceptionEvents(s).length===3&&!result.ok&&s.effects.length===0&&s.needs.filter(x=>x.requestKey.includes('dispute:t:')).length<=1,
 {corrected,events:exceptionEvents(s).map(r=>({kind:r.kind,revision:r.detail.decisionRevision})),result,effects:s.effects.length,requests:s.needs.length});}
 {const {s,need}=await setup();
 const recorded=exceptionEvents(s)[0];s.rows.push({...recorded,id:'controlled-identical-replay-event'});
 change(s);await s.run();reverse(s);await s.run();const result=await s.m.carryOutApprovedRemedy(need);
 check('identical prior same-version duplicate decision does not erase proven correction or authorize a stale effect',
 !result.ok&&s.effects.length===0&&s.needs.length===1&&new Set(exceptionEvents(s).map(r=>r.detail.decisionRevision)).size===3,
 {events:exceptionEvents(s).map(r=>({kind:r.kind,revision:r.detail.decisionRevision})),result,effects:s.effects.length,requests:s.needs.length});}
 {const {s,need}=await setup();
 const recorded=exceptionEvents(s)[0];s.rows.push({...recorded,id:'controlled-contradictory-import-event',detail:{...recorded.detail,agreementId:'conflicting-agreement'}});
 change(s);await s.run();reverse(s);await s.run();const result=await s.m.carryOutApprovedRemedy(need);
 check('conflicting same-fingerprint origin cannot authorize original refund after explicit acceptance and relapse',
 !result.ok&&s.effects.length===0&&s.needs.length===1,
 {events:exceptionEvents(s).map(r=>({kind:r.kind,revision:r.detail.decisionRevision,agreementId:r.detail.agreementId})),result,effects:s.effects.length,requests:s.needs.length});}
 const passed=checks.filter(c=>c.pass).length,total=checks.length;
 console.log(JSON.stringify({classification:'CONTROLLED exact native approved remedy path with mocked effect call, no actual financial action or new outcome',source:crypto.createHash('sha1').update('blob '+Buffer.byteLength(src)+'\0'+src).digest('hex'),passed,total,checks},null,2));
 if((mode==='green'&&passed!==total)||(mode==='red'&&passed===total))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
