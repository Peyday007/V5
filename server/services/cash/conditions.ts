/**
 * What settles each kind of need, read rather than taken on somebody's word.
 *
 * `closeNeed` used to accept any non-empty sentence, so "done" resolved a need
 * whose capability was still missing and the piece it blocked went back to
 * waiting on something that had not happened. The condition is checkable for
 * exactly the needs Brain raised — it wrote the key, so it knows what to read —
 * and `null` for anything else, which is what makes an authorized manual
 * substitute the honest route rather than a loophole.
 *
 * **It lives in its own module because being registered was the bug.** It was
 * an injected reader wired by a side effect of importing `operate.ts`, on the
 * reasoning that the readings live in modules that import `needs.ts` and a
 * cycle between them is a load-order bug waiting to be found by whichever file
 * loads first. The reasoning was right about cycles and wrong about this one:
 * what settles a condition is `capabilities.ts`, `card.ts` and
 * `cashPortfolio.ts`, and none of the three imports `needs.ts` — so there was
 * never a cycle to break here. The only thing actually crossing was
 * `questionKey`, which lived in `answers.ts`, and which is a string builder
 * rather than a reading.
 *
 * What the injection cost was real. `operate.ts` is imported by exactly one
 * module in the whole server, the Russell tick — so the route a person's
 * browser calls to close a need reached `closeNeed` with the **default**
 * reader in any process that had not also loaded the loop. The default is
 * "nothing here can check this", and that path records the person's word as a
 * `PERSON_SUBSTITUTE` rather than refusing: a person pressing *Mark this done*
 * with "Done." would have resolved a need whose capability was still missing,
 * which is exactly what `verified_by` exists to prevent. It was found by
 * driving the screen against the real routes; every service test passed,
 * because they import `operate.ts`.
 *
 * So it is a plain function now. There is nothing to register and nothing to
 * forget.
 */
import { getOpportunity } from '../../repos/cashPortfolio.ts';
import { fulfillmentEvents, fulfillmentForAgreement, getFulfillment } from '../../repos/cashFulfillment.ts';
import { getAgreement } from '../../repos/cashJourney.ts';
import { readCapability } from './capabilities.ts';
import { evidenceCard } from './card.ts';
import { NEED_RESEARCHABLE_ENGINE_FIELDS } from './engineCard.ts';
import { cardFact } from '../../repos/cashCardFacts.ts';
import { getOperation } from '../../repos/idempotency.ts';
import { actionsFor } from '../../repos/cashActions.ts';
import type { CashNeed } from '../../domain/types.ts';

export interface NeedVerification {
  /** Whether the condition this need named actually holds now. */
  holds: boolean;
  /** What Brain read to decide, in the words a person is owed. */
  reading: string;
}

/**
 * The key a discoverable blank is raised under.
 *
 * `question:` rather than `capability:` because the two are answered by
 * different things, and `startDependentWork` reads exactly that prefix to
 * decide what research can settle. A missing payer is a fact somebody could
 * look up; a missing payment processor is an integration, and captured ideas
 * about integrations are questions nobody can research.
 *
 * Rebuilt per field rather than parsed apart: Brain wrote it, so the field it
 * names is found by constructing the key again and comparing, and nothing
 * anywhere infers from prose which blank a need was raised for.
 */
export function questionKey(opportunityId: string, field: string): string {
  return `question:${opportunityId}:${field}`;
}

/** A quantity's name reduced to the characters a key may carry: lower case, letters and digits joined by '-'. */
export function quantitySlug(quantity: string): string {
  return quantity.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'quantity';
}

/**
 * The question a plan revision's own ESTIMATE raises on its opening: the field the answer lands on, and the exact
 * quantity the revision estimates. Distinct from `questionKey` because the field may already hold a broader fact that
 * does not establish this quantity (production, 2026-12-01: the selected postcard edition's price and route homes were
 * estimates while the card held a US-wide price and a county buyer count, so the field question was never raised).
 * The field stays the last segment, so every reader that takes the field from the key still finds it.
 */
export function estimateQuestionKey(opportunityId: string, field: string, quantity: string): string {
  return `question:${opportunityId}:estimate=${quantitySlug(quantity)}:${field}`;
}

/** The field an estimate question was raised for, rebuilt from its key and compared, never inferred from prose. */
export function estimateQuestionField(opportunityId: string, requestKey: string): string | null {
  const m = /^question:[^:]+:estimate=([a-z0-9-]+):([A-Za-z0-9_]+)$/.exec(requestKey);
  if (!m) return null;
  return estimateQuestionKey(opportunityId, m[2]!, m[1]!) === requestKey ? m[2]! : null;
}

