/** Forecast the submitted execution schedule using Brain's existing demand/parameter engine.
 * No search, probability supplied by an author, or independent-risk assumption is used here.
 * Unsupported transaction shapes stay explicit gaps. Nothing in this module spends or sends.
 */
import { cashTrace, digestOf, grounded, type BlockerBasis, type ExecutionLeg, type FinancialAcceptance, type GoalContract, type GroundedGap, type PlanRevisionInput } from '../../domain/sessionPlanning.ts';
import type { Estimate } from '../../domain/quant.ts';
import type { ModelledOpportunity, ModelInput } from '../cash/goalScenario.ts';
import { activityOf, demandWorlds, inputEvidence, parameterReachOf, sampleSizeOf, unverifiableOf, type Recipe, type Worlds, type PlannedOpening } from '../goals/portfolio.ts';
import { assess, evaluateCombination, MIN_EVIDENCE_SAMPLE, type PortfolioProblem } from '../quant/portfolio.ts';
import { reviewPlan, type CommitteeInput, type CommitteeReading } from '../goals/committee.ts';
import { pathwayOf } from '../goals/pathways.ts';

export interface ExecutionCapacity {
  orders: number;
  withinDays: number;
  ownerHoursPerOrder: number;
  /** Explicit allocation of any obligations after the plan's window. */
  recurringCostAfterWindowCents: number;
  recurringPayer: 'OWNER' | 'CLIENT' | 'NONE';
}
export interface PaymentFees { basisPoints: number; fixedCents: number }
export interface RevisionModelLeg {
  model: ModelledOpportunity;
  capacity: ExecutionCapacity | null;
  fees: PaymentFees | null;
  executionSuccess: Estimate | null;
  fixedCosts: { costCents: number; maxContacts: number; windowDays: number } | null;
  sources: string[];
}
export interface RevisionModel {
  legs: RevisionModelLeg[];
  contactsPerDay: number | null;
  gaps: string[];
  /** The model's gaps with their grounds, in order; absent, each is read as missing evidence. */
  grounds?: GroundedGap[];
  identity: string;
  daysAvailable?: number | null;
  permissionsMissing?: string[];
  /** Server-read ledger feedback; deployable is null before commercial execution starts. */
  actualFinancial?: { projectId: string; currency: string; remainingCents: number; deployableCents: number | null };
}
export interface RevisionEvaluation {
  financial: FinancialAcceptance;
  gaps: string[];
  /** Every gap with its ground (`grounded`), one per gap and in the same order. */
  grounds?: GroundedGap[];
  modelIdentity: string;
  legs: { opportunityId: string; lowerBound: number; salesLowerBound: number; operationalFailureBound: number; sample: number; sources: string[]; deals: { p10: number; p50: number; p90: number }; inputs?: LegInputEvidence[] }[];
  committeeInput?: CommitteeInput;
  committee?: CommitteeReading;
  /**
   * The model inputs of each leg the evidence does not establish, structured so the forecast can ask research for
   * exactly them (a missing-evidence gap carries no evidence of its own, `grounded`).
   */
  unestablished?: { opportunityId: string; field: string }[];
}
/**
 * What one forecast input rests on, carried to the final forecast: its evidence tier (DIRECT, COMPARABLE, COMPONENT…),
 * sources, the engine's trace (each material difference and its discount, shared lineage), its uncertainty and any
 * contradiction. A justified comparable or component estimate qualifies on exactly this, never on an own-sale rule.
 */
export interface LegInputEvidence { field: string; tier: string; sources: string[]; trace: string[]; p10: number | null; p50: number | null; p90: number | null; contested: string | null; events: number | null }
function legInputs(one: ModelledOpportunity): LegInputEvidence[] {
  return (['price', 'daysToCash', 'respond', 'close', 'directCost', 'volume', 'capital', 'hours'] as const).map((field) => {
    const x = one[field];
    const inf = x.inferred;
    return { field, tier: inf?.tier ?? x.provenance, sources: [...(inf?.sources ?? []).map((s) => `${s.kind}:${s.ref}`), ...(x.source ? [`${x.source.kind}:${x.source.ref}`] : [])].filter((v, i, a) => a.indexOf(v) === i), trace: [...(inf?.trace ?? [])], p10: inf?.p10 ?? x.low ?? null, p50: inf?.p50 ?? x.value ?? null, p90: inf?.p90 ?? x.high ?? null, contested: inf?.contested ?? null, events: inf?.events ?? null };
  });
}
const fixed = (value: number): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: { kind: 'OTHER', ref: 'revision:scheduled-capacity' }, note: 'scheduled within the server-read capacity' });
const integer = (n: number, low = 0) => Number.isSafeInteger(n) && n >= low;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const quantile = (xs: readonly number[], p: number) => [...xs].sort((a, b) => a - b)[Math.max(0, Math.floor((xs.length - 1) * p))] ?? 0;

/**
 * `required` is the likelihood the owner's words require (`requiredProbabilityFor`), or null for none (F-04): then a
 * whole-plan forecast with no gap and no committee block is ACCEPTED on its structure, and its lower bound is reported
 * beside it, never compared with an imported number.
 */
