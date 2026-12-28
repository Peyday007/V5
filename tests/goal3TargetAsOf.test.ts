/** Actual readTarget and totalsByKind functions transpiled verbatim;
 * controlled timeline / mocked IO. No actual market receipt or database. */
import { expect,it,describe } from 'vitest';
import fs from 'node:fs';
import ts from 'typescript';
const source=fs.readFileSync('server/services/goals/target.ts','utf8');
const cash=fs.readFileSync('server/repos/cashLedger.ts','utf8');
function compile(s:string,params:string[],args:unknown[],exports:string) {
  const js=ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  return new Function(...params,'exports',js+'\nreturn '+exports)(...args,{});
}
const targetSource=source.slice(source.indexOf('export interface MetricTerm'),source.indexOf('export type SetTargetResult'));
const normalizerSource=cash.slice(cash.indexOf('export function canonicalMoneyOccurrence'),cash.indexOf('export async function recordMoney'));
const cashSource=normalizerSource+cash.slice(cash.indexOf('export async function totalsByKind'),cash.indexOf('/** Material goal money'));
const row=(id:string,kind:string,amount:number,occurred_at:string,created_at=occurred_at,project_id='p',currency='USD')=>
 ({id,kind,amount_cents:amount,occurred_at,created_at,project_id,currency});
const readings=[
 row('early','CUSTOMER_PAYMENT',100,'2026-12-20T00:00:00.000Z'),
 row('known','CUSTOMER_PAYMENT',500,'2026-12-23T00:00:00.000Z'),
 row('delayed','CUSTOMER_PAYMENT',400,'2026-12-23T00:00:00.000Z','2026-12-25T12:00:00.000Z'),
 row('future','CUSTOMER_PAYMENT',1000,'2026-12-26T00:00:00.000Z','2026-12-23T12:00:00.000Z'),
 row('refund','REFUND',200,'2026-12-24T12:00:00.000Z'),
 row('other','CUSTOMER_PAYMENT',2000,'2026-12-24T00:00:00.000Z',undefined,'other'),
 row('cad','CUSTOMER_PAYMENT',9000,'2026-12-24T00:00:00.000Z',undefined,'p','CAD')];
function harness(rows=readings,monthly=false) {
 let lastSQL='';
 const db={all:async(sql:string,parameters:string[])=>{
  lastSQL=sql;const result:Record<string,number>={};
  if(sql.includes('SELECT id, kind, amount_cents, occurred_at, created_at')){
   return rows.filter(r=>r.project_id===parameters[0]&&(!sql.includes('currency = ?')||r.currency===parameters[1])
    &&(!sql.includes('id > ?')||r.id>parameters[parameters.length-1]))
    .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0).slice(0,500);
  }
  const clauses=sql.slice(sql.indexOf('WHERE'),sql.indexOf('GROUP BY')).match(/(project_id|currency|occurred_at|created_at)\s*(>=|<=|=)\s*\?/g)??[];
  for(const r of rows){
   if(!clauses.every((c,i)=>{const [key,op]=c.split(/\s+/);const v=r[key as keyof typeof r];const p=parameters[i];return op==='='?v===p:op==='>='?v>=p:v<=p;}))continue;
   result[r.kind]=(result[r.kind]??0)+r.amount_cents;
  }
  return Object.entries(result).map(([kind,total])=>({kind,total}));
 }};
 const totalsByKind=compile(cashSource,['getDb'],[()=>db],'{totalsByKind}').totalsByKind;
 const readTarget=compile(targetSource,['totalsByKind','goalScope','daysLeftOf','workstreamEventsOfKind','RUN_RATE_DAYS','DAY','GOAL_METRIC_LABEL'],
  [totalsByKind,()=>({recurring:monthly?'MONTHLY':null}),()=>5,async()=>[],30,86400000,{COLLECTED_CASH:'payments'}],'{readTarget}').readTarget;
 const goal={id:'g',target:{setAt:'2026-12-21T00:00:00.000Z',projectId:'p',currency:'USD',amountCents:1000,metric:'COLLECTED_CASH',capitalCeilingCents:100}};
 return {readTarget,totalsByKind,goal,sql:()=>lastSQL};
}
it('reconstructs only money both occurred and known as of the decision',async()=>{
 const h=harness(),a=await h.readTarget(h.goal,new Date('2026-12-24T23:00:00.000Z'));
 expect(a.achievedCents).toBe(300);expect(a.remainingCents).toBe(700);expect(a.achieved).toBe(false);
 expect(h.sql()).toMatch(/SELECT id, kind, amount_cents, occurred_at, created_at/);expect(h.sql()).toMatch(/ORDER BY id ASC LIMIT 500/);
 expect(h.sql()).not.toMatch(/occurred_at <=|created_at <=/);
 const b=await h.readTarget(h.goal,new Date('2026-12-25T23:00:00.000Z'));
 expect(b.achievedCents).toBe(700);expect(b.remainingCents).toBe(300);expect(b.achieved).toBe(false);
 const c=await h.readTarget(h.goal,new Date('2026-12-26T00:00:00.000Z'));
 expect(c.achievedCents).toBe(1700);expect(c.achieved).toBe(true);
});
it('a future settlement cannot activate proof or meet the target early',async()=>{
 const h=harness([row('future','CUSTOMER_PAYMENT',1000,'2026-12-26T00:00:00.000Z','2026-12-23T00:00:00.000Z')]);
 const r=await h.readTarget(h.goal,new Date('2026-12-25T00:00:00.000Z'));
 expect(r.achievedCents).toBe(0);expect(r.proven).toBe(false);expect(r.achieved).toBe(false);
});
it('other current ledger totals retain existing optional unbounded semantics',async()=>{
 const h=harness();const r=await h.totalsByKind({projectId:'p',currency:'USD',since:'2026-12-21T00:00:00.000Z'});
 expect(r.CUSTOMER_PAYMENT).toBe(1900);expect(h.sql()).not.toMatch(/created_at <=/);
});

