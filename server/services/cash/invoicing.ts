/**
 * Issuing an invoice for an agreed amount, and learning — from the provider,
 * twice — that the customer paid and that the money became usable.
 *
 * ---------------------------------------------------------------------------
 * Brain chooses none of the terms
 * ---------------------------------------------------------------------------
 *
 * The amount and the currency are the `PIPELINE_AGREED` ledger entry the
 * invoice names — what somebody already recorded as agreed. The customer's
 * name and billing address, the tax treatment and the due date are what a
 * person recorded with the request. Every one of those is a fact Brain would
 * otherwise have to invent, and a wrong invoice sent to a real customer is not
 * something a later correction undoes. A missing term is a refusal naming it.
 *
 * ---------------------------------------------------------------------------
 * Three passes on the tick, each idempotent by its own rows
 * ---------------------------------------------------------------------------
 *
 *   issue      DRAFTED → ISSUED through `runExternalEffect`, under
 *              QUOTE_AND_INVOICE authority, only while ISSUE_AN_INVOICE reads
 *              PRESENT. An unknown outcome is UNCERTAIN with a need, and the
 *              next pass *asks the provider* under the same key rather than
 *              sending again — that is the recovery by prior request identity.
 *   payment    ISSUED → PAID when the provider says the customer paid. One
 *              CUSTOMER_PAYMENT, keyed on the invoice, backed by the invoice
 *              Brain issued under QUOTE_AND_INVOICE — the buyer paying it is
 *              not Brain taking a payment, and a revoked grant does not
 *              unsay money that arrived.
 *   settlement PAID → SETTLED when the provider says the funds are available.
 *              One SETTLEMENT for the gross amount and one COST for the
 *              provider's fee, so available funds equal what actually landed
 *              and the fee is counted once, as a cost.
 *
 * The payment and the settlement are never one entry. `money.ts` exists to keep
 * them apart: a payment is not funds until the provider says it is.
 */
import { agreementLedgerKey, dealPosition, invoiceableAgreements } from './journey/position.ts';
import { getOpportunity, needForKey } from '../../repos/cashPortfolio.ts';
import { draftInvoice, getInvoice, listInvoices, moveInvoice, paymentNamedByAnotherInvoice } from '../../repos/cashInvoices.ts';
import { recordAction } from '../../repos/cashActions.ts';
import { getCashMode, recordCashEvent } from '../../repos/cashMode.ts';
import { actionContext, checkCommercialAuthority } from './authority.ts';
import { readCapability } from './capabilities.ts';
import { listAttempts } from '../../repos/idempotency.ts';
import { ISSUE_INVOICE_NAMESPACE, issueInvoiceOperation, issueInvoiceReserved, sendIssueInvoice, adapterStatus, commercialOperationsFor } from './effects.ts';
import { raiseNeed } from './needs.ts';
import { recordMoneyEvent, voidUncoveredDrafts } from './opportunities.ts';
import { usablePaymentReader } from './providers/payments.ts';
import { ADDRESS } from './providers/config.ts';
import { TAX_TREATMENTS, dueDateSeconds } from './providers/stripe.ts';
import type { ExternalOutcome } from '../effects/external.ts';
import type { CashInvoice, CashMoneyEntry } from '../../domain/types.ts';
import { serializeCash } from '../../repos/cashLock.ts';
import { canonicalMoneyOccurrence, customerPaymentByReference, getMoneyEntry, invoicePaymentAdmitted, moneyEntryByKey } from '../../repos/cashLedger.ts';
import { agreementsFor, observationsFor } from '../../repos/cashJourney.ts';
import { agreementActionHold } from '../../domain/cashJourney.ts';

const BRAIN = 'BRAIN';
const INVOICE_ACTION = 'QUOTE_AND_INVOICE';

/** How often one issued invoice is asked about. Not a deadline — a courtesy to the provider. */
export const PAYMENT_READ_INTERVAL_MS = 5 * 60 * 1000;

type Outcome<T> = { ok: true; value: T; message: string } | { ok: false; reason: string };

function refuse<T>(reason: string): Outcome<T> {
  return { ok: false, reason };
}

/**
 * A person's request to invoice an agreed amount, recorded as a draft.
 *
 * Nothing is sent here. The tick issues it, under the standing authority and
 * only while a provider is usable, so a request made before a key exists is
 * kept and goes out by itself once one does.
 */
