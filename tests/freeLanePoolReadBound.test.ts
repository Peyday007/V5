/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:dc6d13344f8c2e31 — "Capacity pools unreadable (live read > 20s)". The FREE_LANE
 * row-path read (`readCapacity` + `waitingNow`, server/services/freeLane/capacity.ts) on a production-sized queue
 * (~2,600 queued research items, thousands of bins) must answer inside the <1 s bound, with the same count.
 *
 * Measured at af2557c, not reproduced: SQLite ~3 ms; Postgres 16 ~144 ms at 4,000 bins and ~406 ms at 16,000 bins
 * on unanalyzed tables (the planner, estimating one row, BitmapAnds idx_bins_purpose into every per-item probe), and
 * 6.8 ms once `ANALYZE` has run, as autovacuum keeps it in production. The 20 s pools read is not in this query.
 *
 * The second case times the rest of the recorded path (operationsReport readPoolsLive -> utilizationWithin ->
 * brainUtilization) stage by stage on the same queue. Measured at 4398af4, not reproduced (< 1 s everywhere):
 * SQLite idleCounts ~320 ms, free lane ~3 ms, research slots ~0.4 ms, Factory line ~8 ms, execution lifecycle ~5 ms,
 * end to end ~290 ms; Postgres 16 idleCounts ~600 ms, free lane ~85 ms, research slots ~1.5 ms, Factory line ~13 ms,
 * execution lifecycle ~20 ms, end to end ~610 ms. idleCounts (engineering/watchdog.ts) is nearly all of it. A cold
 * first load of the lazily imported owners (russell/loop.ts above all) costs ~5 s once per process under vitest.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshProject, teardown, type TestProject } from './helpers.ts';
import { getDb, type SqlParam } from '../server/db/database.ts';
import { createBin } from '../server/repos/bins.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration } from '../server/repos/research.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { readCapacity, waitingNow } from '../server/services/freeLane/capacity.ts';
import { brainUtilization, executionLifecycle, idleCounts, researchSlotsFree } from '../server/services/engineering/watchdog.ts';
import { readLine } from '../server/services/factory/line.ts';

const ITEMS = 2_600;
const BINS = 4_000;
let play: TestProject;

/** Copy `template` n times, overriding the named columns per copy. */
async function clone(table: string, templateId: string, n: number, override: (i: number) => Record<string, unknown>): Promise<void> {
  const tpl = (await getDb().get<Record<string, unknown>>(`SELECT * FROM ${table} WHERE id = ?`, [templateId]))!;
  const cols = Object.keys(tpl);
  for (let i = 0; i < n; i += 1) {
    const row = { ...tpl, ...override(i) };
    await getDb().run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map((c) => (row[c] ?? null) as SqlParam));
  }
}

