/** Node 24, no network. Run against G3 before and after the isolated patch. */
import {stripTypeScriptTypes} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
const source=(name)=>readFileSync(resolve(process.argv[2]||'.',name),'utf8');
const plan=process.argv[3]?readFileSync(process.argv[3],'utf8'):source('server/services/goals/plan.ts');
const target=source('server/services/goals/target.ts');
const cash=source('server/repos/cashLedger.ts');
const hash=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
if(hash(target)!=='8fefa158de746161e4a429151fa6d2e3043a8595'||hash(cash)!=='fc943773a6731532c28bfb53f453b2b5bd81b7f7')throw Error('Dependency drift');
const strip=s=>stripTypeScriptTypes(s,{mode:'transform'});
strip(plan);
const slice=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i+1);if(i<0||j<0)throw Error(a);return s.slice(i,j)};
const code = [
 slice(cash,'export function canonicalMoneyOccurrence','/**\n * Write one money'),
 slice(cash,'export async function totalsByKind','/** Material goal money'),
 slice(target,'export const GOAL_METRIC_LABEL','export interface TargetReading'),
 slice(target,'export const METRIC_RULES','/**\n * Whether the owner removed'),
 slice(target,'export async function readTarget','export type SetTargetResult'),
 slice(plan,'export async function recordGoalOutcome',"/** The tick's pass:"),
 slice(plan,'const lastReadings =','const lastTopUp ='),
 slice(plan,'export function planDue(','/**\n * Goals a repair'),
 'const lastInputs=new Map(),PLAN_EVIDENCE_FLOOR_MS=120000,PLAN_REFRESH_MS=1800000;',
 'async function check(id,now){let outcomes=0;'+slice(plan,'if (await recordGoalOutcome(id, now','// A paused goal keeps')+'return outcomes;}'
].join('\n').replace(/^export /gm,'');
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE cash_money_entries(id TEXT PRIMARY KEY,project_id TEXT,currency TEXT,kind TEXT,amount_cents INTEGER,occurred_at TEXT,created_at TEXT);
CREATE TABLE goal_plan_readings(id TEXT PRIMARY KEY,workstream_id TEXT,created_at TEXT,verdict TEXT);
CREATE TABLE goal_outcomes(id TEXT PRIMARY KEY,workstream_id TEXT,reading_id TEXT,kind TEXT,achieved_cents INTEGER,target_cents INTEGER,detail TEXT,observed_at TEXT,UNIQUE(reading_id,kind));`);
const at=(day,h=0)=>new Date(Date.UTC(2026,11,day,h)), stamp=d=>at(d).toISOString();
const goal={id:'g',dueAt:stamp(10),target:{amountCents:1000,projectId:'p',metric:'COLLECTED_CASH',currency:'USD',setAt:stamp(1),capitalCeilingCents:100}};
let n=0,reads=0,goalReads=0;
const money=(kind,amount,happened,known=happened,project='p',currency='USD')=>db.prepare('INSERT INTO cash_money_entries VALUES(?,?,?,?,?,?,?)').run('m'+ ++n,project,currency,kind,amount,stamp(happened),stamp(known));
const getDb=()=>({
 all:(q,p)=>{reads++;return db.prepare(q).all(...p)},
 get:(q,p)=>db.prepare(q).get(...p),
 run:(q,p)=>db.prepare(q).run(...p),
});
let recurring=false;
const deps={getDb,workstreamEventsOfKind:async()=>[],recordWorkstreamEvent:async()=>{},newId:()=>String(++n),getWorkstream:async id=>{goalReads++;return id==='g'?goal:null},goalScope:()=>({recurring:recurring?'MONTHLY':null}),daysLeftOf:()=>1,DAY:86400000,RUN_RATE_DAYS:30};
const {lastReadings,lastInputs,check,readTarget,planDue}=Function(...Object.keys(deps),strip(code)+'\nreturn {lastReadings,lastInputs,check,readTarget,planDue}')( ...Object.values(deps));
const failures=[];let tests=0;
const test=(yes,name)=>{tests++;if(!yes)failures.push(name)};
const history=()=>db.prepare('SELECT kind,achieved_cents FROM goal_outcomes ORDER BY observed_at').all().map(x=>x.kind+'/'+x.achieved_cents).join(',');
const hold=async d=>{lastReadings.set('g',{target:await readTarget(goal,at(d)),acceptance:{status:'ACCEPTED'}});lastInputs.set('g','same')};
db.prepare("INSERT INTO goal_plan_readings VALUES('adopted','g',?,'RECOMMENDABLE')").run(stamp(1));
money('CUSTOMER_PAYMENT',1200,2);
test(await check('g',at(3))===1,'initial achievement');
await hold(3);
const other={target:{achieved:true}};lastReadings.set('other',other);
money('REFUND',400,4,6);
money('REFUND',1100,4,4,'other');
money('REFUND',1300,4,4,'p','EUR');
test(await check('g',at(5))===0,'no duplicate');
test(lastReadings.get('g')?.target.achieved===true,'unknown refund and unrelated scope leave cache');
reads=0;goalReads=0;
test(await check('g',at(6))===0,'open reversal emits no outcome');
test(reads===1&&goalReads===1,'one target and one ledger page, no extra read');
test(!lastReadings.has('g'),'evict formerly achieved reading');
test(!lastInputs.has('g'),'invalidate evidence stamp');
test(lastReadings.get('other')===other,'other scope unchanged');
test(history()==='ACHIEVED/1200','history retained');
test((await readTarget(goal,at(6))).remainingCents===200,'remaining 200');
const due=age=>planDue({since:1000,now:1000+age,inputs:'same',lastInputs:lastInputs.get('g')});
test(due(119999)===null,'preserve floor');
test(due(120000)==='EVIDENCE','refresh on first eligible tick even with same row count');
await hold(6);
test(await check('g',at(10))===0,'no premature deadline miss');
test(lastReadings.has('g'),'unchanged target held');
test(await check('g',at(11))===1,'deadline miss recorded');
test(history()==='ACHIEVED/1200,MISSED/800','append-only contradiction');
test(await check('g',at(11))===0,'retry deduped');
db.exec("DELETE FROM goal_outcomes; DELETE FROM cash_money_entries;");
goal.target.metric='SETTLED_CASH';
money('CUSTOMER_PAYMENT',2000,2);
money('SETTLEMENT',600,3,5);
await hold(4);
test(lastReadings.get('g')?.target.achievedCents===0,'payment does not equal settlement');
test(await check('g',at(5))===0,'partial late settlement no award');
test(!lastReadings.has('g'),'partial settlement invalidates previously adopted read');
await hold(5);
money('SETTLEMENT',500,11,11);
test(await check('g',at(12))===1&&history()==='MISSED/600','after-deadline settlement excluded');
money('SETTLEMENT',500,10,13);
test(await check('g',at(13))===1&&history()==='MISSED/600,ACHIEVED/1100','on-time settlement learned late amends history');
await hold(6);money('REFUND',-1,6);
let refused=false;try{await check('g',at(7))}catch{refused=true}
test(refused,'invalid ledger propagates');
test(!lastReadings.has('g'),'unreadable target evicts stale reading');

// Additional independent challenge of 03r: actual ledger basis may change
// without either progress or the attribution status changing.
db.exec("DELETE FROM goal_outcomes; DELETE FROM cash_money_entries;");
goal.dueAt=stamp(50);goal.target.metric='COLLECTED_CASH';recurring=true;
money('CUSTOMER_PAYMENT',1200,2);
money('SETTLEMENT',1200,2);
await hold(30);
await check('g',at(31));
test(lastReadings.has('g')&&lastInputs.has('g'),'recurring clock alone with no attribution change retains cache and stamp');
await hold(31);
const heldRecurring=lastReadings.get('g').target;
const expired=await readTarget(goal,at(33));
test(heldRecurring.recurringAttribution.unclassifiedCustomerPaymentCents===1200&&expired.recurringAttribution.unclassifiedCustomerPaymentCents===0,'actual rolling payment scope aged out');
test(heldRecurring.achievedCents===expired.achievedCents&&heldRecurring.recurringAttribution.status===expired.recurringAttribution.status,'same progress/status despite changed attribution');
await check('g',at(33));
test(!lastReadings.has('g')&&!lastInputs.has('g'),'rolling attribution change must evict held plan and stamp');
await hold(33);
money('CUSTOMER_PAYMENT',400,33);
await check('g',at(34));
test(!lastReadings.has('g')&&!lastInputs.has('g'),'new unclassified payment must evict even with stable conservative zero');
await hold(35);
const preSettlement=lastReadings.get('g').target;
money('SETTLEMENT',400,35);
const postSettlement=await readTarget(goal,at(35));
test(preSettlement.achievedCents===postSettlement.achievedCents&&preSettlement.recurringAttribution.unclassifiedCustomerPaymentCents===400&&postSettlement.recurringAttribution.unclassifiedCustomerPaymentCents===400,'settlement-only same clock and credited progress');
test(preSettlement.recurringAttribution.unclassifiedSettlementCents===0&&postSettlement.recurringAttribution.unclassifiedSettlementCents===400,'settlement-only attribution independently changes');
await check('g',at(35));
test(!lastReadings.has('g')&&!lastInputs.has('g'),'settlement-only change evicts held plan and stamp');
db.exec("DELETE FROM goal_outcomes; DELETE FROM cash_money_entries;");
recurring=false;goal.target.setAt=stamp(1);await hold(7);
goal.target.setAt=stamp(4);await check('g',at(7));
test(!lastReadings.has('g')&&!lastInputs.has('g'),'same numeric progress and target amount with revised target origin must evict');

db.close();
console.log(JSON.stringify({plan:hash(plan),passed:tests-failures.length,tests,failures}));
if(failures.length)process.exitCode=1;
