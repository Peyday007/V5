/**
 * Performing a commercial action, through the machinery invariants 25 and 26
 * actually require.
 *
 * `advanceWithinAuthority` used to treat `SEND_A_MESSAGE` reading `PRESENT` as
 * permission to write a `cash_actions` row saying Brain had reached the payer —
 * with no message sent and no call into `server/services/effects`. §30 says
 * this version does not itself contact a buyer; the moment an integration made
 * the capability read `PRESENT`, that sentence would have become false while
 * every row still read healthy.
 *
 * So `PRESENT` means "a real effect adapter is registered for this operation"
 * (`capabilities.ts`), and this module is the one place such an operation is
 * actually performed. It is `runExternalEffect` and nothing beside it: no
 * second way to send, no claim recorded ahead of a receipt.
 *
 *   CONFIRMED / RECONCILED / REPLAYED   The provider's own answer. The caller
 *                                       may record the action, carrying the
 *                                       receipt as its reference.
 *   UNCERTAIN                           The send left and what happened to it
 *                                       is unknown. No action is recorded, and
 *                                       the caller must not resend against the
 *                                       same attempt — which `runExternalEffect`
 *                                       already refuses to do on its own. A
 *                                       person settles it (`resolve.ts`).
 *   FAILED                              The provider is authoritative that
 *                                       nothing happened. No action.
 *
 * ---------------------------------------------------------------------------
 * Three actions, one shape
 * ---------------------------------------------------------------------------
 *
 * Reaching a buyer was the only commercial action Brain could ever perform,
 * so issuing an invoice and taking a payment read `MISSING` with `read: null`
 * — there was nothing they *could* read. They have the identical contract
 * now: an operation namespace, the capability it makes `PRESENT`, and a
 * payload boundary an adapter validates. No adapter for either is registered
 * on any deployment of this Brain, so both still read `MISSING`; what changed
 * is that registering a real integration is the whole of what it would take,
 * rather than a code change somebody has to remember to make.
 *
 * ---------------------------------------------------------------------------
 * Which opportunity an operation was for
 * ---------------------------------------------------------------------------
 *
 * An operation's key is stored only as a digest, so it cannot be read back to
 * learn which opportunity and which occurrence it was performed for. That made
 * an UNCERTAIN contact a row nothing on the Cash page could find: the only way
 * to settle it was the console-only `/operations/:id/resolve` with an id
 * somebody assembled by hand. So every commercial operation carries a
 * correlation id Brain composes — `cash:<opportunity>:<action>:<occurrence>`
 * — from the same server facts as its key, and `commercialOperationsFor` reads
 * it back. It identifies; it never authorizes: the opportunity is re-read and
 * re-authorized by whoever acts on it.
 */
import { createHash } from 'node:crypto';
import { listAdapters, type EffectAdapter } from '../effects/adapter.ts';
import { findExternalOperation, runExternalEffect, type ExternalOutcome } from '../effects/external.ts';
import type { OperationNamespace } from '../effects/engine.ts';
import { operationsByCorrelation } from '../../repos/idempotency.ts';
import { cashEventsOfKind, cashEventsOfKindInProject, recordCashEvent } from '../../repos/cashMode.ts';
import type { CashOpportunity, IdempotencyOperation } from '../../domain/types.ts';

/** The commercial actions Brain can be connected to perform itself. */
export const PERFORMABLE_ACTIONS = ['CONTACT_BUYER', 'QUOTE_AND_INVOICE', 'ACCEPT_PAYMENT'] as const;
export type PerformableAction = (typeof PERFORMABLE_ACTIONS)[number];

export interface CommercialEffect {
  action: PerformableAction;
  namespace: OperationNamespace;
  /** The capability a registered adapter for this namespace makes `PRESENT`. */
  capability: string;
  /** What it is, in the words a person reads on the page. */
  doing: string;
}

/**
 * `PROJECT` scope rather than `PRINCIPAL` for every one of them: Brain is the
 * only caller, and the business identity — the opportunity, the action and
 * which occurrence this is — is already unique within the project, so two
 * calls for the same attempt are one intent to join rather than two to keep
 * apart.
 */
export const COMMERCIAL_EFFECTS: Readonly<Record<PerformableAction, CommercialEffect>> =
  Object.freeze({
    CONTACT_BUYER: {
      action: 'CONTACT_BUYER',
      namespace: {
        name: 'cash.contact_buyer',
        version: 1,
        principalScope: 'PROJECT',
        retention: 'PERMANENT',
      },
      capability: 'SEND_A_MESSAGE',
      doing: 'reaching the buyer',
    },
    QUOTE_AND_INVOICE: {
      action: 'QUOTE_AND_INVOICE',
      namespace: {
        name: 'cash.issue_invoice',
        version: 1,
        principalScope: 'PROJECT',
        retention: 'PERMANENT',
      },
      capability: 'ISSUE_AN_INVOICE',
      doing: 'issuing the invoice',
    },
    ACCEPT_PAYMENT: {
      action: 'ACCEPT_PAYMENT',
      namespace: {
        name: 'cash.take_payment',
        version: 1,
        principalScope: 'PROJECT',
        retention: 'PERMANENT',
      },
      capability: 'TAKE_A_PAYMENT',
      doing: 'taking the payment',
    },
  });

/** Kept by name: the first of the three, and what existing callers import. */
export const CONTACT_BUYER_NAMESPACE: OperationNamespace = COMMERCIAL_EFFECTS.CONTACT_BUYER.namespace;

const NAMESPACES = PERFORMABLE_ACTIONS.map((one) => COMMERCIAL_EFFECTS[one].namespace.name);

