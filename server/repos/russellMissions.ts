/**
 * Missions, knowledge and the human decisions Russell may not take.
 *
 * A mission is the spine: it is the one row that links a conversation to a
 * candidate to a probe to a grant to a reservation to an orchestration to a bin
 * to a filed document to an audit to the knowledge that came out of it. Every
 * one of those is an id column or a foreign key, never a title match — Step 9
 * paid for that lesson, and an identity reconstructed by matching titles breaks
 * the first time two things are called the same thing.
 *
 * Three guards in here are the ones worth reading.
 *
 * **`launchMission` is idempotent by construction.** The key is derived from the
 * candidate and the grant, so a retried launch is the same mission rather than a
 * second one, and two concurrent launches resolve to one row.
 *
 * **`claimWriteback` is a compare-and-swap on `writeback_at IS NULL`.** That
 * single guarded update is what makes completion writeback exactly-once under
 * replay, a duplicated provider callback, two observers, or a restart in the
 * middle. Whoever wins does the work; everyone else is told it is already done.
 *
 * **A human request carries the transition that answers it.** `resume_key` is
 * unique, so a double-submitted answer resumes once, and a request cannot be
 * created without naming what will resume — which is what stops a Needs You
 * item from being a state nobody can clear.
 */
import { getDb } from '../db/database.ts';
import { readmitReservation, renewReservation, settleReservation } from './russellAuthority.ts';
import { newId, nowIso, parseJson, toJson } from './util.ts';
import type {
  HumanRequestChoice,
  HumanRequestState,
  HumanRequestUrgency,
  KnowledgeAuthor,
  KnowledgeConfidence,
  KnowledgeKind,
  MissionGroup,
  MissionState,
  RussellHumanRequest,
  RussellHumanRequestRow,
  RussellKnowledge,
  RussellKnowledgeRow,
  RussellMission,
  RussellMissionRow,
  RussellVisibility,
} from '../domain/types.ts';

// ---------------------------------------------------------------------------
// Missions
// ---------------------------------------------------------------------------