export async function requestInvoice(input: {
  projectId: string;
  opportunityId: string;
  pipelineEntryId?: string | null;
  customerName: string;
  customerEmail: string;
  taxTreatment: string;
  dueDate: string;
  actorRef: string;
  now?: Date;
}): Promise<Outcome<CashInvoice>> {
  const mode = await getCashMode(input.projectId);
  if (!mode) return refuse('Cash Mode has not been activated for this project.');
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity || opportunity.projectId !== input.projectId) return refuse('No opportunity with that id.');

  /*
   * Only an amount a live agreement stands behind is invoiceable
   * (`journey/deal.ts`). An agreement writes exactly one PIPELINE_AGREED entry,
   * keyed `agreement:<id>`, carrying the deliverable, the acceptance condition
   * and the evidence the buyer agreed — so a bare agreed amount somebody typed
   * into the ledger is never billed, and an agreement already invoiced or
   * released is not billed again.
   */
  const backed = await invoiceableAgreements({ projectId: input.projectId, opportunityId: opportunity.id });
  if (backed.length === 0) {
    // A repeat of a request already drafted is that draft, not a refusal:
    // retrying after a lost response must find what the first call made.
    const existing = (await listInvoices({ projectId: input.projectId, opportunityId: opportunity.id })).filter(
      (one) =>
        one.state !== 'VOID' &&
        one.state !== 'FAILED' &&
        (!input.pipelineEntryId || one.pipelineEntryId === input.pipelineEntryId),
    );
    if (existing.length === 1) {
      return { ok: true, value: existing[0]!, message: 'An invoice for that agreed amount already exists.' };
    }
    return refuse(
      'No agreement on this opportunity is waiting to be invoiced. Record the agreement — the amount, ' +
        'what is delivered, what counts as acceptance and the evidence — first; Brain does not choose ' +
        'what to bill, and an agreement already invoiced is not billed twice.',
    );
  }
  let entry = backed[0]!.entry;
  if (input.pipelineEntryId) {
    const named = backed.find((one) => one.entry.id === input.pipelineEntryId);
    if (!named) return refuse('That agreed amount is not a live agreement on this opportunity waiting to be invoiced.');
    entry = named.entry;
  } else if (backed.length > 1) {
    return refuse(
      `${backed.length} agreements on this opportunity are waiting to be invoiced (${backed
        .map((one) => one.entry.id)
        .join(', ')}). Name the one to invoice; choosing for you would be a guess.`,
    );
  }
  if (entry.currency !== mode.currency) {
    return refuse(`The agreed amount is in ${entry.currency} and this sprint keeps its money in ${mode.currency}.`);
  }
  /*
   * Never more than is still owed. The amount is the agreement's own, unless
   * money already reached the ledger for this deal (a payment made another
   * way, a partial payment against an earlier invoice), in which case it is
   * what remains: agreed, less the larger of what is billed and what was paid
   * net of refunds (`position.ts`). Derived arithmetic, never a figure chosen
   * — and refused outright when nothing remains to bill.
   */

  const customerName = input.customerName.trim();
  const customerEmail = input.customerEmail.trim();
  if (!customerName) return refuse('An invoice names the customer it bills.');
  if (!ADDRESS.test(customerEmail)) return refuse('An invoice is sent to one customer email address.');
  if (!(TAX_TREATMENTS as readonly string[]).includes(input.taxTreatment)) {
    return refuse(
      `The tax treatment is one of ${TAX_TREATMENTS.join(', ')}. An invoice that must charge tax ` +
        'is issued outside Brain, because Brain does not compute tax.',
    );
  }
  const due = dueDateSeconds(input.dueDate);
  if (due === null) return refuse('The due date is a calendar date, YYYY-MM-DD.');
  if (due * 1000 <= (input.now ?? new Date()).getTime()) return refuse('The due date has already passed.');

  /*
   * The amount is read and the draft written under the project's cash lock, so
   * two requests for two agreements cannot both read the same remainder and
   * each bill it.
   */
  const drafted = await serializeCash(input.projectId, mode.currency, async (): Promise<Outcome<{ invoice: CashInvoice; created: boolean }>> => {
  const position = await dealPosition({ opportunity, currency: mode.currency });
  if (position.paymentState === 'PAYMENT_PENDING') {
    return refuse(
      'A payment or refund for this piece is still unresolved. ' +
        'Reconcile the receipt or external effect before requesting an invoice.',
    );
  }
  const amountCents = Math.min(entry.amountCents, position.pnl.invoiceableCents);
  if (amountCents <= 0) {
    return refuse(
      'Everything agreed on this piece is already billed or paid, so there is nothing left to invoice. ' +
        'Brain never bills money it has already been paid.',
    );
  }
  const made = await draftInvoice({
    projectId: input.projectId,
    opportunityId: opportunity.id,
    pipelineEntryId: entry.id,
    amountCents,
    currency: entry.currency,
    customerName,
    customerEmail,
    taxTreatment: input.taxTreatment,
    dueDate: input.dueDate,
    description: (opportunity.offerScope ?? opportunity.title).slice(0, 500),
    requestedBy: input.actorRef,
  });
  return { ok: true, value: made, message: '' };
  });
  if (!drafted.ok) return drafted;
  const { invoice, created } = drafted.value;
  const amountCents = invoice.amountCents;
  if (created) {
    await recordCashEvent({
      projectId: input.projectId,
      opportunityId: opportunity.id,
      kind: 'CASH_INVOICE_REQUESTED',
      actorRef: input.actorRef,
      summary: `An invoice for ${amountCents} cents ${entry.currency} was requested.`,
      detail: { invoiceId: invoice.id, pipelineEntryId: entry.id },
    });
  }
  return {
    ok: true,
    value: invoice,
    message: created
      ? 'Recorded. Brain issues it under your commercial authority once an invoicing provider is connected.'
      : 'An invoice for that agreed amount already exists.',
  };
}

export interface InvoicingPass {
  issued: string[];
  uncertain: string[];
  failed: string[];
  withheld: { invoiceId: string; because: string }[];
  paid: string[];
  settled: string[];
  voided: string[];
}

/** Record why a draft is waiting, without a write when nothing changed. */
async function holdWithReason(invoice: CashInvoice, because: string, pass: InvoicingPass): Promise<void> {
  pass.withheld.push({ invoiceId: invoice.id, because });
  if (invoice.stateReason !== because) {
    await moveInvoice({ id: invoice.id, from: invoice.state, to: invoice.state, patch: { stateReason: because } });
  }
}

/** The same need a release raises for an invoice it found already sent. */
async function askToVoidReleased(invoice: CashInvoice, providerInvoiceId: string | null): Promise<void> {
  await raiseNeed({
    projectId: invoice.projectId,
    opportunityId: invoice.opportunityId,
    actorRef: BRAIN,
    blockedAction: `Void invoice ${invoice.id} at the provider`,
    whyItMatters:
      'Its agreement was released while the invoice was being sent, and the provider may hold an invoice ' +
      'the buyer can pay. Brain does not unsend it on its own.',
    recommendedPath: 'Void the invoice at the invoicing provider; Brain reads the voided state back.',
    setupEffort: 'A minute.',
    nextStep: `Void ${providerInvoiceId ?? `the invoice with metadata brain_invoice=${invoice.id}`} at the provider.`,
    completionCondition: 'The provider reads the invoice as void.',
    blocksState: null,
    requestKey: `void-released:${invoice.id}`,
  });
}

