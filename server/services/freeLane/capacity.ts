/**
 * How many free-lane jobs run at once, decided from measurements (§86).
 *
 * The lane began at a fixed two slots per model. Nothing measured said two:
 * each slot spends almost all of its time waiting on a model call over HTTP, so
 * neither the Brain machine nor its database is what limits it — the providers'
 * own rate limits are, together with how much useful work is queued and whether
 * Brain keeps up with what comes back. So the number is a controller's output:
 *
 *   - **grow** (double) while useful research is waiting, provider errors are
 *     acceptable, answers are mostly being accepted, and Brain itself is not
 *     under database, event-loop or CPU pressure;
 *   - **shrink** (halve) when providers overload (429/5xx/timeouts) or Brain is
 *     under pressure, per model, so one provider's trouble never stops the other;
 *   - **hold** when answers are mostly failing — more slots would multiply
 *     failed work, not useful work — or when the slots it has are not filled;
 *   - **decay** gently when nothing is waiting.
 *
 * Each model is its own controller, its target persists in `free_lane_capacity`
 * so a restart resumes from what was learned, and every change is a
 * `FREE_LANE_CAPACITY` event carrying the measurements that drove it. The only
 * fixed number is `SAFETY_CEILING`, a runaway guard far above anything the
 * measurements have reached; it is not the operating limit.
 */
import { availableParallelism } from 'node:os';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { getDb } from '../../db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../../domain/systemCommercialScope.ts';
import { CONNECTOR_SCOPES } from '../../domain/types.ts';
import { getMembership } from '../../repos/identity.ts';
import { recordBinEvent } from '../../repos/bins.ts';
import { databasePoolReadings } from '../../db/database.ts';
import { longestCheckoutSince, recentInfraFailures } from '../../db/infra.ts';
import { httpCompleter, laneConfig, routeLabel, type Completer, type LaneConfig } from '../cheap/lane.ts';
import { isRunpodSlot, runpodCallWindow, runpodLatency, RUNPOD_PREFIX } from '../cheap/runpod.ts';
import { superviseRunpodPod } from '../cheap/runpodPod.ts';
import { RECIPES, recipeFor, type PodRecipe } from '../cheap/runpodRestore.ts';
import type { SourceFetch } from '../sources/fetchForWorker.ts';
import type { RecordedStageCapacity } from './stageCapacity.ts';
import { readSource } from '../sources/access.ts';
import { setSearchEventRecorder } from '../sources/discover.ts';
import { firecrawlSearch, FIRECRAWL_PROVIDER_ID, KEYED_SEARCH_PROVIDERS, seedKeyedSearchUsage } from '../sources/keyedSearch.ts';
import { FIRECRAWL_SCRAPE_COST, FIRECRAWL_SCRAPE_EVENT } from '../sources/firecrawl.ts';
import {
  cancelStandingFragmentOpportunity,
  closeFiledFreeLaneBins,
  coolingForEveryModel,
  ensureFreeWorkers,
  takeOne,
  brainHoldRemainingMs,
  discoverCandidates,
  freeLaneSkips,
  runpodEligibleFreeLaneLeases,
  standingVerificationRoleWitness,
  useStandingFragmentOpportunity,
  type StandingVerificationFragmentCapacity,
  type StandingVerificationRoleRefusal,
  type FreeWorker,
} from './worker.ts';

export const SAFETY_CEILING = 256;
export const MIN_TARGET = 1;
const START_TARGET = 2;
const WINDOW_MS = 3 * 60_000;
const CONTROL_MS = 30_000;
export const IDLE_SLEEP_MS = 20_000;
/** Mean event-loop lag over a control window above which every model's slots halve. */
export const LAG_SHRINK_MS = 1_000;
/**
 * The GPU's mean answer time, as a multiple of its load-aware baseline, above which the controller
 * asks whether its throughput still rises with concurrency (§121, `gpuLatencyVerdict`).
 */
export const LATENCY_HOLD_FACTOR = 2;
/**
 * The fewest GPU slots held while useful research waits (§121). The pod bills by the hour whatever
 * it holds and vLLM batches up to its served sequences in one pass, so one or two slots leave a paid
 * card nearly idle. Only a saturated database, an overloaded provider or answers mostly failing go
 * below it; the database-pool share and the boot grace still cap it afterwards.
 */
export const GPU_FLOOR = 8;

export interface Window {
  ok: number;
  content: number;
  transient: number;
}

export interface Pressure {
  /** Saturated: an infrastructure failure in the last minute, or a queue that cost a caller a real wait (`databaseSaturation`). */
  db: boolean;
  /** Contended: callers waited for a connection since the last step. Holds growth; does not shrink. */
  dbContended?: boolean;
  /** The inputs to the database decision for the current controller step. */
  databaseSample?: Parameters<typeof databaseSaturation>[0];
  lagMs: number;
  /** The busier of the server's own loop and the whole machine, 0–1 (`brainCpu`). */
  cpu: number;
  /** What `cpu` was taken from, for the record. */
  loop?: number;
  processCpu?: number;
  /** The process's CPU as a share of the whole machine (all cores), 0–1. */
  machine?: number;
}

/**
 * Which half of `brainCpu` a CPU shrink was read from, in the reason itself.
 * Production 2026-11-17 18:28Z (56bc7f12): the lane halved the GPU slots on
 * "Brain CPU at 85%" while the machine read 72% idle, and the record could not
 * say that the 85% was the server's event loop (one thread, busy 85% of the
 * step, stalling 2–4 s a minute) and not the cores. More vCPUs do not shorten
 * one thread's work; the reason has to say which it was.
 */
export function cpuReason(pressure: Pressure): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const head = `Brain CPU at ${pct(pressure.cpu)}`;
  if (pressure.loop === undefined || pressure.machine === undefined) return head;
  return pressure.loop >= pressure.machine
    ? `${head}: the server's event loop busy ${pct(pressure.loop)} of the step (machine ${pct(pressure.machine)} of its cores)`
    : `${head}: the process using ${pct(pressure.machine)} of the machine's cores (event loop ${pct(pressure.loop)})`;
}

export interface Decision {
  target: number;
  reason: string;
  stable: boolean;
}

/**
 * Whether a model's live window shows its route answering: work accepted and at
 * most one in five calls failing on the provider. Pure. The growth gate reads
 * it so a route restored since the hourly stage-capacity reading is not held
 * by that reading's failure count.
 */
export function answering(window: Window): boolean {
  const samples = window.ok + window.content + window.transient;
  return window.ok > 0 && window.transient * 5 <= samples;
}

/** One model's next target. Pure, so every decision can be replayed from its inputs. */
export function decideTarget(input: {
  target: number;
  active: number;
  waiting: number;
  window: Window;
  pressure: Pressure;
  ceiling?: number;
  /**
   * The GPU slot's own measurements (§121), or null for a free model: the current step's settled
   * reading (null while the target changed inside the window), the readings of the last hour, and
   * the floor it holds while work waits (`gpuFloor`). See `gpuLatencyVerdict`.
   */
  gpu?: { current: GpuReading | null; readings: readonly GpuReading[]; floor: number } | null;
}): Decision {
  const decision = decideCore(input);
  const gpu = input.gpu;
  // §121: while useful research waits the paid GPU keeps a productive floor. Only Brain's own
  // database saturating, the provider failing or answers mostly failing go under it.
  if (!gpu || input.waiting <= 0 || decision.target >= gpu.floor || decision.belowFloor) {
    return { target: decision.target, reason: decision.reason, stable: decision.stable };
  }
  const floor = Math.min(gpu.floor, input.ceiling ?? SAFETY_CEILING);
  if (decision.target >= floor) return { target: decision.target, reason: decision.reason, stable: decision.stable };
  return { target: floor, reason: `${decision.reason}; kept at the GPU's floor of ${floor} while ${input.waiting} useful item(s) wait`, stable: decision.stable };
}

