/**
 * Brain performing a commercial action, and what the record says afterwards.
 *
 * There are three ways a commercial action reaches `cash_actions`, and this
 * file is the one that involves the outside world answering:
 *
 *   1. A person did it themselves and records it (`execute`, `record-action`).
 *      Brain performs nothing; the row says `PERSON`.
 *   2. Brain does it, because a person asked or the tick decided to, through
 *      an effect adapter (`performCommercialAction`, `advanceWithinAuthority`).
 *      The row says `BRAIN` and carries the provider's receipt — and is
 *      written **only** from a receipt.
 *   3. Brain did it and nobody knows what happened, and later a person who
 *      checked the provider says so (`resolveCommercialEffect`). The operation
 *      leaves `UNCERTAIN` through `resolveUncertain`, which is the only way out
 *      of that state, and then the record is written exactly as (2) would have.
 *
 * Every outcome goes through `applyEffectOutcome`, so the tick, a person's
 * button and a person's resolution cannot come to disagree about what a
 * receipt, an unknown or a refusal means:
 *
 *   CONFIRMED / RECONCILED / REPLAYED   the action is recorded with the receipt
 *                                       as its reference, under the same
 *                                       request key whoever arrives first — so
 *                                       the tick and a resolution racing write
 *                                       one row.
 *   UNCERTAIN                           nothing is recorded, the state does not
 *                                       move, and an open need names the
 *                                       operation. Nothing resends it.
 *   FAILED                              nothing is recorded, the state does not
 *                                       move, and the provider's own refusal is
 *                                       kept on an open need rather than in a
 *                                       tick report that lives as long as the
 *                                       process.
 *
 * Nothing here widens what may happen. The standing commercial grant is asked
 * about the exact action before anything is sent, and the grant it was sent
 * under is written down first (`EffectIntent`); the capability is `PRESENT`
 * only when a real adapter is registered; and no amount is ever composed — an
 * invoice is for what a person recorded as agreed, a payment for what is still
 * outstanding against it.
 *
 * A receipt whose record did not land is not lost. A write that failed, a
 * process that died after the provider answered, a grant revoked or a piece
 * moved while the send was in flight all leave a SUCCEEDED operation carrying
 * the receipt, and `reconcileConfirmedEffects` — on the durable tick — records
 * it exactly once through `recordConfirmedEffect`, which calls no adapter. A
 * revocation stops the *next* effect; it never unsays one that happened.
 */
import { getOpportunity } from '../../repos/cashPortfolio.ts';
import { actionsFor, recordAction } from '../../repos/cashActions.ts';
import { customerPaymentByReference, moneyEntryByKey } from '../../repos/cashLedger.ts';
import { cashEventsOfKind, getCashMode, recordCashEvent } from '../../repos/cashMode.ts';
import { getOperation, operationNow, resolveUncertain } from '../../repos/idempotency.ts';
import { listNeeds, openNeedForKey } from '../../repos/cashPortfolio.ts';
import { readNeedCondition } from './conditions.ts';
import { OperationConflict, OperationInProgress } from '../effects/engine.ts';
import {
  reconcileInterruptedEffect,
  recoverExternalEffect,
  type ExternalOutcome,
} from '../effects/external.ts';
import { actionContext, checkCommercialAuthority, recordEffectReceipt, type EffectDisposition } from './authority.ts';
import { readCapability } from './capabilities.ts';
import { closeNeed, raiseNeed } from './needs.ts';
import {
  actionKey,
  beginExecution,
  recordMoneyEvent,
  refuse,
  type Outcome,
} from './opportunities.ts';
import {
  COMMERCIAL_EFFECTS,
  commercialOperationsFor,
  contactCardDigest,
  adapterForNamespace,
  commercialOperationsInProject,
  intentFor,
  isPerformable,
  receiptOf,
  sendCommercialEffect,
  type CommercialOperation,
  type ContactOfferSeal,
  type PaymentTerms,
  type PerformableAction,
} from './effects.ts';
import type { CashAction, CashMoneyEntry, CashOpportunity, IdempotencyOperation } from '../../domain/types.ts';
import { createHash } from 'node:crypto';
import { composeBuyerMessage } from './outreach.ts';
import { dealPosition } from './journey/position.ts';
import { emptyInvoicingPass, issueOne } from './invoicing.ts';
import { listInvoices } from '../../repos/cashInvoices.ts';
import { usableAdapter } from './effects.ts';
import { decideCommitmentContinuation } from '../effects/posture.ts';
import { continuationAlternativesFor, primaryChannel } from './alternatives.ts';
import { agreementActionHold } from '../../domain/cashJourney.ts';
import { agreementsFor, recordAgreement } from './journey/deal.ts';

const BRAIN = 'BRAIN';

/* ------------------------------------------------------------------------- */
/* Need keys                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * The key an unknown outcome is raised under. Brain writes it, so
 * `conditions.ts` reads the operation back by rebuilding nothing from prose.
 */
export function uncertainEffectKey(opportunityId: string, operationId: string): string {
  return `effect-uncertain:${opportunityId}:${operationId}`;
}

/** The key a provider's refusal is kept under. */
export function failedEffectKey(
  opportunityId: string,
  action: PerformableAction,
  operationId: string,
): string {
  return `effect-failed:${opportunityId}:${action}:${operationId}`;
}

/* ------------------------------------------------------------------------- */
/* One outcome, one meaning                                                   */
/* ------------------------------------------------------------------------- */

export type EffectResult =
  | { kind: 'RECORDED'; receiptRef: string; opportunity: CashOpportunity; message: string }
  /** The effect happened and the record was refused — say so, never hide it. */
  | { kind: 'PERFORMED_NOT_RECORDED'; receiptRef: string; reason: string }
  | { kind: 'UNCERTAIN'; operationId: string; reason: string }
  | { kind: 'FAILED'; operationId: string; reason: string };

function detailFor(action: PerformableAction, opportunity: CashOpportunity): string {
  const payer = opportunity.payer ?? 'the payer';
  const channel = opportunity.reachableChannel ?? 'the recorded channel';
  switch (action) {
    case 'CONTACT_BUYER':
      return `Reached ${payer} through ${channel} with the offer on this card.`;
    case 'QUOTE_AND_INVOICE':
      return `Issued the invoice to ${payer} for the amount recorded as agreed.`;
    case 'ACCEPT_PAYMENT':
      return `Took the payment from ${payer} for the amount outstanding.`;
  }
}

/**
 * Turn what the provider said into what the record says.
 *
 * `amountCents` is what Brain asked for, when the action moves money; a
 * confirmed payment is then also a `CUSTOMER_PAYMENT` carrying the receipt as
 * its verified reference — never a `SETTLEMENT`, which is the money becoming
 * usable and is a separate fact from a different source.
 */
export async function applyEffectOutcome(input: {
  opportunity: CashOpportunity;
  action: PerformableAction;
  occurrence: string;
  outcome: ExternalOutcome;
  actorRef: string;
  amountCents?: number | null;
}): Promise<EffectResult> {
  const { opportunity, action, occurrence, outcome } = input;
  const effect = COMMERCIAL_EFFECTS[action];

  if (outcome.status === 'UNCERTAIN') {
    /*
     * The send left and what happened to it is unknown. Recording a
     * performed action here, or beginning execution, would be the exact
     * defect invariants 25 and 26 exist to refuse. An open need names the
     * unknown outcome instead — and a second pass asks the identical
     * question under the identical key, which `runExternalEffect` answers
     * by trying to reconcile rather than by sending again.
     */
    await raiseNeed({
      projectId: opportunity.projectId,
      opportunityId: opportunity.id,
      actorRef: BRAIN,
      blockedAction: `Confirm whether ${effect.doing} for "${opportunity.title}" actually happened`,
      whyItMatters:
        `Brain tried ${effect.doing} and what happened is unknown. Recording it as done or as ` +
        `failed would both be a guess Brain is not permitted to make, and nothing will send it ` +
        `again. ${outcome.reason}`.trim(),
      recommendedPath:
        'Check the provider directly, then record on this piece whether it happened, with the ' +
        "provider's reference if it did.",
      setupEffort: 'A few minutes of checking.',
      nextStep: 'Confirm the outcome of this attempt and record it.',
      completionCondition: 'The outcome of this attempt is known, one way or the other.',
      blocksState: action === 'CONTACT_BUYER' ? 'EXECUTING' : null,
      requestKey: uncertainEffectKey(opportunity.id, outcome.operation.id),
    });
    return {
      kind: 'UNCERTAIN',
      operationId: outcome.operation.id,
      reason:
        `Brain tried ${effect.doing} and that left the outcome unknown, so nothing here says it ` +
        'happened and this piece has not moved. An open need names it.',
    };
  }

  if (outcome.status === 'FAILED' && outcome.withheld) {
    // The provider is down and its circuit is open: Brain did not send, so the
    // provider refused nothing and there is nothing for a person to fix. The
    // operation stays open and the next attempt after the circuit closes sends
    // it; no need is raised for a wait that resolves itself.
    return { kind: 'FAILED', operationId: outcome.operation.id, reason: outcome.withheld };
  }

  if (outcome.status === 'FAILED') {
    const category = outcome.operation.failureCategory ?? 'unspecified';
    const providerSaid = outcome.operation.resultSummary;
    await raiseNeed({
      projectId: opportunity.projectId,
      opportunityId: opportunity.id,
      actorRef: BRAIN,
      blockedAction: `${effect.doing[0]!.toUpperCase()}${effect.doing.slice(1)} for "${opportunity.title}"`,
      whyItMatters:
        `The provider refused (${category})${providerSaid ? `: ${providerSaid}` : ''}. It is ` +
        'authoritative that nothing happened, so nothing is recorded as done.',
      recommendedPath:
        'Fix what the provider refused, or do it yourself outside Brain and record it on this ' +
        'piece with its reference.',
      setupEffort: 'Depends on the refusal; nothing about it is guessed here.',
      nextStep: 'Do it another way and record it, or correct the integration.',
      completionCondition: `A ${action} is on the record for this piece after this refusal.`,
      blocksState: action === 'CONTACT_BUYER' ? 'EXECUTING' : null,
      requestKey: failedEffectKey(opportunity.id, action, outcome.operation.id),
    });
    return {
      kind: 'FAILED',
      operationId: outcome.operation.id,
      reason: `The provider refused ${effect.doing} (${category}), so nothing was done.`,
    };
  }

  // CONFIRMED, RECONCILED or REPLAYED: the provider's own receipt is what
  // makes this true, carried as the action's reference rather than composed
  // as a sentence about what Brain assumes happened.
  const receiptRef = receiptOf(outcome)!;
  try {
    const recorded = await recordConfirmedEffect({
      opportunityId: opportunity.id,
      action,
      occurrence,
      operation: outcome.operation,
      receiptRef,
      actorRef: input.actorRef,
      amountCents: input.amountCents ?? null,
    });
    return recorded.result;
  } catch (error) {
    /*
     * The provider did it and the record could not be written — a database
     * that went away, a lock that timed out. The operation is SUCCEEDED with
     * the receipt on it and its intent is in the history, so
     * `reconcileConfirmedEffects` finishes this on the next tick without
     * anybody pressing anything, and without sending again.
     */
    return {
      kind: 'PERFORMED_NOT_RECORDED',
      receiptRef,
      reason:
        `writing the record failed (${error instanceof Error ? error.message : String(error)}). ` +
        'The receipt is kept and Brain finishes the record on its next pass; nothing is sent again.',
    };
  }
}

