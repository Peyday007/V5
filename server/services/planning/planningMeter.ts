/**
 * The planning report: time, progress, compute, money, forecast, findings and repairs for one goal, read from the
 * rows Brain already keeps (queue items, planning events, the continuation, the GPU supervisor's samples) and judged
 * by the pure `domain/planningCycle.ts`. Reads only, except `recordPlanningForecast`, which appends one
 * PLANNING_FORECAST event when the forecast changed, so later finishes can measure the estimate's bias.
 */
import { getDb } from '../../db/database.ts';
import { getWorkstream, recordWorkstreamEvent, workstreamEventsOfKind } from '../../repos/register.ts';
import type { DurationSample } from '../../domain/deadlinePlan.ts';
import { digestOf } from '../../domain/sessionPlanning.ts';
import {
  ACTION_WORK,
  planningMeter,
  repairsAcross,
  routeFinding,
  type Finding,
  type MeterInput,
  type MeterItem,
  type RoutedFinding,
} from '../../domain/planningCycle.ts';

const SINCE_EVER = '1970-01-01T00:00:00.000Z';
const DAY = 86_400_000;
/** The queue kinds the meter measures, and which work types measure each. */
const KIND_TYPES: Record<string, string[]> = {
  PLAN_REVIEW: ['PLAN_REVIEW'],
  PLAN_VERIFY: ['PLAN_VERIFY'],
  PLAN_CONTINUE: ['PLAN_CONTINUE'],
  RESEARCH: ['RESEARCH_FRAGMENT'],
};
export const PLANNING_FORECAST_EVENT = 'PLANNING_FORECAST';

const n = (x: unknown) => Number(x ?? 0) || 0;
const parse = (p: unknown): Record<string, unknown> => (typeof p === 'string' ? (JSON.parse(p || '{}') as Record<string, unknown>) : ((p ?? {}) as Record<string, unknown>));

async function goalItems(goalId: string, projectId: string): Promise<MeterItem[]> {
  const rows = await getDb().all<{ id: string; work_type: string; state: string; created_at: string; leased_at: string | null; completed_at: string | null; attempt_count: number | string; worker_id: string | null; failure_category: string | null; payload: unknown }>(
    `SELECT id, work_type, state, created_at, leased_at, completed_at, attempt_count, worker_id, failure_category, payload FROM work_items WHERE project_id = ? AND payload LIKE ?`,
    [projectId, `%${goalId}%`],
  );
  const items = rows
    .filter((r) => parse(r.payload)['goalId'] === goalId)
    .map((r): MeterItem => ({ id: r.id, workType: r.work_type, state: r.state, createdAt: r.created_at, leasedAt: r.leased_at, completedAt: r.completed_at, attempts: n(r.attempt_count), workerId: r.worker_id, failure: r.failure_category }));
  // Every lease each item had, from the bin events: a claim, then the terminal, release or expiry that ended it.
  const leases = await leaseHistory(items.map((i) => i.id));
  return items.map((i) => (leases.has(i.id) ? { ...i, leases: leases.get(i.id)! } : i));
}

/** Lease history per work item (bin_events): each claim paired with the event that ended its lease, with held time. */
export async function leaseHistory(ids: readonly string[]): Promise<Map<string, NonNullable<MeterItem['leases']>>> {
  const out = new Map<string, NonNullable<MeterItem['leases']>>();
  for (let at = 0; at < ids.length; at += 200) {
    const batch = ids.slice(at, at + 200);
    if (!batch.length) continue;
    const rows = await getDb().all<{ work_item_id: string; event_type: string; at: string; lease_id: string | null; duration_ms: number | string | null; outcome: string | null }>(
      `SELECT work_item_id, event_type, at, lease_id, duration_ms, outcome FROM bin_events
        WHERE work_item_id IN (${batch.map(() => '?').join(',')}) AND event_type IN ('BIN_ITEM_CLAIMED', 'BIN_TERMINAL', 'BIN_RELEASED', 'BIN_LEASE_EXPIRED')
        ORDER BY at`,
      batch,
    ).catch(() => []);
    const byItem = new Map<string, typeof rows>();
    for (const r of rows) byItem.set(r.work_item_id, [...(byItem.get(r.work_item_id) ?? []), r]);
    for (const [id, events] of byItem) {
      const leases: NonNullable<MeterItem['leases']>[number][] = [];
      for (const claim of events.filter((e) => e.event_type === 'BIN_ITEM_CLAIMED')) {
        const end = events.find((e) => e.event_type !== 'BIN_ITEM_CLAIMED' && e.at >= claim.at && (!claim.lease_id || !e.lease_id || e.lease_id === claim.lease_id));
        leases.push({ claimedAt: claim.at, endedAt: end?.at ?? null, heldMs: end && end.duration_ms !== null ? n(end.duration_ms) : null, outcome: end ? `${end.event_type}${end.outcome ? `:${end.outcome}` : ''}` : 'OPEN' });
      }
      if (leases.length) out.set(id, leases);
    }
  }
  return out;
}

