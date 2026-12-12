/**
 * Research the path to the money for the openings a goal's plan rests on.
 *
 * A plan is only as good as the facts under each opening, and most of them
 * start unknown: how long until money is actually in the account, what it
 * costs, what has to go out first, what buyers really pay. The scenario engine
 * sweeps an unknown; it never learns it. So for the openings closest to being
 * a realistic plan — judged on every opening Brain holds, not only the few the
 * simulation fits — each missing fact that published sources can settle
 * becomes one narrow research need through the ordinary path: `raiseNeed`, the
 * same question key the engine-gap pass uses, `startDependentWork` turning it
 * into an idea, and the standing research grant deciding whether it runs. The
 * answer lands on the card through the evidence gate and the next plan reading
 * uses it.
 *
 * It asks for the path rather than a number: each step between first contact
 * and money in the account, who decides it, how long it takes and the payment
 * terms — because that is what turns "3 to 60 days" into a fact.
 *
 * Who pays, the published channel that reaches them, and a dated sign that
 * they want it now are published facts, and are asked: an opening missing its
 * REACHABLE_BUYER or CURRENT_DEMAND link had no question that could establish
 * it, so outside a deep dive it read "no payer" and "undated signal" for ever
 * (CAPABILITY:GOAL_PLAN.EVIDENCE.BUYER_PRICE, 0 of 56).
 *
 * What research cannot settle is not asked here: whether these buyers will say
 * yes is a test, and contacting them is a permission. How often comparable
 * buyers said yes is published, and is asked.
 */
import { createHash } from 'node:crypto';
import { isArrangementId } from '../cash/goalScenario.ts';
import { cashEventsOfKind, recordCashEvent } from '../../repos/cashMode.ts';
import { getOpportunity, listNeeds } from '../../repos/cashPortfolio.ts';
import { closeNeed, raiseNeed } from '../cash/needs.ts';
import { cardFact } from '../../repos/cashCardFacts.ts';
import { getCandidate } from '../../repos/russellCandidates.ts';
import { latestMissionForCandidate } from '../../repos/russellMissions.ts';
import { estimateQuestionKey, questionKey } from '../cash/conditions.ts';
import { diveOwnsItsQuestions, exposureQuestionUnanswerable } from '../cash/operate.ts';
import { parseBlockerKey } from '../../domain/types.ts';
import type { ChainLink, PlanReading } from './plan.ts';

/**
 * The smallest share of what is still needed an opening must be able to bring
 * to be worth researching. Several smaller sources may still make the goal,
 * but each has to matter: an opening that cannot bring a tenth of the gap even
 * if every buyer agreed costs research it can never repay.
 */
export { MIN_SHARE_WORTH_RESEARCHING } from './materiality.ts';
import { MIN_SHARE_WORTH_RESEARCHING } from './materiality.ts';

/** At most this many openings per goal get path research at once. */
export const PATH_RESEARCH_OPENINGS = 4;
/** And at most this many path questions open per goal at once. */
export const MAX_OPEN_PATH_QUESTIONS = 8;
/** A question whose research ended without an answer is asked again after this long… */
export const REASK_AFTER_MS = 24 * 60 * 60 * 1000;
/**
 * The ways one link of one opening is researched, in the order they are tried. A question is the same attempt when it
 * asks about the same opening and link on the same evidence, whatever its words or request key (release 04, F-13).
 */
export const RESEARCH_METHODS = ['DIRECT', 'OTHER_SOURCES', 'COMPARABLES'] as const;
export type ResearchMethod = (typeof RESEARCH_METHODS)[number];
/** …so at most this many times on one evidence state: one per method, and a question nobody can answer stops. */
export const MAX_ASKINGS = RESEARCH_METHODS.length;
/** The cash event each dispatched attempt records: its method, the evidence state it ran on, and why it could succeed. */
export const RESEARCH_ATTEMPT_EVENT = 'CASH_RESEARCH_ATTEMPT';

const METHOD_PROMISE: Record<ResearchMethod, string> = {
  DIRECT: 'asks the question directly',
  OTHER_SOURCES: 'reads kinds of source the direct search did not (the buyer’s or platform’s own terms, filings, trade publications, archived pages)',
  COMPARABLES: 'answers from the closest comparable published cases instead of this opening’s own',
};

export interface PriorAttempt {
  needId: string;
  method: ResearchMethod;
  /** When its research ended without an answer; null while it runs or if it never ran. */
  endedAt: string | null;
}
export interface EvidenceItem {
  id: string;
  at: string;
}

/** A short, order-free identity of an evidence state (the accepted claim ids and card facts on one link). */
export function evidenceDigest(items: readonly EvidenceItem[]): string {
  return createHash('sha256').update([...new Set(items.map((i) => i.id))].sort().join('\n')).digest('hex').slice(0, 16);
}

/**
 * The next way to research one link of one opening, from the attempts already made on it and the evidence it rests on
 * (pure). An attempt counts as tried on the current evidence when the evidence that existed when it ended (its own
 * output included) is the evidence there is now: a reworded question on the same evidence is the same attempt, and a
 * method that ended without an answer on unchanged evidence is never dispatched again. New evidence since the last
 * attempt ended is a different state, and the methods start again. Null method: every method is exhausted on this state.
 */
export function nextApproach(attempts: readonly PriorAttempt[], evidence: readonly EvidenceItem[]): { method: ResearchMethod | null; digest: string; tried: ResearchMethod[]; newEvidence: string[]; why: string } {
  const digest = evidenceDigest(evidence);
  const ended = attempts.filter((a): a is PriorAttempt & { endedAt: string } => a.endedAt !== null).sort((a, b) => a.endedAt.localeCompare(b.endedAt));
  const onThis = ended.filter((a) => evidenceDigest(evidence.filter((e) => e.at <= a.endedAt)) === digest);
  const tried = RESEARCH_METHODS.filter((m) => onThis.some((a) => a.method === m));
  const last = ended[ended.length - 1];
  const newEvidence = last ? evidence.filter((e) => e.at > last.endedAt).map((e) => e.id) : [];
  const method = RESEARCH_METHODS.find((m) => !tried.includes(m)) ?? null;
  const why =
    ended.length === 0
      ? 'the first attempt on this link'
      : method === null
        ? `every method (${tried.join(', ')}) ended without an answer on unchanged evidence (${evidence.length} item(s)); not dispatched again until new evidence about this link arrives`
        : tried.length === 0
          ? `new evidence since the last attempt ended (${newEvidence.length} item(s): ${newEvidence.slice(0, 5).join(', ')}): the earlier methods ran on a different evidence state, so ${method} ${METHOD_PROMISE[method]} again`
          : `${tried.join(', ')} ended without an answer on unchanged evidence; ${method} ${METHOD_PROMISE[method]}`;
  return { method, digest, tried, newEvidence, why };
}

