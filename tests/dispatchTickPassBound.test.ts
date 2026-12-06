/**
 * One optional pass that never settles no longer holds the dispatch loop (§129, EXECUTION:dispatch_tick_stuck).
 *
 * The recorded failure: a best-effort pass inside `dispatchTick` awaited something with no bound of its own, its
 * try/catch could only answer a throw, and the whole tick held the loop until DISPATCH_TICK_STUCK at five minutes and
 * abandonment at twenty — on every recurrence. Here the brain-only pass's first step never settles. The tick must
 * record that pass by name, go on to its core work, settle, and leave the loop free for the next wake.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({
  liveness: 0,
  enforce: 0,
  hangSnapshot: false,
  settle: 0,
  backfill: 0,
  // 'hang': the brain-only pass never settles. 'slow': several passes each take just under their own bound.
  mode: 'hang' as 'hang' | 'slow',
  slowMs: 0,
}));

const slowly = vi.hoisted(() => async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, calls.slowMs));
});

vi.mock('../server/services/dispatch/candidates.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/dispatch/candidates.ts')>();
  return {
    ...actual,
    // A core-path step with no bound of its own (no pass guard reaches it): what the stall guard must name.
    fleetSnapshot: async (...args: Parameters<typeof actual.fleetSnapshot>) => {
      if (calls.hangSnapshot) return await new Promise<never>(() => undefined);
      return await actual.fleetSnapshot(...args);
    },
  };
});

vi.mock('../server/services/bins/brainOnly.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/bins/brainOnly.ts')>();
  return {
    ...actual,
    // The hung pass: a promise nobody resolves, exactly what a try/catch cannot answer.
    enforceBrainOnly: async () => {
      calls.enforce += 1;
      if (calls.mode === 'slow') return await slowly();
      return await new Promise<never>(() => undefined);
    },
  };
});

vi.mock('../server/services/infra/incidents.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/infra/incidents.ts')>();
  return {
    ...actual,
    // A core-path step after the brain-only pass: counting it proves the tick got past the hung pass.
    touchLiveness: async (...args: Parameters<typeof actual.touchLiveness>) => {
      calls.liveness += 1;
      if (calls.mode === 'slow') await slowly();
      return await actual.touchLiveness(...args);
    },
  };
});

vi.mock('../server/services/dispatch/deliveryProof.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/dispatch/deliveryProof.ts')>();
  return {
    ...actual,
    settleDeliveryProofs: async (...args: Parameters<typeof actual.settleDeliveryProofs>) => {
      calls.settle += 1;
      if (calls.mode === 'slow') await slowly();
      return await actual.settleDeliveryProofs(...args);
    },
  };
});

vi.mock('../server/services/dispatch/deliveryEvidence.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/dispatch/deliveryEvidence.ts')>();
  return {
    ...actual,
    backfillDeliveryEvidenceOnce: async (...args: Parameters<typeof actual.backfillDeliveryEvidenceOnce>) => {
      calls.backfill += 1;
      if (calls.mode === 'slow') await slowly();
      return await actual.backfillDeliveryEvidenceOnce(...args);
    },
  };
});

import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import {
  DISPATCH_PASS_TIMEOUT_MS,
  DISPATCH_TICK_PASS_BUDGET_MS,
  DISPATCH_TICK_STUCK_MS,
  dispatchTick,
  forgetInFlightPassesForTests,
  heldDispatchStage,
  setDispatchPassTimeoutForTests,
  setDispatchTickPassBudgetForTests,
  setDispatchTickThresholdsForTests,
  startDispatcher,
  stopDispatcher,
} from '../server/services/dispatch/loop.ts';

const BOUND_MS = 1_000;

async function countEvents(eventType: string): Promise<number> {
  const rows = await getDb().all<{ n: number | string }>('SELECT COUNT(*) AS n FROM bin_events WHERE event_type = ?', [eventType]);
  return Number(rows[0]?.n ?? 0);
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return await predicate();
}

afterEach(() => {
  stopDispatcher();
  calls.hangSnapshot = false;
  setDispatchPassTimeoutForTests();
  setDispatchTickPassBudgetForTests();
  setDispatchTickThresholdsForTests();
  forgetInFlightPassesForTests();
  calls.mode = 'hang';
  vi.useRealTimers();
});

describe('a dispatch pass that never settles', () => {
  it('is bounded well inside the stuck threshold', () => {
    expect(DISPATCH_PASS_TIMEOUT_MS).toBeGreaterThan(0);
    expect(DISPATCH_PASS_TIMEOUT_MS * 4).toBeLessThanOrEqual(DISPATCH_TICK_STUCK_MS);
    // The per-pass bound says nothing about twenty passes in sequence; the tick's shared budget does, and it leaves
    // the core path room before the stuck threshold. The liveness write is not charged to the budget but keeps its own
    // bound.
    expect(DISPATCH_TICK_PASS_BUDGET_MS).toBeGreaterThanOrEqual(DISPATCH_PASS_TIMEOUT_MS);
    expect((DISPATCH_TICK_PASS_BUDGET_MS + DISPATCH_PASS_TIMEOUT_MS) * 1.5).toBeLessThanOrEqual(DISPATCH_TICK_STUCK_MS);
  });

  it('is recorded by name, and the tick reaches its core work and settles', async () => {
    await freshProject();
    setDispatchPassTimeoutForTests(BOUND_MS);
    calls.enforce = 0;
    calls.liveness = 0;

    const outcome = await Promise.race([
      dispatchTick().then(() => 'settled' as const),
      new Promise<'held'>((resolve) => setTimeout(() => resolve('held'), 15_000)),
    ]);
    expect(calls.enforce).toBe(1);
    expect(outcome).toBe('settled');
    expect(calls.liveness).toBeGreaterThanOrEqual(1);

    // Exactly one record names the hung pass. (Other passes are bounded too; on a cold test worker one may be slow
    // enough to be recorded under its own name, which is the mechanism working, not this failure.)
    const named = async () =>
      await getDb().all<{ reason: string; outcome: string }>(
        "SELECT reason, outcome FROM bin_events WHERE event_type = 'DISPATCH_PASS_TIMED_OUT' AND reason LIKE ?",
        ['%pass enforceBrainOnly %'],
      );
    expect(await waitFor(async () => (await named()).length === 1, 2_000)).toBe(true);
    const [row] = await named();
    expect(row?.outcome).toBe('TIMED_OUT');
    expect(await countEvents('DISPATCH_TICK_STUCK')).toBe(0);
  }, 30_000);

  it('leaves the loop free: the next wake starts a new tick long before the stuck threshold', async () => {
    await freshProject();
    setDispatchPassTimeoutForTests(BOUND_MS);
    // The brain-only pass runs at most once a minute per process; move the clock past it so this loop's first tick
    // runs the hung pass again.
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() + 5 * 60_000);
    calls.enforce = 0;
    calls.liveness = 0;

    startDispatcher(1_000);
    // Two ticks reached the core path: the first got past its hung pass, and the loop started the second.
    expect(await waitFor(() => calls.liveness >= 2, 20_000)).toBe(true);
    stopDispatcher();
    expect(calls.enforce).toBeGreaterThanOrEqual(1);
    expect(await countEvents('DISPATCH_PASS_TIMED_OUT')).toBeGreaterThanOrEqual(1);
    expect(await countEvents('DISPATCH_TICK_STUCK')).toBe(0);
    expect(await countEvents('DISPATCH_TICK_ABANDONED')).toBe(0);
  }, 40_000);

  it('a tick held on its core path is recorded with the step it is held in, not only that it has not settled', async () => {
    await freshProject();
    setDispatchPassTimeoutForTests(BOUND_MS);
    setDispatchTickThresholdsForTests(2_500, 5_000);
    calls.hangSnapshot = true;

    startDispatcher(1_000);
    const stalled = async () =>
      await getDb().all<{ event_type: string; reason: string; measures: string | null }>(
        "SELECT event_type, reason, measures FROM bin_events WHERE event_type IN ('DISPATCH_TICK_STUCK', 'DISPATCH_TICK_ABANDONED') ORDER BY at",
      );
    expect(await waitFor(async () => (await stalled()).some((r) => r.event_type === 'DISPATCH_TICK_ABANDONED'), 20_000)).toBe(true);
    stopDispatcher();

    const rows = await stalled();
    const stuck = rows.find((r) => r.event_type === 'DISPATCH_TICK_STUCK');
    const abandoned = rows.find((r) => r.event_type === 'DISPATCH_TICK_ABANDONED');
    for (const row of [stuck, abandoned]) {
      expect(row?.reason).toContain('held in fleetSnapshot for ');
      const measures = JSON.parse(row?.measures ?? '{}') as { stage?: string; stageHeldMs?: number; heldMs?: number };
      expect(measures.stage).toBe('fleetSnapshot');
      expect(measures.stageHeldMs).toBeGreaterThan(0);
      expect(measures.heldMs).toBeGreaterThanOrEqual(measures.stageHeldMs ?? 0);
    }
    // The abandoned tick no longer speaks for the loop: the stage now read, if any, is the next tick's own record.
    const now = heldDispatchStage();
    if (now) expect(now.heldMs).toBeLessThan(JSON.parse(abandoned?.measures ?? '{}').stageHeldMs as number);
  }, 40_000);

  it('under broad slowness, every pass just inside its own bound, the tick stops starting optional passes once its budget is spent', async () => {
    await freshProject();
    // Each pass alone is inside its bound (900 ms of 1 000 ms), but two in sequence are not inside the tick's 1 500 ms.
    setDispatchPassTimeoutForTests(BOUND_MS);
    setDispatchTickPassBudgetForTests(1_500);
    calls.mode = 'slow';
    calls.slowMs = 900;
    calls.enforce = 0;
    calls.liveness = 0;
    calls.settle = 0;
    calls.backfill = 0;

    const outcome = await Promise.race([
      dispatchTick().then(() => 'settled' as const),
      new Promise<'held'>((resolve) => setTimeout(() => resolve('held'), 15_000)),
    ]);
    expect(outcome).toBe('settled');
    // The tick reached its core work.
    expect(calls.liveness).toBeGreaterThanOrEqual(1);
    // The last of the slow passes was never started: the budget, not each pass's own bound, ended the optional work.
    expect(calls.backfill).toBe(0);
    // Whichever optional pass the spent budget reached first is recorded by name, as not started.
    const spent = async () =>
      await getDb().all<{ reason: string }>(
        "SELECT reason FROM bin_events WHERE event_type = 'DISPATCH_PASS_TIMED_OUT' AND outcome = 'BUDGET_SPENT'",
        [],
      );
    expect(await waitFor(async () => (await spent()).length >= 1, 2_000)).toBe(true);
    expect(await countEvents('DISPATCH_TICK_STUCK')).toBe(0);
  }, 30_000);

  it('is not re-entered while its earlier instance is still outstanding, so hung instances cannot accumulate', async () => {
    await freshProject();
    setDispatchPassTimeoutForTests(BOUND_MS);
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    calls.enforce = 0;
    calls.liveness = 0;

    // Three ticks, each far enough apart that the brain-only pass is due on every one of them.
    for (let tick = 0; tick < 3; tick += 1) {
      vi.setSystemTime(Date.now() + 5 * 60_000);
      const outcome = await Promise.race([
        dispatchTick().then(() => 'settled' as const),
        new Promise<'held'>((resolve) => setTimeout(() => resolve('held'), 15_000)),
      ]);
      expect(outcome).toBe('settled');
    }

    // The hung pass was started once, not once per tick; every tick still reached its core work.
    expect(calls.enforce).toBe(1);
    expect(calls.liveness).toBeGreaterThanOrEqual(3);
    const outstanding = async () =>
      await getDb().all<{ outcome: string }>(
        "SELECT outcome FROM bin_events WHERE event_type = 'DISPATCH_PASS_STILL_OUTSTANDING' AND reason LIKE ?",
        ['%pass enforceBrainOnly %'],
      );
    // Recorded once for the hung instance, not once per skipped tick.
    expect(await waitFor(async () => (await outstanding()).length === 1, 2_000)).toBe(true);
    expect((await outstanding())[0]?.outcome).toBe('SKIPPED');
    expect(await countEvents('DISPATCH_TICK_STUCK')).toBe(0);

    // Past the abandonment threshold the hung instance is abandoned, as a whole tick would be, and the pass starts again.
    vi.setSystemTime(Date.now() + 25 * 60_000);
    await Promise.race([dispatchTick(), new Promise((resolve) => setTimeout(resolve, 15_000))]);
    expect(calls.enforce).toBe(2);
  }, 60_000);
});
