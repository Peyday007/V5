import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixture } from './fixtures/revisionForecast.ts';
import { loadRevisionModel } from '../server/services/planning/revisionModel.ts';
import type { CashKnowledge } from '../server/services/quant/knowledge.ts';

afterEach(() => vi.restoreAllMocks());

async function prepare() {
  const f = fixture();
  const records = {
    deliveryCapacity: { orders: 10, withinDays: 5, ownerHoursPerOrder: 0, recurringCostAfterWindowCents: 0, recurringPayer: 'NONE' },
    paymentFees: { basisPoints: 290, fixedCents: 30 },
    executionFixedCosts: { costCents: 10_000, maxContacts: 2000, windowDays: 30 },
    executionSuccess: { successes: 999_999, trials: 1_000_000, definition: 'DELIVERED_ACCEPTED_SETTLED_NO_REFUND', unit: 'ORDER', withinDays: 10, refundDays: 30 },
  };
  const facts = Object.entries(records).map(([field, value]) => ({ id: field, projectId: 'p', opportunityId: 'o', field, kind: 'EVIDENCE', value: JSON.stringify(value), claimId: field, createdAt: '2026-11-20T00:00:00Z', updatedAt: '2026-11-20T00:00:00Z' }));
  const sources = new Map(facts.map((x) => [x.claimId, { sourceUrl: `https://fixture.example/${x.field}`, sourcePublisher: 'fixture publisher', sourceDate: '2026-11-20' }]));
  const knowledge = { projectId: 'p', opportunities: new Map([['o', { ...f.model.legs[0]!.model.opportunity, mechanism: 'SERVICE_FEE', industry: 'dental', priceCents: 100_000 }]]), facts, sources, lessons: [], routeMoney: new Map(), routeScores: new Map(), estimates: new Map(), watermark: 'fixture' } as unknown as CashKnowledge;
  const accepted = facts.map((x) => ({ id: x.claimId, accepted: 1, sourced: 1 }));
  const db = await import('../server/db/database.ts');
  vi.spyOn(db, 'getDb').mockReturnValue({ all: async () => accepted } as never);
  const repo = await import('../server/repos/register.ts');
  vi.spyOn(repo, 'getWorkstream').mockResolvedValue({ id: 'g', intent: 'fixture', projectId: 'p' } as never);
  const target = await import('../server/services/goals/target.ts');
  vi.spyOn(target, 'readTarget').mockResolvedValue({ projectId: 'p', daysLeft: 30, resources: '200 contacts a day' } as never);
  const scenario = await import('../server/services/cash/goalScenario.ts');
  f.model.legs[0]!.model.opportunity = knowledge.opportunities.get('o')!;
  vi.spyOn(scenario, 'composeGoalModel').mockResolvedValue({ considered: [f.model.legs[0]!.model], estimates: [] } as never);
  const stored = await import('../server/services/quant/knowledge.ts');
  vi.spyOn(stored, 'loadCashKnowledge').mockResolvedValue(knowledge);
  const provider = await import('../server/services/cash/providers/instantly.ts');
  vi.spyOn(provider, 'instantlyCapacity').mockResolvedValue({ perDay: 200, accounts: 10 });
  vi.spyOn(provider, 'instantlyMeasuredRates').mockResolvedValue(null);
  const plan = await import('../server/services/goals/plan.ts');
  vi.spyOn(plan, 'missingPermissions').mockResolvedValue([]);
  return { f, facts, sources, accepted };
}

