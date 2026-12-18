/**
 * Data access for staged research.
 *
 * Passes and claims are append-only. A retried pass is a new row; a claim that a
 * later pass contradicts is updated in place only in its contradiction state,
 * never in its text or its source — the point of a ledger is that what was
 * claimed, and on what basis, cannot be quietly revised afterwards.
 */
import { parseLanes, serializeLanes } from '../domain/evidenceLanes.ts';
import { isOpportunitySignal, observationExpiry, POINT_IN_TIME_SIGNALS, sellersOwnPage } from '../domain/opportunitySignals.ts';
import { isCapabilityFinding } from '../domain/manufacturing.ts';
import { isStructuralFinding } from '../domain/industry.ts';
import { isMonetizationMethod } from '../domain/monetization.ts';
import type { MonetizationMethod } from '../domain/types.ts';
import { isLaborFinding } from '../domain/labor.ts';
import type { LaborFinding, StructuralFinding } from '../domain/types.ts';
import { isDealFinding } from '../domain/dealflow.ts';
import { isPuzzleFinding, isPuzzleProductClass } from '../domain/puzzle.ts';
import type { DealFinding, PuzzleFinding, PuzzleProductClass } from '../domain/types.ts';
import type { OpportunitySignal } from '../domain/types.ts';
import type { EvidenceLane } from '../domain/types.ts';
import { getDb } from '../db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../domain/systemCommercialScope.ts';
import { touchSharedFindingForClaim, touchSharedFindingsForFragment } from './sharedFindings.ts';
import { bindPacketToGoal, chargeFragments, reserveGoalPacket, settleReservation } from './russellAuthority.ts';
import {
  parseDependencies,
  serializeDependencies,
  toDependencies,
} from '../domain/dependencies.ts';
import type {
  FragmentDependency,
  RetrievalState,
  ClaimType,
  ClaimValidationState,
  ContradictionKind,
  ContradictionState,
  ReconciliationOutcome,
  FragmentStatus,
  IntegrityVerdict,
  OrchestrationStatus,
  ResearchFragment,
  ResearchFragmentRow,
  SufficiencyVerdict,
  ResearchClaim,
  ResearchClaimRow,
  ResearchOrchestration,
  ResearchOrchestrationRow,
  ResearchPass,
  ResearchPassKey,
  ResearchPassRow,
  ResearchPassStatus,
  RepairPlan,
  ExistingClaim,
} from '../domain/types.ts';
import { CLAIM_TYPES } from '../domain/types.ts';
import { buildUpdate, fromBool, newId, nowIso, parseJson, toBool, toJson } from './util.ts';

