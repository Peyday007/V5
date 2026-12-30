const throwCategories = new Set([
  'credentials', 'task routing', 'broken GPU', 'provider availability', 'database', 'unclassified',
]);

export function standingCompletionSummary(value: unknown): unknown {
  const obj = (v: unknown): Record<string, unknown> | null =>
    v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
  const trace = obj(value);
  if (!trace || !integer(trace.total) || !Array.isArray(trace.calls) ||
      trace.calls.length < 1 || trace.calls.length > 12 || trace.total < trace.calls.length) return undefined;
  const calls: Record<string, unknown>[] = [];
  let lastOrdinal = 0;
  for (const raw of trace.calls) {
    const call = obj(raw);
    if (!call || (call.phase !== 'standing source discovery' && call.phase !== 'standing claims extraction') ||
        (call.askAttempt !== 1 && call.askAttempt !== 2) || !integer(call.itemCallOrdinal) ||
        call.itemCallOrdinal <= lastOrdinal || (call.result !== 'empty' && call.result !== 'nonempty' &&
        call.result !== 'thrown')) return undefined;
    lastOrdinal = call.itemCallOrdinal;
    const safe: Record<string, unknown> = {
      phase: call.phase, askAttempt: call.askAttempt, result: call.result, itemCallOrdinal: lastOrdinal,
    };
    const meta = obj(call.metadata);
    if (meta && integer(meta.maxTokens) && meta.maxTokens > 0) {
      const metadata: Record<string, unknown> = { maxTokens: meta.maxTokens };
      if (meta.finishReason === 'stop' || meta.finishReason === 'length' || meta.finishReason === 'content_filter' ||
          meta.finishReason === 'tool_calls' || meta.finishReason === 'function_call') metadata.finishReason = meta.finishReason;
      if (integer(meta.completionTokens) && meta.completionTokens >= 0) metadata.completionTokens = meta.completionTokens;
      if (meta.wireResponseFormat === 'plain' || meta.wireResponseFormat === 'json_object') {
        metadata.wireResponseFormat = meta.wireResponseFormat;
      }
      safe.metadata = metadata;
    }
    const failure = call.result === 'thrown' ? obj(call.failure) : null;
    if (failure && typeof failure.category === 'string' && throwCategories.has(failure.category)) {
      const bounded: Record<string, unknown> = { category: failure.category };
      if (integer(failure.httpStatus) && failure.httpStatus >= 400 && failure.httpStatus <= 599) {
        bounded.httpStatus = failure.httpStatus;
      }
      safe.failure = bounded;
    }
    calls.push(safe);
  }
  return { total: trace.total, calls };
}

/** Exact packet producer events only; output never includes raw measures or reasons. */
export const STANDING_PRODUCER_METADATA_SQL = `
SELECT e.id, e.at, e.work_item_id, e.measures, COUNT(*) OVER () AS total
  FROM bin_events e JOIN work_items w ON w.id=e.work_item_id AND w.project_id=e.project_id
 WHERE e.bin_id=? AND e.project_id=? AND w.orchestration_id=?
   AND e.event_type='FREE_LANE_ITEM' AND w.work_type='RESEARCH_FRAGMENT'
 ORDER BY e.at DESC, e.id DESC LIMIT ?`;
