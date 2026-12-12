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
import { getNeed, getOpportunity, listNeeds } from '../../repos/cashPortfolio.ts';
import { closeNeed, raiseNeed } from '../cash/needs.ts';
import { cardFact } from '../../repos/cashCardFacts.ts';
import { getCandidate } from '../../repos/russellCandidates.ts';
import { latestMissionForCandidate } from '../../repos/russellMissions.ts';
import { estimateQuestionKey, questionKey, readNeedCondition } from '../cash/conditions.ts';
import { diveOwnsItsQuestions, startNeedWork } from '../cash/operate.ts';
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
  const needs = await db.all<{ id: string; request_key: string | null; state: string; candidate_id: string | null; next_step: string | null }>(
    `SELECT id, request_key, state, candidate_id, next_step FROM cash_needs WHERE opportunity_id = ? AND state <> 'RESOLVED' AND (request_key = ? OR blocker_key = ?)`,
    [opportunityId, key, `FIELD:${field}`],
  );
  const recorded = new Map<string, ResearchMethod>();
  for (const e of await cashEventsOfKind(opportunityId, RESEARCH_ATTEMPT_EVENT)) {
    const d = e.detail as { needId?: unknown; method?: unknown };
    if (typeof d.needId === 'string' && RESEARCH_METHODS.includes(d.method as ResearchMethod)) recorded.set(d.needId, d.method as ResearchMethod);
  }
  const attempts: Array<PriorAttempt & { state: string; requestKey: string | null; candidateId: string | null; reason: string | null }> = [];
  for (const n of needs) {
    const ending = await attemptEnding(n.candidate_id);
    attempts.push({ needId: n.id, method: recorded.get(n.id) ?? methodOfWords(n.next_step), endedAt: ending?.at ?? null, reason: ending?.reason ?? null, state: n.state, requestKey: n.request_key, candidateId: n.candidate_id });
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
  const fact = await cardFact(opportunityId, field);
  if (fact && fact.kind === 'EVIDENCE' && fact.claimId) evidence.push({ id: `fact:${fact.claimId}`, at: fact.updatedAt });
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
    { field: 'requiredCapital', ask: 'State the most money that goes out before any comes back for one sale, and when it goes out.' },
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
        .filter((one) => one.variable.startsWith('plan:') && one.opportunityId === opportunityId && one.decision === 'RESEARCH_FIRST' && one.field && ASK_BY_FIELD.has(one.field))
        .map((one) => one.field!),
    ),
  ];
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
  for (const one of input.reading.researchPriority ?? []) if (one.opportunityId && one.field) priority.set(`${one.opportunityId}:${one.field}`, one);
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
    const asks = pathway.moves.filter((move) => move.action === 'RESEARCH' && move.field && move.mustHit).map((move) => ({ field: move.field!, mustHit: move.mustHit! }));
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
      let key = questionKey(opportunity.id, field);
      let nextStep = ask;
      // Already established from a source or by a person: asking again would
      // be settled the instant it was raised and re-raised on the next read.
      const known = await cardFact(opportunity.id, field);
      if (known && known.value !== null && known.kind !== 'RECOMMENDATION') {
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
      for (const a of openAttempts) {
        /*
         * Another path's question that never became research — no candidate, a request key outside `question:` that
         * the dependent-work launcher does not read — is not research under way, so it does not stand in for research:
         * it is left as it is — its own completion condition closes it when the card field lands — and this pass asks
         * under its own key, within the same caps.
         */
        const never = neverBecameResearch(a, key);
        if (never === 'ELSEWHERE') {
          note(`${one.title.slice(0, 60)} ${field}: another path's question never became research (${a.requestKey ?? a.needId}); asked here`);
          continue;
        }
        /*
         * Another `question:` key on this field that never became research is queued for the dependent-work launcher,
         * so asking here as well would launch two questions on one link. When its own completion condition already
         * holds (an estimate-keyed pass: the card holds the broader fact) it is resolved by reading the row — it no
         * longer stands for anything to research — and this pass asks the exact quantity; otherwise it is the attempt
         * this pass waits on.
         */
        if (never === 'QUEUED') {
          const queued = await getNeed(a.needId);
          const reading = queued ? await readNeedCondition(queued) : null;
          if (reading?.holds) {
            if (input.dryRun) {
              note(`${one.title.slice(0, 60)} ${field}: ${a.requestKey}'s condition holds; would settle it and ask here`);
              continue;
            }
            const settled = await closeNeed({ needId: a.needId, to: 'RESOLVED', resolution: `${reading.reading} Settled before asking under ${key}.`, actorUserId: 'BRAIN', verifiedBy: 'BRAIN_READ_THE_ROW' });
            if (settled.ok) {
              note(`${one.title.slice(0, 60)} ${field}: ${a.requestKey} was already answered on the card; settled, asked here`);
              continue;
            }
          }
          note(`${one.title.slice(0, 60)} ${field}: queued for launch under another key (${a.requestKey}); not asked again`);
          waiting = true;
          break;
        }
        /*
         * The same question under this pass's own key with no candidate yet. `startDependentWork` (cash/operate.ts)
         * launches every such `question:` need on its next tick unless one of its gates holds it — the opening's
         * dive owns it, it is not worth researching, its card rules it out, its question is unanswerable, or the goal
         * terms refuse it. So a candidate-less need here is either raised since the last tick or held by one of those
         * gates; it is never "research under way". It is started here through the one per-need launcher
         * (`startNeedWork`), which applies the same gates and names the one that holds it, so the trace says why it
         * stays open instead of reading "being researched" (tests/pathResearchFulfillmentPlaceholder.test.ts).
         */
        if (never === 'HERE') {
          waiting = true;
          if (input.dryRun) {
            note(`${one.title.slice(0, 60)} ${field}: its question never became research; would start it`);
            actedHere = true;
            break;
          }
          const need = await getNeed(a.needId);
          const started = need ? await startNeedWork(need, 'RESEARCH') : ({ kind: 'REFUSED', needId: a.needId, reason: 'the question is gone' } as const);
          if (started.kind === 'ALLOCATED') {
            actedHere = true;
            if (!started.reused) openHere += 1;
            note(`${one.title.slice(0, 60)} ${field}: its question never became research; started here (${started.candidateId})`);
          } else if (started.kind === 'DIVE') {
            note(`${one.title.slice(0, 60)} ${field}: its question never became research; the opening's deep dive owns it`);
          } else {
            note(`${one.title.slice(0, 60)} ${field}: its question never became research and was not started — ${started.reason.slice(0, 200)}`);
          }
          break;
        }
        // Asked again only when that research ended without an answer a while ago (production held 161 such questions
        // OPEN for ever, their missions FAILED, so the openings a goal rests on were never researched again).
        const ended = await endedWithoutAnswer(a.candidateId, now);
        if (ended) {
          lastReason = ended.reason;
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
          resolution: `Its research ended without an answer (${lastReason ?? 'no reason recorded'}); asked again: ${approach.why}.`,
          actorUserId: 'BRAIN',
        });
        if (!closed.ok) withdrawn = false;
      }
      if (!withdrawn) continue;
      keys.delete(key);
      if (!lastReason) lastReason = [...history.attempts].filter((a) => a.endedAt).sort((a, b) => (a.endedAt! < b.endedAt! ? -1 : 1)).pop()?.reason ?? null;
      // Built on this pass's own step (the plain ask, or the plan's exact estimated quantity under its own key).
      nextStep =
        approach.method === 'DIRECT'
          ? approach.newEvidence.length
            ? `${nextStep} New evidence since the last attempt: ${approach.newEvidence.length} accepted finding(s) (${approach.newEvidence.slice(0, 5).join(', ')}); read it before searching again.`
            : nextStep
          : differentMethod(nextStep, approach.method === 'OTHER_SOURCES' ? 2 : 3, lastReason ?? 'it found nothing that settles it');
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
  /*
   * And the card's own questions whose research ended without an answer, on openings this goal does not weigh. Their
   * cause is not a missing launch: `startDependentWork` launches a candidate-less `question:` need, but skips every
   * need that already names a candidate (it re-launches only an idea asked without naming its opening, and every idea
   * it creates names it), and the loop above re-asks only `considered` openings. So once one asking failed, a
   * FIELD:<field> question on any other opening stayed OPEN on a dead idea for ever — production's 68 "Who does the
   * work for …" needs (bug bounties, magazine submissions, job postings) were of this shape, all blocked by one open
   * need group that nothing could move. They are asked again here by the method the attempt history says is next,
   * within what is left of the same question cap, and never once every method has failed on unchanged evidence.
   */
  if (openHere < questionCap) {
    const budget = Math.min(questionCap - openHere, STRANDED_REASKS_PER_PASS + spare);
    const again = await reaskStrandedQuestions({ projectId: input.projectId, now, skip: ids, budget, dryRun: input.dryRun, note, remedyInstruction: input.remedyInstruction });
    openHere += again.length;
    raised.push(...again);
  }
  note(`live path questions ${openHere} of ${questionCap}; openings researched ${openings} of ${openingCap}`);
  return raised;
}