export function isPerformable(action: string): action is PerformableAction {
  return (PERFORMABLE_ACTIONS as readonly string[]).includes(action);
}

/* ------------------------------------------------------------------------- */
/* Alternatives a commitment may be moved to (S-0485)                         */
/* ------------------------------------------------------------------------- */

/**
 * An alternative channel or supplier for one action is its own operation
 * namespace, `<primary>.via.<name>`, served by its own registered adapter. Its
 * operations carry the same correlation as the primary's, so the send gate,
 * the reconcile passes and a person settling an unknown see one commitment
 * whichever namespace it went through — a send through an alternative is never
 * invisible to the check that stops a second one.
 */
export const ALTERNATIVE_INFIX = '.via.';
const ALTERNATIVE_NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/;

/** The kind of the append-only cash event a person's declaration of an alternative is kept under. */
export const ALTERNATIVE_DECLARED_KIND = 'CASH_CONTINUATION_ALTERNATIVE_DECLARED';

/** Whether `name` is an alternative namespace for this action. */
export function isAlternativeNamespaceFor(action: PerformableAction, name: string): boolean {
  const prefix = `${COMMERCIAL_EFFECTS[action].namespace.name}${ALTERNATIVE_INFIX}`;
  return name.startsWith(prefix) && ALTERNATIVE_NAME.test(name.slice(prefix.length));
}

/** The action an alternative namespace serves, or null when it serves none. */
export function actionOfAlternative(name: string): PerformableAction | null {
  return PERFORMABLE_ACTIONS.find((action) => isAlternativeNamespaceFor(action, name)) ?? null;
}

/** The operation namespace an alternative is performed under: the primary's contract under its own name. */
export function alternativeNamespace(action: PerformableAction, name: string): OperationNamespace {
  if (!isAlternativeNamespaceFor(action, name)) {
    throw new Error(`"${name}" is not an alternative namespace for ${action}.`);
  }
  return { ...COMMERCIAL_EFFECTS[action].namespace, name };
}

/** The namespace an action is performed under: its primary, or the named alternative. */
export function performedNamespace(action: PerformableAction, via: string | null | undefined): OperationNamespace {
  return via ? alternativeNamespace(action, via) : COMMERCIAL_EFFECTS[action].namespace;
}

/**
 * Every alternative namespace this project could hold operations under: those
 * a person declared (append-only, so never lost) and those a registered
 * adapter serves.
 */
async function alternativeNamespacesIn(projectId: string): Promise<string[]> {
  const names = new Set<string>();
  for (const event of await cashEventsOfKindInProject(projectId, ALTERNATIVE_DECLARED_KIND)) {
    const name = event.detail['namespace'];
    if (typeof name === 'string' && actionOfAlternative(name)) names.add(name);
  }
  for (const adapter of listAdapters()) if (actionOfAlternative(adapter.namespace)) names.add(adapter.namespace);
  return [...names].sort();
}

/** Brain acting on its own account, never a person and never a worker. */
function principalIdFor(action: PerformableAction): string {
  // The contact's principal is unchanged from before this module served three
  // actions, so an operation already reserved under it is still found.
  return action === 'CONTACT_BUYER' ? 'cash-contact-buyer' : `cash-${action.toLowerCase()}`;
}

/**
 * The adapter registered for this action's operation, or none.
 *
 * An adapter declares which operation namespace it serves; this is the one
 * place that declaration is read back, so `capabilities.ts` and this module
 * cannot disagree about whether a real integration exists.
 */
export function adapterFor(action: PerformableAction): EffectAdapter | null {
  return adapterForNamespace(COMMERCIAL_EFFECTS[action].namespace.name);
}

/** The adapter registered for one namespace — a primary or an alternative — or none. */
export function adapterForNamespace(name: string): EffectAdapter | null {
  return listAdapters().find((one) => one.namespace === name) ?? null;
}

export function contactBuyerAdapter(): EffectAdapter | null {
  return adapterFor('CONTACT_BUYER');
}

/**
 * Whether an operation can actually be performed now: an adapter is
 * registered for it **and** that adapter's own configuration reads usable.
 *
 * Both halves, because registration says which provider was chosen and
 * `health` says whether its key and settings are present *now* — a deployment
 * whose secret was removed still has the adapter registered, and must not read
 * as able to send. A test double with no `health` is usable by being
 * registered, which is the only kind of adapter that lacks one.
 */
export function usableAdapter(namespace: OperationNamespace): EffectAdapter | null {
  const adapter = listAdapters().find((one) => one.namespace === namespace.name) ?? null;
  if (!adapter) return null;
  if (adapter.health && !adapter.health().usable) return null;
  return adapter;
}

/** Why an operation is or is not usable, in words that name no secret. */
export function adapterStatus(namespace: OperationNamespace): {
  adapter: string | null;
  usable: boolean;
  reason: string;
} {
  const adapter = listAdapters().find((one) => one.namespace === namespace.name) ?? null;
  if (!adapter) {
    return { adapter: null, usable: false, reason: 'No provider adapter is registered for this.' };
  }
  const health = adapter.health ? adapter.health() : { usable: true, reason: 'registered' };
  return { adapter: adapter.name, usable: health.usable, reason: health.reason };
}

/**
 * The idempotency key for one attempt, built from server facts only.
 *
 * An idempotency key may hold only letters, digits and `. _ ~ -`
 * (`assertValidKey`), which `cash_actions.request_key`'s colon-separated form
 * (`actionKey`) does not satisfy — the two keys answer different questions and
 * are built differently on purpose. Stable across a retry of the same
 * unresolved attempt: the occurrence is how many actions already exist for
 * this opportunity, and nothing is recorded there until the provider has
 * answered, so the same key finds the same reservation instead of starting a
 * second one.
 */