function decideCore(input: Parameters<typeof decideTarget>[0]): Decision & { belowFloor?: boolean } {
  const ceiling = input.ceiling ?? SAFETY_CEILING;
  const { target, active, waiting, window, pressure } = input;
  const samples = window.ok + window.content + window.transient;
  const transientRate = samples > 0 ? window.transient / samples : 0;
  const okRate = samples > 0 ? window.ok / samples : 1;
  const half = Math.max(MIN_TARGET, Math.floor(target / 2));
  if (pressure.db) return { target: half, reason: 'Brain database saturated', stable: false, belowFloor: true };
  // The lane's slots wait on HTTP; the mean lag that should shrink them is Brain's own stall,
  // not a busy loop. At 300 ms the lane sat at one slot through ordinary bursts (production
  // 2026-11-14: halved at 474–974 ms with highest stable targets of 19–26).
  if (pressure.lagMs > LAG_SHRINK_MS) return { target: half, reason: `Brain event loop lagging ${Math.round(pressure.lagMs)} ms`, stable: false };
  if (pressure.cpu > 0.85) return { target: half, reason: cpuReason(pressure), stable: false };
  if (samples >= 4 && transientRate >= 0.3) {
    return { target: half, reason: `provider overloaded: ${Math.round(transientRate * 100)}% of ${samples} calls failed`, stable: false, belowFloor: true };
  }
  const stable = samples >= 4 && transientRate < 0.1;
  if (waiting <= 0) {
    return { target: Math.max(START_TARGET, Math.ceil(target * 0.75)), reason: 'no research waiting', stable };
  }
  if (pressure.dbContended) {
    return { target, reason: 'database connections contended; holding until they free up', stable };
  }
  if (samples >= 6 && okRate < 0.2) {
    return { target, reason: `answers mostly failing (${Math.round(okRate * 100)}% accepted); not multiplying failed work`, stable, belowFloor: true };
  }
  if (target >= 4 && active < target / 2) {
    return { target, reason: `slots not filled (${active} of ${target} busy)`, stable };
  }
  const verdict = input.gpu ? gpuLatencyVerdict({ target, current: input.gpu.current, readings: input.gpu.readings, floor: input.gpu.floor }) : null;
  if (verdict) return { ...verdict, stable };
  if (target >= ceiling) return { target: ceiling, reason: 'at the safety ceiling', stable };
  const grown = Math.min(ceiling, target * 2, Math.max(target + 1, active + waiting));
  return { target: grown, reason: `useful research waiting (${waiting}), errors acceptable`, stable };
}

/* ------------------------------------------------------------------------- */
/* The GPU's latency guard: throughput decides, latency only asks (§121)       */
/* ------------------------------------------------------------------------- */

/**
 * One control step's GPU measurement, taken only when its target held for the whole window, so
 * every number in it belongs to that one concurrency.
 */
export interface GpuReading {
  at: number;
  /** The slot target held through the window. */
  concurrency: number;
  /** Mean answer time of the GPU's successful calls in the window, or null under too few of them. */
  meanMs: number | null;
  /** Items the GPU slot had accepted (SUBMITTED) in the window. */
  accepted: number;
  windowMs: number;
}

/** Accepted items a reading needs before its throughput is evidence: fewer is noise. */
export const GPU_MIN_ACCEPTED = 4;

/** The GPU's floor while work waits: `GPU_FLOOR`, never above what its pod serves at once. Pure. */
export function gpuFloor(served: number | null): number {
  return Math.max(MIN_TARGET, Math.min(GPU_FLOOR, served ?? GPU_FLOOR));
}

function perMinute(r: GpuReading): number {
  return r.accepted / Math.max(1, r.windowMs / 60_000);
}

/** Each concurrency's mean answer time and mean accepted per minute over its readings. Pure. */
function byConcurrency(readings: readonly GpuReading[]): Map<number, { meanMs: number | null; perMin: number; accepted: number }> {
  const groups = new Map<number, GpuReading[]>();
  for (const r of readings) groups.set(r.concurrency, [...(groups.get(r.concurrency) ?? []), r]);
  const out = new Map<number, { meanMs: number | null; perMin: number; accepted: number }>();
  for (const [c, rs] of groups) {
    const timed = rs.filter((r) => r.meanMs !== null);
    out.set(c, {
      meanMs: timed.length > 0 ? timed.reduce((s, r) => s + r.meanMs!, 0) / timed.length : null,
      perMin: rs.reduce((s, r) => s + perMinute(r), 0) / rs.length,
      accepted: Math.min(...rs.map((r) => r.accepted)),
    });
  }
  return out;
}

/**
 * The answer-time baseline at the load being judged: the lowest per-concurrency mean among
 * readings at `concurrency / 2` or more. Pure.
 *
 * Production 2026-11-25 21:32Z: the baseline was the lowest three-minute mean of the hour at any
 * load — 3 s, read while the slot ran one or two sequences on short answers — so gpt-oss-120b's
 * ordinary 9–11 s answers held the slot at one, with 815 items waiting and 17 accepted an hour.
 * A batched server answers more slowly as it batches more; that is the load, not a fault, so only
 * a comparable load sets the bar, and a per-concurrency mean replaces the minimum of noisy windows.
 */
export function gpuBaseline(readings: readonly GpuReading[], concurrency: number): number | null {
  let best: number | null = null;
  for (const [c, g] of byConcurrency(readings)) {
    if (c * 2 < concurrency || g.meanMs === null) continue;
    best = best === null ? g.meanMs : Math.min(best, g.meanMs);
  }
  return best;
}

/**
 * The GPU latency guard. Pure. Latency never holds or reduces the slot by itself: a mean over
 * `LATENCY_HOLD_FACTOR` × the load-aware baseline only asks whether fewer slots did as much work.
 * The slot steps back to the highest lower concurrency whose measured accepted-per-minute was at
 * least the current one — more sequences then added time, not work — and never under `floor`.
 * Without that evidence it returns null and the controller grows as it would have. Errors and
 * timeouts are not judged here: a failing provider halves the slot before this is reached.
 */
export function gpuLatencyVerdict(input: { target: number; current: GpuReading | null; readings: readonly GpuReading[]; floor: number }): Decision | null {
  const { target, current } = input;
  if (!current || current.meanMs === null || current.concurrency !== target) return null;
  const baseline = gpuBaseline(input.readings, target);
  if (baseline === null || baseline <= 0 || current.meanMs <= LATENCY_HOLD_FACTOR * baseline) return null;
  if (current.accepted < GPU_MIN_ACCEPTED) return null;
  const now = byConcurrency(input.readings.filter((r) => r.concurrency === target));
  const here = now.get(target)?.perMin ?? perMinute(current);
  let back: { concurrency: number; perMin: number } | null = null;
  for (const [c, g] of byConcurrency(input.readings)) {
    if (c >= target || g.accepted < GPU_MIN_ACCEPTED || g.perMin < here) continue;
    if (!back || c > back.concurrency) back = { concurrency: c, perMin: g.perMin };
  }
  const head = `GPU answer time ${Math.round(current.meanMs / 1000)} s is over ${LATENCY_HOLD_FACTOR}x its ${Math.round(baseline / 1000)} s baseline at comparable load`;
  if (!back) return null;
  const to = Math.max(Math.min(input.floor, target), back.concurrency);
  return {
    target: to,
    reason: `${head}, and ${back.concurrency} slot(s) accepted ${back.perMin.toFixed(1)}/min against ${here.toFixed(1)}/min at ${target}: ${to < target ? 'stepping back' : 'holding'}`,
    stable: false,
  };
}

/* ------------------------------------------------------------------------- */
/* The research allocation's capacity verdict (RES-15-5, S-0153)               */
/* ------------------------------------------------------------------------- */

/**
 * The goals tick decides, once an hour, whether queued qualified research is
 * delayed by a measured machine limit, and records an `ADD_CAPACITY` verdict
 * for the lane when it is (`goals/researchAllocation.ts` `decideCapacity`,
 * recorded as `RESEARCH_ALLOCATION_DECIDED`). A free-lane lane is
 * `free-lane:<model>`, and its units never exceed the headroom the controller
 * itself measured (`stable_high − target`): concurrency the same provider has
 * already sustained without overload. This controller is the one owner of a
 * model's target, so it is the one place the verdict is applied — nowhere else
 * adds slots, and no second scheduler exists to do it.
 *
 * A grant raises a target the controller would grow or hold; it never
 * overrides a shrink (pressure, provider overload) or the decay when nothing
 * waits, so the controller's own measurements still bind. The safety ceiling,
 * the boot grace and the database-pool share are applied after it, unchanged.
 * Each decision is applied at most once per model (its fingerprint), and a
 * decision older than `GRANT_MAX_AGE_MS` is not applied: by then the hourly
 * tick has measured again.
 */
export const FREE_LANE_PREFIX = 'free-lane:';
export const GRANT_MAX_AGE_MS = 2 * 60 * 60_000;

export interface CapacityGrant {
  model: string;
  units: number;
  fingerprint: string;
  reason: string;
  decidedAt: string;
}

/** The free-lane ADD_CAPACITY verdicts in a recorded allocation decision. Pure. */
export function grantsFromDecision(decision: { detail: Record<string, unknown>; at: string } | null, nowMs = Date.now()): CapacityGrant[] {
  if (!decision) return [];
  const at = Date.parse(decision.at);
  if (!Number.isFinite(at) || nowMs - at > GRANT_MAX_AGE_MS || at > nowMs + 60_000) return [];
  const fingerprint = typeof decision.detail['fingerprint'] === 'string' ? (decision.detail['fingerprint'] as string) : null;
  if (!fingerprint) return [];
  const capacity = Array.isArray(decision.detail['capacity']) ? (decision.detail['capacity'] as unknown[]) : [];
  const out: CapacityGrant[] = [];
  for (const one of capacity) {
    const c = one as { lane?: unknown; kind?: unknown; units?: unknown; reason?: unknown };
    if (c.kind !== 'ADD_CAPACITY' || typeof c.lane !== 'string' || !c.lane.startsWith(FREE_LANE_PREFIX)) continue;
    const units = Number(c.units);
    if (!Number.isFinite(units) || units < 1) continue;
    out.push({ model: c.lane.slice(FREE_LANE_PREFIX.length), units: Math.floor(units), fingerprint, reason: typeof c.reason === 'string' ? c.reason : '', decidedAt: decision.at });
  }
  return out;
}