/** The method a question was asked by, read from its recorded attempt or, for one asked before they were, its words. */
function methodOfWords(nextStep: string | null): ResearchMethod {
  if (/comparable published cases/.test(nextStep ?? '')) return 'COMPARABLES';
  if (/Do not repeat that approach/.test(nextStep ?? '')) return 'OTHER_SOURCES';
  return 'DIRECT';
}

/**
 * Every attempt on one link of one opening — this pass's own question key and any other path's question that names
 * the same field (`blocker_key` FIELD:<field>) — and the evidence that link rests on: accepted, live claims from those
 * attempts' research and from the opening's own discovery and deep dive, and the card's evidence for the field.
 */
export async function attemptHistory(opportunityId: string, field: string, key: string) {
  const { getDb } = await import('../../db/database.ts');
  const db = getDb();
  // One quantity, every key it is raised under: a question on the capital alias is an attempt on the exposure, and back.
  const fields = quantityFields(field);
  const needs = await db.all<{ id: string; request_key: string | null; state: string; candidate_id: string | null; next_step: string | null }>(
    `SELECT id, request_key, state, candidate_id, next_step FROM cash_needs WHERE opportunity_id = ? AND state <> 'RESOLVED' AND (request_key = ? OR blocker_key IN (${fields.map(() => '?').join(', ')}))`,
    [opportunityId, key, ...fields.map((f) => `FIELD:${f}`)],
  );
  const recorded = new Map<string, ResearchMethod>();
  for (const e of await cashEventsOfKind(opportunityId, RESEARCH_ATTEMPT_EVENT)) {
    const d = e.detail as { needId?: unknown; method?: unknown };
    if (typeof d.needId === 'string' && RESEARCH_METHODS.includes(d.method as ResearchMethod)) recorded.set(d.needId, d.method as ResearchMethod);
  }
  const attempts: Array<PriorAttempt & { state: string; requestKey: string | null; candidateId: string | null; reason: string | null; byThisPass: boolean }> = [];
  for (const n of needs) {
    const ending = await attemptEnding(n.candidate_id);
    // `byThisPass`: raised here, in this pass's words (it recorded the attempt); otherwise another path's question.
    attempts.push({ needId: n.id, method: recorded.get(n.id) ?? methodOfWords(n.next_step), endedAt: ending?.at ?? null, reason: ending?.reason ?? null, state: n.state, requestKey: n.request_key, candidateId: n.candidate_id, byThisPass: recorded.has(n.id) });
  }
  const candidates = needs.map((n) => n.candidate_id).filter((c): c is string => !!c);
  const opp = await db.get<{ orchestration_id: string | null; validation_orchestration_id: string | null }>(`SELECT orchestration_id, validation_orchestration_id FROM cash_opportunities WHERE id = ?`, [opportunityId]);
  const orchestrations = [opp?.orchestration_id, opp?.validation_orchestration_id].filter((o): o is string => !!o);
  if (candidates.length) {
    const rows = await db.all<{ orchestration_id: string | null }>(`SELECT orchestration_id FROM russell_missions WHERE candidate_id IN (${candidates.map(() => '?').join(', ')})`, candidates);
    for (const r of rows) if (r.orchestration_id) orchestrations.push(r.orchestration_id);
  }
  const evidence: EvidenceItem[] = orchestrations.length
    ? (
        await db.all<{ id: string; created_at: string }>(
          `SELECT id, created_at FROM research_claims WHERE accepted = 1 AND invalidation_met_at IS NULL AND orchestration_id IN (${[...new Set(orchestrations)].map(() => '?').join(', ')})`,
          [...new Set(orchestrations)],
        )
      ).map((c) => ({ id: c.id, at: c.created_at }))
    : [];
  for (const f of fields) {
    const fact = await cardFact(opportunityId, f);
    if (fact && fact.kind === 'EVIDENCE' && fact.claimId) evidence.push({ id: `fact:${fact.claimId}`, at: fact.updatedAt });
  }
  return { attempts, evidence };
}

