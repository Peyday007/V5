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

const calls = vi.hoisted(() => ({
  brainOnly: 0,
  settle: 0,
  backfill: 0,
  backfillHangs: false,
  hangEvery: false,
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
    // A boot's walk of the delivery ledger that does not answer — the stall production measured after every restart.
    if (calls.backfillHangs) return new Promise(() => undefined);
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

  it('never holds the fire path on the boot walk of the delivery ledger: the tick fires past it, and it is not walked twice', async () => {
    // The recorded cause: the stalls came after restarts, lasted minutes and cleared by themselves, and the one long walk
    // only a process's first tick does is the delivery-evidence backfill — awaited inside `delivery-proof`, so the first
    // tick (and, under the budget, every tick after it) stopped there. Before this change this test spends the budget in
    // `delivery-proof` and no tick passes it; after it, ticks go on past the walk while it is still running.
    await freshProject();
    calls.backfillHangs = true;
    try {
      const budgetMs = 2_000;
      const backfillBefore = calls.backfill;
      const settleBefore = calls.settle;
      startDispatcher(100, { budgetMs, housekeepingPassMs: 200 });
      expect(await until(async () => (await events('DISPATCH_PHASE_OVERRAN')).some((one) => one.reason?.includes('delivery-evidence')), 10_000)).toBe(true);
      // Several ticks reach `delivery-proof` and settle it, each going on past the walk that has not answered…
      expect(await until(() => calls.settle - settleBefore >= 3, 15_000)).toBe(true);
      // …long enough that a tick held there would have spent its budget.
      await new Promise((resolve) => setTimeout(resolve, budgetMs + 1_000));
      stopDispatcher();
      expect(await until(() => dispatchTickPhase() === 'idle', 15_000)).toBe(true);
      for (const spent of await events('DISPATCH_TICK_BUDGET_SPENT')) {
        expect(spent.reason).not.toContain('delivery-proof');
        expect(spent.reason).not.toContain('delivery-evidence');
      }
      expect(detachedDispatchPhases()).not.toContain('delivery-proof');
      // The walk still running is not started beside itself, however many ticks pass it.
      expect(detachedDispatchPhases()).toContain('delivery-evidence');
      expect(calls.backfill - backfillBefore).toBe(1);
      expect(await events('DISPATCH_TICK_STUCK')).toEqual([]);
    } finally {
      calls.backfillHangs = false;
    }
  }, 60_000);

  it('resolves each worker session once per boot walk, not once per event it reported', async () => {
    // The walk re-reads every event whose session resolves to no Routine on every boot (nothing was written to skip it
    // by), and one session reports many events: resolving it per event made the walk one statement per event.
    const fixture = await freshProject();
    const { backfillDeliveryEvidence } = await vi.importActual<typeof import('../server/services/dispatch/deliveryEvidence.ts')>(
      '../server/services/dispatch/deliveryEvidence.ts',
    );
    const now = new Date().toISOString();
    const head = 'a'.repeat(40);
    const db = getDb();
    await db.run(
      `INSERT INTO factory_change_requests (id, project_id, submission_key, objective, expected_outcome, repository, base_branch, base_sha, rollback_requirement, created_at, updated_at)
       VALUES ('fcr_walk', ?, 'k', 'o', 'e', 'https://github.com/Peyday007/V5', 'production', ?, 'r', ?, ?)`,
      [fixture.project.id, head, now, now] as never[],
    );
    await db.run(
      `INSERT INTO factory_campaigns (id, change_request_id, project_id, base_sha, integration_branch, execution_mode, started_at, created_at, updated_at)
       VALUES ('fcp_walk', 'fcr_walk', ?, ?, 'i', 'REMOTE', ?, ?, ?)`,
      [fixture.project.id, head, now, now, now] as never[],
    );
    const events = 30;
    for (let i = 0; i < events; i++) {
      await db.run(
        `INSERT INTO factory_events (id, campaign_id, session_id, kind, evidence_class, detail, at)
         VALUES (?, 'fcp_walk', ?, 'UNIT_IMPLEMENTED', 'MEASURED', ?, ?)`,
        // Two sessions Brain never fired at a Routine (no bin_dispatch row): attributable to nobody.
        [`fev_walk${i}`, `cse_UNROUTED0000${i % 2}`, JSON.stringify({ binId: `bin_walk${i}`, headSha: head }), now] as never[],
      );
    }
    const realAll = db.all.bind(db);
    const realGet = db.get.bind(db);
    const statements: string[] = [];
    db.all = (async (sql: string, params?: unknown[]) => (statements.push(sql), realAll(sql, params as never))) as typeof db.all;
    db.get = (async (sql: string, params?: unknown[]) => (statements.push(sql), realGet(sql, params as never))) as typeof db.get;
    let walk;
    try {
      walk = await backfillDeliveryEvidence();
    } finally {
      db.all = realAll;
      db.get = realGet;
    }
    expect(walk).toEqual({ examined: events, credited: 0 });
    // The history, the recorded keys, and one routing question per distinct session — not one per event.
    expect(statements.length).toBe(2 + 2);
  });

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
});
