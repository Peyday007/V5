import {restructureEvidenceOf as before} from './producer-before.ts';
import {restructureEvidenceOf as after} from './producer-after.ts';
import {evidencedRestructuring} from './consumer.ts';
const source='https://example.invalid/controlled';
const seed=(mech,claim,id,{accepted=true,sourceUrl=source,opening='o',goal='g',candidateId='q'}={})=>({claim:{id,claim,accepted,sourceUrl,invalidationMetAt:null},idea:{candidateId,title:`Causal unknown: whether "controlled" can be restructured within the goal's limit: ${mech}`,statement:`For causal graph goal:${goal}:opening:${opening}, establish from sourced evidence: controlled`}});
const p=seed('prepayment','100% prepaid','old');
const s=seed('supplier terms','net 30','supplier');
const opening={opportunity:{id:'o',title:'controlled',paymentTerms:null},competitiveAward:false,price:{low:1000,value:1000},daysToCash:{high:7,value:7},directCost:{value:450,provenance:'EVIDENCE'}};
const prepD=['paying up front is not mandatory','prepayment is not necessary','no need to pay upfront','you do not have to pay in advance','no need to prepay','customer does not need to pay up-front',"you don't have to prepay",'payment upfront is not necessary','no need to prepay, net 30','buyers pay on delivery','prepayment is offered only after three orders'];
const supplierD=['net 0','suppliers require full payment upfront','no supplier credit','suppliers do not extend trade credit','net 30 is not offered','net 30 only after 6 orders','Suppliers do not extend terms to new accounts.','net 30 offered only after 6 orders','50% prepaid and balance net 30'];
const c=[];
for(const [i,t] of prepD.entries())c.push({name:'advance-contradiction '+t,entries:[p,s,seed('prepayment',t,'deny-p'+i)],want:450});
for(const [i,t] of supplierD.entries())c.push({name:'supplier-contradiction '+t,entries:[p,s,seed('supplier terms',t,'deny-s'+i)],want:1000});
c.push(
  {name:'both held',entries:[p,s,seed('prepayment','no need to prepay','deny'),seed('supplier terms','net 0','deny2')],want:null},
  {name:'opposite order no last-write-wins',entries:[seed('prepayment','no need to prepay','deny'),p,s],want:450},
  {name:'foreign opening',entries:[p,s,seed('prepayment','no need to prepay','foreign',{opening:'different'})],want:1450},
  {name:'foreign goal',entries:[p,s,seed('prepayment','no need to prepay','foreign',{goal:'other'})],want:1450},
  {name:'ungated adverse',entries:[p,s,seed('prepayment','no need to prepay','ungated',{accepted:false})],want:1450},
  {name:'unsourced adverse',entries:[p,s,seed('supplier terms','no supplier credit','unsourced',{sourceUrl:null})],want:1450},
  {name:'unquantified positive deposit',entries:[p,s,seed('prepayment','deposit','unknown')],want:1450},
  {name:'unrelated negative',entries:[p,s,seed('prepayment','no shipping fee','unrelated')],want:1450},
  {name:'explicit unrelated supplier terms',entries:[p,s,seed('prepayment','suppliers offer net 30','unrelated')],want:1450},
  {name:'explicit unrelated customer terms',entries:[p,s,seed('supplier terms','customers pay upfront','unrelated')],want:1450},
  {name:'supplier credit check negation is not denial',entries:[p,s,seed('supplier terms','net 30, no credit check required','unrelated')],want:1450},
  {name:'supplier credit card negation is not denial',entries:[p,s,seed('supplier terms','net 30, no credit card payments','unrelated')],want:1450},
  {name:'no meaningful terms',entries:[p,s,seed('supplier terms','terms unclear','unknown')],want:1450},
  {name:'unrelated negative with valid advance',entries:[p,s,seed('prepayment','no need to pay shipping, 100% prepaid','unrelated')],want:1450},
  {name:'both prior controls',entries:[p,s],want:1450},
  {name:'new favorable narrower share',entries:[p,s,seed('prepayment','50% deposit','new-positive')],want:950},
  {name:'new favorable narrower supplier term',entries:[p,s,seed('supplier terms','net 3','new-positive')],want:1000},
  {name:'sole buyer denial never promotes',entries:[seed('prepayment','no need to prepay','deny')],want:null}
);
for(const [mech,wrong,right,old,want] of [
 ['prepayment','suppliers require 100% prepaid','buyers pay 100% prepaid',s,1000],
 ['supplier terms','customers receive net 30','suppliers offer net 30',p,450],
 ['prepayment','vendors require 100% deposit','clients pay 100% deposit',s,1000],
 ['supplier terms','buyers receive net 30','vendors offer net 30',p,450],
 ['prepayment','distributors require 100% deposit','buyers pay 100% deposit',s,1000],
 ['supplier terms','clients receive net 30','distributors invoice net 30',p,450],
]) {
 const x=seed(mech,wrong,'opposite');
 c.push({name:wrong,entries:[x],want:null},{name:'both '+wrong,entries:[x,old],want:1450-want},{name:right,entries:[seed(mech,right,'right')],want});
}
for (const [mech,words] of [['supplier terms','customers receive net 30, suppliers unspecified'],['prepayment','suppliers require 100% prepaid, buyers unspecified']]) c.push({name:words,entries:[seed(mech,words,'mixed')],want:null});
// Explicit opposite party names must be classified identically in the adverse and positive paths.
for (const [party,words] of [
 ['distributors','pay on delivery'],
 ['distributors','pay net 30'],
 ['distributors','are not required to prepay'],
 ['suppliers','pay on delivery'],
 ['vendors','pay net 30'],
 ['buyers','pay on delivery'],
 ['customers','pay net 30'],
 ['clients','are not required to prepay'],
]) {
 const text=party+' '+words;
 c.push({name:'adverse role '+text,entries:[p,s,seed('prepayment',text,'wrong-adverse')],want:['buyers','customers','clients'].includes(party)?450:1450});
}
c.push({name:'distributor true adverse supplier credit',entries:[p,s,seed('supplier terms','distributors require full payment upfront','same-adverse')],want:1000});
c.push({name:'distributor adverse wrong-side only',entries:[seed('prepayment','distributors pay on delivery','wrong-adverse')],want:null});
for(const [terms,want] of [
 ['net 30 or net 3',1000],['net 3 or net 30',1000],['30-day terms or terms of 3 days',1000],['terms of 3 days or 30-day terms',1000],
 ['net 30 or net 0',1000],['net 0 or net 30',1000],['net 30 or net 15',1450],['net 15 or net 30',1450],
 ['net 30 or net 7',1450],['net 30 or net 6',1000]
]) {
 const days=Math.min(...terms.match(/\d+/g).map(Number));
 const split=terms.split(' or ').map((word,i)=>seed('supplier terms','suppliers offer '+word,'split'+i));
 c.push({name:'split '+terms,entries:[p,s,...split],want});
 const x=seed('supplier terms','suppliers offer '+terms,'multi');
 const resolved=await after('p','g',{claimsAnsweringScope:async()=>[x]});
 const value=resolved.get('o')?.[0]?.termDays??null;
 if(value!==(days||null))throw Error(terms+' days disagreement');
 c.push({name:terms,entries:[p,x],want},{name:'old '+terms,entries:[s,p,x],want});
}
for(const term of ["Buyers pay a 0% deposit at order.", "Buyers pay 0% deposit at order.", "Customers pay a deposit of 0% at booking.", "Clients pay a 0.00% retainer at signing.", "0 percent deposit at checkout", "The deposit is 0% upfront.", "Buyers pay 0% of the price before delivery.", "A prepayment of 0% is required.", "0% at order", "0% at checkout", "Customers pay 0% on booking.", "0% at signing", 'buyers pay 0% upfront','customers pay 0% deposit.','0% prepaid','0.00% deposit','0 percent deposit','prepayment of 0%','0% upfront','0% paid before delivery','0% prepayment','pay later','payment later','buyers pay later.']) {
 const x=seed('prepayment',term,'new');
 for(const entries of [[p,s,x],[x,s,p],[s,x],[p,x],[p,s,seed('prepayment','100% prepaid or '+term,'joint')]]) {
   c.push({name:term,entries,want:entries.includes(s)?450:null});
 }
 for(const scope of [{accepted:false},{sourceUrl:null},{opening:'other'},{goal:'other'}]) {
   c.push({name:'unrelated '+term,entries:[p,s,seed('prepayment',term,'other',scope)],want:1450});
 }
}
for(const [term,want] of [['0.5% deposit',455],['0% interest with 10% deposit',550],['25% upfront and balance payable later',700],['10% prepaid or 100% prepaid',550],['10.0% prepaid',550],['payment history',1450],['suppliers require 0% deposit',1450],['pay later not offered',1450]]) {
 c.push({name:term,entries:[p,s,seed('prepayment',term,'check')],want});
}
for(const term of ['suppliers require full payment upfront and 0% deposit, net 30','suppliers require 50% prepaid and balance net 30']) {
 c.push({name:term,entries:[p,s,seed('supplier terms',term,'checker')],want:1000});
}
const restricted=[
  'Net 30 terms are offered only to established accounts.',
  'Suppliers offer net 30 subject to credit approval.',
  'Distributors extend 30-day terms on approved credit.',
  'Vendors offer terms of 30 days upon credit approval.',
  'Suppliers offer net-30 to approved accounts only.',
  'Subject to credit approval, suppliers invoice net 30.',
  'Suppliers offer net 30. Credit approval is required.',
  'Suppliers offer net 30 terms only after three orders.',
  'Suppliers extend net 30 with approved credit.',
  'Suppliers offer net 30 terms only for approved accounts.',
];
for(const term of restricted){
 const make=(opts={})=>seed('supplier terms',term,'condition',opts);
 for(const entries of [[make()],[p,make()],[p,s,make()],[make(),s,p],[s,make()],[make(),s]])c.push({name:term,entries,want:entries.includes(p)?1000:null});
 for(const opts of [{accepted:false},{sourceUrl:null},{opening:'other'},{goal:'other'}])c.push({name:'scope '+term,entries:[p,s,make(opts)],want:1450});
}
for(const term of ['Buyers get net 30 subject to credit approval.', 'Net 30, no credit approval required.', 'Net 30, credit approval is not required.', 'Distributors invoice new commercial accounts on net 30 terms.', 'Suppliers offer net 30. Shipping only to Michigan.', 'Net 30, no credit check required.', 'Net 30, discounts only for members.', 'Net 30, credit card required.']) c.push({name:term,entries:[p,s,seed('supplier terms',term,'control')],want:1450});

let red=0,green=0;
for(const {name,entries,want} of c){
  const rb=(await before('p','g',{claimsAnsweringScope:async()=>entries})).get('o');
  const ra=(await after('p','g',{claimsAnsweringScope:async()=>entries})).get('o');
  const b=evidencedRestructuring({...opening,restructureEvidence:rb})?.offset??null;
  const a=evidencedRestructuring({...opening,restructureEvidence:ra})?.offset??null;
  red+=(b===want);green+=(a===want);
  console.log(JSON.stringify({name,want,before:b,after:a,afterClaims:ra?.map(x=>x.claimId)??[],pass:a===want}));
}
console.log(JSON.stringify({red,green,total:c.length}));process.exitCode=green===c.length?0:1;

