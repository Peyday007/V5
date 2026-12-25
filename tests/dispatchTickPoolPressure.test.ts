/**
 * A dispatch tick that throws on an exhausted pool backs off, and the tick's optional maintenance yields to pressure
 * (EXECUTION:dispatch_tick_failed; §63, §129).
 *
 * Production, 2026-12-02 → 12-05, 21 times: "A dispatch tick threw: The database pool had no free connection within
 * 10000ms: 8/8 connection(s) in use, 0 idle, 4 caller(s) waiting, ceiling 8." The loop released its guard and the next
 * timer wake, ten seconds on, queued a fresh tick behind the same exhausted pool; and the once-a-minute maintenance
 * block ran under database pressure beside the fires. The failure must still be recorded exactly as before — what
 * changes is that the loop waits before asking again, and that maintenance is throttled while the fire path is not.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { describePoolExhaustion } from '../server/db/adapters/postgres.ts';
import { countDatabaseFailure } from '../server/db/infra.ts';
import { databasePressure, ENTER_FAILURES, resetPressure, throttledDeferrals } from '../server/db/pressure.ts';
import {
  DISPATCH_MAINTENANCE_PASS,
  DISPATCH_TICK_ABANDON_MS,
  dispatchBackoffMs,
  dispatchTick,
  dispatchTickIfIdle,
  isTransientTickFailure,
  startDispatcher,
  stopDispatcher,
} from '../server/services/dispatch/loop.ts';

const brainOnly = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../server/services/bins/brainOnly.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../server/services/bins/brainOnly.ts')>();
  return {
    ...original,
    enforceBrainOnly: async (...args: Parameters<typeof original.enforceBrainOnly>) => {
      brainOnly.calls += 1;
      return original.enforceBrainOnly(...args);
    },
  };
});

const EXHAUSTED = describePoolExhaustion({ total: 8, idle: 0, waiting: 4, max: 8, timeoutMs: 10_000 });
const SUPERSEDE = /UPDATE bin_dispatch SET state = 'SUPERSEDED'/;

afterEach(() => {
  stopDispatcher();
  resetPressure();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a dispatch tick that throws on an exhausted pool', () => {
  it('is classified transient and backs off a bounded, growing interval', () => {
    expect(EXHAUSTED).toMatch(/no free connection within 10000ms: 8\/8/);
    expect(isTransientTickFailure(EXHAUSTED)).toBe(true);
    expect(isTransientTickFailure('Cannot read properties of undefined')).toBe(false);
    expect(dispatchBackoffMs(1)).toBeGreaterThan(10_000);
    expect(dispatchBackoffMs(2)).toBeGreaterThan(dispatchBackoffMs(1));
    expect(dispatchBackoffMs(1_000)).toBe(dispatchBackoffMs(10_000));
  });

  it('is still recorded and investigated, holds the loop off inside the backoff, and resumes and closes the finding after it', async () => {
    await freshProject();
    const db = getDb();
    const original = db.run.bind(db);
    let exhausted = true;
    let supersedes = 0;
    // The core statement every tick issues first after maintenance: refused while the pool is "exhausted".
    vi.spyOn(db, 'run').mockImplementation(((sql: string, params?: unknown[]) => {
      if (SUPERSEDE.test(sql)) {
        supersedes += 1;
        if (exhausted) return Promise.reject(new Error(EXHAUSTED));
      }
      return original(sql, params as never);
    }) as typeof db.run);

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true });
    startDispatcher(1_000);
    // The first tick reads the database for real, so wait on the real clock (performance.now is not faked).
    const failedEvents = async () =>
      Number((await db.all<{ n: number | string }>("SELECT COUNT(*) AS n FROM bin_events WHERE event_type = 'DISPATCH_TICK_FAILED'", []))[0]?.n ?? 0);
    await vi.advanceTimersByTimeAsync(1_000);
    const deadline = performance.now() + 30_000;
    while ((await failedEvents()) === 0 && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(supersedes).toBe(1);
    expect(await failedEvents()).toBe(1);

    // Inside the backoff no tick starts, however many timer wakes pass (the base commit re-ticked on the next wake).
    exhausted = false;
    await vi.advanceTimersByTimeAsync(dispatchBackoffMs(1) - 5_000);
    expect(supersedes).toBe(1);

    // Past it the loop runs again, settles cleanly, and closes the finding it reported — without a person.
    await vi.advanceTimersByTimeAsync(10_000);
    const resumedAt = performance.now() + 30_000;
    while (supersedes < 2 && performance.now() < resumedAt) {
      await vi.advanceTimersByTimeAsync(1_000);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(supersedes).toBeGreaterThanOrEqual(2);
    // The finding's rows were stamped on the faked clock; the closing ticks run on a clock still ahead of it, on a real
    // interval, left running until the finding closes (a tick on Postgres can outlast a short window).
    stopDispatcher();
    const ahead = Date.now() + 5 * 60_000;
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(ahead);
    startDispatcher(200);
    const closeBy = Date.now() + 30_000;
    const closed = async () => {
      const rows = await db.all<{ kind: string }>(
        "SELECT kind FROM failure_events WHERE operation = 'dispatch_tick_failed' AND kind IN ('RESUMED', 'VERIFIED')",
        [],
      );
      return new Set(rows.map((r) => r.kind));
    };
    while (Date.now() < closeBy && (supersedes < 2 || (await closed()).size < 2)) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    stopDispatcher();
    expect(supersedes).toBeGreaterThanOrEqual(2);
    const investigated = await db.all<{ n: number | string }>(
      "SELECT COUNT(*) AS n FROM failure_events WHERE kind = 'INVESTIGATION' AND operation = 'dispatch_tick_failed'",
      [],
    );
    expect(Number(investigated[0]?.n ?? 0)).toBeGreaterThanOrEqual(1);
    expect([...(await closed())].sort()).toEqual(['RESUMED', 'VERIFIED']);
  }, 60_000);
});

describe("the dispatch tick's maintenance under database pressure", () => {
  it('runs at most once per throttle interval under SHEDDING while the fire path runs every tick, and every pass at NORMAL', async () => {
    await freshProject();
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    // Far from any earlier test's last maintenance pass.
    vi.setSystemTime(Date.now() + 365 * 24 * 60 * 60_000);
    resetPressure();
    const shed = () => {
      for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('POOL_CHECKOUT_TIMEOUT');
      expect(databasePressure().state).toBe('SHEDDING');
    };

    shed();
    brainOnly.calls = 0;
    const first = await dispatchTick();
    expect(brainOnly.calls).toBe(1); // THROTTLED: its one run in this interval.
    expect(typeof first.fired).toBe('number');

    vi.setSystemTime(Date.now() + 61_000);
    shed();
    const second = await dispatchTick();
    expect(brainOnly.calls).toBe(1); // DEFERRED, and counted rather than silent.
    expect(throttledDeferrals()[DISPATCH_MAINTENANCE_PASS]).toBe(1);
    expect(typeof second.fired).toBe('number'); // The fire path still ran.

    // At NORMAL the minute's pass runs as it always did.
    resetPressure();
    vi.setSystemTime(Date.now() + 61_000);
    await dispatchTick();
    expect(brainOnly.calls).toBe(2);
  }, 60_000);
});

describe('an abandoned tick that throws on an exhausted pool after the loop moved on', () => {
  it('is still recorded, but holds no later tick off: only the tick holding the loop sets the backoff', async () => {
    await freshProject();
    const db = getDb();
    const original = db.run.bind(db);
    let supersedes = 0;
    let rejectHung: ((error: Error) => void) | null = null;
    // The first tick's core statement never answers until the test refuses it; every later tick's answers at once.
    vi.spyOn(db, 'run').mockImplementation(((sql: string, params?: unknown[]) => {
      if (SUPERSEDE.test(sql)) {
        supersedes += 1;
        if (supersedes === 1) return new Promise((_resolve, reject) => (rejectHung = reject));
      }
      return original(sql, params as never);
    }) as typeof db.run);
    const failedEvents = async () =>
      Number((await db.all<{ n: number | string }>("SELECT COUNT(*) AS n FROM bin_events WHERE event_type = 'DISPATCH_TICK_FAILED'", []))[0]?.n ?? 0);
    const waitFor = async (done: () => boolean | Promise<boolean>) => {
      const deadline = performance.now() + 30_000;
      while (!(await done()) && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    };

    // The loop's clock moves only when the test moves it, so no timer wake can land between the steps below.
    const interval = 5_000;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    startDispatcher(interval);
    await vi.advanceTimersByTimeAsync(interval);
    await waitFor(() => rejectHung !== null);
    expect(supersedes).toBe(1);

    // Past the hung bound the first tick is abandoned and the loop moves on to a later tick.
    await vi.advanceTimersByTimeAsync(DISPATCH_TICK_ABANDON_MS + interval);
    await waitFor(() => supersedes >= 2);
    expect(supersedes).toBeGreaterThanOrEqual(2);
    // Wait until the loop is idle again: the guarded pass runs only when no tick holds the loop, and then settles cleanly.
    let ranIdle = false;
    await waitFor(async () => (ranIdle = await dispatchTickIfIdle({})));
    expect(ranIdle).toBe(true);

    // Now the abandoned tick's statement is refused by an exhausted pool. Its failure is recorded as before.
    rejectHung!(new Error(EXHAUSTED));
    await waitFor(async () => (await failedEvents()) >= 1);
    expect(await failedEvents()).toBe(1);

    // And the loop's very next wake starts a tick, well inside the first backoff step: the late failure held nothing off.
    const before = supersedes;
    await vi.advanceTimersByTimeAsync(interval);
    await waitFor(() => supersedes > before);
    expect(supersedes).toBeGreaterThan(before);
  }, 120_000);
});

describe('planning judge work displaced to the free lane', () => {
  /*
   * EXECUTION:dispatch_idle_with_executable_work#2: watchDisplacedWork counts a PLAN_VERIFY item under a free-lane bin
   * as displaced and names a free-lane tick as the replacement, but the free lane answers only RESEARCH_* kinds, so
   * that tick never drains it. The dispatch tick must run the planning judge sweep, which does.
   */
  it('a PLAN_VERIFY item stranded under a spent free-lane bin is moved to a live review bin by the dispatch tick itself', async () => {
    const project = await freshProject();
    const db = getDb();
    const { createWorkstream } = await import('../server/repos/register.ts');
    const { createBin, getBin } = await import('../server/repos/bins.ts');
    const { enqueueWork, getWorkItem } = await import('../server/repos/workQueue.ts');
    const { laneCoverage } = await import('../server/services/freeLane/coverage.ts');
    const { FREE_LANE_WORK_TYPES } = await import('../server/services/freeLane/worker.ts');
    const { PLAN_VERIFY_WORK } = await import('../server/services/planning/sessionPlanning.ts');

    const goal = await createWorkstream({ projectId: project.project.id, title: 'Displaced verification', intent: 'synthetic', purpose: 'CAPABILITY', createdByUserId: null });
    const spent = await createBin({
      projectId: project.project.id,
      kind: 'PLAN_REVIEW',
      title: 'Verify research need-1 (attempt 1)',
      objective: 'Independent verification of research submitted for one planning question.',
      manifest: {
        objective: 'Independent verification of research submitted for one planning question.',
        why: 'test',
        independentOf: ['wkr_researcher'],
        lineage: { projectId: project.project.id, layerId: null, goal: null, orchestrationId: null },
        units: [],
        acceptableSources: [],
        excludedSources: [],
        evidence: [],
        outputs: [],
        authorizedActions: [],
        prohibitedActions: [],
        budgetUnits: 1,
        retry: { maxAttempts: 6, backoffSeconds: 60 },
        stoppingConditions: [],
      } as never,
      completionContract: 'PLAN_REVIEW_V1' as never,
      createdByType: 'SYSTEM',
      createdById: 'session-planning',
    });
    // Tagged as the free lane's and spent: the condition production recorded.
    await db.run(`UPDATE bins SET purpose = 'PLAY_RESEARCH', state = 'NEEDS_HUMAN', attempt_count = max_attempts WHERE id = ?`, [spent.id]);
    const item = await enqueueWork({
      projectId: project.project.id,
      binId: spent.id,
      workType: PLAN_VERIFY_WORK,
      payload: { goalId: goal.id, needId: 'need-1', attempt: 1, researcherPrincipal: 'wkr_researcher', claimIds: [], instructions: 'verify' },
      requiredScopes: ['project:read', 'queue:complete'],
      correlationId: `plan-verify:need-1:1:${goal.id}:unbound`,
      createdByType: 'SYSTEM',
      createdById: 'session-planning',
    });

    // The recorded class: displaced, and of a kind the free lane's tick cannot answer.
    const before = await laneCoverage();
    expect(before.displaced[PLAN_VERIFY_WORK]).toBe(1);
    expect((FREE_LANE_WORK_TYPES as readonly string[]).includes(PLAN_VERIFY_WORK)).toBe(false);

    // Far past any earlier maintenance pass or judge sweep in this worker.
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() + 2 * 365 * 24 * 60 * 60_000);
    resetPressure();
    await dispatchTick();

    const moved = (await getWorkItem(item.id))!;
    expect(moved.state).toBe('QUEUED');
    expect(moved.binId).not.toBe(spent.id);
    const fresh = (await getBin(moved.binId!))!;
    expect(fresh.state).toBe('READY');
    expect(fresh.manifest.independentOf).toEqual(['wkr_researcher']);
    // The spent bin keeps its history.
    expect((await getBin(spent.id))!.state).toBe('NEEDS_HUMAN');
    // Live, and admitted to a lane that answers PLAN_VERIFY: the same purpose gate as every other item, not lowered.
    const { workItemPurposeAdmits } = await import('../server/services/bins/brainOnly.ts');
    expect(await workItemPurposeAdmits({ bin_id: moved.binId, orchestration_id: null, project_id: project.project.id, work_type: PLAN_VERIFY_WORK })).toBe(true);
  }, 60_000);
});
