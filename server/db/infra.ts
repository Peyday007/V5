/**
 * What a database failure *is*, and the control plane that must survive one.
 *
 * Two things live here because every layer above `server/db/` needs both and
 * neither may depend on the services that use them.
 *
 * **One classification.** A credential that could not be *checked* is a
 * different fact from a credential that was checked and refused, and for a long
 * time Brain said both in one sentence: an MCP request whose authentication
 * threw on a pool timeout was answered `503 "Not authorized."`, so a connector
 * Claude held perfectly well read — to Claude, to the worker and to the person
 * notified — as unauthorized, and whoami failed in exactly those words during
 * every Supabase hiccup. `classifyInfraFailure` is the one place that decides
 * *Brain's database could not answer*, and every surface that has to tell the
 * two apart asks it rather than matching strings of its own.
 *
 * **One control plane.** Authenticating a credential, rotating a refresh token,
 * answering whoami and recording that a session arrived are a handful of
 * indexed lookups each, and they used to queue behind every research audit,
 * factory tick and operator read for the same ten connections. Under load the
 * last connection went to whichever caller asked first, and a slow archive
 * query could make a valid connector look dead. `asControlPlane` marks an async
 * context whose statements the Postgres adapter sends to a small pool of its
 * own, carved out of the same ceiling rather than added to it — so the pooler's
 * shared client limit is not spent any faster, and heavy work is what slows
 * down instead.
 *
 * Counters are in memory and per process. They are a reading of *this*
 * process's experience, which is the thing the operator report needs; the
 * durable record of an incident is `infra_incidents`, written by
 * `services/infra/incidents.ts` from the listener below.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import * as diagnosticsChannel from 'node:diagnostics_channel';
import { Session as InspectorSession } from 'node:inspector';
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import { readFileSync } from 'node:fs';

/* ------------------------------------------------------------------------- */
/* Classification                                                            */
/* ------------------------------------------------------------------------- */

export type InfraFailureKind =
  /** Brain's own pool had no connection to hand out in time. */
  | 'POOL_CHECKOUT_TIMEOUT'
  /** The pooler in front of the database accepted us and could not get a backend. */
  | 'POOLER_CHECKOUT_TIMEOUT'
  /** The pooler refused a new client outright (session-mode client limit). */
  | 'POOLER_REFUSED'
  /** A statement ran past `statement_timeout` (SQLSTATE 57014). */
  | 'STATEMENT_TIMEOUT'
  /** The connection broke, or could not be opened, or the server is going away. */
  | 'CONNECTION_LOST'
  /** The database or its storage API answered that it is unavailable. */
  | 'DATABASE_UNAVAILABLE'
  /**
   * The database answered, but only after the connecting client's own budget
   * had run out (`SLOW_ARRIVAL_MS`). Nothing failed on Brain's side, and the
   * session on the other end still gave up: a Claude connector that waited 30 s
   * for `initialize` or a token refresh marks itself failed for that session.
   * Without this the only trace was a fired session that "never checked in".
   */
  | 'SLOW_ANSWER';

/**
 * How long an answer on a session's arrival path may take before the client is
 * presumed to have given up. Claude's MCP connect timeout is about 30 s; this
 * is under it, so an answer that late is counted even when the client's clock
 * started a moment before Brain's.
 */
export const SLOW_ARRIVAL_MS = 25_000;

/** SQLSTATEs that say the server, not the statement, is the problem. */
const UNAVAILABLE_SQLSTATES = new Set([
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '53300', // too_many_connections
  '53400', // configuration_limit_exceeded
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '08P01', // protocol_violation: what a pooler dropping a session mid-flight looks like
  '57P05', // idle_session_timeout
  '25P03', // idle_in_transaction_session_timeout
  '53100', // disk_full
  '53200', // out_of_memory
]);

/**
 * Socket errnos — but only on the error itself, never found by walking a
 * `cause`. `fetch` wraps exactly these in `TypeError('fetch failed')`, and a
 * storage, forge or Routine-fire call failing on the network is not the
 * database: reporting it to a worker as "Brain's database is busy" would be the
 * same wrong sentence this module exists to stop, one subsystem along.
 */
const CONNECTION_ERRNOS = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE']);

/**
 * Errnos that are the database only when the database adapter threw them.
 * A timeout or a DNS failure from an outbound HTTP call — a Routine fire, a
 * provider — is not Brain's database being unreachable, and saying so would be
 * the wrong sentence this module exists to stop.
 */
const DATABASE_ONLY_ERRNOS = new Set(['ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ENOTFOUND']);

/** Called by the database adapter on every error it throws. */
export function markDatabaseError(error: unknown): void {
  if (error && typeof error === 'object' && !('brainDatabase' in error)) {
    try {
      Object.defineProperty(error, 'brainDatabase', { value: true, enumerable: false });
    } catch {
      // A frozen error is classified on its own terms.
    }
  }
}

function textOf(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : '';
}

/**
 * Whether this error means Brain's database could not answer, and which way.
 *
 * Null for everything else — a constraint violation, a syntax error, a bug, a
 * failed HTTP call to some other service — because calling those
 * "infrastructure" would hide a defect behind a retry. The patterns are the
 * driver's and the pooler's own sentences, anchored, not words that could
 * appear in any message. Walks `cause` for the database's own shapes only,
 * because the adapter wraps a pool timeout in a sentence of its own.
 */
