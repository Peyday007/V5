/**
 * Whether Brain is getting better, counted from production rows (§87).
 *
 * Every metric has a definition, a numerator and a denominator
 * (`domain/improvement.ts` METRICS), and says INSUFFICIENT_DATA below its
 * minimum sample rather than a number. Nothing here is estimated, and nothing
 * here writes: the loop records what it reads as an `improvement_events` row.
 */
import { getDb } from '../../db/database.ts';
import {
  classifyClaimRejection,
  classifyFreeLaneFailure,
  compare,
  type Comparison,
  METRIC_KEYS,
  METRICS,
  reading,
  type FailureCount,
  type MetricKey,
  type MetricReading,
} from '../../domain/improvement.ts';
import { advancedOutcome, FUNNEL_ENDED_STATES, FUNNEL_READY_STATES, type OutcomeOpening } from '../../domain/researchFunnel.ts';
import { goalRoutePrefix, routeGoalOf, SUPERSEDED_PREFIX } from '../../domain/routeOrigin.ts';

const n = (value: number | string | null | undefined): number => Number(value ?? 0);

async function freeLane(from: string, to: string, fragmentsOnly: boolean): Promise<{ ok: number; failed: number; provider: number }> {
  const rows = await getDb().all<{ outcome: string; n: number | string }>(
    `SELECT outcome, COUNT(*) AS n FROM bin_events
      WHERE event_type = 'FREE_LANE_ITEM' AND at >= ? AND at < ? ${fragmentsOnly ? "AND workload_class = 'RESEARCH_FRAGMENT'" : ''}
      GROUP BY outcome`,
    [from, to],
  );
  const get = (outcome: string): number => n(rows.find((r) => r.outcome === outcome)?.n);
  return { ok: get('SUBMITTED'), failed: get('FAILED_RETRYABLE'), provider: get('RELEASED_TRANSIENT') };
}

