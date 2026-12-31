/**
 * The producer, and every transition an opportunity has.
 *
 * This is the module Appendix C calls "the new cash producer", and the cash
 * mode's lifecycle is checked here — at the one place a new piece of work comes
 * into existence — rather than being inferred from a flag somewhere downstream.
 *
 * Three rules run through all of it.
 *
 * **Discovery is gated; everything else is not.** Creating an opportunity needs
 * an ACTIVE mode. Filling in a card, executing, delivering, collecting,
 * recording money, raising a need and settling one work in every state,
 * including archived, because a customer's obligation does not end when a
 * sprint does.
 *
 * **Money needs a person's grant, and reading never does.** Every state that
 * costs something — executing, committing, accepting a payment — is checked
 * against `checkCommercialAuthority`, which is a row a person wrote. Nothing
 * here can widen it and nothing here creates one.
 *
 * **An unknown is never a yes.** `EXECUTING` is refused while the card has a
 * load-bearing blank, because starting a transaction whose payer or delivery
 * path nobody has established is how a sprint spends its allowance learning
 * what an evidence card would have said for nothing.
 */
import { executionPolicyForProject } from '../goals/policy.ts';
import {
  createOpportunity,
  getOpportunity,
  listNeeds,
  listOpportunities,
  markExhausted,
  RECONSIDERABLE_FROM,
  RECONSIDERED_TO,
  reconsiderOpportunity,
  transitionOpportunity,
  updateOpportunity,
} from '../../repos/cashPortfolio.ts';
import {
  changeConsumed,
  consumeChange,
  getReopenCondition,
  recordReopenCondition,
  reopenConditionsFor,
} from '../../repos/cashReconsideration.ts';
import { readCapabilities } from './capabilities.ts';
import {
  commit as commitCents,
  getCommitment,
  liveAuthority,
  settleCommitment,
} from '../../repos/cashAuthority.ts';
import { actionsFor, countActions, recordAction } from '../../repos/cashActions.ts';
import { cardFact, cardFactsFor, mayReplace, recordCardFact } from '../../repos/cashCardFacts.ts';
import { getDb } from '../../db/database.ts';
import { serializeCash } from '../../repos/cashLock.ts';
import { canonicalMoneyOccurrence, commitmentReleaseRoom, getMoneyEntry, invoicePaymentAdmitted, moneyEntryByKey, recordMoney, refundAdmissionTotals, settlementAdmissionRoom, totalsByKind, unattributedPersonPayments } from '../../repos/cashLedger.ts';
import { agreementsFor, getAgreement } from '../../repos/cashJourney.ts';
import { fulfillmentsForOpportunity, getFulfillment, unresolvedRefundCents } from '../../repos/cashFulfillment.ts';
import { getInvoice, listInvoices, moveInvoice } from '../../repos/cashInvoices.ts';
import { raiseNeed } from './needs.ts';
import { collectable, dealPosition, owedBackReading, owedBackUnclaimedCents } from './journey/position.ts';
import { getCashMode, recordCashEvent } from '../../repos/cashMode.ts';
import { getOperation } from '../../repos/idempotency.ts';
import { COMMERCIAL_EFFECTS, PAYMENT_LINK_NAMESPACE } from './effects.ts';
import {
  COMMERCIAL_ACTIONS,
  actionContext,
  checkCommercialAuthority,
  emergencyStopOn,
  isCommercialAction,
} from './authority.ts';
import { evidenceCard } from './card.ts';
import { cashEngineCard, engineCardReadiness, ENGINE_FIELDS } from './engineCard.ts';
import { cashTier } from './tier.ts';
import type { OpeningReadiness } from '../../domain/openingReadiness.ts';
import { discoveryAllowed } from './lifecycle.ts';
import { cashPosition, checkMoneyEntry } from './money.ts';
import { goalSpendingRefusal, goalCommitmentRefusal } from '../goals/spending.ts';
import { publishedPlanSpendHold, spendPublicationIdentity } from '../planning/contactAdmission.ts';
import { toJson } from '../../repos/util.ts';
import { createHash } from 'node:crypto';
import {
  blockerArgumentOf,
  blockerKindOf,
  formatBlockerKey,
  parseBlockerKey,
} from '../../domain/types.ts';
import type {
  BlockerKey,
  CashOpportunityState,
  CashReopenCondition,
  ReopenRecordedFrom,
  CashActionPerformer,
  CashCommitment,
  CashMechanism,
  CashMoneyEntry,
  CashMoneyKind,
  CashOpportunity,
} from '../../domain/types.ts';
import { CASH_MECHANISMS } from '../../domain/types.ts';

export type Refusal = { ok: false; reason: string };
export type Accepted<T> = { ok: true; value: T; message: string };
export type Outcome<T> = Accepted<T> | Refusal;

export function refuse(reason: string): Refusal {
  return { ok: false, reason };
}

export function isMechanism(value: unknown): value is CashMechanism {
  return typeof value === 'string' && (CASH_MECHANISMS as readonly string[]).includes(value);
}

/**
 * Bring a new piece into the portfolio.
 *
 * The one call the sprint's lifecycle gates. Everything about the opening —
 * which industry, which model, whether it could ever recur — is deliberately
 * unconstrained: the mandate is broad discovery and a producer that refused a
 * mechanism for being finite, or for not fitting an existing asset, would be
 * the invented preference the plan spends a section forbidding.
 */
export async function capture(input: {
  projectId: string;
  actorRef: string;
  ownerUserId: string;
  title: string;
  mechanism: string;
  currency: string;
  industry?: string | null;
  source?: string | null;
  candidateId?: string | null;
  externalRecordId?: string | null;
  expiresAt?: string | null;
  expiryReason?: string | null;
  dependsOnId?: string | null;
  duplicateOfId?: string | null;
  requiredCapabilities?: string[];
  executionAsset?: string | null;
  assetRevision?: string | null;
  nextAction?: string | null;
  stopRule?: string | null;
  reofferedFromId?: string | null;
}): Promise<Outcome<CashOpportunity>> {
  const title = input.title.trim();
  if (title.length < 4) return refuse('An opportunity needs a title somebody can recognise it by.');
  if (!isMechanism(input.mechanism)) {
    return refuse(
      `"${input.mechanism}" is not a mechanism this Brain records. Use OTHER rather than ` +
        'inventing one: the list is for grouping, and a bucket that refused an unlisted opening ' +
        'would narrow the search.',
    );
  }

  const gate = await discoveryAllowed(input.projectId);
  if (!gate.allowed || !gate.mode) return refuse(gate.reason);

  if (input.dependsOnId) {
    const parent = await getOpportunity(input.dependsOnId);
    if (!parent || parent.projectId !== input.projectId) {
      return refuse('The opportunity this depends on is not in this portfolio.');
    }
  }

  const opportunity = await createOpportunity({
    projectId: input.projectId,
    cashModeId: gate.mode.id,
    ownerUserId: input.ownerUserId,
    title,
    mechanism: input.mechanism,
    currency: input.currency,
    industry: input.industry ?? null,
    source: input.source ?? null,
    candidateId: input.candidateId ?? null,
    externalRecordId: input.externalRecordId ?? null,
    expiresAt: input.expiresAt ?? null,
    expiryReason: input.expiryReason ?? null,
    dependsOnId: input.dependsOnId ?? null,
    duplicateOfId: input.duplicateOfId ?? null,
    requiredCapabilities: input.requiredCapabilities ?? [],
    executionAsset: input.executionAsset ?? null,
    assetRevision: input.assetRevision ?? null,
    nextAction: input.nextAction ?? null,
    stopRule: input.stopRule ?? null,
    reofferedFromId: input.reofferedFromId ?? null,
  });

  await recordCashEvent({
    projectId: input.projectId,
    opportunityId: opportunity.id,
    kind: 'CASH_OPPORTUNITY_CAPTURED',
    actorRef: input.actorRef,
    summary: `Captured "${title}".`,
    detail: { mechanism: input.mechanism, source: input.source ?? null },
  });

  return {
    ok: true,
    value: opportunity,
    message: 'Captured. Nothing has been spent and nobody has been contacted.',
  };
}

/**
 * Fill in the evidence card.
 *
 * Not gated by the lifecycle: a wound-down sprint still has to be able to
 * finish what it started, and answering a question about a live deal is not
 * new discovery.
 */
export async function fillCard(input: {
  opportunityId: string;
  actorRef: string;
  patch: Record<string, unknown>;
}): Promise<Outcome<CashOpportunity>> {
  const before = await getOpportunity(input.opportunityId);
  if (!before) return refuse('No opportunity with that id.');

  const patch: Record<string, unknown> = {};
  const text = (key: string, column: string): void => {
    if (!(key in input.patch)) return;
    const value = input.patch[key];
    if (value === null) {
      patch[column] = null;
      return;
    }
    if (typeof value !== 'string') return;
    patch[column] = value.trim() === '' ? null : value.trim();
  };
  const cents = (key: string, column: string): string | null => {
    if (!(key in input.patch)) return null;
    const value = input.patch[key];
    if (value === null) {
      patch[column] = null;
      return null;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.trunc(value) !== value) {
      return `${key} is a whole number of cents, or null for "not known".`;
    }
    if (value < 0) return `${key} cannot be negative.`;
    patch[column] = value;
    return null;
  };

  text('payer', 'payer');
  text('reachableChannel', 'reachable_channel');
  text('buyingSignal', 'buying_signal');
  text('signalObservedAt', 'signal_observed_at');
  text('offerScope', 'offer_scope');
  text('acceptanceCondition', 'acceptance_condition');
  text('paymentTerms', 'payment_terms');
  text('fulfillmentOwner', 'fulfillment_owner');
  text('deliveryMethod', 'delivery_method');
  text('requiredInputs', 'required_inputs');
  text('deadline', 'deadline');
  text('economicsNote', 'economics_note');
  text('expiresAt', 'expires_at');
  text('expiryReason', 'expiry_reason');
  text('nextAction', 'next_action');
  text('nextActionDue', 'next_action_due');
  text('stopRule', 'stop_rule');
  text('industry', 'industry');
  text('source', 'source');
  text('executionAsset', 'execution_asset');
  text('assetRevision', 'asset_revision');

  for (const problem of [cents('priceCents', 'price_cents'), cents('peakFundingCents', 'peak_funding_cents')]) {
    if (problem) return refuse(problem);
  }
  if ('humanHours' in input.patch) {
    const value = input.patch['humanHours'];
    if (value === null) patch['human_hours'] = null;
    else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return refuse('humanHours is a number of hours, or null for "not known".');
    } else patch['human_hours'] = value;
  }
  if ('requiredCapabilities' in input.patch) {
    const value = input.patch['requiredCapabilities'];
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
      return refuse('requiredCapabilities is a list of capability names.');
    }
    patch['required_capabilities'] = toJson(value);
  }

  /*
   * The questions a decision turns on, which have no column to be filled in.
   *
   * `ENGINE_FIELDS` are recorded as `cash_card_facts` rows and nothing else,
   * so before this the only way any of them could be answered was the bounded
   * deep dive. That was tolerable while they were commentary and became a
   * dead end the moment `cashTier` started requiring them: a person who knows
   * perfectly well what a job pays, what it costs and whether it needs a phone
   * call had no way to say so, and their piece could never leave CANDIDATE.
   * §24's *waiting nobody can resolve*, arriving through a gate this change
   * put up.
   *
   * A person's answer is a `PERSON` fact, so `mayReplace` keeps it above
   * anything automatic — which is the same order `fillCard` already applies to
   * the twelve below. It lowers no bar: the tier still requires the question
   * to be *answered*, and this is somebody answering it.
   */
  const engine: { field: string; value: string }[] = [];
  for (const field of ENGINE_FIELDS) {
    if (!(field in input.patch)) continue;
    const value = input.patch[field];
    // `undefined` is the key not being mentioned, which JSON cannot express
    // and an in-process caller can. Anything else that is not a sentence is a
    // mistake worth refusing rather than swallowing.
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      return refuse(`${field} is a sentence, or leave it out.`);
    }
    const tidy = value.trim();
    if (tidy === '') return refuse(`${field} cannot be blank. Leave it out to say nothing.`);
    engine.push({ field, value: tidy });
  }

  if (Object.keys(patch).length === 0 && engine.length === 0) {
    return refuse('Nothing in that changes the card.');
  }

  const after =
    Object.keys(patch).length === 0
      ? before
      : await updateOpportunity(input.opportunityId, patch);
  if (!after) return refuse('No opportunity with that id.');

  for (const one of engine) {
    const existing = await cardFact(after.id, one.field);
    if (!mayReplace(existing, input.actorRef === 'BRAIN' ? 'RECOMMENDATION' : 'PERSON')) continue;
    await recordCardFact({
      projectId: after.projectId,
      opportunityId: after.id,
      field: one.field,
      kind: input.actorRef === 'BRAIN' ? 'RECOMMENDATION' : 'PERSON',
      value: one.value,
      decidedBy: input.actorRef,
    });
  }

  /*
   * A person's own answer outranks everything, permanently.
   *
   * Recorded as a `PERSON` fact so nothing automatic proposes over it again —
   * the whole point of being able to change a recommendation is that it stays
   * changed. `BRAIN` writes here too, through `answers.ts`, and passes its own
   * kind; anybody else is a person, which is the only kind this entrance has.
   */
  if (input.actorRef !== 'BRAIN') {
    for (const field of evidenceCard(after).fields) {
      const column = CARD_COLUMN[field.key];
      if (!column || !(column in patch)) continue;
      const value = patch[column];
      if (value === null || value === undefined) continue;
      await recordCardFact({
        projectId: after.projectId,
        opportunityId: after.id,
        field: field.key,
        kind: 'PERSON',
        value: String(value),
        decidedBy: input.actorRef,
      });
    }
  }

  // The card becoming complete is itself a state change worth recording, and it
  // is the only automatic one: DISCOVERED to EVIDENCE_CARD costs nothing, says
  // nothing about the world, and is derived from the row rather than asserted.
  const card = evidenceCard(after);
  if (card.readiness.ready && after.state === 'DISCOVERED') {
    await transitionOpportunity({
      id: after.id,
      from: ['DISCOVERED'],
      to: 'EVIDENCE_CARD',
    });
  }

  await recordCashEvent({
    projectId: after.projectId,
    opportunityId: after.id,
    kind: 'CASH_CARD_UPDATED',
    actorRef: input.actorRef,
    summary: card.readiness.summary,
    detail: {
      fields: [...Object.keys(patch), ...engine.map((one) => one.field)],
      missing: card.readiness.missing,
    },
  });

  const reread = await getOpportunity(after.id);
  return {
    ok: true,
    value: reread ?? after,
    message: card.readiness.summary,
  };
}

