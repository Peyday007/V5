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
import { agreementsFor, insertOutcome, journeyNow, observationsFor, outcomesFor } from '../../../repos/cashJourney.ts';
import { entriesOfKinds, scopedGoalMoneyTotals } from '../../../repos/cashLedger.ts';
import { serializeCash } from '../../../repos/cashLock.ts';
import { getOpportunity } from '../../../repos/cashPortfolio.ts';
import { dealPosition, type DealPosition } from './position.ts';
import { contactLearningScopes, contactOfferSeals, contactOfferVersions } from '../effects.ts';
import { composeBuyerMessage } from '../outreach.ts';
import { offerVersion } from '../perform.ts';
import type { CashOpportunity } from '../../../domain/types.ts';
import { agreementActionHold, isProviderInterestLabel, observationContact, type CashAgreement, type CashObservation, type CashOutcome, type OutcomeKind } from '../../../domain/cashJourney.ts';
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
const MONEY_OUTCOMES = ['ACTUAL_COST', 'REFUNDED', 'REALIZED_CONTRIBUTION'] as const;
type MoneyOutcomeKind = typeof MONEY_OUTCOMES[number];
const MONEY_OUTCOME_SET = new Set<OutcomeKind>(MONEY_OUTCOMES);
const ECONOMICS_TAG = 'economics-v2';
type EconomicSnapshot = {
  projectId: string; opportunityId: string; currency: string;
  mechanism: string | null; channel: string | null; ending: string;
  currentCardMechanism: string | null; currentCardChannel: string | null;
  costCents: number; refundsCents: number; contributionCents: number;
  pnl: DealPosition['pnl']; paymentState: DealPosition['paymentState'];
  receiptPending: boolean; delivered: boolean; ledgerDigest: string; attributionDigest: string;
};
type EconomicRevision = {
  version: typeof ECONOMICS_TAG; revision: number; previousDigest: string | null;
  digest: string; asOf: string; snapshot: EconomicSnapshot;
};
const digestOf = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const revisionKey = (revision: EconomicRevision, kind: MoneyOutcomeKind) =>
  `outcome:${revision.snapshot.opportunityId}:${kind}:${ECONOMICS_TAG}:${revision.snapshot.currency}:${revision.revision}:${revision.digest}`;
function revisionCents(snapshot: EconomicSnapshot, kind: MoneyOutcomeKind): number {
  return kind === 'ACTUAL_COST' ? snapshot.costCents : kind === 'REFUNDED' ? snapshot.refundsCents : snapshot.contributionCents;
}

/** Validate an atomic revision, independent of row clock and random ID order.
 * A torn/conflicting revision is not a permission to resurrect an older value. */
function economicChain(rows: readonly CashOutcome[], currency: string): {
  latest: EconomicRevision | null; row: CashOutcome | null; invalid: boolean;
} {
  const revisions = new Map<number, { revision: EconomicRevision; rows: Map<MoneyOutcomeKind, CashOutcome>; basis: string }>();
  const invalid = { latest: null, row: null, invalid: true };
  for (const row of rows) {
    if (!MONEY_OUTCOME_SET.has(row.kind) || row.currency !== currency || !row.requestKey.includes(`:${ECONOMICS_TAG}:`)) continue;
    let revision: EconomicRevision;
    try { revision = JSON.parse(row.basis) as EconomicRevision; } catch { return invalid; }
    const snapshot = revision?.snapshot;
    const kind = row.kind as MoneyOutcomeKind;
    if (!snapshot || revision.version !== ECONOMICS_TAG || !Number.isSafeInteger(revision.revision) || revision.revision < 1 ||
        revision.digest !== digestOf(snapshot) || !Number.isFinite(Date.parse(revision.asOf)) ||
        snapshot.projectId !== row.projectId || snapshot.opportunityId !== row.opportunityId || snapshot.currency !== row.currency ||
        snapshot.mechanism !== row.mechanism || snapshot.channel !== row.channel ||
        !snapshot.pnl || snapshot.pnl.currency !== snapshot.currency ||
        snapshot.costCents !== snapshot.pnl.incrementalCostsCents + snapshot.pnl.unpaidCommitmentsCents ||
        snapshot.refundsCents !== snapshot.pnl.refundsCents || snapshot.contributionCents !== snapshot.pnl.contributionCents ||
        !['COLLECTED','DECLINED','ARCHIVED','UNKNOWN'].includes(snapshot.ending) ||
        !Number.isSafeInteger(snapshot.costCents) || snapshot.costCents < 0 ||
        !Number.isSafeInteger(snapshot.refundsCents) || snapshot.refundsCents < 0 ||
        !Number.isSafeInteger(snapshot.contributionCents) ||
        row.requestKey !== revisionKey(revision, kind) || row.valueCents !== revisionCents(snapshot, kind)) return invalid;
    const group = revisions.get(revision.revision) ?? { revision, rows: new Map<MoneyOutcomeKind, CashOutcome>(), basis: row.basis };
    if (group.basis !== row.basis || group.rows.has(kind)) return invalid;
    group.rows.set(kind, row);
    revisions.set(revision.revision, group);
  }
  let latest: EconomicRevision | null = null;
  let row: CashOutcome | null = null;
  for (const [number, group] of [...revisions.entries()].sort(([a], [b]) => a - b)) {
    if (number !== (latest?.revision ?? 0) + 1 || group.revision.previousDigest !== (latest?.digest ?? null) ||
        MONEY_OUTCOMES.some(kind => !group.rows.has(kind))) return invalid;
    latest = group.revision;
    row = group.rows.get('REALIZED_CONTRIBUTION')!;
  }
  return { latest, row, invalid: false };
}

