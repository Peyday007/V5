/**
 * The goal-scoped planning adapter for an app-hosted planning session (Opus in the owner's
 * Claude app). The session is the reasoning executor; this service connects it to the machinery
 * Brain already has, and never re-implements it:
 *
 *   contract   — the owner's words and the session's interpretation, checked against the goal
 *                record Brain read (`readTarget`); a changed contract invalidates old revisions;
 *   context    — the goal-linked openings with their card facts, the goal's exclusions, the
 *                contract's evidence exclusions, the open problems and the revision history;
 *   admission  — routes the session proposes go through the route proposer's own parser
 *                (`parseRoutes`) and writer (`fileRoute`): RECOMMENDATION facts, hypotheses only,
 *                no model run to regenerate them;
 *   calculate  — Brain's real planner (`readGoalPlan`) on the goal, with its integrity rules;
 *   revise     — a plan revision checked by `checkRevision`, its concrete problems returned;
 *   review     — an explicitly identified reviewer's verdict bound to the revision digest;
 *   finalize   — one published plan, only when the current revision passes every check and an
 *                independent review of that exact digest passed.
 *
 * State lives in the goal's append-only workstream events (`PLANNING_*`), so an interrupted
 * session resumes by replaying them. Planning authority is all this grants: it never spends,
 * contacts a buyer, resumes a goal or writes a verified fact.
 */
import { createHash, randomBytes } from 'node:crypto';
import { allWorkstreamEventsOfKind, getWorkstream, linkWorkstream, listLinks, recordWorkstreamEvent, serializePlanningAuthority, workstreamEventsOfKind } from '../../repos/register.ts';
import { readTarget } from '../goals/target.ts';
import { PUBLISHED_PLAN_EVENT, weighedBy } from './contactAdmission.ts';
import { goalFundingBasis } from '../goals/spending.ts';
import type { CommitteeReading } from '../goals/committee.ts';
import type { ChainLink } from '../goals/plan.ts';
import type { CashCardFact, CashOpportunity } from '../../domain/types.ts';
import type { CashAgreement } from '../../domain/cashJourney.ts';
import { cardFactsFor, cardFactsForMany } from '../../repos/cashCardFacts.ts';
import { cashPlanningBasis } from '../../repos/cashLedger.ts';
import { heldCentsForProject } from '../../repos/cashAuthority.ts';
import { cashPosition } from '../cash/money.ts';
import { canonicalJson, sha256 } from '../scenario/model.ts';
import { claimSources, type ClaimSource } from '../../repos/research.ts';
import { getOpportunitiesByIds, getOpportunity, opportunitiesWithRecordPrefix } from '../../repos/cashPortfolio.ts';
import { routeRecordId } from '../../domain/routeOrigin.ts';
import { CORE_CHAIN_LINK, unestablishedChainLinks, type OpeningReadiness } from '../../domain/openingReadiness.ts';
import { handedOver, handoffDecisions, type HandoffDecision } from '../../domain/planningHandoff.ts';
import { compareArrangements } from '../../domain/planningAlternatives.ts';
import { cashEngineCard, engineCardReadiness } from '../cash/engineCard.ts';
import {
  checkProblem,
  checkRevision,
  conditionProblems,
  contractChanges,
  contractDigest,
  contractMismatches,
  cashTrace,
  grounded,
  sameTerms,
  wordMismatches,
  financialQualification,
  digestOf,
  planningContinuationOf,
  revisionDigest,
  REVISION_SCHEMA,
  STRUCTURAL_REVIEW_CASES,
  wageWording,
  type BrainFacts,
  type QuantitativeInference,
  type CardFacts,
  type FinancialAcceptance,
  type FinancialQualification,
  type ReviewCondition,
  type CheckProblem,
  type CashTrace,
  type ContinuationFacts,
  type PlanningContinuation,
  type ContractTerms,
  type GoalContract,
  type PlanRevision,
  type PlanRevisionInput,
  type PlanStepInput,
  type StepExecutorRecord,
  type StoredGoalTerms,
  type WordReading,
} from '../../domain/sessionPlanning.ts';
import { sameExecutor, type PlanExecutor, type PlanReview } from '../../domain/planReady.ts';

export const PLANNING_EVENTS = {
  contract: 'PLANNING_CONTRACT',
  invalidated: 'PLANNING_INVALIDATED',
  contribution: 'PLANNING_CONTRIBUTION',
  brain: 'PLANNING_BRAIN_RUN',
  revision: 'PLANNING_REVISION',
  check: 'PLANNING_CHECK',
  review: 'PLANNING_REVIEW',
  final: PUBLISHED_PLAN_EVENT,
  research: 'PLANNING_RESEARCH',
  /** What the goal's continuation queued, and each change of its state (`continuePlanning`). */
  continuation: 'PLANNING_CONTINUATION',
  /**
   * Planning's decision on an opening research handed over (`RESEARCH_FUNNEL_PASS` `ready`): ADOPTED, REJECTED,
   * DEFERRED or UNCHANGED_JUSTIFIED, with its reason (`handoffDecisions`; research-system release 04).
   */
  handoff: 'PLANNING_HANDOFF_DECISION',
  /** An independent reviewer's challenge of a proposed stop (`recordStopReview`). */
  stopReview: 'PLANNING_STOP_REVIEW',
  /** A dispatch, handoff or acceptance the instruction referee held before it happened (`refereeHold`, release 03). */
  held: 'PLANNING_HELD',
} as const;

/**
 * The instruction referee before a planning transition (release 03): it reads the governing owner intent, judges the
 * subject the transition would act on, and the transition happens only on ACCEPTED. A REJECTED verdict, or no verdict
 * at all (the governing intent unreadable, the referee unavailable), holds this one transition with its reason
 * recorded; other independent work continues. Returns the reason it held, or null when the transition may proceed.
 * An unavailable referee is itself an enforcement failure, routed to the shared failure memory.
 */
export async function refereeHold(
  goalId: string,
  operation: string,
  stage: import('../../domain/instructionFidelity.ts').LifecycleStage,
  subject: import('../../domain/instructionFidelity.ts').RefereeSubject,
  /** What the work would claim, judged by the shared policies (posted price as evidence, plan construction blocked by authority, an assistant plan as Brain's…): a digest alone is not compliance. */
  gateClaim?: Parameters<Awaited<ReturnType<typeof fidelity>>['intentGate']>[1] | null,
): Promise<string | null> {
  const entryPoint = stage === 'REVIEW' ? 'ACCEPTANCE' : stage === 'COMPLETION' ? 'COMPLETION' : 'ASSIGNMENT';
  let verdict: Awaited<ReturnType<Awaited<ReturnType<typeof fidelity>>['referee']>> | null = null;
  let gated: Awaited<ReturnType<Awaited<ReturnType<typeof fidelity>>['intentGate']>> | null = null;
  let unavailable: string | null = null;
  try {
    const f = await fidelity();
    verdict = await f.referee({ cycle: 'PLANNING', entryPoint, operation, goalId, stage }, subject);
    if (gateClaim && verdict.verdict === 'ACCEPTED') gated = await f.intentGate({ cycle: 'PLANNING', entryPoint, operation, goalId, workRef: subject.ref }, { ...gateClaim, intent: subject.carries });
  } catch (error) {
    unavailable = String((error as Error)?.message ?? error).slice(0, 300);
  }
  const reason = !verdict || (gateClaim && verdict.verdict === 'ACCEPTED' && !gated)
    ? `the instruction referee reached no verdict (${unavailable ?? 'no result'}); ${operation} is held until it can judge`
    : verdict.verdict === 'REJECTED'
      ? `instruction referee REJECTED ${subject.kind} ${subject.ref}: ${verdict.firstDivergence?.code ?? 'DIVERGES'} — ${verdict.firstDivergence?.detail ?? ''}`
      : gated?.verdict === 'REFUSE'
        ? `instruction gate REFUSED ${subject.kind} ${subject.ref}: ${gated.violations.map((v) => `${v.code} — ${v.detail}`).join('; ').slice(0, 800)}`
        : null;
  if (!reason) return null;
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: PLANNING_EVENTS.held,
    summary: `Held ${operation}: ${reason.slice(0, 240)}`,
    detail: { operation, stage, subject: { kind: subject.kind, ref: subject.ref, carries: subject.carries }, reason, verdict: verdict ? { verdict: verdict.verdict, intent: verdict.intent, firstDivergence: verdict.firstDivergence } : null },
    actorRef: 'BRAIN',
  }).catch(() => null);
  if (!verdict) {
    const { reportFailure } = await import('../failureMemory/guard.ts');
    await reportFailure({ cycle: 'PLANNING', entryPoint, goalId, operation, message: reason, resource: 'instruction-referee', workRef: subject.ref } as never, { mechanismId: 'M-INSTRUCTION-DRIFT' }).catch(() => null);
  }
  return reason;
}

const SINCE_EVER = '1970-01-01T00:00:00.000Z';
/** A planner call that has not answered by now is a failed calculation, never a slow success. */
export const BRAIN_RUN_TIMEOUT_MS = 300_000;

export class PlanningRefusal extends Error {
  constructor(message: string, readonly scope: string) {
    super(message);
  }
}

const actorOf = (e: PlanExecutor) => `${e.kind.toLowerCase()}:${e.id}`;

async function events(goalId: string, kind: string) {
  // A later unrelated review must never evict an outstanding objection.
  if (kind === PLANNING_EVENTS.review) return (await allWorkstreamEventsOfKind(goalId, kind)).reverse();
  // Oldest first: state is the replay of these, in the order they happened.
  return (await workstreamEventsOfKind(goalId, kind, SINCE_EVER, 500)).reverse();
}

async function latestBrainSummary(goalId: string): Promise<BrainRunSummary | undefined> {
  const [latest] = await workstreamEventsOfKind(goalId, PLANNING_EVENTS.brain, SINCE_EVER, 1);
  return latest?.detail['summary'] as BrainRunSummary | undefined;
}

/**
 * The owner's words for a goal's contract numbers (§128): the quoted words when they are the owner's message verbatim
 * (a "condensed" or "summarised" restatement is not), and the goal record's objective as created from the owner's words.
 * The goal's title is a summary and never counts.
 */
async function ownerWordsFor(goalId: string, words: string, source: GoalContract['source']): Promise<string> {
  const goal = await liveGoal(goalId);
  const note = JSON.stringify(source ?? {});
  const verbatim = source?.kind === 'OWNER_MESSAGE' && !/condens|summar|paraphras|restat|its terms/i.test(note);
  return [verbatim ? words : '', goal.intent ?? ''].join('\n');
}

/**
 * A live contract recorded before §128 may carry a stand-in target or an inherited limit. On the goal's continuation
 * Brain re-establishes it with those terms null — append-only: the old version stays as history and the revisions built
 * on it are invalidated, so the planning resumes against what the owner actually set. Returns what it changed.
 */
export async function correctContractDrift(goalId: string): Promise<{ from: number; to: number; nulled: string[] } | null> {
  const prior = await currentContract(goalId);
  if (!prior) return null;
  const { contractTermViolations } = await import('../../domain/instructionFidelity.ts');
  const explanations = (prior.explanations ?? {}) as Record<string, string>;
  const bad = contractTermViolations(prior.terms, await ownerWordsFor(goalId, prior.words, prior.source), explanations);
  if (!bad.length) return null;
  const byLabel: Record<string, keyof ContractTerms> = { target: 'targetCents', total: 'totalSpendCapCents', 'pre-proof': 'preProofSpendCapCents', window: 'windowDays' };
  const nulled = [...new Set(bad.map((v) => byLabel[v.detail.split(' ')[1] ?? ''] ).filter((k): k is keyof ContractTerms => !!k))];
  if (!nulled.length) return null;
  const terms = { ...prior.terms } as ContractTerms;
  const why: Record<string, string> = { ...explanations };
  for (const k of nulled) {
    (terms as unknown as Record<string, unknown>)[k] = null;
    why[k] = `instruction fidelity (§128): the owner did not set this for this goal (it was ${k === 'targetCents' ? 'a stand-in' : 'carried over from elsewhere'}); null until the owner states it — INT-PLANNER-READINESS v2, INT-PLANNING-SYSTEM ("Do not insert a $1 placeholder target or import historical budgets")`;
  }
  if (nulled.includes('totalSpendCapCents') && terms.exposureCapCents === prior.terms.totalSpendCapCents) {
    terms.exposureCapCents = null;
    why['exposureCapCents'] = why['totalSpendCapCents']!;
  }
  const res = await establishContract({ goalId, words: prior.words, source: prior.source, terms, explanations: why as GoalContract['explanations'], actor: { kind: 'OPERATOR', id: 'brain:instruction-fidelity', model: null } });
  await (await fidelity()).recordRefusal({ cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', operation: 'correct_contract_drift', goalId }, bad, `contract v${prior.version} → v${res.contract.version}`).catch(() => null);
  return { from: prior.version, to: res.contract.version, nulled };
}

/** The instruction-fidelity gate (§128), loaded lazily so the planning module's import graph stays as it is. */
/**
 * The shared instruction-fidelity control plane, bound to this glass ball's governing goal (release 03): the referee,
 * the gate, the governing intent, the stamp and every binding read INT-PLANNING-SYSTEM — the planning glass ball's
 * sole goal — never another intent by default. The mechanism is shared; the objective is this one's.
 */
const fidelity = async () => {
  const g = await import('../intent/gate.ts');
  const { headerOf } = await import('../../domain/instructionFidelity.ts');
  const id = g.PLANNING_SYSTEM_INTENT;
  return {
    ...g,
    governing: (intentId: string = id) => g.governing(intentId),
    intentHeaders: async () => {
      const [gv, f] = await Promise.all([g.governing(id), g.governing(g.FIDELITY_INTENT)]);
      return { governing: gv ? headerOf(gv) : null, policySource: f ? headerOf(f) : null };
    },
    referee: (ctx: Parameters<typeof g.referee>[0], subject: Parameters<typeof g.referee>[1], intentId: string = id) => g.referee(ctx, subject, intentId),
    intentGate: (ctx: Parameters<typeof g.intentGate>[0], claim: Parameters<typeof g.intentGate>[1], intentId: string = id) => g.intentGate(ctx, claim, intentId),
    auditAndRoute: (ctx: Parameters<typeof g.auditAndRoute>[0], input: Parameters<typeof g.auditAndRoute>[1], intentId: string = id) => g.auditAndRoute(ctx, input, intentId),
    bindArtifact: (kind: Parameters<typeof g.bindArtifact>[0], ref: string, requirementIds: string[] = [], intentId: string = id) => g.bindArtifact(kind, ref, requirementIds, intentId),
    reportIntentBlock: (scopeRef?: string, intentId: string = id) => g.reportIntentBlock(scopeRef, intentId),
    recordRefusal: (ctx: Parameters<typeof g.recordRefusal>[0], violations: Parameters<typeof g.recordRefusal>[1], producer: string, intentId: string = id) => g.recordRefusal(ctx, violations, producer, intentId),
  };
};
const intentBlock = async (goalId: string) => (await fidelity()).reportIntentBlock(goalId).catch(() => null);

async function liveGoal(goalId: string) {
  const goal = await getWorkstream(goalId);
  if (!goal || goal.archivedAt || goal.cancelledAt) throw new PlanningRefusal(`no live goal ${goalId}`, 'goal:read');
  return goal;
}

/** The stored record's terms, read through Brain's own target reader. */
export async function storedTerms(goalId: string, now: Date = new Date()): Promise<StoredGoalTerms & { proven: boolean; projectId: string | null; actualProgressCents: number | null }> {
  const goal = await liveGoal(goalId);
  const t = await readTarget(goal, now);
  const { goalExclusions } = await import('../cash/exclusions.ts');
  const { readOwnerPhysicalWork } = await import('../industry/construction/intent.ts');
  const { requiredProbabilityFor } = await import('../goals/plan.ts');
  const words = [goal.title, goal.intent, goal.outcome ?? ''].join('\n');
  /*
   * A goal with no money target still states limits (release 04 production evaluation, 2026-12-02: "a starter plan
   * ... using no more than $300 before the first client pays" stored no limit at all, so planning was held to none).
   * Where no target carries them, the limits are read from the goal's own words by Brain's reader — only what the
   * words state, never a default.
   */
  const { readObjective } = await import('../industry/construction/intent.ts');
  const fromWords = t ? null : readObjective(goal.intent || goal.title, now);
  const cents = (dollars: number | null | undefined) => (dollars === null || dollars === undefined ? null : Math.round(dollars * 100));
  return {
    targetCents: t?.targetCents ?? null,
    currency: t?.currency ?? fromWords?.currency ?? null,
    windowDays: goal.executionWindowDays ?? null,
    capitalCeilingCents: t ? t.capitalCeilingCents : cents(fromWords?.capitalCeiling),
    capitalBeforeProofCents: goal.target?.capitalBeforeProofCents ?? cents(fromWords?.beforeProof),
    hoursCeiling: t ? t.hoursCeiling : (fromWords?.hoursCeiling ?? null),
    // Not caught: a failed read is not "this goal excludes nothing" (release 04, F-03); research holds the pass on it.
    exclusions: await goalExclusions(goal),
    ownerPhysicalWork: readOwnerPhysicalWork(words),
    requiredProbability: await requiredProbabilityFor(goalId, null, now),
    proven: t?.proven ?? false,
    actualProgressCents: t?.achievedCents ?? null,
    projectId: t?.projectId ?? goal.projectId ?? null,
  };
}

/**
 * The terms the owner's words state, read by Brain's own readers (`readObjective`, `readOwnerPhysicalWork`,
 * `exclusionsIn`), so two wordings of one meaning give one reading. Only what the words state is returned.
 */
export async function readContractTerms(words: string, now: Date = new Date()): Promise<WordReading> {
  const { readObjective, readOwnerPhysicalWork } = await import('../industry/construction/intent.ts');
  const { exclusionsIn } = await import('../cash/exclusions.ts');
  const o = readObjective(words, now);
  const cents = (x: number | null) => (x === null ? null : Math.round(x * 100));
  const physical = readOwnerPhysicalWork(words);
  return {
    ...(o.amount !== null ? { targetCents: cents(o.amount)! } : {}),
    ...(o.currency ? { currency: o.currency } : {}),
    ...(o.windowDays !== null ? { windowDays: o.windowDays } : {}),
    ...(o.capitalCeiling !== null ? { totalSpendCapCents: cents(o.capitalCeiling) } : {}),
    ...(o.beforeProof !== null ? { preProofSpendCapCents: cents(o.beforeProof) } : {}),
    ...(o.hoursPerWeek !== null ? { ownerHoursPerWeek: o.hoursPerWeek } : {}),
    ...(physical !== 'UNSTATED' ? { ownerPhysicalWork: physical } : {}),
    exclusions: exclusionsIn(words),
  };
}

/** Openings and steps of a revision that fall in the contract's exclusions, read by the exclusion owner (`excludedBy`). */
async function ownerExclusionsOf(exclusions: readonly string[], r: PlanRevisionInput): Promise<Pick<BrainFacts, 'ownerExcluded' | 'excludedSteps'>> {
  if (!exclusions.length) return {};
  const { excludedBy } = await import('../cash/exclusions.ts');
  const ownerExcluded: Record<string, string> = {};
  for (const id of r.strategy.opportunityIds) {
    const o = await getOpportunity(id).catch(() => null);
    const text = o ? [o.title, o.payer, o.offerScope, o.reachableChannel, o.buyingSignal, o.fulfillmentOwner].filter(Boolean).join(' ') : '';
    const hit = excludedBy(text, exclusions);
    if (hit) ownerExcluded[id] = hit;
  }
  const excludedSteps: Record<string, string> = {};
  for (const step of r.steps) {
    const hit = excludedBy(`${step.label} ${step.performer ?? ''}`, exclusions);
    if (hit) excludedSteps[step.id] = hit;
  }
  return { ownerExcluded, excludedSteps };
}

/** The research needs this goal's sessions have researched (submitted or answered): what an owner action names as tried. */
async function researchedNeeds(goalId: string): Promise<string[]> {
  return [...new Set((await events(goalId, PLANNING_EVENTS.research)).map((e) => String(e.detail['needId'] ?? '')).filter(Boolean))];
}

// ------------------------------------------------------------------------------------ contract

export async function currentContract(goalId: string): Promise<GoalContract | null> {
  const all = await events(goalId, PLANNING_EVENTS.contract);
  const last = all[all.length - 1];
  return last ? (last.detail['contract'] as GoalContract) : null;
}

/**
 * Establish (or restate) the goal contract. Refused when the interpretation differs from the
 * stored goal without an explanation. A different digest from the current contract starts a new
 * version and invalidates every revision built on the old one.
 */
export async function establishContract(input: {
  goalId: string;
  words: string;
  source: GoalContract['source'];
  terms: ContractTerms;
  explanations?: GoalContract['explanations'];
  actor: PlanExecutor;
}): Promise<{ contract: GoalContract; changed: boolean; invalidated: string[]; intent: Record<string, unknown> | null }> {
  await liveGoal(input.goalId);
  if (!input.words.trim()) throw new PlanningRefusal('the owner’s words are required verbatim', 'planning:contract');
  const stored = await storedTerms(input.goalId);
  const explanations = input.explanations ?? {};
  // The terms must agree with the stored goal and with what the owner's own words state (equivalent words, equal terms).
  const problems = [...contractMismatches(input.terms, stored, explanations), ...wordMismatches(input.terms, await readContractTerms(input.words), explanations)];
  if (problems.length) throw new PlanningRefusal(`the contract does not match the goal: ${problems.join('; ')}`, 'planning:contract');
  // Instruction fidelity (§128), requirement provenance: every number that binds the goal is in the owner's words for
  // it — never a stand-in, a placeholder or another goal's figure, explained or not. Refused before anything is written.
  const { contractTermViolations } = await import('../../domain/instructionFidelity.ts');
  // The owner's words for this goal: what the contract quotes, and the goal record created from the owner's objective.
  const verbatimWords = await ownerWordsFor(input.goalId, input.words, input.source);
  const unsourced = contractTermViolations(input.terms, verbatimWords, { ...(input.explanations ?? {}) } as Record<string, string>);
  // The referee before work: a term the owner's verbatim words state is never dropped or loosened, explained or not.
  if (verbatimWords.trim()) {
    const { contractWeakenings } = await import('../../domain/instructionFidelity.ts');
    unsourced.push(...contractWeakenings(input.terms, await readContractTerms(verbatimWords)));
  }
  if (unsourced.length) {
    await (await fidelity()).recordRefusal({ cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', operation: 'establish_contract', goalId: input.goalId }, unsourced, `establishContract (${input.actor.kind} ${input.actor.id})`).catch(() => null);
    throw new PlanningRefusal(`instruction fidelity: ${unsourced.map((v) => `${v.code} — ${v.detail}`).join('; ')}; a term the owner did not state is null`, 'planning:contract');
  }
  // Release 03: a contract is derived under a readable governing intent, or it is not written — held with its reason.
  {
    const gov = await (await fidelity()).governing().catch(() => null);
    const { headerOf } = await import('../../domain/instructionFidelity.ts');
    const held = await refereeHold(input.goalId, 'establish_contract', 'BEFORE_WORK', { kind: 'SPECIFICATION', ref: `goal-contract:${input.goalId}:proposed`, carries: gov ? headerOf(gov) : null });
    if (held) throw new PlanningRefusal(`${held}; the contract was not written`, 'planning:contract');
  }
  const digest = contractDigest({ goalId: input.goalId, words: input.words, terms: input.terms });
  const prior = await currentContract(input.goalId);
  if (prior && prior.digest === digest) return { contract: prior, changed: false, invalidated: [], intent: null };
  // The same meaning in other words is a restatement: recorded, but no new version and no revision invalidated.
  if (prior && sameTerms(prior.terms, input.terms) && prior.goalId === input.goalId) {
    await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.contract, summary: `Planning contract v${prior.version} restated in other words; terms unchanged`, detail: { contract: prior, previous: prior.digest, restated: { words: input.words, source: input.source } }, actorRef: actorOf(input.actor) });
    return { contract: prior, changed: false, invalidated: [], intent: null };
  }
  // A meaning changes only explicitly: with the owner's words unchanged, every changed term carries its explanation.
  const changes = prior ? contractChanges(prior.terms, input.terms, explanations) : [];
  const silent = prior && prior.words.trim() === input.words.trim() ? changes.filter((c) => !c.why) : [];
  if (silent.length) throw new PlanningRefusal(`the owner's words are unchanged, so a changed meaning needs its explanation: ${silent.map((c) => `${c.term} ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`).join('; ')}`, 'planning:contract');
  const contract: GoalContract = { goalId: input.goalId, words: input.words, source: input.source, terms: input.terms, explanations, version: (prior?.version ?? 0) + 1, digest, ...(prior ? { changes } : {}) };
  const invalidated: string[] = [];
  if (prior) {
    for (const rev of await revisions(input.goalId)) {
      if (rev.contractDigest === prior.digest) invalidated.push(rev.revisionId);
    }
    if (invalidated.length) {
      await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.invalidated, summary: `${invalidated.length} revision(s) built on contract v${prior.version} invalidated by v${contract.version}`, detail: { revisions: invalidated, from: prior.digest, to: digest }, actorRef: actorOf(input.actor) });
    }
  }
  // Publish new authority only after its superseded revisions are durably withdrawn.
  // If the process stops between the writes, the old terms remain, but the old approval cannot revive.
  await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.contract, summary: `Planning contract v${contract.version} (${digest})${changes.length ? `: ${changes.map((c) => c.term).join(', ')} changed` : ''}`, detail: { contract, previous: prior?.digest ?? null }, actorRef: actorOf(input.actor) });
  // Instruction fidelity, ASSIGNMENT: the contract is the goal's statement of the owner's words; a stand-in or a term
  // from another goal never becomes an owner requirement, and the decision is recorded against the governing intent.
  const intentDecision = await (await fidelity()).intentGate({ cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', operation: 'establish_contract', goalId: input.goalId }, { kind: 'DISPATCH', subject: 'PLAN_CONSTRUCTION', evidence: [{ kind: 'SOURCED_FACT', ref: `owner words (${input.source.kind} ${input.source.ref})` }], producer: `establishContract (${input.actor.kind} ${input.actor.id})` }).catch(() => null);
  if (intentDecision) await (await fidelity()).bindArtifact('SPECIFICATION', `goal-contract:${input.goalId}:v${contract.version}`).catch(() => null);
  return { contract, changed: true, invalidated, intent: intentDecision ? { ...intentDecision.intent, verdict: intentDecision.verdict, violations: intentDecision.violations } : null };
}

// ------------------------------------------------------------------------------------- context

/** The largest context a call returns: under the transport's 256 KB result limit (`mcp/limits.ts`), with room for its envelope. */
export const CONTEXT_BUDGET_BYTES = 200 * 1024;

/**
 * The context, made to fit one call. On a large project the planner weighs many openings whose cards carry long research
 * text, and the whole context passed the transport's limit, so the session could read nothing at all (production,
 * 2026-11-28, Cash Mode 1: "That result is too large to return" five times). Ids, links, questions and figures are
 * never dropped; long text is shortened first, then the record detail of openings outside the goal's own, each step
 * saying what it left out.
 */
export function fitContext<T extends Record<string, unknown>>(ctx: T, budget: number = CONTEXT_BUDGET_BYTES): T & { compacted?: string[] } {
  const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');
  if (size(ctx) <= budget) return ctx;
  // What a revision must quote verbatim is set aside whole, and the rest fits in what it leaves of the budget.
  const kept = VERBATIM_CONTEXT_KEYS.filter((k) => k in ctx);
  if (kept.length) {
    const verbatim: Record<string, unknown> = Object.fromEntries(kept.map((k) => [k, ctx[k]]));
    // Whole is not unbounded: verbatim keys over half the budget would carry the result past it (review finding F3,
    // `{...fitted, ...verbatim}` returned regardless of their size). They are never cut, because a cut list reads as a
    // complete one; the largest is withheld whole instead, named in `compacted` with the paged section that returns it uncut.
    const withheld: string[] = [];
    while (size(verbatim) > Math.floor(budget / 2)) {
      const largest = Object.keys(verbatim).reduce<string | null>((a, k) => (a === null || size(verbatim[k]) > size(verbatim[a]) ? k : a), null);
      if (largest === null) break;
      const v = verbatim[largest];
      delete verbatim[largest];
      const count = Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : null;
      const section = (VERBATIM_PAGED_SECTIONS as readonly string[]).includes(largest);
      withheld.push(`${largest}: withheld whole (${count === null ? '' : `${count} entries, `}${size(v)} bytes, over half the ${budget}-byte budget), never cut — ${section ? `read every entry with brain_planning_context section=${largest}` : 'no entry of it is shown here'}`);
    }
    const rest = Object.fromEntries(Object.entries(ctx).filter(([k]) => !(kept as readonly string[]).includes(k)));
    const fitted = fitContext(rest, Math.max(0, budget - size(verbatim) - size(withheld) - 64)) as Record<string, unknown> & { compacted?: string[] };
    const notes = [...(fitted.compacted ?? []), ...withheld];
    return { ...fitted, ...verbatim, ...(notes.length ? { compacted: notes } : {}) } as T & { compacted?: string[] };
  }
  const notes: string[] = [];
  const shorten = (v: unknown, max: number): unknown => {
    if (typeof v === 'string') return v.length > max ? `${v.slice(0, max)}… [${v.length - max} more characters]` : v;
    if (Array.isArray(v)) return v.map((x) => shorten(x, max));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shorten(x, max)]));
    return v;
  };
  let out = ctx as Record<string, unknown>;
  // What is returned is the value with its `compacted` notes, so the notes count against the budget too: measured without
  // them, a record cut many times came back over it (a 5.7 MB planning record fitted to 40,971 bytes of a 40,960 budget).
  const sized = (o: Record<string, unknown>, extra: string[] = []) => size({ ...o, compacted: [...notes, ...extra] });
  for (const max of [600, 240, 120]) {
    out = shorten(out, max) as Record<string, unknown>;
    notes.push(`text fields longer than ${max} characters shortened`);
    if (sized(out) <= budget) return { ...(out as T), compacted: notes };
  }
  // Brain's weighed openings beyond the goal's own keep their id, title, missing links and link verdicts only.
  const own = new Set(((out['openings'] as { id: string }[] | undefined) ?? []).map((o) => o.id));
  const brain = out['brain'] as { openings?: Record<string, unknown>[]; excluded?: Record<string, unknown>[] } | null;
  if (brain) {
    const slim = (o: Record<string, unknown>) => (own.has(String(o['opportunityId'])) ? o : { opportunityId: o['opportunityId'], title: o['title'], missing: o['missing'], links: o['links'], reason: o['reason'], stage: o['stage'] });
    out = { ...out, brain: { ...brain, openings: (brain.openings ?? []).map(slim), excluded: (brain.excluded ?? []).map(slim) } };
    notes.push("openings outside the goal's own are summarized (id, title, missing links, verdicts); the goal's own keep their full cards");
  }
  const b2 = out['brain'] as { openings?: unknown[]; excluded?: unknown[] } | null;
  if (b2 && sized(out) > budget) {
    const keep = 30;
    const omitted = Math.max(0, (b2.openings?.length ?? 0) - keep) + Math.max(0, (b2.excluded?.length ?? 0) - keep);
    out = { ...out, brain: { ...b2, openings: (b2.openings ?? []).slice(0, keep), excluded: (b2.excluded ?? []).slice(0, keep) } };
    notes.push(`only the first ${keep} weighed and ${keep} excluded openings listed (${omitted} more not shown)`);
  }
  // Still over (production, 2026-11-28, Cash Mode 1 at 30835d5: the goal's own openings and open questions alone passed
  // the limit): the longest list anywhere is halved, and each cut is named with its path and count, until it fits.
  // Halving always terminates, so a context is always returned rather than refused.
  if (sized(out) > budget) out = shorten(out, 60) as Record<string, unknown>;
  // Each pass measures every node once, bottom up, and halves the largest list it found. Measuring each list with its own
  // JSON.stringify at every depth made a pass quadratic in the result's size, and a multi-megabyte planning state took
  // longer than the MCP client waits (production, 2026-12-16, goal wst_2e937999ee3e4a83a7bb: brain_planning_state timed
  // out at 60 s five times while every other tool answered at once).
  const cuts = new Map<string, { total: number; shown: number }>();
  const cutNotes = () => [...cuts].map(([path, c]) => `${path}: only the first ${c.shown} of ${c.total} shown`);
  out = JSON.parse(JSON.stringify(out)) as Record<string, unknown>;
  let total = sized(out);
  while (total > budget) {
    let longest: { path: string; arr: unknown[]; bytes: number; set: (v: unknown[]) => void } | null = null;
    const measure = (v: unknown, path: string, set: (x: unknown[]) => void): number => {
      if (Array.isArray(v)) {
        let bytes = 2 + Math.max(0, v.length - 1);
        v.forEach((x, i) => { bytes += measure(x, `${path}[${i}]`, (n) => { v[i] = n; }); });
        if (v.length > 1 && (!longest || bytes > longest.bytes)) longest = { path, arr: v, bytes, set };
        return bytes;
      }
      if (v && typeof v === 'object') {
        let bytes = 2;
        let n = 0;
        for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
          if (x === undefined || typeof x === 'function') continue;
          bytes += Buffer.byteLength(JSON.stringify(k), 'utf8') + 1 + measure(x, path ? `${path}.${k}` : k, (y) => { (v as Record<string, unknown>)[k] = y; });
          n++;
        }
        return bytes + Math.max(0, n - 1);
      }
      return Buffer.byteLength(JSON.stringify(v) ?? 'null', 'utf8');
    };
    measure(out, '', () => {});
    const l = longest as { path: string; arr: unknown[]; bytes: number; set: (v: unknown[]) => void } | null;
    if (!l) break;
    const key = l.path || '(root)';
    const prior = cuts.get(key);
    const shown = Math.ceil(l.arr.length / 2);
    cuts.set(key, { total: prior?.total ?? l.arr.length, shown });
    l.set(l.arr.slice(0, shown));
    total = sized(out, cutNotes());
  }
  notes.push(...cutNotes());
  return { ...(out as T), compacted: notes };
}

