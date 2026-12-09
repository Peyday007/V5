/** RS-TIME-01: Read one GB2 project's standing-round lineage and useful yield. */
import { getDb } from '../server/db/database.ts';
import { getProject } from '../server/repos/projects.ts';
import { parseJson } from '../server/repos/util.ts';

const MAX_ROWS = 5_000;
const HOUR_MS = 3_600_000;

interface RoundAttempt {
  round_id: string;
  purpose: string;
  revisits_subject: number;
  round_state: string;
  opened_at: string;
  harvested_at: string | null;
  found: number | null;
  packet_id: string | null;
  provider: string | null;
  packet_state: string | null;
  queued_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  failed_at: string | null;
  cancelled_at: string | null;
}

interface SourcedOpening {
  opportunity_id: string;
  detail: string;
  orchestration_id: string;
}

interface FreeLaneItem {
  reason: string | null;
  outcome: string | null;
  duration_ms: number | null;
  measures: string;
}

function minutesBetween(start: string | null, end: string | null): number[] {
  if (!start || !end) return [];
  const elapsed = (Date.parse(end) - Date.parse(start)) / 60_000;
  return Number.isFinite(elapsed) && elapsed >= 0 ? [elapsed] : [];
}

function latency(samples: number[]): string {
  const sorted = samples.sort((a, b) => a - b);
  const p = (quantile: number) => sorted[Math.ceil(sorted.length * quantile) - 1]?.toFixed(1) ?? 'n/a';
  return `p50 ${p(0.5)}, p90 ${p(0.9)} min (n=${sorted.length})`;
}

function byKey<T>(rows: readonly T[], getKey: (row: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const key = getKey(row);
    const group = grouped.get(key) ?? [];
    group.push(row);
    grouped.set(key, group);
  }
  return grouped;
}

