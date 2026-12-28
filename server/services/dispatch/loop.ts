/**
 * The dispatcher: ready work becomes a running worker, with no model involved.
 *
 * This is the piece Step 10 exists to build, and the thing worth noticing about
 * it is how little it is. It is a `setInterval` that reads two tables and
 * sometimes makes one HTTP request. There is no model here, nothing waiting on
 * a socket, and nothing that has to stay alive for the system to be correct.
 *
 * ---------------------------------------------------------------------------
 * Why an outbox rather than firing at the transition
 * ---------------------------------------------------------------------------
 *
 * The obvious design is to POST to `/fire` at the moment a bin becomes READY.
 * It is wrong for one reason: the transition happens inside a request, and the
 * request can commit and then the process can die before the HTTP call is made.
 * The bin would sit READY forever with nothing coming for it, and nothing in
 * the system would know it had been missed.
 *
 * So the transition writes an *intent* — a durable row saying this bin, at this
 * generation, deserves a worker — and a separate pass turns intents into calls.
 * A crash between the two loses nothing: the intent is still there at boot, and
 * the first tick after a restart redrives it. That is the whole of
 * "dispatch must survive application restart".
 *
 * ---------------------------------------------------------------------------
 * The three passes, and why they are in this order
 * ---------------------------------------------------------------------------
 *
 *   1. **Supersede.** Retire intents for bins that have moved on — leased,
 *      completed, cancelled, or advanced to a newer generation. Doing this
 *      first means the send pass never spends an activation on a bin that no
 *      longer wants one.
 *
 *   2. **Ensure.** Every dispatchable bin gets an intent at its current
 *      generation — READY, or LEASED with a lease that has run out, which is
 *      exactly what the assigner will hand to the next worker who asks.
 *      `ON CONFLICT DO NOTHING` makes this idempotent, so running it every tick
 *      forever creates exactly one row per bin per generation. This is also the
 *      recovery path: a lease that expires advances the generation, and the bin
 *      earns a fresh intent through the same code that gave it its first one.
 *
 *   3. **Send.** Take pending intents whose backoff has elapsed and fire them,
 *      one at a time, up to a burst limit.
 *
 * ---------------------------------------------------------------------------
 * What this deliberately does not do
 * ---------------------------------------------------------------------------
 *
 * It does not decide how many workers the fleet should have, does not model
 * capacity, and does not learn anything. One ready bin is one activation
 * attempt. That is Step 10's job — a correct basic dispatcher — and
 * capacity-aware routing is explicitly Step 11's.
 */
import { withActivity } from '../../db/infra.ts';
import type { Bin } from '../../domain/types.ts';
import { getDb } from '../../db/database.ts';
import { reconcileConnectorBindings, recoverReauthorizedSurfaces } from '../fleet/connectorBinding.ts';
import {
  BIN_REFIRE_COOLDOWN_MS,
  BIN_REFIRE_LIMIT,
  BIN_REFIRE_WINDOW_MS,
  binWorkReady,
  claimDispatchIntent,
  deferBinFires,
  ensureDispatchIntent,
  getBin,
  isDispatchable,
  binPurposeAdmits,
  listDispatchableBinHeads,
  markDispatchDeferred,
  binNow,
  markDispatchFailed,
  markDispatchSent,
  rearmSurfaceDeferredIntents,
  recentFiresForBin,
  recordBinEvent,
  supersedeStaleIntents,
  reopenNoShowDispatches,
  reviveAbandonedNoShowDispatches,
} from '../../repos/bins.ts';
import {
  fireConfig,
  fireRoutine,
  isFireConfigured,
  isRetryable,
  OPERATOR_RESOLVED_FIRE_FAILURES,
  recordAllowanceObservation,
  resolveToken,
} from './fire.ts';
import { fleetSnapshot, NO_SHOW_WINDOW_MS } from './candidates.ts';
import { shouldQuarantine } from './scaler.ts';
import { routeBin } from './router.ts';
import { rearmStrandedIntents } from './rearm.ts';
import { OPERATOR_RESOLVED_ROUTING_REFUSALS, refusalEndsBurst, waitsForOperator, type RoutingRefusal } from './router.ts';
import { binNeedsWeb, markDispatchRoutine } from '../../repos/bins.ts';
import {
  claimRoutineFireSlot,
  countRoutines,
  getRoutine,
  recordAccountRefusal,
  recordRoutineFire,
  setRoutineState,
  unansweredFiresByRoutine,
} from '../../repos/fleet.ts';

/*
 * How a routing refusal is classified now lives in `router.ts`, beside the union
 * it classifies, because the re-arm reads the same table to decide which
 * deferred intents a fleet write could have answered. See `REFUSAL_WAIT`.
 */

/**
 * Everything a write to the fleet could have answered, from both vocabularies.
 *
 * Two lists meet here and neither belongs to the other: a *routing* refusal is a
 * decision Brain made before firing, and a *fire* failure is what the provider
 * said when it did. Both are recorded in the same `last_error_kind` column, and
 * both include conditions an operator fixes — so the re-arm's filter is the
 * union, composed once, from the two modules that own the words.
 *
 * Composed rather than restated, because the last time this was a hand-written
 * list it silently fell behind the router: a refusal the loop deferred on was a
 * word the filter had never heard of, and the intent waited out a wall no write
 * could shorten.
 */
export const OPERATOR_RESOLVED_KINDS: readonly string[] = [
  ...OPERATOR_RESOLVED_ROUTING_REFUSALS,
  ...OPERATOR_RESOLVED_FIRE_FAILURES,
];

/**
 * Six hours, because the re-arm is what ends this wait rather than the clock: it asks `routeBin` again for every
 * operator-held intent each tick and puts one back the moment a fleet or membership write makes it routable. The clock
 * is only a backstop. Production, 2026-11-30 21:22-22:22Z: at ten minutes, the bins of thirty planning-evaluation
 * projects no Routine's worker belongs to were re-asked 626 times in the hour (NO_SURFACE_SERVES_THIS_PROJECT) by a
 * dispatcher a contended database held to about ten intents a minute — its whole throughput — while the goal project's
 * 148 READY research bins fired two to seven times an hour.
 */
export const SCOPE_DEFER_MS = 6 * 60 * 60_000;

/**
 * The operator backstop for one intent: `SCOPE_DEFER_MS` plus up to an hour, fixed by the intent's id.
 *
 * Production, 2026-12-02 06:43Z: after a restart the ~1,100 operator-held intents were all re-asked inside one hour
 * (580 NO_SURFACE_SERVES_THIS_PROJECT refusals), because they had been deferred together and their backstops came due
 * together — the historical "hundreds of repeated dispatch attempts" pattern on a six-hour cadence. Spreading each
 * intent across the hour by a stable hash keeps the backstop (a write still wakes it at once, through the re-arm) and
 * turns the wave into a trickle. Stable rather than random, so a re-deferral of the same intent lands in the same slot.
 */
export function operatorBackstopMs(intentId: string): number {
  let hash = 0;
  for (let i = 0; i < intentId.length; i += 1) hash = (hash * 31 + intentId.charCodeAt(i)) >>> 0;
  return SCOPE_DEFER_MS + (hash % 60) * 60_000;
}

/**
 * How long an intent whose bin has nothing claimable waits before it is asked
 * again. Short enough that work becoming claimable is picked up within a few
 * minutes; long enough that a packet waiting on a person writes a handful of
 * deferral rows an hour rather than one a tick.
 */
const NO_CLAIMABLE_WORK_DEFER_MS = 5 * 60_000;

/**
 * How often the loop wakes.
 *
 * Ten seconds. Fast enough that a person watching a bin go ready does not
 * wonder whether the system noticed, slow enough that an idle Brain does
 * essentially nothing — two indexed reads that return nothing.
 */
export const DISPATCH_TICK_MS = 10_000;

/**
 * How many activations one tick may start.
 *
 * A burst limit rather than a fleet size. It stops a hundred bins going ready
 * at once from firing a hundred sessions inside ten seconds and colliding with
 * the account's daily allowance in a way nobody could read afterwards. The
 * acceptance ramp measures what the right number is; this is the starting
 * point.
 */
export const DISPATCH_BURST = 5;

/**
 * Whether one bin's refusal ends the whole burst.
 *
 * A fleet-wide refusal does — except for a pinned bin, whose candidate list is
 * one Routine by construction, so even `ALL_SURFACES_INELIGIBLE` is a fact
 * about that bin. Production, 2026-10-31: 136 such refusals in six hours, each
 * one a stale pinned probe on a quarantined Routine ending the tick for every
 * bin behind it.
 */
export function endsBurst(bin: Pick<Bin, 'pinnedRoutineId'>, refusal: RoutingRefusal): boolean {
  if (bin.pinnedRoutineId) return false;
  return refusalEndsBurst(refusal);
}

