/**
 * Autonomous continuation for a research goal.
 *
 * A person approves a research goal once — its ceilings, its deadline, what it
 * is for. After that Brain creates the packets the goal needs, inside those
 * ceilings, without asking again. This is the whole of that: one pass, run on
 * the durable Russell tick, that decides for each active goal whether another
 * packet is needed and starts it through the existing `startPacket` in
 * GOAL_BUDGET mode.
 *
 * It adds no queue, no scheduler and no polling loop. It is derived from rows
 * every time, so a restart, a second instance or a retry produces the same
 * answer, and the one thing that makes two passes produce one packet is the key
 * they both compute: `round-<n>`, where n is one more than the goal's packet
 * count. `startPacket` replays a packet it already holds for that key, so the
 * exclusion is the database's (`UNIQUE (goal_id, goal_packet_key)`), never a
 * lock in this process.
 *
 *   - The archive is asked first, through `coverBeforeWork`. When it already
 *     answers the assignment nothing starts: a ceiling is a ceiling, not a
 *     target, and zero packets is a correct number of packets.
 *   - A goal with a live packet is left alone. A packet waiting on a person
 *     (`NEEDS_HUMAN`) is live: starting another beside it would spend a
 *     ceiling on a question already being asked.
 *   - A ceiling that stops a packet is not a failure. It raises exactly one
 *     request for a person, naming the ceiling, because raising one is their
 *     decision and never this code's. Everything accepted stays. The one
 *     exception is Brain's own improvement research (the brain-architecture
 *     project): there Brain leaves the goal stopped itself and records why
 *     (`decideOwnCeiling`), raising nothing.
 *   - Money is not here at all. `startPacket` pins it at zero and refuses a
 *     claim otherwise.
 */
import { ARCHITECTURE_SLUG } from '../capability/ingest.ts';
import { createHash } from 'node:crypto';
import { getDb } from '../../db/database.ts';
import { nowIso } from '../../repos/util.ts';
import { askHuman, withdrawRequest } from '../../repos/russellMissions.ts';
import { listCoverage, listRequirements } from '../../repos/reconciliation.ts';
import { coverBeforeWork } from '../russell/coverage.ts';
import { inventoryProject } from '../reconcile/plan.ts';
import { TERMINAL_ORCHESTRATION } from './outcome.ts';
import { GoalBudgetExhausted, startPacket } from './startPacket.ts';
import { binForOrchestration, createBin } from '../../repos/bins.ts';
import { packetMayHaveAnotherBin } from '../russell/launch.ts';
import { listEventsByEntity, recordEvent } from '../../repos/events.ts';
import { currentFragments, getOrchestration } from '../../repos/research.ts';

/** How many goals one pass looks at. A pass is bounded; the next tick takes the rest. */
export const MAX_GOALS_PER_PASS = 5;

/** What the pass did, for the tick's report. Nothing here is state. */
export interface GoalContinuationReport {
  considered: number;
  started: { goalId: string; packetKey: string; orchestrationId: string }[];
  /** Ceiling requests on Brain's own goals that Brain took back and decided itself. */
  withdrawn: { goalId: string; requestIds: string[] }[];
  /** Goals whose assignment the archive already answers. */
  answeredByArchive: string[];
  /** Goals a ceiling stopped, and which one. */
  stopped: {
    goalId: string;
    ceiling: 'PACKETS' | 'FRAGMENTS' | 'DEADLINE';
    asked: boolean;
    /** Present when Brain decided the stop itself instead of asking (`decideOwnCeiling`). */
    decidedBy?: 'BRAIN';
  }[];
  /** Packets of a goal that were given the bin that carries them to a worker. */
  binned: { goalId: string; orchestrationId: string; binId: string }[];
  /** Goals that could not be advanced, with a reason. Left exactly as they were. */
  skipped: { goalId: string; reason: string }[];
}

