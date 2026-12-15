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
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';

const calls = vi.hoisted(() => ({
  brainOnly: 0,
  settle: 0,
  backfill: 0,
  hangEvery: false,
  hangProbe: false,
  probes: 0,
  releaseHungSettle: (): void => undefined,
}));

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
    // Every call, while a test says the phase hangs on every tick.
    if (calls.hangEvery) return new Promise(() => undefined);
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

// A recovery-probe settlement — one statement inside fleet health, whose try/catch swallows every error — that hangs
// while a test says so, and otherwise is the real one.
vi.mock('../server/services/fleet/recoveryProbe.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../server/services/fleet/recoveryProbe.ts')>();
  return {
    ...real,
    settleRecoveryProbes: (...args: Parameters<typeof real.settleRecoveryProbes>) => {
      if (!calls.hangProbe) return real.settleRecoveryProbes(...args);
      calls.probes += 1;
      return new Promise(() => undefined);
    },
  };
});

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

// The tick's lazy modules, loaded one at a time before any tick runs: first loads of modules that import each other,
// started concurrently by a tick and a detached pass, can wait on each other for ever in the test runner (as in
// `dispatchTickStuck.test.ts`). The ticks here reach fleet health, so they load all of them.
beforeAll(async () => {
  for (const load of [
    () => import('../server/services/factory/stranded.ts'),
    () => import('../server/services/fleet/connectorBinding.ts'),
    () => import('../server/services/fleet/arrivalIdentity.ts'),
    () => import('../server/services/fleet/recoveryProbe.ts'),
    () => import('../server/services/fleet/autoRecovery.ts'),
    () => import('../server/services/failureMemory/guard.ts'),
    () => import('../server/services/infra/incidents.ts'),
  ]) {
    await load();
  }
}, 60_000);

async function events(type: string): Promise<Array<{ reason: string | null }>> {
  return await getDb().all<{ reason: string | null }>('SELECT reason FROM bin_events WHERE event_type = ? ORDER BY at', [type]);
}

/** What failure memory holds for an operation: the kinds recorded against it. */
async function findingKinds(operation: string): Promise<string[]> {
  const rows = await getDb().all<{ kind: string }>('SELECT kind FROM failure_events WHERE operation = ?', [operation]);
  return rows.map((row) => row.kind);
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
    // Spending the budget is the stall, reported to failure memory — and it was closed only by the clean tick after it.
    expect(await until(async () => (await findingKinds('dispatch_tick_stuck')).includes('INVESTIGATION'), 10_000)).toBe(true);
  }, 60_000);

  it('keeps the stall open in failure memory while a fire-path phase hangs on every tick', async () => {
    await freshProject();
    calls.hangEvery = true;
    try {
      const budgetMs = 1_000;
      const settleBefore = calls.settle;
      startDispatcher(100, { budgetMs, housekeepingPassMs: 200 });
      // One tick spends its budget in the phase, and later ticks meet the same hang still running there: the stall
      // recurs on unchanged input, and the phase is not started beside it.
      expect(await until(async () => (await events('DISPATCH_TICK_BUDGET_SPENT')).length >= 1, 20_000)).toBe(true);
      expect(await until(async () => (await events('DISPATCH_PHASE_STILL_RUNNING')).length >= 1, 20_000)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      stopDispatcher();
      expect(calls.settle - settleBefore).toBe(1);
      expect(await until(() => dispatchTickPhase() === 'idle', 15_000)).toBe(true);
      // Reported, under the operation the recurrence is counted by…
      expect(await until(async () => (await findingKinds('dispatch_tick_stuck')).includes('INVESTIGATION'), 10_000)).toBe(true);
      // …and never verified cleared by a tick that only gave up waiting.
      await new Promise((resolve) => setTimeout(resolve, 500));
      const kinds = await findingKinds('dispatch_tick_stuck');
      expect(kinds).not.toContain('RESUMED');
      expect(kinds).not.toContain('VERIFIED');
    } finally {
      calls.hangEvery = false;
    }
  }, 60_000);

  it('names the fleet-health statement that holds the tick, though its block swallows the refusal', async () => {
    await freshProject();
    calls.hangProbe = true;
    try {
      const budgetMs = 1_000;
      startDispatcher(100, { budgetMs, housekeepingPassMs: 200 });
      const spentIn = async () => (await events('DISPATCH_TICK_BUDGET_SPENT')).map((e) => e.reason ?? '');
      expect(await until(async () => (await spentIn()).some((r) => r.includes('recovery-probes')), 20_000)).toBe(true);
      // Named by the statement, not by the block around it, and not by whatever step happened to throw next.
      for (const reason of await spentIn()) {
        expect(reason).not.toContain('fleet-health');
        expect(reason).not.toContain('auto-recovery');
        expect(reason).not.toContain('ensure-intents');
      }
      // Detached by that name, and never started beside itself while it runs.
      expect(detachedDispatchPhases()).toContain('recovery-probes');
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      stopDispatcher();
      expect(calls.probes).toBe(1);
      expect(await until(() => dispatchTickPhase() === 'idle', 15_000)).toBe(true);
    } finally {
      calls.hangProbe = false;
    }
  }, 60_000);
});
