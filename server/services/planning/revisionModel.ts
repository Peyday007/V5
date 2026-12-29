import { digestOf, grounded, type PlanRevisionInput, type GoalContract, type GroundedGap } from '../../domain/sessionPlanning.ts';
import type { RevisionModel, RevisionModelLeg, ExecutionCapacity, PaymentFees } from './revisionForecast.ts';
import { inferCashQuantity, nodeFor, type CashKnowledge, type InferenceTarget } from '../quant/knowledge.ts';
import { reconstruct } from '../quant/reconstruct.ts';
import { OUTREACH_EVIDENCE_POLICY } from '../goals/evidenceAuthority.ts';
const integer = (n: number, low = 0) => Number.isSafeInteger(n) && n >= low;

/** The execution evidence fields the revision forecast reads as structured JSON card facts (and raises questions for). */
export const EXECUTION_EVIDENCE_FIELDS = ['deliveryCapacity', 'paymentFees', 'executionFixedCosts', 'executionSuccess', 'executionDelivery', 'executionPayment', 'executionRefund'] as const;
export type ExecutionEvidenceField = (typeof EXECUTION_EVIDENCE_FIELDS)[number];

const OUTCOME_DEFINITION: Record<'executionSuccess' | 'executionDelivery' | 'executionPayment' | 'executionRefund', string> = {
  executionSuccess: 'DELIVERED_ACCEPTED_SETTLED_NO_REFUND', executionDelivery: 'DELIVERED_ACCEPTED_ON_TIME', executionPayment: 'SETTLED_ON_TIME', executionRefund: 'NO_REFUND',
};

/** Whether one parsed value is a complete record of its execution field, exactly as the forecast reads it. */
export function validExecutionEvidence(field: ExecutionEvidenceField, v: any): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  switch (field) {
    case 'deliveryCapacity': return integer(v.orders, 1) && integer(v.withinDays) && Number.isFinite(v.ownerHoursPerOrder) && v.ownerHoursPerOrder >= 0 && integer(v.recurringCostAfterWindowCents) && ['OWNER', 'CLIENT', 'NONE'].includes(v.recurringPayer);
    case 'paymentFees': return integer(v.basisPoints) && v.basisPoints <= 10_000 && integer(v.fixedCents);
    case 'executionFixedCosts': return integer(v.costCents) && integer(v.maxContacts, 1) && integer(v.windowDays, 1);
    default: {
      // The same sized, defined outcome `factObservations` admits: a count of orders under the field's own definition.
      const timed = field === 'executionRefund' || integer(v.withinDays, 1);
      const refunds = (field !== 'executionSuccess' && field !== 'executionRefund') || (integer(v.refundDays, 1) && (field !== 'executionSuccess' || v.refundDays >= v.withinDays));
      return v.definition === OUTCOME_DEFINITION[field] && v.unit === 'ORDER' && integer(v.successes) && integer(v.trials, 1) && v.successes <= v.trials && timed && refunds;
    }
  }
}

/**
 * The structured value a sourced claim states for one execution field, as canonical JSON, or null when it states no
 * complete one. The claim carries the record as a JSON object (the format its question names); a claim with none, or
 * with a partial record, answers nothing — a missing field is never filled in.
 */
export function executionEvidenceValue(field: ExecutionEvidenceField, text: string): string | null {
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    for (let end = text.indexOf('}', start); end >= 0; end = text.indexOf('}', end + 1)) {
      try {
        const v = JSON.parse(text.slice(start, end + 1));
        if (validExecutionEvidence(field, v)) return JSON.stringify(v);
      } catch { /* not a complete object yet */ }
    }
  }
  return null;
}

/** Existing component reconstruction, with a lower confidence envelope valid for any dependence. */
export function operationalEstimate(knowledge: CashKnowledge, target: InferenceTarget) {
  const joint = inferCashQuantity(knowledge, 'executionSuccess', target);
  if (joint?.distributionJustified && !joint.contested) return joint;
  const children = ['executionDelivery', 'executionPayment', 'executionRefund'] as const;
  const nodes = children.map((q) => nodeFor(knowledge, q, target));
  const root = { ...nodeFor(knowledge, 'executionSuccess', target), observations: [], formula: `max(0, ${nodes.map((n) => n.key).join(' + ')} - 2)` };
  const read = reconstruct({ nodes: [...nodes, root] }, root.key);
  const estimate = read.estimates[root.key]!;
  const parts = nodes.map((n) => read.estimates[n.key]!);
  if (!estimate.distributionJustified || parts.some((p) => !p.distributionJustified || p.contested || !p.samples.length)) return joint;
  const sorted = parts.map((p) => [...p.samples].sort((a, b) => a - b));
  const samples = Array.from({ length: 1001 }, (_, i) => {
    const tail = (i + 0.5) / 1001 / parts.length;
    return Math.max(0, sorted.reduce((s, xs) => s + xs[Math.max(0, Math.floor((xs.length - 1) * tail))]!, 0) - (parts.length - 1));
  });
  const at = (q: number) => samples[Math.floor((samples.length - 1) * q)]!;
  const logits = samples.map((p) => Math.log(Math.max(1e-9, p) / Math.max(1e-9, 1 - p)));
  const mean = logits.reduce((a, b) => a + b, 0) / logits.length;
  return { ...estimate, label: 'Conservative lower envelope of delivery, settlement and no-refund success', mean, sd: Math.sqrt(logits.reduce((s, x) => s + (x - mean) ** 2, 0) / logits.length), samples, p05: at(.05), p10: at(.1), p50: at(.5), p90: at(.9), p95: at(.95), trace: [...estimate.trace, 'Operational components use a Bonferroni/union lower envelope: p(component failure) is not multiplied, and independence is not assumed. Quantiles describe lower bounds, not an invented joint success distribution.'] };
}