/**
 * Completed queue rows of the planning kinds across every goal, last 30 days: worker-held durations (the last lease,
 * so an item with retries is a failed sample whose earlier attempts are not counted as success) and queue waits
 * (created → first claim, items claimed once). Historical worker identities are NOT capacity: capacity is read from
 * the pools now (`poolsNow`).
 */
export async function planningDurationSamples(now: Date): Promise<{ samples: DurationSample[]; queueSamples: { kind: string; minutes: number }[] }> {
  const from = new Date(now.getTime() - 30 * DAY).toISOString();
  const types = Object.values(KIND_TYPES).flat();
  const rows = await getDb().all<{ work_type: string; state: string; created_at: string; leased_at: string | null; completed_at: string | null; attempt_count: number | string }>(
    `SELECT work_type, state, created_at, leased_at, completed_at, attempt_count FROM work_items
      WHERE work_type IN (${types.map(() => '?').join(',')}) AND state IN ('SUCCEEDED', 'FAILED') AND completed_at >= ? AND leased_at IS NOT NULL
      ORDER BY completed_at DESC LIMIT 2000`,
    [...types, from],
  );
  const kindOf = (t: string) => Object.entries(KIND_TYPES).find(([, ts]) => ts.includes(t))?.[0] ?? t;
  const samples: DurationSample[] = rows
    .filter((r) => r.completed_at && r.leased_at)
    .map((r) => ({ kind: kindOf(r.work_type), minutes: Math.max(0, (Date.parse(r.completed_at!) - Date.parse(r.leased_at!)) / 60_000), failed: r.state === 'FAILED' || n(r.attempt_count) > 1, source: `work_items ${r.work_type} (last lease)` }));
  const queueSamples = rows
    .filter((r) => r.leased_at && n(r.attempt_count) <= 1)
    .map((r) => ({ kind: kindOf(r.work_type), minutes: Math.max(0, (Date.parse(r.leased_at!) - Date.parse(r.created_at)) / 60_000) }));
  return { samples, queueSamples };
}

/**
 * Each pool's capacity, running and waiting work now, from the engineering watchdog's reading (bounded). A one-shot
 * process (the `goals report` command) holds no earlier reading, so it passes a longer bound; when no reading comes
 * the watchdog's own reason is the source, so the report names why capacity is UNKNOWN (production, 2026-11-30: a
 * fresh process timed out at the 20 s interactive bound and said only "unavailable").
 */
export async function poolsNow(
  boundMs?: number,
  read?: () => Promise<import('../engineering/watchdog.ts').PoolReading[]>,
): Promise<{ pools: MeterInput['pools']; source: string }> {
  const { utilizationWithin } = await import('../engineering/watchdog.ts');
  let failure: string | null = null;
  const reading = await utilizationWithin(boundMs, read).catch((error: unknown) => {
    failure = String((error as Error)?.message ?? error).slice(0, 200);
    return null;
  });
  const pools: Record<string, { capacity: number; running: number; waiting: number }> = {};
  for (const p of reading?.pools ?? []) if (p.pool === 'ROUTINES' || p.pool === 'FREE_LANE') pools[p.pool] = { capacity: p.capacity, running: p.running, waiting: p.waiting };
  return {
    pools,
    source: reading?.pools
      ? `engineering watchdog utilization (${reading.source}, read ${reading.readAt ?? 'now'})`
      : `engineering watchdog utilization unavailable: ${reading?.note ?? failure ?? 'no reading'}`,
  };
}

