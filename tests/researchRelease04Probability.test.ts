/**
 * Research-system release 04, F-04: no probability threshold unless the goal asks for one.
 *
 * INT-FINANCIAL-90 applies its 90% only "if a goal explicitly requires a defensible 90% likelihood". Before this
 * repair `RECOMMENDATION_POLICY.requiredProbability` (0.9) was a floor under every goal — `requiredProbabilityFor`
 * returned max(0.9, …), `goalObjective` defaulted to 0.9 and the pending check wrote `?? 0.9` — so a goal whose words
 * name no likelihood was qualified (and refused) by an imported number. Synthetic cases only; no production goal's
 * numbers are used.
 */
import { describe, expect, it } from 'vitest';
import { contractMismatches, financialQualification, requiredProbabilityOf, revisionDigest, type FinancialAcceptance, type PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import { goalObjective, readOutcome } from '../server/services/goals/objective.ts';
import { contractRequirement, judgeAcceptance, RECOMMENDATION_POLICY } from '../server/services/goals/plan.ts';
import { evaluateRevision, meetsRequirement } from '../server/services/planning/revisionForecast.ts';
import { fixture } from './fixtures/revisionForecast.ts';

const NOW = new Date('2026-12-01T00:00:00Z');
const UNSTATED = 'Produce the strongest executable plan you can for collecting $4,000 in customer revenue within 20 days, subject to: Maximum total spending: $500. Minimal owner involvement.';
const STATED = 'Collect $4,000 in customer revenue within 20 days with a 95% chance of reaching it.';

describe('F-04: a goal that states no likelihood carries no probability requirement', () => {
  it('the goal objective reads no requirement from words that state none, and the stated one where they do', () => {
    const none = goalObjective({ title: 'Cash goal', intent: UNSTATED, outcome: null, dueAt: null, target: { amountCents: 400_000 } }, NOW);
    expect(none.requiredConfidence).toMatchObject({ value: null, source: 'UNSTATED' });
    const stated = goalObjective({ title: 'Cash goal', intent: STATED, outcome: null, dueAt: null, target: { amountCents: 400_000 } }, NOW);
    expect(stated.requiredConfidence).toMatchObject({ value: 0.95, source: 'STATED' });
    // The owner's own phrasings of an explicit requirement are read as one.
    for (const words of ['Collect $4,000 in 20 days. At least 90% defensible probability.', 'Goal: $4,000 in 20 days. A 90% probability is required.']) {
      expect(goalObjective({ title: words.slice(0, 30), intent: words, outcome: 'COLLECTED_CASH of at least 4000 USD, verified on the ledger', dueAt: null, target: { amountCents: 400_000 } }, NOW).requiredConfidence).toMatchObject({ value: 0.9, source: 'STATED' });
    }
  });

  it('requirements combine to the highest stated one, or none — never a standing floor', () => {
    expect(requiredProbabilityOf(null, undefined)).toBeNull();
    expect(requiredProbabilityOf(0.8, null)).toBe(0.8);
    expect(requiredProbabilityOf(0.8, 0.95)).toBe(0.95);
  });

  it('a contract term counts only when the contract\'s own words state a likelihood', () => {
    const terms = { ...fixture().contract.terms, requiredProbability: 0.9 };
    expect(contractRequirement({ words: UNSTATED, terms })).toBeNull();
    expect(contractRequirement({ words: STATED, terms: { ...terms, requiredProbability: null } })).toBe(0.95);
    expect(contractRequirement({ words: STATED, terms: { ...terms, requiredProbability: 0.97 } })).toBe(0.97);
  });

  it('a contract may not insert a likelihood the goal\'s words do not state, unless explained', () => {
    const stored = { targetCents: null, currency: null, windowDays: null, capitalCeilingCents: null, capitalBeforeProofCents: null, hoursCeiling: null, requiredProbability: null };
    const terms = { ...fixture().contract.terms, targetCents: null, currency: 'USD', windowDays: null, requiredProbability: 0.9 };
    expect(contractMismatches(terms, stored, {}).join(' ')).toMatch(/requiredProbability: the goal's words require no likelihood/);
    expect(contractMismatches({ ...terms, requiredProbability: null }, stored, {}).join(' ')).not.toMatch(/requiredProbability/);
  });

  it('the whole-plan forecast with no requirement accepts on structure and reports its lower bound; a stated one still binds', () => {
    const f = fixture();
    const digest = revisionDigest(f.r);
    const free = evaluateRevision({ revision: f.r, digest, contract: f.contract, model: f.model, required: null, worlds: 300 });
    expect(free.financial.required).toBeNull();
    expect(free.gaps.filter((g) => /lower bound of this exact schedule/.test(g))).toEqual([]);
    expect(free.financial.probability?.basis).toBe('EVIDENCED_PORTFOLIO');
    const strict = evaluateRevision({ revision: f.r, digest, contract: f.contract, model: f.model, required: 0.999_999, worlds: 300 });
    expect(strict.financial.status).toBe('CANDIDATE_ONLY');
    expect(strict.gaps.join(' ')).toMatch(/lower bound of this exact schedule is .* below 100\.0%/);
    expect(meetsRequirement(0.1, null)).toBe(true);
    expect(meetsRequirement(0.1, 0.9)).toBe(false);
  });

  it('qualification with no requirement neither accepts nor refuses by a number: structure decides, the probability is reported', () => {
    const OPP = 'cop_r04';
    const r: PlanRevisionInput & { digest: string } = {
      goalId: 'wst_r04', contractDigest: 'c', parentRevisionId: null, stance: 'EXECUTABLE', strategy: { title: 't', opportunityIds: [OPP], why: 'w' }, alternatives: [],
      steps: [{ id: 'sell', kind: 'SELL', label: 'sell', performer: 'BRAIN', costCents: 0, day: 1, dependsOn: null, evidence: ['conversion'] }],
      cash: [], proofDay: 5, quantities: [{ name: 'conversion', status: 'EVIDENCED', value: 2, unit: '%', sources: ['s1'], needs: null }],
      sources: [], validation: { proof: 'p', stop: ['s'], continue: [] }, noPlan: null, reach: null, answers: [], chain: [{ opportunityId: OPP, missing: [] }], digest: 'd1',
    };
    const financial = (over: Partial<FinancialAcceptance>): FinancialAcceptance => ({
      status: 'ACCEPTED', required: null, probability: { value: 0.5, lowerBound: 0.41, basis: 'EVIDENCED_PORTFOLIO', sample: 30 }, acceptedIds: [OPP],
      revisionForecast: { revisionDigest: 'd1', contractDigest: 'c', scope: 'WHOLE_PLAN' }, ...over,
    });
    const check = (f: FinancialAcceptance) => ({ digest: 'd1', problems: [], trace: { collectedInWindowCents: 400_000 }, brain: { completed: true, error: null, financial: f } });
    const sound = financialQualification({ revision: r, check: check(financial({})), targetCents: 400_000, required: null });
    expect(sound).toMatchObject({ qualifies: true, required: null, probability: { lowerBound: 0.41 } });
    // The same 41% under an owner-stated 90% is refused by that requirement — the requirement is the owner's, not imported.
    const bound = financialQualification({ revision: r, check: check(financial({ required: 0.9 })), targetCents: 400_000, required: 0.9 });
    expect(bound.qualifies).toBe(false);
    expect(bound.reasons.join(' ')).toMatch(/under the required 90%/);
    // Candidate vs qualifying stays separate on structure: a forecast with gaps is a candidate, whatever the requirement.
    const candidate = financialQualification({ revision: r, check: check(financial({ status: 'CANDIDATE_ONLY', probability: null, acceptedIds: null, gaps: ['cop_r04: close is not established'] })), targetCents: 400_000, required: null });
    expect(candidate.qualifies).toBe(false);
  });

  it('the goal-level acceptance with no requirement is never compared with the policy standard', () => {
    const chosen = { key: 's', label: 'Reports', verdict: 'RECOMMENDABLE', opportunityIds: ['o1'], links: [], constraintsFailed: [], sweep: { goalMetShare: null, settledP50: null, settledP90: null, infeasibleShare: null, probabilistic: false }, conservativeSettled: 100, chainComplete: true, nextTest: null } as Parameters<typeof judgeAcceptance>[0]['chosen'];
    const measuredChance = { estimate: 0.5, lowerBound: 0.4, upperBound: 0.6, sampleSize: 30, cohort: 'earlier plans' };
    const objective = goalObjective({ title: 'Cash goal', intent: UNSTATED, outcome: null, dueAt: null, target: { amountCents: 400_000 } }, NOW);
    const a = judgeAcceptance({ achieved: false, chosen, portfolio: null, measuredChance, considered: [], objective });
    expect(a.required).toBeNull();
    expect(a.status).toBe('ACCEPTED');
    expect(a.sentence).not.toContain(`${RECOMMENDATION_POLICY.requiredProbability * 100}%`);
    const outcome = readOutcome(objective, Array.from({ length: 100 }, (_, i) => i * 100), { calibrated: true });
    expect(outcome.allowedBelowTarget).toBeNull();
    expect(outcome.meetsConfidence).toBeNull();
  });
});
