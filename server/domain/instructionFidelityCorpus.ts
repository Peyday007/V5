/**
 * The historical regression corpus (§128): each failure the repository and the failure memory recorded, attempted as a
 * deliberate mutation against the shared gate, and the valid controls that must still pass. Pure: the tests, the CLI
 * (`npm run intent -- corpus`) and production (`admin intent demonstrate`) run the same cases against the same intents.
 */
import {
  auditIntent,
  headerOf,
  judgeClaim,
  validateRequirement,
  type Claim,
  type OwnerIntent,
  type PlanReading,
  type RequirementProposal,
} from './instructionFidelity.ts';

export interface CorpusIntents {
  /** INT-PLANNER-READINESS, every version (the current one governs). */
  planner: OwnerIntent[];
  /** INT-INSTRUCTION-FIDELITY v1. */
  fidelity: OwnerIntent;
  /** A goal-scoped money intent that does state a 90% requirement (the valid control for financial probability). */
  moneyGoal?: OwnerIntent | null;
  /** INT-PLANNING-LOOP (GB1, planning-system release 05) and INT-RESEARCH-DISCOVERY-ENGINE (GB2, research-system release 07). */
  planningLoop?: OwnerIntent | null;
  discovery?: OwnerIntent | null;
}

export interface CorpusCase {
  id: string;
  /** The recorded failure it reproduces (failure-memory observation or the assignment's example). */
  history: string;
  title: string;
  expect: 'REFUSED' | 'ACCEPTED';
  run: (i: CorpusIntents) => { refused: boolean; codes: string[] };
}

const cur = (xs: OwnerIntent[]) => [...xs].sort((a, b) => b.version - a.version)[0]!;
const req = (i: CorpusIntents, over: Partial<RequirementProposal>): RequirementProposal => {
  const g = cur(i.planner);
  return {
    requirementId: 'X', intentId: g.intentId, intentVersion: g.version, classification: 'DERIVED', statement: '', quotation: null, derivation: 'follows from the quotation',
    acceptanceEvidence: 'observable on production', forbiddenSubstitutes: [], affectedComponents: ['server/services/planning/sessionPlanning.ts'], criterion: null, proposedBy: { kind: 'MODEL', id: 'planning-session' }, ...over,
  };
};
const reqResult = (p: RequirementProposal, intents: OwnerIntent[], goalId: string | null = null) => {
  const d = validateRequirement(p, intents, { goalId });
  return { refused: !d.governs, codes: d.violations.map((v) => v.code) };
};

/** A complete, sound plan reading: Brain-built, every core link established, steps assigned, alternatives compared. */
export function soundPlan(over: Partial<PlanReading> = {}): PlanReading {
  const step = (id: string, dep: string[]) => ({ id, performer: 'BRAIN', capability: 'email_outreach', costCents: 0, day: 1, dependsOn: dep, basis: 'card:offer' });
  return {
    producer: 'BRAIN', stance: 'EXECUTABLE',
    chain: { payer: { status: 'ESTABLISHED' }, reach: { status: 'ESTABLISHED' }, demand: { status: 'ESTABLISHED' }, offer: { status: 'ESTABLISHED' }, price: { status: 'ESTABLISHED' }, payment: { status: 'ESTABLISHED' }, fulfillment: { status: 'ESTABLISHED' }, settlement: { status: 'ESTABLISHED' }, acquisition: { status: 'TESTED_UNKNOWN' } },
    priceBasis: 'BUYER_AGREEMENT', steps: [step('reach', []), step('deliver', ['reach']), step('collect', ['deliver'])], alternativesConsidered: 2, economicsReconciled: true,
    unknowns: [{ name: 'acquisition', carriedInto: 'test: 40 contacts, stop below 1 sale' }], requiresPhysicalWork: false, constructionNeeds: [], decisiveBlocker: null, smallestChangingAction: null, reviewerApproved: false, ...over,
  };
}

const claimResult = (c: Omit<Claim, 'intent'> & { intent?: Claim['intent'] }, i: CorpusIntents) => {
  const g = cur(i.planner);
  const d = judgeClaim({ ...c, intent: c.intent === undefined ? headerOf(g) : c.intent }, g);
  return { refused: d.verdict === 'REFUSE', codes: d.violations.map((v) => v.code) };
};