/** One metric over [from, to). */
export async function readMetric(key: MetricKey, from: string, to: string): Promise<MetricReading> {
  const db = getDb();
  switch (key) {
    case 'FREE_LANE_PASS_RATE':
    case 'FREE_LANE_FRAGMENT_PASS_RATE': {
      const lane = await freeLane(from, to, key === 'FREE_LANE_FRAGMENT_PASS_RATE');
      const all = lane.ok + lane.failed + lane.provider;
      return reading(key, from, to, lane.ok, lane.ok + lane.failed, undefined, {
        providerErrorShare: all > 0 ? Number((lane.provider / all).toFixed(3)) : 0,
      });
    }
    case 'ACCEPTED_CLAIM_RATE': {
      const row = await db.get<{ total: number | string; accepted: number | string | null }>(
        'SELECT COUNT(*) AS total, SUM(accepted) AS accepted FROM research_claims WHERE created_at >= ? AND created_at < ?',
        [from, to],
      );
      return reading(key, from, to, n(row?.accepted), n(row?.total));
    }
    case 'RESEARCH_JOB_SUCCESS_RATE': {
      const rows = await db.all<{ status: string; n: number | string }>(
        `SELECT status, COUNT(*) AS n FROM research_orchestrations
          WHERE status IN ('COMPLETE', 'COMPLETE_WITH_GAPS', 'FAILED', 'NEEDS_HUMAN', 'CANCELLED')
            AND COALESCE(completed_at, failed_at, cancelled_at, updated_at) >= ?
            AND COALESCE(completed_at, failed_at, cancelled_at, updated_at) < ?
          GROUP BY status`,
        [from, to],
      );
      const ok = rows.filter((r) => r.status === 'COMPLETE' || r.status === 'COMPLETE_WITH_GAPS').reduce((a, r) => a + n(r.n), 0);
      // A packet Brain cancelled (superseded, retired) was not a job that failed; it is reported beside the rate.
      const cancelled = n(rows.find((r) => r.status === 'CANCELLED')?.n);
      const all = rows.reduce((a, r) => a + n(r.n), 0) - cancelled;
      return reading(key, from, to, ok, all, undefined, { cancelled });
    }
    case 'CONSTRUCTED_ROUND_YIELD': {
      const row = await db.get<{ total: number | string; yielded: number | string | null }>(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN found > 0 THEN 1 ELSE 0 END) AS yielded FROM cash_discovery_rounds
          WHERE bucket_id LIKE ? AND state IN ('HARVESTED', 'ABANDONED') AND updated_at >= ? AND updated_at < ?`,
        ['%-mx-%', from, to],
      );
      return reading(key, from, to, n(row?.yielded), n(row?.total));
    }
    case 'READY_OPPORTUNITIES_PER_DAY': {
      const row = await db.get<{ n: number | string }>(
        "SELECT COUNT(*) AS n FROM cash_events WHERE kind = 'CASH_OPPORTUNITY_READY' AND created_at >= ? AND created_at < ?",
        [from, to],
      );
      return reading(key, from, to, n(row?.n), 0);
    }
    case 'OBJECTIVE_HOURS_MEDIAN': {
      const rows = await db.all<{ created_at: string; completed_at: string }>(
        `SELECT created_at, completed_at FROM research_orchestrations
          WHERE status IN ('COMPLETE', 'COMPLETE_WITH_GAPS') AND completed_at >= ? AND completed_at < ?`,
        [from, to],
      );
      const hours = rows
        .map((r) => (Date.parse(r.completed_at) - Date.parse(r.created_at)) / 3_600_000)
        .filter((h) => Number.isFinite(h) && h >= 0)
        .sort((a, b) => a - b);
      const mid = hours.length === 0 ? null : hours.length % 2 ? hours[(hours.length - 1) / 2]! : (hours[hours.length / 2 - 1]! + hours[hours.length / 2]!) / 2;
      return reading(key, from, to, hours.length, hours.length, mid);
    }
    case 'OWNER_INTERVENTIONS_PER_DAY': {
      const asks = await db.get<{ n: number | string }>(
        'SELECT COUNT(*) AS n FROM russell_human_requests WHERE created_at >= ? AND created_at < ?',
        [from, to],
      );
      const parked = await db.get<{ n: number | string }>(
        "SELECT COUNT(*) AS n FROM research_orchestrations WHERE status = 'NEEDS_HUMAN' AND updated_at >= ? AND updated_at < ?",
        [from, to],
      );
      return reading(key, from, to, n(asks?.n) + n(parked?.n), 0);
    }
    case 'AUTO_RECOVERY_RATE': {
      const rows = await db.all<{ state: string; n: number | string }>(
        `SELECT state, COUNT(*) AS n FROM work_items
          WHERE attempt_count > 1 AND state IN ('SUCCEEDED', 'FAILED') AND updated_at >= ? AND updated_at < ?
          GROUP BY state`,
        [from, to],
      );
      const ok = n(rows.find((r) => r.state === 'SUCCEEDED')?.n);
      return reading(key, from, to, ok, rows.reduce((a, r) => a + n(r.n), 0));
    }
    case 'PLANNING_BRAIN_DEFECT_RATE': {
      const p = await planningDefects(from, to);
      return reading(key, from, to, p.defective, p.checks);
    }
    case 'RESEARCH_DEFECT_RATE': {
      const r = await researchDefects(from, to);
      return reading(key, from, to, r.defective, r.resolved);
    }
    case 'ENGINEERING_CYCLE_HOURS_MEDIAN': {
      // §115: the cycles stored as ENGINEERING_CYCLE evidence, newest reading winning per pull request.
      const { storedCycles } = await import('../engineering/cycle.ts');
      const { cycleHoursIn } = await import('../../domain/engineeringCycle.ts');
      const stored = await storedCycles({ limit: 50 }).catch(() => []);
      const { median, samples } = cycleHoursIn(stored.map((s) => s.reading).reverse(), from, to);
      return reading(key, from, to, samples, samples, median);
    }
  }
}

export interface Scoreboard {
  from: string;
  to: string;
  metrics: MetricReading[];
  /**
   * Gaps Brain identified and closed by itself over the same window (AUTO-20-4).
   * Part of the scoreboard rather than a separate report, so every reader of the
   * scoreboard — the improvement reading, `admin improvement show` — carries it.
   */
  gaps: GapMeasures;
}

/** Every metric over one window, and the gaps identified and closed in it. */
export async function readScoreboard(from: string, to: string): Promise<Scoreboard> {
  const metrics: MetricReading[] = [];
  for (const key of METRIC_KEYS) metrics.push(await readMetric(key, from, to));
  return { from, to, metrics, gaps: await readGapMeasures(from, to) };
}

/** Free-lane failures by class over [from, to), with up to five verbatim reasons each. */
export async function freeLaneFailures(from: string, to: string): Promise<{ attempts: number; failures: FailureCount[] }> {
  const rows = await getDb().all<{ outcome: string; reason: string | null }>(
    `SELECT outcome, reason FROM bin_events
      WHERE event_type = 'FREE_LANE_ITEM' AND workload_class = 'RESEARCH_FRAGMENT' AND at >= ? AND at < ?
        AND outcome IN ('SUBMITTED', 'FAILED_RETRYABLE')`,
    [from, to],
  );
  const byClass = new Map<string, FailureCount>();
  for (const row of rows) {
    if (row.outcome !== 'FAILED_RETRYABLE') continue;
    const cls = classifyFreeLaneFailure(row.reason);
    const entry = byClass.get(cls) ?? { cls, n: 0, samples: [] };
    entry.n += 1;
    if (entry.samples.length < 5 && row.reason) entry.samples.push(row.reason.slice(0, 300));
    byClass.set(cls, entry);
  }
  return { attempts: rows.length, failures: [...byClass.values()].sort((a, b) => b.n - a.n) };
}

/** Rejected claims by class over [from, to). */
export async function claimRejections(from: string, to: string): Promise<{ claims: number; rejections: FailureCount[] }> {
  const total = await getDb().get<{ n: number | string }>(
    'SELECT COUNT(*) AS n FROM research_claims WHERE created_at >= ? AND created_at < ?',
    [from, to],
  );
  // Judged claims only. A claim whose fragment has no gate verdict yet carries accepted = 0 and no
  // reason because nothing has judged it; counting it as "NO_REASON_RECORDED" (373 in a week,
  // 2026-11-04) reported unjudged work as unexplained rejections.
  const rows = await getDb().all<{ rejection_reason: string | null }>(
    `SELECT c.rejection_reason FROM research_claims c JOIN research_fragments f ON f.id = c.fragment_id
      WHERE c.accepted = 0 AND f.status IN ('ACCEPTED', 'BLOCKED') AND c.created_at >= ? AND c.created_at < ? LIMIT 5000`,
    [from, to],
  );
  const byClass = new Map<string, FailureCount>();
  for (const row of rows) {
    const cls = classifyClaimRejection(row.rejection_reason);
    const entry = byClass.get(cls) ?? { cls, n: 0, samples: [] };
    entry.n += 1;
    if (entry.samples.length < 5 && row.rejection_reason) entry.samples.push(row.rejection_reason.slice(0, 300));
    byClass.set(cls, entry);
  }
  return { claims: n(total?.n), rejections: [...byClass.values()].sort((a, b) => b.n - a.n) };
}

/** How packets that settled over [from, to) ended, by status and block cause. */
export async function packetOutcomes(from: string, to: string): Promise<{ settled: number; causes: FailureCount[] }> {
  const rows = await getDb().all<{ status: string; failure_reason: string | null }>(
    `SELECT status, failure_reason FROM research_orchestrations
      WHERE status IN ('COMPLETE', 'COMPLETE_WITH_GAPS', 'FAILED', 'NEEDS_HUMAN', 'CANCELLED')
        AND COALESCE(completed_at, failed_at, cancelled_at, updated_at) >= ?
        AND COALESCE(completed_at, failed_at, cancelled_at, updated_at) < ?`,
    [from, to],
  );
  const byClass = new Map<string, FailureCount>();
  for (const row of rows) {
    if (row.status === 'CANCELLED') continue;
    if (row.status !== 'NEEDS_HUMAN' && row.status !== 'FAILED') continue;
    const entry = byClass.get(row.status) ?? { cls: row.status, n: 0, samples: [] };
    entry.n += 1;
    if (entry.samples.length < 5 && row.failure_reason) entry.samples.push(row.failure_reason.slice(0, 300));
    byClass.set(row.status, entry);
  }
  return { settled: rows.filter((r) => r.status !== 'CANCELLED').length, causes: [...byClass.values()] };
}

/**
 * Completed planning checks over [from, to), and the Brain defects among them grouped by mechanism with the distinct
 * goals each reached (`planningCycle.routeFinding`): what `planningDefectWeaknesses` and PLANNING_BRAIN_DEFECT_RATE read.
 */
export async function planningDefects(from: string, to: string): Promise<{ checks: number; defective: number; causes: (FailureCount & { goals: number })[] }> {
  const { routeFinding } = await import('../../domain/planningCycle.ts');
  const rows = await getDb().all<{ workstream_id: string; detail: unknown; created_at: string }>(
    `SELECT workstream_id, detail, created_at FROM workstream_events WHERE kind = 'PLANNING_CHECK' AND created_at >= ? AND created_at < ? LIMIT 5000`,
    [from, to],
  );
  const byMechanism = new Map<string, FailureCount & { goalSet: Set<string> }>();
  let checks = 0;
  let defective = 0;
  for (const row of rows) {
    const d = (typeof row.detail === 'string' ? JSON.parse(row.detail || '{}') : (row.detail ?? {})) as { revisionId?: string; problems?: { code: string; detail: string; basis?: string }[]; brain?: { financial?: { status?: string; grounds?: { basis: string; detail: string }[] } } };
    if (d.brain?.financial?.status === 'EVALUATION_PENDING') continue;
    checks += 1;
    const findings = [
      ...(d.problems ?? []).map((p) => routeFinding({ origin: 'CHECK', code: p.code, basis: p.basis ?? null, detail: p.detail, revisionId: d.revisionId ?? null, at: row.created_at })),
      ...(d.brain?.financial?.grounds ?? []).map((g) => routeFinding({ origin: 'FORECAST', code: `FORECAST_${g.basis}`, basis: g.basis, detail: g.detail, revisionId: d.revisionId ?? null, at: row.created_at })),
    ].filter((f) => f.cls === 'BRAIN_DEFECT');
    if (findings.length) defective += 1;
    for (const f of new Map(findings.map((x) => [x.mechanism, x])).values()) {
      const entry = byMechanism.get(f.mechanism) ?? { cls: f.mechanism, n: 0, samples: [], goalSet: new Set<string>() };
      entry.n += 1;
      entry.goalSet.add(row.workstream_id);
      if (entry.samples.length < 5) entry.samples.push(f.detail.slice(0, 300));
      byMechanism.set(f.mechanism, entry);
    }
  }
  return { checks, defective, causes: [...byMechanism.values()].map(({ goalSet, ...c }) => ({ ...c, goals: goalSet.size })) };
}

/**
 * The research funnel's resolved outcomes over [from, to) — from RESEARCH_FUNNEL_PASS events and what became of the
 * discoveries they decided about — and the wrong ones grouped by mechanism: MISSED:<the rule that deferred or
 * rejected it>, WASTED:<the discovery method that produced it>. What `researchDefectWeaknesses` and
 * RESEARCH_DEFECT_RATE read.
 */
export async function researchDefects(from: string, to: string): Promise<{ resolved: number; defective: number; causes: (FailureCount & { goals: number })[] }> {
  const rows = await getDb().all<{ workstream_id: string; detail: unknown; created_at: string }>(
    `SELECT workstream_id, detail, created_at FROM workstream_events WHERE kind = 'RESEARCH_FUNNEL_PASS' AND created_at >= ? AND created_at < ? ORDER BY created_at ASC LIMIT 2000`,
    [from, to],
  );
  if (rows.length === 0) return { resolved: 0, defective: 0, causes: [] };
  type Pass = { at?: string; advanced?: { id: string }[]; ready?: string[]; audit?: string[]; deferred?: { id: string; why: string }[]; rejected?: { id: string; why: string }[] };
  const passes = rows.map((r) => ({ goal: r.workstream_id, at: r.created_at, d: (typeof r.detail === 'string' ? JSON.parse(r.detail || '{}') : (r.detail ?? {})) as Pass }));
  const ids = [...new Set(passes.flatMap((p) => [...(p.d.advanced ?? []).map((a) => a.id), ...(p.d.audit ?? [])]))];
  type Opening = OutcomeOpening & { source: string | null };
  type OpeningRow = { id: string; state: string; source: string | null; archived_reason: string | null; external_record_id: string | null; created_at: string | null };
  const toOpening = (g: OpeningRow): Opening => ({ id: g.id, state: g.state, source: g.source, archivedReason: g.archived_reason, externalRecordId: g.external_record_id, createdAt: g.created_at });
  const columns = 'id, state, source, archived_reason, external_record_id, created_at';
  const states = new Map<string, Opening>();
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    const got = await getDb().all<OpeningRow>(`SELECT ${columns} FROM cash_opportunities WHERE id IN (${chunk.map(() => '?').join(',')})`, chunk);
    for (const g of got) states.set(g.id, toOpening(g));
  }
  // A scouted direction archived as superseded is judged by the routes its research informed (`advancedOutcome`),
  // so the same goal's route openings are read beside it — the measurement `outcomesOf` already makes.
  const routes = new Map<string, Opening[]>();
  const supersededGoals = new Set<string>();
  for (const o of states.values()) {
    const goal = o.state === 'ARCHIVED' && (o.archivedReason ?? '').trim().startsWith(SUPERSEDED_PREFIX) ? routeGoalOf(o) : null;
    if (goal) supersededGoals.add(goal);
  }
  for (const goal of supersededGoals) {
    // `_` in a goal id is a LIKE wildcard, so the read may over-match; the exact prefix is applied here and again in
    // `advancedOutcome`, which is what decides.
    const prefix = goalRoutePrefix(goal);
    const got = await getDb().all<OpeningRow>(`SELECT ${columns} FROM cash_opportunities WHERE external_record_id LIKE ? LIMIT 2000`, [`${prefix}%`]);
    routes.set(goal, got.map(toOpening).filter((r) => (r.externalRecordId ?? '').startsWith(prefix)));
  }
  const ready = FUNNEL_READY_STATES;
  const ended = FUNNEL_ENDED_STATES;
  // One outcome per discovery per goal: the last pass that decided about it.
  const last = new Map<string, { goal: string; kind: 'ADVANCED' | 'AUDITED'; rule: string; method: string; id: string }>();
  for (const p of passes) {
    const why = new Map([...(p.d.deferred ?? []), ...(p.d.rejected ?? [])].map((x) => [x.id, x.why]));
    for (const a of p.d.advanced ?? []) last.set(`${p.goal}:${a.id}`, { goal: p.goal, kind: 'ADVANCED', rule: '', method: states.get(a.id)?.source ?? 'UNKNOWN', id: a.id });
    for (const id of p.d.audit ?? []) {
      const w = why.get(id) ?? 'unrecorded';
      const rule = /optimistic value/.test(w) ? 'LOW_POTENTIAL' : /no open question/.test(w) ? 'NO_DECISIVE_QUESTION' : `UNFIT ${w.split(':')[0]!.slice(0, 40)}`;
      last.set(`${p.goal}:${id}`, { goal: p.goal, kind: 'AUDITED', rule, method: states.get(id)?.source ?? 'UNKNOWN', id });
    }
  }
  let resolved = 0;
  let defective = 0;
  const byCause = new Map<string, FailureCount & { goalSet: Set<string> }>();
  const add = (cls: string, goal: string, sample: string) => {
    const e = byCause.get(cls) ?? { cls, n: 0, samples: [], goalSet: new Set<string>() };
    e.n += 1;
    e.goalSet.add(goal);
    if (e.samples.length < 5) e.samples.push(sample);
    byCause.set(cls, e);
  };
  for (const o of last.values()) {
    const st = states.get(o.id)?.state;
    if (!st) continue;
    if (o.kind === 'ADVANCED') {
      const opening = states.get(o.id)!;
      const goal = routeGoalOf(opening);
      const outcome = advancedOutcome(opening, (goal && routes.get(goal)) || [opening]);
      if (outcome === 'USEFUL') resolved += 1;
      else if (outcome === 'WASTED') {
        resolved += 1;
        defective += 1;
        add(`WASTED:${o.method}`, o.goal, `${o.id} ended ${st}`);
      }
    } else if (ready.has(st)) {
      resolved += 1;
      defective += 1;
      add(`MISSED:${o.rule}`, o.goal, `${o.id} reached ${st} after being deferred/rejected`);
    } else if (ended.has(st)) resolved += 1;
  }
  return { resolved, defective, causes: [...byCause.values()].map(({ goalSet, ...c }) => ({ ...c, goals: goalSet.size })) };
}

/** Needs-You requests opened over [from, to), by the authority each asked for. */
export async function ownerInterventions(from: string, to: string): Promise<{ total: number; causes: FailureCount[] }> {
  const rows = await getDb().all<{ authority_needed: string; why_not_russell: string | null }>(
    'SELECT authority_needed, why_not_russell FROM russell_human_requests WHERE created_at >= ? AND created_at < ? LIMIT 5000',
    [from, to],
  );
  const byClass = new Map<string, FailureCount>();
  for (const row of rows) {
    const cls = row.authority_needed.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 60).toUpperCase().replace(/\s+/g, '_') || 'UNSTATED';
    const entry = byClass.get(cls) ?? { cls, n: 0, samples: [] };
    entry.n += 1;
    if (entry.samples.length < 5 && row.why_not_russell) entry.samples.push(row.why_not_russell.slice(0, 300));
    byClass.set(cls, entry);
  }
  return { total: rows.length, causes: [...byClass.values()].sort((a, b) => b.n - a.n) };
}

/* ------------------------------------------------------------------------- */
/* Gaps Brain found and closed by itself (AUTO-20-4)                          */
/* ------------------------------------------------------------------------- */

/** A figure Brain has no row for is said to be unmeasured; it is never a zero. */
export interface Unmeasured {
  status: 'NOT_MEASURED';
  reason: string;
}

export interface GapMeasures {
  from: string;
  to: string;
  /** Candidates opened in the window: weaknesses Brain detected, not recommendations anyone wrote. */
  identified: number;
  /**
   * Closed = decided KEPT, which `decideAfterMeasurement` reaches only when the
   * measured metric moved in production. A delivered or merged change is not
   * closed, and KEPT_NO_EFFECT is not a success.
   */
  closed: number;
  /**
   * Closed gaps whose rows show they reached production without a person:
   * released by Brain's own automatic release, under the standing improvement
   * grant, with no Factory stop that waited on a person and no OWNER_* event.
   * Only gaps measured as such are counted; a gap whose rows cannot say is in
   * `ownerInput.unmeasured`, never here (invariant 33).
   */
  closedWithoutOwnerInput: number;
  /** How each closed gap's owner input was read, and which ones the rows cannot answer. */
  ownerInput: OwnerInputMeasure;
  /** Delivered (merged) but not shown to have worked: reported beside, never counted as success. */
  deliveredNotProven: number;
  /** Median hours from detection to a measured KEPT decision, or unmeasured. */
  hoursToUseMedian: number | null;
  regressions: { reverted: number; keptNoEffect: number };
  /** The constructed-round yield, this window against the one before it, through the existing comparison. */
  goalQuality: Comparison;
  productiveWorkResumed: ProductiveWorkResumed;
  cost: GapCost;
}

/**
 * Whether a person had to act for a closed gap to reach production, read per
 * gap from the rows that would show it:
 *
 *  - an improvement event of an OWNER_* kind on the candidate;
 *  - a FACTORY_BLOCKED event whose outcome said it waited on a person
 *    (`needsPerson`, recorded by the loop from the release outcome);
 *  - how the merge happened: a LIVE `factory_release_runs` row for the
 *    candidate's campaign, at the merge the candidate records, under a grant the
 *    improvement loop itself executed, is Brain releasing alone. A delivery with
 *    no such run was merged outside Brain's release — by hand — and a run under
 *    a grant a person gave for that change is that person's decision.
 *
 * A gap the loop handed to a non-software owner (`deliveredRef` OWNER:<route>:<owner>,
 * written by `handToOwner`) has no campaign and was never merged; it is read from its
 * own rows instead (F1-HANDOFF-CLOSURE-ALWAYS-UNMEASURED):
 *
 *  - the DELIVERED event's detail (`handedTo`, `work`, `refused`): a piece whose
 *    route or work is PERSON was left for a person's review;
 *  - the `CASH_NEED_ROUTED` cash events that name the gap (`gapKey`): a need
 *    routed to PERSON is a person's;
 *  - any OWNER_* event, and any event whose detail says `needsPerson: true` (the
 *    loop's DECIDED HELD for a person).
 *
 * A hand-off with no person anywhere on record is NONE. A hand-off whose
 * DELIVERED detail is missing or unreadable cannot be answered and is UNMEASURED,
 * as is a gap with no campaign and no hand-off, or one with a Factory stop
 * recorded before the loop carried `needsPerson`.
 */
export interface OwnerInputMeasure {
  status: 'MEASURED';
  /** Gaps kept in the window. */
  gaps: number;
  withoutOwnerInput: number;
  withOwnerInput: number;
  unmeasured: number;
  perGap: { weaknessKey: string; finding: 'NONE' | 'OWNER_INPUT' | 'UNMEASURED'; reason: string }[];
}

/** The `executed_by_ref` the improvement loop writes on the release grant it gives under the standing order. */
const LOOP_GRANT_REF = 'improvement-loop';

/** The `deliveredRef` prefix `handToOwner` (loop.ts `OWNER_HANDOFF_PREFIX`) records a hand-off to a non-software owner under. */
const HANDOFF_REF_PREFIX = 'OWNER:';

function isHandoff(gap: Pick<DecidedGap, 'campaignId' | 'deliveredRef'>): boolean {
  return !gap.campaignId && typeof gap.deliveredRef === 'string' && gap.deliveredRef.startsWith(HANDOFF_REF_PREFIX);
}

function parseDetail(text: string | null | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** What the loop recorded when it handed a gap to its owner: the latest DELIVERED event that names who it went to. */
interface HandoffRecord {
  handedTo: string;
  route: string;
  work: Record<string, unknown>[];
  refused: string[];
}

/** The hand-off record of each gap whose delivery was a hand-off, read from its DELIVERED events; absent when none is readable. */
async function readHandoffs(gaps: readonly DecidedGap[]): Promise<Map<string, HandoffRecord>> {
  const out = new Map<string, HandoffRecord>();
  const ids = gaps.filter(isHandoff).map((g) => g.id);
  if (ids.length === 0) return out;
  const rows = await getDb().all<{ candidate_id: string; detail: string; at: string }>(
    `SELECT candidate_id, detail, at FROM improvement_events
      WHERE kind = 'DELIVERED' AND candidate_id IN (${ids.map(() => '?').join(', ')}) ORDER BY at ASC`,
    ids,
  );
  for (const row of rows) {
    const d = parseDetail(row.detail);
    if (!d || typeof d['handedTo'] !== 'string') continue;
    const list = (v: unknown) => (Array.isArray(v) ? v : []);
    out.set(row.candidate_id, {
      handedTo: d['handedTo'] as string,
      route: typeof d['route'] === 'string' ? (d['route'] as string) : '',
      work: list(d['work']).filter((w): w is Record<string, unknown> => Boolean(w) && typeof w === 'object' && !Array.isArray(w)),
      refused: list(d['refused']).filter((r): r is string => typeof r === 'string'),
    });
  }
  return out;
}

/** The needs each hand-off gap routed to PERSON, from the `CASH_NEED_ROUTED` events naming it, inside the gap's own lifetime. */
async function readPersonRoutedNeeds(gaps: readonly DecidedGap[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const handoffs = gaps.filter(isHandoff);
  if (handoffs.length === 0) return out;
  const since = handoffs.map((g) => g.createdAt).sort()[0]!;
  const rows = await getDb().all<{ detail: string | null; created_at: string }>(
    "SELECT detail, created_at FROM cash_events WHERE kind = 'CASH_NEED_ROUTED' AND created_at >= ? ORDER BY created_at ASC LIMIT 20000",
    [since],
  );
  for (const row of rows) {
    const d = parseDetail(row.detail);
    if (!d || d['route'] !== 'PERSON' || typeof d['gapKey'] !== 'string') continue;
    for (const gap of handoffs) {
      if (gap.weaknessKey !== d['gapKey'] || row.created_at < gap.createdAt || row.created_at > gap.decidedAt) continue;
      const list = out.get(gap.id) ?? [];
      list.push(typeof d['needId'] === 'string' ? (d['needId'] as string) : 'a need');
      out.set(gap.id, list);
    }
  }
  return out;
}

async function readOwnerInput(kept: DecidedGap[]): Promise<OwnerInputMeasure> {
  const db = getDb();
  const perGap: OwnerInputMeasure['perGap'] = [];
  if (kept.length === 0) return { status: 'MEASURED', gaps: 0, withoutOwnerInput: 0, withOwnerInput: 0, unmeasured: 0, perGap };
  const ids = kept.map((g) => g.id);
  const events = await db.all<{ candidate_id: string; kind: string; detail: string }>(
    `SELECT candidate_id, kind, detail FROM improvement_events
      WHERE candidate_id IN (${ids.map(() => '?').join(', ')}) AND (kind LIKE 'OWNER_%' OR kind IN ('FACTORY_BLOCKED', 'DECIDED'))`,
    ids,
  );
  const [handoffs, personNeeds] = await Promise.all([readHandoffs(kept), readPersonRoutedNeeds(kept)]);
  const campaigns = [...new Set(kept.map((g) => g.campaignId).filter((c): c is string => Boolean(c)))];
  const runs = campaigns.length
    ? await db.all<{ campaign_id: string; merge_sha: string | null; executed_by_ref: string | null }>(
        `SELECT r.campaign_id, r.merge_sha, g.executed_by_ref FROM factory_release_runs r
           JOIN factory_release_grants g ON g.id = r.grant_id
          WHERE r.state = 'LIVE' AND r.campaign_id IN (${campaigns.map(() => '?').join(', ')})`,
        campaigns,
      )
    : [];
  for (const gap of kept) {
    const owner: string[] = [];
    const unknown: string[] = [];
    for (const event of events.filter((e) => e.candidate_id === gap.id)) {
      if (event.kind === 'DECIDED') {
        // A decision held for a person (the loop writes `needsPerson: true` with what it asked) is a person's input.
        const detail = parseDetail(event.detail);
        if (detail?.['needsPerson'] === true) owner.push(`held for a person: ${String(detail['personAction'] ?? '')}`.trim());
        continue;
      }
      if (event.kind !== 'FACTORY_BLOCKED') {
        owner.push(`recorded ${event.kind}`);
        continue;
      }
      const detail = parseDetail(event.detail) ?? {};
      if (detail['needsPerson'] === true) owner.push(`Factory stopped for a person: ${String(detail['personAction'] ?? detail['detail'] ?? '')}`.trim());
      else if (typeof detail['needsPerson'] !== 'boolean') unknown.push('a Factory stop recorded without saying whether it waited on a person');
    }
    let handedNoPerson: string | null = null;
    if (isHandoff(gap)) {
      // Closed by handing it to a non-software owner: no merge to read, so the hand-off's own rows say who acted.
      const handoff = handoffs.get(gap.id);
      if (!handoff) {
        unknown.push(`handed off (${gap.deliveredRef}) but no readable DELIVERED record says what the owner was given`);
      } else {
        const toPerson = handoff.work.filter((w) => w['route'] === 'PERSON' || w['kind'] === 'PERSON');
        for (const w of toPerson) owner.push(`${String(w['needId'] ?? w['opportunityId'] ?? 'a piece')} was left for a person's review`);
        for (const needId of personNeeds.get(gap.id) ?? []) {
          if (!toPerson.some((w) => w['needId'] === needId)) owner.push(`${needId} was routed to a person (CASH_NEED_ROUTED)`);
        }
        const given = handoff.work.filter((w) => w['kind'] === 'ALLOCATED' || w['kind'] === 'DIVE' || w['kind'] === 'WATCH').length;
        handedNoPerson = `handed by Brain to ${handoff.handedTo} (${handoff.route}): ${given} piece(s) given to workers, no person on record`;
      }
    } else if (!gap.campaignId) {
      unknown.push('no Factory campaign links the delivery, so how it was merged is not on record');
    } else {
      // The loop records the change request id as the ref when the outcome named no merge; then any LIVE run of the campaign is its delivery.
      const atMerge = gap.deliveredRef !== null && /^[0-9a-f]{7,40}$/i.test(gap.deliveredRef);
      const live = runs.filter((r) => r.campaign_id === gap.campaignId && (!atMerge || r.merge_sha === gap.deliveredRef));
      if (live.length === 0) owner.push(`merged outside Brain's automatic release (${gap.deliveredRef ?? 'no merge recorded'}): a hand merge`);
      else if (!live.some((r) => r.executed_by_ref === LOOP_GRANT_REF)) owner.push('released under a grant a person gave for this change');
    }
    const finding = owner.length ? 'OWNER_INPUT' : unknown.length ? 'UNMEASURED' : 'NONE';
    const reason = owner.length
      ? owner.join('; ')
      : unknown.length
        ? unknown.join('; ')
        : (handedNoPerson ?? "released by Brain's own automatic release under the standing improvement grant, with no stop for a person");
    perGap.push({ weaknessKey: gap.weaknessKey, finding, reason });
  }
  return {
    status: 'MEASURED',
    gaps: kept.length,
    withoutOwnerInput: perGap.filter((g) => g.finding === 'NONE').length,
    withOwnerInput: perGap.filter((g) => g.finding === 'OWNER_INPUT').length,
    unmeasured: perGap.filter((g) => g.finding === 'UNMEASURED').length,
    perGap,
  };
}

