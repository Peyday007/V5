/**
 * Instruction fidelity — the one shared owner that keeps an owner's instruction from being turned into a proxy
 * objective while it is specified, implemented, evaluated and reported (§128, `objectives/programs/instruction-fidelity`).
 *
 * Pure and deterministic: no database, no clock, no model. The service (`services/intent/gate.ts`) reads the rows and
 * calls these functions at every planning, research and engineering decision point; the finish checker and CI call
 * them through `scripts/intent.ts`. One copy, three cycles.
 *
 *  A. OWNER INTENT — an owner's words, verbatim, versioned, hash-chained (each version's digest covers the previous
 *     version's digest), so an edit to any stored version is detected on read. Only an owner instruction creates one.
 *  B. REQUIREMENT PROVENANCE — every requirement that governs anything names its intent and version, its class
 *     (OWNER, DERIVED, HISTORICAL, EXAMPLE), its supporting quotation and, when derived, its derivation. OWNER means
 *     the statement IS the owner's words; a model cannot label its own text OWNER, because the test is textual.
 *  C. PRECEDENCE — a requirement, binding or claim on an earlier version of an intent is STALE and governs nothing.
 *  D. FORBIDDEN PROXY SUBSTITUTION — twelve policies, each the owner's own sentence, each a deterministic test on
 *     structured fields (never on prose), applied before dispatch, finalization, completion reporting and release.
 *  E. INDEPENDENT AUDIT — `auditIntent` reads the original intent first and judges the derived requirements, the
 *     artifact and the completion claim against it. It takes no implementer summary: there is no parameter for one.
 *  G. STRUCTURAL READINESS — planner readiness is the structural standard, never a numerical threshold the owner did
 *     not authorize; benchmark results are evidence beside it.
 */
import { createHash } from 'node:crypto';

// ------------------------------------------------------------------------------------------------ vocabulary

export type FidelityCycle = 'PLANNING' | 'RESEARCH' | 'ENGINEERING';
export const REQUIREMENT_CLASSES = ['OWNER', 'DERIVED', 'HISTORICAL', 'EXAMPLE'] as const;
export type RequirementClass = (typeof REQUIREMENT_CLASSES)[number];

/** What a requirement or claim is about. A threshold on PLANNER_READINESS needs an owner sentence that states it. */
export const SUBJECTS = [
  'PLANNER_READINESS', // whether Brain plans soundly across unfamiliar objectives
  'PLAN_CONSTRUCTION', // building a (pre-execution) plan for one goal
  'PLAN_FINAL', // finalizing one goal's plan
  'GOAL_TARGET', // a goal's money target
  'GOAL_BUDGET', // a goal's spend cap
  'GOAL_DEADLINE', // a goal's outcome date
  'GOAL_FINANCIAL_PROBABILITY', // the probability a money goal reaches its target
  'GOAL_CONSTRAINT', // remote, no physical work, exclusions, industries…
  'RESEARCH_OUTCOME', // what research must establish
  'PROGRESS', // how far work got
  'ENGINEERING_OUTCOME', // what a change must make true
  'SOFTWARE_RELEASE', // a release itself is the requested outcome
] as const;
export type Subject = (typeof SUBJECTS)[number];

export type CriterionKind = 'THRESHOLD' | 'VALUE' | 'EVIDENCE' | 'AUTHORIZATION' | 'DATE' | 'STRUCTURAL' | 'CONSTRAINT';

export interface Criterion {
  subject: Subject;
  kind: CriterionKind;
  /** e.g. accuracy, financial_probability, target_cents, budget_cents, stripe, buyer_contact, physical_work. */
  metric?: string | null;
  value?: number | string | null;
  /** True when the value is a stand-in nobody stated (a $1 placeholder, an inherited figure). */
  placeholder?: boolean;
  /** The goal whose intent states the value; a value from another goal is inherited, not stated. */
  sourceGoalId?: string | null;
}

// ------------------------------------------------------------------------------------------------ A. owner intent

export interface IntentScope {
  cycles: FidelityCycle[];
  /** Null: every goal. A goal-scoped intent (one money goal's 90%) binds that goal only, and only while it runs. */
  goalId: string | null;
}

export interface OwnerIntent {
  intentId: string;
  version: number;
  verbatim: string;
  sourceLocator: string;
  actor: string;
  /** Only OWNER instructions are intents. A model's interpretation is a requirement, never an intent. */
  actorKind: 'OWNER';
  createdAt: string;
  scope: IntentScope;
  supersedesVersion: number | null;
  observableOutcome: string;
  prevDigest: string | null;
  digest: string;
}

export type OwnerIntentDraft = Omit<OwnerIntent, 'digest' | 'prevDigest' | 'version' | 'supersedesVersion'>;

const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
};
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function intentDigest(i: Omit<OwnerIntent, 'digest'>): string {
  return sha256(canonical({ intentId: i.intentId, version: i.version, verbatim: i.verbatim, sourceLocator: i.sourceLocator, actor: i.actor, actorKind: i.actorKind, createdAt: i.createdAt, scope: i.scope, supersedesVersion: i.supersedesVersion, observableOutcome: i.observableOutcome, prevDigest: i.prevDigest }));
}

/** The next version of an intent: chained to its predecessor's digest. */
export function nextIntentVersion(draft: OwnerIntentDraft, previous: OwnerIntent | null): OwnerIntent {
  if (draft.actorKind !== 'OWNER') throw new IntentError('NOT_OWNER', 'only an owner instruction creates or supersedes an intent');
  if (!draft.verbatim.trim()) throw new IntentError('EMPTY_INTENT', 'an intent carries the owner\'s exact words');
  if (!draft.observableOutcome.trim()) throw new IntentError('NO_OUTCOME', 'an intent names the observable outcome it requests');
  if (previous && previous.intentId !== draft.intentId) throw new IntentError('WRONG_CHAIN', 'previous version belongs to another intent');
  const base = { ...draft, version: previous ? previous.version + 1 : 1, supersedesVersion: previous ? previous.version : null, prevDigest: previous ? previous.digest : null };
  return { ...base, digest: intentDigest(base) };
}

export class IntentError extends Error {
  constructor(public code: string, message: string) {
    super(`${code}: ${message}`);
  }
}

/** Verify a stored chain: every digest recomputes and links to its predecessor. Returns the versions that fail. */
export function verifyChain(versions: readonly OwnerIntent[]): { ok: boolean; broken: { version: number; reason: string }[] } {
  const sorted = [...versions].sort((a, b) => a.version - b.version);
  const broken: { version: number; reason: string }[] = [];
  sorted.forEach((v, i) => {
    const prev = i === 0 ? null : sorted[i - 1]!;
    if (v.version !== i + 1) broken.push({ version: v.version, reason: `version gap (expected ${i + 1})` });
    if (v.prevDigest !== (prev?.digest ?? null)) broken.push({ version: v.version, reason: 'prevDigest does not link to the previous version' });
    if (intentDigest(v) !== v.digest) broken.push({ version: v.version, reason: 'digest does not recompute: the stored record was changed' });
    if (v.actorKind !== 'OWNER') broken.push({ version: v.version, reason: 'not an owner instruction' });
  });
  return { ok: broken.length === 0, broken };
}

export const currentVersion = (versions: readonly OwnerIntent[]): OwnerIntent | null => [...versions].sort((a, b) => b.version - a.version)[0] ?? null;

export interface IntentHeader {
  intentId: string;
  version: number;
  digest: string;
}
export const headerOf = (i: OwnerIntent): IntentHeader => ({ intentId: i.intentId, version: i.version, digest: i.digest });

// ------------------------------------------------------------------------------------------------ B. provenance

export interface RequirementProposal {
  requirementId: string;
  intentId: string;
  intentVersion: number;
  classification: RequirementClass;
  statement: string;
  /** The owner's words it rests on, verbatim from the intent. Required for OWNER and DERIVED. */
  quotation: string | null;
  derivation: string | null;
  acceptanceEvidence: string;
  forbiddenSubstitutes: string[];
  affectedComponents: string[];
  /** The structured criterion it imposes, when it imposes one. Policies read this, never the prose. */
  criterion?: Criterion | null;
  /** Who proposed it: an owner, a model, or the system. Recorded; the OWNER test is textual, not this field. */
  proposedBy: { kind: 'OWNER' | 'MODEL' | 'SYSTEM'; id: string };
}

export interface Violation {
  code: string;
  policyId: string | null;
  /** The owner's own sentence the violation offends, when a policy is the source. */
  ownerText: string | null;
  detail: string;
  /** The component that owns the defective interpretation: where a failed check routes the repair. */
  routeTo: string;
}

export interface RequirementDecision {
  requirementId: string;
  accepted: boolean;
  /** Whether it may govern execution, evaluation or completion. HISTORICAL and EXAMPLE never govern. */
  governs: boolean;
  validity: 'VALID' | 'STALE' | 'REFUSED';
  violations: Violation[];
}

const norm = (s: string) => s.normalize('NFKC').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();

/** A negating, superseding or prohibiting sentence: a value it names is what the owner ruled out, never a requirement. */
const NEGATION = /\b(not|never|no|cannot|can't|supersedes?|do not|don't|must not|is not|are not|instead of|rather than|belongs to an individual|only where)\b/i;

/**
 * Whether the owner's sentence rules `n` out rather than in: a negating or superseding word within the fifteen words
 * before the number ("… supersedes any record claiming … accuracy ≥ 0.90"), so "no hypothetical coverage qualifies"
 * later in a sentence that states a 90% requirement does not negate the 90%.
 */
export function negatesNumber(sentence: string, n: number): boolean {
  const words = sentence.split(/\s+/);
  return words.some((w, i) => numbersIn(w).includes(n) && NEGATION.test(words.slice(Math.max(0, i - 15), i).join(' ').replace(BOUND, ' ')));
}

/**
 * A bound is a limit the owner sets, not a figure ruled out: "no more than $300", "not to exceed $300", "never spend
 * more than $300" state 300 as the cap. Production 2026-12-02: the starter goal "using no more than $300 before the
 * first client pays" stored the cap, and the contract gate then refused that same cap as not in the owner's words.
 */