/** Every finding the goal's checks and reviews recorded, routed to its return path, per revision in order. */
async function routedFindings(goalId: string): Promise<{ routed: RoutedFinding[]; byRevision: { revisionId: string; at: string; findings: RoutedFinding[] }[] }> {
  const checks = (await workstreamEventsOfKind(goalId, 'PLANNING_CHECK', SINCE_EVER, 500)).reverse();
  const reviews = (await workstreamEventsOfKind(goalId, 'PLANNING_REVIEW', SINCE_EVER, 500)).reverse();
  const byRevision = new Map<string, { revisionId: string; at: string; findings: RoutedFinding[] }>();
  for (const e of checks) {
    const d = e.detail as { revisionId?: string; problems?: { code: string; detail: string; basis?: string }[]; brain?: { financial?: { status?: string; grounds?: { basis: string; detail: string }[] } } };
    const revisionId = d.revisionId ?? null;
    if (!revisionId) continue;
    // The pending check precedes the completed one; the latest check of a revision is what it was found to have.
    if (d.brain?.financial?.status === 'EVALUATION_PENDING') continue;
    const findings: Finding[] = [
      ...(d.problems ?? []).map((p) => ({ origin: 'CHECK' as const, code: p.code, basis: p.basis ?? null, detail: p.detail, revisionId, at: e.createdAt })),
      ...(d.brain?.financial?.grounds ?? []).map((g) => ({ origin: 'FORECAST' as const, code: `FORECAST_${g.basis}`, basis: g.basis, detail: g.detail, revisionId, at: e.createdAt })),
    ];
    byRevision.set(revisionId, { revisionId, at: e.createdAt, findings: findings.map(routeFinding) });
  }
  for (const e of reviews) {
    const review = e.detail['review'] as { revisionId?: string } | undefined;
    const conditions = (e.detail['conditions'] as { link: string; basis: string; field: string; why: string }[] | undefined) ?? [];
    const rev = review?.revisionId ? byRevision.get(review.revisionId) : undefined;
    if (!rev) continue;
    rev.findings.push(...conditions.map((c) => routeFinding({ origin: 'REVIEW', code: c.link, basis: c.basis, detail: `${c.field}: ${c.why}`, revisionId: rev.revisionId, at: e.createdAt })));
  }
  const ordered = [...byRevision.values()].sort((a, b) => a.at.localeCompare(b.at));
  return { routed: ordered.flatMap((r) => r.findings), byRevision: ordered };
}

/** Whether a recorded continuation STATE still lists schedulable work (READY, IN_PROGRESS, or WAITING on a queue item). */
export function stateHasSchedulableWork(detail: Record<string, unknown>): boolean {
  const unfinished = (detail['unfinished'] as { kind: string; state: string; dependency?: { kind?: string } | null }[] | undefined) ?? [];
  return unfinished.some((a) => ACTION_WORK[a.kind] && (a.state === 'READY' || a.state === 'IN_PROGRESS' || (a.state === 'WAITING' && a.dependency?.kind === 'WORK_ITEM')));
}

/**
 * Earlier forecasts measured against exactly what they predicted. A KNOWN_WORK forecast predicted the drain of the
 * schedulable work it listed: its actual is the first later continuation STATE with no schedulable work. An OUTCOME
 * forecast predicted a qualifying plan: its actual is the first later PLANNING_FINAL whose qualification qualifies —
 * a published conditional experiment is not that completion.
 */
