/**
 * Rule 9: executable work, eligible capacity and nothing running is a defect.
 *
 * The continuation path already exists — the dispatch tick turns a READY bin
 * into a fire — so the watchdog does not invent a second one. It reads the
 * three counts from the same places the dispatcher and the Fleet page read
 * them, records `IDLE_WITH_EXECUTABLE_WORK` when all three line up, and asks
 * the existing dispatch tick for one pass. A condition that persists is
 * recorded at most once per window, so a stuck fleet reads as one visible
 * intervention rather than a row every ten seconds.
 */
import { createHash } from 'node:crypto';
import { getDb } from '../../db/database.ts';
import { ADMISSION_REFUSED_WINDOW_MS, DISPATCHABLE_SQL, FIREABLE_SQL, exhaustedIntentSql, mapBin, notAdmissionRefusedSql, workReadySql } from '../../repos/bins.ts';
import type { BinRow } from '../../domain/types.ts';
import { routableNow, routingSummary } from '../dispatch/routable.ts';
import { recordIntervention } from '../../repos/engineering.ts';
import { idleCheck } from '../../domain/engineering.ts';
import { EXECUTION_OPERATIONS } from '../../domain/failureMemory.ts';
import { capacityReading } from '../fleet/capacity.ts';
import { dispatchTick } from '../dispatch/loop.ts';
import { OPERATOR_RESOLVED_ROUTING_REFUSALS } from '../dispatch/router.ts';
import { NO_SHOW_WINDOW_MS } from '../dispatch/candidates.ts';

export const IDLE_RECORD_WINDOW_MS = 10 * 60_000;
/**
 * The rows `watchIdle` itself writes. The same kind is also written by the free-lane coverage monitor
 * (`free-lane:coverage`), the improvement activation recovery (`improvement:activation`) and this file's per-pool
 * `watchUtilization` — none of which carries an input fingerprint. Reading repeat detection or the record window over
 * every writer made a foreign row the "last reading", so an unchanged input was reported to failure memory again as a
 * fresh failure (repair F1). Each writer's window and history is its own.
 */
const OWN_IDLE_ROWS = "kind = 'IDLE_WITH_EXECUTABLE_WORK' AND actor_id = 'engineering:watchdog' AND task_ref IS NOT NULL";
/** The failure-memory operation an idle-with-executable-work finding is investigated, resumed and verified under. */
export const IDLE_OPERATION = 'dispatch_idle_with_executable_work';

/**
 * Record VERIFIED for the idle finding when one is open, its work was resumed after it was investigated, and the
 * condition has cleared (§129, assignment §5). A finding nothing resumed stays open, and past its bound is repair work.
 */
export async function verifyIdleFindingCleared(counts: { executableWork: number; activeWork: number; eligibleCapacity: number }): Promise<boolean> {
  const { verifyExecutionFinding } = await import('../failureMemory/guard.ts');
  return verifyExecutionFinding(
    IDLE_OPERATION,
    `The watchdog no longer reads executable work beside idle capacity (${counts.executableWork} executable, ${counts.activeWork} active, ${counts.eligibleCapacity} eligible).`,
    { ...counts },
  );
}
/** How long the dispatcher's own deferral of an intent is taken as the reason a bin waits; past it, the bin counts as idle work again. */
export const DEFERRAL_TRUSTED_MS = 2 * 60 * 60_000;
/** A bin the router refused this recently waits on that refusal's named limit, not on idle capacity. */
export const UNROUTED_WINDOW_MS = 15 * 60_000;

export interface IdleReading {
  executableWork: number;
  eligibleCapacity: number;
  activeWork: number;
  safeTarget: number;
  idle: boolean;
  reason: string;
  intervened: boolean;
  fired: number;
  /** Bins the dispatcher's router refuses now, by the refusal that names their limit: waiting, not idle. */
  limited?: Record<string, number>;
  /** The executable bins, sorted: the input the reading was taken over. */
  executableBinIds?: string[];
  /** The router's reading as text a row carries: routable bins by kind/purpose, refused bins by refusal. */
  routing?: string;
}

/**
 * The executable-but-not-running bins, traced (research-system release 04, F-10): the same "executable" set
 * `idleCounts` counts, each with what the dispatcher last did with it — so the earliest stage at which useful work stops
 * (admission, dispatch intent, routing refusal, firing, claiming) is read from rows, not guessed. Read-only.
 */
export async function traceExecutableBins(now = new Date(), limit = 200) {
  const iso = now.toISOString();
  const rows = await getDb().all<{ id: string; project_id: string; kind: string; purpose: string | null; goal_id: string | null; pinned_routine_id: string | null; created_at: string; d_state: string | null; d_attempts: number | null; d_error_kind: string | null; d_error: string | null; d_next: string | null; d_sent: string | null; last_event: string | null; last_event_at: string | null }>(
    `SELECT bins.id, bins.project_id, bins.kind, bins.purpose, bins.goal_id, bins.pinned_routine_id, bins.created_at,
            d.state AS d_state, d.attempt_count AS d_attempts, d.last_error_kind AS d_error_kind, d.last_error AS d_error, d.next_attempt_at AS d_next, d.sent_at AS d_sent,
            (SELECT e.event_type FROM bin_events e WHERE e.bin_id = bins.id ORDER BY e.at DESC LIMIT 1) AS last_event,
            (SELECT e.at FROM bin_events e WHERE e.bin_id = bins.id ORDER BY e.at DESC LIMIT 1) AS last_event_at
       FROM (SELECT * FROM bins WHERE ${DISPATCHABLE_SQL} AND ${FIREABLE_SQL} AND ${workReadySql('bins.')}) bins
       -- The dispatcher's predicates name bins' columns unqualified (state, …), so they are applied over bins alone:
       -- beside bin_dispatch, "state" is ambiguous and Postgres refuses the whole trace.
       LEFT JOIN bin_dispatch d ON d.bin_id = bins.id AND d.lease_generation = bins.lease_generation
      ORDER BY bins.created_at ASC LIMIT ?`,
    [iso, iso, iso, iso, limit],
  );
  // Which projects any ENABLED Routine's worker can serve (membership), so "no surface serves this project" is visible.
  const served = new Set(
    (await getDb()
      .all<{ project_id: string }>(
        `SELECT DISTINCT m.project_id FROM fleet_routines r JOIN fleet_accounts a ON a.id = r.account_id
           JOIN project_memberships m ON m.principal_type = 'WORKER' AND m.principal_id = r.worker_id AND m.revoked_at IS NULL
          WHERE r.state = 'ENABLED' AND a.state = 'ENABLED'`,
      )
      .catch(() => [] as { project_id: string }[])).map((r) => r.project_id),
  );
  const group = (key: (r: (typeof rows)[number]) => string) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  return {
    total: rows.length,
    byKind: group((r) => `${r.kind}/${r.purpose ?? '—'}`),
    byDispatch: group((r) => `${r.d_state ?? 'NO_INTENT'}:${r.d_error_kind ?? '—'}`),
    byLastEvent: group((r) => r.last_event ?? 'NONE'),
    servedByAnEnabledRoutine: group((r) => (served.size === 0 ? 'UNKNOWN (membership not readable)' : served.has(r.project_id) ? 'served' : 'NOT_SERVED')),
    pinned: rows.filter((r) => r.pinned_routine_id).length,
    oldest: rows.slice(0, 8).map((r) => ({ id: r.id, kind: r.kind, project: r.project_id, created: r.created_at, dispatch: r.d_state, error: r.d_error_kind, detail: (r.d_error ?? '').slice(0, 140), next: r.d_next, lastEvent: r.last_event, lastEventAt: r.last_event_at })),
  };
}

