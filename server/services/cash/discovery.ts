/**
 * Where a sprint's opportunities actually come from.
 *
 * ---------------------------------------------------------------------------
 * What was missing
 * ---------------------------------------------------------------------------
 *
 * Activating a sprint wrote a mode row and an event and nothing else — no goal,
 * no candidate, no mission, no queued job — and `capture` had exactly two
 * production callers: a person pressing a button, and the reoffer service.
 * Neither research writeback nor connected-site ingestion fed the portfolio. So
 * a freshly activated sprint could sit empty indefinitely beside a perfectly
 * healthy research fleet, while the screen said discovery had started.
 *
 * This module is the two halves that were missing, and the whole design rests
 * on one rule: **Brain decomposes; it never invents a finding.**
 *
 * ---------------------------------------------------------------------------
 * Half one: the buckets are the decomposition
 * ---------------------------------------------------------------------------
 *
 * Turning "maximize additional usable cash" into a researchable question is not
 * something a compiler may do — it is a judgement about the world, and §8 keeps
 * those out of state. What a compiler *can* do is fill a template, and the
 * plan's own search-bucket table is exactly that: a closed set of declared
 * places to look, each with what to look for and what makes something eligible.
 *
 * So each bucket becomes one captured idea per sprint, and from there the
 * existing path does everything: `judgeCandidate` checks the archive first
 * (§13), `compileMission` writes the specification against the envelope, the
 * approval envelope decides whether it may start, the evidence gate decides
 * what may be claimed, and the three audit roles decide whether it stands.
 * Nothing here bypasses any of that, and nothing here is a second pipeline.
 *
 * ---------------------------------------------------------------------------
 * Half two: the signal is a column, chosen by somebody who read the source
 * ---------------------------------------------------------------------------
 *
 * Turning a finished mission into opportunities looks like it needs a reader:
 * which of these accepted claims is an *opening*? It does not, and the first
 * version of this file got the reason nearly right and the mechanism wrong. It
 * read `evidence_lane === 'demand_signal'` — a literal no lane id in this
 * repository has ever been — and additionally required a `russell_missions`
 * row, which the packets an administrator starts do not have. So it matched
 * nothing, twice over, and four filed reports full of accepted openings
 * produced no portfolio at all. **A condition that can never hold is not a
 * rule, it is an absence with a comment on it.**
 *
 * What replaces it is still a column and still not prose: a worker that read
 * the source names one of seven `OPPORTUNITY_SIGNALS` on the claim, or none,
 * and `signalledClaims` returns exactly the accepted ones that carry it. The
 * judgement is made once, by the only party that can make it — somebody who
 * read the page — and is then a value from a closed vocabulary that Brain
 * matches exactly. A claim with no signal is evidence and nothing else, which
 * is why every row written before this existed carries null and **cannot
 * become an opportunity merely by existing**.
 *
 * The mechanism follows from the signal by a lookup rather than a reading, and
 * a `NEGATIVE_EXISTENCE` claim is never promoted: a documented absence is
 * evidence about where Brain looked, and filing it would put "nobody is asking"
 * into the portfolio as something to go and sell.
 *
 * What comes out is an opportunity in `DISCOVERED` with its **card blank**, and
 * that is the honest shape: a published request is evidence that somebody asked
 * for something, and it is not a payer, a price or a delivery path. Those are
 * the unknowns the card then names as tasks — §30's rule that an unknown is
 * never a favourable assumption, arriving at the moment an opportunity is born
 * rather than being asserted away by whoever created it.
 */
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../../domain/systemCommercialScope.ts';
import { getActiveSystemCommercialDiscoveryGrant } from '../industry/systemCommercialAuthority.ts';
import { joinRouteEvidence } from './routeEvidence.ts';
import { OPERATING_MODEL_SENTENCE, ownerLabourOffer, ownerLabourWithHours } from '../../domain/operatingModel.ts';
import { constructedCapFor, freeLaneOwnsResearch, routineFocus } from './researchRoom.ts';
import { TRIGGER_BUCKETS, triggerBucketsFor, triggersEnabled } from './triggers.ts';
import { INTERMEDIATION_BUCKETS, isIntermediationBucket } from './intermediationBuckets.ts';
import { familyCurrent, INTERMEDIATION_FAMILY, type FamilyDeclaration } from './intermediationPositions.ts';
import { isMarketLevelFigure, owesPositionEvidence, recordPositionEvidence } from './positionEvidence.ts';
import { FEED_SHORTLIST_BUCKET } from '../feeds/bucket.ts';
import { getDb } from '../../db/database.ts';
import { cashEventsOfKindInProject, getCashMode, recordCashEvent } from '../../repos/cashMode.ts';
import { familyDeclarationFor } from './familyPriority.ts';
import {
  createOpportunity,
  fillOpportunitySignal,
  listOpportunities,
  openingsWithSourceUrl,
  opportunityForClaim,
  updateOpportunity,
} from '../../repos/cashPortfolio.ts';
import { APPROVAL_ENVELOPES } from '../research/approvalEnvelope.ts';
import { describesOwnAction } from '../research/actorScope.ts';
import { statesNamedIn } from '../../domain/jurisdiction.ts';
import { candidateRejectionInputs, createCandidate, getCandidate, transitionCandidate, type CandidateRejectionInputs } from '../../repos/russellCandidates.ts';
import {
  closeRound,
  countSettledRoundOpening,
  roundForCandidate,
  listRounds,
  openRound,
  openRoundsByCandidate,
} from '../../repos/cashDiscovery.ts';
import { industryRoundForCandidate, listConstraintsForProject, listNodes, openIndustryRoundsByCandidate } from '../../repos/industry.ts';
import { OPPORTUNITY_ORIGINS, opportunityField, rankSubjectMarkets, seedsFromFirstPrinciples, type GoalRow, type OpportunityOrigin, type OpportunitySeed } from '../industry/construction/origins.ts';
import { getWorkstream } from '../../repos/register.ts';
import { listGoals } from '../../repos/russellAuthority.ts';
import { carriedGaps, carriedGapsSentence, DEEPEN_BREADTH_EVERY, deepeningOrder, deepens, marketSentence } from '../../domain/discoveryDeepening.ts';
import { geoLabel, marketCodeIn } from '../../domain/commercialKnowledge.ts';
import { commercialRoles, roleLensSeeds, type RoleLensSeed } from '../industry/construction/roles.ts';
import { openWorldLensSeedsFor, type OpenWorldLensSeed, type OpenWorldRecord } from '../industry/construction/openWorld.ts';
import { discoveryYield, yieldBalance, yieldGuidance } from './discoveryYield.ts';
import { commonTo, exclusionSentence, type ExclusionClass } from './exclusions.ts';
import { liveGoalLimits } from './worthResearching.ts';
import { GOAL_REQUEST_LANE, getClaim, signalledClaims } from '../../repos/research.ts';
import { getMissionByOrchestration } from '../../repos/russellMissions.ts';
import { missionsForRounds, type RoundMissions } from '../russell/roundMissions.ts';
import { mechanismForSignal, observationExpiry, openingTitle } from '../../domain/opportunitySignals.ts';
import { OPPORTUNITY_SIGNALS } from '../../domain/types.ts';
import { discoveryAllowed, knowledgeResearchAllowed } from './lifecycle.ts';
import { ARRANGEMENT_BUCKET_MARK, noteConstructedRoundOpened, noteConstructedRoundOutcome } from './arrangementLibrary.ts';
import { arrangementForLegacyKey } from '../../repos/monetization.ts';
import { listProjectConstructionFacts } from '../../repos/construction.ts';
import { cashPosition } from './money.ts';
import { proveCapabilities } from './deliverables/capabilities.ts';
import { existingOpeningFor, markDuplicateOpenings, openingSourceKey } from './duplicates.ts';
import {
  ensureDiscoveryAuthority,
  resumeAuthorityParkedCandidates,
} from './discoveryAuthority.ts';
import { DELIVERABLE_KINDS, DELIVERABLE_LABEL, type DeliverableKind } from './deliverables/spec.ts';
import { deliverableCapabilityId } from './capabilities.ts';
import type {
  CashDiscoveryRound,
  CashMechanism,
  CashOpportunity,
  IndustryNode,
  IndustryRound,
  OpportunityConstraint,
  RussellCandidate,
  RussellMission,
} from '../../domain/types.ts';

/**
 * The plan's own search buckets, in code.
 *
 * Each one is a *place to look*, not a finding. The question is a template with
 * no fill: the sprint's objective is context a worker reads on the mission, and
 * putting it inside the question would make one sprint's specification differ
 * from another's for the same bucket — which breaks `launch()`'s rule that one
 * specification is researchable once.
 *
 * `OTHER` is deliberately absent. A bucket is something Brain knows how to ask
 * about; "something else" is not a question, and a producer that emitted one
 * would be asking a worker to decide what to research.
 */
export interface SearchBucket {
  id: string;
  mechanism: CashMechanism;
  title: string;
  question: string;
  /**
   * For a play bucket, the deliverable its question is about. An opening
   * harvested from a round of it requires producing that kind, so Brain can
   * say from its own proof whether it delivers — see `PLAY_BUCKETS`.
   */
  deliverable?: DeliverableKind;
}

/**
 * Plays: a kind of business that pays for something Brain can make.
 *
 * The owner's correction (2026-10-21): fast cash comes from several plays at
 * once — a reachable group of buyers who already pay for a deliverable, sold
 * to them directly — not from one-off listings. Every bucket below asked
 * *who has published a request*, which is why discovery returned single
 * postings, solicitations and auctions. These ask the play question, one per
 * deliverable Brain proved it can produce, so the opening a round finds is
 * about that deliverable by construction and carries `PRODUCE_<KIND>` as its
 * required capability — which is how `deliveryReading` can say Brain does the
 * work, from the proof rather than from anybody's word.
 *
 * Still a *place to look*: every answer is a published, dated artefact through
 * the same gate. The question asks for the buyers, what they pay, how often,
 * and where they can be reached; it asks for no estimate.
 */
const PLAY_SUBJECT: Record<DeliverableKind, string> = {
  SPREADSHEET: 'custom spreadsheets, trackers, calculators or financial models',
  DOCUMENT: 'business documents such as proposals, policies, SOPs, reports or templates',
  PRESENTATION: 'presentations and pitch decks',
  DATASET: 'data cleaning, de-duplication, enrichment or list building',
  WEBSITE: 'simple websites and landing pages',
  CODE: 'small scripts, automations or integrations',
  GRAPHIC: 'logos, icons and other vector graphics',
  MODEL_3D: 'simple 3D models',
};

export const PLAY_BUCKETS: readonly SearchBucket[] = Object.freeze(
  DELIVERABLE_KINDS.map(
    (kind): SearchBucket => ({
      id: `play-${kind.toLowerCase().replace(/_/g, '-')}`,
      mechanism: 'PRODUCTIZED_SERVICE',
      deliverable: kind,
      title: `Who keeps paying for ${PLAY_SUBJECT[kind].split(',')[0]}`,
      question:
        `Which kinds of businesses or organisations pay, again and again, for ${PLAY_SUBJECT[kind]} — ` +
        'naming the kind of buyer, the published prices they pay (with the source), how often ' +
        'they buy, how fast they expect it delivered, and a published directory, association ' +
        'list or index where such buyers and their business email addresses can be found?',
    }),
  ),
);

/**
 * Quick plays: money available now that will not last (the owner, 2026-10-22:
 * "small exploits where we make money super fast; if it only lasts a month, so
 * be it"). Each asks *why money is available this month*, and every answer is
 * still a published, dated artefact through the same gate. First in the list,
 * because the window is the point. A bucket names the deliverable its answer
 * is mostly about, so an opening it finds requires producing that kind and
 * `deliveryReading` can say from Brain's own proof whether Brain does the work.
 */
const QUICK_WINDOW_ASK =
  'naming who must pay, the published price or budget, the date the window closes, and how ' +
  'fast a first payment could arrive for the work, goods or service delivered — and say how long ' +
  'the window lasts (a window of weeks is fine)?';

export const QUICK_PLAY_BUCKETS: readonly SearchBucket[] = Object.freeze([
  {
    id: 'quick-new-rule',
    mechanism: 'TEMPORARY_EXPLOIT',
    deliverable: 'DOCUMENT',
    title: 'Which new rule forces businesses to buy something soon',
    question:
      'Which newly published rule, regulation, standard or platform policy forces a group of ' +
      'businesses to produce a document, filing, data set, notice or web change by a stated ' +
      `date — ${QUICK_WINDOW_ASK}`,
  },
  {
    id: 'quick-deadline-rush',
    mechanism: 'TEMPORARY_EXPLOIT',
    deliverable: 'SPREADSHEET',
    title: 'Which deadline has businesses rushing to get work done',
    question:
      'Which published deadline (a filing date, a renewal, a grant or program closing, a ' +
      'compliance date) has a group of businesses needing documents, data or spreadsheets ' +
      `prepared before it — ${QUICK_WINDOW_ASK}`,
  },
  {
    id: 'quick-event',
    mechanism: 'TEMPORARY_EXPLOIT',
    deliverable: 'DOCUMENT',
    title: 'Which upcoming event creates a burst of paid work',
    question:
      'Which upcoming, published event — a trade show, a season, a launch, a change of tax year, ' +
      'an election, a disaster recovery period — creates a burst of demand for paid work, goods or services ' +
      `from businesses, organisations or households — ${QUICK_WINDOW_ASK}`,
  },
  {
    id: 'quick-platform-change',
    mechanism: 'TEMPORARY_EXPLOIT',
    deliverable: 'DATASET',
    title: 'Which platform change leaves businesses needing help now',
    question:
      'Which published change by a widely used platform, marketplace or software vendor (a ' +
      'shutdown, a migration, a new requirement, a price change) leaves its business users ' +
      `needing data moved, documents redone or pages rebuilt soon — ${QUICK_WINDOW_ASK}`,
  },
  {
    id: 'quick-price-gap',
    mechanism: 'TEMPORARY_EXPLOIT',
    title: 'Which price gap is open right now and closing',
    question:
      'Where is the same product, service or deliverable published at two clearly different ' +
      'prices right now because of a temporary condition (a promotion, a shortage, a new entrant, ' +
      `a currency move), with buyers on the expensive side — ${QUICK_WINDOW_ASK}`,
  },
]);

/**
 * The third wave: the wider economy (the owner, 2026-10-28).
 *
 * Every bucket above but two was about work a business buys and Brain
 * delivers itself, and thirteen of them came first in the list — so discovery
 * concentrated on small B2B digital services. These ask about the other ways
 * money moves: between consumers and businesses, through a broker or a
 * matchmaker, through freight and storage, through somebody sourcing what a
 * buyer cannot find, through physical resale, and through running a function a
 * business hands off. They are starting examples rather than a closed list, and
 * the last one asks which ways nobody here has named yet.
 *
 * Researching one of these authorizes nothing: an opening it finds goes
 * through the same gate, the same tier and the same commercial grant as every
 * other, and acting on it still needs whatever licence, capital or capability
 * it names.
 */
export const BROAD_ECONOMY_BUCKETS: readonly SearchBucket[] = Object.freeze([
  {
    id: 'broad-brokerage',
    mechanism: 'SUPPLY_DEMAND_MISMATCH',
    title: 'Where buyers and sellers pay somebody to find each other',
    question:
      'In which markets — business or consumer, goods or services — do buyers and sellers pay a ' +
      'broker, agent or matchmaker a fee or commission to find each other, naming the market, ' +
      'which side pays, the published fee or commission, where the two sides currently look, and ' +
      'any licence or rule that decides who may arrange the match?',
  },
  {
    id: 'broad-logistics',
    mechanism: 'SUPPLY_DEMAND_MISMATCH',
    title: 'Where freight, delivery or storage demand is unmet or overpriced',
    question:
      'Where is published freight, delivery, moving or storage demand going unmet or paying well ' +
      'above normal right now — loads posted without carriers, lanes with published rate spikes, ' +
      'storage shortages, delivery backlogs — naming who needs it moved or stored, the published ' +
      'rate, the dates, and what licence, insurance or equipment decides who may arrange it?',
  },
  {
    id: 'broad-sourcing',
    mechanism: 'CAPABILITY_ARBITRAGE',
    title: 'Who cannot find a product, part or supply at the price they need',
    question:
      'Which businesses, institutions or households have published that they need a product ' +
      'sourced — a part, a material, a supply, a bulk quantity — faster or cheaper than they can ' +
      'find it, naming the buyer, the item, what they pay now, a published supplier price ' +
      'elsewhere, and what the sources say about minimum quantities, importing or terms?',
  },
  {
    id: 'broad-consumer-demand',
    mechanism: 'EXISTING_BUYING_SIGNAL',
    title: 'Which consumer needs are published as unmet right now',
    question:
      'Which consumer needs are published as unmet or badly served right now — products sold ' +
      'out or back-ordered, services with long published waitlists, things many people are ' +
      'publicly asking where to find — naming the need, how widely it is asked (with the ' +
      'source), what people currently pay, and where those consumers gather or can be reached?',
  },
  {
    id: 'broad-physical-resale',
    mechanism: 'RESALE_OR_ASSET',
    title: 'Which physical goods sell for more in one market than another',
    question:
      'Which physical goods are published at a clearly higher price in one market, channel, ' +
      'region or season than they are offered at in another — liquidation and wholesale lots, ' +
      'regional gaps, out-of-season stock — naming both published prices, the quantities, the ' +
      'published costs of moving and reselling them, and any restriction on resale?',
  },
  {
    id: 'broad-delegated-operations',
    mechanism: 'SUBCONTRACTED_FULFILMENT',
    title: 'Which ongoing functions businesses pay an outside firm to run',
    question:
      'Which ongoing business functions — bookkeeping, scheduling, customer support, dispatch, ' +
      'collections, listings management, compliance tracking, procurement — do businesses ' +
      'publicly pay an outside firm to run month after month, naming the kind of business, the ' +
      'published monthly price, what the outside firm does, and what running it would require?',
  },
  {
    id: 'broad-referrals',
    mechanism: 'EXISTING_BUYING_SIGNAL',
    title: 'Who publishes a price for a referral, a lead or a booked job',
    question:
      'Which trades, service businesses or sellers publish that they pay for referrals, ' +
      'qualified leads or booked appointments — a referral fee, a price per lead, a commission ' +
      'on a closed sale — naming the kind of business, the published price, how they say the ' +
      'leads are delivered, and any rule on who may supply them?',
  },
  {
    id: 'broad-other-mechanisms',
    mechanism: 'SUPPLY_DEMAND_MISMATCH',
    title: 'Which other ways of being paid between two parties exist right now',
    question:
      'Beyond direct sale, brokerage, matchmaking, subcontracting, logistics, sourcing, resale, ' +
      'arbitrage and running delegated operations, which other lawful ways are people and ' +
      'businesses currently being paid to move money, goods, information or work between two ' +
      'parties — naming one live, dated, published example of each, who pays whom, and how much?',
  },
]);

