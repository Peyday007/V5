/**
 * The research half of the tool surface.
 *
 * Step 7 exposed nine reads and five queue operations, and Step 8 connected a
 * real Claude to them. Between them they proved a worker can be told what to
 * do. What no tool could do was let it say what it found: the scopes
 * `research:read`, `research:propose`, `research:write`, `claims:write`,
 * `contradictions:write`, `checkpoints:write` and `blockers:report` had existed
 * since Step 4 and not one of them gated anything. A worker's analysis went
 * into a chat log and nowhere durable.
 *
 * These eight close that, and the constraint they are all built around is one
 * sentence: **a worker submits, and the Brain decides.**
 *
 * Not one of them writes an accepted claim. `brain_submit_claims` stores
 * everything unaccepted; `applyGate` decides, in `submission.ts`, in the same
 * function the in-process orchestrator calls. There is no branch in that code
 * for "this came from a worker", which is the property worth having: the remote
 * path cannot be looser than the local one because it is not a different path.
 *
 * Nor does any of them tell a worker what to say. `brain_get_assignment` hands
 * back the fragment's declaration — the question and the boundaries it will be
 * judged against — and no prompt. That distinction is the same one the work
 * type registry draws, at the other end of the same wire.
 *
 * Everything else is inherited rather than re-earned. Authorization is
 * `policy.ts` at execution time, through the one `authorize` in `toolkit.ts`.
 * A refusal is `NOT_FOUND` and names nothing. Every mutation is fenced by the
 * lease and keyed from the work item. None of them is filtered out of
 * `tools/list` for a caller who may not use it, because a list that varies by
 * principal is a permission oracle.
 */
import { routeName } from '../services/research/schema.ts';
import crypto from 'node:crypto';
import { RETRIEVAL_STATES } from '../domain/types.ts';
import type {
  RetrievalState,
  Principal,
  ResearchFragment,
  ResearchOrchestration,
  WorkItem,
} from '../domain/types.ts';
import { outcomeFor, TERMINAL_ORCHESTRATION } from '../services/research/outcome.ts';
import { currentFragments as currentFragmentsForOutcome } from '../repos/research.ts';
import { blockFragment } from '../services/research/orchestrator.ts';
import {
  ASSIGNMENT_VERDICTS,
  AUDIT_VERDICTS,
  CONSISTENCY_RELATIONS,
  CONTRADICTION_STATES,
  GAP_CLASSIFICATIONS,
} from '../domain/types.ts';
import {
  COMMERCIAL_STRUCTURES,
  COMPLIANCE_LAYERS,
  COST_COMPONENTS,
  DEAL_FINDINGS,
  DEAL_FINDING_GUIDE,
  validateDealFinding,
} from '../domain/dealflow.ts';
import type { DealFinding } from '../domain/types.ts';
import { withExistenceMemo } from '../services/storage.ts';
import {
  PUZZLE_COST_COMPONENTS,
  PUZZLE_ECONOMIC_COMPONENTS,
  PUZZLE_FINDINGS,
  PUZZLE_FINDING_GUIDE,
  PUZZLE_PRODUCT_CLASSES,
  PUZZLE_REVENUE_COMPONENTS,
  PUZZLE_RIGHTS_CONSTRAINTS,
  validatePuzzleFinding,
} from '../domain/puzzle.ts';
import type { PuzzleFinding, PuzzleProductClass } from '../domain/types.ts';
import {
  TerminalEffectFailure,
  type OperationNamespace,
} from '../services/effects/engine.ts';
import {
  parseAdversarialPass,
  parseJudgePass,
  parsePrimaryPass,
  type JudgePassOutput,
} from '../services/audit/schema.ts';
import { recordAuditPasses } from '../services/audit/pipeline.ts';
import { lineageForWorker, missionRequiredTier } from '../services/research/auditAdmission.ts';
import { auditMatrixVerdict } from '../services/research/auditEligibility.ts';
import {
  auditBriefFor,
  AuditBriefUnavailable,
  earlierAuditRole,
  ROLE_PASS_ORDINAL,
} from '../services/research/auditBrief.ts';
import {
  auditRoundFor,
  auditRoundStartedAt,
  passesInCurrentRound,
} from '../services/research/auditRound.ts';
import { recomputeProject } from '../services/stateEngine.ts';
import { AUDIT_ROLES, type AuditRole } from '../services/queue/workTypes.ts';
import { assignmentFor } from '../services/research/assignment.ts';
import { explainLaneProblems, laneProblems } from '../services/research/lanes.ts';
import { isLaneId, laneIdFrom, LANE_NECESSITIES } from '../domain/evidenceLanes.ts';
import {
  METHOD,
  MONETIZATION_METHODS,
  validateMonetizationMethod,
} from '../domain/monetization.ts';
import type { MonetizationMethod } from '../domain/types.ts';
import {
  OPPORTUNITY_SIGNALS,
  SIGNAL_GUIDE,
  isOpportunitySignal,
  validateClosesOn,
  type OpportunitySignal,
} from '../domain/opportunitySignals.ts';
import {
  CAPITAL_REQUIREMENTS_GUIDE,
  FINDING_GUIDE,
  STRUCTURAL_FINDINGS,
  subjectVocabularyFor,
  validateStructural,
} from '../domain/industry.ts';
import {
  LABOR_FINDINGS,
  LABOR_FINDING_GUIDE,
  LABOR_SUBJECT_GUIDE,
  validateLabor,
} from '../domain/labor.ts';
import { RATE_BASES } from '../domain/types.ts';
import type { LaborFinding, StructuralFinding } from '../domain/types.ts';
import {
  CAPABILITY_FINDINGS,
  describeQualifiers,
  describeVocabularies,
  FINDING_GUIDE as CAPABILITY_FINDING_GUIDE,
  validateCapabilityFinding,
} from '../domain/manufacturing.ts';
import type { CapabilityFinding } from '../domain/types.ts';
import type { EvidenceLane, LaneNecessity } from '../domain/types.ts';
import { coverProposal, whyNotRepeated, whyNotResearched } from '../services/research/coverageGate.ts';
import { planDependencies } from '../services/research/splitting.ts';
import {
  gateFragment,
  recordFragmentClaims,
  type ClaimVerification,
} from '../services/research/submission.ts';
import {
  SCOPE_DIMENSIONS,
  SCOPE_MATCH_SUBMISSION_VALUES,
  declaredScopeOf,
  scopeAnswerRefusal,
  validateMeasurement,
  type ClaimScopeBasis,
  type ClaimScopeMatch,
} from '../services/research/schema.ts';
import { CLAIM_TYPES } from '../domain/types.ts';
import {
  createFragments,
  getClaim,
  FragmentBudgetRefused,
  getFragment,
  getOrchestration,
  listClaimsForFragment,
  markContradiction,
  startPass,
  finishPass,
  updateFragment,
  updateOrchestration,
} from '../repos/research.ts';
import { checkpointWork, listCheckpoints, TooManyCheckpoints } from '../repos/workQueue.ts';
import { getOperation } from '../repos/idempotency.ts';
import { classifyContradiction } from '../services/research/contradictions.ts';
import { applyProposal } from '../services/research/intelligence/proposals.ts';
import {
  assertCitable,
  NothingToFile,
  readBackFiledPacket,
  registerResearchPacket,
  UncitableClaims,
} from '../services/research/filing.ts';
import { conflictError, invalidInput, limitExceeded, notFoundError } from './errors.ts';
import {
  COMPLETE_NAMESPACE,
  MUTATING,
  READ_ONLY,
  idempotentEffect,
  idempotentQueueMutation,
  optionalIdempotencyKey,
  optionalString,
  proofFrom,
  requireOwnedItem,
  requiredString,
  workerOnly,
  type McpTool,
} from './toolkit.ts';

/* ------------------------------------------------------------------------ */
/* Bounds                                                                    */
/* ------------------------------------------------------------------------ */

/**
 * Every bound here is a refusal rather than a truncation.
 *
 * Truncating a claim ledger would file half a fragment's evidence and report
 * success, and the gate would then judge a fragment against a ledger nobody
 * meant to submit. A worker that overshot needs to know it overshot.
 */
export const MAX_CLAIMS_PER_SUBMISSION = 60;
export const MAX_FRAGMENTS_PER_PLAN = 40;
export const MAX_CLAIM_CHARS = 2000;
export const MAX_EXCERPT_CHARS = 4000;
export const MAX_REPORT_CHARS = 400 * 1024;
export const MAX_NOTE_CHARS = 2000;
export const MAX_LIST_ITEMS = 30;
export const MAX_LIST_ITEM_CHARS = 400;

/* ------------------------------------------------------------------------ */
/* Namespaces                                                                */
/* ------------------------------------------------------------------------ */

/**
 * Named for the operation, not the door it came through — the same rule the
 * queue namespaces follow. `research.claims` rather than `mcp.research.claims`,
 * because the identity of "record the ledger for work item X" does not change
 * with the transport that asked for it.
 *
 * `principalScope: 'PROJECT'` throughout: submitting one fragment's claims is
 * one intent however many principals arrive at it, which is exactly what that
 * field is for.
 */
function namespace(name: string): OperationNamespace {
  return { name, version: 1, principalScope: 'PROJECT', retention: 'STANDARD' };
}

const PLAN_NAMESPACE = namespace('research.plan');
const CLAIMS_NAMESPACE = namespace('research.claims');
const VERIFY_NAMESPACE = namespace('research.verify');
const CONTRADICTION_NAMESPACE = namespace('research.contradiction');
const BLOCKER_NAMESPACE = namespace('research.blocker');
const SYNTHESIS_NAMESPACE = namespace('research.synthesis');
const REVISION_NAMESPACE = namespace('research.plan-revision');

/* ------------------------------------------------------------------------ */
/* Argument reading                                                          */
/* ------------------------------------------------------------------------ */

function objectArray(args: Record<string, unknown>, field: string, max: number): Record<string, unknown>[] {
  const value = args[field];
  if (!Array.isArray(value)) throw invalidInput(`${field} is required and must be an array.`);
  if (value.length === 0) throw invalidInput(`${field} must contain at least one entry.`);
  if (value.length > max) {
    throw invalidInput(`${field} may contain at most ${max} entries; this one has ${value.length}.`);
  }
  return value.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw invalidInput(`${field}[${index}] must be an object.`);
    }
    return entry as Record<string, unknown>;
  });
}

function str(row: Record<string, unknown>, field: string, where: string, max: number): string {
  const value = row[field];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalidInput(`${where}.${field} is required and must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw invalidInput(`${where}.${field} may be at most ${max} characters.`);
  }
  return trimmed;
}

/**
 * Evidence lanes from a worker's fragment proposal.
 *
 * The id is refused rather than repaired when it is not id-shaped. A lane id
 * is the key coverage counts by, and quietly slugging a sentence into one
 * would leave the plan believing it had named a concept when it had named a
 * paragraph — which is exactly the state the packet before this could not get
 * out of.
 */
function laneList(row: Record<string, unknown>, field: string, where: string): EvidenceLane[] {
  const value = row[field];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidInput(`${where}.${field} must be an array.`);
  const lanes: EvidenceLane[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const at = `${where}.${field}[${index}]`;
    /**
     * A bare string is still accepted, with a derived id.
     *
     * The rule being enforced is that a *description is not an identifier*, and
     * deriving a short stable id from one honours that — where refusing the
     * whole plan would only mean a worker that phrased it the old way loses its
     * planning pass. What is refused is an `id` that was supplied and is not
     * id-shaped: that is somebody trying to name a concept and putting a
     * sentence in the slot, which is the mistake worth stopping.
     *
     * The plan schema's `laneArray` makes exactly the same accommodation, and
     * the two must agree — a fragment proposed through one path and replanned
     * through the other has to mean the same thing.
     */
    if (typeof entry === 'string') {
      const description = entry.trim();
      if (description.length === 0) throw invalidInput(`${at} is empty.`);
      const derived = laneIdFrom(description);
      if (seen.has(derived)) throw invalidInput(`${at} derives the lane id "${derived}" twice.`);
      seen.add(derived);
      lanes.push({ id: derived, description, necessity: 'REQUIRED' });
      continue;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalidInput(`${at} must be an object with id, description and necessity.`);
    }
    const lane = entry as Record<string, unknown>;
    /**
     * Read raw, judged by `isLaneId`.
     *
     * Not through `str(..., 40)`: a sentence in the id slot is longer than 40
     * characters, so the length check would fire first and answer "may be at
     * most 40 characters" — true, and useless. `isLaneId` enforces the same
     * bound and lets the message say what an identifier actually is, which is
     * the thing the caller got wrong.
     */
    const rawId = lane['id'];
    if (typeof rawId !== 'string') throw invalidInput(`${at}.id must be a string.`);
    const id = rawId.trim();
    if (!isLaneId(id)) {
      throw invalidInput(
        `${at}.id is ${JSON.stringify(id.slice(0, 60))}, which is not an identifier. Use ` +
          'lowercase letters, digits and underscores, starting with a letter — ' +
          '"operative_authority", "exemptions_or_inclusions", "regulator_guidance". The sentence ' +
          'goes in "description".',
      );
    }
    if (seen.has(id)) throw invalidInput(`${at}.id "${id}" is declared twice in one fragment.`);
    seen.add(id);
    lanes.push({
      id,
      description: str(lane, 'description', at, MAX_LIST_ITEM_CHARS),
      necessity: oneOf(lane, 'necessity', at, LANE_NECESSITIES, 'REQUIRED') as LaneNecessity,
    });
  }
  return lanes;
}

function maybeStr(row: Record<string, unknown>, field: string, where: string, max: number): string | null {
  const value = row[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalidInput(`${where}.${field} must be a string when present.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) throw invalidInput(`${where}.${field} may be at most ${max} characters.`);
  return trimmed;
}

function strList(row: Record<string, unknown>, field: string, where: string): string[] {
  const value = row[field];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidInput(`${where}.${field} must be an array of strings.`);
  if (value.length > MAX_LIST_ITEMS) {
    throw invalidInput(`${where}.${field} may contain at most ${MAX_LIST_ITEMS} entries.`);
  }
  return value.map((entry, index) => {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw invalidInput(`${where}.${field}[${index}] must be a non-empty string.`);
    }
    const trimmed = entry.trim();
    if (trimmed.length > MAX_LIST_ITEM_CHARS) {
      throw invalidInput(`${where}.${field}[${index}] may be at most ${MAX_LIST_ITEM_CHARS} characters.`);
    }
    return trimmed;
  });
}

function bool(row: Record<string, unknown>, field: string, where: string, fallback: boolean): boolean {
  const value = row[field];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw invalidInput(`${where}.${field} must be a boolean when present.`);
  return value;
}

function confidence(row: Record<string, unknown>, where: string): number {
  const value = row['confidence'];
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw invalidInput(`${where}.confidence must be a number between 0 and 1.`);
  }
  return value;
}

function oneOf<T extends string>(
  row: Record<string, unknown>,
  field: string,
  where: string,
  allowed: readonly T[],
  fallback?: T,
): T {
  const value = row[field];
  if ((value === undefined || value === null) && fallback !== undefined) return fallback;
  // Matched exactly. No substring matching, no closest value, no inference —
  // §8's rule about enums, which applies here for the same reason it applies to
  // an audit verdict: a value that was nearly right is a value that was wrong.
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw invalidInput(`${where}.${field} must be one of ${allowed.join(', ')}.`);
  }
  return value as T;
}

/* ------------------------------------------------------------------------ */
/* Resolving the work item to its assignment                                 */
/* ------------------------------------------------------------------------ */

/**
 * A claimed research item, its orchestration and its fragment — or a refusal.
 *
 * Everything is resolved from the item's own columns. A worker names the work
 * item and its lease; it never names the orchestration or the fragment, so
 * there is no argument through which one item's lease could reach another
 * item's assignment.
 *
 * `expectType` is checked because the work type is what the whole design rests
 * on: submitting claims against a `RESEARCH_AUDIT` item would be recording
 * research nobody asked for, under a lease that was issued for something else.
 */
async function resolveResearch(
  principal: Principal,
  args: Record<string, unknown>,
  scope: Parameters<typeof requireOwnedItem>[2],
  expectType: string,
): Promise<{
  item: WorkItem;
  orchestration: ResearchOrchestration;
  fragment: ResearchFragment | null;
}> {
  const item = await requireOwnedItem(principal, requiredString(args, 'work_item_id'), scope);
  if (!item) throw notFoundError();
  if (item.workType !== expectType) throw notFoundError();
  if (!item.orchestrationId) throw notFoundError();

  const orchestration = await getOrchestration(item.orchestrationId);
  if (!orchestration || orchestration.projectId !== item.projectId) throw notFoundError();

  const fragment = item.fragmentId ? await getFragment(item.fragmentId) : null;
  if (item.fragmentId && (!fragment || fragment.orchestrationId !== orchestration.id)) {
    throw notFoundError();
  }
  return { item, orchestration, fragment };
}

