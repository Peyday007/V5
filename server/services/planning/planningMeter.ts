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
  return rows
    .filter((r) => parse(r.payload)['goalId'] === goalId)
    .map((r) => ({ id: r.id, workType: r.work_type, state: r.state, createdAt: r.created_at, leasedAt: r.leased_at, completedAt: r.completed_at, attempts: n(r.attempt_count), workerId: r.worker_id, failure: r.failure_category }));
}

/** Completed queue rows of the planning kinds across every goal, last 30 days: the measured durations. */
export async function planningDurationSamples(now: Date): Promise<{ samples: DurationSample[]; capacity: Record<string, number> }> {
  const from = new Date(now.getTime() - 30 * DAY).toISOString();
  const week = new Date(now.getTime() - 7 * DAY).toISOString();
  const types = Object.values(KIND_TYPES).flat();
  const rows = await getDb().all<{ work_type: string; state: string; leased_at: string | null; completed_at: string | null; attempt_count: number | string; worker_id: string | null }>(
    `SELECT work_type, state, leased_at, completed_at, attempt_count, worker_id FROM work_items
      WHERE work_type IN (${types.map(() => '?').join(',')}) AND state IN ('SUCCEEDED', 'FAILED') AND completed_at >= ? AND leased_at IS NOT NULL
      ORDER BY completed_at DESC LIMIT 2000`,
    [...types, from],
  );
  const kindOf = (t: string) => Object.entries(KIND_TYPES).find(([, ts]) => ts.includes(t))?.[0] ?? t;
  const samples: DurationSample[] = rows
    .filter((r) => r.completed_at && r.leased_at)
    .map((r) => ({ kind: kindOf(r.work_type), minutes: Math.max(0, (Date.parse(r.completed_at!) - Date.parse(r.leased_at!)) / 60_000), failed: r.state === 'FAILED' || n(r.attempt_count) > 1, source: `work_items ${r.work_type}` }));
  const capacity: Record<string, number> = {};
  for (const kind of Object.keys(KIND_TYPES)) {
    capacity[kind] = new Set(rows.filter((r) => kindOf(r.work_type) === kind && r.worker_id && (r.completed_at ?? '') >= week).map((r) => r.worker_id)).size;
  }
  return { samples, capacity };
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

/** Finished goals' earlier forecasts against what actually happened. */
async function forecastHistory(): Promise<MeterInput['history']> {
  const rows = await getDb().all<{ workstream_id: string; detail: unknown; created_at: string }>(
    `SELECT workstream_id, detail, created_at FROM workstream_events WHERE kind = ? ORDER BY created_at DESC LIMIT 500`,
    [PLANNING_FORECAST_EVENT],
  );
  const out: { goalId: string; forecastMin: number; actualMin: number }[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.workstream_id)) continue;
    const final = await getDb().get<{ created_at: string }>(`SELECT created_at FROM workstream_events WHERE workstream_id = ? AND kind = 'PLANNING_FINAL' AND created_at > ? ORDER BY created_at ASC LIMIT 1`, [r.workstream_id, r.created_at]);
    const d = parse(r.detail);
    if (!final || typeof d['forecastMin'] !== 'number') continue;
    seen.add(r.workstream_id);
    out.push({ goalId: r.workstream_id, forecastMin: d['forecastMin'] as number, actualMin: (Date.parse(final.created_at) - Date.parse(r.created_at)) / 60_000 });
  }
  return out;
}

export async function gpuReading(): Promise<MeterInput['gpu']> {
  const { readGpuStatus } = await import('../cheap/gpuStatus.ts');
  const status = await readGpuStatus().catch(() => null);
  const { retainedStorageUsdPerMonth } = await import('../cheap/runpodRestore.ts');
  const storage = retainedStorageUsdPerMonth();
  if (!status || !status.configured) return storage === null ? null : { status: 'NOT_CONFIGURED', usdPerHour: null, spentUsd24h: null, storageUsdPerMonth: storage, source: 'runpod configuration' };
  return { status: status.pod.status, usdPerHour: status.pod.costPerHr, spentUsd24h: status.spend.todayUsd, storageUsdPerMonth: storage, source: `RUNPOD_POD samples (gpuStatus, read ${status.readAt})` };
}

