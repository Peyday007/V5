/**
 * The shared coordinator's service (§129; owner, 2026-12-01, objectives/programs/coordinator/release-01.md).
 *
 * It reads the rows the existing owners keep and derives the coordinated view (`domain/coordinator.ts`); it acts only
 * through those owners:
 *   - a finding goes to failure memory (`reportFailure`), which investigates and routes it — the coordinator never
 *     investigates;
 *   - a repair or dependency that completed without its workflow resuming is resumed through the planning owner
 *     (`continuePlanning`), and the resumption is recorded;
 *   - the owner report and escalations are owner notices (`ownerNotices.ts`), announced by the scheduled task bound
 *     to the owner's own Claude Code conversation (the owner's channel since 2026-11-13).
 *
 * It runs as one pass of the Russell tick (the existing execution foundation; no new scheduler). Its schedule is
 * derived from its own rows — the last pass, the last report period, the cadence row — so a restart resumes exactly
 * where it was, a period's report is generated once whatever the number of passes, and nothing is caught up in a
 * flood. The rows it writes are append-only `project_events` on the owner's anchor project: COORDINATION_FINDING (a
 * finding routed), COORDINATION_RESUME (a resumption requested), COORDINATION_STATUS (a team's posted status),
 * COORDINATION_CADENCE (a cadence set), COORDINATION_PASS (one per pass, its heartbeat). Task state stays with its owners.
 */
import { getDb } from '../../db/database.ts';
import { recordEvent } from '../../repos/events.ts';
import {
  EXISTING_OWNER_CADENCE,
  STATUS_SCHEMA,
  deliveryCron,
  deliveryState,
  deriveView,
  escalationNoticeId,
  renderCoordinatorReport,
  renderEscalation,
  reportNoticeId,
  reportPeriod,
  shouldEscalate,
  snapshotOf,
  validateInterval,
  validateStatusEvent,
  type Cadence,
  type CoordinatorReadings,
  type CoordinatorView,
  type DeliveryStatus,
  type FailureKind,
  type FailureReading,
  type Finding,
  type GoalReading,
  type NoticeReading,
  type ReportSnapshot,
  type TeamStatusEventV1,
} from '../../domain/coordinator.ts';

export const COORDINATION_EVENTS = {
  finding: 'COORDINATION_FINDING',
  resume: 'COORDINATION_RESUME',
  status: 'COORDINATION_STATUS',
  cadence: 'COORDINATION_CADENCE',
  pass: 'COORDINATION_PASS',
} as const;

/** How often the coordinator re-derives its view and routes what changed. Its report follows the cadence. */
export const COORDINATOR_PASS_MS = 10 * 60_000;
/** The read window for history: long enough for a repair cycle, short enough to stay cheap. */
const HISTORY_DAYS = 14;
/** A pass that reads longer than this stops reading and reports what it did not read (PARTIAL), never blocks the tick. */
export const COORDINATOR_READ_BUDGET_MS = 45_000;
/** Codes the coordinator shows but does not route, because their owner already records them itself. */
const SHOWN_NOT_ROUTED = new Set(['IDLE_BESIDE_WORK', 'OWNER_UPDATE_UNKNOWN', 'VERIFICATION_PENDING']);

const isoDaysAgo = (nowMs: number, d: number): string => new Date(nowMs - d * 86_400_000).toISOString();
const PLANNING_PROGRESS = ['PLANNING_REVISION', 'PLANNING_CHECK', 'PLANNING_REVIEW', 'PLANNING_FINAL'];
const PLANNING_ANY = ['PLANNING_CONTRACT', 'PLANNING_INVALIDATED', 'PLANNING_CONTRIBUTION', 'PLANNING_BRAIN_RUN', 'PLANNING_REVISION', 'PLANNING_CHECK', 'PLANNING_REVIEW', 'PLANNING_FINAL', 'PLANNING_RESEARCH', 'PLANNING_CONTINUATION', 'PLANNING_STOP_REVIEW'];

/**
 * The owner's anchor project: the project of the goal the owner's hourly report is about, the one the owner's delivery
 * task reads notices from. Every coordination row is on it, so every read is one indexed (project, type, time) range.
 */
export async function coordinatorAnchor(): Promise<string | null> {
  const { REPORT_GOAL_ID } = await import('../operator/operationsReport.ts');
  const goal = await getDb().get<{ project_id: string | null; target_project_id: string | null }>('SELECT project_id, target_project_id FROM workstreams WHERE id = ?', [REPORT_GOAL_ID]);
  return goal?.target_project_id ?? goal?.project_id ?? (await getDb().get<{ id: string }>('SELECT id FROM projects ORDER BY created_at LIMIT 1', []))?.id ?? null;
}