export async function idleCounts(now = new Date()): Promise<Omit<IdleReading, 'idle' | 'reason' | 'intervened' | 'fired'>> {
  const iso = now.toISOString();
  // The dispatcher's own predicate, all three parts: a research packet bin with
  // no claimable work is not executable, and counting it read as idle capacity
  // for hours while the dispatcher correctly had nothing to fire (§98).
  //
  // And a bin the router just refused — no surface serves its family or its
  // project, every eligible surface is at its account's target — is waiting on
  // a named limit, not on idle capacity. Production, 2026-11-09: "3 executable,
  // 13 eligible" for hours, the 3 being Factory bins only a repository surface
  // can take and the 13 research surfaces.
  //
  // And a bin pinned to one surface can run only on that surface: while it (or its
  // account) is not ENABLED the bin waits on the surface's repair, not on idle
  // capacity. Production, 2026-11-16: two FACTORY_SURFACE_PROBE bins pinned to
  // quarantined surfaces were refused 34 times each, and between refusals (outside
  // the unrouted window) they read as "executable work beside a free surface — a
  // fault", which Hermes then cited as a Factory fault and stopped commissioning.
  //
  // And a bin whose dispatch intent, at its current generation, was last
  // deferred on a refusal only an operator's write answers (no surface serves
  // its project, family or repository; its pin is gone; every surface is out)
  // waits on that write for as long as the intent says so — a level read from
  // the intent row, not a window after the refusal. The re-arm pass puts such an
  // intent back the moment a fleet or membership write makes it routable, and
  // the fire that follows takes it out of PENDING. Production, 2026-11-30
  // 21:22Z-22:22Z: 626 NO_SURFACE_SERVES_THIS_PROJECT refusals and no fire,
  // every "executable" bin in the thirty planning-evaluation-fm1126b projects
  // no Routine's worker is a member of. The dispatcher, slowed by a contended
  // database, re-asked each about once an hour (some twice in six hours), so
  // the fifteen-minute window above held for a fraction of them and the
  // ROUTINES pool read "686 executable, 0 active against a target of 12:
  // capacity is unexplainedly idle" over work no Routine may be given.
  //
  // And, generally, a bin whose current intent the dispatcher deferred with a recorded refusal waits on that decision
  // until its `next_attempt_at` — an audit role no surface's next session could take (NO_ELIGIBLE_AUDIT_SESSION),
  // nothing claimable, an account at its target — not on idle capacity. One rule shared with the dispatcher rather
  // than a list of its refusals restated here: the list fell behind the dispatcher every time it grew. A deferral is
  // bounded by its own time — and an intent re-deferred for longer than `DEFERRAL_TRUSTED_MS` without ever being sent
  // is counted again whatever its next attempt says: a dispatcher that keeps deferring is the fault this alarm is for.
  //
  // And a bin whose current intent was SENT inside the no-show window has an activation in flight: the
  // dispatcher cannot fire it again (one intent per bin and generation) and the router already counts the
  // fire against its surface's target (`readInFlight`). It is arriving work, counted as active, not as
  // executable work beside idle capacity — the Factory line has always read it so (`arriving`). Production,
  // 2026-12-03 01:16Z: ROUTINES read "5 executable, 14 eligible, 4 active against a target of 12:
  // unexplainedly idle" beside 11 fires awaiting arrival, while the dispatcher had nothing left to send.
  const arrivingSql = `EXISTS (SELECT 1 FROM bin_dispatch d
           WHERE d.bin_id = bins.id AND d.lease_generation = bins.lease_generation
             AND d.state = 'SENT' AND d.sent_at >= ?)`;
  const noShowSince = new Date(now.getTime() - NO_SHOW_WINDOW_MS).toISOString();
  const operatorHeld = OPERATOR_RESOLVED_ROUTING_REFUSALS.map(() => '?').join(', ');
  const unroutedSince = new Date(now.getTime() - UNROUTED_WINDOW_MS).toISOString();
  const executableRows = await getDb().all<BinRow>(
    `SELECT * FROM bins WHERE ${DISPATCHABLE_SQL} AND ${FIREABLE_SQL} AND ${workReadySql('bins.')}
        AND NOT EXISTS (SELECT 1 FROM bin_events e WHERE e.bin_id = bins.id AND e.event_type = 'DISPATCH_UNROUTED' AND e.at > ?)
        AND ${notAdmissionRefusedSql('bins.')}
        AND (bins.pinned_routine_id IS NULL OR EXISTS (
          SELECT 1 FROM fleet_routines r JOIN fleet_accounts a ON a.id = r.account_id
           WHERE r.id = bins.pinned_routine_id AND r.state = 'ENABLED' AND a.state = 'ENABLED'))
        AND NOT EXISTS (SELECT 1 FROM bin_dispatch d
           WHERE d.bin_id = bins.id AND d.lease_generation = bins.lease_generation
             AND d.state = 'PENDING' AND d.last_error_kind IN (${operatorHeld}))
        AND NOT EXISTS (SELECT 1 FROM bin_dispatch d
           WHERE d.bin_id = bins.id AND d.lease_generation = bins.lease_generation AND ${exhaustedIntentSql('d.')})
        AND NOT EXISTS (SELECT 1 FROM bin_dispatch d
           WHERE d.bin_id = bins.id AND d.lease_generation = bins.lease_generation
             AND d.state = 'PENDING' AND d.last_error_kind IS NOT NULL AND d.next_attempt_at > ?
             AND d.created_at > ?)
        AND NOT ${arrivingSql}`,
    [
      iso,
      iso,
      iso,
      iso,
      unroutedSince,
      new Date(now.getTime() - ADMISSION_REFUSED_WINDOW_MS).toISOString(),
      ...OPERATOR_RESOLVED_ROUTING_REFUSALS,
      iso,
      new Date(now.getTime() - DEFERRAL_TRUSTED_MS).toISOString(),
      noShowSince,
    ],
  );
  const active = await getDb().get<{ n: number | string }>(
    "SELECT COUNT(*) AS n FROM bins WHERE state = 'LEASED' AND lease_expires_at > ?",
    [iso],
  );
  const arriving = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM bins WHERE ${DISPATCHABLE_SQL} AND ${arrivingSql}`,
    [iso, noShowSince],
  );
  const capacity = await capacityReading();
  const eligible = capacity.eligibleNow;
  /*
   * And, last, the dispatcher's own routing decision (EXECUTION:dispatch_idle_with_executable_work#3). Everything above
   * is a time window over refusals the dispatcher already recorded; what it fires is decided per bin by `routeBin` over
   * one fleet snapshot — per-account and per-Routine targets, project membership, family, pin, productivity. A bin whose
   * only serving accounts sat at their target, beside free surfaces in projects that do not serve it, read as "9
   * executable, 14 eligible, 2 active against a target of 12: unexplainedly idle" 53 times on unchanged input, and each
   * continuation tick correctly fired nothing. A bin the router refuses now waits on the limit it names — counted under
   * `limited`, never as idle — and only a bin it would route is executable work beside idle capacity. With no Routine
   * registered the router is not consulted, as the dispatcher does not consult it then either.
   */
  const routing = await routableNow(executableRows.map(mapBin), undefined, now).catch(() => null);
  const limited: Record<string, number> = {};
  for (const one of routing?.refused ?? []) limited[one.refusal] = (limited[one.refusal] ?? 0) + 1;
  const executableIds = routing ? routing.routable : executableRows.map((row) => row.id);
  const labels = new Map(executableRows.map((row) => [row.id, `${row.kind}/${(row as BinRow & { purpose?: string | null }).purpose ?? '—'}`]));
  const routingText = routingSummary(
    routing ?? { consulted: false, routable: executableIds, refused: [], surfaces: 0 },
    (binId) => labels.get(binId) ?? 'unknown',
  );
  return {
    executableWork: executableIds.length,
    eligibleCapacity: eligible,
    activeWork: Number(active?.n ?? 0) + Number(arriving?.n ?? 0),
    safeTarget: capacity.target ?? eligible,
    limited,
    executableBinIds: [...executableIds].sort(),
    routing: routingText,
  };
}

/** The input an idle reading was taken over: which bins were executable and what limited the rest. */
export function idleInputFingerprint(counts: { executableBinIds?: readonly string[]; limited?: Record<string, number> }): string {
  const limited = Object.entries(counts.limited ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kind, n]) => `${kind}=${n}`)
    .join(',');
  const text = `${(counts.executableBinIds ?? []).join(',')}|${limited}`;
  return `idle-input:${createHash('sha256').update(text).digest('hex').slice(0, 24)}`;
}

/** The dominant stage at which the executable bins stopped, from `traceExecutableBins`: the dispatch state, then the last event. */
async function firstBlockedTransition(now: Date): Promise<string> {
  const trace = await traceExecutableBins(now);
  const dispatch = trace.byDispatch[0];
  const event = trace.byLastEvent[0];
  return `dispatch ${dispatch ? `${dispatch[0]} (${dispatch[1]})` : 'none'}, last event ${event ? `${event[0]} (${event[1]})` : 'none'}`;
}

export async function watchIdle(options: { continueWork?: boolean; now?: Date } = {}): Promise<IdleReading> {
  const now = options.now ?? new Date();
  const counts = await idleCounts(now);
  const check = idleCheck(counts);
  let intervened = false;
  let fired = 0;
  if (check.idle) {
    const since = new Date(now.getTime() - IDLE_RECORD_WINDOW_MS).toISOString();
    const recent = await getDb().get<{ n: number | string }>(
      `SELECT COUNT(*) AS n FROM engineering_interventions WHERE ${OWN_IDLE_ROWS} AND created_at > ?`,
      [since],
    );
    if (Number(recent?.n ?? 0) === 0) {
      /*
       * The same input as the last reading is not a new occurrence (EXECUTION:dispatch_idle_with_executable_work#3:
       * 53 recurrences on unchanged input, each asking for the tick that had already fired nothing). Every row carries
       * the router's reading (`routing`), so which stranding path it is — refusals, or bins the router would route that
       * nothing fires — is read from the row, never argued in a comment (repair F3).
       *
       * After `idleCounts`, a refused bin is `limited`, not executable; so an unchanged input that still reads idle is
       * bins the router WOULD route that the continuation already ran against and did not fire: a stranding between
       * routing and claiming (e.g. a purpose or work type no arriving worker takes), not a wait. That is reported to
       * failure memory once per input, with the first blocked transition and the routing evidence, so it is repaired
       * rather than recorded as a diagnosis. Later readings of the same input only record the row. The continuation
       * below still runs for every reading, and a tick that sends the work on records RESUMED.
       */
      const fingerprint = idleInputFingerprint(counts);
      const last = await getDb().get<{ task_ref: string | null }>(
        `SELECT task_ref FROM engineering_interventions WHERE ${OWN_IDLE_ROWS} ORDER BY created_at DESC LIMIT 1`,
      );
      const repeated = last?.task_ref === fingerprint;
      const blocked = repeated ? await firstBlockedTransition(now).catch(() => null) : null;
      const priorDiagnoses = repeated
        ? Number(
            (
              await getDb().get<{ n: number | string }>(
                "SELECT COUNT(*) AS n FROM engineering_interventions WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK' AND task_ref = ? AND attempted_action LIKE '%Unchanged input since the last reading%'",
                [fingerprint],
              )
            )?.n ?? 0,
          )
        : 0;
      const evidence = counts.routing ? ` ${counts.routing}` : '';
      const diagnosis = `Unchanged input since the last reading: routed but not fired; first blocked transition: ${blocked ?? 'unreadable'}.`;
      await recordIntervention({
        taskRef: fingerprint,
        kind: 'IDLE_WITH_EXECUTABLE_WORK',
        rule: 'RULE_9_KEEP_CAPACITY_FED',
        attemptedAction: repeated ? `${check.reason}${evidence} ${diagnosis}` : `${check.reason}${evidence}`,
        replacementAction: 'one dispatch tick through the existing continuation path',
        actorType: 'BRAIN',
        actorId: 'engineering:watchdog',
      });
      intervened = true;
      // And into the shared failure memory (§129, assignment section 5): an execution defect is investigated and
      // routed like any other, not only recorded as an intervention. Coalesced per operation, never thrown. A new input
      // is reported as idle work; the first repeat of an input as routable work nothing fired; later repeats not at all.
      if (!repeated || priorDiagnoses === 0) {
        const { reportFailure } = await import('../failureMemory/guard.ts');
        await reportFailure({
          cycle: 'ENGINEERING',
          entryPoint: 'MONITORING',
          goalId: null,
          operation: IDLE_OPERATION,
          message: repeated
            ? `Routable work the continuation did not fire, on unchanged input: ${check.reason}${evidence} ${diagnosis}`
            : `Executable work beside eligible capacity with nothing running: ${check.reason}${evidence}`,
          classification: null,
        });
      }
    }
    if (options.continueWork !== false) {
      const tick = await dispatchTick();
      fired = tick.fired;
      // The affected work resumed through the existing continuation: recorded against the finding it answers.
      if (fired > 0) {
        const { noteExecutionResumed } = await import('../failureMemory/guard.ts');
        await noteExecutionResumed(IDLE_OPERATION, `${fired} activation(s) sent for executable work that sat beside idle capacity`);
      }
    }
  } else {
    // The formerly broken transition now holds: a finding still open (no VERIFIED since its last INVESTIGATION) is
    // verified by the watchdog's own reading, so a defect is closed by the system it described, not by a person.
    await verifyIdleFindingCleared(counts).catch(() => undefined);
  }
  return { ...counts, ...check, intervened, fired };
}

/* ------------------------------------------------------------------------- */
/* Every pool (Brain-wide resource rule, §98)                                 */
/* ------------------------------------------------------------------------- */

/**
 * One pool of capacity, read from the counts its own scheduler uses.
 *
 * `waiting` is work that pool could take now, `running` is what it holds, and
 * `capacity` is the most it may hold at once. A pool is idle when work waits
 * and it holds less than it may; `limitedBy` names the justified bound when
 * it is not idle for that reason (capacity, a person, provider errors).
 */
export interface PoolReading {
  pool: 'ROUTINES' | 'FREE_LANE' | 'RESEARCH_SLOTS' | 'FACTORY';
  waiting: number;
  running: number;
  capacity: number;
  idle: boolean;
  because: string;
}

/**
 * The free lane, as its own controller last read it (§86). A process that
 * does not run the lane (an operator's shell) reads the same three numbers
 * from rows: waiting work, leased free-lane items, and the persisted targets.
 */
async function freeLanePool(now: Date): Promise<PoolReading | null> {
  const { lastControlReading, adaptivePoolRunning, waitingNow, readCapacity } = await import('../freeLane/capacity.ts');
  const reading = adaptivePoolRunning() ? lastControlReading() : null;
  let waiting: number;
  let running: number;
  let capacity: number;
  let detail: string;
  if (reading) {
    waiting = reading.waiting;
    running = reading.models.reduce((sum, one) => sum + one.busy, 0);
    capacity = reading.models.reduce((sum, one) => sum + one.target, 0);
    // The model that answers each slot, not only its label: a GPU slot served by its fallback says so.
    detail = reading.models.map((one) => `${one.route ?? one.model}: ${one.busy}/${one.target} (${one.reason})`).join('; ');
  } else {
    const targets = await readCapacity();
    if (targets.length === 0) return null;
    waiting = await waitingNow();
    const leased = await getDb().get<{ n: number | string }>(
      `SELECT COUNT(*) AS n FROM work_items WHERE state = 'LEASED' AND lease_expires_at > ?
          AND worker_id IN (SELECT k.id FROM workers k WHERE k.name IN ('free-lane-a', 'free-lane-b'))`,
      [now.toISOString()],
    );
    running = Number(leased?.n ?? 0);
    capacity = targets.reduce((sum, one) => sum + one.target, 0);
    detail = targets.map((one) => `${one.model}: target ${one.target} (${one.reason})`).join('; ');
  }
  const idle = waiting > 0 && running === 0 && capacity > 0;
  return {
    pool: 'FREE_LANE',
    waiting,
    running,
    capacity,
    idle,
    because: idle
      ? `${waiting} research item(s) waiting and none of ${capacity} free-lane slot(s) busy`
      : detail.slice(0, 400) || 'no models',
  };
}

/**
 * Research grant mission slots, matched project by project.
 *
 * A grant's slots serve only its own project, so free slots in one project do
 * nothing for ideas waiting in another. Production, 2026-11-09 22:40Z: "132
 * waiting beside 89 free" summed across every grant, while the waiting ideas'
 * own grants were full. `startable` is what could actually launch now: for
 * each project, the lesser of its launchable ideas and its grants' free slots.
 */
async function researchSlotRows(now: Date): Promise<{
  waiting: number;
  running: number;
  capacity: number;
  startable: number;
  /** Waiting ideas in projects whose research grant is at its at-once ceiling. */
  atCeiling: number;
  /** Waiting ideas in projects no research grant governs. */
  ungoverned: number;
}> {
  void now;
  /*
   * The slots a waiting idea can take are its project's research grant's — the
   * one grant `launch()` resolves and `reserve` enforces — and no other. Summing
   * every active grant in a project counted cash and other grants' slots that no
   * research launch can use (production 2026-11-10: "26 startable" for two
   * readings while every launch was refused AT_ONCE).
   *
   * And `startable` is read from the launch window itself — the ideas
   * `nextLaunchable` puts first because they fit a free slot — never computed
   * beside it. Production, 2026-11-15 07:46Z-07:49Z: this reader said "3->5
   * launchable idea(s) have a free slot" across samples while the launch pass,
   * whose window was the best fifty ideas Brain-wide and all of them in full
   * projects, never reached one. One predicate, so the two cannot disagree.
   */
  const { launchableByProject, nextLaunchable } = await import('../russell/loop.ts');
  const projects = await launchableByProject();
  const seen = new Set<string>();
  let waiting = 0;
  let running = 0;
  let capacity = 0;
  let free = 0;
  let atCeiling = 0;
  let ungoverned = 0;
  for (const one of projects) {
    waiting += one.waiting;
    if (!one.slots) {
      ungoverned += one.waiting;
      continue;
    }
    if (one.free === 0) atCeiling += one.waiting;
    free += Math.min(one.waiting, one.free);
    if (seen.has(one.slots.goalId)) continue;
    seen.add(one.slots.goalId);
    running += one.slots.live;
    capacity += one.slots.cap;
  }
  const startable =
    free > 0 ? (await nextLaunchable(free, projects)).filter((entry) => entry.fitsFreeSlot).length : 0;
  return { waiting, running, capacity, startable, atCeiling, ungoverned };
}

/**
 * The free lane's waiting count when it has no spare room for more research (`freeLaneSpareSurfaces`
 * is zero), or null when it has room or no lane is configured (missions then run elsewhere).
 */
async function freeLaneBacklog(now: Date): Promise<number | null> {
  const { laneConfig } = await import('../cheap/lane.ts');
  if (!laneConfig()) return null;
  const { freeLaneSpareSurfaces, waitingNow } = await import('../freeLane/capacity.ts');
  if ((await freeLaneSpareSurfaces(now.getTime())) > 0) return null;
  return waitingNow();
}

async function researchSlotPool(now: Date): Promise<PoolReading> {
  const { waiting, running, capacity, startable, atCeiling, ungoverned } = await researchSlotRows(now);
  /*
   * A launched mission's planning and fragments are free-lane work, so a free grant slot is
   * not idle capacity while the lane has no room: launching more only lengthens the lane's
   * queue. Production: "363 launchable ideas" read idle beside 5,509 items waiting on the
   * lane, and kept `dispatch_idle_with_executable_work` open on a false positive.
   */
  const laneBacklog = startable > 0 ? await freeLaneBacklog(now) : null;
  const idle = startable > 0 && laneBacklog === null;
  /*
   * When nothing can start, the reading names what holds the waiting ideas
   * rather than calling them launchable: a full grant, no grant at all, or a
   * free slot whose project's ideas the launch pass skips (a wound-down cash
   * sprint, `launchableUnderCashMode`).
   */
  const held = waiting - atCeiling - ungoverned;
  const gates = [
    atCeiling > 0 ? `${atCeiling} in projects whose grant is at its at-once ceiling` : '',
    ungoverned > 0 ? `${ungoverned} in projects no research grant governs` : '',
    held > 0 ? `${held} held by their project's wound-down cash sprint` : '',
  ].filter(Boolean);
  return {
    pool: 'RESEARCH_SLOTS',
    waiting,
    running,
    capacity,
    idle,
    because: idle
      ? `${startable} launchable idea(s) have a free slot in their own project's grant: the launch pass takes the most important first`
      : laneBacklog !== null
        ? `${startable} launchable idea(s) have a free slot, held: the free lane's queue is backing up (${laneBacklog} waiting)`
        : waiting === 0
        ? 'nothing launchable is waiting'
        : `${waiting} waiting idea(s) and none can start now: ${gates.join('; ')}`,
  };
}