/**
 * Which Routine and account this worker ran on.
 *
 * Resolved from `fleet_routines.worker_id`, which is observed rather than
 * declared: the arrival-crediting path in `assignNextBin` binds it from the
 * dispatch row that produced the worker, so nothing the worker says about
 * itself contributes. That is the same rule the queue applies to ownership,
 * applied to attribution.
 *
 * Both nulls when the worker is not bound to any registered Routine — a local
 * worker, a Routine registered after the fact, or a fleet with no registry.
 * Nothing is invented to fill them, because `checkIndependence` counts unknown
 * lineage as a violation rather than as a pass, and a fabricated account id
 * would turn a refusal into an approval.
 */
async function executionLineage(
  workerId: string,
  credentialId: string | null,
): Promise<{ routineId: string | null; accountId: string | null; sessionRef: string }> {
  return lineageForWorker({ workerId, credentialId });
}

/**
 * Record the pass this submission was, before it is acted on.
 *
 * §12 requires every pass to be written down with its exact prompt, that
 * prompt's sha-256 and the raw reply. A worker-driven pass has no prompt Brain
 * issued — the whole point is that Brain did not write one — so what is stored
 * is what Brain *did* issue: the assignment it handed over. Storing an empty
 * string would satisfy the column and record nothing.
 */
async function recordPass(input: {
  orchestration: ResearchOrchestration;
  fragmentId: string | null;
  passKey: Parameters<typeof startPass>[0]['passKey'];
  ordinal: number;
  attempt: number;
  workerId: string;
  /**
   * The credential this submission authenticated with.
   *
   * Server-derived and per-activation, so it is the session dimension the
   * signed matrix compares the judge on. Never a body field: a Routine that
   * could name its own session could name somebody else's.
   */
  credentialId: string | null;
  assignment: string;
  raw: unknown;
}): Promise<string> {
  const lineage = await executionLineage(input.workerId, input.credentialId);
  const pass = await startPass({
    orchestrationId: input.orchestration.id,
    fragmentId: input.fragmentId,
    passKey: input.passKey,
    ordinal: input.ordinal,
    attempt: input.attempt,
    // The worker is the provider here, and saying so is the point: a pass row
    // that claimed a model name Brain never called would be a fabrication.
    provider: 'WORKER',
    model: input.workerId,
    prompt: input.assignment,
    promptSha256: crypto.createHash('sha256').update(input.assignment, 'utf8').digest('hex'),
    executorWorkerId: input.workerId,
    executorRoutineId: lineage.routineId,
    executorAccountId: lineage.accountId,
    executorSessionRef: lineage.sessionRef || null,
  });
  await finishPass(pass.id, {
    status: 'COMPLETE',
    rawResponse: JSON.stringify(input.raw).slice(0, MAX_REPORT_CHARS),
    parsed: input.raw,
  });
  return pass.id;
}

/**
 * The gap shape, identical for the primary's candidates and the judge's
 * classifications, because they are the same thing at two stages.
 */
/**
 * One classified gap.
 *
 * Two of these fields are conditionally required and JSON Schema cannot say
 * so, which means the only place a caller can learn it is here: a gap
 * classified OTHER_LAYER must name `owning_layer`, and one classified
 * TARGETED_RESEARCH_GAP must state a `research_question`. Both are refused by
 * the validator otherwise — a handoff to nobody is not a handoff, and a
 * research gap with no question is not something a run could answer.
 */
const GAP_SCHEMA = {
  type: 'object',
  properties: {
    classification: { type: 'string', enum: [...GAP_CLASSIFICATIONS] },
    title: { type: 'string' },
    detail: { type: 'string' },
    justification: { type: 'string' },
    owning_layer: {
      type: 'string',
      description: 'Required when classification is OTHER_LAYER.',
    },
    research_question: {
      type: 'string',
      description: 'Required when classification is TARGETED_RESEARCH_GAP.',
    },
    expected_contribution: { type: 'string' },
  },
  required: ['classification', 'title'],
  additionalProperties: false,
} as const;

const AUDIT_NAMESPACE = namespace('research.audit');

/**
 * Which audit role this item is, from its stored payload.
 *
 * The payload was validated at enqueue time against a closed set, so this
 * cannot be a value the registry does not know — but it is checked again
 * rather than cast, because a row that predates a registry change would
 * otherwise be read as whatever the code now expects.
 */
function auditRoleOf(item: WorkItem): AuditRole {
  const role = item.payload['role'];
  if (typeof role !== 'string' || !AUDIT_ROLES.includes(role as AuditRole)) {
    throw notFoundError();
  }
  return role as AuditRole;
}

/* ------------------------------------------------------------------------ */
/* The tools                                                                 */
/* ------------------------------------------------------------------------ */

const getAssignmentTool: McpTool = {
  name: 'brain_get_assignment',
  title: 'Read the assignment for claimed work',
  description:
    'The research assignment behind a research work item: the orchestration, this fragment\'s ' +
    'question and every boundary it will be judged against, what its dependencies established, ' +
    'and any checkpoints an earlier attempt left. On a RESEARCH_VERIFY item it also carries ' +
    'claims_to_verify — every claim awaiting a verdict, with its id, its source and its scope. ' +
    'That is where the claim ids come from; you do not need to have submitted them yourself. ' +
    'Read this before researching — the item itself carries none of it. A read, so it does not ' +
    'require the lease; every tool that writes does.',
  inputSchema: {
    type: 'object',
    properties: { work_item_id: { type: 'string' } },
    required: ['work_item_id'],
    additionalProperties: false,
  },
  annotations: { title: 'Read the assignment', ...READ_ONLY },
  run: async (args, { principal }) => {
    const item = await requireOwnedItem(principal, requiredString(args, 'work_item_id'), 'research:read');
    if (!item) throw notFoundError();
    const view = await assignmentFor(item);
    // An item that is not research work and one whose orchestration is gone get
    // the same answer, and it is the same answer as an item belonging to
    // somebody else. Invariant 23 at this boundary too.
    if (!view) throw notFoundError();
    /*
     * Worker instructions carry the objective they serve (research-system release 03 §3): the research system's own
     * governing intent — id, version, digest, source and the owner's words — and says when the fragment was dispatched
     * under a superseded one. The words are context for the
     * worker; the enforcement is at dispatch (`createFragments`) and acceptance (`acceptanceTransition`), never this prompt.
     */
    const objective = await assignmentObjective(item.fragmentId ?? null);
    return { projectId: item.projectId, value: { assignment: view, governingObjective: objective } };
  },
};

async function assignmentObjective(fragmentId: string | null) {
  const gate = await import('../services/intent/gate.ts');
  const g = await gate.governing(gate.RESEARCH_INTENT).catch(() => null);
  if (!g) return { intentId: gate.RESEARCH_INTENT, held: 'the governing research objective cannot be read: evidence from this work is held at acceptance until it can' };
  // The stamp the fragment was dispatched under (written once, at creation); never refreshed by reading the assignment.
  const stamp = fragmentId ? await (await import('../services/research/submission.ts')).fragmentIntentStamp(fragmentId) : null;
  if (stamp && stamp.intentId === g.intentId && stamp.digest !== g.digest) return { intentId: g.intentId, version: g.version, digest: g.digest, source: g.sourceLocator, ownerWords: g.verbatim, stale: `this fragment was dispatched under ${stamp.intentId} v${stamp.version}; its evidence will be held at acceptance — it is redone under the governing objective` };
  return { intentId: g.intentId, version: g.version, digest: g.digest, source: g.sourceLocator, ownerWords: g.verbatim };
}

const checkpointTool: McpTool = {
  name: 'brain_checkpoint_work',
  title: 'Record progress on claimed work',
  description:
    'Leave a short durable note about where you have got to. The queue is at-least-once: if ' +
    'your lease expires mid-research the item goes to another attempt, which reads these. ' +
    'Notes are bounded and append-only — do not put a source, a credential or a page of ' +
    'fetched text in one.',
  inputSchema: {
    type: 'object',
    properties: {
      work_item_id: { type: 'string' },
      lease_id: { type: 'string' },
      lease_generation: { type: 'integer' },
      note: { type: 'string', description: 'What you have established or ruled out so far.' },
    },
    required: ['work_item_id', 'lease_id', 'lease_generation', 'note'],
    additionalProperties: false,
  },
  annotations: { title: 'Record progress', ...MUTATING },
  run: async (args, { principal }) => {
    const workerId = workerOnly(principal);
    const item = await requireOwnedItem(
      principal,
      requiredString(args, 'work_item_id'),
      'checkpoints:write',
    );
    if (!item) throw notFoundError();
    const proof = proofFrom(args, item.id, workerId);
    const note = requiredString(args, 'note');

    // Not wrapped in Step 6, for the same reason a heartbeat is not: there is
    // no effect to duplicate. A checkpoint is an append to an append-only
    // table, and a repeated note is a repeated note — visible, harmless, and
    // cheaper to allow than to reserve an operation record for.
    try {
      const result = await checkpointWork(proof, note);
      if (!result.ok) throw notFoundError();
    } catch (error) {
      if (error instanceof TooManyCheckpoints) throw conflictError(error.message);
      throw error;
    }

    return {
      projectId: item.projectId,
      value: { workItemId: item.id, checkpoints: (await listCheckpoints(item.id)).length },
    };
  },
};

