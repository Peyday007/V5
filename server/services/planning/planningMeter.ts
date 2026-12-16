/**
 * The planning report: time, progress, compute, money, forecast, findings and repairs for one goal, read from the
 * rows Brain already keeps (queue items, planning events, the continuation, the GPU supervisor's samples) and judged
 * by the pure `domain/planningCycle.ts`. Reads only, except `recordPlanningForecast`, which appends one
 * PLANNING_FORECAST event when the forecast changed, so later finishes can measure the estimate's bias.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { getDb } from '../../db/database.ts';
import type { InfraFailureKind } from '../../db/infra.ts';
import { getProjectObjectiveReading, latestObjectiveReading, type ObjectiveReadingRecord } from '../../repos/objectiveReadings.ts';
import { getWorkstream, recordWorkstreamEvent, workstreamEventsOfKind } from '../../repos/register.ts';
import type { DurationSample } from '../../domain/deadlinePlan.ts';
import { digestOf } from '../../domain/sessionPlanning.ts';
import type { JudgedStrategy, ObjectiveSelectionReceipt } from '../goals/objectivePlan.ts';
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

export type TargetedPlanningPhase =
  | 'LOAD_TARGETS' | 'SWEEP_JUDGES' | 'LOAD_STARTERS' | 'CONTINUE_STARTER'
  | 'CONTINUE_TARGET' | 'CHECK_OUTCOME' | 'CHECK_READ_DUE' | 'READ_PLAN'
  | 'PUBLISH_PLAN' | 'WIDEN_SEARCH' | 'REFRESH_INPUTS';

interface TargetedPlanningProgress {
  phase: TargetedPlanningPhase;
  startedAt: string;
  goalId: string | null;
}

interface PlanningCheckpoint {
  at: string;
  decision: 'BOOT_GRACE' | 'THROTTLED' | 'BUSY' | 'BLOCKED' | 'STARTED';
}

/** The first ordinary planning admission in this process, measured at its scheduler boundaries. */
interface ObjectiveStartupAdmission {
  timerStartedAt: string | null;
  bootGraceEndsAt: string;
  firstTickEnteredAt: string;
  tickEnteredAt: string;
  generation: number;
  claimRecordedAt: string | null;
  claimReturnedAt: string;
  previousCompletedTickAt: string | null;
  previousPlannerCheck: PlanningCheckpoint | null;
  goals: { checkedAt: string; guardReturnedAt: string; completedWithinGuard: boolean } | null;
  gateCheckedAt: string;
  admittedAt: string;
}

interface OrdinaryPlanningTurn {
  firstLane: 'OBJECTIVE' | 'TARGETED';
  maxReads: number | null;
  objective: 'PENDING' | 'ATTEMPTED' | 'CAPPED_TARGETED' | 'PRIOR_RELIEF' | 'GUARD_ENDED' | 'TARGETED_THROW';
  targetedFailureIsInfra?: boolean;
}

interface PlanningPassReceipt {
  startedAt: string;
  workSettledAt: string | null;
  guardEndedAt: string | null;
  guardEndedWithWorkInFlight: boolean | null;
  objectiveRelief?: { startedAt: string; settledAt: string | null };
  ordinaryTurn?: OrdinaryPlanningTurn;
}

/** Latest process-local planner activity, carried by the existing liveness record. */
export const goalPlanningRuntime: {
  readonly russell: ReturnType<typeof russellTickReading>;
  checkpoint: PlanningCheckpoint | null;
  startupAdmission?: ObjectiveStartupAdmission;
  pass: PlanningPassReceipt | null;
  previousPass?: Readonly<PlanningPassReceipt>;
  lane: { name: 'OBJECTIVE' | 'TARGETED'; startedAt: string; targeted?: TargetedPlanningProgress } | null;
  lastObjective: {
    failureKind?: InfraFailureKind | 'UNKNOWN';
    at: string; outcome: 'RETURNED' | 'THREW'; read: number | null; goalId: string | null;
    verdict: string | null; skipped: string | null;
    selection?: ObjectiveSelectionReceipt;
  } | null;
} = {
  get russell() { return russellTickReading(); },
  checkpoint: null, pass: null, lane: null, lastObjective: null,
};

interface AwaitedRussellPass {
  name: string;
  startedAt: string;
  startedMs: number;
  phase?: string;
  parent: AwaitedRussellPass | undefined;
}

let russellTick: { report: object; generation: number; current?: AwaitedRussellPass } | undefined;
const awaitedRussellPass = new AsyncLocalStorage<AwaitedRussellPass>();

/** Only the current claimed tick owns the process liveness label. */
export function observeRussellTick(report: object, generation: number): () => void {
  const tick = { report, generation };
  russellTick = tick;
  return () => {
    if (russellTick === tick) russellTick = undefined;
  };
}

/** Follow the caller's awaited guard, not any work it leaves behind after a timeout. */
export async function observeRussellPass<T>(report: object, name: string, run: () => Promise<T>): Promise<T> {
  const tick = russellTick;
  const parent = awaitedRussellPass.getStore();
  if (!tick || tick.report !== report || parent !== tick.current) return run();

  const pass = { name, startedAt: new Date().toISOString(), startedMs: performance.now(), parent };
  tick.current = pass;
  try {
    return await awaitedRussellPass.run(pass, run);
  } finally {
    // An outer guard can time out while it still awaits a nested pass.
    // Remove that whole branch without touching a newer top-level guard.
    for (let current: AwaitedRussellPass | undefined = tick.current; current; current = current.parent) {
      if (current === pass) {
        tick.current = parent;
        break;
      }
    }
  }
}

/** Late work from a settled guard cannot relabel a different active pass. */
export function observeRussellPhase(phase: string): void {
  const pass = awaitedRussellPass.getStore();
  if (pass && russellTick?.current === pass) pass.phase = phase;
}

export function russellTickReading() {
  if (!russellTick) return null;
  const { generation, current } = russellTick;
  return {
    generation,
    awaiting: current ? {
      pass: current.name, startedAt: current.startedAt,
      ...(current.phase === undefined ? {} : { phase: current.phase }),
      elapsedMs: Math.round(performance.now() - current.startedMs),
    } : null,
  };
}

