/**
 * The planning cycle's routing, learning and meter, as pure functions over rows Brain already keeps
 * (`objectives/programs/planning-system/release-01.md`, the owner's assignment of 2026-11-30).
 *
 * Nothing here stores state or schedules work. The queue (`work_items`), the planning events
 * (`workstream_events`), the continuation (`planningContinuationOf`), the deadline estimator
 * (`deadlinePlan.ts`) and the improvement loop (§87) stay the owners; this module reads what they
 * recorded and answers the owner's questions about it:
 *
 *  - every finding is routed to the return path that answers it (research, recalculation,
 *    candidate development, delivery verification, revision, or engineering repair of Brain),
 *    and business-arrangement work is kept apart from repair of the system that produces it;
 *  - findings are grouped by the mechanism they share, so a recurring cause is one repair;
 *  - the meter reports time, progress, compute and money, and a forecast whose every figure says
 *    whether it is MEASURED, DERIVED, FORECAST or UNKNOWN and where it came from.
 *
 * Rules it keeps: an unmeasured duration is UNKNOWN and names the smallest calibration, never a
 * default multiplied by a factor; a requested deadline is never a predicted finish; estimated model
 * usage is never an invoice; a flat subscription is never divided into per-goal charges nobody billed.
 */
import { estimateKind, schedule, type DurationSample, type PlanTask } from './deadlinePlan.ts';
import { structuralReadiness as intentStructuralReadiness } from './instructionFidelity.ts';

// ------------------------------------------------------------------------------------- figures

export type FigureKind = 'MEASURED' | 'DERIVED' | 'FORECAST' | 'UNKNOWN';

/** One reported number with its provenance: what kind of figure it is and the rows or formula behind it. */
export interface Figure {
  value: number | null;
  unit: string;
  kind: FigureKind;
  source: string;
}

export const measured = (value: number, unit: string, source: string): Figure => ({ value: round(value), unit, kind: 'MEASURED', source });
export const derived = (value: number, unit: string, source: string): Figure => ({ value: round(value), unit, kind: 'DERIVED', source });
export const forecast = (value: number, unit: string, source: string): Figure => ({ value: round(value), unit, kind: 'FORECAST', source });
export const unknown = (unit: string, source: string): Figure => ({ value: null, unit, kind: 'UNKNOWN', source });

function round(x: number): number {
  return Math.round(x * 100) / 100;
}

// ------------------------------------------------------------------------------- return paths

/**
 * What kind of defect a finding is. The first five are about the business arrangement; BRAIN_DEFECT is a defect in
 * the system that produces it, and goes to engineering, never into the plan.
 */
export const FINDING_CLASSES = ['MISSING_EVIDENCE', 'INCORRECT_CALCULATION', 'BETTER_CANDIDATE', 'DELIVERY_GAP', 'PLAN_DEFECT', 'OWNER_AUTHORITY', 'BRAIN_DEFECT'] as const;
export type FindingClass = (typeof FINDING_CLASSES)[number];

/** The explicit return path for each class (assignment, REPAIR AND REPLANNING). */
export const RETURN_PATH = {
  MISSING_EVIDENCE: 'RESEARCH',
  INCORRECT_CALCULATION: 'RECALCULATE_DEPENDENT_CONCLUSIONS',
  BETTER_CANDIDATE: 'DEVELOP_AND_COMPARE',
  DELIVERY_GAP: 'VERIFY_ALTERNATIVES_OR_REDESIGN',
  PLAN_DEFECT: 'REVISE_AND_RECHECK',
  OWNER_AUTHORITY: 'OWNER_AUTHORIZATION',
  BRAIN_DEFECT: 'ENGINEERING_REPAIR_AND_REGRESSION',
} as const satisfies Record<FindingClass, string>;
export type ReturnPath = (typeof RETURN_PATH)[FindingClass];

/** Which loop owns the repair: the plan (the business arrangement) or Brain (the system that produces plans). */
export const REPAIR_DOMAIN: Record<FindingClass, 'ARRANGEMENT' | 'SYSTEM' | 'OWNER'> = {
  MISSING_EVIDENCE: 'ARRANGEMENT',
  INCORRECT_CALCULATION: 'ARRANGEMENT',
  BETTER_CANDIDATE: 'ARRANGEMENT',
  DELIVERY_GAP: 'ARRANGEMENT',
  PLAN_DEFECT: 'ARRANGEMENT',
  OWNER_AUTHORITY: 'OWNER',
  BRAIN_DEFECT: 'SYSTEM',
};

/** The existing owner each return path is carried by. A path with no owner here would be a new mechanism; none is. */
export const RETURN_OWNER: Record<ReturnPath, string> = {
  RESEARCH: 'continuation RESEARCH_QUESTION → cash/operate.startNeedWork (research queue)',
  RECALCULATE_DEPENDENT_CONCLUSIONS: 'submitRevision → completeRevisionCheck (revisionForecast re-evaluates the whole plan; checks bind the revision digest)',
  DEVELOP_AND_COMPARE: 'continuation EVALUATE_OPENING / EVALUATE_ALTERNATIVE → brain_planning_admit_routes + a revision that weighs it',
  VERIFY_ALTERNATIVES_OR_REDESIGN: 'continuation EVALUATE_ALTERNATIVE + fulfilment research (FULFILMENT_UNESTABLISHED, CAPABILITY_NOT_HELD)',
  REVISE_AND_RECHECK: 'PLAN_CONTINUE item → submitRevision → requestReview (a new digest re-runs every check and review)',
  OWNER_AUTHORIZATION: 'continuation OWNER_AUTHORIZATION (cash/authority.checkCommercialAuthority)',
  ENGINEERING_REPAIR_AND_REGRESSION: 'improvement loop §87 (planningDefectWeaknesses → Factory objective → measured before/after)',
};

/** The class of a check problem, by its code and ground. Calculation codes recalculate; fulfilment codes verify delivery. */
const CHECK_CLASS: Record<string, FindingClass> = {
  ARITHMETIC_UNSTATED: 'INCORRECT_CALCULATION',
  QUANT_INFERENCE_INVALID: 'INCORRECT_CALCULATION',
  CASH_SHORTFALL: 'INCORRECT_CALCULATION',
  STEP_COST_UNRECONCILED: 'INCORRECT_CALCULATION',
  CASH_UNLINKED: 'INCORRECT_CALCULATION',
  TARGET_NOT_CARRIED: 'INCORRECT_CALCULATION',
  REACH_UNCALIBRATED: 'INCORRECT_CALCULATION',
  FULFILMENT_UNESTABLISHED: 'DELIVERY_GAP',
  CAPABILITY_NOT_HELD: 'DELIVERY_GAP',
  CAPABILITY_UNREAD: 'DELIVERY_GAP',
  PERFORMER_MISMATCH: 'DELIVERY_GAP',
  OPENING_UNACCOUNTED: 'BETTER_CANDIDATE',
  BRAIN_CHECK_FAILED: 'BRAIN_DEFECT',
};
const BASIS_CLASS: Record<string, FindingClass> = {
  MISSING_EVIDENCE: 'MISSING_EVIDENCE',
  SOFTWARE_LIMITATION: 'BRAIN_DEFECT',
  ADVERSE_EVIDENCE: 'PLAN_DEFECT',
  OWNER_CONSTRAINT: 'PLAN_DEFECT',
  MISSING_AUTHORITY: 'OWNER_AUTHORITY',
};

export interface Finding {
  /** Where it was found: a check problem, a forecast gap, a review condition or a continuation action. */
  origin: 'CHECK' | 'FORECAST' | 'REVIEW' | 'CONTINUATION';
  code: string;
  basis: string | null;
  detail: string;
  revisionId: string | null;
  at: string;
}

export interface RoutedFinding extends Finding {
  cls: FindingClass;
  path: ReturnPath;
  domain: 'ARRANGEMENT' | 'SYSTEM' | 'OWNER';
  owner: string;
  mechanism: string;
}

/** Classify one finding. A software limitation is Brain's defect whatever code carries it. Pure. */
export function classifyFinding(f: Pick<Finding, 'origin' | 'code' | 'basis'>): FindingClass {
  if (f.basis === 'SOFTWARE_LIMITATION') return 'BRAIN_DEFECT';
  if (f.origin === 'CONTINUATION') {
    if (f.code === 'EVALUATE_OPENING' || f.code === 'EVALUATE_ALTERNATIVE') return 'BETTER_CANDIDATE';
    if (f.code === 'RESEARCH_QUESTION' || f.code === 'VERIFY_RESEARCH') return 'MISSING_EVIDENCE';
    if (f.code === 'OWNER_AUTHORIZATION') return 'OWNER_AUTHORITY';
    return 'PLAN_DEFECT';
  }
  if (f.origin === 'REVIEW') {
    if (/FULFIL|DELIVER|CAPAB/i.test(f.code)) return 'DELIVERY_GAP';
    return f.basis === 'MISSING_PREREQUISITE' ? 'MISSING_EVIDENCE' : 'PLAN_DEFECT';
  }
  return CHECK_CLASS[f.code] ?? (f.basis ? BASIS_CLASS[f.basis] : undefined) ?? 'PLAN_DEFECT';
}

/**
 * The mechanism a finding shares with others: its code plus its sentence with every identifier, number, amount and
 * quotation replaced, so "opp_12 lacks a price" and "opp_98 lacks a price" are one cause. Pure.
 */
