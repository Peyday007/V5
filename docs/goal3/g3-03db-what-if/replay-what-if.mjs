import { readFileSync, copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
const src=resolve(process.argv[2]??'.');
const pins={'portfolio.combined.ts':'5962c0833bf6816dbc710c9601829b6210e5e8e6','portfolio.questions.ts':'b3c7f32dbce05b6b314b5e7fe37e3e85e1dd28b8','paymentTiming.g2final.ts':'c4488e04f500e30ac70cd78df627a87f28ca3869','paymentNature.ts':'b9cf9aa9438e573d3c0181222b14839a1bef033a'};
const source={}; for(const [p,sha] of Object.entries(pins)){const b=readFileSync(join(src,p));if(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex')!==sha)throw Error('wrong source '+p);source[p]=b.toString('utf8');}
const tmp=mkdtempSync(join(tmpdir(),'g3-whatif-'));mkdirSync(join(tmp,'server/services/cash'),{recursive:true});mkdirSync(join(tmp,'server/domain'),{recursive:true});copyFileSync(join(src,'paymentTiming.g2final.ts'),join(tmp,'server/services/cash/paymentTiming.ts'));copyFileSync(join(src,'paymentNature.ts'),join(tmp,'server/domain/paymentNature.ts'));
const {modelledTiming}=await import(pathToFileURL(join(tmp,'server/services/cash/paymentTiming.ts')));
const condition=s=>{const x=s.indexOf('  // 1. Prepayment: the payer pays in full before delivery.');const y=s.indexOf('    const unknowns:',x);const text=s.slice(x,y);const m=text.match(/  if \((.*)\) \{/);if(!m)throw Error('condition missing');return m[1];};
const old=new Function('base','return '+condition(source['portfolio.combined.ts']));const fixed=new Function('modelledTiming','one','const currentTiming=modelledTiming(one);return '+condition(source['portfolio.questions.ts']));
const negations=['no payment in advance','no payment upfront','no money up front','no fee upfront','no 100% prepayment required','no 50% deposit required','not required to prepay','customers are not required to pay upfront','prepayment not mandatory','prepayment is never required'];
const cases=[...negations.map(terms=>({terms,want:true})),...['prepaid','paid in full at checkout','100% prepaid','paid in advance'].map(terms=>({terms,want:false})),...['50% deposit and balance on delivery','25% up front','retainer required','50% upfront, balance net 30','deposit required, balance upon acceptance','net 30','on delivery',null].map(terms=>({terms,want:true})),{terms:'prepaid',award:true,want:true},{terms:'net 30',award:true,want:true}];
let red=0,green=0;for(const {terms,award=false,want}of cases){const one={opportunity:{id:'controlled',title:'controlled',paymentTerms:terms},competitiveAward:award};const before=old({terms:terms??''}),after=fixed(modelledTiming,one);red+=before===want;green+=after===want;console.log(JSON.stringify({terms,award,want,before,after,timing:modelledTiming(one).timing,share:modelledTiming(one).share??null}));}
console.log(JSON.stringify({classification:'controlled exact extracted conditional predicate; hypothetical question only, not causal graph or authority',node:process.version,red,green,total:cases.length,pins}));if(green!==cases.length||red>=green)process.exitCode=1;
