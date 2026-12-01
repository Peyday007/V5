/**
 * Owner intents, their requirements and the artifacts bound to them (migration 167 / pg 158; §128).
 *
 * Inserts and reads only: there is no update and no delete here, by design (invariant 17). The digest chain is
 * verified by the service on every read, so a row changed outside this module is refused as tampered, never trusted.
 */
import { getDb } from '../db/database.ts';
import { newId, nowIso } from './util.ts';
import type { IntentBindingRow, IntentRequirementRow, OwnerIntentRow } from '../domain/types.ts';
import type { Binding, Criterion, OwnerIntent, RequirementDecision, RequirementProposal } from '../domain/instructionFidelity.ts';

const parse = <T>(s: string | null, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

export const intentOf = (r: OwnerIntentRow): OwnerIntent => ({
  intentId: r.intent_id,
  version: Number(r.version),
  verbatim: r.verbatim,
  sourceLocator: r.source_locator,
  actor: r.actor,
  actorKind: r.actor_kind as 'OWNER',
  createdAt: r.created_at,
  scope: parse(r.scope, { cycles: [], goalId: null }),
  supersedesVersion: r.supersedes_version === null ? null : Number(r.supersedes_version),
  observableOutcome: r.observable_outcome,
  prevDigest: r.prev_digest,
  digest: r.digest,
});

export async function insertIntent(i: OwnerIntent): Promise<void> {
  await getDb().run(
    `INSERT INTO owner_intents (intent_id, version, verbatim, source_locator, actor, actor_kind, created_at, scope, supersedes_version, observable_outcome, prev_digest, digest)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [i.intentId, i.version, i.verbatim, i.sourceLocator, i.actor, i.actorKind, i.createdAt, JSON.stringify(i.scope), i.supersedesVersion, i.observableOutcome, i.prevDigest, i.digest],
  );
}

export async function listIntents(intentId?: string): Promise<OwnerIntent[]> {
  const rows = await getDb().all<OwnerIntentRow>(
    `SELECT * FROM owner_intents ${intentId ? 'WHERE intent_id = ?' : ''} ORDER BY intent_id, version`,
    intentId ? [intentId] : [],
  );
  return rows.map(intentOf);
}

export interface StoredRequirement {
  id: string;
  proposal: RequirementProposal;
  decision: RequirementDecision['validity'];
  violations: RequirementDecision['violations'];
  createdAt: string;
}

const requirementOf = (r: IntentRequirementRow): StoredRequirement => ({
  id: r.id,
  proposal: {
    requirementId: r.requirement_id,
    intentId: r.intent_id,
    intentVersion: Number(r.intent_version),
    classification: r.classification as RequirementProposal['classification'],
    statement: r.statement,
    quotation: r.quotation,
    derivation: r.derivation,
    acceptanceEvidence: r.acceptance_evidence,
    forbiddenSubstitutes: parse(r.forbidden_substitutes, []),
    affectedComponents: parse(r.affected_components, []),
    criterion: parse<Criterion | null>(r.criterion, null),
    proposedBy: parse(r.proposed_by, { kind: 'SYSTEM', id: 'unknown' }),
  },
  decision: r.decision as StoredRequirement['decision'],
  violations: parse(r.violations, []),
  createdAt: r.created_at,
});

export async function insertRequirement(p: RequirementProposal, d: RequirementDecision): Promise<StoredRequirement> {
  const id = newId('ireq');
  const at = nowIso();
  await getDb().run(
    `INSERT INTO intent_requirements (id, requirement_id, intent_id, intent_version, classification, statement, quotation, derivation, acceptance_evidence, forbidden_substitutes, affected_components, criterion, proposed_by, decision, violations, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, p.requirementId, p.intentId, p.intentVersion, p.classification, p.statement, p.quotation, p.derivation, p.acceptanceEvidence, JSON.stringify(p.forbiddenSubstitutes), JSON.stringify(p.affectedComponents), p.criterion ? JSON.stringify(p.criterion) : null, JSON.stringify(p.proposedBy), d.validity, JSON.stringify(d.violations), at],
  );
  return { id, proposal: p, decision: d.validity, violations: d.violations, createdAt: at };
}

export async function listRequirements(intentId?: string): Promise<StoredRequirement[]> {
  const rows = await getDb().all<IntentRequirementRow>(
    `SELECT * FROM intent_requirements ${intentId ? 'WHERE intent_id = ?' : ''} ORDER BY created_at, id`,
    intentId ? [intentId] : [],
  );
  return rows.map(requirementOf);
}

const bindingOf = (r: IntentBindingRow): Binding => ({
  id: r.id,
  artifactKind: r.artifact_kind as Binding['artifactKind'],
  artifactRef: r.artifact_ref,
  intent: { intentId: r.intent_id, version: Number(r.intent_version), digest: r.intent_digest },
  requirementIds: parse(r.requirement_ids, []),
  createdAt: r.created_at,
});

export async function insertBinding(b: Omit<Binding, 'id' | 'createdAt'>): Promise<Binding> {
  const existing = await getDb().get<IntentBindingRow>(
    'SELECT * FROM intent_bindings WHERE artifact_kind = ? AND artifact_ref = ? AND intent_id = ? AND intent_version = ? AND intent_digest = ?',
    [b.artifactKind, b.artifactRef, b.intent.intentId, b.intent.version, b.intent.digest],
  );
  if (existing) return bindingOf(existing);
  const row = { id: newId('ibind'), createdAt: nowIso() };
  await getDb().run(
    'INSERT INTO intent_bindings (id, artifact_kind, artifact_ref, intent_id, intent_version, intent_digest, requirement_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [row.id, b.artifactKind, b.artifactRef, b.intent.intentId, b.intent.version, b.intent.digest, JSON.stringify(b.requirementIds), row.createdAt],
  );
  return { ...b, ...row };
}

export async function listBindings(filter: { intentId?: string; artifactRef?: string } = {}): Promise<Binding[]> {
  const where: string[] = [];
  const args: string[] = [];
  if (filter.intentId) (where.push('intent_id = ?'), args.push(filter.intentId));
  if (filter.artifactRef) (where.push('artifact_ref = ?'), args.push(filter.artifactRef));
  const rows = await getDb().all<IntentBindingRow>(`SELECT * FROM intent_bindings ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, id`, args);
  return rows.map(bindingOf);
}

export interface StoredVerdict {
  id: string;
  subjectKind: string;
  subjectRef: string;
  stage: string;
  evaluatorKind: 'REFEREE' | 'SEMANTIC';
  evaluator: string;
  intent: { intentId: string; version: number; digest: string } | null;
  verdict: 'ACCEPTED' | 'REJECTED' | 'FAITHFUL' | 'DIVERGES';
  firstDivergence: unknown;
  divergences: unknown[];
  createdAt: string;
}

const verdictOf = (r: import('../domain/types.ts').IntentVerdictRow): StoredVerdict => ({
  id: r.id,
  subjectKind: r.subject_kind,
  subjectRef: r.subject_ref,
  stage: r.stage,
  evaluatorKind: r.evaluator_kind as StoredVerdict['evaluatorKind'],
  evaluator: r.evaluator,
  intent: r.intent_id ? { intentId: r.intent_id, version: Number(r.intent_version), digest: r.intent_digest ?? '' } : null,
  verdict: r.verdict as StoredVerdict['verdict'],
  firstDivergence: parse(r.first_divergence, null),
  divergences: parse(r.divergences, []),
  createdAt: r.created_at,
});

let lastVerdictAt = 0;

export async function insertVerdict(v: Omit<StoredVerdict, 'id' | 'createdAt'>): Promise<StoredVerdict> {
  // Strictly increasing within a process, so "latest verdict" never depends on a random id breaking a same-millisecond tie.
  let at = Date.parse(nowIso());
  if (at <= lastVerdictAt) at = lastVerdictAt + 1;
  lastVerdictAt = at;
  const row = { id: newId('ivd'), createdAt: new Date(at).toISOString() };
  await getDb().run(
    `INSERT INTO intent_verdicts (id, subject_kind, subject_ref, stage, evaluator_kind, evaluator, intent_id, intent_version, intent_digest, verdict, first_divergence, divergences, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.id, v.subjectKind, v.subjectRef, v.stage, v.evaluatorKind, v.evaluator, v.intent?.intentId ?? null, v.intent?.version ?? null, v.intent?.digest ?? null, v.verdict, v.firstDivergence ? JSON.stringify(v.firstDivergence) : null, JSON.stringify(v.divergences ?? []), row.createdAt],
  );
  return { ...v, ...row };
}

export async function listVerdicts(filter: { subjectRef?: string; subjectKind?: string; limit?: number } = {}): Promise<StoredVerdict[]> {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (filter.subjectRef) (where.push('subject_ref = ?'), args.push(filter.subjectRef));
  if (filter.subjectKind) (where.push('subject_kind = ?'), args.push(filter.subjectKind));
  args.push(filter.limit ?? 200);
  const rows = await getDb().all<import('../domain/types.ts').IntentVerdictRow>(`SELECT * FROM intent_verdicts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ?`, args);
  return rows.map(verdictOf);
}