/**
 * One model's target with a grant applied. Pure. Applied only to a decision
 * that does not lower the target, raised to at most `target + units`, and
 * never above the measured sustainable concurrency, the ceiling, or — when the
 * grant is already met — changed at all.
 */
export function applyGrant(input: { target: number; stableHigh: number; decision: Decision; grant: CapacityGrant | null; ceiling?: number }): { decision: Decision; applied: boolean } {
  const { target, decision, grant } = input;
  if (!grant || decision.target < target) return { decision, applied: false };
  const ceiling = input.ceiling ?? SAFETY_CEILING;
  const bound = Math.min(ceiling, Math.max(target, input.stableHigh), target + grant.units);
  if (bound <= decision.target) return { decision, applied: false };
  return {
    decision: { target: bound, reason: `research allocation added ${bound - target} slot(s) for queued qualified research held by a measured limit (allocation ${grant.fingerprint}): ${grant.reason}`.slice(0, 400), stable: decision.stable },
    applied: true,
  };
}

/* ------------------------------------------------------------------------- */
/* Measurements                                                               */
/* ------------------------------------------------------------------------- */

const lag = monitorEventLoopDelay({ resolution: 20 });
lag.enable();
let lastCpu = process.cpuUsage();
let lastCpuAt = Date.now();
let lastLoop = performance.eventLoopUtilization();
const CORES = (() => {
  try {
    return Math.max(1, availableParallelism());
  } catch {
    return 1;
  }
})();

/**
 * Brain's CPU as the lane's guard reads it: the busier of the server's own loop
 * (the share of the step it spent running, `eventLoopUtilization`) and the whole
 * process's CPU across the machine's cores. Pure.
 *
 * `process.cpuUsage()` sums every thread. Production, 2026-11-16 21:07Z: the
 * lane was halved on "Brain CPU at 87%" — one core's worth on a 2-vCPU machine,
 * which is what the goal-plan evaluator thread spends by design on the spare
 * core (`goals/reasoning/evaluatorPool.ts`: 238 evaluations and a 75,103-variation
 * sweep in 89 s per plan run, off the server's loop). Read as a fraction of one
 * core, that thread alone held the lane at half while the loop the lane's slots
 * share was not the constraint. A saturated loop and a saturated machine both
 * still shrink the lane; the loop's stalls are read separately as lag.
 */
export function brainCpu(input: { loop: number; processCoreSeconds: number; seconds: number; cores: number }): number {
  const machine = input.processCoreSeconds / Math.max(0.001, input.seconds) / Math.max(1, input.cores);
  return Math.max(Number.isFinite(input.loop) ? input.loop : 0, machine);
}

/** The most callers seen waiting for a connection since the last step, sampled by every slot. */
let peakWaiting = 0;
let peakControlWaiting = 0;
/**
 * The lane's busy slots beside the workload connections in use, summed over every sample since the
 * last step (`readConnectionLoad`). Taken where `peakWaiting` is: every slot's claim and every step.
 */
let connectionLoad: ConnectionLoad = { samples: 0, busySlots: 0, inUse: 0 };
function samplePools(): void {
  const readings = databasePoolReadings();
  if (!readings) return;
  peakWaiting = Math.max(peakWaiting, readings.workload.waiting);
  peakControlWaiting = Math.max(peakControlWaiting, readings.control?.waiting ?? 0);
  let busySlots = 0;
  for (const p of pools.values()) busySlots += p.busy;
  if (busySlots <= 0) return;
  connectionLoad.samples += 1;
  connectionLoad.busySlots += busySlots;
  connectionLoad.inUse += Math.max(0, readings.workload.total - readings.workload.idle);
}

/** The step's connection load, and a fresh window for the next one. */
function readConnectionLoad(): ConnectionLoad {
  const load = connectionLoad;
  connectionLoad = { samples: 0, busySlots: 0, inUse: 0 };
  return load;
}

function readPressure(): Pressure {
  const lagMs = lag.mean / 1e6;
  lag.reset();
  const now = Date.now();
  const used = process.cpuUsage(lastCpu);
  const seconds = Math.max(1, now - lastCpuAt) / 1000;
  const processCoreSeconds = (used.user + used.system) / 1e6;
  const loopNow = performance.eventLoopUtilization();
  const loop = performance.eventLoopUtilization(loopNow, lastLoop).utilization;
  const cpu = brainCpu({ loop, processCoreSeconds, seconds, cores: CORES });
  lastCpu = process.cpuUsage();
  lastCpuAt = now;
  lastLoop = loopNow;
  /*
   * Graded, not `databaseUnderPressure`'s yes/no. That reads any single waiter
   * as pressure, which is right for deferring optional work (§63) and wrong for
   * sizing a pool: one momentary waiter would halve the lane every step, and it
   * did, on the test cluster. Saturation halves; contention only holds.
   */
  samplePools();
  const pools = databasePoolReadings();
  let failures = 0;
  try {
    failures = recentInfraFailures(new Date(now - 60_000).toISOString()).length;
  } catch {
    failures = 0;
  }
  const longest = longestCheckoutSince(lastPressureAt);
  lastPressureAt = now;
  const databaseSample = {
    failures,
    peakWaiting,
    peakControlWaiting,
    workloadMax: pools?.workload.max ?? 0,
    longestWorkloadWaitMs: longest.WORKLOAD ?? 0,
    longestControlWaitMs: longest.CONTROL ?? 0,
  };
  const { db, dbContended } = databaseSaturation(databaseSample);
  peakWaiting = 0;
  peakControlWaiting = 0;
  return { db, dbContended, databaseSample, lagMs: Number.isFinite(lagMs) ? lagMs : 0, cpu, loop: Number.isFinite(loop) ? loop : 0, processCpu: processCoreSeconds / seconds, machine: processCoreSeconds / seconds / CORES };
}
let lastPressureAt = Date.now();

/**
 * How long a caller must have waited for a pooled connection inside one step before a
 * queue counts as the database being saturated rather than momentarily busy.
 */
export const SATURATION_WAIT_MS = 1_000;

/**
 * Whether the database is saturated (halve the lane) or only contended (hold it). Pure.
 *
 * A queue is saturation only when it cost a caller a real wait. Production 2026-11-26:
 * the lane halved on "Brain database saturated" 253 times in 24 h (about ten an hour, the
 * largest single cause of its target changes) while every process's workload checkouts
 * waited 0 ms at p95 (worst 6–28 ms), its control checkouts at most 257 ms, and no
 * infrastructure failure was felt: the rule read any momentary waiter on the two-connection
 * control pool, or eight callers queued for a few milliseconds, as overload. Throughput
 * swung 16–374 items an hour with it. A failure, or a wait at least `SATURATION_WAIT_MS`,
 * still halves; a queue that cost nothing only holds growth.
 */
export function databaseSaturation(input: {
  failures: number;
  peakWaiting: number;
  peakControlWaiting: number;
  workloadMax: number;
  longestWorkloadWaitMs: number;
  longestControlWaitMs: number;
}): { db: boolean; dbContended: boolean } {
  const queued = input.peakControlWaiting > 0 || (input.workloadMax > 0 && input.peakWaiting >= input.workloadMax);
  const costly = Math.max(input.longestWorkloadWaitMs, input.longestControlWaitMs) >= SATURATION_WAIT_MS;
  return {
    db: input.failures > 0 || (queued && costly) || input.longestWorkloadWaitMs >= SATURATION_WAIT_MS * 5,
    /*
     * Contention, like saturation, is a measured wait, never a count of waiters. `peakWaiting > 0`
     * read one caller queued for 0 ms as contention, and contention holds the target: with
     * saturation halving and contention holding, the lane could only shrink or stand still
     * while 5,500 items waited. A quarter of the saturation wait is the line.
     */
    dbContended: Math.max(input.longestWorkloadWaitMs, input.longestControlWaitMs) >= SATURATION_WAIT_MS / 4,
  };
}

/*
 * The GPU slot is sized by what the GPU itself did. Its items always succeed or
 * fail on the fallback's answer too, so the item window would read an
 * overloaded GPU as healthy and keep growing it onto the free model.
 */
function gpuWindow(items: Window): Window {
  const calls = runpodCallWindow(WINDOW_MS);
  if (calls.ok + calls.failed === 0) return items;
  return { ok: calls.ok, content: items.content, transient: calls.failed };
}