/**
 * Which states are the market's verdict on a piece, and which are Brain's own.
 *
 * READY is this module's gate (`markReady`): an assertion, checked against the
 * card, that the piece is complete enough to test. EXECUTING is Brain pursuing
 * it. Neither says a buyer wanted it — both are reached by reading the card
 * and Brain's own standing authority. DELIVERING needs an agreement the buyer
 * agreed to and COLLECTED needs money that arrived (`advance`), so
 * only those two are the market saying yes, and a declined or archived piece
 * is the answer no.
 *
 * Anything that measures how well Brain reasons about pieces must be scored
 * against the market's verdict and never against the gate: a method that
 * re-implements `readyToTest` agrees with READY by construction, so a "win"
 * scored on READY is the gate reproducing itself (the sprint, repair F5).
 */
export const GATE_ASSERTED_STATES: readonly CashOpportunityState[] = ['READY', 'EXECUTING'];
export const MARKET_CONFIRMED_STATES: readonly CashOpportunityState[] = ['DELIVERING', 'COLLECTED'];
export const MARKET_REFUSED_STATES: readonly CashOpportunityState[] = ['DECLINED', 'ARCHIVED'];

/**
 * Declare a card credible enough to test.
 *
 * Deliberately a person's or a worker's *assertion* that the card is complete,
 * checked against the card rather than taken. `readyToTest` is the whole check,
 * and it is a pure function over the row, so the answer does not depend on who
 * asked.
 */
export async function markReady(input: {
  opportunityId: string;
  actorRef: string;
}): Promise<Outcome<CashOpportunity> & { stage?: OpeningReadiness }> {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) return refuse('No opportunity with that id.');
  const card = evidenceCard(opportunity);
  if (!card.readiness.ready) return refuse(card.readiness.summary);

  /*
   * And the execution thesis, not only the short card.
   *
   * `evidenceCard` asks what a bounded *test* turns on — a payer, an offer, a
   * delivery path and a bounded exposure — and a piece can answer all four
   * while nothing establishes whether we are eligible for it, whether we could
   * acquire it, what it would leave after fees, or whether the only route to
   * the buyer is a telephone call. Marking that ready is the favourable
   * assumption arriving at the last transition before somebody spends money.
   *
   * It refuses nothing that was passing before: at the moment this shipped no
   * production piece was READY, and every one of the thirty-one was short of
   * the short card too.
   */
  const engine = cashEngineCard({ opportunity, facts: await cardFactsFor(opportunity.id) });
  /*
   * Which stage READY is (F-05, research-system release 04): SUPPORTED only when payer, offer and price, fulfilment
   * and payment are each established; otherwise EXPLORATORY, with every estimated or unknown core link listed. READY
   * admits an opening to exploratory planning; it never presents an estimate as established.
   */
  const stage = engineCardReadiness(engine, opportunity.currency);
  const reading = cashTier({
    opportunity,
    card: engine,
    readiness: card.readiness,
    // A SQUEEZE goal sells on what a responsible offer needs; the rest is learned from the sale.
    policy: opportunity.projectId ? await executionPolicyForProject(opportunity.projectId) : 'EVIDENCE_FIRST',
  });
  if (reading.tier !== 'READY_TO_TEST' && reading.tier !== 'QUALIFIED') {
    return refuse(
      `${reading.summary} Ready means an offer can be made on it, and ` +
        `${reading.toAdvance.length} thing${reading.toAdvance.length === 1 ? '' : 's'} ` +
        `still ${reading.toAdvance.length === 1 ? 'needs' : 'need'} establishing: ` +
        `${reading.toAdvance.map((one) => one.label.toLowerCase()).join(', ')}.`,
    );
  }

  const moved = await transitionOpportunity({
    id: opportunity.id,
    from: ['DISCOVERED', 'EVIDENCE_CARD'],
    to: 'READY',
  });
  if (!moved) {
    return refuse(`This is ${opportunity.state.toLowerCase()}, which is past being marked ready.`);
  }
  await recordCashEvent({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    kind: 'CASH_OPPORTUNITY_READY',
    actorRef: input.actorRef,
    summary: `The card is complete and this is ready to test — ${stage.summary}.`,
    detail: { stage: stage.stage, estimates: stage.estimates, unknowns: stage.unknowns, links: stage.links },
  });
  const after = await getOpportunity(opportunity.id);
  return { ok: true, value: after!, message: `${card.readiness.summary} ${stage.summary}.`, stage };
}

/**
 * Which column each card field is stored in.
 *
 * Kept here beside `fillCard` rather than imported from `answers.ts`, because
 * that module reads this one and a cycle between them is a load-order bug
 * waiting to be found by whichever file happens to load first. A test holds the
 * two in agreement.
 */
export const CARD_COLUMN: Record<string, string> = {
  payer: 'payer',
  access: 'reachable_channel',
  buyingEvidence: 'buying_signal',
  offer: 'offer_scope',
  acceptance: 'acceptance_condition',
  price: 'price_cents',
  delivery: 'delivery_method',
  fulfillment: 'fulfillment_owner',
  cashDates: 'deadline',
  economics: 'economics_note',
  exposure: 'peak_funding_cents',
  nextAction: 'next_action',
};

/**
 * Start executing, which means doing something rather than saying so.
 *
 * Five questions, in this order, and the order matters: the card first because
 * it costs nothing to ask, the authority second because it is the decision, the
 * capacity third, the money fourth because it is the only one that depends on
 * every entry in the ledger — and last, **has anything actually happened.**
 *
 * That last one was missing, and its absence was the defect. `EXECUTING` means
 * "the transaction is being pursued", and this function used to write it on the
 * strength of a button press: no work enqueued, no action performed, nothing
 * anywhere that a later reader could point at. A piece could sit in that state
 * for a week with the plan counting it as in flight.
 *
 * So the transition is now downstream of a `cash_actions` row. `firstAction`
 * names what the caller actually did — a person confirming they contacted the
 * buyer, or Brain recording something a verified capability performed — and
 * without one the piece stays `READY` and is told what is missing. That is not
 * a new ceiling: nothing is refused for want of capacity or allowance, and the
 * remedy is always something somebody can do now.
 *
 * §30's own sentence is why this cannot be softened: this version records the
 * authorization and the money and does not itself contact a buyer, issue an
 * invoice or move funds. A state machine that advanced anyway would be claiming
 * the part that is not built.
 */
