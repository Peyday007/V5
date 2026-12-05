/**
 * The free lane's claim-discovery reads are shared by the slots that ask them at once
 * (OPERATOR:RECURRING_OPERATIONAL_FAILURE:09c81ed684bccc93; production 2026-12-05 08:47Z,
 * `brain_operator_capacity` reporting the FREE_LANE pool held by "Brain database saturated"
 * with 6,275 items waiting).
 *
 * Every take opened with the same scan of `work_items` on a pooled connection of its own. The
 * lane's slots are independent loops (`capacity.ts` `slot`): they start together when `fill` opens
 * them — a restart, or every cached reading expiring at once — and then drift apart, so the load is
 * both a simultaneous burst and a steady stream of identical scans whose rate grows with the slot
 * count. The first cases reproduce the burst against a pool of a fixed size and read it through the
 * lane's own saturation rule (before the change N slots queued N scans, waited past
 * `SATURATION_WAIT_MS`, and the lane halved itself); the spaced case reproduces the stream, where
 * only a held answer, not a shared in-flight read, keeps the scans to one per window. The cases
 * after them pin the sharing primitive's own contract.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject, type TestProject } from './helpers.ts';
import { getDb, inTransaction } from '../server/db/database.ts';
import { controlPlaneShare } from '../server/db/infra.ts';
import { createBin } from '../server/repos/bins.ts';
import { claimWork, enqueueWork } from '../server/repos/workQueue.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import {
  costSnapshot,
  databaseHolders,
  databaseSaturation,
  decideTarget,
  SATURATION_WAIT_MS,
  SLOTS_PER_DB_CONNECTION,
  stepHolders,
} from '../server/services/freeLane/capacity.ts';
import { noteConnectionHold, noteStatement, resetInfraCounters } from '../server/db/infra.ts';
import {
  CLAIM_READ_HOLD_MS,
  claimReadsPending,
  ensureFreeWorkers,
  resetClaimReads,
  useClaimReadClock,
  resetFreeLaneFitness,
  resetFreeLaneMemberships,
  resetResearchShifts,
  sharedClaimRead,
  takeOne,
  waitingPackets,
  waitingTypes,
} from '../server/services/freeLane/worker.ts';
import { CONNECTOR_SCOPES } from '../server/domain/types.ts';
import { createWorker } from '../server/repos/identity.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';

let play: TestProject;

/** A pool of `max` connections in front of the real database, each statement holding one for `holdMs`. */
function pool(max: number, holdMs: number) {
  const db = getDb();
  const real = db.all.bind(db);
  let busy = 0;
  const queue: Array<() => void> = [];
  const reading = { scans: 0, peakWaiting: 0, longestWaitMs: 0 };
  const spy = vi.spyOn(db, 'all').mockImplementation((async (sql: string, params?: unknown[]) => {
    if (/FROM work_items/.test(sql) && /GROUP BY/.test(sql)) reading.scans += 1;
    const asked = Date.now();
    if (busy >= max) {
      await new Promise<void>((resolve) => {
        queue.push(resolve);
        reading.peakWaiting = Math.max(reading.peakWaiting, queue.length);
      });
    }
    busy += 1;
    reading.longestWaitMs = Math.max(reading.longestWaitMs, Date.now() - asked);
    try {
      await new Promise((resolve) => setTimeout(resolve, holdMs));
      return await real(sql, params as never);
    } finally {
      busy -= 1;
      queue.shift()?.();
    }
  }) as typeof db.all);
  return { reading, restore: () => spy.mockRestore() };
}

/**
 * Every statement the application issues, through a pool of `max` workload connections — `all`,
 * `get`, `run`, and a transaction holding its connection until it settles (statements inside it use
 * that connection and do not check out another). A statement holds its connection for what it
 * costs: an aggregate reads the whole set it groups (`GROUP BY`, `SELECT DISTINCT`, a join over a
 * day of `bin_events`) and holds it for `aggregateMs`; an indexed lookup, a bounded claim scan or a
 * write holds it for `pointMs`. The wait recorded is the checkout's, which is what `databaseSaturation`
 * reads in production (`longestCheckoutSince`).
 */