async function settleIssue(
  invoice: CashInvoice,
  outcome: ExternalOutcome,
  pass: InvoicingPass,
  firstSend = invoice.state !== 'UNCERTAIN',
): Promise<void> {
  // The row as it is now, not as this send found it: a concurrent pass may
  // have moved it, and a move guarded on a stale state matches nothing. An
  // outcome only ever moves a row *forward* from a state that was waiting on
  // it (DRAFTED or UNCERTAIN); a row a newer answer already moved on — issued,
  // paid, settled, failed — keeps that answer, and VOID has its own branch.
  invoice = (await getInvoice(invoice.id)) ?? invoice;
  const waiting = invoice.state === 'DRAFTED' || invoice.state === 'UNCERTAIN';
  if (outcome.status === 'UNCERTAIN') {
    let moved =
      invoice.state === 'UNCERTAIN' ||
      (invoice.state === 'DRAFTED' && await moveInvoice({
        id: invoice.id,
        from: 'DRAFTED',
        to: 'UNCERTAIN',
        patch: { stateReason: outcome.reason, provider: adapterStatus(ISSUE_INVOICE_NAMESPACE).adapter },
      }));
    if (!moved && (await getInvoice(invoice.id))?.state === 'VOID') {
      // Released mid-send: an unknown outcome is still unknown, not void.
      moved = await moveInvoice({
        id: invoice.id,
        from: 'VOID',
        to: 'UNCERTAIN',
        patch: { stateReason: outcome.reason, provider: adapterStatus(ISSUE_INVOICE_NAMESPACE).adapter },
      });
      if (moved) await askToVoidReleased(invoice, null);
    }
    if (moved && (firstSend || !(await needForKey(invoice.projectId, `invoice-uncertain:${invoice.id}`)))) {
      await raiseNeed({
        projectId: invoice.projectId,
        opportunityId: invoice.opportunityId,
        actorRef: BRAIN,
        blockedAction: `Confirm whether invoice ${invoice.id} reached the provider`,
        whyItMatters:
          'The request to issue this invoice left and its outcome is unknown. Brain asks the ' +
          'provider on every pass under the same identity and never sends it again; until the ' +
          `provider answers, nothing says the customer was billed. ${outcome.reason}`,
        recommendedPath: 'Wait for the provider to confirm it, or look the invoice up in the provider directly.',
        setupEffort: 'A few minutes of checking.',
        nextStep: `Search the provider for metadata brain_invoice=${invoice.id}.`,
        completionCondition: 'The invoice reads ISSUED, or a person records that it was never created.',
        blocksState: null,
        requestKey: `invoice-uncertain:${invoice.id}`,
      });
    }
    pass.uncertain.push(invoice.id);
    return;
  }
  if (outcome.status === 'FAILED' && outcome.operation.state !== 'FAILED') {
    // A refusal the provider documents as "nothing was processed" — a rate
    // limit, or a key not configured — leaves the operation open for another
    // attempt. Nothing was billed, so a row claimed for the send goes back to
    // DRAFTED: the next attempt meets the authority, coverage and charge
    // checks again rather than being sent past them from UNCERTAIN.
    let current = invoice;
    if (invoice.state === 'UNCERTAIN') {
      await moveInvoice({ id: invoice.id, from: 'UNCERTAIN', to: 'DRAFTED', patch: {} });
      current = (await getInvoice(invoice.id)) ?? invoice;
    }
    await holdWithReason(
      current,
      outcome.withheld
        ? `${outcome.withheld} Brain tries again on a later pass.`
        : `The provider did not process this yet (${outcome.operation.failureCategory ?? 'refused'}); Brain tries again on a later pass.`,
      pass,
    );
    return;
  }
  if (outcome.status === 'FAILED') {
    const category = outcome.operation.failureCategory ?? 'PROVIDER_REJECTED';
    if (!waiting) return;
    await moveInvoice({
      id: invoice.id,
      from: invoice.state,
      to: 'FAILED',
      patch: { stateReason: `The provider refused this invoice (${category}). Nothing was billed.` },
    });
    pass.failed.push(invoice.id);
    return;
  }

  const providerInvoiceId =
    outcome.status === 'REPLAYED' ? (outcome.operation.resultRef ?? null) : outcome.receiptRef;
  if (!providerInvoiceId) {
    await holdWithReason(invoice, 'The provider confirmed the invoice and Brain holds no id for it.', pass);
    return;
  }
  const reader = usablePaymentReader();
  const reading = reader ? await reader.read(providerInvoiceId).catch(() => null) : null;
  const read = reading && reading.kind === 'READ' ? reading : null;
  const patch = {
    provider: reader?.provider ?? adapterStatus(ISSUE_INVOICE_NAMESPACE).adapter,
    providerInvoiceId,
    providerStatus: read?.status ?? null,
    providerNumber: read?.number ?? null,
    hostedUrl: read?.hostedUrl ?? null,
    issuedAt: new Date().toISOString(),
    stateReason: null as string | null,
  };
  // A row voided under the send is handled below, with its need; never moved straight to ISSUED.
  // Already issued, paid or settled by a newer answer: nothing to move, and
  // a stale confirmation must not blank what the payment pass has read since.
  if (invoice.state === 'ISSUED' || invoice.state === 'PAID' || invoice.state === 'SETTLED') return;
  let moved = waiting && (await moveInvoice({ id: invoice.id, from: invoice.state, to: 'ISSUED', patch }));
  if (!moved) {
    /*
     * Released while the send was in flight: the agreement's release voided a
     * draft this pass had already sent. The provider holds an invoice the buyer
     * can pay, so the row says so — ISSUED, with the provider's id — and a
     * person is asked to void it there. Leaving it VOID would hide a live bill
     * and the payment the provider may later read for it.
     */
    if ((await getInvoice(invoice.id))?.state === 'VOID') {
      moved = await moveInvoice({
        id: invoice.id,
        from: 'VOID',
        to: 'ISSUED',
        patch: { ...patch, stateReason: 'Issued at the provider after its agreement was released.' },
      });
      if (moved) await askToVoidReleased(invoice, providerInvoiceId);
    }
    if (!moved) return;
  }

  const authority = await checkCommercialAuthority({
    projectId: invoice.projectId,
    action: INVOICE_ACTION,
    ...actionContext({ principal: BRAIN, amountCents: invoice.amountCents }),
  });
  if (authority.authority) {
    await recordAction({
      projectId: invoice.projectId,
      opportunityId: invoice.opportunityId,
      authorityId: authority.authority.id,
      action: INVOICE_ACTION,
      performedBy: 'BRAIN',
      reference: providerInvoiceId,
      detail: `Issued invoice ${invoice.id} for ${invoice.amountCents} cents ${invoice.currency}, due ${invoice.dueDate}.`,
      confirmedBy: BRAIN,
      requestKey: `invoice:${invoice.id}`,
    });
  }
  pass.issued.push(invoice.id);
}

