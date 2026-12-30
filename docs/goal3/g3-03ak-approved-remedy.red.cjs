const fs=require('fs'),vm=require('vm'),ts=require('typescript'),crypto=require('crypto');
const [root,mode]=process.argv.slice(2);
const src=fs.readFileSync(root+'/server/services/cash/deliverables/exceptions.ts','utf8');
const code=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
const time='2026-12-30T01:00:00.000Z',old='2026-12-29T01:00:00.000Z';
function create(){
 let state={risk:100,grant:100,allow:false,valid:false,absent:false,stopped:false,owner:'owner',source:'controlled-source',currency:'USD',project:'p',readings:0,flipOnRead:false};
 const rows=[],needs=[],effects=[];let n=0,tail=Promise.resolve();
 const reading=()=>{
  state.readings++;
  const stages=Object.fromEntries(['CONTRACT_SIGNED','PAYMENT_AUTHORIZED','FUNDS_SETTLED','WORK_ACCEPTED'].map(stage=>[stage,{stage,state:stage==='WORK_ACCEPTED'&&!state.valid?'REVERSED':'REACHED',amountCents:stage==='FUNDS_SETTLED'?state.risk:100,missing:[]}]));
  return {opportunityId:'o',currency:state.currency,stages,transitions:state.absent?[]:[{stage:'WORK_ACCEPTED',kind:'acceptance',id:'t',outcome:'REJECTED',at:old,deadline:null,parties:[{role:'agreement',ref:'a'}],duty:{holder:null,action:'accept'},evidence:['controlled-history'],amountCents:state.risk,outcomeDetail:'controlled recorded reversal'}],parties:[],dependencies:[{kind:'partial milestone',detail:'controlled partial option',satisfied:null}],owedToSuppliers:[],owedToCustomers:{totalCents:state.valid?0:state.risk,unconfirmedRefundCents:0,receivedBeyondAgreedCents:0},otherCurrencies:[],overdue:[],nextStage:null};
 };
 const eventApi={cashEventsOfKind:async(id,kind)=>rows.filter(x=>x.opportunityId===id&&x.kind===kind).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id)),recordCashEvent:async(x)=>{const event={...x,id:String(9999-++n),createdAt:time};rows.push(event);return event}};
 const req={projectId:'p',opportunityId:'o',currency:'USD',now:time};
 const api={
 '../journey/fulfillment.ts':{authorizeRefund:async x=>{effects.push(x);return {ok:true,message:'controlled only'}}},
 '../authority.ts':{BRAIN_PRINCIPAL:'BRAIN',actionContext:x=>x,checkCommercialAuthority:async({action})=>({ok:state.allow&&action==='QUOTE_AND_INVOICE' ,authority:{id:'grant',name:'existing',policyVersion:1,maxPerActionCents:state.grant,currency:state.currency}}),emergencyStopOn:async()=>state.stopped},
 '../../../repos/cashAuthority.ts':{listCommitments:async()=>[],heldCentsForProject:async()=>0},
 '../../../repos/cashLock.ts':{serializeCash:async(_p,_c,fn)=>{const oldTail=tail;let release;tail=new Promise(r=>release=r);await oldTail;const size=rows.length,needsSize=needs.length;try{return await fn()}catch(e){rows.length=size;needs.length=needsSize;throw e}finally{release()}}},
 '../../../repos/cashMode.ts':{...eventApi,getCashMode:async()=>({ownerUserId:state.owner,currency:state.currency})},
 '../../../repos/cashLedger.ts':{listMoneyEntries:async()=>[{id:'m',kind:'PAYMENT_SETTLED',amountCents:state.risk,currency:state.currency,occurredAt:old}]},
 '../../../repos/cashPortfolio.ts':{getOpportunity:async()=>({id:'o',projectId:state.project,currency:state.currency,source:state.source,sourceClaimId:null,createdAt:'2026-12-28T00:00:00Z',title:'controlled'})},
 '../../../repos/cashJourney.ts':{observationsFor:async()=>[]},
 '../../../repos/identity.ts':{getMembership:async()=>null},'../needs.ts':{raiseNeed:async x=>{needs.push(x);return {ok:true}}},
 './commitments.ts':{readCommitments:async()=>reading()}
 };
 const module={exports:{}};vm.runInNewContext(code.outputText,{require:x=>api[x]??require(x),module,exports:module.exports,Date,console,Map,Set,Promise});
 const run=async()=>({d:await module.exports.recordDetectedExceptions(req),r:await module.exports.rehearseCaseOnTick(req)});
 return {state,rows,needs,effects,req,run,m:module.exports};
}
(async()=>{
 const checks=[];const check=(name,pass,actual)=>checks.push({name,pass:Boolean(pass),actual});
 async function setup(){
  const s=create();await s.run();if(s.needs.length!==1)throw Error('initial fixture did not produce one request');
  const need={...s.needs[0],id:'need1',state:'RESOLVED',resolvedByUserId:'owner',resolution:'controlled approval',createdAt:time,resolvedAt:time,updatedAt:time};
  return {s,need};
 }
 async function scenario(name,change,expected,{tick=false}={}){
  const {s,need}=await setup();change(s,need);if(tick)await s.run();
  const result=await s.m.carryOutApprovedRemedy(need);
  check(name,result.ok===expected&&s.effects.length===(expected?1:0),{result,effectAttempts:s.effects.length,requests:s.needs.length});
 }
 await scenario('exact unchanged resolved scoped request',()=>{},true);
 await scenario('amount and consequence changed before next tick',s=>{s.state.risk=150},false);
 await scenario('changed consequence observed and revised',s=>{s.state.risk=150},false,{tick:true});
 await scenario('original recorded failure no longer in current reading',s=>{s.state.absent=true},false);
 await scenario('currency changed since approval',s=>{s.state.currency='EUR'},false);
 await scenario('opening scope changed',s=>{s.state.project='foreign'},false);
 await scenario('unauthorized actor rejected',s=>{s.state.owner='other'},false);
 await scenario('emergency stop rejected',s=>{s.state.stopped=true},false);
 await scenario('current standing partial-delivery remedy now chosen',s=>{s.state.allow=true},false);
 await scenario('approved amount altered after request',(_s,n)=>{n.expectedCostCents=50},false);
 {
  const {s,need}=await setup();s.state.risk=150;await s.run();s.state.risk=100;await s.run();
  const result=await s.m.carryOutApprovedRemedy(need);check('A-B-A stale original approval not restored',!result.ok&&s.effects.length===0,{result,effectAttempts:s.effects.length});
 }
 const passed=checks.filter(c=>c.pass).length,total=checks.length;
 console.log(JSON.stringify({classification:'CONTROLLED exact native approved remedy path with mocked effect call, no actual financial action or new outcome',source:crypto.createHash('sha1').update('blob '+Buffer.byteLength(src)+'\0'+src).digest('hex'),passed,total,checks},null,2));
 if((mode==='green'&&passed!==total)||(mode==='red'&&passed===total))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
