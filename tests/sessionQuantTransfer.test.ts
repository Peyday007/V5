/** A real reconstruction travels through the planner's model/export to app checks; no author attestation. */
import { describe, expect, it } from 'vitest';
import { reconstruct } from '../server/services/quant/reconstruct.ts';
import { estimateInput, type ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import { inferredInputs } from '../server/services/goals/plan.ts';
import { checkRevision, contractDigest, type BrainFacts, type GoalContract, type PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import type { Observation, QuantityNode } from '../server/domain/quant.ts';

const target = { service: 'remote-service', segment: 'business', region: 'target' };
const observed = (id: string, region: string): Observation => ({
  id, value: { kind: 'COUNT', successes: 30, trials: 200 }, context: { ...target, region },
  lineage: [id], source: { kind: 'URL', ref: `https://example.test/${id}` },
});
function inference(material = ['service', 'segment']) {
  const node: QuantityNode = { key: 'close', label: 'Interested buyers who agree', unit: 'share', kind: 'RATE', min: 0, max: 1,
    context: target, material, observations: [observed('study-a', 'other-a'), observed('study-b', 'other-b')] };
  const est = reconstruct({ nodes: [node] }, node.key, new Date('2026-11-29')).estimates.close!;
  const model = estimateInput(est);
  const empty = { value: null, low: 0, high: 1, provenance: 'UNKNOWN', source: null, note: '' };
  const opening = { opportunity: { id: 'o1', title: 'Remote service' }, daysToCash: empty, directCost: empty, capital: empty, close: model, respond: model } as ModelledOpportunity;
  return { est, inputs: inferredInputs([opening]) };
}
const terms: GoalContract['terms'] = {
  targetCents: 100_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30,
  totalSpendCapCents: 100_000, preProofSpendCapCents: null, exposureCapCents: null,
  proofCondition: null, ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [],
};
const contract: GoalContract = { goalId: 'g', words: 'goal', source: { kind: 'OWNER_MESSAGE', ref: 'r', at: '2026-11-29' }, terms, explanations: {}, version: 1, digest: contractDigest({ goalId: 'g', words: 'goal', terms }) };
function plan(): PlanRevisionInput {
  return { goalId: 'g', contractDigest: contract.digest, parentRevisionId: null, stance: 'CONDITIONAL',
    strategy: { title: 's', why: 'w', opportunityIds: ['o1'] }, alternatives: [], steps: [], cash: [], proofDay: null,
    quantities: [{ name: 'close', status: 'ESTIMATE', value: inference().est.p50, unit: 'share', sources: ['s'], needs: null, inference: { opportunityId: 'o1', field: 'close' } }],
    sources: [{ id: 's', url: 'https://example.test/study-a', dated: '2026-11-01', claim: '30 interested buyers out of 200 bought', population: 'comparable businesses', matchesBuyer: false }],
    validation: null, noPlan: null, reach: null, answers: [],
  };
}
const brain = (): BrainFacts => ({ admittedOpportunityIds: ['o1'], completed: true, error: null, integrity: [], inferred: inference().inputs });
const transferProblems = (r = plan(), b = brain()) => checkRevision(contract, r, b, '2026-11-29').filter((p) => ['EVIDENCE_TRANSFER', 'QUANT_INFERENCE_INVALID'].includes(p.code));

describe('quantitative reconstruction, rather than an own-sales prerequisite, controls evidence transfer', () => {
  it('carries sources, reasoning and reply estimates through the model and planner export', () => {
    const { est, inputs } = inference();
    expect(est.tier).toBe('COMPARABLE');
    expect(est.distributionJustified).toBe(true);
    expect(inputs.map((x) => x.field)).toEqual(['close', 'respond']);
    expect(inputs[0]).toMatchObject({ p50: est.p50, unit: 'share', sources: est.sources, trace: est.trace, justified: true });
  });
  it('allows a comparable estimate the real engine justified, while retaining its ESTIMATE status', () => {
    expect(transferProblems()).toEqual([]);
    expect(plan().quantities[0]!.status).toBe('ESTIMATE');
  });
  it('still rejects a raw different-population benchmark with no engine reference', () => {
    const r = plan(); delete r.quantities[0]!.inference;
    expect(transferProblems(r).map((p) => p.code)).toContain('EVIDENCE_TRANSFER');
  });
  it('rejects materially different populations the engine could not transfer', () => {
    const b = brain(); b.inferred = inference(['service', 'segment', 'region']).inputs;
    expect(b.inferred[0]!.justified).toBe(false);
    expect(transferProblems(plan(), b).map((p) => p.code)).toContain('EVIDENCE_TRANSFER');
  });
  it('rejects missing/old results, another opening, a failed run and missing provenance', () => {
    for (const mutate of [
      (b: BrainFacts) => { delete b.inferred; },
      (b: BrainFacts) => { b.inferred![0]!.opportunityId = 'other'; },
      (b: BrainFacts) => { b.completed = false; },
      (b: BrainFacts) => { b.error = 'failed'; },
      (b: BrainFacts) => { b.inferred![0]!.sources = []; },
      (b: BrainFacts) => { b.inferred![0]!.trace = []; },
    ]) {
      const b = brain(); mutate(b);
      expect(transferProblems(plan(), b).map((p) => p.code)).toContain('QUANT_INFERENCE_INVALID');
    }
  });
  it('rejects changing the inferred number or unit, and relabeling inference as direct evidence', () => {
    for (const override of [{ value: 0.99 }, { value: Number.NaN }, { unit: '%' }, { status: 'EVIDENCED' as const }]) {
      const r = plan(); Object.assign(r.quantities[0]!, override);
      expect(transferProblems(r).map((p) => p.code)).toContain('QUANT_INFERENCE_INVALID');
    }
  });
});
