/**
 * The vocabulary of a deal before and around the agreement: what the buyer
 * said, what was agreed, and what a finished deal taught. The obligation an
 * agreement creates — its work, delivery, acceptance and refunds — is
 * `cashFulfillment.ts`; the ownership matrix is docs/POST-SALE.md.
 *
 * Every set here is closed and matched exactly, for §8's reason one domain
 * along: a buyer's reply, an agreement and a delivery are the facts that decide
 * whether money is owed, so none of them may be a free-text label somebody
 * matched with a substring.
 */

export const OBSERVATION_KINDS = [
  /** The buyer answered. Says nothing about whether they will pay. */
  'BUYER_REPLIED',
  /** The buyer accepted the offer as sent. Evidence for an agreement, not one. */
  'BUYER_ACCEPTED',
  /** The buyer proposed different terms; the amount is theirs. */
  'BUYER_COUNTERED',
  'BUYER_DECLINED',
  /** Historical derived no-reply marker; not verified delivery or mature silence. */
  'BUYER_SILENT',
  /** The channel itself refused: a bounce, a closed inbox, a wrong number. */
  'CONTACT_UNDELIVERABLE',
] as const;
export type ObservationKind = (typeof OBSERVATION_KINDS)[number];

export const OBSERVATION_SOURCES = ['PROVIDER', 'PERSON', 'BRAIN'] as const;
export type ObservationSource = (typeof OBSERVATION_SOURCES)[number];

export const AGREEMENT_EVIDENCE_KINDS = [
  'SIGNED_AGREEMENT',
  'WRITTEN_ACCEPTANCE',
  'PURCHASE_ORDER',
  'PROVIDER_RECORD',
] as const;
export type AgreementEvidenceKind = (typeof AGREEMENT_EVIDENCE_KINDS)[number];

export const AGREEMENT_STATES = ['AGREED', 'RELEASED'] as const;
export type AgreementState = (typeof AGREEMENT_STATES)[number];

export const OUTCOME_KINDS = [
  'CONTACT_RESULT',
  'OFFERED_PRICE',
  'ACCEPTED_PRICE',
  'TIME_TO_AGREEMENT',
  'FULFILLMENT_DURATION',
  'ACTUAL_COST',
  'REFUNDED',
  'REALIZED_CONTRIBUTION',
  'FAILURE_REASON',
] as const;
export type OutcomeKind = (typeof OUTCOME_KINDS)[number];

export function isOneOf<T extends string>(set: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (set as readonly string[]).includes(value);
}

export interface CashObservation {
  id: string;
  projectId: string;
  opportunityId: string;
  kind: ObservationKind;
  source: ObservationSource;
  channel: string | null;
  evidenceRef: string;
  amountCents: number | null;
  currency: string | null;
  note: string | null;
  observedAt: string;
  recordedBy: string;
  requestKey: string;
  createdAt: string;
}

