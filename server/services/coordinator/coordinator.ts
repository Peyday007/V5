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
      // The canonical release lane first, because what it observes is recorded as a team status this same pass reads
      // (ENG-RELEASE-LANE: a red canonical suite was found by hand on 2026-12-02 because nothing here read it).
      await safe(undefined, () => observeReleaseLane(anchor, nowMs), missing, 'canonical Postgres suite (release lane)');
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

// ------------------------------------------------------------------------------- the canonical release lane

/**
 * ENG-RELEASE-LANE (objectives/programs/autonomous-engineering/REPORT-2026-12-02-delegation.md, "Observed while
 * releasing"): with several sessions merging into the canonical branch, a red full Postgres suite blocks every Deploy,
 * and on 2026-12-02 sessions found each breaking merge by hand. The suite's own workflow
 * (.github/workflows/postgres-suite.yml) already runs on every canonical push; this reads its completed runs through the
 * forge, bisects each failing test to the merge that broke it, and records it as a team status so the coordinator's
 * existing machinery routes it (once per episode) to failure memory and closes it when the suite is green again.
 *
 * Evidence is the repository's own: a run that was cancelled (superseded) or has not finished is never green or red.
 * A failure the forge cannot identify more narrowly is named by its failed job, and says so.
 */
export const RELEASE_LANE = {
  repository: 'https://github.com/Peyday007/V5',
  /** `.github/CANONICAL_BRANCH`; tests/releaseMachinery.test.ts keeps the workflows to the same name. */
  branch: 'production',
  workflow: 'Postgres suite',
  /** The suite's own verdict job: it fails whenever a shard did, so it never identifies anything. */
  verdictJob: 'The Postgres suite passed on this commit',
  findingCode: 'CANONICAL_SUITE_RED',
  eventPrefix: 'release-lane',
  lookbackHours: 24,
  maxPages: 5,
  maxJobReads: 8,
  /**
   * GitHub keeps at most ten error annotations per step: a red job carrying this many may have failed more tests than
   * it lists, so its list never excludes a test.
   */
  annotationCap: 10,
  /** Pull requests whose commits are read for their authoring sessions, per pass. */
  maxCommitReads: 8,
  budgetMs: 20_000,
} as const;

export interface SuiteRun { id: number; headSha: string; status: string; conclusion: string | null; createdAt: string; message: string | null; author: string | null }
export interface SuiteMerge { sha: string; runId: number; pr: number | null; author: string | null; title: string | null; headRef?: string | null; sessions?: string[] }
export interface SuiteBreakage {
  tests: string[];
  firstFailedRunId: number;
  firstFailedSha: string;
  lastPassedRunId: number | null;
  lastPassedSha: string | null;
  /** The merge that broke it, when the completed runs isolate one; otherwise null and `candidates` names them all. */
  breaking: SuiteMerge | null;
  candidates: SuiteMerge[];
  /** DETERMINISTIC: the test file itself was named failing on two or more completed canonical commits of its range — not a flake, not to be re-run as one. A shard name never counts. */
  classification: 'DETERMINISTIC' | 'FIRST_FAILURE';
  failedRuns: number[];
}
export interface ReleaseLaneVerdict {
  state: 'GREEN' | 'RED' | 'UNKNOWN';
  latestRunId: number | null;
  latestSha: string | null;
  breakages: SuiteBreakage[];
  /** A test that failed on one completed commit and not on the next: a suspected flake, never a breakage. */
  suspectedFlakes: { test: string; runId: number; sha: string }[];
}

const RED_CONCLUSIONS = new Set(['failure', 'timed_out']);

/**
 * The sessions that authored a commit, from its `Claude-Session:` trailers (every session working this repository
 * ends its commits with one). A GitHub login is no identity — every session pushes as the same account — but the
 * trailer names the session itself: `https://claude.ai/code/session_<id>`, whose provider id is `cse_<id>`.
 */
export function sessionsOf(message: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const m of (message ?? '').matchAll(/^Claude-Session:\s*\S*?\b(?:session|cse)_([A-Za-z0-9]+)\s*$/gim)) out.add(`session_${m[1]}`);
  return [...out];
}
const prOf = (message: string | null): number | null => {
  const m = /Merge pull request #(\d+)/.exec(message ?? '') ?? /\(#(\d+)\)\s*$/m.exec((message ?? '').split('\n')[0] ?? '');
  return m ? Number(m[1]) : null;
};

