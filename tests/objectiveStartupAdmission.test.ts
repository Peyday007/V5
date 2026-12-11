import { expect, it, vi } from 'vitest';

const timings = vi.hoisted(() => ({ beforeGoals: 0, inGoals: 0 }));

vi.mock('../server/repos/sharedFindings.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/repos/sharedFindings.ts')>();
  return {
    ...actual,
    promoteEligibleClaims: async (...args: Parameters<typeof actual.promoteEligibleClaims>) => {
      vi.setSystemTime(Date.now() + timings.beforeGoals);
      return actual.promoteEligibleClaims(...args);
    },
  };
});
vi.mock('../server/services/goals/tick.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/goals/tick.ts')>();
  return {
    ...actual,
    advanceGoals: async (...args: Parameters<typeof actual.advanceGoals>) => {
      vi.setSystemTime(Date.now() + timings.inGoals);
      return actual.advanceGoals(...args);
    },
  };
});
vi.mock('../server/services/goals/objectivePlan.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/goals/objectivePlan.ts')>();
  return {
    ...actual,
    advanceObjectivePlans: async () => ({ read: 0, goalId: null, verdict: null, skipped: 'no goal due' }),
  };
});

import { freshProject, teardown } from './helpers.ts';
import { getCycle } from '../server/repos/russellCycle.ts';
import { goalPlanningRuntime } from '../server/services/planning/planningMeter.ts';
import { GOAL_PLANS_BOOT_GRACE_MS, settleGoalPlans, tick } from '../server/services/russell/loop.ts';

it('records only the first ordinary admission with its actual claim and bounded pre-planner timing', async () => {
  await freshProject();
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const firstEntry = Date.now();
    const earlyTick = await tick('receipt-test');
    const earlyCompletedAt = (await getCycle())?.lastRanAt;
    const preGrace = goalPlanningRuntime.checkpoint;
    expect(earlyTick.ran).toBe(true);
    expect(preGrace?.decision).toBe('BOOT_GRACE');
    expect(goalPlanningRuntime.startupAdmission).toBeUndefined();

    const laterEntry = firstEntry + GOAL_PLANS_BOOT_GRACE_MS + 60_000;
    vi.setSystemTime(laterEntry);
    timings.beforeGoals = 3_000;
    timings.inGoals = 5_000;
    const admitted = await tick('receipt-test');
    await settleGoalPlans();

    const receipt = goalPlanningRuntime.startupAdmission;
    const iso = (time: number) => new Date(time).toISOString();
    expect(receipt).toMatchObject({
      firstTickEnteredAt: iso(firstEntry),
      tickEnteredAt: iso(laterEntry),
      generation: admitted.generation,
      timerStartedAt: null,
      claimRecordedAt: iso(laterEntry),
      claimReturnedAt: iso(laterEntry),
      previousCompletedTickAt: earlyCompletedAt,
      previousPlannerCheck: preGrace,
      goals: { checkedAt: iso(laterEntry + 3_000), guardReturnedAt: iso(laterEntry + 8_000), completedWithinGuard: true },
      gateCheckedAt: iso(laterEntry + 8_000),
      admittedAt: iso(laterEntry + 8_000),
    });
    const graceEnd = Date.parse(receipt!.bootGraceEndsAt);
    expect(graceEnd).toBeGreaterThan(firstEntry);
    expect(graceEnd).toBeLessThan(laterEntry);

    vi.setSystemTime(laterEntry + 30_000);
    await tick('receipt-test');
    await settleGoalPlans();
    expect(goalPlanningRuntime.startupAdmission).toBe(receipt);
  } finally {
    vi.useRealTimers();
    await teardown();
  }
});