interface GoalRow {
  id: string;
  project_id: string;
  name: string;
  research_assignment: string;
  research_layer_id: string | null;
  max_missions: number;
  max_fragments: number;
  expires_at: string | null;
  research_archive_marker: string | null;
}

interface PacketRow {
  id: string;
  status: string;
}

/** A bin in one of these states will never be handed to a worker again. */
const SPENT_BIN = new Set(['COMPLETE', 'FAILED', 'CANCELLED', 'NEEDS_HUMAN']);

/**
 * How many bins one goal packet may ever be given. A replacement is made only
 * while the packet holds claimable work, so this bounds the case where bins
 * keep being spent without the items moving: past it the packet waits for
 * `concludeUnworkablePackets` or a person rather than earning more fires.
 */
export const MAX_GOAL_PACKET_BINS = 4;

/**
 * The bin that carries a goal's packet to a worker.
 *
 * A packet's work reaches a worker inside a bin (§24): `startPacket` queues the
 * packet's work items and nothing fires a Routine for an item no bin holds. So
 * a packet this pass started with no bin sat at PLANNING for ever with its plan
 * item claimable and nobody sent for it — every row healthy, which is how
 * production held seven of them for seventeen hours. This is the same bin the
 * Russell launch builds for a mission. A spent bin is replaced only under the
 * launch's own `packetMayHaveAnotherBin` rule, because a goal packet has no
 * mission for the launch to replace it through.
 *
 * Idempotent by the packet's own rows, never by a flag: a pass that finds a
 * bin already there creates nothing, and two passes that both find none make
 * one, because `idx_bins_goal_packet_live` refuses the second live bin.
 */
async function ensurePacketBin(goal: GoalRow, orchestrationId: string, title: string): Promise<string | null> {
  if (!goal.research_layer_id) return null;
  const existing = await binForOrchestration(orchestrationId);
  if (existing) {
    // A deliverable bin is the answer; nothing to do.
    if (!SPENT_BIN.has(existing.state)) return null;
    /*
     * Every bin this packet had is spent, and the packet is still live. A goal
     * packet has no mission, so `completeLaunch`'s replacement — the only
     * other place a spent bin is answered — never reaches it, and the goal sat
     * behind "a packet of this goal is still live" for ever. The same rule
     * the launch applies is applied here: a replacement only for a working
     * packet holding something a worker can claim, so a drained or parked
     * packet earns no fire. Bounded by `MAX_GOAL_PACKET_BINS`, and beneath that
     * by the work items' own attempt ceilings, which retire an item no worker
     * can finish and let the packet go terminal.
     */
    if (!(await packetMayHaveAnotherBin(orchestrationId))) return null;
    const spent = await getDb().all<{ n: number | string }>(
      'SELECT COUNT(*) AS n FROM bins WHERE orchestration_id = ?',
      [orchestrationId],
    );
    if (Number(spent[0]?.n ?? 0) >= MAX_GOAL_PACKET_BINS) return null;
  }
  /*
   * A goal in the Brain architecture project researches how Brain researches,
   * and what it learns reaches every other worker (`methodRules.ts`), so it is
   * handed out ahead of ordinary research: 8, still below a conversation turn.
   */
  const project = await getDb().get<{ slug: string }>('SELECT slug FROM projects WHERE id = ?', [
    goal.project_id,
  ]);
  const priority = project?.slug === ARCHITECTURE_SLUG ? 8 : 7;
  const objective =
    'Carry this research packet from its plan to a filed, audited report, inside the ' +
    'ceilings its goal was approved with, and stop. Read published sources only.';
  const created = await createBin({
    projectId: goal.project_id,
    layerId: goal.research_layer_id,
    kind: 'RESEARCH_PACKET',
    title,
    objective,
    rationale: `Research goal ${goal.id}, continued by Brain under its approved budget.`,
    manifest: {
      objective,
      why: 'A person approved this research goal once, with its ceilings; this packet is one the goal needs.',
      lineage: {
        projectId: goal.project_id,
        layerId: goal.research_layer_id,
        goal: goal.research_assignment,
        orchestrationId,
      },
      units: [],
      acceptableSources: [],
      excludedSources: [],
      evidence: [
        'Each claim carrying its canonical source URL, its publisher and the date it was ' +
          'published or observed, or recorded as unresolved with the search that failed',
      ],
      outputs: ['One filed, audited document with a claim ledger inside it'],
      authorizedActions: [
        'brain_claim_work and the research tools, for work items belonging to this packet',
      ],
      prohibitedActions: [
        'any spend beyond this packet',
        'any work item outside this orchestration',
        'enabling paid overage',
        'any purchase, contact, filing or other irreversible external action',
      ],
      budgetUnits: 1,
      retry: { maxAttempts: 3, backoffSeconds: 60 },
      stoppingConditions: [
        'The packet reaches its own terminal state and the filed document has bytes in the store',
      ],
    },
    completionContract: 'RESEARCH_PACKET_V1',
    orchestrationId,
    requiredCapabilities: [],
    workloadClass: 'RESEARCH',
    createdByType: 'SYSTEM',
    createdById: `research-goal:${goal.id}`,
    ready: true,
    priority,
    maxAttempts: 5,
  }).catch(async (error: unknown) => {
    // `idx_bins_goal_packet_live` refused a second live bin: another pass made
    // it first, and that bin is the answer. Anything else is a real failure.
    const winner = await binForOrchestration(orchestrationId);
    if (winner && !SPENT_BIN.has(winner.state)) return null;
    throw error;
  });
  return created?.id ?? null;
}

