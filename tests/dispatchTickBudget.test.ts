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
 * - a statement inside the fleet-health section that never answers is named by its own phase (here the recovery-probe
 *   settlement), not by one coarse "fleet health" — even though the try/catch around it swallows every error,
 *   including the budget's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';

const calls = vi.hoisted(() => ({ brainOnly: 0, settle: 0, backfill: 0, probes: 0, hangEvery: false }));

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
    return calls.settle === 1 || calls.hangEvery ? new Promise(() => undefined) : Promise.resolve([]);
  },
}));
// A fleet-health statement, inside a try/catch that swallows its errors, whose first call never answers.
vi.mock('../server/services/fleet/recoveryProbe.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/services/fleet/recoveryProbe.ts')>()),
  settleRecoveryProbes: () => {
    calls.probes += 1;
    return calls.probes === 1 ? new Promise(() => undefined) : Promise.resolve([]);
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
    // First-time module loads are real I/O outside any phase; under a loaded runner they, not a phase, ate the window.
    for (const load of [
      () => import('../server/services/factory/stranded.ts'),
      () => import('../server/services/fleet/connectorBinding.ts'),
      () => import('../server/services/fleet/arrivalIdentity.ts'),
      () => import('../server/services/fleet/recoveryProbe.ts'),
      () => import('../server/services/fleet/autoRecovery.ts'),
    ]) {
      await load();
    }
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

    // Inside fleet health, the statement that held the tick is named, though its try/catch swallowed the abort.
    expect(await until(async () => (await events('DISPATCH_TICK_BUDGET_SPENT')).length > 1, budgetMs + 30_000)).toBe(true);
    expect((await events('DISPATCH_TICK_BUDGET_SPENT'))[1]?.reason).toContain('phase recovery-probes;');
    expect(await until(() => calls.probes >= 2, 15_000)).toBe(true);
    for (const spent of await events('DISPATCH_TICK_BUDGET_SPENT')) expect(spent.reason).not.toContain('fleet-health');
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
  }, 120_000);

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
});