/**
 * The goal's context, fitted to one call, plus each opening's recorded fulfiller verbatim. The check compares a DELIVER
 * step's performer with that name exactly (PERFORMER_MISMATCH), so shortening it made the name unquotable: on a large
 * project every text field is cut to 60 characters and no revision could satisfy the check (production, 2026-11-30,
 * starter goal wst_a5329340d2314da7b898: "established for provider Fulfilment platform and cost: HighLevel (GoHighLevel)
 * publis… [82 more characters]"). `fitContext` keeps them whole (VERBATIM_CONTEXT_KEYS) at every budget it is given.
 */
export async function planningContext(goalId: string) {
  const full = await planningContextFull(goalId);
  const fulfilers = await fulfilmentOf(full.mustAccount).catch(() => ({}));
  // The governing owner intent travels with the context, whole: the session plans against its words, not a summary.
  return fitContext({ ...full, fulfilers, intent: await intentBlock(goalId) });
}

/**
 * Top-level keys `fitContext` never shortens or cuts: what a revision must quote exactly. Every planning tool's value is
 * fitted again at the app's 40 KB budget (`mcp/planningTools.ts`, `fitted`), so exempting them in one caller is not
 * enough (production, 2026-11-30, after #1395: `fulfilers` still arrived cut to 60 characters). `mustAccount` is every
 * opening a revision must place in `chain` or `excluded` (OPENING_UNACCOUNTED) and `currentRevision` the parent it
 * names: cut, no revision could be complete (production, 2026-12-16: "mustAccount: only the first 81 of 162 shown").
 */
export const VERBATIM_CONTEXT_KEYS = ['fulfilers', 'intent', 'mustAccount', 'currentRevision', 'revisionCount'] as const;
/** The verbatim keys `brain_planning_context` also serves alone, uncut and paged, so one withheld from a fitted context stays retrievable. */
export const VERBATIM_PAGED_SECTIONS = ['mustAccount', 'fulfilers'] as const;

/** Each opening a revision must account for, with its recorded fulfiller: the `fulfilers` section, uncut. */
export async function contextFulfilers(goalId: string): Promise<{ opportunityId: string; by: string; name: string | null; capability: string | null; capabilityState: string | null }[]> {
  const ids = await accountForIds(goalId);
  const f = await fulfilmentOf(ids);
  return ids.filter((id) => f[id]).map((id) => ({ opportunityId: id, ...(f[id] as { by: string; name: string | null; capability: string | null; capabilityState: string | null }) }));
}

async function planningContextFull(goalId: string) {
  const goal = await liveGoal(goalId);
  const contract = await currentContract(goalId);
  const stored = await storedTerms(goalId);
  const links = (await listLinks(goalId)).filter((l) => l.kind === 'OPPORTUNITY');
  const openings = [];
  for (const link of links) {
    const o = await getOpportunity(link.ref);
    if (!o) continue;
    const facts = await cardFactsFor(o.id).catch(() => []);
    openings.push({
      id: o.id,
      title: o.title,
      state: o.state,
      origin: (link.detail?.['origin'] as string | undefined) ?? link.label ?? null,
      facts: facts.map((f) => ({ field: f.field, value: f.value, kind: f.kind })),
    });
  }
  const state = await planningState(goalId);
  const lastRun = (await latestBrainSummary(goalId)) ?? null;
  return {
    goal: { id: goal.id, title: goal.title, intent: goal.intent },
    contract,
    stored,
    openings,
    exclusions: contract?.terms.exclusions ?? [],
    evidenceExclusions: contract?.terms.evidenceExclusions ?? [],
    openProblems: state.currentCheck?.problems ?? [],
    revisions: state.revisions.map((r) => ({ revisionId: r.revisionId, digest: r.digest, parentRevisionId: r.parentRevisionId ?? null, stance: r.stance, contractDigest: r.contractDigest, stale: r.contractDigest !== contract?.digest })),
    // The revision a new one revises — the one a PLAN_CONTINUE payload names — and how many there are, kept whole however
    // far the history above is cut (production, 2026-12-16: "revisions: only the first 14 of 53 shown", the parent absent).
    revisionCount: state.revisions.length,
    currentRevision: state.current ? { revisionId: state.current.revisionId, digest: state.current.digest, parentRevisionId: state.current.parentRevisionId ?? null, stance: state.current.stance, contractDigest: state.current.contractDigest, stale: state.current.contractDigest !== contract?.digest } : null,
    lastReview: state.reviews[state.reviews.length - 1] ?? null,
    final: state.final,
    // What Brain's latest planner run read: each opening it weighed, what it set aside, the scope.
    brain: (() => {
      const run = lastRun;
      return run ? { at: run.at, completed: run.completed, verdict: run.verdict, summary: run.summary, openings: run.openings ?? [], excluded: run.excluded ?? [], scope: run.scope ?? null, nextTest: run.nextTest, inferred: run.inferred ?? [], committee: run.committee ?? null } : null;
    })(),
    questions: await openQuestions(goalId),
    // The openings a revision must account for in `chain` or `excluded` (OPENING_UNACCOUNTED).
    mustAccount: await accountForIds(goalId),
  };
}

// ----------------------------------------------------------------------------------- admission

/**
 * The session's routes, through the route proposer's own parser and writer. Each accepted route
 * becomes one goal-scoped opening of hypotheses; a rejected route comes back with the parser's
 * reason. Idempotent per route key: a resumed session never files a route twice.
 */
/** A goal with no money target, read as the limits it states: nothing remaining to raise, no window unless stated. */
async function starterRouteTarget(goalId: string, contractCurrency: string): Promise<import('../goals/routeProposal.ts').RouteTarget | null> {
  const t = await storedTerms(goalId);
  if (t.targetCents !== null || !t.projectId) return null;
  return { projectId: t.projectId, currency: t.currency ?? contractCurrency, capitalBeforeProofCents: t.capitalBeforeProofCents, capitalCeilingCents: t.capitalCeilingCents, hoursCeiling: t.hoursCeiling, resources: null, proven: t.proven, daysLeft: t.windowDays, remainingCents: null };
}

export async function admitRoutes(input: { goalId: string; routes: unknown[]; actor: PlanExecutor }) {
  const goal = await liveGoal(input.goalId);
  const contract = await currentContract(input.goalId);
  if (!contract) throw new PlanningRefusal('establish the goal contract before submitting routes', 'planning:contract');
  // A starter goal (no money target) files routes inside the limits its words state, never against a stand-in target
  // (planning release 04, production 2026-12-02: "the goal has no target to plan against" refused every route, so a
  // starter goal could hold no opening and no revision could pass).
  const target: import('../goals/routeProposal.ts').RouteTarget | null = (await readTarget(goal)) ?? (await starterRouteTarget(goal.id, contract.terms.currency));
  if (!target) throw new PlanningRefusal('the goal has no project to file routes in', 'goal:read');
  const { discoveryAllowed } = await import('../cash/lifecycle.ts');
  const gate = await discoveryAllowed(target.projectId);
  if (!gate.allowed || !gate.mode) throw new PlanningRefusal(`the project does not admit new openings: ${gate.reason ?? 'Cash Mode is off'}`, 'cash:discovery');
  const { routeContext, parseRoutes, fileRoute } = await import('../goals/routeProposal.ts');
  const read = await routeContext(goal, target, []);
  if (!read) throw new PlanningRefusal('no time or money left to plan for', 'goal:read');
  const { routes, rejected } = parseRoutes({ routes: input.routes }, read.ctx);
  const filed: { key: string; id: string; title: string; directCostKnown: boolean; existing: boolean }[] = [];
  const refused = [...rejected.map((r) => ({ title: r.title, why: r.why, rule: r.rule }))];
  const t = contract.terms;
  for (const route of routes) {
    // The contract's own limits, each separately (the route proposer states one capital figure).
    if (t.preProofSpendCapCents !== null && route.capital * 100 > t.preProofSpendCapCents) {
      refused.push({ title: route.title, why: `ties up ${route.capital} before money returns, over the ${t.preProofSpendCapCents / 100} pre-proof cap`, rule: 'CAPITAL' });
      continue;
    }
    if (t.totalSpendCapCents !== null && route.capital * 100 > t.totalSpendCapCents) {
      refused.push({ title: route.title, why: `ties up ${route.capital}, over the ${t.totalSpendCapCents / 100} total-spend cap`, rule: 'CAPITAL' });
      continue;
    }
    const existing = (await opportunitiesWithRecordPrefix(target.projectId, routeRecordId(goal.id, route.key)))[0];
    if (existing) {
      filed.push({ key: route.key, id: existing.id, title: existing.title, directCostKnown: route.directCostKnown !== false, existing: true });
      continue;
    }
    const id = await fileRoute(goal, target, gate.mode.id, gate.mode.ownerUserId, route, `${input.actor.kind}:${input.actor.id}${input.actor.model ? ` (${input.actor.model})` : ''}`, null);
    filed.push({ key: route.key, id, title: route.title, directCostKnown: route.directCostKnown !== false, existing: false });
  }
  const intent = (await fidelity()).intentHeaders().then((h) => h.governing).catch(() => null);
  await recordWorkstreamEvent({ workstreamId: goal.id, kind: PLANNING_EVENTS.contribution, summary: `Session submitted ${input.routes.length} route(s): ${filed.length} admitted, ${refused.length} refused`, detail: { contractDigest: contract.digest, filed, refused, intent: await intent }, actorRef: actorOf(input.actor) });
  return { filed, refused, intent: await intent };
}

// ---------------------------------------------------------------------------------- calculation

export interface BrainRunSummary {
  completed: boolean;
  /** The governing owner intent this reading answered (§128). */
  intent?: unknown;
  error: string | null;
  verdict: string | null;
  summary: string | null;
  acceptance: string | null;
  /**
   * Brain's financial acceptance in full (`judgeAcceptance`): its probability and the openings it accepted, so a
   * published revision is judged on exactly what Brain accepted and not on the status word alone. Absent on runs
   * recorded before 2026-11-28; such a run qualifies nothing.
   */
  financial?: FinancialAcceptance | null;
  /** Original goal-level result retained only to recover a saved pending check after restart. */
  goalFinancial?: FinancialAcceptance | null;
  revisionEvaluation?: import('./revisionForecast.ts').RevisionEvaluation;
  /** Existing engine results, with sources and reasoning retained for the author and reviewer. */
  inferred?: (QuantitativeInference & { title: string })[];
  /** Existing six-role review, including whether model specialists ran or are pending. */
  committee?: CommitteeReading | null;
  considered: string[];
  integrity: { rule: string; detail: string }[];
  steps: { label: string; owner: string; cost: number | null }[];
  nextTest: string | null;
  /** Every opening the planner weighed: the chain links it judged missing, and the card the session reasons from. */
  openings: SessionOpening[];
  /**
   * Openings the planner set aside, each with why and the same record a considered opening carries (card, facts,
   * agreements), so a session can judge an exclusion on the evidence rather than on the reason alone (2026-11-27
   * frozen run, fx-15: the only opening was excluded and the author could not see its card to dispute it).
   */
  excluded: ({ opportunityId: string; title: string; reason: string } & OpeningRecord)[];
  /** The research questions this run raised through Brain's path-research owner (need ids). */
  questions: string[];
  /** The target and scope as the planner read them. */
  scope: { targetCents: number; daysLeft: number | null; hoursCeiling: number | null; industry: string | null; recurring: string | null; hoursPerWeek: number | null } | null;
  at: string;
}

export interface SessionOpening {
  opportunityId: string;
  title: string;
  missing: string[];
  stage: string;
  supportedReach: number;
  potentialReach: number | null;
  card: Record<string, unknown>;
  agreements: { amountCents: number; currency: string; deliverable: string; evidenceKind: string; state: string; recordedBy: string }[];
  /** Brain's planner's judgement of each chain link for this opening, with the basis that decides it. */
  links: { link: string; ok: boolean; basis: string }[];
  facts: { field: string; value: string | null; kind: string }[];
  /** Its readiness stage (F-05): EXPLORATORY lists the core links resting on an estimate or unknown. Absent on older runs. */
  readiness?: OpeningReadiness;
}

const OPENING_FIELDS = ['payer', 'reachableChannel', 'buyingSignal', 'signalObservedAt', 'offerScope', 'acceptanceCondition', 'priceCents', 'currency', 'paymentTerms', 'fulfillmentOwner', 'deliveryMethod', 'requiredInputs', 'deadline', 'economicsNote', 'peakFundingCents', 'humanHours', 'requiredCapabilities', 'industry', 'mechanism', 'state'] as const;

/** One opening's own record as the session sees it: the card fields a chain link rests on, its facts, its agreements. */
export interface OpeningRecord {
  card: Record<string, unknown>;
  agreements: { amountCents: number; currency: string; deliverable: string; evidenceKind: string; state: string; recordedBy: string }[];
  facts: { field: string; value: string | null; kind: string }[];
}

function recordOf(
  o: CashOpportunity | null,
  agreementRows: readonly CashAgreement[],
  factRows: readonly CashCardFact[],
): OpeningRecord {
  const row = (o ?? {}) as unknown as Record<string, unknown>;
  const card: Record<string, unknown> = {};
  // The opening's own record as Brain's planner reads it (`CashOpportunity`), every field a chain link rests on.
  for (const k of OPENING_FIELDS) if (row[k] !== undefined && row[k] !== null && row[k] !== '') card[k] = row[k];
  // Written agreements and commitments recorded against it (the journey's agreement rows): evidence the card's facts do not carry.
  const agreements = agreementRows.map((a) => ({ amountCents: a.amountCents, currency: a.currency, deliverable: a.deliverable, evidenceKind: a.evidenceKind, state: a.state, recordedBy: a.recordedBy }));
  const facts = factRows.map((f) => ({ field: f.field, value: f.value, kind: f.kind }));
  return { card, agreements, facts };
}

/**
 * Many openings' records in three statements (per 200 openings) rather than three per opening, each record exactly
 * what `openingRecord` returns, so a fingerprint taken from either is the same.
 *
 * Production, 2026-11-30: the goal tick's continuation (`continuePlanning`, every five minutes for every planning
 * goal) read each accounted-for opening one statement at a time — 70,311 opening, 69,852 card-fact and 47,648
 * agreement reads in one 45-minute process, ~2,700 s of pool wait between them — and that wait is what held the free
 * research lane at "database contended" while 4,500 research items queued.
 */
async function openingRecords(opportunityIds: readonly string[], includeBasis = false): Promise<Map<string, OpeningRecord & { opening: CashOpportunity | null; readiness: OpeningReadiness | null; basisKey?: string }>> {
  const ids = [...new Set(opportunityIds)];
  const { agreementsForMany } = await import('../../repos/cashJourney.ts');
  const [openings, agreements, facts] = await Promise.all([
    getOpportunitiesByIds(ids),
    agreementsForMany(ids).catch(() => null),
    cardFactsForMany(ids).catch(() => null),
  ]);
  const claimIds = includeBasis && facts ? [...new Set(ids.flatMap(id => {
    const opening = openings.get(id);
    if (!opening) return [];
    const rows = (facts.get(id) ?? []).filter(f => f.projectId === opening.projectId && f.opportunityId === id);
    return [...(opening.sourceClaimId ? [opening.sourceClaimId] : []), ...rows.flatMap(f => f.claimId ? [f.claimId] : [])];
  }))] : [];
  // Only selected cards' claim dependencies, using the existing batched source reader.
  // No source text/notes are added to the public/session projection.
  const sources = includeBasis ? await claimSources(claimIds, true).catch(() => null) : null;
  // Read the wall clock after the batched reads, not before a potentially queued query.
  const now = new Date();
  const out = new Map<string, OpeningRecord & { opening: CashOpportunity | null; readiness: OpeningReadiness | null; basisKey?: string }>();
  for (const id of ids) {
    const opening = openings.get(id) ?? null;
    // A card-fact read that failed is not "no facts": an engine card read without them would show every column as a
    // fact, so the opening's readiness is unknown (null) rather than computed from nothing (release 04, F-05).
    const factRows = facts?.get(id) ?? [];
    const record = recordOf(opening, agreements?.get(id) ?? [], factRows);
    // Keep the public/session facts projection unchanged. The approval basis
    // alone binds the field's source and decision provenance; the current
    // value and role do not establish that it still rests on the same evidence.
    const basisKey = includeBasis
      ? opening && agreements && facts && sources && (!opening.sourceClaimId || sources.has(opening.sourceClaimId)) && factRows.every(f => f.projectId === opening.projectId && f.opportunityId === id && (!f.claimId || sources.has(f.claimId)))
        ? openingBasisKey(record, factRows, sources, opening.sourceClaimId, now)
        : 'unreadable'
      : undefined;
    out.set(id, { ...record, opening, readiness: opening && facts ? readinessOfCard(opening, factRows) : null, ...(basisKey ? { basisKey } : {}) });
  }
  return out;
}

/** A date-only validity boundary is inclusive through UTC end-of-day, as
 * in the quantitative evidence reader. An explicit but malformed boundary
 * is not proof of validity. Absent metadata retains its existing semantics. */