/** Coverage that leaves nothing for research to do on a requirement. */
const SETTLED_COVERAGE = new Set(['SATISFIED', 'NOT_REQUIRED', 'OWNED_ELSEWHERE', 'SUPERSEDED']);

/**
 * Did a finished packet leave something unanswered?
 *
 * Read from the packet's own rows, never from prose: a filed-short packet says
 * so in its status, and otherwise a mandatory research requirement whose latest
 * coverage is not settled is an unresolved one. A requirement with no coverage
 * row at all is unresolved, because nothing established that it was answered.
 */
async function leftUnresolved(packet: PacketRow): Promise<boolean> {
  if (packet.status === 'COMPLETE_WITH_GAPS') return true;
  /*
   * A round that FAILED answered nothing. It used to fall through to the
   * requirement check, and a packet that failed before its requirements were
   * written has none, so it read as "left nothing unresolved" and the goal
   * stopped for ever with nothing said. The next round is bounded by the
   * goal's own packet ceiling, which asks a person when it is reached.
   */
  if (packet.status === 'FAILED') return true;
  return (await unresolvedMandatory(packet.id)).length > 0;
}

/**
 * The mandatory research requirements a packet left unresolved, by their own
 * statements: the requirement half of `leftUnresolved`, so the two cannot read
 * a packet differently. A requirement with no coverage row is unresolved.
 */
export async function unresolvedMandatory(
  packetId: string,
  recordedGapIds?: ReadonlySet<string>,
): Promise<string[]> {
  const [requirements, coverage] = await Promise.all([
    listRequirements(packetId),
    listCoverage(packetId),
  ]);
  const latest = new Map(coverage.map((row) => [row.requirementId, row]));
  return requirements
    .filter((requirement) => {
      if (requirement.necessity !== 'MANDATORY' || requirement.kind !== 'RESEARCH') return false;
      const row = latest.get(requirement.id);
      if (!row || !SETTLED_COVERAGE.has(row.status)) return true;
      // Historical gap events name the fragment, which can also contain earlier waivers.
      return row.status === 'NOT_REQUIRED' && recordedGapIds?.has(requirement.id) === true &&
        row.userOverride?.endsWith(
          'Recorded as an unresolved gap rather than answered, and the packet is filed without it.',
        ) === true;
    })
    .map((requirement) => requirement.statement);
}

