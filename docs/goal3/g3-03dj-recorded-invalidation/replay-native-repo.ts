// Controlled Node SQLite adapter, not native PostgreSQL. Body below is exact
// V5 research.ts bf892f94, blob3ce537db lines193–290,1374–1394,1454–1457,1522–1529.
import { db } from './plan-slice.ts';
const getDb=()=>({
  get: async (sql:string, params:any[]) => db.prepare(sql).get(...params),
  all: async (sql:string, params:any[]) => db.prepare(sql).all(...params),
  run: async (sql:string, params:any[]) => db.prepare(sql).run(...params)
});
// Unrelated finding validators are not exercised: fixture columns absent.
// Boolean/JSON/timestamp functions are exact V5 repos/util.ts blob755a8973.
const isOpportunitySignal=(_x:any)=>false, isMonetizationMethod=(_x:any)=>false;
const isStructuralFinding=(_x:any)=>false, isLaborFinding=(_x:any)=>false;
const isCapabilityFinding=(_x:any)=>false, isDealFinding=(_x:any)=>false;
const isPuzzleFinding=(_x:any)=>false, isPuzzleProductClass=(_x:any)=>false;
function nowIso(): string {
  return new Date().toISOString();
}
function toBool(value: number | null | undefined): boolean {
  return value === 1;
}
function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    const parsed: unknown = JSON.parse(text);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}
function mapClaim(row: ResearchClaimRow): ResearchClaim {
  return {
    // A row written before the column existed reads RETRIEVED, which is what it
    // meant: it was fetched, and the gate's verdict on it stands.
    retrievalState: (row.retrieval_state ?? 'RETRIEVED') as RetrievalState,
    id: row.id,
    orchestrationId: row.orchestration_id,
    fragmentId: row.fragment_id,
    passId: row.pass_id,
    passKey: row.pass_key as ResearchPassKey,
    claim: row.claim,
    sourceUrl: row.source_url,
    sourceTitle: row.source_title,
    sourcePublisher: row.source_publisher,
    sourceDate: row.source_date,
    evidenceExcerpt: row.evidence_excerpt,
    evidenceLocator: row.evidence_locator,
    evidenceLane: row.evidence_lane,
    opportunitySignal: isOpportunitySignal(row.opportunity_signal)
      ? row.opportunity_signal
      : null,
    route: row.route ?? null,
    monetizationMethod: isMonetizationMethod(row.monetization_method)
      ? row.monetization_method
      : null,
    closesOn: row.closes_on ?? null,
    measurementMethod: row.measurement_method ?? null,
    sampleSize: row.sample_size === null || row.sample_size === undefined ? null : Number(row.sample_size),
    limitations: row.limitations ?? null,
    validUntil: row.valid_until ?? null,
    invalidatedBy: row.invalidated_by ?? null,
    invalidationMetAt: row.invalidation_met_at ?? null,
    invalidationNote: row.invalidation_note ?? null,
    structuralFinding: isStructuralFinding(row.structural_finding)
      ? row.structural_finding
      : null,
    structuralSubject: row.structural_subject,
    structuralQualifier: row.structural_qualifier,
    structuralAmountCents: row.structural_amount_cents,
    laborFinding: isLaborFinding(row.labor_finding) ? row.labor_finding : null,
    laborSubject: row.labor_subject,
    laborQualifier: row.labor_qualifier,
    laborRateCents: row.labor_rate_cents,
    capabilityFinding: isCapabilityFinding(row.capability_finding)
      ? row.capability_finding
      : null,
    capabilitySubject: row.capability_subject,
    capabilityObservedOn: row.capability_observed_on,
    capabilityQualifier: row.capability_qualifier,
    capabilityAmountLowMinor: row.capability_amount_low_minor,
    capabilityAmountHighMinor: row.capability_amount_high_minor,
    capabilityCurrency: row.capability_currency,
    capabilityBasis: row.capability_basis,
    dealFinding: isDealFinding(row.deal_finding) ? row.deal_finding : null,
    dealSubject: row.deal_subject,
    dealEquipment: row.deal_equipment,
    dealJurisdiction: row.deal_jurisdiction,
    dealValue: row.deal_value,
    dealAmountCents: row.deal_amount_cents,
    dealCurrency: row.deal_currency,
    puzzleFinding: isPuzzleFinding(row.puzzle_finding) ? row.puzzle_finding : null,
    puzzleSubject: row.puzzle_subject,
    puzzleFormat: row.puzzle_format,
    puzzleProductClass: isPuzzleProductClass(row.puzzle_product_class)
      ? row.puzzle_product_class
      : null,
    puzzleValue: row.puzzle_value,
    puzzleAmountCents: row.puzzle_amount_cents,
    puzzleCurrency: row.puzzle_currency,
    retrievedAt: row.retrieved_at,
    confidence: Number(row.confidence),
    contradictionState: row.contradiction_state as ContradictionState,
    contradictionNote: row.contradiction_note,
    validationState: row.validation_state as ClaimValidationState,
    validationDetail: row.validation_detail,
    sourced: toBool(row.sourced),
    claimType: (row.claim_type as ClaimType | undefined) ?? 'SOURCED_FACT',
    sourceGroup: row.source_group ?? null,
    primarySource: toBool(row.primary_source ?? 0),
    geography: row.geography ?? null,
    timeframe: row.timeframe ?? null,
    population: row.population ?? null,
    definition: row.definition ?? null,
    requirementIds: parseJson<string[]>(row.requirement_ids, []),
    jobId: row.job_id ?? null,
    reconciliation: (row.reconciliation as ReconciliationOutcome | null) ?? null,
    reconciledClaimId: row.reconciled_claim_id ?? null,
    contradictionKind: (row.contradiction_kind as ContradictionKind | null) ?? null,
    reconciliationDetail: row.reconciliation_detail ?? null,
    derived: toBool(row.derived),
    derivedFrom: parseJson<string[]>(row.derived_from, []),
    accepted: toBool(row.accepted),
    rejectionReason: row.rejection_reason,
    scopeMatch: parseJson<unknown>(row.scope_match, null),
    contentHash: row.content_hash,
    createdAt: row.created_at,
  };
}

