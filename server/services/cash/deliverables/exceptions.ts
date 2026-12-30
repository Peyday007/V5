/**
 * Exceptions are state changes with a price and a remedy (LIFE-29-3).
 *
 * A buyer changes scope, a supplier misses a date, a customer cancels, a payment
 * fails, a delivered result is disputed. None of these is an error to log: each
 * is a change to the commitment model that `commitments.ts` already derives from
 * the obligation rows and the money ledger, and each has a consequence that can
 * be counted and a remedy that can be chosen — or that nobody is yet authorized
 * to choose.
 *
 * This file adds no store, scheduler or authority path:
 *
 *  - detection is a pure reading of a `CommitmentReading` and of the buyer's
 *    own recorded observations (a counter-offer or a refusal after agreement is
 *    a scope change, a cancellation or — once something was delivered — a
 *    dispute), plus any signals a caller states that no row carries;
 *  - consequence is arithmetic over that reading, and an unstated figure is
 *    `null`, never a guess (§39);
 *  - a remedy is chosen only inside the authority the caller holds. A refund
 *    goes through the existing `authorizeRefund` — bounded under the cash lock —
 *    and only with a named person's approval. Anything that commits the company
 *    in law or in money and has not been approved is returned as the specific
 *    approval that is missing, and everything else carries on.
 *
 * The rehearsal is not a simulated pipeline. It is a trace of one real, sourced
 * case, built from the same rows, and it refuses to call itself a trace without
 * a source and at least one recorded failure.
 */
import type { CashMoneyEntry } from '../../../domain/types.ts';
import { authorizeRefund, readObligations, refundLedgerKey, type ObligationReading, type RefundReading } from '../journey/fulfillment.ts';
import {
  AUTHORITY_DECISION_KIND,
  BRAIN_PRINCIPAL,
  actionContext,
  checkCommercialAuthority,
  classifyAction,
  emergencyStopOn,
  type CommercialAction,
  type ConsequenceClass,
} from '../authority.ts';
import { heldCentsForProject, listCommitments } from '../../../repos/cashAuthority.ts';
import { createHash } from 'node:crypto';
import { serializeCash } from '../../../repos/cashLock.ts';
import type { CashNeed } from '../../../domain/types.ts';
import { cashEventsOfKind, cashEventsOfKindInProject, getCashMode, recordCashEvent } from '../../../repos/cashMode.ts';
import { listMoneyEntries, moneyEntryByKey } from '../../../repos/cashLedger.ts';
import { getNeed, getOpportunity } from '../../../repos/cashPortfolio.ts';
import { observationsFor } from '../../../repos/cashJourney.ts';
import type { CashObservation } from '../../../domain/cashJourney.ts';
import { getMembership } from '../../../repos/identity.ts';
import { raiseNeed } from '../needs.ts';
import { readCommitments, type CommitmentReading, type CommitmentTransition, type DeclaredTransition, type ExternalDependency, type Party } from './commitments.ts';

export const EXCEPTION_KINDS = ['SCOPE_CHANGE', 'MISSED_DATE', 'CANCELLATION', 'PAYMENT_FAILURE', 'DISPUTE'] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

export const REMEDIES = [
  'SUBSTITUTE_PROVIDER',
  'RENEGOTIATE_SCOPE',
  'RESCHEDULE',
  'PARTIAL_DELIVERY',
  'APPROVED_REFUND',
  'ALTERNATE_COLLECTION',
  'ESCALATE',
  'ORDERLY_CANCELLATION',
] as const;
export type Remedy = (typeof REMEDIES)[number];

/** What the rows do not carry: a scope change, a dispute, a cancellation request. Stated, with evidence. */
export interface ExceptionSignal {
  kind: ExceptionKind;
  at: string;
  detail: string;
  evidence: string[];
  /** Who raised it, by ref. */
  raisedBy?: Party | null;
  /** The change in agreed value, in cents (positive: more owed to us), when it was stated. */
  valueDeltaCents?: number | null;
  /** The amount in dispute, when stated. */
  disputedCents?: number | null;
}

export interface DetectedException {
  id: string;
  kind: ExceptionKind;
  /** `ROWS` when the commitment rows show it, `STATED` when a signal does. */
  source: 'ROWS' | 'STATED';
  at: string | null;
  transitionId: string | null;
  detail: string;
  evidence: string[];
  raisedBy: Party | null;
  valueDeltaCents: number | null;
  disputedCents: number | null;
}

/** Detects each kind as a state change on the commitment model. Pure. */
export function detectExceptions(reading: CommitmentReading, signals: readonly ExceptionSignal[] = []): DetectedException[] {
  const found: DetectedException[] = [];
  const holder = (t: CommitmentTransition): Party | null => t.duty.holder ?? t.parties[0] ?? null;

  for (const t of reading.transitions) {
    const paymentStage = t.stage === 'PAYMENT_AUTHORIZED' || t.stage === 'FUNDS_SETTLED';
    if (paymentStage && (t.outcome === 'FAILED' || t.outcome === 'REJECTED')) {
      found.push({
        id: `payment-failure:${t.id}`,
        kind: 'PAYMENT_FAILURE',
        source: 'ROWS',
        at: t.at,
        transitionId: t.id,
        detail: `${t.kind}: ${t.outcomeDetail ?? t.outcome.toLowerCase()}`,
        evidence: t.evidence,
        raisedBy: holder(t),
        valueDeltaCents: null,
        disputedCents: t.amountCents,
      });
    }
    if (t.stage === 'WORK_ACCEPTED' && t.outcome === 'REJECTED') {
      found.push({
        id: `dispute:${t.id}`,
        kind: 'DISPUTE',
        source: 'ROWS',
        at: t.at,
        transitionId: t.id,
        detail: `the delivered result was rejected: ${t.outcomeDetail ?? 'no reason recorded'}`,
        evidence: t.evidence,
        raisedBy: holder(t),
        valueDeltaCents: null,
        disputedCents: t.amountCents,
      });
    }
    if (t.outcome === 'RELEASED') {
      found.push({
        id: `cancellation:${t.id}`,
        kind: 'CANCELLATION',
        source: 'ROWS',
        at: t.at,
        transitionId: t.id,
        detail: `${t.kind} was let go: ${t.outcomeDetail ?? 'no reason recorded'}`,
        evidence: t.evidence,
        raisedBy: holder(t),
        valueDeltaCents: null,
        disputedCents: null,
      });
    }
  }
  for (const id of reading.overdue) {
    const t = reading.transitions.find((one) => one.id === id);
    if (!t) continue;
    found.push({
      id: `missed-date:${id}`,
      kind: 'MISSED_DATE',
      source: 'ROWS',
      at: t.deadline,
      transitionId: id,
      detail: `${t.duty.action || t.kind} was due ${t.deadline ?? '(no date)'} with no outcome recorded`,
      evidence: t.evidence,
      raisedBy: t.duty.holder,
      valueDeltaCents: null,
      disputedCents: null,
    });
  }
  found.push(...statedExceptions(signals));
  return found;
}

/** What a caller stated that no row carries, as exceptions. Pure. */
export function statedExceptions(signals: readonly ExceptionSignal[]): DetectedException[] {
  return signals.map((s, i) => ({
    id: `stated:${s.kind.toLowerCase()}:${i}:${s.at}`,
    kind: s.kind,
    source: 'STATED' as const,
    at: s.at,
    transitionId: null,
    detail: s.detail,
    evidence: s.evidence,
    raisedBy: s.raisedBy ?? null,
    valueDeltaCents: s.valueDeltaCents ?? null,
    disputedCents: s.disputedCents ?? null,
  }));
}

/**
 * What the buyer's own recorded observations say about an agreed deal. Pure.
 *
 * `cash_observations` is where every buyer answer lands — from the outreach
 * provider or from a person — and an answer recorded after an agreement is a
 * state change of that agreement, not a new negotiation:
 *
 *  - a counter-offer before anything was delivered is a SCOPE_CHANGE, whose
 *    value change is the countered amount against the agreed one (null when
 *    either is unstated or in another currency);
 *  - a refusal before anything was delivered is a CANCELLATION the buyer asked
 *    for, even though nobody has released the agreement yet;
 *  - a counter-offer or a refusal after a delivery was recorded contests the
 *    delivered result: a DISPUTE over the agreed amount, or over the difference
 *    when the buyer stated what they would pay instead.
 *
 * An answer before any agreement is ordinary negotiation and is not an
 * exception. A delivery already rejected on the acceptance row is that row's
 * dispute, so an answer after it adds no second one.
 */
export function exceptionsFromObservations(reading: CommitmentReading, observations: readonly CashObservation[]): DetectedException[] {
  const found: DetectedException[] = [];
  const agreements = reading.transitions
    .filter((t) => t.kind === 'agreement' && t.outcome === 'DONE' && t.at !== null)
    .sort((a, b) => (a.at as string).localeCompare(b.at as string));
  const rejected = new Set(
    reading.transitions.filter((t) => t.stage === 'WORK_ACCEPTED' && t.outcome === 'REJECTED').map((t) => t.id.replace(/^acceptance:/, '')),
  );
  for (const o of observations) {
    if (o.kind !== 'BUYER_COUNTERED' && o.kind !== 'BUYER_DECLINED') continue;
    const agreement = [...agreements].reverse().find((t) => (t.at as string) <= o.observedAt);
    if (!agreement) continue;
    const agreementId = agreement.id.replace(/^agreement:/, '');
    const delivered = reading.transitions.some(
      (t) => t.kind === 'delivery' && t.id.startsWith(`delivery:${agreementId}:`) && t.at !== null && t.at <= o.observedAt,
    );
    const sameCurrency = o.amountCents !== null && (o.currency === null || o.currency === reading.currency);
    const agreed = agreement.amountCents;
    const evidence = [`observation:${o.id}`, o.evidenceRef].filter((e) => e.trim() !== '');
    const raisedBy: Party = { role: 'buyer', ref: o.opportunityId };
    const said = o.note?.trim() ? `: ${o.note.trim()}` : '';
    if (delivered) {
      if (rejected.has(agreementId)) continue;
      const disputed = o.kind === 'BUYER_COUNTERED' && sameCurrency && agreed !== null ? Math.max(0, agreed - (o.amountCents as number)) : agreed;
      found.push({
        id: `dispute:observation:${o.id}`,
        kind: 'DISPUTE',
        source: 'ROWS',
        at: o.observedAt,
        transitionId: agreement.id,
        detail: `the buyer ${o.kind === 'BUYER_COUNTERED' ? 'countered' : 'refused'} after delivery${said}`,
        evidence,
        raisedBy,
        valueDeltaCents: null,
        disputedCents: disputed,
      });
    } else if (o.kind === 'BUYER_COUNTERED') {
      found.push({
        id: `scope-change:observation:${o.id}`,
        kind: 'SCOPE_CHANGE',
        source: 'ROWS',
        at: o.observedAt,
        transitionId: agreement.id,
        detail: `the buyer countered the agreed terms${o.amountCents !== null ? ` at ${o.amountCents} ${o.currency ?? reading.currency} cents` : ''}${said}`,
        evidence,
        raisedBy,
        valueDeltaCents: sameCurrency && agreed !== null ? (o.amountCents as number) - agreed : null,
        disputedCents: null,
      });
    } else {
      found.push({
        id: `cancellation:observation:${o.id}`,
        kind: 'CANCELLATION',
        source: 'ROWS',
        at: o.observedAt,
        transitionId: agreement.id,
        detail: `the buyer withdrew from the agreement${said}`,
        evidence,
        raisedBy,
        valueDeltaCents: null,
        disputedCents: null,
      });
    }
  }
  return found;
}