/**
 * Issue (or ask about) one invoice: the one function both the tick's pass and a
 * person's "have Brain do it" call, so the two send under the identical key
 * (`issueInvoiceKey(invoice.id)`) and a press racing a tick is one operation,
 * never two invoices.
 */
/** An old draft can outlive the evidence threshold that made it billable.
 * Hold it, rather than voiding or rewriting commitments already recorded.
 * UNCERTAIN/issued invoices still reconcile actual provider effects. */
async function invoiceEvidenceHold(invoice: CashInvoice): Promise<string | null> {
  const [agreements, observations] = await Promise.all([agreementsFor(invoice.opportunityId), observationsFor(invoice.opportunityId)]);
  for (const agreement of agreements) {
    if (agreement.state !== 'AGREED' || agreement.projectId !== invoice.projectId) continue;
    if ((await moneyEntryByKey(invoice.projectId, agreementLedgerKey(agreement.id)))?.id !== invoice.pipelineEntryId) continue;
    return agreementActionHold(agreement, observations);
  }
  return null; // existing live-agreement coverage gate handles absent backing
}

export async function issueOne(invoice: CashInvoice, pass: InvoicingPass): Promise<void> {
  const projectId = invoice.projectId;
  if (invoice.state === 'DRAFTED') {
    const held = await invoiceEvidenceHold(invoice);
    if (held) {
      await holdWithReason(invoice, held + ' Reconcile the agreement before sending a new invoice.', pass);
      return;
    }
    const decision = await checkCommercialAuthority({
      projectId,
      action: INVOICE_ACTION,
      ...actionContext({ principal: BRAIN, amountCents: invoice.amountCents }),
    });
    if (!decision.ok) {
      await holdWithReason(invoice, `Not authorized to ${INVOICE_ACTION}: ${decision.reason}.`, pass);
      return;
    }
    const reading = await readCapability('ISSUE_AN_INVOICE');
    if (reading.state !== 'PRESENT') {
      await holdWithReason(
        invoice,
        `Issuing needs ISSUE_AN_INVOICE, which reads ${reading.state}: ${adapterStatus(ISSUE_INVOICE_NAMESPACE).reason}`,
        pass,
      );
      return;
    }
    /*
     * The amount was what was owed when it was drafted. Money that arrived
     * another way since then makes part of it money the buyer already paid,
     * so it is checked again immediately before the send, under the cash lock,
     * and a draft the ledger has overtaken is voided rather than billed.
     */
    /*
     * Claimed, not merely checked. The coverage check, the check that Brain's
     * own charge is not in flight, and the move off DRAFTED are one decision
     * under the cash lock, so nothing can void this draft between the check
     * and the send: a payment recorded mid-send finds it UNCERTAIN — "may be
     * at the provider", which is exactly true while the request is out — and
     * asks a person to void it there rather than voiding a row whose invoice
     * the buyer may be about to receive. The same holds for a release, and a
     * remainder cannot be drafted beside it, because UNCERTAIN is live.
     */
    const claim = await serializeCash(projectId, invoice.currency, async () => {
      const held = await invoiceEvidenceHold(invoice);
      if (held) return { voided: [] as string[], claimed: false, pending: false, evidenceHold: held };
      const voided = await voidUncoveredDrafts({
        projectId,
        opportunityId: invoice.opportunityId,
        currency: invoice.currency,
        because: 'Paid another way before it was sent; voided rather than billed twice.',
      });
      if ((await getInvoice(invoice.id))?.state !== 'DRAFTED') return { voided, claimed: false, pending: false };
      /*
       * The agreement this draft bills must still be live. A release voids a
       * DRAFTED row itself, but leaves one that was mid-send (UNCERTAIN) for a
       * person; if that send turns out never to have reached the provider the
       * row comes back to DRAFTED, and coverage alone would not stop it — on a
       * piece with a second agreement the money still looks owed.
       */
      const live = (await agreementsFor(invoice.opportunityId)).filter((one) => one.state === 'AGREED');
      let backed = false;
      for (const agreement of live) {
        if ((await moneyEntryByKey(projectId, agreementLedgerKey(agreement.id)))?.id === invoice.pipelineEntryId) {
          backed = true;
          break;
        }
      }
      if (!backed) {
        if (
          await moveInvoice({
            id: invoice.id,
            from: 'DRAFTED',
            to: 'VOID',
            patch: { stateReason: 'Its agreement is no longer live, so it was voided rather than sent.' },
          })
        ) {
          voided.push(invoice.id);
        }
        return { voided, claimed: false, pending: false };
      }
      const opportunity = await getOpportunity(invoice.opportunityId);
      if (opportunity && (await dealPosition({ opportunity, currency: invoice.currency })).paymentState === 'PAYMENT_PENDING') {
        return { voided, claimed: false, pending: true };
      }
      const claimed = await moveInvoice({
        id: invoice.id,
        from: 'DRAFTED',
        to: 'UNCERTAIN',
        patch: { stateReason: SENDING_REASON },
      });
      return { voided, claimed, pending: false };
    });
    if ('evidenceHold' in claim && claim.evidenceHold) {
      await holdWithReason(invoice, claim.evidenceHold + ' Reconcile the agreement before sending a new invoice.', pass);
      return;
    }
    if (claim.voided.length > 0) pass.voided.push(...claim.voided);
    if (claim.pending) {
      await holdWithReason(
        invoice,
        'A payment or refund for this piece is still unresolved; reconcile it before sending or voiding the invoice.',
        pass,
      );
      return;
    }
    if (!claim.claimed) return;
    await sendClaimed({ ...invoice, state: 'UNCERTAIN', stateReason: SENDING_REASON }, pass, true);
    return;
  } else if (invoice.state === 'UNCERTAIN') {
    /*
     * A claim a crash abandoned before the effect was reserved never reached
     * the provider — no reservation, no attempt, nothing sent — so it goes
     * back to DRAFTED and meets every check again on the next pass, rather
     * than being sent from here past them. Only a claim old enough that its
     * own send cannot still be about to reserve: the window between the claim
     * and the reservation is one process's next statement.
     */
    /*
     * Re-entering the engine from here may only *ask* (an UNCERTAIN or settled
     * operation is reconciled or replayed). An operation still RESERVED is
     * either a send in flight, or one the provider refused unprocessed — the
     * engine leaves that open and would send again on re-entry, past every
     * check. So: never reserved, or refused unprocessed, goes back to DRAFTED
     * (the first only once its own send can no longer be about to reserve);
     * in flight is left alone until a crash is old enough for the engine's
     * own recovery to ask the provider rather than send.
     */
    const operation = await issueInvoiceOperation(projectId, invoice.id);
    // Young means its claimer may still be inside the send: only the owner of
    // a send decides about it then (`settleIssue`), never a second pass.
    const old = Date.now() - Date.parse(invoice.updatedAt) > ABANDONED_CLAIM_MS;
    // Nothing reached the provider: never reserved, or reserved and every
    // attempt either never left INTENT (opened, never sent) or was sent and
    // refused unprocessed (ended FAILED while the operation stayed open). The
    // engine would *send* on re-entry here, so the row goes back to DRAFTED
    // and meets every check first, guarded on the very row this pass read so
    // a claim made since cannot be undone by it. An attempt that ended any
    // other way — confirmed, uncertain, abandoned — may be at the provider,
    // and is only ever asked about.
    const nothingReachedProvider =
      operation === null ||
      (operation.state === 'RESERVED' &&
        (await listAttempts(operation.id)).every(
          (attempt) => attempt.phase === 'INTENT' || (attempt.endedAt !== null && attempt.outcome === 'FAILED'),
        ));
    if (nothingReachedProvider) {
      if (old) {
        await moveInvoice({
          id: invoice.id,
          from: 'UNCERTAIN',
          to: 'DRAFTED',
          patch: { stateReason: null },
          updatedAt: invoice.updatedAt,
        });
      }
      return;
    }
    // A send interrupted mid-attempt is re-entered only once it is old, when
    // the engine's own recovery asks the provider rather than sending.
    if (operation!.state === 'RESERVED' && !old) return;
    // An UNCERTAIN invoice is only ever *asked about*, and asking needs the
    // provider too. Without one it stays exactly as unknown as it was.
    if ((await readCapability('ISSUE_AN_INVOICE')).state !== 'PRESENT') return;
  } else {
    return;
  }
  await sendClaimed(invoice, pass, false);
}