export interface TickResult {
  /**
   * The phase in which this tick spent its budget, if it did. Such a tick settled only because it stopped waiting: it
   * is the recorded stall (`dispatch_tick_stuck`) bounded, not a clean settle, so it reports that defect and never
   * closes it.
   */
  budgetSpentIn?: DispatchTickPhase;
  superseded: number;
  /**
   * Intents whose surface-specific backoff was put back because the fleet changed.
   *
   * Its own number rather than folded into `superseded`, because the two answer
   * different questions: one says an intent stopped being about the bin's current
   * generation, this says an intent stopped being blocked.
   */
  rearmed: number;
  /** Fires nobody answered, put back in the queue or given up on. */
  reopenedNoShows: number;
  abandonedNoShows: number;
  /** Abandoned intents asked once more after their cool-off (bounded per bin). */
  revivedAbandoned: number;
  /**
   * Intents abandoned for any other charged failure, re-armed after their
   * cool-off because their bin is still executable (bounded per bin; `rearm.ts`).
   */
  revivedStranded: number;
  /** Factory bins stranded past the ceiling that were renewed or blocked with their cause (`factory/stranded.ts`). */
  resolvedStranded: number;
  /** Surfaces taken out of routing this tick for not answering their fires. */
  quarantinedForNoShow: string[];
  /** Surfaces put back after their connector was re-authorized. */
  recoveredAfterReauth: string[];
  /** Surfaces stopped at their first session that arrived as another worker. */
  /** Routines re-registered for the worker their owner switched them to (`adoptSwitchedIdentities`). */
  adoptedIdentities: string[];
  quarantinedForWrongWorker: string[];
  /** Surfaces put back because their registration now matches the worker that arrived. */
  recoveredAfterRebind: string[];
  /** A recovery probe Brain started by itself for a quarantine it derived, if any. */
  autoProbe: string | null;
  intentsCreated: number;
  fired: number;
  failed: number;
  skippedNotConfigured: boolean;
  /**
   * Intents put back because the fleet had no room, keeping their attempts.
   *
   * Counted separately from `unrouted` on purpose: `unrouted` says a routing
   * decision refused, and this says what was then done about it. A deferral
   * that showed up only as a refusal would look identical to the abandonment
   * it replaced.
   */
  deferred: number;
  /** Intents held back because no surface could take them, by refusal. */
  unrouted: Record<string, number>;
  /** Registered Routines whose secret this deployment does not hold. */
  missingSecrets: number;
}

/**
 * One pass. Exported so a test can drive it directly rather than waiting for a
 * timer, and so the acceptance harness can step the dispatcher deliberately.
 */
let lastConnectorReconcile = 0;
const CONNECTOR_RECONCILE_EVERY_MS = 5 * 60_000;

/**
 * The newest no-show the count was last read against (INF-6e). The count can
 * only *rise* when a `DISPATCH_NO_SHOW` row is written — an arrival or a person
 * forgiving the surface only lowers it, and lowering it can never make a
 * quarantine due — so the full count is read only when the newest such row has
 * changed, which one indexed read (`idx_bin_events_type`) answers whichever
 * instance wrote it. The backstop re-reads anyway, in case two rows share an
 * instant across instances.
 */
let unansweredMark: { newest: string; at: number } | null = null;
const UNANSWERED_BACKSTOP_MS = 5 * 60_000;

/** Tests: read the no-show count on the next tick whatever happened. */
export function forgetUnansweredRead(): void {
  unansweredMark = null;
}

/** How often the brain-only pass runs inside the tick. */
const BRAIN_ONLY_PASS_MS = 60_000;
let lastBrainOnlyPass = 0;
/** How often the free lane's model-output incidents are read (a day of answers per read). */
const MODEL_OUTPUT_PASS_MS = 5 * 60_000;
let lastModelOutputPass = 0;

/**
 * A dispatch tick's budget, and the phase it is spending it in (§129, EXECUTION:dispatch_tick_stuck attempt 3).
 *
 * The supervisor below (`noteStuckTick`) records a tick that has not settled and, at the hung bound, stops waiting for
 * it — but stopping waiting is not cancelling: the abandoned tick's await stayed pending, and every recurrence said only
 * how long the loop was held, never where. 85 recurrences on unchanged input carried no cause. So the tick itself is
 * budgeted: one `AbortController` per tick, its deadline a `setTimeout` released by `clearTimeout` when the tick settles
 * (never `AbortSignal.timeout`, whose timer cannot be released), and every phase of the pass runs through `step`, which
 * names the phase, refuses to start one once the budget is spent, and stops waiting for the one in flight when it is.
 * The tick then settles at its budget with what it did, its unclaimed intents still PENDING for the next tick, and the
 * phase that held it written down. The budget sits above production's slowest pass (about a minute) and below
 * `DISPATCH_TICK_STUCK_MS`, so the stuck/abandon supervision remains the backstop and should never be reached.
 *
 * The once-a-minute housekeeping passes do not own the fire path, so each is bounded far tighter
 * (`DISPATCH_HOUSEKEEPING_PASS_MS`): one that overruns is recorded with its name and left to finish on its own, and the
 * same pass is not started again while that one is still running — a slow pass can neither hold the tick nor stack.
 *
 * Stopping waiting is still not cancelling (attempt 3's review: a `Promise.race`-style bound leaves the losing work
 * running, holding its connection or lock). So a fire-path phase the budget stopped waiting for is held to the same
 * rule as an overrun housekeeping pass: it is *detached* — remembered by phase until its own work settles — and no
 * later tick starts that phase beside it; the later tick settles at that phase at once and says why, instead of
 * stacking another statement behind the lock the first one waits on. Nothing but the work settling releases a
 * detached phase: abandoning a tick aborts its budget, it does not forget what is still running. And the work is
 * handed the tick's signal, so the phases that run in steps (a page of bins, a list of surfaces, a run of sub-passes)
 * stop at their next checkpoint once it is spent rather than carrying on for a tick nobody is waiting for. A single
 * database statement cannot be interrupted from here; it is bounded by `statement_timeout`, and it is never repeated
 * while it runs.
 */
export const DISPATCH_TICK_BUDGET_MS = 3 * 60_000;
export const DISPATCH_HOUSEKEEPING_PASS_MS = 60_000;

export type DispatchTickPhase =
  | 'idle'
  | 'brain-only'
  | 'displaced-work'
  | 'model-output'
  | 'activation-fallback'
  | 'auto-scale'
  | 'program-unblock'
  | 'supersede'
  | 'delivery-proof'
  | 'delivery-evidence'
  | 'snapshot'
  | 'rearm'
  | 'reopen-no-shows'
  | 'fleet-health'
  | 'ensure-intents'
  | 'burst';

/** The phase the tick holding the loop is in; read by the supervisor so a stall names its cause. */
let currentPhase: DispatchTickPhase = 'idle';
/**
 * Work a tick stopped waiting for that is still running, by phase — a housekeeping pass past its bound, or a fire-path
 * phase past the budget. Not started again until it settles, and only its settling removes it.
 */
const detachedPhases = new Map<DispatchTickPhase, Promise<unknown>>();
/** Detached work whose refusal has already been recorded, so a long-held phase is one record, not one per tick. */
const refusalRecorded = new WeakSet<Promise<unknown>>();

function detachPhase(phase: DispatchTickPhase, running: Promise<unknown>): void {
  detachedPhases.set(phase, running);
  const release = () => {
    if (detachedPhases.get(phase) === running) detachedPhases.delete(phase);
  };
  running.then(release, release);
}

/** The phases a tick stopped waiting for whose work has not settled yet, for supervision and tests. */
export function detachedDispatchPhases(): DispatchTickPhase[] {
  return [...detachedPhases.keys()];
}

/** The phase a tick is in now, for supervision and tests. */
export function dispatchTickPhase(): DispatchTickPhase {
  return currentPhase;
}

/** A tick's budget ran out in `phase`: the tick stops there and settles with what it did. */
export class DispatchTickBudgetSpent extends Error {
  constructor(
    readonly phase: DispatchTickPhase,
    message = `the dispatch tick spent its budget in phase ${phase}`,
  ) {
    super(message);
    this.name = 'DispatchTickBudgetSpent';
  }
}

/** `phase` is still running from an earlier tick that stopped waiting for it: this tick does not start it beside it. */
export class DispatchPhaseStillRunning extends DispatchTickBudgetSpent {
  constructor(phase: DispatchTickPhase) {
    super(phase, `the dispatch phase ${phase} is still running from an earlier tick; it was not started beside itself`);
    this.name = 'DispatchPhaseStillRunning';
  }
}

/** A signal that never aborts, for a tick run without a budget. */
const UNBUDGETED = new AbortController().signal;

interface TickBudget {
  /**
   * Run one phase of the tick; throws `DispatchTickBudgetSpent` if the budget is spent before or during it, and
   * `DispatchPhaseStillRunning` if an earlier tick's run of the same phase has not settled. `work` is handed the tick's
   * signal and stops at its next checkpoint once it aborts.
   */
  step<T>(phase: DispatchTickPhase, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** Run one housekeeping pass, bounded on its own; never throws, never holds the tick past its bound. */
  housekeeping(phase: DispatchTickPhase, work: () => Promise<unknown>): Promise<void>;
}

/** Wait for `work`, or until `signal` aborts or `boundMs` passes, whichever is first. Timers are always released. */
function waitBounded<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  boundMs: number | null,
): Promise<{ settled: true; value: T } | { settled: false }> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      finish();
      resolve({ settled: false });
    };
    if (signal?.aborted) {
      resolve({ settled: false });
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    if (boundMs !== null) {
      timer = setTimeout(onAbort, boundMs);
      timer.unref?.();
    }
    work.then(
      (value) => {
        finish();
        resolve({ settled: true, value });
      },
      (error: unknown) => {
        finish();
        reject(error);
      },
    );
  });
}

