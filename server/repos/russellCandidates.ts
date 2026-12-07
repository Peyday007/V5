/**
 * Candidates — Russell's own judgment, stored as state rather than as prose.
 *
 * The reason this table exists at all is that a decision which lives only in a
 * generated sentence cannot be ranked against another decision, cannot be
 * overridden, cannot survive a restart, and cannot be disagreed with a week
 * later. Russell has to be able to say "this should not be built yet, and here
 * is why" and have that outlive the conversation it was said in.
 *
 * Two mechanisms carry most of the weight.
 *
 * **Dedupe is cheap first, then careful.** `claimFingerprint` is a guarded
 * insert on a deterministic key, so two identical asks — including two that
 * arrive at the same moment — resolve to one canonical candidate without any
 * semantic comparison at all. Only what survives that is worth comparing by
 * meaning, and a semantic merge is a *pointer*, never a delete.
 *
 * **A merge is reversible.** `splitCandidate` restores both identities and
 * leaves the merge and the correction on the record. A model's similarity score
 * is a judgement, and a judgement that can permanently erase a valid idea is a
 * judgement with no appeal.
 */
import { createHash } from 'node:crypto';
import { getDb } from '../db/database.ts';
import { newId, nowIso, parseJson, toJson } from './util.ts';
import type {
  CandidatePriority,
  CandidateState,
  RussellCandidate,
  RussellCandidateMergeRow,
  RussellCandidateRow,
  RussellVisibility,
} from '../domain/types.ts';

function mapCandidate(row: RussellCandidateRow): RussellCandidate {
  return {
    id: row.id,
    projectId: row.project_id,
    visibility: row.visibility as RussellVisibility,
    conversationId: row.conversation_id,
    sourceMessageId: row.source_message_id,
    title: row.title,
    statement: row.statement,
    fingerprint: row.fingerprint,
    state: row.state as CandidateState,
    canonicalCandidateId: row.canonical_candidate_id,
    priority: row.priority as CandidatePriority | null,
    ordinal: row.ordinal,
    confidence: row.confidence,
    reason: row.reason,
    judgment: parseJson<Record<string, unknown>>(row.judgment, {}),
    supporting: parseJson<string[]>(row.supporting, []),
    contradicting: parseJson<string[]>(row.contradicting, []),
    overrideUserId: row.override_user_id,
    overrideReason: row.override_reason,
    overrideAt: row.override_at,
    supersededDecision: row.superseded_decision,
    followOnOfMissionId: row.follow_on_of_mission_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The deterministic duplicate key.
 *
 * Lower-cased, punctuation-stripped, whitespace-collapsed, and sorted-word — so
 * "charge the buyer a fee" and "a fee charged the buyer" collide, and neither
 * needs a model to notice. Cheap keys first is not an optimisation; it is what
 * keeps the expensive comparison rare enough to be affordable.
 */
export function fingerprintOf(statement: string): string {
  const words = statement
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .sort();
  const key = words.join(' ');
  /*
   * Postgres refuses a btree entry over 2704 bytes, and this key is indexed.
   * Production, 2026-11-03: a constructed round's question carrying the
   * operating rule, the goal's exclusions and the arrangement's parts sorted
   * to 2,776 bytes and the round could not be opened. A key that long keeps its
   * first part readable and ends in a digest of the whole, so two identical
   * statements still collide and two different ones still do not.
   */
  if (key.length <= FINGERPRINT_MAX) return key;
  return `${key.slice(0, FINGERPRINT_MAX - 66)} #${createHash('sha256').update(key).digest('hex')}`;
}

/** The longest fingerprint stored whole: well under Postgres's btree limit with the project id beside it. */
export const FINGERPRINT_MAX = 2000;

export async function createCandidate(input: {
  title: string;
  statement: string;
  projectId?: string | null;
  visibility?: RussellVisibility;
  conversationId?: string | null;
  sourceMessageId?: string | null;
  /**
   * The mission this idea follows on from, when Brain created it from a
   * finished one. Never supplied by a caller from outside the loop.
   */
  followOnOfMissionId?: string | null;
}): Promise<RussellCandidate> {
  const id = newId('rcn');
  const at = nowIso();
  await getDb().run(
    `INSERT INTO russell_candidates
       (id, project_id, visibility, conversation_id, source_message_id, title, statement,
        fingerprint, state, canonical_candidate_id, priority, ordinal, confidence, reason,
        judgment, supporting, contradicting, override_user_id, override_reason, override_at,
        superseded_decision, follow_on_of_mission_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CAPTURED', NULL, NULL, NULL, NULL, NULL,
             '{}', '[]', '[]', NULL, NULL, NULL, NULL, ?, ?, ?)`,
    [
      id,
      input.projectId ?? null,
      input.visibility ?? 'PRIVATE',
      input.conversationId ?? null,
      input.sourceMessageId ?? null,
      input.title,
      input.statement,
      fingerprintOf(input.statement),
      input.followOnOfMissionId ?? null,
      at,
      at,
    ],
  );
  const created = await getCandidate(id);
  if (!created) throw new Error('The candidate disappeared immediately after being written.');
  return created;
}

export async function getCandidate(id: string): Promise<RussellCandidate | null> {
  const rows = await getDb().all<RussellCandidateRow>(
    'SELECT * FROM russell_candidates WHERE id = ?',
    [id],
  );
  return rows[0] ? mapCandidate(rows[0]) : null;
}

/** Many ideas by id, keyed, in bounded batches — `getCandidate` for each. An id with no row is absent. */
export async function getCandidates(ids: readonly string[]): Promise<Map<string, RussellCandidate>> {
  const out = new Map<string, RussellCandidate>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 200) {
    const slice = unique.slice(i, i + 200);
    const rows = await getDb().all<RussellCandidateRow>(
      `SELECT * FROM russell_candidates WHERE id IN (${slice.map(() => '?').join(',')})`,
      slice,
    );
    for (const row of rows) out.set(row.id, mapCandidate(row));
  }
  return out;
}

export type CandidateRejectionInputs = Pick<RussellCandidate, 'state' | 'overrideUserId' | 'overrideAt' | 'updatedAt' | 'judgment'>;

/** Read the decision fields for historical rejection classification without loading full candidate payloads. */
export async function candidateRejectionInputs(ids: readonly string[]): Promise<Map<string, CandidateRejectionInputs>> {
  const out = new Map<string, CandidateRejectionInputs>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 200) {
    const slice = unique.slice(i, i + 200);
    const rows = await getDb().all<Pick<RussellCandidateRow, 'id' | 'state' | 'override_user_id' | 'override_at' | 'updated_at' | 'judgment'>>(
      `SELECT id, state, override_user_id, override_at, updated_at, judgment
         FROM russell_candidates WHERE id IN (${slice.map(() => '?').join(',')})`,
      slice,
    );
    for (const row of rows) {
      out.set(row.id, {
        state: row.state as CandidateState,
        overrideUserId: row.override_user_id,
        overrideAt: row.override_at,
        updatedAt: row.updated_at,
        judgment: parseJson<Record<string, unknown>>(row.judgment, {}),
      });
    }
  }
  return out;
}