/** Read as "being sent" until the provider answers; never shown as a settled state. */
const SENDING_REASON = 'Being sent to the provider; Brain records what the provider answers.';
/** Older than any send's gap between claiming its row and reserving its effect. */
const ABANDONED_CLAIM_MS = 10 * 60 * 1000;

async function sendClaimed(invoice: CashInvoice, pass: InvoicingPass, firstSend: boolean): Promise<void> {
  const projectId = invoice.projectId;
  let outcome: ExternalOutcome;
  try {
    // An UNCERTAIN invoice re-enters under the identical key, which the
    // engine answers by reconciling — asking is not sending.
    outcome = await sendIssueInvoice({
      projectId,
      invoiceId: invoice.id,
      amountCents: invoice.amountCents,
      currency: invoice.currency,
      customerEmail: invoice.customerEmail,
      customerName: invoice.customerName,
      taxTreatment: invoice.taxTreatment,
      dueDate: invoice.dueDate,
      description: invoice.description,
    });
  } catch (error) {
    // Never reserved: nothing could have reached the provider, so the row goes
    // back to DRAFTED and meets every check again before any later send.
    if (!(await issueInvoiceReserved(projectId, invoice.id))) {
      await moveInvoice({ id: invoice.id, from: 'UNCERTAIN', to: 'DRAFTED', patch: { stateReason: null } });
    }
    await holdWithReason(
      (await getInvoice(invoice.id)) ?? invoice,
      `Issuing could not be attempted: ${error instanceof Error ? error.name : 'error'}.`,
      pass,
    );
    return;
  }
  await settleIssue(invoice, outcome, pass, firstSend);
}

