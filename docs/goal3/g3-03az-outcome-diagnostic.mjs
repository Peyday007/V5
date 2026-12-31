import { DatabaseSync } from 'node:sqlite';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const plan=readFileSync(process.argv[2],'utf8');
const exact={
 learning:readFileSync('g3ax-lesson-readonly/after/server/services/cash/journey/learning.ts','utf8'),
 journey:readFileSync('g3ax-lesson-readonly/after/server/repos/cashJourney.ts','utf8'),
 migration:readFileSync('g3ax-lesson-readonly/after/server/db/migrations/109_cash_post_sale.sql','utf8'),
 scenario:readFileSync('g3-compose-native-readonly/scenario.ts','utf8'),
 model:readFileSync('g3-compose-native-readonly/model.ts','utf8')
};
const sha=x=>createHash('sha1').update('blob '+Buffer.byteLength(x)+'\0'+x).digest('hex');
const sha256=x=>createHash('sha256').update(x).digest('hex');
const slice=(x,a,b)=>{const i=x.indexOf(a),j=x.indexOf(b,i);assert(i>=0&&j>i,a);return x.slice(i,j)};
const fn=(s,n)=>{const m=new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m').exec(s);if(!m)throw Error(n);return s.slice(m.index,s.indexOf('\n}\n',m.index)+3).replace(/^export /,'')};
const constants=['ARRIVAL_PARTS','PLAN_EVIDENCE_FLOOR_MS','PLAN_REFRESH_MS'].map(n=>plan.match(new RegExp('^(?:export )?const '+n+' = [^\\n]+','m'))[0].replace(/^export /,'')).join('\n');
const guard=plan.split('\n').find(l=>l.includes("due === 'REFRESH' && held?.acceptance.status === 'NOT_SUPPORTED'"));
const snippet=[fn(exact.model,'canonicalJson'),constants,...['planInputsFingerprint','inputsTakenOver','planDue'].map(n=>fn(plan,n)), 'async function heldDue(due,held,projectId,fingerprint,lastInputs,id){'+guard+';return due;}',
slice(exact.learning,'export const LESSON_MIN_SAMPLE','/**\n * How far to mark'),slice(exact.journey,'function mapOutcome(','/** Opportunities in a project')].join('\n').replace(/^export /gm,'');
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY);
INSERT INTO projects VALUES('p'),('q');
CREATE TABLE cash_opportunities(project_id,updated_at,created_at);
CREATE TABLE cash_value_layers(project_id,updated_at);
CREATE TABLE cash_money_entries(project_id,id,kind,amount_cents);
CREATE TABLE workstreams(id,updated_at);
CREATE TABLE construction_facts(source_claim_id,project_id,workstream_id,created_at);
CREATE TABLE cash_card_facts(project_id,updated_at);
CREATE TABLE workstream_events(workstream_id,kind);
INSERT INTO workstreams VALUES('g','initial');
INSERT INTO cash_opportunities VALUES('p','initial','initial');`);
db.exec(exact.migration.slice(exact.migration.indexOf('CREATE TABLE IF NOT EXISTS cash_outcomes (')));
const getDb=()=>({get:async(q,p=[])=>db.prepare(q).get(...p),all:async(q,p=[])=>db.prepare(q).all(...p),run:async(q,p=[])=>db.prepare(q).run(...p)});
const at='2026-12-31T01:10:00.000Z';
let seq=0;
const op={projectId:'p',id:'o',state:'READY',mechanism:'CONTROLLED',reachableChannel:'CONTROLLED',priceCents:100,currency:'USD'};
const foreign={...op,projectId:'q',id:'f'};
const message={ok:true,to:'fixture@example.test',subject:'CONTROLLED',text:'CONTROLLED'};
const contacts=id=>[1,2,3].map(n=>({id:`${id}-${n}`,action:'CONTACT_BUYER',projectId:id==='o'?'p':'q',opportunityId:id,createdAt:at,requestKey:'intent:'+n}));
const deps={getDb,sha256,createHash,restructureEvidenceOf:async()=>new Map(),newId:p=>p+(++seq),journeyNow:()=>at,s:v=>String(v??''),nn:v=>v==null?null:Number(v),ns:v=>v==null?null:String(v),
 actionsFor:async id=>contacts(id),observationsFor:async()=>[],
 dealPosition:async()=>({agreements:[],observations:[],obligations:[]}),
 composeBuyerMessage:()=>message,offerVersion:sha256,contactOfferVersions:async()=>[sha256(`${message.to}\n${message.subject}\n${message.text}`)]};
const api=Function(...Object.keys(deps),stripTypeScriptTypes(snippet,{mode:'transform'})+'\nreturn {planInputsFingerprint,inputsTakenOver,planDue,heldDue,PLAN_EVIDENCE_FLOOR_MS,PLAN_REFRESH_MS,recordOutcomes,cashOutcomeLessons,LESSON_MIN_SAMPLE};')(...Object.values(deps));
const f=()=>api.planInputsFingerprint('p','g'), lessons=()=>api.cashOutcomeLessons('p');
const since=1, now=since+api.PLAN_EVIDENCE_FLOOR_MS;
const due=(inputs,lastInputs,clock=now)=>api.planDue({now:clock,since,inputs,lastInputs});
const held=last=>api.heldDue('REFRESH',{acceptance:{status:'NOT_SUPPORTED'}},'p',f,new Map([['g',last]]),'g');
const checks=[];
const check=(name,actual,expected)=>checks.push({name,actual,expected,pass:JSON.stringify(actual)===JSON.stringify(expected)});
const before=await f(), beforeLesson=await lessons();
const startingTracked=db.prepare('SELECT * FROM cash_opportunities UNION ALL SELECT null,id,updated_at FROM workstreams').all();
check('before no previously written observations',beforeLesson,[]);
check('ordinary exporter inserts three independently keyed offered prices',await api.recordOutcomes(op,'USD'),3);
const fresh=await lessons(), after=await f();
check('true lesson change vs pre-existing contact ledger',fresh.map(l=>({contacts:l.contacts,answered:l.answered,anecdote:l.anecdote})),[{contacts:3,answered:0,anecdote:false}]);
check('opportunity and target timestamps unchanged',db.prepare('SELECT * FROM cash_opportunities UNION ALL SELECT null,id,updated_at FROM workstreams').all(),startingTracked);
const lessonLine=exact.scenario.split('\n').find(l=>l.includes('const lesson = lessons.find('));
const closeLine=exact.scenario.split('\n').find(l=>l.includes('if (lesson) close = { ...close, note:'));
const lessonContext=Function('lessons','opportunity','LESSON_MIN_SAMPLE',lessonLine+"\nlet close={note:'unknown',value:null};\n"+closeLine+'\nreturn close;');
check('model context reaches exact mechanism/channel diagnostic only',lessonContext(fresh,op,api.LESSON_MIN_SAMPLE).note.includes('mechanism/channel history is context only'),true);
check('no numerical conversion promotion',lessonContext(fresh,op,api.LESSON_MIN_SAMPLE).value,null);
check('fingerprint changes independently of all prior signal slots',after!==before,true);
const taken=api.inputsTakenOver(before,after);
check('arrival remains pending if writer completed inside plan read',taken,before);
check('due at evidence floor',due(after,taken),'EVIDENCE');
check('before floor bounded',due(after,taken,now-1),null);
check('held NOT_SUPPORTED does not suppress fresh arrival',await held(taken),'REFRESH');
check('ordinary duplicate inserts nothing',await api.recordOutcomes(op,'USD'),0);
check('duplicate leaves fingerprint unchanged',await f(),after);
check('foreign ordinary producer writes own project',await api.recordOutcomes(foreign,'USD'),3);
check('foreign outcome unchanged local fingerprint',await f(),after);
check('foreign outcome unchanged local lessons',await lessons(),fresh);
check('after consumed no duplicate wake',due(after,api.inputsTakenOver(after,after)),null);
check('after consumed held refresh suppressed',await held(after),null);
db.exec("UPDATE cash_opportunities SET updated_at='own-write'; UPDATE workstreams SET updated_at='own-write';");
const own=await f();
check('plan ordinary timestamp writes consumed',api.inputsTakenOver(after,own),own);
check('repeated plan lesson reads never append outcomes',db.prepare('SELECT COUNT(*) AS n FROM cash_outcomes').get().n,6);
const receipt={type:'CONTROLLED_NATIVE_SQLITE_OUTCOME_ONLY_ARRIVAL',sourceHead:'88832545b5dc3512d964fa9938f9974c5fa5379f',actualMarketEvidence:false,sourceBlobs:Object.fromEntries(Object.entries({...exact,plan}).map(([k,v])=>[k,sha(v)])),before,after,fresh,passed:checks.filter(c=>c.pass).length,total:checks.length,checks};
console.log(JSON.stringify(receipt,null,2));if(checks.some(c=>!c.pass))process.exitCode=1;
