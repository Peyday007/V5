import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
const [planPath,targetPath,setPath,ledgerPath]=process.argv.slice(2);
const [plan,target,set,ledger]=[planPath,targetPath,setPath,ledgerPath].map(p=>readFileSync(p,'utf8'));
const blob=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex');
const strip=s=>stripTypeScriptTypes(s.replace(/^export /gm,'').replace(/^import type .*;\n/gm,''),{mode:'transform'});
function slice(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i+1);if(i<0||j<0)throw Error('missing '+a);return s.slice(i,j);}
const sqlite=new DatabaseSync(':memory:');
sqlite.exec('CREATE TABLE cash_money_entries(id TEXT PRIMARY KEY,opportunity_id TEXT,project_id TEXT,currency TEXT,occurred_at TEXT,created_at TEXT,kind TEXT,amount_cents INTEGER)');
let queries=[];
const query={all:async(q,p)=>{queries.push({q,p});return sqlite.prepare(q).all(...p);}};
const cashLedger=Function('getDb',strip(slice(ledger,'export function canonicalMoneyOccurrence','/**\n * An invoice')+slice(ledger,'function knownMoneyOccurrence','/** Material goal money'))+'\nreturn {totalsByKind,openingTotalsByKind}')(()=>query);
const {readTarget,achievedFrom}=Function('totalsByKind','readObjective','workstreamEventsOfKind','daysLeftOf',strip(slice(target,'export const GOAL_METRIC_LABEL','export type SetTargetResult'))+'\nreturn {readTarget,achievedFrom}')(cashLedger.totalsByKind,words=>({recurring:words==='monthly'?'MONTHLY':null,industry:null,hoursPerWeek:null,capitalAssumed:null,capitalCeiling:null}),async()=>[],()=>10);
const setApi=Function(strip(set)+'\nreturn {candidateFromPathway,candidateFromStrategy,candidateFromArrangement,buildPlanSet,rebuildAfter,calibrationFor}')();
const deps={...cashLedger,achievedFrom,getDb:()=>query,planCalibration:()=>({calibrated:false,basis:'controlled',observations:0}),readTimelines:()=>null,heldDistribution:()=>null,legsOf:()=>null,outcomeSupport:()=>null,tradeOffs:()=>[],...setApi};
const {readOpeningLedger,composeGoalReadings}=Function(...Object.keys(deps),strip(slice(plan,'const EXECUTED_KINDS','export interface Continuation')+slice(plan,'export function composeGoalReadings','/** Compact readings'))+'\nreturn {readOpeningLedger,composeGoalReadings}')(...Object.values(deps));
const now='2026-12-18T15:00:00.000Z',before='2026-12-18T14:59:59.999Z',after='2026-12-18T15:00:00.001Z',start='2026-12-01T00:00:00.000Z';
const f=value=>({value,status:'PROVEN',low:null,high:null,basis:'controlled'});
function path(id,extra={}){return {opportunityId:id,title:id,origin:'CARD',producedBy:'manual',fulfiller:f('owned'),frequency:f('once'),acquisition:{method:'DIRECT',basis:'test'},correlationGroup:'fold',channel:f('direct'),buyer:f('fold'),acquisitionCost:f(1),fulfilmentCost:f(1),counts:{unknown:0,estimated:0,proven:7},permissionsMissing:[],rights:f('yes'),capital:f(1),daysToCash:f(1),contribution:{p10:0,p50:100,p90:200},executable:true,motivation:f('need'),moves:[],notExecutable:[],...extra}}
const row=(id,kind,cents,occurred=before,known=before,currency='USD',project='p')=>[id,kind,cents,occurred,known,currency,project];
function replaceRows(rows){sqlite.exec('DELETE FROM cash_money_entries');rows.forEach(([id,kind,cents,occurred,known,currency,project],i)=>sqlite.prepare('INSERT INTO cash_money_entries VALUES(?,?,?,?,?,?,?,?)').run(String(i).padStart(6,'0'),id,project,currency,occurred,known,kind,cents))}
const results=[];
async function check(label,rows,flags,expect){
 replaceRows(rows);queries=[];
 try {
 const goal={id:'g',intent:flags.monthly?'monthly':'cash',outcome:'',target:{metric:flags.metric??'CONTRIBUTION',projectId:'p',currency:'USD',amountCents:100000,setAt:start,capitalCeilingCents:10000,hoursCeiling:null,resources:null,capitalBeforeProofCents:100,capitalPerWeekCents:null}};
 const reading=await readTarget(goal,new Date(now)),by=await readOpeningLedger(reading,new Date(now));
 const ids=flags.paths??['a'];const pathways=ids.map(id=>path(id,flags.revoked?{permissionsMissing:['revoked']}:{}));
 const variants=flags.variants?.map((ids,index)=>({key:String(index),members:ids,memberIds:ids,changes:[],settledP10:100,settledP50:200+index,settledP90:300,committed:100}));
 const reconstruction=variants?{baseline:variants[0],best:variants[1],rounds:[{tried:variants}]}:null;
 const {planSet:s}=composeGoalReadings({objective:{requiredConfidence:{value:null},targets:{upside:{source:'DEFAULT'},downsideProtection:{source:'DEFAULT'}}},target:reading,portfolio:null,pathways:{pathways},arrangements:[],reconstruction,acceptance:{status:'CANDIDATE',candidate:null,accepted:null},ledger:by});
 const entry=by.get('a')??{};let actual={target:reading.achievedCents/100,observed:s.collections.observed,adjustment:s.observedReconciliation?.adjustment,legacy:s.unattributedObserved,planA:by.get('a')?.observed??0,folded:s.plans[0]?.observedCollections,exec:entry.executed??false,collected:entry.collected??false,auth:s.plans[0]?.attempts.authorized,rows:queries.length,unclassified:reading.recurringAttribution?.unclassifiedCustomerPaymentCents??0};
 results.push({label,actual,expect,passed:!expect.held&&Object.entries(expect).every(([k,v])=>actual[k]===v)});
 }catch(e){results.push({label,error:String(e),expect,passed:expect.held===true});}
}
await check('late-known refund cannot alter historical positive balance',[row('a','CUSTOMER_PAYMENT',10000),row('a','REFUND',4000,before,after)],{},{target:100,observed:100,adjustment:0,planA:100,collected:true,exec:true});
await check('future occurrence already known not admitted as actual cash',[row('a','CUSTOMER_PAYMENT',10000,after,before)],{},{target:0,observed:0,collected:false,exec:false});
await check('legacy timezone offset exactly at boundary included, later local clock excluded',[row('a','CUSTOMER_PAYMENT',9000,'2026-12-18T10:00:00-05:00',before),row('a','CUSTOMER_PAYMENT',12000,'2026-12-18T10:00:00.001-05:00',before)],{},{target:90,observed:90,planA:90,collected:true});
await check('monthly unclassified inflow excluded while actual collection and adverse cost retained',[row('a','CUSTOMER_PAYMENT',10000),row('a','COST',2000)],{monthly:true},{target:-20,observed:-20,adjustment:0,planA:-20,collected:true,exec:true,unclassified:10000});
await check('pipeline booked only is historical execution, not collection, nor revised permission',[row('a','PIPELINE_AGREED',10000)],{revoked:true},{target:0,observed:0,collected:false,exec:true,auth:false});
await check('folded plans count distinct signed ledger events, not max member',[row('a','CUSTOMER_PAYMENT',10000),row('b','CUSTOMER_PAYMENT',9000),row('b','COST',3000)],{paths:['a','b']},{target:160,observed:160,folded:160,adjustment:0});
await check('unrepresented adverse cost is signed residual, not unassigned receipts',[row('a','CUSTOMER_PAYMENT',10000),row('b','COST',3000)],{},{target:70,observed:100,adjustment:-30,legacy:0});
await check('cross-opening liability netting reconciles instead of pretending equal scope',[row('a','UNPAID_COMMITMENT',5000),row('b','COMMITMENT_RELEASED',5000)],{paths:['a','b']},{target:0,observed:-50,adjustment:50,legacy:50});
await check('overlapping and duplicate members in alternate modeled strategies do not multiply actual receipts',[row('a','CUSTOMER_PAYMENT',10000),row('b','CUSTOMER_PAYMENT',9000),row('c','COST',3000)],{paths:['a','b','c'],variants:[['a','b'],['a','c'],['a','a','b']]},{target:160,observed:160,adjustment:0});
await check('negative balance from cash reversal preserves historical collection',[row('a','CUSTOMER_PAYMENT',10000),row('a','REFUND',12000)],{},{target:-20,observed:-20,planA:-20,collected:true,exec:true});
await check('foreign currency, project and preceding period cannot supply alleged collection',[row('a','CUSTOMER_PAYMENT',10000,before,before,'EUR'),row('a','CUSTOMER_PAYMENT',10000,before,before,'USD','q'),row('a','CUSTOMER_PAYMENT',10000,'2026-11-30T23:59:59.999Z',before)],{},{target:0,observed:0,collected:false,exec:false});
await check('known malformed timestamp must hold the goal and per-opening result',[row('a','COST',10000,'2026-12-37T00:00:00Z',before)],{},{held:true});
await check('future-known malformed occurrence stays unadmitted at historical knowledge boundary',[row('a','COST',10000,'2026-12-37T00:00:00Z',after)],{},{target:0,observed:0,collected:false,exec:false});
console.log(JSON.stringify({classification:'controlled native SQLite exact source-slice decision-snapshot, independently composed fixture controls; not live market/approval',blobs:{plan:blob(plan),target:blob(target),planSet:blob(set),cashLedger:blob(ledger)},passed:results.filter(x=>x.passed).length,total:results.length,results},null,2));
if(results.some(x=>!x.passed))process.exitCode=1;