const proposeFragmentsTool: McpTool = {
  name: 'brain_propose_fragments',
  title: 'Propose the fragments for an assignment',
  description:
    'Decompose the assignment into bounded fragments. A fragment is one question you could ' +
    'actually answer, with the boundaries that make an answer checkable: geography, timeframe, ' +
    'population, definitions, the evidence lanes it needs, what may and may not be cited, what ' +
    'done means, and how many independent sources it takes. A fragment missing those cannot be ' +
    'judged and is refused here. Proposals only — nothing is researched until the plan is ' +
    'approved, and the result tells you which approval this packet is waiting for and what to ' +
    'do next.',
  inputSchema: {
    type: 'object',
    properties: {
      work_item_id: { type: 'string' },
      lease_id: { type: 'string' },
      lease_generation: { type: 'integer' },
      rationale: { type: 'string', description: 'Why this decomposition and not another.' },
      fragments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'Stable handle, e.g. market-size-us-2023.' },
            question: { type: 'string' },
            geography: { type: 'string' },
            timeframe: { type: 'string' },
            population: { type: 'string' },
            definitions: { type: 'string' },
            required_evidence: {
              type: 'array',
              description:
                'The lanes this fragment is asking for. Each is an object: `id` is a short, ' +
                'stable identifier a claim will name to fill it (lowercase letters, digits and ' +
                'underscores, at most 40 characters — "operative_authority", not a sentence); ' +
                '`description` is the question in full; `necessity` is REQUIRED, CONDITIONAL or ' +
                'OPTIONAL. Only a REQUIRED lane failing blocks the fragment, so a lane that asks ' +
                'whether something exists at all — a regulator advisory, if any — is CONDITIONAL, ' +
                'not REQUIRED. An acceptable category of source is not automatically a mandatory ' +
                'coverage requirement.',
              items: {
                oneOf: [
                  {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      description: { type: 'string' },
                      necessity: { type: 'string', enum: [...LANE_NECESSITIES] },
                    },
                    required: ['id', 'description', 'necessity'],
                    additionalProperties: false,
                  },
                  // A bare description, kept so an older phrasing still plans.
                  // Its id is derived, which names whatever the sentence opened
                  // with rather than the concept — declare the object instead.
                  { type: 'string' },
                ],
              },
            },
            acceptable_source_types: { type: 'array', items: { type: 'string' } },
            excluded_source_types: { type: 'array', items: { type: 'string' } },
            completion_criteria: { type: 'array', items: { type: 'string' } },
            depends_on: { type: 'array', items: { type: 'string' } },
            min_independent_sources: { type: 'integer', minimum: 1 },
            why_it_matters: { type: 'string' },
          },
          required: ['key', 'question', 'required_evidence', 'completion_criteria'],
          additionalProperties: false,
        },
      },
      idempotency_key: { type: 'string' },
    },
    required: ['work_item_id', 'lease_id', 'lease_generation', 'fragments'],
    additionalProperties: false,
  },
  annotations: { title: 'Propose fragments', ...MUTATING },
  run: async (args, { principal, requestId }) => {
    const workerId = workerOnly(principal);
    const { item, orchestration } = await resolveResearch(
      principal,
      args,
      'research:propose',
      'RESEARCH_PLAN',
    );
    const proof = proofFrom(args, item.id, workerId);
    const rows = objectArray(args, 'fragments', MAX_FRAGMENTS_PER_PLAN);

    const keys = new Set<string>();
    const proposed = rows.map((row, index) => {
      const where = `fragments[${index}]`;
      const key = str(row, 'key', where, 64);
      if (keys.has(key)) throw invalidInput(`${where}.key duplicates an earlier fragment.`);
      keys.add(key);

      const requiredEvidence = laneList(row, 'required_evidence', where);
      const completionCriteria = strList(row, 'completion_criteria', where);
      // The two declarations the gate cannot work without. A fragment with no
      // lanes has nothing to cover and a fragment with no completion criteria
      // has no standard to be judged against, so both would be accepted
      // vacuously — which is the one outcome worse than being rejected.
      if (requiredEvidence.length === 0) {
        throw invalidInput(`${where}.required_evidence must name at least one evidence lane.`);
      }
      if (completionCriteria.length === 0) {
        throw invalidInput(`${where}.completion_criteria must say what done means.`);
      }

      const minSources = row['min_independent_sources'];
      if (minSources !== undefined && minSources !== null) {
        if (typeof minSources !== 'number' || !Number.isInteger(minSources) || minSources < 1) {
          throw invalidInput(`${where}.min_independent_sources must be an integer of at least 1.`);
        }
      }

      return {
        key,
        question: str(row, 'question', where, MAX_CLAIM_CHARS),
        geography: maybeStr(row, 'geography', where, MAX_LIST_ITEM_CHARS),
        timeframe: maybeStr(row, 'timeframe', where, MAX_LIST_ITEM_CHARS),
        population: maybeStr(row, 'population', where, MAX_LIST_ITEM_CHARS),
        definitions: maybeStr(row, 'definitions', where, MAX_CLAIM_CHARS),
        requiredEvidence,
        acceptableSourceTypes: strList(row, 'acceptable_source_types', where),
        excludedSourceTypes: strList(row, 'excluded_source_types', where),
        completionCriteria,
        dependsOn: strList(row, 'depends_on', where),
        minIndependentSources: typeof minSources === 'number' ? minSources : 2,
        whyItMatters: maybeStr(row, 'why_it_matters', where, MAX_CLAIM_CHARS),
      };
    });

    // A dependency on a fragment nobody proposed cannot be satisfied and would
    // leave the packet permanently waiting, so it is caught now rather than
    // discovered when the runner cannot order the work.
    for (const fragment of proposed) {
      for (const dependency of fragment.dependsOn) {
        if (!keys.has(dependency)) {
          throw invalidInput(
            `Fragment "${fragment.key}" depends on "${dependency}", which is not in this plan.`,
          );
        }
        if (dependency === fragment.key) {
          throw invalidInput(`Fragment "${fragment.key}" depends on itself.`);
        }
      }
    }

    /**
     * And no cycles.
     *
     * The check above catches a dependency on a fragment nobody proposed and a
     * fragment depending on itself. It does not catch two that each wait on the
     * other, or any longer ring — every key exists, nothing is self-referential,
     * and not one of them can ever start. The runner would order none of them,
     * they would sit QUEUED, and the packet would report fragments in progress
     * that no worker can ever be handed.
     *
     * The push path has always refused this: `planDependencies` reports cycles
     * rather than breaking them arbitrarily, because picking one to go first
     * hides a planning mistake. The worker path never called it. That is the
     * same shape as §13's coverage check — a rule one path had and the other
     * did not — and the fix is to call the existing function rather than write
     * a second opinion about what a cycle is.
     */
    const graph = planDependencies(
      proposed.map((fragment, index) => ({
        fragmentKey: fragment.key,
        dependsOn: fragment.dependsOn,
        priority: 5,
        fragmentIndex: index,
      })),
    );
    if (graph.cycles.length > 0) {
      const rings = graph.cycles.map((cycle) => cycle.join(' -> ')).join('; ');
      throw invalidInput(
        `This plan has a dependency cycle: ${rings}. Each fragment in a ring waits for the ` +
          'next, so none of them can ever start. Decide which question is answerable on its ' +
          'own and make the others depend on it.',
      );
    }

    /**
     * A fragment that names a sibling has to declare it.
     *
     * Prose and declaration are read by different things. The runner orders
     * work from `depends_on`; the researcher is handed the question. So a
     * question reading "the licence identified in ca-licence-trigger" with an
     * empty `depends_on` produces a fragment that *says* it builds on another
     * and is scheduled as though it does not — researched in the same wave,
     * with none of that fragment's accepted claims in its assignment, free to
     * reach a different answer than the sibling it cites.
     *
     * This is not a style rule. It happened on the first real packet: five
     * penalty fragments each named their state's trigger fragment in the
     * question, the plan was approved, and all twelve went ready at once.
     * Nothing was wrong with any single declaration, which is exactly why
     * nothing caught it.
     *
     * Refused rather than inferred. Adding the dependency here would be the
     * Brain deciding what the plan meant, and a fragment's declarations are
     * what its gate is applied against — they have to be the author's.
     */
    for (const fragment of proposed) {
      const declared = new Set(fragment.dependsOn);
      for (const sibling of keys) {
        if (sibling === fragment.key || declared.has(sibling)) continue;
        if (!fragment.question.includes(sibling)) continue;
        throw invalidInput(
          `Fragment "${fragment.key}" names "${sibling}" in its question but does not list it in ` +
            'depends_on. The runner orders work from depends_on and the researcher reads the ' +
            'question, so as written this fragment would be researched alongside the one it says ' +
            'it builds on, without its findings. Declare the dependency, or ask the question ' +
            'without naming the other fragment.',
        );
      }
    }

    const rationale = optionalString(args, 'rationale') ?? '';

    const outcome = await idempotentEffect(
      {
        namespace: PLAN_NAMESPACE,
        principal,
        projectId: item.projectId,
        proof,
        suppliedKey: optionalIdempotencyKey(args),
        requestId,
        payload: { workItemId: item.id, operation: 'propose-fragments' },
      },
      async () => {
        const passId = await recordPass({
          orchestration,
          fragmentId: null,
          passKey: 'PLAN',
          ordinal: 1,
          attempt: orchestration.attempt,
          workerId,
          credentialId: principal.credentialId,
          assignment: orchestration.assignment,
          raw: { rationale, fragments: proposed },
        });

        // §13, on this path too. Until now a proposal arriving here became
        // research without anybody asking what the project already held, so a
        // worker-run packet could spend the allowance re-establishing a fact
        // sitting in the archive. The decider is the same one the in-process
        // orchestrator uses; nothing here judges coverage itself.
        const coverage = await coverProposal({
          orchestration,
          proposed: proposed.map((fragment) => ({
            key: fragment.key,
            question: fragment.question,
            geography: fragment.geography,
            timeframe: fragment.timeframe,
            population: fragment.population,
            definitions: fragment.definitions,
            requiredEvidence: fragment.requiredEvidence,
            completionCriteria: fragment.completionCriteria,
            whyItMatters: fragment.whyItMatters,
          })),
        });
        const decisionFor = new Map(
          coverage.decisions.map((decision) => [decision.fragmentKey, decision]),
        );
        /*
         * A proposal that repeats a finished search against an unchanged
         * archive is not created: the same question, the same evidence and an
         * exhausted repair ladder buy the same answer. It is reported by name
         * and searched again once the archive's marker moves.
         */
        const toResearch = proposed.filter((fragment) => {
          const decision = decisionFor.get(fragment.key);
          return decision?.needsResearch !== false && !decision?.repeats;
        });
        const notRepeated = coverage.decisions
          .filter((decision) => decision.needsResearch && decision.repeats)
          .map((decision) => ({
            fragmentKey: decision.fragmentKey,
            repeats: decision.repeats!.fragmentId,
            why: whyNotRepeated(decision),
          }));

        /*
         * A plan the grant will not pay for is a refusal the worker can see,
         * not a crash.
         *
         * `createFragments` charges the standing authority's bounded-question
         * allowance and throws `FragmentBudgetRefused` when it is spent. §21
         * is explicit that a tool's own failure is a *result* rather than a
         * protocol error, because a refusal delivered as a transport failure
         * is one the consumer cannot see or react to. The packet then parks
         * for the owner on the next advance, with the raise control as its
         * answer.
         */
        let created;
        try {
          created = await createFragments(
          toResearch.map((fragment, index) => {
            const decision = decisionFor.get(fragment.key);
            return {
              orchestrationId: orchestration.id,
              projectId: orchestration.projectId,
              layerId: orchestration.layerId,
              fragmentIndex: index,
              fragmentKey: fragment.key,
              question: fragment.question,
              geography: fragment.geography,
              timeframe: fragment.timeframe,
              population: fragment.population,
              definitions: fragment.definitions,
              requiredEvidence: fragment.requiredEvidence,
              acceptableSourceTypes: fragment.acceptableSourceTypes,
              excludedSourceTypes: fragment.excludedSourceTypes,
              completionCriteria: fragment.completionCriteria,
              dependsOn: fragment.dependsOn,
              minIndependentSources: fragment.minIndependentSources,
              whyItMatters: fragment.whyItMatters,
              archiveMarker: coverage.archiveMarker,
              // What the archive already has that bears on this fragment, and
              // why it was not enough. A fragment that survives coverage
              // should say what it is adding to rather than start from
              // nothing — that is the difference between new evidence and a
              // second copy of the old evidence.
              ...(decision
                ? {
                    requirementIds: [decision.requirementId],
                    existingClaimIds: decision.claimIds,
                    whyExistingInsufficient: decision.reasons.join(' ') || null,
                  }
                : {}),
              // PLANNED, and it stays PLANNED. Nothing here queues research: a
              // browser-initiated run is planned in full and then stops until a
              // person approves it, which is §16 and is not negotiable by the
              // thing doing the proposing.
              status: 'PLANNED' as const,
            };
          }),
          );
        } catch (error) {
          if (!(error instanceof FragmentBudgetRefused)) throw error;
          throw limitExceeded(
            `${error.detail}. Nothing was created and nothing was spent. The person who ` +
              'granted this can raise that limit in Russell; everything already used stays used.',
          );
        }

        const answered = coverage.alreadyAnswered.map((decision) => ({
          fragmentKey: decision.fragmentKey,
          status: decision.status,
          why: whyNotResearched(decision),
          claimIds: decision.claimIds,
        }));

        // Every fragment answered by the archive is the best outcome this
        // module has, and it must not be reported through the branch that
        // means "nothing cleared the gate". The packet ends here, terminally,
        // saying why — there is nothing for a person to approve and nothing
        // for a worker to research.
        if (created.length === 0) {
          await updateOrchestration(orchestration.id, {
            status: 'CANCELLED',
            cancelReason:
              notRepeated.length > 0
                ? `${notRepeated.length} proposed fragment(s) repeat a search already run to the end ` +
                  'of its repair ladder against an unchanged archive' +
                  (answered.length > 0 ? `, and the project already answers ${answered.length}.` : '.')
                : answered.length > 0
                  ? `The project already answers all ${answered.length} proposed fragment(s).`
                  : 'No fragment was proposed.',
            cancelledAt: new Date().toISOString(),
          });
          return {
            resultRef: passId,
            resultSummary: `${answered.length} fragments already answered by the archive`,
            value: {
              proposed: 0,
              fragmentKeys: [] as string[],
              alreadyAnswered: answered,
              notRepeated,
              archive: {
                documentsRead: coverage.documentsRead,
                documentsUnreadable: coverage.documentsUnreadable,
                existingClaims: coverage.existingClaims,
              },
              status: 'NOTHING_TO_RESEARCH',
            },
          };
        }

        await updateOrchestration(orchestration.id, { status: 'PLANNING', currentPass: 'PLAN' });

        /*
         * Which kind of approval this packet is actually waiting for, and what
         * the worker has to do next.
         *
         * This said `AWAITING_APPROVAL` unconditionally, and the tool's own
         * description said "nothing is researched until a person approves". For
         * a packet carrying an approval envelope both are false, and the first
         * real one cost a full stop: the worker proposed all four fragments,
         * read that a human was needed, released the bin — *without completing
         * the work item*. Completing it is what calls `advancePacket`, and
         * `advancePacket` is where the envelope is evaluated. So the packet sat
         * at PLANNING with its plan written and nothing to trigger the check.
         *
         * The correction is to say the true thing. Brain knows which mode this
         * packet is in, from a column it owns, so the worker is told which
         * approval is coming and — in both modes — that the item it holds still
         * has to be completed. Nothing about the gate moves: the envelope is
         * still the only thing that may approve automatically, still applied by
         * a pure function over rows, still after this item finishes.
         */
        const automatic = orchestration.approvalEnvelopeId !== null;
        return {
          resultRef: passId,
          resultSummary: `${created.length} fragments proposed`,
          value: {
            proposed: created.length,
            fragmentKeys: created.map((fragment) => fragment.fragmentKey),
            alreadyAnswered: answered,
            notRepeated,
            archive: {
              documentsRead: coverage.documentsRead,
              documentsUnreadable: coverage.documentsUnreadable,
              existingClaims: coverage.existingClaims,
            },
            status: automatic ? 'AWAITING_SYSTEM_APPROVAL' : 'AWAITING_HUMAN_APPROVAL',
            nextStep: automatic
              ? 'Complete this work item now. This packet was preauthorized against a named ' +
                'approval envelope, so when the item completes Brain checks the plan against ' +
                'those limits by itself: if it fits, research is queued and you can carry on ' +
                'claiming work; if it does not, the packet stops for a person. Do not wait for ' +
                'anybody, and do not release without completing — nothing is checked until you do.'
              : 'Complete this work item now. The packet then waits for a person to approve the ' +
                'plan, and there is nothing more for you to do on it until they have. Do not ' +
                'release without completing: the plan you wrote is only submitted when the item ' +
                'finishes.',
          },
        };
      },
    );

    return {
      projectId: item.projectId,
      value: outcome.value,
      replayed: outcome.replayed,
      operationId: outcome.operationId,
    };
  },
};

/**
 * The retrieval state a worker reported, matched exactly.
 *
 * Anything unrecognised is refused rather than guessed at: a misspelled state
 * must not quietly excuse a claim from the rejection rate, which is the one
 * thing this field could be abused for.
 */
function retrievalStateOf(row: Record<string, unknown>, where: string): RetrievalState {
  const raw = row['retrieval_state'];
  if (raw === undefined || raw === null) return 'RETRIEVED';
  if (typeof raw !== 'string' || !(RETRIEVAL_STATES as readonly string[]).includes(raw)) {
    throw invalidInput(`${where}: retrieval_state must be one of ${RETRIEVAL_STATES.join(', ')}.`);
  }
  return raw as RetrievalState;
}

/**
 * The opening a claim says it establishes, or null.
 *
 * Refused rather than ignored when it is outside the closed set: a signal
 * stored as an unrecognised string would compare against nothing for ever,
 * which is exactly how `demand_signal` came to be matched by none of the
 * seventeen lane ids production actually wrote.
 */
function optionalSignal(row: Record<string, unknown>, where: string): OpportunitySignal | null {
  const raw = row['opportunity_signal'];
  if (raw === undefined || raw === null || raw === '') return null;
  if (!isOpportunitySignal(raw)) {
    throw invalidInput(
      `${where}: opportunity_signal must be one of ${OPPORTUNITY_SIGNALS.join(', ')}, ` +
        'or omitted when the claim is descriptive evidence rather than an opening.',
    );
  }
  return raw;
}

/**
 * How a claim says money would be made from the opening it establishes.
 *
 * Both conditions — matched exactly against the closed set, and refused
 * without a signal beside it — are `validateMonetizationMethod`'s, which is
 * also what the provider path in `services/research/schema.ts` calls, for the
 * reason `structuralOf` gives directly below. They were written here as a
 * private function and `ParsedClaim` carried no field at all, so the other
 * door had no rule rather than a different one — which is the fifth time, and
 * the first where the second reader did not exist. This is a rename of the
 * wire's field names onto a rule that lives somewhere both can reach.
 */
/**
 * The published deadline of the opening a claim establishes, or null.
 * `validateClosesOn` is the rule; the provider path calls it too.
 */
function optionalClosesOn(
  row: Record<string, unknown>,
  signal: OpportunitySignal | null,
  where: string,
): string | null {
  const checked = validateClosesOn({ where, closesOn: row['closes_on'], hasSignal: signal !== null });
  if (!checked.ok) throw invalidInput(checked.error);
  return checked.value;
}

/** How a claim was measured and how long it holds (W-11): `validateMeasurement`, which the provider path calls too. */
function optionalMeasurement(row: Record<string, unknown>, where: string) {
  const checked = validateMeasurement({
    where,
    method: row['method'],
    sampleSize: row['sample_size'],
    limitations: row['limitations'],
    validUntil: row['valid_until'],
    invalidatedBy: row['invalidated_by'],
  });
  if (!checked.ok) throw invalidInput(checked.error);
  return checked.value;
}

function optionalMethod(
  row: Record<string, unknown>,
  signal: OpportunitySignal | null,
  where: string,
): MonetizationMethod | null {
  const checked = validateMonetizationMethod({
    where,
    method: row['monetization_method'],
    hasSignal: signal !== null,
  });
  if (!checked.ok) throw invalidInput(checked.error);
  return checked.value;
}

/**
 * The structural declaration on one submitted claim.
 *
 * Delegated whole to `validateStructural`, which is also what the provider
 * path in `services/research/schema.ts` calls. The wire names are snake_case
 * and the parsed names are not, so this is a rename and nothing else — a
 * second copy of the *rule* here is how the two doors come to disagree about
 * what a valid declaration is, which this repository has had to record four
 * times.
 *
 * A refusal is an `INVALID_INPUT` tool error rather than a dropped field, so
 * the worker corrects one value and submits the same claims again on the same
 * item, with the attempt still there to spend.
 */
function structuralOf(
  row: Record<string, unknown>,
  where: string,
): {
  structuralFinding: StructuralFinding | null;
  structuralSubject: string | null;
  structuralQualifier: string | null;
  structuralAmountCents: number | null;
} {
  const parsed = validateStructural({
    where,
    finding: row['structural_finding'],
    subject: row['structural_subject'],
    qualifier: row['structural_qualifier'],
    amountCents: row['structural_amount_cents'],
  });
  if (!parsed.ok) throw invalidInput(parsed.error);
  return {
    structuralFinding: parsed.value.finding,
    structuralSubject: parsed.value.subject,
    structuralQualifier: parsed.value.qualifier,
    structuralAmountCents: parsed.value.amountCents,
  };
}

/**
 * The labor declaration on one submitted claim.
 *
 * `structuralOf`'s shape and its reasoning, delegated whole to `validateLabor`
 * so that the wire door and the provider door cannot disagree about what a
 * valid declaration is. A rename and nothing else.
 */
function laborOf(
  row: Record<string, unknown>,
  where: string,
): {
  laborFinding: LaborFinding | null;
  laborSubject: string | null;
  laborQualifier: string | null;
  laborRateCents: number | null;
} {
  const parsed = validateLabor({
    where,
    finding: row['labor_finding'],
    subject: row['labor_subject'],
    qualifier: row['labor_qualifier'],
    rateCents: row['labor_rate_cents'],
  });
  if (!parsed.ok) throw invalidInput(parsed.error);
  return {
    laborFinding: parsed.value.finding,
    laborSubject: parsed.value.subject,
    laborQualifier: parsed.value.qualifier,
    laborRateCents: parsed.value.rateCents,
  };
}

/**
 * The capability declaration on one submitted claim.
 *
 * The third question a claim can answer, beside the opening signal and the
 * industry structure. Same shape, same delegation and the same reason for it:
 * `services/research/schema.ts` calls this identical function for a pass a
 * provider returned, so the two doors cannot come to disagree about what a
 * valid declaration is.
 */
function capabilityOf(
  row: Record<string, unknown>,
  where: string,
): {
  capabilityFinding: CapabilityFinding | null;
  capabilitySubject: string | null;
  capabilityObservedOn: string | null;
  capabilityQualifier: string | null;
  capabilityBasis: string | null;
  capabilityAmountLowMinor: number | null;
  capabilityAmountHighMinor: number | null;
  capabilityCurrency: string | null;
} {
  const parsed = validateCapabilityFinding({
    where,
    finding: row['capability_finding'],
    subject: row['capability_subject'],
    observedOn: row['capability_observed_on'],
    qualifier: row['capability_qualifier'],
    basis: row['capability_basis'],
    amountLowMinor: row['capability_amount_low_minor'],
    amountHighMinor: row['capability_amount_high_minor'],
    currency: row['capability_currency'],
  });
  if (!parsed.ok) throw invalidInput(parsed.error);
  return {
    capabilityFinding: parsed.value.finding,
    capabilitySubject: parsed.value.subject,
    capabilityObservedOn: parsed.value.observedOn,
    capabilityQualifier: parsed.value.qualifier,
    capabilityBasis: parsed.value.basis,
    capabilityAmountLowMinor: parsed.value.amountLowMinor,
    capabilityAmountHighMinor: parsed.value.amountHighMinor,
    capabilityCurrency: parsed.value.currency,
  };
}