function tickBudget(signal: AbortSignal | undefined, housekeepingPassMs: number): TickBudget {
  return {
    async step(phase, work) {
      currentPhase = phase;
      if (signal?.aborted) throw new DispatchTickBudgetSpent(phase);
      // The same phase, still running from a tick that stopped waiting for it, is not started beside itself: a second
      // statement behind the same lock or pool connection is the stall moved, not removed.
      const inFlight = detachedPhases.get(phase);
      if (inFlight) {
        if (!refusalRecorded.has(inFlight)) {
          refusalRecorded.add(inFlight);
          void recordBinEvent({
            eventType: 'DISPATCH_PHASE_STILL_RUNNING',
            outcome: 'DEFERRED',
            reason: `the dispatch phase ${phase} is still running from an earlier tick; later ticks settle here until it does`,
          }).catch(() => undefined);
        }
        throw new DispatchPhaseStillRunning(phase);
      }
      const running = work(signal ?? UNBUDGETED);
      const outcome = await waitBounded(running, signal, null);
      if (!outcome.settled) {
        detachPhase(phase, running);
        throw new DispatchTickBudgetSpent(phase);
      }
      return outcome.value;
    },
    async housekeeping(phase, work) {
      currentPhase = phase;
      if (signal?.aborted) throw new DispatchTickBudgetSpent(phase);
      // The same pass, still running from an earlier tick, is not started beside itself.
      if (detachedPhases.has(phase)) return;
      const running = work();
      try {
        const outcome = await waitBounded(running, signal, housekeepingPassMs);
        if (outcome.settled) return;
      } catch (error) {
        console.warn(`[dispatch] ${phase} pass failed:`, (error as Error)?.message ?? String(error));
        return;
      }
      detachPhase(phase, running);
      if (signal?.aborted) throw new DispatchTickBudgetSpent(phase);
      void recordBinEvent({
        eventType: 'DISPATCH_PHASE_OVERRAN',
        outcome: 'DETACHED',
        reason: `the dispatch housekeeping pass ${phase} ran past ${Math.round(housekeepingPassMs / 1000)} s; the tick went on without it`,
      }).catch(() => undefined);
    },
  };
}

export async function dispatchTick(
  options: { burst?: number; projectIds?: string[]; signal?: AbortSignal; housekeepingPassMs?: number } = {},
): Promise<TickResult> {
  const result: TickResult = emptyTickResult();
  const budget = tickBudget(options.signal, options.housekeepingPassMs ?? DISPATCH_HOUSEKEEPING_PASS_MS);
  try {
    return await dispatchPass(options, result, budget);
  } catch (error) {
    if (!(error instanceof DispatchTickBudgetSpent)) throw error;
    result.budgetSpentIn = error.phase;
    // A phase still running from an earlier tick was reported when that tick stopped waiting for it, and its refusal is
    // recorded once; this tick only settles there. It is not a clean settle either: the hang it met is still going on.
    if (error instanceof DispatchPhaseStillRunning) return result;
    /*
     * Spending the budget is the stall the supervisor records, ended sooner — not evidence that it cleared. It is
     * reported to failure memory under the same operation, with its phase, so a hang that recurs keeps the finding
     * open and counted instead of being verified closed by the tick that gave up on it.
     */
    reportTickDefect(
      'dispatch_tick_stuck',
      `A dispatch tick spent its budget without settling, in phase ${error.phase}.`,
    );
    await recordBinEvent({
      eventType: 'DISPATCH_TICK_BUDGET_SPENT',
      outcome: 'PARTIAL',
      reason: `a dispatch tick spent its budget in phase ${error.phase}; it settled with its unclaimed intents left for the next tick`,
      measures: { phase: error.phase, fired: result.fired, failed: result.failed },
    }).catch(() => undefined);
    return result;
  } finally {
    currentPhase = 'idle';
  }
}

function emptyTickResult(): TickResult {
  return {
    superseded: 0,
    rearmed: 0,
    reopenedNoShows: 0,
    abandonedNoShows: 0,
    revivedAbandoned: 0,
    revivedStranded: 0,
    resolvedStranded: 0,
    quarantinedForNoShow: [],
    recoveredAfterReauth: [],
    adoptedIdentities: [],
    quarantinedForWrongWorker: [],
    recoveredAfterRebind: [],
    autoProbe: null,
    intentsCreated: 0,
    fired: 0,
    failed: 0,
    skippedNotConfigured: false,
    deferred: 0,
    unrouted: {},
    missingSecrets: 0,
  };
}