export function classifyInfraFailure(error: unknown, depth = 0): InfraFailureKind | null {
  if (!error || typeof error !== 'object' || depth > 3) return null;
  const text = textOf(error);
  const code = (error as { code?: unknown }).code;

  if ('brainPool' in error) return 'POOL_CHECKOUT_TIMEOUT';
  if (text === 'timeout exceeded when trying to connect') return 'POOL_CHECKOUT_TIMEOUT';
  if (text.includes('(ECHECKOUTTIMEOUT)')) return 'POOLER_CHECKOUT_TIMEOUT';
  if (text.includes('(EMAXCONNSESSION)')) return 'POOLER_REFUSED';
  if (code === '57014' || /canceling statement due to statement timeout/.test(text)) return 'STATEMENT_TIMEOUT';
  // lock_timeout: the control plane's bound on waiting behind another holder.
  if (code === '55P03' && /lock timeout/.test(text)) return 'STATEMENT_TIMEOUT';
  if (typeof code === 'string' && UNAVAILABLE_SQLSTATES.has(code)) return 'DATABASE_UNAVAILABLE';
  if (
    /^Connection terminated|^Client has encountered a connection error|^The database connection has been closed|server closed the connection unexpectedly|^Connection ended unexpectedly|SSL connection has been closed unexpectedly|^Query read timeout/.test(
      text,
    )
  ) {
    return 'CONNECTION_LOST';
  }
  if (/configured for Postgres but could not reach/.test(text)) return 'DATABASE_UNAVAILABLE';
  // pg's sentence for a client the pool already ended — a connection that went
  // away under a caller, not a defect in what it asked.
  if (/^Client was closed and is not queryable/.test(text)) return 'CONNECTION_LOST';
  // Supavisor speaks in `(ESOMETHING) …` under the generic internal-error code;
  // the two above are named because their remedies differ, the rest are its
  // own refusals to hand over a backend.
  if (code === 'XX000' && /^\(E[A-Z_]+\) /.test(text)) return 'DATABASE_UNAVAILABLE';
  // SQLite's lock contention: the local database answering "not now".
  if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED' || /^database is locked/.test(text)) return 'DATABASE_UNAVAILABLE';
  if (depth === 0 && typeof code === 'string' && CONNECTION_ERRNOS.has(code) && text !== 'fetch failed') {
    return 'CONNECTION_LOST';
  }
  if (depth === 0 && typeof code === 'string' && DATABASE_ONLY_ERRNOS.has(code) && 'brainDatabase' in error) {
    return 'CONNECTION_LOST';
  }
  if (text === 'fetch failed') return null;

  const cause = (error as { cause?: unknown }).cause;
  return cause ? classifyInfraFailure(cause, depth + 1) : null;
}

/* ------------------------------------------------------------------------- */
/* The control plane                                                         */
/* ------------------------------------------------------------------------- */

export type WorkloadClass = 'CONTROL' | 'WORKLOAD';

const workloadClass = new AsyncLocalStorage<WorkloadClass>();

/**
 * Run `fn` on the control plane: authentication, token rotation, whoami and
 * session arrival. Nothing heavy belongs here — a control-plane caller that
 * scanned the archive would starve the very thing this exists to protect.
 */
export function asControlPlane<T>(fn: () => Promise<T>): Promise<T> {
  return workloadClass.run('CONTROL', fn);
}

/** Leave the control plane for the work a request goes on to do. */
export function asWorkload<T>(fn: () => Promise<T>): Promise<T> {
  return workloadClass.run('WORKLOAD', fn);
}

export function currentWorkloadClass(): WorkloadClass {
  return workloadClass.getStore() ?? 'WORKLOAD';
}

/**
 * How many of a pool ceiling the control plane is given.
 *
 * Carved out of the ceiling, never added to it: the app's total against the
 * pooler is unchanged. Below four there is nothing to carve — the operator
 * scripts run on one connection and the release harness on two, and splitting
 * those would halve work that is deliberately sequential.
 */
export function controlPlaneShare(poolSize: number): number {
  const raw = process.env['BRAIN_DATABASE_CONTROL_POOL_SIZE'];
  const asked = raw && /^\d+$/.test(raw) ? Number(raw) : 2;
  if (poolSize < 4) return 0;
  return Math.max(0, Math.min(asked, Math.floor(poolSize / 2)));
}

/* ------------------------------------------------------------------------- */
/* Counters and the incident listener                                        */
/* ------------------------------------------------------------------------- */

export interface InfraFailureObservation {
  kind: InfraFailureKind;
  /** Where it was felt: a request path, a tool, `pool`. Never a credential. */
  surface: string;
  workloadClass: WorkloadClass;
  at: string;
}

const counts = new Map<string, number>();
const databaseCounts = new Map<string, number>();

/**
 * Count a failure the adapter felt, without making an incident of it.
 *
 * The adapter sees every failure — including the incident recorder's own
 * writes, which must never feed back into the recorder — and does not know
 * which request it belonged to. The incident is the caller's to note, with the
 * surface it was felt on; this is the raw count the report prints beside it.
 */
export function countDatabaseFailure(kind: InfraFailureKind): void {
  const key = `${currentWorkloadClass()}:${kind}`;
  databaseCounts.set(key, (databaseCounts.get(key) ?? 0) + 1);
  recentDatabaseFailures.push({ at: Date.now(), kind });
  if (recentDatabaseFailures.length > RECENT_LIMIT) recentDatabaseFailures.splice(0, recentDatabaseFailures.length - RECENT_LIMIT);
}

/**
 * When each felt failure happened and what kind it was, for the pressure
 * reading (`db/pressure.ts`), which decides which kinds mean overload.
 */
const recentDatabaseFailures: { at: number; kind: InfraFailureKind }[] = [];

/** Felt failures since a moment, by kind. */
export function databaseFailuresSince(sinceMs: number): Partial<Record<InfraFailureKind, number>> {
  const out: Partial<Record<InfraFailureKind, number>> = {};
  for (let i = recentDatabaseFailures.length - 1; i >= 0 && recentDatabaseFailures[i]!.at >= sinceMs; i--) {
    const kind = recentDatabaseFailures[i]!.kind;
    out[kind] = (out[kind] ?? 0) + 1;
  }
  return out;
}

export function databaseFailureCounts(): Record<string, number> {
  return Object.fromEntries([...databaseCounts.entries()].sort());
}
const listeners: ((observation: InfraFailureObservation) => void)[] = [];
const recent: InfraFailureObservation[] = [];
const RECENT_LIMIT = 500;

/**
 * Say that an infrastructure failure was felt.
 *
 * Synchronous and cannot throw: it is called from inside the failure it is
 * reporting, and a report that could fail would replace the failure.
 */
export function noteInfraFailure(kind: InfraFailureKind, surface: string, at = new Date()): void {
  const observation: InfraFailureObservation = {
    kind,
    surface,
    workloadClass: currentWorkloadClass(),
    at: at.toISOString(),
  };
  const key = `${observation.workloadClass}:${kind}`;
  counts.set(key, (counts.get(key) ?? 0) + 1);
  recent.push(observation);
  if (recent.length > RECENT_LIMIT) recent.splice(0, recent.length - RECENT_LIMIT);
  for (const listener of listeners) {
    try {
      listener(observation);
    } catch {
      // A listener is a convenience; the count above is the reading.
    }
  }
}

export function onInfraFailure(listener: (observation: InfraFailureObservation) => void): () => void {
  listeners.push(listener);
  return () => {
    const index = listeners.indexOf(listener);
    if (index >= 0) listeners.splice(index, 1);
  };
}