/**
 * Filing a gap closes that packet's coverage as NOT_REQUIRED. The recorded
 * fragment attempt still identifies what a harvested round left unresolved.
 */
async function recordedGapRequirements(packetId: string, runId: string): Promise<Set<string>> {
  const events = await listEventsByEntity('RUN', runId);
  const recorded = events
    .filter(({ eventType, payload }) => eventType === 'RESEARCH_COVERAGE_GAP' &&
      payload.orchestrationId === packetId &&
      payload.resolution === 'UNRESOLVED_GAP_RECORDED' &&
      Array.isArray(payload.unresolvedFragments))
    .flatMap(({ payload }) => payload.unresolvedFragments as unknown[]);
  if (recorded.length === 0) return new Set();

  const gaps = new Set<string>();
  for (const fragment of await currentFragments(packetId)) {
    const filed = recorded.some((entry) => entry && typeof entry === 'object' &&
      'fragmentKey' in entry && entry.fragmentKey === fragment.fragmentKey &&
      'attempt' in entry && entry.attempt === fragment.attempt);
    if (filed) for (const id of fragment.requirementIds) gaps.add(id);
  }
  return gaps;
}

/** At most this many rounds' packets are read for their gaps in one call: bounded, because a tick pays for it. */
export const ROUND_GAPS_READ_LIMIT = 80;

/**
 * What each discovery round's latest packet left unanswered, by the round's
 * idea (GB2 progressive deepening). Only a packet that finished — its round was
 * HARVESTED — can leave a gap a next round can carry; one still running has not
 * answered yet. A packet filed short with no requirement rows names that fact
 * rather than nothing. Rounds with no gap are absent from the map.
 */
export async function roundGaps(candidateIds: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const ids = [...new Set(candidateIds)].slice(0, ROUND_GAPS_READ_LIMIT);
  if (ids.length === 0) return out;
  const { missionsForRounds } = await import('../russell/roundMissions.ts');
  for (const [candidateId, entry] of await missionsForRounds(ids)) {
    const packetId = entry.orchestrationIds[entry.orchestrationIds.length - 1];
    if (!packetId || entry.outcome !== 'HARVESTED') continue;
    const packet = await getOrchestration(packetId);
    const filedWithGaps = packet?.status === 'COMPLETE_WITH_GAPS';
    const recorded = filedWithGaps ? await recordedGapRequirements(packetId, packet.runId) : undefined;
    const gaps = await unresolvedMandatory(packetId, recorded);
    if (gaps.length === 0 && filedWithGaps) {
      gaps.push('The last round filed its research with gaps it did not name; establish what it left unanswered first.');
    }
    if (gaps.length > 0) out.set(candidateId, gaps);
  }
  return out;
}

type Ceiling = 'PACKETS' | 'FRAGMENTS' | 'DEADLINE';

/**
 * The question's key: the goal, the ceiling and the value that ceiling holds
 * now. The value is what lets a ceiling a person raised and then reached again
 * ask a new question; with only the goal and the ceiling the answered row would
 * be returned for ever and nobody would be asked. Never a clock, an attempt or a
 * lease.
 */
function ceilingRequestKey(
  goalId: string,
  ceiling: Ceiling,
  limits: { max_missions: number; max_fragments: number; expires_at: string | null },
): string {
  const value =
    ceiling === 'PACKETS' ? limits.max_missions : ceiling === 'FRAGMENTS' ? limits.max_fragments : limits.expires_at;
  return `goal-budget:${goalId}:${ceiling}:${value ?? 'none'}`;
}

