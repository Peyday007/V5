'use strict';
const fs=require('fs'),{stripTypeScriptTypes}=require('node:module');
const dir=__dirname,mode=process.argv[2]||'after';
const f=fs.readFileSync(dir+'/forecast.'+mode+'.ts','utf8');
const k=fs.readFileSync(dir+'/knowledge.'+mode+'.ts','utf8');
const extract=(s,name)=>{const start=new RegExp('^(?:export )?function '+name+'\\(','m').exec(s);if(!start)throw Error(name);return s.slice(start.index,s.indexOf('\n}\n',start.index)+3).replace(/^export /,'')};
const fc=stripTypeScriptTypes(f,{mode:'strip'}).replace(/^export /gm,'');
const kc=['judgeableAt','correctionRounds'].map(n=>stripTypeScriptTypes(extract(k,n),{mode:'strip'})).join('\n');
const api=new Function(fc+'\n'+kc+'\nreturn {buildLedger,compareAfterCorrection,correctionRounds,judgeableAt,versionAt,samePrediction,sameOutcome,correctionObservationSide}')();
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
const round=(outcomes,preds=[a,b,c])=>api.correctionRounds({ledger:ledger(outcomes,preds),diagnoses:outcomes.filter(o=>o.predictionId===a.id).map(o=>({predictionId:a.id,claimId:claim,version:1,observedAt:o.observedAt,evidence:o.evidence,kind:'SYSTEMATIC',causes:['PARAMETER_ESTIMATE']})),corrections:correction},preds).get(key);
const justBefore='2026-12-29T10:00:01.0000001Z', preciseCut='2026-12-29T10:00:01.0000002Z', justAfter='2026-12-29T10:00:01.0000003Z';
const preciseOld=pred(2,justBefore), preciseNew=pred(3,preciseCut);
const preciseOut=sample(preciseOld,'2026-12-29T10:00:01.0000004Z',20,true,'precise-old');
const preciseBase=sample(a,justBefore,20,false,'precise-base');
const preciseImproved=sample(preciseNew,justAfter,16,true,'precise-new').concat(sample(preciseNew,justAfter,4,false,'precise-new-loss'));
const malformed=['2026-02-30T10:00:01Z','2026-12-29T10:00:01','2026-12-29T24:00:00Z'];
const cases=[
  check('sub-ms previous forecast must not enter corrected cohort',tuple(compare([...base,...preciseOut],[a,preciseOld,preciseNew],undefined,preciseCut)),[20,0,'NO_NEW_OBSERVATIONS']),
  check('sub-ms observation before correction retained in baseline',tuple(compare([...preciseBase,...preciseImproved],[a,preciseNew],undefined,preciseCut)),[20,20,'IMPROVED']),
  check('sub-ms exposure after observation rejected',tuple(compare([...base,...preciseImproved],[a,preciseNew],[exposure(a),exposure(preciseNew,'2026-12-29T10:00:01.0000004Z')],preciseCut)),[20,0,'NO_NEW_OBSERVATIONS']),
  check('sub-ms later candidate not eligible for earlier sealed read',api.versionAt([a,preciseOld,preciseNew],claim,justBefore)?.id,preciseOld.id),
  check('sub-ms conflicting prediction receipts held',api.samePrediction(preciseNew,{...preciseNew,madeAt:justAfter}),false),
  check('sub-ms equal offset prediction retry',api.samePrediction(preciseNew,{...preciseNew,madeAt:'2026-12-29T05:00:01.000000200-05:00'}),true),
  check('sub-ms conflicting outcome receipts held',api.sameOutcome(preciseImproved[0],{...preciseImproved[0],observedAt:preciseCut}),false),
  check('sub-ms equal offset outcome retry',api.sameOutcome(preciseImproved[0],{...preciseImproved[0],observedAt:'2026-12-29T05:00:01.000000300-05:00'}),true),
  check('sub-ms first subsequent correction round',round(preciseBase,[a,preciseOld,preciseNew])?.correctedAt,preciseCut),
  check('sub-ms judgeable timestamp sorted by actual clock',api.judgeableAt(ledger([...sample(a,'2026-12-29T05:00:01.000000300-05:00',1,false,'latest'),...sample(a,justBefore,19,false,'first')],[a]),key,''),'2026-12-29T05:00:01.000000300-05:00'),
  ...malformed.flatMap(clock=>[
    check('malformed cutoff held '+clock,tuple(compare([...base,...improved],undefined,undefined,clock)),[0,0,'NO_NEW_OBSERVATIONS']),
    check('malformed prediction witness held '+clock,api.samePrediction({...b,madeAt:clock},{...b,madeAt:clock}),false),
    check('malformed outcome witness held '+clock,api.sameOutcome({...improved[0],observedAt:clock},{...improved[0],observedAt:clock}),false),
    check('malformed exposure held '+clock,tuple(compare([...base,...improved],[a,b],[exposure(a),exposure(b,clock)])),[20,0,'NO_NEW_OBSERVATIONS']),
  ]),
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