async function anchorEvents(anchor: string, type: string, sinceIso: string, limit: number): Promise<{ entity_id: string | null; payload: string; created_at: string }[]> {
  return getDb().all<{ entity_id: string | null; payload: string; created_at: string }>(
    `SELECT entity_id, payload, created_at FROM project_events WHERE project_id = ? AND event_type = ? AND created_at >= ? ORDER BY created_at DESC LIMIT ?`,
    [anchor, type, sinceIso, limit],
  );
}

const parse = (s: string): Record<string, unknown> => {
  try { return JSON.parse(s) as Record<string, unknown>; } catch { return {}; }
};

// ----------------------------------------------------------------------------------------------- cadence

export async function readCadence(anchor: string): Promise<Cadence> {
  const row = (await anchorEvents(anchor, COORDINATION_EVENTS.cadence, '1970-01-01T00:00:00.000Z', 1))[0];
  if (!row) return EXISTING_OWNER_CADENCE;
  const p = parse(row.payload);
  const v = validateInterval(p['intervalMinutes']);
  if (!v.ok) return EXISTING_OWNER_CADENCE;
  const source = p['source'] === 'OWNER' ? 'OWNER' : p['source'] === 'IMPLEMENTATION_DEFAULT' ? 'IMPLEMENTATION_DEFAULT' : 'OWNER_EXISTING';
  return { intervalMinutes: v.minutes, source, basis: String(p['basis'] ?? ''), setAt: row.created_at };
}

/**
 * Set the reporting cadence (30 minutes, hourly, or any whole number of minutes in range). Append-only: the newest row
 * governs, every earlier one stays. Only a person's request is recorded as OWNER; nothing in Brain sets one by itself.
 */
export async function setCadence(input: { intervalMinutes: unknown; setBy: string; basis: string }): Promise<{ cadence: Cadence; deliveryCron: ReturnType<typeof deliveryCron> } | { refused: string }> {
  const v = validateInterval(input.intervalMinutes);
  if (!v.ok) return { refused: v.reason };
  const anchor = await coordinatorAnchor();
  if (!anchor) return { refused: 'no project to record the cadence on' };
  await recordEvent({ projectId: anchor, entityType: 'PROJECT', entityId: 'coordinator.cadence', eventType: COORDINATION_EVENTS.cadence, payload: { intervalMinutes: v.minutes, source: 'OWNER', setBy: input.setBy.slice(0, 120), basis: input.basis.slice(0, 500) } });
  return { cadence: await readCadence(anchor), deliveryCron: deliveryCron(v.minutes) };
}

// ------------------------------------------------------------------------------------------ team status

/** Record a team's status through the versioned interface. A re-posted event id is stored once. */
export async function postTeamStatus(raw: unknown, by: string): Promise<{ stored: boolean; duplicate: boolean; event: TeamStatusEventV1 } | { refused: string[] }> {
  const { event, problems } = validateStatusEvent(raw);
  if (!event) return { refused: problems };
  const anchor = await coordinatorAnchor();
  if (!anchor) return { refused: ['no project to record the status on'] };
  const entityId = `coord-status.${event.producer}.${event.eventId}`.slice(0, 180);
  const existing = await getDb().get<{ id: string }>(`SELECT id FROM project_events WHERE entity_type = 'PROJECT' AND entity_id = ? AND event_type = ? LIMIT 1`, [entityId, COORDINATION_EVENTS.status]);
  if (existing) return { stored: false, duplicate: true, event };
  await recordEvent({ projectId: anchor, entityType: 'PROJECT', entityId, eventType: COORDINATION_EVENTS.status, payload: { ...event, postedBy: by.slice(0, 120) } });
  return { stored: true, duplicate: false, event };
}

// --------------------------------------------------------------------------------------------- readings

let readDeadline = Number.POSITIVE_INFINITY;
async function safe<T>(fallback: T, read: () => Promise<T>, missing: string[], what: string): Promise<T> {
  if (Date.now() > readDeadline) {
    missing.push(`${what} (skipped: the coordinator's read budget ran out)`);
    return fallback;
  }
  try {
    return await read();
  } catch (error) {
    missing.push(`${what} (could not be read: ${String((error as Error)?.message ?? error).slice(0, 120)})`);
    return fallback;
  }
}