export const SEARCH_BUCKETS: readonly SearchBucket[] = Object.freeze([
  ...QUICK_PLAY_BUCKETS,
  ...PLAY_BUCKETS,
  {
    id: 'explicit-paid-request',
    mechanism: 'EXPLICIT_PAID_REQUEST',
    title: 'Who is publicly asking to pay for work right now',
    question:
      'Which buyers have published a paid request, brief, posting or listing for work that ' +
      'could be delivered within weeks — naming who asked, what they asked for, what it pays ' +
      'and when it closes?',
  },
  {
    id: 'supply-demand-mismatch',
    mechanism: 'SUPPLY_DEMAND_MISMATCH',
    title: 'Where a buyer and an available supplier are not meeting',
    question:
      'Where is there a published demand and a published available supply that are not ' +
      'currently connected — naming both sides, what each has said, and any licensing or ' +
      'platform restriction that decides whether connecting them is permitted?',
  },
  {
    id: 'temporary-exploit',
    mechanism: 'TEMPORARY_EXPLOIT',
    title: 'Which openings are about to close',
    question:
      'Which published openings — an expiring request, a stated closing date, an announced ' +
      'change of price or terms, a limited remaining quantity — are time-bounded, and what ' +
      'does the source say about when and why they end?',
  },
  {
    id: 'pain-triggered-implementation',
    mechanism: 'PAIN_TRIGGERED_IMPLEMENTATION',
    title: 'Which businesses have published evidence of a problem worth paying to fix',
    question:
      'Which specific businesses have published evidence of operational friction — a notice, ' +
      'a complaint they answered, a stated backlog, a job posting describing the gap — beyond ' +
      'an unattractive website, and who at each one can approve paying for a fix?',
  },
  {
    id: 'resale-or-asset',
    mechanism: 'RESALE_OR_ASSET',
    title: 'Which assets have published demand and a favourable spread',
    question:
      'Which assets or deliverables have both a published asking price and published evidence ' +
      'of demand at a higher one, and what do the sources say about rights, delivery and how ' +
      'much remains?',
  },
  /*
   * The second wave. The five above all ask *who has published a request*, in
   * five different places — which is one question wearing five hats, and it is
   * why discovery kept returning the same shape of opening. These five ask why
   * money is available at all, and each has a different answer: somebody cannot
   * get at information, a repeated job has never been packaged, a capability is
   * cheap here and expensive there, work is already sold but cannot be
   * delivered, and two openings are worth more together than apart.
   *
   * Every one of them still resolves to a *published* artefact with a URL and a
   * date, because the lane is `demand_signal` and the gate has not moved. A
   * bucket that invited a worker to reason about where money might be would be
   * asking it to invent an opening, which is the one thing this table exists to
   * stop.
   */
  {
    id: 'information-asymmetry',
    mechanism: 'INFORMATION_ASYMMETRY',
    title: 'Which facts people are visibly paying to obtain',
    question:
      'Where is somebody publicly paying, asking or complaining about the cost of getting at ' +
      'information that is public but fragmented, unindexed, paywalled, published only as ' +
      'scans, or scattered across jurisdictions — naming who wants it, what they said it is ' +
      'worth, and where the underlying records actually sit?',
  },
  {
    id: 'productized-service',
    mechanism: 'PRODUCTIZED_SERVICE',
    title: 'Which repeated job is still being bought as a bespoke project',
    question:
      'Which narrowly-defined task is being repeatedly commissioned as custom work — the same ' +
      'brief appearing again and again on boards, listings or agency pages — where the ' +
      'published prices, turnaround times and deliverables are close enough to be sold as one ' +
      'fixed-scope, fixed-price offer?',
  },
  {
    id: 'capability-arbitrage',
    mechanism: 'CAPABILITY_ARBITRAGE',
    title: 'Where the same deliverable has two published prices',
    question:
      'Where is the same deliverable published at materially different prices by different ' +
      'suppliers, regions, platforms or delivery methods — including work now automatable — ' +
      'naming both published prices, both sources, the dates, and anything published about ' +
      'licensing, rights or platform terms that decides whether the spread may lawfully be ' +
      'taken?',
  },
  {
    id: 'subcontracted-fulfilment',
    mechanism: 'SUBCONTRACTED_FULFILMENT',
    title: 'Who has already sold work they cannot currently deliver',
    question:
      'Which suppliers have published evidence of more sold work than they can deliver — a ' +
      'stated backlog, a waitlist, paused intake, a subcontractor or overflow request, a ' +
      'recruitment notice naming the bottleneck — and what do they say about how the extra ' +
      'capacity is engaged and paid?',
  },
  {
    id: 'jigsaw-combination',
    mechanism: 'JIGSAW_COMBINATION',
    title: 'Which two published openings are worth more together',
    question:
      'Which published opening supplies exactly what another published opening is missing — ' +
      'leads, data, fulfilment capacity, a licence, credibility or capital — naming both ' +
      'sources, what each side published, and what specifically one supplies to the other?',
  },
  ...BROAD_ECONOMY_BUCKETS,
  /*
   * Commercial intermediation's entry points (RES-15-4, S-0149): buyer-first and
   * supply-first, across buyer types and market structures, each asking for the
   * per-position evidence S-0150 names. Their place here is their ordinary place;
   * `discoveryOrder` puts them first only while the family declaration is current.
   */
  ...INTERMEDIATION_BUCKETS,
]);

const OPENED = 'CASH_DISCOVERY_OPENED';
const HARVESTED = 'CASH_OPPORTUNITY_HARVESTED';

/**
 * The lane the discovery profile declares for a published opening.
 *
 * It says what *kind* of evidence a claim is, and that turned out not to be
 * the question the harvest asks. `demand_signal` and `demand_absence` are the
 * same kind of evidence with opposite answers, and a claim in either can be a
 * dated published artefact — so the lane is what the gate judges coverage
 * against, and the `opportunity_signal` column is what decides whether
 * something is a piece of work. `OPENING_LANES` used to be here as a set with
 * one entry and a comment saying it decided that; it was read by nothing once
 * the signal arrived, and a constant that claims to be a rule while nothing
 * calls it is worse than no rule at all.
 *
 * One lane id, one definition. `signalledClaims` (repos/research.ts) reads a
 * goal round's untagged claim in this lane as ACTIVE_BUYER_DEMAND, and it
 * declares the literal there because a repository does not import the
 * service that calls it. This name is that constant, not a second spelling of
 * it, so the lane the harvest reads and the lane discovery declares cannot
 * drift apart.
 */
export const SIGNAL_LANE = GOAL_REQUEST_LANE;

export interface OpenedDiscovery {
  bucketId: string;
  candidateId: string;
  /** Which asking this is. A bucket is re-asked while the sprint is active. */
  round: number;
}

/**
 * Start the sprint's discovery, once per bucket.
 *
 * Idempotent by rows rather than by a flag: a `CASH_DISCOVERY_OPENED` event
 * carries the bucket it opened, events are append-only and never deleted, and
 * the check is "has this bucket been opened in this project". A flag can be set
 * by a tick that then dies; rows cannot.
 *
 * Gated by `discoveryAllowed`, which is the same gate `capture` is behind — so
 * a wound-down sprint opens nothing new, and reactivating it opens whatever it
 * had not reached yet rather than starting again.
 */
/**
 * Whether Brain's Claude workers open new broad discovery rounds.
 *
 * On by default. `BRAIN_CLAUDE_DISCOVERY=off` stops new rounds (search buckets
 * and triggers alike) so the Routines spend their capacity on deep dives,
 * qualification and research goals instead of bulk finding — bulk finding
 * moves to code feeds and the cheap lane. Rounds already open still finish and
 * are harvested; nothing already found is touched. Read per call, so turning it
 * back on needs no deploy.
 *
 * Two Claude rounds ask anyway, because neither is bulk finding: the feed
 * shortlist, and a goal's own search (`openGoalDiscovery`).
 */
export function claudeDiscoveryEnabled(env = process.env): boolean {
  return env['BRAIN_CLAUDE_DISCOVERY']?.trim().toLowerCase() !== 'off';
}

/**
 * The buckets one discovery pass may open: the search buckets, then — when
 * triggers are on — each trigger carrying the question `triggerBucketsFor`
 * composed for this pass (ALGO-16-2). A trigger with stored signals asks about
 * the named rows Brain already holds, composed by code from the feed rows and
 * code detections; one without any keeps its own question. Same ids,
 * mechanisms and deliverables as `TRIGGER_BUCKETS`, so rounds, the scoreboard
 * and harvesting (`bucketForRound`) read them unchanged, and every gate a
 * round passes is the same one.
 */
export async function discoveryBuckets(now: Date = new Date()): Promise<SearchBucket[]> {
  return [...SEARCH_BUCKETS, ...(triggersEnabled() ? await triggerBucketsFor(now) : [])];
}

export async function openDiscovery(input: {
  projectId: string;
  limit?: number;
  now?: string;
}): Promise<OpenedDiscovery[]> {
  if (!claudeDiscoveryEnabled()) return [];
  const gate = await discoveryAllowed(input.projectId);
  if (!gate.allowed || !gate.mode) return [];
  const mode = gate.mode;
  const now = input.now ?? new Date().toISOString();

  /*
   * What has been asked, from the table that exists to remember it.
   *
   * This used to read `listCashEvents(projectId, 500)` — the **activity display
   * window** — so a month of ordinary sprint activity pushed the opening events
   * out of it and every bucket was opened again as a duplicate. A display
   * window is not an index.
   */
  const rounds = await listRounds(input.projectId);
  const byBucket = new Map<string, CashDiscoveryRound[]>();
  for (const round of rounds) {
    byBucket.set(round.bucketId, [...(byBucket.get(round.bucketId) ?? []), round]);
  }

  const out: OpenedDiscovery[] = [];
  const limit = Math.max(1, input.limit ?? 1);
  let frame: ExecutionFrame | null | undefined;
  const declaration = await familyDeclarationFor(input.projectId);
  for (const bucket of discoveryOrder(await discoveryBuckets(new Date(now)), rounds, now, declaration)) {
    if (out.length >= limit) break;
    const history = byBucket.get(bucket.id) ?? [];
    const next = nextRoundFor(history, now);
    if (next === null) continue;
    const held = await heldExclusions({ projectId: input.projectId, bucket, history });
    if (frame === undefined) frame = await executionFrame(input.projectId, mode.currency);

    /*
     * The candidate and its round commit together, in one transaction.
     *
     * A round insert that loses its `ON CONFLICT DO NOTHING` race means
     * another pass already opened this exact bucket's round, and the
     * candidate this call just created would otherwise be left committed with
     * nothing pointing at it — not harmless, whatever `openRound`'s own
     * comment used to claim: the candidate is created SHARED with a project,
     * and Russell's tick judges and can launch any unjudged SHARED candidate,
     * orphan or not. Rolling both writes back together makes a lost race
     * exactly as if this call had never happened.
     */
    const round = await openBucketRound({
      projectId: input.projectId,
      mode,
      bucket,
      next,
      statement: questionFor(bucket, mode.objective, next, history, held, frame, commonTo(await liveGoalLimits(input.projectId, new Date().toISOString()))),
      // A search bucket asks the world what has been published outside Brain's own records.
      origins: ['WORLD'],
    });
    if (!round) continue;
    out.push({ bucketId: bucket.id, candidateId: round.candidateId, round: next });
  }
  return out;
}

/**
 * Open one round of one bucket: the candidate and its round in one
 * transaction, then the event. Null when another pass already opened it.
 */
async function openBucketRound(input: {
  projectId: string;
  mode: { id: string; objective: string };
  bucket: SearchBucket;
  next: number;
  statement: string;
  /** Where this round's question came from (OPP-03); recorded on the opening event. */
  origins: readonly OpportunityOrigin[];
  /** The opportunity-field seeds it was asked from, when it was seeded by one. */
  seedKeys?: readonly string[];
  /** The open-world arrangement it was asked to test, when it was (ARCH-01). */
  openWorld?: OpenWorldRecord;
}): Promise<CashDiscoveryRound | null> {
  const { bucket, next, mode } = input;
  let round: CashDiscoveryRound;
  try {
    round = await getDb().transaction(async (): Promise<CashDiscoveryRound> => {
      const candidate = await createCandidate({
        projectId: input.projectId,
        visibility: 'SHARED',
        conversationId: null,
        sourceMessageId: null,
        title: next === 1 ? bucket.title : `${bucket.title} (round ${next})`,
        statement: input.statement,
      });

      const result = await openRound({
        projectId: input.projectId,
        cashModeId: mode.id,
        bucketId: bucket.id,
        mechanism: bucket.mechanism,
        round: next,
        candidateId: candidate.id,
      });
      if (!result.created) throw new RoundNotOpened();
      return result.round;
    });
  } catch (error) {
    if (error instanceof RoundNotOpened) return null;
    throw error;
  }

  await recordCashEvent({
    projectId: input.projectId,
    kind: OPENED,
    actorRef: 'BRAIN',
    summary: `Discovery opened: ${bucket.title} (round ${next}).`,
    detail: {
      bucketId: bucket.id,
      mechanism: bucket.mechanism,
      candidateId: round.candidateId,
      cashModeId: mode.id,
      round: next,
      objective: mode.objective,
      origins: [...input.origins],
      originSeeds: [...(input.seedKeys ?? [])],
      ...(input.openWorld ? { openWorld: input.openWorld } : {}),
    },
  });
  return round;
}

/** A goal's own discovery question has this bucket id. */
export const GOAL_BUCKET_PREFIX = 'goal-';

/** The bucket a goal's own discovery rounds are filed under. */
export function goalBucket(goalId: string, title: string, question = '', lens = ''): SearchBucket {
  return {
    id: `${GOAL_BUCKET_PREFIX}${goalId}${lens ? `-${lens}` : ''}`,
    // Not one mechanism: the question is open across all of them.
    mechanism: 'OTHER',
    title: `What else could reach: ${title}`.slice(0, 160),
    question,
  };
}

/**
 * Ask the world for what the goal is missing, when the openings Brain holds
 * cannot reach it however they are combined.
 *
 * Evaluating the same openings again teaches nothing, so the goal's own gap
 * becomes one discovery round through the machinery every bucket uses: the
 * candidate is judged, launched only inside the standing research grant, and
 * its findings go through the same gate and harvest. The question is open —
 * any market, mechanism or combination — and carries what the owner said they
 * have to work with. It is asked at most once a day, stops after three barren
 * rounds like any bucket, and authorizes nothing but reading.
 */
/**
 * The angles a goal's own search is asked from, in turn.
 *
 * Starting points, never a limit: the first asks for any way at all, and each
 * of the rest pushes the search into a different part of the economy so it
 * does not keep returning to one kind of opening. Every lens still asks the
 * same goal-shaped question — who pays, how much, when it settles, what it
 * needs up front — so the answers are comparable whichever way they came.
 */
export const GOAL_LENSES: readonly { id: string; angle: string }[] = Object.freeze([
  { id: 'open', angle: 'any way at all, in any market, industry or arrangement' },
  { id: 'consumer', angle: 'selling to consumers or households, online or locally' },
  { id: 'brokerage', angle: 'brokering or matchmaking: connecting buyers and sellers for a fee or commission' },
  { id: 'subcontract', angle: 'owning the customer and paying someone else to do the work, keeping the difference' },
  { id: 'logistics', angle: 'moving, delivering, storing or arranging the transport of goods' },
  { id: 'sourcing', angle: 'finding and supplying products, parts or materials buyers cannot easily get' },
  { id: 'resale', angle: 'buying, reselling or flipping goods across markets, channels or seasons' },
  { id: 'operations', angle: 'running an ongoing task for businesses that they pay for every week or month' },
  { id: 'rental', angle: 'renting, lending or sharing equipment, space or other assets' },
  { id: 'seasonal', angle: 'a season, event, deadline or local surge that creates demand right now' },
  { id: 'digital', angle: 'digital products, information, data or software people pay for' },
  { id: 'combination', angle: 'two or more of these combined, where one feeds the other' },
]);

/** At most this many industries from the map are offered as search angles. */
export const MAX_INDUSTRY_LENSES = 60;

/**
 * Which ranked subjects become industry lenses this pass (META-18-1). Pure.
 *
 * Every live subject is a candidate; the bounded set is filled by how often
 * this goal has asked each one — least-asked first — and only then by rank, so
 * the cut rotates across the whole map instead of holding the subjects that
 * happen to rank first while evidence is absent. A subject that has never been
 * asked always outranks one asked before, whatever its row order, so an
 * unfamiliar subject reaches a lens, gathers evidence, and can then outrank
 * familiar ones on its economics. Ranked order is preserved inside the result.
 */
export function industryLensSelection<T extends { node: { id: string } }>(
  ranked: readonly T[],
  timesAsked: (nodeId: string) => number,
  max = MAX_INDUSTRY_LENSES,
): T[] {
  const chosen = ranked
    .map((one, rank) => ({ one, rank, asked: timesAsked(one.node.id) }))
    .sort((a, b) => a.asked - b.asked || a.rank - b.rank)
    .slice(0, Math.max(0, max));
  return chosen.sort((a, b) => a.rank - b.rank).map(({ one }) => one);
}

/** A goal's search angle, with the origin of the question it asks (OPP-03). */
export interface GoalLens {
  id: string;
  angle: string;
  origin: OpportunityOrigin;
  /** The opportunity-field seed it was built from, when it was. */
  seedKey?: string;
  /** The open-world arrangement the lens asks about, when it is one (ARCH-01). */
  openWorld?: OpenWorldRecord;
}

/** At most this many opportunity-field seeds are offered as a goal's search angles at once. */
export const MAX_ORIGIN_LENSES = 40;

/** The goal's own FIRST_PRINCIPLES seed, when it has one: live and targeted (OPP-03). Pure. */
export function firstPrinciplesSeed(goal: GoalRow): OpportunitySeed | null {
  return seedsFromFirstPrinciples([goal])[0] ?? null;
}

/**
 * The fixed angles as lenses. Each one asks the goal's backward question —
 * which transactions bring this amount within this time — from a different
 * part of the economy, so each is a round seeded from the goal's
 * FIRST_PRINCIPLES seed and records that seed's key. A goal with no such seed
 * (paused, cancelled, archived or without a target) is not reasoned backward
 * from, so it gets no fixed angle labelled as if it were. Pure.
 */
/** A field or role lens ranks as if asked once already; a fixed angle or an industry does not. */
function fieldPenalty(lens: GoalLens): number {
  return lens.seedKey && (lens.id.startsWith('org-') || lens.id.startsWith('role-') || lens.id.startsWith('open-')) ? 1 : 0;
}

export function fixedLenses(backward: OpportunitySeed | null): GoalLens[] {
  if (!backward || backward.origin !== 'FIRST_PRINCIPLES') return [];
  return GOAL_LENSES.map((one) => ({ ...one, origin: 'FIRST_PRINCIPLES' as const, seedKey: backward.key }));
}