const AGGREGATE = /\bGROUP BY\b|\bSELECT DISTINCT\b|FROM bin_events e\s+JOIN/i;
function workloadPool(max: number, aggregateMs: number, pointMs: number) {
  const db = getDb();
  let busy = 0;
  const queue: Array<() => void> = [];
  const reading = { aggregates: new Map<string, number>(), peakWaiting: 0, longestWaitMs: 0 };
  const checkout = async <T>(holdMs: number, run: () => Promise<T>): Promise<T> => {
    const asked = Date.now();
    if (busy >= max) {
      await new Promise<void>((resolve) => {
        queue.push(resolve);
        reading.peakWaiting = Math.max(reading.peakWaiting, queue.length);
      });
    }
    busy += 1;
    reading.longestWaitMs = Math.max(reading.longestWaitMs, Date.now() - asked);
    try {
      if (holdMs > 0) await new Promise((resolve) => setTimeout(resolve, holdMs));
      return await run();
    } finally {
      busy -= 1;
      queue.shift()?.();
    }
  };
  for (const method of ['all', 'get', 'run'] as const) {
    const real = (db[method] as (sql: string, params?: unknown[]) => Promise<unknown>).bind(db);
    vi.spyOn(db, method).mockImplementation((async (sql: string, params?: unknown[]) => {
      if (inTransaction()) return real(sql, params);
      const aggregate = AGGREGATE.test(sql);
      if (aggregate) {
        const key = sql.replace(/\s+/g, ' ').trim().slice(0, 60);
        reading.aggregates.set(key, (reading.aggregates.get(key) ?? 0) + 1);
      }
      return checkout(aggregate ? aggregateMs : pointMs, () => real(sql, params));
    }) as never);
  }
  const realTransaction = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementation((<T>(fn: () => Promise<T>) =>
    inTransaction() ? realTransaction(fn) : checkout(pointMs, () => realTransaction(fn))) as never);
  return reading;
}

const LANE: LaneConfig = { url: 'http://lane.test/v1', key: null, models: ['brain-a', 'brain-b'], dailyBudget: 100, timeoutMs: 1000 };

/** A research bin in the project, so the free lane's workers are members of it (`ensureMemberships`). */
async function researchBin(): Promise<void> {
  await createBin({
    projectId: play.project.id,
    kind: 'RESEARCH_PACKET',
    title: 'wave',
    objective: 'wave',
    manifest: {
      objective: 'wave',
      why: 'test',
      lineage: { projectId: play.project.id, layerId: null, goal: 'wave', orchestrationId: null },
      units: [],
      acceptableSources: [],
      excludedSources: [],
      evidence: [],
      outputs: [],
      authorizedActions: [],
      prohibitedActions: [],
      budgetUnits: 1,
      retry: { maxAttempts: 3, backoffSeconds: 60 },
      stoppingConditions: [],
    },
    completionContract: 'RESEARCH_PACKET_V1',
    createdByType: 'SYSTEM',
    createdById: 'test',
    ready: true,
  } as never);
}

async function seed(n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await enqueueWork({ projectId: play.project.id, workType: 'RESEARCH_VERIFY', priority: i % 5, createdByType: 'SYSTEM' });
  }
}

