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
}

export interface MeterAction {
  key: string;
  kind: string;
  state: string;
  why: string;
  dependency?: { on?: string; resumeWhen?: string } | null;
}

/** What a remaining continuation action costs to schedule: the queue work type that carries it, or none (external). */
export const ACTION_WORK: Record<string, { kind: string; resource: 'GPU_OR_FREE_LANE' | 'SUBSCRIPTION' | 'CPU' | 'EXTERNAL' } | null> = {
  RESEARCH_QUESTION: { kind: 'RESEARCH', resource: 'GPU_OR_FREE_LANE' },
  VERIFY_RESEARCH: { kind: 'PLAN_VERIFY', resource: 'GPU_OR_FREE_LANE' },
  REVIEW_REVISION: { kind: 'PLAN_REVIEW', resource: 'SUBSCRIPTION' },
  CHALLENGE_STOP: { kind: 'PLAN_REVIEW', resource: 'SUBSCRIPTION' },
  EVALUATE_OPENING: { kind: 'PLAN_CONTINUE', resource: 'SUBSCRIPTION' },
  EVALUATE_ALTERNATIVE: { kind: 'PLAN_CONTINUE', resource: 'SUBSCRIPTION' },
  REVISE_ON_AUTHORITY: { kind: 'PLAN_CONTINUE', resource: 'SUBSCRIPTION' },
  REPLAN_STALE: { kind: 'PLAN_CONTINUE', resource: 'SUBSCRIPTION' },
  ANSWER_STOP_OBJECTION: { kind: 'PLAN_CONTINUE', resource: 'SUBSCRIPTION' },
  OWNER_AUTHORIZATION: null,
};

/** Fewest completed runs of a kind before its duration is read as measured. */
export const MIN_MEASURED_SAMPLES = 3;

export interface MeterInput {
  goalId: string;
  now: string;
  /** The goal's own queue rows. */
  items: readonly MeterItem[];
  /** First and last planning events (contract, revisions, checks, reviews, publication). */
  events: readonly { kind: string; at: string }[];
  continuation: { status: string; reason: string; actions: readonly MeterAction[] } | null;
  /** The goal's terms: a requested deadline is the owner's; the forecast never moves it. */
  contract: { targetCents: number | null; windowDays: number | null; deadline: string | null } | null;
  readiness: { goalStatus: string; satisfiesGoal: boolean; currentRevision: string | null; checkProblems: number };
  /** Duration history of the planning work kinds across every goal (completed queue rows). */
  samples: readonly DurationSample[];
  /** Distinct workers that completed each kind in the recent window: measured capacity. */
  capacity: Readonly<Record<string, number>>;
  /** The shared GPU pool's measured readings, when RunPod is configured. Not attributed per goal. */
  gpu: { status: string | null; usdPerHour: number | null; spentUsd24h: number | null; storageUsdPerMonth: number | null; source: string } | null;
  /** The subscription's flat monthly invoice, when configured; null is UNKNOWN, never zero. */
  subscriptionUsdPerMonth: number | null;
  routed: readonly RoutedFinding[];
  repairs: ReturnType<typeof repairsAcross>;
  /** Earlier recorded forecasts of goals that have since finished: what to learn the estimate's bias from. */
  history: readonly { goalId: string; forecastMin: number; actualMin: number }[];
  /** Brain's general planning reliability (bench `planningReliability`), kept apart from this plan's readiness. */
  reliability: { score: number; of: number; source: string } | null;
}

