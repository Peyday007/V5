import {db, rowsState, restructureEvidenceOf, planInputsFingerprint, inputsTakenOver, planDue, nativeHeldDue, PLAN_EVIDENCE_FLOOR_MS, PLAN_REFRESH_MS} from './plan-slice.ts';
db.exec(`
CREATE TABLE cash_opportunities(project_id TEXT,updated_at TEXT,created_at TEXT);
CREATE TABLE cash_value_layers(project_id TEXT,updated_at TEXT);
CREATE TABLE cash_money_entries(project_id TEXT);
CREATE TABLE workstreams(id TEXT,updated_at TEXT);
CREATE TABLE construction_facts(source_claim_id TEXT,project_id TEXT,workstream_id TEXT,created_at TEXT);
CREATE TABLE workstream_events(workstream_id TEXT,kind TEXT);
INSERT INTO workstreams VALUES('g','2026-11-20');
INSERT INTO cash_opportunities VALUES('p','2026-11-20','2026-11-20');
`);
const claim=(id:string,text:string,mechanism='prepayment',accepted=true,sourceUrl:string|null='https://example.invalid/controlled',goal='g')=>({claim:{id,claim:text,accepted,sourceUrl},idea:{title:`Causal unknown: whether "controlled" can be restructured within the goal's limit: ${mechanism}`,statement:`For causal graph goal:${goal}:opening:o, establish from sourced evidence: controlled`}});
const buyer=claim('buyer','Buyers pay a 50% deposit at order.'), supplier=claim('supplier','Suppliers offer net 30.','supplier terms');
const fp=()=>planInputsFingerprint('p','g',0), wake=(elapsed:number,last:string)=>nativeHeldDue(new Date(1000+elapsed),1000,last);
const selected=async()=>[...(await restructureEvidenceOf('p','g')).values()].flat().map(a=>a.claimId).sort();
let pass=0,total=0;
const check=(name:string,got:unknown,want:unknown)=>{const ok=JSON.stringify(got)===JSON.stringify(want);total++;pass+=Number(ok);console.log(JSON.stringify({name,got,want,ok}));};
const restricted=[
  'Net 30 terms are offered only to established accounts.',
  'Suppliers offer net 30 subject to credit approval.',
  'Distributors extend 30-day terms on approved credit.',
  'Vendors offer terms of 30 days upon credit approval.',
  'Suppliers offer net-30 to approved accounts only.',
  'Subject to credit approval, suppliers invoice net 30.',
  'Suppliers offer net 30. Credit approval is required.',
  'Suppliers offer net 30 terms only after three orders.',
  'Suppliers extend net 30 with approved credit.',
  'Suppliers offer net 30 terms only for approved accounts.',
];
for(const term of restricted){
 const adverse=claim('adverse',term,'supplier terms'), unaccepted=claim('unaccepted',term,'supplier terms',false), unsourced=claim('unsourced',term,'supplier terms',true,null), foreign=claim('foreign',term,'supplier terms',true,'https://example.invalid/controlled','other');
 rowsState.rows=[buyer,supplier];const prior=await fp();
 check(term+' prior both admitted',await selected(),['buyer','supplier']);
 rowsState.rows=[buyer,supplier,unaccepted,unsourced,foreign];check(term+' ineligible controls unchanged',(await fp())===prior,true);
 rowsState.rows=[buyer,supplier,adverse];const after=await fp();
 check(term+' only independent buyer survives',await selected(),['buyer']);
 check(term+' only position11 changed',after.split('|').map((x,i)=>x!==prior.split('|')[i]?i:-1).filter(i=>i>=0),[11]);
 check(term+' before floor',await wake(PLAN_EVIDENCE_FLOOR_MS-1,prior),null);
 check(term+' evidence wake',await wake(PLAN_EVIDENCE_FLOOR_MS,prior),'EVIDENCE');
 check(term+' correction not suppressed at refresh',await wake(PLAN_REFRESH_MS,prior),'REFRESH');
 const taken=inputsTakenOver(prior,after);
 check(term+' new correction during read remains pending',planDue({now:1000+PLAN_EVIDENCE_FLOOR_MS,since:1000,inputs:after,lastInputs:taken}),'EVIDENCE');
 check(term+' no repeat wake after read',await wake(PLAN_EVIDENCE_FLOOR_MS,after),null);
 rowsState.rows=[adverse,supplier,buyer,claim('repeat',term,'supplier terms')];
 check(term+' repeated reordered adverse same funding fingerprint',(await fp())===after,true);
 rowsState.rows=[];const empty=await fp();
 rowsState.rows=[adverse,supplier];check(term+' adverse-first supplier-only remains held',await selected(),[]);
 check(term+' no wake on contested supplier-only evidence',(await fp())===empty,true);
}
console.log(JSON.stringify({pass,total,classification:'controlled exact current G3 producer and native plan fingerprint/wake projections with SQLite stub ledger; not full DB/PG or real outcomes'}));
process.exitCode=pass===total?0:1;