const FIELDS_FOR: Partial<Record<ChainLink, { field: string; ask: string }[]>> = {
  /*
   * The answers land on the columns the link is judged on (answers.ts COLUMN:
   * `payer` -> payer, `access` -> reachable_channel), through the evidence gate.
   */
  REACHABLE_BUYER: [
    {
      field: 'payer',
      ask:
        'Name who pays for exactly this: the kind of organisation or person that is published as buying it, the role inside it that ' +
        'decides and pays, with a source and date for each. A buyer only described as "businesses" or "companies" is not a payer.',
    },
    {
      field: 'access',
      ask:
        'Find the published channel through which these buyers can be reached for this offer — a directory, register, marketplace ' +
        'category, association list or the buyers’ own published contact pages — with its source, how many buyers it reaches, and ' +
        'what acquiring each buyer through it costs where that is published (ad spend, listing or platform fees, referral commission).',
    },
  ],
  /*
   * `buyingEvidence` writes buying_signal with signal_observed_at taken from the
   * claim's own date, and answers.ts refuses one without a date.
   */
  CURRENT_DEMAND: [
    {
      field: 'buyingEvidence',
      ask:
        'Find a dated public sign that buyers of exactly this kind want it now — a posted request, job or RFQ, a tender, a forum or ' +
        'marketplace post asking for it — quoting it with its source and the date it was published. The date is when the request ' +
        'was posted, never when the page was last modified or retrieved; an undated sign is not evidence.',
    },
  ],
  SETTLES_IN_TIME: [
    {
      field: 'timeToFirstCash',
      ask:
        'Lay out the path from first contact to money actually in the seller’s account: each step, who decides it, ' +
        'how long each takes, and the published payment or payout terms — then state the days from start to usable cash, and the ' +
        'refund, chargeback or dispute window and any obligation still owed to the buyer after payment, with how either changes the money kept.',
    },
  ],
  ECONOMICS: [
    { field: 'directCosts', ask: 'Find the published costs of delivering one sale: tools, materials, fees, subcontracted work, shipping — and the recurring costs that continue while the offer runs (subscriptions, platform fees, service still owed to the buyer).' },
    /*
     * The peak cash out is asked as `exposure`, the card's load-bearing field (card.ts, owner BRAIN_RESEARCH), whose answer
     * lands on `peak_funding_cents` (answers.ts COLUMN). It was asked as `requiredCapital` — a field Brain *proposes* from
     * the published direct costs (validation.ts) and that has no column — so no research answer could ever reach the
     * exposure, every FIELD:exposure need stayed open, and attemptHistory (keyed on FIELD:<field>) never saw those needs
     * (ORIGINATED:UNMET_NEED:field-exposure, 85 of 356 openings blocked on it).
     *
     * The ask opens with the card's own question verbatim (card.ts `exposure.task`, the text every FIELD:exposure need
     * carries), so the need and the research put to it are one question. Most openings blocked on it are ones where
     * nothing goes out before payment — an employment role, a bug bounty, a submission paid on acceptance — and the
     * answer that settles those is a sourced zero: a published page showing the seller pays nothing to apply, submit or
     * take part (answers.ts `figureFor` reads "USD 0" as 0 cents). The ask therefore names zero as an answer, sourced
     * like any other figure, and never asks for payment terms where nothing goes out — the peak is the most negative
     * point of the cumulative cash curve (Lehmann), and with no outflow there is no negative point to time. Where money
     * does go out first, the terms that decide when it comes back are what set the peak, so they are asked for then.
     * A zero must still rest on a source that shows there is no upfront cost; an unsourced zero is not an answer.
     */
    {
      field: 'exposure',
      ask:
        'State the maximum cash out before the money is usable. For one sale, engagement, application or submission, find ' +
        'what the seller must pay before being paid — materials or stock, subcontractors, tools, entry, listing, platform or ' +
        'application fees, acquisition spend — each with its source and date. If the published terms show nothing is paid ' +
        'up front (an employer hiring, a bounty or submission paid on acceptance, a free listing), the answer is 0 in the ' +
        'opening’s currency: quote the page that shows no fee or purchase is required. If money does go out first, say when ' +
        'it leaves and the published payment terms that decide when money comes back (deposit, milestone or progress payments, ' +
        'net days, payout holds, retention), then give the peak as one figure in the opening’s currency.',
    },
  ],
  MARKET_VOLUME: [
    {
      field: 'buyerVolume',
      ask:
        'Count how many buyers of exactly this kind exist and can be reached through a published channel — a directory, ' +
        'register, association list or marketplace category, with its number and source — and how often one buyer buys this ' +
        '(weekly, monthly, yearly or once). State both as numbers; "many" or "thousands" is not a count.',
    },
  ],
  /*
   * Whether buyers say yes is finally a test, but how often buyers of this kind
   * say yes to offers like it is published, and the quant engine estimates
   * sales from it before Brain has made any (owner, 2026-11-03).
   */
  CONVERSION: [
    {
      field: 'conversionRates',
      ask:
        'Find published reply and close rates for selling this kind of offer to buyers of exactly this kind through a channel run ' +
        'online: the share of prospects contacted who reply with interest, and the share of those who buy, each as a percentage ' +
        'with its source, date and the population it was measured on.',
    },
  ],
  OFFER_AND_PRICE: [
    { field: 'revenueRange', ask: 'Find what buyers are published as actually paying for this — a figure or a range, each with its source and date.' },
  ],
  /*
   * Who does the work is a published fact — a provider's own terms, a quote, a listing — and its answer lands on
   * `fulfillment_owner` through the evidence gate (answers.ts COLUMN). With no question here a route's named fulfiller
   * stayed Brain's own proposal, which `fulfilmentCheck` rightly refuses, and nothing could ever establish the link
   * (rehearsal, 2026-11-30).
   */
  FULFILMENT: [
    {
      field: 'fulfillment',
      ask:
        'Name who would actually deliver this to the buyer — a provider, studio, contractor, platform or tool — with its published ' +
        'terms or quote, how many orders it can take and how fast, and what it requires of the seller, each with its source and date.',
    },
  ],
};

/** The chain link a research field's answer establishes, or null for a field no link asks (pure). */
export function linkOfField(field: string): ChainLink | null {
  for (const [link, asks] of Object.entries(FIELDS_FOR)) if ((asks ?? []).some((a) => a.field === field)) return link as ChainLink;
  return null;
}
const ASK_BY_FIELD = new Map(Object.values(FIELDS_FOR).flatMap((asks) => asks ?? []).map((a) => [a.field, a] as const));

/** The question research is put for a field, or null for a field this pass never asks (pure). */
export function askFor(field: string): string | null {
  return ASK_BY_FIELD.get(askedField(field))?.ask ?? null;
}

/**
 * A field a plan reading may name that research answers under another field: the plan's capital condition
 * (`requiredCapital`, revisionForecast.ts CARD_FIELD) is the peak cash out, which research asks — once per opening — as
 * `exposure`.
 */
const ASKED_AS: Readonly<Record<string, string>> = Object.freeze({ requiredCapital: 'exposure' });

/** The field research asks for a field a plan, a pathway or a priority names (pure). */
export function askedField(field: string): string {
  return ASKED_AS[field] ?? field;
}

/**
 * Every card key one quantity is recorded under, the asked field first (pure). The peak cash out is asked as `exposure`,
 * but other paths still raise it — and research still answers it — as `requiredCapital` (revisionForecast.ts CARD_FIELD,
 * researchOperation.ts's funnel, pathways.ts, the engine card's researchable fields), and goalScenario.ts reads an
 * evidenced `requiredCapital` as research's capital over a route's own unevidenced `peak_funding_cents`. Read through one
 * key, a question under the other was a second open attempt on the same quantity, and an answer under the other was
 * asked again as if nothing had established it (finding F5, field-exposure attempt 3).
 */
export function quantityFields(field: string): string[] {
  const asked = askedField(field);
  return [asked, ...Object.keys(ASKED_AS).filter((alias) => ASKED_AS[alias] === asked)];
}

/**
 * The fact that establishes a field's quantity under any of its keys — a source's or a person's, never Brain's own
 * proposal — or null (reads the card). The asked key is preferred; an alias counts only when the asked key holds none.
 */
export async function establishedFact(opportunityId: string, field: string) {
  for (const f of quantityFields(field)) {
    const fact = await cardFact(opportunityId, f);
    if (fact && fact.value !== null && fact.kind !== 'RECOMMENDATION') return { field: f, fact };
  }
  return null;
}

/** Every field this pass can ask, with the link it establishes (pure): what its answers must be able to land on. */
export function researchFields(): { link: ChainLink; field: string }[] {
  return Object.entries(FIELDS_FOR).flatMap(([link, asks]) => (asks ?? []).map((a) => ({ link: link as ChainLink, field: a.field })));
}

