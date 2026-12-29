'use strict';
const fs=require('fs'),ts=require('typescript'),assert=require('assert/strict'),{createHash}=require('crypto');
const [root]=process.argv.slice(2);
function extract(file,names,constants=[]){
 const sf=ts.createSourceFile(file,fs.readFileSync(root+'/'+file,'utf8'),ts.ScriptTarget.Latest,true);
 assert.equal(sf.parseDiagnostics.length,0);
 const chosen=sf.statements.filter(x=>ts.isFunctionDeclaration(x)&&names.includes(x.name?.text)||ts.isVariableStatement(x)&&x.declarationList.declarations.some(d=>constants.includes(d.name.getText(sf)))).map(x=>x.getText(sf).replace(/^export /,''));
 assert.equal(chosen.length,names.length+constants.length);return chosen.join('\n');
}
const source=[
 extract('target.ts',['countedKinds','achievedFrom','readTarget'],['DAY','RUN_RATE_DAYS','GOAL_METRIC_LABEL','METRIC_RULES']),
 extract('sessionPlanning.ts',['planBasis','basisChanges'],['fingerprint']),
 extract('plan.ts',['continuationOf']),
 'return {readTarget,planBasis,basisChanges,continuationOf};',
].join('\n').replace(/\bimport\(/g,'readModule(');
const tr=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});assert.equal(tr.diagnostics.length,0);
const realDate=Date,day=86400000;
let clock=Date.parse('2026-12-29T12:00:00Z');
class ControlledDate extends Date{constructor(...args){super(...(args.length?args:[clock]))}static now(){return clock}}
let recurring=true,ledger='same-ledger-all-time',goal={id:'g',title:'CONTROLLED goal',intent:'CONTROLLED goal',projectId:'p',executionStartedAt:null,target:{projectId:'p',currency:'USD',metric:'COLLECTED_CASH',amountCents:1000,setAt:'2026-10-01T00:00:00Z',capitalCeilingCents:1000}};
let rows=[{kind:'CUSTOMER_PAYMENT',cents:1200,at:clock-30*day+1000},{kind:'SETTLEMENT',cents:1200,at:clock-30*day+1000}];
let failRead=false,evidence='same-claim-evidence',api;
const totalsByKind=async({since,asOf})=>{if(failRead)throw Error('CONTROLLED unreadable actual ledger');const result={};for(const r of rows)if(r.at>=Date.parse(since)&&r.at<=Date.parse(asOf)){result[r.kind]=(result[r.kind]??0)+r.cents}return result};
const deps={Date:ControlledDate,createHash,goalScope:()=>({recurring:recurring?'MONTHLY':null}),capitalRemovedByOwner:async()=>false,daysLeftOf:()=>10,totalsByKind,
 liveGoal:async()=>goal,storedTerms:async()=>{const t=await api.readTarget(goal);return {proven:t.proven,projectId:t.projectId,actualProgressCents:t.achievedCents,exclusions:[],ownerPhysicalWork:null,requiredProbability:0.8,currency:t.currency,targetCents:t.targetCents,windowDays:30}},
 openingRecords:async ids=>new Map(ids.map(id=>[id,{card:{id},agreements:[],facts:[]}])),cashPlanningBasis:async()=>ledger,cashPosition:async()=>null,heldCentsForProject:async()=>0,goalFundingBasis:async()=>null,
 readModule:async()=>({revisionEvidenceFingerprint:async()=>evidence}),weighedBy:r=>r.strategy.opportunityIds};
api=new Function(...Object.keys(deps),tr.outputText)(...Object.values(deps));
let pass=0,fail=0;const test=async(label,fn)=>{try{await fn();pass++;console.log('PASS',label)}catch(e){fail++;console.log('FAIL',label,e.message)}};
const base={achieved:false,daysLeft:10,outcomeRecorded:true,policy:'SQUEEZE',acceptance:'NEEDS_EVIDENCE'};
(async()=>{
 const beforeTarget=await api.readTarget(goal),before=await api.planBasis('g',['o']);
 await test('actual recurring target holds unclassified receipts with equal conservative zero',()=>{assert.equal(beforeTarget.achievedCents,0);assert.equal(beforeTarget.recurringAttribution.unclassifiedCustomerPaymentCents,1200);assert.equal(beforeTarget.recurringAttribution.unclassifiedSettlementCents,1200)});
 await test('unchanged current attribution does not invalidate on clock alone',async()=>{clock+=100;assert.deepEqual(await api.basisChanges('g',before),[])});
 clock+=2000;
 const afterTarget=await api.readTarget(goal),after=await api.planBasis('g',['o']);
 await test('actual trailing receipt expiry changes amounts but not ledger aggregate or progress',()=>{assert.equal(afterTarget.achievedCents,beforeTarget.achievedCents);assert.equal(afterTarget.recurringAttribution.unclassifiedCustomerPaymentCents,0);assert.equal(afterTarget.recurringAttribution.unclassifiedSettlementCents,0)});
 await test('same-ledger trailing expiry invalidates persisted basis',()=>assert.notEqual(after.financialFeedback,before.financialFeedback));
 await test('existing actual basisChanges holds the persisted forecast based on prior recurring attribution',async()=>assert.ok((await api.basisChanges('g',{...before,quantProjectId:'p',quantEvidence:evidence},{strategy:{opportunityIds:['o']}},true)).some(s=>s.includes('target proof basis changed'))));
 await test('a fresh check remains current while no further input changes',async()=>assert.deepEqual(await api.basisChanges('g',after),[]));
 recurring=false;
 const ordinary=await api.planBasis('g',['o']);
 await test('ordinary target genuine payment/proof remains readable',async()=>{const t=await api.readTarget(goal);assert.equal(t.achieved,true);assert.equal(t.achievedCents,1200);assert.equal(t.recurringAttribution,undefined)});
 await test('ordinary clock-only condition does not invalidate',async()=>{clock+=day;assert.deepEqual(await api.basisChanges('g',ordinary),[])});
 await test('unreadable target basis fails closed',async()=>{failRead=true;assert.ok((await api.basisChanges('g',ordinary))[0].includes('could not be read'));failRead=false});
 await test('same actual remaining target after refund resumes eligible search during open window',async()=>{rows.push({kind:'REFUND',cents:400,at:clock-1});const t=await api.readTarget(goal);assert.equal(t.achieved,false);assert.equal(t.remainingCents,200);assert.equal(api.continuationOf({...base,achieved:t.achieved}).continues,true)});
 await test('recorded prior achievement cannot override current open accepted plan',()=>assert.equal(api.continuationOf({...base,acceptance:'ACCEPTED'}).continues,true));
 await test('ordinary infeasibility remains a stop after reversal',()=>assert.equal(api.continuationOf({...base,acceptance:'NOT_SUPPORTED'}).continues,false));
 await test('instant-only infeasibility remains a bounded search',()=>assert.equal(api.continuationOf({...base,acceptance:'NOT_SUPPORTED',instantOnly:true}).continues,true));
 await test('closed deadline stays stopped despite historic outcome or current achievement',()=>{assert.equal(api.continuationOf({...base,daysLeft:0}).continues,false);assert.equal(api.continuationOf({...base,daysLeft:0,achieved:true}).continues,false)});
 await test('current achieved open window continues unchanged',()=>assert.equal(api.continuationOf({...base,achieved:true}).continues,true));
 console.log(JSON.stringify({pass,fail}));if(fail)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