/** `CONTROL:STATEMENT_TIMEOUT → 3`, and so on, since this process started. */
export function infraFailureCounts(): Record<string, number> {
  return Object.fromEntries([...counts.entries()].sort());
}

export function recentInfraFailures(sinceIso?: string): InfraFailureObservation[] {
  return sinceIso ? recent.filter((o) => o.at >= sinceIso) : [...recent];
}

/** Tests only. */
export function resetInfraCounters(): void {
  counts.clear();
  databaseCounts.clear();
  recent.length = 0;
  recentDatabaseFailures.length = 0;
  recentStatements.clear();
  timedCheckouts.clear();
}

/* ------------------------------------------------------------------------- */
/* Latency                                                                   */
/* ------------------------------------------------------------------------- */

const latencies = new Map<string, number[]>();
const LATENCY_SAMPLES = 500;

/** Record how long a control-plane operation took, in milliseconds. */
export function noteLatency(operation: string, ms: number): void {
  const samples = latencies.get(operation) ?? [];
  samples.push(ms);
  if (samples.length > LATENCY_SAMPLES) samples.splice(0, samples.length - LATENCY_SAMPLES);
  latencies.set(operation, samples);
}

export interface LatencySummary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

export function latencySummary(): Record<string, LatencySummary> {
  const out: Record<string, LatencySummary> = {};
  for (const [operation, samples] of latencies) {
    const sorted = [...samples].sort((a, b) => a - b);
    const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
    out[operation] = { count: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted.at(-1) ?? 0 };
  }
  return out;
}

export function resetLatencies(): void {
  latencies.clear();
  statements.clear();
  holds.clear();
  checkouts.clear();
  connectionChurn.clear();
}

/* ------------------------------------------------------------------------- */
/* Where database time goes                                                  */
/* ------------------------------------------------------------------------- */

/*
 * The connection report could say the workload pool was 8/8 with callers
 * queued, and could not say what held the eight. Two readings answer that, both
 * measured in this process and written beside its liveness:
 *
 *   statements  each distinct statement's count, total and slowest time, keyed
 *               by its own text (parameterised, so the text is the shape and
 *               never the content — no parameter is kept).
 *   holds       how long each kind of caller held a pooled connection: a
 *               transaction is keyed by the code that opened it, because a
 *               transaction that waits on something other than the database
 *               holds a connection the whole time and no statement shows it.
 *
 * **What a statement's time is, said precisely (INF-2).** It used to be one
 * number from before the pool checkout to the answer, so a statement that
 * waited three minutes for one of Brain's own connections and a statement the
 * server took three minutes to run read the same — and production recorded
 * single-row writes at 154–210 s against a server-side `statement_timeout` of
 * 120 s, which no executing statement can outlive. The two halves are now
 * kept apart:
 *
 *   wait      `pool.connect()` until a client is in hand: Brain's own pool
 *             (a ceiling, or something holding a client) — and, for a
 *             connection being opened, the dial through the pooler.
 *   response  the client in hand until the answer is back. This is **not**
 *             server execution time: it also contains the pooler handing the
 *             session a backend, the network both ways, lock waits on the
 *             server, and any stall of this process's own event loop, which
 *             delays the moment the answer is *noticed*. Read it beside the
 *             event-loop delay and the server's wait events, never alone.
 *
 * Bounded: past STATEMENT_KEYS the smallest total is evicted, so a process that
 * runs for weeks keeps the statements that cost it most.
 */

interface CostTally {
  count: number;
  /** Time awaiting the response, a client already in hand. */
  totalMs: number;
  maxMs: number;
  /** Time waiting to obtain a pooled client first. Zero inside a transaction. */
  waitTotalMs: number;
  waitMaxMs: number;
}

const statements = new Map<string, CostTally>();
const holds = new Map<string, CostTally>();
const STATEMENT_KEYS = 300;
const STATEMENT_TEXT = 160;

function tally(map: Map<string, CostTally>, key: string, ms: number, waitMs: number): void {
  const entry = map.get(key);
  if (entry) {
    entry.count += 1;
    entry.totalMs += ms;
    if (ms > entry.maxMs) entry.maxMs = ms;
    entry.waitTotalMs += waitMs;
    if (waitMs > entry.waitMaxMs) entry.waitMaxMs = waitMs;
    return;
  }
  if (map.size >= STATEMENT_KEYS) {
    let smallest: string | null = null;
    let least = Infinity;
    for (const [k, v] of map) {
      if (v.totalMs + v.waitTotalMs < least) {
        least = v.totalMs + v.waitTotalMs;
        smallest = k;
      }
    }
    if (smallest !== null) map.delete(smallest);
  }
  map.set(key, { count: 1, totalMs: ms, maxMs: ms, waitTotalMs: waitMs, waitMaxMs: waitMs });
}

/** Append frequent observations without shifting a full window on every write. */
class SampleWindow<T> {
  private readonly samples: T[] = [];
  private next = 0;

  constructor(private readonly capacity: number) {}

  record(sample: T): void {
    this.samples[this.next] = sample;
    this.next = (this.next + 1) % this.capacity;
  }

  clear(): void {
    this.samples.length = 0;
    this.next = 0;
  }

  get size(): number {
    return this.samples.length;
  }

  newest(offset: number): T {
    const index = (this.next + this.capacity - 1 - offset) % this.capacity;
    return this.samples[index]!;
  }

  /** A copy for summaries that sort their observations by value. */
  snapshot(): T[] {
    return this.samples.slice();
  }
}

/**
 * One statement, keyed by its parameterised text: how long it waited for a
 * pooled client (`waitMs`, zero inside a transaction) and how long the answer
 * then took (`responseMs`).
 */
export function noteStatement(sql: string, responseMs: number, waitMs = 0): void {
  tally(statements, sql.replace(/\s+/g, ' ').trim().slice(0, STATEMENT_TEXT), responseMs, waitMs);
  recentStatements.record({ at: Date.now(), ms: responseMs + waitMs });
}

/** Every statement's total time (wait plus response) with when it finished. */
const recentStatements = new SampleWindow<{ at: number; ms: number }>(2000);

export function statementTimesSince(sinceMs: number): number[] {
  const out: number[] = [];
  for (let offset = 0; offset < recentStatements.size; offset++) {
    const sample = recentStatements.newest(offset);
    if (!(sample.at >= sinceMs)) break;
    out.push(sample.ms);
  }
  return out;
}

