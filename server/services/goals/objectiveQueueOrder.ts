import { getDb } from '../../db/database.ts';
import { BRAIN_REVISION } from '../../env.ts';
import { OBJECTIVE_REFRESH_MS } from './objectivePlan.ts';

/** The raw planner order before eligibility, read once for the objective-only evaluation. */
export async function readObjectiveQueueOrder(now: Date) {
  const orderLimit = 100;
  const revision = BRAIN_REVISION?.slice(0, 12) ?? null;
  const keyWindow = Math.floor(now.getTime() / OBJECTIVE_REFRESH_MS);
  const windowPattern = `%:${keyWindow}`;
  const keyPattern = revision && /^[a-f0-9]{12}$/.test(revision) ? `${windowPattern}:${revision}` : null;
  // Match the planner's active predicate and order. No plan details, claimed
  // evidence, or live input computation are needed for this capped sample.
  const rawOrder = await getDb().all<{ id: string; last_at: string | null; has_current_window: boolean | number; has_current_revision_window: boolean | number | null }>(
    `WITH candidates AS (
       SELECT w.id, (SELECT MAX(r.created_at) FROM goal_objective_readings r WHERE r.workstream_id = w.id) AS last_at
         FROM workstreams w
        WHERE w.target_metric IS NULL AND w.archived_at IS NULL AND w.cancelled_at IS NULL AND w.paused_at IS NULL
          AND TRIM(w.intent) <> ''
     ), ordered AS (
       SELECT id, last_at FROM candidates ORDER BY COALESCE(last_at, ''), id LIMIT ?
     )
     SELECT o.*, EXISTS (
       SELECT 1 FROM goal_objective_readings r
        WHERE r.workstream_id = o.id AND (r.reading_key LIKE ? OR r.reading_key LIKE ? OR r.reading_key LIKE ?)
     ) AS has_current_window, CASE WHEN CAST(? AS TEXT) IS NULL THEN NULL ELSE EXISTS (
       SELECT 1 FROM goal_objective_readings r
        WHERE r.workstream_id = o.id AND (r.reading_key LIKE ? OR r.reading_key LIKE ?)
     ) END AS has_current_revision_window FROM ordered o
     ORDER BY COALESCE(o.last_at, ''), o.id`,
    [orderLimit + 1, windowPattern, `${windowPattern}:%`, `${windowPattern}~%`, keyPattern, keyPattern, keyPattern && `${keyPattern}~%`],
  ).catch((error: unknown) => ({ error: String((error as Error)?.message ?? error).slice(0, 160) }));

  return (goalId: string, createdAt: string | undefined) => {
    if ('error' in rawOrder) return { goal: goalId, error: rawOrder.error };
    const sampled = rawOrder.find((row) => row.id === goalId);
    const lastAt = (sampled ? sampled.last_at : createdAt) ?? '';
    const ahead = rawOrder.filter((row) => row.id !== goalId && ((row.last_at ?? '').localeCompare(lastAt) < 0 ||
      ((row.last_at ?? '') === lastAt && row.id.localeCompare(goalId) < 0)));
    const sampledAhead = ahead.slice(0, orderLimit);
    const priorReadAhead = sampledAhead.filter((row) => row.last_at !== null);
    // Without this revision/window stamp, no input digest can match the
    // current key. A matching stamp leaves the digest and retry checks open.
    const staleRevisionWindow = keyPattern ? priorReadAhead.filter((row) => !row.has_current_revision_window) : null;
    return {
      goal: goalId, sampledAt: now.toISOString(), basis: 'RAW_ORDER_BEFORE_CURRENT_KEY_CHECK',
      neverReadAhead: sampledAhead.length - priorReadAhead.length, priorReadAhead: priorReadAhead.length,
      more: ahead.length > orderLimit, cap: orderLimit,
      oldestPriorReadAt: priorReadAhead.at(0)?.last_at ?? null, newestPriorReadAt: priorReadAhead.at(-1)?.last_at ?? null,
      keyWindow, revision, priorReadWithoutCurrentRevisionWindow: staleRevisionWindow?.length ?? null,
      priorReadWithWindowButWithoutServingRevision: staleRevisionWindow?.filter((row) => row.has_current_window).length ?? null,
    };
  };
}