async function dispatchPass(
  options: { burst?: number; projectIds?: string[] },
  result: TickResult,
  budget: TickBudget,
): Promise<TickResult> {
  // Factory fires this tick, so the burst's research count is not charged for them.
  let firedFactory = 0;

  /*
   * Brain-only mode (§84): tag any live bin that has no purpose and take
   * non-Brain work out of the Claude lane, before intents are superseded so a
   * bin parked here has its pending fire retired in this same tick. At most
   * once a minute; it is idempotent by rows and never stops the tick.
   */
  if (Date.now() - lastBrainOnlyPass >= BRAIN_ONLY_PASS_MS) {
    lastBrainOnlyPass = Date.now();
    await budget.housekeeping('brain-only', async () => {
      const { enforceBrainOnly } = await import('../bins/brainOnly.ts');
      await enforceBrainOnly();
    });
    // §85: displaced research must be progressing on its replacement.
    await budget.housekeeping('displaced-work', async () => {
      const { watchDisplacedWork } = await import('../freeLane/coverage.ts');
      await watchDisplacedWork();
    });
    // A model whose answers stopped being usable is an incident, opened and closed from rows.
    if (Date.now() - lastModelOutputPass >= MODEL_OUTPUT_PASS_MS) {
      lastModelOutputPass = Date.now();
      await budget.housekeeping('model-output', async () => {
        const { watchModelOutput } = await import('../freeLane/coverage.ts');
        await watchModelOutput();
      });
    }
    /*
     * §87's fallback: the improvement pass of the Russell tick evaluates the
     * free-lane research activation every ten minutes. If it has not for half
     * an hour (the tick died, was shed, or never started), this evaluates it
     * and runs the improvement pass, so a missed trigger cannot leave the
     * self-improvement process idle. A no-op while the regular pass keeps up.
     */
    await budget.housekeeping('activation-fallback', async () => {
      const { activationFallback } = await import('../improvement/activation.ts');
      await activationFallback();
    });
    /*
     * Throughput self-correction, each bounded by its own interval: account
     * targets follow the provider's answers (`autoScaleAccounts`, ten minutes),
     * and an approved program's campaigns stopped on scope or exhausted
     * attempts are answered on the approver's standing approval
     * (`unblockApprovedPrograms`, hourly). Neither creates work.
     */
    await budget.housekeeping('auto-scale', async () => {
      const { autoScaleAccounts } = await import('./scaler.ts');
      const scaled = await autoScaleAccounts();
      for (const step of scaled) {
        console.log(`[dispatch] auto-scale ${step.accountId} ${step.from} -> ${step.to}: ${step.reason}`);
      }
    });
    await budget.housekeeping('program-unblock', async () => {
      const { unblockApprovedPrograms, reconcileBlockedScopes } = await import('../factory/program/unblock.ts');
      const steps = [...(await unblockApprovedPrograms()), ...(await reconcileBlockedScopes())];
      const acted = steps.filter((step) => step.action !== 'SKIP');
      if (acted.length > 0) console.log(`[dispatch] program auto-unblock: ${acted.map((s) => `${s.action} ${s.campaign}`).join('; ')}`);
    });
  }

  result.superseded = await budget.step('supersede', () => supersedeStaleIntents());

  /*
   * Settle any finished delivery probe before the snapshot, so a surface that
   * has just proven it can push is routable in this same tick — and one that
   * has just failed is not. A failure here never stops dispatch: a probe that
   * cannot be settled now is asked again next tick.
   */
  await budget.step('delivery-proof', async () => {
    try {
      const { settleDeliveryProofs } = await import('./deliveryProof.ts');
      await settleDeliveryProofs();
    } catch (error) {
      console.warn('[dispatch] delivery proof settlement failed:', (error as Error).message);
    }
  });

  /*
   * Real deliveries already in the ledger prove their surfaces, once per process — as housekeeping, never on the fire
   * path. This is the cause of the recorded stall (EXECUTION:dispatch_tick_stuck, attempt 3), read from production
   * rather than guessed: the stalls were measured "after a restart" (execution-reliability WORK-RECORD §13,
   * `DISPATCH_TICK_STUCK:STALLED=2`; §15, `STALLED=2` in the hour after the 08fbbbb boot), each lasted minutes and then
   * cleared by itself, and the one long walk that runs only on a process's first tick is this backfill — which
   * `deliveryEvidence.ts` already records holding the first tick's liveness for eight minutes (Deploy 43193124644).
   * It was awaited inside `delivery-proof`, so every deploy's first tick held the loop for as long as the walk took; and
   * under the tick budget the same walk would be detached there, every later tick settling at `delivery-proof` without
   * firing — the stall hidden, not removed. Here it is a bounded pass: detached by name if it overruns, never started
   * beside itself, and the tick goes on to fire. Asked every tick, it is a no-op once this process's walk has begun.
   * The walk itself was made cheaper at the same cause: each session is resolved once per walk, not once per event.
   */
  await budget.housekeeping('delivery-evidence', async () => {
    const { backfillDeliveryEvidenceOnce } = await import('./deliveryEvidence.ts');
    await backfillDeliveryEvidenceOnce();
  });

  /*
   * The fleet, read once. Above the re-arm rather than below it, because the
   * re-arm now asks a routing question and must ask it against the same numbers
   * the fire will be decided on.
   */
  const snapshot = await budget.step('snapshot', () => fleetSnapshot());
  result.missingSecrets = snapshot.missingSecrets.length;

  /*
   * And put back anything deferred on a condition the fleet has since changed —
   * **only the work that condition was actually about.**
   *
   * Before routing, because this decides what there is to route. See
   * `rearmSurfaceDeferredIntents`: a backoff is a timestamp and the condition it
   * stands for — one Routine's token, its state, its capabilities, and now the
   * scope of the worker behind it — can stop being true long before the timestamp
   * lapses.
   *
   * The predicate is `routeBin` itself, so this is a recheck rather than a guess:
   * the fleet's state, the workload family the surfaces serve and the
   * capabilities they declare are asked again, and an intent is put back only
   * when the answer is no longer a scope refusal. Registering a factory surface
   * therefore wakes factory work and leaves a research packet nothing serves
   * exactly where it was.
   *
   * The repository is not one of the dimensions here, and that is the fire
   * router's rule rather than an omission: §27 settles the repository at
   * admission, where being wrong records something false, and leaves the fire
   * free to be wrong at the cost of one activation.
   */
  result.rearmed = await budget.step('rearm', () => rearmSurfaceDeferredIntents({
    kinds: OPERATOR_RESOLVED_KINDS,
    routesNow: async (bin) => {
      const decision = routeBin({
        bin,
        candidates: snapshot.candidates,
        fleetPolicy: snapshot.fleetPolicy,
        fleetInFlight: snapshot.fleetInFlight,
        factoryInFlight: snapshot.factoryInFlight,
        now: new Date().toISOString(),
      });
      return decision.ok || !waitsForOperator(decision.refusal);
    },
  }));

  /*
   * Put back a fire nobody answered.
   *
   * Before `ensureDispatchIntent`, because that is the call this rescues: an
   * intent is one row per (bin, generation) and it is `ON CONFLICT DO NOTHING`,
   * so once a fire has been `SENT` there is no second intent to be had at that
   * generation — and the generation only moves when a worker takes a lease. A
   * session that never arrives therefore leaves the bin with nothing that could
   * ever come for it, which is the exact state the comment at the top of this
   * file says the design exists to avoid.
   *
   * Claimable rather than READY, which is the same distinction the `for` loop
   * below already draws in its own comment: the costlier shape is a worker that
   * *did* arrive and whose session then ended mid-stage, because that bin is
   * `LEASED` for ever after and this read used to skip it.
   *
   * The window is `NO_SHOW_WINDOW_MS` and it is passed rather than re-stated,
   * because `inFlightByRoutine` owns that number for an unanswered fire: a
   * dispatch stops being counted as an activation and becomes reopenable at
   * the same instant, so this can never race a fire Brain still believes is
   * running. It used to be the thirty-minute `IN_FLIGHT_WINDOW_MS`, which made
   * every no-show cost half an hour (see `NO_SHOW_WINDOW_MS`).
   */
  const reopened = await budget.step('reopen-no-shows', () => reopenNoShowDispatches(NO_SHOW_WINDOW_MS, 50));
  for (const entry of reopened) {
    if (entry.outcome === 'REOPENED') result.reopenedNoShows += 1;
    else result.abandonedNoShows += 1;
  }
  /*
   * And an intent that gave up is asked again, a bounded number of times,
   * after a cool-off. Abandonment used to be permanent while the bin stayed
   * READY at the same generation — so nothing could ever fire for it again,
   * which is how a Factory plan bin sat for hours with a healthy fleet beside
   * it. The surfaces that did not answer have usually been quarantined since,
   * so the revived intent is routed somewhere else, or deferred uncharged.
   */
  result.revivedAbandoned = (await budget.step('reopen-no-shows', () => reviveAbandonedNoShowDispatches(20))).length;

  /*
   * And every other abandonment the same way. An intent that ran out of charged
   * fires left its bin READY at the same generation with attempts of its own,
   * and since the intent is unique per (bin, generation) nothing ever fired for
   * it again: the watchdog read executable work beside free surfaces for hours
   * while the pass it asked for had nothing to send. Level-driven, not edge-
   * driven: the tick asks of the state it sees, not of the transition it missed.
   */
  result.revivedStranded = (await budget.step('reopen-no-shows', () => rearmStrandedIntents(20))).length;

  /*
   * And a Factory bin still stranded past the re-arm ceiling is resolved by why
   * it is stranded, not reported for ever (`factory/stranded.ts`, production
   * 2026-11-24): a review no connector may legally give is cancelled and its
   * campaign blocked as NO_ELIGIBLE_REVIEWER; anything else is renewed once a
   * day so the router can place it on a surface that is healthy now.
   */
  /*
   * Fleet health on the tick: stranded Factory bins, no-show quarantine, connector lifecycle, arrival identity and
   * recovery probes. One budgeted phase, so a statement here that never answers is named rather than anonymous.
   */
  await budget.step('fleet-health', async (signal) => {
    try {
      const { resolveStrandedFactoryBins } = await import('../factory/stranded.ts');
      result.resolvedStranded = (await resolveStrandedFactoryBins()).filter((r) => r.action !== 'WAITING_RENEWAL').length;
    } catch {
      /* retried on the next tick */
    }
    // Each sub-pass below is a checkpoint: a tick nobody is waiting for any more stops here, not at the end.
    if (signal.aborted) return;

    /*
     * And a surface that has stopped answering stops being chosen.
     *
     * `shouldQuarantine` has stated this fleet's rule since Step 11 — repeated
     * no-shows take a surface out of routing, because a session that starts and
     * never arrives is a permission or connector fault that will repeat for ever
     * at one activation each — and its only caller in the repository was
     * `fleet scale-advice`, which prints a line. **A mechanism nothing calls is
     * not a mechanism**, and no surface has ever been quarantined for not
     * answering.
     *
     * Wiring it up as it stood would not have helped, and that is the half only a
     * pool shows: its input was `fleet_routines.consecutive_no_shows`, which an
     * arrival clears for every Routine bound to the same worker. A Factory pool
     * is exactly that arrangement, so one dead account's counter is reset by its
     * healthy siblings and it is fired at for ever. `unansweredFiresByRoutine`
     * is the per-surface fact instead, derived from the ledger rows the reopen
     * above has just written.
     *
     * Only no-shows are decided here. A fire the provider *refused* for a reason
     * that is not a rate limit is quarantined immediately, at the fire, further
     * down this function — so `consecutiveFailures` is deliberately passed as
     * zero rather than re-deciding a question that branch has already answered.
     *
     * The answering transition is `fleet set-state`, and it is reachable without
     * touching the database — §24's rule that an escalation needs one.
     */
    const newestNoShow =
      (
        await getDb().get<{ newest: string | null }>(
          "SELECT MAX(at) AS newest FROM bin_events WHERE event_type = 'DISPATCH_NO_SHOW'",
        )
      )?.newest ?? '';
    const unansweredDue =
      !unansweredMark ||
      unansweredMark.newest !== newestNoShow ||
      Date.now() - unansweredMark.at >= UNANSWERED_BACKSTOP_MS;
    const unanswered = unansweredDue ? await unansweredFiresByRoutine() : new Map<string, number>();
    if (unansweredDue) unansweredMark = { newest: newestNoShow, at: Date.now() };
    for (const [routineId, count] of unanswered) {
      if (signal.aborted) return;
      const verdict = shouldQuarantine({ consecutiveNoShows: count, consecutiveFailures: 0 });
      if (!verdict.quarantine) continue;
      const routine = await getRoutine(routineId);
      // Guarded on the state that was read, so two ticks produce one move and the
      // loser is an ordinary outcome rather than an error.
      if (!routine || routine.state !== 'ENABLED') continue;
      const moved = await setRoutineState({
        routineId,
        from: 'ENABLED',
        to: 'QUARANTINED',
        reason: verdict.reason,
      });
      if (moved) result.quarantinedForNoShow.push(routineId);
    }
    if (signal.aborted) return;

    /*
     * The connector lifecycle, on the same tick: attribute OAuth clients and
     * Routines to their logical connectors from recorded evidence, and put back a
     * surface whose no-show quarantine was its connector's and whose connector has
     * since been re-authorized. Both are derivations over rows, so they reach the
     * connectors that existed before this code did; neither may stop a dispatch.
     */
    if (Date.now() - lastConnectorReconcile > CONNECTOR_RECONCILE_EVERY_MS) {
      lastConnectorReconcile = Date.now();
      try {
        await reconcileConnectorBindings();
        const { clearStaleConnectorBindings } = await import('../fleet/connectorBinding.ts');
        await clearStaleConnectorBindings();
      } catch {
        // Evidence, not a precondition. The next pass retries it.
      }
    }
    if (signal.aborted) return;
    try {
      result.recoveredAfterReauth = await recoverReauthorizedSurfaces();
    } catch {
      result.recoveredAfterReauth = [];
    }
    if (signal.aborted) return;
    /*
     * Who actually arrived (`services/fleet/arrivalIdentity.ts`): a Routine whose
     * fired session authenticated as another worker is stopped at the first one,
     * and comes back by itself once an operator has registered it for the worker
     * it was proven to run as. Evidence and derivations; neither may stop a
     * dispatch.
     */
    try {
      const { adoptSwitchedIdentities, quarantineWrongWorkerSurfaces, recoverRebindedSurfaces } = await import(
        '../fleet/arrivalIdentity.ts'
      );
      result.adoptedIdentities = (await adoptSwitchedIdentities()).filter((d) => d.adopted).map((d) => d.routineId);
      result.quarantinedForWrongWorker = await quarantineWrongWorkerSurfaces();
      result.recoveredAfterRebind = await recoverRebindedSurfaces();
    } catch {
      // The next pass retries it.
    }
    if (signal.aborted) return;
    /*
     * Recovery probes (`services/fleet/recoveryProbe.ts`): settle any whose
     * session has arrived or whose window has closed. A probe that proves a
     * healthy connector lifts the quarantine Brain derived; one that proves
     * nothing attaches nothing and charges nothing. Cheap when none is live.
     */
    try {
      const { settleRecoveryProbes } = await import('../fleet/recoveryProbe.ts');
      await settleRecoveryProbes();
    } catch {
      // Evidence, not a precondition. The next pass retries it.
    }
    if (signal.aborted) return;
    /*
     * And a quarantine Brain derived is asked about again by itself, on a
     * bounded backoff, one probe in the Brain at a time — so a surface that went
     * quiet for a reason that has since cleared (a Claude-side outage, a usage
     * limit, a connector the owner already fixed) comes back without anybody
     * remembering to probe it. `services/fleet/autoRecovery.ts`.
     */
    try {
      const { autoProbeQuarantinedSurfaces } = await import('../fleet/autoRecovery.ts');
      result.autoProbe = await autoProbeQuarantinedSurfaces();
    } catch {
      result.autoProbe = null;
    }
  });

  // Ensure intent for everything a worker could be given — which is not the
  // same set as "READY". A bin whose worker died is claimable the moment its
  // lease runs out, and `listDispatchableBins` is the assigner's own predicate
  // rather than a second opinion about it. Bounded: a page, not the world.
  //
  // The intent is keyed at the bin's *current* generation, so a takeover that
  // advances the generation supersedes this one through the ordinary path.
  // Bins out of attempts are excluded by the same query, because firing at a
  // bin no worker is allowed to take burns an activation for nothing.
  await budget.step('ensure-intents', async (signal) => {
    for (const bin of await listDispatchableBinHeads(200, { onlyWithoutIntent: true })) {
      if (signal.aborted) return;
      if (options.projectIds && !options.projectIds.includes(bin.projectId)) continue;
      if (await ensureDispatchIntent(bin)) result.intentsCreated += 1;
    }
  });

  // Nothing configured is a normal state, not an error: a deployment without a
  // trigger still runs, still accepts workers that arrive by other means, and
  // simply never starts one itself. Saying so once per tick would be noise, so
  // it is reported in the result and left to the caller.
  /*
   * "Configured" now has two answers, and the fleet's is the one that matters.
   *
   * Step 10 asked whether two environment variables were set. Step 11 asks
   * whether any Routine is registered *and* has its secret deployed — and only
   * falls back to the environment when the registry is empty, which is exactly
   * the state a Brain is in between deploying this code and registering its
   * first account. That fallback is what makes this change not a flag day: an
   * unmigrated deployment keeps firing its one Routine until somebody registers
   * it properly.
   */
  /*
   * Empty means *no Routine row at all*, not "no candidate". The snapshot leaves
   * out every Routine whose secret is not deployed, so a registry whose secrets
   * were all rotated away read as empty, and every bin — any person's, any
   * project's — was fired at the environment Routine with no router, no
   * eligibility, no scope and no fire slot. A registered fleet with nothing
   * routable waits; it never falls back.
   */
  const registryEmpty =
    snapshot.candidates.length === 0 &&
    snapshot.missingSecrets.length === 0 &&
    (await countRoutines()) === 0;

  if (registryEmpty && !isFireConfigured()) {
    result.skippedNotConfigured = true;
    return result;
  }

  const burst = Math.max(1, options.burst ?? DISPATCH_BURST);
  const config = fireConfig();

  for (let sent = 0; sent < burst; sent += 1) {
    /*
     * The budget is checked before an intent is claimed, never between a claim and its fire: an intent this tick has
     * not claimed is still PENDING for the next one, and a claimed one is carried to its outcome.
     */
    const intent = await budget.step('burst', () => claimDispatchIntent());
    if (!intent) break;

    // Re-read the bin between claiming the intent and firing. The supersede
    // pass ran at the top of this tick, but a worker may have taken the bin in
    // the milliseconds since, and an activation for a bin somebody already
    // holds is a wasted one.
    const bin = await getBin(intent.binId);
    /*
     * A bin still READY at the intent's generation that is only waiting — its fire backoff has not ended, or a goal
     * holds it — has not moved on: the intent is still the one that will fire for it. Charging it SUPERSEDED with a
     * retry of seconds abandoned it within one refusal backoff, and the re-arms after reached the ceiling on the same
     * cause (production 2026-12-02 22:09Z: BRAIN_IMPROVEMENT bins READY with intents ABANDONED on SUPERSEDED at 15/15,
     * which nothing would fire again). So it waits uncharged until the backoff ends, as a NO_CLAIMABLE_WORK intent does.
     */
    const nowIso = binNow();
    if (
      bin &&
      bin.leaseGeneration === intent.leaseGeneration &&
      ((bin.dispatchNotBefore !== null && bin.dispatchNotBefore > nowIso) || bin.heldByWorkstreamId !== null) &&
      isDispatchable({ ...bin, dispatchNotBefore: null, heldByWorkstreamId: null }, nowIso)
    ) {
      const backoff = bin.dispatchNotBefore !== null && bin.dispatchNotBefore > nowIso;
      await markDispatchDeferred(intent.id, {
        refusal: backoff ? 'FIRE_BACKOFF' : 'HELD_BY_GOAL',
        message: backoff
          ? `The bin's fire backoff runs to ${bin.dispatchNotBefore}; this intent fires after it, uncharged.`
          : 'A goal holds this bin; the intent waits for the hold to lift, uncharged.',
        retryAfterMs: backoff
          ? Math.max(1_000, Date.parse(bin.dispatchNotBefore!) - Date.parse(nowIso))
          : null,
      });
      result.deferred += 1;
      continue;
    }
    if (
      !bin ||
      !isDispatchable(bin) ||
      bin.leaseGeneration !== intent.leaseGeneration ||
      // Brain-only mode, asked again at the fire (§84).
      !(await binPurposeAdmits(bin.id))
    ) {
      await markDispatchFailed(intent.id, {
        kind: 'SUPERSEDED',
        message: 'The bin was taken or moved on before this intent was sent.',
      });
      continue;
    }

    /*
     * No session is started for a bin with nothing a session could do.
     *
     * `workReadySql` already keeps such a bin from earning an intent; this is
     * the same question asked of an intent created before its work stopped
     * being claimable (a fragment that blocked a moment ago, a no-show the
     * reopen put back). The intent waits rather than failing — no attempt is
     * charged — and is asked again after the backoff, by which time the work
     * has either become claimable and it fires, or it waits again.
     */
    if (!(await binWorkReady(bin))) {
      await markDispatchDeferred(intent.id, {
        refusal: 'NO_CLAIMABLE_WORK',
        message:
          'Nothing in this bin is claimable now: every open item is waiting on a dependency, a ' +
          'backoff or another lease, or the packet is between stages. No session is started ' +
          'until there is work one could do.',
        retryAfterMs: NO_CLAIMABLE_WORK_DEFER_MS,
      });
      result.deferred += 1;
      continue;
    }

    /*
     * Audit work is fired at a surface whose next session the claim will admit.
     *
     * A research bin whose only claimable work is audit roles can be taken only
     * by a session distinct from the packet's author and earlier reviewers, and
     * the session the claim compares is the connector's access token — the same
     * one for every activation on that Claude account for its whole hour. So a
     * fire at whichever surface had headroom often started a session the claim
     * then refused, and spent the bin's refire budget learning it. Asked first,
     * the fire goes to a surface that can take the role, or waits for the moment
     * the blocking credential ages out. Nothing is decided here: the arriving
     * session is still judged at the claim on the credential it presents.
     */
    let routable = snapshot.candidates;
    if (bin.orchestrationId) {
      const fit = await auditFitFor(bin, snapshot.candidates).catch(() => null);
      if (fit?.applies) {
        if (fit.eligible.size === 0) {
          const retryAfterMs = fit.sessionClearsAt
            ? Math.max(30_000, Date.parse(fit.sessionClearsAt) - Date.now())
            : NO_CLAIMABLE_WORK_DEFER_MS;
          await markDispatchDeferred(intent.id, {
            refusal: 'NO_ELIGIBLE_AUDIT_SESSION',
            message:
              'The only open work in this bin is an audit role, and no surface’s next session would be ' +
              'independent of the sessions that already wrote or reviewed this report. No session is ' +
              'started until one would be' +
              (fit.sessionClearsAt ? ` (the earliest blocking credential ages out at ${fit.sessionClearsAt}).` : '.'),
            retryAfterMs,
          });
          result.deferred += 1;
          continue;
        }
        routable = snapshot.candidates.filter((candidate) => fit.eligible.has(candidate.routine.id));
      }
    }

    /*
     * And a bin that keeps being handed back stops earning sessions for a while.
     *
     * The backstop under the work gate: whatever the reason sessions keep
     * returning a bin unfinished, `BIN_REFIRE_LIMIT` sessions inside the window
     * have already learned it. The bin stays READY and any running session may
     * still take it; only *starting* another one waits, through the existing
     * `dispatch_not_before` fire backoff the assigner deliberately ignores.
     */
    if ((await recentFiresForBin(bin.id)) >= BIN_REFIRE_LIMIT) {
      await deferBinFires(bin.id, BIN_REFIRE_COOLDOWN_MS);
      await markDispatchDeferred(intent.id, {
        refusal: 'BIN_REFIRE_GUARD',
        message:
          `This bin has already had ${BIN_REFIRE_LIMIT} sessions started for it in the last ` +
          `${Math.round(BIN_REFIRE_WINDOW_MS / 60_000)} minutes without finishing. No further ` +
          'session is started for it until the cool-off passes.',
        retryAfterMs: BIN_REFIRE_COOLDOWN_MS,
      });
      result.deferred += 1;
      continue;
    }

    /*
     * Route, then fire. The routing decision is recorded either way — a bin
     * nobody could take is a fact about the fleet worth having, and Step 10
     * learned the hard way that a dispatcher which silently does nothing is
     * indistinguishable from one that is broken.
     */
    /*
     * Whether the open work needs the web is asked only when a surface that
     * cannot reach it is a candidate — it is the one routing input that costs a
     * query, and nothing else reads it.
     */
    const needsWeb = routable.some((candidate) => candidate.webBlocked)
      ? await binNeedsWeb(bin).catch(() => true)
      : true;
    const decision = registryEmpty
      ? null
      : routeBin({
          bin,
          candidates: routable,
          fleetPolicy: snapshot.fleetPolicy,
          fleetInFlight: snapshot.fleetInFlight + result.fired,
          factoryInFlight: snapshot.factoryInFlight + firedFactory,
          now: new Date().toISOString(),
          needsWeb,
        });

    if (decision && !decision.ok) {
      // Not a failure of this intent: the work is fine and no surface can take
      // it right now. Put it back with the provider's own retry time when there
      // is one, so the fleet resumes by itself rather than needing a nudge.
      result.unrouted[decision.refusal] = (result.unrouted[decision.refusal] ?? 0) + 1;
      await recordBinEvent({
        eventType: 'DISPATCH_UNROUTED',
        binId: intent.binId,
        projectId: bin.projectId,
        workloadClass: bin.workloadClass,
        outcome: decision.refusal,
        reason: decision.reason,
        evidenceClass: decision.refusal === 'ALL_SURFACES_RATE_LIMITED' ? 'PROVIDER_ENFORCED' : 'OPERATOR_POLICY',
        measures: { considered: decision.considered },
      });
      /*
       * An unrouted intent waits. It never fails.
       *
       * The comment above already said this is "not a failure of this intent" —
       * and then called `markDispatchFailed`, which spends an attempt and
       * abandons at five. `attempt_count` is incremented at *claim*, so five
       * ticks of a busy fleet exhausted the budget without a single activation
       * having been tried. The frozen acceptance message died that way on
       * 2026-09-04, and a factory planning stage died the same way against a
       * repository nobody had onboarded yet. `REFUSAL_WAIT` is why there is no
       * longer a branch here that can do it a third time.
       */
      const retryAfterMs = decision.retryAt
        ? Math.max(0, Date.parse(decision.retryAt) - Date.now())
        : null;
      /*
       * Every routing refusal is a wait; which kind decides only how long.
       *
       * A capacity wait is measured in the provider's own retry time or the
       * default; an operator wait is measured in however long a person takes. So
       * the second one backs off further and is put back by the write rather
       * than by the clock — polling a scope that only an operator can change is
       * a fire nobody asked for.
       */
      await markDispatchDeferred(intent.id, {
        refusal: decision.refusal,
        message: decision.reason,
        retryAfterMs: waitsForOperator(decision.refusal)
          ? (retryAfterMs ?? operatorBackstopMs(intent.id))
          : retryAfterMs,
      });
      result.deferred += 1;
      /*
       * Only a *fleet-wide* refusal ends the burst.
       *
       * This used to `break` on every one of them, justified as "every intent in
       * this burst faces the same fleet". That holds for three refusals —
       * nothing registered, the operator paused everything, the fleet ceiling is
       * reached — and for none of the others, because the candidate list is
       * filtered by **this bin's** project, family, repository, capabilities and
       * pin before any of them is reached, and targets differ per account.
       *
       * The cost of getting it wrong is the thing a pool exists to prevent: one
       * FACTORY bin whose surfaces are all busy ended the tick, so the research
       * bins behind it were never considered — and the reverse. `refusalEndsBurst`
       * is the classification, beside the union it classifies, for the reason
       * `REFUSAL_WAIT` is.
       */
      if (endsBurst(bin, decision.refusal)) break;
      continue;
    }

    const target = decision?.ok
      ? {
          routineId: decision.routine.routineRef,
          token: resolveToken(decision.routine.tokenSecretName) ?? '',
          baseUrl: decision.routine.baseUrl,
          routineVersion: decision.routine.routineVersion,
        }
      : undefined;

    if (decision?.ok) {
      /*
       * Routing decided; now take the slot.
       *
       * `routeBin` is a pure function over a snapshot read once at the top of
       * this tick, so on its own it is arithmetic rather than exclusion. Two
       * dispatchers — two Brain instances, or this burst against another
       * process — can both compute that this Routine has room. The
       * compare-and-swap is what makes exactly one of them right: both name the
       * generation they read, one `UPDATE` matches, the other is refused.
       *
       * A lost claim is an ordinary outcome. The intent goes back with a short
       * backoff and the next tick routes it against a fleet that now includes
       * whatever the winner did.
       */
      const claimed = await claimRoutineFireSlot({
        routineId: decision.routine.id,
        expectedGeneration: decision.routine.fireGeneration,
      });
      if (!claimed) {
        result.unrouted['SLOT_LOST'] = (result.unrouted['SLOT_LOST'] ?? 0) + 1;
        await recordBinEvent({
          eventType: 'DISPATCH_UNROUTED',
          binId: intent.binId,
          projectId: bin.projectId,
          workloadClass: bin.workloadClass,
          accountId: decision.account.id,
          routineId: decision.routine.id,
          outcome: 'SLOT_LOST',
          reason: 'Another dispatcher took this surface\u2019s fire slot first.',
          evidenceClass: 'MEASURED',
        });
        // Losing the race is §23's ordinary outcome, not misconduct. It cost
        // an attempt until now, which is the same defect one branch over.
        await markDispatchDeferred(intent.id, {
          refusal: 'SLOT_LOST',
          message: 'Another dispatcher took this surface’s fire slot first.',
          retryAfterMs: 5_000,
        });
        result.deferred += 1;
        /*
         * And stop routing the rest of this burst against the generation it
         * just lost. The snapshot is read once per tick, so without this every
         * later intent in the burst chose the same surface from the same stale
         * row and lost the same race — measured with two ticks over eight
         * bins and four idle accounts: the losing tick deferred all five of
         * its intents and fired none. The winner has just fired this surface,
         * so it carries one more activation than this snapshot knew about.
         */
        const lost = snapshot.candidates.find((c) => c.routine.id === decision.routine.id);
        const current = lost ? await getRoutine(lost.routine.id) : null;
        if (lost && current) {
          lost.routine = { ...lost.routine, fireGeneration: current.fireGeneration, lastFiredAt: current.lastFiredAt };
          lost.routineInFlight += 1;
          for (const sibling of snapshot.candidates) {
            if (sibling.account.id === decision.account.id) sibling.accountInFlight += 1;
          }
        }
        continue;
      }

      /*
       * Spend the slot in the local snapshot too. The claim protects against
       * other processes; this keeps the *rest of this burst* from routing five
       * activations at a surface whose headroom was measured once before any of
       * them left.
       */
      const spent = snapshot.candidates.find((c) => c.routine.id === decision.routine.id);
      if (spent) {
        spent.routineInFlight += 1;
        /*
         * The generation *and* the fire time.
         *
         * The generation keeps the next iteration's claim honest. `lastFiredAt`
         * is what keeps the next iteration's *choice* honest, and leaving it
         * stale was a real gap: `relativeHeadroom` returns the same number for
         * two surfaces with no configured target, so the whole decision falls to
         * the least-recently-fired tiebreak — which, read once at the top of the
         * tick, named the same surface for every iteration. A burst of four
         * across two idle accounts went four-nil instead of two-two.
         *
         * Observed in production before it was reasoned about: with no account
         * targets set, one batch went entirely to one account and the next
         * batch entirely to the other, alternating per tick rather than
         * spreading within one.
         *
         * Account targets bound this and were the right fix for the ceiling.
         * They are not a fix for the fairness, because a fleet may legitimately
         * run with no targets at all.
         */
        spent.routine = {
          ...spent.routine,
          fireGeneration: spent.routine.fireGeneration + 1,
          lastFiredAt: new Date().toISOString(),
        };
      }
      for (const sibling of snapshot.candidates) {
        if (sibling.account.id === decision.account.id) sibling.accountInFlight += 1;
      }

      await markDispatchRoutine(intent.id, decision.routine.id);
      await recordBinEvent({
        eventType: 'DISPATCH_ROUTED',
        binId: intent.binId,
        projectId: bin.projectId,
        workloadClass: bin.workloadClass,
        accountId: decision.account.id,
        routineId: decision.routine.id,
        outcome: 'SELECTED',
        reason: decision.reason,
        evidenceClass: 'MEASURED',
        measures: { considered: decision.considered },
      });
    }

    const outcome = await fireRoutine(target ? { target } : {});
    if (outcome.ok) {
      await markDispatchSent(intent.id, {
        routineRef: outcome.routineId,
        routineVersion: decision?.ok ? decision.routine.routineVersion : config.routineVersion,
        sessionRef: outcome.sessionRef,
        fireEventId: outcome.fireEventId,
        // Who this activation was for. Taken from the bin this tick re-read and
        // the decision this tick acted on, so the ledger row says what the
        // dispatcher knew at the moment it fired rather than what a later query
        // can reconstruct — see `markDispatchSent`.
        projectId: bin.projectId,
        workloadClass: bin.workloadClass,
        accountId: decision?.ok ? decision.account.id : null,
        routineId: decision?.ok ? decision.routine.id : null,
      });
      if (decision?.ok) await recordRoutineFire({ routineId: decision.routine.id, ok: true });
      result.fired += 1;
      if (decision?.ok && decision.routine.capabilities.includes('repository')) firedFactory += 1;
      continue;
    }

    await recordAllowanceObservation({
      binId: intent.binId,
      kind: outcome.kind,
      retryAfterMs: outcome.retryAfterMs,
      message: outcome.message,
      projectId: bin.projectId,
      workloadClass: bin.workloadClass,
      accountId: decision?.ok ? decision.account.id : null,
      routineId: decision?.ok ? decision.routine.id : null,
    });

    if (decision?.ok) {
      // A refusal is written against the surface that refused, so the next tick
      // routes around it without anything having to remember this one.
      const retryAt = outcome.retryAfterMs
        ? new Date(Date.now() + outcome.retryAfterMs).toISOString()
        : null;
      await recordRoutineFire({
        routineId: decision.routine.id,
        ok: false,
        retryAt,
        rateLimited: outcome.kind === 'RATE_LIMIT',
      });
      if (outcome.kind === 'RATE_LIMIT') {
        await recordAccountRefusal({
          accountId: decision.account.id,
          reason: outcome.message,
          retryAt,
        });
      }
    }

    if (!isRetryable(outcome.kind)) {
      /*
       * A wrong token, a deleted routine or a paused one will not be fixed by
       * trying again in five seconds — but it is a fact about **that surface**,
       * not about the fleet, and treating it as fleet-wide is the same mistake
       * the RATE_LIMIT branch below already records having made.
       *
       * **This was measured, not reasoned about.** In production one Routine was
       * registered under a deployment secret that did not authorize it, so every
       * fire to it returned `AUTH 401 "Token is not authorized for this routine"`.
       * Eighteen of them. Each one ended the whole burst here, so Brain never
       * tried the healthy Routine beside it — and because `recordRoutineFire`
       * only advances a counter that nothing acts on, the bad surface was picked
       * again on the very next tick, for ever. A factory bin sat `READY` with a
       * dispatch `PENDING` and nothing in the fleet out of action.
       *
       * So: the surface is quarantined by name, immediately, because an
       * unauthorized token is not transient and retrying cannot change it. That
       * is the same rule `fleet_routines` already applies to a Routine whose
       * secret is *absent* — left out of routing and reported, rather than
       * spending a fire discovering it — and this is the identical fact
       * discovered at fire time. It is not a tuning decision, which is why it is
       * here and not a proposal in `scaler.ts`. `fleet set-state` is the
       * answering transition once the secret is fixed.
       *
       * And the burst continues, because the next routing decision is a
       * different one. The intent's backoff is short for the same reason: the
       * thing that refused has just been taken out of routing, so trying again
       * is not trying the same thing again.
       */
      const surfaceSpecific = decision?.ok === true && outcome.kind !== 'NOT_CONFIGURED';
      if (surfaceSpecific && decision?.ok) {
        await setRoutineState({
          routineId: decision.routine.id,
          from: decision.routine.state,
          to: 'QUARANTINED',
          reason:
            `The provider refused a fire with ${outcome.kind}: ${outcome.message.slice(0, 200)}. ` +
            'Retrying cannot change an unauthorized or missing routine, so this surface is out ' +
            'of routing until its deployment secret is corrected and it is enabled again.',
        });
      }
      await markDispatchFailed(intent.id, {
        kind: outcome.kind,
        message: outcome.message,
        /*
         * No wait at all for a surface's own refusal, and that is the
         * difference between failover and a queue of thirty-second walls.
         *
         * The comment above says the backoff is short "because the thing that
         * refused has just been taken out of routing". Thirty seconds was not
         * short, it was arbitrary: there is nothing to wait *for*. The surface
         * is quarantined in the statement above, so the very next routing
         * decision for this intent is a different surface, and with a pool of
         * five stale tokens the old value made a bin wait two and a half
         * minutes to discover something Brain already knew.
         *
         * It cannot spin. Reaching here at all requires a surface Brain chose,
         * and every arrival here removes one from routing, so the sequence is
         * bounded by the fleet — and ends at `ALL_SURFACES_INELIGIBLE`, which
         * is fleet-wide and stops the burst. The `burst` counter bounds it
         * again either way.
         */
        retryAfterMs: surfaceSpecific ? 0 : 24 * 60 * 60 * 1000,
        /*
         * The bin is not charged for a surface's refusal.
         *
         * The Routine has just been quarantined two statements above, so it is
         * out of routing and the next decision is a different surface. Charging
         * the bin would mean a pool of five accounts can retire a perfectly good
         * bin with five stale tokens — §23's "a refusal is not misconduct", one
         * row along, about the bin rather than the surface.
         *
         * `NOT_CONFIGURED` still charges: it means there is no trigger at all,
         * which is not a fact about a surface Brain chose.
         */
        refundAttempt: surfaceSpecific,
      });
      result.failed += 1;
      if (surfaceSpecific) continue;
      // Nothing was routed, or there is no trigger at all: that genuinely
      // applies to every intent, so there is no point walking the rest of the
      // burst into the same wall.
      break;
    }

    await markDispatchFailed(intent.id, {
      kind: outcome.kind,
      message: outcome.message,
      retryAfterMs: outcome.retryAfterMs,
      /*
       * A retryable refusal from a surface Brain chose — a rate limit, a 5xx, a
       * network error. The refusal is recorded against that Routine and the next
       * routing decision skips it, so the bin has lost nothing but time and must
       * not lose an attempt as well.
       */
      refundAttempt: decision?.ok === true,
    });
    result.failed += 1;
    /*
     * A rate limit used to end the burst, and with one Routine that was right:
     * the account was the fleet, so the next intent would hit the same wall.
     *
     * With a fleet it is wrong. The refusal has just been written against that
     * surface, so the next iteration's routing will skip it and may find a
     * different account with room. The burst only ends when routing itself
     * refuses — which is the branch above, and which happens on the very next
     * intent if there genuinely is nowhere to go.
     */
    if (outcome.kind === 'RATE_LIMIT' && registryEmpty) break;
  }

  return result;
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
/** When the tick now holding `running` started, and whether its stall has been recorded. */
let runningSince = 0;
let stuckRecordedFor = 0;
/** The tick that holds `running`, and whether it has settled (an abandoned tick settling late must not clear another's flag). */
let current: Promise<unknown> | null = null;
let currentSettled = true;
/** The budget of the tick holding the loop: aborted at its deadline, or when the supervisor abandons it. */
let currentBudget: AbortController | null = null;

/** One tick's budget: an `AbortController` whose deadline timer is released when the tick settles. */
function startTickBudget(budgetMs: number): { controller: AbortController; release: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, budgetMs));
  timer.unref?.();
  currentBudget = controller;
  return {
    controller,
    release: () => {
      clearTimeout(timer);
      if (currentBudget === controller) currentBudget = null;
    },
  };
}