const routeReasons = new Set(['NO_INDEPENDENT_ROUTE','PREFERRED_CHECKER_ROUTE_HELD','PREFERRED_CHECKER_UNFIT','ALTERNATE_PRODUCER_UNFIT','ALTERNATE_HELD_OR_COOLING','ALTERNATE_PROVIDER_FAILURE_MEMORY','PREFERRED_COOLING','PREFERRED_PROVIDER_FAILURE_MEMORY','PREFERRED_PREVIOUS_ITEM_FAILURE','PREFERRED_NO_ITEM_FAILURE','ALTERNATE_PREVIOUS_ITEM_FAILURE','PREFERRED_PREVIOUS_LINEAGE_EMPTY','ALTERNATE_PREVIOUS_LINEAGE_EMPTY']);
// PostgreSQL work_leases.lease_generation is int4; validate before binding malformed metadata.
const validLeaseGeneration = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2_147_483_647;
type StandingProducerRoute = {
  preferred: string; alternate: string | null; selected: string; reason: string; leaseGeneration: number;
};
export type StandingProducerMetadata = { route: StandingProducerRoute; completion?: unknown };
export function standingProducerMetadata(value: unknown): StandingProducerMetadata | undefined {
  const obj = (v: unknown): Record<string, unknown> | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  let parsed: unknown = value;
  if (typeof parsed === 'string') { try { parsed=JSON.parse(parsed); } catch { return undefined; } }
  const measures=obj(parsed);
  if (!measures) return undefined;
  const observed=obj(measures.standingProducerRoute);
  let route: StandingProducerRoute | undefined;
  const label=(v: unknown): v is string=>typeof v==='string' && /^[A-Za-z0-9._:/-]{1,96}$/.test(v) && !v.includes('://');
  if (observed && label(observed.preferred) && label(observed.selected) && (observed.alternate === null || label(observed.alternate)) && typeof observed.reason === 'string' && routeReasons.has(observed.reason) && validLeaseGeneration(observed.leaseGeneration)) {
    route={preferred:observed.preferred,alternate:observed.alternate,selected:observed.selected,reason:observed.reason,leaseGeneration:observed.leaseGeneration};
  }
  const completion=standingCompletionSummary(measures.standingCompletion);
  // A reported generation identifies the ledger key to check, not proof the lease exists.
  // The caller must bind it to the exact packet/item generation before publishing metadata.
  return route ? {route,...(completion ? {completion}: {})} : undefined;
}

/** Project only fixed release classes for the exact standing packet. Never return raw detail. */
export const STANDING_PRODUCER_LEASES_SQL = `
SELECT l.work_item_id, l.attempt_number, l.lease_generation, l.claimed_at,
       l.last_heartbeat_at, l.heartbeat_count, l.expires_at, l.ended_at, l.outcome,
       CASE WHEN l.outcome = 'RELEASED' THEN
         CASE
           WHEN SUBSTR(l.detail, 1, LENGTH('free lane: model call failed')) = 'free lane: model call failed' THEN 'MODEL_CALL_FAILED'
           WHEN SUBSTR(l.detail, 1, LENGTH('free lane: no JSON ')) = 'free lane: no JSON ' OR SUBSTR(l.detail, 1, LENGTH('free lane: the model returned no usable JSON')) = 'free lane: the model returned no usable JSON' THEN 'NO_JSON'
           WHEN SUBSTR(l.detail, 1, LENGTH('free lane: no readable source among ')) = 'free lane: no readable source among ' THEN 'NO_READABLE_SOURCE'
           WHEN SUBSTR(l.detail, 1, LENGTH('free lane: the answer did not survive Brain')) = 'free lane: the answer did not survive Brain' THEN 'ANSWER_REFUSED'
           ELSE 'UNCLASSIFIED'
         END
       END AS release_category,
       COUNT(*) OVER () AS total
  FROM work_leases l JOIN work_items w ON w.id=l.work_item_id AND w.project_id=l.project_id
 WHERE l.project_id=? AND w.orchestration_id=? AND w.work_type='RESEARCH_FRAGMENT'
 ORDER BY l.claimed_at DESC, l.work_item_id DESC, l.lease_generation DESC LIMIT ?`;

/** One bounded, parameterized lookup independently of the latest-64 history window. */
export function standingProducerLeaseWitnessQuery(
  pairs: readonly {workItemId: string; generation: number}[], projectId: string, orchestrationId: string,
): {sql: string; params: (number | string)[]} | null {
  if (!pairs.length) return null;
  if (pairs.length > 64) throw new Error('Producer metadata lease witness limit exceeded');
  if (pairs.some(p => !p.workItemId || !validLeaseGeneration(p.generation))) {
    throw new Error('Invalid producer metadata lease key');
  }
  return {
    sql: `SELECT DISTINCT l.work_item_id, l.lease_generation
      FROM work_leases l JOIN work_items w ON w.id=l.work_item_id AND w.project_id=l.project_id
      WHERE l.project_id=? AND w.orchestration_id=? AND w.work_type='RESEARCH_FRAGMENT'
        AND (${pairs.map(() => '(l.work_item_id=? AND l.lease_generation=?)').join(' OR ')})`,
    params: [projectId, orchestrationId, ...pairs.flatMap(p => [p.workItemId, p.generation])],
  };
}

export function standingProducerLeaseKey(workItemId: string, generation: number): string {
  return JSON.stringify([workItemId, generation]);
}