function mapOrchestration(row: ResearchOrchestrationRow): ResearchOrchestration {
  return {
    goalId: row.goal_id ?? null,
    goalPacketKey: row.goal_packet_key ?? null,
    unresolvedGapPolicy: row.unresolved_gap_policy === 'RECORD_GAPS' ? 'RECORD_GAPS' : null,
    unresolvedGapAuthorizedBy: row.unresolved_gap_authorized_by ?? null,
    unresolvedGapAuthorizedAt: row.unresolved_gap_authorized_at ?? null,
    approvalEnvelopeId: row.approval_envelope_id ?? null,
    approvalEnvelopeAuthorizedBy: row.approval_envelope_authorized_by ?? null,
    approvalEnvelopeAuthorizedAt: row.approval_envelope_authorized_at ?? null,
    id: row.id,
    projectId: row.project_id,
    layerId: row.layer_id,
    runId: row.run_id,
    title: row.title,
    assignment: row.assignment,
    targetVersion: row.target_version,
    provider: row.provider,
    model: row.model,
    status: row.status as OrchestrationStatus,
    currentPass: (row.current_pass as ResearchPassKey | null) ?? null,
    attempt: Number(row.attempt),
    parentOrchestrationId: row.parent_orchestration_id,
    repairReason: row.repair_reason,
    reportText: row.report_text,
    documentId: row.document_id,
    auditId: row.audit_id,
    verdict: row.verdict,
    queuedAt: row.queued_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    failedAt: row.failed_at,
    failureReason: row.failure_reason,
    cancelledAt: row.cancelled_at,
    cancelReason: row.cancel_reason,
    heartbeatAt: row.heartbeat_at,
    autoApprove: toBool(row.auto_approve),
    fixture: toBool(row.fixture),
    approvedAt: row.approved_at,
    approvalNote: row.approval_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapFragment(row: ResearchFragmentRow): ResearchFragment {
  return {
    id: row.id,
    orchestrationId: row.orchestration_id,
    projectId: row.project_id,
    layerId: row.layer_id,
    fragmentIndex: Number(row.fragment_index),
    fragmentKey: row.fragment_key,
    question: row.question,
    geography: row.geography,
    timeframe: row.timeframe,
    population: row.population,
    definitions: row.definitions,
    requiredEvidence: parseLanes(parseJson<unknown[]>(row.required_evidence, [])),
    acceptableSourceTypes: parseJson<string[]>(row.acceptable_source_types, []),
    excludedSourceTypes: parseJson<string[]>(row.excluded_source_types, []),
    completionCriteria: parseJson<string[]>(row.completion_criteria, []),
    dependsOn: parseDependencies(row.depends_on),
    nextRetryAt: row.next_retry_at ?? null,
    blockCause: row.block_cause ?? null,
    blockHost: row.block_host ?? null,
    archiveMarker: row.archive_marker ?? null,
    minIndependentSources: Number(row.min_independent_sources),
    status: row.status as FragmentStatus,
    attempt: Number(row.attempt),
    parentFragmentId: row.parent_fragment_id,
    requirementIds: parseJson<string[]>(row.requirement_ids, []),
    evidenceLane: row.evidence_lane,
    whyItMatters: row.why_it_matters,
    missingEvidence: row.missing_evidence,
    whyExistingInsufficient: row.why_existing_insufficient,
    existingClaimIds: parseJson<string[]>(row.existing_claim_ids, []),
    excludedScope: row.excluded_scope,
    expectedClaimTypes: parseJson<string[]>(row.expected_claim_types, []),
    preferredSourceTypes: parseJson<string[]>(row.preferred_source_types, []),
    prohibitedEvidence: parseJson<string[]>(row.prohibited_evidence, []),
    requiredComparisons: parseJson<string[]>(row.required_comparisons, []),
    requiredCalculations: parseJson<string[]>(row.required_calculations, []),
    contradictionTargets: parseJson<string[]>(row.contradiction_targets, []),
    failureConditions: parseJson<string[]>(row.failure_conditions, []),
    uncertaintyTolerance: row.uncertainty_tolerance,
    priority: Number(row.priority ?? 5),
    estimatedEffort: row.estimated_effort,
    maxRepairs: Number(row.max_repairs ?? 2),
    splitFromId: row.split_from_id,
    repairPlan: parseJson<RepairPlan | null>(row.repair_plan ?? null, null),
    cancelledReason: row.cancelled_reason ?? null,
    repairReason: row.repair_reason,
    repairStrategy: row.repair_strategy,
    integrityVerdict: (row.integrity_verdict as IntegrityVerdict | null) ?? null,
    sufficiencyVerdict: (row.sufficiency_verdict as SufficiencyVerdict | null) ?? null,
    verdictDetail: parseJson<unknown>(row.verdict_detail, null),
    blockedReason: row.blocked_reason,
    queuedAt: row.queued_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    acceptedAt: row.accepted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPass(row: ResearchPassRow): ResearchPass {
  return {
    id: row.id,
    orchestrationId: row.orchestration_id,
    fragmentId: row.fragment_id,
    passKey: row.pass_key as ResearchPassKey,
    ordinal: Number(row.ordinal),
    attempt: Number(row.attempt),
    status: row.status as ResearchPassStatus,
    provider: row.provider,
    model: row.model,
    prompt: row.prompt,
    promptSha256: row.prompt_sha256,
    rawResponse: row.raw_response,
    parsed: parseJson<unknown>(row.parsed, null),
    error: row.error,
    jobId: row.job_id,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
    executorWorkerId: row.executor_worker_id ?? null,
    executorRoutineId: row.executor_routine_id ?? null,
    executorAccountId: row.executor_account_id ?? null,
    executorSessionRef: row.executor_session_ref ?? null,
  };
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

// ---------------------------------------------------------------------------
// Orchestrations
// ---------------------------------------------------------------------------

export interface CreateOrchestrationInput {
  projectId: string;
  layerId: string;
  runId: string;
  title: string;
  assignment: string;
  targetVersion?: string | null;
  provider: string;
  model?: string | null;
  attempt?: number;
  parentOrchestrationId?: string | null;
  repairReason?: string | null;
  /** False plans the run and then waits for a person to approve it. */
  autoApprove?: boolean;
  fixture?: boolean;
  /**
   * Charge this packet to a research goal. Both or neither: the goal and the
   * caller's own key for this packet (the key is what makes a retry the same
   * packet and not a second charge).
   */
  goal?: { goalId: string; packetKey: string };
  /** Durable mission authorized to create the dedicated project's new worker packet. */
  systemCommercial?: { missionId: string; envelopeId: string; authorizedBy: string };
}

export class PacketBudgetRefused extends Error {
  constructor(public readonly detail: string) {
    super(detail);
    this.name = 'PacketBudgetRefused';
  }
}

export async function createOrchestration(input: CreateOrchestrationInput): Promise<ResearchOrchestration> {
  if (input.projectId !== SYSTEM_COMMERCIAL_PROJECT_ID) return createOrchestrationRow(input);

  return getDb().transaction(async () => {
    const lineage = input.systemCommercial;
    const { admitsSystemCommercialPacket } = await import('../services/industry/standingDispatch.ts');
    if (!lineage || input.provider !== 'WORKER' || input.autoApprove !== false || input.fixture || input.goal ||
        input.parentOrchestrationId || !(await admitsSystemCommercialPacket({ ...input, ...lineage }))) {
      throw new PacketBudgetRefused('Dedicated commercial discovery requires an authorized standing mission.');
    }
    const orchestration = await createOrchestrationRow(input);
    await updateOrchestration(orchestration.id, {
      approvalEnvelopeId: lineage.envelopeId,
      approvalEnvelopeAuthorizedBy: lineage.authorizedBy,
      approvalEnvelopeAuthorizedAt: nowIso(),
    });
    const linked = await getDb().run(
      `UPDATE russell_missions SET orchestration_id = ?, updated_at = ?
        WHERE id = ? AND project_id = ? AND layer_id = ? AND orchestration_id IS NULL AND state IN ('PLANNED', 'LAUNCHING')`,
      [orchestration.id, nowIso(), lineage.missionId, input.projectId, input.layerId],
    );
    if (linked.changes !== 1) throw new PacketBudgetRefused('The standing mission already has a research packet.');
    return (await getOrchestration(orchestration.id))!;
  });
}

async function createOrchestrationRow(input: CreateOrchestrationInput): Promise<ResearchOrchestration> {
  /*
   * A goal's packet ceiling is spent before the packet exists and settled only
   * once it does (`bindPacketToGoal`): a crash in between leaves a HELD
   * reservation that lapses and refunds itself. Nothing is created when the
   * ceiling, the deadline or the goal's state refuses.
   */
  if (input.goal) {
    const outcome = await reserveGoalPacket({
      goalId: input.goal.goalId,
      packetKey: input.goal.packetKey,
      projectId: input.projectId,
    });
    if (!outcome.ok) throw new PacketBudgetRefused(outcome.reason);
  }
  const ts = nowIso();
  const id = newId('orc');
  await getDb().run(
    `INSERT INTO research_orchestrations (id, project_id, layer_id, run_id, title, assignment,
       target_version, provider, model, status, attempt, parent_orchestration_id, repair_reason,
       auto_approve, fixture, queued_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, input.projectId, input.layerId, input.runId, input.title, input.assignment,
      input.targetVersion ?? null, input.provider, input.model ?? null, input.attempt ?? 1,
      input.parentOrchestrationId ?? null, input.repairReason ?? null,
      fromBool(input.autoApprove ?? true), fromBool(input.fixture ?? false), ts, ts, ts],
  );
  if (input.goal) {
    const bound = await bindPacketToGoal({
      orchestrationId: id,
      goalId: input.goal.goalId,
      packetKey: input.goal.packetKey,
    });
    if (!bound) {
      // The packet was never paid for (the hold lapsed, or the key already
      // names another packet): withdraw it rather than leave a free one.
      await getDb().run('DELETE FROM research_orchestrations WHERE id = ?', [id]);
      throw new PacketBudgetRefused('this research goal could not settle the packet, so it was not created');
    }
  }
  return (await getOrchestration(id))!;
}

export async function findOrchestrationByGoalPacket(
  goalId: string,
  packetKey: string,
): Promise<ResearchOrchestration | null> {
  const row = await getDb().get<ResearchOrchestrationRow>(
    'SELECT * FROM research_orchestrations WHERE goal_id = ? AND goal_packet_key = ?',
    [goalId, packetKey],
  );
  return row ? mapOrchestration(row) : null;
}

export async function getOrchestration(id: string): Promise<ResearchOrchestration | null> {
  const row = await getDb().get<ResearchOrchestrationRow>(
    'SELECT * FROM research_orchestrations WHERE id = ?',
    [id],
  );
  return row ? mapOrchestration(row) : null;
}

/** Many packets by id, keyed — `getOrchestration` for each. An id with no row is absent. */
export async function getOrchestrations(ids: readonly string[]): Promise<Map<string, ResearchOrchestration>> {
  const rows = await rowsByIds<ResearchOrchestrationRow>('research_orchestrations', [...new Set(ids)]);
  return new Map(rows.map((row) => [row.id, mapOrchestration(row)]));
}

export async function listOrchestrationsByLayer(layerId: string): Promise<ResearchOrchestration[]> {
  return (await getDb().all<ResearchOrchestrationRow>(
      'SELECT * FROM research_orchestrations WHERE layer_id = ? ORDER BY created_at DESC',
      [layerId],
    ))
    .map(mapOrchestration);
}

export async function listOrchestrationsByProject(projectId: string): Promise<ResearchOrchestration[]> {
  return (await getDb().all<ResearchOrchestrationRow>(
      'SELECT * FROM research_orchestrations WHERE project_id = ? ORDER BY created_at DESC',
      [projectId],
    ))
    .map(mapOrchestration);
}

/** Everything not yet finished, oldest first — the queue's own order. */
export async function listPendingOrchestrations(): Promise<ResearchOrchestration[]> {
  return (await getDb().all<ResearchOrchestrationRow>(
      `SELECT * FROM research_orchestrations
       -- NEEDS_HUMAN is included deliberately. A decision being outstanding is
       -- not the same as the packet being over, and a packet in that state can
       -- still hold approved fragments that have never been attempted. Leaving
       -- it out made the status absorbing: boot recovery skipped it, and
       -- advancePacket returned early, so the only way back was an operator
       -- pressing a recovery control. COMPLETE, FAILED and CANCELLED are the
       -- genuinely finished ones and stay out.
       WHERE status IN ('QUEUED','PLANNING','RESEARCHING','SYNTHESIZING','AUDITING','NEEDS_HUMAN')
       ORDER BY queued_at, rowid`,
    ))
    .map(mapOrchestration);
}

/** Every attempt in one repair lineage, oldest first. */
export async function getOrchestrationLineage(id: string): Promise<ResearchOrchestration[]> {
  const start = await getOrchestration(id);
  if (!start) return [];

  let root = start;
  const climbed = new Set<string>([root.id]);
  while (root.parentOrchestrationId) {
    const parent = await getOrchestration(root.parentOrchestrationId);
    if (!parent || climbed.has(parent.id)) break;
    climbed.add(parent.id);
    root = parent;
  }

  const db = getDb();
  const lineage: ResearchOrchestration[] = [root];
  const queue: string[] = [root.id];
  const seen = new Set<string>([root.id]);
  while (queue.length > 0 && lineage.length < 200) {
    const currentId = queue.shift()!;
    const children = await db.all<ResearchOrchestrationRow>(
      'SELECT * FROM research_orchestrations WHERE parent_orchestration_id = ? ORDER BY attempt, created_at',
      [currentId],
    );
    for (const row of children) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      lineage.push(mapOrchestration(row));
      queue.push(row.id);
    }
  }
  return lineage;
}

export interface UpdateOrchestrationInput {
  /**
   * Which layer this packet belongs to.
   *
   * Settable because an `OTHER_LAYER` handoff moves a filed document to the
   * layer its audit says owns it, and a packet whose layer did not follow its
   * document would build the next audit's context from the criteria of a layer
   * the document has left — the same mistake, one round later.
   */
  layerId?: string;
  status?: OrchestrationStatus;
  currentPass?: ResearchPassKey | null;
  reportText?: string | null;
  documentId?: string | null;
  auditId?: string | null;
  verdict?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  failedAt?: string | null;
  failureReason?: string | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  heartbeatAt?: string | null;
  autoApprove?: boolean;
  approvedAt?: string | null;
  approvalNote?: string | null;
  unresolvedGapPolicy?: 'RECORD_GAPS' | null;
  unresolvedGapAuthorizedBy?: string | null;
  unresolvedGapAuthorizedAt?: string | null;
  approvalEnvelopeId?: string | null;
  approvalEnvelopeAuthorizedBy?: string | null;
  approvalEnvelopeAuthorizedAt?: string | null;
}

export async function updateOrchestration(
  id: string,
  patch: UpdateOrchestrationInput,
): Promise<ResearchOrchestration | null> {
  const { clause, values } = buildUpdate({
    layer_id: patch.layerId,
    status: patch.status,
    current_pass: patch.currentPass,
    report_text: patch.reportText,
    document_id: patch.documentId,
    audit_id: patch.auditId,
    verdict: patch.verdict,
    started_at: patch.startedAt,
    completed_at: patch.completedAt,
    failed_at: patch.failedAt,
    failure_reason: patch.failureReason,
    cancelled_at: patch.cancelledAt,
    cancel_reason: patch.cancelReason,
    heartbeat_at: patch.heartbeatAt,
    auto_approve: patch.autoApprove === undefined ? undefined : fromBool(patch.autoApprove),
    approved_at: patch.approvedAt,
    approval_note: patch.approvalNote,
    unresolved_gap_policy: patch.unresolvedGapPolicy,
    unresolved_gap_authorized_by: patch.unresolvedGapAuthorizedBy,
    unresolved_gap_authorized_at: patch.unresolvedGapAuthorizedAt,
    approval_envelope_id: patch.approvalEnvelopeId,
    approval_envelope_authorized_by: patch.approvalEnvelopeAuthorizedBy,
    approval_envelope_authorized_at: patch.approvalEnvelopeAuthorizedAt,
  });
  if (!clause) return getOrchestration(id);
  await getDb().run(`UPDATE research_orchestrations SET ${clause}, updated_at = ? WHERE id = ?`, [
    ...(values as never[]),
    nowIso(),
    id,
  ]);
  return getOrchestration(id);
}

/**
 * Park a packet for a person, unless it is already parked for exactly this
 * reason. Every pass re-derives a parked packet (NEEDS_HUMAN is deliberately
 * not terminal), and each restart walks every one of them, so an unconditional
 * write re-stamped `updated_at` and `completed_at` on hundreds of packets that
 * had not changed: a write per packet per boot, and a report that read old
 * parks as new ones (2026-10-31: 58 "parked" in three hours, almost all
 * September packets re-touched by two restarts). The guard is in the statement,
 * so a real change of status or reason still lands, and a park that must
 * record when the packet stopped still does when nothing has. True when it wrote.
 */
export async function parkOrchestration(
  id: string,
  reason: string | null,
  options: { stampCompleted?: boolean } = {},
): Promise<boolean> {
  const at = nowIso();
  const done = await getDb().run(
    `UPDATE research_orchestrations
        SET status = 'NEEDS_HUMAN', failure_reason = ?,
            completed_at = CASE WHEN ? = 1 THEN ? ELSE completed_at END,
            updated_at = ?
      WHERE id = ? AND NOT (status = 'NEEDS_HUMAN' AND COALESCE(failure_reason, '') = ?
                             AND (? = 0 OR completed_at IS NOT NULL))`,
    [reason, options.stampCompleted ? 1 : 0, at, at, id, reason ?? '', options.stampCompleted ? 1 : 0],
  );
  return done.changes === 1;
}

/** Cheap liveness write, so a dead process is distinguishable from a slow one. */
export async function beat(id: string): Promise<void> {
  const ts = nowIso();
  await getDb().run('UPDATE research_orchestrations SET heartbeat_at = ?, updated_at = ? WHERE id = ?', [
    ts,
    ts,
    id,
  ]);
}

// ---------------------------------------------------------------------------
// Fragments
// ---------------------------------------------------------------------------

export interface CreateFragmentInput {
  orchestrationId: string;
  projectId: string;
  layerId: string;
  fragmentIndex: number;
  fragmentKey: string;
  question: string;
  geography?: string | null;
  timeframe?: string | null;
  population?: string | null;
  definitions?: string | null;
  requiredEvidence: EvidenceLane[];
  acceptableSourceTypes: string[];
  excludedSourceTypes: string[];
  completionCriteria: string[];
  dependsOn: (string | FragmentDependency)[];
  minIndependentSources: number;
  attempt?: number;
  parentFragmentId?: string | null;
  repairReason?: string | null;
  repairStrategy?: string | null;
  status?: FragmentStatus;
  requirementIds?: string[];
  evidenceLane?: string | null;
  whyItMatters?: string | null;
  missingEvidence?: string | null;
  whyExistingInsufficient?: string | null;
  existingClaimIds?: string[];
  excludedScope?: string | null;
  expectedClaimTypes?: string[];
  preferredSourceTypes?: string[];
  prohibitedEvidence?: string[];
  requiredComparisons?: string[];
  requiredCalculations?: string[];
  contradictionTargets?: string[];
  failureConditions?: string[];
  uncertaintyTolerance?: string | null;
  priority?: number;
  estimatedEffort?: string | null;
  maxRepairs?: number;
  splitFromId?: string | null;
  repairPlan?: RepairPlan | null;
  /** The archive content marker this search was judged against, when known. */
  archiveMarker?: string | null;
}

/**
 * Refused because the grant will not pay for it.
 *
 * A named error rather than a silent empty return: the packet runner's callers
 * treat an empty result as "nothing to plan", and a plan refused for budget is
 * emphatically not that. `advancePacket` turns this into a `NEEDS_HUMAN` the
 * owner can answer, which is now a real control rather than a dead end.
 */
export class FragmentBudgetRefused extends Error {
  constructor(public readonly detail: string) {
    super(detail);
    this.name = 'FragmentBudgetRefused';
  }
}

/**
 * Fragment dispatch the instruction referee held (research-system release 03 §3): the governing research objective
 * could not be read, or the referee refused or could not answer. Nothing was created or charged; the reason is recorded
 * in the failure memory, and the caller's next tick asks again. Not a budget refusal and not a person's decision.
 */
export class FragmentDispatchHeld extends Error {
  constructor(public readonly detail: string) {
    super(detail);
    this.name = 'FragmentDispatchHeld';
  }
}

export async function createFragments(inputs: CreateFragmentInput[]): Promise<ResearchFragment[]> {
  if (inputs.length === 0) return [];

  /*
   * Work selection and dispatch under the research system's objective, enforced here because every creation path
   * comes through here (see the charge below). Each created fragment is stamped with the objective it was dispatched
   * under; its evidence is accepted only while that objective governs (`acceptanceTransition`).
   */
  const gate = await import('../services/intent/gate.ts');
  const dispatch = await gate.transition(
    { cycle: 'RESEARCH', entryPoint: 'ASSIGNMENT', stage: 'BEFORE_WORK', operation: 'fragment_dispatch', projectId: inputs[0]!.projectId, workRef: inputs[0]!.orchestrationId },
    { kind: 'DISPATCH', subject: 'RESEARCH_OUTCOME', evidence: [{ kind: 'SOURCED_FACT', ref: `orchestration ${inputs[0]!.orchestrationId}: ${inputs.length} fragment(s)` }], producer: 'createFragments' },
    gate.RESEARCH_INTENT,
  );
  if (!dispatch.allowed) throw new FragmentDispatchHeld(`fragment dispatch held by the instruction referee: ${dispatch.code}: ${dispatch.reason}`);

  /*
   * Charged here, in the one function every creation path already goes
   * through.
   *
   * There are eight callers — the planner, the reconciler, the splitter, the
   * repairer, the reissuer, the replanner, the MCP tool and the fixtures — and
   * guarding them one at a time is the arrangement this codebase has twice
   * recorded as "one forgotten filter away from being skipped". A packet with
   * no Russell mission has no grant and is charged nothing, so Steps 9 and 10
   * are untouched.
   */
  const charge = await chargeFragments({
    orchestrationId: inputs[0]!.orchestrationId,
    fragmentKeys: inputs.map((input) => input.fragmentKey),
  });
  if (!charge.ok) throw new FragmentBudgetRefused(charge.reason);

  const db = getDb();
  const ts = nowIso();
  const ids: string[] = [];
  await db.transaction(async () => {
    for (const input of inputs) {
      const id = newId('frg');
      ids.push(id);
      await db.run(
        `INSERT INTO research_fragments (id, orchestration_id, project_id, layer_id,
           fragment_index, fragment_key, question, geography, timeframe, population, definitions,
           required_evidence, acceptable_source_types, excluded_source_types, completion_criteria,
           depends_on, min_independent_sources, status, attempt, parent_fragment_id,
           repair_reason, repair_strategy, requirement_ids, evidence_lane, why_it_matters,
           missing_evidence, why_existing_insufficient, existing_claim_ids, excluded_scope,
           expected_claim_types, preferred_source_types, prohibited_evidence, required_comparisons,
           required_calculations, contradiction_targets, failure_conditions, uncertainty_tolerance,
           priority, estimated_effort, max_repairs, split_from_id, repair_plan, archive_marker,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                 ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, input.orchestrationId, input.projectId, input.layerId, input.fragmentIndex,
          input.fragmentKey, input.question, input.geography ?? null, input.timeframe ?? null,
          input.population ?? null, input.definitions ?? null, toJson(serializeLanes(input.requiredEvidence)),
          toJson(input.acceptableSourceTypes), toJson(input.excludedSourceTypes),
          toJson(input.completionCriteria), serializeDependencies(toDependencies(input.dependsOn)), input.minIndependentSources,
          input.status ?? 'PLANNED', input.attempt ?? 1, input.parentFragmentId ?? null,
          input.repairReason ?? null, input.repairStrategy ?? null,
          toJson(input.requirementIds ?? []), input.evidenceLane ?? null,
          input.whyItMatters ?? null, input.missingEvidence ?? null,
          input.whyExistingInsufficient ?? null, toJson(input.existingClaimIds ?? []),
          input.excludedScope ?? null, toJson(input.expectedClaimTypes ?? []),
          toJson(input.preferredSourceTypes ?? []), toJson(input.prohibitedEvidence ?? []),
          toJson(input.requiredComparisons ?? []), toJson(input.requiredCalculations ?? []),
          toJson(input.contradictionTargets ?? []), toJson(input.failureConditions ?? []),
          input.uncertaintyTolerance ?? null, input.priority ?? 5, input.estimatedEffort ?? null,
          input.maxRepairs ?? 2, input.splitFromId ?? null,
          input.repairPlan ? toJson(input.repairPlan) : null, input.archiveMarker ?? null, ts, ts],
      );
    }
  });
  /*
   * Settled only now that the fragments exist, so a created fragment counts for
   * ever and a crash before this point leaves the reservations HELD to expire
   * and refund themselves. Left HELD they stopped counting after their TTL,
   * which handed a capped goal back every fragment it had already created.
   */
  for (const reservationId of charge.reservationIds) await settleReservation(reservationId);
  for (const id of ids) await gate.bindArtifact('SPECIFICATION', `${gate.FRAGMENT_STAMP}${id}`, [], gate.RESEARCH_INTENT);
  return (await rowsByIds<ResearchFragmentRow>('research_fragments', ids)).map(mapFragment);
}

export async function getFragment(id: string): Promise<ResearchFragment | null> {
  const row = await getDb().get<ResearchFragmentRow>('SELECT * FROM research_fragments WHERE id = ?', [id]);
  return row ? mapFragment(row) : null;
}

export async function listFragments(orchestrationId: string): Promise<ResearchFragment[]> {
  return (await getDb().all<ResearchFragmentRow>(
      'SELECT * FROM research_fragments WHERE orchestration_id = ? ORDER BY fragment_index, attempt, rowid',
      [orchestrationId],
    ))
    .map(mapFragment);
}

/**
 * The live fragment for each key: the newest attempt, which is the one whose
 * verdict counts. Earlier attempts stay in the table as failure history.
 */
export async function currentFragments(orchestrationId: string): Promise<ResearchFragment[]> {
  const byKey = new Map<string, ResearchFragment>();
  for (const fragment of await listFragments(orchestrationId)) {
    const existing = byKey.get(fragment.fragmentKey);
    if (!existing || fragment.attempt >= existing.attempt) byKey.set(fragment.fragmentKey, fragment);
  }
  return [...byKey.values()].sort((a, b) => a.fragmentIndex - b.fragmentIndex);
}

export interface UpdateFragmentInput {
  status?: FragmentStatus;
  integrityVerdict?: IntegrityVerdict | null;
  sufficiencyVerdict?: SufficiencyVerdict | null;
  verdictDetail?: unknown;
  blockedReason?: string | null;
  queuedAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  acceptedAt?: string | null;
  cancelledReason?: string | null;
  /**
   * When a deferred repair is due back.
   *
   * The packet runner's empty-queue invariant accepts `AWAITING_REPAIR` on one
   * of two proofs: claimable repair work, or this — a durable record of when
   * the fragment returns. No production path sets it today, because every
   * repair the runner plans is minted immediately, so in practice an
   * `AWAITING_REPAIR` packet with an empty queue always becomes `NEEDS_HUMAN`.
   * It is writable so the second half of that contract is expressible and
   * provable rather than an unreachable branch that merely looks like a rule.
   */
  nextRetryAt?: string | null;
  /**
   * The repair ceiling, raised — never the attempt counter, which is history.
   *
   * Writable so `surfaceRecovery.ts` can authorise a further attempt at a
   * fragment whose budget was spent on an execution-surface failure rather than
   * on the research. §5: the failed attempts stay exactly where they are and the
   * new one is numbered after them.
   */
  maxRepairs?: number;
  /**
   * Overrides for the stored block cause. Almost never supplied: a BLOCKED
   * write derives both from the reason and verdict it carries (or the row's
   * own, when the patch does not carry them), so no write site can forget them.
   */
  blockCause?: string | null;
  blockHost?: string | null;
}

/**
 * The block cause a BLOCKED write stores, in the same UPDATE that blocks.
 *
 * Every BLOCKED write goes through `updateFragment`, so this is the one place
 * the column is written. Nine call sites guarded one at a time is the
 * arrangement this codebase has recorded as one forgotten filter away from
 * being skipped. Leaving BLOCKED clears both columns, so a non-null cause
 * always means the fragment is blocked now. `classifyBlock` stays the single
 * classifier; nothing here judges anything it did not already judge.
 */
async function blockColumnsFor(
  id: string,
  patch: UpdateFragmentInput,
): Promise<{ block_cause?: string | null; block_host?: string | null }> {
  if (patch.status === undefined) return {};
  if (patch.status !== 'BLOCKED') return { block_cause: null, block_host: null };
  const { classifyBlock, blockHostFor, BLOCK_CAUSES } = await import('../services/research/gate.ts');
  let blockedReason = patch.blockedReason;
  let verdictDetail = patch.verdictDetail;
  if (blockedReason === undefined || verdictDetail === undefined) {
    const row = await getDb().get<{ blocked_reason: string | null; verdict_detail: string | null }>(
      'SELECT blocked_reason, verdict_detail FROM research_fragments WHERE id = ?',
      [id],
    );
    if (blockedReason === undefined) blockedReason = row?.blocked_reason ?? null;
    if (verdictDetail === undefined) verdictDetail = parseJson<unknown>(row?.verdict_detail ?? null, null);
  }
  const input = { blockedReason: blockedReason ?? null, verdictDetail: verdictDetail ?? null };
  const supplied =
    patch.blockCause && (BLOCK_CAUSES as readonly string[]).includes(patch.blockCause)
      ? (patch.blockCause as (typeof BLOCK_CAUSES)[number])
      : null;
  const cause = supplied ?? classifyBlock(input);
  const host = patch.blockHost !== undefined ? patch.blockHost : blockHostFor({ ...input, cause });
  return { block_cause: cause, block_host: host };
}

export async function updateFragment(id: string, patch: UpdateFragmentInput): Promise<ResearchFragment | null> {
  const blockColumns = await blockColumnsFor(id, patch);
  const { clause, values } = buildUpdate({
    ...blockColumns,
    status: patch.status,
    integrity_verdict: patch.integrityVerdict,
    sufficiency_verdict: patch.sufficiencyVerdict,
    verdict_detail: patch.verdictDetail === undefined ? undefined : toJson(patch.verdictDetail),
    blocked_reason: patch.blockedReason,
    queued_at: patch.queuedAt,
    started_at: patch.startedAt,
    completed_at: patch.completedAt,
    accepted_at: patch.acceptedAt,
    cancelled_reason: patch.cancelledReason,
    next_retry_at: patch.nextRetryAt,
    max_repairs: patch.maxRepairs,
  });
  if (!clause) return getFragment(id);
  await getDb().run(`UPDATE research_fragments SET ${clause}, updated_at = ? WHERE id = ?`, [
    ...(values as never[]),
    nowIso(),
    id,
  ]);
  // A fragment's status is part of what makes its claims' shared findings eligible.
  if (patch.status !== undefined) await touchSharedFindingsForFragment(id);
  return getFragment(id);
}

// ---------------------------------------------------------------------------
// Passes
// ---------------------------------------------------------------------------

export interface StartPassInput {
  orchestrationId: string;
  fragmentId?: string | null;
  passKey: ResearchPassKey;
  ordinal: number;
  attempt?: number;
  provider: string;
  model?: string | null;
  prompt: string;
  promptSha256: string;
  /**
   * Which execution produced this pass.
   *
   * Recorded so audit independence is a fact about *where a pass ran* rather
   * than about the role name its submitter claimed. Every field is nullable
   * because a pass Brain ran against a provider itself has no worker, Routine
   * or account — and because a worker whose Routine is not yet bound has an
   * unknown lineage. `checkIndependence` treats unknown as a violation rather
   * than as a pass, which is the safe direction and the reason nothing here
   * invents a value to fill the column.
   */
  executorWorkerId?: string | null;
  executorRoutineId?: string | null;
  executorAccountId?: string | null;
  executorSessionRef?: string | null;
}

/** Written before the provider is called: an unanswered pass is still a fact. */
export async function startPass(input: StartPassInput): Promise<ResearchPass> {
  const id = newId('rps');
  await getDb().run(
    `INSERT INTO research_passes (id, orchestration_id, fragment_id, pass_key, ordinal, attempt,
       status, provider, model, prompt, prompt_sha256, started_at,
       executor_worker_id, executor_routine_id, executor_account_id, executor_session_ref)
     VALUES (?, ?, ?, ?, ?, ?, 'RUNNING', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, input.orchestrationId, input.fragmentId ?? null, input.passKey, input.ordinal,
      input.attempt ?? 1, input.provider, input.model ?? null, input.prompt, input.promptSha256,
      nowIso(),
      input.executorWorkerId ?? null, input.executorRoutineId ?? null,
      input.executorAccountId ?? null, input.executorSessionRef ?? null],
  );
  return (await getPass(id))!;
}

export interface FinishPassInput {
  status: ResearchPassStatus;
  rawResponse?: string | null;
  parsed?: unknown;
  error?: string | null;
  jobId?: string | null;
  durationMs?: number | null;
}

export async function finishPass(id: string, input: FinishPassInput): Promise<ResearchPass | null> {
  await getDb().run(
    `UPDATE research_passes
        SET status = ?, raw_response = ?, parsed = ?, error = ?, job_id = ?,
            completed_at = ?, duration_ms = ?
      WHERE id = ?`,
    [input.status, input.rawResponse ?? null,
      input.parsed === undefined ? null : toJson(input.parsed), input.error ?? null,
      input.jobId ?? null, nowIso(), input.durationMs ?? null, id],
  );
  return getPass(id);
}

export async function getPass(id: string): Promise<ResearchPass | null> {
  const row = await getDb().get<ResearchPassRow>('SELECT * FROM research_passes WHERE id = ?', [id]);
  return row ? mapPass(row) : null;
}

export async function listPasses(orchestrationId: string): Promise<ResearchPass[]> {
  return (await getDb().all<ResearchPassRow>(
      'SELECT * FROM research_passes WHERE orchestration_id = ? ORDER BY ordinal, attempt, rowid',
      [orchestrationId],
    ))
    .map(mapPass);
}

/**
 * The successful result of one pass, if it has one.
 *
 * This is what makes resumption possible: a pass that already completed is never
 * asked again, on a resume or a repair.
 */
export async function completedPass(
  orchestrationId: string,
  passKey: ResearchPassKey,
  fragmentId: string | null = null,
): Promise<ResearchPass | null> {
  const row = await getDb().get<ResearchPassRow>(
    `SELECT * FROM research_passes
      WHERE orchestration_id = ? AND pass_key = ? AND status = 'COMPLETE'
        -- Null-safe equality: a pass with no fragment is matched by passing
        -- null, where a plain equality would silently never match it. Spelled
        -- the standard way rather than SQLite's IS, which Postgres rejects.
        AND fragment_id IS NOT DISTINCT FROM ?
      ORDER BY attempt DESC, rowid DESC LIMIT 1`,
    [orchestrationId, passKey, fragmentId],
  );
  return row ? mapPass(row) : null;
}

export async function listPassesForFragment(fragmentId: string): Promise<ResearchPass[]> {
  return (await getDb().all<ResearchPassRow>(
      'SELECT * FROM research_passes WHERE fragment_id = ? ORDER BY ordinal, attempt, rowid',
      [fragmentId],
    ))
    .map(mapPass);
}

/** Mark whatever was left running by a dead process, so nothing reads as in flight. */
export async function abandonRunningPasses(orchestrationId: string, error: string): Promise<number> {
  const running = await getDb().all<{ id: string }>(
    "SELECT id FROM research_passes WHERE orchestration_id = ? AND status = 'RUNNING'",
    [orchestrationId],
  );
  if (running.length === 0) return 0;
  await getDb().run(
    `UPDATE research_passes SET status = 'FAILED', error = ?, completed_at = ?
      WHERE orchestration_id = ? AND status = 'RUNNING'`,
    [error, nowIso(), orchestrationId],
  );
  return running.length;
}

// ---------------------------------------------------------------------------
// Claims
// ---------------------------------------------------------------------------

export interface InsertClaimInput {
  /** The route the claim is about, as the worker named it (migration 163/154). */
  route?: string | null;
  /** Whether the worker could actually read the source. Defaults to RETRIEVED. */
  retrievalState?: RetrievalState;
  orchestrationId: string;
  fragmentId: string | null;
  passId: string | null;
  passKey: ResearchPassKey;
  claim: string;
  sourceUrl: string | null;
  sourceTitle: string | null;
  sourcePublisher: string | null;
  sourceDate: string | null;
  evidenceExcerpt: string | null;
  evidenceLocator: string | null;
  evidenceLane: string | null;
  /** The kind of opening this claim establishes, from the closed set, or null. */
  opportunitySignal?: OpportunitySignal | null;
  /** How the claim says money would be made from that opening, or null. */
  monetizationMethod?: MonetizationMethod | null;
  closesOn?: string | null;
  /** How the figure was measured, its sample, its limits, its window and what would void it (W-11). */
  measurementMethod?: string | null;
  sampleSize?: number | null;
  limitations?: string | null;
  validUntil?: string | null;
  invalidatedBy?: string | null;
  /** The structural fact about an industry it establishes, or null. */
  structuralFinding?: StructuralFinding | null;
  /** What the finding is about: a name, or a value from that kind's own set. */
  structuralSubject?: string | null;
  /** For a restructuring, the requirement it answers. */
  structuralQualifier?: string | null;
  /** A published capital figure in minor units, or null for unknown. */
  structuralAmountCents?: number | null;
  /** What it establishes about who or what produces work of this kind, or null. */
  laborFinding?: LaborFinding | null;
  /** Which reason, which channel, or what the source says performs the work. */
  laborSubject?: string | null;
  /** The basis a sourcing channel's rate is quoted on. */
  laborQualifier?: string | null;
  /** A published rate in minor units, or null for unknown. */
  laborRateCents?: number | null;
  capabilityFinding?: string | null;
  capabilitySubject?: string | null;
  capabilityObservedOn?: string | null;
  capabilityQualifier?: string | null;
  capabilityAmountLowMinor?: number | null;
  capabilityAmountHighMinor?: number | null;
  capabilityCurrency?: string | null;
  capabilityBasis?: string | null;
  /** What this claim establishes about a cross-border transaction, or null. */
  dealFinding?: DealFinding | null;
  /** What that finding names: the organisation, the requirement, the cost line. */
  dealSubject?: string | null;
  /** Which class of equipment, as the source writes it. */
  dealEquipment?: string | null;
  /** The market a requirement applies in. */
  dealJurisdiction?: string | null;
  /** The closed-set value: a compliance layer, a cost component, a structure. */
  dealValue?: string | null;
  /** The figure on a cost component, in minor units. */
  dealAmountCents?: number | null;
  /** Which currency that figure is in, as the source published it. */
  dealCurrency?: string | null;
  /** What this claim establishes about the puzzle trade, or null. */
  puzzleFinding?: PuzzleFinding | null;
  /** What that finding names: the buyer, the channel, the supplier, the cost line. */
  puzzleSubject?: string | null;
  /** Which kind of puzzle, as the source writes it. */
  puzzleFormat?: string | null;
  /** Which kind of product a figure is about. Required on both economic findings. */
  puzzleProductClass?: PuzzleProductClass | null;
  /** The closed-set value: a revenue line, a cost line, or a kind of rights rule. */
  puzzleValue?: string | null;
  /** The figure, in minor units. A published zero is a figure and is stored as 0. */
  puzzleAmountCents?: number | null;
  /** Which currency that figure is in, as the source published it. */
  puzzleCurrency?: string | null;
  retrievedAt: string | null;
  confidence: number;
  contradictionState?: ContradictionState;
  contradictionNote?: string | null;
  validationState: ClaimValidationState;
  validationDetail: string | null;
  sourced: boolean;
  derived?: boolean;
  derivedFrom?: string[];
  accepted?: boolean;
  rejectionReason?: string | null;
  scopeMatch?: unknown;
  claimType?: ClaimType;
  sourceGroup?: string | null;
  primarySource?: boolean;
  geography?: string | null;
  timeframe?: string | null;
  population?: string | null;
  definition?: string | null;
  requirementIds?: string[];
  jobId?: string | null;
  contentHash: string;
}

export async function insertClaims(inputs: InsertClaimInput[]): Promise<ResearchClaim[]> {
  if (inputs.length === 0) return [];
  const db = getDb();
  const ts = nowIso();
  const ids: string[] = [];
  await db.transaction(async () => {
    for (const input of inputs) {
      const id = newId('clm');
      ids.push(id);
      await db.run(
        `INSERT INTO research_claims (id, orchestration_id, fragment_id, pass_id, pass_key, claim,
           source_url, source_title, source_publisher, source_date, evidence_excerpt,
           evidence_locator, evidence_lane, opportunity_signal, monetization_method, closes_on, route,
           structural_finding,
           structural_subject, structural_qualifier, structural_amount_cents,
           labor_finding, labor_subject, labor_qualifier, labor_rate_cents,
           capability_finding, capability_subject, capability_observed_on,
           capability_qualifier, capability_amount_low_minor, capability_amount_high_minor,
           capability_currency, capability_basis,
           deal_finding, deal_subject, deal_equipment, deal_jurisdiction, deal_value,
           deal_amount_cents, deal_currency,
           puzzle_finding, puzzle_subject, puzzle_format, puzzle_product_class,
           puzzle_value, puzzle_amount_cents, puzzle_currency,
           retrieved_at, confidence,
           contradiction_state,
           contradiction_note, validation_state, validation_detail, sourced, derived, derived_from,
           accepted, rejection_reason, scope_match, claim_type, source_group, primary_source,
           geography, timeframe, population, definition, requirement_ids, job_id,
           content_hash, retrieval_state, created_at,
           measurement_method, sample_size, limitations, valid_until, invalidated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                 ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                 ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                 ?, ?, ?, ?, ?)`,
        [id, input.orchestrationId, input.fragmentId, input.passId, input.passKey, input.claim,
          input.sourceUrl, input.sourceTitle, input.sourcePublisher, input.sourceDate,
          input.evidenceExcerpt, input.evidenceLocator, input.evidenceLane,
          input.opportunitySignal ?? null,
          input.monetizationMethod ?? null,
          input.closesOn ?? null,
          input.route ?? null,
          input.structuralFinding ?? null, input.structuralSubject ?? null,
          input.structuralQualifier ?? null, input.structuralAmountCents ?? null,
          input.laborFinding ?? null, input.laborSubject ?? null,
          input.laborQualifier ?? null, input.laborRateCents ?? null,
          input.capabilityFinding ?? null, input.capabilitySubject ?? null,
          input.capabilityObservedOn ?? null,
          input.capabilityQualifier ?? null,
          input.capabilityAmountLowMinor ?? null, input.capabilityAmountHighMinor ?? null,
          input.capabilityCurrency ?? null, input.capabilityBasis ?? null,
          input.dealFinding ?? null, input.dealSubject ?? null, input.dealEquipment ?? null,
          input.dealJurisdiction ?? null, input.dealValue ?? null,
          input.dealAmountCents ?? null, input.dealCurrency ?? null,
          input.puzzleFinding ?? null, input.puzzleSubject ?? null,
          input.puzzleFormat ?? null, input.puzzleProductClass ?? null,
          input.puzzleValue ?? null, input.puzzleAmountCents ?? null,
          input.puzzleCurrency ?? null,
          input.retrievedAt,
          input.confidence,
          input.contradictionState ?? 'UNCHALLENGED', input.contradictionNote ?? null,
          input.validationState, input.validationDetail, fromBool(input.sourced),
          fromBool(input.derived ?? false), toJson(input.derivedFrom ?? []),
          fromBool(input.accepted ?? false), input.rejectionReason ?? null,
          input.scopeMatch === undefined ? null : toJson(input.scopeMatch),
          input.claimType ?? 'SOURCED_FACT', input.sourceGroup ?? null,
          fromBool(input.primarySource ?? false), input.geography ?? null, input.timeframe ?? null,
          input.population ?? null, input.definition ?? null, toJson(input.requirementIds ?? []),
          input.jobId ?? null, input.contentHash, input.retrievalState ?? 'RETRIEVED', ts,
          input.measurementMethod ?? null, input.sampleSize ?? null, input.limitations ?? null,
          input.validUntil ?? null, input.invalidatedBy ?? null],
      );
    }
  });
  return claimsByIds(ids);
}

/**
 * Rows by id, in the ids' order, in one statement per 200 ids.
 *
 * Reading each new row back with its own query, all at once, was one pool
 * checkout per row: a free-lane submission of forty claims queued forty
 * callers, and with two dozen slots submitting, production read "8/8
 * connection(s) in use, 468 caller(s) waiting" (2026-11-05 19:36Z) while
 * health checks failed and every job's next statement timed out.
 */
async function rowsByIds<R extends { id: string }>(table: string, ids: readonly string[]): Promise<R[]> {
  const byId = new Map<string, R>();
  for (let at = 0; at < ids.length; at += 200) {
    const chunk = ids.slice(at, at + 200);
    for (const row of await getDb().all<R>(`SELECT * FROM ${table} WHERE id IN (${chunk.map(() => '?').join(', ')})`, chunk)) byId.set(row.id, row);
  }
  return ids.map((id) => byId.get(id)).filter((row): row is R => row !== undefined);
}

export async function claimsByIds(ids: readonly string[]): Promise<ResearchClaim[]> {
  return (await rowsByIds<ResearchClaimRow>('research_claims', ids)).map(mapClaim);
}

/** The source URL of every claim a project's openings were filed from, in one statement. */
export async function sourceUrlsForProject(projectId: string): Promise<Map<string, string | null>> {
  const rows = await getDb().all<{ id: string; source_url: string | null }>(
    `SELECT c.id, c.source_url FROM research_claims c
      WHERE c.id IN (SELECT o.source_claim_id FROM cash_opportunities o WHERE o.project_id = ? AND o.source_claim_id IS NOT NULL)`,
    [projectId],
  );
  return new Map(rows.map((row) => [row.id, row.source_url]));
}

/**
 * The gated, sourced evidence a project holds, newest first, at most `limit`:
 * every accepted claim with a source that was actually read. This is what a
 * goal's research has established so far — discovery rounds, deep dives and
 * path questions alike — and what its route proposer reasons from
 * (`goals/routeProposal.ts` `routeFindings`). An unread source is not a
 * finding.
 */
export async function projectEvidenceClaims(projectId: string, limit: number): Promise<ResearchClaim[]> {
  const rows = await getDb().all<ResearchClaimRow>(
    `SELECT c.* FROM research_claims c
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1
        AND c.source_url IS NOT NULL
        AND COALESCE(c.retrieval_state, 'RETRIEVED') = 'RETRIEVED'
        AND COALESCE(c.contradiction_state, 'UNCHALLENGED') <> 'REFUTED'
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT ?`,
    [projectId, Math.max(1, Math.trunc(limit))],
  );
  return rows.map(mapClaim);
}

/**
 * How many gated, read claims a project holds: the count `projectEvidenceClaims`
 * would list without a limit. One aggregate, so a goal pass that only needs to
 * know whether research came back since its last ask reads no claim rows.
 */
export async function projectEvidenceClaimCount(projectId: string): Promise<number> {
  const row = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM research_claims c
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1
        AND c.source_url IS NOT NULL
        AND COALESCE(c.retrieval_state, 'RETRIEVED') = 'RETRIEVED'
        AND COALESCE(c.contradiction_state, 'UNCHALLENGED') <> 'REFUTED'`,
    [projectId],
  );
  return Number(row?.n ?? 0);
}

/**
 * Gated UNIT_ECONOMIC claims of a project with a declared figure that no
 * construction fact names yet, by id after `afterId`, at most `limit` (F3
 * back-fill). Any orchestration, not only a kernel round's: what research
 * already established is filed, never re-asked.
 */
export async function unfiledUnitEconomicClaims(projectId: string, afterId: string, limit: number): Promise<ResearchClaim[]> {
  const rows = await getDb().all<ResearchClaimRow>(
    `SELECT c.* FROM research_claims c
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1
        AND c.structural_finding = 'UNIT_ECONOMIC'
        AND c.structural_amount_cents IS NOT NULL
        AND c.id > ?
        AND NOT EXISTS (SELECT 1 FROM construction_facts f WHERE f.source_claim_id = c.id)
      ORDER BY c.id
      LIMIT ?`,
    [projectId, afterId, Math.max(1, Math.trunc(limit))],
  );
  return rows.map(mapClaim);
}

/**
 * Gated, sourced claims that answer a goal's price question (a `goal-price-`
 * need's idea, or a `price:` causal scope, as `goalPriceIdeasOfClaims` reads
 * them) and declared no figure — no UNIT_ECONOMIC finding with an amount, so
 * `unfiledUnitEconomicClaims` never reads them — and that no construction
 * fact names yet, by claim id after `afterId`, at most `limit`. Production
 * 2026-11-25: 19 accepted answers in lane `economics` stating prices in prose
 * ("$30–$120 per recipient"), both needs still OPEN.
 */
export async function undeclaredGoalPriceClaims(projectId: string, afterId: string, limit: number): Promise<ResearchClaim[]> {
  const rows = await getDb().all<ResearchClaimRow>(
    `SELECT c.* FROM research_claims c
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1 AND c.source_url IS NOT NULL
        AND NOT (COALESCE(c.structural_finding, '') = 'UNIT_ECONOMIC' AND c.structural_amount_cents IS NOT NULL)
        AND c.id > ?
        AND NOT EXISTS (SELECT 1 FROM construction_facts f WHERE f.source_claim_id = c.id)
        AND EXISTS (SELECT 1 FROM russell_missions m JOIN russell_candidates k ON k.id = m.candidate_id
                     WHERE m.orchestration_id = c.orchestration_id AND k.project_id = ?
                       AND (k.id IN (SELECT n.candidate_id FROM cash_needs n WHERE n.project_id = ? AND n.request_key LIKE ? AND n.candidate_id IS NOT NULL)
                            OR k.statement LIKE ?))
      ORDER BY c.id
      LIMIT ?`,
    [projectId, afterId, projectId, projectId, 'goal-price-%', 'For causal graph price:%', Math.max(1, Math.trunc(limit))],
  );
  return rows.map(mapClaim);
}

/**
 * The research idea each claim answered, when that idea is a question Brain
 * asked about one buyer population's price (a goal's `goal-price-` need,
 * `sendPortfolioNeeds`): claim → its orchestration → the mission run on it →
 * the mission's idea, which a `goal-price-` need points at, or pointed at
 * before it was asked again (`replaceNeedCandidate` moves the need to a fresh
 * idea; the old one keeps its title and statement, and its claims are still
 * answers to the same question). The idea's title and statement are returned
 * as the need wrote them; the population is read from them by the owner of
 * that wording (`goalPriceQuestionOf`, goals/goalWork.ts). One idea per claim,
 * the oldest, so a replay reads the same one.
 */
export async function goalPriceIdeasOfClaims(projectId: string, claimIds: readonly string[]): Promise<Map<string, { candidateId: string; title: string; statement: string }>> {
  const out = new Map<string, { candidateId: string; title: string; statement: string }>();
  for (let at = 0; at < claimIds.length; at += 200) {
    const chunk = claimIds.slice(at, at + 200);
    if (chunk.length === 0) continue;
    const rows = await getDb().all<{ claim_id: string; candidate_id: string; title: string; statement: string; created_at: string }>(
      `SELECT c.id AS claim_id, k.id AS candidate_id, k.title, k.statement, k.created_at
         FROM research_claims c
         JOIN russell_missions m ON m.orchestration_id = c.orchestration_id
         JOIN russell_candidates k ON k.id = m.candidate_id
        WHERE c.id IN (${chunk.map(() => '?').join(', ')})
          AND k.project_id = ?
          AND (k.id IN (SELECT n.candidate_id FROM cash_needs n WHERE n.project_id = ? AND n.request_key LIKE ? AND n.candidate_id IS NOT NULL)
               OR k.statement LIKE ?)
        ORDER BY k.created_at, k.id`,
      [...chunk, projectId, projectId, 'goal-price-%', 'For causal graph price:%'],
    );
    for (const row of rows) if (!out.has(row.claim_id)) out.set(row.claim_id, { candidateId: row.candidate_id, title: row.title, statement: row.statement });
  }
  return out;
}

/**
 * Gated (accepted), sourced claims that answer a research idea Brain opened
 * in one causal graph scope (`sendNeeds` writes `For causal graph <scope>,
 * establish from sourced evidence: …` as the idea's statement): claim → its
 * orchestration → the mission run on it → that idea. Each claim once, with
 * the oldest idea it answered, so a replay reads the same one. The caller
 * reads which question the idea asked from the idea's own wording
 * (`restructureQuestionOf`), never from the researcher's labelling.
 * `scopePrefix` is matched literally (LIKE narrows, `startsWith` decides).
 */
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

/**
 * Gated, sourced claims a goal's constructed-arrangement round produced
 * (`goal-<goal>-mx-<key>`, in any state) that declare no structural finding
 * and that no construction fact names yet, with the round's bucket, by claim
 * id after `afterId`, at most `limit` (the back-fill's third source). The
 * round need not be settled: a claim is gated when it is accepted, and its
 * round may never file a report.
 */
export async function unfiledConstructedRoundClaims(projectId: string, afterId: string, limit: number): Promise<{ claim: ResearchClaim; bucketId: string }[]> {
  /*
   * One row per claim before LIMIT counts it (B1g): joining the rounds made a
   * claim one row per mission and round its orchestration is linked to, and the
   * duplicates were dropped after LIMIT had counted them, so a pass read fewer
   * than `limit` claims. The claim is selected once (`IN`), and its round is
   * one bucket chosen in the statement — the least, so an arrangement's 12-hex
   * key sorts before a pathway round's `pw…` when both asked it.
   */
  const rows = await getDb().all<ResearchClaimRow & { round_bucket_id: string }>(
    `SELECT c.*,
            (SELECT MIN(r.bucket_id) FROM russell_missions m
               JOIN cash_discovery_rounds r ON r.candidate_id = m.candidate_id
              WHERE m.orchestration_id = c.orchestration_id AND r.project_id = ? AND r.bucket_id LIKE ?) AS round_bucket_id
       FROM research_claims c
      WHERE c.orchestration_id IN (
              SELECT m.orchestration_id FROM russell_missions m
                JOIN cash_discovery_rounds r ON r.candidate_id = m.candidate_id
               WHERE r.project_id = ? AND r.bucket_id LIKE ? AND m.orchestration_id IS NOT NULL)
        AND c.accepted = 1 AND c.source_url IS NOT NULL AND c.structural_finding IS NULL
        AND c.id > ?
        AND NOT EXISTS (SELECT 1 FROM construction_facts f WHERE f.source_claim_id = c.id)
      ORDER BY c.id
      LIMIT ?`,
    [projectId, 'goal-%-mx-%', projectId, 'goal-%-mx-%', afterId, Math.max(1, Math.trunc(limit))],
  );
  return rows.map((row) => ({ claim: mapClaim(row), bucketId: row.round_bucket_id }));
}

/**
 * The constructed-arrangement round each claim answered (the same choice
 * `unfiledConstructedRoundClaims` makes), for claims already filed: a fact's
 * meaning depends on which side of that arrangement its claim priced.
 */
export async function constructedRoundBuckets(projectId: string, claimIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (claimIds.length === 0) return out;
  const rows = await getDb().all<{ id: string; round_bucket_id: string | null }>(
    `SELECT c.id,
            (SELECT MIN(r.bucket_id) FROM russell_missions m
               JOIN cash_discovery_rounds r ON r.candidate_id = m.candidate_id
              WHERE m.orchestration_id = c.orchestration_id AND r.project_id = ? AND r.bucket_id LIKE ?) AS round_bucket_id
       FROM research_claims c
      WHERE c.id IN (${claimIds.map(() => '?').join(', ')})`,
    [projectId, 'goal-%-mx-%', ...claimIds],
  );
  for (const row of rows) if (row.round_bucket_id) out.set(row.id, row.round_bucket_id);
  return out;
}

export async function getClaim(id: string): Promise<ResearchClaim | null> {
  const row = await getDb().get<ResearchClaimRow>('SELECT * FROM research_claims WHERE id = ?', [id]);
  return row ? mapClaim(row) : null;
}

/**
 * Where each claim came from, in one statement: the source URL, publisher and
 * date. Quantitative inference uses these as the lineage that decides whether
 * two observations share data (§79), so it reads them in a batch rather than
 * one claim at a time.
 */
/** What the quant layer reads about a claim's source and how long it holds (W-11/W-12). */
export interface ClaimSource {
  sourceUrl: string | null;
  sourcePublisher: string | null;
  sourceDate: string | null;
  measurementMethod?: string | null;
  sampleSize?: number | null;
  validUntil?: string | null;
  invalidatedBy?: string | null;
  invalidationMetAt?: string | null;
  invalidationNote?: string | null;
}

export async function claimSources(ids: string[]): Promise<Map<string, ClaimSource>> {
  const out = new Map<string, ClaimSource>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 200) {
    const batch = unique.slice(i, i + 200);
    const rows = await getDb().all<{
      id: string; source_url: string | null; source_publisher: string | null; source_date: string | null;
      measurement_method: string | null; sample_size: number | null; valid_until: string | null;
      invalidated_by: string | null; invalidation_met_at: string | null; invalidation_note: string | null;
    }>(
      `SELECT id, source_url, source_publisher, source_date, measurement_method, sample_size, valid_until,
              invalidated_by, invalidation_met_at, invalidation_note
         FROM research_claims WHERE id IN (${batch.map(() => '?').join(', ')})`,
      batch,
    );
    for (const row of rows) {
      out.set(row.id, {
        sourceUrl: row.source_url,
        sourcePublisher: row.source_publisher,
        sourceDate: row.source_date,
        measurementMethod: row.measurement_method,
        sampleSize: row.sample_size === null ? null : Number(row.sample_size),
        validUntil: row.valid_until,
        invalidatedBy: row.invalidated_by,
        invalidationMetAt: row.invalidation_met_at,
        invalidationNote: row.invalidation_note,
      });
    }
  }
  return out;
}

/**
 * Record that a claim's declared `invalidated_by` condition has been met (W-12).
 *
 * Only the two invalidation columns move. The claim, its figure and its source
 * stay exactly as first recorded — historical evidence is retained with its
 * time context and never deleted; the pooler excludes it with this reason.
 * Refused (null) for a claim that declared no condition, because "met" has
 * nothing to be about there.
 */
export async function recordClaimInvalidationMet(id: string, note: string, at: string = nowIso()): Promise<ResearchClaim | null> {
  const result = await getDb().run(
    'UPDATE research_claims SET invalidation_met_at = ?, invalidation_note = ? WHERE id = ? AND invalidated_by IS NOT NULL',
    [at, note, id],
  );
  if (result.changes === 0) return null;
  return getClaim(id);
}

export async function listClaimsForFragment(fragmentId: string): Promise<ResearchClaim[]> {
  return (await getDb().all<ResearchClaimRow>(
      'SELECT * FROM research_claims WHERE fragment_id = ? ORDER BY created_at, rowid',
      [fragmentId],
    ))
    .map(mapClaim);
}

/** One free-lane model's research claims, as `claimQualityByModel` counts them. */
export interface ModelClaimQuality {
  /** The `FREE_LANE_ITEM` event's reason, `model <slot>`. */
  reason: string | null;
  claims: number;
  sourced: number;
  refuted: number;
  accepted: number;
  acceptedRefuted: number;
}

/**
 * The claims on the fragments each free-lane model submitted, for a window
 * that ends now — counted where the evidence gate ruled in the window, not
 * only where the claim was written in it.
 *
 * A claim is stored at submission and judged later, by a separate
 * verification item, and on the free lane that later is often the next hour
 * (production, 2026-11-18: the GPU's 16 claims were submitted 15:22–15:24Z and
 * all 16 accepted at 16:25Z). Windowed by submission alone, the hourly report
 * read them as unjudged in the first hour and did not see them in the second,
 * so it printed "no accepted GPU claims" for two hours in which every GPU
 * claim the gate judged was accepted. A fragment counts when its submission or
 * its gate (`completed_at`, which `gateFragment` writes with the verdict) falls
 * in the window; a submission older than `lookbackHours` is not looked for.
 * Each claim counts once per model however many times its fragment was
 * submitted.
 */
export async function claimQualityByModel(since: string, lookbackHours = 24): Promise<ModelClaimQuality[]> {
  const earliest = new Date(Date.parse(since) - lookbackHours * 3_600_000).toISOString();
  const rows = await getDb().all<{
    reason: string | null; claims: number | string; sourced: number | string | null; refuted: number | string | null;
    accepted: number | string | null; accepted_refuted: number | string | null;
  }>(
    `SELECT one.reason AS reason, COUNT(*) AS claims,
            SUM(CASE WHEN one.sourced = 1 THEN 1 ELSE 0 END) AS sourced,
            SUM(CASE WHEN one.contradiction_state = 'REFUTED' THEN 1 ELSE 0 END) AS refuted,
            SUM(CASE WHEN one.accepted = 1 THEN 1 ELSE 0 END) AS accepted,
            SUM(CASE WHEN one.accepted = 1 AND one.contradiction_state = 'REFUTED' THEN 1 ELSE 0 END) AS accepted_refuted
       FROM (SELECT DISTINCT e.reason AS reason, c.id AS id, c.sourced AS sourced,
                    c.contradiction_state AS contradiction_state, c.accepted AS accepted
               FROM bin_events e
               JOIN work_items w ON w.id = e.work_item_id
               JOIN research_fragments f ON f.id = w.fragment_id
               JOIN research_claims c ON c.fragment_id = f.id
              WHERE e.event_type = 'FREE_LANE_ITEM' AND e.outcome = 'SUBMITTED'
                AND e.workload_class = 'RESEARCH_FRAGMENT' AND e.at >= ?
                AND (e.at >= ? OR f.completed_at >= ?)) one
      GROUP BY one.reason`,
    [earliest, since, since],
  );
  return rows.map((row) => ({
    reason: row.reason,
    claims: Number(row.claims),
    sourced: Number(row.sourced ?? 0),
    refuted: Number(row.refuted ?? 0),
    accepted: Number(row.accepted ?? 0),
    acceptedRefuted: Number(row.accepted_refuted ?? 0),
  }));
}

/**
 * The claims a synthesis is allowed to see.
 *
 * Accepted claims from accepted fragments, and nothing else. A rejected claim
 * cannot re-enter through a later pass, which is the whole point of deciding
 * acceptance at the fragment gate rather than at synthesis time.
 */
export async function acceptedClaims(orchestrationId: string): Promise<ResearchClaim[]> {
  return (await getDb().all<ResearchClaimRow>(
      `SELECT c.* FROM research_claims c
         JOIN research_fragments f ON f.id = c.fragment_id
        WHERE c.orchestration_id = ? AND c.accepted = 1 AND f.status = 'ACCEPTED'
        ORDER BY f.fragment_index, c.created_at, c.rowid`,
      [orchestrationId],
    ))
    .map(mapClaim);
}

/**
 * The claims a report may cite, and why that is a wider set than `acceptedClaims`.
 *
 * `acceptedClaims` answers "which claims belong to fragments that met their
 * bar", and three callers on the in-process path depend on exactly that. This
 * answers a different question: **which gated evidence does this packet
 * actually hold.**
 *
 * The difference cost the first live packet most of its research. Three
 * fragments recorded `integrity PASS` — their surviving claims had a canonical
 * URL, a verified supporting passage and matching scope — and fell short only
 * on coverage, which is a statement about the *question* being incompletely
 * answered, not about the claims being unsound. Because the report could only
 * cite claims from ACCEPTED fragments, every one of those verified statutory
 * facts was discarded, and a five-state question was answered for one state.
 *
 * So a BLOCKED fragment's accepted claims are citable. What does **not** change
 * is coverage: `assessPacket` still counts a requirement as answered only when
 * an ACCEPTED fragment carries it, so contributing evidence never becomes a
 * settled requirement. The ledger says which is which, per claim.
 *
 * REJECTED and CANCELLED stay out. A rejected fragment's findings were refused,
 * and a cancelled one was never researched.
 */
export async function citableClaims(orchestrationId: string): Promise<ResearchClaim[]> {
  return (await getDb().all<ResearchClaimRow>(
      `SELECT c.* FROM research_claims c
         JOIN research_fragments f ON f.id = c.fragment_id
        WHERE c.orchestration_id = ? AND c.accepted = 1
          AND f.status IN ('ACCEPTED', 'BLOCKED')
        ORDER BY f.fragment_index, c.created_at, c.rowid`,
      [orchestrationId],
    ))
    .map(mapClaim);
}

/**
 * A fragment that answered part of its question: BLOCKED only because a
 * required evidence lane is empty (`REQUIRED_LANE_EMPTY`), holding at least one
 * claim the gate accepted with a source. SQL over a fragment aliased `f`.
 *
 * Production 2026-11-25 17:10Z (`planningEval stall --run all`): 103 evaluation
 * fragments ended BLOCKED this way, each with 1-14 accepted, sourced claims on
 * its other lanes (price, buyer volume, delivery) and its `payer` or
 * `demand_signal` lane empty; 57 packets made only of such fragments sat at
 * NEEDS_HUMAN with "no fragment cleared its evidence gate", their missions
 * RUNNING, and no answer or card fact ever read their evidence. The empty lane
 * is a gap in the answer, not a defect in the claims beside it: they passed
 * every per-claim condition. So a packet holding one may file what it holds
 * with the empty lane named as unresolved (RECORD_GAPS) — the lane is not
 * filled, the fragment stays BLOCKED, and its requirement stays unanswered.
 * Every other block cause (too few independent sources, mostly rejected,
 * verification judged it insufficient, nothing survived) is a judgement about
 * the claims themselves and is not this.
 */
export const LANE_SHORT_FRAGMENT_SQL = `(f.status = 'BLOCKED' AND f.block_cause = 'REQUIRED_LANE_EMPTY'
  AND EXISTS (SELECT 1 FROM research_claims lc WHERE lc.fragment_id = f.id AND lc.accepted = 1 AND lc.source_url IS NOT NULL))`;

/** How many of a packet's fragments (any attempt) answered part of their question (`LANE_SHORT_FRAGMENT_SQL`). */
export async function laneShortFragments(orchestrationId: string): Promise<number> {
  const row = await getDb().get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM research_fragments f WHERE f.orchestration_id = ? AND ${LANE_SHORT_FRAGMENT_SQL}`,
    [orchestrationId],
  );
  return Number(row?.n ?? 0);
}

/**
 * The project's own gated evidence, in the shape the coverage classifier reads.
 *
 * `citableClaims`' predicate, project-wide, narrowed to what the shared pool
 * would accept of a claim (§31's `ELIGIBLE_SQL`, minus the fragment status):
 * accepted, sourced, structurally valid, uncontested, not a calculation
 * resting on inputs that did not travel with it — in an ACCEPTED **or
 * BLOCKED** fragment. That second half is the point. Production held 944
 * accepted claims inside BLOCKED fragments that the archive check could not
 * see, so Brain paid to research again what its own gate had already accepted.
 *
 * A BLOCKED fragment is not thereby complete, and nothing here says it is: the
 * fragment keeps its status and its reason, and each claim is reused only if
 * `assessRequirement` — unchanged, two publishers, strength 0.55, relevance 0.5
 * — finds it satisfies the new requirement. No bar moves.
 *
 * The cross-project boundary does not move either: §31's pool still requires
 * an ACCEPTED fragment, and this read is scoped to one project by the
 * fragment's own `project_id`, never by anything the claim says.
 *
 * `documentId` is the claim id — the thing that backs the reading and that a
 * reader may resolve — for `asExistingClaim`'s reason: there is no document
 * row for a claim that was never filed.
 */
export async function ownCitableAsExisting(projectId: string): Promise<ExistingClaim[]> {
  const rows = await getDb().all<ResearchClaimRow>(
    `SELECT c.* FROM research_claims c
       JOIN research_fragments f ON f.id = c.fragment_id
      WHERE f.project_id = ? AND f.status IN ('ACCEPTED', 'BLOCKED')
        AND c.accepted = 1 AND c.sourced = 1 AND c.validation_state = 'SOURCED'
        AND c.source_url IS NOT NULL
        AND c.contradiction_state IN ('UNCHALLENGED', 'SUPPORTED')
        AND c.derived = 0
      ORDER BY c.created_at, c.id`,
    [projectId],
  );
  const out: ExistingClaim[] = [];
  for (const row of rows) {
    // An unrecognised type is refused, never defaulted to SOURCED_FACT: the
    // difference is the difference between SATISFIED and PARTIALLY_SATISFIED.
    if (!(CLAIM_TYPES as readonly string[]).includes(row.claim_type)) continue;
    out.push({
      id: row.id,
      projectId,
      documentId: row.id,
      extractionRunId: null,
      layerId: null,
      claim: row.claim,
      claimType: row.claim_type as ExistingClaim['claimType'],
      page: null,
      blockIndex: null,
      charStart: null,
      charEnd: null,
      locator: row.evidence_locator,
      sourceUrl: row.source_url,
      sourceTitle: row.source_title,
      sourcePublisher: row.source_publisher,
      sourceDate: row.source_date,
      retrievedAt: row.retrieved_at,
      supportingPassage: row.evidence_excerpt,
      geography: row.geography,
      timeframe: row.timeframe,
      population: row.population,
      definition: row.definition,
      // Submitted as structure and gated; never read out of a page.
      extractionConfidence: 1,
      evidenceConfidence: Number(row.confidence),
      contradictionState: row.contradiction_state as ExistingClaim['contradictionState'],
      // The gate's seven conditions include the verification pass's two
      // judgements, and an accepted claim has both answered.
      verificationState: 'VERIFIED',
      verificationDetail: null,
      priorAuditId: null,
      documentVersion: null,
      superseded: false,
      contentHash: row.content_hash,
      createdAt: row.created_at,
    });
  }
  return out;
}

/** One host's latest reading for one surface. */
export interface HostReading {
  host: string;
  /** RETRIEVED, or the failing retrieval state / probe outcome as recorded. */
  outcome: string;
  at: string;
  /** Where the reading came from: a research claim, or a SURFACE_PROBE_V1 unit. */
  source: 'CLAIM' | 'PROBE';
  /** The claim or probe bin that recorded it. */
  ref: string;
}

/** Which execution surface a reading is asked about. Null fields mean "any". */
export interface ReachabilitySurface {
  routineId?: string | null;
  workerId?: string | null;
}

const REACHABILITY_TTL_MS = 60_000;
const reachabilityCache = new Map<string, { at: number; readings: HostReading[] }>();

/** Forget cached reachability readings; for tests. */
export function resetHostReachabilityCache(): void {
  reachabilityCache.clear();
}

/**
 * Per host, the latest thing a surface found when it tried to read it.
 *
 * A derived reading rather than a table: the claims already record each
 * source's `retrieval_state`, the pass that produced them records which worker
 * and Routine executed it, and a `SURFACE_PROBE_V1` bin records a host by
 * host reading a worker actually took. Joining them is the whole of it.
 *
 * `surface` narrows the claims to passes that surface executed; probe readings
 * are narrowed to bins leased by that worker. With no surface, every surface.
 * The newest reading per host wins, so a host that failed on Monday and was
 * read on Tuesday reads RETRIEVED.
 *
 * Bounded: claims by `created_at` through `idx_research_claims_created`, probes
 * by the bins' own state, and the answer cached for a minute — it is context
 * for a prompt and a trigger for a guarded recovery, and neither needs it
 * fresher than that. It decides nothing by itself.
 */
export async function hostReachability(
  surface: ReachabilitySurface | null,
  since: string,
): Promise<HostReading[]> {
  const key = `${surface?.routineId ?? '*'}|${surface?.workerId ?? '*'}|${since.slice(0, 13)}`;
  const cached = reachabilityCache.get(key);
  if (cached && Date.now() - cached.at < REACHABILITY_TTL_MS) return cached.readings;

  const { hostOf } = await import('../services/research/gate.ts');
  const params: unknown[] = [since];
  let narrow = '';
  if (surface?.routineId) {
    narrow += ' AND p.executor_routine_id = ?';
    params.push(surface.routineId);
  }
  if (surface?.workerId) {
    narrow += ' AND p.executor_worker_id = ?';
    params.push(surface.workerId);
  }
  const claims = await getDb().all<{
    id: string;
    source_url: string | null;
    retrieval_state: string | null;
    created_at: string;
  }>(
    `SELECT c.id, c.source_url, c.retrieval_state, c.created_at
       FROM research_claims c
       ${narrow ? 'JOIN research_passes p ON p.id = c.pass_id' : ''}
      WHERE c.created_at >= ? AND c.source_url IS NOT NULL${narrow}
      ORDER BY c.created_at, c.id`,
    params as never[],
  );
  const latest = new Map<string, HostReading>();
  const note = (reading: HostReading): void => {
    const existing = latest.get(reading.host);
    if (!existing || reading.at >= existing.at) latest.set(reading.host, reading);
  };
  for (const row of claims) {
    const host = hostOf(row.source_url);
    if (!host) continue;
    note({ host, outcome: row.retrieval_state ?? 'RETRIEVED', at: row.created_at, source: 'CLAIM', ref: row.id });
  }

  /*
   * Probe readings only when no surface is named: a finished bin no longer
   * records which worker held it (`finishBin` clears the lease), so a probe
   * cannot honestly be attributed to one surface. Unattributed, it is still the
   * evidence `recoverFragmentAfterSurfaceChange` requires.
   */
  const probes = surface?.routineId || surface?.workerId
    ? []
    : await getDb().all<{ id: string }>(
        `SELECT id FROM bins
          WHERE state = 'COMPLETE' AND completion_contract = 'SURFACE_PROBE_V1' AND updated_at >= ?
          ORDER BY updated_at, id`,
        [since],
      );
  if (probes.length > 0) {
    const { getBin } = await import('./bins.ts');
    const { readSurfaceProbe } = await import('../services/bins/contracts.ts');
    for (const { id } of probes) {
      const bin = await getBin(id);
      if (!bin) continue;
      for (const reading of await readSurfaceProbe(bin)) {
        const host = hostOf(/^https?:/i.test(reading.host) ? reading.host : `https://${reading.host}`);
        if (!host) continue;
        note({ host, outcome: reading.outcome, at: reading.recordedAt, source: 'PROBE', ref: id });
      }
    }
  }

  const readings = [...latest.values()].sort((a, b) => a.host.localeCompare(b.host));
  reachabilityCache.set(key, { at: Date.now(), readings });
  return readings;
}

