/**
 * What a commercial test actually taught, and what several of them amount to.
 *
 * Two halves, kept apart on purpose:
 *
 *   - `recordOutcomes` writes one `cash_outcomes` row per measured fact about
 *     one deal, each carrying the rows it was read from. Every value is a
 *     difference between two recorded timestamps, a figure off the ledger, or
 *     a closed-vocabulary reading of an observation — never a sentence Brain
 *     composed about what it thinks happened. Keyed per fact, so the tick can
 *     ask every pass and writes each one once; nothing is updated or deleted.
 *   - `cashOutcomeLessons` groups them on the read path by mechanism and
 *     channel with the sample size beside every figure. One result is reported
 *     as one result — `anecdote: true` below `LESSON_MIN_SAMPLE` — and a lesson
 *     remains descriptive context. Until there is a mature, eligible unique
 *     cohort, action counts do not supply an economic sample or a rate.
 */
import { createHash } from 'node:crypto';
import { actionsFor } from '../../../repos/cashActions.ts';
import { insertOutcome, observationsFor, outcomesFor } from '../../../repos/cashJourney.ts';
import { listMoneyEntries } from '../../../repos/cashLedger.ts';
import { dealPosition } from './position.ts';
import { contactOfferVersions } from '../effects.ts';
import { composeBuyerMessage } from '../outreach.ts';
import { offerVersion } from '../perform.ts';
import type { CashOpportunity } from '../../../domain/types.ts';
import { isProviderInterestLabel, observationContact, type CashObservation, type CashOutcome, type OutcomeKind } from '../../../domain/cashJourney.ts';
import { asReason, reasonBinds, reasonClass, type GoalConditions, type OutcomeReason } from '../../../domain/cashOutcomeReasons.ts';

/** Below this many observations a figure is an anecdote, and says so. */
export const LESSON_MIN_SAMPLE = 3;

/**
 * Unique visitors an inbound offer's own page needs before its money-committed
 * count is read as that offer's measured conversion. The method it comes from
 * (the landing-page smoke test, Kromatic, The Real Startup Book section 4.4.8)
 * puts the floor for even a directional read at about 200 unique visitors;
 * below it, one deposit from three visitors is an anecdote, not a rate. It is
 * deliberately not LESSON_MIN_SAMPLE: that floor separates a pattern in Brain's
 * own outreach record from a single result, and says nothing about how many
 * visitors a conversion rate needs.
 */
export const INBOUND_MIN_VISITORS = 200;

const TERMINAL = new Set(['COLLECTED', 'DECLINED', 'ARCHIVED']);

function ms(from: string, to: string): number {
  return Math.max(0, new Date(to).getTime() - new Date(from).getTime());
}

type ContactResult = { kind: 'BUYER_REPLIED' | 'CONTACT_UNDELIVERABLE'; evidence: string[] };

/** The current contact reading from immutable observations, not the first
 * outcome the journey happened to write. A reply/decline/counter/acceptance is
 * a response signal only, not agreement or payment. Legacy silence and
 * mutable mailbox labels do not establish either exposure or response. A
 * delivery failure conflicting with a response on the same action remains
 * unresolved. This is still an ACTION-level diagnostic, not a buyer cohort.
 */
function contactResult<C extends { id: string; createdAt: string }>(
  contact: C, contacts: readonly C[], observations: readonly CashObservation[],
): ContactResult | null {
  const bound = observations.filter((one) =>
    one.kind !== 'BUYER_SILENT' && !isProviderInterestLabel(one)
    && observationContact(one, contacts)?.id === contact.id);
  const failure = bound.some((one) => one.kind === 'CONTACT_UNDELIVERABLE');
  const reply = bound.some((one) => ['BUYER_REPLIED','BUYER_ACCEPTED','BUYER_COUNTERED','BUYER_DECLINED'].includes(one.kind));
  if (failure === reply) return null; // neither, or contradictory
  return { kind: failure ? 'CONTACT_UNDELIVERABLE' : 'BUYER_REPLIED', evidence: [...new Set(bound.map((o) => o.id))].sort() };
}