export function mechanismOf(f: Pick<Finding, 'code' | 'detail'>): string {
  const shape = f.detail
    .toLowerCase()
    .replace(/"[^"]*"|“[^”]*”|'[^']{6,}'/g, '<quote>')
    .replace(/\b(?:opp|arr|goal|rev|ws|wi|need|cand|claim|src|fr)_[a-z0-9]+\b/g, '<id>')
    .replace(/\b[0-9a-f]{8,}\b/g, '<id>')
    .replace(/[$€£]?\d[\d,.]*%?/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  return `${f.code}: ${shape}`;
}

export function routeFinding(f: Finding): RoutedFinding {
  const cls = classifyFinding(f);
  const path = RETURN_PATH[cls];
  return { ...f, cls, path, domain: REPAIR_DOMAIN[cls], owner: RETURN_OWNER[path], mechanism: mechanismOf(f) };
}

export interface MechanismGroup {
  mechanism: string;
  cls: FindingClass;
  path: ReturnPath;
  occurrences: number;
  revisions: string[];
  goals: string[];
  firstAt: string;
  lastAt: string;
  /** Present in the latest revision examined: still open. */
  open: boolean;
}

/** Group routed findings by mechanism, most frequent first. `latestRevision` decides which are still open. Pure. */
export function groupByMechanism(findings: readonly (RoutedFinding & { goalId?: string })[], latestRevision: string | null): MechanismGroup[] {
  const groups = new Map<string, MechanismGroup>();
  for (const f of findings) {
    const g = groups.get(f.mechanism) ?? { mechanism: f.mechanism, cls: f.cls, path: f.path, occurrences: 0, revisions: [], goals: [], firstAt: f.at, lastAt: f.at, open: false };
    g.occurrences += 1;
    if (f.revisionId && !g.revisions.includes(f.revisionId)) g.revisions.push(f.revisionId);
    if (f.goalId && !g.goals.includes(f.goalId)) g.goals.push(f.goalId);
    if (f.at < g.firstAt) g.firstAt = f.at;
    if (f.at > g.lastAt) g.lastAt = f.at;
    if (latestRevision !== null && f.revisionId === latestRevision) g.open = true;
    groups.set(f.mechanism, g);
  }
  return [...groups.values()].sort((a, b) => b.occurrences - a.occurrences || a.mechanism.localeCompare(b.mechanism));
}

/**
 * What each revision repaired: the mechanisms the previous revision's check found that this one's did not, and the
 * ones it introduced. A mechanism that recurs after a revision claimed to answer it is an ineffective repair (a retry
 * masquerading as a repair). Pure.
 */
export function repairsAcross(byRevision: readonly { revisionId: string; at: string; findings: readonly RoutedFinding[] }[]): {
  revisionId: string;
  at: string;
  resolved: string[];
  introduced: string[];
  persisted: string[];
  problemsBefore: number;
  problemsAfter: number;
}[] {
  const out = [];
  for (let i = 1; i < byRevision.length; i += 1) {
    const before = new Set(byRevision[i - 1]!.findings.map((f) => f.mechanism));
    const after = new Set(byRevision[i]!.findings.map((f) => f.mechanism));
    out.push({
      revisionId: byRevision[i]!.revisionId,
      at: byRevision[i]!.at,
      resolved: [...before].filter((m) => !after.has(m)),
      introduced: [...after].filter((m) => !before.has(m)),
      persisted: [...after].filter((m) => before.has(m)),
      problemsBefore: byRevision[i - 1]!.findings.length,
      problemsAfter: byRevision[i]!.findings.length,
    });
  }
  return out;
}

/** Mechanisms that persisted through this many consecutive revisions are ineffective repairs. */
export const INEFFECTIVE_AFTER_REVISIONS = 3;

export function ineffectiveRepairs(repairs: ReturnType<typeof repairsAcross>): string[] {
  const streak = new Map<string, number>();
  const out = new Set<string>();
  for (const r of repairs) {
    for (const m of [...streak.keys()]) if (!r.persisted.includes(m)) streak.delete(m);
    for (const m of r.persisted) {
      const n = (streak.get(m) ?? 1) + 1;
      streak.set(m, n);
      if (n >= INEFFECTIVE_AFTER_REVISIONS) out.add(m);
    }
  }
  return [...out];
}

// ----------------------------------------------------------------------------------- the meter
//
// Corrected 2026-12-01 (owner's correction of the planning cycle and its meters):
//  - an EXHAUSTED approach is not progress: its requirement stays unresolved, beside the approach that was spent;
//  - an unreadable continuation is a report error, never an empty (complete) list;
//  - capacity is the pools' current reading (known / zero / unknown), never the count of historical workers;
//  - the forecast keeps the dependency graph and the pools' contention, counts running work by its elapsed time, and
//    separates the drain of currently known work from completion of the requested outcome;
//  - a resource change names what it actually adds, and its time saving is UNKNOWN until scaling is measured;
//  - spend is named by its window (calendar day vs rolling 24 h), and a missing reading is UNKNOWN, not zero.

/** A queue row the meter reads (the planning work types and the goal's research). */
export interface MeterItem {
  id: string;
  workType: string;
  state: string;
  createdAt: string;
  leasedAt: string | null;
  completedAt: string | null;
  attempts: number;
  workerId: string | null;
  failure: string | null;
  /** Every lease the item had (work_leases): claim time, end time (expiry for a lapsed lease) and the held duration. */
  leases?: readonly { claimedAt: string; endedAt: string | null; heldMs: number | null; outcome: string }[];
}

export interface MeterAction {
  key: string;
  kind: string;
  state: string;
  why: string;
  resolves?: string;
  dependency?: { kind?: string; ref?: string; resumeWhen?: string } | null;
}

export type PoolName = 'ROUTINES' | 'FREE_LANE';

/** Which pool carries each continuation action, or null when nothing Brain runs carries it (an owner's act). */
export const ACTION_WORK: Record<string, { kind: string; pool: PoolName } | null> = {
  RESEARCH_QUESTION: { kind: 'RESEARCH', pool: 'FREE_LANE' },
  VERIFY_RESEARCH: { kind: 'PLAN_VERIFY', pool: 'FREE_LANE' },
  REVIEW_REVISION: { kind: 'PLAN_REVIEW', pool: 'ROUTINES' },
  CHALLENGE_STOP: { kind: 'PLAN_REVIEW', pool: 'ROUTINES' },
  EVALUATE_OPENING: { kind: 'PLAN_CONTINUE', pool: 'ROUTINES' },
  EVALUATE_ALTERNATIVE: { kind: 'PLAN_CONTINUE', pool: 'ROUTINES' },
  REVISE_ON_AUTHORITY: { kind: 'PLAN_CONTINUE', pool: 'ROUTINES' },
  REPLAN_STALE: { kind: 'PLAN_CONTINUE', pool: 'ROUTINES' },
  ANSWER_STOP_OBJECTION: { kind: 'PLAN_CONTINUE', pool: 'ROUTINES' },
  OWNER_AUTHORIZATION: null,
};
/** What each pool is, for the report: ROUTINES are subscription Claude sessions; FREE_LANE is the free models plus the GPU slot. */
export const POOL_RESOURCE: Record<PoolName, 'SUBSCRIPTION' | 'GPU_OR_FREE_MODELS'> = { ROUTINES: 'SUBSCRIPTION', FREE_LANE: 'GPU_OR_FREE_MODELS' };

/** Fewest completed runs of a kind before its duration is read as measured. */
export const MIN_MEASURED_SAMPLES = 3;

/** A pool's reading now (`engineering/watchdog.brainUtilization`): its concurrent capacity, what runs and what waits. */
export interface PoolNow { capacity: number; running: number; waiting: number }

export interface MeterInput {
  goalId: string;
  now: string;
  /** The goal's own queue rows. */
  items: readonly MeterItem[];
  /** Planning events (contract, revisions, checks, reviews, publication, continuation states). */
  events: readonly { kind: string; at: string }[];
  /** The continuation as read now; null with `continuationError` when it could not be read. */
  continuation: { status: string; reason: string; actions: readonly MeterAction[] } | null;
  continuationError?: string | null;
  /** The goal's terms: a requested deadline is the owner's; the forecast never moves it. */
  contract: { targetCents: number | null; windowDays: number | null; deadline: string | null } | null;
  readiness: { goalStatus: string; satisfiesGoal: boolean; currentRevision: string | null; checkProblems: number; publishedStance?: string | null };
  /** Worker-held durations of the planning kinds across every goal (completed leases). */
  samples: readonly DurationSample[];
  /** Measured queue waits (created → first claim) per kind across every goal. */
  queueSamples?: readonly { kind: string; minutes: number }[];
  /** Each pool's current reading; a pool missing here has UNKNOWN capacity. */
  pools: Partial<Readonly<Record<PoolName, PoolNow>>>;
  poolsSource: string;
  /** The shared GPU's readings. Spend is named by its window; a field with no reading is null (UNKNOWN), never 0. */
  gpu: {
    status: string | null;
    usdPerHour: number | null;
    calendarDayUsd: number | null;
    rolling24h: { dollars: number; samples: number; unpricedRunningSamples: number } | null;
    storageUsdPerMonth: number | null;
    jobsPerRunningHour: number | null;
    concurrencyTarget: number | null;
    source: string;
  } | null;
  /** The subscription's flat monthly invoice, when configured; null is UNKNOWN, never zero. */
  subscriptionUsdPerMonth: number | null;
  routed: readonly RoutedFinding[];
  repairs: ReturnType<typeof repairsAcross>;
  /** Earlier forecasts with what they predicted and what happened to exactly that. */
  history: readonly { goalId: string; predicts: 'KNOWN_WORK' | 'OUTCOME'; forecastMin: number; actualMin: number }[];
  /** Loop durations (first planning event → a qualifying publication) of goals that reached their outcome. */
  outcomeDurations?: readonly number[];
  /** Brain's general planning reliability: the latest recorded `planningReliability` bench result, if any. */
  reliability: { metrics: Record<string, number>; sha: string; ranAt: string } | null;
  /** The latest RunPod benchmark on record, as the work record states it, for a GPU/model change. */
  gpuBenchmark?: { recipe: string; outcome: string; costUsd: number | null; ref: string } | null;
}

const minutesBetween = (a: string, b: string) => Math.max(0, (Date.parse(b) - Date.parse(a)) / 60_000);
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}
function quantile(xs: readonly number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]!;
}

/** Capacity of a pool: KNOWN with its slots, ZERO (nothing can run it), or UNKNOWN (no reading). */
export type Capacity = { state: 'KNOWN'; slots: number; running: number; waiting: number } | { state: 'ZERO' } | { state: 'UNKNOWN'; why: string };
export function capacityOf(pools: MeterInput['pools'], pool: PoolName, source: string): Capacity {
  const p = pools[pool];
  if (!p) return { state: 'UNKNOWN', why: `no current ${pool} reading (${source})` };
  if (!(p.capacity > 0)) return { state: 'ZERO' };
  return { state: 'KNOWN', slots: p.capacity, running: p.running, waiting: p.waiting };
}

/**
 * Time on one item, from its lease history when recorded: elapsed (created → done or now), worker-held (Σ leases),
 * waiting (elapsed − held: queued, requeued after a release or an expiry). Active compute inside a lease is not
 * measured anywhere, so it is UNKNOWN, never the lease time.
 */
export function itemTiming(i: MeterItem, now: string) {
  const end = i.completedAt ?? now;
  const elapsed = minutesBetween(i.createdAt, end);
  const leases = i.leases ?? [];
  let held: number | null = null;
  let heldSource = '';
  if (leases.length) {
    held = sum(leases.map((l) => (l.heldMs !== null ? l.heldMs / 60_000 : minutesBetween(l.claimedAt, l.endedAt ?? end))));
    heldSource = `work_leases: ${leases.length} lease(s), Σ held`;
  } else if (i.leasedAt) {
    // Only the last lease is on the row: an earlier attempt's time is not known, so with retries this is a floor.
    held = minutesBetween(i.leasedAt, end);
    heldSource = i.attempts > 1 ? `work_items last lease only — ${i.attempts - 1} earlier attempt(s) not recorded (a lower bound)` : 'work_items: leased_at → completed_at';
  }
  return {
    elapsed: i.completedAt ? measured(elapsed, 'min', 'work_items: created_at → completed_at') : derived(elapsed, 'min', 'work_items: created_at → now (not finished)'),
    workerHeld: held === null ? unknown('min', 'never leased') : (leases.length || i.attempts <= 1 ? measured(held, 'min', heldSource) : derived(held, 'min', heldSource)),
    waiting: held === null ? derived(elapsed, 'min', 'elapsed, never leased') : derived(Math.max(0, elapsed - held), 'min', 'elapsed − worker-held (queue and requeue)'),
    activeCompute: unknown('min', 'compute inside a lease is not measured; lease time includes the worker’s own waiting'),
    // A release gives its attempt back (releaseWork), so a released lease is not an attempt.
    attempts: measured(Math.max(i.attempts, leases.filter((l) => l.outcome !== 'RELEASED').length), 'attempts', leases.length ? 'work_leases (released leases not counted)' : 'work_items.attempt_count'),
  };
}