export async function beginExecution(input: {
  opportunityId: string;
  actorRef: string;
  /**
   * What actually happened, when this call is the one that makes it true.
   *
   * Omitted, the opportunity advances only if an action is **already** on the
   * record — which is what lets a continuation retry a transition without
   * inventing a second action to justify it.
   */
  firstAction?: {
    action: string;
    performedBy: CashActionPerformer;
    detail: string;
    reference?: string | null;
    /** Server-built. See `actionKey` below: nothing the caller sent contributes. */
    requestKey: string;
  };
}, continuation?: { requestKey: string; authorityId: string; receiptRef: string }): Promise<Outcome<CashOpportunity>> {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) return refuse('No opportunity with that id.');

  const card = evidenceCard(opportunity);
  if (!card.readiness.ready) return refuse(card.readiness.summary);

  /*
   * The action recorded is the action authorized, and it is a closed set.
   *
   * Checking `CONTACT_BUYER` and then storing whatever the caller called the
   * action would leave the record saying one thing and the grant having
   * permitted another. `isCommercialAction` refuses anything outside the
   * vocabulary, and the authority is asked about the action that actually
   * happened — so a person whose grant covers contacting a buyer and not
   * publishing an offer cannot record a publication under it.
   */
  const performed = input.firstAction?.action ?? 'CONTACT_BUYER';
  if (!isCommercialAction(performed)) {
    return refuse(
      `"${performed}" is not an action this Brain knows how to authorize. A commercial action is ` +
        `one of: ${COMMERCIAL_ACTIONS.join(', ')}.`,
    );
  }

  const decision = await checkCommercialAuthority({
    projectId: opportunity.projectId,
    action: performed,
    ...actionContext({ principal: input.actorRef, performedBy: input.firstAction?.performedBy ?? (continuation ? 'BRAIN' : 'PERSON') }),
  });
  if (!decision.ok || !decision.authority) {
    return refuse(
      `Executing means acting on this opening, and ${decision.reason}. That is a decision for ` +
        'the person whose account this is; nothing else is blocked by it.',
    );
  }
  // Narrowed into its own binding: a property access on `decision` does not
  // stay narrowed once it is read from inside the closure below.
  const authority = decision.authority;

  const inFlight = (
    await listOpportunities({ projectId: opportunity.projectId, states: ['EXECUTING', 'DELIVERING'] })
  ).length;
  if (inFlight >= decision.authority.maxConcurrent) {
    return refuse(
      `${inFlight} of ${decision.authority.maxConcurrent} execution slots are taken. This waits ` +
        'on fulfilment capacity rather than on anything about the opportunity.',
    );
  }

  // In the sprint's own currency: unscoped, the ledger sums every currency
  // while the per-currency terms (held, owed back) read only one.
  const sprint = await getCashMode(opportunity.projectId);
  const position = await cashPosition({ projectId: opportunity.projectId, currency: sprint?.currency ?? 'USD' });
  const needed = opportunity.peakFundingCents ?? 0;
  if (needed > position.deployableCents) {
    return refuse(
      `This needs ${needed} cents out before the money comes back, and ${position.deployableCents} ` +
        'cents are deployable. Settle something, release a commitment or add capital.',
    );
  }
  // The goal this opening serves may say more about how its money is spent:
  // a test stage before money comes in, and a weekly pace. Those only narrow.
  const paced = await goalSpendingRefusal({ opportunity, neededCents: needed });
  if (paced) return refuse(paced);

  /*
   * Something has to have happened, and the record of it commits only when
   * the transition it is meant to justify actually lands.
   *
   * The two used to be sequential: record the action, then attempt the
   * transition. A crash between them was survivable — an action on the record
   * and a piece still READY is visible and retryable — but a call against an
   * opportunity that was never READY (already EXECUTING, DISCOVERED, CLOSED,
   * anything) still wrote the action and only *then* discovered the
   * transition could not happen, leaving an action on the record for a
   * transition that was refused. So both are inside one transaction now:
   * either the action and the transition commit together, or the action never
   * happened at all.
   *
   * The one case that must still succeed without a fresh transition is a
   * retry that lands after the opportunity is already `EXECUTING` — the
   * existing idempotent "already executing, the action is on the record"
   * outcome. It is returned rather than thrown: the transaction still commits
   * the action recorded above (real history against a piece already under
   * way, whether newly written or an idempotent replay of one already there)
   * and only a genuine refusal needs to roll anything back.
   */
  let outcome: BeginOutcome;
  try {
    outcome = await getDb().transaction(async (): Promise<BeginOutcome> => {
      if (input.firstAction) {
        const performed = await recordAction({
          projectId: opportunity.projectId,
          opportunityId: opportunity.id,
          authorityId: authority.id,
          action: input.firstAction.action,
          performedBy: input.firstAction.performedBy,
          reference: input.firstAction.reference ?? null,
          detail: input.firstAction.detail,
          confirmedBy: input.actorRef,
          requestKey: input.firstAction.requestKey,
        });
        if (performed.created) {
          await recordCashEvent({
            projectId: opportunity.projectId,
            opportunityId: opportunity.id,
            kind: 'CASH_ACTION_RECORDED',
            actorRef: input.actorRef,
            summary:
              `${input.firstAction.action} was performed by ` +
              `${input.firstAction.performedBy.toLowerCase()}.`,
            detail: {
              actionId: performed.action.id,
              reference: performed.action.reference,
              authorityId: authority.id,
            },
          });
        }
      } else if (continuation) {
        const witnessed = (await actionsFor(opportunity.id)).some((one) =>
          one.projectId === opportunity.projectId && one.opportunityId === opportunity.id &&
          one.requestKey === continuation.requestKey && one.authorityId === continuation.authorityId &&
          one.action === 'CONTACT_BUYER' && one.performedBy === 'BRAIN' && one.reference === continuation.receiptRef);
        if (!witnessed) throw new Refused('The confirmed contact action is not on the record for this continuation.');
      } else if ((await countActions(opportunity.id)) === 0) {
        throw new Refused(
          'Nothing has happened on this yet, so it is not executing. Record the first action — ' +
            'who was contacted and how, or what Brain did — and this advances with it. Executing ' +
            'means the transaction is being pursued, and a state that says so with nothing behind ' +
            'it is the piece that sits in the plan for a week looking like it is in flight.',
        );
      }

      const moved = await transitionOpportunity({
        id: opportunity.id,
        from: ['READY'],
        to: 'EXECUTING',
      });
      if (!moved) {
        // Read inside the same transaction, so this sees exactly the state
        // the failed transition just compared against.
        const now = await getOpportunity(opportunity.id);
        if (now?.state === 'EXECUTING') return { kind: 'ALREADY_EXECUTING', opportunity: now };
        throw new Refused(`This is ${opportunity.state.toLowerCase()} rather than ready to execute.`);
      }
      await recordCashEvent({
        projectId: opportunity.projectId,
        opportunityId: opportunity.id,
        kind: 'CASH_EXECUTION_STARTED',
        actorRef: input.actorRef,
        summary: 'Execution started under the standing commercial authority.',
        detail: { policyVersion: decision.policyVersion, peakFundingCents: needed },
      });
      return { kind: 'STARTED' };
    });
  } catch (error) {
    if (error instanceof Refused) return refuse(error.reason);
    throw error;
  }

  if (outcome.kind === 'ALREADY_EXECUTING') {
    return {
      ok: true,
      value: outcome.opportunity,
      message: 'Already executing. The action is on the record.',
    };
  }
  const after = await getOpportunity(opportunity.id);
  return { ok: true, value: after!, message: 'Executing.' };
}

/**
 * A refusal composed inside `beginExecution`'s transaction.
 *
 * Thrown rather than returned, because a `return` there would commit
 * everything the transaction has done so far — the whole reason `refuse` is
 * not called directly from inside it.
 */
class Refused extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/** What `beginExecution`'s transaction actually settled, once it commits. */
type BeginOutcome = { kind: 'STARTED' } | { kind: 'ALREADY_EXECUTING'; opportunity: CashOpportunity };

/**
 * The key one action is recorded under, built from server facts only.
 *
 * §20's rule at a smaller scale: nothing the caller sent contributes, so a key
 * is never a way to reach another project's row, and the same logical action
 * retried produces the same key rather than a second record of it happening.
 */
export function actionKey(opportunityId: string, action: string, occurrence: string): string {
  return `action:${opportunityId}:${action}:${occurrence}`;
}

/**
 * The occurrence a person's own submission identifies, derived rather than
 * asked for.
 *
 * A reviewer found that the record-action control on the Cash page sent the
 * literal string `'first'` on every confirm, so a second real occurrence of
 * the same action on the same opportunity — a second invoice, a second
 * installment — collided with `actionKey`'s own first row and was silently
 * dropped: the server correctly deduped what looked, by its key alone, like
 * the identical request come round again.
 *
 * A person cannot be handed a counter to fill in reliably; asking them to
 * would only move the same mistake into a text box. What they already typed
 * is what tells the two apart — the detail describes what happened and the
 * reference is often the one thing that proves it happened again — so that is
 * what this hashes, rather than a caller-supplied number or the raw text
 * itself, which could carry characters `actionKey`'s format does not allow.
 * An exact resubmission of the same detail and reference — a retry after a
 * lost response, a duplicate click — hashes to the same label and reaches the
 * row `actionKey` already wrote for it, which is `recordAction`'s own
 * idempotency working as intended rather than a second submission going
 * unrecorded.
 */
export function contentOccurrence(detail: string, reference?: string | null): string {
  const canonical = `${detail.trim()}\u0000${(reference ?? '').trim()}`;
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16);
}

/** Record the collection conclusion at the same serialized decision boundary
 * as money and agreement writers. A previously read position is not authority:
 * read the current opening, scope and predicate inside the lock, then commit
 * both the guarded state and its historical receipt or neither. The tick may
 * only collect DELIVERING; a person retains the existing EXECUTING shortcut
 * only when the very same current collection predicate is satisfied.
 */
export async function collectCurrentOpportunity(input: {
  opportunity: Pick<CashOpportunity, 'id' | 'projectId' | 'currency'>;
  actorRef: string;
  source: 'TICK' | 'MANUAL';
  outcome?: string | null;
}): Promise<Outcome<CashOpportunity>> {
  const expected = input.opportunity;
  return serializeCash<Outcome<CashOpportunity>>(expected.projectId, expected.currency, async () => {
    const current = await getOpportunity(expected.id);
    if (!current || current.projectId !== expected.projectId || current.currency !== expected.currency) {
      return refuse('The opening or its cash scope has changed; read its current position before collecting.');
    }
    const from: CashOpportunityState[] = input.source === 'TICK' ? ['DELIVERING'] : ['EXECUTING', 'DELIVERING'];
    if (!from.includes(current.state)) return refuse(`This is ${current.state.toLowerCase()}, and collected does not follow it.`);
    const mode = await getCashMode(current.projectId);
    if (!mode || mode.currency !== current.currency) return refuse('The current Cash Mode currency does not match this opening.');
    const position = await dealPosition({ opportunity: current, currency: current.currency });
    if (position.pnl.settledCashCents <= 0) {
      return refuse(
        'Nothing has settled against this opportunity yet, so Brain cannot record that the money ' +
          'is in. Record the customer payment and its settlement on this opportunity first — ' +
          'each with the provider or bank reference that makes it verifiable.',
      );
    }
    const ready = collectable(position);
    if (!ready.ok) return refuse(ready.reason);
    const moved = await transitionOpportunity({
      id: current.id, from, to: 'COLLECTED', outcome: input.outcome ?? undefined,
    });
    if (!moved) return refuse('The opening changed while collection was being recorded; read its current position.');
    await recordCashEvent({
      projectId: current.projectId,
      opportunityId: current.id,
      kind: 'CASH_COLLECTED',
      actorRef: input.actorRef,
      summary: 'The money is in and the delivery is done.',
      detail: { contributionCents: position.pnl.contributionCents, outcome: input.outcome ?? null },
    });
    const after = await getOpportunity(current.id);
    if (!after || after.projectId !== current.projectId || after.currency !== current.currency || after.state !== 'COLLECTED') {
      throw new Error('Collection readback changed before committing its receipt.');
    }
    return { ok: true, value: after, message: 'Recorded.' };
  });
}

/** Delivery has begun, or the money is in. Neither costs anything to record. */
export async function advance(input: {
  opportunityId: string;
  to: 'DELIVERING' | 'COLLECTED';
  actorRef: string;
  outcome?: string | null;
}): Promise<Outcome<CashOpportunity>> {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) return refuse('No opportunity with that id.');
  if (input.to === 'COLLECTED') {
    return collectCurrentOpportunity({ opportunity, actorRef: input.actorRef, source: 'MANUAL', outcome: input.outcome });
  }
  // DELIVERING means something agreed has been delivered, not an intention.
  const mode = await getCashMode(opportunity.projectId);
  if (!mode) return refuse('Cash Mode has not been activated for this project.');
  const position = await dealPosition({ opportunity, currency: mode.currency });
  const begun = position.obligations.some(
    (one) => one.agreement.state === 'AGREED' && one.delivery.state !== 'NOT_DELIVERED',
  );
  if (!begun) {
    return refuse(
      'Nothing agreed has been delivered yet, so this is not being delivered. Record the delivery ' +
        'on the agreement’s obligation; that moves the piece itself.',
    );
  }
  const moved = await transitionOpportunity({
    id: opportunity.id,
    from: ['EXECUTING'],
    to: 'DELIVERING',
    outcome: input.outcome ?? undefined,
  });
  if (!moved) return refuse(`This is ${opportunity.state.toLowerCase()}, and delivering does not follow it.`);
  await recordCashEvent({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    kind: 'CASH_DELIVERING',
    actorRef: input.actorRef,
    summary: 'The obligation is being delivered.',
    detail: { outcome: input.outcome ?? null },
  });
  const after = await getOpportunity(opportunity.id);
  return { ok: true, value: after!, message: 'Recorded.' };
}

/**
 * This owner passes.
 *
 * Declining is not archiving: the opening may be perfectly good for somebody
 * else, and `reoffer` is the transition that says so. Both ends are recorded,
 * because nothing moves between private operations without a row naming who
 * moved it and why.
 */
