/**
 * OPERATOR:RECURRING_OPERATIONAL_FAILURE:09c81ed684bccc93 — the free lane's
 * claim scans saturated the database the lane is throttled by.
 *
 * Every take ran the claim scan's aggregate reads (`waitingTypes`, and after a
 * declined window the packet groupings) on its own. With ~6,275 claimable rows
 * and every idle slot taking at once, the lane issued K identical GROUP BY
 * scans together, each holding a WORKLOAD connection; checkout waits passed
 * `SATURATION_WAIT_MS`, `databaseSaturation` read 'Brain database saturated'
 * and the controller halved the lane. Concurrent slots now share one read per
 * key, a settled answer is reused for a few seconds, and a failed read is never
 * remembered. No ceiling or threshold moves.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createRun } from '../server/repos/runs.ts';
import { createOrchestration } from '../server/repos/research.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { createBin } from '../server/repos/bins.ts';
import { setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import { resetSearchState } from '../server/services/sources/discover.ts';
import {
  claimScanLoad,
  claimScanReads,
  claimScansIssued,
  ensureFreeWorkers,
  resetClaimScans,
  resetFreeLaneFitness,
  resetFreeLaneMemberships,
  resetPurposeCache,
  takeOne,
} from '../server/services/freeLane/worker.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';
import type { SourceFetch } from '../server/services/sources/fetchForWorker.ts';
import { SATURATION_WAIT_MS, databaseSaturation, decideTarget, saturationAttribution } from '../server/services/freeLane/capacity.ts';

const K = 12;
const ROWS = 40;
const CLAIM_SCAN = /GROUP BY (work_type|orchestration_id)/;

let play: TestProject;

/** Claimable rows of one type in one packet of the test project. */
async function claimableRows(count: number): Promise<void> {
  const projectId = play.project.id;
  const layerId = (await play.layerByName('Monetization Logic')).id;
  const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'claim scans' });
  const orchestration = await createOrchestration({
    projectId,
    layerId,
    runId: run.id,
    title: 'claim scans',
    assignment: 'Many claimable rows.',
    provider: 'WORKER',
    autoApprove: false,
  });
  const definition = workType('RESEARCH_FRAGMENT');
  for (let i = 0; i < count; i += 1) {
    await enqueueWork({
      projectId,
      workType: 'RESEARCH_FRAGMENT',
      payload: definition.validate({}),
      requiredScopes: definition.requiredScopes,
      orchestrationId: orchestration.id,
      createdByType: 'SYSTEM',
    });
  }
}

/**
 * Counts the claim-scan statements that reach the database and the most held
 * at once — each one a WORKLOAD checkout under a loaded pool. Every scan is
 * slowed so concurrent slots really overlap, as they do on a saturated pool.
 */
function meterClaimScans(options: { failNext?: number } = {}): { statements: () => number; peak: () => number } {
  const db = getDb();
  const all = db.all.bind(db);
  let statements = 0;
  let inFlight = 0;
  let peak = 0;
  let failures = options.failNext ?? 0;
  vi.spyOn(db, 'all').mockImplementation((async (sql: string, params?: unknown[]) => {
    if (!CLAIM_SCAN.test(sql)) return all(sql, params as never);
    statements += 1;
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (failures > 0) {
        failures -= 1;
        throw new Error('remaining connection slots are reserved');
      }
      return await all(sql, params as never);
    } finally {
      inFlight -= 1;
    }
  }) as typeof db.all);
  return { statements: () => statements, peak: () => peak };
}