async function readGoals(nowMs: number): Promise<GoalReading[]> {
  const rows = await getDb().all<{ id: string; title: string; purpose: string; project_id: string | null; target_project_id: string | null; paused_at: string | null; target_amount_cents: number | null; target_currency: string | null; capital_ceiling_cents: number | null; due_at: string | null; execution_window_days: number | null }>(
    `SELECT id, title, purpose, project_id, target_project_id, paused_at, target_amount_cents, target_currency, capital_ceiling_cents, due_at, execution_window_days
       FROM workstreams WHERE archived_at IS NULL AND cancelled_at IS NULL ORDER BY updated_at DESC LIMIT 200`,
    [],
  );
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => '?').join(', ');
  const since = isoDaysAgo(nowMs, HISTORY_DAYS);
  const dayAgo = isoDaysAgo(nowMs, 1);
  const agg = await getDb().all<{ workstream_id: string; kind: string; last_at: string; n_day: number }>(
    `SELECT workstream_id, kind, MAX(created_at) AS last_at, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS n_day
       FROM workstream_events WHERE workstream_id IN (${marks}) AND created_at >= ? AND kind IN (${[...PLANNING_ANY, 'RESEARCH_FUNNEL_PASS'].map(() => '?').join(', ')})
      GROUP BY workstream_id, kind`,
    [dayAgo, ...ids, since, ...PLANNING_ANY, 'RESEARCH_FUNNEL_PASS'],
  );
  const contracts = new Set((await getDb().all<{ workstream_id: string }>(`SELECT DISTINCT workstream_id FROM workstream_events WHERE workstream_id IN (${marks}) AND kind = 'PLANNING_CONTRACT'`, ids)).map((r) => r.workstream_id));
  const funnel = await getDb().all<{ workstream_id: string; detail: string; created_at: string }>(
    `SELECT workstream_id, detail, created_at FROM workstream_events WHERE workstream_id IN (${marks}) AND kind = 'RESEARCH_FUNNEL_PASS' AND created_at >= ? ORDER BY created_at DESC LIMIT 600`,
    [...ids, isoDaysAgo(nowMs, 3)],
  );
  return rows.map((g): GoalReading => {
    const mine = agg.filter((a) => a.workstream_id === g.id);
    const lastOf = (kinds: string[]) => mine.filter((a) => kinds.includes(a.kind)).map((a) => a.last_at).sort().at(-1) ?? null;
    const passes = funnel.filter((f) => f.workstream_id === g.id);
    const readyOf = (d: string) => (Array.isArray(parse(d)['ready']) ? (parse(d)['ready'] as unknown[]).length : 0);
    const lastReady = passes.find((p) => readyOf(p.detail) > 0);
    return {
      goalId: g.id,
      title: g.title,
      purpose: g.purpose,
      projectId: g.target_project_id ?? g.project_id,
      live: true,
      paused: !!g.paused_at,
      terms: { targetAmountCents: g.target_amount_cents, currency: g.target_currency, capitalCeilingCents: g.capital_ceiling_cents, dueAt: g.due_at, executionWindowDays: g.execution_window_days },
      hasPlanningContract: contracts.has(g.id),
      lastPlanningEventAt: lastOf(PLANNING_ANY),
      lastPlanningProgressAt: lastOf(PLANNING_PROGRESS),
      lastPlanningWorkAt: lastOf([...PLANNING_PROGRESS, 'PLANNING_RESEARCH', 'PLANNING_CONTINUATION', 'PLANNING_BRAIN_RUN', 'PLANNING_CONTRIBUTION']),
      planningEventsLastDay: mine.filter((a) => PLANNING_ANY.includes(a.kind)).reduce((n, a) => n + Number(a.n_day ?? 0), 0),
      publishedPlanAt: lastOf(['PLANNING_FINAL']),
      lastFunnelPassAt: lastOf(['RESEARCH_FUNNEL_PASS']),
      lastFunnelReady: passes[0] ? readyOf(passes[0].detail) : 0,
      lastFunnelReadyAt: lastReady?.created_at ?? null,
    };
  });
}

async function readFailures(nowMs: number): Promise<FailureReading[]> {
  const { flushChecks } = await import('../../repos/failureMemory.ts');
  await flushChecks().catch(() => undefined);
  const rows = await getDb().all<{ kind: string; mechanism_id: string | null; cycle: string; goal_id: string | null; classification: string | null; failure_code: string | null; detail: string | null; signature: string; first_at: string; last_at: string }>(
    `SELECT kind, mechanism_id, cycle, goal_id, classification, failure_code, detail, signature, first_at, last_at FROM failure_events
      WHERE last_at >= ? AND kind IN ('DETECTED', 'INVESTIGATION', 'REPAIRED', 'RESUMED', 'VERIFIED', 'REOPENED', 'FALSE_POSITIVE')
      ORDER BY last_at DESC LIMIT 4000`,
    [isoDaysAgo(nowMs, HISTORY_DAYS)],
  );
  return rows.map((r) => ({
    goalId: r.goal_id,
    mechanismId: r.mechanism_id,
    failureCode: r.failure_code,
    cycle: r.cycle,
    kind: r.kind as FailureKind,
    classification: r.classification,
    route: String(parse(r.signature)['route'] ?? '') || null,
    detail: r.detail,
    firstAt: r.first_at,
    lastAt: r.last_at,
  }));
}