/**
 * Bisect the canonical suite. `runs` are the canonical branch's suite runs (any order, any conclusion); `failures`
 * maps a red run to what failed in it (test files or failed job names) — a red run absent from it is unread and is
 * never taken to exclude a test, so an unread run only widens a range; nor is a run in `incomplete` (its list was cut
 * short) taken to exclude a test it does not list. Commits are ordered by their first run.
 */
export function assessReleaseLane(input: { runs: SuiteRun[]; failures: Record<number, string[]>; incomplete?: number[]; pulls?: { number: number; author: string | null; title: string | null; mergeSha: string | null; headRef?: string | null }[] }): ReleaseLaneVerdict {
  const firstSeen = new Map<string, SuiteRun>();
  for (const r of [...input.runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)) if (!firstSeen.has(r.headSha)) firstSeen.set(r.headSha, r);
  const commits = [...firstSeen.values()];
  // Per commit, its latest completed run with a verdict: success, or red (with what failed, or null when unread).
  const evidence = new Map<string, { run: SuiteRun; failed: Set<string> | null; red: boolean; complete: boolean }>();
  const incomplete = new Set(input.incomplete ?? []);
  for (const r of [...input.runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)) {
    if (r.status !== 'completed' || !(r.conclusion === 'success' || RED_CONCLUSIONS.has(r.conclusion ?? ''))) continue;
    const red = r.conclusion !== 'success';
    const listed = input.failures[r.id];
    evidence.set(r.headSha, { run: r, red, failed: red ? (listed && listed.length ? new Set(listed) : null) : new Set(), complete: !incomplete.has(r.id) });
  }
  const chain = commits.filter((c) => evidence.has(c.headSha)).map((c) => ({ sha: c.headSha, ...evidence.get(c.headSha)! }));
  const pulls = new Map((input.pulls ?? []).map((p) => [p.number, p]));
  const merge = (c: SuiteRun): SuiteMerge => {
    const byNumber = prOf(c.message);
    const pr = (byNumber !== null ? pulls.get(byNumber) : undefined) ?? (input.pulls ?? []).find((p) => p.mergeSha === c.headSha);
    return { sha: c.headSha, runId: c.id, pr: pr?.number ?? byNumber, author: pr?.author ?? c.author, title: pr?.title ?? (c.message ?? '').split('\n')[0]!.slice(0, 120), headRef: pr?.headRef ?? null, sessions: sessionsOf(c.message) };
  };
  // A shard is no identity: vitest slices files into `--shard=N/8` blocks by hashed position, so adding or removing any
  // test file moves others between shards. An entry that is not a test file (a red job that named no test) therefore
  // says nothing about which tests failed — its run excludes no test — and it is never the same failure on another commit.
  const isTest = (t: string): boolean => TEST_FILE.test(t);
  const excludesNothing = (e: (typeof chain)[number]): boolean => e.failed === null || !e.complete || [...e.failed].some((x) => !isTest(x));
  const fails = (e: (typeof chain)[number] | undefined, t: string): boolean => !!e && e.red && (excludesNothing(e) || e.failed!.has(t));
  /** Red in a shard that named no test, and t not named: whether it failed t is unknown. */
  const shardBlind = (e: (typeof chain)[number], t: string): boolean => e.red && !!e.failed && !e.failed.has(t) && [...e.failed].some((x) => !isTest(x));
  /** Positively named as failing in this run — the only evidence that counts toward "deterministic", decided per test. */
  const named = (e: (typeof chain)[number], t: string): boolean => isTest(t) && e.red && !!e.failed && e.failed.has(t);

  const suspectedFlakes: ReleaseLaneVerdict['suspectedFlakes'] = [];
  chain.forEach((e, i) => {
    if (!e.red || !e.failed || i === chain.length - 1) return;
    for (const t of e.failed) if (!fails(chain[i - 1], t) && !fails(chain[i + 1], t)) suspectedFlakes.push({ test: t, runId: e.run.id, sha: e.sha });
  });
  const latest = chain.at(-1);
  if (!latest) return { state: 'UNKNOWN', latestRunId: null, latestSha: null, breakages: [], suspectedFlakes };
  if (!latest.red) return { state: 'GREEN', latestRunId: latest.run.id, latestSha: latest.sha, breakages: [], suspectedFlakes };

  const groups = new Map<string, SuiteBreakage>();
  for (const t of latest.failed ? [...latest.failed].sort() : ['(the failure could not be identified)']) {
    let start = chain.length - 1;
    while (start > 0 && fails(chain[start - 1], t)) start--;
    const first = chain[start]!;
    const before = start > 0 ? chain[start - 1]! : null;
    // A run red only in a shard that named no test may or may not have failed t, so the merge after it stays a
    // candidate: the range ends at the first run that names t (or the first one that is not shard-blind to it).
    let end = start;
    while (end < chain.length - 1 && shardBlind(chain[end]!, t)) end++;
    const last = chain[end]!;
    const key = `${first.sha}|${before?.sha ?? ''}|${last.sha}`;
    const existing = groups.get(key);
    if (existing) { existing.tests.push(t); continue; }
    const lo = before ? commits.findIndex((c) => c.headSha === before.sha) + 1 : 0;
    const hi = commits.findIndex((c) => c.headSha === last.sha);
    const candidates = commits.slice(lo, hi + 1).map(merge);
    const failedRuns = chain.slice(start).map((e) => e.run.id);
    const namedRuns = chain.slice(start).filter((e) => named(e, t)).length;
    groups.set(key, {
      tests: [t], firstFailedRunId: first.run.id, firstFailedSha: first.sha, lastPassedRunId: before?.run.id ?? null, lastPassedSha: before?.sha ?? null,
      // With no completed commit before the first failure in the window the range is open: nothing is isolated.
      breaking: before && candidates.length === 1 ? candidates[0]! : null,
      candidates, classification: namedRuns >= 2 ? 'DETERMINISTIC' : 'FIRST_FAILURE', failedRuns,
    });
  }
  return { state: 'RED', latestRunId: latest.run.id, latestSha: latest.sha, breakages: [...groups.values()], suspectedFlakes };
}

