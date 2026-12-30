'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
async function replay(s,ledger,receipt,digestImpl){
  const f=(src,name)=>{const m=new RegExp("^(?:export )?(?:async )?function "+name+"\\(","m").exec(src);if(!m)throw Error("missing "+name);return src.slice(m.index,src.indexOf("\n}\n",m.index)+3).replace(/^export /,"")};
  const strip=(x,name,args)=>x.replace(new RegExp("^((?:async )?function "+name+")\\([\\s\\S]*?\\{(?=\\n)"),"$1("+args+") {");
  const nn=x=>x.replace(/([A-Za-z0-9_$\]\)])!(?=[.\[;,\s)\]}])/g,"$1");
  let core=[
    s.match(/^export const LESSON_MIN_SAMPLE .*$/m)[0].replace("export ",""),
    s.match(/^const MONEY_OUTCOMES .*$/m)[0].replace(" as const",""),
    "const MONEY_OUTCOME_SET=new Set(MONEY_OUTCOMES);",
    s.match(/^const ECONOMICS_TAG .*$/m)[0],
    s.match(/^const revisionKey = [\s\S]*?;\n/m)[0].replace("(revision: EconomicRevision, kind: MoneyOutcomeKind)","(revision,kind)"),
    strip(f(s,"revisionCents"),"revisionCents","snapshot,kind"),
    // Economic chain has an object return type; erase signature exactly.
    f(s,"economicChain").replace(/function economicChain\([\s\S]*?\n\} \{/,"function economicChain(rows,currency) {")
      .replace("new Map<number, { revision: EconomicRevision; rows: Map<MoneyOutcomeKind, CashOutcome>; basis: string }>()","new Map()")
      .replace(/let revision: EconomicRevision;/,"let revision;").replace(" as EconomicRevision","").replace(" as MoneyOutcomeKind","").replace("new Map<MoneyOutcomeKind, CashOutcome>()","new Map()")
      .replace("let latest: EconomicRevision | null =","let latest =").replace("let row: CashOutcome | null =","let row ="),
    strip(f(s,"legacyContribution"),"legacyContribution","rows,currency"),
    strip(f(s,"median"),"median","values"),
    ...(s.includes("function matchesLastReconciledMoney")?[f(s,"matchesLastReconciledMoney").replace(/function matchesLastReconciledMoney\([\s\S]*?\): boolean \{/,"function matchesLastReconciledMoney(snapshot,totals) {")]:[])
  ].join("\n");
  let main=f(s,"cashOutcomeLessons").replace("async function cashOutcomeLessons(projectId: string): Promise<CashLesson[]> {","async function cashOutcomeLessons(projectId) {")
    .replace(/new Map<string, CashOutcome\[\]>\(\)/g,"new Map()").replace(/new Map<string, CashOutcome>\(\)/g,"new Map()").replace("new Map<string, EconomicSnapshot>()","new Map()")
    .replace("const currentMoney: CashOutcome[] =","const currentMoney =").replace("(history: CashOutcome[]) =>","(history) =>")
    .replace("new Map<string, { actionIds: Set<string>; answers: Set<string> }>()","new Map()").replace("const out: CashLesson[] =","const out =")
    .replace("(kind: OutcomeKind) =>","(kind) =>").replace("new Map<string, number>()","new Map()").replace(/new Set<string>\(\)/g,"new Set()");
  let ld=[strip(f(ledger,"canonicalMoneyOccurrence"),"canonicalMoneyOccurrence","value"),f(ledger,"knownMoneyOccurrence").replace(/function knownMoneyOccurrence\([\s\S]*?\): string \| null \{/,"function knownMoneyOccurrence(row,asOf) {"),strip(f(ledger,"addKnownMoneyCents"),"addKnownMoneyCents","total,rawAmount")].join("\n");
  let batch=f(ledger,"scopedGoalMoneyTotals")
    .replace(/async function scopedGoalMoneyTotals\([\s\S]*?\n\}>> \{/,"async function scopedGoalMoneyTotals(input) {");
  // Explicitly erase actual native signature, typed locals and generic DB result.
  batch=batch.replace(/async function scopedGoalMoneyTotals\([\s\S]*?\}\): Promise<[^\n]* \{/,"async function scopedGoalMoneyTotals(input) {")
    .replace(/^  const out = new Map.*$/m,"  const out = new Map(ids.map(id => [id, { all: {}, goal: {}, proof: {} }]));")
    .replace("let after: string | null =","let after =")
    .replace(/const page: \{[^}]+\}\[\] =/,"const page =")
    .replace(/\.all<\{[^}]+\}>\(/,".all(");
  const timeline=receipt.timeline;
  let now=timeline[0].now,dbRows=[],reads=0,fail=false;
  const db={all:async(sql,params)=>{reads++;if(fail)throw Error("controlled read failure");if(!sql.includes("WHERE project_id = ? AND currency = ? AND opportunity_id IN"))throw Error("unexpected SQL");const [p,c,...ids]=params;return dbRows.filter(row=>row.project_id===p&&row.currency===c&&ids.includes(row.opportunity_id)&&row.kind!=="SETTLEMENT").sort((a,b)=>a.id.localeCompare(b.id));}};
  const scopedGoalMoneyTotals=new Function("getDb",nn(ld+"\n"+batch)+"\nreturn scopedGoalMoneyTotals;")(()=>db);
  const digests=new Map(timeline.flatMap(t=>t.history.map(h=>{const r=JSON.parse(h.basis);return [JSON.stringify(r.snapshot),r.digest]})));
  const digestOf=x=>digestImpl?digestImpl(x):digests.get(JSON.stringify(x)); // exact saved digest witness, no invented hash
  let rows=[];const api=new Function("digestOf","outcomesFor","actionsFor","observationsFor","contactResult","journeyNow","scopedGoalMoneyTotals",nn(core+"\n"+main)+"\nreturn cashOutcomeLessons;")(digestOf,async()=>rows,async()=>[],async()=>[],()=>null,()=>now,scopedGoalMoneyTotals);
  const nativeRows=history=>history.flatMap(h=>{const rev=JSON.parse(h.basis),sn=rev.snapshot;return ["ACTUAL_COST","REFUNDED","REALIZED_CONTRIBUTION"].map(kind=>({projectId:sn.projectId,opportunityId:sn.opportunityId,mechanism:sn.mechanism,channel:sn.channel,kind,currency:sn.currency,basis:h.basis,requestKey:h.request_key.replace("REALIZED_CONTRIBUTION",kind),valueCents:kind==="ACTUAL_COST"?sn.costCents:kind==="REFUNDED"?sn.refundsCents:sn.contributionCents,createdAt:rev.asOf}));});
  const clock=h=>"2026-12-29T"+h+":00:00.000Z";
  const rr=(id,kind,amount,occurred,created,op="o",currency="USD",project="p")=>({id,kind,amount_cents:amount,occurred_at:occurred,created_at:created,opportunity_id:op,currency,project_id:project});
  const original=[rr("m01","CUSTOMER_PAYMENT",100,clock("08"),clock("08")),rr("m02","SETTLEMENT",100,clock("08"),clock("08")),rr("m03","REFUND",20,clock("11"),clock("09")),rr("m04","REFUND",30,clock("12"),"2026-12-29T09:01:00.000Z")];
  const cases=[
    ["original recorded",0,0,[],false,false,100],
    ["first admitted refund before writer",1,0,[],false,true,0],
    ["first correction after writer",1,1,[],false,false,80],
    ["second admitted refund before writer",2,1,[],false,true,0],
    ["second correction after writer",2,2,[],false,false,50],
    ["unrelated scope and currency",2,2,[rr("m05","REFUND",99,clock("10"),clock("10"),"other"),rr("m06","REFUND",99,clock("10"),clock("10"),"o","EUR")],false,false,50],
    ["new admitted cash cost before writer",2,2,[rr("m07","COST",10,clock("12"),clock("12"))],false,true,0],
    ["new admitted unpaid obligation before writer",2,2,[rr("m08","UNPAID_COMMITMENT",10,clock("12"),clock("12"))],false,true,0],
    ["new receipt not known yet",2,2,[rr("m09","REFUND",10,clock("12"),clock("13"))],false,false,50],
    ["scoped receipt read unavailable",2,2,[],true,true,0]
  ];
  const results=[];
  for(const [name,nowIndex,chainIndex,extra,unavailable,expectedHeld,expectedCents] of cases){now=timeline[nowIndex].now;rows=nativeRows(timeline[chainIndex].history);dbRows=[...original,...extra];fail=unavailable;reads=0;const lesson=(await api("p"))[0];results.push({name,actual:timeline[nowIndex].actual,stored:timeline[chainIndex].lesson,held:lesson.economicReadingHeld,cents:lesson.realizedContributionCents,reads,expectedHeld,expectedCents,pass:lesson.economicReadingHeld===expectedHeld&&lesson.realizedContributionCents===expectedCents});}
  return {classification:"Controlled actual native source slices of lesson and batched ledger-admission reader. Prior native 03ae saved delayed-refund receipt timeline reused; controlled SQL row adapter, explicit type erasure, not actual SQLite/PG or commercial receipt.",passed:results.filter(x=>x.pass).length,total:results.length,results};
}
const [learning,ledger,receipt]=process.argv.slice(2);if(!learning||!ledger||!receipt)throw Error("Pass exact learning.ts, cashLedger.ts, original 03ae green receipt");const ls=fs.readFileSync(learning,'utf8'),ds=fs.readFileSync(ledger,'utf8'),rs=fs.readFileSync(receipt,'utf8'),blob=t=>crypto.createHash('sha1').update('blob '+Buffer.byteLength(t)+'\0'+t).digest('hex');const digestOf=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');replay(ls,ds,JSON.parse(rs),digestOf).then(out=>{console.log(JSON.stringify({...out,sources:[blob(ls),blob(ds),blob(rs)]},null,2));if(out.passed!==out.total)process.exitCode=1}).catch(e=>{console.error(e);process.exitCode=1});