/** At most this many stranded card questions (outside the goal's own openings) are asked again per pass. */
export const STRANDED_REASKS_PER_PASS = 2;

/**
 * Ask again the card questions whose research ended without an answer on openings the goal pass does not weigh
 * (see the call above). A need qualifies only when it is OPEN, keyed `question:<opening>:<field>` with blocker key
 * FIELD:<field> for a field this pass knows how to ask, points at an idea whose research failed, was cancelled, was
 * parked or turned away at least `REASK_AFTER_MS` ago, and its opening is neither owned by its deep dive nor judged
 * not worth researching. The question is withdrawn and raised again under the same key with the next method
 * (`nextApproach`) — never the same method on unchanged evidence, and nothing once every method is exhausted — and
 * the ordinary launcher (`startDependentWork`) starts it with every gate it applies. Returns the needs raised.
 */
export async function reaskStrandedQuestions(input: {
  projectId: string;
  now: Date;
  /** Openings the caller handles itself. */
  skip: ReadonlySet<string>;
  budget: number;
  dryRun?: boolean;
  note?: (line: string) => void;
  remedyInstruction?: string;
}): Promise<string[]> {
  const note = input.note ?? (() => {});
  const raised: string[] = [];
  if (input.budget <= 0) return raised;
  const { notWorthResearching, describeNotWorthResearching } = await import('../cash/worthResearching.ts');
  const open = await listNeeds({ projectId: input.projectId, states: ['OPEN'] });
  // Oldest first, so a need stranded longest is asked before a newer one.
  for (const need of [...open].reverse()) {
    if (raised.length >= input.budget) break;
    if (!need.opportunityId || input.skip.has(need.opportunityId) || !need.candidateId) continue;
    const field = need.blockerKey?.startsWith('FIELD:') ? need.blockerKey.slice('FIELD:'.length) : null;
    if (!field || need.requestKey !== questionKey(need.opportunityId, field)) continue;
    const ask = ASK_BY_FIELD.get(field);
    if (!ask) continue;
    const ended = await endedWithoutAnswer(need.candidateId, input.now);
    if (!ended) continue;
    const opportunity = await getOpportunity(need.opportunityId);
    if (!opportunity) continue;
    const label = `${opportunity.title.slice(0, 60)} ${field}`;
    if (diveOwnsItsQuestions(opportunity)) continue;
    const unworthy = await notWorthResearching(opportunity, { now: input.now.toISOString() });
    if (unworthy) {
      note(`${label}: its research ended and it is not asked again — ${describeNotWorthResearching(unworthy)}`);
      continue;
    }
    const history = await attemptHistory(opportunity.id, field, need.requestKey);
    const approach = nextApproach(history.attempts, history.evidence);
    if (!approach.method) {
      note(`${label}: exhausted — ${approach.why}`);
      continue;
    }
    if (input.dryRun) {
      note(`${label}: its research ended without an answer; would ask again (${approach.method})`);
      raised.push(need.id);
      continue;
    }
    const closed = await closeNeed({
      needId: need.id,
      to: 'WITHDRAWN',
      resolution: `Its research ended without an answer (${ended.reason}); asked again: ${approach.why}.`,
      actorUserId: 'BRAIN',
    });
    if (!closed.ok) continue;
    let nextStep =
      approach.method === 'DIRECT'
        ? approach.newEvidence.length
          ? `${ask.ask} New evidence since the last attempt: ${approach.newEvidence.length} accepted finding(s) (${approach.newEvidence.slice(0, 5).join(', ')}); read it before searching again.`
          : ask.ask
        : differentMethod(ask.ask, approach.method === 'OTHER_SOURCES' ? 2 : 3, ended.reason);
    if (input.remedyInstruction?.trim()) nextStep = `${nextStep} ${input.remedyInstruction.trim()}`;
    const again = await raiseNeed({
      projectId: input.projectId,
      opportunityId: opportunity.id,
      actorRef: 'BRAIN',
      blockedAction: need.blockedAction,
      whyItMatters: need.whyItMatters,
      recommendedPath: nextStep,
      setupEffort: 'One bounded look.',
      nextStep,
      completionCondition: need.completionCondition ?? `The ${field} is recorded on this card.`,
      blocksState: 'EXECUTING',
      requestKey: need.requestKey,
      blockerKey: parseBlockerKey(`FIELD:${field}`),
    });
    if (!again.ok) {
      note(`${label}: refused — ${again.reason}`);
      continue;
    }
    raised.push(again.value.id);
    await recordCashEvent({
      projectId: input.projectId,
      opportunityId: opportunity.id,
      kind: RESEARCH_ATTEMPT_EVENT,
      actorRef: 'BRAIN',
      summary: `Research on the ${field} (${approach.method}): ${approach.why.slice(0, 200)}`,
      detail: { needId: again.value.id, field, link: linkOfField(field), method: approach.method, evidenceDigest: approach.digest, evidenceItems: history.evidence.length, tried: approach.tried, newEvidence: approach.newEvidence, why: approach.why },
    });
    note(`${label}: its research ended without an answer; asked again (${approach.method})`);
  }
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

/**
 * Whether an open attempt never became research (no candidate), and whose question it is: `ELSEWHERE` under another
 * request key, `HERE` under this pass's own key, null when research was started on it. Pure. Exported for tests.
 */
export function neverBecameResearch(attempt: { candidateId: string | null; requestKey: string | null }, key: string): 'ELSEWHERE' | 'QUEUED' | 'HERE' | null {
  if (attempt.candidateId !== null) return null;
  if (attempt.requestKey === key) return 'HERE';
  /*
   * Under another `question:` key it is not "nothing launches it": `startDependentWork` (cash/operate.ts) turns every
   * OPEN `question:` need with no candidate into research on its next tick. On an estimate-keyed pass the field's
   * standard `question:<id>:<field>` need is exactly that, so it is the same attempt on the same link (F-13), never a
   * reason to raise a second question beside it (reviewer finding repair-F4).
   */
  return attempt.requestKey?.startsWith('question:') ? 'QUEUED' : 'ELSEWHERE';
}

/** Another path's question that never became research. Pure. Exported for tests. */
export function neverStartedElsewhere(attempt: { candidateId: string | null; requestKey: string | null }, key: string): boolean {
  return neverBecameResearch(attempt, key) === 'ELSEWHERE';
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
 * Why an open question's research ended without an answer, when it did so long enough ago to ask again. A DONE
 * mission's open question is the application pass's (`applyResearchAnswers`), never re-asked from here.
 */
async function endedWithoutAnswer(candidateId: string | null, now: Date): Promise<{ reason: string } | null> {
  const ending = await attemptEnding(candidateId);
  if (!ending || ending.missionDone) return null;
  if (now.getTime() - Date.parse(ending.at) < REASK_AFTER_MS) return null;
  return { reason: ending.reason };
}