/* ------------------------------------------------------------------------- */
/* A receipt becomes the record — once, whenever it is read                   */
/* ------------------------------------------------------------------------- */

/** The key a confirmed effect is kept under when the piece has moved on. */
export function unappliedEffectKey(
  opportunityId: string,
  action: PerformableAction,
  operationId: string,
): string {
  return `effect-unapplied:${opportunityId}:${action}:${operationId}`;
}

/** The key a confirmed effect is kept under when Brain cannot say which grant covered it. */
export function unattributedEffectKey(opportunityId: string, operationId: string): string {
  return `effect-unattributed:${opportunityId}:${operationId}`;
}

/** The payment entry a confirmed take-payment writes, keyed as the page keys one. */
export function paymentKey(opportunityId: string, receiptRef: string): string {
  return `payment:${opportunityId}:${receiptRef}`;
}

const IN_FLIGHT = new Set<CashOpportunity['state']>(['EXECUTING', 'DELIVERING']);

/** The exact recorded contact, not another attempt at the same logical key. */
function contactIdentityMatches(
  one: CashAction, projectId: string, opportunityId: string, occurrence: string,
  receiptRef: string, grant?: string,
): boolean {
  return one.projectId === projectId && one.opportunityId === opportunityId &&
    one.requestKey === actionKey(opportunityId, 'CONTACT_BUYER', occurrence) &&
    one.action === 'CONTACT_BUYER' && one.performedBy === 'BRAIN' &&
    one.reference === receiptRef && !!one.authorityId.trim() &&
    (grant === undefined || one.authorityId === grant);
}

/**
 * The provider reference can identify a reusable lead, not a unique send.
 * Bind an extant action to its exact operation where the native audit exists.
 * For a pre-audit or interrupted legacy write, refuse ambiguous competing
 * successful retries of this occurrence rather than guessing which it was.
 */
async function contactOperationWitness(
  row: CashAction | undefined, projectId: string, opportunityId: string, occurrence: string,
  operation: IdempotencyOperation, receiptRef: string, grant?: string,
  attempts?: CommercialOperation[],
): Promise<boolean> {
  if (!row || operation.projectId !== projectId || operation.state !== 'SUCCEEDED' ||
      operation.resultRef !== receiptRef || !receiptRef ||
      !contactIdentityMatches(row, projectId, opportunityId, occurrence, receiptRef, grant)) return false;
  const events = (await cashEventsOfKind(opportunityId, 'CASH_ACTION_RECORDED')).filter(event =>
    event.projectId === projectId && event.opportunityId === opportunityId && event.detail?.actionId === row.id);
  if (events.some(event => event.detail.reference !== receiptRef || event.detail.authorityId !== row.authorityId)) return false;
  const bound = events.filter(event => Object.prototype.hasOwnProperty.call(event.detail, 'operationId'));
  if (bound.length) return bound.every(event => event.detail.operationId === operation.id);
  const seen = attempts ?? await commercialOperationsFor(projectId, opportunityId);
  return !seen.some(one => one.action === 'CONTACT_BUYER' && one.occurrence === occurrence &&
    one.operation.id !== operation.id && one.operation.state === 'SUCCEEDED' && one.operation.resultRef === receiptRef);
}

async function confirmedContactOnRecord(
  projectId: string, opportunityId: string, one: CommercialOperation,
  actions: CashAction[], attempts: CommercialOperation[],
): Promise<boolean> {
  const { operation, occurrence } = one;
  if (operation.state !== 'SUCCEEDED' || !operation.resultRef || operation.projectId !== projectId) return false;
  const row = actions.find(action => action.projectId === projectId &&
    action.requestKey === actionKey(opportunityId, 'CONTACT_BUYER', occurrence));
  let grant: string | undefined;
  if (operation.correlationId) {
    try { grant = (await intentFor(opportunityId, operation.correlationId, projectId, occurrence))?.authorityId; }
    catch { return false; }
  }
  return contactOperationWitness(row, projectId, opportunityId, occurrence, operation, operation.resultRef, grant, attempts);
}



function paymentActionMatches(
  row: CashAction | undefined, projectId: string, opportunityId: string, occurrence: string,
  receiptRef: string, grant?: string,
): row is CashAction {
  return !!row && row.projectId === projectId && row.opportunityId === opportunityId &&
    row.requestKey === actionKey(opportunityId, 'ACCEPT_PAYMENT', occurrence) &&
    row.action === 'ACCEPT_PAYMENT' && row.performedBy === 'BRAIN' && row.reference === receiptRef &&
    !!row.authorityId.trim() && (grant === undefined || row.authorityId === grant);
}

async function paymentActionWitness(
  row: CashAction | undefined, projectId: string, opportunityId: string, occurrence: string,
  operation: IdempotencyOperation, receiptRef: string, grant?: string,
): Promise<boolean> {
  if (!paymentActionMatches(row, projectId, opportunityId, occurrence, receiptRef, grant) ||
      operation.projectId !== projectId || operation.state !== 'SUCCEEDED' || operation.resultRef !== receiptRef) return false;
  const events = (await cashEventsOfKind(opportunityId, 'CASH_ACTION_RECORDED')).filter(event =>
    event.projectId === projectId && event.opportunityId === opportunityId && event.detail.actionId === row.id);
  return events.every(event => event.detail.reference === receiptRef && event.detail.authorityId === row.authorityId &&
    (!Object.prototype.hasOwnProperty.call(event.detail, 'operationId') || event.detail.operationId === operation.id));
}

async function confirmedPaymentOnRecord(projectId: string, opportunityId: string, one: CommercialOperation): Promise<boolean> {
  const { operation, occurrence } = one;
  if (!operation.resultRef) return false;
  const row = (await actionsFor(opportunityId)).find(action => action.projectId === projectId &&
    action.requestKey === actionKey(opportunityId, 'ACCEPT_PAYMENT', occurrence));
  let grant: string | undefined;
  try {
    grant = operation.correlationId
      ? (await intentFor(opportunityId, operation.correlationId, projectId, occurrence, 'ACCEPT_PAYMENT'))?.authorityId
      : undefined;
  } catch { return false; }
  return await paymentActionWitness(row, projectId, opportunityId, occurrence, operation, operation.resultRef, grant) &&
    await confirmedPaymentOnLedger(projectId, opportunityId, one);
}

async function paymentAttributionConflict(
  opportunity: CashOpportunity, operation: IdempotencyOperation, receiptRef: string,
): Promise<{ result: EffectResult; created: boolean }> {
  await raiseNeed({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    actorRef: BRAIN,
    blockedAction: `Reconcile the confirmed payment for "${opportunity.title}"`,
    whyItMatters: 'The confirmed provider receipt conflicts with its recorded action, grant or ledger attribution. It is not a second payment and cannot certify this opening.',
    recommendedPath: 'Check the original provider receipt and ledger attribution without rewriting history.',
    setupEffort: 'A few minutes of checking.',
    nextStep: 'Reconcile the exact payment attribution and amount.',
    completionCondition: 'The conflicting payment attribution has been independently reconciled.',
    requestKey: `effect-payment-attribution-conflict:${opportunity.id}:${operation.id}`,
  });
  return { result: { kind: 'PERFORMED_NOT_RECORDED', receiptRef, reason: 'The confirmed payment attribution conflicts with the record.' }, created: false };
}

/** A reference is unique in the project's ledger, not interchangeable across openings. */
function paymentReceiptMatches(
  row: CashMoneyEntry | null, projectId: string, opportunityId: string,
  currency: string, receiptRef: string, amount: number | null,
): boolean {
  return row !== null && row.projectId === projectId && row.opportunityId === opportunityId &&
    row.kind === 'CUSTOMER_PAYMENT' && row.currency === currency &&
    row.verifiedReference?.trim() === receiptRef.trim() &&
    Number.isSafeInteger(row.amountCents) && row.amountCents > 0 &&
    (amount === null || row.amountCents === amount);
}

/** A verified manual amount may differ from the send intent. Preserve an exact
 * new action audit's amount rather than reverting it to the old requested one. */
async function recordedPaymentAmount(
  projectId: string, opportunityId: string, operation: IdempotencyOperation, occurrence: string,
  receiptRef: string,
): Promise<number | null> {
  const row = (await actionsFor(opportunityId)).find(action => action.projectId === projectId &&
    action.opportunityId === opportunityId && action.requestKey === actionKey(opportunityId, 'ACCEPT_PAYMENT', occurrence) &&
    action.action === 'ACCEPT_PAYMENT' && action.performedBy === 'BRAIN' && action.reference === receiptRef);
  if (row) {
    const events = (await cashEventsOfKind(opportunityId, 'CASH_ACTION_RECORDED')).filter(event =>
      event.projectId === projectId && event.opportunityId === opportunityId && event.detail.actionId === row.id &&
      event.detail.operationId === operation.id && event.detail.reference === receiptRef && event.detail.authorityId === row.authorityId &&
      Object.prototype.hasOwnProperty.call(event.detail, 'paymentAmountCents'));
    const amounts = events.map(event => event.detail.paymentAmountCents);
    if (amounts.length && amounts.some(amount => amount !== amounts[0] || typeof amount !== 'number' ||
        !Number.isSafeInteger(amount) || amount <= 0)) throw new Error('Conflicting recorded payment amount.');
    if (amounts.length) return amounts[0] as number;
  }
  return operation.correlationId ? (await intentFor(opportunityId, operation.correlationId, projectId, occurrence, 'ACCEPT_PAYMENT'))?.amountCents ?? null : null;
}

async function confirmedPaymentOnLedger(
  projectId: string, opportunityId: string, one: CommercialOperation,
): Promise<boolean> {
  const { operation, occurrence } = one;
  if (operation.projectId !== projectId || operation.state !== 'SUCCEEDED' || !operation.resultRef) return false;
  const opportunity = await getOpportunity(opportunityId);
  if (!opportunity || opportunity.projectId !== projectId) return false;
  let amount: number | null;
  try { amount = await recordedPaymentAmount(projectId, opportunityId, operation, occurrence, operation.resultRef); }
  catch { return false; }
  return paymentReceiptMatches(await customerPaymentByReference(projectId, operation.resultRef),
    projectId, opportunityId, opportunity.currency, operation.resultRef, amount);
}

