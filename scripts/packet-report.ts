/**
 * `npm run report:packet` — one packet's authoritative rows, and nothing else.
 *
 * Read-only, on purpose and by construction: it opens the database, prints what
 * is there, and closes it. It creates no work, advances nothing, writes nothing
 * and takes no decision. Point it at a packet whenever you need to know what
 * the Brain actually holds rather than what a report said an hour ago.
 *
 *   npm run report:packet -- --orchestration orc_xxx
 *
 * It exists because the alternative is worse. Monitoring a live packet from
 * outside means either a connector (which is not always attached) or a person
 * relaying screenshots (which is the thing the worker architecture is supposed
 * to have removed). This runs where `verify-hosted.ts` and
 * `authorize-gap-policy.ts` run — inside the container, through
 * `flyctl ssh console`, from a workflow — so the answer comes from the rows.
 *
 * No credential is read, printed or required. Nothing here names a connection
 * string, a bucket key or a token: it reports what a project contains, never
 * where it is kept.
 */
import { describeLane, laneIds } from '../server/domain/evidenceLanes.ts';
import { closeDatabase, getDb, initDatabase } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
import type { ResearchOrchestration } from '../server/domain/types.ts';
import { getDocument } from '../server/repos/documents.ts';
import { listAuditsByProject } from '../server/repos/audits.ts';
import {
  acceptedClaims,
  citableClaims,
  currentFragments,
  getOrchestration,
  listClaims,
  listClaimsForFragment,
  listPasses,
} from '../server/repos/research.ts';
import { auditMatrixVerdict } from '../server/services/research/auditEligibility.ts';
import { reopenProjection } from '../server/services/audit/integrityReaudit.ts';
import { binForOrchestration } from '../server/repos/bins.ts';
import { listCoverage, listRequirements } from '../server/repos/reconciliation.ts';
import { CLAIMABLE_SQL, STANDING_PRODUCER_CONTINUATION_SQL, STANDING_REPLACEMENT_EXHAUSTION_SQL, listWorkItemsForOrchestration, queueNow } from '../server/repos/workQueue.ts';
import { listAttempts, operationsForWorkItems } from '../server/repos/idempotency.ts';
import { objectExists, objectSize, readObject, storageKeyOf } from '../server/services/storage.ts';
import { getStorage, initStorage } from '../server/services/storage/index.ts';
import { getCurrentExtractionRun } from '../server/repos/extraction.ts';
import { listDocuments } from '../server/repos/documents.ts';
import { authorityNow } from '../server/repos/russellAuthority.ts';
import { getActiveSystemCommercialDiscoveryGrant } from '../server/services/industry/systemCommercialAuthority.ts';
import { readStandingVerificationRecovery } from '../server/services/research/packetRunner.ts';
import { standingProducerMetadata, standingProducerLeaseWitnessQuery, standingProducerLeaseKey, STANDING_PRODUCER_METADATA_SQL, STANDING_PRODUCER_LEASES_SQL } from './standing-completion-summary.ts';

function flag(name: string): string | null {
  const argv = process.argv.slice(2);
  const index = argv.indexOf(`--${name}`);
  if (index === -1) return null;
  return argv[index + 1] ?? null;
}

/** Break a long reason into readable lines, keeping every word of it. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.replace(/\s+/g, ' ').trim().split(' ')) {
    if (line.length + word.length + 1 > width && line.length > 0) {
      lines.push(line);
      line = '';
    }
    line = line.length > 0 ? `${line} ${word}` : word;
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

/** One line, never wrapped, never a wall of JSON. */
function trim(value: string | null | undefined, width = 96): string {
  if (!value) return '—';
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > width ? `${flat.slice(0, width - 1)}…` : flat;
}

/** Bin states from which no assignment can ever be made again. */
const TERMINAL_BIN = new Set(['COMPLETE', 'FAILED', 'CANCELLED']);