/**
 * How long one tick may hold the loop before its stall is recorded, and before the loop stops waiting for it (§129).
 *
 * The loop never overlaps itself (`tests/tickOverlap.test.ts`: on a slow database overlapping ticks fill the pool),
 * so a tick that never settles — a fetch or an await with no bound of its own — stopped every later tick in this
 * process, silently, with `/healthz` green. A slow tick is not that: every statement is bounded by the database's
 * `statement_timeout`, and production's slowest dispatch passes take about a minute. So the stall is recorded at
 * five minutes (DISPATCH_TICK_STUCK), and at twenty — four times anything a bounded statement can take — the tick is
 * abandoned (DISPATCH_TICK_ABANDONED) and the next one starts. Nothing a tick does relies on being alone: intents are
 * claimed by a compare-and-swap and fire slots by their generation, so the abandoned tick, if it ever wakes, loses
 * every race it enters.
 */
export const DISPATCH_TICK_STUCK_MS = 5 * 60_000;
export const DISPATCH_TICK_ABANDON_MS = 20 * 60_000;

function noteStuckTick(): void {
  if (!running || runningSince === 0) return;
  const held = Date.now() - runningSince;
  if (held >= DISPATCH_TICK_STUCK_MS && stuckRecordedFor !== runningSince) {
    stuckRecordedFor = runningSince;
    void recordBinEvent({
      eventType: 'DISPATCH_TICK_STUCK',
      outcome: 'STALLED',
      reason: `a dispatch tick started ${new Date(runningSince).toISOString()} has not settled; it is in phase ${currentPhase}`,
    }).catch(() => undefined);
    reportTickDefect(
      'dispatch_tick_stuck',
      `A dispatch tick has held the loop ${Math.round(held / 60_000)} min without settling, in phase ${currentPhase}.`,
    );
  }
  if (held >= DISPATCH_TICK_ABANDON_MS) {
    void recordBinEvent({
      eventType: 'DISPATCH_TICK_ABANDONED',
      outcome: 'ABANDONED',
      reason: `a dispatch tick started ${new Date(runningSince).toISOString()} held the loop ${Math.round(held / 60_000)} min in phase ${currentPhase}; the next tick starts`,
    }).catch(() => undefined);
    reportTickDefect(
      'dispatch_tick_abandoned',
      `A dispatch tick held the loop ${Math.round(held / 60_000)} min without settling, in phase ${currentPhase}, and was abandoned.`,
    );
    // Abandoning is cancelling where the tick can be cancelled: its budget is aborted, so any phase it reaches if it
    // ever wakes refuses to start, and the work it handed the signal stops at its next checkpoint. What is still
    // running is not forgotten: the phase the tick was waiting on is detached by the abort, and it and any overrun
    // housekeeping pass stay detached until their own work settles, so the next tick never starts one beside itself.
    currentBudget?.abort();
    currentBudget = null;
    currentPhase = 'idle';
    running = false;
  }
}

