/**
 * Pure regressions for the defects the research-to-plan rehearsal found (2026-11-30). The rehearsal files
 * (tests/rehearsal*.test.ts) prove each end to end; these pin the rule each fix states, cheaply.
 */
import { describe, expect, it } from 'vitest';

describe('defects the rehearsal found', () => {
  it('a sized published rate of the very population is DIRECT: the selection discount stays, the population does not travel', async () => {
    const { classify } = await import('../server/services/quant/pool.ts');
    const { reconstruct } = await import('../server/services/quant/reconstruct.ts');
    const context = { opportunity: 'o1', mechanism: 'm' };
    const node = { key: 'close', label: 'close', unit: 'share', kind: 'RATE' as const, min: 0, max: 1, context, material: ['mechanism'],
      observations: [{ id: 'f', value: { kind: 'COUNT' as const, successes: 5_000, trials: 10_000 }, context, lineage: ['f'], published: true, source: { kind: 'URL' as const, ref: 'https://synthetic.example/f' } }] };
    const sorted = classify(node, new Date());
    expect(sorted.direct).toHaveLength(1);
    expect(sorted.direct[0]!.adjusted.join(' ')).toMatch(/published-rate selection/);
    const est = reconstruct({ nodes: [node] }, 'close').estimates['close']!;
    expect(est.tier).toBe('DIRECT');
    expect(est.distributionJustified).toBe(true);
    // The discount still applies: the centre is moved below the published 50%.
    expect(est.p50).toBeLessThan(0.5);
    // Another population is still a comparable, and alone it still only bounds the answer.
    const other = { ...node, observations: [{ ...node.observations[0]!, context: { opportunity: 'o2', mechanism: 'm' } }] };
    expect(classify(other, new Date()).comparable).toHaveLength(1);
    expect(reconstruct({ nodes: [other] }, 'close').estimates['close']!.distributionJustified).toBe(false);
  });

  it('an execution record is read from the claim as the structured value the forecast parses, and a partial one answers nothing', async () => {
    const { executionEvidenceValue } = await import('../server/services/planning/revisionModel.ts');
    expect(executionEvidenceValue('paymentFees', 'Fee schedule: 2.9% plus $0.30. {"basisPoints":290,"fixedCents":30}')).toBe('{"basisPoints":290,"fixedCents":30}');
    expect(executionEvidenceValue('paymentFees', 'Fee schedule: 2.9% plus $0.30.')).toBeNull();
    expect(executionEvidenceValue('deliveryCapacity', '{"orders":10,"withinDays":5}')).toBeNull();
    expect(executionEvidenceValue('executionSuccess', '{"successes":9,"trials":10,"unit":"ORDER","definition":"DELIVERED_ACCEPTED_SETTLED_NO_REFUND","withinDays":5,"refundDays":30}')).not.toBeNull();
    expect(executionEvidenceValue('executionSuccess', '{"successes":9,"trials":10,"unit":"ORDER","definition":"SETTLED_ON_TIME","withinDays":5,"refundDays":30}')).toBeNull();
  });

  it('owner hours of 0 follow a fulfiller a source established, and stay an assumption on a person’s word', async () => {
    const { statedHoursNotOwners } = await import('../server/services/cash/goalScenario.ts');
    const o = { id: 'o', offerScope: 'pack', title: 'pack', payer: 'buyers', fulfillmentOwner: 'Synthetic audit studio', humanHours: 0 };
    const source = { kind: 'CLAIM' as const, ref: 'clm_1' };
    expect(statedHoursNotOwners(o, [], true, null, null, { provenance: 'EVIDENCE', source })).toMatchObject({ value: 0, provenance: 'EVIDENCE', source });
    expect(statedHoursNotOwners(o, [], true, null, null, { provenance: 'ASSUMPTION', source: null })).toMatchObject({ value: 0, provenance: 'ASSUMPTION' });
    expect(statedHoursNotOwners({ ...o, fulfillmentOwner: 'The owner, personally' }, [], true, null, null, { provenance: 'EVIDENCE', source })).toBeNull();
  });

  it('the forecast names each unestablished model input structurally, so it can ask research for exactly it', async () => {
    const { fixture } = await import('./fixtures/revisionForecast.ts');
    const { evaluateRevision } = await import('../server/services/planning/revisionForecast.ts');
    const f = fixture();
    const one = f.model.legs[0]!.model;
    one.capital = { ...one.capital, provenance: 'ASSUMPTION', source: null };
    const e = evaluateRevision({ revision: f.r, digest: 'd', contract: f.contract, model: f.model, required: 0.9, worlds: 200 });
    expect(e.financial.status).toBe('CANDIDATE_ONLY');
    expect(e.unestablished).toContainEqual({ opportunityId: 'o', field: 'capital' });
    // A missing-evidence gap carries no evidence of its own, which is why the list exists.
    expect(e.grounds?.find((g) => g.detail.startsWith('o:') && /capital|tied up/i.test(g.detail))?.evidence).toBeUndefined();
  });

  it('a session claim carries the condition that would withdraw it, under either spelling', async () => {
    const { claimArg } = await import('../server/mcp/planningTools.ts');
    expect(claimArg({ claim: 'c', source_url: 'https://a.example/p', excerpt: 'q', locator: 'x', invalidated_by: 'the publisher withdraws it', valid_until: '2027-01-01', sample_size: 200 })).toMatchObject({ invalidatedBy: 'the publisher withdraws it', validUntil: '2027-01-01', sampleSize: 200 });
  });
});