/** How long a caller held a pooled connection, and waited to get it, keyed by what it was. */
export function noteConnectionHold(site: string, ms: number, waitMs = 0): void {
  tally(holds, site, ms, waitMs);
}

export interface CostReading extends CostTally {
  key: string;
}

function top(map: Map<string, CostTally>, n: number): CostReading[] {
  return [...map.entries()]
    .sort((a, b) => b[1].totalMs + b[1].waitTotalMs - (a[1].totalMs + a[1].waitTotalMs))
    .slice(0, n)
    .map(([key, v]) => ({
      key,
      count: v.count,
      totalMs: Math.round(v.totalMs),
      maxMs: Math.round(v.maxMs),
      waitTotalMs: Math.round(v.waitTotalMs),
      waitMaxMs: Math.round(v.waitMaxMs),
    }));
}

export function statementCosts(n = 15): CostReading[] {
  return top(statements, n);
}

export function connectionHolds(n = 15): CostReading[] {
  return top(holds, n);
}

/* ------------------------------------------------------------------------- */
/* Checkout waits and connection churn, per pool                             */
/* ------------------------------------------------------------------------- */

/**
 * Every wait for a pooled client, per pool — the reading that says whether
 * Brain's *own* pool is the queue. A long wait with the pool below its ceiling
 * is a connection being dialled through the pooler; a long wait at the
 * ceiling is Brain's callers queued behind each other.
 */
const checkouts = new Map<string, SampleWindow<number>>();

export function noteCheckout(pool: WorkloadClass, ms: number): void {
  let samples = checkouts.get(pool);
  if (!samples) {
    samples = new SampleWindow<number>(LATENCY_SAMPLES);
    checkouts.set(pool, samples);
  }
  samples.record(ms);
  timedCheckouts.record({ at: Date.now(), pool, ms });
}

/** The same waits with when they ended, so a controller can read one window rather than the last 500. */
const timedCheckouts = new SampleWindow<{ at: number; pool: WorkloadClass; ms: number }>(5000);

/**
 * The longest wait for a pooled client per pool since a moment (ms), 0 for a
 * pool nobody checked out of. What the free lane's controller reads to tell a
 * queue that cost something from a momentary one (`freeLane/capacity.ts`).
 */
export function longestCheckoutSince(sinceMs: number): Partial<Record<WorkloadClass, number>> {
  const out: Partial<Record<WorkloadClass, number>> = {};
  for (let offset = 0; offset < timedCheckouts.size; offset++) {
    const one = timedCheckouts.newest(offset);
    if (!(one.at >= sinceMs)) break;
    out[one.pool] = Math.max(out[one.pool] ?? 0, one.ms);
  }
  return out;
}

function summarise(samples: SampleWindow<number>): LatencySummary {
  const sorted = samples.snapshot().sort((a, b) => a - b);
  const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return { count: sorted.length, p50: Math.round(at(0.5)), p95: Math.round(at(0.95)), max: Math.round(sorted.at(-1) ?? 0) };
}

export function checkoutSummary(): Record<string, LatencySummary> {
  return Object.fromEntries([...checkouts.entries()].map(([pool, samples]) => [pool, summarise(samples)]));
}

/**
 * Connections each pool opened and closed since this process started (INF-3).
 *
 * Every connection Brain opens through Supabase's session-mode pooler costs the
 * server a `pgbouncer.get_auth` lookup, and every one it closes a `DISCARD
 * ALL`; `pg_stat_statements` counts both for *every* client of the database,
 * Supabase Storage included. These counters are Brain's own share, so the two
 * can be compared over one window instead of the server's total being blamed
 * on whichever client is being looked at.
 */
const connectionChurn = new Map<string, number>();
const CHURN_SINCE = new Date().toISOString();

export function noteConnectionChurn(pool: WorkloadClass, event: 'OPENED' | 'CLOSED'): void {
  const key = `${pool}:${event}`;
  connectionChurn.set(key, (connectionChurn.get(key) ?? 0) + 1);
}

export function connectionChurnReading(): { since: string; counts: Record<string, number> } {
  return { since: CHURN_SINCE, counts: Object.fromEntries([...connectionChurn.entries()].sort()) };
}

/* ------------------------------------------------------------------------- */
/* Event-loop delay                                                          */
/* ------------------------------------------------------------------------- */

/**
 * How late this process's event loop ran, measured rather than guessed (INF-2).
 *
 * A statement's response time is measured *by this process*, so a process
 * whose event loop was blocked — a long synchronous derivation, a CPU-bound
 * scan in JavaScript, GC — reads every statement that was in flight as slow,
 * however fast the server answered. Without this reading "the database took
 * 200 s" and "Brain did not look for 200 s" were indistinguishable.
 *
 * The window is the interval between two readings (the liveness write, about
 * every thirty seconds), so a stall shows in the window it happened in rather
 * than being averaged into the process's whole life. The worst ever stays.
 */
const EVENT_LOOP_RESOLUTION_MS = 20;
let loopHistogram: IntervalHistogram | null = null;
let loopWindowStartedAt = Date.now();
let loopWorstMs = 0;
let loopWorstAt: string | null = null;

export function ensureEventLoopMonitor(): void {
  if (loopHistogram) return;
  try {
    loopHistogram = monitorEventLoopDelay({ resolution: EVENT_LOOP_RESOLUTION_MS });
    loopHistogram.enable();
    loopWindowStartedAt = Date.now();
  } catch {
    loopHistogram = null;
  }
}

export interface EventLoopReading {
  /** Length of the window this reading covers, in ms. */
  windowMs: number;
  p50: number;
  p99: number;
  max: number;
  /** The longest delay seen since this process started, and when it ended. */
  worstMs: number;
  worstAt: string | null;
  /** Delay figures are beyond the sampling resolution only. */
  resolutionMs: number;
}