/** The state of each named idea, keyed. An id with no row is simply absent. */
export async function candidateStates(
  ids: readonly string[],
): Promise<Map<string, RussellCandidate['state']>> {
  const out = new Map<string, RussellCandidate['state']>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 200) {
    const slice = unique.slice(i, i + 200);
    const rows = await getDb().all<{ id: string; state: string }>(
      `SELECT id, state FROM russell_candidates WHERE id IN (${slice.map(() => '?').join(',')})`,
      slice,
    );
    for (const row of rows) out.set(row.id, row.state as RussellCandidate['state']);
  }
  return out;
}

/**
 * An existing candidate with this exact meaning, in this exact scope.
 *
 * Scope is part of the query rather than a filter afterwards. Comparing across
 * scopes would let a private candidate be discovered through a duplicate match
 * in a project the asker cannot see — a leak through timing and wording rather
 * than through content, which is still a leak.
 */
export async function findByFingerprint(input: {
  projectId: string | null;
  fingerprint: string;
  visibility: RussellVisibility;
}): Promise<RussellCandidate | null> {
  /*
   * `rowid`, not `id`, as the tiebreak.
   *
   * Two candidates written in the same millisecond have equal `created_at`, and
   * ids are random — so ordering by `(created_at, id)` picks an arbitrary
   * winner, and a test caught what that costs: the row that genuinely arrived
   * first can sort second, decline to merge into a row it believes is later,
   * and leave two canonical candidates for one idea.
   *
   * `rowid` is insertion order and the dialect layer rewrites it to `seq` on
   * Postgres, so this is the same question on both backends: **which row was
   * actually written first.** Every caller asks it, every caller gets the same
   * answer, and exactly one of them is that row.
   */
  const rows = await getDb().all<RussellCandidateRow>(
    input.projectId === null
      ? `SELECT * FROM russell_candidates
          WHERE project_id IS NULL AND fingerprint = ? AND visibility = ?
            AND state <> 'MERGED'
          ORDER BY created_at, rowid LIMIT 1`
      : `SELECT * FROM russell_candidates
          WHERE project_id = ? AND fingerprint = ? AND visibility = ?
            AND state <> 'MERGED'
          ORDER BY created_at, rowid LIMIT 1`,
    input.projectId === null
      ? [input.fingerprint, input.visibility]
      : [input.projectId, input.fingerprint, input.visibility],
  );
  return rows[0] ? mapCandidate(rows[0]) : null;
}