/** Planning meter for one goal. Every figure carries its kind and source. Pure. */
export function planningMeter(input: MeterInput) {
  const rows = 'work_items for this goal';
  const errors: string[] = [];
  if (!input.continuation) errors.push(`CONTINUATION_UNREADABLE: ${input.continuationError ?? 'the goal’s continuation could not be read'}; requirements, waits and the forecast are UNKNOWN, not empty`);

  // --- status: what the queue holds now, and whether work is actually advancing
  const running = input.items.filter((i) => i.state === 'LEASED').map((i) => ({ id: i.id, workType: i.workType, since: i.leasedAt }));
  const queued = input.items.filter((i) => i.state === 'QUEUED').map((i) => ({ id: i.id, workType: i.workType, waitingMin: derived(minutesBetween(i.createdAt, input.now), 'min', `${rows}: now − created_at`) }));
  const succeeded = input.items.filter((i) => i.state === 'SUCCEEDED');
  const failedItems = input.items.filter((i) => i.state === 'FAILED' || i.state === 'CANCELLED');
  const actions = input.continuation?.actions ?? [];
  const recentWindowH = 24;
  const recent = (at: string | null) => !!at && minutesBetween(at, input.now) <= recentWindowH * 60;
  const recentCompletions = succeeded.filter((i) => recent(i.completedAt));
  const recentRevisions = input.events.filter((e) => (e.kind === 'PLANNING_REVISION' || e.kind === 'PLANNING_CHECK') && recent(e.at));
  const schedulableOpen = actions.filter((a) => ACTION_WORK[a.kind] && (a.state === 'READY' || a.state === 'IN_PROGRESS' || (a.state === 'WAITING' && a.dependency?.kind === 'WORK_ITEM')));
  const activity = !input.continuation
    ? { state: 'UNKNOWN', why: 'continuation unreadable' }
    : input.continuation.status === 'STOPPED'
      ? { state: 'STOPPED', why: input.continuation.reason }
      : recentCompletions.length || recentRevisions.length || running.length
        ? { state: 'ADVANCING', why: `${recentCompletions.length} item(s) completed and ${recentRevisions.length} revision/check event(s) in the last ${recentWindowH} h; ${running.length} leased now` }
        : schedulableOpen.length
          ? { state: 'STALLED', why: `${schedulableOpen.length} schedulable action(s) open and nothing completed, revised or leased in ${recentWindowH} h` }
          : { state: 'IDLE', why: `no schedulable action open; status ${input.continuation.status}: ${input.continuation.reason}` };

  // --- time, per stage, from lease history where recorded
  const timings = input.items.map((i) => ({ i, t: itemTiming(i, input.now) }));
  const stages = [...new Set(input.items.map((i) => i.workType))].sort().map((workType) => {
    const own = timings.filter((x) => x.i.workType === workType);
    const add = (f: (t: ReturnType<typeof itemTiming>) => Figure, label: string): Figure => {
      const vals = own.map((x) => f(x.t));
      if (vals.some((v) => v.value === null)) return unknown('min', `${label}: not known for every ${workType} item`);
      const kind: FigureKind = vals.every((v) => v.kind === 'MEASURED') ? 'MEASURED' : 'DERIVED';
      return { value: round(sum(vals.map((v) => v.value!))), unit: 'min', kind, source: `${label} over ${own.length} ${workType} item(s)` };
    };
    return {
      workType,
      items: own.length,
      elapsedMin: add((t) => t.elapsed, 'Σ elapsed'),
      workerHeldMin: add((t) => t.workerHeld, 'Σ worker-held'),
      waitingMin: add((t) => t.waiting, 'Σ queue/requeue waiting'),
      activeComputeMin: unknown('min', 'not measured inside leases'),
      retries: measured(sum(own.map((x) => Math.max(0, (x.t.attempts.value ?? 1) - 1))), 'attempts', 'attempts − 1, per item'),
      failedOrCancelled: measured(own.filter((x) => x.i.state === 'FAILED' || x.i.state === 'CANCELLED').length, 'items', `${rows}: FAILED or CANCELLED`),
    };
  });
  const firstAt = [...input.events.map((e) => e.at), ...input.items.map((i) => i.createdAt)].sort()[0] ?? null;
  const externalWaits = actions.filter((a) => a.state === 'BLOCKED' || (a.state === 'WAITING' && a.dependency?.kind !== 'WORK_ITEM')).map((a) => ({ key: a.key, kind: a.kind, state: a.state, why: a.why, resumeWhen: a.dependency?.resumeWhen ?? null }));

  // --- requirements: satisfied needs outcome evidence; an exhausted approach leaves its requirement unresolved
  const resolvedByRevision = input.repairs.flatMap((r) => r.resolved.map((m) => ({ mechanism: m, evidence: `absent from revision ${r.revisionId}'s check (${r.at})` })));
  const progress = {
    readiness: {
      goalStatus: input.readiness.goalStatus,
      // A published conditional experiment is not an accepted executable plan.
      outcome: input.readiness.satisfiesGoal ? 'ACHIEVED' : input.readiness.goalStatus === 'EXPERIMENT_NOT_QUALIFYING' ? 'EXPERIMENT_PUBLISHED_NOT_ACHIEVED' : 'NOT_ACHIEVED',
      publishedStance: input.readiness.publishedStance ?? null,
      currentRevision: input.readiness.currentRevision,
      openCheckProblems: measured(input.readiness.checkProblems, 'problems', 'latest PLANNING_CHECK of the current revision'),
      source: 'planningState(goalId)',
    },
    workflow: activity,
    satisfied: resolvedByRevision,
    unresolved: input.continuation ? actions.filter((a) => a.state !== 'EXHAUSTED').map((a) => ({ key: a.key, kind: a.kind, state: a.state, resolves: a.resolves ?? a.why, dependsOn: a.dependency?.ref ?? null })) : null,
    // The approach is spent (unchanged inputs); what it was meant to resolve is still open and listed with it.
    exhausted: input.continuation ? actions.filter((a) => a.state === 'EXHAUSTED').map((a) => ({ key: a.key, kind: a.kind, approachSpent: a.why, stillUnresolved: a.resolves ?? a.why })) : null,
    waiting: input.continuation ? actions.filter((a) => a.state === 'WAITING').map((a) => ({ key: a.key, kind: a.kind, on: a.dependency?.resumeWhen ?? a.dependency?.ref ?? null })) : null,
    blocked: input.continuation ? actions.filter((a) => a.state === 'BLOCKED').map((a) => ({ key: a.key, kind: a.kind, why: a.why, resumeWhen: a.dependency?.resumeWhen ?? null })) : null,
    failedWork: failedItems.map((i) => ({ id: i.id, workType: i.workType, state: i.state, cause: i.failure ?? 'no failure category recorded' })),
    newlyDiscovered: input.routed.filter((f) => f.revisionId === input.readiness.currentRevision).map((f) => ({ mechanism: f.mechanism, path: f.path })),
    generalReliability: input.reliability
      ? { metrics: input.reliability.metrics, kind: 'MEASURED' as FigureKind, source: `evolution_results suite planningReliability, sha ${input.reliability.sha}, ran ${input.reliability.ranAt}` }
      : { metrics: null, kind: 'UNKNOWN' as FigureKind, source: 'no planningReliability result recorded in evolution_results; record one with the Evolution eval workflow (it writes evolution_results) — `npm run bench` alone prints and stores nothing' },
  };

  // --- compute and money
  const gpu = input.gpu;
  const spend = gpu
    ? {
      status: gpu.status,
      ratePerHour: gpu.usdPerHour === null ? unknown('USD/h', gpu.source) : measured(gpu.usdPerHour, 'USD/h', gpu.source),
      calendarDayUtc: gpu.calendarDayUsd === null ? unknown('USD', `${gpu.source}: no spend reading for today (UTC)`) : measured(gpu.calendarDayUsd, 'USD', `${gpu.source}: since 00:00 UTC (shared pool, not attributed to this goal)`),
      rolling24h: !gpu.rolling24h || gpu.rolling24h.samples === 0
        ? unknown('USD', 'no RUNPOD_POD price samples in the last 24 h: spend not observed (not the same as $0)')
        : { ...measured(gpu.rolling24h.dollars, 'USD', `RUNPOD_POD samples, last 24 h (${gpu.rolling24h.samples} samples${gpu.rolling24h.unpricedRunningSamples ? `; ${gpu.rolling24h.unpricedRunningSamples} running sample(s) unpriced, not counted` : ''})`) },
      retainedStoragePerMonth: gpu.storageUsdPerMonth === null ? unknown('USD/month', 'no network volume configured') : measured(gpu.storageUsdPerMonth, 'USD/month', 'network volume size × published rate, billed while compute is stopped'),
    }
    : null;
  const compute = {
    concurrency: measured(running.length, 'items', `${rows}: state LEASED now`),
    completedLast24h: measured(recentCompletions.length, 'items', `${rows}: SUCCEEDED in the last 24 h`),
    pools: Object.fromEntries((['ROUTINES', 'FREE_LANE'] as PoolName[]).map((p) => [p, capacityOf(input.pools, p, input.poolsSource)])),
    gpu: spend ?? { status: 'UNREAD', note: 'the GPU reading failed or is absent: spend and rate are UNKNOWN, not zero' },
    subscription: input.subscriptionUsdPerMonth === null
      ? unknown('USD/month', 'flat Claude subscription invoice; BRAIN_CLAUDE_SUBSCRIPTION_USD_PER_MONTH not configured, and never divided per goal')
      : measured(input.subscriptionUsdPerMonth, 'USD/month', 'configured flat subscription invoice (not a per-goal charge)'),
    estimatedModelUsage: unknown('tokens', 'per-call token counts are not recorded for subscription sessions; an API-equivalent estimate would not be an invoice'),
    note: 'Actual charges are the GPU pool’s measured spend and the subscription’s flat invoice; estimated usage is reported apart and never added to them.',
  };

  const fc = input.continuation ? forecastCompletion(input, actions) : null;
  const groups = groupByMechanism(input.routed, input.readiness.currentRevision);
  return {
    goalId: input.goalId,
    at: input.now,
    errors,
    status: { running, queued, externalWaits, completeItems: succeeded.length, recentCompletions: recentCompletions.map((i) => ({ id: i.id, workType: i.workType, at: i.completedAt })), continuation: input.continuation ? { status: input.continuation.status, reason: input.continuation.reason } : { status: 'UNKNOWN', reason: input.continuationError ?? 'unreadable' } },
    delays: stages.filter((s) => s.waitingMin.value !== null).sort((a, b) => (b.waitingMin.value ?? 0) - (a.waitingMin.value ?? 0)).slice(0, 3).map((s) => ({ workType: s.workType, waitingMin: s.waitingMin, failedOrCancelled: s.failedOrCancelled })),
    failures: failedItems.map((i) => ({ id: i.id, workType: i.workType, state: i.state, cause: i.failure ?? 'no failure category recorded' })),
    time: { stages, loopMin: firstAt ? derived(minutesBetween(firstAt, input.now), 'min', 'first planning event or item → now') : unknown('min', 'no planning event recorded'), repairRevisions: measured(input.repairs.length, 'revisions', 'checked revisions after the first'), externalWaits },
    progress,
    compute,
    forecast: fc ?? { error: 'CONTINUATION_UNREADABLE: no forecast without the remaining actions' },
    findings: {
      routed: input.routed.map((f) => ({ origin: f.origin, code: f.code, cls: f.cls, path: f.path, domain: f.domain, owner: f.owner, revisionId: f.revisionId })),
      recurring: groups.filter((g) => g.occurrences > 1),
      repairs: input.repairs,
      ineffectiveRepairs: ineffectiveRepairs(input.repairs),
    },
  };
}