/**
 * Every citable claim in one project that says it is an opening.
 *
 * The typed replacement for walking candidate → mission → orchestration, which
 * is how `harvest` used to find its evidence and why 69 accepted claims in four
 * production packets were unreachable: those packets were started by an
 * administrator and have no mission row at all. An authorized research
 * orchestration in a cash project *is* the provenance; the mission is one way
 * of arriving at one, not the only way.
 *
 * Citable rather than accepted-fragment-only, for `citableClaims`' own reason:
 * a broad discovery question routinely falls short on coverage while every
 * claim it produced cleared the gate on its own, and an opening is a single
 * observation rather than an answer to the whole bucket.
 *
 * Ordered oldest first so promotion is deterministic and a bounded pass makes
 * progress through a backlog rather than re-reading its head.
 */
/**
 * Accepted claims that named a way of being paid, oldest first.
 *
 * `signalledClaims`' shape and its reasons, one column along: citable rather
 * than accepted-fragment-only, ordered so a bounded pass makes progress through
 * a backlog rather than re-reading its head, and scoped to the project by the
 * orchestration rather than by anything the claim says about itself.
 *
 * The deep dive's own findings are excluded for `signalledClaims`' reason too:
 * a validation packet researches one opening that already exists, and a method
 * it names about that opening is an answer to *this* piece of work rather than
 * a new possibility beside it.
 */