/** The delay since the last reading, then a fresh window. Null when unmeasurable. */
export function eventLoopReading(now = Date.now()): EventLoopReading | null {
  ensureEventLoopMonitor();
  const histogram = loopHistogram;
  if (!histogram) return null;
  const ms = (ns: number): number => (Number.isFinite(ns) ? Math.round(ns / 1e6) : 0);
  const count = histogram.count;
  const reading: EventLoopReading = {
    windowMs: now - loopWindowStartedAt,
    p50: count > 0 ? ms(histogram.percentile(50)) : 0,
    p99: count > 0 ? ms(histogram.percentile(99)) : 0,
    max: count > 0 ? ms(histogram.max) : 0,
    worstMs: 0,
    worstAt: null,
    resolutionMs: EVENT_LOOP_RESOLUTION_MS,
  };
  if (reading.max > loopWorstMs) {
    loopWorstMs = reading.max;
    loopWorstAt = new Date(now).toISOString();
  }
  reading.worstMs = loopWorstMs;
  reading.worstAt = loopWorstAt;
  histogram.reset();
  loopWindowStartedAt = now;
  return reading;
}
/* ------------------------------------------------------------------------- */
/* Stall attribution                                                         */
/* ------------------------------------------------------------------------- */

/**
 * Which work was in flight when the event loop stopped (2026-10-31).
 *
 * The delay histogram says the loop was blocked for up to 31 s on a 2 GB
 * machine with a third of its heap in use, so the stall is synchronous work and
 * not collection — and nothing said whose. A synchronous block runs inside one
 * of the activities in flight at that instant, so each stall is charged to every
 * labelled activity that was open across it. One stall cannot name the culprit;
 * the label present in every long stall can, and the totals here are that
 * intersection read as counts.
 */
const STALL_PROBE_MS = 250;
const STALL_RECORD_MS = 2_000;
const activeActivities = new Map<string, number>();
const stallTotals = new Map<string, { stalls: number; totalMs: number; maxMs: number }>();
const recentStalls: { ms: number; at: string; active: string[] }[] = [];
let stallTimer: ReturnType<typeof setInterval> | null = null;
let stallLast = Date.now();

/*
 * Every recorded stall with its time, for the pressure reading (§63): a
 * process whose own event loop is held is overloaded however fast the
 * database answers. Kept for the pressure window and no longer.
 */
const STALL_LOG_MS = 10 * 60_000;
const stallLog: { at: number; ms: number }[] = [];

/** Record one stall. Exported for tests; the probe is the only caller in production. */
export function noteStall(ms: number, at = Date.now()): void {
  stallLog.push({ at, ms });
  while (stallLog.length > 0 && stallLog[0]!.at < at - STALL_LOG_MS) stallLog.shift();
}

/** Milliseconds this process's event loop spent in stalls of 2 s or more since `sinceMs`. */
export function stalledMsSince(sinceMs: number): number {
  let total = 0;
  for (const one of stallLog) if (one.at >= sinceMs) total += one.ms;
  return total;
}

/** Tests only. */
export function resetStallLog(): void {
  stallLog.length = 0;
}

/*
 * Whether the probe's stalls feed the pressure reading. On in production. Off
 * under vitest by default: a test's own synchronous work (building a fresh
 * database, hashing a password, a whole pass run inline) is seconds of stall
 * on a loaded runner, which put suites that never asked about pressure into
 * SHEDDING and deferred the very passes they assert on
 * (opportunityReconsiderationWalk, cashAutonomousFunnel, autonomyChain on
 * 2026-11-12). The pressure suite drives `noteStall` directly.
 */
function stallsFeedPressure(): boolean {
  const setting = (process.env['BRAIN_STALL_PRESSURE'] ?? '').toLowerCase();
  if (setting === 'off' || setting === '0') return false;
  if (setting === 'on' || setting === '1') return true;
  return !process.env['VITEST'];
}

/**
 * The part of one probe's lateness the pressure gate is fed (2026-11-17).
 *
 * The profiler's restart is Brain's own diagnostics walking the heap, not
 * load: on 04b754ce one real 8.4 s stall plus the ~3.5 s restart it caused
 * read as "stalled 12s of the last 120s" and put the process into SHEDDING.
 * So the restart time overlapping the probe is subtracted, and what remains
 * counts only if it is still a recordable stall. Pure; exported for tests.
 */
export function pressureStallMs(lateMs: number, profilerRestartMs: number): number {
  const ms = lateMs - Math.max(0, profilerRestartMs);
  return ms >= STALL_RECORD_MS ? ms : 0;
}

function ensureStallProbe(): void {
  if (stallTimer) return;
  stallLast = Date.now();
  stallTimer = setInterval(() => {
    const now = Date.now();
    const late = now - stallLast - STALL_PROBE_MS;
    stallLast = now;
    const restart = takeProfilerRestartMs();
    if (late < STALL_RECORD_MS) return;
    // The profiler's own restart is not a stall the window should be kept for:
    // counting it is what made every window "hold a stall" and restart again.
    profileWindowStallMs = Math.max(profileWindowStallMs, late - restart);
    const active = [...activeActivities.keys(), ...(restart > 0 ? [PROFILER_RESTART_LABEL] : [])].sort();
    recentStalls.push({ ms: late, at: new Date(now).toISOString(), active });
    if (recentStalls.length > 20) recentStalls.shift();
    const loadMs = pressureStallMs(late, restart);
    if (loadMs > 0 && stallsFeedPressure()) noteStall(loadMs, now);
    for (const label of active.length > 0 ? active : ['(nothing labelled)']) {
      const t = stallTotals.get(label) ?? { stalls: 0, totalMs: 0, maxMs: 0 };
      t.stalls += 1;
      t.totalMs += late;
      t.maxMs = Math.max(t.maxMs, late);
      stallTotals.set(label, t);
    }
  }, STALL_PROBE_MS);
  stallTimer.unref?.();
  ensureStallProfiler();
  ensureOutboundCounter();
}

/* ------------------------------------------------------------------------- */
/* Stall profiles                                                            */
/* ------------------------------------------------------------------------- */

/**
 * The code that held the event loop, read from V8's own sampler (2026-11-06).
 *
 * Labels say which activities were open across a stall; on 2026-11-06 every
 * long stall was charged to the same three (`dispatch:tick`,
 * `factory:remote-tick`, `russell:reconcile-bins`) because they are always
 * open, so the label intersection named nobody — while 65 s stalls cost the
 * pool its connections (`CONNECTION_LOST`) and read as a database outage.
 *
 * So the process samples its own stack, in windows of a minute, and keeps the
 * window only when a stall happened inside it: the frames that spent the most
 * time on the CPU there, by their own time and by the nearest Brain frame
 * above them (a JSON.parse is charged to the Brain function that called it).
 * Sampling every 10 ms costs well under a percent of one core; a window with
 * no stall is dropped without being summarised.
 */