/**
 * The completion forecasts. `knownWork` is the drain of the schedulable work the continuation lists now, scheduled on
 * the existing scheduler with each pool's current capacity, the dependency edges and running work counted by its
 * elapsed time. `outcome` is completion of the requested planning outcome: further research, review and repair are
 * unbounded (each revision may raise new findings), so it is a measured base rate of finished goals or UNKNOWN —
 * never the queue drain. Pure.
 */
export function forecastCompletion(input: MeterInput, actions: readonly MeterAction[]) {
  const requested = input.contract?.deadline
    ? { at: input.contract.deadline, kind: 'MEASURED' as FigureKind, source: 'the goal record (owner’s requested deadline; never moved by a forecast)' }
    : { at: null, kind: 'UNKNOWN' as FigureKind, source: 'the owner set no deadline for this objective' };
  const open = actions.filter((a) => a.state !== 'EXHAUSTED');
  const external = open.filter((a) => !ACTION_WORK[a.kind] || a.state === 'BLOCKED' || (a.state === 'WAITING' && a.dependency?.kind !== 'WORK_ITEM'));
  const schedulable = open.filter((a) => !external.includes(a));
  const itemById = new Map(input.items.map((i) => [i.id, i]));
  const calibration: string[] = [];
  const kinds = [...new Set(schedulable.map((a) => ACTION_WORK[a.kind]!.kind))];
  const estimates = new Map(kinds.map((k) => [k, estimateKind(k, input.samples)]));
  const unmeasured = kinds.filter((k) => { const e = estimates.get(k)!; return !e.measured || e.samples < MIN_MEASURED_SAMPLES; });
  for (const k of unmeasured) {
    const have = input.samples.filter((s) => s.kind === k && !s.failed).length;
    calibration.push(`complete ${Math.max(1, MIN_MEASURED_SAMPLES - have)} more ${k} item(s) to measure its worker-held duration (have ${have})`);
  }
  const queueP50 = (k: string) => median((input.queueSamples ?? []).filter((q) => q.kind === k).map((q) => q.minutes));
  const caps = Object.fromEntries((['ROUTINES', 'FREE_LANE'] as PoolName[]).map((p) => [p, capacityOf(input.pools, p, input.poolsSource)])) as Record<PoolName, Capacity>;
  const neededPools = [...new Set(schedulable.map((a) => ACTION_WORK[a.kind]!.pool))];
  const capacityProblems = neededPools.flatMap((p) => caps[p].state === 'ZERO' ? [`${p} has zero capacity: nothing can run ${schedulable.filter((a) => ACTION_WORK[a.kind]!.pool === p).map((a) => a.kind).join(', ')}`] : caps[p].state === 'UNKNOWN' ? [`${p} capacity is UNKNOWN (${(caps[p] as { why: string }).why})`] : []);
  for (const p of neededPools) if (caps[p].state === 'UNKNOWN') calibration.push(`read the ${p} pool’s current capacity (engineering watchdog utilization) before forecasting its work`);

  // Running work: its remaining time is the p80 less what it has already run, and none once it has overrun.
  const overrun: string[] = [];
  const tasks: PlanTask[] = schedulable.map((a) => {
    const w = ACTION_WORK[a.kind]!;
    const item = a.dependency?.kind === 'WORK_ITEM' && a.dependency.ref ? itemById.get(a.dependency.ref) : undefined;
    const leased = item?.state === 'LEASED' && item.leasedAt ? minutesBetween(item.leasedAt, input.now) : null;
    let estimateMin: number | null = null;
    const e = estimates.get(w.kind)!;
    if (leased !== null && e.measured) {
      if (leased > e.plannedMin) overrun.push(`${a.key} (${w.kind}) has run ${round(leased)} min, past its planned ${e.plannedMin} min: no remaining-time guarantee`);
      estimateMin = Math.max(0, e.plannedMin - leased);
    }
    return { id: a.key, kind: w.kind, deps: [], status: leased !== null ? 'RUNNING' : 'TODO', estimateMin, resource: null };
  });
  // The supported dependency graph: a review reads the revision a continuation produces; a verification reads research.
  const ids = (k: string) => tasks.filter((t) => t.kind === k).map((t) => t.id);
  for (const t of tasks) {
    if (t.kind === 'PLAN_REVIEW') t.deps = ids('PLAN_CONTINUE');
    if (t.kind === 'PLAN_VERIFY') t.deps = ids('RESEARCH');
  }
  const poolOfTask = (t: PlanTask) => ACTION_WORK[schedulable.find((a) => a.key === t.id)!.kind]!.pool;
  const slots = (p: PoolName) => (caps[p].state === 'KNOWN' ? (caps[p] as { slots: number }).slots : 0);
  const durationOf = (est: 'plannedMin' | 'optimisticMin') => (t: PlanTask) => {
    if (t.status === 'RUNNING' && t.estimateMin !== null && t.estimateMin !== undefined) return t.estimateMin;
    // A queued task waits its kind's measured queue time (contention for a shared pool) before it runs.
    return estimates.get(t.kind)![est] + (t.status === 'RUNNING' ? 0 : queueP50(t.kind) ?? 0);
  };
  const run = (pools: Record<PoolName, number>, est: 'plannedMin' | 'optimisticMin') =>
    schedule(tasks, 1, durationOf(est), { pools, poolOf: poolOfTask });
  const basePools = { ROUTINES: slots('ROUTINES'), FREE_LANE: slots('FREE_LANE') };
  const knownWorkUnknown = tasks.length > 0 && (unmeasured.length > 0 || capacityProblems.length > 0 || overrun.length > 0);
  let knownWork: { at: string | null; kind: FigureKind; source: string; scope: string; uncertainty: { optimisticMin: Figure; plannedMin: Figure } | null; bottleneck: string | null; criticalPath: string[] };
  const ratio = (() => {
    const done = input.history.filter((h) => h.predicts === 'KNOWN_WORK' && h.forecastMin > 0);
    // Several horizons can be evaluated against one drain, but they still
    // represent one completed goal toward the calibration floor.
    const goals = new Set(done.map((h) => h.goalId)).size;
    return goals >= MIN_MEASURED_SAMPLES
      ? { value: median(done.map((h) => h.actualMin / h.forecastMin))!, n: done.length, goals }
      : null;
  })();
  if (tasks.length === 0) {
    knownWork = { at: null, kind: 'UNKNOWN', source: 'no schedulable work is listed now — this is not completion of the objective', scope: 'currently known schedulable work', uncertainty: null, bottleneck: external.length ? 'EXTERNAL' : null, criticalPath: [] };
  } else if (knownWorkUnknown) {
    knownWork = { at: null, kind: 'UNKNOWN', source: [...unmeasured.map((k) => `${k} duration unmeasured`), ...capacityProblems, ...overrun].join('; '), scope: 'currently known schedulable work', uncertainty: null, bottleneck: null, criticalPath: [] };
  } else {
    const planned = run(basePools, 'plannedMin');
    const optimistic = run(basePools, 'optimisticMin');
    const corrected = ratio ? planned.elapsedMin * ratio.value : planned.elapsedMin;
    const last = planned.tasks.filter((t) => t.onCriticalPath).pop();
    knownWork = {
      at: new Date(Date.parse(input.now) + corrected * 60_000).toISOString(),
      kind: 'FORECAST',
      source: `now + ${Math.round(corrected)} min: ${tasks.length} task(s) on pools ROUTINES=${basePools.ROUTINES}, FREE_LANE=${basePools.FREE_LANE}, dependencies kept, measured p80 × attempts + measured queue wait${ratio ? ` × ${round(ratio.value)} actual/forecast bias over ${ratio.n} earlier forecasts from ${ratio.goals} goals` : ''}`,
      scope: 'drain of the currently known schedulable work only — new findings, research or repairs it raises are not in it',
      uncertainty: { optimisticMin: forecast(optimistic.elapsedMin, 'min', 'p50 durations, no rework'), plannedMin: forecast(planned.elapsedMin, 'min', 'p80 × expected attempts') },
      bottleneck: last ? `${last.kind} on ${poolOfTask(tasks.find((t) => t.id === last.id)!)}` : null,
      criticalPath: planned.criticalPath,
    };
  }
  const outcomeDurations = input.outcomeDurations ?? [];
  const loopSoFar = (() => {
    const first = [...input.events.map((e) => e.at)].sort()[0];
    return first ? minutesBetween(first, input.now) : null;
  })();
  const outcome = input.readiness.satisfiesGoal
    ? { at: input.now, kind: 'MEASURED' as FigureKind, source: 'the published plan meets the objective now', scope: 'requested planning outcome' }
    : outcomeDurations.length >= MIN_MEASURED_SAMPLES && loopSoFar !== null
      ? (() => {
        const p50 = quantile(outcomeDurations, 0.5)!;
        const p80 = quantile(outcomeDurations, 0.8)!;
        const remaining = Math.max(0, p80 - loopSoFar);
        return { at: new Date(Date.parse(input.now) + remaining * 60_000).toISOString(), kind: 'FORECAST' as FigureKind, source: `historical base rate: ${outcomeDurations.length} goals reached a qualifying plan in p50 ${Math.round(p50)} / p80 ${Math.round(p80)} min; this loop has run ${Math.round(loopSoFar)} min${external.length ? `; and only once ${external.length} external wait(s) end` : ''}`, scope: 'requested planning outcome (base rate, not this goal’s schedule)' };
      })()
      : { at: null, kind: 'UNKNOWN' as FigureKind, source: `further research, review and repair are unbounded (each revision may raise new findings), and ${outcomeDurations.length} goal(s) have reached a qualifying plan with a recorded loop (need ${MIN_MEASURED_SAMPLES} for a base rate)${external.length ? `; ${external.length} external wait(s) open` : ''}`, scope: 'requested planning outcome' };
  if (!input.readiness.satisfiesGoal && outcomeDurations.length < MIN_MEASURED_SAMPLES) calibration.push(`record ${MIN_MEASURED_SAMPLES - outcomeDurations.length} more goal(s) reaching a qualifying plan to give the outcome a base rate`);
  return {
    requestedDeadline: requested,
    knownWork,
    outcome,
    externalWaits: external.map((a) => ({ key: a.key, kind: a.kind, state: a.state, resumeWhen: a.dependency?.resumeWhen ?? a.why })),
    conditionalInternal: external.length && knownWork.kind === 'FORECAST' ? `if every external wait ended now, the known internal work would drain by ${knownWork.at}` : null,
    constraints: {
      byPool: Object.fromEntries(neededPools.map((p) => [p, { resource: POOL_RESOURCE[p], kinds: [...new Set(tasks.filter((t) => poolOfTask(t) === p).map((t) => t.kind))] }])),
      sequential: tasks.filter((t) => (t.deps ?? []).length > 0).map((t) => `${t.kind} ${t.id} after ${t.deps!.length} item(s)`),
      external: external.map((a) => a.kind),
    },
    calibration,
    biasCorrection: ratio
      ? measured(ratio.value, 'ratio', `median actual ÷ forecast over ${ratio.n} earlier KNOWN_WORK forecasts from ${ratio.goals} goals`)
      : unknown('ratio', `fewer than ${MIN_MEASURED_SAMPLES} distinct goals with an observed KNOWN_WORK drain`),
    whatIf: resourceChanges(input, { tasks, run, basePools, caps, knownWork, unmeasured, capacityProblems }),
  };
}