/**
 * The card fields the adopted plan's research priority asks of one opening
 * (C-9): its `plan:` conditions decided RESEARCH_FIRST. Each goes through the
 * ordinary question door below, keyed per opening and field as every path
 * question is. Pure.
 */
export function planFieldsFor(reading: Pick<PlanReading, 'researchPriority'>, opportunityId: string): string[] {
  return [
    ...new Set(
      (reading.researchPriority ?? [])
        .filter((one) => one.variable.startsWith('plan:') && one.opportunityId === opportunityId && one.decision === 'RESEARCH_FIRST' && one.field && ASK_BY_FIELD.has(askedField(one.field)))
        .map((one) => askedField(one.field!)),
    ),
  ];
}

/**
 * Fields whose card task cannot produce an answer that lands, so this pass's words replace a card question's wherever
 * one is still queued — on every opening, not only the ones a goal reading considers. `exposure`: the card asks "State
 * the maximum cash out before the money is usable.", which produced no figure on 85 of 356 openings
 * (ORIGINATED:UNMET_NEED:field-exposure); the peak cash out is read from the outflows' timing and the payment terms
 * (Lehmann), and this pass asks for exactly those — and names a sourced zero where nothing goes out before payment.
 */
export const RESEARCH_WORDING_GOVERNS: ReadonlySet<string> = new Set(['exposure']);
/** At most this many queued card questions are reworded per pass, so one pass's writes stay bounded. */
export const MAX_REWORDED_PER_PASS = 50;

/**
 * Reword every queued card question on a RESEARCH_WORDING_GOVERNS field in this project (repair F3).
 *
 * The goal pass reaches only the openings its reading considers, so the 86 openings blocked on FIELD:exposure kept the
 * card's words. A question qualifies when it is OPEN under the card's own key (`questionKey`, what operate.ts raises),
 * blocked on `FIELD:<field>`, not yet picked up by research (no idea: nothing ran, so nothing is lost), and was not
 * raised by this pass. It is withdrawn and raised again under the same key and blocker in this pass's words, with the
 * method `nextApproach` picks from the attempts already made on that link — so no capacity is added, no strategy is
 * repeated, and an exhausted link is left as it is. A question research already holds is never touched.
 */
export async function rewordQueuedQuestions(input: { projectId: string; dryRun?: boolean; note?: (line: string) => void }): Promise<string[]> {
  const note = input.note ?? (() => {});
  const raised: string[] = [];
  const open = await listNeeds({ projectId: input.projectId, states: ['OPEN'] });
  for (const need of open) {
    if (raised.length >= MAX_REWORDED_PER_PASS) break;
    if (!need.opportunityId || need.candidateId || !need.blockerKey?.startsWith('FIELD:')) continue;
    const field = need.blockerKey.slice('FIELD:'.length);
    const ask = ASK_BY_FIELD.get(field);
    if (!ask || !RESEARCH_WORDING_GOVERNS.has(field)) continue;
    const key = questionKey(need.opportunityId, field);
    if (need.requestKey !== key) continue;
    const history = await attemptHistory(need.opportunityId, field, key);
    if (history.attempts.some((a) => a.needId === need.id && a.byThisPass)) continue;
    const opportunity = await getOpportunity(need.opportunityId);
    if (!opportunity || diveOwnsItsQuestions(opportunity)) continue;
    // The question reconcileDiscoverableGaps withdraws is not raised again here (noExposureToAsk).
    const noExposure = noExposureToAsk(opportunity, field);
    if (noExposure) {
      note(`${opportunity.title.slice(0, 60)} ${field}: not reworded — ${noExposure}`);
      continue;
    }
    // Already on the card under any key the quantity is recorded as (an evidenced `requiredCapital` is the exposure): nothing to ask.
    if (await establishedFact(opportunity.id, field)) continue;
    const approach = nextApproach(history.attempts, history.evidence);
    if (!approach.method) {
      note(`${opportunity.title.slice(0, 60)} ${field}: card question left as it is — ${approach.why}`);
      continue;
    }
    const lastReason = [...history.attempts].filter((a) => a.endedAt).sort((a, b) => (a.endedAt! < b.endedAt! ? -1 : 1)).pop()?.reason ?? null;
    const nextStep = stepFor(ask.ask, approach, lastReason);
    if (input.dryRun) {
      note(`${opportunity.title.slice(0, 60)} ${field}: would reword the queued card question (${approach.method})`);
      continue;
    }
    const closed = await closeNeed({
      needId: need.id,
      to: 'WITHDRAWN',
      resolution: `Replaced before any research ran by the path question on the same field, under the same key: ${approach.why}.`,
      actorUserId: 'BRAIN',
    });
    if (!closed.ok) continue;
    const again = await raiseNeed({
      projectId: input.projectId,
      opportunityId: opportunity.id,
      actorRef: 'BRAIN',
      blockedAction: need.blockedAction,
      whyItMatters: need.whyItMatters,
      recommendedPath: nextStep,
      setupEffort: need.setupEffort,
      nextStep,
      completionCondition: need.completionCondition ?? `The ${field} is recorded on this card.`,
      blocksState: need.blocksState,
      requestKey: key,
      blockerKey: parseBlockerKey(`FIELD:${field}`),
    });
    if (!again.ok) {
      note(`${opportunity.title.slice(0, 60)} ${field}: reworded question refused — ${again.reason}`);
      continue;
    }
    raised.push(again.value.id);
    await recordCashEvent({
      projectId: input.projectId,
      opportunityId: opportunity.id,
      kind: RESEARCH_ATTEMPT_EVENT,
      actorRef: 'BRAIN',
      summary: `Research on the ${field} (${approach.method}): the queued card question, in the path question's words`,
      detail: { needId: again.value.id, field, link: linkOfField(field), method: approach.method, evidenceDigest: approach.digest, evidenceItems: history.evidence.length, tried: approach.tried, newEvidence: approach.newEvidence, why: approach.why, replacedNeedId: need.id },
    });
    note(`${opportunity.title.slice(0, 60)} ${field}: queued card question reworded (${approach.method})`);
  }
  return raised;
}

/**
 * The part of a plan reading this pass reads, and nothing more. A full
 * `PlanReading` satisfies it; a caller that builds one by hand — a test —
 * must supply every field here, so a field the pass starts reading has to be
 * added to this type and then to every hand-built reading, instead of a cast
 * hiding that the reading no longer has production's shape.
 */
export type PathResearchReading = Pick<PlanReading, 'considered' | 'researchPriority' | 'executionPolicy' | 'sales' | 'portfolio' | 'pathways'> & {
  target: Pick<PlanReading['target'], 'remainingCents'>;
};

