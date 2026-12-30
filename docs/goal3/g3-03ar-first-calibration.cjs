'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
async function replay(s,q,receipt,digestImpl){
  const f=(src,name)=>{const m=new RegExp("^(?:export )?(?:async )?function "+name+"\\(","m").exec(src);if(!m)throw Error("missing "+name);return src.slice(m.index,src.indexOf("\n}\n",m.index)+3).replace(/^export /,"")};
  const nn=x=>x.replace(/([A-Za-z0-9_$\]\)])!(?=[.\[;,\s)\]}])/g,"$1");
  const digests=new Map(receipt.timeline.flatMap(t=>t.history.map(h=>{const r=JSON.parse(h.basis);return [JSON.stringify(r.snapshot),r.digest]})));
  const digestOf=x=>digestImpl?digestImpl(x):digests.get(JSON.stringify(x));
  let core="";
  if(s.includes("function firstVersionedEconomicReading")){
    core=[
      s.match(/^const MONEY_OUTCOMES .*$/m)[0].replace(" as const",""),
      "const MONEY_OUTCOME_SET=new Set(MONEY_OUTCOMES);",
      s.match(/^const ECONOMICS_TAG .*$/m)[0],
      s.match(/^const revisionKey = [\s\S]*?;\n/m)[0].replace("(revision: EconomicRevision, kind: MoneyOutcomeKind)","(revision,kind)"),
      f(s,"revisionCents").replace("function revisionCents(snapshot: EconomicSnapshot, kind: MoneyOutcomeKind): number","function revisionCents(snapshot,kind)"),
      f(s,"economicChain").replace(/function economicChain\([\s\S]*?\n\} \{/,"function economicChain(rows,currency) {")
        .replace("new Map<number, { revision: EconomicRevision; rows: Map<MoneyOutcomeKind, CashOutcome>; basis: string }>()","new Map()")
        .replace(/let revision: EconomicRevision;/,"let revision;").replace(" as EconomicRevision","").replace(" as MoneyOutcomeKind","").replace("new Map<MoneyOutcomeKind, CashOutcome>()","new Map()")
        .replace("let latest: EconomicRevision | null =","let latest =").replace("let row: CashOutcome | null =","let row =")
        .replace(/let first: \{[^}]+\} \| null =/,"let first ="),
      f(s,"isVersionedEconomicOutcome").replace("row: CashOutcome): boolean","row)"),
      f(s,"firstVersionedEconomicReading").replace("rows: readonly CashOutcome[]","rows")
    ].join("\n");
  }
  const realized=f(q,"realizedDealsFrom").replace("rows: readonly CashOutcome[]): RealizedDeal[]","rows)").replace("new Map<string, RealizedDeal>()","new Map()").replace("new Map<string, CashOutcome[]>()","new Map()").replace("const deals: RealizedDeal[] =","const deals =").replace("(row: CashOutcome)","(row)").replace("let row: CashOutcome;","let row;").replace("let cost: CashOutcome | undefined;","let cost;").replace("let refundId: string | null =","let refundId =");
  const signals=f(q,"dealSignals").replace(/function dealSignals\([^\n]+\): OutcomeSignals/,"function dealSignals(opportunityId,measured,deal)").replace("const signals: OutcomeSignals =","const signals =");
  const producer=f(q,"recordCashOutcomes").replace(/async function recordCashOutcomes\([\s\S]*?\): Promise<OutcomeRow\[\]> \{/,"async function recordCashOutcomes(projectId,measured,deps={}) {").replace(".filter((e): e is string =>", ".filter((e) =>").replace("const written: OutcomeRow[] =","const written =").replace(" as const","").replace("const signals: OutcomeSignals =","const signals =");
  const api=new Function("digestOf","asReason","REASON_SIGNAL","defaultRead","versionAt","claimedRange","recordOutcome",nn(core+"\n"+realized+"\n"+signals+"\n"+producer)+"\nreturn {realizedDealsFrom,dealSignals,recordCashOutcomes};")(digestOf,x=>x,{},d=>d.read,(_p,id)=>({id,madeAt:"2026-01-01T00:00:00Z",horizonDays:null}),()=>({low:75,high:125}),async(id,occurred,signals,deps)=>({predictionId:id,occurred,signals,evidence:deps.evidence,realized:deps.realized,observedAt:deps.now()}));
  const rows=receipt.timeline.at(-1).history.flatMap((h,i)=>{const r=JSON.parse(h.basis),s=r.snapshot;return ["ACTUAL_COST","REFUNDED","REALIZED_CONTRIBUTION"].map(kind=>({id:"row-"+(i+1)+"-"+kind,kind,projectId:s.projectId,opportunityId:s.opportunityId,currency:s.currency,mechanism:s.mechanism,channel:s.channel,createdAt:receipt.timeline[i].now,valueCents:kind==="ACTUAL_COST"?s.costCents:kind==="REFUNDED"?s.refundsCents:s.contributionCents,requestKey:h.request_key.replace("REALIZED_CONTRIBUTION",kind),basis:h.basis}))});
  const same=rows.map(x=>({...x,createdAt:rows[0].createdAt,id:x.id.replace(/row-(\d)/,(_,n)=>"row-"+(4-Number(n)))}));
  const legacy=(id,kind,valueCents,over={})=>({id,kind,valueCents,projectId:"p",opportunityId:"o",currency:"USD",mechanism:null,channel:null,createdAt:"2026-12-28T00:00:00Z",requestKey:"outcome:o:"+kind+":COLLECTED",basis:"legacy",...over});
  const lc=legacy("old","REALIZED_CONTRIBUTION",700), cost=legacy("cost","ACTUAL_COST",200);
  const bad=[lc,{...lc,id:"other",valueCents:300}];
  const foreign={...rows[4],id:"foreign",projectId:"other",currency:"EUR",createdAt:rows[0].createdAt};
  const cases=[];
  const check=(name,actual,expected)=>cases.push({name,actual,expected,pass:JSON.stringify(actual)===JSON.stringify(expected)});
  const vals=x=>api.realizedDealsFrom(x).map(d=>[d.contributionCents,d.revenueCents]);
  check("full sealed first",vals(rows),[[100,100]]);
  check("torn first",vals([rows[2]]),[]);
  check("torn tip",vals(rows.filter(x=>x.id!=="row-3-ACTUAL_COST")),[]);
  check("same-clock reversed ids",vals(same),[[100,100]]);
  check("mixed currency",vals([...rows,{...lc,currency:"EUR"}]),[]);
  check("legacy conflicting same-clock",vals(bad),[]);
  check("legacy cost",vals([lc,cost]),[[700,900]]);
  check("legacy missing cost",vals([legacy("negative","REALIZED_CONTRIBUTION",-50)]),[[-50,null]]);
  check("earlier legacy migration",vals([lc,cost,...rows]),[[700,900]]);
  check("ambiguous legacy migration",vals([...bad,...rows]),[]);
  check("legacy versus version root same-clock conflict",vals([{...lc,createdAt:rows[0].createdAt},...rows]),[]);
  check("negative legacy cost is not revenue evidence",vals([lc,{...cost,valueCents:-50}]),[[700,null]]);
  check("foreign cost not paired",vals([lc,{...cost,projectId:"other"}]),[[700,null]]);
  const endings=[{predictionId:"cash:p:USD:contribution",exposedAt:"2026-01-01T00:00:00Z"},{predictionId:"cash:p:USD:revenue",exposedAt:"2026-01-01T00:00:00Z"}];
  const record=(data,outcomes=[])=>api.recordCashOutcomes("p",data,{read:async()=>({predictions:[],exposures:endings,outcomes})});
  const got=await record(rows), sameGot=await record(same), foreignGot=await record([...rows.slice(0,3),foreign]);
  check("producer first draw unaffected by later refunds",got.map(x=>[x.realized,x.signals]),[[100,{}],[100,{}]]);
  check("same-clock refund revisions not first causes",sameGot.map(x=>[x.realized,x.signals]),[[100,{}],[100,{}]]);
  check("wrong-scope refund not a cause",foreignGot.map(x=>[x.realized,x.signals]),[[100,{}],[100,{}]]);
  check("prior wrong revision draw not duplicated", (await record(rows,[{evidence:"cash_outcomes:row-3-REALIZED_CONTRIBUTION#contribution"}])).map(x=>x.evidence),["cash_outcomes:row-1-REALIZED_CONTRIBUTION+row-1-ACTUAL_COST#revenue"]);
  return {classification:"controlled diagnostic; extracted actual source bodies, stub ledger I/O, not native integration or market outcome",passed:cases.filter(c=>c.pass).length,total:cases.length,cases};
}
module.exports={replay};
if(require.main===module){const [l,q,r]=process.argv.slice(2);replay(fs.readFileSync(l,"utf8"),fs.readFileSync(q,"utf8"),JSON.parse(fs.readFileSync(r,"utf8")),x=>crypto.createHash("sha256").update(JSON.stringify(x)).digest("hex")).then(x=>{console.log(JSON.stringify(x,null,2));if(x.passed!==x.total)process.exitCode=1;});}