export async function claimedMethods(input: {
  projectId: string;
  limit?: number;
}): Promise<{ claim: ResearchClaim }[]> {
  const rows = await getDb().all<ResearchClaimRow>(
    `SELECT c.* FROM research_claims c
       JOIN research_fragments f ON f.id = c.fragment_id
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1
        AND c.monetization_method IS NOT NULL
        AND f.status IN ('ACCEPTED', 'BLOCKED')
        AND NOT EXISTS (
          SELECT 1 FROM cash_opportunities v
           WHERE v.validation_orchestration_id = o.id
        )
      ORDER BY c.created_at, c.id
      LIMIT ?`,
    [input.projectId, Math.max(1, input.limit ?? 50)],
  );
  return rows.map((row) => ({ claim: mapClaim(row) }));
}

/** The lane a goal round's repeating-buyer pattern is filed under (`compilerProfiles.ts`). */
export const PATTERN_LANE = 'demand_pattern';
/** The lane a goal round's specific open request is filed in (MARKET_DISCOVERY's `demand_signal`). */
export const GOAL_REQUEST_LANE = 'demand_signal';

/**
 * What a fragment's own `demand_signal` lane must say before an untagged claim
 * in it is read as an open request (`signalledClaims`).
 *
 * The goal-round rule matches every `goal-%` bucket — a lens round and a
 * constructed `-mx-` round alike — and it used to assume the lane id carried
 * the profile's meaning in each of them. Nothing checked it: a lane id is
 * whatever the fragment that holds the claim declared, and a repaired or
 * re-planned fragment names its own lanes. So the rule now reads the lane the
 * claim was actually filed under, from that fragment's stored
 * `required_evidence`, and files the claim only when the fragment declared
 * `demand_signal` as a published request — which MARKET_DISCOVERY's lane, and
 * GOAL_MECHANISM's inherited copy of it, both say ("the specific published
 * request, posting, listing ..."). A fragment whose `demand_signal` means
 * something else, or that never declared it, files nothing untagged; a claim
 * its worker tagged is judged by its tag, as before.
 */
