const fs=require('fs'),vm=require('vm'),ts=require('typescript'),crypto=require('crypto');
const [root,mode]=process.argv.slice(2);
const src=fs.readFileSync(root+'/server/services/cash/deliverables/exceptions.ts','utf8');
const code=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
const time='2026-12-30T01:00:00.000Z',old='2026-12-29T01:00:00.000Z';
function create(){
 let state={risk:100,grant:100,allow:false,valid:false,source:'controlled-source',currency:'USD',project:'p',readings:0,flipOnRead:false};
 const rows=[],needs=[],effects=[],authorityWrites=[];let n=0,tail=Promise.resolve();
 const reading=()=>{
  state.readings++;
  const stages=Object.fromEntries(['CONTRACT_SIGNED','PAYMENT_AUTHORIZED','FUNDS_SETTLED','WORK_ACCEPTED'].map(stage=>[stage,{stage,state:stage==='WORK_ACCEPTED'&&!state.valid?'REVERSED':'REACHED',amountCents:stage==='FUNDS_SETTLED'?state.risk:100,missing:[]}]));
  return {opportunityId:'o',currency:state.currency,stages,transitions:[{stage:'WORK_ACCEPTED',kind:'acceptance',id:'t',outcome:'REJECTED',at:old,deadline:null,parties:[{role:'agreement',ref:'a'}],duty:{holder:null,action:'accept'},evidence:['controlled-history'],amountCents:100,outcomeDetail:'controlled recorded reversal'}],parties:[],dependencies:[{kind:'partial milestone',detail:'controlled partial option',satisfied:null}],owedToSuppliers:[],owedToCustomers:{totalCents:state.valid?0:state.risk,unconfirmedRefundCents:0,receivedBeyondAgreedCents:0},otherCurrencies:[],overdue:[],nextStage:null};
 };
 const eventApi={cashEventsOfKind:async(id,kind)=>rows.filter(x=>x.opportunityId===id&&x.kind===kind).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id)),recordCashEvent:async(x)=>{const event={...x,id:String(9999-++n),createdAt:time};rows.push(event);return event}};
 const req={projectId:'p',opportunityId:'o',currency:'USD',now:time};
 const api={
 '../journey/fulfillment.ts':{authorizeRefund:async x=>{effects.push(x);return {ok:true,message:'controlled only'}}},
 '../authority.ts':{BRAIN_PRINCIPAL:'BRAIN',actionContext:x=>x,checkCommercialAuthority:async({action},opt)=>{if(opt?.record!==false)authorityWrites.push(action);return {ok:state.allow&&action==='QUOTE_AND_INVOICE',authority:{id:'grant',name:'existing',policyVersion:1,maxPerActionCents:state.grant,currency:state.currency}}},emergencyStopOn:async()=>false},
 '../../../repos/cashAuthority.ts':{},
 '../../../repos/cashLock.ts':{serializeCash:async(_p,_c,fn)=>{const oldTail=tail;let release;tail=new Promise(r=>release=r);await oldTail;const size=rows.length,needsSize=needs.length;try{return await fn()}catch(e){rows.length=size;needs.length=needsSize;throw e}finally{release()}}},
 '../../../repos/cashMode.ts':eventApi,
 '../../../repos/cashLedger.ts':{listMoneyEntries:async()=>[{id:'m',kind:'PAYMENT_SETTLED',amountCents:state.risk,currency:state.currency,occurredAt:old}]},
 '../../../repos/cashPortfolio.ts':{getOpportunity:async()=>({id:'o',projectId:state.project,currency:state.currency,source:state.source,sourceClaimId:null,createdAt:'2026-12-28T00:00:00Z',title:'controlled'})},
 '../../../repos/cashJourney.ts':{observationsFor:async()=>[]},
 '../../../repos/identity.ts':{},'../needs.ts':{raiseNeed:async x=>{needs.push(x);return {ok:true}}},
 './commitments.ts':{readCommitments:async()=>reading()}
 };
 const module={exports:{}};vm.runInNewContext(code.outputText,{require:x=>api[x]??require(x),module,exports:module.exports,Date,console,Map,Set,Promise});
 const run=async()=>({d:await module.exports.recordDetectedExceptions(req),r:await module.exports.rehearseCaseOnTick(req)});
 return {state,rows,needs,effects,authorityWrites,req,run,m:module.exports};
}
(async()=>{
 let checks=[];const check=(name,pass,actual)=>checks.push({name,pass:Boolean(pass),actual});
 let s=create();
 // Same causal 03aj sequence and values; full native detection/consequence/remedy, not stubbed.
 for(const [label,risk,grant,expected,allow] of [['initial',100,100,true,false],['changed cash consequence',150,100,true,false],['unchanged exact repeat',150,100,false,false],['authority revoked',150,0,true,false],['A-B-A restore',100,100,true,false]]){
  s.state.risk=risk;s.state.grant=grant;s.state.allow=allow;
  const {d,r}=await s.run();
  check(label+' detection',(d.recorded===1)===expected,d.recorded);
  check(label+' rehearsal',r.rehearsed===expected,r.rehearsed);
 }
 const det=()=>s.rows.filter(x=>x.kind==='exception.detected'),reh=()=>s.rows.filter(x=>x.kind.startsWith('rehearsal.'));
 check('changed current consequence actually persisted',det().some(x=>x.detail.consequence.owedToCustomersCents===150),det().map(x=>x.detail.consequence.owedToCustomersCents));
 check('same clock A-B-A exact ordered revisions',det().map(x=>x.detail.decisionRevision).join(',')==='1,2,3,4',det().map(x=>x.detail.decisionRevision));
 check('same clock trace latest ordered revisions',reh().map(x=>x.detail.decisionRevision).join(',')==='1,2,3,4',reh().map(x=>x.detail.decisionRevision));
 check('only first refund need even after changed decision',s.needs.length===1,s.needs.length);
 check('zero effects',s.effects.length===0,s.effects.length);
 s.state.allow=true;let r=await s.run();check('new permission changes chosen remedy',r.d.recorded===1&&det().at(-1).detail.chosen==='PARTIAL_DELIVERY',det().at(-1).detail.chosen);
 s.state.allow=false;r=await s.run();check('revocation changes chosen remedy',r.d.recorded===1&&det().at(-1).detail.chosen===null,det().at(-1).detail.chosen);
 s.state.valid=true;r=await s.run();check('refused to traced transition recorded',r.r.rehearsed&&r.r.eventKind==='rehearsal.traced',r.r);
 s.state.valid=false;r=await s.run();check('traced to refused reversal recorded',r.r.rehearsed&&r.r.eventKind==='rehearsal.refused',r.r);
 r=await s.run();check('identical latest refusal suppressed',!r.r.rehearsed,r.r);
 check('all revisions retain original old record',det()[0].detail.consequence.owedToCustomersCents===100,det()[0].detail.consequence);
 // A foreign project row cannot suppress current scope.
 s=create();s.rows.push({id:'foreign',projectId:'foreign',opportunityId:'o',kind:'exception.detected',createdAt:time,detail:{exceptionId:'dispute:t'}});r=await s.run();check('foreign old row not suppressing fresh local',r.d.recorded===1,r.d);
 s=create();s.state.currency='EUR';r=await s.run();check('foreign currency refuses both',r.d.recorded===0&&!r.r.rehearsed,r);
 s=create();s.state.project='foreign';r=await s.run();check('foreign project refuses both',r.d.recorded===0&&!r.r.rehearsed,r);
 s=create();s.state.source=null;r=await s.run();check('unsourced rehearsal held',!r.r.rehearsed,r.r);
 s=create();await s.run();let legacy=s.rows.find(x=>x.kind==='exception.detected');delete legacy.detail.decisionRevision;delete legacy.detail.decisionCurrency;delete legacy.detail.fingerprint;r=await s.run();check('legacy detection revalidated but no new request',r.d.recorded===1&&s.needs.length===1,{r:r.d,needs:s.needs.length});
 s=create();const all=await Promise.all([s.run(),s.run()]);check('serialized identical concurrent detection one new',all.reduce((n,a)=>n+a.d.recorded,0)===1,all);check('serialized identical concurrent trace one new',all.filter(a=>a.r.rehearsed).length===1,all);check('concurrent no duplicate refund request',s.needs.length===1,s.needs.length);
 s=create();let before=s.state.readings;await s.m.rehearseCaseOnTick(s.req);check('trace uses exactly one commitment reading',s.state.readings-before===1,s.state.readings-before);
 // Manual trace remains non-tick revision; does not suppress later automatic reading.
 s=create();await s.m.rehearseStoredCase({...s.req,sourceRef:'manual',actorRef:'PERSON'});r=await s.run();check('manual trace history retained and scoped tick runs',r.r.rehearsed&&s.rows.filter(x=>x.kind.startsWith('rehearsal.')).length===2,r.r);
 s=create();await s.run();let count=s.authorityWrites.length;await s.run();check('identical replay no extra rehearsal authority writes',s.authorityWrites.length-count===4,s.authorityWrites.length-count);
 s=create();await s.m.rehearseStoredCase({...s.req,sourceRef:'manual',actorRef:'PERSON'});check('manual existing authority write behavior preserved',s.authorityWrites.length===4,s.authorityWrites.length);
 const passed=checks.filter(c=>c.pass).length,total=checks.length;
 console.log(JSON.stringify({classification:'CONTROLLED exact full native exception module, dependency and serialized lock adapters; no fresh actual outcomes/effects',source:crypto.createHash('sha1').update('blob '+Buffer.byteLength(src)+'\0'+src).digest('hex'),passed,total,checks},null,2));
 if((mode==='green'&&passed!==total)||(mode==='red'&&passed===total))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