/** Ideas that could launch now: the launch window's ideas that fit a free slot in their own project's grant. */
export async function researchSlotsFree(now = new Date()): Promise<number> {
  return (await researchSlotRows(now)).startable;
}

/** The Factory line, as its own reading says (`readLine`). */
async function factoryPool(now: Date): Promise<PoolReading | null> {
  try {
    const { readLine } = await import('../factory/line.ts');
    const line = await readLine(now);
    return {
      pool: 'FACTORY',
      waiting: line.executable.total,
      running: line.active.leasedBins + line.active.arriving,
      capacity: line.active.leasedBins + line.active.arriving + line.capacity.freeSurfaces,
      idle: line.unexplainedIdle,
      because: line.because,
    };
  } catch {
    return null;
  }
}

/** Every pool Brain schedules work onto, read now. Nothing is changed. */
export async function brainUtilization(now = new Date()): Promise<PoolReading[]> {
  const counts = await idleCounts(now);
  const routines = idleCheck(counts);
  const pools: PoolReading[] = [
    {
      pool: 'ROUTINES',
      waiting: counts.executableWork,
      running: counts.activeWork,
      capacity: counts.safeTarget,
      idle: routines.idle,
      because: routines.reason,
    },
  ];
  const free = await freeLanePool(now).catch(() => null);
  if (free) pools.push(free);
  // A pool whose read throws is left out of this reading; it must not skip the supervision verify below.
  const research = await researchSlotPool(now).catch(() => null);
  if (research) pools.push(research);
  const factory = await factoryPool(now).catch(() => null);
  if (factory) pools.push(factory);
  lastExecution = await executionLifecycle(now, counts.executableWork).catch(() => lastExecution);
  if (lastExecution && free) lastExecution.queueWork.waitingBecause = free.because;
  // Supervision that stopped is an execution defect, investigated like any other (§129), not only a report line.
  if (lastExecution?.supervision.stale) {
    const { reportFailure } = await import('../failureMemory/guard.ts');
    await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: 'supervision_stale', message: lastExecution.supervision.reason, classification: null });
  } else if (lastExecution) {
    // Supervision runs within its bounds again: the stopped pass resumed by itself (its timer, or a restart's boot), and
    // the finding, if one is open, is verified by this reading.
    const { noteExecutionResumed, verifyExecutionFinding } = await import('../failureMemory/guard.ts');
    await noteExecutionResumed('supervision_stale', `supervision passes resumed: ${lastExecution.supervision.reason}`);
    await verifyExecutionFinding('supervision_stale', `supervision read within its bounds: ${lastExecution.supervision.reason}`);
  }
  lastUtilization = { pools, readAt: now.toISOString() };
  return pools;
}