/** The whole report for one goal. */
export async function planningReport(goalId: string, now: Date = new Date()) {
  const goal = await getWorkstream(goalId);
  if (!goal) throw new Error(`no goal ${goalId}`);
  const projectId = goal.target?.projectId ?? goal.projectId ?? null;
  const { planningState, planningContinuation } = await import('./sessionPlanning.ts');
  const state = await planningState(goalId);
  const continuation = await planningContinuation(goalId).catch(() => null);
  const items = projectId ? await goalItems(goalId, projectId) : [];
  const events = (await getDb().all<{ kind: string; created_at: string }>(`SELECT kind, created_at FROM workstream_events WHERE workstream_id = ? AND kind LIKE 'PLANNING_%'`, [goalId])).map((e) => ({ kind: e.kind, at: e.created_at }));
  const { samples, capacity } = await planningDurationSamples(now);
  const { routed, byRevision } = await routedFindings(goalId);
  const windowDays = state.contract?.terms.windowDays ?? null;
  const subscription = Number(process.env['BRAIN_CLAUDE_SUBSCRIPTION_USD_PER_MONTH'] ?? '');
  const input: MeterInput = {
    goalId,
    now: now.toISOString(),
    items,
    events,
    continuation: continuation ? { status: continuation.status, reason: continuation.reason, actions: continuation.actions } : null,
    contract: state.contract
      ? { targetCents: state.contract.terms.targetCents, windowDays, deadline: goal.dueAt ?? null }
      : null,
    readiness: { goalStatus: state.goalStatus, satisfiesGoal: state.satisfiesGoal, currentRevision: state.current?.revisionId ?? null, checkProblems: state.currentCheck?.problems.length ?? 0 },
    samples,
    capacity,
    gpu: await gpuReading(),
    subscriptionUsdPerMonth: Number.isFinite(subscription) && subscription > 0 ? subscription : null,
    routed,
    repairs: repairsAcross(byRevision),
    history: await forecastHistory(),
    reliability: null,
  };
  return planningMeter(input);
}

/**
 * Append the goal's forecast when it changed (keyed by a digest of the predicted minutes and its basis), so a later
 * publication measures how far off it was. Never moves the requested deadline; never records an UNKNOWN as a number.
 */
export async function recordPlanningForecast(goalId: string, now: Date = new Date()): Promise<{ recorded: boolean; forecastMin: number | null }> {
  const report = await planningReport(goalId, now);
  const finish = report.forecast.predictedFinish;
  if (finish.kind !== 'FORECAST' || !finish.at) return { recorded: false, forecastMin: null };
  const forecastMin = Math.round((Date.parse(finish.at) - now.getTime()) / 60_000);
  const key = digestOf({ basis: report.forecast.basis, bottleneck: report.forecast.bottleneck, remaining: report.progress.remaining.map((r) => r.key) });
  const last = (await workstreamEventsOfKind(goalId, PLANNING_FORECAST_EVENT, SINCE_EVER, 1))[0];
  if (last && (last.detail as { key?: string }).key === key) return { recorded: false, forecastMin };
  await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_FORECAST_EVENT, summary: `Planning forecast: ${forecastMin} min (${report.forecast.bottleneck ?? 'no bottleneck'})`, detail: { key, forecastMin, predictedFinish: finish, basis: report.forecast.basis, bottleneck: report.forecast.bottleneck, requestedDeadline: report.forecast.requestedDeadline }, actorRef: 'brain:planning-meter' });
  return { recorded: true, forecastMin };
}