function lensId(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * The opportunity field as goal lenses: one per seed, interleaved across the
 * five origins so a bounded set still reaches each of them, never filtered by
 * category. A seed whose words would read as a jurisdiction or as Brain's own
 * action is left out, exactly as a held opening's title is (`safeExclusion`):
 * the compiler reads both out of a question's prose.
 */
export function originLenses(seeds: readonly OpportunitySeed[], max = MAX_ORIGIN_LENSES): GoalLens[] {
  const byOrigin = new Map<OpportunityOrigin, OpportunitySeed[]>(OPPORTUNITY_ORIGINS.map((origin) => [origin, []]));
  for (const one of seeds) {
    if (!safeExclusion(one.prompt)) continue;
    byOrigin.get(one.origin)!.push(one);
  }
  const out: GoalLens[] = [];
  for (let depth = 0; out.length < max; depth += 1) {
    let added = false;
    for (const origin of OPPORTUNITY_ORIGINS) {
      const one = byOrigin.get(origin)![depth];
      if (!one || out.length >= max) continue;
      out.push({ id: `org-${origin.toLowerCase()}-${lensId(one.key)}`, angle: one.prompt.slice(0, 400), origin, seedKey: one.key });
      added = true;
    }
    if (!added) break;
  }
  return out;
}

/** At most this many commercial-role lenses are offered at once (COM-13-1). */
export const MAX_ROLE_LENSES = 40;

/**
 * The commercial roles on Brain's recorded flows as goal lenses (COM-13-1).
 *
 * Each lens asks about one position a mapped subject's flows offer, in the
 * words the role model computed: what the position controls, what that is
 * worth or that nothing has established it, whether this operation may occupy
 * it and why, and its duties and risks. That is how the role model is used by
 * the running Brain — a goal's research is asked from it and the question is
 * recorded on the round's candidate — rather than computed only by the probe.
 * Interleaved across subjects so a bounded set reaches each one, and never
 * ranked by role: which role is best is the flow's own evidence's to say.
 * Remembered research is what the map is, so the origin is MEMORY. Pure.
 */
export function roleLenses(seeds: readonly RoleLensSeed[], max = MAX_ROLE_LENSES): GoalLens[] {
  const bySubject = new Map<string, RoleLensSeed[]>();
  for (const one of seeds) {
    if (!safeExclusion(one.angle)) continue;
    const list = bySubject.get(one.subject) ?? [];
    list.push(one);
    bySubject.set(one.subject, list);
  }
  const out: GoalLens[] = [];
  for (let depth = 0; out.length < max; depth += 1) {
    let added = false;
    for (const list of bySubject.values()) {
      const one = list[depth];
      if (!one || out.length >= max) continue;
      out.push({ id: `role-${lensId(one.key)}`, angle: one.angle.slice(0, 600), origin: 'MEMORY', seedKey: one.key });
      added = true;
    }
    if (!added) break;
  }
  return out;
}

/** The role-lens seeds of every subject on a project's industry map. Reads nothing itself. */
export async function roleLensSeedsFor(nodes: IndustryNode[], constraints: OpportunityConstraint[]): Promise<RoleLensSeed[]> {
  // Imported when used: the construction service reaches the goal modules, which reach this one.
  const { assembleEvidence, evidenceFromMap, subtreeFor } = await import('../industry/construction/service.ts');
  const out: RoleLensSeed[] = [];
  for (const root of nodes.filter((n) => n.parentId === null && !n.retiredAt)) {
    const map = evidenceFromMap(subtreeFor(nodes, root.name), constraints);
    if (map.flows.length === 0) continue;
    // The market the subject's own words name, never a fixed one (GB2 finding 5).
    const market = marketCodeIn(`${root.name} ${root.description ?? ''}`);
    const evidence = assembleEvidence({ text: root.name, industry: root.name, geography: market ? geoLabel(market) : null, map, recorded: [] });
    out.push(...roleLensSeeds(root.name, commercialRoles(evidence)));
  }
  return out;
}

/** At most this many open-world arrangements are offered as goal lenses at once (ARCH-01). */
export const MAX_OPEN_WORLD_LENSES = 40;

/**
 * The arrangements `openWorld` constructed for roles no held record represents,
 * as goal lenses (ARCH-01). This is where the running Brain uses them: a goal's
 * research is asked to test one, and the round's opening event records which
 * arrangement, how it was evaluated and what was still unpriced. Interleaved
 * across subjects so a bounded set reaches each, keeping each subject's own
 * evaluation order; no role, industry or category is preferred or filtered.
 * Built from the remembered map, so the origin is MEMORY. Pure.
 */
export function openWorldLenses(seeds: readonly OpenWorldLensSeed[], max = MAX_OPEN_WORLD_LENSES): GoalLens[] {
  const bySubject = new Map<string, OpenWorldLensSeed[]>();
  for (const one of seeds) {
    if (!safeExclusion(one.angle)) continue;
    const list = bySubject.get(one.subject) ?? [];
    list.push(one);
    bySubject.set(one.subject, list);
  }
  const out: GoalLens[] = [];
  for (let depth = 0; out.length < max; depth += 1) {
    let added = false;
    for (const list of bySubject.values()) {
      const one = list[depth];
      if (!one || out.length >= max) continue;
      out.push({ id: `open-${lensId(one.key)}`, angle: one.angle.slice(0, 700), origin: 'MEMORY', seedKey: one.key, openWorld: one.record });
      added = true;
    }
    if (!added) break;
  }
  return out;
}

/**
 * Markets are preferred for their economics and for how far the work can be
 * run remotely, never for where the owner happens to be (OPP-03). In every
 * question, so no round defaults to one place.
 */
export const MARKET_PREFERENCE_SENTENCE =
  'Prefer markets for their economics and for how much of the work can be run remotely; do not default to any one place, including wherever the owner is.';

/**
 * At most this many of a goal's own rounds are open at once. A concurrency
 * limit, never a limit on how much is searched: as each round settles the next
 * angle is asked, and a lens that found nothing is asked again later from
 * elsewhere rather than retired (`nextGoalRoundFor`).
 */
export const MAX_LIVE_GOAL_ROUNDS = 3;

/**
 * The part of a goal's live cap reserved for its constructed (`-mx-`) rounds
 * (§81, §83). A reservation, not a partition: lens rounds may use the whole cap
 * while no constructed research claims its part, and a constructed round may
 * always open inside its reserved part, however many lens rounds hold the rest.
 *
 * Until 2026-11-15 both classes were gated on one count of every goal round
 * still researching. Lens rounds open every pass and wait in the queue while
 * capacity is short, so they held the whole cap (production: 5 researching
 * against a cap of 3) and `openConstructedRound` refused every constructed
 * arrangement — 0 of 667 stored arrangements ever asked, though they are the
 * plan's own candidates. The bound stays: a lens round never opens while the
 * goal's research is at the cap, so a reservation taken over lens rounds
 * (at most this many above the cap) drains as they finish.
 */
export function constructedShare(liveCap: number): number {
  return Math.max(1, Math.floor(liveCap / 2));
}

/** Whether a round of the goal whose bucket prefix is `prefix` asks about a constructed arrangement. */
function isConstructedRound(one: Pick<CashDiscoveryRound, 'bucketId'>, prefix: string): boolean {
  return one.bucketId.startsWith(`${prefix}${ARRANGEMENT_BUCKET_MARK}`);
}

/**
 * What a goal round looks for first (owner, 2026-11-05): work run remotely and
 * fulfilled mostly by AI, sold to buyers who can be named, at prices buyers are
 * shown paying, collected fast. A preference in the question, not a filter:
 * the gate, harvest and plan judge every opening exactly as before.
 */
/*
 * Until 2026-11-07 this asked only for work to fulfil mostly with AI-produced digital output
 * that businesses pay for, which with the screens beside it steered every goal round away
 * from brokered home services and household buyers the owner allows (§91).
 */
export const REMOTE_AI_FOCUS =
  'Look for work this operation can run entirely online: work it fulfils with AI-produced digital output (documents, data, research, content, code, automations), and services that independent contractors or suppliers perform for businesses or households while this operation sells, books, refers or subcontracts them and coordinates them remotely (home services, local services, consumer services, small repeat purchases). Neither kind is preferred over the other. ' +
  'For each opening give: the kind of buyer and where they are found, a dated sign that buyers want it now, the price buyers are shown paying for it, how many such buyers there are and how often each buys, who performs or produces the work and how it is delivered, what it costs to get each customer, the cost per sale, and how quickly the money is collected.';

/**
 * The focus a goal's discovery question carries. The online-only focus is the
 * standing rule; an owner who offers their own work in the goal's words has
 * lifted it for that goal (`operatingModelSentenceFor`), and their own paid work
 * is searched for first, beside the remote kinds (integration diagnosis,
 * 2026-11-26: a licensed drone pilot and an owner offering 15 hours were both
 * searched for "work this operation can run entirely online"). Pure.
 */
export function discoveryFocusFor(objective: string | null | undefined, hours: { perWeek?: number | null; total?: number | null } = {}): string {
  const labour = ownerLabourWithHours(ownerLabourOffer(objective), hours, objective ?? '');
  if (!labour.offered) return REMOTE_AI_FOCUS;
  return (
    `The owner offered their own work for this goal ("${labour.evidence}"), so look first for work buyers book and pay the owner for directly, in person included, using what their words say they have — then for work independent contractors or suppliers perform while this operation sells, books, refers or subcontracts it, and for work fulfilled with AI-produced digital output. ` +
    REMOTE_AI_FOCUS.slice(REMOTE_AI_FOCUS.indexOf('For each opening give:'))
  );
}

/**
 * How a goal lens's answer becomes an opening, said in the question.
 *
 * The harvest files only a claim whose reader set `opportunity_signal`
 * (`signalledClaims`). A goal lens asks "which ways could bring this goal
 * money" — an arrangement question, not "find a published request" — and the
 * profile asks for a signal only on "a concrete opening", so workers answered
 * with buyer, price and settlement claims and tagged none of them. Production
 * read 0 of 18 goal rounds filing an opening, recorded as "round abandoned
 * with nothing found": the research ran, the claims were gated, and nothing
 * could be harvested. Constructed rounds met the same cause on 2026-11-02 and
 * were fixed by naming the field (`construct.ts`, `OPENING_SENTENCE`); this is
 * that fix for the lens rounds. The worker still decides whether a claim is
 * an opening and which signal it is, from the whole closed set; a signalled
 * claim passes the same gate, and the harvested piece is qualified like any
 * other. No bar is lowered.
 */
export const GOAL_OPENING_SENTENCE =
  'Report each way that a source shows a payer for as an opening, by setting opportunity_signal on the claim that names those buyers ' +
  `to whichever of ${OPPORTUNITY_SIGNALS.join(', ')} the source shows. ` +
  'A claim with no opportunity_signal is kept as evidence and never becomes an opening, so a way reported without one is lost to the goal.';

/**
 * A closed round that filed nothing, however it closed. This is what makes the
 * next asking start from how such openings are found (`methodFirst`): a search
 * that came back empty or stopped short is not repeated as it was.
 */
function roundFoundNothing(one: Pick<CashDiscoveryRound, 'state' | 'found'>): boolean {
  return (one.state === 'ABANDONED' || one.state === 'HARVESTED') && one.found === 0;
}

/**
 * A round whose research actually finished and filed nothing: evidence that
 * this angle, asked this way, has nothing to find. Only `HARVESTED` says the
 * research finished (its mission is DONE). `ABANDONED` means a mission that
 * failed, was cancelled, expired unlaunched, was answered by the archive or
 * parked at a decision. A round can end that way because Brain's own lane,
 * model route or database was down, and then the angle was never searched.
 * Brain's outage is nobody's no-show (§53), and a dead end is a watch, not a
 * verdict (§65), so an ABANDONED round is no evidence either way. It neither
 * lengthens a lens's wait nor erases the barren harvests before it.
 */
function roundSearchedAndFoundNothing(one: Pick<CashDiscoveryRound, 'state' | 'found'>): boolean {
  return one.state === 'HARVESTED' && one.found === 0;
}

/** A barren goal lens waits longer each time, up to this, and is never retired. */
export const GOAL_LENS_MAX_BACKOFF_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * When a goal lens may be asked again. Like `nextRoundFor`, except a lens that
 * keeps finding nothing backs off — a day, two, four, up to a week — instead of
 * stopping after three. A goal without a supported plan keeps searching until
 * its due date; only the wait between askings grows.
 */
export function nextGoalRoundFor(history: CashDiscoveryRound[], now: string): number | null {
  if (history.some((one) => one.state === 'OPEN')) return null;
  if (history.length === 0) return 1;
  const ordered = [...history].sort((a, b) => a.round - b.round);
  const last = ordered[ordered.length - 1]!;
  let barren = 0;
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const one = ordered[i]!;
    // A round that stopped before its research finished says nothing about the angle: skip it.
    if (one.state === 'ABANDONED' && one.found === 0) continue;
    if (roundSearchedAndFoundNothing(one)) barren += 1;
    else break;
  }
  const wait = Math.min(ROUND_COOL_OFF_MS * 2 ** barren, GOAL_LENS_MAX_BACKOFF_MS);
  const settledAt = last.harvestedAt ?? last.openedAt;
  if (Date.parse(now) - Date.parse(settledAt) < wait) return null;
  return last.round + 1;
}

/** Titles of the openings these rounds' ideas filed. */
async function foundByRounds(candidateIds: string[]): Promise<string[]> {
  if (candidateIds.length === 0) return [];
  const rows = await getDb().all<{ title: string }>(
    `SELECT title FROM cash_opportunities WHERE discovered_by_candidate_id IN (${candidateIds.map(() => '?').join(', ')}) ORDER BY created_at DESC LIMIT 20`,
    candidateIds,
  );
  return rows.map((one) => one.title);
}

/**
 * The owner's own words as the brief of a goal's search (2026-11-25).
 *
 * A goal's round asked "which lawful ways could bring this operation $N" and
 * named the Cash Mode sprint's standing objective, never the goal's: a request
 * to "start a resume-writing service", one "selling something to restaurants",
 * one in a stated city or one that rules out cold email reached the researcher
 * as "any way at all, in any market". The words are quoted, never interpreted:
 * where they name a business, an industry, a kind of buyer, a place or a
 * condition, the researcher is told that is the brief; where they name none, the
 * lens's own angle decides as before. Pure.
 */
