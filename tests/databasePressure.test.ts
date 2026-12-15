import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  advance,
  databasePressure,
  ENTER_FAILURES,
  ENTER_P90_MS,
  ENTER_STALLED_MS,
  LEAVE_P90_MS,
  LEAVE_STALLED_MS,
  MIN_SAMPLES,
  RECOVER_AFTER_MS,
  resetPressure,
  SHEDDING_THROTTLE_INTERVAL_MS,
  throttledDeferrals,
  throttleUnderPressure,
} from '../server/db/pressure.ts';
import { countDatabaseFailure, noteStall, noteStatement, resetInfraCounters, resetStallLog } from '../server/db/infra.ts';
import { createGoalPlanningPass, DEFERRABLE_UNDER_PRESSURE, GOAL_PLANS_PASS_LIMIT_MS, researchFunnelPass, runPass, settleGoalPlans, startGoalPlans } from '../server/services/russell/loop.ts';
import { processReadings } from '../server/services/infra/incidents.ts';
import { goalPlanningRuntime } from '../server/services/planning/planningMeter.ts';

const fast = (n = MIN_SAMPLES) => Array.from({ length: n }, () => 40);
const slow = (n = MIN_SAMPLES) => Array.from({ length: n }, () => ENTER_P90_MS + 1);

describe('database pressure: entering and leaving', () => {
  beforeEach(() => resetPressure(0));

  it('stays NORMAL in healthy time', () => {
    expect(advance({ times: fast(200), failures: 0 }, 1_000).state).toBe('NORMAL');
  });

  it('enters SHEDDING when the 90th percentile reaches the pool checkout bound', () => {
    const reading = advance({ times: slow(), failures: 0 }, 1_000);
    expect(reading.state).toBe('SHEDDING');
    expect(reading.reason).toMatch(/90th-percentile/);
  });

  it('enters SHEDDING when the database could not answer three statements', () => {
    expect(advance({ times: [], failures: ENTER_FAILURES }, 1_000).state).toBe('SHEDDING');
  });

  it('does not decide on too few samples', () => {
    expect(advance({ times: slow(MIN_SAMPLES - 1), failures: ENTER_FAILURES - 1 }, 1_000).state).toBe('NORMAL');
  });

  it('a few slow statements among many fast ones are not pressure', () => {
    expect(advance({ times: [...fast(95), ...slow(5)], failures: 0 }, 1_000).state).toBe('NORMAL');
  });

  it('leaves only after five continuous healthy minutes', () => {
    advance({ times: slow(), failures: 0 }, 0);
    expect(advance({ times: fast(), failures: 0 }, 1_000).state).toBe('SHEDDING');
    expect(advance({ times: fast(), failures: 0 }, 1_000 + RECOVER_AFTER_MS - 1).state).toBe('SHEDDING');
    const back = advance({ times: fast(), failures: 0 }, 1_000 + RECOVER_AFTER_MS);
    expect(back.state).toBe('NORMAL');
    expect(back.reason).toMatch(/recovered/);
  });

  it('one bad window restarts the recovery clock', () => {
    advance({ times: slow(), failures: 0 }, 0);
    advance({ times: fast(), failures: 0 }, 1_000);
    advance({ times: fast(), failures: ENTER_FAILURES }, 200_000);
    expect(advance({ times: fast(), failures: 0 }, 1_000 + RECOVER_AFTER_MS).state).toBe('SHEDDING');
  });

  it('a middling 90th percentile neither enters nor recovers', () => {
    const middling = Array.from({ length: 50 }, () => LEAVE_P90_MS + 1);
    expect(advance({ times: middling, failures: 0 }, 0).state).toBe('NORMAL');
    advance({ times: slow(), failures: 0 }, 1);
    expect(advance({ times: middling, failures: 0 }, 1 + RECOVER_AFTER_MS * 2).state).toBe('SHEDDING');
  });

  it('a steady one or two failures beside a fast 90th percentile does not hold it', () => {
    advance({ times: slow(), failures: 0 }, 0);
    advance({ times: fast(), failures: ENTER_FAILURES - 1 }, 1_000);
    expect(advance({ times: fast(), failures: ENTER_FAILURES - 1 }, 1_000 + RECOVER_AFTER_MS).state).toBe('NORMAL');
  });

  it('enters SHEDDING when this process\'s event loop is held, however fast the database answers', () => {
    // Deploy 43170557687: statements fast, the loop stalled 2–12 s at a time.
    expect(advance({ times: fast(200), failures: 0, stalledMs: ENTER_STALLED_MS - 1 }, 1_000).state).toBe('NORMAL');
    const reading = advance({ times: fast(200), failures: 0, stalledMs: ENTER_STALLED_MS }, 2_000);
    expect(reading.state).toBe('SHEDDING');
    expect(reading.reason).toMatch(/event loop was stalled/);
  });

  it('does not recover while the loop still stalls, and recovers once it stops', () => {
    advance({ times: fast(), failures: 0, stalledMs: ENTER_STALLED_MS }, 0);
    expect(advance({ times: fast(), failures: 0, stalledMs: LEAVE_STALLED_MS }, 1_000).state).toBe('SHEDDING');
    expect(advance({ times: fast(), failures: 0, stalledMs: LEAVE_STALLED_MS }, 1_000 + RECOVER_AFTER_MS).state).toBe('SHEDDING');
    advance({ times: fast(), failures: 0, stalledMs: 0 }, 2_000 + RECOVER_AFTER_MS);
    expect(advance({ times: fast(), failures: 0, stalledMs: 0 }, 2_000 + 2 * RECOVER_AFTER_MS).state).toBe('NORMAL');
  });

  it('silence is not recovery', () => {
    advance({ times: slow(), failures: 0 }, 0);
    expect(advance({ times: [], failures: 0 }, RECOVER_AFTER_MS * 3).state).toBe('SHEDDING');
  });
});