/**
 * The work closing a gap released, read from rows. For each gap kept in the
 * window, the candidate's own metric was measured in the window after delivery
 * and the window before (`result.after`, `result.before`, written by
 * `measureAndDecide`). When that metric counts successful work (higher is
 * better, and its numerator is a count of units: a RATE or PER_DAY shape), the
 * difference in successful units per day is the productive work the change
 * released. A metric whose numerator is not successful work (hours, failures)
 * cannot say how much work resumed and is counted as such, never guessed.
 * `continued` counts the closed gaps whose capability-gap loop recorded its
 * CONTINUE step: the loop resumed other work rather than stopping at the gap.
 */
export interface ProductiveWorkResumed {
  status: 'MEASURED';
  /** Gaps kept in the window. */
  gaps: number;
  /** Of those, the ones whose gap loop recorded CONTINUE (resumed other work). */
  continued: number;
  /** Of those, the ones whose metric counts successful units and was read before and after delivery. */
  attributed: number;
  /** Successful units per day after delivery minus before, summed over the attributed gaps. */
  unitsPerDayGained: number;
  perGap: { weaknessKey: string; metric: string; beforePerDay: number; afterPerDay: number; continued: boolean }[];
}

/**
 * What closing gaps cost, read from the append-only `bin_events` rows of the
 * Factory work each gap was handed to (`bins.factory_campaign_id` = the
 * candidate's campaign). Every measured attempt counts — kept, kept without
 * effect and reverted alike — because a failed attempt was paid for too. Worker
 * time is the sum of `duration_ms` the lease recorded when it ended; a lease
 * that ended without a duration (released, expired) is counted in
 * `leasesUntimed` rather than timed from a guess. A gap handed to a non-software
 * owner is costed through the work it was given: each research idea its
 * DELIVERED record names (`work[].candidateId`) → that idea's missions →
 * their orchestrations → the bins that worked them (`bins.orchestration_id`).
 * A gap with neither link (a dive or the standing watch, which no bin row names)
 * is counted as unattributed rather than guessed. Brain
 * workers run on subscription capacity; paid model spend is not attributed to a
 * bin by any row, so it is not reported here.
 */