/**
 * What a resource change would actually do. Each change names the resource it adds, removes or replaces; time saved
 * comes from the scheduler only where the change adds a measured slot of an independent pool (another Claude
 * session); a second GPU, more sequences on the same GPU, or another card or model has no measured scaling, so its
 * time saving is UNKNOWN with the calibration that would measure it. Incremental cost is the added resource's own
 * price; total cost is reported beside it and never mixed in.
 */
function resourceChanges(input: MeterInput, ctx: {
  tasks: PlanTask[];
  run: (pools: Record<PoolName, number>, est: 'plannedMin' | 'optimisticMin') => { elapsedMin: number };
  basePools: Record<PoolName, number>;
  caps: Record<PoolName, Capacity>;
  knownWork: { kind: FigureKind };
  unmeasured: string[];
  capacityProblems: string[];
}) {
  const plannedNow = ctx.knownWork.kind === 'FORECAST' ? ctx.run(ctx.basePools, 'plannedMin').elapsedMin : null;
  const rate = input.gpu?.usdPerHour ?? null;
  const freeLaneWork = ctx.tasks.some((t) => t.kind === 'RESEARCH' || t.kind === 'PLAN_VERIFY');
  const routineWork = ctx.tasks.some((t) => t.kind === 'PLAN_REVIEW' || t.kind === 'PLAN_CONTINUE');
  const withPools = (p: Record<PoolName, number>) => (plannedNow === null ? null : ctx.run(p, 'plannedMin').elapsedMin);
  const saved = (after: number | null, src: string): Figure => (after === null || plannedNow === null ? unknown('min', ctx.unmeasured.length || ctx.capacityProblems.length ? `known-work forecast unavailable: ${[...ctx.unmeasured.map((k) => `${k} unmeasured`), ...ctx.capacityProblems].join('; ')}` : 'no forecast to compare') : forecast(plannedNow - after, 'min', src));
  const current = `ROUTINES ${ctx.basePools.ROUTINES} slot(s), FREE_LANE ${ctx.basePools.FREE_LANE} slot(s), GPU ${input.gpu?.status ?? 'unread'}${rate !== null ? ` at $${rate}/h` : ''}`;
  const out = [
    {
      change: 'ADD_SESSION: one more subscription Claude session in ROUTINES',
      adds: 'one concurrent routine slot (subscription quota, no new invoice line)',
      current,
      affects: routineWork ? 'PLAN_REVIEW, PLAN_CONTINUE' : 'nothing open (no review or continuation work listed)',
      timeSavedMin: routineWork ? saved(withPools({ ...ctx.basePools, ROUTINES: ctx.basePools.ROUTINES + 1 }), 'scheduler with ROUTINES + 1 over the same tasks and dependencies') : derived(0, 'min', 'no routine work open'),
      incrementalCostUsd: unknown('USD', 'subscription quota is consumed, not billed per session; the invoice changes only if the plan changes'),
      totalCostNote: 'the subscription’s flat invoice is unchanged',
      calibration: null,
    },
    {
      change: 'REMOVE_SESSION: one fewer ROUTINES slot',
      adds: 'removes one concurrent routine slot',
      current,
      affects: routineWork ? 'PLAN_REVIEW, PLAN_CONTINUE' : 'nothing open',
      timeSavedMin: routineWork && ctx.basePools.ROUTINES > 1 ? saved(withPools({ ...ctx.basePools, ROUTINES: ctx.basePools.ROUTINES - 1 }), 'scheduler with ROUTINES − 1 (negative: time added)') : routineWork ? unknown('min', 'removing the only slot leaves zero capacity: the work cannot finish') : derived(0, 'min', 'no routine work open'),
      incrementalCostUsd: unknown('USD', 'subscription quota, not a per-session charge'),
      totalCostNote: 'the subscription’s flat invoice is unchanged',
      calibration: null,
    },
    {
      change: 'GPU_CONCURRENCY: more vLLM sequences on the same GPU',
      adds: 'no new resource: the same card serves more concurrent requests',
      current,
      affects: freeLaneWork ? 'RESEARCH, PLAN_VERIFY' : 'nothing open on the free lane',
      timeSavedMin: unknown('min', `throughput at higher concurrency is not measured${input.gpu?.jobsPerRunningHour != null ? ` (now ${input.gpu.jobsPerRunningHour} jobs per running hour at target ${input.gpu.concurrencyTarget ?? 'unknown'})` : ''}; the lane is also bounded by the database pool (§86, §121)`),
      incrementalCostUsd: derived(0, 'USD', 'same card, same hourly rate'),
      totalCostNote: rate !== null ? `the card still costs $${rate}/h while running` : 'the card’s rate is not read',
      calibration: 'run the lane one window at target +1 and compare accepted jobs per running hour',
    },
    {
      change: 'ADD_GPU: a second card',
      adds: 'one more GPU at its own hourly rate',
      current,
      affects: freeLaneWork ? 'RESEARCH, PLAN_VERIFY' : 'nothing open on the free lane',
      timeSavedMin: unknown('min', 'a second card’s effect is not measured, and the measured bound on the lane is the database pool, not the GPU (§121)'),
      incrementalCostUsd: rate !== null && plannedNow !== null ? forecast(rate * (plannedNow / 60), 'USD', `the added card at the current card’s measured $${rate}/h over the forecast ${Math.round(plannedNow)} min (a second card is also an authorization the owner grants)`) : unknown('USD', rate === null ? 'no measured GPU rate' : 'no known-work forecast to price over'),
      totalCostNote: 'total = current card + added card; only the added card is incremental',
      calibration: 'measure whether the GPU or the database pool bounds accepted research jobs (GPU CAPACITY reading) before a second card is weighed',
    },
    {
      change: 'CHANGE_GPU_OR_MODEL: a different card or recipe',
      adds: 'replaces the current card',
      current,
      affects: freeLaneWork ? 'RESEARCH, PLAN_VERIFY' : 'nothing open on the free lane',
      timeSavedMin: unknown('min', input.gpuBenchmark ? `latest bench ${input.gpuBenchmark.recipe}: ${input.gpuBenchmark.outcome} (${input.gpuBenchmark.ref})` : 'no benchmark of an alternative recipe on record'),
      incrementalCostUsd: unknown('USD', 'the replacement’s rate less the current rate, once the replacement is benched and serves'),
      totalCostNote: input.gpuBenchmark?.costUsd != null ? `the last bench itself cost $${input.gpuBenchmark.costUsd}` : '',
      calibration: 'a bench that reaches READY and scores the seven Brain tasks (cheap-lane runpod-bench)',
    },
    {
      change: 'CPU_ONLY: more CPU for deterministic tools',
      adds: 'CPU capacity',
      current,
      affects: 'no listed planning work runs on CPU tools alone (checks and forecasts run inside submit/continue)',
      timeSavedMin: derived(0, 'min', 'no remaining task is CPU-bound in the listed work'),
      incrementalCostUsd: unknown('USD', 'no CPU price on record'),
      totalCostNote: '',
      calibration: null,
    },
  ];
  return out;
}

// ------------------------------------------------------------------------------------------- readiness
//
// "When will Brain be ready to produce good, actionable plans that satisfy my requirements?" has two answers that are
// kept apart (docs/COMPLETION-SPEC.md):
//  - the PLANNER: the owner's structural standard (owner correction 2026-12-01, INT-PLANNER-READINESS v2, §128) — the
//    complete end-to-end rubric run on unfamiliar and hidden cases with no known critical structural defect left. No
//    numerical threshold: "accuracy ≥ 0.90" was a model's reading (COMPLETION-SPEC v1) and is superseded; benchmark
//    figures are reported as evidence beside the structural status, never compared to a number.
//  - the CURRENT PLAN for this goal: §2/§3b's owner-usable plan under the goal's recorded contract — an opening whose
//    every chain link but CONVERSION (which only selling measures) is established, a revision selecting it that checks
//    clean against the contract's limits and passes independent review, resting on no estimate counted as evidence
//    (invariant 39). The 90% financial-reach verdict is NOT a criterion (§1), and nothing here invents a target,
//    budget, probability or deadline the contract does not state.
// The forecast traces the strongest candidates' decision-critical research only — never every question on every
// opening — with measured research durations, the measured re-ask rule, measured revision/review lags and the measured
// answer rate. An input that is not measured leaves the date UNKNOWN with the dependency and the next checkpoint named.

export interface ReadinessQuestion {
  opportunityId: string;
  field: string;
  /** The continuation action's state: IN_PROGRESS, WAITING, EXHAUSTED, BLOCKED… */
  state: string;
  /** Which asking this is (1..maxAskings). */
  asking: number;
}

export interface ReadinessInput {
  now: string;
  contract: {
    targetCents: number | null;
    /** True when the contract explains its target as a stand-in the owner did not set. */
    targetIsStandIn: boolean;
    requiredProbability: number | null;
    windowDays: number | null;
    totalSpendCapCents: number | null;
    preProofSpendCapCents: number | null;
    ownerPhysicalWork: string | null;
    exclusions: readonly string[];
  } | null;
  current: {
    revisionId: string;
    stance: string;
    opportunityIds: readonly string[];
    /** Chain links the revision itself leaves missing on its selected openings. */
    revisionMissing: readonly string[];
    /** Quantities the revision states as ESTIMATE (not evidenced). */
    estimates: readonly string[];
  } | null;
  /** Problems on the current revision's latest check; null when it has none. */
  checkProblems: number | null;
  /** The latest independent review verdict on the current revision; null when none. */
  review: string | null;
  /** Openings Brain's planner judged, with the links it found missing; `excluded` is the revision's recorded reason. */
  openings: readonly { opportunityId: string; title: string; missing: readonly string[]; excluded: string | null }[];
  questions: readonly ReadinessQuestion[];
  research: {
    /** open → resolved minutes of this goal's answered questions. */
    resolvedMin: readonly number[];
    answered: number;
    exhausted: number;
    reaskHours: number;
    maxAskings: number;
  };
  cycle: {
    /** revision created → its independent review recorded, minutes. */
    revisionToReviewMin: readonly number[];
    /** accepted research evidence → the next revision, minutes. */
    evidenceToRevisionMin: readonly number[];
  };
  planner: {
    /**
     * The latest recorded planningReliability result. The evaluator records one result over public and hidden cases
     * together; `hiddenEvaluated` is how many of its cases are stored hidden cases.
     */
    result: { passed: number; cases: number; critical: number; sha: string; ranAt: string; hiddenEvaluated: number; heldOut: number | null; failures: Record<string, number>; endToEnd?: boolean } | null;
    /** Hidden cases stored for the suite. */
    hiddenCases: number;
    /** The governing owner intent this readiness answers (§128). */
    intent?: { intentId: string; version: number; digest: string } | null;
    /** Open structural failure classes: failure-memory mechanisms and the rubric's failing classes (`rubric:<CLASS>`). */
    knownFailures?: { mechanismId: string; title: string; open: number; critical: boolean }[];
    repairsInProgress?: { ref: string; mechanismId: string | null; since: string }[];
    /** Measured detection → verified-repair durations, minutes (`repairCycleSamples`). */
    repairCycleMin?: number[];
  };
  /** Field → the chain link its answer establishes, where known. */
  linkOfField: (field: string) => string | null;
  /** This goal's artifacts bound to a superseded owner-intent version (§128): each keeps the plan from being ready. */
  intentStale?: string[];
  /**
   * Per selected opening, the card facts a source or a person established (never Brain's own RECOMMENDATION). A link
   * the revision still estimates while its card holds such a fact is not a research gap: research skips an established
   * field, so asking is never scheduled; the next step is a revision that cites the fact or states why it does not apply.
   */
  established?: readonly { opportunityId: string; field: string; value: string }[];
}