export function ownerBrief(objective: string | null | undefined): string {
  const words = (objective ?? '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
  if (!words) return '';
  return (
    `The owner asked, in their own words: "${words.slice(0, 600)}". Where those words name a business, an ` +
    'industry, a kind of buyer, a place, a way of working or something to avoid, that is the brief: report ' +
    'ways inside it first, respect every limit and condition it states, and only then look further. '
  );
}

/** Why a goal pass opened no round: one of the null branches of `openGoalDiscovery`. */
export const GOAL_DISCOVERY_REFUSAL_REASONS = ['FOCUS', 'GATE_CLOSED', 'WINDOW_CLOSED', 'CAP_HELD', 'NO_LENS_DUE'] as const;
export type GoalDiscoveryRefusalReason = (typeof GOAL_DISCOVERY_REFUSAL_REASONS)[number];
export const GOAL_DISCOVERY_REFUSED_EVENT = 'CASH_GOAL_DISCOVERY_REFUSED';
/** One refusal row per goal per reason in this window, so a busy pass writes one row and not one per tick. */
export const GOAL_DISCOVERY_REFUSAL_EVERY_MS = 60 * 60 * 1000;

/**
 * Record why `openGoalDiscovery` opened no round for a goal
 * (ORIGINATED:GOAL_CONSTRAINT:OPENINGS.SEARCH_WIDENS). A goal blocked for days
 * at GOAL_SEARCH_WIDENS left no row saying which branch refused it, so a repair
 * could not be aimed. At most once per goal per reason per hour, read against
 * the pass's own clock. Observation only: it changes no cap, cool-off, gate or
 * focus rule, and a failure to record never changes what the pass returns.
 */
async function noteGoalDiscoveryRefused(input: {
  projectId: string;
  goalId: string;
  reason: GoalDiscoveryRefusalReason;
  now: string;
  summary: string;
  counts: Record<string, number | string | boolean | null>;
}): Promise<void> {
  try {
    const at = Date.parse(input.now);
    const recent = (await cashEventsOfKindInProject(input.projectId, GOAL_DISCOVERY_REFUSED_EVENT)).some((one) => {
      const d = (one.detail ?? {}) as Record<string, unknown>;
      if (d.goalId !== input.goalId || d.reason !== input.reason) return false;
      const then = Date.parse(typeof d.at === 'string' ? d.at : one.createdAt);
      return Number.isFinite(then) && Math.abs(at - then) < GOAL_DISCOVERY_REFUSAL_EVERY_MS;
    });
    if (recent) return;
    await recordCashEvent({
      projectId: input.projectId,
      kind: GOAL_DISCOVERY_REFUSED_EVENT,
      actorRef: 'BRAIN',
      summary: clamp(`Goal ${input.goalId} opened no discovery round (${input.reason}): ${input.summary}`, 500),
      detail: { goalId: input.goalId, reason: input.reason, at: input.now, ...input.counts },
    });
  } catch {
    // Recording why is diagnostic; the pass's answer does not depend on it.
  }
}

export async function openGoalDiscovery(input: {
  goal: { id: string; title: string };
  target: {
    projectId: string;
    remainingCents: number;
    currency: string;
    metricLabel: string;
    daysLeft: number | null;
    capitalCeilingCents: number | null;
    resources: string | null;
    capitalBeforeProofCents?: number | null;
    capitalPerWeekCents?: number | null;
    hoursCeiling?: number | null;
    hoursPerWeek?: number | null;
  };
  bestReach: number | null;
  /** Openings Brain already holds for the goal, so a new round looks elsewhere. */
  heldTitles?: string[];
  /**
   * What the goal's plan found wrong with what research has produced so far,
   * as instructions (`goals/researchYield.ts`): a search that keeps returning
   * openings the plan cannot use is asked differently, not again.
   */
  diagnosis?: string;
  now?: string;
  /**
   * How many of this goal's rounds may be open at once. Defaults to
   * `MAX_LIVE_GOAL_ROUNDS`; the plan pass raises it by the research surfaces
   * that are idle with nothing waiting (`spareResearchSurfaces`), so a goal's
   * search widens when the fleet has room and narrows when work queues up.
   */
  liveCap?: number;
}): Promise<OpenedDiscovery | null> {
  /*
   * Not behind `BRAIN_CLAUDE_DISCOVERY`. That switch stops *bulk* finding so the
   * Routines spend their capacity on research goals instead — and a goal's own
   * search is exactly that: aimed at one goal a person approved, at most
   * MAX_LIVE_GOAL_ROUNDS at once. Production, 2026-10-29: the switch was off,
   * so every goal round was refused before it was asked and the goal read
   * "keeps searching" over zero rounds. Like the feed shortlist, it asks anyway.
   */
  /*
   * Except under focus. A goal round is a Claude Routine hunting openings —
   * bulk finding for one goal — and focus is the owner saying Routines do not
   * hunt; the feeds and the free models do (the feed shortlist still reaches a
   * strong model). Rounds already open finish and are harvested. Under
   * brain-only mode a goal round is the free lane's, not a Routine's (§84,
   * §86), so focus has nothing here to protect and the goal keeps searching.
   */
  const now = input.now ?? new Date().toISOString();
  const t = input.target;
  const refused = async (reason: GoalDiscoveryRefusalReason, summary: string, counts: Record<string, number | string | boolean | null> = {}): Promise<null> => {
    await noteGoalDiscoveryRefused({ projectId: t.projectId, goalId: input.goal.id, reason, now, summary, counts });
    return null;
  };
  if (routineFocus() && !(await freeLaneOwnsResearch(t.projectId))) {
    return refused('FOCUS', 'routine focus is on and the free lane does not own this project\'s research.');
  }
  const gate = await discoveryAllowed(t.projectId);
  if (!gate.allowed || !gate.mode) {
    return refused('GATE_CLOSED', gate.reason, { modeState: gate.mode?.state ?? null });
  }
  const mode = gate.mode;
  if (t.daysLeft === null || t.daysLeft <= 0 || t.remainingCents <= 0) {
    return refused('WINDOW_CLOSED', 'the goal has no days left or nothing left to reach.', { daysLeft: t.daysLeft, remainingCents: t.remainingCents });
  }

  /*
   * One lens a pass, chosen by rotation: whichever this goal has asked least,
   * then in list order. Each lens is its own bucket, so it keeps its own
   * cool-off and its own three-barren-rounds stop, and a few run at once.
   */
  const prefix = `${GOAL_BUCKET_PREFIX}${input.goal.id}`;
  const mine = (await listRounds(t.projectId)).filter((one) => one.bucketId === prefix || one.bucketId.startsWith(`${prefix}-`));
  const liveCap = Math.max(MAX_LIVE_GOAL_ROUNDS, Math.trunc(input.liveCap ?? MAX_LIVE_GOAL_ROUNDS));
  /*
   * A goal's cap held by rounds that research nothing stopped its search
   * (production 2026-11-25: 0 of 20 goals short of a recommendable plan opened
   * a round, "live cap full of stalled rounds"). No round yields a slot
   * (`roundsHoldingSlots`): with the cap held, a lens round stalled behind a
   * full research grant gives its place to the next lens, one for one
   * (`retireQueueTailStalledRound`), retired only once that lens has been chosen,
   * below. With a grant slot free the discovery pass retires stalled rounds
   * itself. Constructed rounds keep their own rule (`openConstructedRound`).
   */
  const holding = await roundsHoldingSlots(mine, now, liveCap);
  const replaceStalled = holding >= liveCap;
  // Only a lens round gives its place to a lens: constructed rounds keep their own share (`openConstructedRound`).
  const lensRounds = mine.filter((one) => !isConstructedRound(one, prefix));
  const capHeld = (retireTried: boolean) =>
    refused('CAP_HELD', `${holding} round(s) hold the live cap of ${liveCap} and no stalled lens round could give its place.`, {
      holding,
      liveCap,
      lensRounds: lensRounds.length,
      openLensRounds: lensRounds.filter((one) => one.state === 'OPEN').length,
      retireTried,
    });
  if (replaceStalled && !(await stalledBehindFullGrant(lensRounds, now))) return capHeld(false);
  /*
   * The fixed angles are a starting point, not the whole map: Brain's own
   * industry map (`industry_nodes`, filled from classification systems and
   * research) adds an angle per industry it knows of, so the search reaches
   * parts of the economy no list here names. A fixed angle not yet asked still
   * comes first; after that, an industry nobody has looked at outranks an
   * angle asked again.
   */
  const nodes = await listNodes(t.projectId);
  const constraints = await listConstraintsForProject(t.projectId);
  /*
   * Which industries, in which order, is a market preference (OPP-03): by each
   * subject's own economics and how much of its work can be run remotely
   * (`rankSubjectMarkets`), never by where the owner is and never by the order
   * rows happen to come back in. The economics are the facts research filed
   * under each subject (`facts`): a map subject inherits no reference pack
   * (W-9), so without them every subject scores 0. That order decides which of two equally-asked
   * subjects makes the MAX_INDUSTRY_LENSES cut and which of two equally-asked
   * angles goes first; how often each was asked decides before it does.
   */
  /*
   * The cut is filled least-asked first, then by rank (META-18-1). Cutting the
   * ranking itself let the first MAX_INDUSTRY_LENSES rows win every tie: on a
   * map where most subjects have no economics yet they all score 0, rank by
   * row order, and the seeded, owner-familiar subjects took every lens, so a
   * subject added later never gathered the evidence it needed to outrank them.
   */
  const askedById = new Map<string, number>();
  for (const one of mine) askedById.set(one.bucketId, (askedById.get(one.bucketId) ?? 0) + 1);
  const industries: GoalLens[] = industryLensSelection(
    await rankSubjectMarkets(nodes, constraints, await listProjectConstructionFacts(t.projectId)),
    (nodeId) => askedById.get(`${prefix}-ind-${nodeId}`) ?? 0,
  ).map(({ node }) => ({ id: `ind-${node.id}`, angle: `the ${node.name} industry, and the businesses that supply, serve or buy from it`, origin: 'MEMORY' as const }));
  /*
   * And past the map, the opportunity field (OPP-03): remembered businesses and
   * transactions, what the world reported, recombinations of prior businesses —
   * unsuccessful ones included — and recorded constraints, each a lens of its
   * own. No category list filters them; they come after the fixed angles and
   * the industries, interleaved so every origin is reached within a cycle.
   */
  /*
   * The goal itself is fed into the field, so its FIRST_PRINCIPLES seed — the
   * goal reasoned backward into the transaction it needs — is a seed this
   * round can actually be asked from, and the same seed the probe reader
   * counts (`opportunityFieldHoldsOnRows`). Before, the field was given no
   * goals and the fixed angles were merely labelled FIRST_PRINCIPLES.
   */
  const goalRow = await getWorkstream(input.goal.id);
  const backward = goalRow ? firstPrinciplesSeed(goalRow) : null;
  const opportunities = await listOpportunities({ projectId: t.projectId });
  const field = opportunityField({
    nodes,
    opportunities,
    goals: goalRow ? [goalRow] : [],
    constraints,
  });
  /*
   * And the commercial roles on the flows that map records (COM-13-1): a lens
   * per position, asked in the role model's own terms, after the field lenses.
   */
  const roles = roleLenses(await roleLensSeedsFor(nodes, constraints));
  /*
   * And the arrangements nobody holds a record of (ARCH-01): for each mapped
   * subject, the roles no held row represents, constructed and evaluated by
   * `openWorld`, each a lens whose round tests that arrangement and records it.
   */
  const open = openWorldLenses(await openWorldLensSeedsFor({ nodes, constraints, opportunities, seeds: field }));
  const lenses: GoalLens[] = [...fixedLenses(backward), ...industries, ...originLenses(field), ...roles, ...open];
  const due = lenses.map((lens, index) => {
    const id = `${prefix}-${lens.id}`;
    const history = mine.filter((one) => one.bucketId === id);
    return { lens, index, id, history, next: nextGoalRoundFor(history, now) };
  })
    .filter((one): one is typeof one & { next: number } => one.next !== null);
  /*
   * Progressive deepening (GB2): a lens whose last round finished and filed an
   * opening, or left a mandatory requirement unresolved, is asked before any
   * lens that does not — by what its way of looking has yielded
   * (`yieldBalance`), never by rotation — and its next question carries what
   * was left open. Least-asked rotation alone reached a lens again only after
   * every other one (production: 122 rounds, no round 2). One pick in
   * `DEEPEN_BREADTH_EVERY` keeps the rotation, so new ground is still reached.
   */
  const reading = await discoveryYield(t.projectId);
  const exploit = new Set(yieldBalance(reading, due.map((one) => one.id)).exploit);
  const yieldOf = new Map(reading.byMethod.map((one) => [one.key, one]));
  const lastOf = (history: readonly CashDiscoveryRound[]) => [...history].sort((a, b) => b.round - a.round)[0] ?? null;
  const { roundGaps } = await import('../research/goalContinuation.ts');
  const gapsByIdea = await roundGaps(due.map((one) => lastOf(one.history)).filter((one): one is CashDiscoveryRound => one?.state === 'HARVESTED').map((one) => one.candidateId));
  const breadthTurn = mine.length % DEEPEN_BREADTH_EVERY === DEEPEN_BREADTH_EVERY - 1;
  const choices = due
    .map((one) => {
      const last = lastOf(one.history);
      const gaps = last ? carriedGaps(last.round, gapsByIdea.get(last.candidateId) ?? []) : [];
      return { ...one, gaps, value: { deepens: deepens(last, gaps), exploit: exploit.has(one.id), yield: yieldOf.get(one.id) ?? null } };
    })
    .sort(
      (a, b) =>
        (breadthTurn ? 0 : deepeningOrder(a.value, b.value)) ||
        // A field lens ranks as if asked once already: it is asked whenever the fixed angles and the
        // industries are cooling off, and never pushes ahead of re-asking one of them that is due.
        a.history.length + fieldPenalty(a.lens) - (b.history.length + fieldPenalty(b.lens)) ||
        a.index - b.index,
    );
  const choice = choices[0];
  if (!choice) {
    const histories = lenses.map((lens) => mine.filter((one) => one.bucketId === `${prefix}-${lens.id}`));
    const open = histories.filter((h) => h.some((one) => one.state === 'OPEN')).length;
    return refused('NO_LENS_DUE', `every one of ${lenses.length} lens(es) is open or in its cool-off.`, {
      lenses: lenses.length,
      open,
      coolingOff: lenses.length - open,
      rounds: mine.length,
    });
  }
  // The chosen lens has no OPEN round, so the round retired here is never the one asked next.
  if (replaceStalled && !(await retireQueueTailStalledRound(t.projectId, lensRounds, now))) return capHeld(true);
  const { lens, id, history, next } = choice;
  const origins: OpportunityOrigin[] = [lens.origin];
  const seedKeys = lens.seedKey ? [lens.seedKey] : [];

  const amount = `${t.currency} ${(t.remainingCents / 100).toFixed(0)}`;
  const held =
    input.bestReach === null
      ? 'Brain holds no opening far enough along to plan with.'
      : `Combined in every way Brain could, at prices buyers are shown to pay, the openings it holds reach at most ${t.currency} ${Math.round(input.bestReach)} of it.`;
  const capital =
    t.capitalCeilingCents === null
      ? 'The owner has not said how much of their own capital this goal may use, so name what each opening needs up front.'
      : `The owner has said this goal may use up to ${t.currency} ${(t.capitalCeilingCents / 100).toFixed(0)} of capital, so name what each opening needs up front.`;
  const resources = t.resources ? `What the owner has to work with: ${t.resources}.` : 'The owner has not described other resources.';
  const pace =
    t.capitalBeforeProofCents != null || t.capitalPerWeekCents != null
      ? 'The owner wants money to come in step by step: ' +
        (t.capitalBeforeProofCents != null ? `no more than ${t.currency} ${(t.capitalBeforeProofCents / 100).toFixed(0)} tied up before the first payment arrives, ` : '') +
        (t.capitalPerWeekCents != null ? `no more than ${t.currency} ${(t.capitalPerWeekCents / 100).toFixed(0)} newly tied up a week, ` : '') +
        'so prefer ways that can be tried small and pay quickly and repeatedly, and say plainly when a way only pays after a competitive award or in one lump at the end.'
      : '';
  const already = (input.heldTitles ?? []).slice(0, 8);
  const elsewhere = already.length
    ? ` Brain already holds openings like these, and none yet makes a realistic plan, so look for different kinds: ${already.map((one) => `"${one.slice(0, 80)}"`).join('; ')}.`
    : '';
  /*
   * Finding what exists and knowing how to find it are two questions. When
   * this angle's last search came back empty or failed, the next one does not
   * repeat it: it first works out how openings of this kind are actually found
   * — the directories, registers, feeds, trade lists and search
   * terms — and reports what it found through each, so the method is tested
   * on real results and the sources that work are measured from then on.
   */
  const last = [...history].sort((a, b) => b.round - a.round)[0];
  const methodFirst =
    last && roundFoundNothing(last)
      ? 'The last search from this angle found nothing usable, so start with how such openings are actually found: name the specific directories, public registers, feeds, trade associations and search terms where buyers of this kind publish what they need, open each, say which produced live openings and which did not, and report the openings found through the ones that worked. '
      : '';
  const learned = yieldGuidance(reading);
  const bucket = goalBucket(
    input.goal.id,
    input.goal.title,
    methodFirst +
    ownerBrief(goalRow?.intent ?? input.goal.title) +
    `Looking at ${lens.angle} — in any market or industry, and as one opening or several running at once — ` +
      `which lawful ways could bring this operation ${amount} more of ` +
      `${t.metricLabel} within ${t.daysLeft} day${t.daysLeft === 1 ? '' : 's'}? ${held}${elsewhere} ${capital} ${resources} ${pace} ` +
      `Report ways that could bring at least ${t.currency} ${Math.round((t.remainingCents / 100) * 0.1)} within that time — alone, or as a stream many buyers pay repeatedly. A small price is not a reason to leave a way out: a $50–$300 service or sale that many households or businesses buy again and again counts by its total, so give how many buyers there are and how often each buys. Leave out only one-off contests, bounties and submissions that pay a few hundred at most. ` +
      'For each, name who pays, what buyers are published as actually paying, when the money would settle, ' +
      'what it needs up front, and what it would need that the operation does not have yet?' +
      ` ${discoveryFocusFor(goalRow?.intent ?? input.goal.title, { perWeek: input.target.hoursPerWeek ?? null, total: input.target.hoursCeiling ?? null })}` +
      ` ${GOAL_OPENING_SENTENCE}` +
      (input.diagnosis ? ` ${input.diagnosis}` : '') +
      (learned ? ` ${learned}` : '') +
      ' For each opening, say how it was found: the source and the search that led to it.',
    lens.id,
  );
  const frame = await executionFrame(t.projectId, mode.currency);
  const heldLines = await heldExclusions({ projectId: t.projectId, bucket, history });
  // A lens asked again must look somewhere else, not repeat the same search.
  const before = await foundByRounds(history.map((one) => one.candidateId));
  if (history.length > 0) {
    bucket.question +=
      before.length > 0
        ? ` Earlier searches from this angle already found: ${before.slice(0, 8).map((one) => `"${one.slice(0, 80)}"`).join('; ')}. ` +
          'Look in different industries, markets, regions and kinds of buyer than those.'
        : ' Earlier searches from this angle found nothing usable, so search differently: other industries, other regions, other kinds of buyer, and other kinds of source.';
  }
  // What the last round left unresolved, verbatim (GB2 deepening), and the market the lens names (GB2 finding 5).
  const carried = carriedGapsSentence(choice.gaps);
  if (carried) bucket.question += ` ${carried}`;
  const market = marketCodeIn(lens.angle) ?? marketCodeIn(goalRow?.intent ?? input.goal.title);
  if (market) bucket.question += ` ${marketSentence(market, geoLabel(market))}`;
  const round = await openBucketRound({
    projectId: t.projectId,
    mode,
    bucket,
    next,
    // Framed by the goal it serves, in the owner's own words — not the sprint's standing objective (2026-11-25).
    statement: questionFor(bucket, input.goal.title || mode.objective, next, history, heldLines, frame, commonTo(await liveGoalLimits(t.projectId, new Date().toISOString()))),
    origins,
    seedKeys,
    ...(lens.openWorld ? { openWorld: lens.openWorld } : {}),
  });
  return round ? { bucketId: id, candidateId: round.candidateId, round: next } : null;
}

/**
 * Open one round for an arrangement Brain constructed itself (§81).
 *
 * The construction module decides *what* to ask — an arrangement composed from
 * a buyer population, a need, a way to fulfil it and a way to be paid, none of
 * which a person named — and this is the only door it asks through: the same
 * gate, the same frame, the same candidate-and-round transaction and the same
 * harvest every goal lens uses. The bucket id carries the arrangement's key,
 * so each arrangement keeps its own history and backoff, and its rounds count
 * against construction's reserved share of the goal's live cap
 * (`constructedShare`), which lens rounds cannot occupy. It opens inside an ACTIVE sprint
 * or under the live standing research grant (`knowledgeResearchAllowed`), so
 * the arrangement library's counters and verdicts keep moving with no sprint.
 */
export async function openConstructedRound(input: {
  goal: { id: string; title: string };
  projectId: string;
  /** Stable, short, url-safe: becomes `goal-<goalId>-mx-<key>`. */
  key: string;
  title: string;
  question: string;
  now?: string;
  liveCap?: number;
  /**
   * Where the arrangement came from. Constructed backward from the goal unless
   * the construction says it was seeded otherwise (OPP-03).
   */
  origins?: readonly OpportunityOrigin[];
  seedKeys?: readonly string[];
  /**
   * The arrangement's price is unknown while research has since established
   * its cost, and `question` asks for the missing price itself: the round may
   * open before the barren backoff ends (`priceReaskRound`), at most until the
   * arrangement has been asked this many times in all. Every other guard holds.
   */
  priceReaskUpTo?: number;
}): Promise<OpenedDiscovery | null> {
  const now = input.now ?? new Date().toISOString();
  const nextFor = (rounds: CashDiscoveryRound[]): number | null =>
    nextGoalRoundFor(rounds, now) ?? (input.priceReaskUpTo ? priceReaskRound(rounds, now, input.priceReaskUpTo) : null);
  /*
   * Knowledge work (F7): an ACTIVE sprint, or the standing research grant the
   * industry kernel maps under (§40, §52). Winding a sprint down ends the
   * sprint's own discovery — its lenses, buckets and lift — not this.
   */
  const gate = await knowledgeResearchAllowed(input.projectId);
  if (!gate.allowed || !gate.mode) return null;
  // Under the standing grant the question is framed by the goal it serves, not the wound-down sprint's objective.
  const mode = gate.basis === 'STANDING' ? { ...gate.mode, objective: input.goal.title } : gate.mode;
  const prefix = `${GOAL_BUCKET_PREFIX}${input.goal.id}`;
  const mine = (await listRounds(input.projectId)).filter((one) => one.bucketId === prefix || one.bucketId.startsWith(`${prefix}-`));
  const liveCap = Math.max(MAX_LIVE_GOAL_ROUNDS, Math.trunc(input.liveCap ?? MAX_LIVE_GOAL_ROUNDS));
  const mx = mine.filter((one) => isConstructedRound(one, prefix));
  /*
   * Inside its reserved share of the goal's live cap a constructed round opens
   * whatever the lens rounds hold; past it, only while the whole cap has room.
   * Counted together alone, queued lens rounds held every slot and no
   * arrangement was ever asked (2026-11-15, `constructedShare`).
   */
  /*
   * A price re-ask is not held back by a round that never launched: one whose
   * idea has waited past `UNLAUNCHED_YIELDS_AFTER_MS` with no mission is
   * waiting for the research grant, not researching, and the grant's own cap
   * still decides every launch (production 2026-11-18: cdr_8c45a2cc unlaunched
   * ten hours held the goal's one constructed slot from 2821cce3c372).
   */
  const yielded = async (rs: readonly CashDiscoveryRound[]): Promise<number> => (input.priceReaskUpTo ? staleUnlaunchedRounds(rs, now) : 0);
  if ((await roundsStillResearching(mx)) - (await yielded(mx)) >= constructedShare(liveCap) && (await roundsStillResearching(mine)) - (await yielded(mine)) >= liveCap) return null;
  /*
   * Focus keeps exactly this search (§83): an approved goal's constructed
   * arrangements, inside an ACTIVE sprint or the standing grant (the gate above), at most
   * `focusConstructedCap` open at once. Lens rounds, bulk discovery and the
   * idle-fill lift stay stopped. #389 stopped this too, and with it the only
   * research that could add an opening the held ones cannot reach.
   */
  const focusCap = await constructedCapFor(input.projectId);
  /*
   * Under focus the cap counts constructed research still running under a
   * round already closed, not only OPEN rounds (§83): a park closes a round
   * while its research goes on, and that research is still a Routine's.
   */
  if (focusCap !== null && (await liveConstructedResearch(mx)) - (await yielded(mx)) >= focusCap) return null;
  const lens = `mx-${input.key}`;
  const id = `${prefix}-${lens}`;
  const history = mine.filter((one) => one.bucketId === id);
  const next = nextFor(history);
  if (next === null) return null;
  /*
   * The arrangement's history across every goal in the project (K-5): a
   * second goal asking about a structure the first already asked about waits
   * out the same backoff and never researches it twice at once, and one
   * research refuted is not asked again until its inputs change (K-4). The
   * library row is current — the plan records each construction before it
   * asks — so its `inputs_digest` is the arrangement's inputs now.
   */
  const everyGoal = (await listRounds(input.projectId)).filter((one) => one.bucketId.startsWith(GOAL_BUCKET_PREFIX) && one.bucketId.endsWith(`-${lens}`));
  if (nextFor(asOneHistory(everyGoal)) === null) return null;
  const stored = await arrangementForLegacyKey(input.projectId, input.key);
  if (stored?.verdict?.verdict === 'REFUTED' && stored.verdict.inputsDigest === stored.inputsDigest) return null;
  /*
   * An earlier round of this design closed while its research ran on: asking
   * again now would research the same design twice. Production, 2026-11-02:
   * mx-7b4358e63f7c read ABANDONED over a RUNNING mission.
   */
  if (everyGoal.length > 0) {
    const missions = await missionsForRounds(everyGoal.map((one) => one.candidateId));
    if ([...missions.values()].some((one) => one.latest && !TERMINAL_MISSION.has(one.latest.state))) return null;
  }
  const bucket = goalBucket(input.goal.id, input.goal.title, input.question, lens);
  bucket.title = input.title.slice(0, 160);
  const frame = await executionFrame(input.projectId, mode.currency);
  const held = await heldExclusions({ projectId: input.projectId, bucket, history });
  const round = await openBucketRound({
    projectId: input.projectId,
    mode,
    bucket,
    next,
    statement: questionFor(bucket, mode.objective, next, history, held, frame),
    ...(await constructedOrigins(input)),
  });
  if (round) await noteConstructedRoundOpened(input.projectId, input.key, now).catch(() => false);
  return round ? { bucketId: id, candidateId: round.candidateId, round: next } : null;
}

/** How long a goal round may wait with no mission before it stops holding a slot from a price re-ask. */
export const UNLAUNCHED_YIELDS_AFTER_MS = 60 * 60 * 1000;

/**
 * OPEN rounds whose idea has never become a mission for at least
 * `UNLAUNCHED_YIELDS_AFTER_MS`: a healthy tick launches one within minutes, so
 * such a round is queued for the research grant and researches nothing.
 */
export async function staleUnlaunchedRounds(rounds: readonly CashDiscoveryRound[], now: string, after: number = UNLAUNCHED_YIELDS_AFTER_MS): Promise<number> {
  return (await unlaunchedRoundsPast(rounds, now, after)).length;
}

/** The rounds `staleUnlaunchedRounds` counts, oldest first. */
async function unlaunchedRoundsPast(rounds: readonly CashDiscoveryRound[], now: string, after: number): Promise<CashDiscoveryRound[]> {
  const waiting = rounds.filter((one) => one.state === 'OPEN' && Date.parse(now) - Date.parse(one.openedAt) >= after);
  if (waiting.length === 0) return [];
  const missions = await missionsForRounds(waiting.map((one) => one.candidateId));
  return waiting
    .filter((one) => !missions.get(one.candidateId)?.latest)
    .sort((a, b) => Date.parse(a.openedAt) - Date.parse(b.openedAt) || a.id.localeCompare(b.id));
}

/**
 * How many of these rounds hold a slot of a live cap of `cap`: every round
 * still researching (`roundsStillResearching`). No round yields its slot.
 *
 * A goal round unlaunched past `UNLAUNCHED_GOAL_ROUND_MS` is in one of two
 * states. With a research slot free, the discovery pass that runs before every
 * goal pass retires it (`expireUnlaunchedGoalRound`) and its slot frees by the
 * ordinary rule. With every slot of the grant held it is queued, and letting
 * it yield admitted up to `cap` more rounds behind a grant that could launch
 * none of them: admission without capacity (review F1, 2026-11-25; Breakwater,
 * DAGOR). A short goal still keeps searching then, but by replacing its
 * stalled lens round at the tail of its launch queue one for one (`retireQueueTailStalledRound`), so the
 * questions queued behind the grant are renewed and never multiplied. `cap`
 * is kept for callers; it no longer changes the count.
 */
export async function roundsHoldingSlots(rounds: readonly CashDiscoveryRound[], _now: string, _cap: number): Promise<number> {
  return roundsStillResearching(rounds);
}

/**
 * Whether one of these rounds is stalled behind a full research grant: unlaunched
 * past `UNLAUNCHED_GOAL_ROUND_MS` while every slot of the grant is held, the one
 * state in which the expiry keeps it queued (`unlaunchedWaitIsTheGrants`).
 */
async function stalledBehindFullGrant(rounds: readonly CashDiscoveryRound[], now: string): Promise<boolean> {
  if ((await staleUnlaunchedRounds(rounds, now, UNLAUNCHED_GOAL_ROUND_MS)) === 0) return false;
  const projectId = rounds[0]?.projectId;
  return !!projectId && (await unlaunchedWaitIsTheGrants(projectId));
}

/** The launch queue's rank of an idea's priority (`nextLaunchable`). */
const LAUNCH_PRIORITY_RANK: Record<string, number> = { MUST_DO: 0, BIG_MOVE: 1, WORTH_DOING: 2, EXPLORE: 3 };

/**
 * These rounds, the one whose idea the research grant would launch LAST first:
 * the reverse of the launch queue's own order within a goal (`nextLaunchable`
 * — priority, ordinal, created, then the round's age). Retiring in this order
 * never discards the head of the goal's queue, the question a freed slot
 * would answer next (review F2).
 */
async function launchQueueTailFirst(rounds: readonly CashDiscoveryRound[]): Promise<CashDiscoveryRound[]> {
  const keyed = await Promise.all(
    rounds.map(async (round, index) => {
      const idea = await getCandidate(round.candidateId);
      return {
        round,
        index,
        priority: LAUNCH_PRIORITY_RANK[idea?.priority ?? ''] ?? 4,
        ordinal: idea?.ordinal ?? 999,
        created: idea ? Date.parse(idea.createdAt) : Date.parse(round.openedAt),
      };
    }),
  );
  return keyed
    .sort((a, b) => b.priority - a.priority || b.ordinal - a.ordinal || b.created - a.created || b.index - a.index)
    .map((one) => one.round);
}

/**
 * Retire one stalled lens round of a goal whose live cap is held — the one at
 * the tail of the goal's launch queue (`launchQueueTailFirst`), never the
 * head — so the next lens takes its place: one for one, never a constructed round, and
 * only while the research grant is full (`stalledBehindFullGrant`) — with a
 * slot free the discovery pass retires stalled rounds itself.
 *
 * A goal whose rounds stalled from a cause that persisted (the grant shut, a
 * launch queue never reached) otherwise opened nothing for as long as it
 * lasted: "live cap full of stalled rounds". Replacing rather than adding keeps
 * the goal's queued questions at its cap (review F1): the search moves on to a
 * new lens without admitting work the grant cannot launch. The idea is retired
 * by the expiry's own rule (`rejectUnlaunchedIdea`); the round closes
 * ABANDONED, which is no evidence about its lens (§53, §65), so the lens is
 * asked again after its cool-off. Nothing is deleted or launched. A round with
 * a mission, or not yet stalled, is never touched.
 */
async function retireQueueTailStalledRound(projectId: string, rounds: readonly CashDiscoveryRound[], now: string): Promise<boolean> {
  if (!(await stalledBehindFullGrant(rounds, now))) return false;
  // The tail of the launch queue gives its place, never the head (review F2): the idea the grant would
  // launch next keeps its turn, and the one replaced is the one that would have waited longest anyway.
  const stalled = await launchQueueTailFirst(await unlaunchedRoundsPast(rounds, now, UNLAUNCHED_GOAL_ROUND_MS));
  for (const round of stalled) {
    if (!(await rejectUnlaunchedIdea(round.candidateId))) continue;
    const found = (await listOpportunities({ projectId })).filter((one) => one.discoveryRoundId === round.id).length;
    if (!(await closeRound({ id: round.id, to: 'ABANDONED', found }))) continue;
    const cause = abandonedRoundCause({ mission: null, expired: true });
    await recordCashEvent({
      projectId,
      kind: 'CASH_DISCOVERY_ROUND_STOPPED',
      actorRef: 'BRAIN',
      summary:
        `Discovery round ${round.round} of "${round.bucketId}" stopped without finishing (its idea never launched in ` +
        `${UNLAUNCHED_GOAL_ROUND_MS / 3_600_000} hours behind a full research grant, so the last of the goal's ` +
        `stalled rounds gave its place to the next lens), having filed ${found} opening(s). The bucket will be asked again after its cool-off.`,
      detail: {
        roundId: round.id,
        bucketId: round.bucketId,
        missionId: null,
        missionState: null,
        missionAttempt: null,
        orchestrationId: null,
        binId: null,
        terminalReason: null,
        waitingOn: null,
        cause,
        failureClass: abandonedFailureClass(cause),
        found,
      },
    });
    return true;
  }
  return false;
}

/** How long after its last round settled an arrangement may be re-asked for its missing price. */
export const PRICE_REASK_AFTER_MS = 6 * 60 * 60 * 1000;

/**
 * The round number a price re-ask may open as, or null. Pure. Nothing open,
 * fewer than `upTo` askings in all (§15: a bounded number of differently
 * worded attempts, never a loop), and the last one settled at least
 * `PRICE_REASK_AFTER_MS` ago. Production, 2026-11-18: arrangement
 * 2821cce3c372 gained a researched run cost after its one round found
 * nothing, and the barren backoff held it two days with its price unknown.
 */
export function priceReaskRound(history: CashDiscoveryRound[], now: string, upTo: number): number | null {
  if (history.length === 0) return 1;
  if (history.some((one) => one.state === 'OPEN')) return null;
  if (history.length >= upTo) return null;
  const last = [...history].sort((a, b) => a.round - b.round)[history.length - 1]!;
  const settledAt = last.harvestedAt ?? last.openedAt;
  if (Date.parse(now) - Date.parse(settledAt) < PRICE_REASK_AFTER_MS) return null;
  return last.round + 1;
}

/**
 * Several goals' rounds about one arrangement, as one history: numbered by
 * when they opened, so `nextGoalRoundFor`'s barren backoff counts every goal's
 * finished askings rather than one bucket's.
 */
function asOneHistory(rounds: readonly CashDiscoveryRound[]): CashDiscoveryRound[] {
  return [...rounds]
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt) || a.id.localeCompare(b.id))
    .map((one, index) => ({ ...one, round: index + 1 }));
}