/** The newest lease per producer, with live queue rows before historical rows. */
async function reportStandingProducerQueue(packet: ResearchOrchestration): Promise<void> {
  const sampledAt = queueNow();
  const rows = await getDb().all<{
    id: string; live: number; total: number | string; live_total: number | string; generation: number;
    item_heartbeat: string | null; item_expires: string | null;
    disposition: string; queue_ready: number; created_at: string; available_at: string;
    fragment_id: string | null; attempt_count: number; max_attempts: number; failure_category: string | null;
    prior_exhaustion: number; continuation_lineage: number; parent_fragment_id: string | null;
    lease_generation: number | null; worker_id: string | null; claimed_at: string | null; last_heartbeat_at: string | null;
    heartbeat_count: number | null; expires_at: string | null; ended_at: string | null; outcome: string | null;
  }>(
    `WITH producers AS (
       SELECT id, project_id, orchestration_id, work_type, fragment_id, attempt_count, max_attempts, failure_category,
              created_at, updated_at, available_at, lease_generation AS generation,
              heartbeat_at AS item_heartbeat, lease_expires_at AS item_expires,
              CASE WHEN state IN ('QUEUED', 'LEASED') THEN 1 ELSE 0 END AS live,
              COUNT(*) OVER () AS total,
              SUM(CASE WHEN state IN ('QUEUED', 'LEASED') THEN 1 ELSE 0 END) OVER () AS live_total,
              CASE WHEN state = 'QUEUED' AND available_at > ? THEN 'QUEUED_DELAYED'
                   WHEN state = 'LEASED' AND lease_expires_at <= ? THEN 'LEASED_EXPIRED'
                   ELSE state END AS disposition,
              CASE WHEN ${CLAIMABLE_SQL} THEN 1 ELSE 0 END AS queue_ready
         FROM work_items
        WHERE project_id = ? AND orchestration_id = ? AND work_type = 'RESEARCH_FRAGMENT'
        ORDER BY live DESC, updated_at DESC, id DESC
        LIMIT ?
     )
     SELECT replacement.*, l.lease_generation, l.worker_id, l.claimed_at, l.last_heartbeat_at,
            l.heartbeat_count, l.expires_at, l.ended_at, l.outcome,
            CASE WHEN replacement.live = 1 AND ${STANDING_REPLACEMENT_EXHAUSTION_SQL}
                 THEN 1 ELSE 0 END AS prior_exhaustion,
            CASE WHEN replacement.live = 1 AND ${STANDING_PRODUCER_CONTINUATION_SQL}
                 THEN 1 ELSE 0 END AS continuation_lineage,
            (SELECT f.parent_fragment_id FROM research_fragments f
              WHERE f.id = replacement.fragment_id AND f.project_id = replacement.project_id
                AND f.orchestration_id = replacement.orchestration_id) AS parent_fragment_id
       FROM producers replacement LEFT JOIN work_leases l
         ON l.id = (SELECT q.id FROM work_leases q
                     WHERE q.work_item_id = replacement.id AND q.project_id = replacement.project_id
                     ORDER BY q.lease_generation DESC LIMIT 1)
        AND l.project_id = replacement.project_id
      ORDER BY replacement.live DESC, replacement.updated_at DESC, replacement.id DESC`,
    [sampledAt, sampledAt, sampledAt, sampledAt, packet.projectId, packet.id, 8],
  );
  if (rows.length === 0) return;
  const liveShown = rows.filter((row) => row.live === 1).length;
  console.log(`      producer queue receipts ${rows.length} shown, ${Number(rows[0]!.total) - rows.length} omitted` +
    ` (${Number(rows[0]!.live_total) - liveShown} live omitted) · sampled ${sampledAt}`);
  for (const row of rows) {
    console.log(`      producer queue ${row.id} ${row.disposition} · queue ready ${row.queue_ready ? 'yes' : 'no'}` +
      ` · created ${row.created_at} · available ${row.available_at}`);
    console.log(`        fragment ${row.fragment_id ?? '—'} · attempts ${row.attempt_count}/${row.max_attempts}` +
      ` · failure category ${row.failure_category ?? '—'}`);
    if (row.live) {
      console.log(`        same-fragment prior exhausted producer ${row.prior_exhaustion ? 'yes' : 'no'}`);
      console.log(`        producer continuation lineage ${row.continuation_lineage ? 'matches' : 'does not match'}` +
        ` · recorded parent fragment ${row.parent_fragment_id ?? '—'}`);
    }
    console.log(`      producer lease ${row.id} item generation ${row.generation}` +
      ` · item heartbeat ${row.item_heartbeat ?? '—'} expires ${row.item_expires ?? '—'}`);
    console.log(row.lease_generation !== null
      ? `        latest lease generation ${row.lease_generation} worker ${row.worker_id} claimed ${row.claimed_at}` +
        ` · heartbeat ${row.last_heartbeat_at ?? '—'} count ${row.heartbeat_count} expires ${row.expires_at}` +
        ` · ended ${row.ended_at ?? '—'} outcome ${row.outcome ?? '—'}`
      : '        no producer lease recorded');
  }
}

/** Scope to this standing packet's exact producer rows; never print event reasons or full measures. */
async function reportStandingProducerMetadata(packet: ResearchOrchestration, binId: string): Promise<void> {
  const rows = await getDb().all<{
    id: string; at: string; work_item_id: string; measures: unknown; total: number | string;
  }>(STANDING_PRODUCER_METADATA_SQL, [binId, packet.projectId, packet.id, 64]);
  const leases = await getDb().all<{
    work_item_id: string; attempt_number: number; lease_generation: number; claimed_at: string;
    last_heartbeat_at: string | null; heartbeat_count: number; expires_at: string;
    ended_at: string | null; outcome: string | null; release_category: string | null; total: number | string;
  }>(STANDING_PRODUCER_LEASES_SQL, [packet.projectId, packet.id, 64]);
  for (const l of leases) {
    console.log(`      producer lease history ${l.work_item_id} gen=${l.lease_generation} attempt=${l.attempt_number}` +
      ` claimed=${l.claimed_at} heartbeat=${l.last_heartbeat_at ?? '—'} count=${l.heartbeat_count}` +
      ` expires=${l.expires_at} ended=${l.ended_at ?? '—'} outcome=${l.outcome ?? '—'}` +
      (l.release_category ? ` release_category=${l.release_category}` : ''));
  }
  console.log(`      producer lease history: ${leases.length} shown, ${leases.length ? Number(leases[0]!.total) - leases.length : 0} older omitted; historical availability-at-claim not recorded`);
  if (!rows.length) {
    console.log('      producer metadata (current bin only): no matched events; other bins not inspected');
    return;
  }
  const parsed = rows.flatMap(row => {
    const safe = standingProducerMetadata(row.measures);
    return safe ? [{ row, safe }] : [];
  });
  const query = standingProducerLeaseWitnessQuery(parsed.map(({ row, safe }) => ({
    workItemId: row.work_item_id, generation: safe.route.leaseGeneration,
  })), packet.projectId, packet.id);
  const matches = query ? await getDb().all<{work_item_id: string; lease_generation: number}>(query.sql, query.params) : [];
  const witnessed = new Set(matches.map(l => standingProducerLeaseKey(l.work_item_id, l.lease_generation)));
  let printed = 0;
  for (const { row, safe } of parsed) {
    if (!witnessed.has(standingProducerLeaseKey(row.work_item_id, safe.route.leaseGeneration))) continue;
    console.log(`      producer metadata ${row.work_item_id} event=${row.id} at=${row.at} ${JSON.stringify(safe)}`);
    printed++;
  }
  console.log(`      producer metadata (current bin only): ${printed} ledger-generation matched, ${parsed.length - printed} unmatched lease, ${rows.length - parsed.length} unavailable/malformed, ${Number(rows[0]!.total) - rows.length} older omitted; other bins not inspected`);
}