async function issuePass(projectId: string, pass: InvoicingPass): Promise<void> {
  for (const invoice of await listInvoices({ projectId, states: ['DRAFTED', 'UNCERTAIN'] })) {
    await issueOne(invoice, pass);
  }
}

export function emptyInvoicingPass(): InvoicingPass {
  return { issued: [], uncertain: [], failed: [], withheld: [], paid: [], settled: [], voided: [] };
}

/**
 * Adopt an already recorded provider payment without counting it twice.
 * The same cash lock protects the exact current invoice, scoped receipt,
 * global naming check and marker. A reference collision is not payment proof
 * when the amount, currency, clocks or invoice scope disagree.
 */
async function adoptInvoicePayment(input: {
  projectId: string; invoice: CashInvoice; entryId: string | null;
  reference: string; currency: string; amountCents: number; paidAt: string | null;
  providerStatus: string;
}): Promise<CashMoneyEntry | null> {
  if (input.currency !== input.invoice.currency || !Number.isSafeInteger(input.amountCents) ||
      input.amountCents !== input.invoice.amountCents || !input.reference.trim()) return null;
  const mode = await getCashMode(input.projectId);
  if (!mode || mode.currency !== input.invoice.currency) return null;
  return serializeCash(input.projectId, input.invoice.currency, async () => {
    const fresh = await getInvoice(input.invoice.id);
    if (!fresh || fresh.projectId !== input.projectId ||
        fresh.opportunityId !== input.invoice.opportunityId ||
        fresh.currency !== input.currency || fresh.amountCents !== input.amountCents ||
        fresh.providerInvoiceId !== input.invoice.providerInvoiceId ||
        (fresh.state !== 'ISSUED' && fresh.state !== 'PAID')) return null;
    const entry = input.entryId ? await getMoneyEntry(input.entryId)
      : await customerPaymentByReference(input.projectId, input.reference);
    const cutoff = new Date().toISOString();
    if (!entry || !invoicePaymentAdmitted(entry, fresh, cutoff) ||
        await paymentNamedByAnotherInvoice(entry.id, fresh.id)) return null;
    // A simultaneous legitimate named attribution stands; don't relabel it
    // by the provider reference or make a second marker.
    if (fresh.state === 'PAID') return fresh.paymentEntryId === entry.id ? entry : null;
    if (fresh.paymentEntryId || entry.verifiedReference?.trim() !== input.reference.trim()) return null;
    if (entry.idempotencyKey?.startsWith('invoice-payment:') &&
        entry.idempotencyKey !== `invoice-payment:${fresh.id}`) return null;
    if (input.paidAt !== null &&
        (canonicalMoneyOccurrence(input.paidAt) !== canonicalMoneyOccurrence(entry.occurredAt))) return null;
    const moved = await moveInvoice({ id: fresh.id, from: 'ISSUED', to: 'PAID',
      patch: { providerStatus: input.providerStatus, paymentEntryId: entry.id,
        paidAt: entry.occurredAt, stateReason: null } });
    return moved ? entry : null;
  });
}

