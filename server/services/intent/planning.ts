/**
 * The planning cycle's reading for the instruction-fidelity gate (§128): a stored plan revision, read from its own
 * structured fields (never its prose), as the `PlanReading` the owner's twelve structural-soundness rules judge.
 *
 * Producer: a revision submitted by a session (an app-hosted assistant or a model) is ASSISTANT-authored even though
 * Brain checks it; only the operator's own planner is BRAIN. A final plan says which, and never claims Brain built
 * what an assistant wrote ("An assistant-authored plan is not Brain-produced merely because Brain checks it.").
 */
import type { ChainLink, Claim, EvidenceKind, LinkStatus, PlanReading } from '../../domain/instructionFidelity.ts';
import type { GoalContract, PlanRevision } from '../../domain/sessionPlanning.ts';
import { stepIsPhysicalWork } from '../../domain/sessionPlanning.ts';

/** Brain's chain links → the owner's transaction chain. */
const LINK_MAP: Record<string, ChainLink[]> = {
  REACHABLE_BUYER: ['payer', 'reach'],
  CURRENT_DEMAND: ['demand'],
  OFFER_AND_PRICE: ['offer', 'price'],
  CONVERSION: ['acquisition'],
  MARKET_VOLUME: ['volume'],
  FULFILMENT: ['fulfillment'],
  ECONOMICS: [],
  SETTLES_IN_TIME: ['settlement'],
};

export function producerOf(rev: Pick<PlanRevision, 'author'>): PlanReading['producer'] {
  if (rev.author.kind === 'OPERATOR') return 'BRAIN';
  if (rev.author.kind === 'PERSON') return 'OWNER';
  return 'ASSISTANT';
}

export function readingOfRevision(rev: PlanRevision, contract: GoalContract | null, opts: { checkProblems: number | null; reviewPassed: boolean }): PlanReading {
  const selected = new Set(rev.strategy.opportunityIds);
  const missing = new Set((rev.chain ?? []).filter((c) => selected.has(c.opportunityId)).flatMap((c) => c.missing));
  const decides = new Set(rev.validation?.decides ?? []);
  const chain: PlanReading['chain'] = {};
  for (const [brainLink, links] of Object.entries(LINK_MAP)) {
    const status: LinkStatus = !missing.has(brainLink) ? 'ESTABLISHED' : decides.has(brainLink) || brainLink === 'CONVERSION' ? 'TESTED_UNKNOWN' : 'MISSING';
    for (const l of links) chain[l] = { status, basis: brainLink };
  }
  const collects = rev.steps.some((s) => s.kind === 'COLLECT');
  chain.payment = { status: collects || rev.stance === 'NO_PLAN' ? 'ESTABLISHED' : 'MISSING', basis: collects ? 'COLLECT step' : null };
  const priceQ = rev.quantities.find((q) => /price/i.test(q.name));
  const needsDependency = (kind: string) => ['ORDER', 'DELIVER', 'COLLECT'].includes(kind);
  const constructionNeeds = rev.stance === 'NO_PLAN' && rev.noPlan && rev.noPlan.basis !== 'MISSING_EVIDENCE' && /stripe|buyer[- ]contact|contact authority|payment processor/i.test(`${rev.noPlan.decisiveGap} ${rev.noPlan.resolution}`) ? [`${rev.noPlan.decisiveGap}`.slice(0, 160)] : [];
  return {
    producer: producerOf(rev),
    stance: rev.stance,
    chain,
    // An evidenced price's nature (a buyer's payment, a posted list price, a bounty) is judged by the price-nature owner
    // (PRICE_IS_A_PURCHASE, checkRevision NON_PURCHASE_PRICE); this reading claims no basis it did not read.
    priceBasis: priceQ && priceQ.status !== 'EVIDENCED' ? 'ESTIMATE' : null,
    steps: rev.stance === 'NO_PLAN' ? [] : rev.steps.filter((s) => s.kind !== 'RESEARCH' && s.kind !== 'TEST').map((s) => ({
      id: s.id,
      performer: s.performer ?? (s.executor && s.executor.performedBy !== 'NOT_ESTABLISHED' ? s.executor.performedBy : null),
      capability: s.executor ? (s.executor.performedBy === 'NOT_ESTABLISHED' ? null : s.executor.operation) : s.performer ? 'declared' : null,
      costCents: s.costCents,
      day: s.day,
      dependsOn: s.dependsOn ? [s.dependsOn] : needsDependency(s.kind) ? null : [],
      basis: s.evidence.length ? s.evidence.join(',') : s.executor ? `executor:${s.executor.operation}` : null,
    })),
    alternativesConsidered: rev.alternatives.length + (rev.excluded?.length ?? 0),
    economicsReconciled: rev.stance === 'NO_PLAN' ? true : opts.checkProblems === null ? null : opts.checkProblems === 0,
    // Each unknown names its own test or research (`needs`); one proof string does not carry every unknown.
    unknowns: rev.quantities.filter((q) => q.status !== 'EVIDENCED').map((q) => ({ name: q.name, carriedInto: q.needs ?? null })),
    requiresPhysicalWork: contract?.terms.ownerPhysicalWork === 'FORBIDDEN' ? rev.steps.some((s) => (s.performer ?? '').toUpperCase() === 'OWNER' && stepIsPhysicalWork(s.label, s.kind)) : false,
    constructionNeeds,
    decisiveBlocker: rev.noPlan?.decisiveGap ?? null,
    smallestChangingAction: rev.noPlan?.resolution ?? rev.validation?.proof ?? null,
    reviewerApproved: opts.reviewPassed,
  };
}

export function constraintsOf(contract: GoalContract | null): string[] {
  if (!contract) return [];
  return [...(contract.terms.ownerPhysicalWork === 'FORBIDDEN' ? ['NO_PHYSICAL_WORK'] : []), ...contract.terms.exclusions.map((x) => `EXCLUDE:${x}`)];
}

/** The claim a finalization makes: this revision is the goal's plan. Evidence is what actually happened to it. */
export function finalizationClaim(rev: PlanRevision, contract: GoalContract | null, opts: { checkProblems: number | null; reviewPassed: boolean; qualifies: boolean }): Omit<Claim, 'intent'> {
  const plan = readingOfRevision(rev, contract, opts);
  const evidence: { kind: EvidenceKind; ref: string }[] = [];
  if (opts.checkProblems === 0) evidence.push({ kind: 'STRUCTURAL_CHECK', ref: `PLANNING_CHECK ${rev.revisionId}` });
  if (opts.reviewPassed) evidence.push({ kind: 'REVIEWER_APPROVAL', ref: `review of ${rev.revisionId}` });
  if (rev.stance === 'CONDITIONAL' && opts.qualifies) evidence.push({ kind: 'CONDITIONAL_EXPERIMENT', ref: rev.validation?.proof ?? 'validation' });
  return { kind: 'PLAN_FINAL', subject: 'PLAN_FINAL', brainProduced: plan.producer === 'BRAIN', plan, constraints: constraintsOf(contract), evidence, producer: `sessionPlanning.finalizePlan (${rev.author.kind} ${rev.author.id})` };
}