export interface GapCost {
  status: 'MEASURED';
  /** Measured decisions (KEPT, KEPT_NO_EFFECT, REVERTED) in the window. */
  gaps: number;
  /** Of those, the ones whose Factory campaign links them to bins. */
  attributed: number;
  bins: number;
  leases: number;
  leasesUntimed: number;
  workerMs: number;
}

const MEASURED_DECISIONS = new Set(['KEPT', 'KEPT_NO_EFFECT', 'REVERTED']);

interface DecidedGap {
  id: string;
  weaknessKey: string;
  campaignId: string | null;
  /** The merge the loop recorded at delivery (`delivered_ref`). */
  deliveredRef: string | null;
  metric: string;
  result: string | null;
  decision: string;
  createdAt: string;
  /** When the measured decision was made: the append-only DECIDED event, never the row's updated_at. */
  decidedAt: string;
}

/**
 * Candidates whose measured decision (KEPT, KEPT_NO_EFFECT, REVERTED) was made in
 * [from, to). The time of a decision is read from the first `DECIDED` event that
 * records the candidate's current decision: `improvement_events` is append-only,
 * whereas `updated_at` moves on every re-detection (`upsertCandidate`) and on any
 * later patch, so it says when the row was last touched, not when the gap closed.
 * A decided row with no such event has no known decision time and is not counted
 * rather than being timed from whatever touched it last.
 */
