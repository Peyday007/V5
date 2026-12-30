const fs=require('fs'),vm=require('vm'),ts=require('typescript');
const [root, mode]=process.argv.slice(2);
const source=fs.readFileSync(root+'/server/services/cash/deliverables/realization.ts','utf8');
const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const day=n=>new Date(Date.UTC(2026,11,n)).toISOString();
const create=({currency='USD',rejected=false}={})=>{
 let opportunities=[{id:'prior',payer:'Buyer A',projectId:'p',currency,state:'COLLECTED'},{id:'later',payer:'Buyer A',projectId:'p',currency,state:'DELIVERING'}];
 let agreements=[{id:'priorAgreement',projectId:'p',opportunityId:'prior',currency,deliverable:'Defined scope',state:'AGREED',amountCents:10000,evidenceRef:'priorReceipt',createdAt:day(1)},{id:'laterAgreement',projectId:'p',opportunityId:'later',currency,deliverable:'New defined scope',state:'AGREED',amountCents:12000,evidenceRef:'laterReceipt',createdAt:day(5)}];
 let events=[{kind:'DELIVERED',evidenceRef:'delivery',detail:'',createdAt:day(2)},{kind:'ACCEPTED',evidenceRef:'acceptance',detail:'',createdAt:day(3)}]; if(rejected)events.push({kind:'REJECTED',evidenceRef:'rejection',detail:'',createdAt:day(4)});
 let writes=[]; const eventApi={cashEventsOfKind:async(id,kind)=>writes.filter(x=>x.opportunityId===id&&x.kind===kind),cashEventsOfKindInProject:async(id,kind)=>writes.filter(x=>x.projectId===id&&x.kind===kind),recordCashEvent:async(x)=>writes.push({...x,id:'event'+(writes.length+1),createdAt:day(7)})};
 const api={ '../capabilities.ts':{readCapabilities:async()=>[]}, '../../../repos/cashPortfolio.ts':{getOpportunity:async(id)=>opportunities.find(x=>x.id===id)}, '../../../repos/cashJourney.ts':{agreementsFor:async(id)=>agreements.filter(x=>x.opportunityId===id),agreementsInProject:async()=>agreements}, '../../../repos/cashFulfillment.ts':{fulfillmentForAgreement:async(id)=>id==='priorAgreement'?{id:'priorFulfillment',projectId:'p',opportunityId:'prior',agreementId:'priorAgreement',kind:'PERSON',performer:'Worker',supplierName:null}:null,fulfillmentEvents:async(id)=>id==='priorFulfillment'?events.map(e=>({projectId:'p',opportunityId:'prior',fulfillmentId:'priorFulfillment',...e})):[]}, '../journey/position.ts':{dealPosition:async()=>({pnl:{invoicedCents:10000,customerPaymentsCents:10000,refundsCents:0,incrementalCostsCents:0,unpaidCommitmentsCents:0,contributionCents:10000}})}, '../../../repos/cashMode.ts':eventApi};
 const module={exports:{}}; vm.runInNewContext(code,{require:(x)=>api[x]??require(x),module,exports:module.exports,Date,console,Map,Set,Promise}); return {m:module.exports,agreements,events,writes,opportunities};
};
(async()=>{
 const results=[];
 const run=async(s)=>{await s.m.recordRealization({projectId:'p',opportunityId:'prior',currency:'USD'});return await s.m.repeatBusinessObservations('p','USD');}
 let s=create();let r=await run(s);results.push({case:'valid follow-up',count:r.length,pass:r.length===1}); 
 s.agreements[1].state='RELEASED';r=await run(s);results.push({case:'valid prior follow-up then released',count:r.length,storedAftercare:s.writes.filter(x=>x.kind==='aftercare.recorded').length,pass:r.length===0});
 s=create({currency:'EUR'});r=await run(s);results.push({case:'EUR agreements read as USD',count:r.length,measures:r[0]?.measures,pass:r.length===0});
 s=create({rejected:true});r=await run(s);results.push({case:'acceptance reversed before later agreement',count:r.length,pass:r.length===0});
 s=create();await run(s);s.events.push({kind:'REJECTED',evidenceRef:'lateReversal',detail:'reversed',createdAt:day(8)});r=await run(s);results.push({case:'acceptance later reversed, former row remains',count:r.length,storedAftercare:s.writes.filter(x=>x.kind==='aftercare.recorded').length,pass:r.length===0&&s.writes.filter(x=>x.kind==='aftercare.recorded').length===1});
 s=create();await run(s);s.agreements[1].amountCents=15000;r=await run(s);results.push({case:'later agreement amount changed',count:r.length,pass:r.length===0});
 s=create();s.events[1].evidenceRef=null;r=await run(s);results.push({case:'acceptance has no evidence',count:r.length,pass:r.length===0});
 s=create();s.agreements[0].state='RELEASED';r=await run(s);results.push({case:'prior agreement released',count:r.length,pass:r.length===0});
 s=create();s.opportunities[1].projectId='foreign';r=await run(s);results.push({case:'later opportunity is foreign',count:r.length,pass:r.length===0});
 s=create();s.agreements[1].currency='EUR';r=await run(s);results.push({case:'later agreement wrong currency',count:r.length,pass:r.length===0});
 s=create();s.events.push({kind:'DELIVERED',evidenceRef:'redelivery',detail:'',createdAt:day(4)});r=await run(s);results.push({case:'redelivery not yet accepted',count:r.length,pass:r.length===0});
 s=create({rejected:true});s.events.push({kind:'DELIVERED',evidenceRef:'redelivery',detail:'',createdAt:day(4)},{kind:'ACCEPTED',evidenceRef:'newAcceptance',detail:'',createdAt:day(4)});r=await run(s);results.push({case:'valid redelivery accepted before follow-up',count:r.length,pass:r.length===1});
 s=create();await run(s);r=await run(s);results.push({case:'repeated observation stable',count:r.length,storedAftercare:s.writes.filter(x=>x.kind==='aftercare.recorded').length,pass:r.length===1&&s.writes.filter(x=>x.kind==='aftercare.recorded').length===1});
 s=create();await s.m.recordAftercareEvent({projectId:'p',opportunityId:'prior',record:{kind:'RENEWAL',partyId:'payer:buyer a',at:day(5),evidence:'controlled signed renewal',valueCents:14000},recordKey:'manual-1',actorRef:'PERSON'});r=await s.m.repeatBusinessObservations('p','USD');results.push({case:'explicit manual same currency retained',count:r.length,pass:r.length===1});r=await s.m.repeatBusinessObservations('p','EUR');results.push({case:'explicit manual different currency held',count:r.length,pass:r.length===0});
 s=create();await run(s);for(const row of s.writes.filter(x=>x.kind==='aftercare.recorded'))delete row.detail.currency;r=await s.m.repeatBusinessObservations('p','USD');results.push({case:'legacy auto with exact agreement currency and live evidence retained',count:r.length,pass:r.length===1});
 s=create();await s.m.recordAftercareEvent({projectId:'p',opportunityId:'prior',record:{kind:'RENEWAL',partyId:'payer:buyer a',at:day(5),evidence:'controlled legacy renewal',valueCents:14000},recordKey:'manual-2',actorRef:'PERSON'});for(const row of s.writes)delete row.detail.currency;r=await s.m.repeatBusinessObservations('p','USD');results.push({case:'legacy manually stated price without currency held, history retained',count:r.length,history:s.writes.length,pass:r.length===0&&s.writes.length===1});
 s=create();s.events[1].projectId='foreign';r=await run(s);results.push({case:'foreign acceptance event cannot support prior opening',count:r.length,pass:r.length===0});
 const passed=results.filter(x=>x.pass).length;
 console.log(JSON.stringify({classification:'CONTROLLED exact full native realization.ts with mocked dependencies, no new market evidence',source:require('crypto').createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0'+source).digest('hex'),passed,total:results.length,results},null,2));
 if(mode==='green'&&passed!==results.length||mode==='red'&&passed===results.length)process.exitCode=1;
})().catch(x=>{console.error(x);process.exitCode=1});
