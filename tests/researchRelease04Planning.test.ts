/**
 * Research-system release 04, planning side: F-05 (readiness stages), the handoff consumption record, and F-15
 * (alternatives that are only channel variants). Synthetic cases only.
 */
import { describe, expect, it } from 'vitest';
import { readinessStage, unestablishedChainLinks } from '../server/domain/openingReadiness.ts';
import { handedOver, handoffDecisions } from '../server/domain/planningHandoff.ts';
import { compareArrangements, isChannelVariant } from '../server/domain/planningAlternatives.ts';
import { checkRevision, planningContinuationOf, type BrainFacts, type ContinuationFacts } from '../server/domain/sessionPlanning.ts';
import { fixture } from './fixtures/revisionForecast.ts';

const entry = (key: string, kind: string, value: string | null = 'x') => ({ key, kind, value });
const FULL = ['payer', 'offer', 'price', 'fulfillment', 'delivery', 'cashDates'];

describe('F-05: ESTABLISHED, ESTIMATE and UNKNOWN stay distinct, and the stage follows', () => {
  it('every core link established → SUPPORTED', () => {
    const r = readinessStage(FULL.map((k) => entry(k, 'FACT')));
    expect(r).toMatchObject({ stage: 'SUPPORTED', estimates: [], unknowns: [] });
  });

  it('a core link resting on an ESTIMATE is never SUPPORTED: EXPLORATORY, with the estimate listed', () => {
    const r = readinessStage([...FULL.filter((k) => k !== 'price').map((k) => entry(k, 'FACT')), entry('price', 'ESTIMATE')]);
    expect(r.stage).toBe('EXPLORATORY');
    expect(r.estimates).toEqual(['OFFER_AND_PRICE']);
    expect(r.unknowns).toEqual([]);
    expect(r.summary).toMatch(/exploratory planning only/);
    expect(unestablishedChainLinks(r)).toEqual(['OFFER_AND_PRICE']);
  });

  it('a recommendation fact is an estimate, an unanswered field unknown, a recorded decision established', () => {
    const r = readinessStage([entry('payer', 'RECOMMENDATION'), entry('offer', 'DECISION'), entry('price', 'DECISION'), entry('fulfillment', 'EVIDENCE'), entry('delivery', 'EVIDENCE'), entry('cashDates', 'UNKNOWN', null)]);
    expect(r).toMatchObject({ stage: 'EXPLORATORY', estimates: ['PAYER'], unknowns: ['PAYMENT'] });
    expect(unestablishedChainLinks(r)).toEqual(['REACHABLE_BUYER', 'SETTLES_IN_TIME']);
  });

  it('an EXECUTABLE revision may not rest on an EXPLORATORY member\'s estimate without carrying it as missing; a CONDITIONAL one carrying it may', () => {
    const f = fixture();
    const id = f.r.strategy.opportunityIds[0]!;
    const brain: BrainFacts = { admittedOpportunityIds: [id], integrity: [], completed: true, error: null, readiness: { [id]: { stage: 'EXPLORATORY', estimates: ['OFFER_AND_PRICE'], unknowns: [], links: ['OFFER_AND_PRICE'] } } };
    const exec = checkRevision(f.contract, { ...f.r, chain: [{ opportunityId: id, missing: [] }] }, brain, '2026-12-01').filter((p) => p.code === 'EXPLORATORY_OPENING_AS_SUPPORTED');
    expect(exec).toHaveLength(1);
    expect(exec[0]!.detail).toMatch(/OFFER_AND_PRICE/);
    const carried = checkRevision(f.contract, { ...f.r, stance: 'CONDITIONAL', chain: [{ opportunityId: id, missing: ['OFFER_AND_PRICE'] }] }, brain, '2026-12-01').filter((p) => p.code === 'EXPLORATORY_OPENING_AS_SUPPORTED');
    expect(carried).toEqual([]);
    const supported: BrainFacts = { ...brain, readiness: { [id]: { stage: 'SUPPORTED', estimates: [], unknowns: [], links: [] } } };
    expect(checkRevision(f.contract, { ...f.r, chain: [{ opportunityId: id, missing: [] }] }, supported, '2026-12-01').map((p) => p.code)).not.toContain('EXPLORATORY_OPENING_AS_SUPPORTED');
  });
});

