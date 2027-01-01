interface ResearchClaim {
  id: string;
  claim: string;
  accepted: boolean;
  sourceUrl: string | null;
  invalidationMetAt?: string | null;
}
declare function restructureAnswerOf(claim: Pick<ResearchClaim, 'id' | 'claim' | 'accepted' | 'sourceUrl' | 'invalidationMetAt'>, mechanism: 'SUPPLIER_TERMS' | 'PREPAYMENT'): unknown;
declare const expect: any;
    const claim = { id: 'c1', claim: 'Suppliers invoice net 60.', accepted: true, sourceUrl: 'https://example.org' };
    expect(restructureAnswerOf(claim, 'SUPPLIER_TERMS')).toMatchObject({ termDays: 60 });
    expect(restructureAnswerOf({ ...claim, accepted: false }, 'SUPPLIER_TERMS')).toEqual({ refused: 'claim is not gated (accepted)' });
    expect(restructureAnswerOf({ ...claim, sourceUrl: null }, 'SUPPLIER_TERMS')).toEqual({ refused: 'claim has no source URL' });
    expect(restructureAnswerOf({ ...claim, claim: 'Buyers are invoiced net 30 after delivery.' }, 'PREPAYMENT')).toMatchObject({ refused: expect.stringMatching(/ARREARS/) });
    expect(restructureAnswerOf({ ...claim, claim: 'Suppliers do not extend terms to new accounts.' }, 'SUPPLIER_TERMS')).toMatchObject({ refused: expect.any(String) });