/** Is a question about this goal's current ceilings still waiting on a person? */
async function hasOpenCeilingRequest(goal: GoalRow): Promise<boolean> {
  const keys = (['PACKETS', 'FRAGMENTS', 'DEADLINE'] as const).map((ceiling) =>
    ceilingRequestKey(goal.id, ceiling, goal),
  );
  const rows = await getDb().all<{ id: string }>(
    `SELECT id FROM russell_human_requests
      WHERE state = 'OPEN' AND resume_key IN (?, ?, ?) LIMIT 1`,
    keys,
  );
  return rows.length > 0;
}

async function askAboutCeiling(
  goal: GoalRow,
  ceiling: Ceiling,
  detail: string,
): Promise<boolean> {
  const { created } = await askHuman({
    projectId: goal.project_id,
    authorityNeeded: `Raising the research goal's ${ceiling} ceiling`,
    whyNotRussell:
      `The research goal "${goal.name}" has reached its ${ceiling} ceiling, so Brain has stopped ` +
      `creating work for it. ${detail} Raising a ceiling is your decision, not Brain's. ` +
      'Everything already researched, accepted and filed stays exactly as it is.',
    recommendation: null,
    choices: [
      {
        key: 'LEAVE_STOPPED',
        label: 'Leave it stopped',
        consequence: 'Nothing more is researched for this goal. All accepted work stays.',
      },
      {
        key: 'RAISE_CEILING',
        label: `Raise the ${ceiling.toLowerCase()} ceiling`,
        consequence:
          'You raise it on the goal itself; Brain then continues from where it stopped, ' +
          'with no packet repeated.',
      },
    ],
    urgency: 'WHENEVER',
    // The goal, the ceiling and its value: the same stop asked on every tick is
    // one request, and a raised ceiling reached again is a new one.
    resumeKey: ceilingRequestKey(goal.id, ceiling, goal),
  });
  return created;
}

/** Is this goal in Brain's own project, where a ceiling stop is Brain's to decide? */
async function isOwnResearchGoal(goal: GoalRow): Promise<boolean> {
  const project = await getDb().get<{ slug: string }>('SELECT slug FROM projects WHERE id = ?', [goal.project_id]);
  return project?.slug === ARCHITECTURE_SLUG;
}

/**
 * Take back a ceiling question already put to a person about one of Brain's
 * own research goals.
 *
 * `decideOwnCeiling` stops new ones, but a request opened before it existed
 * stayed OPEN in front of the owner — and `advanceOne` skips a goal with an
 * open ceiling request before it ever reaches the decision, so nothing would
 * have closed it (OWNER:RAISING_THE_RESEARCH_GOALS_PACKETS_CEILING: the 19
 * already asked). Each one is withdrawn, not answered: no person chose, and
 * `withdrawRequest` is guarded on OPEN so an answer somebody already gave is
 * never reached back through. The goal then continues through the pass, where
 * the ceiling stop is decided and recorded by `decideOwnCeiling`.
 *
 * Returns the ids withdrawn.
 */
async function withdrawOwnCeilingRequests(goal: GoalRow): Promise<string[]> {
  if (!(await isOwnResearchGoal(goal))) return [];
  const open = await getDb().all<{ id: string }>(
    `SELECT id FROM russell_human_requests
      WHERE project_id = ? AND state = 'OPEN' AND resume_key LIKE ?`,
    [goal.project_id, `goal-budget:${goal.id}:%`],
  );
  const withdrawn: string[] = [];
  for (const request of open) {
    const done = await withdrawRequest({
      requestId: request.id,
      reason:
        `Brain decides this itself: "${goal.name}" is Brain's own improvement research goal, nothing is spent, ` +
        'and leaving it stopped loses no accepted work, so no ceiling is raised and no person is asked.',
    });
    if (done) withdrawn.push(request.id);
  }
  return withdrawn;
}

