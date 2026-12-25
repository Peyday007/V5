import { describe, expect, it } from 'vitest';
import { financialQualification, revisionDigest } from '../server/domain/sessionPlanning.ts';
import { evaluateRevision } from '../server/services/planning/revisionForecast.ts';
import { fixture, fixed } from './fixtures/revisionForecast.ts';
import { demandWorlds, type PlannedOpening } from '../server/services/goals/portfolio.ts';
import { sameExecutor } from '../server/domain/planReady.ts';

const evaluate = (f = fixture()) => evaluateRevision({ revision: f.r, digest: revisionDigest(f.r), contract: f.contract, model: f.model, required: 0.9, worlds: 500 });

describe('a fixed final plan is forecast by the real demand and parameter engines', () => {
  it('does not count a principal’s bare identity and its session alias as independent verification', () => {
    const a = { kind: 'APP_SESSION' as const, id: 'worker', model: null };
    expect(sameExecutor(a, { ...a, kind: 'MODEL', id: 'worker/session' })).toBe(true);
    expect(sameExecutor({ ...a, id: 'worker/session' }, a)).toBe(true);
    expect(sameExecutor(a, { ...a, id: 'another/session' })).toBe(false);
  });
  it('runs the same exact-plan evaluation on the existing worker pool', async () => {
    const { openEvaluator } = await import('../server/services/goals/reasoning/evaluatorPool.ts');
    const f = fixture();
    const pool = openEvaluator(1, { evaluationTimeoutMs: 20_000 });
    try {
      const e = await pool.revision!({ revision: f.r, contract: f.contract, digest: revisionDigest(f.r), model: f.model, required: 0.9, worlds: 300 });
      expect(e.financial.status).toBe('ACCEPTED');
      expect(e.committee?.roles).toHaveLength(6);
    } finally { await pool.close(); }
  }, 30_000);
  it('never creates more interested buyers or orders than the distinct people actually contacted', () => {
    const f = fixture();
    const one: PlannedOpening = { ...f.model.legs[0]!.model, respond: fixed(1), close: fixed(1), fixedContactDays: 1, stakeDeals: 100 };
    const w = demandWorlds(one, 1, 30, fixed(2), 1000, 5);
    expect(w.contacted.every((n) => n === 2)).toBe(true);
    expect(w.interested.every((n) => n <= 2)).toBe(true);
    expect(w.deals.every((n) => n <= 2)).toBe(true);
  });
  it('positive control: evidence-backed execution qualifies without borrowing the global optimizer’s acceptance', () => {
    const f = fixture(); const e = evaluate(f);
    expect(e.gaps).toEqual([]);
    expect(e.financial.status).toBe('ACCEPTED');
    expect(e.financial.probability!.lowerBound).toBeGreaterThan(0.9);
    const digest = revisionDigest(f.r);
    expect(financialQualification({ revision: { ...f.r, digest }, check: { digest, problems: [], trace: { collectedInWindowCents: 1_000_000 }, brain: { completed: true, error: null, financial: e.financial } }, targetCents: 1_000_000, required: 0.9 }).qualifies).toBe(true);
  });
  it('re-evaluates actual outreach and payment timing rather than merely attaching a different digest', () => {
    const low = fixture(); low.r.execution!.legs[0]!.contactsPerDay = 1;
    expect(evaluate(low).financial.status).toBe('CANDIDATE_ONLY');
    const late = fixture(); late.model.legs[0]!.model.daysToCash = fixed(29);
    expect(evaluate(late).financial.status).toBe('CANDIDATE_ONLY');
  });
  it('rechecks a new schedule against actual financial deterioration without equating an owner limit with cash', () => {
    const refund = fixture();
    refund.model.actualFinancial = { projectId: 'controlled-fixture', currency: 'USD', remainingCents: 1_000_001, deployableCents: null };
    const shortTarget = evaluate(refund);
    expect(shortTarget.financial.status).toBe('CANDIDATE_ONLY');
    expect(shortTarget.gaps.join(' ')).toMatch(/remaining target/);
    const unfunded = fixture();
    unfunded.model.actualFinancial = { projectId: 'controlled-fixture', currency: 'USD', remainingCents: 1_000_000, deployableCents: 9_999 };
    const cashHeld = evaluate(unfunded);
    expect(cashHeld.financial.status).toBe('CANDIDATE_ONLY');
    expect(cashHeld.gaps.join(' ')).toMatch(/deployable position/);
    const funded = fixture();
    funded.model.actualFinancial = { ...unfunded.model.actualFinancial, deployableCents: 10_000 };
    expect(evaluate(funded).financial.status).toBe('ACCEPTED');
    const wrongCurrency = fixture();
    wrongCurrency.model.actualFinancial = { ...unfunded.model.actualFinancial, currency: 'EUR' };
    expect(evaluate(wrongCurrency).gaps.join(' ')).toMatch(/different currency/);
  });
  it('refuses altered prices, fees, delivery limits and missing operational evidence', () => {
    for (const mutate of [
      (f: ReturnType<typeof fixture>) => { f.r.execution!.legs[0]!.priceCents = 200_000; },
      (f: ReturnType<typeof fixture>) => { f.model.legs[0]!.fees!.basisPoints = 9000; },
      (f: ReturnType<typeof fixture>) => { f.model.legs[0]!.capacity!.orders = 1; },
      (f: ReturnType<typeof fixture>) => { f.model.legs[0]!.executionSuccess = null; },
      (f: ReturnType<typeof fixture>) => { f.model.legs[0]!.fixedCosts = null; },
      (f: ReturnType<typeof fixture>) => { f.model.legs[0]!.model.capital = fixed(300); },
      (f: ReturnType<typeof fixture>) => { f.model.legs[0]!.model.hours = fixed(1); },
      (f: ReturnType<typeof fixture>) => { f.contract.terms.totalSpendCapCents = 10_000; },
    ]) { const f = fixture(); mutate(f); expect(evaluate(f).financial.status).toBe('CANDIDATE_ONLY'); }
  });
  it('does not silently drop contradictory arithmetic carried beside the execution schedule', () => {
    const f = fixture();
    f.r.members = [{ opportunityId: 'o', deals: 10, price: 1000, directCost: 20, capital: 0, contacts: 1 }];
    expect(evaluate(f).gaps.join(' ')).toMatch(/members arithmetic contradicts/);
  });
  it('does not replace a missing execution table, unknown quantities, uncovered steps or costs with favorable defaults', () => {
    for (const mutate of [
      (f: ReturnType<typeof fixture>) => { delete f.r.execution; },
      (f: ReturnType<typeof fixture>) => { f.model.legs[0]!.model.directCost = { ...fixed(0), provenance: 'UNKNOWN' }; },
      (f: ReturnType<typeof fixture>) => { f.r.steps.push({ ...f.r.steps[0]!, id: 'extra' }); },
      (f: ReturnType<typeof fixture>) => { f.r.cash.push({ day: 1, kind: 'COMMIT', label: 'future obligation', amountCents: 1, stepId: 'reach' }); },
    ]) { const f = fixture(); mutate(f); expect(evaluate(f).financial.status).toBe('CANDIDATE_ONLY'); }
  });
});