export const GOAL_REQUEST_LANE_MEANS = 'published request';
/** `serializeLanes` writes `id` then `description`, so the declared lane opens with exactly this. */
const GOAL_REQUEST_LANE_DECLARED = `%${JSON.stringify({ id: GOAL_REQUEST_LANE, description: '' }).slice(0, -2)}%`;

/** Whether a fragment's stored lanes declare `demand_signal` as a published request. */
export function declaresOpenRequestLane(requiredEvidence: string | null | undefined): boolean {
  const lane = parseLanes(parseJson<unknown[]>(requiredEvidence ?? '[]', [])).find((one) => one.id === GOAL_REQUEST_LANE);
  return lane !== undefined && lane.description.toLowerCase().includes(GOAL_REQUEST_LANE_MEANS);
}

/**
 * Words a repeating-buyer pattern has to use: somebody paying, buying, hiring
 * or outsourcing, or a price (§89). The lane names what a claim is meant to be,
 * not what it says, and production's small GPU model filled it with
 * definitions ("Shared services is the consolidation of business functions…",
 * "HVAC Business is one of the largest wholesale distributors…"): four
 * openings in six hours, none naming a buyer, each a validation dive spent on
 * nothing. An untagged claim must say buyers pay before the lane makes it an
 * opening; a claim the worker tagged itself is judged by its tag, as before.
 */
