/**
 * The owner's financial-success requirement on the Opus–Brain publishing path (2026-11-28): a plan is delivered as
 * satisfying the goal only when Brain's own acceptance, recorded with the exact revision's check, gives a defensible
 * probability of at least RECOMMENDATION_POLICY.requiredProbability (0.9) for exactly that revision's openings.
 * Pure-rule cases with controls; the end-to-end case (a checked, independently reviewed experiment) is in
 * tests/sessionPlanningPath.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { financialQualification, revisionDigest, type FinancialAcceptance, type PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import { RECOMMENDATION_POLICY } from '../server/services/goals/plan.ts';

const OPP = 'cop_test_opening';
const rev = (over: Partial<PlanRevisionInput> = {}): PlanRevisionInput & { digest: string } => ({
  goalId: 'wst_test', contractDigest: 'c', parentRevisionId: null, stance: 'EXECUTABLE',
  strategy: { title: 't', opportunityIds: [OPP], why: 'w' }, alternatives: [],
  steps: [{ id: 'sell', kind: 'SELL', label: 'sell', performer: 'BRAIN', costCents: 0, day: 1, dependsOn: null, evidence: ['conversion'] }],
  cash: [], proofDay: 5, quantities: [{ name: 'conversion', status: 'EVIDENCED', value: 2, unit: '%', sources: ['s1'], needs: null }],
  sources: [], validation: { proof: 'p', stop: ['s'], continue: [] }, noPlan: null, reach: null, answers: [], chain: [{ opportunityId: OPP, missing: [] }],
  ...over, digest: 'd1',
});
const accepted = (over: Partial<FinancialAcceptance> = {}): FinancialAcceptance => ({
  status: 'ACCEPTED', required: 0.9, probability: { value: 0.96, lowerBound: 0.92, basis: 'EVIDENCED_PORTFOLIO', sample: 40 }, acceptedIds: [OPP],
  revisionForecast: { revisionDigest: 'd1', contractDigest: 'c', scope: 'WHOLE_PLAN' }, ...over,
});
type Check = { digest: string; problems: unknown[]; trace: { collectedInWindowCents: number } | null; brain: { completed: boolean; error: string | null; financial: FinancialAcceptance | null } | null };
const check = (financial: FinancialAcceptance | null, over: Partial<Check> = {}): Check => ({
  digest: 'd1', problems: [], trace: { collectedInWindowCents: 1_000_000 }, brain: { completed: true, error: null, financial }, ...over,
});
const judge = (r = rev(), c: Check | null = check(accepted())) =>
  financialQualification({ revision: r, check: c, targetCents: 1_000_000, required: RECOMMENDATION_POLICY.requiredProbability });

describe('a revision satisfies the goal only on Brain’s defensible ≥90% acceptance of exactly that revision', () => {
  it('the existing bar is the owner’s 0.9', () => {
    expect(RECOMMENDATION_POLICY.requiredProbability).toBe(0.9);
  });

  it('control: an executable revision Brain accepted at a 92% lower bound for exactly its openings qualifies', () => {
    expect(judge()).toMatchObject({ qualifies: true, reasons: [] });
  });

  it('unknown probability: Brain held only a candidate, so a checked, reviewed revision does not qualify', () => {
    const q = judge(rev(), check({ status: 'CANDIDATE_ONLY', required: 0.9, probability: null, acceptedIds: null }));
    expect(q.qualifies).toBe(false);
    expect(q.reasons.join(' ')).toMatch(/financial acceptance is CANDIDATE_ONLY/);
  });

  it('below the threshold: an 85% lower bound does not qualify, whatever the point value', () => {
    const q = judge(rev(), check(accepted({ probability: { value: 0.97, lowerBound: 0.85, basis: 'EVIDENCED_PORTFOLIO', sample: 12 } })));
    expect(q.qualifies).toBe(false);
    expect(q.reasons.join(' ')).toMatch(/lower bound is 85%, under the required 90%/);
  });

  it('an acceptance of another strategy does not count', () => {
    const q = judge(rev(), check(accepted({ acceptedIds: ['cop_another_opening'] })));
    expect(q.qualifies).toBe(false);
    expect(q.reasons.join(' ')).toMatch(/Brain accepted a different plan/);
  });

  it('matching opening IDs cannot transfer a goal-level forecast to an unevaluated revision', () => {
    expect(judge(rev(), check(accepted({ revisionForecast: null }))).reasons.join(' ')).toMatch(/matching opening IDs alone is insufficient/);
    const { revisionForecast: _bound, ...old } = accepted();
    expect(judge(rev(), check(old)).qualifies).toBe(false);
  });

  it('a newly checked plan cannot borrow the old forecast after price, costs, outreach or timing changes', () => {
    const original = rev();
    const oldDigest = revisionDigest(original);
    const financial = accepted({ revisionForecast: { revisionDigest: oldDigest, contractDigest: 'c', scope: 'WHOLE_PLAN' } });
    for (const change of [
      { steps: [{ ...original.steps[0]!, priceCents: 200_000 }] },
      { steps: [{ ...original.steps[0]!, costCents: 20_000 }] },
      { quantities: [...original.quantities, { name: 'contacts per day', status: 'EVIDENCED' as const, value: 50, unit: 'contacts/day', sources: ['s1'], needs: null }] },
      { steps: [{ ...original.steps[0]!, day: 29 }] },
      { cash: [{ day: 30, kind: 'RECEIPT' as const, amountCents: 1_000_000, label: 'payments', settlesDay: 35 }] },
    ]) {
      const edited = { ...original, ...change };
      const digest = revisionDigest(edited);
      const changed = { ...edited, digest };
      expect(digest).not.toBe(oldDigest);
      expect(judge(changed, check(financial, { digest })).qualifies).toBe(false);
    }
    expect(judge(rev({ contractDigest: 'new-contract' })).qualifies).toBe(false);
  });

  it('sales-only odds are not a whole-plan forecast, while the collected ledger needs no future forecast', () => {
    expect(judge(rev(), check(accepted({ revisionForecast: { revisionDigest: 'd1', contractDigest: 'c', scope: 'SALES_ONLY' as never } }))).qualifies).toBe(false);
    expect(judge(rev(), check(accepted({ revisionForecast: null, acceptedIds: [], probability: { value: 1, lowerBound: 1, basis: 'TARGET_MET', sample: 1 } }))).qualifies).toBe(true);
  });

  it('an acceptance recorded with an earlier revision’s check does not count', () => {
    const q = judge(rev(), check(accepted(), { digest: 'd0' }));
    expect(q.qualifies).toBe(false);
    expect(q.reasons).toContain('no check of this exact revision');
  });

  it('a model typing 90% or a calibration flag is not proof: the revision’s own reach is never read', () => {
    const typed = rev({ reach: { value: 0.95, calibrated: true, presentedAs: 'PROBABILITY' } });
    expect(judge(typed, check({ status: 'CANDIDATE_ONLY', required: 0.9, probability: null, acceptedIds: null })).qualifies).toBe(false);
    // and simulated coverage on a basis that is not a probability does not count either
    expect(judge(rev(), check(accepted({ probability: { value: 0.95, lowerBound: 0.95, basis: 'COVERAGE', sample: 2000 } }))).reasons.join(' ')).toMatch(/basis COVERAGE is not evidence/);
  });

  it('an assumed conversion rate, a conditional stance, a deciding test or an incomplete chain each refuse it', () => {
    expect(judge(rev({ quantities: [{ name: 'conversion', status: 'ASSUMED', value: 2, unit: '%', sources: [], needs: 'a test' }] })).reasons.join(' ')).toMatch(/conversion \(ASSUMED\)/);
    expect(judge(rev({ stance: 'CONDITIONAL' })).reasons.join(' ')).toMatch(/CONDITIONAL: an experiment/);
    expect(judge(rev({ validation: { proof: 'p', stop: ['s'], continue: [], decides: ['CONVERSION'] } })).reasons.join(' ')).toMatch(/a test still decides/);
    expect(judge(rev({ chain: [{ opportunityId: OPP, missing: ['CONVERSION'] }] })).reasons.join(' ')).toMatch(/chain is incomplete/);
  });

  it('renaming an unsupported assumption ESTIMATE does not qualify it', () => {
    const r = rev({ quantities: [{ name: 'conversion', status: 'ESTIMATE', value: 0.5, unit: 'share', sources: [], needs: 'research' }] });
    expect(judge(r).reasons.join(' ')).toMatch(/conversion \(ESTIMATE\)/);
    // A supported estimate still goes through the existing exact-revision checks and engine acceptance.
    r.quantities[0]!.sources = ['s1'];
    expect(judge(r).qualifies).toBe(true);
  });

  it('a forecast cannot qualify unread execution capabilities, while drafting remains possible', () => {
    const r = rev();
    r.steps[0]!.executor = { operation: 'SEND_OFFER', performedBy: 'BRAIN', provider: null, routine: true, capabilities: [{ id: 'SEND_EMAIL', state: 'UNREAD' }] };
    expect(judge(r).reasons.join(' ')).toMatch(/execution capability is still unread/);
    r.steps[0]!.executor!.capabilities[0]!.state = 'PRESENT';
    expect(judge(r).qualifies).toBe(true);
  });

  it('non-finite, impossible or reversed probability bounds and empty samples never qualify', () => {
    for (const probability of [
      { value: 0.95, lowerBound: Number.NaN, sample: 20 },
      { value: Number.POSITIVE_INFINITY, lowerBound: 0.95, sample: 20 },
      { value: 0.91, lowerBound: 0.95, sample: 20 },
      { value: 1.1, lowerBound: 0.95, sample: 20 },
      { value: 0.95, lowerBound: 0.92, sample: 0 },
    ]) expect(judge(rev(), check(accepted({ probability: { ...probability, basis: 'EVIDENCED_PORTFOLIO' } }))).qualifies).toBe(false);
    expect(judge(rev(), check(accepted({ required: Number.NaN }))).qualifies).toBe(false);
  });

  it('costs and timing: cash short of the target in the window, or any check problem, refuse it', () => {
    expect(judge(rev(), check(accepted(), { trace: { collectedInWindowCents: 900_000 } })).reasons.join(' ')).toMatch(/under the 10000 target/);
    expect(judge(rev(), check(accepted(), { problems: [{ code: 'TOTAL_SPEND_OVER' }] })).reasons.join(' ')).toMatch(/1 problem/);
  });

  it('a run recorded before the acceptance was kept, or a failed planner run, qualifies nothing', () => {
    expect(judge(rev(), check(null)).qualifies).toBe(false);
    expect(judge(rev(), { ...check(accepted()), brain: { completed: false, error: 'timed out', financial: accepted() } }).qualifies).toBe(false);
  });
});