export async function researchGoalPaths(input: {
  reading: PathResearchReading;
  projectId: string;
  now?: Date;
  /** Each opening's outcome in words, for the operator readout. */
  trace?: string[];
  /** Decide only: raise and withdraw nothing. */
  dryRun?: boolean;
  /**
   * Research surfaces idle with nothing waiting. Each one lets one more
   * opening, and two more questions, be researched at once — the caps below
   * are a floor for a busy fleet, not a ceiling on an idle one.
   */
  spare?: number;
  /**
   * The applied lane remedies' instructions (`remedyInstructions`): a change
   * the research allocation made to how this goal's questions are asked. Every
   * question raised here carries it, so the change reaches the work.
   */
  remedyInstruction?: string;
  /**
   * The current planning revision's selected openings and the chain links its ESTIMATE quantities stand in for
   * (`revisionPlanOpenings`). Brain's planner may not weigh an opening a session selected, so nothing else asks for the
   * evidence that revision rests on (production, 2026-12-01: the selected postcard edition's price and route size were
   * estimates, and no question asked for either). Each is asked first and kept outside the shared caps, as an opening
   * being sold is; every question is still deduplicated, re-asked only after a failed asking, and asked at most
   * MAX_ASKINGS times.
   */
  planOpenings?: readonly { opportunityId: string; title: string; links: readonly ChainLink[]; estimates?: readonly { name: string; link: ChainLink }[] }[];
  /** The goal this research serves: its own terms decide which openings may be asked about (release 03). */
  goalId?: string;
}): Promise<string[]> {
  const spare = Math.max(0, Math.trunc(input.spare ?? 0));
  const openingCap = PATH_RESEARCH_OPENINGS + spare;
  const questionCap = MAX_OPEN_PATH_QUESTIONS + 2 * spare;
  const note = (line: string) => input.trace?.push(line);
  const now = input.now ?? new Date();
  const raised: string[] = [];
  // An estimated arrangement has no opening row to raise a question on: its research is the constructed round (§82).
  const planned = new Map((input.planOpenings ?? []).filter((one) => one.links.length > 0 && !isArrangementId(one.opportunityId)).map((one) => [one.opportunityId, one] as const));
  const weighed = input.reading.considered.filter((one) => !isArrangementId(one.opportunityId));
  // A planned opening Brain's planner also weighs keeps its own entry, with the revision's estimated links added to it.
  const considered = [
    ...weighed.map((one) => (planned.has(one.opportunityId) ? { ...one, missing: [...new Set([...one.missing, ...planned.get(one.opportunityId)!.links])] } : one)),
    ...[...planned.values()].filter((one) => !weighed.some((w) => w.opportunityId === one.opportunityId)).map((one) => ({
      opportunityId: one.opportunityId,
      title: one.title,
      modelled: false,
      missing: [...one.links],
      supportedReach: 0,
      potentialReach: null,
      competitiveAward: false,
      volumeEstablished: !one.links.includes('MARKET_VOLUME'),
      paysOnce: false,
    }) as unknown as (typeof weighed)[number]),
  ];
  const ids = new Set(considered.map((one) => one.opportunityId));
  // Every opening blocked on a field whose card words cannot be answered, not only those this reading considers.
  await rewordQueuedQuestions({ projectId: input.projectId, dryRun: input.dryRun, note });
  const open = await listNeeds({ projectId: input.projectId, states: ['OPEN'] });
  const keys = new Set(open.map((one) => one.requestKey).filter((one): one is string => !!one));
  /*
   * The cap counts questions whose research is still alive. Production,
   * 2026-10-29: 161 questions sat OPEN on these openings with their research
   * long dead, and counting them filled the cap of eight before the loop
   * began, so nothing was ever asked or asked again.
   */
  let openHere = 0;
  for (const one of open) {
    if (!one.opportunityId || !ids.has(one.opportunityId) || !one.requestKey?.startsWith('question:')) continue;
    if (await researchAlive(one.candidateId)) openHere += 1;
  }

  /*
   * The questions that could change the next decision first: ways that pay in
   * steps before an award, then the openings the plan is actually built from,
   * then the ones closest to complete, then the largest supported reach. The
   * rest wait; they never stop discovery, which runs on its own counter.
   */
  const remaining = input.reading.target.remainingCents / 100;
  const floor = remaining * MIN_SHARE_WORTH_RESEARCHING;
  const potential = (one: (typeof considered)[number]) => Math.max(one.supportedReach, one.potentialReach ?? 0);
  // Biggest possible contribution first, so research goes where an answer can
  // change what Brain pursues; an award only after ways that pay in steps.
  // The quant engine's best combination is what the plan rests on: its members' facts first.
  const inBest = new Set(input.reading.portfolio?.best?.members.map((one) => one.opportunityId) ?? []);
  const order = [...considered].sort(
    (a, b) =>
      Number(a.competitiveAward) - Number(b.competitiveAward) ||
      Number(inBest.has(b.opportunityId)) - Number(inBest.has(a.opportunityId)) ||
      potential(b) - potential(a) ||
      b.supportedReach - a.supportedReach ||
      a.missing.length - b.missing.length,
  );
  /*
   * What the run measured (§79): an unknown whose answer cannot change the
   * choice of strategy is not researched, and one that waiting for would cost
   * the deadline is acted on or learned by doing instead. Questions that do
   * change the choice go first, largest value first.
   */
  const priority = new Map<string, NonNullable<PlanReading['researchPriority']>[number]>();
  for (const one of input.reading.researchPriority ?? []) if (one.opportunityId && one.field) priority.set(`${one.opportunityId}:${askedField(one.field)}`, one);
  const valueOf = (id: string) => Math.max(0, ...[...priority.values()].filter((one) => one.opportunityId === id && one.decision === 'RESEARCH_FIRST').map((one) => one.value));
  /*
   * The reasoning loop (§93): pathways whose unknowns could move the plan go
   * first after the measured priority, and a research move on a pathway —
   * where its buyers are reached, who fulfils it, how many buyers there are —
   * adds to the question on the same field the figure the transaction must hit.
   * Its constructed moves (a different transaction from the same evidence)
   * are asked as constructed rounds, not here.
   */
  const swing = new Map<string, number>();
  for (const one of input.reading.pathways?.informationValue ?? []) {
    swing.set(one.opportunityId, Math.max(swing.get(one.opportunityId) ?? 0, one.swing + (one.changesPlan ? remaining : 0)));
  }
  const movesOf = new Map<string, { field: string; mustHit: string }[]>();
  for (const pathway of input.reading.pathways?.pathways ?? []) {
    const asks = pathway.moves.filter((move) => move.action === 'RESEARCH' && move.field && move.mustHit).map((move) => ({ field: askedField(move.field!), mustHit: move.mustHit! }));
    if (asks.length > 0) movesOf.set(pathway.opportunityId, asks);
  }
  if (swing.size > 0 || priority.size > 0) {
    order.sort((a, b) => valueOf(b.opportunityId) - valueOf(a.opportunityId) || (swing.get(b.opportunityId) ?? 0) - (swing.get(a.opportunityId) ?? 0));
  }
  let openings = 0;
  const squeeze = input.reading.executionPolicy === 'SQUEEZE';
  const selling = new Set((input.reading.sales ?? []).map((one) => one.opportunityId));
  /*
   * An opening being sold is researched first and outside the shared caps
   * (production, 2026-11-07, Goals plan 42349305781: 25 live path questions
   * on other openings against a cap of 8, so the one sale got no demand,
   * price or market-size question at all). It is bounded anyway: at most
   * MAX_CONCURRENT_SALES openings, each question deduplicated and asked at
   * most MAX_ASKINGS times.
   */
  if (squeeze) order.sort((a, b) => Number(selling.has(b.opportunityId)) - Number(selling.has(a.opportunityId)));
  // The revision's own openings first: an answer there changes the plan that is being reviewed now.
  if (planned.size) order.sort((a, b) => Number(planned.has(b.opportunityId)) - Number(planned.has(a.opportunityId)));
  for (const one of order) {
    const beingSold = (squeeze && selling.has(one.opportunityId)) || planned.has(one.opportunityId);
    if ((openings >= openingCap || openHere >= questionCap) && !beingSold) break;
    /*
     * Research runs beside a SQUEEZE goal's sales and never ahead of them
     * (owner, 2026-11-06, twice): an opening being sold is still asked what
     * buyers pay, how many buyers exist and how often they buy — the
     * quantitative demand, price and market-size evidence the plan models —
     * while its offers go out. Nothing here gates a sale: a question is a need
     * raised for research, and the sale reads none of them.
     */
    const sold = (squeeze && selling.has(one.opportunityId)) || planned.has(one.opportunityId);
    // A link held only by transfer is still asked directly (`ConsideredOpening.transferred`); an answered field is skipped below.
    let asks = [...one.missing, ...(one.transferred ?? []).filter((link) => !one.missing.includes(link))].flatMap((link) => FIELDS_FOR[link] ?? []);
    if (sold && !one.volumeEstablished && !asks.some((a) => a.field === 'buyerVolume')) asks = [...asks, FIELDS_FOR.MARKET_VOLUME![0]!];
    // The adopted plan's own conditions on this opening (C-9): what its sweep found the plan needs or swings on.
    for (const field of planFieldsFor(input.reading, one.opportunityId)) {
      const ask = ASK_BY_FIELD.get(field);
      if (ask && !asks.some((a) => a.field === field)) asks = [...asks, ask];
    }
    if (asks.length === 0 && (one.volumeEstablished !== false || one.competitiveAward)) continue;
    /*
     * Worth asking about only if the answer could change what Brain pursues.
     * An opening whose most, even with every buyer agreeing, is under a tenth
     * of the gap is not researched further: its costs and timing cannot make
     * it a plan. One with no price buyers are shown to pay — none at all, or
     * only a guess — is asked one thing first, what buyers actually pay,
     * because that answer decides whether anything else is worth asking.
     */
    // Judged by size only once its volume is known or it pays once by nature (see materiality.ts).
    const sizeKnown = one.volumeEstablished !== false || one.competitiveAward || one.paysOnce === true;
    // Too small to research — unless it is being sold: how many buyers exist is what could make it larger.
    if (sizeKnown && potential(one) < floor && one.potentialReach !== null && !sold) {
      note(`${one.title.slice(0, 60)}: too small to matter — at most ${Math.round(potential(one))} of the ${Math.round(remaining)} still needed, even if every buyer agreed`);
      continue;
    }
    if (one.supportedReach < floor && !sold) {
      // (An opening being sold keeps every question it has: its research runs beside the sale.)
      // No supported price big enough yet: what buyers actually pay decides
      // whether anything else about it is worth asking, so ask that alone.
      asks = [FIELDS_FOR.OFFER_AND_PRICE![0]!];
      // Who pays is asked beside what they pay: a price with no payer behind it stays a guess ("price a guess").
      if (one.missing.includes('REACHABLE_BUYER')) asks = [...asks, FIELDS_FOR.REACHABLE_BUYER![0]!];
      // Small per sale with volume unknown: how many buyers, how often, is asked beside the price.
      if (!sizeKnown) asks = [...asks, FIELDS_FOR.MARKET_VOLUME![0]!];
    } else if (!one.volumeEstablished && one.supportedReach < remaining && !one.competitiveAward && !asks.some((a) => a.field === 'buyerVolume')) {
      // One deal cannot carry the goal: whether it sells again — how many
      // buyers, how often — is investigated, never assumed (§81).
      asks = [...asks, FIELDS_FOR.MARKET_VOLUME![0]!];
    }
    const moves = movesOf.get(one.opportunityId) ?? [];
    // The question keeps its method and gains the figure the transaction must hit, so the answer is read against the goal.
    asks = asks.map((a) => {
      const move = moves.find((one) => one.field === a.field);
      return move ? { ...a, ask: `${a.ask} For this to matter to the goal: ${move.mustHit}.` } : a;
    });
    const opportunity = await getOpportunity(one.opportunityId);
    if (!opportunity) continue;
    // Instruction fidelity (release 03): this goal's own terms decide whether its research may ask about an opening.
    if (input.goalId) {
      const { goalTermsRefusal, recordGoalTermsRefusal } = await import('../research/researchOperation.ts');
      const byGoal = await goalTermsRefusal(opportunity, now, [input.goalId]);
      if (byGoal) {
        note(`${one.title.slice(0, 60)}: not asked — ${byGoal.reason.slice(0, 200)}`);
        if (!input.dryRun) await recordGoalTermsRefusal(byGoal, { projectId: input.projectId, operation: 'path_research', workRef: `${input.goalId}:${opportunity.id}` });
        continue;
      }
    }
    if (diveOwnsItsQuestions(opportunity)) {
      note(`${one.title.slice(0, 60)}: its deep dive owns these questions (${opportunity.validationState})`);
      continue;
    }
    // An opening counts toward the budget only when it gets live research:
    // spending the budget on openings where nothing could be asked left the
    // next ones unresearched.
    let actedHere = false;
    for (const { field, ask } of asks) {
      if (openHere >= questionCap && !sold) break;
      const measured = priority.get(`${one.opportunityId}:${field}`);
      // A sale's demand, price and market size are researched beside it whatever the run ranked them.
      if (measured && measured.decision !== 'RESEARCH_FIRST' && !sold) {
        note(`${one.title.slice(0, 60)} ${field}: not asked — ${measured.decision.toLowerCase().replace(/_/g, ' ')}: ${measured.reason}`);
        continue;
      }
      const noExposure = noExposureToAsk(opportunity, field);
      if (noExposure) {
        note(`${one.title.slice(0, 60)} ${field}: not asked — ${noExposure}`);
        continue;
      }
      let key = questionKey(opportunity.id, field);
      let nextStep = ask;
      // Already established from a source or by a person: asking again would
      // be settled the instant it was raised and re-raised on the next read.
      // Under any key the quantity is recorded as: an evidenced `requiredCapital` is the exposure research already answered.
      const established = await establishedFact(opportunity.id, field);
      const known = established?.fact ?? null;
      if (known) {
        /*
         * …unless the plan under review still estimates a quantity this field stands for: then the recorded fact did
         * not establish that quantity (it is broader, or about another population, place or time), and the exact
         * quantity is asked under its own key (production, 2026-12-01: the selected postcard edition's price and route
         * homes were estimates while the card held a US-wide price and a county buyer count, so neither was ever asked).
         */
        const link = linkOfField(field);
        const estimate = (planned.get(opportunity.id)?.estimates ?? []).find((e) => e.link === link);
        if (!estimate) {
          note(`${one.title.slice(0, 60)} ${field}: already established (${String(known.value).slice(0, 40)})`);
          continue;
        }
        key = estimateQuestionKey(opportunity.id, field, estimate.name);
        nextStep = `The plan under review estimates "${estimate.name}" for "${opportunity.title.slice(0, 120)}". The card's ${field} ("${String(known.value).slice(0, 160)}") does not establish that exact quantity. Find a dated, published source that states it for this opening's own buyers, place and timeframe, or say that none exists. ${ask}`;
      }
      /*
       * Repeated research is recognized by the opening, the link and the evidence it rests on — never by the exact
       * request key (release 04, F-13). Every question on this field of this opening counts, this pass's own and any
       * other path's (`blocker_key` FIELD:<field>), whatever its words: a question withdrawn elsewhere and asked again,
       * or the same link asked in other words, is the same attempt on the same evidence.
       */
      const history = await attemptHistory(opportunity.id, field, key);
      const openAttempts = history.attempts.filter((a) => a.state === 'OPEN');
      let waiting = false;
      let lastReason: string | null = null;
      const replaced = new Set<string>();
      for (const a of openAttempts) {
        // Asked again only when that research ended without an answer a while ago (production held 161 such questions
        // OPEN for ever, their missions FAILED, so the openings a goal rests on were never researched again).
        const ended = await endedWithoutAnswer(a.candidateId, now);
        if (ended) {
          lastReason = ended.reason;
          continue;
        }
        /*
         * Another path's question under this very key that no research has picked up yet (no idea, so nothing ran):
         * it is replaced by this pass's question, never waited on. This pass and operate.ts share `questionKey` and
         * `FIELD:<field>`, so waiting on it meant the card's words ("State the maximum cash out before the money is
         * usable.") were the only ones ever researched and this pass's — the payments, their timing, the payment terms
         * — never reached the work (ORIGINATED:UNMET_NEED:field-exposure, repair F3). Nothing ran, so nothing is lost
         * and no method counts as tried; the replacement keeps the key and the blocker, so it is still one question.
         */
        if (!a.candidateId && !a.byThisPass && a.requestKey === key) {
          replaced.add(a.needId);
          continue;
        }
        const alive = await researchAlive(a.candidateId);
        if (alive) actedHere = true;
        note(`${one.title.slice(0, 60)} ${field}: ${alive ? 'being researched' : 'ended less than a day ago, or its finished research is with the application pass'}${a.requestKey === key ? '' : ` (asked by another path: ${a.requestKey ?? a.needId})`}`);
        waiting = true;
        break;
      }
      if (waiting) continue;
      const approach = nextApproach(history.attempts, history.evidence);
      if (!approach.method) {
        note(`${one.title.slice(0, 60)} ${field}: exhausted — ${approach.why}`);
        continue;
      }
      if (input.dryRun) {
        note(`${one.title.slice(0, 60)} ${field}: would ask (${approach.method}: ${approach.why.slice(0, 120)})`);
        actedHere = true;
        continue;
      }
      let withdrawn = true;
      for (const a of openAttempts.filter((x) => x.requestKey === key)) {
        const closed = await closeNeed({
          needId: a.needId,
          to: 'WITHDRAWN',
          resolution: replaced.has(a.needId)
            ? `Replaced before any research ran by the goal's path question on the same field, under the same key: ${approach.why}.`
            : `Its research ended without an answer (${lastReason ?? 'no reason recorded'}); asked again: ${approach.why}.`,
          actorUserId: 'BRAIN',
        });
        if (!closed.ok) withdrawn = false;
      }
      if (!withdrawn) continue;
      keys.delete(key);
      if (!lastReason) lastReason = [...history.attempts].filter((a) => a.endedAt).sort((a, b) => (a.endedAt! < b.endedAt! ? -1 : 1)).pop()?.reason ?? null;
      // Built on this pass's own step (the plain ask, or the plan's exact estimated quantity under its own key).
      nextStep = stepFor(nextStep, approach, lastReason);
      if (input.remedyInstruction?.trim()) nextStep = `${nextStep} ${input.remedyInstruction.trim()}`;
      if (input.dryRun) {
        note(`${one.title.slice(0, 60)} ${field}: would ask`);
        actedHere = true;
        continue;
      }
      const need = await raiseNeed({
        projectId: input.projectId,
        opportunityId: opportunity.id,
        actorRef: 'BRAIN',
        blockedAction: `The path to money for "${opportunity.title.slice(0, 120)}"`,
        whyItMatters:
          'A goal plan rests on this opening, and until this is established from sources its numbers are a sweep of guesses rather than a plan.',
        recommendedPath: nextStep,
        setupEffort: 'One bounded look.',
        nextStep,
        completionCondition: key === questionKey(opportunity.id, field) ? `The ${field} is recorded on this card.` : `A source establishing the exact quantity the plan estimates is recorded as this card's ${field}.`,
        blocksState: 'EXECUTING',
        requestKey: key,
        blockerKey: parseBlockerKey(`FIELD:${field}`),
      });
      if (!need.ok) {
        note(`${one.title.slice(0, 60)} ${field}: refused — ${need.reason}`);
        continue;
      }
      keys.add(key);
      openHere += 1;
      actedHere = true;
      raised.push(need.value.id);
      // The attempt, its method and the evidence state it runs on, and why it could succeed where the last did not.
      await recordCashEvent({
        projectId: input.projectId,
        opportunityId: opportunity.id,
        kind: RESEARCH_ATTEMPT_EVENT,
        actorRef: 'BRAIN',
        summary: `Research on the ${field} (${approach.method}): ${approach.why.slice(0, 200)}`,
        detail: { needId: need.value.id, field, link: linkOfField(field), method: approach.method, evidenceDigest: approach.digest, evidenceItems: history.evidence.length, tried: approach.tried, newEvidence: approach.newEvidence, why: approach.why },
      });
      note(`${one.title.slice(0, 60)} ${field}: asked (${approach.method})`);
    }
    if (actedHere) openings += 1;
  }
  note(`live path questions ${openHere} of ${questionCap}; openings researched ${openings} of ${openingCap}`);
  return raised;
}