/** A runaway guard for the GPU's slots, above what one vLLM pod serves at once; not the operating limit. */
export function gpuCeiling(env: NodeJS.ProcessEnv = process.env, served: number | null = null): number {
  const n = Number(env['BRAIN_RUNPOD_MAX_SLOTS']);
  // A data-parallel pod serves more than 32 at once; the guard stays above what it serves.
  return Number.isFinite(n) && n >= 1 ? Math.min(SAFETY_CEILING, Math.floor(n)) : Math.min(SAFETY_CEILING, Math.max(32, served ?? 0));
}

/**
 * The sequences the GPU slot's pod serves at once (vLLM `--max-num-seqs` in the
 * recipe that serves this model), or null when it is not a GPU slot or no
 * recipe serves it. Pure in its inputs.
 *
 * It is the growth gate's floor for "proven" on the GPU. The pod is billed by
 * the hour whatever it holds, and vLLM batches up to this many sequences in one
 * forward pass by design, so filling them is using capacity already deployed,
 * not growing past what was measured. A fresh pod — a new model starts its
 * `free_lane_capacity` row at a highest-stable of 1 — was otherwise held at two
 * slots by any stage reading that named a non-lane constraint, while it served
 * eight (production 2026-11-16 08:24Z: `runpod/Qwen/Qwen3-4B-AWQ` held at 2,
 * "the constrained stage is commercial-execution", 17 items waiting, 0 busy).
 * Every other control still binds: pressure and provider overload halve, nothing
 * waiting decays, the GPU ceiling and the database-pool share cap the step.
 */
export function servedSequences(model: string, recipes: Record<string, PodRecipe> = RECIPES, active: PodRecipe | null = activeRecipe()): number | null {
  if (!isRunpodSlot(model)) return null;
  const served = model.slice(RUNPOD_PREFIX.length);
  const recipe = active && active.served === served ? active : Object.values(recipes).find((r) => r.served === served);
  if (!recipe) return null;
  const at = recipe.args.indexOf('--max-num-seqs');
  const n = at >= 0 ? Number(recipe.args[at + 1]) : NaN;
  // `--max-num-seqs` is per replica: a data-parallel pod serves that many on each card.
  const dp = recipe.args.indexOf('--data-parallel-size');
  const replicas = dp >= 0 && Number(recipe.args[dp + 1]) >= 1 ? Math.floor(Number(recipe.args[dp + 1])) : 1;
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) * replicas : null;
}

function activeRecipe(): PodRecipe | null {
  try {
    return recipeFor(null);
  } catch {
    return null;
  }
}

async function windowFor(model: string, now = Date.now()): Promise<Window> {
  const rows = await getDb().all<{ outcome: string; n: number | string }>(
    `SELECT outcome, COUNT(*) AS n FROM bin_events
      WHERE event_type = 'FREE_LANE_ITEM' AND at >= ? AND (reason = ? OR reason LIKE ?)
      GROUP BY outcome`,
    [new Date(now - WINDOW_MS).toISOString(), `model ${model}`, `model ${model}:%`],
  );
  const get = (outcome: string): number => Number(rows.find((r) => r.outcome === outcome)?.n ?? 0);
  return { ok: get('SUBMITTED'), content: get('FAILED_RETRYABLE'), transient: get('RELEASED_TRANSIENT') };
}

/** Free-lane jobs queued and claimable now. */
export async function waitingNow(options: { includeImprovement?: boolean } = {}): Promise<number> {
  return (await freeLaneDemand(options)).total;
}

/** The paid pod may respond only to demand eligible for that provider. */
export async function freeLaneDemand(options: { includeImprovement?: boolean } = {}): Promise<{ total: number; runpod: number }> {
  const row = await getDb().get<{ n: number | string; runpod: number | string | null }>(
    `SELECT COUNT(*) AS n, SUM(CASE WHEN w.project_id <> ? THEN 1 ELSE 0 END) AS runpod FROM work_items w
      WHERE w.state = 'QUEUED' AND w.available_at <= ? AND w.attempt_count < w.max_attempts
        AND w.work_type IN ('RESEARCH_PLAN', 'RESEARCH_FRAGMENT', 'RESEARCH_VERIFY', 'RESEARCH_SYNTHESIZE', 'RESEARCH_AUDIT')
        AND EXISTS (SELECT 1 FROM bins b
                     WHERE (b.id = w.bin_id OR (b.orchestration_id IS NOT NULL AND b.orchestration_id = w.orchestration_id))
                       AND b.purpose IN ('PLAY_RESEARCH', 'GRUNT'))`,
    [SYSTEM_COMMERCIAL_PROJECT_ID, new Date().toISOString()],
  );
  const commercial = { total: Number(row?.n ?? 0), runpod: Number(row?.runpod ?? 0) };
  if (options.includeImprovement === false) return commercial;
  // §87: Brain research the free lane may take while its activation is ACTIVE, up to the lease cap.
  const { improvementResearchActive, improvementResearchWaiting } = await import('../improvement/activation.ts');
  if (!(await improvementResearchActive())) return commercial;
  const { IMPROVEMENT_RESEARCH_SLOT_CAP } = await import('../../domain/improvement.ts');
  const ours = { n: await improvementResearchWaiting() };
  const improvement = Math.min(IMPROVEMENT_RESEARCH_SLOT_CAP, Number(ours?.n ?? 0));
  return { total: commercial.total + improvement, runpod: commercial.runpod + improvement };
}

/* ------------------------------------------------------------------------- */
/* Persistence                                                                */
/* ------------------------------------------------------------------------- */

export interface CapacityRow {
  model: string;
  target: number;
  stableHigh: number;
  updatedAt: string;
  reason: string;
}

export async function readCapacity(): Promise<CapacityRow[]> {
  const rows = await getDb().all<{ model: string; target: number; stable_high: number; updated_at: string; reason: string }>(
    'SELECT model, target, stable_high, updated_at, reason FROM free_lane_capacity ORDER BY model',
    [],
  );
  return rows.map((r) => ({ model: r.model, target: Number(r.target), stableHigh: Number(r.stable_high), updatedAt: r.updated_at, reason: r.reason }));
}

async function writeCapacity(model: string, target: number, stableHigh: number, reason: string): Promise<void> {
  await getDb().run(
    `INSERT INTO free_lane_capacity (model, target, stable_high, updated_at, reason) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (model) DO UPDATE SET target = excluded.target, stable_high = excluded.stable_high,
       updated_at = excluded.updated_at, reason = excluded.reason`,
    [model, target, stableHigh, new Date().toISOString(), reason.slice(0, 400)],
  );
}

/* ------------------------------------------------------------------------- */
/* The pool                                                                   */
/* ------------------------------------------------------------------------- */

interface ModelPool {
  worker: FreeWorker;
  index: number;
  target: number;
  stableHigh: number;
  running: number;
  busy: number;
  /** The most slots busy at once since the last control step: simultaneous jobs, measured. */
  peakBusy: number;
  /** When `target` last changed, so a reading is attributed to one concurrency (`gpuStep`). */
  since: number;
}

const pools = new Map<string, ModelPool>();
let workersCache: FreeWorker[] = [];
let controlTimer: NodeJS.Timeout | null = null;
let stopped = true;
/** Bumped by every stop: a control step that began before it must not rebuild the stopped lane (see controlStep). */
let generation = 0;

export interface PoolOptions {
  completer?: Completer;
  fetchSource?: (url: string) => Promise<SourceFetch>;
  search?: (query: string) => Promise<string[]>;
  config?: LaneConfig;
  /** Test seam: the pressure reading, instead of this process's own. */
  pressure?: () => Pressure;
  /** Test seam: the recorded stage-capacity reading the growth gate consults, instead of the latest row. */
  stageReading?: () => Promise<RecordedStageCapacity | null>;
  /** Test seam: the research allocation's grants, instead of the newest recorded decision. */
  grants?: () => Promise<CapacityGrant[]>;
  /** Test seam: when the pool started, for the startup hold (a pool given `pressure` otherwise starts outside it). */
  startedAt?: number;
  /**
   * Test seam: the database pool's workload ceiling the share cap reads (`poolShare`), instead of the live pool's;
   * null is an unmeasured pool. Without it a test's expected target holds on SQLite (no measured pool) and is capped
   * on Postgres (the test cluster's pool of 2 reads a share of 3 per model: Postgres suite on 7fbce5c).
   */
  poolMax?: number | null;
  /** Test seam: the step's connection load (`slotsPerConnection`), instead of this process's own samples. */
  connectionLoad?: () => ConnectionLoad;
}
let poolOptions: PoolOptions = {};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });

/** Spacing between slots' first claim passes after a database hold ends. Exported for tests. */
export const HOLD_RESUME_STAGGER_MS = 500;