export function commercialEffectKey(
  action: PerformableAction,
  opportunityId: string,
  occurrence: string,
  retry = 0,
): string {
  const stem = action === 'CONTACT_BUYER' ? 'contact-buyer' : action.toLowerCase().replace(/_/g, '-');
  // A retry is a new key only after a person established that the earlier
  // attempt did not happen (`resolve`), so it is never a resend of an unknown.
  return `${stem}.${opportunityId}.${occurrence}${retry > 0 ? `.${retry}` : ''}`;
}

export function contactBuyerKey(opportunityId: string, occurrence: string): string {
  return commercialEffectKey('CONTACT_BUYER', opportunityId, occurrence);
}

/** See the module header: identifies, never authorizes. */
export function effectCorrelation(
  opportunityId: string,
  action: PerformableAction,
  occurrence: string,
  retry = 0,
): string {
  return `cash:${opportunityId}:${action}:${occurrence}${retry > 0 ? `:${retry}` : ''}`;
}

export interface CommercialOperation {
  operation: IdempotencyOperation;
  opportunityId: string;
  action: PerformableAction;
  occurrence: string;
  /** Zero for the first attempt at this occurrence. */
  retry: number;
}

function parseCorrelation(value: string | null): Omit<CommercialOperation, 'operation'> | null {
  if (!value) return null;
  const parts = value.split(':');
  if ((parts.length !== 4 && parts.length !== 5) || parts[0] !== 'cash') return null;
  const [, opportunityId, action, occurrence, retryText] = parts as [
    string,
    string,
    string,
    string,
    string | undefined,
  ];
  if (!isPerformable(action) || !opportunityId || !occurrence) return null;
  const retry = retryText === undefined ? 0 : Number(retryText);
  if (!Number.isInteger(retry) || retry < 0) return null;
  return { opportunityId, action, occurrence, retry };
}

/**
 * Every commercial operation Brain has performed for one opportunity, newest
 * first, with what each was for read back from its correlation.
 */
export async function commercialOperationsFor(
  projectId: string,
  opportunityId: string,
): Promise<CommercialOperation[]> {
  return await commercialOperations(projectId, `cash:${opportunityId}:`, opportunityId);
}

/** Every commercial operation in one project, newest first. */
export async function commercialOperationsInProject(projectId: string): Promise<CommercialOperation[]> {
  return await commercialOperations(projectId, 'cash:', null);
}

async function commercialOperations(
  projectId: string,
  correlationPrefix: string,
  opportunityId: string | null,
): Promise<CommercialOperation[]> {
  const rows = await operationsByCorrelation({
    projectId,
    namespaces: [...NAMESPACES, ...(await alternativeNamespacesIn(projectId))],
    correlationPrefix,
    limit: 500,
  });
  const out: CommercialOperation[] = [];
  for (const operation of rows) {
    const parsed = parseCorrelation(operation.correlationId);
    if (!parsed) continue;
    if (opportunityId !== null && parsed.opportunityId !== opportunityId) continue;
    out.push({ operation, ...parsed });
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* What was true when it was sent                                             */
/* ------------------------------------------------------------------------- */

/**
 * The event a send's context is kept under, written before the provider is
 * called.
 *
 * An operation stores a digest of its payload and nothing else, so once a
 * provider has confirmed an effect the operation alone cannot say which grant
 * authorized it or what amount it moved. Both are needed to record it later —
 * after a crash, a refused write, or a revocation that landed between the
 * send and the record — and neither may be re-derived then, because the grant
 * may since have been withdrawn and the outstanding amount may since have
 * changed. So they are written down first, in the append-only history the
 * piece already has, keyed by the correlation the operation carries.
 */
export const EFFECT_INTENT_KIND = 'CASH_EFFECT_INTENT';

export interface EffectIntent {
  correlationId: string;
  action: PerformableAction;
  occurrence: string;
  retry: number;
  /** The standing grant checked for this action immediately before the send. */
  authorityId: string;
  /** What the send asked to move, when it moves money; never recomputed. */
  amountCents: number | null;
  /** The piece's state when it was sent, so a later mismatch can be named. */
  stateAtSend: string;
  /**
   * The journey row the send was for — the agreement an invoice bills — read
   * back when the receipt is recorded rather than re-chosen then, because the
   * agreement with room on it later may not be the one billed.
   */
  subjectRef: string | null;
  /**
   * The terms a payment taken with no agreement on record was taken under —
   * the deliverable and acceptance condition the card stated at send time.
   * Null when the payment was drawn against an existing agreement. Read back
   * when the receipt is recorded, so the provider's record of the payment is
   * the agreement's evidence and the terms are never re-chosen later (§39).
   */
  terms: PaymentTerms | null;
  at: string;
}

/** What a payment taken without a prior agreement was for. Either may be unstated. */
export interface PaymentTerms {
  deliverable: string | null;
  acceptanceCondition: string | null;
}

function termsFrom(value: unknown): PaymentTerms | null {
  if (value === null || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const text = (one: unknown) => (typeof one === 'string' && one.trim() ? one.trim() : null);
  return { deliverable: text(raw.deliverable), acceptanceCondition: text(raw.acceptanceCondition) };
}

/** Native offer versions and scope seals use the same attempt admission. */
export async function contactOfferVersions(
  projectId: string, opportunityId: string, occurrence: string, contactAt: string,
): Promise<(string | null)[]> {
  return (await contactIntentDetails(projectId, opportunityId, occurrence, contactAt)).map(detail =>
    detail && typeof detail.subjectRef === 'string' && /^offer-[0-9a-f]{16}$/.test(detail.subjectRef)
      ? detail.subjectRef : null);
}

/** Original numeric terms bound to the actual prepared contact message. */
export interface ContactOfferSeal {
  amountCents: number;
  currency: string;
  messageDigest: string;
}
function contactOfferFrom(raw: unknown, subject: unknown): ContactOfferSeal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.amountCents !== 'number' || !Number.isSafeInteger(value.amountCents) || value.amountCents <= 0 ||
      typeof value.currency !== 'string' || !/^[A-Z]{3}$/.test(value.currency) ||
      typeof value.messageDigest !== 'string' || !/^offer-[0-9a-f]{16}$/.test(value.messageDigest) ||
      value.messageDigest !== subject) return null;
  return { amountCents: value.amountCents, currency: value.currency, messageDigest: value.messageDigest };
}
/** Validate exact provider payload without recording its recipient or text. */
function preparedContactOffer(input: CommercialEffectRequest): ContactOfferSeal | null {
  const seal = contactOfferFrom(input.contactOffer, input.subjectRef);
  if (!seal) return null;
  const { to, subject, text, offerVersion } = input.payload;
  if (typeof to !== 'string' || typeof subject !== 'string' || typeof text !== 'string' ||
      offerVersion !== seal.messageDigest) return null;
  const digest = 'offer-' + createHash('sha256').update([to, subject, text].join('\n'), 'utf8').digest('hex').slice(0, 16);
  if (digest !== seal.messageDigest) return null;
  // Do not trust rounded large numbers or ambiguous price declarations.
  const exact = Math.floor(seal.amountCents / 100) + '.' + String(seal.amountCents % 100).padStart(2, '0');
  const prices = text.split(/[\r\n\u2028\u2029]/u).filter(line => /^\s*price\s*:/i.test(line));
  return prices.length === 1 && prices[0] === 'Price: ' + exact + ' ' + seal.currency ? seal : null;
}
export async function contactOfferSeals(
  projectId: string, opportunityId: string, occurrence: string, contactAt: string,
): Promise<({kind: 'LEGACY'; messageDigest: string} | ({kind:'SEALED'} & ContactOfferSeal) | null)[]> {
  return (await contactIntentDetails(projectId, opportunityId, occurrence, contactAt)).map(detail => {
    if (!detail || typeof detail.subjectRef !== 'string' || !/^offer-[0-9a-f]{16}$/.test(detail.subjectRef)) return null;
    // Absent is legacy; explicit null or malformed current terms cannot
    // regain credibility from today's mutable card.
    if (!Object.prototype.hasOwnProperty.call(detail, 'contactOffer')) return { kind: 'LEGACY', messageDigest: detail.subjectRef };
    const seal = contactOfferFrom(detail.contactOffer, detail.subjectRef);
    return seal ? { kind: 'SEALED', ...seal } : null;
  });
}

/** The exact mechanism/channel pair used when a native contact was prepared. */
export interface ContactLearningScope {
  mechanism: string;
  channel: string;
}

function contactScopeFrom(value: unknown): ContactLearningScope | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.mechanism !== 'string' || !raw.mechanism.trim() ||
      typeof raw.channel !== 'string' || !raw.channel.trim()) return null;
  // Do not normalize a scope: it must agree with the exact historical cohort.
  return { mechanism: raw.mechanism, channel: raw.channel };
}