/** Show the current authority rows for this packet, even when the hold no longer counts. */
async function reportStandingAuthority(packet: ResearchOrchestration): Promise<void> {
  if (packet.projectId !== SYSTEM_COMMERCIAL_PROJECT_ID) return;
  const link = await getDb().get<{
    mission_id: string; mission_state: string; goal_id: string | null;
    reservation_id: string | null; hold_kind: string | null; state: string | null;
    expires_at: string | null; hold_matches_mission: number;
    round_id: string | null; round_state: string | null; purpose: string | null;
    node_id: string | null; bucket_id: string | null; opportunity_id: string | null; cash_mode_id: string | null;
  }>(
    `SELECT m.id AS mission_id, m.state AS mission_state, m.goal_id,
            h.id AS reservation_id, h.kind AS hold_kind, h.state, h.expires_at,
            CASE WHEN h.idempotency_key = m.idempotency_key THEN 1 ELSE 0 END AS hold_matches_mission,
            r.id AS round_id, r.state AS round_state, r.purpose, r.node_id, r.bucket_id, r.opportunity_id, r.cash_mode_id
       FROM russell_missions m
       LEFT JOIN industry_rounds r ON r.candidate_id = m.candidate_id AND r.project_id = m.project_id
       LEFT JOIN russell_budget_reservations h ON h.id = m.reservation_id AND h.goal_id = m.goal_id
      WHERE m.orchestration_id = ? AND m.project_id = ? AND m.layer_id = ?
      ORDER BY m.created_at, m.rowid LIMIT 1`,
    [packet.id, packet.projectId, packet.layerId],
  );
  const checkedAt = authorityNow();
  const grant = link?.goal_id ? await getActiveSystemCommercialDiscoveryGrant(packet.projectId) : null;
  console.log(`  standing mission ${link?.mission_id ?? '—'} ${link?.mission_state ?? ''}`);
  console.log(`  standing round   ${link?.round_id ?? '—'} ${link?.round_state ?? ''} ${link?.purpose ?? ''}` +
    ` · node ${link?.node_id ?? '—'} · bucket ${link?.bucket_id ?? '—'}` +
    ` · opportunity ${link?.opportunity_id ?? '—'} · cash mode ${link?.cash_mode_id ?? '—'}`);
  console.log(`  standing grant  ${link?.goal_id ?? '—'}   active for mission ${link?.goal_id ? (grant?.id === link.goal_id ? 'yes' : 'no') : '—'}`);
  if (!link?.reservation_id || !link.expires_at) {
    console.log('  mission hold    —');
    return;
  }
  const held = link.hold_kind === 'MISSION' && link.state === 'HELD' && link.expires_at > checkedAt;
  console.log(`  mission hold    ${link.reservation_id} ${link.hold_kind} ${link.state} · expires ${link.expires_at}` +
    ` · held and unexpired ${held ? 'yes' : 'no'} · matching mission key ${link.hold_matches_mission ? 'yes' : 'no'}`);
  if (link.hold_kind !== 'MISSION' || !link.hold_matches_mission) return;
  const recovery = await readStandingVerificationRecovery(packet.id);
  if (!recovery) {
    console.log('  standing verifier recovery selector   exact packet does not match');
    return;
  }
  console.log(`  standing verifier recovery selector   verifier ${recovery.workId} fragment ${recovery.fragmentId}` +
    `   selected next ${recovery.selectedNext ? 'yes' : 'no'}   stalled hold ${recovery.stalledHold ? 'yes' : 'no'}`);
  const prior = recovery.priorResearchWorkerIds;
  console.log(`  prior research lease workers   ${prior.length === 3 ? 'first 3: ' : ''}${prior.join(', ') || 'none'}`);
}