/**
 * Record what a provider confirmed, exactly once, from whatever is true now.
 *
 * This is the one place a receipt becomes `cash_actions` and, for a payment,
 * `cash_money_entries` — called straight after a send, after a person settles
 * an unknown, and by the tick for a receipt whose recording never finished. It
 * calls no adapter, so nothing it does can send anything.
 *
 * Three facts decide it, and only the first is current:
 *
 *   - **Where the piece stands now.** A contact on a READY piece begins
 *     execution if beginning is still allowed; anything else is recorded as
 *     history with no transition, and where the effect no longer fits the
 *     piece an open need says so. A transition is never fabricated to make
 *     the record look tidy.
 *   - **The grant it was sent under**, read from the send-time intent rather
 *     than asked again. A revocation stops the next effect; it does not unsay
 *     one that already happened.
 *   - **The amount it was sent for**, from the same intent, never recomputed:
 *     what is outstanding now is not what was taken then.
 *
 * Idempotent by construction: the action is keyed `actionKey(...)` and the
 * payment `paymentKey(...)`, both `ON CONFLICT DO NOTHING`, so a second call —
 * the tick and a person racing, or the same tick twice — writes nothing.
 */
export async function recordConfirmedEffect(input: {
  opportunityId: string;
  action: PerformableAction;
  occurrence: string;
  operation: IdempotencyOperation;
  receiptRef: string;
  actorRef: string;
  /** A person's verified amount for a settled unknown; otherwise the intent's. */
  amountCents?: number | null;
}): Promise<{ result: EffectResult; created: boolean }> {
  const { action, occurrence, operation, receiptRef } = input;
  const effect = COMMERCIAL_EFFECTS[action];
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) {
    return {
      result: { kind: 'PERFORMED_NOT_RECORDED', receiptRef, reason: 'the opportunity is gone.' },
      created: false,
    };
  }
  // A receipt belonging to another project must remain on its own operation,
  // never in this opportunity's actions or reconciliation needs.
  if ((action === 'CONTACT_BUYER' || action === 'ACCEPT_PAYMENT') && operation.projectId !== opportunity.projectId) {
    return { result: { kind: 'PERFORMED_NOT_RECORDED', receiptRef, reason: action === 'CONTACT_BUYER'
      ? 'the confirmed contact belongs to another project.' : 'the confirmed payment belongs to another project.' }, created: false };
  }
  let intent: Awaited<ReturnType<typeof intentFor>> = null;
  let conflictingIntent = false;
  if (operation.correlationId) {
    if (action === 'CONTACT_BUYER' || action === 'ACCEPT_PAYMENT') {
      // A confirmed provider fact is not authority to assign an ambiguous
      // historical send to today's grant. Preserve its reference on a need.
      try {
        intent = await intentFor(opportunity.id, operation.correlationId, opportunity.projectId, occurrence, action);
      } catch {
        conflictingIntent = true;
      }
    } else intent = await intentFor(opportunity.id, operation.correlationId);
  }

  /*
   * The grant this was sent under. An operation from before intents were
   * written has none, and then the only honest attribution is a grant that
   * covers the action now; with neither, the fact stays visible on a need
   * rather than being written against an authority nobody can name.
   */
  const requestKey = actionKey(opportunity.id, action, occurrence);
  // The repository's key is project-scoped; an unrelated project's row is
  // not an idempotent replay. An existing local receipt also preserves its
  // already-recorded grant when the original intent was genuinely absent.
  const priorContact = action === 'CONTACT_BUYER'
    ? (await actionsFor(opportunity.id)).find(one => one.projectId === opportunity.projectId && one.requestKey === requestKey)
    : undefined;
  const conflictingAction = !!priorContact && !await contactOperationWitness(
    priorContact, opportunity.projectId, opportunity.id, occurrence, operation, receiptRef, intent?.authorityId,
  );
  const priorPayment = action === 'ACCEPT_PAYMENT'
    ? (await actionsFor(opportunity.id)).find(one => one.projectId === opportunity.projectId && one.requestKey === requestKey)
    : undefined;
  if (action === 'ACCEPT_PAYMENT' && (conflictingIntent || (priorPayment && !await paymentActionWitness(
    priorPayment, opportunity.projectId, opportunity.id, occurrence, operation, receiptRef, intent?.authorityId,
  )))) return paymentAttributionConflict(opportunity, operation, receiptRef);
  let authorityId = intent?.authorityId ?? (!conflictingAction ? priorContact?.authorityId : null) ?? priorPayment?.authorityId ?? null;
  if (!authorityId && !conflictingIntent && !conflictingAction) {
    const decision = await checkCommercialAuthority({ projectId: opportunity.projectId, action, ...actionContext({ principal: BRAIN }) });
    authorityId = decision.ok && decision.authority ? decision.authority.id : null;
  }
  const unattributed = async (conflict: boolean): Promise<{ result: EffectResult; created: boolean }> => {
    await raiseNeed({
      projectId: opportunity.projectId,
      opportunityId: opportunity.id,
      actorRef: BRAIN,
      blockedAction: `Record ${effect.doing} for "${opportunity.title}"`,
      whyItMatters: conflict
        ? `The provider confirmed it (reference ${receiptRef}), but its contact attribution conflicts with the record. Brain cannot claim it has been recorded.`
        : `The provider confirmed it (reference ${receiptRef}), and Brain holds no record of which ` +
          'standing grant it was sent under, so it cannot be attributed to one.',
      recommendedPath: conflict
        ? 'Reconcile the conflicting contact against its original operation and grant before deciding what to record.'
        : "Record it on this piece yourself with the provider's reference.",
      setupEffort: 'A minute.',
      nextStep: conflict ? 'Resolve the conflicting attribution without rewriting the original record.' : `Record ${action} with reference ${receiptRef}.`,
      completionCondition: conflict ? 'The conflicting contact attribution has been independently reconciled.'
        : `A ${action} carrying reference ${receiptRef} is on the record for this piece.`,
      // A conflict is not resolved by any row carrying this receipt; retain
      // an explicit reconciliation need instead of auto-closing on that.
      requestKey: conflict ? `effect-attribution-conflict:${opportunity.id}:${operation.id}`
        : unattributedEffectKey(opportunity.id, operation.id),
    });
    return {
      result: {
        kind: 'PERFORMED_NOT_RECORDED',
        receiptRef,
        reason: conflict ? 'the contact attribution conflicts with the record; the receipt waits on an open need instead.'
          : 'no grant can be named for it, so it waits on an open need instead.',
      },
      created: false,
    };
  };
  if (conflictingIntent || conflictingAction || !authorityId) return unattributed(conflictingIntent || conflictingAction);

  const detail = detailFor(action, opportunity);
  let created = false;
  let unapplied: string | null = null;
  let confirmedPaymentAmount: number | null = null;

  /*
   * The money first, then the action. A payment whose action landed and whose
   * ledger entry did not advanced the piece's occurrence while leaving the
   * amount outstanding — and the page then offered, and the server accepted,
   * a second charge before any tick finished the record. With the entry
   * written first, a failure here leaves neither, the occurrence unmoved, and
   * the next press or tick replays this same operation rather than a new one.
   */
  if (action === 'ACCEPT_PAYMENT') {
    const mode = await getCashMode(opportunity.projectId);
    const paymentConflict = () => paymentAttributionConflict(opportunity, operation, receiptRef);
    if (operation.state !== 'SUCCEEDED' || operation.resultRef !== receiptRef || !receiptRef ||
        (mode && mode.currency !== opportunity.currency)) return paymentConflict();
    let amount: number | null;
    try {
      amount = input.amountCents ?? await recordedPaymentAmount(opportunity.projectId, opportunity.id, operation, occurrence, receiptRef);
    } catch { return paymentConflict(); }
    const onLedger = await customerPaymentByReference(opportunity.projectId, receiptRef);
    if (onLedger) {
      // A provider receipt can be unique and still be assigned to a different opening.
      if (!paymentReceiptMatches(onLedger, opportunity.projectId, opportunity.id, opportunity.currency, receiptRef, amount)) return paymentConflict();
      confirmedPaymentAmount = onLedger.amountCents;
    } else if (mode && amount !== null && amount > 0) {
      const key = paymentKey(opportunity.id, receiptRef);
      const before = await moneyEntryByKey(opportunity.projectId, key);
      // Keyed exactly as the page's own "Record a payment received" control
      // keys a payment, so a person recording the same receipt by hand is the
      // same entry rather than a second one. A payment, never a settlement:
      // the money becoming usable is a separate fact from a different source.
      const money = await recordMoneyEvent({
        projectId: opportunity.projectId,
        opportunityId: opportunity.id,
        kind: 'CUSTOMER_PAYMENT',
        amountCents: amount,
        currency: mode.currency,
        verifiedReference: receiptRef,
        note: 'Taken by Brain through the payment integration; settlement is recorded separately.',
        idempotencyKey: key,
        actorRef: input.actorRef,
        confirmedEffectOperationId: operation.id,
      });
      if (!money.ok) {
        return {
          result: { kind: 'PERFORMED_NOT_RECORDED', receiptRef, reason: money.reason },
          created,
        };
      }
      if (!paymentReceiptMatches(money.value, opportunity.projectId, opportunity.id, opportunity.currency, receiptRef, amount)) return paymentConflict();
      confirmedPaymentAmount = money.value.amountCents;
      if (!before) created = true;
    } else if (mode) {
      await raiseNeed({
        projectId: opportunity.projectId,
        opportunityId: opportunity.id,
        actorRef: BRAIN,
        blockedAction: `Record the payment taken for "${opportunity.title}"`,
        whyItMatters:
          `The provider confirmed taking a payment (reference ${receiptRef}) and Brain holds no ` +
          'record of the amount it asked for, so it will not write a figure it did not see.',
        recommendedPath: "Record the payment on this piece with the provider's reference and amount.",
        setupEffort: 'A minute.',
        nextStep: `Record the payment with reference ${receiptRef}.`,
        completionCondition: `A payment carrying reference ${receiptRef} is on the ledger.`,
        requestKey: unattributedEffectKey(opportunity.id, operation.id),
      });
    }
    if (mode && amount !== null && amount > 0) {
      await agreementFromPayment({
        opportunity,
        terms: intent?.terms ?? null,
        amountCents: amount,
        currency: mode.currency,
        receiptRef,
        actorRef: input.actorRef,
      });
    }
  }

  const already = action === 'CONTACT_BUYER' ? !!priorContact : action === 'ACCEPT_PAYMENT' ? !!priorPayment
    : (await actionsFor(opportunity.id)).some((one) => one.requestKey === requestKey);
  if (!already) {
    // A confirmed external contact already happened. Persist that fact with
    // the original grant first; beginning execution is a separate current
    // authority/capacity decision and must not rewrite historical authority.
    if (!(action === 'CONTACT_BUYER' && opportunity.state === 'READY') && !IN_FLIGHT.has(opportunity.state)) {
      unapplied =
        `It is ${opportunity.state.toLowerCase()} now${
          intent && intent.stateAtSend !== opportunity.state
            ? `, and was ${intent.stateAtSend.toLowerCase()} when it was sent`
            : ''
        }, so nothing about its state follows from this.`;
    }
    {
      const written = await recordAction({
        projectId: opportunity.projectId,
        opportunityId: opportunity.id,
        authorityId,
        action,
        performedBy: 'BRAIN',
        reference: receiptRef,
        detail,
        confirmedBy: input.actorRef,
        requestKey,
      });
      // ON CONFLICT returns the winner, not proof the winner was this
      // receipt. Check that row before audit, transition or closing a need.
      if (action === 'CONTACT_BUYER' && (!contactIdentityMatches(
        written.action, opportunity.projectId, opportunity.id, occurrence, receiptRef, authorityId,
      ) || (!written.created && !await contactOperationWitness(
        written.action, opportunity.projectId, opportunity.id, occurrence, operation, receiptRef, authorityId,
      )))) return unattributed(true);
      if (action === 'ACCEPT_PAYMENT' && (!paymentActionMatches(
        written.action, opportunity.projectId, opportunity.id, occurrence, receiptRef, authorityId,
      ) || (!written.created && !await paymentActionWitness(
        written.action, opportunity.projectId, opportunity.id, occurrence, operation, receiptRef, authorityId,
      )))) return paymentAttributionConflict(opportunity, operation, receiptRef);
      if (written.created) {
        created = true;
        await recordCashEvent({
          projectId: opportunity.projectId,
          opportunityId: opportunity.id,
          kind: 'CASH_ACTION_RECORDED',
          actorRef: input.actorRef,
          summary: `${action} was performed by brain.`,
          detail: {
            actionId: written.action.id,
            reference: receiptRef,
            authorityId,
            operationId: operation.id,
            authorizedAt: intent ? 'SEND' : 'RECORD',
            ...(action === 'ACCEPT_PAYMENT' && confirmedPaymentAmount !== null ? { paymentAmountCents: confirmedPaymentAmount } : {}),
          },
        });
      }
    }
  }

  if (action === 'CONTACT_BUYER' && opportunity.state === 'READY') {
    const began = await beginExecution({ opportunityId: opportunity.id, actorRef: input.actorRef }, { requestKey, authorityId, receiptRef });
    if (!began.ok) {
      unapplied = `Brain reached the buyer, and beginning execution is refused now: ${began.reason} The contact is recorded; the piece stays ready until that changes.`;
    }
  }
  if (unapplied) {
    await raiseNeed({
      projectId: opportunity.projectId,
      opportunityId: opportunity.id,
      actorRef: BRAIN,
      blockedAction: `Reconcile ${effect.doing} with where "${opportunity.title}" stands now`,
      whyItMatters:
        `The provider confirmed ${effect.doing} (reference ${receiptRef}) and it is recorded as done. ` +
        unapplied,
      recommendedPath:
        action === 'CONTACT_BUYER' && opportunity.state === 'READY'
          ? 'Nothing to send: once beginning execution is allowed again Brain moves it on by itself ' +
            'from the contact already recorded. If it should not proceed, archive it.'
          : 'Check with the payer what this means for them, and decide whether this piece should be ' +
            'reopened, refunded or left as it is.',
      setupEffort: 'A few minutes.',
      nextStep:
        action === 'CONTACT_BUYER' && opportunity.state === 'READY'
          ? 'Resolve the refusal above, or archive the piece.'
          : 'Decide what this effect means for this piece.',
      completionCondition:
        action === 'CONTACT_BUYER'
          ? 'Execution has begun on this piece.'
          : 'A person has decided what this effect means for this piece.',
      requestKey: unappliedEffectKey(opportunity.id, action, operation.id),
    });
  }

  // An outcome that is now known settles the unknown it may have left behind.
  const left = await openNeedForKey(
    opportunity.projectId,
    uncertainEffectKey(opportunity.id, operation.id),
  );
  if (left) {
    await closeNeed({
      needId: left.id,
      to: 'RESOLVED',
      resolution: `It happened: the provider's reference is ${receiptRef}.`,
      actorUserId: input.actorRef,
      verifiedBy: 'BRAIN_READ_THE_ROW',
    });
  }

  const after = (await getOpportunity(opportunity.id))!;
  return {
    result: {
      kind: 'RECORDED',
      receiptRef,
      opportunity: after,
      message: unapplied
        ? `Recorded as done. ${unapplied}`
        : created
          ? 'Recorded.'
          : 'Already recorded.',
    },
    created,
  };
}