/**
 * Every native intent for this recorded contact occurrence, including retries.
 * A legacy or malformed matching intent is explicitly unknown, not an absent
 * attempt. The lesson reader must hold disagreement rather than choose a scope
 * from today's editable card. The intent alone is not proof of a sent contact.
 */
async function contactIntentDetails(
  projectId: string,
  opportunityId: string,
  occurrence: string,
  contactAt: string,
): Promise<(Record<string, unknown> | null)[]> {
  const out: (Record<string, unknown> | null)[] = [];
  const correlation = effectCorrelation(opportunityId, 'CONTACT_BUYER', occurrence);
  const contactTime = Date.parse(contactAt);
  for (const event of await cashEventsOfKind(opportunityId, EFFECT_INTENT_KIND)) {
    if (event.projectId !== projectId || event.opportunityId !== opportunityId) continue;
    if (!event.detail || typeof event.detail !== 'object' || Array.isArray(event.detail)) {
      // The event cannot be attributed to any specific occurrence.
      out.push(null);
      continue;
    }
    const detail = event.detail as Record<string, unknown>;
    const correlationMatches = typeof detail.correlationId === 'string' &&
      (detail.correlationId === correlation || detail.correlationId.startsWith(correlation + ':'));
    const fieldsMatch = detail.action === 'CONTACT_BUYER' && String(detail.occurrence ?? '') === occurrence;
    if (!correlationMatches && !fieldsMatch) continue;
    const retry = detail.retry;
    const intentTime = Date.parse(event.createdAt);
    const native = event.actorRef === 'BRAIN' && detail.action === 'CONTACT_BUYER' &&
      detail.occurrence === occurrence && typeof retry === 'number' &&
      Number.isSafeInteger(retry) && retry >= 0 &&
      detail.correlationId === effectCorrelation(opportunityId, 'CONTACT_BUYER', occurrence, retry) &&
      Number.isFinite(contactTime) && Number.isFinite(intentTime) && intentTime <= contactTime;
    out.push(native ? detail : null);
  }
  return out;
}

export async function contactLearningScopes(
  projectId: string, opportunityId: string, occurrence: string, contactAt: string,
): Promise<(ContactLearningScope | null)[]> {
  return (await contactIntentDetails(projectId, opportunityId, occurrence, contactAt)).map(detail =>
    detail ? contactScopeFrom(detail.contactScope) : null);
}

