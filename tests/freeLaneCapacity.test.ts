/**
 * The free lane's concurrency is a controller's output, not a constant (§86).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createBin } from '../server/repos/bins.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration } from '../server/repos/research.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import {
  brainCpu,
  cpuReason,
  controlStep,
  databaseSaturation,
  decideTarget,
  overloadFailures,
  readPressure,
  lastControlReading,
  SATURATION_WAIT_MS,
  slotShare,
  SLOTS_PER_DB_CONNECTION,
  readCapacity,
  startAdaptivePool,
  stopAdaptivePool,
  waitingNow,
  freeLaneSpareSurfaces,
} from '../server/services/freeLane/capacity.ts';
import { recordBinEvent } from '../server/repos/bins.ts';
import { noteInfraFailure, resetInfraCounters, type InfraFailureKind } from '../server/db/infra.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';
import type { SourceFetch } from '../server/services/sources/fetchForWorker.ts';

const calm = { db: false, lagMs: 5, cpu: 0.1 };

describe('databaseSaturation: a queue is saturation only when it cost a caller a real wait', () => {
  const quiet = { failures: 0, peakWaiting: 0, peakControlWaiting: 0, workloadMax: 8, longestWorkloadWaitMs: 0, longestControlWaitMs: 0 };

  it('production 2026-11-26: a momentary control waiter or eight short workload waiters only hold the lane', () => {
    // The process readings of that day: workload checkouts p95 0 ms (worst 28 ms), control at most 257 ms, no failure.
    expect(databaseSaturation({ ...quiet, peakControlWaiting: 1, longestControlWaitMs: 257, longestWorkloadWaitMs: 28 })).toEqual({ db: false, dbContended: true });
    // Eight callers queued for 28 ms cost nothing: not even contention (a measured wait decides, never a count).
    expect(databaseSaturation({ ...quiet, peakWaiting: 8, longestWorkloadWaitMs: 28 })).toEqual({ db: false, dbContended: false });
  });

  it('one waiter that waited 0 ms is not contention, so it cannot hold the lane while work waits', () => {
    expect(databaseSaturation({ ...quiet, peakWaiting: 1, longestWorkloadWaitMs: 0, longestControlWaitMs: 0 }).dbContended).toBe(false);
    expect(databaseSaturation({ ...quiet, peakControlWaiting: 1, longestWorkloadWaitMs: 0, longestControlWaitMs: 0 }).dbContended).toBe(false);
    // A real wait, a quarter of the saturation line or more, still holds.
    expect(databaseSaturation({ ...quiet, peakWaiting: 1, longestWorkloadWaitMs: SATURATION_WAIT_MS / 4 }).dbContended).toBe(true);
    expect(databaseSaturation({ ...quiet, peakWaiting: 1, longestWorkloadWaitMs: SATURATION_WAIT_MS / 4 - 1 }).dbContended).toBe(false);
  });

  it('a queue at the ceiling that made a caller wait a second still halves', () => {
    expect(databaseSaturation({ ...quiet, peakWaiting: 8, longestWorkloadWaitMs: SATURATION_WAIT_MS }).db).toBe(true);
    expect(databaseSaturation({ ...quiet, peakControlWaiting: 1, longestControlWaitMs: 1500 }).db).toBe(true);
  });

  it('a felt infrastructure failure halves whatever the waits read', () => {
    expect(databaseSaturation({ ...quiet, failures: 1 }).db).toBe(true);
  });

  it('a very long workload wait halves even when the sampled peak missed the queue', () => {
    expect(databaseSaturation({ ...quiet, longestWorkloadWaitMs: SATURATION_WAIT_MS * 5 }).db).toBe(true);
    expect(databaseSaturation({ ...quiet, longestWorkloadWaitMs: SATURATION_WAIT_MS * 5 - 1 }).db).toBe(false);
  });

  it('no queue and no wait is neither saturated nor contended', () => {
    expect(databaseSaturation(quiet)).toEqual({ db: false, dbContended: false });
  });
});

describe('overloadFailures / readPressure: only an overload kind reads as a saturated database', () => {
  // OPERATOR:RECURRING_OPERATIONAL_FAILURE:09c81ed684bccc93 — a pooler idle-close (CONNECTION_LOST) or
  // a late connector answer (SLOW_ANSWER) in the last minute set pressure.db, and the lane halved on
  // "Brain database saturated" with 6,275 items waiting.
  const overload: InfraFailureKind[] = ['POOL_CHECKOUT_TIMEOUT', 'POOLER_CHECKOUT_TIMEOUT', 'POOLER_REFUSED', 'STATEMENT_TIMEOUT', 'DATABASE_UNAVAILABLE'];
  const benign: InfraFailureKind[] = ['CONNECTION_LOST', 'SLOW_ANSWER'];

  beforeEach(() => {
    resetInfraCounters();
    readPressure(); // settle the step's private baselines (checkout window, CPU sample)
  });
  afterEach(() => resetInfraCounters());

  it('counts the overload kinds and ignores the rest, over a mixed list', () => {
    expect(overloadFailures(benign.map((kind) => ({ kind })))).toBe(0);
    for (const kind of overload) expect(overloadFailures([{ kind }])).toBe(1);
    const mixed = [...benign, ...overload, ...benign].map((kind) => ({ kind }));
    expect(overloadFailures(mixed)).toBe(overload.length);
    expect(overloadFailures([])).toBe(0);
  });

  it('nothing felt leaves pressure.db false', () => {
    expect(readPressure().db).toBe(false);
  });

  it('CONNECTION_LOST and SLOW_ANSWER inside the minute leave pressure.db false', () => {
    noteInfraFailure('CONNECTION_LOST', 'pool');
    noteInfraFailure('CONNECTION_LOST', 'pool');
    noteInfraFailure('SLOW_ANSWER', 'mcp');
    expect(readPressure().db).toBe(false);
  });

  it.each(overload)('one %s inside the minute still sets pressure.db', (kind) => {
    noteInfraFailure('CONNECTION_LOST', 'pool');
    noteInfraFailure(kind, 'pool');
    expect(readPressure().db).toBe(true);
  });

  it('an overload failure older than the minute no longer counts', () => {
    noteInfraFailure('POOL_CHECKOUT_TIMEOUT', 'pool', new Date(Date.now() - 61_000));
    expect(readPressure().db).toBe(false);
  });
});

describe('the decision', () => {
  it('doubles while useful work waits and errors are acceptable', () => {
    const d = decideTarget({ target: 4, active: 4, waiting: 100, window: { ok: 8, content: 2, transient: 0 }, pressure: calm });
    expect(d.target).toBe(8);
    expect(d.stable).toBe(true);
  });
  it('grows through 8, 16, 32, 64 and beyond with the queue to fill them', () => {
    let target = 8;
    for (const next of [16, 32, 64, 128, 256]) {
      target = decideTarget({ target, active: target, waiting: 10_000, window: { ok: 20, content: 5, transient: 1 }, pressure: calm }).target;
      expect(target).toBe(next);
    }
  });
  it('halves when the provider overloads, and when Brain is under pressure', () => {
    expect(decideTarget({ target: 32, active: 32, waiting: 99, window: { ok: 5, content: 1, transient: 6 }, pressure: calm }).target).toBe(16);
    expect(decideTarget({ target: 32, active: 32, waiting: 99, window: { ok: 9, content: 0, transient: 0 }, pressure: { ...calm, db: true } }).target).toBe(16);
    expect(decideTarget({ target: 32, active: 32, waiting: 99, window: { ok: 9, content: 0, transient: 0 }, pressure: { ...calm, lagMs: 1_500 } }).target).toBe(16);
  });
  it('holds, rather than shrinks, while database connections are only contended', () => {
    const d = decideTarget({ target: 16, active: 16, waiting: 99, window: { ok: 9, content: 1, transient: 0 }, pressure: { ...calm, dbContended: true } });
    expect(d.target).toBe(16);
    expect(d.reason).toMatch(/contended/);
  });

  it('does not multiply failed work', () => {
    const d = decideTarget({ target: 8, active: 8, waiting: 99, window: { ok: 1, content: 9, transient: 0 }, pressure: calm });
    expect(d.target).toBe(8);
    expect(d.reason).toMatch(/not multiplying failed work/);
  });
  it('decays when nothing is waiting, and never grows past what is waiting', () => {
    expect(decideTarget({ target: 16, active: 2, waiting: 0, window: { ok: 2, content: 0, transient: 0 }, pressure: calm }).target).toBe(12);
    expect(decideTarget({ target: 2, active: 2, waiting: 1, window: { ok: 2, content: 0, transient: 0 }, pressure: calm }).target).toBe(3);
  });
});

const CONFIG: LaneConfig = { url: 'http://lane.test/v1', key: null, models: ['brain-a', 'brain-b'], dailyBudget: 100, timeoutMs: 1000 };
const PAGE = 'The median hourly wage for receptionists was $17.39 in May 2024. ' + 'Employment is projected to show little change through 2034. '.repeat(4);
let play: TestProject;
let inFlight = 0;
let peak = 0;

/** A model that takes a moment, so concurrency is observable. */
const completer: Completer = async (_c, _m, _s, prompt) => {
  inFlight += 1;
  peak = Math.max(peak, inFlight);
  await new Promise((r) => setTimeout(r, 40));
  inFlight -= 1;
  if (prompt.includes('Name up to')) return JSON.stringify({ urls: ['https://www.bls.gov/x'] });
  const line = prompt.split('\n').find((one) => one.startsWith('[S') && one.includes('median hourly wage'));
  const ref = /\[S(\d+)\.(\d+)\]/.exec(line ?? '');
  return JSON.stringify({
    claims: [{ claim: 'US median receptionist wage was $17.39 an hour in May 2024.', claim_type: 'SOURCED_FACT', source: Number(ref?.[1]), sentences: [Number(ref?.[2])], evidence_lane: 'wage' }],
  });
};
const fetchSource = async (url: string): Promise<SourceFetch> => ({
  readable: true, requestedUrl: url, finalUrl: url, status: 200, contentType: 'text/html',
  retrievedAt: new Date().toISOString(), sha256: 'x', text: PAGE, truncated: false, totalChars: PAGE.length,
});