/**
 * A ceiling stop on one of Brain's own research goals is Brain's to decide.
 *
 * The improvement loop (`improvement/loop.ts`, `openResearch`) opens a research
 * goal in the brain-architecture project for each weakness it studies: one
 * packet, money pinned at zero, a deadline. When that packet ends and the
 * archive still does not answer the assignment, the PACKETS ceiling stops the
 * goal. Asking a person whether to raise it put a Needs-You request in front of
 * the owner for every such goal (OWNER:RAISING_THE_RESEARCH_GOALS_PACKETS_CEILING:
 * 19 of 184 in seven days). None of the rule-11 reasons applies: nothing is
 * spent, nothing is irreversible, and the improvement loop that opened the goal
 * goes on with whatever research it produced.
 *
 * So Brain applies a rule fixed here in advance, in the manner of an error
 * budget policy: the goal is left stopped. No ceiling is raised (that would
 * widen what the goal was approved with, and stays a person's act on the goal
 * row), no request is opened, and the decision is recorded once per ceiling
 * value as an append-only `RUSSELL_ROUTINE_DECISION` event, under the same key
 * the question would have had. A goal in any other project asks exactly as
 * before.
 *
 * Returns true when Brain decided, false when the question is a person's.
 */
async function decideOwnCeiling(goal: GoalRow, ceiling: Ceiling, detail: string): Promise<boolean> {
  if (!(await isOwnResearchGoal(goal))) return false;
  const key = ceilingRequestKey(goal.id, ceiling, goal);
  const recorded = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM project_events
      WHERE project_id = ? AND entity_id = ? AND event_type = 'RUSSELL_ROUTINE_DECISION' AND payload LIKE ?`,
    [goal.project_id, goal.id, `%${JSON.stringify(key)}%`],
  );
  if (Number(recorded?.n ?? 0) === 0) {
    await recordEvent({
      projectId: goal.project_id,
      layerId: goal.research_layer_id,
      entityType: 'research_goal',
      entityId: goal.id,
      eventType: 'RUSSELL_ROUTINE_DECISION',
      payload: {
        goalId: goal.id,
        ceiling,
        ceilingKey: key,
        choice: 'LEAVE_STOPPED',
        decidedBy: 'BRAIN_OWN_RESEARCH_GOAL',
        reason:
          `Brain's own improvement research goal "${goal.name}" reached its ${ceiling} ceiling. ${detail} ` +
          'Brain leaves it stopped: the goal is Brain\'s, nothing is spent, no ceiling is raised, and the ' +
          'improvement loop continues with the research already accepted.',
      },
    });
  }
  return true;
}

/**
 * What the archive looked like when it was asked, from narrow indexed reads and
 * from state that already moves when the inputs to `coverBeforeWork` move: the
 * project's newest event (every import, extraction and filing records one), the
 * shared findings the coverage reads (their count, newest change, and the
 * earliest expiry still ahead of Brain's clock, so passing it changes the
 * marker), and the goal's own assignment and layer. Never a timer: an unchanged
 * marker is the only reason the archive is not read again.
 */
async function archiveMarker(goal: GoalRow, now: string): Promise<{ marker: string; since: string }> {
  const db = getDb();
  const [events, findings, expiry] = await Promise.all([
    db.all<{ at: string | null }>(
      'SELECT MAX(created_at) AS at FROM project_events WHERE project_id = ?',
      [goal.project_id],
    ),
    db.all<{ n: number | string; at: string | null }>(
      'SELECT COUNT(*) AS n, MAX(updated_at) AS at FROM shared_findings',
      [],
    ),
    db.all<{ at: string | null }>(
      `SELECT MIN(valid_until) AS at FROM shared_findings
        WHERE state = 'ACTIVE' AND valid_until IS NOT NULL AND valid_until > ?`,
      [now],
    ),
  ]);
  const lastEvent = events[0]?.at ?? '';
  const count = Number(findings[0]?.n ?? 0);
  const lastFinding = findings[0]?.at ?? '';
  const nextExpiry = expiry[0]?.at ?? '';
  const own = createHash('sha256')
    .update(`${goal.research_assignment}\u0000${goal.research_layer_id ?? ''}`)
    .digest('hex')
    .slice(0, 16);
  return {
    marker: `v1|e=${lastEvent}|n=${count}|u=${lastFinding}|x=${nextExpiry}|g=${own}`,
    since: [lastEvent, lastFinding].filter(Boolean).sort().pop() ?? 'the goal began',
  };
}

