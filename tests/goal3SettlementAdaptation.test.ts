import { describe, expect, it } from 'vitest';
import { causalOf, settlementOf } from '../server/services/goals/portfolio.ts';
import { makeFigure } from '../server/services/quant/graph.ts';

// Controlled regression for the joint timing + settlement consumer receiving chain.
// It does not establish a real transaction, cash collection, adoption or effect authority.
const made=makeFigure({meaning:'fixture price',unit:'cents',value:10000,status:'EVIDENCED',source:'controlled terms test'});
if(!made.ok) throw new Error(made.reason);
const price=made.figure;
const helper=(terms: string | null,extra: {acceptance?: string; days?: number; award?: boolean}={})=>({opportunity:{id:'controlled',title:'controlled service',createdAt:'2026-12-01T00:00:00Z',deadline:'2026-12-11T00:00:00Z',paymentTerms:terms,acceptanceCondition:extra.acceptance??null},daysToCash:{value:extra.days??null,provenance:'EVIDENCE'},competitiveAward:extra.award??false} as unknown as Parameters<typeof settlementOf>[0]);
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

describe('payment settlement respects authoritative whole/partial/arrears timing', () => {
  for (const item of cases) {
    it(`${item.group}: ${item.terms ?? 'no terms'} ${JSON.stringify('extra' in item ? item.extra : {})}`, () => {
      const ret=settlementOf(helper(item.terms, 'extra' in item ? item.extra : {}),price);
      expect([ret.invoicedAt,ret.collectedAt,ret.heldAgainstCents.status,ret.heldAgainstCents.value]).toEqual(item.expected);
    });
  }
});

// Full native causal graph test; the question is a conditional authority
// need, never an established payment or permission to contact anyone.
const fixed=(value:number)=>({value,low:value,high:value,provenance:'EVIDENCE' as const,source:null,note:''});
function modeled(terms:string) {
  return {
    ...helper(terms), index:1, tier:'QUALIFIED', repeatable:false,
    price:fixed(100), capital:fixed(40), hours:fixed(1), daysToCash:fixed(10),
    close:fixed(0.25), respond:fixed(0.1), directCost:fixed(40), volume:fixed(1),
    agreed:false, agreedValue:0, agreedDeals:0, fulfilledBy:null,
  } as Parameters<typeof causalOf>[0][number];
}
describe('a full-prepayment what-if is conditional, not existing authority', () => {
  for (const terms of ['no payment upfront', '25% up front']) {
    it('keeps a distinct hypothetical question and UNKNOWN base free cash: '+terms, () => {
      const member=causalOf([modeled(terms)], [], 30)!.members[0]!;
      expect(member.route.freeCents.status).toBe('UNKNOWN');
      expect(member.route.freeCents.value).toBeNull();
      const q=member.whatIf.find(a=>a.id==='controlled:prepaid');
      expect(q).toBeDefined();
      expect(q!.unknowns).toEqual(expect.arrayContaining([expect.objectContaining({sendTo:'authorized action'})]));
    });
  }
  it('does not ask again when whole advance is already stated', () => {
    const member=causalOf([modeled('paid in full at checkout')], [], 30)!.members[0]!;
    expect(member.whatIf.find(a=>a.id==='controlled:prepaid')).toBeUndefined();
  });
});