describe('database pressure from what the adapter felt', () => {
  beforeEach(() => {
    resetInfraCounters();
    resetStallLog();
    resetPressure();
  });

  it('reads the process\'s own event-loop stalls inside the window only', () => {
    for (let i = 0; i < 30; i++) noteStatement('SELECT 1', 5);
    const now = Date.now();
    noteStall(ENTER_STALLED_MS, now - 10 * 60_000 + 1);
    expect(databasePressure(now).state).toBe('NORMAL');
    noteStall(ENTER_STALLED_MS / 2, now - 1_000);
    noteStall(ENTER_STALLED_MS / 2, now);
    expect(databasePressure(now).state).toBe('SHEDDING');
  });

  it('does not read lost connections as overload, and says what it felt', () => {
    for (let i = 0; i < 30; i++) noteStatement('SELECT 1', 5);
    for (let i = 0; i < 10; i++) countDatabaseFailure('CONNECTION_LOST');
    const reading = databasePressure();
    expect(reading.state).toBe('NORMAL');
    expect(reading.failures).toBe(0);
    expect(reading.byKind.CONNECTION_LOST).toBe(10);
  });

  it('reads the process\'s own statement times and failures', () => {
    for (let i = 0; i < 30; i++) noteStatement('SELECT 1', 5);
    expect(databasePressure().state).toBe('NORMAL');
    for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('STATEMENT_TIMEOUT');
    expect(databasePressure().state).toBe('SHEDDING');
  });
});

describe('the Russell tick under pressure', () => {
  beforeEach(() => {
    resetInfraCounters();
    resetPressure();
  });

  it('defers optional passes and records them, and runs everything else', async () => {
    for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('STATEMENT_TIMEOUT');
    expect(databasePressure().state).toBe('SHEDDING');
    const report = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    const ran: string[] = [];
    expect(await runPass(report, 'shared-findings', async () => ran.push('shared-findings'))).toBe(false);
    expect(await runPass(report, 'writeback', async () => ran.push('writeback'))).toBe(true);
    expect(await runPass(report, 'reconcile-bins', async () => ran.push('reconcile-bins'))).toBe(true);
    expect(ran).toEqual(['writeback', 'reconcile-bins']);
    expect(report.deferred).toEqual(['shared-findings']);
    expect(report.passFailures).toEqual([]);
  });

  it('runs optional passes when the database is answering', async () => {
    const report = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    let ran = false;
    expect(await runPass(report, 'shared-findings', async () => (ran = true))).toBe(true);
    expect(ran).toBe(true);
    expect(report.deferred).toEqual([]);
  });

  it('never defers the passes that serve work in flight', () => {
    for (const essential of [
      'writeback', 'abandoned-parks', 'terminal-packets', 'unworkable-packets', 'filing-recoveries',
      'goals', 'research-goals', 'answered-requests', 'launch', 'repair-launches', 'reconcile-bins',
      'renew-reservations', 'answered-turns', 'authority-resumed', 'worker-ownership',
    ]) {
      expect(DEFERRABLE_UNDER_PRESSURE.has(essential), essential).toBe(false);
    }
  });
});