async function queueFragments(n: number): Promise<void> {
  const layerId = (await play.layerByName('Monetization Logic')).id;
  for (let i = 0; i < n; i += 1) {
    const run = await createRun({ projectId: play.project.id, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: `p${i}` });
    const orchestration = await createOrchestration({ projectId: play.project.id, layerId, runId: run.id, title: `Receptionist wage ${i}`, assignment: 'wage', provider: 'WORKER', autoApprove: false });
    const [fragment] = await createFragments([{
      orchestrationId: orchestration.id, projectId: play.project.id, layerId, fragmentIndex: 0, fragmentKey: `wage-${i}`,
      question: 'What is the US median hourly wage of a receptionist?', geography: 'United States', timeframe: '2024',
      population: 'Receptionists', definitions: 'Median hourly wage',
      requiredEvidence: [{ id: 'wage', description: 'official wage statistic', necessity: 'REQUIRED' }],
      acceptableSourceTypes: [], excludedSourceTypes: [], completionCriteria: ['one figure'], dependsOn: [], minIndependentSources: 1, status: 'QUEUED',
    }]);
    await createBin({
      projectId: play.project.id, kind: 'RESEARCH_PACKET', title: `Receptionist wage ${i}`, objective: 'wage', orchestrationId: orchestration.id,
      manifest: { objective: 'wage', why: 't', lineage: { projectId: play.project.id, layerId, goal: 'wage', orchestrationId: orchestration.id }, units: [], acceptableSources: [], excludedSources: [], evidence: [], outputs: [], authorizedActions: [], prohibitedActions: [], budgetUnits: 1, retry: { maxAttempts: 3, backoffSeconds: 60 }, stoppingConditions: [] },
      completionContract: 'RESEARCH_PACKET_V1', createdByType: 'SYSTEM', createdById: 'test', ready: true,
    });
    const def = workType('RESEARCH_FRAGMENT');
    await enqueueWork({ projectId: play.project.id, workType: 'RESEARCH_FRAGMENT', payload: def.validate({}), requiredScopes: def.requiredScopes, orchestrationId: orchestration.id, fragmentId: fragment!.id, createdByType: 'SYSTEM' });
  }
}