export async function listCandidates(input: {
  projectId: string;
  states?: CandidateState[];
  limit?: number;
}): Promise<RussellCandidate[]> {
  const states = input.states ?? [];
  const placeholders = states.map(() => '?').join(',');
  const rows = await getDb().all<RussellCandidateRow>(
    `SELECT * FROM russell_candidates
      WHERE project_id = ?
      ${states.length ? `AND state IN (${placeholders})` : ''}
      ORDER BY
        CASE priority
          WHEN 'MUST_DO' THEN 0 WHEN 'BIG_MOVE' THEN 1 WHEN 'WORTH_DOING' THEN 2
          WHEN 'EXPLORE' THEN 3 WHEN 'PARKED' THEN 4 ELSE 5 END,
        COALESCE(ordinal, 999),
        updated_at DESC
      LIMIT ?`,
    [input.projectId, ...states, Math.min(500, Math.max(1, input.limit ?? 100))],
  );
  return rows.map(mapCandidate);
}

/**
 * Record what Russell decided, and why.
 *
 * `reason` is not optional and is not generated wording: it is the sentence a
 * person reads when they ask why something is ranked where it is, and a
 * decision that cannot answer that question is not one Russell is entitled to
 * make. `judgment` holds the structured inputs so the ranking can be
 * re-derived rather than merely re-asserted after the model changes.
 */
export async function recordJudgment(input: {
  candidateId: string;
  state: CandidateState;
  priority: CandidatePriority;
  ordinal?: number | null;
  confidence?: number | null;
  reason: string;
  judgment?: Record<string, unknown>;
  supporting?: string[];
  contradicting?: string[];
}): Promise<boolean> {
  const result = await getDb().run(
    `UPDATE russell_candidates
        SET state = ?, priority = ?, ordinal = ?, confidence = ?, reason = ?,
            judgment = ?, mission_spec_ready = ?, supporting = ?, contradicting = ?, updated_at = ?
      WHERE id = ? AND state <> 'MERGED'`,
    [
      input.state,
      input.priority,
      input.ordinal ?? null,
      input.confidence ?? null,
      input.reason,
      toJson(input.judgment ?? {}),
      missionSpecReady(input.judgment ?? {}),
      toJson(input.supporting ?? []),
      toJson(input.contradicting ?? []),
      nowIso(),
      input.candidateId,
    ],
  );
  return result.changes === 1;
}

/**
 * A person disagrees.
 *
 * The override supersedes Russell's decision; it does not erase it. The
 * previous priority and reason are kept in `superseded_decision`, so "Russell
 * thought this was premature and I overruled it" stays readable — which is the
 * only way anyone can later tell whether Russell was right.
 *
 * An override changes a recommendation. It cannot bypass project access,
 * privacy, budget, audit independence or an external-effect prohibition, and
 * none of those are reachable from here.
 */
export async function overrideJudgment(input: {
  candidateId: string;
  actorUserId: string;
  priority: CandidatePriority;
  state: CandidateState;
  reason: string;
}): Promise<boolean> {
  const current = await getCandidate(input.candidateId);
  if (!current) return false;
  const superseded = toJson({
    priority: current.priority,
    state: current.state,
    reason: current.reason,
    at: current.updatedAt,
  });
  const result = await getDb().run(
    `UPDATE russell_candidates
        SET priority = ?, state = ?, override_user_id = ?, override_reason = ?,
            override_at = ?, superseded_decision = ?, updated_at = ?
      WHERE id = ? AND state <> 'MERGED'`,
    [
      input.priority,
      input.state,
      input.actorUserId,
      input.reason,
      nowIso(),
      superseded,
      nowIso(),
      input.candidateId,
    ],
  );
  return result.changes === 1;
}