export async function claimsAnsweringScope(projectId: string, scopePrefix: string): Promise<Array<{ claim: ResearchClaim; idea: { candidateId: string; title: string; statement: string } }>> {
  const prefix = `For causal graph ${scopePrefix}`;
  const rows = await getDb().all<ResearchClaimRow & { idea_id: string; idea_title: string; idea_statement: string }>(
    `SELECT c.*, k.id AS idea_id, k.title AS idea_title, k.statement AS idea_statement
       FROM russell_candidates k
       JOIN russell_missions m ON m.candidate_id = k.id
       JOIN research_claims c ON c.orchestration_id = m.orchestration_id
      WHERE k.project_id = ? AND k.statement LIKE ?
        AND c.accepted = 1 AND c.source_url IS NOT NULL
      ORDER BY k.created_at, k.id, c.created_at, c.id`,
    [projectId, `${prefix}%`],
  );
  const out: Array<{ claim: ResearchClaim; idea: { candidateId: string; title: string; statement: string } }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id) || !row.idea_statement.startsWith(prefix)) continue;
    seen.add(row.id);
    out.push({ claim: mapClaim(row), idea: { candidateId: row.idea_id, title: row.idea_title, statement: row.idea_statement } });
  }
  return out;
}

export async function getClaim(id: string): Promise<ResearchClaim | null> {
  const row = await getDb().get<ResearchClaimRow>('SELECT * FROM research_claims WHERE id = ?', [id]);
  return row ? mapClaim(row) : null;
}

export async function recordClaimInvalidationMet(id: string, note: string, at: string = nowIso()): Promise<ResearchClaim | null> {
  const result = await getDb().run(
    'UPDATE research_claims SET invalidation_met_at = ?, invalidation_note = ? WHERE id = ? AND invalidated_by IS NOT NULL',
    [at, note, id],
  );
  if (result.changes === 0) return null;
  return getClaim(id);
}
