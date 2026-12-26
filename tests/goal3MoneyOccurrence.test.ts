/** Exact actual writer source; controlled in-memory IO, no payment or production database. */
import {expect,it} from 'vitest';
import fs from 'node:fs';
import ts from 'typescript';
import crypto from 'node:crypto';
const cash=fs.readFileSync('server/repos/cashLedger.ts','utf8');
const source=cash.slice(cash.indexOf('export function ledgerNow'),cash.indexOf('/**\n * The customer payment carrying'));
function harness() {
 const rows:any[]=[];let writes=0,seq=0;
 const db={
  async run(sql:string,args:any[]){
   writes++;if(rows.find(r=>r.project_id===args[1]&&r.idempotency_key===args[4]))return;
   const columns=['id','project_id','opportunity_id','commitment_id','idempotency_key','payload_fingerprint','kind','amount_cents','currency','verified_reference','funds_available_at','occurred_at','note','recorded_by','created_at'];
   rows.push(Object.fromEntries(columns.map((k,i)=>[k,args[i]])));
  },
  async all(sql:string,args:any[]){
   if(sql.includes("kind = 'CUSTOMER_PAYMENT'"))return rows.filter(r=>r.project_id===args[0]&&r.kind==='CUSTOMER_PAYMENT'&&r.verified_reference===args[1]&&r.idempotency_key!==args[2]);
   return rows.filter(r=>r.project_id===args[0]&&r.idempotency_key===args[1]);
  }
 };
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const api=new Function('crypto','getDb','newId','nowIso','exports',js+'\nreturn {recordMoney,moneyFingerprint};')(crypto,()=>db,()=>`row-${++seq}`,()=>'2026-12-25T23:00:00.000Z',{});
 return {...api,rows,writes:()=>writes};
}
const base={projectId:'p',currency:'USD',amountCents:500,kind:'REFUND',recordedBy:'actor',idempotencyKey:'one'};
it('canonicalizes valid explicit timezone and fractional precision before recording',async()=>{
 const h=harness();const x=await h.recordMoney({...base,occurredAt:'2026-12-24T20:00:00.1-05:00'});
 expect(x.ok).toBe(true);expect(x.entry.occurredAt).toBe('2026-12-25T01:00:00.100Z');
 const again=await h.recordMoney({...base,occurredAt:'2026-12-25T01:00:00.100Z'});
 expect(again.ok).toBe(true);expect(again.replayed).toBe(true);expect(h.rows).toHaveLength(1);
});
it('refuses invalid, timezone-ambiguous and impossible dates without writing money',async()=>{
 for(const s of ['','yesterday','2026-12-25','2026-12-25T01:00:00','2026-02-30T12:00:00Z','2026-12-25T24:00:00Z','2026-12-25T01:00:00+26:00','2026-12-25T01:00:00.1234Z']){
  const h=harness();const r=await h.recordMoney({...base,occurredAt:s});
  expect(r.ok,s).toBe(false);expect(h.writes(),s).toBe(0);
 }
});
it('does not silently move a recorded explicit occurrence under one key; default-clock replay unchanged',async()=>{
 const h=harness();const a=await h.recordMoney({...base,occurredAt:'2026-12-24T23:00:00Z'});
 expect(a.ok).toBe(true);
 const conflict=await h.recordMoney({...base,occurredAt:'2026-12-25T23:00:00Z'});
 expect(conflict.ok).toBe(false);expect(h.rows).toHaveLength(1);
 const defaultReplay=await h.recordMoney(base);
 expect(defaultReplay.ok).toBe(true);expect(defaultReplay.replayed).toBe(true);
 const fresh=await h.recordMoney({...base,idempotencyKey:'two'});
 expect(fresh.entry.occurredAt).toBe('2026-12-25T23:00:00.000Z');
});
it('equivalent legacy offset replays without rewriting history; unresolved legacy occurrence is not certified',async()=>{
 const h=harness();await h.recordMoney(base);h.rows[0].occurred_at='2026-12-25T18:00:00-05:00';
 const equivalent=await h.recordMoney({...base,occurredAt:'2026-12-25T23:00:00Z'});
 expect(equivalent.ok).toBe(true);expect(equivalent.replayed).toBe(true);expect(h.rows[0].occurred_at).toBe('2026-12-25T18:00:00-05:00');
 h.rows[0].occurred_at='unknown';
 const held=await h.recordMoney({...base,occurredAt:'2026-12-25T23:00:00Z'});
 expect(held.ok).toBe(false);expect(h.rows[0].occurred_at).toBe('unknown');
});
