/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:dc6d13344f8c2e31 — "Capacity pools unreadable (live read > 20s)". The FREE_LANE
 * row-path read (`readCapacity` + `waitingNow`, server/services/freeLane/capacity.ts) on a production-sized queue
 * (~2,600 queued research items, thousands of bins) must answer inside the <1 s bound, with the same count.
 *
 * Measured at af2557c, not reproduced: SQLite ~3 ms; Postgres 16 ~144 ms at 4,000 bins and ~406 ms at 16,000 bins
 * on unanalyzed tables (the planner, estimating one row, BitmapAnds idx_bins_purpose into every per-item probe), and
 * 6.8 ms once `ANALYZE` has run, as autovacuum keeps it in production. The 20 s pools read is not in this query.
 *
 * The second case reads the rest of the recorded path (operationsReport readPoolsLive -> utilizationWithin ->
 * brainUtilization) stage by stage on the same queue, asserting its statements do not grow with the queue and
 * logging its time. Measured at 4398af4, not reproduced (< 1 s everywhere):
 * SQLite idleCounts ~320 ms, free lane ~3 ms, research slots ~0.4 ms, Factory line ~8 ms, execution lifecycle ~5 ms,
 * end to end ~290 ms; Postgres 16 idleCounts ~600 ms, free lane ~85 ms, research slots ~1.5 ms, Factory line ~13 ms,
 * execution lifecycle ~20 ms, end to end ~610 ms. idleCounts (engineering/watchdog.ts) is nearly all of it. A cold
 * first load of the lazily imported owners (russell/loop.ts above all) costs ~5 s once per process under vitest.
 *
 * The bound is held structurally, not by a stopwatch. A wall-clock assertion in a shared CI shard fails on load
 * alone (M-RELEASE-CONTENTION: "a test timeout on a shard without a code change") and says nothing about why a
 * read got slow. What makes this read cost seconds on a large queue is its shape, and the shape is deterministic:
 *   - one statement per read, never a statement per queued item or per bin;
 *   - the bins probe keyed by `id` or `orchestration_id` (an index search), never a scan of bins per item;
 * and, on both backends, the count the original query gives. The elapsed time is still printed, as a measurement.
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

const POSTGRES = Boolean(process.env['BRAIN_TEST_DATABASE_URL']);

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
const REFERENCE_SQL = `SELECT COUNT(*) AS n FROM work_items w
      WHERE w.state = 'QUEUED' AND w.available_at <= ? AND w.attempt_count < w.max_attempts
        AND w.work_type IN ('RESEARCH_PLAN', 'RESEARCH_FRAGMENT', 'RESEARCH_VERIFY', 'RESEARCH_SYNTHESIZE', 'RESEARCH_AUDIT')
        AND EXISTS (SELECT 1 FROM bins b
                     WHERE (b.id = w.bin_id OR (b.orchestration_id IS NOT NULL AND b.orchestration_id = w.orchestration_id))
                       AND b.purpose IN ('PLAY_RESEARCH', 'GRUNT'))`;

async function referenceCount(): Promise<number> {
  const row = await getDb().get<{ n: number | string }>(REFERENCE_SQL, [new Date().toISOString()]);
  return Number(row?.n ?? 0);
}

/** Every statement the database layer is handed while `body` runs. */
async function statementsDuring(body: () => Promise<void>): Promise<string[]> {
  const db = getDb();
  const seen: string[] = [];
  const originals = { all: db.all, get: db.get, run: db.run };
  db.all = ((sql: string, params?: SqlParam[]) => { seen.push(sql); return originals.all.call(db, sql, params); }) as typeof db.all;
  db.get = ((sql: string, params?: SqlParam[]) => { seen.push(sql); return originals.get.call(db, sql, params); }) as typeof db.get;
  db.run = ((sql: string, params?: SqlParam[]) => { seen.push(sql); return originals.run.call(db, sql, params); }) as typeof db.run;
  try {
    await body();
  } finally {
    db.all = originals.all;
    db.get = originals.get;
    db.run = originals.run;
  }
  return seen;
}