/** The first sealed economic reading for historical forecast calibration, not the latest lesson.
 * undefined means legacy-only, null means ambiguous/incomplete versioned evidence. */
export function isVersionedEconomicOutcome(row: CashOutcome): boolean {
  return MONEY_OUTCOME_SET.has(row.kind) && row.requestKey.includes(`:${ECONOMICS_TAG}:`);
}
export function firstVersionedEconomicReading(rows: readonly CashOutcome[]) {
  const money = rows.filter(row => MONEY_OUTCOME_SET.has(row.kind));
  if (!money.some(isVersionedEconomicOutcome)) return undefined;
  const currencies = new Set(money.map(row => row.currency));
  const currency = money[0]?.currency;
  if (!currency || currencies.size !== 1 || money.some(row => !Number.isFinite(Date.parse(row.createdAt)))) return null;
  const chain = economicChain(money, currency);
  if (chain.invalid || !chain.latest) return null;
  // All versioned bases and triplets have been validated by economicChain.
  const row = money.find(one => isVersionedEconomicOutcome(one) && one.kind === 'REALIZED_CONTRIBUTION' &&
    JSON.parse(one.basis).revision === 1);
  if (!row) return null;
  const cost = money.find(one => isVersionedEconomicOutcome(one) && one.kind === 'ACTUAL_COST' && one.basis === row.basis);
  const refund = money.find(one => isVersionedEconomicOutcome(one) && one.kind === 'REFUNDED' && one.basis === row.basis);
  return cost && refund ? { row, cost, refund } : null;
}

function firstEnding(rows: readonly CashOutcome[], opportunity: CashOpportunity, currency: string): string {
  const roots = rows.filter(row => row.kind === 'REALIZED_CONTRIBUTION' && row.currency === currency &&
    TERMINAL.has(row.requestKey.split(':').at(-1)!));
  if (!roots.length) return rows.some(row => row.kind === 'REALIZED_CONTRIBUTION' && row.currency === currency) ? 'UNKNOWN' : opportunity.state;
  const clocks = roots.map(row => Date.parse(row.createdAt));
  if (clocks.some(clock => !Number.isFinite(clock))) return 'UNKNOWN';
  const first = Math.min(...clocks);
  const endings = new Set(roots.filter(row => Date.parse(row.createdAt) === first).map(row => row.requestKey.split(':').at(-1)!));
  return endings.size === 1 ? [...endings][0]! : 'UNKNOWN';
}

/** Legacy rows remain history. Conflicting same-clock readings have no
 * causal ordering witness and must wait for an admitted versioned snapshot. */
function legacyContribution(rows: readonly CashOutcome[], currency: string): CashOutcome | null {
  const legacy = rows.filter(row => row.currency === currency && row.kind === 'REALIZED_CONTRIBUTION' &&
    !row.requestKey.includes(`:${ECONOMICS_TAG}:`));
  if (!legacy.length || legacy.some(row => !Number.isSafeInteger(row.valueCents) || !Number.isFinite(Date.parse(row.createdAt)))) return null;
  const max = Math.max(...legacy.map(row => Date.parse(row.createdAt)));
  const latest = legacy.filter(row => Date.parse(row.createdAt) === max);
  if (new Set(latest.map(row => JSON.stringify([row.valueCents, row.mechanism, row.channel]))).size !== 1) return null;
  return latest[0]!;
}

/** Read the exact admitted receipts at the same decision boundary as pnl. */
async function terminalSnapshot(opportunity: CashOpportunity, currency: string, position: DealPosition, asOf: string,
  ending: string, attribution: { mechanism: string | null; channel: string | null }): Promise<EconomicSnapshot> {
  const p = position.pnl;
  const receipts = await entriesOfKinds({ projectId: opportunity.projectId, opportunityId: opportunity.id, currency, asOf,
    kinds: ['PIPELINE_AGREED','PIPELINE_RELEASED','CUSTOMER_PAYMENT','SETTLEMENT','REFUND','COST','UNPAID_COMMITMENT','COMMITMENT_PAID','COMMITMENT_RELEASED'] });
  const ledgerDigest = digestOf(receipts.map(row => [row.id,row.kind,row.amountCents,row.occurredAt,row.createdAt])
    .sort((a,b) => String(a[0]).localeCompare(String(b[0]))));
  const attributionDigest = digestOf([
    position.agreements.map(row => [row.id,row.state,row.currency,row.amountCents]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))),
    position.invoices.map(row => [row.id,row.state,row.currency,row.amountCents,row.paymentEntryId]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))),
    position.unattributedPayments.map(row => row.id).sort(),
  ]);
  return { projectId: opportunity.projectId, opportunityId: opportunity.id, currency,
    mechanism: attribution.mechanism, channel: attribution.channel, ending, currentCardMechanism: opportunity.mechanism, currentCardChannel: opportunity.reachableChannel,
    costCents: p.incrementalCostsCents + p.unpaidCommitmentsCents, refundsCents: p.refundsCents,
    contributionCents: p.contributionCents, pnl: p, paymentState: position.paymentState,
    receiptPending: position.receiptPending, delivered: position.delivered, ledgerDigest, attributionDigest };
}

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
  if (!TERMINAL.has(opportunity.state)) return recordOutcomesScoped(opportunity, currency);
  // Same existing project/currency lock as the money writers. Re-read both
  // opportunity and admitted position after the lock, append the revision's
  // three rows in one transaction, never let two ticks create siblings.
  return serializeCash(opportunity.projectId, currency, async () => {
    const current = await getOpportunity(opportunity.id);
    if (!current || current.projectId !== opportunity.projectId || current.currency !== currency ||
        !TERMINAL.has(current.state)) return 0;
    return recordOutcomesScoped(current, currency);
  });
}