async function recordArchiveMarker(goalId: string, marker: string | null): Promise<void> {
  await getDb().run('UPDATE russell_goals SET research_archive_marker = ? WHERE id = ?', [marker, goalId]);
}

async function advanceOne(goal: GoalRow, report: GoalContinuationReport): Promise<void> {
  if (!goal.research_layer_id) {
    report.skipped.push({ goalId: goal.id, reason: 'the goal names no layer to file under' });
    return;
  }
  const withdrawn = await withdrawOwnCeilingRequests(goal);
  if (withdrawn.length > 0) report.withdrawn.push({ goalId: goal.id, requestIds: withdrawn });
  if (await hasOpenCeilingRequest(goal)) {
    report.skipped.push({ goalId: goal.id, reason: 'waiting on a person about a ceiling' });
    return;
  }

  // The goal's own packets: one narrow read on the indexed goal_id.
  const packets = await getDb().all<PacketRow>(
    `SELECT id, status FROM research_orchestrations
      WHERE goal_id = ? ORDER BY created_at, id`,
    [goal.id],
  );
  const live = packets.filter((packet) => !TERMINAL_ORCHESTRATION.has(packet.status));
  if (live.length > 0) {
    // A live packet nothing can be sent for is not live; give it its first bin.
    for (const packet of live) {
      const binId = await ensurePacketBin(goal, packet.id, `${goal.name} — ${packet.id}`);
      if (binId) report.binned.push({ goalId: goal.id, orchestrationId: packet.id, binId });
    }
    report.skipped.push({ goalId: goal.id, reason: 'a packet of this goal is still live' });
    return;
  }

  const latest = packets[packets.length - 1];
  if (latest) {
    // A person cancelled it; continuing is not the goal's call to make.
    if (latest.status === 'CANCELLED') {
      report.skipped.push({ goalId: goal.id, reason: 'the latest packet was cancelled' });
      return;
    }
    if (!(await leftUnresolved(latest))) {
      report.skipped.push({ goalId: goal.id, reason: 'the latest packet left nothing unresolved' });
      return;
    }
  }

  // Ask the archive first. A goal it already answers starts nothing.
  // A marker taken when it last answered, and unchanged since, is the same
  // answer: the archive is read again only when something it reads moved.
  const now = nowIso();
  const current = await archiveMarker(goal, now);
  if (goal.research_archive_marker !== null && goal.research_archive_marker === current.marker) {
    report.answeredByArchive.push(goal.id);
    report.skipped.push({
      goalId: goal.id,
      reason: `answered by the archive; unchanged since ${current.since}`,
    });
    return;
  }

  // Inventory first, as startPacket does: a document that was read and never
  // inventoried has no stored claims, and would read MISSING here while the
  // archive in fact answers the assignment.
  const inventory = await inventoryProject(goal.project_id);
  const coverage = await coverBeforeWork({
    projectId: goal.project_id,
    layerId: goal.research_layer_id,
    claims: inventory.claims,
    requirements: [
      { key: 'goal-assignment', statement: goal.research_assignment, necessity: 'MANDATORY' },
    ],
  });
  if (coverage.fullyAnswered) {
    // Recorded against the marker taken before the read, so a change that lands
    // during it is seen again on the next pass rather than absorbed.
    await recordArchiveMarker(goal.id, current.marker);
    report.answeredByArchive.push(goal.id);
    return;
  }
  /*
   * "The archive does not answer this" is only true of an archive that was
   * read. A document never extracted, or mid-way through an extraction, is
   * absent from `inventory.claims` for now — and production started packets
   * for five goals the archive answered, during an outage that made documents
   * look unreadable, which spent the goal's budget learning what the project
   * knew. So the pass waits for the reading rather than deciding over a partial
   * archive; nothing is recorded, so the next pass asks again. Bounded by the
   * extraction itself: a run that cannot finish ends BLOCKED or FAILED, which
   * this does not wait for.
   */
  if (inventory.documentsPending > 0) {
    report.skipped.push({
      goalId: goal.id,
      reason: `${inventory.documentsPending} document(s) are still being read; the archive is not judged until they are`,
    });
    return;
  }
  if (goal.research_archive_marker !== null) await recordArchiveMarker(goal.id, null);

  const packetKey = `round-${packets.length + 1}`;
  try {
    const started = await startPacket({
      projectId: goal.project_id,
      layerId: goal.research_layer_id,
      title: `${goal.name} — round ${packets.length + 1}`,
      assignment: goal.research_assignment,
      approval: {
        mode: 'GOAL_BUDGET',
        goalId: goal.id,
        packetKey,
        budget: {
          maxPackets: null,
          maxFragments: null,
          deadline: null,
          externalSpendCents: 0,
          paidOveragesEnabled: false,
        },
      },
      startedBy: { kind: 'BRAIN', id: goal.id },
    });
    report.started.push({ goalId: goal.id, packetKey, orchestrationId: started.orchestration.id });
    if (!TERMINAL_ORCHESTRATION.has(started.orchestration.status)) {
      const binId = await ensurePacketBin(
        goal,
        started.orchestration.id,
        `${goal.name} — round ${packets.length + 1}`,
      );
      if (binId) report.binned.push({ goalId: goal.id, orchestrationId: started.orchestration.id, binId });
    }
  } catch (error) {
    if (error instanceof GoalBudgetExhausted) {
      if (await decideOwnCeiling(goal, error.ceiling, error.message)) {
        report.stopped.push({ goalId: goal.id, ceiling: error.ceiling, asked: false, decidedBy: 'BRAIN' });
        return;
      }
      const asked = await askAboutCeiling(goal, error.ceiling, error.message);
      report.stopped.push({ goalId: goal.id, ceiling: error.ceiling, asked });
      return;
    }
    throw error;
  }
}