async function forecastHistory(): Promise<MeterInput['history']> {
  const rows = await getDb().all<{ workstream_id: string; detail: unknown; created_at: string }>(
    `SELECT workstream_id, detail, created_at FROM workstream_events WHERE kind = ? ORDER BY created_at DESC LIMIT 500`,
    [PLANNING_FORECAST_EVENT],
  );
  const out: { goalId: string; predicts: 'KNOWN_WORK' | 'OUTCOME'; forecastMin: number; actualMin: number }[] = [];
  for (const r of rows) {
    const d = parse(r.detail);
    const predicts = d['predicts'] === 'OUTCOME' ? 'OUTCOME' : d['predicts'] === 'KNOWN_WORK' ? 'KNOWN_WORK' : null;
    // A forecast recorded before 2026-12-01 named no prediction: it cannot be calibrated against anything.
    if (!predicts || typeof d['forecastMin'] !== 'number') continue;
    let actualAt: string | null = null;
    if (predicts === 'KNOWN_WORK') {
      const states = await getDb().all<{ detail: unknown; created_at: string }>(`SELECT detail, created_at FROM workstream_events WHERE workstream_id = ? AND kind = 'PLANNING_CONTINUATION' AND created_at > ? ORDER BY created_at ASC LIMIT 50`, [r.workstream_id, r.created_at]);
      actualAt = states.find((s) => parse(s.detail)['phase'] === 'STATE' && !stateHasSchedulableWork(parse(s.detail)))?.created_at ?? null;
    } else {
      const finals = await getDb().all<{ detail: unknown; created_at: string }>(`SELECT detail, created_at FROM workstream_events WHERE workstream_id = ? AND kind = 'PLANNING_FINAL' AND created_at > ? ORDER BY created_at ASC LIMIT 20`, [r.workstream_id, r.created_at]);
      actualAt = finals.find((f) => (parse(f.detail)['qualification'] as { qualifies?: boolean } | undefined)?.qualifies === true)?.created_at ?? null;
    }
    if (!actualAt) continue;
    out.push({ goalId: r.workstream_id, predicts, forecastMin: d['forecastMin'] as number, actualMin: (Date.parse(actualAt) - Date.parse(r.created_at)) / 60_000 });
  }
  return out;
}

/** Loop durations of goals that reached a qualifying plan: first planning event → the qualifying PLANNING_FINAL. */
async function outcomeDurations(): Promise<number[]> {
  const finals = await getDb().all<{ workstream_id: string; detail: unknown; created_at: string }>(`SELECT workstream_id, detail, created_at FROM workstream_events WHERE kind = 'PLANNING_FINAL' ORDER BY created_at DESC LIMIT 500`);
  const out: number[] = [];
  const seen = new Set<string>();
  for (const f of finals) {
    if (seen.has(f.workstream_id) || (parse(f.detail)['qualification'] as { qualifies?: boolean } | undefined)?.qualifies !== true) continue;
    seen.add(f.workstream_id);
    const first = await getDb().get<{ at: string | null }>(`SELECT MIN(created_at) AS at FROM workstream_events WHERE workstream_id = ? AND kind LIKE 'PLANNING_%'`, [f.workstream_id]);
    if (first?.at) out.push((Date.parse(f.created_at) - Date.parse(first.at)) / 60_000);
  }
  return out;
}

/** The latest recorded planningReliability bench result (evolution_results), or null when none was recorded. */
async function reliabilityReading(): Promise<MeterInput['reliability']> {
  const row = await getDb().get<{ sha: string; metrics_json: string; ran_at: string }>(`SELECT sha, metrics_json, ran_at FROM evolution_results WHERE suite = 'planningReliability' AND hidden = 0 ORDER BY ran_at DESC LIMIT 1`).catch(() => undefined);
  if (!row) return null;
  const metrics = Object.fromEntries(Object.entries(parse(row.metrics_json)).filter(([, v]) => typeof v === 'number')) as Record<string, number>;
  return { metrics, sha: row.sha, ranAt: row.ran_at };
}

/**
 * The last RunPod benchmark, as the research-system work record states it: Brain keeps no bench row, so this cites
 * the run that produced it. Replace it with a row reading once a bench records one.
 */
export const LAST_RECORDED_GPU_BENCH = { recipe: 'qwen3-32b-awq-a40 / qwen3-32b-awq-l40', outcome: 'A40 not ready after 1816 s; L40 out of stock under $0.85/h; WINNER none', costUsd: 0.28, ref: 'cheap-lane run 46401467902, objectives/programs/research-system/WORK-RECORD.md' } as const;