function claimDateBoundary(value: string, endOfDay: boolean): number | null {
  // The research ledger explicitly allows source dates known only to month/year.
  // Use the start of that known period only to detect an impossible future source.
  const normalized = !endOfDay && /^\d{4}$/.test(value) ? value + '-01-01'
    : !endOfDay && /^\d{4}-\d{2}$/.test(value) ? value + '-01' : value;
  const date = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(normalized);
  if (!date) return null;
  const midnight = Date.parse(date[1] + 'T00:00:00.000Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date[1]) return null;
  const boundary = date[1] === normalized ? midnight + (endOfDay ? 86_399_999 : 0) : Date.parse(normalized);
  return Number.isFinite(boundary) ? boundary : null;
}

/** Explicit claim authority can lapse even when neither a claim nor a
 * card was edited. A contested assertion is not a current evidence basis. */
function claimSourceAdmissible(source: ClaimSource | undefined, now: Date): boolean {
  if (!source || source.invalidationMetAt != null) return false;
  if (source.contradictionState != null && source.contradictionState !== 'UNCHALLENGED' && source.contradictionState !== 'SUPPORTED') return false;
  const observed = source.sourceDate == null ? null : claimDateBoundary(source.sourceDate, false);
  const expiry = source.validUntil == null ? null : claimDateBoundary(source.validUntil, true);
  if (source.sourceDate != null && (observed === null || observed > now.getTime())) return false;
  if (source.validUntil != null && (expiry === null || expiry < now.getTime())) return false;
  return observed === null || expiry === null || observed <= expiry;
}

/** Material evidence identity, not row timestamps or a second writer. A
 * replay with identical content stays current; a change of source, scope,
 * assumptions or uncertainty cannot reuse the previous approval. */
function openingBasisKey(record: OpeningRecord, factRows: readonly CashCardFact[], sources: ReadonlyMap<string, ClaimSource>, openingClaimId: string | null, now: Date): string {
  // A claim's source may be invalidated without altering the card. A held
  // publication must bind the current source status as well as that card.
  // Retain the dated observation itself: this is not the economics model.
  if ((openingClaimId && !claimSourceAdmissible(sources.get(openingClaimId), now)) || factRows.some(f => f.kind === 'EVIDENCE' && f.claimId && !claimSourceAdmissible(sources.get(f.claimId), now))) return 'inadmissible-source';
  const facts = factRows.map(f => canonicalJson({
    projectId: f.projectId, opportunityId: f.opportunityId, field: f.field,
    value: f.value, kind: f.kind, claimId: f.claimId ?? null, needId: f.needId ?? null,
    basis: f.basis ?? null, assumptions: f.assumptions ?? null,
    uncertainty: f.uncertainty ?? null, decidedBy: f.decidedBy ?? null,
    claimSource: f.claimId ? sources.get(f.claimId) : null,
  })).sort();
  const agreements = record.agreements.map(a => canonicalJson(a)).sort();
  return 'card-v3:' + sha256(canonicalJson({ card: record.card, agreements, facts, openingSource: openingClaimId ? { id: openingClaimId, source: sources.get(openingClaimId) } : null }));
}

/** Read the same material opening basis used by planBasis, without financial
 * balances or the provisional commitment itself. A discretionary admission
 * can compare this identity on either side of its own hold/audit write. */
export async function publishedPlanEvidenceIdentity(opportunityIds: readonly string[], quantProjectId?: string): Promise<string> {
  const ids = [...new Set(opportunityIds)].sort();
  const records = await openingRecords(ids, true);
  const openings = ids.map((id) => {
    const key = records.get(id)?.basisKey;
    if (!key || !key.startsWith('card-v3:')) throw new Error('unreadable or inadmissible opening basis');
    return [id, key];
  });
  let quantEvidence: string | undefined;
  if (quantProjectId) {
    const { revisionEvidenceFingerprint } = await import('./revisionModel.ts');
    quantEvidence = await revisionEvidenceFingerprint(quantProjectId);
    if (typeof quantEvidence !== 'string' || !quantEvidence) throw new Error('unreadable forecast evidence basis');
  }
  return sha256(canonicalJson({ openings, quantProjectId, quantEvidence }));
}

/** An opening's readiness stage read off its engine card (F-05): never SUPPORTED while a core link rests on an estimate. */
function readinessOfCard(opening: CashOpportunity, facts: CashCardFact[]): OpeningReadiness {
  return engineCardReadiness(cashEngineCard({ opportunity: opening, facts }), opening.currency);
}

/** The readiness stage of each opening, in the form the revision check reads (`BrainFacts.readiness`). */
/** Readiness that could not be read: EXPLORATORY with every core link unknown, so nothing is taken as established. */
const UNREADABLE_READINESS = (): NonNullable<BrainFacts['readiness']>[string] => ({
  stage: 'EXPLORATORY',
  estimates: [],
  unknowns: ['payer (unreadable)', 'offer and price (unreadable)', 'fulfilment (unreadable)', 'payment (unreadable)'],
  links: Object.values(CORE_CHAIN_LINK),
});

export async function readinessFacts(ids: readonly string[]): Promise<NonNullable<BrainFacts['readiness']>> {
  const out: NonNullable<BrainFacts['readiness']> = {};
  for (const [id, r] of await openingRecords(ids)) {
    if (r.readiness) out[id] = { stage: r.readiness.stage, estimates: [...r.readiness.estimates], unknowns: [...r.readiness.unknowns], links: unestablishedChainLinks(r.readiness) };
    else out[id] = UNREADABLE_READINESS();
  }
  return out;
}

async function consideredOpenings(reading: { considered: { opportunityId: string; title: string; missing: string[]; stage: string; supportedReach: number; potentialReach: number | null }[]; strategies?: { opportunityIds: string[]; links: { link: string; ok: boolean; basis: string }[] }[] }): Promise<SessionOpening[]> {
  const out: SessionOpening[] = [];
  const records = await openingRecords((reading.considered ?? []).map((c) => c.opportunityId));
  for (const c of reading.considered ?? []) {
    const { card, agreements, facts } = records.get(c.opportunityId)!;
    // Brain's own judgement of each chain link for this opening, with the row or rule that decides it: the strategy
    // that holds this opening alone, else the first that holds it. What a session must answer before it disagrees.
    const strategy = (reading.strategies ?? []).find((one) => one.opportunityIds.length === 1 && one.opportunityIds[0] === c.opportunityId)
      ?? (reading.strategies ?? []).find((one) => one.opportunityIds.includes(c.opportunityId));
    const links = (strategy?.links ?? []).map((l) => ({ link: l.link, ok: l.ok, basis: l.basis }));
    const readiness = records.get(c.opportunityId)!.readiness;
    out.push({ opportunityId: c.opportunityId, title: c.title, missing: [...c.missing], stage: c.stage, supportedReach: c.supportedReach, potentialReach: c.potentialReach, card, agreements, links, facts, ...(readiness ? { readiness } : {}) });
  }
  return out;
}

/**
 * The research questions the reading leaves, raised through Brain's own path-research owner
 * (`researchGoalPaths`: one narrow need per missing fact published sources can settle). Where no
 * research is running for a question, it is parked: this session is then its executor
 * (`answerResearch`), and its returned result is recorded against the need.
 */
async function raiseQuestions(reading: Parameters<typeof import('../goals/pathResearch.ts')['researchGoalPaths']>[0]['reading'], goalId?: string): Promise<string[]> {
  try {
    const { researchGoalPaths } = await import('../goals/pathResearch.ts');
    const projectId = (reading as unknown as { target: { projectId: string } }).target.projectId;
    return await researchGoalPaths({ reading, projectId, goalId, planOpenings: goalId ? await revisionPlanOpenings(goalId) : [] });
  } catch {
    return [];
  }
}

/**
 * How long one call waits for Brain's planner before answering. The Claude app's connector gives a tool call about 60 s
 * (§64: Brain answers within the time its caller waits); on a large project the planner can take minutes (production,
 * 2026-11-28, Cash Mode 1: "timed out after 60s" twice, then the run was lost). A call that outlasts its budget answers
 * "still reading", and the reading is recorded when it finishes, for the next call and for submitRevision to use.
 */
/**
 * The current revision's selected openings, each with the chain links its ESTIMATE quantities stand in for (the
 * quantity's name says which: price → OFFER_AND_PRICE, homes or volume → MARKET_VOLUME, cost → ECONOMICS…). A
 * conversion figure is the plan's own test and is not asked of research (§3b). Read from the revision record only.
 */
export async function revisionPlanOpenings(goalId: string): Promise<{ opportunityId: string; title: string; links: ChainLink[]; estimates: { name: string; link: ChainLink }[] }[]> {
  const { estimateLink } = await import('../../domain/planningCycle.ts');
  const latest = (await revisions(goalId)).at(-1);
  if (!latest) return [];
  const estimates = (latest.quantities ?? []).filter((q) => q.status === 'ESTIMATE').flatMap((q) => { const link = estimateLink(q.name); return link && link !== 'CONVERSION' ? [{ name: q.name, link: link as ChainLink }] : []; });
  const links = [...new Set(estimates.map((e) => e.link))];
  return latest.strategy.opportunityIds.map((id) => ({ opportunityId: id, title: latest.strategy.title, links, estimates }));
}

export const BRAIN_CALL_BUDGET_MS = 45_000;

/** Planner runs in progress, per goal: a later call waits on the one already running instead of starting another. */
const runningReads = new Map<string, Promise<BrainRunSummary>>();
/**
 * When each running read began reading — after any earlier planner call it waited behind — so a read that began before
 * the latest contribution or applied research answer is never joined. A read still waiting has not read anything yet:
 * it will read whatever has been applied by then, so it is joined.
 */
const readStarted = new WeakMap<Promise<BrainRunSummary>, string>();
/**
 * How many times research answers have been applied to each goal's cards (`verifyResearch`). A planner read that began
 * on an earlier generation cannot have seen the latest answers. Joining such a read made which evidence a reading weighed depend on machine speed: on an idle
 * machine each answer's rerun finished inside its call budget, so the next answer's rerun started fresh; under CPU load
 * the rerun outlived its budget and every later answer's rerun — and the session's next read — joined it, so a whole
 * round of answers was never read and the questions Brain raised came from evidence already superseded (rehearsal on
 * loaded CI runners, Deploy 46576689501 and Postgres suite 46593799406: the fit-out kit's and the audit pack's direct
 * costs were never asked, and the search ended without its qualifying plan).
 */
const evidenceGeneration = new Map<string, number>();
/** The goal's evidence generation each running read began on (counted, so two events in one millisecond still order). */
const readGeneration = new WeakMap<Promise<BrainRunSummary>, number>();
/** Research answers were applied to this goal's cards: no planner read that began before now is joined. */
export function noteEvidenceApplied(goalId: string): void {
  evidenceGeneration.set(goalId, (evidenceGeneration.get(goalId) ?? 0) + 1);
}
/**
 * The planner call itself, per goal, which outlives a read that timed out: it holds the process's one scenario slot
 * until it ends, so the next read waits for it (bounded) rather than being refused as busy.
 */
const plannerCalls = new Map<string, Promise<void>>();

async function summarize(reading: NonNullable<Awaited<ReturnType<typeof import('../goals/plan.ts')['readGoalPlan']>>>, at: string): Promise<BrainRunSummary> {
  return {
    completed: true,
    error: null,
    verdict: reading.verdict,
    summary: reading.summary,
    acceptance: reading.acceptance?.status ?? null,
    financial: reading.acceptance
      ? {
          status: reading.acceptance.status,
          required: reading.acceptance.required,
          probability: reading.acceptance.probability ? { value: reading.acceptance.probability.value, lowerBound: reading.acceptance.probability.lowerBound, basis: reading.acceptance.probability.basis, sample: reading.acceptance.probability.sample } : null,
          acceptedIds: reading.acceptance.accepted ? [...reading.acceptance.accepted.opportunityIds] : null,
        }
      : null,
    inferred: reading.inferred ?? [],
    committee: reading.committee ?? null,
    considered: (reading.strategies ?? []).flatMap((s) => s.opportunityIds ?? []).filter((v, i, a) => a.indexOf(v) === i),
    integrity: (reading.integrity ?? []).map((v) => ({ rule: String(v.rule), detail: String(v.detail) })),
    steps: (reading.steps ?? []).map((s) => ({ label: s.label, owner: s.owner, cost: s.cost })),
    nextTest: reading.nextTest?.test ?? null,
    openings: await consideredOpenings(reading),
    excluded: await (async () => {
      const records = await openingRecords((reading.excluded ?? []).map((x) => x.opportunityId));
      return (reading.excluded ?? []).map((x) => {
        const { card, agreements, facts } = records.get(x.opportunityId)!;
        return { opportunityId: x.opportunityId, title: x.title, reason: x.reason, card, agreements, facts };
      });
    })(),
    questions: await raiseQuestions(reading, reading.goalId),
    scope: { targetCents: reading.target.targetCents, daysLeft: reading.target.daysLeft ?? null, hoursCeiling: reading.target.hoursCeiling ?? null, industry: reading.target.scope?.industry ?? null, recurring: reading.target.scope?.recurring ?? null, hoursPerWeek: reading.target.scope?.hoursPerWeek ?? null },
    at,
  };
}

/** The reading for a starter goal: the money planner does not apply, nothing failed, and no target or reach is claimed. */
export function starterReading(at: string): BrainRunSummary {
  return {
    completed: true, error: null, verdict: 'STARTER_PLAN',
    summary: 'The goal states no numerical target, so Brain\'s money planner has no target to read and claims no reach; the revision is judged on its evidence, cash schedule, execution chain and the contract\'s limits.',
    acceptance: null, financial: null, considered: [], integrity: [], steps: [], nextTest: null, openings: [], excluded: [], questions: [],
    scope: null,
    at,
  };
}

/**
 * Brain's real planner on this goal, bounded in time: a failure is recorded as a failure, never as a reading, and a run
 * that outlasts the call's budget keeps going and records its reading when it finishes. Its answer then is
 * `running: true`, which is neither a reading nor a failure.
 */
export async function runBrain(input: { goalId: string; actor: PlanExecutor; evaluations?: number; timeoutMs?: number; budgetMs?: number }): Promise<BrainRunSummary & { running?: boolean }> {
  await liveGoal(input.goalId);
  let pending = runningReads.get(input.goalId);
  /*
   * A read already running is joined only if it began after the session's latest contribution. One that began before
   * cannot have seen it (production, 2026-11-28: a reading begun before the session filed its routes was handed back
   * to the next call and to submitRevision, and weighed none of them), so a fresh read starts behind it.
   */
  if (pending) {
    const began = readStarted.get(pending);
    const lastContribution = (await events(input.goalId, PLANNING_EVENTS.contribution)).pop();
    const generation = readGeneration.get(pending);
    if (began && ((lastContribution && began < lastContribution.createdAt) || (generation !== undefined && generation < (evidenceGeneration.get(input.goalId) ?? 0)))) pending = undefined;
  }
  if (!pending) {
    let at = new Date().toISOString();
    const limit = input.timeoutMs ?? BRAIN_RUN_TIMEOUT_MS;
    let self: Promise<BrainRunSummary> | undefined;
    pending = (async (): Promise<BrainRunSummary> => {
      let summary: BrainRunSummary;
      try {
        const { readGoalPlan } = await import('../goals/plan.ts');
        const previous = plannerCalls.get(input.goalId);
        if (previous) await Promise.race([previous, new Promise((r) => setTimeout(r, limit).unref?.())]);
        // The read begins here, on the evidence as it now stands: the time a caller compares against is this one.
        at = new Date().toISOString();
        if (self) { readStarted.set(self, at); readGeneration.set(self, evidenceGeneration.get(input.goalId) ?? 0); }
        /*
         * A starter plan (no numerical target) is supported directly (owner constraint: "For a starter-plan request with
         * no new revenue target, support that request directly. Do not insert a $1 placeholder target"). Brain's money
         * planner reads a target and has none to read here, so it does not apply: that is said as a reading, never as a
         * planner failure that leaves every revision BRAIN_CHECK_FAILED and unpublishable (release 04 production
         * evaluation, 2026-12-02, goal wst_ac38f085f926438fb9f5: "the planner returned no reading"). The revision is
         * still checked on its own evidence, cash schedule, execution chain and contract limits by checkRevision.
         */
        const goalRow = await getWorkstream(input.goalId);
        if (goalRow && !goalRow.target) {
          summary = starterReading(at);
          await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.brain, summary: `Brain planner read: ${summary.verdict}`, detail: { summary }, actorRef: actorOf(input.actor) });
          return summary;
        }
        const call = readGoalPlan({ goalId: input.goalId, persist: true, evaluations: input.evaluations ?? 400 });
        const settled = call.then(() => undefined, () => undefined);
        plannerCalls.set(input.goalId, settled);
        void settled.then(() => { if (plannerCalls.get(input.goalId) === settled) plannerCalls.delete(input.goalId); });
        const reading = await Promise.race([
          call,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer within ${Math.round(limit / 1000)} s`)), limit).unref?.()),
        ]);
        if (!reading) throw new Error('the planner returned no reading');
        summary = await summarize(reading, at);
      } catch (err) {
        summary = { completed: false, error: err instanceof Error ? err.message : String(err), verdict: null, summary: null, acceptance: null, considered: [], integrity: [], steps: [], nextTest: null, openings: [], excluded: [], questions: [], scope: null, at };
        // RECOVERY: a planner read that failed or never answered is investigated in the shared failure memory; the goal
        // is not discarded — its next call or scheduled pass reads again.
        const { reportFailure } = await import('../failureMemory/guard.ts');
        await reportFailure({ cycle: 'PLANNING', entryPoint: 'RECOVERY', goalId: input.goalId, operation: 'brain_planner_read', message: summary.error ?? 'the planner failed', classification: null });
      }
      await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.brain, summary: summary.completed ? `Brain planner read: ${summary.verdict}` : `Brain planner FAILED: ${summary.error}`, detail: { summary }, actorRef: actorOf(input.actor) });
      return summary;
    })();
    self = pending;
    runningReads.set(input.goalId, pending);
    const mine = pending;
    void mine.finally(() => { if (runningReads.get(input.goalId) === mine) runningReads.delete(input.goalId); });
  }
  const budget = input.budgetMs ?? BRAIN_CALL_BUDGET_MS;
  const done = await Promise.race([pending, new Promise<null>((r) => setTimeout(() => r(null), budget).unref?.())]);
  // Candidate comparison is judged under the governing owner intent; the header says which version it answered.
  if (done) return { ...done, intent: await (await fidelity()).intentHeaders().then((h) => h.governing).catch(() => null) };
  return {
    completed: false, running: true,
    error: `Brain's planner is still reading this goal (it takes longer than one call may wait); its reading is recorded when it finishes — call brain_planning_run_brain again in a minute, or read it in brain_planning_context`,
    verdict: null, summary: null, acceptance: null, considered: [], integrity: [], steps: [], nextTest: null, openings: [], excluded: [], questions: [], scope: null, at: new Date().toISOString(),
  };
}

/** Openings the session may plan on: those linked to the goal, and those Brain's own planner weighed for it. */
export async function admittedIds(goalId: string): Promise<string[]> {
  const linked = (await listLinks(goalId)).filter((l) => l.kind === 'OPPORTUNITY').map((l) => l.ref);
  const run = await latestBrainSummary(goalId);
  // An opening Brain's planner excluded is still this goal's opening: a session may build on it once it states why the
  // exclusion is wrong (EXCLUSION_DISPUTE_UNSTATED), so it is admitted (run 8, ah-06: all three openings excluded).
  return [...new Set([...linked, ...(run?.openings ?? []).map((o) => o.opportunityId), ...(run?.excluded ?? []).map((x) => x.opportunityId)])];
}

/**
 * The openings a revision must account for (OPENING_UNACCOUNTED): the goal's own and those Brain's planner weighed.
 * Not every opening the planner set aside project-wide — production, 2026-11-28, Cash Mode 1: 514 excluded openings
 * made 539 problems no revision could clear. Those stay admissible to build on (`admittedIds`), each with its reason.
 */
export async function accountForIds(goalId: string): Promise<string[]> {
  const linked = (await listLinks(goalId)).filter((l) => l.kind === 'OPPORTUNITY').map((l) => l.ref);
  const run = await latestBrainSummary(goalId);
  return [...new Set([...linked, ...(run?.openings ?? []).map((o) => o.opportunityId)])];
}

// ---------------------------------------------------------------------------- executors and fulfilment

/** Who each opening's own record says fulfils it (`recordFulfiller`), with the deliverable capability's live state. */
async function fulfilmentOf(ids: readonly string[]): Promise<NonNullable<BrainFacts['fulfilment']>> {
  const { recordFulfiller } = await import('../goals/arrangementSteps.ts');
  const { readCapabilityInventory } = await import('../goals/stepExecutor.ts');
  const inventory = await readCapabilityInventory();
  const out: NonNullable<BrainFacts['fulfilment']> = {};
  for (const id of ids) {
    const o = await getOpportunity(id);
    if (!o) continue;
    const f = recordFulfiller(o);
    const capability = f.by === 'BRAIN' ? f.capability : null;
    out[id] = { by: f.by, name: f.by === 'PROVIDER' ? f.name : null, capability, capabilityState: capability ? (inventory.entries[capability]?.state ?? 'NOT_DECLARED') : null };
  }
  return out;
}

const OPERATION_OF: Record<string, string> = { REACH: 'REACH_BUYERS', OFFER: 'SEND_OFFER', SELL: 'SEND_OFFER', TEST: 'SEND_OFFER', COLLECT: 'COLLECT_PAYMENT', ORDER: 'PAY_SUPPLIER', RESEARCH: 'RESEARCH', OTHER: 'PLAN_DECISION' };

/**
 * Each step's executor as Brain reads it: the operation its kind and performer name, through
 * `stepExecutor` over the live capability inventory — the planner's own owner. A Brain delivery
 * also carries the deliverable capability the opening requires. The session's own `executor`, if
 * it sent one, is replaced: a capability is read, never asserted.
 */
async function withExecutors(steps: PlanStepInput[], members: readonly string[], fulfilment: NonNullable<BrainFacts['fulfilment']>, execution?: PlanRevisionInput['execution']): Promise<PlanStepInput[]> {
  const { readCapabilityInventory, stepExecutor } = await import('../goals/stepExecutor.ts');
  const inventory = await readCapabilityInventory();
  return steps.map((s) => {
    const performer = s.performer === null ? null : s.performer === 'BRAIN' ? 'BRAIN' : s.performer === 'OWNER' ? 'OWNER' : 'PROVIDER';
    const operation = performer === 'OWNER' ? 'OWNER_TASK' : s.kind === 'DELIVER' ? (performer === 'BRAIN' ? 'BRAIN_PRODUCES' : 'SUPPLIER_DELIVERS') : (OPERATION_OF[s.kind] ?? 'PLAN_DECISION');
    const e = stepExecutor({
      operation: operation as never,
      provider: performer === 'PROVIDER' ? s.performer : null,
      cost: s.costCents === null ? null : s.costCents / 100,
      ...(performer === 'OWNER' ? { ownerTask: { why: s.label, routine: true } } : {}),
    }, inventory);
    const capabilities: { id: string; state: string }[] = e.capabilities.map((c) => ({ id: c.id, state: c.state }));
    if (s.kind === 'DELIVER' && performer === 'BRAIN') {
      const stepMembers = execution?.legs.filter((l) => l.stepIds.includes(s.id)).map((l) => l.opportunityId) ?? members;
      for (const id of stepMembers) {
        const f = fulfilment[id];
        if (f?.capability && !capabilities.some((c) => c.id === f.capability)) capabilities.push({ id: f.capability, state: f.capabilityState ?? 'NOT_DECLARED' });
      }
    }
    const executor: StepExecutorRecord = {
      operation: e.operation,
      performedBy: performer === null ? 'NOT_ESTABLISHED' : e.performedBy === 'CAPABILITY_MISSING' ? 'BRAIN' : (e.performedBy as StepExecutorRecord['performedBy']),
      provider: e.provider,
      capabilities,
      routine: e.routine,
    };
    return { ...s, executor };
  });
}

// ------------------------------------------------------------------------------------- research

/** The research questions open on the openings this goal plans with, and what the session returned for each. */
export async function openQuestions(goalId: string) {
  const { listNeeds } = await import('../../repos/cashPortfolio.ts');
  /*
   * The questions of the openings this goal weighs — its own, Brain's weighed ones, and any its latest revision builds
   * on — not of every opening set aside project-wide (production, 2026-11-28, Cash Mode 1: 980 questions, 123 shown).
   */
  const latest = (await planningState(goalId).catch(() => null))?.current ?? null;
  const ids = new Set([...(await accountForIds(goalId)), ...(latest ? [...latest.strategy.opportunityIds, ...(latest.chain ?? []).map((c) => c.opportunityId)] : [])]);
  const goal = await liveGoal(goalId);
  const projectId = goal.target?.projectId ?? goal.projectId;
  if (!projectId) return [];
  const returned = new Map((await events(goalId, PLANNING_EVENTS.research)).map((e) => [String(e.detail['needId']), e.detail]));
  // What a verifier judges: the submitted claims as Brain stored them (text, source, passage, acceptance), read from the rows.
  const { listClaimsForFragment } = await import('../../repos/research.ts');
  const submittedClaims = async (needId: string) => {
    const sub = (await events(goalId, PLANNING_EVENTS.research)).filter((e) => e.detail['needId'] === needId && e.detail['phase'] === 'SUBMITTED').pop();
    if (!sub?.detail['fragmentId']) return [];
    return (await listClaimsForFragment(String(sub.detail['fragmentId']))).map((c) => ({ claimId: c.id, claim: c.claim, sourceUrl: c.sourceUrl, sourceTitle: c.sourceTitle, sourcePublisher: c.sourcePublisher, sourceDate: c.sourceDate, evidenceExcerpt: c.evidenceExcerpt, evidenceLocator: c.evidenceLocator, sourced: c.sourced, accepted: c.accepted, rejectionReason: c.rejectionReason ?? null }));
  };
  const rows = (await listNeeds({ projectId, states: ['OPEN'] }))
    .filter((n) => n.opportunityId && ids.has(n.opportunityId) && n.requestKey?.startsWith('question:'))
    .map((n) => ({
      needId: n.id,
      opportunityId: n.opportunityId,
      field: n.requestKey!.slice(n.requestKey!.lastIndexOf(':') + 1),
      ask: n.nextStep,
      settledWhen: n.completionCondition,
      // Parked: Brain started no research for it. The session is then its executor.
      parked: !n.candidateId,
      returned: returned.get(n.id) ?? null,
    }));
  return Promise.all(rows.map(async (one) => ({ ...one, submitted: await submittedClaims(one.needId) })));
}

/** One claim the session submits for a research question, in the research gate's own terms. */
export interface SessionClaimInput {
  claim: string;
  sourceUrl: string;
  sourceTitle: string | null;
  sourcePublisher: string | null;
  /** The date the source itself prints. */
  sourceDate: string | null;
  /** The passage that states it, verbatim, and where on the page it is. */
  evidenceExcerpt: string;
  evidenceLocator: string;
  primarySource: boolean;
  /**
   * How the source measured it and how long it holds (W-11/W-12), as the gate's other door takes them: a condition the
   * source names that would withdraw the figure (`invalidatedBy`, recorded as met by `recordClaimInvalidationMet`), a
   * validity date, the sample. Dropped here before, so no session research could ever be withdrawn when its source was.
   */
  invalidatedBy?: string | null;
  validUntil?: string | null;
  sampleSize?: number | null;
  measurementMethod?: string | null;
}

const RESEARCH_LANE = 'answer';

/**
 * The session as the research executor of one open question, through Brain's own research path:
 * the question gets its idea (as `startDependentWork` gives one), a research packet with one
 * fragment scoped to the opening's buyers, and a running mission; the session's claims are
 * recorded by `recordFragmentClaims` — sourced or not, never accepted, the gate alone decides that.
 * Each claim's source validation comes back at once; acceptance waits for an independent
 * verifier (`verifyResearch`).
 */
export async function answerResearch(input: {
  goalId: string;
  needId: string;
  actor: PlanExecutor;
  method: string;
  claims: SessionClaimInput[];
  /** Searched and found nothing that settles it: recorded as a result; no packet is opened. */
  unanswered?: boolean;
}) {
  const goal = await liveGoal(input.goalId);
  const q = (await openQuestions(input.goalId)).find((one) => one.needId === input.needId);
  if (!q) throw new PlanningRefusal(`no open research question ${input.needId} on this goal's openings`, 'planning:research');
  if (!input.method.trim()) throw new PlanningRefusal('a research result states how it was found', 'planning:research');
  const projectId = (goal.target?.projectId ?? goal.projectId)!;
  if (input.unanswered) {
    const detail = { phase: 'UNANSWERED', needId: q.needId, opportunityId: q.opportunityId, field: q.field, executor: input.actor, method: input.method, orchestrationId: null, fragmentId: null, missionId: null, claims: [] as { claimId: string; sourced: boolean; validationState: string; validationDetail: string | null; accepted: boolean }[], wasParked: q.parked };
    await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.research, summary: `Research without an answer for ${q.field} on ${q.opportunityId}`, detail, actorRef: actorOf(input.actor) });
    // Failure memory, ACCEPTANCE: research that found nothing is an honest open question, never a software defect.
    const { consumedAtAcceptance } = await import('../failureMemory/cycles.ts');
    const failureMemory = await consumedAtAcceptance('PLANNING', { goalId: input.goalId, projectId, needId: q.needId, acceptedClaims: 0, applied: false, unanswered: null, submittedUnanswered: true });
    return { ...detail, failureMemory: failureMemory ? { outcome: failureMemory.outcome, classification: failureMemory.classification ?? null, detail: failureMemory.detail } : null };
  }
  if (input.claims.length === 0) throw new PlanningRefusal('submit at least one claim, or mark the question unanswered', 'planning:research');
  const { getNeed, setNeedCandidate } = await import('../../repos/cashPortfolio.ts');
  const { createCandidate } = await import('../../repos/russellCandidates.ts');
  const { launchMission, linkMission, transitionMission } = await import('../../repos/russellMissions.ts');
  const { createRun } = await import('../../repos/runs.ts');
  const { createFragments, createOrchestration, currentFragments } = await import('../../repos/research.ts');
  const { listLayers } = await import('../../repos/layers.ts');
  const { recordFragmentClaims } = await import('../research/submission.ts');
  // The question names no market of its own: the gate's own marker for that, never a literal it cannot recognise.
  const { ANY_NAMED_MARKET } = await import('../research/approvalEnvelope.ts');
  const need = await getNeed(q.needId);
  const opportunity = await getOpportunity(q.opportunityId!);
  if (!need || !opportunity) throw new PlanningRefusal('the question or its opening is gone', 'planning:research');
  const layer = (await listLayers(projectId))[0];
  if (!layer) throw new PlanningRefusal('the project has no layer to hold research', 'planning:research');
  // The question's idea, exactly as `startDependentWork` gives one (reused when it already has one).
  let candidateId = need.candidateId;
  if (!candidateId) {
    const candidate = await createCandidate({ projectId, visibility: 'SHARED', title: need.blockedAction, statement: need.nextStep });
    await setNeedCandidate(need.id, candidate.id);
    candidateId = candidate.id;
  }
  const attempt = (await events(input.goalId, PLANNING_EVENTS.research)).filter((e) => e.detail['needId'] === q.needId && e.detail['phase'] === 'SUBMITTED').length + 1;
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: need.nextStep } as never);
  const orchestration = await createOrchestration({ projectId, layerId: layer.id, runId: (run as { id: string }).id, title: need.blockedAction.slice(0, 200), assignment: need.nextStep, provider: 'WORKER', autoApprove: false } as never);
  await createFragments([{
    orchestrationId: orchestration.id, projectId, layerId: layer.id, fragmentIndex: 0, fragmentKey: `session-${q.field}`, question: need.nextStep,
    geography: ANY_NAMED_MARKET, population: opportunity.payer ?? `${opportunity.industry ?? 'the opening'} buyers`, timeframe: 'current', definitions: q.field,
    requiredEvidence: [{ id: RESEARCH_LANE, description: need.completionCondition ?? `the ${q.field}`, necessity: 'REQUIRED' }] as never,
    acceptableSourceTypes: ['a published, dated source'], excludedSourceTypes: [], completionCriteria: ['a dated source stating it'], dependsOn: [], minIndependentSources: 1, attempt: 1,
  }]);
  const [fragment] = await currentFragments(orchestration.id);
  const { mission } = await launchMission({ projectId, layerId: layer.id, visibility: 'SHARED', objective: need.nextStep.slice(0, 500), whyNow: `goal ${input.goalId} planning session`, idempotencyKey: `session-research:${q.needId}:${attempt}`, candidateId });
  await linkMission({ missionId: mission.id, orchestrationId: orchestration.id });
  await transitionMission({ missionId: mission.id, from: 'PLANNED', to: 'RUNNING' });
  const stored = await recordFragmentClaims({
    orchestration, fragment: fragment!, passId: null as never, passKey: 'BROAD_SCAN',
    claims: input.claims.map((c) => ({
      claim: c.claim, claimType: 'SOURCED_FACT', primarySource: c.primarySource, searchedRepositories: [], sourceUrl: c.sourceUrl, sourceTitle: c.sourceTitle,
      sourcePublisher: c.sourcePublisher, sourceDate: c.sourceDate, evidenceExcerpt: c.evidenceExcerpt, evidenceLocator: c.evidenceLocator, retrievedAt: new Date().toISOString(),
      confidence: 0.8, evidenceLane: RESEARCH_LANE, opportunitySignal: null, monetizationMethod: null, structuralFinding: null, structuralSubject: null,
      invalidatedBy: c.invalidatedBy ?? null, validUntil: c.validUntil ?? null, sampleSize: c.sampleSize ?? null, measurementMethod: c.measurementMethod ?? null,
    })) as never,
  });
  const claims = stored.map((c) => ({ claimId: c.id, sourced: c.sourced, validationState: c.validationState, validationDetail: c.validationDetail, accepted: c.accepted }));
  // The research carries the governing intent it was produced against, so its acceptance is judged against it (release 03).
  const intentStamp = await (await fidelity()).intentHeaders().then((h) => h.governing).catch(() => null);
  const detail = { phase: 'SUBMITTED', needId: q.needId, opportunityId: q.opportunityId, field: q.field, executor: input.actor, method: input.method, orchestrationId: orchestration.id, fragmentId: fragment!.id, missionId: mission.id, claims, wasParked: q.parked, intent: intentStamp };
  await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.research, summary: `Research submitted for ${q.field} on ${q.opportunityId} by ${input.actor.kind} ${input.actor.id}: ${claims.length} claim(s), awaiting the evidence gate`, detail, actorRef: actorOf(input.actor) });
  // Verification is dealt through the work queue to a worker other than the researcher, like a plan review.
  const verifyItem = await requestVerification(input.goalId, projectId, q.needId, attempt, principalOf(input.actor.id), claims.map((c) => c.claimId), intentStamp);
  return { ...detail, verifyItem };
}

/** The queue's work type for independent verification of session research; one item per submission. */
export const PLAN_VERIFY_WORK = 'PLAN_VERIFY';
/**
 * One verification per submission: the question, the goal whose session submitted it, the attempt, and the governing
 * intent it was handed out under. Keyed by question and attempt alone, a goal's research reused another goal's item —
 * and, after an owner correction, an item handed out under the superseded intent (release 03 probe).
 */
const verifyCorrelation = (needId: string, attempt: number, goalId: string, carries: { digest: string } | null) => `plan-verify:${needId}:${attempt}:${goalId}:${carries?.digest.slice(0, 12) ?? 'unbound'}`;

const VERIFY_INSTRUCTIONS =
        'Independent verification of research submitted for one planning question. Read brain_planning_context with goal_id and need_id ' +
        '(that question and each submitted claim, uncut: text, source URL, excerpt, locator). Open each source yourself; answer brain_planning_verify_research ' +
        'with need_id, one verdict per claim (supportsClaim, and scopeMatch geography/timeframe/population/definitions: MATCH, MISMATCH, ' +
        'UNKNOWN, NOT_APPLICABLE or UNSTATED, each with its basis) and sufficiency; then brain_complete_work. The researcher may not ' +
        'verify its own research: release the item if that is you.';

async function requestVerification(goalId: string, projectId: string, needId: string, attempt: number, researcherPrincipal: string, claimIds: string[], carries: import('../../domain/instructionFidelity.ts').IntentHeader | null): Promise<{ id: string; created: boolean; held?: string }> {
  const { getDb } = await import('../../db/database.ts');
  const correlation = verifyCorrelation(needId, attempt, goalId, carries);
  const existing = await getDb().get<{ id: string }>(`SELECT id FROM work_items WHERE project_id = ? AND work_type = ? AND correlation_id = ?`, [projectId, PLAN_VERIFY_WORK, correlation]);
  if (existing) return { id: existing.id, created: false };
  // Handing research to a verifier is a transition the referee judges first (release 03).
  const held = await refereeHold(goalId, 'dispatch_verification', 'EXECUTION', { kind: 'RESEARCH', ref: `research:${goalId}:${needId}:${attempt}`, carries });
  if (held) return { id: '', created: false, held };
  const { enqueueWork, cancelWork } = await import('../../repos/workQueue.ts');
  /*
   * A newer submission replaces the older ones' claims, so their verification is moot: a verdict on them is refused
   * (verifyResearch) and the item would only be claimed and released again (production, 2026-11-28: four verify items
   * for one question queued, each leased and released three times). They are cancelled with the reason.
   */
  const open = await getDb().all<{ id: string; payload: string }>(`SELECT id, payload FROM work_items WHERE project_id = ? AND work_type = ? AND state IN ('QUEUED', 'LEASED')`, [projectId, PLAN_VERIFY_WORK]);
  for (const row of open) {
    const p = (typeof row.payload === 'string' ? JSON.parse(row.payload || '{}') : (row.payload ?? {})) as { goalId?: string; needId?: string; attempt?: number };
    if (p.goalId === goalId && p.needId === needId && (p.attempt ?? 0) < attempt) await cancelWork(row.id, `superseded by research attempt ${attempt} for ${needId}`);
  }
  const ownerIntent = await (await fidelity()).governing().catch(() => null);
  const instructions = VERIFY_INSTRUCTIONS + (ownerIntent ? reviewIntentSection(ownerIntent) : '');
  const binId = await reviewBin({ goalId, projectId, title: `Verify research ${needId} (attempt ${attempt})`, instructions, independentOf: researcherPrincipal });
  const item = await enqueueWork({
    projectId,
    binId,
    workType: PLAN_VERIFY_WORK,
    payload: {
      goalId, needId, attempt, researcherPrincipal, claimIds,
      instructions,
      ownerIntent: ownerIntent ? { intentId: ownerIntent.intentId, version: ownerIntent.version, digest: ownerIntent.digest, verbatim: ownerIntent.verbatim } : null,
    },
    requiredScopes: ['project:read', 'queue:complete'],
    correlationId: correlation,
    createdByType: 'SYSTEM',
    createdById: 'session-planning',
  });
  return { id: item.id, created: true };
}