/** The first intent recorded for this correlation, or none. */
export async function intentFor(
  opportunityId: string,
  correlationId: string,
  contactProjectId?: string,
  contactOccurrence?: string,
  scopedAction: PerformableAction = 'CONTACT_BUYER',
): Promise<EffectIntent | null> {
  // The scoped form is used for confirmed native contact/payment attribution. Keep
  // the original generic reader for noncontact effects and old callers.
  const expected = contactProjectId === undefined ? null : parseCorrelation(correlationId);
  if (contactProjectId !== undefined && (!expected || expected.action !== scopedAction || expected.opportunityId !== opportunityId || expected.occurrence !== contactOccurrence)) {
    throw new Error('Unattributable contact intent.');
  }
  let found: EffectIntent | null = null;
  let witness: string | null = null;
  let foreignWitness = false;
  for (const event of await cashEventsOfKind(opportunityId, EFFECT_INTENT_KIND)) {
    if (expected && (event.projectId !== contactProjectId || event.opportunityId !== opportunityId)) {
      const detail = event.detail;
      if (detail && typeof detail === 'object' && !Array.isArray(detail) &&
          (detail.correlationId === correlationId ||
            (detail.action === expected.action && detail.occurrence === expected.occurrence && detail.retry === expected.retry))) foreignWitness = true;
      continue;
    }
    if (!event.detail || typeof event.detail !== 'object' || Array.isArray(event.detail)) {
      if (expected) throw new Error('Unattributable contact intent.');
      continue;
    }
    const detail = event.detail as Record<string, unknown>;
    const fieldsMatch = expected && detail.action === expected.action && detail.occurrence === expected.occurrence && detail.retry === expected.retry;
    if (detail.correlationId !== correlationId && !fieldsMatch) continue;
    const action = String(detail.action ?? '');
    if (expected && (event.actorRef !== 'BRAIN' || !fieldsMatch || detail.correlationId !== correlationId ||
        typeof detail.authorityId !== 'string' || !detail.authorityId.trim() ||
        typeof detail.stateAtSend !== 'string' || !detail.stateAtSend)) throw new Error('Unattributable contact intent.');
    if (!isPerformable(action) || typeof detail.authorityId !== 'string') continue;
    const next: EffectIntent = {
      correlationId,
      action,
      occurrence: String(detail.occurrence ?? ''),
      retry: Number(detail.retry ?? 0),
      authorityId: detail.authorityId,
      amountCents: typeof detail.amountCents === 'number' ? detail.amountCents : null,
      stateAtSend: String(detail.stateAtSend ?? ''),
      subjectRef: typeof detail.subjectRef === 'string' ? detail.subjectRef : null,
      terms: termsFrom(detail.terms),
      at: event.createdAt,
    };
    if (!expected) return next;
    const scope = contactScopeFrom(detail.contactScope);
    const offer = contactOfferFrom(detail.contactOffer, detail.subjectRef);
    if ((detail.contactScope != null && scope === null) || (detail.contactOffer != null && offer === null)) {
      throw new Error('Unattributable contact intent.');
    }
    const { at: _receiptClock, ...bound } = next;
    const key = JSON.stringify([bound, scope, offer]);
    if (witness !== null && witness !== key) throw new Error('Conflicting contact intent.');
    witness = key;
    if (!found) found = next;
  }
  // A foreign row cannot establish local attribution or turn a known but
  // mis-scoped intent into the legacy 'no intent was written' case.
  if (expected && !found && foreignWitness) throw new Error('Unattributable contact intent.');
  return found;
}

/**
 * Bind the checked native card before preparing the message. The reader
 * ignores a bookkeeping-only update clock, not changed commercial values.
 * This is an in-memory gate, never part of the provider request or intent.
 */
export function contactCardDigest(opportunity: CashOpportunity): string {
  const fields = Object.entries(opportunity).filter(([key]) => key !== 'updatedAt')
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash('sha256').update(JSON.stringify(fields), 'utf8').digest('hex');
}

export interface CommercialEffectRequest {
  action: PerformableAction;
  projectId: string;
  opportunityId: string;
  /** Which occurrence this is: actions on the record for this piece, plus one. */
  occurrence: string;
  /** How many earlier attempts at this occurrence a person closed as not having happened. */
  retry?: number;
  /** What the adapter is handed. Its own `validate` decides what is a request. */
  payload: Record<string, unknown>;
  /**
   * The grant the caller checked for this exact action just now. Required:
   * there is no way to send without naming the authority it was sent under,
   * and it is what a later recording is attributed to (`EffectIntent`).
   */
  authorityId: string;
  /** What the send moves, when it moves money. */
  amountCents: number | null;
  /** The piece's state at the moment of sending. */
  stateAtSend: string;
  /** See `EffectIntent.subjectRef`. */
  subjectRef?: string | null;
  /**
   * The alternative namespace the continuation gate rerouted this commitment
   * to (S-0485), or null/absent for the action's own. Only ever the gate's
   * decision, never something a caller chose.
   */
  via?: string | null;
  /** See `EffectIntent.terms`. */
  terms?: PaymentTerms | null;
  /** Scope from the same checked card as the prepared contact payload. */
  contactScope?: { mechanism: string | null; channel: string | null } | null;
  contactOffer?: ContactOfferSeal | null;
  /** Card used by native prepare; never passed to the adapter. */
  contactCardDigest?: string;
}

/**
 * Actually perform the action, and report what the provider says happened.
 *
 * Throws only when no adapter is registered — which `capabilities.ts` is
 * responsible for refusing before this is ever called, so reaching this throw
 * means the two disagreed about what "present" means, and that is a defect to
 * surface rather than a withheld capability to report.
 */