export interface CashAgreement {
  id: string;
  projectId: string;
  opportunityId: string;
  amountCents: number;
  currency: string;
  deliverable: string;
  acceptanceCondition: string;
  evidenceKind: AgreementEvidenceKind;
  evidenceRef: string;
  observationId: string | null;
  state: AgreementState;
  releasedReason: string | null;
  releasedBy: string | null;
  releasedAt: string | null;
  requestKey: string;
  recordedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CashOutcome {
  id: string;
  projectId: string;
  opportunityId: string;
  kind: OutcomeKind;
  mechanism: string | null;
  channel: string | null;
  valueCents: number | null;
  valueMs: number | null;
  valueText: string | null;
  currency: string | null;
  basis: string;
  requestKey: string;
  createdAt: string;
}

/**
 * The agreement that answers a contact, or none: one recorded after it, with no
 * later contact sent before that agreement (the buyer answered the latest one),
 * and no silence observed for the contact before the agreement existed (a
 * buyer who ignored a contact and agreed after a follow-up did not answer the
 * first). The one rule the tick's silence derivation and learning both read.
 */
export function agreementAnswering<
  C extends { createdAt: string; id?: string },
  A extends { createdAt: string; observationId?: string | null },
>(contact: C, contacts: readonly C[], agreements: readonly A[], silencedAt: string | null, observations?: readonly CashObservation[]): A | null {
  for (const agreement of agreements) {
    if (agreement.observationId && observations) {
      // The acceptance receipt identifies its own contact, even when its
      // agreement was recorded after a later follow-up.
      const linked = observations.find((one) => one.id === agreement.observationId);
      const identified = contacts.filter((one): one is C & { id: string } => typeof one.id === 'string');
      if (linked && contact.id && observationContact(linked, identified)?.id === contact.id) return agreement;
      continue;
    }
    if (agreement.createdAt < contact.createdAt) continue;
    if (contacts.some((other) => other.createdAt > contact.createdAt && other.createdAt <= agreement.createdAt)) continue;
    if (silencedAt !== null && silencedAt < agreement.createdAt) continue;
    return agreement;
  }
  return null;
}

type ContactMoment = { id: string; createdAt: string };

/** The provider's matched contact is part of the evidence locator, not the
 * idempotency key. Older observations have no such locator. */
export function contactEvidenceRef(receipt: string, contactId: string): string {
  return `${receipt};contact=${encodeURIComponent(contactId)}`;
}

function providerContactId(observation: CashObservation): string | null {
  if (observation.source !== 'PROVIDER' || observation.recordedBy !== 'BRAIN'
    || !observation.requestKey.startsWith('observation:instantly:')
    || !observation.evidenceRef.startsWith('instantly:email:')) return null;
  const match = observation.evidenceRef.match(/;contact=([^;]+)$/);
  if (!match) return null;
  const receipt = observation.evidenceRef.slice(0, match.index);
  const emailId = receipt.slice('instantly:email:'.length).split(':i_status:')[0];
  const expectedKey = `observation:instantly:${emailId}${observation.kind === 'BUYER_REPLIED' ? '' : ':' + observation.kind}`;
  if (!emailId || observation.requestKey !== expectedKey) return '';
  try { return decodeURIComponent(match[1]!); } catch { return ''; }
}

/** Legacy classifier readings were stored as accepted/declined observations
 * using the provider email id. They are retained as history but never prove
 * the buyer's terms or refute a genuine written acceptance. A status label can
 * change independently of the email's occurrence time. */
export function isProviderInterestLabel(observation: CashObservation): boolean {
  return observation.source === 'PROVIDER'
    && (observation.kind === 'BUYER_ACCEPTED' || observation.kind === 'BUYER_DECLINED')
    && (observation.evidenceRef.startsWith('instantly:email:')
      || observation.requestKey.startsWith('observation:instantly:'));
}

/** A status reference is not a source of agreed terms even when no linked
 * observation is supplied. Historical agreement rows remain in the ledger. */
export function isInstantlyStatusReference(ref: string): boolean {
  return ref.startsWith('instantly:email:') && ref.includes(':i_status:');
}

/** Admission for a NEW charge, invoice, or work attempt against a previously
 * recorded agreement. Does not release the agreement, reverse payment,
 * cancel incurred work, or prevent reconciliation/refund of actual effects.
 */
export function agreementActionHold(agreement: CashAgreement, observations: readonly CashObservation[]): string | null {
  if (isInstantlyStatusReference(agreement.evidenceRef)) return 'Agreement evidence is a mutable Instantly status label, not written acceptance of its terms.';
  if (!agreement.observationId) return null; // independent agreement evidence
  const linked = observations.find((one) => one.id === agreement.observationId);
  if (!linked || linked.projectId !== agreement.projectId || linked.opportunityId !== agreement.opportunityId) {
    return 'The agreement’s linked evidence is missing or belongs to another project or opportunity.';
  }
  if (isProviderInterestLabel(linked)) return 'The agreement’s linked evidence is a mutable provider status label, not written acceptance.';
  if (linked.kind !== 'BUYER_ACCEPTED' && linked.kind !== 'BUYER_COUNTERED') return 'The agreement’s linked observation does not establish buyer acceptance or a counter-offer.';
  if (linked.kind === 'BUYER_COUNTERED' && (linked.amountCents !== agreement.amountCents || linked.currency !== agreement.currency)) {
    return 'The agreement’s amount or currency disagrees with its counter-offer evidence.';
  }
  // An acceptance may also explicitly state terms. Those figures cannot be
  // replaced by the opening's modeled or recorded agreement amount.
  if (linked.kind === 'BUYER_ACCEPTED' &&
      ((linked.amountCents !== null && linked.amountCents !== agreement.amountCents) ||
       (linked.currency !== null && linked.currency !== agreement.currency))) {
    return 'The agreement’s amount or currency disagrees with its written acceptance evidence.';
  }
  // Bind the source occurrence, not when the receipt was ingested. A delayed
  // arrival of an earlier genuine acceptance is allowed; an acceptance that
  // occurred later, or whose chronology is missing, cannot authorize new work.
  const observed = Date.parse(linked.observedAt);
  const agreed = Date.parse(agreement.createdAt);
  if (!Number.isFinite(observed) || !Number.isFinite(agreed) || observed > agreed) {
    return 'The agreement’s linked evidence has no valid acceptance chronology.';
  }
  return null;
}

function possibleContacts<C extends ContactMoment>(observation: CashObservation, contacts: readonly C[]): C[] {
  const at = Date.parse(observation.observedAt);
  if (!Number.isFinite(at)) return [];
  return contacts.filter((contact) => {
    const sent = Date.parse(contact.createdAt);
    return Number.isFinite(sent) && sent <= at;
  });
}

/** Resolve an observation to exactly one contact, never one reply per prior send.
 * A timestamp by itself only identifies a contact if there was one possible
 * contact. A follow-up does not prove that an earlier message was unanswered.
 * A legacy unbound receipt may inform deal-level context, not offer terms.
 */
export function observationContact<C extends ContactMoment>(observation: CashObservation, contacts: readonly C[]): C | null {
  const possible = possibleContacts(observation, contacts);
  if (observation.kind === 'BUYER_SILENT') {
    if (observation.source !== 'BRAIN') return null;
    const bound = possible.filter((contact) => observation.requestKey === `silent:${contact.id}`);
    return bound.length === 1 ? bound[0]! : null;
  }
  const providerId = providerContactId(observation);
  const bound = providerId === null ? possible : possible.filter((contact) => contact.id === providerId);
  return bound.length === 1 ? bound[0]! : null;
}

/** An ambiguous reply or delivery failure is not a reason to count either
 * candidate contact as silent. It can keep a decision pending without being
 * counted as a reply for every candidate. */
export function observationMayAnswer<C extends ContactMoment>(observation: CashObservation, contact: C, contacts: readonly C[]): boolean {
  const bound = observationContact(observation, contacts);
  if (bound) return bound.id === contact.id;
  if (observation.kind === 'BUYER_SILENT') return false;
  const providerId = providerContactId(observation);
  if (providerId !== null) {
    if (contacts.some((one) => one.id === providerId)) return contact.id === providerId;
    // The provider identified this deal but not its exact offer, or a
    // historical link no longer reconciles. Do not infer silence from it.
    return true;
  }
  if (!Number.isFinite(Date.parse(observation.observedAt))) return true;
  return possibleContacts(observation, contacts).some((one) => one.id === contact.id);
}

/** A receipt can be genuine and still disagree with another receipt about the
 * same offer. Without a resolution of the terms/status, record the signal and
 * hold creation of a new agreement. A generic reply is not a contradiction. */
export function acceptanceContested<C extends ContactMoment>(
  observation: CashObservation, contact: C, contacts: readonly C[], observations: readonly CashObservation[],
): boolean {
  return observations.some((other) => {
    if (other.id === observation.id || isProviderInterestLabel(other) || !observationMayAnswer(other, contact, contacts)) return false;
    if (other.kind === 'BUYER_DECLINED') return true;
    if (other.kind === 'BUYER_COUNTERED') {
      return observation.kind !== 'BUYER_COUNTERED' || other.amountCents !== observation.amountCents || other.currency !== observation.currency;
    }
    return other.kind === 'BUYER_ACCEPTED' && observation.kind === 'BUYER_COUNTERED';
  });
}
