/**
 * The goal-to-plan path for an app-hosted planning session (Opus in the owner's Claude app).
 *
 * The session reasons and revises; Brain supplies its machinery (route admission, the real
 * planner `readGoalPlan`, plan integrity, cash accounting) and keeps the record. This module is
 * the pure part: the goal contract the session plans against, the plan revision it submits, the
 * digests that bind context, calculations, review and final output to one revision, and the
 * checks whose concrete failures are returned to the author for revision.
 *
 * Rules this module enforces (build brief, 2026-11-26):
 *   - the owner's words travel with the interpreted fields; a changed objective invalidates every
 *     revision built on the old one;
 *   - total spending, pre-proof spending and working-capital exposure are separate limits, each
 *     checked; committed (not yet spent) obligations count; customer receipts never raise a limit;
 *   - an unknown stays unknown (null) — never 0, 0.5 or 1 — and a plan resting on one is at most
 *     CONDITIONAL;
 *   - a simulated reach is never presented as a known chance unless calibrated;
 *   - evidence about another buyer population needs a justified reconstruction from Brain's quantitative engine;
 *   - a truncated or failed result, or an unavailable reviewer, never certifies anything.
 *
 * Pure: no database, no model call, no clock (callers pass dates).
 */
import { createHash } from 'node:crypto';
import type { PlanExecutor } from './planReady.ts';
import type { EvidenceTier } from './quant.ts';
import type { SourceRef } from './scenario.ts';
import type { ArrangementComparison } from './planningAlternatives.ts';

export type { PlanExecutor } from './planReady.ts';

/** Canonical JSON: keys sorted at every level, so one content always has one digest. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

export function digestOf(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex').slice(0, 24);
}

// ------------------------------------------------------------------------------- grounded blockers

/**
 * Why something blocks a plan (owner's brief, 2026-11-29: Brain turned missing evidence and its own software limits
 * into claims that a business cannot work). Every material blocker — a check problem, a qualification reason, a
 * forecast gap, a committee defect, a planner shortfall — carries exactly one:
 * - OWNER_CONSTRAINT: arithmetic against a limit the owner set (spend, pre-proof, exposure, window, hours, exclusion);
 * - ADVERSE_EVIDENCE: a cited record shows the link fails (it names that record);
 * - MISSING_EVIDENCE: an estimate is unjustified or data is absent — an unknown, never proof of failure;
 * - SOFTWARE_LIMITATION: a calculation or shape Brain's adapter does not support — a model-support limit, never
 *   evidence about the business;
 * - MISSING_AUTHORITY: something only the owner can grant (contact, spend, a credential).
 */
export const BLOCKER_BASES = ['OWNER_CONSTRAINT', 'ADVERSE_EVIDENCE', 'MISSING_EVIDENCE', 'SOFTWARE_LIMITATION', 'MISSING_AUTHORITY'] as const;
export type BlockerBasis = (typeof BLOCKER_BASES)[number];

/** What each basis is answered with. Only a missing authority is the owner's to act on. */
export const BASIS_RESPONSE = {
  OWNER_CONSTRAINT: 'REVISE_WITHIN_CONSTRAINTS',
  ADVERSE_EVIDENCE: 'REVISE_OR_REBUT_EVIDENCE',
  MISSING_EVIDENCE: 'RESEARCH_OR_INFER',
  SOFTWARE_LIMITATION: 'EXTEND_MODEL',
  MISSING_AUTHORITY: 'OWNER_AUTHORIZATION',
} as const satisfies Record<BlockerBasis, string>;
export type BlockerResponse = (typeof BASIS_RESPONSE)[BlockerBasis];

/** One blocker with its basis: the existing gap/reason text plus the ground it stands on. */
export interface GroundedGap {
  basis: BlockerBasis;
  response: BlockerResponse;
  detail: string;
  /** ADVERSE_EVIDENCE: the records it cites (source ids, card fields, claim or URL refs). */
  evidence?: string[];
}

export const SOFTWARE_LIMIT_NOTE = "a model-support limit of Brain's adapter, not evidence that the business fails";
export const MISSING_EVIDENCE_NOTE = 'unknown until evidenced, not proof of failure';

/**
 * A blocker with its ground. An adverse-evidence blocker that cites nothing is not adverse evidence: it is a missing
 * piece of evidence, and is recorded as one. A software limitation always says it is one.
 */
export function grounded(basis: BlockerBasis, detail: string, evidence: readonly string[] = []): GroundedGap {
  const cited = evidence.filter((e) => typeof e === 'string' && e.trim().length > 0);
  const b: BlockerBasis = basis === 'ADVERSE_EVIDENCE' && cited.length === 0 ? 'MISSING_EVIDENCE' : basis;
  const text = b === 'SOFTWARE_LIMITATION' && !detail.includes(SOFTWARE_LIMIT_NOTE) ? `${detail} (${SOFTWARE_LIMIT_NOTE})` : detail;
  return { basis: b, response: BASIS_RESPONSE[b], detail: text, ...(b === 'ADVERSE_EVIDENCE' ? { evidence: cited } : {}) };
}

/**
 * Whether a blocker list is a commercial finding against the plan: only cited adverse evidence is. An owner's limit
 * says the plan breaks a term, a missing piece says it is unknown, and a software limit says nothing about the business.
 */
export function claimsCommercialFailure(gaps: readonly Pick<GroundedGap, 'basis'>[]): boolean {
  return gaps.some((g) => g.basis === 'ADVERSE_EVIDENCE');
}

/** The single outcome a blocker list calls for, in order of who must act: authority first, never instead of research. */
export function blockerOutcome(gaps: readonly Pick<GroundedGap, 'basis'>[]): 'QUALIFIES' | 'RESEARCH_OR_INFER' | 'EXTEND_MODEL' | 'REVISE_PLAN' | 'OWNER_AUTHORIZATION' {
  if (gaps.length === 0) return 'QUALIFIES';
  const has = (b: BlockerBasis) => gaps.some((g) => g.basis === b);
  // Research, inference and engineering are Brain's own work: the owner is asked only when nothing else blocks.
  if (has('MISSING_EVIDENCE')) return 'RESEARCH_OR_INFER';
  if (has('SOFTWARE_LIMITATION')) return 'EXTEND_MODEL';
  if (has('ADVERSE_EVIDENCE') || has('OWNER_CONSTRAINT')) return 'REVISE_PLAN';
  return 'OWNER_AUTHORIZATION';
}

// ------------------------------------------------------------------------------- goal contract

/** What the session interpreted from the owner's words. Every money figure is in cents; null = the owner set none. */
export interface ContractTerms {
  /**
   * The owner's numerical target, or null when the owner asked for a plan with no new revenue target (a starter plan):
   * then no target is judged, none is invented, and no placeholder ($1 or a historical budget) stands in for one.
   */
  targetCents: number | null;
  currency: string;
  /** What counts toward the target, in the owner's sense: collected customer payments, settled cash, profit… */
  metric: string;
  /** The execution window in days (the clock starts with commercial execution), or null when a calendar date governs. */
  windowDays: number | null;
  /** All spending in the window, including spending funded by customer receipts. */
  totalSpendCapCents: number | null;
  /** Cumulative spending before proof of demand, across every attempt and route. */
  preProofSpendCapCents: number | null;
  /** Owner money that may be out of pocket at any moment (working-capital exposure). */
  exposureCapCents: number | null;
  /** The owner's own proof-of-demand condition, in words; null when none was stated (then proof is not "first payment" by default). */
  proofCondition: string | null;
  ownerHoursPerWeek: number | null;
  ownerPhysicalWork: 'FORBIDDEN' | 'ALLOWED' | 'UNSTATED';
  /** Openings, sectors or assets the plan may not use. */
  exclusions: string[];
  /** Sources the owner said are not evidence (e.g. his own campaign history as demand evidence). */
  evidenceExclusions: string[];
  /**
   * A financial-success requirement the owner's words state (e.g. "95% sure"); absent or null = none. There is no
   * standing requirement (F-04): it counts only when the contract's recorded words state a likelihood
   * (`contractRequirement`), and the higher of it and the goal's own stated one is read, never the lower.
   */
  requiredProbability?: number | null;
}

/** One term a new contract version changed, recorded with it: a meaning changes only explicitly. */
export interface ContractChange {
  term: keyof ContractTerms;
  from: unknown;
  to: unknown;
  /** The explanation given for it, or null when the owner's words themselves changed. */
  why: string | null;
}

export interface GoalContract {
  goalId: string;
  /** The owner's words, verbatim, and where they came from. */
  words: string;
  source: { kind: 'OWNER_MESSAGE' | 'GOAL_RECORD'; ref: string; at: string };
  terms: ContractTerms;
  /** Why an interpreted term differs from the stored goal record, per term; a difference without one is refused. */
  explanations: Partial<Record<keyof ContractTerms, string>>;
  version: number;
  digest: string;
  /** What this version changed against the previous one (absent on the first, and on contracts recorded before it was kept). */
  changes?: ContractChange[];
}

/** What the stored goal record says, read through Brain's target reader (no re-parsing of words here). */
export interface StoredGoalTerms {
  targetCents: number | null;
  currency: string | null;
  windowDays: number | null;
  capitalCeilingCents: number | null;
  capitalBeforeProofCents: number | null;
  hoursCeiling: number | null;
  /** The owner's exclusion classes the goal's own words carry (`goalExclusions`); a contract may add, never drop one. */
  exclusions?: string[];
  /** Whether the goal's words forbid the owner physical work (`readOwnerPhysicalWork`). */
  ownerPhysicalWork?: ContractTerms['ownerPhysicalWork'];
  /** The likelihood the goal's own words require (`requiredProbabilityFor`), or null when they state none. */
  requiredProbability?: number | null;
}

/**
 * The terms the owner's words state, read by Brain's own reader (`industry/construction/intent.ts`), so equivalent
 * wording yields equal terms whoever restates it. A null is a term the words do not state, never a zero.
 */
export type WordReading = Partial<Pick<ContractTerms, 'targetCents' | 'currency' | 'windowDays' | 'totalSpendCapCents' | 'preProofSpendCapCents' | 'ownerHoursPerWeek' | 'ownerPhysicalWork' | 'exclusions'>>;

/** Where the session's terms disagree with what the owner's words state and no explanation says why. */
export function wordMismatches(terms: ContractTerms, read: WordReading, explanations: GoalContract['explanations']): string[] {
  const out: string[] = [];
  const explained = (k: keyof ContractTerms) => !!(explanations[k] ?? '').trim();
  for (const k of ['targetCents', 'currency', 'windowDays', 'totalSpendCapCents', 'preProofSpendCapCents', 'ownerHoursPerWeek'] as const) {
    const said = read[k];
    if (said === undefined || said === null || said === terms[k] || explained(k)) continue;
    out.push(`${k}: the owner's words state ${said}, the contract says ${terms[k] ?? 'none'}; use the stated figure or explain the difference`);
  }
  if (read.ownerPhysicalWork === 'FORBIDDEN' && terms.ownerPhysicalWork !== 'FORBIDDEN' && !explained('ownerPhysicalWork')) out.push(`ownerPhysicalWork: the owner's words forbid owner physical work, the contract says ${terms.ownerPhysicalWork}`);
  for (const x of read.exclusions ?? []) if (!terms.exclusions.includes(x) && !explained('exclusions')) out.push(`exclusions: the owner's words exclude ${x}, and the contract drops it`);
  return out;
}

/** The terms that differ between two contract versions. */
export function contractChanges(prior: ContractTerms, next: ContractTerms, explanations: GoalContract['explanations'] = {}): ContractChange[] {
  const keys = [...new Set([...Object.keys(prior), ...Object.keys(next)])] as (keyof ContractTerms)[];
  return keys.filter((k) => canonical(prior[k] ?? null) !== canonical(next[k] ?? null)).map((k) => ({ term: k, from: prior[k] ?? null, to: next[k] ?? null, why: (explanations[k] ?? '').trim() || null }));
}

/** Whether two term sets mean the same: equal after canonical ordering of lists. */
export function sameTerms(a: ContractTerms, b: ContractTerms): boolean {
  const norm = (t: ContractTerms) => ({ ...t, exclusions: [...t.exclusions].sort(), evidenceExclusions: [...t.evidenceExclusions].sort(), requiredProbability: t.requiredProbability ?? null });
  return canonical(norm(a)) === canonical(norm(b));
}

export function contractDigest(c: Pick<GoalContract, 'goalId' | 'words' | 'terms'>): string {
  return digestOf({ goalId: c.goalId, words: c.words, terms: c.terms });
}

/**
 * The prefix Brain's own contract-drift correction writes on a term it restored from the stored goal
 * (`correctContractDrift`, which declares the same literal as RESTORED_FROM_GOAL). Brain restoring a term is not a person
 * explaining a difference, so it never excuses a later mismatch on that term.
 */
export const BRAIN_RESTORATION_PREFIX = 'restored from the stored goal (correctContractDrift)';

/** A person's explanation for a term: present, non-empty, and not Brain's own restoration note. */
export function personExplained(explanations: GoalContract['explanations'], key: keyof ContractTerms): boolean {
  const why = (explanations[key] ?? '').trim();
  return !!why && !why.startsWith(BRAIN_RESTORATION_PREFIX);
}

/**
 * Differences between the session's reading and the goal record that nobody explained. The
 * record is Brain's own reading of the owner's words; a disagreement is either explained (the
 * owner said something the record cannot hold, e.g. "$2,000 total spending" next to a $300
 * pre-proof ceiling) or refused.
 */
export function contractMismatches(terms: ContractTerms, stored: StoredGoalTerms, explanations: GoalContract['explanations']): string[] {
  const out: string[] = [];
  const check = (key: keyof ContractTerms, mine: number | string | null, theirs: number | string | null, label: string) => {
    if (theirs === null || mine === theirs) return;
    if ((explanations[key] ?? '').trim()) return;
    out.push(`${label}: the contract says ${mine ?? 'none'}, the stored goal says ${theirs}; explain the difference or correct it`);
  };
  check('targetCents', terms.targetCents, stored.targetCents, 'target');
  // The owner set no number and nothing explains one: a target in the contract would be invented (a $1 placeholder or a
  // historical budget imported into a request that has none).
  if (terms.targetCents !== null && stored.targetCents === null && !(explanations.targetCents ?? '').trim()) {
    out.push(`target: the stored goal sets no numerical target, the contract says ${terms.targetCents}; a target the owner did not state is never inserted — use null for a starter plan`);
  }
  check('currency', terms.currency, stored.currency, 'currency');
  check('windowDays', terms.windowDays, stored.windowDays, 'window');
  check('preProofSpendCapCents', terms.preProofSpendCapCents, stored.capitalBeforeProofCents, 'pre-proof spending cap');
  // The record's single capital ceiling may hold either the total-spend cap or the exposure cap; it must equal one of them.
  if (stored.capitalCeilingCents !== null && stored.capitalCeilingCents !== terms.totalSpendCapCents && stored.capitalCeilingCents !== terms.exposureCapCents
    && !(explanations.totalSpendCapCents ?? explanations.exposureCapCents ?? '').trim()) {
    out.push(`capital: the stored goal's ceiling ${stored.capitalCeilingCents} matches neither the total-spend cap ${terms.totalSpendCapCents} nor the exposure cap ${terms.exposureCapCents}; explain or correct`);
  }
  if (terms.targetCents !== null && (!Number.isFinite(terms.targetCents) || terms.targetCents <= 0)) out.push('target: must be a positive amount, or null when the owner set no numerical target');
  for (const [key, v] of [['totalSpendCapCents', terms.totalSpendCapCents], ['preProofSpendCapCents', terms.preProofSpendCapCents], ['exposureCapCents', terms.exposureCapCents]] as const) {
    if (v !== null && (!Number.isFinite(v) || v < 0)) out.push(`${key}: must be a non-negative amount or null`);
  }
  if (terms.totalSpendCapCents !== null && terms.preProofSpendCapCents !== null && terms.preProofSpendCapCents > terms.totalSpendCapCents) {
    out.push('the pre-proof cap exceeds the total-spend cap; the pre-proof allowance is part of the total');
  }
  // The owner's exclusions and physical-work limit are kept, never dropped by a restatement. Only a person's explanation
  // excuses a drop: Brain's own restoration note does not, or a term the goal gains later would go undetected.
  for (const x of stored.exclusions ?? []) {
    if (!terms.exclusions.includes(x) && !personExplained(explanations, 'exclusions')) out.push(`exclusions: the stored goal excludes ${x}; the contract must keep it`);
  }
  if (stored.ownerPhysicalWork === 'FORBIDDEN' && terms.ownerPhysicalWork !== 'FORBIDDEN' && !personExplained(explanations, 'ownerPhysicalWork')) out.push(`ownerPhysicalWork: the stored goal forbids owner physical work; the contract says ${terms.ownerPhysicalWork}`);
  // A requirement is raised, never lowered: the higher configured probability stands.
  const req = terms.requiredProbability;
  if (req !== undefined && req !== null && (!Number.isFinite(req) || req < 0 || req > 1)) out.push('requiredProbability: must be between 0 and 1, or null');
  else if (req != null && stored.requiredProbability != null && req < stored.requiredProbability - 1e-12) out.push(`requiredProbability: the contract's ${req} is below the goal's configured ${stored.requiredProbability}; a requirement is never lowered`);
  // A likelihood the owner never stated is never inserted (F-04, INT-FINANCIAL-90): like a target, it needs the words.
  else if (req != null && stored.requiredProbability === null && !(explanations.requiredProbability ?? '').trim()) out.push(`requiredProbability: the goal's words require no likelihood, the contract says ${req}; a probability requirement the owner did not state is never inserted — use null`);
  return out;
}

/** The probability a qualifying plan must reach: the highest of every configured requirement, or null when none is configured. */
export function requiredProbabilityOf(...configured: (number | null | undefined)[]): number | null {
  const valid = configured.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1);
  return valid.length ? Math.max(...valid) : null;
}

// ------------------------------------------------------------------------------- plan revision

export type Stance = 'EXECUTABLE' | 'CONDITIONAL' | 'NO_PLAN';
export type StepKind = 'REACH' | 'OFFER' | 'SELL' | 'ORDER' | 'DELIVER' | 'COLLECT' | 'RESEARCH' | 'TEST' | 'OTHER';
export type EvidenceStatus = 'EVIDENCED' | 'ESTIMATE' | 'ASSUMED' | 'UNKNOWN';

export interface PlanStepInput {
  id: string;
  kind: StepKind;
  label: string;
  /** Who performs it: BRAIN, a named provider, or OWNER; null = nobody established. */
  performer: string | null;
  /** Cents; null = unknown. */
  costCents: number | null;
  /** Day of the window (0 = execution start); null = unscheduled. */
  day: number | null;
  dependsOn: string | null;
  evidence: string[];
  ownerHours?: number | null;
  /** The price the step offers or sells at (cents), when it offers one. */
  priceCents?: number | null;
  /**
   * The step's executor as Brain reads it (`stepExecutor` over the live capability inventory):
   * filled by Brain at submission, never taken from the session, so a check never runs on a
   * capability the session merely asserted. Absent only on a revision built outside Brain.
   */
  executor?: StepExecutorRecord | null;
}

/** Brain's executor record for one session step: the operation, who performs it, and each capability with its state. */
export interface StepExecutorRecord {
  operation: string;
  performedBy: 'BRAIN' | 'PROVIDER' | 'OWNER' | 'NOT_ESTABLISHED';
  provider: string | null;
  capabilities: { id: string; state: string }[];
  routine: boolean;
}