const PROFILE_WINDOW_MS = 60_000;
const PROFILE_SAMPLING_US = 10_000;
const PROFILES_KEPT = 3;
const PROFILE_FRAMES = 10;
let profileSession: InspectorSession | null = null;
let profileTimer: ReturnType<typeof setInterval> | null = null;
let profileWindowStallMs = 0;
const stallProfiles: StallProfile[] = [];

export interface StallProfileFrame {
  frame: string;
  ms: number;
}

export interface StallProfile {
  /** When the window closed. */
  at: string;
  windowMs: number;
  /** The longest stall inside the window. */
  stallMs: number;
  sampledMs: number;
  /** Frames by their own time on the CPU. */
  self: StallProfileFrame[];
  /** Time charged to the nearest frame in Brain's own source above each sample. */
  brain: StallProfileFrame[];
}

interface CpuProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  children?: number[];
}

export interface CpuProfile {
  nodes: CpuProfileNode[];
  samples?: number[];
  timeDeltas?: number[];
}

function frameName(node: CpuProfileNode): string {
  const { functionName, url, lineNumber } = node.callFrame;
  const name = functionName || '(anonymous)';
  if (!url) return name;
  const at = url.lastIndexOf('/server/');
  const scripts = url.lastIndexOf('/scripts/');
  const nm = url.lastIndexOf('/node_modules/');
  const short =
    nm >= 0 ? url.slice(nm + 1) : at >= 0 ? url.slice(at + 1) : scripts >= 0 ? url.slice(scripts + 1) : url.replace(/^.*\//, '');
  return `${name} ${short}:${lineNumber + 1}`;
}

function isBrainFrame(node: CpuProfileNode): boolean {
  const url = node.callFrame.url;
  return url.includes('/server/') && !url.includes('/node_modules/');
}

/** Self time and Brain-frame time per frame, from one V8 CPU profile. Pure. */
export function summarizeCpuProfile(profile: CpuProfile, limit = PROFILE_FRAMES): { sampledMs: number; self: StallProfileFrame[]; brain: StallProfileFrame[] } {
  const byId = new Map<number, CpuProfileNode>();
  const parent = new Map<number, number>();
  for (const node of profile.nodes) {
    byId.set(node.id, node);
    for (const child of node.children ?? []) parent.set(child, node.id);
  }
  const brainOf = new Map<number, string>();
  const nearestBrain = (id: number): string => {
    const known = brainOf.get(id);
    if (known !== undefined) return known;
    let cursor: number | undefined = id;
    let found = '(outside Brain source)';
    // With no Brain frame above it (a socket callback keeps no caller), the
    // nearest library frame still says whose work it was: pg, undici, ws.
    let library: string | null = null;
    while (cursor !== undefined) {
      const node = byId.get(cursor);
      if (!node) break;
      if (isBrainFrame(node)) {
        found = frameName(node);
        library = null;
        break;
      }
      if (library === null && node.callFrame.url.includes('/node_modules/')) {
        const url = node.callFrame.url;
        const pkg = url.slice(url.lastIndexOf('/node_modules/') + 14).split('/');
        library = `(library ${pkg[0]?.startsWith('@') ? `${pkg[0]}/${pkg[1] ?? ''}` : pkg[0]})`;
      }
      cursor = parent.get(cursor);
    }
    if (library) found = library;
    brainOf.set(id, found);
    return found;
  };
  const self = new Map<string, number>();
  const brain = new Map<string, number>();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  let sampledUs = 0;
  // A sample's delta is the time since the previous sample, which the sampled
  // stack was on the CPU for: the next delta belongs to this sample.
  for (let i = 0; i < samples.length; i++) {
    const node = byId.get(samples[i]!);
    if (!node) continue;
    const us = Math.max(0, deltas[i + 1] ?? deltas[i] ?? 0);
    if (node.callFrame.functionName === '(idle)') continue;
    sampledUs += us;
    const key = frameName(node);
    self.set(key, (self.get(key) ?? 0) + us);
    const owner = nearestBrain(node.id);
    brain.set(owner, (brain.get(owner) ?? 0) + us);
  }
  const top = (m: Map<string, number>): StallProfileFrame[] =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([frame, us]) => ({ frame, ms: Math.round(us / 1000) }));
  return { sampledMs: Math.round(sampledUs / 1000), self: top(self), brain: top(brain) };
}

function profilerWanted(): boolean {
  const setting = (process.env['BRAIN_STALL_PROFILER'] ?? '').toLowerCase();
  if (setting === 'off' || setting === '0') return false;
  if (setting === 'on' || setting === '1') return true;
  return !process.env['VITEST'];
}

function ensureStallProfiler(): void {
  if (profileSession || !profilerWanted()) return;
  try {
    const session = new InspectorSession();
    session.connect();
    session.post('Profiler.enable');
    session.post('Profiler.setSamplingInterval', { interval: PROFILE_SAMPLING_US });
    session.post('Profiler.start');
    profileSession = session;
    profileStartedAt = Date.now();
    profileWindowStallMs = 0;
    profileTimer = setInterval(() => rotateStallProfile(), PROFILE_WINDOW_MS);
    profileTimer.unref?.();
  } catch {
    profileSession = null;
  }
}

/*
 * The profiler is restarted only when there is something to keep.
 *
 * `Profiler.start` is not free: V8 walks the whole heap to log every compiled
 * function before it samples, synchronously, on the event loop. Measured
 * 1.5–1.6 s at a 1.2 GB heap on a development machine; production (56bc7f12,
 * 2026-11-17, heap 1.6 GB of 2.6 GB on a shared 2-vCPU host) stalled 2.0–2.8 s
 * at :09 of every minute — two to three seconds after each 60-second rotation —
 * and those stalls were charged to whatever was in flight
 * (`russell:project-kernels`, `cash:runMonetizationLedger`), drove the process
 * into SHEDDING ("stalled 12s of the last 120s"), and halved the free lane. The
 * instrument was the stall it reported, and because the restart's own stall
 * landed in the next window, every window then "held a stall" and was kept.
 *
 * So a window with no stall keeps sampling into the same profile rather than
 * paying a heap walk to start a new one, and the profile is closed when a
 * window did hold a stall (that profile is the one worth reading) or when it
 * has run `PROFILE_MAX_SPAN_MS`, which bounds what V8 accumulates. The restart
 * that follows is measured, charged to its own label, and not counted as the
 * next window's stall.
 */