describe('server-owned execution profiles and operational inference', () => {
  it('reads current accepted sources and actually reconstructs operational reliability through the existing quant engine', async () => {
    const { f } = await prepare();
    const read = await loadRevisionModel(f.r, f.contract);
    expect(read.legs[0]!.capacity?.orders).toBe(10);
    expect(read.legs[0]!.fees?.basisPoints).toBe(290);
    expect(read.legs[0]!.executionSuccess?.distributionJustified).toBe(true);
    expect(read.legs[0]!.executionSuccess?.tier).toBe('DIRECT');
    expect(read.legs[0]!.executionSuccess!.sources.length).toBeGreaterThan(0);
    expect(read.contactsPerDay).toBe(200);
  });
  it('rejects a withdrawn source rather than trusting an old EVIDENCE label', async () => {
    const { f, accepted } = await prepare();
    for (const c of accepted) c.accepted = 0;
    const read = await loadRevisionModel(f.r, f.contract);
    expect(read.legs[0]!.capacity).toBeNull();
    expect(read.legs[0]!.executionSuccess?.distributionJustified ?? false).toBe(false);
  });
  it('refuses a withdrawn financial input and changes the review identity when source provenance changes', async () => {
    const { f, sources, accepted } = await prepare();
    const before = await loadRevisionModel(f.r, f.contract);
    sources.get('paymentFees')!.sourceUrl = 'https://fixture.example/new-quote';
    const after = await loadRevisionModel(f.r, f.contract);
    expect(after.identity).not.toBe(before.identity);
    f.model.legs[0]!.model.price.source = { kind: 'CLAIM', ref: 'withdrawn-price' };
    sources.set('withdrawn-price', { sourceUrl: 'https://fixture.example/old-price', sourcePublisher: 'fixture publisher', sourceDate: '2026-11-20' });
    accepted.push({ id: 'withdrawn-price', accepted: 0, sourced: 1 });
    const invalid = await loadRevisionModel(f.r, f.contract);
    expect(invalid.gaps.join(' ')).toMatch(/price rests on a withdrawn/);
  });
  it('rebuilds missing joint evidence from sourced delivery, payment and refund components without assuming independence', async () => {
    const { f, facts, sources, accepted } = await prepare();
    facts.splice(facts.findIndex((x) => x.field === 'executionSuccess'), 1);
    for (const [field, definition, timing] of [
      ['executionDelivery', 'DELIVERED_ACCEPTED_ON_TIME', { withinDays: 10 }],
      ['executionPayment', 'SETTLED_ON_TIME', { withinDays: 10 }],
      ['executionRefund', 'NO_REFUND', { refundDays: 30 }],
    ] as const) {
      facts.push({ ...facts[0]!, id: field, field, claimId: field, value: JSON.stringify({ successes: 999_999, trials: 1_000_000, unit: 'ORDER', definition, ...timing }) });
      sources.set(field, { sourceUrl: `https://fixture.example/${field}`, sourcePublisher: 'fixture publisher', sourceDate: '2026-11-20' });
      accepted.push({ id: field, accepted: 1, sourced: 1 });
    }
    const read = await loadRevisionModel(f.r, f.contract);
    expect(read.legs[0]!.executionSuccess?.tier).toBe('COMPONENT');
    expect(read.legs[0]!.executionSuccess?.distributionJustified).toBe(true);
    expect(read.legs[0]!.executionSuccess!.trace.join(' ')).toMatch(/independence is not assumed/);
    accepted.find((x) => x.id === 'executionPayment')!.accepted = 0;
    const missing = await loadRevisionModel(f.r, f.contract);
    expect(missing.legs[0]!.executionSuccess?.distributionJustified ?? false).toBe(false);
  });
  it('does not accept malformed capacity, expired sources, or a refund/turnaround definition different from the plan', async () => {
    const { f, facts, sources } = await prepare();
    facts.find((x) => x.field === 'deliveryCapacity')!.value = JSON.stringify({ orders: '10' });
    sources.get('paymentFees')!.sourceDate = '2020-01-01';
    facts.find((x) => x.field === 'executionSuccess')!.value = JSON.stringify({ successes: 9999, trials: 10_000, definition: 'DELIVERED_ACCEPTED_SETTLED_NO_REFUND', unit: 'ORDER', withinDays: 100, refundDays: 100 });
    const read = await loadRevisionModel(f.r, f.contract);
    expect(read.legs[0]!.capacity).toBeNull();
    expect(read.legs[0]!.fees).toBeNull();
    expect(read.legs[0]!.executionSuccess?.distributionJustified ?? false).toBe(false);
  });
});