/**
 * Give a queued idea the specification it needs to be launchable, and nothing else.
 *
 * **A person's override was half a transition, and the correction is recorded
 * rather than quietly applied.** `IdeaDecision` says in its own comment that "a
 * person moving an idea up is saying to do it, so it goes into the queue
 * Russell launches from" — and it did go into that queue, and nothing there
 * could ever launch it. `judgeCandidate` stores the compiled specification
 * under `missionSpec` only for a verdict that could launch one, and under
 * `proposedMission` otherwise; `nextLaunchable` reads `missionSpec` alone. So
 * an idea Brain parked for want of a standing authority, which a person then
 * promoted to Must do, sat `QUEUED` for ever with a specification one key away
 * from the reader that needed it. Driving the journey on a phone is what found
 * it: the override landed, the row said `MUST_DO`, and no mission ever started.
 *
 * That is §24's sentence at a new altitude — *a state that says waiting which
 * nobody can resolve is not waiting, it is stuck* — except the person had
 * already done the resolving.
 *
 * The guard is the whole safety argument, and it is deliberately narrow.
 * `planning.ts` withholds the key so that "writing one onto a PARKED or EXPLORE
 * candidate would make a park launchable the moment somebody changed its state
 * by hand". This writes it only where the state is *already* `QUEUED` and only
 * where `override_user_id` names the person who put it there — so the
 * authorization is a recorded human decision rather than a state somebody
 * changed. It cannot promote a park, it cannot move a priority, and it refuses
 * to overwrite a specification that already exists.
 *
 * Nothing downstream is relaxed: `launch` still calls `checkAuthority`, the
 * approval envelope still judges the plan, and the evidence gate is untouched.
 * `proposedMission` is kept beside the new key, because §5 — what the compiler
 * proposed is the provenance of what is about to run.
 */
export async function attachMissionSpec(input: {
  candidateId: string;
  spec: Record<string, unknown>;
}): Promise<boolean> {
  const current = await getCandidate(input.candidateId);
  if (!current) return false;
  if (current.judgment['missionSpec'] !== undefined) return false;
  const judgment = {
    ...current.judgment,
    missionSpec: input.spec,
    specifiedAfterOverride: true,
  };
  const result = await getDb().run(
    `UPDATE russell_candidates
        SET judgment = ?, mission_spec_ready = 1, updated_at = ?
      WHERE id = ? AND state = 'QUEUED' AND override_user_id IS NOT NULL`,
    [toJson(judgment), nowIso(), input.candidateId],
  );
  return result.changes === 1;
}

/**
 * Ideas a person queued that Brain has not specified, derived rather than hooked.
 *
 * Read from rows instead of from the moment the override happens, for the
 * reason this repository has had to rediscover four times: a hook fixes one
 * entrance, and the rows reach every entrance plus the ones already stranded.
 * An override recorded before this existed is picked up by the next tick.
 */
export async function overriddenWithoutSpec(limit: number): Promise<{ id: string }[]> {
  return getDb().all<{ id: string }>(
    `SELECT id FROM russell_candidates
      WHERE state = 'QUEUED'
        AND override_user_id IS NOT NULL
        AND project_id IS NOT NULL
        AND COALESCE(mission_spec_ready, CASE WHEN judgment LIKE '%"missionSpec"%' THEN 1 ELSE 0 END) = 0
      ORDER BY updated_at, id
      LIMIT ?`,
    [Math.max(1, limit)],
  );
}

/**
 * Fold one candidate into another.
 *
 * Guarded on the loser not already being merged, so two concurrent dedupe
 * passes cannot chain a candidate through two canonicals and leave a cycle. The
 * merge row records how it was decided — fingerprint, semantic or a person —
 * because "these were judged the same by a similarity score" and "a person said
 * so" are different facts with different reversibility.
 */
export async function mergeCandidate(input: {
  candidateId: string;
  canonicalId: string;
  method: 'FINGERPRINT' | 'SEMANTIC' | 'USER';
  confidence?: number | null;
  reason: string;
  actorUserId?: string | null;
}): Promise<boolean> {
  if (input.candidateId === input.canonicalId) return false;
  const at = nowIso();
  const result = await getDb().run(
    `UPDATE russell_candidates
        SET state = 'MERGED', canonical_candidate_id = ?, updated_at = ?
      WHERE id = ? AND state <> 'MERGED'`,
    [input.canonicalId, at, input.candidateId],
  );
  if (result.changes !== 1) return false;
  await getDb().run(
    `INSERT INTO russell_candidate_merges
       (id, candidate_id, canonical_id, action, method, confidence, reason, actor_user_id, created_at)
     VALUES (?, ?, ?, 'MERGE', ?, ?, ?, ?, ?)`,
    [
      newId('rcm'),
      input.candidateId,
      input.canonicalId,
      input.method,
      input.confidence ?? null,
      input.reason,
      input.actorUserId ?? null,
      at,
    ],
  );
  return true;
}

