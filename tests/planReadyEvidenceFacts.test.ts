/**
 * planReadyFacts judges the plan §95 accepted, not whichever combination the portfolio ranked best
 * (OPERATOR:CAPABILITY_BELOW_TARGET:c8d28bf24aa7992c — goals "repeatedly rejected with NEEDS_EVIDENCE
 * despite multiple readings", "same evidence types missing each time").
 *
 * §95 accepts on two paths (`plan.ts` acceptance): the evidenced portfolio's best combination, or —
 * on Brain's own record of finished plans — the chosen strategy, whose openings need not be the
 * portfolio's best. The members were always read from `portfolio.best`, so an accepted plan whose
 * openings are fully evidenced in the reading's `demand` was judged on another combination's
 * unestablished inputs, on every reading. The bar itself is unchanged: an accepted member with no
 * justified demand estimate in the reading is still unestablished.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { createWorkstream, getWorkstream } from '../server/repos/register.ts';
import { planReady } from '../server/domain/planReady.ts';
import type { PlanReading } from '../server/services/goals/plan.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { insertAgreement } from '../server/repos/cashJourney.ts';
import { setTerms } from '../server/services/goals/decide.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { forgetGoalReadings, listReadings, readGoalPlan } from '../server/services/goals/plan.ts';
import { clearMateriality, tooSmallForGoals } from '../server/services/goals/materiality.ts';
import { proveCapabilities } from '../server/services/cash/deliverables/capabilities.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import { GOAL_10K_RECORD } from './fixtures/goal10k.ts';

/*
 * The one thing outside Brain the end-to-end journey reads: the Instantly workspace's campaign
 * analytics. It answers the owner's older campaigns (the $10K goal's recorded workspace) beside
 * one Brain-owned campaign on a sound list — the shape production holds once Brain has run its own.
 */
const instantlyRecord = vi.hoisted(() => ({ value: null as null | { sent: number; replies: number; opportunities: number; bounced: number; campaigns: { name: string; sent: number; replies: number; opportunities: number; bounced: number; brainOwned: boolean }[] } }));
vi.mock('../server/services/cash/providers/instantly.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/services/cash/providers/instantly.ts')>()),
  instantlyMeasuredRates: async () => instantlyRecord.value,
  instantlyCapacity: async () => null,
}));

