/**
 * One optional pass that never settles no longer holds the dispatch loop (§129, EXECUTION:dispatch_tick_stuck).
 *
 * The recorded failure: a best-effort pass inside `dispatchTick` awaited something with no bound of its own, its
 * try/catch could only answer a throw, and the whole tick held the loop until DISPATCH_TICK_STUCK at five minutes and
 * abandonment at twenty — on every recurrence. Here the brain-only pass's first step never settles. The tick must
 * record that pass by name, go on to its core work, settle, and leave the loop free for the next wake.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ liveness: 0, enforce: 0 }));

vi.mock('../server/services/bins/brainOnly.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/bins/brainOnly.ts')>();
  return {
    ...actual,
    // The hung pass: a promise nobody resolves, exactly what a try/catch cannot answer.
    enforceBrainOnly: () => {
      calls.enforce += 1;
      return new Promise<never>(() => undefined);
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
      return await actual.touchLiveness(...args);
    },
  };
});

import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import {
  DISPATCH_PASS_TIMEOUT_MS,
  DISPATCH_TICK_STUCK_MS,
  dispatchTick,
  forgetInFlightPassesForTests,
  setDispatchPassTimeoutForTests,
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
  forgetInFlightPassesForTests();
  vi.useRealTimers();
});

describe('a dispatch pass that never settles', () => {
  it('is bounded well inside the stuck threshold', () => {
    expect(DISPATCH_PASS_TIMEOUT_MS).toBeGreaterThan(0);
    expect(DISPATCH_PASS_TIMEOUT_MS * 4).toBeLessThanOrEqual(DISPATCH_TICK_STUCK_MS);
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

    // Once the outstanding instance is gone, the pass is started again.
    forgetInFlightPassesForTests();
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await Promise.race([dispatchTick(), new Promise((resolve) => setTimeout(resolve, 15_000))]);
    expect(calls.enforce).toBe(2);
  }, 60_000);
});
