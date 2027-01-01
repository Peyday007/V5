// Controlled before/after: native research repository body on minimal SQLite,
// exact prior plan projection; not native PG or market outcome.
import {db, rowsState, restructureEvidenceOf, planInputsFingerprint, inputsTakenOver, planDue, nativeHeldDue, PLAN_EVIDENCE_FLOOR_MS, PLAN_REFRESH_MS} from './plan-slice.ts';
import {restructureAnswerOf,restructureEvidenceOf as directRead,goalGraphScope} from './producer-after.ts';
import {claimsAnsweringScope, getClaim, recordClaimInvalidationMet} from './replay-native-repo.ts';
import {evidencedRestructuring} from './consumer.ts';
db.exec(`
CREATE TABLE cash_opportunities(project_id TEXT,updated_at TEXT,created_at TEXT);
CREATE TABLE cash_value_layers(project_id TEXT,updated_at TEXT);
CREATE TABLE cash_money_entries(project_id TEXT);
CREATE TABLE workstreams(id TEXT,updated_at TEXT);
CREATE TABLE construction_facts(source_claim_id TEXT,project_id TEXT,workstream_id TEXT,created_at TEXT);
CREATE TABLE workstream_events(workstream_id TEXT,kind TEXT);
CREATE TABLE russell_candidates(id TEXT PRIMARY KEY,project_id TEXT,title TEXT,statement TEXT,created_at TEXT);
CREATE TABLE russell_missions(candidate_id TEXT,orchestration_id TEXT);
CREATE TABLE research_claims(id TEXT PRIMARY KEY,orchestration_id TEXT,claim TEXT,accepted INTEGER,source_url TEXT,invalidated_by TEXT,invalidation_met_at TEXT,invalidation_note TEXT,created_at TEXT);
INSERT INTO workstreams VALUES('g','2026-11-20');
INSERT INTO cash_opportunities VALUES('p','2026-11-20','2026-11-20');
`);
const scope=goalGraphScope('g','');
const opening={opportunity:{id:'o',title:'Commercial kitchen equipment install',paymentTerms:null},competitiveAward:false,price:{low:4000,value:4000},daysToCash:{high:7,value:7},directCost:{low:2500,value:2500,provenance:'EVIDENCE'}};
type M='PREPAYMENT'|'SUPPLIER_TERMS';
const mechanismText=(m:M)=>m==='PREPAYMENT'?'prepayment':'supplier terms';
const answerText=(m:M)=>m==='PREPAYMENT'?'Buyers pay a 50% deposit at order.':'Suppliers offer net 30.';
const at='2026-11-21T10:00:00.000Z';
function seed(id:string,m:M,condition:boolean){
  const candidate='q-'+id, orchestration='orch-'+id;
  const title=`Causal unknown: whether "controlled" can be restructured within the goal's limit: ${mechanismText(m)}`;
  const statement=`For causal graph ${goalGraphScope('g','o')}, establish from sourced evidence: controlled`;
  db.prepare('INSERT INTO russell_candidates VALUES (?,?,?,?,?)').run(candidate,'p',title,statement,'2026-11-20');
  db.prepare('INSERT INTO russell_missions VALUES (?,?)').run(candidate,orchestration);
  db.prepare('INSERT INTO research_claims VALUES (?,?,?,?,?,?,?,?,?)').run(id,orchestration,answerText(m),1,'https://example.invalid/controlled',condition?'terms withdrawn':null,null,null,'2026-11-20');
}
const reload=async()=>{rowsState.rows=await claimsAnsweringScope('p',scope);return rowsState.rows;};
const fp=()=>planInputsFingerprint('p','g',0), wake=(elapsed:number,last:string)=>nativeHeldDue(new Date(1000+elapsed),1000,last);
const selected=async()=>[...(await restructureEvidenceOf('p','g')).values()].flat().map(a=>a.claimId).sort();
const offset=async()=>evidencedRestructuring({...opening,restructureEvidence:(await restructureEvidenceOf('p','g')).get('o')??[]})?.offset??0;
let pass=0,total=0;
const check=(name:string,got:unknown,want:unknown)=>{const ok=JSON.stringify(got)===JSON.stringify(want);total++;pass+=Number(ok);console.log(JSON.stringify({name,got,want,ok}));};
for(const invalidateBuyer of [true,false]){
  db.exec('DELETE FROM research_claims; DELETE FROM russell_missions; DELETE FROM russell_candidates;');
  seed('buyer','PREPAYMENT',invalidateBuyer);seed('supplier','SUPPLIER_TERMS',!invalidateBuyer);
  const id=invalidateBuyer?'buyer':'supplier', keep=invalidateBuyer?'supplier':'buyer';
  const m:M=invalidateBuyer?'PREPAYMENT':'SUPPLIER_TERMS';
  await reload();
  const prior=await fp();
  const declared=(await getClaim(id))!;
  check(id+' condition declared, not met, direct admission', {declared:declared.invalidatedBy,met:declared.invalidationMetAt,admitted:!('refused' in restructureAnswerOf(declared,m))}, {declared:'terms withdrawn',met:null,admitted:true});
  check(id+' prior both funded', {selected:await selected(),offset:await offset()}, {selected:['buyer','supplier'],offset:4500});
  const no=await recordClaimInvalidationMet(keep,'no condition',at);await reload();
  check(id+' no-condition refuses and leaves funding key', {row:no,fpUnchanged:(await fp())===prior}, {row:null,fpUnchanged:true});
  const met=await recordClaimInvalidationMet(id,'withdrawn',at);const history=await reload();
  check(id+' writer and scope reader retain accepted historical rows',{meta:met?{accepted:met.accepted,at:met.invalidationMetAt,note:met.invalidationNote}:null,read:history.map(({claim})=>[claim.id,claim.accepted,claim.invalidationMetAt]).sort()}, {meta:{accepted:true,at,note:'withdrawn'},read:[['buyer',true,invalidateBuyer?at:null],['supplier',true,invalidateBuyer?null:at]]});
  check(id+' direct invalidated claim refused',!!met&&'refused' in restructureAnswerOf(met,m),true);
  check(id+' independent mechanism only survives',await selected(),[keep]);
  check(id+' surviving offset',await offset(),invalidateBuyer?2500:2000);
  const alone=await directRead('p','g',{claimsAnsweringScope:async()=>history.filter(({claim})=>claim.id===id)});
  check(id+' invalidated claim alone has no funding',evidencedRestructuring({...opening,restructureEvidence:alone.get('o')??[]})?.offset??0,0);
  const after=await fp();
  check(id+' only fingerprint position11 changes',after.split('|').map((x,i)=>x!==prior.split('|')[i]?i:-1).filter(i=>i>=0),[11]);
  check(id+' before floor',await wake(PLAN_EVIDENCE_FLOOR_MS-1,prior),null);
  check(id+' evidence wake',await wake(PLAN_EVIDENCE_FLOOR_MS,prior),'EVIDENCE');
  check(id+' not suppressed on held refresh',await wake(PLAN_REFRESH_MS,prior),'REFRESH');
  const pending=inputsTakenOver(prior,after);
  check(id+' mid-read withdrawal remains pending',planDue({now:1000+PLAN_EVIDENCE_FLOOR_MS,since:1000,inputs:after,lastInputs:pending}),'EVIDENCE');
  const repeated=await recordClaimInvalidationMet(id,'confirmed',at);await reload();
  check(id+' repeat no new wake or funding key change',{same:(await fp())===after,due:await wake(PLAN_EVIDENCE_FLOOR_MS,after)}, {same:true,due:null});
  check(id+' repeat retains accepted history', {accepted:repeated?.accepted,note:repeated?.invalidationNote,ids:rowsState.rows.map(({claim})=>claim.id).sort()}, {accepted:true,note:'confirmed',ids:['buyer','supplier']});
  seed('replacement',m,false);await reload();
  check(id+' independent new same-mechanism evidence readmits only new funding',{selected:await selected(),offset:await offset(),newWake:await wake(PLAN_EVIDENCE_FLOOR_MS,after)}, {selected:[keep,'replacement'].sort(),offset:4500,newWake:'EVIDENCE'});
}
console.log(JSON.stringify({pass,total,classification:'controlled Node SQLite, exact native research writer/reader and current producer/plan projections; NOT native DB/PG or real outcome'}));
process.exitCode=pass===total?0:1;
