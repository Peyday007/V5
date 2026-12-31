'use strict';
const fs=require('node:fs'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite'),{stripTypeScriptTypes:strip}=require('node:module');
const [routePath,opPath,ledgerPath,moneyPath]=process.argv.slice(2);
if(!moneyPath)throw Error('usage: node writer-replay.cjs cash.ts opportunities.ts cashLedger.ts money.ts');
const r=fs.readFileSync(routePath,'utf8'),op=fs.readFileSync(opPath,'utf8'),l=fs.readFileSync(ledgerPath,'utf8'),money=fs.readFileSync(moneyPath,'utf8');
function fn(s,n){const m=new RegExp('^(?:export )?(?:async )?function '+n+'\\(','m').exec(s);if(!m)throw Error(n);return s.slice(m.index,s.indexOf('\n}\n',m.index)+3).replace(/^export /,'')}
(async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE cash_money_entries(id TEXT PRIMARY KEY,project_id,opportunity_id,commitment_id,idempotency_key,payload_fingerprint,kind,amount_cents,currency,verified_reference,funds_available_at,occurred_at,note,recorded_by,created_at,UNIQUE(project_id,idempotency_key));');
 let time='2026-12-30T10:00:00.000Z',seq=0,events=[];
 class FixedDate extends Date{constructor(...a){super(...(a.length?a:[time]))} static now(){return Date.parse(time)}}
 const getDb=()=>({all:async(q,p)=>db.prepare(q).all(...p),get:async(q,p)=>db.prepare(q).get(...p),run:async(q,p)=>db.prepare(q).run(...p)});
 const names=['ledgerNow','mapEntry','moneyFingerprint','canonicalMoneyOccurrence','recordMoney','moneyEntryByKey','knownMoneyOccurrence','addKnownMoneyCents','totalsByKind'];
 const api=new Function('getDb','crypto','newId','nowIso','Date',strip(names.map(n=>fn(l,n)).join('\n'))+'\nreturn {recordMoney,moneyEntryByKey,canonicalMoneyOccurrence,totalsByKind};')(getDb,crypto,()=>String(++seq),()=>time,FixedDate);
 const serviceDeps={...api,Date:FixedDate,getCashMode:async p=>p==='p'?{currency:'USD'}:null,getOpportunity:async id=>id==='o'?{id,projectId:'p'}:null,serializeCash:async (_p,_c,cb)=>cb(),recordCashEvent:async x=>events.push(x)};
 const service=new Function(...Object.keys(serviceDeps),strip([fn(money,'checkMoneyEntry'),fn(op,'refuse'),fn(op,'recordMoneyEvent')].join('\n'))+'\nreturn recordMoneyEvent;')(...Object.values(serviceDeps));
 const routeStart=r.lastIndexOf('cashRouter.post(',r.indexOf("'/projects/:projectId/cash/money'")); const routeCode=r.slice(routeStart,r.indexOf('\n);',routeStart)+3);
 let handler;
 const routeDeps={cashRouter:{post:(_p,h)=>{handler=h}},handler:x=>x,requirePerson:()=>({id:'person'}),requireProject:async id=>({id}),pathId:(req,n)=>req[n],bodyOf:req=>req.body,requiredString:(x,n)=>{if(typeof x!=='string'||!x.trim())throw Error(n);return x},optionalString:x=>x==null?undefined:x,optionalInteger:(x,n)=>{if(x!==undefined&&(!Number.isSafeInteger(x)||x<1))throw Error(n);return x},badRequest:m=>Error(m),unprocessable:m=>Error(m),CASH_MONEY_KINDS:['COST','CAPITAL_IN'],SERVER_LEDGER_KEY_PREFIXES:['settle:'],getCashMode:serviceDeps.getCashMode,recordMoneyEvent:service,taken:o=>{if(!o.ok)throw Error(o.reason);return {value:o.value,message:o.message}}};
 new Function(...Object.keys(routeDeps),strip(routeCode))(...Object.values(routeDeps));
 const base={kind:'COST',amountCents:25000,idempotencyKey:'receipt',opportunityId:'o'};
 const send=async(x,p='p')=>{try{return {ok:true,...await handler({projectId:p,body:{...base,...x}})}}catch(e){return {ok:false,reason:e.message}}};
 const record=(k)=>db.prepare('SELECT COUNT(*) n FROM cash_money_entries WHERE idempotency_key=?').get(k).n;
 const checks=[];const ck=(label,pass,detail)=>checks.push({label,pass,detail});
 const future=await send({occurredAt:'2026-12-30T11:00:00.000Z'});ck('future cost refused/no append',!future.ok&&record('receipt')===0&&events.length===0,{future,count:record('receipt'),events:events.length});
 const offset=await send({idempotencyKey:'offset-future',occurredAt:'2026-12-30T06:01:00-04:00'});ck('offset future refused/no append',!offset.ok&&record('offset-future')===0,offset);
 const now=await send({idempotencyKey:'exact',occurredAt:'2026-12-30T06:00:00-04:00'});ck('offset exact accepted canonical',now.ok&&now.entry.occurredAt===time,now);
 const past=await send({idempotencyKey:'past',occurredAt:'2026-12-30T09:00:00Z'});ck('adverse backdated cost accepted',past.ok&&past.entry.occurredAt==='2026-12-30T09:00:00.000Z',past);
 const def=await send({idempotencyKey:'default'});ck('default timestamp current',def.ok&&def.entry.occurredAt===time,def);
 const bad=await send({idempotencyKey:'invalid',occurredAt:'2026-02-30T00:00:00Z'});ck('invalid clock refused',!bad.ok&&record('invalid')===0,bad);
 const foreign=await send({idempotencyKey:'foreign',opportunityId:'foreign'});ck('foreign opening held',!foreign.ok&&record('foreign')===0,foreign);
 const currency=await send({idempotencyKey:'currency',currency:'EUR'});ck('foreign currency held',!currency.ok&&record('currency')===0,currency);
 const replay=await send({idempotencyKey:'past',occurredAt:'2026-12-30T05:00:00-04:00'});ck('equivalent clock replay one row',replay.ok&&replay.message==='This entry was already recorded.'&&record('past')===1,replay);
 const moved=await send({idempotencyKey:'past',occurredAt:'2026-12-30T11:00:00Z'});ck('same key changed occurrence refused',!moved.ok&&record('past')===1,moved);
 const conflict=await send({idempotencyKey:'past',occurredAt:'2026-12-30T09:00:00Z',amountCents:26000});ck('same key changed amount refused',!conflict.ok&&record('past')===1,conflict);
 // Legacy receipt generated at repository before the application gate. Retain exact replay and as-of admission; scheduler fix required separately for this existing row.
 const legacy=await api.recordMoney({projectId:'p',opportunityId:'o',kind:'COST',amountCents:1000,currency:'USD',occurredAt:'2026-12-30T11:00:00Z',idempotencyKey:'legacy',recordedBy:'fixture'});
 const before=await api.totalsByKind({projectId:'p',currency:'USD',asOf:time});
 const legacyReplay=await send({idempotencyKey:'legacy',amountCents:1000,occurredAt:'2026-12-30T11:00:00Z'});ck('legacy future row exact replay preserved',legacy.ok&&legacyReplay.ok&&legacyReplay.message==='This entry was already recorded.'&&record('legacy')===1,legacyReplay);
 time='2026-12-30T11:00:00.000Z';const after=await api.totalsByKind({projectId:'p',currency:'USD',asOf:time});
 ck('legacy event admitted at occurrence with no append',after.COST-before.COST===1000+(future.ok?25000:0)+(offset.ok?25000:0)&&record('legacy')===1,{before,after});
 const capital=await send({kind:'CAPITAL_IN',idempotencyKey:'unrelated'});ck('unrelated valid capital unaffected',capital.ok&&record('unrelated')===1,capital);
 const result={controlled:true,sourceSha256:Object.fromEntries(Object.entries({r,op,l,money}).map(([k,v])=>[k,crypto.createHash('sha256').update(v).digest('hex')])),pass:checks.filter(c=>c.pass).length,total:checks.length,checks};console.log(JSON.stringify(result,null,2));if(result.pass!==result.total)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1})