/**
 * Every exception one deal's rows show: the commitment model's own and the
 * buyer's recorded answers. The one reader the journey tick, the rehearsal and
 * the production probe share, so none of them can see less than another.
 */
export async function detectFromRows(input: {
  projectId: string;
  opportunityId: string;
  currency: string;
  now?: string;
  declared?: DeclaredTransition[];
  dependencies?: ExternalDependency[];
}): Promise<{ reading: CommitmentReading; detected: DetectedException[] }> {
  const [reading, observations] = await Promise.all([
    readCommitments({
      projectId: input.projectId,
      opportunityId: input.opportunityId,
      currency: input.currency,
      declared: input.declared,
      dependencies: input.dependencies,
      now: input.now,
    }),
    observationsFor(input.opportunityId),
  ]);
  return { reading, detected: [...detectExceptions(reading), ...exceptionsFromObservations(reading, observations)] };
}

export interface Consequence {
  /** Customer money collected that could be owed back, cents; null when no row states it. */
  refundExposureCents: number | null;
  /** Money Brain still owes suppliers on commitments this exception touches or leaves open. */
  owedToSuppliersCents: number;
  /** Money Brain already owes a customer. */
  owedToCustomersCents: number;
  /** The change in agreed value, when stated. */
  valueDeltaCents: number | null;
  /** The amount in dispute, when stated. */
  disputedCents: number | null;
  /** Net cash at risk: what would leave less what has already settled and is ours; null when unknowable. */
  cashAtRiskCents: number | null;
  /** Contractual provisions that bind the remedy: cancellation, refund exposure, escalation path, payment hold… */
  bindingTerms: string[];
  unknowns: string[];
}

/** Quantifies the contractual and economic consequence from the reading. Pure. */
export function quantifyConsequence(reading: CommitmentReading, exception: DetectedException): Consequence {
  const unknowns: string[] = [];
  const authorized = reading.stages.PAYMENT_AUTHORIZED;
  const settled = reading.stages.FUNDS_SETTLED;
  const collected = settled.state === 'NOT_REACHED' && authorized.state === 'NOT_REACHED' ? null : settled.amountCents;
  const refunded = reading.owedToCustomers.unconfirmedRefundCents;
  const refundExposureCents = collected === null ? null : Math.max(0, collected);
  if (refundExposureCents === null) unknowns.push('no customer money has been recorded, so refund exposure is not stated');
  const owedToSuppliersCents = reading.owedToSuppliers.reduce((n, o) => n + o.owedCents, 0);
  if (reading.otherCurrencies.length) unknowns.push(`entries in ${reading.otherCurrencies.join(', ')} are not counted`);
  const cashAtRiskCents =
    refundExposureCents === null
      ? null
      : Math.max(0, refundExposureCents - refunded) + owedToSuppliersCents + (exception.valueDeltaCents && exception.valueDeltaCents < 0 ? -exception.valueDeltaCents : 0);
  const bindingTerms = reading.dependencies
    .filter((d) => /cancel|refund|escalat|hold|licen|insur|quality|schedul/i.test(d.kind) && d.satisfied !== true)
    .map((d) => `${d.kind}: ${d.detail}`);
  return {
    refundExposureCents,
    owedToSuppliersCents,
    owedToCustomersCents: reading.owedToCustomers.totalCents,
    valueDeltaCents: exception.valueDeltaCents,
    disputedCents: exception.disputedCents,
    cashAtRiskCents,
    bindingTerms,
    unknowns,
  };
}

/** What the caller is authorized to do. Everything absent is not permitted. */
export interface RemedyAuthority {
  /** Remedies that need no person's decision under the existing standing authority. */
  standing: readonly Remedy[];
  /** Remedies a named person has approved for this case. */
  approved: readonly { remedy: Remedy; approvedBy: string; ceilingCents?: number }[];
  /**
   * The grant's per-action ceiling, when the standing list came from a live
   * commercial grant. A remedy that spends is standing only when its stated
   * cost fits under it; an unstated cost never does (§39).
   */
  standingCeilingCents?: number | null;
  /** Which grant the standing list was read from, for the record. Null: none is live. */
  grant?: { id: string; name: string; policyVersion: number } | null;
}

/**
 * Which commercial action each remedy is, under the grant a person wrote
 * (`authority.ts`). A remedy that commits the company in law or in money maps
 * to nothing: no standing grant covers it, and it needs a person's approval for
 * the case. The grant is about effects, so the mapping is too — reaching the
 * buyer to escalate or reschedule is CONTACT_BUYER, bringing in another
 * provider is ENGAGE_CONTRACTOR, and so on.
 */
export const REMEDY_ACTION: Readonly<Record<Remedy, CommercialAction | null>> = {
  SUBSTITUTE_PROVIDER: 'ENGAGE_CONTRACTOR',
  RENEGOTIATE_SCOPE: null,
  RESCHEDULE: 'CONTACT_BUYER',
  PARTIAL_DELIVERY: 'QUOTE_AND_INVOICE',
  APPROVED_REFUND: null,
  ALTERNATE_COLLECTION: 'ACCEPT_PAYMENT',
  ESCALATE: 'CONTACT_BUYER',
  ORDERLY_CANCELLATION: null,
};

/** Remedies that spend the owner's money, so the grant's per-action ceiling and currency bind them. */
const SPENDING_REMEDIES: readonly Remedy[] = ['SUBSTITUTE_PROVIDER'];

/**
 * The authority a project actually holds over remedies, read from its live
 * commercial grant through `checkCommercialAuthority` — the one authority path,
 * so a prohibition, an expiry or a revocation refuses here exactly as it does
 * everywhere else. Standing covers only non-committing remedies; per-case
 * approvals are not standing authority and are passed by the caller that holds
 * them (`rehearseStoredCase`, `carryOutApprovedRefund`).
 */
export async function remedyAuthorityFor(input: { projectId: string; currency: string; at?: string; record?: boolean }): Promise<RemedyAuthority> {
  const standing: Remedy[] = [];
  let grant: RemedyAuthority['grant'] = null;
  let ceiling: number | null = null;
  const decisions = new Map<CommercialAction, Awaited<ReturnType<typeof checkCommercialAuthority>>>();
  for (const remedy of REMEDIES) {
    const action = REMEDY_ACTION[remedy];
    if (!action || COMMITTING_REMEDIES.includes(remedy)) continue;
    let decision = decisions.get(action);
    if (!decision) {
      decision = await checkCommercialAuthority({ projectId: input.projectId, action, at: input.at, ...actionContext({ principal: BRAIN_PRINCIPAL }) }, { record: input.record !== false });
      decisions.set(action, decision);
    }
    if (decision.authority) {
      grant = { id: decision.authority.id, name: decision.authority.name, policyVersion: decision.authority.policyVersion };
      ceiling = decision.authority.maxPerActionCents;
    }
    if (!decision.ok) continue;
    if (SPENDING_REMEDIES.includes(remedy) && decision.authority?.currency !== input.currency) continue;
    standing.push(remedy);
  }
  return { standing, approved: [], standingCeilingCents: ceiling, grant };
}

/**
 * Facts the reading itself states: a declared escalation path, scheduling
 * window, substitute provider or alternate collection channel. A dependency
 * recorded as unsatisfied is not a fact that the remedy is available. Explicit
 * facts win over what is read.
 */