it('legacy offset refund cannot disappear at the decision boundary',async()=>{
 const h=harness([row('paid','CUSTOMER_PAYMENT',1000,'2026-12-24T00:00:00.000Z'),
  row('refund','REFUND',250,'2026-12-25T05:00:00+08:00','2026-12-24T22:00:00+00:00')]);
 const r=await h.readTarget(h.goal,new Date('2026-12-24T23:00:00Z'));
 expect(r.achievedCents).toBe(750);expect(r.achieved).toBe(false);
});
it('invalid legacy occurrence or recording date refuses the snapshot rather than dropping a liability',async()=>{
 for(const [occurred,recorded] of [['2026-02-30T10:00:00Z','2026-12-24T21:00:00Z'],
  ['unknown','2026-12-24T21:00:00Z'],['2026-12-24T21:00:00Z','not-known']]){
  const h=harness([row('paid','CUSTOMER_PAYMENT',1000,'2026-12-24T00:00:00.000Z'),row('refund','REFUND',250,occurred,recorded)]);
  await expect(h.readTarget(h.goal,new Date('2026-12-24T23:00:00Z'))).rejects.toThrow(/timestamp|occurrence/i);
 }
});

it('exact scoped pagination preserves a legacy adverse row beyond first 500, and delayed unknown occurrence stays unknown until receipt',async()=>{
 const many=Array.from({length:501},(_,i)=>row('p'+String(i).padStart(4,'0'),'CUSTOMER_PAYMENT',1,'2026-12-24T08:00:00Z'));
 const h=harness([...many,row('z-refund','REFUND',100,'2026-12-25T00:30:00+03:00','2026-12-24T22:00:00Z'),
  row('zz-late','REFUND',900,'unknown','2026-12-25T12:00:00Z')]);
 const r=await h.readTarget(h.goal,new Date('2026-12-24T23:00:00Z'));
 expect(r.achievedCents).toBe(401);expect(h.sql()).toMatch(/id > \?/);
 await expect(h.readTarget(h.goal,new Date('2026-12-25T13:00:00Z'))).rejects.toThrow(/occurrence timestamp/);
});