/**
 * The dealflow declaration on one submitted claim.
 *
 * Delegated whole to `validateDealFinding`, which is also what the provider
 * path in `services/research/schema.ts` calls. The wire names are snake_case
 * and the parsed names are not, so this is a rename and nothing else.
 *
 * `searched_repositories` is passed through because one finding — and only
 * one — asserts that something does not exist, and §14 is explicit that such a
 * claim is established by a documented search or not at all. Refusing it here
 * rather than at absorb time means the worker is told while it still has the
 * attempt to spend.
 */
function dealOf(
  row: Record<string, unknown>,
  where: string,
): {
  dealFinding: DealFinding | null;
  dealSubject: string | null;
  dealEquipment: string | null;
  dealJurisdiction: string | null;
  dealValue: string | null;
  dealAmountCents: number | null;
  dealCurrency: string | null;
} {
  const parsed = validateDealFinding({
    where,
    finding: row['deal_finding'],
    subject: row['deal_subject'],
    equipmentClass: row['deal_equipment'],
    jurisdiction: row['deal_jurisdiction'],
    value: row['deal_value'],
    amountCents: row['deal_amount_cents'],
    currency: row['deal_currency'],
    searchedRepositories: row['searched_repositories'],
  });
  if (!parsed.ok) throw invalidInput(parsed.error);
  return {
    dealFinding: parsed.value.finding,
    dealSubject: parsed.value.subject,
    dealEquipment: parsed.value.equipmentClass,
    dealJurisdiction: parsed.value.jurisdiction,
    dealValue: parsed.value.value,
    dealAmountCents: parsed.value.amountCents,
    dealCurrency: parsed.value.currency,
  };
}

/**
 * The wire door's puzzle declaration, delegated to the one validator.
 *
 * The snake_case names are what a worker sends and the camelCase ones are what
 * the store takes, so this is a rename and nothing else: every rule about what
 * a finding requires lives in `domain/puzzle.ts` and is applied identically
 * here and on the provider path. Four axes, four functions, and neither door
 * holds a copy of a rule.
 */
function puzzleOf(
  row: Record<string, unknown>,
  where: string,
): {
  puzzleFinding: PuzzleFinding | null;
  puzzleSubject: string | null;
  puzzleFormat: string | null;
  puzzleProductClass: PuzzleProductClass | null;
  puzzleValue: string | null;
  puzzleAmountCents: number | null;
  puzzleCurrency: string | null;
} {
  const parsed = validatePuzzleFinding({
    where,
    finding: row['puzzle_finding'],
    subject: row['puzzle_subject'],
    format: row['puzzle_format'],
    productClass: row['puzzle_product_class'],
    value: row['puzzle_value'],
    amountCents: row['puzzle_amount_cents'],
    currency: row['puzzle_currency'],
  });
  if (!parsed.ok) throw invalidInput(parsed.error);
  return {
    puzzleFinding: parsed.value.finding,
    puzzleSubject: parsed.value.subject,
    puzzleFormat: parsed.value.format,
    puzzleProductClass: parsed.value.productClass,
    puzzleValue: parsed.value.value,
    puzzleAmountCents: parsed.value.amountCents,
    puzzleCurrency: parsed.value.currency,
  };
}

