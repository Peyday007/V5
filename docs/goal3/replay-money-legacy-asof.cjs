/* Controlled exact-source SQLite replay, never production DB or real money. */
const {DatabaseSync}=require('node:sqlite');
const ts=require('typescript'),fs=require('fs'),crypto=require('crypto');
const s=fs.readFileSync('server/repos/cashLedger.ts','utf8');
const source=s.slice(s.indexOf('export function canonicalMoneyOccurrence'),s.indexOf('export async function recordMoney'))+
 s.slice(s.indexOf('export async function totalsByKind'),s.indexOf('/** Material goal money'));
const db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE cash_money_entries (id TEXT PRIMARY KEY,project_id TEXT,currency TEXT,opportunity_id TEXT,kind TEXT,amount_cents INTEGER,occurred_at TEXT,created_at TEXT)');
const rows=[];
for(let i=0;i<501;i++)rows.push(['p'+String(i).padStart(4,'0'),'p','USD','o','CUSTOMER_PAYMENT',1,'2026-12-24T08:00:00Z','2026-12-24T08:00:00Z']);
rows.push(['z-refund','p','USD','o','REFUND',100,'2026-12-25T00:30:00+03:00','2026-12-24T22:00:00Z']);
rows.push(['zz-late','p','USD','o','REFUND',900,'unknown','2026-12-25T12:00:00Z']);
rows.push(['foreign','other','USD','o','CUSTOMER_PAYMENT',10000,'unknown','unknown']);
const ins=db.prepare('INSERT INTO cash_money_entries VALUES (?,?,?,?,?,?,?,?)');for(const r of rows)ins.run(...r);
const queries=[];
const api={all:async(sql,args)=>{const r=db.prepare(sql).all(...args);queries.push({sql,params:args,result_rows:r.length});return r;}};
const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const {totalsByKind}=new Function('getDb','exports',js+'\nreturn {totalsByKind};')(()=>api,{});
(async()=>{
 const since='2026-12-21T00:00:00.000Z',asOf='2026-12-24T23:00:00.000Z';
 const old=db.prepare('SELECT kind,SUM(amount_cents) AS total FROM cash_money_entries WHERE project_id=? AND currency=? AND occurred_at>=? AND occurred_at<=? AND created_at<=? GROUP BY kind').all('p','USD',since,asOf,asOf);
 const actual=await totalsByKind({projectId:'p',currency:'USD',since,asOf});
 if(actual.CUSTOMER_PAYMENT!==501||actual.REFUND!==100||old.some(x=>x.kind==='REFUND'))throw Error('unexpected replay');
 const pageQueries=queries.splice(0);let lateError;
 try{await totalsByKind({projectId:'p',currency:'USD',since,asOf:'2026-12-25T13:00:00.000Z'})}catch(e){lateError=e.message}
 if(!lateError?.includes('occurrence timestamp'))throw Error('known malformed liability not held');
 console.log(JSON.stringify({authority:'CONTROLLED exact source SQLite replay, no actual market or financial event',fixture_sha256:crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
   scoped_rows:503,other_project_rows:1,old_lexical:old,normalized_actual:actual,old_net:501,new_net:401,page_queries:pageQueries,late_error:lateError,
   history_unchanged:db.prepare('SELECT COUNT(*) AS n FROM cash_money_entries').get().n===rows.length},null,2))
})().catch(e=>{console.error(e);process.exit(1)});
