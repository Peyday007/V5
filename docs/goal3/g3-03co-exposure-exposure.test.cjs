'use strict';
const fs = require('node:fs');
const {stripTypeScriptTypes} = require('node:module');
const {pathToFileURL} = require('node:url');
const path = require('node:path');
(async () => {
  const dir = path.resolve(__dirname, process.argv[2] || 'before', 'server/services/quant');
  const forecast = await import(pathToFileURL(path.join(dir, 'forecast.ts')));
  const source = fs.readFileSync(path.join(dir,'ledger.ts'),'utf8');
  const f = (name) => {
    const m = new RegExp('^(?:export )?function '+name+'\\(','m').exec(source);
    if (!m) throw Error(name);
    return source.slice(m.index, source.indexOf('\n}\n',m.index)+3).replace(/^export /,'');
  };
  const reader = new Function('f', 'const {forecastInstant,samePrediction,outcomeKey,sameOutcome,sameExposure}=f;\n' + stripTypeScriptTypes(f('uniqueExposures')+'\n'+f('ledgerFromRows'),{mode:'strip'}) + '\nreturn ledgerFromRows;')(forecast);
  const p = {id:'native:account@v1',claimId:'native:account',version:1,outcome:'buyer result',horizonDays:10,population:'controlled scope',data:['controlled'],assumptions:[],probability:.8,comparableKey:'cohort',madeAt:'2026-12-01T09:00:00Z'};
  const exp = {predictionId:p.id,exposedAt:p.madeAt,atRiskCents:10};
  const out = {predictionId:p.id,observedAt:'2026-12-01T10:00:00Z',occurred:false,evidence:'controlled-receipt',observedCauses:['EXECUTION_BEHAVIOR']};
  const p2 = {...p,id:'native:account@v2',version:2,madeAt:'2026-12-02T09:00:00Z'};
  const ex2 = {...exp,predictionId:p2.id,exposedAt:p2.madeAt};
  const o2 = {...out,predictionId:p2.id,observedAt:'2026-12-02T10:00:00Z'};
  const wrap = (ledger,row) => ({measures:JSON.stringify({ledger,row})});
  const parsed = (ps,es,os)=>reader([...ps.map(x=>wrap('PREDICTION',x)),...es.map(x=>wrap('EXPOSURE',x)),...os.map(x=>wrap('OUTCOME',x))]);
  const build = (ps,es,os,raw=false) => {if(raw){const l=parsed(ps,es,os);return forecast.buildLedger(l.predictions,l.exposures,l.outcomes)} return forecast.buildLedger(ps,es,os)};
  const cases=[];
  const check=(name,actual,expected)=>cases.push({name,actual,expected,pass:JSON.stringify(actual)===JSON.stringify(expected)});
  const calibration=(ledger)=>forecast.calibrate(ledger).map(x=>[x.n,x.verdict]);
  const count=(ledger)=>ledger.filter(x=>x.outcome!==null).length;
  const outcomes = Array.from({length:20},(_,i)=>({...out,evidence:'base'+i}));
  const outcomes2 = Array.from({length:20},(_,i)=>({...o2,evidence:'new'+i,occurred:i<16}));
  const invalid = [
    ['competing clock witnesses',[exp,{...exp,exposedAt:'2026-12-01T09:30:00Z'}],outcomes],
    ['competing risk witnesses',[exp,{...exp,atRiskCents:99}],outcomes],
    ['third duplicate cannot revive',[exp,{...exp,atRiskCents:99},exp],outcomes],
    ['unreadable exposure clock',[{...exp,exposedAt:'unknown'}],outcomes],
    ['naive exposure clock',[{...exp,exposedAt:'2026-12-01T09:00:00'}],outcomes],
    ['malformed exposure amount',[{...exp,atRiskCents:'10'}],outcomes],
    ['pre-issue exposure',[{...exp,exposedAt:'2026-12-01T08:59:59.999999Z'}],outcomes],
    ['post-result exposure',[{...exp,exposedAt:'2026-12-01T10:00:00.000001Z'}],outcomes],
    ['pre-issue observations without exposure',[],outcomes.map(o=>({...o,observedAt:'2026-12-01T08:59:59.999999Z'}))]
  ];
  for(const raw of [false,true]) {
    const label=raw?'parsed':'direct';
    for(const [name,es,os] of invalid) {
      let l=build([p],es,os,raw);
      check(label+' '+name+' suppresses calibration and resolved draws',[count(l),calibration(l)],[0,[]]);
    }
    check(label+' positive single exposure',[count(build([p],[exp],outcomes,raw)),calibration(build([p],[exp],outcomes,raw))],[20,[[20,'MISCALIBRATED']]]);
    check(label+' legitimate legacy no exposure remains admitted',count(build([p],[],outcomes,raw)),20);
    const offset = {...exp,exposedAt:'2026-12-01T04:00:00-05:00'};
    check(label+' valid offset-equivalent retries',count(build([p],[exp,offset,exp],outcomes,raw)),20);
    check(label+' unrelated conflict must not suppress scope',count(build([p],[exp,{...exp,predictionId:'foreign'}, {...exp,predictionId:'foreign',atRiskCents:14}],outcomes,raw)),20);
    check(label+' disputed newer exposure cannot imply improvement',forecast.compareAfterCorrection(build([p,p2],[exp,ex2,{...ex2,atRiskCents:11}],[...outcomes,...outcomes2],raw),p.comparableKey,p2.madeAt).verdict,'NO_NEW_OBSERVATIONS');
    check(label+' valid later cohort remains improved',forecast.compareAfterCorrection(build([p,p2],[exp,ex2],[...outcomes,...outcomes2],raw),p.comparableKey,p2.madeAt).verdict,'IMPROVED');
    check(label+' preissue observation among good ones does not suppress good receipts',count(build([p],[exp],[outcomes[0],{...outcomes[1],observedAt:'2026-12-01T08:59:59Z'}],raw)),1);
  }
  check('raw retains conflicting witnesses and historical outcomes',[parsed([p],[exp,{...exp,atRiskCents:99},exp],outcomes).exposures.length,parsed([p],[exp,{...exp,atRiskCents:99},exp],outcomes).outcomes.length],[2,20]);
  check('raw valid offset-equivalent retries deduplicate',parsed([p],[exp,{...exp,exposedAt:'2026-12-01T04:00:00-05:00'},exp],outcomes).exposures.length,1);
  const result={classification:'controlled diagnostic exact native forecast module and extracted native ledger parser, no market or independent review proof',passed:cases.filter(x=>x.pass).length,total:cases.length,cases};
  console.log(JSON.stringify(result,null,2));process.exitCode=result.passed===result.total?0:1;
})().catch(e=>{console.error(e);process.exitCode=2});
