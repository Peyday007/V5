'use strict';
// Controlled projected SQLite fixture. No real market claim, no application DB.
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { stripTypeScriptTypes } = require('node:module');
const { AsyncLocalStorage } = require('node:async_hooks');
const sha256 = s => createHash('sha256').update(s).digest('hex');
const plain = s => stripTypeScriptTypes(s.replace(/^import .*$/gm,'').replace(/^export /gm,''));
async function main() {
 const [src,model,repoSource,scopeSource] = process.argv.slice(2).map(p=>fs.readFileSync(p,'utf8'));
 const fn=(s,n)=>{const m=new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m').exec(s);if(!m)throw Error(n);return s.slice(m.index,s.indexOf('\n}\n',m.index)+3).replace(/^export /,'')};
 const constants=['ARRIVAL_PARTS','PLAN_EVIDENCE_FLOOR_MS','PLAN_REFRESH_MS'].map(n=>src.match(new RegExp('^(?:export )?const '+n+' = [^\\n]+','m'))[0].replace(/^export /,'')).join('\n');
 const guard=src.split('\n').find(l=>l.includes("due === 'REFRESH' && held?.acceptance.status === 'NOT_SUPPORTED'"));
 const snippet=[fn(model,'canonicalJson'),constants,...['planInputsFingerprint','inputsTakenOver','planDue'].map(n=>fn(src,n)), 'async function heldDue(due,held,projectId,fingerprint,lastInputs,id){'+guard+';return due;}'].join('\n');
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE cash_opportunities(project_id,updated_at,created_at);
 CREATE TABLE cash_value_layers(project_id,updated_at);
 CREATE TABLE cash_money_entries(project_id,id,kind,amount_cents);
 CREATE TABLE workstreams(id,updated_at);
 CREATE TABLE construction_facts(source_claim_id,project_id,workstream_id,created_at);
 CREATE TABLE cash_card_facts(id TEXT PRIMARY KEY, project_id TEXT, opportunity_id TEXT, field TEXT, kind TEXT,value TEXT,claim_id TEXT,need_id TEXT,basis TEXT,assumptions TEXT,uncertainty TEXT,decided_by TEXT,created_at TEXT,updated_at TEXT,UNIQUE(opportunity_id,field));
 CREATE TABLE workstream_events(workstream_id,kind);
 INSERT INTO workstreams VALUES('g','initial');
 INSERT INTO cash_opportunities VALUES('p','initial','initial');`);
 let queries=0, seq=0;
 const getDb = ()=>({get:async(sql,params)=>{queries++;return db.prepare(sql).get(...params)}, all:async(sql,params)=>{queries++;return db.prepare(sql).all(...params)},run:async(sql,params)=>{queries++;return db.prepare(sql).run(...params)}});
 const scope = new Function('AsyncLocalStorage',plain(scopeSource)+'\nreturn {withReadScope,scopedRead,inReadScope};')(AsyncLocalStorage);
 let at = '2026-12-30T07:12:00.000Z';
 const repo = new Function('getDb','newId','nowIso','inReadScope','scopedRead',plain(repoSource)+'\nreturn {cardFactsForProject,cardFactList,recordRecommendationFact,recordEvidenceFact,recordCardFact,withdrawEvidenceFact};')(getDb,(kind)=>kind+(++seq),()=>at,scope.inReadScope,scope.scopedRead);
 const api=new Function('getDb','restructureEvidenceOf','sha256','cardFactsForProject',stripTypeScriptTypes(snippet)+'\nreturn {planInputsFingerprint,inputsTakenOver,planDue,heldDue,PLAN_EVIDENCE_FLOOR_MS,PLAN_REFRESH_MS};')(getDb,async()=>new Map(),sha256,repo.cardFactsForProject);
 const f=()=>api.planInputsFingerprint('p','g'),since=1,now=since+api.PLAN_EVIDENCE_FLOOR_MS;
 const due=(inputs,lastInputs,clock=now)=>api.planDue({now:clock,since,inputs,lastInputs});
 const held=(last)=>api.heldDue('REFRESH',{acceptance:{status:'NOT_SUPPORTED'}},'p',f,new Map([['g',last]]),'g');
 const checks=[]; const check=(name,actual,expected)=>checks.push({name,actual,expected,pass:Object.is(actual,expected)});
 const cost = {projectId:'p', opportunityId:'opening', field:'supplierCost'};
 const other = {projectId:'p', opportunityId:'opening', field:'deliveryCost'};
 const get = async c => (await repo.cardFactList(c.opportunityId,c.projectId)).find(a=>a.field===c.field);
 const initRec = c=>repo.recordRecommendationFact({...c,value:'old-proposal',basis:'fixture',assumptions:'fixture',uncertainty:'fixture'});
 const writeEv = c=>repo.recordEvidenceFact({...c,value:'source-revised-obligation',claimId:'claim-fixture'});
 await initRec(cost);
 at='2026-12-30T07:12:01.000Z';
 await writeEv(other);
 async function late(c,write) {
   const before = await f();
   let release; const signal = new Promise(r=>{release=r});
   // Register writer while outside read scope. Let its native SQL run only after snapshot.
   const writer = signal.then(async()=>{check('arrival writer outside read scope',scope.inReadScope(),false);return write()});
   let seen;
   await scope.withReadScope(async()=>{
      seen = await get(c);
      release(); await writer;
      check('memo returns old row after writer',JSON.stringify(await get(c)),JSON.stringify(seen));
   });
   const fresh = await get(c);
   const after = await f();
   return {before,after,seen,fresh,taken:api.inputsTakenOver(before,after)};
 }
 function policy(label,x) {
   check(label+' late remains pending',x.taken,x.before);
   check(label+' late requires EVIDENCE at floor',due(x.after,x.taken),'EVIDENCE');
   check(label+' before floor is bounded',due(x.after,x.taken,now-1),null);
 }
 async function stable(label,x) {
   check(label+' late pending survives held refresh',await held(x.taken),'REFRESH');
   const consumed=api.inputsTakenOver(x.after,x.after);
   check(label+' consumed no duplicate wake',due(x.after,consumed),null);
   check(label+' consumed held refresh suppressed',await held(consumed),null);
 }
 at='2026-12-30T07:12:02.000Z';
 const correction=await late(cost,()=>writeEv(cost));
 check('correction old recommendation',correction.seen.kind,'RECOMMENDATION');
 check('correction fresh provenanced evidence',correction.fresh.kind,'EVIDENCE');
 check('correction count unchanged',correction.after.split('|')[9],correction.before.split('|')[9]);
 check('correction content changes',correction.after.split('|')[10]!==correction.before.split('|')[10],true);
 policy('correction',correction); await stable('correction',correction);
 at='2026-12-30T07:12:03.000Z';
 check('guarded evidence replay does not write',await writeEv(cost),true);
 check('guarded evidence leaves fingerprint unchanged',await f(),correction.after);
 const withdrawal=await late(other,()=>repo.withdrawEvidenceFact({...other,claimId:'claim-fixture'}));
 check('withdrawal prior evidence',withdrawal.seen.kind,'EVIDENCE');
 check('withdrawal removed fact',withdrawal.fresh,undefined);
 check('withdrawal count decreases',Number(withdrawal.after.split('|')[9])-Number(withdrawal.before.split('|')[9]),-1);
 check('withdrawal fingerprint changes',withdrawal.after!==withdrawal.before,true);
 policy('withdrawal',withdrawal); await stable('withdrawal',withdrawal);
 check('repeat withdrawal does not write',await repo.withdrawEvidenceFact({...other,claimId:'claim-fixture'}),false);
 check('repeat withdrawal fingerprint unchanged',await f(),withdrawal.after);
 at='2026-12-30T07:12:04.000Z';
 const person = await late(cost,()=>repo.recordCardFact({...cost,kind:'PERSON',value:'decision-reversed',decidedBy:'PERSON'}));
 check('person old evidence',person.seen.kind,'EVIDENCE');
 check('person fresh correction',person.fresh.kind,'PERSON');
 check('person count same',person.before.split('|')[9],person.after.split('|')[9]);
 policy('person',person); await stable('person',person);
 await initRec({projectId:'foreign',opportunityId:'foreign-opening',field:'supplierCost'});
 check('foreign arrival unchanged',await f(),person.after);
 db.exec("UPDATE cash_opportunities SET updated_at='own-write'; UPDATE workstreams SET updated_at='own-write';");
 const own = await f();
 check('own timestamp updates consumed',api.inputsTakenOver(person.after,own),own);
 // Same-time correction using the ordinary repo writer; held model saw old content.
 const sameStamp=await late(cost,()=>repo.recordCardFact({...cost,kind:'PERSON',value:'same-timestamp-correction',decidedBy:'PERSON'}));
 check('same stamp source timestamp unchanged',sameStamp.seen.updatedAt,sameStamp.fresh.updatedAt);
 check('same stamp content changed',sameStamp.fresh.value,'same-timestamp-correction');
 check('same stamp count unchanged',sameStamp.before.split('|')[9],sameStamp.after.split('|')[9]);
 check('same stamp digest changed',sameStamp.before!==sameStamp.after,true);
 policy('same stamp',sameStamp); await stable('same stamp',sameStamp);
 await repo.recordCardFact({...cost,kind:'PERSON',value:'same-timestamp-correction',decidedBy:'PERSON'});
 check('identical same-stamp replay unchanged',await f(),sameStamp.after);
 const provenance = await late(cost,()=>repo.recordCardFact({...cost,kind:'PERSON',value:'same-timestamp-correction',decidedBy:'PERSON-REVIEWED',basis:'different-source'}));
 check('same stamp provenance changed',provenance.before!==provenance.after,true);
 policy('provenance',provenance); await stable('provenance',provenance);
 at='2026-12-30T07:12:05.000Z';
 await initRec(other);
 const prior = await f();
 at='2026-12-30T07:12:04.000Z';
 const nonmax=await late(cost,()=>repo.recordCardFact({...cost,kind:'PERSON',value:'nonmax-correction',decidedBy:'PERSON'}));
 check('nonmax correction changes digest',nonmax.after!==prior,true);
 policy('nonmax',nonmax); await stable('nonmax',nonmax);
 // Keep details local and fixture-labeled.
 console.log(JSON.stringify({pass:checks.filter(x=>x.pass).length,total:checks.length,queries,checks,sourceSha256:sha256(src),modelSha256:sha256(model),repoSha256:sha256(repoSource),scopeSha256:sha256(scopeSource),fixture:'controlled SQLite projection; no actual market outcomes',runtime:process.version},null,2));
 if(checks.some(x=>!x.pass))process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=2});