describe('planReadyFacts reads the accepted plan\'s members from the reading\'s demand', () => {
  let projectId = '';
  let goalId = '';

  beforeEach(async () => {
    ({ project: { id: projectId } } = await freshProject());
    goalId = (await createWorkstream({ projectId, title: 'Collect $10,000 in 30 days', intent: 'Collect $10,000 in 30 days', purpose: 'REVENUE_DIRECT', createdByUserId: null })).id;
  });

  const spread = (p50: number) => ({ p10: p50 * 0.7, p50, p90: p50 * 1.3 });
  const estimate = (id: string, title: string, justified: boolean) => ({
    opportunityId: id, title, repeatable: true,
    contacted: spread(400), interested: spread(20), deals: spread(4), revenue: spread(7000), spend: spread(200), days: spread(16), price: spread(1500), respond: spread(0.05), close: spread(0.2),
    capitalAtStart: 0, justified, unestablished: justified ? [] : ['reply rate', 'close rate'], refused: null,
  });

  /** Accepted on the MEASURED_RECORD path: the chosen strategy's openings, beside a portfolio whose best is another combination. */
  function reading(accepted: string[], demand: ReturnType<typeof estimate>[]): PlanReading {
    return {
      goalId,
      verdict: 'RECOMMENDABLE',
      summary: 'Accepted on the record of finished plans.',
      acceptance: {
        status: 'ACCEPTED',
        required: 0.9,
        probability: { value: 0.93, lowerBound: 0.91, basis: 'MEASURED_RECORD', sample: 40, note: 'cohort' },
        accepted: { label: 'Dental audits + agency referrals', opportunityIds: accepted },
        candidate: null,
        shortfalls: [],
        sentence: 'Accepted: every link established.',
      },
      portfolio: {
        basis: 'PROBABILITY',
        worlds: 2000,
        best: { members: [{ opportunityId: 'opp_best', title: 'Unproven cold offer', share: 1 }], reach: 0.94, settledP10: 10400, settledP50: 13800, settledP90: 17500, capitalShort: 0, overSpend: 0 },
        alternatives: [],
        demand,
        limits: { target: 10000, deadlineDays: 30, startingCapital: 3000, perArrangement: null, spendCeiling: null, contactsPerDay: { value: 100, low: 80, high: 120, source: 'workspace' }, correlation: 0.3 },
        missing: [],
        searched: 4,
      },
      sales: [],
      nextTest: null,
      target: { metric: 'COLLECTED_REVENUE', metricLabel: 'collected revenue', currency: 'USD', projectId, targetCents: 1_000_000, achievedCents: 0, remainingCents: 1_000_000, achieved: false, daysLeft: 30, capitalCeilingCents: 300_000 },
    } as unknown as PlanReading;
  }

  it('judges the accepted openings on the evidence the reading holds for them, not the portfolio best\'s', async () => {
    const { planReadyFacts } = await import('../server/services/goals/planReady.ts');
    const facts = await planReadyFacts(goalId, reading(['opp_1', 'opp_2'], [estimate('opp_1', 'Dental audits', true), estimate('opp_2', 'Agency referrals', true), estimate('opp_best', 'Unproven cold offer', false)]));
    expect(facts.members.map((m) => m.opportunityId)).toEqual(['opp_1', 'opp_2']);
    expect(facts.members.map((m) => m.title)).toEqual(['Dental audits', 'Agency referrals']);
    expect(facts.members.every((m) => m.justified)).toBe(true);
    expect(planReady(facts).conditions.EVIDENCE_FOR_ASSUMPTIONS).toBeNull();
  });

  it('still holds an accepted opening with no justified estimate in the reading unestablished', async () => {
    const { planReadyFacts } = await import('../server/services/goals/planReady.ts');
    const facts = await planReadyFacts(goalId, reading(['opp_1', 'opp_missing'], [estimate('opp_1', 'Dental audits', true), estimate('opp_best', 'Unproven cold offer', false)]));
    expect(facts.members.map((m) => m.opportunityId)).toEqual(['opp_1', 'opp_missing']);
    const missing = facts.members.find((m) => m.opportunityId === 'opp_missing')!;
    expect(missing.justified).toBe(false);
    expect(missing.unestablished).toEqual(['no demand estimate']);
    expect(planReady(facts).conditions.EVIDENCE_FOR_ASSUMPTIONS).toMatch(/no demand estimate/);
    expect(planReady(facts).ready).toBe(false);

    const unjustified = await planReadyFacts(goalId, reading(['opp_1', 'opp_best'], [estimate('opp_1', 'Dental audits', true), estimate('opp_best', 'Unproven cold offer', false)]));
    expect(planReady(unjustified).conditions.EVIDENCE_FOR_ASSUMPTIONS).toMatch(/Unproven cold offer: reply rate/);
  });
});

/*
 * Review finding F3: each fix above was reproduced at unit level only. This drives a fresh goal
 * through the production process end to end — `readGoalPlan` (the scenario run, the quant
 * portfolio, the materiality judgement and §95's acceptance), the persisted readings, and
 * `planReadyFacts` / `notifyPlanReady` — from NEEDS_EVIDENCE to an accepted plan, and asserts at
 * each stage the property each of the three fixes is responsible for. Only the Instantly HTTP read
 * is answered by the test; every row is written through Brain's own repositories.
 */