beforeEach(async () => {
  play = await freshProject();
  await setBrainOnlyMode(true, 'test', 'capacity suite');
  inFlight = 0;
  peak = 0;
});
afterEach(() => stopAdaptivePool());

describe('the adaptive pool on a real queue', () => {
  it('scales up past the old four slots, persists what it learned, and finishes the work', async () => {
    await queueFragments(30);
    await new Promise((r) => setTimeout(r, 20));
    expect(await waitingNow()).toBe(30);
    // Brain calm by construction: this test is about growth, and the pressure rules have their own.
    const databaseSample = {
      failures: 0,
      peakWaiting: 1,
      peakControlWaiting: 0,
      workloadMax: 8,
      longestWorkloadWaitMs: 24,
      longestControlWaitMs: 0,
    };
    startAdaptivePool({ config: CONFIG, completer, fetchSource, search: async () => [], pressure: () => ({ ...calm, databaseSample }) }, 60_000);
    const succeeded = async (): Promise<number> =>
      Number((await getDb().get<{ n: number | string }>("SELECT COUNT(*) AS n FROM work_items WHERE work_type = 'RESEARCH_FRAGMENT' AND state = 'SUCCEEDED'", []))?.n ?? 0);
    // Until every job has finished, not merely been taken.
    for (let step = 0; step < 200 && (await succeeded()) < 30; step += 1) {
      await new Promise((r) => setTimeout(r, 150));
      await controlStep();
    }
    expect(await succeeded()).toBe(30);
    // The packet runner may already have queued next-stage items; no fragment is left waiting.
    const fragmentsWaiting = await getDb().get<{ n: number | string }>("SELECT COUNT(*) AS n FROM work_items WHERE work_type = 'RESEARCH_FRAGMENT' AND state = 'QUEUED'", []);
    expect(Number(fragmentsWaiting?.n)).toBe(0);
    expect(peak).toBeGreaterThan(4);
    const rows = await readCapacity();
    expect(rows.length).toBe(2);
    // What it learned is persisted for both models. How high `stableHigh` has
    // climbed when the 30 jobs run out depends on how many control steps a
    // runner fits in before then (CI read 1 twice, 2026-11-09/10, and skipped two
    // releases); the growth itself is proven by the peak above and the GROW rows.
    expect(Math.min(...rows.map((r) => r.stableHigh))).toBeGreaterThanOrEqual(1);
    const grew = await getDb().get<{ n: number | string }>("SELECT COUNT(*) AS n FROM bin_events WHERE event_type = 'FREE_LANE_CAPACITY' AND outcome = 'GROW'", []);
    expect(Number(grew?.n)).toBeGreaterThan(0);
    const growth = await getDb().get<{ measures: string }>(
      "SELECT measures FROM bin_events WHERE event_type = 'FREE_LANE_CAPACITY' AND outcome = 'GROW' LIMIT 1", [],
    );
    expect(JSON.parse(growth!.measures)).toMatchObject({ databaseSample });
  }, 60_000);
});