/**
 * How long a slot waits before its next claim pass. Pure.
 *
 * Review finding F1 (OPERATOR:RECURRING_OPERATIONAL_FAILURE:71893dd30167e7d2): the lane's database
 * hold (`noteBrainUnavailable`, 15 s doubling to 120 s) did not govern the slots production runs. A
 * slot whose pass found the pool full slept the fixed `IDLE_SLEEP_MS`, unrelated to the hold: it
 * outlasted a 15 s hold and was shorter than a 30–120 s one, and every slot that failed in the same
 * instant woke in the same instant, so the saturated pool met the whole lane again at once. Now a
 * slot waits out whatever hold is in force — including one that just finished a job, which used to
 * go straight to its next claim — and the slots resume one `HOLD_RESUME_STAGGER_MS` apart (capped
 * at `IDLE_SLEEP_MS`), so the first to wake probes the pool and, if it is still full, re-arms the
 * hold for the rest before they reach it. Outside a hold nothing changes: an empty pass sleeps
 * `IDLE_SLEEP_MS`, a claimed one goes straight on.
 */
export function slotPauseMs(input: { claimed: boolean; holdRemainingMs: number; slot: number }): number {
  if (input.holdRemainingMs > 0) {
    return input.holdRemainingMs + Math.min(IDLE_SLEEP_MS, Math.max(0, input.slot) * HOLD_RESUME_STAGGER_MS);
  }
  return input.claimed ? 0 : IDLE_SLEEP_MS;
}

/** One slot: take jobs until the pool's target no longer includes it. */
async function slot(pool: ModelPool, k: number, config: LaneConfig): Promise<void> {
  // An idle timer can wake after a stop and start have installed a new pool.
  const openedGeneration = generation;
  const current = () => !stopped && generation === openedGeneration;
  pool.running += 1;
  try {
    while (current() && k < pool.target) {
      const base = {
        workers: workersCache,
        worker: pool.worker,
        index: pool.index,
        completer: poolOptions.completer ?? httpCompleter,
        fetchSource: poolOptions.fetchSource ?? ((url: string) => readSource(url, { caller: 'free-lane' })),
        search: poolOptions.search ?? discoverCandidates,
        config,
      };
      samplePools();
      pool.busy += 1;
      pool.peakBusy = Math.max(pool.peakBusy, pool.busy);
      let result: Awaited<ReturnType<typeof takeOne>> = { claimed: null, ok: false, ms: 0 };
      try {
        result = await takeOne(base);
        // Nothing for this model's own roles: take the other model's, so idle capacity is used —
        // unless this pass put the lane on hold, when the spillover pass would only be skipped.
        if (!result.claimed && current() && brainHoldRemainingMs() === 0) result = await takeOne({ ...base, spillover: true });
      } catch (error) {
        console.warn('[free-lane] slot failed:', (error as Error).message);
      } finally {
        pool.busy -= 1;
      }
      const pause = slotPauseMs({ claimed: result.claimed !== null, holdRemainingMs: brainHoldRemainingMs(), slot: k });
      if (pause > 0 && current()) await sleep(pause);
    }
  } finally {
    pool.running -= 1;
  }
}

/** Open slots up to the target, or up to `open` while the startup hold caps them (the target itself is unchanged). */
function fill(pool: ModelPool, config: LaneConfig, open: number = pool.target): void {
  for (let k = pool.running; k < Math.min(pool.target, open); k += 1) void slot(pool, k, config);
}

export interface ControlReading {
  waiting: number;
  pressure: Pressure;
  /** The slots per connection the step's share cap applied (`laneSlotsPerConnection`). */
  perConnection: number;
  /**
   * `route` is the slot as the model that answers it now: the slot alone, or
   * `slot → fallback (why)` while a GPU slot is answered by its fallback (`routeLabel`).
   */
  models: Array<{ model: string; route: string; target: number; running: number; busy: number; stableHigh: number; window: Window; reason: string }>;
}

/**
 * Slots per connection the lane may hold across all its models, unless the pool's own readings
 * show it carrying more (`slotsPerConnection`). The floor of the budget, never raised by a guess.
 */
export const SLOTS_PER_DB_CONNECTION = 3;

/** One step's samples of the lane's busy slots and the workload connections in use beside them. */
export interface ConnectionLoad {
  samples: number;
  busySlots: number;
  inUse: number;
}

/** Samples a step needs before its connection load is evidence: fewer is one moment, not a window. */
export const CONNECTION_LOAD_MIN_SAMPLES = 8;

/**
 * How many of the lane's slots one workload connection carries, measured, or null when the step
 * gives no evidence. Pure.
 *
 * Production, 2026-12 (OPERATOR:RECURRING_OPERATIONAL_FAILURE:71893dd30167e7d2): "8365 items
 * waiting, current pool 8, 24 workers". 24 is exactly `poolMax × SLOTS_PER_DB_CONNECTION` = 8 × 3:
 * the lane's throughput was the fixed multiple, not anything the pool measured. A slot spends almost
 * all of its time on a model call over HTTP and holds a connection only for its claim and its
 * submissions, so the multiple a pool carries is a reading — busy slots over connections in use,
 * summed over the step's samples — and every connection in use counts, the lane's or not, so the
 * reading can only understate what the lane alone costs. Under contention or saturation it is
 * ignored (`laneSlotsPerConnection`): a full pool measures its queue, not its room.
 */
export function slotsPerConnection(load: ConnectionLoad): number | null {
  if (load.samples < CONNECTION_LOAD_MIN_SAMPLES || load.busySlots <= 0) return null;
  // Slots busy while no connection was in use carried no load at all: read as one connection, the most cautious.
  return load.busySlots / Math.max(load.samples, load.inUse);
}

/**
 * The slots per connection the share cap applies this step. Pure.
 *
 * `SLOTS_PER_DB_CONNECTION` while the database is contended or saturated, or the load is unmeasured;
 * otherwise the measured multiple when it is higher (§78: a throttle binds only while capacity is
 * contended). Growth past the old budget still passes every other control — doubling at most, the
 * growth gate, the safety ceiling — and the first contended step holds it, a saturated one halves it.
 */
export function laneSlotsPerConnection(input: { pressure: Pick<Pressure, 'db' | 'dbContended'>; load: ConnectionLoad }): number {
  if (input.pressure.db || input.pressure.dbContended) return SLOTS_PER_DB_CONNECTION;
  const measured = slotsPerConnection(input.load);
  if (measured === null) return SLOTS_PER_DB_CONNECTION;
  return Math.max(SLOTS_PER_DB_CONNECTION, Math.floor(measured));
}

/** One model's share of the slots the database pool can carry, or null when the pool is not measured. Pure in its inputs. */
export function slotShare(models: number, poolMax: number | null = databasePoolReadings()?.workload.max ?? null, perConnection: number = SLOTS_PER_DB_CONNECTION): number | null {
  if (!poolMax || poolMax <= 0 || models <= 0) return null;
  return Math.max(MIN_TARGET, Math.floor((poolMax * perConnection) / models));
}

/**
 * One model's cap on the lane's database-pool budget (`poolMax × SLOTS_PER_DB_CONNECTION`
 * across every model), or null when the pool is not measured. Pure.
 *
 * A free model keeps its even share, as before. The GPU slot takes what the other models do
 * not hold (§121): the budget is the same total the lane always had, so the database sees no
 * more slots, but a GPU pod billed by the hour is no longer held at half of it while the free
 * model beside it sits at four. Production, 2026-11-19: with two models the even split held
 * the H200 at 12 of its 128 sequences (5.5–8.9 in flight, PR #1270). Each step bounds a model
 * by the total less the others' current targets, so their sum never passes the budget.
 */
export function poolShare(input: { gpu: boolean; models: number; othersTarget: number; poolMax?: number | null; gpuBeside?: boolean; perConnection?: number }): number | null {
  const poolMax = input.poolMax === undefined ? (databasePoolReadings()?.workload.max ?? null) : input.poolMax;
  const perConnection = input.perConnection ?? SLOTS_PER_DB_CONNECTION;
  const even = slotShare(input.models, poolMax, perConnection);
  if (even === null || !poolMax) return null;
  const left = Math.max(MIN_TARGET, poolMax * perConnection - input.othersTarget);
  if (input.gpu) return Math.max(MIN_TARGET, left);
  // A free model keeps its even share unless a GPU beside it may hold the rest of the budget.
  return input.gpuBeside ? Math.min(even, left) : even;
}

/** The GPU slot's settled readings per model, for `decideTarget`'s `gpu` (§121). */
const gpuReadings = new Map<string, GpuReading[]>();
const GPU_READINGS_MS = 60 * 60_000;

/**
 * Pure: the GPU's reading for this step, or null while its target changed inside the window
 * (`settledSince` is when the target last changed), and the readings of the hour before `now`
 * with it added.
 */