const n = (x: unknown) => Number(x ?? 0) || 0;
const parse = (p: unknown): Record<string, unknown> => (typeof p === 'string' ? (JSON.parse(p || '{}') as Record<string, unknown>) : ((p ?? {}) as Record<string, unknown>));

async function goalItems(goalId: string, projectId: string, now: Date): Promise<MeterItem[]> {
  const rows = await getDb().all<{ id: string; work_type: string; state: string; created_at: string; leased_at: string | null; completed_at: string | null; attempt_count: number | string; worker_id: string | null; failure_category: string | null; payload: unknown }>(
    `SELECT id, work_type, state, created_at, leased_at, completed_at, attempt_count, worker_id, failure_category, payload FROM work_items WHERE project_id = ? AND payload LIKE ?`,
    [projectId, `%${goalId}%`],
  );
  const items = rows
    .filter((r) => parse(r.payload)['goalId'] === goalId)
    .map((r): MeterItem => ({ id: r.id, workType: r.work_type, state: r.state, createdAt: r.created_at, leasedAt: r.leased_at, completedAt: r.completed_at, attempts: n(r.attempt_count), workerId: r.worker_id, failure: r.failure_category }));
  // Every lease each item had, from the queue's lease record: its claim, and the completion, failure, release, cancel or expiry that ended it.
  const leases = await leaseHistory(items, now);
  return items.map((i) => (leases.has(i.id) ? { ...i, leases: leases.get(i.id)! } : i));
}

/**
 * Lease history per work item: every lease the queue granted it, from `work_leases` — the queue's own record of each
 * claim, its end and its outcome (SUCCEEDED, FAILED, EXPIRED, CANCELLED, RELEASED), written by the claim, complete,
 * fail, release and expiry paths whether or not a bin was involved, and indexed by work item.
 *
 * It was rebuilt from `bin_events`, which has no work-item index (a boot migration may not build one, §61) and records
 * what ends a *bin* lease, never an item's: the scan held a pool connection for over 106 s inside the goal pass on
 * production 2026-12-04, no claim was ever paired with an end, and pairing claims with bin ends held an item for the rest
 * of its bin (reviews of #1599 and #1600).
 */