async function paymentPass(projectId: string, pass: InvoicingPass, now: Date): Promise<void> {
  const reader = usablePaymentReader();
  if (!reader) return;
  for (const invoice of await listInvoices({ projectId, states: ['ISSUED', 'PAID'] })) {
    if (!invoice.providerInvoiceId || invoice.provider !== reader.provider) continue;
    if (invoice.lastReadAt && now.getTime() - Date.parse(invoice.lastReadAt) < PAYMENT_READ_INTERVAL_MS) continue;

    const reading = await reader.read(invoice.providerInvoiceId).catch(() => null);
    if (!reading || reading.kind !== 'READ') continue; // unreadable is not evidence either way
    const readAt = now.toISOString();

    if (invoice.state === 'ISSUED' && (reading.status === 'void' || reading.status === 'uncollectible')) {
      if (await moveInvoice({ id: invoice.id, from: 'ISSUED', to: 'VOID', patch: { providerStatus: reading.status, lastReadAt: readAt, stateReason: `The provider marked it ${reading.status}.` } })) {
        pass.voided.push(invoice.id);
      }
      continue;
    }

    let current = invoice;
    if (current.state === 'ISSUED') {
      if (reading.status !== 'paid' || reading.amountPaidCents <= 0) {
        await moveInvoice({ id: current.id, from: 'ISSUED', to: 'ISSUED', patch: { providerStatus: reading.status, hostedUrl: reading.hostedUrl ?? current.hostedUrl, lastReadAt: readAt } });
        continue;
      }
      const payment = await recordMoneyEvent({
        projectId,
        opportunityId: current.opportunityId,
        kind: 'CUSTOMER_PAYMENT',
        amountCents: reading.amountPaidCents,
        currency: reading.currency,
        verifiedReference: reading.chargeId ?? current.providerInvoiceId,
        occurredAt: reading.paidAt ?? readAt,
        note: `Paid invoice ${current.providerNumber ?? current.providerInvoiceId}.`,
        idempotencyKey: `invoice-payment:${current.id}`,
        actorRef: BRAIN,
        paidInvoiceId: current.id,
      });
      /*
       * The same provider reference already on this piece's ledger is this
       * payment, recorded once already (a person, or an earlier read whose
       * invoice move did not land). Adopt it rather than hold the invoice
       * ISSUED for ever: one reference is one payment (§30), and the
       * settlement and the fee still have to be read.
       */
      const entry = await adoptInvoicePayment({
        projectId, invoice: current, entryId: payment.ok ? payment.value.id : null,
        reference: reading.chargeId ?? current.providerInvoiceId ?? '',
        currency: reading.currency, amountCents: reading.amountPaidCents,
        paidAt: reading.paidAt, providerStatus: reading.status,
      });
      if (!entry) {
        // A competing pass may already have moved the invoice. Do not
        // manufacture an attribution need against a stale ISSUED snapshot.
        const stillIssued = await getInvoice(current.id);
        if (!stillIssued || stillIssued.state !== 'ISSUED') continue;
        await holdWithReason(
          stillIssued,
          `The provider says this was paid and it could not be recorded: ${payment.ok ? 'the receipt is not admitted for this invoice' : payment.reason}`,
          pass,
        );
        // Held is only honest if somebody is asked: the answer is attributing
        // a hand-recorded payment to this invoice, or the agreement for more.
        await raiseNeed({
          projectId,
          opportunityId: current.opportunityId,
          actorRef: BRAIN,
          blockedAction: `Record invoice ${current.id}'s payment`,
          whyItMatters:
            'The provider says the buyer paid this invoice, and Brain will not record it beside a payment that may be the same money.',
          recommendedPath:
            'If a payment you recorded by hand is this invoice’s, attribute it to the invoice; otherwise record the agreement the extra money is for.',
          setupEffort: 'A minute.',
          nextStep: payment.ok ? 'Reconcile this invoice’s receipt scope, amount and timestamps.' : payment.reason,
          completionCondition: 'The invoice names its payment.',
          blocksState: null,
          requestKey: `invoice-payment-held:${current.id}`,
        });
        await moveInvoice({ id: current.id, from: 'ISSUED', to: 'ISSUED', patch: { lastReadAt: readAt } });
        continue;
      }
      pass.paid.push(current.id);
      current = (await getInvoice(current.id)) ?? current;
    }

    if (current.state === 'PAID') {
      const named = current.paymentEntryId ? await getMoneyEntry(current.paymentEntryId) : null;
      if (!named || !invoicePaymentAdmitted(named, current, new Date().toISOString()) ||
          await paymentNamedByAnotherInvoice(named.id, current.id)) {
        await holdWithReason(current, 'The named payment receipt is not admitted for this invoice; reconcile it before settlement.', pass);
        await moveInvoice({ id: current.id, from: 'PAID', to: 'PAID', patch: { lastReadAt: readAt } });
        continue;
      }
    }

    /*
     * An invoice Brain marked PAID with its *own* charge, that the provider now
     * also reads paid under a different charge, is the buyer paying twice:
     * Brain charged them and they paid the invoice's page too. That second
     * payment is real money that arrived, so it is recorded — not absorbed
     * into the first payment's settlement room, which would hide the refund
     * that is owed — and a person is told to refund one. A payment a *person*
     * attributed to this invoice is their statement that it is this invoice's
     * money, so the provider's reading of it is the same money and settles.
     */
    if (invoice.state === 'PAID' && reading.status === 'paid' && reading.amountPaidCents > 0 && current.paymentEntryId) {
      const named = await getMoneyEntry(current.paymentEntryId);
      const providerRef = reading.chargeId ?? current.providerInvoiceId;
      // Brain's charge is known by its provenance — the receipt of a
      // SUCCEEDED take-payment for this piece — never by who pressed for it.
      // A second payment is a *charge* the provider holds: an invoice marked
      // paid out of band (as the void-paid-elsewhere need allows) reads paid
      // with no charge, and that is the first payment acknowledged, not money.
      const brainCharge =
        reading.chargeId !== null &&
        named !== null &&
        named.idempotencyKey !== `invoice-payment:${current.id}` &&
        named.verifiedReference !== null &&
        named.verifiedReference !== reading.chargeId &&
        (await commercialOperationsFor(projectId, current.opportunityId)).some(
          (one) =>
            one.action === 'ACCEPT_PAYMENT' &&
            one.operation.state === 'SUCCEEDED' &&
            one.operation.resultRef === named.verifiedReference,
        );
      if (brainCharge) {
        // A person may already have recorded that charge by hand; one
        // reference is one payment, so it is not written again.
        const known = await customerPaymentByReference(projectId, reading.chargeId!);
        const second = known && known.opportunityId === current.opportunityId
          ? { ok: true as const, value: known, message: '' }
          : await recordMoneyEvent({
          projectId,
          opportunityId: current.opportunityId,
          kind: 'CUSTOMER_PAYMENT',
          amountCents: reading.amountPaidCents,
          currency: reading.currency,
          verifiedReference: providerRef,
          occurredAt: reading.paidAt ?? readAt,
          note: `The buyer also paid invoice ${current.providerNumber ?? current.providerInvoiceId} after Brain charged them.`,
          idempotencyKey: `invoice-payment:${current.id}`,
          actorRef: BRAIN,
          paidInvoiceId: current.id,
          besideBrainCharge: true,
        });
        if (!second.ok) {
          await holdWithReason(current, `The buyer paid this invoice as well as Brain's charge, and it could not be recorded: ${second.reason}`, pass);
          await moveInvoice({ id: current.id, from: 'PAID', to: 'PAID', patch: { lastReadAt: readAt } });
          continue;
        }
        // A second provider reading is money to preserve, not authority to
        // refund a different, future or already-named receipt. Hold the
        // refund recommendation and settlement until that row is admitted.
        const secondReceipt = second.value;
        if (secondReceipt.id === current.paymentEntryId ||
            reading.currency !== current.currency || reading.amountPaidCents !== current.amountCents ||
            !invoicePaymentAdmitted(secondReceipt, current, new Date().toISOString()) ||
            secondReceipt.verifiedReference?.trim() !== providerRef?.trim() ||
            (reading.paidAt !== null && canonicalMoneyOccurrence(reading.paidAt) !== canonicalMoneyOccurrence(secondReceipt.occurredAt)) ||
            (secondReceipt.idempotencyKey?.startsWith('invoice-payment:') &&
              secondReceipt.idempotencyKey !== `invoice-payment:${current.id}`) ||
            await paymentNamedByAnotherInvoice(secondReceipt.id, current.id)) {
          await holdWithReason(current, 'The second provider payment receipt is not admitted for this invoice; reconcile before refund or settlement.', pass);
          await moveInvoice({ id: current.id, from: 'PAID', to: 'PAID', patch: { lastReadAt: readAt } });
          continue;
        }
        // Asked once, when the second payment is first recorded: a need a
        // person closed is not reopened by the next read of the same money.
        if (!(await needForKey(projectId, `invoice-paid-twice:${current.id}`))) await raiseNeed({
          projectId,
          opportunityId: current.opportunityId,
          actorRef: BRAIN,
          blockedAction: `Refund the second payment of invoice ${current.id}`,
          whyItMatters:
            'Brain charged the buyer and the buyer also paid this invoice on the provider’s page: they paid ' +
            'the same amount twice. Both payments are on the record, so a refund of one is bounded correctly.',
          recommendedPath: 'Refund one of the two payments through the deal’s obligation.',
          setupEffort: 'A few minutes.',
          nextStep: `Refund ${providerRef ?? 'the invoice payment'} or ${named?.verifiedReference ?? 'Brain’s charge'}.`,
          completionCondition: 'One of the two payments is refunded.',
          blocksState: null,
          requestKey: `invoice-paid-twice:${current.id}`,
        });
      }
    }

    // PAID: settled only when the provider says the funds are usable.
    const balance = reading.balance;
    if (!balance || balance.status !== 'available') {
      const reason = !balance
        ? 'Paid, and the provider holds no balance transaction for it — a payment outside the provider is settled by recording it.'
        : `Paid; the provider says the funds are ${balance.status}${balance.availableOn ? ` until ${balance.availableOn}` : ''}.`;
      await moveInvoice({ id: current.id, from: 'PAID', to: 'PAID', patch: { lastReadAt: readAt, stateReason: reason } });
      continue;
    }
    // A provider balance transaction may not credit a different amount or
    // currency, or create cash before its fee is arithmetically valid.
    if (balance.currency !== current.currency || balance.amountCents !== current.amountCents ||
        !Number.isSafeInteger(balance.amountCents) || balance.amountCents <= 0 ||
        !Number.isSafeInteger(balance.feeCents) || balance.feeCents < 0 || balance.feeCents > balance.amountCents) {
      await holdWithReason(current, 'The provider balance amount, currency or fee disagrees with the admitted invoice receipt; reconcile before settlement.', pass);
      await moveInvoice({ id: current.id, from: 'PAID', to: 'PAID', patch: { lastReadAt: readAt } });
      continue;
    }
    const settlement = await recordMoneyEvent({
      projectId,
      opportunityId: current.opportunityId,
      kind: 'SETTLEMENT',
      amountCents: balance.amountCents,
      currency: balance.currency,
      verifiedReference: balance.id,
      fundsAvailableAt: balance.availableOn,
      occurredAt: balance.availableOn ?? readAt,
      note: `Funds from invoice ${current.providerNumber ?? current.providerInvoiceId} became available.`,
      idempotencyKey: `invoice-settlement:${current.id}`,
      actorRef: BRAIN,
    });
    if (!settlement.ok) {
      await holdWithReason(current, `The provider says these funds are available and they could not be recorded: ${settlement.reason}`, pass);
      await moveInvoice({ id: current.id, from: 'PAID', to: 'PAID', patch: { lastReadAt: readAt } });
      continue;
    }
    if (balance.feeCents > 0) {
      const fee = await recordMoneyEvent({
        projectId,
        opportunityId: current.opportunityId,
        kind: 'COST',
        amountCents: balance.feeCents,
        currency: balance.currency,
        verifiedReference: balance.id,
        occurredAt: balance.availableOn ?? readAt,
        note: `The provider's fee on invoice ${current.providerNumber ?? current.providerInvoiceId}.`,
        idempotencyKey: `invoice-fee:${current.id}`,
        actorRef: BRAIN,
      });
      if (!fee.ok) {
        // The settlement stands — it is the provider's answer — and the
        // invoice stays PAID so the next pass records the fee rather than
        // leaving available funds overstated by it.
        await holdWithReason(current, `The provider's fee could not be recorded: ${fee.reason}`, pass);
        continue;
      }
    }
    if (await moveInvoice({ id: current.id, from: 'PAID', to: 'SETTLED', patch: { settlementEntryId: settlement.value.id, settledAt: balance.availableOn ?? readAt, lastReadAt: readAt, stateReason: null } })) {
      pass.settled.push(current.id);
    }
  }
}

/** One project's invoicing step, for the tick. */
export async function runInvoicing(projectId: string, now: Date = new Date()): Promise<InvoicingPass> {
  const pass: InvoicingPass = { issued: [], uncertain: [], failed: [], withheld: [], paid: [], settled: [], voided: [] };
  if (!(await getCashMode(projectId))) return pass;
  await issuePass(projectId, pass);
  await paymentPass(projectId, pass, now);
  return pass;
}