/**
 * A completed run's jobs never change, so what failed in it is read once per process: the failing test files, read
 * from the annotations the suite's `--reporter=github-actions` leaves on each red shard (a shard's name is no identity —
 * vitest assigns files to shards by hashed position, so adding any test file moves others between shards). A red job
 * that names no test (a job timeout, a setup failure) is named by its job, and says so.
 */
const failedJobsRead = new Map<number, { failed: string[]; complete: boolean }>();
/** A merged pull request's commits never change either: the sessions their trailers name, read once per process. */
const pullSessionsRead = new Map<number, string[]>();
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

/** A test file as the repository names it: the runner may report it absolute, under the checkout. */
function repositoryPath(path: string, repositoryName: string): string {
  const p = path.replace(/\\/g, '/');
  if (!p.startsWith('/')) return p.replace(/^\.\//, '');
  const at = p.lastIndexOf(`/${repositoryName}/`);
  return at >= 0 ? p.slice(at + repositoryName.length + 2) : p;
}

/**
 * One check run's annotations. forge.ts has no reader for them and this bin owns only the coordinator, so it is read
 * here with the forge's own variables: the same token variable (never logged) and the same API base.
 */
async function readAnnotations(slug: string, checkRunId: number, tokenVariable: string): Promise<{ path?: string; annotation_level?: string }[]> {
  const token = (process.env[tokenVariable] ?? '').trim();
  const base = (process.env['BRAIN_FORGE_API_BASE'] ?? '').trim() || 'https://api.github.com';
  const response = await fetch(`${base}/repos/${slug}/check-runs/${checkRunId}/annotations?per_page=100`, {
    headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'brain-software-factory', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
  if (!response.ok) throw new Error(`the forge answered ${response.status} for a check run's annotations`);
  const body = (await response.json()) as unknown;
  return Array.isArray(body) ? (body as { path?: string; annotation_level?: string }[]) : [];
}

async function withinBudget<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(`the forge did not answer within ${ms} ms`)), ms); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Read the canonical suite through the forge and record what it shows. Not configured (no forge token): not read. */
async function observeReleaseLane(anchor: string, nowMs: number): Promise<void> {
  const forge = await import('../factory/forge.ts');
  if (!(process.env[forge.FORGE_TOKEN_VARIABLE] ?? '').trim()) return;
  const repository = forge.parseRemote(RELEASE_LANE.repository);
  if (!repository) throw new Error('the canonical repository is not one the forge can read');
  await withinBudget(RELEASE_LANE.budgetMs, (async () => {
    const since = new Date(nowMs - RELEASE_LANE.lookbackHours * 3_600_000).toISOString();
    const raw: Record<string, unknown>[] = [];
    for (let page = 1; page <= RELEASE_LANE.maxPages; page++) {
      const reply = await forge.listWorkflowRunsPage(repository, since, page);
      if (!reply.ok || !reply.body) throw new Error(reply.reason ?? `the forge answered ${reply.status}`);
      raw.push(...(reply.body.runs as Record<string, unknown>[]));
      if (reply.body.runs.length < 100) break;
    }
    const runs: SuiteRun[] = raw
      .filter((r) => r['name'] === RELEASE_LANE.workflow && r['head_branch'] === RELEASE_LANE.branch && typeof r['id'] === 'number' && typeof r['head_sha'] === 'string')
      .map((r) => {
        const commit = (r['head_commit'] ?? {}) as { message?: string; author?: { name?: string } };
        return { id: r['id'] as number, headSha: r['head_sha'] as string, status: String(r['status'] ?? ''), conclusion: typeof r['conclusion'] === 'string' ? r['conclusion'] : null, createdAt: String(r['created_at'] ?? ''), message: commit.message ?? null, author: commit.author?.name ?? null };
      });
    const reds = runs.filter((r) => r.status === 'completed' && RED_CONCLUSIONS.has(r.conclusion ?? '')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const r of reds.filter((x) => !failedJobsRead.has(x.id)).slice(0, RELEASE_LANE.maxJobReads)) {
      const reply = await forge.listRunJobs(repository, r.id);
      if (!reply.ok || !reply.body) throw new Error(reply.reason ?? `the forge answered ${reply.status}`);
      const redJobs = (reply.body as { id?: number; name?: string; conclusion?: string | null }[])
        .filter((j) => RED_CONCLUSIONS.has(j.conclusion ?? '') && j.name !== RELEASE_LANE.verdictJob);
      const failed = new Set<string>();
      let complete = true;
      for (const j of redJobs) {
        const errors = typeof j.id === 'number' ? (await readAnnotations(repository.slug, j.id, forge.FORGE_TOKEN_VARIABLE)).filter((a) => a.annotation_level === 'failure') : [];
        const tests = errors.map((a) => repositoryPath(String(a.path ?? ''), repository.name)).filter((path) => TEST_FILE.test(path));
        if (errors.length >= RELEASE_LANE.annotationCap) complete = false;
        if (tests.length) tests.forEach((t) => failed.add(t));
        else failed.add(`${String(j.name ?? 'unnamed job')} (no failing test named)`);
      }
      failedJobsRead.set(r.id, { failed: [...failed], complete });
    }
    let pulls: { number: number; author: string | null; title: string | null; mergeSha: string | null; headRef: string | null }[] = [];
    if (reds.length) {
      // Only to name the author; a commit's own author stands in when the list cannot be read.
      const reply = await forge.listClosedPullRequestsPage(repository, 1);
      if (reply.ok && reply.body) {
        pulls = (reply.body as { number?: number; user?: { login?: string }; title?: string; merge_commit_sha?: string | null; head?: { ref?: string } }[])
          .filter((p) => typeof p.number === 'number')
          .map((p) => ({ number: p.number!, author: p.user?.login ?? null, title: p.title ?? null, mergeSha: p.merge_commit_sha ?? null, headRef: p.head?.ref ?? null }));
      }
    }
    const read = runs.filter((r) => failedJobsRead.has(r.id));
    const failures = Object.fromEntries(read.map((r) => [r.id, failedJobsRead.get(r.id)!.failed]));
    const incomplete = read.filter((r) => !failedJobsRead.get(r.id)!.complete).map((r) => r.id);
    const verdict = assessReleaseLane({ runs, failures, incomplete, pulls });
    // A merge commit carries no trailers of its own: its pull request's commits do. Read them (once per PR per
    // process) for every merge a breakage names, so the authoring session is known, not guessed from a login.
    const named = verdict.breakages.flatMap((b) => (b.breaking ? [b.breaking] : b.candidates));
    for (const m of named.filter((x) => x.pr !== null).slice(0, RELEASE_LANE.maxCommitReads)) {
      if (!pullSessionsRead.has(m.pr!)) {
        const reply = await forge.listPullRequestCommits(repository, m.pr!);
        if (!reply.ok || !reply.body) continue;
        pullSessionsRead.set(m.pr!, [...new Set((reply.body as { commit?: { message?: string } }[]).flatMap((c) => sessionsOf(c.commit?.message)))]);
      }
      m.sessions = [...new Set([...(m.sessions ?? []), ...pullSessionsRead.get(m.pr!)!])];
    }
    await recordReleaseLane(anchor, verdict, nowMs);
  })());
}

const shortSha = (s: string | null): string => (s ?? '').slice(0, 7);
const mergeName = (m: SuiteMerge): string => `${m.pr !== null ? `PR #${m.pr}` : 'merge'} ${shortSha(m.sha)}${m.author ? ` by ${m.author}` : ''}`;

/**
 * Who authored a merge, from Brain's own records and the merge's own commits — never from a GitHub login, which every
 * session shares. In order: the Factory campaign whose pull request or branch it was; the campaign a session named in
 * its commit trailers worked (`factory_events.session_id`); the bin a Brain worker session held (`worker_sessions`);
 * and otherwise the authoring session itself, which is an address even when Brain holds no other record of it.
 * A merge with none of these is unresolved, and says so.
 */
export type MergeAuthorProgram =
  | { kind: 'FACTORY_CAMPAIGN'; campaignId: string; changeRequestId: string; projectId: string; sessionRef: string | null }
  | { kind: 'WORKER_BIN'; binId: string; projectId: string; sessionRef: string }
  | { kind: 'SESSION'; sessionRef: string };
/** The forms one session is recorded under: its trailer (`session_<id>`) and its provider id (`cse_<id>`). */
const sessionForms = (s: string): string[] => { const id = s.replace(/^(session|cse)_/, ''); return [`session_${id}`, `cse_${id}`, s]; };
export async function resolveMergeAuthor(m: SuiteMerge): Promise<MergeAuthorProgram[]> {
  const db = getDb();
  const byPr = m.pr !== null
    ? await db.get<{ id: string; change_request_id: string; project_id: string }>(
      `SELECT id, change_request_id, project_id FROM factory_campaigns WHERE pr_ref = ? OR pr_url LIKE ? ORDER BY created_at DESC LIMIT 1`,
      [`#${m.pr}`, `%/pull/${m.pr}`],
    )
    : undefined;
  const row = byPr ?? (m.headRef
    ? await db.get<{ id: string; change_request_id: string; project_id: string }>(
      `SELECT id, change_request_id, project_id FROM factory_campaigns WHERE integration_branch = ? OR pr_ref = ? ORDER BY created_at DESC LIMIT 1`,
      [m.headRef, m.headRef],
    )
    : undefined);
  if (row) return [{ kind: 'FACTORY_CAMPAIGN', campaignId: row.id, changeRequestId: row.change_request_id, projectId: row.project_id, sessionRef: null }];
  const out: MergeAuthorProgram[] = [];
  for (const session of m.sessions ?? []) {
    const forms = sessionForms(session);
    const marks = forms.map(() => '?').join(', ');
    const campaign = await db.get<{ id: string; change_request_id: string; project_id: string }>(
      `SELECT c.id, c.change_request_id, c.project_id FROM factory_events e JOIN factory_campaigns c ON c.id = e.campaign_id WHERE e.session_id IN (${marks}) ORDER BY e.at DESC LIMIT 1`, forms,
    );
    if (campaign) { out.push({ kind: 'FACTORY_CAMPAIGN', campaignId: campaign.id, changeRequestId: campaign.change_request_id, projectId: campaign.project_id, sessionRef: session }); continue; }
    const worker = await db.get<{ bin_id: string; project_id: string }>(
      `SELECT w.bin_id, b.project_id FROM worker_sessions w JOIN bins b ON b.id = w.bin_id WHERE w.session_ref IN (${marks}) ORDER BY w.observed_at DESC LIMIT 1`, forms,
    );
    out.push(worker ? { kind: 'WORKER_BIN', binId: worker.bin_id, projectId: worker.project_id, sessionRef: session } : { kind: 'SESSION', sessionRef: session });
  }
  return out;
}
const AUTHOR_PROGRAM_EVIDENCE = 'author_program';
const authorProgramRef = (p: MergeAuthorProgram, m: SuiteMerge): string =>
  `${p.kind === 'FACTORY_CAMPAIGN' ? `factory_campaign:${p.campaignId}` : p.kind === 'WORKER_BIN' ? `worker_bin:${p.binId}` : `session:${p.sessionRef}`} ${mergeName(m)}${p.kind !== 'FACTORY_CAMPAIGN' || p.sessionRef ? ` session ${p.sessionRef}` : ''}`;

/** Record the lane as COORDINATOR team statuses: one FAILED subject per breakage, DONE for one that no longer fails. */
async function recordReleaseLane(anchor: string, v: ReleaseLaneVerdict, nowMs: number): Promise<void> {
  if (v.state === 'UNKNOWN' || v.latestRunId === null) return;
  const prior = await getDb().all<{ payload: string }>(
    `SELECT payload FROM project_events WHERE project_id = ? AND event_type = ? AND entity_id LIKE ? AND created_at >= ? ORDER BY created_at`,
    [anchor, COORDINATION_EVENTS.status, `coord-status.COORDINATOR.${RELEASE_LANE.eventPrefix}.%`, isoDaysAgo(nowMs, 14)],
  );
  const latestBySubject = new Map<string, TeamStatusEventV1>();
  for (const row of prior) {
    const e = parse(row.payload) as unknown as TeamStatusEventV1;
    const cur = latestBySubject.get(e.subject?.ref);
    if (e.subject?.ref && (!cur || cur.sequence <= e.sequence)) latestBySubject.set(e.subject.ref, e);
  }
  const base = { schema: STATUS_SCHEMA, objective: null, objectiveClass: 'SUPPORT_INFRASTRUCTURE', producer: 'COORDINATOR', observedAt: new Date(nowMs).toISOString(), sequence: v.latestRunId, responsibleOwner: null, dependencies: [] };
  const current = new Set<string>();
  for (const b of v.breakages) {
    const ref = `canonical-suite:${shortSha(b.firstFailedSha)}`;
    current.add(ref);
    const culprit = b.breaking
      ? `Breaking merge: ${mergeName(b.breaking)}.`
      : `The completed runs cannot separate the merges${b.lastPassedSha ? ` since green ${shortSha(b.lastPassedSha)}` : ' (no green run in the window)'}: ${b.candidates.map(mergeName).join(', ')}.`;
    const authored = await Promise.all((b.breaking ? [b.breaking] : b.candidates).map(async (m) => ({ m, programs: await resolveMergeAuthor(m).catch(() => [] as MergeAuthorProgram[]) })));
    const detail = `The canonical Postgres suite is red on ${shortSha(v.latestSha)} (run ${v.latestRunId}). Failing: ${b.tests.join(', ')} — since ${shortSha(b.firstFailedSha)} (run ${b.firstFailedRunId}), ${b.classification} over ${b.failedRuns.length} consecutive completed canonical run(s)${b.classification === 'DETERMINISTIC' ? '; not a flake, so it is not re-run as one' : ''}. ${culprit}`;
    await postTeamStatus({
      ...base, eventId: `${RELEASE_LANE.eventPrefix}.${v.latestRunId}.${shortSha(b.firstFailedSha)}`, subject: { kind: 'ARTIFACT', ref }, status: 'FAILED',
      // A merge Brain's Factory produced belongs to the repair team; its campaign is where the finding is delivered.
      responsibleOwner: authored.some((a) => a.programs.length) ? 'IMPROVEMENT' : null,
      evidence: [
        { kind: 'postgres_suite_run', ref: `${b.failedRuns.join(', ')} (${RELEASE_LANE.branch})` },
        ...(b.lastPassedRunId !== null ? [{ kind: 'last_green_run', ref: `${b.lastPassedRunId} ${shortSha(b.lastPassedSha)}` }] : []),
        ...authored.flatMap(({ m, programs }) => programs.length
          ? programs.map((program) => ({ kind: AUTHOR_PROGRAM_EVIDENCE, ref: authorProgramRef(program, m) }))
          : [{ kind: 'author_unresolved', ref: `${mergeName(m)}${m.headRef ? ` from ${m.headRef}` : ''}: no Brain record and no Claude-Session trailer names who produced it` }]),
        ...b.tests.map((t) => ({ kind: 'failed', ref: t })),
        ...(b.breaking ? [b.breaking] : b.candidates).map((m) => ({ kind: 'merge', ref: mergeName(m) })),
      ],
      finding: { code: RELEASE_LANE.findingCode, severity: 'HIGH', detail },
      nextAction: b.breaking
        ? `the author of ${mergeName(b.breaking)} fixes or reverts it; every Deploy is refused until the canonical suite is green`
        : `the authors of ${b.candidates.map(mergeName).join(', ')} establish which one broke it (a run on each commit separates them)`,
      resolutionCondition: 'a completed green Postgres suite on the canonical tip, or the failing tests passing there',
    }, 'coordinator:release-lane');
  }
  for (const [ref, e] of latestBySubject) {
    if (e.status === 'DONE' || current.has(ref) || e.sequence >= v.latestRunId) continue;
    await postTeamStatus({
      ...base, eventId: `${RELEASE_LANE.eventPrefix}.${v.latestRunId}.${ref.split(':').at(-1)}.done`, subject: { kind: 'ARTIFACT', ref }, status: 'DONE',
      evidence: [{ kind: 'postgres_suite_run', ref: `${v.latestRunId} ${shortSha(v.latestSha)} ${v.state === 'GREEN' ? 'success' : 'red without these tests'}` }],
      finding: null, nextAction: null, resolutionCondition: null,
    }, 'coordinator:release-lane');
  }
}

// ---------------------------------------------------------------------------------------------- acting

/** Route one finding to its investigator through failure memory, once. Returns whether it was routed now. */
async function routeFinding(anchor: string, f: Finding, routed: Record<string, string>): Promise<boolean> {
  if (!f.route || SHOWN_NOT_ROUTED.has(f.code)) return false;
  const entityId = `coord-finding.${f.key}`;
  if (routed[f.key]) return false; // this episode is already with its investigator
  const { reportFailure } = await import('../failureMemory/guard.ts');
  const inv = await reportFailure(
    { cycle: f.route.cycle === 'SHARED' ? (f.objectiveClass === 'RESEARCH_SYSTEM' ? 'RESEARCH' : 'PLANNING') : f.route.cycle, entryPoint: 'MONITORING', goalId: f.goalId, operation: `coordinator:${f.code}`, message: f.detail, failureCode: f.code, classification: f.route.classification, workRef: f.key },
    { mechanismId: f.route.mechanismId, projectId: anchor },
  );
  const deliveredTo = await deliverToAuthors(anchor, f);
  await recordEvent({
    projectId: anchor,
    entityType: 'PROJECT',
    entityId,
    eventType: COORDINATION_EVENTS.finding,
    payload: { schema: STATUS_SCHEMA, key: f.key, code: f.code, severity: f.severity, objectiveClass: f.objectiveClass, goalId: f.goalId, subject: f.subject, detail: f.detail, evidence: f.evidence, owner: f.owner, mechanismId: f.route.mechanismId, investigationRoute: inv?.route ?? null, deliveredTo, nextAction: f.nextAction, resolutionCondition: f.resolutionCondition },
  });
  return true;
}

/**
 * Deliver a finding to whoever authored the change it names (A03), where that author reads its own work — not as a
 * name in prose:
 * - a Factory campaign: appended to its ledger (`factory_events`, kind CANONICAL_SUITE_BROKEN, naming the sessions
 *   that worked it) and investigated on its project;
 * - a Brain worker session's bin: investigated on that bin's project, with the bin and session as its work reference;
 * - any other session (a direct session Brain holds no record of): investigated on the anchor project with the session
 *   itself as the work reference, so a reading of failure memory by that session finds it.
 * Returns where it went.
 */
export interface AuthorDelivery { kind: MergeAuthorProgram['kind']; campaignId: string | null; binId: string | null; sessionRef: string | null; projectId: string; sessions: string[]; factoryEventId: string | null }
async function deliverToAuthors(anchor: string, f: Finding): Promise<AuthorDelivery[]> {
  const prefix = `${AUTHOR_PROGRAM_EVIDENCE} `;
  const refs = [...new Set(f.evidence.filter((e) => e.startsWith(prefix)).map((e) => e.slice(prefix.length)))];
  if (!refs.length) return [];
  const { recordFactoryEvent } = await import('../../repos/factoryFleet.ts');
  const { reportFailure } = await import('../failureMemory/guard.ts');
  const out: AuthorDelivery[] = [];
  const seen = new Set<string>();
  const investigate = (workRef: string, projectId: string) => reportFailure(
    { cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: `coordinator:${f.code}:${workRef}`, message: f.detail, failureCode: f.code, classification: f.route?.classification ?? 'BROKEN_SOFTWARE_OR_HANDOFF', workRef },
    { mechanismId: f.route?.mechanismId ?? null, projectId },
  );
  for (const ref of refs) {
    const target = ref.split(' ')[0]!;
    const session = / session (\S+)/.exec(ref)?.[1] ?? null;
    if (seen.has(target)) continue;
    seen.add(target);
    if (target.startsWith('factory_campaign:')) {
      const campaignId = target.slice('factory_campaign:'.length);
      const row = await getDb().get<{ project_id: string }>('SELECT project_id FROM factory_campaigns WHERE id = ?', [campaignId]);
      if (!row) continue;
      const sessions = (await getDb().all<{ session_id: string }>(
        `SELECT DISTINCT session_id FROM factory_events WHERE campaign_id = ? AND session_id IS NOT NULL ORDER BY session_id LIMIT 10`, [campaignId],
      )).map((x) => x.session_id);
      const ev = await recordFactoryEvent({
        campaignId, kind: 'CANONICAL_SUITE_BROKEN', evidenceClass: 'MEASURED',
        detail: { findingKey: f.key, subject: f.subject, detail: f.detail, evidence: f.evidence, nextAction: f.nextAction, resolutionCondition: f.resolutionCondition, authorSessions: sessions },
      });
      await investigate(campaignId, row.project_id);
      out.push({ kind: 'FACTORY_CAMPAIGN', campaignId, binId: null, sessionRef: session, projectId: row.project_id, sessions, factoryEventId: ev.id });
    } else if (target.startsWith('worker_bin:')) {
      const binId = target.slice('worker_bin:'.length);
      const row = await getDb().get<{ project_id: string }>('SELECT project_id FROM bins WHERE id = ?', [binId]);
      if (!row) continue;
      await investigate(`bin:${binId}${session ? ` ${session}` : ''}`, row.project_id);
      out.push({ kind: 'WORKER_BIN', campaignId: null, binId, sessionRef: session, projectId: row.project_id, sessions: session ? [session] : [], factoryEventId: null });
    } else if (target.startsWith('session:')) {
      const sessionRef = target.slice('session:'.length);
      await investigate(`session:${sessionRef}`, anchor);
      out.push({ kind: 'SESSION', campaignId: null, binId: null, sessionRef, projectId: anchor, sessions: [sessionRef], factoryEventId: null });
    }
  }
  return out;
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
  const view = deriveView(readings);
  const routed: string[] = [];
  const resumed: string[] = [];
  const routedRead = !readings.missing.some((m) => m.startsWith('routed findings ('));
  for (const f of view.findings) {
    try {
      if (routedRead && await routeFinding(anchor, f, readings.routed)) routed.push(f.key);
      if (await resumeAffected(anchor, f, nowMs, readings.resumptions)) resumed.push(f.key);
    } catch (error) {
      readings.missing.push(`acting on ${f.key} (${String((error as Error)?.message ?? error).slice(0, 120)})`);
    }
  }
  const closed = readings.missing.length ? [] : await closeCleared(anchor, view, readings);
  const report = await reportIfDue(anchor, view, readings, previous, nowMs);
  const fresh = await openEpisodes(anchor, nowMs).then((m) => Object.fromEntries([...m].map(([k, v]) => [k, v.at]))).catch(() => readings.routed);
  const escalations = routedRead ? await escalate(anchor, view, readings.cadence, fresh) : [];
  await recordEvent({ projectId: anchor, entityType: 'PROJECT', entityId: 'coordinator.pass', eventType: COORDINATION_EVENTS.pass, payload: { findings: view.findings.length, routed: routed.length, resumed: resumed.length, closed: closed.length, report: report?.noticeId ?? null, escalations: escalations.length, partial: readings.missing.slice(0, 10) } });
  return { at: readings.now, routed, resumed, closed, report, escalations, partial: readings.missing, view };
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
  failedJobsRead.clear();
  pullSessionsRead.clear();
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
    serving: readings.execution?.serving ?? null,
    execution: view.execution,
    operatorRuns: readings.operatorRuns ?? null,
    pools: readings.pools,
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
