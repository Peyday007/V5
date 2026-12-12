/**
 * A planning continuation keeps an operating path while the database sheds (2026-12-01).
 *
 * Production read SHEDDING for most of 2026-12-01 — the free lane shrank on "Brain database saturated" over a
 * thousand times — so the Russell loop ran the goal pass throttled (`maxReads: 1`). A throttled pass skipped every
 * goal's `continuePlanning`: the one pass that re-queues a session's planning work and resumes a held search after a
 * missed wakeup was switched off by the pressure it exists to outlast. Now a throttled pass still continues up to
 * `THROTTLED_CONTINUATIONS` contracted goals, least recently continued first, so every goal is reached in turn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const continued: string[] = [];
vi.mock('../server/services/planning/sessionPlanning.ts', async (original) => ({
  ...(await original<typeof import('../server/services/planning/sessionPlanning.ts')>()),
  continuePlanning: vi.fn(async (goalId: string) => {
    continued.push(goalId);
  }),
}));

import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { createProject } from '../server/repos/projects.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { createWorkstream, getWorkstream, recordWorkstreamEvent } from '../server/repos/register.ts';
import { setTerms } from '../server/services/goals/decide.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { advanceGoalPlans, forgetGoalReadings, planningContinuationsRan, PLANNING_CONTINUATION_MS, THROTTLED_CONTINUATIONS } from '../server/services/goals/plan.ts';

let userId = '';
const now = new Date();

beforeEach(async () => {
  continued.length = 0;
  await freshProject();
  userId = (
    await createUser({ email: `cont-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })
  ).id;
});

afterEach(() => {
  forgetGoalReadings();
});

async function contractedGoal(title: string): Promise<string> {
  // One live target of a figure per ledger, so each goal gets its own project.
  const projectId = (await createProject({ name: title, slug: `cont-${Math.random().toString(36).slice(2, 10)}` })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash.' })).ok).toBe(true);
  const g = await createWorkstream({ projectId, title, intent: 'Collect settled cash within the window.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  await setTerms(g.id, { dueAt: new Date(now.getTime() + 30 * 86_400_000).toISOString(), ownerUserId: userId }, `person:${userId}`);
  const set = await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 100_000, currency: 'USD', projectId, capitalCeilingCents: null, hoursCeiling: 200, now: new Date(now.getTime() - 60_000) });
  expect(set, JSON.stringify(set)).toMatchObject({ ok: true });
  await recordWorkstreamEvent({ workstreamId: g.id, kind: 'PLANNING_CONTRACT', summary: 'contract', actorRef: 'BRAIN' });
  return g.id;
}

describe('planning continuation under database pressure', () => {
  it('attributes a targeted hold to the real read and its goal', async () => {
    const id = await contractedGoal('new target');
    const phases: Array<[string, string | undefined]> = [];
    const readPlan = vi.fn(async () => {
      expect(phases.at(-1)).toEqual(['READ_PLAN', id]);
      return null;
    });
    await advanceGoalPlans(now, {
      readPlan,
      onPhase: (phase, goalId) => phases.push([phase, goalId]),
    });
    expect(readPlan).toHaveBeenCalledOnce();
    expect(phases).toEqual([
      ['LOAD_TARGETS', undefined], ['SWEEP_JUDGES', undefined], ['LOAD_STARTERS', undefined],
      ['CONTINUE_TARGET', id], ['CHECK_OUTCOME', id], ['CHECK_READ_DUE', id],
      ['READ_PLAN', id], ['PUBLISH_PLAN', id], ['REFRESH_INPUTS', id],
    ]);
  });

  it('starts the continuation cooldown when a late target is reached', async () => {
    const id = await contractedGoal('late target');
    const delay = PLANNING_CONTINUATION_MS + 60_000;
    const clock = vi.spyOn(performance, 'now');
    const started = performance.now();
    clock.mockReturnValue(started);
    try {
      let entered = false;
      await advanceGoalPlans(now, {
        mayBegin: () => !entered,
        onPhase: (phase, goalId) => {
          if (phase !== 'CONTINUE_TARGET' || goalId !== id) return;
          clock.mockReturnValue(started + delay);
          entered = true;
        },
      });
      expect(continued).toEqual([id]);

      await advanceGoalPlans(new Date(now.getTime() + delay + 1), { maxReads: 0 });
      expect(continued).toEqual([id]);

      await advanceGoalPlans(new Date(now.getTime() + delay + PLANNING_CONTINUATION_MS), { maxReads: 0 });
      expect(continued).toEqual([id, id]);
    } finally {
      clock.mockRestore();
    }
  });

  it('continues contracted goals on a throttled pass, bounded, and reaches every goal in turn', async () => {
    const goals: string[] = [];
    for (let i = 0; i < THROTTLED_CONTINUATIONS + 1; i += 1) goals.push(await contractedGoal(`goal ${i}`));

    await advanceGoalPlans(now, { maxReads: 0 });
    const first = continued.filter((id) => goals.includes(id));
    expect(first).toHaveLength(THROTTLED_CONTINUATIONS);

    // The next throttled pass reaches the goal the first one left, and does not repeat one it just continued.
    continued.length = 0;
    await advanceGoalPlans(new Date(now.getTime() + 60_000), { maxReads: 0 });
    const second = continued.filter((id) => goals.includes(id));
    expect(second).toHaveLength(1);
    expect(new Set([...first, ...second])).toEqual(new Set(goals));
    // The recovery pass is a reading, not only a side effect: the execution report shows when it last ran.
    const ran = planningContinuationsRan().map((one) => one.goalId);
    for (const id of goals) expect(ran).toContain(id);
  });
});