beforeEach(async () => {
  play = await freshProject();
  resetClaimScans();
  await claimableRows(ROWS);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the free lane’s claim scans under a burst of slots', () => {
  it('reaches the database once per (projects, types) while K slots take at once, holding one connection, not K', async () => {
    const meter = meterClaimScans();
    const projects = [play.project.id];
    const answers = await Promise.all(Array.from({ length: K }, () => claimScanReads.waitingTypes(projects, { fresh: false, reused: false })));
    expect(meter.statements()).toBe(1);
    expect(meter.peak()).toBe(1);
    expect(claimScansIssued()).toBe(1);
    // Every slot sees the same, correct answer.
    for (const answer of answers) expect(answer.get('RESEARCH_FRAGMENT')).toBeTypeOf('number');

    const packets = await Promise.all(
      Array.from({ length: K }, () => claimScanReads.waitingPackets(projects, ['RESEARCH_FRAGMENT'], { fresh: false, reused: false })),
    );
    expect(meter.statements()).toBe(2);
    expect(meter.peak()).toBe(1);
    for (const one of packets) expect(one).toHaveLength(1);

    const shifts = { REVENUE: 1 } as Record<string, number>;
    await Promise.all(
      Array.from({ length: K }, () => claimScanReads.allocatedPackets(projects, ['RESEARCH_FRAGMENT'], shifts, { fresh: false, reused: false })),
    );
    expect(meter.statements()).toBe(3);
    expect(meter.peak()).toBe(1);
  });

  it('reuses a settled answer within the window, re-queries after it, and a fresh take still asks', async () => {
    const meter = meterClaimScans();
    const projects = [play.project.id];
    await claimScanReads.waitingTypes(projects, { fresh: false, reused: false });
    const use = { fresh: false, reused: false };
    await claimScanReads.waitingTypes(projects, use);
    expect(use.reused).toBe(true);
    expect(meter.statements()).toBe(1);

    // A take that found nothing on a reused hint asks on fresh reads.
    await claimScanReads.waitingTypes(projects, { fresh: true, reused: false });
    expect(meter.statements()).toBe(2);

    // Past the window the next take re-queries.
    const later = Date.now() + 5_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    const after = { fresh: false, reused: false };
    await claimScanReads.waitingTypes(projects, after);
    expect(after.reused).toBe(false);
    expect(meter.statements()).toBe(3);
  });

  it('never remembers a rejected scan: the next caller asks again', async () => {
    const meter = meterClaimScans({ failNext: 1 });
    const projects = [play.project.id];
    const burst = await Promise.allSettled(Array.from({ length: K }, () => claimScanReads.waitingTypes(projects, { fresh: false, reused: false })));
    // The burst shared the one failed read; it was not repeated K times.
    expect(burst.every((one) => one.status === 'rejected')).toBe(true);
    expect(meter.statements()).toBe(1);
    const next = await claimScanReads.waitingTypes(projects, { fresh: false, reused: false });
    expect(meter.statements()).toBe(2);
    expect(next.get('RESEARCH_FRAGMENT')).toBeTypeOf('number');
  });

  it('does not share an answer between different project sets or types', async () => {
    const meter = meterClaimScans();
    const projects = [play.project.id];
    await Promise.all([
      claimScanReads.waitingTypes(projects, { fresh: false, reused: false }),
      claimScanReads.waitingTypes([...projects, 'prj_other'], { fresh: false, reused: false }),
      claimScanReads.waitingPackets(projects, ['RESEARCH_FRAGMENT'], { fresh: false, reused: false }),
      claimScanReads.waitingPackets(projects, ['RESEARCH_AUDIT'], { fresh: false, reused: false }),
    ]);
    expect(meter.statements()).toBe(4);
    // Order of the project set does not make a second key.
    await claimScanReads.waitingTypes(['prj_other', ...projects], { fresh: false, reused: false });
    expect(meter.statements()).toBe(4);
  });
});

/**
 * A model of the WORKLOAD pool: `max` connections, each claim scan holding one
 * for `holdMs`. It measures what `databaseSaturation` reads in production — the
 * most callers queued at once and the longest checkout wait.
 */