const minutesBetween = (a: string, b: string) => Math.max(0, (Date.parse(b) - Date.parse(a)) / 60_000);
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** The planning meter and forecast for one goal. Every figure carries its kind and source. Pure. */
export function planningMeter(input: MeterInput) {
  const rows = 'work_items for this goal';
  const done = (i: MeterItem) => i.state === 'SUCCEEDED' || i.state === 'FAILED' || i.state === 'CANCELLED';

  // --- status
  const running = input.items.filter((i) => i.state === 'LEASED').map((i) => ({ id: i.id, workType: i.workType, since: i.leasedAt }));
  const queued = input.items.filter((i) => i.state === 'QUEUED').map((i) => ({ id: i.id, workType: i.workType, waitingMin: derived(minutesBetween(i.createdAt, input.now), 'min', `${rows}: now − created_at`) }));
  const actions = input.continuation?.actions ?? [];
  const blocked = actions.filter((a) => a.state === 'BLOCKED').map((a) => ({ key: a.key, kind: a.kind, why: a.why, resumeWhen: a.dependency?.resumeWhen ?? null }));
  const waiting = actions.filter((a) => a.state === 'WAITING').map((a) => ({ key: a.key, kind: a.kind, why: a.why, on: a.dependency?.on ?? a.dependency?.resumeWhen ?? null }));
  const complete = input.items.filter((i) => i.state === 'SUCCEEDED').length;

  // --- time, per stage (queue work type)
  const stages = [...new Set(input.items.map((i) => i.workType))].sort().map((workType) => {
    const own = input.items.filter((i) => i.workType === workType);
    const active = own.filter((i) => i.leasedAt && i.completedAt).map((i) => minutesBetween(i.leasedAt!, i.completedAt!));
    const queue = own.filter((i) => i.leasedAt).map((i) => minutesBetween(i.createdAt, i.leasedAt!));
    const retries = sum(own.map((i) => Math.max(0, i.attempts - 1)));
    return {
      workType,
      items: own.length,
      activeMin: active.length ? measured(sum(active), 'min', `${rows} ${workType}: Σ(completed_at − leased_at), last lease`) : unknown('min', `no completed ${workType} item`),
      queueMin: queue.length ? measured(sum(queue), 'min', `${rows} ${workType}: Σ(leased_at − created_at)`) : unknown('min', `no leased ${workType} item`),
      retries: measured(retries, 'attempts', `${rows} ${workType}: Σ(attempt_count − 1)`),
      failed: measured(own.filter((i) => i.state === 'FAILED').length, 'items', `${rows} ${workType}: state FAILED`),
    };
  });
  const firstAt = [...input.events.map((e) => e.at), ...input.items.map((i) => i.createdAt)].sort()[0] ?? null;
  const finalAt = input.events.filter((e) => e.kind === 'PLANNING_FINAL').map((e) => e.at).sort().pop() ?? null;
  const external = actions.filter((a) => a.state === 'BLOCKED' || (a.state === 'WAITING' && ACTION_WORK[a.kind] === null));
  const repairRevisions = input.repairs.length;
  const time = {
    stages,
    loopMin: firstAt
      ? (finalAt && input.readiness.goalStatus !== 'NO_PUBLISHED_PLAN'
        ? measured(minutesBetween(firstAt, finalAt), 'min', 'first planning event or item → latest PLANNING_FINAL')
        : derived(minutesBetween(firstAt, input.now), 'min', 'first planning event or item → now (loop still open)'))
      : unknown('min', 'no planning event recorded'),
    repairRevisions: measured(repairRevisions, 'revisions', 'PLANNING_CHECK events after the first revision'),
    externalWaits: external.map((a) => ({ key: a.key, kind: a.kind, why: a.why })),
  };

  // --- progress: this plan's readiness, kept apart from Brain's general reliability
  const remaining = actions.filter((a) => a.state !== 'EXHAUSTED');
  const progress = {
    readiness: {
      goalStatus: input.readiness.goalStatus,
      satisfiesObjective: input.readiness.satisfiesGoal,
      currentRevision: input.readiness.currentRevision,
      openCheckProblems: measured(input.readiness.checkProblems, 'problems', 'latest PLANNING_CHECK of the current revision'),
      source: 'planningState(goalId)',
    },
    satisfied: actions.filter((a) => a.state === 'EXHAUSTED').map((a) => ({ key: a.key, kind: a.kind, evidence: a.why })),
    remaining: remaining.map((a) => ({ key: a.key, kind: a.kind, state: a.state, dependsOn: a.dependency?.on ?? null })),
    blockers: blocked,
    newlyDiscovered: input.routed.filter((f) => f.revisionId === input.readiness.currentRevision).map((f) => ({ mechanism: f.mechanism, path: f.path })),
    generalReliability: input.reliability
      ? derived(input.reliability.score / Math.max(1, input.reliability.of), 'share', input.reliability.source)
      : unknown('share', 'no planningReliability suite reading recorded; run `npm run bench -- --suite planningReliability`'),
  };

  // --- compute and money: actual charges and estimates kept apart, nothing counted twice
  const gpu = input.gpu;
  const compute = {
    concurrency: measured(running.length, 'items', `${rows}: state LEASED now`),
    throughputPerHour: (() => {
      const recent = input.items.filter((i) => i.completedAt && minutesBetween(i.completedAt, input.now) <= 24 * 60 && i.state === 'SUCCEEDED').length;
      return measured(recent / 24, 'items/h', `${rows}: SUCCEEDED in the last 24 h ÷ 24`);
    })(),
    limits: Object.fromEntries(Object.entries(input.capacity).map(([k, n]) => [k, measured(n, 'workers', `distinct workers completing ${k} in the last 7 days`)])),
    gpu: gpu
      ? {
        status: gpu.status,
        ratePerHour: gpu.usdPerHour === null ? unknown('USD/h', gpu.source) : measured(gpu.usdPerHour, 'USD/h', gpu.source),
        actualSpend24h: gpu.spentUsd24h === null ? unknown('USD', gpu.source) : measured(gpu.spentUsd24h, 'USD', `${gpu.source} (shared pool, not attributed to this goal)`),
        retainedStoragePerMonth: gpu.storageUsdPerMonth === null ? unknown('USD/month', 'no network volume configured or priced') : measured(gpu.storageUsdPerMonth, 'USD/month', 'RunPod network volume price × size (billed while compute is stopped)'),
      }
      : { status: 'NOT_CONFIGURED', ratePerHour: unknown('USD/h', 'BRAIN_RUNPOD_MODE off: no GPU in the pool'), actualSpend24h: measured(0, 'USD', 'no GPU configured'), retainedStoragePerMonth: unknown('USD/month', 'no GPU configured') },
    subscription: input.subscriptionUsdPerMonth === null
      ? unknown('USD/month', 'flat Claude subscription invoice; BRAIN_CLAUDE_SUBSCRIPTION_USD_PER_MONTH not configured, and never divided per goal')
      : measured(input.subscriptionUsdPerMonth, 'USD/month', 'configured flat subscription invoice (not a per-goal charge)'),
    estimatedModelUsage: unknown('tokens', 'per-call token counts are not recorded for subscription sessions; an API-equivalent estimate would not be an invoice'),
    note: 'Actual charges are the GPU pool’s measured spend and the subscription’s flat invoice; estimated usage is reported apart and never added to them.',
  };

  // --- forecast
  const fc = forecastCompletion(input, remaining);

  // --- failures and repairs
  const groups = groupByMechanism(input.routed, input.readiness.currentRevision);
  const ineffective = ineffectiveRepairs(input.repairs);
  return {
    goalId: input.goalId,
    at: input.now,
    status: { running, queued, waiting, blocked, completeItems: complete, continuation: input.continuation ? { status: input.continuation.status, reason: input.continuation.reason } : null },
    delays: [...stages]
      .filter((s) => s.queueMin.value !== null)
      .sort((a, b) => (b.queueMin.value ?? 0) - (a.queueMin.value ?? 0))
      .slice(0, 3)
      .map((s) => ({ workType: s.workType, queueMin: s.queueMin, failed: s.failed }))
      .concat([]),
    failures: input.items.filter((i) => i.state === 'FAILED').map((i) => ({ id: i.id, workType: i.workType, cause: i.failure ?? 'no failure category recorded' })),
    time,
    progress,
    compute,
    forecast: fc,
    findings: {
      routed: input.routed.map((f) => ({ origin: f.origin, code: f.code, cls: f.cls, path: f.path, domain: f.domain, owner: f.owner, revisionId: f.revisionId })),
      recurring: groups.filter((g) => g.occurrences > 1),
      repairs: input.repairs,
      ineffectiveRepairs: ineffective,
    },
  };
}