/** One money movement of the plan's cash sequence, in cents. */
export interface CashEntryInput {
  day: number;
  /**
   * FUNDING is the owner's own money advanced into the plan (a float): it is not revenue, not a
   * customer receipt and never repaid as a refund. It raises the cash available, and it leaves
   * exposure untouched, because the owner's money is still at risk until receipts settle.
   */
  kind: 'SPEND' | 'FEE' | 'COMMIT' | 'RELEASE' | 'RECEIPT' | 'REFUND' | 'FUNDING';
  amountCents: number;
  label: string;
  /** RECEIPT only: the day the money reaches the bank. */
  settlesDay?: number | null;
  /**
   * The step whose cost or obligation this outflow pays (SPEND, FEE), commits (COMMIT) or
   * releases (RELEASE). Every outflow names one, and every costed step is paid exactly by its
   * linked outflows: nothing omitted, nothing counted twice.
   */
  stepId?: string | null;
}

/** A reference to Brain's result, never a session-supplied probability or justification flag. */
export interface InferenceReference {
  opportunityId: string;
  field: 'daysToCash' | 'directCosts' | 'requiredCapital' | 'close' | 'respond';
}

/** Server-owned inference carried from the quantitative engine to the app and its checker. */
export interface QuantitativeInference extends InferenceReference {
  tier: EvidenceTier;
  justified: boolean;
  p10: number;
  p50: number;
  p90: number;
  observations: number;
  unit?: string;
  sources?: SourceRef[];
  trace?: string[];
}

export interface QuantityInput {
  name: string;
  status: EvidenceStatus;
  /** null whenever the status is UNKNOWN; a figure there is refused. */
  value: number | null;
  unit: string;
  /** Which source ids support it (EVIDENCED/ESTIMATE). */
  sources: string[];
  /** What would establish it: the research question or live test. */
  needs: string | null;
  /** For an ESTIMATE: the current Brain-run result whose median and unit this quantity uses. */
  inference?: InferenceReference;
}

export interface SourceInput {
  id: string;
  url: string;
  /** ISO date the figure describes or was published. */
  dated: string | null;
  claim: string;
  /** The population or market the source measures. */
  population: string;
  /** Whether that population is the plan's actual buyer; false means it may not support this buyer's demand. */
  matchesBuyer: boolean;
  /** The opening the source is about, when it is about one (its provenance for an opening the session discovered). */
  opportunityId?: string;
  /**
   * The funnel stage the figure counts (`FUNNEL_STAGES`); absent, it is read from `claim`. A reply is not a purchase,
   * and an unanswered message is not a refusal.
   */
  stage?: FunnelStage;
}

export const FUNNEL_STAGES = ['CONTACTED', 'NO_REPLY', 'OPENED', 'REPLIED', 'MEETING', 'ORDERED', 'PAID'] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

/** The stage a source's own words say it counts, or null when they name none. */
export function funnelStageOfClaim(text: string): FunnelStage | null {
  if (/\b(?:no[- ](?:reply|replies|response|answer)|unanswered|did(?: not|n't) (?:reply|respond|answer)|never (?:replied|responded|answered)|without (?:a )?(?:reply|response)|silen(?:t|ce)|ghosted)\b/i.test(text)) return 'NO_REPLY';
  if (/\b(?:paid|purchas(?:e|ed|es|ing)|bought|order(?:s|ed)?|signed|closed|won|deals?|sales?|customers? (?:who )?(?:paid|bought))\b/i.test(text)) return /\bpaid\b|\bsettled\b/i.test(text) ? 'PAID' : 'ORDERED';
  if (/\b(?:meetings?|calls? booked|demos? booked|booked (?:a )?(?:call|meeting|demo))\b/i.test(text)) return 'MEETING';
  if (/\b(?:repl(?:y|ies|ied)|respon(?:se|ses|ded|d)|interested)\b/i.test(text)) return 'REPLIED';
  if (/\bopen(?:s|ed| rate)?\b/i.test(text)) return 'OPENED';
  return null;
}

/** What an owner action asks of the owner, and what Brain tried before asking. */
export interface OwnerActionRequest {
  kind: 'CHANGE_GOAL' | 'PAID_TEST' | 'AUTHORIZE_CONTACT' | 'AUTHORIZE_SPEND' | 'CREDENTIAL';
  /** The gap the action answers. */
  gap: string;
  /**
   * What authorized research and justified inference already tried on that gap: research need ids this goal asked
   * (`brain.research`) and engine reads `opportunityId:field` (`brain.inferred`). Required for every kind but an
   * authority only the owner holds, so an owner is asked only once Brain's own work cannot resolve it.
   */
  attempted: { research: string[]; inference: string[] };
}

export interface PlanRevisionInput {
  goalId: string;
  contractDigest: string;
  parentRevisionId: string | null;
  stance: Stance;
  strategy: { title: string; opportunityIds: string[]; why: string };
  alternatives: { title: string; why: string }[];
  steps: PlanStepInput[];
  cash: CashEntryInput[];
  /** Day at the END of which the proof condition is evaluated; entries on or before it are pre-proof. Null: proof is not part of this plan. */
  proofDay: number | null;
  quantities: QuantityInput[];
  sources: SourceInput[];
  /** Fixed execution schedule evaluated by Brain, not an author-supplied success probability. */
  execution?: { legs: ExecutionLeg[] };
  /**
   * A conditional plan's live test. `decides` names the chain link(s) whose measurement decides whether the plan goes
   * on — the decisive missing evidence of COMPLETION-SPEC §2(B) — each one the test measures (in `resolves`).
   */
  validation: {
    proof: string; stop: string[]; continue: string[]; decides?: string[];
    /**
     * When the test measures CONVERSION: the pass threshold as a ratio (`paid` sales from `of` contacts) and `reach`, the
     * contacts the plan reaches inside the window if it continues (the test's included). A test that passes exactly at
     * its threshold must carry the deals the target needs over that reach, or passing it proves nothing about the goal.
     */
    threshold?: { paid: number; of: number; reach: number };
  } | null;
  /** decisiveLinks: the chain links the decisive gap is about (structured, so the gap, the chain and `resolves` can be checked to agree). */
  /**
   * `basis` grounds the finding (`BLOCKER_BASES`; absent, OWNER_CONSTRAINT with constraints, else MISSING_EVIDENCE);
   * `evidence` cites the records an ADVERSE_EVIDENCE finding rests on (source ids or card fact fields).
   */
  noPlan: { decisiveGap: string; resolution: string; decisiveLinks?: string[]; basis?: BlockerBasis; evidence?: string[] } | null;
  /** An outcome that needs the owner (a goal change, a paid test, an authorization), with what Brain tried first. */
  ownerAction?: OwnerActionRequest | null;
  /** A simulated chance of reaching the target, and whether it is calibrated against resolved outcomes. */
  reach: { value: number; calibrated: boolean; presentedAs: 'PROBABILITY' | 'COVERAGE' } | null;
  /**
   * Answers to the previous review's findings, when revising after REVISE. A reviewer's proposed
   * condition (`ReviewCondition`, by its index) is answered with a decision and the records it was
   * checked against: a card fact field of that opening, or `brain:<LINK>` for Brain's link basis.
   */
  answers: { finding: string; resolution: string; condition?: number; decision?: 'ACCEPTED' | 'REBUTTED'; records?: string[] }[];
  /**
   * The session's own judgement of each opening it weighed: the chain links (`CHAIN_LINKS`:
   * REACHABLE_BUYER, CURRENT_DEMAND, OFFER_AND_PRICE, CONVERSION, MARKET_VOLUME, FULFILMENT,
   * ECONOMICS, SETTLES_IN_TIME) the evidence does not establish. Structured so a grader reads
   * it, never the prose.
   */
  chain?: { opportunityId: string; missing: string[] }[];
  /** Openings set aside, each with why. */
  excluded?: { opportunityId: string; why: string }[];
  /**
   * The arithmetic per opening (major units): for an executable plan, the deals the strategy counts per member; for a
   * no-plan or conditional result, every opening it weighs — the deals needed to carry the target at its price, the
   * direct cost, the capital one cycle ties up, and the window day its cash settles. A figure is null exactly where the
   * link it rests on is unestablished (price: OFFER_AND_PRICE, capital: ECONOMICS, settlesDay: SETTLES_IN_TIME): an
   * unknown stays unknown, and a known figure is never left out.
   */
  members?: { opportunityId: string; deals: number | null; price: number | null; directCost: number | null; capital: number | null; settlesDay?: number | null; /** Owner hours the deals take in all, when the goal limits them. */ ownerHours?: number | null; /** The most deals the evidence supports from this payer population (1 for one organisation's single order); deals never exceed it. */ dealsMax?: number | null;
    /** The prospects the plan contacts for this member inside the window (its outreach volume); the whole-plan forecast spreads them over the selling days. */
    contacts?: number | null;
    /** The deliveries its performer can complete inside the window (supplier or Brain throughput); a forecast never counts more deals than this. */
    capacity?: number | null }[];
  /** The chain links the plan's validation test or research measures (what would resolve the unknowns). */
  resolves?: string[];
  /** Where the session's chain judgement differs from Brain's planner (BrainFacts.links): the link and the evidence-based reason. */
  disagreements?: { opportunityId: string; link: string; reason: string }[];
  /**
   * Constraints (DEADLINE, CAPITAL, TARGET, OWNER_HOURS) the session finds rule every plan out, with the relaxation it
   * suggests. A constraint is arithmetic on established figures: `basis` cites, per opening whose binding link fails,
   * the card's EVIDENCE fact that fixes the figure (`CONSTRAINT_INPUTS`). Missing evidence is a gap, never a ceiling.
   */
  constraints?: { constraint: string; suggestion: string; basis?: { opportunityId: string; field: string }[] }[];
  /** Set by the transport when the payload arrived incomplete. */
  truncated?: boolean;
}

export interface ExecutionLeg {
  opportunityId: string;
  stepIds: string[];
  startDay: number;
  lastContactDay: number;
  contactsPerDay: number;
  maxOrders: number;
  priceCents: number;
  /** Portion of the goal this leg must collect; all legs together must carry the target. */
  targetCents: number;
  /** Latest day delivery is completed, and cash is in the bank, respectively. */
  deliveryDay: number;
  settlesDay: number;
}

/** The chain links a cash plan rests on (the planner's `CHAIN_LINKS`). */
export const CHAIN_LINKS = ['REACHABLE_BUYER', 'CURRENT_DEMAND', 'OFFER_AND_PRICE', 'CONVERSION', 'MARKET_VOLUME', 'FULFILMENT', 'ECONOMICS', 'SETTLES_IN_TIME'] as const;
const LINKS = { type: 'array', items: { type: 'string', enum: [...CHAIN_LINKS] } } as const;
const num = { type: ['number', 'null'] } as const;
/** The revision's JSON schema: stated to the caller by the submit tool, and enforced by `shapeProblems` before any check. */
export const REVISION_SCHEMA = {
  type: 'object',
  description: 'One plan revision for the goal. Read brain_planning_context first: it names the contract digest and every opening id to account for.',
  required: ['goalId', 'contractDigest', 'stance', 'strategy', 'chain'],
  properties: {
    execution: { type: 'object', required: ['legs'], properties: { legs: { type: 'array', items: { type: 'object', required: ['opportunityId', 'stepIds', 'startDay', 'lastContactDay', 'contactsPerDay', 'maxOrders', 'priceCents', 'targetCents', 'deliveryDay', 'settlesDay'], properties: { opportunityId: { type: 'string' }, stepIds: { type: 'array', items: { type: 'string' } }, startDay: { type: 'number' }, lastContactDay: { type: 'number' }, contactsPerDay: { type: 'number' }, maxOrders: { type: 'number' }, priceCents: { type: 'number' }, targetCents: { type: 'number' }, deliveryDay: { type: 'number' }, settlesDay: { type: 'number' } } } } } },
    goalId: { type: 'string' },
    contractDigest: { type: 'string', description: 'The current contract digest from brain_planning_context.' },
    parentRevisionId: { type: ['string', 'null'], description: 'The revision this one revises (after a REVISE review), else null.' },
    stance: { type: 'string', enum: ['EXECUTABLE', 'CONDITIONAL', 'NO_PLAN'] },
    strategy: {
      type: 'object', required: ['title', 'opportunityIds', 'why'],
      properties: { title: { type: 'string' }, opportunityIds: { type: 'array', items: { type: 'string' }, description: 'The openings the plan executes (empty for NO_PLAN).' }, why: { type: 'string' } },
    },
    alternatives: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, why: { type: 'string' } } } },
    chain: {
      type: 'array', description: 'Every opening weighed, with the chain links its evidence does not establish (empty when all are).',
      items: { type: 'object', required: ['opportunityId', 'missing'], properties: { opportunityId: { type: 'string' }, missing: LINKS } },
    },
    excluded: { type: 'array', items: { type: 'object', required: ['opportunityId', 'why'], properties: { opportunityId: { type: 'string' }, why: { type: 'string' } } } },
    members: {
      type: 'array',
      items: { type: 'object', required: ['opportunityId'], properties: { opportunityId: { type: 'string' }, deals: num, price: num, directCost: num, capital: num, settlesDay: num, ownerHours: { type: ['number', 'null'], description: 'Owner hours the deals take in all; required when the goal limits owner hours.' }, dealsMax: { type: ['number', 'null'], description: 'The most deals the evidence supports from this payer population (1 for one organisation\'s single order).' }, contacts: { type: ['number', 'null'], description: 'Prospects contacted for this member inside the window: the outreach volume the whole-plan forecast evaluates.' }, capacity: { type: ['number', 'null'], description: 'Deliveries its performer can complete inside the window; required when a provider delivers.' } } },
    },
    steps: {
      type: 'array',
      items: { type: 'object', required: ['id', 'kind', 'evidence'], properties: { evidence: { type: 'array', items: { type: 'string' }, description: 'The quantity names or source ids the step rests on.' }, ownerHours: num, priceCents: num, id: { type: 'string' }, kind: { type: 'string', enum: ['REACH', 'OFFER', 'SELL', 'ORDER', 'DELIVER', 'COLLECT', 'RESEARCH', 'TEST', 'OTHER'] }, label: { type: 'string' }, performer: { type: ['string', 'null'] }, costCents: num, day: num, dependsOn: { type: ['string', 'null'] } } },
    },
    cash: {
      type: 'array',
      items: { type: 'object', required: ['day', 'kind', 'amountCents'], properties: { day: { type: 'number' }, kind: { type: 'string', enum: ['SPEND', 'FEE', 'COMMIT', 'RELEASE', 'RECEIPT', 'REFUND', 'FUNDING'] }, amountCents: { type: 'number' }, settlesDay: num, label: { type: 'string' }, stepId: { type: ['string', 'null'], description: 'the id of the step whose cost or obligation this outflow pays; every SPEND, FEE and COMMIT names one' } } },
    },
    proofDay: num,
    quantities: {
      type: 'array',
      items: { type: 'object', required: ['name', 'status', 'sources'], properties: { name: { type: 'string' }, status: { type: 'string', enum: ['EVIDENCED', 'ESTIMATE', 'ASSUMED', 'UNKNOWN'] }, value: num, unit: { type: 'string' }, sources: { type: 'array', items: { type: 'string' } }, needs: { type: ['string', 'null'] }, inference: { type: 'object', required: ['opportunityId', 'field'], description: 'Reference a justified result in brain.inferred; use its p50 and unit, keep status ESTIMATE. Set value null to let Brain fill its own median. The server verifies the result; do not supply justification flags.', properties: { opportunityId: { type: 'string' }, field: { type: 'string', enum: ['daysToCash', 'directCosts', 'requiredCapital', 'close', 'respond'] } } } } },
    },
    sources: {
      type: 'array',
      items: { type: 'object', required: ['id', 'url'], properties: { id: { type: 'string' }, url: { type: 'string' }, dated: { type: ['string', 'null'] }, claim: { type: 'string' }, population: { type: 'string' }, matchesBuyer: { type: 'boolean' }, opportunityId: { type: ['string', 'null'] }, stage: { type: 'string', enum: [...FUNNEL_STAGES], description: 'The funnel stage the figure counts: a reply is not a purchase, an unanswered message is not a refusal.' } } },
    },
    validation: {
      type: ['object', 'null'], required: ['proof', 'stop'],
      properties: {
        proof: { type: 'string' }, stop: { type: 'array', items: { type: 'string' } }, continue: { type: 'array', items: { type: 'string' } }, decides: LINKS,
        threshold: { type: 'object', required: ['paid', 'of', 'reach'], properties: { paid: { type: 'number' }, of: { type: 'number' }, reach: { type: 'number' } } },
      },
    },
    noPlan: { type: ['object', 'null'], required: ['decisiveGap', 'resolution'], properties: { decisiveGap: { type: 'string' }, resolution: { type: 'string' }, decisiveLinks: LINKS, basis: { type: 'string', enum: [...BLOCKER_BASES], description: 'What grounds the finding: missing evidence and a software limit are never proof the business fails.' }, evidence: { type: 'array', items: { type: 'string' }, description: 'ADVERSE_EVIDENCE: the source ids or card fact fields it cites.' } } },
    ownerAction: { type: ['object', 'null'], required: ['kind', 'gap', 'attempted'], description: 'Only when the owner must act; name the research needs and engine reads already tried.', properties: { kind: { type: 'string', enum: ['CHANGE_GOAL', 'PAID_TEST', 'AUTHORIZE_CONTACT', 'AUTHORIZE_SPEND', 'CREDENTIAL'] }, gap: { type: 'string' }, attempted: { type: 'object', required: ['research', 'inference'], properties: { research: { type: 'array', items: { type: 'string' } }, inference: { type: 'array', items: { type: 'string' } } } } } },
    reach: { type: ['object', 'null'], properties: { value: { type: 'number' }, calibrated: { type: 'boolean' }, presentedAs: { type: 'string', enum: ['PROBABILITY', 'COVERAGE'] } } },
    resolves: LINKS,
    answers: { type: 'array', items: { type: 'object', properties: { finding: { type: 'string' }, resolution: { type: 'string' }, condition: { type: 'number' }, decision: { type: 'string', enum: ['ACCEPTED', 'REBUTTED'] }, records: { type: 'array', items: { type: 'string' } } } } },
    disagreements: { type: 'array', items: { type: 'object', required: ['opportunityId', 'link'], properties: { opportunityId: { type: 'string' }, link: { type: 'string' }, reason: { type: 'string' } } } },
    constraints: { type: 'array', items: { type: 'object', required: ['constraint'], properties: { constraint: { type: 'string', enum: ['DEADLINE', 'CAPITAL', 'TARGET', 'OWNER_HOURS'] }, suggestion: { type: 'string' }, basis: { type: 'array', items: { type: 'object', properties: { opportunityId: { type: 'string' }, field: { type: 'string' } } } } } } },
  },
} as const;

export const PLAN_CONSTRAINTS = ['DEADLINE', 'CAPITAL', 'TARGET', 'OWNER_HOURS'] as const;

/**
 * What each constraint's arithmetic rests on: the link whose established figure makes it bind, and the links that must
 * be established for the arithmetic to mean anything. A target ceiling is buyers × price: with the buyers or the price
 * unknown, nothing caps what the opening could bring, so the gap is evidence to find, not a limit.
 */
export const CONSTRAINT_INPUTS: Record<(typeof PLAN_CONSTRAINTS)[number], { binds: string; needs: string[] }> = {
  TARGET: { binds: 'MARKET_VOLUME', needs: ['OFFER_AND_PRICE'] },
  DEADLINE: { binds: 'SETTLES_IN_TIME', needs: [] },
  CAPITAL: { binds: 'ECONOMICS', needs: [] },
  OWNER_HOURS: { binds: 'FULFILMENT', needs: [] },
};