/** Only server-owned EVIDENCE rows with a source and current validity produce operational bounds. */
export async function loadRevisionModel(revision: PlanRevisionInput, contract: GoalContract): Promise<RevisionModel> {
  const { getWorkstream } = await import('../../repos/register.ts');
  const { readTarget } = await import('../goals/target.ts');
  const { composeGoalModel } = await import('../cash/goalScenario.ts');
  const { loadCashKnowledge, forgetKnowledge } = await import('../quant/knowledge.ts');
  const goal = await getWorkstream(revision.goalId);
  const target = goal ? await readTarget(goal) : null;
  if (!goal || !target) { const g = grounded('SOFTWARE_LIMITATION', 'the goal or target could not be read'); return { legs: [], contactsPerDay: null, identity: 'unavailable', gaps: [g.detail], grounds: [g] }; }
  // The owner's prospective limit is not an account balance. Once execution
  // has started the proposed next schedule must fit the existing reconciled
  // project cash position including holds, unpaid obligations and reserves.
  const actualFinancial = {
    projectId: target.projectId, currency: target.currency, remainingCents: target.remainingCents,
    deployableCents: goal.executionStartedAt
      ? (await (await import('../cash/money.ts')).cashPosition({ projectId: target.projectId, currency: target.currency })).deployableCents
      : null,
  };
  const ids = revision.strategy.opportunityIds;
  forgetKnowledge(target.projectId);
  const arrangements = ids.some((id) => id.startsWith('arr_')) ? await (await import('../goals/plan.ts')).goalArrangements(goal, target, new Date()) : [];
  const model = await composeGoalModel({ goal, target, arrangements, onlyOpportunityIds: ids, evaluatePortfolio: false });
  const knowledge = await loadCashKnowledge(target.projectId);
  const profileClaims = await claimStates([...knowledge.sources.keys()]);
  const acceptedProfiles = new Set(profileClaims.filter((x) => Number(x.accepted) === 1 && Number(x.sourced) === 1).map((x) => x.id));
  const validSource = (claimId: string | null) => {
    const s = claimId ? knowledge.sources.get(claimId) : null;
    return !!(claimId && acceptedProfiles.has(claimId) && s?.sourceUrl && s.sourceDate && Number.isFinite(Date.parse(s.sourceDate)) && Date.parse(s.sourceDate) <= Date.now() && Date.now() - Date.parse(s.sourceDate) <= 365 * 86_400_000 && !s.invalidationMetAt && (!s.validUntil || (Number.isFinite(Date.parse(s.validUntil)) && Date.parse(s.validUntil) >= Date.now())));
  };
  const operationalKnowledge = { ...knowledge, facts: knowledge.facts.filter((f) => !['executionSuccess', 'executionDelivery', 'executionPayment', 'executionRefund'].includes(f.field) || validSource(f.claimId)), estimates: new Map() };
  // Workspace analytics count email events, not a mature offer-specific buyer cohort.
  // They cannot replace or lift revision conversion inputs. Still read sending capacity.
  const { instantlyCapacity } = await import('../cash/providers/instantly.ts');
  const measured = await instantlyCapacity().catch(() => null);
  const grounds: GroundedGap[] = [];
  const gap = (one: GroundedGap) => grounds.push(one);
  // A finite one-off execution schedule cannot establish a monthly run-rate
  // while actual collections and service periods remain unattributed. Keep
  // candidate research available, but do not certify this objective's forecast.
  if (target.recurringAttribution?.status === 'UNRESOLVED') {
    gap(grounded('SOFTWARE_LIMITATION', 'Monthly recurring objective: payment and settlement attribution to recurring contracts and earned service periods is unresolved; this fixed-execution forecast cannot establish recurring run-rate.'));
  }
  const json = <T>(id: string, field: string, valid: (v: any) => boolean): T | null => {
    const f = knowledge.facts.find((x) => x.opportunityId === id && x.field === field && x.kind === 'EVIDENCE');
    if (!f || !validSource(f.claimId)) return null;
    try { const v = JSON.parse(f.value); return valid(v) ? v as T : null; } catch { return null; }
  };
  const legs = ids.flatMap((id): RevisionModelLeg[] => {
    const one = [...model.considered, ...(model.estimates ?? [])].find((x) => x.opportunity.id === id);
    if (!one) { gap(grounded('SOFTWARE_LIMITATION', `${id}: the server could not compose this opening`)); return []; }
    for (const field of ['price', 'capital', 'hours', 'daysToCash', 'directCost', 'volume', 'respond', 'close'] as const) {
      const claims = [one[field].source, ...(one[field].inferred?.sources ?? [])].filter((s) => s?.kind === 'CLAIM');
      if (claims.some((s) => !acceptedProfiles.has(s!.ref))) gap(grounded('MISSING_EVIDENCE', `${id}: ${field} rests on a withdrawn or unverified source claim`));
    }
    const l = revision.execution?.legs.find((x) => x.opportunityId === id);
    return [{ model: one,
      capacity: json<ExecutionCapacity>(id, 'deliveryCapacity', (v) => validExecutionEvidence('deliveryCapacity', v)),
      fees: json<PaymentFees>(id, 'paymentFees', (v) => validExecutionEvidence('paymentFees', v)),
      fixedCosts: json(id, 'executionFixedCosts', (v) => validExecutionEvidence('executionFixedCosts', v)),
      executionSuccess: l ? operationalEstimate(operationalKnowledge, { ...one.opportunity, executionWindowDays: Math.max(l.deliveryDay, l.settlesDay) - l.lastContactDay, executionRefundDays: contract.terms.windowDays ?? undefined }) : null,
      sources: knowledge.facts.filter((f) => f.opportunityId === id && f.kind === 'EVIDENCE').map((f) => f.claimId ?? f.id),
    }];
  });
  const { statedContactsPerDay } = await import('../goals/portfolio.ts');
  const stated = statedContactsPerDay(target.resources);
  const { missingPermissions } = await import('../goals/plan.ts');
  const permissionsMissing = await missingPermissions(target.projectId);
  return { legs, permissionsMissing, actualFinancial, daysAvailable: target.daysLeft, contactsPerDay: stated ?? measured?.perDay ?? null, gaps: grounds.map((g) => g.detail), grounds, identity: digestOf({ outreachPolicy: OUTREACH_EVIDENCE_POLICY, goal: goal.intent, contract: contract.digest, actualFinancial, ...(target.recurringAttribution ? { recurringAttribution: target.recurringAttribution } : {}), facts: knowledge.watermark, sources: [...knowledge.sources].sort(([a], [b]) => a.localeCompare(b)), claimStates: [...profileClaims].sort((a, b) => a.id.localeCompare(b.id)), models: legs.map((l) => ({ model: l.model, capacity: l.capacity, fees: l.fees, success: l.executionSuccess?.used })) }) };
}