async function readNotices(anchor: string, nowMs: number): Promise<NoticeReading[]> {
  const { OWNER_NOTICE_EVENTS } = await import('../ownerNotices.ts');
  const out = new Map<string, NoticeReading>();
  for (const [kind, type] of [['COORDINATION', OWNER_NOTICE_EVENTS.COORDINATION], ['ESCALATION', OWNER_NOTICE_EVENTS.ESCALATION]] as const) {
    for (const row of await anchorEvents(anchor, type, isoDaysAgo(nowMs, 2), 400)) {
      if (!row.entity_id) continue;
      const p = parse(row.payload);
      const n = out.get(row.entity_id) ?? { noticeId: row.entity_id, kind, rows: [] };
      n.rows.push({ status: String(p['status'] ?? '') as DeliveryStatus, at: row.created_at, where: (p['where'] as string | undefined) ?? null, reason: (p['reason'] as string | undefined) ?? null });
      out.set(row.entity_id, n);
    }
  }
  return [...out.values()];
}

export async function readCoordinatorInputs(nowMs = Date.now(), budgetMs = COORDINATOR_READ_BUDGET_MS): Promise<{ readings: CoordinatorReadings; anchor: string | null; previous: ReportSnapshot | null }> {
  readDeadline = Date.now() + budgetMs;
  const missing: string[] = [];
  try {
    const anchor = await coordinatorAnchor();
    const now = new Date(nowMs).toISOString();
    const { storedIntents } = await import('../intent/gate.ts');
    const intents = await safe([], async () => {
      const { intents: all } = await storedIntents();
      const latest = new Map<string, (typeof all)[number]>();
      for (const i of all) if (!latest.has(i.intentId) || latest.get(i.intentId)!.version < i.version) latest.set(i.intentId, i);
      return [...latest.values()].map((i) => ({ intentId: i.intentId, version: i.version, digest: i.digest, observableOutcome: i.observableOutcome, source: i.sourceLocator }));
    }, missing, 'owner intents');
    const goals = await safe([], () => readGoals(nowMs), missing, 'goals and their planning/research events');
    const verdicts = await safe([], async () => {
      const { listVerdicts } = await import('../../repos/intents.ts');
      return (await listVerdicts({ limit: 400 })).filter((v) => v.evaluatorKind === 'REFEREE').map((v) => ({ subjectKind: v.subjectKind, subjectRef: v.subjectRef, verdict: v.verdict, intentId: v.intent?.intentId ?? null, firstDivergence: v.firstDivergence ? JSON.stringify(v.firstDivergence).slice(0, 300) : null, at: v.createdAt }));
    }, missing, 'referee verdicts');
    const failures = await safe([], () => readFailures(nowMs), missing, 'failure memory');
    const pools = await safe([], async () => {
      const { brainUtilization } = await import('../engineering/watchdog.ts');
      return (await brainUtilization(new Date(nowMs))).map((p) => ({ pool: p.pool, idle: p.idle ? Math.max(0, p.capacity - p.running) : 0, waiting: p.waiting }));
    }, missing, 'capacity pools');
    let statusEvents: TeamStatusEventV1[] = [];
    let routed: Record<string, string> = {};
    let resumptions: Record<string, string> = {};
    let lastPassAt: string | null = null;
    let notices: NoticeReading[] = [];
    let cadence = EXISTING_OWNER_CADENCE;
    let previous: ReportSnapshot | null = null;
    if (anchor) {
      statusEvents = await safe([], async () => (await anchorEvents(anchor, COORDINATION_EVENTS.status, isoDaysAgo(nowMs, 7), 500)).map((r) => parse(r.payload) as unknown as TeamStatusEventV1).filter((e) => e.schema === STATUS_SCHEMA), missing, 'team status events');
      routed = await safe({}, async () => Object.fromEntries((await anchorEvents(anchor, COORDINATION_EVENTS.finding, isoDaysAgo(nowMs, HISTORY_DAYS), 2000)).map((r) => [String(r.entity_id ?? '').replace(/^coord-finding\./, ''), r.created_at])), missing, 'routed findings');
      resumptions = await safe({}, async () => Object.fromEntries((await anchorEvents(anchor, COORDINATION_EVENTS.resume, isoDaysAgo(nowMs, HISTORY_DAYS), 1000)).map((r) => [String(parse(r.payload)['key'] ?? ''), r.created_at])), missing, 'resumptions');
      lastPassAt = await safe(null, async () => (await anchorEvents(anchor, COORDINATION_EVENTS.pass, isoDaysAgo(nowMs, 30), 1))[0]?.created_at ?? null, missing, 'last coordinator pass');
      notices = await safe([], () => readNotices(anchor, nowMs), missing, 'owner notice delivery rows');
      cadence = await safe(EXISTING_OWNER_CADENCE, () => readCadence(anchor), missing, 'cadence');
      previous = await safe(null, async () => {
        const { OWNER_NOTICE_EVENTS } = await import('../ownerNotices.ts');
        const row = await getDb().get<{ payload: string }>(`SELECT payload FROM project_events WHERE project_id = ? AND event_type = ? AND payload LIKE ? ORDER BY entity_id DESC LIMIT 1`, [anchor, OWNER_NOTICE_EVENTS.COORDINATION, '%"status":"READY"%']);
        return row ? ((parse(row.payload)['snapshot'] as ReportSnapshot | undefined) ?? null) : null;
      }, missing, 'previous report');
    } else missing.push('anchor project (no project exists)');
    return { anchor, previous, readings: { now, intents, goals, verdicts, failures, statusEvents, pools, routed, resumptions, missing, lastPassAt, notices, cadence } };
  } finally {
    readDeadline = Number.POSITIVE_INFINITY;
  }
}