async function readDecisions(from: string, to: string): Promise<DecidedGap[]> {
  const db = getDb();
  const events = await db.all<{ candidate_id: string; detail: string; at: string }>(
    "SELECT candidate_id, detail, at FROM improvement_events WHERE kind = 'DECIDED' AND candidate_id IS NOT NULL AND at < ? ORDER BY at ASC",
    [to],
  );
  const first = new Map<string, { decision: string; at: string }[]>();
  for (const event of events) {
    let decision: unknown;
    try {
      decision = (JSON.parse(event.detail) as Record<string, unknown>)['decision'];
    } catch {
      continue;
    }
    if (typeof decision !== 'string' || !MEASURED_DECISIONS.has(decision)) continue;
    const list = first.get(event.candidate_id) ?? [];
    list.push({ decision, at: event.at });
    first.set(event.candidate_id, list);
  }
  if (first.size === 0) return [];
  const rows = await db.all<{ id: string; weakness_key: string; campaign_id: string | null; delivered_ref: string | null; metric_key: string; result: string | null; decision: string; created_at: string }>(
    `SELECT id, weakness_key, campaign_id, delivered_ref, metric_key, result, decision, created_at FROM improvement_candidates WHERE decision IN ('KEPT', 'KEPT_NO_EFFECT', 'REVERTED')`,
    [],
  );
  const out: DecidedGap[] = [];
  for (const row of rows) {
    const decidedAt = first.get(row.id)?.find((e) => e.decision === row.decision)?.at;
    if (!decidedAt || decidedAt < from || decidedAt >= to) continue;
    out.push({
      id: row.id,
      weaknessKey: row.weakness_key,
      campaignId: row.campaign_id,
      deliveredRef: row.delivered_ref,
      metric: row.metric_key,
      result: row.result,
      decision: row.decision,
      createdAt: row.created_at,
      decidedAt,
    });
  }
  return out;
}

