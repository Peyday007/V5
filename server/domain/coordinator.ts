/**
 * The shared coordinator (owner, 2026-12-01, objectives/programs/coordinator/release-01.md; §130).
 *
 * Pure: nothing here reads a database or a clock. The service (`services/coordinator/`) reads the rows the existing
 * owners already keep — owner intents and referee verdicts (instruction fidelity), failure events (failure memory),
 * planning and research workstream events, the work queue's pools, the owner notices — and hands them here.
 *
 * The coordinator coordinates; it does not investigate, plan, research, schedule or referee. What it adds is the one
 * thing no owner held: a derived view of every handoff between the teams, a finding when a transition that should have
 * happened did not, the route of that finding to the team that investigates it, the lifecycle of that finding through
 * the failure system until the original workflow resumes, and one account of all of it for the owner.
 *
 * Nothing here is a second copy of task state. A team, a finding's lifecycle, a goal's status: each is read from its
 * owner's rows and derived again on every pass. The only rows the coordinator writes are append-only events about its
 * own acts (a finding routed, a resumption requested, a report generated, a cadence set).
 */

// ------------------------------------------------------------------------------------------- objectives

/** The four kinds of objective the owner keeps distinct (release-01 §2). */
export type ObjectiveClass = 'PLANNING_SYSTEM' | 'RESEARCH_SYSTEM' | 'COMMERCIAL_GOAL' | 'SUPPORT_INFRASTRUCTURE';

export const OBJECTIVE_TITLE: Record<ObjectiveClass, string> = {
  PLANNING_SYSTEM: 'PLANNING GLASS BALL — improving general planning capability',
  RESEARCH_SYSTEM: 'RESEARCH GLASS BALL — improving research / opportunity discovery',
  COMMERCIAL_GOAL: 'INDIVIDUAL COMMERCIAL GOALS — each under its own terms only',
  SUPPORT_INFRASTRUCTURE: 'SUPPORT INFRASTRUCTURE — building and integrating support systems',
};

/**
 * Which registered owner intents govern which glass ball. A rule, not state: the intents themselves, their versions
 * and digests are read from `owner_intents` on every pass. The research glass ball is matched by id so that the
 * instruction team registering its intent is picked up without a change here.
 */
export function objectiveClassOf(intentId: string): ObjectiveClass | null {
  if (intentId === 'INT-PLANNING-SYSTEM' || intentId === 'INT-PLANNER-READINESS' || intentId === 'INT-PLANNING-LOOP') return 'PLANNING_SYSTEM';
  if (/^INT-RESEARCH/.test(intentId) || /^INT-.*(DISCOVERY|MONEY-FINDING)/.test(intentId)) return 'RESEARCH_SYSTEM';
  if (intentId === 'INT-INSTRUCTION-FIDELITY' || intentId === 'INT-INSTRUCTION-REFEREE' || /^INT-COORDINAT/.test(intentId) || /^INT-SCHEDUL/.test(intentId)) return 'SUPPORT_INFRASTRUCTURE';
  // A money goal's own probability bar is a commercial goal's term, never a glass ball's (INT-FINANCIAL-90 says so itself).
  if (intentId === 'INT-FINANCIAL-90') return 'COMMERCIAL_GOAL';
  return null;
}

// ------------------------------------------------------------------------------------------------ teams

export type TeamId =
  | 'PLANNING'
  | 'RESEARCH'
  | 'REFEREE'
  | 'FAILURE_MEMORY'
  | 'IMPROVEMENT'
  | 'EXECUTION'
  | 'OPERATOR'
  | 'OWNER_CHANNEL'
  | 'COORDINATOR';

export interface Team {
  id: TeamId;
  title: string;
  /** The module that owns the team's work. The coordinator calls it; it never re-implements it. */
  owner: string;
  inputs: string[];
  outputs: string[];
  /** Who consumes each output. */
  consumers: TeamId[];
  /** Silence longer than this, while the team has live work, is a missing transition. Null: never expected to speak on a clock. */
  silentAfterMinutes: number | null;
}

export const TEAMS: readonly Team[] = [
  { id: 'PLANNING', title: 'Planning (session planning, Brain constructs the plan)', owner: 'server/services/planning/sessionPlanning.ts', inputs: ['goal contract', 'research answers', 'referee verdicts'], outputs: ['plan revision', 'published plan', 'continuation state'], consumers: ['REFEREE', 'COORDINATOR', 'OWNER_CHANNEL'], silentAfterMinutes: 12 * 60 },
  { id: 'RESEARCH', title: 'Research / opportunity discovery (research funnel)', owner: 'server/services/research/researchOperation.ts', inputs: ['goal', 'research questions', 'saved sources'], outputs: ['decision-ready openings', 'verified claims'], consumers: ['PLANNING', 'COORDINATOR'], silentAfterMinutes: 24 * 60 },
  { id: 'REFEREE', title: 'Instruction team and independent referee', owner: 'server/services/intent/gate.ts', inputs: ['owner intents', 'plans, campaigns, completion claims'], outputs: ['ACCEPTED / REJECTED verdicts with first divergence'], consumers: ['PLANNING', 'IMPROVEMENT', 'COORDINATOR'], silentAfterMinutes: null },
  { id: 'FAILURE_MEMORY', title: 'Failure prevention (investigation and routing)', owner: 'server/services/failureMemory/guard.ts', inputs: ['findings', 'check results'], outputs: ['investigations with route', 'verified / reopened repairs'], consumers: ['IMPROVEMENT', 'COORDINATOR'], silentAfterMinutes: null },
  { id: 'IMPROVEMENT', title: 'Repair (improvement loop and Factory)', owner: 'server/services/improvement/loop.ts', inputs: ['open investigations'], outputs: ['repairs delivered', 'resumed work'], consumers: ['FAILURE_MEMORY', 'PLANNING', 'COORDINATOR'], silentAfterMinutes: null },
  { id: 'EXECUTION', title: 'Execution (work queue, bins, dispatcher, watchdog)', owner: 'server/services/dispatch/loop.ts', inputs: ['queued work'], outputs: ['leases, completed work, capacity readings'], consumers: ['PLANNING', 'RESEARCH', 'COORDINATOR'], silentAfterMinutes: null },
  { id: 'OPERATOR', title: 'General operator and goal coordinator (director, Hermes)', owner: 'server/services/operator/director.ts', inputs: ['deficiencies', 'reports'], outputs: ['decisions, commissions'], consumers: ['IMPROVEMENT', 'EXECUTION'], silentAfterMinutes: null },
  { id: 'OWNER_CHANNEL', title: "Owner channel (notices announced in the owner's Claude Code conversation)", owner: 'server/services/ownerNotices.ts', inputs: ['coordinator reports, escalations'], outputs: ['delivery receipts'], consumers: ['COORDINATOR'], silentAfterMinutes: null },
  { id: 'COORDINATOR', title: 'Shared coordinator (this)', owner: 'server/services/coordinator/coordinator.ts', inputs: ['every team\'s rows'], outputs: ['routed findings, resumption requests, owner reports'], consumers: ['FAILURE_MEMORY', 'OWNER_CHANNEL'], silentAfterMinutes: 30 },
];

export const team = (id: TeamId): Team => TEAMS.find((t) => t.id === id)!;

/** A handoff: an output of one team that another must consume, and how the coordinator sees each side happen. */
export interface Handoff {
  id: string;
  producer: TeamId;
  consumer: TeamId;
  artifact: string;
  producedEvidence: string;
  consumedEvidence: string;
  /** A produced artifact unconsumed after this long is a missed handoff. */
  maxLagMinutes: number;
}

export const HANDOFFS: readonly Handoff[] = [
  { id: 'H-RESEARCH-PLANNING', producer: 'RESEARCH', consumer: 'PLANNING', artifact: 'decision-ready openings', producedEvidence: 'workstream_events RESEARCH_FUNNEL_PASS with ready > 0', consumedEvidence: 'a later PLANNING_* event on the same goal', maxLagMinutes: 24 * 60 },
  { id: 'H-PLANNING-REFEREE', producer: 'PLANNING', consumer: 'REFEREE', artifact: 'published plan', producedEvidence: 'workstream_events PLANNING_FINAL', consumedEvidence: 'intent_verdicts REFEREE row for the plan', maxLagMinutes: 60 },
  { id: 'H-FINDING-FAILURE', producer: 'COORDINATOR', consumer: 'FAILURE_MEMORY', artifact: 'finding', producedEvidence: 'project_events COORDINATION_FINDING', consumedEvidence: 'failure_events INVESTIGATION (acknowledged and routed)', maxLagMinutes: 15 },
  { id: 'H-FAILURE-IMPROVEMENT', producer: 'FAILURE_MEMORY', consumer: 'IMPROVEMENT', artifact: 'investigation routed ENGINEERING_REPAIR', producedEvidence: 'failure_events INVESTIGATION', consumedEvidence: 'failure_events REPAIRED', maxLagMinutes: 72 * 60 },
  { id: 'H-REPAIR-RESUME', producer: 'IMPROVEMENT', consumer: 'PLANNING', artifact: 'delivered repair', producedEvidence: 'failure_events REPAIRED', consumedEvidence: 'failure_events RESUMED, or a coordinator resumption', maxLagMinutes: 60 },
  { id: 'H-RESUME-VERIFY', producer: 'PLANNING', consumer: 'FAILURE_MEMORY', artifact: 'resumed work', producedEvidence: 'failure_events RESUMED', consumedEvidence: 'failure_events VERIFIED or REOPENED', maxLagMinutes: 48 * 60 },
  { id: 'H-REPORT-OWNER', producer: 'COORDINATOR', consumer: 'OWNER_CHANNEL', artifact: 'owner report', producedEvidence: 'OWNER_COORDINATION_REPORT READY', consumedEvidence: 'OWNER_COORDINATION_REPORT DELIVERED', maxLagMinutes: 90 },
];

// --------------------------------------------------------------------------- the versioned status interface

export const STATUS_SCHEMA = 'coordination.status/v1' as const;

export type TeamStatus = 'RUNNING' | 'WAITING' | 'STALLED' | 'BLOCKED' | 'DONE' | 'FAILED';
export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

/**
 * What a team reports, in one shape (release-01 §3): objective/intent, task or artifact, producer, timestamp, status,
 * evidence, finding, severity, responsible owner, next action, dependencies and resolution condition. Teams post it
 * through `brain_coordinator {action: "post_status"}`; it is stored append-only and reduced here.
 */
export interface TeamStatusEventV1 {
  schema: typeof STATUS_SCHEMA;
  /** The producer's own id for this event: a re-delivery of the same id is a duplicate, never a second report. */
  eventId: string;
  objective: { intentId: string; version: number; digest: string } | null;
  objectiveClass: ObjectiveClass;
  subject: { kind: 'GOAL' | 'TASK' | 'ARTIFACT' | 'SYSTEM'; ref: string };
  producer: TeamId;
  /** When the producer observed it (its clock), and its own monotone sequence for the subject. */
  observedAt: string;
  sequence: number;
  status: TeamStatus;
  evidence: { kind: string; ref: string }[];
  finding: { code: string; severity: Severity; detail: string } | null;
  responsibleOwner: TeamId | null;
  nextAction: string | null;
  dependencies: string[];
  resolutionCondition: string | null;
}