export function factsFromReading(reading: CommitmentReading, explicit: RemedyFacts = {}): RemedyFacts {
  const has = (re: RegExp): boolean | undefined =>
    reading.dependencies.some((d) => re.test(d.kind) && d.satisfied !== false) ? true : undefined;
  const read: RemedyFacts = {
    escalationPath: has(/escalat/i),
    rescheduleWindowAvailable: has(/schedul/i),
    substituteProviderAvailable: has(/substitut|alternate provider|backup provider/i),
    alternateCollectionChannel: has(/collection channel|alternate (payment|collection)/i),
    partialDeliveryPossible: has(/milestone|partial/i),
  };
  const merged: RemedyFacts = {};
  for (const key of Object.keys(read) as (keyof RemedyFacts)[]) {
    const value = explicit[key] ?? read[key];
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/** What exists to carry a remedy out. Unstated means unavailable. */
export interface RemedyFacts {
  substituteProviderAvailable?: boolean;
  rescheduleWindowAvailable?: boolean;
  partialDeliveryPossible?: boolean;
  alternateCollectionChannel?: boolean;
  escalationPath?: boolean;
}

/** Remedies that commit the company in law or in money: never taken on standing authority alone. */
export const COMMITTING_REMEDIES: readonly Remedy[] = ['RENEGOTIATE_SCOPE', 'APPROVED_REFUND', 'ORDERLY_CANCELLATION'];

export interface RemedyOption {
  remedy: Remedy;
  feasible: boolean;
  /** Feasible and inside authority: it may be carried out now. */
  withinAuthority: boolean;
  /** What authority covers it, feasible or not: the standing grant, a named approval, or nothing. */
  authorizedBy: string | null;
  /** The specific smallest approval missing, when feasible but not authorized. */
  needsApproval: string | null;
  why: string;
  /** What carrying it out would cost, where the reading states it. */
  costCents: number | null;
}

export interface RemedySelection {
  exception: DetectedException;
  consequence: Consequence;
  options: RemedyOption[];
  /** The chosen remedy, or null when nothing feasible is within authority. */
  chosen: RemedyOption | null;
  /** When nothing may proceed: the one approval that would unblock the best feasible option. */
  needs: string | null;
  /** Work that carries on regardless: what is not touched by this exception. */
  safeWork: string[];
}

/** Which remedies address which kind: a starting set the evidence then narrows, not a closed rule. */
const CANDIDATES: Readonly<Record<ExceptionKind, readonly Remedy[]>> = {
  SCOPE_CHANGE: ['RENEGOTIATE_SCOPE', 'PARTIAL_DELIVERY', 'ESCALATE', 'ORDERLY_CANCELLATION'],
  MISSED_DATE: ['SUBSTITUTE_PROVIDER', 'RESCHEDULE', 'PARTIAL_DELIVERY', 'ESCALATE', 'APPROVED_REFUND'],
  CANCELLATION: ['ORDERLY_CANCELLATION', 'APPROVED_REFUND', 'RENEGOTIATE_SCOPE', 'ESCALATE'],
  PAYMENT_FAILURE: ['ALTERNATE_COLLECTION', 'RESCHEDULE', 'ESCALATE', 'ORDERLY_CANCELLATION'],
  DISPUTE: ['PARTIAL_DELIVERY', 'APPROVED_REFUND', 'RENEGOTIATE_SCOPE', 'ESCALATE'],
};

function feasibility(remedy: Remedy, facts: RemedyFacts, c: Consequence): { feasible: boolean; why: string; costCents: number | null } {
  switch (remedy) {
    case 'SUBSTITUTE_PROVIDER':
      return facts.substituteProviderAvailable
        ? { feasible: true, why: 'a substitute provider is available', costCents: c.owedToSuppliersCents || null }
        : { feasible: false, why: 'no substitute provider is stated as available', costCents: null };
    case 'RESCHEDULE':
      return facts.rescheduleWindowAvailable
        ? { feasible: true, why: 'a scheduling window is open', costCents: 0 }
        : { feasible: false, why: 'no scheduling window is stated', costCents: null };
    case 'PARTIAL_DELIVERY':
      return facts.partialDeliveryPossible
        ? { feasible: true, why: 'part of the scope can be delivered and accepted on its own', costCents: null }
        : { feasible: false, why: 'the scope is not stated as separable', costCents: null };
    case 'ALTERNATE_COLLECTION':
      return facts.alternateCollectionChannel
        ? { feasible: true, why: 'another collection channel exists', costCents: null }
        : { feasible: false, why: 'no other collection channel is stated', costCents: null };
    case 'ESCALATE':
      return facts.escalationPath
        ? { feasible: true, why: 'the agreement names an escalation path', costCents: 0 }
        : { feasible: false, why: 'no escalation path is stated', costCents: null };
    case 'APPROVED_REFUND':
      return c.refundExposureCents && c.refundExposureCents > 0
        ? { feasible: true, why: 'customer money was collected and can be returned', costCents: c.disputedCents ?? c.refundExposureCents }
        : { feasible: false, why: 'no collected customer money is recorded, so there is nothing to refund', costCents: null };
    case 'RENEGOTIATE_SCOPE':
      return { feasible: true, why: 'terms can be reopened with the buyer', costCents: null };
    case 'ORDERLY_CANCELLATION':
      return { feasible: true, why: 'the agreement can be released in order, settling what is owed', costCents: c.owedToSuppliersCents };
  }
}

/** Chooses a feasible remedy strictly inside the authority held. Pure; carries nothing out. */
export function selectRemedy(input: {
  reading: CommitmentReading;
  exception: DetectedException;
  facts: RemedyFacts;
  authority: RemedyAuthority;
}): RemedySelection {
  const { reading, exception, facts, authority } = input;
  const consequence = quantifyConsequence(reading, exception);
  const options: RemedyOption[] = CANDIDATES[exception.kind].map((remedy) => {
    const f = feasibility(remedy, facts, consequence);
    const approval = authority.approved.find((a) => a.remedy === remedy);
    const committing = COMMITTING_REMEDIES.includes(remedy);
    const standingCeiling = authority.standingCeilingCents ?? null;
    const overStandingCeiling =
      SPENDING_REMEDIES.includes(remedy) && standingCeiling !== null && (f.costCents === null || f.costCents > standingCeiling);
    const granted = authority.standing.includes(remedy) && !committing;
    const standing = granted && !overStandingCeiling;
    const overCeiling = approval?.ceilingCents !== undefined && f.costCents !== null && f.costCents > approval.ceilingCents;
    const withinAuthority = f.feasible && (standing || (Boolean(approval) && !overCeiling));
    const grantName = authority.grant ? `the standing commercial authority "${authority.grant.name}"` : 'standing authority';
    return {
      remedy,
      feasible: f.feasible,
      withinAuthority,
      authorizedBy: standing
        ? `${grantName} (${REMEDY_ACTION[remedy] ?? remedy})`
        : approval && !overCeiling
          ? `${approval.approvedBy}'s approval`
          : null,
      needsApproval: f.feasible && !withinAuthority
        ? overCeiling
          ? `${approval!.approvedBy}'s approval of ${remedy} covers ${approval!.ceilingCents} cents; it would cost ${f.costCents}`
          : granted && overStandingCeiling
            ? `${grantName} covers ${standingCeiling} cents per action; ${remedy} would cost ${f.costCents ?? 'an unstated amount'}`
            : committing
            ? `a person's approval of ${remedy} for this case (it commits the company)`
            : `standing authority for ${remedy}`
        : null,
      why: f.why,
      costCents: f.costCents,
    };
  });
  // Cheapest authorized remedy first; an unstated cost sorts after a stated one.
  const authorized = options.filter((o) => o.withinAuthority).sort((a, b) => (a.costCents ?? Number.MAX_SAFE_INTEGER) - (b.costCents ?? Number.MAX_SAFE_INTEGER));
  const chosen = authorized[0] ?? null;
  const blocked = options.find((o) => o.feasible && !o.withinAuthority) ?? null;
  const safeWork = [
    'record the exception and its evidence',
    'keep every settled amount, supplier obligation and customer obligation in the ledger as it stands',
    ...(reading.owedToSuppliers.length ? ['honour supplier commitments already made'] : []),
    ...(chosen ? [] : ['continue every other transaction and research that this exception does not touch']),
  ];
  return { exception, consequence, options, chosen, needs: chosen ? null : blocked?.needsApproval ?? 'no feasible remedy is stated; name the missing fact', safeWork };
}

interface RemedyRefundLink {
  refundKey: string;
  fulfillmentId: string;
  currency: string;
  amountCents: number;
  reason: string;
  authorizedAt: string;
  state: RefundReading['state'];
}

/** Recovery means exact confirmed obligation receipt AND the existing scoped refund ledger entry. */
async function confirmedRefundAt(projectId: string, obligation: ObligationReading, refund: RefundReading): Promise<string | null> {
  const { agreement, fulfillment, opportunityId } = obligation;
  if (!fulfillment || refund.state !== 'CONFIRMED' || !refund.reference?.trim() || !refund.confirmedAt ||
      !Number.isFinite(Date.parse(refund.confirmedAt)) || !Number.isFinite(Date.parse(refund.authorizedAt)) ||
      Date.parse(refund.confirmedAt) < Date.parse(refund.authorizedAt)) return null;
  const key = refundLedgerKey(fulfillment.id, refund.refundKey);
  const money = await moneyEntryByKey(projectId, key).catch(() => null);
  return money && money.projectId === projectId && money.opportunityId === opportunityId && money.idempotencyKey === key &&
    money.kind === 'REFUND' && money.currency === agreement.currency && money.amountCents === refund.amountCents &&
    money.verifiedReference === refund.reference && money.note === refund.reason ? refund.confirmedAt : null;
}

function scopedRefundObligation(obligation: ObligationReading, projectId: string, opportunityId: string, agreementId: string, currency: string): boolean {
  const { agreement, fulfillment } = obligation;
  return !!agreement && obligation.opportunityId === opportunityId && agreement.id === agreementId && agreement.projectId === projectId &&
    agreement.opportunityId === opportunityId && agreement.currency === currency && !!fulfillment && fulfillment.projectId === projectId &&
    fulfillment.opportunityId === opportunityId && fulfillment.agreementId === agreementId;
}

/**
 * Carries out an approved refund through the existing refund path, which
 * bounds it under the cash lock. Refuses without a named approver and outside
 * the approved ceiling; never refunds on standing authority.
 */
export async function carryOutApprovedRefund(input: {
  projectId: string;
  agreementId: string;
  amountCents: number;
  reason: string;
  approval: { approvedBy: string; ceilingCents?: number } | null;
  remedyGuard?: Parameters<typeof authorizeRefund>[0]['remedyGuard'];
}): Promise<{ ok: true; detail: string; refund: RemedyRefundLink } | { ok: false; reason: string; refund?: RemedyRefundLink }> {
  if (!input.approval?.approvedBy.trim()) return { ok: false, reason: 'A refund needs a named person’s approval; none was given.' };
  if (input.approval.ceilingCents !== undefined && input.amountCents > input.approval.ceilingCents) {
    return { ok: false, reason: `The approval covers ${input.approval.ceilingCents} cents; this refund is ${input.amountCents}.` };
  }
  const outcome = await authorizeRefund({
    projectId: input.projectId,
    agreementId: input.agreementId,
    amountCents: input.amountCents,
    reason: input.reason,
    actorRef: input.approval.approvedBy,
    ...(input.remedyGuard ? { remedyGuard: input.remedyGuard } : {}),
  });
  if (outcome.ok === false) return { ok: false, reason: outcome.reason };
  const receipt = outcome.refundReceipt;
  const obligation = outcome.value;
  const opportunityId = input.remedyGuard?.opportunityId ?? receipt?.opportunityId;
  const currency = input.remedyGuard?.currency ?? receipt?.currency;
  if (!receipt || !obligation || !opportunityId || !currency || !receipt.refundKey || receipt.projectId !== input.projectId ||
      receipt.opportunityId !== opportunityId || receipt.agreementId !== input.agreementId || receipt.currency !== currency ||
      receipt.amountCents !== input.amountCents || receipt.reason !== input.reason.trim() ||
      !scopedRefundObligation(obligation, input.projectId, opportunityId, input.agreementId, currency) ||
      obligation.fulfillment?.id !== receipt.fulfillmentId) return { ok: false, reason: 'The exact scoped refund receipt is missing or unverified; do not repeat the effect.' };
  const matches = obligation.refunds.filter((r) => r.refundKey === receipt.refundKey);
  const current = matches.length === 1 ? matches[0] : undefined;
  if (!current || current.amountCents !== receipt.amountCents || current.reason !== receipt.reason || current.state !== receipt.state ||
      current.reference !== receipt.reference || current.confirmedAt !== receipt.confirmedAt || current.authorizedAt !== receipt.authorizedAt) return { ok: false, reason: 'The exact refund receipt and obligation disagree; reconcile without repeating the effect.' };
  const refund: RemedyRefundLink = { refundKey: receipt.refundKey, fulfillmentId: receipt.fulfillmentId, currency,
    amountCents: receipt.amountCents, reason: receipt.reason, authorizedAt: receipt.authorizedAt, state: receipt.state };
  if (await confirmedRefundAt(input.projectId, obligation, current)) return { ok: true, detail: 'the exact refund is confirmed in the obligation and ledger', refund };
  return { ok: false, reason: `Refund ${receipt.state.toLowerCase()}: ${outcome.message} Recovery is not confirmed; reconcile through the existing refund path, do not repeat this approval.`, refund };
}

export interface RehearsalStep {
  at: string | null;
  kind: 'STATE_CHANGE' | 'OBLIGATION' | 'IDENTITY' | 'MONEY' | 'AUTHORITY' | 'EXCEPTION' | 'RECOVERY';
  detail: string;
  ref: string | null;
}

/** Where the case began: the buyer's request, as the opportunity row records it. */
export interface CaseRequest {
  /** When the request was recorded. */
  at: string;
  /** The opportunity (or other row) that holds the request. */
  ref: string;
  detail: string;
}

/**
 * What S-0460 asks a demonstration to span, each read from the rows: the case
 * is traced from its request, through accepted fulfilment, to funds that
 * settled and reconcile. A trace missing any of these is not end to end.
 */
export interface EndToEnd {
  /** The request is on record and precedes the first agreement. */
  requestTraced: boolean;
  /** Every live agreement was delivered and accepted (WORK_ACCEPTED reached). */
  fulfilmentAccepted: boolean;
  /** The buyer paid in full and the payment settled (PAYMENT_AUTHORIZED and FUNDS_SETTLED reached). */
  fundsSettled: boolean;
  /** Nothing is left open on the money: no unconfirmed refund, nothing received beyond what was agreed, no supplier owed or overpaid, one currency. */
  reconciled: boolean;
}

export interface Rehearsal {
  /**
   * A rehearsal is a trace only of a real, sourced case with a recorded
   * failure, traced end to end: from the request through accepted fulfilment
   * and funds reconciliation (S-0460).
   */
  valid: boolean;
  refusals: string[];
  sourceRef: string | null;
  request: CaseRequest | null;
  endToEnd: EndToEnd;
  steps: RehearsalStep[];
  /** Stages reached by the end of the trace. */
  reached: string[];
}

/** Which parts of an end-to-end case the reading shows, and what is missing, in words. Pure. */
export function endToEndOf(reading: CommitmentReading, request: CaseRequest | null): { endToEnd: EndToEnd; missing: string[] } {
  const firstAgreement = reading.transitions
    .filter((t) => t.stage === 'CONTRACT_SIGNED' && t.at)
    .map((t) => t.at as string)
    .sort()[0];
  const requestTraced = Boolean(request && request.at.trim() && request.ref.trim() && (!firstAgreement || request.at <= firstAgreement));
  const fulfilmentAccepted = reading.stages.WORK_ACCEPTED.state === 'REACHED';
  const fundsSettled = reading.stages.PAYMENT_AUTHORIZED.state === 'REACHED' && reading.stages.FUNDS_SETTLED.state === 'REACHED';
  const reconciled =
    fundsSettled &&
    reading.otherCurrencies.length === 0 &&
    reading.owedToCustomers.totalCents === 0 &&
    reading.owedToSuppliers.every((o) => o.owedCents === 0 && o.overpaidCents === 0);
  const missing: string[] = [];
  if (!requestTraced) {
    missing.push(request ? 'the request is recorded after the agreement it led to, so the trace does not begin at the request' : 'the case has no request on record; the trace must begin at the request');
  }
  if (!fulfilmentAccepted) missing.push(`fulfilment was not accepted (${reading.stages.WORK_ACCEPTED.missing.join('; ') || reading.stages.WORK_ACCEPTED.state.toLowerCase()})`);
  if (!fundsSettled) {
    const why = [...reading.stages.PAYMENT_AUTHORIZED.missing, ...reading.stages.FUNDS_SETTLED.missing].join('; ');
    missing.push(`funds did not settle (${why || 'no settlement on the ledger'})`);
  } else if (!reconciled) {
    const open: string[] = [];
    if (reading.otherCurrencies.length > 0) open.push(`entries in ${reading.otherCurrencies.join(', ')} are not read`);
    if (reading.owedToCustomers.unconfirmedRefundCents > 0) open.push(`${reading.owedToCustomers.unconfirmedRefundCents} in refunds is unconfirmed`);
    if (reading.owedToCustomers.receivedBeyondAgreedCents > 0) open.push(`${reading.owedToCustomers.receivedBeyondAgreedCents} was received beyond what was agreed`);
    for (const o of reading.owedToSuppliers) {
      if (o.owedCents > 0) open.push(`${o.owedCents} is still owed to ${o.party.ref}`);
      if (o.overpaidCents > 0) open.push(`${o.party.ref} was overpaid by ${o.overpaidCents}`);
    }
    missing.push(`funds do not reconcile (${open.join('; ')})`);
  }
  return { endToEnd: { requestTraced, fulfilmentAccepted, fundsSettled, reconciled }, missing };
}

/** Traces one real case from the rows: state changes, obligations, identities, money, authority and recovery. Pure. */
export function traceCase(input: {
  sourceRef: string | null;
  /** The request the case began with; null when none is on record, which is refused. */
  request: CaseRequest | null;
  reading: CommitmentReading;
  entries: readonly CashMoneyEntry[];
  selections: readonly RemedySelection[];
  /** Recovery decisions actually made, by exception id. */
  recovered?: readonly { exceptionId: string; remedy: Remedy; at: string; by: string }[];
}): Rehearsal {
  const { reading, entries, selections } = input;
  const refusals: string[] = [];
  if (!input.sourceRef?.trim()) refusals.push('the case names no source; a rehearsal is of a real, sourced case');
  if (reading.transitions.length === 0) refusals.push('the commitment model has no transitions to trace');
  if (selections.length === 0) refusals.push('no failure path was recorded; a trace without one does not establish the recovery');
  // S-0460: from request through accepted fulfilment and funds reconciliation.
  const span = endToEndOf(reading, input.request);
  for (const why of span.missing) refusals.push(`not end to end: ${why}`);
  const steps: RehearsalStep[] = [];
  if (input.request) steps.push({ at: input.request.at, kind: 'STATE_CHANGE', detail: `request: ${input.request.detail}`, ref: input.request.ref });
  for (const t of reading.transitions) {
    steps.push({ at: t.at, kind: 'STATE_CHANGE', detail: `${t.kind}: ${t.outcome}${t.outcomeDetail ? ` (${t.outcomeDetail})` : ''}`, ref: t.id });
    if (t.duty.holder) steps.push({ at: t.deadline, kind: 'OBLIGATION', detail: `${t.duty.holder.role} to ${t.duty.action || t.kind}${t.deadline ? ` by ${t.deadline}` : ''}`, ref: t.id });
  }
  for (const p of reading.parties) steps.push({ at: null, kind: 'IDENTITY', detail: p.role, ref: p.ref });
  for (const e of entries) {
    steps.push({ at: e.occurredAt, kind: 'MONEY', detail: `${e.kind} ${e.amountCents} ${e.currency}`, ref: e.id });
  }
  for (const s of selections) {
    steps.push({ at: s.exception.at, kind: 'EXCEPTION', detail: `${s.exception.kind}: ${s.exception.detail}`, ref: s.exception.id });
    const authorityText = s.chosen
      ? `${s.chosen.remedy} is within authority`
      : `no remedy within authority; needs ${s.needs ?? 'a named approval'}`;
    steps.push({ at: s.exception.at, kind: 'AUTHORITY', detail: authorityText, ref: s.exception.id });
    const done = input.recovered?.find((r) => r.exceptionId === s.exception.id);
    if (done) steps.push({ at: done.at, kind: 'RECOVERY', detail: `${done.remedy} decided by ${done.by}`, ref: s.exception.id });
  }
  steps.sort((a, b) => (a.at ?? '9999').localeCompare(b.at ?? '9999'));
  return {
    valid: refusals.length === 0,
    refusals,
    sourceRef: input.sourceRef?.trim() || null,
    request: input.request,
    endToEnd: span.endToEnd,
    steps,
    reached: Object.values(reading.stages).filter((s) => s.state === 'REACHED').map((s) => s.stage),
  };
}

export interface StoredRehearsal {
  rehearsal: Rehearsal;
  detected: DetectedException[];
  selections: RemedySelection[];
  /** The `cash_events` row that persists the trace; its kind says whether the trace was valid. */
  eventId: string;
  eventKind: 'rehearsal.traced' | 'rehearsal.refused';
}

/**
 * Rehearses one stored, sourced case and persists the trace (LIFE-29-3).
 *
 * Reads the case from the rows (obligations and the money ledger) through the
 * existing readers, detects its exceptions, selects each remedy strictly inside
 * the authority given, traces it, and appends the whole trace to `cash_events` —
 * the append-only audit table that already owns cash history. No new store. A
 * trace the rules refuse (no source, no failure path) is still recorded, as
 * `rehearsal.refused` with its refusals, so a refusal is on record rather than
 * silent and is never mistaken for a demonstration. Nothing is refunded or
 * released here; carrying a remedy out stays with `carryOutApprovedRefund`.
 */
interface StoredCaseInput {
  projectId: string;
  opportunityId: string;
  currency: string;
  sourceRef: string | null;
  actorRef: string;
  signals?: readonly ExceptionSignal[];
  facts?: RemedyFacts;
  authority?: RemedyAuthority;
  declared?: DeclaredTransition[];
  dependencies?: ExternalDependency[];
  recovered?: readonly { exceptionId: string; remedy: Remedy; at: string; by: string }[];
  now?: string;
  /** What the case looked like when traced, so the tick traces a case again only when it changed. */
  fingerprint?: string | null;
}

async function prepareStoredCase(input: StoredCaseInput, observed?: Awaited<ReturnType<typeof detectFromRows>>) {
  const { reading, detected: fromRows } = observed ?? await detectFromRows({
    projectId: input.projectId,
    opportunityId: input.opportunityId,
    currency: input.currency,
    declared: input.declared,
    dependencies: input.dependencies,
    now: input.now,
  });
  const entries = await listMoneyEntries({ projectId: input.projectId, opportunityId: input.opportunityId, limit: 2000 });
  const detected = [...fromRows, ...statedExceptions(input.signals ?? [])];
  const authority: RemedyAuthority =
    input.authority ?? (await remedyAuthorityFor({ projectId: input.projectId, currency: input.currency, at: input.now, record: observed === undefined }));
  const facts = factsFromReading(reading, input.facts);
  const selections = detected.map((exception) => selectRemedy({ reading, exception, facts, authority }));
  const opportunity = await getOpportunity(input.opportunityId);
  const request: CaseRequest | null = opportunity
    ? { at: opportunity.createdAt, ref: opportunity.id, detail: opportunity.title }
    : null;
  const rehearsal = traceCase({ sourceRef: input.sourceRef, request, reading, entries, selections, recovered: input.recovered });
  return { rehearsal, detected, selections, authority, reading, entries };
}

async function persistStoredCase(input: StoredCaseInput, prepared: Awaited<ReturnType<typeof prepareStoredCase>>, decisionRevision?: number): Promise<StoredRehearsal> {
  const { rehearsal, detected, selections, authority } = prepared;
  const eventKind = rehearsal.valid ? 'rehearsal.traced' : 'rehearsal.refused';
  const event = await recordCashEvent({
    projectId: input.projectId,
    opportunityId: input.opportunityId,
    kind: eventKind,
    actorRef: input.actorRef,
    summary: rehearsal.valid
      ? `rehearsed ${rehearsal.steps.length} steps over ${detected.length} exception(s), reaching ${rehearsal.reached.join(', ') || 'no stage'}`
      : `rehearsal refused: ${rehearsal.refusals.join('; ')}`,
    detail: {
      sourceRef: rehearsal.sourceRef,
      fingerprint: input.fingerprint ?? null,
      ...(decisionRevision === undefined ? {} : { decisionRevision, decisionCurrency: input.currency }),
      recovered: input.recovered ?? [],
      valid: rehearsal.valid,
      refusals: rehearsal.refusals,
      request: rehearsal.request,
      endToEnd: rehearsal.endToEnd,
      reached: rehearsal.reached,
      steps: rehearsal.steps,
      exceptions: detected.map((d) => ({ id: d.id, kind: d.kind, source: d.source })),
      authority: { grant: authority.grant ?? null, standing: authority.standing, standingCeilingCents: authority.standingCeilingCents ?? null, approved: authority.approved.map((a) => ({ remedy: a.remedy, approvedBy: a.approvedBy })) },
      decisions: selections.map((s) => ({ exceptionId: s.exception.id, chosen: s.chosen?.remedy ?? null, authorizedBy: s.chosen?.authorizedBy ?? null, needs: s.needs, consequence: s.consequence })),
    },
  });
  return { rehearsal, detected, selections, eventId: event.id, eventKind };
}

export async function rehearseStoredCase(input: StoredCaseInput): Promise<StoredRehearsal> {
  return persistStoredCase(input, await prepareStoredCase(input));
}

// Only ordered, scoped tick decisions count as the current snapshot. The cash
// lock orders concurrent writers even when two records share a timestamp.
function decisionFingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
type CashDecisionEvent = Awaited<ReturnType<typeof cashEventsOfKind>>[number];
function latestDecision(events: readonly CashDecisionEvent[], scope: { projectId: string; opportunityId: string; currency: string }) {
  let revision = 0;
  let fingerprint: string | null = null;
  let origin: string | null = null;
  for (const event of events) {
    if (event.projectId !== scope.projectId || event.opportunityId !== scope.opportunityId) continue;
    const d = event.detail as { decisionRevision?: number; decisionCurrency?: string; fingerprint?: string;
      kind?: unknown; source?: unknown; transitionId?: unknown; agreementId?: unknown } | null;
    if (d?.decisionCurrency !== scope.currency || !Number.isSafeInteger(d.decisionRevision) || d.decisionRevision! <= 0) continue;
    const eventOrigin = event.kind === 'exception.detected' || event.kind === 'exception.corrected'
      ? JSON.stringify([event.kind, d.kind, d.source, d.transitionId, d.agreementId])
      : event.kind === 'rehearsal.traced' || event.kind === 'rehearsal.refused'
        ? JSON.stringify([event.kind, event.detail]) : null;
    if (d.decisionRevision! > revision) {
      revision = d.decisionRevision!;
      fingerprint = typeof d.fingerprint === 'string' ? d.fingerprint : null;
      origin = eventOrigin;
    } else if (d.decisionRevision === revision && (d.fingerprint !== fingerprint || eventOrigin !== origin)) {
      // Contradictory same-version legacy/imported records cannot suppress a fresh reading.
      fingerprint = null;
    }
  }
  return { revision, fingerprint };
}

// These are revisions of the same decision, not a second exception or a remedy.
const EXCEPTION_CORRECTED = 'exception.corrected';
type DecisionScope = { projectId: string; opportunityId: string; currency: string };
async function exceptionHistory(scope: DecisionScope): Promise<CashDecisionEvent[]> {
  return (await Promise.all(['exception.detected', EXCEPTION_CORRECTED].map(kind =>
    cashEventsOfKind(scope.opportunityId, kind)))).flat().filter(event =>
    event.projectId === scope.projectId && event.opportunityId === scope.opportunityId);
}
function historyForException(events: readonly CashDecisionEvent[], exceptionId: string) {
  return events.filter(event => (event.detail as { exceptionId?: unknown } | null)?.exceptionId === exceptionId);
}

function acceptedCorrection(reading: CommitmentReading, transitionId: string, agreementId?: unknown): CommitmentTransition | null {
  const matches = reading.transitions.filter(t => t.id === transitionId);
  if (matches.length !== 1) return null;
  const t = matches[0]!;
  const parties = t.parties.filter(p => p.role === 'agreement' && p.ref.trim());
  if (parties.length !== 1 || (typeof agreementId === 'string' ? parties[0]!.ref !== agreementId :
      t.id !== `acceptance:${parties[0]!.ref}`)) return null;
  return t.stage === 'WORK_ACCEPTED' && t.kind === 'acceptance' && t.outcome === 'DONE' &&
    t.evidence.some(e => e.trim()) && reading.stages.WORK_ACCEPTED.evidence?.includes(t.id) ? t : null;
}

/** A missing exception alone proves nothing. For a row-derived rejection the
 * native accepted-stage evidence explicitly names each delivered, accepted
 * agreement (even in a partially accepted opening). A declared fallback cannot
 * supply this native stage evidence. Only that same transition can close its
 * episode; other kinds need their own positive correction proof. */
async function recordExplicitCorrections(scope: DecisionScope, reading: CommitmentReading,
    detected: readonly DetectedException[], history: readonly CashDecisionEvent[]): Promise<number> {
  if (reading.opportunityId !== scope.opportunityId || reading.currency !== scope.currency) return 0;
  const ids = new Set(detected.map(exception => exception.id));
  let recorded = 0;
  for (const exceptionId of new Set(history.map(event =>
      (event.detail as { exceptionId?: unknown } | null)?.exceptionId).filter((id): id is string => typeof id === 'string'))) {
    if (ids.has(exceptionId)) continue;
    const prior = historyForException(history, exceptionId);
    const latest = latestDecision(prior, scope);
    if (!latest.fingerprint) continue;
    const current = prior.filter(event => {
      const d = event.detail as { decisionRevision?: unknown; fingerprint?: unknown; decisionCurrency?: unknown } | null;
      return d?.decisionCurrency === scope.currency && d.decisionRevision === latest.revision && d.fingerprint === latest.fingerprint;
    });
    if (!current.length || current.some(event => event.kind !== 'exception.detected')) continue;
    type CorrectionOrigin = { kind?: unknown; source?: unknown; transitionId?: unknown; agreementId?: unknown };
    const d = current[0]!.detail as CorrectionOrigin;
    // Identical imported/replayed observations are one decision; disagreeing
    // origin metadata is not positive evidence for a correction.
    if (current.some(event => {
      const other = event.detail as CorrectionOrigin;
      return other.kind !== d.kind || other.source !== d.source || other.transitionId !== d.transitionId ||
        other.agreementId !== d.agreementId;
    })) continue;
    if (d.kind !== 'DISPUTE' || d.source !== 'ROWS' || typeof d.transitionId !== 'string' ||
        exceptionId !== `dispute:${d.transitionId}`) continue;
    const t = acceptedCorrection(reading, d.transitionId, d.agreementId);
    if (!t) continue;
    const fingerprint = decisionFingerprint([scope.currency, 'CORRECTED', exceptionId, t]);
    await recordCashEvent({
      projectId: scope.projectId, opportunityId: scope.opportunityId, kind: EXCEPTION_CORRECTED,
      actorRef: 'BRAIN', summary: 'Recorded rejection explicitly corrected by accepted delivery evidence',
      detail: { exceptionId, decisionCurrency: scope.currency, decisionRevision: latest.revision + 1,
        fingerprint, kind: 'DISPUTE', source: 'ROWS', transitionId: t.id,
        agreementId: t.parties.find(p => p.role === 'agreement')!.ref,
        evidence: t.evidence, supersedesRevision: latest.revision, supersedesFingerprint: latest.fingerprint },
    });
    recorded += 1;
  }
  return recorded;
}
function lastCorrectionRevision(events: readonly CashDecisionEvent[], scope: DecisionScope): number {
  return latestDecision(events.filter(event => event.kind === EXCEPTION_CORRECTED), scope).revision;
}

/**
 * The journey tick's consumer of the commitment model (LIFE-29-3).
 *
 * Reads one deal's commitments from the rows, detects the exceptions the rows
 * show (a missed date, a payment that failed, a rejected delivery, a released
 * commitment, and the buyer's recorded counter-offer or refusal after agreement:
 * a scope change, a cancellation or a dispute), quantifies each one's consequence and works out which remedy
 * each would take, strictly inside the authority the project holds — its live
 * commercial grant, read through `checkCommercialAuthority` — so a remedy the
 * grant covers is chosen and what each other one needs is stated. Nothing is
 * carried out here. Append an initial or changed scoped decision to
 * `cash_events` as `exception.detected`; the exception identity is not the
 * identity of its economic consequence or authority. An identical latest
 * decision is not appended again. A scope change or a dispute
 * is read from the buyer's own recorded answer (`exceptionsFromObservations`),
 * never invented from silence. Nothing is refunded, released or contacted: carrying a remedy out stays
 * with `carryOutApprovedRefund` and a person's approval.
 */
export async function recordDetectedExceptions(input: {
  projectId: string;
  opportunityId: string;
  currency: string;
  now?: string;
}): Promise<{ detected: number; recorded: number }> {
  return serializeCash(input.projectId, input.currency, async () => {
    const opportunity = await getOpportunity(input.opportunityId);
    if (!opportunity || opportunity.projectId !== input.projectId || opportunity.currency !== input.currency) return { detected: 0, recorded: 0 };
    const { reading, detected } = await detectFromRows({ projectId: input.projectId, opportunityId: input.opportunityId, currency: input.currency, now: input.now });
    const prior = await exceptionHistory(input);
    const corrected = await recordExplicitCorrections(input, reading, detected, prior);
    if (detected.length === 0) return { detected: 0, recorded: corrected };
    const seen = new Set<string>();
    // The project's own limits: its live commercial grant, read through the one authority path.
    const authority = await remedyAuthorityFor({ projectId: input.projectId, currency: input.currency, at: input.now });
    const facts = factsFromReading(reading);
    let recorded = corrected;
    for (const exception of detected) {
      if (seen.has(exception.id)) continue;
      seen.add(exception.id);
      const selection = selectRemedy({ reading, exception, facts, authority });
      const previous = historyForException(prior, exception.id);
      const latest = latestDecision(previous, input);
      const fingerprint = decisionFingerprint([input.currency, selection, authority]);
      if (latest.fingerprint === fingerprint) continue;
      await recordCashEvent({
        projectId: input.projectId,
        opportunityId: input.opportunityId,
        kind: 'exception.detected',
        actorRef: 'BRAIN',
        summary: `${exception.kind.toLowerCase().replace(/_/g, ' ')}: ${exception.detail}`.slice(0, 300),
        detail: {
          exceptionId: exception.id,
          decisionRevision: latest.revision + 1,
          decisionCurrency: input.currency,
          fingerprint,
          kind: exception.kind,
          source: exception.source,
          transitionId: exception.transitionId,
          agreementId: agreementOf(reading, exception),
          evidence: exception.evidence,
          consequence: selection.consequence,
          authority: { grant: authority.grant ?? null, standing: authority.standing, standingCeilingCents: authority.standingCeilingCents ?? null },
          remedies: selection.options.map((o) => ({ remedy: o.remedy, feasible: o.feasible, withinAuthority: o.withinAuthority, authorizedBy: o.authorizedBy, needsApproval: o.needsApproval })),
          chosen: selection.chosen?.remedy ?? null,
          authorizedBy: selection.chosen?.authorizedBy ?? null,
          needs: selection.needs,
          safeWork: selection.safeWork,
        },
      });
      recorded += 1;
      // A changed reading is not another refund approval request. raiseNeed can
      // create a new occurrence after resolution; never do that here for a known
      // exception. Preserve the prior request and require a separate adjudication.
      if (previous.length === 0) await raiseRefundApproval({
        projectId: input.projectId, opportunityId: input.opportunityId, reading, selection,
        currency: input.currency, revision: latest.revision + 1, fingerprint,
      });
    }
    return { detected: detected.length, recorded };
  });
}

/*
 * Carrying a remedy out (LIFE-29-3).
 *
 * A refund commits the company's money, so no standing grant covers it and the
 * tick never takes one by itself. When a recorded exception has a feasible
 * refund that is not within authority, the tick asks for exactly that approval
 * as a need — the surface a person already uses to answer Brain (§35) — keyed
 * by the exception, the agreement and the amount. Resolving that need is the
 * approval; withdrawing it is the refusal. The need continuation
 * (`operate.ts`), which already owns "a person answered, now resume the work"
 * and claims each answered need once with a compare-and-swap, hands a resolved
 * one to `carryOutApprovedRemedy`, which carries the refund out through
 * `carryOutApprovedRefund` and the existing bounded refund path. No new store,
 * claim or authority path.
 */
export const REMEDY_APPROVAL_PREFIX = 'remedy-approval:';

interface RemedyApprovalBinding {
  currency: string;
  revision: number;
  amountCents: number;
  fingerprint: string;
}
interface ParsedRemedyApproval {
  remedy: Remedy;
  agreementId: string;
  exceptionId: string;
  binding?: RemedyApprovalBinding;
}

const REMEDY_BINDING_MARKER = ':decision-v1:';

export function remedyApprovalKey(remedy: Remedy, agreementId: string, exceptionId: string, binding?: RemedyApprovalBinding): string {
  const base = `${REMEDY_APPROVAL_PREFIX}${remedy}:${agreementId}:${exceptionId}`;
  return binding ? `${base}${REMEDY_BINDING_MARKER}${binding.currency}:${binding.revision}:${binding.amountCents}:${binding.fingerprint}` : base;
}

export function parseRemedyApprovalKey(key: string | null | undefined): ParsedRemedyApproval | null {
  if (!key?.startsWith(REMEDY_APPROVAL_PREFIX)) return null;
  const rest = key.slice(REMEDY_APPROVAL_PREFIX.length);
  const first = rest.indexOf(':');
  const second = first < 0 ? -1 : rest.indexOf(':', first + 1);
  if (first <= 0 || second <= first + 1 || second === rest.length - 1) return null;
  const remedy = rest.slice(0, first) as Remedy;
  if (!REMEDIES.includes(remedy)) return null;
  const agreementId = rest.slice(first + 1, second);
  const exceptionAndBinding = rest.slice(second + 1);
  const marker = exceptionAndBinding.lastIndexOf(REMEDY_BINDING_MARKER);
  if (marker === -1) return { remedy, agreementId, exceptionId: exceptionAndBinding };
  const parts = exceptionAndBinding.slice(marker + REMEDY_BINDING_MARKER.length).split(':');
  const [currency, revisionText, amountText, fingerprint] = parts;
  const revision = Number(revisionText), amountCents = Number(amountText);
  if (marker === 0 || parts.length !== 4 || !currency || !/^[A-Z]{3}$/.test(currency) ||
      !Number.isSafeInteger(revision) || revision <= 0 || String(revision) !== revisionText ||
      !Number.isSafeInteger(amountCents) || amountCents <= 0 || String(amountCents) !== amountText ||
      !fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint)) return null;
  return { remedy, agreementId, exceptionId: exceptionAndBinding.slice(0, marker), binding: { currency, revision, amountCents, fingerprint } };
}

/** The agreement an exception's transition belongs to, read from the transition's own parties. */
function agreementOf(reading: CommitmentReading, exception: DetectedException): string | null {
  const t = reading.transitions.find((one) => one.id === exception.transitionId);
  return t?.parties.find((p) => p.role === 'agreement')?.ref ?? null;
}

async function raiseRefundApproval(input: {
  projectId: string;
  opportunityId: string;
  reading: CommitmentReading;
  selection: RemedySelection;
  currency: string;
  revision: number;
  fingerprint: string;
}): Promise<void> {
  const { selection } = input;
  if (selection.chosen) return;
  const refund = selection.options.find((o) => o.remedy === 'APPROVED_REFUND');
  if (!refund || !refund.feasible || refund.withinAuthority) return;
  const amount = refund.costCents;
  if (amount === null || !Number.isInteger(amount) || amount <= 0) return;
  const agreementId = agreementOf(input.reading, selection.exception);
  if (!agreementId) return;
  const kind = selection.exception.kind.toLowerCase().replace(/_/g, ' ');
  await raiseNeed({
    projectId: input.projectId,
    opportunityId: input.opportunityId,
    actorRef: 'BRAIN',
    blockedAction: `Refund ${amount} cents to the buyer as the remedy for a ${kind}`,
    whyItMatters: `${selection.exception.detail}. A refund commits the company's money, so it needs a person's approval for this case.`.slice(0, 500),
    recommendedPath: 'Resolve this need to approve the refund; Brain then carries it out through the bounded refund path, for at most the amount stated. Withdraw it to decline.',
    expectedCostCents: amount,
    setupEffort: 'One decision by a project owner or administrator.',
    nextStep: 'Resolve to approve, or withdraw to decline.',
    completionCondition: `A project owner or administrator resolves this need, approving a refund of at most ${amount} cents on agreement ${agreementId}.`,
    requestKey: remedyApprovalKey('APPROVED_REFUND', agreementId, selection.exception.id, {
      currency: input.currency, revision: input.revision, amountCents: amount, fingerprint: input.fingerprint,
    }),
  });
}

/** Whether a person may approve a refund: the Cash Mode owner, or an active project owner or administrator. */
async function mayApproveRefund(projectId: string, userId: string): Promise<boolean> {
  const mode = await getCashMode(projectId);
  if (mode?.ownerUserId === userId) return true;
  const membership = await getMembership(projectId, 'HUMAN', userId);
  return Boolean(membership?.active && (membership.role === 'OWNER' || membership.role === 'ADMIN'));
}

export const REMEDY_CARRIED_OUT = 'remedy.carried_out';
export const REMEDY_REFUSED = 'remedy.refused';
/** Linked refund outcome awaiting or lacking confirmed recovery; never another approval or effect. */
export const REMEDY_REFUND_OUTCOME = 'remedy.refund_outcome';

/**
 * The authority a remedy was carried out or refused under (INT-38-AUTHORITY,
 * §34), written into every REMEDY_CARRIED_OUT / REMEDY_REFUSED event.
 *
 * It is read, never decided here: a remedy that is a commercial action is
 * judged by `checkCommercialAuthority` at the moment of effect, and its grant,
 * policy version, consequence class, cause and disposition are copied from
 * that decision and the AUTHORITY_DECISION row it wrote. A remedy that is no
 * commercial action (a refund, a renegotiation, an orderly cancellation) is
 * authorized by the per-case approval a person gave — the cash need whose id
 * is `approvalRequestId` — and says explicitly that it needed no commercial
 * action. Either way the project's emergency stop is re-read at the moment of
 * effect, so a stop, a revocation or an expiry between the approval and the
 * effect refuses the remedy and leaves `obligations` naming what stays owed.
 */
export interface RemedyAuthorityRecord {
  /**
   * GRANT: a live commercial grant (or an owner's stored answer the grant path
   * applied) decided it. OWNER_APPROVAL: a person's per-case approval is the
   * authority. NOT_APPROVED: no approval reached the effect. NOT_EVALUATED:
   * nothing here performs this remedy, so no authority was asked for.
   */
  basis: 'GRANT' | 'OWNER_APPROVAL' | 'NOT_APPROVED' | 'NOT_EVALUATED';
  /** The commercial action the remedy is, or null when it is none. */
  commercialAction: CommercialAction | null;
  /** False when the remedy is no commercial action and so needed none — stated, never left implicit. */
  commercialActionNeeded: boolean;
  /** The cash need a person resolved to approve this case, when one did. */
  approvalRequestId: string | null;
  approvedBy: string | null;
  grantId: string | null;
  grantName: string | null;
  policyVersion: number | null;
  consequenceClass: ConsequenceClass | null;
  /** The ledger's machine cause (OWNER_APPROVED, ALLOWED, EMERGENCY_STOP, REVOKED, …) or this file's own for a non-commercial remedy. */
  cause: string | null;
  disposition: 'AUTHORIZED' | 'PROPOSED' | 'REFUSED' | null;
  /** The AUTHORITY_DECISION row the check wrote, when it wrote one. */
  decisionId: string | null;
  /** Whether the stop was on when the effect was reached. Null: not read, because no effect was reached. */
  emergencyStop: boolean | null;
  /** Whether the authority allowed the effect at the moment it was reached. */
  allowed: boolean;
  reason: string;
  /** On a refusal at the moment of effect: what stays owed. */
  obligations: RemedyObligations | null;
  checkedAt: string;
}

export interface RemedyObligations {
  /** The remedy itself is still owed to the buyer: nothing was paid, released or sent. */
  remedy: { remedy: Remedy; agreementId: string; exceptionId: string; amountCents: number | null };
  /** The project's commitments still held, which stay tracked and accounted for. */
  heldCents: number;
  heldCommitmentIds: string[];
}

async function obligationsLeft(projectId: string, remedy: RemedyObligations['remedy']): Promise<RemedyObligations> {
  const held = (await listCommitments(projectId)).filter((one) => one.state === 'HELD').map((one) => one.id);
  return { remedy, heldCents: await heldCentsForProject(projectId), heldCommitmentIds: held };
}

/** An authority record for a remedy that never reached its effect. */
function authorityNotReached(input: {
  remedy: Remedy;
  basis: 'NOT_APPROVED' | 'NOT_EVALUATED';
  approvalRequestId: string | null;
  approvedBy: string | null;
  reason: string;
}): RemedyAuthorityRecord {
  const action = REMEDY_ACTION[input.remedy];
  return {
    basis: input.basis,
    commercialAction: action,
    commercialActionNeeded: action !== null,
    approvalRequestId: input.approvalRequestId,
    approvedBy: input.approvedBy,
    grantId: null,
    grantName: null,
    policyVersion: null,
    consequenceClass: action ? classifyAction(action) : null,
    cause: null,
    disposition: null,
    decisionId: null,
    emergencyStop: null,
    allowed: false,
    reason: input.reason,
    obligations: null,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Reads, at the moment of effect, the authority a remedy may be carried out
 * under — through the existing path only. A commercial remedy is judged by
 * `checkCommercialAuthority` (which itself reads the stop, the live grant, a
 * revocation and the owner's stored answers, and records the decision and any
 * suspension); a non-commercial one rests on the person's approval and is
 * refused while the emergency stop is on. Nothing is performed here.
 */
export async function remedyAuthorityAtEffect(input: {
  projectId: string;
  opportunityId: string | null;
  remedy: Remedy;
  agreementId: string;
  exceptionId: string;
  amountCents: number | null;
  approvalRequestId: string | null;
  approvedBy: string | null;
  at?: string;
}): Promise<RemedyAuthorityRecord> {
  const checkedAt = input.at ?? new Date().toISOString();
  const action = REMEDY_ACTION[input.remedy];
  const owed = { remedy: input.remedy, agreementId: input.agreementId, exceptionId: input.exceptionId, amountCents: input.amountCents };
  if (!action) {
    const stopped = await emergencyStopOn(input.projectId);
    const approved = Boolean(input.approvedBy && input.approvalRequestId);
    const allowed = approved && !stopped;
    return {
      basis: approved ? 'OWNER_APPROVAL' : 'NOT_APPROVED',
      commercialAction: null,
      commercialActionNeeded: false,
      approvalRequestId: input.approvalRequestId,
      approvedBy: input.approvedBy,
      grantId: null,
      grantName: null,
      policyVersion: null,
      consequenceClass: 'EXTERNALLY_CONSEQUENTIAL',
      cause: stopped ? 'EMERGENCY_STOP' : approved ? 'OWNER_APPROVED' : 'NO_AUTHORITY',
      disposition: allowed ? 'AUTHORIZED' : 'REFUSED',
      decisionId: null,
      emergencyStop: stopped,
      allowed,
      reason: stopped
        ? 'the emergency stop is on, so the approved remedy was not carried out; what it owes stays owed'
        : approved
          ? `${input.remedy} is no commercial action, so it needed none; it was authorized by a person's approval of this case`
          : `${input.remedy} commits the company and no person approved it for this case`,
      obligations: allowed ? null : await obligationsLeft(input.projectId, owed),
      checkedAt,
    };
  }
  const decision = await checkCommercialAuthority({
    projectId: input.projectId,
    action,
    at: input.at,
    opportunityId: input.opportunityId,
    subjectRef: input.approvalRequestId,
    ...actionContext({ principal: input.approvedBy ?? BRAIN_PRINCIPAL, amountCents: input.amountCents }),
  });
  const row = decision.decisionId
    ? (await cashEventsOfKindInProject(input.projectId, AUTHORITY_DECISION_KIND)).find((one) => one.id === decision.decisionId)
    : undefined;
  const detail = (row?.detail ?? {}) as { cause?: unknown; disposition?: unknown; consequenceClass?: unknown; approvalNeedId?: unknown };
  const cause = typeof detail.cause === 'string' ? detail.cause : null;
  const disposition = detail.disposition === 'AUTHORIZED' || detail.disposition === 'PROPOSED' || detail.disposition === 'REFUSED'
    ? detail.disposition
    : decision.ok ? 'AUTHORIZED' : 'REFUSED';
  const stopped = cause === 'EMERGENCY_STOP' ? true : await emergencyStopOn(input.projectId);
  const allowed = decision.ok && !stopped;
  return {
    basis: 'GRANT',
    commercialAction: action,
    commercialActionNeeded: true,
    approvalRequestId: input.approvalRequestId ?? (typeof detail.approvalNeedId === 'string' ? detail.approvalNeedId : null),
    approvedBy: input.approvedBy,
    grantId: decision.authority?.id ?? null,
    grantName: decision.authority?.name ?? null,
    policyVersion: decision.policyVersion,
    consequenceClass: (typeof detail.consequenceClass === 'string' ? detail.consequenceClass : classifyAction(action)) as ConsequenceClass | null,
    cause,
    disposition: allowed ? disposition : 'REFUSED',
    decisionId: decision.decisionId ?? null,
    emergencyStop: stopped,
    allowed,
    reason: decision.reason,
    obligations: allowed ? null : await obligationsLeft(input.projectId, owed),
    checkedAt,
  };
}

/**
 * Carries out the remedy a person approved by resolving its need. Called once
 * per answered need by the need continuation, which claimed it first. A
 * refusal is recorded and never retried (§26); the refund path's own key joins
 * a repeat of the same request rather than paying twice. Every event it writes
 * names the authority it acted under (`RemedyAuthorityRecord`), and the
 * authority is re-read at the moment of effect, so a stop, revocation or
 * expiry after the approval refuses the remedy rather than carrying it out.
 */
// Runs under the existing fresh refund authorization lock. A historical
// resolved need does not itself approve today's materially changed decision.
// This is a read-only proof; it neither refreshes the decision nor raises a need.
async function freshRemedyApprovalHold(need: CashNeed, key: ParsedRemedyApproval, approvedBy: string): Promise<string | null> {
  const binding = key.binding;
  if (!binding || !need.opportunityId) return 'This approval has no immutable scoped decision binding; an existing refund may be reconciled, but no fresh refund is authorized.';
  if (need.expectedCostCents !== binding.amountCents) return 'The approved refund amount differs from its saved decision binding.';
  const scope = { projectId: need.projectId, opportunityId: need.opportunityId, currency: binding.currency };
  const opportunity = await getOpportunity(scope.opportunityId);
  const mode = await getCashMode(scope.projectId);
  if (!opportunity || opportunity.projectId !== scope.projectId || opportunity.currency !== scope.currency || mode?.currency !== scope.currency) return 'The approved refund no longer matches the current project, opening or currency.';
  const current = await detectFromRows(scope);
  const matching = current.detected.filter((one) => one.id === key.exceptionId);
  if (matching.length !== 1 || agreementOf(current.reading, matching[0]!) !== key.agreementId) return 'The original scoped exception or agreement is no longer established.';
  const authority = await remedyAuthorityFor({ projectId: scope.projectId, currency: scope.currency, record: false });
  const selection = selectRemedy({ reading: current.reading, exception: matching[0]!, facts: factsFromReading(current.reading), authority });
  const refund = selection.options.find((o) => o.remedy === 'APPROVED_REFUND');
  if (selection.chosen || !refund?.feasible || refund.withinAuthority || refund.costCents !== binding.amountCents) return 'The current decision no longer calls for exactly the approved refund.';
  const prior = historyForException(await exceptionHistory(scope), key.exceptionId);
  const latest = latestDecision(prior, scope);
  if (latest.revision !== binding.revision || latest.fingerprint !== binding.fingerprint ||
      decisionFingerprint([scope.currency, selection, authority]) !== binding.fingerprint) return 'The approved exception decision has changed or is no longer current.';
  if (!(await mayApproveRefund(scope.projectId, approvedBy)) || await emergencyStopOn(scope.projectId)) return 'The approver or emergency-stop authority changed before fresh refund authorization.';
  return null;
}

export async function carryOutApprovedRemedy(need: CashNeed): Promise<{ ok: boolean; note: string }> {
  const key = parseRemedyApprovalKey(need.requestKey);
  if (!key) return { ok: false, note: 'This need does not approve a remedy.' };
  const record = async (ok: boolean, note: string, approvedBy: string | null, authority: RemedyAuthorityRecord, refund?: RemedyRefundLink): Promise<{ ok: boolean; note: string }> => {
    await recordCashEvent({
      projectId: need.projectId,
      opportunityId: need.opportunityId,
      kind: ok ? REMEDY_CARRIED_OUT : refund ? REMEDY_REFUND_OUTCOME : REMEDY_REFUSED,
      actorRef: approvedBy ?? 'BRAIN',
      summary: `${key.remedy.toLowerCase().replace(/_/g, ' ')}: ${note}`.slice(0, 300),
      detail: {
        needId: need.id,
        exceptionId: key.exceptionId,
        remedy: key.remedy,
        agreementId: key.agreementId,
        amountCents: need.expectedCostCents,
        ...(key.binding ? { decisionBinding: key.binding } : {}),
        ...(refund ? { refund } : {}),
        approvedBy,
        ok,
        note,
        authority,
      },
    });
    return { ok, note };
  };
  const notReached = (basis: 'NOT_APPROVED' | 'NOT_EVALUATED', approvedBy: string | null, reason: string) =>
    authorityNotReached({ remedy: key.remedy, basis, approvalRequestId: need.id, approvedBy, reason });
  if (need.state !== 'RESOLVED') {
    const note = `The approval was ${need.state.toLowerCase()}, so nothing was carried out.`;
    return record(false, note, need.resolvedByUserId, notReached('NOT_APPROVED', need.resolvedByUserId, note));
  }
  const approvedBy = need.resolvedByUserId;
  if (!approvedBy || approvedBy === 'BRAIN') {
    const note = 'No person resolved this need, so nothing was approved.';
    return record(false, note, null, notReached('NOT_APPROVED', null, note));
  }
  if (!(await mayApproveRefund(need.projectId, approvedBy))) {
    const note = 'The person who resolved this need may not approve a refund (it needs a project owner or administrator).';
    return record(false, note, approvedBy, notReached('NOT_APPROVED', approvedBy, note));
  }
  if (key.remedy !== 'APPROVED_REFUND') {
    const note = `Nothing here carries out ${key.remedy}.`;
    return record(false, note, approvedBy, notReached('NOT_EVALUATED', approvedBy, note));
  }
  const amount = need.expectedCostCents;
  if (amount === null || !Number.isSafeInteger(amount) || amount <= 0 || !need.opportunityId) {
    const note = 'The approval states no amount.';
    return record(false, note, approvedBy, notReached('NOT_APPROVED', approvedBy, note));
  }
  if (key.binding && amount !== key.binding.amountCents) {
    const note = 'The approved refund amount differs from its immutable decision binding.';
    return record(false, note, approvedBy, notReached('NOT_APPROVED', approvedBy, note));
  }
  // The moment of effect: the stop and the authority are read now, not when the approval was given.
  const authority = await remedyAuthorityAtEffect({
    projectId: need.projectId,
    opportunityId: need.opportunityId,
    remedy: key.remedy,
    agreementId: key.agreementId,
    exceptionId: key.exceptionId,
    amountCents: amount,
    approvalRequestId: need.id,
    approvedBy,
  });
  if (!authority.allowed) return record(false, `Refused at the moment of effect: ${authority.reason}.`, approvedBy, authority);
  let freshHold: string | null = null;
  const done = await carryOutApprovedRefund({
    projectId: need.projectId,
    agreementId: key.agreementId,
    amountCents: amount,
    reason: `Approved remedy for ${key.exceptionId}: ${need.resolution ?? 'approved'}`,
    approval: { approvedBy, ceilingCents: amount },
    remedyGuard: {
      opportunityId: need.opportunityId,
      ...(key.binding ? { currency: key.binding.currency } : {}),
      beforeFreshAuthorize: async () => {
        freshHold = await freshRemedyApprovalHold(need, key, approvedBy)
          .catch(() => 'The current approved remedy decision could not be read; no fresh refund was authorized.');
        return freshHold;
      },
    },
  });
  if (done.ok) {
    const approvedAt = Date.parse(need.resolvedAt ?? '');
    const authorizedAt = Date.parse(done.refund.authorizedAt);
    if (!Number.isFinite(approvedAt) || !Number.isFinite(authorizedAt) || authorizedAt < approvedAt) {
      return record(false, 'The confirmed refund predates or cannot be linked to this exact approval; preserve its original receipt, do not claim new recovery.', approvedBy, authority, done.refund);
    }
    return record(true, done.detail, approvedBy, authority, done.refund);
  }
  if (freshHold) return record(false, done.reason, approvedBy, {
    ...notReached('NOT_APPROVED', approvedBy, freshHold),
    obligations: await obligationsLeft(need.projectId, { remedy: key.remedy, agreementId: key.agreementId, exceptionId: key.exceptionId, amountCents: amount }),
  });
  return record(false, done.reason, approvedBy, {
    ...authority,
    obligations: await obligationsLeft(need.projectId, { remedy: key.remedy, agreementId: key.agreementId, exceptionId: key.exceptionId, amountCents: amount }),
  }, done.refund);
}

type RecoveredRemedy = { exceptionId: string; remedy: Remedy; at: string; by: string; decisionBinding?: RemedyApprovalBinding };
/** Recovery decisions actually carried out on this case, for the trace. The
 * historical reader stays independent of whether that episode is still current. */
export async function recoveredRemedies(opportunityId: string, projectId?: string, includeBinding = false): Promise<RecoveredRemedy[]> {
  const opportunity = await getOpportunity(opportunityId).catch(() => null);
  if (!opportunity || (projectId !== undefined && opportunity.projectId !== projectId)) return [];
  const scope = opportunity.projectId;
  const events = (await Promise.all([REMEDY_CARRIED_OUT, REMEDY_REFUND_OUTCOME].map(kind => cashEventsOfKind(opportunityId, kind))))
    .flat().filter(event => event.projectId === scope && event.opportunityId === opportunityId);
  if (!events.length) return [];
  const obligations = await readObligations(opportunityId).catch(() => []);
  const recovered: RecoveredRemedy[] = [];
  const counted = new Set<string>();
  for (const event of events) {
    const d = (event.detail ?? {}) as { exceptionId?: unknown; remedy?: unknown; approvedBy?: unknown; agreementId?: unknown;
      needId?: unknown; amountCents?: unknown; refund?: Partial<RemedyRefundLink>; decisionBinding?: RemedyApprovalBinding; ok?: unknown };
    const exceptionId = typeof d.exceptionId === 'string' ? d.exceptionId : '';
    const remedy = d.remedy as Remedy;
    if (!exceptionId || !REMEDIES.includes(remedy)) continue;
    if (remedy !== 'APPROVED_REFUND') {
      if (event.kind === REMEDY_CARRIED_OUT) recovered.push({ exceptionId, remedy, at: event.createdAt, by: String(d.approvedBy ?? event.actorRef) });
      continue;
    }
    if (typeof d.agreementId !== 'string' || typeof d.needId !== 'string' || typeof d.approvedBy !== 'string' || !d.approvedBy ||
        typeof d.amountCents !== 'number' || !Number.isSafeInteger(d.amountCents) || d.amountCents <= 0) continue;
    const matching = obligations.filter(o => scopedRefundObligation(o, scope, opportunityId, d.agreementId as string, opportunity.currency));
    if (matching.length !== 1) continue;
    const obligation = matching[0]!;
    if (d.decisionBinding && (d.decisionBinding.currency !== obligation.agreement.currency || d.decisionBinding.amountCents !== d.amountCents)) continue;
    const need = await getNeed(d.needId).catch(() => null);
    const parsed = parseRemedyApprovalKey(need?.requestKey);
    if (!need || need.projectId !== scope || need.opportunityId !== opportunityId || need.state !== 'RESOLVED' ||
        need.resolvedByUserId !== d.approvedBy || need.expectedCostCents !== d.amountCents || !need.resolvedAt ||
        !parsed || parsed.remedy !== remedy || parsed.exceptionId !== exceptionId || parsed.agreementId !== d.agreementId ||
        (parsed.binding && (parsed.binding.currency !== obligation.agreement.currency || parsed.binding.amountCents !== d.amountCents))) continue;
    if (d.decisionBinding && (!parsed.binding || d.decisionBinding.revision !== parsed.binding.revision ||
        d.decisionBinding.fingerprint !== parsed.binding.fingerprint)) continue;
    const from = Date.parse(need.resolvedAt), to = Date.parse(event.createdAt);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) continue;
    const reason = `Approved remedy for ${exceptionId}: ${need.resolution ?? 'approved'}`;
    const inOriginalWindow = (r: RefundReading) => r.reason === reason && r.amountCents === d.amountCents &&
      Date.parse(r.authorizedAt) >= from && Date.parse(r.authorizedAt) <= to;
    let candidates: RefundReading[];
    if (Object.hasOwn(d, 'refund')) {
      const link = d.refund;
      if (!link || link.fulfillmentId !== obligation.fulfillment?.id || link.currency !== obligation.agreement.currency ||
          link.amountCents !== d.amountCents || typeof link.refundKey !== 'string' || !link.refundKey || link.reason !== reason ||
          (!!parsed.binding && !d.decisionBinding)) continue;
      candidates = obligation.refunds.filter(r => inOriginalWindow(r) && r.refundKey === link.refundKey && r.authorizedAt === link.authorizedAt);
    } else {
      // Legacy carried-out rows contain no reservation key. Only the exact original need and a unique
      // contemporaneous authorization can recover that history; never attach a later retry by resemblance.
      if (event.kind !== REMEDY_CARRIED_OUT || d.ok !== true) continue;
      candidates = obligation.refunds.filter(inOriginalWindow);
    }
    if (candidates.length !== 1) continue;
    const refund = candidates[0]!;
    const identity = refundLedgerKey(obligation.fulfillment!.id, refund.refundKey);
    if (counted.has(identity)) continue;
    const at = await confirmedRefundAt(scope, obligation, refund);
    if (!at) continue;
    counted.add(identity);
    recovered.push({ exceptionId, remedy, at, by: d.approvedBy,
      ...(includeBinding && parsed.binding ? { decisionBinding: parsed.binding } : {}) });
  }
  return recovered;
}

/** Where a case came from, as the opportunity records it. Null: it names no source. */
export function caseSourceRef(opportunity: { source: string | null; sourceClaimId: string | null }): string | null {
  const source = opportunity.source?.trim();
  if (source) return source;
  return opportunity.sourceClaimId ? `claim:${opportunity.sourceClaimId}` : null;
}

/**
 * The journey tick's entry to the rehearsal (LIFE-29-3): a real, sourced case
 * whose rows show a failure is traced through `rehearseStoredCase`, and traced
 * again only when the case changed — a new transition or outcome, a new
 * exception, a remedy carried out. A case that names no source is not traced:
 * a rehearsal is of a real, sourced case, and an unsourced one is left alone
 * rather than recorded as a refusal every tick.
 */
/** The exact tick decision, without recording corrections or any event. */
async function prepareTickCase(input: DecisionScope & { now?: string }, sourceRef: string,
    observed: Awaited<ReturnType<typeof detectFromRows>>, history: readonly CashDecisionEvent[]) {
  const episodes = [...new Set(observed.detected.map(d => d.id))].sort().map(id => {
    const events = historyForException(history, id);
    return { id, correctedThrough: lastCorrectionRevision(events, input), current: latestDecision(events, input) };
  });
  // Rehearse a positively observed correction as a changed (not qualifying)
  // reading once; a missing/unreadable source alone is not a correction.
  const latestCorrections = history.filter(event => {
    if (event.kind !== EXCEPTION_CORRECTED) return false;
    const d = event.detail as { exceptionId?: unknown; decisionRevision?: unknown; decisionCurrency?: unknown; fingerprint?: unknown;
      transitionId?: unknown; agreementId?: unknown } | null;
    if (typeof d?.exceptionId !== 'string' || d.decisionCurrency !== input.currency ||
        observed.detected.some(e => e.id === d.exceptionId)) return false;
    const latest = latestDecision(historyForException(history, d.exceptionId), input);
    return latest.revision === d.decisionRevision && latest.fingerprint === d.fingerprint &&
      typeof d.transitionId === 'string' && !!acceptedCorrection(observed.reading, d.transitionId, d.agreementId);
  });
  if (observed.detected.length === 0 && latestCorrections.length === 0) return null;
  const historical = await recoveredRemedies(input.opportunityId, input.projectId, true);
  const recovered = historical.filter(receipt => {
    const episode = episodes.find(e => e.id === receipt.exceptionId);
    if (!episode) return false;
    const binding = receipt.decisionBinding;
    if (!binding) return episode.correctedThrough === 0; // legacy historical proof only before any correction
    if (binding.currency !== input.currency || binding.revision <= episode.correctedThrough ||
        binding.revision > episode.current.revision) return false;
    const bound = historyForException(history, receipt.exceptionId).filter(event => {
      const d = event.detail as { decisionRevision?: unknown; decisionCurrency?: unknown } | null;
      return d?.decisionCurrency === input.currency && d.decisionRevision === binding.revision;
    });
    return bound.every(event => event.kind === 'exception.detected') &&
      latestDecision(bound, input).fingerprint === binding.fingerprint;
  }).map(({ decisionBinding: _binding, ...receipt }) => receipt);
  const request = { ...input, sourceRef, actorRef: 'BRAIN', recovered };
  const prepared = await prepareStoredCase(request, observed);
  // Fingerprint the exact prepared decision and trace that will be persisted,
  // not just transition IDs or a second read of a changing case.
  const fingerprint = decisionFingerprint([input.currency, prepared.rehearsal, prepared.selections, prepared.authority, prepared.reading, recovered,
    ...(episodes.some(e => e.correctedThrough > 0) || latestCorrections.length
      ? [episodes, [...new Set(latestCorrections.map(event => {
        const d = event.detail as { exceptionId: string; decisionRevision: number; fingerprint: string };
        return decisionFingerprint([d.exceptionId, d.decisionRevision, d.fingerprint]);
      }))].sort()] : [])]);
  return { request, prepared, fingerprint };
}

/** The release reader must not treat an older corrected episode or another
 * scope as current proof. Reuse the same decision/trace preparation as the
 * tick, with no authority audit or effect writes. */
export async function currentExceptionProbeEvidence(input: DecisionScope) {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity || opportunity.projectId !== input.projectId || opportunity.currency !== input.currency) {
    return { detected: 0, missing: 'unreadable opportunity scope', trace: null };
  }
  const observed = await detectFromRows(input);
  const history = await exceptionHistory(input);
  const authority = await remedyAuthorityFor({ projectId: input.projectId, currency: input.currency, record: false });
  const facts = factsFromReading(observed.reading);
  const distinct = [...new Map(observed.detected.map(e => [e.id, e])).values()];
  for (const exception of distinct) {
    const events = historyForException(history, exception.id);
    const latest = latestDecision(events, input);
    const fingerprint = decisionFingerprint([input.currency, selectRemedy({ reading: observed.reading, exception, facts, authority }), authority]);
    const matching = events.filter(event => {
      const d = event.detail as { decisionCurrency?: unknown; decisionRevision?: unknown } | null;
      return d?.decisionCurrency === input.currency && d.decisionRevision === latest.revision;
    });
    if (latest.fingerprint !== fingerprint || !matching.length || matching.some(event => event.kind !== 'exception.detected')) {
      return { detected: distinct.length, missing: exception.id, trace: null };
    }
  }
  const sourceRef = caseSourceRef(opportunity);
  const current = sourceRef ? await prepareTickCase(input, sourceRef, observed, history) : null;
  if (!current?.prepared.rehearsal.valid) return { detected: distinct.length, missing: null, trace: null };
  const prior = (await Promise.all(['rehearsal.traced', 'rehearsal.refused'].map(kind =>
    cashEventsOfKind(input.opportunityId, kind)))).flat().filter(event =>
    event.projectId === input.projectId && event.opportunityId === input.opportunityId);
  const latest = latestDecision(prior, input);
  const matching = prior.filter(event => {
    const d = event.detail as { decisionRevision?: unknown; decisionCurrency?: unknown } | null;
    return d?.decisionCurrency === input.currency && d.decisionRevision === latest.revision;
  });
  // Unversioned manual/legacy traces remain history; a genuine matching
  // current tick trace can be recorded on the next ordinary read.
  if (latest.fingerprint !== current.fingerprint || !matching.length ||
      matching.some(event => event.kind !== 'rehearsal.traced')) {
    return { detected: distinct.length, missing: null, trace: null };
  }
  // Return the persisted record, not a newly prepared rehearsal masquerading
  // as an observed receipt. Contradictory same-version detail fails closed.
  const detail = matching[0]!.detail;
  if (matching.some(event => decisionFingerprint(event.detail) !== decisionFingerprint(detail))) {
    return { detected: distinct.length, missing: null, trace: null };
  }
  return { detected: distinct.length, missing: null, trace: detail };
}

export async function rehearseCaseOnTick(input: {
  projectId: string;
  opportunityId: string;
  currency: string;
  now?: string;
}): Promise<{ rehearsed: boolean; eventKind: StoredRehearsal['eventKind'] | null }> {
  return serializeCash(input.projectId, input.currency, async () => {
    const opportunity = await getOpportunity(input.opportunityId);
    if (!opportunity || opportunity.projectId !== input.projectId || opportunity.currency !== input.currency) return { rehearsed: false, eventKind: null };
    const sourceRef = caseSourceRef(opportunity);
    if (!sourceRef) return { rehearsed: false, eventKind: null };
    const observed = await detectFromRows({ projectId: input.projectId, opportunityId: input.opportunityId, currency: input.currency, now: input.now });
    let history = await exceptionHistory(input);
    if (await recordExplicitCorrections(input, observed.reading, observed.detected, history)) history = await exceptionHistory(input);
    const current = await prepareTickCase(input, sourceRef, observed, history);
    if (!current) return { rehearsed: false, eventKind: null };
    const { request, prepared, fingerprint } = current;
    const prior = (await Promise.all(['rehearsal.traced', 'rehearsal.refused'].map((kind) =>
      cashEventsOfKind(input.opportunityId, kind)))).flat();
    const latest = latestDecision(prior, input);
    if (latest.fingerprint === fingerprint) return { rehearsed: false, eventKind: null };
    const stored = await persistStoredCase({ ...request, fingerprint }, prepared, latest.revision + 1);
    return { rehearsed: true, eventKind: stored.eventKind };
  });
}