/** The tick defects failure memory may hold open; a settled tick resumes and verifies them. */
const TICK_DEFECTS = ['dispatch_tick_stuck', 'dispatch_tick_abandoned', 'dispatch_tick_failed'] as const;
/** Whether a tick defect may be open: set when one is reported, and once at boot (a finding from before a restart). */
let tickDefectMayBeOpen = true;

/** A stalled, abandoned or failed tick is an execution defect in Brain, investigated through the shared failure memory (§129). */
function reportTickDefect(operation: (typeof TICK_DEFECTS)[number], message: string): void {
  tickDefectMayBeOpen = true;
  void import('../failureMemory/guard.ts')
    .then(({ reportFailure }) =>
      reportFailure({ cycle: 'ENGINEERING', entryPoint: 'RECOVERY', goalId: null, operation, message, classification: null }),
    )
    .catch(() => undefined);
}

/**
 * A tick settled cleanly after a tick defect: the loop's work resumed (this tick started and ran its pass) and the
 * transition that broke — a tick that settles — holds again. Recorded RESUMED then VERIFIED against each open finding,
 * so a stall closes itself; one that does not, or keeps recurring, becomes repair work (`executionDefectWeaknesses`).
 */
function resolveTickDefects(): void {
  if (!tickDefectMayBeOpen) return;
  tickDefectMayBeOpen = false;
  void import('../failureMemory/guard.ts')
    .then(async ({ executionFindingState, noteExecutionResumed, verifyExecutionFinding }) => {
      const at = new Date().toISOString();
      for (const operation of TICK_DEFECTS) {
        await noteExecutionResumed(operation, `a dispatch tick ran its pass and settled at ${at}`);
        await verifyExecutionFinding(operation, `a dispatch tick settled cleanly at ${at}`);
        // An investigation still being written when this ran is caught by the next clean tick.
        if ((await executionFindingState(operation)).open) tickDefectMayBeOpen = true;
      }
    })
    .catch(() => {
      tickDefectMayBeOpen = true;
    });
}