/**
 * The same question, asked a different way. The second asking names what went
 * wrong and turns to other kinds of source; the third answers from comparable
 * published cases. Never the identical search twice.
 */
export function differentMethod(ask: string, asking: number, previous: string): string {
  const why = previous.replace(/\s+/g, ' ').trim().slice(0, 240);
  const method =
    asking <= 2
      ? 'Do not repeat that approach. Use other kinds of source — the buyer’s or platform’s own published terms and payout pages, official filings, trade or industry publications, archived copies of pages that are now unavailable — and say which you used.'
      : 'Two attempts found no direct answer. Answer from the closest comparable published cases instead: name each comparable business or transaction, its published figure or terms with source and date, and how it compares to this opening. Say plainly if nothing comparable is published.';
  return `${ask} An earlier attempt ended without an answer: ${why}. ${method}`;
}

/** True while a question is waiting to be asked or its research is still under way. */
export async function researchAlive(candidateId: string | null): Promise<boolean> {
  if (!candidateId) return true;
  const candidate = await getCandidate(candidateId);
  if (!candidate) return false;
  if (candidate.state === 'REJECTED' || candidate.state === 'PARKED' || candidate.state === 'MERGED' || candidate.state === 'DONE') return false;
  const mission = await latestMissionForCandidate(candidateId);
  if (!mission) return true;
  // A mission parked on a person uses no capacity and is not research under way.
  return mission.state !== 'FAILED' && mission.state !== 'CANCELLED' && mission.state !== 'DONE' && mission.state !== 'NEEDS_HUMAN';
}