export const PATTERN_BUYING_WORDS = ['pay', 'purchas', 'buy', 'bought', 'hire', 'hiring', 'outsourc', 'contract', 'spend', 'subscri', 'retain', 'fee', 'pric', 'cost', 'usd', 'dollar', 'per hour', 'per month', 'per project'] as const;
const PATTERN_STATES_BUYING_SQL = `(${PATTERN_BUYING_WORDS.map((word) => `LOWER(c.claim) LIKE '%${word}%'`).join(' OR ')})`;

/**
 * A claim that states a price — a currency beside a number, in either order
 * ("$400", "USD 400", "400 USD", "900 dollars", "€50"). What a goal lens
 * round's untagged pattern must state beside its buying words before the lane
 * makes it an opening (`signalledClaims`): the lens asks for "the price buyers
 * are shown paying". Any digit is not that — the profile holds a pattern to
 * two dated examples, so a date, a year or a count is in nearly every pattern
 * claim, priced or not, and "Dentists repeatedly pay outside firms for
 * appointment reminders (examples posted March 2026 and May 2026)" would file.
 * `LIKE`s rather than a character class, because SQLite's `GLOB` and
 * Postgres's `~` are not one statement; lower-cased, because Postgres's `LIKE`
 * is case-sensitive.
 */
export const PATTERN_PRICE_BEFORE = ['$', '€', '£', 'usd', 'eur', 'gbp'] as const;
export const PATTERN_PRICE_AFTER = ['$', '€', '£', 'usd', 'eur ', 'euros', 'gbp', 'dollar'] as const;
const DIGITS = Array.from({ length: 10 }, (_, digit) => String(digit));
const PATTERN_PRICE_SHAPES = DIGITS.flatMap((digit) =>
  ['', ' '].flatMap((gap) => [
    ...PATTERN_PRICE_BEFORE.map((marker) => `${marker}${gap}${digit}`),
    ...PATTERN_PRICE_AFTER.map((marker) => `${digit}${gap}${marker}`),
  ]),
);
const PATTERN_STATES_PRICE_SQL = `(${PATTERN_PRICE_SHAPES.map((shape) => `(LOWER(c.claim) || ' ') LIKE '%${shape}%'`).join(' OR ')})`;

/** The same price rule, for a reader holding a claim's text. */
export function patternStatesPrice(text: string): boolean {
  const lower = `${text.toLowerCase()} `;
  return PATTERN_PRICE_SHAPES.some((shape) => lower.includes(shape));
}

/** The same rule, for a reader holding a claim's text. */
export function patternStatesBuying(text: string): boolean {
  const lower = text.toLowerCase();
  return PATTERN_BUYING_WORDS.some((word) => lower.includes(word));
}

/*
 * What an untagged pattern that states no buying word must still say before a
 * payer evidenced beside it lets it file (GOAL_PLAN.CONSTRUCTION.ROUNDS_FILE#2).
 *
 * `PATTERN_BUYING_WORDS` exists to keep definitions out of the pattern lane
 * ("Shared services is the consolidation of business functions…"). A reader
 * that files a buying-word-less pattern because its fragment holds a `payer`
 * claim has replaced that bar with the sibling claim, and a sibling says who
 * pays for *something* — it says nothing about whether this sentence describes
 * buyers at all. So the sentence itself keeps the part of the bar the payer
 * cannot supply: it names a buyer acting (`PATTERN_REPEAT_ACTS` — commissioning,
 * engaging, using, ordering an outside supplier), says the act repeats
 * (`PATTERN_REPEAT_MARKS`), and is not a definition
 * (`PATTERN_DEFINITION_SHAPES` — "X is the…", "X is one of…", "refers to").
 * The production shape files ("HVAC firms repeatedly use setup agencies,
 * examples March and May 2026"); the two §89 definitions do not, whatever
 * payer sits beside them, and whoever's page they came from.
 *
 * Every shape is matched as a substring of the claim lower-cased and padded
 * with one space either side, in both readers, so the SQL and the function are
 * one rule: `(' ' || LOWER(c.claim) || ' ') LIKE '%shape%'` in SQLite and
 * Postgres alike, and `(' ' + text.toLowerCase() + ' ').includes(shape)` here.
 * The leading space anchors a stem to a word start ("use " never matches
 * "because"). No shape holds `%` or `_`, so none needs escaping.
 */
export const PATTERN_REPEAT_ACTS = [
  ' commission', ' engag', ' use ', ' uses ', ' used ', ' using ', ' rely on', ' relies on', ' order', ' book',
  ' request', ' renew', ' procur', ' source ', ' sources ', ' sourcing ', ' bring in', ' brings in',
  ' turn to', ' turns to', ' send ', ' sends ', ' farm out', ' farms out', ' hand off', ' hands off', ' retain',
] as const;
export const PATTERN_REPEAT_MARKS = [
  ' repeated', ' repeat', ' recurr', ' regular', ' every ', ' each ', ' monthly', ' weekly', ' quarterly',
  ' annual', ' yearly', ' routine', ' ongoing', ' again', ' examples ', ' example ',
] as const;
export const PATTERN_DEFINITION_SHAPES = [
  ' is the ', ' is a ', ' is an ', ' is one of ', ' are the ', ' are a ', ' are one of ', ' refers to ',
  ' is defined as ', ' are defined as ', ' means ', ' is known as ', ' is a term ',
] as const;

/** Whether an untagged pattern's own text describes buyers repeatedly acting, and is no definition. */
export function patternDescribesRepeatBuying(text: string): boolean {
  const padded = ` ${text.toLowerCase()} `;
  return (
    PATTERN_REPEAT_ACTS.some((shape) => padded.includes(shape)) &&
    PATTERN_REPEAT_MARKS.some((shape) => padded.includes(shape)) &&
    !PATTERN_DEFINITION_SHAPES.some((shape) => padded.includes(shape))
  );
}

/**
 * The same rule as a positional-parameter SQL condition over a claim column
 * (default `c.claim`), for a reader that files a pattern on its fragment's
 * payer. AND it into that read; a row it refuses stays context, as before.
 */
export function patternDescribesRepeatBuyingSql(column = 'c.claim'): { sql: string; params: string[] } {
  const padded = `(' ' || LOWER(${column}) || ' ')`;
  const like = (shapes: readonly string[]) => shapes.map(() => `${padded} LIKE ?`);
  const sql =
    `((${like(PATTERN_REPEAT_ACTS).join(' OR ')}) ` +
    `AND (${like(PATTERN_REPEAT_MARKS).join(' OR ')}) ` +
    `AND NOT (${like(PATTERN_DEFINITION_SHAPES).join(' OR ')}))`;
  const params = [...PATTERN_REPEAT_ACTS, ...PATTERN_REPEAT_MARKS, ...PATTERN_DEFINITION_SHAPES].map((shape) => `%${shape}%`);
  return { sql, params };
}

export async function signalledClaims(input: {
  projectId: string;
  limit?: number;
  /** A caller's filing rule, applied before a claim takes a slot in the bounded result. */
  eligible?: (claim: ResearchClaim) => boolean;
  /**
   * An ISO date: a point-in-time observation (`POINT_IN_TIME_SIGNALS`, or an
   * untagged request-lane claim) with no published deadline whose ISO-dated
   * source is older than this is not read. The harvest skips it anyway
   * (`observationExpiry`), and a skipped row is never filed, so without this
   * a bounded read would fill with stale rows and re-read them for ever.
   */
  staleBefore?: string | null;
}): Promise<{ claim: ResearchClaim; orchestrationId: string; fragmentId: string | null }[]> {
  let standingScanGrantId: string | undefined;
  if (input.projectId === SYSTEM_COMMERCIAL_PROJECT_ID) {
    // Dedicated scan lineage is derived from the project's audited authority,
    // so an absent or arbitrary caller-supplied grant cannot widen the read.
    const { getActiveSystemCommercialDiscoveryGrant } = await import('../services/industry/systemCommercialAuthority.ts');
    const grant = await getActiveSystemCommercialDiscoveryGrant(input.projectId);
    if (!grant) return [];
    standingScanGrantId = grant.id;
  }
  const pointSignals = [...POINT_IN_TIME_SIGNALS];
  const staleSql = input.staleBefore
    ? // Every operand is non-null, so a NULL can never turn NOT (…) into "not read".
      // A date known only to its year or month is compared at that precision: its last moment is what
      // `observationExpiry` holds it to, so "2026" is not stale in 2026 and "2025" is.
      `AND NOT (c.closes_on IS NULL AND c.source_date IS NOT NULL
             AND ((c.source_date LIKE '____-__-__%' AND c.source_date < ?)
                  OR (c.source_date LIKE '____-__' AND c.source_date < ?)
                  OR (c.source_date LIKE '____' AND c.source_date < ?))
             AND COALESCE(c.evidence_lane, '') <> 'demand_pattern'
             AND (COALESCE(c.opportunity_signal, '') IN (${pointSignals.map(() => '?').join(', ')})
                  OR (c.opportunity_signal IS NULL AND COALESCE(c.evidence_lane, '') = ?)))`
    : '';
  const staleParams = input.staleBefore
    ? [input.staleBefore, input.staleBefore.slice(0, 7), input.staleBefore.slice(0, 4), ...pointSignals, GOAL_REQUEST_LANE]
    : [];
  /*
   * And what is stale in a form the SQL cannot compare (a date in any other
   * shape `Date.parse` reads) is dropped here, before it counts toward
   * `limit`, by the same rule the harvest applies. Production, 2026-11-18:
   * the harvest read 40 rows, every one stale, skipped them all and filed
   * nothing, while 59 fresh signalled claims sat behind them.
   */
  const staleAt = input.staleBefore ? new Date(input.staleBefore) : null;
  const isStale = (claim: ResearchClaim): boolean =>
    staleAt !== null && claim.opportunitySignal !== null && claim.evidenceLane !== 'demand_pattern' &&
    observationExpiry({ signal: claim.opportunitySignal, closesOn: claim.closesOn ?? null, sourceDate: claim.sourceDate, freshDays: 0, now: staleAt }).stale;
  /*
   * Paged until `limit` claims survive the checks below, not one window.
   *
   * Two checks run in code after the read (a seller's own page; the exact
   * lane declaration), and nothing marks a row they drop, so it comes back on
   * every pass at the head of this oldest-first read. Production, 2026-11-17
   * (W17): one window of such rows and the read returned nothing at all —
   * every newer accepted goal claim behind them, a constructed round's opening
   * included, never reached the harvest. Bounded, so a project of nothing but
   * dropped rows costs a fixed number of reads per pass.
   */
  const want = Math.max(1, input.limit ?? 50);
  const out: { claim: ResearchClaim; orchestrationId: string; fragmentId: string | null }[] = [];
  for (let page = 0; page < SIGNALLED_MAX_PAGES && out.length < want; page += 1) {
    const rows = await signalledPage(input.projectId, staleSql, staleParams, want, page * want, standingScanGrantId);
    for (const one of keepSignalled(rows)) {
      if (out.length < want && !isStale(one.claim) && (input.eligible?.(one.claim) ?? true)) out.push(one);
    }
    if (rows.length < want) break;
  }
  return out;
}

