'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite'),{createHash}=require('node:crypto');
const ts=require('../g3-03cq-fence-owned/native/node_modules/typescript');
const gatePath=path.resolve(process.argv[2]); const root=path.resolve('before/server');
const checks=[],sources={};
const schema=`
CREATE TABLE owner_intents(intent_id TEXT, version INTEGER, verbatim TEXT, source_locator TEXT, actor TEXT, actor_kind TEXT, created_at TEXT, scope TEXT, supersedes_version INTEGER, observable_outcome TEXT, prev_digest TEXT, digest TEXT, UNIQUE(intent_id,version));
CREATE TABLE intent_bindings(id TEXT, artifact_kind TEXT, artifact_ref TEXT, intent_id TEXT,intent_version INTEGER,intent_digest TEXT,requirement_ids TEXT,created_at TEXT,UNIQUE(artifact_kind,artifact_ref,intent_id,intent_version,intent_digest));
CREATE TABLE intent_requirements(id TEXT, intent_id TEXT, created_at TEXT);
CREATE TABLE workstream_events(id TEXT,workstream_id TEXT,kind TEXT,summary TEXT,detail TEXT,actor_ref TEXT,created_at TEXT);
CREATE TABLE failure_events(id TEXT,kind TEXT,mechanism_id TEXT,work_ref TEXT,detail TEXT);
`;
function check(name, a, e){try{assert.deepStrictEqual(a,e);checks.push({name,pass:true})}catch(err){checks.push({name,pass:false,actual:a,expected:e})}}
async function fixture(kind) {
 const sql=new DatabaseSync(':memory:'); sql.exec(schema);let count=0,routes=[],brokenRead=false;
 const db={all:async(q,p=[])=>{if(brokenRead&&q.includes('workstream_events'))throw Error('controlled read unavailable');return sql.prepare(q).all(...p)},get:async(q,p=[])=>sql.prepare(q).get(...p),run:async(q,p=[])=>sql.prepare(q).run(...p)};
 const cache=new Map(); const stubs={
  'db/database.ts':{getDb:()=>db},
  'repos/failureMemory.ts':{recordFailureEvent:async e=>sql.prepare('INSERT INTO failure_events VALUES (?,?,?,?,?)').run('f'+(++count),e.kind,e.mechanismId,e.workRef,e.detail)},
  'services/planning/sessionPlanning.ts':{continuePlanning:async goal=>routes.push(goal)},
 };
 function load(rel) {
  if(stubs[rel])return stubs[rel];
  if(cache.has(rel))return cache.get(rel).exports;
  const filename=rel==='services/intent/gate.ts'?gatePath:path.join(root,rel);
  const src=fs.readFileSync(filename,'utf8');sources[rel]=createHash('sha256').update(src).digest('hex');
  const out=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true},reportDiagnostics:true});
  assert.equal(out.diagnostics.length,0);
  const m={exports:{}};cache.set(rel,m);
  new Function('require','module','exports',out.outputText)(x=>x.startsWith('.')?load(path.posix.normalize(path.posix.join(path.posix.dirname(rel),x))):require(x),m,m.exports);return m.exports;
 }
 const gate=load('services/intent/gate.ts'),repo=load('repos/intents.ts'), domain=load('domain/instructionFidelity.ts');
 const I=gate.PLANNING_SYSTEM_INTENT,G='wst_controlled',R='rev_controlled',REF='final:'+G+':'+R;
 const mk=(text,at)=>({intentId:I,verbatim:text,sourceLocator:'controlled/test',actor:'CONTROLLED',actorKind:'OWNER',createdAt:at,scope:{cycles:['PLANNING'],goalId:null},observableOutcome:'controlled test'});
 const i1=domain.nextIntentVersion(mk('first controlled intent','2026-12-31T08:00:00Z'),null);const i2=domain.nextIntentVersion(mk('second controlled intent','2026-12-31T08:00:02Z'),i1);await repo.insertIntent(i1);
 const old=domain.headerOf(i1),next=domain.headerOf(i2),rev=(goal=G,rid=R)=>({goalId:goal,revisionId:rid,digest:'controlled-digest',contractDigest:'controlled-contract'});
 function event(g,k,d){sql.prepare('INSERT INTO workstream_events VALUES (?,?,?,?,?,?,?)').run('e'+(++count),g,k,'controlled',JSON.stringify(d),'CONTROLLED','2026-12-31T08:00:01Z')}
 const publish=(g=G,rid=R,st=old,p=rev(g,rid))=>event(g,'PLANNING_FINAL',{revisionId:rid,digest:p.digest,contractDigest:p.contractDigest,plan:p,intent:st});
 const revision=(g=G,rid=R,st=old)=>event(g,'PLANNING_REVISION',{revision:rev(g,rid),intent:st});
 const supersede=async()=>{await repo.insertIntent(i2);gate.forgetIntentCache()};
 const binding=async(name,args=[ 'PLAN',REF,[],I])=>{let b=null;try{b=await gate.bindArtifact(...args)}catch{} return b};
 const get=async()=>{const {bindings}=await gate.fidelityStatus({artifactRef:REF});return bindings.map(x=>[x.intent.version,x.state])};
 if(kind==='superseded') {revision();publish();await supersede();const b=await binding(kind);check('delayed PLAN historical intent not reattributed after supersession',b?.intent,old);check('fidelityStatus stale rather than false current',await get(),[[1,'STALE']]);const n=await gate.recordInvalidations();await new Promise(r=>setImmediate(r));check('invalidation sweep notices superseded publication',n,1);check('replanning called once and only for exact goal',routes,[G]);check('repeat sweep is deduped',await gate.recordInvalidations(),0)}
 if(kind==='withdrawn') {revision();publish();event(G,'PLANNING_INVALIDATED',{revisions:[R]});const b=await binding(kind);check('same-intent withdrawal preserves exact historical binding rather than pretending it never existed',b?.intent,old);check('CURRENT here labels only intent provenance, not plan authorization',await get(),[[1,'CURRENT']]);check('no owner-intent supersession route for same-intent withdrawal (planningState owns this)',await gate.recordInvalidations(),0)}
 if(kind==='dissent') {revision();publish();event(G,'PLANNING_REVIEW',{review:{verdict:'REVISE',revisionId:R}});const b=await binding(kind);check('same-intent dissent retains historical provenance',b?.intent,old);check('same-intent dissent not a new instruction',await gate.recordInvalidations(),0)}
 if(kind==='stable') {revision();publish();publish();let b=await binding();check('matching repeat FINAL and stable valid revision bind',b?.intent,old);let b2=await binding();check('idempotent repeated bind',b2?.id,b?.id);check('one actual binding row',sql.prepare('SELECT COUNT(*) n FROM intent_bindings').get().n,1)}
 if(kind==='missing') {revision();check('no durable FINAL, no forged binding',await binding(),null)}
 if(kind==='foreign') {revision();publish('wst_other');check('foreign goal FINAL cannot confer provenance',await binding(),null)}
 if(kind==='ambiguous') {revision();publish();publish(G,R,next);check('conflicting FINAL intent stamps held',await binding(),null)}
 if(kind==='missingRevision') {publish();check('no durable revision, no binding',await binding(),null)}
 if(kind==='duplicateRevision') {revision();revision();publish();check('conflicting or duplicate revision history held',await binding(),null)}
 if(kind==='wrongDigest') {revision();publish(G,R,old,{...rev(),digest:'wrong'});check('publication payload mismatches exact revision held',await binding(),null)}
 if(kind==='brokenHeader') {revision(G,R,{...old,digest:'unverified'});publish(G,R,{...old,digest:'unverified'});check('header must correspond to verified chain',await binding(),null)}
 if(kind==='unreadable') {revision();publish();brokenRead=true;check('unavailable exact FINAL read cannot bind current intent',await binding(),null)}
 if(kind==='legacy') {revision(G,R,null);publish(G,R,null);check('missing historical provenance cannot be silently upgraded',await binding(),null)}
 if(kind==='scope') {const b=await binding(kind,['SPECIFICATION','goal-contract:'+G+':v1',[],I]);check('unrelated SPECIFICATION current binding unchanged',b?.intent,old);const b2=await binding(kind,['PLAN','registry:controlled',[],I]);check('nonfinal PLAN binding behavior unchanged',b2?.intent,old)}
 sql.close();
}
(async()=>{for(const k of ['superseded','withdrawn','dissent','stable','missing','foreign','ambiguous','missingRevision','duplicateRevision','wrongDigest','brokenHeader','unreadable','legacy','scope'])await fixture(k);const pass=checks.filter(c=>c.pass).length;console.log(JSON.stringify({pass,total:checks.length,sources,checks,controlled:'Synthetic native SQLite rows, actual gate/intents/register/domain code, controlled continuation and failure recording sinks; no effects, review or real outcomes.'},null,2));process.exitCode=pass===checks.length?0:1})().catch(err=>{console.error(err);process.exitCode=2});