/** Whether `principalId` holds a live lease on a verification item for `needId` and is not its researcher. */
export async function leasedVerificationFor(principalId: string, needId: string, now: string = new Date().toISOString()): Promise<boolean> {
  const { getDb } = await import('../../db/database.ts');
  const rows = await getDb().all<{ payload: string }>(
    `SELECT payload FROM work_items WHERE work_type = ? AND correlation_id LIKE ? AND state = 'LEASED' AND worker_id = ? AND lease_expires_at > ?`,
    [PLAN_VERIFY_WORK, `plan-verify:${needId}:%`, principalId, now],
  );
  return rows.some((row) => ((typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as { researcherPrincipal?: string }).researcherPrincipal !== principalId);
}

/*
 * Once a submission is judged, every other open verification item for that question is moot: `verifyResearch` refuses
 * it ("already judged") and `brain_complete_work` refuses its holder (no verification by it is recorded), so it could
 * only be leased and released for ever — each release refunding its attempt. It is cancelled with the reason instead.
 * The verifier's own leased item is left for it to complete.
 */
async function closeMootVerifications(goalId: string, needId: string, verifierPrincipal: string): Promise<string[]> {
  const { getDb } = await import('../../db/database.ts');
  const { cancelWork } = await import('../../repos/workQueue.ts');
  const open = await getDb().all<{ id: string; state: string; worker_id: string | null; payload: unknown }>(
    `SELECT id, state, worker_id, payload FROM work_items WHERE work_type = ? AND correlation_id LIKE ? AND state IN ('QUEUED', 'LEASED')`,
    [PLAN_VERIFY_WORK, `plan-verify:${needId}:%`],
  );
  const cancelled: string[] = [];
  for (const row of open) {
    const p = (typeof row.payload === 'string' ? JSON.parse(row.payload || '{}') : (row.payload ?? {})) as { goalId?: string };
    if (p.goalId !== goalId || (row.state === 'LEASED' && row.worker_id === verifierPrincipal)) continue;
    if ((await cancelWork(row.id, `moot: the research for ${needId} was already judged by ${verifierPrincipal}`)).ok) cancelled.push(row.id);
  }
  return cancelled;
}

/*
 * The "already judged" refusal `verifyResearch` gives, asked of every unleased verification item of the goal on each
 * planning pass — not only after a verdict lands. A
 * question can be settled without its verification item (another verdict, the gate, a resubmission), and the item then
 * can only be leased and released: production, 2026-12-01, six PLAN_VERIFY items spent three fresh bins each on
 * verifiers who all answered "the research is already judged; verify is refused". They are cancelled with that reason.
 */
export async function closeJudgedVerifications(goalId: string, projectId: string): Promise<string[]> {
  const { getDb } = await import('../../db/database.ts');
  const { cancelWork } = await import('../../repos/workQueue.ts');
  const rows = await getDb().all<{ id: string; payload: unknown; created_at: string }>(
    `SELECT id, payload, created_at FROM work_items WHERE project_id = ? AND work_type = ? AND state = 'QUEUED'`,
    [projectId, PLAN_VERIFY_WORK],
  );
  const cancelled: string[] = [];
  for (const row of rows) {
    const p = (typeof row.payload === 'string' ? JSON.parse(row.payload || '{}') : (row.payload ?? {})) as Record<string, unknown>;
    if (p['goalId'] !== goalId) continue;
    const needId = String(p['needId'] ?? '');
    // `verifyResearch` reads only the question's latest submission, so an item whose claims belong to an earlier one
    // can never be completed by them (production, 2026-12-01: four items stayed queued after #1446, each holding an
    // earlier submission's claims while the latest was already judged — the attempt numbers that should have replaced
    // them are counted inside a 500-event window). The latest submission is read here without that window.
    const latest = await getDb().get<{ detail: string }>(
      `SELECT detail FROM workstream_events WHERE workstream_id = ? AND kind = ? AND detail LIKE ? AND detail LIKE ? ORDER BY created_at DESC, id DESC LIMIT 1`,
      [goalId, PLANNING_EVENTS.research, `%"needId":"${needId}"%`, '%"phase":"SUBMITTED"%'],
    );
    const latestFragment = latest ? String((typeof latest.detail === 'string' ? JSON.parse(latest.detail) : latest.detail)['fragmentId'] ?? '') : '';
    if (latestFragment) {
      const status = (await getDb().get<{ status: string }>(`SELECT status FROM research_fragments WHERE id = ?`, [latestFragment]))?.status;
      if (status === 'ACCEPTED' || status === 'BLOCKED') {
        if ((await cancelWork(row.id, `moot: ${needId} cannot be verified — its latest research was already judged (${status})`)).ok) cancelled.push(row.id);
        continue;
      }
    }
    // The item's own claims name the fragment it verifies — read from the rows, never from a bounded event window, so
    // an item is cancelled only on a positive finding that its research was judged, never on a submission not seen.
    const claimIds = Array.isArray(p['claimIds']) ? (p['claimIds'] as unknown[]).map(String) : [];
    if (!claimIds.length) continue;
    const fragments = await getDb().all<{ status: string }>(
      `SELECT DISTINCT f.status FROM research_claims c JOIN research_fragments f ON f.id = c.fragment_id WHERE c.id IN (${claimIds.map(() => '?').join(', ')})`,
      claimIds,
    );
    if (!fragments.length || !fragments.every((f) => f.status === 'ACCEPTED' || f.status === 'BLOCKED')) continue;
    const why = `its research was already judged (${[...new Set(fragments.map((f) => f.status))].join(', ')})`;
    if ((await cancelWork(row.id, `moot: ${needId} cannot be verified — ${why}`)).ok) cancelled.push(row.id);
  }
  return cancelled;
}

/** Whether a verification of `needId` by `principalId` is recorded: what completing its verification item requires. */
export async function verificationRecordedBy(goalId: string, needId: string, principalId: string): Promise<boolean> {
  return (await events(goalId, PLANNING_EVENTS.research)).some((e) => e.detail['phase'] === 'VERIFIED' && e.detail['needId'] === needId && principalOf(String((e.detail['verifier'] as PlanExecutor | undefined)?.id ?? '')) === principalId);
}

/**
 * An independent verifier's reading of submitted research, through Brain's evidence gate
 * (`gateFragment`: the support and scope answers only a reader of the source can give, then the
 * gate's own conditions). The verifier must be a different executor from the researcher. The
 * mission finishes; `applyResearchAnswers` carries any accepted claim onto the card as EVIDENCE
 * and settles the question; Brain's planner reruns, so the verdict, each claim's acceptance or
 * rejection reason, and what changed in the planning input all go back to the session.
 */
export async function verifyResearch(input: {
  goalId: string;
  needId: string;
  verifier: PlanExecutor;
  verdicts: { claimId: string; supportsClaim: boolean; scopeMatch: { geography: string; timeframe: string; population: string; definitions: string }; scopeBasis?: Record<string, string>; note: string }[];
  sufficiency: 'SUFFICIENT' | 'INSUFFICIENT';
}) {
  await liveGoal(input.goalId);
  const submitted = (await events(input.goalId, PLANNING_EVENTS.research)).filter((e) => e.detail['needId'] === input.needId && e.detail['phase'] === 'SUBMITTED').pop();
  if (!submitted) throw new PlanningRefusal(`no submitted research for ${input.needId}`, 'planning:research');
  const researcher = submitted.detail['executor'] as PlanExecutor;
  if (sameExecutor(researcher, input.verifier)) throw new PlanningRefusal('the researcher cannot verify its own research; an independent verifier must', 'planning:research');
  const { getFragment, listClaimsForFragment } = await import('../../repos/research.ts');
  const { gateFragment } = await import('../research/submission.ts');
  const { transitionMission } = await import('../../repos/russellMissions.ts');
  const { applyResearchAnswers } = await import('../cash/answers.ts');
  const fragment = await getFragment(String(submitted.detail['fragmentId']));
  if (!fragment) throw new PlanningRefusal('the research fragment is gone', 'planning:research');
  if (fragment.status === 'ACCEPTED' || fragment.status === 'BLOCKED') throw new PlanningRefusal('this research was already judged; submit new research to try again', 'planning:research');
  /*
   * A verdict is a reading of one claim of the CURRENT submission (run 13, fleet-2): a verdict keyed `claim_id`, or
   * keyed to the claims of a submission since replaced, was taken as judging nothing, and the gate blocked the research
   * on it. Every current claim needs exactly one verdict, and no verdict may name another claim.
   */
  const current = ((submitted.detail['claims'] as { claimId: string }[] | undefined) ?? []).map((c) => c.claimId);
  const named = input.verdicts.map((v) => (v as { claimId?: unknown }).claimId);
  const stray = named.filter((id) => typeof id !== 'string' || !current.includes(id));
  const unread = current.filter((id) => !named.includes(id));
  if (current.length && (stray.length || unread.length)) {
    throw new PlanningRefusal(
      `each verdict names one claim of the current submission by claimId (${current.join(', ')})` +
        `${stray.length ? `; not among them: ${stray.map((x) => (typeof x === 'string' ? x : 'a verdict with no claimId')).join(', ')}` : ''}` +
        `${unread.length ? `; without a verdict: ${unread.join(', ')}` : ''} — nothing was recorded`,
      'planning:research',
    );
  }
  const opportunityId = String(submitted.detail['opportunityId']);
  const field = String(submitted.detail['field']);
  // Evidence acceptance is a transition the referee judges before the gate runs (release 03): research produced against
  // a superseded or absent intent is not accepted onto a card; it is researched again under the governing one.
  const attemptNo = (await events(input.goalId, PLANNING_EVENTS.research)).filter((e) => e.detail['needId'] === input.needId && e.detail['phase'] === 'SUBMITTED').length;
  const acceptanceHeld = await refereeHold(input.goalId, 'accept_research', 'REVIEW', { kind: 'RESEARCH', ref: `research:${input.goalId}:${input.needId}:${attemptNo}`, carries: (submitted.detail['intent'] as import('../../domain/instructionFidelity.ts').IntentHeader | null | undefined) ?? null });
  if (acceptanceHeld) throw new PlanningRefusal(`${acceptanceHeld}; nothing was accepted — submit the research again under the governing intent`, 'planning:research');
  const before = await brainOpening(input.goalId, opportunityId);
  const factBefore = (await cardFactsFor(opportunityId)).find((f) => f.field === field) ?? null;
  const gate = await gateFragment({
    fragment,
    verifications: input.verdicts.map((v) => ({ claimId: v.claimId, supportsClaim: v.supportsClaim, scopeMatch: v.scopeMatch as never, scopeBasis: (v.scopeBasis ?? {}) as never, note: v.note })),
    sufficiency: input.sufficiency,
    missingLanes: [],
    unresolvedGaps: [],
    cycle: 'PLANNING',
  });
  await transitionMission({ missionId: String(submitted.detail['missionId']), from: 'RUNNING', to: 'DONE', terminalReason: null, waitingOn: null });
  const goal = await liveGoal(input.goalId);
  const applied = await applyResearchAnswers((goal.target?.projectId ?? goal.projectId)!, 'PLANNING');
  // What was applied changes the evidence the rerun below reads: its knowledge memo is dropped once, here, never per
  // write (rehearsal, 2026-11-30: a verified close rate stayed "not established" on the rerun this triggers).
  if (applied.applied.length > 0) (await import('../quant/knowledge.ts')).forgetKnowledge((goal.target?.projectId ?? goal.projectId)!);
  // …and a planner read that began before this point is not joined by the rerun below, or by any later read.
  if (applied.applied.length > 0) noteEvidenceApplied(input.goalId);
  const answered = applied.applied.find((a) => a.needId === input.needId) ?? null;
  const unanswered = applied.unanswered.find((a) => a.needId === input.needId) ?? null;
  const claims = (await listClaimsForFragment(fragment.id)).map((c) => ({ claimId: c.id, accepted: c.accepted, rejectionReason: c.rejectionReason ?? null }));
  // Failure memory, ACCEPTANCE: accepted evidence reached the card, or why not is stated; neither is a broken handoff.
  const { consumedAtAcceptance } = await import('../failureMemory/cycles.ts');
  const consumption = await consumedAtAcceptance('PLANNING', { goalId: input.goalId, projectId: (goal.target?.projectId ?? goal.projectId) ?? null, needId: input.needId, acceptedClaims: claims.filter((c) => c.accepted).length, applied: !!answered, unanswered: unanswered ? { state: unanswered.state, detail: unanswered.detail } : null });
  const factAfter = (await cardFactsFor(opportunityId)).find((f) => f.field === field) ?? null;
  // The affected planning reruns on what the gate decided.
  const rerun = await runBrain({ goalId: input.goalId, actor: input.verifier });
  const after = rerun.openings.find((o) => o.opportunityId === opportunityId) ?? null;
  const detail = {
    phase: 'VERIFIED', needId: input.needId, opportunityId, field, verifier: input.verifier, researcher,
    fragmentStatus: gate.integrity === 'PASS' && gate.sufficiency === 'SUFFICIENT' ? 'ACCEPTED' : 'BLOCKED', gateReasons: gate.reasons, claims,
    answered: answered ? { claimId: answered.claimId } : null, unanswered: unanswered ? { state: unanswered.state, detail: unanswered.detail } : null,
    input: { field, before: factBefore ? { value: factBefore.value, kind: factBefore.kind } : null, after: factAfter ? { value: factAfter.value, kind: factAfter.kind } : null },
    missing: { before: before?.missing ?? null, after: after?.missing ?? null },
    rerun: { completed: rerun.completed, verdict: rerun.verdict, at: rerun.at },
    failureMemory: consumption ? { checkId: consumption.checkId, outcome: consumption.outcome, classification: consumption.classification ?? null, detail: consumption.detail } : null,
  };
  await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.research, summary: `Research for ${field} on ${opportunityId} ${answered ? 'ACCEPTED by the evidence gate' : 'not accepted'}; planner rerun`, detail, actorRef: actorOf(input.verifier) });
  await closeMootVerifications(input.goalId, input.needId, principalOf(input.verifier.id));
  // New evidence resumes whatever waited on it.
  await continuePlanning(input.goalId).catch(() => null);
  return detail;
}

async function brainOpening(goalId: string, opportunityId: string) {
  const run = await latestBrainSummary(goalId);
  return run?.openings?.find((o) => o.opportunityId === opportunityId) ?? null;
}

// ------------------------------------------------------------------------------------ revisions

/**
 * Why a plan stamped with `published` no longer rests on the governing owner intent `now`, or null when it does (or the
 * governing intent cannot be read). A plan with no stamp was produced before the referee and is not certified current.
 */
export function intentDrift(published: { intentId: string; version: number; digest: string } | null, now: { intentId: string; version: number; digest: string } | null): string | null {
  if (!now) return null;
  if (!published) return `the published plan carries no governing-intent stamp; it was produced before ${now.intentId} v${now.version} governed planning`;
  if (published.intentId !== now.intentId || published.digest !== now.digest) return `the governing owner intent changed since publication (${published.intentId} v${published.version} → ${now.intentId} v${now.version})`;
  return null;
}

/** The published revision's intent is negative permission only. Unknown,
 * missing or superseded governing intent cannot authorize a new action. */
function admissionIntentIdentity(published: import('../../domain/instructionFidelity.ts').IntentHeader | null, now: import('../../domain/instructionFidelity.ts').IntentHeader | null): string | null {
  if (!published || !now || !now.intentId || !now.digest || intentDrift(published, now)) return null;
  return JSON.stringify([now.intentId, now.digest]);
}

/** Fresh read for the provisional-spend fence, outside planning continuation. */
export async function publishedPlanIntentIdentity(goalId: string, revisionId: string): Promise<string> {
  const now = await (await fidelity()).intentHeaders().then(h => h.governing);
  const published = await revisionIntentStamp(goalId, revisionId);
  const identity = admissionIntentIdentity(published, now);
  if (identity === null) throw new Error('unreadable or superseded governing plan intent');
  return identity;
}

/** The intent header a revision was stamped with when it was submitted (null: produced before the referee, or unbound). */
export async function revisionIntentStamp(goalId: string, revisionId: string): Promise<import('../../domain/instructionFidelity.ts').IntentHeader | null> {
  const e = (await events(goalId, PLANNING_EVENTS.revision)).find((x) => (x.detail['revision'] as PlanRevision).revisionId === revisionId);
  return (e?.detail['intent'] as import('../../domain/instructionFidelity.ts').IntentHeader | undefined) ?? null;
}

export async function revisions(goalId: string): Promise<PlanRevision[]> {
  return (await events(goalId, PLANNING_EVENTS.revision)).map((e) => e.detail['revision'] as PlanRevision);
}

/** Whether a payload carries every section a revision needs; a missing one marks the submission truncated. */
export function incompleteSections(r: Partial<PlanRevisionInput>): string[] {
  const need: (keyof PlanRevisionInput)[] = ['goalId', 'contractDigest', 'stance', 'strategy', 'alternatives', 'steps', 'cash', 'quantities', 'sources', 'answers'];
  return need.filter((k) => r[k] === undefined || r[k] === null);
}

/**
 * Where a payload's sections have the wrong shape, each with its path. A malformed section is refused here, by name,
 * rather than crashing a check downstream (production, 2026-11-28, the owner's app journey: a NO_PLAN revision sent a
 * strategy with no `opportunityIds`, and every submit failed with "ids is not iterable").
 */
/** The weighed openings whose card states their revenue as hourly pay for labour (`wageWording`). */
async function wagePricedOf(ids: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of ids) {
    const facts = await cardFactsFor(id).catch(() => []);
    const revenue = facts.filter((f) => ['price', 'revenueRange', 'offer', 'captureMechanism'].includes(f.field)).map((f) => f.value).join(' ');
    if (wageWording(revenue)) out.push(id);
  }
  return out;
}

/**
 * The source URLs whose claims Brain's evidence gate rejected on this goal's research and accepted on none, with the
 * gate's reason, so a revision cannot mark a quantity EVIDENCED on them (`REJECTED_EVIDENCE_USED`).
 */
async function rejectedSourcesOf(goalId: string): Promise<Record<string, string>> {
  const { listClaimsForFragment } = await import('../../repos/research.ts');
  const verified = (await events(goalId, PLANNING_EVENTS.research)).filter((e) => e.detail['phase'] === 'VERIFIED');
  const fragments = [...new Set((await events(goalId, PLANNING_EVENTS.research)).filter((e) => e.detail['phase'] === 'SUBMITTED' && verified.some((v) => v.detail['needId'] === e.detail['needId'])).map((e) => String(e.detail['fragmentId'])))];
  const rejected: Record<string, string> = {};
  const accepted = new Set<string>();
  for (const id of fragments) {
    for (const c of await listClaimsForFragment(id).catch(() => [])) {
      if (!c.sourceUrl) continue;
      if (c.accepted) accepted.add(c.sourceUrl);
      else if (c.rejectionReason) rejected[c.sourceUrl] = c.rejectionReason;
    }
  }
  for (const u of accepted) delete rejected[u];
  return rejected;
}

export function shapeProblems(r: Partial<PlanRevisionInput>): string[] {
  const out: string[] = [];
  const arr = (v: unknown) => Array.isArray(v);
  const strings = (v: unknown) => arr(v) && (v as unknown[]).every((x) => typeof x === 'string');
  if (r.strategy !== undefined && r.strategy !== null) {
    if (typeof r.strategy !== 'object') out.push('strategy must be an object {title, opportunityIds, why}');
    else if (!strings((r.strategy as { opportunityIds?: unknown }).opportunityIds)) out.push('strategy.opportunityIds must be an array of opening ids (empty for a no-plan result)');
  }
  for (const k of ['alternatives', 'steps', 'cash', 'quantities', 'sources', 'answers', 'chain', 'excluded', 'members', 'resolves', 'constraints', 'disagreements'] as const) {
    const v = (r as Record<string, unknown>)[k];
    if (v !== undefined && v !== null && !arr(v)) out.push(`${k} must be an array`);
  }
  (r.chain ?? []).forEach((c, i) => { if (!c || typeof c.opportunityId !== 'string' || !strings(c.missing)) out.push(`chain[${i}] must be {opportunityId, missing: [links]}`); });
  (r.excluded ?? []).forEach((x, i) => { if (!x || typeof x.opportunityId !== 'string') out.push(`excluded[${i}] must be {opportunityId, why}`); });
  if (r.resolves !== undefined && r.resolves !== null && !strings(r.resolves)) out.push('resolves must be an array of chain links');
  if (r.validation && typeof r.validation === 'object' && r.validation.decides !== undefined && !strings(r.validation.decides)) out.push('validation.decides must be an array of chain links');
  // Then every nested field the checks read, against the schema the tool states (production, 2026-11-28, Cash Mode 1:
  // req_pV0ETX4AxVMv and req_Cq3hdNIVYhto sent a validation with no proof, and the check threw reading it).
  if (out.length === 0) out.push(...schemaProblems(r, REVISION_SCHEMA as unknown as Schema, '', true));
  return out;
}

interface Schema { type?: string | readonly string[]; enum?: readonly unknown[]; required?: readonly string[]; properties?: Record<string, Schema>; items?: Schema }

/** A value against the revision schema's types, enums, required fields and items; the top level's absent fields are INCOMPLETE_OUTPUT, not malformed. */
function schemaProblems(v: unknown, schema: Schema, path: string, top = false, required = false): string[] {
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type as string];
  const kind = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
  const at = path || 'the revision';
  // Structure always (an object or a list the checks walk), a primitive's type only where the checks read it
  // (a required field); an unfamiliar enum value is the checks' business, never a crash.
  const structural = types.includes('object') || types.includes('array');
  if (types.length && !types.includes(kind) && (structural || required)) return [`${at} must be ${types.join(' or ')}`];
  const out: string[] = [];
  if (kind === 'object' && v !== null) {
    const o = v as Record<string, unknown>;
    const req = new Set(top ? [] : (schema.required ?? []));
    for (const k of req) if (o[k] === undefined) out.push(`${path ? `${path}.` : ''}${k} is required`);
    for (const [k, sub] of Object.entries(schema.properties ?? {})) if (o[k] !== undefined) out.push(...schemaProblems(o[k], sub, path ? `${path}.${k}` : k, false, req.has(k)));
  }
  if (kind === 'array' && schema.items) (v as unknown[]).forEach((x, i) => out.push(...schemaProblems(x, schema.items!, `${path}[${i}]`, false, true)));
  return out;
}

/**
 * Submit a revision: it is digested, checked against the current contract and Brain's latest
 * planner run (run now when none followed the last contribution), recorded, and its concrete
 * problems returned for the next revision.
 */
export async function submitRevision(input: { revision: Partial<PlanRevisionInput>; actor: PlanExecutor; today?: string; budgetMs?: number }) {
  const began = Date.now();
  const goalId = String(input.revision.goalId ?? '');
  await liveGoal(goalId);
  const contract = await currentContract(goalId);
  if (!contract) throw new PlanningRefusal('establish the goal contract first', 'planning:contract');
  const malformed = shapeProblems(input.revision);
  if (malformed.length) throw new PlanningRefusal(`the revision is malformed: ${malformed.join('; ')}`, 'planning:revision');
  const missing = incompleteSections(input.revision);
  const r: PlanRevisionInput = {
    goalId,
    contractDigest: String(input.revision.contractDigest ?? ''),
    parentRevisionId: input.revision.parentRevisionId ?? null,
    stance: (input.revision.stance ?? 'NO_PLAN') as PlanRevisionInput['stance'],
    strategy: input.revision.strategy ?? { title: '', opportunityIds: [], why: '' },
    alternatives: input.revision.alternatives ?? [],
    steps: input.revision.steps ?? [],
    cash: input.revision.cash ?? [],
    proofDay: input.revision.proofDay ?? null,
    quantities: input.revision.quantities ?? [],
    sources: input.revision.sources ?? [],
    ...(input.revision.execution ? { execution: input.revision.execution } : {}),
    validation: input.revision.validation ?? null,
    noPlan: input.revision.noPlan ?? null,
    // What the owner is asked to grant travels with the revision, so its check runs and a continuation can wait on it.
    ...(input.revision.ownerAction ? { ownerAction: input.revision.ownerAction } : {}),
    reach: input.revision.reach ?? null,
    answers: input.revision.answers ?? [],
    // The structured judgement a grader reads: carried exactly as sent, absent when not sent.
    ...(input.revision.chain ? { chain: input.revision.chain } : {}),
    ...(input.revision.excluded ? { excluded: input.revision.excluded } : {}),
    ...(input.revision.members ? { members: input.revision.members } : {}),
    ...(input.revision.resolves ? { resolves: input.revision.resolves } : {}),
    ...(input.revision.constraints ? { constraints: input.revision.constraints } : {}),
    ...(input.revision.disagreements ? { disagreements: input.revision.disagreements } : {}),
    ...(missing.length || input.revision.truncated ? { truncated: true } : {}),
  };
  const lastContribution = (await events(goalId, PLANNING_EVENTS.contribution)).pop();
  let brainRun = (await latestBrainSummary(goalId)) ?? null;
  if (!brainRun || (lastContribution && brainRun.at < lastContribution.createdAt)) {
    const fresh = await runBrain({ goalId, actor: input.actor });
    if (fresh.running) throw new PlanningRefusal(`${fresh.error}; then submit this revision again (nothing was recorded)`, 'planning:revision');
    brainRun = fresh;
  }
  // An author may select an engine result without retyping its number. Only an explicit
  // ESTIMATE reference opts in; supplied figures are checked, never silently corrected.
  const calculated = brainRun.inferred ?? [];
  r.quantities = r.quantities.map((q) => {
    if (q.status !== 'ESTIMATE' || !q.inference || q.value !== null) return q;
    const inferred = calculated.find((x) => x.opportunityId === q.inference!.opportunityId && x.field === q.inference!.field);
    return inferred?.justified ? { ...q, value: inferred.p50, unit: q.unit || inferred.unit || '' } : q;
  });
  const admitted = await admittedIds(goalId);
  const weighed = weighedBy(r);
  // The basis is what the plan rests on: the openings it weighs. An excluded opening is set aside on the author's stated
  // reasons, which the independent reviewer judged; research that keeps refining its card while the review runs does
  // not change the plan, and fingerprinting it made publication race every background research pass (production,
  // 2026-11-30: rev_801c2339b209_f5ba9a and rev_d97b0b3bc88d_9ef4e2 each held an independent PASS and were refused
  // because excluded openings cop_257f…, cop_eb44…, cop_0aa7…, cop_6c67… and cop_7a94… gained research facts).
  const basis = await planBasis(goalId, weighed);
  if (r.execution?.legs.length) {
    const goal = await liveGoal(goalId);
    const { revisionEvidenceFingerprint } = await import('./revisionModel.ts');
    basis.quantProjectId = (goal.target?.projectId ?? goal.projectId)!;
    basis.quantEvidence = await revisionEvidenceFingerprint(basis.quantProjectId);
  }
  const fulfilment = await fulfilmentOf(r.strategy.opportunityIds);
  r.steps = await withExecutors(r.steps, r.strategy.opportunityIds, fulfilment, r.execution);
  const links = Object.fromEntries((brainRun.openings ?? []).filter((o) => o.links?.length).map((o) => [o.opportunityId, o.links]));
  const facts = await cardFactsOf(weighed);
  const reviewConditions = r.parentRevisionId ? await conditionsOn(goalId, r.parentRevisionId) : [];
  const owner = await ownerExclusionsOf(contract.terms.exclusions, r);
  // A readiness read that fails holds every selected opening at EXPLORATORY (fail-closed), never "no readiness to check".
  const readiness = await readinessFacts(r.strategy.opportunityIds).catch(() => Object.fromEntries(r.strategy.opportunityIds.map((id) => [id, UNREADABLE_READINESS()])));
  const brain: BrainFacts = { ...owner, readiness, research: await researchedNeeds(goalId), inferred: brainRun.inferred ?? [], admittedOpportunityIds: admitted, integrity: integrityFor(brainRun, r.strategy.opportunityIds), completed: brainRun.completed, error: brainRun.error, fulfilment, hoursCeiling: (await storedTerms(goalId)).hoursCeiling, links, facts, reviewConditions, excluded: Object.fromEntries((brainRun.excluded ?? []).map((x) => [x.opportunityId, x.reason])), discovered: await discoveredIds(goalId, weighed), rejectedSources: await rejectedSourcesOf(goalId), wagePriced: await wagePricedOf(weighed), accountFor: await accountForIds(goalId) };
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const problems: CheckProblem[] = [
    ...missing.map((k) => checkProblem('INCOMPLETE_OUTPUT', `the submission has no "${k}"`, k)),
    ...checkRevision(contract, r, brain, today),
  ];
  const digest = revisionDigest(r);
  const revision: PlanRevision = { ...r, revisionId: `rev_${digest.slice(0, 12)}_${randomBytes(3).toString('hex')}`, digest, author: input.actor, createdAt: new Date().toISOString() };
  // Instruction fidelity (release 02): every revision carries the governing intent it was produced against.
  const intentStamp = await (await fidelity()).intentHeaders().then((h) => h.governing).catch(() => null);
  // Release 05: the gate's verdict controls the revision, not only its display. A refusal, or a governing intent that
  // cannot be read, is a check problem: the revision is kept (the author's work is not lost) but it is never sent to
  // review, its reason is on the record, and the author's next step is the named correction, not a retry.
  const instruction = await revisionInstructionHold(goalId, revision, contract, problems.length, input.actor, intentStamp);
  if (instruction.problem) problems.push(instruction.problem);
  await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_EVENTS.revision, summary: `Revision ${revision.revisionId} (${r.stance})`, detail: { revision, intent: intentStamp, contractVersion: contract.version }, actorRef: actorOf(input.actor) });
  const trace = cashTrace(r, contract.terms);
  const pending: BrainRunSummary = { ...brainRun, goalFinancial: brainRun.financial, financial: { status: 'EVALUATION_PENDING', required: brainRun.financial?.required ?? null, probability: null, acceptedIds: null } };
  await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_EVENTS.check, summary: `Revision ${revision.revisionId} saved; forecast pending`, detail: { revisionId: revision.revisionId, digest, contractDigest: contract.digest, problems, trace, brain: pending, basis }, actorRef: 'brain:session-planning' });
  const done = completeRevisionCheck({ revision, contract, problems, trace, brainRun, basis });
  const budget = Math.max(0, Math.min(input.budgetMs ?? BRAIN_CALL_BUDGET_MS, BRAIN_CALL_BUDGET_MS) - (Date.now() - began));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([done, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), budget); })]);
    // Instruction fidelity: the gate's reading of this revision (who built it, its structural defects), judged once
    // before the revision was recorded. A REFUSE there is already a check problem that holds review (release 05).
    const intent = instruction.intent;
    return result ? { revision, trace, ...result, running: false, intent } : { revision, problems, trace, brain: pending, reviewItem: null, running: true, intent };
  } finally { if (timer) clearTimeout(timer); }
}


/**
 * The instruction gate at revision submission (release 05). Returns the check problem that holds the revision from
 * review, or null when the gate allowed it. Every hold is a PLANNING_HELD event; an unreadable intent is also routed to
 * the shared failure memory (the gate itself records a REFUSE there as PREVENTED).
 */
