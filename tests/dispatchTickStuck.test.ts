/**
 * A dispatch tick that never settles is recorded, then abandoned (§129).
 *
 * The loop never overlaps itself (`tickOverlap.test.ts`), so a tick whose promise never settled held the guard for
 * ever: nothing fired and no liveness moved, in a process that still answered `/healthz`. Past
 * `DISPATCH_TICK_STUCK_MS` the stall is recorded once and the guard still holds (a slow tick is not a hung one); past
 * `DISPATCH_TICK_ABANDON_MS` — beyond anything a bounded statement can take — the next tick starts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { DISPATCH_TICK_ABANDON_MS, DISPATCH_TICK_STUCK_MS, startDispatcher, stopDispatcher } from '../server/services/dispatch/loop.ts';

/**
 * Every module the tick loads lazily, loaded before the clock is faked. A first-time module load is real I/O that the
 * faked clock does not drive: one left to a tick after the abandonment could still be loading when the closing window
 * ran out, or two ticks' first loads of modules that import each other waited on each other, so the clean settle that
 * closes the findings was never observed (a 30 s timeout on the base commit as well).
 */
async function preloadTickModules(): Promise<void> {
  // One at a time: concurrent first loads of modules that import each other can wait on each other in the test runner.
  for (const load of [
    () => import('../server/repos/bins.ts'),
    () => import('../server/repos/workQueue.ts'),
    () => import('../server/services/bins/brainOnly.ts'),
    () => import('../server/services/coordinator/coordinator.ts'),
    () => import('../server/services/factory/program/unblock.ts'),
    () => import('../server/services/factory/stranded.ts'),
    () => import('../server/services/failureMemory/guard.ts'),
    () => import('../server/services/fleet/autoRecovery.ts'),
    () => import('../server/services/fleet/connectorBinding.ts'),
    () => import('../server/services/fleet/recoveryProbe.ts'),
    () => import('../server/services/freeLane/coverage.ts'),
    () => import('../server/services/improvement/activation.ts'),
    () => import('../server/services/infra/incidents.ts'),
    () => import('../server/services/research/auditAdmission.ts'),
    () => import('../server/services/dispatch/deliveryEvidence.ts'),
    () => import('../server/services/dispatch/deliveryProof.ts'),
    () => import('../server/services/dispatch/scaler.ts'),
  ]) {
    await load();
  }
}

afterEach(() => {
  stopDispatcher();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a dispatch tick that never settles', () => {
  it('is recorded once as stuck, holds the guard while it may still be slow, and is abandoned past the hung bound', async () => {
    await freshProject();
    await preloadTickModules();
    const db = getDb();
    const original = db.all.bind(db);
    let hung = false;
    let hungSql = '';
    let callsAfterHang = 0;
    // The first statement the first tick reads never answers; every later one does. Only a later tick issues that
    // statement again, so it alone is counted — other background readers share `db.all` and are not the loop.
    vi.spyOn(db, 'all').mockImplementation(((sql: string, params?: unknown[]) => {
      if (!hung) {
        hung = true;
        hungSql = sql;
        return new Promise(() => undefined);
      }
      if (sql === hungSql) callsAfterHang += 1;
      return original(sql, params as never);
    }) as typeof db.all);

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    startDispatcher(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(hung).toBe(true);
    // Inside the bound the loop waits for the tick it already started.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(callsAfterHang).toBe(0);
    // Past it, the stall is recorded — once, however many timer wakes pass — and the guard still holds.
    await vi.advanceTimersByTimeAsync(DISPATCH_TICK_STUCK_MS + 30_000);
    expect(callsAfterHang).toBe(0);
    let stuck = await original<{ n: number | string }>("SELECT COUNT(*) AS n FROM bin_events WHERE event_type = 'DISPATCH_TICK_STUCK'", []);
    expect(Number(stuck[0]?.n ?? 0)).toBe(1);
    // Past the hung bound the tick is abandoned and the loop runs again.
    await vi.advanceTimersByTimeAsync(DISPATCH_TICK_ABANDON_MS);
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 300));
    stopDispatcher();
    expect(callsAfterHang).toBeGreaterThan(0);
    stuck = await original<{ n: number | string }>("SELECT COUNT(*) AS n FROM bin_events WHERE event_type = 'DISPATCH_TICK_ABANDONED'", []);
    expect(Number(stuck[0]?.n ?? 0)).toBe(1);
    // And the defect is investigated through the shared failure memory, not only recorded.
    for (const operation of ['dispatch_tick_stuck', 'dispatch_tick_abandoned']) {
      const investigated = await original<{ n: number | string }>(
        "SELECT COUNT(*) AS n FROM failure_events WHERE kind = 'INVESTIGATION' AND operation = ?",
        [operation],
      );
      // At least once: the bin event above is the once-per-stall record; failure memory may coalesce a repeat.
      expect(Number(investigated[0]?.n ?? 0)).toBeGreaterThanOrEqual(1);
    }
    // The tick that started after the abandonment settled cleanly: the loop's work resumed and the transition holds
    // again, so each finding is RESUMED then VERIFIED by the loop itself — closed without a person.
    const closed = async (operation: string) => {
      const rows = await original<{ kind: string }>("SELECT kind FROM failure_events WHERE operation = ? AND kind IN ('RESUMED', 'VERIFIED')", [operation]);
      return new Set(rows.map((r) => r.kind));
    };
    // The rows above were stamped on the faked clock, ~26 min ahead; the closing ticks run on a clock still ahead of it.
    const ahead = Date.now() + DISPATCH_TICK_ABANDON_MS + DISPATCH_TICK_STUCK_MS + 60_000;
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(ahead);
    // One dispatcher, left running until both findings close: a tick on Postgres can take longer than a short window,
    // and stopping the loop between windows would leave the clean settle that closes them unobserved.
    startDispatcher(200);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && ((await closed('dispatch_tick_stuck')).size < 2 || (await closed('dispatch_tick_abandoned')).size < 2)) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    stopDispatcher();
    for (const operation of ['dispatch_tick_stuck', 'dispatch_tick_abandoned']) {
      expect([...(await closed(operation))].sort()).toEqual(['RESUMED', 'VERIFIED']);
    }
  });
});