/** The completion forecast: the remaining actions scheduled on measured durations and measured capacity. Pure. */
export function forecastCompletion(input: MeterInput, remaining: readonly MeterAction[]) {
  const unmeasured = new Set<string>();
  const tasks: PlanTask[] = [];
  const kinds = new Map<string, 'GPU_OR_FREE_LANE' | 'SUBSCRIPTION' | 'CPU' | 'EXTERNAL'>();
  const externals: string[] = [];
  for (const a of remaining) {
    const work = ACTION_WORK[a.kind];
    if (work === undefined || work === null) { externals.push(`${a.kind} ${a.key}`); continue; }
    if (a.state === 'BLOCKED') { externals.push(`${a.kind} ${a.key}`); continue; }
    kinds.set(work.kind, work.resource);
    tasks.push({ id: a.key, kind: work.kind, deps: [], status: a.state === 'IN_PROGRESS' ? 'RUNNING' : 'TODO' });
  }
  // A review waits on the revision the continuation produces: sequential, whatever the capacity.
  const continues = tasks.filter((t) => t.kind === 'PLAN_CONTINUE').map((t) => t.id);
  for (const t of tasks) if (t.kind === 'PLAN_REVIEW') t.deps = continues;
  const research = tasks.filter((t) => t.kind === 'RESEARCH').map((t) => t.id);
  for (const t of tasks) if (t.kind === 'PLAN_VERIFY') t.deps = research;

  const estimates = new Map([...kinds.keys()].map((k) => [k, estimateKind(k, input.samples)]));
  for (const [k, e] of estimates) if (!e.measured || e.samples < MIN_MEASURED_SAMPLES) unmeasured.add(k);
  const calibration = [...unmeasured].map((k) => {
    const have = input.samples.filter((s) => s.kind === k && !s.failed).length;
    return `complete ${Math.max(1, MIN_MEASURED_SAMPLES - have)} more ${k} item(s) to measure its duration (have ${have})`;
  });
  const workers = (k: string) => Math.max(1, input.capacity[k] ?? 0);
  const requested = input.contract?.deadline
    ? { at: input.contract.deadline, kind: 'MEASURED' as FigureKind, source: 'the goal contract (owner’s requested deadline; never moved by a forecast)' }
    : { at: null, kind: 'UNKNOWN' as FigureKind, source: 'the owner set no deadline for this objective' };
  const accelerable = [...kinds].filter(([, r]) => r === 'GPU_OR_FREE_LANE').map(([k]) => k);
  const constraints = {
    computeAccelerable: accelerable,
    subscriptionBound: [...kinds].filter(([, r]) => r === 'SUBSCRIPTION').map(([k]) => k),
    externalWaits: externals,
    sequential: tasks.filter((t) => (t.deps ?? []).length > 0).map((t) => `${t.kind} ${t.id} after ${t.deps!.length} item(s)`),
  };
  if (tasks.length === 0) {
    return {
      requestedDeadline: requested,
      predictedFinish: externals.length ? { at: null, kind: 'UNKNOWN' as FigureKind, source: `waits only on external work: ${externals.join('; ')}` } : { at: input.now, kind: 'DERIVED' as FigureKind, source: 'no remaining schedulable work' },
      basis: 'continuation actions → queue work kinds',
      uncertainty: null,
      bottleneck: externals.length ? 'EXTERNAL' : null,
      constraints,
      calibration,
      biasCorrection: null,
      whatIf: [],
    };
  }
  if (unmeasured.size > 0) {
    return {
      requestedDeadline: requested,
      predictedFinish: { at: null, kind: 'UNKNOWN' as FigureKind, source: `durations unmeasured for ${[...unmeasured].join(', ')}; no default or scaling factor is substituted` },
      basis: `${tasks.length} remaining action(s); measured kinds ${[...kinds.keys()].filter((k) => !unmeasured.has(k)).join(', ') || 'none'}`,
      uncertainty: null,
      bottleneck: null,
      constraints,
      calibration,
      biasCorrection: null,
      whatIf: [...kinds.keys()].map((k) => ({
        current: `${workers(k)} worker(s) on ${k}`,
        expectedCompletionMin: unknown('min', 'durations unmeasured'),
        change: `+1 worker on ${k}`,
        timeSavedMin: unknown('min', 'durations unmeasured'),
        addedCost: unknown('USD', 'durations unmeasured'),
        supportingMeasurements: `insufficient: ${calibration.join('; ')}`,
      })),
    };
  }
  // Per-kind capacity: schedule each kind's tasks on its measured workers, then chain the dependent stages.
  const elapsedUnder = (cap: (k: string) => number, est: 'plannedMin' | 'optimisticMin') => {
    let total = 0;
    const order = ['RESEARCH', 'PLAN_VERIFY', 'PLAN_CONTINUE', 'PLAN_REVIEW'];
    for (const k of [...kinds.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b))) {
      const own = tasks.filter((t) => t.kind === k).map((t) => ({ ...t, deps: [] }));
      total += schedule(own, cap(k), () => estimates.get(k)![est]).elapsedMin;
    }
    return total;
  };
  const planned = elapsedUnder(workers, 'plannedMin');
  const optimistic = elapsedUnder(workers, 'optimisticMin');
  const completed = input.history.filter((h) => h.forecastMin > 0);
  const ratio = completed.length >= MIN_MEASURED_SAMPLES ? median(completed.map((h) => h.actualMin / h.forecastMin)) : null;
  const corrected = ratio === null ? planned : planned * ratio;
  const finishAt = new Date(Date.parse(input.now) + corrected * 60_000).toISOString();
  const perKind = [...kinds.keys()].map((k) => ({ k, min: schedule(tasks.filter((t) => t.kind === k).map((t) => ({ ...t, deps: [] })), workers(k), () => estimates.get(k)!.plannedMin).elapsedMin }));
  const bottleneck = perKind.sort((a, b) => b.min - a.min)[0]?.k ?? null;
  const rate = input.gpu?.usdPerHour ?? null;
  const whatIf = [...kinds.keys()].flatMap((k) => [1, -1].map((delta) => {
    const now = workers(k);
    if (now + delta < 1) return null;
    const changed = elapsedUnder((x) => (x === k ? now + delta : workers(x)), 'plannedMin');
    const saved = planned - changed;
    const resource = kinds.get(k)!;
    return {
      current: `${now} worker(s) on ${k}`,
      expectedCompletionMin: forecast(planned, 'min', 'schedule over measured p80 × expected attempts'),
      change: `${delta > 0 ? '+1' : '−1'} worker on ${k}`,
      timeSavedMin: forecast(saved, 'min', 'same schedule with the changed capacity'),
      addedCost: resource === 'GPU_OR_FREE_LANE'
        ? (rate === null ? unknown('USD', 'no measured GPU rate; free-lane capacity is $0 but its added slot is not measured') : forecast(delta * rate * (changed / 60), 'USD', 'measured GPU $/h × forecast hours of the changed schedule'))
        : resource === 'SUBSCRIPTION'
          ? unknown('USD', 'subscription capacity is a flat invoice; another session costs subscription quota, not a measured charge')
          : derived(0, 'USD', 'CPU tools'),
      supportingMeasurements: `${estimates.get(k)!.samples} completed ${k} item(s): ${estimates.get(k)!.basis}`,
    };
  }).filter((x): x is NonNullable<typeof x> => x !== null));
  return {
    requestedDeadline: requested,
    predictedFinish: { at: finishAt, kind: 'FORECAST' as FigureKind, source: `now + ${Math.round(corrected)} min${ratio !== null ? ` (× ${round(ratio)} measured actual/forecast bias over ${completed.length} finished goals)` : ''}` },
    basis: `${tasks.length} remaining action(s) scheduled on measured durations (${[...estimates.values()].map((e) => `${e.kind} p80 ${e.p80Min} min × ${e.attemptsExpected} attempts, n=${e.samples}`).join('; ')}) and measured capacity`,
    uncertainty: { optimisticMin: forecast(optimistic, 'min', 'p50, no rework'), plannedMin: forecast(planned, 'min', 'p80 × expected attempts') },
    bottleneck,
    constraints,
    calibration,
    biasCorrection: ratio === null ? unknown('ratio', `fewer than ${MIN_MEASURED_SAMPLES} finished goals with a recorded forecast`) : measured(ratio, 'ratio', `median actual ÷ forecast over ${completed.length} finished goals`),
    whatIf,
  };
}