/**
 * Where a constructed round came from. The construction's own origins when it
 * names them; otherwise it was reasoned backward from the goal, and the round
 * records the goal's FIRST_PRINCIPLES seed — the one the probe reader counts —
 * rather than the label alone.
 */
async function constructedOrigins(input: { goal: { id: string }; origins?: readonly OpportunityOrigin[]; seedKeys?: readonly string[] }): Promise<{ origins: readonly OpportunityOrigin[]; seedKeys: readonly string[] }> {
  if (input.origins && input.origins.length > 0) return { origins: input.origins, seedKeys: input.seedKeys ?? [] };
  if (input.seedKeys && input.seedKeys.length > 0) return { origins: ['FIRST_PRINCIPLES'], seedKeys: input.seedKeys };
  const goal = await getWorkstream(input.goal.id);
  const backward = goal ? firstPrinciplesSeed(goal) : null;
  return { origins: ['FIRST_PRINCIPLES'], seedKeys: backward ? [backward.key] : [] };
}

const TERMINAL_MISSION = new Set(['DONE', 'FAILED', 'CANCELLED']);

/**
 * How many of these rounds still hold a research slot: OPEN rounds less those
 * whose research has finished — every fragment of every mission the round's
 * idea launched is terminal — while their synthesis and audit run on.
 *
 * A round's openings are harvested fragment by fragment as each one is gated
 * (`signalledClaims` reads ACCEPTED and BLOCKED fragments), so a round whose
 * fragments are all done has nothing left to discover. It stayed OPEN — and
 * counted against the goal's live cap — until its packet's synthesis and audit
 * ended, which on the free lane is often longer than the research was: the
 * goal's next question waited for the previous one's paperwork. The round
 * still closes, and still records what it found, exactly as before.
 */
export async function roundsStillResearching(rounds: readonly CashDiscoveryRound[]): Promise<number> {
  const open = rounds.filter((one) => one.state === 'OPEN');
  if (open.length === 0) return 0;
  const finished = await researchFinished(open.map((one) => one.candidateId));
  return open.filter((one) => !finished.has(one.candidateId)).length;
}

/**
 * Fragment states that hold no research slot. Terminal ones, and a fragment
 * parked for a person (`NEEDS_HUMAN`): it waits for somebody's answer, no
 * worker researches it, and counting it kept a round "still researching" for
 * as long as nobody answered — a slot held for ever by research that was not
 * running (§53, §83). The round still closes, and the fragment still waits.
 */
const SLOTLESS_FRAGMENT_STATES = ['ACCEPTED', 'BLOCKED', 'REJECTED', 'CANCELLED', 'NEEDS_HUMAN'] as const;

/** Candidates whose launched research has nothing left to run: every fragment of every mission is slotless. */
async function researchFinished(candidateIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(candidateIds)];
  if (ids.length === 0) return new Set();
  const finished = await getDb().all<{ candidate_id: string }>(
    `SELECT DISTINCT m.candidate_id FROM russell_missions m
      WHERE m.candidate_id IN (${ids.map(() => '?').join(', ')}) AND m.orchestration_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM research_fragments f WHERE f.orchestration_id = m.orchestration_id)
        AND NOT EXISTS (
          SELECT 1 FROM russell_missions m2 JOIN research_fragments f2 ON f2.orchestration_id = m2.orchestration_id
           WHERE m2.candidate_id = m.candidate_id AND f2.status NOT IN (${SLOTLESS_FRAGMENT_STATES.map(() => '?').join(', ')}))`,
    [...ids, ...SLOTLESS_FRAGMENT_STATES],
  );
  return new Set(finished.map((one) => one.candidate_id));
}

/** Mission states in which research may still be running. NEEDS_HUMAN is parked for a person, not researching. */
const RESEARCHING_MISSION = new Set(['PLANNED', 'LAUNCHING', 'RUNNING', 'WAITING']);

/**
 * Constructed research live among these rounds: OPEN ones still researching,
 * plus closed ones whose idea's latest mission is still researching.
 *
 * Both halves read the same rule as `roundsStillResearching`. A closed round
 * whose mission parked at a decision (NEEDS_HUMAN), or whose fragments have
 * all ended while its synthesis runs on, used to count as live for ever —
 * production, 2026-11-15: 9 "live" constructed rounds against a focus cap of
 * 5, none asked in the last day — so the focus cap was held by research that
 * was not running.
 */
export async function liveConstructedResearch(rounds: readonly CashDiscoveryRound[]): Promise<number> {
  const open = await roundsStillResearching(rounds);
  const closed = rounds.filter((one) => one.state !== 'OPEN');
  if (closed.length === 0) return open;
  const missions = await missionsForRounds(closed.map((one) => one.candidateId));
  const running = [...missions.values()].filter((one) => one.latest && RESEARCHING_MISSION.has(one.latest.state)).map((one) => one.candidateId);
  const finished = await researchFinished(running);
  return open + running.filter((id) => !finished.has(id)).length;
}

/**
 * The order buckets are offered in: the least-asked mechanism first.
 *
 * `openDiscovery` opens one round a tick and every bucket is re-asked after its
 * cool-off, so whichever buckets come first in the list are the ones asked over
 * and over. Thirteen of the first thirteen were small digital-service plays,
 * which is how discovery concentrated on one kind of opening. A mechanism with
 * nine buckets now gets the same share of asking as a mechanism with one, a
 * bucket never asked comes before one asked again inside its mechanism, and
 * list order only breaks a tie. It changes which question is asked next and
 * nothing about whether any may be.
 */
export function fairOrder(buckets: readonly SearchBucket[], rounds: readonly CashDiscoveryRound[]): SearchBucket[] {
  const byMechanism = new Map<string, number>();
  const byBucket = new Map<string, number>();
  for (const round of rounds) {
    byMechanism.set(round.mechanism, (byMechanism.get(round.mechanism) ?? 0) + 1);
    byBucket.set(round.bucketId, (byBucket.get(round.bucketId) ?? 0) + 1);
  }
  // Greedy, so one pass that opens several rounds interleaves mechanisms too:
  // each pick counts as an asking of its mechanism before the next is chosen.
  const left = buckets.map((bucket, index) => ({ bucket, index }));
  const out: SearchBucket[] = [];
  while (left.length > 0) {
    let best = 0;
    for (let i = 1; i < left.length; i += 1) {
      const a = left[i]!;
      const b = left[best]!;
      const order =
        (byMechanism.get(a.bucket.mechanism) ?? 0) - (byMechanism.get(b.bucket.mechanism) ?? 0) ||
        (byBucket.get(a.bucket.id) ?? 0) - (byBucket.get(b.bucket.id) ?? 0) ||
        a.index - b.index;
      if (order < 0) best = i;
    }
    const [picked] = left.splice(best, 1);
    out.push(picked!.bucket);
    byMechanism.set(picked!.bucket.mechanism, (byMechanism.get(picked!.bucket.mechanism) ?? 0) + 1);
  }
  return out;
}

/**
 * The order discovery asks its buckets in.
 *
 * While the commercial-intermediation family declaration is current
 * (`familyCurrent`), its buckets are asked first — fairly among themselves —
 * and every other bucket follows in its own fair order. A bucket already asked
 * waits out its re-ask interval in `nextRoundFor`, so going first never starves
 * the rest. When the declaration lapses nothing is removed: the intermediation
 * buckets keep their ordinary place and `fairOrder` alone decides, so the family
 * never becomes a forever-only market (S-0148).
 */
export function discoveryOrder(
  buckets: readonly SearchBucket[],
  rounds: readonly CashDiscoveryRound[],
  now: Date | string = new Date(),
  declaration: FamilyDeclaration = INTERMEDIATION_FAMILY,
): SearchBucket[] {
  if (!familyCurrent(declaration, now)) return fairOrder(buckets, rounds);
  const family = buckets.filter((one) => isIntermediationBucket(one));
  if (family.length === 0) return fairOrder(buckets, rounds);
  const rest = buckets.filter((one) => !isIntermediationBucket(one));
  return [...fairOrder(family, rounds), ...fairOrder(rest, rounds)];
}

/**
 * A round insert lost its `ON CONFLICT DO NOTHING` race.
 *
 * Thrown to roll back the candidate created in the same transaction, never
 * caught outside `openDiscovery`'s own loop.
 */
class RoundNotOpened extends Error {}

/**
 * How long a finished bucket waits before Brain asks it again.
 *
 * A sprint that searched once in its first hour and never again is not what a
 * month of broad discovery is for — published requests appear daily, and the
 * buckets are places to look rather than questions with final answers. So a
 * round is re-asked, and the cool-off is what keeps "ongoing" from becoming
 * "uncontrolled": one re-ask per bucket per day, and only once the previous
 * round has actually been answered.
 */
export const ROUND_COOL_OFF_MS = 24 * 60 * 60 * 1000;

/** How many times Brain will re-ask a bucket that keeps finding nothing. */
export const BARREN_ROUNDS = 3;

/**
 * Which round of this bucket to open now, or null for none.
 *
 * Three conditions, and each one is a bound rather than a preference. A bucket
 * with a live round is not asked twice at once, because the second would
 * duplicate the first's spending. A finished round waits out the cool-off. And
 * a bucket whose last `BARREN_ROUNDS` rounds all found nothing stops — not
 * because looking is forbidden, but because Brain has now documented that
 * there is nothing there, and re-asking is the allowance spent to learn it
 * again. That is §13's rule about the archive, applied to Brain's own history.
 */
export function nextRoundFor(history: CashDiscoveryRound[], now: string): number | null {
  if (history.some((one) => one.state === 'OPEN')) return null;
  if (history.length === 0) return 1;

  const ordered = [...history].sort((a, b) => a.round - b.round);
  const last = ordered[ordered.length - 1]!;
  const settledAt = last.harvestedAt ?? last.openedAt;
  if (Date.parse(now) - Date.parse(settledAt) < ROUND_COOL_OFF_MS) return null;

  /*
   * Barren is "finished and found nothing", never "did not finish". An
   * ABANDONED round's research stopped — failed, cancelled, or parked at a
   * decision — so its zero is an absence of evidence rather than evidence of
   * absence. Production Cash Mode 1, 2026-10-18: nine of ten buckets had
   * stopped for ever on rounds whose sessions could not read the web at all,
   * which is a fact about a surface rather than about the market. Such a bucket
   * is asked again after the cool-off, which is what bounds it.
   */
  const recent = ordered.slice(-BARREN_ROUNDS);
  if (
    recent.length >= BARREN_ROUNDS &&
    recent.every((one) => one.state === 'HARVESTED' && one.found === 0)
  ) {
    return null;
  }

  return last.round + 1;
}