const PROFILE_MAX_SPAN_MS = 30 * 60_000;
/*
 * And never sooner than this after the last start, stall or not (2026-11-17):
 * at a 1.7 GB heap a restart is a ~3.5 s stall of its own, and restarting after
 * every real stall turned a run of stalls into a run of restarts. A stall held
 * meanwhile stays in `profileWindowStallMs` and is kept at the next rotation.
 */
const PROFILE_MIN_SPAN_MS = 5 * 60_000;
const PROFILER_RESTART_LABEL = 'stall-profiler:restart';
let profileStartedAt = Date.now();
let profilerRestartMs = 0;

function takeProfilerRestartMs(): number {
  const ms = profilerRestartMs;
  profilerRestartMs = 0;
  return ms;
}

/** Whether a window's end should close the running profile. Pure; exported for tests. */
export function profileRotationDue(input: { windowStallMs: number; spanMs: number }): boolean {
  if (input.spanMs < PROFILE_MIN_SPAN_MS) return false;
  return input.windowStallMs >= STALL_RECORD_MS || input.spanMs >= PROFILE_MAX_SPAN_MS;
}

/** What `rotateStallProfile` needs of an inspector session. */
export interface ProfilerSession {
  post(method: 'Profiler.stop', callback: (err: Error | null, result?: { profile?: unknown }) => void): void;
  post(method: 'Profiler.start'): void;
}

/**
 * Close a profiler window. Exported for tests, which drive it with a fake
 * session; production calls it from the window timer.
 */
export function rotateStallProfile(session: ProfilerSession | null = profileSession as ProfilerSession | null, now = Date.now()): void {
  if (!session) return;
  const stallMs = profileWindowStallMs;
  if (!profileRotationDue({ windowStallMs: stallMs, spanMs: now - profileStartedAt })) {
    // Nothing to keep: the profile runs on, and no heap walk is paid.
    return;
  }
  const startedAt = profileStartedAt;
  profileWindowStallMs = 0;
  try {
    session.post('Profiler.stop', (err, result) => {
      try {
        if (!err && stallMs >= STALL_RECORD_MS && result?.profile) {
          const summary = summarizeCpuProfile(result.profile as CpuProfile);
          stallProfiles.push({ at: new Date().toISOString(), windowMs: Date.now() - startedAt, stallMs, ...summary });
          if (stallProfiles.length > PROFILES_KEPT) stallProfiles.shift();
        }
      } finally {
        try {
          const began = Date.now();
          session.post('Profiler.start');
          profileStartedAt = Date.now();
          profilerRestartMs += profileStartedAt - began;
        } catch {
          /* the next rotation tries again */
        }
      }
    });
  } catch {
    /* an inspector that will not answer leaves the labels as the only reading */
  }
}

/** Tests only: the profiler's window state, as a fresh process has it. */
export function resetStallProfilerState(now = Date.now(), windowStallMs = 0): void {
  profileWindowStallMs = windowStallMs;
  profileStartedAt = now;
  profilerRestartMs = 0;
  stallProfiles.length = 0;
}

/** The profiles of the latest windows that held a stall, newest last. */
export function stallProfileReading(): StallProfile[] {
  return stallProfiles.slice();
}

/* ------------------------------------------------------------------------- */
/* Outbound connections                                                      */
/* ------------------------------------------------------------------------- */

/**
 * Every client socket this process opens, counted by the host it went to.
 *
 * The first stall profiles (2026-11-06 02:50Z) put 15 of every 60 CPU seconds
 * in opening TLS connections (`wrap`, `init`, `start`, `setSession`,
 * `setCiphers`), and none of it under a Brain frame, because a handshake runs
 * in socket callbacks that keep no caller. A connection that is not reused
 * costs a handshake; which client fails to reuse its connections is answered
 * by counting where they go. Node publishes every client socket on the
 * `net.client.socket` channel, so this costs one map increment per socket.
 */
const outboundByHost = new Map<string, { opened: number; tls: number }>();
let outboundSince = new Date().toISOString();
let outboundSubscribed = false;

function noteOutbound(host: string, secure: boolean): void {
  const key = host.slice(0, 80) || '(unknown)';
  const row = outboundByHost.get(key) ?? { opened: 0, tls: 0 };
  row.opened += 1;
  if (secure) row.tls += 1;
  outboundByHost.set(key, row);
  // Bounded: a crawler-shaped workload must not grow this without end.
  if (outboundByHost.size > 500) {
    const smallest = [...outboundByHost.entries()].sort((a, b) => a[1].opened - b[1].opened)[0];
    if (smallest) outboundByHost.delete(smallest[0]);
  }
}

export function ensureOutboundCounter(): void {
  if (outboundSubscribed) return;
  outboundSubscribed = true;
  outboundSince = new Date().toISOString();
  try {
    diagnosticsChannel.subscribe('net.client.socket', (message) => {
      const socket = (message as { socket?: NodeJS.EventEmitter & { servername?: string; remoteAddress?: string; _host?: string; encrypted?: boolean } }).socket;
      if (!socket) return;
      let counted = false;
      const count = (): void => {
        if (counted) return;
        counted = true;
        const host = socket.servername || socket._host || socket.remoteAddress || '(unknown)';
        noteOutbound(String(host), socket.encrypted === true || typeof socket.servername === 'string');
      };
      socket.once('secureConnect', count);
      socket.once('connect', () => setImmediate(count));
      socket.once('close', count);
    });
  } catch {
    outboundSubscribed = false;
  }
}

export interface OutboundReading {
  since: string;
  minutes: number;
  byHost: { host: string; opened: number; tls: number; perMinute: number }[];
}

export function outboundReading(limit = 12): OutboundReading {
  ensureOutboundCounter();
  const minutes = Math.max(1 / 60, (Date.now() - Date.parse(outboundSince)) / 60_000);
  return {
    since: outboundSince,
    minutes: Math.round(minutes * 10) / 10,
    byHost: [...outboundByHost.entries()]
      .map(([host, r]) => ({ host, ...r, perMinute: Math.round((r.opened / minutes) * 10) / 10 }))
      .sort((a, b) => b.opened - a.opened)
      .slice(0, limit),
  };
}

/** Run `fn` labelled, so a stall while it is in flight is charged to it. */
export async function withActivity<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const end = beginActivity(label);
  try {
    return await fn();
  } finally {
    end();
  }
}

/** Open a labelled activity; the returned function closes it, once. */
export function beginActivity(label: string): () => void {
  ensureStallProbe();
  activeActivities.set(label, (activeActivities.get(label) ?? 0) + 1);
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    const n = (activeActivities.get(label) ?? 1) - 1;
    if (n <= 0) activeActivities.delete(label);
    else activeActivities.set(label, n);
  };
}