/** How long an UNCERTAIN operation sits unchanged before the tick asks its provider again. */
export const UNCERTAIN_REASK_AFTER_MS = 5 * 60_000;
/** The key a payment's missing agreement terms are asked for under. */
export function paymentTermsKey(opportunityId: string, receiptRef: string): string {
  return `payment-terms:${opportunityId}:${receiptRef}`;
}

/**
 * A payment the provider confirmed is a commitment, and the commitment model
 * reads commitments by agreement (`deliverables/commitments.ts`). A payment
 * taken with no agreement on record — a transaction that skipped straight to
 * paying — therefore records its agreement here, through the one writer
 * (`recordAgreement`), with the provider's receipt as the evidence: keyed on
 * the receipt, so a replay or the tick writes nothing a second time.
 *
 * The terms are the ones the send was made under (`EffectIntent.terms`), never
 * re-read from a card that may since have changed. A term nobody stated is
 * never invented: no agreement is written and an open need names what is
 * missing (§39). A payment drawn against an existing agreement adds nothing.
 */
async function agreementFromPayment(input: {
  opportunity: CashOpportunity;
  terms: PaymentTerms | null;
  amountCents: number;
  currency: string;
  receiptRef: string;
  actorRef: string;
}): Promise<void> {
  const { opportunity, terms, receiptRef } = input;
  if (!terms && (await agreementsFor(opportunity.id)).some((one) => one.state === 'AGREED')) return;
  const missing = [
    terms?.deliverable ? null : 'what is being delivered',
    terms?.acceptanceCondition ? null : 'what counts as acceptance',
  ].filter((one): one is string => one !== null);
  let refused: string | null = null;
  if (missing.length === 0) {
    const agreed = await recordAgreement({
      opportunityId: opportunity.id,
      amountCents: input.amountCents,
      currency: input.currency,
      deliverable: terms!.deliverable!,
      acceptanceCondition: terms!.acceptanceCondition!,
      evidenceKind: 'PROVIDER_RECORD',
      evidenceRef: receiptRef,
      actorRef: input.actorRef,
    });
    if (agreed.ok) return;
    refused = agreed.reason;
  }
  await raiseNeed({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    actorRef: BRAIN,
    blockedAction: `Record the agreement behind the payment taken for "${opportunity.title}"`,
    whyItMatters:
      `The provider confirmed a payment (reference ${receiptRef}) and no agreement is on record for ` +
      'it, so nothing says what the buyer is owed for it. ' +
      (refused
        ? `Recording the agreement was refused: ${refused}`
        : `Brain was not told ${missing.join(' or ')}, and will not invent a term nobody stated.`),
    recommendedPath:
      'Record the agreement on this piece with the deliverable, the acceptance condition and the ' +
      "provider's reference as its evidence.",
    setupEffort: 'A minute.',
    nextStep: refused
      ? `Record the agreement for reference ${receiptRef}.`
      : `State ${missing.join(' and ')} for the payment with reference ${receiptRef}.`,
    completionCondition: `An agreement stands behind the payment with reference ${receiptRef}.`,
    requestKey: paymentTermsKey(opportunity.id, receiptRef),
  });
}

/**
 * Ask the provider about every attempt whose executor stopped mid-send.
 *
 * The other half of `reconcileConfirmedEffects`, and it runs first: that pass
 * reads only SUCCEEDED operations, so an attempt left RESERVED by a process
 * that died was reachable only by somebody pressing the same button again at
 * the same occurrence — and once anything else was recorded on the piece, by
 * nobody, while the send gate refused every new attempt because of it. Here
 * the lease running out is the signal, never evidence: the operation is taken
 * over and **asked** (`recoverExternalEffect` calls no `send`). A receipt is
 * recorded once through `applyEffectOutcome`; an unknown becomes a need a
 * person settles; and only "nothing was sent" or the provider saying it did
 * nothing closes it, so a later send runs under a new key.
 *
 * An operation already UNCERTAIN — a send that timed out or threw after the
 * provider may have accepted it, then interrupted — is asked again here too,
 * through `reconcileInterruptedEffect`, so Brain re-reconciles it on its own
 * rather than only when somebody re-runs the same request (CONT-35). Asking is
 * not sending: only the provider's receipt settles it, and anything else
 * leaves it UNCERTAIN with why written on the row and its need still open.
 */
export async function recoverAbandonedEffects(projectId: string): Promise<ReconciledEffect[]> {
  const out: ReconciledEffect[] = [];
  for (const one of await commercialOperationsInProject(projectId)) {
    const { operation } = one;
    const uncertain = operation.state === 'UNCERTAIN';
    if (!uncertain && (operation.state !== 'RESERVED' || operation.failureCategory)) continue;
    // The adapter of the namespace it was sent through: a commitment the
    // continuation gate rerouted is asked of the alternative that sent it.
    const adapter = adapterForNamespace(operation.namespace);
    // No adapter on this process: it cannot be asked, so it waits for one.
    if (!adapter) continue;
    // An unknown an adapter cannot be asked about is a person's to settle: the
    // pass that made it UNCERTAIN already wrote why on the row and opened a
    // need, and asking nobody again on every tick would only churn that row.
    if (uncertain && !adapter.reconcile) continue;
    // Backoff: an unknown is asked about again only once it has sat unchanged
    // for `UNCERTAIN_REASK_AFTER_MS`. Every ask that does not settle it
    // rewrites its reason, which moves `updatedAt`, so one operation is asked
    // at most once per interval rather than on every tick — and a send that
    // has only just gone unanswered gets time to become visible first.
    if (uncertain && Date.now() - Date.parse(operation.updatedAt) < UNCERTAIN_REASK_AFTER_MS) continue;
    const businessId = operation.correlationId ?? one.opportunityId;
    let outcome: ExternalOutcome | null;
    try {
      outcome = uncertain
        ? // CONT-35: a send interrupted after the provider may have accepted
          // it is reconciled by asking, never by sending; FOUND settles it on
          // the provider's receipt, anything else stays UNCERTAIN with the
          // reason recorded on the row.
          await reconcileInterruptedEffect({ adapter, operation, businessId })
        : await recoverExternalEffect({ adapter, operation, businessId });
    } catch {
      continue; // asking failed; the operation is unchanged, so the next pass asks again
    }
    if (!outcome) continue;
    // Still unknown: the open need already names it, and nothing was sent.
    // Only the provider's receipt moves an UNCERTAIN operation on.
    if (uncertain && outcome.status !== 'RECONCILED') continue;
    const opportunity = await getOpportunity(one.opportunityId);
    if (!opportunity) continue;
    let result: EffectResult['kind'] | 'CLOSED_UNSENT' = 'CLOSED_UNSENT';
    if (outcome.status === 'FAILED') {
      await recordCashEvent({
        projectId,
        opportunityId: opportunity.id,
        kind: 'CASH_EFFECT_RECOVERED',
        actorRef: BRAIN,
        summary:
          `An attempt at ${COMMERCIAL_EFFECTS[one.action].doing} stopped before it could have ` +
          'happened, and is closed; a later attempt runs under a new key.',
        detail: { operationId: operation.id, action: one.action, occurrence: one.occurrence },
      });
    } else {
      result = (
        await applyEffectOutcome({
          opportunity,
          action: one.action,
          occurrence: one.occurrence,
          outcome,
          actorRef: BRAIN,
        })
      ).kind;
      await recordCashEvent({
        projectId,
        opportunityId: opportunity.id,
        kind: 'CASH_EFFECT_RECOVERED',
        actorRef: BRAIN,
        summary:
          `Brain asked the provider about an attempt at ${COMMERCIAL_EFFECTS[one.action].doing} ` +
          `${uncertain ? 'whose outcome was unknown' : 'whose executor stopped'}: ` +
          `${result.toLowerCase().replace(/_/g, ' ')}. Nothing was sent again.`,
        detail: {
          operationId: operation.id,
          action: one.action,
          occurrence: one.occurrence,
          result,
          from: uncertain ? 'UNCERTAIN' : 'RESERVED',
        },
      });
    }
    out.push({
      operationId: operation.id,
      opportunityId: opportunity.id,
      action: one.action,
      receiptRef: receiptOf(outcome) ?? '',
      result,
    });
  }
  return out;
}