export function gpuStep(input: { readings: GpuReading[]; target: number; settledSince: number; meanMs: number | null; accepted: number; now: number; windowMs?: number }): { current: GpuReading | null; readings: GpuReading[] } {
  const windowMs = input.windowMs ?? WINDOW_MS;
  const current = input.now - input.settledSince >= windowMs ? { at: input.now, concurrency: input.target, meanMs: input.meanMs, accepted: input.accepted, windowMs } : null;
  const readings = input.readings.filter((r) => r.at >= input.now - GPU_READINGS_MS);
  if (current) readings.push(current);
  return { current, readings };
}

/** Allocation fingerprints already applied, per model; backed by the FREE_LANE_CAPACITY rows across a restart. */
const appliedGrants = new Map<string, string>();

async function grantAlreadyApplied(model: string, fingerprint: string, gen: number): Promise<boolean> {
  if (appliedGrants.get(model) === fingerprint) return true;
  const row = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM bin_events WHERE event_type = 'FREE_LANE_CAPACITY' AND workload_class = ? AND reason LIKE ?`,
    [model, `%(allocation ${fingerprint})%`],
  );
  const seen = Number(row?.n ?? 0) > 0;
  if (seen && gen === generation) appliedGrants.set(model, fingerprint);
  return seen;
}

/** The newest allocation decision's free-lane grants; an unreadable decision grants nothing. */
async function pendingGrants(): Promise<CapacityGrant[]> {
  try {
    const { latestResearchDecision } = await import('../goals/tick.ts');
    return grantsFromDecision(await latestResearchDecision());
  } catch {
    return [];
  }
}

let lastReading: ControlReading | null = null;
const IDLE_RECORD_MS = 10 * 60_000;
const BOOT_GRACE_MS = 10 * 60_000;
let poolStartedAt = 0;
let lastIdleRecord = 0;
export function lastControlReading(): ControlReading | null {
  return lastReading;
}

let controlFlight: { generation: number; promise: Promise<ControlReading | null> } | null = null;

/** One control step: measure, decide each model's target, persist, and resize the pool. */
export function controlStep(): Promise<ControlReading | null> {
  const gen = generation;
  if (controlFlight?.generation === gen) return controlFlight.promise;

  // The timer and watchdog share a step. A restart waits for a previous
  // generation's entered writes to finish before reading the saved targets.
  const previous = controlFlight?.promise;
  const work = previous
    ? previous.catch(() => null).then(() => runControlStep(gen))
    : runControlStep(gen);
  const promise = work.finally(() => {
    if (controlFlight?.promise === promise) controlFlight = null;
  });
  controlFlight = { generation: gen, promise };
  return promise;
}

async function runControlStep(gen: number): Promise<ControlReading | null> {
  if (gen !== generation) return null;
  const config = poolOptions.config ?? laneConfig();
  if (!config) return null;
  if (workersCache.length === 0) {
    const workers = await ensureFreeWorkers(config);
    if (gen !== generation) return null;
    workersCache = workers;
  }
  const persisted = new Map((await readCapacity()).map((r) => [r.model, r]));
  // A step still awaiting the database when the lane stopped (a deploy's shutdown, a restart) would otherwise
  // re-create the pools `stopAdaptivePool` cleared, from the previous run's saved row, and the next start — which
  // returns early only on its timer — would inherit them (Postgres suite on ecc464e read a target of 3, not 8).
  if (gen !== generation) return null;
  for (const [index, worker] of workersCache.entries()) {
    if (!pools.has(worker.model)) {
      const saved = persisted.get(worker.model);
      // After a restart, resume at half of what was learned: fast to regain, gentle on a cold machine.
      const target = saved ? Math.max(START_TARGET, Math.floor(saved.target / 2)) : START_TARGET;
      pools.set(worker.model, { worker, index, target, stableHigh: saved?.stableHigh ?? 1, running: 0, busy: 0, peakBusy: 0, since: Date.now() });
    }
  }
  const demand = await freeLaneDemand();
  if (gen !== generation) return null;
  const waiting = demand.total;
  const pressure = poolOptions.pressure ? poolOptions.pressure() : readPressure();
  const load = poolOptions.connectionLoad ? poolOptions.connectionLoad() : readConnectionLoad();
  const perConnection = laneSlotsPerConnection({ pressure, load });
  const reading: ControlReading = { waiting, pressure, perConnection, models: [] };
  // One read of the recorded measurement per step, shared by every model's growth gate.
  const { gateGrowth, readStageCapacity } = await import('./stageCapacity.ts');
  const stages = await (poolOptions.stageReading ?? (() => readStageCapacity()))().catch(() => null);
  if (gen !== generation) return null;
  const grants = poolOptions.grants ? await poolOptions.grants() : await pendingGrants();
  if (gen !== generation) return null;
  for (const pool of pools.values()) {
    const gpu = config.runpod && isRunpodSlot(pool.worker.model);
    const window = gpu ? gpuWindow(await windowFor(pool.worker.model)) : await windowFor(pool.worker.model);
    if (gen !== generation) return null;
    const peak = Math.max(pool.peakBusy, pool.busy);
    let gpuInput: { current: GpuReading | null; readings: GpuReading[]; floor: number } | null = null;
    if (gpu) {
      // Throughput is what the GPU slot is judged on: items it had accepted in the window, at a target held through it.
      const accepted = (await windowFor(pool.worker.model)).ok;
      if (gen !== generation) return null;
      const step = gpuStep({ readings: gpuReadings.get(pool.worker.model) ?? [], target: pool.target, settledSince: pool.since, meanMs: runpodLatency(WINDOW_MS), accepted, now: Date.now() });
      gpuReadings.set(pool.worker.model, step.readings);
      gpuInput = { ...step, floor: gpuFloor(servedSequences(pool.worker.model)) };
    }
    let decision = decideTarget({ target: pool.target, active: peak, waiting, window, pressure, gpu: gpuInput, ...(gpu ? { ceiling: gpuCeiling(process.env, servedSequences(pool.worker.model)) } : {}) });
    const offered = grants.find((g) => g.model === pool.worker.model) ?? null;
    const grant = offered && !(await grantAlreadyApplied(pool.worker.model, offered.fingerprint, gen)) ? offered : null;
    if (gen !== generation) return null;
    const granted = applyGrant({ target: pool.target, stableHigh: pool.stableHigh, decision, grant, ...(gpu ? { ceiling: gpuCeiling(process.env, servedSequences(pool.worker.model)) } : {}) });
    decision = granted.decision;
    /*
     * Just after a restart the database is busiest (boot passes, a deploy's verification), so
     * for BOOT_GRACE_MS the lane opens at most START_TARGET slots (`fill` below). The hold caps
     * the slots, never what the lane learned: it used to write START_TARGET into the target and
     * its saved row, so the next restart resumed at max(2, 2/2) = 2 and a lane restarted by
     * ~76 deploys a day spent its life climbing from 2. The target, its `since` and the saved
     * row are left exactly as they were; the step's decision applies once the hold ends.
     */
    const holding = Date.now() - poolStartedAt < BOOT_GRACE_MS;
    if (holding) {
      decision = { ...decision, target: pool.target, reason: `starting up: ${START_TARGET} slot(s) open for the first minutes; the learned target of ${pool.target} is kept`, stable: false };
    }
    /*
     * Restore first, then scale only the measured constraint (S-0171). Growth
     * past what this model has already proven runs is allowed only when the
     * latest recorded stage-capacity reading names no failing route, a
     * constrained stage these slots serve, and a measured gain above zero
     * (`gateGrowth`). Regaining proven capacity is restoring, never held.
     */
    if (decision.target > pool.target) {
      // A GPU's served sequences count as proven: the pod already runs them in one batch (`servedSequences`).
      const proven = gpu ? Math.max(pool.stableHigh, servedSequences(pool.worker.model) ?? 0) : pool.stableHigh;
      const verdict = gateGrowth({ model: pool.worker.model, gpu: !!gpu, current: pool.target, proposed: decision.target, stableHigh: proven, recorded: stages, answering: answering(window) });
      if (verdict.held) decision = { ...decision, target: verdict.target, reason: verdict.reason!, stable: false };
      else if (verdict.reason) decision = { ...decision, reason: `${decision.reason}; ${verdict.reason}` };
    }
    // Every slot reaches the same database pool. Production, 2026-11-05 11:29Z: three
    // models' slots left 593 callers waiting on 8 connections, and audits threw. The
    // lane's slots together stay within a multiple of the pool's own ceiling.
    const othersTarget = [...pools.values()].reduce((sum, p) => (p === pool ? sum : sum + p.target), 0);
    const gpuBeside = !!config.runpod && [...pools.values()].some((p) => p !== pool && isRunpodSlot(p.worker.model));
    const share = poolShare({ gpu: !!gpu, models: pools.size, othersTarget, gpuBeside, perConnection, ...(poolOptions.poolMax !== undefined ? { poolMax: poolOptions.poolMax } : {}) });
    if (share !== null && decision.target > share) {
      // The cap bounds the step; it does not erase why the step was taken (the gate's
      // measured constraint stays on the record beside it).
      decision = { ...decision, target: share, reason: `${decision.reason}; held to its share of the database pool (${share} of ${share + othersTarget} slots at ${perConnection} per connection)`, stable: false };
    } else if (perConnection > SLOTS_PER_DB_CONNECTION && decision.target > pool.target) {
      decision = { ...decision, reason: `${decision.reason}; database pool measured carrying ${perConnection} slots per connection uncontended` };
    }
    if (decision.stable) pool.stableHigh = Math.max(pool.stableHigh, peak);
    pool.peakBusy = pool.busy;
    // An applied verdict is consumed once, whatever the caps below left of it; one the
    // controller's own measurements refused (a shrink, nothing waiting) is offered again next step.
    // Under the startup hold a grant is not consumed (nor recorded as held): it is offered again once the hold ends.
    if (grant && granted.applied && !holding) appliedGrants.set(pool.worker.model, grant.fingerprint);
    if (granted.applied && !holding && decision.target === pool.target) {
      await recordBinEvent({
        eventType: 'FREE_LANE_CAPACITY',
        workloadClass: pool.worker.model,
        outcome: 'HOLD',
        reason: `${pool.target} -> ${pool.target}: grant held by the controller's caps (allocation ${grant!.fingerprint}): ${decision.reason}`.slice(0, 400),
        measures: { waiting, busy: pool.busy, peakBusy: peak, granted: grant!.units },
        evidenceClass: 'MEASURED',
      });
    }
    if (decision.target !== pool.target) {
      await recordBinEvent({
        eventType: 'FREE_LANE_CAPACITY',
        workloadClass: pool.worker.model,
        outcome: decision.target > pool.target ? 'GROW' : 'SHRINK',
        reason: `${pool.target} -> ${decision.target}: ${decision.reason}`.slice(0, 340) + (granted.applied && !decision.reason.includes(`(allocation ${grant!.fingerprint})`) ? ` (allocation ${grant!.fingerprint})` : ''),
        measures: { waiting, busy: pool.busy, peakBusy: peak, ...(granted.applied ? { granted: grant!.units } : {}), ...window, lagMs: Math.round(pressure.lagMs), cpu: Number(pressure.cpu.toFixed(2)), ...(pressure.loop !== undefined ? { loop: Number(pressure.loop.toFixed(2)), processCpu: Number((pressure.processCpu ?? 0).toFixed(2)), ...(pressure.machine !== undefined ? { machine: Number(pressure.machine.toFixed(2)) } : {}) } : {}), db: pressure.db, dbContended: pressure.dbContended ?? false, ...(pressure.databaseSample ? { databaseSample: pressure.databaseSample } : {}), perConnection, connectionLoad: load },
        evidenceClass: 'MEASURED',
      });
    }
    // Drain the capacity write paired with an entered event before a restart can read it.
    if (decision.target !== pool.target) pool.since = Date.now();
    pool.target = decision.target;
    if (!holding) await writeCapacity(pool.worker.model, pool.target, pool.stableHigh, decision.reason);
    if (gen !== generation) return null;
    fill(pool, config, holding ? START_TARGET : pool.target);
    reading.models.push({
      model: pool.worker.model,
      route: routeLabel(config, pool.worker.model),
      target: pool.target,
      running: pool.running,
      busy: peak,
      stableHigh: pool.stableHigh,
      window,
      reason: decision.reason,
    });
  }
  // The dedicated project cannot start, restart, replace or keep the paid pod running.
  if (config.runpod) {
    const inFlight = runpodEligibleFreeLaneLeases();
    // An item every model is waiting out keeps nothing busy: the pod is not kept on for it.
    const takeable = Math.max(0, demand.runpod - coolingForEveryModel([...pools.values()].map((p) => p.worker.model)));
    void superviseRunpodPod({ waiting: takeable, inFlight }).catch(() => undefined);
  }
  // Work waits and no slot holds any: say why the lane declined what it was offered (rule 9).
  const anyBusy = [...pools.values()].some((p) => p.busy > 0 || p.peakBusy > 0);
  if (waiting > 0 && !anyBusy && Date.now() - lastIdleRecord >= IDLE_RECORD_MS) {
    lastIdleRecord = Date.now();
    await recordBinEvent({
      eventType: 'FREE_LANE_IDLE',
      outcome: 'IDLE_WITH_WORK',
      reason: `${waiting} item(s) waiting and no slot busy`,
      measures: { waiting, declined: freeLaneSkips() },
      evidenceClass: 'MEASURED',
    }).catch(() => undefined);
  }
  if (gen !== generation) return null;
  try {
    await closeFiledFreeLaneBins();
  } catch (error) {
    console.warn('[free-lane] closing filed bins failed:', (error as Error).message);
  }
  if (gen !== generation) return null;
  lastReading = reading;
  return reading;
}