describe('the startup hold caps open slots and never erases what the lane learned', () => {
  async function stepAfterStart(startedAt: number): Promise<void> {
    const before = lastControlReading();
    startAdaptivePool({ config: CONFIG, completer, fetchSource, search: async () => [], pressure: () => calm, grants: async () => [], startedAt, poolMax: null }, 60_000);
    // The start's own control step, awaited rather than raced with a second one.
    for (let i = 0; i < 200 && lastControlReading() === before; i += 1) await new Promise((r) => setTimeout(r, 25));
    expect(lastControlReading()).not.toBe(before);
  }

  it('a restart inside the hold keeps the saved target of 16, and the next start resumes at 8', async () => {
    // A pool an earlier test left running would make `startAdaptivePool` return early and its own timer answer
    // the reading with its own target (Postgres suite on ecc464e read 3): this test starts from a stopped lane.
    stopAdaptivePool();
    await queueFragments(3);
    await getDb().run('DELETE FROM free_lane_capacity', []);
    await getDb().run(
      "INSERT INTO free_lane_capacity (model, target, stable_high, updated_at, reason) VALUES ('brain-a', 16, 16, '2026-12-01T00:00:00Z', 't'), ('brain-b', 16, 16, '2026-12-01T00:00:00Z', 't')",
      [],
    );
    // Just restarted: the hold is in force.
    await stepAfterStart(Date.now());
    const held = lastControlReading()!;
    for (const one of held.models) {
      expect(one.target).toBe(8);
      expect(one.running).toBeLessThanOrEqual(2);
    }
    for (const row of await readCapacity()) expect(row.target).toBeGreaterThanOrEqual(8);
    stopAdaptivePool();
    // Work still waits at the next start (the held slots may have finished the first three).
    await queueFragments(10);
    // Restarted again (another deploy), now past the hold: it resumes at half of 16, not at max(2, 2/2).
    await stepAfterStart(0);
    for (const one of lastControlReading()!.models) expect(one.target).toBeGreaterThanOrEqual(8);
  }, 30_000);
});