// ---------------------------------------------------------------------------------------------- acting

/** Route one finding to its investigator through failure memory, once. Returns whether it was routed now. */
async function routeFinding(anchor: string, f: Finding): Promise<boolean> {
  if (!f.route || SHOWN_NOT_ROUTED.has(f.code)) return false;
  const entityId = `coord-finding.${f.key}`;
  const existing = await getDb().get<{ id: string }>(`SELECT id FROM project_events WHERE entity_type = 'PROJECT' AND entity_id = ? AND event_type = ? LIMIT 1`, [entityId, COORDINATION_EVENTS.finding]);
  if (existing) return false;
  const { reportFailure } = await import('../failureMemory/guard.ts');
  const inv = await reportFailure(
    { cycle: f.route.cycle === 'SHARED' ? (f.objectiveClass === 'RESEARCH_SYSTEM' ? 'RESEARCH' : 'PLANNING') : f.route.cycle, entryPoint: 'MONITORING', goalId: f.goalId, operation: `coordinator:${f.code}`, message: f.detail, failureCode: f.code, classification: f.route.classification, workRef: f.key },
    { mechanismId: f.route.mechanismId, projectId: anchor },
  );
  await recordEvent({
    projectId: anchor,
    entityType: 'PROJECT',
    entityId,
    eventType: COORDINATION_EVENTS.finding,
    payload: { schema: STATUS_SCHEMA, key: f.key, code: f.code, severity: f.severity, objectiveClass: f.objectiveClass, goalId: f.goalId, subject: f.subject, detail: f.detail, evidence: f.evidence, owner: f.owner, mechanismId: f.route.mechanismId, investigationRoute: inv?.route ?? null, nextAction: f.nextAction, resolutionCondition: f.resolutionCondition },
  });
  return true;
}

/**
 * Resume the original workflow through its owner: a repair delivered (or a research hand-off produced) with no
 * resumption is continued with `continuePlanning`, at most once per subject per six hours, and recorded.
 */
async function resumeAffected(anchor: string, f: Finding, nowMs: number, resumptions: Record<string, string>): Promise<boolean> {
  if (!f.goalId || (f.code !== 'REPAIR_NOT_RESUMED' && f.code !== 'MISSED_HANDOFF' && f.code !== 'TEAM_SILENT')) return false;
  if (f.code === 'TEAM_SILENT' && f.objectiveClass !== 'PLANNING_SYSTEM') return false;
  const prev = resumptions[f.key];
  if (prev && nowMs - Date.parse(prev) < 6 * 3_600_000) return false;
  const { continuePlanning } = await import('../planning/sessionPlanning.ts');
  let outcome: string;
  try {
    const r = await continuePlanning(f.goalId);
    outcome = `${r.continuation.status}${r.queued.item ? ` (queued ${r.queued.item.id})` : ''}`;
  } catch (error) {
    outcome = `refused: ${String((error as Error)?.message ?? error).slice(0, 200)}`;
  }
  await recordEvent({ projectId: anchor, entityType: 'PROJECT', entityId: `coord-resume.${f.key}`.slice(0, 180), eventType: COORDINATION_EVENTS.resume, payload: { subject: f.subject, key: f.key, goalId: f.goalId, code: f.code, outcome } });
  return true;
}