it('known corrupt or overflowing amount must not become a zero refund or imprecise cash',async()=>{
 for(const amount of [null,-1,1.25,Number.MAX_SAFE_INTEGER+1]){
  const h=harness([row('paid','CUSTOMER_PAYMENT',1000,'2026-12-24T00:00:00Z'),row('bad','REFUND',amount as any,'2026-12-24T12:00:00Z')]);
  await expect(h.readTarget(h.goal,new Date('2026-12-24T23:00:00Z'))).rejects.toThrow(/amount|safe integer/);
 }
 const h=harness([row('a','CUSTOMER_PAYMENT',Number.MAX_SAFE_INTEGER,'2026-12-24T12:00:00Z'),
  row('b','CUSTOMER_PAYMENT',1,'2026-12-24T13:00:00Z')]);
 await expect(h.readTarget(h.goal,new Date('2026-12-24T23:00:00Z'))).rejects.toThrow(/safe integer/);
});

it('monthly run-rate cannot award unclassified one-off collections or settlements as contracted recurring cash',async()=>{
 const rows=[row('paid','CUSTOMER_PAYMENT',1500,'2026-12-24T00:00:00Z'),
  row('settled','SETTLEMENT',1500,'2026-12-24T01:00:00Z')];
 for(const metric of ['COLLECTED_CASH','SETTLED_CASH','CONTRIBUTION']){
  const h=harness(rows,true);h.goal.target.metric=metric;
  const r=await h.readTarget(h.goal,new Date('2026-12-24T23:00:00Z'));
  expect(r.achievedCents).toBe(0);expect(r.remainingCents).toBe(1000);
  expect(r.achieved).toBe(false);expect(r.proven).toBe(false);
  expect(r.recurringAttribution).toMatchObject({status:'UNRESOLVED',unclassifiedCustomerPaymentCents:1500,unclassifiedSettlementCents:1500});
  expect(r.counted).not.toContain('CUSTOMER_PAYMENT');expect(r.counted).not.toContain('SETTLEMENT');
  expect(r.notCounted.some((n:any)=>n.cents===1500&&/recurring attribution/i.test(n.label))).toBe(true);
 }
});
it('monthly hold retains conservative negative exposure and never implies actual recurring revenue',async()=>{
 const rows=[row('paid','CUSTOMER_PAYMENT',1500,'2026-12-24T00:00:00Z'),
  row('settled','SETTLEMENT',1200,'2026-12-24T00:00:00Z'),
  row('refund','REFUND',100,'2026-12-24T00:00:00Z'),
  row('cost','COST',50,'2026-12-24T00:00:00Z'),
  row('open','UNPAID_COMMITMENT',80,'2026-12-24T00:00:00Z'),
  row('closed','COMMITMENT_RELEASED',30,'2026-12-24T00:00:00Z')];
 const expected:Record<string,number>={COLLECTED_CASH:-100,SETTLED_CASH:-100,CONTRIBUTION:-200};
 for(const metric of Object.keys(expected)){
  const h=harness(rows,true);h.goal.target.metric=metric;
  const r=await h.readTarget(h.goal,new Date('2026-12-24T23:00:00Z'));
  expect(r.achievedCents).toBe(expected[metric]);expect(r.remainingCents).toBe(1000-expected[metric]);
  expect(r.recurringAttribution.status).toBe('UNRESOLVED');expect(r.metricLabel).toMatch(/conservative/i);
 }
 const ordinary=harness(rows);ordinary.goal.target.metric='CONTRIBUTION';
 const r=await ordinary.readTarget(ordinary.goal,new Date('2026-12-24T23:00:00Z'));
 expect(r.achievedCents).toBe(1300);expect(r.proven).toBe(true);expect(r.achieved).toBe(true);
 expect(r.recurringAttribution).toBeUndefined();
});
it('monthly credit is held before and after delayed receipt without widening scope or altering actual cash totals',async()=>{
 const h=harness(readings,true);
 const a=await h.readTarget(h.goal,new Date('2026-12-24T23:00:00Z'));
 const b=await h.readTarget(h.goal,new Date('2026-12-25T23:00:00Z'));
 expect(a.recurringAttribution.unclassifiedCustomerPaymentCents).toBe(500);
 expect(b.recurringAttribution.unclassifiedCustomerPaymentCents).toBe(900);
 expect(a.achievedCents).toBe(-200);expect(b.achievedCents).toBe(-200);
 expect(a.proven).toBe(false);expect(b.proven).toBe(false);
 const ledger=await h.totalsByKind({projectId:'p',currency:'USD',since:'2026-12-21T00:00:00.000Z',asOf:'2026-12-25T23:00:00.000Z'});
 expect(ledger.CUSTOMER_PAYMENT).toBe(900);
});