describe('a fresh goal goes from NEEDS_EVIDENCE to an accepted plan through the production process', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';
  const now = new Date();
  const inDays = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString();

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `e2e-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
    instantlyRecord.value = null;
  });

  afterEach(() => {
    forgetGoalReadings();
    clearMateriality();
    instantlyRecord.value = null;
  });

  /** A qualified, repeatable play: every card fact on evidence, as a research fragment files them. */
  async function play(title: string, priceCents: number, volume: string, offer = 'One monthly report') {
    const o = await createOpportunity({
      projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
      sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher', requiredCapabilities: ['PRODUCE_SPREADSHEET'],
    });
    const fact = (field: string, value: string) => recordCardFact({ projectId, opportunityId: o.id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${o.id}`, decidedBy: 'BRAIN' });
    await fact(CAPTURE_KEY, 'Sell a monthly report to each buyer.');
    await fact('payer', 'Property managers');
    await fact('delivery', 'A spreadsheet Brain produces.');
    await updateOpportunity(o.id, {
      payer: 'Property managers', price_cents: priceCents, offer_scope: offer, reachable_channel: 'Published business email addresses',
      buying_signal: 'Posted asking for this report', signal_observed_at: inDays(-3), peak_funding_cents: 0, human_hours: 3,
    });
    await fact('price', `$${priceCents / 100}`);
    await fact('timeToFirstCash', '7 days');
    await fact('directCosts', '$20');
    await fact('exposure', '$0');
    await fact('buyerVolume', volume);
    return o;
  }

  async function goal(amountCents: number): Promise<string> {
    const g = await createWorkstream({ projectId, title: 'Collect $10,000 in 30 days', intent: 'Collect settled cash within the window.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    await setTerms(g.id, { dueAt: inDays(30), ownerUserId: userId }, `person:${userId}`);
    expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents, currency: 'USD', projectId, capitalCeilingCents: null, hoursCeiling: 200, now: new Date(now.getTime() - 60_000) })).ok).toBe(true);
    return g.id;
  }

  /** Brain's record of finished plans: 40 accepted plans like it, every one achieved (§95's MEASURED_RECORD path). */
  async function finishedPlans(): Promise<void> {
    const history = await createWorkstream({ projectId, title: 'history', intent: 'history', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    const at = new Date(now.getTime() - 86_400_000).toISOString();
    for (let i = 0; i < 40; i += 1) {
      await getDb().run(
        `INSERT INTO goal_plan_readings (id, workstream_id, digest, scenario_model_id, scenario_run_id, verdict, chosen_strategy, strategies, next_test, forecast, created_at) VALUES (?, ?, ?, NULL, NULL, 'RECOMMENDABLE', NULL, '[]', NULL, NULL, ?)`,
        [`gpr_e2e_${i}`, history.id, `d${i}`, at],
      );
      await getDb().run(
        `INSERT INTO goal_outcomes (id, workstream_id, reading_id, kind, achieved_cents, target_cents, detail, observed_at) VALUES (?, ?, ?, 'ACHIEVED', 100, 100, '{}', ?)`,
        [`gou_e2e_${i}`, history.id, `gpr_e2e_${i}`, at],
      );
    }
  }

  /**
   * One goal's journey: the workspace holds Brain's own sound campaign beside the owner's older
   * ones, a play with a written agreement is filed (and, with `small`, a small repeatable play the
   * plan models beside it), the goal's first reading is taken, then Brain's record of finished plans
   * arrives and the next reading is taken. Both readings are persisted, as the goal tick does.
   */
  async function journey(withSmall: boolean, withOther = false) {
    await proveCapabilities();
    const brainCampaign = { name: 'Brain · Agreed monthly reports', sent: 800, replies: 24, opportunities: 3, bounced: 8, brainOwned: true };
    instantlyRecord.value = {
      sent: GOAL_10K_RECORD.sent + brainCampaign.sent,
      replies: GOAL_10K_RECORD.replies + brainCampaign.replies,
      opportunities: GOAL_10K_RECORD.opportunities + brainCampaign.opportunities,
      bounced: GOAL_10K_RECORD.bounced + brainCampaign.bounced,
      campaigns: [...GOAL_10K_RECORD.campaigns, brainCampaign],
    };
    const agreed = await play('Agreed monthly reports', 400_000, '400 property managers are listed in the state directory; each orders monthly.');
    await insertAgreement({ projectId, opportunityId: agreed.id, amountCents: 1_200_000, currency: 'USD', deliverable: 'reports', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'email-e2e', recordedBy: 'PERSON', requestKey: 'agree-e2e' });
    // $4 a report to at most 200 buyers: its best case alone is under a tenth of the $10,000 that remains.
    const small = withSmall ? await play('Quarterly tenant surveys', 400, '5 property managers are listed in the town directory; each orders monthly.') : null;
    /*
     * A second found, executable play the portfolio may rank into `best` beside the agreed one. The planReady case
     * used to get its "other" members from constructed estimates, which state no channel and no fulfiller. Since glass
     * balls M3 (2026-12-05) those are admitted to no combination.
     */
    if (withOther) await play('Monthly vendor audits', 60_000, '300 property managers are listed in the state directory; each orders monthly.', 'One monthly vendor insurance audit');
    const id = await goal(1_000_000);

    // 1. A fresh goal's first reading: a complete chain, but no defensible probability yet.
    const first = (await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true }))!;
    expect(first.verdict).toBe('NEEDS_EVIDENCE');
    expect(first.acceptance.status).toBe('CANDIDATE_ONLY');
    // What materiality screens as too small to research, read as the goal tick's research would, right after this reading.
    const screened = (reading: PlanReading) => reading.considered.filter((o) => o.modelled && tooSmallForGoals(o.opportunityId) !== null).map((o) => o.title);
    const screenedAfterFirst = screened(first);
    expect((await notifyPlanReadyFor(id, first)).status).toBe('NOT_READY');
    // evidenceAuthority: Brain's own sound campaign beside the owner's defective ones informs the
    // estimate (COMPARABLE, the floor of the range), where the aggregate alone was CONTEXT_ONLY.
    expect(first.portfolio?.measuredRates?.assessment.authority).toBe('COMPARABLE');
    expect(first.portfolio?.measuredRates?.applied).toBe('FLOOR_OF_RANGE');
    expect(first.portfolio?.measuredRates?.assessment.replyRate).toBeCloseTo(24 / 800);

    // 2. Brain's record of finished plans arrives; the next reading accepts on it.
    await finishedPlans();
    const second = (await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true }))!;
    expect(second.acceptance.status).toBe('ACCEPTED');
    expect(second.acceptance.probability).toMatchObject({ basis: 'MEASURED_RECORD', sample: 40 });
    expect(second.verdict).toBe('RECOMMENDABLE');
    expect(second.acceptance.accepted!.opportunityIds).toEqual([agreed.id]);
    const screenedAfterSecond = screened(second);
    const statuses = (await listReadings(id)).map((row) => JSON.parse(row.forecast!).acceptance.status);
    expect(statuses).toEqual(expect.arrayContaining(['CANDIDATE_ONLY', 'ACCEPTED']));
    return { id, agreed, small, first, second, screenedAfterFirst, screenedAfterSecond };
  }

  it('materiality: an opening the plan models stays researchable on every reading, however small alone', async () => {
    const { first, second, small, screenedAfterFirst, screenedAfterSecond } = await journey(true);
    for (const reading of [first, second]) {
      const member = reading.considered.find((one) => one.opportunityId === small!.id)!;
      expect(member.modelled).toBe(true);
      // Under the floor alone: a tenth of the $10,000 that remains.
      expect(Math.max(member.supportedReach, member.potentialReach ?? 0)).toBeLessThan(1_000);
    }
    // Never screened TOO_SMALL_FOR_GOAL while a reading's plan stands on it — not on the reading
    // that needed evidence, and not on the one that accepted.
    expect(screenedAfterFirst).toEqual([]);
    expect(screenedAfterSecond).toEqual([]);
  }, 180_000);

  it('planReady: the accepted plan is judged on its own openings, not on the combination the portfolio ranked best', async () => {
    const { id, agreed, second } = await journey(false, true);
    const accepted = second.acceptance.accepted!.opportunityIds;
    // The production shape the defect lived in: the portfolio ranked another combination best.
    const bestIds = (second.portfolio?.best?.members ?? []).map((m) => m.opportunityId);
    const others = bestIds.filter((one) => !accepted.includes(one));
    expect(others.length).toBeGreaterThan(0);

    const { planReadyFacts } = await import('../server/services/goals/planReady.ts');
    const facts = await planReadyFacts(id, second);
    expect(facts.members.map((m) => m.opportunityId)).toEqual(accepted);
    const demand = second.portfolio!.demand.find((d) => d.opportunityId === agreed.id)!;
    expect(facts.members[0]!.unestablished).toEqual(demand.unestablished);
    expect(facts.acceptedSince).not.toBeNull();
    const judged = planReady(facts);
    for (const other of others) {
      const title = second.portfolio!.best!.members.find((m) => m.opportunityId === other)!.title.slice(0, 40);
      expect(String(judged.conditions.EVIDENCE_FOR_ASSUMPTIONS ?? '')).not.toContain(title);
    }

    // The bar is unchanged: without an independent review the accepted plan is still not announced.
    const told = await notifyPlanReadyFor(id, second);
    expect(told.status).toBe('NOT_READY');
    expect(told.conditions?.INDEPENDENTLY_REVIEWED).toBeTruthy();
  }, 180_000);

  async function notifyPlanReadyFor(goalId: string, reading: PlanReading) {
    const { notifyPlanReady } = await import('../server/services/goals/planReady.ts');
    return notifyPlanReady(goalId, reading);
  }
});