/** Whether this process's pool is running (the activation's recovery restarts one that is not). */
export function adaptivePoolRunning(): boolean {
  return controlTimer !== null;
}

/** The current adaptive pool's scoped structural verdict for a fresh attempt. */
type StandingVerificationObservation = {
  at: string;
  outcome: StandingVerificationRoleRefusal | 'POOL_UNAVAILABLE' | 'CONFIG_MISMATCH' | 'SLOTS_INACTIVE' | 'PAIR_READY' |
    'PROJECT_MEMBERSHIP_NOT_ACTIVE' | 'PROJECT_MEMBERSHIP_READ_FAILED';
  /** Exact process-local values at a capacity refusal, not a live pool counter. */
  fragmentCapacity?: StandingVerificationFragmentCapacity;
};

let lastStandingVerificationObservation: StandingVerificationObservation | null = null;

export function standingVerificationObservation(): StandingVerificationObservation | null {
  return lastStandingVerificationObservation;
}

export type StandingRecoveryOpportunity = <T>(
  passCurrent: () => boolean,
  attempt: (mayBegin: () => boolean) => Promise<T>,
) => Promise<T | null>;

export async function standingVerificationRecoveryExecutors(
  projectId: string,
  options: { confirmStalledMemberships?: boolean; onFragmentCapacity?: (offer: StandingRecoveryOpportunity) => void } = {},
): Promise<{ researcherWorkerId: string; verifierWorkerId: string } | null> {
  const observe = (outcome: StandingVerificationObservation['outcome'], fragmentCapacity?: StandingVerificationFragmentCapacity) => {
    if (projectId === SYSTEM_COMMERCIAL_PROJECT_ID) {
      lastStandingVerificationObservation = {
        at: new Date().toISOString(), outcome, ...(fragmentCapacity ? { fragmentCapacity } : {}),
      };
    }
    return null;
  };
  if (stopped || !adaptivePoolRunning() || workersCache.length !== 2) return observe('POOL_UNAVAILABLE');
  const config = poolOptions.config ?? laneConfig();
  if (!config || config.models.length !== workersCache.length) return observe('CONFIG_MISMATCH');
  const workers = workersCache;
  const observedGeneration = generation;
  const active = () => !stopped && adaptivePoolRunning() && generation === observedGeneration &&
    workers === workersCache && workers.every((worker, index) => {
      const pool = pools.get(worker.model);
      return config.models[index] === worker.model && pool?.worker.workerId === worker.workerId &&
        pool.target > 0 && pool.running > 0;
    });
  if (!active()) return observe('SLOTS_INACTIVE');
  const roleReading: { refusal?: StandingVerificationRoleRefusal } = {};
  const refuse = (reason: StandingVerificationRoleRefusal, fragmentCapacity?: StandingVerificationFragmentCapacity) => {
    roleReading.refusal = reason;
    observe(reason, fragmentCapacity);
  };
  let pair = standingVerificationRoleWitness(projectId, workers, config, Date.now(), refuse);
  // A native worker may stay on one answer longer than the claim cache lives.
  // For an already-selected stalled hold, read only the two exact memberships.
  // This does not provision, warm the ordinary claim cache or call a provider.
  if (!pair && options.confirmStalledMemberships && projectId === SYSTEM_COMMERCIAL_PROJECT_ID &&
      roleReading.refusal === 'PROJECT_MEMBERSHIP_NOT_CACHED') {
    const memberships = await Promise.all(workers.map((worker) => getMembership(projectId, 'WORKER', worker.workerId)))
      .catch(() => null);
    if (!memberships) return observe('PROJECT_MEMBERSHIP_READ_FAILED');
    if (!memberships.every((membership) => membership?.active &&
        CONNECTOR_SCOPES.every((scope) => membership.scopes.includes(scope)))) {
      return observe('PROJECT_MEMBERSHIP_NOT_ACTIVE');
    }
    if (!active()) return observe('SLOTS_INACTIVE');
    pair = standingVerificationRoleWitness(projectId, workers, config, Date.now(), refuse, workers.map((worker) => worker.workerId));
  }
  if (pair) observe('PAIR_READY');
  else if (projectId === SYSTEM_COMMERCIAL_PROJECT_ID && options.confirmStalledMemberships &&
      roleReading.refusal === 'FRAGMENT_CAPACITY') {
    // Yield no more than one existing idle retry interval in this pool generation.
    options.onFragmentCapacity?.((passCurrent, attempt) =>
      useStandingFragmentOpportunity(() => active() && passCurrent(), IDLE_SLEEP_MS, attempt));
  }
  return pair;
}