/**
 * Does this need's completion condition actually hold?
 *
 * `null` is a third answer and not a pass: it means Brain has no way to check
 * this particular condition, which is what makes an authorized manual
 * substitute the honest route rather than a loophole. "We could not tell" must
 * never read the same as "we checked".
 */
export async function readNeedCondition(need: CashNeed): Promise<NeedVerification | null> {
  if (!need.requestKey) return null;

  if (need.requestKey.startsWith('capability:')) {
    const capabilityId = need.requestKey.slice(need.requestKey.lastIndexOf(':') + 1);
    const reading = await readCapability(capabilityId);
    return {
      holds: reading.state === 'PRESENT',
      reading:
        reading.state === 'PRESENT'
          ? `${reading.id} reads PRESENT.`
          : `${reading.id} still reads ${reading.state}.`,
    };
  }

  if (need.requestKey.startsWith('question:') && need.opportunityId) {
    // The field may already hold a broader fact; only research that establishes this exact quantity settles it.
    if (estimateQuestionField(need.opportunityId, need.requestKey)) return null;
    const opportunity = await getOpportunity(need.opportunityId);
    if (!opportunity) return null;
    for (const field of evidenceCard(opportunity).fields) {
      if (questionKey(need.opportunityId, field.key) !== need.requestKey) continue;
      return {
        holds: field.value !== null,
        reading:
          field.value !== null
            ? `The ${field.label.toLowerCase()} is on the card.`
            : `The ${field.label.toLowerCase()} is still blank.`,
      };
    }
    for (const key of NEED_RESEARCHABLE_ENGINE_FIELDS) {
      if (questionKey(need.opportunityId, key) !== need.requestKey) continue;
      const fact = await cardFact(need.opportunityId, key);
      /*
       * A research question is answered by a source or a person, never by
       * Brain's own proposal. Production, 2026-10-29: the goal's path questions
       * on time to cash, capital and revenue were each settled the instant they
       * were raised by a RECOMMENDATION already on the card, re-raised on the
       * next reading because the plan still read the field as a guess, and
       * settled again — 86 times for one field — while nothing was researched.
       */
      const answered = Boolean(fact && fact.value !== null && fact.kind !== 'RECOMMENDATION');
      return {
        holds: answered,
        reading: answered
          ? `The ${key} is on the card.`
          : fact
            ? `The ${key} is only Brain's own estimate; nothing has established it yet.`
            : `The ${key} is still blank.`,
      };
    }
    return null;
  }

  /*
   * The two needs a commercial effect raises (`perform.ts`). Brain wrote both
   * keys, so the operation is read back by id rather than by anything typed.
   * An unknown outcome is settled the moment the operation stops being
   * UNCERTAIN — by reconciliation or by a person — and a refusal is answered
   * once the same action is on the record after it, by whoever did it.
   */
  if (need.requestKey.startsWith('effect-uncertain:')) {
    const operationId = need.requestKey.slice(need.requestKey.lastIndexOf(':') + 1);
    const operation = await getOperation(operationId);
    if (!operation) return null;
    return {
      holds: operation.state !== 'UNCERTAIN',
      reading:
        operation.state === 'UNCERTAIN'
          ? 'The outcome of that attempt is still unknown.'
          : `That attempt is now ${operation.state.toLowerCase()}.`,
    };
  }

  if (need.requestKey.startsWith('effect-failed:') && need.opportunityId) {
    const [, , action, operationId] = need.requestKey.split(':');
    if (!action || !operationId) return null;
    const operation = await getOperation(operationId);
    if (!operation) return null;
    const since = operation.completedAt ?? operation.updatedAt;
    const later = (await actionsFor(need.opportunityId)).some(
      (one) => one.action === action && one.createdAt >= since,
    );
    return {
      holds: later,
      reading: later
        ? `A ${action} is on the record after the refusal.`
        : `No ${action} has been recorded since the refusal.`,
    };
  }

  /*
   * A confirmed effect recorded against a piece it no longer fitted
   * (`recordConfirmedEffect`). A contact on a piece that stayed READY is
   * answered once execution has begun — by Brain from the recorded contact,
   * or by anybody. What an invoice or a payment means for a piece that has
   * since been archived is a person's judgement, so that one has no reading.
   */
  if (need.requestKey.startsWith('effect-unapplied:') && need.opportunityId) {
    const [, , action] = need.requestKey.split(':');
    if (action !== 'CONTACT_BUYER') return null;
    const opportunity = await getOpportunity(need.opportunityId);
    if (!opportunity) return null;
    const begun = ['EXECUTING', 'DELIVERING', 'COLLECTED'].includes(opportunity.state);
    return {
      holds: begun,
      reading: begun
        ? `Execution has begun: this is ${opportunity.state.toLowerCase()}.`
        : `This is still ${opportunity.state.toLowerCase()}.`,
    };
  }

  /* A confirmed effect no grant could be named for: settled once its receipt is recorded. */
  if (need.requestKey.startsWith('effect-unattributed:') && need.opportunityId) {
    const operationId = need.requestKey.slice(need.requestKey.lastIndexOf(':') + 1);
    const operation = await getOperation(operationId);
    if (!operation?.resultRef) return null;
    if (operation.projectId !== need.projectId || operation.state !== 'SUCCEEDED') {
      return { holds: false, reading: 'The confirmed operation is not established for this project.' };
    }
    const correlation = operation.correlationId?.split(':');
    const commercial = correlation?.[0] === 'cash' ? correlation : null;
    if (commercial && commercial[1] !== need.opportunityId) {
      return { holds: false, reading: 'The confirmed operation is not established for this opportunity.' };
    }
    const receipt = operation.resultRef;
    const recorded = (await actionsFor(need.opportunityId)).some((one) =>
      one.projectId === need.projectId && one.opportunityId === need.opportunityId &&
      one.reference === receipt && (!commercial || one.action === commercial[2]));
    return {
      holds: recorded,
      reading: recorded
        ? `An action carrying ${receipt} is on the record.`
        : `Nothing carrying ${receipt} is on the record yet.`,
    };
  }

  if (need.requestKey.startsWith('fulfillment:')) return readFulfillmentCondition(need);

  return null;
}

