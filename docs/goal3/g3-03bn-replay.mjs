import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
const [planPath,targetPath,setPath,ledgerPath]=process.argv.slice(2);
const [plan,targetSource,set,sourceLedger]=[planPath,targetPath,setPath,ledgerPath].map(p=>readFileSync(p,'utf8'));
const hash=s=>createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0').update(s).digest('hex');
const strip=s=>stripTypeScriptTypes(s.replace(/^export /gm,'').replace(/^import type .*;\n/gm,''),{mode:'transform'});
function extract(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i+1);if(i<0||j<0)throw Error('missing source boundary '+a);return s.slice(i,j);}
const sql=new DatabaseSync(':memory:');
sql.exec('CREATE TABLE cash_money_entries (id TEXT,opportunity_id TEXT,project_id TEXT,currency TEXT,occurred_at TEXT,kind TEXT,amount_cents INTEGER,created_at TEXT)');
let queries=[],failQuery=false;
const query={all:async(q,p)=>{queries.push({q,p});if(failQuery)throw Error('controlled ledger unavailable');return sql.prepare(q).all(...p);}};
const metric=Function(strip(extract(targetSource,'export const METRIC_RULES','/**\n * Whether the owner removed'))+'\nreturn achievedFrom')();
const ledgerApi=Function('getDb',strip(extract(sourceLedger,'export function canonicalMoneyOccurrence','/**\n * An invoice may name')+extract(sourceLedger,'function knownMoneyOccurrence','/** Material goal money'))+'\nreturn {totalsByKind,openingTotalsByKind}')(()=>query);
const {totalsByKind:totals,openingTotalsByKind}=ledgerApi;
const listMoneyEntries=Function('getDb',strip(extract(sourceLedger,'function mapEntry','export interface MoneyWrite')+extract(sourceLedger,'export async function listMoneyEntries(','/**\n * The newest entries'))+'\nreturn listMoneyEntries')(()=>query);
const setApi=Function(strip(set)+'\nreturn {candidateFromPathway,candidateFromStrategy,candidateFromArrangement,buildPlanSet,rebuildAfter,calibrationFor}')();
const functions=extract(plan,'const EXECUTED_KINDS','export interface Continuation')+extract(plan,'export function composeGoalReadings','/** Compact readings')+extract(plan,'export function validationStage','const DAY =');
const stubs={getDb:()=>query,openingTotalsByKind,achievedFrom:metric,planCalibration:()=>({calibrated:false,basis:'test',observations:0}),readTimelines:()=>null,heldDistribution:()=>null,legsOf:()=>null,outcomeSupport:()=>null,tradeOffs:()=>[],...setApi};
const {readOpeningLedger,composeGoalReadings,validationStage}=Function(...Object.keys(stubs),strip(functions)+'\nreturn {readOpeningLedger,composeGoalReadings,validationStage}')(...Object.values(stubs));
const stageSlice=extract(plan,'  const modelledIds = new Set(model.included.map((one) => one.opportunity.id));','  // A net target is read net everywhere').split('\n').slice(1).join('\n');
const ledgerSlice=extract(plan,'  // The held plan over its supported legs alone, when some are supported and some are not: the figure the reading may','  const readings = composeGoalReadings');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const now=new Date('2026-12-31T00:00:00.000Z');
const readStages=AsyncFunction('target','now','readOpeningLedger','listMoneyEntries','degraded','errorText','supportedDistribution','model','acceptance','pathways',strip(stageSlice+ledgerSlice)+'\nreturn {collected,ledger}');
const f=value=>({value,status:'PROVEN',low:null,high:null,basis:'controlled fixture'});
function p(id,options={}){
 return {opportunityId:id,title:id,origin:'CARD',producedBy:'manual',fulfiller:f('owned'),frequency:f('once'),acquisition:{method:'DIRECT',basis:'test'},correlationGroup:id,channel:f('direct'),buyer:f(id),acquisitionCost:f(1),fulfilmentCost:f(1),counts:{unknown:0,estimated:0,proven:7},permissionsMissing:[],rights:f('yes'),capital:f(1),daysToCash:f(1),contribution:{p10:0,p50:100,p90:200},executable:true,motivation:f('need'),moves:[],notExecutable:[],...options};
}
const modelForStage=id=>({opportunity:{id,payer:null,offerScope:null,buyingSignal:null},price:{value:null},capital:{value:null,high:null},directCost:{value:null},agreed:false});
const baseTarget={projectId:'p',currency:'USD',since:'2026-12-01T00:00:00.000Z',asOf:'2026-12-31T00:00:00.000Z',metric:'COLLECTED_CASH',remainingCents:100000,daysLeft:10,capitalCeilingCents:10000,capitalBeforeProofCents:10000};
const stages=[
 {label:'same-project wrong currency receipt',rows:[['a','CUSTOMER_PAYMENT',12000,'EUR']],expected:false},
 {label:'same currency before target scope',rows:[['a','CUSTOMER_PAYMENT',10000,'USD','p','2026-11-30T23:59:59.999Z']],expected:false},
 {label:'boundary instant is included',rows:[['a','CUSTOMER_PAYMENT',10000,'USD','p',baseTarget.since]],expected:true,observed:100},
 {label:'zero receipt cannot establish cash arrival',rows:[['a','CUSTOMER_PAYMENT',0]],expected:false,observed:0},
 {label:'zero settlement cannot establish cash arrival',rows:[['a','SETTLEMENT',0]],expected:false,observed:0},
 {label:'different project does not collect',rows:[['a','CUSTOMER_PAYMENT',10000,'USD','foreign']],expected:false,observed:0},
 {label:'booking not first cash',rows:[['a','PIPELINE_AGREED',15000]],expected:false,observed:0},
 {label:'refund only not first cash',rows:[['a','REFUND',5000]],expected:false,observed:-50},
 {label:'cost only not first cash',rows:[['a','COST',10000]],expected:false,observed:0},
 {label:'paid receipt within target scope',rows:[['a','CUSTOMER_PAYMENT',15000]],expected:true,observed:150},
 {label:'settlement distinct from collected metric',rows:[['a','SETTLEMENT',12000]],expected:true,observed:0},
 {label:'paid receipt for settled metric: historical arrival but not counted',metric:'SETTLED_CASH',rows:[['a','CUSTOMER_PAYMENT',20000]],expected:true,observed:0},
 {label:'fully refunded after cash arrived: history true, current signed balance zero',rows:[['a','CUSTOMER_PAYMENT',10000],['a','REFUND',10000]],expected:true,observed:0},
 {label:'refund exceeding receipt: historic arrival true, signed negative net',rows:[['a','CUSTOMER_PAYMENT',10000],['a','REFUND',15000]],expected:true,observed:-50},
 {label:'old valid scoped receipt survives 2001 later nonpayment rows',rows:[['a','CUSTOMER_PAYMENT',10000,'USD','p','2026-12-02T00:00:00.000Z'],...Array.from({length:2001},()=>['other','COST',1,'USD','p','2026-12-03T00:00:00.000Z'])],expected:true,observed:100},
 {label:'monthly trailing since excludes older target cash',rows:[['a','CUSTOMER_PAYMENT',10000,'USD','p','2026-11-15T00:00:00.000Z']],expected:false,observed:0},
 {label:'future occurrence held',rows:[['a','CUSTOMER_PAYMENT',10000,'USD','p','2027-01-01T00:00:00.000Z','2026-12-03T00:00:00.000Z']],expected:false,observed:0},
 {label:'late knowledge of earlier receipt held',rows:[['a','CUSTOMER_PAYMENT',10000,'USD','p','2026-12-03T00:00:00.000Z','2027-01-01T00:00:00.000Z']],expected:false,observed:0},
 {label:'offset instant before lower bound excluded',rows:[['a','CUSTOMER_PAYMENT',10000,'USD','p','2026-12-01T00:00:00+01:00']],expected:false,observed:0},
 {label:'offset after apparent UTC window actually within',rows:[['a','CUSTOMER_PAYMENT',10000,'USD','p','2026-12-31T00:30:00+01:00']],expected:true,observed:100},
 {label:'monthly unresolved retains historical collection, no positive progress',rows:[['a','CUSTOMER_PAYMENT',10000]],recurring:true,expected:true,observed:0},
 {label:'monthly unresolved retains signed adverse expense',rows:[['a','CUSTOMER_PAYMENT',10000],['a','COST',2000]],recurring:true,metric:'CONTRIBUTION',expected:true,observed:-20},
 {label:'monthly unresolved prior bookings no collection',rows:[['a','PIPELINE_AGREED',10000]],recurring:true,expected:false,observed:0},
 {label:'known malformed occurrence holds read not positive',rows:[['a','CUSTOMER_PAYMENT',10000,'USD','p','bad','2026-12-03T00:00:00.000Z']],expected:false,observed:0,malformed:true},
 {label:'unavailable ledger fails closed',rows:[['a','CUSTOMER_PAYMENT',10000]],expected:false,unavailable:true}
];
function insert(rows){sql.exec('DELETE FROM cash_money_entries');let i=0;for(const [id,k,c,cur='USD',pr='p',date='2026-12-03T00:00:00.000Z',known=date] of rows)sql.prepare('INSERT INTO cash_money_entries VALUES (?,?,?,?,?,?,?,?)').run(String(i++).padStart(6,'0'),id,pr,cur,date,k,c,known);}
const results=[];
for(const fixture of stages){
 insert(fixture.rows);
 const target={...baseTarget,metric:fixture.metric??baseTarget.metric,...(fixture.recurring?{recurringAttribution:{status:'UNRESOLVED'}}:{})};queries=[];failQuery=!!fixture.unavailable;
 const degraded=[];
 try{
 const {collected,ledger}=await readStages(target,now,readOpeningLedger,listMoneyEntries,degraded,String,async()=>null,null,null,null);
 const stage=validationStage(modelForStage('a'),[],target,collected.has('a'));
 const actual=stage==='F_COLLECTED',observed=ledger?.get('a')?.observed??0;
 results.push({type:'collection-stage',label:fixture.label,expected:fixture.expected,actual,stage,observed,queries:queries.length,degraded:degraded.length,pass:actual===fixture.expected&&(fixture.observed===undefined||observed===fixture.observed)&&(!(fixture.unavailable||fixture.malformed)||degraded.length===1)});
 }catch(e){results.push({type:'collection-stage',label:fixture.label,error:String(e),queries:queries.length,pass:false});}
 failQuery=false;
}
insert([['a','CUSTOMER_PAYMENT',10000]]);
queries=[];const degraded=[];
const oneScopeRead=await readStages(baseTarget,now,readOpeningLedger,listMoneyEntries,degraded,String,async()=>null,null,null,null);
results.push({type:'scope-query',label:'same single paged project/currency scan on small scope for stage and reporting; no second or unscoped query',queries:queries.length,params:queries.map(x=>x.p),pass:queries.length===1&&queries[0].p.join('|')===[baseTarget.projectId,baseTarget.currency].join('|')});
const authority=[
 {label:'previous payment cannot create current permission',rows:[['a','CUSTOMER_PAYMENT',10000]],path:p('a',{permissionsMissing:['provider permission gone']}),ex:true,au:false,obs:100},
 {label:'booking preserves execution record without active permission',rows:[['a','PIPELINE_AGREED',15000]],path:p('a',{permissionsMissing:['budget invalid']}),ex:true,au:false,obs:0},
 {label:'prior paid receipt cannot make nonexecutable pathway executable',rows:[['a','CUSTOMER_PAYMENT',10000]],path:p('a',{executable:false,notExecutable:['capacity unavailable']}),ex:true,au:false,obs:100},
 {label:'approved executable payment remains executed and authorized',rows:[['a','CUSTOMER_PAYMENT',10000]],path:p('a'),ex:true,au:true,obs:100},
 {label:'no receipt but current pathway authorized',rows:[],path:p('a'),ex:false,au:true,obs:0},
 {label:'no receipt nor authority does not invent either',rows:[],path:p('a',{permissionsMissing:['missing']}),ex:false,au:false,obs:0},
 {label:'wrong currency receipt neither executes nor authorizes',rows:[['a','CUSTOMER_PAYMENT',10000,'EUR']],path:p('a',{permissionsMissing:['missing']}),ex:false,au:false,obs:0},
 {label:'reversed receipt retains executed history but no current permission',rows:[['a','CUSTOMER_PAYMENT',10000],['a','REFUND',10000]],path:p('a',{permissionsMissing:['revoked']}),ex:true,au:false,obs:0},
];
for(const fixture of authority){
 insert(fixture.rows);const target={...baseTarget};target.achievedCents=metric(target.metric,await totals({...target,asOf:target.asOf}));
 const ledger=await readOpeningLedger(target,now);
 const {planSet}=composeGoalReadings({objective:{requiredConfidence:{value:null},targets:{upside:{source:'DEFAULT'},downsideProtection:{source:'DEFAULT'}}},target,portfolio:null,pathways:{pathways:[fixture.path]},arrangements:[],reconstruction:null,acceptance:{status:'CANDIDATE',candidate:null,accepted:null},ledger});
 const {attempts}=planSet.plans[0],observed=planSet.collections.observed;
 results.push({type:'authorization-report',label:fixture.label,expected:{executed:fixture.ex,authorized:fixture.au,observed:fixture.obs},actual:{...attempts,observed},pass:attempts.executed===fixture.ex&&attempts.authorized===fixture.au&&observed===fixture.obs});
}
const fixtures=[
{label:'own payment and cost on different openings',metric:'CONTRIBUTION',rows:[['a','CUSTOMER_PAYMENT',20000],['b','COST',10000]],paths:[p('a'),p('b')],obs:100,residual:0,individual:{a:200,b:-100}},
{label:'negative adverse net only',metric:'CONTRIBUTION',rows:[['a','COST',7000]],paths:[p('a')],obs:-70,residual:0,individual:{a:-70}},
{label:'refund reverses previously paid receipts',metric:'COLLECTED_CASH',rows:[['a','CUSTOMER_PAYMENT',9000],['b','REFUND',12000]],paths:[p('a'),p('b')],obs:-30,residual:0,individual:{a:90,b:-120}},
{label:'same candidate shape does not hide two actual distinct own receipts',metric:'COLLECTED_CASH',rows:[['a','CUSTOMER_PAYMENT',9000],['b','CUSTOMER_PAYMENT',12000]],paths:[p('a',{correlationGroup:'same',buyer:f('same')}),p('b',{correlationGroup:'same',buyer:f('same')})],obs:210,residual:0,individual:{a:90,b:120}},
{label:'unrepresented project cost preserved signed residual',metric:'CONTRIBUTION',rows:[['a','CUSTOMER_PAYMENT',10000],['unrepresented','COST',2000]],paths:[p('a')],obs:100,residual:-20,individual:{a:100}},
{label:'unattributed signed cost / payment not silently credited',metric:'CONTRIBUTION',rows:[['a','CUSTOMER_PAYMENT',10000],[null,'COST',2500]],paths:[p('a')],obs:100,residual:-25,individual:{a:100}},
{label:'booked pipeline not first cash',metric:'COLLECTED_CASH',rows:[['a','PIPELINE_AGREED',50000]],paths:[p('a')],obs:0,residual:0,individual:{a:0}},
{label:'paid not settled for settled-cash goal',metric:'SETTLED_CASH',rows:[['a','CUSTOMER_PAYMENT',50000],['a','SETTLEMENT',12000]],paths:[p('a')],obs:120,residual:0,individual:{a:120}},
{label:'foreign currency, project and preceding period excluded',metric:'CONTRIBUTION',rows:[['a','CUSTOMER_PAYMENT',10000],['a','COST',3000,'EUR'],['a','REFUND',1000,'USD','foreign'],['a','REFUND',1000,'USD','p','2026-11-30']],paths:[p('a')],obs:100,residual:0,individual:{a:100}},
];