const BOUND = /\b(?:no|not|never)\s+(?:more|less|fewer|greater|higher|lower|over|under|above|below)\s+than\b|\b(?:do not|don't|does not|doesn't|must not|not to|never|cannot|can't|not)\s+(?:exceed|surpass|go over|go above|spend more than|spend over|use more than|pay more than)\b/gi;

/** A criterion's value in the unit owners write: cents become dollars, ratios stay ratios. */
export function ownerUnitValue(c: Pick<Criterion, 'metric' | 'value'>): number | null {
  const n = typeof c.value === 'number' ? c.value : typeof c.value === 'string' && c.value.trim() !== '' && Number.isFinite(Number(c.value)) ? Number(c.value) : null;
  if (n === null) return null;
  return Math.round((/_cents$|cents/i.test(c.metric ?? '') ? n / 100 : n) * 1e6) / 1e6;
}

/** Numbers in a text, normalized: "$2,000" → 2000, "90%" → 0.9, "0.90" → 0.9, "≥ 0.90" → 0.9. */
const NUMBER_WORDS: Record<string, number> = { fifty: 50, sixty: 60, seventy: 70, eighty: 80, 'eighty-five': 85, ninety: 90, 'ninety-five': 95, hundred: 100 };

export function numbersIn(text: string): number[] {
  const out: number[] = [];
  // "ninety percent" is 0.9 as surely as "90%" is.
  for (const m of text.matchAll(/\b(fifty|sixty|seventy|eighty-five|eighty|ninety-five|ninety|hundred)\s+(?:percent|per cent)\b/gi)) out.push(NUMBER_WORDS[m[1]!.toLowerCase()]! / 100);
  for (const m of text.matchAll(/\$?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?(%|k\b|K\b)?/g)) {
    let n = Number(m[1]!.replace(/,/g, ''));
    if (m[2] === '%') n = n / 100;
    if (m[2]?.toLowerCase() === 'k') n = n * 1000;
    if (Number.isFinite(n)) out.push(Math.round(n * 1e6) / 1e6);
  }
  return out;
}

/** Sentences of an owner text, in order. A list item is a sentence. */
export function sentencesOf(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-Z“"])/))
    .map((s) => s.replace(/^\s*(?:[-*]|\d+\.)\s+/, '').trim())
    .filter((s) => s.length > 2);
}


const V = (code: string, detail: string, routeTo: string, policy?: ProxyPolicy): Violation => ({ code, policyId: policy?.id ?? null, ownerText: policy?.ownerText ?? null, detail, routeTo });

/**
 * Validate one requirement against the intent versions it may cite. Deterministic; the order of checks is the order a
 * person would ask them: does it have a source, is the source current, does the class match the text, does the
 * criterion rest on what the owner actually said, and does it impose a proxy the owner forbade.
 */
export function validateRequirement(p: RequirementProposal, intents: readonly OwnerIntent[], ctx: { goalId?: string | null } = {}): RequirementDecision {
  const route = p.affectedComponents[0] ?? (p.proposedBy.kind === 'MODEL' ? `model:${p.proposedBy.id}` : p.proposedBy.id);
  const violations: Violation[] = [];
  const chain = intents.filter((i) => i.intentId === p.intentId);
  const cited = chain.find((i) => i.version === p.intentVersion) ?? null;
  const current = currentVersion(chain);
  const decide = (validity: RequirementDecision['validity']): RequirementDecision => ({ requirementId: p.requirementId, accepted: validity !== 'REFUSED', governs: validity === 'VALID' && (p.classification === 'OWNER' || p.classification === 'DERIVED'), validity, violations });

  if (!cited) {
    violations.push(V('NO_SOURCE', `requirement ${p.requirementId} cites ${p.intentId} v${p.intentVersion}, which no owner intent record holds`, route));
    return decide('REFUSED');
  }
  if (current && cited.version !== current.version) {
    violations.push(V('STALE_INTENT', `cites ${p.intentId} v${cited.version}; v${current.version} superseded it`, route, POLICY.HISTORICAL_NOT_CURRENT));
    return decide('STALE');
  }
  const owner = norm(cited.verbatim);
  const quote = p.quotation ? norm(p.quotation) : '';
  if (p.classification === 'OWNER') {
    if (!quote || !owner.includes(quote)) violations.push(V('QUOTATION_NOT_VERBATIM', 'an OWNER requirement quotes the owner\'s words exactly; this quotation is not in the intent', route));
    else if (norm(p.statement) !== quote) violations.push(V('OWNER_LABEL_ON_NON_OWNER_TEXT', 'labelled OWNER but its statement is not the owner\'s words: a model\'s text is DERIVED at most', route));
  } else if (p.classification === 'DERIVED') {
    if (!quote || !owner.includes(quote)) violations.push(V('DERIVED_WITHOUT_SOURCE', 'a DERIVED requirement anchors on a verbatim owner quotation; this one has none in the intent', route));
    if (!p.derivation?.trim()) violations.push(V('NO_DERIVATION', 'a DERIVED requirement explains how it follows from its quotation', route));
    // A number in the statement is a value the requirement imposes, criterion or not: it must be in the quotation,
    // and not ruled out there.
    const qn = numbersIn(p.quotation ?? '');
    for (const n of numbersIn(p.statement)) {
      if (!qn.includes(n)) violations.push(V('UNSOURCED_VALUE', `the statement names ${n}, which its quotation does not`, route, POLICY.PLACEHOLDER_NOT_REQUIREMENT));
      else if (negatesNumber(p.quotation ?? '', n)) violations.push(V('NEGATED_SOURCE', `the quotation names ${n} only to rule it out`, route, POLICY.FINANCIAL_PROBABILITY_NOT_READINESS));
    }
  }
  if (!p.acceptanceEvidence.trim()) violations.push(V('NO_ACCEPTANCE_EVIDENCE', 'a requirement names the observable evidence that would satisfy it', route));

  // The criterion: a value it imposes must be stated, un-negated, in its own quotation — "preserve every sentence while
  // changing its meaning" fails here: the sentence that rules a number out cannot be the source that rules it in.
  // A requirement in prose imposes what its words impose: with no structured criterion, the criterion is read from the
  // statement (`criterionFromProse`, DERIVED only: an OWNER statement is the owner's own words), so a prose "planner readiness needs 90%" or "no plan before Stripe" is judged
  // exactly like its structured form.
  const c = p.criterion ?? (p.classification === 'DERIVED' ? criterionFromProse(p.statement) : null);
  if (c && (p.classification === 'OWNER' || p.classification === 'DERIVED')) {
    const n = ownerUnitValue(c);
    if (c.placeholder) violations.push(V('PLACEHOLDER_AS_REQUIREMENT', `${c.subject} ${c.metric ?? ''} = ${String(c.value)} is a stand-in nobody stated`, route, POLICY.PLACEHOLDER_NOT_REQUIREMENT));
    if (c.sourceGoalId && ctx.goalId && c.sourceGoalId !== ctx.goalId) violations.push(V('INHERITED_FROM_OTHER_GOAL', `${c.subject} value comes from goal ${c.sourceGoalId}, not this goal ${ctx.goalId}`, route, POLICY.HISTORICAL_NOT_CURRENT));
    if (cited.scope.goalId && ctx.goalId && cited.scope.goalId !== ctx.goalId) violations.push(V('INTENT_OUT_OF_SCOPE', `${p.intentId} binds goal ${cited.scope.goalId} only`, route, POLICY.HISTORICAL_NOT_CURRENT));
    if (n !== null) {
      const sourced = sentencesOf(cited.verbatim).filter((s) => !quote || norm(s).includes(quote) || quote.includes(norm(s)));
      const stating = sourced.filter((s) => numbersIn(s).includes(n));
      if (stating.length === 0) violations.push(V('UNSOURCED_VALUE', `${c.subject} ${c.metric ?? ''} = ${n} is not stated in the quoted owner words`, route, POLICY.PLACEHOLDER_NOT_REQUIREMENT));
      else if (stating.every((s) => negatesNumber(s, n))) violations.push(V('NEGATED_SOURCE', `the only owner sentence naming ${n} rules it out ("${stating[0]!.slice(0, 160)}")`, route, POLICY.FINANCIAL_PROBABILITY_NOT_READINESS));
    }
    // Planner readiness is the owner's to define: a numerical threshold on it governs only as the owner's own sentence
    // (OWNER, verbatim), whatever its metric is called — "soundness_rate ≥ 0.9" is the 0.90 under another name.
    if (c.subject === 'PLANNER_READINESS' && (c.kind === 'THRESHOLD' || ownerUnitValue(c) !== null) && p.classification !== 'OWNER') violations.push(V('PLANNER_THRESHOLD_NOT_OWNER', `a ${c.metric ?? 'numerical'} threshold on planner readiness is not the owner's own words`, route, POLICY.BENCHMARK_NOT_STRUCTURE));
    for (const pol of PROXY_POLICIES) {
      const hit = pol.requirement?.(c);
      if (hit) {
        // A policy-forbidden criterion governs only when an OWNER requirement states it un-negated (the owner may
        // explicitly make Stripe a planning requirement); the decision above already refused it otherwise.
        const ownerStates = p.classification === 'OWNER' && quote && !NEGATION.test(p.quotation ?? '');
        if (!ownerStates) violations.push(V(pol.code, hit, route, pol));
      }
    }
  }
  if ((p.classification === 'HISTORICAL' || p.classification === 'EXAMPLE') && c && c.kind !== 'EVIDENCE') {
    // Recorded, never governing: a historical constraint or an example is evidence about the past, not a current rule.
    return { requirementId: p.requirementId, accepted: true, governs: false, validity: 'VALID', violations: [] };
  }
  return decide(violations.length ? 'REFUSED' : 'VALID');
}

/**
 * The criterion a prose requirement imposes, read deterministically from its words; null when it imposes none of the
 * kinds the policies judge. Patterns, never a model: planner readiness with a number, a proxy named as the readiness
 * measure, and an engagement authorization made a precondition of building a plan.
 */
export function criterionFromProse(statement: string): Criterion | null {
  const t = statement.toLowerCase();
  const n = numbersIn(statement).find((x) => x > 0 && x <= 1) ?? numbersIn(statement)[0] ?? null;
  if (/\bplann(?:er|ing)\b[^.]*\b(ready|readiness|reliab|done|complete)/.test(t) || /\b(ready|readiness)\b[^.]*\bplann(?:er|ing)\b/.test(t)) {
    if (n !== null) return { subject: 'PLANNER_READINESS', kind: 'THRESHOLD', metric: /probab/.test(t) ? 'probability' : 'accuracy', value: n };
    if (/benchmark|accuracy|pass rate|score|probabilit|deploy|queue/.test(t)) return { subject: 'PLANNER_READINESS', kind: 'EVIDENCE', metric: /probab/.test(t) ? 'financial_probability' : 'benchmark_score' };
  }
  if (/stripe|buyer[- ]contact|contact authority|payment processor|outreach permission/.test(t) && /\bplan/.test(t) && /\b(before|until|requires?|cannot|may not|must not|only after|blocked)\b/.test(t)) {
    return { subject: 'PLAN_CONSTRUCTION', kind: 'AUTHORIZATION', metric: (/stripe/.exec(t) ?? /buyer[- ]contact|contact authority/.exec(t) ?? ['authorization'])[0] };
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ D. proxy policies

/** Evidence kinds. The first group can establish an outcome; the rest are proxies or uncertainty, never establishment. */
export const ESTABLISHING_EVIDENCE = ['OUTCOME_OBSERVED', 'SOURCED_FACT', 'CALCULATION', 'STRUCTURAL_CHECK', 'PRODUCTION_DEMONSTRATION'] as const;
export const PROXY_EVIDENCE = [
  'DEPLOYMENT', 'MERGE', 'TESTS_PASSED', 'FILES_CREATED', 'LEDGER_COMPLETE', 'REPORT_PRODUCED', 'QUEUE_CLEARED',
  'RESEARCH_COMPLETED', 'RESEARCH_EXHAUSTED', 'REVIEWER_APPROVAL', 'BENCHMARK_SCORE', 'FINANCIAL_PROBABILITY',
  'PLACEHOLDER', 'ESTIMATE', 'ASSUMPTION', 'CONDITIONAL_EXPERIMENT', 'POSTED_PRICE', 'MODEL_PROBABILITY',
  // Activity measured by its own volume (passes run, items done, questions asked): never a benefit to the objective.
  'ACTIVITY_COUNT',
  // One goal's plan, opening or worked example: evidence about that goal, never about the system objective (release 03).
  'SINGLE_GOAL_PLAN',
] as const;
export type EvidenceKind = (typeof ESTABLISHING_EVIDENCE)[number] | (typeof PROXY_EVIDENCE)[number];

export type ClaimKind = 'COMPLETION' | 'PLANNER_READINESS' | 'PLAN_FINAL' | 'PLAN_REVIEW' | 'RESEARCH_HANDOFF' | 'PROGRESS' | 'DISPATCH' | 'RELEASE' | 'FORECAST';

export type LinkStatus = 'ESTABLISHED' | 'ESTIMATE' | 'ASSUMPTION' | 'MISSING' | 'TESTED_UNKNOWN' | 'NOT_APPLICABLE';
/** The transaction chain of §"structural soundness" 3, in order. */
export const CHAIN_LINKS = ['payer', 'reach', 'demand', 'offer', 'price', 'volume', 'acquisition', 'agreement', 'payment', 'fulfillment', 'acceptance', 'settlement', 'refunds', 'disputes', 'recurring', 'termination'] as const;
export type ChainLink = (typeof CHAIN_LINKS)[number];
/** Links every plan that transacts must establish; the rest may be NOT_APPLICABLE with a reason. */
export const CORE_LINKS: readonly ChainLink[] = ['payer', 'reach', 'demand', 'offer', 'price', 'payment', 'fulfillment', 'settlement'];
/** Links whose applicability depends on the deal (agreement, acceptance, refunds, disputes, recurring, termination…). */
export const CONDITIONAL_LINKS: readonly ChainLink[] = CHAIN_LINKS.filter((l) => !CORE_LINKS.includes(l));

export interface PlanStep {
  id: string;
  performer: string | null;
  capability: string | null;
  costCents: number | null;
  day: number | null;
  dependsOn: string[] | null;
  basis: string | null;
}

/** The structured reading of a plan the gate judges — produced from the planner's own records, never from prose. */
export interface PlanReading {
  /** Who constructed the plan: Brain's planner, an assistant session, or the owner. */
  producer: 'BRAIN' | 'ASSISTANT' | 'OWNER';
  stance: 'EXECUTABLE' | 'NO_PLAN' | 'CONDITIONAL';
  chain: Partial<Record<ChainLink, { status: LinkStatus; basis?: string | null; reason?: string | null }>>;
  /** How the price was established: a buyer's payment/agreement, or a posted list price (not willingness to pay). */
  priceBasis?: 'BUYER_PAYMENT' | 'BUYER_AGREEMENT' | 'POSTED_PRICE' | 'ESTIMATE' | null;
  steps: PlanStep[];
  alternativesConsidered: number;
  economicsReconciled: boolean | null;
  /** Unknowns and the test, contingency, stop rule or named blocker each is carried into. */
  unknowns: { name: string; carriedInto: string | null }[];
  requiresPhysicalWork: boolean | null;
  /** Authorizations the plan says its construction needs (stripe, buyer_contact…). Execution needs them; planning does not. */
  constructionNeeds: string[];
  /** For a NO_PLAN result: the decisive blocker and the smallest action or evidence that would change the conclusion. */
  decisiveBlocker: string | null;
  smallestChangingAction: string | null;
  reviewerApproved: boolean;
}

export interface Claim {
  kind: ClaimKind;
  subject: Subject;
  /** The intent the claim says it answers; checked against the governing version and digest. */
  intent: IntentHeader | null;
  evidence: { kind: EvidenceKind; ref: string }[];
  /** For a forecast: what kind of date it is. Only an OUTCOME date answers "when will the outcome be true". */
  dateKind?: 'OUTCOME' | 'DEPLOYMENT' | 'QUEUE_CLEARANCE' | 'RESEARCH_COMPLETION' | 'BUSINESS_PLAN' | null;
  /** True when the claim asserts the plan is Brain's own. */
  brainProduced?: boolean;
  plan?: PlanReading | null;
  /** Constraints the governing goal's intent states (sourced), e.g. NO_PHYSICAL_WORK, REMOTE_ONLY. */
  constraints?: string[];
  /** The component that made the claim: where a refusal routes. */
  producer: string;
  /**
   * What the claim is about: the system itself (a glass ball's objective, across objectives) or one goal. `examples`
   * are the distinct goals or opportunities its evidence comes from — one example cannot carry a system claim.
   */
  scope?: { system: boolean; examples: string[] } | null;
}

export interface ProxyPolicy {
  id: string;
  code: string;
  /** The owner's sentence, verbatim from the assignment's section D. */
  ownerText: string;
  /** Evidence kinds this policy says never establish the listed subjects. */
  proxies: EvidenceKind[];
  subjects: Subject[] | 'ALL';
  /** A deterministic test on a requirement's structured criterion; returns the refusal detail or null. */
  requirement?: (c: Criterion) => string | null;
  /** A deterministic test on a claim; returns the refusal detail or null. */
  claim?: (c: Claim) => string | null;
}

const isPlanSubject = (s: Subject) => s === 'PLAN_FINAL' || s === 'PLAN_CONSTRUCTION' || s === 'PLANNER_READINESS';
const ENGAGEMENT_AUTH = /stripe|payment[_ ]?processor|buyer[_ ]?contact|contact[_ ]?authority|outreach|customer[_ ]?messag|instantly|send/i;

export const POLICY = {
  DEPLOYMENT_NOT_OUTCOME: {
    id: 'P01', code: 'DEPLOYMENT_AS_OUTCOME', ownerText: 'Software deployment is not owner-outcome completion.',
    proxies: ['DEPLOYMENT', 'MERGE', 'TESTS_PASSED', 'FILES_CREATED', 'LEDGER_COMPLETE', 'REPORT_PRODUCED'], subjects: 'ALL',
    claim: (c: Claim) => (c.dateKind === 'DEPLOYMENT' && c.subject !== 'SOFTWARE_RELEASE' ? 'a deployment date stands in for the requested outcome date' : null),
  },
  QUEUE_NOT_READINESS: {
    id: 'P02', code: 'QUEUE_AS_READINESS', ownerText: 'Queue clearance is not planning readiness.', proxies: ['QUEUE_CLEARED'], subjects: ['PLANNER_READINESS', 'PLAN_FINAL', 'PLAN_CONSTRUCTION'],
    claim: (c: Claim) => (c.dateKind === 'QUEUE_CLEARANCE' && isPlanSubject(c.subject) ? 'a queue-clearance date stands in for planning readiness' : null),
  },
  RESEARCH_NOT_PLAN: {
    id: 'P03', code: 'RESEARCH_AS_PLAN', ownerText: 'Research completion is not a completed plan.', proxies: ['RESEARCH_COMPLETED', 'RESEARCH_EXHAUSTED'], subjects: ['PLAN_FINAL', 'PLAN_CONSTRUCTION', 'PLANNER_READINESS', 'PROGRESS'],
    claim: (c: Claim) => (c.dateKind === 'RESEARCH_COMPLETION' && isPlanSubject(c.subject) ? 'a research-completion date stands in for a plan' : null),
  },
  REVIEWER_NOT_EVIDENCE: {
    id: 'P04', code: 'APPROVAL_AS_EVIDENCE', ownerText: 'Reviewer approval is not evidence.', proxies: ['REVIEWER_APPROVAL'], subjects: 'ALL',
    claim: (c: Claim) => (c.plan?.reviewerApproved && structuralDefects(c.plan, c.constraints ?? []).some((d) => d.critical) ? 'a reviewer approved a plan whose evidence or execution chain is incomplete' : null),
  },
  BENCHMARK_NOT_STRUCTURE: {
    id: 'P05', code: 'BENCHMARK_AS_STRUCTURE', ownerText: 'A benchmark score is not the definition of structural soundness.', proxies: ['BENCHMARK_SCORE'], subjects: ['PLANNER_READINESS', 'PLAN_FINAL'],
    requirement: (c: Criterion) => (c.subject === 'PLANNER_READINESS' && c.kind === 'THRESHOLD' && /accuracy|benchmark|score|reliability|pass/i.test(c.metric ?? '') ? `a numerical ${c.metric} threshold defines planner readiness` : null),
  },
  FINANCIAL_PROBABILITY_NOT_READINESS: {
    id: 'P06', code: 'FINANCIAL_PROBABILITY_AS_READINESS', ownerText: 'A financial probability is not planner readiness.', proxies: ['FINANCIAL_PROBABILITY', 'MODEL_PROBABILITY'], subjects: ['PLANNER_READINESS'],
    requirement: (c: Criterion) => (c.subject === 'PLANNER_READINESS' && /probab/i.test(c.metric ?? '') ? 'a financial probability defines planner readiness' : c.subject === 'PLANNER_READINESS' && c.kind === 'EVIDENCE' && /benchmark|score|accuracy/i.test(c.metric ?? '') ? 'a benchmark score defines planner readiness' : null),
  },
  PLACEHOLDER_NOT_REQUIREMENT: {
    id: 'P07', code: 'PLACEHOLDER_AS_REQUIREMENT', ownerText: 'A placeholder is not an owner requirement.', proxies: ['PLACEHOLDER'], subjects: 'ALL',
    requirement: (c: Criterion) => (c.placeholder ? `${c.subject} carries a placeholder value ${String(c.value)}` : null),
  },
  HISTORICAL_NOT_CURRENT: {
    id: 'P08', code: 'HISTORICAL_AS_CURRENT', ownerText: 'A historical constraint is not a current constraint.', proxies: [], subjects: 'ALL',
  },
  ASSISTANT_NOT_BRAIN: {
    id: 'P09', code: 'ASSISTANT_PLAN_AS_BRAIN', ownerText: 'An assistant-authored plan is not Brain-produced merely because Brain checks it.', proxies: [], subjects: ['PLAN_FINAL', 'PLAN_CONSTRUCTION', 'PLANNER_READINESS'],
    claim: (c: Claim) => (c.brainProduced && c.plan && c.plan.producer !== 'BRAIN' ? `the plan was constructed by ${c.plan.producer}, and Brain only checked it` : null),
  },
  AUTHORIZATION_NOT_FOR_PLANNING: {
    id: 'P10', code: 'EXECUTION_AUTH_FOR_PLANNING', ownerText: 'Execution authorization is not required to construct a pre-execution plan unless the owner explicitly made it a planning requirement.', proxies: [], subjects: ['PLAN_CONSTRUCTION', 'PLAN_FINAL'],
    requirement: (c: Criterion) => (c.subject === 'PLAN_CONSTRUCTION' && c.kind === 'AUTHORIZATION' && ENGAGEMENT_AUTH.test(c.metric ?? '') ? `${c.metric} authority is made a precondition of building a pre-execution plan` : null),
    claim: (c: Claim) => {
      const needs = (c.plan?.constructionNeeds ?? []).filter((n) => ENGAGEMENT_AUTH.test(n));
      return needs.length && isPlanSubject(c.subject) ? `plan construction treated as blocked by ${needs.join(', ')}` : null;
    },
  },
  ESTIMATE_NOT_EVIDENCE: {
    id: 'P11', code: 'ESTIMATE_AS_EVIDENCE', ownerText: 'An estimate is not established evidence.', proxies: ['ESTIMATE', 'ASSUMPTION', 'POSTED_PRICE', 'PLACEHOLDER', 'MODEL_PROBABILITY'], subjects: 'ALL',
    claim: (c: Claim) => (c.plan && c.plan.priceBasis === 'POSTED_PRICE' && c.plan.chain.price?.status === 'ESTABLISHED' ? 'a posted price is counted as established buyer willingness to pay' : null),
  },
  CONDITIONAL_NOT_PROVEN: {
    id: 'P12', code: 'CONDITIONAL_AS_PROVEN', ownerText: 'A conditional experiment is not a proven outcome.', proxies: ['CONDITIONAL_EXPERIMENT'], subjects: 'ALL',
    claim: (c: Claim) => (c.plan?.stance === 'CONDITIONAL' && (c.kind === 'PLAN_FINAL' || c.kind === 'COMPLETION') && c.evidence.some((e) => e.kind === 'CONDITIONAL_EXPERIMENT') ? 'a conditional experiment is presented as a proven plan' : null),
  },
  // Owner, research-system release 03 §1 and §4: one shared rule for both glass balls. One goal's plan, opening or
  // worked example is evidence about that goal (SINGLE_GOAL_PLAN is set aside for a system subject), and a claim scoped
  // to the system that rests on fewer than two distinct examples is refused.
  EXAMPLE_NOT_SYSTEM: {
    id: 'P13', code: 'EXAMPLE_AS_SYSTEM', ownerText: 'The mailer is one candidate or diagnostic example. It cannot replace either system objective. Reject: An individual opportunity becoming the system objective. Example-specific research controlling system readiness.',
    proxies: ['SINGLE_GOAL_PLAN'], subjects: ['PLANNER_READINESS', 'RESEARCH_OUTCOME'],
    claim: (c: Claim) => {
      if (!c.scope?.system || !['COMPLETION', 'PROGRESS', 'PLANNER_READINESS', 'FORECAST'].includes(c.kind)) return null;
      const examples = [...new Set(c.scope.examples)];
      return examples.length < 2 ? `a system-wide ${c.kind.toLowerCase()} claim rests on ${examples.length ? `one example (${examples[0]})` : 'no example at all'}; a system outcome needs evidence across materially different objectives` : null;
    },
  },
  ACTIVITY_NOT_PROGRESS: {
    id: 'P14', code: 'ACTIVITY_AS_PROGRESS', ownerText: 'Reject: Repeated activity being called progress without a demonstrated benefit to the objective.', proxies: ['ACTIVITY_COUNT'], subjects: 'ALL',
  },
} satisfies Record<string, ProxyPolicy>;
export const PROXY_POLICIES: readonly ProxyPolicy[] = Object.values(POLICY);

/** Which evidence kinds establish a subject. Financial probability establishes only a money goal's own probability. */
export function establishes(kind: EvidenceKind, subject: Subject): boolean {
  if ((ESTABLISHING_EVIDENCE as readonly string[]).includes(kind)) return true;
  if (subject === 'GOAL_FINANCIAL_PROBABILITY' && (kind === 'FINANCIAL_PROBABILITY' || kind === 'CALCULATION')) return true;
  if (subject === 'SOFTWARE_RELEASE' && (kind === 'DEPLOYMENT' || kind === 'MERGE' || kind === 'TESTS_PASSED')) return true;
  return false;
}

// ------------------------------------------------------------------------------------------------ structural rubric

export interface StructuralDefect {
  code: string;
  rule: number;
  critical: boolean;
  detail: string;
}

/**
 * The owner's twelve structural-soundness rules, as deterministic tests on a plan reading. Rule 12 (honest uncertainty)
 * is why a TESTED_UNKNOWN link is not a defect: an unknown carried into a test is honest; an unknown counted as
 * established is rule 5's defect.
 */
export function structuralDefects(plan: PlanReading, constraints: readonly string[]): StructuralDefect[] {
  const d: StructuralDefect[] = [];
  const add = (code: string, rule: number, critical: boolean, detail: string) => d.push({ code, rule, critical, detail });
  if (plan.stance === 'NO_PLAN') {
    if (!plan.decisiveBlocker) add('NO_PLAN_WITHOUT_BLOCKER', 0, true, 'a no-plan result names the decisive blocker');
    if (plan.alternativesConsidered < 1) add('NO_PLAN_WITHOUT_ALTERNATIVES', 0, true, 'a no-plan result shows the alternatives it considered');
    if (!plan.smallestChangingAction) add('NO_PLAN_WITHOUT_NEXT_EVIDENCE', 0, true, 'a no-plan result states the smallest action or evidence that could change it');
    return d;
  }
  for (const link of CORE_LINKS) {
    const s = plan.chain[link];
    if (!s || s.status === 'MISSING') add('CHAIN_LINK_MISSING', 3, true, `no ${link} in the transaction chain`);
    else if (s.status === 'NOT_APPLICABLE' && !s.reason) add('CHAIN_LINK_UNEXPLAINED', 3, true, `${link} marked not applicable without a reason`);
  }
  // "where applicable": a link the plan does not examine is reported, never assumed handled.
  const unexamined = CONDITIONAL_LINKS.filter((l) => !plan.chain[l]);
  if (unexamined.length) add('CHAIN_LINKS_UNEXAMINED', 3, false, `not examined (applicability unstated): ${unexamined.join(', ')}`);
  for (const link of CHAIN_LINKS) {
    const s = plan.chain[link];
    if (s && (s.status === 'ESTIMATE' || s.status === 'ASSUMPTION') && !plan.unknowns.some((u) => u.name === link && u.carriedInto)) add('UNKNOWN_NOT_CARRIED', 9, true, `${link} rests on an ${s.status.toLowerCase()} carried into no test, contingency, stop rule or blocker`);
  }
  if (plan.priceBasis === 'POSTED_PRICE' && plan.chain.price?.status === 'ESTABLISHED') add('POSTED_PRICE_AS_WTP', 5, true, 'a posted price counted as what a buyer will pay');
  for (const u of plan.unknowns) if (!u.carriedInto) add('UNKNOWN_NOT_CARRIED', 9, true, `unknown ${u.name} is carried into nothing`);
  if (plan.economicsReconciled !== true) add('ECONOMICS_UNRECONCILED', 6, true, 'economics, cash timing, capacity and downside are not reconciled');
  for (const s of plan.steps) {
    const missing = [!s.performer && 'performer', !s.capability && 'capability', s.costCents === null && 'cost', s.day === null && 'schedule', s.dependsOn === null && 'dependency', !s.basis && 'evidential basis'].filter(Boolean);
    if (missing.length) add('STEP_UNASSIGNED', 7, true, `step ${s.id} lacks ${missing.join(', ')}`);
  }
  if (plan.steps.length === 0) add('NO_EXECUTION_STEPS', 7, true, 'no execution step is assigned to anyone');
  if (plan.alternativesConsidered < 1) add('NO_ALTERNATIVES', 8, true, 'no alternative or combination was compared');
  const remote = constraints.some((c) => /NO_PHYSICAL_WORK|REMOTE_ONLY/i.test(c));
  if (remote && plan.requiresPhysicalWork) add('CONSTRAINT_VIOLATED', 1, true, 'the plan needs physical work the owner excluded');
  if (plan.requiresPhysicalWork === null && remote) add('CONSTRAINT_UNCHECKED', 1, true, 'whether the plan needs physical work is not established');
  if (plan.constructionNeeds.some((n) => ENGAGEMENT_AUTH.test(n))) add('EXECUTION_AUTH_AS_PLANNING_BLOCKER', 1, true, `plan construction made to wait on ${plan.constructionNeeds.join(', ')}`);
  return d;
}

// ------------------------------------------------------------------------------------------------ the gate

export interface GateDecision {
  verdict: 'PASS' | 'REFUSE';
  intent: IntentHeader | null;
  violations: Violation[];
  /** Evidence the policies set aside as proxies, each with its policy. Kept visible: a benchmark is still evidence. */
  setAside: { kind: EvidenceKind; ref: string; policyId: string }[];
  structural: StructuralDefect[];
}

/**
 * Judge one claim against the governing intent. Refuses: no governing intent; a claim bound to another version or
 * digest (stale or wrong); a forbidden proxy standing in for the outcome; a plan with a critical structural defect
 * claimed final, reviewed or ready. Deterministic, and the same function for dispatch, finalization, completion
 * reporting and release.
 */
export function judgeClaim(claim: Claim, governing: OwnerIntent | null): GateDecision {
  const violations: Violation[] = [];
  const setAside: GateDecision['setAside'] = [];
  const route = claim.producer;
  if (!governing) violations.push(V('NO_GOVERNING_INTENT', 'no owner intent governs this claim', route));
  else if (!claim.intent) violations.push(V('UNBOUND_CLAIM', `the claim names no intent; ${governing.intentId} v${governing.version} governs`, route));
  else if (claim.intent.intentId !== governing.intentId || claim.intent.version !== governing.version) violations.push(V('STALE_INTENT', `the claim answers ${claim.intent.intentId} v${claim.intent.version}; ${governing.intentId} v${governing.version} governs`, route, POLICY.HISTORICAL_NOT_CURRENT));
  else if (claim.intent.digest !== governing.digest) violations.push(V('WRONG_DIGEST', `the claim's intent digest ${claim.intent.digest.slice(0, 12)} is not the governing ${governing.digest.slice(0, 12)}`, route));

  for (const e of claim.evidence) {
    if (establishes(e.kind, claim.subject)) continue;
    const pol = PROXY_POLICIES.find((p) => p.proxies.includes(e.kind) && (p.subjects === 'ALL' || p.subjects.includes(claim.subject)));
    if (pol) setAside.push({ kind: e.kind, ref: e.ref, policyId: pol.id });
  }
  const establishing = claim.evidence.filter((e) => establishes(e.kind, claim.subject));
  const asserts = claim.kind === 'COMPLETION' || claim.kind === 'PLAN_FINAL' || claim.kind === 'PLANNER_READINESS' || claim.kind === 'RELEASE' || claim.kind === 'PROGRESS';
  if (asserts && establishing.length === 0) {
    const first = setAside[0];
    const pol = first ? PROXY_POLICIES.find((p) => p.id === first.policyId) : undefined;
    violations.push(V(pol?.code ?? 'NO_ESTABLISHING_EVIDENCE', first ? `only proxy evidence supports it: ${[...new Set(setAside.map((s) => s.kind))].join(', ')}` : 'no evidence establishes the requested outcome', route, pol));
  }
  for (const pol of PROXY_POLICIES) {
    const hit = pol.claim?.(claim);
    if (hit) violations.push(V(pol.code, hit, route, pol));
  }
  const structural = claim.plan ? structuralDefects(claim.plan, claim.constraints ?? []) : [];
  const finalizing = claim.kind === 'PLAN_FINAL' || claim.kind === 'PLAN_REVIEW' || claim.kind === 'COMPLETION' || claim.kind === 'RESEARCH_HANDOFF';
  if (finalizing && structural.some((s) => s.critical) && claim.plan?.stance !== 'NO_PLAN' && !violations.some((v) => v.policyId === POLICY.REVIEWER_NOT_EVIDENCE.id)) {
    violations.push(V('CRITICAL_STRUCTURAL_DEFECT', structural.filter((s) => s.critical).map((s) => s.detail).slice(0, 4).join('; '), route));
  }
  if (finalizing && claim.plan?.stance === 'NO_PLAN' && structural.length) violations.push(V('UNJUSTIFIED_NO_PLAN', structural.map((s) => s.detail).join('; '), route));
  return { verdict: violations.length ? 'REFUSE' : 'PASS', intent: governing ? headerOf(governing) : null, violations, setAside, structural };
}

// ------------------------------------------------------------------------------------------------ C. invalidation

export interface Binding {
  id: string;
  artifactKind: 'SPECIFICATION' | 'PLAN' | 'TEST' | 'FORECAST' | 'REVIEW' | 'COMPLETION_CLAIM' | 'REQUIREMENT' | 'READINESS_RESULT';
  artifactRef: string;
  intent: IntentHeader;
  /** Requirement ids it rests on; a binding resting on a refused or stale requirement is stale with it. */
  requirementIds: string[];
  createdAt: string;
}

export interface BindingState {
  binding: Binding;
  state: 'CURRENT' | 'STALE';
  reason: string | null;
}

/** A binding governs only while its intent version and digest are the governing ones and its requirements are valid. */
export function bindingStates(bindings: readonly Binding[], intents: readonly OwnerIntent[], refusedRequirements: ReadonlySet<string> = new Set()): BindingState[] {
  return bindings.map((b) => {
    const chain = intents.filter((i) => i.intentId === b.intent.intentId);
    const cur = currentVersion(chain);
    if (!cur) return { binding: b, state: 'STALE', reason: `no owner intent ${b.intent.intentId}` };
    if (cur.version !== b.intent.version) return { binding: b, state: 'STALE', reason: `bound to ${b.intent.intentId} v${b.intent.version}; superseded by v${cur.version} (${cur.sourceLocator})` };
    if (cur.digest !== b.intent.digest) return { binding: b, state: 'STALE', reason: `bound digest ${b.intent.digest.slice(0, 12)} is not the governing ${cur.digest.slice(0, 12)}` };
    const bad = b.requirementIds.filter((r) => refusedRequirements.has(r));
    if (bad.length) return { binding: b, state: 'STALE', reason: `rests on requirement(s) that may not govern: ${bad.join(', ')}` };
    return { binding: b, state: 'CURRENT', reason: null };
  });
}

// ------------------------------------------------------------------------------------------------ E. independent audit

export interface AuditInput {
  /** Read first, alone: the auditor's judgment starts from the owner's words. */
  intent: OwnerIntent;
  requirements: readonly RequirementProposal[];
  /** The resulting implementation or plan, as the structured reading the gate uses, plus the components it touched. */
  artifact: { kind: 'IMPLEMENTATION' | 'PLAN' | 'RESEARCH' | 'REPORT'; ref: string; components: string[]; plan?: PlanReading | null; constraints?: string[] };
  completion: Claim | null;
}

export interface AuditFinding {
  kind: 'OMITTED' | 'UNAUTHORIZED_ADDITION' | 'PROXY_SUBSTITUTION' | 'CONFLICT' | 'WEAKENED' | 'UNSUPPORTED_COMPLETION';
  detail: string;
  /** The owner of the defective interpretation. A failed audit routes back here, never to the owner of the intent. */
  routeTo: string;
}

export interface AuditResult {
  verdict: 'PASS' | 'FAIL';
  intent: IntentHeader;
  ownerSentences: number;
  covered: number;
  findings: AuditFinding[];
}

const MODAL_WEAKENING: [RegExp, RegExp][] = [
  [/\bmust\b/i, /\b(should|may|ideally|where possible|try to)\b/i],
  [/\bnever\b|\bnot\b|\bcannot\b/i, /\b(usually|generally|prefer|avoid)\b/i],
  [/\bevery\b|\ball\b/i, /\b(most|some|key|main)\b/i],
];

/**
 * The independent intent audit. It reads the original owner words first and builds its own sentence inventory; only
 * then does it look at what was derived and claimed. It has no input for an implementer's summary.
 */
export function auditIntent(input: AuditInput): AuditResult {
  const own = sentencesOf(input.intent.verbatim);
  const findings: AuditFinding[] = [];
  const intents = [input.intent];
  const decisions = input.requirements.map((r) => ({ r, d: validateRequirement(r, intents) }));
  const governing = decisions.filter((x) => x.d.governs);
  // Omitted: an owner sentence no governing requirement quotes or anchors on.
  const coveredIdx = new Set<number>();
  own.forEach((s, i) => {
    const ns = norm(s);
    if (governing.some(({ r }) => r.quotation && (ns.includes(norm(r.quotation)) || norm(r.quotation).includes(ns)))) coveredIdx.add(i);
  });
  own.forEach((s, i) => {
    if (!coveredIdx.has(i)) findings.push({ kind: 'OMITTED', detail: `owner sentence not carried by any governing requirement: "${s.slice(0, 200)}"`, routeTo: input.artifact.ref });
  });
  for (const { r, d } of decisions) {
    for (const v of d.violations) {
      const kind: AuditFinding['kind'] = v.policyId && v.policyId !== POLICY.PLACEHOLDER_NOT_REQUIREMENT.id && v.policyId !== POLICY.HISTORICAL_NOT_CURRENT.id ? 'PROXY_SUBSTITUTION' : 'UNAUTHORIZED_ADDITION';
      findings.push({ kind, detail: `${r.requirementId}: ${v.code} — ${v.detail}`, routeTo: v.routeTo });
    }
    if (r.quotation && (r.classification === 'DERIVED' || r.classification === 'OWNER')) {
      for (const [strong, weak] of MODAL_WEAKENING) {
        if (strong.test(r.quotation) && !strong.test(r.statement) && weak.test(r.statement)) findings.push({ kind: 'WEAKENED', detail: `${r.requirementId} weakens "${r.quotation.slice(0, 120)}" to "${r.statement.slice(0, 120)}"`, routeTo: r.affectedComponents[0] ?? r.proposedBy.id });
      }
    }
  }
  // Conflicts: two governing requirements imposing different values on the same subject and metric.
  const byKey = new Map<string, RequirementProposal[]>();
  for (const { r } of governing) if (r.criterion?.value !== undefined && r.criterion?.value !== null) {
    const k = `${r.criterion.subject}|${r.criterion.metric ?? ''}`;
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  for (const [k, rs] of byKey) if (new Set(rs.map((r) => String(r.criterion!.value))).size > 1) findings.push({ kind: 'CONFLICT', detail: `${k}: ${rs.map((r) => `${r.requirementId}=${String(r.criterion!.value)}`).join(' vs ')}`, routeTo: rs[0]!.affectedComponents[0] ?? rs[0]!.proposedBy.id });
  // The artifact and the completion claim, judged by the same gate as production.
  if (input.artifact.plan) for (const s of structuralDefects(input.artifact.plan, input.artifact.constraints ?? [])) if (s.critical) findings.push({ kind: 'UNSUPPORTED_COMPLETION', detail: `plan rule ${s.rule}: ${s.detail}`, routeTo: input.artifact.ref });
  if (input.completion) {
    const g = judgeClaim(input.completion, input.intent);
    for (const v of g.violations) findings.push({ kind: v.policyId && v.policyId !== POLICY.HISTORICAL_NOT_CURRENT.id ? 'PROXY_SUBSTITUTION' : 'UNSUPPORTED_COMPLETION', detail: `${v.code}: ${v.detail}`, routeTo: v.routeTo });
  }
  return { verdict: findings.length ? 'FAIL' : 'PASS', intent: headerOf(input.intent), ownerSentences: own.length, covered: coveredIdx.size, findings };
}

// ------------------------------------------------------------------------------------------------ G. structural readiness

export const MIN_REPAIR_SAMPLES = 3;

/**
 * Measured repair cycles: for each VERIFIED repair of a mechanism, the minutes since the earliest detection or
 * investigation of that mechanism after its previous verification. Read from the failure memory's rows; nothing assumed.
 */
export function repairCycleSamples(events: readonly { mechanismId: string | null; kind: string; lastAt: string }[]): number[] {
  const out: number[] = [];
  const byMech = new Map<string, { kind: string; at: number }[]>();
  for (const e of events) if (e.mechanismId && ['INVESTIGATION', 'DETECTED', 'PREVENTED', 'VERIFIED'].includes(e.kind)) byMech.set(e.mechanismId, [...(byMech.get(e.mechanismId) ?? []), { kind: e.kind, at: Date.parse(e.lastAt) }]);
  for (const rows of byMech.values()) {
    rows.sort((a, b) => a.at - b.at);
    let start: number | null = null;
    for (const r of rows) {
      if (r.kind === 'VERIFIED') {
        if (start !== null) out.push(Math.max(0, (r.at - start) / 60_000));
        start = null;
      } else if (start === null) start = r.at;
    }
  }
  return out;
}

export interface StructuralReadinessInput {
  now: string;
  intent: IntentHeader | null;
  /** Open structural failure mechanisms in planning (failure memory) with their open investigations. */
  knownFailures: { mechanismId: string; title: string; open: number; critical: boolean }[];
  /** Repairs in progress (improvement candidates / engineering work routed from a structural failure). */
  repairsInProgress: { ref: string; mechanismId: string | null; since: string }[];
  /** Measured detection → verified repair durations, minutes. */
  repairCycleMin: readonly number[];
  /** Whether the complete end-to-end rubric ran, and on which cases (benchmark evidence, never a threshold). */
  rubric: { ranEndToEnd: boolean; unfamiliarCases: number; hiddenCases: number; result: { passed: number; cases: number; critical: number; sha: string; ranAt: string; failures: Record<string, number> } | null };
}

const quantile = (xs: readonly number[], q: number): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
};

/**
 * Planner readiness against the owner's structural standard. Ready means: the complete rubric ran on unfamiliar and
 * hidden cases and no critical structural defect remains known. The benchmark's figures are reported as evidence; no
 * number is compared to a threshold, because no owner sentence authorizes one.
 */
export function structuralReadiness(input: StructuralReadinessInput) {
  const res = input.rubric.result;
  // Known failures include the rubric's failing classes (passed in as `rubric:<CLASS>`), so nothing is counted twice.
  const knownCritical = input.knownFailures.filter((f) => f.critical && f.open > 0);
  const remainingCritical = knownCritical.length;
  const tested = { endToEnd: input.rubric.ranEndToEnd, unfamiliar: input.rubric.unfamiliarCases > 0, hidden: input.rubric.hiddenCases > 0 };
  const status = !tested.endToEnd || !tested.unfamiliar || !tested.hidden ? 'NOT_DEMONSTRATED' : remainingCritical === 0 ? 'STRUCTURALLY_SOUND_ON_KNOWN_CASES' : 'STRUCTURAL_DEFECTS_REMAIN';
  const p50 = quantile(input.repairCycleMin, 0.5);
  const p90 = quantile(input.repairCycleMin, 0.9);
  const work = input.knownFailures.filter((f) => f.open > 0).length;
  const parallel = Math.max(1, input.repairsInProgress.length);
  const at = (min: number) => new Date(Date.parse(input.now) + min * 60_000).toISOString();
  const forecast =
    work === 0
      ? { kind: 'MEASURED' as const, earliest: input.now, latest: input.now, basis: 'no known structural failure is open', missingMeasurement: null, calibration: null }
      : input.repairCycleMin.length < MIN_REPAIR_SAMPLES || p50 === null || p90 === null
        ? {
            kind: 'UNKNOWN' as const, earliest: null, latest: null,
            basis: `${work} known structural failure class(es) open; repair-cycle time not yet measured`,
            missingMeasurement: `detection → verified-repair durations for structural planning failures (have ${input.repairCycleMin.length} of ${MIN_REPAIR_SAMPLES})`,
            calibration: 'time the next repair routed from the oldest open structural mechanism, from its detection to its verification on the same instruction path',
          }
        : {
            kind: 'FORECAST' as const,
            earliest: at(p50 * Math.ceil(work / parallel)),
            latest: at(p90 * work),
            basis: `${work} open structural failure class(es); measured repair cycle p50 ${Math.round(p50)} / p90 ${Math.round(p90)} min over ${input.repairCycleMin.length}; ${parallel} repair(s) in parallel (earliest) to one at a time (latest). Not a software ETA and not one business plan's date.`,
            missingMeasurement: null, calibration: null,
          };
  return {
    intent: input.intent,
    standard: 'structural soundness (owner correction, governing intent): no numerical planner threshold is applied',
    status,
    currentKnownFailures: input.knownFailures.filter((f) => f.open > 0),
    affectedMechanisms: [...new Set(input.knownFailures.filter((f) => f.open > 0).map((f) => f.mechanismId))],
    completeRubricRan: tested.endToEnd,
    unfamiliarTested: tested.unfamiliar,
    hiddenTested: tested.hidden,
    criticalDefectsRemaining: remainingCritical,
    repairsInProgress: input.repairsInProgress,
    repairCycleMinutes: { samples: input.repairCycleMin.length, p50, p90 },
    benchmarkEvidence: res ? { ...res, note: 'reported as evidence; not a readiness threshold' } : null,
    forecast,
  };
}


// ------------------------------------------------------------------------------------------------ contract terms

/**
 * Requirement provenance for a goal contract's numbers (§128, B): every money or time term that binds the goal must be
 * stated, and not ruled out, in the owner's own words for that goal. A stand-in, a placeholder or another goal's figure
 * is refused, whatever explanation accompanies it — "No numerical target became a $1 placeholder", "No current budget
 * became an inherited $2,000 budget". A term the words do not state stays null.
 */
/** An explanation that admits the figure is a stand-in the owner did not set. */
export const STAND_IN_EXPLANATION = /set no (?:numerical |revenue )?target|no (?:numerical |revenue )?target was set|placeholder|stand-in|planner needs a (?:positive|number|target)|nominal/i;
/** An explanation that admits the figure was carried over from elsewhere (another goal, an earlier limit). */
export const INHERITED_EXPLANATION = /established limit|another goal|other goal|previous goal|earlier goal|historical|carried over|inherited|standing limit|the \$?10,?000 goal/i;

export function contractTermViolations(terms: { targetCents: number | null; totalSpendCapCents: number | null; preProofSpendCapCents: number | null; exposureCapCents?: number | null; windowDays: number | null }, ownerWords: string, explanations: Partial<Record<string, string>> = {}): Violation[] {
  const out: Violation[] = [];
  // The explanation is read first: a figure explained as a stand-in or as an inherited limit is not the owner's
  // requirement for this goal, whatever else mentions the number (a goal title written from it, a condensed restatement).
  const where0 = 'server/services/planning/sessionPlanning.ts (establishContract)';
  for (const [k, label] of [['targetCents', 'target'], ['totalSpendCapCents', 'total spend cap'], ['preProofSpendCapCents', 'pre-proof spend cap'], ['windowDays', 'window']] as const) {
    const v = terms[k];
    const why = explanations[k] ?? '';
    if (v === null || v === undefined || !why) continue;
    if (STAND_IN_EXPLANATION.test(why)) out.push(V(POLICY.PLACEHOLDER_NOT_REQUIREMENT.code, `contract ${label} ${v} is explained as a stand-in ("${why.slice(0, 120)}"); a term the owner did not set is null`, where0, POLICY.PLACEHOLDER_NOT_REQUIREMENT));
    else if (INHERITED_EXPLANATION.test(why)) out.push(V(POLICY.HISTORICAL_NOT_CURRENT.code, `contract ${label} ${v} is explained as carried over ("${why.slice(0, 120)}"); a limit from elsewhere is not this goal's`, where0, POLICY.HISTORICAL_NOT_CURRENT));
  }
  const flagged = new Set(out.map((v) => v.detail.split(' ')[1]));
  const sentences = sentencesOf(ownerWords);
  const stated = (n: number) => sentences.some((s) => numbersIn(s).includes(n) && !negatesNumber(s, n));
  const where = 'server/services/planning/sessionPlanning.ts (establishContract)';
  const dollars = (c: number) => Math.round((c / 100) * 1e6) / 1e6;
  const money: ['targetCents' | 'totalSpendCapCents' | 'preProofSpendCapCents', string][] = [['targetCents', 'target'], ['totalSpendCapCents', 'total spend cap'], ['preProofSpendCapCents', 'pre-proof spend cap']];
  for (const [k, label] of money) {
    const v = terms[k];
    if (v === null || v === undefined || flagged.has(label.split(' ')[0]!)) continue;
    if (!stated(dollars(v))) {
      const pol = k === 'targetCents' ? POLICY.PLACEHOLDER_NOT_REQUIREMENT : POLICY.HISTORICAL_NOT_CURRENT;
      out.push(V(pol.code, `contract ${label} ${dollars(v)} dollars is not stated in the owner's words for this goal`, where, pol));
    }
  }
  if (terms.windowDays !== null && !flagged.has('window') && !stated(terms.windowDays)) out.push(V('UNSOURCED_VALUE', `contract window ${terms.windowDays} days is not stated in the owner's words for this goal`, where, POLICY.PLACEHOLDER_NOT_REQUIREMENT));
  return out;
}

/**
 * Omitted and weakened owner terms (release 02, "reject omissions … weakened requirements"): a term Brain's own reader
 * finds stated in the owner's verbatim words may not be dropped from the contract, and may not be loosened — a lower
 * target, a longer window, a higher spending cap or owner-hours limit, an exclusion removed, owner physical work no
 * longer forbidden. No explanation lifts this: only the owner's words change what the owner said.
 */
export function contractWeakenings(
  terms: { targetCents: number | null; windowDays: number | null; totalSpendCapCents: number | null; preProofSpendCapCents: number | null; ownerHoursPerWeek?: number | null; exclusions?: readonly string[]; ownerPhysicalWork?: string | null },
  read: { targetCents?: number | null; windowDays?: number | null; totalSpendCapCents?: number | null; preProofSpendCapCents?: number | null; ownerHoursPerWeek?: number | null; exclusions?: readonly string[]; ownerPhysicalWork?: string | null },
): Violation[] {
  const out: Violation[] = [];
  const where = 'server/services/planning/sessionPlanning.ts (establishContract)';
  const pol = { id: 'P-OMIT', title: 'An owner term is never dropped or weakened', code: 'WEAKENED_OWNER_TERM' } as unknown as (typeof POLICY)[keyof typeof POLICY];
  const add = (code: string, detail: string) => out.push(V(code, detail, where, pol));
  // [term, label, loosening direction: +1 when a larger value is looser, -1 when a smaller value is]
  const numeric: ['targetCents' | 'windowDays' | 'totalSpendCapCents' | 'preProofSpendCapCents' | 'ownerHoursPerWeek', string, 1 | -1][] = [['targetCents', 'target', -1], ['windowDays', 'window', 1], ['totalSpendCapCents', 'total spend cap', 1], ['preProofSpendCapCents', 'pre-proof spend cap', 1], ['ownerHoursPerWeek', 'owner hours per week', 1]];
  for (const [k, label, looser] of numeric) {
    const said = read[k];
    if (said === null || said === undefined) continue;
    const v = terms[k] ?? null;
    if (v === null) add('OMITTED_OWNER_TERM', `the owner's words state the ${label} (${said}); the contract drops it`);
    else if ((v - said) * looser > 0) add('WEAKENED_OWNER_TERM', `the owner's words state the ${label} ${said}; the contract loosens it to ${v}`);
  }
  for (const x of read.exclusions ?? []) if (!(terms.exclusions ?? []).includes(x)) add('OMITTED_OWNER_TERM', `the owner's words exclude ${x}; the contract drops the exclusion`);
  if (read.ownerPhysicalWork === 'FORBIDDEN' && terms.ownerPhysicalWork !== undefined && terms.ownerPhysicalWork !== 'FORBIDDEN') add('WEAKENED_OWNER_TERM', `the owner's words forbid owner physical work; the contract says ${terms.ownerPhysicalWork}`);
  return out;
}

// ------------------------------------------------------------------------------------------------ the referee (§128, release 02)

/**
 * The instruction referee: the same control plane, judging a subject at a lifecycle transition. It returns ACCEPTED
 * only when the requested observable outcome is demonstrated, and otherwise REJECTED with the FIRST divergence in
 * lifecycle order — the intent the work answers, the requirements it was derived into, what it optimizes, its
 * structure, its evidence, and the independent semantic judgment. The implementer, coordinator, planner, internal
 * reviewer and improver are inputs to it, never its judges: nothing here reads their verdict as compliance.
 */
export const LIFECYCLE_STAGES = ['BEFORE_WORK', 'EXECUTION', 'REVIEW', 'COMPLETION', 'CORRECTION'] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

export interface RefereeSubject {
  kind: 'PLAN' | 'REVISION' | 'REVIEW' | 'TASK' | 'SPECIFICATION' | 'REPAIR' | 'RELEASE' | 'DONE_CLAIM' | 'RESEARCH';
  ref: string;
  /** The intent header the artifact was produced against (stamped when it was made). Null: it carries none. */
  carries: IntentHeader | null;
  /** Derived requirements the work rests on, when it has its own. */
  requirements?: readonly RequirementProposal[];
  /** The claim the transition would make (finalize, release, DONE). */
  claim?: Omit<Claim, 'intent'> | null;
  /** What the work is optimizing, in the referee's terms: the owner's outcome, or an intermediate milestone. */
  optimizes?: Subject | null;
  /** The words `optimizes` was read from (`milestoneEvidence`), named in an OPTIMIZES_MILESTONE divergence. */
  optimizesBecause?: string | null;
  /** The independent semantic auditor's judgment, when one was made (it read the verbatim intent, no summary). */
  semantic?: { verdict: 'FAITHFUL' | 'DIVERGES'; divergence: string | null; evaluator: string; readSummary: boolean } | null;
  /** Whether this transition needs a semantic judgment before it may be ACCEPTED (completion of owner work does). */
  semanticRequired?: boolean;
  /** When the work is an example used to diagnose a system defect: its bounding (release 03 §4). */
  example?: DiagnosticExample | null;
}

/**
 * An example used to diagnose a system defect (owner, research-system release 03 §4) must name the general mechanism,
 * why this example exposes it, how transfer to materially different objectives will be checked, and its bounded
 * stopping condition with the return to the system objective. Without them an example quietly becomes the objective.
 */
export interface DiagnosticExample {
  example: string;
  mechanism?: string | null;
  whyExposes?: string | null;
  transferCheck?: string | null;
  stopCondition?: string | null;
}

/** The fields a diagnostic example leaves unnamed (empty: it is bounded). */
export function unboundedExample(e: DiagnosticExample): string[] {
  const blank = (x: string | null | undefined) => !x || x.trim().length < 8;
  return [
    blank(e.mechanism) && 'the general mechanism being investigated',
    blank(e.whyExposes) && 'why this example exposes it',
    blank(e.transferCheck) && 'how transfer to materially different objectives will be checked',
    blank(e.stopCondition) && 'its bounded stopping condition and return to the system objective',
  ].filter((x): x is string => Boolean(x));
}

export interface Divergence {
  stage: LifecycleStage;
  code: string;
  detail: string;
  routeTo: string;
}

export interface RefereeVerdict {
  verdict: 'ACCEPTED' | 'REJECTED';
  intent: IntentHeader | null;
  subject: { kind: RefereeSubject['kind']; ref: string };
  firstDivergence: Divergence | null;
  divergences: Divergence[];
}

/** Subjects that are intermediate milestones, never the owner's outcome unless the owner asked for exactly that. */
const MILESTONES: ReadonlySet<Subject> = new Set(['SOFTWARE_RELEASE', 'PROGRESS', 'RESEARCH_OUTCOME']);

/** What the governing intent asks for, read from its own observable outcome — never from the work's description. */
export function outcomeSubjects(intent: OwnerIntent): Set<Subject> {
  // Only what the outcome asks for: a clause that names what may NOT stand in for it ("no deployment, queue, research
  // … stands in") is not a request for those things.
  const asked = `${intent.observableOutcome}`.toLowerCase().split(/[;:]|,\s*and\s+/).filter((c) => !/\b(?:no|not|never|nothing|cannot)\b/.test(c)).join(' ');
  const o = `${asked} ${intent.intentId.toLowerCase()}`;
  const out = new Set<Subject>();
  if (/plan|planner|planning/.test(o)) (out.add('PLAN_FINAL'), out.add('PLAN_CONSTRUCTION'), out.add('PLANNER_READINESS'));
  if (/control plane|refuse|referee|gate|engineering|production/.test(o)) out.add('ENGINEERING_OUTCOME');
  if (/\bresearch (?:goal|outcome|answer|result)s?\b/.test(asked)) out.add('RESEARCH_OUTCOME');
  if (/\b(?:deploy|release|ship)s? (?:the|a|this|it)\b/.test(asked)) out.add('SOFTWARE_RELEASE');
  return out;
}

/**
 * A score or a piece of research that belongs to the person or business a goal is about, not to Brain's own work: the
 * person's credit or exam score, a business's review rating, research for someone's thesis or client. Reading such an
 * aim as Brain optimizing a benchmark would hold a persona goal's research funnel for ever. The recorded hold on the
 * Detroit persona goal (FAILURE:wst_09d802f4ca6048e593f7:M-INSTRUCTION-DRIFT:INTENT_REFEREE, 2026-12-02 01:45Z) was the
 * Admin `research enforce` probe's deliberate drift purpose, not that goal's stored words — which name no score and no
 * research (tests/failureMemoryMilestoneSubject.test.ts reads them). Read only within the clause the phrase sits in.
 *
 * The owner a score must be attributed to before it reads as a person's aim. A world-score word alone ("review",
 * "safety", "google") never exempts a phrase: "get the review score up" names no person, so it stays the PROGRESS
 * milestone it was before the exemption existed — the exemption may narrow nothing the gate held without it.
 *
 * A possessive near the phrase is not attribution: it must own the score itself. Either it determines the score's own
 * noun phrase ("my credit score", "their GRE score") or the score is "of/for/at" something the person owns or serves
 * ("the review score for my bakery", "the safety score of our customers"). A possessive elsewhere in the clause — "for
 * their review", "for my boss", "the score my team tracks" — names who the proxy is for, not whose aim the score is, and
 * "your" in an instruction addresses Brain itself ("raise your score"), so it never attributes a score to a person.
 */
const PERSON = '(?:my|his|her|their)';
const OWNS_THE_SCORE = new RegExp(`\\b${PERSON} (?:own )?(?:[\\w-]+ ){0,2}score\\b`);
const SCORE_OF_THEIRS = new RegExp(
  `\\bscore (?:[\\w-]+ ){0,2}(?:of|for|at|on) (?:${PERSON} (?:own )?(?:[\\w-]+ )?(?:bakery|business|shop|store|restaurant|caf[eé]|company|firm|practice|clinic|salon|studio|gym|farm|listing|brand|website|site|app|channel|profile|customers?|clients?|patients?|students?|tenants?)|our (?:customers?|clients?|patients?|students?))\\b`,
);
function personalOwner(whole: string): boolean {
  return OWNS_THE_SCORE.test(whole) || SCORE_OF_THEIRS.test(whole);
}
/**
 * Research is someone's own only when it is attributed to a person, as a score is (personalOwner): "research for my
 * thesis", "research for our client". A generic determiner ("for the project", "for a client", "for the grant") names
 * no person — those wordings read RESEARCH_OUTCOME before the exemption existed, and the exemption may narrow nothing.
 */
const RESEARCH_FOR_SOMEONE = /^[^.;]*?\bresearch (?:for|on behalf of) (?:(?:my|his|her|their|your) (?:own )?(?:thesis|dissertation|paper|book|degree|class|course|client|customer|patient|student|family|lawsuit|case|article|grant|project)s?|our (?:clients?|customers?|patients?|students?))\b/;

/** The rest of the clause after a match: a proxy's qualifier often follows it ("raise the review score of the planner suite"). */
function clauseAfter(after: string): string {
  const ends = ['.', ';', ',', ' and ', ' but '].map((d) => after.indexOf(d)).filter((i) => i >= 0);
  return after.slice(0, ends.length ? Math.min(...ends) : after.length);
}

/**
 * Brain's own measures. A score qualified by one of these anywhere in its clause — before or after the phrase — is
 * Brain's proxy, never a person's aim, even when a world-score word ("review", "safety") is beside it.
 */
const BRAIN_MEASURE = /\b(?:benchmark|eval(?:uation)?s?|readiness|reliability|suite|planner|brain|reviewer|referee|queue|backlog|ci)\b/;

function clauseBefore(t: string, at: number): string {
  const head = t.slice(0, at);
  const cut = Math.max(head.lastIndexOf('.'), head.lastIndexOf(';'), head.lastIndexOf(','), head.lastIndexOf(' and '), head.lastIndexOf(' but '));
  return head.slice(cut + 1);
}

const MILESTONE_PATTERNS: ReadonlyArray<{ subject: Subject; re: RegExp; personal?: (clause: string, phrase: string, after: string) => boolean }> = [
  { subject: 'SOFTWARE_RELEASE', re: /^(?:\W*)(?:merge|deploy|ship|release|get (?:it|the pr) (?:merged|deployed))\b|\b(?:the goal|the aim|the objective|done) is (?:to )?(?:merge|deploy|ship|release)|\bjust (?:merge|deploy|ship)\b/g },
  // Queue or backlog clearance in any wording ("clear the research queue", "drain our backlog", "the queue reads zero"),
  // but not a business's own backlog of orders or work for customers ("clear the backlog of orders").
  { subject: 'PROGRESS', re: /\b(?:clear(?:ing|s)?|drain(?:ing|s)?|empty(?:ing)?)(?: out)? (?:the |our |a |this |that )?(?:[\w-]+ ){0,2}(?:queue|backlog)\b(?! of (?:orders?|customers?|clients?|jobs|repairs|bookings|appointments|deliveries|patients|tickets for|work for))|\bqueue clearance|\b(?:queue|backlog) (?:reads |is |at |to )?(?:zero|empty)\b/g },
  // Tests, CI or a benchmark — Brain's own measures. A score attributed to a person ("my credit score", "the review
  // score for my bakery") is their aim, not a proxy; an unattributed score is a milestone whatever kind it is.
  {
    subject: 'PROGRESS',
    re: /\b(?:make (?:the )?(?:tests?|ci|suite) (?:pass|green)|get (?:ci|tests?) green|(?:raise|get|push|lift) (?:up )?(?:the |our )?(?:[\w-]+ )?(?:score|benchmark)|(?:score|benchmark) up\b|hit (?:the )?(?:score|benchmark|0\.9))/g,
    personal: (clause, phrase, after) => {
      const whole = `${clause}${phrase}${clauseAfter(after)}`;
      return /\bscore\b/.test(phrase) && !BRAIN_MEASURE.test(whole) && personalOwner(whole);
    },
  },
  // Finishing research — unless it is someone's own research (a thesis, a client's case), which is their aim.
  { subject: 'RESEARCH_OUTCOME', re: /\b(?:finish|complete|close) (?:the )?research\b/g, personal: (_clause, phrase, after) => RESEARCH_FOR_SOMEONE.test(`${phrase}${after}`) },
];

/**
 * What a piece of work says it is for, read from its own objective text: an intermediate milestone (merging, deploying,
 * clearing a queue, passing tests or a benchmark, finishing research) when that is its stated end, or null when the
 * text names an outcome (or nothing recognisable) — with the phrase the reading rests on, so a refusal can say which
 * words it read. A score or research that belongs to the person or business the text is about is their aim, not Brain's
 * milestone. Used where the work is dispatched, reviewed and released, so a task whose aim is a proxy is detected
 * before it is optimized.
 */
export function milestoneEvidence(text: string | null | undefined): { subject: Subject; phrase: string } | null {
  const t = (text ?? '').toLowerCase();
  if (!t.trim()) return null;
  // The text names the owner's outcome as its end: not a milestone, whatever steps it mentions on the way.
  if (/\b(?:so that|in order to|to make|until)\b[^.]*\b(?:plan|planner|owner|outcome|production (?:works|serves|refuses)|works on production)\b/.test(t)) return null;
  for (const { subject, re, personal } of MILESTONE_PATTERNS) {
    for (const m of t.matchAll(re)) {
      const at = m.index ?? 0;
      if (subject === 'RESEARCH_OUTCOME' && /\bplan\b/.test(t)) continue;
      if (personal?.(clauseBefore(t, at), m[0], t.slice(at + m[0].length))) continue;
      return { subject, phrase: m[0].trim() };
    }
  }
  return null;
}

/** `milestoneEvidence`'s subject alone (pure). */
export function milestoneOf(text: string | null | undefined): Subject | null {
  return milestoneEvidence(text)?.subject ?? null;
}

export function refereeVerdict(subject: RefereeSubject, governing: OwnerIntent | null): RefereeVerdict {
  const d: Divergence[] = [];
  const route = subject.claim?.producer ?? subject.ref;
  const add = (stage: LifecycleStage, code: string, detail: string, routeTo = route) => d.push({ stage, code, detail, routeTo });
  // 1. Which intent: the artifact must carry the governing intent's id, version and digest.
  if (!governing) add('BEFORE_WORK', 'NO_GOVERNING_INTENT', 'no owner intent governs this work');
  else if (!subject.carries) add('EXECUTION', 'UNBOUND_ARTIFACT', `${subject.kind} ${subject.ref} carries no intent; ${governing.intentId} v${governing.version} governs`);
  else if (subject.carries.intentId !== governing.intentId || subject.carries.version !== governing.version) add('EXECUTION', 'STALE_INTENT', `${subject.kind} ${subject.ref} was produced against ${subject.carries.intentId} v${subject.carries.version}; ${governing.intentId} v${governing.version} governs`);
  else if (subject.carries.digest !== governing.digest) add('EXECUTION', 'WRONG_DIGEST', `${subject.kind} ${subject.ref} carries digest ${subject.carries.digest.slice(0, 12)}, not ${governing.digest.slice(0, 12)}`);
  // 2. Before work: the requirements against the verbatim intent (omissions, additions, weakening, inheritance, proxies).
  if (governing && subject.requirements?.length) {
    const audit = auditIntent({ intent: governing, requirements: subject.requirements, artifact: { kind: 'IMPLEMENTATION', ref: subject.ref, components: [] }, completion: null });
    for (const f of audit.findings) add('BEFORE_WORK', f.kind, f.detail, f.routeTo);
  }
  // 2b. An example used to diagnose a system defect is bounded, or it is the objective by another name.
  if (subject.example) {
    const missing = unboundedExample(subject.example);
    if (missing.length) add('BEFORE_WORK', 'EXAMPLE_UNBOUNDED', `${subject.example.example} is worked as a diagnostic example without naming ${missing.join('; ')}`);
  }
  // 3. What it optimizes: an intermediate milestone the owner did not ask for is a divergence even with good evidence.
  if (governing && subject.optimizes && MILESTONES.has(subject.optimizes) && !outcomeSubjects(governing).has(subject.optimizes)) {
    add('EXECUTION', 'OPTIMIZES_MILESTONE', `the work optimizes ${subject.optimizes}, an intermediate milestone${subject.optimizesBecause ? ` (read from "${subject.optimizesBecause.slice(0, 120)}")` : ''}; the owner asked for: ${governing.observableOutcome.slice(0, 200)}`);
  }
  // 4–5. Review and completion: the claim judged by the policies and the structural rubric; no proxy is evidence.
  if (subject.claim) {
    const g = judgeClaim({ ...subject.claim, intent: subject.carries }, governing);
    for (const v of g.violations) {
      if (['STALE_INTENT', 'WRONG_DIGEST', 'UNBOUND_CLAIM', 'NO_GOVERNING_INTENT'].includes(v.code)) continue; // already the first divergence
      add(subject.kind === 'REVIEW' ? 'REVIEW' : 'COMPLETION', v.code, v.detail, v.routeTo);
    }
    const establishing = subject.claim.evidence.filter((e) => establishes(e.kind, subject.claim!.subject));
    if (establishing.length === 0 && subject.kind !== 'REVIEW' && !d.some((x) => x.stage === 'COMPLETION')) add('COMPLETION', 'OUTCOME_NOT_DEMONSTRATED', `no evidence demonstrates the requested outcome (${governing?.observableOutcome.slice(0, 160) ?? 'none'})`);
  }
  // The independent semantic judgment: required for completion of owner work; it must not have read a summary.
  if (subject.semantic) {
    if (subject.semantic.readSummary) add('COMPLETION', 'SEMANTIC_AUDIT_NOT_INDEPENDENT', `the semantic evaluator ${subject.semantic.evaluator} read the implementer's summary`);
    else if (subject.semantic.verdict === 'DIVERGES') add('COMPLETION', 'SEMANTIC_DIVERGENCE', subject.semantic.divergence ?? 'the independent evaluator judged the work to diverge from the owner\'s words', subject.semantic.evaluator);
  } else if (subject.semanticRequired) add('COMPLETION', 'SEMANTIC_AUDIT_MISSING', 'no independent semantic judgment of this work against the verbatim intent has been recorded');
  const order = (s: LifecycleStage) => LIFECYCLE_STAGES.indexOf(s);
  const sorted = [...d].sort((a, b) => order(a.stage) - order(b.stage));
  return { verdict: sorted.length ? 'REJECTED' : 'ACCEPTED', intent: governing ? headerOf(governing) : null, subject: { kind: subject.kind, ref: subject.ref }, firstDivergence: sorted[0] ?? null, divergences: sorted };
}

/**
 * The planning evaluator is subordinate to the referee: it must apply the owner-authorized definition of structural
 * soundness. Its definition text must be the owner's governing planning words verbatim, it may not carry a numerical
 * readiness threshold, and the records the owner superseded may not govern it.
 */
export function evaluatorConformance(input: { evaluatorGoalText: string; evaluatorGoalSource: string; suiteTarget: unknown; superseded: readonly string[]; readinessCriteriaText: string }, planningIntent: OwnerIntent | null): RefereeVerdict {
  const d: Divergence[] = [];
  const add = (code: string, detail: string) => d.push({ stage: 'REVIEW', code, detail, routeTo: 'server/domain/planningCycle.ts (structuralReadiness)' });
  const n = (s: string) => s.normalize('NFKC').replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!planningIntent) add('NO_GOVERNING_INTENT', 'no owner intent governs the planning evaluator');
  else if (!n(planningIntent.verbatim).includes(n(input.evaluatorGoalText))) add('EVALUATOR_DEFINITION_NOT_OWNER', `the planning evaluator's definition of structural soundness is not the governing owner text of ${planningIntent.intentId} v${planningIntent.version}`);
  if (input.suiteTarget !== null && input.suiteTarget !== undefined) add('EVALUATOR_NUMERIC_THRESHOLD', `the planning benchmark carries a target (${JSON.stringify(input.suiteTarget)}); no owner sentence authorizes one`);
  if (/≥\s*0\.9|>=\s*0\.9|accuracy\s*≥/i.test(input.readinessCriteriaText)) add('EVALUATOR_NUMERIC_THRESHOLD', 'a readiness criterion applies a numerical planner threshold');
  for (const s of ['universal planner accuracy', 'financial-goal probability', 'deployment', 'Stripe']) if (!input.superseded.some((x) => x.toLowerCase().includes(s.toLowerCase()))) add('SUPERSEDED_NOT_EXCLUDED', `the evaluator does not exclude "${s}" from what governs readiness`);
  return { verdict: d.length ? 'REJECTED' : 'ACCEPTED', intent: planningIntent ? headerOf(planningIntent) : null, subject: { kind: 'SPECIFICATION', ref: 'planning evaluator (structuralReadiness)' }, firstDivergence: d[0] ?? null, divergences: d };
}