async function revisionInstructionHold(goalId: string, revision: PlanRevision, contract: GoalContract, checkProblems: number, actor: PlanExecutor, stamp: unknown) {
  let problem: CheckProblem | null = null;
  let intent: Record<string, unknown> | null = null;
  if (!stamp) {
    problem = checkProblem('INSTRUCTION_UNREADABLE', 'the governing planning objective could not be read, so this revision cannot be shown to follow it; it is kept and will not be reviewed until the objective is readable — submit it again then');
  } else {
    try {
      const { readingOfRevision, constraintsOf } = await import('../intent/planning.ts');
      const plan = readingOfRevision(revision, contract, { checkProblems, reviewPassed: false });
      const d = await (await fidelity()).intentGate({ cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', operation: 'submit_revision', goalId, workRef: revision.revisionId }, { kind: 'DISPATCH', subject: 'PLAN_CONSTRUCTION', plan, constraints: constraintsOf(contract), evidence: [], producer: `submitRevision (${actor.kind} ${actor.id})` });
      intent = { ...d.intent, verdict: d.verdict, producer: plan.producer, violations: d.violations, structural: d.structural };
      if (d.verdict === 'REFUSE') {
        problem = checkProblem('INSTRUCTION_REFUSED', `the instruction gate refused this revision: ${d.violations.map((v) => `${v.code} — ${v.detail}`).join('; ').slice(0, 700)}. Revise what it names; the revision is kept and is not reviewed.`);
      }
    } catch (error) {
      problem = checkProblem('INSTRUCTION_UNREADABLE', `the instruction gate could not judge this revision (${String((error as Error)?.message ?? error).slice(0, 200)}); it is kept and will not be reviewed until the gate can judge it`);
    }
  }
  if (!problem) return { problem, intent };
  await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_EVENTS.held, summary: `Held submit_revision ${revision.revisionId}: ${problem.code}`, detail: { operation: 'submit_revision', subject: { kind: 'PLAN_REVISION', ref: revision.revisionId }, reason: problem.detail, code: problem.code }, actorRef: 'BRAIN' }).catch(() => null);
  if (problem.code === 'INSTRUCTION_UNREADABLE') {
    const { reportFailure } = await import('../failureMemory/guard.ts');
    await reportFailure({ cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', goalId, operation: 'submit_revision', message: problem.detail, resource: 'instruction-referee', workRef: revision.revisionId } as never, { mechanismId: 'M-INSTRUCTION-DRIFT' }).catch(() => null);
  }
  return { problem, intent };
}

/** Work is already saved before this runs; a tool timeout never loses the revision. */
const activeRevisionForecasts = new Map<string, Promise<{ problems: CheckProblem[]; brain: BrainRunSummary; reviewItem: { id: string; created: boolean } | null; reviewHeld?: string }>>();
function completeRevisionCheck(input: { revision: PlanRevision; contract: GoalContract; problems: CheckProblem[]; trace: CashTrace; brainRun: BrainRunSummary; basis: PlanBasis }) {
  const key = input.revision.revisionId;
  const held = activeRevisionForecasts.get(key);
  if (held) return held;
  const run = (async () => {
    const { revision, contract, trace, basis } = input;
    const { revisionId: _id, digest, author: _author, createdAt: _created, ...r } = revision;
    const problems = [...input.problems];
    let brainRun = input.brainRun.financial?.status === 'EVALUATION_PENDING' ? { ...input.brainRun, financial: input.brainRun.goalFinancial ?? null } : input.brainRun;
    const { forecastRevision, requiredProbabilityFor } = await import('../goals/plan.ts');
    try {
      const evaluated = await forecastRevision({ goalId: r.goalId, revision: { ...r, digest }, contract, considered: (brainRun.openings ?? []).map((o) => ({ opportunityId: o.opportunityId, missing: o.missing })) });
      brainRun = { ...brainRun, goalFinancial: brainRun.goalFinancial ?? brainRun.financial, financial: evaluated.financial, ...(evaluated.execution ? { revisionEvaluation: evaluated.execution, committee: evaluated.execution.committee ?? brainRun.committee } : {}) };
    } catch (error) {
      const gap = error instanceof Error ? error.message : String(error);
      // A failed evaluation is the software's state: it qualifies nothing and says nothing about the business.
      const grounds = [grounded('SOFTWARE_LIMITATION', `the whole-plan evaluation failed: ${gap}`)];
      const financial: FinancialAcceptance = { status: 'EVALUATION_FAILED', required: await requiredProbabilityFor(r.goalId, contract).catch(() => null), probability: null, acceptedIds: null, revisionForecast: null, gaps: grounds.map((g) => g.detail), grounds };
      brainRun = { ...brainRun, financial, revisionEvaluation: { financial, gaps: grounds.map((g) => g.detail), grounds, modelIdentity: 'failed', legs: [] } };
    }
    // The quantitative evidence is part of the basis only when it produced this revision's exact-plan forecast; a check
    // with no forecast (a conditional test, CANDIDATE_ONLY) rests on no quantity it read, so its churn is not a change.
    if (!brainRun.financial?.revisionForecast) { delete basis.quantProjectId; delete basis.quantEvidence; }
    if (r.contractDigest !== contract.digest) problems.push(checkProblem('STALE_CONTRACT', 'the contract changed while the forecast was pending'));
    for (const detail of await basisChanges(r.goalId, basis, r)) problems.push(checkProblem('BASIS_CHANGED_DURING_CHECK', detail));
    await recordWorkstreamEvent({ workstreamId: r.goalId, kind: PLANNING_EVENTS.check, summary: `Checks on ${revision.revisionId}: ${problems.length} problem(s)`, detail: { revisionId: revision.revisionId, digest, contractDigest: contract.digest, problems, trace, brain: brainRun, basis }, actorRef: 'brain:session-planning' });
    const latest = (await revisions(r.goalId)).pop();
    const judged = await reviewJudgment(revision, contract, problems.length);
    const requested = problems.length === 0 && latest?.revisionId === revision.revisionId ? await requestReview(r.goalId, revision, judged) : null;
    // A review the referee held was never dispatched: no item stands for it, and the reason is on the record.
    const reviewItem = requested && !requested.held ? requested : null;
    return { problems, brain: brainRun, reviewItem, ...(requested?.held ? { reviewHeld: requested.held } : {}) };
  })().finally(() => activeRevisionForecasts.delete(key));
  activeRevisionForecasts.set(key, run);
  void run.catch(() => undefined); // A restarted/closed database leaves the durable pending record recoverable.
  return run;
}

/**
 * The one-item bin a review or verification item belongs to. Claude routines are handed bins through
 * `brain_check_in` and nothing else, so an item no bin carries never reached the fleet on production (2026-11-27,
 * the app journey: twelve routines idle while the review waited). The bin names its goal, which admits it under
 * the owner's §118 exception exactly when the goal is owner-directed, and the principal whose work it judges, who is
 * never handed it. A worker that claims the item directly (`brain_claim_work`) still may: the bin only adds a door.
 */
async function reviewBin(input: { goalId: string; projectId: string; title: string; instructions: string; independentOf: string | null; rationale?: string; outputs?: string[]; authorizedActions?: string[]; prohibitedActions?: string[] }): Promise<string> {
  const { createBin } = await import('../../repos/bins.ts');
  const bin = await createBin({
    projectId: input.projectId,
    goalId: input.goalId,
    kind: 'PLAN_REVIEW',
    title: input.title,
    objective: input.instructions,
    rationale: input.rationale ?? 'Independent review on the app-session planning path: the author may not certify its own plan.',
    manifest: {
      objective: input.instructions,
      why: 'A plan is published only after a reviewer other than its author passes the exact revision Brain checked.',
      independentOf: input.independentOf ? [input.independentOf] : [],
      lineage: { projectId: input.projectId, layerId: null, goal: null, orchestrationId: null },
      units: [],
      acceptableSources: ['brain_planning_state and brain_planning_context for the goal', 'the public sources the revision and its research cite'],
      excludedSources: ['anything the author says about its own plan outside the recorded revision'],
      evidence: ['the review (or verification) recorded by this worker against the exact revision (or research answer) named'],
      outputs: input.outputs ?? ['one brain_planning_review or brain_planning_verify_research record'],
      authorizedActions: input.authorizedActions ?? ['claim the bin\'s one item with brain_bin_next_item', 'read the goal\'s planning state and context', 'open the cited sources', 'record the review or verification', 'complete the item and the bin'],
      prohibitedActions: input.prohibitedActions ?? ['changing the plan, the goal or its terms', 'spending, contacting anyone, or any external effect', 'reviewing work this worker wrote'],
      budgetUnits: 1,
      retry: { maxAttempts: 6, backoffSeconds: 60 },
      stoppingConditions: ['the item is complete'],
    },
    completionContract: 'PLAN_REVIEW_V1',
    workloadClass: 'RESEARCH_PLAN_REVIEW_V1',
    maxAttempts: 6,
    // The owner's session waits on this one item to publish (production, 2026-11-28: planning verify and review bins at 8,
    // behind 150 routine bins at 9, sat queued for hours); the queue's ceiling, and a live goal's bin leads its ties.
    priority: 9,
    ready: true,
    createdByType: 'SYSTEM',
    createdById: 'session-planning',
  });
  return bin.id;
}

const REVIEW_INSTRUCTIONS =
        'Independent review of one plan revision. Read the existing six-role findings in brain.committee, including specialist status; do not claim a model reviewed it when specialists did not run. Examine evidence and forecasting, buyer behavior, delivery and cash, and alternative explanations. ' +
        'Use brain.inferred to inspect the quantitative engine’s sources and transfer reasoning; own-offer sales are not universally required. ' +
        'Do not treat unanswered contacts as refusals, instructions as measured capability, or sales-only odds as whole-plan success. ' +
        'Substantiate objections too; do not invent conditions simply to disagree. Read brain_planning_state and brain_planning_context for goalId; judge the revision ' +
        'this item names (revisionId — not whichever is current) skeptically from the evidence, recomputing the arithmetic for every opening it weighs (deals at the evidenced price ' +
        'against the target, capital per cycle against the limits, when the cash settles against the window) and checking that any ' +
        'test does not take buyers’ orders before the opening’s fulfilment is shown possible, and that passing it at its threshold carries ' +
  'the target. Check what Brain\'s checks cannot read: ' + STRUCTURAL_REVIEW_CASES.map((c) => c.check).join('; ') + '. Record brain_planning_review with verdict PASS or REVISE, ' +
        'reasons and findings — any condition (a link you judge unestablished) goes in `conditions` with the card fact or missing ' +
  'prerequisite it rests on; against a price Brain’s planner establishes, name its `defect` (PERSON_WORD, CONTRADICTED or NOT_A_PURCHASE with `nonPurchase`: the reward, bounty, grant, prize, rebate, settlement, wage or other buyer\'s claim it is) or let it stand; a directly comparable offer\'s current price is an evidenced price, never a non-purchase — ' +
        'then brain_complete_work. The author of the revision may not review it: release the item if that is you.';

/** Where the owner-authorized structural standard lives (the twelve rules of INT-PLANNING-SYSTEM, §128). */
const STRUCTURAL_STANDARD_REF = 'objectives/programs/instruction-fidelity/release-01.md, "WHAT STRUCTURAL SOUNDNESS MEANS" (rules 1–12); server/domain/instructionFidelity.ts structuralDefects';

/** The owner intent section of a review's instructions: the verbatim words, what to judge against, what is not evidence. */
export function reviewIntentSection(intent: { intentId: string; version: number; digest: string; verbatim: string }): string {
  return `\n\nOWNER INTENT (governing, ${intent.intentId} v${intent.version}, digest ${intent.digest}) — read it yourself; judge the revision against these words and the structural standard they authorize (${STRUCTURAL_STANDARD_REF}), not against any summary of them:\n«${intent.verbatim}»\n` +
    'Your own PASS is a judgment, never evidence that the outcome is established; a benchmark score, a deployment, a completed research goal or a queue clearing is not the planning outcome. Name the first point where the revision stops pursuing what these words ask for, if there is one.';
}

/** The queue's work type for an independent plan review; one item per revision. */
export const PLAN_REVIEW_WORK = 'PLAN_REVIEW';
const reviewCorrelation = (revisionId: string) => `plan-review:${revisionId}`;
/** The principal behind an executor id (`<principal>/<session>`), or the whole id. */
const principalOf = (id: string) => (id.includes('/') ? id.slice(0, id.indexOf('/')) : id);

/**
 * Enqueue the review of one revision (idempotent: one item per revision). The payload names the revision and its
 * author's principal and tells the claimant what to do; nothing in it is authority — the lease is.
 */
/** What a review dispatch is judged on: the revision's own reading and what its strategy says it is for (release 03). */
async function reviewJudgment(revision: PlanRevision, contract: GoalContract, checkProblems: number) {
  const { readingOfRevision, constraintsOf } = await import('../intent/planning.ts');
  const { milestoneOf } = await import('../../domain/instructionFidelity.ts');
  return { claim: { kind: 'DISPATCH' as const, subject: 'PLAN_CONSTRUCTION' as const, plan: readingOfRevision(revision, contract, { checkProblems, reviewPassed: false }), constraints: constraintsOf(contract), evidence: [], producer: `revision author ${revision.author.kind} ${revision.author.id}` }, optimizes: milestoneOf(`${revision.strategy.title}. ${revision.strategy.why}`) ?? ('PLAN_CONSTRUCTION' as const) };
}

/**
 * The latest hold on dispatching a revision's review (release 03, independent audit finding 4): `outage` when the referee
 * reached no verdict — retried once it can judge — or the codes it refused the revision for, which are defects to repair.
 */
async function reviewHoldOf(goalId: string, revisionId: string): Promise<{ outage: boolean; codes: string[]; reason: string } | null> {
  const ref = `revision:${goalId}:${revisionId}`;
  const e = (await events(goalId, PLANNING_EVENTS.held)).filter((x) => x.detail['operation'] === 'dispatch_review' && (x.detail['subject'] as { ref?: string } | undefined)?.ref === ref).pop();
  if (!e) return null;
  const reason = String(e.detail['reason'] ?? '');
  const verdict = e.detail['verdict'] as { verdict?: string; firstDivergence?: { code?: string } | null } | null;
  if (!verdict) return { outage: true, codes: [], reason };
  const codes = verdict.verdict === 'REJECTED' ? [verdict.firstDivergence?.code ?? 'REFEREE_REJECTED'] : [...new Set([...reason.matchAll(/(?:^|; |: )([A-Z][A-Z_]{3,}) —/g)].map((m) => m[1]!))];
  return { outage: false, codes: codes.length ? codes : ['DISPATCH_REFUSED'], reason };
}

/** The instruction gate's hold on a revision at submission (release 05), read from its latest check, as defects. */
function instructionDefects(revisionId: string, check: { revisionId: string; problems: CheckProblem[] } | null | undefined): { revisionId: string; codes: string[]; detail: string } | null {
  if (!check || check.revisionId !== revisionId) return null;
  const held = check.problems.filter((p) => p.code === 'INSTRUCTION_REFUSED' || p.code === 'INSTRUCTION_UNREADABLE');
  if (!held.length) return null;
  const named = [...new Set(held.flatMap((p) => [...p.detail.matchAll(/(?:^|; |: )([A-Z][A-Z_]{3,}) —/g)].map((m) => m[1]!)))];
  return { revisionId, codes: named.length ? named : held.map((p) => p.code), detail: held.map((p) => p.detail).join(' | ').slice(0, 600) };
}

/** Re-request a review the referee held for want of a verdict, on the revision's latest clean check. */
async function retryHeldReview(goalId: string, revisionId: string): Promise<void> {
  const state = await planningState(goalId);
  const rev = state.current;
  if (!rev || rev.revisionId !== revisionId || !state.contract || state.currentCheck?.revisionId !== revisionId || state.currentCheck.problems.length) return;
  await requestReview(goalId, rev, await reviewJudgment(rev, state.contract, 0));
}

export async function requestReview(
  goalId: string,
  revision: Pick<PlanRevision, 'revisionId' | 'digest' | 'author'>,
  /** What the revision claims and aims at, read from the revision itself (`completeRevisionCheck`). */
  judged: { claim: Parameters<Awaited<ReturnType<typeof fidelity>>['intentGate']>[1]; optimizes: import('../../domain/instructionFidelity.ts').Subject } | null = null,
): Promise<{ id: string; created: boolean; held?: string }> {
  const goal = await liveGoal(goalId);
  if (!goal.projectId) throw new PlanningRefusal(`goal ${goalId} belongs to no project`, 'planning:review');
  const { getDb } = await import('../../db/database.ts');
  const existing = await getDb().get<{ id: string; state: string; payload: string }>(`SELECT id, state, payload FROM work_items WHERE project_id = ? AND work_type = ? AND correlation_id = ?`, [goal.projectId, PLAN_REVIEW_WORK, reviewCorrelation(revision.revisionId)]);
  const governingNow = await (await fidelity()).governing().catch(() => null);
  if (existing) {
    const carried = ((typeof existing.payload === 'string' ? JSON.parse(existing.payload || '{}') : existing.payload ?? {}) as { ownerIntent?: { digest?: string } | null }).ownerIntent?.digest ?? null;
    if (!governingNow || carried === governingNow.digest || existing.state !== 'QUEUED') return { id: existing.id, created: false };
    // Handed out under words the owner has since corrected: the reviewer would judge against the old ones (release 03).
    const { cancelWork } = await import('../../repos/workQueue.ts');
    await cancelWork(existing.id, `dispatched under ${carried ? `intent ${carried.slice(0, 12)}` : 'no intent'}; ${governingNow.intentId} v${governingNow.version} governs now`);
  }
  // Dispatch is a transition the referee judges first: a revision produced against a superseded, different or absent
  // intent, one that aims at a milestone, or one whose claim the shared policies refuse is not handed to a reviewer.
  const held = await refereeHold(goalId, 'dispatch_review', 'EXECUTION', { kind: 'REVISION', ref: `revision:${goalId}:${revision.revisionId}`, carries: await revisionIntentStamp(goalId, revision.revisionId), optimizes: judged?.optimizes ?? null }, judged?.claim ?? null);
  if (held) return { id: '', created: false, held };
  const { enqueueWork } = await import('../../repos/workQueue.ts');
  // The reviewer receives the owner's governing intent directly, verbatim, and the structural standard it authorizes —
  // never the implementer's summary of it — and is told what its own approval is not (§128, release 02).
  const ownerIntent = await (await fidelity()).governing().catch(() => null);
  const instructions = REVIEW_INSTRUCTIONS + (ownerIntent ? reviewIntentSection(ownerIntent) : '');
  const binId = await reviewBin({ goalId, projectId: goal.projectId, title: `Review plan revision ${revision.revisionId}`, instructions, independentOf: principalOf(revision.author.id) });
  const item = await enqueueWork({
    projectId: goal.projectId,
    binId,
    workType: PLAN_REVIEW_WORK,
    payload: {
      goalId,
      revisionId: revision.revisionId,
      revisionDigest: revision.digest,
      authorPrincipal: principalOf(revision.author.id),
      instructions,
      ownerIntent: ownerIntent ? { intentId: ownerIntent.intentId, version: ownerIntent.version, digest: ownerIntent.digest, verbatim: ownerIntent.verbatim, structuralStandard: STRUCTURAL_STANDARD_REF } : null,
    },
    requiredScopes: ['project:read', 'queue:complete'],
    correlationId: reviewCorrelation(revision.revisionId),
    createdByType: 'SYSTEM',
    createdById: 'session-planning',
  });
  return { id: item.id, created: true };
}

/**
 * Whether `principalId` holds a live lease on the review item of `revisionId` and is not its author: the queue's
 * grant of authority to review exactly that revision, and nothing else.
 */
export async function leasedReviewFor(principalId: string, revisionId: string, now: string = new Date().toISOString()): Promise<boolean> {
  const { getDb } = await import('../../db/database.ts');
  const row = await getDb().get<{ payload: string }>(
    `SELECT payload FROM work_items WHERE work_type = ? AND correlation_id = ? AND state = 'LEASED' AND worker_id = ? AND lease_expires_at > ?`,
    [PLAN_REVIEW_WORK, reviewCorrelation(revisionId), principalId, now],
  );
  if (!row) return false;
  const payload = (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as { authorPrincipal?: string };
  return payload.authorPrincipal !== principalId;
}

/**
 * The revision `principalId` is reviewing blind: one whose review item it holds a live lease on and on which it has not
 * yet recorded a verdict. Null when it is not reviewing (an author, an operator reading state, a reviewer already done).
 */
export async function blindReviewOf(goalId: string, principalId: string): Promise<string | null> {
  const { getDb } = await import('../../db/database.ts');
  const rows = await getDb().all<{ correlation_id: string }>(
    `SELECT correlation_id FROM work_items WHERE work_type = ? AND state = 'LEASED' AND worker_id = ? AND lease_expires_at > ?`,
    [PLAN_REVIEW_WORK, principalId, new Date().toISOString()],
  );
  const revs = new Set((await revisions(goalId)).map((r) => r.revisionId));
  for (const row of rows) {
    const revisionId = row.correlation_id?.startsWith('plan-review:') ? row.correlation_id.slice('plan-review:'.length) : null;
    if (revisionId && revs.has(revisionId) && !(await reviewRecordedBy(goalId, revisionId, principalId))) return revisionId;
  }
  return null;
}

/** Whether a review of `revisionId` by `principalId` is recorded: what completing its review item requires. */
export async function reviewRecordedBy(goalId: string, revisionId: string, principalId: string): Promise<boolean> {
  return (await events(goalId, PLANNING_EVENTS.review)).some((e) => {
    const r = e.detail['review'] as PlanReview;
    return r.revisionId === revisionId && principalOf(r.reviewer.id) === principalId;
  });
}

// ------------------------------------------------------------------------------------- review

/**
 * Record a reviewer's verdict on one revision. The reviewer must be explicitly identified; the
 * author reviewing itself is recorded but never certifies; UNAVAILABLE records that no reviewer
 * answered (nothing is certified).
 */
export async function recordReview(input: { goalId: string; revisionId: string; reviewer: PlanExecutor; verdict: PlanReview['verdict']; reasons: string; findings: string[]; conditions?: ReviewCondition[]; resolution?: string | null; checkId?: string | null }) {
  // The submitted judgment's chronology starts here, before any asynchronous reads or gates.
  const submittedAt = new Date().toISOString();
  const rev = (await revisions(input.goalId)).find((r) => r.revisionId === input.revisionId);
  if (!rev) throw new PlanningRefusal(`no revision ${input.revisionId} on this goal`, 'planning:review');
  if (!input.reviewer.id.trim()) throw new PlanningRefusal('the reviewer must be explicitly identified', 'planning:review');
  if (input.verdict !== 'UNAVAILABLE' && !input.reasons.trim()) throw new PlanningRefusal('a verdict must carry its reasons', 'planning:review');
  const conditions = input.conditions ?? [];
  if (conditions.length && input.verdict !== 'REVISE') throw new PlanningRefusal('only a REVISE review proposes conditions', 'planning:review');
  // A proposed condition names its supporting record or a genuinely absent prerequisite, or it is not recorded.
  const lastRun = await latestBrainSummary(input.goalId);
  const established = Object.fromEntries((lastRun?.openings ?? []).map((o) => [o.opportunityId, (o.links ?? []).filter((l) => l.ok).map((l) => l.link)]));
  const wrong = conditionProblems(conditions, rev, await cardFactsOf([...new Set([...rev.strategy.opportunityIds, ...(rev.chain ?? []).map((c) => c.opportunityId)])]), established);
  if (wrong.length) throw new PlanningRefusal(`each proposed condition must identify its evidence or a missing prerequisite: ${wrong.join('; ')}`, 'planning:review');
  // Instruction fidelity: a reviewer's PASS is recorded, and is never evidence. A PASS on a plan whose chain or steps are
  // structurally incomplete is refused as evidence (P04) and shown so the reviewer's approval cannot carry finalization.
  const { readingOfRevision, constraintsOf } = await import('../intent/planning.ts');
  const contractNow = await currentContract(input.goalId);
  const lastCheck = (await events(input.goalId, PLANNING_EVENTS.check)).filter((e) => e.detail['revisionId'] === rev.revisionId).pop();
  const check = lastCheck ? checkedEvent(lastCheck) : null;
  // The reviewer supplies the event id read from state, never the server's newest id by default. A check may have
  // completed or changed while the reviewer was thinking. Refuse a supplied stale binding before recording it.
  if (input.checkId && (!check || check.checkId !== input.checkId || check.digest !== rev.digest || check.contractDigest !== rev.contractDigest || contractNow?.digest !== rev.contractDigest || !check.brain?.completed || check.brain.financial?.status === 'EVALUATION_PENDING')) throw new PlanningRefusal('the reviewed check is not the current completed check of this revision; read planning state again', 'planning:review');
  const review: PlanReview = { revisionId: rev.revisionId, revisionDigest: rev.digest, checkId: input.checkId || null, author: rev.author, reviewer: input.reviewer, verdict: input.verdict, reasons: input.reasons, findings: input.findings, resolution: input.resolution ?? null, at: submittedAt };
  const checkProblems = lastCheck ? ((lastCheck.detail['problems'] as unknown[] | undefined)?.length ?? null) : null;
  const plan = readingOfRevision(rev, contractNow, { checkProblems, reviewPassed: input.verdict === 'PASS' });
  const gate = await (await fidelity()).intentGate({ cycle: 'PLANNING', entryPoint: 'ACCEPTANCE', operation: 'record_review', goalId: input.goalId }, { kind: 'PLAN_REVIEW', subject: 'PLAN_FINAL', plan, constraints: constraintsOf(contractNow), evidence: input.verdict === 'PASS' ? [{ kind: 'REVIEWER_APPROVAL', ref: `${input.reviewer.kind} ${input.reviewer.id}` }, ...(checkProblems === 0 ? [{ kind: 'STRUCTURAL_CHECK' as const, ref: 'PLANNING_CHECK' }] : [])] : [], producer: `recordReview (${input.reviewer.kind} ${input.reviewer.id})` }).catch(() => null);
  const intent = gate ? { ...gate.intent, verdict: gate.verdict, approvalCountsAsEvidence: false, violations: gate.violations } : null;
  // The referee at REVIEW: the review is judged against the governing intent — the revision it reviews must carry the
  // current one, and the reviewer's approval is not evidence of the outcome (P04).
  const reviewStamp = await (await fidelity()).intentHeaders().then((h) => h.governing).catch(() => null);
  const refereed = await (await fidelity()).referee({ cycle: 'PLANNING', entryPoint: 'ACCEPTANCE', operation: 'record_review', goalId: input.goalId, stage: 'REVIEW' }, { kind: 'REVIEW', ref: `review:${input.goalId}:${rev.revisionId}:${principalOf(input.reviewer.id)}`, carries: await revisionIntentStamp(input.goalId, rev.revisionId), claim: null }).catch(() => null);
  // A review of work produced against another intent version (or none) is not recorded: the work is rerun against the
  // governing intent (the referee queued it) and that revision is what gets reviewed.
  // Release 03: a review is recorded only on a verdict. No verdict (the referee or the governing intent unavailable)
  // holds the recording with its reason; any rejection refuses it; and a PASS the shared policies refuse — a reviewer
  // approving a structurally incomplete plan — is not recorded as a PASS.
  if (!refereed || !gate) {
    const why = `the instruction referee reached no verdict on this review; it is held until it can judge`;
    await refereeHold(input.goalId, 'record_review', 'REVIEW', { kind: 'REVIEW', ref: `review:${input.goalId}:${rev.revisionId}:${principalOf(input.reviewer.id)}`, carries: await revisionIntentStamp(input.goalId, rev.revisionId) }).catch(() => null);
    throw new PlanningRefusal(why, 'planning:review');
  }
  if (refereed.verdict === 'REJECTED' && refereed.firstDivergence) {
    throw new PlanningRefusal(`instruction referee REJECTED this review: ${refereed.firstDivergence.code} — ${refereed.firstDivergence.detail}; the revision is rerun against the governing intent`, 'planning:review');
  }
  // A PASS the shared policies refuse is still the reviewer's recorded judgment, but it is never approval anything can
  // use: the readiness report reads it as not passed (`planningMeter.readinessOf`), and finalization blocks on the same
  // refusal.
  await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.review, summary: `Review of ${rev.revisionId} by ${input.reviewer.kind} ${input.reviewer.id}: ${input.verdict}`, detail: { review, conditions, independent: !sameExecutor(rev.author, input.reviewer), intent, intentStamp: reviewStamp, referee: refereed ? { verdict: refereed.verdict, firstDivergence: refereed.firstDivergence } : null }, actorRef: actorOf(input.reviewer) });
  // A completed review is not the end of the goal's planning: what it leaves is queued (`continuePlanning`).
  await continuePlanning(input.goalId).catch(() => null);
  return { review, conditions, independent: !sameExecutor(rev.author, input.reviewer), intent };
}

/** A reviewer must judge the actual saved check, not just the author's unchanged bytes. */
type RecordedRevisionCheck = { revisionId: string; digest: string; contractDigest: string; problems: CheckProblem[]; trace: CashTrace | null; brain: BrainRunSummary; basis?: PlanBasis; checkId: string; checkedAt: string };

function checkedEvent(event: Awaited<ReturnType<typeof events>>[number]): RecordedRevisionCheck {
  return { ...(event.detail as Omit<RecordedRevisionCheck, 'checkId' | 'checkedAt'>), checkId: event.id, checkedAt: event.createdAt };
}

/** The authenticated MCP transport binds the principal to reviewer.id; the event actor must agree on replay. */
function recordedReview(event: Awaited<ReturnType<typeof events>>[number]): PlanReview {
  const review = event.detail['review'] as PlanReview;
  return { ...review, checkId: event.actorRef === actorOf(review.reviewer) ? review.checkId ?? null : null };
}

export function reviewCheckProblem(review: PlanReview, rev: Pick<PlanRevision, 'revisionId' | 'digest' | 'contractDigest' | 'author'>, check: RecordedRevisionCheck | null | undefined): string | null {
  if (review.verdict !== 'PASS' || sameExecutor(rev.author, review.reviewer) || review.author.id !== rev.author.id || review.author.kind !== rev.author.kind || !review.author.id.trim() || !review.reviewer.id.trim()) return 'the review is not an independent PASS of this author';
  if (review.revisionId !== rev.revisionId || review.revisionDigest !== rev.digest) return 'the review names another revision';
  if (!check || !check.checkId || review.checkId !== check.checkId || check.revisionId !== rev.revisionId || check.digest !== rev.digest || check.contractDigest !== rev.contractDigest) return 'the review does not bind the latest exact saved check';
  if (!check.basis || !Array.isArray(check.problems) || check.problems.length || !check.brain?.completed || ['EVALUATION_PENDING', 'EVALUATION_FAILED'].includes(check.brain.financial?.status ?? '')) return 'the reviewed check is incomplete or has unresolved problems';
  if (!Number.isFinite(Date.parse(review.at)) || !Number.isFinite(Date.parse(check.checkedAt)) || Date.parse(review.at) < Date.parse(check.checkedAt)) return 'the review predates the check or its timestamp is unreadable';
  return null;
}

/** An unbound/refused PASS or unavailable answer may not erase an independent objection. */
export function checkedIndependentReviews(reviews: readonly PlanReview[], rev: PlanRevision, check: RecordedRevisionCheck | null | undefined, refused: ReadonlySet<string>): PlanReview[] {
  return activeIndependentReviews(reviews.filter((r) => r.revisionId === rev.revisionId && r.revisionDigest === rev.digest && (r.verdict === 'REVISE' || (r.verdict === 'PASS' && !refused.has(`${r.revisionId}|${r.at}`) && !reviewCheckProblem(r, rev, check)))), rev.author);
}

/** The card facts (field and kind) of each opening, read from its card. */
async function cardFactsOf(ids: string[]): Promise<CardFacts> {
  const out: CardFacts = {};
  for (const id of ids) out[id] = (await cardFactsFor(id).catch(() => [])).map((f) => ({ field: f.field, kind: f.kind }));
  return out;
}

/** Latest verdict per independent principal; another reviewer's PASS cannot erase dissent. */
export function activeIndependentReviews(reviews: readonly PlanReview[], author: PlanExecutor): PlanReview[] {
  const latest = new Map<string, PlanReview>();
  const undated = new Map<string, PlanReview>();
  const caution = (review: PlanReview) => review.verdict === 'REVISE' ? 2 : review.verdict === 'UNAVAILABLE' ? 1 : 0;
  for (const review of reviews) {
    const principal = principalOf(review.reviewer.id);
    if (principal === principalOf(author.id)) continue;
    // Append order need not match submission order. An undated objection cannot be
    // resolved indirectly by a second dated objection followed by a dated PASS.
    const submitted = Date.parse(review.at);
    if (!Number.isFinite(submitted)) {
      const prior = undated.get(principal);
      if (!prior || caution(review) > caution(prior)) undated.set(principal, review);
      continue;
    }
    const prior = latest.get(principal);
    if (prior) {
      const previous = Date.parse(prior.at);
      if (submitted < previous || (submitted === previous && caution(review) < caution(prior))) continue;
    }
    latest.set(principal, review);
  }
  for (const [principal, review] of undated) {
    const prior = latest.get(principal);
    if (!prior || caution(review) > caution(prior)) latest.set(principal, review);
  }
  return [...latest.values()];
}

/** All outstanding reviewers' conditions, in stable event order for revision.answers indexes. */
async function conditionsOn(goalId: string, revisionId: string): Promise<ReviewCondition[]> {
  const recorded = (await events(goalId, PLANNING_EVENTS.review)).filter((e) => (e.detail['review'] as PlanReview).revisionId === revisionId);
  const rev = (await revisions(goalId)).find((r) => r.revisionId === revisionId);
  if (!rev) return [];
  const active = new Set(activeIndependentReviews(recorded.map((e) => e.detail['review'] as PlanReview), rev.author).filter((r) => r.verdict === 'REVISE'));
  return recorded.filter((e) => active.has(e.detail['review'] as PlanReview)).flatMap((e) => (e.detail['conditions'] as ReviewCondition[] | undefined) ?? []);
}

// ------------------------------------------------------------------------------------- state

/** A digest can recur when owner terms go A → B → A. The revision's contract generation,
 * not the restored digest or the order of equal-clock event IDs, controls its eligibility.
 * Before generation was recorded, a digest occurring in just one generation is unambiguous;
 * a repeated legacy digest cannot establish when the author's work was actually based on it. */
async function revisionContractEpochProblem(goalId: string, revision: PlanRevision, current: GoalContract | null): Promise<string | null> {
  const unreadable = 'the revision contract generation history is missing, conflicting or unreadable; resubmit against current authority';
  if (!current || revision.contractDigest !== current.digest) return 'the revision was built on a superseded contract';
  try {
    const recorded = (await allWorkstreamEventsOfKind(goalId, PLANNING_EVENTS.revision)).filter(({ detail }) =>
      (detail['revision'] as PlanRevision | undefined)?.revisionId === revision.revisionId);
    if (recorded.length !== 1) return unreadable;
    const detail = recorded[0]!.detail;
    const saved = detail['revision'] as PlanRevision;
    if (saved.digest !== revision.digest || saved.contractDigest !== revision.contractDigest) return unreadable;
    // Read the generation chain after the revision binding; the durable explicit withdrawal is checked below.
    const history = await allWorkstreamEventsOfKind(goalId, PLANNING_EVENTS.contract);
    const epochs = new Map<number, { contract: GoalContract; previous?: unknown; introduced: boolean }>();
    for (const { detail } of history) {
      const contract = detail['contract'] as GoalContract | undefined;
      if (!contract || contract.goalId !== goalId || !Number.isSafeInteger(contract.version) || contract.version < 1 ||
          typeof contract.words !== 'string' || !contract.terms || contractDigest(contract) !== contract.digest) return unreadable;
      const old = epochs.get(contract.version);
      if (old && canonicalJson(old.contract) !== canonicalJson(contract)) return unreadable;
      const entry = old ?? { contract, introduced: false };
      if (detail['restated'] != null) {
        if (detail['previous'] !== contract.digest) return unreadable;
      } else {
        if (entry.introduced) return unreadable;
        entry.introduced = true;
        entry.previous = detail['previous'];
      }
      epochs.set(contract.version, entry);
    }
    if (epochs.size !== current.version) return unreadable;
    let previous: string | null = null;
    for (let version = 1; version <= current.version; version++) {
      const entry = epochs.get(version);
      if (!entry?.introduced || entry.previous !== previous || entry.contract.digest === previous) return unreadable;
      previous = entry.contract.digest;
    }
    if (previous !== current.digest || canonicalJson(epochs.get(current.version)?.contract) !== canonicalJson(current)) return unreadable;
    if (Object.prototype.hasOwnProperty.call(detail, 'contractVersion')) {
      const version = detail['contractVersion'];
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || epochs.get(version)?.contract.digest !== revision.contractDigest) return unreadable;
      if (version !== current.version) return 'the revision was built on a superseded contract generation; resubmit it';
    } else if ([...epochs.values()].filter((entry) => entry.contract.digest === revision.contractDigest).length !== 1) {
      return 'the legacy revision does not bind the restored contract generation; resubmit it';
    }
    // Explicit withdrawal is irreversible for this revision even in the same contract generation and
    // before its first publication. Use the complete scoped history at both initial and late eligibility checks.
    const unreadableWithdrawal = 'the revision invalidation history is malformed or unreadable; re-establish current authority';
    try {
      const invalidations = await allWorkstreamEventsOfKind(goalId, PLANNING_EVENTS.invalidated);
      for (const { detail } of invalidations) {
        const ids = detail['revisions'];
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id.trim())) return unreadableWithdrawal;
        if (ids.includes(revision.revisionId)) return 'the revision was explicitly invalidated; submit a fresh checked revision';
      }
    } catch {
      return unreadableWithdrawal;
    }
    return null;
  } catch {
    return unreadable;
  }
}