/**
 * Undo a mistaken merge.
 *
 * The candidate returns to `CAPTURED` with its canonical link cleared, and the
 * split is appended beside the merge that caused it. Neither history is lost,
 * so the record reads "these were merged, then a person said they were not" —
 * which is what makes a wrong merge a correctable event rather than a silent
 * loss.
 */
export async function splitCandidate(input: {
  candidateId: string;
  reason: string;
  actorUserId?: string | null;
}): Promise<boolean> {
  const current = await getCandidate(input.candidateId);
  if (!current || current.state !== 'MERGED' || !current.canonicalCandidateId) return false;
  const at = nowIso();
  const result = await getDb().run(
    `UPDATE russell_candidates
        SET state = 'CAPTURED', canonical_candidate_id = NULL, updated_at = ?
      WHERE id = ? AND state = 'MERGED'`,
    [at, input.candidateId],
  );
  if (result.changes !== 1) return false;
  await getDb().run(
    `INSERT INTO russell_candidate_merges
       (id, candidate_id, canonical_id, action, method, confidence, reason, actor_user_id, created_at)
     VALUES (?, ?, ?, 'SPLIT', 'USER', NULL, ?, ?, ?)`,
    [
      newId('rcm'),
      input.candidateId,
      current.canonicalCandidateId,
      input.reason,
      input.actorUserId ?? null,
      at,
    ],
  );
  return true;
}

export async function listMergeHistory(candidateId: string): Promise<RussellCandidateMergeRow[]> {
  return getDb().all<RussellCandidateMergeRow>(
    `SELECT * FROM russell_candidate_merges
      WHERE candidate_id = ? OR canonical_id = ?
      ORDER BY created_at, rowid`,
    [candidateId, candidateId],
  );
}

/**
 * Move a candidate between states, guarded on where it is now.
 *
 * A compare-and-swap on the state the caller believes it read, so a parked
 * candidate resumed by two paths at once resumes once. Returning `false` is an
 * ordinary outcome, not an error: it means somebody else moved it first.
 */
export async function transitionCandidate(input: {
  candidateId: string;
  from: CandidateState;
  to: CandidateState;
}): Promise<boolean> {
  const result = await getDb().run(
    'UPDATE russell_candidates SET state = ?, updated_at = ? WHERE id = ? AND state = ?',
    [input.to, nowIso(), input.candidateId, input.from],
  );
  return result.changes === 1;
}

/**
 * Whether a judgment carries a compiled mission specification — the one fact the launch window asks of it, stored
 * beside it so the window never reads the judgment to ask (§129). The same test `nextLaunchable` applied as SQL.
 */
export function missionSpecReady(judgment: Record<string, unknown>): 0 | 1 {
  return judgment['missionSpec'] !== undefined ? 1 : 0;
}

/**
 * Derive the column for queued rows written before it existed, a bounded batch at a time, so no migration rewrites
 * the table at boot. Each row is read and written by primary key; a row a writer changed in between is simply
 * written again by its own writer. Returns how many rows were derived.
 */
export async function deriveMissionSpecReady(limit = 1000): Promise<number> {
  /*
   * One bounded statement rather than a read and a write per row. Production 2026-12-02: at 200 rows a Russell tick
   * and ticks of ~18 min under load, the 6,768 rows written before the column existed would have taken about ten
   * hours, the launch window reading their judgments all the while. The `IS NULL` guard in the outer statement keeps
   * it from overwriting a value a writer set in between.
   */
  const result = await getDb().run(
    `UPDATE russell_candidates
        SET mission_spec_ready = CASE WHEN judgment LIKE '%"missionSpec"%' THEN 1 ELSE 0 END
      WHERE mission_spec_ready IS NULL
        AND id IN (SELECT id FROM russell_candidates WHERE state = 'QUEUED' AND mission_spec_ready IS NULL LIMIT ?)`,
    [Math.max(1, limit)],
  );
  return result.changes;
}