export async function decline(input: {
  opportunityId: string;
  actorUserId: string;
  reason: string;
  /** What would justify reconsidering it; see `ReopenRequest`. */
  reopenWhen?: ReopenRequest;
}): Promise<Outcome<CashOpportunity>> {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) return refuse('No opportunity with that id.');
  const reason = input.reason.trim();
  if (!reason) return refuse('Say why you are passing, so it can be offered to somebody else honestly.');
  const reopen = await resolveReopenKeys(opportunity, input.reopenWhen);
  if (!reopen.ok) return reopen;

  const moved = await transitionOpportunity({
    id: opportunity.id,
    from: ['DISCOVERED', 'EVIDENCE_CARD', 'READY'],
    to: 'DECLINED',
    declinedByUserId: input.actorUserId,
    declinedReason: reason,
  });
  if (!moved) {
    return refuse(
      `This is ${opportunity.state.toLowerCase()}. Something already under way is stopped rather ` +
        'than declined, and the obligation stands either way.',
    );
  }
  await recordReopenConditions(opportunity, reopen.keys, 'DECLINE', input.actorUserId);
  await recordCashEvent({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    kind: 'CASH_OPPORTUNITY_DECLINED',
    actorRef: input.actorUserId,
    summary: 'This owner passed on the opportunity.',
    detail: { reason, reopenWhen: reopen.keys, reopenProposedByBrain: reopen.proposed },
  });
  const after = await getOpportunity(opportunity.id);
  return { ok: true, value: after!, message: 'Passed. It can be offered privately to somebody else.' };
}

/**
 * Offer a declined opening to another person's operation.
 *
 * A **copy into the other project**, never a move: the original keeps its row,
 * its decline and its reason, because the first person's record of what they
 * were shown and what they decided is theirs. The copy carries only the opening
 * itself — the title, the mechanism, the source and the expiry — and none of
 * the first owner's card, because their payer notes and their quoted price are
 * their working, and private operations stay private.
 *
 * The destination must have an ACTIVE cash mode of its own: an opening cannot
 * be pushed into a sprint that is winding down, and a person who is not running
 * one is not handed work by somebody else's decision.
 */
export async function reoffer(input: {
  opportunityId: string;
  toProjectId: string;
  toOwnerUserId: string;
  actorUserId: string;
  reason: string;
}): Promise<Outcome<CashOpportunity>> {
  const original = await getOpportunity(input.opportunityId);
  if (!original) return refuse('No opportunity with that id.');
  if (original.state !== 'DECLINED') {
    return refuse('Only an opportunity somebody has passed on can be offered to somebody else.');
  }
  if (original.projectId === input.toProjectId) {
    return refuse('That is the operation it is already in.');
  }

  const captured = await capture({
    projectId: input.toProjectId,
    actorRef: input.actorUserId,
    ownerUserId: input.toOwnerUserId,
    title: original.title,
    mechanism: original.mechanism,
    currency: original.currency,
    industry: original.industry,
    source: original.source,
    expiresAt: original.expiresAt,
    expiryReason: original.expiryReason,
    reofferedFromId: original.id,
    nextAction: 'Establish the payer and the access for yourself; nothing about the first ' +
      "owner's card carries over.",
  });
  if (!captured.ok) return captured;

  await recordCashEvent({
    projectId: original.projectId,
    opportunityId: original.id,
    kind: 'CASH_OPPORTUNITY_REOFFERED',
    actorRef: input.actorUserId,
    summary: 'The opening was offered to another private operation.',
    detail: { reason: input.reason, toProjectId: input.toProjectId, copyId: captured.value.id },
  });

  return {
    ok: true,
    value: captured.value,
    message:
      'Offered. The original keeps its row and its reason, and none of the first owner’s card ' +
      'came with it.',
  };
}

/** The opening is finished, whatever the transaction did. */
export async function exhaust(input: {
  opportunityId: string;
  actorRef: string;
  reason: string;
}): Promise<Outcome<CashOpportunity>> {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) return refuse('No opportunity with that id.');
  const reason = input.reason.trim();
  if (!reason) return refuse('Record why the opening is finished, so the method is still reusable.');
  const marked = await markExhausted({ id: opportunity.id, reason });
  if (!marked) return refuse('This opening was already marked exhausted.');
  await recordCashEvent({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    kind: 'CASH_OPENING_EXHAUSTED',
    actorRef: input.actorRef,
    summary: 'The opening is finished. Whatever it paid is still a success.',
    detail: { reason },
  });
  const after = await getOpportunity(opportunity.id);
  return {
    ok: true,
    value: after!,
    message:
      'Marked exhausted. That is separate from what this earned: a completed profitable one-off ' +
      'stays a completed profitable one-off.',
  };
}

/** Stop pursuing this, with the reason on the row. */
export async function archiveOpportunity(input: {
  opportunityId: string;
  actorRef: string;
  reason: string;
  /** What would justify reconsidering it; see `ReopenRequest`. */
  reopenWhen?: ReopenRequest;
}): Promise<Outcome<CashOpportunity>> {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) return refuse('No opportunity with that id.');
  const reason = input.reason.trim();
  if (!reason) return refuse('Record the reason and the condition that would justify reopening it.');
  const reopen = await resolveReopenKeys(opportunity, input.reopenWhen);
  if (!reopen.ok) return reopen;
  const moved = await transitionOpportunity({
    id: opportunity.id,
    from: ['DISCOVERED', 'EVIDENCE_CARD', 'READY', 'EXECUTING', 'DELIVERING', 'COLLECTED', 'DECLINED'],
    to: 'ARCHIVED',
    archivedReason: reason,
  });
  if (!moved) return refuse('This is already archived.');
  await recordReopenConditions(opportunity, reopen.keys, 'ARCHIVE', input.actorRef);
  await recordCashEvent({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    kind: 'CASH_OPPORTUNITY_ARCHIVED',
    actorRef: input.actorRef,
    summary: 'Stopped, with the reason kept.',
    detail: { reason, reopenWhen: reopen.keys, reopenProposedByBrain: reopen.proposed },
  });
  const after = await getOpportunity(opportunity.id);
  return { ok: true, value: after!, message: 'Archived. Agreed delivery obligations are unaffected.' };
}

/* --------------------------------------------------------------------------
 * Reopen conditions and reconsideration (OPPORTUNITY-INTELLIGENCE §3.2)
 * ------------------------------------------------------------------------ */

/**
 * What a person said would justify reconsidering a piece they stopped.
 *
 *   * `undefined` — nothing was said, and nothing is recorded. This is what
 *     Brain's own archives pass (a race loser retired before anybody worked on
 *     it has nothing to reopen on).
 *   * `'PROPOSED'` — Brain's proposal from the rows, accepted as it stands.
 *     The route passes this when a person archives without naming keys, so
 *     the pre-filled proposal is what is recorded.
 *   * a list — exactly these keys. An empty list is a person saying "never",
 *     and it is honoured: the piece reads NOT_WORTH_PURSUING.
 *
 * A condition is a watch, never a decision. A triggered one raises a request
 * a person answers; nothing here or downstream reverses a person's archive
 * or decline by itself.
 */
export type ReopenRequest = readonly string[] | 'PROPOSED' | undefined;

/**
 * The reopen keys Brain proposes for a piece, read from its rows.
 *
 * The shared facts its open needs are blocked on, and every capability it
 * requires that does not read PRESENT now. Nothing is inferred from prose: a
 * piece with no typed blocker and no missing capability gets no proposal,
 * which is honest rather than a gap.
 */
export async function proposeReopenKeys(opportunity: CashOpportunity): Promise<BlockerKey[]> {
  const keys = new Set<BlockerKey>();
  for (const need of await listNeeds({ projectId: opportunity.projectId, states: ['OPEN'] })) {
    if (need.opportunityId === opportunity.id && need.blockerKey) keys.add(need.blockerKey);
  }
  for (const reading of await readCapabilities(opportunity.requiredCapabilities)) {
    if (reading.state === 'PRESENT') continue;
    const key = parseBlockerKey(`CAPABILITY:${reading.id}`);
    if (key) keys.add(key);
  }
  return [...keys].sort();
}

async function resolveReopenKeys(
  opportunity: CashOpportunity,
  request: ReopenRequest,
): Promise<{ ok: true; keys: BlockerKey[]; proposed: boolean } | Refusal> {
  if (request === undefined) return { ok: true, keys: [], proposed: false };
  if (request === 'PROPOSED') {
    return { ok: true, keys: await proposeReopenKeys(opportunity), proposed: true };
  }
  const keys = new Set<BlockerKey>();
  for (const raw of request) {
    const key = parseBlockerKey(raw);
    if (!key) {
      return refuse(
        `"${String(raw)}" is not a reopen condition. A condition is PERSON or <KIND>:<argument>, ` +
          'with the kind one of CAPABILITY, AUTHORITY, MANUFACTURING, SOURCE_HOST, FIELD, ' +
          'EVIDENCE, DEPENDENCY, DATE, SUPPLIER, COST, CUSTOMER or REGULATION.',
      );
    }
    const argument = blockerArgumentOf(key);
    const kind = blockerKindOf(key);
    if (kind === 'AUTHORITY' && !isCommercialAction(argument)) {
      return refuse(`"${argument}" is not a commercial action, so no grant could ever cover it.`);
    }
    if (kind === 'DEPENDENCY') {
      const parent = argument ? await getOpportunity(argument) : null;
      if (!parent || parent.projectId !== opportunity.projectId || parent.id === opportunity.id) {
        return refuse('A dependency names another opportunity in this same operation.');
      }
    }
    keys.add(key);
  }
  return { ok: true, keys: [...keys].sort(), proposed: false };
}

async function recordReopenConditions(
  opportunity: CashOpportunity,
  keys: readonly BlockerKey[],
  recordedFrom: ReopenRecordedFrom,
  actorRef: string,
): Promise<CashReopenCondition[]> {
  if (keys.length === 0) return [];
  const capabilityIds = keys
    .filter((key) => blockerKindOf(key) === 'CAPABILITY')
    .map((key) => blockerArgumentOf(key)!);
  const readings = new Map(
    (await readCapabilities(capabilityIds)).map((reading) => [reading.id, reading.state]),
  );
  const out: CashReopenCondition[] = [];
  for (const key of keys) {
    const observed =
      blockerKindOf(key) === 'CAPABILITY' ? (readings.get(blockerArgumentOf(key)!) ?? null) : null;
    const { condition } = await recordReopenCondition({
      projectId: opportunity.projectId,
      opportunityId: opportunity.id,
      blockerKey: key,
      recordedFrom,
      observedAtRecord: observed,
      actorRef,
    });
    out.push(condition);
  }
  return out;
}

/**
 * A person puts a piece somebody archived or declined back into evaluation.
 *
 * Three rules make this safe rather than a loophole:
 *
 *   * **It is a person's transition.** The route refuses a worker principal by
 *     type, and nothing in Brain calls this: a triggered reopen condition on a
 *     person's decision raises a request, and this is the answer to it.
 *   * **Reconsideration is not readiness.** It lands in DISCOVERED or
 *     EVIDENCE_CARD only, fixed in the guarded statement; every gate — the
 *     tier, the card, the grant, the send gate — still applies afterwards.
 *   * **It destroys nothing.** The archive or decline reason stays on the row,
 *     every condition and event stays, and the reconsideration is one more
 *     append-only event.
 *
 * It begins a new deep-dive epoch, because a person deciding to look again is
 * a distinct change. When it answers a triggered condition the change that met
 * it is named, and a change that already reconsidered this piece is refused;
 * otherwise the person's own decision is the change, under a fresh ref,
 * consumed in the ledger so it cannot be counted twice.
 */