export async function planningState(goalId: string, options: { resumePending?: boolean } = {}) {
  const contract = await currentContract(goalId);
  const revs = await revisions(goalId);
  const checks = (await events(goalId, PLANNING_EVENTS.check)).map((e) => ({ ...(e.detail as { revisionId: string; digest: string; contractDigest: string; problems: CheckProblem[]; trace: CashTrace | null; brain: BrainRunSummary; basis?: PlanBasis }), checkId: e.id, checkedAt: e.createdAt }));
  let reviews = (await events(goalId, PLANNING_EVENTS.review)).map((e) => ({ ...recordedReview(e), conditions: (e.detail['conditions'] as ReviewCondition[] | undefined) ?? [] }));
  const finalRows = await events(goalId, PLANNING_EVENTS.final);
  const finals = finalRows.map((e) => e.detail as { revisionId: string; digest: string; contractDigest: string; plan: PlanRevision; review: PlanReview; at: string; basis?: PlanBasis; qualification?: FinancialQualification });
  const current = revs[revs.length - 1] ?? null;
  let currentCheck = current ? (checks.filter((c) => c.revisionId === current.revisionId).pop() ?? null) : null;
  const final = finals[finals.length - 1] ?? null;
  // The current check can become stale before a plan is published. Keep the historical check and reviews,
  // but neither a pending forecast nor a completed independent PASS should stop replanning on a changed basis.
  const contractEpochProblem = current ? await revisionContractEpochProblem(goalId, current, contract) : null;
  const staleCheckBecause: string[] = contractEpochProblem && currentCheck ? [contractEpochProblem] : [];
  const checkedBasisRead: { digest?: string } = {};
  if (current && currentCheck && (!final || final.revisionId !== current.revisionId || final.digest !== current.digest)) {
    if (currentCheck.digest !== current.digest || !contract || currentCheck.contractDigest !== contract.digest || current.contractDigest !== contract.digest) {
      staleCheckBecause.push('the check does not bind this exact revision and current contract');
    }
    if (!currentCheck.basis) staleCheckBecause.push('the check predates evidence snapshots; resubmit for a current check');
    else staleCheckBecause.push(...await basisChanges(goalId, currentCheck.basis, current, !!currentCheck.brain?.financial?.revisionForecast, checkedBasisRead));
  }
  // A published plan rests on the goal's words and terms and on the records of the openings it weighed; once any of
  // them changes, the plan is history until a session plans the world as it now stands (acceptance run 2026-11-27:
  // an objective narrowed to one industry, a cut capital limit and new contradicting evidence each left the old plan
  // reported as current, so no session knew to re-plan).
  const finalCheck = final ? checks.filter((c) => c.revisionId === final.revisionId && c.digest === final.digest).pop() : null;
  const publishedBasisRead: { digest?: string } = {};
  let publishedIntentIdentity: string | null = null;
  let publishedUnder: Awaited<ReturnType<typeof revisionIntentStamp>> = null;
  const changed = final?.basis ? await basisChanges(goalId, final.basis, final.plan, !!finalCheck?.brain?.financial?.revisionForecast, publishedBasisRead) : final ? ['the published revision has no recorded evidence basis; recheck it'] : [];
  if (final) {
    // FINAL copies a revision and its saved check basis. Match their contents as well as their labels.
    if (current && current.revisionId === final.revisionId) {
      if (canonicalJson(final.plan) !== canonicalJson(current)) changed.push('the published plan differs from the saved revision');
      if (currentCheck && final.review?.checkId === currentCheck.checkId && canonicalJson(final.basis) !== canonicalJson(currentCheck.basis)) {
        changed.push('the published basis differs from the reviewed check');
      }
    }
    if (current?.revisionId === final.revisionId && contractEpochProblem) changed.push(contractEpochProblem);
    // A restored contract digest must not revive a revision explicitly invalidated in between.
    try {
      const invalidations = await allWorkstreamEventsOfKind(goalId, PLANNING_EVENTS.invalidated);
      if (invalidations.some(({ detail }) => {
        const ids = detail['revisions'];
        return !Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id.trim()) || ids.includes(final.revisionId);
      })) changed.push('the published revision was invalidated or its invalidation history is unreadable');
    } catch {
      changed.push('the published revision was invalidated or its invalidation history is unreadable');
    }
    if (final.qualification?.qualifies && final.plan.execution?.legs.length) {
      const live = await withExecutors(final.plan.steps, final.plan.strategy.opportunityIds, await fulfilmentOf(final.plan.strategy.opportunityIds), final.plan.execution);
      if (fingerprint(live.map((s) => s.executor)) !== fingerprint(final.plan.steps.map((s) => s.executor))) changed.push('execution capability changed since publication');
    }
    const dissent = activeIndependentReviews(reviews.filter((r) => r.revisionId === final.revisionId && r.revisionDigest === final.digest), final.plan.author).filter((r) => r.verdict === 'REVISE');
    if (dissent.length) changed.push('an independent reviewer has an unresolved objection to the published revision');
    // Release 03 (independent audit, finding 2): a plan published under superseded owner instructions is history. The
    // governing intent is part of what a plan rests on, so a correction makes it stale and the continuation re-plans it
    // (REPLAN_STALE) instead of leaving the old plan reading as current. An unreadable intent changes nothing here — the
    // transitions that need it hold on their own.
    const governingNow = await (await fidelity()).intentHeaders().then((h) => h.governing).catch(() => null);
    publishedUnder = await revisionIntentStamp(goalId, final.revisionId);
    publishedIntentIdentity = admissionIntentIdentity(publishedUnder, governingNow);
    const drift = intentDrift(publishedUnder, governingNow);
    if (drift) changed.push(drift);
    // Do not perpetuate a historical qualification that used only matching opening IDs.
    if (contract && current && final.revisionId === current.revisionId) {
      const { requiredProbabilityFor } = await import('../goals/plan.ts');
      final.qualification = financialQualification({ revision: current, check: currentCheck, targetCents: contract.terms.targetCents, required: await requiredProbabilityFor(goalId, contract) });
      if (final.qualification.qualifies) {
        const refused = await refusedPasses(goalId);
        const active = checkedIndependentReviews(reviews, current, currentCheck, refused);
        const publishedReviewExists = reviews.some((r) => r.revisionId === final.revisionId && r.reviewer.id === final.review.reviewer.id && r.reviewer.kind === final.review.reviewer.kind && r.author.kind === final.review.author.kind && r.author.id === final.review.author.id && r.at === final.review.at && r.checkId === final.review.checkId && !reviewCheckProblem(r, current, currentCheck) && !refused.has(`${r.revisionId}|${r.at}`));
        if (reviewCheckProblem(final.review, current, currentCheck) || !publishedReviewExists || !active.some((r) => r.verdict === 'PASS') || active.some((r) => r.verdict === 'REVISE')) changed.push('the published qualifying plan lacks a current independent PASS of its exact saved check; review and publish again');
      }
    }
  }
  let latePlanningStateUnverified = false;
  // Qualification and independent-review policy reads above await live state. Recheck the saved
  // evidence basis at the read-side boundary too, before reporting a current final. Conditional history can also feed an action hold.
  if (final?.basis && current && final.revisionId === current.revisionId &&
      final.digest === current.digest && contract && final.contractDigest === contract.digest && changed.length === 0) {
    changed.push(...await basisChanges(goalId, final.basis, final.plan, !!finalCheck?.brain?.financial?.revisionForecast, publishedBasisRead)
      .catch(() => ['the published evidence basis could not be rechecked; qualification is unverified']));
    if (changed.length === 0) {
      // A source fingerprint alone cannot see a newly saved check, revision, contract or independent dissent.
      // Reuse the authoritative scoped history and review rules; do not expose the earlier check as usable
      // if the late read disagrees or is unavailable. This is a read boundary, not a database transaction.
      const fresh = await Promise.all([currentContract(goalId), revisions(goalId), events(goalId, PLANNING_EVENTS.check), events(goalId, PLANNING_EVENTS.review), allWorkstreamEventsOfKind(goalId, PLANNING_EVENTS.invalidated), events(goalId, PLANNING_EVENTS.final)]).catch(() => null);
      if (!fresh) latePlanningStateUnverified = true;
      else {
        const [freshContract, freshRevisions, freshChecks, freshReviewRows, freshWithdrawals, freshFinalRows] = fresh;
        const freshRevision = freshRevisions.at(-1);
        const freshCheckRow = freshChecks.filter((e) => e.detail['revisionId'] === current.revisionId).at(-1);
        const freshCheck = freshCheckRow ? checkedEvent(freshCheckRow) : null;
        // Admission must see the same actor-bound rows, including objections followed by an invalid PASS.
        reviews = freshReviewRows.map((e) => ({ ...recordedReview(e), conditions: (e.detail['conditions'] as ReviewCondition[] | undefined) ?? [] }));
        const freshReviews = reviews;
        latePlanningStateUnverified = freshContract?.digest !== contract.digest || freshContract.version !== contract.version || freshRevision?.revisionId !== current.revisionId ||
          freshRevision?.digest !== current.digest || freshFinalRows.at(-1)?.id !== finalRows.at(-1)?.id || freshWithdrawals.some(({ detail }) => {
            const ids = detail['revisions'];
            return !Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id.trim()) || ids.includes(current.revisionId);
          });
        if (!final.qualification?.qualifies) {
          // Retain a conditional experiment across an identical recheck, but expose only the new
          // check so action admission cannot reuse the older publication receipt.
          const active = activeIndependentReviews(freshReviews.filter((r) => r.revisionId === current.revisionId && r.revisionDigest === current.digest), current.author);
          latePlanningStateUnverified ||= active.some((r) => r.verdict === 'REVISE');
          if (freshCheck?.checkId !== currentCheck?.checkId) {
            if (freshCheck && currentCheck && canonicalJson({ ...freshCheck, checkId: '', checkedAt: '' }) === canonicalJson({ ...currentCheck, checkId: '', checkedAt: '' })) currentCheck = freshCheck;
            else latePlanningStateUnverified = true;
          }
        } else {
          const freshRefused = refusedPassesFrom(freshReviewRows);
          const active = checkedIndependentReviews(freshReviews, current, freshCheck, freshRefused);
          // A repeat valid PASS can supersede the active timestamp without erasing the
          // exact publication receipt. Require that receipt separately, as above.
          const publishedReviewExists = freshReviews.some((r) => r.revisionId === final.revisionId &&
            r.reviewer.id === final.review.reviewer.id && r.reviewer.kind === final.review.reviewer.kind && r.author.kind === final.review.author.kind && r.author.id === final.review.author.id && r.at === final.review.at && r.checkId === final.review.checkId &&
            !reviewCheckProblem(r, current, freshCheck) && !freshRefused.has(`${r.revisionId}|${r.at}`));
          latePlanningStateUnverified ||= reviewCheckProblem(final.review, current, freshCheck) !== null ||
            !publishedReviewExists || !active.some((r) => r.verdict === 'PASS') || active.some((r) => r.verdict === 'REVISE');
        }
      }
      if (latePlanningStateUnverified) changed.push('the current publication, contract, revision, withdrawal, exact check or independent review changed or could not be reread; refresh planning state');
    }
  }
  if (final && changed.length === 0) {
    // Qualification can await a policy read across an owner correction. Unknown intent
    // preserves publication history but cannot leave an earlier action identity usable.
    const governingLate = await (await fidelity()).intentHeaders().then((h) => h.governing).catch(() => null);
    const lateDrift = intentDrift(publishedUnder, governingLate);
    if (lateDrift) changed.push(lateDrift);
    if (publishedIntentIdentity !== admissionIntentIdentity(publishedUnder, governingLate)) publishedIntentIdentity = null;
  }
  const current_ = final && current && final.revisionId === current.revisionId && final.digest === current.digest && contract && final.contractDigest === contract.digest && changed.length === 0;
  if (options.resumePending !== false && !staleCheckBecause.length && current && !(final?.revisionId === current.revisionId && !current_) && currentCheck?.brain?.financial?.status === 'EVALUATION_PENDING' && currentCheck.basis && contract) {
    // On a process restart the in-memory task is gone; the next state/context read resumes
    // the same saved revision instead of generating another revision or asking the owner.
    void completeRevisionCheck({ revision: current, contract, problems: currentCheck.problems, trace: currentCheck.trace ?? cashTrace(current, contract.terms), brainRun: currentCheck.brain, basis: currentCheck.basis }).catch(() => undefined);
  }
  return {
    contract,
    revisions: revs,
    current,
    currentCheck: latePlanningStateUnverified ? null : currentCheck,
    contractEpochProblem,
    staleCheckBecause,
    // Use the basis observed by the staleness assessment, not a second read or a clock-based retry.
    staleCheckBasisDigest: staleCheckBecause.length ? sha256(canonicalJson({ revision: current?.digest, contract: contract?.digest, contractVersion: contract?.version, basis: checkedBasisRead.digest })) : null,
    reviews,
    // A final built on a superseded revision, an old contract or a basis that has since changed is history, not the plan.
    final: current_ ? final : null,
    currentFinalEventId: current_ ? finalRows.at(-1)?.id ?? null : null,
    publishedIntentIdentity: current_ ? publishedIntentIdentity : null,
    /*
     * Whether the published plan meets the owner's financial goal (§95's 90% on a defensible probability, judged on the
     * exact revision when it was published). False for any experiment, any stale plan and any plan published before the
     * requirement was recorded: an unknown is never read as qualifying (invariant 39).
     */
    satisfiesGoal: !!(current_ && final?.qualification?.qualifies),
    goalStatus: !current_ || !final
      ? 'NO_PUBLISHED_PLAN'
      : final.qualification?.qualifies
        ? 'QUALIFYING_PLAN'
        : 'EXPERIMENT_NOT_QUALIFYING',
    qualificationReasons: current_ && final ? (final.qualification?.reasons ?? ['published before the financial requirement was recorded; not judged']) : [],
    staleFinal: final && !current_ ? final : null,
    staleFinalBasisDigest: final && !current_ ? sha256(canonicalJson({ revision: final.digest, contract: contract?.digest, contractVersion: contract?.version, basis: publishedBasisRead.digest })) : null,
    staleBecause: final && !current_ ? (changed.length ? changed : ['the published revision is no longer the current revision or its contract was superseded']) : [],
  };
}

/**
 * The integrity findings of Brain's planner run that bear on this plan. A finding that quotes an opening the plan does not
 * build on is about Brain's own reading of that opening, not about this plan (run 8, ai-02: a label-design route the
 * session had set aside was "NO_FAVOURABLE_UNKNOWN" over the cap, and refused every revision, whatever it used). A finding
 * that names no opening, or one the plan uses, still binds.
 */
export function integrityFor(run: BrainRunSummary, used: readonly string[]): BrainRunSummary['integrity'] {
  const titled = [...(run.openings ?? []).map((o) => ({ id: o.opportunityId, title: o.title })), ...(run.excluded ?? []).map((x) => ({ id: x.opportunityId, title: x.title }))];
  return (run.integrity ?? []).filter((v) => {
    const quoted = [...v.detail.matchAll(/"([^"]{8,})"/g)].map((m) => m[1]!.replace(/…$/, '').trim());
    const named = titled.filter((o) => quoted.some((q) => o.title.startsWith(q) || q.startsWith(o.title)));
    return named.length === 0 || named.some((o) => used.includes(o.id));
  });
}

/** The openings among `ids` that this goal's sessions proposed as routes (record id under the goal's route prefix). */
async function discoveredIds(goalId: string, ids: readonly string[]): Promise<string[]> {
  const { goalRoutePrefix } = await import('../../domain/routeOrigin.ts');
  const prefix = goalRoutePrefix(goalId);
  const out: string[] = [];
  for (const id of ids) {
    const o = (await getOpportunity(id)) as unknown as { externalRecordId?: string | null } | null;
    if (o?.externalRecordId?.startsWith(prefix)) out.push(id);
  }
  return out;
}

/** What a published plan rests on: the goal, weighed openings, and its material actual financial feedback. */
interface PlanBasis { intent: string; terms: string; openings: Record<string, string>; financialFeedback?: string; quantProjectId?: string; quantEvidence?: string }

const fingerprint = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

/** Read exactly the existing material financial basis. A new-admission
 * final fence compares it without the one treasury-provisional row, not by
 * ignoring all commitments or changing the checked plan's accounting. */
async function planFinancialFeedback(goal: Awaited<ReturnType<typeof liveGoal>>, now: Date, ids: readonly string[],
  { projectId, currency, proven, actualProgressCents }: Pick<Awaited<ReturnType<typeof storedTerms>>, 'projectId' | 'currency' | 'proven' | 'actualProgressCents'>,
  excludedProvisionalCommitmentId?: string): Promise<string | undefined> {
  // Actual money and obligations can change while every card and the owner's
  // stated terms remain identical. A fresh check/review is required even for
  // a conditional plan with no exact-plan forecast. Unknown scope is not
  // assigned an invented currency; nonfinancial goals need no ledger query.
  let financialFeedback: string | undefined;
  if (projectId && currency) {
    const ledger = await cashPlanningBasis({ projectId, currency: currency });
    // The live position also incorporates liabilities derived from invoice
    // and agreement state. A changed obligation need not append money yet.
    const position = goal.executionStartedAt ? await cashPosition({ projectId, currency, excludedProvisionalCommitmentId }) : null;
    // An existing expense can become attributable to the goal by a changed
    // pursuit link, even if the ledger, forecast cards and owner words are
    // untouched. Bind the exact material scope used by the spending guard.
    const currentTarget = goal.target ? await readTarget(goal, now) : null;
    const scopedFunding = goal.target ? await goalFundingBasis(goal, currentTarget, now, ids, excludedProvisionalCommitmentId) : null;
    financialFeedback = createHash('sha256').update(JSON.stringify({
      ledger, held: position?.heldCommitmentsCents ?? await heldCentsForProject(projectId, currency, excludedProvisionalCommitmentId),
      deployable: position?.deployableCents ?? null,
      proven, actualProgressCents, metric: goal.target?.metric ?? null, setAt: goal.target?.setAt ?? null,
      executionStartedAt: goal.executionStartedAt ?? null,
      weeklyCapital: goal.target?.capitalPerWeekCents ?? null,
      ...(scopedFunding ? { scopedFunding } : {}),
      // The trailing run-rate window can lose unclassified receipts with
      // no new money row and unchanged conservative progress. Bind the exact
      // attribution state, not the wall clock, so a held review goes stale.
      ...(currentTarget?.recurringAttribution ? { recurringAttribution: currentTarget.recurringAttribution } : {}),
    })).digest('hex');
  }
  return financialFeedback;
}

/** Admission-only, read-only financial identity; never resumes planning. */
export async function publishedPlanFinancialIdentity(goalId: string, opportunityIds: readonly string[], excludedProvisionalCommitmentId?: string): Promise<string | undefined> {
  const goal = await liveGoal(goalId);
  const now = new Date();
  return planFinancialFeedback(goal, now, [...new Set(opportunityIds)].sort(), await storedTerms(goalId, now), excludedProvisionalCommitmentId);
}

async function planBasis(goalId: string, opportunityIds: readonly string[]): Promise<PlanBasis> {
  const goal = await liveGoal(goalId);
  const now = new Date();
  // The figures the record holds; the words-derived readings (exclusions, physical work, requirement) follow `intent`.
  const { proven, projectId, actualProgressCents, exclusions: _x, ownerPhysicalWork: _w, requiredProbability: _q, ...terms } = await storedTerms(goalId, now);
  const openings: Record<string, string> = {};
  const ids = [...new Set(opportunityIds)].sort();
  const records = await openingRecords(ids, true);
  for (const id of ids) openings[id] = records.get(id)!.basisKey ?? 'unreadable';
  const financialFeedback = await planFinancialFeedback(goal, now, ids, {
    projectId, currency: terms.currency, proven, actualProgressCents,
  });
  return { intent: (goal.intent ?? '').replace(/\s+/g, ' ').trim(), terms: fingerprint(terms), openings, ...(financialFeedback ? { financialFeedback } : {}) };
}

/**
 * What changed since `basis` was recorded, in words; empty when nothing did. With `plan`, only the openings it weighs
 * are compared: a basis recorded before the basis was narrowed to them (2026-11-30) still fingerprints the excluded
 * ones, and research that refines those is not a change to the plan (rev_0bf28cd9d414_853351 was published on such a
 * basis while research ran on six of its excluded openings).
 */
async function basisChanges(goalId: string, basis: PlanBasis, plan?: Pick<PlanRevision, 'strategy' | 'chain'>, forecast?: boolean, observed?: { digest?: string }): Promise<string[]> {
  // Quantitative evidence binds only a check that produced an exact-plan forecast from it (see completeRevisionCheck).
  if (forecast === false) { const { quantProjectId: _p, quantEvidence: _q, ...rest } = basis; basis = rest; }
  if (plan) {
    const keep = new Set(weighedBy(plan));
    basis = { ...basis, openings: Object.fromEntries(Object.entries(basis.openings).filter(([id]) => keep.has(id))) };
  }
  const now = await planBasis(goalId, Object.keys(basis.openings)).catch(() => null);
  if (!now) {
    if (observed) observed.digest = sha256(canonicalJson({ basis, current: null }));
    return ['the goal could not be read with its current financial/evidence basis'];
  }
  const out: string[] = [];
  if (now.intent !== basis.intent) out.push("the owner's objective changed since publication");
  if (now.terms !== basis.terms) out.push("the goal's stored terms (target, window, capital or hours) changed since publication");
  if (now.financialFeedback !== basis.financialFeedback) out.push('the actual project cash, goal-scoped financial commitments, or target proof basis changed since the plan was checked');
  for (const [id, fp] of Object.entries(basis.openings)) {
    if (fp === 'unreadable' || now.openings[id] === 'unreadable') out.push(`the evidence basis of opening ${id} could not be read; recheck it`);
    else if (fp === 'inadmissible-source' || now.openings[id] === 'inadmissible-source') out.push(`opening ${id} has invalidated, expired, contradicted or otherwise inadmissible source evidence; recheck the card`);
    else if (!fp.startsWith('card-v3:')) out.push(`the recorded basis of opening ${id} predates current claim-source binding; recheck it`);
    else if (now.openings[id] !== fp) out.push(`the record of opening ${id} (its card, facts, provenance or agreements) changed since publication`);
  }
  let quantEvidence: string | undefined;
  if (basis.quantProjectId && basis.quantEvidence) {
    const { revisionEvidenceFingerprint } = await import('./revisionModel.ts');
    quantEvidence = await revisionEvidenceFingerprint(basis.quantProjectId);
    if (quantEvidence !== basis.quantEvidence) out.push('the quantitative evidence or source validity changed since the exact-plan forecast');
  }
  if (observed) observed.digest = sha256(canonicalJson({ basis, current: now, quantEvidence }));
  return out;
}