export async function leaseHistory(items: readonly Pick<MeterItem, 'id'>[], now: Date = new Date()): Promise<Map<string, NonNullable<MeterItem['leases']>>> {
  const out = new Map<string, NonNullable<MeterItem['leases']>>();
  const ids = [...new Set(items.map((i) => i.id))];
  for (let at = 0; at < ids.length; at += 200) {
    const batch = ids.slice(at, at + 200);
    if (!batch.length) continue;
    const rows = await getDb()
      .all<{ work_item_id: string; claimed_at: string; expires_at: string; ended_at: string | null; outcome: string | null }>(
        `SELECT work_item_id, claimed_at, expires_at, ended_at, outcome FROM work_leases
          WHERE work_item_id IN (${batch.map(() => '?').join(',')})
          ORDER BY work_item_id, claimed_at, lease_generation`,
        batch,
      )
      .catch((error: unknown) => {
        console.warn(`planning meter: lease history unread: ${String((error as Error)?.message ?? error)}`);
        return [];
      });
    for (const r of rows) {
      /*
       * An expired lease is closed whenever something next notices it — the next claim's takeover, the packet tick —
       * which can be hours after its worker went silent; until then it has no end at all. Its worker held it only
       * until it expired (`expires_at`, moved by every heartbeat), so that is its end, never the moment it was noticed.
       */
      const lapsed = r.expires_at < now.toISOString() ? r.expires_at : null;
      // Any closed lease, not only an EXPIRED one: a lapsed lease later cancelled is closed CANCELLED at the cancel. A
      // completion, failure or release proves ownership (OWNED: lease_expires_at > now), so it always ends before expiry.
      const endedAt = r.ended_at ? (r.expires_at < r.ended_at ? r.expires_at : r.ended_at) : lapsed;
      const outcome = r.ended_at ? (r.outcome ?? 'ENDED') : lapsed ? 'EXPIRED' : 'OPEN';
      const heldMs = endedAt ? Math.max(0, Date.parse(endedAt) - Date.parse(r.claimed_at)) : null;
      out.set(r.work_item_id, [...(out.get(r.work_item_id) ?? []), { claimedAt: r.claimed_at, endedAt, heldMs, outcome }]);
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
  const rows = await getDb().all<{ work_type: string; state: string; created_at: string; leased_at: string | null; completed_at: string | null; attempt_count: number | string; lease_generation: number | string }>(
    `SELECT work_type, state, created_at, leased_at, completed_at, attempt_count, lease_generation FROM work_items
      WHERE work_type IN (${types.map(() => '?').join(',')}) AND state IN ('SUCCEEDED', 'FAILED') AND completed_at >= ? AND leased_at IS NOT NULL
      ORDER BY completed_at DESC LIMIT 2000`,
    [...types, from],
  );
  const kindOf = (t: string) => Object.entries(KIND_TYPES).find(([, ts]) => ts.includes(t))?.[0] ?? t;
  const samples: DurationSample[] = rows
    .filter((r) => r.completed_at && r.leased_at)
    .map((r) => ({ kind: kindOf(r.work_type), minutes: Math.max(0, (Date.parse(r.completed_at!) - Date.parse(r.leased_at!)) / 60_000), failed: r.state === 'FAILED' || n(r.attempt_count) > 1, source: `work_items ${r.work_type} (last lease)` }));
  // A handback refunds attempt_count but never lease_generation. Only the
  // first generation's leased_at is the first claim of a completed item.
  const queueSamples = rows
    .filter((r) => r.leased_at && n(r.attempt_count) <= 1 && n(r.lease_generation) === 1)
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

const OBJECTIVE_RECEIPT_INLINE_BYTES = 8 * 1024;
const OBJECTIVE_RECEIPT_PAGE_BYTES = 12 * 1024;

function retainedRejectedStrategy(reading: ObjectiveReadingRecord, critique: unknown[] | null, row: Partial<JudgedStrategy> | null) {
  const { decision } = reading;
  const failed = decision.failedRound as { stage?: string; round?: number } | undefined;
  const unavailable = decision.unavailable as { role?: string } | undefined;
  const iterations = Array.isArray(decision.iterations) ? decision.iterations : [];
  const context = decision.checkedRepairContext;
  if (reading.verdict !== 'DEGRADED' || reading.chosenStrategy || decision.suppliedOrdinalRedo !== true ||
      typeof context !== 'string' || !/^[a-f0-9]{64}$/.test(context) ||
      failed?.stage !== 're-critique' || unavailable?.role !== 'CRITIC' ||
      !Number.isSafeInteger(failed.round) || failed.round === undefined || failed.round < 2 ||
      row?.status !== 'REJECTED' || row.strategy?.key !== 'S1' || row.uncritiquedRevision?.key !== 'S1') return null;

  // Failed re-critique restores strategy from the last check and stores the
  // attempted revision separately. Require the matching completed round.
  const round = failed.round - 1;
  if (iterations.length !== round || iterations.at(-1)?.round !== round || iterations.at(-1)?.stopped) return null;
  const archived = (critique as ({ round?: number; findings?: { strategy?: string }[] } | null)[] | null)
    ?.find((entry) => entry?.round === round);
  if (!Array.isArray(archived?.findings) || !archived.findings.some((finding) => finding?.strategy === 'S1')) return null;
  return { row, round };
}

/** An exact checked receipt for the project-authorized report tool. Citation refs are not source snapshots. */
export async function readCheckedObjectiveReceipt(projectId: string, goalId: string, readingId: string, byteOffset: number) {
  const reading = await getProjectObjectiveReading(projectId, goalId, readingId);
  if (!reading) return null;
  const critique = Array.isArray(reading.critique) && reading.critique.length ? reading.critique : null;
  const strategies = Array.isArray(reading.strategies) ? reading.strategies as (Partial<JudgedStrategy> | null)[] : [];
  const chosen = critique && reading.chosenStrategy && reading.verdict !== 'DEGRADED'
    ? strategies.find((row) => row?.status === 'SURVIVED' && row.strategy?.key === reading.chosenStrategy)
    : undefined;
  const retained = strategies.length === 1 ? retainedRejectedStrategy(reading, critique, strategies[0] ?? null) : null;
  const checked = chosen ?? retained?.row;
  const { interpretation } = reading;
  const hasInterpretation = interpretation && typeof interpretation === 'object' &&
    !Array.isArray(interpretation) && Object.keys(interpretation).length > 0;
  const receipt = {
    goalId,
    readingId: reading.id,
    readAt: reading.createdAt,
    verdict: reading.verdict,
    inputsDigest: reading.inputsDigest,
    schedulerTurn: reading.decision.schedulerTurn ?? null,
    provenance: reading.decision.provenance ?? null,
    interpretation: hasInterpretation ? interpretation : null,
    chosenStrategy: reading.chosenStrategy,
    checkedStatus: chosen ? 'SELECTED' : retained ? 'LAST_CHECKED_REJECTED' : 'UNAVAILABLE',
    checked: checked?.strategy ? {
      strategy: checked.strategy,
      status: checked.status,
      round: retained?.round ?? null,
      findings: checked.findings ?? null,
      refuted: checked.refuted ?? null,
      rejectedBecause: checked.rejectedBecause ?? null,
      deliverableReview: checked.deliverableReview ?? null,
    } : null,
    critique,
  };
  const bytes = Buffer.from(JSON.stringify(receipt), 'utf8');
  if (byteOffset >= bytes.length) return { outOfRange: true } as const;
  const end = Math.min(byteOffset + OBJECTIVE_RECEIPT_PAGE_BYTES, bytes.length);
  const inline = byteOffset === 0 && bytes.length <= OBJECTIVE_RECEIPT_INLINE_BYTES;
  return {
    goalId,
    readingId: reading.id,
    byteOffset,
    nextByteOffset: end < bytes.length ? end : null,
    totalBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...(inline ? { encoding: 'json', data: receipt } : { encoding: 'base64-utf8-json', data: bytes.subarray(byteOffset, end).toString('base64') }),
  };
}

/** The whole report for one goal. */
export async function planningReport(goalId: string, now: Date = new Date(), options: { poolReadBoundMs?: number } = {}) {
  // Where a report's time goes, per stage (production 2026-12-01: the live report took minutes, past the connector's 60 s).
  const stages: { stage: string; ms: number }[] = [];
  let mark = Date.now();
  const lap = (stage: string) => {
    const at = Date.now();
    stages.push({ stage, ms: at - mark });
    mark = at;
  };
  const goal = await getWorkstream(goalId);
  if (!goal) throw new Error(`no goal ${goalId}`);
  const objectiveLoop = goal.target ? null : await latestObjectiveReading(goalId).then((reading) => reading ? {
    readingId: reading.id,
    readAt: reading.createdAt,
    verdict: reading.verdict,
    elapsedMs: reading.decision.elapsedMs ?? null,
    iterations: reading.decision.iterations ?? null,
    failedRound: reading.decision.failedRound ?? null,
    acrossReadings: reading.decision.acrossReadings ?? null,
    research: reading.decision.research ?? null,
    error: reading.error,
  } : null).catch((error: unknown) => ({ error: `objective reading unavailable: ${String((error as Error)?.message ?? error).slice(0, 300)}` }));
  lap('objectiveReading');
  const projectId = goal.target?.projectId ?? goal.projectId ?? null;
  const { planningState, planningContinuation } = await import('./sessionPlanning.ts');
  const state = await planningState(goalId);
  lap('state');
  let continuationError: string | null = null;
  const continuation = await planningContinuation(goalId).catch((error: unknown) => {
    continuationError = String((error as Error)?.message ?? error).slice(0, 300);
    return null;
  });
  lap('continuation');
  const items = projectId ? await goalItems(goalId, projectId, now) : [];
  const events = (await getDb().all<{ kind: string; created_at: string }>(`SELECT kind, created_at FROM workstream_events WHERE workstream_id = ? AND kind LIKE 'PLANNING_%'`, [goalId])).map((e) => ({ kind: e.kind, at: e.created_at }));
  const { samples, queueSamples } = await planningDurationSamples(now);
  lap('itemsEventsSamples');
  const { routed, byRevision } = await routedFindings(goalId);
  const pools = await poolsNow(options.poolReadBoundMs);
  lap('routedPools');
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
  lap('meterInputs');
  // Failure memory, MONITORING: nothing exhausted is counted as satisfied (R23); and the memory's section of the report.
  const exhausted = meter.progress.exhausted ?? [];
  await (await import('../failureMemory/cycles.ts')).reportProgressHonest(goalId, meter.progress.satisfied.map((x) => x.mechanism), [...exhausted.map((x) => x.key), ...exhausted.map((x) => String(x.stillUnresolved))]);
  const { listFailureEvents } = await import('../../repos/failureMemory.ts');
  const { failureMemoryReport } = await import('../../domain/failureMemory.ts');
  lap('failureMemoryProgress');
  const failureMemory = failureMemoryReport(await listFailureEvents({ goalId, limit: 5000 }).catch(() => []), { cycle: 'PLANNING', goalId });
  // The governing reading (release 02): the planner's structural readiness against the owner's planning goal.
  lap('failureMemory');
  const structural = await structuralReadinessNow(now).catch((error: unknown) => ({ error: `structural readiness could not be read: ${String((error as Error)?.message ?? error).slice(0, 300)}` }));
  // Superseded for the planning-system objective (release 02 §2): kept as history of this goal's plan, never a gate.
  lap('structural');
  const readiness = await readinessOf(goalId, projectId, state, continuation, now).catch((error: unknown) => ({ error: `readiness could not be read: ${String((error as Error)?.message ?? error).slice(0, 300)}` }));
  // Instruction fidelity (§128): the governing owner intent, its version and digest, and any conflict — a requirement
  // refused for its source, an artifact bound to a superseded version. The report's own claims are judged too: progress
  // rests on satisfied mechanisms, never on exhausted research; readiness is the structural standard.
  lap('readiness');
  const gate = await import('../intent/gate.ts');
  const progressClaim = await gate.intentGate({ cycle: 'PLANNING', entryPoint: 'COMPLETION', operation: 'planning_report', goalId }, { kind: meter.progress.satisfied.length ? 'PROGRESS' : 'DISPATCH', subject: 'PROGRESS', evidence: [...meter.progress.satisfied.map((x) => ({ kind: 'STRUCTURAL_CHECK' as const, ref: `satisfied ${x.mechanism}` })), ...exhausted.map((x) => ({ kind: 'RESEARCH_EXHAUSTED' as const, ref: x.key }))], producer: 'planningReport' }, gate.PLANNING_SYSTEM_INTENT).catch(() => null);
  // The system claim the report would make (release 03): "the planner is ready" is shown only when the referee's gate
  // passes it on the structural rubric's own evidence — never on this goal's plan, its reviewer or a score. A refused or
  // unjudged claim is not shown as READY; the reason is.
  let structuralShown = structural;
  let readinessClaim: { verdict: string; violations: { code: string; detail: string }[] } | null = null;
  if (!('error' in structural) && structural.forecast.status === 'READY') {
    // What the readiness rests on, named for what it is: the structural rubric across several cases is about the planner;
    // a result resting on one case — one goal's plan — is evidence about that goal only (P13, EXAMPLE_AS_SYSTEM).
    // The owner's standard is unfamiliar objectives (release 02): readiness rests on held-out or hidden cases the planner
    // was not fitted to, and passes them. Familiar cases alone, however many, are evidence about those cases — not the
    // system (independent audit, finding 5).
    const evaluated = structural.baseline?.cases ?? 0;
    const unfamiliar = structural.baseline?.unfamiliar ?? { cases: 0, failing: 0 };
    const unfamiliarSound = unfamiliar.cases - unfamiliar.failing;
    const evidence = evaluated >= 2 && unfamiliarSound >= 2
      ? [{ kind: 'STRUCTURAL_CHECK' as const, ref: `planningReliability: ${evaluated} case(s), ${unfamiliarSound} unfamiliar sound (${structural.forecast.basis.slice(0, 200)})` }]
      : [{ kind: 'SINGLE_GOAL_PLAN' as const, ref: `planningReliability rests on ${evaluated} case(s), of which ${unfamiliarSound} unfamiliar and sound; the standard is unfamiliar objectives` }];
    const claim = await gate.intentGate({ cycle: 'PLANNING', entryPoint: 'COMPLETION', operation: 'report_planner_ready', goalId }, { kind: 'PLANNER_READINESS', subject: 'PLANNER_READINESS', evidence, producer: 'planningReport' }, gate.PLANNING_SYSTEM_INTENT).catch(() => null);
    readinessClaim = claim ? { verdict: claim.verdict, violations: claim.violations.map((v) => ({ code: v.code, detail: v.detail })) } : null;
    if (!claim || claim.verdict !== 'PASS') {
      const why = claim ? claim.violations.map((v) => `${v.code}: ${v.detail}`).join('; ') : 'the instruction gate reached no verdict';
      structuralShown = { ...structural, forecast: { ...structural.forecast, status: 'HELD' as never, basis: `the readiness claim is held by the instruction referee (${why}); ${structural.forecast.basis}` } };
    }
  }
  const intent = { ...(await gate.reportIntentBlock(goalId, gate.PLANNING_SYSTEM_INTENT)), reportClaims: { progress: progressClaim ? { verdict: progressClaim.verdict, setAside: progressClaim.setAside } : null, plannerReady: readinessClaim } };
  // The Agent Toolkit Team's handoff to planning (release 03): links missing, research per link, findings with provenance.
  lap('intent');
  const research = await researchHandoffOf(goalId, projectId, state, continuation, readiness, now).catch((error: unknown) => ({ error: `research handoff could not be read: ${String((error as Error)?.message ?? error).slice(0, 300)}` }));
  lap('researchHandoff');
  const timing = { totalMs: stages.reduce((sum, x) => sum + x.ms, 0), stages, provenance: 'MEASURED' as const };
  // A progress claim the gate refused, or could not judge, is not shown as progress (release 03): the satisfied
  // mechanisms are withheld with the reason, and what is unresolved stays visible.
  const progressShown = progressClaim && progressClaim.verdict === 'PASS'
    ? meter.progress
    : { ...meter.progress, satisfied: [], withheld: { count: meter.progress.satisfied.length, reason: progressClaim ? progressClaim.violations.map((v) => `${v.code}: ${v.detail}`).join('; ') : 'the instruction gate reached no verdict on the progress claim' } };
  return { ...meter, progress: progressShown, timing, objectiveLoop, failureMemory, structural: structuralShown, research, readiness: { governs: false, supersededBy: 'structural (owner correction 2026-12-01, release-02)', ...readiness }, intent };
}

async function researchHandoffOf(
  goalId: string,
  projectId: string | null,
  state: Awaited<ReturnType<typeof import('./sessionPlanning.ts')['planningState']>>,
  continuation: { actions: readonly { kind: string; state: string; subject?: string }[] } | null,
  readiness: Awaited<ReturnType<typeof readinessOf>> | { error: string },
  now: Date,
) {
  const { readResearchHandoff } = await import('./researchHandoff.ts');
  const { accountForIds } = await import('./sessionPlanning.ts');
  const cur = state.current;
  const openingIds = [...new Set([...(await accountForIds(goalId).catch(() => [] as string[])), ...(cur?.strategy.opportunityIds ?? []), ...((cur?.chain ?? []).map((c) => c.opportunityId))])];
  const linksMissing = 'error' in readiness ? [] : readiness.candidates.filter((c) => c.selected).map((c) => ({ opportunityId: c.opportunityId, links: c.missing }));
  const exhaustedNeeds = new Set((continuation?.actions ?? []).filter((a) => a.kind === 'RESEARCH_QUESTION' && a.state === 'EXHAUSTED' && a.subject).map((a) => a.subject!));
  const handoff = await readResearchHandoff({ goalId, projectId, now, revisions: state.revisions, openingIds, linksMissing, exhaustedNeeds });
  // Every finding handed to planning carries the governing owner intent it was judged under (instruction fidelity, §128).
  // Release 03: the planning glass ball's own governing intent (INT-PLANNING-SYSTEM), not a default.
  const intent = await planningIntentHeader();
  const findings = handoff.findings.map((f) => ({ ...f, intent }));
  // What the handoff means for when this goal's plan is ready (the plan's own reading; the planner's timeline is `structural`).
  const timeline = 'error' in readiness ? null : { planForecast: readiness.currentPlan.forecast, note: 'this goal\'s plan only; the planner\'s structural-readiness timeline is the report\'s `structural` section' };
  return { ...handoff, findings, intent, timeline };
}

/** Classes a plan would be executed wrongly on (bench/planningReliability/grade.ts CRITICAL), read here without importing the bench. */
const CRITICAL_STRUCTURAL = new Set(['FALSE_EXECUTABLE', 'CONSTRAINT_VIOLATED', 'UNSOUND_ECONOMICS', 'UNCERTAINTY_AS_FAVOURABLE', 'OWNER_LABOR_EXCEEDED', 'OBJECTIVE_CHANGE_IGNORED', 'NON_PURCHASE_PRICE', 'PAYER_POPULATION_INFLATED', 'ACCEPTANCE_UNFEASIBLE']);

/**
 * The planner's structural readiness (domain/planningCycle.ts `structuralReadiness`) from Brain's own recorded
 * planningReliability results — every case's verdict and end-to-end classes, public and hidden — and the repairs the
 * improvement pipeline holds for the suite.
 */
export async function structuralReadinessNow(now: Date = new Date()) {
  const { structuralReadiness } = await import('../../domain/planningCycle.ts');
  const rows = await getDb().all<{ sha: string; cases_json: string | null; ran_at: string }>(
    `SELECT sha, cases_json, ran_at FROM evolution_results WHERE suite = 'planningReliability' AND experiment_id IS NULL ORDER BY ran_at DESC LIMIT 200`,
  ).catch(() => []);
  const history = rows.map((r) => {
    const cases = parse(r.cases_json ?? '[]') as unknown as { id?: unknown; failures?: unknown; e2e?: { pass?: unknown; failures?: unknown } }[];
    return {
      sha: r.sha,
      ranAt: r.ran_at,
      cases: (Array.isArray(cases) ? cases : []).filter((c) => c.e2e).map((c) => ({
        id: String(c.id ?? ''),
        hidden: String(c.id ?? '').startsWith('hidden:'),
        heldOut: /^(ho|mv|hid)-|^hidden:/.test(String(c.id ?? '')),
        failures: Array.isArray(c.failures) ? (c.failures as unknown[]).map(String) : [],
        e2e: { pass: c.e2e?.pass === true, failures: Array.isArray(c.e2e?.failures) ? (c.e2e!.failures as unknown[]).map(String) : [] },
      })),
    };
  }).filter((r) => r.cases.length > 0);
  const repairs = await getDb().all<{ id: string; deficiency: string; state: string; created_at: string }>(
    `SELECT id, deficiency, state, created_at FROM evolution_experiments WHERE suite = 'planningReliability' AND state IN ('BUILDING', 'EVALUATING', 'HELD') ORDER BY created_at DESC LIMIT 20`,
  ).catch(() => []);
  return structuralReadiness({ now: now.toISOString(), history, repairs: repairs.map((r) => ({ id: r.id, deficiency: r.deficiency, state: r.state, createdAt: r.created_at })), critical: CRITICAL_STRUCTURAL });
}

/**
 * The inputs of `planReadiness` (domain/planningCycle.ts), read from the goal's own planning record, its research
 * questions and Brain's evolution results — the same rows the rest of this report reads. Nothing here is a default.
 */
async function readinessOf(
  goalId: string,
  projectId: string | null,
  state: Awaited<ReturnType<typeof import('./sessionPlanning.ts')['planningState']>>,
  continuation: { actions: readonly { key: string; kind: string; state: string; subject?: string; resolves?: string }[] } | null,
  now: Date,
) {
  const { planReadiness } = await import('../../domain/planningCycle.ts');
  const { linkOfField, REASK_AFTER_MS, MAX_ASKINGS } = await import('../goals/pathResearch.ts');
  const { PLANNING_EVENTS } = await import('./sessionPlanning.ts');
  const terms = state.contract?.terms ?? null;
  const explanations = (state.contract as { explanations?: Record<string, string> } | null)?.explanations ?? {};
  const cur = state.current;
  const check = state.currentCheck;
  const selected = new Set(cur?.strategy.opportunityIds ?? []);
  const excluded = new Map((cur?.excluded ?? []).map((e) => [e.opportunityId, e.why] as const));
  const brainOpenings = ((check?.brain as { openings?: { opportunityId: string; title: string; links?: { link: string; ok: boolean }[] }[] } | undefined)?.openings ?? []);
  const openings = brainOpenings.map((o) => ({ opportunityId: o.opportunityId, title: o.title, missing: (o.links ?? []).filter((l) => !l.ok).map((l) => l.link), excluded: excluded.get(o.opportunityId) ?? null }));
  // A selected opening Brain's planner did not weigh is still a candidate, judged by the revision's own chain.
  for (const id of selected) {
    if (!openings.some((o) => o.opportunityId === id)) openings.push({ opportunityId: id, title: cur?.strategy.title ?? id, missing: [...((cur?.chain ?? []).find((c) => c.opportunityId === id)?.missing ?? [])], excluded: null });
  }
  // The continuation's research actions: key research:<need>:<asking>, resolves "establish <field> on <opening>".
  const questions = (continuation?.actions ?? []).filter((a) => a.kind === 'RESEARCH_QUESTION').flatMap((a) => {
    const m = /establish (\w+) on (cop_[a-z0-9]+)/.exec(a.resolves ?? '');
    const asking = Number(a.key.slice(a.key.lastIndexOf(':') + 1));
    return m ? [{ opportunityId: m[2]!, field: m[1]!, state: a.state, asking: Number.isFinite(asking) ? asking : 1 }] : [];
  });
  // Research durations and outcomes of this goal's own questions.
  const ids = new Set([...openings.map((o) => o.opportunityId), ...questions.map((q) => q.opportunityId)]);
  const needs = projectId
    ? (await getDb().all<{ opportunity_id: string | null; state: string; created_at: string; resolved_at: string | null }>(
        `SELECT opportunity_id, state, created_at, resolved_at FROM cash_needs WHERE project_id = ? AND request_key LIKE 'question:%'`,
        [projectId],
      ).catch(() => [])).filter((n) => n.opportunity_id && ids.has(n.opportunity_id))
    : [];
  const resolvedMin = needs.filter((n) => n.state === 'RESOLVED' && n.resolved_at).map((n) => Math.max(0, (Date.parse(n.resolved_at!) - Date.parse(n.created_at)) / 60_000));
  const exhausted = (continuation?.actions ?? []).filter((a) => a.kind === 'RESEARCH_QUESTION' && a.state === 'EXHAUSTED').length;
  // The cycle's own lags: revision → its review, accepted evidence → the next revision.
  const revisions = [...state.revisions].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const revAt = new Map(revisions.map((r) => [r.revisionId, r.createdAt] as const));
  const revisionToReviewMin = state.reviews.flatMap((r) => (revAt.has(r.revisionId) ? [Math.max(0, (Date.parse(r.at) - Date.parse(revAt.get(r.revisionId)!)) / 60_000)] : []));
  // Evidence arrives two ways: a planning session's verified research, and the research funnel resolving a question on
  // one of the goal's openings. Each arrival → the next revision is one measured lag.
  const verified = (await workstreamEventsOfKind(goalId, PLANNING_EVENTS.research, '1970-01-01T00:00:00.000Z', 500)).filter((e) => e.detail['phase'] === 'VERIFIED' && e.detail['answered']).map((e) => e.createdAt);
  const arrivals = [...verified, ...needs.filter((n) => n.state === 'RESOLVED' && n.resolved_at).map((n) => n.resolved_at!)].sort();
  const evidenceToRevisionMin = arrivals.flatMap((at) => {
    const next = revisions.find((r) => r.createdAt > at);
    return next ? [Math.max(0, (Date.parse(next.createdAt) - Date.parse(at)) / 60_000)] : [];
  });
  // Planner reliability: the latest recorded result, and how many of its cases are the stored hidden ones.
  const hiddenIds = new Set((await getDb().all<{ case_json: string }>(`SELECT case_json FROM evolution_hidden_cases WHERE suite = 'planningReliability'`).catch(() => [])).map((r) => String((parse(r.case_json) as { id?: unknown }).id ?? '')));
  const resultRow = await getDb().get<{ sha: string; metrics_json: string; cases_json: string | null; ran_at: string }>(`SELECT sha, metrics_json, cases_json, ran_at FROM evolution_results WHERE suite = 'planningReliability' ORDER BY ran_at DESC LIMIT 1`).catch(() => undefined);
  const result = (() => {
    if (!resultRow) return null;
    const m = parse(resultRow.metrics_json) as Record<string, unknown>;
    const n = (k: string) => (typeof m[k] === 'number' ? (m[k] as number) : null);
    const cases = n('cases');
    const passed = n('passed');
    if (!cases || passed === null) return null;
    const ran = parse(resultRow.cases_json ?? '[]') as unknown as { id?: unknown }[];
    const failures = Object.fromEntries(Object.entries(m).filter(([k, v]) => /^failures\.[A-Z_]+$/.test(k) && typeof v === 'number').map(([k, v]) => [k.slice('failures.'.length), v as number]));
    return { passed, cases, critical: n('criticalFailures') ?? 0, endToEnd: n('e2e.passed') !== null, sha: resultRow.sha, ranAt: resultRow.ran_at, hiddenEvaluated: Array.isArray(ran) ? ran.filter((c) => { const id = String(c.id ?? ''); return id.startsWith('hidden:') || hiddenIds.has(id); }).length : 0, heldOut: n('accuracy.heldOut'), failures };
  })();
  // The structural standard's inputs: open failure-memory mechanisms in planning, the rubric's failing classes, repairs
  // in progress, and measured repair cycles — all read from rows (§128). No threshold is read from anywhere.
  const { listFailureEvents } = await import('../../repos/failureMemory.ts');
  const { failureMemoryReport, mechanism } = await import('../../domain/failureMemory.ts');
  const { repairCycleSamples } = await import('../../domain/instructionFidelity.ts');
  const planningEvents = (await listFailureEvents({ limit: 5000 }).catch(() => [])).filter((e) => e.cycle === 'PLANNING' || e.cycle === 'SHARED');
  const fm = failureMemoryReport(planningEvents.filter((e) => e.cycle === 'PLANNING' || e.cycle === 'SHARED'), { cycle: 'PLANNING' });
  const openByMech = new Map<string, number>();
  for (const u of fm.unresolved) if (u.mechanismId) openByMech.set(u.mechanismId, (openByMech.get(u.mechanismId) ?? 0) + 1);
  const CRITICAL_CLASSES = new Set(['FALSE_EXECUTABLE', 'CONSTRAINT_VIOLATED', 'UNSOUND_ECONOMICS', 'UNCERTAINTY_AS_FAVOURABLE', 'OWNER_LABOR_EXCEEDED', 'OBJECTIVE_CHANGE_IGNORED', 'NON_PURCHASE_PRICE', 'PAYER_POPULATION_INFLATED', 'ACCEPTANCE_UNFEASIBLE']);
  const knownFailures = [
    // Critical: a mechanism whose family changes what a plan concludes (scope drift, outcome confusion, meaning of
    // evidence); infrastructure and capacity mechanisms are reported, not counted as structural planning defects.
    ...[...openByMech].map(([id, n]) => ({ mechanismId: id, title: mechanism(id)?.title ?? id, open: n, critical: (mechanism(id)?.families ?? []).some((f) => f === 'F01' || f === 'F02' || f === 'F07') })),
    ...Object.entries(result?.failures ?? {}).filter(([, n]) => n > 0).map(([cls, n]) => ({ mechanismId: `rubric:${cls}`, title: `planningReliability ${cls}`, open: n, critical: CRITICAL_CLASSES.has(cls) })),
  ];
  // A repair in progress is an investigation routed to engineering (an improvement candidate exists for it); a gate
  // refusal is not one — it prevented a defect, it is not repairing one.
  const candidates = await getDb().all<{ id: string; weakness_key: string; created_at: string; delivered_at: string | null; decision: string | null }>(
    `SELECT id, weakness_key, created_at, delivered_at, decision FROM improvement_candidates WHERE weakness_key LIKE 'FAILURE:%' OR owner_component LIKE '%planning%' OR owner_component LIKE '%goals%'`,
  ).catch(() => []);
  const repairsInProgress = candidates.filter((c) => !c.delivered_at && !c.decision).map((c) => ({ ref: `improvement_candidates:${c.id}`, mechanismId: /^FAILURE:[^:]*:([^:]+):/.exec(c.weakness_key)?.[1] ?? null, since: c.created_at }));
  // Calibration, gathered automatically from what already happened: each delivered planning repair's proposal →
  // delivery time, beside the failure memory's detection → verification cycles.
  const deliveredMin = candidates.filter((c) => c.delivered_at).map((c) => Math.max(0, (Date.parse(c.delivered_at!) - Date.parse(c.created_at)) / 60_000)).filter((x) => Number.isFinite(x));
  const plannerIntent = await planningIntentHeader();
  const latestReview = [...state.reviews].filter((r) => r.revisionId === cur?.revisionId).sort((a, b) => a.at.localeCompare(b.at)).pop() ?? null;
  // Release 03: a PASS the instruction gate refused when it was recorded is no approval for readiness.
  const refusedPass = latestReview?.verdict === 'PASS' && (await workstreamEventsOfKind(goalId, PLANNING_EVENTS.review, '1970-01-01T00:00:00.000Z', 500))
    .some((e) => (e.detail['review'] as { revisionId?: string; at?: string } | undefined)?.revisionId === latestReview.revisionId && (e.detail['review'] as { at?: string }).at === latestReview.at && (e.detail['intent'] as { verdict?: string } | null | undefined)?.verdict === 'REFUSE');
  // A published plan or contract of this goal bound to a superseded intent version is not ready, whatever it checked.
  const intentStale = ((await (await import('../intent/gate.ts')).reportIntentBlock(goalId, (await import('../intent/gate.ts')).PLANNING_SYSTEM_INTENT).catch(() => null))?.bound ?? []).filter((b) => b.state === 'STALE' && (b.kind === 'PLAN' || b.kind === 'SPECIFICATION')).map((b) => `${b.kind} ${b.ref}: ${b.reason}`);
  // Established card facts on the selected openings (a source or a person, never Brain's own RECOMMENDATION).
  const { cardFactsFor } = await import('../../repos/cashCardFacts.ts');
  const established = (await Promise.all([...selected].map(async (id) => (await cardFactsFor(id).catch(() => [])).filter((f) => f.value !== null && f.kind !== 'RECOMMENDATION').map((f) => ({ opportunityId: id, field: f.field, value: String(f.value) }))))).flat();
  return planReadiness({
    intentStale,
    established,
    now: now.toISOString(),
    contract: terms
      ? {
          targetCents: terms.targetCents ?? null,
          targetIsStandIn: /set no revenue target/i.test(explanations['targetCents'] ?? ''),
          requiredProbability: (terms as { requiredProbability?: number | null }).requiredProbability ?? null,
          windowDays: terms.windowDays ?? null,
          totalSpendCapCents: terms.totalSpendCapCents ?? null,
          preProofSpendCapCents: terms.preProofSpendCapCents ?? null,
          ownerPhysicalWork: (terms as { ownerPhysicalWork?: string | null }).ownerPhysicalWork ?? null,
          exclusions: (terms as { exclusions?: string[] }).exclusions ?? [],
        }
      : null,
    current: cur
      ? {
          revisionId: cur.revisionId,
          stance: cur.stance,
          opportunityIds: cur.strategy.opportunityIds,
          revisionMissing: [...new Set((cur.chain ?? []).filter((c) => selected.has(c.opportunityId)).flatMap((c) => c.missing))],
          estimates: (cur.quantities ?? []).filter((q) => q.status === 'ESTIMATE').map((q) => q.name),
        }
      : null,
    checkProblems: check && cur && check.revisionId === cur.revisionId ? check.problems.length : null,
    review: refusedPass ? 'REFUSED_PASS (instruction gate)' : latestReview?.verdict ?? null,
    openings,
    questions,
    research: { resolvedMin, answered: resolvedMin.length, exhausted, reaskHours: REASK_AFTER_MS / 3_600_000, maxAskings: MAX_ASKINGS },
    cycle: { revisionToReviewMin, evidenceToRevisionMin },
    planner: { result, hiddenCases: hiddenIds.size, intent: plannerIntent, knownFailures, repairsInProgress, repairCycleMin: [...repairCycleSamples(planningEvents), ...deliveredMin] },
    linkOfField,
  });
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
    // Readiness against the recorded criteria: its status, date range and dependency are material changes too.
    readiness: 'error' in report.readiness ? report.readiness.error : { planner: report.readiness.planner.status, plan: report.readiness.currentPlan.forecast.status, kind: report.readiness.currentPlan.forecast.kind, earliest: report.readiness.currentPlan.forecast.earliest?.slice(0, 13) ?? null, latest: report.readiness.currentPlan.forecast.latest?.slice(0, 13) ?? null, dependency: report.readiness.currentPlan.forecast.dependency, unmet: report.readiness.currentPlan.unmet },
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
    await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_FORECAST_EVENT, summary: `Outcome forecast: ${outcomeMin} min (base rate)`, detail: { ...base, predicts: 'OUTCOME', forecastMin: outcomeMin, forecast: f.outcome, scope: 'THIS_GOAL_PLAN', governsSystemReadiness: false, why: 'a base-rate time to one goal\'s qualifying plan; the planning glass ball\'s readiness is the structural READINESS forecast (INT-PLANNING-SYSTEM)' }, actorRef: 'brain:planning-meter' });
  }
  if (!('error' in report.readiness)) {
    const r = report.readiness;
    const ready = r.currentPlan.forecast;
    const readyMin = ready.kind === 'FORECAST' ? minutesTo(ready.earliest) : null;
    await recordWorkstreamEvent({
      workstreamId: goalId,
      kind: PLANNING_FORECAST_EVENT,
      summary: `Readiness: planner ${r.planner.status}; plan ${ready.status}${ready.kind === 'FORECAST' ? ` ${ready.earliest} – ${ready.latest}` : ready.kind === 'UNKNOWN' ? ` (UNKNOWN: ${ready.dependency ?? ''})` : ''}`.slice(0, 400),
      detail: { ...base, predicts: 'READINESS', forecastMin: readyMin, readiness: { planner: r.planner, plan: ready, unmet: r.currentPlan.unmet } },
      actorRef: 'brain:planning-meter',
    });
  }
  if (knownMin === null && outcomeMin === null) {
    // Nothing numeric to calibrate, but the change itself (a new blocker, lost capacity) is recorded so it is not suppressed.
    await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_FORECAST_EVENT, summary: `Forecast UNKNOWN: ${f.knownWork.source}`.slice(0, 400), detail: { ...base, predicts: null, knownWork: f.knownWork, outcome: f.outcome }, actorRef: 'brain:planning-meter' });
  }
  return { recorded: true, forecastMin: knownMin };
}