export interface PassResult {
  at: string;
  routed: string[];
  resumed: string[];
  report: { noticeId: string; created: boolean } | null;
  escalations: string[];
  partial: string[];
  view: CoordinatorView;
}

/** Report generation for the period just ended, once; its delivery state line reads the previous report's receipts. */
async function reportIfDue(anchor: string, view: CoordinatorView, readings: CoordinatorReadings, previous: ReportSnapshot | null, nowMs: number): Promise<{ noticeId: string; created: boolean } | null> {
  const period = reportPeriod(nowMs, readings.cadence.intervalMinutes);
  const noticeId = reportNoticeId(period.end);
  const { readOwnerNotice, recordOwnerNotice } = await import('../ownerNotices.ts');
  if (await readOwnerNotice(noticeId)) return { noticeId, created: false };
  const coord = readings.notices.filter((n) => n.kind === 'COORDINATION').sort((a, b) => b.noticeId.localeCompare(a.noticeId));
  const last = coord[0];
  const lastState = last ? deliveryState(last, readings.now, null, readings.cadence.intervalMinutes + 45) : null;
  const deliveryLine = last && lastState ? `[FACT] Previous report ${last.noticeId}: ${lastState.state}${lastState.at ? ` ${lastState.at}` : ''}${lastState.reason ? ` (${lastState.reason})` : ''}.` : null;
  const { subject, text } = renderCoordinatorReport(view, { prev: previous, cadence: readings.cadence, periodEnd: period.end, deliveryLine });
  const recorded = await recordOwnerNotice({ kind: 'COORDINATION', projectId: anchor, noticeId, subject, text, detail: { periodEnd: period.end, intervalMinutes: readings.cadence.intervalMinutes, cadenceSource: readings.cadence.source, snapshot: snapshotOf(view), findings: view.findings.length, partial: readings.missing } });
  return { noticeId, created: recorded.created };
}

async function escalate(anchor: string, view: CoordinatorView, cadence: Cadence): Promise<string[]> {
  const { readOwnerNotice, recordOwnerNotice } = await import('../ownerNotices.ts');
  const out: string[] = [];
  for (const f of view.findings) {
    if (!shouldEscalate(f, view.at, cadence)) continue;
    const id = escalationNoticeId(f.key);
    if (await readOwnerNotice(id)) continue;
    const { subject, text } = renderEscalation(f);
    await recordOwnerNotice({ kind: 'ESCALATION', projectId: anchor, noticeId: id, subject, text, detail: { key: f.key, code: f.code, severity: f.severity } });
    out.push(id);
    if (out.length >= 5) break; // consolidated: at most five new escalations a pass; the rest are in the report
  }
  return out;
}

/** One coordinator pass: read, derive, route, resume, report, escalate, record the heartbeat. */
export async function coordinatorPass(nowMs = Date.now(), opts: { budgetMs?: number } = {}): Promise<PassResult | null> {
  const { readings, anchor, previous } = await readCoordinatorInputs(nowMs, opts.budgetMs);
  if (!anchor) return null;
  const view = deriveView(readings);
  const routed: string[] = [];
  const resumed: string[] = [];
  for (const f of view.findings) {
    try {
      if (await routeFinding(anchor, f)) routed.push(f.key);
      if (await resumeAffected(anchor, f, nowMs, readings.resumptions)) resumed.push(f.key);
    } catch (error) {
      readings.missing.push(`acting on ${f.key} (${String((error as Error)?.message ?? error).slice(0, 120)})`);
    }
  }
  const report = await reportIfDue(anchor, view, readings, previous, nowMs);
  const escalations = await escalate(anchor, view, readings.cadence);
  await recordEvent({ projectId: anchor, entityType: 'PROJECT', entityId: 'coordinator.pass', eventType: COORDINATION_EVENTS.pass, payload: { findings: view.findings.length, routed: routed.length, resumed: resumed.length, report: report?.noticeId ?? null, escalations: escalations.length, partial: readings.missing.slice(0, 10) } });
  return { at: readings.now, routed, resumed, report, escalations, partial: readings.missing, view };
}

// --------------------------------------------------------------------------------------- the tick hook

const state = { inFlight: null as Promise<void> | null, inFlightSince: 0, lastStartMs: 0, lastFailureMs: 0 };
const HUNG_MS = 15 * 60_000;
const RETRY_MS = 5 * 60_000;

export function resetCoordinatorForTests(): void {
  state.inFlight = null;
  state.inFlightSince = 0;
  state.lastStartMs = 0;
  state.lastFailureMs = 0;
}