/** Publish the current revision as the goal's one plan, or say exactly what still stops it. */
export async function finalizePlan(input: { goalId: string; revisionId: string; actor: PlanExecutor }) {
  const state = await planningState(input.goalId);
  const blockers: string[] = [];
  if (!state.contract) blockers.push('no goal contract');
  if (!state.current || state.current.revisionId !== input.revisionId) blockers.push(`revision ${input.revisionId} is not the current revision (${state.current?.revisionId ?? 'none'})`);
  const rev = state.current;
  if (state.contractEpochProblem) blockers.push(state.contractEpochProblem);
  if (!state.currentCheck) blockers.push('the revision has no recorded check');
  else if (state.currentCheck.problems.length) blockers.push(`the revision still has ${state.currentCheck.problems.length} check problem(s): ${state.currentCheck.problems.map((p) => p.code).join(', ')}`);
  if (state.currentCheck) {
    if (state.currentCheck.digest !== rev?.digest || state.currentCheck.contractDigest !== state.contract?.digest) blockers.push('the check does not bind this exact revision and current contract');
    if (!state.currentCheck.basis) blockers.push('the check predates evidence snapshots; resubmit for a current check');
    else blockers.push(...await basisChanges(input.goalId, state.currentCheck.basis, rev ?? undefined, !!state.currentCheck.brain?.financial?.revisionForecast));
    if (rev && state.currentCheck.brain?.financial?.status === 'ACCEPTED' && state.currentCheck.brain.financial.revisionForecast) {
      const live = await withExecutors(rev.steps, rev.strategy.opportunityIds, await fulfilmentOf(rev.strategy.opportunityIds), rev.execution);
      if (fingerprint(live.map((s) => s.executor)) !== fingerprint(rev.steps.map((s) => s.executor))) blockers.push('execution capability changed since the exact-plan forecast; resubmit for a current check');
    }
  }
  // Keep arithmetic a diagnostic until a distinct authenticated reviewer has judged this precise saved check.
  // A checked experiment can still be published as such; a financial/starter qualification cannot.
  const { requiredProbabilityFor } = await import('../goals/plan.ts');
  const evaluatedQualification = rev && state.contract ? financialQualification({ revision: rev, check: state.currentCheck, targetCents: state.contract.terms.targetCents, required: await requiredProbabilityFor(input.goalId, state.contract) }) : null;
  const refused = await refusedPasses(input.goalId);
  const active = rev ? (evaluatedQualification?.qualifies ? checkedIndependentReviews(state.reviews, rev, state.currentCheck, refused) : activeIndependentReviews(state.reviews.filter((r) => r.revisionDigest === rev.digest && r.revisionId === rev.revisionId), rev.author)) : [];
  for (const dissent of active.filter((r) => r.verdict === 'REVISE')) blockers.push(`unresolved independent review by ${principalOf(dissent.reviewer.id)}: ${dissent.reasons.slice(0, 240)}`);
  // Release 03: a PASS the instruction gate refused when it was recorded carries no approval here either.
  for (const r of active.filter((x) => x.verdict === 'PASS' && refused.has(`${x.revisionId}|${x.at}`))) blockers.push(`the independent PASS by ${principalOf(r.reviewer.id)} was refused by the instruction gate when recorded; it approves nothing`);
  const review = active.filter((r) => r.verdict === 'PASS' && !refused.has(`${r.revisionId}|${r.at}`)).pop() ?? null;
  if (!review) blockers.push(evaluatedQualification?.qualifies ? 'no independent PASS of the latest exact saved check; read the check and review it again (an author review is not independent)' : 'no independent PASS review of this exact revision; an author review is not independent');
  else {
    const { reviewProblem } = await import('../../domain/planReady.ts');
    const why = reviewProblem(review, rev!.digest, null);
    if (why) blockers.push(why);
    if (review.verdict !== 'PASS') blockers.push(`the review verdict is ${review.verdict}`);
  }
  // Failure memory, COMPLETION: bound to the current objective (R08/R30), and no accepted evidence left unconsumed (R07).
  await (await import('../failureMemory/cycles.ts')).planningCompletion(input.goalId, state.contract ? ((await liveGoal(input.goalId)).target?.projectId ?? null) : null, { blockers, revisionPresent: !!rev, openings: rev?.strategy.opportunityIds ?? [] });
  // Instruction fidelity, COMPLETION: the plan is judged against the governing owner intent — its twelve structural
  // rules, and no proxy (approval, conditional experiment, posted price, assistant authorship claimed as Brain's).
  let intentDecision: Awaited<ReturnType<Awaited<ReturnType<typeof fidelity>>['intentGate']>> | null = null;
  if (rev && state.contract) {
    const { finalizationClaim } = await import('../intent/planning.ts');
    const qualifiesNow = evaluatedQualification?.qualifies === true;
    intentDecision = await (await fidelity()).intentGate({ cycle: 'PLANNING', entryPoint: 'COMPLETION', operation: 'finalize_plan', goalId: input.goalId }, finalizationClaim(rev, state.contract, { checkProblems: state.currentCheck?.problems.length ?? null, reviewPassed: !!review, qualifies: qualifiesNow })).catch(() => null);
    if (!intentDecision) blockers.push('the instruction-fidelity gate could not be read; a plan is not finalized unjudged');
    else for (const v of intentDecision.violations) blockers.push(`instruction fidelity (${intentDecision.intent?.intentId ?? 'no intent'} v${intentDecision.intent?.version ?? '-'}): ${v.code} — ${v.detail}`);
    // A contract bound to a superseded intent version governs nothing: re-establish it against the current one first.
    const block = await (await fidelity()).reportIntentBlock(input.goalId).catch(() => null);
    for (const b of (block?.bound ?? []).filter((x) => x.state === 'STALE' && x.ref.startsWith(`goal-contract:${input.goalId}:v${state.contract?.version ?? 0}`))) blockers.push(`instruction fidelity: the contract is bound to a superseded intent (${b.reason}); re-establish it`);
    // The independent audit (E) runs on every finalization the gate passed, from the owner's words and the stored
    // requirements; its findings are routed (DETECTED → investigation → the improvement loop) to the component that owns
    // the defective interpretation.
    // The referee at COMPLETION (release 02): the revision must carry the governing intent, optimize the owner's outcome,
    // and demonstrate it. Only ACCEPTED publishes; REJECTED names the exact first divergence and blocks.
    const refVerdict = await (await fidelity()).referee({ cycle: 'PLANNING', entryPoint: 'COMPLETION', operation: 'finalize_plan', goalId: input.goalId, stage: 'COMPLETION' }, { kind: 'PLAN', ref: (await fidelity()).refereeRef.plan(input.goalId, rev.revisionId), carries: await revisionIntentStamp(input.goalId, rev.revisionId), claim: finalizationClaim(rev, state.contract, { checkProblems: state.currentCheck?.problems.length ?? null, reviewPassed: !!review, qualifies: qualifiesNow }), optimizes: (await import('../../domain/instructionFidelity.ts')).milestoneOf(`${rev.strategy.title}. ${rev.strategy.why}`) ?? 'PLAN_FINAL' }).catch(() => null);
    if (!refVerdict) blockers.push('instruction referee: no verdict could be reached; a plan is not finalized unjudged');
    else if (refVerdict.verdict === 'REJECTED' && refVerdict.firstDivergence) blockers.push(`instruction referee REJECTED (first divergence at ${refVerdict.firstDivergence.stage}): ${refVerdict.firstDivergence.code} — ${refVerdict.firstDivergence.detail}`);
    // The planning evaluator is subordinate: a plan is not finalized by an evaluator the referee finds is not applying
    // the owner-authorized definition of structural soundness.
    const evaluator = await (await fidelity()).refereePlanningEvaluator({ record: false }).catch(() => null);
    if (!evaluator) blockers.push('instruction referee: the planning evaluator could not be judged; a plan is not finalized by an unjudged evaluator');
    else if (evaluator.verdict === 'REJECTED') blockers.push(`instruction referee REJECTED the planning evaluator: ${evaluator.firstDivergence?.code} — ${evaluator.firstDivergence?.detail}`);
    if (intentDecision?.verdict === 'PASS') await (await fidelity()).auditAndRoute({ cycle: 'PLANNING', entryPoint: 'COMPLETION', operation: 'finalize_plan', goalId: input.goalId }, { kind: 'PLAN', ref: `revision:${rev.revisionId}`, components: [PLANNING_EVENTS.final], claim: finalizationClaim(rev, state.contract, { checkProblems: state.currentCheck?.problems.length ?? null, reviewPassed: !!review, qualifies: qualifiesNow }) }).catch(() => null);
  }
  if (blockers.length || !rev || !review || !state.contract) return { published: false as const, blockers, intent: intentDecision ? { ...intentDecision.intent, verdict: intentDecision.verdict, structural: intentDecision.structural } : null };
  // Publish against the evidence actually checked, never a newly blessed snapshot.
  const basis = state.currentCheck!.basis!;
  /*
   * The owner's financial-success requirement (2026-11-28): checked and independently reviewed is not "meets the goal".
   * A revision is delivered as the goal's plan only when Brain's own acceptance, recorded with this revision's check,
   * evaluated exactly these openings as a whole plan with no gap — and, only where the owner's words require a likelihood
   * (`requiredProbabilityFor`; F-04), with a defensible probability at least that. Without one, the probability is reported.
   * Anything else is still stored and published — an experiment, a conditional test or a finding — but is labelled as
   * not qualifying, so nothing presents it as the finished plan.
   */
  const qualification: FinancialQualification = evaluatedQualification!;
  const { producerOf } = await import('../intent/planning.ts');
  const detail = { revisionId: rev.revisionId, digest: rev.digest, contractDigest: state.contract.digest, plan: rev, review, basis, qualification, producer: producerOf(rev), intent: intentDecision?.intent ?? null, at: new Date().toISOString() };
  const summary = qualification.qualifies && state.contract.terms.targetCents === null
    ? `Published starter plan ${rev.revisionId}: checked, independently reviewed and executable; the owner set no numerical target, so no reach is claimed`
    : qualification.qualifies
    ? qualification.required === null
      ? `Published qualifying plan ${rev.revisionId}: structurally sound with every input evidenced; Brain's lower bound ${qualification.probability?.lowerBound ?? 'n/a'} is reported (the goal requires no likelihood)`
      : `Published qualifying plan ${rev.revisionId}: Brain's lower bound ${qualification.probability!.lowerBound} meets the required ${qualification.required}`
    : `Published ${rev.stance} revision ${rev.revisionId} as an experiment, NOT a plan that meets the goal: ${qualification.reasons[0] ?? 'not qualified'}`;
  // Who constructed it is part of what is published: an assistant-written plan Brain checked is not Brain's plan (P09).
  const authored = detail.producer === 'BRAIN' ? 'constructed by Brain' : `constructed by ${detail.producer === 'OWNER' ? 'the owner' : 'an assistant session'} and checked by Brain`;
  // Completion/referee/qualification reads can outlive the generation they evaluated. Recheck the captured
  // generation against the complete scoped contract chain after those awaits, for experiments and qualifying plans.
  // The authority read and append share the existing workstream's row lock
  // with native contract and withdrawal appends. Do not hold it through
  // referee/model calls, continuation or artifact binding.
  let appendedFinalId: string | null = null;
  const lateEpochProblem = await serializePlanningAuthority(input.goalId, async () => {
    const problem = await revisionContractEpochProblem(input.goalId, rev, state.contract);
    if (problem) return problem;
    // Match the durable check/revision and active independent review after acquiring the writer lock.
    const lockedRev = (await revisions(input.goalId)).at(-1);
    const lockedCheck = (await events(input.goalId, PLANNING_EVENTS.check)).map(checkedEvent).filter(c => c.revisionId === rev.revisionId).at(-1);
    if (lockedRev?.revisionId !== rev.revisionId || lockedRev.digest !== rev.digest || !lockedCheck || lockedCheck.checkId !== state.currentCheck?.checkId) return 'revision or exact check changed before publication';
    const rows = await events(input.goalId, PLANNING_EVENTS.review);
    const lockedReviews = rows.map(recordedReview);
    const refusedNow = refusedPassesFrom(rows);
    const activeNow = qualification.qualifies
      ? checkedIndependentReviews(lockedReviews, rev, lockedCheck, refusedNow)
      : activeIndependentReviews(lockedReviews.filter(r => r.revisionId === rev.revisionId && r.revisionDigest === rev.digest), rev.author);
    if (activeNow.some(r => r.verdict === 'REVISE' || (r.verdict === 'PASS' && refusedNow.has(`${r.revisionId}|${r.at}`))) || !activeNow.some(r => r.verdict === 'PASS' && r.reviewer.id === review.reviewer.id && r.reviewer.kind === review.reviewer.kind && r.author.id === review.author.id && r.author.kind === review.author.kind && r.checkId === review.checkId && r.at === review.at && !refusedNow.has(`${r.revisionId}|${r.at}`))) return 'independent review changed before publication';
    appendedFinalId = (await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.final, summary: `${summary} (${authored})`, detail, actorRef: actorOf(input.actor) })).id;
    return null;
  }).catch(() => 'the planning authority lock or durable publication could not be verified');
  if (lateEpochProblem) return { published: false as const, blockers: [`contract authority changed or could not be verified before publication: ${lateEpochProblem}`], intent: intentDecision ? { ...intentDecision.intent, verdict: intentDecision.verdict, structural: intentDecision.structural } : null };
  /*
   * Publication is a point in the work, never its end (owner's brief, 2026-11-29): neither a published experiment nor a
   * qualifying plan completes the goal's search here. What is still useful is queued, and the result says what it is.
   */
  const next = await continuePlanning(input.goalId).catch(() => null);
  await (await fidelity()).bindArtifact('PLAN', `final:${input.goalId}:${rev.revisionId}`).catch(() => null);
  // FINAL is durable historical evidence, not a promise that it is still the current plan.
  // Continuation and the provenance binding above await other work; a withdrawal, newer
  // revision or changed condition can commit in that interval. Do not hand back an old
  // qualifying result when the actual current-plan reader no longer recognizes it.
  const latest = await planningState(input.goalId, { resumePending: false }).catch(() => null);
  const currentFinal = latest?.final;
  if (!currentFinal || !appendedFinalId || latest?.currentFinalEventId !== appendedFinalId || currentFinal.revisionId !== detail.revisionId || currentFinal.digest !== detail.digest || currentFinal.contractDigest !== detail.contractDigest || currentFinal.at !== detail.at) {
    const blockers = !latest ? ['current publication could not be verified after FINAL']
      : latest.staleBecause.length ? latest.staleBecause
      : ['a newer publication or revision replaced this FINAL before the result was returned'];
    // A stale withdrawal observed during continuation already queued the current replan.
    // When the change arrived later, recompute through the same idempotent continuation
    // owner rather than return its now-obsolete proposed stop or queue a new producer.
    const stale = latest?.staleFinal;
    const replanKey = stale ? `replan:${stale.revisionId}:${digestOf(latest.staleFinalBasisDigest ? { because: latest.staleBecause, basis: latest.staleFinalBasisDigest } : latest.staleBecause)}` : null;
    const alreadyReplanned = replanKey && next?.continuation.actions?.some((action) => action.key === replanKey);
    const replanning = !latest ? null : alreadyReplanned ? next : await continuePlanning(input.goalId).catch(() => null);
    return { published: false as const, qualifies: false as const, historicalPublication: true as const,
      historicalFinal: { revisionId: detail.revisionId, digest: detail.digest, contractDigest: detail.contractDigest, at: detail.at },
      blockers, continuation: replanning?.continuation ?? null };
  }
  return { published: true as const, qualifies: latest.satisfiesGoal, final: { ...detail, qualification: currentFinal.qualification ?? detail.qualification }, continuation: next?.continuation ?? null };
}

/** The independent review of the goal's published (or current) revision, for the readiness owner. */
export async function sessionReviewFor(goalId: string): Promise<{ review: PlanReview | null; planDigest: string | null }> {
  const state = await planningState(goalId).catch(() => null);
  if (!state?.current) return { review: null, planDigest: null };
  const rev = state.final?.plan ?? state.current;
  if (state.staleCheckBecause.length || state.staleFinal?.revisionId === rev.revisionId) return { review: null, planDigest: rev.digest };
  const active = activeIndependentReviews(state.reviews.filter((r) => r.revisionDigest === rev.digest && r.revisionId === rev.revisionId), rev.author);
  // Release 03: a refused PASS is not an independent review of the plan (`refusedPasses`).
  const refused = await refusedPasses(goalId);
  const counted = active.map((r) => (r.verdict === 'PASS' && refused.has(`${r.revisionId}|${r.at}`) ? { ...r, verdict: 'REVISE' as PlanReview['verdict'], reasons: `refused by the instruction gate when recorded (the plan it approved is structurally incomplete): ${r.reasons}` } : r));
  return { review: counted.find((r) => r.verdict === 'REVISE') ?? counted.filter((r) => r.verdict === 'PASS').pop() ?? counted.pop() ?? null, planDigest: rev.digest };
}

/**
 * The known critical structural defects of a revision: what the instruction gate refused when an independent reviewer
 * passed it (null: no refused PASS on it). The codes are the gate's own violations, so a repair is judged on the same terms.
 */
export async function refusedPassDefects(goalId: string, revisionId: string): Promise<{ revisionId: string; codes: string[]; detail: string } | null> {
  const refused = (await events(goalId, PLANNING_EVENTS.review)).filter((e) => {
    const r = e.detail['review'] as PlanReview | undefined;
    return r?.revisionId === revisionId && r.verdict === 'PASS' && (e.detail['intent'] as { verdict?: string } | null | undefined)?.verdict === 'REFUSE';
  });
  if (!refused.length) return null;
  const violations = refused.flatMap((e) => ((e.detail['intent'] as { violations?: { code: string; detail: string }[] } | null)?.violations ?? []));
  const codes = [...new Set(violations.map((v) => v.code))];
  return { revisionId, codes: codes.length ? codes : ['REVIEW_APPROVAL_REFUSED'], detail: violations.map((v) => `${v.code}: ${v.detail}`).join('; ').slice(0, 600) || 'the instruction gate refused the reviewer approval as evidence of a sound plan' };
}

/** Reviews recorded as PASS that the instruction gate refused (a structurally incomplete plan approved), keyed `revisionId|at`. */
export async function refusedPasses(goalId: string): Promise<Set<string>> {
  return refusedPassesFrom(await events(goalId, PLANNING_EVENTS.review));
}

function refusedPassesFrom(rows: Awaited<ReturnType<typeof events>>): Set<string> {
  return new Set(rows
    .filter((e) => (e.detail['review'] as PlanReview | undefined)?.verdict === 'PASS' && (e.detail['intent'] as { verdict?: string } | null | undefined)?.verdict === 'REFUSE')
    .map((e) => `${(e.detail['review'] as PlanReview).revisionId}|${(e.detail['review'] as PlanReview).at}`));
}

/** Link an opening the session relies on (e.g. one filed by discovery) to the goal, so context and checks see it. */
export async function linkOpening(input: { goalId: string; opportunityId: string; actor: PlanExecutor; why: string }) {
  await liveGoal(input.goalId);
  if (!(await getOpportunity(input.opportunityId))) throw new PlanningRefusal(`no opening ${input.opportunityId}`, 'goal:read');
  await linkWorkstream({ workstreamId: input.goalId, kind: 'OPPORTUNITY', ref: input.opportunityId, relation: 'SOURCE', label: 'session-linked opening', detail: { origin: 'SESSION_PLANNING', why: input.why }, recordedBy: 'BRAIN', recordedByUserId: null });
}

// -------------------------------------------------------------------------------- continuation

/*
 * After a NO_PLAN finding, a completed review or a published experiment the goal's planning work is inspected, never
 * ended (owner's brief, 2026-11-29). `planningContinuation` reads what is left (`planningContinuationOf`: openings no
 * revision weighed or rejected, parked questions, pending reviews and verifications, authority the finding waits on, a
 * stale plan) and `continuePlanning` queues it through the owners that already run it: a question through the research
 * owner (`startNeedWork`, the standing grant decides), the session's own work as one goal-scoped item on the work queue
 * (PLAN_CONTINUE, in the same one-item bin a review rides), and a proposed stop as a PLAN_REVIEW item an independent
 * reviewer must answer before the stop is final. Every queued action is recorded with what it should resolve, so an
 * action that ran on unchanged inputs and resolved nothing is exhausted, never queued again.
 */

/** The queue's work type for the planning work a continuation leaves for a session: one item per set of actions. */
export const PLAN_CONTINUE_WORK = 'PLAN_CONTINUE';
/** The actions a planning session performs (by a revision, a route or research it records); the rest have their own owners. */
const SESSION_ACTIONS = new Set(['CONSTRUCT_PLAN', 'EVALUATE_OPENING', 'EVALUATE_ALTERNATIVE', 'COMPARE_ARRANGEMENT', 'REVISE_ON_AUTHORITY', 'REPLAN_STALE', 'ANSWER_STOP_OBJECTION', 'REPAIR_STRUCTURE']);
/** The commercial action each owner-only request waits on (`COMMERCIAL_ACTIONS`); null when no authority row can grant it. */
const AUTHORITY_ACTION: Record<string, string | null> = { AUTHORIZE_CONTACT: 'CONTACT_BUYER', AUTHORIZE_SPEND: 'SPEND_FROM_ALLOWANCE', PAID_TEST: 'RUN_PAID_TEST', CREDENTIAL: null, CHANGE_GOAL: null };

const CONTINUE_INSTRUCTIONS =
  'Planning work a goal still has after a finding, a review or a publication. Read brain_planning_state for goalId: its `continuation` ' +
  'lists each action this item carries (payload.actions) with what it should resolve. Weigh each listed opening in a revision (chain or ' +
  'strategy) or set it aside in `excluded` with an evidence-backed reason; file each listed alternative as a route ' +
  '(brain_planning_admit_routes) or state why it is not pursued; where the alternatives are only the strategy\'s offer through other ' +
  'channels, weigh an opening of a materially different arrangement or record why none is relevant; revise on an authority now ' +
  'granted; re-plan a stale plan; repair each structural defect a REPAIR_STRUCTURE action names (the gate refused a reviewer\'s PASS ' +
  'for it) in a new revision; for CONSTRUCT_PLAN (no revision yet) state the contract from the owner\'s words with ' +
  'brain_planning_contract (null for every term the owner did not set), run brain_planning_run_brain, research the decisive unknowns and ' +
  'build the first revision on published evidence. Submit the ' +
  'revision with brain_planning_submit_revision, then brain_complete_work. Planning authority only: never spend, contact anyone or ' +
  'change the goal. Repeating an earlier attempt on unchanged evidence is not progress: say what is different.';

const STOP_REVIEW_INSTRUCTIONS =
  'Challenge a proposed stop of a goal\'s planning. Read brain_planning_state for goalId: `continuation` names the stop (stopKey) and ' +
  'every action it judged exhausted, with why. Look for what would still be useful — a promising opening nobody weighed, a question ' +
  'that can be asked a different way, a calculation not run, an authority already granted — and record brain_planning_review with ' +
  'stop_key and verdict PASS (nothing useful is left) or REVISE (name what is, with its evidence); then brain_complete_work. The ' +
  'author of the revision may not review its stop: release the item if that is you.';

interface PlanningItem { id: string; workType: string; state: string; correlation: string | null; payload: Record<string, unknown>; createdAt: string }

async function planningItems(goalId: string, projectId: string): Promise<PlanningItem[]> {
  const { getDb } = await import('../../db/database.ts');
  const rows = await getDb().all<{ id: string; work_type: string; state: string; correlation_id: string | null; payload: unknown; created_at: string }>(
    `SELECT id, work_type, state, correlation_id, payload, created_at FROM work_items WHERE project_id = ? AND work_type IN (?, ?, ?)`,
    [projectId, PLAN_REVIEW_WORK, PLAN_VERIFY_WORK, PLAN_CONTINUE_WORK],
  );
  return rows
    .map((r) => ({ id: r.id, workType: r.work_type, state: r.state, correlation: r.correlation_id, payload: (typeof r.payload === 'string' ? JSON.parse(r.payload || '{}') : (r.payload ?? {})) as Record<string, unknown>, createdAt: r.created_at }))
    .filter((r) => r.payload['goalId'] === goalId);
}

const isOpen = (i: PlanningItem) => i.state === 'QUEUED' || i.state === 'LEASED';
const stopCorrelation = (goalId: string, stopKey: string, round: number) => `plan-stop:${goalId}:${stopKey}:${round}`;

/** Each earlier queued action and its outcome, read from the goal's own continuation record and the queue's rows. */
function attemptsOf(records: Record<string, unknown>[], items: PlanningItem[]): ContinuationFacts['attempts'] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: ContinuationFacts['attempts'] = [];
  for (const d of records) {
    if (d['phase'] !== 'QUEUED') continue;
    const item = typeof d['itemId'] === 'string' ? byId.get(d['itemId']) : undefined;
    // A superseded (cancelled) item ran nothing, so it is no attempt.
    if (item && item.state !== 'CANCELLED') {
      for (const a of (d['actions'] as { key: string }[] | undefined) ?? []) out.push({ key: a.key, ref: item.id, terminal: !isOpen(item), outcome: `item ${item.state.toLowerCase()}` });
    }
    for (const r of (d['research'] as { key: string; needId: string; outcome: string; reason?: string; candidateId?: string }[] | undefined) ?? []) {
      out.push({ key: r.key, ref: r.candidateId ?? r.needId, terminal: r.outcome === 'REFUSED', outcome: r.outcome === 'REFUSED' ? `refused by the research owner: ${r.reason ?? 'no reason given'}` : r.outcome === 'DIVE' ? "the opening's deep dive owns it" : 'research allocated' });
    }
  }
  return out;
}

/*
 * The judge sweep on its own, for every goal with a queued review or verification item: cancel the moot ones, move the
 * stranded ones. `continuePlanning` runs it too, but the goal tick skips `continuePlanning` while the database sheds
 * (§63), and production sheds for hours (2026-12-01: four moot PLAN_VERIFY items stayed QUEUED six hours after the fix
 * shipped, the continuation last run 06:09). This is one indexed read plus a few rows per stranded item — it removes
 * work rather than adding it — so the tick runs it under pressure as well, at most every JUDGE_SWEEP_MS.
 */
export const JUDGE_SWEEP_MS = 5 * 60 * 1000;
let lastJudgeSweep = 0;
export async function sweepPlanningJudges(now: Date = new Date()): Promise<{ cancelled: string[]; reissued: string[] }> {
  if (now.getTime() - lastJudgeSweep < JUDGE_SWEEP_MS) return { cancelled: [], reissued: [] };
  lastJudgeSweep = now.getTime();
  const { getDb } = await import('../../db/database.ts');
  const rows = await getDb().all<{ project_id: string; payload: unknown }>(
    `SELECT project_id, payload FROM work_items WHERE work_type IN (?, ?) AND state = 'QUEUED'`,
    [PLAN_VERIFY_WORK, PLAN_REVIEW_WORK],
  );
  const pairs = new Map<string, string>();
  for (const r of rows) {
    const p = (typeof r.payload === 'string' ? JSON.parse(r.payload || '{}') : (r.payload ?? {})) as { goalId?: string };
    if (p.goalId) pairs.set(p.goalId, r.project_id);
  }
  const out = { cancelled: [] as string[], reissued: [] as string[] };
  for (const [goalId, projectId] of pairs) {
    out.cancelled.push(...(await closeJudgedVerifications(goalId, projectId).catch(() => [])));
    out.reissued.push(...(await reissueStrandedJudges(goalId, projectId).catch(() => [])));
  }
  return out;
}

/** How many times one review or verification item is moved to a fresh bin before it is left to a person. */
// Three, because a re-issue can land while the defect that stranded the item is still deployed: production, 2026-12-01,
// the first re-issue of each verify bin was spent in sixteen minutes on verifiers that could not read the claims
// (brain_planning_context cut to its first questions), before the need_id read that answers it shipped.
export const MAX_JUDGE_REISSUES = 3;

/*
 * A review or verification item whose bin ended without it is stranded: the item stays QUEUED, continuation counts it
 * as pending, and no worker can be handed it, because the bin that carries it is terminal. Production, 2026-12-01 (goal
 * wst_2e937999ee3e4a83a7bb): six PLAN_VERIFY items sat a day after their bins used all six attempts NEEDS_HUMAN — the
 * attempts spent on the researcher's own sessions being fired at them and turned away (since fixed at the lease and the
 * fire). Each such item moves to a fresh bin with the same independence; the old bin keeps its history, the move is a
 * PLANNING_CONTINUATION event, and an item is moved at most MAX_JUDGE_REISSUES times.
 */
export async function reissueStrandedJudges(goalId: string, projectId: string): Promise<string[]> {
  const { getDb } = await import('../../db/database.ts');
  const rows = await getDb().all<{ id: string; work_type: string; payload: unknown; bin_id: string; title: string }>(
    `SELECT w.id, w.work_type, w.payload, w.bin_id, b.title FROM work_items w JOIN bins b ON b.id = w.bin_id
      WHERE w.project_id = ? AND w.work_type IN (?, ?) AND w.state = 'QUEUED' AND b.state IN ('NEEDS_HUMAN', 'CANCELLED', 'FAILED')`,
    [projectId, PLAN_VERIFY_WORK, PLAN_REVIEW_WORK],
  );
  if (!rows.length) return [];
  const prior = (await events(goalId, PLANNING_EVENTS.continuation)).map((e) => e.detail).filter((d) => d['phase'] === 'REISSUED');
  const moved: string[] = [];
  for (const row of rows) {
    const p = (typeof row.payload === 'string' ? JSON.parse(row.payload || '{}') : (row.payload ?? {})) as Record<string, unknown>;
    if (p['goalId'] !== goalId) continue;
    const times = prior.filter((d) => d['itemId'] === row.id).length;
    if (times >= MAX_JUDGE_REISSUES) continue;
    const independentOf = String((row.work_type === PLAN_VERIFY_WORK ? p['researcherPrincipal'] : p['authorPrincipal']) ?? '') || null;
    const binId = await reviewBin({ goalId, projectId, title: `${row.title.replace(/ \(re-issued.*\)$/, '')} (re-issued ${times + 1})`, instructions: row.work_type === PLAN_VERIFY_WORK ? VERIFY_INSTRUCTIONS + (await (await fidelity()).governing().then((i) => (i ? reviewIntentSection(i) : '')).catch(() => '')) : String(p['instructions'] ?? VERIFY_INSTRUCTIONS), independentOf });
    const now = new Date().toISOString();
    const changed = await getDb().run(`UPDATE work_items SET bin_id = ?, updated_at = ? WHERE id = ? AND bin_id = ? AND state = 'QUEUED'`, [binId, now, row.id, row.bin_id]);
    if (!changed.changes) continue;
    await recordWorkstreamEvent({
      workstreamId: goalId,
      kind: PLANNING_EVENTS.continuation,
      summary: `${row.work_type} ${row.id} moved from terminal bin ${row.bin_id} to ${binId} (re-issue ${times + 1} of ${MAX_JUDGE_REISSUES})`,
      detail: { phase: 'REISSUED', itemId: row.id, fromBin: row.bin_id, toBin: binId, reissue: times + 1 },
      actorRef: 'session-planning',
    });
    moved.push(row.id);
  }
  return moved;
}

/** The research funnel's pass record (`FUNNEL_EVENT` in `researchOperation.ts`), named here so planning does not load research. */
const FUNNEL_PASS_EVENT = 'RESEARCH_FUNNEL_PASS';

/** Each opening research's funnel handed to planning for this goal (a pass's `ready`), once, at its first handoff. */
export async function handedOpenings(goalId: string): Promise<ReturnType<typeof handedOver>> {
  const passes = (await workstreamEventsOfKind(goalId, FUNNEL_PASS_EVENT, SINCE_EVER, 200)).map((e) => ({
    at: String((e.detail as { at?: unknown }).at ?? e.createdAt),
    ready: Array.isArray(e.detail['ready']) ? (e.detail['ready'] as unknown[]).filter((x): x is string => typeof x === 'string') : [],
    // The stage research handed each over at (`readinessStage` over its engine card, the definition planning applies).
    handoff: Array.isArray(e.detail['handoff']) ? (e.detail['handoff'] as Array<{ opportunityId: string; stage?: string | null }>) : [],
  }));
  return handedOver(passes);
}

/**
 * Record planning's decision on each opening research handed over that has no current decision (ADOPTED, REJECTED,
 * DEFERRED, UNCHANGED_JUSTIFIED, with its reason), read from the current revision and Brain's planner's exclusions.
 * Idempotent: an unchanged decision is not recorded again. Returns what it recorded.
 */
export async function recordHandoffDecisions(goalId: string): Promise<HandoffDecision[]> {
  const handed = await handedOpenings(goalId);
  if (!handed.length) return [];
  const current = (await revisions(goalId)).at(-1) ?? null;
  const run = await latestBrainSummary(goalId);
  const ruledOut = new Map((run?.excluded ?? []).map((x) => [x.opportunityId, x.reason]));
  const recorded = (await events(goalId, PLANNING_EVENTS.handoff)).map((e) => e.detail as unknown as HandoffDecision);
  /*
   * Release 05: accepting research's handoff is a planning decision under the governing objective. Every decision is
   * bound to the governing intent it was made under; with that intent unreadable nothing is decided (the handoffs stay
   * undecided, the dependency is recorded and routed, and the next continuation decides them). An opening is ADOPTED
   * only into a revision that carries the current intent: a revision under a superseded or missing stamp is referred to
   * the instruction referee, and what it holds is DEFERRED with the referee's reason — never adopted by default.
   */
  const governing = await (await fidelity()).intentHeaders().then((h) => h.governing).catch(() => null);
  if (!governing) {
    const reason = 'the governing planning objective could not be read; research handoffs stay undecided until it can';
    // Recorded once per outage, not on every continuation pass (the hold history other readers page through stays legible).
    const lastHold = (await events(goalId, PLANNING_EVENTS.held)).filter((e) => e.detail['operation'] === 'record_handoff_decisions').pop();
    if (lastHold && lastHold.detail['reason'] === reason) return [];
    await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_EVENTS.held, summary: `Held record_handoff_decisions: ${reason}`, detail: { operation: 'record_handoff_decisions', reason, handed: handed.length }, actorRef: 'BRAIN' }).catch(() => null);
    const { reportFailure } = await import('../failureMemory/guard.ts');
    await reportFailure({ cycle: 'PLANNING', entryPoint: 'ACCEPTANCE', goalId, operation: 'record_handoff_decisions', message: reason, resource: 'instruction-referee', workRef: goalId } as never, { mechanismId: 'M-INSTRUCTION-DRIFT' }).catch(() => null);
    return [];
  }
  let all = handoffDecisions({ handed, current, ruledOut, recorded: [] });
  const stamp = current ? await revisionIntentStamp(goalId, current.revisionId) : null;
  // A revision the instruction gate held at submission adopts nothing either, whatever its stamp (release 05).
  const heldAtSubmit = current ? instructionDefects(current.revisionId, (await planningState(goalId).catch(() => null))?.currentCheck) : null;
  const unbound = !!current && (!stamp || stamp.intentId !== governing.intentId || stamp.digest !== governing.digest);
  if (heldAtSubmit) all = all.map((d) => (d.decision === 'ADOPTED' ? { ...d, decision: 'DEFERRED' as const, reason: `not adopted: the revision that would adopt it was held by the instruction gate — ${heldAtSubmit.detail}`.slice(0, 600) } : d));
  const deferAdoption = (reason: string) => all.map((d) => (d.decision === 'ADOPTED' ? { ...d, decision: 'DEFERRED' as const, reason } : d));
  if (unbound && all.some((d) => d.decision === 'ADOPTED')) {
    const tentative = newHandoffDecisions(deferAdoption('held by the instruction referee'), recorded);
    if (tentative.some((d) => d.decision === 'DEFERRED' && all.find((a) => a.opportunityId === d.opportunityId)?.decision === 'ADOPTED')) {
      const hold = await refereeHold(goalId, 'record_handoff_decisions', 'REVIEW', { kind: 'REVISION', ref: `revision:${goalId}:${current!.revisionId}`, carries: stamp });
      if (hold) all = deferAdoption(`not adopted: the revision that would adopt it is held by the instruction referee — ${hold}`.slice(0, 600));
    } else {
      all = deferAdoption('held by the instruction referee');
    }
  }
  const decided = newHandoffDecisions(all, recorded);
  for (const d of decided) {
    await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_EVENTS.handoff, summary: `Research handoff ${d.opportunityId}${d.stage ? ` (${d.stage})` : ''}: ${d.decision} — ${d.reason}`.slice(0, 400), detail: { ...d, intent: governing }, actorRef: 'brain:session-planning' });
  }
  return decided;
}

/** The decisions that differ from the latest recorded one for their opening (the comparison `handoffDecisions` makes). */
function newHandoffDecisions(all: HandoffDecision[], recorded: HandoffDecision[]): HandoffDecision[] {
  return all.filter((d) => {
    const prior = [...recorded].reverse().find((r) => r.opportunityId === d.opportunityId);
    const sameStage = prior?.stage === undefined || prior.stage === null || d.stage === null || prior.stage === d.stage;
    return !(prior && prior.decision === d.decision && (prior.revisionId ?? null) === d.revisionId && sameStage);
  });
}

/** Planning's latest decision on each handed-over opening, for a report to show research affecting decisions. */
export async function handoffConsumption(goalId: string): Promise<HandoffDecision[]> {
  const latest = new Map<string, HandoffDecision>();
  for (const e of await events(goalId, PLANNING_EVENTS.handoff)) latest.set(String(e.detail['opportunityId']), e.detail as unknown as HandoffDecision);
  return [...latest.values()];
}

/**
 * Cancel this goal's QUEUED verification items whose binding is missing or superseded (release 05). Leased items are left
 * to finish: their acceptance is judged by the referee at `verifyResearch`. Nothing happens while the governing intent
 * cannot be read (the dependency is held elsewhere). Returns the cancelled ids.
 */
