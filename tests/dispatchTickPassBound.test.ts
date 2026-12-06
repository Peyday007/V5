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
  settle: 0,
  backfill: 0,
  // 'hang': the brain-only pass never settles. 'slow': several passes each take just under their own bound.
  mode: 'hang' as 'hang' | 'slow',
  slowMs: 0,
}));

const slowly = vi.hoisted(() => async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, calls.slowMs));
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
  setDispatchPassTimeoutForTests,
  setDispatchTickPassBudgetForTests,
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
  setDispatchPassTimeoutForTests();
  setDispatchTickPassBudgetForTests();
  calls.mode = 'hang';
  vi.useRealTimers();
});

describe('a dispatch pass that never settles', () => {
  it('is bounded well inside the stuck threshold, per pass and for the whole tick', () => {
    expect(DISPATCH_PASS_TIMEOUT_MS).toBeGreaterThan(0);
    expect(DISPATCH_PASS_TIMEOUT_MS * 4).toBeLessThanOrEqual(DISPATCH_TICK_STUCK_MS);
    // The per-pass bound says nothing about twenty passes in sequence; the tick's shared budget does, and it leaves
    // the core path at least as long again before the stuck threshold.
    expect(DISPATCH_TICK_PASS_BUDGET_MS).toBeGreaterThanOrEqual(DISPATCH_PASS_TIMEOUT_MS);
    // The liveness write is not charged to the budget but keeps its own bound.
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
    const spent = async () =>
      await getDb().all<{ reason: string }>(
        "SELECT reason FROM bin_events WHERE event_type = 'DISPATCH_PASS_TIMED_OUT' AND outcome = 'BUDGET_SPENT'",
        [],
      );
    // Whichever optional pass the spent budget reached first is recorded by name, as not started.
    expect(await waitFor(async () => (await spent()).length >= 1, 2_000)).toBe(true);
    expect(await countEvents('DISPATCH_TICK_STUCK')).toBe(0);
  }, 30_000);
});