export async function sendCommercialEffect(input: CommercialEffectRequest): Promise<ExternalOutcome> {
  const effect = COMMERCIAL_EFFECTS[input.action];
  const namespace = performedNamespace(input.action, input.via);
  const adapter = usableAdapter(namespace);
  if (!adapter) {
    throw new Error(
      input.via
        ? `No usable effect adapter is registered for "${namespace.name}", so the continuation ` +
            'gate should not have rerouted to it.'
        : `No effect adapter is registered for "${namespace.name}", so ` +
            `${effect.capability} should not have read PRESENT.`,
    );
  }
  const correlationId = effectCorrelation(
    input.opportunityId,
    input.action,
    input.occurrence,
    input.retry ?? 0,
  );
  const detail = {
    correlationId,
    action: input.action,
    occurrence: input.occurrence,
    retry: input.retry ?? 0,
    authorityId: input.authorityId,
    amountCents: input.amountCents,
    stateAtSend: input.stateAtSend,
    subjectRef: input.subjectRef ?? null,
    via: input.via ?? null,
    terms: input.terms ?? null,
    ...(input.action === 'CONTACT_BUYER' ? {
      // A supplied scope is admissible only for the channel actually in
      // the payload; legacy calls without its checked card stay unknown.
      contactScope: input.contactScope?.channel === input.payload.channel
        ? contactScopeFrom(input.contactScope) : null,
      contactOffer: preparedContactOffer(input),
    } : {}),
  };
  // Match every local witness for THIS attempt. A foreign row cannot be
  // the original contact intent, and a contradictory local row must not be
  // hidden by an earlier compatible one. Unknown legacy fields stay unknown.
  const contactIntentState = async (): Promise<'ABSENT' | 'MATCHED' | 'CONFLICT'> => {
    let found = false;
    for (const event of await cashEventsOfKind(input.opportunityId, EFFECT_INTENT_KIND)) {
      if (event.projectId !== input.projectId || event.opportunityId !== input.opportunityId) continue;
      if (!event.detail || typeof event.detail !== 'object' || Array.isArray(event.detail)) return 'CONFLICT';
      const prior = event.detail as Record<string, unknown>;
      const fieldsMatch = prior.action === detail.action && prior.occurrence === detail.occurrence && prior.retry === detail.retry;
      if (prior.correlationId !== correlationId && !fieldsMatch) continue;
      const scope = contactScopeFrom(prior.contactScope);
      const offer = contactOfferFrom(prior.contactOffer, prior.subjectRef);
      if (event.actorRef !== 'BRAIN' || prior.correlationId !== correlationId || !fieldsMatch ||
          prior.authorityId !== detail.authorityId || prior.stateAtSend !== detail.stateAtSend ||
          (prior.subjectRef ?? null) !== detail.subjectRef ||
          (prior.amountCents ?? null) !== detail.amountCents || (prior.via ?? null) !== detail.via ||
          (prior.contactScope != null && scope === null) || (prior.contactOffer != null && offer === null) ||
          JSON.stringify(scope) !== JSON.stringify(detail.contactScope ?? null) ||
          JSON.stringify(offer) !== JSON.stringify(detail.contactOffer ?? null)) return 'CONFLICT';
      found = true;
    }
    return found ? 'MATCHED' : 'ABSENT';
  };
  const intentChanged = 'The original contact intent is missing or conflicts with the checked grant, scope or offer; reconcile it before a new send.';
  let contactIntentRecorded = false;
  // Written before the provider is called, once per correlation. Replays
  // retain the original durable evidence and never create a second intent.
  const recordIntent = async (): Promise<string | null> => {
    if (input.action === 'CONTACT_BUYER') {
      const state = await contactIntentState();
      if (state === 'CONFLICT') return intentChanged;
      if (state === 'MATCHED') { contactIntentRecorded = true; return null; }
    } else if (await intentFor(input.opportunityId, correlationId)) return null;
    await recordCashEvent({
      projectId: input.projectId,
      opportunityId: input.opportunityId,
      kind: EFFECT_INTENT_KIND,
      actorRef: 'BRAIN',
      summary: `Brain is about to attempt ${effect.doing}.`,
      detail,
    });
    if (input.action === 'CONTACT_BUYER') contactIntentRecorded = true;
    return null;
  };
  // This one contact dependency gate is read both before opening a new
  // durable attempt and again after attempt bookkeeping, before provider IO.
  // Keep the original grant identity; the second read writes no new intent.
  // Legacy caller has no original card digest. Its explicit message must
  // equal today's card before it may send; bind that first read for the same
  // final-gate check. Confirmed replay and reconciliation bypass both gates.
  let checkedCardDigest = input.contactCardDigest;
  const currentContactHold = async (): Promise<string | null> => {
    const { getOpportunity } = await import('../../repos/cashPortfolio.ts');
    const current = await getOpportunity(input.opportunityId);
    if (!current || current.id !== input.opportunityId || current.projectId !== input.projectId ||
        current.state !== input.stateAtSend ||
        !['READY', 'EXECUTING', 'DELIVERING'].includes(current.state) || current.duplicateOfId) {
      return 'The checked contact card no longer permits this action.';
    }
    const digest = contactCardDigest(current);
    if (checkedCardDigest !== undefined && checkedCardDigest !== digest) {
      return 'The checked contact card changed; prepare and authorize the current card again.';
    }
    const { composeBuyerMessage } = await import('./outreach.ts');
    const message = composeBuyerMessage(current);
    if (!message.ok || current.reachableChannel !== input.payload.channel ||
        (current.payer ?? 'the payer') !== input.payload.payer ||
        message.to !== input.payload.to || message.subject !== input.payload.subject || message.text !== input.payload.text ||
        (input.contactScope && (input.contactScope.mechanism !== current.mechanism ||
          input.contactScope.channel !== current.reachableChannel))) {
      return 'The current buyer, channel, scope or offer no longer matches the prepared message.';
    }
    if (current.priceCents !== null && current.peakFundingCents !== null &&
        current.priceCents < current.peakFundingCents) {
      return 'The current price does not cover the current capital exposure.';
    }
    checkedCardDigest = digest;
    const { publishedPlanContactHold } = await import('../planning/contactAdmission.ts');
    const hold = await publishedPlanContactHold(input);
    if (hold) return hold;
    const { liveAuthority } = await import('../../repos/cashAuthority.ts');
    const live = await liveAuthority(input.projectId);
    if (!live || live.id !== input.authorityId || !live.allowedActions.includes('CONTACT_BUYER') ||
        live.prohibitions.includes('CONTACT_BUYER')) return 'The checked commercial grant no longer authorizes this contact.';
    const intent = await contactIntentState();
    if (intent === 'CONFLICT' || (contactIntentRecorded && intent !== 'MATCHED')) return intentChanged;
    // A standing grant can remain live across a newly recorded owner stop.
    // Use the existing stop reader at both new-send gates, including the
    // last check before provider IO; a replay/reconciliation never sends.
    const { emergencyStopOn } = await import('./authority.ts');
    if (await emergencyStopOn(input.projectId)) return 'Emergency stop is on; no new buyer contact is authorized.';
    // The provider was selected before the awaited operation/authority reads.
    // Re-read its usable registration last; never send through a stale or
    // newly unusable adapter, nor silently select a different one mid-attempt.
    if (usableAdapter(namespace) !== adapter) return 'The checked contact provider is no longer available; prepare the current capability again.';
    return null;
  };
  // Contacts write intent only when the initial dependency gate permits a new
  // attempt. Replay/reconciliation must still read the original intent.
  if (input.action !== 'CONTACT_BUYER') await recordIntent();
  const key = commercialEffectKey(input.action, input.opportunityId, input.occurrence, input.retry ?? 0);
  return await runExternalEffect({
    adapter,
    namespace,
    projectId: input.projectId,
    key,
    // The identity of this one effect, not of the piece it is for: a
    // reconcile asked by opportunity would answer a timed-out second payment
    // with the first payment's receipt, and record a charge that may have
    // happened as one that already had.
    businessId: correlationId,
    // A messaging provider is handed the same key as its own Idempotency-Key,
    // so a lost response retried under this key is one email at the provider
    // as well as one operation here.
    payload: input.action === 'CONTACT_BUYER' ? { ...input.payload, requestKey: key } : input.payload,
    principalType: 'SYSTEM',
    principalId: principalIdFor(input.action),
    correlationId,
    ...(input.action === 'CONTACT_BUYER' ? {
      beforeNewSend: async () => {
        const hold = await currentContactHold();
        if (hold) return hold;
        return await recordIntent();
      },
      recheckBeforeSend: currentContactHold,
    } : {}),
  });
}