export interface ReadinessCandidate {
  opportunityId: string;
  title: string;
  selected: boolean;
  /** Chain links still missing beyond CONVERSION. */
  missing: string[];
  decisive: ReadinessQuestion[];
  /** Missing links no open question asks for: research is not scheduled for them. */
  unasked: string[];
  /** Links the revision estimates although the card already holds an established fact for them: a revision cites it next. */
  toAdopt: { link: string; field: string; value: string }[];
  /** What the candidate rests on that no criterion judges, stated so it is not hidden. */
  notes: string[];
  p50Min: number | null;
  p90Min: number | null;
  /** Measured chance every decisive question is answered (answers received, not the links established). */
  answeredChance: number | null;
}

const p = (xs: readonly number[], q: number) => quantile(xs, q);

/** Readiness of the planner and of this goal's plan, against the recorded criteria only. Pure. */
export function planReadiness(input: ReadinessInput) {
  const criteria = [
    { id: 'PLANNER_STRUCTURAL', text: 'the planner produces structurally sound, executable, defensible plans: the complete end-to-end rubric ran on unfamiliar and hidden cases and no known critical structural defect remains (no numerical threshold)', source: 'owner_intents INT-PLANNER-READINESS v2 (owner correction, 2026-12-01)' },
    { id: 'USABLE_CHAIN', text: 'an opening with every chain link established except CONVERSION (only selling measures it)', source: 'docs/COMPLETION-SPEC.md §3b (DERIVED from the owner\'s structural standard: missing transaction links)' },
    { id: 'NO_ESTIMATE_AS_EVIDENCE', text: 'the plan rests on no estimate counted as evidence', source: 'docs/COMPLETION-SPEC.md §2; invariant 39' },
    { id: 'WITHIN_CONTRACT', text: input.contract
      ? `inside the recorded contract: total spend ≤ ${money(input.contract.totalSpendCapCents)}, before proof ≤ ${money(input.contract.preProofSpendCapCents)}, owner physical work ${input.contract.ownerPhysicalWork ?? 'unstated'}${input.contract.exclusions.length ? `, excluding ${input.contract.exclusions.join(', ')}` : ''}; no revenue target${input.contract.targetIsStandIn ? ` (the ${money(input.contract.targetCents)} stand-in is the planner's, not the owner's)` : ''}, no probability threshold${input.contract.requiredProbability !== null ? ` (contract states ${input.contract.requiredProbability})` : ''}, no window${input.contract.windowDays !== null ? ` (contract states ${input.contract.windowDays} days)` : ''}`
      : 'no contract recorded', source: 'the goal contract (brain_planning_contract)' },
    { id: 'CHECKED_AND_REVIEWED', text: 'the revision selecting it checks clean and passes independent review', source: 'planning cycle (sessionPlanning: check, review)' },
    { id: 'NOT_A_CRITERION', text: 'the 90% financial-reach verdict, a benchmark accuracy, deployment, queue clearance, research completion and a reviewer\'s approval are not criteria', source: 'owner_intents INT-PLANNER-READINESS v2' },
  ];

  // --- the planner: the owner's structural standard. The benchmark result is evidence; no number is a threshold.
  const res = input.planner.result;
  const structural = intentStructuralReadiness({
    now: input.now,
    intent: input.planner.intent ?? null,
    knownFailures: input.planner.knownFailures ?? [],
    repairsInProgress: input.planner.repairsInProgress ?? [],
    repairCycleMin: input.planner.repairCycleMin ?? [],
    rubric: { ranEndToEnd: !!res?.endToEnd, unfamiliarCases: res?.heldOut !== null && res?.heldOut !== undefined ? 1 : 0, hiddenCases: res?.hiddenEvaluated ?? 0, result: res ? { passed: res.passed, cases: res.cases, critical: res.critical, sha: res.sha, ranAt: res.ranAt, failures: res.failures } : null },
  });
  const planner = (() => {
    const failing = res ? Object.entries(res.failures).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(', ') : '';
    const measured = res
      ? `benchmark evidence (not a threshold): ${res.passed}/${res.cases} passed${res.heldOut !== null ? `, held-out ${res.heldOut.toFixed(2)}` : ''}, ${res.critical} critical, ${res.hiddenEvaluated} hidden (sha ${res.sha.slice(0, 7)}, ${res.ranAt})${failing ? `; failing: ${failing}` : ''}; ${structural.criticalDefectsRemaining} known critical structural defect class(es) open`
      : 'no planningReliability result recorded';
    const status = !res ? ('UNKNOWN' as const) : structural.status;
    const dependency = status === 'STRUCTURALLY_SOUND_ON_KNOWN_CASES' ? null
      : !res ? 'an Evolution eval run (it writes evolution_results) with the end-to-end rubric'
      : !structural.hiddenTested ? (input.planner.hiddenCases === 0 ? 'hidden cases authored independently of the planner (brain_operator_add_hidden_case)' : 'an Evolution eval over the stored hidden cases')
      : `repairs clearing ${structural.criticalDefectsRemaining} known critical structural defect class(es): ${structural.currentKnownFailures.filter((f) => f.critical).map((f) => f.mechanismId).slice(0, 6).join(', ')}`;
    const checkpoint = structural.forecast.kind === 'FORECAST' ? `known structural failures cleared between ${structural.forecast.earliest} and ${structural.forecast.latest}` : structural.forecast.calibration ?? (status === 'STRUCTURALLY_SOUND_ON_KNOWN_CASES' ? null : 'the next Evolution eval after a planner repair');
    return { status, measured, dependency, checkpoint, structural };
  })();

  // --- the current plan
  const nonConversion = (links: readonly string[]) => links.filter((l) => l !== 'CONVERSION');
  const cur = input.current;
  const unmet: string[] = [];
  if (!cur) unmet.push('no revision');
  else {
    if (nonConversion(cur.revisionMissing).length) unmet.push(`USABLE_CHAIN: the revision leaves ${nonConversion(cur.revisionMissing).join(', ')} missing`);
    const brainMissing = cur.opportunityIds.flatMap((id) => nonConversion(input.openings.find((o) => o.opportunityId === id)?.missing ?? []));
    if (brainMissing.length) unmet.push(`USABLE_CHAIN: Brain's planner finds ${[...new Set(brainMissing)].join(', ')} missing on the selected opening`);
    // A conversion figure is what the plan's own test measures (§3b); every other estimate is an assumption as evidence.
    // Only an estimate standing in for a chain fact (price, cost, volume, settlement) is an assumption counted as
    // evidence (§2, UNCERTAINTY_AS_FAVOURABLE); an operational figure no link names is reported, not a criterion.
    const assumed = cur.estimates.filter((e) => { const l = estimateLink(e); return l !== null && l !== 'CONVERSION'; });
    if (assumed.length) unmet.push(`NO_ESTIMATE_AS_EVIDENCE: rests on ${assumed.join(', ')} (ESTIMATE)`);
    if (input.checkProblems === null) unmet.push('CHECKED_AND_REVIEWED: not checked');
    else if (input.checkProblems > 0) unmet.push(`CHECKED_AND_REVIEWED: ${input.checkProblems} check problem(s)`);
    if (input.review !== 'PASS') unmet.push(`CHECKED_AND_REVIEWED: independent review ${input.review ?? 'not yet recorded'}`);
    for (const s of input.intentStale ?? []) unmet.push(`INTENT_CURRENT: ${s}`);
  }
  const ready = !!cur && unmet.length === 0;

  // --- candidates: the selected openings, and Brain's openings with the fewest links missing beyond CONVERSION
  const resolveP50 = p(input.research.resolvedMin, 0.5);
  const resolveP90 = p(input.research.resolvedMin, 0.9);
  const revP50 = p(input.cycle.evidenceToRevisionMin, 0.5);
  const revP90 = p(input.cycle.evidenceToRevisionMin, 0.9);
  const reviewP50 = p(input.cycle.revisionToReviewMin, 0.5);
  const reviewP90 = p(input.cycle.revisionToReviewMin, 0.9);
  const ending = input.research.answered + input.research.exhausted;
  const answerRate = ending >= MIN_MEASURED_SAMPLES ? input.research.answered / ending : null;
  const reaskMin = input.research.reaskHours * 60;
  const selected = new Set(cur?.opportunityIds ?? []);
  const pool = input.openings.filter((o) => selected.has(o.opportunityId) || !o.excluded);
  const ranked = [...pool].sort((a, b) => (selected.has(b.opportunityId) ? 1 : 0) - (selected.has(a.opportunityId) ? 1 : 0) || nonConversion(a.missing).length - nonConversion(b.missing).length);
  const fewest = Math.min(...ranked.filter((o) => !selected.has(o.opportunityId)).map((o) => nonConversion(o.missing).length), Infinity);
  const strongest = ranked.filter((o) => selected.has(o.opportunityId) || nonConversion(o.missing).length <= fewest + 1).slice(0, 6);
  // An estimate the selected plan rests on is an open link on that opening when its name says which; otherwise it is
  // a measurement nobody has scheduled, and it is named rather than assumed away.
  const estimateLinks = (cur?.estimates ?? []).map((name) => ({ name, link: estimateLink(name) }));
  const candidates: ReadinessCandidate[] = strongest.map((o) => {
    const rests = selected.has(o.opportunityId) ? estimateLinks : [];
    const missing = [...new Set([...nonConversion(o.missing), ...rests.flatMap((e) => (e.link && e.link !== 'CONVERSION' ? [e.link] : []))])];
    const notes = rests.filter((e) => e.link === null).map((e) => `rests on the estimate ${e.name}, which no chain link names (reported, not a criterion)`);
    const own = input.questions.filter((q) => q.opportunityId === o.opportunityId && q.state !== 'EXHAUSTED');
    const decisive = own.filter((q) => { const l = input.linkOfField(q.field); return l === null ? missing.length > 0 : missing.includes(l); });
    const asked = new Set(decisive.map((q) => input.linkOfField(q.field)).filter((l): l is string => !!l));
    // A link only the revision's estimate leaves open, whose card already holds an established fact: adopted by revision.
    const estimatedOnly = new Set(rests.flatMap((e) => (e.link && e.link !== 'CONVERSION' && !nonConversion(o.missing).includes(e.link) ? [e.link] : [])));
    const toAdopt = (input.established ?? []).filter((f) => f.opportunityId === o.opportunityId).flatMap((f) => {
      const link = input.linkOfField(f.field);
      return link && estimatedOnly.has(link) && !asked.has(link) ? [{ link, field: f.field, value: f.value }] : [];
    }).filter((one, i, all) => all.findIndex((x) => x.link === one.link) === i);
    for (const a of toAdopt) notes.push(`the card establishes ${a.field} (${a.value.slice(0, 80)}) for ${a.link}; the revision still estimates it — the next revision cites it or states why it does not apply`);
    // A question whose field names no link is kept as possibly relevant, but never assumed to ask for a missing link.
    const unasked = missing.filter((l) => !asked.has(l) && !toAdopt.some((a) => a.link === l));
    const waits = (q: ReadinessQuestion) => (q.state === 'WAITING' ? reaskMin : 0);
    const research = (quant: number | null) => (decisive.length === 0 ? 0 : quant === null ? null : Math.max(...decisive.map((q) => waits(q) + quant)));
    const cycle = (rev: number | null, review: number | null) => (rev === null || review === null ? null : (decisive.length || toAdopt.length ? rev : 0) + review);
    const sum = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
    const known = unasked.length === 0;
    return {
      opportunityId: o.opportunityId,
      title: o.title,
      selected: selected.has(o.opportunityId),
      missing,
      decisive,
      unasked,
      toAdopt,
      notes,
      p50Min: known ? sum(research(resolveP50), cycle(revP50, reviewP50)) : null,
      p90Min: known ? sum(research(resolveP90), cycle(revP90, reviewP90)) : null,
      answeredChance: decisive.length === 0 ? 1 : answerRate === null ? null : Math.pow(answerRate, decisive.length),
    };
  });

  // --- the forecast for the current plan
  const at = (min: number) => new Date(Date.parse(input.now) + min * 60_000).toISOString();
  const forecastable = candidates.filter((c) => c.p50Min !== null && c.p90Min !== null && c.answeredChance !== null && !(c.selected && ready));
  const best = [...forecastable].sort((a, b) => b.answeredChance! - a.answeredChance! || a.p50Min! - b.p50Min!)[0] ?? null;
  const anyChance = forecastable.length ? 1 - forecastable.reduce((acc, c) => acc * (1 - c.answeredChance!), 1) : null;
  const missingInputs = [
    ...(input.research.resolvedMin.length < MIN_MEASURED_SAMPLES ? [`research answer durations (have ${input.research.resolvedMin.length})`] : []),
    ...(answerRate === null ? [`research answer rate (${ending} question(s) ended)`] : []),
    ...(input.cycle.revisionToReviewMin.length < MIN_MEASURED_SAMPLES ? [`revision → review durations (have ${input.cycle.revisionToReviewMin.length})`] : []),
    ...(input.cycle.evidenceToRevisionMin.length < MIN_MEASURED_SAMPLES ? [`evidence → revision durations (have ${input.cycle.evidenceToRevisionMin.length})`] : []),
  ];
  const currentPlan = ready
    ? { status: 'READY' as const, at: input.now, earliest: input.now, latest: input.now, kind: 'MEASURED' as FigureKind, confidence: null, basis: `revision ${cur!.revisionId} meets every recorded criterion`, dependency: null, checkpoint: null }
    : best && missingInputs.length === 0
      ? {
          status: 'NOT_READY' as const,
          at: at(best.p50Min!),
          earliest: at(best.p50Min!),
          latest: at(best.p90Min!),
          kind: 'FORECAST' as FigureKind,
          confidence: best.answeredChance,
          basis:
            `${best.selected ? 'the selected opening' : 'candidate'} ${best.opportunityId} (${best.title.slice(0, 80)}): ${best.missing.length ? `${best.missing.join(', ')} missing beyond CONVERSION, ${best.decisive.length} decisive question(s)${best.toAdopt.length ? `, ${best.toAdopt.map((a) => a.link).join(', ')} established on the card and awaiting a revision that cites it` : ''}` : 'chain complete but for CONVERSION'}` +
            `; research open→resolved p50 ${resolveP50 === null ? '?' : Math.round(resolveP50)} / p90 ${resolveP90 === null ? '?' : Math.round(resolveP90)} min over ${input.research.resolvedMin.length}, re-ask after ${input.research.reaskHours} h, answer rate ${answerRate === null ? '?' : answerRate.toFixed(2)} over ${ending}` +
            `; evidence → revision p50 ${Math.round(revP50 ?? 0)} / p90 ${Math.round(revP90 ?? 0)} min, revision → review p50 ${Math.round(reviewP50 ?? 0)} / p90 ${Math.round(reviewP90 ?? 0)} min` +
            `; confidence is the measured chance every decisive question gets an answer, not that the answer establishes the link${anyChance !== null && forecastable.length > 1 ? `; at least one of ${forecastable.length} candidates answered: ${anyChance.toFixed(2)} (independence assumed)` : ''}`,
          dependency: null,
          checkpoint: best.decisive.length ? `the decisive questions on ${best.opportunityId} return (earliest ${at(best.p50Min!)})` : `a revision citing the established ${best.toAdopt.map((a) => a.field).join(', ')} on ${best.opportunityId} is checked and reviewed (earliest ${at(best.p50Min!)})`,
        }
      : {
          status: 'NOT_READY' as const,
          at: null,
          earliest: null,
          latest: null,
          kind: 'UNKNOWN' as FigureKind,
          confidence: null,
          basis: missingInputs.length ? `not measured: ${missingInputs.join('; ')}` : 'no candidate opening has its decisive research scheduled',
          dependency: missingInputs.length
            ? missingInputs.join('; ')
            : candidates.filter((c) => c.unasked.length).map((c) => `${c.opportunityId}: no question asks for ${c.unasked.join(', ')}`).join('; ') || 'no candidate opening',
          checkpoint: missingInputs.length ? 'the measurement above is recorded on this goal' : 'research is scheduled for each unasked link',
        };

  return { criteria, planner, currentPlan: { revisionId: cur?.revisionId ?? null, unmet, forecast: currentPlan }, candidates };
}

