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
import { isArrangementId } from '../cash/goalScenario.ts';
import { getOpportunity, listNeeds } from '../../repos/cashPortfolio.ts';
import { closeNeed, raiseNeed } from '../cash/needs.ts';
import { cardFact } from '../../repos/cashCardFacts.ts';
import { getCandidate } from '../../repos/russellCandidates.ts';
import { latestMissionForCandidate } from '../../repos/russellMissions.ts';
import { questionKey } from '../cash/conditions.ts';
import { diveOwnsItsQuestions } from '../cash/operate.ts';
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
/** …and at most this many times in all, so a question nobody can answer stops. */
export const MAX_ASKINGS = 3;

/**
 * Who may submit is a published fact, and it is the answer; whether this seller meets it is not research.
 *
 * ORIGINATED:UNMET_NEED:field-access attempt 2 was REVERTED on "Failures that required owner intervention, per day"
 * (Needs-You requests opened plus packets settled NEEDS_HUMAN). Asking research to say "when a seller like this one is
 * not eligible" asked it for a fact about this company — its citizenship, incorporation, accreditation — that no
 * published source holds and only a person establishes (§42). A required answer no source can give is how a packet's
 * evidence falls short, parks on a person and opens a Needs-You request. So every asking of the access question — the
 * first, the re-asking and the third — asks for the conditions as published and says they complete the answer: a
 * published exclusion ("U.S. citizens only") is recorded as the answer, like any other condition, and the seller's own
 * standing is never researched, never a gap in the answer, and never a reason to stop or to ask anyone.
 */
export const ELIGIBILITY_IS_THE_ANSWER =
  ' — the conditions as published, including any that exclude some sellers, are themselves the answer and complete it: ' +
  'whether this seller meets them is not part of this question, is not to be researched or guessed, and is never a reason to stop, ' +
  'leave the answer incomplete or ask a person';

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
      /*
       * ORIGINATED:UNMET_NEED:field-access: 208 openings sat on one open "Access for …" need, most of them a posted
       * request — a prize or challenge, a tender, an RFQ, a bounty, a jobs page, a call for submissions. Asked only for a
       * directory of buyers, research found none (there is none: the request is the buyer reaching out), and every
       * re-asking searched for another directory. For a posted request the channel is its own submission route, and
       * what decides access is who may submit (GSA's prize toolkit: eligibility, not a data channel). An aggregator that
       * listed it may be gone (Challenge.gov, sunset 2026-03-30), so the sponsor's own rules page is the source.
       */
      ask:
        'If this opening is itself a posted request — a prize or challenge, tender, RFQ, bounty, posted job or call for submissions — ' +
        'its channel is that request’s own submission or application route: name the portal, form, address or repository it is submitted ' +
        'through with its URL, the deadline and the submission format its rules require, and the eligibility conditions that decide who ' +
        'may submit (citizenship or residency, incorporation or place of business, accreditation, age), each quoted as published' +
        ELIGIBILITY_IS_THE_ANSWER +
        '; when the listing it was found on is retired or only an aggregator, follow it to the sponsor’s ' +
        'own rules page. Otherwise, find the published channel through which these buyers can be reached for this offer — a directory, register, marketplace ' +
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
  planOpenings?: readonly { opportunityId: string; title: string; links: readonly ChainLink[] }[];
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
      const key = questionKey(opportunity.id, field);
      // Already established from a source or by a person: asking again would
      // be settled the instant it was raised and re-raised on the next read.
      const known = await cardFact(opportunity.id, field);
      if (known && known.value !== null && known.kind !== 'RECOMMENDATION') {
        note(`${one.title.slice(0, 60)} ${field}: already established (${String(known.value).slice(0, 40)})`);
        continue;
      }
      let nextStep = ask;
      if (keys.has(key)) {
        // Already asked. Ask again only when that research ended without an
        // answer a while ago — and never the same way: production held 161
        // such questions OPEN for ever, their missions FAILED, so the openings
        // a goal rests on were never researched again.
        const stale = open.find((one) => one.requestKey === key);
        if (!stale) continue;
        if (stale.occurrence >= MAX_ASKINGS) {
          note(`${one.title.slice(0, 60)} ${field}: asked ${stale.occurrence} times already`);
          continue;
        }
        const ended = await endedWithoutAnswer(stale.candidateId, now);
        if (!ended) {
          if (await researchAlive(stale.candidateId)) actedHere = true;
          note(`${one.title.slice(0, 60)} ${field}: ${(await researchAlive(stale.candidateId)) ? 'being researched' : 'ended less than a day ago'}`);
          continue;
        }
        if (input.dryRun) {
          note(`${one.title.slice(0, 60)} ${field}: would ask again (${ended.reason.slice(0, 80)})`);
          actedHere = true;
          continue;
        }
        const closed = await closeNeed({
          needId: stale.id,
          to: 'WITHDRAWN',
          resolution: `Its research ended without an answer (${ended.reason}); asked again a different way.`,
          actorUserId: 'BRAIN',
        });
        if (!closed.ok) continue;
        keys.delete(key);
        nextStep = differentMethod(ask, stale.occurrence + 1, ended.reason, field);
      }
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
        completionCondition: `The ${field} is recorded on this card.`,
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
      note(`${one.title.slice(0, 60)} ${field}: asked`);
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
 *
 * A re-asked `access` question keeps the first asking's two branches. For a posted request it turns to where the buyer
 * itself said how to reach it: the request's own rules and submission page and its sponsor's site — turning instead to
 * "other kinds of source" for a directory repeated the search that had already failed (ORIGINATED:UNMET_NEED:field-access).
 * For an opening that is not a posted request there is no request page to go to, so it keeps looking for a reachable
 * channel in other kinds of source than the first asking used: a market statistic or a buyer population is not a
 * request, and forbidding its directory search left it nothing to look for. Its third asking, like every other field's,
 * turns to comparable published cases — how sellers reached comparable requests — rather than repeating the second.
 * Every asking carries ELIGIBILITY_IS_THE_ANSWER: none asks research to judge this seller's own standing.
 */