export function evaluateRevision(input: { revision: PlanRevisionInput; digest: string; contract: GoalContract; model: RevisionModel; required: number | null; worlds?: number }): RevisionEvaluation {
  const { revision: r, contract, model } = input;
  const grounds: GroundedGap[] = (model.grounds && model.grounds.length === model.gaps.length ? model.grounds : model.gaps.map((g) => grounded('MISSING_EVIDENCE', g))).map((g) => ({ ...g }));
  // One list, two views: `gaps` is the text every existing reader takes, `grounds` the same entries with their basis.
  const gaps: string[] = grounds.map((g) => g.detail);
  const gap = (basis: BlockerBasis, detail: string, evidence: readonly string[] = []) => { const one = grounded(basis, detail, evidence); grounds.push(one); gaps.push(one.detail); };
  const results: RevisionEvaluation['legs'] = [];
  const unestablished: { opportunityId: string; field: string }[] = [];
  const t = contract.terms;
  const legs = r.execution?.legs ?? [];
  const refuse = (): RevisionEvaluation => ({ financial: { status: 'CANDIDATE_ONLY', required: input.required, probability: null, acceptedIds: null }, gaps, grounds, modelIdentity: model.identity, legs: results, unestablished });
  if (r.stance !== 'EXECUTABLE') { gap('MISSING_EVIDENCE', 'a conditional test or finding is not an executable financial forecast'); return refuse(); }
  if (r.validation?.decides?.length) { gap('MISSING_EVIDENCE', 'a future test still decides whether this plan can proceed'); return refuse(); }
  if (!legs.length) { gap('MISSING_EVIDENCE', 'execution.legs is missing: supply the actual contacting schedule, order cap, price, target allocation, delivery and bank dates'); return refuse(); }
  if (legs.length > 8) { gap('SOFTWARE_LIMITATION', 'this fixed-execution adapter supports at most eight legs; do not truncate a larger plan'); return refuse(); }
  if (model.daysAvailable != null && legs.some((l) => l.deliveryDay > model.daysAvailable! || l.settlesDay > model.daysAvailable!)) gap('OWNER_CONSTRAINT', 'the execution schedule exceeds the remaining goal deadline');
  if (!integer(t.windowDays ?? -1, 1)) { gap('SOFTWARE_LIMITATION', 'the fixed-execution adapter needs a finite execution window in days'); return refuse(); }
  if (!['COLLECTED_CASH', 'SETTLED_CASH', 'PROFIT', 'NET_CASH'].includes(t.metric)) gap('SOFTWARE_LIMITATION', `unsupported target metric ${t.metric}; do not silently substitute gross receipts or profit`);
  const selected = new Set(r.strategy.opportunityIds);
  if (new Set(legs.map((l) => l.opportunityId)).size !== legs.length || selected.size !== legs.length || legs.some((l) => !selected.has(l.opportunityId))) gap('MISSING_EVIDENCE', 'execution legs must name each selected opening exactly once');
  const actual = model.actualFinancial;
  if (actual && (actual.currency !== t.currency || !integer(actual.remainingCents) || (actual.deployableCents !== null && !Number.isSafeInteger(actual.deployableCents)))) {
    gap('SOFTWARE_LIMITATION', 'the actual financial position is unreadable or in a different currency');
    return refuse();
  }
  // A realized loss or refund can make the remaining objective larger than
  // its original value. The original contract remains an independent floor:
  // the current revision/check schema cannot yet safely credit partial
  // progress as completed execution steps.
  const targetToCarry = Math.max(t.targetCents ?? 0, actual?.remainingCents ?? 0);
  if (sum(legs.map((l) => l.targetCents)) < targetToCarry) {
    gap('OWNER_CONSTRAINT', actual && actual.remainingCents > (t.targetCents ?? 0)
      ? `execution allocations do not carry the ledger's remaining target of ${targetToCarry} cents after realized losses/refunds`
      : 'execution target allocations do not carry the goal');
  }
  const covered = legs.flatMap((l) => l.stepIds);
  if (new Set(covered).size !== covered.length) gap('MISSING_EVIDENCE', 'execution legs double-count a step');
  if (r.steps.some((s) => s.performer !== 'OWNER' && !covered.includes(s.id))) gap('MISSING_EVIDENCE', 'an operational step is not represented in execution.legs');
  if (covered.some((id) => !r.steps.some((s) => s.id === id))) gap('MISSING_EVIDENCE', 'execution names a nonexistent step');
  if (r.cash.some((c) => c.kind === 'RECEIPT' && !covered.includes(c.stepId ?? ''))) gap('MISSING_EVIDENCE', 'a receipt is not mapped to an execution leg');
  // Every estimate the plan's steps rest on enters the calculation or is named: an author's own estimate is not one the
  // forecast reads (it reads the server's evidence), so it is referenced to Brain's inference or listed, never dropped.
  const stepCited = new Set(r.steps.flatMap((s) => s.evidence));
  for (const q of r.quantities) {
    if (!stepCited.has(q.name)) continue;
    if (q.status === 'UNKNOWN' || q.status === 'ASSUMED') gap('MISSING_EVIDENCE', `${q.name} is ${q.status}: the plan rests on it and no evidence fixes it`);
    else if (q.status === 'ESTIMATE' && !q.inference) gap('MISSING_EVIDENCE', `${q.name} is the author's own estimate: reference Brain's justified inference for it (quantity.inference) so the forecast reads the same figure, or list what would establish it`);
  }
  const costs = (l: ExecutionLeg, variable: boolean) => sum(r.steps.filter((s) => l.stepIds.includes(s.id) && (['DELIVER', 'COLLECT'].includes(s.kind) === variable)).map((s) => s.costCents ?? Number.NaN));
  const fixedCents = sum(legs.map((l) => costs(l, false))) + sum(r.steps.filter((s) => s.performer === 'OWNER' && !covered.includes(s.id)).map((s) => s.costCents ?? Number.NaN));
  if (!Number.isFinite(fixedCents)) gap('MISSING_EVIDENCE', 'an execution cost is unknown');
  const daily = new Map<number, number>();
  for (const l of legs) {
    if (![l.startDay, l.lastContactDay, l.deliveryDay, l.settlesDay].every((n) => integer(n)) || l.lastContactDay < l.startDay || l.deliveryDay < l.lastContactDay || l.settlesDay < l.lastContactDay || l.deliveryDay > t.windowDays! || l.settlesDay > t.windowDays! || !integer(l.contactsPerDay, 1) || !integer(l.maxOrders, 1) || !integer(l.priceCents, 1) || !integer(l.targetCents, 1)) { gap(l.deliveryDay > t.windowDays! || l.settlesDay > t.windowDays! ? 'OWNER_CONSTRAINT' : 'MISSING_EVIDENCE', `${l.opportunityId}: invalid execution dates, price, order count or allocation`); continue; }
    for (let d = l.startDay; d <= l.lastContactDay; d++) daily.set(d, (daily.get(d) ?? 0) + l.contactsPerDay);
  }
  if (model.contactsPerDay === null) gap('MISSING_EVIDENCE', 'the combined schedule lacks server-read outreach capacity');
  else if ([...daily.values()].some((n) => n > model.contactsPerDay!)) gap('ADVERSE_EVIDENCE', `the combined schedule exceeds the server-read outreach capacity of ${model.contactsPerDay} a day`, ['capacity:outreach']);
  const totalContacts = sum([...daily.values()]);
  // Conservative Hall bound: each evidenced pool can supply the entire allocation,
  // so disjoint assignment remains possible even if populations overlap completely.
  if (legs.length > 1 && model.legs.some((x) => x.model.prospects == null || x.model.prospects < totalContacts)) gap('MISSING_EVIDENCE', 'multiple legs need an evidenced disjoint contact allocation or pools each large enough for the entire scheduled allocation');
  const trace = cashTrace(r, t);
  if (actual && actual.deployableCents !== null && trace.maxExposureCents > Math.max(0, actual.deployableCents)) {
    gap('ADVERSE_EVIDENCE', `the plan needs ${trace.maxExposureCents} cents of new working cash, but the current deployable position is ${actual.deployableCents} cents; reduce exposure or establish verified funding before execution`, [`cash-position:${actual.projectId}:${actual.currency}`]);
  }
  if (trace.totalSpentCents + trace.committedOpenCents > (t.totalSpendCapCents ?? Infinity)) gap('OWNER_CONSTRAINT', 'the submitted cash schedule exceeds total spending');
  if (trace.preProofCents > (t.preProofSpendCapCents ?? Infinity) || (t.preProofSpendCapCents !== null && r.proofDay === null)) gap('OWNER_CONSTRAINT', 'the submitted cash schedule does not satisfy the pre-proof limit');
  if (trace.maxExposureCents > (t.exposureCapCents ?? Infinity)) gap('OWNER_CONSTRAINT', 'the submitted cash schedule exceeds exposure');
  if (fixedCents > (t.preProofSpendCapCents ?? Infinity) || fixedCents > (t.exposureCapCents ?? Infinity)) gap('OWNER_CONSTRAINT', 'fixed spending alone exceeds the pre-proof or exposure limit');
  if (r.cash.some((c) => c.kind === 'REFUND' || c.kind === 'RELEASE' || c.kind === 'COMMIT')) gap('SOFTWARE_LIMITATION', 'refund schedules and staged commitments need a cashflow adapter; they are not silently omitted');
  const preBankVariable = sum(legs.map((l) => sum(r.cash.filter((c) => ['SPEND', 'FEE'].includes(c.kind) && c.day < l.settlesDay && r.steps.some((s) => s.id === c.stepId && l.stepIds.includes(s.id) && ['DELIVER', 'COLLECT'].includes(s.kind))).map((c) => c.amountCents))));
  if (fixedCents + preBankVariable > (t.preProofSpendCapCents ?? Infinity) || fixedCents + preBankVariable > (t.exposureCapCents ?? Infinity)) gap('OWNER_CONSTRAINT', 'the combined before-bank reserves exceed pre-proof spending or exposure');
  if (gaps.length) return refuse();
  const worlds = input.worlds ?? 2_000;
  // Bonferroni allocation of the existing 5% parameter-tail standard, with no
  // independent-leg or independent-operational-risk assumption.
  const tail = 0.05 / (2 * legs.length);
  for (const l of legs) {
    const b = model.legs.find((x) => x.model.opportunity.id === l.opportunityId);
    if (!b) { gap('SOFTWARE_LIMITATION', `${l.opportunityId}: no server model for the selected opening`); continue; }
    const { model: one, capacity, fees, executionSuccess: success } = b;
    const before = gaps.length;
    const legSources = [...b.sources];
    if (one.prospects != null && l.contactsPerDay * (l.lastContactDay - l.startDay + 1) > one.prospects) gap('ADVERSE_EVIDENCE', `${l.opportunityId}: the distinct-contact schedule exceeds the evidenced reachable buyer pool of ${one.prospects}`, [`${l.opportunityId}:prospects`]);
    if (!one.repeatable || one.agreedValue > 0 || one.channel || (one as PlannedOpening).deposit || one.fundedByBuyer) gap('SOFTWARE_LIMITATION', `${l.opportunityId}: one-off, deposit, purchased-channel and restructured funding shapes need their own explicit adapter`);
    for (const field of ['price', 'daysToCash', 'respond', 'close', 'directCost', 'volume', 'capital', 'hours'] as const) {
      const e = inputEvidence(one[field], field);
      // Contradicting sources are evidence against a single figure; anything else unestablished is missing evidence.
      if (!e.establishes || e.unverifiable) {
        gap(e.tier === 'CONTESTED' ? 'ADVERSE_EVIDENCE' : 'MISSING_EVIDENCE', `${l.opportunityId}: ${e.unverifiable ?? `${field} is not established`}`, e.tier === 'CONTESTED' ? [`${l.opportunityId}:${field}`] : []);
        // Which input it is, so the forecast can ask research for exactly it.
        unestablished.push({ opportunityId: l.opportunityId, field });
      }
    }
    if (one.capital.value !== 0) gap('SOFTWARE_LIMITATION', `${l.opportunityId}: nonzero or variable per-order capital needs an explicit commitment/cash-cycle mapping; it is not treated as zero`);
    if (one.hours.value === null) gap('MISSING_EVIDENCE', `${l.opportunityId}: delivery capacity omits the server model's owner hours`);
    else if (capacity && capacity.ownerHoursPerOrder < one.hours.value) gap('ADVERSE_EVIDENCE', `${l.opportunityId}: delivery capacity contradicts the server model's owner hours`, [`${l.opportunityId}:deliveryCapacity`, `${l.opportunityId}:hours`]);
    if (one.price.value === null) gap('MISSING_EVIDENCE', `${l.opportunityId}: no server-evidenced price for this offer`);
    else if (Math.abs(one.price.value * 100 - l.priceCents) > 0.01) gap('MISSING_EVIDENCE', `${l.opportunityId}: the offered price differs from the server-evidenced price; re-estimate conversion for the changed offer`);
    const member = r.members?.find((m) => m.opportunityId === l.opportunityId);
    if (member) {
      const statedContacts = l.contactsPerDay * (l.lastContactDay - l.startDay + 1);
      if ((member.price != null && Math.abs(member.price * 100 - l.priceCents) > .01) || (member.deals != null && member.deals > l.maxOrders) || (member.contacts != null && member.contacts !== statedContacts) || (member.capacity != null && (member.capacity < l.maxOrders || !capacity || member.capacity > capacity.orders)) || (member.settlesDay != null && member.settlesDay !== l.settlesDay) || (member.capital != null && member.capital !== 0) || (member.directCost != null && member.directCost !== one.directCost.value) || (member.ownerHours != null && capacity && member.ownerHours < capacity.ownerHoursPerOrder * l.maxOrders)) gap('MISSING_EVIDENCE', `${l.opportunityId}: members arithmetic contradicts execution or source evidence; reconcile price, orders, contacts, capacity, costs, hours and settlement instead of dropping a stated input`);
    }
    const steps = r.steps.filter((s) => l.stepIds.includes(s.id));
    const reaches = steps.filter((s) => s.kind === 'REACH');
    const delivers = steps.filter((s) => s.kind === 'DELIVER');
    const collects = steps.filter((s) => s.kind === 'COLLECT');
    if (!reaches.length || !delivers.length || !collects.length || Math.min(...reaches.map((s) => s.day ?? -1)) !== l.startDay || delivers.some((s) => s.day !== l.deliveryDay) || steps.filter((s) => s.kind === 'SELL' || s.kind === 'OFFER').some((s) => s.priceCents !== l.priceCents)) gap('MISSING_EVIDENCE', `${l.opportunityId}: execution does not match the actual reach, delivery, collection or offered-price steps`);
    if (collects.some((s) => s.day == null || s.day < l.lastContactDay || s.day > l.settlesDay)) gap('MISSING_EVIDENCE', `${l.opportunityId}: collection step dates contradict the execution schedule`);
    const receipts = r.cash.filter((c) => c.kind === 'RECEIPT' && collects.some((s) => s.id === c.stepId));
    if (!receipts.length || sum(receipts.map((c) => c.amountCents)) !== l.maxOrders * l.priceCents || receipts.some((c) => (c.settlesDay ?? c.day) !== l.settlesDay)) gap('MISSING_EVIDENCE', `${l.opportunityId}: link the actual planned receipts to its collection step and reconcile order count, price and bank date`);
    if (!capacity) gap('MISSING_EVIDENCE', `${l.opportunityId}: deliveryCapacity evidence does not establish this throughput inside the scheduled delivery window`);
    else if (capacity.orders < l.maxOrders || capacity.withinDays > l.deliveryDay - l.lastContactDay) gap('ADVERSE_EVIDENCE', `${l.opportunityId}: deliveryCapacity evidence does not establish this throughput inside the scheduled delivery window (it shows ${capacity.orders} orders in ${capacity.withinDays} days)`, [`${l.opportunityId}:deliveryCapacity`]);
    if (capacity && capacity.recurringPayer === 'OWNER' && capacity.recurringCostAfterWindowCents > 0) gap('SOFTWARE_LIMITATION', `${l.opportunityId}: ongoing owner obligations require an explicit recurring-cost adapter`);
    if (capacity && sum(r.steps.filter((s) => s.performer === 'OWNER').map((s) => s.ownerHours ?? 0)) < capacity.ownerHoursPerOrder * l.maxOrders) gap('ADVERSE_EVIDENCE', `${l.opportunityId}: the claimed owner work omits the delivery evidence's required hours`, [`${l.opportunityId}:deliveryCapacity`]);
    if (!fees) gap('MISSING_EVIDENCE', `${l.opportunityId}: paymentFees evidence is missing, including an explicit zero if applicable`);
    if (!success?.distributionJustified || !['DIRECT', 'COMPARABLE', 'COMPONENT'].includes(success.tier) || success.contested || (success.events ?? 0) < MIN_EVIDENCE_SAMPLE || !success.samples.length || !success.sources.length || !success.trace.length) gap(success?.contested ? 'ADVERSE_EVIDENCE' : 'MISSING_EVIDENCE', `${l.opportunityId}: executionSuccess needs sized joint evidence, or executionDelivery + executionPayment + executionRefund components, for delivered, accepted, settled and unrefunded orders within the plan's turnaround and refund windows`, success?.contested ? success.sources.map((x) => `${x.kind}:${x.ref}`) : []);
    const variableCents = costs(l, true);
    if (!b.fixedCosts || b.fixedCosts.maxContacts < l.contactsPerDay * (l.lastContactDay - l.startDay + 1) || b.fixedCosts.windowDays < t.windowDays!) gap('MISSING_EVIDENCE', `${l.opportunityId}: executionFixedCosts needs a current source covering this contact volume and window`);
    else if (b.fixedCosts.costCents > costs(l, false)) gap('ADVERSE_EVIDENCE', `${l.opportunityId}: executionFixedCosts evidence states ${b.fixedCosts.costCents / 100}, more than the plan reserves for this contact volume and window`, [`${l.opportunityId}:executionFixedCosts`]);
    if (!Number.isFinite(variableCents)) gap('MISSING_EVIDENCE', `${l.opportunityId}: delivery/collection reserve is unknown`);
    const beforeBank = r.cash.filter((c) => l.stepIds.includes(c.stepId ?? '') && ['SPEND', 'FEE'].includes(c.kind) && c.day < l.settlesDay);
    const reserve = fixedCents + sum(beforeBank.filter((c) => steps.some((s) => s.id === c.stepId && ['DELIVER', 'COLLECT'].includes(s.kind))).map((c) => c.amountCents));
    if (reserve > (t.preProofSpendCapCents ?? Infinity) || reserve > (t.exposureCapCents ?? Infinity)) gap('OWNER_CONSTRAINT', `${l.opportunityId}: costs due before bank settlement exceed a limit without a supported cashflow arrangement`);
    if (gaps.length !== before) continue;
    const paid = fees!;
    const planned: PlannedOpening = { ...one, fixedContactDays: l.lastContactDay - l.startDay + 1, stakeDeals: l.maxOrders };
    const transform = (w: Worlds): Worlds => {
      const spend = w.spend.map((v, i) => v + (w.cash[i]! * paid.basisPoints / 10_000) + w.deals[i]! * paid.fixedCents / 100);
      const cash = w.cash.map((v, i) => w.days[i]! <= l.settlesDay - l.lastContactDay && spend[i]! * 100 <= variableCents && spend[i]! <= v ? v : 0);
      return { ...w, cash, spend, days: w.days.map(() => l.settlesDay) };
    };
    const reach = fixed(l.contactsPerDay);
    const key = l.opportunityId;
    const sample = sampleSizeOf(planned);
    const recipe: Recipe = { one: planned, share: 1, key, keys: [key], reach, capacityGate: undefined, ownGate: undefined, capital: 0, justified: true, sampleSize: sample, history: null, unverifiable: unverifiableOf(planned), needs: [], transform };
    const w = demandWorlds(planned, 1, t.windowDays!, reach, worlds, 20261129);
    const activity = activityOf(recipe, w, (rr) => demandWorlds(planned, 1, t.windowDays!, rr, worlds, 20261129));
    // Starting cash and cost reserves were checked above; no optimizer may silently
    // swap in a different activity, price, outreach share or cash structure.
    activity.capital = 0;
    activity.ceilingExempt = false;
    const problem: PortfolioProblem = { activities: [activity], target: l.targetCents / 100, deadlineDays: t.windowDays!, reachOn: ['PROFIT', 'NET_CASH'].includes(t.metric) ? 'KEPT' : 'SETTLED', fixedCost: fixedCents / 100, worlds, seed: 20261129, challenge: false };
    const read = evaluateCombination(problem);
    if ('missing' in read) { for (const m of read.missing) gap('MISSING_EVIDENCE', m); continue; }
    const parameters = parameterReachOf(problem, [recipe], t.windowDays!, 20261129, 100, 400);
    const assurance = assess(problem, read, parameters);
    if (!parameters || assurance.validationProblems.length) { for (const m of assurance.validationProblems.length ? assurance.validationProblems : [`${l.opportunityId}: the parameter engine returned no reading`]) gap('SOFTWARE_LIMITATION', m); continue; }
    const salesLowerBound = quantile(parameters.draws, tail);
    const operationalFailureBound = Math.min(1, l.maxOrders * (1 - quantile(success!.samples, tail)));
    results.push({ opportunityId: key, salesLowerBound, operationalFailureBound, lowerBound: Math.max(0, salesLowerBound - operationalFailureBound), sample: Math.min(sample ?? 0, success!.events ?? 0), sources: [...legSources, ...success!.sources.map((s) => `${s.kind}:${s.ref}`)], deals: { p10: quantile(w.deals, 0.1), p50: quantile(w.deals, 0.5), p90: quantile(w.deals, 0.9) }, inputs: legInputs(one) });
  }
  if (gaps.length || results.length !== legs.length) return refuse();
  if (sum(legs.map((l) => costs(l, true))) + fixedCents > (t.totalSpendCapCents ?? Infinity)) { gap('OWNER_CONSTRAINT', 'the combined cost reserves exceed the total cap'); return refuse(); }
  const lowerBound = Math.max(0, 1 - sum(results.map((x) => 1 - x.lowerBound)));
  const accepted = meetsRequirement(lowerBound, input.required);
  // The engine's own calculation on the cited evidence: a finding about this exact schedule, never about the goal.
  if (!accepted) gap('ADVERSE_EVIDENCE', `the conservative whole-plan lower bound of this exact schedule is ${(lowerBound * 100).toFixed(1)}%, below ${((input.required ?? 0) * 100).toFixed(1)}% (a finding about this plan's inputs, not that the goal cannot be reached)`, results.flatMap((x) => x.sources));
  const financial: FinancialAcceptance = { status: accepted ? 'ACCEPTED' : 'CANDIDATE_ONLY', required: input.required, probability: { value: lowerBound, lowerBound, basis: 'EVIDENCED_PORTFOLIO', sample: Math.min(...results.map((x) => x.sample)) }, acceptedIds: accepted ? [...selected] : null, revisionForecast: { revisionDigest: input.digest, contractDigest: contract.digest, scope: 'WHOLE_PLAN', engine: { worlds, basis: 'PROBABILITY', reach: lowerBound, members: [...selected] } } };
  const committeeInput: CommitteeInput = {
    evidence: { revisionDigest: input.digest, forecastEvidenceIdentity: model.identity, execution: { plan: r.execution, steps: r.steps, cash: r.cash, operatingInputs: model.legs.map((b) => ({ opportunityId: b.model.opportunity.id, capacity: b.capacity, fees: b.fees, fixedCosts: b.fixedCosts, reliability: b.executionSuccess ? { label: b.executionSuccess.label, tier: b.executionSuccess.tier, p05: b.executionSuccess.p05, p50: b.executionSuccess.p50, p95: b.executionSuccess.p95, events: b.executionSuccess.events, sources: b.executionSuccess.sources, trace: b.executionSuccess.trace } : null })) }, metric: ['PROFIT', 'NET_CASH'].includes(t.metric) ? 'NET_CASH' : 'GROSS_RECEIPTS', goalId: r.goalId, objective: contract.words, remaining: targetToCarry / 100, daysLeft: t.windowDays, capitalCeiling: t.exposureCapCents === null ? null : t.exposureCapCents / 100, currency: t.currency,
      legs: legs.map((l) => {
        const one = model.legs.find((x) => x.model.opportunity.id === l.opportunityId)!.model;
        const bounded = { ...one, volume: { ...one.volume, value: Math.min(l.maxOrders, one.volume.value ?? l.maxOrders), low: Math.min(l.maxOrders, one.volume.low ?? l.maxOrders), high: Math.min(l.maxOrders, one.volume.high ?? l.maxOrders), note: `${one.volume.note}; bounded by the actual order cap` }, daysToCash: { ...one.daysToCash, value: l.settlesDay, low: l.settlesDay, high: l.settlesDay, note: `${one.daysToCash.note}; scheduled bank date, delay risk evaluated separately` } };
        const path = pathwayOf(bounded, null, { remaining: l.targetCents / 100, daysLeft: t.windowDays!, currency: t.currency, perArrangement: t.preProofSpendCapCents === null ? null : t.preProofSpendCapCents / 100, outreachPerDay: l.contactsPerDay, permissionsMissing: model.permissionsMissing ?? ['authority not read'], now: new Date() });
        const fee = model.legs.find((b) => b.model.opportunity.id === l.opportunityId)!.fees!;
        const perOrder = costs(l, false) / (100 * l.maxOrders) + (l.priceCents * fee.basisPoints / 10_000 + fee.fixedCents) / 100;
        path.acquisitionCost = { value: perOrder, low: perOrder, high: perOrder, status: 'PROVEN', basis: 'derived from the actual fixed-cost reserve, order cap and sourced paymentFees; original sources accompany the execution table' };
        return { opportunityId: l.opportunityId, scope: 'COUNTED' as const, pathway: path, demand: { deals: results.find((x) => x.opportunityId === l.opportunityId)!.deals, price: { p10: one.price.value!, p50: one.price.value!, p90: one.price.value! }, unestablished: [], capitalAtStart: costs(l, false) / 100, repeatable: one.repeatable } };
      }) },
    claims: { reach: lowerBound, reachBasis: 'PROBABILITY', probability: financial.probability, portfolioBasis: 'PROBABILITY', settledP50: null, presentedHigh: null, adverse: null, pathwayP10: null, keptP50: null, modelChallenge: null }, tier: 'FULL',
  };
  const committee = reviewPlan(committeeInput);
  if (committee.blocks) { financial.status = 'CANDIDATE_ONLY'; financial.acceptedIds = null; gap(committee.blockerBasis ?? 'MISSING_EVIDENCE', `exact-plan committee: ${committee.blocker ?? committee.verdict}`, committee.blockerEvidence ?? []); }
  return {
    financial, committee, committeeInput, gaps, grounds, modelIdentity: digestOf({ revisionModel: model.identity, revision: r, required: input.required }), legs: results, unestablished,
  };
}

