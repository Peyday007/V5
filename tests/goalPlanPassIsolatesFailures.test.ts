/**
 * Glass ball 1, production 2026-12-04: no goal had a plan recomputed after 10:26Z and wst_2e937999's stored plan stood
 * at 06:07Z while its live read concluded otherwise. `advanceGoalPlans` rethrew any one goal's failed read, ending the
 * pass at that goal; it orders goals by their last stored reading, which a failed read never moves, so the same goal
 * headed the next pass and every goal behind it starved. One goal's failure is now that goal's.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { createProject } from '../server/repos/projects.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { createWorkstream, getWorkstream } from '../server/repos/register.ts';
import { setTerms } from '../server/services/goals/decide.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { advanceGoalPlans, forgetGoalReadings } from '../server/services/goals/plan.ts';

let userId = '';
const projects: string[] = [];
const now = new Date();

beforeEach(async () => {
  projects.length = 0;
  await freshProject(); // a clean database; each goal takes a project of its own
  userId = (await createUser({ email: `iso-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
});
afterEach(() => forgetGoalReadings());

/** A goal with a cash target, on a project of its own (two live targets of one figure may not share a ledger). */
async function goal(title: string): Promise<string> {
  const projectId = (await createProject({ name: title, slug: `iso-${Math.random().toString(36).slice(2, 10)}` })).id;
  projects.push(projectId);
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  const g = await createWorkstream({ projectId, title, intent: 'Collect settled cash within the window.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  await setTerms(g.id, { dueAt: new Date(now.getTime() + 30 * 86_400_000).toISOString(), ownerUserId: userId }, `person:${userId}`);
  const set = await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 100_000, currency: 'USD', projectId, capitalCeilingCents: null, hoursCeiling: 200, now: new Date(now.getTime() - 60_000) });
  expect(set, JSON.stringify(set)).toMatchObject({ ok: true });
  return g.id;
}

describe('the goal-plan pass reads every goal when one goal\'s read fails', () => {
  it('records the failing goal, reads the goals behind it, reports the failure after them, and lets it yield its turn', async () => {
    const first = await goal('Fails to read');
    const second = await goal('Reads fine');
    const third = await goal('Also reads fine');
    const asked: string[] = [];
    const readPlan = (async (input: { goalId: string }) => {
      asked.push(input.goalId);
      if (input.goalId === first) throw new Error('canceling statement due to statement timeout');
      return null;
    }) as unknown as NonNullable<Parameters<typeof advanceGoalPlans>[1]>['readPlan'];

    await expect(advanceGoalPlans(now, { readPlan })).rejects.toThrow(/goal plan pass failed for 1 goal\(s\): .*statement timeout/);
    const ours = asked.filter((id) => [first, second, third].includes(id));
    expect(new Set(ours)).toEqual(new Set([first, second, third]));

    const degraded = await getDb().all<{ entity_id: string; payload: string }>(
      `SELECT entity_id, payload FROM project_events WHERE project_id = ? AND event_type = 'GOAL_PLAN_DEGRADED'`, [projects[0]!],
    );
    expect(degraded.map((e) => e.entity_id)).toContain(first);

    // Held back a refresh interval: not re-read past the two-minute evidence floor (where new inputs alone would
    // re-read a goal), and not after a restart either, which forgets every in-process clock.
    asked.length = 0;
    await advanceGoalPlans(new Date(now.getTime() + 3 * 60_000), { readPlan }).catch(() => undefined);
    expect(asked).not.toContain(first);
    forgetGoalReadings();
    await advanceGoalPlans(new Date(now.getTime() + 6 * 60_000), { readPlan }).catch(() => undefined);
    expect(asked).not.toContain(first);
  });

  it('keeps a failing step around the read on its own goal: the goals behind it are still read', async () => {
    const first = await goal('Fails after its read');
    const second = await goal('Read after it');
    const asked: string[] = [];
    // A reading the steps after the read cannot use: they throw outside the read's own guard.
    const readPlan = (async (input: { goalId: string }) => {
      asked.push(input.goalId);
      return input.goalId === first ? {} : null;
    }) as unknown as NonNullable<Parameters<typeof advanceGoalPlans>[1]>['readPlan'];
    await expect(advanceGoalPlans(now, { readPlan })).rejects.toThrow(/goal plan pass failed for 1 goal\(s\)/);
    expect(asked).toEqual(expect.arrayContaining([first, second]));
    const degraded = await getDb().all<{ payload: string }>(
      `SELECT payload FROM project_events WHERE entity_id = ? AND event_type = 'GOAL_PLAN_DEGRADED'`, [first],
    );
    expect(degraded.map((e) => JSON.parse(e.payload).stage)).toContain('plan pass');
  });

  it('still ends the pass at once when the database itself cannot answer', async () => {
    const first = await goal('Database gone');
    const second = await goal('Never reached');
    const asked: string[] = [];
    const readPlan = (async (input: { goalId: string }) => {
      asked.push(input.goalId);
      if (input.goalId === first) throw Object.assign(new Error('Connection terminated unexpectedly'), {});
      return null;
    }) as unknown as NonNullable<Parameters<typeof advanceGoalPlans>[1]>['readPlan'];
    await expect(advanceGoalPlans(now, { readPlan })).rejects.toThrow(/Connection terminated/);
    expect(asked).toContain(first);
    expect(asked).not.toContain(second);
  });

  it('counts a failed read against a throttled pass\'s read cap, and gives the next throttled pass to another goal', async () => {
    const first = await goal('Fails under pressure');
    const second = await goal('Waits for the next pass');
    const asked: string[] = [];
    const readPlan = (async (input: { goalId: string }) => {
      asked.push(input.goalId);
      if (input.goalId === first) throw new Error('a defect in the read');
      return null;
    }) as unknown as NonNullable<Parameters<typeof advanceGoalPlans>[1]>['readPlan'];
    await expect(advanceGoalPlans(now, { maxReads: 1, readPlan })).rejects.toThrow(/1 goal\(s\)/);
    expect(asked).toEqual([first]);
    // Under pressure a pass reads one goal every twenty minutes; the failing goal must not take that read again,
    // in this process or after a restart.
    asked.length = 0;
    await advanceGoalPlans(new Date(now.getTime() + 20 * 60_000), { maxReads: 1, readPlan });
    expect(asked).toEqual([second]);
    forgetGoalReadings();
    asked.length = 0;
    await advanceGoalPlans(new Date(now.getTime() + 22 * 60_000), { maxReads: 1, readPlan }).catch(() => undefined);
    expect(asked).not.toContain(first);
  });

  it('ends the pass when the pool has no connection to give: that is every goal\'s condition, not one goal\'s', async () => {
    const first = await goal('Pool exhausted');
    const second = await goal('Not queued behind it');
    const asked: string[] = [];
    const readPlan = (async (input: { goalId: string }) => {
      asked.push(input.goalId);
      if (input.goalId === first) throw new Error('timeout exceeded when trying to connect');
      return null;
    }) as unknown as NonNullable<Parameters<typeof advanceGoalPlans>[1]>['readPlan'];
    await expect(advanceGoalPlans(now, { readPlan })).rejects.toThrow(/timeout exceeded when trying to connect/);
    expect(asked).not.toContain(second);
  });
});