export async function retireUnboundVerifications(goalId: string): Promise<string[]> {
  const governing = await (await fidelity()).governing().catch(() => null);
  if (!governing) return [];
  const goal = await liveGoal(goalId);
  const projectId = goal.target?.projectId ?? goal.projectId ?? null;
  if (!projectId) return [];
  const { getDb } = await import('../../db/database.ts');
  const { cancelWork } = await import('../../repos/workQueue.ts');
  // Continuation items too (2026-12-02, production `planning enforce`: two PLAN_CONTINUE items with no binding stayed
  // QUEUED, since the continuation's own cleanup is skipped when a goal has no stop point). A cancelled item is no
  // attempt (`attemptsOf`), so its actions are re-dispatched under the governing intent on the next pass.
  const rows = await getDb().all<{ id: string; work_type: string; payload: unknown }>(`SELECT id, work_type, payload FROM work_items WHERE project_id = ? AND work_type IN (?, ?) AND state = 'QUEUED'`, [projectId, PLAN_VERIFY_WORK, PLAN_CONTINUE_WORK]);
  const cancelled: string[] = [];
  for (const row of rows) {
    const p = (typeof row.payload === 'string' ? JSON.parse(row.payload || '{}') : (row.payload ?? {})) as { goalId?: string; needId?: string; ownerIntent?: { digest?: string; intentId?: string; version?: number } | null };
    if (p.goalId !== goalId) continue;
    const carried = p.ownerIntent?.digest ?? null;
    if (carried === governing.digest) continue;
    const reason = `handed out under ${carried ? `${p.ownerIntent?.intentId ?? 'an intent'} v${p.ownerIntent?.version ?? '?'}` : 'no governing intent'}; ${governing.intentId} v${governing.version} governs now — ${row.work_type === PLAN_CONTINUE_WORK ? 'its actions are re-dispatched under it' : 'the question returns to research under it'}`;
    if ((await cancelWork(row.id, reason)).ok) {
      cancelled.push(row.id);
      await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_EVENTS.held, summary: `Retired ${row.work_type === PLAN_CONTINUE_WORK ? 'continuation' : 'verification'} ${row.id}: ${reason}`.slice(0, 400), detail: { operation: 'retire_unbound_verification', itemId: row.id, needId: p.needId ?? null, carried, governing: { intentId: governing.intentId, version: governing.version, digest: governing.digest } }, actorRef: 'BRAIN' }).catch(() => null);
    }
  }
  return cancelled;
}

/** What the goal's planning still has to do, and whether it continues, waits, is blocked or may stop. */
export async function planningContinuation(goalId: string, read?: Awaited<ReturnType<typeof planningState>>): Promise<PlanningContinuation & { facts: ContinuationFacts; projectId: string | null; authorPrincipal: string | null }> {
  const goal = await liveGoal(goalId);
  const projectId = goal.target?.projectId ?? goal.projectId ?? null;
  // A caller that has just replayed the goal's record passes it, so one request replays it once.
  const state = read ?? await planningState(goalId);
  const current = state.current;
  const items = projectId ? await planningItems(goalId, projectId) : [];
  const open = items.filter(isOpen);
  const authorPrincipal = current ? principalOf(current.author.id) : null;
  // Release 03 (independent audit, finding 1): a PASS the instruction gate refused is a judgment, never a completed review
  // to stop on; the defects it was refused for become the continuation's repair work.
  const refusedOnCurrent = current ? await refusedPassDefects(goalId, current.revisionId) : null;
  const refusedKeys = await refusedPasses(goalId);
  const staleCheck = current && state.staleCheckBecause.length ? { revisionId: current.revisionId, because: state.staleCheckBecause, basisDigest: state.staleCheckBasisDigest ?? undefined } : null;
  const stalePublished = state.staleFinal && current && state.staleFinal.revisionId === current.revisionId ? state.staleFinal : null;
  const staleRevision = !!(staleCheck || stalePublished);
  const reviewed = !staleRevision && !!current && state.reviews.some((r) => r.revisionId === current.revisionId && r.verdict === 'PASS' && principalOf(r.reviewer.id) !== authorPrincipal && !refusedKeys.has(`${r.revisionId}|${r.at}`));
  const judged = !!current && state.reviews.some((r) => r.revisionId === current.revisionId && r.verdict !== 'UNAVAILABLE' && principalOf(r.reviewer.id) !== authorPrincipal);
  const reviewPending = !staleRevision && !judged && !!current && open.some((i) => i.workType === PLAN_REVIEW_WORK && !i.payload['stop'] && i.payload['revisionId'] === current.revisionId);
  // A review dispatch the referee held is not silently dropped (release 03, independent audit finding 4): an outage is
  // retried by `continuePlanning`; a refusal is a structural defect of the revision that the continuation repairs.
  const reviewHold = current && !staleRevision && !judged && !reviewPending && !items.some((i) => i.correlation === reviewCorrelation(current.revisionId)) ? await reviewHoldOf(goalId, current.revisionId) : null;
  // Release 05 (independent evaluation): a revision the instruction gate refused at submission, or could not judge, is
  // never a finding to act on — not a NO_PLAN stop, not an owner-authority request. It is a structural defect the
  // continuation repairs through the existing REPAIR_STRUCTURE route (a revision with no readable stamp cannot pass review
  // either, so both are repaired by a corrected resubmission).
  const instructionHeld = current ? instructionDefects(current.revisionId, state.currentCheck) : null;
  const stopPoint = state.final
    ? state.satisfiesGoal ? 'a published plan that meets the goal' : `a published ${state.final.plan.stance} revision that does not satisfy the goal (an experiment)`
    : stalePublished ? 'a published plan that has gone stale'
      : staleCheck ? 'a checked revision that has gone stale before publication'
      : instructionHeld ? 'a revision with a known structural defect'
      : current?.stance === 'NO_PLAN' ? 'a NO_PLAN finding'
        : reviewed ? 'a completed independent review'
          : reviewPending ? 'a revision awaiting its independent review'
            // Release 03: a revision with a known structural defect (a refused PASS or a refused review dispatch) is a
            // point the continuation must act on — never one where planning silently stops (independent audit, 1 and 4).
            : refusedOnCurrent || (reviewHold && !reviewHold.outage) ? 'a revision with a known structural defect'
              : null;
  const run = await latestBrainSummary(goalId);
  const ruledOut = new Map((run?.excluded ?? []).map((x) => [x.opportunityId, x.reason]));
  const weighed = new Set(current ? [...current.strategy.opportunityIds, ...(current.chain ?? []).map((c) => c.opportunityId)] : []);
  const setAside = new Map((current?.excluded ?? []).map((x) => [x.opportunityId, x.why]));
  const openings: ContinuationFacts['openings'] = [];
  // The openings research handed over are the goal's to weigh too: one no revision weighed is evaluated like its own.
  const handed = (await handedOpenings(goalId)).map((h) => h.opportunityId);
  const accounted = [...new Set([...(await accountForIds(goalId)), ...handed])];
  const openingRows = await openingRecords(accounted).catch(() => new Map<string, OpeningRecord & { opening: CashOpportunity | null }>());
  for (const id of accounted) {
    const record = openingRows.get(id);
    const o = record?.opening ?? null;
    if (!record || !o) continue;
    const { card, agreements, facts } = record;
    openings.push({ opportunityId: id, title: o.title, weighed: weighed.has(id), excludedWhy: setAside.get(id) ?? null, ruledOutBy: ruledOut.get(id) ?? null, fingerprint: fingerprint({ card, agreements, facts }) });
  }
  const { getNeed } = await import('../../repos/cashPortfolio.ts');
  const { researchAlive, MAX_ASKINGS } = await import('../goals/pathResearch.ts');
  const questions: ContinuationFacts['questions'] = [];
  for (const q of await openQuestions(goalId)) {
    const need = await getNeed(q.needId);
    questions.push({ needId: q.needId, opportunityId: q.opportunityId, field: q.field, parked: q.parked, researchAlive: q.parked ? false : await researchAlive(need?.candidateId ?? null), occurrence: need?.occurrence ?? 1, maxAskings: MAX_ASKINGS });
  }
  const pending: ContinuationFacts['pending'] = [];
  for (const i of open) {
    if (i.workType === PLAN_VERIFY_WORK) pending.push({ itemId: i.id, workType: i.workType, subject: String(i.payload['needId'] ?? ''), stop: false });
    else if (i.workType === PLAN_REVIEW_WORK && i.payload['stop'] === true) pending.push({ itemId: i.id, workType: i.workType, subject: `${String(i.payload['stopKey'])}:${Number(i.payload['round'] ?? 0)}`, stop: true });
    // A review that has landed (any independent verdict on the revision) no longer waits, whatever its item's state.
    else if (i.workType === PLAN_REVIEW_WORK && current && !staleRevision && i.payload['revisionId'] === current.revisionId && !judged) pending.push({ itemId: i.id, workType: i.workType, subject: current.revisionId, stop: false });
  }
  let authority: ContinuationFacts['authority'] = null;
  if (current && !staleRevision && !instructionHeld && (current.ownerAction || current.noPlan?.basis === 'MISSING_AUTHORITY')) {
    const kind = current.ownerAction?.kind ?? 'UNNAMED';
    const action = AUTHORITY_ACTION[kind] ?? null;
    const gap = current.ownerAction?.gap ?? current.noPlan?.decisiveGap ?? 'the authority the finding names';
    let granted = false;
    if (action && projectId) {
      const { BRAIN_PRINCIPAL, actionContext, checkCommercialAuthority } = await import('../cash/authority.ts');
      granted = (await checkCommercialAuthority({ projectId, action, ...actionContext({ principal: BRAIN_PRINCIPAL }) }, { record: false }).catch(() => ({ ok: false }))).ok;
    } else if (kind === 'CHANGE_GOAL' && state.currentCheck?.basis) {
      granted = (await basisChanges(goalId, state.currentCheck.basis)).some((c) => /objective|stored terms/.test(c));
    }
    authority = { kind, gap, action, granted };
  }
  const records = (await events(goalId, PLANNING_EVENTS.continuation)).map((e) => e.detail);
  const stopReviews = (await events(goalId, PLANNING_EVENTS.stopReview)).map((e) => e.detail as unknown as ContinuationFacts['stopReviews'][number]);
  // F-15: whether the current revision compared arrangements, or only channel variants of its own offer.
  const arrangements = current
    ? compareArrangements({
        strategy: current.strategy,
        alternatives: current.alternatives ?? [],
        excluded: current.excluded ?? [],
        openings: [...openingRows.values()].flatMap((x) => (x.opening ? [{ opportunityId: x.opening.id, title: x.opening.title, mechanism: x.opening.mechanism ?? null, offer: x.opening.offerScope ?? null }] : [])),
      })
    : null;
  const facts: ContinuationFacts = {
    stopPoint,
    arrangements,
    revisionId: current?.revisionId ?? null,
    openings,
    alternatives: (current?.alternatives ?? []).map((a) => ({ title: a.title, why: a.why ?? '' })),
    questions,
    pending,
    authority,
    stale: stalePublished ? { revisionId: stalePublished.revisionId, because: state.staleBecause, basisDigest: state.staleFinalBasisDigest ?? undefined } : staleCheck,
    attempts: attemptsOf(records, items),
    stopReviews,
    reviewHeldOutage: !!reviewHold?.outage,
    defects: instructionHeld ?? refusedOnCurrent ?? (reviewHold && !reviewHold.outage ? { revisionId: current!.revisionId, codes: reviewHold.codes, detail: reviewHold.reason.slice(0, 600) } : null),
  };
  return { ...planningContinuationOf(facts), facts, projectId, authorPrincipal };
}

/**
 * Queue what the continuation leaves, through the owners that run it, and record it. Idempotent: an action already
 * queued is not queued again, an item whose actions were resolved elsewhere is cancelled as moot, and a stop
 * challenge is asked once per proposed stop and round. Nothing is queued while a session is still constructing
 * (no stop point yet): that work is the session's in hand.
 */
export async function continuePlanning(goalId: string): Promise<{ continuation: PlanningContinuation; queued: { research: { key: string; needId: string; outcome: string; reason?: string; candidateId?: string }[]; item: { id: string; created: boolean } | null; stopItem: { id: string; created: boolean } | null; cancelled: string[] }; intent?: unknown }> {
  // Instruction fidelity (§128): a contract carrying a stand-in or an inherited limit is corrected before the work resumes.
  await correctContractDrift(goalId).catch((error: unknown) => console.warn(`instruction fidelity: contract drift on ${goalId}: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  // Research's handoff reaches planning as a recorded decision on each opening it handed over (release 04).
  // A failure here leaves research's handoffs undecided: it is routed to the shared failure memory (release 05), not only logged.
  await recordHandoffDecisions(goalId).catch(async (e) => {
    const { reportFailure } = await import('../failureMemory/guard.ts');
    await reportFailure({ cycle: 'PLANNING', entryPoint: 'ACCEPTANCE', goalId, operation: 'record_handoff_decisions', message: `recording research handoff decisions failed: ${String((e as Error)?.message ?? e).slice(0, 300)}`, workRef: goalId } as never).catch(() => null);
  });
  // Release 05: a queued verification handed out under no or a superseded instruction binding is retired, so its question
  // returns to research under the current objective instead of waiting on a verifier briefed with other words.
  await retireUnboundVerifications(goalId).catch(async (e) => {
    const { reportFailure } = await import('../failureMemory/guard.ts');
    await reportFailure({ cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', goalId, operation: 'retire_unbound_verifications', message: String((e as Error)?.message ?? e).slice(0, 300), workRef: goalId } as never).catch(() => null);
  });
  const c = await planningContinuation(goalId);
  const queued = { research: [] as { key: string; needId: string; outcome: string; reason?: string; candidateId?: string }[], item: null as { id: string; created: boolean } | null, stopItem: null as { id: string; created: boolean } | null, cancelled: [] as string[] };
  const strip = (x: typeof c): PlanningContinuation => { const { facts: _f, projectId: _p, authorPrincipal: _a, ...rest } = x; return rest; };
  const memory = await import('../failureMemory/cycles.ts');
  // Failure memory, ASSIGNMENT: the terms the goal's work is held to are the goal's own (R22), checked on every pass.
  if (c.projectId) await memory.termsSourcedAtAssignment('PLANNING', goalId, c.projectId, 'continue_planning');
  if (c.projectId) await closeJudgedVerifications(goalId, c.projectId).catch((e) => console.warn('[planning] closing judged verifications failed:', (e as Error).message));
  if (c.projectId) await reissueStrandedJudges(goalId, c.projectId).catch((e) => console.warn('[planning] re-issue of stranded judges failed:', (e as Error).message));
  // A review dispatch held because the referee could not judge is retried once it can (independent audit, finding 4).
  if (c.facts.reviewHeldOutage && c.facts.revisionId) await retryHeldReview(goalId, c.facts.revisionId).catch((e) => console.warn('[planning] retry of a held review failed:', (e as Error).message));
  // A goal with no revision yet has no stop point, and still has work: constructing its first revision (CONSTRUCT_PLAN).
  if ((!c.facts.stopPoint && c.facts.revisionId) || !c.projectId) return { continuation: strip(c), queued };
  const projectId = c.projectId;
  const items = await planningItems(goalId, projectId);
  const { enqueueWork, cancelWork } = await import('../../repos/workQueue.ts');

  // Research through the research owner: the need gets its idea, and the standing grant decides whether it runs.
  const { getNeed } = await import('../../repos/cashPortfolio.ts');
  const { startNeedWork } = await import('../cash/operate.ts');
  // Release 03: research dispatch is judged first — an unreadable or rejecting referee holds it (recorded), and the
  // rest of the continuation proceeds.
  const readyResearch = c.actions.filter((x) => x.kind === 'RESEARCH_QUESTION' && x.state === 'READY');
  const researchGov = readyResearch.length ? await (await fidelity()).governing().catch(() => null) : null;
  const researchHeld = readyResearch.length ? await refereeHold(goalId, 'dispatch_research', 'EXECUTION', { kind: 'TASK', ref: `research-dispatch:${goalId}:${digestOf(readyResearch.map((a) => a.key).sort()).slice(0, 16)}`, carries: researchGov ? { intentId: researchGov.intentId, version: researchGov.version, digest: researchGov.digest } : null, optimizes: 'PLAN_CONSTRUCTION' }) : null;
  for (const a of researchHeld ? [] : readyResearch) {
    const need = await getNeed(a.subject);
    if (!need) continue;
    const r = await startNeedWork(need, 'RESEARCH');
    queued.research.push({ key: a.key, needId: need.id, outcome: r.kind, ...(r.kind === 'REFUSED' ? { reason: r.reason } : {}), ...(r.kind === 'ALLOCATED' ? { candidateId: r.candidateId } : {}) });
  }

  // The session's own work: one item per set of ready actions, keyed by them.
  const work = c.actions.filter((a) => a.state === 'READY' && SESSION_ACTIONS.has(a.kind));
  let itemRecord: Record<string, unknown> | null = null;
  // The continuation is handed out under the governing intent it carries (release 03): its key includes that intent, so
  // an owner correction re-dispatches the work under the corrected words, and no verdict holds it.
  const continueIntent = work.length ? await (await fidelity()).governing().catch(() => null) : null;
  const continueHeader = continueIntent ? { intentId: continueIntent.intentId, version: continueIntent.version, digest: continueIntent.digest } : null;
  const continueHeld = work.length ? await refereeHold(goalId, 'dispatch_continuation', 'EXECUTION', { kind: 'TASK', ref: `continue:${goalId}:${digestOf(work.map((a) => a.key).sort()).slice(0, 16)}`, carries: continueHeader }) : null;
  if (work.length && !continueHeld) {
    const correlation = `plan-continue:${goalId}:${digestOf(work.map((a) => a.key).sort()).slice(0, 16)}:${continueHeader?.digest.slice(0, 12) ?? 'unbound'}`;
    const existing = items.find((i) => i.correlation === correlation);
    if (existing) queued.item = { id: existing.id, created: false };
    else {
      const actions = work.map((a) => ({ key: a.key, kind: a.kind, subject: a.subject, resolves: a.resolves }));
      const continueInstructions = CONTINUE_INSTRUCTIONS + (continueIntent ? reviewIntentSection(continueIntent) : '');
      const binId = await reviewBin({
        goalId, projectId, title: `Continue planning: ${work.length} action(s) on goal ${goalId}`, instructions: continueInstructions, independentOf: null,
        rationale: 'A finding, a review or a publication is a point in the work, never its end: the work it leaves is queued here.',
        outputs: ['one brain_planning_submit_revision (or a route or research record) that addresses the listed actions'],
        authorizedActions: ["claim the bin's one item with brain_bin_next_item", "read the goal's planning state and context", 'admit routes, run Brain\'s planner, submit research and a revision for this goal', 'complete the item and the bin'],
        prohibitedActions: ["changing the goal or its terms", 'spending, contacting anyone, or any external effect', 'reviewing or certifying the plan'],
      });
      const item = await enqueueWork({ projectId, binId, workType: PLAN_CONTINUE_WORK, payload: { goalId, revisionId: c.facts.revisionId, actions, instructions: continueInstructions, ownerIntent: continueIntent ? { ...continueHeader, verbatim: continueIntent.verbatim } : null }, requiredScopes: ['project:read', 'queue:complete'], correlationId: correlation, createdByType: 'SYSTEM', createdById: 'session-planning' });
      queued.item = { id: item.id, created: true };
      itemRecord = { itemId: item.id, actions };
    }
  }
  // A waiting item whose actions were all resolved by other work is moot (the author revised, an opening was rejected).
  const stillQueued = new Set(c.actions.filter((a) => a.state === 'IN_PROGRESS').map((a) => a.dependency?.ref));
  // A held dispatch replaces nothing: the waiting items stay until the referee can judge (release 03).
  for (const i of continueHeld ? [] : items.filter((x) => x.workType === PLAN_CONTINUE_WORK && x.state === 'QUEUED' && x.id !== queued.item?.id && !stillQueued.has(x.id))) {
    const carried = (i.payload['ownerIntent'] as { digest?: string } | null | undefined)?.digest ?? null;
    const superseded = continueHeader && carried !== continueHeader.digest;
    await cancelWork(i.id, superseded ? `dispatched under ${carried ? `intent ${carried.slice(0, 12)}` : 'no intent'}; the governing intent is now ${continueHeader!.intentId} v${continueHeader!.version}, and its work is re-dispatched under it` : 'its planning actions were resolved by other work');
    queued.cancelled.push(i.id);
  }

  // A proposed stop is challenged by an independent reviewer before it is final; a stop no longer proposed is moot.
  const round = `${c.stopKey}:${c.stopRound}`;
  for (const i of items.filter((x) => x.workType === PLAN_REVIEW_WORK && x.payload['stop'] === true && x.state === 'QUEUED')) {
    if (c.status === 'STOP_PROPOSED' && `${String(i.payload['stopKey'])}:${Number(i.payload['round'] ?? 0)}` === round) continue;
    await cancelWork(i.id, `the proposed stop is moot: ${c.reason.slice(0, 200)}`);
    queued.cancelled.push(i.id);
  }
  const waitingStop = c.status === 'STOP_PROPOSED' ? c.actions.find((a) => a.kind === 'CHALLENGE_STOP' && a.state === 'WAITING') : undefined;
  if (waitingStop?.dependency) queued.stopItem = { id: waitingStop.dependency.ref, created: false };
  if (c.status === 'STOP_PROPOSED' && c.stopKey && c.actions.some((a) => a.kind === 'CHALLENGE_STOP' && a.state === 'READY')) {
    const correlation = stopCorrelation(goalId, c.stopKey, c.stopRound);
    const existing = items.find((i) => i.correlation === correlation);
    if (existing) queued.stopItem = { id: existing.id, created: false };
    // Release 03 (independent audit, (b)): dispatching a stop challenge is a transition like any other — the revision the
    // stop rests on must carry the governing intent, and an unreadable intent holds the dispatch with its reason.
    else if (!(await refereeHold(goalId, 'dispatch_stop_review', 'EXECUTION', { kind: 'REVISION', ref: `stop:${goalId}:${c.stopKey}:${c.stopRound}`, carries: c.facts.revisionId ? await revisionIntentStamp(goalId, c.facts.revisionId) : null }))) {
      const author = c.authorPrincipal ?? 'unknown';
      // Release 03: the stop reviewer receives the owner's governing words verbatim, and the item carries them.
      const stopIntent = await (await fidelity()).governing().catch(() => null);
      const stopInstructions = STOP_REVIEW_INSTRUCTIONS + (stopIntent ? reviewIntentSection(stopIntent) : '');
      const binId = await reviewBin({ goalId, projectId, title: `Challenge the proposed stop of goal ${goalId} (round ${c.stopRound + 1})`, instructions: stopInstructions, independentOf: author, outputs: ['one brain_planning_review with stop_key'] });
      const exhausted = c.actions.filter((a) => a.state === 'EXHAUSTED').map((a) => ({ key: a.key, kind: a.kind, subject: a.subject, why: a.why }));
      const item = await enqueueWork({ projectId, binId, workType: PLAN_REVIEW_WORK, payload: { goalId, revisionId: c.facts.revisionId, stop: true, stopKey: c.stopKey, round: c.stopRound, authorPrincipal: author, exhausted, instructions: stopInstructions, ownerIntent: stopIntent ? { intentId: stopIntent.intentId, version: stopIntent.version, digest: stopIntent.digest, verbatim: stopIntent.verbatim } : null }, requiredScopes: ['project:read', 'queue:complete'], correlationId: correlation, createdByType: 'SYSTEM', createdById: 'session-planning' });
      queued.stopItem = { id: item.id, created: true };
    }
  }

  const fresh = queued.research.length > 0 || queued.item?.created || queued.stopItem?.created || queued.cancelled.length > 0;
  if (queued.research.length || itemRecord) {
    await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_EVENTS.continuation, summary: `Planning continues after ${c.facts.stopPoint}: ${work.length} session action(s), ${queued.research.length} question(s) sent to research`, detail: { phase: 'QUEUED', ...(itemRecord ?? {}), research: queued.research }, actorRef: 'brain:session-planning' });
  }
  const after = fresh ? await planningContinuation(goalId) : c;
  // Each change of state is recorded with the unfinished work and the condition that resumes it.
  const lastState = (await events(goalId, PLANNING_EVENTS.continuation)).filter((e) => e.detail['phase'] === 'STATE').pop()?.detail;
  const stateDetail = { phase: 'STATE', status: after.status, reason: after.reason, stopKey: after.stopKey, resumeWhen: after.resumeWhen, unfinished: after.actions.filter((a) => a.state !== 'EXHAUSTED').map((a) => ({ key: a.key, kind: a.kind, state: a.state, resolves: a.resolves, dependency: a.dependency ?? null })), exhausted: after.actions.filter((a) => a.state === 'EXHAUSTED').map((a) => ({ key: a.key, kind: a.kind, why: a.why })) };
  if (!lastState || lastState['status'] !== after.status || lastState['stopKey'] !== after.stopKey || JSON.stringify(lastState['resumeWhen']) !== JSON.stringify(after.resumeWhen)) {
    await recordWorkstreamEvent({ workstreamId: goalId, kind: PLANNING_EVENTS.continuation, summary: `Planning ${after.status}: ${after.reason}`.slice(0, 400), detail: stateDetail, actorRef: 'brain:session-planning' });
  }
  // Failure memory, MONITORING: stranded work (R05), waits on work that is gone (R15), outcome progress (R23/R29).
  await memory.planningMonitoring(goalId, projectId, after);
  // This goal's planning work answers the governing intent: bound, so a supersession finds it and resumes it.
  await (await fidelity()).bindArtifact('SPECIFICATION', `planning:${goalId}`).catch(() => null);
  return { continuation: strip(after), queued, intent: await (await fidelity()).intentHeaders().then((h) => h.governing).catch(() => null) };
}

/**
 * An independent reviewer's verdict on a proposed stop. Only the stop currently proposed can be judged; the author of
 * the revision is recorded and never certifies (like `recordReview`).
 */
export async function recordStopReview(input: { goalId: string; stopKey: string; reviewer: PlanExecutor; verdict: 'PASS' | 'REVISE'; reasons: string; findings?: string[] }) {
  const c = await planningContinuation(input.goalId);
  if (c.status !== 'STOP_PROPOSED' || c.stopKey !== input.stopKey) throw new PlanningRefusal(`no stop ${input.stopKey} is proposed for this goal (its planning is ${c.status}${c.stopKey ? `, proposed stop ${c.stopKey}` : ''})`, 'planning:review');
  if (!input.reviewer.id.trim()) throw new PlanningRefusal('the reviewer must be explicitly identified', 'planning:review');
  if (!input.reasons.trim()) throw new PlanningRefusal('a verdict must carry its reasons', 'planning:review');
  if (input.verdict !== 'PASS' && input.verdict !== 'REVISE') throw new PlanningRefusal('a stop review is PASS or REVISE', 'planning:review');
  const independent = principalOf(input.reviewer.id) !== c.authorPrincipal;
  // Release 03: a stop that passes ends work, a completion-type transition the referee judges first. The stop rests on the
  // revision the continuation names; work produced against a superseded or absent intent cannot be stopped on.
  if (input.verdict === 'PASS') {
    // What the stop rests on carries its intent: the revision it stops on, or else the stop review as it was handed out.
    const { getDb } = await import('../../db/database.ts');
    const dispatched = await getDb().all<{ payload: string }>(`SELECT payload FROM work_items WHERE work_type = ? AND payload LIKE ? ORDER BY created_at DESC LIMIT 20`, [PLAN_REVIEW_WORK, `%${input.stopKey}%`]).catch(() => []);
    const stopCarried = dispatched.map((d) => (typeof d.payload === 'string' ? JSON.parse(d.payload || '{}') : d.payload) as { stopKey?: string; ownerIntent?: { intentId: string; version: number; digest: string } | null }).find((p) => p.stopKey === input.stopKey)?.ownerIntent ?? null;
    const carries = c.facts.revisionId ? await revisionIntentStamp(input.goalId, c.facts.revisionId) : stopCarried ? { intentId: stopCarried.intentId, version: stopCarried.version, digest: stopCarried.digest } : null;
    const held = await refereeHold(input.goalId, 'record_stop_review', 'COMPLETION', { kind: 'REVISION', ref: `stop:${input.goalId}:${input.stopKey}`, carries });
    if (held) throw new PlanningRefusal(`${held}; the stop is not passed`, 'planning:review');
  }
  const detail = { stopKey: input.stopKey, round: c.stopRound, verdict: input.verdict, reviewer: input.reviewer.id, reviewerKind: input.reviewer.kind, reasons: input.reasons, findings: input.findings ?? [], independent, revisionId: c.facts.revisionId };
  await recordWorkstreamEvent({ workstreamId: input.goalId, kind: PLANNING_EVENTS.stopReview, summary: `Stop ${input.stopKey} reviewed by ${input.reviewer.kind} ${input.reviewer.id}: ${input.verdict}${independent ? '' : ' (the author: not independent, certifies nothing)'}`, detail, actorRef: actorOf(input.reviewer) });
  const next = await continuePlanning(input.goalId);
  return { ...detail, continuation: next.continuation };
}

/** Whether `principalId` holds a live lease on a stop-review item of this goal and is not the author it judges. */
export async function leasedStopReviewFor(principalId: string, goalId: string, now: string = new Date().toISOString()): Promise<boolean> {
  const { getDb } = await import('../../db/database.ts');
  const rows = await getDb().all<{ payload: string }>(
    `SELECT payload FROM work_items WHERE work_type = ? AND correlation_id LIKE ? AND state = 'LEASED' AND worker_id = ? AND lease_expires_at > ?`,
    [PLAN_REVIEW_WORK, `plan-stop:${goalId}:%`, principalId, now],
  );
  return rows.some((row) => ((typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as { authorPrincipal?: string }).authorPrincipal !== principalId);
}

/** Whether a review of the stop `stopKey` by `principalId` is recorded: what completing its stop-review item requires. */
export async function stopReviewRecordedBy(goalId: string, stopKey: string, principalId: string): Promise<boolean> {
  return (await events(goalId, PLANNING_EVENTS.stopReview)).some((e) => e.detail['stopKey'] === stopKey && principalOf(String(e.detail['reviewer'] ?? '')) === principalId);
}

/** Whether `principalId` holds a live lease on a PLAN_CONTINUE item of this goal: the queue's grant to do that goal's planning work. */
export async function leasedContinuationFor(principalId: string, goalId: string, now: string = new Date().toISOString()): Promise<boolean> {
  const { getDb } = await import('../../db/database.ts');
  const row = await getDb().get<{ id: string }>(
    `SELECT id FROM work_items WHERE work_type = ? AND correlation_id LIKE ? AND state = 'LEASED' AND worker_id = ? AND lease_expires_at > ?`,
    [PLAN_CONTINUE_WORK, `plan-continue:${goalId}:%`, principalId, now],
  );
  return !!row;
}

/** Whether `principalId` recorded planning work on this goal (a revision, or research) since `since`: what completing a PLAN_CONTINUE item requires. */
export async function continuationRecordedBy(goalId: string, since: string, principalId: string): Promise<boolean> {
  if ((await revisions(goalId)).some((r) => r.createdAt >= since && principalOf(r.author.id) === principalId)) return true;
  return (await events(goalId, PLANNING_EVENTS.research)).some((e) => e.createdAt >= since && ['SUBMITTED', 'UNANSWERED'].includes(String(e.detail['phase'])) && principalOf(String((e.detail['executor'] as PlanExecutor | undefined)?.id ?? '')) === principalId);
}