export async function recordOutcomes(opportunity: CashOpportunity, currency: string): Promise<number> {
  const position = await dealPosition({ opportunity, currency });
  const actions = await actionsFor(opportunity.id);
  const contacts = actions.filter((one) => one.action === 'CONTACT_BUYER');
  if (contacts.length === 0 && position.agreements.length === 0) return 0;

  const base = {
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    mechanism: opportunity.mechanism,
    channel: opportunity.reachableChannel,
  };
  let created = 0;
  const write = async (
    kind: OutcomeKind,
    suffix: string,
    value: { cents?: number | null; ms?: number | null; text?: string | null },
    basis: string,
  ): Promise<void> => {
    const fresh = await insertOutcome({
      ...base,
      kind,
      valueCents: value.cents ?? null,
      valueMs: value.ms ?? null,
      valueText: value.text ?? null,
      currency: value.cents !== undefined && value.cents !== null ? currency : null,
      basis,
      requestKey: `outcome:${opportunity.id}:${kind}:${suffix}`,
    });
    if (fresh) created += 1;
  };
  const ended = TERMINAL.has(opportunity.state);

  // A late reply can correct an old inferred silence. Append a versioned,
  // deterministic receipt-based reading; never replace old rows or insert an
  // inferred response from contact age. Consumers reconcile against the
  // underlying observations, so stale historical results are never authoritative.
  for (const contact of contacts) {
    const reading = contactResult(contact, contacts, position.observations);
    if (reading) {
      const digest = createHash('sha256').update(JSON.stringify([reading.kind, reading.evidence])).digest('hex');
      await write('CONTACT_RESULT', `reconciled-v1:${digest}:${contact.id}`, { text: reading.kind },
        `action ${contact.id}; observations ${reading.evidence.join(', ')}; scoped contact signal, not conversion`);
    }
    // What was offered is the price in the words that reached the buyer, not
    // the card's price today. It is learned only when the card still composes
    // exactly the message every send of this contact carried (the digest on
    // its intent), so the card's price provably is the one sent; a contact
    // sent before intents carried the message, or recorded by hand, or one
    // whose card has changed since, offered a price no row states.
    if (opportunity.priceCents !== null) {
      const occurrence = contact.requestKey?.split(':').at(-1) ?? '';
      const sent = occurrence ? await contactOfferVersions(opportunity.id, occurrence) : [];
      const message = composeBuyerMessage(opportunity);
      const now = message.ok ? offerVersion(`${message.to}\n${message.subject}\n${message.text}`) : null;
      if (now && sent.length > 0 && sent.every((one) => one === now)) {
        await write('OFFERED_PRICE', contact.id, { cents: opportunity.priceCents }, `action ${contact.id}; offer ${now}`);
      }
    }
  }

  const firstContact = contacts[0];
  for (const agreement of position.agreements) {
    await write('ACCEPTED_PRICE', agreement.id, { cents: agreement.amountCents }, `agreement ${agreement.id}`);
    if (firstContact) {
      await write(
        'TIME_TO_AGREEMENT',
        agreement.id,
        { ms: ms(firstContact.createdAt, agreement.createdAt) },
        `action ${firstContact.id} → agreement ${agreement.id}`,
      );
    }
    if (agreement.state === 'RELEASED') {
      await write('FAILURE_REASON', `agreement-${agreement.id}`, { text: agreement.releasedReason ?? 'released' }, `agreement ${agreement.id} released`);
    }
  }

  for (const obligation of position.obligations) {
    const id = obligation.fulfillment?.id;
    if (!id) continue;
    if (obligation.complete && obligation.delivery.deliveredAt) {
      await write(
        'FULFILLMENT_DURATION',
        id,
        { ms: ms(obligation.fulfillment!.createdAt, obligation.delivery.deliveredAt) },
        `obligation ${id} (${obligation.fulfillment!.kind}): declared → delivered and accepted`,
      );
    }
    // A failure read from the work can be retried, so it is not terminal; one a
    // person recorded is.
    if (obligation.failure && obligation.failure.kind !== 'WORK_FAILED') {
      await write('FAILURE_REASON', `obligation-${id}`, { text: obligation.failure.reason }, `obligation ${id} ${obligation.failure.kind}`);
    }
  }

  /*
   * The money figures, once, at the moment the deal ended — keyed by the end
   * state rather than by the figure, so asking again writes nothing. A refund
   * confirmed after that is terminal evidence of its own: it writes the refund
   * and the contribution it leaves, beside (never over) what was learned.
   * Readers take the latest figure per deal.
   */
  if (ended) {
    const p = position.pnl;
    /*
     * The end is the first terminal state the deal reached. COLLECTED and
     * DECLINED may each be archived later; read as a second end, a collected
     * deal archived afterwards would be learned as a failure, and a declined
     * one archived afterwards counted as failing twice.
     */
    const earlier = (await outcomesFor({ projectId: opportunity.projectId, opportunityId: opportunity.id }))
      .filter((one) => one.kind === 'REALIZED_CONTRIBUTION')
      .map((one) => one.requestKey.split(':').at(-1)!)
      .find((key) => TERMINAL.has(key));
    const suffix = earlier ?? opportunity.state;
    const cost = p.incrementalCostsCents + p.unpaidCommitmentsCents;
    await write('ACTUAL_COST', suffix, { cents: cost }, 'ledger: COST + outstanding UNPAID_COMMITMENT');
    if (p.refundsCents > 0) await write('REFUNDED', suffix, { cents: p.refundsCents }, 'ledger: REFUND');
    await write('REALIZED_CONTRIBUTION', suffix, { cents: p.contributionCents }, 'money.ts contributionFrom: payments − refunds − costs − owed');
    if (suffix !== 'COLLECTED') {
      await write(
        'FAILURE_REASON',
        `ended-${suffix}`,
        { text: opportunity.declinedReason ?? opportunity.archivedReason ?? opportunity.state },
        `opportunity ended ${suffix.toLowerCase()}`,
      );
    }
    /*
     * A refund or a cost can still land after the deal ended. Each is terminal
     * evidence of its own: when the figures no longer match what was learned,
     * one row per figure is written beside (never over) the earlier ones,
     * keyed by the newest ledger entry for this deal — so the same evidence
     * writes once, however many passes ask. Readers take the latest per deal.
     */
    const learned = (await outcomesFor({ projectId: opportunity.projectId, opportunityId: opportunity.id }))
      .filter((one) => one.kind === 'REALIZED_CONTRIBUTION');
    const latest = learned.at(-1);
    if (latest && latest.valueCents !== p.contributionCents) {
      const newest = (await listMoneyEntries({ projectId: opportunity.projectId, opportunityId: opportunity.id, currency }))
        .reduce<string | null>((most, one) => (most === null || one.createdAt >= most.split('|')[0]! ? `${one.createdAt}|${one.id}` : most), null);
      const marker = `after-${newest?.split('|')[1] ?? 'ledger'}`;
      await write('ACTUAL_COST', marker, { cents: cost }, 'ledger, after the deal ended');
      if (p.refundsCents > 0) await write('REFUNDED', marker, { cents: p.refundsCents }, 'ledger: REFUND, after the deal ended');
      await write('REALIZED_CONTRIBUTION', marker, { cents: p.contributionCents }, 'money.ts contributionFrom, after the deal ended');
    }
  }
  return created;
}