/** A historical agreement may be independently valid even when later released.
 * Apply the existing source-integrity hold, not payment/work permissions or
 * current agreement state; a recorded status label is not accepted terms. */
function evidencedAgreement(agreement: CashAgreement, scope: { projectId: string; opportunityId: string }, observations: readonly CashObservation[]): boolean {
  const agreed = Date.parse(agreement.createdAt);
  if (agreement.projectId !== scope.projectId || agreement.opportunityId !== scope.opportunityId ||
      !Number.isSafeInteger(agreement.amountCents) || agreement.amountCents < 0 ||
      !Number.isFinite(agreed) || !agreement.evidenceRef?.trim() || agreementActionHold(agreement, observations)) return false;
  if (!agreement.observationId) return true; // independent written terms
  const linked = observations.find(row => row.id === agreement.observationId);
  // Explicit accepted terms are evidence too, not only counter-offers. A
  // later or malformed occurrence cannot establish what was accepted earlier.
  // Read occurrence time, not the receipt's ingestion time: delayed genuine
  // receipts may correct history without inventing the earlier acceptance.
  if (!linked || !Number.isFinite(Date.parse(linked.observedAt)) || Date.parse(linked.observedAt) > agreed) return false;
  if (linked.amountCents !== null && linked.amountCents !== agreement.amountCents) return false;
  if (linked.currency !== null && linked.currency !== agreement.currency) return false;
  return true;
}

type LearningContact = { id: string; createdAt: string; requestKey?: string | null; performedBy?: string; reference?: string | null };
type LearningScope = Pick<CashOutcome, 'mechanism' | 'channel'>;
const learningScopeKey = (scope: LearningScope) => JSON.stringify([scope.mechanism, scope.channel]);

/** A native price claim requires the same confirmed action and exact send intents.
 * Legacy/manual action keys cannot borrow a coincident native occurrence. */
function nativeContactOccurrence(opportunityId: string, contact: LearningContact): string | null {
  const occurrence = contact.requestKey?.split(':').at(-1) ?? '';
  return occurrence && contact.requestKey === `action:${opportunityId}:CONTACT_BUYER:${occurrence}` &&
    contact.performedBy === 'BRAIN' && contact.reference?.trim() &&
    Number.isFinite(Date.parse(contact.createdAt)) ? occurrence : null;
}

async function nativeOfferMatches(
  projectId: string, opportunityId: string, contact: LearningContact, digest: string,
): Promise<boolean> {
  const occurrence = nativeContactOccurrence(opportunityId, contact);
  if (!occurrence || !/^offer-[0-9a-f]{16}$/.test(digest)) return false;
  const sent = await contactOfferVersions(projectId, opportunityId, occurrence, contact.createdAt).catch(() => [null]);
  return sent.length > 0 && sent.every(one => one === digest);
}

/** Original numeric offer terms are learned only from a confirmed native
 * contact. Every admitted attempt must agree. Mixed legacy/new and malformed
 * seals cannot reconstruct price from today's card. All-legacy attempts may
 * still use an exact reproduction of the original composed message. */
async function originalNumericOffer(
  projectId: string, opportunityId: string, contact: LearningContact,
  loadCard: () => Promise<CashOpportunity | null>,
): Promise<{ amountCents: number; currency: string; messageDigest: string } | null> {
  const occurrence = nativeContactOccurrence(opportunityId, contact);
  if (!occurrence) return null;
  const attempts = await contactOfferSeals(projectId, opportunityId, occurrence, contact.createdAt).catch(() => [null]);
  const first = attempts[0];
  if (!first || !attempts.every(one => one && one.kind === first.kind && one.messageDigest === first.messageDigest)) return null;
  if (first.kind === 'SEALED') {
    if (!attempts.every(one => one?.kind === 'SEALED' && one.amountCents === first.amountCents && one.currency === first.currency)) return null;
    return { amountCents: first.amountCents, currency: first.currency, messageDigest: first.messageDigest };
  }
  const card = await loadCard().catch(() => null);
  if (!card || card.projectId !== projectId || card.id !== opportunityId ||
      !Number.isSafeInteger(card.priceCents) || card.priceCents === null || card.priceCents <= 0 ||
      BigInt((card.priceCents / 100).toFixed(2).replace('.', '')) !== BigInt(card.priceCents)) return null;
  const message = composeBuyerMessage(card);
  if (!message.ok || offerVersion(`${message.to}\n${message.subject}\n${message.text}`) !== first.messageDigest) return null;
  return { amountCents: card.priceCents, currency: card.currency, messageDigest: first.messageDigest };
}

/** Old rows are immutable. Recheck claims specifically claiming the native
 * offer-version proof; historical attributed observations with a different
 * basis are retained as history, not promoted to native send proof. */
async function offerClaimUsable(row: CashOutcome, contact: LearningContact): Promise<boolean> {
  if (row.kind !== 'OFFERED_PRICE' || !/^action .*; offer(?: |$)/.test(row.basis ?? '')) return true;
  const prefix = `action ${contact.id}; offer `;
  if (!row.basis.startsWith(prefix) ||
      row.requestKey !== `outcome:${row.opportunityId}:OFFERED_PRICE:${contact.id}`) return false;
  return nativeOfferMatches(row.projectId, row.opportunityId, contact, row.basis.slice(prefix.length));
}