/**
 * When and why a question's research ended without an answer landing — a failed, cancelled or person-parked mission,
 * a DONE mission whose question is still open, or an idea turned away before any research ran. Null while it runs or
 * if it never started.
 */
async function attemptEnding(candidateId: string | null): Promise<{ at: string; reason: string; missionDone: boolean } | null> {
  if (!candidateId) return null;
  const candidate = await getCandidate(candidateId);
  if (!candidate) return null;
  const mission = await latestMissionForCandidate(candidateId);
  if (mission) {
    if (mission.state === 'DONE') return { at: mission.completedAt ?? mission.updatedAt, reason: 'the research finished and its findings did not settle the question', missionDone: true };
    // A mission parked on a person for a day — the judge asked for more and
    // nothing could be attempted — is as stuck as a failed one.
    if (mission.state !== 'FAILED' && mission.state !== 'CANCELLED' && mission.state !== 'NEEDS_HUMAN') return null;
    return { at: mission.completedAt ?? mission.updatedAt, reason: mission.terminalReason ?? mission.waitingOn ?? `the research ${mission.state.toLowerCase()} without saying why`, missionDone: false };
  }
  // No mission: the idea was parked or turned away before any research ran.
  if (candidate.state !== 'PARKED' && candidate.state !== 'REJECTED') return null;
  return { at: candidate.updatedAt, reason: candidate.reason ?? `the question was ${candidate.state.toLowerCase()} before any research ran`, missionDone: false };
}

