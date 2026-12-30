/** Exact-source controlled SQLite replay. Uses actual minPlanOutcomes and Wilson formula; no real market claims or effects. */
import {stripTypeScriptTypes} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2]||'.',mode=process.argv[3]||'green';
const source=name=>readFileSync(resolve(root,name),'utf8');
const ready=source('server/services/goals/planReady.ts');
const plan=source('server/services/goals/plan.ts'),target=source('server/services/goals/target.ts'),cash=source('server/repos/cashLedger.ts');
const hash=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
const strip=s=>stripTypeScriptTypes(s,{mode:'transform'});
for(const s of [plan,target,cash,ready])strip(s);
const slice=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i+1);if(i<0||j<0)throw Error(a);return s.slice(i,j)};
const code=[
 slice(cash,'export function canonicalMoneyOccurrence','/**\n * Write one money'),
 slice(cash,'export async function totalsByKind','/** Material goal money'),
 slice(target,'export const GOAL_METRIC_LABEL','export interface TargetReading'),
 slice(target,'export const METRIC_RULES','/**\n * Whether the owner removed'),
 slice(target,'export async function readTarget','export type SetTargetResult'),
 slice(plan,'export async function measuredPlanChance',"/**\n * The owner's acceptance rule"),
 slice(plan,'export async function recordGoalOutcome',"/** The tick's pass:"),
 slice(plan,'const lastReadings =','const lastTopUp ='),
 slice(plan,plan.includes('async function latestRecordedReading')?'async function latestRecordedReading':'export async function latestReading','export async function listReadings'),
 slice(plan,'export async function listReadings','/**\n * What a reading says'),
 slice(plan,'export function readingDigest','/**\n * The verdict a persisted'),
 ...(plan.includes('export async function recheckMeasuredReading')?[slice(plan,'export async function recheckMeasuredReading','/**\n * The acceptance a persisted reading stores')]:[]),
 'const lastInputs = new Map();',
 // Execute the exact notification boundary with all external writes replaced by counters.
 slice(ready,'function setKey','/** The operator'),
 ready.slice(ready.indexOf('export async function notifyPlanReady')).replaceAll("await import('./plan.ts')","localPlan").replaceAll("await import('../ownerNotices.ts')","ownerNotices"),
 'const localPlan={heldReading,'+(plan.includes('export async function currentHeldReading')?'currentHeldReading, currentMeasuredAcceptance,':'')+'readGoalPlan:async()=>null}; const inFlight=new Set();',
].join('\n').replace(/^export /gm,'');
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE cash_money_entries(id TEXT PRIMARY KEY,project_id TEXT,currency TEXT,kind TEXT,amount_cents INTEGER,occurred_at TEXT,created_at TEXT);
CREATE TABLE goal_plan_readings(id TEXT PRIMARY KEY,workstream_id TEXT,created_at TEXT,verdict TEXT,forecast TEXT);
CREATE TABLE goal_outcomes(id TEXT PRIMARY KEY,workstream_id TEXT,reading_id TEXT,kind TEXT,achieved_cents INTEGER,target_cents INTEGER,detail TEXT,observed_at TEXT,UNIQUE(reading_id,kind));
CREATE TABLE workstreams(id TEXT PRIMARY KEY,target_project_id TEXT,target_currency TEXT,target_metric TEXT,target_set_at TEXT,target_amount_cents INTEGER,title TEXT,intent TEXT,outcome TEXT,due_at TEXT,execution_window_days INTEGER,execution_started_at TEXT);
CREATE TABLE workstream_events(id TEXT PRIMARY KEY,workstream_id TEXT,kind TEXT,summary TEXT,detail TEXT,actor_ref TEXT,created_at TEXT);`);
const at=(day,h=0)=>new Date(Date.UTC(2026,11,day,h)), stamp=d=>at(d).toISOString();
let n=0,ledgerPages=0,dbCalls=0,afterScan=null,monthly=false,goals=new Map(),factHook=null,noticeReadHook=null,notices=0,failCohort=false;
const getDb=()=>({
 all:(q,p)=>{dbCalls++;if(failCohort&&q.includes('WITH cohorts AS'))throw Error('controlled DB failure');if(q.includes('SELECT id, kind, amount_cents, occurred_at, created_at'))ledgerPages++;return db.prepare(q).all(...p)},
 get:(q,p)=>{dbCalls++;return db.prepare(q).get(...p)},
 run:(q,p)=>{dbCalls++;if(q.startsWith('INSERT INTO goal_outcomes')&&afterScan){const cb=afterScan;afterScan=null;cb()}return db.prepare(q).run(...p)},
});
const money=(g,kind,amount,happened,known=happened,project=g.target.projectId,currency=g.target.currency)=>db.prepare('INSERT INTO cash_money_entries VALUES(?,?,?,?,?,?,?)').run('m'+ ++n,project,currency,kind,amount,stamp(happened),stamp(known));
const getWorkstream=async id=>goals.get(id)??null;
const recordWorkstreamEvent=async input=>db.prepare('INSERT INTO workstream_events VALUES(?,?,?,?,?,?,?)').run('ev'+ ++n,input.workstreamId,input.kind,input.summary,JSON.stringify(input.detail),input.actorRef,input.at??new Date().toISOString());
const workstreamEventsOfKind=async(id,kind,since,limit)=>db.prepare('SELECT * FROM workstream_events WHERE workstream_id=? AND kind=? AND created_at>=? ORDER BY created_at DESC,id DESC LIMIT ?').all(id,kind,since,limit).map(r=>({actorRef:r.actor_ref,detail:JSON.parse(r.detail)}));
const effectiveDueAtOfRow=(row,now)=>row.execution_window_days>0?(row.execution_started_at?new Date(Date.parse(row.execution_started_at)+Number(row.execution_window_days)*86400000).toISOString():new Date(now.getTime()+Number(row.execution_window_days)*86400000).toISOString()):row.due_at;
const ownerNotices={readOwnerNotice:async()=>noticeReadHook?.()??null,recordOwnerNotice:async()=>{notices++;return {created:true}}};
let acceptedSinceRead=null;const planReadyFacts=async(id,r)=>{factHook?.();return {hermes:null,acceptance:{probability:null},acceptedSince:await acceptedSinceRead(id,r.acceptance.accepted.opportunityIds,r.acceptance.probability?.evidenceId)}};
const planReady=()=>({ready:true,conditions:{}}),planReadyNotice=()=>({subject:'controlled',text:'controlled'});
const sha256=s=>createHash('sha256').update(s).digest('hex');
const canonicalJson=JSON.stringify;
// Exact Wilson arithmetic from source c904a7f0, goalScenario.ts:2574.
function wilson(successes,trials,z=1.96){if(trials<=0)return {low:0,high:1};const p=successes/trials,denom=1+(z*z)/trials,centre=p+(z*z)/(2*trials),margin=z*Math.sqrt((p*(1-p))/trials+(z*z)/(4*trials*trials));return {low:Math.max(0,(centre-margin)/denom),high:Math.min(1,(centre+margin)/denom)}}
const deps={getDb,getWorkstream,canonicalJson,sha256,ownerNotices,planReadyFacts,planReady,planReadyNotice,createHash,planProgress:()=>({}),reconstructionDigest:()=>null,missingTransactionStages:()=>['CONTROLLED'],newId:()=>String(++n),goalScope:()=>({recurring:monthly?'MONTHLY':null}),daysLeftOf:()=>1,DAY:86400000,RUN_RATE_DAYS:30,capitalRemovedByOwner:async()=>false,workstreamEventsOfKind,recordWorkstreamEvent,effectiveDueAtOfRow,RECOMMENDATION_POLICY:{minPlanOutcomes:Number(plan.match(/minPlanOutcomes: (\d+)/)[1])},wilson};
const fresh=()=>Function(...Object.keys(deps),strip(code)+'\nreturn {acceptedSince,planReadyKey,measuredPlanChance,recordGoalOutcome,heldReading,latestReading,listReadings,lastReadings,lastInputs,readingDigest,notifyPlanReady,currentHeldReading:'+ (plan.includes('export async function currentHeldReading')?'currentHeldReading':'async id=>heldReading(id)')+',recheckMeasuredReading:'+(plan.includes('export async function recheckMeasuredReading')?'recheckMeasuredReading':'async reading=>reading')+',currentMeasuredAcceptance:'+(plan.includes('export async function currentMeasuredAcceptance')?'currentMeasuredAcceptance':'async()=>true')+'}')( ...Object.values(deps));
let api=fresh();acceptedSinceRead=(...a)=>api.acceptedSince(...a);
function reset(){db.exec('DELETE FROM goal_outcomes; DELETE FROM cash_money_entries; DELETE FROM workstream_events; DELETE FROM goal_plan_readings; DELETE FROM workstreams;');goals.clear();monthly=false;afterScan=null;ledgerPages=0;dbCalls=0;factHook=null;noticeReadHook=null;notices=0;failCohort=false;api=fresh()}
function save(g){goals.set(g.id,g);db.prepare('INSERT INTO workstreams VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET target_project_id=excluded.target_project_id,target_currency=excluded.target_currency,target_metric=excluded.target_metric,target_set_at=excluded.target_set_at,target_amount_cents=excluded.target_amount_cents,title=excluded.title,intent=excluded.intent,outcome=excluded.outcome,due_at=excluded.due_at,execution_window_days=excluded.execution_window_days,execution_started_at=excluded.execution_started_at').run(g.id,g.target.projectId,g.target.currency,g.target.metric,g.target.setAt,g.target.amountCents,g.title,g.intent,g.outcome,g.dueAt,g.executionWindowDays,g.executionStartedAt)}
function reading(g,rid=g.id+'r',day=2,verdict='RECOMMENDABLE'){db.prepare('INSERT INTO goal_plan_readings VALUES(?,?,?,?,?)').run(rid,g.id,stamp(day),verdict,'')}
function goal(id='g',options={}){const g={id,title:'Controlled ordinary cash target',intent:'Collect cash',outcome:null,dueAt:stamp(10),executionWindowDays:null,executionStartedAt:null,target:{amountCents:1000,projectId:id,currency:'USD',metric:'COLLECTED_CASH',setAt:stamp(1),capitalCeilingCents:100},...options};save(g);reading(g);return g}
const evCount=()=>db.prepare('SELECT COUNT(*) AS n FROM workstream_events').get().n;
const outcomeCount=()=>db.prepare('SELECT COUNT(*) AS n FROM goal_outcomes').get().n;
const record=(g,day)=>api.recordGoalOutcome(g.id,at(day));
const chance=async day=>{const c=await api.measuredPlanChance(at(day));return c?[c.sampleSize,c.estimate]:null};
async function early(g=goal()){money(g,'CUSTOMER_PAYMENT',1200,3);assert.equal(await record(g,4),'ACHIEVED');return g}
const cases=[];
async function test(name,fn){reset();try{await fn();cases.push({name,pass:true})}catch(e){cases.push({name,pass:false,error:e.message})}}

async function cohort(n=10){
 const gs=[];
 for(let i=0;i<n;i++){const g=await early(goal('history-'+i));await record(g,11);gs.push(g)}
 return gs;
}
function readingOf(c){return {goalId:'consumer',target:{projectId:'consumer',achieved:false},verdict:'RECOMMENDABLE',chosen:'test',strategies:[],nextTest:null,refusal:null,acceptance:{status:'ACCEPTED',required:0.5,accepted:{label:'controlled',opportunityIds:['opening']},candidate:{label:'controlled',source:'STRATEGY',opportunityIds:['opening']},shortfalls:[],sentence:'Accepted',probability:{value:c.estimate,lowerBound:c.lowerBound,basis:'MEASURED_RECORD',sample:c.sampleSize,note:c.cohort,evidenceId:c.evidenceId}},sales:[{opportunityId:'opening'}],measuredChance:c,needsMoreOpenings:false};}
async function held(){const c=await api.measuredPlanChance(at(12));assert.equal(c.sampleSize,10);assert(c.lowerBound>.5);const r=readingOf(c);api.lastReadings.set('consumer',r);api.lastInputs.set('consumer','same');db.prepare("INSERT INTO goal_plan_readings VALUES(?,?,?,?,?)").run('consumer-r','consumer',stamp(12),'RECOMMENDABLE',JSON.stringify({acceptance:r.acceptance}));return r}
const reverse=g=>money(g,'REFUND',400,9,13);
const recompose=a=>({objective:{status:a.status},planSet:{acceptance:a.status},timelines:[],continuation:{continues:true}});
await test('exact production minimum: nine closed outcomes are insufficient',async()=>{await cohort(9);assert.equal(await api.measuredPlanChance(at(12)),null)});
await test('ten trials: persistent exact cohort identity survives restart and row order',async()=>{await cohort();const a=await api.measuredPlanChance(at(12));assert.match(a.evidenceId,/^[0-9a-f]{64}$/);api=fresh();const b=await api.measuredPlanChance(at(13));assert.equal(a.evidenceId,b.evidenceId);assert.equal(a.sampleSize,10)});
await test('fresh held and persisted measured approval remains visible',async()=>{await cohort();const r=await held();assert.equal(await api.currentHeldReading('consumer',at(12)),r);assert.equal((await api.latestReading('consumer'))?.id,'consumer-r')});
await test('a different project timely refund revokes held acceptance before rescan and clears local stamp',async()=>{const gs=await cohort();await held();reverse(gs[0]);ledgerPages=0;dbCalls=0;assert.equal(await api.currentHeldReading('consumer',at(13)),null);assert.equal(api.lastReadings.has('consumer'),false);assert.equal(api.lastInputs.has('consumer'),false);assert.equal(ledgerPages,0);assert.equal(dbCalls,1)});
await test('restart and persisted lookup cannot restore stale acceptance; historical row remains',async()=>{const gs=await cohort();await held();reverse(gs[0]);api=fresh();assert.equal(await api.latestReading('consumer'),null);assert.equal((await api.listReadings('consumer')).length,1)});
await test('equal-rate replacement cohort invalidates old identity and changes stored digest',async()=>{const gs=await cohort();const old=await held();reverse(gs[0]);await record(gs[0],13);const extra=await early(goal('replacement'));await record(extra,11);const c=await api.measuredPlanChance(at(13));assert.equal(c.sampleSize,10);assert.equal(c.estimate,old.measuredChance.estimate);assert.equal(c.lowerBound,old.measuredChance.lowerBound);assert.notEqual(c.evidenceId,old.measuredChance.evidenceId);assert.notEqual(api.readingDigest(old),api.readingDigest(readingOf(c)));assert.equal(await api.currentMeasuredAcceptance(old.acceptance,at(13)),false)});
await test('legitimate post-deadline receipt reconfirms same rate under new identity, requiring fresh check',async()=>{const gs=await cohort();const old=await held();money(gs[0],'REFUND',50,12,13);assert.equal(await api.currentMeasuredAcceptance(old.acceptance,at(13)),false);await record(gs[0],13);const c=await api.measuredPlanChance(at(13));assert.equal(c.estimate,old.measuredChance.estimate);assert.notEqual(c.evidenceId,old.measuredChance.evidenceId);assert.equal(await api.currentMeasuredAcceptance(readingOf(c).acceptance,at(13)),true)});
await test('irrelevant project and currency receipt does not invalidate a valid held proof',async()=>{const gs=await cohort();const r=await held();money(gs[0],'REFUND',400,9,13,'unrelated');money(gs[0],'REFUND',400,9,13,gs[0].target.projectId,'EUR');assert.equal(await api.currentHeldReading('consumer',at(13)),r)});
await test('legacy measured approval with no identity is held even with the same live rate',async()=>{await cohort();const r=await held();delete r.acceptance.probability.evidenceId;assert.equal(await api.currentMeasuredAcceptance(r.acceptance,at(12)),false);assert.equal(await api.currentHeldReading('consumer',at(12)),null)});
await test('cohort query failure holds acceptance without a new market failure or evidence',async()=>{await cohort();const r=await held();failCohort=true;assert.equal(await api.currentMeasuredAcceptance(r.acceptance,at(12)),false);assert.equal(await api.currentHeldReading('consumer',at(12)),null)});
await test('nonmeasured evidence and candidate use no extra cohort query',async()=>{await cohort();const r=await held();r.acceptance.probability.basis='EVIDENCED_PORTFOLIO';dbCalls=0;assert.equal(await api.currentHeldReading('consumer',at(12)),r);assert.equal(dbCalls,0);r.acceptance.status='CANDIDATE_ONLY';assert.equal(await api.currentMeasuredAcceptance(r.acceptance,at(12)),true);assert.equal(dbCalls,0)});
await test('direct synchronous held view cannot claim a measured approval without I/O',async()=>{await cohort();await held();assert.equal(api.heldReading('consumer'),null)});
await test('late receipt during plan calculation recomposes candidate and strips sale/accepted recommendation',async()=>{const gs=await cohort();const r=await held();reverse(gs[0]);const out=await api.recheckMeasuredReading(r,recompose,at(13));assert.equal(out.acceptance.status,'CANDIDATE_ONLY');assert.equal(out.acceptance.probability,null);assert.equal(out.acceptance.accepted,null);assert.equal(out.objective.status,'CANDIDATE_ONLY');assert.equal(out.verdict,'NEEDS_EVIDENCE');assert.equal(out.sales.length,0);assert.equal(out.measuredChance,null);assert.equal(out.needsMoreOpenings,true)});
await test('same-rate proof with a tampered probability or lower bound is not interchangeable',async()=>{await cohort();const r=await held();r.acceptance.probability.lowerBound+=.01;assert.equal(await api.currentMeasuredAcceptance(r.acceptance,at(12)),false)});
await test('old generic readiness is blocked on stale supplied acceptance, zero notification writes',async()=>{const gs=await cohort();const r=await held();reverse(gs[0]);assert.equal((await api.notifyPlanReady('consumer',r)).status,'NOT_READY');assert.equal(notices,0)});
await test('receipt arrives during asynchronous readiness facts, second boundary refuses notice',async()=>{const gs=await cohort();const r=await held();factHook=()=>reverse(gs[0]);assert.equal((await api.notifyPlanReady('consumer',r)).status,'NOT_READY');assert.equal(notices,0)});
await test('fresh measured reading passes this freshness gate without suppressing other conditions',async()=>{await cohort();const r=await held();assert.equal((await api.notifyPlanReady('consumer',r)).status,'RECORDED');assert.equal(notices,1)});
await test('same opening set with changed cohort cannot borrow old acceptedSince or notice identity',async()=>{const gs=await cohort();const old=await held();money(gs[0],'REFUND',50,12,13);await record(gs[0],13);const fresh=readingOf(await api.measuredPlanChance(at(13)));assert.equal(await api.acceptedSince('consumer',['opening'],fresh.acceptance.probability.evidenceId),null);assert.notEqual(api.planReadyKey('consumer',['opening'],old.acceptance.probability.evidenceId),api.planReadyKey('consumer',['opening'],fresh.acceptance.probability.evidenceId));assert.equal((await api.notifyPlanReady('consumer',fresh)).status,'NOT_READY');assert.equal(notices,0)});
await test('concurrent replacement held reading is not deleted by a stale I/O result',async()=>{const gs=await cohort();await held();reverse(gs[0]);const checking=api.currentHeldReading('consumer',at(13));const newer={target:{projectId:'consumer'},acceptance:{status:'CANDIDATE_ONLY'}};api.lastReadings.set('consumer',newer);assert.equal(await checking,null);assert.equal(api.lastReadings.get('consumer'),newer)});
await test('receipt arrives during old notice lookup, existing readiness is not presented as current',async()=>{const gs=await cohort();const r=await held();noticeReadHook=()=>{reverse(gs[0]);return {readyAt:stamp(12),deliveredAt:null}};assert.equal((await api.notifyPlanReady('consumer',r)).status,'NOT_READY');assert.equal(notices,0)});
const receipt={mode,plan:hash(plan),ready:hash(ready),target:hash(target),cash:hash(cash),passed:cases.filter(x=>x.pass).length,total:cases.length,cases};
console.log(JSON.stringify(receipt,null,2));if(mode==='green')assert(cases.every(x=>x.pass));else assert(cases.some(x=>!x.pass));