/** Exercise the actual downstream outcome writer with the actual ledger target reader. */
const planSource=fs.readFileSync('server/services/goals/plan.ts','utf8');
const outcomeSource=planSource.slice(planSource.indexOf('export async function recordGoalOutcome('),planSource.indexOf('/** The tick\'s pass:'));
function outcomeHarness(h:ReturnType<typeof harness>,dueAt:string|null) {
 const inserts:any[]=[];const readingArgs:any[]=[];let reads=0;
 const goal={...h.goal,dueAt};
 const db={get:async(_sql:string,args:any[])=>{reads++;readingArgs.push(args);return {id:'controlled-reading'};},run:async(sql:string,args:any[])=>{
  if(!sql.includes('INSERT INTO goal_outcomes'))throw Error('unexpected write');
  if(inserts.some(r=>r[2]===args[2]&&r[3]===args[3]))return {changes:0};
  inserts.push(args);return {changes:1};
 }};
 const recordGoalOutcome=compile(outcomeSource,['getWorkstream','readTarget','getDb','newId'],[async()=>goal,h.readTarget,()=>db,()=> 'controlled-outcome'],'{recordGoalOutcome}').recordGoalOutcome;
 return {recordGoalOutcome,inserts,readingArgs,reads:()=>reads};
}
it('a held recurring attribution is neither an achieved nor a missed learned outcome after the deadline',async()=>{
 for(const metric of ['COLLECTED_CASH','SETTLED_CASH','CONTRIBUTION']){
  const h=harness([row('pay','CUSTOMER_PAYMENT',1500,'2026-12-24T00:00:00Z'),row('settled','SETTLEMENT',1500,'2026-12-24T01:00:00Z')],true);
  h.goal.target.metric=metric;
  const o=outcomeHarness(h,'2026-12-24T23:00:00.000Z');
  const now=new Date('2026-12-25T00:00:00.000Z');
  expect(await o.recordGoalOutcome('g',now)).toBeNull();
  expect(o.inserts).toEqual([]);expect(o.reads()).toBe(0);
 }
});
it('zero or negative conservative monthly exposure is not evidence that a recurring plan missed',async()=>{
 for(const rows of [[],[row('refund','REFUND',100,'2026-12-24T12:00:00Z')]]){
  const h=harness(rows,true),o=outcomeHarness(h,'2026-12-24T23:00:00Z');
  expect(await o.recordGoalOutcome('g',new Date('2026-12-25T00:00:00Z'))).toBeNull();
  expect(o.inserts).toEqual([]);
 }
});
it('ordinary completed and expired measured outcomes still record once; unresolved corrupt cash cannot write',async()=>{
 const achieved=outcomeHarness(harness([row('pay','CUSTOMER_PAYMENT',1000,'2026-12-24T00:00:00Z')]),'2026-12-25T00:00:00Z');
 const missed=outcomeHarness(harness([row('pay','CUSTOMER_PAYMENT',300,'2026-12-24T00:00:00Z')]),'2026-12-24T10:00:00Z');
 const malformed=outcomeHarness(harness([row('refund','REFUND',100,'unknown','2026-12-24T01:00:00Z')]),'2026-12-24T10:00:00Z');
 const now=new Date('2026-12-24T23:00:00Z');
 expect(await achieved.recordGoalOutcome('g',now)).toBe('ACHIEVED');
 expect(await achieved.recordGoalOutcome('g',now)).toBeNull();expect(achieved.inserts).toHaveLength(1);expect(achieved.inserts[0][4]).toBe(1000);
 expect(await missed.recordGoalOutcome('g',now)).toBe('MISSED');expect(missed.inserts[0][4]).toBe(300);
 await expect(malformed.recordGoalOutcome('g',now)).rejects.toThrow(/occurrence timestamp/);expect(malformed.inserts).toEqual([]);
});