export async function reconsider(input: {
  opportunityId: string;
  actorUserId: string;
  reason: string;
  to?: CashOpportunityState;
  /** The triggered reopen condition this answers, when it answers one. */
  conditionId?: string | null;
}): Promise<Outcome<CashOpportunity>> {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) return refuse('No opportunity with that id.');
  const reason = input.reason.trim();
  if (!reason) return refuse('Say why this is worth looking at again, so the history can say so.');
  if (!RECONSIDERABLE_FROM.includes(opportunity.state)) {
    return refuse(
      `This is ${opportunity.state.toLowerCase()}. Only a piece somebody archived or declined is ` +
        'reconsidered; a live piece is re-evaluated by Brain as it is.',
    );
  }
  const to = input.to ?? 'DISCOVERED';
  if (!RECONSIDERED_TO.includes(to)) {
    return refuse(
      'A reconsidered piece goes back to evaluation — DISCOVERED or EVIDENCE_CARD — and never ' +
        'straight to ready or executing: every gate after that still applies.',
    );
  }

  let condition: CashReopenCondition | null = null;
  if (input.conditionId) {
    condition = await getReopenCondition(input.conditionId);
    if (!condition || condition.opportunityId !== opportunity.id) {
      return refuse('No reopen condition with that id on this piece.');
    }
    if (!condition.triggeredAt || !condition.triggerChangeRef) {
      return refuse(
        'That condition has not been met yet. A person may still reconsider the piece without ' +
          'naming it.',
      );
    }
  }

  /*
   * The change this reconsideration consumes, in the same ledger every trigger
   * uses. Answering a condition consumes `RECONSIDERED:<the change that met it>`,
   * so naming one met condition twice — even after the piece was archived
   * again in between — is refused by the primary key rather than by a caller
   * remembering. A person reconsidering on their own initiative is a distinct
   * change by construction, under a fresh ref.
   */
  const changeRef = condition?.triggerChangeRef ?? `PERSON:${newChangeId()}`;
  const ledgerRef = condition ? `RECONSIDERED:${changeRef}` : changeRef;
  if (await changeConsumed(opportunity.id, ledgerRef)) {
    return refuse('That change has already reconsidered this piece once.');
  }
  const from = opportunity.state;
  const moved = await getDb()
    .transaction(async () => {
      const consumed = await consumeChange({
        projectId: opportunity.projectId,
        opportunityId: opportunity.id,
        changeRef: ledgerRef,
        blockerKey: condition?.blockerKey ?? formatBlockerKey('PERSON'),
        kind: 'PERSON',
      });
      if (!consumed) throw new ReconsiderLost('CONSUMED');
      const swapped = await reconsiderOpportunity({ id: opportunity.id, from, to, changeRef });
      if (!swapped) throw new ReconsiderLost('MOVED');
      return 'MOVED_OK' as const;
    })
    .catch((error: unknown) => {
      if (error instanceof ReconsiderLost) return error.why;
      throw error;
    });
  if (moved === 'CONSUMED') return refuse('That change has already reconsidered this piece once.');
  if (moved === 'MOVED') {
    return refuse(
      'This piece moved while you were deciding. Read it again and decide on what it is now.',
    );
  }
  const conditions = await reopenConditionsFor(opportunity.id);
  await recordCashEvent({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    kind: 'CASH_OPPORTUNITY_RECONSIDERED',
    actorRef: input.actorUserId,
    summary: `Reconsidered: back from ${from.toLowerCase()} to ${to.toLowerCase()} for evaluation.`,
    detail: {
      reason,
      from,
      to,
      changeRef,
      conditionId: condition?.id ?? null,
      blockerKey: condition?.blockerKey ?? null,
      // What was decided before is history, and stays readable beside this.
      archivedReason: opportunity.archivedReason,
      declinedReason: opportunity.declinedReason,
      conditions: conditions.map((one) => ({
        id: one.id,
        blockerKey: one.blockerKey,
        triggeredAt: one.triggeredAt,
      })),
    },
  });
  const after = await getOpportunity(opportunity.id);
  return {
    ok: true,
    value: after!,
    message:
      'Back in evaluation. Its earlier decision and reason are kept, and every gate still applies ' +
      'before it can be ready.',
  };
}

/** Rolls the ledger entry back with the transition it was for. Never escapes. */
class ReconsiderLost extends Error {
  constructor(readonly why: 'CONSUMED' | 'MOVED') {
    super(why);
  }
}

/** A fresh, unguessable id for a person's own reconsideration change. */
function newChangeId(): string {
  return createHash('sha256')
    .update(`${Date.now()}:${Math.random()}:${process.hrtime.bigint()}`)
    .digest('hex')
    .slice(0, 20);
}

/**
 * Hold part of the ceiling for a named obstacle.
 *
 * §6's sentence is the signature: spend $X to remove this named obstacle to
 * this transaction; expect this observable result; stop at this limit. All
 * three are required, because a commitment that names no obstacle is a budget
 * line and a budget line is what gets spent on a generic campaign.
 */
export async function commitSpend(input: {
  projectId: string;
  opportunityId?: string | null;
  action: string;
  amountCents: number;
  purpose: string;
  expectedResult: string;
  stopCondition: string;
  idempotencyKey: string;
  actorRef: string;
}): Promise<Outcome<CashCommitment>> {
  for (const [name, value] of [
    ['purpose', input.purpose],
    ['expectedResult', input.expectedResult],
    ['stopCondition', input.stopCondition],
  ] as const) {
    if (!value.trim()) {
      return refuse(
        `A commitment says what obstacle it removes, what result to expect and where to stop. ` +
          `"${name}" is empty.`,
      );
    }
  }

  const decision = await checkCommercialAuthority({
    projectId: input.projectId,
    action: input.action,
    // The amount is judged against the ceilings inside `commitCents`'s own transaction, where a replay
    // returns before any ceiling is read (§20). Stating it here would judge a retry as a second commitment.
    ...actionContext({ principal: input.actorRef }),
  });
  if (!decision.ok || !decision.authority) return refuse(decision.reason);

  if (input.opportunityId) {
    const opportunity = await getOpportunity(input.opportunityId);
    if (!opportunity || opportunity.projectId !== input.projectId) {
      return refuse('No opportunity with that id.');
    }
  }

  /*
   * Does this fit the money?
   *
   * The gate used to ask whether deployable cash was *already* negative, which
   * fires one commitment after the one that did the damage: an account with
   * $100 could commit $400 under a $1,000 grant and be told about it next time.
   *
   * `deployableAfter` is evaluated **inside** `commit`'s transaction, after the
   * row is inserted, so what it reports already counts this commitment — a
   * negative answer is precisely "this does not fit", and no window exists in
   * which two callers both read the same room. It is a function rather than a
   * number for the same reason: a figure read out here would be read before the
   * insert and stale by the time it decided anything.
   *
   * A **replay** never reaches it. `commit` returns at the conflict, before any
   * ceiling is consulted, which is what keeps a retry reachable after the
   * original attempt is what made the account short — §20's rule that a retry
   * is not a second effect.
   */
  // Only the new-admission hook establishes this snapshot. Existing replay
  // keys must never read a current publication or be reauthorized as new.
  let publicationIdentity: string | null = null;
  const outcome = await commitCents({
    authorityId: decision.authority.id,
    projectId: input.projectId,
    opportunityId: input.opportunityId ?? null,
    amountCents: input.amountCents,
    currency: decision.authority.currency,
    purpose: input.purpose.trim(),
    expectedResult: input.expectedResult.trim(),
    stopCondition: input.stopCondition.trim(),
    idempotencyKey: input.idempotencyKey,
    createdBy: input.actorRef,
    deployableAfter: async () =>
      (
        await cashPosition({
          projectId: input.projectId,
          currency: decision.authority!.currency,
        })
      ).deployableCents,
    // New admission and its audit event must commit or roll back together.
    // The repository skips this callback on equivalent/conflicting replays.
    recordAdmissionBefore: async () => {
      await recordCashEvent({
        projectId: input.projectId,
        opportunityId: input.opportunityId ?? null,
        kind: 'CASH_COMMITTED',
        actorRef: input.actorRef,
        summary: `Committed ${input.amountCents} cents: ${input.purpose.trim()}`,
        detail: {
          action: input.action,
          amountCents: input.amountCents,
          policyVersion: decision.policyVersion,
          stopCondition: input.stopCondition.trim(),
        },
      });
    },
    // New reservations must still be authorized after budget/evidence reads;
    // this also covers a reservation without an opening. The repository calls
    // this only on a provisional new hold, before transaction commit.
    authorityAdmissionAfter: async (provisionalCommitmentId) => {
      try {
        await serializeCash(input.projectId, 'STOP_CONTROL', async () => undefined);
        const current = await checkCommercialAuthority({
          projectId: input.projectId, action: input.action,
          ...actionContext({ principal: input.actorRef }),
        }, { record: false });
        if (!current.ok || current.authority?.id !== decision.authority!.id) {
          return 'The original commercial grant is no longer current for this commitment; make a new authorized decision.';
        }
        // Recheck current publication, evidence and financial basis, excluding
        // only the repository-owned reservation introduced by this admission.
        if (input.opportunityId && (publicationIdentity === null ||
            await spendPublicationIdentity(input.opportunityId, provisionalCommitmentId) !== publicationIdentity)) {
          return 'The linked published plan or live goal changed before the commitment was admitted; recheck it.';
        }
        // A stop can have arrived while the preceding authority judgment was
        // reading its grant and obligations. Check it last, without a write.
        if (await emergencyStopOn(input.projectId)) {
          return 'An emergency stop now holds new commitments.';
        }
        return null;
      } catch {
        return 'The current authority for this new commitment could not be rechecked.';
      }
    },
    ...(input.opportunityId ? { goalAdmissionBefore: async () => {
      const scoped = await getOpportunity(input.opportunityId!);
      if (!scoped || scoped.projectId !== input.projectId) return 'The linked opening could not be rechecked for this commitment.';
      try {
        publicationIdentity = await spendPublicationIdentity(scoped.id);
      } catch {
        return 'The linked published plan identity could not be read for this commitment.';
      }
      const held = await publishedPlanSpendHold({ projectId: input.projectId, opportunityId: scoped.id });
      if (held) return held;
      // The plan is negative permission only. Re-read the original grant
      // after the evidence read; never substitute a replacement grant.
      const current = await checkCommercialAuthority({
        projectId: input.projectId, action: input.action,
        ...actionContext({ principal: input.actorRef }),
      }, { record: false });
      if (!current.ok || current.authority?.id !== decision.authority!.id) {
        return 'The original commercial grant is no longer current for this commitment; make a new authorized decision.';
      }
      return null;
    }, goalLimitAfter: async () => {
      const scoped = await getOpportunity(input.opportunityId!);
      if (!scoped || scoped.projectId !== input.projectId) return 'The linked opening could not be rechecked for this commitment.';
      return goalCommitmentRefusal({ opportunity: scoped, currency: decision.authority!.currency });
    } } : {}),
  });
  if (!outcome.ok || !outcome.commitment) return refuse(outcome.reason);

  return {
    ok: true,
    value: outcome.commitment,
    message: outcome.replayed ? 'This commitment already existed.' : 'Committed.',
  };
}

/**
 * Whether a PIPELINE_AGREED / PIPELINE_RELEASED entry is the one its agreement
 * implies: the key names an agreement on this project, the agreement is on the
 * same opportunity in the same currency for the same amount, and a release is
 * of an agreement that was released.
 */
