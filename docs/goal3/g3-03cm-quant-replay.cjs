'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
async function replay(s,q,receipt,digestImpl,fc){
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
  const cutoffCore=q.includes("function terminalKnowledgeCutoff(")?f(q,"terminalKnowledgeCutoff").replace("row: CashOutcome): string | null","row)"):"";
  const realized=f(q,"realizedDealsFrom").replace("rows: readonly CashOutcome[]): RealizedDeal[]","rows)").replace("new Map<string, RealizedDeal>()","new Map()").replace("new Map<string, CashOutcome[]>()","new Map()").replace("const deals: RealizedDeal[] =","const deals =").replace("(row: CashOutcome)","(row)").replace("let row: CashOutcome;","let row;").replace("let cost: CashOutcome | undefined;","let cost;").replace("let refundId: string | null =","let refundId =").replace("const rootKnownThrough: string | null =","const rootKnownThrough =");
  const signals=f(q,"dealSignals").replace(/function dealSignals\([^\n]+\): OutcomeSignals/,"function dealSignals(opportunityId,measured,deal)").replace("const signals: OutcomeSignals =","const signals =");
  const producer=f(q,"recordCashOutcomes").replace(/async function recordCashOutcomes\([\s\S]*?\): Promise<OutcomeRow\[\]> \{/,"async function recordCashOutcomes(projectId,measured,deps={}) {").replace(".filter((e): e is string =>", ".filter((e) =>").replace("const written: OutcomeRow[] =","const written =").replace(" as const","").replace("const signals: OutcomeSignals =","const signals =");
  const causes=f(q,"observedCausesOf").replace(/function observedCausesOf\([^\n]+\): MissCause\[\]/,"function observedCausesOf(prediction,signals={})").replace("const causes: MissCause[] =","const causes =");
  const actualRange=f(q,"claimedRange").replace(/function claimedRange\([^\n]+\): \{ low: number; high: number \} \| null/,"function claimedRange(p)");
  const witnessCore=fc.includes("function samePrediction(")?[...(fc.includes('function forecastInstant(')?['forecastInstant']:[]),'samePrediction','unambiguousPredictions'].map(n=>require('node:module').stripTypeScriptTypes(f(fc,n),{mode:'strip'})).join("\n"):"";
  const actualVersion=f(fc,"versionAt").replace(/function versionAt\([^\n]+\): PredictionRow \| null/,"function versionAt(predictions,claimId,at)").replace("let found: PredictionRow | null","let found");
  const shared=q.includes("function cashDraws(")?f(q,"cashDraws").replace(/function cashDraws\([\s\S]*?\): CashDraw\[\] \{/,"function cashDraws(projectId,measured,ledger) {").replace("const result: CashDraw[]","const result").replace(" as const","").replace("const signals: OutcomeSignals =","const signals ="):"";
  const correction=q.includes("function cashHistory(")?[
    f(q,"correctedCashTag").replace("draw: CashDraw): string","draw)"),
    f(q,"matchesCashDraw").replace("row: OutcomeRow, draw: CashDraw): boolean","row, draw)"),
    f(q,"cashHistory").replace("outcomes: readonly OutcomeRow[]): Map<string, OutcomeRow[]>","outcomes)").replace("new Map<string, OutcomeRow[]>()","new Map()"),
    f(q,"cashDrawHistory").replace("draw: CashDraw, history: ReturnType<typeof cashHistory>): OutcomeRow[]","draw,history)"),
    f(q,"recoverableCashHistory").replace("draw: CashDraw, old: readonly OutcomeRow[], predictions: readonly PredictionRow[]): boolean","draw,old,predictions)")
  ].join("\n"):"";
  const admission=q.includes("function admissibleCashLedger(")?f(q,"admissibleCashLedger").replace(/function admissibleCashLedger\([\s\S]*?\): Awaited<ReturnType<typeof readLedger>> \{/,"function admissibleCashLedger(ledger,measured,projectIds) {").replace("new Set<string>()","new Set()").replace("new Set<OutcomeRow>()","new Set()"):"function admissibleCashLedger(ledger) { return ledger; }";
  const exposureCore=q.includes("function uniqueExposures(")?f(q,"uniqueExposures").replace("rows: readonly ExposureRow[]): Map<string, ExposureRow>","rows)").replace("new Map<string, ExposureRow>()","new Map()").replace("new Set<string>()","new Set()"):"";
  const outcomeKeySource=f(q.includes("function outcomeKey(")?q:fc,"outcomeKey").replace(/function outcomeKey\([^\n]+\): string/,"function outcomeKey(o)");
  const outcomeCore=fc.includes("function sameOutcome(")?fc.match(/^export const MISS_CAUSES = \[\n[\s\S]*?\] as const;/m)[0].replace("export ","").replace(" as const","")+"\n"+outcomeKeySource+"\n"+["sameOutcome","unambiguousOutcomes"].map(n=>require("node:module").stripTypeScriptTypes(f(fc,n),{mode:"strip"})).join("\n"):"";
  const ledgerReadSource=f(q,"ledgerFromRows").replace(/function ledgerFromRows\([\s\S]*?\n\} \{/,"function ledgerFromRows(rows) {").replace(/new Map<string, (?:PredictionRow\[\]|PredictionRow|ExposureRow|OutcomeRow\[\]|OutcomeRow)>\(\)/g,"new Map()").replace("const exposures: ExposureRow[] =","const exposures =").replace("let parsed: { ledger?: string; row?: unknown };","let parsed;").replace(" as typeof parsed","").replace(" as PredictionRow","").replace(" as ExposureRow","").replace(" as OutcomeRow","");
  const writeSource=f(q,"recordOutcome").replace(/async function recordOutcome\([\s\S]*?\): Promise<OutcomeRow> \{/,"async function recordOutcome(predictionId,occurred,signals={},deps={}) {").replace("const row: OutcomeRow =","const row =");
  const nativeIO=new Function("defaultRead","write",witnessCore+"\n"+exposureCore+"\n"+(outcomeCore||outcomeKeySource)+"\n"+ledgerReadSource+"\n"+causes+"\n"+writeSource+"\nreturn {recordOutcome,ledgerFromRows};")(d=>d.read,async()=>{});
  const chooseVersion=new Function(witnessCore+'\n'+actualVersion+'\nreturn versionAt;')();
  const api=new Function("digestOf","asReason","REASON_SIGNAL","defaultRead","versionAt","claimedRange","recordOutcome",nn(witnessCore+"\n"+outcomeCore+"\n"+core+"\n"+cutoffCore+"\n"+realized+"\n"+signals+"\n"+causes+"\n"+actualRange+"\n"+actualVersion.replace("function versionAt(","function exactVersionAt(")+"\n"+exposureCore+"\n"+shared+"\n"+correction+"\n"+admission+"\n"+producer)+"\nreturn {realizedDealsFrom,dealSignals,recordCashOutcomes,admissibleCashLedger,observedCausesOf,exactVersionAt};")(digestOf,x=>x,{},d=>d.read,(preds,id,at)=>preds.length?chooseVersion(preds,id,at):({id,data:["fixture"],outcome:"contribution (range 75..125)",madeAt:"2026-01-01T00:00:00Z",horizonDays:null}),()=>({low:75,high:125}),async(id,occurred,signals,deps)=>(await deps.read()).predictions.length?nativeIO.recordOutcome(id,occurred,signals,deps):({predictionId:id,occurred,signals,evidence:deps.evidence,realized:deps.realized,observedAt:deps.now()}));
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
  const forecastCode=[f(fc,'impliedProbability').replace("p: Pick<PredictionRow, 'probability' | 'outcome' | 'assumptions'>): number | null",'p)').replace('let rows: number | null','let rows'),f(fc,'buildLedger').replace(/function buildLedger\([\s\S]*?\): LedgerEntry\[\]/,'function buildLedger(predictions,exposures,outcomes)').replace('new Map<string, OutcomeRow[]>()','new Map()').replace('(prediction): LedgerEntry[] =>','(prediction) =>'),fc.match(/^export const MIN_CALIBRATION_SAMPLE .*$/m)[0].replace('export ',''),fc.match(/^export const MISCALIBRATION_Z .*$/m)[0].replace('export ',''),f(fc,'calibrate').replace('entries: readonly LedgerEntry[], windowDays = 90): CalibrationBucket[]','entries, windowDays=90)').replaceAll('new Map<string, LedgerEntry[]>()','new Map()').replace('const out: CalibrationBucket[]','const out').replace("(comparableKey: string, list: LedgerEntry[], scope: CalibrationBucket['scope']): void",'(comparableKey,list,scope)').replace('(e: LedgerEntry): number','(e)').replace(' as number','').replaceAll('!.','.').replaceAll('[0]!','[0]')].join('\n');
  const judge=new Function(witnessCore+'\n'+outcomeCore+'\n'+forecastCode+'\nreturn {buildLedger,calibrate};')();
  // Exact version/range/causes for admission; the prior producer-only controls keep their existing fixture adapter for empty forecast lists.
  const p={id:"cash:p:USD:contribution@v1",claimId:"cash:p:USD:contribution",version:1,comparableKey:"cash:USD:contribution",outcome:"contribution (range 75..125)",probability:.8,assumptions:[],data:["fixture"],madeAt:"2026-12-29T09:00:00.000Z",horizonDays:null};
  const exposure={predictionId:p.id,exposedAt:p.madeAt};
  const root={predictionId:p.id,observedAt:rows[0].createdAt,occurred:true,evidence:"cash_outcomes:row-1-REALIZED_CONTRIBUTION#contribution",realized:100};
  const wrong={...root,occurred:false,evidence:"cash_outcomes:row-3-REALIZED_CONTRIBUTION#contribution",realized:50,observedCauses:["EXECUTION_BEHAVIOR"]};
  const fixture=(outcomes,extra={})=>({predictions:[p],exposures:[exposure],outcomes,...extra});
  const project=(outcomes,data=rows,extra={})=>api.admissibleCashLedger(fixture(outcomes,extra),data,["p"]);
  const admitted=(outcomes,data=rows,extra={})=>project(outcomes,data,extra).outcomes.map(o=>o.evidence||"untagged");
  const calibration=project([wrong]);
  check("old wrong historical draw absent from actual calibration",judge.calibrate(judge.buildLedger(calibration.predictions,calibration.exposures,calibration.outcomes)),[]);
  check("valid root preserved",admitted([root]),[root.evidence]);
  check("valid root once even with duplicate and old revision",admitted([root,wrong,{...root}]),[root.evidence]);
  check("correct dollars with false later refund cause held",admitted([{...root,observedCauses:["EXECUTION_BEHAVIOR"]}]),[]);
  check("wrong amount/boolean/clock/version held",admitted([{...root,realized:50},{...root,occurred:false},{...root,observedAt:rows[3].createdAt},{...root,predictionId:"other"}]),[]);
  check("torn tip source holds prior draw",admitted([root],rows.slice(0,-1)),[]);
  check("unreadable evidence holds tagged but preserves generic",admitted([root,{predictionId:p.id,observedAt:root.observedAt,occurred:true}],[]),["untagged"]);
  check("missing exposure holds root",admitted([root],rows,{exposures:[]}),[]);
  check("foreign project source cannot back root",admitted([root],rows.map(row=>({...row,projectId:"other"}))),[]);
  const raw=fixture([wrong]); api.admissibleCashLedger(raw,rows,["p"]); check("stored ledger unchanged after projection",raw.outcomes,[wrong]);
  // Replay the retained invalid historical row, not a new market outcome. Existing
  // claim and source must match; a raw correction is additional audit history,
  // never a second admitted statistical draw.
  const rootCorrection = {...root,evidence:root.evidence+"#corrected"};
  const recover=async(held,data=rows,extra={})=>{
    const before=fixture(held,extra);
    const produced=await api.recordCashOutcomes("p",data,{read:async()=>before});
    const persisted=nativeIO.ledgerFromRows([...held,...produced,...produced].map(row=>({measures:JSON.stringify({ledger:"OUTCOME",row})})));
    const ledger=api.admissibleCashLedger({...before,outcomes:persisted.outcomes},data,["p"]);
    const again=await api.recordCashOutcomes("p",data,{read:async()=>({...before,outcomes:[...held,...produced]})});
    const buckets=judge.calibrate(judge.buildLedger(ledger.predictions,ledger.exposures,ledger.outcomes));
    return {written:produced.map(o=>[o.evidence,o.realized]),admitted:ledger.outcomes.map(o=>[o.evidence,o.realized]),repeat:again.length,n:buckets[0]?.n??0,rate:buckets[0]?.observedRate??null,history:persisted.outcomes.length};
  };
  const correctedExpected={written:[[rootCorrection.evidence,100]],admitted:[[rootCorrection.evidence,100]],repeat:0,n:1,rate:1,history:2};
  check("known wrong revision recovers one first-root draw",await recover([wrong]),correctedExpected);
  check("known wrong same-tag row recovers without overwrite",await recover([{...root,occurred:false,realized:50}]),correctedExpected);
  check("known wrong same-tag causal attribution recovers",await recover([{...root,observedCauses:["EXECUTION_BEHAVIOR"]}]),correctedExpected);
  check("valid prior retains ordinary row without new write",await recover([root]),{written:[],admitted:[[root.evidence,100]],repeat:0,n:1,rate:1,history:1});
  check("corrected prior is idempotent",await recover([wrong,rootCorrection]),{written:[],admitted:[[rootCorrection.evidence,100]],repeat:0,n:1,rate:1,history:2});
  check("valid ordinary wins correction even in reverse raw order",admitted([rootCorrection,wrong,root]),[root.evidence]);
  check("same object duplicate still counts once",admitted([root,root]),[root.evidence]);
  check("unknown claimant cannot supply correction precedent",await recover([{...wrong,predictionId:"foreign"}]),{written:[],admitted:[],repeat:0,n:0,rate:null,history:1});
  check("unknown claimant mixed with known prior holds correction",await recover([wrong,{...wrong,predictionId:"foreign"}]),{written:[],admitted:[],repeat:0,n:0,rate:null,history:2});
  check("an orphan correction is not an ordinary observation",await recover([rootCorrection]),{written:[],admitted:[],repeat:0,n:0,rate:null,history:1});
  check("wrong prior correction stays held without second recovery",await recover([wrong,{...rootCorrection,occurred:false,realized:50}]),{written:[],admitted:[],repeat:0,n:0,rate:null,history:2});
  check("competing earlier corrected suffix prevents later correction admission",admitted([wrong,{...rootCorrection,evidence:wrong.evidence+"#corrected",realized:50},rootCorrection]),[]);
  check("conflicting corrected payload holds even with one matching row",admitted([wrong,{...rootCorrection,realized:50},rootCorrection]),[]);
  check("ordinary valid still wins competing correction",admitted([wrong,{...rootCorrection,evidence:wrong.evidence+"#corrected"},rootCorrection,root]),[root.evidence]);
  check("identical corrected duplicate counts once",admitted([wrong,rootCorrection,rootCorrection]),[rootCorrection.evidence]);
  check("torn source blocks recovery",await recover([wrong],rows.slice(0,-1)),{written:[],admitted:[],repeat:0,n:0,rate:null,history:1});
  check("torn source also withholds prior correction",admitted([wrong,rootCorrection],rows.slice(0,-1)),[]);
  check("wrong scope cannot re-admit correction",admitted([wrong,rootCorrection],rows.map(o=>({...o,projectId:"foreign"}))),[]);
  // Existing controlled 03ae first measurement, not a fresh market outcome.
  // Delay only insertion timestamps; preserve exact captured economic digest/amount.
  const cutoff=rows[0].createdAt, between="2026-12-29T10:00:01.000Z", appended="2026-12-29T10:00:02.000Z";
  const delayed=rows.slice(0,3).map(row=>({...row,createdAt:appended}));
  const q2={...p,id:"cash:p:USD:contribution@v2",version:2,madeAt:between};
  const q2exp={predictionId:q2.id,exposedAt:between};
  const priorLedger={predictions:[p,q2],exposures:[exposure,q2exp],outcomes:[]};
  const produced=await api.recordCashOutcomes("p",delayed,{read:async()=>priorLedger});
  check("known outcome cannot judge a forecast made after read cutoff",produced.map(o=>[o.predictionId,o.realized,o.observedAt]),[[p.id,100,appended]]);
  const lateOnly={predictions:[q2],exposures:[q2exp],outcomes:[]};
  check("no prior version means no draw",(await api.recordCashOutcomes("p",delayed,{read:async()=>lateOnly})).length,0);
  check("exposure after read cutoff cannot back older forecast",(await api.recordCashOutcomes("p",delayed,{read:async()=>({...priorLedger,predictions:[p],exposures:[{...exposure,exposedAt:between}]})})).length,0);
  const oldV2={...root,predictionId:q2.id,observedAt:appended};
  check("persisted post-cutoff forecast draw is invalidated without deleting raw row",api.admissibleCashLedger({...priorLedger,outcomes:[oldV2]},delayed,["p"]).outcomes,[]);
  const cutoffCorrection=await api.recordCashOutcomes("p",delayed,{read:async()=>({...priorLedger,outcomes:[oldV2]})});
  check("same known claim correction selects eligible v1 once",cutoffCorrection.map(o=>[o.predictionId,o.evidence]),[[p.id,root.evidence+"#corrected"]]);
  const correctedLedger={...priorLedger,outcomes:[oldV2,...cutoffCorrection]};
  check("first admissible correction projects exactly once",api.admissibleCashLedger(correctedLedger,delayed,["p"]).outcomes.map(o=>o.predictionId),[p.id]);
  check("replay does not write another correction",(await api.recordCashOutcomes("p",delayed,{read:async()=>correctedLedger})).length,0);
  check("pre-cutoff valid original append-clock evidence stays admitted",api.admissibleCashLedger({...priorLedger,outcomes:[{...root,observedAt:appended}]},delayed,["p"]).outcomes.length,1);
  const lateFailure={...delayed[0],id:"late-agreement",kind:"FAILURE_REASON",currency:null,valueText:"released",valueCents:null,createdAt:between,requestKey:"outcome:o:FAILURE_REASON:agreement-a"};
  check("a later failure reason does not qualify as a cause of first reading",api.dealSignals("o",[...delayed,lateFailure],api.realizedDealsFrom(delayed)[0]),{});
  const oldFailure={...lateFailure,createdAt:"2026-12-29T09:59:59.999Z"};
  check("pre-cutoff observed failure stays a cause",api.dealSignals("o",[...delayed,oldFailure],api.realizedDealsFrom(delayed)[0]),{assumptionBroke:true});
  const backward=delayed.map(row=>({...row,createdAt:"2026-12-29T09:59:59.999Z"}));
  check("backwards first triplet append clock held",api.realizedDealsFrom(backward),[]);
  check("legacy in gap with competing amount held",api.realizedDealsFrom([...delayed,{...lc,createdAt:between}]),[]);
  check("valid first legacy historical amount remains",vals([...delayed,lc,cost]),[[700,900]]);
  const equalLegacy={...lc,createdAt:between,valueCents:100,mechanism:delayed[2].mechanism,channel:delayed[2].channel};
  check("identical in-gap legacy record does not override sealed reading",api.realizedDealsFrom([...delayed,equalLegacy]).map(d=>d.terminalRow.id),[root.evidence.split(":")[1].split("#")[0]]);
  // Same retained 03ae receipt and 03bt append delay. Only timestamps'
  // representations/versions are varied in these controlled cases.
  const offsetCutoff=delayed.map(o=>({...o,basis:JSON.stringify({...JSON.parse(o.basis),asOf:"2026-12-29T05:00:00.000-05:00"})}));
  const utcKnown=await api.recordCashOutcomes("p",offsetCutoff,{read:async()=>priorLedger});
  check("equivalent negative-offset cutoff retains known UTC version",utcKnown.map(o=>[o.predictionId,o.realized,o.observedAt]),[[p.id,100,appended]]);
  const q2earlier={...q2,madeAt:"2026-12-29T11:30:00.000+02:00"};
  const q2earlyExp={...q2exp,exposedAt:"2026-12-29T09:31:00.000Z"};
  const offsetPredictionLedger={predictions:[p,q2earlier],exposures:[exposure,q2earlyExp],outcomes:[]};
  const genuineV2=await api.recordCashOutcomes("p",delayed,{read:async()=>offsetPredictionLedger});
  check("newer offset version genuinely known before cutoff wins",genuineV2.map(o=>[o.predictionId,o.realized]),[[q2.id,100]]);
  const oldWrongV1={...root,observedAt:appended};
  check("wrong old version on offset chronology is withheld",api.admissibleCashLedger({...offsetPredictionLedger,outcomes:[oldWrongV1]},delayed,["p"]).outcomes,[]);
  const offsetCorrection=await api.recordCashOutcomes("p",delayed,{read:async()=>({...offsetPredictionLedger,outcomes:[oldWrongV1]})});
  check("known offset chronology old version corrects once",offsetCorrection.map(o=>[o.predictionId,o.evidence]),[[q2.id,root.evidence+"#corrected"]]);
  const offsetCorrected={...offsetPredictionLedger,outcomes:[oldWrongV1,...offsetCorrection]};
  check("corrected offset draw admitted once and raw old preserved",[api.admissibleCashLedger(offsetCorrected,delayed,["p"]).outcomes.map(o=>o.predictionId),offsetCorrected.outcomes.length],[[q2.id],2]);
  check("corrected offset draw replay writes zero",(await api.recordCashOutcomes("p",delayed,{read:async()=>offsetCorrected})).length,0);
  const q2future={...q2,madeAt:"2026-12-29T05:00:01.000-05:00"};
  const futureOffsetLedger={predictions:[p,q2future],exposures:[exposure,q2exp],outcomes:[]};
  check("post-cutoff offset version cannot suppress genuine earlier version",(await api.recordCashOutcomes("p",delayed,{read:async()=>futureOffsetLedger})).map(o=>o.predictionId),[p.id]);
  const q2exact={...q2,madeAt:"2026-12-29T10:00:00Z"}, q2exactExp={...q2exp,exposedAt:cutoff};
  check("same instant with different timestamp precision is inclusive",(await api.recordCashOutcomes("p",delayed,{read:async()=>({predictions:[p,q2exact],exposures:[exposure,q2exactExp],outcomes:[]})})).map(o=>o.predictionId),[q2.id]);
  const q2bad={...q2,madeAt:"not-a-clock"};
  check("unknown same-claim version clock cannot imply earlier version was current",(await api.recordCashOutcomes("p",delayed,{read:async()=>({predictions:[p,q2bad],exposures:[exposure,q2exp],outcomes:[]})})).length,0);
  check("unrelated unknown clock cannot hold known claim",(await api.recordCashOutcomes("p",delayed,{read:async()=>({predictions:[p,{...q2bad,claimId:"cash:foreign:USD:contribution"}],exposures:[exposure],outcomes:[]})})).map(o=>o.predictionId),[p.id]);
  check("invalid cutoff cannot select a claim",api.exactVersionAt([p,q2],p.claimId,"not-a-clock"),null);
  // Same 03ae terminal receipt and 03bt/03bw cutoffs. Change exposure clocks only.
  const originalDraw={...root,observedAt:appended};
  const earlyExposure={...exposure,exposedAt:"2026-12-29T08:59:59.999Z"};
  const earlyLedger={predictions:[p],exposures:[earlyExposure],outcomes:[]};
  check("pre-prediction exposure must not create a terminal outcome",(await api.recordCashOutcomes("p",delayed,{read:async()=>earlyLedger})).length,0);
  const rawEarly={...earlyLedger,outcomes:[originalDraw]};
  const filteredEarly=api.admissibleCashLedger(rawEarly,delayed,["p"]);
  check("previously written draw using impossible exposure is held, not deleted",[filteredEarly.outcomes.length,rawEarly.outcomes.length],[0,1]);
  check("impossible exposed draw does not feed calibration",judge.calibrate(judge.buildLedger(filteredEarly.predictions,filteredEarly.exposures,filteredEarly.outcomes)),[]);
  check("invalid exposure cannot seed historical correction",(await api.recordCashOutcomes("p",delayed,{read:async()=>({...earlyLedger,outcomes:[{...originalDraw,occurred:false}]})})).length,0);
  const offsetSame={...exposure,exposedAt:"2026-12-29T04:00:00.000-05:00"};
  check("equivalent made/exposed instant remains eligible",(await api.recordCashOutcomes("p",delayed,{read:async()=>({...earlyLedger,exposures:[offsetSame]})})).map(x=>x.predictionId),[p.id]);
  const offsetEarly={...exposure,exposedAt:"2026-12-29T10:59:59.999+02:00"};
  check("lexically later but chronologically early exposure held",(await api.recordCashOutcomes("p",delayed,{read:async()=>({...earlyLedger,exposures:[offsetEarly]})})).length,0);
  const validLater={...exposure,exposedAt:"2026-12-29T09:59:59.999Z"};
  check("genuinely later exposure before sealed cutoff still produces",(await api.recordCashOutcomes("p",delayed,{read:async()=>({...earlyLedger,exposures:[validLater]})})).map(x=>[x.predictionId,x.realized]),[[p.id,100]]);
  check("unreadable exposure clock remains held",(await api.recordCashOutcomes("p",delayed,{read:async()=>({...earlyLedger,exposures:[{...exposure,exposedAt:"unknown"}]})})).length,0);
  check("eligible old cash draw readmits once with genuine ordered exposure",api.admissibleCashLedger({...rawEarly,exposures:[validLater]},delayed,["p"]).outcomes.map(x=>x.predictionId),[p.id]);
  // Same controlled terminal reading. A concurrent/replayed exposure whose
  // same version has two competing clocks or risk witnesses may not admit or
  // correct any raw tagged outcome, regardless of input order.
  const encode=(ledger,row)=>({measures:JSON.stringify({ledger,row})});
  const projected=(xs,ys=[])=>nativeIO.ledgerFromRows([encode("PREDICTION",p),...xs.map(e=>encode("EXPOSURE",e)),...ys.map(o=>encode("OUTCOME",o))]);
  const e1={...exposure,atRiskCents:50};
  const e2={...e1,exposedAt:"2026-12-29T09:30:00.000Z"};
  const eRisk={...e1,atRiskCents:100};
  const eBad={...e1,exposedAt:"unknown"};
  const eEquivalent={...e1,exposedAt:"2026-12-29T04:00:00-05:00"};
  const writeFrom=async l=>(await api.recordCashOutcomes("p",delayed,{read:async()=>l})).map(o=>o.predictionId);
  check("raw exposure conflict, clock forward order, holds native producer",await writeFrom(projected([e1,e2])),[]);
  check("raw exposure conflict, clock reverse order, holds native producer",await writeFrom(projected([e2,e1])),[]);
  check("raw exposure conflict holds historical admission and raw outcome retained",(()=>{let l=projected([e1,e2],[originalDraw]);return [api.admissibleCashLedger(l,delayed,["p"]).outcomes.length,l.outcomes.length]})(),[0,1]);
  check("same-clock differing at-risk scope cannot create draw",await writeFrom(projected([e1,eRisk])),[]);
  check("contradictory clock cannot be re-established by third duplicate",await writeFrom(projected([e1,e2,e1])),[]);
  check("invalid competing exposure clock cannot seed a correction",await writeFrom(projected([e1,eBad],[{...originalDraw,occurred:false}])),[]);
  check("direct ledger adapter cannot bypass raw exposure conflict",await writeFrom({...earlyLedger,exposures:[e2,e1]}),[]);
  check("direct ledger admission with conflict is held",api.admissibleCashLedger({...rawEarly,exposures:[e1,eRisk]},delayed,["p"]).outcomes.length,0);
  check("identical exposure replay has one witness and one draw",[projected([e1,e1]).exposures.length,await writeFrom(projected([e1,e1]))],[1,[p.id]]);
  check("equivalent offset evidence is the same witnessed instant",await writeFrom(projected([e1,eEquivalent])),[p.id]);
  check("unrelated conflicting exposure does not suppress matching valid scope",await writeFrom(projected([e1,{...e1,predictionId:"other"},{...e2,predictionId:"other"}])),[p.id]);
  check("later valid exposure alone still creates one eligible draw",await writeFrom(projected([e2])),[p.id]);
  // Same retained terminal reading. New cases exercise same-version immutable
  // claim conflicts, not a new market observation.
  const v2={...p,id:p.claimId+"@v2",version:2,madeAt:"2026-12-29T09:30:00Z"};
  const v2Exp={...e1,predictionId:v2.id,exposedAt:v2.madeAt};
  const v2Conflict={...v2,outcome:"contribution (range 200..250)"};
  const v2RiskInfo={...v2,assumptions:["changed economics"]};
  const v2DifferentClock={...v2,madeAt:"2026-12-29T09:31:00Z"};
  const v2Offset={...v2,madeAt:"2026-12-29T04:30:00-05:00"};
  const v2GoodRow={...originalDraw,predictionId:v2.id};
  const pr=(ps,os=[])=>nativeIO.ledgerFromRows([...ps.map(x=>encode("PREDICTION",x)),...[e1,v2Exp].map(x=>encode("EXPOSURE",x)),...os.map(x=>encode("OUTCOME",x))]);
  for(const [variant,witnesses] of [["first",[v2,v2Conflict]],["reverse",[v2Conflict,v2]],["third duplicate",[v2,v2Conflict,v2]],["assumption",[v2,v2RiskInfo]],["clock",[v2,v2DifferentClock]],["ID alias",[v2,{...v2,id:v2.id+"-alias"}]],["cross-claim ID",[v2,{...v2,claimId:"foreign"}]]]){
    check("raw claim conflict "+variant+" blocks producer without v1 fallback",await writeFrom(pr([p,...witnesses])),[]);
  }
  const conflictLedger=pr([p,v2,v2Conflict],[v2GoodRow]);
  check("competing raw claim witnesses retained without erasing historical outcome",[conflictLedger.predictions.length,conflictLedger.outcomes.length],[3,1]);
  check("same-version conflict holds historical admission",api.admissibleCashLedger(conflictLedger,delayed,["p"]).outcomes.length,0);
  check("same-version conflict cannot seed repair",await writeFrom(pr([p,v2,v2Conflict],[{...v2GoodRow,occurred:false}])),[]);
  check("direct ledger adapter cannot select same-version conflict",await writeFrom({predictions:[p,v2,v2Conflict],exposures:[e1,v2Exp],outcomes:[]}),[]);
  check("direct build rejects conflicting generic version instead of double-counting",judge.buildLedger([v2,v2Conflict],[v2Exp],[v2GoodRow]).length,0);
  check("duplicate generic version counts one observation",judge.buildLedger([v2,{...v2}],[v2Exp],[v2GoodRow]).length,1);
  check("identical/equivalent-clock claim retry produces one valid current draw",await writeFrom(pr([p,v2,v2Offset,{...v2}])),[v2.id]);
  check("genuine unrelated claim conflict cannot suppress v2",await writeFrom(pr([p,v2,{...v2,id:"unrelated",claimId:"unrelated"},{...v2,id:"unrelated",claimId:"unrelated",outcome:"contradiction"}])),[v2.id]);
  const after={...v2,madeAt:"2026-12-29T10:00:03Z"};
  check("both future competing versions do not erase historical v1",await writeFrom(pr([p,after,{...after,outcome:"future conflict"}])),[p.id]);
  const later={...v2,id:p.claimId+"@v3",version:3,madeAt:"2026-12-29T09:59:59Z"};
  check("genuine later version supersedes conflicted v2",await writeFrom({predictions:[p,v2,v2Conflict,later],exposures:[e1,v2Exp,{...v2Exp,predictionId:later.id,exposedAt:later.madeAt}],outcomes:[]}),[later.id]);
  check("conflicted predecessor cannot authorize correction of later valid version",await writeFrom({predictions:[p,v2,v2Conflict,later],exposures:[e1,v2Exp,{...v2Exp,predictionId:later.id,exposedAt:later.madeAt}],outcomes:[v2GoodRow]}),[]);
  check("manual outcome writer accepts exact duplicate witness",await nativeIO.recordOutcome(v2.id,true,{}, {read:async()=>({predictions:[v2,{...v2}],exposures:[v2Exp],outcomes:[]})}).then(x=>x.predictionId,()=>null),v2.id);
  check("manual outcome writer cannot bind to contested prediction",await nativeIO.recordOutcome(v2.id,true,{}, {read:async()=>({predictions:[v2,v2Conflict],exposures:[v2Exp],outcomes:[]})}).then(()=>false,()=>true),true);
  // Retained 03ae source, actual persisted projection ahead of admission.
  const conflictingCorrection={...rootCorrection,realized:50,occurred:false};
  const rawOutcomeSet=os=>projected([e1],os);
  const rawAdmitted=os=>api.admissibleCashLedger(rawOutcomeSet(os),rows,["p"]).outcomes;
  const badOrders=[[rootCorrection,conflictingCorrection],[conflictingCorrection,rootCorrection],[rootCorrection,conflictingCorrection,rootCorrection]];
  for (let i=0;i<badOrders.length;i++) {
    const raw=rawOutcomeSet([wrong,...badOrders[i]]);
    check("persisted same-key correction conflict "+i+" retains both distinct witnesses",raw.outcomes.length,3);
    check("persisted same-key correction conflict "+i+" cannot calibrate",judge.calibrate(judge.buildLedger(raw.predictions,raw.exposures,api.admissibleCashLedger(raw,rows,["p"]).outcomes)),[]);
    check("persisted same-key correction conflict "+i+" cannot start second recovery",await writeFrom(raw),[]);
  }
  for (const [kind,bad] of [["cause",{...rootCorrection,observedCauses:["EXECUTION_BEHAVIOR"]}],["clock",{...rootCorrection,observedAt:appended}],["boolean",{...rootCorrection,occurred:false}]]) {
    check("persisted correction conflict "+kind+" holds actual admission",rawAdmitted([wrong,rootCorrection,bad]).length,0);
  }
  check("valid exact ordinary source independently wins contested correction",rawAdmitted([wrong,rootCorrection,conflictingCorrection,root]).map(x=>x.evidence),[root.evidence]);
  check("identical persisted correction retry retains one correct source",rawAdmitted([wrong,rootCorrection,{...rootCorrection}]).map(x=>x.evidence),[rootCorrection.evidence]);
  const eqCorrection={...rootCorrection,observedAt:"2026-12-29T05:00:00-05:00",observedCauses:[]};
  check("equivalent instant correction retained independent of event order",rawAdmitted([wrong,eqCorrection,rootCorrection]).map(x=>x.evidence),[rootCorrection.evidence]);
  const gen={...root,evidence:"generic:source-A"};
  const genBad={...gen,occurred:false,realized:50};
  const genOther={...gen,evidence:"generic:source-B"};
  const gotDraws=xs=>judge.buildLedger([p],[e1],xs).filter(x=>x.outcome).map(x=>x.outcome.evidence);
  check("direct generic join identical retry once",gotDraws([gen,{...gen}]),[gen.evidence]);
  check("direct generic join conflict holds only the contested evidence",gotDraws([gen,genBad,genOther]),[genOther.evidence]);
  check("direct generic reverse conflict holds only the contested evidence",gotDraws([genBad,gen,genOther]),[genOther.evidence]);
  const genericRaw=rawOutcomeSet([gen,genBad,genOther]);
  check("native raw generic conflicting witness retained",genericRaw.outcomes.length,3);
  check("native persisted generic conflict excluded from admitted learning rows",api.admissibleCashLedger(genericRaw,rows,["p"]).outcomes.map(x=>x.evidence),[genOther.evidence]);
  check("raw generic competition cannot contribute false observation count",judge.calibrate(judge.buildLedger(genericRaw.predictions,genericRaw.exposures,genericRaw.outcomes))[0]?.n,1);
  check("duplicate writer refused with held generic competition",await nativeIO.recordOutcome(p.id,true,{}, {read:async()=>genericRaw,evidence:gen.evidence}).then(()=>false,()=>true),true);
  // Exact 03ae sealed first receipt, controlled sub-millisecond timing adversaries.
  const microFuture={...q2,madeAt:"2026-12-29T10:00:00.000001Z"};
  check("sub-ms revision after sealed cutoff cannot receive prior draw",(await api.recordCashOutcomes("p",delayed,{read:async()=>({predictions:[p,microFuture],exposures:[exposure,{...q2exp,exposedAt:microFuture.madeAt}],outcomes:[]})})).map(o=>o.predictionId),[p.id]);
  check("sub-ms exposure after sealed cutoff cannot authorize old draw",(await api.recordCashOutcomes("p",delayed,{read:async()=>({...earlyLedger,exposures:[{...exposure,exposedAt:microFuture.madeAt}]})})).length,0);
  const microPrediction={...p,madeAt:"2026-12-29T09:00:00.000001Z"};
  check("sub-ms exposure before forecast issue cannot support draw",(await api.recordCashOutcomes("p",delayed,{read:async()=>({predictions:[microPrediction],exposures:[exposure],outcomes:[]})})).length,0);
  check("sub-ms conflicting exposure immutable witnesses held",(await api.recordCashOutcomes("p",delayed,{read:async()=>({...earlyLedger,exposures:[e1,{...e1,exposedAt:microPrediction.madeAt}]})})).length,0);
  const microRow={...originalDraw,observedAt:"2026-12-29T10:00:02.000001Z"};
  check("sub-ms incorrect append witness held despite identical millisecond",api.admissibleCashLedger({...priorLedger,outcomes:[microRow]},delayed,["p"]).outcomes.length,0);
  const malformedCutoff=delayed.map(o=>({...o,basis:JSON.stringify({...JSON.parse(o.basis),asOf:"2026-12-29T10:00:00"})}));
  check("timezone-naive sealed cutoff cannot name an actual instant",api.realizedDealsFrom(malformedCutoff),[]);
  const exactLateCause={...lateFailure,createdAt:microFuture.madeAt};
  check("sub-ms failure reason after cutoff not attributed to prior result",api.dealSignals("o",[...delayed,exactLateCause],api.realizedDealsFrom(delayed)[0]),{});
  return {classification:"controlled diagnostic; extracted actual source bodies, stub ledger I/O, not native integration or market outcome",passed:cases.filter(c=>c.pass).length,total:cases.length,cases};
}
module.exports={replay};
if(require.main===module){const [l,q,r,fc]=process.argv.slice(2);replay(fs.readFileSync(l,"utf8"),fs.readFileSync(q,"utf8"),JSON.parse(fs.readFileSync(r,"utf8")),x=>crypto.createHash("sha256").update(JSON.stringify(x)).digest("hex"),fs.readFileSync(fc,"utf8")).then(x=>{console.log(JSON.stringify(x,null,2));if(x.passed!==x.total)process.exitCode=1;});}