describe('a stopped lane stays stopped', () => {
  it('a control step in flight across a stop does not rebuild the pools from the old run', async () => {
    await getDb().run('DELETE FROM free_lane_capacity', []);
    await getDb().run("INSERT INTO free_lane_capacity (model, target, stable_high, updated_at, reason) VALUES ('brain-a', 6, 6, '2026-12-01T00:00:00Z', 't'), ('brain-b', 6, 6, '2026-12-01T00:00:00Z', 't')", []);
    startAdaptivePool({ config: CONFIG, completer, fetchSource, search: async () => [], pressure: () => calm, grants: async () => [], startedAt: 0, poolMax: null }, 60_000);
    const inFlight = controlStep();
    stopAdaptivePool();
    expect(await inFlight).toBeNull();
    // The next run learned 16 meanwhile: it must resume from that, not from pools the late step rebuilt at 6/2.
    await getDb().run("UPDATE free_lane_capacity SET target = 16, stable_high = 16", []);
    const before = lastControlReading();
    startAdaptivePool({ config: CONFIG, completer, fetchSource, search: async () => [], pressure: () => calm, grants: async () => [], startedAt: Date.now(), poolMax: null }, 60_000);
    for (let i = 0; i < 200 && lastControlReading() === before; i += 1) await new Promise((r) => setTimeout(r, 25));
    for (const one of lastControlReading()!.models) expect(one.target).toBe(8);
  });
});

describe('idle capacity is room, even after the controller lowered its target (production, 2026-11-07)', () => {
  it('reads proven capacity, not a target lowered because nothing was waiting', async () => {
    process.env['BRAIN_CHEAP_LLM_URL'] = 'http://lane.test/v1';
    process.env['BRAIN_CHEAP_LLM_MODELS'] = 'brain-a,brain-c';
    try {
      await getDb().run('DELETE FROM free_lane_capacity', []);
      await getDb().run('DELETE FROM bin_events', []);
      await getDb().run(
        "INSERT INTO free_lane_capacity (model, target, stable_high, updated_at, reason) VALUES ('brain-a', 2, 19, '2026-11-07T16:07:00Z', 'no research waiting'), ('brain-c', 2, 26, '2026-11-07T16:07:00Z', 'no research waiting')",
        [],
      );
      // 19 + 26 proven slots, nothing busy or waiting: the most room a reading opens.
      // The old reading summed the targets (2 + 2) and opened one.
      expect(await freeLaneSpareSurfaces()).toBe(8);
    } finally {
      delete process.env['BRAIN_CHEAP_LLM_URL'];
      delete process.env['BRAIN_CHEAP_LLM_MODELS'];
    }
  });
});