async function agreementBehind(input: {
  projectId: string;
  opportunityId?: string | null;
  kind: CashMoneyKind;
  amountCents: number;
  currency: string;
  idempotencyKey: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const prefix = input.kind === 'PIPELINE_AGREED' ? 'agreement:' : 'agreement-released:';
  const agreement = input.idempotencyKey.startsWith(prefix)
    ? await getAgreement(input.idempotencyKey.slice(prefix.length))
    : null;
  const matches =
    agreement !== null &&
    agreement.projectId === input.projectId &&
    agreement.opportunityId === (input.opportunityId ?? null) &&
    agreement.amountCents === input.amountCents &&
    agreement.currency === input.currency &&
    (input.kind === 'PIPELINE_AGREED' || agreement.state === 'RELEASED');
  if (matches) return { ok: true };
  return {
    ok: false,
    reason:
      input.kind === 'PIPELINE_AGREED'
        ? 'Agreed work is recorded as an agreement — the amount, what is delivered, what counts as ' +
          'acceptance and the evidence the buyer agreed — which writes this entry itself. A bare ' +
          'amount is never billed, so it is not recorded on its own.'
        : 'Agreed work is released by releasing its agreement, which keeps the agreement and voids ' +
          'what was billed against it in the same pass.',
  };
}

/**
 * Write one money event. Append-only, once per key, in the sprint's currency.
 *
 * Three things are checked before anything is written, and each exists because
 * its absence produced a wrong figure: the entry's own shape, the sprint's
 * currency, and — for a customer payment — the authority to accept one. The key
 * is what makes a retry a retry rather than a second $750.
 */
/**
 * Drafts the money already on the ledger has overtaken: paid another way after
 * they were drafted, so sending one would bill the buyer for money they have
 * already paid. Voided newest first until what is still drafted fits what is
 * still owed — never sent, so nothing reached the provider and a void here is
 * the whole of it. A new draft can be requested for whatever genuinely
 * remains. Called under `serializeCash`, by the payment that overtook them and
 * by the issuing pass immediately before a send.
 */
export async function voidUncoveredDrafts(input: {
  projectId: string;
  opportunityId: string;
  currency: string;
  because: string;
}): Promise<string[]> {
  const opportunity = await getOpportunity(input.opportunityId);
  if (!opportunity) return [];
  let uncovered = (await dealPosition({ opportunity, currency: input.currency })).pnl.uncoveredPendingCents;
  if (uncovered <= 0) return [];
  const drafts = (
    await listInvoices({ projectId: input.projectId, opportunityId: input.opportunityId, states: ['DRAFTED'] })
  )
    .filter((one) => one.currency === input.currency)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  const voided: string[] = [];
  for (const draft of drafts) {
    if (uncovered <= 0) break;
    if (await moveInvoice({ id: draft.id, from: 'DRAFTED', to: 'VOID', patch: { stateReason: input.because } })) {
      voided.push(draft.id);
      uncovered -= draft.amountCents;
    }
  }
  return voided;
}

export async function recordMoneyEvent(input: {
  projectId: string;
  opportunityId?: string | null;
  commitmentId?: string | null;
  kind: CashMoneyKind;
  amountCents: number;
  currency: string;
  verifiedReference?: string | null;
  fundsAvailableAt?: string | null;
  occurredAt?: string;
  note?: string | null;
  idempotencyKey: string;
  actorRef: string;
  /**
   * A payment a provider already confirmed taking, named by its operation.
   *
   * The ACCEPT_PAYMENT grant is asked before a payment is taken
   * (`perform.ts`), and the money is then gone from the customer whatever
   * happens to the grant afterwards. Asking again here would let a revocation
   * that landed between the provider's receipt and this write erase the
   * record of money that was really received — so a payment backed by a
   * SUCCEEDED take-payment operation is recorded without the second ask. It
   * opens nothing new: the operation is read from the database, never taken
   * on the caller's word, and anything else still meets the grant.
   */
  confirmedEffectOperationId?: string | null;
  /**
   * The authorized refund this REFUND entry confirms. Internal: only the
   * obligation's refund path (`journey/fulfillment.ts`) passes it, and no
   * route reads it from a body.
   */
  confirmsRefund?: { fulfillmentId: string; refundKey: string } | null;
  /**
   * The invoice a provider says this payment paid. Internal, like
   * `confirmedEffectOperationId` and for its reason: the invoice was issued
   * under QUOTE_AND_INVOICE and the buyer paid it on the provider's own page,
   * so the money arrived whatever has happened to a grant since. Read back
   * from the database, never taken on the caller's word.
   */
  paidInvoiceId?: string | null;
  /**
   * The payment-link operation (`cash.payment_link`) whose link the provider
   * says took this payment (`offerExperiment.ts`). Internal, like
   * `paidInvoiceId` and for its reason: the link was created under
   * ACCEPT_PAYMENT and the buyer paid on the provider's own page, so the money
   * arrived whatever has happened to a grant since. Read back from the
   * database — SUCCEEDED, in this project, with the link as its result — never
   * taken on the caller's word.
   */
  paidThroughLinkOperationId?: string | null;
  /**
   * What a payment a **person** records pays, while this piece has an issued
   * invoice still unpaid: that invoice, or money that arrived outside every
   * invoice. Required in exactly that case, because a payment nobody
   * attributed is the one thing that cannot later be told apart from the
   * provider's own reading of the same money.
   */
  appliesTo?: { invoiceId: string } | 'OUTSIDE_INVOICES' | null;
  /**
   * Internal: the provider reads an invoice paid that Brain's own charge
   * already marked PAID, under a different charge — a second, real payment
   * (`invoicing.ts`). Only that pass passes it, and no route reads it.
   */
  besideBrainCharge?: boolean;
  /** Internal: recordCost first appends the matching supplier COST in its
   * enclosing cash transaction, then closes only the liability it actually
   * paid. Never read from the public money route. */
  confirmsSupplierPayment?: { fulfillmentId: string; costLedgerKey: string };
}): Promise<Outcome<CashMoneyEntry>> {
  const check = checkMoneyEntry({
    kind: input.kind,
    amountCents: input.amountCents,
    verifiedReference: input.verifiedReference,
  });
  if (!check.ok) return refuse(check.reason);
  if (!input.idempotencyKey.trim()) {
    return refuse(
      'A money entry needs a key naming the operation, so that a retry is not a second one.',
    );
  }

  const mode = await getCashMode(input.projectId);
  if (!mode) return refuse('Cash Mode has not been activated for this project.');
  if (mode.currency !== input.currency) {
    return refuse(
      `This sprint keeps its money in ${mode.currency} and this entry is in ${input.currency}. ` +
        'Brain does not choose an exchange rate, and a figure that added the two would be a ' +
        'number nobody can use wearing a label that says it was checked.',
    );
  }

  // A payment the provider itself confirmed, rather than one a person typed.
  let providerFact = false;
  // Brain's own take-payment, confirmed by its receipt.
  let takenByBrain = false;
  // The provider reading the payment of one of this piece's invoices.
  let readOfInvoice = false;
  if (input.kind === 'CUSTOMER_PAYMENT') {
    const backing = input.confirmedEffectOperationId
      ? await getOperation(input.confirmedEffectOperationId)
      : null;
    const confirmed =
      backing !== null &&
      backing.state === 'SUCCEEDED' &&
      backing.projectId === input.projectId &&
      backing.namespace === COMMERCIAL_EFFECTS.ACCEPT_PAYMENT.namespace.name &&
      backing.resultRef !== null &&
      backing.resultRef === (input.verifiedReference ?? null) &&
      // and taken for this piece, by the correlation Brain composed at send
      (input.opportunityId == null ||
        (backing.correlationId ?? '').startsWith(`cash:${input.opportunityId}:`));
    const invoice = input.paidInvoiceId ? await getInvoice(input.paidInvoiceId) : null;
    const paidInvoice =
      invoice !== null &&
      invoice.projectId === input.projectId &&
      invoice.opportunityId === (input.opportunityId ?? null) &&
      invoice.providerInvoiceId !== null &&
      (invoice.state === 'ISSUED' || invoice.state === 'PAID' || invoice.state === 'SETTLED');
    const link = input.paidThroughLinkOperationId ? await getOperation(input.paidThroughLinkOperationId) : null;
    const paidThroughLink =
      link !== null &&
      link.state === 'SUCCEEDED' &&
      link.projectId === input.projectId &&
      link.namespace === PAYMENT_LINK_NAMESPACE.name &&
      link.resultRef !== null &&
      (input.verifiedReference ?? '').trim() !== '';
    providerFact = confirmed || paidInvoice || paidThroughLink;
    takenByBrain = confirmed && !paidInvoice;
    readOfInvoice = paidInvoice;
    if (!confirmed && !paidInvoice && !paidThroughLink) {
      // Recording money a person says arrived: Brain operated nothing to take it.
      const decision = await checkCommercialAuthority({
        projectId: input.projectId,
        action: 'ACCEPT_PAYMENT',
        ...actionContext({ principal: input.actorRef, performedBy: 'PERSON', amountCents: input.amountCents }),
      });
      if (!decision.ok) return refuse(decision.reason);
    }
  }

  if (input.opportunityId) {
    const opportunity = await getOpportunity(input.opportunityId);
    if (!opportunity || opportunity.projectId !== input.projectId) {
      return refuse('No opportunity with that id.');
    }
  }

  /*
   * Under the same lock as a commitment, because this is the other half of the
   * number one is checked against. A settlement landing between a commitment's
   * insert and its sum would make that sum true of neither moment.
   */
  /*
   * Agreed work, its release and a refund on an agreed deal each have exactly
   * one writer in the post-sale model (docs/POST-SALE.md), and the check is on
   * a server fact rather than the shape of a key the caller supplied: a key
   * prefix is a string anybody can type into `POST /cash/money`.
   */
  if (input.kind === 'PIPELINE_AGREED' || input.kind === 'PIPELINE_RELEASED') {
    const backing = await agreementBehind(input);
    if (!backing.ok) return refuse(backing.reason);
  }
  let refundOnlyOwedBack = false;
  if (input.kind === 'REFUND' && input.opportunityId && !input.confirmsRefund) {
    /*
     * On an agreed deal a refund belongs to the obligation it pays back. Where
     * no obligation exists and none can be declared — every agreement
     * released, or the piece no longer being performed — that route does not
     * exist, and refusing here would leave money owed back with no way to
     * record it being paid. It is bounded below under the lock either way.
     */
    const agreements = await agreementsFor(input.opportunityId);
    const piece = await getOpportunity(input.opportunityId);
    const performing = piece !== null && (piece.state === 'EXECUTING' || piece.state === 'DELIVERING');
    const obligationPossible =
      (await fulfillmentsForOpportunity(input.projectId, input.opportunityId)).length > 0 ||
      (performing && agreements.some((one) => one.state === 'AGREED'));
    // Where an obligation can carry it, this route still records money that
    // no obligation can: what is owed back on an agreement that never had
    // one — bounded, under the lock below, by exactly what is owed back.
    refundOnlyOwedBack = agreements.length > 0 && obligationPossible;
  }

  const written = await serializeCash(input.projectId, input.currency, async () => {
    const asOf = new Date().toISOString();
    // COST records money already spent, not a scheduled commitment. Keep an
    // exact replay of an existing row; recordMoney verifies its operation and
    // occurrence identity and never changes the original append-only receipt.
    if (input.kind === 'COST' && input.occurredAt !== undefined) {
      const occursAt = canonicalMoneyOccurrence(input.occurredAt);
      if (occursAt === null || (occursAt > asOf && !(await moneyEntryByKey(input.projectId, input.idempotencyKey)))) {
        return { ok: false as const, entry: null, replayed: false,
          reason: 'A cost must record money already spent at an unambiguous occurrence, not a scheduled spend.' };
      }
    }
    if (refundOnlyOwedBack && input.opportunityId && !(await moneyEntryByKey(input.projectId, input.idempotencyKey))) {
      const owedBack = await owedBackUnclaimedCents({
        projectId: input.projectId,
        opportunityId: input.opportunityId,
        currency: input.currency,
        asOf,
      });
      if (input.amountCents > owedBack) {
        return {
          ok: false as const,
          entry: null,
          replayed: false,
          reason:
            owedBack > 0
              ? `Only ${owedBack} cents is owed back on this piece outside any obligation, so a refund of ` +
                `${input.amountCents} is recorded on the obligation it pays back instead.`
              : 'No fresh owed-back refund room is established outside the obligation. Reconcile unresolved ' +
                'receipts or authorize the refund on the obligation, which bounds pending and unknown refunds.',
        };
      }
    }
    /*
     * A settlement is the money a payment became, never a second sale, and a
     * refund returns money that was paid — so neither may exceed what was paid
     * on this piece. Asked under the lock, and skipped for a replay, which is
     * the same entry again rather than more money.
     */
    if (
      (input.kind === 'SETTLEMENT' || input.kind === 'REFUND') &&
      !(await moneyEntryByKey(input.projectId, input.idempotencyKey))
    ) {
      // A refund still pending or unknown may already have left the account.
      const unresolved = input.opportunityId
        ? await unresolvedRefundCents({
            projectId: input.projectId,
            opportunityId: input.opportunityId,
            except: input.kind === 'REFUND' && input.confirmsRefund
              ? `${input.confirmsRefund.fulfillmentId}:${input.confirmsRefund.refundKey}`
              : null,
          })
        : 0;
      const scope = { projectId: input.projectId, opportunityId: input.opportunityId ?? null, currency: input.currency };
      let room: number;
      try {
        if (input.kind === 'SETTLEMENT') {
          const occursAt = canonicalMoneyOccurrence(input.occurredAt ?? asOf);
          const availableAt = input.fundsAvailableAt == null ? occursAt : canonicalMoneyOccurrence(input.fundsAvailableAt);
          if (occursAt === null || availableAt === null || availableAt > occursAt || occursAt > asOf) {
            return { ok: false as const, entry: null, replayed: false, reason: 'A settlement must name funds already available at its recorded occurrence.' };
          }
          room = await settlementAdmissionRoom({ ...scope, asOf, occursAt }) - unresolved;
        } else {
          // Retain the existing confirmed-refund reconciliation path, not a
          // new refund authorization. Manual rows use admitted payments.
          const totals = input.confirmsRefund
            ? await totalsByKind(scope)
            : await refundAdmissionTotals({ ...scope, asOf });
          room = Number(totals.CUSTOMER_PAYMENT ?? 0) - Number(totals.REFUND ?? 0) - unresolved;
        }
      } catch {
        return { ok: false as const, entry: null, replayed: false, reason: 'Money/refund reservations or payment receipt clocks are unresolved; reconcile the ledger before a fresh entry.' };
      }
      if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 ||
          !Number.isSafeInteger(room) || !Number.isSafeInteger(unresolved) || unresolved < 0) {
        return { ok: false as const, entry: null, replayed: false, reason: 'Money/refund reservations are unresolved; reconcile the ledger before a fresh entry.' };
      }
      if (input.amountCents > room) {
        return {
          ok: false as const,
          entry: null,
          replayed: false,
          reason:
            input.kind === 'SETTLEMENT'
              ? `Only ${Math.max(0, room)} cents paid on this piece has not settled, and this settlement is ` +
                `for ${input.amountCents}. A settlement is a payment becoming usable, never a second sale — ` +
                'reconcile the payment and refunds first.'
              : `Only ${Math.max(0, room)} cents paid on this piece is not already refunded or in a ` +
                `refund still unresolved, so a refund of ${input.amountCents} would return money that ` +
                'never arrived — or that may already have gone back.',
        };
      }
    }
    /*
     * A payment on an agreed deal is never more than was agreed. One payment
     * can reach the ledger two ways — read from the provider under its own
     * reference, and recorded by a person under whatever reference they had —
     * and the reference check in `recordMoney` cannot see that two different
     * references are one payment. Counted twice it would inflate everything
     * read from it: what may be settled, what may be refunded, and the
     * contribution. So the total is held to the live agreements, and the second
     * reading is refused naming the likely cause rather than recorded.
     */
    let paysInvoice: Awaited<ReturnType<typeof getInvoice>> = null;
    if (
      input.kind === 'CUSTOMER_PAYMENT' &&
      input.opportunityId &&
      !(await moneyEntryByKey(input.projectId, input.idempotencyKey))
    ) {
      if (input.paidInvoiceId) {
        /*
         * The provider's reading of an invoice a person already attributed a
         * payment to is that payment, not a second one: the person said so
         * under this same lock, and this read arrives after.
         */
        const current = await getInvoice(input.paidInvoiceId);
        if (current?.paymentEntryId && !input.besideBrainCharge) {
          const existing = await getMoneyEntry(current.paymentEntryId);
          if (existing) return { ok: true as const, entry: existing, replayed: true, reason: 'This payment is already recorded against that invoice.' };
        }
        if (current && current.state === 'ISSUED') paysInvoice = current;
      }
      if (!providerFact) {
        const unpaid = (
          await listInvoices({ projectId: input.projectId, opportunityId: input.opportunityId, states: ['ISSUED'] })
        ).filter((one) => !one.paymentEntryId && one.currency === input.currency);
        // Drafted (not sent yet) or of unknown outcome (may be live): money
        // recorded by hand beside one could be the same money it bills.
        const pending = (
          await listInvoices({ projectId: input.projectId, opportunityId: input.opportunityId, states: ['DRAFTED', 'UNCERTAIN'] })
        ).filter((one) => one.currency === input.currency);
        const applies = input.appliesTo ?? null;
        if ((unpaid.length > 0 || pending.length > 0) && applies === null) {
          return {
            ok: false as const,
            entry: null,
            replayed: false,
            reason:
              `This piece has ${unpaid.length + pending.length === 1 ? 'an invoice' : `${unpaid.length + pending.length} invoices`} ` +
              'issued, drafted or of unknown outcome and not yet paid. Say whether this payment pays an issued ' +
              'one or arrived outside every invoice — Brain cannot tell a payment you record by hand from the ' +
              'provider later reporting the same money.',
          };
        }
        if (applies !== null && applies !== 'OUTSIDE_INVOICES') {
          const target = unpaid.find((one) => one.id === applies.invoiceId) ?? null;
          if (!target) {
            return { ok: false as const, entry: null, replayed: false, reason: 'That is not an unpaid issued invoice on this piece.' };
          }
          if (target.amountCents !== input.amountCents) {
            return {
              ok: false as const,
              entry: null,
              replayed: false,
              reason: `That invoice is for ${target.amountCents} cents and this payment is ${input.amountCents}. Record a payment against it only for its whole amount.`,
            };
          }
          paysInvoice = target;
        }
      }
      if (takenByBrain && !paysInvoice) {
        /*
         * Brain charged what was owed; where exactly one unpaid issued invoice
         * is for that amount, it is that invoice's payment. Left unnamed, the
         * money would read as paid outside every invoice and the next
         * agreement would never be billed.
         */
        const matching = (
          await listInvoices({ projectId: input.projectId, opportunityId: input.opportunityId, states: ['ISSUED'] })
        ).filter((one) => !one.paymentEntryId && one.currency === input.currency && one.amountCents === input.amountCents);
        if (matching.length === 1) paysInvoice = matching[0]!;
      }
    }
    /*
     * The cap is on what a person types. A payment the provider confirmed is
     * money that arrived, and refusing it would leave real money unrecorded
     * and its invoice unable to settle; an overpayment is then visible as one.
     */
    // A second charge of an invoice Brain's charge already paid is checked by
    // reference before it gets here; an unrelated hand payment is not a reason
    // to refuse money the provider holds.
    const unattributed =
      input.kind === 'CUSTOMER_PAYMENT' && input.opportunityId && readOfInvoice && !input.besideBrainCharge
        ? await unattributedPersonPayments(input.opportunityId, input.currency)
        : [];
    if (
      input.kind === 'CUSTOMER_PAYMENT' &&
      input.opportunityId &&
      (!providerFact || unattributed.length > 0) &&
      !takenByBrain &&
      !(await moneyEntryByKey(input.projectId, input.idempotencyKey))
    ) {
      const live = (await agreementsFor(input.opportunityId)).filter(
        (one) => one.state === 'AGREED' && one.currency === input.currency,
      );
      if (live.length > 0) {
        const agreed = live.reduce((sum, one) => sum + one.amountCents, 0);
        // Payments toward the live agreements, net of refunds that repaid
        // them — the reading `journey/position.ts` uses, never a copy of it.
        const paid = (
          await owedBackReading({
            projectId: input.projectId,
            opportunityId: input.opportunityId,
            currency: input.currency,
          })
        ).creditedNetCents;
        if (paid + input.amountCents > agreed && readOfInvoice) {
          /*
           * A person recorded money nobody tied to an invoice, and the
           * provider now reads a payment that would take the piece past what
           * was agreed: most likely the same money twice. Not recorded until a
           * person says which — `attributePayment` is that answer.
           */
          return {
            ok: false as const,
            entry: null,
            replayed: false,
            reason:
              `The provider reads ${input.amountCents} cents paid on this invoice, and a payment recorded by hand ` +
              `(${unattributed.map((one) => one.id).join(', ')}) is not tied to any invoice. If it is this ` +
              'invoice\'s payment, attribute it to the invoice; otherwise record the agreement the extra money is for.',
          };
        }
        if (paid + input.amountCents > agreed) {
          return {
            ok: false as const,
            entry: null,
            replayed: false,
            reason:
              `${paid} cents is already recorded as paid against ${agreed} agreed, so ${input.amountCents} more ` +
              'would be more than the buyer agreed to pay. If this is the same money recorded another way ' +
              '(a provider-read invoice payment and a manual entry), it is already counted; if the buyer ' +
              'really paid more, record the agreement for it first.',
          };
        }
      }
    }
    if (input.kind === 'COMMITMENT_PAID' && !(await moneyEntryByKey(input.projectId, input.idempotencyKey))) {
      const proof = input.confirmsSupplierPayment;
      const closeRef = input.verifiedReference?.trim();
      const badClosure = (reason: string) => ({ ok: false as const, entry: null, replayed: false, reason });
      if (!proof || !closeRef) return badClosure('A paid commitment needs the matched supplier payment and COST receipt; record the payment on its obligation.');
      const fulfillment = await getFulfillment(proof.fulfillmentId);
      const agreement = fulfillment ? await getAgreement(fulfillment.agreementId) : null;
      const cost = await moneyEntryByKey(input.projectId, proof.costLedgerKey);
      const prefix = `fulfillment-cost:${proof.fulfillmentId}:`;
      const occurred = canonicalMoneyOccurrence(cost?.occurredAt);
      const knownAt = canonicalMoneyOccurrence(cost?.createdAt);
      const closureAt = canonicalMoneyOccurrence(input.occurredAt ?? asOf);
      if (!fulfillment || fulfillment.projectId !== input.projectId || fulfillment.kind !== 'SUPPLIER' ||
          !agreement || agreement.projectId !== input.projectId || agreement.opportunityId !== input.opportunityId ||
          agreement.currency !== input.currency || !proof.costLedgerKey.startsWith(prefix + 'SUPPLIER_PAYMENT:') ||
          input.idempotencyKey !== proof.costLedgerKey + ':closes' ||
          !cost || cost.kind !== 'COST' || cost.projectId !== input.projectId ||
          cost.opportunityId !== input.opportunityId || cost.currency !== input.currency ||
          cost.verifiedReference?.trim() !== closeRef ||
          occurred === null || knownAt === null || closureAt === null || occurred > closureAt || closureAt > asOf || knownAt > asOf ||
          !Number.isSafeInteger(cost.amountCents) || !Number.isSafeInteger(input.amountCents) ||
          input.amountCents <= 0 || input.amountCents > cost.amountCents) {
        return badClosure('The supplier closure does not match an admitted cost on this exact obligation.');
      }
      const scope = { projectId: input.projectId, opportunityId: input.opportunityId ?? null, currency: input.currency, asOf };
      let owed: number;
      try {
        owed = Math.min(await commitmentReleaseRoom(scope), await commitmentReleaseRoom({ ...scope, keyPrefix: prefix }));
      } catch {
        return badClosure('Supplier liability receipt amounts or clocks are unresolved; reconcile before closing.');
      }
      if (input.amountCents > owed) return badClosure('This payment would close more than the currently admitted supplier liability.');
    }
    if (input.kind === 'COMMITMENT_RELEASED' && !(await moneyEntryByKey(input.projectId, input.idempotencyKey))) {
      const owed = await commitmentReleaseRoom({
        projectId: input.projectId,
        opportunityId: input.opportunityId ?? null,
        currency: input.currency,
        asOf,
      });
      if (input.amountCents > owed) {
        return {
          ok: false as const,
          entry: null,
          replayed: false,
          reason: `Only ${Math.max(0, owed)} cents is owed, so ${input.amountCents} cannot stop being owed.`,
        };
      }
    }
    const recorded = await recordMoney({
      projectId: input.projectId,
      opportunityId: input.opportunityId ?? null,
      commitmentId: input.commitmentId ?? null,
      kind: input.kind,
      amountCents: input.amountCents,
      currency: input.currency,
      verifiedReference: input.verifiedReference ?? null,
      fundsAvailableAt: input.fundsAvailableAt ?? null,
      occurredAt: input.occurredAt,
      note: input.note ?? null,
      recordedBy: input.actorRef,
      idempotencyKey: input.idempotencyKey,
    });
    /*
     * Money that paid no invoice may overtake an invoice still only drafted;
     * that draft is voided now, under the same lock, rather than sent later
     * to a buyer who has already paid.
     */
    if (
      recorded.ok &&
      recorded.entry &&
      !recorded.replayed &&
      !paysInvoice &&
      input.kind === 'CUSTOMER_PAYMENT' &&
      input.opportunityId
    ) {
      await voidUncoveredDrafts({
        projectId: input.projectId,
        opportunityId: input.opportunityId,
        currency: input.currency,
        because: `Paid another way (${recorded.entry.id}) before it was sent; voided rather than billed twice.`,
      });
      /*
       * An invoice whose issue is unknown may already be with the buyer, and
       * this money may be its payment. Brain cannot void what it cannot see,
       * so a person is asked to check; if it did reach the buyer and they pay
       * it, the provider's read is held beside this unattributed payment until
       * a person ties the two (`attributePayment`).
       */
      for (const unknown of await listInvoices({
        projectId: input.projectId,
        opportunityId: input.opportunityId,
        states: ['UNCERTAIN'],
      })) {
        await raiseNeed({
          projectId: input.projectId,
          opportunityId: input.opportunityId,
          actorRef: 'BRAIN',
          blockedAction: `Void invoice ${unknown.id} if it reached the buyer`,
          whyItMatters:
            'A payment was recorded outside every invoice while this invoice’s outcome is unknown. If it was ' +
            'issued, the buyer can be billed for money they have already paid.',
          recommendedPath: `Search the provider for metadata brain_invoice=${unknown.id}; void it there if it exists.`,
          setupEffort: 'A few minutes.',
          nextStep: `Look up invoice ${unknown.id} at the provider.`,
          completionCondition: 'The invoice is void at the provider, or it was never created.',
          blocksState: null,
          requestKey: `void-if-issued:${unknown.id}`,
        });
      }
    }
    /*
     * The invoice names the entry in the same transaction, so a later reading
     * of the same money — by a person or by the provider — finds it paid.
     */
    if (recorded.ok && recorded.entry && !recorded.replayed && paysInvoice &&
        invoicePaymentAdmitted(recorded.entry, paysInvoice, new Date().toISOString())) {
      const marked = await moveInvoice({
        id: paysInvoice.id,
        from: 'ISSUED',
        to: 'PAID',
        patch: {
          paymentEntryId: recorded.entry.id,
          paidAt: recorded.entry.occurredAt,
          ...(readOfInvoice
            ? { providerStatus: 'paid', stateReason: null }
            : { stateReason: takenByBrain ? 'Paid through Brain’s own payment, not this invoice’s page.' : 'Paid outside the provider; recorded by a person.' }),
        },
      });
      if (marked && !readOfInvoice) {
        /*
         * Paid some other way, so the invoice itself is still open at the
         * provider and the buyer can be asked for the money again.
         */
        await raiseNeed({
          projectId: input.projectId,
          opportunityId: input.opportunityId ?? null,
          actorRef: 'BRAIN',
          blockedAction: `Void invoice ${paysInvoice.id} at the provider`,
          whyItMatters:
            'It was paid outside the invoice, and the provider still holds it open: the buyer can be chased ' +
            'for, or pay, the same amount again.',
          recommendedPath: 'Void or mark the invoice paid at the invoicing provider.',
          setupEffort: 'A minute.',
          nextStep: `Close ${paysInvoice.providerInvoiceId ?? paysInvoice.id} at the provider.`,
          completionCondition: 'The provider no longer holds the invoice open.',
          blocksState: null,
          requestKey: `void-paid-elsewhere:${paysInvoice.id}`,
        });
      }
    }
    return recorded;
  });
  if (!written.ok || !written.entry) return refuse(written.reason);

  if (!written.replayed) {
    await recordCashEvent({
      projectId: input.projectId,
      opportunityId: input.opportunityId ?? null,
      kind: 'CASH_MONEY_RECORDED',
      actorRef: input.actorRef,
      summary: `${input.kind} of ${input.amountCents} cents.`,
      detail: { kind: input.kind, amountCents: input.amountCents, entryId: written.entry.id },
    });
  }

  return {
    ok: true,
    value: written.entry,
    message: written.replayed ? 'This entry was already recorded.' : 'Recorded.',
  };
}

