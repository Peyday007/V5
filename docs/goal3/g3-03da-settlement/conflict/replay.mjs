import {restructureEvidenceOf} from './producer.ts';
import {evidencedRestructuring as before} from './consumer-before.ts';
import {evidencedRestructuring as after} from './consumer-after.ts';
import {modelledTiming} from './server/services/cash/paymentTiming.ts';
const seed=(mech,claim,id)=>({claim:{id,claim,accepted:true,sourceUrl:'https://example.invalid/controlled'},idea:{title:`Causal unknown: whether "controlled" can be restructured within the goal's limit: ${mech}`,statement:`For causal graph goal:g:opening:o, establish from sourced evidence: controlled`}});
const entries=[seed('prepayment','100% prepaid','old'),seed('supplier terms','net 30','supplier')];
const prep=(await restructureEvidenceOf('p','g',{claimsAnsweringScope:async()=>[entries[0]]})).get('o');
const both=(await restructureEvidenceOf('p','g',{claimsAnsweringScope:async()=>entries})).get('o');
console.log(JSON.stringify({controlledProducer:prep,both}));
const negations=['no payment in advance','no payment upfront','no money up front','no fee upfront','no 100% prepayment required','no 50% deposit required','not required to prepay','customers are not required to pay upfront','prepayment not mandatory','prepayment is never required'];
const cases=[...negations.map(t=>({t,want:null})),{t:null,want:1000},{t:'  ',want:1000},{t:undefined,want:1000},{t:'net 14',want:null},{t:'100% prepaid',want:null},{t:'50% deposit and balance on delivery',want:null},{t:'terms undetermined',want:null},{t:'no payment upfront',want:450,both:true},{t:null,want:1450,both:true}];
let b=0,a=0;
for(const {t,want,both:useBoth} of cases){
const one={opportunity:{id:'o',title:'controlled',paymentTerms:t},competitiveAward:false,price:{low:1000,value:1000},daysToCash:{high:7,value:7},directCost:{value:450,provenance:'EVIDENCE'},restructureEvidence:useBoth?both:prep};
const rb=before(one),ra=after(one);b+=((rb?.offset??null)===want);a+=((ra?.offset??null)===want);
console.log(JSON.stringify({t:t??null,want,kind:modelledTiming(one).timing,before:rb?.offset??null,after:ra?.offset??null}));
}
console.log(JSON.stringify({red:b,green:a,total:cases.length}));process.exitCode=a===cases.length&&b<a?0:1;