fixtures.push(
{label:'overlapping modeled alternatives never multiply one receipt',metric:'COLLECTED_CASH',rows:[['a','CUSTOMER_PAYMENT',10000],['b','CUSTOMER_PAYMENT',5000],['c','CUSTOMER_PAYMENT',2000]],paths:[p('a'),p('b'),p('c')],obs:170,residual:0,individual:{a:100,b:50,c:20},variants:[['a','b'],['a','c'],['a','a','b']]},
{label:'missing own ledger does not invent attribution',metric:'CONTRIBUTION',rows:[['a','COST',5000],['b','CUSTOMER_PAYMENT',1000]],paths:[p('a'),p('b')],obs:0,residual:-40,individual:{a:0,b:0},missing:true},
{label:'cross-opening commitment netting is signed reconciliation, not an unassigned payment',metric:'CONTRIBUTION',rows:[['a','UNPAID_COMMITMENT',5000],['b','COMMITMENT_RELEASED',5000]],paths:[p('a'),p('b')],obs:-50,residual:50,individual:{a:-50,b:0}}
);

for(const fixture of fixtures){
 insert(fixture.rows.map(row=>row.length>=6&&row[5].length===10?[...row.slice(0,5),row[5]+'T00:00:00.000Z']:row));
 const target={...baseTarget,metric:fixture.metric};
 target.achievedCents=metric(fixture.metric,await totals(target));
 const own=fixture.missing?null:await readOpeningLedger(target,now);
 const variants=fixture.variants?.map((members,index)=>({key:String(index),members:members.map(id=>process.env.EXACT_G2_MEMBER_TITLES==='1'?'title for '+id:id),memberIds:members,feasible:true,changes:[],settledP10:100,settledP50:200+index,settledP90:300,committed:100}));
 const {planSet}=composeGoalReadings({objective:{requiredConfidence:{value:null},targets:{upside:{source:'DEFAULT'},downsideProtection:{source:'DEFAULT'}}},target,portfolio:null,pathways:{pathways:fixture.paths},arrangements:[],reconstruction:variants?{baseline:variants[0],best:variants[1],rounds:[{tried:variants}]}:null,acceptance:{status:'CANDIDATE',candidate:null,accepted:null},ledger:own});
 const observations=Object.fromEntries(fixture.paths.map(x=>[x.opportunityId,own?.get(x.opportunityId)?.observed??0]));
 results.push({label:fixture.label,observed:planSet.collections.observed,legacyUnattributed:planSet.unattributedObserved,signedAdjustment:planSet.observedReconciliation?.adjustment,goal:target.achievedCents/100,observations,pass:planSet.collections.observed===fixture.obs&&planSet.observedReconciliation?.adjustment===fixture.residual&&planSet.unattributedObserved===Math.max(0,fixture.residual)&&Object.keys(fixture.individual).every(id=>observations[id]===fixture.individual[id])});
}

const out={classification:'Controlled native source slices replay with actual G3 two-clock paged SQLite ledger, receipt rows explicitly controlled, no market observation/live action/reviewer acceptance. F_COLLECTED indicates historical positive cash arrival in scope, not permission or retained balance.',blobs:{plan:hash(plan),target:hash(targetSource),planSet:hash(set),cashLedger:hash(sourceLedger)},total:results.length,passed:results.filter(r=>r.pass).length,results};
console.log(JSON.stringify(out,null,2));if(out.passed!==out.total)process.exitCode=1;