interface Window {
  from?: string;
  to?: string;
  numerator?: number;
}

const DAY_MS = 86_400_000;

/** Successful units per day in one reading, or null when the reading has no usable window. */
function perDay(w: Window | undefined): number | null {
  if (!w || typeof w.numerator !== 'number' || !w.from || !w.to) return null;
  const days = (Date.parse(w.to) - Date.parse(w.from)) / DAY_MS;
  return Number.isFinite(days) && days > 0 ? w.numerator / days : null;
}

/** True when a metric's numerator counts successful work, so its change is work released. */
function countsSuccessfulUnits(metric: string): boolean {
  const def = (METRICS as Record<string, { shape: string; higherIsBetter: boolean } | undefined>)[metric];
  return Boolean(def && def.higherIsBetter && (def.shape === 'RATE' || def.shape === 'PER_DAY'));
}

/** The productive work the gaps kept in the window released. Reads each gap's CONTINUE step from its loop rows. */
async function readProductiveWorkResumed(kept: readonly DecidedGap[]): Promise<ProductiveWorkResumed> {
  const continuedKeys = new Set<string>();
  if (kept.length > 0) {
    const rows = await getDb().all<{ workload_class: string }>(
      `SELECT DISTINCT workload_class FROM bin_events WHERE event_type = 'CAPABILITY_GAP_STEP' AND provider = 'CONTINUE'
          AND workload_class IN (${kept.map(() => '?').join(', ')})`,
      kept.map((g) => g.weaknessKey),
    );
    for (const row of rows) continuedKeys.add(row.workload_class);
  }
  const perGap: ProductiveWorkResumed['perGap'] = [];
  for (const gap of kept) {
    if (!countsSuccessfulUnits(gap.metric)) continue;
    let result: { before?: Window; after?: Window } | null = null;
    try {
      result = gap.result ? (JSON.parse(gap.result) as { before?: Window; after?: Window }) : null;
    } catch {
      result = null;
    }
    const before = perDay(result?.before);
    const after = perDay(result?.after);
    if (before === null || after === null) continue;
    perGap.push({
      weaknessKey: gap.weaknessKey,
      metric: gap.metric,
      beforePerDay: Number(before.toFixed(3)),
      afterPerDay: Number(after.toFixed(3)),
      continued: continuedKeys.has(gap.weaknessKey),
    });
  }
  const gained = perGap.reduce((sum, g) => sum + (g.afterPerDay - g.beforePerDay), 0);
  return {
    status: 'MEASURED',
    gaps: kept.length,
    continued: kept.filter((g) => continuedKeys.has(g.weaknessKey)).length,
    attributed: perGap.length,
    unitsPerDayGained: Number(gained.toFixed(3)),
    perGap,
  };
}