/** A request path with ids collapsed, so labels stay a small set. */
export function activityPath(path: string): string {
  return path
    .split('/')
    .map((seg) => (/^[a-z]{2,6}_[0-9a-f]{8,}$/.test(seg) || /^[0-9a-f-]{16,}$/.test(seg) || /^\d+$/.test(seg) ? ':id' : seg))
    .join('/')
    .slice(0, 80);
}

export interface StallReading {
  /** Per label: stalls of at least STALL_RECORD_MS it was in flight across. */
  byActivity: { label: string; stalls: number; totalMs: number; maxMs: number }[];
  recent: { ms: number; at: string; active: string[] }[];
  thresholdMs: number;
  /** CPU profiles of the latest windows a stall happened in. */
  profiles: StallProfile[];
}

export function stallReading(limit = 15): StallReading {
  ensureStallProbe();
  return {
    profiles: stallProfileReading(),
    byActivity: [...stallTotals.entries()]
      .map(([label, t]) => ({ label, ...t }))
      .sort((a, b) => b.totalMs - a.totalMs)
      .slice(0, limit),
    recent: recentStalls.slice(-8),
    thresholdMs: STALL_RECORD_MS,
  };
}

/**
 * How much memory this process holds, against the ceiling that ends it.
 *
 * Production runs on a 1 GB machine, the Brain alone sits near half of it after
 * boot, and on 2026-10-30 the machine was OOM-killed (`exit_code=137`) three
 * minutes into a release verification, after a pass that had spent forty-five
 * minutes in garbage collection near the heap limit. Nothing Brain recorded
 * could say so: the event-loop reading showed stalls and no reading said why.
 * The peak is kept, because the reading taken after a recovery is the one that
 * lies.
 */
export interface MemoryReading {
  rssMB: number;
  heapUsedMB: number;
  /** V8's own ceiling for this process; a heap pressing it collects constantly. */
  heapLimitMB: number;
  externalMB: number;
  peakRssMB: number;
  peakRssAt: string | null;
}

let peakRss = 0;
let peakRssAt: string | null = null;

export function memoryReading(now = Date.now()): MemoryReading | null {
  try {
    const usage = process.memoryUsage();
    if (usage.rss > peakRss) {
      peakRss = usage.rss;
      peakRssAt = new Date(now).toISOString();
    }
    const mb = (bytes: number): number => Math.round(bytes / 1_048_576);
    return {
      rssMB: mb(usage.rss),
      heapUsedMB: mb(usage.heapUsed),
      heapLimitMB: mb(v8HeapLimit()),
      externalMB: mb(usage.external),
      peakRssMB: mb(peakRss),
      peakRssAt,
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* CPU, and the time the machine was not given                               */
/* ------------------------------------------------------------------------- */

/**
 * How much CPU this process used, and how much the machine's vCPUs were
 * stolen, since the last reading (2026-11-15).
 *
 * A shared-CPU Fly machine runs at a baseline share of each vCPU and bursts
 * above it only while it holds a balance; with the balance spent it is
 * throttled, and inside the guest that shows as steal time. Every reading
 * Brain had — event-loop delay, stall labels, profiles — measures wall time,
 * so a throttled machine and a busy process looked identical. `/proc/stat`'s
 * steal column is the difference, read rather than inferred. Null figures are
 * "could not be read" (not Linux), never zero.
 */
export interface CpuReading {
  windowMs: number;
  /** Process CPU (user + system, all threads) as a share of one core over the window. */
  processPctOfCore: number;
  /** Share of all vCPU time in the window that was steal; null when unreadable. */
  stealPct: number | null;
  /** Share that was idle; null when unreadable. */
  idlePct: number | null;
  vcpus: number | null;
}

let cpuLastAt = Date.now();
let cpuLastUsage = process.cpuUsage();
let cpuLastStat: number[] | null = readProcStat();

function readProcStat(): number[] | null {
  try {
    const line = readFileSync('/proc/stat', 'utf8').split('\n')[0] ?? '';
    if (!line.startsWith('cpu ')) return null;
    return line.trim().split(/\s+/).slice(1).map(Number);
  } catch {
    return null;
  }
}

function vcpuCount(): number | null {
  try {
    return readFileSync('/proc/stat', 'utf8').split('\n').filter((l) => /^cpu\d+ /.test(l)).length || null;
  } catch {
    return null;
  }
}

export function cpuReading(now = Date.now()): CpuReading | null {
  try {
    const usage = process.cpuUsage();
    const stat = readProcStat();
    const windowMs = Math.max(1, now - cpuLastAt);
    const usedUs = usage.user - cpuLastUsage.user + (usage.system - cpuLastUsage.system);
    let stealPct: number | null = null;
    let idlePct: number | null = null;
    if (stat && cpuLastStat && stat.length >= 8 && cpuLastStat.length >= 8) {
      const delta = stat.map((v, i) => v - (cpuLastStat![i] ?? 0));
      // user nice system idle iowait irq softirq steal [guest guest_nice — already inside user]
      const total = delta.slice(0, 8).reduce((a, b) => a + b, 0);
      if (total > 0) {
        stealPct = Math.round((1000 * (delta[7] ?? 0)) / total) / 10;
        idlePct = Math.round((1000 * ((delta[3] ?? 0) + (delta[4] ?? 0))) / total) / 10;
      }
    }
    cpuLastAt = now;
    cpuLastUsage = usage;
    cpuLastStat = stat;
    return {
      windowMs,
      processPctOfCore: Math.round((1000 * (usedUs / 1000)) / windowMs) / 10,
      stealPct,
      idlePct,
      vcpus: vcpuCount(),
    };
  } catch {
    return null;
  }
}

function v8HeapLimit(): number {
  try {
    return getHeapStatistics().heap_size_limit;
  } catch {
    return 0;
  }
}

/**
 * The first caller frame outside the database layer, as `file:line`. Read
 * only when a transaction opens, never per statement.
 */
export function callerSite(): string {
  const stack = new Error().stack?.split('\n').slice(2) ?? [];
  for (const line of stack) {
    if (/\/server\/db\/|node:internal|node_modules/.test(line)) continue;
    const match = /\/((?:server|scripts|tests)\/[^:)\s]+:\d+)/.exec(line);
    if (match?.[1]) return match[1];
  }
  return 'unknown';
}
