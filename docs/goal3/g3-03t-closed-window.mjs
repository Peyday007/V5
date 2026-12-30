/** Exact-source controlled SQLite replay. No market data or live effects. */
import {stripTypeScriptTypes} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=process.argv[2]||'.',mode=process.argv[3]||'green';
const source=name=>readFileSync(resolve(root,name),'utf8');
const plan=source('server/services/goals/plan.ts'),target=source('server/services/goals/target.ts'),cash=source('server/repos/cashLedger.ts');
const hash=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
const strip=s=>stripTypeScriptTypes(s,{mode:'transform'});
for(const s of [plan,target,cash])strip(s);
const slice=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i+1);if(i<0||j<0)throw Error(a);return s.slice(i,j)};
const code=[
 slice(cash,'export function canonicalMoneyOccurrence','/**\n * Write one money'),
 slice(cash,'export async function totalsByKind','/** Material goal money'),
 slice(target,'export const GOAL_METRIC_LABEL','export interface TargetReading'),
 slice(target,'export const METRIC_RULES','/**\n * Whether the owner removed'),
 slice(target,'export async function readTarget','export type SetTargetResult'),
 slice(plan,'export async function measuredPlanChance',"/**\n * The owner's acceptance rule"),
 slice(plan,'export async function recordGoalOutcome',"/** The tick's pass:"),
].join('\n').replace(/^export /gm,'');
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE cash_money_entries(id TEXT PRIMARY KEY,project_id TEXT,currency TEXT,kind TEXT,amount_cents INTEGER,occurred_at TEXT,created_at TEXT);
CREATE TABLE goal_plan_readings(id TEXT PRIMARY KEY,workstream_id TEXT,created_at TEXT,verdict TEXT,forecast TEXT);
CREATE TABLE goal_outcomes(id TEXT PRIMARY KEY,workstream_id TEXT,reading_id TEXT,kind TEXT,achieved_cents INTEGER,target_cents INTEGER,detail TEXT,observed_at TEXT,UNIQUE(reading_id,kind));
CREATE TABLE workstreams(id TEXT PRIMARY KEY,target_project_id TEXT,target_currency TEXT,target_metric TEXT,target_set_at TEXT,target_amount_cents INTEGER,title TEXT,intent TEXT,outcome TEXT,due_at TEXT,execution_window_days INTEGER,execution_started_at TEXT);
CREATE TABLE workstream_events(id TEXT PRIMARY KEY,workstream_id TEXT,kind TEXT,summary TEXT,detail TEXT,actor_ref TEXT,created_at TEXT);`);
const at=(day,h=0)=>new Date(Date.UTC(2026,11,day,h)), stamp=d=>at(d).toISOString();
let n=0,ledgerPages=0,dbCalls=0,afterScan=null,monthly=false,goals=new Map();
const getDb=()=>({
 all:(q,p)=>{dbCalls++;if(q.includes('SELECT id, kind, amount_cents, occurred_at, created_at'))ledgerPages++;return db.prepare(q).all(...p)},
 get:(q,p)=>{dbCalls++;return db.prepare(q).get(...p)},
 run:(q,p)=>{dbCalls++;if(q.startsWith('INSERT INTO goal_outcomes')&&afterScan){const cb=afterScan;afterScan=null;cb()}return db.prepare(q).run(...p)},
});
const money=(g,kind,amount,happened,known=happened,project=g.target.projectId,currency=g.target.currency)=>db.prepare('INSERT INTO cash_money_entries VALUES(?,?,?,?,?,?,?)').run('m'+ ++n,project,currency,kind,amount,stamp(happened),stamp(known));
const getWorkstream=async id=>goals.get(id)??null;
const recordWorkstreamEvent=async input=>db.prepare('INSERT INTO workstream_events VALUES(?,?,?,?,?,?,?)').run('ev'+ ++n,input.workstreamId,input.kind,input.summary,JSON.stringify(input.detail),input.actorRef,input.at);
const workstreamEventsOfKind=async(id,kind,since,limit)=>db.prepare('SELECT * FROM workstream_events WHERE workstream_id=? AND kind=? AND created_at>=? ORDER BY created_at DESC,id DESC LIMIT ?').all(id,kind,since,limit).map(r=>({actorRef:r.actor_ref,detail:JSON.parse(r.detail)}));
const effectiveDueAtOfRow=(row,now)=>row.execution_window_days>0?(row.execution_started_at?new Date(Date.parse(row.execution_started_at)+Number(row.execution_window_days)*86400000).toISOString():new Date(now.getTime()+Number(row.execution_window_days)*86400000).toISOString()):row.due_at;
const deps={sha256:s=>createHash("sha256").update(s).digest("hex"),canonicalJson:JSON.stringify,getDb,getWorkstream,newId:()=>String(++n),goalScope:()=>({recurring:monthly?'MONTHLY':null}),daysLeftOf:()=>1,DAY:86400000,RUN_RATE_DAYS:30,capitalRemovedByOwner:async()=>false,workstreamEventsOfKind,recordWorkstreamEvent,effectiveDueAtOfRow,RECOMMENDATION_POLICY:{minPlanOutcomes:1},wilson:(s,n)=>({low:s/n,high:s/n})};
const fresh=()=>Function(...Object.keys(deps),strip(code)+'\nreturn {measuredPlanChance,recordGoalOutcome}')( ...Object.values(deps));
let api=fresh();
function reset(){db.exec('DELETE FROM goal_outcomes; DELETE FROM cash_money_entries; DELETE FROM workstream_events; DELETE FROM goal_plan_readings; DELETE FROM workstreams;');goals.clear();monthly=false;afterScan=null;ledgerPages=0;dbCalls=0;api=fresh()}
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
await test('early achievement remains visible but is not learned',async()=>{await early();assert.equal(outcomeCount(),1);assert.equal(await chance(4),null);assert.equal(evCount(),0)});
await test('closed same-kind on existing reading confirms durable success despite duplicate outcome',async()=>{const g=await early();assert.equal(await record(g,11),null);assert.equal(outcomeCount(),1);assert.equal(evCount(),1);assert.deepEqual(await chance(11),[1,1]);api=fresh();assert.deepEqual(await chance(12),[1,1])});
await test('close retry retains one event and one outcome',async()=>{const g=await early();await record(g,11);await record(g,12);assert.equal(evCount(),1);assert.equal(outcomeCount(),1)});
await test('known timely refund invalidates immediately before outcome reconciliation, no ledger-page read',async()=>{const g=await early();await record(g,11);assert.deepEqual(await chance(11),[1,1]);money(g,'REFUND',400,9,12);ledgerPages=0;assert.equal(await chance(12),null);assert.equal(ledgerPages,0);assert.equal(await record(g,12),'MISSED');assert.equal(outcomeCount(),2);assert.equal(await chance(12),null)});
await test('post-deadline refund holds stale snapshot then reconfirms genuinely timely success',async()=>{const g=await early();await record(g,11);money(g,'REFUND',400,12);assert.equal(await chance(12),null);assert.equal(await record(g,13),null);assert.equal(outcomeCount(),1);assert.deepEqual(await chance(13),[1,1]);assert.equal(evCount(),2)});
await test('future-known row already in scope cannot create reusable closed proof',async()=>{const g=await early();money(g,'REFUND',400,9,13);await record(g,11);assert.equal(evCount(),0);assert.equal(await chance(11),null);await record(g,13);assert.equal(await chance(13),null)});
await test('future-known harmless row becomes admissible only after knowledge boundary and reconciliation',async()=>{const g=await early();money(g,'REFUND',50,12,13);await record(g,11);assert.equal(await chance(13),null);await record(g,13);assert.deepEqual(await chance(13),[1,1])});
await test('new receipt between scan and event write holds stale count',async()=>{const g=await early();afterScan=()=>money(g,'REFUND',400,9,11);await record(g,11);assert.equal(await chance(11),null);await record(g,12);assert.equal(await chance(12),null)});
await test('unrelated project and currency arrivals retain completed cohort',async()=>{const g=await early();await record(g,11);money(g,'REFUND',1200,9,12,'other','USD');money(g,'REFUND',1200,9,12,g.target.projectId,'EUR');assert.deepEqual(await chance(12),[1,1])});
await test('decision before closing event cannot consume future proof',async()=>{const g=await early();await record(g,11);assert.equal(await chance(10),null);assert.deepEqual(await chance(11),[1,1])});
await test('genuine missed objective retains denominator alongside confirmed success',async()=>{const g=await early();await record(g,11);const h=goal('h');money(h,'CUSTOMER_PAYMENT',800,3);assert.equal(await record(h,11),'MISSED');assert.deepEqual(await chance(11),[2,.5]);});
await test('same workstream repeated adopted readings remain one outcome',async()=>{const g=await early();reading(g,'second',6);await record(g,11);assert.equal(outcomeCount(),2);assert.deepEqual(await chance(11),[1,1])});
await test('unadopted reading cannot manufacture trial',async()=>{const g=await early();db.prepare("UPDATE goal_plan_readings SET verdict='CANDIDATE_ONLY'").run();await record(g,11);assert.equal(await chance(11),null)});
await test('changed amount or target origin/location cannot borrow historic closure',async()=>{const g=await early();await record(g,11);g.target.setAt=stamp(3);save(g);assert.equal(await chance(11),null);g.target.setAt=stamp(1);g.target.amountCents=1100;save(g);assert.equal(await chance(11),null);g.target.amountCents=1000;g.target.projectId='another';save(g);assert.equal(await chance(11),null)});
await test('changed deadline and intent invalidate matching count',async()=>{const g=await early();await record(g,11);g.dueAt=stamp(9);save(g);assert.equal(await chance(11),null);g.dueAt=stamp(10);g.intent='Monthly recurring run-rate';save(g);assert.equal(await chance(11),null)});
await test('unknown malformed/latest event not replaced by older proof',async()=>{const g=await early();await record(g,11);db.prepare('INSERT INTO workstream_events VALUES (?,?,?,?,?,?,?)').run('tampered',g.id,'GOAL_OUTCOME_WINDOW_RECONCILED','unknown','not-json','BRAIN',stamp(12));assert.equal(await chance(12),null)});
await test('non-Brain event cannot certify a cohort',async()=>{const g=await early();await record(g,11);db.prepare("UPDATE workstream_events SET actor_ref='PERSON'").run();assert.equal(await chance(11),null)});
await test('exact deadline is not matured',async()=>{const g=await early();await record(g,10);assert.equal(await chance(10),null);assert.equal(evCount(),0)});
await test('no fixed end or unstarted commercial window not a closed trial',async()=>{const g=await early();g.dueAt=null;save(g);await record(g,11);assert.equal(await chance(11),null);g.dueAt=stamp(10);g.executionWindowDays=30;g.executionStartedAt=null;save(g);await record(g,11);assert.equal(await chance(11),null)});
await test('unresolved recurring receipt cannot certify ordinary prior achievement',async()=>{const g=await early();monthly=true;await record(g,11);assert.equal(await chance(11),null);assert.equal(evCount(),0)});
await test('inconsistent observed amount cannot certify success-shaped event',async()=>{const g=await early();await record(g,11);const e=db.prepare('SELECT detail FROM workstream_events').get();const bad=JSON.parse(e.detail);bad.achievedCents=800;db.prepare('UPDATE workstream_events SET detail=?').run(JSON.stringify(bad));assert.equal(await chance(11),null)});
await test('bad anchored deadline is not a reusable trial',async()=>{const g=await early();await record(g,11);g.executionWindowDays=30;g.executionStartedAt='corrupt';save(g);assert.equal(await chance(11),null)});
await test('projection freshness admission performs one SQL read and zero historical ledger pages',async()=>{const g=await early();await record(g,11);ledgerPages=0;dbCalls=0;assert.deepEqual(await chance(12),[1,1]);assert.equal(ledgerPages,0);assert.equal(dbCalls,1)});
const receipt={mode,plan:hash(plan),target:hash(target),cash:hash(cash),passed:cases.filter(x=>x.pass).length,total:cases.length,cases};
console.log(JSON.stringify(receipt,null,2));if(mode==='green')assert(cases.every(x=>x.pass));else assert(cases.some(x=>!x.pass));