/** Snapshot dependencies in batches, including comparables and claim validity, not just selected cards. */
export async function revisionEvidenceFingerprint(projectId: string): Promise<string> {
  const { cardFactsForProject } = await import('../../repos/cashCardFacts.ts');
  const { claimSources } = await import('../../repos/research.ts');
  const facts = (await cardFactsForProject(projectId)).filter((f) => f.kind === 'EVIDENCE').sort((a, b) => a.id.localeCompare(b.id));
  const sources = await claimSources(facts.flatMap((f) => f.claimId ? [f.claimId] : []));
  const claims = await claimStates([...sources.keys()]);
  return digestOf({ outreachPolicy: OUTREACH_EVIDENCE_POLICY, facts, sources: [...sources].sort(([a], [b]) => a.localeCompare(b)), validity: [...sources].sort(([a], [b]) => a.localeCompare(b)).map(([id, s]) => [id, !!(s.sourceDate && Number.isFinite(Date.parse(s.sourceDate)) && Date.parse(s.sourceDate) <= Date.now() && Date.now() - Date.parse(s.sourceDate) <= 365 * 86_400_000 && !s.invalidationMetAt && (!s.validUntil || Date.parse(s.validUntil) >= Date.now()))]), claims: claims.sort((a, b) => a.id.localeCompare(b.id)) });
}

async function claimStates(ids: string[]): Promise<{ id: string; accepted: number; sourced: number }[]> {
  const { getDb } = await import('../../db/database.ts');
  const unique = [...new Set(ids)];
  const rows: { id: string; accepted: number; sourced: number }[] = [];
  for (let at = 0; at < unique.length; at += 200) {
    const batch = unique.slice(at, at + 200);
    rows.push(...await getDb().all<{ id: string; accepted: number; sourced: number }>(`SELECT id, accepted, sourced FROM research_claims WHERE id IN (${batch.map(() => '?').join(',')})`, batch));
  }
  return rows;
}