describe('handoff consumption: planning records a decision on each opening research handed over', () => {
  const handed = handedOver([
    { at: '2026-12-01T10:00:00Z', ready: ['cop_a', 'cop_b'] },
    { at: '2026-12-01T09:00:00Z', ready: ['cop_a'] },
    { at: '2026-12-01T11:00:00Z', ready: ['cop_c', 'cop_d'] },
  ]);
  const current = {
    revisionId: 'rev_1',
    strategy: { title: 'Audit service for clinics', opportunityIds: ['cop_a'], why: 'the only route with an established payer' },
    chain: [{ opportunityId: 'cop_a', missing: [] }, { opportunityId: 'cop_b', missing: ['CONVERSION'] }],
    excluded: [{ opportunityId: 'cop_c', why: 'falls in the owner exclusion FREELANCE_BIDDING' }],
  };

  it('reads each handed-over opening once, at its first handoff, and decides ADOPTED / REJECTED / UNCHANGED_JUSTIFIED / DEFERRED with a reason', () => {
    expect(handed.find((h) => h.opportunityId === 'cop_a')!.at).toBe('2026-12-01T09:00:00Z');
    const d = handoffDecisions({ handed, current, ruledOut: new Map(), recorded: [] });
    expect(Object.fromEntries(d.map((x) => [x.opportunityId, x.decision]))).toEqual({ cop_a: 'ADOPTED', cop_b: 'UNCHANGED_JUSTIFIED', cop_c: 'REJECTED', cop_d: 'DEFERRED' });
    for (const x of d) expect(x.reason.length).toBeGreaterThan(10);
    expect(d.find((x) => x.opportunityId === 'cop_b')!.reason).toMatch(/lacks CONVERSION/);
  });

  it('is idempotent: an unchanged decision is not recorded again, a changed one is', () => {
    const first = handoffDecisions({ handed, current, ruledOut: new Map(), recorded: [] });
    expect(handoffDecisions({ handed, current, ruledOut: new Map(), recorded: first })).toEqual([]);
    const next = { ...current, revisionId: 'rev_2', strategy: { ...current.strategy, opportunityIds: ['cop_d'] }, chain: [...current.chain, { opportunityId: 'cop_d', missing: [] }] };
    const changed = handoffDecisions({ handed, current: next, ruledOut: new Map(), recorded: first });
    expect(changed.find((x) => x.opportunityId === 'cop_d')?.decision).toBe('ADOPTED');
  });

  it('with no revision yet every handed-over opening is DEFERRED, and Brain\'s own exclusion is a rejection', () => {
    const d = handoffDecisions({ handed, current: null, ruledOut: new Map([['cop_b', 'no payer']]), recorded: [] });
    expect(d.find((x) => x.opportunityId === 'cop_a')?.decision).toBe('DEFERRED');
    expect(d.find((x) => x.opportunityId === 'cop_b')).toMatchObject({ decision: 'REJECTED', reason: expect.stringMatching(/no payer/) });
  });
});

describe('F-15: channel variants alone do not stand in for comparing arrangements', () => {
  const openings = [
    { opportunityId: 'cop_main', title: 'Website accessibility audit for dental clinics', mechanism: 'PRODUCTIZED_SERVICE', offer: 'accessibility audit report' },
    { opportunityId: 'cop_resale', title: 'Refurbished dental chair resale', mechanism: 'RESALE_OR_ASSET', offer: 'used dental chairs' },
  ];
  const strategy = { title: 'Website accessibility audit for dental clinics via cold email', why: 'w', opportunityIds: ['cop_main'] };

  it('reads "the same offer through another channel" as a channel variant, and a different arrangement as not', () => {
    expect(isChannelVariant('Website accessibility audit for dental clinics via LinkedIn outreach', strategy.title)).toBe(true);
    expect(isChannelVariant('Same offer through Upwork', strategy.title)).toBe(true);
    expect(isChannelVariant('Refurbished dental chair resale to new practices', strategy.title)).toBe(false);
  });

  it('only channel variants beside an uncompared opening of another arrangement → CHANNEL_VARIANTS_ONLY naming it', () => {
    const c = compareArrangements({ strategy, alternatives: [{ title: 'Website accessibility audit for dental clinics via LinkedIn', why: 'slower' }], openings });
    expect(c.status).toBe('CHANNEL_VARIANTS_ONLY');
    expect(c.candidates.map((x) => x.opportunityId)).toEqual(['cop_resale']);
  });

  it('an alternative naming the other arrangement, an exclusion with a reason, or a reasoned none-relevant comparison each count as compared', () => {
    expect(compareArrangements({ strategy, alternatives: [{ title: 'cop_resale: dental chair resale', why: 'capital-heavy' }], openings }).status).toBe('COMPARED');
    expect(compareArrangements({ strategy, alternatives: [{ title: 'Same offer via LinkedIn', why: 'x' }], excluded: [{ opportunityId: 'cop_resale', why: 'needs $8,000 of inventory, over the cap' }], openings }).status).toBe('COMPARED');
    const alone = [openings[0]!];
    expect(compareArrangements({ strategy, alternatives: [{ title: 'Same offer via LinkedIn', why: 'x' }], openings: alone }).status).toBe('NO_ARRANGEMENT_COMPARED');
    expect(compareArrangements({ strategy, alternatives: [{ title: 'No other arrangement is relevant', why: 'every other mechanism needs owner physical work or capital over the cap' }], openings: alone }).status).toBe('COMPARED');
    expect(compareArrangements({ strategy, alternatives: [], openings }).status).toBe('NO_ALTERNATIVES');
  });

  it('the continuation asks once to compare a different arrangement, and does not repeat the attempt on unchanged inputs', () => {
    const facts: ContinuationFacts = {
      stopPoint: 'a published CONDITIONAL revision that does not satisfy the goal (an experiment)', revisionId: 'rev_1', openings: [], alternatives: [{ title: 'Same offer via LinkedIn', why: 'slower' }], questions: [], pending: [], authority: null, stale: null, attempts: [], stopReviews: [],
      arrangements: { status: 'CHANNEL_VARIANTS_ONLY', channelVariants: ['Same offer via LinkedIn'], candidates: [{ opportunityId: 'cop_resale', title: 'Refurbished dental chair resale', mechanism: 'RESALE_OR_ASSET' }], reason: 'r' },
    };
    const c = planningContinuationOf(facts);
    const a = c.actions.find((x) => x.kind === 'COMPARE_ARRANGEMENT');
    expect(a).toMatchObject({ state: 'READY' });
    expect(c.status).toBe('ACTIVE');
    const again = planningContinuationOf({ ...facts, attempts: [{ key: a!.key, ref: 'item_1', terminal: true, outcome: 'COMPLETED' }] });
    expect(again.actions.find((x) => x.kind === 'COMPARE_ARRANGEMENT')?.state).toBe('EXHAUSTED');
    expect(planningContinuationOf({ ...facts, arrangements: { ...facts.arrangements!, status: 'COMPARED', candidates: [] } }).actions.some((x) => x.kind === 'COMPARE_ARRANGEMENT')).toBe(false);
  });
});