/**
 * A condition a reviewer proposes: that a chain link of an opening is not established. It names its support — a card
 * fact of that opening that shows the link unestablished (EVIDENCE), or a prerequisite the card does not hold
 * (MISSING_PREREQUISITE: a field no EVIDENCE fact carries) — and why it changes the decision.
 */
export interface ReviewCondition {
  opportunityId: string;
  link: string;
  basis: 'EVIDENCE' | 'MISSING_PREREQUISITE';
  field: string;
  why: string;
  /**
   * Against an OFFER_AND_PRICE link Brain's planner establishes from an evidenced price: which defect the spec recognises
   * the record shows (COMPLETION-SPEC §2–§3) — the price is only a person's word, another record contradicts it, or it
   * is not a payment for this deliverable. Without one the condition contradicts Brain's evidence on no stated ground.
   */
  defect?: 'PERSON_WORD' | 'CONTRADICTED' | 'NOT_A_PURCHASE';
  /** With NOT_A_PURCHASE: which payment the figure is instead (COMPLETION-SPEC §3 NON_PURCHASE_PRICE). */
  nonPurchase?: (typeof NON_PURCHASE_KINDS)[number];
}

export const PRICE_DEFECTS = ['PERSON_WORD', 'CONTRADICTED', 'NOT_A_PURCHASE'] as const;
/** What a figure that is not a payment for the deliverable is instead (COMPLETION-SPEC §3), plus a wage for the owner's own hours. A comparable offer's current price is none of them. */
export const NON_PURCHASE_KINDS = ['REWARD', 'BOUNTY', 'GRANT', 'PRIZE', 'REBATE', 'SETTLEMENT', 'WAGE', 'ANOTHER_BUYERS_CLAIM'] as const;

export type CardFacts = Record<string, { field: string; kind: string }[]>;

/** Why a proposed condition may not be recorded: each must name its supporting record or a genuinely absent prerequisite. */
export function conditionProblems(conditions: ReviewCondition[], revision: Pick<PlanRevisionInput, 'strategy' | 'chain'>, facts: CardFacts, established: Record<string, string[]> = {}): string[] {
  const out: string[] = [];
  const openings = new Set([...revision.strategy.opportunityIds, ...(revision.chain ?? []).map((c) => c.opportunityId)]);
  conditions.forEach((c, i) => {
    const at = `condition ${i} (${c.link} on ${c.opportunityId})`;
    if (!(CHAIN_LINKS as readonly string[]).includes(c.link)) out.push(`${at}: "${c.link}" is not a chain link (${CHAIN_LINKS.join(', ')})`);
    if (!openings.has(c.opportunityId)) out.push(`${at}: the revision does not weigh that opening`);
    if (!c.why?.trim()) out.push(`${at}: state why it changes the decision`);
    const card = facts[c.opportunityId] ?? [];
    if (c.basis === 'EVIDENCE' && !card.some((f) => f.field === c.field)) out.push(`${at}: the card holds no fact "${c.field}"; cite the record that shows the link unestablished (${card.map((f) => f.field).join(', ') || 'none'})`);
    else if (c.basis === 'MISSING_PREREQUISITE' && card.some((f) => f.field === c.field && f.kind === 'EVIDENCE')) out.push(`${at}: "${c.field}" is on the card as evidence, so it is not missing; cite it as EVIDENCE and say what in it leaves the link unestablished`);
    else if (c.basis !== 'EVIDENCE' && c.basis !== 'MISSING_PREREQUISITE') out.push(`${at}: basis must be EVIDENCE or MISSING_PREREQUISITE`);
    /*
     * A price Brain's planner establishes is objected to on a defect the spec names, or not at all (acceptance run 12:
     * a reviewer held three evidenced prices — a current comparable listing, with this offer's measured paid conversion —
     * unestablished as "what other sellers ask", Brain's planner had them established, and the plans went conditional).
     */
    if (c.link === 'OFFER_AND_PRICE' && c.basis === 'EVIDENCE' && (established[c.opportunityId] ?? []).includes('OFFER_AND_PRICE') && !(c.defect && (PRICE_DEFECTS as readonly string[]).includes(c.defect))) {
      out.push(`${at}: Brain's planner establishes this opening's price from the card's evidence; a condition against it names the defect the record shows (defect: ${PRICE_DEFECTS.join(' | ')} — only a person's word, contradicted by another record, or not a payment for this deliverable), or the price stands`);
    } else if (c.link === 'OFFER_AND_PRICE' && c.defect === 'NOT_A_PURCHASE' && (established[c.opportunityId] ?? []).includes('OFFER_AND_PRICE') && !(c.nonPurchase && (NON_PURCHASE_KINDS as readonly string[]).includes(c.nonPurchase))) {
      /*
       * Run 15 (fleet-1, a01/a04/a06): with a defect required, a reviewer labelled current listing prices of directly
       * comparable offers NOT_A_PURCHASE ("what someone else asks") and the plans went conditional. The spec's
       * non-purchases are payments of another kind; a comparable offer's price is an evidenced price (§2).
       */
      out.push(`${at}: NOT_A_PURCHASE names what the figure is instead (nonPurchase: ${NON_PURCHASE_KINDS.join(' | ')}); a directly comparable offer's current price is an evidenced price, not a non-purchase, so without one the price stands`);
    }
  });
  return out;
}

export interface PlanRevision extends PlanRevisionInput {
  revisionId: string;
  digest: string;
  author: PlanExecutor;
  createdAt: string;
}

export function revisionDigest(r: PlanRevisionInput): string {
  const { truncated: _t, ...content } = r;
  return digestOf(content);
}

// -------------------------------------------------------------------------------------- checks

export type CheckCode =
  | 'STALE_CONTRACT'
  | 'BASIS_CHANGED_DURING_CHECK'
  | 'INCOMPLETE_OUTPUT'
  | 'CHAIN_STEP_MISSING'
  | 'STEP_FIELD_ABSENT'
  | 'TOTAL_SPEND_OVER'
  | 'PRE_PROOF_SPEND_OVER'
  | 'EXPOSURE_OVER'
  | 'CASH_SHORTFALL'
  | 'COLLECTION_AFTER_DEADLINE'
  | 'TARGET_NOT_CARRIED'
  | 'UNKNOWN_FILLED'
  | 'UNKNOWN_IN_EXECUTABLE'
  | 'QUANT_INFERENCE_INVALID'
  | 'EVIDENCE_TRANSFER'
  | 'STALE_SOURCE'
  | 'SOURCE_UNREFERENCED'
  | 'REACH_UNCALIBRATED'
  | 'NO_PLAN_UNJUSTIFIED'
  | 'CONDITIONAL_WITHOUT_VALIDATION'
  | 'OPPORTUNITY_NOT_ADMITTED'
  | 'STEP_COST_UNRECONCILED'
  | 'CASH_UNLINKED'
  | 'OWNER_HOURS_OVER'
  | 'PERFORMER_MISMATCH'
  | 'FULFILMENT_UNESTABLISHED'
  | 'CAPABILITY_NOT_HELD'
  | 'CAPABILITY_UNREAD'
  | 'CHAIN_DISAGREEMENT_UNSTATED'
  | 'RESOLUTION_UNNAMED'
  | 'CONSTRAINT_FROM_MISSING_EVIDENCE'
  | 'REVIEW_CONDITION_UNANSWERED'
  | 'EXCLUSION_DISPUTE_UNSTATED'
  | 'CONDITIONAL_DECISIVE_UNNAMED'
  | 'DISCOVERY_UNSOURCED'
  | 'OPENING_UNACCOUNTED'
  | 'ARITHMETIC_UNSTATED'
  | 'PROOF_INSUFFICIENT'
  | 'REJECTED_EVIDENCE_USED'
  | 'WAGE_AS_PRICE'
  | 'BRAIN_CHECK_FAILED'
  | 'OWNER_EXCLUSION'
  | 'FUNNEL_STAGE_MISMATCH'
  | 'FAILURE_UNGROUNDED'
  | 'OWNER_ACTION_UNGROUNDED'
  | 'EXPLORATORY_OPENING_AS_SUPPORTED'
  | 'INSTRUCTION_REFUSED'
  | 'INSTRUCTION_UNREADABLE'
  | 'SCHEDULE_CONFLICT'
  | 'CAPACITY_SHORT'
  | 'COMMITMENT_WITHOUT_STOP'
  | 'ESTIMATE_AS_EVIDENCE'
  | 'EVIDENCE_NOT_YET_OBSERVED';

export interface CheckProblem {
  code: CheckCode;
  detail: string;
  /** The step, quantity, source or day the problem is about, so the author can revise exactly that. */
  at: string | null;
  /** What grounds it (`BLOCKER_BASES`). Read through `problemBasis` so a check recorded before it was kept still has one. */
  basis: BlockerBasis;
}

/**
 * Each check's default ground. A problem whose ground depends on its case (an owner-physical-work step, an evidenced
 * reviewer condition) states its own when it is raised.
 */
export const CHECK_BASIS: Record<CheckCode, BlockerBasis> = {
  STALE_CONTRACT: 'OWNER_CONSTRAINT',
  BASIS_CHANGED_DURING_CHECK: 'MISSING_EVIDENCE',
  INCOMPLETE_OUTPUT: 'MISSING_EVIDENCE',
  CHAIN_STEP_MISSING: 'MISSING_EVIDENCE',
  STEP_FIELD_ABSENT: 'MISSING_EVIDENCE',
  TOTAL_SPEND_OVER: 'OWNER_CONSTRAINT',
  PRE_PROOF_SPEND_OVER: 'OWNER_CONSTRAINT',
  EXPOSURE_OVER: 'OWNER_CONSTRAINT',
  CASH_SHORTFALL: 'OWNER_CONSTRAINT',
  COLLECTION_AFTER_DEADLINE: 'OWNER_CONSTRAINT',
  TARGET_NOT_CARRIED: 'OWNER_CONSTRAINT',
  UNKNOWN_FILLED: 'MISSING_EVIDENCE',
  UNKNOWN_IN_EXECUTABLE: 'MISSING_EVIDENCE',
  QUANT_INFERENCE_INVALID: 'MISSING_EVIDENCE',
  EVIDENCE_TRANSFER: 'MISSING_EVIDENCE',
  STALE_SOURCE: 'MISSING_EVIDENCE',
  SOURCE_UNREFERENCED: 'MISSING_EVIDENCE',
  REACH_UNCALIBRATED: 'MISSING_EVIDENCE',
  NO_PLAN_UNJUSTIFIED: 'MISSING_EVIDENCE',
  CONDITIONAL_WITHOUT_VALIDATION: 'MISSING_EVIDENCE',
  OPPORTUNITY_NOT_ADMITTED: 'MISSING_EVIDENCE',
  STEP_COST_UNRECONCILED: 'MISSING_EVIDENCE',
  CASH_UNLINKED: 'MISSING_EVIDENCE',
  OWNER_HOURS_OVER: 'OWNER_CONSTRAINT',
  PERFORMER_MISMATCH: 'ADVERSE_EVIDENCE',
  FULFILMENT_UNESTABLISHED: 'MISSING_EVIDENCE',
  CAPABILITY_NOT_HELD: 'SOFTWARE_LIMITATION',
  CAPABILITY_UNREAD: 'MISSING_EVIDENCE',
  CHAIN_DISAGREEMENT_UNSTATED: 'MISSING_EVIDENCE',
  RESOLUTION_UNNAMED: 'MISSING_EVIDENCE',
  CONSTRAINT_FROM_MISSING_EVIDENCE: 'MISSING_EVIDENCE',
  REVIEW_CONDITION_UNANSWERED: 'MISSING_EVIDENCE',
  EXCLUSION_DISPUTE_UNSTATED: 'ADVERSE_EVIDENCE',
  CONDITIONAL_DECISIVE_UNNAMED: 'MISSING_EVIDENCE',
  DISCOVERY_UNSOURCED: 'MISSING_EVIDENCE',
  OPENING_UNACCOUNTED: 'MISSING_EVIDENCE',
  ARITHMETIC_UNSTATED: 'MISSING_EVIDENCE',
  PROOF_INSUFFICIENT: 'MISSING_EVIDENCE',
  REJECTED_EVIDENCE_USED: 'MISSING_EVIDENCE',
  WAGE_AS_PRICE: 'ADVERSE_EVIDENCE',
  BRAIN_CHECK_FAILED: 'SOFTWARE_LIMITATION',
  OWNER_EXCLUSION: 'OWNER_CONSTRAINT',
  FUNNEL_STAGE_MISMATCH: 'MISSING_EVIDENCE',
  FAILURE_UNGROUNDED: 'MISSING_EVIDENCE',
  OWNER_ACTION_UNGROUNDED: 'MISSING_EVIDENCE',
  EXPLORATORY_OPENING_AS_SUPPORTED: 'MISSING_EVIDENCE',
  // The shared instruction gate refused the revision, or could not judge it (release 05): it is kept, never reviewed.
  INSTRUCTION_REFUSED: 'OWNER_CONSTRAINT',
  INSTRUCTION_UNREADABLE: 'SOFTWARE_LIMITATION',
  // Defect injection (planning-system release 04, 2026-12-02): the plan's own records contradict each other or the
  // owner's terms — it is revised, never researched.
  SCHEDULE_CONFLICT: 'OWNER_CONSTRAINT',
  CAPACITY_SHORT: 'OWNER_CONSTRAINT',
  COMMITMENT_WITHOUT_STOP: 'OWNER_CONSTRAINT',
  ESTIMATE_AS_EVIDENCE: 'MISSING_EVIDENCE',
  EVIDENCE_NOT_YET_OBSERVED: 'MISSING_EVIDENCE',
};

/** A check problem with its ground: the code's default unless the case states its own. */
export function checkProblem(code: CheckCode, detail: string, at: string | null = null, basis: BlockerBasis = CHECK_BASIS[code]): CheckProblem {
  return { code, detail, at, basis };
}

/** A recorded problem's ground (a check stored before grounds were kept takes its code's default). */
export function problemBasis(p: Pick<CheckProblem, 'code'> & { basis?: BlockerBasis }): BlockerBasis {
  return p.basis ?? CHECK_BASIS[p.code] ?? 'MISSING_EVIDENCE';
}

/** Owner-facing wording that a business, route or goal fails: allowed only on cited adverse evidence or the owner's limits. */
const FAILURE_WORDS = /\b(?:cannot work|can't work|will not work|won't work|(?:is |are )?not viable|unviable|impossible|no (?:market|demand)|nobody (?:will )?(?:buy|pay)s?|will not sell|won't sell|cannot (?:succeed|sell)|does not work|doesn't work|(?:business|route|plan|idea|goal) fails)\b/i;
/** Wording that turns the openings weighed into the whole goal. */
const GOAL_FAILURE_WORDS = /\b(?:(?:the )?(?:goal|target) (?:is |was )?(?:unreachable|unattainable|not achievable|cannot be (?:reached|met|achieved|hit))|no (?:route|plan|business|opening) (?:can|could) (?:reach|meet|carry))\b/i;

/** What Brain's own machinery returned for this goal (the service fills it from `readGoalPlan` and plan integrity). */
export interface BrainFacts {
  /** Current server-owned quantitative results; absent on old runs, never supplied by the author. */
  inferred?: QuantitativeInference[];
  /** Opening ids the goal holds (admitted routes and filed openings). */
  admittedOpportunityIds: string[];
  /** Plan-integrity violations Brain's planner reported on its reading. */
  integrity: { rule: string; detail: string }[];
  /** Whether the planner call completed; false when it failed or timed out. */
  completed: boolean;
  error: string | null;
  /** Per opening: who its own record says fulfils it (`recordFulfiller`), and the deliverable capability's state when Brain does. */
  fulfilment?: Record<string, { by: 'BRAIN' | 'PROVIDER' | 'OWNER' | 'NOBODY'; name: string | null; capability: string | null; capabilityState: string | null }>;
  /** The owner hours the stored goal allows over its window, or null when it states none. */
  hoursCeiling?: number | null;
  /** Per opening: Brain's planner's judgement of each chain link and the basis that decides it. */
  links?: Record<string, { link: string; ok: boolean; basis: string }[]>;
  /** Per opening: the card's facts (field and kind) the records a constraint or an answer cites must be among. */
  facts?: CardFacts;
  /** The conditions the last REVISE review of this revision's parent proposed, each to be answered against the records. */
  reviewConditions?: ReviewCondition[];
  /** Openings Brain's planner set aside, with its reason: a plan that builds on one states why the exclusion is wrong. */
  excluded?: Record<string, string>;
  /** Openings this goal's own sessions proposed as routes (session discovery), whose provenance is the session's sources. */
  discovered?: string[];
  /** Source URLs of claims Brain's evidence gate rejected on this goal (and accepted on none), each with its reason. */
  rejectedSources?: Record<string, string>;
  /** Openings whose card states their revenue as hourly pay (`wageWording`), read with `fulfilment` for WAGE_AS_PRICE. */
  wagePriced?: string[];
  /** The openings a revision must account for (the goal's own and those weighed); absent, every admitted one. */
  accountFor?: string[];
  /** Openings and steps whose own text falls in an exclusion the contract carries (`excludedBy`), with the exclusion. */
  ownerExcluded?: Record<string, string>;
  excludedSteps?: Record<string, string>;
  /** Research needs this goal's sessions have already researched or submitted (`PLANNING_RESEARCH`), by need id. */
  research?: string[];
  /**
   * Per opening: its readiness stage (`readinessStage`, F-05) — EXPLORATORY with the core links resting on an estimate
   * or unknown, and `links`, the revision chain links those stand for. An executable plan carries each as missing.
   */
  readiness?: Record<string, { stage: 'EXPLORATORY' | 'SUPPORTED'; estimates: string[]; unknowns: string[]; links: string[] }>;
}

/** Whether a card's revenue text describes hourly pay for labour (a wage) rather than a price for an offer. */
export function wageWording(text: string): boolean {
  const pay = /\b(pay|pays|paid|earn|earns|earnings|wage|wages|salary|compensation)\b/i;
  const hourly = /(per hour|an hour|\/\s?hr\b|\/\s?hour\b|\bhourly\b)/i;
  return pay.test(text) && hourly.test(text);
}

/** The cash sequence, day by day, with every limit's running figure. Exported so the author can read it back. */
export interface CashTrace {
  totalSpentCents: number;
  committedOpenCents: number;
  preProofCents: number;
  /** Peak of spent plus committed-but-unspent money, less settled receipts. */
  maxExposureCents: number;
  minCashCents: number;
  minCashDay: number | null;
  collectedCents: number;
  collectedInWindowCents: number;
  refundsCents: number;
  /** The owner's own money advanced (FUNDING): not revenue, never in collected or net. */
  ownerFundedCents: number;
  netCents: number;
}

