/**
 * A rough cash goal, modelled from real rows, judged by an evidence gate.
 *
 * The journeys are the brief's: unknown economics is refused a recommendation;
 * a bigger deal that settles after the deadline loses to a smaller fast one; a
 * plan that ties up more money than allowed is not viable; payments that have
 * not settled do not complete a settled-cash goal; and a plan with every link
 * established and cautious numbers that reach the target is recommendable.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { insertAgreement } from '../server/repos/cashJourney.ts';
import { recordMoney } from '../server/repos/cashLedger.ts';
import { createWorkstream, getWorkstream, listLinks } from '../server/repos/register.ts';
import { setTerms } from '../server/services/goals/decide.ts';
import { readTarget, setTarget } from '../server/services/goals/target.ts';
import { advanceGoalPlans, listReadings, PLAN_EVIDENCE_FLOOR_MS, PLAN_REFRESH_MS, planDue, readGoalPlan, recordGoalOutcome, requestGoalPlanPass, stepAsNextTest, type PlanReading } from '../server/services/goals/plan.ts';
import { MAX_MODEL_OPPORTUNITIES } from '../server/services/cash/goalScenario.ts';
import { listRounds } from '../server/repos/cashDiscovery.ts';
import { getCandidate } from '../server/repos/russellCandidates.ts';
import { linkWorkstream } from '../server/repos/register.ts';
import { recordAction } from '../server/repos/cashActions.ts';
import { createAuthority } from '../server/repos/cashAuthority.ts';
import { goalSpendingRefusal, spendingRuleSentence } from '../server/services/goals/spending.ts';
import { assembleGoals } from '../server/services/goals/model.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import { proveCapabilities } from '../server/services/cash/deliverables/capabilities.ts';
import type { CashOpportunity } from '../server/domain/types.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
const now = new Date();
const inDays = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString();

/** The evidence gate's verdict on the chosen strategy; the reading's verdict follows the one adopted plan (C-6). */
function gateVerdict(reading: PlanReading): string | undefined {
  return reading.strategies.find((one) => one.key === reading.chosen)?.verdict;
}
/** The evidence gate's next test on the chosen strategy; the reading's next step is the adopted plan's when it is reconstructed. */
function gateNext(reading: PlanReading): PlanReading['nextTest'] {
  if (reading.adoption.source === 'RECONSTRUCTED') {
    const gate = reading.strategies.find((one) => one.key === reading.chosen)?.nextTest ?? null;
    // The adopted plan's first step, unless the owner's own decision about the goal (how much may be committed) comes first.
    expect(reading.nextTest).toEqual(gate?.by === 'PERSON' && gate.link === 'ECONOMICS' ? gate : stepAsNextTest(reading.steps[0]!, reading.reconstruction ?? null));
    return gate;
  }
  return reading.nextTest;
}

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (
    await createUser({ email: `goal-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })
  ).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function fact(o: CashOpportunity, field: string, value: string, kind: 'EVIDENCE' | 'PERSON' = 'EVIDENCE'): Promise<void> {
  await recordCardFact({ projectId, opportunityId: o.id, field, kind, value, claimId: kind === 'EVIDENCE' ? `clm_${field}_${o.id}` : null, decidedBy: kind === 'EVIDENCE' ? 'BRAIN' : 'PERSON' });
}

/** A qualified, repeatable play with the given economics. */
async function play(input: { title: string; priceCents: number; days?: number; capitalCents?: number; hours?: number; costCents?: number; reach?: boolean; signal?: boolean; volume?: string | null }): Promise<CashOpportunity> {
  const o = await createOpportunity({
    projectId,
    cashModeId,
    ownerUserId: userId,
    title: input.title,
    mechanism: 'PRODUCTIZED_SERVICE',
    currency: 'USD',
    sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`,
    opportunitySignal: 'RECURRING_OUTSOURCED_WORK',
    source: 'A publisher',
    requiredCapabilities: ['PRODUCE_SPREADSHEET'],
  });
  await fact(o, CAPTURE_KEY, 'Sell a monthly report to each buyer.');
  await fact(o, 'payer', 'Property managers');
  await fact(o, 'delivery', 'A spreadsheet Brain produces.');
  await updateOpportunity(o.id, {
    payer: 'Property managers',
    price_cents: input.priceCents,
    offer_scope: 'One monthly report',
    reachable_channel: input.reach === false ? null : 'Published business email addresses',
    buying_signal: input.signal === false ? null : 'Posted asking for this report',
    signal_observed_at: input.signal === false ? null : inDays(-3),
    peak_funding_cents: input.capitalCents ?? null,
    human_hours: input.hours ?? null,
  });
  await fact(o, 'price', `$${input.priceCents / 100}`);
  if (input.days !== undefined) await fact(o, 'timeToFirstCash', `${input.days} days`);
  if (input.costCents !== undefined) await fact(o, 'directCosts', `$${input.costCents / 100}`);
  if (input.capitalCents !== undefined) await fact(o, 'exposure', `$${input.capitalCents / 100}`);
  // Established by default, so each test exercises the link it names; the
  // market-volume link has its own tests.
  if (input.volume !== null) await fact(o, 'buyerVolume', input.volume ?? '400 property managers are listed in the state directory; each orders monthly.');
  return o;
}