/** The pre-change query, verbatim: the reference the count must equal. */
async function referenceCount(): Promise<number> {
  const row = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM work_items w
      WHERE w.state = 'QUEUED' AND w.available_at <= ? AND w.attempt_count < w.max_attempts
        AND w.work_type IN ('RESEARCH_PLAN', 'RESEARCH_FRAGMENT', 'RESEARCH_VERIFY', 'RESEARCH_SYNTHESIZE', 'RESEARCH_AUDIT')
        AND EXISTS (SELECT 1 FROM bins b
                     WHERE (b.id = w.bin_id OR (b.orchestration_id IS NOT NULL AND b.orchestration_id = w.orchestration_id))
                       AND b.purpose IN ('PLAY_RESEARCH', 'GRUNT'))`,
    [new Date().toISOString()],
  );
  return Number(row?.n ?? 0);
}

beforeAll(async () => {
  play = await freshProject();
  const layerId = (await play.layerByName('Monetization Logic')).id;
  const run = await createRun({ projectId: play.project.id, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'p' });
  const orchestration = await createOrchestration({ projectId: play.project.id, layerId, runId: run.id, title: 'wage', assignment: 'wage', provider: 'WORKER', autoApprove: false });
  const [fragment] = await createFragments([{
    orchestrationId: orchestration.id, projectId: play.project.id, layerId, fragmentIndex: 0, fragmentKey: 'wage-0',
    question: 'What is the US median hourly wage of a receptionist?', geography: 'United States', timeframe: '2024',
    population: 'Receptionists', definitions: 'Median hourly wage',
    requiredEvidence: [{ id: 'wage', description: 'official wage statistic', necessity: 'REQUIRED' }],
    acceptableSourceTypes: [], excludedSourceTypes: [], completionCriteria: ['one figure'], dependsOn: [], minIndependentSources: 1, status: 'QUEUED',
  }]);
  const bin = await createBin({
    projectId: play.project.id, kind: 'RESEARCH_PACKET', title: 'wage', objective: 'wage', orchestrationId: orchestration.id,
    manifest: { objective: 'wage', why: 't', lineage: { projectId: play.project.id, layerId, goal: 'wage', orchestrationId: orchestration.id }, units: [], acceptableSources: [], excludedSources: [], evidence: [], outputs: [], authorizedActions: [], prohibitedActions: [], budgetUnits: 1, retry: { maxAttempts: 3, backoffSeconds: 60 }, stoppingConditions: [] },
    completionContract: 'RESEARCH_PACKET_V1', createdByType: 'SYSTEM', createdById: 'test', ready: true,
  });
  const def = workType('RESEARCH_FRAGMENT');
  const item = await enqueueWork({ projectId: play.project.id, workType: 'RESEARCH_FRAGMENT', payload: def.validate({}), requiredScopes: def.requiredScopes, orchestrationId: orchestration.id, fragmentId: fragment!.id, createdByType: 'SYSTEM' });
  const binId = (bin as { id: string }).id;
  const itemId = (item as { id: string }).id;
  await getDb().transaction(async () => {
    // Orchestrations, so every reference below is a real row on either backend.
    await clone('research_orchestrations', orchestration.id, BINS, (i) => ({ id: `orc_seed_${i}` }));
    // Bins: three in four reached by orchestration, the rest only by id; one in eight of a purpose the read excludes.
    await clone('bins', binId, BINS, (i) => ({ id: `bin_seed_${i}`, orchestration_id: i % 4 === 3 ? null : `orc_seed_${i}`, purpose: i % 8 === 7 ? 'BRAIN_IMPROVEMENT' : 'PLAY_RESEARCH' }));
    // Items: ~1/3 matched through orchestration, ~1/3 through bin_id, ~1/3 on an orchestration no bin carries.
    await clone('work_items', itemId, ITEMS, (i) => ({
      id: `wi_seed_${i}`,
      orchestration_id: i % 3 === 0 ? `orc_seed_${i}` : i % 3 === 1 ? null : `orc_seed_${(4 * i + 3) % BINS}`,
      bin_id: i % 3 === 1 ? `bin_seed_${i}` : null,
      fragment_id: null,
      idempotency_key: `seed-${i}`,
    }));
  });
}, 120_000);

afterAll(async () => {
  await teardown();
});

describe('the FREE_LANE row-path capacity read on a production-sized queue', () => {
  it('answers inside the <1 s bound with the count the original query gives', async () => {
    const expected = await referenceCount();
    expect(expected).toBeGreaterThan(500);
    const started = performance.now();
    await readCapacity();
    const n = await waitingNow({ includeImprovement: false });
    const ms = performance.now() - started;
    console.log(`FREE_LANE row-path read: ${ms.toFixed(1)} ms over ${ITEMS} items / ${BINS} bins, count ${n}`);
    expect(n).toBe(expected);
    expect(ms).toBeLessThan(1_000);
  });

  /*
   * The recorded failure is the whole pools read (operationsReport readPoolsLive -> utilizationWithin ->
   * brainUtilization), not only the free lane's query: idleCounts, the free lane, the research slots, the Factory
   * line and the execution lifecycle run one after another, then the failure-memory verify. Each is timed on the
   * same production-sized queue, and so is the end-to-end read, so a slow stage is named rather than guessed.
   */
  it('reads every pool, each stage and end to end, inside the <1 s bound', async () => {
    // The stages import their owners lazily. A module's first load is paid once per process, not per read (vitest
    // transforms TypeScript on load, so it is far dearer here than in the image); it is logged, and the bound is
    // asserted on the reads themselves.
    const t0 = performance.now();
    await Promise.all(['russell/loop.ts', 'failureMemory/guard.ts', 'improvement/activation.ts', 'dispatch/loop.ts', 'dispatch/router.ts']
      .map((m) => import(`../server/services/${m}`)));
    console.log(`pools read: lazy module load ${(performance.now() - t0).toFixed(1)} ms (once per process)`);
    const now = new Date();
    const timed = async (label: string, fn: () => Promise<unknown>): Promise<number> => {
      const t = performance.now();
      await fn();
      const ms = performance.now() - t;
      console.log(`pools read stage ${label}: ${ms.toFixed(1)} ms`);
      return ms;
    };
    const stages = {
      idleCounts: await timed('idleCounts', () => idleCounts(now)),
      freeLane: await timed('freeLane (readCapacity + waitingNow incl. improvement)', async () => { await readCapacity(); await waitingNow(); }),
      researchSlots: await timed('researchSlots', () => researchSlotsFree(now)),
      factoryLine: await timed('factoryLine', () => readLine(now)),
      executionLifecycle: await timed('executionLifecycle', () => executionLifecycle(now, 0)),
    };
    const total = await timed('brainUtilization (end to end)', () => brainUtilization(now));
    for (const ms of Object.values(stages)) expect(ms).toBeLessThan(1_000);
    expect(total).toBeLessThan(1_000);
  }, 60_000);
});