const submitClaimsTool: McpTool = {
  name: 'brain_submit_claims',
  title: 'Submit a fragment\'s claims',
  description:
    'Record what you found for one fragment. Every claim is stored UNACCEPTED — the Brain\'s ' +
    'evidence gate decides what counts, not you, and it decides once. Send the claims you ' +
    'actually have, including ones you could not source: an unsourced claim is stored, marked ' +
    'and excluded from the synthesis, and omitting it makes the ledger look better than the ' +
    'research was. Where a claim establishes a concrete opening somebody could act on, set ' +
    'opportunity_signal to the kind it is: ' +
    OPPORTUNITY_SIGNALS.map((signal) => `${signal} — ${SIGNAL_GUIDE[signal]}`).join('; ') +
    '. Leave it out for descriptive evidence, which is most claims. It does not lower any bar: ' +
    'a claim with a signal passes the same gate as every other. ' +
    'Separately, where a claim establishes how the industry itself is put together, set ' +
    'structural_finding to the kind it is: ' +
    STRUCTURAL_FINDINGS.map((finding) => `${finding} — ${FINDING_GUIDE[finding]}`).join('; ') +
    '. The kinds that add a subject to the industry map (SUB_INDUSTRY, VALUE_CHAIN_LAYER, ' +
    'BUYER_TYPE, FULFILMENT_SOURCE, TRANSACTION_TYPE, BOTTLENECK, ADJACENT_INDUSTRY) also ' +
    'require structural_subject, which is that subject\'s name; the other three must omit it. ' +
    'Separately again, where a claim establishes who or what actually produces work of this ' +
    'kind, set labor_finding: ' +
    LABOR_FINDINGS.map((finding) => `${finding} — ${LABOR_FINDING_GUIDE[finding]}`).join('; ') +
    '. All three axes are independent — a claim may carry an opportunity_signal, a ' +
    'structural_finding and a labor_finding at once, and most claims carry none of them. ' +
    'Separately again, where a claim establishes what building a machine takes or teaches, ' +
    'set capability_finding to the kind it is: ' +
    CAPABILITY_FINDINGS.map((one) => `${one} — ${CAPABILITY_FINDING_GUIDE[one]}`).join('; ') +
    '. All of them require capability_subject. For a category, a capability, a component or a ' +
    'firm that is its own name as the source calls it; for the kinds that have a closed set it ' +
    'is a value from that set (' +
    describeVocabularies() +
    '). CAPITAL_REQUIREMENT and ACQUISITION_CANDIDATE additionally require ' +
    'capability_qualifier, and CAPITAL_REQUIREMENT requires capability_basis (' +
    describeQualifiers() +
    '). DEMAND_EVIDENCE and CAPITAL_REQUIREMENT additionally require capability_observed_on, ' +
    'the date the source observed it, because an undated buying signal cannot be told apart ' +
    'from an old one and an undated cost from one published before a tariff changed. ' +
    'A claim can carry any of opportunity_signal, structural_finding and capability_finding ' +
    'together, and most claims carry none of the three. ' +
    'And separately again, where a claim establishes something about a cross-border ' +
    'transaction — who needs the equipment, who builds it, what the destination market ' +
    'demands of it, what a line of the landed cost is, or how this trade actually pays — ' +
    'set deal_finding to the kind it is: ' +
    DEAL_FINDINGS.map((one) => `${one} — ${DEAL_FINDING_GUIDE[one]}`).join('; ') +
    '. All but DECISION_MAKER also require deal_equipment, and the two requirement kinds ' +
    'require deal_jurisdiction and deal_value. ' +
    'And separately again, where a claim establishes something about the puzzle trade — ' +
    'which kinds of puzzle sell, who publishes a need for puzzle content, how it reaches ' +
    'them, who prints it, what somebody is paid, what a line of the cost is, or what may not ' +
    'be published — set puzzle_finding to the kind it is: ' +
    PUZZLE_FINDINGS.map((one) => `${one} — ${PUZZLE_FINDING_GUIDE[one]}`).join('; ') +
    '. All but RIGHTS_CONSTRAINT also require puzzle_format, and the two figure kinds ' +
    'require puzzle_product_class, puzzle_value, puzzle_amount_cents and puzzle_currency. ' +
    'The axes are independent: a claim can carry an opportunity_signal, a ' +
    'structural_finding, a deal_finding and a puzzle_finding at once, and most claims carry ' +
    'none of them. ' +
    'monetization_method is not a fifth axis, because it is the one field here that says ' +
    'nothing on its own: where a source says how money would actually be made from an opening ' +
    'it establishes, set it alongside that claim\'s opportunity_signal — only alongside one, ' +
    'because a way of being paid has to say what it is a way of being paid for. Brain already ' +
    'works out every shape of transaction that could structurally apply to an opening of that ' +
    'kind, so this is for the one the source names and Brain would not have produced. Almost ' +
    'every claim carries none. ' +
    'One submission per work item; a redelivery replays it rather than adding to it.',
  inputSchema: {
    type: 'object',
    properties: {
      work_item_id: { type: 'string' },
      lease_id: { type: 'string' },
      lease_generation: { type: 'integer' },
      claims: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            claim: { type: 'string', description: 'One material assertion, stated plainly.' },
            claim_type: { type: 'string', enum: [...CLAIM_TYPES] },
            source_url: { type: 'string' },
            source_title: { type: 'string' },
            source_publisher: { type: 'string' },
            source_date: { type: 'string' },
            evidence_excerpt: { type: 'string', description: 'The passage, quoted.' },
            evidence_locator: { type: 'string', description: 'Page, section, table.' },
            evidence_lane: {
              type: 'string',
              description:
                'Required. Which of this fragment\'s declared evidence lanes the claim fills — ' +
                'exactly one of the strings brain_get_assignment returns as `requiredEvidence`, ' +
                'verbatim. The gate asks per lane whether any accepted claim filled it, so an ' +
                'untagged claim cannot answer the question it was found for, however good it is.',
            },
            closes_on: {
              type: 'string',
              pattern: '^\\d{4}-\\d{2}-\\d{2}$',
              description:
                'Optional, and only alongside opportunity_signal. When the source publishes a ' +
                'deadline for the opening (a proposal due date, a listing end, an application ' +
                'close), the date as YYYY-MM-DD exactly as the source states it. Brain stops ' +
                'researching an opening once that date has passed. Omit it when the source ' +
                'states none; never estimate one.',
            },
            method: {
              type: 'string',
              description:
                'Optional. How the source measured the figure the claim states (a survey of N firms, ' +
                'audited accounts, a platform\'s own export, one vendor case study), as the source says it.',
            },
            sample_size: {
              type: 'integer',
              minimum: 1,
              description:
                'Optional. How many cases the figure was measured on, only where the source states it. ' +
                'A sized rate is weighed by its sample; never estimate one.',
            },
            limitations: {
              type: 'string',
              description: 'Optional. What the source itself says limits the figure (self-selected sample, one region, one year).',
            },
            valid_until: {
              type: 'string',
              pattern: '^\\d{4}-\\d{2}-\\d{2}$',
              description:
                'Optional. YYYY-MM-DD until which the source says the figure holds (a price list\'s ' +
                'expiry, a rate valid for a season). Omit it otherwise: Brain then ages the figure by the ' +
                'quantity\'s own half-life, and never drops it for age alone.',
            },
            invalidated_by: {
              type: 'string',
              description:
                'Optional. The condition that would make this claim wrong (a regulation repealed, a ' +
                'platform changing its fee). When it is later recorded as met, the figure stops counting.',
            },
            monetization_method: {
              type: 'string',
              enum: [...MONETIZATION_METHODS],
              description:
                'Optional, and absent for almost every claim. Set it only alongside an ' +
                'opportunity_signal, when the source says how money would actually be made ' +
                'from that opening and it is a shape Brain would not have worked out for ' +
                'itself: ' +
                MONETIZATION_METHODS.map((one) => `${one} — ${METHOD[one].what}`).join('; ') +
                '. Brain already enumerates every shape of transaction that could structurally ' +
                'apply to an opening of that kind, so this is for the one the source names and ' +
                'the table would not produce. It lowers no bar: the claim passes the same gate ' +
                'as every other.',
            },
            route: {
              type: 'string',
              description:
                'Optional. When the claim is about one way money could be made — a kind of buyer ' +
                'paying for one thing — name that way in a few words ("Michigan dental practices · ' +
                'HIPAA risk assessment") and give exactly the same name on every claim about it: ' +
                'its signal, its price, how its buyers are reached, who fulfils it, its cost, how ' +
                'many such buyers exist and when they pay. Brain joins those parts into one route.',
            },
            opportunity_signal: {
              type: 'string',
              enum: [...OPPORTUNITY_SIGNALS],
              description:
                'Optional, and absent for most claims. Set it only when this claim establishes ' +
                'a concrete opening somebody could act on, naming which kind it is: ' +
                OPPORTUNITY_SIGNALS.map((signal) => `${signal} — ${SIGNAL_GUIDE[signal]}`).join('; ') +
                '. Descriptive evidence carries none, and that is not a deficiency. It lowers no ' +
                'bar: a claim with a signal passes exactly the same gate as every other.',
            },
            /*
             * Declared, not merely described.
             *
             * §33 records the defect this avoids: `opportunity_signal` was
             * named in a tool's prose and left out of its schema, and
             * `additionalProperties: false` meant a client honouring the
             * schema dropped the one field that decided whether anything was
             * ever created — a failure that reads exactly like a worker
             * honestly finding nothing.
             */
            structural_finding: {
              type: 'string',
              enum: [...STRUCTURAL_FINDINGS],
              description:
                'Optional, and absent for most claims. Set it when this claim establishes how ' +
                'the industry itself is put together: ' +
                STRUCTURAL_FINDINGS.map((one) => `${one} — ${FINDING_GUIDE[one]}`).join('; ') +
                '. Independent of opportunity_signal — a claim may carry both, one, or neither.',
            },
            structural_subject: {
              type: 'string',
              description:
                'Required whenever structural_finding is set: what the finding is about. For ' +
                'the seven map kinds it is the subject\'s own name as the source calls it — ' +
                'not a sentence about it. For the three capital and constraint kinds it is a value from that kind\'s ' +
                'own set: ' +
                CAPITAL_REQUIREMENTS_GUIDE +
                '. For UNIT_ECONOMIC and ROLE_TERMS it is one of the fact keys: ' +
                (subjectVocabularyFor('UNIT_ECONOMIC') ?? []).join(', ') +
                '. For ROLE_OCCUPANT it is the occupant\'s own name.',
            },
            structural_qualifier: {
              type: 'string',
              description:
                'For CAPITAL_RESTRUCTURING, required: which requirement this structure answers, ' +
                `one of ${(subjectVocabularyFor('CAPITAL_REQUIREMENT') ?? []).join(', ')}. ` +
                'For TRANSACTION_TYPE, optional: "<who pays> -> <who supplies>". For ' +
                'UNIT_ECONOMIC, optional: the paying buyer type the figure is about. For ' +
                'ROLE_OCCUPANT and ROLE_TERMS, required: the role, optionally "role @ buyer type". ' +
                'Omitted for every other kind.',
            },
            structural_amount_cents: {
              type: 'integer',
              description:
                'Required for UNIT_ECONOMIC and ROLE_TERMS: the figure in hundredths of the ' +
                'fact key\'s unit (cents for dollars, 15 for a 15% share, 3000 for 30 days). ' +
                'Optional for the two capital kinds: the figure a source ' +
                'publishes, in minor units of the sprint currency — the gross for a ' +
                'requirement, what the owner still funds for a restructuring. Leave it out ' +
                'where no source publishes one. An unknown is recorded as unknown and ' +
                'withholds the minimum owner capital, which is the correct outcome; a guess ' +
                'would understate it.',
            },
            /*
             * Declared here too, for §33's reason one axis along: a field
             * named in prose and absent from the schema is dropped by every
             * client that honours `additionalProperties: false`, and the
             * failure reads exactly like a worker honestly finding nothing.
             */
            labor_finding: {
              type: 'string',
              enum: [...LABOR_FINDINGS],
              description:
                'Optional, and absent for most claims. Set it when this claim establishes who ' +
                'or what actually produces work of this kind: ' +
                LABOR_FINDINGS.map((one) => `${one} — ${LABOR_FINDING_GUIDE[one]}`).join('; ') +
                '. Independent of the other two declarations — a claim may carry all three.',
            },
            labor_subject: {
              type: 'string',
              description:
                'Required whenever labor_finding is set: what the finding is about. ' +
                LABOR_SUBJECT_GUIDE +
                '.',
            },
            labor_qualifier: {
              type: 'string',
              enum: [...RATE_BASES],
              description:
                'Only for SOURCING_CHANNEL, and required there whenever labor_rate_cents is ' +
                'set: what the rate is quoted on. A figure with no basis compares to nothing, ' +
                'and reading the basis out of the claim sentence would get an order of ' +
                'magnitude wrong silently.',
            },
            labor_rate_cents: {
              type: 'integer',
              description:
                'Only for SOURCING_CHANNEL, and optional there: what a source publishes this ' +
                'channel charges, in minor units. Leave it out where none does — the channel ' +
                'is still worth recording, and an unknown rate is recorded as unknown rather ' +
                'than read as cheap.',
            },

            /*
             * The third declaration, and declared in the schema rather than
             * only in the prose above — §33's defect, which this repository
             * has already paid for once: `opportunity_signal` was named in a
             * tool's description and left out of its schema, and
             * `additionalProperties: false` meant a client honouring the
             * schema dropped the one field that decided whether anything was
             * ever created.
             */
            capability_finding: {
              type: 'string',
              enum: [...CAPABILITY_FINDINGS],
              description:
                'Optional, and absent for most claims. Set it when this claim establishes what ' +
                'building a machine in some category takes, teaches, or runs into: ' +
                CAPABILITY_FINDINGS.map(
                  (one) => `${one} — ${CAPABILITY_FINDING_GUIDE[one]}`,
                ).join('; ') +
                '. Independent of the other two declarations — a claim may carry any of them.',
            },
            capability_subject: {
              type: 'string',
              description:
                'Required whenever capability_finding is set: what the finding is about. For a ' +
                'category, a capability, a bought-in component or a firm it is that thing\'s ' +
                'own name as the source calls it, not a sentence about it. For the kinds with a ' +
                'closed set it is a value from that set: ' +
                describeVocabularies() +
                '.',
            },
            capability_observed_on: {
              type: 'string',
              description:
                'Required for DEMAND_EVIDENCE and for CAPITAL_REQUIREMENT: the ISO-8601 date ' +
                'the source observed what it reports, or the date its figure was true. An ' +
                'undated buying signal cannot be told apart from one somebody remembers from ' +
                'years ago, and an undated cost from one published before a tariff changed — ' +
                'and both are what decide whether a machine category may be entered. Omitted ' +
                'for every other kind.',
            },
            /*
             * The five fields below are declared for the reason the comment
             * above `capability_finding` records: §33 shipped a field its own
             * description told a worker to set and its schema forbade, so a
             * client honouring the schema dropped the one value that decided
             * whether anything was ever created. Everything the prose names is
             * declared here.
             */
            capability_qualifier: {
              type: 'string',
              description:
                'Required for CAPITAL_REQUIREMENT and ACQUISITION_CANDIDATE, omitted for every ' +
                'other kind. For a capital requirement it is which shape of the business the ' +
                'figure is about; for an acquisition candidate it is what buying that firm ' +
                'would contribute: ' +
                describeQualifiers() +
                '.',
            },
            capability_basis: {
              type: 'string',
              description:
                'Required for CAPITAL_REQUIREMENT and omitted for every other kind: what kind ' +
                'of figure this is. A regulator\'s published fee and somebody\'s market ' +
                'estimate are both worth having and are not the same fact, and a reading that ' +
                'could not tell them apart would present the second with the first\'s ' +
                'authority.',
            },
            capability_amount_low_minor: {
              type: 'integer',
              minimum: 0,
              description:
                'Only for CAPITAL_REQUIREMENT, and optional even there. The low end of the ' +
                'published range in minor units — 1250000 for $12,500.00. Give both ends or ' +
                'neither; a source publishing one figure sets them equal. Leave all three money ' +
                'fields out when the requirement is real and nothing publishes what it costs: ' +
                'that is a finding worth submitting exactly as it is, and an estimate of your ' +
                'own is not.',
            },
            capability_amount_high_minor: {
              type: 'integer',
              minimum: 0,
              description: 'The high end of the published range, in minor units. See the low end.',
            },
            capability_currency: {
              type: 'string',
              description:
                'Required whenever an amount is given: the three-letter ISO 4217 code the ' +
                'source published the figure in. A bare number takes the unknown as a ' +
                'favourable assumption.',
            },

            /*
             * The fifth axis, declared rather than merely described — §33's
             * defect, which this schema already records one field above.
             */
            deal_finding: {
              type: 'string',
              enum: [...DEAL_FINDINGS],
              description:
                'Optional, and absent for most claims. Set it when this claim establishes ' +
                'something about a cross-border transaction: ' +
                DEAL_FINDINGS.map((one) => `${one} — ${DEAL_FINDING_GUIDE[one]}`).join('; ') +
                '. Independent of opportunity_signal and structural_finding — a claim may ' +
                'carry any of the three, all of them, or none.',
            },
            deal_subject: {
              type: 'string',
              description:
                'Required whenever deal_finding is set: what the finding names — the ' +
                'organisation, the requirement, the cost line, the structure — as the source ' +
                'writes it, not a sentence about it.',
            },
            deal_equipment: {
              type: 'string',
              description:
                'Required for every deal_finding except DECISION_MAKER: which class of ' +
                'equipment this is about. Where the assignment named a class, declare that ' +
                'class back verbatim. Two spellings of one class are two classes to Brain, ' +
                'and the second one pairs with nothing.',
            },
            deal_jurisdiction: {
              type: 'string',
              description:
                'Required for COMPLIANCE_REQUIREMENT and REQUIREMENT_ABSENCE: the market the ' +
                'requirement applies in. The same goods are legal in one market and ' +
                'unregistrable in the next, so a requirement with no market attached ' +
                'establishes nothing. Optional elsewhere, where it says which country the ' +
                'party or the figure belongs to.',
            },
            deal_value: {
              type: 'string',
              description:
                'Required for three findings, and refused for the others. For ' +
                'COMPLIANCE_REQUIREMENT and REQUIREMENT_ABSENCE, which layer: ' +
                COMPLIANCE_LAYERS.join(', ') +
                ' — and these do not collapse into each other, because a factory quality ' +
                'certificate does not make a product registrable and a registration does not ' +
                'make a buyer accept it. For COST_COMPONENT, which line: ' +
                COST_COMPONENTS.join(', ') +
                '. For COMMERCIAL_PRECEDENT, which structure: ' +
                COMMERCIAL_STRUCTURES.join(', ') +
                '.',
            },
            deal_amount_cents: {
              type: 'integer',
              description:
                'Required for COST_COMPONENT and refused for every other deal_finding: the ' +
                'figure the source publishes, in minor units of the currency you name in ' +
                'the claim. A cost line with no figure makes the landed cost look complete ' +
                'while contributing nothing to it, so it is refused rather than stored — ' +
                'submit the claim without a deal_finding if the source states no figure.',
            },
            deal_currency: {
              type: 'string',
              description:
                'Required for COST_COMPONENT and refused for every other deal_finding: the ' +
                'three-letter ISO 4217 code of the currency the source published the figure ' +
                'in — USD, EUR, CNY, ZAR. Report it as published. Brain never converts ' +
                'between currencies, so a lane whose figures are in two of them has its ' +
                'landed cost withheld and says why; a figure relabelled into a currency the ' +
                'source did not use would be a number nobody can check.',
            },
            /*
             * Declared, not merely described — the fourth axis, and the
             * comment beside `structural_finding` is why. §33 records what an
             * `additionalProperties: false` schema that omits a field its own
             * prose asks for costs: a client honouring the schema drops the
             * one field that decides whether anything is ever created, and the
             * failure reads exactly like a worker honestly finding nothing.
             */
            puzzle_finding: {
              type: 'string',
              enum: [...PUZZLE_FINDINGS],
              description:
                'Optional, and absent for most claims. Set it when this claim establishes ' +
                'something about the puzzle trade: ' +
                PUZZLE_FINDINGS.map((one) => `${one} — ${PUZZLE_FINDING_GUIDE[one]}`).join('; ') +
                '. Independent of the other axes — a claim may carry any of them, or none.',
            },
            puzzle_subject: {
              type: 'string',
              description:
                'Required whenever puzzle_finding is set: what the finding names, as the ' +
                'source writes it. The buyer, the channel, the printer, the standard — a ' +
                'name, not a sentence about it.',
            },
            puzzle_format: {
              type: 'string',
              description:
                'Required for every puzzle_finding except RIGHTS_CONSTRAINT, and refused for ' +
                'that one: which kind of puzzle this is about. Where the assignment names a ' +
                'format, copy that string verbatim — a different wording is a different ' +
                'format to Brain and will join nothing. A rights rule applies across formats, ' +
                'so filing it under one would hide it from every other.',
            },
            puzzle_product_class: {
              type: 'string',
              enum: [...PUZZLE_PRODUCT_CLASSES],
              description:
                'Required for PRICE_POINT and PRODUCTION_COST and refused for every other ' +
                'puzzle_finding: which kind of product the figure is about. It is what the ' +
                'figure is judged against — a downloadable PDF with no freight line is fully ' +
                'costed and a boxed game with no freight line is one whose largest variable ' +
                'cost nobody has established.',
            },
            puzzle_value: {
              type: 'string',
              enum: [...PUZZLE_ECONOMIC_COMPONENTS, ...PUZZLE_RIGHTS_CONSTRAINTS],
              description:
                'Required for PRICE_POINT, PRODUCTION_COST and RIGHTS_CONSTRAINT, and refused ' +
                'otherwise. For PRICE_POINT, which kind of receipt: ' +
                PUZZLE_REVENUE_COMPONENTS.join(', ') +
                '. NET_RECEIPT_PER_UNIT is what the publisher actually receives and ' +
                'RETAIL_PRICE is what a shopper pays — they are different numbers by a factor ' +
                'nobody can guess, Brain refuses to compute a margin from the second, and ' +
                'mixing them up is the one error here that makes a product look profitable. ' +
                'For PRODUCTION_COST, which line: ' +
                PUZZLE_COST_COMPONENTS.join(', ') +
                '. For RIGHTS_CONSTRAINT, which kind of rule: ' +
                PUZZLE_RIGHTS_CONSTRAINTS.join(', ') +
                '.',
            },
            puzzle_amount_cents: {
              type: 'integer',
              description:
                'Required for PRICE_POINT and PRODUCTION_COST and refused for every other ' +
                'puzzle_finding: the figure the source publishes, in minor units. A published ' +
                'zero is a figure — report it as 0 rather than omitting it, because an absent ' +
                'line and a zero line have opposite meanings and only one of them withholds ' +
                'the total.',
            },
            puzzle_currency: {
              type: 'string',
              description:
                'Required for PRICE_POINT and PRODUCTION_COST and refused otherwise: the ' +
                'three-letter ISO 4217 code the source published the figure in. Report it as ' +
                'published. Brain never converts, so a product class whose figures are in two ' +
                'currencies has its contribution withheld and says why.',
            },
            retrieval_state: {
              type: 'string',
              enum: [...RETRIEVAL_STATES],
              description:
                'Default RETRIEVED. Set PAYWALLED, ROBOTS_BLOCKED, JS_ONLY or NOT_REACHABLE when ' +
                'you could not actually read the source. A claim you could not check is recorded ' +
                'as unresolved and named in the report — it is neither accepted nor counted ' +
                'against the fragment. Do not drop it, and do not infer the page you could not ' +
                'open.',
            },
            retrieved_at: { type: 'string' },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            primary_source: { type: 'boolean', description: 'The body that produced the data.' },
            searched_repositories: { type: 'array', items: { type: 'string' } },
            derived: { type: 'boolean' },
            derived_from: { type: 'array', items: { type: 'string' } },
          },
          // Not `evidence_lane`: a claim with no usable source, or one whose
          // source could not be read, is submitted deliberately without a lane
          // and must still be accepted into the ledger. Which claims must carry
          // one is a judgement about the claim rather than a shape, so it is
          // made in `lanes.ts` against the same `validateClaim` that decides
          // what counts as sourced, and refused there with a message that can
          // explain itself.
          required: ['claim'],
          additionalProperties: false,
        },
      },
      search_queries: { type: 'array', items: { type: 'string' } },
      unresolved: { type: 'array', items: { type: 'string' } },
      notes: { type: 'string' },
      idempotency_key: { type: 'string' },
    },
    required: ['work_item_id', 'lease_id', 'lease_generation', 'claims'],
    additionalProperties: false,
  },
  annotations: { title: 'Submit claims', ...MUTATING },
  run: async (args, { principal, requestId }) => {
    const workerId = workerOnly(principal);
    const { item, orchestration, fragment } = await resolveResearch(
      principal,
      args,
      'claims:write',
      'RESEARCH_FRAGMENT',
    );
    if (!fragment) throw notFoundError();

    const proof = proofFrom(args, item.id, workerId);

    const rows = objectArray(args, 'claims', MAX_CLAIMS_PER_SUBMISSION);
    /*
     * The schema says `additionalProperties: false`, and a client is free not to
     * honour it. Production, 2026-10-31: a worker sent its source under a field
     * name the contract does not define, every claim was stored with no URL, and
     * the submission could not be redone — one per work item. An unknown field is
     * refused here, before anything is stored, naming the field, so the worker
     * resends with the right name instead of filing claims nobody can source.
     */
    const declared = claimFieldNames();
    rows.forEach((row, index) => {
      const unknown = Object.keys(row).filter((key) => !declared.has(key));
      if (unknown.length > 0) {
        throw invalidInput(
          `claims[${index}] carries field(s) this tool does not define: ${unknown.join(', ')}. ` +
            'Nothing was stored. Use the declared names (the source goes in source_url) and send again.',
        );
      }
    });
    const claims = rows.map((row, index) => {
      const where = `claims[${index}]`;
      return {
        claim: str(row, 'claim', where, MAX_CLAIM_CHARS),
        claimType: oneOf(row, 'claim_type', where, CLAIM_TYPES, 'SOURCED_FACT'),
        primarySource: bool(row, 'primary_source', where, false),
        searchedRepositories: strList(row, 'searched_repositories', where),
        sourceUrl: maybeStr(row, 'source_url', where, 2048),
        sourceTitle: maybeStr(row, 'source_title', where, MAX_LIST_ITEM_CHARS),
        sourcePublisher: maybeStr(row, 'source_publisher', where, MAX_LIST_ITEM_CHARS),
        sourceDate: maybeStr(row, 'source_date', where, 64),
        evidenceExcerpt: maybeStr(row, 'evidence_excerpt', where, MAX_EXCERPT_CHARS),
        evidenceLocator: maybeStr(row, 'evidence_locator', where, MAX_LIST_ITEM_CHARS),
        retrievedAt: maybeStr(row, 'retrieved_at', where, 64),
        confidence: confidence(row, where),
        evidenceLane: maybeStr(row, 'evidence_lane', where, MAX_LIST_ITEM_CHARS),
        /*
         * The kind of opening this claim establishes, if it establishes one.
         *
         * Validated exactly against the closed set, because this is the column
         * that decides whether an accepted claim becomes a piece of somebody's
         * portfolio. Absent means descriptive evidence, which is what most
         * claims are and is not a deficiency.
         */
        opportunitySignal: optionalSignal(row, where),
        // The way this claim is about, named identically on every claim about it (`routeEvidence.ts`).
        route: routeName(row['route']),
        /*
         * And how it says money would be made from that opening, where the
         * source says something the method table would not have produced.
         *
         * §20's *are there paths I could not see before*, as a declaration
         * rather than as prose: Brain enumerates the shapes of transaction it
         * knows, and a worker that read a source may name one it did not.
         */
        monetizationMethod: optionalMethod(row, optionalSignal(row, where), where),
        closesOn: optionalClosesOn(row, optionalSignal(row, where), where),
        ...optionalMeasurement(row, where),
        /*
         * And what it establishes about how the industry is put together.
         *
         * A different question about the same claim, and a claim can answer
         * both: a subcontracting notice is an opening *and* a fulfilment
         * source. One column each rather than one shared column, so neither
         * answer can overwrite the other.
         */
        ...structuralOf(row, where),
        /*
         * And what it establishes about who or what produces the work.
         *
         * The third axis, and independent of the other two for the same
         * reason they are independent of each other: that same subcontracting
         * notice is an opening, a fulfilment source *and* a sourcing channel,
         * and a shared column would make one of the three overwrite the rest.
         */
        ...laborOf(row, where),

        /*
         * And what it establishes about what building a machine takes.
         *
         * A third question about the same claim, and a claim can answer all
         * three: a trade report on excavator shipments is a demand signal
         * about a machine category *and* a fact about an industry. One column
         * each rather than one shared column, so no answer overwrites another.
         */
        ...capabilityOf(row, where),

        /*
         * And what it establishes about a cross-border transaction.
         *
         * The third axis, and the one whose columns decide whether a buyer, a
         * supplier, a compliance requirement or a cost line ever reaches the
         * dealflow tables. Declared here rather than only described, because
         * §33 records what the alternative costs: `opportunity_signal` was
         * named in a tool's prose and left out of its schema, and
         * `additionalProperties: false` meant a client honouring the schema
         * dropped the one field that decided whether anything was created.
         */
        ...dealOf(row, where),
        ...puzzleOf(row, where),
        retrievalState: retrievalStateOf(row, where),
        derived: bool(row, 'derived', where, false),
        derivedFrom: strList(row, 'derived_from', where),
      };
    });

    /**
     * The lanes, before anything is stored.
     *
     * Deliberately outside `idempotentEffect`, and that placement is the whole
     * point of item 5: nothing is written, no pass is recorded, the fragment
     * stays QUEUED, and the idempotency scope for this work item is never
     * opened — so the worker fixes the field and submits the same claims again
     * on the same item. A metadata requirement Brain failed to state must not
     * be able to spend a research attempt.
     *
     * The first fresh acceptance packet spent ten of them that way: five
     * fragments, two attempts each, 56 claims that passed integrity and scope
     * matching, and not one lane covered because the field was optional and
     * absent read as null.
     */
    const problems = laneProblems(fragment, claims);
    if (problems.length > 0) throw invalidInput(explainLaneProblems(fragment, problems));

    const outcome = await idempotentEffect(
      {
        namespace: CLAIMS_NAMESPACE,
        principal,
        projectId: item.projectId,
        proof,
        suppliedKey: optionalIdempotencyKey(args),
        requestId,
        // The item and the operation. Not the claims: putting the submission's
        // contents into its identity would make a second attempt with better
        // research look like a different request rather than a repeat, and both
        // ledgers would land.
        payload: { workItemId: item.id, operation: 'submit-claims' },
      },
      async () => {
        /**
         * A fragment that has already submitted its claims is not taking more.
         *
         * Inside the executor on purpose. Step 6 keys this effect from the work
         * item, so a redelivery of *this* item never reaches here — it replays,
         * which is the crash-window case the whole mechanism exists for. What
         * does reach here is a submission under a scope that has recorded
         * nothing, and for a fragment already holding claims that means a second
         * work item: a different id is a different scope, and it would append a
         * second ledger to a fragment the gate has already been asked about.
         *
         * That is what `alreadyCreated` was written to prevent, and its lesson
         * was that one item per fragment is a rule the *creation* path enforces
         * while the write path takes its word for it. A worker on the live
         * packet was handed a research item for a fragment already VALIDATING
         * with twelve claims on it. Nothing refused it; the worker noticed and
         * released. Noticing is not a control.
         *
         * QUEUED and RUNNING are the states that expect claims. VALIDATING means
         * they are in and the gate has them; everything else is terminal.
         */
        const current = await getFragment(fragment.id);
        if (current && current.status !== 'QUEUED' && current.status !== 'RUNNING') {
          throw conflictError(
            `Fragment "${current.fragmentKey}" is ${current.status} and is not taking claims. ` +
              `It already holds ${(await listClaimsForFragment(current.id)).length} claim(s) from ` +
              'another work item, and a second submission would give one fragment two ledgers. ' +
              'Release this item with brain_release_work and report that a duplicate research ' +
              'item exists for a fragment that has already been researched.',
          );
        }

        const passId = await recordPass({
          orchestration,
          fragmentId: fragment.id,
          passKey: 'TARGETED',
          ordinal: 2,
          attempt: fragment.attempt,
          workerId,
          credentialId: principal.credentialId,
          assignment: fragment.question,
          raw: {
            claims,
            searchQueries: strList(args, 'search_queries', 'search_queries'),
            unresolved: strList(args, 'unresolved', 'unresolved'),
            notes: optionalString(args, 'notes') ?? '',
          },
        });

        const stored = await recordFragmentClaims({
          orchestration,
          fragment,
          passId,
          passKey: 'TARGETED',
          claims,
        });

        await updateFragment(fragment.id, { status: 'VALIDATING' });

        return {
          resultRef: passId,
          resultSummary: `${stored.length} claims recorded, none accepted yet`,
          value: {
            recorded: stored.length,
            // Ids so the verification pass can answer per claim without an
            // index convention that could silently slip by one.
            claims: stored.map((claim) => ({
              claimId: claim.id,
              claim: claim.claim,
              sourced: claim.sourced,
              validationState: claim.validationState,
            })),
            unsourced: stored.filter((claim) => !claim.sourced).length,
            accepted: 0,
            note: 'Stored unaccepted. Call brain_submit_verification to have the gate judge them.',
          },
        };
      },
    );

    return {
      projectId: item.projectId,
      value: outcome.value,
      replayed: outcome.replayed,
      operationId: outcome.operationId,
    };
  },
};