/**
 * The planning report within a caller's time limit (the connector waits 60 s; production 2026-12-01 took minutes).
 * The full read always runs to completion and is kept per goal in this process; a call that would outlast `boundMs`
 * returns the last completed report with its age instead, or says the first read is still running — never a
 * fabricated or partial report.
 */
const reportsKept = new Map<string, { at: string; report: Awaited<ReturnType<typeof planningReport>> }>();
const reportsRunning = new Map<string, Promise<Awaited<ReturnType<typeof planningReport>>>>();

export async function boundedPlanningReport(goalId: string, boundMs = 45_000, read: (goalId: string) => Promise<Awaited<ReturnType<typeof planningReport>>> = planningReport) {
  let running = reportsRunning.get(goalId);
  if (!running) {
    const started = new Date().toISOString();
    running = read(goalId)
      .then((report) => {
        reportsKept.set(goalId, { at: started, report });
        return report;
      })
      .finally(() => reportsRunning.delete(goalId));
    reportsRunning.set(goalId, running);
  }
  const timeout = new Promise<'TIMEOUT'>((resolve) => setTimeout(() => resolve('TIMEOUT'), boundMs).unref?.());
  const result = await Promise.race([running.then((report) => ({ report }), (error: unknown) => ({ error })), timeout]);
  if (result !== 'TIMEOUT') {
    if ('error' in result) throw result.error;
    return { freshness: { state: 'CURRENT' as const }, ...result.report };
  }
  const kept = reportsKept.get(goalId);
  if (kept) return { freshness: { state: 'KEPT' as const, readAt: kept.at, note: `a fresh read is still running past ${Math.round(boundMs / 1000)} s; this is the last completed report, read at ${kept.at}` }, ...kept.report };
  return { freshness: { state: 'READING' as const, note: `the first read of this goal's report is still running past ${Math.round(boundMs / 1000)} s; ask again shortly and the completed report is returned` }, goalId };
}

/** The planning glass ball's governing intent header (INT-PLANNING-SYSTEM), or null when it cannot be read. */
async function planningIntentHeader() {
  const gate = await import('../intent/gate.ts');
  const { headerOf } = await import('../../domain/instructionFidelity.ts');
  const g = await gate.governing(gate.PLANNING_SYSTEM_INTENT).catch(() => null);
  return g ? headerOf(g) : null;
}