/** A settled tick releases the loop only if it is still the one holding it. */
function settle(tick: Promise<unknown>): void {
  if (tick === current) {
    currentSettled = true;
    running = false;
  } else {
    running = !currentSettled;
  }
}

/**
 * Start the loop.
 *
 * Idempotent, and it never overlaps itself: a tick that runs long simply means
 * the next one is skipped, which is preferable to two passes racing over the
 * same intents. `unref` so an idle timer cannot hold a process open — the
 * dispatcher is a background convenience, not a reason for the Brain to stay
 * alive.
 */
export function startDispatcher(
  intervalMs = DISPATCH_TICK_MS,
  bounds: { budgetMs?: number; housekeepingPassMs?: number } = {},
): void {
  if (timer) return;
  timer = setInterval(() => {
    // The next boot reads liveness even if a dispatch pass did not finish. Adapter metrics count writes that fail.
    void import('../infra/incidents.ts').then(({ publishIdleLiveness }) => publishIdleLiveness()).catch(() => undefined);
    noteStuckTick();
    if (running) return;
    running = true;
    runningSince = Date.now();
    currentSettled = false;
    let failed = false;
    let spentIn: DispatchTickPhase | undefined;
    const budget = startTickBudget(bounds.budgetMs ?? DISPATCH_TICK_BUDGET_MS);
    const signal = budget.controller.signal;
    const tick: Promise<unknown> = withActivity('dispatch:tick', () => dispatchTick({ signal, housekeepingPassMs: bounds.housekeepingPassMs }))
      .then((result) => {
        spentIn = result.budgetSpentIn;
      })
      .catch(async (error: unknown) => {
        failed = true;
        const reason = error instanceof Error ? error.message : String(error);
        reportTickDefect('dispatch_tick_failed', `A dispatch tick threw in phase ${currentPhase}: ${reason.slice(0, 400)}`);
        await recordBinEvent({ eventType: 'DISPATCH_TICK_FAILED', outcome: 'ERROR', reason });
      })
      .finally(() => {
        running = false;
        budget.release();
        // Only the tick holding the loop speaks for it: an abandoned tick that wakes late proves nothing, and a tick that
        // spent its budget settled by giving up, which is the stall itself rather than its clearing.
        if (!failed && spentIn === undefined && tick === current) resolveTickDefects();
        settle(tick);
        // Supervision reads the database, so it runs when a tick settles, never beside a hung one (§129; 2026-12-02:
        // the coordinator's report-due check stacked statements behind a stuck tick and dispatchTickStuck saw them).
        superviseCoordinatorFromDispatch();
      });
    current = tick;
  }, Math.max(1_000, intervalMs));
  timer.unref?.();
}