export interface CashLesson {
  mechanism: string | null;
  channel: string | null;
  contacts: number;
  /** Contacts that drew any buyer answer (not silence, not undeliverable). */
  answered: number;
  agreements: number;
  medianTimeToAgreementMs: number | null;
  /** Accepted price over offered price, as a median ratio in basis points. */
  medianAcceptedOverOfferedBp: number | null;
  completed: number;
  realizedContributionCents: number;
  failures: { reason: string; count: number }[];
  /** True below `LESSON_MIN_SAMPLE` contacts: a result, not a pattern. */
  anecdote: boolean;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/** Measured outcomes, grouped by mechanism and channel, with the sample shown. */
export async function cashOutcomeLessons(projectId: string): Promise<CashLesson[]> {
  const rows = await outcomesFor({ projectId });
  const groups = new Map<string, CashOutcome[]>();
  for (const row of rows) {
    const key = `${row.mechanism ?? ''}\u0000${row.channel ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const observedContacts = new Map<string, { actionIds: Set<string>; answers: Set<string> }>();
  for (const opportunityId of new Set(rows.filter((row) => row.kind === 'CONTACT_RESULT' || row.kind === 'OFFERED_PRICE').map((row) => row.opportunityId))) {
    const contacts = (await actionsFor(opportunityId)).filter((a) => a.projectId === projectId && a.opportunityId === opportunityId && a.action === 'CONTACT_BUYER');
    const observations = (await observationsFor(opportunityId)).filter((o) => o.projectId === projectId && o.opportunityId === opportunityId);
    observedContacts.set(opportunityId, {
      actionIds: new Set(contacts.map((c) => c.id)),
      answers: new Set(contacts.filter((c) => contactResult(c, contacts, observations)?.kind === 'BUYER_REPLIED').map((c) => c.id)),
    });
  }
  const out: CashLesson[] = [];
  for (const items of groups.values()) {
    // Money figures can be re-read after a deal ends; the latest row per deal
    // is the figure, and the earlier ones are history.
    const LATEST_ONLY = new Set<OutcomeKind>(['ACTUAL_COST', 'REFUNDED', 'REALIZED_CONTRIBUTION']);
    const of = (kind: OutcomeKind) => {
      const rows = items.filter((one) => one.kind === kind);
      if (!LATEST_ONLY.has(kind)) return rows;
      const latest = new Map<string, CashOutcome>();
      for (const row of rows) latest.set(row.opportunityId, row);
      return [...latest.values()];
    };
    const contactRows = of('CONTACT_RESULT');
    const offered = new Map(of('OFFERED_PRICE').map((one) => [one.opportunityId, one.valueCents ?? 0]));
    const ratios = of('ACCEPTED_PRICE')
      .filter((one) => (offered.get(one.opportunityId) ?? 0) > 0)
      .map((one) => Math.round(((one.valueCents ?? 0) * 10_000) / offered.get(one.opportunityId)!));
    const failures = new Map<string, number>();
    // A deal ends once: rows written before that rule (an end per terminal
    // state) count one ending per deal, the first.
    const endedSeen = new Set<string>();
    for (const one of of('FAILURE_REASON')) {
      if (one.requestKey.includes(':FAILURE_REASON:ended-')) {
        if (endedSeen.has(one.opportunityId)) continue;
        endedSeen.add(one.opportunityId);
      }
      const reason = one.valueText ?? 'unstated';
      failures.set(reason, (failures.get(reason) ?? 0) + 1);
    }
    const completed = of('REALIZED_CONTRIBUTION');
    // Historic result/price rows identify activity, not exposed unique buyers.
    // Deduplicate by deal + contact and recompute actual response diagnostics
    // from current observations so late receipts supersede stale silence.
    const contactKeys = new Set<string>();
    const answerKeys = new Set<string>();
    for (const row of [...contactRows, ...of('OFFERED_PRICE')]) {
      const id = row.requestKey.split(':').at(-1) ?? '';
      const current = observedContacts.get(row.opportunityId);
      if (!current?.actionIds.has(id)) continue;
      const key = JSON.stringify([row.opportunityId, id]);
      contactKeys.add(key);
      if (current.answers.has(id)) answerKeys.add(key);
    }
    const contacts = contactKeys.size;
    out.push({
      mechanism: items[0]!.mechanism,
      channel: items[0]!.channel,
      contacts,
      answered: answerKeys.size,
      agreements: of('ACCEPTED_PRICE').length,
      medianTimeToAgreementMs: median(of('TIME_TO_AGREEMENT').map((one) => one.valueMs ?? 0)),
      medianAcceptedOverOfferedBp: median(ratios),
      completed: completed.length,
      realizedContributionCents: completed.reduce((sum, one) => sum + (one.valueCents ?? 0), 0),
      failures: [...failures.entries()].map(([reason, count]) => ({ reason, count })),
      anecdote: contacts < LESSON_MIN_SAMPLE,
    });
  }
  return out.sort((a, b) => b.contacts - a.contacts || String(a.mechanism).localeCompare(String(b.mechanism)));
}

/** Legacy pooled action counts are not an eligible, mature buyer denominator.
 * Preserve the descriptive lessons and their money rows, but withhold
 * contribution per contact from ranking until a scope-bound cohort exists.
 * Having three ended deals and three separate contact actions is not proof
 * they are comparable draws (or even the same contacts).
 */
export function measuredByMechanism(_lessons: CashLesson[]): Record<string, number> {
  return {};
}


/**
 * How far to mark a similar candidate down, from what Brain has measured.
 *
 * Only opportunity reasons that bind under the current goal count, only for the
 * same mechanism and channel, and only once the same reason has repeated at
 * least `LESSON_MIN_SAMPLE` times - fewer is an anecdote. The demotion is the
 * repeat count itself, so it grows in proportion to the evidence and is an
 * ordering input, never a refusal: nothing is banned, and the effect is gone
 * the moment the goal stops binding on the reason or a new method postdates the
 * failures. Method failures are counted separately and never demote anything.
 */
export interface Deprioritization {
  demotion: number;
  reasons: { reason: OutcomeReason; repeats: number }[];
  /** Method failures seen, reported beside - they never demote. */
  methodFailures: { reason: OutcomeReason; repeats: number }[];
  words: string;
}

export function deprioritization(input: {
  outcomes: CashOutcome[];
  mechanism: string | null;
  channel: string | null;
  goal: GoalConditions;
  /** When the method last changed; failures before it say nothing about the new method. */
  methodChangedAt?: string | null;
}): Deprioritization {
  const counts = new Map<OutcomeReason, Set<string>>();
  for (const row of input.outcomes) {
    if (row.kind !== 'FAILURE_REASON') continue;
    if (row.mechanism !== input.mechanism || row.channel !== input.channel) continue;
    const reason = asReason(row.valueText);
    if (!reason) continue;
    // A deal fails once per opportunity for a given reason.
    counts.set(reason, (counts.get(reason) ?? new Set()).add(row.opportunityId));
    if (input.methodChangedAt && reasonClass(reason) === 'METHOD' && row.createdAt < input.methodChangedAt) {
      counts.get(reason)!.delete(row.opportunityId);
    }
  }
  const reasons: Deprioritization['reasons'] = [];
  const methodFailures: Deprioritization['methodFailures'] = [];
  for (const [reason, ids] of counts) {
    const repeats = ids.size;
    if (reasonClass(reason) === 'METHOD') {
      if (repeats > 0) methodFailures.push({ reason, repeats });
      continue;
    }
    if (repeats >= LESSON_MIN_SAMPLE && reasonBinds(reason, input.goal)) reasons.push({ reason, repeats });
  }
  reasons.sort((a, b) => b.repeats - a.repeats || a.reason.localeCompare(b.reason));
  const demotion = reasons.reduce((n, r) => n + r.repeats, 0);
  return {
    demotion,
    reasons,
    methodFailures,
    words: demotion === 0
      ? 'Nothing measured marks this kind of candidate down under this goal.'
      : `Marked down: ${reasons.map((r) => `${r.reason.toLowerCase().replace(/_/g, ' ')} ${r.repeats} times`).join(', ')} for this kind of candidate under this goal. It stays eligible and lifts when the goal or the method changes.`,
  };
}
