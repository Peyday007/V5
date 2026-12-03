/**
 * Planning release 04 production evaluation (2026-12-02): a fresh starter objective with no revenue target
 * ("Produce a starter plan to get a first paying client ... using no more than $300 before the first client pays")
 * reached Brain's money planner, which has no target to read, and the run was recorded as a planner FAILURE. Every
 * revision on such a goal then carried BRAIN_CHECK_FAILED and could never be published, so a starter plan was
 * supportable only with the $1 placeholder target the owner forbade. Permanent regression case.
 */
import { describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { createWorkstream } from '../server/repos/register.ts';
import { runBrain } from '../server/services/planning/sessionPlanning.ts';

describe('a starter goal (no numerical target) is planned directly', () => {
  it('the planner run says the money planner does not apply, records no failure, and claims no reach', async () => {
    const projectId = (await freshProject()).project.id;
    const userId = (await createUser({ email: `sg-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    const g = await createWorkstream({ projectId, title: 'Grant-writing starter plan', intent: 'Produce a starter plan to get a first paying client for remote grant-writing support for small nonprofits, using no more than $300 before the first client pays.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    const run = await runBrain({ goalId: g.id, actor: { kind: 'APP_SESSION', id: 'test-session', model: 'test' } as never });
    expect(run).toMatchObject({ completed: true, error: null, verdict: 'STARTER_PLAN', financial: null, integrity: [] });
    const fm = await (await import('../server/repos/failureMemory.ts')).listFailureEvents({ goalId: g.id, limit: 20 });
    expect(fm.some((e) => /brain_planner_read/.test(JSON.stringify(e)))).toBe(false);
  }, 120_000);

  it('a starter goal files the session\'s routes as openings inside its own limits, with no stand-in target (production 2026-12-03)', async () => {
    // Observed: brain_planning_admit_routes refused "the goal has no target to plan against", so a starter goal could
    // hold no opening and its revisions could never pass "the plan names no strategy or no admitted opening".
    const projectId = (await freshProject()).project.id;
    const userId = (await createUser({ email: `sr-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    const { activate } = await import('../server/services/cash/lifecycle.ts');
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Find a first paying client.' })).ok).toBe(true);
    const words = 'Produce a starter plan to get a first paying client for remote grant-writing support for small nonprofits, using no more than $300 before the first client pays and no physical work by the owner.';
    const g = await createWorkstream({ projectId, title: 'Grant-writing starter plan', intent: words, purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    const s = await import('../server/services/planning/sessionPlanning.ts');
    const actor = { kind: 'APP_SESSION', id: 'test-session', model: 'test' } as never;
    const terms = { targetCents: null, currency: 'USD', windowDays: null, totalSpendCapCents: null, preProofSpendCapCents: 30_000, exposureCapCents: null, proofCondition: 'the first client pays', ownerHours: null, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [] };
    await s.establishContract({ goalId: g.id, words, source: { kind: 'GOAL_INTENT', ref: g.id } as never, terms: terms as never, actor });
    const route = (over: Record<string, unknown> = {}) => ({
      title: 'Fixed-fee small-foundation proposal via Upwork posted jobs', buyerKind: 'B2B', mechanism: 'EXPLICIT_PAID_REQUEST', industry: 'nonprofit grant writing', payer: 'Small nonprofits posting grant-writing jobs', offer: 'One small-foundation proposal, fixed fee', price: 500,
      channel: 'Bids on posted jobs', performer: 'OWNER', fulfiller: 'The owner', directCost: 0, capital: 27, ownerHoursPerDeal: 10, acquisitionCostPerSale: null, daysToFirstCash: 33,
      buyerCount: null, volumeBasis: '', assumptions: 'starter route', ownerFit: 'remote writing', searches: { price: [], demand: [], volume: [] }, ...over,
    });
    const a = await s.admitRoutes({ goalId: g.id, routes: [route(), route({ title: 'Over the pre-proof cap', payer: 'Large nonprofits', capital: 400 })], actor });
    expect(a.filed).toHaveLength(1);
    // The goal's own limit still binds: no target is not no limits.
    expect(a.refused.map((r) => r.rule)).toEqual(['CAPITAL']);
  }, 120_000);

  it('a starter goal created from the owner\'s words is picked up by the goal tick: constructing its first revision is queued, never left "still constructing" with nothing queued', async () => {
    const projectId = (await freshProject()).project.id;
    const { createGoal } = await import('../server/services/goals/decide.ts');
    const made = await createGoal({ projectId, objective: 'Produce a starter plan to get a first paying client for remote bookkeeping for small landscaping firms, using no more than $200 before the first client pays.', actorRef: 'test', userId: null });
    expect(made.ok).toBe(true);
    const goalId = (made as { goal: { id: string } }).goal.id;
    const { advanceGoalPlans } = await import('../server/services/goals/plan.ts');
    await advanceGoalPlans(new Date());
    const { planningContinuation } = await import('../server/services/planning/sessionPlanning.ts');
    const c = await planningContinuation(goalId);
    expect(c.actions[0]).toMatchObject({ kind: 'CONSTRUCT_PLAN', state: 'IN_PROGRESS' });
    const { getDb } = await import('../server/db/database.ts');
    const items = await getDb().all<{ payload: string }>(`SELECT payload FROM work_items WHERE work_type = 'PLAN_CONTINUE'`);
    expect(items.filter((i) => i.payload.includes(goalId) && i.payload.includes('CONSTRUCT_PLAN'))).toHaveLength(1);
  }, 300_000);
});