/**
 * The Russell tick's `coordinator` pass: starts a pass in the background when one is due and returns at once. Due is
 * read from the rows (the last recorded pass), so a restart neither skips nor doubles a pass; within a process one pass
 * runs at a time, a failure waits RETRY_MS, a pass unsettled after HUNG_MS no longer blocks the next.
 */
export function coordinatorTick(nowMs = Date.now()): 'STARTED' | 'IN_FLIGHT' | 'NOT_DUE' {
  if (state.inFlight && nowMs - state.inFlightSince < HUNG_MS) return 'IN_FLIGHT';
  if (nowMs - state.lastFailureMs < RETRY_MS) return 'NOT_DUE';
  if (nowMs - state.lastStartMs < COORDINATOR_PASS_MS) return 'NOT_DUE';
  state.lastStartMs = nowMs;
  state.inFlightSince = nowMs;
  const run = (async () => {
    const anchor = await coordinatorAnchor();
    if (anchor) {
      const last = (await anchorEvents(anchor, COORDINATION_EVENTS.pass, isoDaysAgo(nowMs, 30), 1))[0]?.created_at;
      if (last && nowMs - Date.parse(last) < COORDINATOR_PASS_MS - 30_000) return; // another process (or before a restart) just ran it
    }
    const r = await coordinatorPass(nowMs);
    if (r) console.info(`coordinator: ${r.view.findings.length} finding(s), routed ${r.routed.length}, resumed ${r.resumed.length}${r.report?.created ? `, report ${r.report.noticeId}` : ''}${r.escalations.length ? `, ${r.escalations.length} escalation(s)` : ''}${r.partial.length ? `, PARTIAL (${r.partial.length})` : ''}`);
  })().catch((error: unknown) => {
    state.lastFailureMs = nowMs;
    console.warn(`coordinator: pass failed, retrying in ${RETRY_MS / 60_000} min: ${String((error as Error)?.message ?? error).slice(0, 300)}`);
  });
  const mine = run.finally(() => {
    if (state.inFlight === mine) state.inFlight = null;
  });
  state.inFlight = mine;
  return 'STARTED';
}

// ----------------------------------------------------------------------------------------- on demand

/**
 * Answer a question about either glass ball or the whole operation from the same records the report reads: the view
 * is derived afresh, never served from the last report.
 */
export async function coordinatorStatus(input: { objective?: string | null; nowMs?: number } = {}) {
  const nowMs = input.nowMs ?? Date.now();
  const { readings, anchor } = await readCoordinatorInputs(nowMs);
  const view = deriveView(readings);
  const want = (input.objective ?? '').toUpperCase();
  const objectives = want ? view.objectives.filter((o) => o.objectiveClass.startsWith(want) || (want === 'PLANNING' && o.objectiveClass === 'PLANNING_SYSTEM') || (want === 'RESEARCH' && o.objectiveClass === 'RESEARCH_SYSTEM')) : view.objectives;
  const latest = await latestReport(anchor);
  return {
    at: view.at,
    anchorProjectId: anchor,
    cadence: { ...readings.cadence, deliveryCron: deliveryCron(readings.cadence.intervalMinutes) },
    objectives: objectives.map((o) => ({ ...o, goals: o.goals.slice(0, 40), findings: o.findings.map(brief) })),
    ownerActions: view.ownerActions,
    timelines: view.timelines,
    stagnant: view.stagnant,
    unknowns: view.unknowns,
    refusedClaims: view.refusedClaims,
    latestReport: latest,
  };
}

const brief = (f: Finding) => ({ key: f.key, code: f.code, severity: f.severity, objectiveClass: f.objectiveClass, goalId: f.goalId, owner: f.owner, stage: f.stage, detail: f.detail, nextAction: f.nextAction, resolutionCondition: f.resolutionCondition, since: f.since });

/** The full audit: every finding with its evidence, route and lifecycle; conflicts; ignored events; unknowns. */
export async function coordinatorAudit(nowMs = Date.now()) {
  const { readings, anchor } = await readCoordinatorInputs(nowMs);
  const view = deriveView(readings);
  return {
    at: view.at,
    anchorProjectId: anchor,
    findings: view.findings.map((f) => ({ ...f, routedAt: readings.routed[f.key] ?? null, resumedAt: readings.resumptions[f.key] ?? null })),
    conflicts: view.conflicts,
    ignoredEvents: view.ignoredEvents,
    refusedClaims: view.refusedClaims,
    handoffs: view.objectives.flatMap((o) => o.handoffs.map((h) => ({ objective: o.objectiveClass, ...h }))),
    unknowns: view.unknowns,
    lastPassAt: readings.lastPassAt,
  };
}

