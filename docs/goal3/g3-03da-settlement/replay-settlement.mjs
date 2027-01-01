import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const src = resolve(process.argv[2] ?? '.');
const pins = {'portfolio.before.ts':'53b30afc7c10d6f31178caba7f515250792896a2','portfolio.after.ts':'5962c0833bf6816dbc710c9601829b6210e5e8e6','graph.ts':'f69fd0e6b06136d0401d047947072bd8dafe844d','paymentTiming.native.ts':'65be46ec8bbcc37ed42982f67ce260f04fbe26c5','paymentTiming.g2final.ts':'c4488e04f500e30ac70cd78df627a87f28ca3869','paymentNature.ts':'b9cf9aa9438e573d3c0181222b14839a1bef033a'};
const source = {};
for(const [name,pin] of Object.entries(pins)){
 const b=readFileSync(join(src,name));
 const sha=createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
 if(sha!==pin)throw new Error(name+' unexpected blob '+sha);
 source[name]=b.toString('utf8');
}
const between=(s,a,b)=>{const l=s.indexOf(a),r=s.indexOf(b,l+1); if(l<0||r<=l)throw Error('slice boundary '+a);return s.slice(l,r)};
const tmp=mkdtempSync(join(tmpdir(),'g3-settlement-replay-'));
mkdirSync(join(tmp,'server/services/cash'),{recursive:true});
mkdirSync(join(tmp,'server/domain'),{recursive:true});
copyFileSync(join(src,'paymentNature.ts'),join(tmp,'server/domain/paymentNature.ts'));
for(const k of ['native','g2final'])copyFileSync(join(src,'paymentTiming.'+k+'.ts'),join(tmp,'server/services/cash/paymentTiming.'+k+'.ts'));
writeFileSync(join(tmp,'figures.ts'),between(source['graph.ts'],'export const FIGURE_STATUSES =','/**\n * The lowest value an unknown input'));
const variants={};
for(const helper of ['native','g2final'])for(const portfolio of ['before','after']){
 const name=helper+'-'+portfolio,p=source['portfolio.'+portfolio+'.ts'], mod=join(tmp,name+'.ts');
 writeFileSync(mod,"import { AFTER_DELIVERY_TERMS, PREPAID_TERMS, modelledTiming } from './server/services/cash/paymentTiming."+helper+".ts';\nimport { derive, makeFigure, unknownFigure } from './figures.ts';\n"+between(p,'const stated = (value:','/** A stated list')+between(p,'const DAY_MS =','interface BuiltGraph'));
 variants[name]=(await import(pathToFileURL(mod))).settlementOf;
}
const {makeFigure}=await import(pathToFileURL(join(tmp,'figures.ts')));
const price=makeFigure({meaning:'fixture price',unit:'cents',value:10000,status:'EVIDENCED',source:'controlled terms test'}).figure;
const helper=(terms,extra={})=>({opportunity:{id:'controlled',title:'controlled service',createdAt:'2026-12-01T00:00:00Z',deadline:'2026-12-11T00:00:00Z',paymentTerms:terms,acceptanceCondition:extra.acceptance??null},daysToCash:{value:extra.days??null,provenance:'EVIDENCE'},competitiveAward:extra.award??false});
const unknown=[null,null,'UNKNOWN',null], full=['2026-12-01',null,'EVIDENCED',10000], after=['2026-12-11',null,'MODELED',0], net30=['2026-12-11','2027-01-10','MODELED',0];
const cases=[
 ...['no payment in advance','no payment upfront','no money up front','no fee upfront','no 100% prepayment required','no 50% deposit required','not required to prepay','customers are not required to pay upfront','prepayment not mandatory','prepayment is never required'].map(terms=>({terms,expected:unknown,group:'negated'})),
 ...['prepaid','paid in full at checkout','100% prepaid','paid in advance'].map(terms=>({terms,expected:full,group:'whole'})),
 ...['net 30','no fees upfront; net 30'].map(terms=>({terms,expected:net30,group:'arrears'})),
 ...['due on receipt','on delivery','no payment in advance; on delivery'].map(terms=>({terms,expected:after,group:'arrears'})),
 {terms:'prepaid',extra:{award:true},expected:after,group:'award'},
 {terms:'net 30',extra:{award:true},expected:net30,group:'award'},
 {terms:null,extra:{award:true},expected:after,group:'award'},
 {terms:null,extra:{acceptance:'delivery accepted'},expected:unknown,group:'acceptance'},
 {terms:'no money up front',extra:{acceptance:'delivery accepted'},expected:unknown,group:'acceptance'},
 ...['50% deposit and balance on delivery','25% up front','retainer required','50% upfront, balance net 30','deposit required, balance upon acceptance'].map(terms=>({terms,expected:unknown,group:'partial'})),
 {terms:'50% deposit and balance net 30',extra:{days:40},expected:[null,'2027-01-10','UNKNOWN',null],group:'partial-modeled-collection'},
 {terms:'net 30',extra:{days:40},expected:net30,group:'known-collection'},
 {terms:null,expected:unknown,group:'unknown'},
];
const counts=Object.fromEntries(Object.keys(variants).map(k=>[k,0])),group={};
for(const item of cases){
 const observations={};
 for(const [k,fn] of Object.entries(variants)){
   const o=fn(helper(item.terms,item.extra),price);
   const actual=[o.invoicedAt,o.collectedAt,o.heldAgainstCents.status,o.heldAgainstCents.value];
   const pass=JSON.stringify(actual)===JSON.stringify(item.expected);
   if(pass){counts[k]++; (group[item.group]??={})[k]=((group[item.group]??={})[k]??0)+1}
   observations[k]={actual,pass};
 }
 console.log(JSON.stringify({...item,observations}));
}
console.log(JSON.stringify({classification:'controlled exact source-slice settlementOf + exact graph figures + full helper; not whole-app Vitest/no actual receipt',node:process.version,total:cases.length,counts,group,pins}));
if(counts['g2final-after']!==cases.length)process.exitCode=1;