/**
 * Why an open question's research ended without an answer, when it did so long enough ago to ask again.
 *
 * A DONE mission's question belongs to the application pass (`applyResearchAnswers`) while it can still settle it — and
 * that pass runs on every tick, so a question still open a full REASK_AFTER_MS after its mission finished is one whose
 * findings did not settle it. It used to be left to that pass for ever (repair F3: a finished exposure question sat
 * open beside its DONE mission and was never asked again), which read as research in progress while nothing ran. It is
 * asked again like any other ended attempt, by a different method (`nextApproach` counts the finished one as tried).
 */
async function endedWithoutAnswer(candidateId: string | null, now: Date): Promise<{ reason: string } | null> {
  const ending = await attemptEnding(candidateId);
  if (!ending) return null;
  if (now.getTime() - Date.parse(ending.at) < REASK_AFTER_MS) return null;
  return { reason: ending.reason };
}

/**
 * Why this pass must not ask an opening's exposure, or null (pure). operate.ts `reconcileDiscoverableGaps` withdraws an
 * exposure question whose opening's own fact says there is no figure to find (`exposureQuestionUnanswerable`); asking
 * it here regardless raised a fresh need and a RESEARCH_ATTEMPT_EVENT on every pass, each withdrawn by the next
 * reconcile, without end (field-exposure attempt 3, review finding F1-raise-withdraw-loop). One rule decides both.
 */
export function noExposureToAsk(opportunity: Parameters<typeof exposureQuestionUnanswerable>[0], field: string): string | null {
  if (askedField(field) !== 'exposure') return null;
  return exposureQuestionUnanswerable(opportunity);
}

/** The words of an asking: the plain step for a first or newly evidenced attempt, otherwise the changed method (pure). */
function stepFor(step: string, approach: { method: ResearchMethod | null; newEvidence: string[] }, lastReason: string | null): string {
  if (approach.method === 'DIRECT') {
    return approach.newEvidence.length
      ? `${step} New evidence since the last attempt: ${approach.newEvidence.length} accepted finding(s) (${approach.newEvidence.slice(0, 5).join(', ')}); read it before searching again.`
      : step;
  }
  return differentMethod(step, approach.method === 'OTHER_SOURCES' ? 2 : 3, lastReason ?? 'it found nothing that settles it');
}