/** A historical scope reading is a recorded attribution, not proof of the
 * original send's scope. No historical reading, partial or conflicting
 * readings must not be filled with the mutable current card. */
function uniqueLearningScope(scopes: ReadonlySet<string> | undefined): LearningScope | null {
  if (scopes?.size !== 1) return null;
  const [mechanism, channel] = JSON.parse([...scopes][0]!) as [string | null, string | null];
  return mechanism?.trim() && channel?.trim() ? { mechanism, channel } : null;
}

/**
 * A native intent is immutable evidence of the scope at the time of the
 * attempted action. All matching attempts must carry the same complete
 * seal and agree with any previously attributed outcome. No native attempts
 * leaves prior historical attribution unchanged, but cannot originate a
 * new attribution; an old or malformed attempt is not a missing attempt.
 */
async function resolvedContactScope(
  projectId: string, opportunityId: string, contact: LearningContact, history: ReadonlySet<string> | undefined,
): Promise<LearningScope | null> {
  const occurrence = contact.requestKey?.split(':').at(-1) ?? '';
  if (!Number.isFinite(Date.parse(contact.createdAt))) return null;
  // Manual/legacy keys may have a coincident suffix. Never attach a native
  // seal to a different action merely because the last key component matches.
  if (!occurrence || contact.requestKey !== `action:${opportunityId}:CONTACT_BUYER:${occurrence}`) return uniqueLearningScope(history);
  if (contact.performedBy !== 'BRAIN' || !contact.reference?.trim()) return null;
  const attempts = await contactLearningScopes(projectId, opportunityId, occurrence, contact.createdAt).catch(() => [null]);
  if (attempts.length === 0) return uniqueLearningScope(history);
  if (attempts.some(scope => !scope || !scope.mechanism?.trim() || !scope.channel?.trim())) return null;
  const seals = new Set(attempts.map(scope => learningScopeKey(scope!)));
  if (history) for (const prior of history) seals.add(prior);
  return uniqueLearningScope(seals);
}

/** Use only a linked observation's unique contact, or the one possible
 * preceding contact in unlinked history. No first/last row heuristic. */
function agreementLearningContact(agreement: CashAgreement, contacts: readonly LearningContact[], observations: readonly CashObservation[]): LearningContact | null {
  const agreed = Date.parse(agreement.createdAt);
  if (!Number.isFinite(agreed) || contacts.some(contact => !Number.isFinite(Date.parse(contact.createdAt)))) return null;
  const possible = contacts.filter(contact => Date.parse(contact.createdAt) <= agreed);
  if (agreement.observationId) {
    const linked = observations.find(row => row.id === agreement.observationId);
    if (!linked || !(Date.parse(linked.observedAt) <= agreed)) return null;
    return observationContact(linked, possible);
  }
  return possible.length === 1 ? possible[0]! : null;
}

/** Price acceptance can be scoped even without an identified contact when
 * every possible preceding contact has the same known historical scope.
 * It still supplies neither contact duration nor offered-price ratio. With
 * a missing/invalid link, absent history, or conflicting scopes, preserve
 * the actual agreement but withhold an attributed acceptance reading. */
function agreementLearningScope(
  agreement: CashAgreement, contacts: readonly LearningContact[], observations: readonly CashObservation[],
  scopeFor: (contact: LearningContact) => LearningScope | null,
): LearningScope | null {
  const identified = agreementLearningContact(agreement, contacts, observations);
  if (identified) return scopeFor(identified);
  if (agreement.observationId) return null;
  const agreed = Date.parse(agreement.createdAt);
  if (!Number.isFinite(agreed) || contacts.some(contact => !Number.isFinite(Date.parse(contact.createdAt)))) return null;
  const possible = contacts.filter(contact => Date.parse(contact.createdAt) <= agreed);
  const scopes = new Set<string>();
  for (const contact of possible) {
    const scope = scopeFor(contact);
    if (!scope) return null;
    scopes.add(learningScopeKey(scope));
  }
  return uniqueLearningScope(scopes);
}