/**
 * The spend happened: the hold becomes history **and** the cost is recorded.
 *
 * These are one operation and were two, which is the defect this exists to
 * close. `settleCommitment` alone moved a row out of `HELD` and wrote nothing
 * else, so a $400 hold against $1,000 of capital took deployable cash from $600
 * back to $1,000 — the account was told it had the money it had just spent.
 *
 * Both writes are in one transaction, so there is no state in which the hold is
 * gone and the cost is missing. The cost's key is derived from the commitment
 * rather than supplied, so a retried settlement writes one cost.
 *
 * A partial spend is expressible rather than rounded: `spentCents` is what
 * actually left, the remainder stops being held, and settling for more than was
 * held is refused — more than was held is a new commitment, not this one.
 */
export async function settleSpend(input: {
  commitmentId: string;
  spentCents: number;
  actorRef: string;
  note?: string | null;
}): Promise<Outcome<CashCommitment>> {
  const commitment = await getCommitment(input.commitmentId);
  if (!commitment) return refuse('No commitment with that id.');
  if (commitment.state !== 'HELD') {
    return refuse(`That commitment is already ${commitment.state.toLowerCase()}.`);
  }
  const spent = Math.trunc(input.spentCents);
  if (!Number.isFinite(spent) || spent < 0) {
    return refuse('What was spent is a whole number of cents, and not negative.');
  }
  if (spent > commitment.amountCents) {
    return refuse(
      `This commitment held ${commitment.amountCents} cents and you are settling ${spent}. ` +
        'A settlement spends what was held or less; more than that is a new commitment.',
    );
  }

  /*
   * Serialized against every other cash decision on this project.
   *
   * A settlement releases the unspent part of a hold and writes a cost, so it
   * moves deployable cash in both directions at once — and a commitment
   * deciding whether it fits must not do its arithmetic across a settlement
   * that is half-applied. The lock is the same row `commit()` takes, because
   * two mechanisms guarding one number is how they come to disagree about it.
   */
  const settled = await serializeCash(commitment.projectId, commitment.currency, async () => {
    if (!(await settleCommitment(commitment.id, spent))) return false;
    if (spent > 0) {
      const written = await recordMoney({
        projectId: commitment.projectId,
        opportunityId: commitment.opportunityId,
        commitmentId: commitment.id,
        kind: 'COST',
        amountCents: spent,
        currency: commitment.currency,
        note: input.note ?? commitment.purpose,
        recordedBy: input.actorRef,
        // Derived from the commitment rather than supplied, so a retried
        // settlement can never write a second cost.
        idempotencyKey: `settle:${commitment.id}`,
      });
      if (!written.ok) {
        // The cost could not be written, so the hold must not be released
        // either. Abandoning the transaction is what keeps the two together.
        throw new Error(`the settlement cost could not be recorded: ${written.reason}`);
      }
    }
    return true;
  });
  if (!settled) return refuse(`That commitment is already ${commitment.state.toLowerCase()}.`);

  await recordCashEvent({
    projectId: commitment.projectId,
    opportunityId: commitment.opportunityId,
    kind: 'CASH_COMMITMENT_SETTLED',
    actorRef: input.actorRef,
    summary: `${spent} of ${commitment.amountCents} cents committed were spent.`,
    detail: { commitmentId: commitment.id, spentCents: spent, heldCents: commitment.amountCents },
  });

  const after = await getCommitment(commitment.id);
  return {
    ok: true,
    value: after!,
    message:
      spent === commitment.amountCents
        ? 'Settled. The money is out and the hold is history.'
        : `Settled at ${spent} cents. The unspent ${commitment.amountCents - spent} is deployable again.`,
  };
}