/**
 * The shared coordinator's independent supervisor (§130). The coordinator runs inside the Russell tick; its supervisor
 * runs here, on the dispatcher's own interval, so a stalled Russell tick cannot silence both. At most every five
 * minutes, never awaited, never throws into the dispatch tick.
 */
let lastCoordinatorSupervision = 0;
function superviseCoordinatorFromDispatch(nowMs = Date.now()): void {
  if (nowMs - lastCoordinatorSupervision < 5 * 60_000) return;
  lastCoordinatorSupervision = nowMs;
  void import('../coordinator/coordinator.ts')
    .then(({ superviseCoordinator }) => superviseCoordinator(nowMs))
    .catch((error: unknown) => console.warn(`coordinator supervision failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
}

/**
 * A dispatch pass on somebody's request path, sharing the loop's guard.
 *
 * A completed factory bin asks for one so the stage it created is fired now
 * rather than on the next wake. It used to call `dispatchTick` directly, which
 * ran beside the loop's own tick — two passes over the same intents, each with
 * a fleet snapshot — inside a worker's MCP call. Now it declines when a pass is
 * already running (that pass, or the next wake, fires what was created) and
 * marks itself running so the loop declines in turn.
 */
export async function dispatchTickIfIdle(options: Parameters<typeof dispatchTick>[0]): Promise<boolean> {
  if (running) return false;
  running = true;
  runningSince = Date.now();
  currentSettled = false;
  const budget = startTickBudget(DISPATCH_TICK_BUDGET_MS);
  const tick = dispatchTick({ ...options, signal: options?.signal ?? budget.controller.signal });
  current = tick;
  try {
    await tick;
    return true;
  } finally {
    budget.release();
    settle(tick);
  }
}

export function stopDispatcher(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}

/**
 * Redrive whatever a restart interrupted.
 *
 * Called once at boot. It does not need to do anything clever, because the
 * outbox already holds the truth: any intent still PENDING is one that was
 * never sent, and the ordinary tick will send it. This exists to say so out
 * loud in the telemetry, so a restart is visible in the record rather than
 * inferred from a gap.
 */
export async function recoverDispatchAtBoot(): Promise<number> {
  // The same set the tick uses. A restart is also the moment when leases that
  // expired while the process was down become claimable, and those bins need
  // an activation just as much as the ones that were merely waiting.
  const dispatchable = await listDispatchableBinHeads(500);
  let created = 0;
  for (const bin of dispatchable) {
    if (await ensureDispatchIntent(bin)) created += 1;
  }
  await recordBinEvent({
    eventType: 'DISPATCH_BOOT_RECOVERY',
    outcome: 'REDRIVEN',
    measures: { dispatchableBins: dispatchable.length, intentsCreated: created },
  });
  return created;
}

/**
 * The audit fit for one bin against this tick's candidates (`auditFireFit`).
 *
 * Reads the bin's own open items once, and only for a research packet's bin —
 * the one kind whose next role depends on who did the last one.
 */
async function auditFitFor(
  bin: Bin,
  candidates: Awaited<ReturnType<typeof fleetSnapshot>>['candidates'],
) {
  const { listWorkItemsForBin, getWorkItemRows } = await import('../../repos/workQueue.ts');
  const { confinementFor } = await import('../../repos/bins.ts');
  const { auditFireFit } = await import('../research/auditAdmission.ts');
  const items = await listWorkItemsForBin(confinementFor(bin));
  const open = items.filter((item) => item.state === 'QUEUED' || item.state === 'LEASED');
  if (open.length === 0) return null;
  const rows = await getWorkItemRows(open.map((item) => item.id));
  return await auditFireFit({
    items: rows,
    candidates: candidates.map((candidate) => ({
      routineId: candidate.routine.id,
      workerId: candidate.routine.workerId,
      accountId: candidate.account.id,
      connectorId: candidate.routine.connectorId,
    })),
  });
}
