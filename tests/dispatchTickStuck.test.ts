/**
 * A dispatch tick that never settles no longer stops the dispatcher (§129).
 *
 * The loop never overlaps itself, so a tick whose promise never settled held the guard for ever: nothing fired,
 * nothing re-armed and no liveness moved, in a process that still answered `/healthz`. Past `DISPATCH_TICK_STUCK_MS`
 * the stall is recorded and the next tick starts beside it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { DISPATCH_TICK_STUCK_MS, startDispatcher, stopDispatcher } from '../server/services/dispatch/loop.ts';

afterEach(() => {
  stopDispatcher();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a dispatch tick that never settles', () => {
  it('is recorded as stuck, and the next tick starts beside it', async () => {
    await freshProject();
    const db = getDb();
    const original = db.all.bind(db);
    let hung = false;
    let callsAfterHang = 0;
    // The first statement the first tick reads never answers; every later one does.
    vi.spyOn(db, 'all').mockImplementation(((sql: string, params?: unknown[]) => {
      if (!hung) {
        hung = true;
        return new Promise(() => undefined);
      }
      callsAfterHang += 1;
      return original(sql, params as never);
    }) as typeof db.all);

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    startDispatcher(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(hung).toBe(true);
    // Inside the bound the loop waits for the tick it already started.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(callsAfterHang).toBe(0);
    // Past it, the stall is recorded and another tick runs.
    await vi.advanceTimersByTimeAsync(DISPATCH_TICK_STUCK_MS);
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 200));
    stopDispatcher();
    expect(callsAfterHang).toBeGreaterThan(0);
    const stuck = await original<{ n: number | string }>("SELECT COUNT(*) AS n FROM bin_events WHERE event_type = 'DISPATCH_TICK_STUCK'", []);
    expect(Number(stuck[0]?.n ?? 0)).toBeGreaterThanOrEqual(1);
  });
});