/** How many windows `signalledClaims` reads past rows its code checks drop. */
const SIGNALLED_MAX_PAGES = 20;

async function signalledPage(
  projectId: string,
  staleSql: string,
  staleParams: readonly (string | number)[],
  limit: number,
  offset: number,
  standingScanGrantId?: string,
): Promise<(ResearchClaimRow & { fragment_required_evidence: string | null })[]> {
  // The dedicated harvest will refuse other rounds even when their claims
  // are accepted. Exclude them before paging so old map evidence cannot
  // consume every bounded scan harvest without ever being removed.
  const standingScanSql = standingScanGrantId
    ? `AND EXISTS (
        SELECT 1 FROM russell_missions sm
          JOIN industry_rounds sr ON sr.candidate_id = sm.candidate_id AND sr.project_id = sm.project_id
         WHERE sm.orchestration_id = o.id AND sm.project_id = o.project_id AND sm.goal_id = ?
           AND sr.purpose = 'SCAN' AND sr.cash_mode_id IS NULL AND sr.node_id IS NOT NULL
      )`
    : '';
  return getDb().all<ResearchClaimRow & { fragment_required_evidence: string | null }>(
    `SELECT c.*, f.required_evidence AS fragment_required_evidence FROM research_claims c
       JOIN research_fragments f ON f.id = c.fragment_id
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1
        AND (
          c.opportunity_signal IS NOT NULL
          /*
           * A repeating-buyer pattern found by a constructed round (§83). The
           * round asks about one designed arrangement, its profile says such a
           * claim is that arrangement's opening (RECURRING_OUTSOURCED_WORK),
           * and the gate held it to two dated examples. Production, 2026-11-03:
           * fifteen constructed rounds, their pattern claims accepted, none
           * tagged by the worker — so the harvest filed nothing from any of
           * them. The lane says what the claim is; the worker need not repeat it.
           */
          /*
           * And the same pattern from a goal's own lens round, which asks the
           * same profile (GOAL_MECHANISM, the same demand_pattern lane and its
           * two-example floor) a broader question. Production read 0 of 18
           * lens rounds filing an opening: the research ran, the pattern claims
           * were gated, and the worker tagged none of them — the class above,
           * which naming the field in the question (GOAL_OPENING_SENTENCE) did
           * not fix for constructed rounds either. A lens question is not about
           * one designed arrangement, so the lane alone does not say which
           * thing the buyers pay for; the claim must also state the price the
           * lens asked for ("the price buyers are shown paying") — a currency
           * beside a number, not any digit, because the two dated examples put
           * a year in every pattern. "Dentists repeatedly pay for appointment
           * reminders (examples March 2026 and May 2026)" stays context.
           */
          OR (c.evidence_lane = ? AND ${PATTERN_STATES_BUYING_SQL} AND EXISTS (
                SELECT 1 FROM russell_missions pm
                  JOIN cash_discovery_rounds pr ON pr.candidate_id = pm.candidate_id
                 WHERE pm.orchestration_id = o.id
                   AND (pr.bucket_id LIKE ? OR (pr.bucket_id LIKE ? AND ${PATTERN_STATES_PRICE_SQL}))))
          /*
           * And one specific open request from a goal's own round
           * (GOAL_PLAN.OPENINGS.ROUNDS_FILE, 2026-11-12). Production read 2 of
           * 39 settled goal rounds filing an opening: the rounds settled
           * correctly and the harvest attributed and counted every signalled
           * claim on them, but the gated demand_signal claims those rounds
           * found carried no opportunity_signal, so none was read here —
           * the same untagged class as the two rules above, in the lane
           * GOAL_MECHANISM inherits from MARKET_DISCOVERY. That lane is
           * defined as an opening: "the specific published request ... it is
           * open ... everything filed here becomes a piece of work", held to
           * SPECIFIC_INSTANCE by the gate, and a closed request or a
           * documented absence has a lane of its own. So the lane says what
           * the claim is, and it is read as ACTIVE_BUYER_DEMAND (below). Only
           * for a goal's own rounds, where the question is "which ways reach
           * this goal" and a worker reports the request without restating its
           * kind; a broad bucket's worker is asked for the request itself and
           * still files only what it tagged. The gate, the fragment's own
           * verdict (ACCEPTED or BLOCKED, below) and every exclusion are
           * unchanged.
           */
          /*
           * And only where the claim's own fragment declared that lane as a
           * published request (GOAL_REQUEST_LANE_MEANS): coarsely here, so a
           * bounded read is not filled with claims it would drop, and exactly
           * per row below, where the lane's own description is parsed.
           */
          OR (c.evidence_lane = ? AND f.required_evidence LIKE ? AND LOWER(f.required_evidence) LIKE ? AND EXISTS (
                SELECT 1 FROM russell_missions gm
                  JOIN cash_discovery_rounds gr ON gr.candidate_id = gm.candidate_id
                 WHERE gm.orchestration_id = o.id AND gr.bucket_id LIKE ?))
        )
        AND f.status IN ('ACCEPTED', 'BLOCKED')
        /*
         * What the harvest skips anyway, so a bounded read never fills with it:
         * no source to cite, or a documented absence (never an opening).
         */
        AND c.source_url IS NOT NULL
        AND c.claim_type <> 'NEGATIVE_EXISTENCE'
        /*
         * Not the deep dive's own findings.
         *
         * A validation packet researches one opening that already exists, and
         * it will legitimately establish demand, pricing and deadlines about
         * it. Harvesting those would file the answer to "is this worth doing"
         * as a second piece of work, and then validate *that* — a loop that
         * looks like discovery and is one packet chasing its own tail.
         */
        AND NOT EXISTS (
          SELECT 1 FROM cash_opportunities v
           WHERE v.validation_orchestration_id = o.id
        )
        /*
         * Nor any other question about an opening that already exists.
         *
         * The rule above named the dive by its current orchestration, which a
         * second round replaces, and it named nothing else that asks about one
         * opening: a need ("Payer for …", "Access for …") and a monetization
         * commission research the same opening, and their claims restate it.
         * Production, 2026-10-18: one discovery round filed three openings,
         * and the questions about them filed thirty-five more — the same two
         * listings read through an API URL or a regional mirror, so the
         * source-URL twin check missed most of them — and each new
         * "opening" raised needs of its own. The same tail-chasing loop, one
         * door along. A question is linked to the opening it is about through
         * its candidate, so these are read through the mission that ran it.
         */
        AND NOT EXISTS (
          SELECT 1 FROM russell_missions m
           WHERE m.orchestration_id = o.id
             AND m.candidate_id IS NOT NULL
             AND (
               EXISTS (SELECT 1 FROM cash_needs n WHERE n.candidate_id = m.candidate_id)
               OR EXISTS (SELECT 1 FROM monetization_commissions mc WHERE mc.candidate_id = m.candidate_id)
               OR EXISTS (SELECT 1 FROM cash_opportunities q WHERE q.candidate_id = m.candidate_id)
             )
        )
        /*
         * Not a claim that is already an opportunity.
         *
         * The ordering above promised that a bounded pass makes progress
         * through a backlog, and without this it re-read its head: harvest
         * asks for forty, skips every one already filed, and once forty
         * signalled claims had been promoted the forty-first and every later
         * one could never be read at all. Cash Mode 1 holds forty-one. The unique
         * index on (project, source_claim_id) is still what decides a race;
         * this only stops the read returning work that is already done.
         */
        AND NOT EXISTS (
          SELECT 1 FROM cash_opportunities filed
           WHERE filed.project_id = o.project_id AND filed.source_claim_id = c.id
        )
        ${standingScanSql}
        ${staleSql}
      ORDER BY c.created_at, c.rowid
      LIMIT ? OFFSET ?`,
    [projectId, PATTERN_LANE, 'goal-%-mx-%', 'goal-%', GOAL_REQUEST_LANE, GOAL_REQUEST_LANE_DECLARED,
      `%${GOAL_REQUEST_LANE_MEANS}%`, 'goal-%', ...(standingScanGrantId ? [standingScanGrantId] : []),
      ...staleParams, limit, offset],
  );
}