export async function standingThroughputLines(projectId: string, hours = 24, now = new Date()): Promise<string[]> {
  if (!/^prj_[a-zA-Z0-9]+$/.test(projectId)) throw new Error('Standing throughput requires --project prj_…');
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new Error('Standing throughput requires a window of 1 to 168 whole hours.');
  if (!await getProject(projectId)) throw new Error(`Standing throughput project ${projectId} does not exist.`);
  const to = now.toISOString();
  const from = new Date(now.getTime() - hours * HOUR_MS).toISOString();
  const inWindow = (at: string | null) => at !== null && at >= from && at < to;
  const db = getDb();

  // Start from the requested project's standing rounds. Use the existing candidate
  // index for mission attempts and the orchestration primary key for packet timing.
  // Keep all attempts of relevant rounds, including failures before this window.
  const rows = await db.all<RoundAttempt>(
    `SELECT r.id AS round_id, r.purpose, r.state AS round_state, r.opened_at, r.harvested_at, r.found,
            CASE WHEN r.purpose = 'SCAN' AND EXISTS (
              SELECT 1 FROM industry_rounds prior
               WHERE prior.project_id = r.project_id AND COALESCE(prior.node_id, '-') = COALESCE(r.node_id, '-')
                 AND prior.cash_mode_id IS NULL AND prior.purpose = 'SCAN' AND prior.id <> r.id
                 AND prior.state = 'HARVESTED' AND prior.harvested_at <= r.opened_at
            ) THEN 1 ELSE 0 END AS revisits_subject,
            o.id AS packet_id, o.provider, o.status AS packet_state, o.queued_at, o.started_at, o.completed_at,
            o.failed_at, o.cancelled_at
       FROM industry_rounds r
       LEFT JOIN russell_missions m ON m.candidate_id = r.candidate_id
       LEFT JOIN research_orchestrations o ON o.id = m.orchestration_id AND o.fixture = 0
      WHERE r.project_id = ? AND r.cash_mode_id IS NULL AND r.opened_at < ?
        AND (r.state = 'OPEN' OR r.opened_at >= ? OR r.harvested_at >= ?)
      LIMIT ?`,
    [projectId, to, from, from, MAX_ROWS + 1],
  );
  if (rows.length > MAX_ROWS) throw new Error('Standing throughput exceeded the round-attempt read limit. Use a shorter window.');

  // The project+time index bounds harvest events. Source claim and opportunity
  // are primary-key reads. Require scan lineage even for a previously settled
  // round whose claim was harvested during this window.
  const openings = await db.all<SourcedOpening>(
    `SELECT e.opportunity_id, e.detail, c.orchestration_id
       FROM cash_events e
       JOIN cash_opportunities p ON p.id = e.opportunity_id
       JOIN research_claims c ON c.id = p.source_claim_id
       JOIN research_orchestrations o ON o.id = c.orchestration_id AND o.fixture = 0
      WHERE e.project_id = ? AND e.created_at >= ? AND e.created_at < ?
        AND e.kind = 'CASH_OPPORTUNITY_HARVESTED' AND e.actor_ref = 'BRAIN'
        AND p.cash_mode_id IS NULL AND p.duplicate_of_id IS NULL
        AND c.accepted = 1 AND c.sourced = 1 AND c.source_url IS NOT NULL AND c.source_url <> ''
        AND NOT EXISTS (
          SELECT 1 FROM cash_events prior
           WHERE prior.opportunity_id = e.opportunity_id AND prior.kind = e.kind AND prior.actor_ref = 'BRAIN'
             AND (prior.created_at < e.created_at OR (prior.created_at = e.created_at AND prior.id < e.id))
        )
        AND EXISTS (
          SELECT 1 FROM russell_missions m
            JOIN industry_rounds r ON r.candidate_id = m.candidate_id
           WHERE m.orchestration_id = o.id AND r.project_id = e.project_id
             AND r.cash_mode_id IS NULL AND r.purpose = 'SCAN'
        )
      LIMIT ?`,
    [projectId, from, to, MAX_ROWS + 1],
  );
  if (openings.length > MAX_ROWS) throw new Error('Standing throughput exceeded the opening read limit. Use a shorter window.');
  const sourced = new Set(openings.flatMap((row) =>
    parseJson<{ orchestrationId?: string }>(row.detail, {})?.orchestrationId === row.orchestration_id ? [row.opportunity_id] : [],
  )).size;

  const claims = await db.get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM (
       SELECT c.id FROM research_claims c
       JOIN research_orchestrations o ON o.id = c.orchestration_id AND o.fixture = 0
      WHERE o.project_id = ? AND c.created_at >= ? AND c.created_at < ?
        AND c.accepted = 1 AND c.sourced = 1 AND c.source_url IS NOT NULL AND c.source_url <> ''
        AND EXISTS (
          SELECT 1 FROM russell_missions m
            JOIN industry_rounds r ON r.candidate_id = m.candidate_id
           WHERE m.orchestration_id = o.id AND r.project_id = o.project_id AND r.cash_mode_id IS NULL
        )
      LIMIT ?
    ) accepted`,
    [projectId, from, to, MAX_ROWS + 1],
  );
  const acceptedClaims = Number(claims?.n ?? 0);
  if (acceptedClaims > MAX_ROWS) throw new Error('Standing throughput exceeded the accepted claim read limit. Use a shorter window.');

  // FREE_LANE_ITEM is indexed by event kind and end time. The work item's
  // orchestration gives the same standing lineage as the round/packet read.
  const freeLane = await db.all<FreeLaneItem>(
    `SELECT e.reason, e.outcome, e.duration_ms, e.measures
       FROM bin_events e
       JOIN work_items w ON w.id = e.work_item_id
       JOIN research_orchestrations o ON o.id = w.orchestration_id AND o.fixture = 0
      WHERE e.event_type = 'FREE_LANE_ITEM' AND e.project_id = ? AND e.at >= ? AND e.at < ?
        AND EXISTS (
          SELECT 1 FROM russell_missions m
            JOIN industry_rounds r ON r.candidate_id = m.candidate_id
           WHERE m.orchestration_id = o.id AND r.project_id = e.project_id AND r.cash_mode_id IS NULL
        )
      LIMIT ?`,
    [projectId, from, to, MAX_ROWS + 1],
  );
  if (freeLane.length > MAX_ROWS) throw new Error('Standing throughput exceeded the executor event read limit. Use a shorter window.');

  const groups = [...byKey(rows, (row) => row.round_id).values()];
  const rounds = groups.map((attempts) => attempts[0]!);
  const opened = rounds.filter((row) => inWindow(row.opened_at));
  const settled = rounds.filter((row) => row.round_state !== 'OPEN' && inWindow(row.harvested_at));
  const harvested = settled.filter((row) => row.round_state === 'HARVESTED');
  const revisitsOpened = opened.filter((row) => row.revisits_subject === 1);
  const revisitsHarvested = harvested.filter((row) => row.revisits_subject === 1);
  const recovered = groups.filter((attempts) => {
    const round = attempts[0]!;
    if (round.round_state !== 'HARVESTED' || !round.harvested_at || !inWindow(round.harvested_at)) return false;
    const firstFailure = attempts.flatMap((one) => one.packet_state === 'FAILED' && one.failed_at ? [one.failed_at] : []).sort()[0];
    return firstFailure !== undefined && attempts.some((one) => one.packet_state === 'COMPLETE' && one.completed_at
      && one.queued_at && one.queued_at >= firstFailure && one.completed_at <= round.harvested_at!);
  }).length;
  const packets = [...new Map(rows.flatMap((row) => row.packet_id ? [[row.packet_id, row] as const] : [])).values()];
  const lines = [
    `GB2 throughput ${projectId}: ${from} to ${to} (${hours}h, standing industry rounds)`,
    `Rounds: ${opened.length} opened, ${rounds.filter((row) => row.round_state === 'OPEN').length} still open at read; ${harvested.length}/${settled.length} settled as harvested (${settled.length - harvested.length} abandoned)`,
    `Investigation opened to harvested: ${latency(harvested.flatMap((row) => minutesBetween(row.opened_at, row.harvested_at)))}`,
    `Scans revisiting a subject with a prior harvested standing scan: ${revisitsOpened.length}/${opened.filter((row) => row.purpose === 'SCAN').length} scan opens; ${revisitsHarvested.filter((row) => (row.found ?? 0) > 0).length}/${revisitsHarvested.length} harvested revisits yielded recorded findings`,
    `Recovery: ${recovered} harvested round(s) with a failed packet followed by a distinct completed packet`,
    `Accepted evidence: ${acceptedClaims} sourced claim records filed by standing research (${(acceptedClaims / hours).toFixed(2)}/h)`,
    `Sourced discovery yield: ${sourced} distinct accepted, sourced BRAIN openings from standing scans (${(sourced / hours).toFixed(2)}/h)`,
  ];

  for (const [provider, attempts] of [...byKey(packets, (row) => row.provider!).entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const started = attempts.filter((row) => inWindow(row.started_at));
    const completed = attempts.filter((row) => inWindow(row.completed_at) && row.packet_state === 'COMPLETE');
    const endedWithGaps = attempts.filter((row) => inWindow(row.completed_at) && row.packet_state === 'COMPLETE_WITH_GAPS');
    const failed = attempts.filter((row) => row.packet_state === 'FAILED' && inWindow(row.failed_at));
    const cancelled = attempts.filter((row) => row.packet_state === 'CANCELLED' && inWindow(row.cancelled_at));
    const unsettled = attempts.filter((row) => row.completed_at === null && row.failed_at === null && row.cancelled_at === null);
    lines.push(
      `Packet route ${provider}: ${started.length} started; ${completed.length}/${completed.length + endedWithGaps.length + failed.length + cancelled.length} terminal packets complete (${endedWithGaps.length} with gaps, ${failed.length} failed, ${cancelled.length} cancelled); ${unsettled.length} unsettled at read`,
      `  Queued to start: ${latency(started.flatMap((row) => minutesBetween(row.queued_at, row.started_at)))}`,
      `  Started to complete: ${latency(completed.flatMap((row) => minutesBetween(row.started_at, row.completed_at)))}`,
    );
  }
  if (packets.length === 0) lines.push('Packet timings: no linked standing research packets in scope.');
  const byModelRoute = byKey(freeLane, (row) => /^model (\S+?)(?::\s|$)/.exec(row.reason ?? '')?.[1] ?? 'unrecorded');
  for (const [route, items] of [...byModelRoute.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const wallTimes = items.flatMap((one) => one.duration_ms === null ? [] : [one.duration_ms]);
    const models = [...new Set(items.flatMap((one) => parseJson<{ servedBy?: string[] }>(one.measures, {})?.servedBy ?? []))].sort();
    const workerMinutes = wallTimes.reduce((sum, ms) => sum + ms, 0) / 60_000;
    lines.push(`Free-lane model route ${route}: ${items.filter((one) => one.outcome === 'SUBMITTED').length}/${items.length} item attempts submitted; ${workerMinutes.toFixed(1)} worker min (n=${wallTimes.length}); responding models: ${models.join(', ') || 'unrecorded'}`);
  }
  if (freeLane.length === 0) lines.push('Free-lane execution: no recorded standing item attempts in the window.');
  return lines;
}