/**
 * The conditions `journey/fulfillment.ts` raises, read from the rows they
 * name — never from what somebody typed when closing the need. Read from the
 * repositories rather than through that service, because it raises needs and
 * `needs.ts` reads this module: going through it would be the import cycle
 * this file's header already explains.
 */
async function readFulfillmentCondition(need: CashNeed): Promise<NeedVerification | null> {
  const parts = need.requestKey!.split(':');
  const what = parts[1];
  if (what === 'requirement') {
    const agreement = await getAgreement(parts[2] ?? '');
    if (!agreement) return null;
    const declared = await fulfillmentForAgreement(agreement.id);
    const settled = declared !== null || agreement.state === 'RELEASED';
    return {
      holds: settled,
      reading: declared
        ? 'A fulfillment is declared for this agreement.'
        : agreement.state === 'RELEASED'
          ? 'The agreement was released, so nothing is owed to fulfil.'
          : 'Nothing says how this agreement is fulfilled yet.',
    };
  }
  const fulfillment = await getFulfillment(parts[2] ?? '');
  if (!fulfillment) return null;
  if (what === 'work') {
    return {
      holds: Boolean(fulfillment.workCreatedAt),
      reading: fulfillment.workCreatedAt
        ? `Work exists for this obligation${fulfillment.workRef ? ` (${fulfillment.workRef})` : ''}.`
        : 'No work exists for this obligation yet.',
    };
  }
  const events = await fulfillmentEvents(fulfillment.id);
  const outcomeOf = (refundKey: string) =>
    events.find((one) => one.refundKey === refundKey && (one.kind === 'REFUND_CONFIRMED' || one.kind === 'REFUND_FAILED'));
  if (what === 'refund' || what === 'refund-unknown') {
    const refundKey = parts[3] ?? '';
    const settled = outcomeOf(refundKey);
    return {
      holds: Boolean(settled),
      reading: settled
        ? `Refund ${refundKey} is ${settled.kind === 'REFUND_CONFIRMED' ? 'confirmed' : 'recorded as not sent'}.`
        : `Refund ${refundKey} is not resolved yet.`,
    };
  }
  if (what === 'refund-decision') {
    // A refund that later failed returned nothing, so it does not answer what
    // the buyer is owed.
    const standing = events.some(
      (one) => one.kind === 'REFUND_AUTHORIZED' && outcomeOf(one.refundKey ?? '')?.kind !== 'REFUND_FAILED',
    );
    return {
      holds: standing,
      reading: standing ? 'A refund is authorized and has not failed.' : 'No standing refund has been authorized.',
    };
  }
  return null;
}