/** The rows of one `signalledPage` that are openings, each with the kind its lane names. */
function keepSignalled(
  rows: readonly (ResearchClaimRow & { fragment_required_evidence: string | null })[],
): { claim: ResearchClaim; orchestrationId: string; fragmentId: string | null }[] {
  return rows.filter((row) => {
    // A worker's own tag is judged by the tag, as before.
    if (row.opportunity_signal !== null) return true;
    /*
     * The lane says what a claim was meant to be; the source says whose page
     * it is. A seller's own price page, rate card or supplier listing is not
     * a buyer paying, whatever lane it was filed in — the test `proposeTerms`
     * applies to a signal's figures, read from the source because an untagged
     * claim has no signal to read it from.
     */
    if (sellersOwnPage({ claim: row.claim, sourceUrl: row.source_url, sourceTitle: row.source_title, sourcePublisher: row.source_publisher })) return false;
    // The exact half of the fragment check: the coarse LIKEs above cannot bind the phrase to the lane.
    if (row.evidence_lane !== GOAL_REQUEST_LANE) return true;
    return declaresOpenRequestLane(row.fragment_required_evidence);
  }).map((row) => {
    const mapped = mapClaim(row);
    // An untagged claim is only returned by the two lane rules above, so its lane names its kind.
    const claim = mapped.opportunitySignal
      ? mapped
      : mapped.evidenceLane === PATTERN_LANE
        ? { ...mapped, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' as const }
        : mapped.evidenceLane === GOAL_REQUEST_LANE
          ? { ...mapped, opportunitySignal: 'ACTIVE_BUYER_DEMAND' as const }
          : mapped;
    return { claim, orchestrationId: claim.orchestrationId, fragmentId: claim.fragmentId };
  });
}

/**
 * Every citable claim in one project that establishes a structural fact about
 * an industry.
 *
 * `signalledClaims`' shape, one axis along, and deliberately *not* the same
 * query with an `OR`: the two answer different questions about one claim —
 * *is this a piece of work* and *is this how the industry is put together* —
 * and a claim can carry both. Joining them would make a caller reading
 * openings walk structural findings it has nothing to do with, and a caller
 * reading structure walk openings.
 *
 * The one condition they share is the exclusion of a deep dive's own output,
 * for the same reason: a validation packet researches one opening that already
 * exists, and absorbing its findings as *new structure* would file the answer
 * to "is this worth doing" as a fresh subject and then decompose that.
 */
/**
 * Every citable claim in one project that establishes something about a
 * cross-border transaction.
 *
 * `structuralClaims`' shape, one axis along, and deliberately not the same
 * query with an `OR` for that function's own reason: the three axes answer
 * different questions about one claim, a claim may carry several, and joining
 * them would make each caller walk findings it has nothing to do with.
 *
 * It reads `accepted` claims only, so nothing reaches the dealflow tables that
 * did not clear all seven gate conditions. A buyer, a requirement or a cost
 * line that failed the gate is not a weaker fact about the trade; it is not a
 * fact about the trade.
 */
export async function dealClaims(input: {
  projectId: string;
  orchestrationIds: readonly string[];
  limit?: number;
  /** Rows to skip, for a caller paging through every claim of a round. */
  offset?: number;
}): Promise<{ claim: ResearchClaim; orchestrationId: string; fragmentId: string | null }[]> {
  if (input.orchestrationIds.length === 0) return [];
  const holes = input.orchestrationIds.map(() => '?').join(', ');
  const rows = await getDb().all<ResearchClaimRow>(
    `SELECT c.* FROM research_claims c
       JOIN research_fragments f ON f.id = c.fragment_id
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1
        AND c.deal_finding IS NOT NULL
        AND c.orchestration_id IN (${holes})
        AND f.status IN ('ACCEPTED', 'BLOCKED')
      ORDER BY c.created_at, c.rowid
      LIMIT ? OFFSET ?`,
    [input.projectId, ...input.orchestrationIds, Math.max(1, input.limit ?? 200), Math.max(0, input.offset ?? 0)],
  );
  return rows.map((row) => {
    const claim = mapClaim(row);
    return { claim, orchestrationId: claim.orchestrationId, fragmentId: claim.fragmentId };
  });
}

/**
 * The accepted claims carrying a puzzle declaration, for the rounds still open.
 *
 * `dealClaims`' shape exactly, one axis along, and it is a fourth function
 * rather than a parameter on one of the others for a reason worth stating: the
 * column each selects on is what decides which table its caller writes into,
 * so a shared query taking a column name would be a caller choosing where its
 * own findings land. The orchestration ids are required for
 * `structuralClaims`' recorded reason — an unbounded oldest-first window over
 * a sprint that has run for a while spends its whole budget on claims filed
 * weeks ago and never reaches the ones that just arrived.
 */
export async function puzzleClaims(input: {
  projectId: string;
  orchestrationIds: readonly string[];
  limit?: number;
  /** Rows to skip, for a caller paging through every claim of a round. */
  offset?: number;
}): Promise<{ claim: ResearchClaim; orchestrationId: string; fragmentId: string | null }[]> {
  if (input.orchestrationIds.length === 0) return [];
  const holes = input.orchestrationIds.map(() => '?').join(', ');
  const rows = await getDb().all<ResearchClaimRow>(
    `SELECT c.* FROM research_claims c
       JOIN research_fragments f ON f.id = c.fragment_id
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1
        AND c.puzzle_finding IS NOT NULL
        AND c.orchestration_id IN (${holes})
        AND f.status IN ('ACCEPTED', 'BLOCKED')
      ORDER BY c.created_at, c.rowid
      LIMIT ? OFFSET ?`,
    [input.projectId, ...input.orchestrationIds, Math.max(1, input.limit ?? 200), Math.max(0, input.offset ?? 0)],
  );
  return rows.map((row) => {
    const claim = mapClaim(row);
    return { claim, orchestrationId: claim.orchestrationId, fragmentId: claim.fragmentId };
  });
}

export async function structuralClaims(input: {
  projectId: string;
  /**
   * The orchestrations worth reading, which is always the ones whose kernel
   * round is still open.
   *
   * Required rather than optional, and that is the point. The window is
   * oldest-first and bounded, so without it every claim belonging to a round
   * that has already settled sits permanently at the head of it — and once a
   * sprint has run for a while the budget is spent entirely on claims that
   * were filed weeks ago, while the ones that just arrived are never reached.
   * A bounded scan that cannot make progress is worse than an unbounded one,
   * because it looks like it is working.
   */
  orchestrationIds: readonly string[];
  limit?: number;
  /** Rows to skip, for a caller paging through every claim of a round. */
  offset?: number;
}): Promise<{ claim: ResearchClaim; orchestrationId: string; fragmentId: string | null }[]> {
  if (input.orchestrationIds.length === 0) return [];
  const holes = input.orchestrationIds.map(() => '?').join(', ');
  const rows = await getDb().all<ResearchClaimRow>(
    `SELECT c.* FROM research_claims c
       JOIN research_fragments f ON f.id = c.fragment_id
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1
        AND c.structural_finding IS NOT NULL
        AND c.orchestration_id IN (${holes})
        AND f.status IN ('ACCEPTED', 'BLOCKED')
      ORDER BY c.created_at, c.rowid
      LIMIT ? OFFSET ?`,
    [input.projectId, ...input.orchestrationIds, Math.max(1, input.limit ?? 100), Math.max(0, input.offset ?? 0)],
  );
  return rows.map((row) => {
    const claim = mapClaim(row);
    return { claim, orchestrationId: claim.orchestrationId, fragmentId: claim.fragmentId };
  });
}

/**
 * Every citable claim in one project that establishes something about who or
 * what produces work of this kind.
 *
 * `structuralClaims`' shape, one axis along, and deliberately not the same
 * query with an `OR`. The three declarations answer three different questions
 * about one claim — *is this a piece of work*, *is this how the industry is put
 * together*, *is this who does the work* — and a claim can carry all three.
 * Joining them would make a caller reading labor findings walk industry
 * structure it has nothing to do with, and the other way round.
 */
export async function laborClaims(input: {
  projectId: string;
  /**
   * The orchestrations worth reading, which is always the ones whose labor
   * round is still open. Required for `structuralClaims`' reason: an unbounded
   * oldest-first window fills permanently with claims from rounds that settled
   * weeks ago, and a bounded scan that cannot make progress is worse than an
   * unbounded one because it looks like it is working.
   */
  orchestrationIds: readonly string[];
  limit?: number;
  /** Rows to skip, for a caller paging through every claim of a round. */
  offset?: number;
}): Promise<{ claim: ResearchClaim; orchestrationId: string; fragmentId: string | null }[]> {
  if (input.orchestrationIds.length === 0) return [];
  const holes = input.orchestrationIds.map(() => '?').join(', ');
  const rows = await getDb().all<ResearchClaimRow>(
    `SELECT c.* FROM research_claims c
       JOIN research_fragments f ON f.id = c.fragment_id
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1
        AND c.labor_finding IS NOT NULL
        AND c.orchestration_id IN (${holes})
        AND f.status IN ('ACCEPTED', 'BLOCKED')
      ORDER BY c.created_at, c.rowid
      LIMIT ? OFFSET ?`,
    [input.projectId, ...input.orchestrationIds, Math.max(1, input.limit ?? 100), Math.max(0, input.offset ?? 0)],
  );
  return rows.map((row) => {
    const claim = mapClaim(row);
    return { claim, orchestrationId: claim.orchestrationId, fragmentId: claim.fragmentId };
  });
}

/**
 * The accepted claims that declared a capability finding, for the manufacturing
 * kernel to file.
 *
 * `structuralClaims`' shape and its reasoning, one column along — including why
 * `orchestrationIds` is required rather than optional. The window is
 * oldest-first and bounded, so without it every claim belonging to a round that
 * has already settled sits permanently at the head of it, and once a programme
 * has run for a while the budget is spent entirely on claims filed weeks ago
 * while the ones that just arrived are never reached. A bounded scan that
 * cannot make progress is worse than an unbounded one, because it looks like it
 * is working.
 */
export async function capabilityClaims(input: {
  projectId: string;
  orchestrationIds: readonly string[];
  limit?: number;
  /** Rows to skip, for a caller paging through every claim of a round. */
  offset?: number;
}): Promise<{ claim: ResearchClaim; orchestrationId: string; fragmentId: string | null }[]> {
  if (input.orchestrationIds.length === 0) return [];
  const holes = input.orchestrationIds.map(() => '?').join(', ');
  const rows = await getDb().all<ResearchClaimRow>(
    `SELECT c.* FROM research_claims c
       JOIN research_fragments f ON f.id = c.fragment_id
       JOIN research_orchestrations o ON o.id = c.orchestration_id
      WHERE o.project_id = ? AND c.accepted = 1
        AND c.capability_finding IS NOT NULL
        AND c.orchestration_id IN (${holes})
        AND f.status IN ('ACCEPTED', 'BLOCKED')
      ORDER BY c.created_at, c.rowid
      LIMIT ? OFFSET ?`,
    [input.projectId, ...input.orchestrationIds, Math.max(1, input.limit ?? 100), Math.max(0, input.offset ?? 0)],
  );
  return rows.map((row) => {
    const claim = mapClaim(row);
    return { claim, orchestrationId: claim.orchestrationId, fragmentId: claim.fragmentId };
  });
}

/**
 * Which fragment each citable claim came from, and whether that fragment met
 * its bar — so the ledger can say so beside the claim rather than leaving a
 * reader to assume every cited claim rests on a settled question.
 */
export async function citableClaimCoverage(
  orchestrationId: string,
): Promise<Map<string, { fragmentKey: string; status: string; reason: string | null }>> {
  const rows = await getDb().all<{
    id: string;
    fragment_key: string;
    status: string;
    blocked_reason: string | null;
  }>(
    `SELECT c.id, f.fragment_key, f.status, f.blocked_reason
       FROM research_claims c
       JOIN research_fragments f ON f.id = c.fragment_id
      WHERE c.orchestration_id = ? AND c.accepted = 1
        AND f.status IN ('ACCEPTED', 'BLOCKED')`,
    [orchestrationId],
  );
  return new Map(
    rows.map((row) => [
      row.id,
      { fragmentKey: row.fragment_key, status: row.status, reason: row.blocked_reason },
    ]),
  );
}

/**
 * Resolve a claim's derivation references to real claim ids.
 *
 * The worker names its inputs however it likes — an index, a restatement — and
 * those labels mean nothing to the gate. This is the one place they are turned
 * into ids, immediately after the claims are stored and before anything is
 * judged.
 */
export async function updateClaimDerivedFrom(id: string, ids: string[]): Promise<ResearchClaim | null> {
  await getDb().run('UPDATE research_claims SET derived_from = ? WHERE id = ?', [toJson(ids), id]);
  return getClaim(id);
}

/** The gate's decision on one claim. Written once, when the fragment is judged. */
export async function decideClaim(
  id: string,
  input: { accepted: boolean; rejectionReason?: string | null; scopeMatch?: unknown },
): Promise<ResearchClaim | null> {
  await getDb().run(
    'UPDATE research_claims SET accepted = ?, rejection_reason = ?, scope_match = ? WHERE id = ?',
    [fromBool(input.accepted), input.rejectionReason ?? null,
      input.scopeMatch === undefined ? null : toJson(input.scopeMatch), id],
  );
  // accepted is part of what makes a shared finding eligible.
  await touchSharedFindingForClaim(id);
  return getClaim(id);
}

export async function listClaims(orchestrationId: string): Promise<ResearchClaim[]> {
  return (await getDb().all<ResearchClaimRow>(
      'SELECT * FROM research_claims WHERE orchestration_id = ? ORDER BY created_at, rowid',
      [orchestrationId],
    ))
    .map(mapClaim);
}

/**
 * Record what a finding did to the evidence the project already had.
 *
 * Only the classification is written. Neither claim is edited and neither is
 * deleted — new evidence never silently overwrites old evidence, so what
 * changes is what the project says about the two of them together.
 */
export async function recordClaimReconciliation(
  id: string,
  input: {
    outcome: ReconciliationOutcome;
    againstClaimId: string | null;
    contradictionKind?: ContradictionKind | null;
    detail: string;
  },
): Promise<ResearchClaim | null> {
  await getDb().run(
    `UPDATE research_claims SET reconciliation = ?, reconciled_claim_id = ?,
       contradiction_kind = ?, reconciliation_detail = ? WHERE id = ?`,
    [input.outcome, input.againstClaimId, input.contradictionKind ?? null, input.detail, id],
  );
  return getClaim(id);
}

/**
 * Record that a later pass challenged a claim.
 *
 * Only the contradiction state moves. The claim and its source stay exactly as
 * first recorded — a ledger that lets an entry be rewritten proves nothing.
 */
export async function markContradiction(
  id: string,
  state: ContradictionState,
  note: string | null,
): Promise<ResearchClaim | null> {
  await getDb().run(
    'UPDATE research_claims SET contradiction_state = ?, contradiction_note = ? WHERE id = ?',
    [state, note, id],
  );
  // contradiction_state is part of what makes a shared finding eligible.
  await touchSharedFindingForClaim(id);
  return getClaim(id);
}

/**
 * Where gated research went in one project over one window, counted from rows.
 *
 * The measurement RES-1 asked for, as a function rather than a one-off query,
 * so a report can print it (Session D's Cash report) and a test can hold it.
 * Four populations kept apart, because they answer different questions and the
 * inventory found them being read as one:
 *
 *   - **fragments** judged in the window, by outcome and, when BLOCKED, by
 *     first cause (`classifyBlock`) — "why research fails its gate";
 *   - **claims** inside those fragments: submitted, accepted, and accepted
 *     *inside a BLOCKED fragment* — supported evidence that survives a fragment
 *     that did not answer its question, and stays citable;
 *   - **packets** those fragments belong to, by current status;
 *   - **failed conditions**, summed per claim, from the gate's own record.
 *
 * The window is on `completed_at`, the instant the gate wrote its verdict, so a
 * repeated reading of the same window is the same population. Bounded: one
 * read of fragments and one aggregate over claims.
 */
export interface GateFailureDistribution {
  projectId: string;
  since: string;
  until: string;
  fragments: { judged: number; accepted: number; blocked: number };
  blockedByCause: Record<string, number>;
  /** How many blocked causes came from the stored column, and how many were classified from a legacy row. */
  causeSource: { stored: number; legacy: number };
  /** Blocked fragments by the one host that dominated them, where one did. */
  blockedByHost: Record<string, number>;
  failedConditions: Record<string, number>;
  claims: { submitted: number; accepted: number; acceptedInBlocked: number; unread: number };
  packets: { total: number; byStatus: Record<string, number> };
  /** A few blocked fragments per cause, so a reader can open one. */
  examples: Record<string, { fragmentId: string; orchestrationId: string; fragmentKey: string }[]>;
}

export async function gateFailureDistribution(input: {
  projectId: string;
  since: string;
  until?: string;
}): Promise<GateFailureDistribution> {
  const { blockCauseOf } = await import('../services/research/gate.ts');
  const until = input.until ?? new Date().toISOString();
  const rows = await getDb().all<{
    id: string;
    orchestration_id: string;
    fragment_key: string;
    status: string;
    blocked_reason: string | null;
    verdict_detail: string | null;
    block_cause: string | null;
    block_host: string | null;
  }>(
    `SELECT id, orchestration_id, fragment_key, status, blocked_reason, verdict_detail, block_cause, block_host
       FROM research_fragments
      WHERE project_id = ? AND status IN ('ACCEPTED','BLOCKED')
        AND completed_at >= ? AND completed_at < ?`,
    [input.projectId, input.since, until],
  );
  const out: GateFailureDistribution = {
    projectId: input.projectId,
    since: input.since,
    until,
    fragments: { judged: rows.length, accepted: 0, blocked: 0 },
    blockedByCause: {},
    causeSource: { stored: 0, legacy: 0 },
    blockedByHost: {},
    failedConditions: {},
    claims: { submitted: 0, accepted: 0, acceptedInBlocked: 0, unread: 0 },
    packets: { total: 0, byStatus: {} },
    examples: {},
  };
  const packetIds = new Set<string>();
  for (const row of rows) {
    packetIds.add(row.orchestration_id);
    const detail = parseJson<{
      claims?: { accepted: boolean; failedCondition: string | null }[];
      unresolvedRetrieval?: unknown[];
    } | null>(row.verdict_detail, null);
    const judged = Array.isArray(detail?.claims) ? detail.claims : [];
    const acceptedHere = judged.filter((claim) => claim.accepted).length;
    out.claims.submitted += judged.length + (detail?.unresolvedRetrieval?.length ?? 0);
    out.claims.accepted += acceptedHere;
    out.claims.unread += detail?.unresolvedRetrieval?.length ?? 0;
    for (const claim of judged) {
      if (claim.failedCondition) {
        out.failedConditions[claim.failedCondition] = (out.failedConditions[claim.failedCondition] ?? 0) + 1;
      }
    }
    if (row.status === 'ACCEPTED') {
      out.fragments.accepted += 1;
      continue;
    }
    out.fragments.blocked += 1;
    out.claims.acceptedInBlocked += acceptedHere;
    // The stored cause first; the classifier only for a row from before it existed.
    const cause = blockCauseOf({
      blockCause: row.block_cause,
      blockedReason: row.blocked_reason,
      verdictDetail: detail,
    });
    if (row.block_cause) out.causeSource.stored += 1;
    else out.causeSource.legacy += 1;
    if (row.block_host) out.blockedByHost[row.block_host] = (out.blockedByHost[row.block_host] ?? 0) + 1;
    out.blockedByCause[cause] = (out.blockedByCause[cause] ?? 0) + 1;
    const list = (out.examples[cause] ??= []);
    if (list.length < 3) {
      list.push({ fragmentId: row.id, orchestrationId: row.orchestration_id, fragmentKey: row.fragment_key });
    }
  }
  const ids = [...packetIds];
  out.packets.total = ids.length;
  for (let at = 0; at < ids.length; at += 500) {
    const batch = ids.slice(at, at + 500);
    const statuses = await getDb().all<{ status: string; n: number }>(
      `SELECT status, COUNT(*) AS n FROM research_orchestrations
        WHERE id IN (${batch.map(() => '?').join(', ')}) GROUP BY status`,
      batch,
    );
    for (const entry of statuses) {
      out.packets.byStatus[entry.status] = (out.packets.byStatus[entry.status] ?? 0) + Number(entry.n);
    }
  }
  return out;
}