/**
 * One pass over the active research goals that have an assignment.
 *
 * Bounded to `MAX_GOALS_PER_PASS`, least recently considered first (never
 * considered first), so a quiet goal never starves behind a busy one across ticks. A goal that throws is recorded and left as it
 * was; the rest are still considered.
 */
export async function advanceResearchGoals(): Promise<GoalContinuationReport> {
  const report: GoalContinuationReport = {
    considered: 0,
    started: [],
    withdrawn: [],
    answeredByArchive: [],
    stopped: [],
    binned: [],
    skipped: [],
  };
  const goals = await getDb().all<GoalRow>(
    `SELECT id, project_id, name, research_assignment, research_layer_id,
            max_missions, max_fragments, expires_at, research_archive_marker
       FROM russell_goals
      WHERE purpose = 'RESEARCH_GOAL' AND state = 'ACTIVE' AND research_assignment IS NOT NULL
      ORDER BY COALESCE(research_considered_at, ''), created_at, id
      LIMIT ?`,
    [MAX_GOALS_PER_PASS],
  );
  for (const goal of goals) {
    report.considered += 1;
    // Stamped whatever the outcome, so the next pass takes the goals this one
    // did not reach, and a restart resumes the rotation from rows.
    await getDb().run('UPDATE russell_goals SET research_considered_at = ? WHERE id = ?', [nowIso(), goal.id]);
    try {
      await advanceOne(goal, report);
    } catch (error) {
      report.skipped.push({
        goalId: goal.id,
        reason: error instanceof Error ? error.message.slice(0, 200) : 'unreadable',
      });
    }
  }
  return report;
}