/** What the measured attempts in the window cost, from the bin rows of the Factory campaigns they were handed to. */
async function readGapCost(decided: readonly DecidedGap[]): Promise<GapCost> {
  const db = getDb();
  const campaigns = [...new Set(decided.map((g) => g.campaignId).filter((id): id is string => typeof id === 'string' && id.length > 0))];
  let leases = 0;
  let leasesUntimed = 0;
  let workerMs = 0;
  const binIds = new Set<string>();
  const attributedGaps = new Set<string>();
  if (campaigns.length > 0) {
    const binRows = await db.all<{ id: string; factory_campaign_id: string }>(
      `SELECT id, factory_campaign_id FROM bins WHERE factory_campaign_id IN (${campaigns.map(() => '?').join(', ')})`,
      campaigns,
    );
    const linked = new Set(binRows.map((r) => r.factory_campaign_id));
    for (const row of binRows) binIds.add(row.id);
    for (const gap of decided) if (gap.campaignId && linked.has(gap.campaignId)) attributedGaps.add(gap.id);
  }
  // A hand-off's cost is the research its owner was given: idea → missions → orchestrations → bins.
  const handoffs = await readHandoffs(decided);
  const ideasByGap = new Map<string, string[]>();
  for (const [gapId, handoff] of handoffs) {
    const ideas = handoff.work.filter((w) => w['kind'] === 'ALLOCATED' && typeof w['candidateId'] === 'string').map((w) => w['candidateId'] as string);
    if (ideas.length > 0) ideasByGap.set(gapId, [...new Set(ideas)]);
  }
  const ideas = [...new Set([...ideasByGap.values()].flat())];
  if (ideas.length > 0) {
    const missions = await db.all<{ candidate_id: string; orchestration_id: string }>(
      `SELECT candidate_id, orchestration_id FROM russell_missions
        WHERE orchestration_id IS NOT NULL AND candidate_id IN (${ideas.map(() => '?').join(', ')})`,
      ideas,
    );
    const orchestrations = [...new Set(missions.map((m) => m.orchestration_id))];
    const binRows = orchestrations.length
      ? await db.all<{ id: string; orchestration_id: string }>(
          `SELECT id, orchestration_id FROM bins WHERE orchestration_id IN (${orchestrations.map(() => '?').join(', ')})`,
          orchestrations,
        )
      : [];
    const workedOrchestrations = new Set(binRows.map((r) => r.orchestration_id));
    for (const row of binRows) binIds.add(row.id);
    for (const [gapId, gapIdeas] of ideasByGap) {
      if (missions.some((m) => gapIdeas.includes(m.candidate_id) && workedOrchestrations.has(m.orchestration_id))) attributedGaps.add(gapId);
    }
  }
  const bins = binIds.size;
  const binList = [...binIds];
  if (binList.length > 0) {
    const ended = await db.all<{ bin_id: string; lease_generation: number | null; duration_ms: number | null }>(
      `SELECT bin_id, lease_generation, duration_ms FROM bin_events
        WHERE event_type IN ('BIN_TERMINAL', 'BIN_RELEASED', 'BIN_LEASE_EXPIRED') AND lease_id IS NOT NULL
          AND bin_id IN (${binList.map(() => '?').join(', ')})`,
      binList,
    );
    const seen = new Set<string>();
    for (const event of ended) {
      const lease = `${event.bin_id}#${event.lease_generation ?? ''}`;
      if (seen.has(lease)) continue;
      seen.add(lease);
      leases += 1;
      if (typeof event.duration_ms === 'number' && event.duration_ms >= 0) workerMs += Number(event.duration_ms);
      else leasesUntimed += 1;
    }
  }
  return {
    status: 'MEASURED',
    gaps: decided.length,
    attributed: attributedGaps.size,
    bins,
    leases,
    leasesUntimed,
    workerMs,
  };
}