describe('planning a live goal under pressure is throttled, not shed', () => {
  beforeEach(() => {
    resetInfraCounters();
    resetPressure();
  });

  it('still runs goal-plans under SHEDDING, one goal per pass, and counts the throttled starts', async () => {
    for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('STATEMENT_TIMEOUT');
    expect(databasePressure().state).toBe('SHEDDING');
    const calls: { maxReads?: number }[] = [];
    const run = async (options: { maxReads?: number }) => {
      calls.push(options);
    };

    const first = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    startGoalPlans(first, run);
    await settleGoalPlans();
    expect(calls).toEqual([{ maxReads: 1 }]);
    expect(first.deferred).toEqual([]);

    // Never back to back: the next tick inside the interval defers, and says so.
    const second = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    startGoalPlans(second, run);
    await settleGoalPlans();
    expect(calls).toHaveLength(1);
    expect(second.deferred).toEqual(['goal-plans (throttled)']);
    expect(throttledDeferrals()['goal-plans']).toBe(1);
    expect(second.passFailures).toEqual([]);
  });

  it('lets a throttled pass start again once the interval has passed', () => {
    for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('STATEMENT_TIMEOUT');
    const now = Date.now();
    expect(throttleUnderPressure('goal-plans', now)).toBe('THROTTLED');
    expect(throttleUnderPressure('goal-plans', now + SHEDDING_THROTTLE_INTERVAL_MS - 1)).toBe('DEFERRED');
    expect(throttleUnderPressure('goal-plans', now + SHEDDING_THROTTLE_INTERVAL_MS)).toBe('THROTTLED');
  });

  it('records only a bounded category when an objective throws', async () => {
    const errors = [
      [new Error('(ECHECKOUTTIMEOUT) private provider request'), 'POOLER_CHECKOUT_TIMEOUT'],
      [new Error('private objective contents'), 'UNKNOWN'],
      [Object.defineProperty(new Error(), 'message', { get() { throw new Error('unreadable'); } }), 'UNKNOWN'],
    ] as const;
    for (const [error, failureKind] of errors) {
      const run = createGoalPlanningPass(undefined, async () => { throw error; });
      await expect(run({ objectiveRelief: true })).rejects.toBe(error);
      expect(goalPlanningRuntime.lastObjective).toEqual({
        at: expect.any(String), outcome: 'THREW', read: null, goalId: null,
        verdict: null, skipped: null, failureKind,
      });
    }
  });

  it('gives free-form planning a turn under sustained pressure without spending a second read', async () => {
    const calls: string[] = [];
    let due = true;
    let enterTargeted!: () => void;
    const targetedStarted = new Promise<void>((resolve) => { enterTargeted = resolve; });
    const run = createGoalPlanningPass(
      async (_now, options) => {
        expect(options?.maxReads).toBe(1);
        calls.push('targeted');
        enterTargeted();
        return { read: 1, outcomes: 0, asked: 0, constructed: 0, researched: 0, busy: false, onEvidence: 0, resumed: 0 };
      },
      async () => {
        calls.push('objective');
        return { read: Number(due), goalId: due ? 'wst_due' : null, verdict: null, skipped: due ? null : 'no goal due' };
      },
    );
    await run({ maxReads: 1 });
    await run({ maxReads: 1 });
    due = false;
    await run({ maxReads: 1 });
    expect(calls).toEqual(['objective', 'targeted', 'objective', 'targeted']);
  });

  it('gives free-form planning a first turn before the normal targeted pass can hold it', async () => {
    const calls: string[] = [];
    let releaseTargeted!: () => void;
    const targetedGate = new Promise<void>((resolve) => { releaseTargeted = resolve; });
    let enterTargeted!: () => void;
    const targetedStarted = new Promise<void>((resolve) => { enterTargeted = resolve; });
    const run = createGoalPlanningPass(
      async (_now, options) => {
        expect(options?.maxReads).toBeUndefined();
        calls.push('targeted');
        enterTargeted();
        await targetedGate;
        return { read: 1, outcomes: 0, asked: 0, constructed: 0, researched: 0, busy: false, onEvidence: 0, resumed: 0 };
      },
      async () => {
        calls.push('objective');
        return { read: 1, goalId: 'wst_due', verdict: null, skipped: null };
      },
    );

    const first = run({});
    try {
      await Promise.race([targetedStarted, first]);
      expect([...calls]).toEqual(['objective', 'targeted']);
    } finally {
      releaseTargeted();
      await first;
    }
    await run({});
    expect(calls).toEqual(['objective', 'targeted', 'targeted', 'objective']);
  });

  it.each(['CAPPED_TARGETED', 'TARGETED_THROW'] as const)('records why a targeted-first turn omits the ordinary reader (%s)', async (outcome) => {
    let targets = 0;
    let objectives = 0;
    const run = createGoalPlanningPass(
      async () => {
        targets += 1;
        if (targets === 2 && outcome === 'TARGETED_THROW') {
          throw new Error('timeout exceeded when trying to connect');
        }
        return { read: 1, outcomes: 0, asked: 0, constructed: 0, researched: 0, busy: false, onEvidence: 0, resumed: 0 };
      },
      async () => {
        objectives += 1;
        return { read: 1, goalId: 'wst_due', verdict: null, skipped: null };
      },
    );
    const report = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    startGoalPlans(report, run);
    await settleGoalPlans();
    expect(goalPlanningRuntime.pass?.ordinaryTurn).toEqual({ firstLane: 'OBJECTIVE', maxReads: null, objective: 'ATTEMPTED' });

    if (outcome === 'CAPPED_TARGETED') {
      for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('STATEMENT_TIMEOUT');
    }
    startGoalPlans(report, run);
    await settleGoalPlans();
    expect([targets, objectives]).toEqual([2, 1]);
    expect(goalPlanningRuntime.pass?.ordinaryTurn).toEqual(
      outcome === 'CAPPED_TARGETED'
        ? { firstLane: 'TARGETED', maxReads: 1, objective: outcome }
        : { firstLane: 'TARGETED', maxReads: null, objective: outcome, targetedFailureIsInfra: true },
    );
    const collected = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    startGoalPlans(collected, run, 'RELIEF_ONLY');
    expect(collected.passFailures).toEqual([]);
    // Ordinary admission continues to own the pre-existing pass failure.
    resetPressure();
    resetInfraCounters();
    startGoalPlans(collected, run);
    await settleGoalPlans();
    expect(collected.passFailures).toEqual(
      outcome === 'TARGETED_THROW'
        ? [{ pass: 'goal-plans', error: 'infra: timeout exceeded when trying to connect' }]
        : [],
    );
  });

  it('runs goal-plans unthrottled when the database is answering', async () => {
    const calls: { maxReads?: number }[] = [];
    const report = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    startGoalPlans(report, async (options) => {
      calls.push(options);
    });
    await settleGoalPlans();
    expect(calls).toEqual([{}]);
    expect(report.deferred).toEqual([]);
  });

  it('keeps the active goal-planning lane visible after the guard ends until the work settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let releaseObjective!: () => void;
    const objectiveGate = new Promise<void>((resolve) => { releaseObjective = resolve; });
    let releaseTargeted!: () => void;
    const targetedGate = new Promise<void>((resolve) => { releaseTargeted = resolve; });
    let enterTargeted!: () => void;
    const targetedStarted = new Promise<void>((resolve) => { enterTargeted = resolve; });
    const run = createGoalPlanningPass(
      async (_now, options) => {
        options?.onPhase?.('READ_PLAN', 'wst_target');
        enterTargeted();
        await targetedGate;
        return { read: 1, outcomes: 0, asked: 0, constructed: 0, researched: 0, busy: false, onEvidence: 0, resumed: 0 };
      },
      async () => {
        await objectiveGate;
        return {
          read: 1, goalId: 'wst_due', verdict: 'NEEDS_EVIDENCE', skipped: null,
          selection: {
            preferred: 'NO_AGED_PREFIX', inspected: 1,
            candidates: [{ goalId: 'wst_due', turn: 'REGULAR', outcome: 'SELECTED' }],
            selectedTurn: 'REGULAR',
          },
        };
      },
    );
    let work: Promise<void> | undefined;
    const report = { passFailures: [] as { pass: string; error: string }[] };
    try {
      startGoalPlans(report, (options) => (work = run(options)));
      expect(processReadings()['goalPlanning']).toMatchObject({
        checkpoint: { decision: 'STARTED' }, lane: { name: 'OBJECTIVE' },
        pass: { workSettledAt: null, guardEndedAt: null, guardEndedWithWorkInFlight: null },
      });
      startGoalPlans(report, () => { throw new Error('a second pass must not start'); });
      expect(goalPlanningRuntime.checkpoint?.decision).toBe('BUSY');

      await vi.advanceTimersByTimeAsync(GOAL_PLANS_PASS_LIMIT_MS);
      await settleGoalPlans();
      expect(processReadings()['goalPlanning']).toMatchObject({
        lane: { name: 'OBJECTIVE' },
        pass: { workSettledAt: null, guardEndedAt: expect.any(String), guardEndedWithWorkInFlight: true },
      });
      startGoalPlans(report, () => { throw new Error('the timed-out pass remains in flight'); });
      await settleGoalPlans();
      expect(goalPlanningRuntime.checkpoint?.decision).toBe('BLOCKED');

      releaseObjective();
      await targetedStarted;
      expect(processReadings()['goalPlanning']).toMatchObject({
        lane: { name: 'TARGETED' },
        lastObjective: { outcome: 'RETURNED', read: 1, goalId: 'wst_due', verdict: 'NEEDS_EVIDENCE' },
      });
      expect(processReadings()['goalPlanning']).toMatchObject({
        lane: { targeted: { phase: 'READ_PLAN', goalId: 'wst_target', startedAt: expect.any(String) } },
        lastObjective: {
          selection: {
            inspected: 1,
            candidates: [{ goalId: 'wst_due', turn: 'REGULAR', outcome: 'SELECTED' }],
          },
        },
      });
      releaseTargeted();
      await work;
      await Promise.resolve();
      expect(goalPlanningRuntime).toMatchObject({
        lane: null,
        pass: { workSettledAt: expect.any(String), guardEndedWithWorkInFlight: true },
      });
    } finally {
      releaseObjective();
      releaseTargeted();
      await work;
      vi.useRealTimers();
    }
  });

  it.each([false, true])('honors the owning fence before the trailing objective (expired: %s)', async (expired) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let finishTargeted!: () => void;
    const targetedGate = new Promise<void>((resolve) => { finishTargeted = resolve; });
    const turns: Array<'OBJECTIVE' | 'TARGETED' | 'TARGETED_SETTLED'> = [];
    let targetedCalls = 0;
    let targetGuard: (() => boolean) | undefined;
    const run = createGoalPlanningPass(
      async (_now, options) => {
        turns.push('TARGETED');
        if (++targetedCalls === 2) {
          targetGuard = options?.mayBegin;
          await targetedGate;
        }
        turns.push('TARGETED_SETTLED');
        return { read: 1, outcomes: 0, asked: 0, constructed: 0, researched: 0, busy: false, onEvidence: 0, resumed: 0 };
      },
      async () => {
        turns.push('OBJECTIVE');
        return { read: 1, goalId: 'wst_due', verdict: 'NEEDS_EVIDENCE', skipped: null };
      },
    );
    const report = { passFailures: [] as { pass: string; error: string }[] };
    let original: Promise<void> | undefined;
    try {
      startGoalPlans(report, run);
      await settleGoalPlans();
      turns.length = 0;
      startGoalPlans(report, (options, mayBegin) => (original = run(options, mayBegin)));
      expect(goalPlanningRuntime.pass?.ordinaryTurn).toMatchObject({ firstLane: 'TARGETED', objective: 'PENDING' });
      expect(targetGuard?.()).toBe(true);
      await vi.advanceTimersByTimeAsync(GOAL_PLANS_PASS_LIMIT_MS - (expired ? 0 : 1));
      expect(targetGuard?.()).toBe(!expired);
      finishTargeted();
      await original;
      await settleGoalPlans();
      expect(turns).toEqual(expired ? ['TARGETED', 'TARGETED_SETTLED'] : ['TARGETED', 'TARGETED_SETTLED', 'OBJECTIVE']);
      expect(goalPlanningRuntime.pass?.ordinaryTurn).toMatchObject({ objective: expired ? 'GUARD_ENDED' : 'ATTEMPTED' });
      expect(goalPlanningRuntime.pass?.workSettledAt).toEqual(expect.any(String));
      expect(goalPlanningRuntime.pass?.objectiveRelief).toBeUndefined();
      turns.length = 0;
      startGoalPlans(report, run);
      await settleGoalPlans();
      expect(turns).toEqual(['OBJECTIVE', 'TARGETED', 'TARGETED_SETTLED']);
    } finally {
      finishTargeted();
      await original;
      await settleGoalPlans();
      vi.useRealTimers();
    }
  });

  it('keeps one previous guard and relief receipt when the next ordinary pass starts', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let releaseTargeted!: () => void;
    const targetedGate = new Promise<void>((resolve) => { releaseTargeted = resolve; });
    let targets = 0;
    const run = createGoalPlanningPass(
      async () => {
        targets += 1;
        if (targets === 1) await targetedGate;
        return { read: 1, outcomes: 0, asked: 0, constructed: 0, researched: 0, busy: false, onEvidence: 0, resumed: 0 };
      },
      async () => ({ read: 1, goalId: 'wst_due', verdict: null, skipped: null }),
    );
    const report = { passFailures: [] as { pass: string; error: string }[] };
    let original: Promise<void> | undefined;
    try {
      startGoalPlans(report, (options, mayBegin) => (original = run(options, mayBegin)));
      await vi.advanceTimersByTimeAsync(GOAL_PLANS_PASS_LIMIT_MS);
      expect(startGoalPlans(report, run, 'RELIEF_ONLY')).toBe(true);
      await settleGoalPlans();
      await vi.advanceTimersByTimeAsync(80_665);
      releaseTargeted();
      await original;
      await vi.advanceTimersByTimeAsync(0);
      const completed = goalPlanningRuntime.pass;
      expect(completed).toMatchObject({
        guardEndedWithWorkInFlight: true,
        guardEndedAt: expect.any(String),
        workSettledAt: expect.any(String),
        objectiveRelief: { startedAt: expect.any(String), settledAt: expect.any(String) },
      });
      const saved = structuredClone(completed);

      startGoalPlans(report, run);
      await settleGoalPlans();
      const replacement = goalPlanningRuntime.pass;
      expect(replacement).not.toBe(completed);
      expect(JSON.parse(JSON.stringify(processReadings()))).toMatchObject({
        goalPlanning: { previousPass: saved },
      });
      expect(goalPlanningRuntime.previousPass).toEqual(saved);

      await vi.advanceTimersByTimeAsync(1);
      startGoalPlans(report, run);
      await settleGoalPlans();
      expect(goalPlanningRuntime.previousPass).toEqual(replacement);
      expect(goalPlanningRuntime.previousPass).not.toEqual(saved);
    } finally {
      releaseTargeted();
      await original;
      await settleGoalPlans();
      vi.useRealTimers();
    }
  });

  it.each([true, false])('admits one healthy objective turn beside timed-out targeted work (relief settles first: %s)', async (reliefFirst) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let releaseTargeted!: () => void;
    const targetedGate = new Promise<void>((resolve) => { releaseTargeted = resolve; });
    let releaseObjective!: () => void;
    const objectiveGate = new Promise<void>((resolve) => { releaseObjective = resolve; });
    let targets = 0;
    let objectives = 0;
    const run = createGoalPlanningPass(
      async (_now, options) => {
        targets += 1;
        if (targets === 2) {
          options?.onPhase?.('READ_PLAN', 'wst_hung');
          await targetedGate;
        }
        return { read: 1, outcomes: 0, asked: 0, constructed: 0, researched: 0, busy: false, onEvidence: 0, resumed: 0 };
      },
      async () => {
        objectives += 1;
        if (objectives === 2) await objectiveGate;
        return { read: 1, goalId: 'wst_due', verdict: null, skipped: null };
      },
    );
    const report = { passFailures: [] as { pass: string; error: string }[] };
    let original: Promise<void> | undefined;
    try {
      startGoalPlans(report, run);
      await settleGoalPlans();
      startGoalPlans(report, (options) => (original = run(options)));
      startGoalPlans(report, run);
      expect([targets, objectives]).toEqual([2, 1]);

      await vi.advanceTimersByTimeAsync(GOAL_PLANS_PASS_LIMIT_MS);
      await settleGoalPlans();
      expect(goalPlanningRuntime.pass?.guardEndedWithWorkInFlight).toBe(true);
      for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('STATEMENT_TIMEOUT');
      expect(databasePressure().state).toBe('SHEDDING');
      startGoalPlans(report, run);
      expect([targets, objectives]).toEqual([2, 1]);
      expect(goalPlanningRuntime.pass?.objectiveRelief).toBeUndefined();

      resetInfraCounters();
      resetPressure();
      startGoalPlans(report, run);
      expect([targets, objectives]).toEqual([2, 2]);
      expect(processReadings()['goalPlanning']).toMatchObject({
        lane: { name: 'TARGETED', targeted: { phase: 'READ_PLAN', goalId: 'wst_hung' } },
        pass: { guardEndedWithWorkInFlight: true, objectiveRelief: { settledAt: null } },
      });
      await vi.advanceTimersByTimeAsync(SHEDDING_THROTTLE_INTERVAL_MS);
      startGoalPlans(report, run);
      expect([targets, objectives]).toEqual([2, 2]);

      if (reliefFirst) {
        releaseObjective();
        await settleGoalPlans();
        startGoalPlans(report, run);
        expect([targets, objectives]).toEqual([2, 2]);
        await vi.advanceTimersByTimeAsync(SHEDDING_THROTTLE_INTERVAL_MS - 1);
        startGoalPlans(report, run);
        expect([targets, objectives]).toEqual([2, 2]);
        await vi.advanceTimersByTimeAsync(1);
        for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('STATEMENT_TIMEOUT');
        expect(databasePressure().state).toBe('SHEDDING');
        startGoalPlans(report, run);
        expect([targets, objectives]).toEqual([2, 2]);
        resetInfraCounters();
        resetPressure();
        startGoalPlans(report, run);
        expect([targets, objectives]).toEqual([2, 3]);
        await settleGoalPlans();
        releaseTargeted();
        await original;
      } else {
        releaseTargeted();
        await original;
        startGoalPlans(report, run);
        expect([targets, objectives]).toEqual([2, 2]);
        releaseObjective();
        await settleGoalPlans();
      }
      expect([targets, objectives]).toEqual([2, reliefFirst ? 3 : 2]);
      expect(goalPlanningRuntime.pass?.ordinaryTurn).toEqual({ firstLane: 'TARGETED', maxReads: null, objective: 'PRIOR_RELIEF' });
      await vi.advanceTimersByTimeAsync(0); // Let the original timed-out guard observe actual settlement.
      startGoalPlans(report, run);
      await settleGoalPlans();
      expect([targets, objectives]).toEqual([3, reliefFirst ? 4 : 3]);
    } finally {
      releaseTargeted();
      releaseObjective();
      await original;
      await settleGoalPlans();
      vi.useRealTimers();
    }
  });

  it('still sheds the genuinely optional passes under SHEDDING', async () => {
    for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('STATEMENT_TIMEOUT');
    expect(databasePressure().state).toBe('SHEDDING');
    expect(DEFERRABLE_UNDER_PRESSURE.has('goal-plans')).toBe(false);
    const report = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    const ran: string[] = [];
    for (const optional of ['frontier', 'lens-inquiries', 'improvement-loop', 'historical-memory']) {
      expect(await runPass(report, optional, async () => ran.push(optional))).toBe(false);
    }
    expect(ran).toEqual([]);
    expect(report.deferred).toEqual(['frontier', 'lens-inquiries', 'improvement-loop', 'historical-memory']);
  });
});

describe('the research funnel under pressure is throttled, not shed (production 2026-11-30)', () => {
  beforeEach(() => {
    resetInfraCounters();
    resetPressure();
  });

  it('runs one goal under SHEDDING, defers inside the interval and says so, and three goals at normal pressure', async () => {
    expect(DEFERRABLE_UNDER_PRESSURE.has('research-funnel')).toBe(false);
    const calls: number[] = [];
    const tick = async (_now: Date, maxGoals: number) => {
      calls.push(maxGoals);
    };
    const normal = { deferred: [] as string[] };
    await researchFunnelPass(normal, tick);
    expect(calls).toEqual([3]);

    for (let i = 0; i < ENTER_FAILURES; i++) countDatabaseFailure('STATEMENT_TIMEOUT');
    expect(databasePressure().state).toBe('SHEDDING');
    const first = { deferred: [] as string[] };
    await researchFunnelPass(first, tick);
    expect(calls).toEqual([3, 1]);
    expect(first.deferred).toEqual([]);
    const second = { deferred: [] as string[] };
    await researchFunnelPass(second, tick);
    expect(calls).toEqual([3, 1]);
    expect(second.deferred).toEqual(['research-funnel (throttled)']);
  });
});