function poolModel(max: number, holdMs: number): { peakWaiting: () => number; longestWaitMs: () => number } {
  const db = getDb();
  const all = db.all.bind(db);
  let held = 0;
  let peakWaiting = 0;
  let longestWaitMs = 0;
  const queue: Array<() => void> = [];
  const acquire = async (): Promise<void> => {
    if (held < max) {
      held += 1;
      return;
    }
    const asked = Date.now();
    await new Promise<void>((resolve) => {
      queue.push(resolve);
      peakWaiting = Math.max(peakWaiting, queue.length);
    });
    longestWaitMs = Math.max(longestWaitMs, Date.now() - asked);
  };
  const release = (): void => {
    const next = queue.shift();
    if (next) next();
    else held -= 1;
  };
  vi.spyOn(db, 'all').mockImplementation((async (sql: string, params?: unknown[]) => {
    if (!CLAIM_SCAN.test(sql)) return all(sql, params as never);
    await acquire();
    try {
      await new Promise((resolve) => setTimeout(resolve, holdMs));
      return await all(sql, params as never);
    } finally {
      release();
    }
  }) as typeof db.all);
  return { peakWaiting: () => peakWaiting, longestWaitMs: () => longestWaitMs };
}

describe('the saturation restriction the commission named (A03)', () => {
  // Two workload connections, each scan holding one for a quarter of the saturation wait:
  // K separate scans queue six deep and the last waits five holds.
  const MAX = 2;
  const HOLD_MS = SATURATION_WAIT_MS / 4;

  it('K separate aggregate scans at once read as "Brain database saturated" — the recorded failure', async () => {
    const pool = poolModel(MAX, HOLD_MS);
    // Distinct project sets give each slot its own key: K scans together, as every take ran them before sharing.
    await Promise.all(Array.from({ length: K }, (_, i) => claimScanReads.waitingTypes([play.project.id, `prj_absent_${i}`], { fresh: false, reused: false })));
    const reading = databaseSaturation({
      failures: 0,
      peakWaiting: pool.peakWaiting(),
      peakControlWaiting: 0,
      workloadMax: MAX,
      longestWorkloadWaitMs: pool.longestWaitMs(),
      longestControlWaitMs: 0,
    });
    expect(pool.longestWaitMs()).toBeGreaterThanOrEqual(SATURATION_WAIT_MS * 0.95);
    expect(reading.db).toBe(true);
  }, 15_000);

  it('the same burst of K slots sharing one scan does not, with the pool ceiling and the saturation rule unchanged', async () => {
    const pool = poolModel(MAX, HOLD_MS);
    await Promise.all(Array.from({ length: K }, () => claimScanReads.waitingTypes([play.project.id], { fresh: false, reused: false })));
    const reading = databaseSaturation({
      failures: 0,
      peakWaiting: pool.peakWaiting(),
      peakControlWaiting: 0,
      workloadMax: MAX,
      longestWorkloadWaitMs: pool.longestWaitMs(),
      longestControlWaitMs: 0,
    });
    expect(pool.peakWaiting()).toBe(0);
    expect(pool.longestWaitMs()).toBe(0);
    expect(reading).toEqual({ db: false, dbContended: false });
    // The gate itself was not lowered to get here.
    expect(SATURATION_WAIT_MS).toBe(1_000);
  });
});

/*
 * Review F3 (attempt 3): the diagnosis that the claim scans caused the saturation
 * was asserted, not measured — a reading said only "Brain database saturated", so
 * nothing could say which input of `databaseSaturation` fired or what held the
 * workload connections. Each saturated reading now names its input and sets the
 * claim scans' measured concurrency beside the pool ceiling; these check the
 * record confirms the diagnosis when the scans caused it and refutes it when they
 * did not, with the verdict itself unchanged.
 */
