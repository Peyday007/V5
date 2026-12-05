/**
 * The shared coordinator's service (§130; owner, 2026-12-01, objectives/programs/coordinator/release-01.md).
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
import { correctiveRefFor, type AcknowledgedFinding, type OpenCorrectiveWork } from '../failureMemory/recurrence.ts';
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
  type ResearchScreenReading,
  type TeamStatusEventV1,
} from '../../domain/coordinator.ts';

export const COORDINATION_EVENTS = {
  finding: 'COORDINATION_FINDING',
  resume: 'COORDINATION_RESUME',
  status: 'COORDINATION_STATUS',
  cadence: 'COORDINATION_CADENCE',
  pass: 'COORDINATION_PASS',
  /** A routed finding's episode closed: its condition no longer holds; failure memory's detecting check passed. */
  closed: 'COORDINATION_CLOSED',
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

/** The anchor's events of one type, newest first; narrowed to one entity in the query when `entityId` is given, so a limit never drops that entity's rows behind other entities' rows. */
async function anchorEvents(anchor: string, type: string, sinceIso: string, limit: number, entityId?: string): Promise<{ entity_id: string | null; payload: string; created_at: string }[]> {
  return getDb().all<{ entity_id: string | null; payload: string; created_at: string }>(
    `SELECT entity_id, payload, created_at FROM project_events WHERE project_id = ? AND event_type = ?${entityId === undefined ? '' : ' AND entity_id = ?'} AND created_at >= ? ORDER BY created_at DESC LIMIT ?`,
    [anchor, type, ...(entityId === undefined ? [] : [entityId]), sinceIso, limit],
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
/**
 * The owner's delivery tasks (2026-12-01): `trig_0132Uefnherqr3nBMjNioER9` at :15 hourly, and the offset
 * `trig_01FBRkxAnRxNQMB8kjbNrew2` at :45, enabled only for a 30-minute cadence (the scheduler refuses one task firing
 * under an hour apart). Recorded here so the session that sets a cadence is told the one scheduler change it implies.
 */
export const DELIVERY_TASKS = { hourly: 'trig_0132Uefnherqr3nBMjNioER9', halfHourOffset: 'trig_01FBRkxAnRxNQMB8kjbNrew2' } as const;

export function deliveryActionFor(minutes: number): string {
  if (minutes === 30) return `enable the offset delivery task ${DELIVERY_TASKS.halfHourOffset} (update_trigger enabled=true); ${DELIVERY_TASKS.hourly} stays at "15 * * * *"`;
  if (minutes === 60) return `keep ${DELIVERY_TASKS.hourly} at "15 * * * *" and ${DELIVERY_TASKS.halfHourOffset} disabled`;
  const c = deliveryCron(minutes);
  return `set ${DELIVERY_TASKS.hourly}'s schedule to "${c.schedules[0]}" (update_trigger cron_expression) and keep ${DELIVERY_TASKS.halfHourOffset} disabled${c.exact ? '' : `; ${c.note}`}`;
}

export async function setCadence(input: { intervalMinutes: unknown; setBy: string; basis: string }): Promise<{ cadence: Cadence; deliveryCron: ReturnType<typeof deliveryCron>; deliveryAction: string } | { refused: string }> {
  const v = validateInterval(input.intervalMinutes);
  if (!v.ok) return { refused: v.reason };
  const anchor = await coordinatorAnchor();
  if (!anchor) return { refused: 'no project to record the cadence on' };
  await recordEvent({ projectId: anchor, entityType: 'PROJECT', entityId: 'coordinator.cadence', eventType: COORDINATION_EVENTS.cadence, payload: { intervalMinutes: v.minutes, source: 'OWNER', setBy: input.setBy.slice(0, 120), basis: input.basis.slice(0, 500) } });
  return { cadence: await readCadence(anchor), deliveryCron: deliveryCron(v.minutes), deliveryAction: deliveryActionFor(v.minutes) };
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
  const contractRows = await getDb().all<{ workstream_id: string; first_at: string }>(`SELECT workstream_id, MIN(created_at) AS first_at FROM workstream_events WHERE workstream_id IN (${marks}) AND kind = 'PLANNING_CONTRACT' GROUP BY workstream_id`, ids);
  const contracts = new Set(contractRows.map((r) => r.workstream_id));
  const contractAt = new Map(contractRows.map((r) => [r.workstream_id, r.first_at]));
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
      planningContractAt: contractAt.get(g.id) ?? null,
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
      WHERE last_at >= ? AND kind IN ('INVESTIGATION', 'REPAIRED', 'RESUMED', 'VERIFIED', 'REOPENED', 'FALSE_POSITIVE')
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

/**
 * The open episode of each routed finding: its latest COORDINATION_FINDING row newer than its latest
 * COORDINATION_CLOSED row. A finding that cleared and came back is a new episode, routed and escalated again.
 */
async function openEpisodes(anchor: string, nowMs: number): Promise<Map<string, { at: string; payload: Record<string, unknown> }>> {
  const since = isoDaysAgo(nowMs, HISTORY_DAYS);
  const opened = await anchorEvents(anchor, COORDINATION_EVENTS.finding, since, 3000);
  const closed = await anchorEvents(anchor, COORDINATION_EVENTS.closed, since, 3000);
  return foldEpisodes(opened, closed);
}

/** Fold routing and close rows into open episodes (pure, so its rule is tested without a live database). */
export function foldEpisodes(
  opened: Array<{ entity_id: string | null; created_at: string; payload: string }>,
  closed: Array<{ entity_id: string | null; created_at: string }>,
): Map<string, { at: string; payload: Record<string, unknown> }> {
  const lastClose = new Map<string, string>();
  for (const c of closed) {
    const k = String(c.entity_id ?? '').replace(/^coord-finding\./, '');
    if (!lastClose.has(k) || lastClose.get(k)! < c.created_at) lastClose.set(k, c.created_at);
  }
  const out = new Map<string, { at: string; payload: Record<string, unknown> }>();
  for (const o of opened) {
    const k = String(o.entity_id ?? '').replace(/^coord-finding\./, '');
    if (lastClose.has(k) && lastClose.get(k)! >= o.created_at) continue;
    // The episode is dated by its FIRST routing after the last close, so a repeated routing row (2026-12-02: the read
    // budget left routed episodes unread and every pass re-routed) never mints a new episode or a second escalation.
    if (!out.has(k) || out.get(k)!.at > o.created_at) out.set(k, { at: o.created_at, payload: parse(o.payload) });
  }
  return out;
}

/** The screening decisions of the last day, from both writers of `RESEARCH_BRANCH_RETIRED`, across every project. */
export async function readResearchScreens(nowMs: number): Promise<ResearchScreenReading[]> {
  const rows = await getDb().all<{ payload: string; created_at: string }>(
    `SELECT payload, created_at FROM project_events WHERE event_type = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 2000`,
    ['RESEARCH_BRANCH_RETIRED', isoDaysAgo(nowMs, 1)],
  );
  return rows.map((row) => {
    const p = parse(row.payload);
    const text = (v: unknown) => (typeof v === 'string' ? v : '');
    return { at: row.created_at, decidedBy: text(p['decidedBy']) || 'SYSTEM:research-intelligence', criterion: text(p['because']), reason: text(p['why']), orchestrationId: text(p['orchestrationId']) || null };
  });
}

async function readDuplicateWork(): Promise<NonNullable<CoordinatorReadings['duplicateWork']>> {
  const rows = await getDb().all<{ work_type: string; payload: string; n: number }>(
    // An item's identity is its payload with its own keys (2026-12-02, production: 4,984 RESEARCH_FRAGMENT items
    // shared the payload '{}' and differed by fragment, which read as duplicates).
    `SELECT work_type, payload, COUNT(*) AS n FROM work_items
      WHERE state IN ('QUEUED', 'LEASED') AND (payload <> '{}' OR correlation_id IS NOT NULL)
      GROUP BY work_type, payload, correlation_id, fragment_id, orchestration_id, bundle_key
     HAVING COUNT(*) > 1 ORDER BY n DESC LIMIT 10`,
    [],
  );
  const { createHash } = await import('node:crypto');
  return rows.map((r) => ({ workType: r.work_type, count: Number(r.n), fingerprint: createHash('sha256').update(r.payload).digest('hex').slice(0, 12), example: r.payload.slice(0, 120) }));
}

/** How far back the execution chain is read: one reporting window. */
export const EXECUTION_WINDOW_MIN = 60;

/**
 * The execution chain (release 02): live work per type, state and worker, with heartbeats, backoff, exhausted and
 * stale leases; leases that ended in the window with their outcome and timings; worker names; and the serving process.
 * Every executor already writes these rows — the free lane's server workers, routine sessions and the operator alike.
 */
export async function readExecution(nowMs: number): Promise<import('../../domain/coordinator.ts').ExecutionReadings> {
  const now = new Date(nowMs).toISOString();
  const windowStart = new Date(nowMs - EXECUTION_WINDOW_MIN * 60_000).toISOString();
  const staleBefore = new Date(nowMs - 15 * 60_000).toISOString();
  const rows = await getDb().all<{ work_type: string; state: 'QUEUED' | 'LEASED'; worker_id: string | null; n: number; oldest_available: string | null; oldest_created: string | null; last_hb: string | null; backoff: number; exhausted: number; stale: number }>(
    `SELECT work_type, state, worker_id, COUNT(*) AS n, MIN(available_at) AS oldest_available, MIN(created_at) AS oldest_created, MAX(heartbeat_at) AS last_hb,
            SUM(CASE WHEN state = 'QUEUED' AND available_at > ? THEN 1 ELSE 0 END) AS backoff,
            SUM(CASE WHEN state = 'QUEUED' AND available_at <= ? AND attempt_count >= max_attempts THEN 1 ELSE 0 END) AS exhausted,
            SUM(CASE WHEN state = 'LEASED' AND (heartbeat_at IS NULL OR heartbeat_at < ?) AND (leased_at IS NULL OR leased_at < ?) THEN 1 ELSE 0 END) AS stale
       FROM work_items WHERE state IN ('QUEUED', 'LEASED') GROUP BY work_type, state, worker_id`,
    [now, now, staleBefore, staleBefore],
  );
  const leases = await getDb().all<{ work_type: string; worker_id: string; outcome: string | null; claimed_at: string; ended_at: string; created_at: string }>(
    `SELECT wi.work_type, wl.worker_id, wl.outcome, wl.claimed_at, wl.ended_at, wi.created_at
       FROM work_leases wl JOIN work_items wi ON wi.id = wl.work_item_id
      WHERE wl.ended_at >= ? AND wl.ended_at <= ? ORDER BY wl.ended_at DESC LIMIT 3000`,
    [windowStart, now],
  );
  const ids = [...new Set([...rows.map((r) => r.worker_id), ...leases.map((l) => l.worker_id)].filter((x): x is string => !!x))];
  const names = ids.length ? await getDb().all<{ id: string; name: string }>(`SELECT id, name FROM workers WHERE id IN (${ids.map(() => '?').join(', ')})`, ids) : [];
  let serving: import('../../domain/coordinator.ts').ExecutionReadings['serving'] = null;
  try {
    // The serving Brain is the newest liveness row (2026-12-02: read from the admin CLI, its own process id named a
    // process with no liveness row, not the server).
    const row = (await getDb().get<{ instance_id: string; started_at: string; alive_at: string; readings: string | null }>('SELECT instance_id, started_at, alive_at, readings FROM runtime_liveness ORDER BY alive_at DESC LIMIT 1', []));
    const id = row?.instance_id ?? null;
    let revision: string | null = process.env['BRAIN_REVISION'] ?? null;
    try { revision = revision ?? ((JSON.parse(row?.readings ?? '{}') as { revision?: string }).revision ?? null); } catch { /* env revision stands */ }
    serving = { revision, instanceId: id, startedAt: row?.started_at ?? null, aliveAt: row?.alive_at ?? null };
  } catch { serving = null; }
  return {
    readAt: now,
    windowStart,
    items: rows.map((r) => ({ workType: r.work_type, state: r.state, workerId: r.worker_id, n: Number(r.n), oldestAvailableAt: r.state === 'QUEUED' ? r.oldest_available : null, oldestCreatedAt: r.oldest_created, lastHeartbeatAt: r.last_hb, backoff: Number(r.backoff ?? 0), exhausted: Number(r.exhausted ?? 0), staleLeases: Number(r.stale ?? 0) })),
    leases: leases.map((l) => ({ workType: l.work_type, workerId: l.worker_id, outcome: l.outcome, claimedAt: l.claimed_at, endedAt: l.ended_at, createdAt: l.created_at })),
    workerNames: Object.fromEntries(names.map((w) => [w.id, w.name])),
    serving,
  };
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
    // The coordinator's own small reads come first (2026-12-02, production: the heavy reads spent the budget and left
    // routed findings, cadence and delivery rows unread, which would have re-routed every finding).
    let statusEvents: TeamStatusEventV1[] = [];
    let routed: Record<string, string> = {};
    let resumptions: Record<string, string> = {};
    let lastPassAt: string | null = null;
    let notices: NoticeReading[] = [];
    let cadence = EXISTING_OWNER_CADENCE;
    let previous: ReportSnapshot | null = null;
    if (anchor) {
      statusEvents = await safe([], async () => (await anchorEvents(anchor, COORDINATION_EVENTS.status, isoDaysAgo(nowMs, 7), 500)).map((r) => parse(r.payload) as unknown as TeamStatusEventV1).filter((e) => e.schema === STATUS_SCHEMA), missing, 'team status events');
      routed = await safe({}, () => openEpisodes(anchor, nowMs).then((m) => Object.fromEntries([...m].map(([k, v]) => [k, v.at]))), missing, 'routed findings');
      // A resumption counts only when the planning owner accepted it; a refused one leaves the finding open.
      resumptions = await safe({}, async () => Object.fromEntries((await anchorEvents(anchor, COORDINATION_EVENTS.resume, isoDaysAgo(nowMs, HISTORY_DAYS), 1000)).filter((r) => !String(parse(r.payload)['outcome'] ?? '').startsWith('refused')).reverse().map((r) => [String(parse(r.payload)['key'] ?? ''), r.created_at])), missing, 'resumptions');
      lastPassAt = await safe(null, async () => (await anchorEvents(anchor, COORDINATION_EVENTS.pass, isoDaysAgo(nowMs, 30), 1))[0]?.created_at ?? null, missing, 'last coordinator pass');
      notices = await safe([], () => readNotices(anchor, nowMs), missing, 'owner notice delivery rows');
      cadence = await safe(EXISTING_OWNER_CADENCE, () => readCadence(anchor), missing, 'cadence');
      previous = await safe(null, async () => {
        const { OWNER_NOTICE_EVENTS } = await import('../ownerNotices.ts');
        const row = await getDb().get<{ payload: string }>(`SELECT payload FROM project_events WHERE project_id = ? AND event_type = ? AND payload LIKE ? ORDER BY entity_id DESC LIMIT 1`, [anchor, OWNER_NOTICE_EVENTS.COORDINATION, '%"status":"READY"%']);
        return row ? ((parse(row.payload)['snapshot'] as ReportSnapshot | undefined) ?? null) : null;
      }, missing, 'previous report');
    } else missing.push('anchor project (no project exists)');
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
    const duplicateWork = await safe([], () => readDuplicateWork(), missing, 'duplicate work items');
    const researchScreens = await safe(null, () => readResearchScreens(nowMs), missing, 'research screening decisions');
    const execution = await safe(null, () => readExecution(nowMs), missing, 'execution chain (work queue, leases, workers)');
    const lifecycle = await safe(null, async () => {
      const { executionLifecycle } = await import('../engineering/watchdog.ts');
      return (await executionLifecycle(new Date(nowMs))) as unknown as CoordinatorReadings['lifecycle'];
    }, missing, "execution owner's lifecycle reading");
    const operatorRuns = await safe(null, async () => (await getDb().all<{ id: string; state: string; started_at: string; tool_calls: string | null; error: string | null }>(
      `SELECT id, state, started_at, tool_calls, error FROM operator_runs WHERE started_at >= ? AND state IN ('DONE', 'FAILED') ORDER BY started_at DESC LIMIT 12`,
      [new Date(nowMs - 6 * 3_600_000).toISOString()],
    )).map((x) => ({ id: x.id, state: x.state, startedAt: x.started_at, reachedTools: /brain_operator_/.test(x.tool_calls ?? ''), error: x.error })), missing, 'operator runs');
    const pools = await safe([], async () => {
      const { brainUtilization } = await import('../engineering/watchdog.ts');
      return (await brainUtilization(new Date(nowMs))).map((p) => ({ pool: p.pool, idle: p.idle ? Math.max(0, p.capacity - p.running) : 0, waiting: p.waiting, because: p.because }));
    }, missing, 'capacity pools');
    return { anchor, previous, readings: { now, intents, goals, verdicts, failures, statusEvents, pools, routed, resumptions, missing, lastPassAt, notices, cadence, duplicateWork, researchScreens, execution, operatorRuns, lifecycle } };
  } finally {
    readDeadline = Number.POSITIVE_INFINITY;
  }
}

// ---------------------------------------------------------------------------------------------- acting

/**
 * Route one finding to its investigator through failure memory, once. Returns whether it was routed now.
 *
 * A finding whose episode this coordinator closed (VERIFIED) inside the recurrence window is not a fresh episode with
 * a fresh repair: it is a recurrence, so the closure is REOPENED and the mechanism the recurrences share is
 * investigated (`reopenOnRecurrence`). Production, 2026-12-02: EXECUTION_STARVATION and STALE_LEASE were each closed
 * and re-routed four times in 24 h, and nothing ever counted a reopening.
 */
async function routeFinding(anchor: string, f: Finding, routed: Record<string, string>, nowMs: number = Date.now()): Promise<boolean> {
  if (!f.route || SHOWN_NOT_ROUTED.has(f.code)) return false;
  const entityId = `coord-finding.${f.key}`;
  if (routed[f.key]) return false; // this episode is already with its investigator
  const { reportFailure } = await import('../failureMemory/guard.ts');
  const { RECURRENCE_WINDOW_MS, recurrenceOf, reopenOnRecurrence } = await import('../failureMemory/recurrence.ts');
  // An execution-owned finding is an execution defect, investigated under ENGINEERING where the improvement loop's
  // execution route reads it (`executionInvestigations`); filed as PLANNING, its reopened recurrences had no consumer.
  const cycle = f.route.owner === 'EXECUTION' ? 'ENGINEERING' as const : f.route.cycle === 'SHARED' ? (f.objectiveClass === 'RESEARCH_SYSTEM' ? 'RESEARCH' as const : 'PLANNING' as const) : f.route.cycle;
  const operation = `coordinator:${f.code}`;
  // This finding's own closures, selected in the query: filtering after a shared limit would let other findings'
  // closures crowd its own out of the window and file a real recurrence as NEW.
  const closures = (await anchorEvents(anchor, COORDINATION_EVENTS.closed, new Date(nowMs - RECURRENCE_WINDOW_MS).toISOString(), 50, entityId))
    .map((c) => ({ code: String(parse(c.payload)['code'] ?? ''), key: f.key, mechanismId: f.route!.mechanismId, cause: null, verifiedAt: c.created_at, workRef: f.key, goalId: f.goalId }));
  const recurrence = recurrenceOf({ code: f.code, key: f.key, mechanismId: f.route.mechanismId, cause: null }, closures, nowMs);
  let inv: Awaited<ReturnType<typeof reportFailure>> = null;
  let reopened = false;
  if (recurrence.verdict === 'REOPEN') {
    const r = await reopenOnRecurrence({ cycle, entryPoint: 'MONITORING', goalId: f.goalId, projectId: anchor, operation, workRef: f.key, message: f.detail }, recurrence);
    reopened = r.reopened;
    inv = r.investigation;
  }
  if (!reopened) {
    inv = await reportFailure(
      { cycle, entryPoint: 'MONITORING', goalId: f.goalId, operation, message: f.detail, failureCode: f.code, classification: f.route.classification, workRef: f.key },
      { mechanismId: f.route.mechanismId, projectId: anchor },
    );
  }
  await recordEvent({
    projectId: anchor,
    entityType: 'PROJECT',
    entityId,
    eventType: COORDINATION_EVENTS.finding,
    payload: { schema: STATUS_SCHEMA, key: f.key, code: f.code, severity: f.severity, objectiveClass: f.objectiveClass, goalId: f.goalId, subject: f.subject, detail: f.detail, evidence: f.evidence, owner: f.owner, mechanismId: f.route.mechanismId, investigationRoute: inv?.route ?? null, nextAction: f.nextAction, resolutionCondition: f.resolutionCondition, ...(reopened ? { reopened: true, recurrences: recurrence.recurrences, reopenedClosureAt: recurrence.prior?.verifiedAt ?? null } : {}) },
  });
  return true;
}

/**
 * Findings the investigator ACKNOWLEDGED and nobody has corrected past their severity's bound become corrective
 * work through failure memory (`escalateAged`, once per episode). Production, 2026-12-02: HIGH PUBLISHED_UNREFEREED had
 * been ACKNOWLEDGED since 2026-11-28 with no corrective work. A finding is corrected when its stage moved past
 * ACKNOWLEDGED (a repair recorded), or when corrective work for it is already open (`correctiveRefFor` over the
 * improvement loop's open candidates) — that one is under way and is not escalated a second time.
 */
export function acknowledgedFindings(
  view: Pick<CoordinatorView, 'findings'>,
  routed: Record<string, string>,
  openCorrective: readonly OpenCorrectiveWork[],
): AcknowledgedFinding[] {
  return view.findings.map((f) => ({
    key: f.key,
    code: f.code,
    severity: f.severity,
    stage: f.stage,
    goalId: f.goalId,
    acknowledgedAt: routed[f.key] ?? f.since,
    correctiveRef: correctiveRefFor({ key: f.key, code: f.code, goalId: f.goalId }, openCorrective),
  }));
}

async function escalateAgedAcknowledgements(anchor: string, view: CoordinatorView, routed: Record<string, string>, nowMs: number): Promise<string[]> {
  const { agedAcknowledgements, escalateAged } = await import('../failureMemory/recurrence.ts');
  if (!view.findings.some((f) => f.stage === 'ACKNOWLEDGED')) return [];
  // The corrective work already assigned: the improvement loop's open candidates. A read that fails throws, so the pass
  // records it as missing and escalates nothing — an unknown is never read as "nothing assigned".
  const { listCandidates } = await import('../../repos/improvement.ts');
  const openCorrective = (await listCandidates({ open: true })).map((c) => ({ id: c.id, weaknessKey: c.weaknessKey }));
  const aged = agedAcknowledgements(acknowledgedFindings(view, routed, openCorrective), undefined, nowMs);
  const out: string[] = [];
  for (const a of aged) {
    const f = view.findings.find((x) => x.key === a.finding.key);
    // A goal-less finding has no goal-keyed consumer; its escalation is engineering work (`executionInvestigations`).
    const cycle = !a.finding.goalId ? 'ENGINEERING' as const : f?.route?.cycle && f.route.cycle !== 'SHARED' ? f.route.cycle : f?.objectiveClass === 'RESEARCH_SYSTEM' ? 'RESEARCH' as const : 'PLANNING' as const;
    if ((await escalateAged({ cycle, projectId: anchor }, a)).escalated) out.push(a.finding.key);
  }
  return out;
}

type OwnerIntervention = { kind: string; subject: string; detail: string };

/** A held write only a person can make; anything that names a Brain owner as the next transition is not one. */
const NEEDS_A_PERSON = /\boperator write\b|\ba person\b|\bthe owner\b|\breauth|\blog ?in\b|\bsign ?in\b/i;

/**
 * The owner-action section, completed with what the execution owner says needs a person (watchdog
 * `executionLifecycle().ownerInterventions`): an exhausted surface recovery (REAUTH, NO_MCP), research packets whose plan
 * only a person may approve, and work held for an operator write. Each one that needs a person is listed; one whose next
 * transition belongs to a Brain owner is named as such, so the section never reads "none" beside a list of interventions.
 * When the lifecycle could not be read, the section says unknown rather than none. Pure.
 */
export function ownerActionsWithInterventions(ownerActions: readonly string[], lifecycle: CoordinatorReadings['lifecycle'] | undefined): string[] {
  const out = [...ownerActions];
  if (!lifecycle) {
    out.push("UNKNOWN: the execution owner's lifecycle reading was not available this pass, so whether anything needs a person is not known (not reported as none)");
    return out;
  }
  const interventions = ((lifecycle as unknown as { ownerInterventions?: OwnerIntervention[] }).ownerInterventions ?? []).filter((i) => i && typeof i.kind === 'string');
  const approvals = interventions.filter((i) => i.kind === 'PLAN_APPROVAL');
  for (const i of interventions.filter((x) => x.kind === 'SURFACE_RECOVERY_EXHAUSTED')) out.push(`SURFACE_RECOVERY_EXHAUSTED ${i.subject}: ${i.detail}`);
  if (approvals.length) {
    out.push(`PLAN_APPROVAL: ${approvals.length} research packet(s) wait for a person to approve their plan (${approvals.slice(0, 5).map((a) => a.subject).join(', ')}${approvals.length > 5 ? ', …' : ''})`);
  }
  for (const i of interventions.filter((x) => x.kind === 'OPERATOR_WRITE')) {
    out.push(NEEDS_A_PERSON.test(i.detail) ? `OPERATOR_WRITE ${i.subject}: ${i.detail}` : `not an owner action — OPERATOR_WRITE ${i.subject}: ${i.detail} (its next transition belongs to a Brain owner)`);
  }
  for (const i of interventions.filter((x) => !['SURFACE_RECOVERY_EXHAUSTED', 'PLAN_APPROVAL', 'OPERATOR_WRITE'].includes(x.kind))) out.push(`${i.kind} ${i.subject}: ${i.detail}`);
  return out;
}

/** The prefix `ownerActionsWithInterventions` gives an intervention whose next transition belongs to a Brain owner. */
const NOT_AN_OWNER_ACTION = 'not an owner action — ';

/**
 * A verified repair that a later REOPENED row of the same failure code (and goal) undid is not progress: the
 * recurrence reopened it. Production, 2026-12-02: the report kept listing EXECUTION_STARVATION / STALE_LEASE
 * "repair … verified" lines after each had been reopened, so recurrences read as progress. Returns the exact lines
 * `deriveView` writes for those closures. Pure.
 */
export function reopenedRepairLines(failures: readonly FailureReading[]): Set<string> {
  const reopened = failures.filter((x) => x.kind === 'REOPENED' && x.failureCode);
  const out = new Set<string>();
  for (const v of failures) {
    if (v.kind !== 'VERIFIED' || !v.failureCode) continue;
    if (!reopened.some((r) => r.failureCode === v.failureCode && (r.goalId ?? null) === (v.goalId ?? null) && r.lastAt >= v.lastAt)) continue;
    out.add(`repair of ${v.failureCode} verified ${v.lastAt}${v.goalId ? ` on ${v.goalId}` : ''}`);
  }
  return out;
}

/**
 * The coordinated view with its owner-action section completed from the execution owner's own reading. The section
 * holds only what needs a person: an intervention whose next transition belongs to a Brain owner is kept out of it
 * (it is in `brainOwnedInterventions`), so it can neither appear under OWNER ACTION NEEDED nor push a real owner action
 * out of the five the report prints. Verified progress omits repairs a recurrence has since reopened. Pure.
 */
export function deriveCoordinatorView(readings: CoordinatorReadings): CoordinatorView & { brainOwnedInterventions: string[] } {
  const view = deriveView(readings);
  const all = ownerActionsWithInterventions(view.ownerActions, readings.lifecycle);
  const undone = reopenedRepairLines(readings.failures);
  return {
    ...view,
    objectives: undone.size ? view.objectives.map((o) => ({ ...o, verifiedProgress: o.verifiedProgress.filter((line) => !undone.has(line)) })) : view.objectives,
    ownerActions: all.filter((a) => !a.startsWith(NOT_AN_OWNER_ACTION)),
    brainOwnedInterventions: all.filter((a) => a.startsWith(NOT_AN_OWNER_ACTION)).map((a) => a.slice(NOT_AN_OWNER_ACTION.length)),
  };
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
  closed: string[];
  /** Findings ACKNOWLEDGED past their bound with no corrective work, escalated to corrective work this pass. */
  agedEscalated: string[];
  report: { noticeId: string; created: boolean } | null;
  escalations: string[];
  partial: string[];
  view: CoordinatorView;
}

/**
 * Close every routed episode whose condition no longer holds, when every read succeeded (a finding absent because a
 * read failed is unknown, not cleared), so a recurrence is routed afresh. Failure memory records VERIFIED only when a
 * correction was recorded for the episode after it was routed — a REPAIRED for its code on its goal, or the
 * coordinator's own resumption of it — and the detecting condition then passes on a complete read (the same
 * definition `verifyRepairs` uses: the check passing after the repair). A finding that merely vanished, with no
 * correction behind it, is recorded CHECKED: its investigation stays unverified (release 03: a failure does not
 * disappear because it was acknowledged, and nothing counts as verified without outcome evidence).
 */
async function closeCleared(anchor: string, view: CoordinatorView, readings: CoordinatorReadings): Promise<string[]> {
  const live = new Set(view.findings.map((f) => f.key));
  const episodes = await openEpisodes(anchor, Date.parse(readings.now));
  const { recordFailureEvent } = await import('../../repos/failureMemory.ts');
  const out: string[] = [];
  for (const [key, ep] of episodes) {
    if (live.has(key)) continue;
    const code = String(ep.payload['code'] ?? '');
    if (!code || SHOWN_NOT_ROUTED.has(code)) continue;
    const goalId = (ep.payload['goalId'] as string | null) ?? null;
    const repairedAt = readings.failures.filter((x) => x.kind === 'REPAIRED' && x.failureCode === code && (x.goalId ?? null) === goalId && x.lastAt >= ep.at).map((x) => x.lastAt).sort().at(-1) ?? null;
    const resumedAt = readings.resumptions[key] && readings.resumptions[key]! >= ep.at ? readings.resumptions[key]! : null;
    const correctedAt = repairedAt ?? resumedAt;
    await recordFailureEvent({
      kind: correctedAt ? 'VERIFIED' : 'CHECKED',
      cycle: 'SHARED', entryPoint: 'MONITORING', goalId, projectId: anchor, mechanismId: (ep.payload['mechanismId'] as string | null) ?? null, checkId: code, failureCode: code, operation: `coordinator:${code}`,
      detail: correctedAt
        ? `the coordinator's detection of ${code} passes again (condition cleared) after the correction recorded at ${correctedAt} — episode routed ${ep.at}`
        : `the coordinator no longer detects ${code}, but no repair or resumption was recorded for the episode routed ${ep.at}: not verified, its investigation stays open`,
      workRef: key,
    });
    await recordEvent({ projectId: anchor, entityType: 'PROJECT', entityId: `coord-finding.${key}`, eventType: COORDINATION_EVENTS.closed, payload: { key, code, openedAt: ep.at, closedBecause: 'condition no longer holds on a complete read' } });
    out.push(key);
  }
  return out;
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
  const poolsAge = readings.pools.length ? 'pools read with this pass' : null;
  const { subject, text } = renderCoordinatorReport(view, { prev: previous, cadence: readings.cadence, periodEnd: period.end, deliveryLine, serving: readings.execution?.serving ?? null, pools: readings.pools, poolsAge, executionWindowMin: EXECUTION_WINDOW_MIN, lifecycle: readings.lifecycle ?? null });
  const recorded = await recordOwnerNotice({ kind: 'COORDINATION', projectId: anchor, noticeId, subject, text, detail: { periodEnd: period.end, intervalMinutes: readings.cadence.intervalMinutes, cadenceSource: readings.cadence.source, snapshot: snapshotOf(view), findings: view.findings.length, partial: readings.missing } });
  return { noticeId, created: recorded.created };
}

async function escalate(anchor: string, view: CoordinatorView, cadence: Cadence, routed: Record<string, string>): Promise<string[]> {
  const { readOwnerNotice, recordOwnerNotice } = await import('../ownerNotices.ts');
  const out: string[] = [];
  for (const f of view.findings) {
    if (!shouldEscalate(f, view.at, cadence)) continue;
    // One escalation per episode: a finding that cleared and recurred is escalated again.
    const id = escalationNoticeId(`${f.key}.${(routed[f.key] ?? f.since ?? '').replace(/[^0-9]/g, '').slice(0, 12)}`);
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
  const view = deriveCoordinatorView(readings);
  const routed: string[] = [];
  const resumed: string[] = [];
  const routedRead = !readings.missing.some((m) => m.startsWith('routed findings ('));
  for (const f of view.findings) {
    try {
      if (routedRead && await routeFinding(anchor, f, readings.routed, nowMs)) routed.push(f.key);
      if (await resumeAffected(anchor, f, nowMs, readings.resumptions)) resumed.push(f.key);
    } catch (error) {
      readings.missing.push(`acting on ${f.key} (${String((error as Error)?.message ?? error).slice(0, 120)})`);
    }
  }
  const closed = readings.missing.length ? [] : await closeCleared(anchor, view, readings);
  const agedEscalated = routedRead ? await escalateAgedAcknowledgements(anchor, view, readings.routed, nowMs).catch((error) => { readings.missing.push(`aged acknowledgements (${String((error as Error)?.message ?? error).slice(0, 120)})`); return [] as string[]; }) : [];
  const report = await reportIfDue(anchor, view, readings, previous, nowMs);
  const fresh = await openEpisodes(anchor, nowMs).then((m) => Object.fromEntries([...m].map(([k, v]) => [k, v.at]))).catch(() => readings.routed);
  const escalations = routedRead ? await escalate(anchor, view, readings.cadence, fresh) : [];
  await recordEvent({ projectId: anchor, entityType: 'PROJECT', entityId: 'coordinator.pass', eventType: COORDINATION_EVENTS.pass, payload: { findings: view.findings.length, routed: routed.length, resumed: resumed.length, closed: closed.length, agedEscalated: agedEscalated.length, report: report?.noticeId ?? null, escalations: escalations.length, partial: readings.missing.slice(0, 10) } });
  return { at: readings.now, routed, resumed, closed, agedEscalated, report, escalations, partial: readings.missing, view };
}

// --------------------------------------------------------------------------------------- the tick hook

const state = { inFlight: null as Promise<void> | null, inFlightSince: 0, lastStartMs: 0, lastFailureMs: 0 };
const HUNG_MS = 15 * 60_000;
const RETRY_MS = 5 * 60_000;

/** Settles when the background pass in flight (if any) has finished — so a caller that started one can wait for it. */
export function coordinatorInFlight(): Promise<void> {
  return state.inFlight ?? Promise.resolve();
}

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
  const view = deriveCoordinatorView(readings);
  const want = (input.objective ?? '').toUpperCase();
  const objectives = want ? view.objectives.filter((o) => o.objectiveClass.startsWith(want) || (want === 'PLANNING' && o.objectiveClass === 'PLANNING_SYSTEM') || (want === 'RESEARCH' && o.objectiveClass === 'RESEARCH_SYSTEM')) : view.objectives;
  const latest = await latestReport(anchor);
  return {
    at: view.at,
    anchorProjectId: anchor,
    cadence: { ...readings.cadence, deliveryCron: deliveryCron(readings.cadence.intervalMinutes) },
    serving: readings.execution?.serving ?? null,
    execution: view.execution,
    operatorRuns: readings.operatorRuns ?? null,
    pools: readings.pools,
    objectives: objectives.map((o) => ({ ...o, goals: o.goals.slice(0, 40), findings: o.findings.map(brief) })),
    ownerActions: view.ownerActions,
    brainOwnedInterventions: view.brainOwnedInterventions,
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
  const view = deriveCoordinatorView(readings);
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
  const view = deriveCoordinatorView(readings);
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

/** Whether the current report period's coordinator report is not yet recorded. */
export async function currentReportMissing(nowMs: number): Promise<boolean> {
  const anchor = await coordinatorAnchor();
  if (!anchor) return false;
  const cadence = await readCadence(anchor);
  const { readOwnerNotice } = await import('../ownerNotices.ts');
  return !(await readOwnerNotice(reportNoticeId(reportPeriod(nowMs, cadence.intervalMinutes).end)));
}


/**
 * The independent supervisor's check, run by the engineering watchdog's pass (§98's owner), not by the coordinator:
 * when the coordinator has recorded no pass for COORDINATOR_SILENT_MS, the silence is reported to failure memory
 * (COORDINATOR_INACTIVE, routed to the execution owner) and a pass is started. The coordinator's recovery therefore
 * never depends on its own pass — or on any reasoning session — staying alive. Outside Brain, the owner's delivery task
 * is the last supervisor: a period with no report is announced to the owner as "not available", with the reason.
 */
export async function superviseCoordinator(nowMs = Date.now()): Promise<'OK' | 'RESTARTED' | 'NOT_YET' | 'REPORT_DUE'> {
  // A period's report is owed before the owner's delivery task reads (cron :15). On production (2026-12-02) the 07:00
  // report was generated at 07:21 — a deploy restarted the process at 07:13 and the Russell tick that runs the pass had
  // not come round — so it missed its delivery by an hour. When the current period's report is not yet recorded, a pass
  // is started now, even in a process that just started (the tick's own guards still hold: one pass at a time, and none
  // within ten minutes of the last recorded one).
  const reportDue = await currentReportMissing(nowMs).catch(() => false);
  if (reportDue) coordinatorTick(nowMs);
  if (nowMs - processStartMs < COORDINATOR_SILENT_MS) return reportDue ? 'REPORT_DUE' : 'NOT_YET';
  const last = await coordinatorLastPass();
  if (last && nowMs - Date.parse(last) < COORDINATOR_SILENT_MS) return reportDue ? 'REPORT_DUE' : 'OK';
  const anchor = await coordinatorAnchor();
  const { reportFailure } = await import('../failureMemory/guard.ts');
  await reportFailure(
    { cycle: 'PLANNING', entryPoint: 'RECOVERY', goalId: null, operation: 'coordinator:COORDINATOR_INACTIVE', message: `no coordinator pass since ${last ?? 'ever'}; the supervisor restarts it`, failureCode: 'COORDINATOR_INACTIVE', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', workRef: 'coordinator' },
    { mechanismId: 'M-LOST-HANDOFF', projectId: anchor },
  );
  // Clear only the schedule memory, never a pass still in flight (a hung one is released by HUNG_MS in the tick).
  state.lastStartMs = 0;
  state.lastFailureMs = 0;
  coordinatorTick(nowMs);
  return 'RESTARTED';
}