/**
 * The question this round actually asks.
 *
 * The sprint's objective was recorded in the event and left out of the
 * candidate, so the thing a worker read was the bucket's generic template and
 * the thing that said what the sprint was *for* was in a row nobody downstream
 * opened. The objective is context rather than an instruction — it says which
 * openings are worth reporting, and it cannot widen the envelope, the evidence
 * gate or the source classes, all of which are the compiler's.
 *
 * A later round says what the earlier ones already covered, so the worker is
 * looking for what is new rather than re-reporting what Brain already holds.
 */
export function questionFor(
  bucket: SearchBucket,
  objective: string,
  round: number,
  history: readonly CashDiscoveryRound[],
  held: HeldExclusions = { lines: [], omitted: 0 },
  frame: ExecutionFrame | null = null,
  exclusions: readonly ExclusionClass[] = [],
): string {
  const parts = [bucket.question, `This is for a short cash sprint whose goal is: ${objective}`, MARKET_PREFERENCE_SENTENCE];
  // The standing operating rule is in every question: inside the frame when there is one, on its own otherwise.
  parts.push(frame ? executionFrameSentence(frame) : OPERATING_MODEL_SENTENCE);
  // What every live goal's owner excluded is said in the question, so a worker never
  // spends a pass on it (production 2026-11-02: 128 openings filed and then left out
  // at plan time). A constructed round already carries it in its own text.
  const leaveOut = exclusionSentence(exclusions).trim();
  if (leaveOut && !bucket.question.includes(leaveOut)) parts.push(leaveOut);
  if (round > 1) {
    const found = history.reduce((total, one) => total + one.found, 0);
    parts.push(
      `Brain has asked this ${round - 1} time${round === 2 ? '' : 's'} before and filed ${found} ` +
        'opening' + (found === 1 ? '' : 's') + '. Report what has been published since, and say ' +
        'so plainly where nothing has.',
    );
  }
  if (held.lines.length > 0) {
    parts.push(
      'Brain already holds the openings listed below, so do not report them again as new ' +
        'openings. A different request published at the same address, or a materially new ' +
        'revision of one, is still new.' +
        held.lines.map((line) => `\n- already listed: ${line}`).join('') +
        (held.omitted > 0
          ? `\n- ${held.omitted} further held opening(s) are not listed here.`
          : ''),
    );
  }
  return parts.join(' ');
}

/**
 * What this operation can actually act on, read from rows when the round opens.
 *
 * Production, 2026-10-19: 312 openings, 248 of them evidence nobody could say
 * how we would be paid from, and the rest mostly closed solicitations, grants,
 * employment postings and resale needing capital the ledger does not hold.
 * Every bucket asked *where money is published* and none said what this
 * operation can do, so workers answered the question as asked. Telling them
 * the frame — what it delivers (the deliverable kinds Brain proved in this
 * process), how much of its own money it can commit (the ledger's deployable
 * figure), and that it is paid online — aims the search at openings that can
 * become collected cash, and asking for the payer and the route on each one is
 * asking for exactly the field (`captureMechanism`) that stalled 248 of them.
 *
 * It narrows what is worth reporting and widens nothing: the envelope, the
 * gate and the source classes are the compiler's. Its words are kept clear of
 * `CASH_FORBIDDEN_ACTIONS`, and a test holds them to it.
 */
export interface ExecutionFrame {
  /** Deliverable kinds proved in this process, as a person reads them. */
  delivers: string[];
  deployableCents: number;
  currency: string;
}

export function executionFrameSentence(frame: ExecutionFrame): string {
  const delivers = frame.delivers.length
    ? `research reports and these kinds of work: ${frame.delivers.join(', ')}`
    : 'research reports';
  const capital =
    frame.deployableCents > 0
      ? `it can commit about ${frame.currency} ${(frame.deployableCents / 100).toFixed(0)} of its own capital, so prefer openings needing less than that up front`
      : 'it holds no capital of its own to commit, so say for each opening how much money it needs up front and whether it is paid before any cost falls due';
  return (
    'Look across the whole economy, not only at work this operation can already do: business and ' +
    'consumer markets, goods and services, brokerage, matchmaking, subcontracting, logistics, ' +
    'sourcing, resale, arbitrage and running operations for others are all in scope, and these ' +
    'are examples rather than a limit. For context, today this operation runs online with AI ' +
    `workers and delivers ${delivers}; it holds no professional licence, certification, bonding, ` +
    'government vendor registration or local physical presence, and takes no employment or ' +
    `hourly positions; ${capital}; and it is paid online, through a checkout or invoice route a ` +
    'buyer already uses. That describes where it starts, not what is worth reporting. For each ' +
    'opening name who would pay this operation, roughly how much, how the money would reach it, ' +
    'the earliest it could arrive, and whether it could act on it now. An opening it could not ' +
    'act on today is still worth reporting when the money is real: name the one licence, ' +
    'registration, capability, partner or amount of capital it would need rather than leaving it ' +
    'out. Leave out job postings, hourly positions and anything already closed. Leave out individual ' +
    'project listings on freelance marketplaces: this operation does not take freelance work. ' +
    'A company publishing its ' +
    'own prices or fees is evidence of what that company charges, not of anybody paying this ' +
    'operation, so on its own it is not an opening. A kind of business that publicly and ' +
    'repeatedly pays for something this operation delivers, with a published place to find those ' +
    'businesses and their email addresses, is an opening, and the prices others charge them are ' +
    'its price evidence. ' +
    // The standing operating rule (domain/operatingModel.ts), in every question Brain asks.
    OPERATING_MODEL_SENTENCE
  );
}

export async function executionFrame(projectId: string, currency: string): Promise<ExecutionFrame | null> {
  try {
    const [caps, position] = await Promise.all([proveCapabilities(), cashPosition({ projectId, currency })]);
    const delivers = DELIVERABLE_KINDS.filter((kind) => caps[kind]?.available).map((kind) => DELIVERABLE_LABEL[kind]);
    return { delivers, deployableCents: Math.max(0, position.deployableCents), currency };
  } catch {
    // A frame that cannot be read is left out, never guessed: the question still stands without it.
    return null;
  }
}

/** The held openings a bucket question names, bounded, and how many it left out. */
export interface HeldExclusions {
  lines: string[];
  omitted: number;
}

/** At most this many held openings are named in one question. */
export const MAX_HELD_EXCLUSIONS = 25;

/**
 * The openings this project already holds, as exclusions for the next round of
 * a bucket (RES-5).
 *
 * A later round said how many openings earlier ones filed and never which, so a
 * worker re-reported the same RFQ dozens of times. This names them — the
 * source key (`openingSourceKey`, the identity the duplicate check uses) and,
 * where it is safe, a short title.
 *
 * Bounded, and the bound says so rather than truncating silently: the openings
 * this bucket's own rounds filed come first, then other live openings of the
 * same mechanism, newest first; anything past `MAX_HELD_EXCLUSIONS` is counted
 * in the question as not listed.
 *
 * The question is compiled verbatim into the fragment, so two things a line may
 * not carry are refused per line rather than trusted: **a jurisdiction** — the
 * compiler reads states out of the question's prose, and a held title naming
 * Missouri would turn a national bucket into a Missouri one (§25's Westbrook
 * defect) — and **a phrase an approval envelope would read as Brain's own
 * action**, which would get the whole round refused. A line whose title trips
 * either falls back to its key alone; a key that trips either is counted, not
 * named.
 */