/** Whether a lower bound meets the owner's requirement: always, when the owner's words require no likelihood (F-04). */
export function meetsRequirement(lowerBound: number | null | undefined, required: number | null): boolean {
  return required === null || (lowerBound ?? 0) >= required;
}

export async function forecastExecutionRevision(input: { revision: PlanRevisionInput; digest: string; contract: GoalContract; required: number | null }): Promise<RevisionEvaluation> {
  if (!input.revision.execution?.legs.length || input.revision.stance !== 'EXECUTABLE') return evaluateRevision({ ...input, model: { legs: [], contactsPerDay: null, gaps: [], identity: 'no-execution-model' } });
  const { loadRevisionModel } = await import('./revisionModel.ts');
  const job = { ...input, model: await loadRevisionModel(input.revision, input.contract) };
  const { sharedEvaluator, inlineEvaluator } = await import('../goals/reasoning/evaluatorPool.ts');
  const evaluator = sharedEvaluator();
  try {
    const result = await (evaluator.revision ? evaluator.revision(job) : inlineEvaluator().revision!(job));
    const fields = ['deliveryCapacity', 'paymentFees', 'executionFixedCosts', 'executionSuccess', 'executionDelivery', 'executionPayment', 'executionRefund'] as const;
    const { raiseNeed } = await import('../cash/needs.ts');
    const { questionKey } = await import('../cash/conditions.ts');
    const { getWorkstream } = await import('../../repos/register.ts');
    const goal = await getWorkstream(input.revision.goalId);
    const projectId = goal?.target?.projectId ?? goal?.projectId;
    if (projectId && result.committeeInput) {
      const { committeeContextOf, startSpecialistReview } = await import('../goals/committeeSpecialists.ts');
      const context = await committeeContextOf(input.revision.goalId, projectId, new Date());
      // The pool's committee reading is replaced by the one with this goal's answers and specialist reviews.
      const kept = (result.grounds && result.grounds.length === result.gaps.length ? result.grounds : result.gaps.map((g) => grounded('MISSING_EVIDENCE', g))).filter((g) => !g.detail.startsWith('exact-plan committee:'));
      result.committee = reviewPlan({ ...result.committeeInput, answers: context.answers }, context);
      // An unavailable specialist is the software's state, not a finding about the plan.
      for (const d of context.degraded) kept.push(grounded('SOFTWARE_LIMITATION', d));
      if (result.committee.blocks) kept.push(grounded(result.committee.blockerBasis ?? 'MISSING_EVIDENCE', `exact-plan committee: ${result.committee.blocker ?? result.committee.verdict}`, result.committee.blockerEvidence ?? []));
      result.grounds = kept;
      result.gaps = kept.map((g) => g.detail);
      const ready = !result.gaps.length && !!result.financial.probability && meetsRequirement(result.financial.probability.lowerBound, input.required);
      result.financial = { ...result.financial, status: ready ? 'ACCEPTED' : 'CANDIDATE_ONLY', acceptedIds: ready ? [...input.revision.strategy.opportunityIds] : null };
      if (result.committee.specialists.state === 'PENDING' && !!result.financial.probability && meetsRequirement(result.financial.probability.lowerBound, input.required)) void startSpecialistReview(input.revision.goalId, result.committeeInput);
    }
    /*
     * A model input the forecast finds unestablished (capital, hours, timing, cost, price, volume, demand) is a research
     * question about its card field, asked under the same key path research uses so its answer lands the ordinary way.
     * Before, only execution records were asked and a plan resting on an assumed input stopped the search with nothing
     * asked (rehearsal, 2026-11-30: "hours is assumed" and "money tied up is assumed", and no question for either).
     */
    const CARD_FIELD: Record<string, string> = { capital: 'requiredCapital', hours: 'hours', daysToCash: 'timeToFirstCash', directCost: 'directCosts', price: 'revenueRange', volume: 'buyerVolume', respond: 'conversionRates', close: 'conversionRates' };
    if (projectId) {
      const { cardFact } = await import('../../repos/cashCardFacts.ts');
      const selected = new Set(input.revision.strategy.opportunityIds);
      const asked = new Set<string>();
      for (const u of result.unestablished ?? []) {
        const field = CARD_FIELD[u.field];
        if (!field || !selected.has(u.opportunityId) || asked.has(`${u.opportunityId}:${field}`)) continue;
        asked.add(`${u.opportunityId}:${field}`);
        const detail = (result.gaps ?? []).find((g) => g.startsWith(`${u.opportunityId}:`) && /assumed|not established|unverif|unknown/i.test(g)) ?? `${u.opportunityId}: ${u.field} is not established`;
        // Already evidenced, and still not establishing it: what the evidence says is the finding, and asking the same
        // question again would be settled at once.
        if ((await cardFact(u.opportunityId, field))?.kind === 'EVIDENCE') continue;
        await raiseNeed({ projectId, opportunityId: u.opportunityId, actorRef: 'brain:revision-forecast', blockedAction: 'qualify exact plan', whyItMatters: detail, recommendedPath: 'RESEARCH', setupEffort: 'published evidence or existing operational records; no spending or contact', nextStep: `Research ${field} for this opening: ${detail}. State the figure with its source, the exact passage and its date; never invent a missing figure. Comparable/component evidence is admissible when justified by the quantitative engine.`, completionCondition: `The ${field} is recorded on this card.`, requestKey: questionKey(u.opportunityId, field) });
      }
      /*
       * The exact-plan committee's open questions (a role that could not settle a fact) are research questions about
       * the card field that fact is read from: asked here, an answer establishes the column the committee reads. The
       * committee's own channel answers only its specialist ideas, which a session's research never reaches, so a plan
       * the engine accepted stayed blocked on "MARKET_EXPERT could not settle who pays" with nothing asked of the
       * session (rehearsal, 2026-11-30).
       */
      const FACT_FIELD: Record<string, string> = { buyer: 'payer', price: 'revenueRange', volume: 'buyerVolume', payment: 'timeToFirstCash', fulfilment: 'fulfillment', channel: 'access', capital: 'requiredCapital', economics: 'directCosts' };
      for (const role of result.committee?.roles ?? []) {
        for (const q of role.open ?? []) {
          const field = FACT_FIELD[q.fact];
          if (!field || !q.opportunityId || !selected.has(q.opportunityId) || asked.has(`${q.opportunityId}:${field}`)) continue;
          asked.add(`${q.opportunityId}:${field}`);
          if ((await cardFact(q.opportunityId, field))?.kind === 'EVIDENCE') continue;
          await raiseNeed({ projectId, opportunityId: q.opportunityId, actorRef: 'brain:revision-forecast', blockedAction: 'qualify exact plan', whyItMatters: `${role.role} could not settle ${q.subject.replace(/^[A-Z_]+: /, '')}`, recommendedPath: 'RESEARCH', setupEffort: 'published evidence; no spending or contact', nextStep: `Research ${field} for this opening: ${q.question}`, completionCondition: `The ${field} is recorded on this card.`, requestKey: questionKey(q.opportunityId, field) });
        }
      }
    }
    if (projectId) for (const id of input.revision.strategy.opportunityIds) for (const field of fields) {
      // Research answers missing or contradicted evidence; a software limit or an owner's limit is not a research question.
      const gap = (result.grounds ?? []).find((g) => g.detail.startsWith(`${id}:`) && g.detail.includes(field) && (g.basis === 'MISSING_EVIDENCE' || g.basis === 'ADVERSE_EVIDENCE'))?.detail;
      if (!gap) continue;
      const format = { deliveryCapacity: '{orders,withinDays,ownerHoursPerOrder,recurringCostAfterWindowCents,recurringPayer: OWNER|CLIENT|NONE}', paymentFees: '{basisPoints,fixedCents}', executionFixedCosts: '{costCents,maxContacts,windowDays}', executionSuccess: '{successes,trials,unit: ORDER,definition: DELIVERED_ACCEPTED_SETTLED_NO_REFUND,withinDays,refundDays}', executionDelivery: '{successes,trials,unit: ORDER,definition: DELIVERED_ACCEPTED_ON_TIME,withinDays}', executionPayment: '{successes,trials,unit: ORDER,definition: SETTLED_ON_TIME,withinDays}', executionRefund: '{successes,trials,unit: ORDER,definition: NO_REFUND,refundDays}' }[field];
      await raiseNeed({ projectId, opportunityId: id, actorRef: 'brain:revision-forecast', blockedAction: 'qualify exact plan', whyItMatters: gap, recommendedPath: 'RESEARCH', setupEffort: 'published evidence or existing operational records; no spending or contact', nextStep: `Research ${field}: ${gap}. Accepted sourced fact value format: JSON ${format}. Retain source, exact passage, date and sample; never invent missing fields or zero costs. Comparable/component evidence is admissible when justified by the quantitative engine.`, completionCondition: `Independently verified evidence resolves ${field} for this execution schedule`, requestKey: questionKey(id, field) });
    }
    return result;
  }
  finally { await evaluator.close(); }
}