/** The grant in force, for a caller that needs its ceilings. */
export async function authorityFor(projectId: string) {
  const mode = await getCashMode(projectId);
  const authority = await liveAuthority(projectId);
  return { mode, authority };
}


/**
 * The answer to a provider payment held beside an unattributed hand entry: the
 * person says the entry they recorded *is* that invoice's payment. The invoice
 * then names it, so the provider's reading of the same money writes nothing.
 * Whole amounts only, one piece, one currency, under the cash lock.
 */
export async function attributePayment(input: {
  projectId: string;
  opportunityId: string;
  entryId: string;
  invoiceId: string;
  actorRef: string;
}): Promise<Outcome<{ invoiceId: string; entryId: string }>> {
  const mode = await getCashMode(input.projectId);
  if (!mode) return refuse('Cash Mode has not been activated for this project.');
  const done = await serializeCash(input.projectId, mode.currency, async () => {
    const entry = await getMoneyEntry(input.entryId);
    const invoice = await getInvoice(input.invoiceId);
    if (!entry || entry.kind !== 'CUSTOMER_PAYMENT' || entry.opportunityId !== input.opportunityId || entry.projectId !== input.projectId) {
      return 'No payment with that id on this piece.';
    }
    if (!invoice || invoice.projectId !== input.projectId || invoice.opportunityId !== input.opportunityId ||
        invoice.currency !== mode.currency || invoice.state !== 'ISSUED' || invoice.paymentEntryId) {
      return 'That is not an unpaid issued invoice on this piece.';
    }
    if (!(await unattributedPersonPayments(input.opportunityId, invoice.currency)).some((one) => one.id === entry.id)) {
      return 'That payment is already tied to an invoice, or was not recorded by a person.';
    }
    if (entry.amountCents !== invoice.amountCents || entry.currency !== invoice.currency) {
      return `That payment is ${entry.amountCents} ${entry.currency} and the invoice is ${invoice.amountCents} ${invoice.currency}.`;
    }
    if (!invoicePaymentAdmitted(entry, invoice, new Date().toISOString())) {
      return 'That payment receipt is not admitted at this decision time; reconcile its recorded and occurrence timestamps before attributing it.';
    }
    const moved = await moveInvoice({
      id: invoice.id,
      from: 'ISSUED',
      to: 'PAID',
      patch: { paymentEntryId: entry.id, paidAt: entry.occurredAt, stateReason: 'A person attributed a recorded payment to it.' },
    });
    if (!moved) return 'The invoice moved while this was being decided; read it again.';
    await recordCashEvent({
      projectId: input.projectId,
      opportunityId: input.opportunityId,
      kind: 'CASH_MONEY_RECORDED',
      actorRef: input.actorRef,
      summary: `Payment ${input.entryId} attributed to invoice ${input.invoiceId}.`,
      detail: { entryId: input.entryId, invoiceId: input.invoiceId },
    });
    return null;
  });
  if (done) return refuse(done);
  return { ok: true, value: { invoiceId: input.invoiceId, entryId: input.entryId }, message: 'Attributed.' };
}