export interface ReconciledEffect {
  operationId: string;
  opportunityId: string;
  action: PerformableAction;
  receiptRef: string;
  /** `CLOSED_UNSENT`: a recovered attempt that had sent nothing, closed so a new key may follow. */
  result: EffectResult['kind'] | 'CLOSED_UNSENT';
}

/**
 * Finish the record of every effect a provider confirmed and Brain did not
 * finish writing down.
 *
 * Derived from rows on every tick rather than hooked to the moment a write
 * failed, which is what reaches a process that died between the receipt and
 * the record: a `SUCCEEDED` operation carrying a receipt, in one of the three
 * commercial namespaces, whose action — or, for a payment, whose ledger entry
 * — is not there. It never calls an adapter, an `UNCERTAIN` operation is not
 * its business (invariant 26: an unknown is a person's to settle), and a
 * receipt already recorded is skipped before anything is written, so a second
 * pass is a no-op.
 */
export async function reconcileConfirmedEffects(projectId: string): Promise<ReconciledEffect[]> {
  const out: ReconciledEffect[] = [];
  for (const one of await commercialOperationsInProject(projectId)) {
    const { operation } = one;
    if (operation.state !== 'SUCCEEDED' || !operation.resultRef) continue;
    const receiptRef = operation.resultRef;
    const recorded = one.action === 'ACCEPT_PAYMENT'
      ? await confirmedPaymentOnRecord(projectId, one.opportunityId, one)
      : (await actionsFor(one.opportunityId)).some(
        (action) => action.requestKey === actionKey(one.opportunityId, one.action, one.occurrence),
      );
    // A payment is on the ledger once its provider reference is, under
    // whichever key a person or Brain wrote it — one reference is one entry.
    const paid =
      one.action !== 'ACCEPT_PAYMENT' ||
      await confirmedPaymentOnLedger(projectId, one.opportunityId, one);
    // A contact's same-key row alone does not certify its receipt or grant.
    // Reconcile it through the exact witness and resume READY only under the
    // separate current authority gate; non-contact replay is unchanged.
    if (one.action !== 'CONTACT_BUYER' && recorded && paid) continue;

    let done: { result: EffectResult; created: boolean };
    try {
      done = await recordConfirmedEffect({
        opportunityId: one.opportunityId,
        action: one.action,
        occurrence: one.occurrence,
        operation,
        receiptRef,
        actorRef: BRAIN,
      });
    } catch {
      continue; // still SUCCEEDED and still incomplete, so the next pass tries again
    }
    if (done.created) {
      await recordCashEvent({
        projectId,
        opportunityId: one.opportunityId,
        kind: 'CASH_EFFECT_RECONCILED',
        actorRef: BRAIN,
        summary:
          `Brain finished recording ${COMMERCIAL_EFFECTS[one.action].doing} from the provider's ` +
          `receipt ${receiptRef}; nothing was sent again.`,
        detail: {
          operationId: operation.id,
          action: one.action,
          occurrence: one.occurrence,
          receiptRef,
          result: done.result.kind,
        },
      });
    }
    if (one.action === 'CONTACT_BUYER' && recorded && !done.created && done.result.kind === 'RECORDED') continue;
    out.push({
      operationId: operation.id,
      opportunityId: one.opportunityId,
      action: one.action,
      receiptRef,
      result: done.result.kind,
    });
  }

  /*
   * And the needs this raised, once what they wait on is true. A contact that
   * stayed READY is answered the moment execution begins — by the tick from
   * the recorded contact, or by a person — and an effect no grant could be
   * named for is answered once its receipt is on the record. Read from rows,
   * never assumed; a need whose condition has no reading is left to a person.
   */
  for (const need of await listNeeds({ projectId, states: ['OPEN'] })) {
    const key = need.requestKey ?? '';
    if (!key.startsWith('effect-unapplied:') && !key.startsWith('effect-unattributed:')) continue;
    const reading = await readNeedCondition(need);
    if (!reading?.holds) continue;
    await closeNeed({
      needId: need.id,
      to: 'RESOLVED',
      resolution: reading.reading,
      actorUserId: BRAIN,
      verifiedBy: 'BRAIN_READ_THE_ROW',
    });
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* What a send is for                                                         */
/* ------------------------------------------------------------------------- */

interface Prepared {
  payload: Record<string, unknown>;
  amountCents: number | null;
  /** The journey row this send is for: the agreement an invoice bills. */
  subjectRef: string | null;
  contactOffer?: ContactOfferSeal | null;
  contactCardDigest?: string;
  /** The terms of a payment taken with no agreement on record (`EffectIntent.terms`). */
  terms?: PaymentTerms | null;
}

/**
 * The payload boundary: what an adapter is handed for this action, from the
 * rows and nothing the caller sent. No amount is ever composed here.
 *
 * A contact carries the exact offer text and its version — the digest of that
 * text — so the record of what was sent names the words that were sent, and a
 * piece whose offer cannot be drafted is not contacted at all. An invoice is
 * for what is still invoiceable against a live agreement
 * (`journey/deal.ts`), never the whole agreed figure again. A payment is for
 * what is billed and unpaid, or, where nothing is billed yet, what is agreed
 * and unpaid.
 */
export async function prepare(
  action: PerformableAction,
  opportunity: CashOpportunity,
): Promise<Outcome<Prepared>> {
  const payer = opportunity.payer;
  const channel = opportunity.reachableChannel;
  if (action === 'CONTACT_BUYER') {
    /*
     * The message a real provider sends (`outreach.ts`): one address read from
     * the channel the buyer published, the offer and price from the card, an
     * opt-out, and nothing a model wrote. Its version is the digest of the
     * exact words, so the record of what reached the buyer names them.
     */
    const message = composeBuyerMessage(opportunity);
    if (!message.ok) {
      return refuse(`There is no message to send: ${message.reason}. Fill ${message.missing} on the card.`);
    }
    const version = offerVersion(`${message.to}\n${message.subject}\n${message.text}`);
    return {
      ok: true,
      value: {
        payload: {
          payer: payer ?? 'the payer',
          channel: channel ?? 'the recorded channel',
          to: message.to,
          subject: message.subject,
          text: message.text,
          offerVersion: version,
        },
        amountCents: null,
        subjectRef: version,
        contactCardDigest: contactCardDigest(opportunity),
        contactOffer: typeof opportunity.priceCents === 'number' && Number.isSafeInteger(opportunity.priceCents) &&
          opportunity.priceCents > 0 && /^[A-Z]{3}$/.test(opportunity.currency)
          ? { amountCents: opportunity.priceCents, currency: opportunity.currency, messageDigest: version }
          : null,
      },
      message: 'Prepared.',
    };
  }
  if (!payer) return refuse('Nobody is recorded as the payer, so there is nobody to bill.');

  const mode = await getCashMode(opportunity.projectId);
  if (!mode) return refuse('Cash Mode has not been activated for this project.');

  if (action === 'QUOTE_AND_INVOICE') {
    // Never composed here: an invoice is a `cash_invoices` row with its terms,
    // issued under its own key by `invoicing.ts` (see `performCommercialAction`).
    return refuse('An invoice is issued from its drafted row, not from this payload.');
  }

  const position = await dealPosition({ opportunity, currency: mode.currency });
  // The charge payload aggregates live amounts. Do not charge the total (or
  // fall back to card price) when any included agreement has invalid evidence.
  for (const agreement of position.agreements.filter((one) => one.state === 'AGREED' && one.currency === mode.currency)) {
    const held = agreementActionHold(agreement, position.observations);
    if (held) return refuse(held + ' Reconcile the agreement before a new charge.');
  }
  const p = position.pnl;
  if (p.agreedRevenueCents <= 0) {
    if (p.unbackedAgreedCents > 0) {
      return refuse(
        'An amount is recorded as agreed with no agreement behind it. Record the agreement before ' +
          'anything is collected.',
      );
    }
    /*
     * A transaction may skip straight to payment (LIFE-29-1): the buyer pays
     * the price on the card for the deliverable and acceptance condition the
     * card states, and the provider's record of that payment is the evidence
     * of the agreement, written by `recordConfirmedEffect` from these terms.
     * Only when the card states all three: a payment for unstated terms is a
     * charge nothing could be held to, and no term is invented here (§39).
     */
    const deliverable = opportunity.offerScope?.trim() || null;
    const acceptanceCondition = opportunity.acceptanceCondition?.trim() || null;
    const price = opportunity.priceCents;
    if (!deliverable || !acceptanceCondition || !price || price <= 0 || opportunity.currency !== mode.currency) {
      return refuse(
        'No agreement is recorded for this piece, and its card does not state the offer, the ' +
          `acceptance condition and a price in ${mode.currency} to take a payment against, so nothing ` +
          'is owed to collect.',
      );
    }
    const due = price - p.creditedGrossCents;
    if (due <= 0) return refuse('The price on the card has already been paid.');
    return {
      ok: true,
      value: {
        payload: { payer, amountCents: due, currency: mode.currency, invoiceReference: null },
        amountCents: due,
        subjectRef: null,
        terms: { deliverable, acceptanceCondition },
      },
      message: 'Prepared.',
    };
  }
  /*
   * An invoice open for this money is how the buyer pays it. Charging beside
   * one — drafted and about to be sent, of unknown outcome, or issued and
   * payable on the provider's own page — is how a buyer pays twice, and the
   * provider's later reading of the invoice could not be told apart from
   * Brain's charge. So Brain takes payment directly only when no invoice is
   * open; voiding one is the way to take it instead.
   */
  const openInvoices = position.invoices.filter(
    (one) =>
      one.state === 'DRAFTED' || one.state === 'UNCERTAIN' || (one.state === 'ISSUED' && !one.paymentEntryId),
  );
  if (openInvoices.length > 0) {
    return refuse(
      `Invoice ${openInvoices.map((one) => one.id).join(', ')} is open for this money, so the buyer pays it ` +
        'there. Brain does not also charge them; void the invoice first to take payment directly.',
    );
  }
  const outstanding =
    p.invoicedCents > 0
      ? p.owedByBuyerCents
      : // Credited before refunds, as `owed` is: owed-back money is not payment
        // toward an agreement, and a refund never makes it owed again.
        Math.max(0, p.agreedRevenueCents - p.creditedGrossCents);
  if (outstanding <= 0) {
    return refuse('Everything agreed and billed for this piece has already been paid.');
  }
  const open = position.invoices.filter((one) => one.state === 'ISSUED');
  return {
    ok: true,
    value: {
      payload: {
        payer,
        amountCents: outstanding,
        currency: mode.currency,
        invoiceReference: open.at(-1)?.providerNumber ?? open.at(-1)?.providerInvoiceId ?? null,
      },
      amountCents: outstanding,
      subjectRef: open.at(-1)?.id ?? null,
    },
    message: 'Prepared.',
  };
}

/** The version of an offer: the digest of the exact words. */
export function offerVersion(text: string): string {
  return `offer-${createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)}`;
}

/* ------------------------------------------------------------------------- */
/* A person asking Brain to do it                                             */
/* ------------------------------------------------------------------------- */

/** Whether a contact is already on the record for this piece. */
export async function alreadyContacted(opportunityId: string): Promise<boolean> {
  return (await actionsFor(opportunityId)).some((one) => one.action === 'CONTACT_BUYER');
}

export interface SendSlot {
  /** The occurrence this send is for: the next action on the piece. */
  occurrence: string;
  /** Attempts at this occurrence a provider or a person closed as not having happened. */
  retry: number;
}

/**
 * Whether Brain may send this action on this piece now, and under which key.
 *
 * The one answer the tick's contact, a person's press and the execution record
 * all read, because a rule applied by one of three readers is how a second
 * effect gets sent: each of these alone once let one through.
 *
 *   - **Under way.** An operation for this action still RESERVED with no
 *     refusal on it is an executor waiting on a provider. Another send now is
 *     a second effect whatever its key.
 *   - **Happened, not yet on the record.** A SUCCEEDED operation whose action
 *     — or, for a payment, whose ledger entry by the provider's reference — is
 *     missing. The money still reads outstanding and the occurrence may have
 *     moved, so another payment would be a second charge; the tick finishes
 *     the record and nothing is sent until it has.
 *   - **Unknown.** An UNCERTAIN operation under another key is a person's to settle. A
 *     pressing again at the same occurrence reaches the same key, which asks
 *     the provider rather than sending; anything else waits, and the tick
 *     never presses for anybody.
 *
 * The retry is counted from operations closed FAILED at this occurrence —
 * the provider saying nothing happened, or a person establishing it — so a
 * new key is never a resend of an unknown, and the tick and a person compute
 * the same one.
 */
export async function sendGate(
  opportunity: CashOpportunity,
  action: PerformableAction,
): Promise<Outcome<SendSlot>> {
  const effect = COMMERCIAL_EFFECTS[action];
  const doing = `${effect.doing[0]!.toUpperCase()}${effect.doing.slice(1)}`;
  const actions = (await actionsFor(opportunity.id)).filter(one => one.projectId === opportunity.projectId);
  // Counted, not de-duplicated: an action a person recorded by hand may carry
  // no request key, and it is still an occurrence.
  const occurrence = String(actions.length + 1);
  const recorded = new Set(actions.map((one) => one.requestKey));
  const attempts = (await commercialOperationsFor(opportunity.projectId, opportunity.id)).filter(
    (one) => one.action === action,
  );
  const retry = attempts.filter(
    (one) => one.occurrence === occurrence && one.operation.state === 'FAILED',
  ).length;
  for (const one of attempts) {
    const { operation } = one;
    // The key this send would use reaches `runExternalEffect`'s replay,
    // take-over and resume paths, which ask the provider and never send a
    // second time — so an unknown or stopped attempt under that same key is
    // settled by pressing again, and only one under another key blocks.
    const sameKey = one.occurrence === occurrence && one.retry === retry;
    if (operation.state === 'RESERVED' && !operation.failureCategory) {
      const stopped = operation.recoverAfter !== null && operation.recoverAfter <= operationNow();
      if (stopped && sameKey) continue;
      return refuse(
        stopped
          ? `An earlier attempt at ${effect.doing} stopped before it recorded what happened. Brain ` +
              'asks the provider on its next pass, and sends nothing until it knows.'
          : `${doing} is already under way.`,
      );
    }
    if (operation.state === 'UNCERTAIN' && !sameKey) {
      return refuse(
        `An earlier attempt at ${effect.doing} has its outcome unknown. Settle it first, so this ` +
          'is never done twice.',
      );
    }
    if (operation.state === 'SUCCEEDED') {
      const onRecord = action === 'CONTACT_BUYER'
        ? await confirmedContactOnRecord(opportunity.projectId, opportunity.id, one, actions, attempts)
        : action === 'ACCEPT_PAYMENT' ? await confirmedPaymentOnRecord(opportunity.projectId, opportunity.id, one)
        : recorded.has(actionKey(opportunity.id, action, one.occurrence));
      if (!onRecord && !sameKey) {
        return refuse(
          `${doing} already happened (reference ${operation.resultRef ?? 'none'}) and Brain is ` +
            'finishing its record. Nothing more is sent until it has.',
        );
      }
    }
  }
  return { ok: true, value: { occurrence, retry }, message: 'Clear to send.' };
}

/** Where an action Brain performs may start from. */
function stateAllows(action: PerformableAction, state: CashOpportunity['state']): boolean {
  if (action === 'CONTACT_BUYER') return state === 'READY' || state === 'EXECUTING' || state === 'DELIVERING';
  return state === 'EXECUTING' || state === 'DELIVERING';
}

/**
 * S-0485, before anything is sent — by a person's press and by the tick alike:
 * is the dependency this commitment needs down or constrained, and does an
 * earlier attempt for it remain unsettled? `decideCommitmentContinuation`
 * reads that from the effect ledger and `planContinuation` decides. PROCEED
 * sends where the commitment is; REROUTE sends through the alternative a
 * person declared permitted (and, for a supplier, contractually workable —
 * `alternatives.ts`) and Brain can perform through now, and the caller hands
 * the returned `via` to `sendCommercialEffect`. Nothing else sends. An outage
 * is not hammered, a suspended account is not bypassed by another account on
 * the same channel, a commitment with an unsettled effect — through any
 * namespace — is reconciled before anything is resent or moved, and a
 * deadline a wait could miss is escalated now — each decision, with the
 * alternatives it skipped and why, on the cash record.
 * The attempt being made now is not counted as unsettled: it reconciles under
 * its own key rather than resending.
 */
export interface ContinuationRoute {
  /**
   * The alternative namespace this send goes through, or null for the
   * action's own. Hand it to `sendCommercialEffect` unchanged.
   */
  via: string | null;
}

export async function continuationGate(
  opportunity: CashOpportunity,
  action: PerformableAction,
  occurrence: string,
  actorRef: string,
): Promise<Outcome<ContinuationRoute>> {
  const effect = COMMERCIAL_EFFECTS[action];
  const primary = effect.namespace.name;
  const base = `cash:${opportunity.id}:${action}:`;
  const current = `${base}${occurrence}`;
  /*
   * An attempt continues where it started. An occurrence that already has an
   * operation not closed as FAILED — under way, unknown, refused retryably or
   * confirmed — is pinned to that operation's namespace: pressing again
   * reaches the same key there, which asks the provider rather than sending,
   * and moving it anywhere else would be a second send of one commitment.
   */
  const attempts = (await commercialOperationsFor(opportunity.projectId, opportunity.id)).filter(
    (one) => one.action === action,
  );
  const pinned =
    attempts.find((one) => one.occurrence === occurrence && one.operation.state !== 'FAILED')?.operation.namespace ??
    null;
  const alternatives = pinned === null ? await continuationAlternativesFor(opportunity.projectId, opportunity.id, action) : [];
  const namespace = pinned ?? primary;
  const commitmentNamespaces = [
    ...new Set([primary, ...attempts.map((one) => one.operation.namespace)].filter((name) => name !== namespace)),
  ];
  const continuation = await decideCommitmentContinuation({
    projectId: opportunity.projectId,
    namespace,
    // What the commitment reaches people through, in a declaration's words —
    // never the published address, which no alternative's channel could equal.
    channel: pinned === null || pinned === primary ? primaryChannel(action) : null,
    otherAttempt: (op) =>
      op.correlationId !== null &&
      op.correlationId.startsWith(base) &&
      op.correlationId !== current &&
      !op.correlationId.startsWith(`${current}:`),
    deadline: opportunity.deadline,
    alternatives,
    commitmentNamespaces,
  });
  const via = (name: string): string | null => (name === primary ? null : name);
  if (continuation.action === 'PROCEED') return { ok: true, value: { via: via(namespace) }, message: continuation.reason };
  const rerouted = continuation.action === 'REROUTE' && continuation.to !== null;
  const answer: Outcome<ContinuationRoute> = rerouted
    ? { ok: true, value: { via: via(continuation.to!) }, message: continuation.reason }
    : refuse(`Nothing was sent: ${continuation.reason}.`);
  /*
   * Recorded when the decision changes, not every time it is read. The tick
   * asks this of every held piece on every pass, and a hold waiting on a
   * person persists until the person acts — one row per pass would bury the
   * piece's real history under copies of one decision. What identifies the
   * decision is what it decided and why it held, never the prose, which may
   * name a time. A reroute is recorded the same way: the decision row names
   * where the commitment went, and the operation under that namespace is the
   * send itself.
   */
  const signature = continuationSignature({
    action,
    occurrence,
    decision: continuation.action,
    to: continuation.to,
    namespace: continuation.namespace,
    health: continuation.health.status,
    unsettled: continuation.unsettled,
    timeCritical: continuation.timeCritical,
  });
  const previous = (await cashEventsOfKind(opportunity.id, 'CASH_CONTINUATION_DECIDED'))
    .filter((event) => event.detail['action'] === action)
    .at(-1);
  const escalates = continuationNeedsAPerson(continuation.action);
  /*
   * A decision recorded before escalations raised needs carries no `needId`,
   * and is treated as a changed decision once so the person it promised to
   * tell is actually told. After that the signature governs as before: a need
   * a person withdrew is not raised again on every tick while the same
   * decision holds.
   */
  if (
    previous &&
    continuationSignature(previous.detail) === signature &&
    (!escalates || typeof previous.detail['needId'] === 'string')
  ) {
    return answer;
  }
  /*
   * "A person is told now" is a need, never a history row. The cash event is
   * the record of the decision; the need is what reaches the review a person
   * already reads, with the way forward, and what a time-critical commitment
   * or an external constraint is waiting on.
   */
  const needId = continuationNeedsAPerson(continuation.action)
    ? await raiseContinuationNeed(opportunity, action, continuation.action, continuation.reason, continuation.skipped)
    : null;
  await recordCashEvent({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    kind: 'CASH_CONTINUATION_DECIDED',
    actorRef,
    summary: rerouted
      ? `Brain is attempting ${effect.doing} through ${continuation.to}, because ${continuation.namespace} is ${
          continuation.health.status === 'OUTAGE' ? 'down' : 'constrained'
        }.`
      : `Brain did not attempt ${effect.doing}: ${continuation.action.toLowerCase().replace(/_/g, ' ')}.`,
    detail: {
      action,
      occurrence,
      decision: continuation.action,
      to: continuation.to,
      reason: continuation.reason,
      skipped: continuation.skipped,
      namespace: continuation.namespace,
      health: continuation.health.status,
      healthReason: continuation.health.reason,
      unsettled: continuation.unsettled,
      timeCritical: continuation.timeCritical,
      needId,
    },
  });
  return answer;
}

/** The continuation decisions a person must act on: everything else resolves itself or is reconciled by Brain. */
export function continuationNeedsAPerson(decision: string): decision is 'ESCALATE_TIME_CRITICAL' | 'EXTERNAL_CONSTRAINT' {
  return decision === 'ESCALATE_TIME_CRITICAL' || decision === 'EXTERNAL_CONSTRAINT';
}

/** What makes an escalated continuation the same need: one per piece, action and decision. */
export function continuationNeedKey(opportunityId: string, action: PerformableAction, decision: string): string {
  return `continuation:${opportunityId}:${action}:${decision}`;
}

async function raiseContinuationNeed(
  opportunity: CashOpportunity,
  action: PerformableAction,
  decision: 'ESCALATE_TIME_CRITICAL' | 'EXTERNAL_CONSTRAINT',
  reason: string,
  skipped: { namespace: string; why: string }[],
): Promise<string | null> {
  const effect = COMMERCIAL_EFFECTS[action];
  const alternatives = skipped.length
    ? ` Alternatives considered and not taken: ${skipped.map((one) => `${one.namespace} (${one.why})`).join('; ')}.`
    : ' No alternative is registered for it.';
  const timeCritical = decision === 'ESCALATE_TIME_CRITICAL';
  const raised = await raiseNeed({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    actorRef: BRAIN,
    blockedAction: `${effect.doing[0]!.toUpperCase()}${effect.doing.slice(1)} for "${opportunity.title}"`,
    whyItMatters:
      (timeCritical
        ? `This commitment is due ${opportunity.deadline ?? 'soon'} and waiting out the outage could miss it. `
        : 'The dependency refused for good, and no other service may be used to get past that refusal. ') +
      `Brain sent nothing: ${reason}.${alternatives}`,
    recommendedPath: timeCritical
      ? 'Do it yourself outside Brain before the deadline and record it on this piece with its reference, ' +
        'or tell the counterparty now and agree a new date.'
      : 'Restore the account or integration that refused, or permit an alternative channel or supplier for ' +
        'this commitment; otherwise do it yourself outside Brain and record it on this piece.',
    setupEffort: 'Depends on the dependency; nothing about it is guessed here.',
    nextStep: timeCritical
      ? 'Preserve the commitment before its deadline, then record what was done.'
      : 'Restore or replace the refusing dependency, or record the commitment done another way.',
    completionCondition: `A ${action} is on the record for this piece, or its commitment is explicitly renegotiated.`,
    blocksState: action === 'CONTACT_BUYER' ? 'EXECUTING' : null,
    requestKey: continuationNeedKey(opportunity.id, action, decision),
  });
  return raised.ok ? raised.value.id : null;
}

/** The fields of a continuation decision that make it a different decision. */
export function continuationSignature(detail: Record<string, unknown>): string {
  return JSON.stringify([
    detail['action'] ?? null,
    detail['occurrence'] ?? null,
    detail['decision'] ?? null,
    detail['to'] ?? null,
    detail['namespace'] ?? null,
    detail['health'] ?? null,
    detail['unsettled'] ?? null,
    detail['timeCritical'] ?? null,
  ]);
}

/**
 * Have Brain perform one commercial action on this piece now.
 *
 * `expectedOccurrence` is what the page said the next occurrence was. It is
 * compared, never used: the key is built from the server's own count, and a
 * second press that arrives after the first was recorded is refused here
 * rather than becoming a second invoice. An attempt still unresolved is the
 * same occurrence, so pressing again reconciles it rather than resending.
 */
export async function performCommercialAction(input: {
  opportunityId: string;
  action: string;
  actorRef: string;
  expectedOccurrence: string;
}): Promise<Outcome<EffectResult>> {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) return refuse('No opportunity with that id.');
  if (!isPerformable(input.action)) {
    return refuse(
      `"${input.action}" is not something Brain can be connected to perform. It can perform ` +
        `one of: ${Object.keys(COMMERCIAL_EFFECTS).join(', ')}.`,
    );
  }
  const action = input.action;
  const effect = COMMERCIAL_EFFECTS[action];

  if (!stateAllows(action, opportunity.state)) {
    return refuse(
      `This is ${opportunity.state.toLowerCase()}, and ${effect.doing} is not something that ` +
        'happens from there.',
    );
  }

  // A READY piece already reached is waiting on the transition, not on a
  // second message: the contact is on the record (`recordConfirmedEffect`).
  if (action === 'CONTACT_BUYER' && opportunity.state === 'READY' && (await alreadyContacted(opportunity.id))) {
    return refuse(
      'The buyer has already been reached; this is waiting to begin execution from that contact, ' +
        'which Brain does by itself once it is allowed. Nothing more is sent.',
    );
  }

  // Deny by default, the person's decision first. The person who pressed is the principal;
  // Brain performs it through the registered provider adapter.
  const decision = await checkCommercialAuthority({
    projectId: opportunity.projectId,
    action,
    ...actionContext({ principal: input.actorRef, performedBy: 'BRAIN' }),
  });
  if (!decision.ok) {
    return refuse(
      `Not authorized to ${action}: ${decision.reason}. That is a decision for the person whose ` +
        'account this is.',
    );
  }
  /*
   * The decision above is an authorization, not an effect: it is recorded as
   * AUTHORIZED. What an attempt then actually did — performed, replayed,
   * failed or unknown — is recorded from the effect's own record once it is
   * known, beside the decision that allowed it. A refusal below that stops
   * before anything is attempted leaves no receipt, because nothing was done.
   */
  const receipt = (disposition: EffectDisposition, refs: { receiptRef?: string | null; operationId?: string | null } = {}) =>
    recordEffectReceipt({
      projectId: opportunity.projectId,
      opportunityId: opportunity.id,
      action,
      decisionId: decision.decisionId,
      disposition,
      receiptRef: refs.receiptRef ?? null,
      operationId: refs.operationId ?? null,
      actorRef: input.actorRef,
    });

  const reading = await readCapability(effect.capability);
  if (reading.state !== 'PRESENT') {
    return refuse(
      `${effect.doing[0]!.toUpperCase()}${effect.doing.slice(1)} needs ${effect.capability}, ` +
        `which reads ${reading.state}: no integration for it is registered on this Brain. Do it ` +
        'yourself and record it on this piece instead.',
    );
  }

  /*
   * An invoice has exactly one way out of Brain: its drafted `cash_invoices`
   * row, issued under `issueInvoiceKey(row)` by `invoicing.ts`. A person's
   * press issues that same row now instead of composing a second request, so a
   * press racing the tick is one operation and never two invoices — and an
   * invoice with no drafted terms (who is billed, the tax treatment, the due
   * date) is refused rather than invented.
   */
  if (action === 'QUOTE_AND_INVOICE') {
    const pending = (
      await listInvoices({ projectId: opportunity.projectId, opportunityId: opportunity.id, states: ['DRAFTED', 'UNCERTAIN'] })
    )[0];
    if (!pending) {
      return refuse(
        'No invoice is drafted for this piece. Request one with the customer it bills, the tax ' +
          'treatment and the due date; Brain issues it under your authority, once, and never invents ' +
          'those terms.',
      );
    }
    const pass = emptyInvoicingPass();
    await issueOne(pending, pass);
    // The invoice row is this effect's record.
    const after = (await listInvoices({ projectId: opportunity.projectId, opportunityId: opportunity.id })).find(
      (one) => one.id === pending.id,
    )!;
    const refreshed = (await getOpportunity(opportunity.id))!;
    const result: EffectResult =
      after.state === 'ISSUED' || after.state === 'PAID' || after.state === 'SETTLED'
        ? {
            kind: 'RECORDED',
            receiptRef: after.providerInvoiceId ?? after.id,
            opportunity: refreshed,
            message: `Issued. The provider's reference is ${after.providerInvoiceId}.`,
          }
        : after.state === 'UNCERTAIN'
          ? { kind: 'UNCERTAIN', operationId: after.id, reason: after.stateReason ?? 'The outcome is unknown; Brain asks the provider and never resends.' }
          : after.state === 'FAILED'
            ? { kind: 'FAILED', operationId: after.id, reason: after.stateReason ?? 'The provider refused it.' }
            : { kind: 'FAILED', operationId: after.id, reason: pass.withheld[0]?.because ?? 'It was not issued.' };
    // Issued is performed, uncertain is unknown, and an invoice still drafted or failed was not issued.
    await receipt(
      result.kind === 'RECORDED' ? 'PERFORMED' : result.kind === 'UNCERTAIN' ? 'UNKNOWN' : 'FAILED',
      result.kind === 'RECORDED' ? { receiptRef: result.receiptRef, operationId: after.id } : { operationId: after.id },
    );
    if (result.kind === 'FAILED' && after.state === 'DRAFTED') return refuse(result.reason);
    return { ok: true, value: result, message: messageFor(result) };
  }

  // Taking a payment is something Brain performs only through a charge adapter.
  // A payment reader (the buyer paying an invoice's hosted page) makes
  // TAKE_A_PAYMENT present too, and is read back by `invoicing.ts` rather than
  // sent from here.
  if (action === 'ACCEPT_PAYMENT' && !usableAdapter(effect.namespace)) {
    return refuse(
      'The buyer pays the invoice through the provider’s own payment page, and Brain records the ' +
        'payment when the provider says it arrived. There is nothing for Brain to charge.',
    );
  }

  const gate = await sendGate(opportunity, action);
  if (!gate.ok) return gate;
  const { occurrence, retry } = gate.value;
  if (input.expectedOccurrence !== occurrence) {
    return refuse(
      'Something has been recorded on this piece since the page was loaded, so this press may ' +
        'already have been done. Reload and check before asking again.',
    );
  }

  const continuing = await continuationGate(opportunity, action, occurrence, input.actorRef);
  if (!continuing.ok) return continuing;

  const prepared = await prepare(action, opportunity);
  if (!prepared.ok) return prepared;

  let outcome: ExternalOutcome;
  try {
    outcome = await sendCommercialEffect({
      action,
      projectId: opportunity.projectId,
      opportunityId: opportunity.id,
      occurrence,
      retry,
      payload: prepared.value.payload,
      authorityId: decision.authority!.id,
      amountCents: prepared.value.amountCents,
      stateAtSend: opportunity.state,
      subjectRef: prepared.value.subjectRef,
      via: continuing.value.via,
      terms: prepared.value.terms ?? null,
      contactOffer: prepared.value.contactOffer ?? null,
      contactCardDigest: prepared.value.contactCardDigest,
      // Seal the scope at preparation/send time, not when a delayed provider
      // response or outcome pass later re-reads a changed card.
      contactScope: action === 'CONTACT_BUYER'
        ? { mechanism: opportunity.mechanism, channel: opportunity.reachableChannel }
        : null,
    });
  } catch (error) {
    if (error instanceof OperationInProgress) {
      return refuse(`${effect.doing[0]!.toUpperCase()}${effect.doing.slice(1)} is already under way.`);
    }
    if (error instanceof OperationConflict) {
      return refuse(
        'An attempt for this occurrence was made with different figures, and its outcome is not ' +
          'settled. Settle it before asking again.',
      );
    }
    // A late error is not evidence the effect did not happen (invariant 26): it is recorded as unknown.
    await receipt('UNKNOWN');
    return refuse(
      `Brain could not attempt ${effect.doing}: ${error instanceof Error ? error.message : String(error)}. ` +
        'Nothing here says it happened.',
    );
  }

  await receipt(effectDispositionOf(outcome), {
    receiptRef: outcome.status === 'CONFIRMED' || outcome.status === 'RECONCILED' ? outcome.receiptRef : null,
    operationId: outcome.operation.id,
  });
  const result = await applyEffectOutcome({
    opportunity,
    action,
    occurrence,
    outcome,
    actorRef: input.actorRef,
    amountCents: prepared.value.amountCents,
  });
  await recordCashEvent({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    kind: 'CASH_EFFECT_ATTEMPTED',
    actorRef: input.actorRef,
    summary: `Brain attempted ${effect.doing}: ${result.kind.toLowerCase().replace(/_/g, ' ')}.`,
    detail: { action, occurrence, operationId: outcome.operation.id, result: result.kind },
  });
  return { ok: true, value: result, message: messageFor(result) };
}

/** What the effect record says an attempt did. A replay did nothing new; an uncertain outcome is unknown. */
export function effectDispositionOf(outcome: Pick<ExternalOutcome, 'status'>): EffectDisposition {
  switch (outcome.status) {
    case 'CONFIRMED':
    case 'RECONCILED':
      return 'PERFORMED';
    case 'REPLAYED':
      return 'REPLAYED';
    case 'FAILED':
      return 'FAILED';
    case 'UNCERTAIN':
      return 'UNKNOWN';
  }
}

function messageFor(result: EffectResult): string {
  switch (result.kind) {
    case 'RECORDED':
      return `Done. The provider's reference is ${result.receiptRef}.`;
    case 'PERFORMED_NOT_RECORDED':
      return `It happened (reference ${result.receiptRef}), and recording it was refused: ${result.reason}`;
    case 'UNCERTAIN':
    case 'FAILED':
      return result.reason;
  }
}

/* ------------------------------------------------------------------------- */
/* A person settling an unknown                                               */
/* ------------------------------------------------------------------------- */

/**
 * A person checked the provider and says what happened to an attempt whose
 * outcome Brain could not establish.
 *
 * `HAPPENED` needs the provider's reference: a person's word that it happened
 * with nothing to trace is the same unverifiable claim an `UNCERTAIN` exists to
 * refuse. `DID_NOT_HAPPEN` closes the operation as failed, which is terminal
 * for that attempt: nothing resends it, and the piece stays where it was.
 */
export async function resolveCommercialEffect(input: {
  opportunityId: string;
  operationId: string;
  actorRef: string;
  happened: boolean;
  receiptRef?: string | null;
  /** For a payment: the amount the person verified the provider took. */
  amountCents?: number | null;
  note: string;
}): Promise<Outcome<EffectResult>> {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) return refuse('No opportunity with that id.');
  const note = input.note.trim();
  if (!note) return refuse('Say what you checked. It is kept with the resolution.');

  const found = (await commercialOperationsFor(opportunity.projectId, opportunity.id)).find(
    (one) => one.operation.id === input.operationId,
  );
  // The same answer for an operation that is not this piece's as for one that
  // does not exist: a resolution cannot be used to reach another piece's row.
  if (!found) return refuse('No attempt with that id on this piece.');
  if (found.operation.state !== 'UNCERTAIN') {
    return refuse(
      `That attempt is ${found.operation.state.toLowerCase()}, not unknown. Only an unknown ` +
        'outcome can be settled, and a known one is never overwritten.',
    );
  }

  if (input.happened) {
    const receiptRef = input.receiptRef?.trim();
    if (!receiptRef) {
      return refuse(
        "Give the provider's reference for it. A record that it happened with nothing to trace " +
          'is the unverifiable claim this exists to refuse.',
      );
    }
    if (found.action === 'ACCEPT_PAYMENT' && !(input.amountCents && input.amountCents > 0)) {
      return refuse('Give the amount the provider shows was taken, so the payment can be recorded.');
    }
    const resolved = await resolveUncertain(found.operation.id, {
      as: 'SUCCEEDED',
      resultRef: receiptRef,
      summary: `Confirmed by a person: ${note}`,
    });
    if (!resolved) return refuse('That attempt changed while it was being settled. Reload.');
    const operation = (await getOperation(found.operation.id))!;
    const result = await applyEffectOutcome({
      opportunity,
      action: found.action,
      occurrence: found.occurrence,
      outcome: { status: 'RECONCILED', operation, receiptRef },
      actorRef: input.actorRef,
      amountCents: input.amountCents ?? null,
    });
    await resolutionEvent(opportunity, found, input.actorRef, 'HAPPENED', note);
    return { ok: true, value: result, message: messageFor(result) };
  }

  const resolved = await resolveUncertain(found.operation.id, {
    as: 'FAILED',
    category: 'ABANDONED',
    detail: `Confirmed by a person that it did not happen: ${note}`,
  });
  if (!resolved) return refuse('That attempt changed while it was being settled. Reload.');
  const left = await openNeedForKey(
    opportunity.projectId,
    uncertainEffectKey(opportunity.id, found.operation.id),
  );
  if (left) {
    await closeNeed({
      needId: left.id,
      to: 'RESOLVED',
      resolution: `It did not happen: ${note}`,
      actorUserId: input.actorRef,
      verifiedBy: 'BRAIN_READ_THE_ROW',
    });
  }
  await resolutionEvent(opportunity, found, input.actorRef, 'DID_NOT_HAPPEN', note);
  const result: EffectResult = {
    kind: 'FAILED',
    operationId: found.operation.id,
    reason:
      'Recorded as not having happened. Nothing will send it again; do it yourself and record ' +
      'it here, or ask Brain to try again.',
  };
  return { ok: true, value: result, message: result.reason };
}