/** Validate a posted status event. Returns the problems; empty means it is well formed. */
export function validateStatusEvent(raw: unknown): { event: TeamStatusEventV1 | null; problems: string[] } {
  const problems: string[] = [];
  const e = (raw ?? {}) as Partial<TeamStatusEventV1>;
  if (e.schema !== STATUS_SCHEMA) problems.push(`schema must be "${STATUS_SCHEMA}"`);
  if (typeof e.eventId !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(e.eventId)) problems.push('eventId: 1-120 of [A-Za-z0-9_.:-]');
  if (!e.objectiveClass || !(e.objectiveClass in OBJECTIVE_TITLE)) problems.push('objectiveClass: one of ' + Object.keys(OBJECTIVE_TITLE).join(', '));
  if (!e.subject || typeof e.subject.ref !== 'string' || !e.subject.ref || !['GOAL', 'TASK', 'ARTIFACT', 'SYSTEM'].includes(String(e.subject.kind))) problems.push('subject: {kind: GOAL|TASK|ARTIFACT|SYSTEM, ref}');
  if (!e.producer || !TEAMS.some((t) => t.id === e.producer)) problems.push('producer: one of ' + TEAMS.map((t) => t.id).join(', '));
  if (typeof e.observedAt !== 'string' || Number.isNaN(Date.parse(e.observedAt))) problems.push('observedAt: an ISO timestamp');
  if (typeof e.sequence !== 'number' || !Number.isInteger(e.sequence) || e.sequence < 0) problems.push('sequence: a non-negative integer');
  if (!['RUNNING', 'WAITING', 'STALLED', 'BLOCKED', 'DONE', 'FAILED'].includes(String(e.status))) problems.push('status: RUNNING|WAITING|STALLED|BLOCKED|DONE|FAILED');
  if (!Array.isArray(e.evidence)) problems.push('evidence: an array of {kind, ref}');
  if (e.objective != null && (typeof e.objective.intentId !== 'string' || typeof e.objective.version !== 'number' || typeof e.objective.digest !== 'string')) problems.push('objective: {intentId, version, digest} or null');
  if (e.finding != null && (typeof e.finding.code !== 'string' || !['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(String(e.finding.severity)))) problems.push('finding: {code, severity, detail} or null');
  if (problems.length) return { event: null, problems };
  return {
    event: {
      schema: STATUS_SCHEMA,
      eventId: e.eventId!,
      objective: e.objective ?? null,
      objectiveClass: e.objectiveClass!,
      subject: { kind: e.subject!.kind, ref: e.subject!.ref.slice(0, 200) },
      producer: e.producer!,
      observedAt: new Date(e.observedAt!).toISOString(),
      sequence: e.sequence!,
      status: e.status!,
      evidence: (e.evidence ?? []).slice(0, 20).map((x) => ({ kind: String(x?.kind ?? '').slice(0, 60), ref: String(x?.ref ?? '').slice(0, 300) })),
      finding: e.finding ? { code: e.finding.code.slice(0, 80), severity: e.finding.severity, detail: String(e.finding.detail ?? '').slice(0, 1000) } : null,
      responsibleOwner: e.responsibleOwner && TEAMS.some((t) => t.id === e.responsibleOwner) ? e.responsibleOwner : null,
      nextAction: e.nextAction ? String(e.nextAction).slice(0, 500) : null,
      dependencies: (e.dependencies ?? []).slice(0, 20).map((d) => String(d).slice(0, 200)),
      resolutionCondition: e.resolutionCondition ? String(e.resolutionCondition).slice(0, 500) : null,
    },
    problems: [],
  };
}

export interface ReducedStatus {
  subjectKey: string;
  current: TeamStatusEventV1;
  /** Events ignored: re-deliveries of an event already seen, and events older than the producer's latest for the subject. */
  duplicates: string[];
  outOfOrder: string[];
}

export interface StatusConflict {
  subjectKey: string;
  a: { producer: TeamId; status: TeamStatus; eventId: string };
  b: { producer: TeamId; status: TeamStatus; eventId: string };
}

const subjectKeyOf = (e: TeamStatusEventV1): string => `${e.objectiveClass}|${e.subject.kind}|${e.subject.ref}`;
const TERMINAL_OK = new Set<TeamStatus>(['DONE']);
const NOT_OK = new Set<TeamStatus>(['FAILED', 'BLOCKED', 'STALLED']);

/**
 * Reduce status events per subject and producer: a duplicate event id counts once; an event whose sequence is not
 * newer than the producer's latest for that subject is out of order and ignored (a late delivery never regresses a
 * newer one — invariant 32's rule, applied to reports). Two producers whose latest reports contradict (one DONE, one
 * FAILED/BLOCKED/STALLED) are a conflict: neither wins; the conflict is a finding.
 */
export function reduceStatusEvents(events: readonly TeamStatusEventV1[]): { statuses: ReducedStatus[]; conflicts: StatusConflict[] } {
  const seen = new Set<string>();
  const latest = new Map<string, TeamStatusEventV1>(); // subject|producer → event
  const dup = new Map<string, string[]>();
  const ooo = new Map<string, string[]>();
  const ordered = [...events].sort((x, y) => x.observedAt.localeCompare(y.observedAt) || x.sequence - y.sequence);
  for (const e of ordered) {
    const sk = subjectKeyOf(e);
    const idKey = `${e.producer}|${e.eventId}`;
    if (seen.has(idKey)) { (dup.get(sk) ?? dup.set(sk, []).get(sk)!).push(e.eventId); continue; }
    seen.add(idKey);
    const pk = `${sk}|${e.producer}`;
    const prev = latest.get(pk);
    if (prev && e.sequence <= prev.sequence) { (ooo.get(sk) ?? ooo.set(sk, []).get(sk)!).push(e.eventId); continue; }
    latest.set(pk, e);
  }
  const bySubject = new Map<string, TeamStatusEventV1[]>();
  for (const [pk, e] of latest) {
    const sk = pk.slice(0, pk.lastIndexOf('|'));
    (bySubject.get(sk) ?? bySubject.set(sk, []).get(sk)!).push(e);
  }
  const statuses: ReducedStatus[] = [];
  const conflicts: StatusConflict[] = [];
  for (const [sk, list] of bySubject) {
    const newest = [...list].sort((x, y) => y.observedAt.localeCompare(x.observedAt))[0]!;
    statuses.push({ subjectKey: sk, current: newest, duplicates: dup.get(sk) ?? [], outOfOrder: ooo.get(sk) ?? [] });
    const ok = list.find((e) => TERMINAL_OK.has(e.status));
    const bad = list.find((e) => NOT_OK.has(e.status) && e.producer !== ok?.producer);
    if (ok && bad) conflicts.push({ subjectKey: sk, a: { producer: ok.producer, status: ok.status, eventId: ok.eventId }, b: { producer: bad.producer, status: bad.status, eventId: bad.eventId } });
  }
  return { statuses: statuses.sort((a, b) => a.subjectKey.localeCompare(b.subjectKey)), conflicts };
}

// ------------------------------------------------------------------------------------------- readings

export interface IntentReading {
  intentId: string;
  version: number;
  digest: string;
  observableOutcome: string;
  source: string;
}

export interface GoalReading {
  goalId: string;
  title: string;
  purpose: string;
  projectId: string | null;
  live: boolean;
  paused: boolean;
  /** The goal's own terms, read from its row only (never another goal's). */
  terms: { targetAmountCents: number | null; currency: string | null; capitalCeilingCents: number | null; dueAt: string | null; executionWindowDays: number | null };
  hasPlanningContract: boolean;
  /** When the goal's first planning contract was recorded: a goal that never progressed is measured from here, not "ever". */
  planningContractAt?: string | null;
  lastPlanningEventAt: string | null;
  /** The last planning event that is outcome-bearing (a revision, check, review or final), never a continuation tick. */
  lastPlanningProgressAt: string | null;
  /** The last planning event that worked on the goal (research consumed, a brain run, a continuation, progress) — not a contract write. */
  lastPlanningWorkAt: string | null;
  planningEventsLastDay: number;
  publishedPlanAt: string | null;
  lastFunnelPassAt: string | null;
  lastFunnelReady: number;
  /** When the most recent funnel pass with ready openings ran. */
  lastFunnelReadyAt: string | null;
}

export interface VerdictReading {
  subjectKind: string;
  subjectRef: string;
  verdict: string;
  intentId: string | null;
  firstDivergence: string | null;
  at: string;
}

/** Subject refs the referee judges (`refereeRef` in services/intent/gate.ts): a DONE on one needs its verdict. */
const REFEREE_SUBJECT = /^(?:plan|campaign|ledger):/;

/** One recorded screening decision: a research branch retired because its answer stopped bearing on a decision (invariant 43). */
export interface ResearchScreenReading {
  at: string;
  /** Who decided: the writer's own actor, or the intelligence pass when the row names none. */
  decidedBy: string;
  /** The rejection criterion as recorded (`because`). */
  criterion: string;
  /** The recorded rationale (`why`). */
  reason: string;
  orchestrationId: string | null;
}

/** The research glass ball's screening metric: decisions with a recorded criterion and rationale, counted from rows. */
export interface ScreeningSummary {
  windowHours: number;
  total: number;
  byCriterion: Record<string, number>;
  byDecider: Record<string, number>;
  /** Decisions whose row carried no criterion or no rationale: recorded, but not documented. */
  undocumented: number;
  examples: string[];
}

/** Count the screens in the window (pure). A row without a criterion or a reason is counted as undocumented, never dropped. */
export function summarizeScreens(rows: readonly ResearchScreenReading[], nowIso: string, windowHours = 24): ScreeningSummary {
  const inWindow = rows.filter((x) => minutesBetween(x.at, nowIso) <= windowHours * 60);
  const byCriterion: Record<string, number> = {};
  const byDecider: Record<string, number> = {};
  let undocumented = 0;
  for (const x of inWindow) {
    const c = x.criterion || 'UNSTATED';
    byCriterion[c] = (byCriterion[c] ?? 0) + 1;
    byDecider[x.decidedBy] = (byDecider[x.decidedBy] ?? 0) + 1;
    if (!x.criterion || !x.reason) undocumented += 1;
  }
  const examples = inWindow.filter((x) => x.criterion && x.reason).slice(0, 3).map((x) => `${x.criterion}${x.orchestrationId ? ` on ${x.orchestrationId}` : ''}: ${x.reason.slice(0, 120)}`);
  return { windowHours, total: inWindow.length, byCriterion, byDecider, undocumented, examples };
}

export type FailureKind = 'DETECTED' | 'INVESTIGATION' | 'REPAIRED' | 'RESUMED' | 'VERIFIED' | 'REOPENED' | 'PREVENTED' | 'FALSE_POSITIVE';

export interface FailureReading {
  goalId: string | null;
  mechanismId: string | null;
  failureCode: string | null;
  cycle: string;
  kind: FailureKind;
  classification: string | null;
  route: string | null;
  detail: string | null;
  firstAt: string;
  lastAt: string;
}

export type DeliveryStatus = 'READY' | 'OFFERED' | 'DELIVERED' | 'FAILED';

export interface NoticeReading {
  noticeId: string;
  kind: 'COORDINATION' | 'ESCALATION';
  rows: { status: DeliveryStatus; at: string; where?: string | null; reason?: string | null }[];
}

export interface PoolReadingLite {
  pool: string;
  idle: number;
  waiting: number;
  because?: string;
  executableWaiting?: boolean;
}

export interface CoordinatorReadings {
  now: string;
  intents: IntentReading[];
  goals: GoalReading[];
  verdicts: VerdictReading[];
  failures: FailureReading[];
  statusEvents: TeamStatusEventV1[];
  pools: PoolReadingLite[];
  /** Findings this coordinator already routed (finding key → when), and its own resumption requests (finding key → when). */
  routed: Record<string, string>;
  resumptions: Record<string, string>;
  /** The execution chain behind the glass balls (release 02); absent when not read. */
  execution?: ExecutionReadings | null;
  /** The execution owner's own lifecycle reading (watchdog `executionLifecycle`, §129): routine dispatch, deferrals and
   * who owns their next transition, research hand-offs, and supervision liveness. Read, never recomputed. */
  lifecycle?: { readAt: string; routineWork: { ready: number; dueIntents: number; awaitingArrival: number; running: number; recovering: number; deferred: { refusal: string; disposition: string; intents: number; nextTransitionOwner: string }[] }; handoffs: { packetsAwaitingAdvance: number; packetsPastSweepWindow: number; sweepWindowMinutes: number }; supervision: Record<string, unknown> & { stale?: boolean } } | null;
  /** Hermes' recent runs: whether each reached its Brain operator tools (its own rows). */
  operatorRuns?: { id: string; state: string; startedAt: string; reachedTools: boolean; error: string | null }[] | null;
  /** Live work items whose identical payloads appear more than once (from the work queue). */
  duplicateWork?: { workType: string; count: number; fingerprint: string; example: string }[];
  /**
   * Research screening decisions in the last 24 h: every `RESEARCH_BRANCH_RETIRED` project event, from either writer
   * (the judge-round sweep's `recordScreen`, or the intelligence pass retiring an uncertainty), with its criterion and
   * its reason. Absent or null when not read — then the figure is UNKNOWN, never zero.
   */
  researchScreens?: ResearchScreenReading[] | null;
  /** Reads that failed or were skipped: their figures are UNKNOWN, never zero. */
  missing: string[];
  lastPassAt: string | null;
  notices: NoticeReading[];
  cadence: Cadence;
}

// ------------------------------------------------------------------------------------------------ findings

export type FindingCode =
  | 'NO_GOVERNING_INTENT'
  | 'TEAM_SILENT'
  | 'MISSED_HANDOFF'
  | 'REPAIR_NOT_RESUMED'
  | 'INVESTIGATION_UNACTIONED'
  | 'VERIFICATION_PENDING'
  | 'REFEREE_REJECTED'
  | 'PUBLISHED_UNREFEREED'
  | 'DONE_UNREFEREED'
  | 'CONFLICTING_REPORTS'
  | 'EXAMPLE_AS_SYSTEM_COMPLETION'
  | 'COMPLETE_WITH_OPEN_FINDING'
  | 'OWNER_UPDATE_FAILED'
  | 'OWNER_UPDATE_MISSED'
  | 'OWNER_UPDATE_UNKNOWN'
  | 'COORDINATOR_INACTIVE'
  | 'STAGNATION'
  | 'IDLE_BESIDE_WORK'
  | 'TEAM_REPORTED_FINDING'
  | 'CONFLICTING_ASSIGNMENT'
  | 'DUPLICATED_WORK'
  | 'EXECUTION_STARVATION'
  | 'STALE_LEASE'
  | 'OPERATOR_TOOLS_UNAVAILABLE'
  | 'NO_ELIGIBLE_OWNER';

/** Where each finding goes: the investigating team, the failure-memory mechanism and class that route it. */
export interface FindingRoute {
  owner: TeamId;
  mechanismId: string;
  classification: 'BROKEN_SOFTWARE_OR_HANDOFF' | 'TRANSIENT_INFRASTRUCTURE' | 'MISSING_INFORMATION_OR_OWNER_AUTHORITY' | 'INVALID_EVIDENCE_OR_REASONING';
  cycle: 'PLANNING' | 'RESEARCH' | 'ENGINEERING' | 'SHARED';
  /** Whether it must reach the owner promptly rather than in the routine report. */
  escalate: boolean;
}

export const FINDING_ROUTES: Record<Exclude<FindingCode, 'NO_ELIGIBLE_OWNER'>, FindingRoute> = {
  NO_GOVERNING_INTENT: { owner: 'REFEREE', mechanismId: 'M-INSTRUCTION-DRIFT', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  TEAM_SILENT: { owner: 'FAILURE_MEMORY', mechanismId: 'M-LOST-HANDOFF', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  MISSED_HANDOFF: { owner: 'FAILURE_MEMORY', mechanismId: 'M-PRODUCER-CONSUMER', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  REPAIR_NOT_RESUMED: { owner: 'PLANNING', mechanismId: 'M-LOST-HANDOFF', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'PLANNING', escalate: false },
  INVESTIGATION_UNACTIONED: { owner: 'IMPROVEMENT', mechanismId: 'M-NO-OUTCOME-PROGRESS', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'ENGINEERING', escalate: false },
  VERIFICATION_PENDING: { owner: 'FAILURE_MEMORY', mechanismId: 'M-PROGRESS-CONFLATION', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  REFEREE_REJECTED: { owner: 'REFEREE', mechanismId: 'M-INSTRUCTION-DRIFT', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  PUBLISHED_UNREFEREED: { owner: 'REFEREE', mechanismId: 'M-INSTRUCTION-DRIFT', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'PLANNING', escalate: true },
  DONE_UNREFEREED: { owner: 'REFEREE', mechanismId: 'M-INSTRUCTION-DRIFT', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  CONFLICTING_REPORTS: { owner: 'FAILURE_MEMORY', mechanismId: 'M-GREEN-WHILE-FAILING', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  EXAMPLE_AS_SYSTEM_COMPLETION: { owner: 'REFEREE', mechanismId: 'M-INSTRUCTION-DRIFT', classification: 'INVALID_EVIDENCE_OR_REASONING', cycle: 'SHARED', escalate: false },
  COMPLETE_WITH_OPEN_FINDING: { owner: 'FAILURE_MEMORY', mechanismId: 'M-PROGRESS-CONFLATION', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  OWNER_UPDATE_FAILED: { owner: 'OWNER_CHANNEL', mechanismId: 'M-LOST-HANDOFF', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: true },
  OWNER_UPDATE_MISSED: { owner: 'OWNER_CHANNEL', mechanismId: 'M-LOST-HANDOFF', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: true },
  OWNER_UPDATE_UNKNOWN: { owner: 'OWNER_CHANNEL', mechanismId: 'M-UNKNOWN-EFFECT', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  COORDINATOR_INACTIVE: { owner: 'EXECUTION', mechanismId: 'M-LOST-HANDOFF', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  STAGNATION: { owner: 'OPERATOR', mechanismId: 'M-NO-OUTCOME-PROGRESS', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  IDLE_BESIDE_WORK: { owner: 'EXECUTION', mechanismId: 'M-PHANTOM-CAPACITY', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  TEAM_REPORTED_FINDING: { owner: 'FAILURE_MEMORY', mechanismId: 'M-LOST-HANDOFF', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  CONFLICTING_ASSIGNMENT: { owner: 'EXECUTION', mechanismId: 'M-WORK-WITHOUT-ROUTE', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  DUPLICATED_WORK: { owner: 'EXECUTION', mechanismId: 'M-WORK-WITHOUT-ROUTE', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  EXECUTION_STARVATION: { owner: 'EXECUTION', mechanismId: 'M-WORK-WITHOUT-ROUTE', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  STALE_LEASE: { owner: 'EXECUTION', mechanismId: 'M-LOST-HANDOFF', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'SHARED', escalate: false },
  OPERATOR_TOOLS_UNAVAILABLE: { owner: 'IMPROVEMENT', mechanismId: 'M-LOST-HANDOFF', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'ENGINEERING', escalate: false },
};

export type FindingStage =
  | 'RECORDED'
  | 'ROUTED'
  | 'ACKNOWLEDGED'
  | 'REPAIRED'
  | 'RESUMED'
  | 'VERIFIED'
  | 'REOPENED'
  | 'CONDITION_CLEARED'
  | 'NO_ELIGIBLE_OWNER';

export interface Finding {
  key: string;
  code: FindingCode;
  severity: Severity;
  objectiveClass: ObjectiveClass;
  goalId: string | null;
  subject: string;
  detail: string;
  evidence: string[];
  owner: TeamId | null;
  route: FindingRoute | null;
  nextAction: string;
  resolutionCondition: string;
  /** Does it stop the objective itself (rather than a supporting system)? Ordered first. */
  blocksObjective: boolean;
  since: string | null;
  stage: FindingStage;
  /** Which handoff it is about, when it is one. */
  handoff: string | null;
}

const SEVERITY_RANK: Record<Severity, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

/** Decision value first: what blocks an objective, then severity, then age. */
export function orderFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort((a, b) =>
    Number(b.blocksObjective) - Number(a.blocksObjective)
    || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    || String(a.since ?? '').localeCompare(String(b.since ?? ''))
    || a.key.localeCompare(b.key));
}

const minutesBetween = (a: string, b: string): number => (Date.parse(b) - Date.parse(a)) / 60_000;

/**
 * The lifecycle of one routed finding, read from failure memory's own rows for that goal and failure code: a
 * finding is ACKNOWLEDGED once the investigator recorded an investigation, REPAIRED / RESUMED / VERIFIED / REOPENED as
 * failure memory records them. A recorded finding is never a completed repair, and a repair is never a resumption.
 */
export function findingStage(f: Pick<Finding, 'goalId' | 'code' | 'route'>, routedAt: string | null, failures: readonly FailureReading[], conditionHolds: boolean): FindingStage {
  if (!f.route) return 'NO_ELIGIBLE_OWNER';
  // Only this episode's rows: a finding that cleared and came back is a new episode, and an old VERIFIED is not its answer.
  const since = routedAt ? Date.parse(routedAt) - 60_000 : 0;
  const mine = failures.filter((x) => x.failureCode === f.code && (x.goalId ?? null) === (f.goalId ?? null) && Date.parse(x.lastAt) >= since);
  const latestOf = (k: FailureKind): string | null => mine.filter((x) => x.kind === k).map((x) => x.lastAt).sort().at(-1) ?? null;
  const reopened = latestOf('REOPENED');
  const verified = latestOf('VERIFIED');
  if (reopened && (!verified || reopened > verified)) return 'REOPENED';
  if (verified) return 'VERIFIED';
  if (!conditionHolds && routedAt) return 'CONDITION_CLEARED';
  if (latestOf('RESUMED')) return 'RESUMED';
  if (latestOf('REPAIRED')) return 'REPAIRED';
  if (latestOf('INVESTIGATION')) return 'ACKNOWLEDGED';
  return routedAt ? 'ROUTED' : 'RECORDED';
}

export const findingKey = (code: FindingCode, goalId: string | null, subject: string): string =>
  `${code}:${goalId ?? '-'}:${subject}`.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 160);

// ----------------------------------------------------------------------------------------- cadence

export interface Cadence {
  intervalMinutes: number;
  /** Who chose it. OWNER_EXISTING: preserved from an owner order already in force. IMPLEMENTATION_DEFAULT: never an owner requirement. */
  source: 'OWNER' | 'OWNER_EXISTING' | 'IMPLEMENTATION_DEFAULT';
  basis: string;
  setAt: string | null;
}

/**
 * The cadence in force when no one has set one: hourly, because the owner ordered an hourly report on 2026-11-13 and
 * the scheduled task that delivers it into the owner's conversation fires hourly. Preserved, labelled as the owner's.
 */
export const EXISTING_OWNER_CADENCE: Cadence = {
  intervalMinutes: 60,
  source: 'OWNER_EXISTING',
  basis: "owner, 2026-11-13: the hourly operations report delivered in the owner's Claude Code conversation (scheduled task trig_01PKTZnLBoLSjZruTHEErMbt, cron 15 * * * *)",
  setAt: null,
};

export const MIN_INTERVAL_MINUTES = 15;
export const MAX_INTERVAL_MINUTES = 24 * 60;

export function validateInterval(minutes: unknown): { ok: true; minutes: number } | { ok: false; reason: string } {
  const n = typeof minutes === 'string' ? Number(minutes) : minutes;
  if (typeof n !== 'number' || !Number.isInteger(n)) return { ok: false, reason: 'interval_minutes must be an integer number of minutes' };
  if (n < MIN_INTERVAL_MINUTES || n > MAX_INTERVAL_MINUTES) return { ok: false, reason: `interval_minutes must be between ${MIN_INTERVAL_MINUTES} and ${MAX_INTERVAL_MINUTES}` };
  return { ok: true, minutes: n };
}

/**
 * The period a report belongs to: periods are aligned to the epoch in whole intervals, so one period has one report id
 * however many passes or restarts ask, and a missed period is never generated afterwards (no catch-up flood: the next
 * report covers everything since the last one that was generated).
 */
export function reportPeriod(nowMs: number, intervalMinutes: number): { start: string; end: string } {
  const ms = intervalMinutes * 60_000;
  const end = Math.floor(nowMs / ms) * ms;
  return { start: new Date(end - ms).toISOString(), end: new Date(end).toISOString() };
}

export const reportNoticeId = (periodEnd: string): string => `coord-report.${periodEnd.replace(/[:]/g, '').replace(/\.\d{3}Z$/, 'Z')}`;
export const escalationNoticeId = (key: string): string => `coord-escalation.${key}`.slice(0, 150);

/**
 * The delivery schedule the owner's scheduled task should run on, derived from the cadence: the task fires a quarter of
 * an hour after each period ends, so the report it reads is the one just generated. An interval the scheduler cannot
 * express exactly is rounded to the nearest one it can, and says so.
 */
export function deliveryCron(intervalMinutes: number): { cron: string; schedules: string[]; exact: boolean; note: string } {
  if (intervalMinutes < 60) {
    // The scheduler refuses any one task firing less than an hour apart (measured 2026-12-01: "15,45 * * * *" refused,
    // "the minimum interval is 1 hour"). A sub-hour cadence is therefore several hourly delivery tasks, offset.
    const step = [15, 20, 30].includes(intervalMinutes) ? intervalMinutes : 30;
    const minutes: number[] = [];
    for (let m = 15 % step; m < 60; m += step) minutes.push(m);
    return { cron: `${minutes.join(',')} * * * *`, schedules: minutes.map((m) => `${m} * * * *`), exact: step === intervalMinutes, note: `${minutes.length} hourly delivery tasks offset by ${step} min${step === intervalMinutes ? '' : ` (rounded to every ${step} minutes)`}` };
  }
  if (intervalMinutes % 60 === 0 && 24 % (intervalMinutes / 60) === 0) {
    const h = intervalMinutes / 60;
    const c = h === 1 ? '15 * * * *' : `15 */${h} * * *`;
    return { cron: c, schedules: [c], exact: true, note: 'exact' };
  }
  const h = Math.max(1, Math.min(24, Math.round(intervalMinutes / 60)));
  const hh = [1, 2, 3, 4, 6, 8, 12, 24].reduce((best, x) => (Math.abs(x - h) < Math.abs(best - h) ? x : best), 1);
  const c = hh === 1 ? '15 * * * *' : hh === 24 ? '15 0 * * *' : `15 */${hh} * * *`;
  return { cron: c, schedules: [c], exact: false, note: `rounded to every ${hh} h (the scheduler fires on whole-hour steps)` };
}

// --------------------------------------------------------------------------------------- delivery states

export type DeliveryState = 'GENERATED' | 'SUBMITTED' | 'DELIVERED' | 'FAILED' | 'UNKNOWN' | 'SUPERSEDED' | 'MISSED';

/** How long a notice may sit offered (the owner's task read it) without a receipt before its outcome is UNKNOWN. */
export const OFFERED_UNKNOWN_AFTER_MINUTES = 20;

/**
 * What the channel can actually establish about one notice: GENERATED (recorded READY), SUBMITTED (the owner's
 * delivery task read it), DELIVERED (the task announced it in the owner's conversation and recorded the receipt),
 * FAILED (the task reported it could not), UNKNOWN (read, then no receipt in time: never assumed delivered and never
 * re-sent automatically — invariant 26), SUPERSEDED (a newer routine report was delivered first), MISSED (never read
 * within its period and the grace).
 */
export function deliveryState(n: NoticeReading, nowIso: string, newerDeliveredAt: string | null, missAfterMinutes: number): { state: DeliveryState; at: string | null; reason: string | null } {
  const last = (s: DeliveryStatus) => n.rows.filter((r) => r.status === s).sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? null;
  const ready = last('READY');
  const delivered = last('DELIVERED');
  if (delivered) return { state: 'DELIVERED', at: delivered.at, reason: delivered.where ?? null };
  const failed = last('FAILED');
  if (failed) return { state: 'FAILED', at: failed.at, reason: failed.reason ?? null };
  if (n.kind === 'COORDINATION' && newerDeliveredAt) return { state: 'SUPERSEDED', at: newerDeliveredAt, reason: 'a newer report was delivered' };
  const offered = last('OFFERED');
  if (offered) {
    return minutesBetween(offered.at, nowIso) > OFFERED_UNKNOWN_AFTER_MINUTES
      ? { state: 'UNKNOWN', at: offered.at, reason: `read by the delivery task at ${offered.at}, no receipt within ${OFFERED_UNKNOWN_AFTER_MINUTES} min` }
      : { state: 'SUBMITTED', at: offered.at, reason: null };
  }
  if (ready && minutesBetween(ready.at, nowIso) > missAfterMinutes) return { state: 'MISSED', at: ready.at, reason: `never read by the delivery task within ${missAfterMinutes} min` };
  return { state: 'GENERATED', at: ready?.at ?? null, reason: null };
}

// -------------------------------------------------------------------------------------------- timelines

export interface DurationSample { name: string; minutes: number[] }

export interface Timeline {
  id: 'COORDINATOR_INTEGRATION' | 'SCHEDULING_REPAIR' | 'PLANNING_READINESS' | 'RESEARCH_READINESS' | `COMMERCIAL:${string}`;
  title: string;
  kind: 'FACT' | 'FORECAST' | 'UNSUPPORTED';
  statement: string;
  basis: string;
  sampleSize: number | null;
  /** When the forecast is unsupported: the exact missing measurement and the smallest useful calibration. */
  missingMeasurement: string | null;
}

export function quantiles(xs: readonly number[]): { n: number; median: number | null; p90: number | null } {
  const s = [...xs].filter((x) => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  if (s.length === 0) return { n: 0, median: null, p90: null };
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))]!;
  return { n: s.length, median: at(0.5), p90: at(0.9) };
}

/** The smallest sample a forecast is ever built on. Fewer measured cycles than this, and the forecast is UNSUPPORTED. */
export const MIN_FORECAST_SAMPLE = 3;

/**
 * A glass ball's readiness forecast from measured repair throughput: the open structural defects divided among
 * measured repair cycles. Never a multiplied arbitrary interval: with fewer than MIN_FORECAST_SAMPLE measured cycles
 * the forecast is UNSUPPORTED and names the measurement it lacks.
 */
export function readinessTimeline(input: { id: 'PLANNING_READINESS' | 'RESEARCH_READINESS'; title: string; governed: boolean; openDefects: number; repairCycles: readonly number[]; verifiedLast7d: number; nowIso: string }): Timeline {
  if (!input.governed) {
    return { id: input.id, title: input.title, kind: 'UNSUPPORTED', statement: 'no readiness date: no registered owner intent governs this glass ball, so readiness has no acceptance condition', basis: 'owner_intents', sampleSize: null, missingMeasurement: 'the owner objective registered as an intent (from its preserved release file) with an observable outcome; then repair-cycle durations of its defects' };
  }
  const q = quantiles(input.repairCycles);
  if (input.openDefects === 0) {
    return { id: input.id, title: input.title, kind: 'FACT', statement: 'no open structural defect is recorded in failure memory for this glass ball (this is not readiness: readiness is demonstrated on unfamiliar objectives, never inferred from an empty list)', basis: 'failure_events (open investigations)', sampleSize: q.n, missingMeasurement: null };
  }
  if (q.n < MIN_FORECAST_SAMPLE || q.median == null || q.p90 == null) {
    return { id: input.id, title: input.title, kind: 'UNSUPPORTED', statement: `${input.openDefects} open defect(s); no date: only ${q.n} measured repair cycle(s) (defect investigated → verified)`, basis: 'failure_events INVESTIGATION → VERIFIED durations', sampleSize: q.n, missingMeasurement: `at least ${MIN_FORECAST_SAMPLE} measured investigation→verified cycles for this glass ball; the smallest calibration is to carry the next ${MIN_FORECAST_SAMPLE - q.n} open defect(s) through verification and time them` };
  }
  const perWeek = Math.max(input.verifiedLast7d, 0);
  const serialDays = (input.openDefects * q.median) / (60 * 24);
  const throughputDays = perWeek > 0 ? (input.openDefects / perWeek) * 7 : null;
  const days = throughputDays == null ? serialDays : Math.max(serialDays / Math.max(1, Math.min(input.openDefects, perWeek)), throughputDays);
  // The bound is never below the estimate (production 2026-12-02: "about 5.6 days … p90 bound 0.1 days" — the estimate
  // was throughput-limited while the bound used only the per-defect duration).
  const p90Days = Math.max(days, (input.openDefects * q.p90) / (60 * 24) / Math.max(1, Math.min(input.openDefects, perWeek || 1)));
  const eta = new Date(Date.parse(input.nowIso) + days * 86_400_000).toISOString().slice(0, 10);
  return {
    id: input.id,
    title: input.title,
    kind: 'FORECAST',
    statement: `${input.openDefects} open defect(s) at the measured repair rate: about ${days.toFixed(1)} days (≈${eta}); p90 bound ${p90Days.toFixed(1)} days. This is the known defects' repair time, not proof of readiness`,
    basis: `measured repair cycles n=${q.n} (median ${Math.round(q.median)} min, p90 ${Math.round(q.p90)} min); ${perWeek} verified in the last 7 days`,
    sampleSize: q.n,
    missingMeasurement: null,
  };
}

// ------------------------------------------------------------------------------------------ the derived view

export interface ObjectiveView {
  objectiveClass: ObjectiveClass;
  title: string;
  intents: IntentReading[];
  /** The acceptance condition: the governing intents' observable outcomes, verbatim. */
  acceptance: string[];
  goals: { goalId: string; title: string; state: 'RUNNING' | 'WAITING' | 'STALLED' | 'BLOCKED' | 'IDLE'; detail: string; terms?: GoalReading['terms'] }[];
  teams: TeamId[];
  handoffs: { id: string; producer: TeamId; consumer: TeamId; artifact: string; state: 'OK' | 'MISSED' | 'NOT_EXERCISED'; evidence: string }[];
  verifiedProgress: string[];
  /**
   * Research only: the screening decisions recorded in the window (`RESEARCH_BRANCH_RETIRED`). Null when the rows were
   * not read (UNKNOWN). A screen is a documented decision, reported as its own measurement; it is not counted as
   * verified progress and does not clear stagnation.
   */
  screening?: ScreeningSummary | null;
  findings: Finding[];
  nextTransition: string;
  counts: Record<'RUNNING' | 'WAITING' | 'STALLED' | 'BLOCKED' | 'IDLE', number>;
}

export interface CoordinatorView {
  at: string;
  execution: ExecutionView[] | null;
  objectives: ObjectiveView[];
  findings: Finding[];
  conflicts: StatusConflict[];
  ignoredEvents: { duplicates: number; outOfOrder: number };
  refusedClaims: { eventId: string; reason: string }[];
  unknowns: string[];
  ownerActions: string[];
  timelines: Timeline[];
  stagnant: boolean;
}

const PROGRESS_STATES = new Set(['VERIFIED']);
const day = 24 * 60;

/** Planning state of one goal from its own events: an outcome-bearing event in the silence window is progress; continuation ticks are not. */
function planningState(g: GoalReading, nowIso: string): { state: ObjectiveView['goals'][number]['state']; detail: string } {
  if (g.paused) return { state: 'WAITING', detail: 'paused by its owner' };
  if (!g.lastPlanningEventAt) return { state: 'IDLE', detail: 'no planning event recorded' };
  const sinceAny = minutesBetween(g.lastPlanningEventAt, nowIso);
  // A goal that never progressed is stagnant only once its contract is older than the progress window: a construction
  // queued for a day-old goal (release 04, CONSTRUCT_PLAN) is activity toward its first revision, not stagnation.
  const sinceProgress = g.lastPlanningProgressAt ? minutesBetween(g.lastPlanningProgressAt, nowIso)
    : g.planningContractAt ? minutesBetween(g.planningContractAt, nowIso) : Infinity;
  if (sinceAny > team('PLANNING').silentAfterMinutes!) return { state: 'STALLED', detail: `no planning event for ${Math.round(sinceAny / 60)} h` };
  if (sinceProgress > 2 * day && g.planningEventsLastDay > 0) return { state: 'STALLED', detail: `${g.planningEventsLastDay} planning event(s) in the last day but no revision, check, review or final for ${Number.isFinite(sinceProgress) ? `${Math.round(sinceProgress / 60)} h` : 'ever'} (activity is not progress)` };
  return { state: 'RUNNING', detail: `last planning event ${Math.round(sinceAny)} min ago` };
}

function researchState(g: GoalReading, nowIso: string): { state: ObjectiveView['goals'][number]['state']; detail: string } {
  if (g.paused) return { state: 'WAITING', detail: 'paused by its owner' };
  if (!g.lastFunnelPassAt) return { state: 'IDLE', detail: 'no research funnel pass recorded' };
  const since = minutesBetween(g.lastFunnelPassAt, nowIso);
  if (since > team('RESEARCH').silentAfterMinutes!) return { state: 'STALLED', detail: `no research funnel pass for ${Math.round(since / 60)} h` };
  return { state: 'RUNNING', detail: `last funnel pass ${Math.round(since)} min ago, ${g.lastFunnelReady} ready opening(s)` };
}

/**
 * Derive the coordinated view from the readings. Every finding names its owner (or, when none exists, says so as a
 * capability gap), its evidence, its next action and the condition that resolves it.
 */
export function deriveView(r: CoordinatorReadings): CoordinatorView {
  const now = r.now;
  const findings: Finding[] = [];
  const add = (f: Omit<Finding, 'key' | 'owner' | 'route' | 'stage'> & { conditionHolds?: boolean }): void => {
    const key = findingKey(f.code, f.goalId, f.subject);
    if (findings.some((x) => x.key === key)) return;
    const route = f.code === 'NO_ELIGIBLE_OWNER' ? null : FINDING_ROUTES[f.code];
    const routedAt = r.routed[key] ?? null;
    const stage = findingStage({ goalId: f.goalId, code: f.code, route }, routedAt, r.failures, f.conditionHolds ?? true);
    findings.push({ ...f, key, owner: route?.owner ?? null, route, stage });
  };
  const failuresOf = (goalId: string | null, kinds: FailureKind[]) => r.failures.filter((x) => (goalId == null || x.goalId === goalId) && kinds.includes(x.kind));
  const liveGoals = r.goals.filter((g) => g.live);

  // ---- governing intents per objective class
  const intentsBy = new Map<ObjectiveClass, IntentReading[]>();
  for (const i of r.intents) {
    const c = objectiveClassOf(i.intentId);
    if (c) (intentsBy.get(c) ?? intentsBy.set(c, []).get(c)!).push(i);
  }
  if (!(intentsBy.get('RESEARCH_SYSTEM')?.length)) {
    add({ code: 'NO_GOVERNING_INTENT', severity: 'HIGH', objectiveClass: 'RESEARCH_SYSTEM', goalId: null, subject: 'RESEARCH_SYSTEM', detail: 'No registered owner intent governs the research glass ball (owner_intents holds none matching INT-RESEARCH*). Research reports bind to the planning intent instead, so nothing can refuse research work that drifts from the owner\'s research objective.', evidence: ['owner_intents', 'objectives/intents/registry.json', 'objectives/programs/research-system/release-01.md'], nextAction: 'the instruction team registers the research-system objective from its preserved owner release file (npm run intent -- snapshot; seedOwnerIntents) and binds the research funnel to it', resolutionCondition: 'an INT-RESEARCH* intent is stored and governing', blocksObjective: true, since: null, handoff: null });
  }
  if (!(intentsBy.get('PLANNING_SYSTEM')?.length)) {
    add({ code: 'NO_GOVERNING_INTENT', severity: 'CRITICAL', objectiveClass: 'PLANNING_SYSTEM', goalId: null, subject: 'PLANNING_SYSTEM', detail: 'No registered owner intent governs the planning glass ball.', evidence: ['owner_intents'], nextAction: 'the instruction team reseeds the planning intents from their preserved owner release files', resolutionCondition: 'INT-PLANNING-SYSTEM is stored and governing', blocksObjective: true, since: null, handoff: null });
  }

  // ---- planning: silence, stagnation, referee handoff
  // A commercial goal's planning is that goal's own workflow (COMMERCIAL_GOAL), never a glass-ball workflow: one goal,
  // the mailer included, is a candidate the planning system serves, not the planning system.
  const isCommercial = (g: GoalReading) => g.purpose === 'REVENUE_DIRECT';
  const planningGoals = liveGoals.filter((g) => g.hasPlanningContract);
  const planningRows: ObjectiveView['goals'] = [];
  for (const g of planningGoals) {
    const s = planningState(g, now);
    const cls: ObjectiveClass = isCommercial(g) ? 'COMMERCIAL_GOAL' : 'PLANNING_SYSTEM';
    if (!isCommercial(g)) planningRows.push({ goalId: g.goalId, title: g.title, ...s });
    if (s.state === 'STALLED' && /no planning event/.test(s.detail)) {
      add({ code: 'TEAM_SILENT', severity: 'MEDIUM', objectiveClass: cls, goalId: g.goalId, subject: 'PLANNING', detail: `Planning is silent on live goal "${g.title.slice(0, 80)}": ${s.detail}.`, evidence: [`workstream_events PLANNING_* on ${g.goalId}, last ${g.lastPlanningEventAt}`], nextAction: 'failure memory investigates why the goal\'s continuation stopped; the coordinator requests continuePlanning', resolutionCondition: 'a planning event on the goal within the silence window', blocksObjective: true, since: g.lastPlanningEventAt, handoff: null });
    } else if (s.state === 'STALLED') {
      add({ code: 'STAGNATION', severity: 'MEDIUM', objectiveClass: cls, goalId: g.goalId, subject: 'PLANNING', detail: `Planning on "${g.title.slice(0, 80)}" is active but not advancing: ${s.detail}.`, evidence: [`workstream_events PLANNING_* on ${g.goalId}`], nextAction: 'the operator changes the approach (a different hypothesis or method), not the same pass again', resolutionCondition: 'a new revision, check, review or final on the goal', blocksObjective: true, since: g.lastPlanningProgressAt, handoff: null });
    }
    if (g.publishedPlanAt) {
      const v = r.verdicts.filter((x) => x.subjectRef.startsWith(`plan:${g.goalId}:`)).sort((a, b) => b.at.localeCompare(a.at))[0];
      if (v && v.verdict === 'REJECTED') {
        add({ code: 'REFEREE_REJECTED', severity: 'HIGH', objectiveClass: cls, goalId: g.goalId, subject: v.subjectRef, detail: `The plan published on "${g.title.slice(0, 80)}" at ${g.publishedPlanAt} stands REJECTED by the referee (${v.firstDivergence ?? 'no divergence recorded'}); the coordinator does not count it as progress and cannot overrule the verdict.`, evidence: [`workstream_events PLANNING_FINAL ${g.publishedPlanAt}`, `intent_verdicts REJECTED ${v.subjectRef} ${v.at}`], nextAction: 'the planning team corrects the first divergence and the referee judges the revision', resolutionCondition: 'an ACCEPTED referee verdict for the goal\'s plan', blocksObjective: true, since: v.at, handoff: 'H-PLANNING-REFEREE' });
      }
      if (!v && minutesBetween(g.publishedPlanAt, now) > HANDOFFS.find((h) => h.id === 'H-PLANNING-REFEREE')!.maxLagMinutes) {
        add({ code: 'PUBLISHED_UNREFEREED', severity: 'HIGH', objectiveClass: cls, goalId: g.goalId, subject: 'PLAN', detail: `A plan was published on "${g.title.slice(0, 80)}" at ${g.publishedPlanAt} and no referee verdict is recorded for it.`, evidence: [`workstream_events PLANNING_FINAL ${g.publishedPlanAt}`, 'intent_verdicts: none for this goal'], nextAction: 'the referee judges the published plan against its governing intent', resolutionCondition: 'an intent_verdicts REFEREE row for the plan', blocksObjective: false, since: g.publishedPlanAt, handoff: 'H-PLANNING-REFEREE' });
      }
    }
  }

  // ---- research: silence, research → planning handoff
  const researchGoals = liveGoals.filter((g) => g.lastFunnelPassAt);
  const researchRows: ObjectiveView['goals'] = [];
  for (const g of researchGoals) {
    const s = researchState(g, now);
    researchRows.push({ goalId: g.goalId, title: g.title, ...s });

    if (g.hasPlanningContract && g.lastFunnelReadyAt && g.lastFunnelReady > 0) {
      const consumed = g.lastPlanningWorkAt != null && g.lastPlanningWorkAt > g.lastFunnelReadyAt;
      const lag = minutesBetween(g.lastFunnelReadyAt, now);
      if (!consumed && lag > HANDOFFS.find((h) => h.id === 'H-RESEARCH-PLANNING')!.maxLagMinutes) {
        add({ code: 'MISSED_HANDOFF', severity: 'HIGH', objectiveClass: 'RESEARCH_SYSTEM', goalId: g.goalId, subject: 'H-RESEARCH-PLANNING', detail: `${g.lastFunnelReady} decision-ready opening(s) from the research pass at ${g.lastFunnelReadyAt} have not reached planning on "${g.title.slice(0, 80)}" for ${Math.round(lag / 60)} h.`, evidence: [`RESEARCH_FUNNEL_PASS ${g.lastFunnelReadyAt} ready=${g.lastFunnelReady}`, `last planning work ${g.lastPlanningWorkAt ?? 'never'}`], nextAction: 'the coordinator requests continuePlanning so the planning session consumes the openings; failure memory investigates the producer→consumer gap', resolutionCondition: 'a planning event on the goal after the research pass', blocksObjective: true, since: g.lastFunnelReadyAt, handoff: 'H-RESEARCH-PLANNING' });
      }
    }
  }

  // Research silence is one systemic finding (the funnel serves every goal), not one per goal: thirty silent persona
  // goals are one starved funnel, and routing thirty investigations would be activity, not diagnosis.
  const silentResearch = researchRows.filter((x) => x.state === 'STALLED');
  if (silentResearch.length) {
    const oldest = researchGoals.filter((g) => silentResearch.some((x) => x.goalId === g.goalId)).map((g) => g.lastFunnelPassAt!).sort()[0] ?? null;
    add({ code: 'TEAM_SILENT', severity: silentResearch.length > researchRows.length / 2 ? 'HIGH' : 'MEDIUM', objectiveClass: 'RESEARCH_SYSTEM', goalId: null, subject: 'RESEARCH', detail: `Research is silent on ${silentResearch.length} of ${researchRows.length} live goal(s) (no funnel pass in 24 h): ${silentResearch.slice(0, 5).map((x) => `${x.goalId} (${x.detail})`).join('; ')}${silentResearch.length > 5 ? '; …' : ''}.`, evidence: silentResearch.slice(0, 10).map((x) => `workstream_events RESEARCH_FUNNEL_PASS on ${x.goalId}: ${x.detail}`), nextAction: 'failure memory investigates why the funnel stopped passing these goals; the execution owner restores the funnel\'s capacity', resolutionCondition: 'every live research goal passed within 24 h', blocksObjective: true, since: oldest, handoff: null });
  }

  // ---- failure memory → improvement → resume → verify (handoffs over every routed defect)
  // Lifecycle rows (REPAIRED, RESUMED, VERIFIED, REOPENED) are written with cycle SHARED, so a defect's glass ball is
  // read from its investigation (or detection), never from whichever row happens to be newest.
  const classOfGroup = (rows: readonly FailureReading[]): ObjectiveClass => {
    const origin = rows.find((x) => x.kind === 'INVESTIGATION' && x.cycle !== 'SHARED') ?? rows.find((x) => x.cycle !== 'SHARED');
    const c = origin?.cycle ?? 'SHARED';
    const goal = rows[0]!.goalId ? liveGoals.find((g) => g.goalId === rows[0]!.goalId) : undefined;
    if (goal && goal.purpose === 'REVENUE_DIRECT') return 'COMMERCIAL_GOAL';
    return c === 'RESEARCH' ? 'RESEARCH_SYSTEM' : c === 'PLANNING' ? 'PLANNING_SYSTEM' : 'SUPPORT_INFRASTRUCTURE';
  };
  const byKey = new Map<string, FailureReading[]>();
  for (const f of r.failures) {
    if (!f.failureCode) continue;
    const k = `${f.goalId ?? '-'}|${f.failureCode}`;
    (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(f);
  }
  for (const [k, rows] of byKey) {
    const at = (kind: FailureKind) => rows.filter((x) => x.kind === kind).map((x) => x.lastAt).sort().at(-1) ?? null;
    const inv = rows.find((x) => x.kind === 'INVESTIGATION');
    const repaired = at('REPAIRED');
    const resumed = at('RESUMED');
    const verified = at('VERIFIED');
    const reopened = at('REOPENED');
    const goalId = rows[0]!.goalId;
    const cls = classOfGroup(rows);
    const code = rows[0]!.failureCode!;
    if (verified && (!reopened || verified > reopened)) continue;
    if (repaired && !resumed && minutesBetween(repaired, now) > HANDOFFS.find((h) => h.id === 'H-REPAIR-RESUME')!.maxLagMinutes) {
      add({ code: 'REPAIR_NOT_RESUMED', severity: 'HIGH', objectiveClass: cls, goalId, subject: k, detail: `A repair of ${code} was delivered at ${repaired} and the affected work has not resumed.`, evidence: [`failure_events REPAIRED ${repaired}`, 'no RESUMED row'], nextAction: 'the coordinator requests continuePlanning on the goal and records the resumption', resolutionCondition: 'failure_events RESUMED on the goal, or a coordinator resumption followed by a planning event', blocksObjective: true, since: repaired, handoff: 'H-REPAIR-RESUME', conditionHolds: !(goalId && r.resumptions[findingKey('REPAIR_NOT_RESUMED', goalId, k)]) });
    } else if (resumed && !verified && minutesBetween(resumed, now) > HANDOFFS.find((h) => h.id === 'H-RESUME-VERIFY')!.maxLagMinutes) {
      add({ code: 'VERIFICATION_PENDING', severity: 'LOW', objectiveClass: cls, goalId, subject: k, detail: `Work resumed after a repair of ${code} at ${resumed}; the detecting check has not yet passed again, so the repair is not verified.`, evidence: [`failure_events RESUMED ${resumed}`], nextAction: 'failure memory verifies when the detecting check next passes on the goal', resolutionCondition: 'failure_events VERIFIED or REOPENED', blocksObjective: false, since: resumed, handoff: 'H-RESUME-VERIFY' });
    } else if (inv && !repaired && inv.route === 'ENGINEERING_REPAIR' && minutesBetween(inv.firstAt, now) > HANDOFFS.find((h) => h.id === 'H-FAILURE-IMPROVEMENT')!.maxLagMinutes && goalId && liveGoals.some((g) => g.goalId === goalId)) {
      add({ code: 'INVESTIGATION_UNACTIONED', severity: 'MEDIUM', objectiveClass: cls, goalId, subject: k, detail: `An investigation of ${code} routed ENGINEERING_REPAIR at ${inv.firstAt} has no delivered repair after ${Math.round(minutesBetween(inv.firstAt, now) / 60)} h.`, evidence: [`failure_events INVESTIGATION ${inv.firstAt} route ENGINEERING_REPAIR`, 'no REPAIRED row'], nextAction: 'the improvement loop raises (or the operator commissions) the repair', resolutionCondition: 'failure_events REPAIRED for the signature', blocksObjective: false, since: inv.firstAt, handoff: 'H-FAILURE-IMPROVEMENT' });
    }
  }

  // ---- referee: a REJECTED verdict is never overruled; a subject reported DONE against it is a finding
  const reduced = reduceStatusEvents(r.statusEvents);
  const latestVerdict = new Map<string, VerdictReading>();
  for (const v of [...r.verdicts].sort((a, b) => a.at.localeCompare(b.at))) latestVerdict.set(v.subjectRef, v);
  const refusedClaims: CoordinatorView['refusedClaims'] = [];
  for (const s of reduced.statuses) {
    const e = s.current;
    if (e.status !== 'DONE') {
      if (e.finding) add({ code: 'TEAM_REPORTED_FINDING', severity: e.finding.severity, objectiveClass: e.objectiveClass, goalId: e.subject.kind === 'GOAL' ? e.subject.ref : null, subject: `${e.producer}:${e.finding.code}:${e.subject.ref}`, detail: `${e.producer} reported ${e.finding.code}: ${e.finding.detail}`, evidence: [`coordination status ${e.eventId}`, ...e.evidence.map((x) => `${x.kind} ${x.ref}`)], nextAction: e.nextAction ?? 'failure memory investigates and routes it', resolutionCondition: e.resolutionCondition ?? 'the reporting team posts the subject DONE with evidence', blocksObjective: e.objectiveClass !== 'SUPPORT_INFRASTRUCTURE', since: e.observedAt, handoff: null });
      continue;
    }
    const v = latestVerdict.get(e.subject.ref);
    if (v && v.verdict === 'REJECTED') {
      refusedClaims.push({ eventId: e.eventId, reason: `referee REJECTED ${e.subject.ref}: ${v.firstDivergence ?? 'no divergence recorded'}` });
      add({ code: 'REFEREE_REJECTED', severity: 'HIGH', objectiveClass: e.objectiveClass, goalId: e.subject.kind === 'GOAL' ? e.subject.ref : null, subject: e.subject.ref, detail: `${e.producer} reported ${e.subject.ref} DONE while the referee's latest verdict is REJECTED (${v.firstDivergence ?? 'no divergence recorded'}). The coordinator does not count it.`, evidence: [`coordination status ${e.eventId}`, `intent_verdicts REJECTED ${v.at}`], nextAction: 'the producing team corrects the first divergence and the referee judges again', resolutionCondition: 'an ACCEPTED referee verdict for the subject', blocksObjective: true, since: v.at, handoff: null });
      continue;
    }
    // A subject in the referee's own convention (`refereeRef`: plan:, campaign:, ledger:) is one whose DONE the referee
    // decides: no verdict is not an acceptance, so an unjudged DONE is refused like a rejected one (§128, release 03).
    if (!v && REFEREE_SUBJECT.test(e.subject.ref)) {
      refusedClaims.push({ eventId: e.eventId, reason: `the referee has not judged ${e.subject.ref}` });
      add({ code: 'DONE_UNREFEREED', severity: 'HIGH', objectiveClass: e.objectiveClass, goalId: e.subject.kind === 'GOAL' ? e.subject.ref : null, subject: e.subject.ref, detail: `${e.producer} reported ${e.subject.ref} DONE and the referee has no verdict on it. An unjudged subject is not counted.`, evidence: [`coordination status ${e.eventId}`, 'intent_verdicts: no REFEREE row for the subject'], nextAction: 'the referee judges the subject against its governing intent', resolutionCondition: 'an ACCEPTED referee verdict for the subject', blocksObjective: true, since: e.observedAt, handoff: null });
      continue;
    }
    if ((e.objectiveClass === 'PLANNING_SYSTEM' || e.objectiveClass === 'RESEARCH_SYSTEM') && e.subject.kind === 'SYSTEM') {
      const goalsCited = new Set(e.evidence.filter((x) => /^(GOAL|goal|wst_)/.test(x.kind) || /wst_[a-z0-9]+/.test(x.ref)).map((x) => (x.ref.match(/wst_[a-z0-9]+/) ?? [x.ref])[0]));
      if (goalsCited.size <= 1) {
        refusedClaims.push({ eventId: e.eventId, reason: 'a single goal or example offered as system completion' });
        add({ code: 'EXAMPLE_AS_SYSTEM_COMPLETION', severity: 'HIGH', objectiveClass: e.objectiveClass, goalId: null, subject: e.eventId, detail: `${e.producer} reported the ${e.objectiveClass === 'PLANNING_SYSTEM' ? 'planning' : 'research'} glass ball DONE on the evidence of ${goalsCited.size} goal(s). One example is not the system's readiness; the coordinator does not count it.`, evidence: [`coordination status ${e.eventId}`, ...e.evidence.map((x) => `${x.kind} ${x.ref}`)], nextAction: 'the referee judges the claim against the governing intent; readiness is demonstrated across unfamiliar objectives', resolutionCondition: 'an ACCEPTED referee verdict on the system claim', blocksObjective: false, since: e.observedAt, handoff: null });
        continue;
      }
    }
    const goal = e.subject.kind === 'GOAL' ? e.subject.ref : null;
    const open = goal ? r.failures.filter((x) => x.goalId === goal && x.kind === 'INVESTIGATION' && !r.failures.some((y) => y.goalId === goal && y.failureCode === x.failureCode && y.kind === 'VERIFIED' && y.lastAt >= x.lastAt)) : [];
    if (open.length) {
      refusedClaims.push({ eventId: e.eventId, reason: `${open.length} open audit finding(s) on ${goal}` });
      add({ code: 'COMPLETE_WITH_OPEN_FINDING', severity: 'HIGH', objectiveClass: e.objectiveClass, goalId: goal, subject: e.eventId, detail: `${e.producer} reported ${goal} DONE while ${open.length} investigation(s) on it are unverified (${open.slice(0, 3).map((x) => x.failureCode).join(', ')}). A completed task is not a resolved finding.`, evidence: [`coordination status ${e.eventId}`, ...open.slice(0, 5).map((x) => `failure_events INVESTIGATION ${x.failureCode} ${x.lastAt}`)], nextAction: 'failure memory carries the open findings to VERIFIED or reports why they stand', resolutionCondition: 'every investigation on the goal VERIFIED or FALSE_POSITIVE', blocksObjective: true, since: e.observedAt, handoff: null });
    }
  }
  // Conflicting assignments and duplicated work: two teams both RUNNING the same subject.
  const latestByProducer = new Map<string, TeamStatusEventV1>();
  for (const e of r.statusEvents) {
    const pk = `${e.objectiveClass}|${e.subject.kind}|${e.subject.ref}||${e.producer}`;
    const prev = latestByProducer.get(pk);
    if (!prev || e.sequence > prev.sequence) latestByProducer.set(pk, e);
  }
  const running = new Map<string, TeamStatusEventV1[]>();
  for (const [pk, e] of latestByProducer) {
    if (e.status !== 'RUNNING') continue;
    const k = pk.split('||')[0]!;
    running.set(k, [...(running.get(k) ?? []), e]);
  }
  for (const [k, current] of running) {
    if (current.length < 2) continue;
    add({ code: 'CONFLICTING_ASSIGNMENT', severity: 'MEDIUM', objectiveClass: current[0]!.objectiveClass, goalId: current[0]!.subject.kind === 'GOAL' ? current[0]!.subject.ref : null, subject: k, detail: `${current.map((e) => e.producer).join(' and ')} both report RUNNING on ${k.split('|').slice(1).join(' ')}: duplicated or conflicting work.`, evidence: current.map((e) => `coordination status ${e.eventId}`), nextAction: 'the execution owner keeps one owner of the subject; the other releases it', resolutionCondition: 'one producer running the subject', blocksObjective: false, since: null, handoff: null });
  }
  for (const d of r.duplicateWork ?? []) {
    add({ code: 'DUPLICATED_WORK', severity: 'LOW', objectiveClass: 'SUPPORT_INFRASTRUCTURE', goalId: null, subject: `${d.workType}:${d.fingerprint}`, detail: `${d.count} live ${d.workType} work items carry an identical payload: the same work queued more than once.`, evidence: [`work_items ${d.workType} ×${d.count} (${d.example})`], nextAction: 'the execution owner (work queue) investigates why the same work was enqueued twice and cancels the duplicate', resolutionCondition: 'at most one live item per identical payload', blocksObjective: false, since: null, handoff: null });
  }
  for (const c of reduced.conflicts) {
    add({ code: 'CONFLICTING_REPORTS', severity: 'MEDIUM', objectiveClass: (c.subjectKey.split('|')[0] as ObjectiveClass) ?? 'SUPPORT_INFRASTRUCTURE', goalId: null, subject: c.subjectKey, detail: `${c.a.producer} reports ${c.a.status} and ${c.b.producer} reports ${c.b.status} for ${c.subjectKey.split('|').slice(1).join(' ')}; neither is taken as true.`, evidence: [`coordination status ${c.a.eventId}`, `coordination status ${c.b.eventId}`], nextAction: 'failure memory investigates which report is wrong; the subject stays unresolved meanwhile', resolutionCondition: 'both producers agree, or the authoritative record settles it', blocksObjective: false, since: null, handoff: null });
  }

  // ---- the owner channel
  const coordNotices = r.notices.filter((n) => n.kind === 'COORDINATION').sort((a, b) => a.noticeId.localeCompare(b.noticeId));
  const missAfter = r.cadence.intervalMinutes + 45;
  const deliveredAts = coordNotices.map((n) => n.rows.find((x) => x.status === 'DELIVERED')?.at ?? null);
  let failedNotices = 0;
  coordNotices.forEach((n, i) => {
    const newer = deliveredAts.slice(i + 1).find((x) => x != null) ?? null;
    const st = deliveryState(n, now, newer, missAfter);
    if (i < coordNotices.length - 3) return; // only the recent ones are current problems
    if (st.state === 'FAILED') {
      failedNotices += 1;
      add({ code: 'OWNER_UPDATE_FAILED', severity: 'HIGH', objectiveClass: 'SUPPORT_INFRASTRUCTURE', goalId: null, subject: n.noticeId, detail: `Owner report ${n.noticeId} failed to deliver: ${st.reason ?? 'no reason recorded'}.`, evidence: [`OWNER_COORDINATION_REPORT FAILED ${st.at}`], nextAction: "the owner channel's delivery task retries on its next firing with the newest report; the failure is in the next report", resolutionCondition: 'a later report DELIVERED', blocksObjective: false, since: st.at, handoff: 'H-REPORT-OWNER', conditionHolds: !coordNotices.slice(i + 1).some((m) => m.rows.some((x) => x.status === 'DELIVERED')) });
    } else if (st.state === 'MISSED') {
      add({ code: 'OWNER_UPDATE_MISSED', severity: 'HIGH', objectiveClass: 'SUPPORT_INFRASTRUCTURE', goalId: null, subject: n.noticeId, detail: `Owner report ${n.noticeId} was never read by the delivery task: ${st.reason}.`, evidence: [`OWNER_COORDINATION_REPORT READY ${st.at}`, 'no OFFERED or DELIVERED row'], nextAction: "check the owner's delivery scheduled task (enabled, its last run, its session); the next report carries this", resolutionCondition: 'a later report DELIVERED', blocksObjective: false, since: st.at, handoff: 'H-REPORT-OWNER', conditionHolds: !coordNotices.slice(i + 1).some((m) => m.rows.some((x) => x.status === 'DELIVERED')) });
    } else if (st.state === 'UNKNOWN') {
      add({ code: 'OWNER_UPDATE_UNKNOWN', severity: 'LOW', objectiveClass: 'SUPPORT_INFRASTRUCTURE', goalId: null, subject: n.noticeId, detail: `Owner report ${n.noticeId}: ${st.reason}. Not assumed delivered, and not re-sent automatically.`, evidence: [`OWNER_COORDINATION_REPORT OFFERED ${st.at}`], nextAction: "the owner channel's next firing reports the newest report; the transcript of the owner's conversation settles this one", resolutionCondition: 'a receipt or a later delivered report', blocksObjective: false, since: st.at, handoff: 'H-REPORT-OWNER', conditionHolds: !coordNotices.slice(i + 1).some((m) => m.rows.some((x) => x.status === 'DELIVERED')) });
    }
  });

  // ---- the coordinator itself and idle capacity
  if (r.lastPassAt && minutesBetween(r.lastPassAt, now) > team('COORDINATOR').silentAfterMinutes!) {
    add({ code: 'COORDINATOR_INACTIVE', severity: 'HIGH', objectiveClass: 'SUPPORT_INFRASTRUCTURE', goalId: null, subject: 'COORDINATOR', detail: `The coordinator's last recorded pass was ${Math.round(minutesBetween(r.lastPassAt, now))} min ago.`, evidence: [`project_events COORDINATION_PASS ${r.lastPassAt}`], nextAction: 'the execution owner (Russell tick) is investigated: a deferred or hung coordinator pass', resolutionCondition: 'a coordinator pass within 30 min', blocksObjective: false, since: r.lastPassAt, handoff: null });
  }
  for (const p of r.pools) {
    if (p.idle > 0 && p.waiting > 0 && p.executableWaiting !== false) {
      add({ code: 'IDLE_BESIDE_WORK', severity: 'MEDIUM', objectiveClass: 'SUPPORT_INFRASTRUCTURE', goalId: null, subject: p.pool, detail: `${p.idle} idle ${p.pool} slot(s) beside ${p.waiting} waiting item(s).`, evidence: ['watchdog brainUtilization'], nextAction: 'the dispatcher continues the waiting work (rule 9); the scheduling owner investigates if it persists', resolutionCondition: 'no idle slot beside executable work', blocksObjective: false, since: null, handoff: null });
    }
  }

  // ---- the execution chain (release 02): starvation only on evidence, stale leases as unknown, operator tool loss
  const execution = r.execution ? deriveExecution(r.execution, r.pools, r.lifecycle ?? null) : null;
  for (const e of execution ?? []) {
    if (e.waitingBecause && /eligible-work starvation/.test(e.waitingBecause)) {
      add({ code: 'EXECUTION_STARVATION', severity: 'HIGH', objectiveClass: e.objectiveClass, goalId: null, subject: `starvation:${e.objectiveClass}`, detail: `${e.ready} ready item(s) wait (oldest ${e.oldestReadyWaitMin} min) while ${e.waitingBecause.split('beside ')[1] ?? 'a capable worker'} — executable work beside capable idle capacity.`, evidence: [`work_items ${e.objectiveClass} ready ${e.ready}, oldest ${e.oldestReadyWaitMin} min`, ...e.workers.filter((w) => w.kind === 'SERVER_WORKER').map((w) => `${w.name}: ${w.leasedNow} leased, ${w.completed} done in window`)], nextAction: 'the execution owner (dispatcher / free lane controller) finds why the idle worker does not claim the ready work', resolutionCondition: `no ready ${e.objectiveClass} work older than ${DISPATCH_EXPECTATION_MIN} min beside an idle capable worker`, blocksObjective: true, since: null, handoff: null });
    }
    if (e.staleLeases > 0) {
      add({ code: 'STALE_LEASE', severity: 'MEDIUM', objectiveClass: e.objectiveClass, goalId: null, subject: `stale:${e.objectiveClass}`, detail: `${e.staleLeases} leased ${e.objectiveClass} item(s) have no heartbeat for ${HEARTBEAT_STALE_MIN}+ min: their worker's state is unknown; they are not counted as running.`, evidence: [`work_items LEASED heartbeat older than ${HEARTBEAT_STALE_MIN} min: ${e.staleLeases}`], nextAction: 'the work queue reclaims them at lease expiry; the execution owner investigates a worker that stops heartbeating', resolutionCondition: 'no leased item without a recent heartbeat', blocksObjective: false, since: null, handoff: null });
    }
  }
  const opRuns = r.operatorRuns ?? [];
  const toolLess = opRuns.filter((x) => !x.reachedTools);
  if (toolLess.length) {
    add({ code: 'OPERATOR_TOOLS_UNAVAILABLE', severity: toolLess.length === opRuns.length ? 'HIGH' : 'MEDIUM', objectiveClass: 'SUPPORT_INFRASTRUCTURE', goalId: null, subject: 'operator', detail: `${toolLess.length} of ${opRuns.length} recent Hermes run(s) reached none of its Brain operator tools (${toolLess.slice(0, 3).map((x) => `${x.id} ${x.startedAt}`).join('; ')}); those runs directed nothing.`, evidence: toolLess.slice(0, 5).map((x) => `operator_runs ${x.id} ${x.state}${x.error ? `: ${x.error.slice(0, 120)}` : ''}`), nextAction: 'the operator app verifies its tools are listed before a run (tools/list preflight) and Brain records a tool-less run FAILED; the improvement loop owns any remaining cause', resolutionCondition: 'every recent operator run reaches its Brain tools', blocksObjective: false, since: toolLess[toolLess.length - 1]!.startedAt, handoff: null });
  }

  // ---- objective views
  const ordered = orderFindings(findings);
  const count = (rows: ObjectiveView['goals']) => ({ RUNNING: rows.filter((x) => x.state === 'RUNNING').length, WAITING: rows.filter((x) => x.state === 'WAITING').length, STALLED: rows.filter((x) => x.state === 'STALLED').length, BLOCKED: rows.filter((x) => x.state === 'BLOCKED').length, IDLE: rows.filter((x) => x.state === 'IDLE').length });
  const groupOf = (x: FailureReading) => byKey.get(`${x.goalId ?? '-'}|${x.failureCode}`) ?? [x];
  const cycleCls = (cycle: string): ObjectiveClass => (cycle === 'RESEARCH' ? 'RESEARCH_SYSTEM' : cycle === 'PLANNING' ? 'PLANNING_SYSTEM' : 'SUPPORT_INFRASTRUCTURE');
  const verifiedFor = (cycle: string) => failuresOf(null, ['VERIFIED']).filter((x) => x.failureCode && classOfGroup(groupOf(x)) === cycleCls(cycle) && minutesBetween(x.lastAt, now) <= day).map((x) => `repair of ${x.failureCode} verified ${x.lastAt}${x.goalId ? ` on ${x.goalId}` : ''}`);
  /*
   * The referee's ACCEPTED verdicts in the window, for the glass ball whose governing intent they were judged under.
   * Planning counted its own; research's (judged under INT-RESEARCH-SYSTEM since research-system release 03) were read
   * and dropped, so the owner's hourly report said research had no verified progress while the referee was accepting it.
   */
  const refereeAccepted = (cls: ObjectiveClass) =>
    r.verdicts.filter((v) => v.verdict === 'ACCEPTED' && minutesBetween(v.at, now) <= day && objectiveClassOf(v.intentId ?? '') === cls).map((v) => `referee ACCEPTED ${v.subjectRef} ${v.at}`);
  const handoffState = (id: string, missedCodes: FindingCode[], cls?: ObjectiveClass): ObjectiveView['handoffs'][number] => {
    const h = HANDOFFS.find((x) => x.id === id)!;
    const missed = ordered.filter((f) => f.handoff === id && missedCodes.includes(f.code) && (!cls || f.objectiveClass === cls));
    return { id, producer: h.producer, consumer: h.consumer, artifact: h.artifact, state: missed.length ? 'MISSED' : 'OK', evidence: missed.length ? `${missed.length} missed: ${missed.slice(0, 2).map((m) => m.goalId ?? m.subject).join(', ')}` : `${h.producedEvidence} → ${h.consumedEvidence}` };
  };
  const objectives: ObjectiveView[] = [];
  const planIntents = intentsBy.get('PLANNING_SYSTEM') ?? [];
  const planFindings = ordered.filter((f) => f.objectiveClass === 'PLANNING_SYSTEM');
  objectives.push({
    objectiveClass: 'PLANNING_SYSTEM',
    title: OBJECTIVE_TITLE.PLANNING_SYSTEM,
    intents: planIntents,
    acceptance: planIntents.map((i) => i.observableOutcome),
    goals: planningRows,
    teams: ['PLANNING', 'RESEARCH', 'REFEREE', 'FAILURE_MEMORY', 'IMPROVEMENT', 'EXECUTION'],
    handoffs: [handoffState('H-RESEARCH-PLANNING', ['MISSED_HANDOFF'], 'PLANNING_SYSTEM'), handoffState('H-PLANNING-REFEREE', ['PUBLISHED_UNREFEREED', 'REFEREE_REJECTED'], 'PLANNING_SYSTEM'), handoffState('H-REPAIR-RESUME', ['REPAIR_NOT_RESUMED'], 'PLANNING_SYSTEM'), handoffState('H-RESUME-VERIFY', ['VERIFICATION_PENDING'], 'PLANNING_SYSTEM')],
    verifiedProgress: [...verifiedFor('PLANNING'), ...refereeAccepted('PLANNING_SYSTEM')],
    findings: planFindings,
    nextTransition: planFindings[0] ? `${planFindings[0].owner ?? 'NO OWNER'}: ${planFindings[0].nextAction}` : planningRows.length ? 'planning continues on its live goals; the next outcome-bearing event is a revision, check, review or final' : 'no live goal carries a planning contract',
    counts: count(planningRows),
  });
  const resIntents = intentsBy.get('RESEARCH_SYSTEM') ?? [];
  const resFindings = ordered.filter((f) => f.objectiveClass === 'RESEARCH_SYSTEM');
  objectives.push({
    objectiveClass: 'RESEARCH_SYSTEM',
    title: OBJECTIVE_TITLE.RESEARCH_SYSTEM,
    intents: resIntents,
    acceptance: resIntents.map((i) => i.observableOutcome),
    goals: researchRows,
    teams: ['RESEARCH', 'PLANNING', 'REFEREE', 'FAILURE_MEMORY', 'EXECUTION'],
    handoffs: [handoffState('H-RESEARCH-PLANNING', ['MISSED_HANDOFF'], 'RESEARCH_SYSTEM')],
    verifiedProgress: [...verifiedFor('RESEARCH'), ...refereeAccepted('RESEARCH_SYSTEM')],
    screening: r.researchScreens ? summarizeScreens(r.researchScreens, now) : null,
    findings: resFindings,
    nextTransition: resFindings[0] ? `${resFindings[0].owner ?? 'NO OWNER'}: ${resFindings[0].nextAction}` : 'the research funnel continues its passes',
    counts: count(researchRows),
  });
  const commercial = liveGoals.filter((g) => g.purpose === 'REVENUE_DIRECT' && (g.terms.targetAmountCents != null || g.hasPlanningContract));
  objectives.push({
    objectiveClass: 'COMMERCIAL_GOAL',
    title: OBJECTIVE_TITLE.COMMERCIAL_GOAL,
    intents: intentsBy.get('COMMERCIAL_GOAL') ?? [],
    acceptance: ['each goal\'s own contract terms, read from its own row; no glass ball takes them, and no goal takes another\'s'],
    goals: commercial.map((g) => ({ goalId: g.goalId, title: g.title, ...(g.hasPlanningContract ? planningState(g, now) : { state: 'IDLE' as const, detail: 'no planning contract' }), terms: g.terms })),
    teams: ['PLANNING', 'RESEARCH', 'OPERATOR'],
    handoffs: [],
    verifiedProgress: commercial.filter((g) => g.publishedPlanAt && minutesBetween(g.publishedPlanAt, now) <= day).map((g) => `plan published on ${g.goalId} ${g.publishedPlanAt} (that goal only; not glass-ball progress)`),
    findings: ordered.filter((f) => f.objectiveClass === 'COMMERCIAL_GOAL'),
    nextTransition: 'each goal under its own terms; no commercial execution is authorized by this coordinator',
    counts: count(commercial.map((g) => ({ goalId: g.goalId, title: g.title, ...(g.hasPlanningContract ? planningState(g, now) : { state: 'IDLE' as const, detail: '' }) }))),
  });
  const supFindings = ordered.filter((f) => f.objectiveClass === 'SUPPORT_INFRASTRUCTURE');
  objectives.push({
    objectiveClass: 'SUPPORT_INFRASTRUCTURE',
    title: OBJECTIVE_TITLE.SUPPORT_INFRASTRUCTURE,
    intents: intentsBy.get('SUPPORT_INFRASTRUCTURE') ?? [],
    acceptance: (intentsBy.get('SUPPORT_INFRASTRUCTURE') ?? []).map((i) => i.observableOutcome),
    goals: [],
    teams: ['REFEREE', 'FAILURE_MEMORY', 'IMPROVEMENT', 'EXECUTION', 'OPERATOR', 'OWNER_CHANNEL', 'COORDINATOR'],
    handoffs: [handoffState('H-FINDING-FAILURE', []), handoffState('H-FAILURE-IMPROVEMENT', ['INVESTIGATION_UNACTIONED']), handoffState('H-REPORT-OWNER', ['OWNER_UPDATE_FAILED', 'OWNER_UPDATE_MISSED'])],
    verifiedProgress: verifiedFor('ENGINEERING'),
    findings: supFindings,
    nextTransition: supFindings[0] ? `${supFindings[0].owner ?? 'NO OWNER'}: ${supFindings[0].nextAction}` : 'support systems operating; their activity is not objective progress',
    counts: { RUNNING: 0, WAITING: 0, STALLED: 0, BLOCKED: 0, IDLE: 0 },
  });

  // ---- timelines
  const cycleDurations = (cycle: string): number[] => {
    const out: number[] = [];
    for (const rows of byKey.values()) {
      if (classOfGroup(rows) !== cycleCls(cycle)) continue;
      const inv = rows.filter((x) => x.kind === 'INVESTIGATION').map((x) => x.firstAt).sort()[0];
      const ver = rows.filter((x) => x.kind === 'VERIFIED').map((x) => x.lastAt).sort()[0];
      if (inv && ver && ver > inv) out.push(minutesBetween(inv, ver));
    }
    return out;
  };
  const openDefects = (cycle: string) => [...byKey.values()].filter((rows) => classOfGroup(rows) === cycleCls(cycle) && rows.some((x) => x.kind === 'INVESTIGATION' && x.route === 'ENGINEERING_REPAIR') && !rows.some((x) => x.kind === 'VERIFIED')).length;
  const verified7 = (cycle: string) => r.failures.filter((x) => x.kind === 'VERIFIED' && !!x.failureCode && classOfGroup(groupOf(x)) === cycleCls(cycle) && minutesBetween(x.lastAt, now) <= 7 * day).length;
  const timelines: Timeline[] = [
    { id: 'COORDINATOR_INTEGRATION', title: 'Coordinator implementation / integration', kind: 'FACT', statement: r.lastPassAt ? `operating: last coordinator pass ${r.lastPassAt}` : 'not yet operating on this database (no coordinator pass recorded)', basis: 'project_events COORDINATION_PASS', sampleSize: null, missingMeasurement: null },
    { id: 'SCHEDULING_REPAIR', title: 'Scheduling / execution repair', kind: 'UNSUPPORTED', statement: 'no date: the scheduling-repair program records no milestones in Brain\'s rows that this coordinator can read', basis: 'none in Brain', sampleSize: null, missingMeasurement: 'the scheduling program posting its status through the coordination interface (brain_coordinator post_status, producer EXECUTION) with each verified milestone' },
    readinessTimeline({ id: 'PLANNING_READINESS', title: 'Planning glass-ball readiness', governed: planIntents.length > 0, openDefects: openDefects('PLANNING'), repairCycles: cycleDurations('PLANNING'), verifiedLast7d: verified7('PLANNING'), nowIso: now }),
    readinessTimeline({ id: 'RESEARCH_READINESS', title: 'Research glass-ball readiness', governed: resIntents.length > 0, openDefects: openDefects('RESEARCH'), repairCycles: cycleDurations('RESEARCH'), verifiedLast7d: verified7('RESEARCH'), nowIso: now }),
    ...commercial.slice(0, 6).map((g): Timeline => ({ id: `COMMERCIAL:${g.goalId}`, title: `Commercial goal: ${g.title.slice(0, 60)}`, kind: g.terms.dueAt || g.terms.executionWindowDays ? 'FACT' : 'UNSUPPORTED', statement: g.terms.dueAt ? `the goal's own due date ${g.terms.dueAt.slice(0, 10)}` : g.terms.executionWindowDays ? `the goal's own ${g.terms.executionWindowDays}-day execution window (starts when commercial execution is authorized)` : 'the goal states no date', basis: `workstreams ${g.goalId} (its own row only)`, sampleSize: null, missingMeasurement: g.terms.dueAt || g.terms.executionWindowDays ? null : 'the goal\'s own deadline, if its owner set one' })),
  ];

  // ---- stagnation of the whole operation: activity without any verified outcome
  const anyActivity = r.goals.some((g) => g.planningEventsLastDay > 0);
  const anyOutcome = objectives.some((o) => o.verifiedProgress.length > 0) || r.failures.some((x) => PROGRESS_STATES.has(x.kind) && minutesBetween(x.lastAt, now) <= day);
  const stagnant = anyActivity && !anyOutcome && ordered.some((f) => f.blocksObjective);

  const ownerActions = ordered.filter((f) => f.route?.classification === 'MISSING_INFORMATION_OR_OWNER_AUTHORITY' || f.code === 'NO_ELIGIBLE_OWNER').map((f) => `${f.code}: ${f.detail}`);
  const unknowns = [...r.missing.map((m) => `not read: ${m}`), ...timelines.filter((t) => t.kind === 'UNSUPPORTED').map((t) => `${t.title}: ${t.missingMeasurement ?? t.statement}`)];
  return {
    at: now,
    execution,
    objectives,
    findings: ordered,
    conflicts: reduced.conflicts,
    ignoredEvents: { duplicates: reduced.statuses.reduce((n, s) => n + s.duplicates.length, 0), outOfOrder: reduced.statuses.reduce((n, s) => n + s.outOfOrder.length, 0) },
    refusedClaims,
    unknowns,
    ownerActions,
    timelines,
    stagnant,
  };
}

// -------------------------------------------------------------------------------------------- the report

export interface ReportSnapshot {
  at: string;
  findings: Record<string, FindingStage>;
  counts: Record<string, Record<string, number>>;
}

export function snapshotOf(view: CoordinatorView): ReportSnapshot {
  return {
    at: view.at,
    findings: Object.fromEntries(view.findings.map((f) => [f.key, f.stage])),
    counts: Object.fromEntries(view.objectives.map((o) => [o.objectiveClass, o.counts])),
  };
}

/** What changed since the previous report: new findings, findings that moved, findings that cleared, counts that moved. */
export function changesSince(view: CoordinatorView, prev: ReportSnapshot | null): string[] {
  if (!prev) return ['first coordinator report: no previous report to compare with'];
  const out: string[] = [];
  for (const f of view.findings) {
    const was = prev.findings[f.key];
    if (!was) out.push(`NEW ${f.severity} ${f.code} (${f.goalId ?? f.subject}) → ${f.owner ?? 'NO OWNER'}`);
    else if (was !== f.stage) out.push(`${f.code} (${f.goalId ?? f.subject}): ${was} → ${f.stage}`);
  }
  const nowKeys = new Set(view.findings.map((f) => f.key));
  for (const [k, stage] of Object.entries(prev.findings)) if (!nowKeys.has(k)) out.push(`CLEARED ${k.split(':')[0]} (${k.split(':')[1]}) — was ${stage}; its condition no longer holds`);
  for (const o of view.objectives) {
    const before = prev.counts[o.objectiveClass];
    if (!before) continue;
    const moved = (Object.keys(o.counts) as (keyof ObjectiveView['counts'])[]).filter((k) => (before[k] ?? 0) !== o.counts[k]).map((k) => `${k.toLowerCase()} ${before[k] ?? 0}→${o.counts[k]}`);
    if (moved.length) out.push(`${o.objectiveClass}: ${moved.join(', ')}`);
  }
  return out.length ? out : ['nothing changed since the previous report'];
}

const intentLabel = (i: IntentReading): string => `${i.intentId} v${i.version} (${i.digest.slice(0, 8)})`;

/**
 * Render the owner report. Facts, derived conclusions, forecasts and unknowns are labelled; routine detail is kept
 * short and the full audit is one call away. Bad news first: what blocks an objective, then what needs the owner.
 */
export function renderCoordinatorReport(view: CoordinatorView, opts: { prev: ReportSnapshot | null; cadence: Cadence; periodEnd: string; deliveryLine: string | null; serving?: ExecutionReadings['serving']; pools?: PoolReadingLite[] | null; poolsAge?: string | null; executionWindowMin?: number; lifecycle?: CoordinatorReadings['lifecycle'] }): { subject: string; text: string } {
  const L: string[] = [];
  const crit = view.findings.filter((f) => f.severity === 'CRITICAL' || f.severity === 'HIGH').length;
  const subject = `BRAIN COORDINATOR — ${opts.periodEnd.slice(0, 16).replace('T', ' ')} UTC — ${view.findings.length} open problem(s)${crit ? `, ${crit} high` : ''}`;
  L.push(subject);
  L.push(`Cadence: every ${opts.cadence.intervalMinutes} min (${opts.cadence.source === 'IMPLEMENTATION_DEFAULT' ? 'implementation default, not an owner requirement' : opts.cadence.source === 'OWNER' ? 'set by the owner' : 'owner-selected, preserved'}). Labels: [FACT] read from rows; [DERIVED] the coordinator's conclusion; [FORECAST] measured projection; [UNKNOWN] not established.`);
  if (opts.deliveryLine) L.push(opts.deliveryLine);
  L.push(opts.serving ? `[FACT] Serving: revision ${opts.serving.revision ? opts.serving.revision.slice(0, 12) : 'unknown'}, Brain process ${opts.serving.instanceId ?? 'unknown'} (up since ${opts.serving.startedAt ?? '—'}, liveness ${opts.serving.aliveAt ?? '—'}).` : '[UNKNOWN] Serving revision and process not read.');
  L.push('');
  L.push('OWNER ACTION NEEDED');
  L.push(view.ownerActions.length ? view.ownerActions.slice(0, 5).map((a) => `- ${a}`).join('\n') : '- none: every open problem has a responsible owner in Brain');
  L.push('');
  L.push('CHANGED SINCE LAST REPORT');
  for (const c of changesSince(view, opts.prev).slice(0, 10)) L.push(`- ${c}`);
  for (const o of view.objectives) {
    L.push('');
    L.push(o.title);
    if (o.objectiveClass === 'COMMERCIAL_GOAL') {
      L.push(`[FACT] ${o.goals.length} live commercial goal(s), each under its own terms (not glass-ball progress):`);
      for (const g of o.goals.slice(0, 6)) L.push(`- ${g.title.slice(0, 70)} (${g.goalId}): ${g.state.toLowerCase()} — ${g.detail}`);
      if (o.goals.length > 6) L.push(`- … ${o.goals.length - 6} more (running ${o.counts.RUNNING}, idle ${o.counts.IDLE}) in the full status`);
      for (const f of o.findings.slice(0, 4)) L.push(`- [DERIVED] ${f.severity} ${f.code} [${f.goalId ?? '-'}]: ${f.detail.slice(0, 200)} → ${f.owner ?? 'NO ELIGIBLE OWNER'}, ${f.stage}`);
      continue;
    }
    L.push(o.intents.length ? `Governing: ${o.intents.map(intentLabel).join('; ')}` : '[FACT] Governing: NONE REGISTERED');
    if (o.acceptance[0]) L.push(`Outcome: "${o.acceptance[o.acceptance.length - 1]!.slice(0, 260)}"`);
    if (o.goals.length) L.push(`[FACT] ${o.goals.length} workflow(s): running ${o.counts.RUNNING}, waiting ${o.counts.WAITING}, stalled ${o.counts.STALLED}, blocked ${o.counts.BLOCKED}, idle ${o.counts.IDLE}`);
    const ex = view.execution?.find((e) => e.objectiveClass === o.objectiveClass);
    if (ex) for (const line of renderExecution(ex, opts.executionWindowMin ?? 60)) L.push(line);
    else if (o.objectiveClass !== 'SUPPORT_INFRASTRUCTURE') L.push('[UNKNOWN] Execution: the work queue was not read for this report.');
    L.push(o.verifiedProgress.length ? `[FACT] Verified progress (24 h): ${o.verifiedProgress.slice(0, 4).join('; ')}` : '[FACT] Verified progress (24 h): none');
    if (o.objectiveClass === 'RESEARCH_SYSTEM') L.push(renderScreening(o.screening ?? null));
    const missed = o.handoffs.filter((h) => h.state === 'MISSED');
    if (missed.length) L.push(`[DERIVED] Missed handoffs: ${missed.map((h) => `${h.id} (${h.evidence})`).join('; ')}`);
    if (o.findings.length) {
      L.push(`[DERIVED] Problems (${o.findings.length}), most consequential first:`);
      for (const f of o.findings.slice(0, 5)) L.push(`- ${f.severity} ${f.code}${f.goalId ? ` [${f.goalId}]` : ''}: ${f.detail.slice(0, 220)} → ${f.owner ?? 'NO ELIGIBLE OWNER'}, ${f.stage}`);
      if (o.findings.length > 5) L.push(`- … ${o.findings.length - 5} more in the full audit`);
    } else L.push('[DERIVED] Problems: none open');
    L.push(`Next: ${o.nextTransition.slice(0, 240)}`);
  }
  if (opts.lifecycle) {
    const lc = opts.lifecycle;
    L.push('');
    L.push(`SHARED EXECUTION [FACT, execution owner's lifecycle reading ${lc.readAt}]`);
    L.push(`- Claude-routine work: ${lc.routineWork.ready} ready, ${lc.routineWork.dueIntents} due to fire, ${lc.routineWork.awaitingArrival} fired and awaiting arrival, ${lc.routineWork.running} running, ${lc.routineWork.recovering} recovering (lease expired).`);
    for (const d of lc.routineWork.deferred.slice(0, 4)) L.push(`- Deferred: ${d.intents} intent(s) ${d.disposition} on ${d.refusal}; next transition: ${d.nextTransitionOwner}.`);
    L.push(`- Research hand-offs: ${lc.handoffs.packetsAwaitingAdvance} packet(s) owed an advance, ${lc.handoffs.packetsPastSweepWindow} past the ${lc.handoffs.sweepWindowMinutes}-min sweep window${lc.handoffs.packetsPastSweepWindow ? ' (a missed wake-up: a defect)' : ''}.`);
    if (lc.supervision.stale) L.push('- Supervision: STALE — a supervising loop stopped (see the lifecycle reading).');
  }
  if (opts.pools && opts.pools.length) {
    L.push('');
    L.push(`SHARED CAPACITY [FACT, ${opts.poolsAge ?? 'age unknown'}] — each pool is a different thing; none is a count of servers:`);
    const meaning: Record<string, string> = { ROUTINES: 'Claude routines (cloud sessions; leased bins / configured fleet target)', FREE_LANE: 'server workers in the Brain process (leased items / controller target)', RESEARCH_SLOTS: 'research grant slots (a permission limit, not workers)', FACTORY: 'Factory stages on routine surfaces' };
    for (const p of opts.pools) L.push(`- ${p.pool}: ${meaning[p.pool] ?? p.pool} — ${p.waiting} waiting${p.idle ? ', idle beside waiting work (the pool\'s own reading; a starvation is concluded only from the execution lines above)' : ''}`);
  }
  L.push('');
  L.push('TIMELINES');
  for (const t of view.timelines.slice(0, 8)) L.push(`- [${t.kind === 'UNSUPPORTED' ? 'UNKNOWN' : t.kind}] ${t.title}: ${t.statement} (basis: ${t.basis}${t.sampleSize != null ? `, n=${t.sampleSize}` : ''})`);
  if (view.refusedClaims.length) {
    L.push('');
    L.push('CLAIMS NOT COUNTED');
    for (const c of view.refusedClaims.slice(0, 5)) L.push(`- ${c.eventId}: ${c.reason}`);
  }
  if (view.stagnant) {
    L.push('');
    L.push('[DERIVED] STAGNATION: work is active but no outcome was verified in the last 24 h while problems block an objective. Activity is not progress.');
  }
  const unknowns = view.unknowns.slice(0, 6);
  if (unknowns.length) {
    L.push('');
    L.push('UNKNOWN');
    for (const u of unknowns) L.push(`- ${u.slice(0, 260)}`);
  }
  L.push('');
  L.push('Full audit and evidence: brain_coordinator {action: "audit"}; one finding: {action: "finding", key}. Ask anything: {action: "status", objective}.');
  return { subject, text: L.join('\n') };
}

/** Consolidated escalation text for consequential findings (one notice per finding key, sent once). */
/** The research screening line: a measured count from the rows, or UNKNOWN when they were not read. */
export function renderScreening(s: ScreeningSummary | null): string {
  if (!s) return '[UNKNOWN] Screening decisions (24 h): RESEARCH_BRANCH_RETIRED rows were not read for this report.';
  if (!s.total) return `[FACT] Screening decisions (${s.windowHours} h): none recorded (RESEARCH_BRANCH_RETIRED).`;
  const crit = Object.entries(s.byCriterion).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
  const who = Object.entries(s.byDecider).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
  return `[FACT] Screening decisions (${s.windowHours} h): ${s.total} research branch(es) retired with a recorded criterion (${crit}; decided by ${who})${s.undocumented ? `, ${s.undocumented} without a criterion or rationale` : ''}${s.examples.length ? `. e.g. ${s.examples.join('; ')}` : ''}. A screen is a decision, not verified progress.`;
}

export function renderEscalation(f: Finding): { subject: string; text: string } {
  const subject = `BRAIN COORDINATOR — ESCALATION: ${f.code}${f.goalId ? ` (${f.goalId})` : ''}`;
  const text = [subject, `Severity: ${f.severity}. Objective: ${OBJECTIVE_TITLE[f.objectiveClass]}.`, `[FACT] ${f.detail}`, `Evidence: ${f.evidence.slice(0, 5).join('; ')}`, `Responsible: ${f.owner ?? 'NO ELIGIBLE OWNER (capability gap)'} — stage ${f.stage}.`, `Next: ${f.nextAction}`, `Resolved when: ${f.resolutionCondition}`, `Full record: brain_coordinator {action: "finding", key: "${f.key}"}`].join('\n');
  return { subject, text };
}

/** Whether a finding must reach the owner promptly rather than in the routine report. */
export function shouldEscalate(f: Finding, nowIso: string, cadence: Cadence): boolean {
  if (f.stage === 'VERIFIED' || f.stage === 'CONDITION_CLEARED') return false;
  if (f.code === 'NO_ELIGIBLE_OWNER') return true;
  if (f.route?.classification === 'MISSING_INFORMATION_OR_OWNER_AUTHORITY') return true;
  if (f.route?.escalate) return true;
  // A coordinator silence is a recoverable fault the supervisor restarts (2026-12-02: a deploy window's 30-min gap reached
  // the owner as an escalation); it becomes the owner's business only when it outlives two report periods.
  if (f.code === 'COORDINATOR_INACTIVE') return f.since != null && minutesBetween(f.since, nowIso) > 2 * cadence.intervalMinutes;
  // An unresolved critical finding that has outlived two report periods is consequential.
  return f.severity === 'CRITICAL' && f.since != null && minutesBetween(f.since, nowIso) > 2 * cadence.intervalMinutes;
}

// ------------------------------------------------------------------------------------- execution chain (release 02)

/**
 * The actual execution behind each glass ball (owner, 2026-12-01, coordinator release 02): which workers hold which
 * work, their heartbeats, what they finished or failed in the window, queue waits and execution durations, and why
 * waiting work is not starting. Read from `work_items`, `work_leases` and `workers` — the rows every executor already
 * writes — and kept per glass ball by work type (RESEARCH_* is research; PLAN_* is planning).
 */
export type ExecutorKind = 'SERVER_WORKER' | 'OPERATOR' | 'ROUTINE_OR_EXTERNAL';

export interface ExecutionItemRow { workType: string; state: 'QUEUED' | 'LEASED'; workerId: string | null; n: number; oldestAvailableAt: string | null; oldestCreatedAt: string | null; lastHeartbeatAt: string | null; backoff: number; exhausted: number; staleLeases: number }
export interface ExecutionLeaseRow { workType: string; workerId: string; outcome: string | null; claimedAt: string; endedAt: string; createdAt: string }
export interface ExecutionReadings {
  readAt: string;
  windowStart: string;
  items: ExecutionItemRow[];
  leases: ExecutionLeaseRow[];
  workerNames: Record<string, string>;
  serving: { revision: string | null; instanceId: string | null; startedAt: string | null; aliveAt: string | null } | null;
}

export const executorKind = (name: string | null | undefined): ExecutorKind =>
  !name ? 'ROUTINE_OR_EXTERNAL' : /^free-lane/.test(name) ? 'SERVER_WORKER' : /operator/.test(name) ? 'OPERATOR' : 'ROUTINE_OR_EXTERNAL';

export const glassBallOfWork = (workType: string): 'PLANNING_SYSTEM' | 'RESEARCH_SYSTEM' | 'SUPPORT_INFRASTRUCTURE' =>
  /^RESEARCH_/.test(workType) ? 'RESEARCH_SYSTEM' : /^PLAN_/.test(workType) ? 'PLANNING_SYSTEM' : 'SUPPORT_INFRASTRUCTURE';

export interface WorkerReading {
  workerId: string;
  name: string;
  kind: ExecutorKind;
  leasedNow: number;
  lastHeartbeatAt: string | null;
  heartbeatAgeMin: number | null;
  completed: number;
  failed: number;
  other: number;
  medianExecMin: number | null;
}

export interface ExecutionView {
  objectiveClass: 'PLANNING_SYSTEM' | 'RESEARCH_SYSTEM' | 'SUPPORT_INFRASTRUCTURE';
  workers: WorkerReading[];
  ready: number;
  backoff: number;
  exhausted: number;
  leased: number;
  staleLeases: number;
  oldestReadyWaitMin: number | null;
  completed: number;
  failed: number;
  medianQueueWaitMin: number | null;
  medianExecMin: number | null;
  /** Why ready work is not starting, read from the rows; null when nothing ready waits. */
  waitingBecause: string | null;
  /** The executor kinds that took this glass ball's work in the window: the path that is actually active. */
  activePaths: ExecutorKind[];
}

/** Ready work older than this beside an idle, healthy, capable server worker is an execution defect, not a backlog. */
export const DISPATCH_EXPECTATION_MIN = 60;
/** A lease whose heartbeat is older than this is not "running": its state is unknown. */
export const HEARTBEAT_STALE_MIN = 15;

export function deriveExecution(x: ExecutionReadings, pools: readonly PoolReadingLite[] = [], lifecycle: CoordinatorReadings['lifecycle'] = null): ExecutionView[] {
  const freeLane = pools.find((p) => p.pool === 'FREE_LANE');
  const now = x.readAt;
  const out: ExecutionView[] = [];
  for (const cls of ['PLANNING_SYSTEM', 'RESEARCH_SYSTEM', 'SUPPORT_INFRASTRUCTURE'] as const) {
    const items = x.items.filter((r) => glassBallOfWork(r.workType) === cls);
    const leases = x.leases.filter((r) => glassBallOfWork(r.workType) === cls);
    const byWorker = new Map<string, WorkerReading>();
    const ensure = (id: string): WorkerReading => {
      const name = x.workerNames[id] ?? id;
      return byWorker.get(id) ?? byWorker.set(id, { workerId: id, name, kind: executorKind(name), leasedNow: 0, lastHeartbeatAt: null, heartbeatAgeMin: null, completed: 0, failed: 0, other: 0, medianExecMin: null }).get(id)!;
    };
    for (const r of items) {
      if (r.state !== 'LEASED' || !r.workerId) continue;
      const w = ensure(r.workerId);
      w.leasedNow += r.n;
      if (r.lastHeartbeatAt && (!w.lastHeartbeatAt || r.lastHeartbeatAt > w.lastHeartbeatAt)) w.lastHeartbeatAt = r.lastHeartbeatAt;
    }
    const execByWorker = new Map<string, number[]>();
    for (const l of leases) {
      const w = ensure(l.workerId);
      const o = (l.outcome ?? '').toUpperCase();
      if (/COMPLET|DONE|SUCCE/.test(o)) w.completed += 1;
      else if (/FAIL|ERROR|EXPIRE|LOST/.test(o)) w.failed += 1;
      else w.other += 1;
      (execByWorker.get(l.workerId) ?? execByWorker.set(l.workerId, []).get(l.workerId)!).push(minutesBetween(l.claimedAt, l.endedAt));
    }
    for (const w of byWorker.values()) {
      w.medianExecMin = quantiles(execByWorker.get(w.workerId) ?? []).median;
      w.heartbeatAgeMin = w.lastHeartbeatAt ? Math.round(minutesBetween(w.lastHeartbeatAt, now)) : null;
    }
    const queued = items.filter((r) => r.state === 'QUEUED');
    const backoff = queued.reduce((n, r) => n + r.backoff, 0);
    const exhausted = queued.reduce((n, r) => n + r.exhausted, 0);
    const ready = queued.reduce((n, r) => n + r.n, 0) - backoff - exhausted;
    const oldest = queued.map((r) => r.oldestAvailableAt).filter((v): v is string => !!v && v <= now).sort()[0] ?? null;
    const workers = [...byWorker.values()].sort((a, b) => b.leasedNow - a.leasedNow || b.completed - a.completed);
    const completed = workers.reduce((n, w) => n + w.completed, 0);
    const failed = workers.reduce((n, w) => n + w.failed, 0);
    const waits = leases.map((l) => minutesBetween(l.createdAt, l.claimedAt)).filter((m) => m >= 0);
    const execs = leases.map((l) => minutesBetween(l.claimedAt, l.endedAt)).filter((m) => m >= 0);
    const staleLeases = items.reduce((n, r) => n + r.staleLeases, 0);
    const oldestReadyWaitMin = oldest ? Math.round(minutesBetween(oldest, now)) : null;
    let waitingBecause: string | null = null;
    if (ready > 0) {
      const healthyIdleServer = workers.filter((w) => w.kind === 'SERVER_WORKER' && w.leasedNow === 0 && (w.completed + w.failed) > 0);
      // A server worker between two items is not idle capacity: the free lane's own controller decides how many run,
      // and its pool says whether it is holding (2026-12-02, production: "holding" under database contention read as
      // starvation). Starvation needs the owning pool idle too.
      const laneIdle = !!freeLane && freeLane.idle > 0;
      const routineHeld = (lifecycle?.routineWork.deferred ?? []).filter((d) => d.intents > 0).sort((a, b) => b.intents - a.intents)[0];
      if ((oldestReadyWaitMin ?? 0) <= DISPATCH_EXPECTATION_MIN) waitingBecause = `within the dispatch expectation (oldest ready ${oldestReadyWaitMin ?? 0} min ≤ ${DISPATCH_EXPECTATION_MIN} min): a backlog, not a starvation`;
      else if (healthyIdleServer.length && !laneIdle && freeLane) waitingBecause = `the free lane's controller is holding its server workers (${(freeLane.because ?? 'its own reading').slice(0, 160)}): a throttle owned by the execution owner, not a starvation`;
      else if (healthyIdleServer.length && !freeLane) waitingBecause = `server worker(s) ${healthyIdleServer.map((w) => w.name).join(', ')} hold no lease at this instant, but the free lane's pool was not read: not concluded a starvation`;
      else if (healthyIdleServer.length) waitingBecause = `ready work waits ${oldestReadyWaitMin} min beside idle server worker(s) ${healthyIdleServer.map((w) => w.name).join(', ')} that completed this glass ball's work in the window: eligible-work starvation`;
      else if (workers.some((w) => w.leasedNow > 0)) waitingBecause = `every worker that took this work holds a lease (${workers.filter((w) => w.leasedNow > 0).map((w) => `${w.name} ×${w.leasedNow}`).join(', ')}): busy, not starved`;
      else waitingBecause = `no worker took this glass ball's work in the window: no active executor${routineHeld ? `; the execution owner holds ${routineHeld.intents} routine dispatch intent(s) ${routineHeld.disposition} on ${routineHeld.refusal} — next transition: ${routineHeld.nextTransitionOwner}` : ' (the queue waits for a path to be enabled or to claim it)'}`;
    }
    out.push({
      objectiveClass: cls,
      workers,
      ready: Math.max(0, ready),
      backoff,
      exhausted,
      leased: items.filter((r) => r.state === 'LEASED').reduce((n, r) => n + r.n, 0),
      staleLeases,
      oldestReadyWaitMin,
      completed,
      failed,
      medianQueueWaitMin: quantiles(waits).median,
      medianExecMin: quantiles(execs).median,
      waitingBecause,
      activePaths: [...new Set(workers.filter((w) => w.completed + w.failed + w.leasedNow > 0).map((w) => w.kind))],
    });
  }
  return out;
}

const fmtMin = (m: number | null): string => (m === null ? 'n/a' : m < 60 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`);

/** The execution lines of one glass ball for the owner report: workers, heartbeats, outcomes, waits, why waiting. */
export function renderExecution(e: ExecutionView, windowMin: number): string[] {
  const L: string[] = [];
  const kinds: Record<ExecutorKind, string> = { SERVER_WORKER: 'server worker in the Brain process', OPERATOR: 'operator (Hermes)', ROUTINE_OR_EXTERNAL: 'Claude routine or external session' };
  L.push(`[FACT] Execution (work_items / work_leases, last ${windowMin} min): ${e.completed} completed, ${e.failed} failed; ${e.leased} leased now${e.staleLeases ? ` (${e.staleLeases} with no heartbeat for ${HEARTBEAT_STALE_MIN}+ min: state unknown, not counted as running)` : ''}; queue: ${e.ready} ready, ${e.backoff} in backoff, ${e.exhausted} out of attempts; median wait ${fmtMin(e.medianQueueWaitMin)}, median execution ${fmtMin(e.medianExecMin)}.`);
  L.push(e.activePaths.length ? `[FACT] Active path(s): ${e.activePaths.map((k) => kinds[k]).join('; ')}.` : '[FACT] Active path(s): none took this work in the window.');
  for (const w of e.workers.slice(0, 6)) L.push(`- ${w.name} (${kinds[w.kind]}): ${w.leasedNow} leased, heartbeat ${w.heartbeatAgeMin === null ? 'n/a' : `${w.heartbeatAgeMin} min ago`}; ${w.completed} done / ${w.failed} failed${w.medianExecMin !== null ? `, median ${fmtMin(w.medianExecMin)}` : ''}`);
  if (e.waitingBecause) L.push(`[DERIVED] Waiting work: ${e.waitingBecause}.`);
  return L;
}