async function recordOutcomesScoped(opportunity: CashOpportunity, currency: string): Promise<number> {
  const asOf = journeyNow();
  const position = await dealPosition({ opportunity, currency, asOf });
  const actions = await actionsFor(opportunity.id);
  const contacts = actions.filter((one) => one.projectId === opportunity.projectId && one.opportunityId === opportunity.id && one.action === 'CONTACT_BUYER');
  if (contacts.length === 0 && position.agreements.length === 0) return 0;

  const base = {
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    mechanism: opportunity.mechanism,
    channel: opportunity.reachableChannel,
  };
  // Scope an append to the same immutable contact, not the mutable card.
  // Existing conflicts remain held by the reader; a new correction must not
  // manufacture a third attribution or rewrite a previous receipt.
  const contactScopeRows = await outcomesFor({ projectId: opportunity.projectId, opportunityId: opportunity.id });
  const scopesByContact = new Map<string, LearningScope | null>();
  for (const contact of contacts) {
    const history = contactScopeRows.filter(row => row.projectId === base.projectId &&
      row.opportunityId === base.opportunityId && (row.kind === 'CONTACT_RESULT' || row.kind === 'OFFERED_PRICE') &&
      row.requestKey.split(':').at(-1) === contact.id);
    const trusted = [];
    for (const row of history) if (await offerClaimUsable(row, contact)) trusted.push(row);
    scopesByContact.set(contact.id, await resolvedContactScope(base.projectId, base.opportunityId, contact,
      new Set(trusted.map(learningScopeKey))));
  }
  const contactScope = (contact: LearningContact): LearningScope | null => scopesByContact.get(contact.id) ?? null;
  let created = 0;
  const write = async (
    kind: OutcomeKind,
    suffix: string,
    value: { cents?: number | null; ms?: number | null; text?: string | null },
    basis: string,
    scope: LearningScope = base,
  ): Promise<void> => {
    const fresh = await insertOutcome({
      ...base,
      mechanism: scope.mechanism,
      channel: scope.channel,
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
    const scope = contactScope(contact);
    if (!scope) continue; // No defensible attribution: preserve raw evidence, not mutable card scope.
    const reading = contactResult(contact, contacts, position.observations);
    if (reading) {
      const digest = createHash('sha256').update(JSON.stringify([reading.kind, reading.evidence])).digest('hex');
      await write('CONTACT_RESULT', `reconciled-v1:${digest}:${contact.id}`, { text: reading.kind },
        `action ${contact.id}; observations ${reading.evidence.join(', ')}; scoped contact signal, not conversion`, scope);
    }
    // A delayed receipt may follow a changed card. Never stamp today's
    // price onto an earlier offer: admit sealed historical terms or exact
    // legacy message reproduction, only in the outcome's actual currency.
    const sent = await originalNumericOffer(base.projectId, base.opportunityId, contact, async () => opportunity);
    if (sent && sent.currency === currency) {
      await write('OFFERED_PRICE', contact.id, { cents: sent.amountCents }, `action ${contact.id}; offer ${sent.messageDigest}`, scope);
    }
  }

  const acquisition = new Set<string>();
  for (const agreement of position.agreements) {
    // An already-released genuine acceptance remains a historical observation;
    // a held source or wrong currency does not become acceptance by repetition.
    if (Date.parse(agreement.createdAt) <= Date.parse(asOf) && agreement.currency === currency && evidencedAgreement(agreement, base, position.observations)) {
      const identified = agreementLearningContact(agreement, contacts, position.observations);
      const scope = agreementLearningScope(agreement, contacts, position.observations, contactScope);
      acquisition.add(learningScopeKey(scope ?? { mechanism: null, channel: null }));
      if (scope) await write('ACCEPTED_PRICE', agreement.id, { cents: agreement.amountCents }, `agreement ${agreement.id}`, scope);
      if (identified && scope) {
        await write(
          'TIME_TO_AGREEMENT',
          agreement.id,
          { ms: ms(identified.createdAt, agreement.createdAt) },
          `action ${identified.id} → agreement ${agreement.id}`,
          scope,
        );
      }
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

  if (ended) {
    const prior = await outcomesFor({ projectId: opportunity.projectId, opportunityId: opportunity.id });
    const chain = economicChain(prior, currency);
    if (chain.invalid) return created; // preserve history, but don't build on a torn chain
    const ending = chain.latest?.snapshot.ending ?? firstEnding(prior, opportunity, currency);
    // A mutable current card channel does not prove how a historical deal
    // was acquired. Retain the first terminal attribution when known; a
    // legacy contradictory scope is explicitly unassigned.
    const legacy = prior.filter(row => row.kind === 'REALIZED_CONTRIBUTION' && row.currency === currency);
    const legacyScopes = new Set(legacy.map(row => JSON.stringify([row.mechanism, row.channel])));
    const attribution = chain.latest?.snapshot ?? (legacy.length
      ? legacyScopes.size === 1 ? legacy[0]! : { mechanism: null, channel: null }
      : uniqueLearningScope(acquisition) ?? { mechanism: null, channel: null });
    const snapshot = await terminalSnapshot(opportunity, currency, position, asOf, ending, attribution);
    if (!Number.isSafeInteger(snapshot.costCents) || snapshot.costCents < 0 ||
        !Number.isSafeInteger(snapshot.refundsCents) || snapshot.refundsCents < 0 ||
        !Number.isSafeInteger(snapshot.contributionCents)) return created;
    const digest = digestOf(snapshot);
    if (chain.latest?.digest !== digest) {
      const revision: EconomicRevision = {
        version: ECONOMICS_TAG, revision: (chain.latest?.revision ?? 0) + 1,
        previousDigest: chain.latest?.digest ?? null, digest, asOf, snapshot,
      };
      const basis = JSON.stringify(revision);
      for (const kind of MONEY_OUTCOMES) {
        const fresh = await insertOutcome({ ...base, mechanism: snapshot.mechanism, channel: snapshot.channel, kind, valueCents: revisionCents(snapshot, kind), currency,
          basis, requestKey: revisionKey(revision, kind) });
        if (!fresh) throw new Error('Terminal economic revision conflicted; retry the whole locked reading.');
        created += 1;
      }
    }
    if (ending !== 'COLLECTED' && ending !== 'UNKNOWN') {
      await write('FAILURE_REASON', `ended-${ending}`,
        { text: opportunity.declinedReason ?? opportunity.archivedReason ?? ending },
        `opportunity ended ${ending.toLowerCase()}`);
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
  /** A contact has incomplete or conflicting historical attribution; omitted from scoped contact/offer statistics. */
  contactScopeHeld?: boolean;
  agreements: number;
  /** Historical acceptance rows excluded because their original terms/evidence no longer reconcile. */
  agreementReadingHeld?: boolean;
  medianTimeToAgreementMs: number | null;
  /** Accepted price over offered price, as a median ratio in basis points. */
  medianAcceptedOverOfferedBp: number | null;
  completed: number;
  realizedContributionCents: number;
  /** Unresolved/torn or mixed-currency terminal readings excluded from this sum. */
  economicReadingHeld?: boolean;
  currency?: string | null;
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

/** Compare the raw admitted inputs used by dealPosition's economic reading.
 * A mismatch invalidates the saved contribution until the ordinary writer
 * reconciles. Equality is not fresh proof of receipt attribution or delivery. */
function matchesLastReconciledMoney(snapshot: EconomicSnapshot, totals: {
  CUSTOMER_PAYMENT?: number; REFUND?: number; COST?: number;
  UNPAID_COMMITMENT?: number; COMMITMENT_PAID?: number; COMMITMENT_RELEASED?: number;
} | undefined): boolean {
  if (!totals) return false;
  const unpaid = Math.max(0, (totals.UNPAID_COMMITMENT ?? 0) - (totals.COMMITMENT_PAID ?? 0) - (totals.COMMITMENT_RELEASED ?? 0));
  return snapshot.pnl.customerPaymentsCents === (totals.CUSTOMER_PAYMENT ?? 0) &&
    snapshot.pnl.refundsCents === (totals.REFUND ?? 0) &&
    snapshot.pnl.incrementalCostsCents === (totals.COST ?? 0) &&
    snapshot.pnl.unpaidCommitmentsCents === unpaid;
}

/** Measured outcomes, grouped by mechanism and channel, with the sample shown. */
export async function cashOutcomeLessons(projectId: string): Promise<CashLesson[]> {
  const rows = await outcomesFor({ projectId });
  // Resolve money globally by opening before grouping by mutable card
  // attribution. Superseded rows must never count in a second old channel.
  const financial = rows.filter(row => MONEY_OUTCOME_SET.has(row.kind));
  const groups = new Map<string, CashOutcome[]>();
  const moneyByOpportunity = new Map<string, CashOutcome[]>();
  for (const row of financial) moneyByOpportunity.set(row.opportunityId, [...(moneyByOpportunity.get(row.opportunityId) ?? []), row]);
  const firstTerminal = new Map<string, number>();
  const currentMoney: CashOutcome[] = [];
  const snapshots = new Map<string, EconomicSnapshot>();
  const held = new Map<string, CashOutcome>();
  const hold = (history: CashOutcome[]) => { for (const row of history) held.set(`${row.mechanism ?? ''}\u0000${row.channel ?? ''}`, row); };
  for (const history of moneyByOpportunity.values()) {
    const currencies = new Set(history.map(row => row.currency));
    // Existing mode has one currency; do not give mixed histories a falsely
    // converted number. The raw rows stay available for reconciliation.
    if (currencies.size !== 1 || currencies.has(null)) { hold(history); continue; }
    const currency = [...currencies][0]!;
    const chain = economicChain(history, currency);
    if (chain.invalid) { hold(history); continue; }
    const current = chain.row ?? legacyContribution(history, currency);
    if (current) {
      // A later sale cannot establish the source of an earlier contribution.
      // Revisions and refunds do not move the acquisition cutoff forward.
      let cutoff = Infinity;
      for (const row of history) {
        if (row.kind !== 'REALIZED_CONTRIBUTION') continue;
        cutoff = Math.min(cutoff, Date.parse(row.createdAt));
        // economicChain validated all versioned bases above.
        if (isVersionedEconomicOutcome(row)) cutoff = Math.min(cutoff, Date.parse(JSON.parse(row.basis).asOf));
      }
      firstTerminal.set(current.opportunityId, cutoff);
      currentMoney.push(current);
      if (chain.latest) snapshots.set(current.opportunityId, chain.latest.snapshot);
    } else hold(history);
  }
  // A lesson's cents have no conversion contract. Do not pool currencies
  // across openings in a single project; hold the economic aggregate.
  const projectCurrencies = new Set(currentMoney.map(row => row.currency));
  let usableMoney = projectCurrencies.size <= 1 ? currentMoney : [];
  const currency = currentMoney[0]?.currency;
  if (projectCurrencies.size > 1) hold(currentMoney);
  else if (snapshots.size && currency) {
    // The ledger can admit a delayed receipt before the next ordinary tick
    // appends a revised outcome. Do not present the previous contribution
    // as current in that gap. The batched totals cheaply reject known money
    // changes; matching totals cannot prove terminal position freshness because
    // release, settlement, delivery, and attribution can change independently.
    // Only still-eligible versioned rows require the existing scoped reading;
    // neither read path writes outcomes or triggers effects.
    const asOf = journeyNow();
    const totals = await scopedGoalMoneyTotals({
      projectId, currency, opportunityIds: [...snapshots.keys()], goalSince: asOf, proofSince: asOf, asOf,
    }).catch(() => null);
    const current: CashOutcome[] = [];
    for (const row of currentMoney) {
      const snapshot = snapshots.get(row.opportunityId);
      if (!snapshot) { current.push(row); continue; }
      if (matchesLastReconciledMoney(snapshot, totals?.get(row.opportunityId)?.all)) {
        try {
          const opportunity = await getOpportunity(row.opportunityId);
          if (opportunity && opportunity.projectId === projectId && opportunity.id === row.opportunityId &&
              opportunity.currency === currency && TERMINAL.has(opportunity.state)) {
            const position = await dealPosition({ opportunity, currency, asOf });
            const reading = await terminalSnapshot(opportunity, currency, position, asOf, snapshot.ending, snapshot);
            if (digestOf(reading) === digestOf(snapshot)) { current.push(row); continue; }
          }
        } catch { /* unavailable is not a current economic reading */ }
      }
      hold([row]);
    }
    usableMoney = current;
  }
  for (const row of [...rows.filter(row => !MONEY_OUTCOME_SET.has(row.kind)), ...usableMoney]) {
    const key = `${row.mechanism ?? ''}\u0000${row.channel ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const key of held.keys()) if (!groups.has(key)) groups.set(key, []);
  const observedContacts = new Map<string, { actionIds: Set<string>; answers: Set<string>; contacts: LearningContact[]; observations: CashObservation[] }>();
  const moneyIds = new Set(usableMoney.map(row => row.opportunityId));
  for (const opportunityId of new Set(rows.filter((row) => moneyIds.has(row.opportunityId) || row.kind === 'CONTACT_RESULT' || row.kind === 'OFFERED_PRICE' || row.kind === 'ACCEPTED_PRICE').map((row) => row.opportunityId))) {
    const contacts = (await actionsFor(opportunityId)).filter((a) => a.projectId === projectId && a.opportunityId === opportunityId && a.action === 'CONTACT_BUYER');
    const observations = (await observationsFor(opportunityId)).filter((o) => o.projectId === projectId && o.opportunityId === opportunityId);
    observedContacts.set(opportunityId, {
      contacts, observations,
      actionIds: new Set(contacts.map((c) => c.id)),
      answers: new Set(contacts.filter((c) => contactResult(c, contacts, observations)?.kind === 'BUYER_REPLIED').map((c) => c.id)),
    });
  }
  // The writer can append a corrected reading after the mutable opening's
  // mechanism/channel changed. Resolve each real contact's attribution across
  // all its immutable result/offer rows *before* grouping, not once per group.
  // Conflicting scopes do not establish which channel produced the answer;
  // preserve every row but hold the scoped statistic until reconciled.
  const contactIdentity = (row: CashOutcome): string | null => {
    const id = row.requestKey.split(':').at(-1) ?? '';
    return row.projectId === projectId && observedContacts.get(row.opportunityId)?.actionIds.has(id)
      ? JSON.stringify([row.opportunityId, id]) : null;
  };
  const historicalContactScopes = new Map<string, Set<string>>();
  const heldOffers = new Set<string>();
  const unverifiedPrices = new Set<string>();
  const cardByOpening = new Map<string, CashOpportunity | null>();
  for (const row of rows) {
    if (row.kind !== 'CONTACT_RESULT' && row.kind !== 'OFFERED_PRICE') continue;
    const identity = contactIdentity(row);
    if (!identity) continue;
    const contact = observedContacts.get(row.opportunityId)?.contacts.find(one => one.id === row.requestKey.split(':').at(-1));
    if (contact && !await offerClaimUsable(row, contact)) {
      heldOffers.add(row.id);
      continue;
    }
    // Recheck the separate numeric claim, independently of the contact's
    // provable occurrence/scope. A malformed or conflicting numeric seal
    // withholds only price inference, not the genuine contact or agreement.
    if (row.kind === 'OFFERED_PRICE' && contact && /^action .*; offer(?: |$)/.test(row.basis)) {
      const sent = await originalNumericOffer(projectId, row.opportunityId, contact, async () => {
        if (!cardByOpening.has(row.opportunityId)) {
          cardByOpening.set(row.opportunityId, await getOpportunity(row.opportunityId).catch(() => null));
        }
        return cardByOpening.get(row.opportunityId) ?? null;
      });
      if (!sent || row.basis !== `action ${contact.id}; offer ${sent.messageDigest}` ||
          sent.currency !== row.currency || sent.amountCents !== row.valueCents) unverifiedPrices.add(row.id);
    }
    const scopes = historicalContactScopes.get(identity) ?? new Set<string>();
    scopes.add(learningScopeKey(row));
    historicalContactScopes.set(identity, scopes);
  }
  const contactScopes = new Map<string, LearningScope | null>();
  for (const [opportunityId, history] of observedContacts) {
    for (const contact of history.contacts) {
      const identity = JSON.stringify([opportunityId, contact.id]);
      contactScopes.set(identity, await resolvedContactScope(projectId, opportunityId, contact, historicalContactScopes.get(identity)));
    }
  }
  const scopedContactRow = (row: CashOutcome): boolean => {
    const identity = contactIdentity(row);
    const scope = identity && contactScopes.get(identity);
    return !!scope && learningScopeKey(scope) === learningScopeKey(row);
  };
  // Reconcile immutable acceptance outcomes against their underlying agreement
  // and scoped source even when those outcomes predate the writer's hold.
  // Do not delete old rows or count an unverifiable price as a commercial fact.
  const acceptedKeys = new Map<string, CashAgreement>();
  const acquisitionByDeal = new Map<string, Set<string>>();
  const withAcceptance = new Set(rows.filter(row => row.kind === 'ACCEPTED_PRICE').map(row => row.opportunityId));
  for (const [opportunityId, history] of observedContacts) {
    if (!moneyIds.has(opportunityId) && !withAcceptance.has(opportunityId)) continue;
    const { observations } = history;
    const agreements = await agreementsFor(opportunityId, projectId);
    for (const agreement of agreements) {
      if (!evidencedAgreement(agreement, { projectId, opportunityId }, observations)) continue;
      // A terminal receipt may predate the first accepted-price outcome.
      const scope = agreementLearningScope(agreement, history.contacts, observations,
        contact => contactScopes.get(JSON.stringify([opportunityId, contact.id])) ?? null);
      if (Date.parse(agreement.createdAt) <= (firstTerminal.get(opportunityId) ?? -Infinity)) {
        const group = JSON.stringify([opportunityId, agreement.currency]);
        const scopes = acquisitionByDeal.get(group) ?? new Set<string>();
        scopes.add(learningScopeKey(scope ?? { mechanism: null, channel: null }));
        acquisitionByDeal.set(group, scopes);
      }
      const key = `outcome:${opportunityId}:ACCEPTED_PRICE:${agreement.id}`;
      const row = rows.find(row => row.projectId === projectId && row.opportunityId === opportunityId &&
        row.kind === 'ACCEPTED_PRICE' && row.requestKey === key && row.basis === `agreement ${agreement.id}`);
      if (!row || row.currency !== agreement.currency || row.valueCents !== agreement.amountCents) continue;
      // A legacy row could have been stamped after a card edit. Keep its raw
      // fact, but never count an unknown or contradicted acquisition scope.
      if (!scope || learningScopeKey(scope) !== learningScopeKey(row)) continue;
      acceptedKeys.set(key, agreement);
    }
  }
  const out: CashLesson[] = [];
  for (const [key, items] of groups) {
    const of = (kind: OutcomeKind) => items.filter((one) => one.kind === kind);
    const contactRows = of('CONTACT_RESULT').filter(scopedContactRow);
    const offerRows = of('OFFERED_PRICE').filter(row => !heldOffers.has(row.id) && scopedContactRow(row));
    const contactScopeHeld = [...of('CONTACT_RESULT'), ...of('OFFERED_PRICE')].some(row => {
      const identity = contactIdentity(row);
      return identity !== null && !scopedContactRow(row);
    });
    const accepted = of('ACCEPTED_PRICE').filter(row => acceptedKeys.has(row.requestKey));
    const agreementReadingHeld = accepted.length !== of('ACCEPTED_PRICE').length;
    const ratios: number[] = [];
    const elapsed: number[] = [];
    for (const row of accepted) {
      const agreement = acceptedKeys.get(row.requestKey)!;
      const history = observedContacts.get(row.opportunityId);
      if (!history) continue;
      const contact = agreementLearningContact(agreement, history.contacts, history.observations);
      if (!contact) continue;
      const identity = JSON.stringify([row.opportunityId, contact.id]);
      const scope = contactScopes.get(identity);
      if (!scope || learningScopeKey(scope) !== learningScopeKey(row)) continue;
      const duration = Date.parse(agreement.createdAt) - Date.parse(contact.createdAt);
      if (Number.isSafeInteger(duration) && duration >= 0) elapsed.push(duration);
      const offers = offerRows.filter(offer => contactIdentity(offer) === identity);
      if (offers.length !== 1) continue;
      const offer = offers[0]!;
      if (unverifiedPrices.has(offer.id) || row.currency !== offer.currency || !Number.isSafeInteger(offer.valueCents) || offer.valueCents! <= 0) continue;
      const amount = BigInt(agreement.amountCents);
      const base = BigInt(offer.valueCents!);
      const ratio = Number((amount * 10_000n + base / 2n) / base);
      if (Number.isSafeInteger(ratio)) ratios.push(ratio);
    }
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
    // Keep raw history, but hold a contradicted or unresolved acquisition.
    const completed = of('REALIZED_CONTRIBUTION').filter(row => {
      const evidence = acquisitionByDeal.get(JSON.stringify([row.opportunityId, row.currency]));
      if (row.mechanism === null && row.channel === null && observedContacts.get(row.opportunityId)?.contacts.length === 0) return true;
      if (evidence && uniqueLearningScope(evidence) && evidence.has(learningScopeKey(row))) return true;
      hold([row]);
      return false;
    });
    // Historic result/price rows identify activity, not exposed unique buyers.
    // Deduplicate by deal + contact and recompute actual response diagnostics
    // from current observations so late receipts supersede stale silence.
    const contactKeys = new Set<string>();
    const answerKeys = new Set<string>();
    for (const row of [...contactRows, ...offerRows]) {
      const id = row.requestKey.split(':').at(-1) ?? '';
      const current = observedContacts.get(row.opportunityId);
      if (!current?.actionIds.has(id)) continue;
      const key = JSON.stringify([row.opportunityId, id]);
      contactKeys.add(key);
      if (current.answers.has(id)) answerKeys.add(key);
    }
    const contacts = contactKeys.size;
    out.push({
      mechanism: (items[0] ?? held.get(key)!).mechanism,
      channel: (items[0] ?? held.get(key)!).channel,
      contacts,
      answered: answerKeys.size,
      ...(contactScopeHeld ? { contactScopeHeld: true } : {}),
      agreements: accepted.length,
      ...(agreementReadingHeld ? { agreementReadingHeld: true } : {}),
      medianTimeToAgreementMs: median(elapsed),
      medianAcceptedOverOfferedBp: median(ratios),
      completed: completed.length,
      realizedContributionCents: completed.reduce((sum, one) => sum + (one.valueCents ?? 0), 0),
      economicReadingHeld: held.has(key), currency: completed[0]?.currency ?? null,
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
    // Filter a historical method row before adding the opportunity. Removing
    // it afterwards is order-dependent when a current failure also exists.
    // createdAt is recording chronology, not proof of occurrence chronology.
    if (input.methodChangedAt != null && reasonClass(reason) === 'METHOD') {
      const recorded = Date.parse(row.createdAt);
      const changed = Date.parse(input.methodChangedAt);
      if (!Number.isFinite(recorded) || !Number.isFinite(changed) || recorded < changed) continue;
    }
    // A deal fails once per opportunity for a given eligible reason.
    counts.set(reason, (counts.get(reason) ?? new Set()).add(row.opportunityId));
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
  methodFailures.sort((a, b) => b.repeats - a.repeats || a.reason.localeCompare(b.reason));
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