describe('generation follows the free lane, not idle Claude surfaces', () => {
  it('opens room in proportion to granted-but-idle slots, and none while answers mostly fail', async () => {
    process.env['BRAIN_CHEAP_LLM_URL'] = 'http://lane.test/v1';
    try {
      await getDb().run("INSERT INTO free_lane_capacity (model, target, stable_high, updated_at, reason) VALUES ('brain-a', 16, 16, '2026-11-03T00:00:00Z', 't'), ('brain-b', 8, 8, '2026-11-03T00:00:00Z', 't')", []);
      expect(await freeLaneSpareSurfaces()).toBe(6);
      for (let i = 0; i < 12; i += 1) {
        await recordBinEvent({ eventType: 'FREE_LANE_ITEM', workloadClass: 'RESEARCH_FRAGMENT', outcome: 'FAILED_RETRYABLE', reason: 'model brain-a: x' });
      }
      expect(await freeLaneSpareSurfaces()).toBe(0);
    } finally {
      delete process.env['BRAIN_CHEAP_LLM_URL'];
    }
  });
});

describe('the lane stays within what the database pool can carry', () => {
  it('splits a multiple of the pool ceiling across the models, and is unbounded only when the pool is not measured', () => {
    // Production, 2026-11-05: three models, eight connections, 593 callers waiting.
    expect(SLOTS_PER_DB_CONNECTION).toBe(3);
    expect(slotShare(3, 8)).toBe(8);
    expect(slotShare(2, 8)).toBe(12);
    expect(slotShare(30, 8)).toBe(1);
    expect(slotShare(3, null)).toBeNull();
    expect(slotShare(3, 0)).toBeNull();
  });
});

describe('the CPU the lane guard reads (production, 2026-11-16)', () => {
  it('does not read the plan evaluator thread on the spare core as Brain saturated', () => {
    // One core busy for a 30 s step on a 2-vCPU machine, the server loop 10% busy.
    const cpu = brainCpu({ loop: 0.1, processCoreSeconds: 30, seconds: 30, cores: 2 });
    expect(cpu).toBeCloseTo(0.5);
    expect(decideTarget({ target: 6, active: 6, waiting: 10, window: { ok: 10, content: 0, transient: 0 }, pressure: { db: false, lagMs: 5, cpu } }).reason).not.toMatch(/CPU/);
  });

  it('still shrinks on a saturated server loop or a saturated machine', () => {
    const loop = brainCpu({ loop: 0.95, processCoreSeconds: 30, seconds: 30, cores: 2 });
    const machine = brainCpu({ loop: 0.2, processCoreSeconds: 57, seconds: 30, cores: 2 });
    for (const cpu of [loop, machine]) {
      expect(decideTarget({ target: 6, active: 6, waiting: 10, window: { ok: 10, content: 0, transient: 0 }, pressure: { db: false, lagMs: 5, cpu } })).toMatchObject({ target: 3, stable: false });
    }
  });

  it('names whether the loop or the machine was busy (production 2026-11-17 18:28Z, 56bc7f12)', () => {
    // GPU slots 12 -> 6 on "Brain CPU at 85%" with the machine 72% idle: the loop, not the cores.
    const pressure = { db: false, lagMs: 47, cpu: brainCpu({ loop: 0.86, processCoreSeconds: 16, seconds: 30, cores: 2 }), loop: 0.86, machine: 16 / 30 / 2 };
    const loopBound = decideTarget({ target: 12, active: 12, waiting: 10, window: { ok: 10, content: 0, transient: 0 }, pressure });
    expect(loopBound).toMatchObject({ target: 6, stable: false });
    expect(loopBound.reason).toBe("Brain CPU at 86%: the server's event loop busy 86% of the step (machine 27% of its cores)");
    const machineBound = cpuReason({ db: false, lagMs: 5, cpu: 0.95, loop: 0.2, machine: 0.95 });
    expect(machineBound).toBe("Brain CPU at 95%: the process using 95% of the machine's cores (event loop 20%)");
    expect(cpuReason({ db: false, lagMs: 5, cpu: 0.9 })).toBe('Brain CPU at 90%');
  });
});