function mapMission(row: RussellMissionRow): RussellMission {
  return {
    id: row.id,
    projectId: row.project_id,
    layerId: row.layer_id,
    visibility: row.visibility as RussellVisibility,
    candidateId: row.candidate_id,
    conversationId: row.conversation_id,
    probeId: row.probe_id,
    goalId: row.goal_id,
    reservationId: row.reservation_id,
    objective: row.objective,
    whyNow: row.why_now,
    state: row.state as MissionState,
    waitingOn: row.waiting_on,
    orchestrationId: row.orchestration_id,
    binId: row.bin_id,
    documentId: row.document_id,
    auditId: row.audit_id,
    writebackAt: row.writeback_at,
    nextMissionId: row.next_mission_id,
    terminalReason: row.terminal_reason,
    idempotencyKey: row.idempotency_key,
    // Defaulted rather than asserted: every row written before migration 033
    // is a first attempt, and saying so is cheaper than a backfill.
    attempt: row.attempt ?? 1,
    supersedesMissionId: row.supersedes_mission_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

/**
 * Which of the five groups a person sees this mission in.
 *
 * One function, so the projection is testable and the five names exist in one
 * place rather than in each view that renders them. `EXPLORING` is a mission
 * whose probe has not yet decided — it is genuinely a different thing from
 * queued work, and collapsing it into "Up next" would tell somebody that a
 * question Russell is still deciding about is work it has committed to.
 */
export function groupOf(mission: RussellMission): MissionGroup {
  switch (mission.state) {
    case 'RUNNING':
    case 'LAUNCHING':
      return 'WORKING_NOW';
    case 'PLANNED':
      return mission.probeId && !mission.orchestrationId ? 'EXPLORING' : 'UP_NEXT';
    case 'WAITING':
    case 'NEEDS_HUMAN':
      return 'WAITING';
    case 'DONE':
    case 'FAILED':
    case 'CANCELLED':
    default:
      return 'FINISHED';
  }
}

/**
 * The specifications this idea has already been researched under.
 *
 * A *specification*, not a row: `objective` and `why_now` are what a mission
 * was launched to do, and two missions carrying the same pair are the same
 * approach tried twice however many rows there are.
 *
 * Read from the mission table rather than fingerprinted into a new column,
 * because the columns already hold it and a migration that backfills a hash
 * from those same two strings would only be a slower way of asking this
 * question. The limit is honest and worth stating: two attempts whose
 * objective and why-now match are treated as one approach even if their
 * assignments differ, which errs toward refusing a repeat.
 */
export async function specificationsTried(candidateId: string): Promise<string[]> {
  const rows = await getDb().all<{ objective: string; why_now: string }>(
    `SELECT DISTINCT objective, why_now FROM russell_missions WHERE candidate_id = ?`,
    [candidateId],
  );
  return rows.map((row) => `${row.objective}\n${row.why_now}`);
}

export async function launchMission(input: {
  projectId: string;
  layerId?: string | null;
  visibility: RussellVisibility;
  objective: string;
  whyNow: string;
  idempotencyKey: string;
  candidateId?: string | null;
  conversationId?: string | null;
  probeId?: string | null;
  goalId?: string | null;
  reservationId?: string | null;
  /** Which try this is. Omitted means 1, which is every historical row. */
  attempt?: number;
  /** The mission this replaces, when it is a redo. */
  supersedesMissionId?: string | null;
}): Promise<{ mission: RussellMission; created: boolean }> {
  const id = newId('rms');
  const at = nowIso();
  await getDb().run(
    `INSERT INTO russell_missions
       (id, project_id, layer_id, visibility, candidate_id, conversation_id, probe_id,
        goal_id, reservation_id, objective, why_now, state, waiting_on, orchestration_id,
        bin_id, document_id, audit_id, writeback_at, next_mission_id, terminal_reason,
        idempotency_key, attempt, supersedes_mission_id, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLANNED', NULL, NULL,
             NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, NULL)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [
      id,
      input.projectId,
      input.layerId ?? null,
      input.visibility,
      input.candidateId ?? null,
      input.conversationId ?? null,
      input.probeId ?? null,
      input.goalId ?? null,
      input.reservationId ?? null,
      input.objective,
      input.whyNow,
      input.idempotencyKey,
      Math.max(1, input.attempt ?? 1),
      input.supersedesMissionId ?? null,
      at,
      at,
    ],
  );
  const rows = await getDb().all<RussellMissionRow>(
    'SELECT * FROM russell_missions WHERE idempotency_key = ?',
    [input.idempotencyKey],
  );
  if (!rows[0]) throw new Error('The mission disappeared immediately after being written.');
  return { mission: mapMission(rows[0]), created: rows[0].id === id };
}

export async function getMission(id: string): Promise<RussellMission | null> {
  const rows = await getDb().all<RussellMissionRow>('SELECT * FROM russell_missions WHERE id = ?', [
    id,
  ]);
  return rows[0] ? mapMission(rows[0]) : null;
}

/**
 * Many missions by id, keyed, in bounded batches — `getMission` for each.
 *
 * A goal read links hundreds of missions, and one statement each was a
 * round trip each against the hosted database: the goals briefing ran ~10,000
 * statements and timed out behind the verification's 240 s wait (2026-11-29).
 * An id with no row is simply absent from the map.
 */
export async function getMissions(ids: readonly string[]): Promise<Map<string, RussellMission>> {
  const out = new Map<string, RussellMission>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 200) {
    const slice = unique.slice(i, i + 200);
    const rows = await getDb().all<RussellMissionRow>(
      `SELECT * FROM russell_missions WHERE id IN (${slice.map(() => '?').join(',')})`,
      slice,
    );
    for (const row of rows) out.set(row.id, mapMission(row));
  }
  return out;
}

export async function getMissionByOrchestration(
  orchestrationId: string,
): Promise<RussellMission | null> {
  const rows = await getDb().all<RussellMissionRow>(
    'SELECT * FROM russell_missions WHERE orchestration_id = ? ORDER BY created_at, rowid LIMIT 1',
    [orchestrationId],
  );
  return rows[0] ? mapMission(rows[0]) : null;
}

/**
 * The most recent mission for one idea, whatever state it is in.
 *
 * Ordered by `attempt` rather than by time, because attempt is what decides the
 * next key and a clock is not a sequence. Null is the ordinary answer for an
 * idea nothing has launched yet.
 */
export async function latestMissionForCandidate(
  candidateId: string,
): Promise<RussellMission | null> {
  const rows = await getDb().all<RussellMissionRow>(
    `SELECT * FROM russell_missions WHERE candidate_id = ?
      ORDER BY attempt DESC, rowid DESC LIMIT 1`,
    [candidateId],
  );
  return rows[0] ? mapMission(rows[0]) : null;
}

/**
 * `latestMissionForCandidate` for many ideas at once, keyed by idea, in bounded
 * batches. The same order — attempt, then insertion — so each idea's answer is
 * the row the single read returns. An idea nothing launched is absent.
 */
export async function latestMissionsForCandidates(
  candidateIds: readonly string[],
): Promise<Map<string, RussellMission>> {
  const out = new Map<string, RussellMission>();
  const unique = [...new Set(candidateIds)];
  for (let i = 0; i < unique.length; i += 200) {
    const slice = unique.slice(i, i + 200);
    const rows = await getDb().all<RussellMissionRow>(
      `SELECT * FROM russell_missions WHERE candidate_id IN (${slice.map(() => '?').join(',')})
        ORDER BY attempt DESC, rowid DESC`,
      slice,
    );
    for (const row of rows) {
      if (row.candidate_id !== null && !out.has(row.candidate_id)) out.set(row.candidate_id, mapMission(row));
    }
  }
  return out;
}

/** Every mission one idea has had, oldest attempt first. */
export async function missionsForCandidate(candidateId: string): Promise<RussellMission[]> {
  const rows = await getDb().all<RussellMissionRow>(
    `SELECT * FROM russell_missions WHERE candidate_id = ?
      ORDER BY attempt, rowid`,
    [candidateId],
  );
  return rows.map(mapMission);
}

/**
 * Every mission the named ideas have had, keyed by idea, oldest attempt first.
 *
 * The keyed read a round settlement needs. `listMissions` is a window — the
 * hundred most recently updated rows of a project — so a reader that looked a
 * round's mission up there found nothing once the project held more than a
 * hundred, and an absent row read as "still running" for ever (RES-2). This
 * asks for exactly the ideas in hand, in bounded batches, through
 * `idx_russell_missions_candidate`, so its cost is the rounds asked about
 * rather than the project's history.
 */
export async function missionsForCandidates(
  candidateIds: readonly string[],
): Promise<Map<string, RussellMission[]>> {
  const out = new Map<string, RussellMission[]>();
  const unique = [...new Set(candidateIds)];
  const BATCH = 200;
  for (let i = 0; i < unique.length; i += BATCH) {
    const slice = unique.slice(i, i + BATCH);
    const rows = await getDb().all<RussellMissionRow>(
      `SELECT * FROM russell_missions
        WHERE candidate_id IN (${slice.map(() => '?').join(',')})
        ORDER BY attempt, created_at, id`,
      slice,
    );
    for (const row of rows) {
      const mission = mapMission(row);
      if (!mission.candidateId) continue;
      const list = out.get(mission.candidateId) ?? [];
      list.push(mission);
      out.set(mission.candidateId, list);
    }
  }
  return out;
}

/** How many mission rows one idea has. The runaway guard's only reader. */
export async function countMissionsForCandidate(candidateId: string): Promise<number> {
  const rows = await getDb().all<{ n: number }>(
    'SELECT COUNT(*) AS n FROM russell_missions WHERE candidate_id = ?',
    [candidateId],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function listMissions(input: {
  projectId: string;
  states?: MissionState[];
  limit?: number;
}): Promise<RussellMission[]> {
  const states = input.states ?? [];
  const placeholders = states.map(() => '?').join(',');
  const rows = await getDb().all<RussellMissionRow>(
    `SELECT * FROM russell_missions
      WHERE project_id = ?
      ${states.length ? `AND state IN (${placeholders})` : ''}
      ORDER BY updated_at DESC, rowid DESC
      LIMIT ?`,
    [input.projectId, ...states, Math.min(500, Math.max(1, input.limit ?? 100))],
  );
  return rows.map(mapMission);
}

/** Attach the pipeline rows as they come into existence. */
export async function linkMission(input: {
  missionId: string;
  orchestrationId?: string | null;
  binId?: string | null;
  documentId?: string | null;
  auditId?: string | null;
  /**
   * Which layer this mission's work belongs to.
   *
   * Settable because an `OTHER_LAYER` handoff moves the filed document, and a
   * mission still naming the old layer would report the work under a heading
   * its own audit said was wrong.
   */
  layerId?: string;
}): Promise<boolean> {
  const sets: string[] = [];
  const params: (string | null)[] = [];
  if (input.layerId !== undefined) {
    sets.push('layer_id = ?');
    params.push(input.layerId);
  }
  if (input.orchestrationId !== undefined) {
    sets.push('orchestration_id = ?');
    params.push(input.orchestrationId);
  }
  if (input.binId !== undefined) {
    sets.push('bin_id = ?');
    params.push(input.binId);
  }
  if (input.documentId !== undefined) {
    sets.push('document_id = ?');
    params.push(input.documentId);
  }
  if (input.auditId !== undefined) {
    sets.push('audit_id = ?');
    params.push(input.auditId);
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(nowIso());
  params.push(input.missionId);
  const result = await getDb().run(
    `UPDATE russell_missions SET ${sets.join(', ')} WHERE id = ?`,
    params,
  );
  return result.changes === 1;
}

/**
 * Move a mission, guarded on where the caller believes it is.
 *
 * A mission entering `WAITING` or `NEEDS_HUMAN` must say what for; the CHECK
 * constraint enforces it and this refuses it early with a sentence, because a
 * mission parked on nothing nameable is the state nobody can clear.
 *
 * **A terminal move settles the mission's budget reservation, here.**
 *
 * It used to be settled by `launch()`, one line after the mission was created —
 * so a reservation was `HELD` for the duration of a function call and `SETTLED`
 * for the whole time the mission actually ran. `maxConcurrent` counts live
 * `HELD` rows, which meant it counted nothing a running mission was ever in:
 * a grant of "one at a time" refused only two launches in the same instant, and
 * never two missions running at once. The comment in `reserve` describing the
 * two ceilings was right about what they should mean; the lifecycle underneath
 * it was not.
 *
 * So the reservation now spans exactly the mission's live span, and settling is
 * what *finishing* does. It belongs in this function rather than in the
 * writeback because this is the one place a mission moves — a terminal path
 * added later cannot forget to do it, and `stop()`'s cancellation gets it for
 * free.
 *
 * **Settled, never released.** A cancelled mission consumed one of the grant's
 * missions: it was authorized, it was started, and work was done against it.
 * `SETTLED` keeps it counted cumulatively and frees the concurrency slot, which
 * is exactly the truth. Releasing it would refund the owner's budget on Brain's
 * own initiative, which is a decision about somebody's allowance that Brain does
 * not get to take.
 *
 * Guarded twice over: only the caller whose compare-and-swap won gets here, and
 * `settleReservation` is itself guarded on `state = 'HELD'`, so a redelivery
 * settles nothing a second time.
 */
export async function transitionMission(input: {
  missionId: string;
  from: MissionState;
  to: MissionState;
  waitingOn?: string | null;
  terminalReason?: string | null;
}): Promise<boolean> {
  if ((input.to === 'WAITING' || input.to === 'NEEDS_HUMAN') && !input.waitingOn) {
    throw new Error('A mission that waits must record what it is waiting for.');
  }
  const at = nowIso();
  const terminal = input.to === 'DONE' || input.to === 'FAILED' || input.to === 'CANCELLED';
  const result = await getDb().run(
    `UPDATE russell_missions
        SET state = ?, waiting_on = ?, terminal_reason = ?, updated_at = ?,
            completed_at = CASE WHEN ? = 1 THEN ? ELSE completed_at END
      WHERE id = ? AND state = ?`,
    [
      input.to,
      input.waitingOn ?? null,
      input.terminalReason ?? null,
      at,
      terminal ? 1 : 0,
      at,
      input.missionId,
      input.from,
    ],
  );
  if (result.changes !== 1) return false;
  if (terminal) {
    const mission = await getMission(input.missionId);
    if (mission?.reservationId) await settleReservation(mission.reservationId);
  }
  return true;
}

/**
 * A mission whose work is waiting on a person, read from rows — and so using
 * none of the provider capacity `maxConcurrent` exists to bound.
 *
 * Three shapes, one fact. The mission itself is parked; or its packet stopped
 * for a person and the parking pass has not reached it yet; or its current bin
 * is `NEEDS_HUMAN`, which no dispatch selects, so nothing can be fired for it
 * until a person reopens or regrants it. Production, Cash Mode 1, 2026-10-07:
 * `live=31` against `maxConcurrent=6`, eight holders over a NEEDS_HUMAN packet
 * with the mission still RUNNING and fourteen over a bin parked at
 * NEEDS_HUMAN with its attempts spent and nothing moved since 2026-09-20 —
 * while two eligible deep dives waited forty-two hours for a slot.
 *
 * The hold is lapsed rather than settled or released: the row, the mission,
 * the packet, the bin and any card all stay exactly as written, and the moment
 * the work can run again — a person answers, a bin is reopened, the launch
 * builds a fresh bin — the mission no longer matches and the next tick renews
 * its hold — through `readmitReservation`, so only while a slot is free.
 */
const WAITING_ON_A_PERSON = `(
  m.state = 'NEEDS_HUMAN'
  OR (m.state IN ('PLANNED','LAUNCHING','RUNNING','WAITING') AND (
    EXISTS (SELECT 1 FROM research_orchestrations o
             WHERE o.id = m.orchestration_id AND o.status = 'NEEDS_HUMAN')
    OR EXISTS (SELECT 1 FROM bins b WHERE b.id = m.bin_id AND b.state = 'NEEDS_HUMAN')
  ))
)`;

/** How long a running packet may go unmoved before its hold stops counting (the dive stall is six hours too). */
export const STALLED_HOLD_HOURS = 6;
/**
 * An unchanged packet can still have progressed when its runner enqueued a
 * replacement for an exhausted research item. Count the replacement's creation,
 * not the retry or lease timestamp, to keep that progress bounded by the same cutoff.
 */
const STALLED_PACKET = `(
  m.state IN ('PLANNED','LAUNCHING','RUNNING','WAITING')
  AND EXISTS (SELECT 1 FROM research_orchestrations so WHERE so.id = m.orchestration_id AND so.updated_at < ?)
  AND NOT EXISTS (
    SELECT 1 FROM work_items replacement
     WHERE replacement.orchestration_id = m.orchestration_id
       AND replacement.work_type = 'RESEARCH_FRAGMENT'
       AND replacement.state IN ('QUEUED', 'LEASED')
       AND replacement.created_at >= ?
       AND EXISTS (
         SELECT 1 FROM work_items spent
          WHERE spent.orchestration_id = replacement.orchestration_id
            AND spent.fragment_id = replacement.fragment_id
            AND spent.work_type = replacement.work_type
            AND spent.state IN ('FAILED', 'CANCELLED')
            AND spent.attempt_count >= spent.max_attempts
       )
  )
)`;

/**
 * A live mission whose packet has already ended — COMPLETE, COMPLETE_WITH_GAPS,
 * FAILED or CANCELLED (`TERMINAL_ORCHESTRATION`). Its work is over; only the
 * writeback that moves the mission to its own terminal state is outstanding.
 *
 * Production, 2026-11-17 (Cash Mode 1): 41 missions RUNNING beside 24 packets
 * in flight with a mission, and the research grant at 22–26 live holds against
 * an at-once ceiling of 13 while the $10K goal's nine rounds waited for a
 * slot. A finished packet kept its mission's hold renewed every tick until the
 * writeback reached it, and the writeback window was read oldest-first over
 * every live mission, so the missions whose packets had ended waited behind the
 * ones still running — and a packet that ended stops being updated, so the
 * six-hour stall rule was the only thing that ever let its slot go.
 */
const PACKET_ENDED = `(
  m.state IN ('PLANNED','LAUNCHING','RUNNING','WAITING')
  AND EXISTS (SELECT 1 FROM research_orchestrations eo
               WHERE eo.id = m.orchestration_id
                 AND eo.status IN ('COMPLETE','COMPLETE_WITH_GAPS','FAILED','CANCELLED'))
)`;

/**
 * Keep a live mission's reservation from expiring underneath it.
 *
 * A reservation is `HELD` with a two-hour TTL, and both ceilings ignore an
 * expired hold — `total` counts `SETTLED` or *unexpired* `HELD`. So a mission
 * that ran longer than its TTL would drop out of the cumulative count as well
 * as the concurrent one, quietly refunding the owner's allowance by the passage
 * of time. That is a worse failure than the one it guards against.
 *
 * Expiry is still worth having: a launch that crashed between reserving and
 * creating anything leaves a hold nothing will ever settle. So the reservation
 * is renewed rather than made permanent, and expiry comes to mean what it
 * should — *no tick has tended this in two hours*, which for a thirty-second
 * loop is genuinely abandoned rather than merely slow.
 *
 * **A mission parked at `NEEDS_HUMAN` is not one of the live ones, and
 * renewing it deadlocked a production sprint.** Concurrency is real provider
 * capacity (§24), and a mission waiting on a person is using none of it — but
 * `NEEDS_HUMAN` is not a terminal state, so its reservation is never settled,
 * and this renewed it on every tick so the hold could never age out either.
 * The slot was therefore held for ever by work that was not running.
 *
 * Production measured it exactly: a sprint with `maxConcurrent` of two, three
 * missions — one RUNNING and two parked — and **fifty-two ideas queued behind
 * them that could never launch**, including the two deep dives the portfolio
 * was waiting on. Nothing was broken in any of the fifty-two; there was simply
 * no slot, and there never would be, because the two holding it were waiting
 * for an answer nobody was being asked for.
 *
 * So a parked mission's hold is **expired rather than renewed**: the row stays
 * exactly as written, still `HELD`, still on the audit, and simply stops
 * counting against the ceiling. Expiring rather than only skipping the renewal
 * is what reaches the missions that are *already* parked — waiting out a
 * two-hour TTL that the previous tick just extended would leave a stuck sprint
 * stuck, and rows reach everything while a hook reaches one entrance.
 *
 * Answering the park re-admits the hold through `readmitReservation`, which is guarded on `HELD`
 * and not on expiry, so a mission that goes back to RUNNING is renewed again on
 * the next tick and counts again from then.
 *
 * Returns the reservation ids it renewed, so the tick can report a number
 * rather than a silence.
 */
export async function renewLiveMissionReservations(limit: number): Promise<string[]> {
  /*
   * Parked first, so a freed slot is available to the same tick's launch step.
   * One guarded statement: it only ever moves an unexpired hold backwards, so
   * running it twice changes nothing the first run did not already do.
   */
  await getDb().run(
    `UPDATE russell_budget_reservations
        SET expires_at = ?
      WHERE state = 'HELD'
        AND expires_at > ?
        AND id IN (
          SELECT m.reservation_id FROM russell_missions m
           WHERE m.reservation_id IS NOT NULL AND ${WAITING_ON_A_PERSON}
        )`,
    [nowIso(), nowIso()],
  );
  /*
   * A packet nothing has moved in STALLED_HOLD_HOURS is not using a slot
   * either, and its hold lapses the same way: the row stays HELD, its work
   * stays queued, and the moment the packet moves again the renewal below
   * readmits it under the ceiling. Production, 2026-11-04: thirteen pricing
   * questions on one-off openings held all thirteen slots for 13–21 hours with
   * no pass, renewed every tick, while four eligible goal dives waited.
   */
  /*
   * A mission whose packet has ended holds nothing either: its slot is given
   * back now rather than after the writeback, which may be ticks away. The hold
   * stays HELD (lapsed) and the writeback settles it as it always has, so the
   * mission's spend is still counted in full and nothing is rewritten.
   */
  await getDb().run(
    `UPDATE russell_budget_reservations
        SET expires_at = ?
      WHERE state = 'HELD'
        AND expires_at > ?
        AND id IN (
          SELECT m.reservation_id FROM russell_missions m
           WHERE m.reservation_id IS NOT NULL AND ${PACKET_ENDED}
        )`,
    [nowIso(), nowIso()],
  );
  const stalledBefore = new Date(Date.now() - STALLED_HOLD_HOURS * 3_600_000).toISOString();
  await getDb().run(
    `UPDATE russell_budget_reservations
        SET expires_at = ?
      WHERE state = 'HELD'
        AND expires_at > ?
        AND id IN (
          SELECT m.reservation_id FROM russell_missions m
           WHERE m.reservation_id IS NOT NULL AND ${STALLED_PACKET}
        )`,
    [nowIso(), nowIso(), stalledBefore, stalledBefore],
  );

  const rows = await getDb().all<{ reservation_id: string; expires_at: string }>(
    `SELECT m.reservation_id AS reservation_id, r.expires_at AS expires_at
       FROM russell_missions m
       JOIN russell_budget_reservations r ON r.id = m.reservation_id
      WHERE m.state IN ('PLANNED','LAUNCHING','RUNNING','WAITING')
        AND m.reservation_id IS NOT NULL
        AND r.state = 'HELD'
        AND NOT ${WAITING_ON_A_PERSON}
        AND NOT ${PACKET_ENDED}
        AND NOT ${STALLED_PACKET}
      ORDER BY r.expires_at
      LIMIT ?`,
    [stalledBefore, stalledBefore, Math.max(1, limit)],
  );
  const renewed: string[] = [];
  const now = nowIso();
  for (const row of rows) {
    /*
     * An unexpired hold is already counted, so renewing it changes nothing
     * about the ceiling. A lapsed one is a slot given back — a mission that
     * waited on a person and is running again — and taking it back is an
     * admission that has to meet `maxConcurrent` like any launch.
     */
    const ok =
      row.expires_at > now
        ? await renewReservation(row.reservation_id)
        : await readmitReservation(row.reservation_id);
    if (ok) renewed.push(row.reservation_id);
  }
  return renewed;
}

/** How long a claimed writeback may go unfinished before the mission is closed without it. */
export const STRANDED_WRITEBACK_MINUTES = 30;

/**
 * Close a mission whose writeback was claimed and never finished.
 *
 * `claimWriteback` is once-only, so a writeback that threw (or a process that
 * died) after claiming it left the mission live for ever: no later tick may
 * write it back, and `missionsAwaitingWriteback` selects `writeback_at IS
 * NULL`. Its packet has ended, so the mission is moved to the terminal state
 * its packet's outcome names, through `transitionMission` (which settles the
 * hold), with the reason recorded on the row. Nothing is deleted and no effect
 * the writeback was to perform is repeated or invented.
 */
export async function closeStrandedWritebacks(limit: number, now = new Date()): Promise<string[]> {
  const before = new Date(now.getTime() - STRANDED_WRITEBACK_MINUTES * 60_000).toISOString();
  const rows = await getDb().all<{ id: string; state: string; status: string; writeback_at: string }>(
    `SELECT m.id AS id, m.state AS state, o.status AS status, m.writeback_at AS writeback_at
       FROM russell_missions m
       JOIN research_orchestrations o ON o.id = m.orchestration_id
      WHERE m.writeback_at IS NOT NULL AND m.writeback_at < ?
        AND m.state IN ('PLANNED','LAUNCHING','RUNNING','WAITING')
        AND o.status IN ('COMPLETE','COMPLETE_WITH_GAPS','FAILED','CANCELLED')
      ORDER BY m.writeback_at, m.rowid
      LIMIT ?`,
    [before, Math.max(1, limit)],
  );
  const closed: string[] = [];
  for (const row of rows) {
    const done = row.status === 'COMPLETE' || row.status === 'COMPLETE_WITH_GAPS';
    const moved = await transitionMission({
      missionId: row.id,
      from: row.state as MissionState,
      to: done ? 'DONE' : 'FAILED',
      terminalReason:
        `Its packet ended ${row.status} and its writeback, claimed at ${row.writeback_at}, never finished, ` +
        'so the mission is closed here and its research slot released. The packet, its fragments and ' +
        'its claims keep every row.',
    });
    if (moved) closed.push(row.id);
  }
  return closed;
}

/**
 * Take the right to perform this mission's completion writeback.
 *
 * One guarded update, and it is the whole of exactly-once. Whoever swaps
 * `writeback_at` from NULL does the promotion, the project summary, the
 * conversation annotation, the re-ranking, the briefing fact and the decision
 * about what comes next. Everyone else — a replay, a duplicated callback, a
 * second observer, a restart mid-way — gets `false` and does nothing.
 *
 * It is a swap rather than a `SELECT` then an `UPDATE` for the reason this
 * codebase has needed four times now: a read leaves a window, and a window is
 * where the duplicate lives.
 */
export async function claimWriteback(missionId: string): Promise<boolean> {
  const result = await getDb().run(
    `UPDATE russell_missions SET writeback_at = ?, updated_at = ?
      WHERE id = ? AND writeback_at IS NULL`,
    [nowIso(), nowIso(), missionId],
  );
  return result.changes === 1;
}

export async function setNextMission(input: {
  missionId: string;
  nextMissionId: string;
}): Promise<boolean> {
  const result = await getDb().run(
    `UPDATE russell_missions SET next_mission_id = ?, updated_at = ?
      WHERE id = ? AND next_mission_id IS NULL`,
    [input.nextMissionId, nowIso(), input.missionId],
  );
  return result.changes === 1;
}

// ---------------------------------------------------------------------------
// Knowledge
// ---------------------------------------------------------------------------

function mapKnowledge(row: RussellKnowledgeRow): RussellKnowledge {
  return {
    id: row.id,
    projectId: row.project_id,
    layerId: row.layer_id,
    visibility: row.visibility as RussellVisibility,
    kind: row.kind as KnowledgeKind,
    statement: row.statement,
    detail: row.detail,
    provenance: parseJson<Record<string, unknown>>(row.provenance, {}),
    authorType: row.author_type as KnowledgeAuthor,
    confidence: row.confidence as KnowledgeConfidence,
    asOf: row.as_of,
    lastConfirmedAt: row.last_confirmed_at,
    supersedesId: row.supersedes_id,
    supersededById: row.superseded_by_id,
    missionId: row.mission_id,
    conversationId: row.conversation_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function recordKnowledge(input: {
  projectId: string;
  layerId?: string | null;
  visibility: RussellVisibility;
  kind: KnowledgeKind;
  statement: string;
  detail?: string | null;
  provenance: Record<string, unknown>;
  authorType: KnowledgeAuthor;
  confidence: KnowledgeConfidence;
  asOf?: string | null;
  missionId?: string | null;
  conversationId?: string | null;
  supersedesId?: string | null;
}): Promise<RussellKnowledge> {
  const id = newId('rkn');
  const at = nowIso();
  await getDb().run(
    `INSERT INTO russell_knowledge
       (id, project_id, layer_id, visibility, kind, statement, detail, provenance,
        author_type, confidence, as_of, last_confirmed_at, supersedes_id, superseded_by_id,
        mission_id, conversation_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    [
      id,
      input.projectId,
      input.layerId ?? null,
      input.visibility,
      input.kind,
      input.statement,
      input.detail ?? null,
      toJson(input.provenance),
      input.authorType,
      input.confidence,
      input.asOf ?? null,
      at,
      input.supersedesId ?? null,
      input.missionId ?? null,
      input.conversationId ?? null,
      at,
      at,
    ],
  );
  // Supersession points both ways, and the old row is never deleted: current
  // belief moves, the record of what was believed does not.
  if (input.supersedesId) {
    await getDb().run(
      'UPDATE russell_knowledge SET superseded_by_id = ?, updated_at = ? WHERE id = ?',
      [id, at, input.supersedesId],
    );
  }
  const rows = await getDb().all<RussellKnowledgeRow>(
    'SELECT * FROM russell_knowledge WHERE id = ?',
    [id],
  );
  return mapKnowledge(rows[0]!);
}

/** What the project currently believes: everything not superseded. */
export async function listCurrentKnowledge(input: {
  projectId: string;
  kinds?: KnowledgeKind[];
  includePrivate?: boolean;
  limit?: number;
}): Promise<RussellKnowledge[]> {
  const kinds = input.kinds ?? [];
  const placeholders = kinds.map(() => '?').join(',');
  const rows = await getDb().all<RussellKnowledgeRow>(
    `SELECT * FROM russell_knowledge
      WHERE project_id = ? AND superseded_by_id IS NULL
      ${kinds.length ? `AND kind IN (${placeholders})` : ''}
      ${input.includePrivate ? '' : `AND visibility = 'SHARED'`}
      ORDER BY updated_at DESC, rowid DESC
      LIMIT ?`,
    [input.projectId, ...kinds, Math.min(1000, Math.max(1, input.limit ?? 200))],
  );
  return rows.map(mapKnowledge);
}

export async function getKnowledge(id: string): Promise<RussellKnowledge | null> {
  const rows = await getDb().all<RussellKnowledgeRow>(
    'SELECT * FROM russell_knowledge WHERE id = ?',
    [id],
  );
  return rows[0] ? mapKnowledge(rows[0]) : null;
}

/** Everything one mission promoted, oldest first. Superseded rows included. */
export async function knowledgeForMission(missionId: string): Promise<RussellKnowledge[]> {
  const rows = await getDb().all<RussellKnowledgeRow>(
    'SELECT * FROM russell_knowledge WHERE mission_id = ? ORDER BY created_at, rowid',
    [missionId],
  );
  return rows.map(mapKnowledge);
}

/**
 * Re-point a knowledge row at the layer and the evidence it was always about.
 *
 * Deliberately narrow: the layer and the provenance, and nothing else. Both are
 * *derived* from the mission's own links at the moment the row was written, so
 * a mission whose links were stale produced a row filed under the wrong heading
 * citing the wrong verdict — about the right conclusion, from the right claims.
 *
 * The statement, the confidence, the author, the kind, the visibility and the
 * supersession chain are untouched, and this is not a way to edit what the
 * project believes. Recording a superseding row instead would assert a change
 * of belief that never happened; the record of *this* correction is the
 * append-only `RUSSELL_LINKS_RECONCILED` event its caller writes.
 */
export async function reanchorKnowledge(input: {
  knowledgeId: string;
  layerId?: string | null;
  provenance?: Record<string, unknown>;
}): Promise<boolean> {
  const sets: string[] = [];
  const params: (string | null)[] = [];
  if (input.layerId !== undefined) {
    sets.push('layer_id = ?');
    params.push(input.layerId);
  }
  if (input.provenance !== undefined) {
    sets.push('provenance = ?');
    params.push(toJson(input.provenance));
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(nowIso());
  params.push(input.knowledgeId);
  const result = await getDb().run(
    `UPDATE russell_knowledge SET ${sets.join(', ')} WHERE id = ?`,
    params,
  );
  return result.changes === 1;
}

// ---------------------------------------------------------------------------
// Needs You
// ---------------------------------------------------------------------------

function mapRequest(row: RussellHumanRequestRow): RussellHumanRequest {
  return {
    id: row.id,
    projectId: row.project_id,
    visibility: row.visibility as RussellVisibility,
    missionId: row.mission_id,
    candidateId: row.candidate_id,
    conversationId: row.conversation_id,
    authorityNeeded: row.authority_needed,
    whyNotRussell: row.why_not_russell,
    recommendation: row.recommendation,
    choices: parseJson<HumanRequestChoice[]>(row.choices, []),
    urgency: row.urgency as HumanRequestUrgency,
    state: row.state as HumanRequestState,
    answeredByUserId: row.answered_by_user_id,
    answeredChoice: row.answered_choice,
    answeredReason: row.answered_reason,
    answeredAt: row.answered_at,
    resumeKey: row.resume_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Ask a person for something Russell genuinely may not decide.
 *
 * Every choice must carry its consequence, and every choice must have a guarded
 * server transition behind it. An option somebody can press where nothing
 * happens is worse than no option: it looks like the system is waiting for
 * them when it is really stuck.
 *
 * `resume_key` is unique, so raising the same boundary twice — from a retry, a
 * second observer, or a restart — produces one request rather than a queue of
 * identical cards.
 */
export async function askHuman(input: {
  projectId: string;
  visibility?: RussellVisibility;
  missionId?: string | null;
  candidateId?: string | null;
  conversationId?: string | null;
  authorityNeeded: string;
  whyNotRussell: string;
  recommendation?: string | null;
  choices: HumanRequestChoice[];
  urgency?: HumanRequestUrgency;
  resumeKey: string;
}): Promise<{ request: RussellHumanRequest; created: boolean }> {
  if (input.choices.length === 0) {
    throw new Error('A human request must offer at least one choice with a stated consequence.');
  }
  for (const choice of input.choices) {
    if (!choice.key || !choice.label || !choice.consequence) {
      throw new Error('Every choice must carry a key, a label and its consequence.');
    }
  }
  const id = newId('rhr');
  const at = nowIso();
  await getDb().run(
    `INSERT INTO russell_human_requests
       (id, project_id, visibility, mission_id, candidate_id, conversation_id,
        authority_needed, why_not_russell, recommendation, choices, urgency, state,
        answered_by_user_id, answered_choice, answered_reason, answered_at, resume_key,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', NULL, NULL, NULL, NULL, ?, ?, ?)
     ON CONFLICT (resume_key) DO NOTHING`,
    [
      id,
      input.projectId,
      input.visibility ?? 'SHARED',
      input.missionId ?? null,
      input.candidateId ?? null,
      input.conversationId ?? null,
      input.authorityNeeded,
      input.whyNotRussell,
      input.recommendation ?? null,
      toJson(input.choices),
      input.urgency ?? 'WHENEVER',
      input.resumeKey,
      at,
      at,
    ],
  );
  const rows = await getDb().all<RussellHumanRequestRow>(
    'SELECT * FROM russell_human_requests WHERE resume_key = ?',
    [input.resumeKey],
  );
  if (!rows[0]) throw new Error('The request disappeared immediately after being written.');
  return { request: mapRequest(rows[0]), created: rows[0].id === id };
}

export async function getHumanRequest(id: string): Promise<RussellHumanRequest | null> {
  const rows = await getDb().all<RussellHumanRequestRow>(
    'SELECT * FROM russell_human_requests WHERE id = ?',
    [id],
  );
  return rows[0] ? mapRequest(rows[0]) : null;
}

export async function listOpenRequests(projectId: string): Promise<RussellHumanRequest[]> {
  const rows = await getDb().all<RussellHumanRequestRow>(
    `SELECT * FROM russell_human_requests
      WHERE project_id = ? AND state = 'OPEN'
      ORDER BY CASE urgency WHEN 'URGENT' THEN 0 WHEN 'BLOCKING' THEN 1 ELSE 2 END,
               created_at, rowid`,
    [projectId],
  );
  return rows.map(mapRequest);
}

/**
 * The one open request about a mission, if there is one.
 *
 * `askHuman`'s `resume_key` is derived from the mission and its packet, so at
 * most one exists per park; the ordering makes the read deterministic anyway.
 */
export async function openRequestFor(missionId: string): Promise<RussellHumanRequest | null> {
  const rows = await getDb().all<RussellHumanRequestRow>(
    `SELECT * FROM russell_human_requests
      WHERE mission_id = ? AND state = 'OPEN'
      ORDER BY created_at, rowid`,
    [missionId],
  );
  return rows[0] ? mapRequest(rows[0]) : null;
}

/**
 * `openRequestFor` for many missions at once, keyed by mission, in bounded
 * batches, in the same order, so each mission's answer is the one the single
 * read returns.
 */
export async function openRequestsFor(missionIds: readonly string[]): Promise<Map<string, RussellHumanRequest>> {
  const out = new Map<string, RussellHumanRequest>();
  const unique = [...new Set(missionIds)];
  for (let i = 0; i < unique.length; i += 200) {
    const slice = unique.slice(i, i + 200);
    const rows = await getDb().all<RussellHumanRequestRow>(
      `SELECT * FROM russell_human_requests
        WHERE mission_id IN (${slice.map(() => '?').join(',')}) AND state = 'OPEN'
        ORDER BY created_at, rowid`,
      slice,
    );
    for (const row of rows) {
      if (row.mission_id !== null && !out.has(row.mission_id)) out.set(row.mission_id, mapRequest(row));
    }
  }
  return out;
}

export interface AnswerOutcome {
  ok: boolean;
  request: RussellHumanRequest | null;
  reason: string;
  /** True when the request was already answered — a reload or a double submit. */
  alreadyAnswered: boolean;
}

/**
 * Record a person's answer, once.
 *
 * The choice is validated against the choices the request actually offered, so
 * a caller cannot answer with something that was never on the card. The update
 * is guarded on `state = 'OPEN'`, so a double submit or a reload finds it
 * already answered and is told so rather than being shown a success for a
 * change that did not happen.
 *
 * Answering does not itself resume the work. It records the authority; the
 * resume is a separate guarded transition keyed on `resume_key`, which is what
 * makes the pair replay-safe.
 */
export async function answerHumanRequest(input: {
  requestId: string;
  actorUserId: string;
  choice: string;
  reason?: string | null;
}): Promise<AnswerOutcome> {
  const request = await getHumanRequest(input.requestId);
  if (!request) return { ok: false, request: null, reason: 'no such request', alreadyAnswered: false };
  if (request.state !== 'OPEN') {
    return {
      ok: false,
      request,
      reason: `the request is already ${request.state.toLowerCase()}`,
      alreadyAnswered: true,
    };
  }
  if (!request.choices.some((choice) => choice.key === input.choice)) {
    return { ok: false, request, reason: 'that is not one of the offered choices', alreadyAnswered: false };
  }
  const at = nowIso();
  const result = await getDb().run(
    `UPDATE russell_human_requests
        SET state = 'ANSWERED', answered_by_user_id = ?, answered_choice = ?,
            answered_reason = ?, answered_at = ?, updated_at = ?
      WHERE id = ? AND state = 'OPEN'`,
    [input.actorUserId, input.choice, input.reason ?? null, at, at, input.requestId],
  );
  if (result.changes !== 1) {
    return {
      ok: false,
      request: await getHumanRequest(input.requestId),
      reason: 'somebody answered it first',
      alreadyAnswered: true,
    };
  }
  return { ok: true, request: await getHumanRequest(input.requestId), reason: 'answered', alreadyAnswered: false };
}

/**
 * Put a request back in front of a person, with the answers that can still act.
 *
 * The module's own comment said an answer nothing could carry out was "left
 * OPEN rather than marked resumed", and that was **not what the code did**. It
 * was left `ANSWERED` — and `listOpenRequests` selects `state = 'OPEN'`, so the
 * card vanished from Needs You the moment the person clicked, and nothing ever
 * happened. A decision that disappears when you answer it is the same defect as
 * a decision nothing carries out, wearing better clothes.
 *
 * That was unreachable in practice until a second refusal became real: a
 * `RECORD_GAPS` answered on a packet holding no fragments. A request written
 * before the offer was narrowed still carries the wider choice set on its row,
 * and `answerHumanRequest` validates against exactly that row.
 *
 * So the answer is undone and the card comes back **narrowed** to the choices
 * that can act, which is itself the explanation: the option that would have
 * done nothing is no longer there. The refusal goes into `recommendation` —
 * "what it recommends" — because saying which remaining answer finishes this,
 * and why the other one did not, is precisely that.
 *
 * Guarded on `ANSWERED`, so two observers of the same failure reopen it once.
 * Nothing here can reopen a `RESUMED` request: an answer that was carried out
 * stays carried out.
 */
/**
 * Take back a question that was never a question.
 *
 * `WITHDRAWN` has been in the schema since 027 with nothing to write it. This
 * is what it is for: a request opened against a packet that turned out to hold
 * no evidence offered exactly one answer, and a request whose only answer is
 * the one Brain would take anyway is not a decision to put in front of a
 * person. Withdrawing says so on the row rather than deleting it, so "I was
 * asked this and then I was not" stays readable.
 *
 * Guarded on `OPEN`: a request somebody has already answered is theirs, and
 * this must never reach back through a decision that was made.
 */
export async function withdrawRequest(input: {
  requestId: string;
  reason: string;
}): Promise<boolean> {
  const result = await getDb().run(
    `UPDATE russell_human_requests
        SET state = 'WITHDRAWN', why_not_russell = ?, updated_at = ?
      WHERE id = ? AND state = 'OPEN'`,
    [input.reason.slice(0, 1_000), nowIso(), input.requestId],
  );
  return result.changes === 1;
}

export async function reopenRequest(input: {
  requestId: string;
  choices: HumanRequestChoice[];
  recommendation: string;
  /**
   * The card's own words, when the caller has re-derived them.
   *
   * Optional so a caller with nothing better to say leaves what is there. When
   * it is supplied it moves *with* the choices, because a card that offers one
   * thing and explains another is the defect `stopWords` exists to prevent —
   * and a reopen is exactly the moment the shape has changed underneath the
   * words that were written for it.
   */
  authorityNeeded?: string;
  whyNotRussell?: string;
}): Promise<boolean> {
  const result = await getDb().run(
    `UPDATE russell_human_requests
        SET state = 'OPEN', answered_by_user_id = NULL, answered_choice = NULL,
            answered_at = NULL, choices = ?, recommendation = ?,
            authority_needed = COALESCE(?, authority_needed),
            why_not_russell = COALESCE(?, why_not_russell),
            updated_at = ?
      WHERE id = ? AND state = 'ANSWERED'`,
    [
      toJson(input.choices),
      input.recommendation,
      input.authorityNeeded ?? null,
      input.whyNotRussell ?? null,
      nowIso(),
      input.requestId,
    ],
  );
  return result.changes === 1;
}

/**
 * Correct what an open request offers, when the packet's shape has moved.
 *
 * Guarded on `OPEN`, and it changes only the offer — never the state, never an
 * answer, never who gave one. Deliberately separate from `reopenRequest`, which
 * undoes an answer.
 *
 * It exists because a request is written once and the packet keeps changing.
 * `rhr_acbf51e190924d99b5a3` was opened on 2026-09-09 offering "record what
 * could not be settled" and "stop this work" for a packet whose plan had been
 * refused before research began — and the sweep skips a mission already parked,
 * so the answer that would have fitted could never have reached the card that
 * needed it. That is the same half-fix mutation 26 had to correct: a repair
 * that cannot reach the row that motivated it is half a repair.
 */
export async function reofferRequest(input: {
  requestId: string;
  choices: HumanRequestChoice[];
  authorityNeeded: string;
  whyNotRussell: string;
}): Promise<boolean> {
  if (input.choices.length === 0) return false;
  const result = await getDb().run(
    `UPDATE russell_human_requests
        SET choices = ?, authority_needed = ?, why_not_russell = ?, updated_at = ?
      WHERE id = ? AND state = 'OPEN'`,
    [
      toJson(input.choices),
      input.authorityNeeded,
      input.whyNotRussell,
      nowIso(),
      input.requestId,
    ],
  );
  return result.changes === 1;
}

/**
 * Ask a withdrawn question again, because the stop it was about came back.
 *
 * A park's request is keyed on its mission and packet, so the same stop asked
 * twice is one row. Brain withdraws that row when it repairs the cause of the
 * stop itself (a synthesis it could not file); if the packet then stops for a
 * person again, the insert finds the withdrawn row and the mission would sit at
 * NEEDS_HUMAN with nothing in Needs You. This reopens it with the words and
 * choices of the new stop. Guarded on `WITHDRAWN`, so an answered request is
 * never reached and two parks reopen it once.
 */
export async function reopenWithdrawnRequest(input: {
  requestId: string;
  choices: HumanRequestChoice[];
  authorityNeeded: string;
  whyNotRussell: string;
}): Promise<boolean> {
  if (input.choices.length === 0) return false;
  const result = await getDb().run(
    `UPDATE russell_human_requests
        SET state = 'OPEN', choices = ?, authority_needed = ?, why_not_russell = ?, updated_at = ?
      WHERE id = ? AND state = 'WITHDRAWN'`,
    [toJson(input.choices), input.authorityNeeded, input.whyNotRussell, nowIso(), input.requestId],
  );
  return result.changes === 1;
}

/**
 * Mark an answered request as having been acted on.
 *
 * Guarded on `ANSWERED`, so the resume runs once however many observers notice
 * the answer. This is the transition whose absence Step 10 called stuck: the
 * request is not finished when a person clicks, it is finished when the work
 * they authorized has actually moved.
 */
export async function markResumed(requestId: string): Promise<boolean> {
  const result = await getDb().run(
    `UPDATE russell_human_requests SET state = 'RESUMED', updated_at = ?
      WHERE id = ? AND state = 'ANSWERED'`,
    [nowIso(), requestId],
  );
  return result.changes === 1;
}

/** Answered requests whose work has not yet been resumed. The loop reads this. */
export async function listAnsweredRequests(limit = 50): Promise<RussellHumanRequest[]> {
  const rows = await getDb().all<RussellHumanRequestRow>(
    `SELECT * FROM russell_human_requests WHERE state = 'ANSWERED'
      ORDER BY answered_at, rowid LIMIT ?`,
    [Math.min(500, Math.max(1, limit))],
  );
  return rows.map(mapRequest);
}
