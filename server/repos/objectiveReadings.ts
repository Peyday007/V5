/**
 * Objective-plan readings (migration 148): one row per reading of a goal with
 * no cash target. Written by `services/goals/objectivePlan.ts` only. The insert
 * is keyed on (goal, reading_key), so a restart or a second process reading
 * the same goal on the same inputs in the same window writes nothing new.
 */
import { getDb } from '../db/database.ts';
import type { GoalObjectiveReadingRow } from '../domain/types.ts';
import { newId, parseJson, toJson } from './util.ts';

export type ObjectiveVerdict = 'PLAN_READY' | 'NEEDS_EVIDENCE' | 'NOT_SUPPORTED' | 'DEGRADED';

export interface ObjectiveReadingRecord {
  id: string;
  goalId: string;
  readingKey: string;
  inputsDigest: string;
  verdict: ObjectiveVerdict;
  chosenStrategy: string | null;
  interpretation: Record<string, unknown>;
  strategies: unknown[];
  critique: unknown[];
  decision: Record<string, unknown>;
  calls: Record<string, unknown>;
  error: string | null;
  createdAt: string;
}

function mapReading(row: GoalObjectiveReadingRow): ObjectiveReadingRecord {
  return {
    id: row.id,
    goalId: row.workstream_id,
    readingKey: row.reading_key,
    inputsDigest: row.inputs_digest,
    verdict: row.verdict as ObjectiveVerdict,
    chosenStrategy: row.chosen_strategy,
    interpretation: parseJson<Record<string, unknown>>(row.interpretation, {}),
    strategies: parseJson<unknown[]>(row.strategies, []),
    critique: parseJson<unknown[]>(row.critique, []),
    decision: parseJson<Record<string, unknown>>(row.decision, {}),
    calls: parseJson<Record<string, unknown>>(row.calls, {}),
    error: row.error,
    createdAt: row.created_at,
  };
}

/** Insert once per (goal, key). Returns the stored row, and whether this call wrote it. */
export async function insertObjectiveReading(input: Omit<ObjectiveReadingRecord, 'id'>): Promise<{ reading: ObjectiveReadingRecord; created: boolean }> {
  const id = newId('gor');
  const result = await getDb().run(
    `INSERT INTO goal_objective_readings
       (id, workstream_id, reading_key, inputs_digest, verdict, chosen_strategy, interpretation, strategies, critique, decision, calls, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [
      id,
      input.goalId,
      input.readingKey,
      input.inputsDigest,
      input.verdict,
      input.chosenStrategy,
      toJson(input.interpretation),
      toJson(input.strategies),
      toJson(input.critique),
      toJson(input.decision),
      toJson(input.calls),
      input.error,
      input.createdAt,
    ],
  );
  const row = await getDb().get<GoalObjectiveReadingRow>(
    'SELECT * FROM goal_objective_readings WHERE workstream_id = ? AND reading_key = ?',
    [input.goalId, input.readingKey],
  );
  if (!row) throw new Error('The objective reading was written and could not be read back.');
  return { reading: mapReading(row), created: result.changes > 0 && row.id === id };
}

export async function getObjectiveReadingByKey(goalId: string, readingKey: string): Promise<ObjectiveReadingRecord | null> {
  const row = await getDb().get<GoalObjectiveReadingRow>(
    'SELECT * FROM goal_objective_readings WHERE workstream_id = ? AND reading_key = ?',
    [goalId, readingKey],
  );
  return row ? mapReading(row) : null;
}

/** Read one stored objective artifact in the authorized goal's project. */
export async function getProjectObjectiveReading(projectId: string, goalId: string, readingId: string): Promise<ObjectiveReadingRecord | null> {
  const row = await getDb().get<GoalObjectiveReadingRow>(
    `SELECT r.* FROM goal_objective_readings r JOIN workstreams w ON w.id = r.workstream_id
      WHERE w.project_id = ? AND r.workstream_id = ? AND r.id = ?`,
    [projectId, goalId, readingId],
  );
  return row ? mapReading(row) : null;
}

/**
 * The reading that answers a key: the newest of the key's own row and its re-reads (`<key>~<n>`), and how many there
 * are. A DEGRADED reading is a failure to read, never a plan, so `planObjective` reads its key again under the next
 * `~<n>` rather than holding it for the refresh window; the count is that `n`.
 */
export async function objectiveReadingsForKey(goalId: string, readingKey: string): Promise<{ latest: ObjectiveReadingRecord | null; count: number }> {
  const rows = await getDb().all<GoalObjectiveReadingRow>(
    `SELECT * FROM goal_objective_readings
      WHERE workstream_id = ? AND (reading_key = ? OR reading_key LIKE ?)
      ORDER BY created_at DESC, LENGTH(reading_key) DESC, reading_key DESC`,
    [goalId, readingKey, `${readingKey}~%`],
  );
  return { latest: rows[0] ? mapReading(rows[0]) : null, count: rows.length };
}

export async function latestObjectiveReading(goalId: string): Promise<ObjectiveReadingRecord | null> {
  const row = await getDb().get<GoalObjectiveReadingRow>(
    'SELECT * FROM goal_objective_readings WHERE workstream_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
    [goalId],
  );
  return row ? mapReading(row) : null;
}

export type ObjectiveTurnReading = Pick<ObjectiveReadingRecord, 'inputsDigest' | 'verdict' | 'strategies' | 'decision' | 'createdAt'>;

/** At most one latest reading per already bounded list of workstreams. */
export async function latestObjectiveTurnReadings(goalIds: readonly string[]): Promise<Map<string, ObjectiveTurnReading>> {
  if (goalIds.length === 0) return new Map();
  const rows = await getDb().all<Pick<GoalObjectiveReadingRow, 'workstream_id' | 'inputs_digest' | 'verdict' | 'strategies' | 'decision' | 'created_at'>>(
    `SELECT r.workstream_id, r.inputs_digest, r.verdict, r.strategies, r.decision, r.created_at
       FROM workstreams w JOIN goal_objective_readings r ON r.id = (
         SELECT previous.id FROM goal_objective_readings previous WHERE previous.workstream_id = w.id
          ORDER BY previous.created_at DESC, previous.id DESC LIMIT 1
       )
      WHERE w.id IN (${goalIds.map(() => '?').join(',')})`,
    [...goalIds],
  );
  return new Map(rows.map((row) => [row.workstream_id, {
    inputsDigest: row.inputs_digest, verdict: row.verdict as ObjectiveVerdict,
    strategies: parseJson<unknown[]>(row.strategies, []), decision: parseJson<Record<string, unknown>>(row.decision, {}),
    createdAt: row.created_at,
  }]));
}