/* ------------------------------------------------------------------------- */
/* The execution lifecycle, as the rows say it is (§129)                      */
/* ------------------------------------------------------------------------- */

/** Who moves a deferred intent on, by the kind of refusal it waits on. */
type DeferralWait = 'OPERATOR' | 'CAPACITY' | 'WORK_STATE' | 'PROVIDER';

/**
 * Every unfinished piece of work in one disposition — ready, running, waiting, recovering, blocked — with the reason
 * waiting work cannot run beside free capacity and who owns its next transition. Every figure is MEASURED from rows at
 * `readAt`; nothing here is a forecast, and a count of attempts or documents is never shown as progress.
 */
export interface ExecutionLifecycle {
  readAt: string;
  basis: 'MEASURED';
  routineWork: {
    /** Dispatchable bins the dispatcher holds no deferral for (the watchdog's count); null when the caller did not read it — UNKNOWN, never 0. */
    ready: number | null;
    /** Intents due now (PENDING, next attempt passed): the next dispatch tick routes them. */
    dueIntents: number;
    /** Fires sent in the last 30 min whose session has not arrived. */
    awaitingArrival: number;
    /** Bins held under a live lease. */
    running: number;
    /** Bins whose lease expired: recovering — the next claim takes them over at a new generation, and the old holder is fenced. */
    recovering: number;
    /** Deferred intents by refusal: blocked (OPERATOR) or waiting (the rest), each until its next attempt. */
    deferred: Array<{ refusal: string; waits: DeferralWait; disposition: 'BLOCKED' | 'WAITING'; intents: number; nextAttemptAt: string | null; nextTransitionOwner: string }>;
  };
  queueWork: {
    ready: number;
    backoff: number;
    running: number;
    /** Leased items whose lease expired: claimable again by the claim predicate; the old holder's writes fail STALE_GENERATION. */
    recovering: number;
    /** Accepted and recorded (SUCCEEDED) in the last 24 h, by work type — useful throughput, not attempts. */
    succeeded24h: Record<string, number>;
    failed24h: number;
    /** Median minutes from creation to lease, and from lease to completion, over the last 24 h's successes. */
    queueWaitMedianMin: number | null;
    executionMedianMin: number | null;
    /** Synthetic probe items completed in the last 24 h — proof the queue works, not throughput. */
    probes24h: number;
    /**
     * How long the waiting work has waited: minutes since the oldest ready item the claim scan could hand a worker
     * (`CLAIMABLE_READY_SQL`) became available. The completed-item
     * medians above say nothing about a backlog that is not being reached; this does.
     */
    oldestReadyAgeMin: number | null;
    /**
     * Ready (QUEUED, available) rows the claim scan cannot hand any worker — at their attempt ceiling, or in a project
     * no worker is a member of — counted apart so they cannot set the backlog's age, and the oldest one's age.
     */
    unclaimableReady: number;
    oldestUnclaimableAgeMin: number | null;
    /** Why ready queue work waits, from the free lane's own controller (set by the pool reading); null when not read. */
    waitingBecause: string | null;
  };
  /** Figures this report does not measure yet, named so their absence is never read as zero (UNKNOWN). */
  unmeasured: string[];
  /** Research hand-offs: a live packet with nothing queued or leased waits on a wakeup the idle sweep reconciles. */
  handoffs: {
    /** Live packets idle more than 30 min with no open item: an advance is owed (the sweep's job within its window). */
    packetsAwaitingAdvance: number;
    /** Of those, idle past the sweep's own window: a missed wakeup the reconciliation has not caught — a defect. */
    packetsPastSweepWindow: number;
    sweepWindowMinutes: number;
    /** Live packets idle on a plan only a person may approve: BLOCKED on that authority, listed in ownerInterventions. */
    packetsAwaitingPlanApproval: number;
  };
  /**
   * What needs a person, derived from the rows Brain already keeps: quarantines Brain has stopped probing by itself
   * (`autoRecoveryExhausted`), and work held only for an operator's write (BLOCKED deferrals). Empty means nothing does.
   */
  ownerInterventions: Array<{ kind: 'SURFACE_RECOVERY_EXHAUSTED' | 'OPERATOR_WRITE' | 'PLAN_APPROVAL'; subject: string; detail: string }>;
  /**
   * Downstream consumption over 24 h, MEASURED by the check the consuming stage runs (ACCEPTED_EVIDENCE_CONSUMED,
   * M-PRODUCER-CONSUMER): accepted results the next stage took (consumed), owed results it neither took nor reported
   * unanswered (stranded — each one a DETECTED row and an investigation), and the rest, owed to no consumer or settled
   * as unanswered (notOwed). Items finished after their lease was retaken are the duplicate-attempt reading.
   */
  consumption: { basis: 'MEASURED'; windowHours: 24; checked: number; consumed: number; stranded: number; notOwed: number; succeededAfterRetake: number };
  /** Execution recovery over 24 h from failure memory (goal-less ENGINEERING findings), and the findings still open. */
  recovery: { windowHours: 24; investigated: number; resumed: number; verified: number; repaired: number; reopened: number; open: string[]; ownedElsewhere: string[]; repairRouteEnabled: boolean | null };
  supervision: {
    /** Newest liveness any instance's dispatch tick wrote. */
    dispatchAliveAt: string | null;
    /** The Russell loop's last completed tick. */
    russellLastRanAt: string | null;
    /** True when any of dispatch, Russell or (with a contracted live goal) the planning continuation is older than its bound: supervision itself has stopped. */
    stale: boolean;
    reason: string;
    /** The planning glass ball's recovery pass (`continuePlanning`) in this process: when it last ran, and on how many goals in the last hour. */
    planningContinuationLastAt: string | null;
    planningContinuationsLastHour: number;
  };
}

