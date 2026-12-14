/**
 * Read-only diagnosis readings, small enough to be carried to the running
 * machine with the command (`dispatch-diagnose.yml`), so they read production
 * before the commit that holds them is released.
 *
 *   node --import tsx scripts/diagnose-readings.ts fragment-failures|operator-runs
 *
 * Nothing here writes a row.
 */
import { closeDatabase, getDb, initDatabase } from '../server/db/database.ts';
import { DISPATCHABLE_SQL, FIREABLE_SQL, ownerDirectedGoalBinSql, purposeAdmitsSql, workReadySql } from '../server/repos/bins.ts';
import * as binsRepo from '../server/repos/bins.ts';
import { parseJson } from '../server/repos/util.ts';

async function fragmentFailures(): Promise<void> {
  /*
   * Why research fragments failed in the last 24 hours, grouped by what the
   * gate recorded (`block_cause`, then the first words of `blocked_reason`),
   * so a shared cause reads as one large group. The operations report counts
   * failures by `updated_at` and completions by `completed_at`, so it also
   * prints how many of the failures were *created* in the window — a sweep
   * that touches old blocked rows is not 45 new failures.
   *
   * Read-only. Prints no claim text and no conversation content.
   */
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const totals = await getDb().get<{ failed: number; failed_new: number; accepted: number; accepted_touched: number }>(
    `SELECT
       (SELECT COUNT(*) FROM research_fragments WHERE updated_at >= ? AND status IN ('REJECTED','BLOCKED')) AS failed,
       (SELECT COUNT(*) FROM research_fragments WHERE created_at >= ? AND status IN ('REJECTED','BLOCKED')) AS failed_new,
       (SELECT COUNT(*) FROM research_fragments WHERE completed_at >= ? AND status = 'ACCEPTED') AS accepted,
       (SELECT COUNT(*) FROM research_fragments WHERE updated_at >= ? AND status = 'ACCEPTED') AS accepted_touched`,
    [since, since, since, since],
  );
  console.log(`DIAGNOSE: fragment-failures since ${since}`);
  console.log(`  failed (updated in window) ${totals?.failed ?? 0}; of them created in window ${totals?.failed_new ?? 0}`);
  console.log(`  accepted (completed in window) ${totals?.accepted ?? 0}; accepted rows touched in window ${totals?.accepted_touched ?? 0}`);
  const rows = await getDb().all<{ status: string; cause: string | null; reason: string | null; n: number; last_at: string }>(
    `SELECT status AS status, block_cause AS cause, SUBSTR(COALESCE(blocked_reason, ''), 1, 160) AS reason,
            COUNT(*) AS n, MAX(updated_at) AS last_at
       FROM research_fragments
      WHERE updated_at >= ? AND status IN ('REJECTED','BLOCKED')
      GROUP BY status, block_cause, SUBSTR(COALESCE(blocked_reason, ''), 1, 160)
      ORDER BY n DESC
      LIMIT 40`,
    [since],
  );
  for (const row of rows) {
    console.log(`  ${String(row.n).padStart(4)}x ${row.status} ${row.cause ?? '(no cause)'}  last ${row.last_at}`);
    console.log(`         ${row.reason || '(no reason recorded)'}`);
  }
  const claims = await getDb().all<{ reason: string | null; n: number }>(
    `SELECT SUBSTR(COALESCE(c.rejection_reason, ''), 1, 120) AS reason, COUNT(*) AS n
       FROM research_claims c JOIN research_fragments f ON f.id = c.fragment_id
      WHERE f.updated_at >= ? AND f.status IN ('REJECTED','BLOCKED') AND c.accepted = 0
      GROUP BY SUBSTR(COALESCE(c.rejection_reason, ''), 1, 120)
      ORDER BY n DESC
      LIMIT 15`,
    [since],
  );
  if (claims.length > 0) console.log('  rejected claims inside those fragments, by reason:');
  for (const row of claims) console.log(`  ${String(row.n).padStart(5)}x ${row.reason || '(no reason recorded)'}`);
  const projects = await getDb().all<{ project_id: string; n: number }>(
    `SELECT project_id AS project_id, COUNT(*) AS n FROM research_fragments
      WHERE updated_at >= ? AND status IN ('REJECTED','BLOCKED') GROUP BY project_id ORDER BY n DESC LIMIT 10`,
    [since],
  );
  for (const row of projects) console.log(`  project ${row.project_id} ${row.n}`);
}

async function operatorRuns(): Promise<void> {
  /*
   * The operator's (Hermes's) last runs: how long each took, every tool it
   * called with whether the call succeeded and its error, and its own
   * summary — so "21 minutes and zero actions" is read from what it called
   * and what refused it. Then the operator's events of the last 24 hours by
   * kind. Read-only.
   */
  const runs = await getDb().all<{ id: string; state: string; model: string; started_at: string; finished_at: string | null; summary: string | null; tool_calls: string; error: string | null }>(
    'SELECT id, state, model, started_at, finished_at, summary, tool_calls, error FROM operator_runs ORDER BY started_at DESC LIMIT 4',
  );
  console.log(`DIAGNOSE: operator-runs ${runs.length}`);
  for (const run of runs) {
    const minutes = run.finished_at ? ((Date.parse(run.finished_at) - Date.parse(run.started_at)) / 60_000).toFixed(1) : 'running';
    console.log('');
    console.log(`RUN ${run.id} ${run.state} ${run.model} started ${run.started_at} minutes ${minutes}`);
    if (run.error) console.log(`  error: ${run.error.slice(0, 400)}`);
    let calls: { tool?: string; ok?: boolean; error?: string }[] = [];
    try {
      calls = JSON.parse(run.tool_calls) as typeof calls;
    } catch {
      calls = [];
    }
    const byTool = new Map<string, { ok: number; failed: number; errors: Set<string> }>();
    for (const call of calls) {
      const entry = byTool.get(call.tool ?? '?') ?? { ok: 0, failed: 0, errors: new Set<string>() };
      if (call.ok === false) entry.failed += 1;
      else entry.ok += 1;
      if (call.error) entry.errors.add(call.error.slice(0, 200));
      byTool.set(call.tool ?? '?', entry);
    }
    for (const [tool, entry] of byTool) {
      console.log(`  ${tool} ok ${entry.ok} failed ${entry.failed}`);
      for (const error of entry.errors) console.log(`    ! ${error}`);
    }
    console.log(`  summary: ${(run.summary ?? '(none)').replace(/\s+/g, ' ').slice(0, 2500)}`);
  }
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const events = await getDb().all<{ event_type: string; n: number }>(
    `SELECT event_type AS event_type, COUNT(*) AS n FROM project_events
      WHERE created_at >= ? AND event_type LIKE 'OPERATOR_%' GROUP BY event_type ORDER BY n DESC`,
    [since],
  );
  console.log('');
  for (const row of events) console.log(`  ${String(row.n).padStart(5)}x ${row.event_type}`);
  const refusals = await getDb().all<{ payload: string }>(
    `SELECT payload FROM project_events WHERE created_at >= ? AND event_type LIKE 'OPERATOR_DECISION%' ORDER BY created_at DESC LIMIT 6`,
    [since],
  );
  for (const row of refusals) console.log(`  decision: ${row.payload.replace(/\s+/g, ' ').slice(0, 600)}`);
}