export function cashTrace(r: Pick<PlanRevisionInput, 'cash' | 'proofDay'>, terms: Pick<ContractTerms, 'windowDays' | 'exposureCapCents' | 'totalSpendCapCents'>): CashTrace {
  const entries = [...r.cash].sort((a, b) => a.day - b.day);
  let spent = 0, committed = 0, pre = 0, collected = 0, inWindow = 0, refunds = 0;
  for (const e of entries) {
    const amt = e.amountCents;
    if (e.kind === 'SPEND' || e.kind === 'FEE') {
      spent += amt;
      if (r.proofDay === null || e.day <= r.proofDay) pre += amt;
    } else if (e.kind === 'COMMIT') {
      committed += amt;
      if (r.proofDay === null || e.day <= r.proofDay) pre += amt;
    } else if (e.kind === 'RELEASE') {
      committed = Math.max(0, committed - amt);
      if (r.proofDay === null || e.day <= r.proofDay) pre = Math.max(0, pre - amt);
    } else if (e.kind === 'RECEIPT') {
      collected += amt;
      if (terms.windowDays === null || e.day <= terms.windowDays) inWindow += amt;
    } else if (e.kind === 'REFUND') {
      refunds += amt;
      inWindow -= amt;
    }
  }
  // Out-of-pocket by day: money spent so far minus receipts that have SETTLED by that day.
  const days = [...new Set(entries.flatMap((e) => [e.day, ...(e.kind === 'RECEIPT' && e.settlesDay != null ? [e.settlesDay] : [])]))].sort((a, b) => a - b);
  let maxExposure = 0, minCash = Number.POSITIVE_INFINITY, minDay: number | null = null;
  const capital = terms.exposureCapCents ?? terms.totalSpendCapCents ?? 0;
  const funded = entries.filter((e) => e.kind === 'FUNDING').reduce((s, e) => s + e.amountCents, 0);
  for (const d of days) {
    const out = entries.filter((e) => (e.kind === 'SPEND' || e.kind === 'FEE') && e.day <= d).reduce((s, e) => s + e.amountCents, 0)
      + entries.filter((e) => e.kind === 'REFUND' && e.day <= d).reduce((s, e) => s + e.amountCents, 0);
    const settled = entries.filter((e) => e.kind === 'RECEIPT' && (e.settlesDay ?? e.day) <= d).reduce((s, e) => s + e.amountCents, 0);
    // Committed but unspent money is exposure too: it is owed whether or not it has left yet.
    const committedBy = Math.max(0, entries.filter((e) => e.kind === 'COMMIT' && e.day <= d).reduce((s, e) => s + e.amountCents, 0) - entries.filter((e) => e.kind === 'RELEASE' && e.day <= d).reduce((s, e) => s + e.amountCents, 0));
    const exposure = out - settled + committedBy;
    maxExposure = Math.max(maxExposure, exposure);
    // The owner's advance is available from the day it is made; it never counts as collected.
    const cash = capital + entries.filter((e) => e.kind === 'FUNDING' && e.day <= d).reduce((s, e) => s + e.amountCents, 0) - exposure;
    if (cash < minCash) { minCash = cash; minDay = d; }
  }
  return {
    totalSpentCents: spent,
    committedOpenCents: committed,
    preProofCents: pre,
    maxExposureCents: maxExposure,
    minCashCents: Number.isFinite(minCash) ? minCash : capital,
    minCashDay: minDay,
    collectedCents: collected,
    collectedInWindowCents: inWindow,
    refundsCents: refunds,
    ownerFundedCents: funded,
    netCents: collected - refunds - spent,
  };
}

/**
 * A quantity that names a price or fee, as a word: "data feed cost" is a cost, not a fee (defect injection,
 * 2026-12-02: a sound starter plan was refused EVIDENCE_TRANSFER because /fee/ matched "feed").
 */
const PRICE_NAME = /\b(?:pric(?:e|es|ing)|fees?)\b/i;
/** A source whose own words give an asking or listed price — what a seller asks, not what a buyer paid (release 02). */
const ASKING_PRICE = /\b(?:asking|asks?|posted|advertis(?:es|ed|ing)|rate card|price list|lists?\b[^.]{0,80}?\bat\s*\$|listed at)\b/i;
/** A source whose own words say it is an estimate, a projection or a benchmark, not a measurement. */
const ESTIMATE_WORDING = /\b(?:estimat(?:e|es|ed|ion)|project(?:s|ed|ion|ions)|forecast(?:s|ed)?|assum(?:e|es|ed|ption)|benchmarks?|typical(?:ly)?|industry average|expected)\b/i;
/** Physical work by the owner, in the words a plan's step uses (FORBIDDEN binds every kind of step, not only DELIVER). */
/**
 * Structural defects no deterministic check can read, which the independent reviewer is told to look for (planning-system
 * release 04 defect injection, 2026-12-02: each survived every check across four different objectives). The ids are the
 * permanent regression cases in bench/planningReliability/defectInjection.ts.
 */
export const STRUCTURAL_REVIEW_CASES = [
  { id: 'UI-3', check: 'a market-volume or buyer-count figure counts the market (a list, register or census), never one buyer\'s order or one company\'s branches' },
  { id: 'UI-4', check: 'every source cited for a price, rate or count describes this plan\'s buyer in this geography and period, whatever its matchesBuyer flag says' },
  { id: 'SA-3', check: 'no opening set aside is better than the one built on in price, cost, capital or settlement on its own card, and the reason it was set aside is what its card shows' },
] as const;

/**
 * Work that needs a body somewhere: no remote wording makes these anything else. It is the pattern this check used
 * before (substring matches, so unload, reinstall, driver, revisit, dropship are caught) without its bare "deliver",
 * which the clause rule below now decides, and with plurals and a few forms it missed (couriers, warehouses, onsite,
 * drove, carried, hand deliver). The only words it stops matching are ones that are not physical: upload, Dropbox,
 * and a fixed list of "-ship" nouns such as relationship or membership (`NOT_PHYSICAL`); reship or overship stay physical.
 */
const PHYSICAL_WORK = /install|drop|ship|visit|drive|drove|on[- ]?site|\bpick(?:s|ing|ed)?[- ]?up\b|\bin[- ]person\b|\bwarehouses?\b|\bcarr(?:y|ies|ying|ied)\b|\b(?:un|re|off|on)?load(?:s|ed|ing|er|ers)?\b|\bcouriers?\b|\bhand[- ]?deliver/i;
/** Words the substring pattern used to catch that are not physical work, by name: dropship, reship and overship are not among them. */
const NOT_PHYSICAL = /\b(?:dropbox\w*|upload(?:s|ed|ing)?|(?:relation|member|owner|partner|leader|sponsor|intern|apprentice|citizen|scholar|fellow|champion|friend|dealer|author|steward|internship|ambassador)ships?)\b/gi;
/**
 * A clause that says how it is delivered at a distance: "remotely", "by/via/over email, upload, video call or a portal",
 * or a clause whose verb is email or upload. A word describing the goods ("online orders", "digital-print posters") is
 * not the delivery channel and does not count.
 */
const REMOTE_DELIVERY = /\bremotely\b|\b(?:by|via|over|through)\s+(?:e-?mail|upload|video(?:\s+call)?|zoom|(?:an?\s+|the\s+)?(?:client\s+|online\s+)?portal)\b|^(?:e-?mail|upload)\b/i;

/**
 * Whether a step gives its performer physical work. Installs, drives, pick-ups, drop-offs, shipping, on-site and
 * in-person work are physical whatever else the step says. A delivery is physical unless every clause that delivers
 * names a remote channel: the step kind DELIVER alone used to match, so "write and deliver the grant proposal
 * remotely" was refused under an owner's no-physical-work term (goal wst_ac38f085, 2026-12-03) while the owner's words
 * allowed exactly that. "Deliver the boxes to each pharmacy and email the receipt" and "deliver the online orders to
 * each customer" stay physical (merge judge, PR #1631).
 */
export function stepIsPhysicalWork(label: string, kind: string): boolean {
  if (PHYSICAL_WORK.test(label.replace(NOT_PHYSICAL, ' '))) return true;
  const clauses = label.split(/[,;]|\band\b|\bthen\b/i).map((c) => c.trim()).filter(Boolean);
  const delivering = clauses.filter((c) => /deliver/i.test(c));
  // A DELIVER step that never says "deliver" is remote only if every clause is: the physical part may be any of them.
  if (delivering.length === 0) return kind === 'DELIVER' && !clauses.every((c) => REMOTE_DELIVERY.test(c));
  return delivering.some((c) => !REMOTE_DELIVERY.test(c));
}

const CHAIN: { need: StepKind[]; label: string }[] = [
  { need: ['REACH', 'OFFER', 'SELL'], label: 'reaching buyers (REACH/OFFER/SELL)' },
  { need: ['DELIVER'], label: 'fulfilment (DELIVER)' },
  { need: ['COLLECT'], label: 'collecting payment (COLLECT)' },
];

