/** Actual readTarget and totalsByKind functions transpiled verbatim;
 * controlled timeline / mocked IO. No actual market receipt or database. */
import { expect,it } from 'vitest';
import fs from 'node:fs';
import ts from 'typescript';
const source=fs.readFileSync('server/services/goals/target.ts','utf8');
const cash=fs.readFileSync('server/repos/cashLedger.ts','utf8');
function compile(s:string,params:string[],args:unknown[],exports:string) {
  const js=ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  return new Function(...params,'exports',js+'\nreturn '+exports)(...args,{});
}
const targetSource=source.slice(source.indexOf('export interface MetricTerm'),source.indexOf('export type SetTargetResult'));
const cashSource=cash.slice(cash.indexOf('export async function totalsByKind'),cash.indexOf('/** Material goal money'));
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
 expect(h.sql()).toMatch(/occurred_at <= \?/);expect(h.sql()).toMatch(/created_at <= \?/);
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
