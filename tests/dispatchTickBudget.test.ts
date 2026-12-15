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
 * - a phase on the fire path that never answers ends the tick at its budget, recorded by phase, and the next tick runs
 *   the same phase again — no DISPATCH_TICK_STUCK, no DISPATCH_TICK_ABANDONED;
 * - and the cause the production records point at (each recurrence settled by itself a little past five minutes, after
 *   restarts and under database pressure): a per-item loop of individually bounded statements whose sum has no bound.
 *   At the budget that loop's *work* stops at its next checkpoint — no item is processed after the tick has settled,
 *   which a `Promise.race` that only stopped waiting could not give — and the spent budget is reported to failure
 *   memory by phase instead of being closed as a clean settle.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';

const calls = vi.hoisted(() => ({
  brainOnly: 0,
  settle: 0,
  backfill: 0,
  slowBins: false,
  ensured: 0,
  abortAfter: 0,
  controller: null as AbortController | null,
  reported: [] as Array<{ operation: string; message: string }>,
}));

// A page of dispatchable bins, each one item of slow-but-bounded work: the loop shape the production stalls came from.
vi.mock('../server/repos/bins.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../server/repos/bins.ts')>();
  return {
    ...original,
    listDispatchableBinHeads: (...args: Parameters<typeof original.listDispatchableBinHeads>) =>
      calls.slowBins
        ? Promise.resolve(Array.from({ length: 50 }, (_, i) => ({ id: `bin_slow_${i}`, projectId: 'prj_slow' })))
        : original.listDispatchableBinHeads(...args),
    ensureDispatchIntent: async (...args: Parameters<typeof original.ensureDispatchIntent>) => {
      if (!calls.slowBins) return await original.ensureDispatchIntent(...args);
      calls.ensured += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      // The budget runs out while this item is in flight.
      if (calls.ensured === calls.abortAfter) calls.controller?.abort();
      return false;
    },
  };
});

// Failure memory, observed: what the tick reports, and whether it closes anything.
vi.mock('../server/services/failureMemory/guard.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../server/services/failureMemory/guard.ts')>();
  return {
    ...original,
    reportFailure: async (input: Parameters<typeof original.reportFailure>[0]) => {
      calls.reported.push({ operation: input.operation, message: input.message });
      return await original.reportFailure(input);
    },
  };
});

// A housekeeping pass that never answers.
vi.mock('../server/services/bins/brainOnly.ts', () => ({
  enforceBrainOnly: () => {
    calls.brainOnly += 1;
    return new Promise(() => undefined);
  },
}));

// A fire-path phase whose first call never answers and whose later calls do.
vi.mock('../server/services/dispatch/deliveryProof.ts', () => ({
  settleDeliveryProofs: () => {
    calls.settle += 1;
    return calls.settle === 1 && !calls.slowBins ? new Promise(() => undefined) : Promise.resolve([]);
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
  DISPATCH_STEP_GRACE_MS,
  DISPATCH_TICK_BUDGET_MS,
  dispatchTick,
  DISPATCH_TICK_STUCK_MS,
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
    // A phase given its grace to stop still ends the tick before the stuck bound.
    expect(DISPATCH_TICK_BUDGET_MS + DISPATCH_STEP_GRACE_MS).toBeLessThan(DISPATCH_TICK_STUCK_MS);
  });

  it('detaches a hung housekeeping pass by name, ends a hung fire-path phase at the budget, and the next tick runs it', async () => {
    await freshProject();
    const budgetMs = 4_000;
    const started = Date.now();
    startDispatcher(100, { budgetMs, housekeepingPassMs: 200, stepGraceMs: 200 });

    // The housekeeping pass that never answered is detached and recorded with its name.
    expect(await until(async () => (await events('DISPATCH_PHASE_OVERRAN')).length > 0, 10_000)).toBe(true);
    expect((await events('DISPATCH_PHASE_OVERRAN'))[0]?.reason).toContain('brain-only');

    // The fire-path phase that never answered ends the tick at its budget, named — well inside the stuck bound.
    expect(await until(async () => (await events('DISPATCH_TICK_BUDGET_SPENT')).length > 0, budgetMs + 15_000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(DISPATCH_TICK_STUCK_MS);
    expect((await events('DISPATCH_TICK_BUDGET_SPENT'))[0]?.reason).toContain('delivery-proof');

    // The next tick runs the same phase again and goes past it.
    expect(await until(() => calls.settle >= 2 && calls.backfill >= 1, 15_000)).toBe(true);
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

  it('stops a per-item loop at its next checkpoint when the budget runs out, and reports it rather than closing it', async () => {
    await freshProject();
    calls.slowBins = true;
    calls.ensured = 0;
    calls.abortAfter = 5;
    calls.reported.length = 0;
    calls.controller = new AbortController();
    try {
      const result = await dispatchTick({ signal: calls.controller.signal, housekeepingPassMs: 200, stepGraceMs: 5_000 });

      // The tick ended in the loop's phase, and the loop's work stopped after the item in flight — not 45 items later.
      expect(result.budgetSpentIn).toBe('ensure-intents');
      expect(calls.ensured).toBe(5);
      const spent = await events('DISPATCH_TICK_BUDGET_SPENT');
      expect(spent.at(-1)?.reason).toContain('ensure-intents');
      expect(spent.at(-1)?.reason).toContain('stopped at a checkpoint');

      // Nothing the tick started goes on after it settled: no statement beside the next tick.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(calls.ensured).toBe(5);
      expect(dispatchTickPhase()).toBe('idle');

      // The spent budget is a defect in failure memory, named by phase — never a clean settle.
      expect(
        await until(() => calls.reported.some((r) => r.operation === 'dispatch_tick_stuck' && r.message.includes('ensure-intents')), 5_000),
      ).toBe(true);
    } finally {
      calls.slowBins = false;
      calls.controller = null;
    }
  }, 30_000);
});