describe('a saturation reading says which input fired and whether the claim scans could have caused it (review F3)', () => {
  const MAX = 2;
  const HOLD_MS = SATURATION_WAIT_MS / 4;
  const calm = { lagMs: 0, cpu: 0.1 };

  it('K separate scans: the reading names the wait that fired and attributes it to the claim scans', async () => {
    const since = Date.now();
    claimScanLoad(since); // start the window clean
    const pool = poolModel(MAX, HOLD_MS);
    await Promise.all(Array.from({ length: K }, (_, i) => claimScanReads.waitingTypes([play.project.id, `prj_absent_${i}`], { fresh: false, reused: false })));
    const input = { failures: 0, peakWaiting: pool.peakWaiting(), peakControlWaiting: 0, workloadMax: MAX, longestWorkloadWaitMs: pool.longestWaitMs(), longestControlWaitMs: 0 };
    const load = claimScanLoad(since);
    expect(load.reads).toBe(K);
    expect(load.peakInFlight).toBe(K);
    const cause = saturationAttribution(input, load)!;
    expect(databaseSaturation(input).db).toBe(true);
    expect(cause.fired).toContain('QUEUE_COST_A_WAIT');
    expect(cause.fired).not.toContain('INFRA_FAILURE');
    expect(cause.claimScansCouldFillPool).toBe(true);
    expect(cause.summary).toMatch(/claim scans 12 at once .* enough to fill the workload pool/);
    // The controller's reason and record carry it: the restriction is no longer a bare phrase.
    const decision = decideTarget({ target: 8, active: 8, waiting: 6275, window: { ok: 10, content: 0, transient: 0 }, pressure: { ...calm, db: true, dbCause: cause } });
    expect(decision.target).toBe(4);
    expect(decision.reason).toMatch(/^Brain database saturated \(QUEUE_COST_A_WAIT: workload checkout waited \d+ ms/);
    // The window is consumed: the next step starts from what is in flight now.
    expect(claimScanLoad(Date.now()).peakInFlight).toBe(0);
  }, 15_000);

  it('a wait the claim scans could not have caused is recorded as coming from elsewhere', () => {
    const quietScans = { reads: 1, peakInFlight: 1, longestMs: 40, totalMs: 40 };
    const cause = saturationAttribution(
      { failures: 0, peakWaiting: 10, peakControlWaiting: 0, workloadMax: 10, longestWorkloadWaitMs: 6_200, longestControlWaitMs: 0 },
      quietScans,
    )!;
    expect(cause.fired).toEqual(['QUEUE_COST_A_WAIT', 'LONG_WORKLOAD_WAIT']);
    expect(cause.claimScansCouldFillPool).toBe(false);
    expect(cause.summary).toMatch(/the wait came from elsewhere/);
  });

  it('an infrastructure failure alone is named as such and never attributed to the claim scans', () => {
    const busyScans = { reads: 30, peakInFlight: 12, longestMs: 900, totalMs: 9_000 };
    const cause = saturationAttribution(
      { failures: 2, peakWaiting: 0, peakControlWaiting: 0, workloadMax: 10, longestWorkloadWaitMs: 0, longestControlWaitMs: 0 },
      busyScans,
    )!;
    expect(cause.fired).toEqual(['INFRA_FAILURE']);
    expect(cause.claimScansCouldFillPool).toBe(false);
    expect(cause.summary).toMatch(/^INFRA_FAILURE: 2 infrastructure failure\(s\)/);
  });

  it('a step that was not saturated has no attribution, and the verdict rule is unchanged', () => {
    const input = { failures: 0, peakWaiting: 8, peakControlWaiting: 0, workloadMax: 10, longestWorkloadWaitMs: 28, longestControlWaitMs: 0 };
    expect(saturationAttribution(input, { reads: 50, peakInFlight: 12, longestMs: 30, totalMs: 500 })).toBeNull();
    expect(databaseSaturation(input)).toEqual({ db: false, dbContended: false });
    expect(SATURATION_WAIT_MS).toBe(1_000);
  });
});

/*
 * Review F2 (round 1 against cd1fc1a): a take that found nothing on a reused
 * types map ran its whole scan again — every `claimWork` window and every
 * admission read — though only the aggregate map could have been stale. Under a
 * queue the lane mostly declines, most takes inside the reuse window are such
 * takes, so the claim statements per empty take doubled. These drive the real
 * entry point, `takeOne`, and count the claim windows themselves.
 */
describe('an empty take on a reused types map (review F2)', () => {
  const CONFIG: LaneConfig = { url: 'http://lane.test/v1', key: null, models: ['brain-a', 'brain-b'], dailyBudget: 100, timeoutMs: 1000 };
  const completer: Completer = async () => '{}';
  const fetchSource = async (url: string): Promise<SourceFetch> => ({
    readable: false,
    requestedUrl: url,
    finalUrl: null,
    status: 404,
    retrievedAt: new Date().toISOString(),
    reason: 'HTTP_ERROR' as never,
    detail: '404',
  });
  /** `claimWork`'s candidate window: one per page it reads. */
  const CLAIM_WINDOW_SQL = /AS project_turn/;

  /** A packet and its bin, with the bin's purpose set as the case needs. */
  async function packet(title: string, purpose: string): Promise<string> {
    const projectId = play.project.id;
    const layerId = (await play.layerByName('Monetization Logic')).id;
    const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: title });
    const orchestration = await createOrchestration({ projectId, layerId, runId: run.id, title, assignment: title, provider: 'WORKER', autoApprove: false });
    const bin = await createBin({
      projectId,
      kind: 'RESEARCH_PACKET',
      title,
      objective: title,
      orchestrationId: orchestration.id,
      manifest: {
        objective: title,
        why: 'test',
        lineage: { projectId, layerId, goal: title, orchestrationId: orchestration.id },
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
    });
    await getDb().run('UPDATE bins SET purpose = ? WHERE id = ?', [purpose, bin.id]);
    return orchestration.id;
  }

  /** Rows of one type in a packet whose bin the free lane never admits, so every row is declined. */
  async function declinedRows(type: 'RESEARCH_FRAGMENT' | 'RESEARCH_PLAN', count: number): Promise<void> {
    const projectId = play.project.id;
    // A purpose that is neither the free lane's nor Brain improvement: `freeLaneAdmits` declines it.
    const orchestrationId = await packet(`declined ${type}`, 'BLOCKED_LEGAL');
    const definition = workType(type);
    for (let i = 0; i < count; i += 1) {
      await enqueueWork({
        projectId,
        workType: type,
        payload: definition.validate({}),
        requiredScopes: definition.requiredScopes,
        orchestrationId,
        createdByType: 'SYSTEM',
      });
    }
  }

  /** Every claim window and claim-scan aggregate `db.all` serves, with the types each window asked for. */
  function meterTakes(): { windows: () => number; windowParams: () => unknown[][]; reset: () => void } {
    const db = getDb();
    const all = db.all.bind(db);
    let params: unknown[][] = [];
    vi.spyOn(db, 'all').mockImplementation((async (sql: string, p?: unknown[]) => {
      if (CLAIM_WINDOW_SQL.test(sql)) params.push([...(p ?? [])]);
      return all(sql, p as never);
    }) as typeof db.all);
    return { windows: () => params.length, windowParams: () => params, reset: () => (params = []) };
  }

  let workers: Awaited<ReturnType<typeof ensureFreeWorkers>>;
  const take = () => takeOne({ workers, worker: workers[0]!, index: 0, completer, fetchSource, search: async () => [], config: CONFIG });

  beforeEach(async () => {
    // The outer beforeEach queued admissible fragments; these cases want a queue the lane declines end to end.
    await getDb().run("UPDATE work_items SET state = 'CANCELLED' WHERE project_id = ?", [play.project.id]);
    // The free lane's workers are members of a project holding a free-lane bin (`ensureMemberships`).
    await packet('membership', 'PLAY_RESEARCH');
    resetFreeLaneFitness();
    resetFreeLaneMemberships();
    resetPurposeCache();
    resetSearchState();
    await setBrainOnlyMode(true, 'test', 'shared claim scans suite');
    workers = await ensureFreeWorkers(CONFIG);
    resetClaimScans();
  });

  it('does not run its claim windows a second time', async () => {
    await declinedRows('RESEARCH_FRAGMENT', ROWS);
    const meter = meterTakes();

    expect((await take()).claimed).toBeNull();
    const first = meter.windows();
    expect(first).toBeGreaterThan(0);
    expect(claimScansIssued()).toBe(1);

    // Inside the reuse window: this take is served the settled map, finds nothing, and must not repeat its windows.
    meter.reset();
    expect((await take()).claimed).toBeNull();
    expect(meter.windows()).toBe(first);
    // It re-read the map once to learn whether a type had appeared, and none had.
    expect(claimScansIssued()).toBe(2);
  });

  it('still asks for a type that appeared after the map it was served', async () => {
    await declinedRows('RESEARCH_FRAGMENT', ROWS);
    const meter = meterTakes();
    expect((await take()).claimed).toBeNull();
    const fragmentWindows = meter.windows();

    // A plan row arrives inside the reuse window, absent from the settled map.
    await declinedRows('RESEARCH_PLAN', 1);
    meter.reset();
    expect((await take()).claimed).toBeNull();
    const asked = meter.windowParams();
    // The fragment windows ran once (on the stale map), then only the new type was asked.
    expect(asked.filter((p) => p.includes('RESEARCH_FRAGMENT'))).toHaveLength(fragmentWindows);
    expect(asked.some((p) => p.includes('RESEARCH_PLAN') && !p.includes('RESEARCH_FRAGMENT'))).toBe(true);
  });

  /*
   * Review F1 (attempt 3): the saturation outcome was shown on `claimScanReads`
   * called directly, never through the lane's entry point. These drive K slots
   * through `takeOne` at once against the same model of the WORKLOAD pool, feed
   * the checkout waits the pool measured into the real `databaseSaturation` and
   * the capacity controller, and check the lane is not halved on 'Brain database
   * saturated' — with the pool ceiling, `SATURATION_WAIT_MS` and the verdict rule
   * unchanged. Before the claim scans were shared (b85f4cd) each take issued its
   * own aggregate scan: K of them queued on two connections, the last waited past
   * `SATURATION_WAIT_MS`, and this reading was saturated.
   */
  describe('a burst of K slots through takeOne, read by the capacity controller (review F1)', () => {
    const MAX = 2;
    const HOLD_MS = SATURATION_WAIT_MS / 4;
    const calm = { lagMs: 0, cpu: 0.1 };

    it('does not read as "Brain database saturated", and the lane is not halved', async () => {
      await declinedRows('RESEARCH_FRAGMENT', ROWS);
      const since = Date.now();
      claimScanLoad(since);
      const pool = poolModel(MAX, HOLD_MS);

      const takes = await Promise.all(
        Array.from({ length: K }, (_, i) => {
          const at = i % workers.length;
          return takeOne({ workers, worker: workers[at]!, index: at, completer, fetchSource, search: async () => [], config: CONFIG });
        }),
      );
      // Every take really ran: each declined the queue, after reading the claim scans through the pool.
      expect(takes.every((take) => take.claimed === null)).toBe(true);
      const load = claimScanLoad(since);
      expect(load.reads).toBeGreaterThan(0);

      const input = {
        failures: 0,
        peakWaiting: pool.peakWaiting(),
        peakControlWaiting: 0,
        workloadMax: MAX,
        longestWorkloadWaitMs: pool.longestWaitMs(),
        longestControlWaitMs: 0,
      };
      // The verdict first, so the recorded failure class fails here: 'Brain database saturated'.
      expect(databaseSaturation(input)).toEqual({ db: false, dbContended: false });
      // K takes at once hold no more workload connections than the pool has: nothing queued, nothing waited.
      expect(load.peakInFlight).toBeLessThanOrEqual(MAX);
      expect(pool.longestWaitMs()).toBeLessThan(SATURATION_WAIT_MS / 4);
      expect(saturationAttribution(input, load)).toBeNull();

      const decision = decideTarget({
        target: 8,
        active: 8,
        waiting: 6275,
        window: { ok: 10, content: 0, transient: 0 },
        pressure: { ...calm, db: databaseSaturation(input).db, dbContended: databaseSaturation(input).dbContended },
      });
      expect(decision.reason).not.toMatch(/Brain database saturated/);
      expect(decision.target).toBeGreaterThanOrEqual(8);
      // The gate itself was not lowered to get here.
      expect(SATURATION_WAIT_MS).toBe(1_000);
    }, 15_000);
  });
});