describe('goal outcome closes its occurrence window without freezing later receipt knowledge', () => {
 const due='2026-12-24T23:00:00.000Z', now=new Date('2026-12-26T00:00:00.000Z');
 it('cash occurring after the deadline is not success in time, even when visible at evaluation', async()=>{
  const h=harness([row('early','CUSTOMER_PAYMENT',300,'2026-12-24T00:00:00Z'),row('late','CUSTOMER_PAYMENT',800,'2026-12-25T00:00:00Z')]);
  const o=outcomeHarness(h,due);
  expect((await h.readTarget(h.goal,now)).achievedCents).toBe(1100); // ongoing cash remains visible
  expect(await o.recordGoalOutcome('g',now)).toBe('MISSED');
  expect(o.inserts[0][4]).toBe(300);
  expect(o.readingArgs[0][1]).toBe(due);
  expect(JSON.parse(o.inserts[0][6])).toMatchObject({occurrenceThrough:due, knowledgeAsOf:now.toISOString()});
 });
 it('a timely receipt learned after deadline still belongs to the deadline outcome; no backdating knowledge',async()=>{
  const h=harness([row('late-learned','CUSTOMER_PAYMENT',1000,'2026-12-24T22:59:00Z','2026-12-25T12:00:00Z')]);
  const o=outcomeHarness(h,due);
  expect(await o.recordGoalOutcome('g',now)).toBe('ACHIEVED');
  expect(o.inserts[0][4]).toBe(1000);expect(o.readingArgs[0][1]).toBe(due);
  const detail=JSON.parse(o.inserts[0][6]);expect(detail.knowledgeAsOf).toBe(now.toISOString());expect(detail.occurrenceThrough).toBe(due);
 });
 it('exact deadline inclusive but later refund retains its separate actual current exposure',async()=>{
  const h=harness([row('boundary','CUSTOMER_PAYMENT',1000,due),row('after-refund','REFUND',200,'2026-12-25T00:00:00Z')]);
  const o=outcomeHarness(h,due);
  expect(await o.recordGoalOutcome('g',now)).toBe('ACHIEVED');
  expect(o.inserts[0][4]).toBe(1000);expect((await h.readTarget(h.goal,now)).achievedCents).toBe(800);
 });
 it('a late-known but timely refund lowers the in-window outcome rather than being silently ignored',async()=>{
  const h=harness([row('paid','CUSTOMER_PAYMENT',1000,'2026-12-24T20:00:00Z'),row('timely-refund','REFUND',200,'2026-12-24T22:00:00Z','2026-12-25T12:00:00Z')]);
  const o=outcomeHarness(h,due);expect(await o.recordGoalOutcome('g',now)).toBe('MISSED');expect(o.inserts[0][4]).toBe(800);
 });
 it('retains contradictory immutable labels after a delayed timely receipt; duplicate retries add no row',async()=>{
  const h=harness([row('timely','CUSTOMER_PAYMENT',1000,'2026-12-24T22:59:00Z','2026-12-25T12:00:00Z')]);
  const o=outcomeHarness(h,due);
  expect(await o.recordGoalOutcome('g',new Date('2026-12-25T01:00:00Z'))).toBe('MISSED');
  expect(await o.recordGoalOutcome('g',now)).toBe('ACHIEVED');
  expect(await o.recordGoalOutcome('g',now)).toBeNull();
  expect(o.inserts.map(r=>[r[2],r[3],r[4]])).toEqual([['controlled-reading','MISSED',0],['controlled-reading','ACHIEVED',1000]]);
 });
 it('invalid cutoff or cutoff after knowledge cannot remove liabilities',async()=>{
  const h=harness();
  for(const x of ['invalid','2026-12-27T00:00:00.000Z']) await expect(h.totalsByKind({projectId:'p',currency:'USD',asOf:now.toISOString(),occurredThrough:x})).rejects.toThrow(/timestamp|boundary/i);
  await expect(h.totalsByKind({projectId:'p',currency:'USD',occurredThrough:due})).rejects.toThrow(/timestamp|boundary/i);
 });
});