/** One finding and its whole chain: the coordinator's record, failure memory's rows for it, and any resumption. */
export async function coordinatorFinding(key: string, nowMs = Date.now()) {
  const { readings, anchor } = await readCoordinatorInputs(nowMs);
  const view = deriveView(readings);
  const live = view.findings.find((f) => f.key === key) ?? null;
  if (!anchor) return null;
  const record = await getDb().get<{ payload: string; created_at: string }>(`SELECT payload, created_at FROM project_events WHERE entity_type = 'PROJECT' AND entity_id = ? AND event_type = ? LIMIT 1`, [`coord-finding.${key}`, COORDINATION_EVENTS.finding]);
  if (!live && !record) return null;
  const code = live?.code ?? String(parse(record?.payload ?? '{}')['code'] ?? '');
  const goalId = live?.goalId ?? ((parse(record?.payload ?? '{}')['goalId'] as string | null) ?? null);
  const chain = readings.failures.filter((x) => x.failureCode === code && (x.goalId ?? null) === goalId);
  return { key, open: !!live, finding: live, routed: record ? { at: record.created_at, ...parse(record.payload) } : null, failureMemory: chain, resumedAt: live ? readings.resumptions[live.key] ?? null : null };
}

export async function latestReport(anchor: string | null): Promise<{ noticeId: string; readyAt: string; subject: string; text: string; delivery: ReturnType<typeof deliveryState> } | null> {
  if (!anchor) return null;
  const { OWNER_NOTICE_EVENTS } = await import('../ownerNotices.ts');
  const row = await getDb().get<{ entity_id: string }>(`SELECT entity_id FROM project_events WHERE project_id = ? AND event_type = ? AND payload LIKE ? ORDER BY entity_id DESC LIMIT 1`, [anchor, OWNER_NOTICE_EVENTS.COORDINATION, '%"status":"READY"%']);
  if (!row) return null;
  const notices = await readNotices(anchor, Date.now());
  const n = notices.find((x) => x.noticeId === row.entity_id);
  const { readOwnerNotice } = await import('../ownerNotices.ts');
  const notice = await readOwnerNotice(row.entity_id);
  if (!notice) return null;
  const cadence = await readCadence(anchor);
  return { noticeId: notice.noticeId, readyAt: notice.readyAt, subject: notice.subject, text: notice.text, delivery: deliveryState(n ?? { noticeId: notice.noticeId, kind: 'COORDINATION', rows: [] }, new Date().toISOString(), null, cadence.intervalMinutes + 45) };
}

/** Whether the coordinator has run recently: what the independent supervisor (the watchdog's pass) reads. */
export async function coordinatorLastPass(): Promise<string | null> {
  const anchor = await coordinatorAnchor();
  if (!anchor) return null;
  return (await anchorEvents(anchor, COORDINATION_EVENTS.pass, isoDaysAgo(Date.now(), 30), 1))[0]?.created_at ?? null;
}

// ---------------------------------------------------------------------------------------- supervision

/** No pass for this long, in a process that has been up longer, and the supervisor acts. */
export const COORDINATOR_SILENT_MS = 30 * 60_000;
const processStartMs = Date.now();

/**
 * The independent supervisor's check, run by the engineering watchdog's pass (§98's owner), not by the coordinator:
 * when the coordinator has recorded no pass for COORDINATOR_SILENT_MS, the silence is reported to failure memory
 * (COORDINATOR_INACTIVE, routed to the execution owner) and a pass is started. The coordinator's recovery therefore
 * never depends on its own pass — or on any reasoning session — staying alive. Outside Brain, the owner's delivery task
 * is the last supervisor: a period with no report is announced to the owner as "not available", with the reason.
 */
export async function superviseCoordinator(nowMs = Date.now()): Promise<'OK' | 'RESTARTED' | 'NOT_YET'> {
  if (nowMs - processStartMs < COORDINATOR_SILENT_MS) return 'NOT_YET';
  const last = await coordinatorLastPass();
  if (last && nowMs - Date.parse(last) < COORDINATOR_SILENT_MS) return 'OK';
  const anchor = await coordinatorAnchor();
  const { reportFailure } = await import('../failureMemory/guard.ts');
  await reportFailure(
    { cycle: 'PLANNING', entryPoint: 'RECOVERY', goalId: null, operation: 'coordinator:COORDINATOR_INACTIVE', message: `no coordinator pass since ${last ?? 'ever'}; the supervisor restarts it`, failureCode: 'COORDINATOR_INACTIVE', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', workRef: 'coordinator' },
    { mechanismId: 'M-LOST-HANDOFF', projectId: anchor },
  );
  resetCoordinatorForTests();
  coordinatorTick(nowMs);
  return 'RESTARTED';
}