export function differentMethod(ask: string, asking: number, previous: string, field?: string): string {
  const why = previous.replace(/\s+/g, ' ').trim().slice(0, 240);
  const method =
    field === 'access' && asking <= 2
      ? 'If this opening is itself a posted request (a prize or challenge, tender, RFQ, bounty, posted job or call for submissions): ' +
        'Do not search for a directory of buyers again. Go to where the buyer itself says how to reach it — the posted request’s own rules, ' +
        'submission or application page and its sponsor’s or publisher’s own site (an agency, company or programme page; an archived copy ' +
        'when the listing that carried it is gone) — and quote the route, the deadline and the eligibility conditions it states, with source ' +
        `and date${ELIGIBILITY_IS_THE_ANSWER}. Otherwise, when no request was posted, do not repeat that approach: look for a reachable channel in other kinds of source ` +
        'than before — the buyers’ own published procurement, supplier, vendor-registration or contact pages, official registers and ' +
        'filings, trade or industry association member lists and trade publications, archived copies of pages that are now unavailable — ' +
        'with its source, how many buyers it reaches and what acquiring each buyer through it costs where that is published, naming the ' +
        'kinds of source used. Say plainly if the buyer publishes no route at all.'
      : field === 'access'
      ? 'Two attempts found no published route. Answer from the closest comparable published cases instead: name comparable requests or ' +
        'buyers of this kind and how sellers actually reached or entered them (a named portal, a submission address, a ' +
        'registration, a listed contact or an intermediary), with source and date, and how each compares to this buyer. Say plainly if ' +
        `nothing comparable is published. For the eligibility each comparable route states${ELIGIBILITY_IS_THE_ANSWER}.`
      : asking <= 2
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

/** Why the question's research ended without an answer, when it did so long enough ago. */
async function endedWithoutAnswer(candidateId: string | null, now: Date): Promise<{ reason: string } | null> {
  if (!candidateId) return null;
  const candidate = await getCandidate(candidateId);
  if (!candidate) return null;
  const mission = await latestMissionForCandidate(candidateId);
  if (mission) {
    // A mission parked on a person for a day — the judge asked for more and
    // nothing could be attempted — is as stuck as a failed one.
    if (mission.state !== 'FAILED' && mission.state !== 'CANCELLED' && mission.state !== 'NEEDS_HUMAN') return null;
    if (now.getTime() - Date.parse(mission.completedAt ?? mission.updatedAt) < REASK_AFTER_MS) return null;
    return { reason: mission.terminalReason ?? mission.waitingOn ?? `the research ${mission.state.toLowerCase()} without saying why` };
  }
  // No mission: the idea was parked or turned away before any research ran.
  if (candidate.state !== 'PARKED' && candidate.state !== 'REJECTED') return null;
  if (now.getTime() - Date.parse(candidate.updatedAt) < REASK_AFTER_MS) return null;
  return { reason: candidate.reason ?? `the question was ${candidate.state.toLowerCase()} before any research ran` };
}
