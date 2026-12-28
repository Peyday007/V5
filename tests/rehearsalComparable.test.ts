/**
 * Research-to-plan rehearsal, reasoning variant (owner's brief, 2026-11-29): the feasible arrangement's direct demand
 * record is withdrawn from the outside world — nobody published this buyer's funnel — and comparable populations'
 * sized funnels stand in. The conversion must come through the quantitative engine's transfer rules (material
 * dimensions, the per-difference discount, the comparable spread floor, the published-rate selection) and the forecast
 * must compute its own probability from that uncertainty. The control: comparables of a different mechanism are refused
 * by the same rules, and the conversion stays a specific research gap.
 */
import { describe, expect, it } from 'vitest';
import { buildWorld, feasibleLibrary, json, record, relabel, route, search, setupRehearsal, type Candidate } from './fixtures/rehearsal.ts';

setupRehearsal('comparable');

/** The feasible arrangement with no direct funnel record anywhere in the outside world. */
function target(): Candidate {
  return {
    key: 'audit', defect: 'none; its direct demand record does not exist',
    route: route({ title: 'Synthetic: compliance audit pack for test-world clinic operators', industry: 'test-world clinics', payer: 'Test-world clinic operators', offer: 'A compliance audit pack', price: 1250, fulfiller: 'Synthetic audit studio' }),
    library: { ...feasibleLibrary(), conversionRates: null },
  };
}

/** A comparable population: the same mechanism of sale to another kind of buyer, with its own sized funnel. Nobody delivers it, so it is never a plan itself. */
function comparable(key: string, industry: string, replied: number, bought: number, mechanism = 'CAPABILITY_ARBITRAGE'): Candidate {
  const lib = relabel(feasibleLibrary(), 'test-world clinic operators', `test-world ${industry}`, 'compliance audit pack', `${industry} compliance pack`);
  return {
    key, defect: 'comparable population only: no provider delivers it',
    route: route({ title: `Synthetic: compliance pack for test-world ${industry}`, industry: `test-world ${industry}`, payer: `Test-world ${industry}`, offer: `A ${industry} compliance pack`, price: 1250, fulfiller: `Synthetic ${industry} studio`, mechanism }),
    library: {
      ...lib,
      conversionRates: `${replied.toLocaleString('en-US')} out of 100,000 contacted test-world ${industry} replied to the compliance-pack email. ${bought.toLocaleString('en-US')} out of ${replied.toLocaleString('en-US')} leads bought the pack; the purchase denominator is the ${replied.toLocaleString('en-US')} leads who answered.`,
      fulfillment: null, deliveryCapacity: null,
    },
  };
}