async function goal(amountCents: number, capitalCents: number | null = null, days = 30, metric: 'SETTLED_CASH' | 'COLLECTED_CASH' = 'SETTLED_CASH'): Promise<string> {
  const g = await createWorkstream({ projectId, title: 'Collect cash fast', intent: 'Collect settled cash within the window.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  await setTerms(g.id, { dueAt: inDays(days), ownerUserId: userId }, `person:${userId}`);
  // One live target per figure on a project ledger (G-7): a test reading a second variant of the same figure retires the first.
  await getDb().run(`UPDATE workstreams SET cancelled_at = ? WHERE target_project_id = ? AND target_metric = ? AND cancelled_at IS NULL AND id <> ?`, [now.toISOString(), projectId, metric, g.id]);
  const set = await setTarget({ goal: (await getWorkstream(g.id))!, metric, amountCents, currency: 'USD', projectId, capitalCeilingCents: capitalCents, hoursCeiling: 200, now: new Date(now.getTime() - 60_000) });
  expect(set.ok).toBe(true);
  return g.id;
}

describe('a target is read from the ledger, never from promises', () => {
  it('counts only settled money, names what it left out, and completes the goal only at the target', async () => {
    const id = await goal(100_000);
    const key = () => `k${Math.random().toString(36).slice(2, 10)}`;
    await recordMoney({ projectId, kind: 'PIPELINE_AGREED', amountCents: 80_000, currency: 'USD', recordedBy: 'PERSON', idempotencyKey: key() });
    await recordMoney({ projectId, kind: 'CUSTOMER_PAYMENT', amountCents: 60_000, currency: 'USD', recordedBy: 'PERSON', idempotencyKey: key(), verifiedReference: 'pi_1' });
    let reading = (await readTarget((await getWorkstream(id))!))!;
    expect(reading.achievedCents).toBe(0);
    expect(reading.achieved).toBe(false);
    expect(reading.notCounted.map((one) => one.label).join(' ')).toMatch(/pipeline.*settled/);
    expect((await assembleGoals({ projectIds: [projectId] })).goals.find((one) => one.id === id)!.lifecycle).toBe('ACTIVE');

    await recordMoney({ projectId, kind: 'SETTLEMENT', amountCents: 100_000, currency: 'USD', recordedBy: 'PERSON', idempotencyKey: key(), verifiedReference: 'po_1' });
    reading = (await readTarget((await getWorkstream(id))!))!;
    expect(reading).toMatchObject({ achievedCents: 100_000, achieved: true, remainingCents: 0 });
    const view = (await assembleGoals({ projectIds: [projectId] })).goals.find((one) => one.id === id)!;
    expect(view.lifecycle).toBe('COMPLETE');
    expect(view.lifecycleReason).toMatch(/ledger shows 1000/);
  });

  it('refuses a target it cannot count honestly', async () => {
    const g = await createWorkstream({ projectId, title: 'x', intent: 'x', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    const w = (await getWorkstream(g.id))!;
    expect((await setTarget({ goal: w, metric: 'BOOKINGS', amountCents: 1, currency: 'USD', projectId })).ok).toBe(false);
    expect((await setTarget({ goal: w, metric: 'SETTLED_CASH', amountCents: 0, currency: 'USD', projectId })).ok).toBe(false);
    expect((await setTarget({ goal: w, metric: 'SETTLED_CASH', amountCents: 1, currency: 'USD', projectId: 'prj_nope' })).ok).toBe(false);
  });
});

describe('the gate', () => {
  it('withholds a recommendation when nobody has asked a buyer, names the test and who can run it', async () => {
    await play({ title: 'Monthly owner reports', priceCents: 50_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    const id = await goal(200_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    // The gate's own test on the strategy (C-6: the reading's next step is the adopted plan's).
    const gateTest = gateNext(reading);
    expect(gateTest?.link).toBe('CONVERSION');
    // No commercial grant exists, so a person has to allow the test.
    expect(gateTest?.by).toBe('PERSON');
    expect(gateTest?.blocker).toMatch(/CONTACT_BUYER/);
    expect(reading.measuredChance).toBeNull();
    // Unknown agreement rates are swept: coverage, never a probability.
    expect(reading.strategies[0]!.sweep.probabilistic).toBe(false);
  });

  it('is not fooled by detail: more prose changes nothing', async () => {
    const o = await play({ title: 'Monthly owner reports', priceCents: 50_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    const id = await goal(200_000);
    const before = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    await updateOpportunity(o.id, { economics_note: 'We are extremely confident: 95% of buyers will say yes. '.repeat(20) });
    await fact(o, 'recommendation', 'Certain to succeed.', 'PERSON');
    const after = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(after.verdict).toBe(before.verdict);
    expect(after.nextTest?.link).toBe(before.nextTest?.link);
  });

  it('lets a smaller fast plan beat a bigger one that settles after the deadline', async () => {
    await play({ title: 'Big contract paid in 45 days', priceCents: 1_500_000, days: 45, capitalCents: 0, hours: 10, costCents: 10_000 });
    await play({ title: 'Quick reports paid in a week', priceCents: 300_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    const id = await goal(1_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 4_000 }))!;
    const big = reading.strategies.find((one) => one.label.includes('Big contract'))!;
    const quick = reading.strategies.find((one) => one.label.includes('Quick reports'))!;
    expect(big.verdict).toBe('NOT_VIABLE');
    expect(big.constraintsFailed.join(' ')).toMatch(/settles in 45 days/);
    expect(quick.verdict).not.toBe('NOT_VIABLE');
    expect(reading.chosen).not.toBe(big.key);
  });

  it('marks a plan not viable when it ties up more money than allowed', async () => {
    await play({ title: 'Needs stock up front', priceCents: 1_200_000, days: 7, capitalCents: 400_000, hours: 3, costCents: 2_000 });
    const id = await goal(1_000_000, 50_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    // Not viable either way: with one buyer shown the shortfall reads as unresearched volume (NEEDS_EVIDENCE, #1459).
    expect(['NOT_VIABLE', 'NEEDS_EVIDENCE']).toContain(gateVerdict(reading));
    expect(reading.strategies[0]!.constraintsFailed.join(' ')).toMatch(/more than the 500 the owner said this goal may commit/);
  });

  it('a complete chain for a goal stating no likelihood qualifies on structure, and the committee still holds it for its required model challenge', async () => {
    // Fulfilment is a real proof: Brain renders and verifies a sample of the deliverable.
    expect((await proveCapabilities()).SPREADSHEET.available).toBe(true);
    const o = await play({ title: 'Agreed monthly reports', priceCents: 400_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    await insertAgreement({ projectId, opportunityId: o.id, amountCents: 1_200_000, currency: 'USD', deliverable: 'reports', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'email-1', recordedBy: 'PERSON', requestKey: 'agree-1' });
    const id = await goal(1_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true }))!;
    // The goal states no likelihood, so none is required (F-04, INT-PLANNER-READINESS): the missing record of earlier
    // plans is no longer what holds a structurally complete plan back — no "point reading" shortfall is raised.
    expect(reading.strategies[0]!.chainComplete).toBe(true);
    expect(reading.strategies[0]!.links.every((one) => one.ok)).toBe(true);
    expect(reading.measuredChance).toBeNull();
    expect(reading.acceptance.required).toBeNull();
    expect(reading.acceptance.shortfalls.join(' ')).not.toMatch(/point reading|too few finished accepted plans/);
    // The investment committee (§117) can only take an acceptance away, and here it does: this plan earns a deep
    // review and its independent model challenge has not answered. No gate is lowered and no probability is claimed.
    expect(reading.committee?.tier).toBe('FULL');
    expect(reading.committee?.blocks).toBe(true);
    expect(reading.acceptance.status).toBe('CANDIDATE_ONLY');
    expect(reading.acceptance.shortfalls.join(' ')).toMatch(/committee SKEPTIC has not settled the independent model challenge/);
    expect(reading.acceptance.probability).toBeNull();
    expect(reading.acceptance.accepted).toBeNull();
    expect(reading.acceptance.candidate?.opportunityIds).toContain(o.id);
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    // The candidate is still pursued — it is the strongest provisional plan.
    expect((await listLinks(id)).some((one) => one.kind === 'OPPORTUNITY' && one.ref === o.id && one.relation === 'PURSUES')).toBe(true);
    expect(reading.scenarioRunId).toBeTruthy();
    // The persisted reading records the acceptance, not just the verdict.
    const row = (await listReadings(id))[0]!;
    expect(row.verdict).toBe('NEEDS_EVIDENCE');
    expect(JSON.parse(row.forecast!).acceptance.status).toBe('CANDIDATE_ONLY');
  });

  it('a goal stating a likelihood keeps the complete chain a candidate without a defensible probability: a point reading is not one', async () => {
    await proveCapabilities();
    const o = await play({ title: 'Agreed monthly reports', priceCents: 400_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    await insertAgreement({ projectId, opportunityId: o.id, amountCents: 1_200_000, currency: 'USD', deliverable: 'reports', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'email-2', recordedBy: 'PERSON', requestKey: 'agree-2' });
    const g = await createWorkstream({ projectId, title: 'Collect cash fast', intent: 'Collect settled cash within the window with a 90% chance of reaching the target.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    await setTerms(g.id, { dueAt: new Date(now.getTime() + 30 * 86_400_000).toISOString(), ownerUserId: userId }, `person:${userId}`);
    expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 1_000_000, currency: 'USD', projectId, capitalCeilingCents: null, hoursCeiling: 200, now: new Date(now.getTime() - 60_000) })).ok).toBe(true);
    const reading = (await readGoalPlan({ goalId: g.id, evaluations: 2_000, persist: true }))!;
    expect(reading.acceptance.required).toBe(0.9);
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    expect(reading.strategies.some((one) => one.verdict === 'RECOMMENDABLE')).toBe(false);
    expect(reading.acceptance.status).toBe('CANDIDATE_ONLY');
    expect(reading.acceptance.probability).toBeNull();
    expect(reading.acceptance.accepted).toBeNull();
    expect(reading.acceptance.candidate?.opportunityIds).toContain(o.id);
    expect(reading.acceptance.shortfalls.join(' ')).toMatch(/point reading, not a 90% probability/);
    expect(reading.summary).toMatch(reading.adoption.source === 'RECONSTRUCTED' ? /^The plan is the reconstruction/ : /qualified candidate, not an accepted plan/);
    expect(reading.strategies[0]!.chainComplete).toBe(true);
    // Keeps constructing, modifying and comparing while nothing is accepted.
    expect(reading.needsMoreOpenings).toBe(true);
    expect(reading.measuredChance).toBeNull();
    const row = (await listReadings(g.id))[0]!;
    expect(row.verdict).toBe('NEEDS_EVIDENCE');
    expect(JSON.parse(row.forecast!).acceptance.status).toBe('CANDIDATE_ONLY');
  });

  it('accepts the same plan only once this Brain measured a 90% record of plans like it', async () => {
    await proveCapabilities();
    const o = await play({ title: 'Agreed monthly reports', priceCents: 400_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    await insertAgreement({ projectId, opportunityId: o.id, amountCents: 1_200_000, currency: 'USD', deliverable: 'reports', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'email-9', recordedBy: 'PERSON', requestKey: 'agree-9' });
    // 40 earlier accepted plans, every one achieved: Wilson lower bound ≈ 0.91.
    const history = await createWorkstream({ projectId, title: 'history', intent: 'history', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    const at = new Date(now.getTime() - 86_400_000).toISOString();
    for (let i = 0; i < 40; i += 1) {
      await getDb().run(
        `INSERT INTO goal_plan_readings (id, workstream_id, digest, scenario_model_id, scenario_run_id, verdict, chosen_strategy, strategies, next_test, forecast, created_at) VALUES (?, ?, ?, NULL, NULL, 'RECOMMENDABLE', NULL, '[]', NULL, NULL, ?)`,
        [`gpr_hist_${i}`, history.id, `d${i}`, at],
      );
      await getDb().run(
        `INSERT INTO goal_outcomes (id, workstream_id, reading_id, kind, achieved_cents, target_cents, detail, observed_at) VALUES (?, ?, ?, 'ACHIEVED', 100, 100, '{}', ?)`,
        [`gou_hist_${i}`, history.id, `gpr_hist_${i}`, at],
      );
    }
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    expect(reading.measuredChance!.lowerBound).toBeGreaterThanOrEqual(0.9);
    expect(reading.acceptance.status).toBe('ACCEPTED');
    expect(reading.acceptance.probability).toMatchObject({ basis: 'MEASURED_RECORD', sample: 40 });
    expect(reading.verdict).toBe('RECOMMENDABLE');
  });

  it('does not let one buyer saying yes stand for a rate: a smaller agreement still needs evidence', async () => {
    const o = await play({ title: 'One agreed, more needed', priceCents: 400_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    await insertAgreement({ projectId, opportunityId: o.id, amountCents: 400_000, currency: 'USD', deliverable: 'reports', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'email-2', recordedBy: 'PERSON', requestKey: 'agree-2' });
    const id = await goal(1_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    expect(gateNext(reading)?.link).toBe('CONVERSION');
  });

  it('records a reading only when the conclusion changes, and the outcome once', async () => {
    await play({ title: 'Monthly owner reports', priceCents: 50_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    const id = await goal(100_000);
    await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true });
    await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true });
    expect(await listReadings(id)).toHaveLength(1);
    expect((await listReadings(id))[0]!.scenario_run_id).toBeTruthy();

    // Not met by the due date: recorded as missed, once, and kept.
    const late = new Date(now.getTime() + 40 * 86_400_000);
    expect(await recordGoalOutcome(id, late)).toBe('MISSED');
    expect(await recordGoalOutcome(id, late)).toBeNull();
    const rows = await getDb().all<{ kind: string }>('SELECT kind FROM goal_outcomes WHERE workstream_id = ?', [id]);
    expect(rows.map((one) => one.kind)).toEqual(['MISSED']);
  });

  it('stays inside the engine limits however many openings there are', async () => {
    for (let i = 0; i < 9; i += 1) await play({ title: `Opening ${i}`, priceCents: 50_000 + i, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    const id = await goal(1_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(reading.refusal).toBeNull();
    expect(reading.strategies.length).toBeGreaterThan(1);
    expect(reading.excluded.filter((one) => one.reason.includes('openings in one model')).length).toBeGreaterThan(0);
  });

  it('never gives a slot to an opening that has already closed', async () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    for (let i = 0; i < 4; i += 1) {
      const closed = await play({ title: `Closed ${i}`, priceCents: 90_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
      await getDb().run('UPDATE cash_opportunities SET expires_at = ? WHERE id = ?', [yesterday, closed.id]);
    }
    await play({ title: 'Still open', priceCents: 50_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    const id = await goal(1_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(reading.excluded.filter((one) => one.reason.startsWith('closed on'))).toHaveLength(4);
    expect(reading.excluded.some((one) => one.title === 'Still open')).toBe(false);
  });

  it('says why there is nothing to model rather than inventing a plan', async () => {
    const id = await goal(100_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 1_000 }))!;
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    expect(reading.refusal).toMatch(/no live opportunity/);
    expect(reading.strategies).toEqual([]);
  });

  it('runs on the tick without a person and does not run again inside the refresh window', async () => {
    await play({ title: 'Monthly owner reports', priceCents: 50_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    const id = await goal(100_000);
    expect((await advanceGoalPlans(now)).read).toBe(1);
    expect((await advanceGoalPlans(new Date(now.getTime() + 60_000))).read).toBe(0);
    expect(await listReadings(id)).toHaveLength(1);
  });

  it('reads at most one goal per pass when throttled under pressure, and the next pass reads the other', async () => {
    await play({ title: 'Monthly owner reports', priceCents: 50_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    await goal(100_000);
    // Two live goals on one ledger read different figures (G-7 refuses two of one figure).
    await goal(200_000, null, 30, 'COLLECTED_CASH');
    expect((await advanceGoalPlans(now, { maxReads: 1 })).read).toBe(1);
    expect((await advanceGoalPlans(new Date(now.getTime() + 60_000), { maxReads: 1 })).read).toBe(1);
    expect((await advanceGoalPlans(new Date(now.getTime() + 120_000), { maxReads: 1 })).read).toBe(0);
  });

  it('re-reads the plan as soon as an opening arrives, not on the next half-hour, and only when something changed', async () => {
    await play({ title: 'Monthly owner reports', priceCents: 50_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    await goal(100_000);
    // A reading is stamped with the real clock, so the times here start from this test, not from the
    // file's load: on a slow Postgres shard over a minute passed before this ran, and "three minutes
    // later" landed inside the two-minute evidence floor (Postgres suite 42189614746, 42183325704).
    const start = new Date();
    const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
    expect((await advanceGoalPlans(start)).read).toBe(1);
    // Past the floor, nothing new: no scenario run spent re-reading the same rows.
    // Minutes well past the floor, because the first run is stamped with real time,
    // and a loaded Postgres shard can spend a minute getting here (2026-11-06 flake).
    expect((await advanceGoalPlans(at(10))).read).toBe(0);
    // New evidence: a harvested opening. Read on this pass, well inside the half-hour.
    await play({ title: 'Quarterly tenant surveys', priceCents: 40_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    const pass = await advanceGoalPlans(at(12));
    expect(pass).toMatchObject({ read: 1, onEvidence: 1 });
    // Read once for that evidence, not again until something else moves.
    expect((await advanceGoalPlans(at(15))).read).toBe(0);
  });

  it('resumes the goal the moment a repair clears a gap: the plan is read at once and the resume is a row', async () => {
    await play({ title: 'Monthly owner reports', priceCents: 50_000, days: 7, capitalCents: 0, hours: 3, costCents: 2_000 });
    const id = await goal(100_000);
    expect((await advanceGoalPlans(now)).read).toBe(1);
    // One minute later nothing is due: inside the evidence floor and the refresh window.
    expect((await advanceGoalPlans(new Date(now.getTime() + 60_000))).read).toBe(0);
    // The hourly capability check finds COMPUTE.DATABASE no longer blocking the goal.
    requestGoalPlanPass(id, 'COMPUTE.DATABASE');
    const pass = await advanceGoalPlans(new Date(now.getTime() + 90_000));
    expect(pass).toMatchObject({ read: 1, resumed: 1 });
    const events = await getDb().all<{ kind: string; detail: string }>(
      "SELECT kind, detail FROM workstream_events WHERE workstream_id = ? AND kind = 'GOAL_RESUMED_AFTER_REPAIR'",
      [id],
    );
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.detail).cleared).toBe('COMPUTE.DATABASE');
    // Once: the request is spent.
    expect((await advanceGoalPlans(new Date(now.getTime() + 120_000))).resumed).toBe(0);
  });
});

describe('when a plan is due (pure)', () => {
  const base = { now: 10 * 60_000, lastInputs: 'a' };
  it('reads a goal never read, and after the half-hour whatever changed', () => {
    expect(planDue({ ...base, since: 0, inputs: null })).toBe('FIRST');
    expect(planDue({ ...base, now: PLAN_REFRESH_MS + 1, since: 1, inputs: 'a' })).toBe('REFRESH');
  });
  it('reads early only past the floor and only on changed inputs', () => {
    expect(planDue({ ...base, since: base.now - PLAN_EVIDENCE_FLOOR_MS + 1, inputs: 'b' })).toBeNull();
    expect(planDue({ ...base, since: base.now - PLAN_EVIDENCE_FLOOR_MS, inputs: 'a' })).toBeNull();
    expect(planDue({ ...base, since: base.now - PLAN_EVIDENCE_FLOOR_MS, inputs: 'b' })).toBe('EVIDENCE');
    // Unknown after a restart counts as changed.
    expect(planDue({ ...base, since: base.now - PLAN_EVIDENCE_FLOOR_MS, inputs: 'a', lastInputs: undefined })).toBe('EVIDENCE');
  });
});


/** A one-off opening: one buyer, one deal, no deliverable of Brain's required. */
async function oneOff(input: { title: string; priceCents: number; days?: number | null; hours?: number; costCents?: number; capitalCents?: number; fulfilledBy?: { who: string; kind: 'PERSON' | 'EVIDENCE' | 'RECOMMENDATION' } }): Promise<CashOpportunity> {
  const o = await createOpportunity({
    projectId,
    cashModeId,
    ownerUserId: userId,
    title: input.title,
    mechanism: 'SUPPLY_DEMAND_MISMATCH',
    currency: 'USD',
    sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`,
    opportunitySignal: 'PAID_TASK_OR_CONTRACT',
    source: 'A publisher',
    requiredCapabilities: [],
  });
  await fact(o, CAPTURE_KEY, 'Arrange it for the buyer for a fee.');
  await fact(o, 'payer', 'The shipper');
  await updateOpportunity(o.id, {
    payer: 'The shipper',
    price_cents: input.priceCents,
    offer_scope: 'Arrange one load',
    reachable_channel: 'The posted contact on the load board',
    buying_signal: 'Posted this week',
    signal_observed_at: inDays(-2),
    peak_funding_cents: input.capitalCents ?? 0,
    human_hours: input.hours ?? 2,
    fulfillment_owner: input.fulfilledBy?.who ?? null,
  });
  await fact(o, 'price', `$${input.priceCents / 100}`);
  if (input.days !== null) await fact(o, 'timeToFirstCash', `${input.days ?? 5} days`);
  await fact(o, 'directCosts', `$${(input.costCents ?? 1_000) / 100}`);
  await fact(o, 'exposure', `$${(input.capitalCents ?? 0) / 100}`);
  if (input.fulfilledBy) {
    await recordCardFact({
      projectId,
      opportunityId: o.id,
      field: 'fulfillment',
      kind: input.fulfilledBy.kind,
      value: input.fulfilledBy.who,
      claimId: input.fulfilledBy.kind === 'EVIDENCE' ? `clm_ful_${o.id}` : null,
      decidedBy: input.fulfilledBy.kind === 'PERSON' ? 'PERSON' : 'BRAIN',
      ...(input.fulfilledBy.kind === 'RECOMMENDATION' ? { basis: 'b', assumptions: 'a', uncertainty: 'c' } : {}),
    });
  }
  return o;
}

describe("a goal's own resources, combinations and reach (2026-10-28)", () => {
  it('does not treat unstated capital as zero, and asks the owner rather than refusing', async () => {
    const o = await play({ title: 'Stock bought then resold', priceCents: 1_200_000, days: 7, capitalCents: 400_000, hours: 3, costCents: 2_000 });
    await insertAgreement({ projectId, opportunityId: o.id, amountCents: 1_200_000, currency: 'USD', deliverable: 'stock', acceptanceCondition: 'delivered', evidenceKind: 'WRITTEN_ACCEPTANCE', evidenceRef: 'po-1', recordedBy: 'PERSON', requestKey: 'agree-stock' });
    await proveCapabilities();

    // Nobody said how much may be committed: no ceiling to break, and a question for the owner.
    const unstated = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    expect(unstated.target.capitalCeilingCents).toBeNull();
    expect(unstated.strategies[0]!.constraintsFailed.join(' ')).not.toMatch(/ties up/);
    expect(unstated.verdict).toBe('NEEDS_EVIDENCE');
    expect(unstated.nextTest).toMatchObject({ link: 'ECONOMICS', by: 'PERSON' });
    expect(unstated.nextTest!.test).toMatch(/ties up about 4000 USD/);

    // The owner says more may be used: the same plan qualifies on every link — a candidate,
    // not an accepted plan, until a calibrated 90% supports it (owner, 2026-11-09).
    const roomy = (await readGoalPlan({ goalId: await goal(1_000_000, 1_000_000), evaluations: 2_000 }))!;
    expect(roomy.strategies[0]!.chainComplete).toBe(true);
    expect(roomy.acceptance.status).toBe('CANDIDATE_ONLY');
    expect(roomy.verdict).toBe('NEEDS_EVIDENCE');
    // The owner says less: not viable, and it says why.
    const tight = (await readGoalPlan({ goalId: await goal(1_000_000, 100_000), evaluations: 2_000 }))!;
    expect(gateVerdict(tight)).toBe('NOT_VIABLE');
    expect(tight.strategies[0]!.constraintsFailed.join(' ')).toMatch(/ties up 4000 USD, more than the 1000/);
  }, 120_000);

  it('keeps what the owner has to work with on the goal, as context and never as permission', async () => {
    const g = await createWorkstream({ projectId, title: 'g', intent: 'g', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    const set = await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 100_000, currency: 'USD', projectId, resources: 'A box truck, two helpers on weekends, a contact at a regional liquidator' });
    expect(set.ok).toBe(true);
    expect((await readTarget((await getWorkstream(g.id))!))!.resources).toMatch(/box truck/);
  });

  it('combines openings by what each actually offers, with no fixed count or split', async () => {
    await oneOff({ title: 'Refrigerated load to Chicago', priceCents: 600_000, fulfilledBy: { who: 'A partner carrier', kind: 'PERSON' } });
    await oneOff({ title: 'Machinery finder fee', priceCents: 500_000, fulfilledBy: { who: 'The dealer handles the sale', kind: 'EVIDENCE' } });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 4_000 }))!;
    const singles = reading.strategies.filter((one) => one.key.startsWith('only_'));
    // Alone, neither reaches: either it cannot reach at the prices shown, or — one buyer shown and nobody has looked for
    // others — the shortfall is the market's volume to research (planning-system release 02, repair cycle 5, #1459).
    expect(singles.every((one) => one.constraintsFailed.some((why) => /cannot reach/.test(why)) || one.links.some((l) => l.link === 'MARKET_VOLUME' && !l.ok))).toBe(true);
    const combined = reading.strategies.find((one) => one.key.startsWith('combine_'))!;
    expect(combined.opportunityIds).toHaveLength(2);
    expect(combined.constraintsFailed.join(' ')).not.toMatch(/cannot reach/);
    // The combination reaches the target on paper, but nothing is established
    // yet, so it is not a realistic plan and Brain keeps looking.
    expect(reading.verdict).not.toBe('RECOMMENDABLE');
    expect(reading.needsMoreOpenings).toBe(true);
    // Delivered by somebody other than Brain, named by a person and by a source.
    expect(combined.links.find((one) => one.link === 'FULFILMENT')!.ok).toBe(true);
  });

  it('one opening may carry the whole goal, and then nothing is combined for its own sake', async () => {
    await oneOff({ title: 'One large brokered sale', priceCents: 2_000_000 });
    await oneOff({ title: 'A small extra job', priceCents: 50_000 });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    const combined = reading.strategies.find((one) => one.key === 'combine_reach');
    // Largest reach first covers the goal alone, so that combination is not built.
    expect(combined).toBeUndefined();
    expect(reading.strategies.find((one) => one.label.includes('One large'))!.constraintsFailed.join(' ')).not.toMatch(/cannot reach/);
  });

  it("does not count Brain's own guess at who fulfils it as a way to deliver", async () => {
    await oneOff({ title: 'Guessed fulfiller', priceCents: 2_000_000, fulfilledBy: { who: 'Some carrier, probably', kind: 'RECOMMENDATION' } });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    expect(reading.strategies[0]!.links.find((one) => one.link === 'FULFILMENT')).toMatchObject({ ok: false, basis: 'nobody has established who would do the work' });
  });

  it('gives the slots to what could reach the goal, not to whatever is newest', async () => {
    await oneOff({ title: 'The one that matters', priceCents: 900_000 });
    for (let i = 0; i < 5; i += 1) await oneOff({ title: `Tiny job ${i}`, priceCents: 1_000 + i });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    expect(reading.strategies.some((one) => one.label.includes('The one that matters'))).toBe(true);
    expect(reading.excluded.some((one) => one.title === 'The one that matters')).toBe(false);
  });

  it('looks for more when what it holds cannot reach the goal, through ordinary discovery, once a day', async () => {
    await oneOff({ title: 'Too small', priceCents: 30_000 });
    const g = await createWorkstream({ projectId, title: 'Ten thousand in a month', intent: 'x', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    await setTerms(g.id, { dueAt: inDays(30), ownerUserId: userId }, `person:${userId}`);
    await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 1_000_000, currency: 'USD', projectId, resources: 'a box truck and two weekend helpers' });

    const all = async () => (await listRounds(projectId)).filter((one) => one.bucketId.startsWith(`goal-${g.id}-`));
    // Lens rounds ask the world; `-mx-` rounds ask about arrangements Brain constructed (§81).
    const mine = async () => (await all()).filter((one) => !one.bucketId.includes('-mx-'));
    const first = await advanceGoalPlans(now);
    expect(first.asked).toBe(1);
    expect(first.constructed).toBe(1);
    expect((await all()).filter((one) => one.bucketId.includes('-mx-'))).toHaveLength(1);
    const rounds = await mine();
    expect(rounds.map((one) => one.bucketId)).toEqual([`goal-${g.id}-open`]);
    // The round is the goal's own work, so the goal's rank reaches its bins.
    expect(
      (await listLinks(g.id)).some((one) => one.kind === 'CANDIDATE' && one.ref === rounds[0]!.candidateId && one.relation === 'PURSUES'),
    ).toBe(true);
    const statement = (await getCandidate(rounds[0]!.candidateId))!.statement;
    expect(statement).toMatch(/any way at all, in any market, industry or arrangement/);
    expect(statement).toMatch(/reach at most USD 300/);
    expect(statement).toMatch(/look for different kinds: "Too small"/);
    expect(statement).toMatch(/box truck/);
    expect(statement).toMatch(/has not said how much of their own capital/);

    // Each later read asks from a different angle, never the same one twice at once…
    for (let i = 1; i <= 4; i += 1) await advanceGoalPlans(new Date(now.getTime() + i * 31 * 60_000));
    const lenses = (await mine()).map((one) => one.bucketId.slice(`goal-${g.id}-`.length));
    expect(lenses.sort()).toEqual(['consumer', 'open']);
    // …and no more than three are open at once, constructed rounds included.
    expect((await all()).filter((one) => one.state === 'OPEN')).toHaveLength(3);
    // Three is how many run at once, not how many are asked: when one settles,
    // a new angle is asked in its place.
    const settled = (await mine()).find((one) => one.bucketId.endsWith('-open'))!;
    await getDb().run(`UPDATE cash_discovery_rounds SET state = 'HARVESTED', found = 0, harvested_at = ? WHERE candidate_id = ?`, [now.toISOString(), settled.candidateId]);
    await advanceGoalPlans(new Date(now.getTime() + 6 * 31 * 60_000));
    const after = (await mine()).map((one) => one.bucketId.slice(`goal-${g.id}-`.length));
    expect(after.sort()).toEqual(['brokerage', 'consumer', 'open']);
  });
});


describe("the owner's pace: a test stage before money arrives, then spread over the month (2026-10-28)", () => {
  async function pacedGoal(): Promise<string> {
    const g = await createWorkstream({ projectId, title: 'Ten thousand this month', intent: 'x', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    await setTerms(g.id, { dueAt: inDays(30), ownerUserId: userId }, `person:${userId}`);
    const set = await setTarget({
      goal: (await getWorkstream(g.id))!,
      metric: 'SETTLED_CASH',
      amountCents: 1_000_000,
      currency: 'USD',
      projectId,
      capitalCeilingCents: 300_000,
      capitalBeforeProofCents: 30_000,
      capitalPerWeekCents: 75_000,
      now: new Date(now.getTime() - 60_000),
    });
    expect(set.ok).toBe(true);
    return g.id;
  }
  async function pursued(goalId: string, title: string, capitalCents: number, executing = false, priceCents = 400_000): Promise<CashOpportunity> {
    const o = await oneOff({ title, priceCents, capitalCents });
    await linkWorkstream({ workstreamId: goalId, kind: 'OPPORTUNITY', ref: o.id, relation: 'PURSUES', recordedBy: 'PERSON' });
    if (executing) {
      await getDb().run(`UPDATE cash_opportunities SET state = 'EXECUTING' WHERE id = ?`, [o.id]);
      const grant = await createAuthority({ projectId, ownerUserId: userId, createdByUserId: userId, name: 'g', allowedActions: ['CONTACT_BUYER'], prohibitions: [], maxCommittedCents: 1_000_000, maxPerActionCents: 1_000_000, maxConcurrent: 5, currency: 'USD' });
      await recordAction({ projectId, opportunityId: o.id, authorityId: grant.id, action: 'CONTACT_BUYER', performedBy: 'PERSON', detail: 'started', confirmedBy: userId, requestKey: `start-${o.id}` });
    }
    return o;
  }

  it('holds spending to the test stage until a customer payment arrives', async () => {
    const id = await pacedGoal();
    const small = await pursued(id, 'A small test campaign', 20_000);
    const big = await pursued(id, 'The full campaign', 150_000);
    expect(await goalSpendingRefusal({ opportunity: small, neededCents: 20_000 })).toBeNull();
    expect(await goalSpendingRefusal({ opportunity: big, neededCents: 150_000 })).toMatch(/Until a customer payment arrives.*at most USD 300.*proof it works/);

    // Proof: a verified customer payment since the target was set.
    await recordMoney({ projectId, kind: 'CUSTOMER_PAYMENT', amountCents: 50_000, currency: 'USD', recordedBy: 'PERSON', idempotencyKey: 'proof-1', verifiedReference: 'pi_proof' });
    // Past the test stage, the weekly pace still spreads it out: 1500 is more than 750 a week.
    expect(await goalSpendingRefusal({ opportunity: big, neededCents: 150_000 })).toMatch(/at most USD 750 in any seven days/);
    expect(await goalSpendingRefusal({ opportunity: big, neededCents: 60_000 })).toBeNull();
  });

  it('counts what this week already started, and never goes past the total', async () => {
    const id = await pacedGoal();
    await recordMoney({ projectId, kind: 'CUSTOMER_PAYMENT', amountCents: 50_000, currency: 'USD', recordedBy: 'PERSON', idempotencyKey: 'proof-2', verifiedReference: 'pi_proof2' });
    await pursued(id, 'Started this week', 60_000, true);
    const next = await pursued(id, 'Next one', 30_000);
    expect(await goalSpendingRefusal({ opportunity: next, neededCents: 30_000 })).toMatch(/USD 600 was started this week/);
    // A week later the room is back.
    expect(await goalSpendingRefusal({ opportunity: next, neededCents: 30_000, now: inDaysDate(8) })).toBeNull();
    // And the total holds whatever the week says.
    expect(await goalSpendingRefusal({ opportunity: next, neededCents: 250_000, now: inDaysDate(8) })).toMatch(/at most USD 3000/);
  });

  it('says the rule in words, and holds the plan to it', async () => {
    const id = await pacedGoal();
    const target = (await readTarget((await getWorkstream(id))!))!;
    expect(spendingRuleSentence(target)).toBe('at most USD 300 before any money comes in; at most USD 750 newly tied up a week; at most USD 3000 in all');
    await pursued(id, 'A campaign', 20_000, false, 2_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(gateNext(reading)?.link).toBe('CONVERSION');
    expect(gateNext(reading)?.test).toMatch(/no more than 300 USD until money comes in/);
  });

  it('changes nothing for a goal whose owner set no pace', async () => {
    const id = await goal(1_000_000);
    const o = await pursued(id, 'Unpaced', 900_000);
    expect(await goalSpendingRefusal({ opportunity: o, neededCents: 900_000 })).toBeNull();
  });
});

function inDaysDate(n: number): Date {
  return new Date(now.getTime() + n * 86_400_000);
}

describe('where the pace binds', () => {
  it('is asked where execution begins, after the capital the ledger can cover', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../server/services/cash/opportunities.ts', import.meta.url), 'utf8');
    const capital = source.indexOf('cents are deployable. Settle something');
    const paced = source.indexOf('await goalSpendingRefusal({ opportunity, neededCents: needed })');
    expect(capital).toBeGreaterThan(0);
    expect(paced).toBeGreaterThan(capital);
  });
});

describe('how the money actually arrives (2026-10-28)', () => {
  async function pacedGoalFor(amountCents = 1_000_000): Promise<string> {
    const g = await createWorkstream({ projectId, title: 'Ten thousand, little by little', intent: 'x', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    await setTerms(g.id, { dueAt: inDays(30), ownerUserId: userId }, `person:${userId}`);
    await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents, currency: 'USD', projectId, capitalCeilingCents: 300_000, capitalBeforeProofCents: 30_000, capitalPerWeekCents: 75_000, now: new Date(now.getTime() - 60_000) });
    return g.id;
  }

  it('recognises an opening that is won by competing for an award', async () => {
    const { isCompetitiveAward } = await import('../server/services/cash/goalScenario.ts');
    for (const title of ['RFPMart lists RFP DE-5507, records scanning', 'Market: US federal grants (NEH cooperative agreements)', 'Market: US federal procurement (SAM.gov)', 'City tender for snow removal']) {
      expect(isCompetitiveAward({ title, source: null, buyingSignal: null }), title).toBe(true);
    }
    for (const title of ['Refrigerated load to Chicago', 'Liquidation lot of cordless drills', 'Property managers buy owner reports']) {
      expect(isCompetitiveAward({ title, source: null, buyingSignal: null }), title).toBe(false);
    }
  });

  it('reads a service sold to those who compete as a sale, never as an award (planner residuals, 2026-11-25)', async () => {
    const { isCompetitiveAward } = await import('../server/services/cash/goalScenario.ts');
    // The buyer pays for the work whether or not it wins: a writer's retainer, an estimator's takeoff.
    for (const title of ['Grant research and application retainer', 'Quantity takeoff and bid estimate', 'RFP response writing for small agencies', 'Monthly bid alerts for electricians']) {
      expect(isCompetitiveAward({ title, source: null, buyingSignal: null }), title).toBe(false);
    }
    // An award to the seller stays one, even beside a service word elsewhere.
    for (const title of ['City RFP for grant writing services', 'County tender: records scanning', 'State grant for workforce training']) {
      expect(isCompetitiveAward({ title, source: null, buyingSignal: null }), title).toBe(true);
    }
  });

  it('does not count a big award as reach, and keeps looking rather than resting on it', async () => {
    await oneOff({ title: 'Federal RFP for records digitization', priceCents: 13_502_000, days: null });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    const award = reading.strategies[0]!;
    expect(award.links.find((one) => one.link === 'SETTLES_IN_TIME')!.basis).toMatch(/only after winning an award/);
    expect(award.constraintsFailed.join(' ')).toMatch(/cannot reach/);
    expect(reading.needsMoreOpenings).toBe(true);
  });

  it("refuses a plan that only pays in one lump after somebody else decides, when the owner wants it step by step", async () => {
    await oneOff({ title: 'NEH grant: cooperative agreement for archives', priceCents: 2_000_000, days: 10 });
    const reading = (await readGoalPlan({ goalId: await pacedGoalFor(), evaluations: 2_000 }))!;
    // §116: a grant programme is not a sale, so a revenue goal leaves it out before any strategy is built on it.
    expect(reading.excluded.some((one) => /NEH grant/.test(one.title) && /not a sale/.test(one.reason))).toBe(true);
    expect(reading.strategies.some((one) => one.opportunityIds.length > 0 && reading.excluded.some((x) => one.opportunityIds.includes(x.opportunityId)))).toBe(false);
  });

  it('puts a way that pays in steps ahead of an award of the same footing', async () => {
    await oneOff({ title: 'Federal bid for scanning services', priceCents: 1_200_000 });
    await oneOff({ title: 'Recurring freight loads for a distributor', priceCents: 1_200_000 });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    const chosen = reading.strategies.find((one) => one.key === reading.chosen)!;
    expect(chosen.label).toMatch(/freight/);
  });

  it('refuses a plan where no step can start inside the test budget', async () => {
    await oneOff({ title: 'Buy and resell a pallet', priceCents: 1_200_000, capitalCents: 100_000 });
    const reading = (await readGoalPlan({ goalId: await pacedGoalFor(), evaluations: 2_000 }))!;
    expect(reading.strategies[0]!.constraintsFailed.join(' ')).toMatch(/no step can start with 300 USD or less tied up/);
  });

  it("asks the goal's own discovery for ways that pay step by step", async () => {
    await oneOff({ title: 'Federal RFP, too slow', priceCents: 13_502_000, days: null });
    const id = await pacedGoalFor();
    expect((await advanceGoalPlans(now)).asked).toBe(1);
    const round = (await listRounds(projectId)).find((one) => one.bucketId.startsWith(`goal-${id}-`))!;
    const statement = (await getCandidate(round.candidateId))!.statement;
    expect(statement).toMatch(/come in step by step/);
    expect(statement).toMatch(/no more than USD 300 tied up before the first payment/);
    expect(statement).toMatch(/only pays after a competitive award/);
  });

  it("compiles a goal's own round to accept a repeating buyer pattern as well as one open request (§80)", async () => {
    await oneOff({ title: 'Federal RFP, too slow', priceCents: 13_502_000, days: null });
    const id = await pacedGoalFor();
    expect((await advanceGoalPlans(now)).asked).toBe(1);
    const round = (await listRounds(projectId)).find((one) => one.bucketId.startsWith(`goal-${id}-`))!;
    // Off the in-code slug map, so the round compiles under the sprint's own discovery envelope.
    await getDb().run('UPDATE projects SET slug = ? WHERE id = ?', [`goalmech-${projectId.slice(-6)}`, projectId]);
    const { compileMission } = await import('../server/services/russell/compiler.ts');
    const { getProject } = await import('../server/repos/projects.ts');
    const compiled = await compileMission({
      candidate: (await getCandidate(round.candidateId))!,
      project: (await getProject(projectId))!,
      archive: { claimsConsidered: 0, contradicting: [] },
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const lanes = compiled.mission.fragments[0]!.requiredEvidence;
    expect(lanes.find((lane) => lane.id === 'demand_signal')!.necessity).toBe('CONDITIONAL');
    const pattern = lanes.find((lane) => lane.id === 'demand_pattern')!;
    expect(pattern.necessity).toBe('CONDITIONAL');
    expect(pattern.evidenceKind).toBe('MARKET_PATTERN');
  });

  it("searches for the goal even while bulk Claude discovery is switched off", async () => {
    await oneOff({ title: 'Federal RFP, too slow', priceCents: 13_502_000, days: null });
    const id = await pacedGoalFor();
    const before = process.env['BRAIN_CLAUDE_DISCOVERY'];
    process.env['BRAIN_CLAUDE_DISCOVERY'] = 'off';
    try {
      expect((await advanceGoalPlans(now)).asked).toBe(1);
      expect((await listRounds(projectId)).filter((one) => one.bucketId.startsWith(`goal-${id}-`) && !one.bucketId.includes('-mx-'))).toHaveLength(1);
    } finally {
      if (before === undefined) delete process.env['BRAIN_CLAUDE_DISCOVERY'];
      else process.env['BRAIN_CLAUDE_DISCOVERY'] = before;
    }
  });

  it('opens no lens round on a Claude Routine while the Routines are on focus, only its constructed search (§83)', async () => {
    await oneOff({ title: 'Federal RFP, too slow', priceCents: 13_502_000, days: null });
    const id = await pacedGoalFor();
    const before = process.env['BRAIN_CASH_RESEARCH_MAX'];
    process.env['BRAIN_CASH_RESEARCH_MAX'] = '1';
    try {
      expect((await advanceGoalPlans(now)).asked).toBe(0);
      const rounds = (await listRounds(projectId)).filter((one) => one.bucketId.startsWith(`goal-${id}-`));
      // At most the operator ceiling (1 here), and every one a constructed arrangement.
      expect(rounds.length).toBeLessThanOrEqual(1);
      expect(rounds.every((one) => one.bucketId.startsWith(`goal-${id}-mx-`))).toBe(true);
    } finally {
      if (before === undefined) delete process.env['BRAIN_CASH_RESEARCH_MAX'];
      else process.env['BRAIN_CASH_RESEARCH_MAX'] = before;
    }
  });
});


describe('Brain keeps looking until a plan is realistic, and digs into what it holds', () => {
  it("does not count a guessed or listed price as money, however big", async () => {
    const o = await oneOff({ title: 'Flip a domain listed at 36,000', priceCents: 3_600_000 });
    // The card's price came from Brain's proposal, not from anything buyers paid.
    await recordCardFact({ projectId, opportunityId: o.id, field: 'price', kind: 'RECOMMENDATION', value: '$36000', claimId: null, decidedBy: 'BRAIN', basis: 'listing', assumptions: 'a', uncertainty: 'u' });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    const only = reading.strategies[0]!;
    expect(only.links.find((one) => one.link === 'OFFER_AND_PRICE')!).toMatchObject({ ok: false });
    expect(only.links.find((one) => one.link === 'OFFER_AND_PRICE')!.basis).toMatch(/is a guess/);
    expect(only.constraintsFailed.join(' ')).toMatch(/at prices buyers are shown to pay/);
    expect(reading.bestReach).toBe(0);
    expect(reading.needsMoreOpenings).toBe(true);
  });

  it('judges every opening it holds, not only the few the simulation fits', async () => {
    // One more than the engine fits, so the judgement covers what the simulation leaves out.
    const held = MAX_MODEL_OPPORTUNITIES + 1;
    for (let i = 0; i < held; i += 1) await oneOff({ title: `Opening ${i}`, priceCents: 200_000 + i });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    expect(reading.considered).toHaveLength(held);
    expect(reading.considered.filter((one) => one.modelled)).toHaveLength(MAX_MODEL_OPPORTUNITIES);
    // A portfolio of eight, not a shortlist of four (production modelled 4 of 28 on 2026-11-02).
    expect(MAX_MODEL_OPPORTUNITIES).toBeGreaterThanOrEqual(8);
    // Combinations are evaluated even when every single-opening strategy would fill the limit.
    expect(reading.strategies.some((one) => one.key.startsWith('combine_'))).toBe(true);
    expect(reading.considered.every((one) => Array.isArray(one.missing))).toBe(true);
  });

  it("weighs the goal's own routes before the engine's cut, never behind the project's other openings (production, 2026-11-28)", async () => {
    // Cash Mode 1: the routes an app session filed for its goal carried only hypotheses, ranked behind the project's
    // evidenced openings and could be cut at eight, so Brain's reading never weighed the session's own routes.
    for (let i = 0; i < MAX_MODEL_OPPORTUNITIES + 2; i += 1) await oneOff({ title: `Project opening ${i}`, priceCents: 200_000 + i });
    const route = await oneOff({ title: 'The goal’s own route', priceCents: 50_000 });
    const control = await oneOff({ title: 'An unrouted opening like it', priceCents: 50_000 });
    const id = await goal(1_000_000);
    const { goalRoutePrefix } = await import('../server/domain/routeOrigin.ts');
    await getDb().run('UPDATE cash_opportunities SET external_record_id = ? WHERE id = ?', [`${goalRoutePrefix(id)}r1`, route.id]);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    const modelled = new Set(reading.considered.filter((one) => one.modelled).map((one) => one.opportunityId));
    expect(modelled.size).toBe(MAX_MODEL_OPPORTUNITIES);
    expect(modelled.has(route.id)).toBe(true);
    // Control: the same opening without the goal's route record is still cut behind the higher-reach openings.
    expect(modelled.has(control.id)).toBe(false);
  }, 180_000);

  it('sells an opening a responsible offer can be made on, with no market-test phase first (SQUEEZE, owner 2026-11-06)', async () => {
    const o = await oneOff({ title: 'Arrange a load for a shipper', priceCents: 40_000, capitalCents: 0 });
    const id = await goal(1_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true }))!;
    // A cash target with a deadline is a SQUEEZE goal: no market tests, sales.
    expect(reading.executionPolicy).toBe('SQUEEZE');
    expect(reading.marketTests).toEqual([]);
    const one = reading.considered.find((c) => c.opportunityId === o.id)!;
    // Conversion is unknown, and it is learned by selling, not required first.
    expect(one.missing).toContain('CONVERSION');
    const sale = reading.sales.find((m) => m.opportunityId === o.id)!;
    expect(sale.test.link).toBe('CONVERSION');
    expect(sale.test.test).toMatch(/^Sell ".*": offer it to its reachable buyers at 400 USD for an actual sale, contract or deposit/);
    expect(sale.test.test).not.toMatch(/test|downgrade/i);
    // The permission is a blocker on the sale, not a reason to run a test first,
    // and it names the sale's own terms rather than asking for a blanket grant.
    expect(sale.test.by).toBe('PERSON');
    // Every missing link at once: one grant alone would send nothing and collect nothing (2026-11-07).
    expect(sale.test.blocker).toMatch(/CONTACT_BUYER/);
    expect(sale.test.blocker).toMatch(/BRAIN_MESSAGING_PROVIDER=instantly and INSTANTLY_API_KEY/);
    expect(sale.test.blocker).toMatch(/QUOTE_AND_INVOICE and ACCEPT_PAYMENT/);
    expect(sale.test.blocker).toMatch(/STRIPE_SECRET_KEY/);
    expect(sale.test.blocker).toMatch(/^This sale waits for authorization\. Terms: sells "/);
    // A $400 sale cannot make a $10K plan viable: the goal's own step stays Brain's
    // planning work, never the authorization (owner, 2026-11-07).
    // Not viable either way: with one buyer shown the shortfall reads as unresearched volume (NEEDS_EVIDENCE, #1459).
    expect(['NOT_VIABLE', 'NEEDS_EVIDENCE']).toContain(gateVerdict(reading));
    if (reading.adoption.source === 'RECONSTRUCTED') {
      // One plan (C-6): the adopted reconstruction's first step is the goal's step, never the sale's authorization.
      expect(reading.nextTest?.test.startsWith(reading.steps[0]!.label)).toBe(true);
      expect(reading.nextTest?.blocker ?? '').not.toMatch(/This sale waits for authorization/);
    } else {
      expect(reading.nextTest?.by).toBe('BRAIN');
      // Brain's own research step: discover more openings, or (one buyer shown, #1459) establish how many buyers exist.
      expect(reading.nextTest?.test).toMatch(/^(Discover, construct and research openings|Establish how many buyers)/);
    }
    // The goal pursues it now, without a RECOMMENDABLE verdict, so its money limits bind it.
    expect(reading.verdict).not.toBe('RECOMMENDABLE');
    const links = await listLinks(id);
    expect(links.some((l) => l.kind === 'OPPORTUNITY' && l.ref === o.id && l.relation === 'PURSUES')).toBe(true);
    const pursued = await getDb().all<{ kind: string }>("SELECT kind FROM workstream_events WHERE workstream_id = ? AND kind = 'GOAL_SALE_PURSUED'", [id]);
    expect(pursued).toHaveLength(1);
    // Idempotent: a second read links and records nothing new.
    await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true });
    expect((await getDb().all("SELECT kind FROM workstream_events WHERE workstream_id = ? AND kind = 'GOAL_SALE_PURSUED'", [id]))).toHaveLength(1);
  });

  it('researches demand, price and market size for an opening while it is being sold, without holding the sale', async () => {
    const o = await oneOff({ title: 'Arrange a load for a shipper', priceCents: 40_000, capitalCents: 0 });
    const id = await goal(1_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true }))!;
    expect(reading.sales.map((one) => one.opportunityId)).toContain(o.id);
    const trace: string[] = [];
    const { researchGoalPaths } = await import('../server/services/goals/pathResearch.ts');
    await researchGoalPaths({ reading, projectId, now, trace, dryRun: false });
    const { listNeeds } = await import('../server/repos/cashPortfolio.ts');
    const asked = (await listNeeds({ projectId, states: ['OPEN'] })).filter((one) => one.opportunityId === o.id).map((one) => one.requestKey);
    // How many buyers exist and how often they buy (demand and market size), beside the sale.
    expect(asked).toContain(`question:${o.id}:buyerVolume`);
    // The sale is unchanged by the research: still offered, still pursued.
    const again = (await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true }))!;
    expect(again.sales.map((one) => one.opportunityId)).toContain(o.id);
    expect(again.sales.find((one) => one.opportunityId === o.id)?.test.test).toMatch(/^Sell /);
    expect((await listLinks(id)).some((l) => l.kind === 'OPPORTUNITY' && l.ref === o.id && l.relation === 'PURSUES')).toBe(true);
  });

  it('asks to authorize one sale by its terms, and never makes that the goal\u2019s blocker (owner, 2026-11-07)', async () => {
    const o = await oneOff({ title: 'Arrange a load for a shipper', priceCents: 40_000, capitalCents: 0 });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    const blocker = reading.sales.find((one) => one.opportunityId === o.id)!.test.blocker ?? '';
    // What is sold, to whom, at what price, who fulfils it, the margin, when cash comes and what it adds.
    for (const part of [/sells "/, /to /, /at 400 USD/, /fulfilled by /, /margin /, /cash /, /contributes up to \d+ of the 10000 USD still needed/]) expect(blocker).toMatch(part);
    expect(reading.nextTest?.blocker ?? null).toBeNull();
  });

  it('researches a small sale too: how many buyers exist is what could make it larger', async () => {
    const o = await oneOff({ title: 'A small puzzle submission', priceCents: 5_000, capitalCents: 0 });
    const id = await goal(1_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000, persist: true }))!;
    expect(reading.sales.map((one) => one.opportunityId)).toContain(o.id);
    const { tooSmallForGoals } = await import('../server/services/goals/materiality.ts');
    expect(tooSmallForGoals(o.id)).toBeNull();
    const { researchGoalPaths } = await import('../server/services/goals/pathResearch.ts');
    await researchGoalPaths({ reading, projectId, now, dryRun: false });
    const { listNeeds } = await import('../server/repos/cashPortfolio.ts');
    const asked = (await listNeeds({ projectId, states: ['OPEN'] })).filter((one) => one.opportunityId === o.id).map((one) => one.requestKey);
    expect(asked).toContain(`question:${o.id}:buyerVolume`);
  });

  it('sells several independent openings at once, largest contribution first', async () => {
    const small = await oneOff({ title: 'A small arrangement', priceCents: 5_000, capitalCents: 0 });
    const large = await oneOff({ title: 'A large arrangement', priceCents: 300_000, capitalCents: 0 });
    const mid = await oneOff({ title: 'A middling arrangement', priceCents: 80_000, capitalCents: 0 });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    const order = reading.sales.map((one) => one.opportunityId);
    expect(order).toEqual(expect.arrayContaining([small.id, large.id, mid.id]));
    expect(order.indexOf(large.id)).toBeLessThan(order.indexOf(small.id));
    // Discovery and construction keep looking for stronger openings while these are sold.
    expect(reading.needsMoreOpenings).toBe(true);
    // The operator reaches buyers in that order (operate.ts advanceWithinAuthority).
    await advanceGoalPlans(now);
    const { salesOrderForProject } = await import('../server/services/goals/plan.ts');
    const operatorOrder = salesOrderForProject(projectId);
    expect(operatorOrder.indexOf(large.id)).toBeLessThan(operatorOrder.indexOf(small.id));
  });

  it('reads collected money as the top of the ladder, and a step over the before-income limit as not test-ready', async () => {
    const paid = await oneOff({ title: 'A paid arrangement', priceCents: 30_000 });
    const heavy = await oneOff({ title: 'Needs stock bought first', priceCents: 90_000, capitalCents: 80_000 });
    await recordMoney({ projectId, opportunityId: paid.id, kind: 'CUSTOMER_PAYMENT', amountCents: 30_000, currency: 'USD', recordedBy: 'PERSON', idempotencyKey: `k${Math.random().toString(36).slice(2, 10)}`, verifiedReference: 'pi_ladder' });
    const id = await goal(1_000_000, 300_000);
    const w = (await getWorkstream(id))!;
    await setTarget({ goal: w, metric: 'SETTLED_CASH', amountCents: 1_000_000, currency: 'USD', projectId, capitalCeilingCents: 300_000, capitalBeforeProofCents: 30_000, hoursCeiling: 200, now: new Date(now.getTime() - 30_000) });
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(reading.considered.find((c) => c.opportunityId === paid.id)!.stage).toBe('F_COLLECTED');
    expect(reading.considered.find((c) => c.opportunityId === heavy.id)!.stage).not.toBe('C_MARKET_TEST_READY');
  });

  it('reads a large project in a bounded number of statements, not several per opening', async () => {
    // Production, 2026-11-02: 841 statements for 150 openings put the read past 15 minutes on the remote database.
    for (let i = 0; i < 40; i += 1) await oneOff({ title: `Opening ${i}`, priceCents: 20_000 + i });
    const id = await goal(1_000_000);
    const db = getDb() as unknown as Record<'all' | 'get' | 'run', (...args: unknown[]) => unknown>;
    const count = async (at = Infinity, then: () => void = () => undefined): Promise<number> => {
      const originals = { all: db.all, get: db.get, run: db.run };
      let statements = 0;
      for (const m of ['all', 'get', 'run'] as const) {
        const orig = originals[m].bind(db);
        db[m] = (...args: unknown[]) => { statements += 1; if (statements === at) then(); return orig(...args); };
      }
      try {
        expect(await readGoalPlan({ goalId: id, evaluations: 2_000 })).not.toBeNull();
      } finally {
        Object.assign(db, originals);
      }
      return statements;
    };
    const atForty = await count();
    // A bounded total. The money route read (one statement per currency, #758) and the
    // forecast ledger kept on each refresh (LEARN-15-1, a fixed cost per project) are in it.
    // Measured 139–142 at forty openings on one commit (Postgres suite run 44850129351, shard 5,
    // read 142; the same commit read 139 locally): the fixed cost varies by a few statements
    // between runs, so the ceiling sits clear of that spread. What the bound is for, a cost per
    // opening, is the delta below; 841 statements at 150 openings is what it refuses.
    expect(atForty).toBeLessThan(160);
    // And what the bound is for: twenty more openings cost a few statements, not several each.
    for (let i = 40; i < 60; i += 1) await oneOff({ title: `Opening ${i}`, priceCents: 20_000 + i });
    const atSixty = await count();
    expect(atSixty - atForty).toBeLessThan(10);
    // And a slow read costs what a fast one does. Deploy 45037618129 read 171 here on a
    // loaded runner (139 calm): a ten-second wall-clock memo expired part way through the
    // read and re-read the authority rows. Halfway through this read the clock moves on
    // twenty seconds, longer than that memo and shorter than the minute-scale caches that
    // legitimately outlive a read, so a memo that should belong to the read shows up here.
    const warm = await count();
    const realNow = Date.now.bind(Date);
    let skew = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    let slow: number;
    try {
      slow = await count(Math.ceil(warm / 2), () => { skew = 20_000; });
    } finally {
      clock.mockRestore();
    }
    expect(slow).toBe(warm);
    // Wall clock, not the statement bound: §116's supported-legs evaluation is a second held portfolio
    // evaluation on a cold read (Postgres suite 45275411151, shard 2: 124 s against 53 s the commit before),
    // and this test pays four cold reads. What it asserts is the count above, which the timeout never moves.
  }, 240_000);

  it('never builds a plan on the owner doing physical work, and still plans the same service brokered', async () => {
    // The standing rule (domain/operatingModel.ts), owner 2026-11-02: "I DO NOT WANT TO PERFORM PHYSICAL WORK."
    const own = await oneOff({ title: 'Hand out 3,000 door hangers for a holiday lights promotion', priceCents: 35_000 });
    const brokered = await oneOff({ title: 'Holiday light installation for homeowners', priceCents: 35_000, fulfilledBy: { who: 'An independent installer crew (subcontractor)', kind: 'PERSON' } });
    // A service nobody has named a provider for is considered, its fulfilment an open question (owner, 2026-11-07).
    const unnamed = await oneOff({ title: 'Holiday light installation on single-story homes', priceCents: 35_000, fulfilledBy: { who: 'the owner', kind: 'PERSON' } });
    const reading = (await readGoalPlan({ goalId: await goal(1_000_000), evaluations: 2_000 }))!;
    expect(reading.considered.some((one) => one.opportunityId === own.id)).toBe(false);
    expect(reading.excluded.find((one) => one.opportunityId === own.id)?.reason).toMatch(/owner's physical work/);
    expect(reading.considered.some((one) => one.opportunityId === brokered.id)).toBe(true);
    // Named as the owner's own work it is still ruled out.
    expect(reading.considered.some((one) => one.opportunityId === unnamed.id)).toBe(false);
  });

  it('raises research for the path to the money on the openings closest to a plan', async () => {
    const o = await oneOff({ title: 'Freight loads with unknown payment timing', priceCents: 2_000_000, days: null });
    const id = await goal(1_000_000);
    const result = await advanceGoalPlans(now);
    expect(result.researched).toBeGreaterThan(0);
    const { listNeeds } = await import('../server/repos/cashPortfolio.ts');
    const needs = (await listNeeds({ projectId, states: ['OPEN'] })).filter((one) => one.opportunityId === o.id);
    const timing = needs.find((one) => one.requestKey === `question:${o.id}:timeToFirstCash`)!;
    expect(timing.nextStep).toMatch(/each step, who decides it, how long each takes, and the published payment or payout terms/);
    // Asking again does not duplicate it.
    await advanceGoalPlans(new Date(now.getTime() + 31 * 60_000));
    expect((await listNeeds({ projectId, states: ['OPEN'] })).filter((one) => one.requestKey === `question:${o.id}:timeToFirstCash`)).toHaveLength(1);
    expect(id).toBeTruthy();
  });

  it('researches a small repeat service instead of judging it too small (owner, 2026-11-07)', async () => {
    const cleaning = await oneOff({ title: 'Recurring house cleaning for busy households, $150 a visit, booked online and done by independent cleaners', priceCents: 15_000, days: null });
    await goal(1_000_000);
    await advanceGoalPlans(now);
    const { listNeeds } = await import('../server/repos/cashPortfolio.ts');
    const asked = (await listNeeds({ projectId, states: ['OPEN'] })).filter((one) => one.opportunityId === cleaning.id).map((one) => one.requestKey);
    // Not screened as "too small to matter": its path to the money is researched. (Under SQUEEZE its
    // volume is learned by selling, so what is asked is how the money settles, not how many buyers.)
    expect(asked.length).toBeGreaterThan(0);
    const { tooSmallForGoals } = await import('../server/services/goals/materiality.ts');
    expect(tooSmallForGoals(cleaning.id)).toBeNull();
  });

  it('spends no research on an opening too small to matter, and asks a guessed one only what buyers pay', async () => {
    const small = await oneOff({ title: 'A one-off bounty worth little', priceCents: 25_000, days: null });
    const guessed = await oneOff({ title: 'A big listing at a guessed price', priceCents: 3_600_000, days: null });
    await recordCardFact({ projectId, opportunityId: guessed.id, field: 'price', kind: 'RECOMMENDATION', value: '$36000', claimId: null, decidedBy: 'BRAIN', basis: 'listing', assumptions: 'a', uncertainty: 'u' });
    await goal(1_000_000);
    await advanceGoalPlans(now);
    const { listNeeds } = await import('../server/repos/cashPortfolio.ts');
    const open = await listNeeds({ projectId, states: ['OPEN'] });
    // Small, but being sold (SQUEEZE): its research runs beside the sale, so it is asked; a small opening
    // nobody is selling stays unresearched (the pre-sale rule is unchanged).
    const reading = (await readGoalPlan({ goalId: (await getDb().get<{ id: string }>("SELECT id FROM workstreams ORDER BY created_at DESC LIMIT 1"))!.id, evaluations: 2_000 }))!;
    const smallSold = reading.sales.some((one) => one.opportunityId === small.id);
    expect(open.filter((one) => one.opportunityId === small.id && one.requestKey?.startsWith('question:')).length > 0).toBe(smallSold);
    // Being sold (SQUEEZE), it keeps every question beside the sale: what buyers pay, when money settles,
    // and how many buyers exist.
    const asked = open.filter((one) => one.opportunityId === guessed.id).map((one) => one.requestKey);
    expect(asked).toEqual(expect.arrayContaining([`question:${guessed.id}:revenueRange`, `question:${guessed.id}:buyerVolume`]));
  });

  it("does not count Brain's own estimate as an answer, so a question is researched rather than churned", async () => {
    const o = await oneOff({ title: 'Freight loads with unknown payment timing', priceCents: 2_000_000, days: null });
    await recordCardFact({ projectId, opportunityId: o.id, field: 'timeToFirstCash', kind: 'RECOMMENDATION', value: '30', claimId: null, decidedBy: 'BRAIN', basis: 'b', assumptions: 'a', uncertainty: 'u' });
    await goal(1_000_000);
    const { listNeeds } = await import('../server/repos/cashPortfolio.ts');
    const { readNeedCondition } = await import('../server/services/cash/conditions.ts');
    for (let i = 0; i < 3; i += 1) await advanceGoalPlans(new Date(now.getTime() + i * 31 * 60_000));
    const timing = (await listNeeds({ projectId })).filter((one) => one.requestKey === `question:${o.id}:timeToFirstCash`);
    expect(timing).toHaveLength(1);
    expect(timing[0]!.state).toBe('OPEN');
    expect((await readNeedCondition(timing[0]!))!.holds).toBe(false);
  });

  it('does not ask again for what a source already established', async () => {
    const o = await oneOff({ title: 'A big listing at a guessed price', priceCents: 3_600_000, days: null });
    await recordCardFact({ projectId, opportunityId: o.id, field: 'price', kind: 'RECOMMENDATION', value: '$36000', claimId: null, decidedBy: 'BRAIN', basis: 'listing', assumptions: 'a', uncertainty: 'u' });
    await recordCardFact({ projectId, opportunityId: o.id, field: 'revenueRange', kind: 'EVIDENCE', value: '$200-$400', claimId: null, decidedBy: 'BRAIN', basis: 'b', assumptions: 'a', uncertainty: 'u' });
    await goal(1_000_000);
    for (let i = 0; i < 3; i += 1) await advanceGoalPlans(new Date(now.getTime() + i * 31 * 60_000));
    const { listNeeds } = await import('../server/repos/cashPortfolio.ts');
    expect((await listNeeds({ projectId })).filter((one) => one.requestKey === `question:${o.id}:revenueRange`)).toHaveLength(0);
  });

  it('does not let dead questions fill the cap and stop new ones', async () => {
    const o = await oneOff({ title: 'Freight loads with unknown payment timing', priceCents: 2_000_000, days: null });
    await goal(1_000_000);
    const { listNeeds, setNeedCandidate } = await import('../server/repos/cashPortfolio.ts');
    const { createCandidate } = await import('../server/repos/russellCandidates.ts');
    const { raiseNeed } = await import('../server/services/cash/needs.ts');
    for (let i = 0; i < 12; i += 1) {
      const need = await raiseNeed({ projectId, opportunityId: o.id, actorRef: 'BRAIN', blockedAction: 'old', whyItMatters: 'w', recommendedPath: 'r', setupEffort: 's', nextStep: 'n', completionCondition: 'c', requestKey: `question:${o.id}:old${i}` });
      const idea = await createCandidate({ projectId, title: 't', statement: 's' });
      await setNeedCandidate(need.ok ? need.value.id : '', idea.id);
      await getDb().run(`UPDATE russell_candidates SET state = 'PARKED' WHERE id = ?`, [idea.id]);
    }
    await advanceGoalPlans(now);
    const open = await listNeeds({ projectId, states: ['OPEN'] });
    expect(open.some((one) => one.requestKey === `question:${o.id}:timeToFirstCash`)).toBe(true);
  });

  // Measured 2026-11-15: about 25 s on Postgres since the leverage trace (COM-13-2, ~0.65 s per traced arrangement,
  // re-traced each simulated day as the period moves); the suite default of 30 s left no margin on CI.
  it('asks a path question again when its research ended without an answer, at most three times', async () => {
    const o = await oneOff({ title: 'Freight loads with unknown payment timing', priceCents: 2_000_000, days: null });
    await goal(1_000_000);
    const { listNeeds, setNeedCandidate } = await import('../server/repos/cashPortfolio.ts');
    const { createCandidate } = await import('../server/repos/russellCandidates.ts');
    const key = `question:${o.id}:timeToFirstCash`;
    const timing = async () => (await listNeeds({ projectId })).filter((one) => one.requestKey === key);
    let at = now.getTime();
    await advanceGoalPlans(new Date(at));
    for (let round = 1; round <= 4; round += 1) {
      const open = (await timing()).filter((one) => one.state === 'OPEN');
      expect(open).toHaveLength(1);
      expect(open[0]!.occurrence).toBe(Math.min(round, 3));
      // Its research is turned away and nothing more happens to it.
      const idea = await createCandidate({ projectId, title: 't', statement: 's' });
      await setNeedCandidate(open[0]!.id, idea.id);
      await getDb().run(`UPDATE russell_candidates SET state = 'PARKED', updated_at = ? WHERE id = ?`, [new Date(at).toISOString(), idea.id]);
      // A day later the goal asks again, until it has asked three times.
      at += 25 * 60 * 60 * 1000;
      await advanceGoalPlans(new Date(at));
    }
    const all = await timing();
    expect(all.filter((one) => one.state === 'WITHDRAWN')).toHaveLength(2);
    expect(all).toHaveLength(3);
    // Never the same way twice: the second asking turns to other sources, the
    // third to comparable cases, and each names what went wrong before.
    const byAsking = [...all].sort((a, b) => a.occurrence - b.occurrence).map((one) => one.nextStep);
    expect(new Set(byAsking).size).toBe(3);
    expect(byAsking[1]).toMatch(/Do not repeat that approach/);
    expect(byAsking[2]).toMatch(/comparable published cases/);
    expect(byAsking[1]).toMatch(/earlier attempt ended without an answer/);
  }, 60_000);

  it('keeps a barren goal lens searching later, from elsewhere, instead of retiring it', async () => {
    const { nextGoalRoundFor, nextRoundFor } = await import('../server/services/cash/discovery.ts');
    const day = 24 * 60 * 60 * 1000;
    const t0 = Date.parse('2026-11-01T00:00:00Z');
    const rounds = [1, 2, 3].map((round) => ({
      round, state: 'HARVESTED', found: 0, openedAt: new Date(t0 + (round - 3) * day).toISOString(), harvestedAt: new Date(t0 + (round - 3) * day).toISOString(),
    })) as never[];
    // A bucket stops after three barren rounds; a goal lens only waits longer.
    expect(nextRoundFor(rounds, new Date(t0 + 30 * day).toISOString())).toBeNull();
    expect(nextGoalRoundFor(rounds, new Date(t0 + 6 * day).toISOString())).toBeNull();
    expect(nextGoalRoundFor(rounds, new Date(t0 + 7 * day + 1).toISOString())).toBe(4);
  });

  it("reaches past its fixed angles into Brain's industry map, and asks how to find openings after an empty search", async () => {
    const { createNode } = await import('../server/repos/industry.ts');
    const { GOAL_LENSES } = await import('../server/services/cash/discovery.ts');
    await createNode({ projectId, parentId: null, kind: 'SECTOR', name: 'Commercial laundry', origin: 'SEED' });
    await oneOff({ title: 'Too small', priceCents: 30_000 });
    const id = await goal(1_000_000);
    const mine = async () => (await listRounds(projectId)).filter((one) => one.bucketId.startsWith(`goal-${id}-`));
    // Every fixed angle has been asked once and came back empty.
    const at = now.getTime();
    const { createCandidate } = await import('../server/repos/russellCandidates.ts');
    for (const [i, lens] of GOAL_LENSES.entries()) {
      const c = await createCandidate({ projectId, title: 't', statement: 's' });
      const when = new Date(at - 60 * 60_000).toISOString();
      await getDb().run(
        `INSERT INTO cash_discovery_rounds (id, project_id, cash_mode_id, bucket_id, mechanism, round, candidate_id, state, opened_at, harvested_at, found, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'OTHER', 1, ?, 'HARVESTED', ?, ?, 0, ?, ?)`,
        [`cdr_lens${i}`, projectId, cashModeId, `goal-${id}-${lens.id}`, c.id, when, when, when, when],
      );
    }
    expect(new Set((await mine()).map((one) => one.bucketId)).size).toBe(GOAL_LENSES.length);
    // The next angle is an industry nobody has looked at, not a fixed one again.
    await advanceGoalPlans(new Date(at));
    const industry = (await mine()).find((one) => one.bucketId.includes('-ind-'))!;
    expect(industry).toBeTruthy();
    expect((await getCandidate(industry.candidateId))!.statement).toMatch(/Commercial laundry industry/);
    expect((await getCandidate(industry.candidateId))!.statement).toMatch(/say how it was found/);
    // Two days later an empty fixed angle is asked again — by first working out how such openings are found.
    await getDb().run(`UPDATE cash_discovery_rounds SET state = 'HARVESTED', found = 0, harvested_at = ? WHERE id = ?`, [new Date(at).toISOString(), industry.id]);
    await advanceGoalPlans(new Date(at + 3 * 24 * 60 * 60 * 1000));
    const again = (await mine()).filter((one) => one.round === 2);
    expect(again.length).toBeGreaterThan(0);
    expect((await getCandidate(again[0]!.candidateId))!.statement).toMatch(/start with how such openings are actually found/);
  });

  it('measures which ways of looking found openings worth having', async () => {
    const { discoveryYield } = await import('../server/services/cash/discoveryYield.ts');
    const o = await oneOff({ title: 'Recurring loads', priceCents: 500_000 });
    const idea = (await import('../server/repos/russellCandidates.ts')).createCandidate;
    const c = await idea({ projectId, title: 't', statement: 's' });
    await getDb().run(`UPDATE cash_opportunities SET discovered_by_candidate_id = ? WHERE id = ?`, [c.id, o.id]);
    await getDb().run(
      `INSERT INTO cash_discovery_rounds (id, project_id, cash_mode_id, bucket_id, mechanism, round, candidate_id, state, opened_at, found, created_at, updated_at)
       VALUES ('cdr_t1', ?, ?, 'goal-x-logistics', 'OTHER', 1, ?, 'HARVESTED', ?, 1, ?, ?)`,
      [projectId, cashModeId, c.id, now.toISOString(), now.toISOString(), now.toISOString()],
    );
    const reading = await discoveryYield(projectId);
    const row = reading.byMethod.find((one) => one.key === 'goal-x-logistics')!;
    expect(row).toMatchObject({ rounds: 1, openings: 1 });
    expect(row.useful).toBeGreaterThanOrEqual(0);
  });

  it("never asks a goal's question as an instruction to act", async () => {
    const { GOAL_LENSES } = await import('../server/services/cash/discovery.ts');
    const { APPROVAL_ENVELOPES } = await import('../server/services/research/approvalEnvelope.ts');
    const { describesOwnAction } = await import('../server/services/research/actorScope.ts');
    const cash = Object.values(APPROVAL_ENVELOPES).filter((one) => one.id.startsWith('RUSSELL_CASH_'));
    for (const lens of GOAL_LENSES) {
      const text = `Looking at ${lens.angle} — which lawful ways could bring this operation USD 10000 more?`;
      for (const envelope of cash) expect(describesOwnAction(text, envelope.forbiddenActions), `${lens.id} ${envelope.id}`).toBe(false);
    }
  });
});

describe('a goal arithmetic rules out is concluded, not searched for ever (C-10)', () => {
  it('reads $1M in 48 hours with $0 committed as NOT_SUPPORTED, with no widening and a constraint to relax', async () => {
    const id = await goal(100_000_000, 0, 2);
    await play({ title: 'Monthly rent-roll report', priceCents: 50_000, days: 5, capitalCents: 0, hours: 2, costCents: 0 });
    const reading = (await readGoalPlan({ goalId: id, evaluations: 400 }))!;
    expect(reading.acceptance.status).toBe('NOT_SUPPORTED');
    expect(reading.acceptance.sentence).toMatch(/^INFEASIBLE AS STATED/);
    expect(reading.verdict).toBe('NOT_VIABLE');
    // A checkout sale is not ruled out by arithmetic in 48 hours, so the search narrows to it
    // rather than stopping (§65; review F2, aa10998) — the same case goalPlanCoherence reads.
    expect(reading.infeasible!.instantOnly).toBe(true);
    expect(reading.acceptance.sentence).toMatch(/keeps searching/);
    expect(reading.needsMoreOpenings).toBe(true);
    expect(reading.infeasible!.relax.map((one) => one.constraint)).toContain('DEADLINE');
    expect(reading.steps).toEqual([]);
  }, 180_000);
});