/**
 * The GPU's readings, spend named by its window: the calendar-day (UTC) spend from gpuStatus, and the rolling 24 h
 * from the RUNPOD_POD price samples — read whether or not the GPU is configured now, since past spend is not erased by
 * a disconnect. A window with no samples is UNKNOWN (null), not $0.
 */
export async function gpuReading(now: Date = new Date()): Promise<MeterInput['gpu']> {
  const { readGpuStatus } = await import('../cheap/gpuStatus.ts');
  const status = await readGpuStatus().catch(() => null);
  const { retainedStorageUsdPerMonth } = await import('../cheap/runpodRestore.ts');
  const { readPodSpend } = await import('../cheap/runpodPod.ts');
  const rolling = await readPodSpend(new Date(now.getTime() - DAY).toISOString()).catch(() => null);
  const storage = retainedStorageUsdPerMonth();
  const rolling24h = rolling ? { dollars: rolling.dollars, samples: rolling.samples, unpricedRunningSamples: rolling.unpricedRunningSamples } : null;
  if (!status) return { status: 'UNREAD', usdPerHour: null, calendarDayUsd: null, rolling24h, storageUsdPerMonth: storage, jobsPerRunningHour: null, concurrencyTarget: null, source: 'gpuStatus unreadable' };
  return {
    status: status.configured ? status.pod.status : `NOT_CONFIGURED (pod ${status.pod.status})`,
    usdPerHour: status.pod.costPerHr,
    calendarDayUsd: status.spend.todayUsd,
    rolling24h,
    storageUsdPerMonth: storage,
    jobsPerRunningHour: status.work.jobsPerRunningHour24h,
    concurrencyTarget: status.work.slotTarget,
    source: `gpuStatus (read ${status.readAt})`,
  };
}

/** The whole report for one goal. */
export async function planningReport(goalId: string, now: Date = new Date(), options: { poolReadBoundMs?: number } = {}) {
  const goal = await getWorkstream(goalId);
  if (!goal) throw new Error(`no goal ${goalId}`);
  const projectId = goal.target?.projectId ?? goal.projectId ?? null;
  const { planningState, planningContinuation } = await import('./sessionPlanning.ts');
  const state = await planningState(goalId);
  let continuationError: string | null = null;
  const continuation = await planningContinuation(goalId).catch((error: unknown) => {
    continuationError = String((error as Error)?.message ?? error).slice(0, 300);
    return null;
  });
  const items = projectId ? await goalItems(goalId, projectId) : [];
  const events = (await getDb().all<{ kind: string; created_at: string }>(`SELECT kind, created_at FROM workstream_events WHERE workstream_id = ? AND kind LIKE 'PLANNING_%'`, [goalId])).map((e) => ({ kind: e.kind, at: e.created_at }));
  const { samples, queueSamples } = await planningDurationSamples(now);
  const { routed, byRevision } = await routedFindings(goalId);
  const pools = await poolsNow(options.poolReadBoundMs);
  const windowDays = state.contract?.terms.windowDays ?? null;
  const subscription = Number(process.env['BRAIN_CLAUDE_SUBSCRIPTION_USD_PER_MONTH'] ?? '');
  const finalStance = (state.final ?? state.staleFinal)?.plan?.stance ?? null;
  const input: MeterInput = {
    goalId,
    now: now.toISOString(),
    items,
    events,
    continuation: continuation ? { status: continuation.status, reason: continuation.reason, actions: continuation.actions } : null,
    continuationError,
    contract: state.contract ? { targetCents: state.contract.terms.targetCents, windowDays, deadline: goal.dueAt ?? null } : null,
    readiness: { goalStatus: state.goalStatus, satisfiesGoal: state.satisfiesGoal, currentRevision: state.current?.revisionId ?? null, checkProblems: state.currentCheck?.problems.length ?? 0, publishedStance: finalStance },
    samples,
    queueSamples,
    pools: pools.pools,
    poolsSource: pools.source,
    gpu: await gpuReading(now),
    subscriptionUsdPerMonth: Number.isFinite(subscription) && subscription > 0 ? subscription : null,
    routed,
    repairs: repairsAcross(byRevision),
    history: await forecastHistory(),
    outcomeDurations: await outcomeDurations(),
    reliability: await reliabilityReading(),
    gpuBenchmark: LAST_RECORDED_GPU_BENCH,
  };
  const meter = planningMeter(input);
  // Failure memory, MONITORING: nothing exhausted is counted as satisfied (R23); and the memory's section of the report.
  const exhausted = meter.progress.exhausted ?? [];
  await (await import('../failureMemory/cycles.ts')).reportProgressHonest(goalId, meter.progress.satisfied.map((x) => x.mechanism), [...exhausted.map((x) => x.key), ...exhausted.map((x) => String(x.stillUnresolved))]);
  const { listFailureEvents } = await import('../../repos/failureMemory.ts');
  const { failureMemoryReport } = await import('../../domain/failureMemory.ts');
  const failureMemory = failureMemoryReport(await listFailureEvents({ goalId, limit: 5000 }).catch(() => []), { cycle: 'PLANNING', goalId });
  return { ...meter, failureMemory };
}

