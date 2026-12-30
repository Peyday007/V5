import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const [root,mode]=process.argv.slice(2), read=p=>readFileSync(root+'/'+p,'utf8');
const paths=['server/services/cash/journey/tick.ts','server/services/cash/opportunities.ts','server/services/cash/journey/position.ts','server/repos/cashLock.ts','server/repos/cashPortfolio.ts','server/repos/cashMode.ts'];
const [tick,ops,pos,lock,portfolio,cashMode]=paths.map(read);
const cut=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i+a.length);assert(i>=0&&j>i,a);return s.slice(i,j)};
const parts=[
 cut(tick,'export async function advanceJourney(', '\n/* ------------------------------------------------------------------------- */'),
 cut(ops,'export async function advance(input:', '\n/**\n * This owner passes.'),
 ...(ops.includes('export async function collectCurrentOpportunity(')?[cut(ops,'export async function collectCurrentOpportunity(', '\n/** Delivery has begun,')]:[]),
 cut(pos,'export function collectable(', '\n}')+'\n}',
 cut(lock,'export async function serializeCash<','\n/** How many cash decisions'),
 cut(portfolio,'export async function transitionOpportunity(', '\n/**\n * Put a piece'),
 cut(cashMode,'export async function recordCashEvent(', '\n/** One immutable reading'),
 cut(ops,'export function refuse(', '\nexport function isMechanism'),
];
const code=stripTypeScriptTypes(parts.join('\n').replace(/^export /gm,''),{mode:'transform'});
const valid={delivered:true,receiptPending:false,paymentInFlight:false,obligations:[{agreement:{state:'AGREED'},delivery:{state:'DELIVERED'}}],pnl:{agreedRevenueCents:100,creditedPaymentsCents:100,settledCashCents:100,unsettledCents:0,owedByBuyerCents:0,owedBackCents:0,contributionCents:100}};
function fixture(opts={}){
 const sql=new DatabaseSync(':memory:');
 sql.exec("CREATE TABLE cash_opportunities(id TEXT PRIMARY KEY,project_id TEXT,currency TEXT,state TEXT,updated_at TEXT,outcome TEXT);CREATE TABLE cash_locks(project_id TEXT,currency TEXT,ticket INTEGER,updated_at TEXT,PRIMARY KEY(project_id,currency));CREATE TABLE cash_events(id TEXT PRIMARY KEY,project_id TEXT,opportunity_id TEXT,kind TEXT,actor_ref TEXT,summary TEXT,detail TEXT,created_at TEXT);INSERT INTO cash_opportunities VALUES('o','p','USD','DELIVERING','old',NULL)");
 if(opts.state)sql.prepare('UPDATE cash_opportunities SET state=?').run(opts.state);
 let current=structuredClone(valid),tx=false,held=false,pending=false,applied=false,seq=0,reads=[],timeline=[];
 if(opts.noCash){current.delivered=false;current.pnl.agreedRevenueCents=0;current.pnl.creditedPaymentsCents=0;current.pnl.settledCashCents=0}
 function reverse(){if(applied)return;applied=true;timeline.push('adverse');switch(opts.adverse){case 'refund':current.pnl.creditedPaymentsCents=50;current.pnl.contributionCents=50;break;case 'release':current.pnl.agreedRevenueCents=0;break;case 'receipt':current.receiptPending=true;break;case 'owed':current.pnl.owedBackCents=25;break;case 'currency':sql.exec("UPDATE cash_opportunities SET currency='EUR'");break;case 'state':sql.exec("UPDATE cash_opportunities SET state='ARCHIVED'");break;default:throw Error('unknown adverse');}}
 const db={run:async(s,p=[])=>{if(s.startsWith('UPDATE cash_locks')){held=true;timeline.push('cash-lock');}if(s.startsWith('INSERT INTO cash_events')&&opts.failAudit)throw Error('CONTROLLED event append failure');if(s.startsWith('UPDATE cash_opportunities'))timeline.push('CAS');return {changes:Number(sql.prepare(s).run(...p).changes)}},transaction:async fn=>{assert(!tx);if(opts.order==='beforeLock')reverse();sql.exec('BEGIN');tx=true;try{const out=await fn();sql.exec('COMMIT');timeline.push('commit');return out}catch(e){sql.exec('ROLLBACK');throw e}finally{tx=false;held=false;if(pending)reverse()}}};
 const opp=()=>{const r=sql.prepare('SELECT * FROM cash_opportunities').get();return {id:r.id,projectId:r.project_id,currency:r.currency,state:r.state,outcome:r.outcome}};
 let snap=0;
 const deps={BRAIN:'BRAIN',getDb:()=>db,nowIso:()=>new Date(0).toISOString(),getOpportunity:async()=>opp(),getCashMode:async()=>({currency:'USD'}),portfolioNow:()=>new Date(0).toISOString(),cashNow:()=>new Date(0).toISOString(),toJson:JSON.stringify,newId:()=>String(++seq),
 dealPosition:async input=>{reads.push({held,project:input.opportunity.projectId,currency:input.currency,state:input.opportunity.state});const val=structuredClone(current);if(opts.adverse&&!applied){if(held)pending=true;else reverse()}snap++;return val},
 agreeFromAcceptances:async()=>({agreed:0,needs:0,refused:[]}),agreementsInProject:async()=>[],ensureAgreementLedger:async()=>{throw Error('no agreement')},advanceFulfillment:async()=>({workCreated:[],needsRaised:[],needsSettled:[],refundsSettled:[]}),listOpportunities:async ({states})=>states.includes(opp().state)?[opp()]:[],opportunitiesInJourney:async()=>['o'],moveToDelivering:async()=>false,recordOutcomes:async()=>0,agreementsFor:async()=>[]};
 const api=Function(...Object.keys(deps),code+'\nreturn {advance,advanceJourney,collectable}')( ...Object.values(deps));
 return {api,opp,reads,timeline,events:()=>sql.prepare('SELECT * FROM cash_events').all(),current:()=>current,close:()=>sql.close()};
}
const results=[];
async function test(label,opts,fn){const h=fixture(opts);try{await fn(h);results.push({label,pass:true,trace:h.timeline,read:h.reads})}catch(e){results.push({label,pass:false,error:e.message,trace:h.timeline,read:h.reads})}finally{h.close()}}
const invoke=(h,which)=>which==='tick'?h.api.advanceJourney('p'):h.api.advance({opportunityId:'o',to:'COLLECTED',actorRef:'OWNER',outcome:'CONTROLLED note'});
const held=(h)=>{assert.notEqual(h.opp().state,'COLLECTED');assert.equal(h.events().length,0)};
for(const which of ['tick','manual']){
 for(const adverse of ['refund','release','receipt','owed','currency','state']) await test(which+' adverse before lock '+adverse,{order:'beforeLock',adverse},async h=>{await invoke(h,which);held(h)});
 await test(which+' valid fresh write and idempotent subsequent pass',{},async h=>{await invoke(h,which);assert.equal(h.opp().state,'COLLECTED');assert.equal(h.events().length,1);assert.equal(h.events()[0].kind,'CASH_COLLECTED');assert(h.reads.every(r=>r.held));assert(h.timeline.indexOf('cash-lock')<h.timeline.indexOf('CAS'));await invoke(h,which);assert.equal(h.events().length,1)});
 await test(which+' append failure rolls back collected marker',{failAudit:true},async h=>{await assert.rejects(invoke(h,which),/append failure/);held(h);assert.equal(h.opp().state,'DELIVERING')});
 await test(which+' no linked settlement evidence (controlled negative; actual 03u remains missing, not zero)',{noCash:true}, async h=>{await invoke(h,which);held(h)});
 await test(which+' collection acquires lock first; later refund invalidates current predicate but preserves prior history',{order:'afterLock',adverse:'refund'},async h=>{await invoke(h,which);assert.equal(h.opp().state,'COLLECTED');assert.equal(h.events().length,1);assert(h.timeline.includes('commit')&&h.timeline.indexOf('commit')<h.timeline.indexOf('adverse'));assert.equal(h.api.collectable(h.current()).ok,false)});
}
await test('manual legitimate EXECUTING direct collection preserved',{state:'EXECUTING'},async h=>{await invoke(h,'manual');assert.equal(h.opp().state,'COLLECTED');assert.equal(h.events().length,1);assert.equal(h.opp().outcome,'CONTROLLED note')});
await test('tick does not collect an EXECUTING opening without its delivery transition',{state:'EXECUTING'},async h=>{const r=await invoke(h,'tick');assert.equal(r.collected,0);held(h)});
const failed=results.filter(r=>!r.pass).length;
console.log(JSON.stringify({classification:'controlled native TS lock/CAS/audit and predicate source, actual SQLite statements; adversarial interleaving simulated (not native two-client PG or new market outcome)',sources:Object.fromEntries(paths.map((p,i)=>{const s=[tick,ops,pos,lock,portfolio,cashMode][i];return[p,createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0'+s).digest('hex')]})),passed:results.length-failed,total:results.length,failed,results},null,2));
if(mode==='green'&&failed||mode==='red'&&!failed)process.exitCode=1;