async function resolutionEvent(
  opportunity: CashOpportunity,
  found: CommercialOperation,
  actorRef: string,
  as: 'HAPPENED' | 'DID_NOT_HAPPEN',
  note: string,
): Promise<void> {
  await recordCashEvent({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    kind: 'CASH_EFFECT_RESOLVED',
    actorRef,
    summary: `A person settled an unknown outcome of ${COMMERCIAL_EFFECTS[found.action].doing}: ${
      as === 'HAPPENED' ? 'it happened' : 'it did not happen'
    }.`,
    detail: { operationId: found.operation.id, action: found.action, occurrence: found.occurrence, as, note },
  });
}

/* ------------------------------------------------------------------------- */
/* What the page shows                                                        */
/* ------------------------------------------------------------------------- */

export interface EffectAttemptView {
  operationId: string;
  action: PerformableAction;
  occurrence: string;
  /** `PERFORMED` = succeeded and on the record; `UNRECORDED` = succeeded, not yet. */
  status: 'PERFORMED' | 'UNRECORDED' | 'UNKNOWN' | 'REFUSED' | 'IN_PROGRESS';
  receiptRef: string | null;
  reason: string | null;
  at: string;
}

function statusOf(operation: IdempotencyOperation, recorded: boolean): EffectAttemptView['status'] {
  switch (operation.state) {
    case 'SUCCEEDED':
      return recorded ? 'PERFORMED' : 'UNRECORDED';
    case 'UNCERTAIN':
      return 'UNKNOWN';
    case 'FAILED':
      return 'REFUSED';
    default:
      // A retryable refusal leaves the operation reserved with a category on
      // it; reported as refused, since the provider said nothing happened.
      return operation.failureCategory ? 'REFUSED' : 'IN_PROGRESS';
  }
}

