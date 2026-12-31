const fs=require('node:fs'),{stripTypeScriptTypes:strip}=require('node:module'),{DatabaseSync}=require('node:sqlite'),assert=require('node:assert/strict');
const [repo,auth]=process.argv.slice(2).map(p=>fs.readFileSync(p,'utf8'));
function fn(s,n){let i=s.search(new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m'));if(i<0)throw Error(n);return s.slice(i,s.indexOf('\n}\n',i)+3).replace(/^export /,'')}
function compile(s,ns,d){return Function(...Object.keys(d),strip(ns.map(n=>fn(s,n)).join('\n'),{mode:'transform'})+'\nreturn {'+ns.join(',')+'}')(...Object.values(d))}
const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE cash_authorities(id,project_id,state,starts_at,expires_at,created_at,allowed_actions,prohibitions)');
const helper=repo.includes('function cashAuthorityTimeState(')?['authorityInstant','cashAuthorityTimeState']:[];
const api=compile(repo,['liveAuthority','mapAuthority',...helper],{getDb:()=>({all:async(q,p)=>db.prepare(q).all(...p)}),parseJson:(v,d)=>JSON.parse(v??'null')??d});
const judge=compile(auth,['judgeAction'],{cashAuthorityTimeState:api.cashAuthorityTimeState,classifyAction:()=> 'STANDING_GRANT_COMMERCIAL',PROPOSAL_ACTIONS:[],ALWAYS_PROHIBITED_COMMERCIAL:[],SAFE_WORK:[],SPENDING_ACTIONS:[]}).judgeAction;
const tests=[];function ck(name,a,b){try{assert.deepEqual(a,b);tests.push({name,pass:true})}catch{tests.push({name,pass:false,actual:a,expected:b})}}
const now='2026-12-31T10:00:00.000Z';const ins=db.prepare('INSERT INTO cash_authorities VALUES(?,?,?,?,?,?,?,?)');
async function run(name,s,e,expected,at=now){db.exec('DELETE FROM cash_authorities');ins.run('g','p','ACTIVE',s,e,'2026-01-01','["CONTACT_BUYER"]','[]');const a=api.mapAuthority(db.prepare('SELECT * FROM cash_authorities').get());const r=await api.liveAuthority('p',at);const j=judge({projectId:'p',action:'CONTACT_BUYER',at},{authority:a,revoked:false,heldCents:0});ck(name,[r?.id??null,j.ok],expected?['g',true]:[null,false]);}
(async()=>{for(const [n,s,e,x] of [
 ['future start 1 us UTC','2026-12-31T10:00:00.000001Z',null,false],
 ['future start 999 us offset','2026-12-31T12:00:00.000999+02:00',null,false],
 ['valid expiry 1 us UTC','2026-01-01','2026-12-31T10:00:00.000001Z',true],
 ['valid expiry 999 us offset','2026-01-01','2026-12-31T12:00:00.000999+02:00',true],
 ['exact start padded fraction','2026-12-31T10:00:00.000000Z',null,true],
 ['past start 1us UTC','2026-12-31T09:59:59.999999Z',null,true],
 ['past start 1ms padded','2026-12-31T09:59:59.999000Z',null,true],
 ['equivalent padded expiry','2026-01-01','2026-12-31T12:00:00.0000000+02:00',false],
 ['canonical current','2026-01-01',null,true],
 ['expired offset later lexically','2026-01-01','2026-12-31T11:00:00+02:00',false],
 ['future offset earlier lexically','2026-12-31T09:00:00-02:00',null,false],
 ['live offset starts later lexically','2026-12-31T11:00:00+02:00',null,true],
 ['live offset expiry earlier lexically','2026-01-01','2026-12-31T09:00:00-02:00',true],
 ['equivalent expiry instant','2026-01-01','2026-12-31T12:00:00+02:00',false],
 ['equivalent start instant','2026-12-31T12:00:00+02:00',null,true],
 ['invalid date normalized silently','2026-02-30',null,false],
 ['invalid expiry','2026-01-01','bad',false],
 ['empty expiry','2026-01-01','',false],
 ['naive local time','2026-01-01T00:00:00',null,false],
 ['date-only legacy start','2026-12-31',null,true],
 ['canonical expired','2026-01-01',now,false]])await run(n,s,e,x);
 await run('second-normalized fractional future 1ns','2026-12-31T10:00:00.000000001Z',null,false);
 await run('exact arbitrary precision current','2026-12-31T10:00:00.000000001Z',null,true,'2026-12-31T12:00:00.00000000100+02:00');
 await run('positive arbitrary precision remaining expiry','2026-01-01','2026-12-31T10:00:00.000000002Z',true,'2026-12-31T10:00:00.000000001Z');
 await run('pre-epoch actual clock before fractional start','1969-12-31T23:59:59.999999Z',null,false,'1969-12-31T23:59:59.999998Z');
 await run('valid legacy midnight 24:00','2026-12-30T24:00:00.000000Z',null,true);
 await run('invalid 24-hour timestamp carries nonzero fractional second','2026-12-30T24:00:00.000001Z',null,false);
 await run('unreadable current clock','2026-01-01',null,false,'invalid');
 db.exec('DELETE FROM cash_authorities');
 ins.run('old','p','ACTIVE','2026-01-01',null,'2026-12-31T10:00:00+02:00','[]','[]');
 ins.run('new','p','ACTIVE','2026-01-01',null,'2026-12-31T09:00:00Z','[]','[]');
 ck('newest actual creation clock selects current authority',(await api.liveAuthority('p',now))?.id,'new');
 db.exec('DELETE FROM cash_authorities');
 ins.run('z','p','ACTIVE','2026-01-01',null,'2026-12-31T09:00:00.000001Z','[]','[]');
 ins.run('a','p','ACTIVE','2026-01-01',null,'2026-12-31T11:00:00.000002+02:00','[]','[]');
 ck('newest exact sub-ms creation instant selects a over z',(await api.liveAuthority('p',now))?.id,'a');
 console.log(JSON.stringify({classification:'CONTROLLED native liveAuthority SQL and pure judgeAction; no actual authority or effect',passed:tests.filter(x=>x.pass).length,total:tests.length,checks:tests},null,2));if(tests.some(x=>!x.pass))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