/** The receipt an outcome carries, or null when it carries none. */
export function receiptOf(outcome: ExternalOutcome): string | null {
  switch (outcome.status) {
    case 'CONFIRMED':
    case 'RECONCILED':
      return outcome.receiptRef;
    case 'REPLAYED':
      return outcome.operation.resultRef ?? outcome.operation.id;
    default:
      return null;
  }
}

export interface ContactBuyerRequest {
  /** The occurrence this attempt is for. See `commercialEffectKey`. */
  occurrence: string;
  /** Attempts at this occurrence closed as not having happened (`sendGate`). */
  retry?: number;
  projectId: string;
  opportunityId: string;
  payer: string;
  channel: string;
  authorityId: string;
  stateAtSend: string;
  /** The message composed from the card (`outreach.ts`): one address, never invented. */
  message?: { to: string; subject: string; text: string };
}

/** Reaching the buyer, kept as its own entry point. */
export async function sendContactBuyer(input: ContactBuyerRequest): Promise<ExternalOutcome> {
  return await sendCommercialEffect({
    action: 'CONTACT_BUYER',
    projectId: input.projectId,
    opportunityId: input.opportunityId,
    occurrence: input.occurrence,
    retry: input.retry ?? 0,
    payload: { payer: input.payer, channel: input.channel, ...(input.message ?? {}) },
    authorityId: input.authorityId,
    amountCents: null,
    stateAtSend: input.stateAtSend,
  });
}

/* ------------------------------------------------------------------------- */
/* Issuing an invoice                                                         */
/* ------------------------------------------------------------------------- */

/**
 * The operation of issuing one invoice for one agreed amount — the same
 * namespace `QUOTE_AND_INVOICE` declares, so one adapter serves it.
 *
 * Its business identity is Brain's own `cash_invoices` row id, which exists
 * before anything is sent and is the one value the provider can be asked about
 * afterwards (`metadata[brain_invoice]`). That is what makes the adapter
 * reconcilable rather than opaque. **There is exactly one key per invoice**:
 * a person's "have Brain do it" and the tick's issue pass both send under
 * `issueInvoiceKey(invoice.id)` (`invoicing.ts`), so a press and a tick racing
 * are one operation rather than two invoices.
 */
export const ISSUE_INVOICE_NAMESPACE: OperationNamespace = COMMERCIAL_EFFECTS.QUOTE_AND_INVOICE.namespace;

export function issueInvoiceKey(invoiceId: string): string {
  return `issue-invoice.${invoiceId}`;
}

export interface IssueInvoiceRequest {
  projectId: string;
  invoiceId: string;
  amountCents: number;
  currency: string;
  customerEmail: string;
  customerName: string;
  taxTreatment: string;
  dueDate: string;
  description: string;
}

