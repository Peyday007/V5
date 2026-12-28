/**
 * Where each answer on an evidence card came from.
 *
 * One row per field, replaced rather than accumulated: two live answers to "who
 * pays" is a card that argues with itself. What accumulates is the *history*,
 * which is `cash_events` — a fact being corrected is an event, and the row here
 * is only ever what the card says now.
 *
 * `kind` is the load-bearing column. EVIDENCE resolves to a research claim and
 * therefore to a source URL, a publisher and a date. RECOMMENDATION is Brain's
 * own proposal and carries what it rests on, what it assumed and what would
 * change it. PERSON is somebody's decision, and nothing re-proposes over one.
 */
import { inReadScope, scopedRead } from './readScope.ts';
import { getDb } from '../db/database.ts';
import { newId, nowIso } from './util.ts';
import type { CashCardFact, CashCardFactRow } from '../domain/types.ts';

function mapFact(row: CashCardFactRow): CashCardFact {
  return {
    id: row.id,
    projectId: row.project_id,
    opportunityId: row.opportunity_id,
    field: row.field,
    kind: row.kind as CashCardFact['kind'],
    value: row.value,
    claimId: row.claim_id,
    needId: row.need_id,
    basis: row.basis,
    assumptions: row.assumptions,
    uncertainty: row.uncertainty,
    decidedBy: row.decided_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface NewCardFact {
  projectId: string;
  opportunityId: string;
  field: string;
  kind: CashCardFact['kind'];
  value: string;
  claimId?: string | null;
  needId?: string | null;
  basis?: string | null;
  assumptions?: string | null;
  uncertainty?: string | null;
  decidedBy: string;
}

/**
 * Record what a card field now says and where it came from.
 *
 * `ON CONFLICT ... DO UPDATE` rather than insert-or-ignore, because the second
 * writer is usually a *correction*: a person overriding a recommendation, or
 * research answering something Brain had proposed. What it must never do is let
 * a weaker answer overwrite a stronger one silently, so the caller decides
 * whether to write at all and `mayReplace` below is the rule it asks.
 */
export async function recordCardFact(input: NewCardFact): Promise<CashCardFact> {
  const at = nowIso();
  await getDb().run(
    `INSERT INTO cash_card_facts
       (id, project_id, opportunity_id, field, kind, value, claim_id, need_id,
        basis, assumptions, uncertainty, decided_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (opportunity_id, field) DO UPDATE SET
       kind = excluded.kind,
       value = excluded.value,
       claim_id = excluded.claim_id,
       need_id = excluded.need_id,
       basis = excluded.basis,
       assumptions = excluded.assumptions,
       uncertainty = excluded.uncertainty,
       decided_by = excluded.decided_by,
       updated_at = excluded.updated_at`,
    [
      newId('ccf'),
      input.projectId,
      input.opportunityId,
      input.field,
      input.kind,
      input.value,
      input.claimId ?? null,
      input.needId ?? null,
      input.basis ?? null,
      input.assumptions ?? null,
      input.uncertainty ?? null,
      input.decidedBy,
      at,
      at,
    ],
  );
  const found = await cardFact(input.opportunityId, input.field);
  if (!found) throw new Error('The card fact disappeared immediately after being written.');
  return found;
}

/**
 * Record a gated claim as a field's evidence, only where `mayReplace` permits it,
 * decided in the statement that writes.
 *
 * `recordCardFact` is an unconditional upsert, and its callers check
 * `mayReplace` first by reading the row. Two ticks reading one empty field and
 * both writing would let the second replace the first's evidence with different
 * evidence — which `mayReplace` forbids. So the authority order is the upsert's
 * own `WHERE`: an EVIDENCE answer lands on an empty field or over a
 * RECOMMENDATION, and never over EVIDENCE or a PERSON.
 *
 * Returns true when the field now holds this claim, which is also the answer
 * after a replay of the same write.
 */
export async function recordEvidenceFact(input: {
  projectId: string;
  opportunityId: string;
  field: string;
  value: string;
  claimId: string;
}): Promise<boolean> {
  const at = nowIso();
  await getDb().run(
    `INSERT INTO cash_card_facts
       (id, project_id, opportunity_id, field, kind, value, claim_id, need_id,
        basis, assumptions, uncertainty, decided_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'EVIDENCE', ?, ?, NULL, NULL, NULL, NULL, 'BRAIN', ?, ?)
     ON CONFLICT (opportunity_id, field) DO UPDATE SET
       kind = excluded.kind,
       value = excluded.value,
       claim_id = excluded.claim_id,
       need_id = NULL,
       basis = NULL,
       assumptions = NULL,
       uncertainty = NULL,
       decided_by = excluded.decided_by,
       updated_at = excluded.updated_at
     WHERE cash_card_facts.kind = 'RECOMMENDATION'`,
    [newId('ccf'), input.projectId, input.opportunityId, input.field, input.value, input.claimId, at, at],
  );
  const found = await cardFact(input.opportunityId, input.field);
  return found?.kind === 'EVIDENCE' && found.claimId === input.claimId;
}

/**
 * Record Brain's proposal for a field, only where the field is empty.
 *
 * `mayReplace` says a recommendation replaces nothing — not a person's
 * answer, not evidence, not an earlier recommendation — so the whole of that
 * rule is `ON CONFLICT DO NOTHING`. Returns true only when this call wrote it.
 */
export async function recordRecommendationFact(input: {
  projectId: string;
  opportunityId: string;
  field: string;
  value: string;
  basis: string;
  assumptions: string;
  uncertainty: string;
}): Promise<boolean> {
  const at = nowIso();
  const result = await getDb().run(
    `INSERT INTO cash_card_facts
       (id, project_id, opportunity_id, field, kind, value, claim_id, need_id,
        basis, assumptions, uncertainty, decided_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'RECOMMENDATION', ?, NULL, NULL, ?, ?, ?, 'BRAIN', ?, ?)
     ON CONFLICT (opportunity_id, field) DO NOTHING`,
    [
      newId('ccf'),
      input.projectId,
      input.opportunityId,
      input.field,
      input.value,
      input.basis,
      input.assumptions,
      input.uncertainty,
      at,
      at,
    ],
  );
  return result.changes > 0;
}

export async function cardFact(
  opportunityId: string,
  field: string,
): Promise<CashCardFact | null> {
  const rows = await getDb().all<CashCardFactRow>(
    'SELECT * FROM cash_card_facts WHERE opportunity_id = ? AND field = ?',
    [opportunityId, field],
  );
  return rows[0] ? mapFact(rows[0]) : null;
}

/**
 * Every fact on one card, keyed by field, in one read. For a caller that would
 * otherwise ask `cardFact` once per field: in production that was 360 198
 * single-field reads in under ten hours, one per field per opportunity per tick.
 */
export async function cardFactMap(opportunityId: string, projectId?: string): Promise<(field: string) => CashCardFact | null> {
  const byField = new Map((await cardFactList(opportunityId, projectId)).map((fact) => [fact.field, fact]));
  return (field) => byField.get(field) ?? null;
}

/** Every fact on one card, through the same scoped read as `cardFactMap`. */
export async function cardFactList(opportunityId: string, projectId?: string): Promise<CashCardFact[]> {
  return projectId && inReadScope()
    ? (await scopedRead(`cardFacts:${projectId}`, () => cardFactsForProject(projectId))).filter((fact) => fact.opportunityId === opportunityId)
    : await cardFactsFor(opportunityId);
}

/** `cardFactsFor` for many openings, one statement per 200 ids; each list in the same order (by field). */
export async function cardFactsForMany(opportunityIds: readonly string[], projectId?: string): Promise<Map<string, CashCardFact[]>> {
  const out = new Map<string, CashCardFact[]>();
  const unique = [...new Set(opportunityIds)];
  for (const id of unique) out.set(id, []);
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const projectScope = projectId === undefined ? '' : 'project_id = ? AND ';
    const rows = await getDb().all<CashCardFactRow>(
      `SELECT * FROM cash_card_facts WHERE ${projectScope}opportunity_id IN (${chunk.map(() => '?').join(', ')}) ORDER BY opportunity_id, field`,
      projectId === undefined ? chunk : [projectId, ...chunk],
    );
    for (const row of rows) out.get(row.opportunity_id)?.push(mapFact(row));
  }
  return out;
}

export async function cardFactsFor(opportunityId: string): Promise<CashCardFact[]> {
  const rows = await getDb().all<CashCardFactRow>(
    'SELECT * FROM cash_card_facts WHERE opportunity_id = ? ORDER BY field',
    [opportunityId],
  );
  return rows.map(mapFact);
}

export async function cardFactsForProject(projectId: string): Promise<CashCardFact[]> {
  const rows = await getDb().all<CashCardFactRow>(
    'SELECT * FROM cash_card_facts WHERE project_id = ? ORDER BY opportunity_id, field',
    [projectId],
  );
  return rows.map(mapFact);
}

/**
 * May an answer of this kind replace what is there?
 *
 * The order is PERSON, then EVIDENCE, then RECOMMENDATION, and it is about
 * *authority* rather than recency. A person's decision is never overwritten by
 * anything automatic — the whole point of letting them change a recommendation
 * is that it stays changed. A published source outranks Brain's proposal,
 * because the proposal existed to stand in for one. And a recommendation never
 * replaces a recommendation, so a tick cannot churn the card by re-deriving the
 * same thing with a different sentence every pass.
 *
 * It takes the *kind* rather than the row, so the monetization ledger's own
 * facts go through this one function too. There are two fact tables because a
 * path is not an opportunity — thirty paths on one opening would collide on
 * every field — and there is exactly one authority order, because a second copy
 * of it is the two-readers-disagreeing defect this repository keeps correcting.
 */
export function mayReplace(
  existing: { kind: CashCardFact['kind'] } | null,
  incoming: CashCardFact['kind'],
): boolean {
  if (!existing) return true;
  if (existing.kind === 'PERSON') return false;
  if (existing.kind === 'EVIDENCE') return incoming === 'PERSON';
  return incoming === 'PERSON' || incoming === 'EVIDENCE';
}

/**
 * Take back an answer that was never one, in one guarded statement.
 *
 * Only an EVIDENCE fact naming the claim the caller read, so a person's answer
 * and any newer evidence written since are untouched and two ticks produce one
 * withdrawal. The row is what the card says *now*; the history of it having
 * said otherwise is the `cash_events` row the caller writes, which is where
 * this module's header says a correction lives.
 */
export async function withdrawEvidenceFact(input: {
  opportunityId: string;
  field: string;
  claimId: string;
}): Promise<boolean> {
  const result = await getDb().run(
    `DELETE FROM cash_card_facts
      WHERE opportunity_id = ? AND field = ? AND kind = 'EVIDENCE' AND claim_id = ?`,
    [input.opportunityId, input.field, input.claimId],
  );
  return result.changes > 0;
}

/**
 * Take back every recommendation Brain composed from an answer it has withdrawn.
 *
 * Guarded on each recommendation's own basis naming the claim it rested on, so
 * a person's decision, or a recommendation built from something else, is never
 * touched. Returns the fields withdrawn.
 */
export async function withdrawRecommendationsResting(input: {
  opportunityId: string;
  claimId: string;
}): Promise<string[]> {
  const out: string[] = [];
  for (const fact of await cardFactsFor(input.opportunityId)) {
    if (fact.kind !== 'RECOMMENDATION' || !(fact.basis ?? '').includes(input.claimId)) continue;
    const result = await getDb().run(
      `DELETE FROM cash_card_facts WHERE id = ? AND kind = 'RECOMMENDATION'`,
      [fact.id],
    );
    if (result.changes > 0) out.push(fact.field);
  }
  return out;
}

/**
 * Take back one recommendation Brain composed, by its exact text.
 *
 * Guarded on the kind and the value in the statement that deletes it, so a
 * person's answer, evidence, or a recommendation Brain has since rewritten is
 * never touched, and two ticks withdraw it once.
 */
export async function withdrawRecommendationValue(input: {
  opportunityId: string;
  field: string;
  value: string;
}): Promise<boolean> {
  const result = await getDb().run(
    `DELETE FROM cash_card_facts
      WHERE opportunity_id = ? AND field = ? AND kind = 'RECOMMENDATION' AND value = ?`,
    [input.opportunityId, input.field, input.value],
  );
  return result.changes > 0;
}

/**
 * Clear an opportunity column only while it still holds the value being
 * withdrawn, in the statement that changes it — so a person's answer written
 * after the reader looked is never nulled.
 */
export async function clearColumnIfStill(input: {
  opportunityId: string;
  column: string;
  value: string;
}): Promise<boolean> {
  if (!/^[a-z_]+$/.test(input.column)) throw new Error(`Not a column: ${input.column}`);
  const result = await getDb().run(
    `UPDATE cash_opportunities SET ${input.column} = NULL WHERE id = ? AND ${input.column} = ?`,
    [input.opportunityId, input.value],
  );
  return result.changes > 0;
}