const submitVerificationTool: McpTool = {
  name: 'brain_submit_verification',
  title: 'Verify a fragment\'s claims and have them gated',
  description:
    'Answer, per claim, the two questions only somebody who read the source can: does the ' +
    'source directly support the claim, and does its scope match the fragment\'s geography, ' +
    'timeframe, population and definitions. Say MATCH, MISMATCH, NOT_APPLICABLE or UNKNOWN for ' +
    'each, and for every dimension the fragment declares, put the fragment value you judged it ' +
    'against in the matching _basis field — a verdict with no basis is refused so you can ' +
    'correct it rather than lose the claim. The Brain then applies all seven gate conditions ' +
    'and records which claims are accepted and why the rest were not. Every claim on the ' +
    'fragment needs a verdict — call brain_get_assignment first and answer the ' +
    'claims_to_verify it hands you, which is the full list whether or not you submitted them. ' +
    'Answer honestly — a claim you wave through is one the packet will rest on.',
  inputSchema: {
    type: 'object',
    properties: {
      work_item_id: { type: 'string' },
      lease_id: { type: 'string' },
      lease_generation: { type: 'integer' },
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            claim_id: { type: 'string' },
            supports_claim: { type: 'boolean' },
            geography: { type: 'string', enum: [...SCOPE_MATCH_SUBMISSION_VALUES] },
            timeframe: { type: 'string', enum: [...SCOPE_MATCH_SUBMISSION_VALUES] },
            population: { type: 'string', enum: [...SCOPE_MATCH_SUBMISSION_VALUES] },
            definitions: { type: 'string', enum: [...SCOPE_MATCH_SUBMISSION_VALUES] },
            /*
             * What you actually judged each declared dimension against.
             *
             * Required for every dimension the fragment declares, and the
             * submission is refused without it. `UNSTATED` used to be the
             * fourth enum value and the one a verifier fell into when it had
             * not looked — and because the gate fails closed, that silently
             * destroyed the claim. Production lost a $125M settlement figure
             * and three marketplace postings that matched their fragment's
             * population exactly, all to a blank.
             */
            geography_basis: { type: 'string' },
            timeframe_basis: { type: 'string' },
            population_basis: { type: 'string' },
            definitions_basis: { type: 'string' },
            contradiction_state: { type: 'string', enum: [...CONTRADICTION_STATES] },
            note: { type: 'string' },
          },
          required: ['claim_id', 'supports_claim', 'geography', 'timeframe', 'population', 'definitions'],
          additionalProperties: false,
        },
      },
      sufficiency: { type: 'string', enum: ['SUFFICIENT', 'INSUFFICIENT'] },
      missing_lanes: {
        type: 'array',
        items: { type: 'string' },
        description:
          'With INSUFFICIENT: the ids of the declared lanes still not answered. A lane the ' +
          'fragment marks conditional or optional does not fail it; say what stays open in ' +
          'unresolved_gaps.',
      },
      unresolved_gaps: { type: 'array', items: { type: 'string' } },
      idempotency_key: { type: 'string' },
    },
    required: ['work_item_id', 'lease_id', 'lease_generation', 'verdicts', 'sufficiency'],
    additionalProperties: false,
  },
  annotations: { title: 'Verify and gate', ...MUTATING },
  run: async (args, { principal, requestId }) => {
    const workerId = workerOnly(principal);
    const { item, orchestration, fragment } = await resolveResearch(
      principal,
      args,
      'research:write',
      'RESEARCH_VERIFY',
    );
    if (!fragment) throw notFoundError();
    const proof = proofFrom(args, item.id, workerId);

    const stored = await listClaimsForFragment(fragment.id);
    const known = new Map(stored.map((claim) => [claim.id, claim]));

    const rows = objectArray(args, 'verdicts', MAX_CLAIMS_PER_SUBMISSION);
    const verifications: ClaimVerification[] = rows.map((row, index) => {
      const where = `verdicts[${index}]`;
      const claimId = str(row, 'claim_id', where, 64);
      // A verdict about a claim that is not in this fragment's ledger is
      // refused rather than ignored, because ignoring it would let a fragment
      // pass with claims nobody actually verified while the response said
      // otherwise.
      if (!known.has(claimId)) {
        throw invalidInput(`${where}.claim_id is not a claim on this fragment.`);
      }
      const scopeMatch: ClaimScopeMatch = {
        geography: oneOf(row, 'geography', where, SCOPE_MATCH_SUBMISSION_VALUES),
        timeframe: oneOf(row, 'timeframe', where, SCOPE_MATCH_SUBMISSION_VALUES),
        population: oneOf(row, 'population', where, SCOPE_MATCH_SUBMISSION_VALUES),
        definitions: oneOf(row, 'definitions', where, SCOPE_MATCH_SUBMISSION_VALUES),
      };
      const scopeBasis: ClaimScopeBasis = {};
      for (const dimension of SCOPE_DIMENSIONS) {
        const basis = maybeStr(row, `${dimension}_basis`, where, MAX_NOTE_CHARS);
        if (basis !== null && basis !== undefined) scopeBasis[dimension] = basis;
      }
      /*
       * Refuse an incomplete answer here, rather than storing it and letting
       * the gate destroy the claim.
       *
       * The difference is everything: a refusal is a sentence the worker can
       * act on while it still holds the lease, and a stored blank is a claim
       * with a permanent rejection reason nobody meant to write.
       */
      const refusal = scopeAnswerRefusal({
        where,
        declared: declaredScopeOf(fragment),
        scopeMatch,
        scopeBasis,
      });
      if (refusal) throw invalidInput(refusal);
      return {
        claimId,
        supportsClaim: bool(row, 'supports_claim', where, false),
        scopeMatch,
        scopeBasis,
        note: maybeStr(row, 'note', where, MAX_NOTE_CHARS) ?? '',
        contradictionState: oneOf(
          row,
          'contradiction_state',
          where,
          CONTRADICTION_STATES,
          'UNCHALLENGED',
        ),
      };
    });

    // Every claim needs an answer. A claim with no verdict has not been
    // verified, and the gate would reject it anyway — but silently accepting a
    // partial verification would let a worker choose which of its claims got
    // examined, which is not a choice it should have.
    const answered = new Set(verifications.map((verification) => verification.claimId));
    const unanswered = stored.filter((claim) => !answered.has(claim.id));
    if (unanswered.length > 0) {
      // Name them. The caller holds this item for this fragment and can read
      // every one of these ids out of brain_get_assignment, so listing them
      // discloses nothing it does not already have — and withholding them was
      // half of what made this step uncompletable: a worker was told its answer
      // was short without being told of what.
      throw invalidInput(
        `${unanswered.length} of this fragment's ${stored.length} claims have no verdict. ` +
          'Every claim must be answered. Missing: ' +
          `${unanswered.map((claim) => claim.id).join(', ')}. ` +
          'brain_get_assignment returns all of them as claims_to_verify.',
      );
    }

    const sufficiency = oneOf(args, 'sufficiency', 'sufficiency', ['SUFFICIENT', 'INSUFFICIENT'] as const);
    const missingLanes = strList(args, 'missing_lanes', 'missing_lanes');
    const unresolvedGaps = strList(args, 'unresolved_gaps', 'unresolved_gaps');

    const outcome = await idempotentEffect(
      {
        namespace: VERIFY_NAMESPACE,
        principal,
        projectId: item.projectId,
        proof,
        suppliedKey: optionalIdempotencyKey(args),
        requestId,
        payload: { workItemId: item.id, operation: 'submit-verification' },
      },
      async () => {
        const passId = await recordPass({
          orchestration,
          fragmentId: fragment.id,
          passKey: 'VERIFICATION',
          ordinal: 3,
          attempt: fragment.attempt,
          workerId,
          credentialId: principal.credentialId,
          assignment: fragment.question,
          raw: { verdicts: verifications, sufficiency, missingLanes, unresolvedGaps },
        });

        // The same function the in-process orchestrator calls. Not a copy of it.
        const gate = await gateFragment({
          fragment,
          verifications,
          sufficiency,
          missingLanes,
          unresolvedGaps,
        });

        return {
          resultRef: passId,
          resultSummary: `${gate.integrity}/${gate.sufficiency}, ${gate.acceptedClaims} accepted`,
          value: {
            integrity: gate.integrity,
            sufficiency: gate.sufficiency,
            acceptedClaims: gate.acceptedClaims,
            rejectedClaims: gate.rejectedClaims,
            independentSources: gate.independentSources,
            coverage: gate.coverage,
            failedConditions: gate.failedConditions,
            duplicateSourceGroups: gate.duplicateSourceGroups,
            reasons: gate.reasons,
            rejections: gate.claims
              .filter((judgement) => !judgement.accepted)
              .map((judgement) => ({
                claimId: judgement.claimId,
                failedCondition: judgement.failedCondition,
                reason: judgement.reason,
              })),
          },
        };
      },
    );

    return {
      projectId: item.projectId,
      value: outcome.value,
      replayed: outcome.replayed,
      operationId: outcome.operationId,
    };
  },
};

const reportContradictionTool: McpTool = {
  name: 'brain_report_contradiction',
  title: 'Report that two sources disagree',
  description:
    'Say that two claims disagree, and describe both sides. The Brain classifies the ' +
    'disagreement before calling it a contradiction: a different definition, timeframe, ' +
    'geography or population explains most of them completely and is settled by choosing the ' +
    'scope the assignment asked for. Incompatible figures are never averaged into an answer.',
  inputSchema: {
    type: 'object',
    properties: {
      work_item_id: { type: 'string' },
      lease_id: { type: 'string' },
      lease_generation: { type: 'integer' },
      claim_id: { type: 'string', description: 'The claim being challenged.' },
      conflicting_claim_id: { type: 'string', description: 'The other claim, when it is one.' },
      state: { type: 'string', enum: [...CONTRADICTION_STATES] },
      note: { type: 'string', description: 'What each side says, and on what basis.' },
      idempotency_key: { type: 'string' },
    },
    required: ['work_item_id', 'lease_id', 'lease_generation', 'claim_id', 'state', 'note'],
    additionalProperties: false,
  },
  annotations: { title: 'Report a contradiction', ...MUTATING },
  run: async (args, { principal, requestId }) => {
    const workerId = workerOnly(principal);
    const item = await requireOwnedItem(
      principal,
      requiredString(args, 'work_item_id'),
      'contradictions:write',
    );
    if (!item) throw notFoundError();
    if (!item.orchestrationId || !item.fragmentId) throw notFoundError();
    const fragment = await getFragment(item.fragmentId);
    if (!fragment || fragment.orchestrationId !== item.orchestrationId) throw notFoundError();
    const proof = proofFrom(args, item.id, workerId);

    const claimId = requiredString(args, 'claim_id');
    const claims = await listClaimsForFragment(fragment.id);
    const claim = claims.find((candidate) => candidate.id === claimId);
    if (!claim) throw notFoundError();

    const otherId = optionalString(args, 'conflicting_claim_id');
    const other = otherId ? claims.find((candidate) => candidate.id === otherId) ?? null : null;
    if (otherId && !other) throw notFoundError();

    const state = oneOf(args, 'state', 'state', CONTRADICTION_STATES);
    const note = requiredString(args, 'note');

    const outcome = await idempotentEffect(
      {
        namespace: CONTRADICTION_NAMESPACE,
        principal,
        projectId: item.projectId,
        proof,
        suppliedKey: optionalIdempotencyKey(args),
        requestId,
        // One item may report several contradictions, and they are different
        // operations rather than one repeated — so the claim is the
        // discriminator. Still nothing the caller sent about *itself*: it is an
        // id the Brain issued and just verified belongs to this fragment.
        discriminator: `${claimId}${other ? `:${other.id}` : ''}`,
        payload: { workItemId: item.id, operation: 'report-contradiction', claimId },
      },
      async () => {
        // Classified before it is called a contradiction. A worker saying two
        // things disagree is evidence that they differ; whether that is a
        // contradiction or a scope difference is a judgement the Brain makes
        // from both claims' own recorded scopes.
        const classification = other ? classifyContradiction(claim, other) : null;

        const nonmaterialChallenge =
          classification?.material === false && (state === 'CONTESTED' || state === 'REFUTED');
        const stored = nonmaterialChallenge
          ? await getClaim(claim.id)
          : await markContradiction(claim.id, state, note);
        if (!stored) throw notFoundError();

        return {
          resultRef: claim.id,
          resultSummary: nonmaterialChallenge
            ? `${claim.id} remains ${stored.contradictionState} (${classification.kind})`
            : `${claim.id} marked ${stored.contradictionState}`,
          value: {
            claimId: claim.id,
            state: stored.contradictionState,
            classification: classification
              ? {
                  kind: classification.kind,
                  // Whether they really cannot both be right, which is a
                  // different question from whether they differ.
                  material: classification.material,
                  reason: classification.reason,
                  resolutionQuestion: classification.resolutionQuestion,
                }
              : null,
          },
        };
      },
    );

    return {
      projectId: item.projectId,
      value: outcome.value,
      replayed: outcome.replayed,
      operationId: outcome.operationId,
    };
  },
};