/** Why one bin is or is not fired: each predicate the dispatcher composes, asked of it alone. */
async function binGates(binId: string): Promise<void> {
  if (!/^bin_[0-9a-f]+$/.test(binId)) throw new Error('a bin id is bin_ followed by hex');
  const now = new Date().toISOString();
  // Every `?` a composed predicate carries is bound to now, as the dispatcher binds them.
  const ask = async (label: string, sql: string): Promise<void> => {
    const params = Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => now);
    const row = await getDb().get<{ id: string }>(`SELECT id FROM bins WHERE id = ? AND ${sql}`, [binId, ...params] as never[]);
    console.log(`  ${row ? 'yes' : 'NO '} ${label}`);
  };
  const bin = await getDb().get<{ purpose: string | null; orchestration_id: string | null; factory_campaign_id: string | null; held_by_workstream_id: string | null; project_id: string; kind: string }>(
    'SELECT purpose, orchestration_id, factory_campaign_id, held_by_workstream_id, project_id, kind FROM bins WHERE id = ?',
    [binId],
  );
  console.log(`DIAGNOSE: bin-gates ${binId} ${JSON.stringify(bin ?? null)}`);
  if (!bin) return;
  await ask('purpose admits (brain-only mode and the owner-directed exception)', purposeAdmitsSql(''));
  await ask('linked to an owner-directed goal', ownerDirectedGoalBinSql(''));
  await ask('dispatchable (claimable state and attempts)', DISPATCHABLE_SQL);
  await ask('fireable now (no backoff)', FIREABLE_SQL);
  await ask('has work a worker can claim', workReadySql('bins.'));
  const items = await getDb().all<{ state: string; n: number }>(
    `SELECT state AS state, COUNT(*) AS n FROM work_items WHERE bin_id = ? OR (bin_id IS NULL AND orchestration_id = ?) GROUP BY state`,
    [binId, bin.orchestration_id ?? '-'],
  );
  console.log(`  work items: ${items.map((one) => `${one.state} ${one.n}`).join(', ') || 'none'}`);
  const detail = await getDb().all<{ id: string; work_type: string; state: string; worker_id: string | null; attempt_count: number; failure_category: string | null; result_summary: string | null; updated_at: string }>(
    `SELECT id, work_type, state, worker_id, attempt_count, failure_category, result_summary, updated_at FROM work_items
      WHERE bin_id = ? OR (bin_id IS NULL AND orchestration_id = ?) ORDER BY updated_at DESC LIMIT 5`,
    [binId, bin.orchestration_id ?? '-'],
  );
  for (const one of detail) {
    console.log(`    ${one.id} ${one.work_type} ${one.state} worker=${one.worker_id ?? '-'} attempts=${one.attempt_count} ${one.updated_at} ${one.failure_category ?? ''} ${(one.result_summary ?? '').replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  // The stranded-pin query reconcile runs (present only once that release is live).
  const stranded = (binsRepo as Record<string, unknown>)['strandedPinnedBins'];
  if (typeof stranded === 'function') {
    const rows = await (stranded as (before: string) => Promise<unknown[]>)(new Date(Date.now() - 6 * 3_600_000).toISOString());
    console.log(`  stranded pins now: ${JSON.stringify(rows).slice(0, 600)}`);
  } else console.log('  stranded pins: strandedPinnedBins not in the running image');
  const pin = await getDb().get<{ pinned_routine_id: string | null; created_at: string }>('SELECT pinned_routine_id, created_at FROM bins WHERE id = ?', [binId]);
  console.log(`  pin: ${pin?.pinned_routine_id ?? '-'} created ${pin?.created_at ?? '-'}`);
  if (pin?.pinned_routine_id) {
    const routine = await getDb().get<{ name: string; state: string; account_id: string; account_state: string | null }>(
      `SELECT r.name, r.state, r.account_id, a.state AS account_state FROM fleet_routines r LEFT JOIN fleet_accounts a ON a.id = r.account_id WHERE r.id = ?`,
      [pin.pinned_routine_id],
    );
    console.log(`  pinned routine: ${JSON.stringify(routine ?? null)}`);
  }
  const recent = await getDb().all<{ event_type: string; at: string; outcome: string | null; reason: string | null }>(
    `SELECT event_type, at, outcome, reason FROM bin_events WHERE bin_id = ? ORDER BY at DESC LIMIT 6`,
    [binId],
  );
  for (const one of recent) console.log(`    event ${one.at} ${one.event_type} ${one.outcome ?? ''} ${(one.reason ?? '').slice(0, 160)}`);
  const links = await getDb().all<{ workstream_id: string; kind: string; relation: string }>(
    `SELECT workstream_id, kind, relation FROM workstream_links WHERE superseded_at IS NULL AND (ref IN (?, ?, ?)
       OR ref IN (SELECT candidate_id FROM russell_missions WHERE candidate_id IS NOT NULL AND (bin_id = ? OR orchestration_id = ?))
       OR ref IN (SELECT id FROM russell_missions WHERE bin_id = ? OR orchestration_id = ?))`,
    [binId, bin.orchestration_id ?? '-', bin.factory_campaign_id ?? '-', binId, bin.orchestration_id ?? '-', binId, bin.orchestration_id ?? '-'],
  );
  console.log(`  direct links: ${links.map((one) => `${one.workstream_id} ${one.kind} ${one.relation}`).join('; ') || 'none'}`);
  const missions = await getDb().all<{ id: string; state: string }>(
    'SELECT id, state FROM russell_missions WHERE bin_id = ? OR (orchestration_id IS NOT NULL AND orchestration_id = ?)',
    [binId, bin.orchestration_id ?? '-'],
  );
  const packet = await getDb().get<{ status: string }>('SELECT status FROM research_orchestrations WHERE id = ?', [bin.orchestration_id ?? '-']);
  console.log(`  packet: ${bin.orchestration_id ?? '-'} ${packet?.status ?? '(none)'}`);
  console.log(`  missions: ${missions.map((one) => `${one.id} ${one.state}`).join(', ') || 'none'}`);
}

/** Free-lane outcomes by work type and model over 24 h, from FREE_LANE_ITEM events. */
async function freeLaneYield(): Promise<void> {
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const rows = await getDb().all<{ workload_class: string | null; outcome: string | null; reason: string | null }>(
    `SELECT workload_class, outcome, reason FROM bin_events WHERE event_type = 'FREE_LANE_ITEM' AND at >= ? LIMIT 20000`,
    [since],
  );
  const counts = new Map<string, number>();
  for (const row of rows) {
    const model = (row.reason ?? '').replace(/^model\s+/, '').split(':')[0]?.trim() ?? '';
    const key = `${row.workload_class ?? '-'} ${row.outcome ?? '-'} ${model}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  console.log(`DIAGNOSE: free-lane-yield since ${since} (${rows.length} events)`);
  for (const [key, n] of [...counts].sort((x, y) => x[0].localeCompare(y[0]))) console.log(`  ${String(n).padStart(5)}x ${key}`);
}

/**
 * Why the free lane's slot targets moved over the last 24 h (read-only): every
 * `FREE_LANE_CAPACITY` change per hour and model, its reason reduced to the
 * controller's own cause (the text before any detail), and what tripped a
 * database shrink (`measures.db` with the pool reading beside it); then the
 * items the lane accepted per hour, so a shrink can be read against what it cost.
 */
async function laneCapacity(): Promise<void> {
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const rows = await getDb().all<{ at: string; workload_class: string | null; outcome: string | null; reason: string | null; measures: string | null }>(
    `SELECT at, workload_class, outcome, reason, measures FROM bin_events WHERE event_type = 'FREE_LANE_CAPACITY' AND at >= ? ORDER BY at LIMIT 20000`,
    [since],
  );
  const cause = (reason: string | null): string =>
    (reason ?? '')
      .replace(/^\d+ -> \d+: /, '')
      .replace(/\d+(\.\d+)?/g, '#')
      .split(/[;(]/)[0]!
      .trim()
      .slice(0, 70);
  const byCause = new Map<string, number>();
  const byHour = new Map<string, number>();
  for (const row of rows) {
    const key = `${(row.workload_class ?? '-').slice(0, 28).padEnd(28)} ${(row.outcome ?? '-').padEnd(6)} ${cause(row.reason)}`;
    byCause.set(key, (byCause.get(key) ?? 0) + 1);
    if (row.outcome === 'SHRINK') {
      const hour = `${row.at.slice(0, 13)} ${cause(row.reason)}`;
      byHour.set(hour, (byHour.get(hour) ?? 0) + 1);
    }
  }
  console.log(`DIAGNOSE: lane-capacity since ${since} (${rows.length} target changes)`);
  for (const [key, n] of [...byCause].sort((x, y) => y[1] - x[1])) console.log(`  ${String(n).padStart(5)}x ${key}`);
  console.log('DIAGNOSE: lane-capacity shrinks per hour');
  for (const [key, n] of [...byHour].sort((x, y) => x[0].localeCompare(y[0]))) console.log(`  ${String(n).padStart(5)}x ${key}`);
  const accepted = await getDb().all<{ hour: string; outcome: string | null; n: number | string }>(
    `SELECT SUBSTR(at, 1, 13) AS hour, outcome, COUNT(*) AS n FROM bin_events
      WHERE event_type = 'FREE_LANE_ITEM' AND at >= ? GROUP BY SUBSTR(at, 1, 13), outcome ORDER BY hour`,
    [since],
  );
  const databaseShrinks = rows.filter((row) => row.outcome === 'SHRINK' && cause(row.reason) === 'Brain database saturated');
  const sampled = databaseShrinks.flatMap((row) => {
    const sample = parseJson<{ databaseSample?: unknown }>(row.measures, {}).databaseSample;
    return sample && typeof sample === 'object' ? [{ row, sample }] : [];
  });
  console.log(`DIAGNOSE: database shrink samples ${sampled.length}/${databaseShrinks.length}`);
  for (const { row, sample } of sampled.slice(-8)) {
    console.log(`  ${row.at} ${row.workload_class} ${JSON.stringify(sample)}`);
  }
  console.log('DIAGNOSE: lane-capacity items per hour by outcome');
  for (const row of accepted) console.log(`  ${row.hour} ${String(row.outcome ?? '-').padEnd(12)} ${Number(row.n)}`);
  const restarts = await getDb().all<{ ended_at: string }>(
    "SELECT ended_at FROM infra_incidents WHERE kind = 'PROCESS_RESTART' AND ended_at >= ? ORDER BY ended_at",
    [since],
  );
  console.log(`DIAGNOSE: lane-capacity process restarts ${restarts.length}: ${restarts.map((r) => r.ended_at.slice(11, 16)).join(' ')}`);
  // The lane's "database saturated" reads any infrastructure failure felt in the last minute,
  // whatever its surface: these are the minutes and the surfaces that could have tripped it.
  const incidents = await getDb().all<{ kind: string; surface: string; minutes: number | string; occurrences: number | string }>(
    `SELECT kind, surface, COUNT(*) AS minutes, SUM(occurrences) AS occurrences FROM infra_incidents
      WHERE started_at >= ? AND kind <> 'PROCESS_RESTART' GROUP BY kind, surface ORDER BY COUNT(*) DESC LIMIT 40`,
    [since],
  );
  console.log('DIAGNOSE: lane-capacity infra incidents (minutes with one, occurrences) by kind and surface');
  for (const row of incidents) console.log(`  ${String(Number(row.minutes)).padStart(5)} min ${String(Number(row.occurrences)).padStart(6)}x ${row.kind} ${row.surface}`);
}

/**
 * Who answered the GPU slot, per UTC day over the last 16 days: `FREE_LANE_ITEM`
 * rows on a `runpod/` slot split by whether `measures.servedBy` was recorded and
 * what it names, beside the pod's own `RUNPOD_POD` samples (running, and whether
 * vLLM answered its readiness probe). Read-only.
 */
async function gpuAnswers(): Promise<void> {
  const since = new Date(Date.now() - 16 * 86_400_000).toISOString();
  const parse = (raw: unknown): Record<string, unknown> => {
    try {
      return ((typeof raw === 'string' ? JSON.parse(raw) : raw) ?? {}) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  const items = await getDb().all<{ at: string; outcome: string | null; reason: string | null; measures: string | null }>(
    `SELECT at, outcome, reason, measures FROM bin_events
      WHERE event_type = 'FREE_LANE_ITEM' AND at >= ? AND (reason LIKE 'model runpod/%' OR measures LIKE '%runpod/%')`,
    [since],
  );
  const byItem = new Map<string, number>();
  let firstServedBy: string | null = null;
  for (const row of items) {
    const served = parse(row.measures)['servedBy'];
    const who = !Array.isArray(served) ? 'no-servedBy' : served.some((m) => String(m).startsWith('runpod/')) ? 'servedBy-gpu' : 'servedBy-fallback';
    if (who !== 'no-servedBy' && (firstServedBy === null || row.at < firstServedBy)) firstServedBy = row.at;
    const slot = (row.reason ?? '').replace(/^model\s+/, '').split(':')[0]?.trim() ?? '';
    bump(byItem, `${row.at.slice(0, 10)} ${slot} ${who} ${row.outcome ?? '-'}`);
  }
  console.log(`DIAGNOSE: gpu-answers items since ${since} (${items.length} GPU-slot items; first servedBy at ${firstServedBy ?? 'never'})`);
  for (const [key, n] of [...byItem].sort((x, y) => x[0].localeCompare(y[0]))) console.log(`  ${String(n).padStart(5)}x ${key}`);

  // The GPU's own call window (runpodCallWindow: ok is a call the GPU itself answered), as the
  // capacity controller recorded it on each decision for the GPU slot (gpuWindow, 3-minute window).
  const caps = await getDb().all<{ at: string; measures: string | null }>(
    `SELECT at, measures FROM bin_events WHERE event_type = 'FREE_LANE_CAPACITY' AND workload_class LIKE 'runpod/%' AND at >= ?`,
    [since],
  );
  const capDay = new Map<string, { rows: number; withOk: number; maxOk: number; sumOk: number; sumFailed: number }>();
  for (const row of caps) {
    const m = parse(row.measures);
    const ok = Number(m['ok'] ?? 0) || 0;
    const failed = Number(m['transient'] ?? 0) || 0;
    const d = capDay.get(row.at.slice(0, 10)) ?? { rows: 0, withOk: 0, maxOk: 0, sumOk: 0, sumFailed: 0 };
    d.rows += 1;
    if (ok > 0) d.withOk += 1;
    d.maxOk = Math.max(d.maxOk, ok);
    d.sumOk += ok;
    d.sumFailed += failed;
    capDay.set(row.at.slice(0, 10), d);
  }
  console.log('DIAGNOSE: gpu-answers capacity decisions on the GPU slot by day (ok = calls answered in the 3 min before)');
  for (const [day, d] of [...capDay].sort((x, y) => x[0].localeCompare(y[0]))) {
    console.log(`  ${day} decisions ${d.rows} · with ok>0 ${d.withOk} · max ok ${d.maxOk} · mean ok ${(d.sumOk / d.rows).toFixed(1)} · mean failed ${(d.sumFailed / d.rows).toFixed(1)}`);
  }

  const pod = await getDb().all<{ at: string; outcome: string | null; measures: string | null }>(
    `SELECT at, outcome, measures FROM bin_events WHERE event_type = 'RUNPOD_POD' AND at >= ? ORDER BY at`,
    [since],
  );
  const podCounts = new Map<string, number>();
  for (const row of pod) {
    bump(podCounts, `${row.at.slice(0, 10)} ${row.outcome ?? '-'}${row.outcome?.startsWith('SAMPLE_') ? ` ready=${String(parse(row.measures)['ready'])}` : ''}`);
  }
  console.log('DIAGNOSE: gpu-answers RUNPOD_POD rows by day');
  for (const [key, n] of [...podCounts].sort((x, y) => x[0].localeCompare(y[0]))) console.log(`  ${String(n).padStart(5)}x ${key}`);

  // The same attribution as `gpuCapacity.ts` `servingAt`, written out here because this
  // reading runs against the released code: a row with no servedBy is the GPU's when the
  // latest pod sample within two periods said RUNNING and ready.
  const points = pod
    .filter((r) => r.outcome?.startsWith('SAMPLE_'))
    .map((r) => ({ t: Date.parse(r.at), serving: r.outcome === 'SAMPLE_RUNNING' && parse(r.measures)['ready'] === true }));
  const servingAt = (at: string): boolean => {
    const t = Date.parse(at);
    let latest: { t: number; serving: boolean } | null = null;
    for (const p of points) if (p.t <= t && (!latest || p.t > latest.t)) latest = p;
    return !!latest && latest.serving && t - latest.t <= 10 * 60_000;
  };
  const attributed = new Map<string, number>();
  let gpuItems = 0;
  let gpuSubmitted = 0;
  for (const row of items) {
    if (Array.isArray(parse(row.measures)['servedBy']) || row.at >= '2026-11-20T21:13:15.213Z') continue;
    if (!(row.reason ?? '').startsWith('model runpod/')) continue;
    const gpu = servingAt(row.at);
    // The throughput line reads the same 14 days runpod-report's GPU CAPACITY reads.
    if (gpu && Date.parse(row.at) >= Date.now() - 14 * 86_400_000) {
      gpuItems += 1;
      if (row.outcome === 'SUBMITTED') gpuSubmitted += 1;
    }
    bump(attributed, `${row.at.slice(0, 10)} ${gpu ? 'pod-serving' : 'pod-not-serving'} ${row.outcome ?? '-'}`);
  }
  const since14 = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const runningH = pod.filter((r) => r.outcome === 'SAMPLE_RUNNING' && r.at >= since14).length * 5 / 60;
  const servingH = points.filter((p) => p.serving && p.t >= Date.parse(since14)).length * 5 / 60;
  console.log(`DIAGNOSE: gpu-answers rows without servedBy, by the pod's serving state (running ${runningH.toFixed(1)} h, serving ${servingH.toFixed(1)} h)`);
  for (const [key, n] of [...attributed].sort((x, y) => x[0].localeCompare(y[0]))) console.log(`  ${String(n).padStart(5)}x ${key}`);
  console.log(`GPU_INFERRED items ${gpuItems} submitted ${gpuSubmitted} per_running_h ${(gpuItems / runningH).toFixed(1)} submitted_per_running_h ${(gpuSubmitted / runningH).toFixed(1)} submitted_per_serving_h ${(gpuSubmitted / servingH).toFixed(1)}`);

  const reasons = await getDb().all<{ day: string; reason: string | null; n: number | string }>(
    `SELECT SUBSTR(at, 1, 10) AS day, SUBSTR(reason, 1, 110) AS reason, COUNT(*) AS n FROM bin_events
      WHERE event_type = 'FREE_LANE_ITEM' AND at >= ? AND reason LIKE 'model runpod/%:%'
      GROUP BY SUBSTR(at, 1, 10), SUBSTR(reason, 1, 110) ORDER BY day, n DESC`,
    [since],
  );
  console.log('DIAGNOSE: gpu-answers top failure reasons on the GPU slot, per day');
  const shown = new Map<string, number>();
  for (const r of reasons) {
    if ((shown.get(r.day) ?? 0) >= 3) continue;
    bump(shown, r.day);
    console.log(`  ${r.day} ${String(Number(r.n)).padStart(5)}x ${r.reason}`);
  }
}

/**
 * How long the dispatcher's and the capacity reader's statements take on the
 * running database, part by part (§88: measured, not read from code). Each is
 * bounded by the session's own statement timeout; a timeout is printed as one.
 */
async function queryTimes(): Promise<void> {
  const now = new Date().toISOString();
  const bind = (sql: string): string[] => Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => now);
  const time = async (label: string, sql: string, params?: unknown[]): Promise<void> => {
    const started = Date.now();
    try {
      const rows = await getDb().all<Record<string, unknown>>(sql, (params ?? bind(sql)) as never[]);
      const first = rows[0] ? JSON.stringify(rows[0]).slice(0, 160) : '(no rows)';
      console.log(`  ${String(Date.now() - started).padStart(7)} ms  ${label}  ${rows.length} row(s) ${first}`);
    } catch (error) {
      console.log(`  ${String(Date.now() - started).padStart(7)} ms  ${label}  FAILED ${String((error as Error).message ?? error).slice(0, 160)}`);
    }
  };
  console.log(`DIAGNOSE: query-times at ${now}`);
  await time('bins by state', 'SELECT state, COUNT(*) AS n FROM bins GROUP BY state ORDER BY state', []);
  await time('russell_missions rows', 'SELECT COUNT(*) AS n FROM russell_missions', []);
  await time('workstream_links rows', 'SELECT COUNT(*) AS n FROM workstream_links', []);
  await time('work_items rows', 'SELECT COUNT(*) AS n FROM work_items', []);
  await time('brain_only_mode', "SELECT name, enabled FROM brain_switches WHERE name = 'brain_only_mode'", []);
  const claimable = "(bins.state = 'READY' OR (bins.state = 'LEASED' AND bins.lease_expires_at <= ?))";
  await time('claimable bins (state only)', `SELECT COUNT(*) AS n FROM bins WHERE ${claimable}`);
  await time('  + purposeAdmitsSql', `SELECT COUNT(*) AS n FROM bins WHERE ${claimable} AND ${purposeAdmitsSql('bins.')}`);
  await time('  + ownerDirectedGoalBinSql', `SELECT COUNT(*) AS n FROM bins WHERE ${claimable} AND ${ownerDirectedGoalBinSql('bins.')}`);
  await time('  + workReadySql', `SELECT COUNT(*) AS n FROM bins WHERE ${claimable} AND ${workReadySql('bins.')}`);
  await time('DISPATCHABLE_SQL', `SELECT COUNT(*) AS n FROM bins WHERE ${DISPATCHABLE_SQL}`);
  await time(
    'listDispatchableBinHeads statement',
    `SELECT id FROM bins WHERE ${DISPATCHABLE_SQL} AND ${FIREABLE_SQL} AND ${workReadySql('bins.')} ORDER BY priority DESC, created_at, rowid LIMIT 200`,
  );
  console.log('  EXPLAIN listDispatchableBinHeads:');
  const plan = await getDb()
    .all<Record<string, string>>(
      `EXPLAIN SELECT id FROM bins WHERE ${DISPATCHABLE_SQL} AND ${FIREABLE_SQL} AND ${workReadySql('bins.')} ORDER BY priority DESC, created_at, rowid LIMIT 200`,
      bind(`${DISPATCHABLE_SQL} ${FIREABLE_SQL} ${workReadySql('bins.')}`) as never[],
    )
    .catch(() => []);
  for (const row of plan) console.log(`    ${Object.values(row)[0]}`);
  // The capacity reader's pools, one at a time, as `brain_operator_capacity` reads them.
  const watchdog = await import('../server/services/engineering/watchdog.ts');
  const step = async (label: string, run: () => Promise<unknown>): Promise<void> => {
    const started = Date.now();
    try {
      const value = await run();
      console.log(`  ${String(Date.now() - started).padStart(7)} ms  ${label}  ${JSON.stringify(value).slice(0, 300)}`);
    } catch (error) {
      console.log(`  ${String(Date.now() - started).padStart(7)} ms  ${label}  FAILED ${String((error as Error).message ?? error).slice(0, 200)}`);
    }
  };
  await step('idleCounts (ROUTINES pool)', () => watchdog.idleCounts());
  {
    const russell = await import('../server/services/russell/loop.ts');
    await step('  launchableByProject', async () => (await russell.launchableByProject()).length);
    await step('  nextLaunchable(20)', async () => (await russell.nextLaunchable(20)).length);
    await time('  candidates QUEUED', "SELECT COUNT(*) AS n FROM russell_candidates WHERE state = 'QUEUED'", []);
    await time('  candidates QUEUED with a missionSpec', "SELECT COUNT(*) AS n FROM russell_candidates c WHERE c.state = 'QUEUED' AND c.project_id IS NOT NULL AND c.judgment LIKE '%\"missionSpec\"%'", []);
  }
  await step('researchSlotsFree (RESEARCH_SLOTS pool)', () => watchdog.researchSlotsFree());
  await step('brainUtilization (every pool)', () => watchdog.brainUtilization());
  /*
   * The work queue's claim scan, part by part. Production 2026-12-04 (liveness, a 67-minute process): 29,385 claim
   * scans, 5,381 s of response and 2,505 s of pool wait, the costliest statement in the process by far.
   */
  {
    const { CLAIMABLE_SQL } = await import('../server/repos/workQueue.ts');
    const { liveGoalPacketIdsSql, liveGoalWorkItemSql } = await import('../server/services/goals/goalWork.ts');
    await time('claim: live goal packets', `SELECT COUNT(*) AS n FROM (${liveGoalPacketIdsSql()}) p`, []);
    await time('claim: claimable work items', `SELECT COUNT(*) AS n FROM work_items WHERE ${CLAIMABLE_SQL}`);
    await time('claim: claimable by project (top 5)', `SELECT project_id, COUNT(*) AS n FROM work_items WHERE ${CLAIMABLE_SQL} GROUP BY project_id ORDER BY n DESC LIMIT 5`);
    const scan = `SELECT * FROM (
         SELECT work_items.*, CASE WHEN ${liveGoalWorkItemSql()} THEN 0 ELSE 1 END AS claim_tier,
                ROW_NUMBER() OVER (PARTITION BY project_id, priority ORDER BY available_at, created_at, id) AS project_turn
           FROM work_items WHERE ${CLAIMABLE_SQL}
       ) turns ORDER BY priority DESC, claim_tier, project_turn, available_at, created_at, id LIMIT 8`;
    const plain = `SELECT * FROM (
         SELECT work_items.*, 1 AS claim_tier,
                ROW_NUMBER() OVER (PARTITION BY project_id, priority ORDER BY available_at, created_at, id) AS project_turn
           FROM work_items WHERE ${CLAIMABLE_SQL}
       ) turns ORDER BY priority DESC, claim_tier, project_turn, available_at, created_at, id LIMIT 8`;
    await time('claim: scan, every project (as claimWork, no project filter)', scan);
    await time('claim: same scan without the live-goal tier', plain);
    console.log('  EXPLAIN ANALYZE claim scan:');
    const analyzed = await getDb()
      .all<Record<string, string>>(`EXPLAIN ANALYZE ${scan}`, bind(scan) as never[])
      .catch((error: unknown) => [{ plan: `unavailable: ${String((error as Error).message ?? error).slice(0, 160)}` }]);
    for (const row of analyzed.slice(0, 40)) console.log(`    ${Object.values(row)[0]}`);
  }
}

/** Every process restart in the last 72 h (`infra_incidents` PROCESS_RESTART), and how long each process lived. */
async function restarts(): Promise<void> {
  const since = new Date(Date.now() - 72 * 3_600_000).toISOString();
  const rows = await getDb().all<{ started_at: string; ended_at: string }>(
    "SELECT started_at, ended_at FROM infra_incidents WHERE kind = 'PROCESS_RESTART' AND ended_at >= ? ORDER BY ended_at",
    [since],
  );
  console.log(`DIAGNOSE: restarts since ${since}: ${rows.length}`);
  let previousListen: string | null = null;
  for (const row of rows) {
    const lived = previousListen ? Math.round((Date.parse(row.started_at) - Date.parse(previousListen)) / 60_000) : null;
    console.log(`  down ${row.started_at} -> up ${row.ended_at}  previous process lived ${lived === null ? '?' : `${lived} min`}`);
    previousListen = row.ended_at;
  }
  const kinds = await getDb().all<{ kind: string; n: number | string }>(
    'SELECT kind, COUNT(*) AS n FROM infra_incidents WHERE ended_at >= ? GROUP BY kind ORDER BY kind',
    [since],
  );
  console.log(`  incidents by kind: ${kinds.map((one) => `${one.kind} ${one.n}`).join(', ')}`);
}

/**
 * The last readings each recent process wrote into `runtime_liveness` (every
 * thirty seconds), so a process that died is read at its last half-minute:
 * its heap, its pools, its costliest statements and longest connection holds.
 */
async function liveness(): Promise<void> {
  const rows = await getDb().all<{ instance_id: string; started_at: string; alive_at: string; readings: string | null }>(
    'SELECT instance_id, started_at, alive_at, readings FROM runtime_liveness ORDER BY alive_at DESC LIMIT 6',
    [],
  );
  console.log(`DIAGNOSE: liveness ${rows.length} process(es)`);
  const newest = rows[0];
  let latestTurns: unknown[] | null = null;
  for (const row of rows) {
    const lived = Math.round((Date.parse(row.alive_at) - Date.parse(row.started_at)) / 60_000);
    console.log(`  ${row.instance_id} started ${row.started_at} last alive ${row.alive_at} (${lived} min)`);
    let readings: Record<string, unknown> = {};
    try {
      readings = JSON.parse(row.readings ?? '{}') as Record<string, unknown>;
    } catch {
      console.log('    readings unreadable');
    }
    for (const key of ['memory', 'pools', 'checkouts', 'infraFailures', 'databaseFailures', 'eventLoop', 'stalls', 'pressure', 'statements', 'holds', 'standingVerification']) {
      if (readings[key] !== undefined) console.log(`    ${key}: ${JSON.stringify(readings[key]).slice(0, 1500)}`);
    }
    // The native writer bounds this list. Print complete individual records so
    // a later verifier in the list still has its exact ID and refusal visible.
    if (Array.isArray(readings['standingVerifierAdmission'])) {
      for (const witness of readings['standingVerifierAdmission']) {
        console.log(`    standingVerifierAdmission: ${JSON.stringify(witness)}`);
      }
    }
    if (row === newest && Array.isArray(readings['standingVerifierTurns'])) {
      latestTurns = readings['standingVerifierTurns'];
    }
    // Print only the bounded scheduler marker carried with planner liveness.
    const russell = (readings['goalPlanning'] as { russell?: unknown } | null | undefined)?.russell;
    if (russell !== undefined) console.log(`    russell: ${JSON.stringify(russell).slice(0, 400)}`);
  }
  // Keep the current pre-offer evidence within the workflow's tail even when
  // older processes have full admission lists. Zero turns is a valid reading.
  if (newest && latestTurns) {
    console.log(`  standingVerifierTurns: ${newest.instance_id} last alive ${newest.alive_at} (${latestTurns.length} role reading(s))`);
    for (const turn of latestTurns) console.log(`    standingVerifierTurn: ${JSON.stringify(turn)}`);
  }
}

/**
 * Where a process's heap could come from (read-only): the statements that return
 * the most rows per call (pg_stat_statements), and the largest relations.
 */
async function heapSources(): Promise<void> {
  console.log('DIAGNOSE: heap-sources');
  const show = async (label: string, sql: string): Promise<void> => {
    const started = Date.now();
    try {
      const rows = await getDb().all<Record<string, unknown>>(sql);
      console.log(`  ${label} (${Date.now() - started} ms)`);
      for (const row of rows) console.log(`    ${JSON.stringify(row).slice(0, 900)}`);
    } catch (error) {
      console.log(`  ${label} FAILED ${String((error as Error).message ?? error).slice(0, 200)}`);
    }
  };
  const where = await getDb()
    .get<{ schema: string | null }>(
      `SELECT n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_stat_statements'`,
    )
    .catch(() => null);
  const schema = where?.schema ?? null;
  if (schema) {
    await show('statements window', `SELECT stats_reset::text AS stats_reset FROM ${schema}.pg_stat_statements_info`);
    const dbFilter = `dbid = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    await show(
      'most rows per call (calls >= 2)',
      `SELECT calls, rows, (rows / NULLIF(calls, 0))::bigint AS rows_per_call, round(mean_exec_time::numeric, 1) AS mean_ms,
              SUBSTR(query, 1, 700) AS query
         FROM ${schema}.pg_stat_statements WHERE ${dbFilter} AND calls >= 2
        ORDER BY rows / NULLIF(calls, 0) DESC NULLS LAST LIMIT 25`,
    );
    await show(
      'most rows in total',
      `SELECT calls, rows, (rows / NULLIF(calls, 0))::bigint AS rows_per_call, round(mean_exec_time::numeric, 1) AS mean_ms,
              SUBSTR(query, 1, 500) AS query
         FROM ${schema}.pg_stat_statements WHERE ${dbFilter}
        ORDER BY rows DESC LIMIT 20`,
    );
    /*
     * The counters above are cumulative since the last reset, so what the
     * running process reads now is the difference over a window: snapshot,
     * watch the newest process's heap each minute, snapshot again.
     */
    const windowMin = Number(process.env['DIAG_WINDOW_MIN'] ?? '8');
    type Snap = Map<string, { calls: number; rows: number; total: number; blocks: number }>;
    const snap = async (): Promise<Snap> => {
      const rows = await getDb().all<{ queryid: string; calls: number | string; rows: number | string; total: number | string; blocks: number | string }>(
        `SELECT queryid::text AS queryid, calls, rows, total_exec_time AS total, shared_blks_hit + shared_blks_read AS blocks
           FROM ${schema}.pg_stat_statements(false) WHERE ${dbFilter}`,
      );
      return new Map(rows.map((r) => [r.queryid, { calls: Number(r.calls), rows: Number(r.rows), total: Number(r.total), blocks: Number(r.blocks) }]));
    };
    const before = await snap();
    const startedAt = Date.now();
    while (Date.now() - startedAt < windowMin * 60_000) {
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      const live = await getDb().get<{ instance_id: string; started_at: string; readings: string | null }>(
        'SELECT instance_id, started_at, readings FROM runtime_liveness ORDER BY alive_at DESC LIMIT 1',
      );
      let memory: unknown = null;
      try {
        memory = (JSON.parse(live?.readings ?? '{}') as Record<string, unknown>)['memory'];
      } catch {
        /* unreadable */
      }
      console.log(`  ${new Date().toISOString()} ${live?.instance_id} (started ${live?.started_at}) ${JSON.stringify(memory)}`);
    }
    const after = await snap();
    const diff = [...after]
      .map(([id, a]) => {
        const b = before.get(id) ?? { calls: 0, rows: 0, total: 0, blocks: 0 };
        return { id, calls: a.calls - b.calls, rows: a.rows - b.rows, ms: Math.round(a.total - b.total), mb: ((a.blocks - b.blocks) * 8) / 1024 };
      })
      .filter((d) => d.calls > 0);
    const texts = new Map<string, string>();
    for (let i = 0; i < diff.length; i += 200) {
      const ids = diff.slice(i, i + 200).map((d) => d.id);
      const rows = await getDb().all<{ queryid: string; query: string }>(
        `SELECT queryid::text AS queryid, SUBSTR(query, 1, 300) AS query FROM ${schema}.pg_stat_statements WHERE ${dbFilter} AND queryid::text IN (${ids.map(() => '?').join(', ')})`,
        ids,
      );
      for (const r of rows) texts.set(r.queryid, r.query.replace(/\s+/g, ' '));
    }
    const line = (d: (typeof diff)[number]) =>
      `    rows ${d.rows} calls ${d.calls} per_call ${Math.round(d.rows / d.calls)} blocksMB ${d.mb.toFixed(0)} ms ${d.ms} :: ${texts.get(d.id) ?? '?'}`;
    console.log(`  rows returned in the last ${windowMin} min, by statement`);
    for (const d of [...diff].sort((x, y) => y.rows - x.rows).slice(0, 25)) console.log(line(d));
    console.log(`  blocks touched (8 kB) in the last ${windowMin} min, by statement`);
    for (const d of [...diff].sort((x, y) => y.mb - x.mb).slice(0, 25)) console.log(line(d));
    console.log('  every statement on research_runs that returns its text columns');
    for (const d of diff.filter((x) => /FROM research_runs/i.test(texts.get(x.id) ?? '') && /SELECT \*|prompt/i.test(texts.get(x.id) ?? ''))) console.log(line(d));
  } else {
    console.log('  pg_stat_statements is not installed');
  }
  await show(
    'largest relations (MB, ~rows)',
    `SELECT c.relname AS name, (pg_total_relation_size(c.oid) / 1048576)::int AS mb, c.reltuples::bigint AS rows
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 30`,
  );
}

/**
 * Which allocation sites the running server's heap is made of: the server's
 * inspector is opened (SIGUSR1, loopback only), V8's sampling heap profiler
 * runs for a window, and the samples still alive at its end are summed by the
 * site that allocated them. The inspector is closed again afterwards. Writes
 * no row.
 */
async function heapProfile(): Promise<void> {
  const { readdirSync, readFileSync } = await import('node:fs');
  let pid = 0;
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const cmd = readFileSync(`/proc/${entry}/cmdline`, 'utf8');
      if (cmd.includes('server/index.ts')) pid = Number(entry);
    } catch {
      /* gone */
    }
  }
  if (!pid) throw new Error('no server process found');
  console.log(`DIAGNOSE: heap-profile of pid ${pid}`);
  process.kill(pid, 'SIGUSR1');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const targets = (await (await fetch('http://127.0.0.1:9229/json/list')).json()) as Array<{ webSocketDebuggerUrl: string }>;
  const ws = new WebSocket(targets[0]!.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let seq = 0;
  const waiting = new Map<number, (value: Record<string, unknown>) => void>();
  ws.onmessage = (event) => {
    const msg = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: unknown };
    if (msg.id !== undefined) waiting.get(msg.id)?.(msg.result ?? { error: msg.error });
  };
  const call = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      seq += 1;
      waiting.set(seq, resolve);
      ws.send(JSON.stringify({ id: seq, method, params }));
    });
  const windowMin = Number(process.env['DIAG_WINDOW_MIN'] ?? '15');
  try {
    await call('HeapProfiler.enable');
    console.log(`  start ${JSON.stringify(await call('HeapProfiler.startSampling', { samplingInterval: 131072 }))}`);
    for (let minute = 0; minute < windowMin; minute += 1) {
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      const usage = await call('Runtime.getHeapUsage');
      console.log(`  ${new Date().toISOString()} used ${Math.round(Number(usage['usedSize']) / 1048576)} MB of ${Math.round(Number(usage['totalSize']) / 1048576)} MB`);
    }
    const { profile } = (await call('HeapProfiler.getSamplingProfile')) as {
      profile: { head: HeapNode };
    };
    type HeapNode = { callFrame: { functionName: string; url: string; lineNumber: number }; selfSize: number; children: HeapNode[] };
    const where = (n: HeapNode) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.replace(/^.*\/app\//, '')}:${n.callFrame.lineNumber + 1}`;
    const bySite = new Map<string, number>();
    const byStack = new Map<string, number>();
    const byFile = new Map<string, number>();
    let total = 0;
    const walk = (n: HeapNode, path: string[]) => {
      const here = [...path, where(n)];
      if (n.selfSize > 0) {
        total += n.selfSize;
        bySite.set(where(n), (bySite.get(where(n)) ?? 0) + n.selfSize);
        const brain = here.filter((f) => f.includes('server/'));
        const key = brain.slice(-6).join(' < ') || here.slice(-4).join(' < ');
        byStack.set(key, (byStack.get(key) ?? 0) + n.selfSize);
        for (const f of new Set(brain.map((x) => x.split(' ')[1]!.split(':')[0]!))) byFile.set(f, (byFile.get(f) ?? 0) + n.selfSize);
      }
      for (const c of n.children) walk(c, here);
    };
    walk(profile.head, []);
    const mb = (b: number) => (b / 1048576).toFixed(1);
    console.log(`  live sampled ${mb(total)} MB (allocated during the window and still alive)`);
    console.log('  by Brain file on the stack (inclusive)');
    for (const [k, v] of [...byFile].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`    ${mb(v)} MB ${k}`);
    console.log('  by Brain stack (innermost last 6 Brain frames)');
    for (const [k, v] of [...byStack].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`    ${mb(v)} MB ${k.split(' < ').reverse().join(' < ').slice(0, 700)}`);
    console.log('  by allocating site');
    for (const [k, v] of [...bySite].sort((a, b) => b[1] - a[1]).slice(0, 20)) console.log(`    ${mb(v)} MB ${k}`);
  } finally {
    await call('HeapProfiler.stopSampling').catch(() => undefined);
    // Closing the inspector ends this connection before it can answer, so the reply is not awaited.
    void call('Runtime.evaluate', { expression: "process.getBuiltinModule('node:inspector').close()" });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    ws.close();
  }
}

/** How many bytes the heaviest whole-set reads return, per call, on the largest project (read-only). */
async function rowBytes(): Promise<void> {
  console.log('DIAGNOSE: row-bytes');
  const show = async (label: string, sql: string, params: unknown[] = []): Promise<void> => {
    const started = Date.now();
    try {
      const rows = await getDb().all<Record<string, unknown>>(sql, params as never[]);
      console.log(`  ${label} (${Date.now() - started} ms)`);
      for (const row of rows) console.log(`    ${JSON.stringify(row).slice(0, 600)}`);
    } catch (error) {
      console.log(`  ${label} FAILED ${String((error as Error).message ?? error).slice(0, 200)}`);
    }
  };
  const mb = (expr: string) => `ROUND(SUM(${expr}) / 1048576.0, 1)`;
  await show(
    'monetization_paths with a design, by project (what recordConstructedArrangements and listConstructedArrangements read)',
    `SELECT project_id, COUNT(*) AS n, ${mb('COALESCE(LENGTH(design_json),0)')} AS design_mb, ${mb('COALESCE(LENGTH(position_json),0)')} AS position_mb,
            ${mb('pg_column_size(m.*)')} AS row_mb, MAX(LENGTH(design_json)) AS max_design
       FROM monetization_paths m WHERE design_signature IS NOT NULL GROUP BY project_id ORDER BY COUNT(*) DESC LIMIT 5`,
  );
  await show(
    'audit round events by project (auditRoundFor reads all of them per orchestration)',
    `SELECT project_id, COUNT(*) AS n, ${mb('LENGTH(payload)')} AS payload_mb, MAX(LENGTH(payload)) AS max_payload FROM project_events
      WHERE event_type IN ('DOCUMENT_HANDED_OFF', 'AUDIT_ROUND_REOPENED', 'RESEARCH_ROUND_RESUMED') GROUP BY project_id ORDER BY COUNT(*) DESC LIMIT 5`,
  );
  await show('cash_card_facts by project', `SELECT project_id, COUNT(*) AS n, ${mb('pg_column_size(f.*)')} AS row_mb FROM cash_card_facts f GROUP BY project_id ORDER BY COUNT(*) DESC LIMIT 3`);
  await show('existing_claims by project', `SELECT project_id, COUNT(*) AS n, ${mb('pg_column_size(c.*)')} AS row_mb FROM existing_claims c GROUP BY project_id ORDER BY COUNT(*) DESC LIMIT 3`);
  await show('routine_delivery_proofs settled', `SELECT COUNT(*) AS n, ${mb('pg_column_size(p.*)')} AS row_mb FROM routine_delivery_proofs p WHERE state IN ('PROVEN', 'FAILED', 'CLEARED')`);
  await show('factory_program_verifications by program', `SELECT program_id, COUNT(*) AS n, ${mb('pg_column_size(v.*)')} AS row_mb FROM factory_program_verifications v GROUP BY program_id ORDER BY COUNT(*) DESC LIMIT 3`);
  await show('cash_events by kind (largest)', `SELECT kind, COUNT(*) AS n, ${mb('LENGTH(detail)')} AS detail_mb FROM cash_events GROUP BY kind ORDER BY SUM(LENGTH(detail)) DESC LIMIT 4`);
  await show('cash_opportunities by project', `SELECT project_id, COUNT(*) AS n, ${mb('pg_column_size(o.*)')} AS row_mb FROM cash_opportunities o GROUP BY project_id ORDER BY COUNT(*) DESC LIMIT 3`);
  await show(
    'latest rank snapshot per path, largest project',
    `SELECT s.project_id, COUNT(*) AS n, ${mb('pg_column_size(s.*)')} AS row_mb FROM monetization_rank_snapshots s
       JOIN (SELECT path_id, MAX(evaluated_at) AS newest FROM monetization_rank_snapshots GROUP BY path_id) m ON m.path_id = s.path_id AND m.newest = s.evaluated_at
      GROUP BY s.project_id ORDER BY COUNT(*) DESC LIMIT 3`,
  );
  await show(
    'research_runs text by layer (what SELECT * by layer returns)',
    `SELECT layer_id, COUNT(*) AS n, ${mb('COALESCE(LENGTH(prompt),0) + COALESCE(LENGTH(prompt_sections),0) + COALESCE(LENGTH(result_text),0) + COALESCE(LENGTH(required_attachments),0)')} AS text_mb
       FROM research_runs GROUP BY layer_id ORDER BY 3 DESC LIMIT 4`,
  );
  await show('research_claims by project (accepted read)', `SELECT f.project_id, COUNT(*) AS n, ${mb('pg_column_size(c.*)')} AS row_mb FROM research_claims c JOIN research_fragments f ON f.id = c.fragment_id GROUP BY f.project_id ORDER BY COUNT(*) DESC LIMIT 3`);
}


async function routingWhy(goalId: string): Promise<void> {
  /*
   * Why routines sit idle beside admissible bins, and who verified what for one
   * goal: dispatch outcomes and assignment refusals in the last hour grouped by
   * reason, the goal's bins by state, and — for every research fragment of the
   * goal's project accepted or verified in 24 h — whether the verifier was the
   * same worker principal as the researcher. Read-only.
   */
  const db = getDb();
  const hour = new Date(Date.now() - 3_600_000).toISOString();
  const day = new Date(Date.now() - 24 * 3_600_000).toISOString();
  console.log(`DIAGNOSE: routing-why ${goalId} since ${hour}`);
  const grouped = await db.all<{ event_type: string; outcome: string | null; reason: string | null; n: number | string }>(
    `SELECT event_type, outcome, SUBSTR(COALESCE(reason, ''), 1, 200) AS reason, COUNT(*) AS n
       FROM bin_events
      WHERE at >= ? AND event_type IN ('DISPATCH_DEFERRED','DISPATCH_UNROUTED','BIN_ASSIGNMENT_REFUSED','DISPATCH_TICK_FAILED','BIN_ITEM_WITHHELD','DISPATCH_SENT','BIN_ASSIGNED','BIN_TERMINAL','BIN_COMPLETION_REFUSED')
      GROUP BY event_type, outcome, SUBSTR(COALESCE(reason, ''), 1, 200)
      ORDER BY n DESC LIMIT 40`,
    [hour],
  );
  for (const r of grouped) console.log(`  ${String(r.n).padStart(6)} ${r.event_type} ${r.outcome ?? '-'} | ${r.reason}`);
  const project = await db.get<{ project_id: string }>('SELECT project_id FROM workstreams WHERE id = ?', [goalId]);
  const pid = project?.project_id ?? '';
  console.log(`  goal project ${pid}`);
  const states = await db.all<{ state: string; purpose: string | null; n: number | string }>(
    'SELECT state, purpose, COUNT(*) AS n FROM bins WHERE project_id = ? GROUP BY state, purpose ORDER BY n DESC',
    [pid],
  );
  for (const r of states) console.log(`  bins ${r.state} ${r.purpose ?? '-'} ${r.n}`);
  const items = await db.all<{ work_type: string; state: string; n: number | string }>(
    'SELECT work_type, state, COUNT(*) AS n FROM work_items WHERE project_id = ? AND updated_at >= ? GROUP BY work_type, state ORDER BY work_type, state',
    [pid, day],
  );
  for (const r of items) console.log(`  items24h ${r.work_type} ${r.state} ${r.n}`);
  // Each open planning judge item, its bin and that bin's dispatch intent: why an independent review or verification
  // is not being worked (2026-12-01: six PLAN_VERIFY items QUEUED a day, their bins not visible by purpose above).
  const judges = await db.all<Record<string, unknown>>(
    `SELECT w.id AS item, w.work_type, w.state AS item_state, w.bin_id, b.state AS bin_state, b.kind, b.attempt_count, b.max_attempts,
            b.lease_generation, b.dispatch_not_before, b.project_id AS bin_project,
            (SELECT d.state || ' ' || COALESCE(d.last_error_kind, '-') || ' next ' || COALESCE(d.next_attempt_at, '-')
               FROM bin_dispatch d WHERE d.bin_id = b.id ORDER BY d.lease_generation DESC LIMIT 1) AS intent,
            (SELECT e.event_type || ' ' || COALESCE(e.outcome, '-') || ' ' || e.at || ' ' || SUBSTR(COALESCE(e.reason, ''), 1, 160)
               FROM bin_events e WHERE e.bin_id = b.id ORDER BY e.at DESC LIMIT 1) AS last_event
       FROM work_items w LEFT JOIN bins b ON b.id = w.bin_id
      WHERE w.project_id = ? AND w.work_type IN ('PLAN_VERIFY', 'PLAN_REVIEW') AND w.state IN ('QUEUED', 'LEASED')
      ORDER BY w.created_at`,
    [pid],
  );
  for (const j of judges) console.log(`  judge ${JSON.stringify(j)}`);
  // What `closeJudgedVerifications` sees for each open verification: its own claims' fragments and the question's
  // latest submission (2026-12-01: four items stayed QUEUED after #1453 shipped; the sweep's inputs were not readable).
  for (const j of judges.filter((x) => x['work_type'] === 'PLAN_VERIFY')) {
    const row = await db.get<{ payload: string }>('SELECT payload FROM work_items WHERE id = ?', [String(j['item'])]);
    const p = JSON.parse(String(row?.payload ?? '{}')) as { goalId?: string; needId?: string; attempt?: number; claimIds?: string[] };
    const claimIds = p.claimIds ?? [];
    const own = claimIds.length
      ? await db.all<{ id: string; status: string }>(`SELECT DISTINCT f.id, f.status FROM research_claims c JOIN research_fragments f ON f.id = c.fragment_id WHERE c.id IN (${claimIds.map(() => '?').join(', ')})`, claimIds)
      : [];
    const subs = await db.all<{ created_at: string; detail: string }>(
      `SELECT created_at, detail FROM workstream_events WHERE workstream_id = ? AND kind = ? AND detail LIKE ? AND detail LIKE ? ORDER BY created_at DESC LIMIT 3`,
      [p.goalId ?? '', 'PLANNING_RESEARCH', `%"needId":"${p.needId ?? ''}"%`, '%"phase":"SUBMITTED"%'],
    );
    const latest = [];
    for (const s of subs) {
      const fid = String((JSON.parse(s.detail) as { fragmentId?: string }).fragmentId ?? '');
      const st = (await db.get<{ status: string }>('SELECT status FROM research_fragments WHERE id = ?', [fid]))?.status ?? 'MISSING';
      latest.push(`${s.created_at} ${fid} ${st}`);
    }
    const need = await db.get<{ state: string }>('SELECT state FROM cash_needs WHERE id = ?', [p.needId ?? '']).catch(() => null);
    console.log(`  verify-inputs ${JSON.stringify({ item: j['item'], needId: p.needId, attempt: p.attempt, needState: need?.state ?? null, own, latestSubmissions: latest })}`);
  }
  const goals = [...new Set((await db.all<{ payload: string }>(`SELECT payload FROM work_items WHERE project_id = ? AND work_type = 'PLAN_VERIFY' AND state = 'QUEUED'`, [pid])).map((r) => String((JSON.parse(r.payload) as { goalId?: string }).goalId ?? '')))];
  for (const g of goals) {
    const kinds = await db.all<{ kind: string; at: string; n: number | string }>(
      `SELECT kind, MAX(created_at) AS at, COUNT(*) AS n FROM workstream_events WHERE workstream_id = ? AND created_at >= ? GROUP BY kind ORDER BY kind`,
      [g, day],
    );
    for (const k of kinds) console.log(`  goal-events ${g} ${k.kind} n24h=${k.n} last=${k.at}`);
    // Whether the goal tick's planning pass is failing before it reaches the sweep: failure memory records each throw.
    const failures = await db.all<{ kind: string; operation: string | null; failure_code: string | null; occurrences: number | string; last_at: string; detail: string | null }>(
      `SELECT kind, operation, failure_code, occurrences, last_at, detail FROM failure_events WHERE goal_id = ? AND last_at >= ? ORDER BY last_at DESC LIMIT 12`,
      [g, day],
    );
    for (const f of failures) console.log(`  goal-failure ${g} ${f.kind} op=${f.operation ?? '-'} code=${f.failure_code ?? '-'} n=${f.occurrences} last=${f.last_at} ${String(f.detail ?? '').slice(0, 300)}`);
  }
  // Who researched and who verified each fragment, from the append-only lease history.
  const pairs = await db.all<{ fragment_id: string; fw: string | null; vw: string | null }>(
    `SELECT v.fragment_id,
            (SELECT l.worker_id FROM work_items f JOIN work_leases l ON l.work_item_id = f.id
              WHERE f.fragment_id = v.fragment_id AND f.work_type = 'RESEARCH_FRAGMENT' AND l.outcome = 'SUCCEEDED'
              ORDER BY l.claimed_at DESC LIMIT 1) AS fw,
            (SELECT l.worker_id FROM work_leases l WHERE l.work_item_id = v.id AND l.outcome = 'SUCCEEDED'
              ORDER BY l.claimed_at DESC LIMIT 1) AS vw
       FROM work_items v
      WHERE v.project_id = ? AND v.work_type = 'RESEARCH_VERIFY' AND v.state = 'SUCCEEDED' AND v.updated_at >= ? AND v.fragment_id IS NOT NULL
      LIMIT 300`,
    [pid, new Date(Date.now() - 7 * 24 * 3_600_000).toISOString()],
  );
  let same = 0;
  let distinct = 0;
  let unknown = 0;
  for (const p of pairs) {
    if (!p.fw || !p.vw) unknown += 1;
    else if (p.fw === p.vw) same += 1;
    else distinct += 1;
  }
  console.log(`  verify-independence 7d pairs=${pairs.length} samePrincipal=${same} distinct=${distinct} unknown=${unknown}`);
  {
    // The release of the verifier rule and the batched opening reads (Deploy 46354291761 of ba4738a, 04:47Z).
    const sinceRelease = process.env['DIAG_SINCE'] ?? '2026-11-30T04:47:30.000Z';
    const recent = await db.all<{ vid: string; vclaimed: string | null; fw: string | null; vw: string | null }>(
      `SELECT v.id AS vid, (SELECT l.claimed_at FROM work_leases l WHERE l.work_item_id = v.id AND l.outcome = 'SUCCEEDED' ORDER BY l.claimed_at DESC LIMIT 1) AS vclaimed,
              (SELECT l.worker_id FROM work_items f JOIN work_leases l ON l.work_item_id = f.id
                WHERE f.fragment_id = v.fragment_id AND f.work_type = 'RESEARCH_FRAGMENT' AND l.outcome = 'SUCCEEDED'
                ORDER BY l.claimed_at DESC LIMIT 1) AS fw,
              (SELECT l.worker_id FROM work_leases l WHERE l.work_item_id = v.id AND l.outcome = 'SUCCEEDED'
                ORDER BY l.claimed_at DESC LIMIT 1) AS vw
         FROM work_items v
        WHERE v.work_type = 'RESEARCH_VERIFY' AND v.state = 'SUCCEEDED' AND v.completed_at >= ? AND v.fragment_id IS NOT NULL`,
      [sinceRelease],
    );
    const rs = recent.filter((r) => r.fw && r.fw === r.vw).length;
    for (const r of recent.filter((x) => x.fw && x.fw === x.vw)) console.log(`    SAME-SINCE ${r.vid} verify leased ${r.vclaimed} by ${r.vw}`);
    const rd = recent.filter((r) => r.fw && r.vw && r.fw !== r.vw).length;
    console.log(`  verify-independence since ${sinceRelease} (all projects) pairs=${recent.length} samePrincipal=${rs} distinct=${rd}`);
    const accepted = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM research_fragments WHERE status = 'ACCEPTED' AND updated_at >= ?", [sinceRelease]);
    const goalAccepted = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM research_fragments WHERE status = 'ACCEPTED' AND updated_at >= ? AND project_id = ?", [sinceRelease, pid]);
    console.log(`  accepted-fragments since ${sinceRelease}: all=${accepted?.n ?? 0} goalProject=${goalAccepted?.n ?? 0}`);
    const lane = await db.all<{ outcome: string | null; n: number | string }>(
      "SELECT outcome, COUNT(*) AS n FROM bin_events WHERE event_type = 'FREE_LANE_CAPACITY' AND at >= ? GROUP BY outcome",
      [sinceRelease],
    ).catch(() => []);
    console.log(`  free-lane-capacity-events ${lane.map((l) => `${l.outcome}:${l.n}`).join(' ')}`);
    const reasons = await db.all<{ r: string; n: number | string }>(
      "SELECT SUBSTR(COALESCE(reason,''),1,70) AS r, COUNT(*) AS n FROM bin_events WHERE event_type = 'FREE_LANE_CAPACITY' AND at >= ? GROUP BY SUBSTR(COALESCE(reason,''),1,70) ORDER BY n DESC LIMIT 8",
      [sinceRelease],
    ).catch(() => []);
    for (const r of reasons) console.log(`    lane-reason ${r.n} ${r.r}`);
  }
  for (const p of pairs.filter((x) => x.fw && x.fw === x.vw).slice(0, 8)) console.log(`    SAME ${p.fragment_id} ${p.fw}`);
  const unrouted = await db.all<{ project_id: string | null; slug: string | null; n: number | string }>(
    `SELECT b.project_id, (SELECT p.slug FROM projects p WHERE p.id = b.project_id) AS slug, COUNT(*) AS n
       FROM bin_events e JOIN bins b ON b.id = e.bin_id
      WHERE e.event_type = 'DISPATCH_UNROUTED' AND e.at >= ? GROUP BY b.project_id ORDER BY n DESC LIMIT 15`,
    [hour],
  );
  for (const u of unrouted) console.log(`  unrouted1h ${u.project_id} ${u.slug ?? '-'} ${u.n}`);
  const routineWorkers = await db.all<{ worker_id: string; name: string | null; routines: number | string }>(
    `SELECT r.worker_id, (SELECT k.name FROM workers k WHERE k.id = r.worker_id) AS name, COUNT(*) AS routines
       FROM fleet_routines r WHERE r.state = 'ENABLED' AND r.worker_id IS NOT NULL GROUP BY r.worker_id`,
    [],
  );
  {
    const iso = new Date().toISOString();
    const unroutedSince = new Date(Date.now() - 15 * 60_000).toISOString();
    const exe = await db.all<{ slug: string | null; purpose: string | null; n: number | string; ever: number | string }>(
      `SELECT (SELECT p.slug FROM projects p WHERE p.id = bins.project_id) AS slug, bins.purpose AS purpose, COUNT(*) AS n,
              SUM(CASE WHEN EXISTS (SELECT 1 FROM bin_events e WHERE e.bin_id = bins.id AND e.event_type = 'DISPATCH_UNROUTED' AND e.at > ?) THEN 1 ELSE 0 END) AS ever
         FROM bins WHERE ${DISPATCHABLE_SQL} AND ${FIREABLE_SQL} AND ${workReadySql('bins.')}
          AND NOT EXISTS (SELECT 1 FROM bin_events e WHERE e.bin_id = bins.id AND e.event_type = 'DISPATCH_UNROUTED' AND e.at > ?)
        GROUP BY bins.project_id, bins.purpose ORDER BY n DESC LIMIT 25`,
      [new Date(Date.now() - 6 * 3_600_000).toISOString(), iso, iso, iso, iso, unroutedSince],
    );
    for (const e of exe) console.log(`  executable ${e.slug ?? '-'} ${e.purpose ?? '-'} n=${e.n} unroutedWithin6h=${e.ever}`);
    const sent = await db.all<{ h: string; n: number | string }>(
      "SELECT SUBSTR(at, 1, 13) AS h, COUNT(*) AS n FROM bin_events WHERE event_type = 'DISPATCH_SENT' AND at >= ? GROUP BY SUBSTR(at, 1, 13) ORDER BY h",
      [day],
    );
    console.log(`  sent-by-hour ${sent.map((r) => `${r.h.slice(11)}:${r.n}`).join(' ')}`);
  }
  {
    const live = await db.get<{ instance_id: string; started_at: string; alive_at: string; readings: string | null }>(
      'SELECT instance_id, started_at, alive_at, readings FROM runtime_liveness ORDER BY alive_at DESC LIMIT 1',
      [],
    );
    try {
      const r = JSON.parse(live?.readings ?? '{}') as { statements?: Array<Record<string, unknown>>; stalls?: { byActivity?: unknown; profiles?: Array<{ self?: unknown }> } };
      console.log(`  liveness ${live?.instance_id} ${live?.started_at} -> ${live?.alive_at}`);
      for (const st of (r.statements ?? []).slice(0, 12)) console.log(`    stmt n=${st['count']} total=${st['totalMs']} wait=${st['waitTotalMs']} ${String(st['key']).slice(0, 140)}`);
      console.log(`    byActivity ${JSON.stringify(r.stalls?.byActivity ?? null).slice(0, 900)}`);
      console.log(`    profile0 ${JSON.stringify(r.stalls?.profiles?.[0]?.self ?? null).slice(0, 900)}`);
    } catch {
      console.log('  liveness unreadable');
    }
    const links = await db.all<{ workstream_id: string; n: number | string }>(
      "SELECT workstream_id, COUNT(*) AS n FROM workstream_links WHERE kind = 'OPPORTUNITY' AND superseded_at IS NULL GROUP BY workstream_id ORDER BY n DESC LIMIT 8",
      [],
    );
    for (const l of links) console.log(`  opportunity-links ${l.workstream_id} ${l.n}`);
    const tools = await db.all<{ k: string; n: number | string }>(
      "SELECT SUBSTR(COALESCE(reason, outcome, ''), 1, 60) AS k, COUNT(*) AS n FROM bin_events WHERE at >= ? AND event_type LIKE 'PLANNING%' GROUP BY SUBSTR(COALESCE(reason, outcome, ''), 1, 60) ORDER BY n DESC LIMIT 8",
      [hour],
    ).catch(() => []);
    for (const t of tools) console.log(`  planning-events1h ${t.n} ${t.k}`);
  }
  for (const w of routineWorkers) {
    const m = await db.get<{ scopes: string | null; revoked_at: string | null }>(
      "SELECT scopes, revoked_at FROM project_memberships WHERE project_id = ? AND principal_type = 'WORKER' AND principal_id = ?",
      [pid, w.worker_id],
    );
    const rt = await db.get<{ families: string | null; projects: string | null }>(
      'SELECT * FROM worker_routing WHERE worker_id = ? LIMIT 1',
      [w.worker_id],
    ).catch(() => null);
    console.log(`  routine-worker ${w.worker_id} ${w.name ?? '-'} routines=${w.routines} goalProjectMembership=${m ? (m.revoked_at ? 'REVOKED' : (m.scopes ?? '')) : 'NONE'} routing=${JSON.stringify(rt ?? null).slice(0, 200)}`);
  }
  const workers = await db.all<{ worker_id: string; name: string | null; n: number | string }>(
    `SELECT e.worker_id, (SELECT k.name FROM workers k WHERE k.id = e.worker_id) AS name, COUNT(*) AS n FROM bin_events e
      WHERE e.at >= ? AND e.event_type IN ('BIN_ITEM_CLAIMED','FREE_LANE_ITEM') AND e.project_id = ? GROUP BY e.worker_id ORDER BY n DESC LIMIT 20`,
    [day, pid],
  );
  for (const w of workers) console.log(`  claimer24h ${w.worker_id} ${w.name ?? '-'} ${w.n}`);
  const gpu = await db.all<{ at: string; outcome: string | null; reason: string | null }>(
    "SELECT at, outcome, SUBSTR(COALESCE(reason,''),1,240) AS reason FROM bin_events WHERE event_type = 'RUNPOD_POD' ORDER BY at DESC LIMIT 15",
    [],
  );
  for (const g of gpu) console.log(`  runpod ${g.at} ${g.outcome ?? '-'} ${g.reason}`);
}

async function acceptedByProducer(): Promise<void> {
  /*
   * Accepted research per producer, over 72 hours, for every project: each fragment the
   * gate settled (ACCEPTED or BLOCKED) attributed to the worker whose RESEARCH_FRAGMENT
   * lease SUCCEEDED, and — for the free lane — the model named on that item's
   * FREE_LANE_ITEM SUBMITTED row. Accepted claims are counted from research_claims.
   * Read-only.
   */
  const db = getDb();
  const since = new Date(Date.now() - 72 * 3_600_000).toISOString();
  const base = await db.all<{ fid: string; status: string; wid: string; worker: string | null; claims: number | string | null }>(
    `SELECT f.id AS fid, f.status AS status, w.id AS wid,
            (SELECT l.worker_id FROM work_leases l WHERE l.work_item_id = w.id AND l.outcome = 'SUCCEEDED' ORDER BY l.claimed_at DESC LIMIT 1) AS worker,
            (SELECT COUNT(*) FROM research_claims c WHERE c.fragment_id = f.id AND c.accepted = 1) AS claims
       FROM research_fragments f
       JOIN work_items w ON w.fragment_id = f.id AND w.work_type = 'RESEARCH_FRAGMENT' AND w.state = 'SUCCEEDED'
      WHERE f.updated_at >= ? AND f.status IN ('ACCEPTED', 'BLOCKED', 'REJECTED')`,
    [since],
  );
  // The free lane's model per item, from the type-indexed event scan, matched in memory.
  const submitted = await db.all<{ work_item_id: string | null; reason: string | null }>(
    "SELECT work_item_id, reason FROM bin_events WHERE event_type = 'FREE_LANE_ITEM' AND at >= ? AND outcome = 'SUBMITTED'",
    [new Date(Date.parse(since) - 24 * 3_600_000).toISOString()],
  );
  const modelOf = new Map<string, string>();
  for (const e of submitted) if (e.work_item_id && e.reason) modelOf.set(e.work_item_id, e.reason);
  const names = new Map((await db.all<{ id: string; name: string }>('SELECT id, name FROM workers', [])).map((w) => [w.id, w.name]));
  const rows = base.map((r) => ({ status: r.status, worker: r.worker, name: r.worker ? names.get(r.worker) ?? null : null, model: modelOf.get(r.wid) ?? null, claims: r.claims }));
  const key = (r: (typeof rows)[number]): string => {
    const m = r.model?.replace(/^model /, '').split(':')[0] ?? null;
    return m ? `free-lane ${m}` : `worker ${r.name ?? r.worker ?? '-'}`;
  };
  const agg = new Map<string, { accepted: number; failed: number; claims: number }>();
  for (const r of rows) {
    const k = key(r);
    const a = agg.get(k) ?? { accepted: 0, failed: 0, claims: 0 };
    if (r.status === 'ACCEPTED') a.accepted += 1;
    else a.failed += 1;
    a.claims += Number(r.claims ?? 0);
    agg.set(k, a);
  }
  console.log(`DIAGNOSE: accepted-by-producer since ${since} fragments=${rows.length}`);
  for (const [k, a] of [...agg.entries()].sort((x, y) => y[1].accepted - x[1].accepted)) {
    console.log(`  ${k.padEnd(48)} accepted ${a.accepted}  failed ${a.failed}  acceptRate ${a.accepted + a.failed > 0 ? Math.round((100 * a.accepted) / (a.accepted + a.failed)) : 0}%  acceptedClaims ${a.claims}`);
  }
  const hours = await db.all<{ h: string; n: number | string }>(
    `SELECT SUBSTR(f.updated_at, 1, 13) AS h, COUNT(*) AS n FROM research_fragments f WHERE f.updated_at >= ? AND f.status = 'ACCEPTED' GROUP BY SUBSTR(f.updated_at, 1, 13) ORDER BY h`,
    [since],
  );
  console.log(`  accepted-fragments-by-hour ${hours.map((r) => `${r.h.slice(5).replace('T', ' ')}:${r.n}`).join(' ')}`);
}

/**
 * Why the ROUTINES pool reads "executable work, eligible surfaces, nothing running" (2026-12-01).
 *
 * The bins the watchdog counts (`idleCounts`, its predicate restated here from exports already in the running image),
 * each beside its current-generation dispatch intent: whether the dispatcher has a due intent for it, has deferred it
 * (and on which refusal, until when), or holds none. Read-only.
 */
async function idleWhy(): Promise<void> {
  const { ADMISSION_REFUSED_WINDOW_MS, notAdmissionRefusedSql } = binsRepo as unknown as {
    ADMISSION_REFUSED_WINDOW_MS: number;
    notAdmissionRefusedSql: (prefix: string) => string;
  };
  const { OPERATOR_RESOLVED_ROUTING_REFUSALS } = await import('../server/services/dispatch/router.ts');
  const now = new Date();
  const iso = now.toISOString();
  const held = OPERATOR_RESOLVED_ROUTING_REFUSALS.map(() => '?').join(', ');
  const heads = await getDb().all<{ id: string; project_id: string; kind: string; purpose: string | null; state: string; lease_generation: number }>(
    `SELECT bins.id, bins.project_id, bins.kind, bins.purpose, bins.state, bins.lease_generation
       FROM bins
      WHERE ${DISPATCHABLE_SQL} AND ${FIREABLE_SQL} AND ${workReadySql('bins.')}
        AND NOT EXISTS (SELECT 1 FROM bin_events e WHERE e.bin_id = bins.id AND e.event_type = 'DISPATCH_UNROUTED' AND e.at > ?)
        AND ${notAdmissionRefusedSql('bins.')}
        AND (bins.pinned_routine_id IS NULL OR EXISTS (
          SELECT 1 FROM fleet_routines r JOIN fleet_accounts a ON a.id = r.account_id
           WHERE r.id = bins.pinned_routine_id AND r.state = 'ENABLED' AND a.state = 'ENABLED'))
        AND NOT EXISTS (SELECT 1 FROM bin_dispatch d2
           WHERE d2.bin_id = bins.id AND d2.lease_generation = bins.lease_generation
             AND d2.state = 'PENDING' AND d2.last_error_kind IN (${held}))
      ORDER BY bins.project_id, bins.id`,
    [iso, iso, iso, iso, new Date(now.getTime() - 15 * 60_000).toISOString(), new Date(now.getTime() - ADMISSION_REFUSED_WINDOW_MS).toISOString(), ...OPERATOR_RESOLVED_ROUTING_REFUSALS] as never[],
  );
  const rows: Array<(typeof heads)[number] & { d_state: string | null; d_kind: string | null; d_next: string | null; d_attempts: number | null; d_max: number | null; d_updated: string | null }> = [];
  for (const head of heads) {
    const d = await getDb().get<{ state: string; last_error_kind: string | null; next_attempt_at: string | null; attempt_count: number; max_attempts: number; updated_at: string }>(
      'SELECT state, last_error_kind, next_attempt_at, attempt_count, max_attempts, updated_at FROM bin_dispatch WHERE bin_id = ? AND lease_generation = ? ORDER BY created_at DESC LIMIT 1',
      [head.id, head.lease_generation],
    );
    rows.push({ ...head, d_state: d?.state ?? null, d_kind: d?.last_error_kind ?? null, d_next: d?.next_attempt_at ?? null, d_attempts: d?.attempt_count ?? null, d_max: d?.max_attempts ?? null, d_updated: d?.updated_at ?? null });
  }
  const bins = new Set(rows.map((r) => r.id));
  console.log(`DIAGNOSE: idle-why ${bins.size} bin(s) the watchdog counts executable at ${iso}`);
  const group = new Map<string, number>();
  for (const r of rows) {
    const due = r.d_next ? (r.d_next <= iso ? 'due' : 'deferred') : '-';
    const key = `${r.purpose ?? '-'} intent=${r.d_state ?? 'NONE'}/${due} kind=${r.d_kind ?? '-'}`;
    group.set(key, (group.get(key) ?? 0) + 1);
  }
  for (const [key, n] of [...group.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${key}`);
  for (const r of rows.slice(0, 40)) {
    console.log(`    ${r.id} ${r.project_id} ${r.kind} ${r.purpose ?? '-'} ${r.state} gen=${r.lease_generation} intent=${r.d_state ?? 'NONE'} kind=${r.d_kind ?? '-'} next=${r.d_next ?? '-'} attempts=${r.d_attempts ?? '-'}/${r.d_max ?? '-'} updated=${r.d_updated ?? '-'}`);
  }
  const fired = await getDb().all<{ outcome: string; n: number | string }>(
    `SELECT event_type || ':' || COALESCE(outcome, '-') AS outcome, COUNT(*) AS n FROM bin_events
      WHERE at > ? AND event_type LIKE 'DISPATCH%' GROUP BY event_type || ':' || COALESCE(outcome, '-') ORDER BY n DESC`,
    [new Date(now.getTime() - 60 * 60_000).toISOString()],
  );
  console.log(`  dispatch events last hour: ${fired.map((f) => `${f.outcome}=${f.n}`).join(' ')}`);
}

/**
 * The execution-reliability check (§129), read after a release: the lifecycle the capacity report carries, the
 * readiness column's derivation, the bins the watchdog counts executable beside their intents, and stuck ticks.
 */
async function executionCheck(): Promise<void> {
  const now = new Date();
  console.log(`DIAGNOSE: execution-check at ${now.toISOString()}`);
  const watchdog = (await import('../server/services/engineering/watchdog.ts')) as Record<string, unknown>;
  const lifecycle = watchdog['executionLifecycle'] as ((now: Date, ready?: number) => Promise<unknown>) | undefined;
  if (typeof lifecycle === 'function') {
    const started = Date.now();
    const value = await lifecycle(now);
    console.log(`  lifecycle (${Date.now() - started} ms) ${JSON.stringify(value)}`);
  } else console.log('  lifecycle: executionLifecycle not in the running image');
  const ready = await getDb()
    .all<{ r: string | null; n: number | string }>(
      "SELECT CAST(mission_spec_ready AS TEXT) AS r, COUNT(*) AS n FROM russell_candidates WHERE state = 'QUEUED' GROUP BY CAST(mission_spec_ready AS TEXT)",
      [],
    )
    .catch((e: unknown) => [{ r: `unreadable: ${String((e as Error).message).slice(0, 80)}`, n: 0 }]);
  console.log(`  queued candidates by mission_spec_ready: ${ready.map((r) => `${r.r ?? 'NULL'}=${r.n}`).join(' ')}`);
  const russell = await import('../server/services/russell/loop.ts');
  for (const [label, run] of [
    ['launchableByProject', async () => (await russell.launchableByProject()).length],
    ['nextLaunchable(20)', async () => (await russell.nextLaunchable(20)).length],
  ] as const) {
    const started = Date.now();
    const value = await run().catch((e: unknown) => `FAILED ${String((e as Error).message).slice(0, 120)}`);
    console.log(`  ${String(Date.now() - started).padStart(7)} ms  ${label}  ${value}`);
  }
  const events = await getDb().all<{ k: string; n: number | string }>(
    `SELECT event_type || ':' || COALESCE(outcome, '-') AS k, COUNT(*) AS n FROM bin_events
      WHERE at > ? AND (event_type LIKE 'DISPATCH%' OR event_type = 'DISPATCH_TICK_STUCK') GROUP BY event_type || ':' || COALESCE(outcome, '-') ORDER BY n DESC`,
    [new Date(now.getTime() - 60 * 60_000).toISOString()],
  );
  console.log(`  dispatch events last hour: ${events.map((e) => `${e.k}=${e.n}`).join(' ')}`);
  const past = await getDb().all<{ id: string; status: string; updated_at: string; project_id: string; provider: string }>(
    `SELECT o.id, o.status, o.updated_at, o.project_id, o.provider FROM research_orchestrations o
      WHERE o.status IN ('PLANNING','RESEARCHING','VERIFYING','SYNTHESIZING','AUDITING','AWAITING_REPAIR') AND o.updated_at < ?
        AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.orchestration_id = o.id AND w.state IN ('QUEUED','LEASED'))
      ORDER BY o.updated_at LIMIT 10`,
    [new Date(now.getTime() - 4 * 60 * 60_000).toISOString()],
  );
  for (const o of past) {
    const items = await getDb().all<{ k: string; n: number | string }>(
      "SELECT work_type || ':' || state AS k, COUNT(*) AS n FROM work_items WHERE orchestration_id = ? GROUP BY work_type || ':' || state",
      [o.id],
    );
    const frags = await getDb().all<{ k: string; n: number | string }>(
      'SELECT status AS k, COUNT(*) AS n FROM research_fragments WHERE orchestration_id = ? GROUP BY status',
      [o.id],
    );
    console.log(`  past-sweep ${o.id} ${o.status} ${o.provider} updated=${o.updated_at} project=${o.project_id} items=${items.map((i) => `${i.k}=${i.n}`).join(',')} fragments=${frags.map((f) => `${f.k}=${f.n}`).join(',')}`);
  }
  // Expired-lease takeover and worker death, as production shows them: items finished in 24 h whose lease was held by
  // more than one generation, and of those, how many a different worker finished than first held it.
  const takeovers = await getDb().get<{ multi: number | string; other: number | string }>(
    `SELECT COUNT(*) AS multi,
            SUM(CASE WHEN (SELECT l.worker_id FROM work_leases l WHERE l.work_item_id = w.id ORDER BY l.lease_generation LIMIT 1) <> w.worker_id THEN 1 ELSE 0 END) AS other
       FROM work_items w
      WHERE w.state = 'SUCCEEDED' AND w.completed_at > ? AND w.lease_generation > 1`,
    [new Date(now.getTime() - 24 * 60 * 60_000).toISOString()],
  ).catch(() => null);
  console.log(`  takeover 24h: succeeded after more than one lease=${takeovers?.multi ?? '?'} finished by a different worker=${takeovers?.other ?? '?'}`);
  const held = await getDb().get<{ bins: number | string }>(
    `SELECT COUNT(DISTINCT d.bin_id) AS bins FROM bin_dispatch d WHERE d.state = 'PENDING' AND d.last_error_kind = 'NO_SURFACE_SERVES_THIS_PROJECT'`,
    [],
  ).catch(() => null);
  const readyBins = await getDb().get<{ n: number | string }>("SELECT COUNT(*) AS n FROM bins WHERE state = 'READY'", []).catch(() => null);
  console.log(`  operator-held bins=${held?.bins ?? '?'} READY bins=${readyBins?.n ?? '?'}`);
  // The planning glass ball's recovery pass, read from rows (the in-process reading belongs to the server process):
  // every `continuePlanning` runs the failure-memory ASSIGNMENT check under operation `continue_planning`.
  const continued = await getDb().all<{ h: string; goals: number | string; n: number | string }>(
    `SELECT SUBSTR(last_at, 1, 13) AS h, COUNT(DISTINCT goal_id) AS goals, SUM(occurrences) AS n FROM failure_events
      WHERE operation = 'continue_planning' AND last_at > ? GROUP BY SUBSTR(last_at, 1, 13) ORDER BY h`,
    [new Date(now.getTime() - 6 * 60 * 60_000).toISOString()],
  );
  console.log(`  planning continuation by hour (goals/checks): ${continued.map((r) => `${r.h.slice(5).replace('T', ' ')}h:${r.goals}/${r.n}`).join(' ') || 'none in 6 h'}`);
  await idleWhy();
}

/** Ready queue work nobody claims, oldest first, grouped by what would have to claim it (§129). Read-only. */
async function staleReady(): Promise<void> {
  const now = new Date().toISOString();
  console.log(`DIAGNOSE: stale-ready at ${now}`);
  const groups = await getDb().all<{ work_type: string; project_id: string; required_scopes: string | null; target_worker_id: string | null; n: number | string; oldest: string }>(
    `SELECT work_type, project_id, required_scopes, target_worker_id, COUNT(*) AS n, MIN(available_at) AS oldest
       FROM work_items WHERE state = 'QUEUED' AND available_at <= ?
      GROUP BY work_type, project_id, required_scopes, target_worker_id
      ORDER BY MIN(available_at) LIMIT 40`,
    [now],
  );
  for (const g of groups) {
    const days = Math.round((Date.parse(now) - Date.parse(g.oldest)) / 8_640_000) / 10;
    console.log(`  ${String(g.n).padStart(5)} ${g.work_type} project=${g.project_id} oldest=${days}d scopes=${g.required_scopes ?? '-'} target=${g.target_worker_id ?? '-'}`);
  }
  const d = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const ages: { bucket: string; n: number }[] = [];
  for (const [bucket, newer, older] of [['<1d', d(1), now], ['1-7d', d(7), d(1)], ['7-30d', d(30), d(7)], ['>30d', '0000', d(30)]] as const) {
    const row = await getDb().get<{ n: number | string }>(
      "SELECT COUNT(*) AS n FROM work_items WHERE state = 'QUEUED' AND available_at > ? AND available_at <= ?",
      [newer, older],
    );
    ages.push({ bucket, n: Number(row?.n ?? 0) });
  }
  console.log(`  ready by age: ${ages.map((a) => `${a.bucket}=${a.n}`).join(' ')}`);
}

/**
 * The engineering execution failures the engineering cycle reported into failure memory (failure_events, cycle
 * ENGINEERING): one line per operation and kind, then the newest 40 rows. Read-only.
 */
async function unpricedOpenings(): Promise<void> {
  /*
   * Why a goal plan's best combination stays "unpriced" across readings (glass ball 1, 2026-12-04): for every opening
   * the latest plan reading of each goal names as unpriced, what the card says about its price (the column and each
   * price-bearing card fact with its kind) and which research needs were raised on it. Read-only.
   */
  const readings = await getDb().all<{ workstream_id: string; created_at: string; verdict: string; forecast: string | null; strategies: string | null }>(
    `SELECT r.workstream_id, r.created_at, r.verdict, r.forecast, r.strategies FROM goal_plan_readings r
      WHERE r.created_at = (SELECT MAX(x.created_at) FROM goal_plan_readings x WHERE x.workstream_id = r.workstream_id)
        AND r.created_at > ?
      ORDER BY r.created_at DESC`,
    [new Date(Date.now() - 2 * 86_400_000).toISOString()],
  );
  const ids = new Set<string>();
  for (const r of readings) {
    const text = `${r.forecast ?? ''} ${r.strategies ?? ''}`;
    const named = [...text.matchAll(/counts money from ((?:cop_[0-9a-f]+(?:, )?)+), whose price nobody has established/g)].flatMap((m) => m[1]!.split(', '));
    console.log(`  ${r.workstream_id} ${r.created_at} ${r.verdict}: unpriced ${[...new Set(named)].join(', ') || '(none named)'}`);
    for (const id of named) ids.add(id);
  }
  for (const id of ids) {
    const o = await getDb().get<{ title: string; price_cents: number | null; currency: string; mechanism: string; payer: string | null }>(
      'SELECT title, price_cents, currency, mechanism, payer FROM cash_opportunities WHERE id = ?',
      [id],
    );
    console.log(`\n  ${id}: ${o ? `${o.title.slice(0, 90)} | price_cents ${o.price_cents ?? 'null'} ${o.currency} | ${o.mechanism} | payer ${(o.payer ?? '').slice(0, 60)}` : 'no opening row'}`);
    const facts = await getDb().all<{ field: string; kind: string; value: string; updated_at: string | null }>(
      'SELECT field, kind, value, updated_at FROM cash_card_facts WHERE opportunity_id = ? ORDER BY field',
      [id],
    );
    for (const f of facts) console.log(`     fact ${f.field.padEnd(18)} ${f.kind.padEnd(14)} ${f.updated_at ?? ''} ${f.value.replace(/\s+/g, ' ').slice(0, 160)}`);
    const needs = await getDb().all<{ state: string; request_key: string | null; blocked_action: string; created_at: string }>(
      'SELECT state, request_key, blocked_action, created_at FROM cash_needs WHERE opportunity_id = ? ORDER BY created_at DESC LIMIT 12',
      [id],
    );
    for (const n of needs) console.log(`     need ${n.state.padEnd(9)} ${n.created_at} ${(n.request_key ?? '').slice(0, 60)} | ${n.blocked_action.replace(/\s+/g, ' ').slice(0, 110)}`);
  }
}

async function grantHolds(): Promise<void> {
  /*
   * What occupies each research grant's at-once slots (glass ball 2, 2026-12-04). Goal research rounds close
   * ABANDONED when their idea never launches "behind a full research grant"; this reads what the grant is full of:
   * the live MISSION holds, by the state of the mission holding each, its age, and what it waits on.
   * Read-only.
   */
  const now = new Date().toISOString();
  const goals = await getDb().all<{ id: string; project_id: string; name: string; max_concurrent: number; live: number }>(
    `SELECT g.id AS id, g.project_id AS project_id, g.name AS name, g.max_concurrent AS max_concurrent,
            (SELECT COUNT(*) FROM russell_budget_reservations r WHERE r.goal_id = g.id AND r.kind = 'MISSION' AND r.state = 'HELD' AND r.expires_at > ?) AS live
       FROM russell_goals g ORDER BY live DESC`,
    [now],
  );
  console.log(`DIAGNOSE: grant-holds at ${now}`);
  for (const g of goals.filter((x) => Number(x.live) > 0 || Number(x.max_concurrent) > 0).slice(0, 12)) {
    console.log(`  grant ${g.id} (${g.name.slice(0, 60)}) project ${g.project_id}: live ${g.live} / cap ${g.max_concurrent}`);
    const rows = await getDb().all<{ state: string; waiting_on: string | null; n: number; oldest: string; newest: string; expires_min: string; expires_max: string }>(
      `SELECT COALESCE(m.state, '(no mission)') AS state, SUBSTR(COALESCE(m.waiting_on, ''), 1, 80) AS waiting_on, COUNT(*) AS n,
              MIN(r.created_at) AS oldest, MAX(r.created_at) AS newest, MIN(r.expires_at) AS expires_min, MAX(r.expires_at) AS expires_max
         FROM russell_budget_reservations r
         LEFT JOIN russell_missions m ON m.reservation_id = r.id
        WHERE r.goal_id = ? AND r.kind = 'MISSION' AND r.state = 'HELD' AND r.expires_at > ?
        GROUP BY COALESCE(m.state, '(no mission)'), SUBSTR(COALESCE(m.waiting_on, ''), 1, 80)
        ORDER BY n DESC`,
      [g.id, now],
    );
    for (const r of rows) console.log(`    ${String(r.n).padStart(4)}  mission ${r.state}${r.waiting_on ? ` waiting on "${r.waiting_on}"` : ''}; held since ${r.oldest}..${r.newest}; expires ${r.expires_min}..${r.expires_max}`);
  }
  const rounds = await getDb().all<{ state: string; n: number }>(
    `SELECT state AS state, COUNT(*) AS n FROM cash_discovery_rounds WHERE opened_at >= ? GROUP BY state`,
    [new Date(Date.now() - 7 * 86_400_000).toISOString()],
  ).catch(() => []);
  console.log(`  discovery rounds opened in 7 days: ${rounds.map((r) => `${r.state} ${r.n}`).join(', ') || 'none'}`);
}

async function abandonedCauses(): Promise<void> {
  /*
   * Why goal research rounds close ABANDONED (glass ball 2, 2026-12-04: 27 abandoned rounds across two goals in 7 days,
   * dfx_146d361256f7 and dfx_ef2113b08964, "cause: null"). Reads the causes the stop events already recorded and sorts
   * them with the same classifier the operator uses (`abandonedFailureClass`). Read-only.
   */
  const { abandonedFailureClass } = await import('../server/services/cash/discovery.ts');
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const rows = await getDb().all<{ detail: string | null; created_at: string }>(
    `SELECT detail, created_at FROM cash_events WHERE kind = 'CASH_DISCOVERY_ROUND_STOPPED' AND created_at >= ? ORDER BY created_at DESC`,
    [since],
  );
  const byClass = new Map<string, number>();
  const byCause = new Map<string, { n: number; goal: Set<string>; last: string }>();
  for (const r of rows) {
    let d: Record<string, unknown> = {};
    try { d = typeof r.detail === 'string' ? (JSON.parse(r.detail) as Record<string, unknown>) : ((r.detail ?? {}) as Record<string, unknown>); } catch { /* unreadable detail */ }
    if (d.to !== undefined && d.to !== 'ABANDONED') continue;
    const cause = typeof d.cause === 'string' && d.cause ? d.cause : '(no cause recorded)';
    const cls = abandonedFailureClass(cause);
    byClass.set(cls, (byClass.get(cls) ?? 0) + 1);
    const key = cause.slice(0, 160);
    const e = byCause.get(key) ?? { n: 0, goal: new Set<string>(), last: r.created_at };
    e.n += 1;
    const bucket = typeof d.bucketId === 'string' ? d.bucketId : '';
    const goal = /goal-(wst_[0-9a-f]+)/.exec(bucket)?.[1];
    if (goal) e.goal.add(goal);
    byCause.set(key, e);
  }
  console.log(`DIAGNOSE: abandoned-causes since ${since}: ${rows.length} stop event(s)`);
  console.log(`  by class: ${[...byClass].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(', ') || 'none'}`);
  for (const [cause, e] of [...byCause].sort((a, b) => b[1].n - a[1].n).slice(0, 25)) {
    console.log(`  ${String(e.n).padStart(4)}  ${cause}${e.goal.size ? `  [goals ${[...e.goal].join(', ')}]` : ''}  last ${e.last}`);
  }
  const latest = await getDb().get<{ summary: string; created_at: string }>(
    `SELECT summary, created_at FROM cash_events WHERE kind = 'CASH_DISCOVERY_ABANDONED_DIAGNOSIS' ORDER BY created_at DESC LIMIT 1`,
  );
  if (latest) console.log(`  latest diagnosis event ${latest.created_at}: ${latest.summary}`);
}

async function archiveRejections(): Promise<void> {
  /*
   * Glass ball 2, 2026-12-04: 174 of 340 stopped discovery rounds were recorded ARCHIVE_ANSWERED. Read-only: every
   * ABANDONED round whose idea is REJECTED, grouped by what decided the idea (judgment.decidedBy — only ARCHIVE is an
   * archive answer), with the claims cited as answering it. The first reading found all 165 decided by COMPILER.
   */
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const rows = await getDb().all<{ id: string; bucket_id: string; candidate_id: string; title: string; statement: string; reason: string | null; supporting: string; judgment: string }>(
    `SELECT r.id AS id, r.bucket_id AS bucket_id, r.candidate_id AS candidate_id, c.title AS title, c.statement AS statement,
            c.reason AS reason, c.supporting AS supporting, c.judgment AS judgment
       FROM cash_discovery_rounds r JOIN russell_candidates c ON c.id = r.candidate_id
      WHERE r.state = 'ABANDONED' AND c.state = 'REJECTED' AND r.opened_at >= ?
      ORDER BY r.opened_at DESC`,
    [since],
  );
  const citations = new Map<string, number>();
  const bySet = new Map<string, number>();
  for (const r of rows) {
    let ids: string[] = [];
    try { ids = JSON.parse(r.supporting) as string[]; } catch { /* unreadable */ }
    for (const id of new Set(ids)) citations.set(id, (citations.get(id) ?? 0) + 1);
    const key = [...new Set(ids)].sort().join(',');
    bySet.set(key, (bySet.get(key) ?? 0) + 1);
  }
  console.log(`DIAGNOSE: archive-rejections since ${since}: ${rows.length} rejected round idea(s), ${citations.size} distinct cited claim(s), ${bySet.size} distinct cited set(s)`);
  const top = [...citations].sort((a, b) => b[1] - a[1]).slice(0, 12);
  for (const [id, n] of top) {
    const claim = await getDb().get<{ claim: string; source_url: string | null }>(
      `SELECT claim, source_url FROM research_claims WHERE id = ?`, [id],
    ).catch(() => undefined);
    console.log(`  cited by ${String(n).padStart(3)} idea(s): ${id} ${claim ? `"${claim.claim.slice(0, 220)}" <${claim.source_url ?? '-'}>` : '(not a research claim)'}`);
  }
  const refusals = new Map<string, number>();
  for (const r of rows) {
    let j: Record<string, unknown> = {};
    try { j = JSON.parse(r.judgment) as Record<string, unknown>; } catch { /* unreadable */ }
    const key = `${String(j.decidedBy ?? '-')}: ${String(j.refusal ?? r.reason ?? '-').replace(/\s+/g, ' ').slice(0, 260)}`;
    refusals.set(key, (refusals.get(key) ?? 0) + 1);
  }
  for (const [why, n] of [...refusals].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${String(n).padStart(4)}  ${why}`);
  for (const r of rows.slice(0, 3)) {
    let j: Record<string, unknown> = {};
    try { j = JSON.parse(r.judgment) as Record<string, unknown>; } catch { /* unreadable */ }
    console.log(`  - ${r.id} ${r.bucket_id} cand ${r.candidate_id} decidedBy=${String(j.decidedBy ?? '-')} considered=${String(j.claimsConsidered ?? '-')}`);
    console.log(`      title: ${r.title.slice(0, 200)}`);
    console.log(`      statement: ${r.statement.replace(/\s+/g, ' ').slice(0, 400)}`);
    console.log(`      supporting: ${r.supporting.slice(0, 300)}`);
  }
}

async function planFreshness(): Promise<void> {
  /*
   * Glass ball 1, 2026-12-04: the stored plan of wst_2e937999 stayed at 06:07Z while a production read at 11:39Z
   * concluded differently (another candidate, committee FAIL to PASS). The goal tick re-reads a goal every 30 minutes
   * after its last reading row or scenario run. Read-only: for each live goal with a target, the last stored
   * reading, the last scenario runs of its models and how they ended, and the last plan-read events.
   */
  const now = new Date().toISOString();
  console.log(`DIAGNOSE: plan-freshness at ${now}`);
  /*
   * A read whose conclusion equals the stored one writes no row, and a run on a newly saved model is linked to no
   * reading, so "no new row" does not show the tick stopped reading (2026-12-04, after #1593). What the pass did in the
   * last hour, whatever it concluded: scenario runs on any model, degraded events by stage, and the cycle's last error.
   */
  const hour = new Date(Date.now() - 3_600_000).toISOString();
  const allRuns = await getDb().all<{ state: string; n: number | string; last: string }>(
    `SELECT state, COUNT(*) AS n, MAX(started_at) AS last FROM scenario_runs WHERE started_at > ? GROUP BY state`, [hour],
  );
  console.log(`  last hour: scenario runs ${allRuns.map((r) => `${r.state} ${r.n} (last ${r.last})`).join('; ') || 'none'}`);
  const degraded = await getDb().all<{ entity_id: string | null; payload: string; created_at: string }>(
    `SELECT entity_id, payload, created_at FROM project_events WHERE event_type = 'GOAL_PLAN_DEGRADED' AND created_at > ? ORDER BY created_at DESC LIMIT 20`, [hour],
  );
  for (const d of degraded) console.log(`  degraded ${d.created_at} ${d.entity_id ?? '-'} ${d.payload.slice(0, 220)}`);
  // The same, by hour over the last day: whether reading stopped at a time (10:26Z) or was never measured by rows.
  const day = new Date(Date.now() - 86_400_000).toISOString();
  const runHours = await getDb().all<{ h: string; n: number | string }>(
    `SELECT SUBSTR(started_at, 1, 13) AS h, COUNT(*) AS n FROM scenario_runs WHERE started_at > ? GROUP BY SUBSTR(started_at, 1, 13) ORDER BY h`, [day],
  );
  const rowHours = await getDb().all<{ h: string; n: number | string }>(
    `SELECT SUBSTR(created_at, 1, 13) AS h, COUNT(*) AS n FROM goal_plan_readings WHERE created_at > ? GROUP BY SUBSTR(created_at, 1, 13) ORDER BY h`, [day],
  );
  const degradedHours = await getDb().all<{ h: string; n: number | string; goals: number | string }>(
    `SELECT SUBSTR(created_at, 1, 13) AS h, COUNT(*) AS n, COUNT(DISTINCT entity_id) AS goals FROM project_events
      WHERE event_type = 'GOAL_PLAN_DEGRADED' AND created_at > ? GROUP BY SUBSTR(created_at, 1, 13) ORDER BY h`, [day],
  );
  const hours = [...new Set([...runHours, ...rowHours, ...degradedHours].map((r) => r.h))].sort();
  console.log('  by hour (UTC): scenario runs · reading rows · degraded events (goals)');
  for (const h of hours) {
    const d = degradedHours.find((r) => r.h === h);
    console.log(`    ${h}:00  ${runHours.find((r) => r.h === h)?.n ?? 0} · ${rowHours.find((r) => r.h === h)?.n ?? 0} · ${d?.n ?? 0} (${d?.goals ?? 0})`);
  }
  const cycle = await getDb().get<{ last_ran_at: string | null; last_error: string | null }>(
    `SELECT last_ran_at, last_error FROM russell_cycle LIMIT 1`,
  );
  console.log(`  russell cycle last ran ${cycle?.last_ran_at ?? '-'}: ${cycle?.last_error?.slice(0, 600) ?? 'no error'}`);
  const goals = await getDb().all<{ id: string; title: string; paused_at: string | null }>(
    `SELECT w.id AS id, w.title AS title, w.paused_at AS paused_at FROM workstreams w
      WHERE w.cancelled_at IS NULL AND w.archived_at IS NULL AND EXISTS (SELECT 1 FROM goal_plan_readings g WHERE g.workstream_id = w.id)
      ORDER BY w.id`,
  ).catch((error: unknown) => { console.log(`  goals unreadable: ${String((error as Error)?.message ?? error)}`); return []; });
  for (const g of goals) {
    const last = await getDb().get<{ at: string; model: string | null }>(
      `SELECT created_at AS at, scenario_model_id AS model FROM goal_plan_readings WHERE workstream_id = ? ORDER BY created_at DESC LIMIT 1`, [g.id],
    );
    const runs = await getDb().all<{ state: string; n: number | string; last: string; failure: string | null }>(
      `SELECT r.state AS state, COUNT(*) AS n, MAX(r.started_at) AS last, MAX(SUBSTR(COALESCE(r.failure, ''), 1, 160)) AS failure
         FROM scenario_runs r WHERE r.model_id IN (SELECT DISTINCT scenario_model_id FROM goal_plan_readings WHERE workstream_id = ?)
          AND r.started_at > ? GROUP BY r.state`,
      [g.id, new Date(Date.now() - 12 * 3_600_000).toISOString()],
    );
    console.log(`  ${g.id}${g.paused_at ? ' (paused)' : ''} last row ${last?.at ?? '-'} · runs 12h: ${runs.map((r) => `${r.state} ${r.n} (last ${r.last}${r.failure ? `: ${r.failure}` : ''})`).join('; ') || 'none'} · ${g.title.slice(0, 60)}`);
  }
}

async function engineeringFailures(): Promise<void> {
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const rows = await getDb().all<{ operation: string | null; kind: string; n: number | string; last: string }>(
    `SELECT operation, kind, COUNT(*) AS n, MAX(last_at) AS last FROM failure_events
      WHERE cycle = 'ENGINEERING' AND last_at > ? AND kind NOT IN ('CHECKED','ALLOWED') GROUP BY operation, kind ORDER BY MAX(last_at) DESC`,
    [since],
  );
  console.log(`DIAGNOSE: engineering-failures since ${since} (${rows.length} operation/kind pairs)`);
  for (const r of rows) console.log(`  ${String(r.kind).padEnd(13)} ${String(r.operation ?? '-').padEnd(34)} n=${r.n} last=${r.last}`);
  const recent = await getDb().all<{ kind: string; operation: string | null; failure_code: string | null; work_ref: string | null; last_at: string }>(
    `SELECT kind, operation, failure_code, work_ref, last_at FROM failure_events
      WHERE cycle = 'ENGINEERING' AND last_at > ? AND kind NOT IN ('CHECKED','ALLOWED') ORDER BY last_at DESC LIMIT 40`,
    [since],
  );
  for (const r of recent) console.log(`    ${r.last_at} ${r.kind} ${r.operation ?? '-'} ${r.failure_code ?? '-'} ${r.work_ref ?? '-'}`);
}

async function backlogRetirements(): Promise<void> {
  /*
   * Glass ball 2, 2026-12-04: goal discovery rounds end ABANDONED because their idea is retired unlaunched
   * (IDEA_RETIRED_UNLAUNCHED:JUDGED_BY_COMPILER). Read-only: every RESEARCH_BACKLOG_RETIRED event of the last day, each
   * retired idea joined to the round it was asked for, grouped by the sweep's reason and the round's kind, with the
   * kept idea that a DUPLICATE was measured against (same project and title, older) and whether that one ever launched.
   */
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const events = await getDb().all<{ project_id: string; payload: string; created_at: string }>(
    `SELECT project_id, payload, created_at FROM project_events WHERE event_type = 'RESEARCH_BACKLOG_RETIRED' AND created_at >= ? ORDER BY created_at`,
    [since],
  );
  const retired: { id: string; reason: string; at: string }[] = [];
  for (const e of events) {
    let p: { ideas?: { id: string; reason: string }[] } = {};
    try { p = JSON.parse(e.payload) as typeof p; } catch { /* unreadable */ }
    for (const one of p.ideas ?? []) retired.push({ id: one.id, reason: one.reason, at: e.created_at });
  }
  console.log(`DIAGNOSE: backlog-retirements since ${since}: ${events.length} sweep event(s), ${retired.length} retired idea(s)`);
  const groups = new Map<string, number>();
  const samples: string[] = [];
  const plain: string[] = [];
  // When each goal round's DUPLICATE retirement happened, by hour: a fix is verified by the hours after its deploy.
  const byHour = new Map<string, number>();
  for (const one of [...retired].reverse()) {
    const idea = await getDb().get<{ project_id: string; title: string; created_at: string }>(
      `SELECT project_id, title, created_at FROM russell_candidates WHERE id = ?`, [one.id],
    );
    const round = await getDb().get<{ bucket_id: string; state: string; opened_at: string }>(
      `SELECT bucket_id, state, opened_at FROM cash_discovery_rounds WHERE candidate_id = ?`, [one.id],
    );
    const kind = !round ? 'no round' : round.bucket_id.startsWith('goal-') ? 'goal round' : 'discovery round';
    const key = `${one.reason} · ${kind}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
    if (one.reason === 'DUPLICATE' && kind === 'goal round') byHour.set(one.at.slice(0, 13), (byHour.get(one.at.slice(0, 13)) ?? 0) + 1);
    if (one.reason === 'DUPLICATE' && !round && idea && plain.length < 8) plain.push(`  ${one.at} ${one.id} "${idea.title.slice(0, 90)}" asked ${idea.created_at}`);
    if (one.reason === 'DUPLICATE' && round && idea && samples.length < 8) {
      const kept = await getDb().get<{ id: string; created_at: string; missions: number; bucket_id: string | null }>(
        `SELECT c.id, c.created_at,
                (SELECT COUNT(*) FROM russell_missions m WHERE m.candidate_id = c.id) AS missions,
                (SELECT r.bucket_id FROM cash_discovery_rounds r WHERE r.candidate_id = c.id) AS bucket_id
           FROM russell_candidates c
          WHERE c.project_id = ? AND LOWER(TRIM(c.title)) = LOWER(TRIM(?)) AND c.id <> ? AND c.created_at <= ?
          ORDER BY c.created_at LIMIT 1`,
        [idea.project_id, idea.title, one.id, idea.created_at],
      );
      const ageMin = Math.round((Date.parse(one.at) - Date.parse(idea.created_at)) / 60_000);
      samples.push(`  ${one.at} ${one.id} "${idea.title.slice(0, 70)}" bucket ${round.bucket_id} round ${round.state}, retired ${ageMin} min after it was asked; kept ${kept ? `${kept.id} (bucket ${kept.bucket_id ?? '-'}, ${kept.missions} mission(s))` : 'none found'}`);
    }
  }
  for (const [k, n] of [...groups].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${k}`);
  console.log('  goal-round DUPLICATE retirements by hour (UTC):');
  for (const [h, n] of [...byHour].sort()) console.log(`    ${h}:00  ${n}`);
  console.log('  goal-round DUPLICATE samples, newest first:');
  for (const line of samples) console.log(line);
  console.log('  no-round DUPLICATE samples, newest first:');
  for (const line of plain) console.log(line);
}

async function poolHolders(): Promise<void> {
  /*
   * Glass ball 1, 2026-12-04: goal plan reads fell from 10-28 an hour to 2-4 from 07:00Z, the throttled rate, while the
   * pool reported 8/8 connections in use and up to 27 callers waiting. Read-only: what holds this database's
   * connections, sampled every 15 s for five minutes from pg_stat_activity, grouped by state, wait and statement, with
   * the longest-held one each time. Raising the pool size is refused as a remedy (database.ts): the holder is the finding.
   */
  const samples = Number(process.env['DIAG_SAMPLES'] ?? '20');
  const groups = new Map<string, { seen: number; maxSec: number }>();
  console.log(`DIAGNOSE: pool-holders, ${samples} samples 15 s apart`);
  for (let i = 0; i < samples; i += 1) {
    const rows = await getDb().all<{ state: string | null; wait: string | null; app: string | null; sec: number | string | null; query: string | null }>(
      `SELECT state, COALESCE(wait_event_type || ':' || wait_event, '') AS wait, application_name AS app,
              EXTRACT(EPOCH FROM (now() - COALESCE(query_start, backend_start)))::int AS sec, SUBSTR(query, 1, 160) AS query
         FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'`,
    );
    const busy = rows.filter((r) => r.state !== 'idle');
    const longest = [...busy].sort((a, b) => Number(b.sec ?? 0) - Number(a.sec ?? 0))[0];
    console.log(`  ${new Date().toISOString()} connections ${rows.length}, not idle ${busy.length}${longest ? `; longest ${longest.sec}s ${longest.state} ${longest.wait} ${String(longest.query).replace(/\s+/g, ' ').slice(0, 120)}` : ''}`);
    for (const r of rows) {
      const key = `${r.state ?? '-'} | ${r.wait || '-'} | ${r.app || '-'} | ${String(r.query ?? '').replace(/\s+/g, ' ').slice(0, 110)}`;
      const g = groups.get(key) ?? { seen: 0, maxSec: 0 };
      g.seen += 1;
      g.maxSec = Math.max(g.maxSec, Number(r.sec ?? 0));
      groups.set(key, g);
    }
    if (i < samples - 1) await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  console.log('  connection-samples · longest s · state | wait | application | statement');
  for (const [k, g] of [...groups].sort((a, b) => b[1].seen - a[1].seen).slice(0, 40)) console.log(`    ${String(g.seen).padStart(4)} · ${String(g.maxSec).padStart(6)} · ${k}`);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  await initDatabase();
  try {
    if (command === 'query-times') await queryTimes();
    else if (command === 'restarts') await restarts();
    else if (command === 'liveness') await liveness();
    else if (command === 'fragment-failures') await fragmentFailures();
    else if (command === 'operator-runs') await operatorRuns();
    else if (command === 'free-lane-yield') await freeLaneYield();
    else if (command === 'lane-capacity') await laneCapacity();
    else if (command === 'gpu-answers') await gpuAnswers();
    else if (command === 'heap-sources') await heapSources();
    else if (command === 'heap-profile') await heapProfile();
    else if (command === 'row-bytes') await rowBytes();
    else if (command === 'accepted-by-producer') await acceptedByProducer();
    else if (command === 'routing-why') await routingWhy(process.argv[3] ?? '');
    else if (command === 'bin-gates') await binGates(process.argv[3] ?? '');
    else if (command === 'idle-why') await idleWhy();
    else if (command === 'execution-check') await executionCheck();
    else if (command === 'stale-ready') await staleReady();
    else if (command === 'engineering-failures') await engineeringFailures();
    else if (command === 'grant-holds') await grantHolds();
    else if (command === 'unpriced-openings') await unpricedOpenings();
    else if (command === 'abandoned-causes') await abandonedCauses();
    else if (command === 'archive-rejections') await archiveRejections();
    else if (command === 'plan-freshness') await planFreshness();
    else if (command === 'backlog-retirements') await backlogRetirements();
    else if (command === 'pool-holders') await poolHolders();
    else throw new Error('usage: diagnose-readings.ts query-times|fragment-failures|operator-runs|free-lane-yield|bin-gates <bin>');
  } finally {
    await closeDatabase();
  }
}

await main();