let lastExecution: ExecutionLifecycle | null = null;

/** The last execution lifecycle this process read, taken with the pools. */
export function cachedExecution(): ExecutionLifecycle | null {
  return lastExecution;
}

const DISPATCH_ALIVE_BOUND_MS = 5 * 60_000;
/**
 * Thirty minutes: `last_ran_at` is written when a whole Russell tick completes, and the first tick after a restart
 * runs every boot-time pass — production 2026-12-02 01:43Z→02:01Z took 18 min, which a 15-min bound read as a stall.
 */
const RUSSELL_ALIVE_BOUND_MS = 30 * 60_000;
/**
 * The planning continuation's bound: the goal-plan pass's boot grace (10 min) plus one full pass (its 30-min limit)
 * plus one continuation interval (5 min). A contracted live goal with no `continue_planning` check for longer has lost
 * its recovery pass — 2026-12-02, no continuation for the hour after a deploy restart, unseen by the dispatch and
 * Russell liveness this check read until then.
 */
export const PLANNING_CONTINUATION_LAPSE_MS = 45 * 60_000;
/** Work types that exist to prove the machinery, counted apart from useful throughput. */
const SYNTHETIC_WORK_TYPES: ReadonlySet<string> = new Set(['SYNTHETIC_ECHO']);

/**
 * A ready queue item the claim scan could hand a worker: `CLAIMABLE_SQL`'s queued branch with its attempt
 * ceiling, in a project a worker principal holds an active membership in (every claimant claims only
 * within its memberships). One `?`, bound to now. Unqualified columns: the outer table is `work_items`.
 */
const CLAIMABLE_READY_SQL =
  `(state = 'QUEUED' AND available_at <= ? AND attempt_count < max_attempts` +
  ` AND EXISTS (SELECT 1 FROM project_memberships m WHERE m.project_id = work_items.project_id` +
  ` AND m.principal_type = 'WORKER' AND m.revoked_at IS NULL))`;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.round(value * 10) / 10;
}