/**
 * Append the goal's forecasts when anything material changed: the known-work forecast's tasks, capacity, estimates,
 * dependencies and blockers, and the outcome forecast. Each records what it predicts (KNOWN_WORK or OUTCOME), so it
 * is calibrated against exactly that. Never moves the requested deadline; never records an UNKNOWN as a number.
 */
export async function recordPlanningForecast(goalId: string, now: Date = new Date()): Promise<{ recorded: boolean; forecastMin: number | null }> {
  const report = await planningReport(goalId, now);
  const f = report.forecast;
  if ('error' in f) return { recorded: false, forecastMin: null };
  const key = digestOf({
    known: { kind: f.knownWork.kind, source: f.knownWork.source, path: f.knownWork.criticalPath, bottleneck: f.knownWork.bottleneck },
    outcome: { kind: f.outcome.kind, source: f.outcome.source },
    external: f.externalWaits.map((w) => w.key),
    constraints: f.constraints,
    pools: report.compute.pools,
  });
  const last = (await workstreamEventsOfKind(goalId, PLANNING_FORECAST_EVENT, SINCE_EVER, 1))[0];
  if (last && (last.detail as { key?: string }).key === key) return { recorded: false, forecastMin: null };
  const minutesTo = (at: string | null) => (at ? Math.round((Date.parse(at) - now.getTime()) / 60_000) : null);
  const knownMin = f.knownWork.kind === 'FORECAST' ? minutesTo(f.knownWork.at) : null;
  const outcomeMin = f.outcome.kind === 'FORECAST' ? minutesTo(f.outcome.at) : null;
  const base = { key, requestedDeadline: f.requestedDeadline, externalWaits: f.externalWaits, constraints: f.constraints };
  if (knownMin !== null) {
    await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_FORECAST_EVENT, summary: `Known-work forecast: ${knownMin} min (${f.knownWork.bottleneck ?? 'no bottleneck'})`, detail: { ...base, predicts: 'KNOWN_WORK', forecastMin: knownMin, forecast: f.knownWork }, actorRef: 'brain:planning-meter' });
  }
  if (outcomeMin !== null) {
    await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_FORECAST_EVENT, summary: `Outcome forecast: ${outcomeMin} min (base rate)`, detail: { ...base, predicts: 'OUTCOME', forecastMin: outcomeMin, forecast: f.outcome }, actorRef: 'brain:planning-meter' });
  }
  if (knownMin === null && outcomeMin === null) {
    // Nothing numeric to calibrate, but the change itself (a new blocker, lost capacity) is recorded so it is not suppressed.
    await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_FORECAST_EVENT, summary: `Forecast UNKNOWN: ${f.knownWork.source}`.slice(0, 400), detail: { ...base, predicts: null, knownWork: f.knownWork, outcome: f.outcome }, actorRef: 'brain:planning-meter' });
  }
  return { recorded: true, forecastMin: knownMin };
}
