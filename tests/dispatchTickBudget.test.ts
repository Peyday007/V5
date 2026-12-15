/**
 * A dispatch tick is budgeted, and a stall names its phase (§129; EXECUTION:dispatch_tick_stuck, attempt 3).
 *
 * The recorded failure: a dispatch tick held the loop for minutes without settling, 85 times on unchanged input, and
 * every record said only how long. The supervisor (`dispatchTickStuck.test.ts`) waits five minutes to say so and
 * twenty to stop waiting — and stopping waiting cancelled nothing. This reproduces the two shapes of that stall and
 * holds the tick to its budget instead:
 *
 * - a once-a-minute housekeeping pass that never answers is detached at its own bound, recorded by name, and never
 *   started a second time beside itself, while the tick goes on to the fire path;
 * - a phase on the fire path that does not answer ends the tick at its budget, recorded by phase — no
 *   DISPATCH_TICK_STUCK, no DISPATCH_TICK_ABANDONED — and, because stopping waiting is not cancelling, the work it
 *   stopped waiting for is detached: no later tick starts that phase beside it (each would hold another connection or
 *   lock behind the first), they settle there at once, it is recorded once, and the phase runs again as soon as the
 *   first run settles.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';

const calls = vi.hoisted(() => ({ brainOnly: 0, settle: 0, backfill: 0, releaseHungSettle: (): void => undefined }));

// A housekeeping pass that never answers.
vi.mock('../server/services/bins/brainOnly.ts', () => ({
  enforceBrainOnly: () => {
    calls.brainOnly += 1;
    return new Promise(() => undefined);
  },
}));

// A fire-path phase whose first call does not answer until the test releases it, and whose later calls do.
vi.mock('../server/services/dispatch/deliveryProof.ts', () => ({
  settleDeliveryProofs: () => {
    calls.settle += 1;
    if (calls.settle > 1) return Promise.resolve([]);
    return new Promise((resolve) => {
      calls.releaseHungSettle = () => resolve([]);
    });
  },
}));
vi.mock('../server/services/dispatch/deliveryEvidence.ts', () => ({
  backfillDeliveryEvidenceOnce: () => {
    calls.backfill += 1;
    return Promise.resolve();
  },
}));

import {
  DISPATCH_HOUSEKEEPING_PASS_MS,
  DISPATCH_TICK_BUDGET_MS,
  DISPATCH_TICK_STUCK_MS,
  detachedDispatchPhases,
  dispatchTickPhase,
  startDispatcher,
  stopDispatcher,
} from '../server/services/dispatch/loop.ts';

afterEach(() => {
  stopDispatcher();
});

async function events(type: string): Promise<Array<{ reason: string | null }>> {
  return await getDb().all<{ reason: string | null }>('SELECT reason FROM bin_events WHERE event_type = ? ORDER BY at', [type]);
}

async function until(predicate: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return await predicate();
}

describe('a dispatch tick is held to its budget', () => {
  it('sits between the slowest measured pass and the stuck bound, with housekeeping bounded tighter', () => {
    expect(DISPATCH_TICK_BUDGET_MS).toBeGreaterThan(60_000);
    expect(DISPATCH_TICK_BUDGET_MS).toBeLessThan(DISPATCH_TICK_STUCK_MS);
    expect(DISPATCH_HOUSEKEEPING_PASS_MS).toBeLessThan(DISPATCH_TICK_BUDGET_MS);
  });

  it('detaches a hung housekeeping pass by name, ends a hung fire-path phase at the budget, never stacks it, and runs it again once it settles', async () => {
    await freshProject();
    const budgetMs = 4_000;
    const started = Date.now();
    startDispatcher(100, { budgetMs, housekeepingPassMs: 200 });

    // The housekeeping pass that never answered is detached and recorded with its name.
    expect(await until(async () => (await events('DISPATCH_PHASE_OVERRAN')).length > 0, 10_000)).toBe(true);
    expect((await events('DISPATCH_PHASE_OVERRAN'))[0]?.reason).toContain('brain-only');

    // The fire-path phase that never answered ends the tick at its budget, named — well inside the stuck bound.
    expect(await until(async () => (await events('DISPATCH_TICK_BUDGET_SPENT')).length > 0, budgetMs + 15_000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(DISPATCH_TICK_STUCK_MS);
    expect((await events('DISPATCH_TICK_BUDGET_SPENT'))[0]?.reason).toContain('delivery-proof');

    // The work the budget stopped waiting for is still running, so it is detached rather than forgotten.
    expect(detachedDispatchPhases()).toContain('delivery-proof');
    // Later ticks reach the phase and settle there without starting it beside the run still holding it: the refusal
    // is recorded once, however many ticks reach it, and no second budget is spent waiting behind the same work.
    expect(await until(async () => (await events('DISPATCH_PHASE_STILL_RUNNING')).length > 0, 10_000)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(calls.settle).toBe(1);
    expect(calls.backfill).toBe(0);
    const stillRunning = await events('DISPATCH_PHASE_STILL_RUNNING');
    expect(stillRunning).toHaveLength(1);
    expect(stillRunning[0]?.reason).toContain('delivery-proof');
    expect(await events('DISPATCH_TICK_BUDGET_SPENT')).toHaveLength(1);

    // Once the first run settles the phase is released, and the next tick runs it again and goes past it.
    calls.releaseHungSettle();
    expect(await until(() => calls.settle >= 2 && calls.backfill >= 1, 15_000)).toBe(true);
    expect(detachedDispatchPhases()).not.toContain('delivery-proof');
    // And the tick in flight settles: once the timer stops, the loop is idle rather than held.
    stopDispatcher();
    expect(await until(() => dispatchTickPhase() === 'idle', 15_000)).toBe(true);
    // No tick was held by the detached housekeeping pass: a budget is never spent waiting on it.
    for (const spent of await events('DISPATCH_TICK_BUDGET_SPENT')) expect(spent.reason).not.toContain('brain-only');

    // The hung pass was never started beside itself, and the supervisor never had to step in.
    expect(calls.brainOnly).toBe(1);
    expect(await events('DISPATCH_TICK_STUCK')).toEqual([]);
    expect(await events('DISPATCH_TICK_ABANDONED')).toEqual([]);
  }, 60_000);
});
