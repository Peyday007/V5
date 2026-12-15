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
 *   the same phase again — no DISPATCH_TICK_STUCK, no DISPATCH_TICK_ABANDONED.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';

const calls = vi.hoisted(() => ({ brainOnly: 0, settle: 0, backfill: 0, hangEvery: false, backfillHangs: false, settleAnswers: false }));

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
    return !calls.settleAnswers && (calls.settle === 1 || calls.hangEvery) ? new Promise(() => undefined) : Promise.resolve([]);
  },
}));
vi.mock('../server/services/dispatch/deliveryEvidence.ts', () => ({
  // The process's first-tick backfill (the recorded stall's cause): it answers, or, when told to, it never does.
  backfillDeliveryEvidenceOnce: () => {
    calls.backfill += 1;
    return calls.backfillHangs ? new Promise(() => undefined) : Promise.resolve();
  },
}));

import {
  DISPATCH_HOUSEKEEPING_PASS_MS,
  DISPATCH_TICK_BUDGET_MS,
  DISPATCH_TICK_STUCK_MS,
  dispatchTickPhase,
  startDispatcher,
  stopDispatcher,
} from '../server/services/dispatch/loop.ts';

/*
 * The modules a tick loads lazily, loaded one at a time before any loop starts (as `dispatchTickStuck.test.ts` does):
 * first loads of modules that import each other, started concurrently by a detached pass and the tick beside it, can
 * wait on each other in the test runner for ever — a hang of the runner, not of the tick.
 */
beforeAll(async () => {
  for (const load of [
    () => import('../server/repos/bins.ts'),
    () => import('../server/repos/workQueue.ts'),
    () => import('../server/services/coordinator/coordinator.ts'),
    () => import('../server/services/factory/program/unblock.ts'),
    () => import('../server/services/factory/stranded.ts'),
    () => import('../server/services/failureMemory/guard.ts'),
    () => import('../server/services/fleet/arrivalIdentity.ts'),
    () => import('../server/services/fleet/autoRecovery.ts'),
    () => import('../server/services/fleet/connectorBinding.ts'),
    () => import('../server/services/fleet/recoveryProbe.ts'),
    () => import('../server/services/freeLane/coverage.ts'),
    () => import('../server/services/improvement/activation.ts'),
    () => import('../server/services/infra/incidents.ts'),
    () => import('../server/services/research/auditAdmission.ts'),
    () => import('../server/services/dispatch/scaler.ts'),
  ]) {
    await load();
  }
}, 120_000);

afterEach(() => {
  stopDispatcher();
});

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

  it('detaches a hung housekeeping pass by name, ends a hung fire-path phase at the budget, and the next tick runs it', async () => {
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
    // Spending the budget is the stall, reported to failure memory — and it was closed only by the clean tick after it.
    expect(await until(async () => (await findingKinds('dispatch_tick_stuck')).includes('INVESTIGATION'), 10_000)).toBe(true);
  }, 60_000);

  it('keeps the stall open in failure memory while a fire-path phase hangs on every tick', async () => {
    await freshProject();
    calls.hangEvery = true;
    try {
      const budgetMs = 1_000;
      startDispatcher(100, { budgetMs, housekeepingPassMs: 200 });
      // Two ticks spend their budget in the same phase: the hang recurs on unchanged input.
      expect(await until(async () => (await events('DISPATCH_TICK_BUDGET_SPENT')).length >= 2, 20_000)).toBe(true);
      stopDispatcher();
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

  /*
   * The cause, reproduced. Production's stalls came after a restart, lasted minutes and cleared by themselves; the one
   * long piece of work only a process's first tick does is the delivery-evidence backfill, which was awaited on the
   * fire path. However long it takes, the tick now goes past it to the fire path and settles without spending its
   * budget, and the backfill is never started a second time beside itself.
   */
  it('does not hold the tick on the boot backfill of delivery evidence, however long it runs', async () => {
    await freshProject();
    calls.backfillHangs = true;
    calls.settleAnswers = true;
    try {
      const budgetMs = 120_000;
      const settleBefore = calls.settle;
      const backfillBefore = calls.backfill;
      const started = Date.now();
      startDispatcher(100, { budgetMs, housekeepingPassMs: 200 });
      // The backfill that never answered is detached by name…
      expect(await until(async () => (await events('DISPATCH_PHASE_OVERRAN')).some((e) => e.reason?.includes('delivery-evidence')), 10_000)).toBe(true);
      // …and the ticks go on past it: two of them reach the fire path, long before the budget could have ended them.
      expect(await until(() => calls.settle >= settleBefore + 2, 60_000)).toBe(true);
      expect(Date.now() - started).toBeLessThan(budgetMs);
      stopDispatcher();
      expect(await until(() => dispatchTickPhase() === 'idle', 15_000)).toBe(true);
      // No tick spent its budget waiting on it, and it was never started beside itself.
      expect(await events('DISPATCH_TICK_BUDGET_SPENT')).toEqual([]);
      expect(await events('DISPATCH_TICK_STUCK')).toEqual([]);
      expect(calls.backfill - backfillBefore).toBe(1);
    } finally {
      calls.backfillHangs = false;
      calls.settleAnswers = false;
    }
  }, 150_000);
});
