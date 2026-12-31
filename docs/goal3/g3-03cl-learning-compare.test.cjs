'use strict';
const fs=require('fs'),{stripTypeScriptTypes}=require('node:module');
const dir=__dirname,mode=process.argv[2]||'after';
const f=fs.readFileSync(dir+'/forecast.'+mode+'.ts','utf8');
const k=fs.readFileSync(dir+'/knowledge.'+mode+'.ts','utf8');
const extract=(s,name)=>{const start=new RegExp('^(?:export )?function '+name+'\\(','m').exec(s);if(!start)throw Error(name);return s.slice(start.index,s.indexOf('\n}\n',start.index)+3).replace(/^export /,'')};
const fc=stripTypeScriptTypes(f,{mode:'strip'}).replace(/^export /gm,'');
const kc=['judgeableAt','correctionRounds'].map(n=>stripTypeScriptTypes(extract(k,n),{mode:'strip'})).join('\n');
const api=new Function(fc+'\n'+kc+'\nreturn {buildLedger,compareAfterCorrection,correctionRounds,judgeableAt}')();
const key='cash:USD:contribution', claim='cash:p:USD:contribution', old='2026-12-29T09:00:00Z',cut='2026-12-29T10:00:01Z', before='2026-12-29T10:00:00Z',delay='2026-12-29T10:00:02Z',now='2026-12-29T10:00:03Z';
const pred=(v,madeAt)=>({id:claim+'@v'+v,claimId:claim,version:v,outcome:'contribution (range 75..125)',horizonDays:null,population:'fixture',data:['fixture'],assumptions:['derived from 4 opportunity row(s)'],probability:.8,comparableKey:key,madeAt});
const a=pred(1,old),b=pred(2,cut),c=pred(3,now);
const exposure=(p,at=p.madeAt)=>({predictionId:p.id,exposedAt:at,atRiskCents:50});
const sample=(p,at,n,occurred,prefix)=>Array.from({length:n},(_,i)=>({predictionId:p.id,observedAt:at,occurred,evidence:'controlled:'+prefix+i}));
const base=sample(a,before,20,false,'before'), late=sample(a,delay,16,true,'late-win').concat(sample(a,delay,4,false,'late-loss')); 
const improved=sample(b,now,16,true,'win').concat(sample(b,now,4,false,'loss'));
const bad=sample(b,now,20,false,'bad');
const ledger=(outcomes,preds=[a,b],exps=preds.map(p=>exposure(p)))=>api.buildLedger(preds,exps,outcomes);
const check=(name,actual,expected)=>({name,actual,expected,pass:JSON.stringify(actual)===JSON.stringify(expected)});
const compare=(outcomes,preds,exps,at=cut)=>api.compareAfterCorrection(ledger(outcomes,preds,exps),key,at);
const tuple=r=>[r.nBefore,r.nAfter,r.verdict];
const diag=base.map(o=>({predictionId:a.id,claimId:claim,version:1,observedAt:o.observedAt,evidence:o.evidence,kind:'SYSTEMATIC',causes:['PARAMETER_ESTIMATE']}));
const correction=[{cause:'PARAMETER_ESTIMATE',owner:'RESEARCH',claimIds:[claim],misses:20}];
const round=(outcomes,preds=[a,b,c])=>api.correctionRounds({ledger:ledger(outcomes,preds),diagnoses:diag,corrections:correction},preds).get(key);
const cases=[
  check('old delayed receipts do not prove correction improvement',tuple(compare([...base,...late])),[20,0,'NO_NEW_OBSERVATIONS']),
  check('actual corrected sample remains improved with delayed prior cohort',tuple(compare([...base,...late,...improved])),[20,20,'IMPROVED']),
  check('late stale cohort cannot dilute actual failed correction',tuple(compare([...base,...late,...bad])),[20,20,'NOT_IMPROVED']),
  check('corrected candidate issued after observation cannot count',tuple(compare([...base,...sample(b,before,20,true,'impossible')])),[20,0,'NO_NEW_OBSERVATIONS']),
  check('known exposure after observation cannot count',tuple(compare([...base,...improved],[a,b],[exposure(a),exposure(b,'2026-12-29T10:00:05Z')])),[20,0,'NO_NEW_OBSERVATIONS']),
  check('actual equivalent offset anchor is identical',tuple(compare([...base,...late,...improved],undefined,undefined,'2026-12-29T05:00:01-05:00')),[20,20,'IMPROVED']),
  check('new forecast but no qualifying outcomes stays pending',round([...base,...late])?.correctedAt,cut),
  check('stale delayed receipts not judgeable as post-correction',api.judgeableAt(ledger([...base,...late]),key,cut),null),
  check('competing revision cannot be correction anchor',round([...base,...late],[a,b,{...b,outcome:'contradiction'},c])?.correctedAt,now),
  check('invalid cutoff does not fabricate improvement',tuple(compare([...base,...improved],undefined,undefined,'unknown')),[0,0,'NO_NEW_OBSERVATIONS']),
  check('20 corrected observations still qualify when input shuffled',tuple(compare([...improved,...base,...late].reverse())),[20,20,'IMPROVED']),
];
console.log(JSON.stringify({mode,passed:cases.filter(x=>x.pass).length,total:cases.length,cases},null,2));if(cases.some(x=>!x.pass))process.exitCode=1;