/** The chain link a revision's quantity name establishes, when its name says so; null otherwise. Pure. */
export function estimateLink(name: string): string | null {
  const n = name.toLowerCase();
  if (/price|revenue|fee(?!s? ?rate)/.test(n)) return 'OFFER_AND_PRICE';
  if (/cost|capital|spend/.test(n)) return 'ECONOMICS';
  if (/volume|homes|households|buyers?count|market/.test(n)) return 'MARKET_VOLUME';
  if (/conversion|close|reply|request|response/.test(n)) return 'CONVERSION';
  if (/payout|settle|days?tocash/.test(n)) return 'SETTLES_IN_TIME';
  return null;
}

function money(cents: number | null): string {
  return cents === null ? 'unstated' : `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

// ------------------------------------------------------------------------------------ structural readiness
//
// The planning system's governing objective (owner, 2026-12-01, objectives/programs/planning-system/release-02.md):
// readiness is structural soundness of the plans Brain produces for unfamiliar objectives — judged case by case by the
// complete rubric (the verdict level AND the end-to-end execution level of docs/COMPLETION-SPEC.md §3/§3a), with no
// percentage finish line. A case is structurally sound only when it passes both; every remaining failure is a known
// structural defect, grouped by its mechanism. The forecast is measured from Brain's own recorded evaluation history:
// how often a repair lands, how many failing cases each fixes, and how often a case regresses.

export const PLANNING_GOAL =
  'Brain must reliably produce structurally sound, executable and defensible plans for unfamiliar objectives without requiring the owner to discover and repair obvious reasoning failures. Brain must preserve the exact objective, research important unknowns, compare meaningful strategies and combinations, expose assumptions, reconcile the economics and execution chain, assign delivery to available capabilities, review and improve the plan, correct defects and continue until no known critical structural defect remains.';
export const PLANNING_GOAL_SOURCE = 'owner correction 2026-12-01T07:10:36Z, objectives/programs/planning-system/release-02.md';

/** Records kept as history that may not govern the planning-system objective (release-02, IMMEDIATE CORRECTION 2). */
export const SUPERSEDED_READINESS = [
  'universal planner accuracy ≥ 0.90',
  'the postcard plan’s readiness date',
  'financial-goal probability',
  'deployment and queue-clearance forecasts',
  'Stripe or buyer-contact authorization',
  'any completion claim derived from those',
] as const;

export interface StructuralCase {
  id: string;
  hidden: boolean;
  heldOut?: boolean;
  /** Verdict-level failure classes. */
  failures: readonly string[];
  /** End-to-end level: pass and its classes (VERDICT_INCORRECT when the verdict failed). */
  e2e: { pass: boolean; failures: readonly string[] };
}

export interface StructuralResult {
  sha: string;
  ranAt: string;
  cases: readonly StructuralCase[];
}

export interface StructuralInput {
  now: string;
  /** Recorded planningReliability results, any order. */
  history: readonly StructuralResult[];
  /** Repairs in the improvement pipeline for this suite (evolution experiments): id, what it repairs, state. */
  repairs: readonly { id: string; deficiency: string; state: string; createdAt: string }[];
  /** Critical classes (a plan that would be executed wrongly). */
  critical: ReadonlySet<string>;
}

/** The structural failure classes of one case: its end-to-end classes, with the verdict classes behind VERDICT_INCORRECT. */
export function structuralClasses(c: StructuralCase): string[] {
  if (c.e2e.pass) return [];
  const e2e = c.e2e.failures.filter((f) => f !== 'VERDICT_INCORRECT');
  return [...new Set([...c.failures, ...e2e, ...(c.e2e.failures.length === 0 ? ['UNCLASSIFIED'] : [])])];
}

/** Readiness of the planner against the structural standard, with its measured repair throughput. Pure. */
export function structuralReadiness(input: StructuralInput) {
  const history = [...input.history].sort((a, b) => a.ranAt.localeCompare(b.ranAt));
  const latest = history.at(-1) ?? null;
  const failing = (latest?.cases ?? []).filter((c) => !c.e2e.pass);
  const byMechanism = new Map<string, string[]>();
  for (const c of failing) for (const k of structuralClasses(c)) byMechanism.set(k, [...(byMechanism.get(k) ?? []), c.id]);
  const mechanisms = [...byMechanism.entries()]
    .map(([mechanism, cases]) => ({ mechanism, critical: input.critical.has(mechanism), cases }))
    .sort((a, b) => Number(b.critical) - Number(a.critical) || b.cases.length - a.cases.length);
  const criticalCases = failing.filter((c) => structuralClasses(c).some((k) => input.critical.has(k))).length;

  // --- throughput, from consecutive recorded results: a case that failed and now passes was repaired; one that
  // passed and now fails regressed. Cases new to the set are neither.
  const events: { at: string; fixed: number; regressed: number; sinceMin: number }[] = [];
  let lastFixAt: string | null = history[0]?.ranAt ?? null;
  for (let i = 1; i < history.length; i++) {
    const before = new Map(history[i - 1]!.cases.map((c) => [c.id, c.e2e.pass] as const));
    let fixed = 0;
    let regressed = 0;
    for (const c of history[i]!.cases) {
      const was = before.get(c.id);
      if (was === false && c.e2e.pass) fixed += 1;
      if (was === true && !c.e2e.pass) regressed += 1;
    }
    if (fixed > 0 || regressed > 0) {
      events.push({ at: history[i]!.ranAt, fixed, regressed, sinceMin: lastFixAt ? minutesBetween(lastFixAt, history[i]!.ranAt) : 0 });
      if (fixed > 0) lastFixAt = history[i]!.ranAt;
    }
  }
  const fixes = events.filter((e) => e.fixed > 0);
  const intervals = fixes.map((e) => e.sinceMin).filter((m) => m > 0);
  const fixedPerRepair = fixes.length ? fixes.reduce((s, e) => s + e.fixed, 0) / fixes.length : null;
  const totalFixed = events.reduce((s, e) => s + e.fixed, 0);
  const totalRegressed = events.reduce((s, e) => s + e.regressed, 0);
  const regressionShare = totalFixed + totalRegressed > 0 ? totalRegressed / (totalFixed + totalRegressed) : null;
  const evalGapMin = history.slice(1).map((r, i) => minutesBetween(history[i]!.ranAt, r.ranAt));

  const remaining = failing.length;
  const at = (min: number) => new Date(Date.parse(input.now) + min * 60_000).toISOString();
  const enough = fixes.length >= MIN_MEASURED_SAMPLES && fixedPerRepair !== null && fixedPerRepair > 0 && regressionShare !== null && regressionShare < 1;
  const forecast = !latest
    ? { status: 'UNKNOWN' as const, earliest: null, expected: null, conservative: null, kind: 'UNKNOWN' as FigureKind, basis: 'no planningReliability result recorded', dependency: 'an Evolution eval', checkpoint: 'the next Evolution eval' }
    : remaining === 0
      ? { status: 'READY' as const, earliest: latest.ranAt, expected: latest.ranAt, conservative: latest.ranAt, kind: 'MEASURED' as FigureKind, basis: `every one of ${latest.cases.length} evaluated case(s) passes the complete structural rubric (sha ${latest.sha.slice(0, 7)})`, dependency: null, checkpoint: 'the next Evolution eval keeps it so (fresh unfamiliar cases included)' }
      : enough
        ? (() => {
            const net = 1 - regressionShare!;
            const repairsNeeded = remaining / fixedPerRepair!;
            const best = Math.max(...fixes.map((e) => e.fixed));
            const p25 = quantile(intervals, 0.25) ?? 0;
            const p50 = quantile(intervals, 0.5) ?? 0;
            const p90 = quantile(intervals, 0.9) ?? p50;
            return {
              status: 'NOT_READY' as const,
              earliest: at(Math.ceil(remaining / best) * p25),
              expected: at((repairsNeeded / net) * p50),
              conservative: at((repairsNeeded / net) * p90),
              kind: 'FORECAST' as FigureKind,
              basis:
                `${remaining} structurally failing case(s) across ${mechanisms.length} mechanism(s); measured over ${history.length} recorded result(s): ${fixes.length} repair(s) landed, ` +
                `${fixedPerRepair!.toFixed(1)} case(s) fixed per repair (best ${best}), interval between repairs p25 ${Math.round(p25)} / p50 ${Math.round(p50)} / p90 ${Math.round(p90)} min (n ${intervals.length}), ` +
                `regression share ${(regressionShare! * 100).toFixed(0)}% (${totalRegressed} regressed against ${totalFixed} fixed); evaluation every ${Math.round(quantile(evalGapMin, 0.5) ?? 0)} min (p50). ` +
                'Assumes repairs keep landing at the measured rate against these mechanisms; new cases that expose new mechanisms move it later.',
              dependency: null,
              checkpoint: 'the next recorded Evolution eval (each one updates this)',
            };
          })()
        : {
            status: 'NOT_READY' as const,
            earliest: null,
            expected: null,
            conservative: null,
            kind: 'UNKNOWN' as FigureKind,
            basis: `${remaining} structurally failing case(s); repair throughput not yet measured: ${fixes.length} repair(s) in ${history.length} recorded result(s) (need ${MIN_MEASURED_SAMPLES})`,
            dependency: 'focused repair-and-evaluation cycles that land and are recorded (each recorded eval is one sample)',
            checkpoint: 'the next recorded Evolution eval after a repair',
          };

  return {
    goal: { text: PLANNING_GOAL, source: PLANNING_GOAL_SOURCE },
    superseded: SUPERSEDED_READINESS,
    baseline: latest
      ? {
          sha: latest.sha,
          ranAt: latest.ranAt,
          cases: latest.cases.length,
          sound: latest.cases.length - remaining,
          failing: failing.map((c) => ({ id: c.id, hidden: c.hidden, classes: structuralClasses(c) })),
          criticalCases,
          unfamiliar: { cases: latest.cases.filter((c) => c.hidden || c.heldOut).length, failing: failing.filter((c) => c.hidden || c.heldOut).length },
        }
      : null,
    mechanisms,
    repairs: input.repairs,
    throughput: { results: history.length, repairs: fixes.length, fixedPerRepair, regressionShare, intervalsMin: intervals, events: events.slice(-10) },
    forecast,
  };
}

// ------------------------------------------------------------------------------------------ research handoff
//
// Planning-system release 03 (owner, 2026-12-01): the Agent Toolkit Team answers the evidence gaps that can change a
// plan, through the existing research owners. This is the planning report's view of that handoff — what links are
// missing, the research each one has, what came back with which provenance, and how long each stage took. It reads and
// judges nothing: the evidence gate decided acceptance, and the planning cycle decides what a finding changes.

export type HandoffTaskState = 'WAITING' | 'RUNNING' | 'ANSWERED' | 'REJECTED' | 'EXHAUSTED' | 'FAILED';

export interface HandoffQuestion {
  needId: string;
  opportunityId: string;
  field: string;
  link: string | null;
  question: string | null;
  task: HandoffTaskState;
  asking: number;
  createdAt: string;
  resolvedAt: string | null;
}

export interface HandoffClaim {
  id: string;
  needId: string;
  url: string | null;
  snapshot: { id: string; retrievedAt: string; superseded: boolean; versions: number; servedCount: number } | null;
  passage: string | null;
  locator: string | null;
  sourceDate: string | null;
  scope: { population: string | null; geography: string | null; timeframe: string | null; definition: string | null };
  figures: readonly { value: number; unit: string; per: string | null; raw: string }[];
  accepted: boolean;
  rejectionReason: string | null;
  contradiction: string | null;
  retrieval: string | null;
  validUntil: string | null;
  invalidatedBy: string | null;
  createdAt: string;
}

export interface HandoffInput {
  now: string;
  goalId: string;
  revisions: readonly { revisionId: string; createdAt: string; opportunityIds: readonly string[]; chain: readonly { opportunityId: string; missing: readonly string[] }[] }[];
  /** Links the current revision still lacks on its selected openings, beyond CONVERSION (the readiness reading's). */
  linksMissing: readonly { opportunityId: string; links: readonly string[] }[];
  questions: readonly HandoffQuestion[];
  claims: readonly HandoffClaim[];
  reads: { network: number; saved: number; unreadable: number };
  /** Divergent figures among one question's accepted claims (`compareFigures`), never averaged. */
  conflicts: readonly { needId: string; unit: string; low: number; high: number; urls: readonly string[] }[];
}

/** The research handoff as the planning report shows it. Pure. */
export function researchHandoff(input: HandoffInput) {
  const revisions = [...input.revisions].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const current = revisions.at(-1) ?? null;
  const states: HandoffTaskState[] = ['WAITING', 'RUNNING', 'ANSWERED', 'REJECTED', 'EXHAUSTED', 'FAILED'];
  const byLink = new Map<string, Record<HandoffTaskState, number> & { total: number }>();
  for (const q of input.questions) {
    const key = q.link ?? `OTHER:${q.field}`;
    const row = byLink.get(key) ?? { total: 0, WAITING: 0, RUNNING: 0, ANSWERED: 0, REJECTED: 0, EXHAUSTED: 0, FAILED: 0 };
    row.total += 1;
    row[q.task] += 1;
    byLink.set(key, row);
  }
  const questionOf = new Map(input.questions.map((q) => [q.needId, q] as const));
  // Each finding: the claim with everything the plan needs to know about where it came from, and which revision read it.
  const findings = input.claims.map((c) => {
    const q = questionOf.get(c.needId) ?? null;
    const arrived = q?.resolvedAt ?? c.createdAt;
    const consumedBy = c.accepted ? (revisions.find((r) => r.createdAt > arrived) ?? null) : null;
    const stillMissing = q?.link && current ? current.chain.some((x) => x.opportunityId === q.opportunityId && x.missing.includes(q.link!)) : null;
    const sourceChanged = !!c.snapshot?.superseded;
    return {
      claimId: c.id,
      goalId: input.goalId,
      revisionId: consumedBy?.revisionId ?? null,
      link: q?.link ?? null,
      opportunityId: q?.opportunityId ?? null,
      question: q?.question ?? null,
      url: c.url,
      savedSource: c.snapshot ? { snapshotId: c.snapshot.id, retrievedAt: c.snapshot.retrievedAt, versions: c.snapshot.versions, reusedReads: c.snapshot.servedCount } : null,
      passage: c.passage,
      locator: c.locator,
      figures: c.figures,
      scope: c.scope,
      freshness: { sourceDate: c.sourceDate, validUntil: c.validUntil, invalidatedBy: c.invalidatedBy, sourceChanged },
      contradiction: c.contradiction,
      retrieval: c.retrieval,
      verifier: c.accepted ? 'ACCEPTED' : c.rejectionReason ? `REJECTED: ${c.rejectionReason.slice(0, 160)}` : 'NOT_JUDGED',
      resolves: q?.link ? { link: q.link, stillMissingOnCurrentRevision: stillMissing } : null,
    };
  });
  const judged = input.claims.filter((c) => c.accepted || c.rejectionReason);
  const accepted = input.claims.filter((c) => c.accepted);
  const answered = input.questions.filter((q) => q.resolvedAt);
  const researchMin = answered.map((q) => minutesBetween(q.createdAt, q.resolvedAt!));
  const toRevision = answered.flatMap((q) => {
    const r = revisions.find((x) => x.createdAt > q.resolvedAt!);
    return r ? [minutesBetween(q.resolvedAt!, r.createdAt)] : [];
  });
  const waiting = input.questions.filter((q) => q.task === 'WAITING').length;
  const running = input.questions.filter((q) => q.task === 'RUNNING').length;
  const unrevised = answered.filter((q) => !revisions.some((r) => r.createdAt > q.resolvedAt!)).length;
  const stages = [
    { stage: 'research not yet started or waiting to be re-asked', count: waiting },
    { stage: 'research running', count: running },
    { stage: 'answered, no revision has read it yet', count: unrevised },
  ].sort((a, b) => b.count - a.count);
  const q = (xs: number[], f: number) => (xs.length ? Math.round(quantile(xs, f)!) : null);
  return {
    linksMissing: input.linksMissing,
    tasksByLink: Object.fromEntries([...byLink.entries()].sort((a, b) => b[1].total - a[1].total)),
    states,
    findings,
    metrics: {
      acceptance: { accepted: accepted.length, judged: judged.length, rate: judged.length ? accepted.length / judged.length : null },
      reads: input.reads,
      conflicts: input.conflicts,
      contradicted: input.claims.filter((c) => c.contradiction && c.contradiction !== 'UNCHALLENGED').length,
      changedSources: findings.filter((f) => f.freshness.sourceChanged && f.verifier === 'ACCEPTED').map((f) => ({ claimId: f.claimId, url: f.url })),
      researchMin: { p50: q(researchMin, 0.5), p90: q(researchMin, 0.9), n: researchMin.length },
      evidenceToRevisionMin: { p50: q(toRevision, 0.5), p90: q(toRevision, 0.9), n: toRevision.length },
    },
    bottleneck: stages[0]!.count > 0 ? stages[0]! : null,
  };
}