async function main(): Promise<void> {
  if (!process.env['BRAIN_DATABASE_POOL_SIZE']) process.env['BRAIN_DATABASE_POOL_SIZE'] = '2';
  await initDatabase();

  /**
   * And the store. Leaving this out is what made the first version of this
   * report lie, and it lied in the worst available direction.
   *
   * `getStorage()` falls back to a local provider when nothing has been
   * initialised — deliberately, for unit tests that never boot. A script that
   * opens the database and then reads documents therefore looks on the
   * machine's own disk while the bytes are in the bucket, and reports every
   * document in the project as missing. That reads exactly like the §18
   * failure it is not: rows saying SUPABASE, a store answering `local`, and
   * nothing found. `verify-hosted.ts` calls both, and so must this.
   *
   * `initStorage` verifies with a real operation, so reaching the next line is
   * itself the proof that the configured store answers.
   */
  await initStorage();

  const orchestrationId = flag('orchestration');
  if (!orchestrationId) {
    console.error('Usage: --orchestration orc_xxx');
    process.exitCode = 1;
    return;
  }

  const packet = await getOrchestration(orchestrationId);
  if (!packet) {
    console.error(`No orchestration ${orchestrationId}.`);
    process.exitCode = 1;
    return;
  }

  console.log('PACKET');
  console.log(`  id          ${packet.id}`);
  console.log(`  title       ${trim(packet.title)}`);
  console.log(`  status      ${packet.status}   pass ${packet.currentPass ?? '—'}`);
  console.log(`  gap policy  ${packet.unresolvedGapPolicy ?? 'not authorized'}` +
    (packet.unresolvedGapPolicy
      ? ` — by ${packet.unresolvedGapAuthorizedBy ?? '?'} at ${packet.unresolvedGapAuthorizedAt ?? '?'}`
      : ''));
  // How this packet's plan is authorized, and by whom. A packet that approves
  // itself against limits nobody can name would be the worst thing in this
  // report to have to take on trust.
  console.log(
    `  approval    ${packet.approvalEnvelopeId ?? 'a person'}` +
      (packet.approvalEnvelopeId
        ? ` — authorized by ${packet.approvalEnvelopeAuthorizedBy ?? '?'} at ${packet.approvalEnvelopeAuthorizedAt ?? '?'}`
        : ''),
  );
  console.log(`  document    ${packet.documentId ?? '—'}`);
  console.log(`  audit       ${packet.auditId ?? '—'}   verdict ${packet.verdict ?? '—'}`);
  console.log(`  updated     ${packet.updatedAt}`);
  console.log(`  completed   ${packet.completedAt ?? '—'}`);
  await reportStandingAuthority(packet);
  /*
   * In full, wrapped, never trimmed.
   *
   * This was `trim(...)` at 96 characters like every other line, and on the
   * first automatic approval refusal it printed
   * `… fragment "licence-trigger" accepts …` and stopped — the exact sentence a
   * person is being escalated to read. A failure reason is the one field in
   * this report whose whole value is the part that does not fit on a line.
   */
  if (packet.failureReason) {
    console.log('  failure');
    for (const line of wrap(packet.failureReason, 92)) console.log(`      ${line}`);
  } else {
    console.log('  failure     —');
  }

  const fragments = await currentFragments(packet.id);
  console.log('');
  console.log(`FRAGMENTS (${fragments.length})`);
  for (const fragment of fragments) {
    console.log(
      `  ${fragment.fragmentKey.padEnd(28)} ${fragment.status.padEnd(11)}` +
        ` attempt ${fragment.attempt}/${fragment.maxRepairs}` +
        // Through `dependencyKeys`, because a dependency is an object with a
        // key and a kind. Joining the objects printed `[object Object]`, which
        // is exactly the field a reader checks when asking why a fragment has
        // not started.
        ` deps [${fragment.dependsOn.map((d) => `${d.key}:${d.kind}`).join(', ')}]` +
        ` reqs ${fragment.requirementIds.length}` +
        ` integrity ${fragment.integrityVerdict ?? '—'}` +
        ` sufficiency ${fragment.sufficiencyVerdict ?? '—'}`,
    );
    /**
     * The lanes, and how the claims are tagged against them.
     *
     * A fragment can hold accepted, sourced, verified, in-scope claims and
     * still fail its coverage check on a missing `evidence_lane` — which is
     * how the first fresh acceptance packet spent ten research attempts and
     * produced no document. Nothing in this report could see it: the fragment
     * line said `sufficiency INSUFFICIENT` and the claims all looked fine.
     *
     * So the two things that decide coverage are printed side by side: which
     * lanes the fragment declared, and what its accepted claims actually claim
     * to fill. `untagged` is the number this exists to make visible.
     */
    const mine = await listClaimsForFragment(fragment.id);
    const accepted = mine.filter((claim) => claim.accepted);
    const tally = new Map<string, number>();
    for (const claim of accepted) {
      const key = claim.evidenceLane ?? '(untagged)';
      tally.set(key, (tally.get(key) ?? 0) + 1);
    }
    console.log(
      `      lanes     declared [${laneIds(fragment.requiredEvidence).join(', ')}]` +
        `  claims ${mine.length} (${accepted.length} accepted)` +
        `  untagged ${accepted.filter((claim) => !claim.evidenceLane).length}`,
    );
    if (tally.size > 0) {
      console.log(
        `      tagged    ${[...tally.entries()].map(([lane, n]) => `${lane}×${n}`).join(', ')}`,
      );
    }
    // What the harvest reads: an accepted claim becomes an opening only with an opportunity_signal.
    for (const claim of accepted) {
      console.log(
        `      claim     ${claim.id} ${claim.evidenceLane ?? '(untagged)'} signal ${claim.opportunitySignal ?? '—'}` +
          ` · ${claim.claim.replace(/\s+/g, ' ').slice(0, 140)}`,
      );
    }
    /**
     * Why the rejected claims were rejected, grouped.
     *
     * A fragment reading `integrity PASS` with nothing accepted is not a
     * contradiction — integrity is about the claims that survived, and it is
     * vacuously true when none did — but it means the fragment line alone
     * cannot tell "the evidence was good and unlabelled" from "every claim was
     * refused". Those need completely different responses, and the first fresh
     * acceptance packet looked like the first and may be the second.
     */
    const refused = mine.filter((claim) => !claim.accepted && claim.rejectionReason);
    if (refused.length > 0) {
      const reasons = new Map<string, number>();
      for (const claim of refused) {
        const key = trim(claim.rejectionReason, 72);
        reasons.set(key, (reasons.get(key) ?? 0) + 1);
      }
      for (const [reason, n] of [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)) {
        console.log(`      rejected  ${String(n).padStart(3)} × ${reason}`);
      }
    }
    // And the lanes as declared, in full — they are matched by exact string, so
    // their exact text is the contract a worker has to reproduce.
    // Both halves, always: the id coverage counts by and the question it is
    // asking. A report that printed only one of them could not tell a reader
    // whether a lane was empty because nothing was found or because nothing
    // was tagged with the right key.
    // What this fragment says it may and may not cite. The evidence gate and
    // the approval envelope are both applied against these exact strings, so a
    // report that omits them cannot explain either verdict.
    console.log(
      `      sources   accepts [${fragment.acceptableSourceTypes.join(' | ')}]` +
        (fragment.excludedSourceTypes.length > 0
          ? `  excludes [${fragment.excludedSourceTypes.join(' | ')}]`
          : ''),
    );
    console.log(`      bar       min independent sources ${fragment.minIndependentSources}`);
    for (const lane of fragment.requiredEvidence) console.log(`      lane      ${describeLane(lane)}`);
    if (fragment.blockedReason) console.log(`      because   ${trim(fragment.blockedReason)}`);
  }

  const requirements = await listRequirements(packet.id);
  const coverage = await listCoverage(packet.id);
  const byRequirement = new Map(coverage.map((entry) => [entry.requirementId, entry]));
  console.log('');
  console.log(`REQUIREMENTS (${requirements.length})`);
  for (const requirement of requirements) {
    const entry = byRequirement.get(requirement.id);
    console.log(
      `  ${requirement.requirementKey.padEnd(28)} ${requirement.necessity.padEnd(10)}` +
        ` ${requirement.kind.padEnd(12)} coverage ${(entry?.status ?? 'no row').padEnd(22)}` +
        ` note ${entry?.userOverride ? 'yes' : 'no'}`,
    );
  }

  // The packet's own work, read by orchestration rather than filtered out of a
  // project-wide window — the runner reads exactly the same rows.
  const items = await listWorkItemsForOrchestration(packet.id);
  const live = items.filter((item) => item.state === 'QUEUED' || item.state === 'LEASED');
  console.log('');
  console.log(`WORK ITEMS (${items.length})`);
  const counted = new Map<string, number>();
  for (const item of items) {
    const key = `${item.workType} ${item.state}`;
    counted.set(key, (counted.get(key) ?? 0) + 1);
  }
  for (const [key, count] of [...counted].sort()) console.log(`  ${key.padEnd(34)} ${count}`);
  console.log(`  claimable now                      ${live.length}`);
  for (const item of live) {
    console.log(
      `      ${item.workType} ${item.id} ${item.state}` +
        ` attempt ${item.attemptCount}/${item.maxAttempts}` +
        (item.workerId ? ` held by ${item.workerId}` : ''),
    );
  }
  /*
   * Why each finished item stopped, in the words of whatever stopped it.
   *
   * A packet whose fragment is still QUEUED beside a CANCELLED research item
   * was cancelled by somebody, and `cancelled_reason` is the only row that
   * says who — 37 missions failed "left RESEARCHING with nothing queued" and
   * no deployed read printed it (RES-10, #196).
   */
  const ended = items.filter((item) => item.state === 'CANCELLED' || item.state === 'FAILED');
  if (ended.length > 0) {
    console.log('  ended items');
    for (const item of ended) {
      console.log(
        `      ${item.workType} ${item.id} ${item.state} attempt ${item.attemptCount}/${item.maxAttempts}` +
          ` updated ${item.updatedAt}` +
          (item.cancelledReason ? ` — ${item.cancelledReason}` : item.resultSummary ? ` — ${item.resultSummary}` : ' — (no reason recorded)'),
      );
    }
  }

  if (packet.projectId === SYSTEM_COMMERCIAL_PROJECT_ID) {
    for (const item of [...live, ...ended].filter((work) => work.workType === 'RESEARCH_VERIFY')) {
      // A clean refund leaves no failure summary on the queued item. The lease
      // stores why; expose only fixed classifications, never its private detail.
      // Keep the existing latest witness and a bounded recent release history.
      const leaseHistory = await getDb().all<{
        lease_generation: number; worker_id: string; claimed_at: string; last_heartbeat_at: string | null;
        heartbeat_count: number; expires_at: string; ended_at: string | null; outcome: string | null;
        release_category: string | null;
      }>(
        `SELECT lease_generation, worker_id, claimed_at, last_heartbeat_at, heartbeat_count, expires_at, ended_at, outcome,
                CASE WHEN outcome = 'RELEASED' THEN
                  CASE
                    WHEN detail IS NULL OR detail = '' THEN 'DETAIL_MISSING'
                    WHEN detail LIKE 'free lane: model call failed [provider availability]:%' THEN 'PROVIDER_AVAILABILITY_TAG'
                    WHEN detail LIKE 'free lane: model call failed [database]:%' THEN 'DATABASE_TAG'
                    WHEN detail LIKE 'free lane: model call failed [credentials]:%' THEN 'CREDENTIALS_TAG'
                    WHEN detail LIKE 'free lane: model call failed [task routing]:%' THEN 'TASK_ROUTING_TAG'
                    WHEN detail LIKE 'free lane: model call failed [broken GPU]:%' THEN 'BROKEN_GPU_TAG'
                    WHEN detail LIKE 'free lane: model call failed%' THEN 'MODEL_CALL_UNCLASSIFIED'
                    WHEN detail LIKE 'free lane: no JSON in a 0-character reply:%' THEN 'EMPTY_JSON_REPLY'
                    WHEN detail IN ('free lane: claimed as Brain shut down; handed back unworked',
                                    'free lane: Brain shut down before this item was answered; handed back unworked')
                      THEN 'SHUTDOWN_HAND_BACK'
                    WHEN detail = 'System commercial discovery authority ended before the next provider action.'
                      THEN 'AUTHORITY_ENDED'
                    ELSE 'UNCLASSIFIED_DETAIL'
                  END
                END AS release_category
           FROM work_leases WHERE work_item_id = ? AND project_id = ?
           ORDER BY lease_generation DESC LIMIT 8`,
        [item.id, packet.projectId],
      );
      const latest = leaseHistory[0];
      console.log(
        `      verifier lease ${item.id} item generation ${item.leaseGeneration}` +
          ` · item heartbeat ${item.heartbeatAt ?? '—'} expires ${item.leaseExpiresAt ?? '—'}`,
      );
      console.log(latest
        ? `        latest lease generation ${latest.lease_generation} worker ${latest.worker_id} claimed ${latest.claimed_at}` +
          ` · heartbeat ${latest.last_heartbeat_at ?? '—'} count ${latest.heartbeat_count} expires ${latest.expires_at}` +
          ` · ended ${latest.ended_at ?? '—'} outcome ${latest.outcome ?? '—'}`
        : '        no recorded lease');
      for (const lease of leaseHistory) {
        if (lease.release_category !== null) {
          console.log(`        verifier lease generation ${lease.lease_generation} release reason category ${lease.release_category}`);
        }
      }
      console.log(
        `      verifier admission ${item.id} priority ${item.priority} available ${item.availableAt}` +
          ` · target worker ${item.targetWorkerId ?? '—'} required scopes ${item.requiredScopes.join(', ') || '—'}`,
      );
      const maxWorkers = 8;
      // Match the verifier's same-fragment producer rule. Refunded attempts
      // still count. Validate the fragment belongs to this displayed packet.
      const producers = item.fragmentId ? await getDb().all<{ worker_id: string; name: string | null }>(
        `SELECT DISTINCT l.worker_id,
                CASE WHEN w.name IN ('free-lane-a', 'free-lane-b') THEN w.name END AS name
           FROM work_items r JOIN work_leases l ON l.work_item_id = r.id
           JOIN research_fragments f ON f.id = r.fragment_id
           LEFT JOIN workers w ON w.id = l.worker_id
          WHERE r.fragment_id = ? AND r.work_type = 'RESEARCH_FRAGMENT'
            AND f.orchestration_id = ? AND f.project_id = ?
          ORDER BY l.worker_id LIMIT ?`,
        [item.fragmentId, packet.id, packet.projectId, maxWorkers + 1],
      ) : [];
      const workers = producers.slice(0, maxWorkers).map(({ worker_id, name }) =>
        name ? `${worker_id} (${name})` : worker_id,
      );
      console.log(`      verifier producer lineage ${item.id} fragment ${item.fragmentId ?? '—'}` +
        ` · prior research lease workers ${workers.join(', ') || (item.fragmentId ? 'none recorded for this packet fragment' : 'unknown (no fragment)')}` +
        (producers.length > maxWorkers ? ` (truncated; first ${maxWorkers})` : ''),
      );
    }
    await reportStandingProducerQueue(packet);
  }

  /*
   * What the failures actually recorded.
   *
   * A worker whose tool call throws internally is handed one opaque sentence,
   * and the host's log buffer is measured in minutes — so by the time anybody
   * reads the worker's report of it, the only surviving account is the
   * `effect_attempts` row that `runIdempotent` writes outside the transaction
   * it rolls back. This report already prints the item, the bin, the claims and
   * the documents; it did not print that row, and ten production packets sat at
   * NEEDS_HUMAN for days saying "nothing was recorded about why" while the
   * reason was one join away.
   *
   * Read-only, bounded, and it reserves nothing. The detail is whatever the
   * effect engine stored — already bounded, single-lined and stripped of
   * anything credential-shaped before it reached the column.
   */
  const operations = await operationsForWorkItems(items.map((item) => item.id));
  const unhappy = operations.filter((operation) => operation.state !== 'SUCCEEDED');
  console.log('');
  console.log(`OPERATIONS (${operations.length}, ${unhappy.length} not succeeded)`);
  if (operations.length === 0) {
    console.log('  (none — no work item here has reserved an effect)');
  }
  for (const operation of unhappy) {
    console.log(
      `  ${operation.id}  ${operation.namespace}  ${operation.state}` +
        `  ${operation.failureCategory ?? 'no category'}` +
        `  item ${operation.workItemId ?? '—'}`,
    );
    console.log(`      created ${operation.createdAt}  correlation ${operation.correlationId ?? '—'}`);
    const attempts = await listAttempts(operation.id);
    if (packet.projectId === SYSTEM_COMMERCIAL_PROJECT_ID && operation.projectId === packet.projectId &&
        operation.namespace === 'queue.release') {
      console.log(`      release reservation generation ${operation.leaseGeneration ?? '—'} · attempts started ${operation.attemptCount} · attempt rows ${attempts.length}` +
        ` · reserved ${operation.reservedAt} · started ${operation.startedAt ?? '—'} · recover after ${operation.recoverAfter ?? '—'} · completed ${operation.completedAt ?? '—'}`);
    }
    for (const attempt of attempts) {
      console.log(
        `      attempt ${attempt.attemptNumber}  ${attempt.phase}` +
          `  ${attempt.outcome ?? 'open'}  started ${attempt.startedAt}` +
          `  ended ${attempt.endedAt ?? '—'}`,
      );
      if (attempt.detail) console.log(`        said ${attempt.detail}`);
    }
  }

  /*
   * And the bin the work is meant to be delivered through.
   *
   * A packet's claimable work reaches a worker inside a bin, and a bin is
   * created once — at launch, guarded on the mission not already having one. So
   * a bin that went terminal while its packet still held claimable items is a
   * packet nothing can be sent for: the queue says two items are claimable, the
   * fleet has nowhere to put them, and every report above this line reads as
   * healthy. That is not visible from any other line here, which is why it is
   * printed rather than inferred.
   */
  const bin = await binForOrchestration(packet.id);
  console.log('');
  console.log('BIN');
  if (!bin) {
    console.log('  none — no bin was ever created for this packet');
  } else {
    console.log(
      `  ${bin.id}  ${bin.state}  gen ${bin.leaseGeneration}` +
        ` attempts ${bin.attemptCount}/${bin.maxAttempts} refusals ${bin.refusalCount}`,
    );
    console.log(
      `  worker ${bin.workerId ?? '—'}  leased ${bin.leasedAt ?? '—'}` +
        `  expires ${bin.leaseExpiresAt ?? '—'}`,
    );
    console.log(`  ready ${bin.readyAt ?? '—'}  not before ${bin.dispatchNotBefore ?? '—'}`);
    if (bin.terminalReason) console.log(`  terminal ${bin.terminalReason.slice(0, 200)}`);
    if (packet.projectId === SYSTEM_COMMERCIAL_PROJECT_ID) await reportStandingProducerMetadata(packet, bin.id);
    const deliverable = live.length > 0 && TERMINAL_BIN.has(bin.state);
    if (deliverable) {
      console.log(
        `  ** ${live.length} claimable item(s) and the bin is ${bin.state}: nothing can be` +
          ' sent for this packet **',
      );
    }
  }

  const claims = await listClaims(packet.id);
  const accepted = await acceptedClaims(packet.id);
  const passes = await listPasses(packet.id);
  const audits = (await listAuditsByProject(packet.projectId)).filter(
    (audit) => audit.runId === packet.runId,
  );
  console.log('');
  console.log('EVIDENCE');
  console.log(`  claims      ${claims.length} stored, ${accepted.length} accepted`);
  console.log(`  passes      ${passes.length}`);
  /*
   * Who wrote it, and who reviewed it — beside each other, from the rows.
   *
   * This printed the audit ordinals and their status and nothing about the
   * executor, and it read the synthesis pass further down purely for the
   * citation ids. So the one question a reader of a finished packet most
   * obviously wants to ask — *did the session that wrote this report also sit
   * in judgement on it?* — could not be answered from the report about that
   * packet, while `research_passes` held the answer in a column.
   *
   * The verdict below is the production matrix applied to the whole pass list
   * rather than a second opinion written here: `auditMatrixVerdict` reads the
   * synthesis out of it and compares the author against each reviewer. A
   * report that disagreed with the guard would be worse than no report.
   */
  const roleOf: Record<number, string> = { 5: 'PRIMARY', 6: 'ADVERSARIAL', 7: 'JUDGE' };
  for (const pass of passes.filter(
    (entry) => entry.passKey === 'SYNTHESIS' || entry.passKey === 'AUDIT',
  )) {
    const label =
      pass.passKey === 'SYNTHESIS'
        ? 'SYNTHESIS (author)'
        : (roleOf[pass.ordinal] ?? `ordinal ${pass.ordinal}`);
    console.log(
      `      ${label.padEnd(20)} ${pass.status.padEnd(11)} attempt ${pass.attempt}` +
        ` ${pass.completedAt ?? '—'}`,
    );
    console.log(
      `          session=${pass.executorSessionRef ?? '—'}` +
        `  worker=${pass.executorWorkerId ?? '—'}` +
        `  account=${pass.executorAccountId ?? '—'}`,
    );
  }
  /*
   * Whether the independence of this audit is under correction.
   *
   * Printed beside the separation verdict rather than somewhere else, because
   * they are two halves of one answer: the verdict says what the lineage is,
   * and this says whether anybody is doing something about it.
   */
  const integrity = await reopenProjection(packet.id);
  if (integrity.sentence) {
    console.log(`      ** ${integrity.sentence} **`);
  }
  for (const entry of integrity.history) {
    console.log(
      `      integrity ${entry.id}  ${entry.state.padEnd(22)} ${entry.finding} ` +
        `on ${entry.documentVersion} (${entry.documentHash.slice(0, 12)}…)`,
    );
    console.log(
      `          rerun ${entry.rolesRerun.join(', ') || '—'}  ` +
        `carried ${entry.rolesCarried.map((role) => role.role).join(', ') || '—'}  ` +
        `at ${entry.createdAt}`,
    );
    /*
     * Two facts on two lines, because they are not the same fact.
     *
     * `authorized by` is whose authority the recovery carries, resolved from
     * `users`. `authenticated by` is how the call got in. A terminal recovery
     * carries an impeccable administrator's id and was typed by somebody Brain
     * cannot name — and printing only the first would make it read, later, as
     * though that person had approved it in a browser.
     */
    console.log(
      `          authorized by ${entry.requestedById}  ` +
        `authenticated by ${
          entry.authorityChannel === 'BROWSER_SESSION'
            ? 'a signed-in browser session'
            : 'a shell inside the deployment (Brain cannot identify who reached it)'
        }`,
    );
    if (entry.executedByRef) {
      console.log(`          executed by (reported, unverified) ${entry.executedByRef}`);
    }
  }

  const separation = auditMatrixVerdict(passes);
  console.log(
    `  separation  ${separation.eligible ? 'compliant' : 'VIOLATED'} ` +
      `(${separation.applied.length} pair(s) compared, policy ${separation.policyVersion})`,
  );
  for (const applied of separation.applied) {
    console.log(`      compared ${applied.pair} at ${applied.level}`);
  }
  for (const reason of separation.reasons) console.log(`      VIOLATION  ${reason}`);
  console.log(`  audits      ${audits.length}`);
  for (const audit of audits) {
    console.log(`      ${audit.id} ${audit.verdict} ${audit.gaps.length} gap(s)`);
    /*
     * The gaps themselves, not just how many.
     *
     * A judge's verdict is the one thing in this report that decides whether a
     * packet is finished, and "MORE_RESEARCH 7 gap(s)" is exactly as actionable
     * as "outside the envelope" was before the refusal reason was printed in
     * full: it names a decision without naming what to decide. Whether those
     * seven are "the statute could not be reached" or "these four questions
     * were never asked" changes what happens next completely.
     */
    for (const gap of audit.gaps) {
      console.log(`        ${gap.ordinal}. [${gap.classification}] ${trim(gap.title, 140)}`);
      console.log(`           ${trim(gap.detail, 150)}`);
      if (gap.researchQuestion) {
        console.log(`           asks: ${trim(gap.researchQuestion, 150)}`);
      }
      if (gap.owningLayerName) console.log(`           owned by ${gap.owningLayerName}`);
    }
  }

  /*
   * Where the report's citations actually land.
   *
   * The synthesis already refuses a report citing anything unaccepted — twice,
   * in `assertCitable`, once for the caller and once for the service. But a
   * check that ran months ago is a claim about the past, and this file exists
   * so that a claim about the packet can be re-derived from the rows now. So
   * the cited ids are read back out of the synthesis pass, resolved against
   * `citableClaims` exactly as the gate resolves them, and any that do not
   * land are named rather than counted.
   *
   * Read-only, like everything else here: nothing is written, and a citation
   * that failed to resolve is reported, never repaired.
   */
  const citable = new Set((await citableClaims(packet.id)).map((claim) => claim.id));
  const synthesisPass = passes
    .filter((entry) => entry.passKey === 'SYNTHESIS' && entry.status === 'COMPLETE')
    .at(-1);
  const citedIds = ((): string[] => {
    const parsed = synthesisPass?.parsed as Record<string, unknown> | null | undefined;
    const raw = (parsed?.['raw'] ?? parsed) as Record<string, unknown> | undefined;
    const ids = raw?.['citedClaimIds'];
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  })();
  console.log(`  citable     ${citable.size} claim(s) a report may cite`);
  if (!synthesisPass) {
    console.log('  citations   — no completed synthesis pass to read them from');
  } else {
    const unresolved = citedIds.filter((id) => !citable.has(id));
    console.log(
      `  citations   ${citedIds.length} cited, ${citedIds.length - unresolved.length} resolve ` +
        `to accepted evidence${unresolved.length === 0 ? '' : `, ${unresolved.length} DO NOT`}`,
    );
    for (const id of unresolved) console.log(`      UNRESOLVED  ${id}`);
  }

  // The canonical artifact, proven by reading it back out of the configured
  // store rather than by trusting the row that points at it.
  //
  // Resolved through `storageKeyOf`, which is what every reader in the app
  // uses: it prefers `storage_key` and falls back to `filesystem_path`, so a
  // row written before the storage abstraction still resolves. Reading
  // `storage_key` directly — which this did at first — reports a document as
  // missing that the Brain itself can serve perfectly well.
  let documentBytes = 0;
  let canonicalName = '—';
  if (packet.documentId) {
    const document = await getDocument(packet.documentId);
    canonicalName = document?.canonicalName ?? '—';
    const key = storageKeyOf(document);
    console.log(`  document    ${canonicalName} — id ${packet.documentId}`);
    console.log(`              version ${document?.version ?? '—'} · status ${document?.status ?? '—'} · type ${document?.documentType ?? '—'}`);
    // The two fields that tell "written somewhere else" apart from "never
    // written". `storage_provider` is recorded per document at write time
    // rather than inferred from configuration, so a row saying `local` on a
    // cloud-mode Brain means the bytes went to a machine disk that does not
    // survive a restart — which is a different fault, with a different fix,
    // from a key that never received an object at all. `file_size` is what the
    // writer believed it had written.
    console.log(`              storage_provider ${document?.storageProvider ?? '—'} · file_size ${document?.fileSize ?? '—'}`);
    console.log(`              storage_key     ${document?.storageKey ?? '—'}`);
    console.log(`              filesystem_path ${document?.filesystemPath ?? '—'}`);
    console.log(`              resolved key    ${key ?? '—'}`);
    console.log(`              superseded_by   ${document?.supersededByDocumentId ?? '—'}`);
    if (key) {
      console.log(`              exists          ${await objectExists(key)}`);
      const size = await objectSize(key);
      console.log(`              head size       ${size ?? '—'}`);
      try {
        const bytes = await readObject(key);
        documentBytes = bytes.length;
        /*
         * The ledger, checked against the bytes that are actually stored.
         *
         * `fileResearchPacket` appends an evidence ledger so that every
         * sentence resolves to a claim id, a URL and a passage. Whether it is
         * still *in the file* is a different fact from whether the synthesis
         * passed its check, and it is the fact a reader of the archive depends
         * on. So the cited ids are looked for in the stored text, and the ones
         * that are missing are named.
         */
        if (citedIds.length > 0) {
          const text = bytes.toString('utf8');
          const absent = citedIds.filter((id) => !text.includes(id));
          console.log(
            `              ledger          ${citedIds.length - absent.length}/${citedIds.length} ` +
              'cited claim id(s) present in the stored bytes',
          );
          for (const id of absent) console.log(`              MISSING FROM FILE ${id}`);
        }
      } catch (error) {
        console.log(`              READ FAILED     ${(error as Error).message}`);
      }
    }
    console.log(`              read bytes      ${documentBytes}`);

    // What the auditor actually read. The audit works from extracted blocks
    // rather than raw bytes, so a passing audit says nothing about whether the
    // file is still there — and that difference is exactly what has to be
    // visible when a packet is being closed.
    const extraction = await getCurrentExtractionRun(packet.documentId);
    console.log(
      `              extraction      ${extraction?.status ?? 'none'}` +
        (extraction ? ` · ${extraction.characterCount ?? 0} char(s) · ${extraction.pagesReadable ?? 0}/${extraction.pagesExpected ?? 0} page(s)` : ''),
    );
  }

  /**
   * Every document in the project, and whether its bytes are actually there.
   *
   * The summary is the diagnosis. One document missing out of many is a write
   * that failed for that document. *Every* document missing is not a document
   * problem at all — it means the rows and the store disagree about where the
   * bytes live, which is the §18 failure: a Brain writing research somewhere
   * nobody else can see it while reporting itself cloud-backed.
   */
  const documents = await listDocuments(packet.projectId);
  if (documents.length > 0) {
    /*
     * Bounded, and an unanswered question is not an absence.
     *
     * Production, 2026-11-02: this listed 955 documents with `Promise.all`,
     * 955 parallel storage requests against a store already answering 429
     * `too_many_connections`, and every failed request came back as null and
     * printed as MISSING — "955 missing", the §18 alarm, from the report's
     * own load while the packet's own document read back fine. So at most
     * `STORE_CONCURRENCY` at once, and a request that failed is UNKNOWN.
     */
    const STORE_CONCURRENCY = 8;
    const sized: Array<{ document: (typeof documents)[number]; key: string | null; size: number | null; state: 'PRESENT' | 'ABSENT' | 'UNKNOWN' }> = [];
    for (let i = 0; i < documents.length; i += STORE_CONCURRENCY) {
      sized.push(
        ...(await Promise.all(
          documents.slice(i, i + STORE_CONCURRENCY).map(async (document) => {
            const key = storageKeyOf(document);
            if (!key) return { document, key, size: null, state: 'ABSENT' as const };
            try {
              const head = await getStorage().head(key);
              return head
                ? { document, key, size: head.size, state: 'PRESENT' as const }
                : { document, key, size: null, state: 'ABSENT' as const };
            } catch {
              return { document, key, size: null, state: 'UNKNOWN' as const };
            }
          }),
        )),
      );
    }
    const present = sized.filter((entry) => entry.state === 'PRESENT');
    const missing = sized.filter((entry) => entry.state === 'ABSENT');
    const unknown = sized.filter((entry) => entry.state === 'UNKNOWN');
    console.log('');
    console.log(
      `PROJECT DOCUMENTS (${documents.length}) — ${present.length} with bytes, ${missing.length} missing, ` +
        `${unknown.length} the store did not answer for`,
    );
    console.log(`  store       ${getStorage().kind} · ${getStorage().describe()}`);
    for (const entry of sized.slice(0, 40)) {
      console.log(
        `  ${(entry.document.canonicalName ?? entry.document.id).slice(0, 40).padEnd(42)}` +
          ` ${(entry.document.version ?? '—').padEnd(6)}` +
          ` ${(entry.document.storageProvider ?? '—').padEnd(9)}` +
          ` file_size ${String(entry.document.fileSize ?? '—').padEnd(8)}` +
          ` bytes ${entry.state === 'PRESENT' ? entry.size : entry.state === 'ABSENT' ? 'MISSING' : 'UNKNOWN'}`,
      );
    }
    if (sized.length > 40) console.log(`  … and ${sized.length - 40} more`);
  }

  const synth = items.filter((item) => item.workType === 'RESEARCH_SYNTHESIZE');
  console.log('');
  console.log(
    `PACKET-REPORT: OK status=${packet.status} claimable=${live.length}` +
      ` synth=${synth.length} audits=${audits.length} bytes=${documentBytes}`,
  );
}

main()
  .catch((error) => {
    console.error('PACKET-REPORT: FAILED', error);
    process.exitCode = 1;
  })
  .finally(() => closeDatabase());