export async function executionLifecycle(now = new Date(), ready?: number): Promise<ExecutionLifecycle> {
  const iso = now.toISOString();
  const db = getDb();
  const { REFUSAL_WAIT } = await import('../dispatch/router.ts');
  const n = (row: { n: number | string } | null | undefined) => Number(row?.n ?? 0);

  const deferredRows = await db.all<{ kind: string | null; n: number | string; next_at: string | null }>(
    `SELECT last_error_kind AS kind, COUNT(*) AS n, MIN(next_attempt_at) AS next_at FROM bin_dispatch
      WHERE state = 'PENDING' AND next_attempt_at > ? GROUP BY last_error_kind`,
    [iso],
  );
  const deferred = deferredRows
    .map((row) => {
      const refusal = row.kind ?? 'BACKOFF';
      const routing = (REFUSAL_WAIT as Record<string, 'OPERATOR' | 'CAPACITY' | undefined>)[refusal];
      const waits: DeferralWait = routing ?? (refusal === 'NO_CLAIMABLE_WORK' || refusal === 'NO_ELIGIBLE_AUDIT_SESSION' ? 'WORK_STATE' : 'PROVIDER');
      const nextTransitionOwner =
        waits === 'OPERATOR'
          ? 'an operator write (a membership, a Routine binding or a fleet change); the re-arm pass wakes the intent on it'
          : waits === 'CAPACITY'
            ? 'the dispatcher, when an eligible surface has headroom'
            : waits === 'WORK_STATE'
              ? 'the packet runner, as the work becomes claimable; the dispatcher asks again at the next attempt'
              : 'the dispatcher, at the next attempt after the provider backoff';
      return { refusal, waits, disposition: waits === 'OPERATOR' ? ('BLOCKED' as const) : ('WAITING' as const), intents: Number(row.n), nextAttemptAt: row.next_at, nextTransitionOwner };
    })
    .sort((a, b) => b.intents - a.intents);

  /*
   * An intent with no re-arm left on a bin still READY at its generation: nothing will fire for that bin again, so the
   * idle reading does not count it executable (the dispatcher would never fire it) and it is named here instead of
   * disappearing — BLOCKED, with the transitions that lift it.
   */
  const exhausted = await db.get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM bins b JOIN bin_dispatch d ON d.bin_id = b.id AND d.lease_generation = b.lease_generation
      WHERE b.state = 'READY' AND ${exhaustedIntentSql('d.')}`,
  );
  if (n(exhausted) > 0) {
    deferred.push({
      refusal: 'DISPATCH_EXHAUSTED',
      waits: 'OPERATOR',
      disposition: 'BLOCKED',
      intents: n(exhausted),
      nextAttemptAt: null,
      nextTransitionOwner:
        'no fire: the bin stays READY for a worker that checks in on its own, whose lease starts a new generation and a fresh intent; reconcileBins names each bin as DISPATCH_EXHAUSTED',
    });
  }
  const due = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM bin_dispatch WHERE state = 'PENDING' AND next_attempt_at <= ?", [iso]);
  const sent = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM bin_dispatch WHERE state = 'SENT' AND sent_at > ?", [new Date(now.getTime() - 30 * 60_000).toISOString()]);
  const binRunning = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM bins WHERE state = 'LEASED' AND lease_expires_at > ?", [iso]);
  const binStale = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM bins WHERE state = 'LEASED' AND lease_expires_at <= ?", [iso]);

  const qReady = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM work_items WHERE state = 'QUEUED' AND available_at <= ?", [iso]);
  /*
   * The backlog's age is read over what the claim scan could hand a worker (`claimWork`): under the
   * attempt ceiling, in a project some worker holds an active membership in. Read over every QUEUED
   * row, one orphan test-project fragment from 2026-08-30 made the age 136,414 min and meaningless.
   * Ready rows no worker can be given are counted apart (`unclaimableReady`), never hidden.
   */
  const oldestReady = await db.get<{ at: string | null }>(
    `SELECT MIN(available_at) AS at FROM work_items WHERE ${CLAIMABLE_READY_SQL}`,
    [iso],
  );
  const unclaimable = await db.get<{ n: number | string; at: string | null }>(
    `SELECT COUNT(*) AS n, MIN(available_at) AS at FROM work_items WHERE state = 'QUEUED' AND available_at <= ? AND NOT (${CLAIMABLE_READY_SQL})`,
    [iso, iso],
  );
  const qBackoff = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM work_items WHERE state = 'QUEUED' AND available_at > ?", [iso]);
  const qRunning = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM work_items WHERE state = 'LEASED' AND lease_expires_at > ?", [iso]);
  const qStale = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM work_items WHERE state = 'LEASED' AND lease_expires_at <= ?", [iso]);
  const since = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();
  // On (state, completed_at): a finished item's lease is cleared at completion, so only `completed_at` can range it.
  const done = await db.all<{ work_type: string; created_at: string; leased_at: string | null; completed_at: string | null }>(
    `SELECT work_type, created_at, leased_at, completed_at FROM work_items
      WHERE state = 'SUCCEEDED' AND completed_at > ?
      LIMIT 5000`,
    [since],
  );
  const succeeded24h: Record<string, number> = {};
  let probes24h = 0;
  const waits: number[] = [];
  const runs: number[] = [];
  for (const row of done) {
    // A synthetic probe proves the queue works; it is not useful throughput, so it is counted apart.
    if (SYNTHETIC_WORK_TYPES.has(row.work_type)) {
      probes24h += 1;
      continue;
    }
    succeeded24h[row.work_type] = (succeeded24h[row.work_type] ?? 0) + 1;
    if (row.leased_at) waits.push((Date.parse(row.leased_at) - Date.parse(row.created_at)) / 60_000);
    if (row.leased_at && row.completed_at) runs.push((Date.parse(row.completed_at) - Date.parse(row.leased_at)) / 60_000);
  }
  const failed = await db.get<{ n: number | string }>(
    "SELECT COUNT(*) AS n FROM work_items WHERE state = 'FAILED' AND completed_at > ?",
    [since],
  );

  const { PACKET_PROGRESS_DEADLINE_MS, PACKET_NOOP_RETRY_MS } = await import('../research/packetRunner.ts');
  /*
   * The sweep's own bounds: it advances an idle packet at 4 h, retries an advance that changed nothing hourly, and
   * concludes it at the 5 h progress deadline. A packet is a missed wake-up only once it outlives that — live past
   * the deadline plus one retry interval. Between 4 h and 6 h it is inside the sweep's own recovery (§129).
   */
  const sweepBoundMs = PACKET_PROGRESS_DEADLINE_MS + PACKET_NOOP_RETRY_MS;
  const liveStatuses = ['PLANNING', 'RESEARCHING', 'VERIFYING', 'SYNTHESIZING', 'AUDITING', 'AWAITING_REPAIR'];
  // A packet whose plan waits for a person's approval is blocked on that authority, not owed a wakeup: the packet
  // runner returns "a person to approve N proposed fragment(s)" for it and leaves it PLANNING (production 2026-12-02:
  // orc_897e2266… since 11-17 and orc_cf3ac10f… since 11-24 read as missed wakeups until this split).
  const awaitingApprovalSql = `EXISTS (SELECT 1 FROM research_fragments f WHERE f.orchestration_id = o.id AND f.status = 'PLANNED')`;
  const idlePackets = async (before: string, approval: boolean) =>
    db.all<{ id: string }>(
      `SELECT o.id AS id FROM research_orchestrations o
        WHERE (o.status IN (${liveStatuses.map(() => '?').join(', ')}) OR (o.status = 'QUEUED' AND o.provider = 'WORKER')) AND o.updated_at < ?
          AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.orchestration_id = o.id AND w.state IN ('QUEUED','LEASED'))
          AND ${approval ? '' : 'NOT '}${awaitingApprovalSql}
        LIMIT 200`,
      // The sweep also advances a worker packet still QUEUED with nothing queued (its first advance missed):
      // the same set, so a missed first advance is counted where the sweep would have reached it.
      [...liveStatuses, before],
    );
  const packetsAwaitingAdvance = (await idlePackets(new Date(now.getTime() - 30 * 60_000).toISOString(), false)).length;
  const packetsPastSweepWindow = (await idlePackets(new Date(now.getTime() - sweepBoundMs).toISOString(), false)).length;
  const awaitingApproval = await idlePackets(new Date(now.getTime() - 30 * 60_000).toISOString(), true);

  const alive = await db.get<{ at: string | null }>('SELECT MAX(alive_at) AS at FROM runtime_liveness');
  // And this process's own row: a healthy second instance must not hide a stalled one.
  const { INSTANCE_ID } = await import('../infra/incidents.ts');
  const own = await db.get<{ at: string | null }>('SELECT alive_at AS at FROM runtime_liveness WHERE instance_id = ?', [INSTANCE_ID]);
  // A Russell tick runs for many minutes (production: 18:47 → 19:18Z) and stamps `last_ran_at` only when it ends, so a
  // reading taken inside a tick — this watchdog's own idle-watch pass is one — saw the previous tick's end and reported
  // Russell stale while Russell was running it. A tick's claim stamps `updated_at`, so the later of the two is the last
  // moment Russell was seen working: a tick started or finished.
  const russell = await db.get<{ at: string | null }>(
    "SELECT MAX(CASE WHEN updated_at > COALESCE(last_ran_at, '') THEN updated_at ELSE last_ran_at END) AS at FROM russell_cycle",
  );
  const dispatchAliveAt = alive?.at ?? null;
  const russellLastRanAt = russell?.at ?? null;
  const lag = (at: string | null) => (at ? now.getTime() - Date.parse(at) : Number.POSITIVE_INFINITY);
  const problems = [
    lag(dispatchAliveAt) > DISPATCH_ALIVE_BOUND_MS ? `no dispatch liveness since ${dispatchAliveAt ?? 'ever'}` : '',
    own?.at && lag(own.at) > DISPATCH_ALIVE_BOUND_MS ? `this instance's dispatch liveness stopped at ${own.at}` : '',
    lag(russellLastRanAt) > RUSSELL_ALIVE_BOUND_MS ? `no Russell tick started or finished since ${russellLastRanAt ?? 'ever'}` : '',
  ].filter(Boolean);

  const ownerInterventions: ExecutionLifecycle['ownerInterventions'] = [];
  try {
    const { autoRecoveryExhausted } = await import('../fleet/autoRecovery.ts');
    for (const one of await autoRecoveryExhausted()) {
      ownerInterventions.push({
        kind: 'SURFACE_RECOVERY_EXHAUSTED',
        subject: one.routineName,
        detail: `${one.attempts} automatic probe(s) failed; last ${one.lastProbeState ?? 'unknown'} at ${one.lastProbeAt ?? 'unknown'}. ${one.nextAction ?? ''}`.trim().slice(0, 400),
      });
    }
  } catch {
    /* the fleet reading is evidence, not a precondition */
  }
  for (const one of awaitingApproval.slice(0, 20)) {
    ownerInterventions.push({ kind: 'PLAN_APPROVAL', subject: one.id, detail: 'A research packet whose proposed fragments wait for a person to approve the plan (no envelope or research goal authorizes it).' });
  }
  for (const one of deferred.filter((d) => d.disposition === 'BLOCKED')) {
    ownerInterventions.push({ kind: 'OPERATOR_WRITE', subject: one.refusal, detail: `${one.intents} intent(s) wait for ${one.nextTransitionOwner}` });
  }

  // The planning continuation, read from rows so any process (and any restart) reads the same answer: every
  // `continuePlanning` runs the failure-memory ASSIGNMENT check under operation `continue_planning`.
  const hourAgo = new Date(now.getTime() - 60 * 60_000).toISOString();
  const continuation = await db.get<{ at: string | null; goals: number | string }>(
    `SELECT MAX(last_at) AS at, COUNT(DISTINCT CASE WHEN last_at > ? THEN goal_id END) AS goals FROM failure_events
      WHERE operation = 'continue_planning'`,
    [hourAgo],
  ).catch(() => null);
  // Consumption, as the consuming stage's own check counted it; and recovery, as failure memory recorded it.
  const consumed = await db.all<{ kind: string; n: number | string | null }>(
    `SELECT kind, SUM(occurrences) AS n FROM failure_events WHERE last_at > ? AND check_id = 'ACCEPTED_EVIDENCE_CONSUMED' AND kind IN ('CHECKED', 'ALLOWED', 'DETECTED') GROUP BY kind`,
    [since],
  ).catch(() => []);
  const ck = (kind: string) => Number(consumed.find((r) => r.kind === kind)?.n ?? 0) || 0;
  const retaken = await db.get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM work_items WHERE state = 'SUCCEEDED' AND completed_at > ? AND lease_generation > 1`,
    [since],
  ).catch(() => null);
  // The execution route's own operations, read as `executionFindingState` reads them: a close counts whichever cycle
  // recorded it. Other goal-less findings have their own owners and are named apart, not counted as execution recovery.
  const execOps = EXECUTION_OPERATIONS;
  const recoveryRows = await db.all<{ kind: string; operation: string; n: number | string; last_at: string }>(
    `SELECT kind, operation, SUM(occurrences) AS n, MAX(last_at) AS last_at FROM failure_events
      WHERE last_at > ? AND goal_id IS NULL AND operation IN (${execOps.map(() => '?').join(', ')})
        AND kind IN ('INVESTIGATION', 'RESUMED', 'VERIFIED', 'REPAIRED', 'REOPENED')
      GROUP BY kind, operation`,
    [since, ...execOps],
  ).catch(() => []);
  // Whether an open execution finding past its bound can become repair work: the improvement loop's switch (§87).
  const repairRouteEnabled = await import('../improvement/authority.ts')
    .then((m) => m.improvementSwitch())
    .then((sw) => sw.enabled)
    .catch(() => null);
  const elsewhere = await db.all<{ operation: string }>(
    `SELECT DISTINCT operation FROM failure_events
      WHERE last_at > ? AND kind = 'INVESTIGATION' AND cycle = 'ENGINEERING' AND goal_id IS NULL AND operation IS NOT NULL
        AND operation NOT IN (${execOps.map(() => '?').join(', ')})`,
    [since, ...execOps],
  ).catch(() => []);
  const rk = (kind: string) => recoveryRows.filter((r) => r.kind === kind).reduce((t, r) => t + (Number(r.n) || 0), 0);
  const openFindings = [...new Set(recoveryRows.filter((r) => r.kind === 'INVESTIGATION').map((r) => r.operation))].filter((op) => {
    const last = recoveryRows.find((r) => r.kind === 'INVESTIGATION' && r.operation === op)!.last_at;
    // A REPAIRED is a delivery, not an outcome: a repaired finding stays open until VERIFIED, as executionFindingState reads it.
    return !recoveryRows.some((r) => r.operation === op && r.kind === 'VERIFIED' && r.last_at >= last);
  });

  // Supervision of the planning glass ball's recovery pass, only where a live goal is contracted to it.
  const contracted = await db.get<{ n: number | string }>(
    `SELECT COUNT(DISTINCT e.workstream_id) AS n FROM workstream_events e JOIN workstreams w ON w.id = e.workstream_id
      WHERE e.kind = 'PLANNING_CONTRACT' AND w.archived_at IS NULL AND w.cancelled_at IS NULL AND w.paused_at IS NULL`,
  ).catch(() => null);
  if (Number(contracted?.n ?? 0) > 0 && lag(continuation?.at ?? null) > PLANNING_CONTINUATION_LAPSE_MS) {
    problems.push(`no planning continuation since ${continuation?.at ?? 'ever'} with ${Number(contracted?.n)} contracted live goal(s)`);
  }
  return {
    readAt: iso,
    basis: 'MEASURED',
    routineWork: {
      ready: ready ?? null,
      dueIntents: n(due),
      awaitingArrival: n(sent),
      running: n(binRunning),
      recovering: n(binStale),
      deferred,
    },
    queueWork: {
      ready: n(qReady),
      backoff: n(qBackoff),
      running: n(qRunning),
      recovering: n(qStale),
      succeeded24h,
      failed24h: n(failed),
      queueWaitMedianMin: median(waits),
      executionMedianMin: median(runs),
      probes24h,
      oldestReadyAgeMin: oldestReady?.at ? Math.round((now.getTime() - Date.parse(oldestReady.at)) / 6_000) / 10 : null,
      unclaimableReady: n(unclaimable),
      oldestUnclaimableAgeMin: unclaimable?.at ? Math.round((now.getTime() - Date.parse(unclaimable.at)) / 6_000) / 10 : null,
      waitingBecause: null,
    },
    unmeasured: [
      'dispatch-to-arrival delay',
      'verification delay',
      'downstream consumption delay (consumption is counted, not timed)',
    ],
    ownerInterventions,
    consumption: {
      basis: 'MEASURED',
      windowHours: 24,
      checked: ck('CHECKED'),
      consumed: ck('ALLOWED'),
      stranded: ck('DETECTED'),
      notOwed: Math.max(0, ck('CHECKED') - ck('ALLOWED') - ck('DETECTED')),
      succeededAfterRetake: Number(retaken?.n ?? 0) || 0,
    },
    recovery: { windowHours: 24, investigated: rk('INVESTIGATION'), resumed: rk('RESUMED'), verified: rk('VERIFIED'), repaired: rk('REPAIRED'), reopened: rk('REOPENED'), open: openFindings, ownedElsewhere: elsewhere.map((r) => r.operation).sort(), repairRouteEnabled },
    handoffs: {
      packetsAwaitingAdvance,
      packetsPastSweepWindow,
      sweepWindowMinutes: Math.round(sweepBoundMs / 60_000),
      packetsAwaitingPlanApproval: awaitingApproval.length,
    },
    supervision: {
      dispatchAliveAt,
      russellLastRanAt,
      stale: problems.length > 0,
      reason: problems.length ? problems.join('; ') : 'dispatch, Russell and planning-continuation supervision all ran within their bounds',
      planningContinuationLastAt: continuation?.at ?? null,
      planningContinuationsLastHour: Number(continuation?.goals ?? 0),
    },
  };
}

/* ------------------------------------------------------------------------- */
/* A reading served within a caller's time limit                              */
/* ------------------------------------------------------------------------- */

/**
 * The last complete reading of every pool this process took, by any caller
 * (the tick's watch, the operator's read, a continuation pass). Lost on
 * restart, which only means the first bounded read after one may have nothing
 * older to fall back to.
 */
let lastUtilization: { pools: PoolReading[]; readAt: string } | null = null;
/** A live read already under way: a second caller waits on it rather than starting another. */
let liveUtilization: Promise<PoolReading[]> | null = null;

/**
 * How long a caller with a hard limit (the operator's MCP call, 180 s) waits
 * for a live read before it is served the last complete one. Production,
 * 2026-11-13: `brain_operator_capacity` ran past the call limit during
 * event-loop stalls — five pools read live, each a handful of statements, with
 * the pool saturated — and Hermes received nothing at all.
 */
export const UTILIZATION_READ_BOUND_MS = 20_000;

export interface BoundedUtilization {
  pools: PoolReading[] | null;
  /** When the served reading was taken, or null when Brain holds none. */
  readAt: string | null;
  ageSeconds: number | null;
  source: 'LIVE' | 'CACHED' | 'NONE';
  note: string | null;
}

/** The last complete reading this process holds, with its age; nothing is read. */
export function cachedUtilization(nowMs = Date.now()): { pools: PoolReading[]; readAt: string; ageSeconds: number } | null {
  if (!lastUtilization) return null;
  return { ...lastUtilization, ageSeconds: Math.max(0, Math.round((nowMs - Date.parse(lastUtilization.readAt)) / 1000)) };
}

/** Tests. */
export function forgetUtilization(): void {
  lastUtilization = null;
  liveUtilization = null;
  lastExecution = null;
}

/** How long the saved-reading lookup may take: one indexed row, so this bound is only a guard against a stalled pool. */
export const SAVED_UTILIZATION_READ_MS = 3_000;

/**
 * The newest pool reading saved durably — the pools the latest hourly operations report recorded (`project_events`,
 * OWNER_OPERATIONS_REPORT, `window.pools`) — with the time it was taken: the report row's time less the reading's age
 * when the report was built. Only readings that were themselves measured (a live or cached pool read) are returned.
 */
export async function savedUtilization(nowMs = Date.now()): Promise<{ pools: PoolReading[]; readAt: string; ageSeconds: number; from: string } | null> {
  const POOLS = new Set(['ROUTINES', 'FREE_LANE', 'RESEARCH_SLOTS', 'FACTORY']);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SAVED_UTILIZATION_READ_MS);
    (timer as { unref?: () => void }).unref?.();
  });
  const row = await Promise.race([
    getDb().get<{ entity_id: string; payload: string; created_at: string }>(
      `SELECT entity_id, payload, created_at FROM project_events WHERE event_type = 'OWNER_OPERATIONS_REPORT' AND payload LIKE '%"status":"READY"%'
        ORDER BY entity_id DESC LIMIT 1`,
      [],
    ),
    bound,
  ]).finally(() => timer && clearTimeout(timer));
  if (!row) return null;
  const payload = JSON.parse(row.payload) as { window?: { pools?: unknown } };
  const raw = Array.isArray(payload.window?.pools) ? (payload.window!.pools as Record<string, unknown>[]) : [];
  const pools: PoolReading[] = [];
  let age = 0;
  for (const one of raw) {
    if (!POOLS.has(String(one['pool']))) continue;
    if (typeof one['waiting'] !== 'number' || typeof one['running'] !== 'number' || typeof one['capacity'] !== 'number') continue;
    pools.push({ pool: one['pool'] as PoolReading['pool'], waiting: one['waiting'], running: one['running'], capacity: one['capacity'], idle: one['idle'] === true, because: String(one['because'] ?? '') });
    if (typeof one['ageSeconds'] === 'number') age = Math.max(age, one['ageSeconds']);
  }
  if (pools.length === 0) return null;
  const takenMs = Date.parse(row.created_at) - age * 1000;
  if (!Number.isFinite(takenMs)) return null;
  return { pools, readAt: new Date(takenMs).toISOString(), ageSeconds: Math.max(0, Math.round((nowMs - takenMs) / 1000)), from: `the hourly report ${row.entity_id}` };
}

/**
 * Every pool, read live when that finishes within `boundMs`; otherwise the last
 * complete reading, with its age, while the live read finishes in the
 * background and becomes the next caller's answer. Never longer than the bound.
 */
export async function utilizationWithin(
  boundMs = UTILIZATION_READ_BOUND_MS,
  read: () => Promise<PoolReading[]> = () => brainUtilization(),
): Promise<BoundedUtilization> {
  if (!liveUtilization) {
    const started = read()
      .then((pools) => {
        // A read through `brainUtilization` already cached itself; one injected here is cached the same way.
        if (!lastUtilization || lastUtilization.pools !== pools) lastUtilization = { pools, readAt: new Date().toISOString() };
        return pools;
      })
      .finally(() => {
        if (liveUtilization === started) liveUtilization = null;
      });
    // Nobody may be waiting by the time it settles: a failure is never an unhandled rejection.
    started.catch(() => undefined);
    liveUtilization = started;
  }
  const live = liveUtilization;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'TIMEOUT'>((resolve) => {
    timer = setTimeout(() => resolve('TIMEOUT'), Math.max(0, boundMs));
    (timer as { unref?: () => void }).unref?.();
  });
  let error: string | null = null;
  const outcome = await Promise.race([live.catch((e: unknown) => {
    error = String((e as Error)?.message ?? e).slice(0, 200);
    return 'FAILED' as const;
  }), timedOut]);
  if (timer) clearTimeout(timer);
  if (Array.isArray(outcome)) {
    return { pools: outcome, readAt: lastUtilization?.readAt ?? new Date().toISOString(), ageSeconds: 0, source: 'LIVE', note: null };
  }
  const why = outcome === 'TIMEOUT'
    ? `a live read did not finish within ${Math.round(boundMs / 1000)} s; it continues in the background and the next read serves it`
    : `the live read failed (${error ?? 'unknown error'})`;
  if (!lastUtilization) {
    // This process holds no reading (it restarted). The pools each hourly report saved are durable rows: serve the
    // newest with its own reading time, rather than nothing. A failed refresh never writes over them.
    const saved = await savedUtilization().catch(() => null);
    if (saved) {
      return { pools: saved.pools, readAt: saved.readAt, ageSeconds: saved.ageSeconds, source: 'CACHED', note: `${why}; this process holds no reading since it started, so served the reading saved with ${saved.from}, taken ${saved.ageSeconds} s ago` };
    }
    return { pools: null, readAt: null, ageSeconds: null, source: 'NONE', note: `${why}; Brain holds no earlier reading` };
  }
  const ageSeconds = Math.max(0, Math.round((Date.now() - Date.parse(lastUtilization.readAt)) / 1000));
  return { pools: lastUtilization.pools, readAt: lastUtilization.readAt, ageSeconds, source: 'CACHED', note: `${why}; served the reading taken ${ageSeconds} s ago` };
}

/**
 * Read every pool and continue what is idle beside waiting work.
 *
 * Each correction is the pool's own continuation, never a second scheduler:
 * routines get one guarded dispatch pass (`dispatchTickIfIdle`, which skips
 * when the loop is already running); the free lane gets its controller's step,
 * which tops up idle slots; the Factory line gets the same guarded dispatch
 * pass, because Factory stage bins are fired by that tick — and the pass runs
 * at most once per call even when routines and the Factory are both idle.
 * Research slots are continued by the Russell loop's own launch pass, so
 * idleness there is recorded with its reason. A pool idle for the same reason
 * is recorded once per window.
 *
 * Production, 2026-11-12: "FACTORY: 1 piece(s) of executable work and 2 free
 * surface(s), and nothing is running or arriving" recorded in 126 of 144
 * ten-minute windows, each answered with "its own pass on the next tick" and
 * nothing continued — a recorded fault the watchdog then left alone.
 */
export async function watchUtilization(options: { continueWork?: boolean; now?: Date } = {}): Promise<{ pools: PoolReading[]; recorded: string[]; continued: string[] }> {
  const now = options.now ?? new Date();
  const pools = await brainUtilization(now);
  const recorded: string[] = [];
  const continued: string[] = [];
  // The guarded dispatch pass is shared by every pool it feeds: run once, its answer reused.
  let dispatched: boolean | null = null;
  const since = new Date(now.getTime() - IDLE_RECORD_WINDOW_MS).toISOString();
  for (const one of pools.filter((p) => p.idle)) {
    const recent = await getDb().get<{ n: number | string }>(
      "SELECT COUNT(*) AS n FROM engineering_interventions WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK' AND attempted_action LIKE ? AND created_at > ?",
      [`${one.pool}:%`, since],
    );
    if (Number(recent?.n ?? 0) === 0) {
      await recordIntervention({
        kind: 'IDLE_WITH_EXECUTABLE_WORK',
        rule: 'RULE_9_KEEP_CAPACITY_FED',
        attemptedAction: `${one.pool}: ${one.because}`,
        replacementAction:
          one.pool === 'ROUTINES' || one.pool === 'FACTORY'
            ? 'one guarded dispatch pass'
            : one.pool === 'FREE_LANE'
              ? "the free lane controller's step, which tops up idle slots"
              : 'its own pass on the next tick',
        actorType: 'BRAIN',
        actorId: 'engineering:watchdog',
      });
      recorded.push(one.pool);
    }
    if (options.continueWork === false) continue;
    if (one.pool === 'ROUTINES' || one.pool === 'FACTORY') {
      if (dispatched === null) {
        const { dispatchTickIfIdle } = await import('../dispatch/loop.ts');
        dispatched = await dispatchTickIfIdle({});
      }
      if (dispatched) continued.push(one.pool);
    } else if (one.pool === 'FREE_LANE') {
      const { controlStep } = await import('../freeLane/capacity.ts');
      await controlStep();
      continued.push(one.pool);
    }
  }
  return { pools, recorded, continued };
}

export const IDLE_READ_INTERVAL_MS = 5 * 60_000;
let lastIdleRead = 0;

/** The durable tick's call: every pool, continued through its own path, no more often than every few minutes. */
export async function watchIdleOnTick(nowMs = Date.now()): Promise<IdleReading | null> {
  if (nowMs - lastIdleRead < IDLE_READ_INTERVAL_MS) return null;
  lastIdleRead = nowMs;
  const reading = await watchIdle({ continueWork: false, now: new Date(nowMs) });
  const utilization = await watchUtilization({ now: new Date(nowMs) }).catch((error) => {
    console.warn('[watchdog] utilization read failed:', (error as Error).message);
    return null;
  });
  // The idle finding's work is resumed through the pools' own continuation (the guarded dispatch pass or the free lane
  // controller), and that resumption is recorded against the finding — the step between INVESTIGATION and VERIFIED.
  // When no pool read idle, the guarded dispatch pass is the continuation, run once here.
  if (reading.idle) {
    const { noteExecutionResumed } = await import('../failureMemory/guard.ts');
    const continued = utilization?.continued ?? [];
    if (continued.length > 0) {
      await noteExecutionResumed(IDLE_OPERATION, `continued through ${continued.join(', ')}'s own path: executable work sat beside idle capacity`);
    } else {
      const { dispatchTickIfIdle } = await import('../dispatch/loop.ts');
      if (await dispatchTickIfIdle({}).catch(() => false)) {
        await noteExecutionResumed(IDLE_OPERATION, 'one guarded dispatch pass ran for executable work that sat beside idle capacity');
      }
    }
  }
  return reading;
}