interface PgPlanNode { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; Plans?: PgPlanNode[] }
function pgNodes(node: PgPlanNode): PgPlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(pgNodes)];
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
  it('reads in one statement per table, with the count the original query gives', async () => {
    const expected = await referenceCount();
    expect(expected).toBeGreaterThan(500);
    let n = -1;
    const started = performance.now();
    const statements = await statementsDuring(async () => {
      await readCapacity();
      n = await waitingNow({ includeImprovement: false });
    });
    const ms = performance.now() - started;
    console.log(`FREE_LANE row-path read: ${ms.toFixed(1)} ms over ${ITEMS} items / ${BINS} bins, count ${n}, ${statements.length} statements`);
    expect(n).toBe(expected);
    // No statement per queued item or per bin: the whole read is two statements, whatever the queue holds.
    expect(statements.filter((sql) => /FROM work_items/.test(sql))).toHaveLength(1);
    expect(statements.filter((sql) => /FROM free_lane_capacity/.test(sql))).toHaveLength(1);
    expect(statements).toHaveLength(2);
  });

  it.skipIf(POSTGRES)('probes bins by key for each queued item, never by a scan', async () => {
    const plan = await getDb().all<{ detail: string }>(`EXPLAIN QUERY PLAN ${REFERENCE_SQL}`, [new Date().toISOString()]);
    const lines = plan.map((row) => row.detail);
    const text = lines.join(' | ');
    expect(lines.some((l) => /^SEARCH w USING INDEX/.test(l))).toBe(true);
    expect(text).toMatch(/SEARCH b USING INDEX \S+ \(id=\?\)/);
    expect(text).toMatch(/SEARCH b USING INDEX idx_bins_orchestration \(orchestration_id=\?\)/);
    expect(text).not.toMatch(/SCAN b\b/);
    expect(text).not.toMatch(/SCAN w\b/);
  });

  it.skipIf(!POSTGRES)('reaches bins by key or in one pass on the backend production runs', async () => {
    await getDb().run('ANALYZE bins', []);
    await getDb().run('ANALYZE work_items', []);
    const rows = await getDb().all<{ 'QUERY PLAN': unknown }>(`EXPLAIN (FORMAT JSON) ${REFERENCE_SQL}`, [new Date().toISOString()]);
    const raw = rows[0]?.['QUERY PLAN'];
    const root = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Array<{ Plan: PgPlanNode }>;
    const nodes = pgNodes(root[0]!.Plan);
    const onBins = nodes.filter((node) => node['Relation Name'] === 'bins');
    expect(onBins.length).toBeGreaterThan(0);
    // Either bins is probed through a key (its primary key or idx_bins_orchestration), or it is read once into a
    // hash/merge semi-join. What may not happen is a sequential scan of bins repeated under a nested loop.
    const nestedLoopOverSeqScan = nodes.some((node) => node['Node Type'] === 'Nested Loop'
      && pgNodes(node).some((inner) => inner['Relation Name'] === 'bins' && inner['Node Type'] === 'Seq Scan'));
    expect(nestedLoopOverSeqScan).toBe(false);
    // A Bitmap Index Scan carries the index name and no relation, so read index names beneath each bins node too.
    const indexed = onBins.flatMap(pgNodes).filter((b) => b['Index Name']).map((b) => b['Index Name']!);
    const seqScanned = onBins.some((b) => b['Node Type'] === 'Seq Scan');
    expect(indexed.length > 0 || seqScanned).toBe(true);
    if (indexed.length > 0) {
      // A per-item probe must be keyed: purpose alone matches most of bins and is the scan the planner chose unanalyzed.
      expect(indexed.some((name) => /^(bins_pkey|idx_bins_orchestration|idx_bins_goal_packet_live)$/.test(name))).toBe(true);
    }
  });

  /*
   * The recorded failure class, reproduced: on Postgres the ROUTINES pool's executable count (idleCounts,
   * engineering/watchdog.ts) is one statement carrying the dispatcher's whole predicate — a dozen correlated
   * subplans over bins, bin_events, bin_dispatch, work_items and the goal links. Its estimated cost on a
   * production-sized queue is far above `jit_optimize_above_cost`, so the server JIT-compiles and optimizes every
   * expression in it (~290 functions) before reading a row. Measured on this seed (4,000 bins, 2,600 items) at
   * 905cee9 on Postgres 16 with its default settings, at a larger one (4,000 bins, 30,000 items, 100,000 bin
   * events): the statement took ~3,400 ms, of which JIT was ~3,260 ms ("Optimization 1852 ms, Emission 1366 ms"),
   * and ~104 ms with JIT off; brainUtilization end to end ~3,430 ms against ~159 ms. A per-read compile of seconds,
   * paid on every pools read and growing with the predicate rather than the rows, under a contended database
   * is the 20 s the operator measured. The plan the read's own connection would run is asserted to carry no JIT.
   */
  it.skipIf(!POSTGRES)('counts executable bins without compiling the statement on the backend production runs', async () => {
    await getDb().run('ANALYZE bins', []);
    await getDb().run('ANALYZE work_items', []);
    await getDb().run('ANALYZE bin_events', []);
    const jitAbove = Number((await getDb().get<{ jit_above_cost: string }>('SHOW jit_above_cost', []))?.jit_above_cost ?? 0);
    const db = getDb();
    const original = db.get;
    const plans: Array<{ cost: number; jit: boolean }> = [];
    // Explain the count where idleCounts issues it — the same async context, so the same connection and transaction,
    // and so whatever session settings that read runs under.
    db.get = (async (sql: string, params?: SqlParam[]) => {
      if (/^\s*SELECT COUNT\(\*\) AS n FROM bins WHERE/.test(sql) && /DISPATCH_UNROUTED/.test(sql)) {
        const rows = await original.call(db, `EXPLAIN (FORMAT JSON) ${sql}`, params) as Record<string, unknown> | undefined;
        const raw = rows?.['QUERY PLAN'];
        const root = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Array<{ Plan: { 'Total Cost': number }; JIT?: unknown }>;
        plans.push({ cost: root[0]!.Plan['Total Cost'], jit: root[0]!.JIT !== undefined });
      }
      return original.call(db, sql, params);
    }) as typeof db.get;
    let counts: Awaited<ReturnType<typeof idleCounts>>;
    const started = performance.now();
    try {
      counts = await idleCounts(new Date());
    } finally {
      db.get = original;
    }
    console.log(`idleCounts on Postgres: ${(performance.now() - started).toFixed(1)} ms, executable ${counts.executableWork}, plans ${JSON.stringify(plans)}, jit_above_cost ${jitAbove}`);
    expect(plans).toHaveLength(1);
    // The seed is in the regime the failure needs: the statement's estimated cost is past the JIT threshold.
    expect(plans[0]!.cost).toBeGreaterThan(jitAbove);
    expect(plans[0]!.jit).toBe(false);
    expect(counts.executableWork).toBeGreaterThan(0);
  }, 60_000);

  /*
   * The recorded failure is the whole pools read (operationsReport readPoolsLive -> utilizationWithin ->
   * brainUtilization), not only the free lane's query: idleCounts, the free lane, the research slots, the Factory
   * line and the execution lifecycle run one after another, then the failure-memory verify. Each is timed on the
   * same production-sized queue, and so is the end-to-end read, so a slow stage is named rather than guessed.
   */
  it('reads every pool, each stage and end to end, in statements that do not grow with the queue', async () => {
    // The stages import their owners lazily. A module's first load is paid once per process, not per read (vitest
    // transforms TypeScript on load, so it is far dearer here than in the image); it is logged, and loaded before
    // the reads so a first import is not counted against them.
    const t0 = performance.now();
    await Promise.all(['russell/loop.ts', 'failureMemory/guard.ts', 'improvement/activation.ts', 'dispatch/loop.ts', 'dispatch/router.ts']
      .map((m) => import(`../server/services/${m}`)));
    console.log(`pools read: lazy module load ${(performance.now() - t0).toFixed(1)} ms (once per process)`);
    const now = new Date();
    // Each stage is measured by its statements (deterministic) and its elapsed time (logged as a measurement, not
    // asserted: a stopwatch in a shared CI shard fails on load alone, M-RELEASE-CONTENTION). What makes a pools read
    // cost seconds as the queue grows is a statement per queued item or per bin, so that is what is asserted.
    const measured = async (label: string, fn: () => Promise<unknown>): Promise<number> => {
      const t = performance.now();
      const statements = await statementsDuring(async () => { await fn(); });
      const ms = performance.now() - t;
      console.log(`pools read stage ${label}: ${ms.toFixed(1)} ms, ${statements.length} statements`);
      return statements.length;
    };
    const readAll = async (tag: string): Promise<Record<string, number>> => ({
      idleCounts: await measured(`${tag} idleCounts`, () => idleCounts(now)),
      freeLane: await measured(`${tag} freeLane (readCapacity + waitingNow incl. improvement)`, async () => { await readCapacity(); await waitingNow(); }),
      researchSlots: await measured(`${tag} researchSlots`, () => researchSlotsFree(now)),
      factoryLine: await measured(`${tag} factoryLine`, () => readLine(now)),
      executionLifecycle: await measured(`${tag} executionLifecycle`, () => executionLifecycle(now, 0)),
      brainUtilization: await measured(`${tag} brainUtilization (end to end)`, () => brainUtilization(now)),
    });
    const before = await readAll(`${ITEMS} items:`);
    // A statement per item or per bin on this queue is thousands of statements; the whole read is a few dozen.
    for (const n of Object.values(before)) expect(n).toBeLessThan(ITEMS / 10);
    // Grow the queue and read again: a stage may differ by a few statements (a cache filled, a first-call write), but
    // one statement per added row would add GROW of them, so the growth must stay far below the rows added.
    const GROW = 500;
    await getDb().transaction(async () => {
      await clone('research_orchestrations', 'orc_seed_0', GROW, (i) => ({ id: `orc_grow_${i}` }));
      await clone('bins', 'bin_seed_0', GROW, (i) => ({ id: `bin_grow_${i}`, orchestration_id: `orc_grow_${i}` }));
      await clone('work_items', 'wi_seed_0', GROW, (i) => ({ id: `wi_grow_${i}`, orchestration_id: `orc_grow_${i}`, bin_id: null, idempotency_key: `grow-${i}` }));
    });
    const after = await readAll(`${ITEMS + GROW} items:`);
    for (const [stage, n] of Object.entries(after)) {
      expect({ stage, grew: n - before[stage]! < GROW / 10 }).toEqual({ stage, grew: true });
    }
  }, 60_000);
});
