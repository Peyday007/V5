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
import { claimScanReads, claimScansIssued, resetClaimScans } from '../server/services/freeLane/worker.ts';
import { SATURATION_WAIT_MS, databaseSaturation } from '../server/services/freeLane/capacity.ts';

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
