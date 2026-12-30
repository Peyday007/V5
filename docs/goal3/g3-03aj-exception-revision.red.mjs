import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
const source=readFileSync(process.argv[2],'utf8');
const extract=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start))).replace(/^export /gm,'');
const detect=extract('export async function recordDetectedExceptions','\n/*\n * Carrying a remedy');
const rehearse=source.slice(source.indexOf('export async function rehearseCaseOnTick')).replace(/^export /gm,'');
let events=[],offers=[],refunds=[],risk=100,grant=100,now='2026-12-30T01:00:00.000Z';
const shim={
 detectFromRows:async()=>({reading:{transitions:[{id:'t',outcome:'FAILED',at:'2026-12-29T01:00:00.000Z'}],money:{owedBackCents:risk}},detected:[{id:'ex',kind:'REFUND',detail:'controlled obligation reversal',source:'observation',transitionId:'t',evidence:'source'}]}),
 cashEventsOfKind:async(id,kind)=>events.filter(e=>e.opportunityId===id&&e.kind===kind),
 recordCashEvent:async(e)=>events.push({...e,createdAt:now}),
 remedyAuthorityFor:async()=>({grant:{limit:grant},standing:[]}),factsFromReading:reading=>reading.money,
 selectRemedy:({facts,authority})=>({consequence:{owedBackCents:facts.owedBackCents},options:[],chosen:null,needs:[facts.owedBackCents>authority.grant.limit?'OWNER':'NO_EFFECT'],safeWork:[]}),
 raiseRefundApproval:async(x)=>refunds.push(x.selection),
 getOpportunity:async()=>({id:'o',projectId:'p'}),caseSourceRef:()=> 'actual_source_ref_fixture',recoveredRemedies:async()=>[],
 createHash,rehearseStoredCase:async x=>{const detail={fingerprint:x.fingerprint,risk,grant};events.push({...x,kind:'rehearsal.traced',detail,createdAt:now});offers.push(detail);return {eventKind:'rehearsal.traced'}}
};
const run=Function(...Object.keys(shim),stripTypeScriptTypes(detect+'\n'+rehearse,{mode:'transform'})+'\nreturn {recordDetectedExceptions,rehearseCaseOnTick}')( ...Object.values(shim));
const req=()=>({projectId:'p',opportunityId:'o',currency:'USD',now});
const records=[];
for(const [label,amount,limit,expected] of [['initial',100,100,true],['changed cash consequence',150,100,true],['unchanged exact repeat',150,100,false],['authority revoked',150,0,true],['A-B-A restore',100,100,true]]){
 risk=amount;grant=limit;now=new Date(Date.parse(now)+1000).toISOString();
 let d=await run.recordDetectedExceptions(req()),r=await run.rehearseCaseOnTick(req());
 records.push({label,expected,detectedRecorded:d.recorded===1,rehearsed:r.rehearsed,detectedPass:(d.recorded===1)===expected,rehearsalPass:r.rehearsed===expected});
}
const total=records.length*2,passed=records.reduce((n,x)=>n+Number(x.detectedPass)+Number(x.rehearsalPass),0);
console.log(JSON.stringify({classification:'CONTROLLED exact source exception/rehearsal consumers, dependency adapters; no real business action or receipt',source:createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0'+source).digest('hex'),passed,total,records},null,2));