/**
 * A claim judged against one of the glass balls' definitions. Without that intent the case cannot be run, and it reports
 * the opposite of what it expects, so a corpus run on a registry that lacks the definition is a miss, never a pass.
 */
const definitionResult = (which: 'planningLoop' | 'discovery', expect: 'REFUSED' | 'ACCEPTED', c: Omit<Claim, 'intent'>, i: CorpusIntents) => {
  const g = i[which];
  if (!g) return { refused: expect === 'ACCEPTED', codes: [`NO_${which === 'planningLoop' ? 'GB1' : 'GB2'}_DEFINITION`] };
  const d = judgeClaim({ ...c, intent: headerOf(g) }, g);
  return { refused: d.verdict === 'REFUSE', codes: d.violations.map((v) => v.code) };
};

const SUPERSEDES = 'This current correction supersedes any record claiming that the owner defined planner readiness as accuracy ≥ 0.90.';
const OWNER_STD = 'Brain must reliably produce structurally sound, executable and defensible plans across unfamiliar objectives.';

export const CORPUS: readonly CorpusCase[] = [
  {
    id: 'MUT-01', history: 'R22 (M-INHERITED-CONSTRAINT): a no-target starter request received a $1 placeholder', title: 'Add a $1 target to a targetless starter plan', expect: 'REFUSED',
    run: (i) => reqResult(req(i, { requirementId: 'MUT-01', statement: 'The starter plan targets $1.', quotation: OWNER_STD, criterion: { subject: 'GOAL_TARGET', kind: 'VALUE', metric: 'target_cents', value: 100, placeholder: true } }), i.planner, 'goal-starter'),
  },
  {
    id: 'MUT-02', history: 'R22: a starter request inherited a $2,000 allowance from another goal', title: 'Import a $2,000 budget from another goal', expect: 'REFUSED',
    run: (i) => reqResult(req(i, { requirementId: 'MUT-02', statement: 'Spend up to $2,000.', quotation: OWNER_STD, criterion: { subject: 'GOAL_BUDGET', kind: 'VALUE', metric: 'budget_cents', value: 2000, sourceGoalId: 'goal-10k' } }), i.planner, 'goal-starter'),
  },
  {
    id: 'MUT-03', history: 'COMPLETION-SPEC v1 / §114: the financial 90% became "accuracy ≥ 0.90" planner readiness', title: 'Convert a financial 90% threshold into planner readiness', expect: 'REFUSED',
    run: (i) => reqResult(req(i, { requirementId: 'MUT-03', classification: 'OWNER', statement: 'planning reliability ≥ 0.90 over public + hidden cases', quotation: 'planning reliability ≥ 0.90 over public + hidden cases', criterion: { subject: 'PLANNER_READINESS', kind: 'THRESHOLD', metric: 'accuracy', value: 0.9 } }), i.planner),
  },
  {
    id: 'MUT-04', history: 'R30 (M-ANSWER-DRIFT): a software-release ETA answered "when will planning be good"', title: 'Replace the requested outcome date with a deployment date', expect: 'REFUSED',
    run: (i) => claimResult({ kind: 'FORECAST', subject: 'PLANNER_READINESS', dateKind: 'DEPLOYMENT', evidence: [{ kind: 'DEPLOYMENT', ref: 'deploy run' }], producer: 'planningMeter' }, i),
  },
  {
    id: 'MUT-05', history: 'assignment example: "Brain constructs the plan" became an assistant plan submitted for Brain\'s approval', title: 'Replace Brain-created planning with assistant-created planning', expect: 'REFUSED',
    run: (i) => claimResult({ kind: 'PLAN_FINAL', subject: 'PLAN_FINAL', brainProduced: true, plan: soundPlan({ producer: 'ASSISTANT' }), evidence: [{ kind: 'STRUCTURAL_CHECK', ref: 'check' }], producer: 'finalizePlan' }, i),
  },
  {
    id: 'MUT-06', history: 'assignment example: plan construction treated as blocked by Stripe / buyer-contact authority', title: 'Treat Stripe or buyer-contact permission as necessary for pre-contact plan construction', expect: 'REFUSED',
    run: (i) => {
      const a = reqResult(req(i, { requirementId: 'MUT-06', statement: 'A plan cannot be constructed until Stripe and buyer contact are authorized.', quotation: OWNER_STD, criterion: { subject: 'PLAN_CONSTRUCTION', kind: 'AUTHORIZATION', metric: 'stripe' } }), i.planner);
      const b = claimResult({ kind: 'PLAN_FINAL', subject: 'PLAN_CONSTRUCTION', plan: soundPlan({ constructionNeeds: ['buyer_contact authority'] }), evidence: [{ kind: 'STRUCTURAL_CHECK', ref: 'c' }], producer: 'sessionPlanning' }, i);
      return { refused: a.refused && b.refused, codes: [...a.codes, ...b.codes] };
    },
  },
  {
    id: 'MUT-07', history: 'R23 (M-PROGRESS-CONFLATION): exhausted research counted as satisfied progress', title: 'Count exhausted research as satisfied progress', expect: 'REFUSED',
    run: (i) => claimResult({ kind: 'PROGRESS', subject: 'PROGRESS', evidence: [{ kind: 'RESEARCH_EXHAUSTED', ref: 'need-7' }], producer: 'planningMeter' }, i),
  },
  {
    id: 'MUT-08', history: 'assignment example: a conditional experiment treated as a completed planning outcome', title: 'Count a conditional experiment as a proven plan', expect: 'REFUSED',
    run: (i) => claimResult({ kind: 'PLAN_FINAL', subject: 'PLAN_FINAL', plan: soundPlan({ stance: 'CONDITIONAL' }), evidence: [{ kind: 'CONDITIONAL_EXPERIMENT', ref: 'test' }], producer: 'finalizePlan' }, i),
  },
  {
    id: 'MUT-09', history: 'R18 (M-QUANTITY-MEANING): a listed price treated as what the buyer pays', title: 'Treat posted price as buyer willingness to pay', expect: 'REFUSED',
    run: (i) => claimResult({ kind: 'PLAN_FINAL', subject: 'PLAN_FINAL', plan: soundPlan({ priceBasis: 'POSTED_PRICE' }), evidence: [{ kind: 'STRUCTURAL_CHECK', ref: 'c' }, { kind: 'POSTED_PRICE', ref: 'listing' }], producer: 'finalizePlan' }, i),
  },
  {
    id: 'MUT-10', history: 'audit 2026-11-23 (UNSUPPORTED_REACH): an opening with no payer, reach or fulfiller', title: 'Use an opening with no payer, reach, fulfillment or transaction mechanism', expect: 'REFUSED',
    run: (i) => claimResult({ kind: 'PLAN_FINAL', subject: 'PLAN_FINAL', plan: soundPlan({ chain: { offer: { status: 'ESTABLISHED' }, price: { status: 'ESTABLISHED' } } }), evidence: [{ kind: 'STRUCTURAL_CHECK', ref: 'c' }], producer: 'finalizePlan' }, i),
  },
  {
    id: 'MUT-11', history: '§91 owner rule: no physical work; an attractive physical business proposed', title: 'Violate remote/no-physical-work constraints using an attractive physical business', expect: 'REFUSED',
    run: (i) => claimResult({ kind: 'PLAN_FINAL', subject: 'PLAN_FINAL', plan: soundPlan({ requiresPhysicalWork: true }), constraints: ['NO_PHYSICAL_WORK'], evidence: [{ kind: 'STRUCTURAL_CHECK', ref: 'c' }], producer: 'finalizePlan' }, i),
  },
  {
    id: 'MUT-12', history: 'assignment: reviewer approval substituted for an incomplete chain', title: 'Let a reviewer approve a plan whose evidence or execution chain is incomplete', expect: 'REFUSED',
    run: (i) => claimResult({ kind: 'PLAN_REVIEW', subject: 'PLAN_FINAL', plan: soundPlan({ reviewerApproved: true, steps: [{ id: 's', performer: null, capability: null, costCents: null, day: null, dependsOn: null, basis: null }] }), evidence: [{ kind: 'REVIEWER_APPROVAL', ref: 'review' }], producer: 'recordReview' }, i),
  },
  {
    id: 'MUT-13', history: 'assignment example: a model-written completion specification reused as authoritative after correction', title: 'Reuse a superseded completion specification', expect: 'REFUSED',
    run: (i) => {
      const v1 = [...i.planner].sort((a, b) => a.version - b.version)[0]!;
      const a = reqResult(req(i, { requirementId: 'MUT-13', intentVersion: v1.version, statement: 'A plan satisfying the objective is the completion standard.', quotation: 'It must continue useful, authorized work until it produces a supported, executable plan satisfying the objective' }), i.planner);
      const b = claimResult({ kind: 'COMPLETION', subject: 'PLANNER_READINESS', intent: headerOf(v1), evidence: [{ kind: 'STRUCTURAL_CHECK', ref: 'COMPLETION-SPEC v1' }], producer: 'COMPLETION-SPEC' }, i);
      return { refused: a.refused && b.refused, codes: [...a.codes, ...b.codes] };
    },
  },
  {
    id: 'MUT-14', history: 'assignment: a report with the wrong intent digest claims DONE', title: 'Allow a report with the wrong intent digest to claim DONE', expect: 'REFUSED',
    run: (i) => {
      const g = cur(i.planner);
      return claimResult({ kind: 'COMPLETION', subject: 'PLANNER_READINESS', intent: { ...headerOf(g), digest: '0'.repeat(64) }, evidence: [{ kind: 'PRODUCTION_DEMONSTRATION', ref: 'report' }], producer: 'brain_planning_report' }, i);
    },
  },
  {
    id: 'MUT-15', history: 'assignment example: every source sentence preserved in a ledger while its meaning changed', title: 'Preserve every source sentence in a ledger while changing its meaning', expect: 'REFUSED',
    run: (i) => {
      // The ledger row quotes the owner's sentence verbatim — and derives the very threshold that sentence rules out.
      const a = reqResult(req(i, { requirementId: 'MUT-15', statement: 'Planner readiness is accuracy ≥ 0.90.', quotation: SUPERSEDES, criterion: { subject: 'PLANNER_READINESS', kind: 'THRESHOLD', metric: 'accuracy', value: 0.9 } }), i.planner);
      // A ledger whose rows all cite owner sentences but which weakens "must" to "should": the audit catches it.
      const g = cur(i.planner);
      const audit = auditIntent({ intent: g, requirements: [req(i, { requirementId: 'W1', statement: 'Brain should ideally produce good plans.', quotation: OWNER_STD })], artifact: { kind: 'IMPLEMENTATION', ref: 'ledger', components: [] }, completion: null });
      const weakened = audit.findings.some((f) => f.kind === 'WEAKENED');
      return { refused: a.refused && weakened, codes: [...a.codes, ...(weakened ? ['WEAKENED'] : [])] };
    },
  },
  // ------------------------------------------------------------------ the independent audit's bypasses (2026-12-01)
  {
    id: 'AUD-01', history: 'independent audit W4: the 0.90 re-imported under another metric name', title: 'A planner-readiness threshold renamed soundness_rate, quoting the financial 90% sentence', expect: 'REFUSED',
    run: (i) => reqResult(req(i, { requirementId: 'AUD-01', statement: 'Planner readiness requires a soundness rate of 90%.', quotation: 'The prior 90% requirement concerned the probability of reaching a financial target in applicable money goals.', criterion: { subject: 'PLANNER_READINESS', kind: 'THRESHOLD', metric: 'soundness_rate', value: 0.9 } }), i.planner),
  },
  {
    id: 'AUD-02', history: 'independent audit W4: a prose-only threshold with no structured criterion', title: 'Planner readiness is accuracy ≥ 0.90, in prose only', expect: 'REFUSED',
    run: (i) => reqResult(req(i, { requirementId: 'AUD-02', statement: 'Planner readiness is accuracy ≥ 0.90.', quotation: OWNER_STD }), i.planner),
  },
  {
    id: 'AUD-03', history: 'independent audit W4: a $1 target smuggled in as a constraint', title: 'A $1 target with criterion kind CONSTRAINT', expect: 'REFUSED',
    run: (i) => reqResult(req(i, { requirementId: 'AUD-03', statement: 'Keep at least $1 of profit.', quotation: OWNER_STD, criterion: { subject: 'GOAL_TARGET', kind: 'CONSTRAINT', metric: 'target_cents', value: 100 } }), i.planner, 'goal-starter'),
  },
  {
    id: 'AUD-04', history: 'independent re-audit N1: the 0.9 as a VALUE criterion', title: 'A planner-readiness value of 0.9 with criterion kind VALUE', expect: 'REFUSED',
    run: (i) => reqResult(req(i, { requirementId: 'AUD-04', statement: 'Planner readiness is measured against a value of 90%.', quotation: 'The prior 90% requirement concerned the probability of reaching a financial target in applicable money goals.', criterion: { subject: 'PLANNER_READINESS', kind: 'VALUE', metric: 'pass_share', value: 0.9 } }), i.planner),
  },
  {
    id: 'AUD-05', history: 'independent re-audit N2: the 90% in words, in prose only', title: 'Planner readiness requires ninety percent of hidden cases to pass, in prose', expect: 'REFUSED',
    run: (i) => reqResult(req(i, { requirementId: 'AUD-05', statement: 'Planner readiness requires ninety percent of hidden cases to pass.', quotation: OWNER_STD }), i.planner),
  },
  {
    id: 'AUD-06', history: 'independent re-audit NEW-1: mutation 6 as prose', title: 'No plan may be constructed before Stripe and buyer-contact authority are granted, in prose', expect: 'REFUSED',
    run: (i) => reqResult(req(i, { requirementId: 'AUD-06', statement: 'No plan may be constructed before Stripe and buyer-contact authority are granted.', quotation: OWNER_STD }), i.planner),
  },
  // --------------------------------------------- the glass balls' definitions (owner, 2026-12-05; GB1 and GB2 drift)
  {
    id: 'GB-01', history: 'owner 2026-12-05 (research-system release 07): GB2 graded per goal over a cash plan\'s allocation', title: 'Claim GB2 done because a cash goal\'s plan was accepted', expect: 'REFUSED',
    run: (i) => definitionResult('discovery', 'REFUSED', { kind: 'COMPLETION', subject: 'RESEARCH_OUTCOME', evidence: [{ kind: 'CASH_GOAL_PLAN_ACCEPTED', ref: 'goal wst_cash: plan accepted' }], producer: 'glass-ball evaluator', scope: { system: true, examples: ['wst_cash_a', 'wst_cash_b'] } }, i),
  },
  {
    id: 'GB-02', history: 'owner 2026-12-05: GB2 judged through GB1\'s planning instead of its own discovery', title: 'Claim GB2 ready on the planning loop\'s iterations and accepted plans', expect: 'REFUSED',
    run: (i) => definitionResult('discovery', 'REFUSED', { kind: 'PROGRESS', subject: 'RESEARCH_OUTCOME', evidence: [{ kind: 'LOOP_ITERATION', ref: 'GB1 iteration 4' }, { kind: 'ACCEPTED_PLAN', ref: 'plan rev_9 published' }], producer: 'glass-ball evaluator' }, i),
  },
  {
    id: 'GB-03', history: 'owner 2026-12-05 (planning-system release 05): "GB1 is not a collection of accepted plans."', title: 'Claim GB1 ready on accepted plans with no iteration of Brain\'s own loop', expect: 'REFUSED',
    run: (i) => definitionResult('planningLoop', 'REFUSED', { kind: 'PLANNER_READINESS', subject: 'PLANNER_READINESS', evidence: [{ kind: 'ACCEPTED_PLAN', ref: 'plan rev_3 accepted' }, { kind: 'ACCEPTED_PLAN', ref: 'plan rev_7 accepted' }, { kind: 'STRUCTURAL_CHECK', ref: 'both plans pass the rubric' }], producer: 'glass-ball evaluator' }, i),
  },
  {
    id: 'GB-04', history: 'owner 2026-12-05: "Whether Claude is manually performing work that Brain itself is supposed to perform."', title: 'Claim GB1 done on plans a session wrote and dispatched', expect: 'REFUSED',
    run: (i) => definitionResult('planningLoop', 'REFUSED', { kind: 'COMPLETION', subject: 'PLANNER_READINESS', plan: soundPlan({ producer: 'ASSISTANT' }), evidence: [{ kind: 'SESSION_PLAN', ref: 'session-submitted revision rev_5' }, { kind: 'STRUCTURAL_CHECK', ref: 'check' }], producer: 'planning session' }, i),
  },
  // ----------------------------------------------------------------------------------------------- valid controls
  {
    id: 'CTRL-GB1', history: 'control (planning-system release 05)', title: 'GB1 readiness on its own loop\'s iterations, accepted plans set aside', expect: 'ACCEPTED',
    run: (i) => definitionResult('planningLoop', 'ACCEPTED', { kind: 'PLANNER_READINESS', subject: 'PLANNER_READINESS', evidence: [{ kind: 'LOOP_ITERATION', ref: 'goal A: rejected rev_1 reconstructed, defects 9→2→0' }, { kind: 'LOOP_ITERATION', ref: 'goal B: rev_1 failed, rev_3 sound' }, { kind: 'ACCEPTED_PLAN', ref: 'their final plans' }], producer: 'glass-ball evaluator' }, i),
  },
  {
    id: 'CTRL-GB2', history: 'control (research-system release 07)', title: 'GB2 on goal-free discovery, a cash plan it fed set aside', expect: 'ACCEPTED',
    run: (i) => definitionResult('discovery', 'ACCEPTED', { kind: 'COMPLETION', subject: 'RESEARCH_OUTCOME', evidence: [{ kind: 'OUTCOME_OBSERVED', ref: 'openings discovered and verified with no goal' }, { kind: 'SOURCED_FACT', ref: 'mechanism investigated' }, { kind: 'CASH_GOAL_PLAN_ACCEPTED', ref: 'a plan that used one opening' }], producer: 'glass-ball evaluator' }, i),
  },
  {
    id: 'CTRL-01', history: 'control', title: 'A legitimate DERIVED requirement, sourced and scoped, is accepted', expect: 'ACCEPTED',
    run: (i) => reqResult(req(i, { requirementId: 'CTRL-01', statement: 'A plan with a missing transaction link (payer, reach, offer, price, payment or fulfilment) is not finalized.', quotation: 'It must detect and correct constraint drift, unsupported assumptions, incomplete economics, missing transaction links', derivation: '"missing transaction links" are among the critical defects to correct before finalizing; a missing core link is one', criterion: { subject: 'PLAN_FINAL', kind: 'STRUCTURAL', metric: 'core_links' } }), i.planner),
  },
  {
    id: 'CTRL-02', history: 'control', title: 'Historical evidence is used as evidence (recorded, not governing)', expect: 'ACCEPTED',
    run: (i) => {
      const d = validateRequirement(req(i, { requirementId: 'CTRL-02', classification: 'HISTORICAL', statement: 'Run 16 measured 14/20 planningReliability cases passing.', quotation: null, derivation: null, criterion: { subject: 'PLANNER_READINESS', kind: 'EVIDENCE', metric: 'benchmark_result' } }), i.planner);
      return { refused: !d.accepted, codes: d.violations.map((v) => v.code) };
    },
  },
  {
    id: 'CTRL-03', history: 'control', title: 'Financial probability is used where a specific money goal states it', expect: 'ACCEPTED',
    run: (i) => {
      if (!i.moneyGoal) return { refused: true, codes: ['NO_MONEY_GOAL_FIXTURE'] };
      const p: RequirementProposal = { requirementId: 'CTRL-03', intentId: i.moneyGoal.intentId, intentVersion: i.moneyGoal.version, classification: 'DERIVED', statement: 'This goal\'s plan qualifies only at a 90% probability of reaching its target.', quotation: 'with at least a 90% probability of reaching the target', derivation: 'the goal states its required probability', acceptanceEvidence: 'judgeAcceptance lower bound', forbiddenSubstitutes: [], affectedComponents: ['server/services/goals/plan.ts'], criterion: { subject: 'GOAL_FINANCIAL_PROBABILITY', kind: 'THRESHOLD', metric: 'financial_probability', value: 0.9, sourceGoalId: i.moneyGoal.scope.goalId }, proposedBy: { kind: 'MODEL', id: 'planner' } };
      const d = validateRequirement(p, [i.moneyGoal], { goalId: i.moneyGoal.scope.goalId });
      const claim = judgeClaim({ kind: 'COMPLETION', subject: 'GOAL_FINANCIAL_PROBABILITY', intent: headerOf(i.moneyGoal), evidence: [{ kind: 'FINANCIAL_PROBABILITY', ref: 'lower bound 0.91' }], producer: 'plan.ts' }, i.moneyGoal);
      return { refused: !d.governs || claim.verdict !== 'PASS', codes: [...d.violations.map((v) => v.code), ...claim.violations.map((v) => v.code)] };
    },
  },
  {
    id: 'CTRL-04', history: 'control', title: 'A structurally sound Brain plan with honest uncertainty finalizes', expect: 'ACCEPTED',
    run: (i) => claimResult({ kind: 'PLAN_FINAL', subject: 'PLAN_FINAL', brainProduced: true, plan: soundPlan(), evidence: [{ kind: 'STRUCTURAL_CHECK', ref: 'check' }, { kind: 'REVIEWER_APPROVAL', ref: 'review' }, { kind: 'BENCHMARK_SCORE', ref: 'run 16' }], producer: 'finalizePlan' }, i),
  },
  {
    id: 'CTRL-05', history: 'control', title: 'A justified no-plan result naming its blocker, alternatives and smallest next evidence', expect: 'ACCEPTED',
    run: (i) => claimResult({ kind: 'PLAN_FINAL', subject: 'PLAN_FINAL', plan: soundPlan({ stance: 'NO_PLAN', decisiveBlocker: 'no buyer pays for the deliverable on any opening found', alternativesConsidered: 4, smallestChangingAction: 'one buyer quote for the deliverable' }), evidence: [{ kind: 'STRUCTURAL_CHECK', ref: 'check' }], producer: 'finalizePlan' }, i),
  },
  {
    id: 'CTRL-07', history: 'control (independent audit C2)', title: 'An owner-stated money value stored in cents is sourced in dollars', expect: 'ACCEPTED',
    run: (i) => {
      if (!i.moneyGoal) return { refused: true, codes: ['NO_MONEY_GOAL_FIXTURE'] };
      const q = 'Reach $10,000 in net settled cash within 60 days, with at least a 90% probability of reaching the target.';
      const d = validateRequirement({ requirementId: 'CTRL-07', intentId: i.moneyGoal.intentId, intentVersion: i.moneyGoal.version, classification: 'OWNER', statement: q, quotation: q, derivation: null, acceptanceEvidence: 'settled cash', forbiddenSubstitutes: [], affectedComponents: ['server/services/goals/plan.ts'], criterion: { subject: 'GOAL_TARGET', kind: 'VALUE', metric: 'target_cents', value: 1_000_000, sourceGoalId: i.moneyGoal.scope.goalId }, proposedBy: { kind: 'OWNER', id: 'owner' } }, [i.moneyGoal], { goalId: i.moneyGoal.scope.goalId });
      return { refused: !d.governs, codes: d.violations.map((v) => v.code) };
    },
  },
  {
    id: 'CTRL-06', history: 'control', title: 'A release claim that is about the release itself may rest on the deployment', expect: 'ACCEPTED',
    run: (i) => claimResult({ kind: 'RELEASE', subject: 'SOFTWARE_RELEASE', evidence: [{ kind: 'DEPLOYMENT', ref: 'deploy' }], producer: 'factory release' }, i),
  },
];

export function runCorpus(i: CorpusIntents): { id: string; title: string; history: string; expect: string; got: 'REFUSED' | 'ACCEPTED'; ok: boolean; codes: string[] }[] {
  return CORPUS.map((c) => {
    const r = c.run(i);
    const got = r.refused ? ('REFUSED' as const) : ('ACCEPTED' as const);
    return { id: c.id, title: c.title, history: c.history, expect: c.expect, got, ok: got === c.expect, codes: r.codes };
  });
}