/** Every attempt Brain has made on this piece, as the page reads them. */
export async function effectAttemptsFor(
  projectId: string,
  opportunityId: string,
): Promise<EffectAttemptView[]> {
  const attempts = await commercialOperationsFor(projectId, opportunityId);
  if (attempts.length === 0) return [];
  const actions = (await actionsFor(opportunityId)).filter(one => one.projectId === projectId);
  const keys = new Set(actions.map((one) => one.requestKey));
  // A payment is on the record only once its ledger entry is too: the action
  // alone would read PERFORMED over money that still reads outstanding.
  const views: EffectAttemptView[] = [];
  for (const one of attempts) {
    const recorded = one.action === 'CONTACT_BUYER'
      ? await confirmedContactOnRecord(projectId, opportunityId, one, actions, attempts)
      : one.action === 'ACCEPT_PAYMENT' ? await confirmedPaymentOnRecord(projectId, opportunityId, one)
      : keys.has(actionKey(opportunityId, one.action, one.occurrence));
    views.push(toView(one, recorded));
  }
  return views;
}

function toView(one: CommercialOperation, recorded: boolean): EffectAttemptView {
  return {
    operationId: one.operation.id,
    action: one.action,
    occurrence: one.occurrence,
    status: statusOf(one.operation, recorded),
    receiptRef: one.operation.resultRef,
    reason: one.operation.uncertaintyReason ?? one.operation.resultSummary ?? one.operation.failureCategory,
    at: one.operation.updatedAt,
  };
}