export async function sendIssueInvoice(input: IssueInvoiceRequest): Promise<ExternalOutcome> {
  const adapter = usableAdapter(ISSUE_INVOICE_NAMESPACE);
  if (!adapter) {
    throw new Error(
      `No usable effect adapter is registered for "${ISSUE_INVOICE_NAMESPACE.name}", so ` +
        'ISSUE_AN_INVOICE should not have read PRESENT.',
    );
  }
  return await runExternalEffect({
    adapter,
    namespace: ISSUE_INVOICE_NAMESPACE,
    projectId: input.projectId,
    // One invoice row is one invoice, for ever: the key is the row.
    key: issueInvoiceKey(input.invoiceId),
    businessId: input.invoiceId,
    payload: {
      amountCents: input.amountCents,
      currency: input.currency,
      customerEmail: input.customerEmail,
      customerName: input.customerName,
      taxTreatment: input.taxTreatment,
      dueDate: input.dueDate,
      description: input.description,
    },
    principalType: 'SYSTEM',
    principalId: ISSUE_INVOICE_PRINCIPAL,
  });
}

const ISSUE_INVOICE_PRINCIPAL = 'cash-issue-invoice';

/** The issue effect's operation for this invoice row, or null when none was ever reserved — see `findExternalOperation`. */
export async function issueInvoiceOperation(projectId: string, invoiceId: string): Promise<IdempotencyOperation | null> {
  return await findExternalOperation({
    namespace: ISSUE_INVOICE_NAMESPACE,
    projectId,
    principalType: 'SYSTEM',
    principalId: ISSUE_INVOICE_PRINCIPAL,
    key: issueInvoiceKey(invoiceId),
  });
}

/** Whether the issue effect for this invoice row was ever reserved. */
export async function issueInvoiceReserved(projectId: string, invoiceId: string): Promise<boolean> {
  return (await issueInvoiceOperation(projectId, invoiceId)) !== null;
}

/* --------------------------------------------------------------------------
 * Refunds
 * ------------------------------------------------------------------------ */

/* ------------------------------------------------------------------------- */
/* A payment link                                                             */
/* ------------------------------------------------------------------------- */

/**
 * Creating one fixed-price payment link for an offer sent to a list
 * (`offerExperiment.ts`). Its own namespace rather than ACCEPT_PAYMENT's
 * `cash.take_payment`, which is a charge Brain performs against one agreed
 * piece: registering a link adapter there would make every piece's take-payment
 * press read as performable. It is still judged under the ACCEPT_PAYMENT grant
 * before it is sent, and its business identity is the offer's, so one offer
 * has at most one link whatever retries happen.
 */
export const PAYMENT_LINK_NAMESPACE: OperationNamespace = {
  name: 'cash.payment_link',
  version: 1,
  principalScope: 'PROJECT',
  retention: 'PERMANENT',
};

/** The payment-link adapter that can send now — registered and healthy — or none. */
export function paymentLinkAdapter(): EffectAdapter | null {
  return usableAdapter(PAYMENT_LINK_NAMESPACE);
}

/**
 * Paying a buyer back, through the same machinery every commercial effect goes
 * through (ported from PR #124, and the only refund path in the post-sale
 * model).
 *
 * A refund is money leaving the account, so it is exactly the effect invariant
 * 26 exists for: a timeout is not evidence it did not happen, and an unknown
 * outcome is recorded as unknown and never resent. `runExternalEffect` already
 * refuses to resend against an unresolved attempt; this adds nothing to that
 * rule and has no second way to send.
 *
 * `PROJECT` scope for the reason the other commercial effects carry it: the
 * obligation and which authorized refund this is are unique in the project.
 */
export const REFUND_NAMESPACE: OperationNamespace = {
  name: 'cash.refund',
  version: 1,
  principalScope: 'PROJECT',
  retention: 'PERMANENT',
};

/** The refund adapter that can send now — registered and healthy — or none. */
export function refundAdapter(): EffectAdapter | null {
  return usableAdapter(REFUND_NAMESPACE);
}

/**
 * The idempotency key for one authorized refund, from server facts only — the
 * obligation and the refund key its authorization was recorded under — so the
 * tick asking again after a restart reaches the same reservation.
 */
export function refundEffectKey(fulfillmentId: string, refundKey: string): string {
  return `refund.${fulfillmentId}.${refundKey}`;
}

export async function sendRefund(input: {
  projectId: string;
  opportunityId: string;
  fulfillmentId: string;
  refundKey: string;
  amountCents: number;
  currency: string;
  reason: string;
  /**
   * The provider references of the payments being refunded, read from the
   * ledger. Without them a real provider could not know which charge to
   * return; Brain never chooses among them.
   */
  paymentReferences: string[];
}): Promise<ExternalOutcome> {
  const adapter = refundAdapter();
  if (!adapter) {
    throw new Error(
      `No usable effect adapter is registered for "${REFUND_NAMESPACE.name}", so a refund cannot ` +
        'be sent by Brain. The caller should have raised a need instead.',
    );
  }
  return await runExternalEffect({
    adapter,
    namespace: REFUND_NAMESPACE,
    projectId: input.projectId,
    key: refundEffectKey(input.fulfillmentId, input.refundKey),
    businessId: `${input.fulfillmentId}:${input.refundKey}`,
    correlationId: `refund:${input.opportunityId}:${input.fulfillmentId}:${input.refundKey}`,
    payload: {
      amountCents: input.amountCents,
      currency: input.currency,
      reason: input.reason,
      paymentReferences: input.paymentReferences,
    },
    principalType: 'SYSTEM',
    principalId: 'cash-refund',
  });
}