/** Gaps identified and closed over [from, to), counted from improvement rows. */
export async function readGapMeasures(from: string, to: string): Promise<GapMeasures> {
  const db = getDb();
  const [opened, decided, delivered] = await Promise.all([
    db.get<{ n: number | string }>('SELECT COUNT(*) AS n FROM improvement_candidates WHERE created_at >= ? AND created_at < ?', [from, to]),
    readDecisions(from, to),
    db.get<{ n: number | string }>(
      "SELECT COUNT(*) AS n FROM improvement_candidates WHERE delivered_at >= ? AND delivered_at < ? AND (decision IS NULL OR decision <> 'KEPT')",
      [from, to],
    ),
  ]);
  const kept = decided.filter((r) => r.decision === 'KEPT');
  const ownerInput = await readOwnerInput(kept);
  const hours = kept
    .map((r) => (Date.parse(r.decidedAt) - Date.parse(r.createdAt)) / 3_600_000)
    .filter((h) => Number.isFinite(h) && h >= 0)
    .sort((a, b) => a - b);
  const median = hours.length === 0 ? null : hours.length % 2 ? hours[(hours.length - 1) / 2]! : (hours[hours.length / 2 - 1]! + hours[hours.length / 2]!) / 2;
  const span = Date.parse(to) - Date.parse(from);
  const before = new Date(Date.parse(from) - span).toISOString();
  const goalQuality = compare(await readMetric('CONSTRUCTED_ROUND_YIELD', before, from), await readMetric('CONSTRUCTED_ROUND_YIELD', from, to));
  return {
    from,
    to,
    identified: n(opened?.n),
    closed: kept.length,
    closedWithoutOwnerInput: ownerInput.withoutOwnerInput,
    ownerInput,
    deliveredNotProven: n(delivered?.n),
    hoursToUseMedian: median === null ? null : Number(median.toFixed(2)),
    regressions: {
      reverted: decided.filter((r) => r.decision === 'REVERTED').length,
      keptNoEffect: decided.filter((r) => r.decision === 'KEPT_NO_EFFECT').length,
    },
    goalQuality,
    productiveWorkResumed: await readProductiveWorkResumed(kept),
    cost: await readGapCost(decided),
  };
}