/**
 * The keyed search queries already sent today, read back from the recorded
 * search events, so a restart does not hand the daily ceiling out a second time
 * (invariant 18). Every recorded outcome but CEILING was a sent query.
 */
async function seedKeyedSearchCeilings(): Promise<void> {
  const now = Date.now();
  const since = `${new Date(now).toISOString().slice(0, 10)}T00:00:00.000Z`;
  for (const provider of KEYED_SEARCH_PROVIDERS) {
    const row = await getDb().get<{ n: number | string }>(
      `SELECT COUNT(*) AS n FROM bin_events
        WHERE event_type = 'SOURCE_SEARCH' AND at >= ? AND provider = ? AND outcome <> 'CEILING'`,
      [since, provider.id],
    );
    seedKeyedSearchUsage(provider.id, Number(row?.n ?? 0) * provider.cost, now);
  }
  // Firecrawl's scrape route spends from the same daily credit count as its search.
  const scrapes = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM bin_events
      WHERE event_type = '${FIRECRAWL_SCRAPE_EVENT}' AND at >= ? AND outcome <> 'CEILING'`,
    [since],
  );
  const searches = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM bin_events
      WHERE event_type = 'SOURCE_SEARCH' AND at >= ? AND provider = ? AND outcome <> 'CEILING'`,
    [since, FIRECRAWL_PROVIDER_ID],
  );
  seedKeyedSearchUsage(FIRECRAWL_PROVIDER_ID, Number(searches?.n ?? 0) * firecrawlSearch.cost + Number(scrapes?.n ?? 0) * FIRECRAWL_SCRAPE_COST, now);
}

/** Start the adaptive pool. Off when no free model is configured. */
export function startAdaptivePool(options: PoolOptions = {}, intervalMs = CONTROL_MS): void {
  if (controlTimer) return;
  generation += 1;
  poolOptions = options;
  stopped = false;
  poolStartedAt = options.startedAt ?? (options.pressure ? 0 : Date.now());
  // Every sent search is a row naming the provider that answered or refused it
  // (§88, DISCOVERY.SEARCH): a refusal is not a silence, and production can
  // measure the keyed provider against DuckDuckGo.
  setSearchEventRecorder((event) => {
    void recordBinEvent({
      eventType: 'SOURCE_SEARCH',
      provider: event.provider,
      outcome: event.outcome,
      reason: event.detail,
      measures: { status: event.status, results: event.results },
      evidenceClass: 'MEASURED',
    }).catch(() => undefined);
  });
  void seedKeyedSearchCeilings().catch(() => undefined);
  const tick = (): void => {
    void controlStep().catch((error) => console.warn('[free-lane] control step failed:', (error as Error).message));
  };
  tick();
  controlTimer = setInterval(tick, intervalMs);
  controlTimer.unref?.();
}

export function stopAdaptivePool(): void {
  stopped = true;
  cancelStandingFragmentOpportunity();
  generation += 1;
  if (controlTimer) clearInterval(controlTimer);
  controlTimer = null;
  pools.clear();
  workersCache = [];
  appliedGrants.clear();
  gpuReadings.clear();
}

/**
 * Spare free-lane capacity, in research "surfaces", for §78's generation sizing.
 *
 * §78 grows a goal's search with the idle fleet, and counted the fleet as
 * Claude routine surfaces. Under §84 those cannot take play research, so for a
 * non-Brain project the spare is the free lane's: slots its controller has
 * granted that are neither busy nor already spoken for by waiting work, in
 * units of `SLOTS_PER_SURFACE` (a round queues several jobs). Zero while answers
 * are mostly failing, so generation never outruns useful work, and capped per
 * reading so a burst of room is opened in steps the controller can follow.
 */
export const SLOTS_PER_SURFACE = 4;
const MAX_SPARE_SURFACES = 8;

/**
 * One model's proven room in slots. Pure.
 *
 * What it has proven it runs (`stable_high`) or holds now (`target`), and for a
 * GPU slot also the sequences its pod batches at once (`servedSequences`) —
 * the same "proven" `controlStep`'s growth gate already reads. Without it a
 * GPU's room was its own decayed target: production, 2026-11-17 08:28Z, an
 * H200 serving gpt-oss-120b (up to 128 sequences) read as 3 slots with 3 busy,
 * no spare, so the discovery grant could not grow and 568 ideas waited beside
 * a GPU running two jobs. The served room is still bounded by the GPU's
 * runaway guard and the lane's share of the database pool, so it never claims
 * more than the controller could actually grant.
 */
export function provenSlots(input: { target: number; stableHigh: number; served: number | null; share: number | null; ceiling?: number }): number {
  const served = input.served === null ? 0 : Math.min(input.served, input.ceiling ?? SAFETY_CEILING, input.share ?? Number.POSITIVE_INFINITY);
  return Math.max(input.target, input.stableHigh, served);
}

/**
 * The lane's database-pool ceiling as `slotShare` reads it. A test seam: the
 * pool the lane shares is measured on Postgres and absent on SQLite, so a
 * reading that depends on it states which pool it was taken against.
 */
export interface PoolSeam {
  /** The workload pool's ceiling; null for an unmeasured pool. Omitted, this process's own. */
  poolMax?: number | null;
}

/** The lane's proven room in slots across its models now; 0 when there is no lane. */
export async function freeLaneProvenSlots(seam: PoolSeam = {}): Promise<number> {
  const config = laneConfig();
  if (!config) return 0;
  const recorded = await readCapacity();
  // The lane's models now; a row for a model no longer configured is history.
  const current = recorded.filter((r) => config.models.includes(r.model));
  const rows = current.length > 0 ? current : recorded;
  const models = Math.max(1, rows.length);
  const total = rows.reduce((sum, r) => sum + r.target, 0);
  return (
    rows.reduce((sum, r) => {
      const gpu = !!config.runpod && isRunpodSlot(r.model);
      const served = gpu ? servedSequences(r.model) : null;
      // The same share the controller applies (`poolShare`): the GPU's is what the other models do not hold.
      const gpuBeside = !!config.runpod && rows.some((o) => o !== r && isRunpodSlot(o.model));
      const share = poolShare({ gpu, models, othersTarget: total - r.target, gpuBeside, ...('poolMax' in seam ? { poolMax: seam.poolMax ?? null } : {}) });
      return sum + provenSlots({ target: r.target, stableHigh: r.stableHigh, served, share, ceiling: gpuCeiling(process.env, served) });
    }, 0) || START_TARGET * 2
  );
}

export async function freeLaneSpareSurfaces(now = Date.now(), seam: PoolSeam = {}): Promise<number> {
  const config = laneConfig();
  if (!config) return 0;
  const db = getDb();
  /*
   * The room is what each model has proven it runs (`stable_high`), not its
   * current target. The controller lowers a target when nothing is waiting, so
   * reading the target made idleness self-sustaining: production, 2026-11-07,
   * targets 2 and 2 against stable highs 19 and 26 left one surface of room,
   * the $10K goal could open no new round over seven still open, and the GPU
   * reported "no research waiting" while the plan lacked evidence on 17 of 19
   * openings. Room opened here is work queued, which raises the target again.
   * A GPU's served sequences count as proven too (`provenSlots`).
   */
  const granted = await freeLaneProvenSlots(seam);
  const busy = await db.get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM work_items WHERE state = 'LEASED' AND lease_expires_at > ?
       AND worker_id IN (SELECT k.id FROM workers k WHERE k.name IN ('free-lane-a', 'free-lane-b'))`,
    [new Date(now).toISOString()],
  );
  const recent = await db.all<{ outcome: string; n: number | string }>(
    "SELECT outcome, COUNT(*) AS n FROM bin_events WHERE event_type = 'FREE_LANE_ITEM' AND at >= ? GROUP BY outcome",
    [new Date(now - 30 * 60_000).toISOString()],
  );
  const ok = Number(recent.find((r) => r.outcome === 'SUBMITTED')?.n ?? 0);
  const all = recent.reduce((sum, r) => sum + Number(r.n), 0);
  if (all >= 10 && ok / all < 0.3) return 0;
  const free = granted - Number(busy?.n ?? 0) - (await waitingNow());
  return Math.max(0, Math.min(MAX_SPARE_SURFACES, Math.floor(free / SLOTS_PER_SURFACE)));
}