describe('rehearsal: comparable evidence through the transfer rules', () => {
  it('with no direct funnel, justified comparable populations carry the conversion, and the plan qualifies on the uncertainty they leave', async () => {
    // This case exercises evidence transfer through a clearly feasible schedule.
    // Leave room above the acceptance boundary for the seeded draws over distinct evidence identities.
    const w = await buildWorld([target(), comparable('dentists', 'dentists', 14_000, 6_400), comparable('opticians', 'opticians', 11_000, 4_900), comparable('physios', 'physios', 13_000, 6_100)]);
    const s = await search(w);
    const audit = w.ids.get('audit')!;
    // The direct question was asked and honestly reported unanswered; nothing was filled in.
    expect(w.research.some((r) => r.candidate === 'audit' && r.field === 'conversionRates' && r.outcome.startsWith('UNANSWERED'))).toBe(true);
    expect(s.accepted).not.toBeNull();
    expect(s.accepted!.opportunityId).toBe(audit);
    const inputs = ((s.accepted!.legs as { inputs: { f: string; tier: string; trace: string[]; p10: number; p50: number; p90: number }[] }[])[0]!.inputs);
    for (const f of ['respond', 'close']) {
      const one = inputs.find((x) => x.f === f)!;
      expect(one.tier).toBe('COMPARABLE');
      expect(one.trace.join(' ')).toMatch(/COMPARABLE: 3 independent observation/);
      expect(one.trace.join(' ')).toMatch(/published-rate selection/);
    }
    expect(s.accepted!.lowerBound!).toBeGreaterThanOrEqual(0.9);
    record('Reasoning: comparable evidence replaces direct demand', true, { research: w.research.filter((r) => r.field === 'conversionRates'), demandInputs: inputs, accepted: { revisionId: s.accepted!.revisionId, digest: s.accepted!.digest, lowerBound: s.accepted!.lowerBound, arithmetic: s.accepted!.arithmetic, legs: s.accepted!.legs }, attempts: s.attempts.map((a) => ({ candidate: a.candidate, status: a.status, lowerBound: a.lowerBound, gaps: a.gaps, problems: a.problems })) });
  }, 1_500_000);

  it('control: comparables of another mechanism do not transfer, and the conversion stays a specific research gap', async () => {
    const w = await buildWorld([target(), comparable('dentists', 'dentists', 12_000, 5_500, 'RESALE_OR_ASSET'), comparable('opticians', 'opticians', 9_000, 4_000, 'RESALE_OR_ASSET'), comparable('physios', 'physios', 11_000, 5_200, 'RESALE_OR_ASSET')]);
    const s = await search(w);
    const audit = w.ids.get('audit')!;
    expect(s.accepted).toBeNull();
    expect(s.links.get(audit)!.join(' ')).toMatch(/CONVERSION/);
    expect(w.research.some((r) => r.candidate === 'audit' && r.field === 'conversionRates' && r.outcome.startsWith('UNANSWERED'))).toBe(true);
    record('Reasoning control: a different mechanism is not transferred', true, { auditLinks: s.links.get(audit), research: w.research.filter((r) => r.candidate === 'audit' && r.field === 'conversionRates'), attempts: s.attempts.map((a) => ({ candidate: a.candidate, status: a.status, gaps: a.gaps })) });
  }, 1_500_000);
  it('component evidence: delivery, settlement and no-refund records stand in for the joint order record, combined without assuming independence', async () => {
    const one = (definition: string, extra: Record<string, number>) => `Synthetic order record: 999,999 of 1,000,000 orders ${definition}. ${json({ successes: 999_999, trials: 1_000_000, unit: 'ORDER', definition, ...extra })}`;
    const t = target();
    t.library = { ...feasibleLibrary(), executionSuccess: null, executionDelivery: one('DELIVERED_ACCEPTED_ON_TIME', { withinDays: 5 }), executionPayment: one('SETTLED_ON_TIME', { withinDays: 5 }), executionRefund: one('NO_REFUND', { refundDays: 30 }) };
    const w = await buildWorld([t]);
    const s = await search(w);
    const last = s.attempts.at(-1)!;
    const legs = (last.legs ?? []) as { operational: number; sales: number }[];
    // The components were each researched and applied, and the forecast read them as one conservative envelope.
    for (const f of ['executionDelivery', 'executionPayment', 'executionRefund']) expect(w.research.some((r) => r.field === f && r.outcome.startsWith('VERIFIED'))).toBe(true);
    expect(legs.length).toBe(1);
    expect(legs[0]!.operational).toBeGreaterThan(0);
    // Combined by the union bound with no independence assumed, three components bound per-order failure more widely
    // than one joint record of the same size: the schedule's whole-plan bound falls below 90% and it does not qualify.
    expect(last.status).toBe('CANDIDATE_ONLY');
    expect(last.lowerBound!).toBeLessThan(0.9);
    record('Reasoning: component operational evidence', true, { components: ['executionDelivery', 'executionPayment', 'executionRefund'], status: last.status, lowerBound: last.lowerBound, operationalFailureBound: legs[0]!.operational, salesLowerBound: legs[0]!.sales, gaps: last.gaps, revisionId: last.revisionId });
  }, 1_500_000);
});