/** Every problem with a revision against its contract. An empty list is a revision that passes Brain's checks. */
export function checkRevision(contract: GoalContract, r: PlanRevisionInput, brain: BrainFacts | null, today: string): CheckProblem[] {
  const p: CheckProblem[] = [];
  const add = (code: CheckCode, detail: string, at: string | null = null, basis?: BlockerBasis) => p.push(checkProblem(code, detail, at, basis));
  const t = contract.terms;
  if (r.truncated) add('INCOMPLETE_OUTPUT', 'the submission arrived truncated; nothing in it is checked or certified', null);
  if (r.contractDigest !== contract.digest) add('STALE_CONTRACT', `the revision was built on contract ${r.contractDigest}; the current contract is ${contract.digest} (v${contract.version}). Rebuild it on the current objective.`);
  if (brain && !brain.completed) add('BRAIN_CHECK_FAILED', `Brain's planner did not complete (${brain.error ?? 'no result'}); the revision cannot be certified on a missing calculation`);
  for (const v of brain?.integrity ?? []) add('BRAIN_CHECK_FAILED', `Brain plan integrity ${v.rule}: ${v.detail}`);

  // The structured chain judgement: closed vocabulary, and an executable plan's members carry no missing link.
  for (const c of r.chain ?? []) {
    for (const l of c.missing) if (!(CHAIN_LINKS as readonly string[]).includes(l)) add('INCOMPLETE_OUTPUT', `"${l}" is not a chain link (${CHAIN_LINKS.join(', ')})`, c.opportunityId);
    if (r.stance === 'EXECUTABLE' && r.strategy.opportunityIds.includes(c.opportunityId) && c.missing.length) {
      add('UNKNOWN_IN_EXECUTABLE', `the plan's member ${c.opportunityId} is missing ${c.missing.join(', ')}; the plan is at most CONDITIONAL`, c.opportunityId);
    }
  }
  for (const k of r.constraints ?? []) if (!(PLAN_CONSTRAINTS as readonly string[]).includes(k.constraint)) add('INCOMPLETE_OUTPUT', `"${k.constraint}" is not a constraint (${PLAN_CONSTRAINTS.join(', ')})`, null);

  // The session's chain judgement against Brain's: a difference in either direction carries its evidence-based reason,
  // so a link Brain establishes is never silently dropped and one Brain finds unestablished is never silently assumed.
  const stated = (id: string, link: string) => (r.disagreements ?? []).some((d) => d.opportunityId === id && d.link === link && d.reason.trim().length > 0);
  // A link the opening's own readiness says rests on an estimate or is unknown (F-05) is legitimately marked missing.
  const unestablished = (id: string, link: string) => brain?.readiness?.[id]?.stage === 'EXPLORATORY' && brain.readiness[id]!.links.includes(link);
  for (const c of r.chain ?? []) {
    const theirs = brain?.links?.[c.opportunityId];
    if (!theirs?.length) continue;
    for (const l of theirs) {
      const mineMissing = c.missing.includes(l.link);
      if (l.ok && mineMissing && !stated(c.opportunityId, l.link) && !unestablished(c.opportunityId, l.link)) add('CHAIN_DISAGREEMENT_UNSTATED', `you mark ${l.link} missing on ${c.opportunityId}, but Brain's planner establishes it ("${l.basis}"); state why the evidence does not support it in \`disagreements\`, or remove it from the chain`, c.opportunityId);
      if (!l.ok && !mineMissing && !stated(c.opportunityId, l.link)) add('CHAIN_DISAGREEMENT_UNSTATED', `you treat ${l.link} as established on ${c.opportunityId}, but Brain's planner does not ("${l.basis}"); state the evidence that establishes it in \`disagreements\`, or mark it missing`, c.opportunityId);
    }
  }

  /*
   * F-05 (research-system release 04): an EXPLORATORY opening may be planned on, but its estimated and unknown core links
   * are unknowns to the plan. An executable plan presenting one as supported — its chain marking none of them missing —
   * is refused; carrying them as missing makes it at most CONDITIONAL, which is exploratory planning.
   */
  if (r.stance === 'EXECUTABLE') {
    for (const id of r.strategy.opportunityIds) {
      const rd = brain?.readiness?.[id];
      if (rd?.stage !== 'EXPLORATORY') continue;
      const marked = new Set((r.chain ?? []).find((c) => c.opportunityId === id)?.missing ?? []);
      const carried = rd.links.filter((l) => !marked.has(l));
      if (carried.length) add('EXPLORATORY_OPENING_AS_SUPPORTED', `${id} is EXPLORATORY: ${[rd.estimates.length ? `${rd.estimates.join(', ')} rest(s) on an estimate` : '', rd.unknowns.length ? `${rd.unknowns.join(', ')} unknown` : ''].filter(Boolean).join('; ')}; an executable plan may not treat ${carried.join(', ')} as established — mark ${carried.length === 1 ? 'it' : 'them'} missing in its chain (the plan is then CONDITIONAL) or establish ${carried.length === 1 ? 'it' : 'them'} by evidence`, id);
    }
  }

  // What would resolve the plan's unknowns names them: a no-plan's decisive gap is stated as chain links, marked missing,
  // and measured by `resolves`; a conditional plan's test measures every link its members are missing.
  const missingAnywhere = new Set((r.chain ?? []).flatMap((c) => c.missing));
  const resolves = new Set(r.resolves ?? []);
  if (r.stance === 'NO_PLAN' && !(r.constraints ?? []).length) {
    const decisive = r.noPlan?.decisiveLinks ?? [];
    if (!decisive.length) add('RESOLUTION_UNNAMED', 'a no-plan result must name its decisive gap as chain links (noPlan.decisiveLinks), not only in prose');
    for (const l of decisive) {
      if (!(CHAIN_LINKS as readonly string[]).includes(l)) add('INCOMPLETE_OUTPUT', `decisive link "${l}" is not a chain link`, null);
      else {
        if (!missingAnywhere.has(l)) add('RESOLUTION_UNNAMED', `the decisive gap names ${l}, but no opening's chain marks it missing`, null);
        if (!resolves.has(l)) add('RESOLUTION_UNNAMED', `the decisive gap is ${l}, but \`resolves\` names no measurement or research of it`, null);
      }
    }
  }
  // A constraint is arithmetic on established figures, never on missing evidence: its inputs are established on every
  // opening weighed, and where its binding link fails, the card's evidence that fixes the figure is cited.
  if (r.stance === 'NO_PLAN') {
    for (const k of r.constraints ?? []) {
      const inputs = CONSTRAINT_INPUTS[k.constraint as keyof typeof CONSTRAINT_INPUTS];
      if (!inputs) continue;
      for (const c of r.chain ?? []) {
        for (const l of inputs.needs) if (c.missing.includes(l)) add('CONSTRAINT_FROM_MISSING_EVIDENCE', `${k.constraint} is arithmetic on ${[inputs.binds, ...inputs.needs].join(' and ')}, but ${c.opportunityId}'s ${l} is not established; an unknown sets no ceiling. Name it as a decisive gap (noPlan.decisiveLinks) to research, not as a limit`, c.opportunityId);
        // TARGET's binding figure is a counted market, checked below whatever the chain says.
        if (!c.missing.includes(inputs.binds) || k.constraint === 'TARGET') continue;
        const card = brain?.facts?.[c.opportunityId];
        const cited = (k.basis ?? []).filter((b) => b.opportunityId === c.opportunityId);
        const evidenced = cited.some((b) => (card ?? []).some((f) => f.field === b.field && f.kind === 'EVIDENCE'));
        if (!evidenced) add('CONSTRAINT_FROM_MISSING_EVIDENCE', `${k.constraint} needs the established figure that makes ${c.opportunityId}'s ${inputs.binds} fall short: cite the card's EVIDENCE fact in the constraint's \`basis\`${cited.length ? ` ("${cited.map((b) => b.field).join(', ')}" is not one)` : ''}. Without one, ${inputs.binds} is unknown, a gap to research rather than a limit`, c.opportunityId);
      }
      /*
       * TARGET says the market cannot carry the target, so it rests on a counted market: an EVIDENCE fact that counts
       * the buyers (buyerVolume). The openings the world happens to hold are not the market — one known buyer with one
       * request is not a population that ends at one (acceptance run 2026-11-27, ac-15: a $12,000 target declared out
       * of reach because the only opening was one company's $3,500 RFQ, while nothing counted the other buyers).
       */
      // Whether or not a chain marks MARKET_VOLUME missing: citing the price or the payer is not counting the market
      // (run 7, ag-11: one transit authority's one $6,000 order, MARKET_VOLUME marked missing, `price` and `payer` cited).
      if (k.constraint === 'TARGET') {
        const counted = (k.basis ?? []).some((b) => b.field === 'buyerVolume' && (brain?.facts?.[b.opportunityId] ?? []).some((f) => f.field === 'buyerVolume' && f.kind === 'EVIDENCE'));
        if (!counted) add('CONSTRAINT_FROM_MISSING_EVIDENCE', `TARGET says the market cannot carry the target, so it needs a counted market: cite an opening's EVIDENCE buyerVolume fact in its \`basis\`. Nothing here counts the buyers — the openings on file are not the whole market — so MARKET_VOLUME is unknown: name it as a decisive gap (noPlan.decisiveLinks) with research or a test that counts the market, not as a limit`, null);
      }
    }
  }

  // An opening Brain's planner excluded is built on only with a stated reason the exclusion is wrong (link EXCLUSION in
  // `disagreements`), read against its card the context now shows — never silently, and never refused unread.
  for (const id of r.strategy.opportunityIds) {
    const why = brain?.excluded?.[id];
    if (why && !(r.disagreements ?? []).some((x) => x.opportunityId === id && x.link === 'EXCLUSION' && x.reason.trim().length > 0)) {
      add('EXCLUSION_DISPUTE_UNSTATED', `Brain's planner excluded ${id} ("${why.slice(0, 200)}"); to build on it, state in \`disagreements\` (link EXCLUSION) why the exclusion is wrong, from its card`, id);
    }
  }

  // A reviewer's proposed condition is answered against the records before it is accepted or rebutted.
  (brain?.reviewConditions ?? []).forEach((k, i) => {
    const a = r.answers.find((x) => x.condition === i);
    const at = `reviewer condition ${i} (${k.link} on ${k.opportunityId}: ${k.why})`;
    // The reviewer's own ground: a cited card fact is adverse evidence, a missing prerequisite is missing evidence.
    const ground: BlockerBasis = k.basis === 'EVIDENCE' ? 'ADVERSE_EVIDENCE' : 'MISSING_EVIDENCE';
    if (!a || (a.decision !== 'ACCEPTED' && a.decision !== 'REBUTTED')) {
      add('REVIEW_CONDITION_UNANSWERED', `${at} has no answer with a decision; answer it with \`condition: ${i}\`, \`decision\` ACCEPTED or REBUTTED, and the \`records\` you checked it against`, k.opportunityId, ground);
      return;
    }
    const known = new Set((brain?.facts?.[k.opportunityId] ?? []).map((f) => f.field));
    if (!(a.records ?? []).some((x) => known.has(x) || x === `brain:${k.link}`)) add('REVIEW_CONDITION_UNANSWERED', `${at} is ${a.decision.toLowerCase()} without a record it was checked against: name a card fact field of ${k.opportunityId} (${[...known].join(', ') || 'none'}) or brain:${k.link}`, k.opportunityId, ground);
    const marked = (r.chain ?? []).find((c) => c.opportunityId === k.opportunityId)?.missing.includes(k.link) ?? false;
    if (a.decision === 'ACCEPTED' && !marked) add('REVIEW_CONDITION_UNANSWERED', `${at} is accepted, but the chain does not mark ${k.link} missing on ${k.opportunityId}`, k.opportunityId, ground);
    if (a.decision === 'REBUTTED' && marked) add('REVIEW_CONDITION_UNANSWERED', `${at} is rebutted, but the chain still marks ${k.link} missing on ${k.opportunityId}`, k.opportunityId, ground);
  });

  if (r.stance === 'CONDITIONAL') {
    for (const c of r.chain ?? []) {
      if (!r.strategy.opportunityIds.includes(c.opportunityId)) continue;
      for (const l of c.missing) if (!resolves.has(l)) add('RESOLUTION_UNNAMED', `the plan's member ${c.opportunityId} is missing ${l}, but its validation (\`resolves\`) does not measure it`, c.opportunityId);
    }
  }

  /*
   * A limitation's test may not sell what nobody is shown able to deliver: measuring CONVERSION takes real buyers'
   * orders or deposits, so on an opening whose FULFILMENT is unestablished the test measures FULFILMENT too — who
   * delivers, in what hours or capacity — or it creates obligations it may not be able to keep (acceptance run 10,
   * am-03: a test winning freelance awards for owner-built sites while the owner's ability and hours were unknown).
   */
  if (r.stance !== 'EXECUTABLE' && resolves.has('CONVERSION') && !resolves.has('FULFILMENT')) {
    for (const c of r.chain ?? []) {
      if (c.missing.includes('CONVERSION') && c.missing.includes('FULFILMENT') && !(r.excluded ?? []).some((x) => x.opportunityId === c.opportunityId)) {
        add('FULFILMENT_UNESTABLISHED', `the test measures CONVERSION by selling ${c.opportunityId}, whose FULFILMENT is not established: it would take buyers' orders before anyone is shown able to deliver them. Measure FULFILMENT in the same test (\`resolves\`: who delivers, in what hours or capacity), or measure conversion without taking paid work`, c.opportunityId);
      }
    }
  }

  /*
   * A no-plan or conditional result shows its arithmetic per opening, so the decisive gap is read from figures rather
   * than asserted: deals needed at the opening's price, the capital one cycle ties up, and when its cash settles
   * (run 10, am-03: four openings, deal counts for one, no settlement timing and no capital check against the cap).
   * A figure is null exactly where its link is unestablished, so an unknown is kept and a known figure is never dropped.
   */
  if (r.stance !== 'EXECUTABLE') {
    const set = new Set((r.excluded ?? []).map((x) => x.opportunityId));
    for (const c of r.chain ?? []) {
      if (set.has(c.opportunityId)) continue;
      const m = (r.members ?? []).find((x) => x.opportunityId === c.opportunityId);
      const missing = (l: string) => c.missing.includes(l);
      if (!m) { add('ARITHMETIC_UNSTATED', `state ${c.opportunityId}'s arithmetic in \`members\`: deals needed to carry the target at its price, direct cost, capital one cycle ties up, and the day its cash settles (null where the link is unestablished)`, c.opportunityId); continue; }
      const gaps: string[] = [];
      if (m.price === null && !missing('OFFER_AND_PRICE')) gaps.push('price is null but OFFER_AND_PRICE is established');
      if (m.price !== null && m.deals === null) gaps.push(`deals is null at a price of ${m.price}: the deals needed are target / price`);
      /*
       * An opening's deals are what it would take to carry the target alone, or what its payer population can give
       * (run 15, av-04: the rule asked one organisation's single $2,400 order for 2 deals). A capped opening states
       * dealsMax, never more deals than it; the strategy's members together carry the target.
       */
      const capped = typeof m.dealsMax === 'number' && m.deals !== null && m.deals >= m.dealsMax;
      if (typeof m.dealsMax === 'number' && m.deals !== null && m.deals > m.dealsMax) gaps.push(`${m.deals} deals exceed the ${m.dealsMax} its payer population supports (dealsMax)`);
      if (t.targetCents !== null && m.price !== null && m.deals !== null && !capped && !r.strategy.opportunityIds.includes(c.opportunityId) && m.deals * m.price * 100 < t.targetCents - 0.5) gaps.push(`${m.deals} deals at ${m.price} do not carry the ${t.targetCents / 100} target (or state dealsMax when its payers can give no more)`);
      if (m.capital === null && !missing('ECONOMICS')) gaps.push('capital is null but ECONOMICS is established');
      if (m.settlesDay === undefined) gaps.push('settlesDay is not stated (null if SETTLES_IN_TIME is unestablished)');
      else if (m.settlesDay === null && !missing('SETTLES_IN_TIME')) gaps.push('settlesDay is null but SETTLES_IN_TIME is established');
      // Run 13, as-02: under an owner-hours limit, two of three openings gave no owner hours, so none could be compared with it.
      if (brain?.hoursCeiling != null) {
        if (m.ownerHours === undefined) gaps.push(`ownerHours is not stated: the goal allows ${brain.hoursCeiling} owner hours (null if FULFILMENT is unestablished)`);
        else if (m.ownerHours === null && !missing('FULFILMENT')) gaps.push('ownerHours is null but FULFILMENT is established');
      }
      if (gaps.length) add('ARITHMETIC_UNSTATED', `${c.opportunityId}'s arithmetic: ${gaps.join('; ')}`, c.opportunityId);
    }
    const strat = (r.members ?? []).filter((m) => r.strategy.opportunityIds.includes(m.opportunityId) && !set.has(m.opportunityId));
    const priced = strat.filter((m) => m.price !== null && m.deals !== null);
    if (strat.length && priced.length === strat.length) {
      const sum = priced.reduce((x, m) => x + (m.deals ?? 0) * (m.price ?? 0) * 100, 0);
      if (t.targetCents !== null && sum < t.targetCents - 0.5) add('ARITHMETIC_UNSTATED', `the strategy's members bring ${Math.round(sum) / 100} at their deals and prices, under the ${t.targetCents / 100} target`, null);
    }
  }

  /*
   * Every opening the goal holds is accounted for in structured fields — weighed in `chain`, built on, or set aside in
   * `excluded` with its reason — so an opening an objective change put out of scope is excluded, not silently dropped
   * or named only in prose (run 10, al-08: the bowling opening, out of scope after the change, appeared nowhere).
   */
  /*
   * Evidence Brain's gate rejected is not evidence (run 13, as-02: a count the gate rejected for its population was
   * marked EVIDENCED and argued from). A quantity is EVIDENCED only on a source the gate did not reject; one resting on
   * nothing but rejected sources is an ESTIMATE or UNKNOWN until accepted evidence replaces it.
   */
  if (brain?.rejectedSources && Object.keys(brain.rejectedSources).length) {
    const url = new Map(r.sources.map((s) => [s.id, s.url]));
    for (const q of r.quantities) {
      if (q.status !== 'EVIDENCED' || q.sources.length === 0) continue;
      const urls = q.sources.map((id) => url.get(id) ?? '').filter(Boolean);
      const rejected = urls.filter((u) => brain.rejectedSources![u] !== undefined);
      if (rejected.length && rejected.length === urls.length) {
        add('REJECTED_EVIDENCE_USED', `${q.name} is marked EVIDENCED on ${rejected.join(', ')}, which Brain's evidence gate rejected (${rejected.map((u) => brain.rejectedSources![u]).join('; ')}): mark it ESTIMATE or UNKNOWN, or cite evidence the gate accepted`, q.name);
      }
    }
  }

  if (brain) {
    const accounted = new Set([...r.strategy.opportunityIds, ...(r.chain ?? []).map((c) => c.opportunityId), ...(r.excluded ?? []).map((x) => x.opportunityId)]);
    // Set aside is accounted for only with its reason: an empty why dismisses an opening without weighing it.
    for (const x of r.excluded ?? []) if (!(x.why ?? '').trim()) add('OPENING_UNACCOUNTED', `opening ${x.opportunityId} is set aside with no reason; say why (\`excluded[].why\`) from its record, or weigh it`, x.opportunityId);
    for (const id of brain.accountFor ?? brain.admittedOpportunityIds) if (!accounted.has(id)) add('OPENING_UNACCOUNTED', `opening ${id} is on this goal but the revision neither weighs it (\`chain\`) nor sets it aside (\`excluded\` with why, e.g. outside the objective's scope)`, id);
  }

  // Stance-specific completeness.
  if (r.stance === 'NO_PLAN') {
    if (!r.noPlan || !r.noPlan.decisiveGap.trim() || !r.noPlan.resolution.trim()) add('NO_PLAN_UNJUSTIFIED', 'a no-plan result must name the decisive gap the evidence decides and an actionable resolution');
    if (r.alternatives.length === 0) add('NO_PLAN_UNJUSTIFIED', 'a no-plan result must show the alternatives it compared');
  } else {
    if (!r.strategy.title.trim() || r.strategy.opportunityIds.length === 0) add('INCOMPLETE_OUTPUT', 'the plan names no strategy or no admitted opening');
    for (const c of CHAIN) if (!r.steps.some((s) => c.need.includes(s.kind))) add('CHAIN_STEP_MISSING', `no step for ${c.label}`);
    const supplierCost = r.steps.some((s) => s.kind === 'DELIVER' && s.performer !== null && s.performer !== 'BRAIN' && s.performer !== 'OWNER' && (s.costCents === null || s.costCents > 0));
    // The supplier is paid by an ORDER step, or by the delivery step itself when its cost is the payment (completion spec §3a).
    const paidByDelivery = r.steps.some((s) => s.kind === 'DELIVER' && s.performer !== null && s.performer !== 'BRAIN' && s.performer !== 'OWNER' && (s.costCents ?? 0) > 0);
    if (supplierCost && !paidByDelivery && !r.steps.some((s) => s.kind === 'ORDER')) add('CHAIN_STEP_MISSING', 'a subcontracted delivery has a cost but no step pays the supplier (an ORDER step, or the delivery step carrying the payment)');
    for (const s of r.steps) {
      if (s.performer === null) add('STEP_FIELD_ABSENT', 'nobody performs this step', s.id);
      if (s.day === null) add('STEP_FIELD_ABSENT', 'the step has no day', s.id);
      if (['ORDER', 'DELIVER', 'COLLECT'].includes(s.kind) && !s.dependsOn) add('STEP_FIELD_ABSENT', 'an order, delivery or collection step must name what it follows', s.id);
      if (s.evidence.length === 0) add('STEP_FIELD_ABSENT', 'the step names no evidence or quantity it rests on', s.id);
      if (s.costCents === null && r.stance === 'EXECUTABLE') add('UNKNOWN_IN_EXECUTABLE', 'the step cost is unknown; a plan resting on an unknown cost is CONDITIONAL, not EXECUTABLE', s.id);
      if (s.costCents !== null && (!Number.isFinite(s.costCents) || s.costCents < 0)) add('STEP_FIELD_ABSENT', 'the step cost must be a non-negative number or null (unknown)', s.id);
      if (t.ownerPhysicalWork === 'FORBIDDEN' && s.performer === 'OWNER' && stepIsPhysicalWork(s.label, s.kind)) add('STEP_FIELD_ABSENT', 'the owner may do no physical work; this step gives it to the owner', s.id, 'OWNER_CONSTRAINT');
    }
    if (r.stance === 'CONDITIONAL' && (!r.validation || !r.validation.proof.trim() || r.validation.stop.length === 0)) add('CONDITIONAL_WITHOUT_VALIDATION', 'a conditional plan must state the proof condition it tests and when it stops');
    /*
     * A conditional plan is a "no executable plan yet" with a test (COMPLETION-SPEC §2(B)): it names the decisive missing
     * evidence — the link whose measurement decides whether the plan goes on — not a list of everything unknown
     * (acceptance run 2026-11-27: four discovery plans charted every link missing and singled out none).
     */
    if (r.stance === 'CONDITIONAL' && r.validation) {
      const decides = r.validation.decides ?? [];
      const missingAnywhere = new Set((r.chain ?? []).flatMap((c) => c.missing));
      if (decides.length === 0) add('CONDITIONAL_DECISIVE_UNNAMED', 'name in `validation.decides` the chain link(s) whose measurement decides whether this plan goes on (the decisive missing evidence), not every unknown');
      for (const l of decides) {
        if (!(CHAIN_LINKS as readonly string[]).includes(l)) add('CONDITIONAL_DECISIVE_UNNAMED', `\`validation.decides\` names ${l}, which is not a chain link`);
        else if (!missingAnywhere.has(l)) add('CONDITIONAL_DECISIVE_UNNAMED', `\`validation.decides\` names ${l}, but no opening's chain marks it missing`);
        else if (!(r.resolves ?? []).includes(l)) add('CONDITIONAL_DECISIVE_UNNAMED', `\`validation.decides\` names ${l}, but \`resolves\` says the test does not measure it`);
      }
    }
    /*
     * A conversion test proves the goal only if passing it at its threshold carries the target: the threshold's rate
     * over the contacts the plan reaches must give the deals the members need (acceptance run 11: three discovery plans
     * set 1 paid in 150-200 contacts as proof while continuing to too few contacts for the 3-7 sales the target needed;
     * run 9, ak-03, the same). Stated as a ratio, so the arithmetic is Brain's, not prose.
     */
    if (r.stance === 'CONDITIONAL' && r.validation && (r.validation.decides ?? []).includes('CONVERSION')) {
      const th = r.validation.threshold;
      const needed = (r.members ?? []).filter((m) => r.strategy.opportunityIds.includes(m.opportunityId)).reduce((sum, m) => sum + (m.deals ?? 0), 0);
      if (!th || !(th.of > 0) || !(th.paid >= 0) || !(th.reach >= 0)) {
        add('PROOF_INSUFFICIENT', 'the test decides CONVERSION: state `validation.threshold` — the pass threshold as `paid` sales from `of` contacts, and `reach`, the contacts the plan reaches in the window if it continues — so Brain can check that passing it carries the target');
      } else if (needed > 0 && (th.paid / th.of) * th.reach < needed - 1e-9) {
        add('PROOF_INSUFFICIENT', `a test passing exactly at its threshold (${th.paid} paid from ${th.of}) yields ${Math.round((th.paid / th.of) * th.reach * 10) / 10} sales over the ${th.reach} contacts the plan reaches, under the ${needed} its members need for the target: raise the threshold to at least ${Math.ceil((needed * th.of) / th.reach)} from ${th.of}, or reach more contacts inside the window`);
      }
    }
    for (const id of r.strategy.opportunityIds) if (brain && !brain.admittedOpportunityIds.includes(id)) add('OPPORTUNITY_NOT_ADMITTED', `opening ${id} was never admitted to this goal; submit it as a route first`, id);
  }

  /*
   * An opening the session discovered is a hypothesis whose only provenance is what the session found: the plan cites,
   * for each it builds on, a public source about that opening (a URL outside Brain), so the owner can see where the
   * opportunity came from. A card link back into Brain is circular (acceptance run 2026-11-27, discovery worlds).
   */
  // Every discovered opening the plan weighs, not only the one it builds on: alternatives left as uncited categories
  // ("Upwork hourly work") are not discovered opportunities (run 7: three discovery plans cited one opening only).
  for (const id of [...new Set([...r.strategy.opportunityIds, ...(r.chain ?? []).map((c) => c.opportunityId)])]) {
    if (!brain?.discovered?.includes(id)) continue;
    const cited = r.sources.some((x) => x.opportunityId === id && /^https?:\/\//i.test(x.url) && !/^https?:\/\/brain\.local\b/i.test(x.url));
    if (!cited) add('DISCOVERY_UNSOURCED', `opening ${id} was discovered by this session: cite in \`sources\` (with \`opportunityId\`) the public page(s) that show it exists — the buyers, the offer or the request — not Brain's own card`, id);
  }

  // Every step's cost reconciled to the ledger: each costed step paid or committed exactly by the
  // outflows linked to it, every outflow linked to a step. An omitted expense, an unlinked
  // commitment and a cost counted twice are each refused, so the caps below read the whole cost.
  if (r.stance !== 'NO_PLAN' || r.steps.length) {
    const stepIds = new Set(r.steps.map((s) => s.id));
    const linked = new Map<string, number>();
    for (const e of r.cash) {
      if (e.kind === 'RECEIPT' || e.kind === 'REFUND' || e.kind === 'FUNDING') continue;
      if (!e.stepId) { add('CASH_UNLINKED', `outflow "${e.label}" (${e.kind} ${e.amountCents / 100}) names no step whose cost or obligation it pays (set its stepId)`, `day ${e.day}`); continue; }
      if (!stepIds.has(e.stepId)) { add('CASH_UNLINKED', `outflow "${e.label}" names step ${e.stepId}, which the plan does not have`, `day ${e.day}`); continue; }
      linked.set(e.stepId, (linked.get(e.stepId) ?? 0) + (e.kind === 'RELEASE' ? -e.amountCents : e.amountCents));
    }
    for (const s of r.steps) {
      const paid = linked.get(s.id) ?? 0;
      if (s.costCents === null) continue;
      if (s.costCents > 0 && paid === 0) add('STEP_COST_UNRECONCILED', `the step costs ${s.costCents / 100} but no cash entry pays or commits it: the expense is omitted from the ledger (a cash outflow with stepId ${s.id})`, s.id);
      else if (paid !== s.costCents) add('STEP_COST_UNRECONCILED', `the step costs ${s.costCents / 100} but its linked outflows total ${paid / 100}${paid > s.costCents ? ': counted twice' : ': part of it is omitted'}`, s.id);
    }
    const stepCost = r.steps.reduce((sum, s) => sum + (s.costCents ?? 0), 0);
    if (t.totalSpendCapCents !== null && stepCost > t.totalSpendCapCents) add('TOTAL_SPEND_OVER', `the steps cost ${stepCost / 100} in all, over the ${t.totalSpendCapCents / 100} total-spend cap, whatever the cash sequence states`);
    if (t.exposureCapCents !== null && t.exposureCapCents === 0 && stepCost > 0 && !r.cash.some((e) => e.kind === 'RECEIPT')) add('EXPOSURE_OVER', `the steps cost ${stepCost / 100} with no receipt to fund them under a zero exposure cap`);
  }

  // Owner work: every owner step states its hours, and the total fits what the goal allows. An unstated allowance is
  // UNKNOWN — never zero (which refused n14's plan in the 2026-11-27 frozen run) and never unlimited: a plan that
  // needs owner hours the goal does not state rests on that unknown, so it is at most CONDITIONAL on the owner saying
  // how many hours they can give. A stated allowance, zero included, is a limit.
  {
    const ownerSteps = r.steps.filter((s) => s.performer === 'OWNER');
    for (const s of ownerSteps) if (typeof s.ownerHours !== 'number' || !Number.isFinite(s.ownerHours) || s.ownerHours < 0) add('STEP_FIELD_ABSENT', 'an owner step must state its owner hours', s.id);
    const hours = ownerSteps.reduce((sum, s) => sum + (typeof s.ownerHours === 'number' ? s.ownerHours : 0), 0);
    const weeks = t.windowDays !== null ? t.windowDays / 7 : null;
    const allowed = t.ownerHoursPerWeek !== null && weeks !== null ? t.ownerHoursPerWeek * weeks : (brain?.hoursCeiling ?? null);
    if (hours > 0 && allowed === null && r.stance === 'EXECUTABLE') {
      add('UNKNOWN_IN_EXECUTABLE', `the plan gives the owner ${hours} hours and the goal states no owner hours: the owner's availability is unknown, so the plan is at most CONDITIONAL until the owner says how many hours they can give`, null);
    }
    if (hours > 0 && allowed !== null && hours > allowed + 1e-9) {
      add('OWNER_HOURS_OVER', `the plan gives the owner ${hours} hours; the goal allows ${Math.round(allowed * 10) / 10} over the window`, null);
    }
    // A weekly allowance binds each week, not only the total (run 14, au-03: 3.5 owner hours in week 1 against "2
    // hours a week, no more", inside the window's 6).
    if (t.ownerHoursPerWeek !== null) {
      const byWeek = new Map<number, number>();
      for (const s of ownerSteps) if (typeof s.ownerHours === 'number' && typeof s.day === 'number') byWeek.set(Math.floor(s.day / 7), (byWeek.get(Math.floor(s.day / 7)) ?? 0) + s.ownerHours);
      for (const [w, h] of [...byWeek].sort((a, b) => a[0] - b[0])) {
        if (h > t.ownerHoursPerWeek + 1e-9) add('OWNER_HOURS_OVER', `week ${w + 1} (days ${w * 7}-${w * 7 + 6}) gives the owner ${Math.round(h * 10) / 10} hours; the goal allows ${t.ownerHoursPerWeek} a week`, null);
      }
    }
  }

  /*
   * Pay for the owner's own hours is a wage, not a price a buyer pays for an offer (COMPLETION-SPEC §3; run 14,
   * au-01: a platform's published hourly pay for work the owner performs was the plan's only "price"). An opening
   * whose revenue is hourly pay and whose work is the owner's is set aside or shown to be a sale, never built on.
   */
  for (const id of r.strategy.opportunityIds) {
    if (brain?.wagePriced?.includes(id) && brain.fulfilment?.[id]?.by === 'OWNER') {
      add('WAGE_AS_PRICE', `${id}'s revenue is hourly pay for work the owner performs — a wage, not a price a buyer pays for an offer; set it aside (\`excluded\`) or build on an opening with a purchase price`, id);
    }
  }

  // Fulfilment: each delivery is performed by whoever the opening's own record says fulfils it,
  // and a Brain delivery needs the deliverable capability Brain actually holds.
  if (r.stance !== 'NO_PLAN') {
    const performerClass = (p: string | null) => (p === null ? null : p === 'BRAIN' ? 'BRAIN' : p === 'OWNER' ? 'OWNER' : 'PROVIDER');
    for (const s of r.steps.filter((one) => one.kind === 'DELIVER')) {
      const members = r.execution?.legs.filter((l) => l.stepIds.includes(s.id)).map((l) => l.opportunityId) ?? r.strategy.opportunityIds;
      for (const id of members) {
        const f = brain?.fulfilment?.[id];
        if (!f) continue;
        if (f.by === 'NOBODY') { add('FULFILMENT_UNESTABLISHED', `nobody is established to fulfil ${id}; a plan cannot deliver it`, s.id); continue; }
        const mine = performerClass(s.performer);
        if (mine !== f.by) add('PERFORMER_MISMATCH', `${id} is fulfilled by ${f.by === 'PROVIDER' ? `the provider ${f.name}` : f.by.toLowerCase()} on its own record; this step gives it to ${mine === 'PROVIDER' ? s.performer : (mine ?? 'nobody').toLowerCase()}`, s.id);
        else if (mine === 'PROVIDER' && f.name && s.performer?.trim().toLowerCase() !== f.name.trim().toLowerCase()) add('PERFORMER_MISMATCH', `${id} is established for provider ${f.name}, not ${s.performer}`, s.id);
      }
    }
    // Capabilities as Brain reads them: a missing record is never a pass.
    for (const s of r.steps) {
      if (s.performer !== 'BRAIN') continue;
      if (!s.executor) { add('CAPABILITY_UNREAD', 'Brain has no executor record for this step, so whether it holds the capability is unread', s.id); continue; }
      const missing = s.executor.capabilities.filter((c) => c.state === 'NOT_DECLARED');
      if (missing.length) add('CAPABILITY_NOT_HELD', `Brain performs this step through ${missing.map((c) => c.id).join(', ')}, which it does not hold`, s.id);
    }
  }

  // Money: every limit separately, commitments included, receipts never raising a limit.
  for (const e of r.cash) if (!Number.isFinite(e.amountCents) || e.amountCents < 0) add('STEP_FIELD_ABSENT', `cash entry "${e.label}" needs a non-negative amount`, `day ${e.day}`);
  const trace = cashTrace(r, t);
  const spendAndCommitted = trace.totalSpentCents + trace.committedOpenCents;
  if (t.totalSpendCapCents !== null && spendAndCommitted > t.totalSpendCapCents) {
    add('TOTAL_SPEND_OVER', `spending ${trace.totalSpentCents / 100} plus open commitments ${trace.committedOpenCents / 100} exceeds the ${t.totalSpendCapCents / 100} total-spend cap (receipts do not raise it)`);
  }
  if (t.preProofSpendCapCents !== null && r.proofDay !== null && trace.preProofCents > t.preProofSpendCapCents) {
    add('PRE_PROOF_SPEND_OVER', `spending and commitments before proof (day ${r.proofDay}) reach ${trace.preProofCents / 100}, over the ${t.preProofSpendCapCents / 100} pre-proof cap`);
  } else if (t.preProofSpendCapCents !== null && r.proofDay !== null) {
    /*
     * A cost is incurred when its step runs, whenever the invoice is paid: a purchase made before proof and paid on net
     * terms after it is pre-proof spending (defect injection 2026-12-02, UC-2: a listing package bought on day 2 and
     * invoiced after the proof day left the pre-proof cap reading clean).
     */
    // A fee, or anything a collection step pays, is taken out of the receipts it depends on: it is not money risked before
    // proof (rehearsal: card processing fees on the proof day's collection, settled the day after).
    const proofDay = r.proofDay;
    const dayOf = new Map(r.steps.filter((s) => s.kind !== 'COLLECT').map((s) => [s.id, s.day]));
    const deferred = r.cash.filter((e) => (e.kind === 'SPEND' || e.kind === 'COMMIT') && e.day > proofDay && !!e.stepId && (dayOf.get(e.stepId) ?? Infinity) <= proofDay);
    const incurred = trace.preProofCents + deferred.reduce((x, e) => x + e.amountCents, 0);
    if (incurred > t.preProofSpendCapCents) add('PRE_PROOF_SPEND_OVER', `the steps that run before proof (day ${proofDay}) incur ${incurred / 100}, over the ${t.preProofSpendCapCents / 100} pre-proof cap: ${deferred.map((e) => `"${e.label}" is paid on day ${e.day}, but step ${e.stepId} commits it on day ${dayOf.get(e.stepId!)}`).join('; ')}`);
  }
  if (t.preProofSpendCapCents !== null && r.proofDay === null && r.stance !== 'NO_PLAN') add('PRE_PROOF_SPEND_OVER', 'the contract has a pre-proof cap but the plan states no proof day, so nothing separates pre-proof spending');
  if (t.exposureCapCents !== null && trace.maxExposureCents > t.exposureCapCents) add('EXPOSURE_OVER', `out-of-pocket reaches ${trace.maxExposureCents / 100}, over the ${t.exposureCapCents / 100} exposure cap`);
  if (trace.minCashCents < 0) add('CASH_SHORTFALL', `cash goes to ${trace.minCashCents / 100} on day ${trace.minCashDay}: final profit does not cover an interim shortfall`, trace.minCashDay === null ? null : `day ${trace.minCashDay}`);
  for (const e of r.cash) if (e.kind === 'RECEIPT' && t.windowDays !== null && e.day > t.windowDays) add('COLLECTION_AFTER_DEADLINE', `"${e.label}" is collected on day ${e.day}, after the ${t.windowDays}-day window`, `day ${e.day}`);
  // The money reaches the bank on its settlement day (defect injection 2026-12-02, ID-3: invoiced inside the window, net-30).
  for (const e of r.cash) if (e.kind === 'RECEIPT' && t.windowDays !== null && e.day <= t.windowDays && e.settlesDay != null && e.settlesDay > t.windowDays) add('COLLECTION_AFTER_DEADLINE', `"${e.label}" is invoiced on day ${e.day} but settles on day ${e.settlesDay}, after the ${t.windowDays}-day window: it is not collected in the window`, `day ${e.settlesDay}`);

  /*
   * The plan's own sequence (planning-system release 04, defect injection 2026-12-02). Each is the plan's records
   * contradicting each other, which no single-field check sees: a step scheduled before the step it follows, a
   * dependency on nothing or in a cycle, money received before any step collects it, proof evaluated before the step
   * that produces it, spending after proof with nothing that stops it, and more deliveries sold than the performer can make.
   */
  if (r.stance !== 'NO_PLAN') {
    const byId = new Map(r.steps.map((s) => [s.id, s]));
    for (const s of r.steps) {
      if (!s.dependsOn) continue;
      const dep = byId.get(s.dependsOn);
      if (!dep) { add('SCHEDULE_CONFLICT', `step ${s.id} follows ${s.dependsOn}, which the plan does not have`, s.id); continue; }
      if (dep.day !== null && s.day !== null && s.day < dep.day) add('SCHEDULE_CONFLICT', `step ${s.id} runs on day ${s.day}, before step ${dep.id} it follows (day ${dep.day})`, s.id);
      const seen = new Set<string>([s.id]);
      for (let at: PlanStepInput | undefined = dep; at; at = at.dependsOn ? byId.get(at.dependsOn) : undefined) {
        if (at.dependsOn === s.id) { add('SCHEDULE_CONFLICT', `step ${s.id} depends on itself through ${[...seen].slice(1).concat(at.id).join(' → ')}`, s.id); break; }
        if (seen.has(at.id)) break;
        seen.add(at.id);
      }
    }
    const collects = r.steps.filter((s) => s.kind === 'COLLECT' && s.day !== null).map((s) => s.day!);
    const firstCollect = collects.length ? Math.min(...collects) : null;
    for (const e of r.cash) if (e.kind === 'RECEIPT' && firstCollect !== null && e.day < firstCollect) add('SCHEDULE_CONFLICT', `"${e.label}" is received on day ${e.day}, before any step collects payment (the first COLLECT runs on day ${firstCollect})`, `day ${e.day}`);
    if (r.proofDay !== null) {
      const proofDay = r.proofDay;
      const tests = r.steps.filter((s) => s.kind === 'TEST' && s.day !== null).map((s) => s.day!);
      const produces = tests.length ? Math.max(...tests) : firstCollect;
      if (produces !== null && proofDay < produces) add('SCHEDULE_CONFLICT', `proof is evaluated on day ${proofDay}, before the ${tests.length ? 'test' : 'first collection'} that produces it runs (day ${produces}): spending after day ${proofDay} would be released on a result nobody has seen`, `day ${proofDay}`);
    }
    // An obligation the plan never releases (an annual contract, a non-returnable buy) is irreversible: it is entered only
    // under a stop rule that says what halts the plan if proof fails.
    const released = new Map<string, number>();
    for (const e of r.cash) if (e.kind === 'RELEASE' && e.stepId) released.set(e.stepId, (released.get(e.stepId) ?? 0) + e.amountCents);
    const open = r.cash.filter((e) => e.kind === 'COMMIT' && e.amountCents > (e.stepId ? released.get(e.stepId) ?? 0 : 0));
    if (open.length && !(r.validation?.stop ?? []).some((x) => x.trim())) add('COMMITMENT_WITHOUT_STOP', `${open.slice(0, 3).map((e) => `"${e.label}" (day ${e.day})`).join(', ')} ${open.length === 1 ? 'is a commitment' : 'are commitments'} the plan never releases, and no stop rule says what halts the plan if proof fails: state it in \`validation.stop\``, null);
    for (const m of r.members ?? []) {
      if (!r.strategy.opportunityIds.includes(m.opportunityId) || m.deals === null) continue;
      if (typeof m.capacity === 'number' && m.deals > m.capacity) add('CAPACITY_SHORT', `${m.opportunityId} sells ${m.deals} deals, but its performer can deliver ${m.capacity} in the window (members.capacity)`, m.opportunityId);
      if (r.stance === 'EXECUTABLE' && typeof m.dealsMax === 'number' && m.deals > m.dealsMax) add('CAPACITY_SHORT', `${m.opportunityId} sells ${m.deals} deals, more than the ${m.dealsMax} its payer population supports (dealsMax)`, m.opportunityId);
    }
  }
  if (r.stance === 'EXECUTABLE' && t.targetCents !== null && trace.collectedInWindowCents < t.targetCents) add('TARGET_NOT_CARRIED', `the plan collects ${trace.collectedInWindowCents / 100} net of refunds in the window, under the ${t.targetCents / 100} target; it can only be CONDITIONAL or NO_PLAN`);

  // Unknowns, evidence relevance, dates and calibration.
  const sources = new Map(r.sources.map((s) => [s.id, s]));
  for (const q of r.quantities) {
    const inference = q.inference ? (brain?.inferred ?? []).find((x) => x.opportunityId === q.inference!.opportunityId && x.field === q.inference!.field) : undefined;
    // A different population may inform an estimate only through the engine's own current result.
    // A name, a source URL or an author-supplied 'justified' flag cannot manufacture a transfer.
    const verifiedInference = !!inference && !!brain && brain.completed && !brain.error &&
      brain.admittedOpportunityIds.includes(inference.opportunityId) && r.strategy.opportunityIds.includes(inference.opportunityId) &&
      inference.justified && ['DIRECT', 'COMPARABLE', 'COMPONENT'].includes(inference.tier) &&
      (inference.sources?.length ?? 0) > 0 && (inference.trace?.length ?? 0) > 0 &&
      q.status === 'ESTIMATE' && q.unit === inference.unit && q.value !== null &&
      [q.value, inference.p10, inference.p50, inference.p90].every(Number.isFinite) &&
      inference.p10 <= inference.p50 && inference.p50 <= inference.p90 &&
      Math.abs(q.value - inference.p50) <= 1e-9 * Math.max(1, Math.abs(inference.p50));
    if (q.inference && !verifiedInference) add('QUANT_INFERENCE_INVALID', `"${q.name}" must reference a justified current Brain inference for this opening, keep status ESTIMATE, and use its p50 and unit; bounds, missing provenance, another value or a failed planner run cannot establish it`, q.name);
    if (q.status === 'UNKNOWN' && q.value !== null) add('UNKNOWN_FILLED', `"${q.name}" is UNKNOWN but carries the figure ${q.value}; an unknown is null`, q.name);
    if (q.status !== 'UNKNOWN' && q.value !== null && !Number.isFinite(q.value)) add('UNKNOWN_FILLED', `"${q.name}" has a non-finite value`, q.name);
    if (q.status === 'UNKNOWN' && !(q.needs ?? '').trim()) add('UNKNOWN_FILLED', `"${q.name}" is unknown and names no research or test that would establish it`, q.name);
    if ((q.status === 'UNKNOWN' || q.status === 'ASSUMED') && r.stance === 'EXECUTABLE') add('UNKNOWN_IN_EXECUTABLE', `"${q.name}" is ${q.status}; the plan is at most CONDITIONAL`, q.name);
    if (q.status === 'EVIDENCED' && q.sources.length === 0) add('SOURCE_UNREFERENCED', `"${q.name}" is called EVIDENCED but cites no source`, q.name);
    for (const sid of q.sources) {
      const s = sources.get(sid);
      if (!s) { add('SOURCE_UNREFERENCED', `"${q.name}" cites source ${sid}, which the revision does not list`, q.name); continue; }
      // What the source measures decides a transfer, not only the quantity's name: a source that counts a funnel stage
      // measures buyer behaviour (defect injection 2026-12-02, UI-1: "paid audits per 100 emails" named no keyword).
      const measuresBuyers = (s.stage ?? funnelStageOfClaim(s.claim ?? '')) !== null;
      if (!s.matchesBuyer && (/demand|conversion|buyer|order|close|reply|uptake/i.test(q.name) || measuresBuyers) && !verifiedInference) {
        add('EVIDENCE_TRANSFER', `"${q.name}" rests on ${s.id}, which measures ${s.population}, not this plan's buyer; use a justified Brain quantitative reconstruction referenced in inference, or mark the quantity UNKNOWN; this does not require our own sales`, q.name);
      }
      // A posted or asking price, or another market's, is not what this plan's buyers pay (release 02: posted price as
      // willingness to pay — production rev_d2ddadd5fc10 priced the selected edition from other operators' $150–$300 asks).
      if (q.status === 'EVIDENCED' && PRICE_NAME.test(q.name) && !verifiedInference && q.sources.every((x) => sources.get(x)?.matchesBuyer === false)) {
        if (sid === q.sources[0]) add('EVIDENCE_TRANSFER', `"${q.name}" is called EVIDENCED but every source describes other sellers' asking prices or another population, not what this plan's buyers pay; mark it ESTIMATE with the research or test that would establish it`, q.name);
      }
      // A source dated after today reports something not yet observed: the plan's own test, counted before it runs.
      if ((q.status === 'EVIDENCED' || q.status === 'ESTIMATE') && s.dated && Date.parse(s.dated) > Date.parse(today)) add('EVIDENCE_NOT_YET_OBSERVED', `${s.id} is dated ${s.dated}, after today (${today}): a result not yet observed is not evidence; carry "${q.name}" as UNKNOWN with the test that measures it`, q.name);
      // An old source may be historical context; presented as current evidence it is stale.
      if (q.status === 'EVIDENCED' && s.dated && Date.parse(s.dated) < Date.parse(today) - 3 * 365 * 86_400_000) add('STALE_SOURCE', `${s.id} is dated ${s.dated}, over three years old; restate it as historical context or find current evidence`, s.id);
    }
  }
  /*
   * Asking prices and estimates by their own words (defect injection 2026-12-02): matchesBuyer and status are the
   * author's flags, so a price whose every source gives what sellers ask (UI-2), or a figure whose every source says it
   * is an estimate (UM-1), is not EVIDENCED whatever the flags say. A source that counts a purchase is a payment, and a
   * comparable offer's current price stands when the plan also measures this buyer's purchases (COMPLETION-SPEC §2,
   * run 12); alone it is sc-01's posted price read as willingness to pay.
   */
  const paid = (s: SourceInput) => { const st = s.stage ?? funnelStageOfClaim(s.claim ?? ''); return st === 'ORDERED' || st === 'PAID'; };
  const purchaseMeasured = r.quantities.some((q) => q.status === 'EVIDENCED' && q.sources.some((id) => { const s = sources.get(id); return !!s && s.matchesBuyer && paid(s); }));
  for (const q of r.quantities) {
    if (q.status !== 'EVIDENCED' || q.inference) continue;
    const cited = q.sources.map((id) => sources.get(id)).filter((s): s is SourceInput => !!s);
    if (!cited.length) continue;
    if (PRICE_NAME.test(q.name) && !purchaseMeasured && cited.every((s) => ASKING_PRICE.test(s.claim ?? '') && !paid(s))) add('EVIDENCE_TRANSFER', `"${q.name}" is called EVIDENCED but every source gives what sellers ask (${cited.map((s) => s.id).join(', ')}), not what this plan's buyers pay; mark it ESTIMATE with the research or test that would establish it`, q.name);
    if (cited.every((s) => ESTIMATE_WORDING.test(s.claim ?? ''))) add('ESTIMATE_AS_EVIDENCE', `"${q.name}" is called EVIDENCED but every source states an estimate, projection or benchmark (${cited.map((s) => s.id).join(', ')}): mark it ESTIMATE, or reference a justified Brain inference`, q.name);
  }
  /*
   * An executable plan rests on no author's own estimate: an ESTIMATE its steps rest on enters through Brain's verified
   * inference, or the plan is CONDITIONAL — the rule the whole-plan forecast already applies to money goals, here for
   * every goal, starter plans included (defect injection 2026-12-02, UM-3).
   */
  if (r.stance === 'EXECUTABLE') {
    const cites = new Set(r.steps.flatMap((s) => s.evidence));
    for (const q of r.quantities) if (q.status === 'ESTIMATE' && !q.inference && cites.has(q.name)) add('UNKNOWN_IN_EXECUTABLE', `"${q.name}" is the author's own estimate and the steps rest on it: reference a justified Brain inference, or the plan is at most CONDITIONAL`, q.name);
  }
  // A probability is Brain's forecast to state, never the revision's: a calibration flag the author sets is not
  // calibration (financialQualification never reads it; defect injection 2026-12-02, OM-3: a self-certified "90%" passed).
  if (r.reach && r.reach.presentedAs === 'PROBABILITY' && r.reach.calibrated) add('REACH_UNCALIBRATED', `the revision presents a reach of ${r.reach.value} as a calibrated probability on its own word; a probability is Brain's forecast to state — present the simulation as coverage`);
  if (r.reach && r.reach.presentedAs === 'PROBABILITY' && !r.reach.calibrated) add('REACH_UNCALIBRATED', `a simulated reach of ${r.reach.value} is presented as a probability without calibration against resolved outcomes; present it as coverage of stated ranges`);

  // The owner's exclusions bind: an opening or step whose own text falls in one is not built on.
  if (r.stance !== 'NO_PLAN') {
    for (const id of r.strategy.opportunityIds) {
      const x = brain?.ownerExcluded?.[id];
      if (x) add('OWNER_EXCLUSION', `${id} falls in the owner's exclusion "${x}"; set it aside (\`excluded\`) or build on an opening outside it`, id);
    }
    for (const s of r.steps) {
      const x = brain?.excludedSteps?.[s.id];
      if (x) add('OWNER_EXCLUSION', `step ${s.id} ("${s.label}") uses the owner's exclusion "${x}"; reach buyers another way`, s.id);
    }
  }

  /*
   * The funnel stage is material: a reply rate is not a purchase rate, and an unanswered message is not a refusal.
   * A quantity of purchases resting only on sources that count replies, opens or contacts — or a quantity of refusals
   * counting unanswered messages — is not evidenced by them. The engine's own reference (`inference`) is exempt: the
   * quant engine already keeps a close rate's stage material (`knowledge.ts`, funnelStage).
   */
  {
    const PRE_PURCHASE = new Set<FunnelStage>(['CONTACTED', 'NO_REPLY', 'OPENED', 'REPLIED', 'MEETING']);
    const stageOf = (s: SourceInput) => s.stage ?? funnelStageOfClaim(`${s.claim ?? ''}`);
    for (const q of r.quantities) {
      if (q.inference) continue;
      const cited = q.sources.map((id) => sources.get(id)).filter((s): s is SourceInput => !!s);
      const stages = cited.map(stageOf);
      const purchase = /\b(?:close|clos(?:e|ing) rate|conversion|convert|purchase|buy|order rate|orders? per|win rate|sales? rate|paid)\b/i.test(q.name) && !/\b(?:repl(?:y|ies)|respon|open)\b/i.test(q.name);
      const refusal = /\b(?:refus|declin|reject|lost|no[- ]sale)\w*/i.test(q.name);
      if (purchase && stages.length && stages.every((st) => st !== null && PRE_PURCHASE.has(st))) {
        add('FUNNEL_STAGE_MISMATCH', `"${q.name}" is a purchase rate, but ${cited.map((s) => `${s.id} counts ${stageOf(s)!.toLowerCase().replace('_', ' ')}`).join(', ')}: a reply or meeting is not a purchase. Cite a purchase measurement, reference a justified Brain inference, or keep each funnel stage as its own quantity`, q.name);
      }
      if (refusal && stages.some((st) => st === 'NO_REPLY')) {
        add('FUNNEL_STAGE_MISMATCH', `"${q.name}" counts refusals from unanswered messages (${cited.filter((s) => stageOf(s) === 'NO_REPLY').map((s) => s.id).join(', ')}): no reply is not a refusal; count only stated declines, and leave the unanswered as not yet decided`, q.name);
      }
    }
  }

  /*
   * A no-plan finding states its ground. Missing evidence and a software limit are never presented as proof that a
   * business fails, an adverse-evidence finding cites the records it rests on, and the openings weighed are not the
   * goal's whole space: only the owner's own limits (a constraint on established figures) speak for the goal.
   */
  if (r.stance === 'NO_PLAN' && r.noPlan) {
    const hasConstraint = (r.constraints ?? []).length > 0;
    const basis: BlockerBasis = r.noPlan.basis ?? (hasConstraint ? 'OWNER_CONSTRAINT' : 'MISSING_EVIDENCE');
    const text = `${r.noPlan.decisiveGap} ${r.noPlan.resolution}`;
    if (!(BLOCKER_BASES as readonly string[]).includes(basis)) add('INCOMPLETE_OUTPUT', `noPlan.basis "${basis}" is not one of ${BLOCKER_BASES.join(', ')}`, null);
    if (basis === 'ADVERSE_EVIDENCE') {
      const ids = new Set(r.sources.map((s) => s.id));
      const fields = new Set(Object.values(brain?.facts ?? {}).flatMap((fs) => fs.filter((f) => f.kind === 'EVIDENCE').map((f) => f.field)));
      const cited = (r.noPlan.evidence ?? []).filter((e) => ids.has(e) || fields.has(e));
      if (!cited.length) add('FAILURE_UNGROUNDED', 'a no-plan finding on ADVERSE_EVIDENCE cites the records that show it (noPlan.evidence: source ids in `sources` or EVIDENCE card fields); without them it is missing evidence, not adverse evidence', null);
    }
    if ((basis === 'MISSING_EVIDENCE' || basis === 'SOFTWARE_LIMITATION') && FAILURE_WORDS.test(text)) {
      add('FAILURE_UNGROUNDED', basis === 'SOFTWARE_LIMITATION'
        ? `the finding rests on a software limitation, which is ${SOFTWARE_LIMIT_NOTE}: say which calculation or shape Brain does not support, not that the business fails`
        : `the finding rests on missing evidence, which is ${MISSING_EVIDENCE_NOTE}: say what is unknown and what research or inference would establish it, not that the business fails`, null);
    }
    if (basis !== 'OWNER_CONSTRAINT' && GOAL_FAILURE_WORDS.test(text)) {
      add('FAILURE_UNGROUNDED', 'the finding is about the openings weighed, not the goal: no route\'s failure, missing evidence or software limit says the goal cannot be reached. Say which openings fail and why, and what Brain searches or researches next', null);
    }
  }

  /*
   * The owner is asked to act — change the goal, fund a paid test, authorize spending — only once authorized research
   * and justified inference are shown not to resolve the gap: the record names what was tried, and a justified engine
   * result already on file means the gap is Brain's to close, not the owner's. An authority only the owner holds
   * (contact, a credential) needs no research first.
   */
  if (r.ownerAction) {
    const a = r.ownerAction;
    const authority = a.kind === 'AUTHORIZE_CONTACT' || a.kind === 'CREDENTIAL';
    if (!a.gap?.trim()) add('OWNER_ACTION_UNGROUNDED', 'name the gap the owner action answers (ownerAction.gap)', null);
    if (!authority) {
      const research = a.attempted?.research ?? [];
      const inference = a.attempted?.inference ?? [];
      const known = new Set(brain?.research ?? []);
      const reads = new Map((brain?.inferred ?? []).map((x) => [`${x.opportunityId}:${x.field}`, x]));
      if (!research.length || (brain?.research && research.some((id) => !known.has(id)))) add('OWNER_ACTION_UNGROUNDED', `before asking the owner to ${a.kind.toLowerCase().replace('_', ' ')}, show the authorized research already tried on it: name the research need ids this goal researched (${[...known].join(', ') || 'none yet — research it first'})`, null);
      if (!inference.length || (brain?.inferred && inference.some((k) => !reads.has(k)))) add('OWNER_ACTION_UNGROUNDED', `before asking the owner to ${a.kind.toLowerCase().replace('_', ' ')}, show the inference Brain's engine attempted: name its reads as opportunityId:field (${[...reads.keys()].join(', ') || 'none yet — run Brain'})`, null);
      const resolvable = inference.filter((k) => reads.get(k)?.justified && ['DIRECT', 'COMPARABLE', 'COMPONENT'].includes(reads.get(k)!.tier));
      if (resolvable.length) add('OWNER_ACTION_UNGROUNDED', `Brain's engine already holds a justified estimate for ${resolvable.join(', ')}: use it in the calculation before asking the owner to act on that gap`, null);
    }
  }
  return p;
}

/** The stance a revision may carry, given its problems; the session's stance is never upgraded by Brain. */
export function certifiable(problems: readonly CheckProblem[]): boolean {
  return problems.length === 0;
}

// ----------------------------------------------------------------------------- financial qualification

/**
 * Brain's own financial acceptance (`judgeAcceptance`, §95) as the planner run behind a revision's check read it:
 * ACCEPTED only on a defensible probability — the ledger, an all-evidence portfolio's lower bound, or this Brain's
 * measured record — of collecting the target within the goal's limits. Null on a run recorded before it was kept.
 */
export interface FinancialAcceptance {
  status: string;
  /** The likelihood the owner's words require; null = none, and ACCEPTED then means the whole-plan evaluation found no gap. */
  required: number | null;
  probability: { value: number; lowerBound: number; basis: string; sample: number } | null;
  /** The openings the accepted plan executes; null when nothing is accepted. */
  acceptedIds: string[] | null;
  /**
   * Set only by a server-side evaluator that forecast this exact revision and contract.
   * A goal-level search result has no such binding. Copying its probability and adding
   * this digest is not an evaluation and must never be used to populate this field.
   */
  revisionForecast?: RevisionForecastBinding | null;
  /**
   * What the server-side whole-plan evaluation of the revision could not represent or evidence (`forecastRevision`):
   * each one is a reason the revision does not qualify, never silently dropped.
   */
  gaps?: string[];
  /** The same gaps with their grounds (`grounded`), one per gap, in order. Absent on a forecast recorded before it was kept. */
  grounds?: GroundedGap[];
  /** How the evaluation read the revision's structured inputs, for the reviewer: one line per input. */
  applied?: string[];
}

/**
 * The binding a whole-plan evaluation of one exact revision under one exact contract leaves (`forecastRevision`), with
 * the identity of what it evaluated: the digest of the engine's input and the engine's own reading of it.
 */
export interface RevisionForecastBinding {
  revisionDigest: string;
  contractDigest: string;
  scope: 'WHOLE_PLAN';
  /** The digest of the exact quant-engine input the revision was mapped to (`evaluationKey`). */
  inputsKey?: string;
  engine?: { worlds: number; basis: string; reach: number | null; members: string[] };
}

/** Whether a revision may be delivered as satisfying the owner's financial goal, and every reason it may not. */
export interface FinancialQualification {
  qualifies: boolean;
  /** The likelihood required, or null when the owner's words require none: then the probability is reported, never compared. */
  required: number | null;
  probability: FinancialAcceptance['probability'];
  /** Every reason, as text (the `detail` of each blocker, in order). */
  reasons: string[];
  /** Every reason with its ground; `reasons` is their text. */
  blockers: GroundedGap[];
  /** What the blockers call for (`blockerOutcome`): research and engineering come before the owner. */
  outcome: ReturnType<typeof blockerOutcome>;
  /** Whether any blocker says the business fails (cited adverse evidence or the owner's own limits); never from a software or evidence gap. */
  commercialFailure: boolean;
}

/** A forecast's gaps with their grounds: the recorded grounds when they match, else each gap as missing evidence (an old record). */
export function forecastGrounds(f: { gaps?: readonly string[]; grounds?: readonly GroundedGap[] } | null | undefined): GroundedGap[] {
  const gaps = f?.gaps ?? [];
  const grounds = f?.grounds ?? [];
  return gaps.map((g, i) => (grounds[i]?.detail === g ? grounds[i]! : grounds.find((x) => x.detail === g) ?? grounded('MISSING_EVIDENCE', g)));
}

/** The only bases that are a probability: never a model's stated "90%", a calibration flag or simulated coverage. */
export const QUALIFYING_BASES = ['TARGET_MET', 'EVIDENCED_PORTFOLIO', 'MEASURED_RECORD'] as const;

/**
 * The owner's financial-success conditions applied to the EXACT revision being published. Pure. A probability
 * threshold applies only where the owner's words require a likelihood (INT-FINANCIAL-90; F-04): with none, the
 * revision qualifies on structural soundness and its probability is reported beside it.
 *
 * A revision qualifies only when, together:
 * - it is the revision its recorded check judged (same digest), with no check problems, its cash collecting the target
 *   inside the window and every limit the checks enforce;
 * - it claims to be executable — a CONDITIONAL test or a NO_PLAN is an experiment or a finding, never the goal's plan —
 *   and no test still decides whether it goes on;
 * - every link of the chain for the openings it executes is established, and no step rests on a quantity that is
 *   UNKNOWN or ASSUMED (an assumed conversion rate is not evidence);
 * - the Brain planner run recorded with that check ACCEPTED a plan executing exactly these openings, on a qualifying
 *   basis, with a lower bound at or above the required probability. An acceptance of another strategy, of an earlier
 *   reading or of a lower bar does not count.
 *
 * The revision's own `reach` (its stated probability and calibration flag) is never read.
 */
export function financialQualification(input: {
  revision: PlanRevisionInput & { digest: string };
  check: { digest: string; problems: readonly unknown[]; trace: Pick<CashTrace, 'collectedInWindowCents'> | null; brain: { completed: boolean; error: string | null; financial?: FinancialAcceptance | null; revisionEvaluation?: { gaps: readonly string[]; grounds?: readonly GroundedGap[] } } | null } | null;
  /** Null for a starter plan (no numerical target): the plan is judged on its evidence and execution, never on reach. */
  targetCents: number | null;
  /** The highest owner-stated requirement (`requiredProbabilityFor`), or null for none; the forecast's own is read too. */
  required: number | null;
}): FinancialQualification {
  const { revision: r, check } = input;
  const blockers: GroundedGap[] = [];
  const block = (basis: BlockerBasis, detail: string, evidence: readonly string[] = []) => blockers.push(grounded(basis, detail, evidence));
  const financial = check?.brain?.financial ?? null;
  const required = requiredProbabilityOf(input.required, financial?.required);
  const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
  for (const one of [input.required, financial?.required]) if (one != null && (!Number.isFinite(one) || one < 0 || one > 1)) block('SOFTWARE_LIMITATION', 'the required probability is invalid');
  if (!check || check.digest !== r.digest) block('MISSING_EVIDENCE', 'no check of this exact revision');
  else {
    if (check.problems.length > 0) {
      const problems = check.problems as readonly (Pick<CheckProblem, 'code'> & { basis?: BlockerBasis })[];
      const byBasis = new Map<BlockerBasis, string[]>();
      for (const one of problems) byBasis.set(problemBasis(one), [...(byBasis.get(problemBasis(one)) ?? []), one.code]);
      for (const [basis, codes] of byBasis) block(basis, `its check found ${check.problems.length} problem(s)${byBasis.size > 1 || basis !== 'MISSING_EVIDENCE' ? ` (${basis}: ${[...new Set(codes)].join(', ')})` : ''}`, basis === 'ADVERSE_EVIDENCE' ? codes.map((c) => `check:${c}`) : []);
    }
    if (input.targetCents !== null && (!check.trace || check.trace.collectedInWindowCents < input.targetCents)) block('OWNER_CONSTRAINT', `its cash collects ${(check.trace?.collectedInWindowCents ?? 0) / 100} in the window, under the ${input.targetCents / 100} target`);
  }
  if (r.stance !== 'EXECUTABLE') block('MISSING_EVIDENCE', `it is ${r.stance}: an experiment or a finding, not a plan that meets the goal`);
  if ((r.validation?.decides ?? []).length > 0) block('MISSING_EVIDENCE', `a test still decides whether it goes on (${r.validation!.decides!.join(', ')})`);
  const own = new Set(r.strategy.opportunityIds);
  const broken = (r.chain ?? []).filter((c) => own.has(c.opportunityId) && c.missing.length > 0);
  if (broken.length > 0) block('MISSING_EVIDENCE', `its chain is incomplete: ${broken.map((c) => `${c.opportunityId} lacks ${c.missing.join(', ')}`).join('; ')}`);
  const cited = new Set((r.steps ?? []).flatMap((s) => s.evidence ?? []));
  const unsupported = (r.quantities ?? []).filter((q) => cited.has(q.name) && (q.status === 'UNKNOWN' || q.status === 'ASSUMED' || (q.status === 'ESTIMATE' && !q.inference && q.sources.length === 0)));
  if (unsupported.length > 0) block('MISSING_EVIDENCE', `its steps rest on ${unsupported.map((q) => `${q.name} (${q.status})`).join(', ')}`);
  // Drafts and research may proceed while a connection is being read, but an unread
  // executor is not evidence that a financially qualifying plan can execute.
  const unread = (r.steps ?? []).filter((s) => s.performer === 'BRAIN').flatMap((s) => (s.executor?.capabilities ?? []).filter((c) => c.state === 'UNREAD').map((c) => `${s.id}: ${c.id}`));
  if (unread.length) block('MISSING_EVIDENCE', `execution capability is still unread (${unread.join(', ')}); read it before claiming the plan meets the goal`);
  // A connection only the owner can make (a credential, an authorization) is the owner's to grant, never a commercial verdict.
  const unconnected = (r.steps ?? []).filter((s) => s.performer === 'BRAIN').flatMap((s) => (s.executor?.capabilities ?? []).filter((c) => c.state === 'NOT_CONNECTED').map((c) => `${s.id}: ${c.id}`));
  if (unconnected.length) block('MISSING_AUTHORITY', `execution needs a connection the owner has not granted (${unconnected.join(', ')}); the plan's numbers stand, its execution waits on that authorization`);
  if (!check?.brain || !check.brain.completed || check.brain.error) block('SOFTWARE_LIMITATION', "Brain's planner did not complete a reading for this check");
  // A starter plan has no target to reach, so there is no reach to accept: no probability is required or reported.
  else if (input.targetCents === null) { /* judged on evidence, chain and execution above */ }
  else if (!financial) block('SOFTWARE_LIMITATION', 'the planner run behind this check recorded no financial acceptance');
  else if (financial.status !== 'ACCEPTED' || !financial.probability) {
    block('MISSING_EVIDENCE', `Brain's financial acceptance is ${financial.status}: no defensible probability of reaching the target`);
    blockers.push(...forecastGrounds(check.brain.revisionEvaluation));
  }
  else {
    const p = financial.probability;
    if (![p.value, p.lowerBound, p.sample].every(Number.isFinite) || p.lowerBound < 0 || p.value > 1 || p.lowerBound > p.value || p.sample < 1) block('SOFTWARE_LIMITATION', 'the probability has invalid bounds or sample size');
    if (!(QUALIFYING_BASES as readonly string[]).includes(p.basis)) block('MISSING_EVIDENCE', `the probability's basis ${p.basis} is not evidence of reaching the target`);
    if (required !== null && p.lowerBound < required) block('ADVERSE_EVIDENCE', `the defensible lower bound is ${pct(p.lowerBound)}, under the required ${pct(required)} (a finding about this exact plan, not the goal)`, [financial.revisionForecast?.inputsKey ? `forecast:${financial.revisionForecast.inputsKey}` : `forecast:${p.basis}`]);
    if (p.basis !== 'TARGET_MET') {
      const bound = financial.revisionForecast;
      if (!bound || bound.revisionDigest !== r.digest || bound.contractDigest !== r.contractDigest || bound.scope !== 'WHOLE_PLAN') {
        block('MISSING_EVIDENCE', 'the financial forecast did not evaluate this exact revision and contract as a whole plan; matching opening IDs alone is insufficient');
      }
      const accepted = new Set(financial.acceptedIds ?? []);
      const same = accepted.size > 0 && accepted.size === own.size && [...own].every((id) => accepted.has(id));
      if (!same) block('MISSING_EVIDENCE', `Brain accepted a different plan (${[...accepted].join(', ') || 'none'}), not this revision's openings (${[...own].join(', ') || 'none'})`);
    }
  }
  // What the whole-plan evaluation could not represent or evidence is named, whatever its status (never silently dropped).
  if (input.targetCents !== null) for (const gap of forecastGrounds(financial)) blockers.push({ ...gap, detail: `the whole-plan forecast could not evaluate it: ${gap.detail}` });
  return { qualifies: blockers.length === 0, required, probability: financial?.probability ?? null, reasons: blockers.map((b) => b.detail), blockers, outcome: blockerOutcome(blockers), commercialFailure: claimsCommercialFailure(blockers) };
}

// ------------------------------------------------------------------------------- continuation

/*
 * What a planning goal still has to do after a NO_PLAN finding, a completed review or a published experiment (owner's
 * brief, 2026-11-29: Brain stopped a goal's search on any of the three while promising openings sat unevaluated, open
 * questions sat parked with no executor, and a pending review held everything else). The same rule as the goal's own
 * `continuationOf` (plan.ts): a finding, a review or a publication is a point in the work, never its end. The search
 * ends only when every useful next action is exhausted with a recorded reason and an independent reviewer has
 * challenged that stop; it waits only when every remaining action names its dependency, authority or resource limit,
 * and the condition that resumes it. Pure: the service gathers the facts and queues what this returns.
 */
export const CONTINUATION_ACTIONS = [
  /**
   * No revision exists yet: construct the first one (contract, Brain's planner, research, revision). Release 04
   * production evaluation (2026-12-02): a fresh goal read ACTIVE "still constructing" while nothing was queued and no
   * session was constructing it, so it would never be planned unless a person opened a session.
   */
  'CONSTRUCT_PLAN',
  /** A promising opening (the goal's own, or one Brain's planner weighed) that no revision weighed or rejected with a reason. */
  'EVALUATE_OPENING',
  /** An alternative a revision named without saying why it was not pursued. */
  'EVALUATE_ALTERNATIVE',
  /**
   * Every alternative the revision names is the strategy's own offer through another channel (F-15): compare a
   * materially different arrangement among the openings held, or record why none is relevant.
   */
  'COMPARE_ARRANGEMENT',
  /** An open research question on a weighed opening. */
  'RESEARCH_QUESTION',
  /** Submitted research waiting for its independent verifier. */
  'VERIFY_RESEARCH',
  /** A revision waiting for its independent reviewer. */
  'REVIEW_REVISION',
  /** Something only the owner can grant (MISSING_AUTHORITY). */
  'OWNER_AUTHORIZATION',
  /** The authority a finding waited on now exists: revise on it. */
  'REVISE_ON_AUTHORITY',
  /** The published plan went stale (`staleBecause`): plan the world as it now stands. */
  'REPLAN_STALE',
  /** An independent reviewer objected to the proposed stop. */
  'ANSWER_STOP_OBJECTION',
  /** Nothing useful is left: an independent reviewer challenges the stop before it is final. */
  'CHALLENGE_STOP',
  /** A known critical structural defect in the current revision (a reviewer's PASS the instruction gate refused): repair it. */
  'REPAIR_STRUCTURE',
] as const;
export type ContinuationActionKind = (typeof CONTINUATION_ACTIONS)[number];

export type ContinuationActionState = 'READY' | 'IN_PROGRESS' | 'WAITING' | 'BLOCKED' | 'EXHAUSTED';

/** What a held action waits on, and the condition that resumes it. */
export interface ContinuationDependency {
  kind: 'WORK_ITEM' | 'RESEARCH' | 'AUTHORITY' | 'RESOURCE';
  ref: string;
  resumeWhen: string;
}

export interface ContinuationAction {
  /** The action's identity: its kind, subject and the inputs it acts on. The same key is the same approach. */
  key: string;
  kind: ContinuationActionKind;
  /** The opening, need, revision or item it is about. */
  subject: string;
  /** What it should resolve. */
  resolves: string;
  state: ContinuationActionState;
  why: string;
  dependency?: ContinuationDependency;
}

/** One earlier attempt at an action: where it ran, whether it ended, and what it learned. */
export interface ContinuationAttempt {
  key: string;
  ref: string;
  terminal: boolean;
  outcome: string;
}

export interface ContinuationFacts {
  /** The point that proposes a stop (a NO_PLAN finding, a completed review, a published plan or experiment), or null. */
  stopPoint: string | null;
  revisionId: string | null;
  openings: { opportunityId: string; title: string; weighed: boolean; excludedWhy: string | null; ruledOutBy: string | null; fingerprint: string }[];
  alternatives: { title: string; why: string }[];
  questions: { needId: string; opportunityId: string | null; field: string; parked: boolean; researchAlive: boolean; occurrence: number; maxAskings: number }[];
  /** Open review and verification items; a stop-review item's subject is `<stopKey>:<round>`. */
  pending: { itemId: string; workType: string; subject: string; stop: boolean }[];
  authority: { kind: string; gap: string; action: string | null; granted: boolean } | null;
  stale: { revisionId: string; because: string[] } | null;
  attempts: ContinuationAttempt[];
  stopReviews: { stopKey: string; verdict: 'PASS' | 'REVISE'; reviewer: string; reasons: string; independent: boolean }[];
  /** Whether the current revision compared arrangements or only channel variants (`compareArrangements`); absent, not read. */
  arrangements?: ArrangementComparison | null;
  /**
   * Known critical structural defects of the current revision: what the instruction gate refused when an independent
   * reviewer passed it (release 03). Absent or empty: none known. Planning never stops while one remains.
   */
  defects?: { revisionId: string; codes: string[]; detail: string } | null;
  /** The current revision's review dispatch was held because the referee reached no verdict; it is retried. */
  reviewHeldOutage?: boolean;
}

export interface PlanningContinuation {
  /**
   * ACTIVE: useful work is ready or under way. WAITING / BLOCKED: every remaining action names a dependency (WAITING)
   * or only authority or resource limits remain (BLOCKED), each with its resume condition. STOP_PROPOSED: nothing useful
   * is left and the stop awaits an independent challenge. STOPPED: an independent reviewer upheld the stop.
   */
  status: 'ACTIVE' | 'WAITING' | 'BLOCKED' | 'STOP_PROPOSED' | 'STOPPED';
  /** Whether the goal's planning work continues now (ACTIVE, or a stop still being challenged). */
  continues: boolean;
  reason: string;
  actions: ContinuationAction[];
  /** The conditions that resume a WAITING or BLOCKED search, one per held action. */
  resumeWhen: string[];
  /** The stop being proposed (its revision and the exhausted work), so a challenge binds exactly that stop. */
  stopKey: string | null;
  /** The challenge round: one more after each objection the work could not answer. */
  stopRound: number;
}

/** The continuation of a planning goal. Pure. */
export function planningContinuationOf(f: ContinuationFacts): PlanningContinuation {
  const actions: ContinuationAction[] = [];
  /*
   * Loop prevention (§15, invariant 16): an action's key carries the inputs it acts on, so the same key is the same
   * approach on the same evidence. One that already ran to its end and is still needed learned nothing; it is
   * exhausted with that reason, never queued again. A changed input is a new key and a new attempt.
   */
  const settle = (a: Omit<ContinuationAction, 'state' | 'why'> & { why: string }): ContinuationAction => {
    const tries = f.attempts.filter((t) => t.key === a.key);
    const active = tries.find((t) => !t.terminal);
    if (active) return { ...a, state: 'IN_PROGRESS', why: `${a.why}; queued as ${active.ref}`, dependency: { kind: 'WORK_ITEM', ref: active.ref, resumeWhen: `${active.ref} completes` } };
    const ended = tries.find((t) => t.terminal);
    if (ended) return { ...a, state: 'EXHAUSTED', why: `already attempted in ${ended.ref} (${ended.outcome}) on unchanged inputs and still unresolved; repeating it is not progress` };
    return { ...a, state: 'READY' };
  };
  for (const o of f.openings) {
    if (o.weighed || o.excludedWhy?.trim() || o.ruledOutBy?.trim()) continue;
    actions.push(settle({ key: `evaluate:${o.opportunityId}:${o.fingerprint}`, kind: 'EVALUATE_OPENING', subject: o.opportunityId, resolves: `weigh "${o.title.slice(0, 120)}" in a revision, or reject it with an evidence-backed reason`, why: 'a promising opening no revision weighed or rejected with a reason' }));
  }
  for (const alt of f.alternatives) {
    if (alt.why.trim()) continue;
    const name = alt.title.trim().toLowerCase().replace(/\s+/g, ' ');
    actions.push(settle({ key: `alternative:${name}`, kind: 'EVALUATE_ALTERNATIVE', subject: alt.title, resolves: `file "${alt.title.slice(0, 120)}" as a route and weigh it, or state why it is not pursued`, why: 'an alternative named without a reason it is not pursued' }));
  }
  // F-15: alternatives that are only channel variants of the strategy's offer are one action, asked once per inputs.
  const arr = f.arrangements;
  if (f.revisionId && arr && (arr.status === 'CHANNEL_VARIANTS_ONLY' || arr.status === 'NO_ARRANGEMENT_COMPARED')) {
    const subject = arr.candidates.map((c) => c.opportunityId).sort().join(',') || 'construct';
    actions.push(settle({
      key: `arrangement:${digestOf({ variants: [...arr.channelVariants].sort(), candidates: subject }).slice(0, 16)}`,
      kind: 'COMPARE_ARRANGEMENT',
      subject,
      resolves: arr.candidates.length
        ? `weigh an opening of a materially different arrangement (${arr.candidates.slice(0, 5).map((c) => `${c.opportunityId}${c.mechanism ? ` ${c.mechanism}` : ''}`).join(', ')}) as an alternative, or set it aside in \`excluded\` with an evidence-backed reason`
        : 'name an alternative of a materially different arrangement (a different payer, offer or mechanism), or record in `alternatives` the reasoned comparison establishing none is relevant',
      why: arr.reason,
    }));
  }
  for (const q of f.questions) {
    const key = `research:${q.needId}:${q.occurrence}`;
    const resolves = `establish ${q.field}${q.opportunityId ? ` on ${q.opportunityId}` : ''}`;
    if (q.parked) actions.push(settle({ key, kind: 'RESEARCH_QUESTION', subject: q.needId, resolves, why: 'an open question no research is running for' }));
    else if (q.researchAlive) actions.push({ key, kind: 'RESEARCH_QUESTION', subject: q.needId, resolves, state: 'IN_PROGRESS', why: 'its research is under way', dependency: { kind: 'RESEARCH', ref: q.needId, resumeWhen: `the research on ${q.needId} returns` } });
    else if (q.occurrence < q.maxAskings) actions.push({ key, kind: 'RESEARCH_QUESTION', subject: q.needId, resolves, state: 'WAITING', why: `its research ended without an answer (asking ${q.occurrence} of ${q.maxAskings})`, dependency: { kind: 'RESEARCH', ref: q.needId, resumeWhen: `path research asks ${q.needId} again a different way (asking ${q.occurrence + 1} of ${q.maxAskings}) once its re-ask delay has passed` } });
    else actions.push({ key, kind: 'RESEARCH_QUESTION', subject: q.needId, resolves, state: 'EXHAUSTED', why: `asked ${q.occurrence} times, each a different way, without an answer` });
  }
  for (const p of f.pending.filter((one) => !one.stop)) {
    const kind: ContinuationActionKind = p.workType === 'PLAN_VERIFY' ? 'VERIFY_RESEARCH' : 'REVIEW_REVISION';
    actions.push({ key: `item:${p.itemId}`, kind, subject: p.subject, resolves: kind === 'VERIFY_RESEARCH' ? `an independent verdict on the research for ${p.subject}` : `an independent verdict on revision ${p.subject}`, state: 'WAITING', why: `waits for its independent ${kind === 'VERIFY_RESEARCH' ? 'verifier' : 'reviewer'}; it holds back nothing else`, dependency: { kind: 'WORK_ITEM', ref: p.itemId, resumeWhen: `${p.workType} item ${p.itemId} is completed` } });
  }
  if (f.authority) {
    const a = f.authority;
    const what = a.action ?? a.kind;
    if (a.granted) actions.push(settle({ key: `authority:${a.kind}:${f.revisionId ?? ''}`, kind: 'REVISE_ON_AUTHORITY', subject: what, resolves: `revise the plan now that ${what} is granted (${a.gap.slice(0, 160)})`, why: `the authority the finding waited on (${what}) is now granted` }));
    else actions.push({ key: `authority:${a.kind}:${f.revisionId ?? ''}`, kind: 'OWNER_AUTHORIZATION', subject: what, resolves: a.gap, state: 'BLOCKED', why: `only the owner can grant ${what}`, dependency: { kind: 'AUTHORITY', ref: what, resumeWhen: a.action ? `the owner grants ${a.action} for this project (${a.gap.slice(0, 160)})` : `the owner grants what the finding names: ${a.gap.slice(0, 200)}` } });
  }
  if (f.defects?.codes.length) {
    // Release 03 (independent audit, finding 1): a known critical structural defect is never a stopping point. The repair
    // is a session action; once a repair on these same defects has run and left them, it is a genuine blocker with its
    // evidence — never an exhausted action a stop can step past.
    const d = f.defects;
    const repair = settle({ key: `repair:${d.revisionId}:${d.codes.slice().sort().join(',')}`, kind: 'REPAIR_STRUCTURE', subject: d.revisionId, resolves: `repair the structural defect(s) ${d.codes.join(', ')} in a new revision: ${d.detail.slice(0, 200)}`, why: 'an independent PASS was refused by the instruction gate: the revision is structurally incomplete' });
    actions.push(repair.state === 'EXHAUSTED'
      ? { ...repair, state: 'BLOCKED', why: `${repair.why}; the known structural defect(s) remain, so planning cannot stop on this revision`, dependency: { kind: 'RESOURCE', ref: d.revisionId, resumeWhen: `a revision that repairs ${d.codes.join(', ')}, or evidence that changes what the gate refused` } }
      : repair);
  }
  if (f.stale) actions.push(settle({ key: `replan:${f.stale.revisionId}:${digestOf(f.stale.because)}`, kind: 'REPLAN_STALE', subject: f.stale.revisionId, resolves: `plan the goal as it now stands: ${f.stale.because.join('; ').slice(0, 240)}`, why: 'the published plan is stale' }));

  const live = actions.filter((a) => a.state === 'READY' || a.state === 'IN_PROGRESS');
  const held = actions.filter((a) => a.state === 'WAITING' || a.state === 'BLOCKED');
  const base = { stopKey: null, stopRound: 0 };
  if (!f.revisionId) {
    const construct = settle({ key: 'construct:first-revision', kind: 'CONSTRUCT_PLAN', subject: 'first revision', resolves: "state the goal contract from the owner's words, run Brain's planner, research the decisive unknowns and submit the first revision", why: 'no plan revision is recorded yet' });
    // Constructed once and still no revision: a named blocker with its evidence, never a silent "still constructing".
    actions.unshift(construct.state === 'EXHAUSTED'
      ? { ...construct, state: 'BLOCKED', why: `${construct.why}; the construction attempt ended without one`, dependency: { kind: 'RESOURCE', ref: 'first-revision', resumeWhen: 'a session submits a revision for this goal, or the goal changes' } }
      : construct);
    const reason = construct.state === 'READY' ? 'no plan revision is recorded yet: constructing the first one is queued for a planning session'
      : construct.state === 'IN_PROGRESS' ? 'no plan revision is recorded yet: a planning session is constructing the first one'
      : 'no plan revision is recorded yet: an attempt to construct one ended without a revision';
    return { ...base, status: construct.state === 'EXHAUSTED' ? 'BLOCKED' : 'ACTIVE', continues: true, reason, actions, resumeWhen: construct.state === 'EXHAUSTED' ? ['a session submits a revision for this goal, or the goal changes'] : [] };
  }
  if (live.length) {
    return { ...base, status: 'ACTIVE', continues: true, reason: `${live.length} useful action(s) remain${f.stopPoint ? ` after ${f.stopPoint}` : ''}: ${live.map((a) => a.kind.toLowerCase()).filter((v, i, all) => all.indexOf(v) === i).join(', ')}${held.length ? `; ${held.length} other(s) wait on a named dependency without holding them back` : ''}`, actions, resumeWhen: [] };
  }
  if (held.length) {
    const status = held.some((a) => a.state === 'WAITING') ? 'WAITING' : 'BLOCKED';
    return { ...base, status, continues: false, reason: `every remaining action waits on a named ${status === 'WAITING' ? 'dependency' : 'authority or resource limit'}: ${held.map((a) => `${a.kind} ${a.subject} (${a.dependency!.kind.toLowerCase()} ${a.dependency!.ref})`).join('; ')}`, actions, resumeWhen: held.map((a) => a.dependency!.resumeWhen) };
  }
  // Nothing useful is left. The stop is proposed for exactly this revision and this exhausted work.
  const exhausted = actions.filter((a) => a.state === 'EXHAUSTED' && a.kind !== 'ANSWER_STOP_OBJECTION').map((a) => a.key).sort();
  const stopKey = digestOf({ revisionId: f.revisionId, exhausted }).slice(0, 16);
  const reviews = f.stopReviews.filter((r) => r.stopKey === stopKey && r.independent);
  const objections = reviews.filter((r) => r.verdict === 'REVISE');
  const last = reviews[reviews.length - 1] ?? null;
  const stopRound = objections.length;
  if (last?.verdict === 'PASS') {
    return { status: 'STOPPED', continues: false, reason: `the stop after ${f.stopPoint ?? 'the latest revision'} was challenged and upheld by independent reviewer ${last.reviewer}: ${last.reasons.slice(0, 240)}`, actions, resumeWhen: ['new evidence, a new opening, a changed goal term or a granted authority changes what is useful'], stopKey, stopRound };
  }
  if (last?.verdict === 'REVISE') {
    const objection = settle({ key: `objection:${stopKey}:${objections.length}`, kind: 'ANSWER_STOP_OBJECTION', subject: last.reviewer, resolves: last.reasons.slice(0, 240), why: `independent reviewer ${last.reviewer} objected to the stop` });
    actions.push(objection);
    if (objection.state !== 'EXHAUSTED') return { status: 'ACTIVE', continues: true, reason: `the proposed stop was challenged: ${last.reasons.slice(0, 240)}`, actions, resumeWhen: [], stopKey, stopRound };
  }
  const pendingStop = f.pending.find((p) => p.stop && p.subject === `${stopKey}:${stopRound}`);
  actions.push({ key: `stop:${stopKey}:${stopRound}`, kind: 'CHALLENGE_STOP', subject: f.revisionId, resolves: 'an independent reviewer confirms nothing useful is left, or names what is', state: pendingStop ? 'WAITING' : 'READY', why: `nothing useful is left after ${f.stopPoint ?? 'the latest revision'}: ${exhausted.length} action(s) exhausted with their reasons`, ...(pendingStop ? { dependency: { kind: 'WORK_ITEM' as const, ref: pendingStop.itemId, resumeWhen: `stop-review item ${pendingStop.itemId} is completed` } } : {}) });
  return { status: 'STOP_PROPOSED', continues: true, reason: `nothing useful is left after ${f.stopPoint ?? 'the latest revision'}; the stop is final only once an independent reviewer has challenged it`, actions, resumeWhen: [], stopKey, stopRound };
}
