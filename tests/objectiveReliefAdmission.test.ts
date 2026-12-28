import { expect, it, vi } from 'vitest';

const lanes = vi.hoisted(() => ({
  readObjective: vi.fn(),
  goals: vi.fn(),
  renew: vi.fn(),
}));

vi.mock('../server/services/goals/objectivePlan.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/goals/objectivePlan.ts')>();
  return { ...actual, advanceObjectivePlans: lanes.readObjective };
});
vi.mock('../server/services/goals/tick.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/goals/tick.ts')>();
  return { ...actual, advanceGoals: lanes.goals };
});
vi.mock('../server/repos/russellMissions.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/repos/russellMissions.ts')>();
  return {
    ...actual,
    renewLiveMissionReservations: (...args: Parameters<typeof actual.renewLiveMissionReservations>) => {
      lanes.renew();
      return actual.renewLiveMissionReservations(...args);
    },
  };
});

import { countDatabaseFailure, resetInfraCounters } from '../server/db/infra.ts';
import { databasePressure, ENTER_FAILURES, resetPressure } from '../server/db/pressure.ts';
import { getCycle, claimCycle } from '../server/repos/russellCycle.ts';
import { freshProject, teardown } from './helpers.ts';
import {
  createGoalPlanningPass,
  GOAL_PLANS_PASS_LIMIT_MS,
  settleGoalPlans,
  startGoalPlans,
  tick,
} from '../server/services/russell/loop.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

it.each([true, false])('admits due relief on the claimed tick without holding the tick open (healthy on claim: %s)', async (healthyOnClaim) => {
  await freshProject();
  vi.clearAllMocks();
  resetInfraCounters();
  resetPressure();
  const targeted = deferred();
  const goalsEntered = deferred();
  const finishGoals = deferred();
  const finishObjective = deferred();
  lanes.goals.mockImplementation(async () => {
    goalsEntered.resolve();
    await finishGoals.promise;
  });
  lanes.readObjective.mockImplementation(async () => {
    await finishObjective.promise;
    return { read: 0, goalId: null, verdict: null, skipped: 'no goal due' };
  });
  let work: Promise<unknown> | undefined;
  let underlying: Promise<unknown> | undefined;
  try {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const run = createGoalPlanningPass(
      async () => {
        await targeted.promise;
        return { read: 0, outcomes: 0, asked: 0, constructed: 0, researched: 0, busy: false, onEvidence: 0, resumed: 0 };
      },
      async () => ({ read: 0, goalId: null, verdict: null, skipped: 'no goal due' }),
    );
    startGoalPlans({ passFailures: [] }, (options) => (underlying = run(options)));
    await vi.advanceTimersByTimeAsync(GOAL_PLANS_PASS_LIMIT_MS);
    await settleGoalPlans();
    const afterDeadline = Date.now();
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(afterDeadline);

    // A foreign-held cycle never admits the relief.
    const denied = await claimCycle({ owner: 'other-tick', leaseMs: 1_000 });
    expect(denied.ok).toBe(true);
    expect((await tick('relief-tick')).ran).toBe(false);
    expect(lanes.readObjective).not.toHaveBeenCalled();
    vi.setSystemTime(afterDeadline + 1_001);
    if (!healthyOnClaim) {
      for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('STATEMENT_TIMEOUT');
      expect(databasePressure().state).toBe('SHEDDING');
    }

    const tickWork = tick('relief-tick');
    work = tickWork;
    await goalsEntered.promise;
    expect((await getCycle())?.leaseOwner).toBe('relief-tick');
    expect(lanes.readObjective).toHaveBeenCalledTimes(healthyOnClaim ? 1 : 0);
    if (!healthyOnClaim) {
      resetInfraCounters();
      resetPressure();
    }
    finishGoals.resolve();
    const completed = await tickWork;
    expect(completed.ran).toBe(true);
    expect(lanes.renew).toHaveBeenCalled();
    expect(lanes.readObjective).toHaveBeenCalledTimes(1);
    expect((await getCycle())?.leaseOwner).toBeNull();
  } finally {
    finishGoals.resolve();
    finishObjective.resolve();
    targeted.resolve();
    await work;
    await underlying;
    await settleGoalPlans();
    vi.useRealTimers();
    resetInfraCounters();
    resetPressure();
    await teardown();
  }
});