/**
 * The one door a worker's *judgement about the plan* comes through.
 *
 * Everything else a worker submits is evidence — a claim, a verification, a
 * contradiction, a report — and Brain decides what it means. Two things a
 * campaign needs are genuinely semantic and no row can answer them: what a
 * finding *means*, and which new question it raises. This carries those, and
 * `services/research/intelligence/proposals.ts` is the wall in front of it.
 *
 * Nothing here is an instruction. The actions are a closed set matched exactly,
 * an unrecognised field refuses the whole proposal rather than the field, every
 * key is re-resolved inside this packet, and a proposal cannot reach the
 * approval envelope, the evidence bar, the independent-source minimum, the
 * coverage decision or the audit verdict — by absence of an import, not by a
 * check somebody could forget.
 *
 * A new question does **not** become research here. It becomes a question, and
 * the next advance decides whether it becomes a fragment — which then lands
 * `PLANNED` and goes through the packet's own approval, the envelope or the
 * person. That separation is deliberate: letting one submission be both the
 * finding and the plan would make the worker the planner.
 */
const proposePlanRevisionTool: McpTool = {
  name: 'brain_propose_plan_revision',
  title: 'Propose a change to what this campaign is trying to learn',
  description:
    'Say what a finding changed about the research itself: a question that turned out to be ' +
    'decisive, a branch that has stopped mattering, a reading of the objective that was too ' +
    'literal, or something that genuinely needs the person. This is for judgement about the ' +
    'plan — evidence goes through brain_submit_claims. Nothing here spends anything: a new ' +
    'question still has to pass this packet\'s own approval before it is researched. Every ' +
    'action must say why. A request for the person is refused unless it names one of the kinds ' +
    'only a person can supply (a preference, a consent, a judgement that is theirs, an ' +
    'irreversible decision, a secret, a credential, or an authorization to spend, contact or ' +
    'publish) — a price, a contact channel, a legal requirement or an integration is research, ' +
    'and it is Brain\'s to do rather than the person\'s to attest to.',
  inputSchema: {
    type: 'object',
    properties: {
      work_item_id: { type: 'string' },
      lease_id: { type: 'string' },
      lease_generation: { type: 'integer' },
      actions: {
        type: 'array',
        description:
          'Each action is an object whose "action" is one of REFRAME_OBJECTIVE, ' +
          'OPEN_UNCERTAINTY, LINK_UNCERTAINTIES, RETIRE_UNCERTAINTY or ESCALATE_PERSON_ONLY, ' +
          'plus a "why". The remaining fields depend on the action and a field the action does ' +
          'not take refuses the whole proposal.',
        items: { type: 'object' },
      },
      idempotency_key: { type: 'string' },
    },
    required: ['work_item_id', 'lease_id', 'lease_generation', 'actions'],
    additionalProperties: false,
  },
  annotations: { title: 'Propose a plan revision', ...MUTATING },
  run: async (args, { principal, requestId }) => {
    const workerId = workerOnly(principal);
    const item = await requireOwnedItem(
      principal,
      requiredString(args, 'work_item_id'),
      'research:propose',
    );
    if (!item) throw notFoundError();
    if (!item.orchestrationId) throw notFoundError();
    const orchestration = await getOrchestration(item.orchestrationId);
    if (!orchestration || orchestration.projectId !== item.projectId) throw notFoundError();
    const proof = proofFrom(args, item.id, workerId);

    const outcome = await idempotentEffect(
      {
        namespace: REVISION_NAMESPACE,
        principal,
        projectId: item.projectId,
        proof,
        suppliedKey: optionalIdempotencyKey(args),
        requestId,
        payload: { workItemId: item.id, operation: 'propose-plan-revision' },
      },
      async () => {
        const result = await applyProposal({
          orchestration,
          actions: args['actions'],
          // Brain's own record of who asked, from the authenticated principal.
          // Nothing the caller sent about itself contributes.
          actorRef: workerId,
        });
        if (!result.ok) {
          return {
            resultRef: item.id,
            resultSummary: 'refused',
            value: { accepted: false, reasons: result.reasons },
          };
        }
        return {
          resultRef: item.id,
          resultSummary: `${result.applied.length} applied, ${result.refused.length} refused`,
          value: {
            accepted: true,
            applied: result.applied,
            refused: result.refused,
          },
        };
      },
    );

    /*
     * A refused proposal is a *result*, not a protocol error — §21, and the
     * reason is practical: a refusal delivered as a transport failure is one the
     * worker cannot see or react to, and the whole value of the refusal is that
     * it says which half was wrong.
     */
    return {
      projectId: item.projectId,
      value: outcome.value,
      replayed: outcome.replayed,
      operationId: outcome.operationId,
    };
  },
};

const reportBlockerTool: McpTool = {
  name: 'brain_report_blocker',
  title: 'Report that a fragment cannot be answered',
  description:
    'Say that this fragment cannot be researched as specified, and exactly why: the sources do ' +
    'not exist, the question is ambiguous, the scope is unanswerable, access is refused. This ' +
    'is not a failure — it is a finding, and the Brain uses it to plan a repair rather than ' +
    'retry the same search. Use brain_fail_work for a fault in the work; use this for a fault ' +
    'in the question.',
  inputSchema: {
    type: 'object',
    properties: {
      work_item_id: { type: 'string' },
      lease_id: { type: 'string' },
      lease_generation: { type: 'integer' },
      reason: { type: 'string', description: 'Why this cannot be answered as specified.' },
      searched: {
        type: 'array',
        items: { type: 'string' },
        description: 'Where you looked. A claimed absence is only established by a documented search.',
      },
      suggested_narrowing: { type: 'string', description: 'A question that could be answered.' },
      idempotency_key: { type: 'string' },
    },
    required: ['work_item_id', 'lease_id', 'lease_generation', 'reason'],
    additionalProperties: false,
  },
  annotations: { title: 'Report a blocker', ...MUTATING },
  run: async (args, { principal, requestId }) => {
    const workerId = workerOnly(principal);
    const item = await requireOwnedItem(
      principal,
      requiredString(args, 'work_item_id'),
      'blockers:report',
    );
    if (!item) throw notFoundError();
    if (!item.fragmentId) throw notFoundError();
    const fragment = await getFragment(item.fragmentId);
    if (!fragment) throw notFoundError();
    const proof = proofFrom(args, item.id, workerId);

    const reason = requiredString(args, 'reason');
    const searched = strList(args, 'searched', 'searched');
    const narrowing = optionalString(args, 'suggested_narrowing');

    const outcome = await idempotentEffect(
      {
        namespace: BLOCKER_NAMESPACE,
        principal,
        projectId: item.projectId,
        proof,
        suppliedKey: optionalIdempotencyKey(args),
        requestId,
        payload: { workItemId: item.id, operation: 'report-blocker' },
      },
      async () => {
        // Through `blockFragment`, so a claim the worker already submitted is
        // not left at accepted = 0 with no reason when its fragment ends here.
        await blockFragment(fragment.id, {
          // The reason is kept whole, including where the worker looked. §14's
          // rule about claimed absences applies to a blocked fragment too: "the
          // sources do not exist" means something only when it says where it
          // searched.
          blockedReason: [
            reason,
            searched.length > 0 ? `Searched: ${searched.join('; ')}.` : null,
            narrowing ? `Suggested narrowing: ${narrowing}` : null,
          ]
            .filter((part): part is string => part !== null)
            .join(' '),
        });

        return {
          resultRef: fragment.id,
          resultSummary: 'fragment blocked',
          value: { fragmentId: fragment.id, fragmentKey: fragment.fragmentKey, status: 'BLOCKED' },
        };
      },
    );

    return {
      projectId: item.projectId,
      value: outcome.value,
      replayed: outcome.replayed,
      operationId: outcome.operationId,
    };
  },
};

const submitSynthesisTool: McpTool = {
  name: 'brain_submit_synthesis',
  title: 'Submit the packet',
  description:
    'Write the report from the accepted ledgers only. Every claim you rely on must be cited by ' +
    'its claim id, and a citation the Brain cannot resolve to an accepted claim is refused — ' +
    'the whole report, not just that sentence. Rejected claims and blocked fragments contribute ' +
    'nothing; say what is still missing rather than filling the gap.',
  inputSchema: {
    type: 'object',
    properties: {
      work_item_id: { type: 'string' },
      lease_id: { type: 'string' },
      lease_generation: { type: 'integer' },
      report: { type: 'string', description: 'The packet, citing claim ids inline.' },
      cited_claim_ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'Every claim the report relies on. All must be accepted.',
      },
      still_missing: {
        type: 'array',
        items: { type: 'string' },
        description: 'What the packet does not settle, stated plainly.',
      },
      idempotency_key: { type: 'string' },
    },
    required: ['work_item_id', 'lease_id', 'lease_generation', 'report', 'cited_claim_ids'],
    additionalProperties: false,
  },
  annotations: { title: 'Submit the packet', ...MUTATING },
  run: async (args, { principal, requestId }) => {
    const workerId = workerOnly(principal);
    const { item, orchestration } = await resolveResearch(
      principal,
      args,
      'research:write',
      'RESEARCH_SYNTHESIZE',
    );
    const proof = proofFrom(args, item.id, workerId);

    const report = requiredString(args, 'report');
    if (report.length > MAX_REPORT_CHARS) {
      throw invalidInput(`report may be at most ${MAX_REPORT_CHARS} characters.`);
    }
    const cited = strList(args, 'cited_claim_ids', 'cited_claim_ids');
    if (cited.length === 0) {
      throw invalidInput('cited_claim_ids must name at least one accepted claim.');
    }
    const stillMissing = strList(args, 'still_missing', 'still_missing');

    // Checked before the operation is reserved, so a report with a bad citation
    // is an argument error the worker can fix and retry — not a poisoned
    // idempotency record that refuses every later attempt on the same item.
    try {
      await assertCitable(orchestration.id, cited);
    } catch (error) {
      if (error instanceof UncitableClaims) throw invalidInput(error.message);
      if (error instanceof NothingToFile) throw conflictError(error.message);
      throw error;
    }

    const outcome = await idempotentEffect(
      {
        namespace: SYNTHESIS_NAMESPACE,
        principal,
        projectId: item.projectId,
        proof,
        suppliedKey: optionalIdempotencyKey(args),
        requestId,
        payload: { workItemId: item.id, operation: 'submit-synthesis' },
      },
      async () => {
        const passId = await recordPass({
          orchestration,
          fragmentId: null,
          passKey: 'SYNTHESIS',
          ordinal: 4,
          attempt: orchestration.attempt,
          workerId,
          credentialId: principal.credentialId,
          assignment: orchestration.assignment,
          raw: { citedClaimIds: cited, stillMissing, reportChars: report.length },
        });

        // Registered here; read back once this commits (`registerResearchPacket` says why).
        const filed = await registerResearchPacket({
          orchestration,
          reportText: report,
          citedClaimIds: cited,
          stillMissing,
          passId,
        });

        return {
          resultRef: filed.documentId ?? passId,
          resultSummary: filed.summary,
          value: { ...filed.value },
        };
      },
    );

    /*
     * The read-back, on no connection of the effect's. A replay reads back too
     * when the packet is still waiting on it — the first call committed the
     * registration and did not live to read it — and a packet already past it
     * is left alone.
     */
    let value = outcome.value;
    let advanceAudit = false;
    const filedId = typeof value['documentId'] === 'string' ? (value['documentId'] as string) : null;
    if (value['filed'] === true && filedId) {
      value = (await readBackFiledPacket(orchestration.id, { documentId: filedId, summary: '', value })).value;
    } else if (outcome.replayed) {
      const ownsLease = item.state === 'LEASED' && item.workerId === proof.workerId &&
        item.leaseId === proof.leaseId && item.leaseGeneration === proof.leaseGeneration;
      if (ownsLease || item.state === 'SUCCEEDED') {
        const current = await getOrchestration(orchestration.id);
        const recorded = await getOperation(outcome.operationId).catch((error: unknown) => {
          console.error('[brain] could not read the recorded synthesis for audit:', error);
          return null;
        });
        if (current?.documentId && current.documentId === recorded?.resultRef) {
          let auditable = current.status === 'AUDITING';
          if (current.status === 'SYNTHESIZING') {
            const recovered = await readBackFiledPacket(current.id, { documentId: current.documentId, summary: '', value: {} });
            auditable = recovered.value['auditable'] === true;
          }
          if (auditable) {
            advanceAudit = item.state === 'SUCCEEDED' ||
              await finishOwnItem({ principal, item, proof, requestId, summary: 'synthesis filed' });
          }
        }
      }
    }

    // A filed report is the whole of what this item asks for.
    if (value['filed'] === true) {
      const finished = await finishOwnItem({ principal, item, proof, requestId, summary: 'synthesis filed' });
      advanceAudit = finished && value['auditable'] === true;
    }
    // Native synthesis ends on this response. Resume the existing audit handoff
    // on filing or a recorded replay, without rewriting the replay receipt.
    if (advanceAudit) {
      const { advanceAfter } = await import('./tools.ts');
      await advanceAfter(item);
    }

    return {
      projectId: item.projectId,
      value,
      replayed: outcome.replayed,
      operationId: outcome.operationId,
    };
  },
};

/* ------------------------------------------------------------------------ */
/* The audit                                                                 */
/* ------------------------------------------------------------------------ */

const getAuditBriefTool: McpTool = {
  name: 'brain_get_audit_brief',
  title: 'Read the brief for an audit role',
  description:
    'The exact brief for the audit role this work item names — primary auditor, adversarial ' +
    'critic, or judge — composed by the Brain from the project\'s audit profile, the layer\'s ' +
    'criteria and the extracted text of the filed packet. The adversarial role also receives ' +
    'what the primary found; the judge receives both. A role whose predecessor has not run is ' +
    'refused rather than improvised.',
  inputSchema: {
    type: 'object',
    properties: { work_item_id: { type: 'string' } },
    required: ['work_item_id'],
    additionalProperties: false,
  },
  annotations: { title: 'Read the audit brief', ...READ_ONLY },
  run: async (args, { principal }) => {
    const { item, orchestration } = await resolveResearch(
      principal,
      args,
      'research:read',
      'RESEARCH_AUDIT',
    );
    const role = auditRoleOf(item);
    try {
      const { brief } = await auditBriefFor({ orchestration, role });
      return { projectId: item.projectId, value: { brief } };
    } catch (error) {
      // Not a NOT_FOUND: the caller is entitled to this item and the reason it
      // cannot be served is about the packet's state, which is something the
      // worker can report rather than guess at.
      if (error instanceof AuditBriefUnavailable) throw conflictError(error.message);
      throw error;
    }
  },
};