export async function heldExclusions(input: {
  projectId: string;
  bucket: SearchBucket;
  history: readonly CashDiscoveryRound[];
}): Promise<HeldExclusions> {
  const mine = new Set(input.history.map((one) => one.id));
  const held = (await openingsWithSourceUrl(input.projectId))
    .filter(({ opportunity }) => !opportunity.duplicateOfId && opportunity.state !== 'DECLINED')
    .filter(
      ({ opportunity }) =>
        (opportunity.discoveryRoundId !== null && mine.has(opportunity.discoveryRoundId)) ||
        opportunity.mechanism === input.bucket.mechanism,
    )
    .sort((a, b) => {
      const ownA = a.opportunity.discoveryRoundId && mine.has(a.opportunity.discoveryRoundId) ? 0 : 1;
      const ownB = b.opportunity.discoveryRoundId && mine.has(b.opportunity.discoveryRoundId) ? 0 : 1;
      if (ownA !== ownB) return ownA - ownB;
      return a.opportunity.createdAt < b.opportunity.createdAt ? 1 : -1;
    });

  const lines: string[] = [];
  const seen = new Set<string>();
  let omitted = 0;
  for (const { opportunity, sourceUrl } of held) {
    const key = openingSourceKey(sourceUrl);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (lines.length >= MAX_HELD_EXCLUSIONS) {
      omitted += 1;
      continue;
    }
    // Punctuation that ends a clause or joins two questions is removed from the
    // title: the fragment planner splits a question on ", and", and the action
    // screen reads clause by clause.
    const title = clamp(opportunity.title.replace(/[.,;:!?\u2014\u2013\n"]+/g, ' '), 80);
    const withTitle = `"${title}" at ${key}`;
    if (safeExclusion(withTitle)) lines.push(withTitle);
    else if (safeExclusion(key)) lines.push(key);
    else omitted += 1;
  }
  return { lines, omitted };
}

/**
 * Untrusted words are screened with their quotation marks removed. The screen
 * exempts a quoted span when the words before it attribute it to a source
 * (`actorScope.ts`), which is right for the opening's own buying signal Brain
 * quotes, but text from a record or a post is not Brain's attributed quotation:
 * it can carry its own lead-in (*the listing says: "purchase the list"*) and
 * would launder an instruction through the exemption. Without the marks the
 * quoted words are read exactly as the unquoted ones are.
 */
function unquoted(text: string): string {
  return text.replace(/["“”]/g, ' ');
}

/** Neither a jurisdiction the compiler would read nor an action an envelope would refuse. */
export function safeExclusion(text: string): boolean {
  if (statesNamedIn(text).length > 0) return false;
  if (/\b(?:and also|as well as|in addition to)\b/i.test(text)) return false;
  const line = `already listed: ${unquoted(text)}`;
  return Object.values(APPROVAL_ENVELOPES).every(
    (envelope) => !describesOwnAction(line, envelope.forbiddenActions),
  );
}

/**
 * Which bucket each live candidate is asking, from the rounds table.
 *
 * Read by key rather than scanned out of the last 500 events, which is what
 * made a busy sprint stop harvesting its own research entirely: with the
 * opening events out of the window this map came back empty and `harvest`
 * returned nothing at all.
 */
/** The currency a standing opening is recorded in: a sprint's default, since no sprint chose one. */
export const STANDING_OPENING_CURRENCY = 'USD';

/**
 * Who a standing opening is filed under: the live
 * standing research grant (the authority the industry kernel searches under),
 * its owner as attribution, and no sprint. Null when no such grant is live.
 */
async function standingFiling(projectId: string): Promise<{ cashModeId: null; ownerUserId: string; currency: string; grantId: string } | null> {
  const grant = projectId === SYSTEM_COMMERCIAL_PROJECT_ID
    ? await getActiveSystemCommercialDiscoveryGrant(projectId)
    : (await import('../industry/kernel.ts')).standingWorldGrant(await listGoals(projectId), new Date().toISOString());
  return grant ? { cashModeId: null, ownerUserId: grant.ownerUserId, currency: STANDING_OPENING_CURRENCY, grantId: grant.id } : null;
}

async function liveRounds(
  projectId: string,
): Promise<Map<string, { round: CashDiscoveryRound; bucket: SearchBucket }>> {
  const out = new Map<string, { round: CashDiscoveryRound; bucket: SearchBucket }>();
  for (const [candidateId, round] of await openRoundsByCandidate(projectId)) {
    const bucket = bucketForRound(round);
    if (bucket) out.set(candidateId, { round, bucket });
  }
  return out;
}

/** The bucket a round asked, from its id: a listed bucket, or a goal's own. */
function bucketForRound(round: CashDiscoveryRound): SearchBucket | undefined {
  // Trigger buckets always resolve, so a round opened while triggers were on is
  // still harvested after they are switched off.
  const listed = [...SEARCH_BUCKETS, ...TRIGGER_BUCKETS, FEED_SHORTLIST_BUCKET].find((bucket) => bucket.id === round.bucketId);
  return listed ?? (round.bucketId.startsWith(GOAL_BUCKET_PREFIX) ? goalBucket(round.bucketId.slice(GOAL_BUCKET_PREFIX.length), 'a goal') : undefined);
}

export interface Harvested {
  opportunity: CashOpportunity;
  claimId: string;
  /** The mission that produced it, where one did. Null for a packet an
   *  administrator started, which has no mission and is no less authorized. */
  missionId: string | null;
}

/**
 * Turn what discovery found into pieces of the portfolio.
 *
 * ---------------------------------------------------------------------------
 * What it reads, and what it used to read
 * ---------------------------------------------------------------------------
 *
 * It reads **claims that say they are openings**, in this project, that cleared
 * the gate. Two things about that are corrections, and both were measured in
 * production rather than reasoned about.
 *
 * It used to decide "is this an opening" by comparing `evidence_lane` against
 * the literal `demand_signal`. Fragment planners name their own lanes, so the
 * two halves were never speaking one vocabulary: 82 claims carried seventeen
 * distinct lane ids and `demand_signal` appears zero times. Now a claim carries
 * a typed `opportunity_signal` from a closed set, validated on submission — see
 * `domain/opportunitySignals.ts` for why that is typed rather than matched.
 *
 * And it used to walk candidate → mission → orchestration, so a packet with no
 * mission row was invisible. Four production packets started by an
 * administrator hold 69 accepted claims that could never have been harvested,
 * however good they were. An authorized research orchestration in a cash
 * project *is* the provenance; a mission is one way of arriving at one.
 *
 * **Nothing about this promotes an old claim retroactively.** A claim with no
 * signal is not an opening, and every claim written before the column existed
 * has none. They stay exactly where they are, as archive evidence.
 *
 * ---------------------------------------------------------------------------
 * Not gated by the sprint's lifecycle
 * ---------------------------------------------------------------------------
 *
 * Deliberate, and unchanged. Filing what research already found is not new
 * discovery — the spending happened when it ran — and dropping results because
 * the sprint wound down would throw away work already paid for. Winding down
 * stops `openDiscovery`; it does not stop the answers arriving.
 */
export async function harvest(input: {
  projectId: string;
  limit?: number;
  now?: Date;
}): Promise<Harvested[]> {
  const dedicatedSystemProject = input.projectId === SYSTEM_COMMERCIAL_PROJECT_ID;
  const mode = await getCashMode(input.projectId);
  if (dedicatedSystemProject && mode) return [];
  const sprintFiling = mode && { cashModeId: mode.id, ownerUserId: mode.ownerUserId, currency: mode.currency };
  let standingAttribution: ReturnType<typeof standingFiling> | undefined;
  const standing = () => (standingAttribution ??= standingFiling(input.projectId));
  if (!sprintFiling && !(await standing())) return [];

  const limit = Math.max(1, input.limit ?? 20);
  const now = input.now ?? new Date();
  // The goal plan owns the freshness bar; read lazily, because the plan imports this module.
  const { RECOMMENDATION_POLICY } = await import('../goals/plan.ts');
  const freshDays = RECOMMENDATION_POLICY.demandFreshDays;

  /*
   * Which round each orchestration belongs to, where one does.
   *
   * A mission links a round's candidate to the orchestration it launched, and
   * that is how a bucket's own bookkeeping (`found`, and therefore whether the
   * bucket is worth asking again) stays correct. An orchestration with no
   * mission simply has no round, which is honest rather than a gap: nobody
   * asked a bucket for it.
   */
  const live = await liveRounds(input.projectId);
  /*
   * And which *subject* each live kernel scan is about.
   *
   * A scan round is the same ten mechanism questions with a scope at last, so
   * its openings belong to the subject it asked about. Read from the round
   * rather than derived from the opening's title, which would be a guess
   * wearing a foreign key — §25's defect, at the column that decides which
   * industry Brain believes something is in.
   */
  const kernelByCandidate = await openIndustryRoundsByCandidate(input.projectId);
  /*
   * Read by the rounds' own candidate ids, never through `listMissions` — that
   * is the hundred most recently updated missions of the project, and a round
   * whose mission had fallen out of it was neither harvested against nor ever
   * closed (RES-2).
   */
  const roundMissions = await missionsForRounds([
    ...live.keys(),
    ...kernelByCandidate.keys(),
  ]);
  const roundByOrchestration = new Map<
    string,
    { round: CashDiscoveryRound; bucket: SearchBucket }
  >();
  const scanByOrchestration = new Map<string, IndustryRound | null>();
  for (const [candidateId, entry] of live) {
    for (const orchestrationId of roundMissions.get(candidateId)?.orchestrationIds ?? []) {
      roundByOrchestration.set(orchestrationId, entry);
    }
  }
  for (const [candidateId, kernel] of kernelByCandidate) {
    if (kernel.purpose !== 'SCAN') continue;
    for (const orchestrationId of roundMissions.get(candidateId)?.orchestrationIds ?? []) {
      scanByOrchestration.set(orchestrationId, kernel);
    }
  }
  /** The mission behind an orchestration, for ownership and event provenance. */
  const missionByOrchestration = new Map<string, ReturnType<typeof getMissionByOrchestration>>();
  const missionFor = (orchestrationId: string) => {
    const known = missionByOrchestration.get(orchestrationId);
    if (known) return known;
    const mission = getMissionByOrchestration(orchestrationId);
    missionByOrchestration.set(orchestrationId, mission);
    return mission;
  };

  const scanFor = async (orchestrationId: string) => {
    if (!scanByOrchestration.has(orchestrationId)) {
      const mission = await missionFor(orchestrationId);
      const round = mission?.candidateId ? await industryRoundForCandidate(mission.candidateId) : null;
      scanByOrchestration.set(orchestrationId, round?.purpose === 'SCAN' && round.projectId === input.projectId ? round : null);
    }
    return scanByOrchestration.get(orchestrationId);
  };

  /*
   * The round behind a claim whose round has already closed (§83).
   *
   * A round closes ABANDONED the moment its mission parks at a decision, so the
   * bucket can be asked again; the routine-decision pass then files the parked
   * report short and the mission ends DONE. Its claims are still harvested, but
   * production filed every one of them unattributed: 24 of a goal's rounds read
   * "ABANDONED found 0" over DONE missions, so a constructed arrangement that
   * did find an opening could never be shown to have. The round is read by the
   * mission's own candidate, for attribution only: it is never reopened, and
   * the opening is counted on it below.
   */
  const settledByOrchestration = new Map<string, { round: CashDiscoveryRound; bucket: SearchBucket } | null>();
  const settledRoundFor = async (orchestrationId: string) => {
    if (!settledByOrchestration.has(orchestrationId)) {
      const mission = await missionFor(orchestrationId);
      const round = mission?.candidateId ? await roundForCandidate(mission.candidateId) : null;
      const bucket = round && round.projectId === input.projectId && round.state !== 'OPEN' ? bucketForRound(round) : undefined;
      settledByOrchestration.set(orchestrationId, round && bucket ? { round, bucket } : null);
    }
    return settledByOrchestration.get(orchestrationId) ?? null;
  };

  const signalled = await signalledClaims({
    projectId: input.projectId,
    limit: limit * 4,
    // Market totals stay as archive context. Filter them while paging so
    // they cannot take the window ahead of claims about actual transactions.
    eligible: (claim) => !!claim.opportunitySignal && !!claim.sourceUrl && !isMarketLevelFigure(claim.claim) &&
      (!dedicatedSystemProject || claim.sourced),
    staleBefore: new Date(now.getTime() - freshDays * 86_400_000).toISOString(),
  });

  const out: Harvested[] = [];
  /** What Brain has proved it produces here (`executionFrame`), read once per filing currency. */
  const deliverablesByCurrency = new Map<string, readonly string[]>();

  for (const entry of signalled) {
    if (out.length >= limit) break;
    const { claim } = entry;
    const signal = claim.opportunitySignal;
    if (!signal) continue;
    if (!claim.sourceUrl) continue;
    /*
     * A documented absence is a finding, and it is not an opening.
     *
     * `NEGATIVE_EXISTENCE` is how "nothing published says anyone is asking"
     * is established at all, and filing one as an opportunity would put
     * *nobody is asking* into the portfolio as a piece of work.
     */
    if (claim.claimType === 'NEGATIVE_EXISTENCE') continue;

    /*
     * An observation is "now" for a bounded time. A request, a price or a
     * listing with no published deadline expires `demandFreshDays` after its
     * source's date, and one already older than that is history, not an
     * opening: production modelled an April 2026 Coachella resale price on
     * 2026-11-14 because nothing gave it an end.
     */
    // A demand_pattern claim is, by its lane, a pattern across dated examples: it does not expire like one
    // request, whichever signal the worker named (2026-11-25: a dated consumer pattern was dropped as stale).
    const timing = observationExpiry({ signal: claim.evidenceLane === 'demand_pattern' ? 'RECURRING_OUTSOURCED_WORK' : signal, closesOn: claim.closesOn ?? null, sourceDate: claim.sourceDate, freshDays, now });
    if (timing.stale) continue;

    const context = roundByOrchestration.get(entry.orchestrationId) ?? (await settledRoundFor(entry.orchestrationId));

    /*
     * One opportunity per supported opening, decided by the database.
     *
     * The read stays because it makes the common case cheap and gives the
     * loop something to skip; the unique index on `(project, source_claim_id)`
     * is what actually decides, so two ticks racing produce one piece of work
     * rather than two.
     */
    if (await opportunityForClaim(input.projectId, claim.id)) continue;

    // A standing SCAN still belongs to the grant when the project has a
    // sprint row. The producing round distinguishes it from past sprint work.
    const scan = context ? null : await scanFor(entry.orchestrationId);
    if (dedicatedSystemProject) {
      // A claim in this project does not by itself identify the system as its
      // producer. Its own standing scan and mission must name the audited grant.
      const systemFiling = await standing();
      const mission = await missionFor(entry.orchestrationId);
      if (!systemFiling || scan?.cashModeId !== null || !scan.nodeId ||
          mission?.projectId !== input.projectId || mission.goalId !== systemFiling.grantId) continue;
    }
    const filing = scan?.cashModeId === null ? await standing() : sprintFiling ?? (await standing());
    if (!filing) continue;

    // A second claim about an opening already in the portfolio is filed as a
    // linked record of it, so the evidence keeps its row and nothing dives the
    // same request twice. See `duplicates.ts`.
    const twin = await existingOpeningFor({
      projectId: input.projectId,
      sourceUrl: claim.sourceUrl,
      signal,
      evidence: {
        claim: claim.claim,
        title: claim.sourceTitle,
        excerpt: claim.evidenceExcerpt,
        locator: claim.evidenceLocator,
      },
    });

    const created = await createOpportunity({
      duplicateOfId: twin ? twin.id : null,
      projectId: input.projectId,
      cashModeId: filing.cashModeId,
      ownerUserId: filing.ownerUserId,
      // Named from what it is — its kind, its buyers, its publisher — and never
      // from the source's sentence, which is kept whole as the buying signal.
      title: openingTitle({
        signal,
        // The route the worker named is what this opening is; the fragment's population is only its scope.
        population: claim.route ?? claim.population,
        deliverable: context?.bucket.deliverable ? DELIVERABLE_LABEL[context.bucket.deliverable] : null,
        publisher: claim.sourcePublisher,
        sourceUrl: claim.sourceUrl,
      }),
      // From the claim's own signal rather than from the bucket that asked.
      // One broad question turns up openings of several kinds, and filing all
      // of them under the bucket's heading is wrong for most of them.
      mechanism: mechanismForSignal(signal),
      // The signal itself as well as the mechanism it maps to. The mapping is
      // lossy on purpose and the tier turns on the signal — see `tier.ts`.
      opportunitySignal: signal,
      currency: filing.currency,
      // A play round asked about one deliverable, so what it found needs that
      // deliverable produced — named here, never guessed from the claim's words.
      requiredCapabilities: context?.bucket.deliverable
        ? [deliverableCapabilityId(context.bucket.deliverable)]
        : [],
      // The deadline the source publishes, as the worker declared it; else, for
      // an observation of a moment, the end of its freshness window. Null only
      // for a pattern or an undated source, which `closedBy` reads as never
      // closed, not open.
      expiresAt: timing.expiresAt,
      source: claim.sourcePublisher ?? claim.sourceTitle ?? claim.sourceUrl,
      discoveredByCandidateId: context ? context.round.candidateId : null,
      // The subject whose scan found it, where a kernel scan did. Null where
      // the question was not about one — an un-scoped bucket, or a packet an
      // administrator started — which is honest rather than a gap.
      industryNodeId: scan?.nodeId ?? null,
      sourceClaimId: claim.id,
      // The rest of the chain, written here and never inferred later: which
      // packet established this, under which fragment's question, in which
      // round of which bucket.
      orchestrationId: entry.orchestrationId,
      fragmentId: entry.fragmentId,
      discoveryRoundId: context ? context.round.id : null,
      nextAction:
        'Establish who can approve payment and how to reach them. The source says somebody ' +
        'asked; it does not say who pays.',
    });
    if (!created) continue;
    if (context && context.round.state !== 'OPEN') {
      await countSettledRoundOpening(context.round.id);
      // A settled constructed round that still found an opening confirms its arrangement (K-4).
      await noteConstructedRoundOutcome({ projectId: input.projectId, round: context.round, to: 'HARVESTED', found: 1 }).catch(() => null);
    }

    /*
     * The signal, and only the signal.
     *
     * A published request is evidence that somebody asked for something. It
     * is not a payer, a price, an acceptance condition or a delivery path,
     * and writing any of those from it would be the favourable assumption the
     * card exists to refuse. They stay unknown, which is what makes them
     * appear as tasks — and as the questions the bounded validation assignment
     * then goes and answers.
     */
    const withSignal = await updateOpportunity(created.id, {
      buying_signal: clamp(claim.claim, 1_000),
      // When the source says it was seen — never when Brain read it, which
      // made an undated years-old page look like this week's demand.
      signal_observed_at: timing.observedAt,
    });

    /*
     * The rest of the route, from the same answer (trace break points 1–3,
     * 2026-11-25). The claims the same fragment established beside this one —
     * who pays, the price, how buyers are reached, who does the work, what it
     * costs, how many buyers there are, when the money settles — are written
     * onto this opening's card as evidence, by lane, instead of being left for
     * ten separate missions to establish again. A twin is a linked record of an
     * opening that already has its own card, so it is not joined.
     */
    let delivers = deliverablesByCurrency.get(filing.currency);
    if (!delivers) {
      delivers = (await executionFrame(input.projectId, filing.currency).catch(() => null))?.delivers ?? [];
      deliverablesByCurrency.set(filing.currency, delivers);
    }
    const joined = twin ? { written: [] } : await joinRouteEvidence({ opportunity: withSignal ?? created, claim, orchestrationId: entry.orchestrationId, fragmentId: entry.fragmentId, delivers }).catch((error) => {
      console.warn(`route evidence join failed for ${created.id}: ${String((error as Error)?.message ?? error)}`);
      return { written: [] };
    });

    const missionId = (await missionFor(entry.orchestrationId))?.id ?? null;
    await recordCashEvent({
      projectId: input.projectId,
      opportunityId: created.id,
      kind: HARVESTED,
      actorRef: 'BRAIN',
      summary: context
        ? `An opening was harvested from a claim in "${context.bucket.title}".`
        : 'An opening was harvested from an authorized research packet.',
      detail: {
        signal,
        bucketId: context ? context.bucket.id : null,
        claimId: claim.id,
        orchestrationId: entry.orchestrationId,
        fragmentId: entry.fragmentId,
        missionId,
        sourceUrl: claim.sourceUrl,
        routeFields: joined.written.map((one) => one.field),
      },
    });

    /*
     * Per-position evidence, as a row (RES-15-4, S-0150). An opening found by an
     * intermediation entry bucket or a goal's constructed arrangement owes it: which
     * positions it is examined from, what each S-0150 field already rests on, and —
     * where the claim shows only an asking price or a market size — buyer access and
     * conversion named as separate open investigations. Read from the rows just
     * written; nothing is estimated.
     */
    if (owesPositionEvidence(context?.bucket.id)) {
      await recordPositionEvidence({
        projectId: input.projectId,
        opportunity: withSignal ?? created,
        bucketId: context!.bucket.id,
        claim: { id: claim.id, claim: claim.claim, signal },
      });
    }

    out.push({ opportunity: withSignal ?? created, claimId: claim.id, missionId });
  }

  /*
   * A round is settled by its own bookkeeping, not by the loop ending.
   *
   * `found` decides whether the bucket is worth asking again, so a round whose
   * mission has finished has to record what it found — **including nothing**.
   * That is why this is outside the "did anything promote" path: a bucket that
   * documented an absence has answered its question, and leaving it OPEN would
   * stop it ever being asked again while looking like it was still running.
   *
   * Guarded on OPEN by `closeRound`, so two ticks reading one finished mission
   * settle it once. A round whose mission is still running is left alone,
   * because its claims have not all arrived.
   */
  if (out.length < limit) {
    await closeEndedRounds({ projectId: input.projectId, live, roundMissions });
  }
  return out;
}

/**
 * Close every live round whose research has ended, so its bucket can be asked
 * again — and record what it found.
 *
 * DONE is `HARVESTED`. FAILED or CANCELLED is `ABANDONED`, and so is a mission
 * parked at a decision (`NEEDS_HUMAN`): that last one is this module's own
 * earlier correction and is kept — production Cash Mode 1 had all ten buckets
 * at round 1, every one parked, and broad discovery had stopped while every row
 * read as waiting. Closing the round ends nothing: the parked mission is left
 * exactly where it is, waiting for its person, and the bucket may be asked
 * again after its cool-off.
 *
 * An idea that never became a mission is left OPEN — answered by its own
 * resumption — except one whose idea is `REJECTED`, which is a positive
 * terminal row rather than an absence, and nothing will ever launch. The cause
 * says what rejected it (`abandonedRoundCause`): the archive, a person, or a
 * sweep that retired it unlaunched.
 *
 * The missions are read by the rounds' own candidate ids (RES-2). `found` is
 * counted from the openings that name this round, for both outcomes, because a
 * round's claims are harvested on the passes they are gated — routinely earlier
 * ones — and a tally of this pass would record a productive round as barren.
 * Guarded on OPEN by `closeRound`, so a second tick or a restart reading the
 * same ended mission closes nothing and writes no second event.
 */
async function closeEndedRounds(input: {
  projectId: string;
  live: Map<string, { round: CashDiscoveryRound; bucket: SearchBucket }>;
  roundMissions: Map<string, RoundMissions>;
}): Promise<string[]> {
  const closed: string[] = [];
  let opportunities: CashOpportunity[] | null = null;
  for (const [candidateId, entry] of input.live) {
    const missions = input.roundMissions.get(candidateId);
    const mission = missions?.latest ?? null;
    let to: 'HARVESTED' | 'ABANDONED' | null =
      missions?.outcome ?? (mission?.state === 'NEEDS_HUMAN' ? 'ABANDONED' : null);
    /*
     * A mission whose bin is parked as a legal call (`BLOCKED_LEGAL`) is never
     * handed to a worker, so its research never runs and its round would hold
     * the goal's slot for ever (production 2026-11-18: cdr_fbb0fd60 OPEN six
     * days on orc_f96ea5ca, bin_6c97106a). Closed exactly like a mission parked
     * for a person: the mission, its bin and its items are left where they are.
     */
    const legal = !to && mission ? await parkedAsLegal(mission.binId) : false;
    if (legal) to = 'ABANDONED';
    const expired = !to && !mission && (await expireUnlaunchedGoalRound(entry.round, candidateId));
    if (expired) to = 'ABANDONED';
    if (!to) continue;
    opportunities ??= await listOpportunities({ projectId: input.projectId });
    const found = opportunities.filter((one) => one.discoveryRoundId === entry.round.id).length;
    if (!(await closeRound({ id: entry.round.id, to, found }))) continue;
    closed.push(entry.round.id);
    // A constructed arrangement's round writes its outcome to the arrangement itself (K-4).
    await noteConstructedRoundOutcome({ projectId: input.projectId, round: entry.round, to, found }).catch((error: unknown) =>
      console.warn(`arrangement outcome for round ${entry.round.id} not recorded: ${String((error as Error)?.message ?? error)}`),
    );
    if (to === 'HARVESTED') continue;
    const rejectedBy = legal || mission || expired ? undefined : await rejectedByOf(candidateId);
    const cause = legal ? PARKED_LEGAL_CAUSE : abandonedRoundCause({ mission, expired, rejectedBy });
    const failureClass = abandonedFailureClass(cause);
    const why = legal
      ? 'its research is parked as a legal call no worker may be handed'
      : mission
      ? `its research is ${mission.state.toLowerCase()}` +
        (mission.terminalReason || mission.waitingOn ? `: ${mission.waitingOn ?? mission.terminalReason}` : ', with no reason recorded')
      : expired
        ? `its idea never launched in ${UNLAUNCHED_GOAL_ROUND_MS / 3_600_000} hours, so it was retired to free the goal's slot`
        : cause === 'ARCHIVE_ANSWERED'
          ? 'the archive already answered it, so nothing launched'
          : cause === 'IDEA_REJECTED_BY_PERSON'
            ? 'a person rejected its idea before it launched'
            : 'its idea was retired before it launched, without the archive answering it';
    await recordCashEvent({
      projectId: input.projectId,
      kind: 'CASH_DISCOVERY_ROUND_STOPPED',
      actorRef: 'BRAIN',
      summary:
        `Discovery round ${entry.round.round} of "${entry.bucket.title}" stopped without ` +
        `finishing (${why}), having filed ${found} ` +
        'opening(s). The bucket will be asked again after its cool-off.',
      detail: {
        roundId: entry.round.id,
        bucketId: entry.bucket.id,
        missionId: mission?.id ?? null,
        missionState: mission?.state ?? null,
        missionAttempt: mission?.attempt ?? null,
        orchestrationId: mission?.orchestrationId ?? null,
        binId: mission?.binId ?? null,
        terminalReason: mission?.terminalReason ?? null,
        waitingOn: mission?.waitingOn ?? null,
        cause,
        failureClass,
        found,
      },
    });
  }
  return closed;
}

/**
 * The single failure point an ABANDONED round's own rows support, so a
 * diagnosis of abandoned rounds is a query over `CASH_DISCOVERY_ROUND_STOPPED`
 * rather than a guess (OPERATOR:MISSING_CAPABILITY:3009514ee01322e4).
 *
 * Each of the paths that close a round ABANDONED gets its own cause. The
 * mission's `terminalReason` is carried verbatim, because that is where a
 * timeout, a refused submission or a parser error is written; a mission that
 * ended without one says `UNSTATED`. It never says nothing.
 */
export function abandonedRoundCause(input: {
  mission: Pick<RussellMission, 'state' | 'terminalReason' | 'waitingOn'> | null;
  expired: boolean;
  /**
   * What decided a REJECTED idea (`rejectedByOf`): `ARCHIVE` when the archive's judgment rejected it, the person
   * marker when a person overrode it, otherwise the judgment it held when a later sweep retired it unlaunched — the
   * sweeps change only its state, so its `decidedBy` names who *judged* it, never who retired it. Only `ARCHIVE` is
   * an archive answer: production 2026-12-04 had 165 of 165 "archive answered" rounds whose idea the compiler had
   * QUEUED ("useful strengthening work with nothing blocking it") and a later sweep retired, so the diagnosis named
   * a settlement that never happened. Absent keeps the old reading for a caller that has no idea row.
   */
  rejectedBy?: string | null;
}): string {
  const { mission } = input;
  if (mission) {
    // A blank reason states nothing, so it is UNSTATED rather than an empty cause,
    // and a long one is bounded so the event stays one readable line.
    const stated = (text: string | null): string | null => (text && text.trim() ? clamp(text, 240) : null);
    const reason =
      mission.state === 'NEEDS_HUMAN'
        ? (stated(mission.waitingOn) ?? stated(mission.terminalReason))
        : stated(mission.terminalReason);
    return `MISSION_${mission.state}:${reason ?? 'UNSTATED'}`;
  }
  if (input.expired) return `ROUND_CAP_UNLAUNCHED_${UNLAUNCHED_GOAL_ROUND_MS / 3_600_000}H`;
  if (input.rejectedBy === undefined || input.rejectedBy === 'ARCHIVE') return 'ARCHIVE_ANSWERED';
  if (input.rejectedBy === PERSON_REJECTED) return 'IDEA_REJECTED_BY_PERSON';
  return `IDEA_RETIRED_UNLAUNCHED:JUDGED_BY_${input.rejectedBy ?? 'UNSTATED'}`;
}

/** The `rejectedBy` a person's own override of an idea reads as. */
const PERSON_REJECTED = 'PERSON';

/**
 * What decided a rejected idea (`abandonedRoundCause`'s `rejectedBy`). A person, only when their override wrote the
 * REJECTED state itself — the last change to the row (`overrideJudgment` stamps `override_at` and `updated_at` a
 * moment apart; a later sweep's `transitionCandidate` moves `updated_at` on), so a person who re-queued an idea a
 * sweep later retired is not credited with rejecting it. Otherwise the stored judgment's `decidedBy`, or null.
 * Undefined when the idea's row is gone: nothing then says what rejected it, and the caller keeps what it had.
 */
export function rejectedByOfIdea(idea: CandidateRejectionInputs | null | undefined): string | null | undefined {
  if (!idea) return undefined;
  const overrideWroteIt =
    !!idea.overrideUserId && !!idea.overrideAt && idea.state === 'REJECTED' && Date.parse(idea.updatedAt) - Date.parse(idea.overrideAt) <= 1_000;
  if (overrideWroteIt) return PERSON_REJECTED;
  const by = (idea.judgment as { decidedBy?: unknown } | undefined)?.decidedBy;
  return typeof by === 'string' && by ? by : null;
}

async function rejectedByOf(candidateId: string): Promise<string | null | undefined> {
  return rejectedByOfIdea(await getCandidate(candidateId));
}

/** The cause a round closed because its mission's bin is parked as a legal call records. */
export const PARKED_LEGAL_CAUSE = 'BIN_PARKED_LEGAL';

/** Whether a mission's bin is parked as a legal call, which no lane ever admits. */
async function parkedAsLegal(binId: string | null): Promise<boolean> {
  if (!binId) return false;
  const { getBin } = await import('../../repos/bins.ts');
  return (await getBin(binId))?.purpose === 'BLOCKED_LEGAL';
}

/**
 * The fixed failure classes an ABANDONED round is sorted into (dfx_2b21d109a13d).
 *
 * The operator asked whether abandoned research rounds die of an API error, a
 * timeout, a context overflow, a parser error, an unreachable source or the
 * round-cap logic. The classes are TRAIL's system-execution and output branches
 * (arXiv 2505.08638) and MAST's design/verification categories (arXiv
 * 2503.13657), plus the three endings that are Brain's own settlement rules
 * rather than research failures. The research report in
 * tests/fixtures/research/abandonedRoundsDiagnosis.json is held to this list.
 */
export const ABANDONED_FAILURE_CLASSES = [
  'TRAIL_API_ERROR',
  'TRAIL_TIMEOUT',
  'TRAIL_RESOURCE_EXHAUSTION',
  'TRAIL_CONFIGURATION',
  'TRAIL_FORMATTING',
  'TRAIL_CONTEXT_HANDLING',
  'MAST_SYSTEM_DESIGN',
  'MAST_TASK_VERIFICATION',
  'SOURCE_UNREACHABLE',
  'ROUND_SETTLEMENT',
  'ROUND_CAP_LOGIC',
  'UNATTRIBUTED',
] as const;
export type AbandonedFailureClass = (typeof ABANDONED_FAILURE_CLASSES)[number];

/**
 * The class one recorded cause belongs to. Pure, and read only from the cause
 * `abandonedRoundCause` wrote: a reason nobody stated is UNATTRIBUTED, never
 * a guessed class. Order matters — the most specific reading wins.
 */
export function abandonedFailureClass(cause: string): AbandonedFailureClass {
  if (cause === 'ARCHIVE_ANSWERED' || cause === 'IDEA_REJECTED_BY_PERSON' || cause === PARKED_LEGAL_CAUSE) return 'ROUND_SETTLEMENT';
  if (cause.startsWith('ROUND_CAP_UNLAUNCHED_') || cause.startsWith('IDEA_RETIRED_UNLAUNCHED:')) return 'ROUND_CAP_LOGIC';
  const split = cause.indexOf(':');
  const state = split < 0 ? cause : cause.slice(0, split);
  const reason = split < 0 ? '' : cause.slice(split + 1).toLowerCase();
  if (state === 'MISSION_NEEDS_HUMAN' || state === 'MISSION_CANCELLED') return 'ROUND_SETTLEMENT';
  if (!reason || reason === 'unstated') return 'UNATTRIBUTED';
  if (/context (window|length)|too many tokens|token limit|maximum context|prompt is too long/.test(reason)) return 'TRAIL_CONTEXT_HANDLING';
  if (/timed? ?out|timeout|deadline exceeded|lease expired/.test(reason)) return 'TRAIL_TIMEOUT';
  if (/\b429\b|rate.?limit|\b40[13]\b|unauthori[sz]ed|forbidden|\b5\d\d\b|service unavailable|api error/.test(reason)) return 'TRAIL_API_ERROR';
  if (/out of memory|memory|quota|exhaust|allowance|budget/.test(reason)) return 'TRAIL_RESOURCE_EXHAUSTION';
  if (/unreachable|dns|enotfound|econnrefused|fetch (failed|refused)|robots|paywall|could not (be )?(read|retriev)|404|not found/.test(reason)) return 'SOURCE_UNREACHABLE';
  if (/pars(e|ing)|json|schema|malformed|did not match the shape|invalid (output|submission)|format/.test(reason)) return 'TRAIL_FORMATTING';
  if (/evidence gate|gate|rejected|no fragment cleared|unsourced|verification|audit/.test(reason)) return 'MAST_TASK_VERIFICATION';
  if (/config|not configured|missing (key|credential|setting)|disabled/.test(reason)) return 'TRAIL_CONFIGURATION';
  return 'MAST_SYSTEM_DESIGN';
}

export interface AbandonedRoundDiagnosis {
  total: number;
  byClass: Record<AbandonedFailureClass, number>;
  rounds: {
    roundId: string;
    cause: string;
    failureClass: AbandonedFailureClass;
    /** EVENT: the stop event recorded the cause; RECONSTRUCTED: read back from the mission and idea rows. */
    source: 'EVENT' | 'RECONSTRUCTED';
  }[];
}

/**
 * Classify every ABANDONED round of a project from Brain's own rows.
 *
 * The cause a stop event recorded is used where there is one. A round closed
 * before causes were recorded is reconstructed from the same rows the
 * discovery pass decided on — its idea's latest mission (`terminalReason`,
 * `waitingOn`). A round with no mission ended at the archive, at a person's
 * rejection, at a sweep that retired its idea unlaunched or, for a goal round
 * only, at the unlaunched cap; all leave the idea REJECTED, so the cap is read
 * from the round's own times — a goal round that stayed open at least
 * UNLAUNCHED_GOAL_ROUND_MS before it closed — and the rest from what decided
 * the idea (`rejectedByOfIdea`), which also re-reads an event recorded as an
 * archive answer before causes read it. Nothing here writes; it is the query
 * the diagnosis of dfx_2b21d109a13d needed and could not run.
 */
export async function diagnoseAbandonedRounds(projectId: string): Promise<AbandonedRoundDiagnosis> {
  const abandoned = (await listRounds(projectId)).filter((one) => one.state === 'ABANDONED');
  const recorded = new Map<string, string>();
  for (const event of await cashEventsOfKindInProject(projectId, 'CASH_DISCOVERY_ROUND_STOPPED')) {
    const detail = (event.detail ?? {}) as Record<string, unknown>;
    if (typeof detail.roundId === 'string' && typeof detail.cause === 'string' && detail.cause) {
      recorded.set(detail.roundId, detail.cause);
    }
  }
  const missing = abandoned.filter((one) => !recorded.has(one.id));
  const missions = missing.length ? await missionsForRounds(missing.map((one) => one.candidateId)) : new Map<string, RoundMissions>();
  // A mission already determines an unrecorded round's cause. Read candidate
  // decision fields only when reconstructing a round that still needs them.
  const ideas = await candidateRejectionInputs(
    abandoned.filter((one) => {
      const cause = recorded.get(one.id);
      return cause === 'ARCHIVE_ANSWERED' || (!cause && !missions.get(one.candidateId)?.latest);
    }).map((one) => one.candidateId),
  );
  const byClass = Object.fromEntries(ABANDONED_FAILURE_CLASSES.map((one) => [one, 0])) as Record<AbandonedFailureClass, number>;
  const rounds: AbandonedRoundDiagnosis['rounds'] = [];
  for (const round of abandoned) {
    let cause = recorded.get(round.id);
    let source: 'EVENT' | 'RECONSTRUCTED' = 'EVENT';
    if (!cause) {
      source = 'RECONSTRUCTED';
      const mission = missions.get(round.candidateId)?.latest ?? null;
      const openFor = round.harvestedAt ? Date.parse(round.harvestedAt) - Date.parse(round.openedAt) : 0;
      const expired = !mission && round.bucketId.startsWith(GOAL_BUCKET_PREFIX) && openFor >= UNLAUNCHED_GOAL_ROUND_MS;
      cause = abandonedRoundCause({ mission, expired, rejectedBy: mission || expired ? undefined : rejectedByOfIdea(ideas.get(round.candidateId)) });
    } else if (cause === 'ARCHIVE_ANSWERED') {
      // Recorded before the cause read who rejected the idea: every one of them said ARCHIVE_ANSWERED (production
      // 2026-12-04: 165 of 165 were retired-unlaunched ideas), so the diagnosis reads the idea again. An idea whose
      // row is gone keeps the recorded cause: nothing then says otherwise.
      const reread = abandonedRoundCause({ mission: null, expired: false, rejectedBy: rejectedByOfIdea(ideas.get(round.candidateId)) });
      if (reread !== cause) {
        cause = reread;
        source = 'RECONSTRUCTED';
      }
    }
    const failureClass = abandonedFailureClass(cause);
    byClass[failureClass] += 1;
    rounds.push({ roundId: round.id, cause, failureClass, source });
  }
  return { total: abandoned.length, byClass, rounds };
}

export const ABANDONED_DIAGNOSIS_EVENT = 'CASH_DISCOVERY_ABANDONED_DIAGNOSIS';

/**
 * Record the abandoned-round diagnosis as a cash event, once per change.
 *
 * `diagnoseAbandonedRounds` is a read; on its own nothing in production ran
 * it, so the rounds closed before stop events carried a cause — the 119 that
 * dfx_2b21d109a13d asked about — could not be counted by class anywhere the
 * operator reads. The discovery tick calls this after its harvest. It writes
 * one `CASH_DISCOVERY_ABANDONED_DIAGNOSIS` event holding the total, the count
 * by class, how many were reconstructed, and each reconstructed round's cause
 * (those have no stop event that says it), and only when the total or the
 * count by class differs from the latest such event, so a quiet tick writes
 * nothing and history is appended, never rewritten. Returns the event written,
 * or null when nothing changed or there is nothing abandoned.
 */
export async function recordAbandonedRoundDiagnosis(projectId: string): Promise<AbandonedRoundDiagnosis | null> {
  const diagnosis = await diagnoseAbandonedRounds(projectId);
  if (diagnosis.total === 0) return null;
  const previous = (await cashEventsOfKindInProject(projectId, ABANDONED_DIAGNOSIS_EVENT)).at(-1);
  const prior = (previous?.detail ?? {}) as Record<string, unknown>;
  if (prior.total === diagnosis.total && JSON.stringify(prior.byClass) === JSON.stringify(diagnosis.byClass)) return null;
  const reconstructed = diagnosis.rounds.filter((one) => one.source === 'RECONSTRUCTED');
  const ranked = Object.entries(diagnosis.byClass)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `${name} ${count}`);
  await recordCashEvent({
    projectId,
    kind: ABANDONED_DIAGNOSIS_EVENT,
    actorRef: 'BRAIN',
    summary: clamp(`${diagnosis.total} abandoned discovery round(s) by failure class: ${ranked.join(', ')}.`, 500),
    detail: {
      total: diagnosis.total,
      byClass: diagnosis.byClass,
      reconstructed: reconstructed.length,
      reconstructedRounds: reconstructed.map(({ roundId, cause, failureClass }) => ({ roundId, cause, failureClass })),
    },
  });
  return diagnosis;
}

/**
 * How long a goal's own round may wait for its idea to become a mission (§83).
 *
 * A goal round's idea is launched within minutes on a healthy tick. One that
 * is still unlaunched after this has met something that will not answer by
 * itself — a compiler refusal that parked it, a launch queue it never reached —
 * and its OPEN round holds one of the goal's few live slots (two under focus)
 * for ever. Ordinary buckets are untouched: their rounds hold no goal's slot.
 */
export const UNLAUNCHED_GOAL_ROUND_MS = 6 * 60 * 60 * 1000;

/** The stall threshold a goal's lens search reads (`retireQueueTailStalledRound`): the expiry's own clock, not a second one. */
export const STALLED_ROUND_YIELDS_AFTER_MS = UNLAUNCHED_GOAL_ROUND_MS;

/**
 * Whether an unlaunched goal round's wait is the research grant's rather than
 * its idea's: every research mission slot is held, so the round is simply
 * queued. The expiry keeps such a round; the goal search may only replace it.
 */
async function unlaunchedWaitIsTheGrants(projectId: string): Promise<boolean> {
  const { researchMissionSlotsFull } = await import('../russell/launch.ts');
  return (await researchMissionSlotsFull(projectId).catch(() => null)) === true;
}

/**
 * Move an unlaunched round's idea to REJECTED, guarded on the state read, so
 * it can never launch beside the round asked in its place. False when it has
 * moved on (launched, or already settled).
 */
async function rejectUnlaunchedIdea(candidateId: string): Promise<boolean> {
  const candidate = await getCandidate(candidateId);
  if (!candidate || !['CAPTURED', 'PROMOTED', 'QUEUED', 'PARKED'].includes(candidate.state)) return false;
  return transitionCandidate({ candidateId, from: candidate.state, to: 'REJECTED' });
}

/**
 * Retire a goal round whose idea never launched, so it stops holding a slot.
 *
 * The idea is moved to REJECTED first, guarded on the state read, so it can
 * never launch afterwards and duplicate the round asked next in its place; if
 * it launched in the meantime the swap fails and the round stays OPEN for its
 * mission. Nothing is deleted: the idea, its judgment and the round keep their
 * rows, and the arrangement may be asked again after its cool-off.
 */
async function expireUnlaunchedGoalRound(round: CashDiscoveryRound, candidateId: string): Promise<boolean> {
  if (!round.bucketId.startsWith(GOAL_BUCKET_PREFIX)) return false;
  if (Date.now() - Date.parse(round.openedAt) < UNLAUNCHED_GOAL_ROUND_MS) return false;
  // Not while every research mission slot is held: that wait is the grant's, not the idea's,
  // and rejecting the idea for it would discard a question that was simply queued.
  if (await unlaunchedWaitIsTheGrants(round.projectId)) return false;
  /*
   * Nor while its idea is QUEUED: judged, specified and waiting its turn in the
   * launch queue (GB2, 2026-12-05). That wait is the backlog's, not the idea's:
   * production retired a third of its discovery rounds ABANDONED unlaunched
   * after six hours while 6.4k ideas stood in the queue ahead of them, so the
   * question was asked, discarded and asked again without ever being answered.
   * What is still retired is an idea that met something that will not answer by
   * itself — never judged (CAPTURED, PROMOTED) or parked by a refusal (PARKED).
   * The goal's live cap keeps it from admitting more behind the queue
   * (`roundsHoldingSlots`), and the full-grant replacement is unchanged.
   */
  if ((await getCandidate(candidateId))?.state === 'QUEUED') return false;
  return rejectUnlaunchedIdea(candidateId);
}

function clamp(text: string, max: number): string {
  const tidy = text.replace(/\s+/g, ' ').trim();
  if (tidy.length <= max) return tidy;
  const cut = tidy.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trim();
}

/**
 * One project's discovery step, for the tick.
 *
 * Opening and harvesting in one call because they are one idea — start what has
 * not started, file what has finished — and because a caller that could do one
 * without the other is a caller that eventually does.
 */
export async function runDiscovery(
  projectId: string,
  options: {
    /**
     * Whether the reconciliations over every opportunity run this tick. They
     * wait under database pressure; opening and harvesting never do.
     */
    sweep?: boolean;
  } = {},
): Promise<{
  opened: OpenedDiscovery[];
  harvested: Harvested[];
  /** True only on the tick that first wrote the discovery authorization. */
  authorized: boolean;
  /** Ideas that had parked for want of it and are back in the queue. */
  resumed: string[];
  /** Pieces whose kind of opening was read back from their own source claim. */
  signalled: string[];
  /** Reconciliations that threw this tick; opening and harvesting still ran. */
  failures: string[];
}> {
  // One read answers both halves for the many projects that hold no sprint at
  // all, which is what makes this cheap enough to run for every project on
  // every tick.
  if (!(await getCashMode(projectId))) {
    return { opened: [], harvested: [], authorized: false, resumed: [], signalled: [], failures: [] };
  }

  /*
   * First, the authorization that pressing Start already gave.
   *
   * Here rather than only at activation, because a hook fixes one entrance and
   * rows reach every entrance plus everything already stranded — the fifth
   * time this repository has needed that sentence. A sprint activated before
   * this existed is reconciled on the next tick with nobody pressing anything,
   * and the ten ideas it parked for want of a grant come back through the
   * ordinary judgment path rather than through a second Start action.
   *
   * Both are idempotent: the grant by a unique index, the resumption by being
   * guarded on the exact state it is answering. `resumeAuthorityParkedCandidates`
   * is a Cash-Mode-specific caller of the one rule now — `../russell/
   * resumeParked.ts` resumes the identical kind of park for every project, on
   * the durable tick, so this call site is what keeps this project's own
   * `CASH_DISCOVERY_RESUMED` reporting exactly what it was rather than leaving
   * this project to the general sweep.
   */
  const authorized = await ensureDiscoveryAuthority(projectId);
  const resumed = authorized ? await resumeAuthorityParkedCandidates({ projectId }) : [];

  /*
   * And the signal on anything promoted before the column existed.
   *
   * Here rather than only at promotion, for the fifth time in this file: a
   * hook fixes one entrance and rows reach every entrance plus everything
   * already written. It is guarded on the column still being null, so it fills
   * blanks and never overwrites, and a piece whose claim carries no signal is
   * left exactly as it is.
   */
  /*
   * The two reconciliations below repair rows written before a column
   * existed. A failure in either is reported and does not stop the sprint
   * from asking new questions or filing what came back: they used to sit in
   * front of `openDiscovery`, so one of them throwing on every tick would
   * leave a sprint with no open round and nothing saying why.
   */
  const failures: string[] = [];
  const reconcile = async <T>(name: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      failures.push(`${name}: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`);
      return fallback;
    }
  };
  const sweep = options.sweep ?? true;
  const signalled = sweep
    ? await reconcile('signals', () => reconcileOpportunitySignals(projectId), [] as string[])
    : [];

  // And the second records of one opening written before this existed.
  if (sweep) await reconcile('duplicates', () => markDuplicateOpenings(projectId), undefined);

  const opened = await openDiscovery({ projectId, limit: 1 });
  const harvested = await harvest({ projectId, limit: 10 });

  // And the count of abandoned rounds by failure class, after this tick closed what it closed,
  // so the diagnosis of dfx_2b21d109a13d is a row the operator reads rather than a function
  // nothing calls (OPERATOR:MISSING_CAPABILITY:3009514ee01322e4).
  if (sweep) await reconcile('abandoned-diagnosis', () => recordAbandonedRoundDiagnosis(projectId), null);

  return {
    opened,
    harvested,
    authorized: authorized?.created ?? false,
    resumed: resumed.map((one) => one.candidateId),
    signalled,
    failures,
  };
}

/**
 * Fill in the signal on pieces promoted before the column existed.
 *
 * Thirty-one production rows were promoted by a `harvest` that mapped the
 * claim's signal to a mechanism and threw the signal away. The mechanism
 * cannot be un-mapped — two signals share one — so the answer is read back
 * from each piece's own `source_claim_id`, which is exactly where `harvest`
 * got it.
 *
 * Three properties, and each of them is why this is a derivation on the tick
 * rather than an `UPDATE` inside a migration.
 *
 * **It never replaces a recorded value.** The write is guarded on the column
 * still being null, so a signal written at promotion always wins and a
 * recovery can only ever fill a blank. `lineageRecovery` at a new column.
 *
 * **It reaches what a migration could not.** A migration runs once; a piece
 * promoted a minute later by an instance still running the previous image
 * would have missed it, and nothing would ever have come back for it.
 *
 * **It writes nothing else.** No state moves, no attempt is charged, no work
 * is enqueued, and a piece whose claim is gone or carries no signal is left
 * exactly as it is — which reads as "nothing said what kind this is", and that
 * is an answer rather than a gap.
 */
export async function reconcileOpportunitySignals(projectId: string): Promise<string[]> {
  const out: string[] = [];
  for (const opportunity of await listOpportunities({ projectId })) {
    if (opportunity.opportunitySignal !== null) continue;
    if (!opportunity.sourceClaimId) continue;
    const claim = await getClaim(opportunity.sourceClaimId);
    const signal = claim?.opportunitySignal ?? null;
    if (!signal) continue;
    const filled = await fillOpportunitySignal(opportunity.id, signal);
    if (filled) out.push(opportunity.id);
  }
  return out;
}