describe('free-lane claim discovery under a wave of slots', () => {
  beforeEach(async () => {
    play = await freshProject();
    resetClaimReads();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    useClaimReadClock(null);
    resetClaimReads();
  });

  it('a production-sized wave of real takes, every statement through a production-sized pool, does not read as "Brain database saturated"', async () => {
    // Production's pool: BRAIN_DATABASE_POOL_SIZE defaults to 10, the control plane keeps its share, and
    // the lane may hold SLOTS_PER_DB_CONNECTION slots per workload connection across its two models.
    const workloadMax = 10 - controlPlaneShare(10);
    const slots = workloadMax * SLOTS_PER_DB_CONNECTION;
    await setBrainOnlyMode(true, 'test', 'free-lane wave');
    await researchBin();
    for (let i = 0; i < slots * 2; i += 1) {
      const definition = workType('RESEARCH_VERIFY');
      await enqueueWork({ projectId: play.project.id, workType: 'RESEARCH_VERIFY', payload: definition.validate({}), requiredScopes: definition.requiredScopes, priority: i % 5, createdByType: 'SYSTEM' });
    }
    const workers = await ensureFreeWorkers(LANE);
    // The instant every slot's cached readings have expired together: a restart, or the minute turning.
    resetFreeLaneMemberships();
    resetFreeLaneFitness();
    resetResearchShifts();
    const unanswered: Completer = async () => {
      throw new Error('model call failed: not reached in this test');
    };
    const reading = workloadPool(workloadMax, 500, 20);
    let results: Awaited<ReturnType<typeof takeOne>>[] = [];
    try {
      results = await Promise.all(
        Array.from({ length: slots }, (_, k) =>
          takeOne({
            workers,
            worker: workers[k % 2]!,
            index: k % 2,
            completer: unanswered,
            fetchSource: async () => {
              throw new Error('not reached in this test');
            },
            search: async () => [],
            config: LANE,
          }),
        ),
      );
    } finally {
      vi.restoreAllMocks();
    }
    // The wave took real work: the verifying worker's slots each leased a distinct item.
    const claimed = results.map((one) => one.claimed?.workItemId).filter((id): id is string => !!id);
    expect(claimed.length).toBe(slots / 2);
    expect(new Set(claimed).size).toBe(claimed.length);
    // Each aggregate the take reads was read once per question for the whole wave — per worker where
    // the question is the worker's (its memberships) — never once per slot. On the commit before this
    // one the wave issued 24 membership reads (and 24 racing grants), 23 fitness scans over a day of
    // bin_events and 24 allocation reads, which is what queued past SATURATION_WAIT_MS.
    for (const [statement, times] of reading.aggregates) expect(times, statement).toBeLessThanOrEqual(workers.length);
    const verdict = databaseSaturation({
      failures: 0,
      peakWaiting: reading.peakWaiting,
      peakControlWaiting: 0,
      workloadMax,
      longestWorkloadWaitMs: reading.longestWaitMs,
      longestControlWaitMs: 0,
    });
    expect(reading.longestWaitMs).toBeLessThan(SATURATION_WAIT_MS);
    expect(verdict.db).toBe(false);
  }, 60_000);

  it('answers N concurrent slots with one scan, so the lane no longer reads its own wave as "Brain database saturated"', async () => {
    await seed(12);
    const slots = 48;
    const workloadMax = 4;
    const { reading, restore } = pool(workloadMax, 150);
    try {
      const answers = await Promise.all(Array.from({ length: slots }, () => waitingTypes([play.project.id])));
      // Every slot got the real answer.
      for (const answer of answers) expect(answer.get('RESEARCH_VERIFY')).toBe(4);
      // One scan for the whole wave, not one per slot (48 on the base commit).
      expect(reading.scans).toBe(1);
    } finally {
      restore();
    }
    const verdict = databaseSaturation({
      failures: 0,
      peakWaiting: reading.peakWaiting,
      peakControlWaiting: 0,
      workloadMax,
      longestWorkloadWaitMs: reading.longestWaitMs,
      longestControlWaitMs: 0,
    });
    // On the base commit: 48 scans through 4 connections at 150 ms waited ~1.65 s with 44 queued → db: true.
    expect(reading.longestWaitMs).toBeLessThan(SATURATION_WAIT_MS);
    expect(verdict.db).toBe(false);
  });

  it('shares the per-packet scan the same way, keyed by the types asked', async () => {
    await seed(3);
    const { reading, restore } = pool(4, 50);
    try {
      await Promise.all([
        ...Array.from({ length: 10 }, () => waitingPackets([play.project.id], ['RESEARCH_VERIFY'])),
        ...Array.from({ length: 10 }, () => waitingPackets([play.project.id], ['RESEARCH_AUDIT'])),
      ]);
      expect(reading.scans).toBe(2);
    } finally {
      restore();
    }
  });

  it('answers slots whose takes are spread out, not simultaneous, with one scan per hold window', async () => {
    // Each slot is its own loop (capacity.ts `slot`): after the first take the slots drift apart, so their
    // takes arrive one after another, never in flight together. Joining only an in-flight read answered none
    // of them: on 7814299 these 48 spaced asks issued 48 scans. The held answer bounds it by the window.
    await seed(12);
    let now = 1_000_000;
    useClaimReadClock(() => now);
    const asks = 48;
    const spacingMs = 100;
    const { reading, restore } = pool(4, 150);
    try {
      for (let k = 0; k < asks; k += 1) {
        const answer = await waitingTypes([play.project.id]);
        expect(answer.get('RESEARCH_VERIFY')).toBe(4);
        now += spacingMs;
      }
    } finally {
      restore();
    }
    // 48 asks spread over 4.8 s read at most once per CLAIM_READ_HOLD_MS window.
    expect(reading.scans).toBeLessThanOrEqual(Math.ceil((asks * spacingMs) / CLAIM_READ_HOLD_MS));
    expect(reading.scans).toBeGreaterThanOrEqual(2);
  });

  it('holds a settled answer only for the window, so work enqueued since is seen once it passes', async () => {
    let now = 1_000_000;
    useClaimReadClock(() => now);
    expect((await waitingTypes([play.project.id])).has('RESEARCH_VERIFY')).toBe(false);
    await seed(1);
    expect(claimReadsPending()).toBe(0);
    // Inside the window the held answer stands; the claim itself is still claimWork's guarded statement.
    now += CLAIM_READ_HOLD_MS - 1;
    expect((await waitingTypes([play.project.id])).has('RESEARCH_VERIFY')).toBe(false);
    // Past it, the next take reads afresh and sees the new work.
    now += 1;
    expect((await waitingTypes([play.project.id])).has('RESEARCH_VERIFY')).toBe(true);
  });

  it('does not hand a failed read to the next take', async () => {
    let calls = 0;
    const failing = () => {
      calls += 1;
      return Promise.reject(new Error('The database pool had no free connection within 5000ms'));
    };
    const joined = await Promise.allSettled([sharedClaimRead('k', failing), sharedClaimRead('k', failing)]);
    expect(joined.every((one) => one.status === 'rejected')).toBe(true);
    expect(calls).toBe(1);
    expect(claimReadsPending()).toBe(0);
    await expect(sharedClaimRead('k', async () => 'answered')).resolves.toBe('answered');
  });

  it('leaves the claim itself guarded: concurrent slots that shared one read still lease distinct items', async () => {
    await seed(6);
    const scopes = [{ projectId: play.project.id, scopes: [...CONNECTOR_SCOPES] }];
    const workers: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const made = await createWorker({ name: `shared-scan-slot-${i}`, displayName: `slot ${i}`, workerType: 'MCP', description: 'a free-lane slot', createdByType: 'SYSTEM', createdById: 'test' } as never);
      workers.push(made.id);
    }
    const claims = await Promise.all(
      workers.map(async (workerId) => {
        await waitingTypes([play.project.id]);
        const [one] = await claimWork({ workerId, scopes, workTypes: ['RESEARCH_VERIFY'], limit: 1, leaseMs: 60_000 } as never);
        return one?.workItemId ?? null;
      }),
    );
    const ids = claims.filter((id): id is string => id !== null);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

/**
 * Review finding F3: nothing tied the production waits to any statement. `databaseSaturation` reads waits per
 * pool, so the record of a halving said "Brain database saturated" and named nothing, and a fix had to be guessed.
 * A saturated step now names the statements and transaction sites that held the pool during it, read from the
 * connection reports the Postgres adapter writes (`noteStatement`, `noteConnectionHold`).
 */
describe('a saturated step names what held the database (finding F3)', () => {
  const SCAN = 'SELECT work_type, COUNT(*) AS n FROM work_items WHERE state = ? GROUP BY work_type';
  const POINT = 'SELECT * FROM work_items WHERE id = ?';

  it('reproduces the recorded halving and names the statement that held the pool in that step, heaviest first', () => {
    resetInfraCounters();
    // Earlier steps: the scan ran before too. Only this step's share may be charged to it.
    noteStatement(SCAN, 40, 0);
    noteStatement(POINT, 2, 0);
    stepHolders();
    // The step: a wave of slots each queues the same aggregate on the workload pool, and a transaction holds one.
    for (let i = 0; i < 16; i++) noteStatement(SCAN, 300, 1_500);
    for (let i = 0; i < 40; i++) noteStatement(POINT, 3, 20);
    noteConnectionHold('transaction claimWork', 900, 1_200);
    const holders = stepHolders();
    expect(holders[0]).toEqual({ key: `statement ${SCAN}`, count: 16, heldMs: 4_800, waitMs: 24_000 });
    expect(holders.map((h) => h.key)).toContain('transaction claimWork');
    expect(holders.find((h) => h.key === `statement ${POINT}`)).toMatchObject({ count: 40, heldMs: 120, waitMs: 800 });

    const { db, dbContended } = databaseSaturation({ failures: 0, peakWaiting: 16, peakControlWaiting: 0, workloadMax: 8, longestWorkloadWaitMs: 1_500, longestControlWaitMs: 0 });
    expect(db).toBe(true);
    const calm = { lagMs: 0, cpu: 0.1 };
    const decision = decideTarget({ target: 8, active: 8, waiting: 6_275, window: { ok: 10, content: 0, transient: 0 }, pressure: { ...calm, db, dbContended, dbHolders: holders } });
    expect(decision.target).toBe(4);
    expect(decision.reason.startsWith('Brain database saturated; held by statement SELECT work_type, COUNT(*)')).toBe(true);
    expect(decision.reason).toContain('16x, 4800 ms held, 24000 ms waited');
    // Without a measured holder the verdict reads exactly as before (SQLite records no statement costs).
    expect(decideTarget({ target: 8, active: 8, waiting: 6_275, window: { ok: 10, content: 0, transient: 0 }, pressure: { ...calm, db: true } }).reason).toBe('Brain database saturated');
  });

  it('charges a step only its own growth, and counts an evicted-then-returned key whole', () => {
    const r = (key: string, count: number, totalMs: number, waitTotalMs: number) => ({ key, count, totalMs, maxMs: 0, waitTotalMs, waitMaxMs: 0 });
    const before = costSnapshot([r('A', 10, 1_000, 500), r('B', 5, 50, 0), r('C', 9, 900, 0)], []);
    const after = costSnapshot([r('A', 12, 1_600, 2_500), r('B', 5, 50, 0), r('C', 2, 70, 30)], [r('transaction t', 1, 400, 0)]);
    expect(databaseHolders(before, after)).toEqual([
      { key: 'statement A', count: 2, heldMs: 600, waitMs: 2_000 },
      { key: 'transaction t', count: 1, heldMs: 400, waitMs: 0 },
      { key: 'statement C', count: 2, heldMs: 70, waitMs: 30 },
    ]);
  });
});