const submitAuditTool: McpTool = {
  name: 'brain_submit_audit',
  title: 'Submit one audit role\'s findings',
  description:
    'Record what this audit role concluded. The primary and adversarial roles submit findings; ' +
    'the judge submits the structured verdict, and only the judge\'s output changes anything. ' +
    'The judge is validated strictly: enums must match exactly, the gap counts are recomputed ' +
    'from the gaps you classified and must agree, and an advancing verdict is refused outright ' +
    'while a foundational gap is open. A judgement that fails validation records nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      work_item_id: { type: 'string' },
      lease_id: { type: 'string' },
      lease_generation: { type: 'integer' },
      primary: {
        type: 'object',
        description: 'Required when this item\'s role is PRIMARY.',
        properties: {
          assignment_satisfied: { type: 'string', enum: [...ASSIGNMENT_VERDICTS] },
          requirement_findings: { type: 'array', items: { type: 'string' } },
          structural_findings: { type: 'array', items: { type: 'string' } },
          boundary_findings: { type: 'array', items: { type: 'string' } },
          consistency_findings: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                relation: { type: 'string', enum: [...CONSISTENCY_RELATIONS] },
                detail: { type: 'string' },
              },
              required: ['relation', 'detail'],
              additionalProperties: false,
            },
          },
          candidate_gaps: { type: 'array', items: GAP_SCHEMA },
          notes: { type: 'string' },
        },
        required: ['assignment_satisfied'],
        additionalProperties: false,
      },
      adversarial: {
        type: 'object',
        description: 'Required when this item\'s role is ADVERSARIAL.',
        properties: {
          attacks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                attack: { type: 'string', description: 'The objection, stated as an objection.' },
                // The field the validator actually reads, and the reason it is
                // an enum rather than the boolean this schema used to declare:
                // "is this attack material" is a judgement with two named
                // outcomes, and a bare true/false loses which one was meant
                // when the answer is later read back out of the pass row.
                //
                // This schema said `material: boolean` and the validator has
                // always required `assessment`. A worker following the schema
                // exactly was refused every time, and the refusal named a
                // field the schema never mentioned — so no worker-driven
                // packet could get past the adversarial pass, and therefore
                // none could ever reach a judge.
                assessment: {
                  type: 'string',
                  enum: ['VALID', 'NOT_MATERIAL'],
                  description: 'VALID if the objection stands; NOT_MATERIAL if it does not bite.',
                },
                reasoning: { type: 'string' },
              },
              required: ['attack', 'assessment', 'reasoning'],
              additionalProperties: false,
            },
          },
          strongest_reason_not_to_advance: { type: 'string' },
        },
        required: ['attacks', 'strongest_reason_not_to_advance'],
        additionalProperties: false,
      },
      judge: {
        type: 'object',
        description: 'Required when this item\'s role is JUDGE. Nothing else changes state.',
        properties: {
          verdict: { type: 'string', enum: [...AUDIT_VERDICTS] },
          summary: { type: 'string' },
          next_action: { type: 'string' },
          gap_classifications: { type: 'array', items: GAP_SCHEMA },
          required_patches: { type: 'array', items: { type: 'string' } },
          other_layer_handoffs: { type: 'array', items: { type: 'string' } },
          blocking_dependencies: { type: 'array', items: { type: 'string' } },
          synthesis_ready: { type: 'boolean' },
          freeze_ready: { type: 'boolean' },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          foundational_gap_count: { type: 'integer', minimum: 0 },
          targeted_research_runs_required: { type: 'integer', minimum: 0 },
        },
        required: [
          'verdict',
          'summary',
          'next_action',
          'gap_classifications',
          'foundational_gap_count',
          'targeted_research_runs_required',
        ],
        additionalProperties: false,
      },
      idempotency_key: { type: 'string' },
    },
    required: ['work_item_id', 'lease_id', 'lease_generation'],
    additionalProperties: false,
  },
  annotations: { title: 'Submit audit findings', ...MUTATING },
  run: async (args, { principal, requestId }) => {
    const workerId = workerOnly(principal);
    const { item, orchestration } = await resolveResearch(
      principal,
      args,
      'research:write',
      'RESEARCH_AUDIT',
    );
    const proof = proofFrom(args, item.id, workerId);
    const role = auditRoleOf(item);

    // The role decides which argument is required, and the wrong one is
    // refused rather than ignored. A judge's verdict arriving on a primary
    // item would otherwise be silently dropped while the response said the
    // submission succeeded.
    const field = role === 'PRIMARY' ? 'primary' : role === 'ADVERSARIAL' ? 'adversarial' : 'judge';
    const payload = args[field];
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw invalidInput(`This work item's role is ${role}, so "${field}" is required.`);
    }
    for (const other of ['primary', 'adversarial', 'judge']) {
      if (other !== field && args[other] !== undefined) {
        throw invalidInput(`This work item's role is ${role}; do not send "${other}".`);
      }
    }

    // Validated by the parser the in-process pipeline uses, on the JSON it
    // would have received. Structured arguments give the client a real schema;
    // routing them through the same validator means there is no second
    // standard for a model's audit output to be judged by. §8's rule about
    // enums, template placeholders and inferred approval holds here because it
    // is literally the same code.
    const json = JSON.stringify(payload);
    const parsed =
      role === 'PRIMARY'
        ? parsePrimaryPass(json)
        : role === 'ADVERSARIAL'
          ? parseAdversarialPass(json)
          : parseJudgePass(json);
    if (!parsed.ok) {
      // An invalid response is an audit failure: nothing is recorded and no
      // state moves. The reason is returned because the worker can act on it.
      throw invalidInput(`The ${role} output is not valid: ${parsed.error}`);
    }

    /*
     * The judge's audit context, read before the effect's transaction opens.
     *
     * Production 2026-11-25 (`idempotency_operations`): the JUDGE
     * `research.audit` held its pooled connection for a p90 27 s and up to
     * 194 s, the longest hold in the process, and the context was the part of
     * it that waits on something outside the database — the layer's state asks
     * the document store whether each document's bytes exist. Everything it
     * reads is read-only and nothing in the effect writes what it reads, so it
     * is the same context read a moment earlier, on no connection of the
     * effect's. One memo spans both, so the post-commit recompute reuses its
     * answers. A context that cannot be built here is built inside as before,
     * where its refusal keeps its old meaning.
     */
    const outcome = await withExistenceMemo(async () => {
      const prepared =
        role === 'JUDGE'
          ? await auditBriefFor({ orchestration, role: 'JUDGE' }).then(({ context }) => context, () => null)
          : null;
      return await idempotentEffect(
        {
          namespace: AUDIT_NAMESPACE,
          principal,
          projectId: item.projectId,
          proof,
          suppliedKey: optionalIdempotencyKey(args),
          requestId,
          discriminator: role,
          payload: { workItemId: item.id, operation: 'submit-audit', role },
        },
        /*
         * One answer per stored object for the whole submission.
         *
         * The judge's branch rebuilds the brief — which asks the store about
         * every sibling in the layer — and then recomputes the project more than
         * once, and each recompute asked the store about every document again,
         * because its memo was scoped to that one recompute. That is roughly four
         * bucket requests per document in the layer, all inside this effect's
         * transaction, over a verification layer that gains a document or two
         * every deploy. Deploy 318's judge died inside this transaction and the
         * next release could not boot because the storage API itself answered
         * `544 DatabaseTimeout`. Nothing in this effect writes an object, so an
         * answer cannot go stale inside it, and the memo ends with the call: it
         * de-duplicates rather than caches.
         */
        () => withExistenceMemo(async () => {
          const passId = await recordPass({
            orchestration,
            fragmentId: null,
            passKey: 'AUDIT',
            ordinal: ROLE_PASS_ORDINAL[role],
            attempt: orchestration.attempt,
            workerId,
            credentialId: principal.credentialId,
            assignment: orchestration.assignment,
            raw: payload,
          });

          // The first two roles record and stop. Only the judge advances state,
          // which is §8 and is the whole reason the roles are separate.
          if (role !== 'JUDGE') {
            return {
              resultRef: passId,
              resultSummary: `${role} pass recorded`,
              value: { role, recorded: true, advancesState: false, passId },
            };
          }

          /*
           * This round's arguments, and only this round's.
           *
           * The refusal immediately below is what makes a judge a judge: it may
           * not record a verdict until both arguments exist. Unscoped, the
           * *previous* round's passes satisfy it — so after an `OTHER_LAYER`
           * handoff a judge could store a verdict over a round that had produced
           * one argument and nothing answering it, having read (correctly, from
           * `auditBriefFor`) only that one.
           *
           * The claim path refuses this too, and both refusals are wanted for the
           * reason this file already gives: a lease can expire and be retaken, so
           * eligible at claim time is not eligible at submit time, and this is
           * the guard that stands where state actually moves.
           *
           * It also stops the *selection* being right by accident. Unscoped,
           * `earlierAuditRole` returns the last matching pass and the last one
           * happens to be this round's — correct until somebody changes an
           * ORDER BY, which is not a property to leave a stored verdict resting
           * on.
           */
          const round = await auditRoundFor(orchestration.id);
          const primaryRaw = await earlierAuditRole(orchestration.id, 'PRIMARY', round);
          const adversarialRaw = await earlierAuditRole(orchestration.id, 'ADVERSARIAL', round);
          if (!primaryRaw || !adversarialRaw) {
            throw new TerminalEffectFailure(
              'NOT_AUTHORIZED',
              'The judge cannot record a verdict before the primary and adversarial passes.',
            );
          }
          const primary = parsePrimaryPass(primaryRaw);
          const adversarial = parseAdversarialPass(adversarialRaw);
          if (!primary.ok || !adversarial.ok) {
            throw new TerminalEffectFailure(
              'NOT_AUTHORIZED',
              'An earlier audit pass is not valid, so the judge has nothing sound to weigh.',
            );
          }

          /*
           * The signed matrix, applied where state moves.
           *
           * The admission rule already refused an ineligible executor before the
           * lease, which is where independence is *arranged*. This is where it is
           * *proved*, and both are needed: a lease can expire and be retaken, so
           * the surface that was eligible when it claimed is not necessarily the
           * one that submitted.
           *
           * Checked against the recorded lineage of the passes that actually ran,
           * never against the role name the submitter claimed — a submitter
           * claiming a role is the thing being checked. Missing lineage fails
           * closed: "we could not tell" must not read the same as "we checked".
           */
          const matrix = auditMatrixVerdict(
            // Scoped for the same reason, and to the same round: the separation
            // being proved is between the three sessions that produced *this*
            // verdict. It happened to pick them anyway, by insertion order —
            // which is the kind of correctness that stops being true the first
            // time somebody changes an ORDER BY.
            await passesInCurrentRound(orchestration.id),
            // The mission's own declared tier, read from a server row. Enforced
            // here as well as at admission, because a lease can expire and be
            // retaken — a packet must not be stored under a weaker separation
            // than the one it asked to be judged by.
            (await missionRequiredTier(orchestration.id)) ?? undefined,
          );
          if (!matrix.eligible) {
            throw new TerminalEffectFailure(
              'NOT_AUTHORIZED',
              `The audit lineage does not satisfy the independence matrix, so the judgement is ` +
                `not stored: ${matrix.reasons.join(' ')} (policy ${matrix.policyVersion})`,
            );
          }

          const context = prepared ?? (await auditBriefFor({ orchestration, role: 'JUDGE' })).context;

          // The same recording path `runDynamicAudit` uses. The cross-checked
          // counts and the refusal to advance a layer with an open foundational
          // gap already happened in parseJudgePass above.
          const recorded = await recordAuditPasses({
            context,
            pipelineId: `pipe_wk_${item.id.slice(-16)}`,
            runId: orchestration.runId,
            mode: 'SINGLE_DOCUMENT',
            primary: primary.value,
            adversarial: adversarial.value,
            judge: parsed.value as JudgePassOutput,
            providerName: 'WORKER',
            model: workerId,
          });

          /**
           * The verdict decides the research outcome; the rows decide the
           * workflow state. Hardcoding COMPLETE here is what let a packet whose
           * judge said MORE_RESEARCH read as finished.
           */
          const outcome = outcomeFor({
            verdict: recorded.audit.verdict,
            orchestration,
            fragments: await currentFragmentsForOutcome(orchestration.id),
          });
          await updateOrchestration(orchestration.id, {
            status: outcome,
            auditId: recorded.audit.id,
            verdict: recorded.audit.verdict,
            // A packet going back for repair has not completed. Stamping it
            // would leave a completion time on a run that then carries on.
            completedAt: TERMINAL_ORCHESTRATION.has(outcome) ? new Date().toISOString() : null,
          });
          await recomputeProject(orchestration.projectId);
          // A repairable outcome has to be backed by work, not by a status. The
          // advance is what mints it, and the empty-queue invariant refuses to
          // leave AWAITING_REPAIR standing without it.
          if (outcome === 'AWAITING_REPAIR') {
            const { advancePacket } = await import('../services/research/packetRunner.ts');
            await advancePacket(orchestration.id);
          }

          return {
            resultRef: recorded.audit.id,
            resultSummary: `audit ${recorded.audit.verdict}`,
            value: {
              role,
              recorded: true,
              advancesState: true,
              auditId: recorded.audit.id,
              verdict: recorded.audit.verdict,
              orchestrationStatus: outcome,
            },
          };
        }),
      );
    });

    /*
     * And let the packet see the role that just finished.
     *
     * `advancePacket` is what turns a recorded pass into the next role, and
     * nothing else was calling it here: the first two roles "record and stop",
     * so the packet only moved when the worker went on to complete its own
     * item. A session that submitted and then ran out of time left the item
     * leased with its pass already recorded, and every later arrival argued the
     * same role again — three ADVERSARIAL passes on
     * `orc_91818deaa92a4172aa4e` while the judge was withheld, correctly,
     * because `auditEligibility` requires both arguments *settled* and settled
     * is a fact about the item.
     *
     * The advance closes it from Brain's own rows rather than from an
     * ownership proof, which is where that decision belongs: see
     * `finishRecordedAuditRoles`.
     */
    // The pass is this item's whole output, so the item is finished with it.
    await finishOwnItem({ principal, item, proof, requestId, summary: `${role} pass recorded` });
    await advancePacketAfterAudit(item.orchestrationId);

    return {
      projectId: item.projectId,
      value: outcome.value,
      replayed: outcome.replayed,
      operationId: outcome.operationId,
    };
  },
};

/**
 * Complete the submitter's own item once its whole output is recorded.
 *
 * An audit role's pass and a filed synthesis are each the entire output of the
 * item that asked for them, and the worker's separate `brain_complete_work` is
 * what used to finish the item. Production, 2026-10-20: 57 audit passes and 23
 * syntheses were submitted in four hours while 28 and 8 of those items were
 * completed; the rest stayed LEASED under a submitter that had moved on, the
 * next session of the same worker was told the bin's open item was "its own,
 * in progress", polled, and handed the bin back. The release log says it in the
 * workers' own words: "Remaining open work … was not claimable after repeated
 * polling; handing back".
 *
 * So the submission finishes the item itself, under the submitter's own lease
 * proof and through the *same* idempotent operation `brain_complete_work`
 * performs — same namespace, same server-derived key — so the worker's own
 * completion afterwards is a replay of this one rather than a refusal. Nothing
 * about what counts as recorded changes, and a lease that is no longer current
 * is refused exactly as it always was: this is then a no-op, and the tick's
 * `finishRecordedAuditRoles` settles the item once the lease lapses.
 */
async function finishOwnItem(input: {
  principal: Principal;
  item: { id: string; projectId: string };
  proof: ReturnType<typeof proofFrom>;
  requestId: string;
  summary: string;
}): Promise<boolean> {
  try {
    const { completeWork } = await import('../repos/workQueue.ts');
    await idempotentQueueMutation(
      {
        namespace: COMPLETE_NAMESPACE,
        principal: input.principal,
        projectId: input.item.projectId,
        proof: input.proof,
        // Derived from the work item, as `brain_complete_work` derives it when the
        // worker sends none, so the two are one operation.
        suppliedKey: null,
        requestId: input.requestId,
        payload: { workItemId: input.item.id, operation: 'complete' },
      },
      async () => await completeWork(input.proof, { summary: input.summary }),
    );
    return true;
  } catch {
    // Not current, or already finished: the record stands either way.
    return false;
  }
}

/**
 * Let the packet see the role that just finished.
 *
 * The same call `brain_complete_work` makes, and swallowing its failure for the
 * same reason: the pass and the completion are the facts, and an advance that
 * throws must not turn a recorded audit into an error the worker retries.
 */
async function advancePacketAfterAudit(orchestrationId: string | null): Promise<void> {
  if (!orchestrationId) return;
  try {
    const { advancePacket } = await import('../services/research/packetRunner.ts');
    await advancePacket(orchestrationId);
  } catch (error) {
    console.error('[brain] could not advance the packet after an audit role:', error);
  }
}

/** In the order a packet performs them, which is the order they are served in. */
export const RESEARCH_TOOLS: readonly McpTool[] = [
  getAssignmentTool,
  checkpointTool,
  proposeFragmentsTool,
  submitClaimsTool,
  submitVerificationTool,
  reportContradictionTool,
  proposePlanRevisionTool,
  reportBlockerTool,
  submitSynthesisTool,
  getAuditBriefTool,
  submitAuditTool,
];

/** The claim fields `brain_submit_claims` declares, read from its own schema so the two cannot drift. */
export function claimFieldNames(): Set<string> {
  const claims = (submitClaimsTool.inputSchema as unknown as { properties: { claims: { items: { properties: Record<string, unknown> } } } })
    .properties.claims.items.properties;
  return new Set(Object.keys(claims));
}
