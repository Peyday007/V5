import { withActivity } from '../../db/infra.ts';
/**
 * The part where Brain does something about a need, rather than filing it.
 *
 * ---------------------------------------------------------------------------
 * What was missing
 * ---------------------------------------------------------------------------
 *
 * `cash_opportunities.required_capabilities` was written and read by nothing,
 * so a piece could declare that collecting its money needs a payment processor
 * and reach `READY` against a Brain that has none and had never been asked.
 * `closeNeed` set a status and wrote an event: nothing resumed, because nothing
 * recorded what had been waiting. A person could answer the same need over and
 * over and never learn that their answer was recorded and ignored.
 *
 * Both are §24's sentence at a new altitude — a state that says "waiting for a
 * person" which that person cannot resolve is not waiting, it is stuck — and
 * the remedy is the one this repository has reached for every other time:
 * derive the condition from rows instead of hooking the moment it changed. A
 * hook fixes one entrance; rows reach every entrance plus everything already
 * stranded.
 *
 * ---------------------------------------------------------------------------
 * Three passes, and what each of them may not do
 * ---------------------------------------------------------------------------
 *
 * `reconcileCapabilityNeeds` raises one need per capability an opportunity
 * requires and this Brain does not verifiably have, and settles one whose
 * capability has since arrived or is no longer required. It reads the
 * capability at the moment it asks, never a cache: a fleet that lost its last
 * healthy Routine an hour ago must not still be reported as able to research.
 *
 * `runNeedContinuations` retries the transition a settled need was blocking,
 * exactly once, on the far side of a compare-and-swap on `continued_at`. It
 * never invents an action to justify the transition — `beginExecution` without
 * a `firstAction` advances only if something is already on the record, so a
 * resolved need can unblock a piece and cannot fabricate one.
 *
 * `startDependentWork` is what makes a need a *dependent work reference* rather
 * than a note: where the missing thing is a question rather than an
 * integration, Brain captures an idea for it, and from there the ordinary path
 * runs — the archive check first, the judgment, the compiler, the envelope, the
 * evidence gate, all three audit roles. It captures and never launches, because
 * launching is `nextLaunchable`'s and spending is the standing authority's.
 *
 * **None of it gates anything.** No pass here refuses an opportunity, charges
 * an attempt, or stops unrelated work. An open need is a valid execution state
 * and Brain carries on around it, which is exactly what the plan means.
 */
import { syncInstantlyReplies } from './providers/instantlySync.ts';
import { executionPolicyForProject } from '../goals/policy.ts';
import { reconcileCashJobs, type JobReconciliation } from './jobPipeline.ts';
import { handOffReadyTests, type FactoryHandoffPass } from './factoryHandoff.ts';
import { advanceJourney, type JourneyTickReport } from './journey/tick.ts';
import {
  getNeed,
  getOpportunity,
  listNeeds,
  listOpportunities,
  needsAwaitingContinuation,
  claimNeedContinuation,
  deferNeedContinuation,
  finishNeedContinuation,
  setNeedCandidate,
  replaceNeedCandidate,
  opportunitiesRequiring,
  opportunitiesTouchedSince,
  setNeedBlockerKeyIfUnset,
} from '../../repos/cashPortfolio.ts';
import { advanceWatermark, getWatermark } from '../../repos/cashReconsideration.ts';
import { checkDueWatchedSources, type WatchOutcome } from '../feeds/watch.ts';
import { parseBlockerKey } from '../../domain/types.ts';
import {
  recordDerivedReopenConditions,
  reconsiderAffected,
  type DerivedCondition,
  type ReconsiderPass,
} from './reconsider.ts';
import { projectStandings, recordStandingChanges, type StandingChange } from './standing.ts';
import { createCandidate, getCandidate, transitionCandidate } from '../../repos/russellCandidates.ts';
import { latestMissionForCandidate } from '../../repos/russellMissions.ts';
import {
  readAllCapabilities,
  readCapability,
  readingFrom,
  needForCapability,
  type CapabilityReading,
} from './capabilities.ts';
import { cardFact, cardFactsFor } from '../../repos/cashCardFacts.ts';
import { evidenceCard } from './card.ts';
import { cashEngineCard, NEED_RESEARCHABLE_ENGINE_FIELDS } from './engineCard.ts';
import { CAPTURE_INPUTS, cashTier } from './tier.ts';
import { questionKey } from './conditions.ts';
import { closeNeed, raiseNeed } from './needs.ts';
import { readOperatePermission } from '../sources/acquisition.ts';
import { positionNeedKey, seekCompliantPositions, type PositionPass } from './regulatedPositions.ts';
import { assessOpportunityRole, type RegulatedActivity } from './exclusions.ts';
import type { BlockerKey } from '../../domain/types.ts';
import { applyProposal, applyResearchAnswers, proposeTerms, writeEvidenceAnswer } from './answers.ts';
import { getClaim } from '../../repos/research.ts';
import {
  CAPACITY_DEFERRALS_PER_PASS,
  capacityDeferralCandidates,
  recordCapacityDeferrals,
  runValidations,
  whyNotDiving,
  type ValidationProgress,
} from './validation.ts';
import { enumeratePossibilities } from './monetization/enumerate.ts';
import { recordMovements } from './monetization/movement.ts';
import { composeLedger } from './monetization/ledger.ts';
import { runCommissions, type CommissionPass } from './monetization/commissionPass.ts';
import { recordWorkModelReclassification, type Reclassification } from './reclassify.ts';
import type { ResearchApplication } from './answers.ts';
import { actionKey, beginExecution, markReady } from './opportunities.ts';
import { actionContext, checkCommercialAuthority, recordEffectReceipt } from './authority.ts';
import { commercialOperationsFor, sendCommercialEffect } from './effects.ts';
import { composeBuyerMessage } from './outreach.ts';
import { runInvoicing, type InvoicingPass } from './invoicing.ts';
import {
  alreadyContacted,
  applyEffectOutcome,
  effectDispositionOf,
  reconcileConfirmedEffects,
  offerVersion,
  recoverAbandonedEffects,
  sendGate,
  type ReconciledEffect,
  prepare,
  continuationGate,
} from './perform.ts';
import type { ExternalOutcome } from '../effects/external.ts';
import { cashNow, getCashMode } from '../../repos/cashMode.ts';
import { decideOpenings, type DecideOpeningsPass } from './decisions.ts';
import { closesWithin, closingInstant, describeNotWorthResearching, notWorthResearching } from './worthResearching.ts';
import { orderFieldsByCost } from './infoValue.ts';
import { recordQuestionsSkipped } from './screenMetrics.ts';
import type { CashNeed, CashOpportunity } from '../../domain/types.ts';
import { historyKindOf, historyQuestion, statedMarket } from '../quant/history.ts';

/*
 * The decision pass re-screens every opening under every live goal, about two
 * statements a pair, and the Cash tick runs every few seconds. Its decisions
 * are idempotent and derived from rows, so running it less often loses
 * nothing; running it every tick over ~340 openings was a standing load on a
 * database that was already timing out (production, 2026-10-31). At most once
 * per interval per project, per process.
 */
export const DECISION_PASS_INTERVAL_MS = 5 * 60_000;
const lastDecisionPass = new Map<string, number>();
function decisionPassDue(projectId: string): boolean {
  const at = Date.now();
  const last = lastDecisionPass.get(projectId);
  if (last !== undefined && at - last < DECISION_PASS_INTERVAL_MS) return false;
  lastDecisionPass.set(projectId, at);
  return true;
}

/** Brain acting on its own account, never a person and never a worker. */
const BRAIN = 'BRAIN';

/**
 * The first commercial act on a piece that is ready, and what it needs.
 *
 * Named here rather than chosen per opportunity, because "which action is this"
 * is the thing the grant is asked about — deriving it from prose on the card
 * would be a model judgement deciding what a person authorized.
 */
const CONTACT_ACTION = 'CONTACT_BUYER';
const CONTACT_CAPABILITY = 'SEND_A_MESSAGE';

/**
 * The states worth asking a capability question about.
 *
 * A declined or archived piece is one the sprint stopped pursuing, and raising
 * a need for it would fill the review with remedies nobody wants applied.
 */
const LIVE_STATES = ['DISCOVERED', 'EVIDENCE_CARD', 'READY', 'EXECUTING', 'DELIVERING'] as const;

/**
 * The key a capability need is raised under.
 *
 * Built from the opportunity and the capability, which are both server facts,
 * so the same missing capability raises one need however many ticks read it —
 * and so the pass that settles it can find the row by construction rather than
 * by parsing anything back out of it.
 */
function capabilityKey(opportunityId: string, capabilityId: string): string {
  return `capability:${opportunityId}:${capabilityId}`;
}

export interface CapabilityReconciliation {
  raised: string[];
  settled: string[];
  /** How many pieces this pass looked at. A pass over an unchanged portfolio looks at few. */
  examined?: number;
}

/** The watermark the capability-need pass reads its own position from. */
export const CAPABILITY_NEEDS_SOURCE = 'capability-needs';

/**
 * How far back the touched-pieces read reaches past the last position.
 *
 * A row committed a moment after the pass read the clock carries a timestamp
 * just before it; reading a little behind the watermark re-reads those rather
 * than missing them. Re-reading is free: raising is idempotent by request key
 * and settling only moves an open need.
 */
const TOUCHED_OVERLAP_MS = 5 * 60_000;

function capabilityMarker(
  readings: ReadonlyMap<string, CapabilityReading>,
  previous: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = { ...previous };
  for (const reading of readings.values()) {
    // A reader that could not answer has not answered; its last value stands.
    if (reading.state === 'UNKNOWN') continue;
    out[reading.id] = reading.state;
  }
  return out;
}

function markerOf(value: Record<string, string>): string {
  return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])));
}

function readMarker(marker: string | null | undefined): Record<string, string> {
  if (!marker) return {};
  try {
    const parsed = JSON.parse(marker) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return {};
  }
}

/**
 * Raise one need per capability a piece requires and this Brain does not
 * verifiably have; settle one whose capability arrived or is no longer
 * required.
 *
 * **It no longer rescans the portfolio.** The vocabulary is read once — by the
 * reconsideration pass, which hands its readings in, or here when called on its
 * own — and compared with the readings this pass last acted on. The pieces it
 * looks at are the ones that could have changed: those written since its last
 * position (created, edited, moved, or flagged for reconsideration), and those
 * requiring a capability whose reading changed. On its first pass, with no
 * position, it looks at everything once. Every need it raises carries the
 * shared `CAPABILITY:<id>` blocker key, so one indexed read finds every piece a
 * capability arriving unblocks.
 */
export async function reconcileCapabilityNeeds(
  projectId: string,
  context: { readings?: ReadonlyMap<string, CapabilityReading> } = {},
): Promise<CapabilityReconciliation> {
  const out: CapabilityReconciliation = { raised: [], settled: [] };
  // The real clock, never a caller's `now`: this is a position in the rows'
  // own timestamps, which are written by the real clock.
  const startedAt = new Date().toISOString();
  const readings = context.readings ?? (await readAllCapabilities());
  const watermark = await getWatermark(projectId, CAPABILITY_NEEDS_SOURCE);
  const previous = readMarker(watermark?.marker);
  const current = capabilityMarker(readings, previous);
  const changed = Object.keys(current).filter((id) => previous[id] !== current[id]);

  let pieces: CashOpportunity[];
  if (!watermark) {
    pieces = await listOpportunities({ projectId });
  } else {
    const since = new Date(Date.parse(watermark.through) - TOUCHED_OVERLAP_MS).toISOString();
    const byId = new Map<string, CashOpportunity>();
    for (const one of await opportunitiesTouchedSince(projectId, since)) byId.set(one.id, one);
    for (const one of await opportunitiesRequiring({
      projectId,
      capabilityIds: changed,
      states: [...LIVE_STATES],
    })) {
      byId.set(one.id, one);
    }
    pieces = [...byId.values()];
  }
  out.examined = pieces.length;

  if (pieces.length > 0) {
    const examined = new Set(pieces.map((one) => one.id));
    const open = await listNeeds({ projectId, states: ['OPEN'] });
    const byKey = new Map(
      open
        .filter((one) => one.requestKey?.startsWith('capability:') && examined.has(one.opportunityId ?? ''))
        .map((one) => [one.requestKey!, one]),
    );
    const wanted = new Set<string>();

    for (const opportunity of pieces) {
      if (!(LIVE_STATES as readonly string[]).includes(opportunity.state)) continue;
      // A second record of an opening asks nothing: its needs were withdrawn when
      // it was linked, and the survivor asks them.
      if (opportunity.duplicateOfId) continue;
      for (const capabilityId of opportunity.requiredCapabilities) {
        const key = capabilityKey(opportunity.id, capabilityId);
        wanted.add(key);
        const reading = readingFrom(readings, capabilityId);
        const existing = byKey.get(key);
        const blockerKey = parseBlockerKey(`CAPABILITY:${capabilityId}`);

        if (reading.state === 'PRESENT') {
          if (!existing) continue;
          const closed = await closeNeed({
            needId: existing.id,
            to: 'RESOLVED',
            resolution:
              `${reading.id} now reads PRESENT, so this is no longer blocked. Brain checked rather ` +
              'than assumed: the reading comes from the rows the capability is made of.',
            actorUserId: BRAIN,
            // Read this pass, once, for every piece: closing does not read it again.
            verifiedBy: 'BRAIN_READ_THE_ROW',
          });
          if (closed.ok) out.settled.push(existing.id);
          continue;
        }

        if (existing) {
          // A need raised before blocker keys existed is given its key, so the
          // fan-out finds it when the capability arrives.
          if (!existing.blockerKey && blockerKey) await setNeedBlockerKeyIfUnset(existing.id, blockerKey);
          continue;
        }
        const composed = needForCapability(reading, `Progress "${opportunity.title}"`);
        if (!composed) continue;
        const raised = await raiseNeed({
          projectId,
          opportunityId: opportunity.id,
          actorRef: BRAIN,
          ...composed,
          // What is waiting on it. A *state* rather than a free reference,
          // because a state is what a continuation can actually retry.
          blocksState: 'EXECUTING',
          requestKey: key,
          blockerKey,
        });
        if (raised.ok && raised.value.createdAt === raised.value.updatedAt) {
          out.raised.push(raised.value.id);
        }
      }
    }

    /*
     * A need for something no longer required is withdrawn, not left open.
     *
     * An opportunity whose card was corrected — the capability was never needed,
     * or the piece was declined — would otherwise keep a remedy in the review for
     * ever, and a review that accumulates answered questions is one people stop
     * reading. Withdrawn rather than resolved: nothing was set up. Only for the
     * pieces examined: a piece nobody touched still requires what it required.
     */
    for (const [key, need] of byKey) {
      if (wanted.has(key)) continue;
      const closed = await closeNeed({
        needId: need.id,
        to: 'WITHDRAWN',
        resolution:
          'Nothing requires this capability any more — the piece stopped needing it, or stopped ' +
          'being pursued. Nothing was set up, so this is withdrawn rather than resolved.',
        actorUserId: BRAIN,
      });
      if (closed.ok) out.settled.push(need.id);
    }
  }

  /*
   * The position moves last, guarded on the one read, so a pass that died
   * above is replayed in full by the next — every step here is idempotent.
   */
  await advanceWatermark({
    projectId,
    source: CAPABILITY_NEEDS_SOURCE,
    from: watermark?.through ?? null,
    through: startedAt,
    marker: markerOf(current),
    ...(watermark ? { fromMarker: watermark.marker } : {}),
  });
  return out;
}

export interface DiscoverableGap {
  needId: string;
  opportunityId: string;
  field: string;
}

/**
 * Turn the card's *facts* into Brain's work, and leave its decisions alone.
 *
 * `evidenceCard` says which is which, and the set moved. It used to be three
 * fields — the payer, the access route and the buying evidence — with the
 * price, the delivery path, who does the work, the cash dates, the economics
 * and the exposure all classified as the owner's calls. §30 had already
 * corrected the reasoning ("a commercial judgment is not permanently a
 * person's either") and the boolean had not moved with it, so production put
 * ninety-eight of those in front of somebody as decisions while Brain's own
 * screen said it was researching them.
 *
 * What a price, a fee, a settlement date, an eligibility rule or a delivery
 * requirement *is*, is a fact about the world. Brain raises a need and looks it
 * up. What is left for a person is what to offer and what counts as accepted —
 * `BRAIN_PROPOSES`, which Brain proposes and a person may overrule — and those
 * still never become needs, because a researched answer to "what should we
 * charge for this" is invented judgment wearing a citation.
 */
/** Price below exposure on the piece's own columns: the reading `jobEligibility` and the tier refuse on too. */
function losesMoneyOnItsFigures(opportunity: CashOpportunity): boolean {
  return (
    opportunity.priceCents !== null &&
    opportunity.peakFundingCents !== null &&
    opportunity.priceCents < opportunity.peakFundingCents
  );
}
const LOSES_MONEY =
  'Its published price does not cover its published capital exposure, so one sale loses money; ' +
  'nothing is readied or contacted for it.';

/**
 * Field research nobody could act on, withdrawn before it is launched.
 *
 * A `question:` need asks one card field about one opening. On an opening that
 * is not worth researching now (`worthResearching.ts`) — a marketplace listing,
 * a close inside the runway, capital the ledger does not hold — the answer
 * could not make it executable, and each launched need holds a research slot
 * that a workable opening is waiting for. Withdrawn rather than resolved:
 * nothing was established. It is raised again by itself if the opening becomes
 * worth researching, because the gap passes derive it from the card.
 */
export async function withdrawResearchNotWorthIt(projectId: string): Promise<string[]> {
  const out: string[] = [];
  const open = await listNeeds({ projectId, states: ['OPEN'] });
  const byOpportunity = new Map<string, CashNeed[]>();
  for (const need of open) {
    if (!need.opportunityId || !need.requestKey?.startsWith('question:')) continue;
    byOpportunity.set(need.opportunityId, [...(byOpportunity.get(need.opportunityId) ?? []), need]);
  }
  if (byOpportunity.size === 0) return out;
  for (const opportunity of await listOpportunities({ projectId, states: ['DISCOVERED', 'EVIDENCE_CARD'] })) {
    const needs = byOpportunity.get(opportunity.id);
    if (!needs) continue;
    const reason = await notWorthResearching(opportunity, { now: cashNow() });
    if (!reason) continue;
    for (const need of needs) {
      const closed = await closeNeed({
        needId: need.id,
        to: 'WITHDRAWN',
        resolution: `Not researched: ${describeNotWorthResearching(reason)}. Nothing was established, so this is withdrawn rather than resolved.`,
        actorUserId: BRAIN,
      });
      if (closed.ok) out.push(need.id);
    }
  }
  return out;
}

/**
 * Why a signal's payer question has no answer that could pay Brain, or null.
 *
 * Production, 2026-11 (ORIGINATED:UNMET_NEED:payer-for-v): five SIGNAL openings
 * each held an open "Payer for …" need, and the self-model grouped them as one
 * missing resource. They were five unanswerable questions: a stock-image
 * subscription price and a broker's registration fee are what a supplier
 * charges *its* customers, and a TCGPlayer or StubHub quote is a resale
 * market's price — none names anybody who would approve paying Brain, so
 * "Name the person or role who can approve payment" has no answer research can
 * find. Only the payer question is withheld; the opening's other capture
 * questions are still asked, and a fact that itself names a payer — a bounty,
 * a reward, "X is the payer" — keeps its question.
 *
 * Read from the opening's own sentence and never written anywhere: this decides
 * which question is worth a research slot, and it establishes nothing (§8).
 */
const NAMES_A_PAYER =
  /\b(is the payer|pays? (?:out|for|a|an|the|up to|researchers|contributors|creators|freelancers)|bount(?:y|ies)|reward(?:s|ed)?|commission(?:s|ed)?|hiring|hires|seeking|request for proposals?|rfp|contract award|grant)\b/i;
const RESALE_MARKET =
  /\b(tcgplayer|stubhub|vivid ?seats|seatgeek|ebay|stockx|goat|grailed|poshmark|mercari|ticketmaster resale)\b/i;
const RESALE_QUOTE = /\b(traded at|resale|market price|current market|listed (?:resale|at)|last sold|sold for|tracked sale)\b/i;
/*
 * Somebody in the sentence spends money, so a payer exists and is worth naming.
 *
 * Review round 1 (F1): the first SUPPLIER_PRICE matched a bare billing cadence
 * ("per month", "/month"), so "Acme Dental pays $4,000 per month to an outside
 * agency" or "the City of Austin budgets $12,000 per month for translation"
 * read as a supplier's price list and lost the one question that could move
 * them. A cadence says how often money moves, not which way, so it is no
 * evidence on its own; a buyer-side spend verb wins over everything below.
 */
const BUYER_SPEND =
  /\b(pays?|paid|paying|spends?|spent|spending|budgets?|budgeted|allocates?|allocated|outsources?|outsourced|retains?|retained|contracts? with|procures?|procured|purchases?|purchased|buys|bought)\b/i;
/*
 * A supplier's own price to its own customers: the sentence has to say it is
 * the seller's subscription, registration or membership terms, or that the
 * seller charges its customers. A cadence alone never qualifies.
 */
const SUPPLIER_PRICE =
  /\b(subscription price|subscription (?:plan|tier)|registration (?:fee|terms)|annual (?:registration|membership)|membership fee|charges (?:buyers|customers|members|users|subscribers))\b/i;

export function payerQuestionUnanswerable(opportunity: Pick<CashOpportunity, 'title' | 'payer'>): string | null {
  if (opportunity.payer !== null) return null;
  const text = opportunity.title;
  if (NAMES_A_PAYER.test(text) || BUYER_SPEND.test(text)) return null;
  if (RESALE_MARKET.test(text) && RESALE_QUOTE.test(text)) {
    return "it is a resale market's price quote, which names no party that would pay Brain";
  }
  if (SUPPLIER_PRICE.test(text)) {
    return 'it is a price a supplier charges its own customers, which names no party that would pay Brain';
  }
  return null;
}

/**
 * The payer an opening's own source sentence names outright, or null.
 *
 * Review round 1 (F2): the GitHub bounty's accepted claim says "GitHub is the
 * payer", yet the opening was created with payer null — discovery writes a
 * payer only from a buyer *population* (`joinRouteEvidence`, which refuses one
 * organisation), so the one answerable "Payer for …" question waited on a
 * research slot to rediscover a sentence Brain already held. Only the explicit
 * forms are read ("X is the payer", "the payer is X"); anything looser is left
 * to research, because a payer guessed from grammar is a wrong load-bearing
 * field. Pure.
 */
const NAME = String.raw`([A-Z][\w&.'-]*(?:\s+(?:of\s+|the\s+|&\s+)?[A-Z][\w&.'-]*){0,5})`;
const STATED_PAYER = [
  new RegExp(String.raw`(?:^|[.;:]\s+)(?:The\s+)?${NAME}\s+is\s+the\s+payer\b`),
  new RegExp(String.raw`\b[Tt]he\s+payer\s+is\s+${NAME}`),
];
const NOT_A_NAME = /^(?:who|what|which|whoever|it|this|that|there|nobody|no one|someone|somebody|unknown)$/i;
export function statedPayer(text: string | null | undefined): string | null {
  for (const pattern of STATED_PAYER) {
    const name = pattern.exec(text ?? '')?.[1]?.trim().replace(/[.'’-]+$/, '');
    if (name && !NOT_A_NAME.test(name)) return name;
  }
  return null;
}

/**
 * Write the payer an opening's accepted source claim states outright, through
 * the same evidence write every research answer uses (`writeEvidenceAnswer`:
 * card fact with the claim it rests on, event, `mayReplace`). Returns the
 * opening as it now reads, unchanged when nothing was written.
 */
async function fillStatedPayer(opportunity: CashOpportunity): Promise<CashOpportunity> {
  if (opportunity.payer !== null || !opportunity.sourceClaimId) return opportunity;
  const claim = await getClaim(opportunity.sourceClaimId);
  // Only a claim the gate accepted, with the source it rests on, is evidence:
  // a rejected or unsourced sentence never becomes a load-bearing field.
  if (!claim || !claim.accepted || !claim.sourceUrl) return opportunity;
  const payer = statedPayer(claim.claim);
  if (!payer) return opportunity;
  const written = await writeEvidenceAnswer({ opportunity, field: 'payer', claim: { ...claim, claim: payer }, needId: null });
  return written ? ((await getOpportunity(opportunity.id)) ?? opportunity) : opportunity;
}

/**
 * The channel an opening's own source sentence names outright, or null.
 *
 * ORIGINATED:UNMET_NEED:access-for-v: the GitHub bounty's accepted claim says
 * its bounty "is run through HackerOne (hackerone.com/github)", yet the
 * opening's "Access for …" question waited on a research slot to rediscover a
 * channel Brain already held. Only explicit forms that name both a party and
 * the address it is reached at are read ("run through X (domain)",
 * "submit(ted) via/through X (domain)", "reported through X at domain");
 * anything looser is left to research, because a channel guessed from grammar
 * is a wrong load-bearing field. Pure.
 *
 * Review round 1 (F1): the pattern is case-sensitive, like `STATED_PAYER`, so
 * NAME's capital letter is a real requirement — compiled with 'i' it read
 * "the web form" or "some random forum" as the party. Only the verbs are
 * spelled for a sentence-initial capital. A capitalised word that is a date,
 * not a party ("run through December (…)"), is refused by NOT_A_CHANNEL.
 */
const DOMAIN = String.raw`(?:https?:\/\/)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/[\w./-]*[\w/])?`;
const STATED_CHANNEL = new RegExp(
  String.raw`\b(?:[Ii]s\s+run|[Rr]un|[Ss]ubmit(?:ted)?|[Rr]eported|[Aa]re\s+reported|[Ii]s\s+reported)\s+(?:via|through)\s+${NAME}\s*(?:\((${DOMAIN})\)|\s+at\s+(${DOMAIN}))`,
);
const NOT_A_CHANNEL =
  /^(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Q[1-4]|The|This|That|These|Those|Our|Their|Its|His|Her|Your|My)\b/;
export function statedChannel(text: string | null | undefined): string | null {
  const found = STATED_CHANNEL.exec(text ?? '');
  if (!found) return null;
  const name = found[1]?.trim().replace(/[.'’-]+$/, '');
  const where = (found[2] ?? found[3])?.replace(/[.,;:]+$/, '');
  if (!name || !where || NOT_A_NAME.test(name) || NOT_A_CHANNEL.test(name)) return null;
  return `${name} (${where})`;
}

/**
 * Write the channel an opening's accepted source claim states outright, through
 * the same evidence write `fillStatedPayer` uses. Unchanged when nothing was
 * written — an unaccepted or unsourced claim never becomes a load-bearing field.
 */
async function fillStatedChannel(opportunity: CashOpportunity): Promise<CashOpportunity> {
  if (opportunity.reachableChannel !== null || !opportunity.sourceClaimId) return opportunity;
  const claim = await getClaim(opportunity.sourceClaimId);
  if (!claim || !claim.accepted || !claim.sourceUrl) return opportunity;
  const channel = statedChannel(claim.claim);
  if (!channel) return opportunity;
  const written = await writeEvidenceAnswer({ opportunity, field: 'access', claim: { ...claim, claim: channel }, needId: null });
  if (!written) return opportunity;
  await askOperatePermission(opportunity, channel);
  return (await getOpportunity(opportunity.id)) ?? opportunity;
}

/**
 * The host a stated channel ("HackerOne (hackerone.com/github)") is reached
 * at, lowercased and without scheme or path, or null. Pure.
 */
export function channelHost(channel: string | null | undefined): string | null {
  const inside = /\(([^()\s]+)\)\s*$/.exec(channel ?? '')?.[1];
  const host = inside?.replace(/^https?:\/\//i, '').split('/')[0]?.toLowerCase() ?? '';
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

/** The request key of the person-held need to operate a host for one opening. */
export function operateKey(opportunityId: string, host: string): string {
  return `operate:${opportunityId}:${host}`;
}

/**
 * A stated channel is a platform's own interface, so reaching anyone through
 * it means submitting there under an account — and permission to operate a
 * site under a named account is produced only by a person at a terminal
 * (`sources/operatePermissionCli.ts`). Review round 1 (F2, access-for-v):
 * filling Access from the source answered where the channel is, and left the
 * opening reading as reachable with nobody able to use it. Unless a standing
 * permission for the host is already recorded, one person-held need says so
 * (blocker `PERSON`, so it is a person's review and never a research slot).
 * It is settled by `settleOperatePermissionNeeds` once the grant row exists.
 */
async function askOperatePermission(opportunity: CashOpportunity, channel: string): Promise<void> {
  const host = channelHost(channel);
  if (!host) return;
  if ((await readOperatePermission(host)).permitted) return;
  const grant = `npx tsx server/services/sources/operatePermissionCli.ts grant --host ${host} --account "<account reference>" --by <name>`;
  await raiseNeed({
    projectId: opportunity.projectId,
    opportunityId: opportunity.id,
    actorRef: BRAIN,
    blockedAction: `Operate ${host} for "${opportunity.title}"`,
    whyItMatters:
      `The channel its source states, ${channel}, is a platform's own interface: reaching anyone through it means ` +
      'submitting there under an account, and only a person can grant Brain permission to operate a site under a named account.',
    recommendedPath: `The person who holds an account on ${host} grants it at a terminal: ${grant}`,
    setupEffort: 'One terminal command by the person who holds the account.',
    nextStep: grant,
    completionCondition: `A standing OPERATE_PERMISSION for ${host} is recorded.`,
    blocksState: 'EXECUTING',
    requestKey: operateKey(opportunity.id, host),
    blockerKey: parseBlockerKey('PERSON'),
  });
}

/** Settle each open operate need whose host now reads a standing permission, by reading the row. */
async function settleOperatePermissionNeeds(open: readonly CashNeed[]): Promise<void> {
  for (const need of open) {
    if (!need.requestKey?.startsWith('operate:')) continue;
    const host = need.requestKey.slice(need.requestKey.lastIndexOf(':') + 1);
    const permission = await readOperatePermission(host);
    if (!permission.permitted) continue;
    await closeNeed({
      needId: need.id,
      to: 'RESOLVED',
      resolution: `${host} now reads a standing permission to operate it under "${permission.accountRef}", granted by ${permission.grantedBy ?? 'a person'}.`,
      actorUserId: BRAIN,
      verifiedBy: 'BRAIN_READ_THE_ROW',
    });
  }
}

/**
 * The card questions a signal's own fact rules out, keyed by field, with why.
 *
 * ORIGINATED:UNMET_NEED:access-for-v: withholding only the payer left the
 * access question asked of the same openings — "establish a channel that
 * actually reaches them" when the fact names nobody to reach. A resale quote
 * or a supplier's own price names no party that would pay Brain, so there is
 * no "them" and neither question has an answer research can find. The rule is
 * the one `payerQuestionUnanswerable` already states; this only says which
 * fields it covers.
 */
export const NO_PAYER_FIELDS = Object.freeze(['payer', 'access'] as const);
export function signalQuestionsUnanswerable(
  opportunity: Pick<CashOpportunity, 'title' | 'payer'>,
): { fields: readonly string[]; why: string } | null {
  const noPayer = payerQuestionUnanswerable(opportunity);
  return noPayer ? { fields: NO_PAYER_FIELDS, why: noPayer } : null;
}

/**
 * Why the exposure question has no figure research can find for this opening,
 * or null when it may still have one.
 *
 * ORIGINATED:UNMET_NEED:field-exposure (attempt 3, finding F1): the exposure
 * question was already raised under `question:<opp>:exposure` with a column to
 * land on (answers.ts `COLUMN.exposure`), and 86 of them stayed open because
 * the openings they were asked of carry no money figure for `figureFor` to
 * accept. Production's recorded classes, verbatim in the finding: a named
 * employer's role (Bardel), a bug bounty (GitHub), puzzle submissions, a
 * definition ("Shared services is the consolidation of …") and a bare market
 * statistic ("The United States has over 600 active group purchasing
 * organizations."). In the first three the payer pays for work done, so no
 * cash goes out before the money is usable; in the last two there is no
 * transaction at all. Asking again returns prose, never a figure, and holds a
 * research slot for ever.
 *
 * The rule withdraws the question; it never answers it. The exposure stays
 * null on the card, so readiness, the margin and every gate that needs a
 * bounded exposure read exactly as before — nothing is lowered. A fact that
 * also names money going out first (materials, inventory, a fee, a deposit, a
 * bond …) keeps its question, because that outflow is a figure to find. Pure.
 */
const PAID_FOR_WORK =
  /\b(?:employer|employee|salar(?:y|ied)|hourly (?:wage|rate)|job (?:opening|posting|listing)|vacanc(?:y|ies)|bug bount(?:y|ies)|bounty program|pays researchers|(?:puzzle|story|manuscript|article|pitch|photo|essay|poem|design)s? submissions?|accepts? submissions|submissions? (?:are|is) (?:open|accepted|paid))\b/i;
const DEFINITION =
  /(?:^|[.;]\s+)[A-Z][^.;:]{0,80}?\s(?:is|are)\s+(?:defined as\b|the\s+(?:consolidation|practice|process|act|use|study|discipline)\s+of\b)|\brefers to\b/;
const BARE_STATISTIC =
  /^\s*(?:(?:The\s+)?(?:[A-Z][\w.]*\s+){1,4}(?:has|have|had)|There\s+(?:are|were|is))\s+(?:over|more than|about|around|approximately|nearly|almost|roughly|some|at least)?\s*\d[\d,.]*\s*(?:%|percent|thousand|million|billion)?\s+[a-z]/;
const MONEY_GOES_OUT =
  /\b(?:inventory|materials?|equipment|upfront|up-front|deposit|fees?|bond(?:ed|ing)?|insurance|wholesale|stock(?:ing)?|purchase|procure(?:ment)?|subcontract(?:or|ors|ing)?|payroll|retention|advance)\b/i;

export function exposureQuestionUnanswerable(
  opportunity: Pick<CashOpportunity, 'title' | 'peakFundingCents'>,
): string | null {
  if (opportunity.peakFundingCents !== null) return null;
  const text = opportunity.title;
  if (MONEY_GOES_OUT.test(text)) return null;
  if (PAID_FOR_WORK.test(text)) {
    return 'its payer pays for work done (a role, a bounty or a paid submission), so no cash goes out before the money is usable and there is no figure to find';
  }
  if (DEFINITION.test(text) || (BARE_STATISTIC.test(text) && !NAMES_A_PAYER.test(text) && !BUYER_SPEND.test(text))) {
    return 'it is a definition or a market statistic, which names no transaction with money going out';
  }
  return null;
}

/**
 * Whether an open question need asks something its opening's own fact rules
 * out, read the way the raising pass reads it (a SIGNAL opening only). Used at
 * the launch, so a need raised before the rule existed is not turned into work.
 */
async function needQuestionUnanswerable(
  projectId: string,
  opportunity: CashOpportunity,
  need: Pick<CashNeed, 'requestKey'>,
): Promise<string | null> {
  // The exposure rule reads the opening's own fact, whatever its tier (field-exposure F1).
  if (need.requestKey === questionKey(opportunity.id, 'exposure')) {
    const noExposure = exposureQuestionUnanswerable(opportunity);
    if (noExposure) return noExposure;
  }
  const ruled = signalQuestionsUnanswerable(opportunity);
  if (!ruled || !need.requestKey) return null;
  const field = ruled.fields.find((one) => questionKey(opportunity.id, one) === need.requestKey);
  if (!field) return null;
  const engine = cashEngineCard({ opportunity, facts: await cardFactsFor(opportunity.id) });
  const reading = cashTier({
    opportunity,
    card: engine,
    readiness: evidenceCard(opportunity).readiness,
    policy: await executionPolicyForProject(projectId),
  });
  return reading.tier === 'SIGNAL' ? ruled.why : null;
}

export async function reconcileDiscoverableGaps(projectId: string): Promise<DiscoverableGap[]> {
  const out: DiscoverableGap[] = [];
  const open = await listNeeds({ projectId, states: ['OPEN'] });
  const keys = new Set(open.map((one) => one.requestKey).filter((one): one is string => !!one));
  const openByKey = new Map(open.filter((one) => !!one.requestKey).map((one) => [one.requestKey!, one]));
  await settleOperatePermissionNeeds(open);

  for (const listed of await listOpportunities({
    projectId,
    states: ['DISCOVERED', 'EVIDENCE_CARD'],
  })) {
    // Card readings are synchronous work: hand the event loop back between openings (§90, 2026-11-06 58 s stalls).
    await new Promise<void>((resolve) => setImmediate(resolve));
    // A second record of an opening is researched through its survivor, never
    // again on its own (`duplicates.ts`).
    if (listed.duplicateOfId) continue;
    /*
     * A payer the opening's own accepted source states outright is written
     * before any question is weighed (`fillStatedPayer`), so the card reads it
     * and no "Payer for …" need is raised to rediscover it — and one already
     * open is settled by the filled-gap pass below, as any filled field is.
     */
    const opportunity = await fillStatedChannel(await fillStatedPayer(listed));
    /*
     * Only for something Brain has a reason to spend on.
     *
     * Widening the researched set from three fields to seven made this reach
     * every blank on every record — and most records are signals, so a sprint
     * holding thirty-one published price lists would have raised two hundred
     * needs asking what to charge for somebody else's product. A need is
     * Brain's own work item; two hundred of them is the allowance spent
     * qualifying things that are not opportunities.
     *
     * The instrument that moves a **signal** is the bounded deep dive, which
     * asks the payer lane and is capped at two in flight. This is the fallback
     * for what the dive left blank, so it runs once there is a capture thesis
     * — a named payer and something to supply them — which is exactly the
     * point at which spending more on the piece is justified.
     */
    /*
     * Not while the opening's own deep dive is still asking.
     *
     * The dive asks every one of these questions about this exact opening, so
     * a need raised beside it researches the same thing twice — and each need
     * is a mission holding one of the grant's slots. Production, Cash Mode 1:
     * the "Access for" and "Payer for" missions of one opening held two of
     * six slots while that opening's dive ran in a third. What the dive leaves
     * blank is asked once it has settled, which is what this pass is for.
     */
    if (diveOwnsItsQuestions(opportunity)) continue;
    const unworthy = await notWorthResearching(opportunity, { now: cashNow() });
    if (unworthy) {
      /*
       * A screened-out opening is not asked its card's questions, and that is a
       * decision worth counting: each question no answer could change is
       * recorded as skipped, with why, rather than dropped without a trace.
       */
      if (unworthy.kind === 'SCREENED_OUT') {
        const skipped = evidenceCard(opportunity).fields
          .filter((one) => one.loadBearing && one.owner === 'BRAIN_RESEARCH' && one.value === null)
          .map((one) => one.key);
        await recordQuestionsSkipped({
          projectId,
          opportunityId: opportunity.id,
          fields: skipped,
          why: `No answer could change the decision: ${describeNotWorthResearching(unworthy)}.`,
        });
      }
      continue;
    }
    const card = evidenceCard(opportunity);
    const engine = cashEngineCard({ opportunity, facts: await cardFactsFor(opportunity.id) });
    /*
     * And not for an opening a published fact already rules out. Asking what
     * a closed RFP pays is the allowance spent on a question whose answer
     * cannot change the decision.
     */
    if (engine.disqualifiedBy) continue;
    const reading = cashTier({
      opportunity,
      card: engine,
      readiness: card.readiness,
      policy: await executionPolicyForProject(projectId),
    });
    /*
     * A signal is asked only the questions that could stop it being one.
     *
     * `captureMechanism` is composed from a payer, an offer and a route, so
     * those are the questions worth spending on while nothing says anybody
     * would pay us. Everything else on the card asks what a *decision* turns
     * on, and there is no decision to make about a published price list —
     * production held thirty-one of them, and asking all seven of each would
     * have been two hundred questions about what to charge for somebody
     * else's product.
     *
     * Skipping a signal *entirely* was the first version and was one bound too
     * many: it left the payer unasked, which is the single question that could
     * have moved the piece.
     */
    let asking =
      reading.tier === 'SIGNAL'
        ? card.fields.filter((one) => (CAPTURE_INPUTS as readonly string[]).includes(one.key))
        : card.fields;
    /*
     * And a signal is not asked for a payer its own fact rules out
     * (`payerQuestionUnanswerable`). The skip is recorded, and a payer question
     * already open on it is withdrawn — nothing was established, so never
     * resolved — which frees the research slot it held.
     */
    const noPayer = reading.tier === 'SIGNAL' ? signalQuestionsUnanswerable(opportunity) : null;
    if (noPayer) {
      asking = asking.filter((one) => !noPayer.fields.includes(one.key));
      const skipped = card.fields
        .filter((one) => noPayer.fields.includes(one.key) && one.value === null)
        .map((one) => one.key);
      await recordQuestionsSkipped({
        projectId,
        opportunityId: opportunity.id,
        fields: skipped,
        why: `No payer to look up, and nobody to reach: ${noPayer.why}.`,
      });
      for (const field of noPayer.fields) {
        const stale = openByKey.get(questionKey(opportunity.id, field));
        if (!stale) continue;
        const closed = await closeNeed({
          needId: stale.id,
          to: 'WITHDRAWN',
          resolution: `Not researched: ${noPayer.why}. Nothing was established, so this is withdrawn rather than resolved.`,
          actorUserId: BRAIN,
        });
        if (closed.ok) openByKey.delete(stale.requestKey!);
      }
    }

    /*
     * And no opening, at any tier, is asked for an exposure its own fact says
     * has no figure (`exposureQuestionUnanswerable`): recorded as skipped, and
     * one already open is withdrawn — never resolved, the card still reads no
     * exposure — which frees the research slot it held (field-exposure F1).
     */
    const noExposure = exposureQuestionUnanswerable(opportunity);
    if (noExposure) {
      // Recorded only where the question would have been asked: a signal never asks it (CAPTURE_INPUTS).
      const wouldAsk = asking.some((one) => one.key === 'exposure' && one.value === null);
      asking = asking.filter((one) => one.key !== 'exposure');
      if (wouldAsk) {
        await recordQuestionsSkipped({ projectId, opportunityId: opportunity.id, fields: ['exposure'], why: `No exposure to state: ${noExposure}.` });
      }
      const stale = openByKey.get(questionKey(opportunity.id, 'exposure'));
      if (stale) {
        const closed = await closeNeed({
          needId: stale.id,
          to: 'WITHDRAWN',
          resolution: `Not researched: ${noExposure}. Nothing was established, so this is withdrawn rather than resolved.`,
          actorUserId: BRAIN,
        });
        if (closed.ok) openByKey.delete(stale.requestKey!);
      }
    }

    for (const field of orderFieldsByCost(asking)) {
      if (!field.loadBearing || field.owner !== 'BRAIN_RESEARCH' || field.value !== null) continue;
      const key = questionKey(opportunity.id, field.key);
      if (keys.has(key)) continue;
      const raised = await raiseNeed({
        projectId,
        opportunityId: opportunity.id,
        actorRef: BRAIN,
        blockedAction: `${field.label} for "${opportunity.title}"`,
        whyItMatters:
          `This card cannot be tested without it, and it is a fact about the world rather than ` +
          'a decision of yours — so Brain looks it up rather than asking you.',
        recommendedPath: field.task,
        setupEffort: 'One bounded look.',
        nextStep: field.task,
        completionCondition: `The ${field.label.toLowerCase()} is recorded on this card.`,
        blocksState: 'EXECUTING',
        requestKey: key,
        /*
         * `FIELD:<card field>`: what settles this is this piece's own card
         * answering, so the key is per field and the fact it watches is per
         * piece. Supplier, cost and customer facts are card fields too
         * (`fulfillment`, `price`/`directCosts`, `payer`), so a missing one is
         * `FIELD:<that field>` here — the market-wide SUPPLIER/COST/CUSTOMER
         * kinds stay NOT_DETECTED (domain/types.ts) until a row records one.
         */
        blockerKey: parseBlockerKey(`FIELD:${field.key}`),
      });
      if (!raised.ok) continue;
      keys.add(key);
      out.push({ needId: raised.value.id, opportunityId: opportunity.id, field: field.key });
    }
  }

  /*
   * And a gap that has since been filled is settled, by whoever filled it.
   *
   * Derived from the card rather than hooked to the moment somebody typed the
   * answer, so a blank filled by a person, by a worker's accepted claim or by
   * a harvest all reach it — and so do the needs already stranded.
   */
  for (const need of open) {
    if (!need.requestKey?.startsWith('question:') || !need.opportunityId) continue;
    const opportunity = await getOpportunity(need.opportunityId);
    if (!opportunity) continue;
    /*
     * Matched by rebuilding the key, never by slicing it apart.
     *
     * Brain wrote the key from the opportunity and the field, so asking which
     * field produces this key is reading its own row back. Parsing the suffix
     * out would work today and would be wrong the first time a field name
     * carried the separator — and a need that stopped matching would sit open
     * for ever against a card that had already answered it.
     */
    const answered = evidenceCard(opportunity).fields.find(
      (one) => questionKey(need.opportunityId!, one.key) === need.requestKey,
    );
    if (!answered || answered.value === null) continue;
    await closeNeed({
      needId: need.id,
      to: 'RESOLVED',
      resolution: `The ${answered.label.toLowerCase()} is now on the card, so this is answered.`,
      actorUserId: BRAIN,
    });
  }

  return out;
}

/**
 * How many engine-field questions may be open at once across a project.
 *
 * Each becomes a research mission holding one of the grant's slots, so this is
 * concurrency rather than a quota: the next pass raises more as these settle.
 */
export const MAX_OPEN_ENGINE_QUESTIONS = 12;

/** One opening the engine-question pass may raise questions for. */
export interface QuestionCandidate {
  opportunity: Pick<CashOpportunity, 'expiresAt' | 'peakFundingCents' | 'createdAt'>;
  fields: string[];
  contribution: number | null;
}

/**
 * When a recorded window closes, in epoch ms, or null when it is unrecorded,
 * unparseable, or already inside the research runway — where no question could
 * be answered in time and the existing order is left to decide.
 */
function questionDeadline(expiresAt: string | null, now: string): number | null {
  const closes = closingInstant(expiresAt);
  if (closes === null) return null;
  if (closesWithin(expiresAt, now)) return null;
  return closes;
}

/**
 * The order engine questions are raised in, under MAX_OPEN_ENGINE_QUESTIONS.
 *
 * Production, 2026-11-12 (ORIGINATED:MISSED_OPPORTUNITY:DISCOVERED): 14 of 14
 * openings whose window ended expired while still DISCOVERED. Federal
 * solicitations carry a recorded response date, but this order never read it,
 * so a dated opening with more blanks waited behind undated ones until its
 * window shut. Earliest Deadline First goes ahead of the existing keys: a dated
 * opening before an undated one, the earlier window first. Undated openings,
 * and ties, keep the existing order — fewest blanks, largest contribution,
 * smallest capital at risk, oldest. No cap, gate or evidence bar moves.
 */
export function compareQuestionCandidates(a: QuestionCandidate, b: QuestionCandidate, now: string): number {
  const da = questionDeadline(a.opportunity.expiresAt, now);
  const db = questionDeadline(b.opportunity.expiresAt, now);
  if (da !== null || db !== null) {
    if (da === null) return 1;
    if (db === null) return -1;
    if (da !== db) return da - db;
  }
  return (
    a.fields.length - b.fields.length ||
    (b.contribution ?? -Infinity) - (a.contribution ?? -Infinity) ||
    (a.opportunity.peakFundingCents ?? Infinity) - (b.opportunity.peakFundingCents ?? Infinity) ||
    (a.opportunity.createdAt < b.opportunity.createdAt ? -1 : a.opportunity.createdAt > b.opportunity.createdAt ? 1 : 0)
  );
}

/**
 * The qualification questions only a deep dive used to ask, asked one at a
 * time once an opening's dives for this epoch are spent.
 *
 * Production, Cash Mode 1, 2026-10-20: 79 openings at CANDIDATE and none
 * QUALIFIED. The needs path above asks only the short card's column fields,
 * and the rest of the qualification set — eligibility, costs, capital, labour,
 * time to first cash, whether calling is required — has no column and was
 * answerable only by the bounded deep dive, two per change epoch. Twenty-six
 * openings had spent both and still had those blanks, so nothing could ever
 * ask again until the world changed: a bar with no way over it, which is a park
 * rather than a standard.
 *
 * The evidence bar does not move. Each question is one narrow need answered by
 * its own research mission through the same gate, and only a citable, sourced
 * claim lands on the card (`answers.ts`). `disqualifiers` is never asked here
 * (`NEED_RESEARCHABLE_ENGINE_FIELDS`).
 *
 * Ordered by the earliest recorded window first (`compareQuestionCandidates`), then by what a person would want answered first: openings nearest to
 * qualifying, then the largest published contribution per sale, then the
 * smallest capital at risk. Unknown figures sort last, never first.
 */
export async function reconcileEngineGaps(projectId: string): Promise<DiscoverableGap[]> {
  const out: DiscoverableGap[] = [];
  const mode = await getCashMode(projectId);
  if (!mode || mode.state !== 'ACTIVE') return out;
  const open = await listNeeds({ projectId, states: ['OPEN'] });
  const keys = new Set(open.map((one) => one.requestKey).filter((one): one is string => !!one));
  const engineKeys = new Set<string>(NEED_RESEARCHABLE_ENGINE_FIELDS);
  /*
   * A question answered some other way — a later dive, a person — is settled
   * from the card, so an open need never sits beside a filled field.
   */
  for (const need of open) {
    if (!need.opportunityId || !need.requestKey?.startsWith('question:')) continue;
    const field = need.requestKey.slice(need.requestKey.lastIndexOf(':') + 1);
    if (!engineKeys.has(field) || need.requestKey !== questionKey(need.opportunityId, field)) continue;
    const fact = await cardFact(need.opportunityId, field);
    if (!fact) continue;
    await closeNeed({
      needId: need.id,
      to: 'RESOLVED',
      resolution: `The ${field} is now on the card, so this is answered.`,
      actorUserId: BRAIN,
    });
    keys.delete(need.requestKey);
    need.state = 'RESOLVED';
  }
  let openEngine = open.filter(
    (one) =>
      one.state === 'OPEN' &&
      one.opportunityId &&
      one.requestKey?.startsWith('question:') &&
      engineKeys.has(one.requestKey.slice(one.requestKey.lastIndexOf(':') + 1)),
  ).length;

  type Ranked = QuestionCandidate & { opportunity: CashOpportunity };
  const candidateFor = async (opportunity: CashOpportunity): Promise<Ranked | null> => {
    if (opportunity.duplicateOfId) return null;
    if (diveOwnsItsQuestions(opportunity)) return null;
    if (await notWorthResearching(opportunity, { now: cashNow() })) return null;
    const engine = cashEngineCard({ opportunity, facts: await cardFactsFor(opportunity.id) });
    if (engine.disqualifiedBy) return null;
    // Under a SQUEEZE goal only what a responsible offer needs is asked; the sale answers the rest.
    const reading = cashTier({ opportunity, card: engine, readiness: evidenceCard(opportunity).readiness, policy: await executionPolicyForProject(projectId) });
    if (reading.tier !== 'CANDIDATE') return null;
    const fields = reading.toAdvance
      .map((one) => one.key as string)
      .filter((key) => engineKeys.has(key) && !keys.has(questionKey(opportunity.id, key)));
    if (fields.length === 0) return null;
    // Only once the deep dive cannot ask: a dive asks every one of these at once.
    if ((await whyNotDiving(opportunity)).kind !== 'EPOCH_SPENT') return null;
    const contribution =
      opportunity.priceCents !== null && opportunity.peakFundingCents !== null
        ? opportunity.priceCents - opportunity.peakFundingCents
        : null;
    // A published loss is not worth qualifying further.
    if (contribution !== null && contribution < 0) return null;
    return { opportunity, fields, contribution };
  };
  /*
   * Evidence that the question cap decided, not an assertion of it (review of
   * the EDF change, 2026-11-12): a dated opening an order could still save,
   * left waiting because every question slot is held, gets a
   * CAPACITY_DEFERRAL_EVENT row. At the cap only dated openings are examined,
   * so a full cap costs one listing and a handful of reads, not a ranking.
   */
  const deferWaiting = async (waiting: readonly CashOpportunity[]): Promise<void> => {
    const at = cashNow();
    const chosen = capacityDeferralCandidates(waiting, new Set(), at);
    if (chosen.length === 0) return;
    await recordCapacityDeferrals({
      projectId,
      lane: 'ENGINE_QUESTION',
      waiting: chosen,
      now: at,
      capacity: { openQuestions: openEngine, cap: MAX_OPEN_ENGINE_QUESTIONS },
    }).catch(() => 0);
  };
  const discovered = await listOpportunities({ projectId, states: ['DISCOVERED', 'EVIDENCE_CARD'] });
  if (openEngine >= MAX_OPEN_ENGINE_QUESTIONS) {
    const dated: CashOpportunity[] = [];
    const at = cashNow();
    for (const opportunity of capacityDeferralCandidates(discovered, new Set(), at, Number.POSITIVE_INFINITY)) {
      if (dated.length >= CAPACITY_DEFERRALS_PER_PASS) break;
      if (await candidateFor(opportunity)) dated.push(opportunity);
    }
    await deferWaiting(dated);
    return out;
  }

  const ranked: Ranked[] = [];
  for (const opportunity of discovered) {
    const candidate = await candidateFor(opportunity);
    if (candidate) ranked.push(candidate);
  }
  const rankedAt = cashNow();
  ranked.sort((a, b) => compareQuestionCandidates(a, b, rankedAt));

  for (const [index, { opportunity, fields }] of ranked.entries()) {
    const card = cashEngineCard({ opportunity, facts: await cardFactsFor(opportunity.id) });
    for (const field of fields) {
      if (openEngine >= MAX_OPEN_ENGINE_QUESTIONS) {
        const raisedHere = out.some((one) => one.opportunityId === opportunity.id);
        await deferWaiting(ranked.slice(raisedHere ? index + 1 : index).map((one) => one.opportunity));
        return out;
      }
      const entry = card.entries.find((one) => one.key === field);
      const key = questionKey(opportunity.id, field);
      const raised = await raiseNeed({
        projectId,
        opportunityId: opportunity.id,
        actorRef: BRAIN,
        blockedAction: `${entry?.label ?? field} for "${opportunity.title}"`,
        whyItMatters:
          'This opening cannot be qualified without it, its deep dives for this epoch are spent, ' +
          'and it is a fact about the world — so Brain looks it up as one narrow question.',
        recommendedPath: entry?.task ?? `Establish the ${field} from published sources.`,
        setupEffort: 'One bounded look.',
        nextStep: entry?.task ?? `Establish the ${field} from published sources.`,
        completionCondition: `The ${field} is recorded on this card.`,
        blocksState: 'EXECUTING',
        requestKey: key,
        blockerKey: parseBlockerKey(`FIELD:${field}`),
      });
      if (!raised.ok) continue;
      keys.add(key);
      openEngine += 1;
      out.push({ needId: raised.value.id, opportunityId: opportunity.id, field });
    }
  }
  return out;
}

export interface Continuation {
  needId: string;
  /** What actually happened, which is not the same fact as that it ran. */
  note: string;
  resumed: boolean;
  /** True when it will be tried again: a wait rather than an answer. */
  retry: boolean;
}

/** Needs one continuation pass takes, oldest due first (2026-11-06 82 s stalls). */
export const NEED_CONTINUATIONS_PER_PASS = 25;

export async function runNeedContinuations(
  projectId: string,
  now?: string,
): Promise<Continuation[]> {
  const out: Continuation[] = [];
  const at = now ?? new Date().toISOString();
  /*
   * Bounded per pass, and the event loop handed back between needs.
   * Production, 2026-11-06 00:36Z: this pass took every due need in the
   * project, each through `markReady`, in one stretch — event-loop stalls of
   * up to 82 s, with the dispatch tick, the factory and every pool checkout
   * behind them. The oldest due needs go first; a deferred one waits for its
   * own `continuation_not_before`, so the rest are reached on later passes.
   */
  for (const need of await needsAwaitingContinuation(projectId, at, NEED_CONTINUATIONS_PER_PASS)) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    // Claim first. The effect belongs on the far side of the compare-and-swap,
    // because two ticks reading one resolved need must produce one resumption.
    if (!(await claimNeedContinuation(need.id, at))) continue;
    const result = await continueOne(need);
    if (result.retry) {
      /*
       * Not yet, rather than never.
       *
       * The claim used to be terminal and written *before* the attempt, so a
       * refusal that was only ever going to be temporary — no commercial grant
       * yet, no free execution slot, the piece still at EVIDENCE_CARD — spent
       * the one chance the need had. The ordinary path made that the common
       * case, because a card filled by research leaves a piece short of READY.
       */
      await deferNeedContinuation({
        id: need.id,
        note: result.note,
        attempts: need.continuationAttempts + 1,
        now: at,
      });
    } else {
      await finishNeedContinuation(need.id, result.note);
    }
    out.push({ needId: need.id, note: result.note, resumed: result.resumed, retry: result.retry });
  }
  return out;
}

async function continueOne(
  need: CashNeed,
): Promise<{ note: string; resumed: boolean; retry: boolean }> {
  // A remedy a person was asked to approve (`deliverables/exceptions.ts`):
  // resolving it is the approval, and this carries the remedy out — once, as
  // the claim above guarantees, and never retried, because an effect whose
  // outcome is unknown is not repeated (§26). A withdrawal is recorded as declined.
  const { parseRemedyApprovalKey, carryOutApprovedRemedy } = await import('./deliverables/exceptions.ts');
  if (parseRemedyApprovalKey(need.requestKey)) {
    const done = await carryOutApprovedRemedy(need);
    return { note: done.note, resumed: done.ok, retry: false };
  }
  if (need.state === 'WITHDRAWN') {
    return {
      note: 'Withdrawn, so there was nothing waiting to resume.',
      resumed: false,
      retry: false,
    };
  }
  if (!need.blocksState || !need.opportunityId) {
    return { note: 'Nothing was recorded as waiting on this.', resumed: false, retry: false };
  }
  const opportunity = await getOpportunity(need.opportunityId);
  if (!opportunity) {
    return { note: 'The piece it was blocking no longer exists.', resumed: false, retry: false };
  }
  if (need.blocksState !== 'EXECUTING') {
    return {
      note: `Nothing here knows how to resume a ${need.blocksState} transition.`,
      resumed: false,
      retry: false,
    };
  }
  if (TERMINAL_STATES.has(opportunity.state)) {
    return {
      note: `The piece is ${opportunity.state.toLowerCase()}, so nothing is waiting on this.`,
      resumed: false,
      retry: false,
    };
  }
  if (opportunity.state !== 'READY' && opportunity.state !== 'DISCOVERED' &&
      opportunity.state !== 'EVIDENCE_CARD') {
    return {
      note: `The piece is ${opportunity.state.toLowerCase()}, so the transition it was blocking ` +
        'has already happened.',
      resumed: false,
      retry: false,
    };
  }

  /*
   * Resume from where the piece actually is.
   *
   * A card answered by research leaves it at `EVIDENCE_CARD`, so resuming has
   * to carry it through `markReady` first — the transition the need was
   * genuinely blocking is downstream of one the need's answer just unblocked.
   * Retrying `beginExecution` alone against an EVIDENCE_CARD piece spent the
   * continuation on a state that was never going to accept it.
   */
  if (opportunity.state !== 'READY') {
    const ready = await markReady({ opportunityId: opportunity.id, actorRef: BRAIN });
    if (!ready.ok) {
      return {
        note: `Not ready yet: ${ready.reason}`,
        resumed: false,
        retry: true,
      };
    }
  }

  /*
   * Retried, never forced.
   *
   * No `firstAction`, so this advances the piece only if something is already
   * on the record. A resolved need can unblock work and can never manufacture
   * the evidence that work began — which is the whole of what the
   * `cash_actions` correction is for, and it would be undone by a continuation
   * that supplied its own action to get the transition through.
   */
  const resumed = await beginExecution({ opportunityId: opportunity.id, actorRef: BRAIN });
  if (resumed.ok) {
    return { note: `Resumed: ${resumed.message ?? 'executing'}.`, resumed: true, retry: false };
  }

  /*
   * A refusal that names a condition somebody is about to fix is a wait.
   *
   * §27 settled the same distinction for dispatch refusals: a refusal meaning
   * "setup is missing" is not a refusal meaning "this may not happen", and
   * treating them alike destroys the work. Waiting on a grant, a slot or an
   * action is the first kind; the piece having gone somewhere else is the
   * second.
   */
  return {
    note: `Tried to resume and could not: ${resumed.reason}`,
    resumed: false,
    retry: isTemporary(resumed.reason),
  };
}

/** Opportunity states past which nothing is waiting on a need. */
const TERMINAL_STATES = new Set(['COLLECTED', 'DECLINED', 'ARCHIVED']);

/**
 * Is this refusal a condition that is expected to stop being true?
 *
 * Matched on the refusal's own shape rather than on a string a model wrote —
 * every one of these is composed by `beginExecution` from rows, and each names
 * something an authorized action resolves: granting the authority, finishing
 * something that occupies a slot, funding the account, or recording the first
 * action a person performed.
 */
export function isTemporary(reason: string): boolean {
  return (
    reason.includes('commercial authority') ||
    reason.includes('execution slots are taken') ||
    reason.includes('deployable') ||
    reason.includes('Nothing has happened on this yet')
  );
}

/**
 * Whether the opening's own deep dive is still asking its questions.
 *
 * The dive asks every card question about this exact opening, so fallback
 * research beside it buys the same answers twice and holds a mission slot to
 * do it. Parked at a person counts: answering that card resumes the dive.
 */
export function diveOwnsItsQuestions(opportunity: CashOpportunity): boolean {
  return (
    opportunity.validationState === 'PENDING' ||
    opportunity.validationState === 'RUNNING' ||
    opportunity.validationState === 'NEEDS_PERSON'
  );
}

export interface DependentWork {
  needId: string;
  candidateId: string;
}

/**
 * The question a need's research actually asks: the opening named, then the
 * one thing to establish.
 *
 * It used to be the need's `whyItMatters` and `nextStep` — *"This card cannot
 * be tested without it … Name the person or role who can approve payment."* —
 * and the compiler takes a candidate's statement as the question, so a worker
 * was asked who approves payment with no "it", no market and no opening.
 * Production, Cash Mode 1: workers refused these as unanswerable ("refers to
 * an unseen 'card', names no market") and the missions failed, each holding a
 * slot first. The opening is described in the same quoted shape the deep dive
 * uses, so nothing here is invented and the envelope reads it the same way.
 */
export function dependentQuestion(
  opportunity: CashOpportunity,
  need: Pick<CashNeed, 'nextStep'>,
): string {
  const signal = (opportunity.buyingSignal ?? opportunity.title).replace(/\s+/g, ' ').trim();
  const source = opportunity.source ? ` The source is ${opportunity.source}.` : '';
  const observed = opportunity.signalObservedAt
    ? ` It was published or observed on ${opportunity.signalObservedAt}.`
    : '';
  return (
    `${OPENING_NAMED} — "${signal}" — establish one thing from published ` +
    `sources: ${need.nextStep.trim()}${source}${observed}`
  ).trim();
}

/** The request-key prefix `requestMarketHistory` raises its needs under. */
export const MARKET_HISTORY_KEY = 'market-history:';

export { statedMarket };

/**
 * A market-history need's question, asked about the opening's market.
 *
 * Production, 2026-11 (ORIGINATED:UNMET_NEED:calibrate-the-probability-for-v-
 * from-its-market): needs raised before the producer named the stated market
 * asked research "How many bids … were made in EXPLICIT_PAID_REQUEST" — an
 * enum, not a market. The ask is rebuilt from the need's own kind (its request
 * key) and the market the opening states, through the same `historyQuestion`
 * that raises the gap: nothing in the stored prose is searched or substituted.
 * When the opening states no market there is nothing to look up, so null: the
 * launch is refused and the need stays open. Any other need, and every
 * completion condition, passes through untouched.
 */
export function marketHistoryAsk(
  opportunity: Pick<CashOpportunity, 'industry' | 'title' | 'buyingSignal'>,
  need: Pick<CashNeed, 'requestKey' | 'nextStep' | 'recommendedPath'>,
): { nextStep: string; recommendedPath: string } | null {
  const unchanged = { nextStep: need.nextStep, recommendedPath: need.recommendedPath };
  if (!need.requestKey?.startsWith(MARKET_HISTORY_KEY)) return unchanged;
  const market = statedMarket(opportunity);
  if (!market) return null;
  const kind = historyKindOf(need.requestKey);
  if (!kind) return unchanged;
  const question = historyQuestion(kind, market);
  return { nextStep: question, recommendedPath: question };
}

/**
 * Turn the questions among the open needs into real work.
 *
 * Only where the missing thing is a *question* — an unrecognised capability is
 * something to describe, an absent integration is something to set up, and
 * neither is answered by research. Captured rather than launched: the archive
 * is asked first, the judgment decides, and the standing authority decides
 * whether anything may be spent. None of those is this function's to make.
 */
export async function startDependentWork(projectId: string): Promise<DependentWork[]> {
  if (!(await getCashMode(projectId))) return [];
  const out: DependentWork[] = [];
  for (const need of await listNeeds({ projectId, states: ['OPEN'] })) {
    if (!need.opportunityId) continue;
    if (!need.requestKey?.startsWith('question:')) continue;
    /*
     * A need already asked is asked again only when its first question named
     * no opening and its research then failed — once, because the replacement
     * carries the new shape and never matches this again.
     */
    const previous = need.candidateId ? await askedWithoutTheOpening(need.candidateId) : null;
    if (need.candidateId && !previous) continue;
    const opportunity = await getOpportunity(need.opportunityId);
    if (!opportunity) continue;
    /*
     * The same two refusals the raising pass applies, at the launch.
     *
     * Raising was gated and launching was not, so a need raised before either
     * condition held still became a mission: production launched "Access for"
     * and "Payer for" an opening whose dive was parked, and "Payer for" a
     * closed RFP, into four of six slots. The need stays open; it is simply
     * not turned into work while the dive owns the question or the opening is
     * ruled out, and it launches by itself the tick that stops being true.
     */
    if (diveOwnsItsQuestions(opportunity)) continue;
    // Raised before a goal excluded it, or before it closed: never launched (2026-11-07).
    if (await notWorthResearching(opportunity, { now: cashNow() })) continue;
    if (cashEngineCard({ opportunity, facts: await cardFactsFor(opportunity.id) }).disqualifiedBy) {
      continue;
    }
    // A question the opening's own fact rules out is never launched (access-for-v).
    if (await needQuestionUnanswerable(projectId, opportunity, need)) continue;
    // Instruction fidelity (release 03): the same goal-terms check as `startNeedWork`, at this launch.
    {
      const { goalTermsRefusal } = await import('../research/researchOperation.ts');
      const byGoal = await goalTermsRefusal(opportunity);
      // Not recorded here: this pass runs every tick over the same open needs; path research and `startNeedWork`
      // record the refusal where the question is chosen and where it is launched.
      if (byGoal) continue;
    }
    const candidate = await createCandidate({
      projectId,
      visibility: 'SHARED',
      title: need.blockedAction,
      statement: dependentQuestion(opportunity, need),
    });
    const pointed = previous
      ? await replaceNeedCandidate(need.id, previous, candidate.id)
      : await setNeedCandidate(need.id, candidate.id);
    if (!pointed) continue;
    out.push({ needId: need.id, candidateId: candidate.id });
  }
  return out;
}

/** The acquiring routes that need a worker, as `needs.ts` names them. */
export type AcquiringRoute = 'INTEGRATION' | 'COMMERCIAL' | 'RESEARCH';

/**
 * What a handed-off need was given to work on (AUTO-20-2 step 5, S-0249).
 *
 * `ALLOCATED` is a real idea the research pipeline launches — captured, judged
 * and run under the standing grant exactly like `startDependentWork`'s — and
 * `reused` says it was already alive on the need. `DIVE` is the opening's own
 * deep dive, which already holds a worker on every question about it.
 * `REFUSED` names why no worker could be given: nothing is reported as handed
 * that nobody is working on.
 */
export type NeedWork =
  | { kind: 'ALLOCATED'; needId: string; candidateId: string; reused: boolean }
  | { kind: 'DIVE'; needId: string; opportunityId: string }
  | { kind: 'REFUSED'; needId: string; reason: string };

/** Whether an idea still holds, or can still be given, a worker. */
async function ideaAlive(candidateId: string): Promise<boolean> {
  const candidate = await getCandidate(candidateId);
  if (!candidate) return false;
  if (candidate.state === 'REJECTED' || candidate.state === 'PARKED' || candidate.state === 'MERGED' || candidate.state === 'DONE') return false;
  const mission = await latestMissionForCandidate(candidateId);
  return !mission || (mission.state !== 'FAILED' && mission.state !== 'CANCELLED' && mission.state !== 'DONE');
}

/**
 * What a worker is asked to establish so the need can be acquired, by the route
 * that acquires it. No vendor, method or category is named here: the need's own
 * recommended path and completion condition are the brief, and the worker finds
 * the alternatives (S-0246).
 */
export function acquisitionAsk(need: Pick<CashNeed, 'blockedAction' | 'recommendedPath' | 'nextStep' | 'completionCondition'>, route: AcquiringRoute): string {
  const settles = need.completionCondition?.trim() ? ` It is settled when: ${need.completionCondition.trim()}` : '';
  const path = need.recommendedPath.trim() ? ` The recommended way forward so far: ${need.recommendedPath.trim()}` : '';
  switch (route) {
    case 'INTEGRATION':
      return (
        `Brain cannot yet do this: ${need.blockedAction.trim()}. Find every way it could acquire the missing capability that ` +
        'already exists — an installed or public connector, API, plugin, export of the data, standard library or a provider ' +
        'granting permitted access — with each one\'s access terms, cost and setup steps from its own published documentation, ' +
        `and which one is cheapest to put in use.${path}${settles}`
      );
    case 'COMMERCIAL':
      return (
        `This is blocked on a counterparty: ${need.blockedAction.trim()}. Identify the specific organisations that could be ` +
        'that counterparty, each with its published channel for being reached, its published terms, and the evidence that it ' +
        `does this.${path}${settles}`
      );
    case 'RESEARCH':
      return `${need.nextStep.trim()}${path}${settles}`;
  }
}

/**
 * Give one handed-off need a worker through the research pipeline, the owner that
 * already turns needs into missions (`startDependentWork`). Captured rather than
 * launched, for the same reason: the archive is asked first, the judgment decides,
 * and the standing authority decides whether anything may be spent.
 *
 * Reuse first: a need whose idea is still alive keeps it; an opening whose dive is
 * asking its questions already has its worker. Idempotent: the idea is pinned to the
 * need only while the need names none, and an idea that lost that race is rejected
 * so no orphan holds a slot.
 */
export async function startNeedWork(need: CashNeed, route: AcquiringRoute): Promise<NeedWork> {
  if (need.state !== 'OPEN') return { kind: 'REFUSED', needId: need.id, reason: `the need is ${need.state}` };
  if (need.candidateId && (await ideaAlive(need.candidateId))) {
    return { kind: 'ALLOCATED', needId: need.id, candidateId: need.candidateId, reused: true };
  }
  const opportunity = need.opportunityId ? await getOpportunity(need.opportunityId) : null;
  if (need.opportunityId && !opportunity) return { kind: 'REFUSED', needId: need.id, reason: 'its opening no longer exists' };
  if (opportunity) {
    if (diveOwnsItsQuestions(opportunity)) return { kind: 'DIVE', needId: need.id, opportunityId: opportunity.id };
    const notWorth = await notWorthResearching(opportunity, { now: cashNow() });
    if (notWorth) return { kind: 'REFUSED', needId: need.id, reason: `its opening is not worth researching: ${describeNotWorthResearching(notWorth)}` };
    if (cashEngineCard({ opportunity, facts: await cardFactsFor(opportunity.id) }).disqualifiedBy) {
      return { kind: 'REFUSED', needId: need.id, reason: 'its opening is ruled out by its own card' };
    }
    const unanswerable = await needQuestionUnanswerable(need.projectId, opportunity, need);
    if (unanswerable) return { kind: 'REFUSED', needId: need.id, reason: `its question has no answer to find: ${unanswerable}` };
    // Instruction fidelity (release 03): research is launched only where a goal it serves admits the opening by its own
    // terms; unreadable terms hold the launch. The need stays open, so a corrected goal or opening launches it later.
    const { goalTermsRefusal, recordGoalTermsRefusal } = await import('../research/researchOperation.ts');
    const byGoal = await goalTermsRefusal(opportunity);
    if (byGoal) {
      await recordGoalTermsRefusal(byGoal, { projectId: need.projectId, operation: 'start_need_work', workRef: need.id });
      return { kind: 'REFUSED', needId: need.id, reason: byGoal.kind === 'HELD' ? `held: ${byGoal.reason}` : `its opening is outside the goals it serves: ${byGoal.reason}` };
    }
  }
  const asked = opportunity ? marketHistoryAsk(opportunity, need) : null;
  if (opportunity && !asked) {
    /*
     * Nothing can ever answer it, so it is withdrawn rather than refused on
     * every tick and left open with no route to settle it (reviewer finding
     * repair-open-forever-refusal). Withdrawing says the need no longer
     * applies, not that it was met: the probability stays uncalibrated, and
     * if the opening later states a market a new occurrence is raised.
     */
    const reason = 'its question has no answer to find: the opening states no market to read a bid/win record from';
    await closeNeed({
      needId: need.id,
      to: 'WITHDRAWN',
      resolution: `Withdrawn by Brain: ${reason}. A market-history need is raised again when the opening states a market.`,
      actorUserId: BRAIN,
    });
    return { kind: 'REFUSED', needId: need.id, reason: `${reason}; withdrawn` };
  }
  const ask = acquisitionAsk(asked ? { ...need, ...asked } : need, route);
  const candidate = await createCandidate({
    projectId: need.projectId,
    visibility: 'SHARED',
    title: need.blockedAction.slice(0, 200),
    statement: opportunity ? dependentQuestion(opportunity, { nextStep: ask }) : ask,
  });
  const pointed = need.candidateId
    ? await replaceNeedCandidate(need.id, need.candidateId, candidate.id)
    : await setNeedCandidate(need.id, candidate.id);
  if (pointed) return { kind: 'ALLOCATED', needId: need.id, candidateId: candidate.id, reused: false };
  // Another pass pinned an idea first: use that one and retire this copy.
  await transitionCandidate({ candidateId: candidate.id, from: 'CAPTURED', to: 'REJECTED' });
  const now = await getNeed(need.id);
  if (now?.candidateId && (await ideaAlive(now.candidateId))) {
    return { kind: 'ALLOCATED', needId: need.id, candidateId: now.candidateId, reused: true };
  }
  return { kind: 'REFUSED', needId: need.id, reason: 'the need changed while its work was being started' };
}

/** The shape every `dependentQuestion` begins with. */
const OPENING_NAMED = 'For this specific opening';

/**
 * The idea id, when that idea asked a need's question without naming the
 * opening and its research ended without an answer; otherwise null.
 */
async function askedWithoutTheOpening(candidateId: string): Promise<string | null> {
  const candidate = await getCandidate(candidateId);
  if (!candidate || candidate.statement.startsWith(OPENING_NAMED)) return null;
  const mission = await latestMissionForCandidate(candidateId);
  const failed = mission
    ? mission.state === 'FAILED' || mission.state === 'CANCELLED'
    : candidate.state === 'PARKED';
  return failed ? candidateId : null;
}

export interface AutonomousStep {
  opportunityId: string;
  did: 'MARKED_READY' | 'BEGAN_EXECUTION';
  detail: string;
}

export interface WithheldStep {
  opportunityId: string;
  /** What stopped it, in the words a person could act on. */
  because: string;
}

export interface AuthorityAdvance {
  took: AutonomousStep[];
  withheld: WithheldStep[];
}

/**
 * The commercial decisions Brain takes on its own, inside the limits a person
 * set first.
 *
 * §30 used to reserve the offer, the price, the acceptance condition and who
 * fulfils the work to the owner permanently. `proposeTerms` corrected the first
 * half of that — Brain may now *form* a view. This is the second half: a view
 * nobody ever acts on is a form somebody fills in with extra steps, and an
 * operator with high autonomy is the agreed product.
 *
 * Two decisions, and both are bounded by something the person owns rather than
 * by this function's own judgement.
 *
 *   * **Declaring a piece ready to test.** The bound is the card: `markReady`
 *     refuses while a load-bearing field is unknown, and that gate is untouched
 *     — every field it checks got there as evidence somebody sourced, a
 *     recommendation carrying its basis and uncertainty, or a person's own
 *     answer. Brain pressing the button changes who presses it, never what the
 *     button checks.
 *   * **Beginning execution.** The bound is the standing commercial grant, and
 *     the check is the same `checkCommercialAuthority` an HTTP caller goes
 *     through — the action from a closed set, the grant read live, the ceilings
 *     spent by the same compare-and-swap. There is no path here that does not
 *     go through it, which is what stops this being a second set of rules.
 *
 * **It never manufactures a capability it does not have.** Contacting a buyer
 * needs `SEND_A_MESSAGE`, which reads MISSING on this Brain because no
 * integration of that kind exists; so what actually happens today is that the
 * pieces reach READY by themselves and stop there, with the need naming the
 * missing integration already on the record. That is the honest state, and it
 * is reported as withheld rather than as done — a run that said it had
 * contacted somebody would be the one lie this section could tell that costs
 * real money.
 */
/** How many buyers one pass may write to. See the loop below. */
export const MAX_CONTACTS_PER_PASS = 3;

/**
 * The order READY pieces are reached in, under MAX_CONTACTS_PER_PASS.
 *
 * Production, 2026-11-16 (ORIGINATED:MISSED_OPPORTUNITY:CLOSING): openings
 * stayed READY until their window shut. The research orders (engine
 * questions, dives, `decisionOrder`) already took the earliest window first,
 * and a PRIORITIZE decision was recorded for them — but this loop is the one
 * consumer that moves a piece out of READY (contact, then `beginExecution`),
 * and it read neither: it ranked by goal sales order and then row age, so with
 * three contacts a pass a piece closing in two days waited behind older,
 * undated ones until it expired unpursued.
 *
 * The order takes two queues and merges them, the way `decisionOrder` does one
 * step upstream:
 *
 *   * dated pieces (a recorded window still open), a current PRIORITIZE
 *     decision first, then Earliest Deadline First, then the goal's sales
 *     order, then the order the rows came in;
 *   * undated pieces (no date, an unreadable one, or a window already closed —
 *     the loop withholds those anyway), a current PRIORITIZE decision first,
 *     then sales order, then row order.
 *
 * At each place the code screen's verdict leads: an undated piece with a
 * PRIORITIZE decision goes ahead of a dated piece without one (review finding
 * R4-F2: the date had been outranking the verdict this order is meant to
 * deliver). Otherwise the dated queue leads, except that every
 * `READY_UNDATED_RESERVED_EVERY`-th place is reserved for the next undated
 * piece while any remain — temporal isolation, the remedy for EDF under
 * overload that `decisionOrder` already applies (UNDATED_RESERVED_EVERY,
 * review finding F2). The share is sized to this cap, not to the decision
 * cap: with MAX_CONTACTS_PER_PASS contacts a pass, an undated piece holds one
 * of the places every pass reaches, so a steady supply of dated pieces can no
 * longer starve it. When either queue runs out the other fills the rest. No
 * cap, gate, grant or evidence bar moves: only which pieces the existing cap
 * reaches first. Pure and stable.
 */
export const READY_UNDATED_RESERVED_EVERY = MAX_CONTACTS_PER_PASS;

export function readyContactOrder<T extends Pick<CashOpportunity, 'id' | 'expiresAt'>>(
  pieces: readonly T[],
  ctx: { now: string; salesOrder: readonly string[]; prioritized: ReadonlySet<string> },
): T[] {
  const nowMs = Date.parse(ctx.now);
  const open = (one: T): number | null => {
    const closes = closingInstant(one.expiresAt);
    return closes !== null && closes > nowMs ? closes : null;
  };
  const rank = (id: string) => {
    const at = ctx.salesOrder.indexOf(id);
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  type Ranked = { one: T; at: number; closes: number | null; first: number };
  const ranked: Ranked[] = pieces.map((one, at) => ({ one, at, closes: open(one), first: ctx.prioritized.has(one.id) ? 0 : 1 }));
  const tail = (a: Ranked, b: Ranked) => rank(a.one.id) - rank(b.one.id) || a.at - b.at;
  const dated = ranked.filter((r) => r.closes !== null).sort((a, b) => a.first - b.first || (a.closes as number) - (b.closes as number) || tail(a, b));
  const undated = ranked.filter((r) => r.closes === null).sort((a, b) => a.first - b.first || tail(a, b));
  const out: T[] = [];
  let d = 0;
  let u = 0;
  while (d < dated.length || u < undated.length) {
    const nextDated = dated[d];
    const nextUndated = undated[u];
    const reserved = (out.length + 1) % READY_UNDATED_RESERVED_EVERY === 0;
    const verdictLeads = !!nextUndated && !!nextDated && nextUndated.first < nextDated.first;
    if (nextUndated && (!nextDated || verdictLeads || reserved)) {
      out.push(nextUndated.one);
      u += 1;
    } else {
      out.push(nextDated!.one);
      d += 1;
    }
  }
  return out;
}

export async function advanceWithinAuthority(projectId: string): Promise<AuthorityAdvance> {
  const out: AuthorityAdvance = { took: [], withheld: [] };
  const mode = await getCashMode(projectId);
  if (!mode) return out;
  let sentThisPass = 0;

  /*
   * Only while the sprint is running, and this is the one place in Cash Mode
   * where winding down stops something other than discovery.
   *
   * The rule is that the off switch ends new discovery and never a customer's
   * obligation, and every route here keeps working in all three states — a
   * person can still mark a piece ready and still execute one by hand while
   * winding down, because those are their decisions to take. What must not
   * happen is *Brain* starting a new obligation after somebody has said stop.
   * It is a skip rather than a refusal: no state moves, nothing is charged,
   * and it resumes by itself if the sprint is made active again.
   */
  if (mode.state !== 'ACTIVE') return out;

  for (const opportunity of await listOpportunities({
    projectId,
    states: ['DISCOVERED', 'EVIDENCE_CARD'],
  })) {
    // A second record of an opening is never readied or contacted on its own.
    if (opportunity.duplicateOfId) continue;
    // Asked before it is attempted: an incomplete card is the ordinary state of
    // a piece being worked on, and reporting every one of them as withheld
    // every tick would bury the ones that are actually stuck.
    if (!evidenceCard(opportunity).readiness.ready) continue;
    if (losesMoneyOnItsFigures(opportunity)) {
      out.withheld.push({ opportunityId: opportunity.id, because: LOSES_MONEY });
      continue;
    }
    const ready = await markReady({ opportunityId: opportunity.id, actorRef: BRAIN });
    if (ready.ok) {
      out.took.push({
        opportunityId: opportunity.id,
        did: 'MARKED_READY',
        detail: 'Every load-bearing field is answered, so an offer can be made on it.',
      });
    } else {
      out.withheld.push({ opportunityId: opportunity.id, because: ready.reason });
    }
  }

  /*
   * Buyers are reached in the order the project's SQUEEZE goals sell —
   * contribution to the whole goal first (`salesOrderForProject`) — so the
   * few contacts a pass may send go to the largest openings, not to whichever
   * row is oldest. Pieces no goal ranks keep their order after them.
   */
  const { salesOrderForProject } = await import('../goals/plan.ts');
  const salesOrder = salesOrderForProject(projectId);
  const { currentDecisionsForProject } = await import('../../repos/cashDecisions.ts');
  const prioritized = new Set(
    (await currentDecisionsForProject(projectId)).filter((one) => one.verdict === 'PRIORITIZE').map((one) => one.opportunityId),
  );
  const readyPieces = readyContactOrder(await listOpportunities({ projectId, states: ['READY'] }), {
    now: new Date().toISOString(),
    salesOrder,
    prioritized,
  });
  for (const opportunity of readyPieces) {
    if (opportunity.duplicateOfId) continue;
    // A piece whose own figures lose money is never contacted for, whoever marked it ready.
    if (losesMoneyOnItsFigures(opportunity)) {
      out.withheld.push({ opportunityId: opportunity.id, because: LOSES_MONEY });
      continue;
    }
    /*
     * Not after its published deadline. A piece marked ready before the date
     * passed would otherwise still get a buyer message after it — contacting
     * nobody creates no obligation, so stopping here stops no customer's work.
     */
    if (cashEngineCard({ opportunity, facts: await cardFactsFor(opportunity.id) }).disqualifiedBy?.closed) {
      out.withheld.push({
        opportunityId: opportunity.id,
        because: `Its published closing date, ${opportunity.expiresAt}, has passed, so nobody is contacted.`,
      });
      continue;
    }
    /*
     * What Brain proposes is on the ledger whether or not it is allowed to
     * send it (AUTH-34: what Brain did versus what it proposed). The drafted
     * message is recorded as a PROPOSED decision, by the digest of its exact
     * words and never their text, before the authorization is asked — so a
     * message a refusal, a missing integration or a later gate kept from being
     * sent still shows on the record as proposed. The same draft on a later
     * pass is the same row.
     */
    const draft = composeBuyerMessage(opportunity);
    if (draft.ok) {
      await checkCommercialAuthority({
        projectId,
        action: CONTACT_ACTION,
        mode: 'PROPOSE',
        opportunityId: opportunity.id,
        subjectRef: offerVersion(`${draft.to}\n${draft.subject}\n${draft.text}`),
        ...actionContext({ principal: BRAIN }),
      });
    }
    // The person's decision first, because it is the authorization and the
    // other is an operational fact: deny-by-default asks whether this may
    // happen before it asks whether it could.
    const decision = await checkCommercialAuthority({ projectId, action: CONTACT_ACTION, ...actionContext({ principal: BRAIN }) });
    if (!decision.ok) {
      out.withheld.push({
        opportunityId: opportunity.id,
        because:
          `Not authorized to ${CONTACT_ACTION}: ${decision.reason}. That is the one decision ` +
          'Brain cannot take for somebody, and nobody has been contacted.',
      });
      continue;
    }

    const reading = await readCapability(CONTACT_CAPABILITY);
    if (reading.state !== 'PRESENT') {
      out.withheld.push({
        opportunityId: opportunity.id,
        because:
          `Reaching the buyer needs ${reading.id}, which reads ${reading.state}. Brain has no ` +
          'integration of that kind, so nobody has been contacted and nothing here says one ' +
          'has. The need naming it is on the record.',
      });
      continue;
    }

    /*
     * And here is where Brain actually acts — through the machinery
     * invariants 25 and 26 require, never by writing the claim itself.
     *
     * `PRESENT` now means a real effect adapter is registered, so this is the
     * moment a messaging integration exists. What is recorded afterwards is
     * the provider's own answer: a receipt, or nothing. Unreachable on this
     * Brain today, because no adapter is registered — that is what the branch
     * above continues to report — but it is not dead code, and the
     * alternative to writing it here is a Brain that has the authorization
     * and still needs somebody to press a button the moment an integration
     * arrives.
     */
    /*
     * A buyer already reached is never reached again by the tick. This is
     * where a contact the provider confirmed lands when beginning execution
     * was refused at the moment it was recorded (`recordConfirmedEffect`):
     * the contact is history and the piece stayed READY. What is left is the
     * transition alone, retried from the action already on the record — never
     * a second send, which a fresh occurrence would otherwise be.
     */
    const contacted = await alreadyContacted(opportunity.id);
    if (contacted) {
      const began = await beginExecution({ opportunityId: opportunity.id, actorRef: BRAIN });
      if (began.ok) {
        out.took.push({
          opportunityId: opportunity.id,
          did: 'BEGAN_EXECUTION',
          detail: 'The buyer was already reached; execution began from that recorded contact.',
        });
      } else {
        out.withheld.push({
          opportunityId: opportunity.id,
          because: `The buyer was already reached, and beginning execution is refused: ${began.reason}`,
        });
      }
      continue;
    }

    /*
     * The message, composed from the card and nothing else. A card whose
     * published channel names no single address cannot be written to, and
     * that is a need with a remedy rather than a guess at an address.
     */
    const message = composeBuyerMessage(opportunity);
    if (!message.ok) {
      await raiseNeed({
        projectId: opportunity.projectId,
        opportunityId: opportunity.id,
        actorRef: BRAIN,
        blockedAction: `Write to ${opportunity.payer ?? 'the payer'} about "${opportunity.title}"`,
        whyItMatters:
          `Brain may reach this buyer and has a messaging provider, but ${message.reason}. ` +
          'Brain does not invent an address or an offer to send.',
        recommendedPath:
          'Record the single email address the buyer published, or the offer and price, on the card.',
        setupEffort: 'A minute, if the address or offer is known.',
        nextStep: `Fill ${message.missing} on the card.`,
        completionCondition: 'The card names one published email address, an offer and a price.',
        blocksState: 'EXECUTING',
        requestKey: `contact-uncomposable:${opportunity.id}:${message.missing}`,
      });
      out.withheld.push({
        opportunityId: opportunity.id,
        because: `No message was sent: ${message.reason}. An open need names what is missing.`,
      });
      continue;
    }

    /*
     * A bound on how many buyers one pass may write to. Not a quota — the next
     * pass continues — but it is what stops a portfolio that reached READY all
     * at once becoming a burst of outbound mail nobody watched leave.
     */
    if (sentThisPass >= MAX_CONTACTS_PER_PASS) {
      out.withheld.push({
        opportunityId: opportunity.id,
        because: `${MAX_CONTACTS_PER_PASS} buyers were already written to this pass; this one waits for the next.`,
      });
      continue;
    }

    /*
     * The same gate a person's press reads: nothing under way, nothing that
     * happened and is not yet recorded, no unknown waiting on a person — and
     * the retry counted the same way, so a contact a person established did
     * not happen is retried under the key that person's own press would use,
     * never the spent first one.
     */
    const gate = await sendGate(opportunity, CONTACT_ACTION);
    if (!gate.ok) {
      out.withheld.push({ opportunityId: opportunity.id, because: gate.reason });
      continue;
    }
    const { occurrence, retry } = gate.value;
    // A new key exists only because an earlier attempt at this occurrence was
    // closed as not having happened — the provider refusing outright, or a
    // person establishing it. Trying again is that person's call; the tick
    // retrying a refusal would send into the same refusal on every pass.
    // And a same-key attempt the provider refused retryably is waiting on its
    // own backoff and a person, not on the tick sending into it again.
    const refusedHere = (await commercialOperationsFor(opportunity.projectId, opportunity.id)).some(
      (one) =>
        one.action === CONTACT_ACTION &&
        one.occurrence === occurrence &&
        one.retry === retry &&
        one.operation.state === 'RESERVED' &&
        one.operation.failureCategory !== null,
    );
    if (retry > 0 || refusedHere) {
      out.withheld.push({
        opportunityId: opportunity.id,
        because: refusedHere
          ? 'The provider refused reaching the buyer and said it may be retried. Brain tries again ' +
            'only when a person asks it to, from this piece.'
          : 'An earlier attempt to reach the buyer was closed as not having happened. Brain tries ' +
            'again only when a person asks it to, from this piece.',
      });
      continue;
    }

    /*
     * The same payload a person's "have Brain do it" sends (`perform.ts`
     * `prepare`): the exact offer text and its version, so the record of what
     * reached the buyer names the words that reached them. A card whose offer
     * cannot be drafted is not contacted at all.
     */
    // S-0485: a dependency that is down or suspended, or an unsettled earlier
    // attempt, is decided before anything is sent — the same gate a press reads.
    const continuing = await continuationGate(opportunity, CONTACT_ACTION, occurrence, BRAIN);
    if (!continuing.ok) {
      out.withheld.push({ opportunityId: opportunity.id, because: continuing.reason });
      continue;
    }
    const prepared = await prepare(CONTACT_ACTION, opportunity);
    if (!prepared.ok) {
      out.withheld.push({ opportunityId: opportunity.id, because: prepared.reason });
      continue;
    }
    /*
     * Counted here, at the send, and nowhere earlier: a piece every gate above
     * held back — an unsettled attempt waiting on a person, a provider that is
     * down, a refusal waiting on a press — wrote to nobody, and charging it
     * against the pass would let held pieces starve the viable, unaffected
     * buyers behind them (S-0486). A send that throws still counts: a throw
     * is not evidence nothing left (§20).
     */
    sentThisPass += 1;
    let outcome: ExternalOutcome;
    try {
      outcome = await sendCommercialEffect({
        action: CONTACT_ACTION,
        occurrence,
        retry,
        projectId: opportunity.projectId,
        opportunityId: opportunity.id,
        payload: prepared.value.payload,
        authorityId: decision.authority!.id,
        amountCents: null,
        stateAtSend: opportunity.state,
        subjectRef: prepared.value.subjectRef,
        via: continuing.value.via,
      });
    } catch (error) {
      // A late error is not evidence nobody was contacted (invariant 26): the receipt says unknown.
      await recordEffectReceipt({ projectId: opportunity.projectId, opportunityId: opportunity.id, action: CONTACT_ACTION, decisionId: decision.decisionId, disposition: 'UNKNOWN', actorRef: BRAIN });
      out.withheld.push({
        opportunityId: opportunity.id,
        because:
          `Trying to reach ${opportunity.payer ?? 'the payer'} through ${CONTACT_CAPABILITY} ` +
          `failed: ${error instanceof Error ? error.message : String(error)}. Nothing here says ` +
          'anybody was contacted.',
      });
      continue;
    }

    /*
     * What the provider said becomes what the record says in one place
     * (`perform.ts`), shared with a person's own "have Brain do it" and with
     * a person settling an unknown — so the three cannot come to disagree.
     * UNCERTAIN raises a need naming the operation and records nothing;
     * FAILED keeps the provider's refusal on a need rather than only in this
     * report; a receipt is the only thing that begins execution.
     */
    // The decision was an authorization; what the attempt did is the effect record's to say.
    await recordEffectReceipt({
      projectId: opportunity.projectId,
      opportunityId: opportunity.id,
      action: CONTACT_ACTION,
      decisionId: decision.decisionId,
      disposition: effectDispositionOf(outcome),
      receiptRef: outcome.status === 'CONFIRMED' || outcome.status === 'RECONCILED' ? outcome.receiptRef : null,
      operationId: outcome.operation.id,
      actorRef: BRAIN,
    });
    const result = await applyEffectOutcome({
      opportunity,
      action: CONTACT_ACTION,
      occurrence,
      outcome,
      actorRef: BRAIN,
    });
    if (result.kind === 'RECORDED') {
      out.took.push({
        opportunityId: opportunity.id,
        did: 'BEGAN_EXECUTION',
        detail: result.message,
      });
    } else {
      out.withheld.push({
        opportunityId: opportunity.id,
        because:
          result.kind === 'PERFORMED_NOT_RECORDED'
            ? `The buyer was reached (reference ${result.receiptRef}) and recording it was refused: ${result.reason}`
            : result.reason,
      });
    }
  }

  return out;
}

/** One project's operating step, for the tick. */
export interface Proposed {
  opportunityId: string;
  fields: string[];
  withheld: string[];
}

/**
 * Brain's commercial view of every piece whose card it can form one about.
 *
 * The rule this replaces said the offer, the price, the acceptance condition
 * and who fulfils the work were permanently a person's — and it is right that a
 * researched answer to "what should we charge" is invented judgment wearing a
 * citation, and wrong that the conclusion is a prohibition. This is meant to be
 * an operator with high autonomy inside limits somebody set, and reserving
 * every commercial judgment to a human makes it a form to fill in.
 *
 * What keeps it honest is three things rather than a rule: every value lands as
 * a `RECOMMENDATION` and is rendered as one, a term with no stated uncertainty
 * cannot be written at all, and a field a person answered is never proposed
 * over. Nothing here touches what may be *spent* — that is the standing
 * commercial authority, and it is unchanged.
 */
export async function proposeCommercialTerms(projectId: string): Promise<Proposed[]> {
  const out: Proposed[] = [];
  for (const opportunity of await listOpportunities({
    projectId,
    states: ['DISCOVERED', 'EVIDENCE_CARD'],
  })) {
    const proposal = await proposeTerms(opportunity);
    if (proposal.terms.length === 0 && proposal.withheld.length === 0) continue;
    const fields = await applyProposal({ opportunity, proposal });
    if (fields.length === 0 && proposal.withheld.length === 0) continue;
    out.push({
      opportunityId: opportunity.id,
      fields,
      withheld: proposal.withheld.map((one) => one.field),
    });
  }
  return out;
}

/** One project's operating step, for the tick. */
export async function operate(
  projectId: string,
  now?: string,
): Promise<{
  /** Non-null exactly once per project, the pass that recorded the change. */
  reclassified: Reclassification | null;
  capabilities: CapabilityReconciliation;
  gaps: DiscoverableGap[];
  /** Field research withdrawn because no answer could make its opening executable now. */
  withdrawnResearch: string[];
  research: ResearchApplication;
  proposed: Proposed[];
  continuations: Continuation[];
  dependentWork: DependentWork[];
  /** Held-back openings sent to find a compliant position, and searches the record settled (`regulatedPositions.ts`). */
  positions?: PositionPass;
  validations: ValidationProgress;
  /**
   * Steps that threw this pass, each in its own failure domain. Empty on a
   * pass where every step ran.
   */
  failures: { step: string; error: string }[];
  /** Confirmed effects whose record this pass finished. Empty when there were none. */
  effects: ReconciledEffect[];
  authority: AuthorityAdvance;
  monetization: MonetizationPass;
  /** Invoices issued, and the provider's payment and settlement answers read back (§54). */
  invoicing: InvoicingPass;
  /** The first-dollar journey advanced from rows; absent when Cash Mode is not active here. */
  journey?: JourneyTickReport;
  /** READY_TO_TEST openings handed to the Software Factory (`factoryHandoff.ts`). */
  factory?: FactoryHandoffPass;
  /** Qualified openings made execution jobs, and live jobs kept in step (`jobPipeline.ts`). */
  jobs?: JobReconciliation | { error: string };
  /** Each due watched page's read (`feeds/watch.ts`); absent when Cash Mode is not active. */
  watchedSources?: WatchOutcome[] | { error: string };
  /** What changed and who it reconsidered (`reconsider.ts`); absent when Cash Mode is not active. */
  reconsideration?:
    | Omit<ReconsiderPass, 'readings'>
    | { error: string }
    | null;
  /** One current REJECT / HOLD / PRIORITIZE per opening per goal, from the code screen (`decisions.ts`). */
  decisions?: DecideOpeningsPass | { error: string } | { skipped: string };
  /** Reopen watches recorded on derived dead ends, and standing changes written. */
  standing?: { derived: DerivedCondition[]; changes: StandingChange[] } | { error: string } | { skipped: string };
}> {
  if (!(await getCashMode(projectId))) {
    return {
      reclassified: null,
      capabilities: { raised: [], settled: [] },
      gaps: [],
      withdrawnResearch: [],
      research: { applied: [], unanswered: [] },
      proposed: [],
      continuations: [],
      dependentWork: [],
      validations: { started: [], settled: [] },
      failures: [],
      effects: [],
      authority: { took: [], withheld: [] },
      invoicing: { issued: [], uncertain: [], failed: [], withheld: [], paid: [], settled: [], voided: [] },
      monetization: {
        pathsAdded: [],
        figuresCarried: [],
        evidenced: [],
        moved: 0,
        evaluated: 0,
        commissions: { opened: [], recorded: [], settled: [], declined: [], openNow: 0 },
      },
    };
  }
  /*
   * The order is the order the effects depend on each other in: name what is
   * missing, take back what the research established, form a view on top of
   * it, answer what has become available, then start what research can settle.
   * Each pass is idempotent on its own, so a crash between two of them resumes
   * rather than repeating.
   */
  /*
   * First, and once ever: say on the record that the work model changed.
   *
   * Ahead of everything because it is a *reading* of the portfolio as it stands
   * before this pass touches anything, and because a person who had been
   * reading `1 to act on now, 40 waiting` deserves to find out from the history
   * rather than by noticing. It archives nothing and moves nothing — see
   * `reclassify.ts`.
   */
  const reclassified = await withActivity('cash:recordWorkModelReclassification', () => recordWorkModelReclassification(projectId));
  /*
   * Then what changed in the world since the last pass, and everyone waiting
   * on it (`reconsider.ts`). Before the capability path, because it reads the
   * capability vocabulary once and hands the readings on — the capability path
   * then reads nothing itself. A failure here is its own failure domain: the
   * capability path reads the vocabulary for itself and the rest still runs.
   */
  /*
   * The watched pages first (`feeds/watch.ts`): a changed page is a
   * `source_changes` row and a re-read idea, which the reconsideration pass
   * right below consumes as its key's change. Its own failure domain: a page
   * that cannot be read is recorded on its watch and stops nothing.
   */
  let watched: WatchOutcome[] | { error: string };
  try {
    watched = await withActivity('cash:checkDueWatchedSources', () => checkDueWatchedSources(projectId));
  } catch (error) {
    watched = { error: error instanceof Error ? error.message.slice(0, 300) : 'failed' };
  }
  let reconsidered: ReconsiderPass | { error: string } | null = null;
  try {
    reconsidered = await withActivity('cash:reconsiderAffected', () => reconsiderAffected(projectId, { now }));
  } catch (error) {
    reconsidered = { error: error instanceof Error ? error.message.slice(0, 300) : 'failed' };
  }
  const capabilities = await withActivity('cash:reconcileCapabilityNeeds', () => reconcileCapabilityNeeds(
    projectId,
    reconsidered && 'readings' in reconsidered ? { readings: reconsidered.readings } : {},
  ));
  /*
   * The steps up to the deep dives, each in its own failure domain.
   *
   * They used to run as one chain inside the tick's silent `catch`, so one
   * dropped connection in any of them skipped every step after it, the deep
   * dives included, and nothing recorded why. Production, 2026-11-06
   * 01:33-04:30Z: eight eligible openings, a free slot, ticks completing, and
   * no dive started for six hours. Each step reads rows rather than the one
   * before it, so a step that threw leaves the next one correct, one tick
   * staler at worst; its failure is returned and the tick records it.
   */
  const failures: { step: string; error: string }[] = [];
  const step = async <T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await withActivity(`cash:${label}`, fn);
    } catch (error) {
      failures.push({ step: label, error: (error instanceof Error ? error.message : String(error)).slice(0, 300) });
      return fallback;
    }
  };
  const research = await step('applyResearchAnswers', () => applyResearchAnswers(projectId), { applied: [], unanswered: [] });
  const proposed = await step('proposeCommercialTerms', () => proposeCommercialTerms(projectId), []);
  /*
   * Decide every opening under every live goal before research is withdrawn or
   * launched, so the record a person reads is the one the gate acted on. Its
   * own failure domain: a decision pass that throws must not stop the rest.
   */
  let decisions: DecideOpeningsPass | { error: string } | { skipped: string };
  // A caller that supplies `now` is driving time itself (tests, replays) and is never throttled.
  if (!now && !decisionPassDue(projectId)) {
    decisions = { skipped: `the decision pass runs at most every ${DECISION_PASS_INTERVAL_MS / 60_000} minutes` };
  } else {
    try {
      decisions = await withActivity('cash:decideOpenings', () => decideOpenings(projectId, now ? { now } : {}));
    } catch (error) {
      decisions = { error: error instanceof Error ? error.message.slice(0, 300) : 'failed' };
    }
  }
  const withdrawnResearch = await step('withdrawResearchNotWorthIt', () => withdrawResearchNotWorthIt(projectId), []);
  const gaps = [
    ...(await step('reconcileDiscoverableGaps', () => reconcileDiscoverableGaps(projectId), [])),
    ...(await step('reconcileEngineGaps', () => reconcileEngineGaps(projectId), [])),
  ];
  const continuations = await step('runNeedContinuations', () => runNeedContinuations(projectId, now), []);
  const dependentWork = await step('startDependentWork', () => startDependentWork(projectId), []);
  /*
   * Every opening whose economics the role reader holds back is sent to find a compliant position
   * (S-0106: "find compliant positions (including authorized licensed partners) before counting their
   * economics"): one need and one research idea per opening, closed when its record shows the position.
   */
  const positions = await step('seekCompliantPositions', () => seekCompliantPositions(projectId), { sought: [], settled: [] } as PositionPass);
  /*
   * A position need is raised without a blocker key, and an untyped need is grouped with every other
   * by its blocked action with the quoted title erased — so fifty unrelated openings read as one
   * "missing resource" that nobody acquires. Each is given the key its own next step names: the
   * licensed partner it needs, by what the opening performs, keyed to that one opening.
   */
  await step('typeRegulatedPositionNeeds', () => typeRegulatedPositionNeeds(projectId, positions), [] as string[]);
  /*
   * And the bounded deep dive on each opening, which is where the commercial
   * questions actually get answered.
   *
   * After the needs path rather than instead of it: a need is raised for one
   * blank on one card and is answered by one narrow question, while a
   * validation qualifies a whole opening. They overlap in what they can fill,
   * and `mayReplace` decides which answer stands — by authority rather than by
   * whichever arrived last.
   */
  const validations = await step('runValidations', () => runValidations(projectId), { started: [], settled: [] });
  /*
   * Last, and that order is the point: a piece only becomes ready because the
   * research landed on its card and the proposal filled what the research could
   * not, both of which happened above. Asking first would ask about last tick's
   * card and defer every decision by one pass.
   */
  /*
   * Before Brain acts, it finishes writing down what it already did.
   *
   * A provider that confirmed an effect whose record never landed — a crash,
   * a write that failed, a grant revoked between the receipt and the record —
   * leaves a SUCCEEDED operation and no action. Recording it first is what
   * stops the pass below mistaking an unrecorded contact for an uncontacted
   * buyer. It sends nothing, and it runs in every sprint state, because
   * writing down history is not new discovery.
   */
  const recovered = await withActivity('cash:recoverAbandonedEffects', () => recoverAbandonedEffects(projectId));
  const effects = [...recovered, ...(await withActivity('cash:reconcileConfirmedEffects', () => reconcileConfirmedEffects(projectId)))];
  /*
   * Then the journey after the first action, from rows: ledger entries for
   * agreements, Brain's own fulfilment work read back, acceptance applied,
   * silence recorded, the state moved, and what finished deals taught. It
   * sends nothing.
   */
  const authority = await withActivity('cash:advanceWithinAuthority', () => advanceWithinAuthority(projectId));
  /*
   * And a READY_TO_TEST opening whose test is software goes to the Factory,
   * under the standing grant's BUILD_A_TEST. After the readiness pass above,
   * because that is what moves a piece to READY in this same pass.
   */
  // Its own failure domain: a Factory that cannot be reached must not stop
  // invoicing, the journey or the ledger below; the next pass asks again.
  const factory = await withActivity('cash:handOffReadyTests', () => handOffReadyTests(projectId)).catch(
    (error: unknown): FactoryHandoffPass => ({
      handedOff: [],
      waiting: [{ opportunityId: '', reason: error instanceof Error ? error.message.slice(0, 200) : 'failed' }],
    }),
  );
  /*
   * Invoices a person asked for, issued under QUOTE_AND_INVOICE while an
   * invoicing provider is usable, and the provider's answers about payment and
   * settlement read back into the ledger as two separate entries (§54). After
   * the contact pass because nothing here depends on it, and before the
   * journey because the journey reads money this may have just recorded.
   */
  const invoicing = await withActivity('cash:runInvoicing', () => runInvoicing(projectId, now ? new Date(now) : new Date()));
  /*
   * Buyers' replies in the owner's Instantly unibox, read onto the deals they
   * answer before the journey derives silence from contacts nobody answered
   * (§94). Read-only toward Instantly, at most every few minutes a project
   * (its unibox allows 20 requests a minute), and its own failure domain.
   */
  if (replySyncDue(projectId)) await withActivity('cash:syncInstantlyReplies', () => syncInstantlyReplies(projectId)).catch(() => null);
  const journey = await withActivity('cash:advanceJourney', () => advanceJourney(projectId, now ? new Date(now) : new Date()));
  /*
   * Then the jobs: every opening the passes above qualified, readied or took
   * into execution gets its one canonical execution job, and each live job
   * follows its opportunity's state. After the journey because the journey is
   * what moves an opportunity to DELIVERING or COLLECTED. Its own failure
   * domain: a job pass that cannot read must not stop the ledger below.
   */
  let jobs: JobReconciliation | { error: string };
  try {
    jobs = await withActivity('cash:reconcileCashJobs', () => reconcileCashJobs(projectId));
  } catch (error) {
    jobs = { error: error instanceof Error ? error.message.slice(0, 300) : 'failed' };
  }
  /*
   * And the possibility ledger, last, reading everything the passes above
   * wrote.
   *
   * Two halves with different jobs. The enumeration gives every live discovery
   * its complete space of monetization methods, idempotently, so a discovery
   * that arrived since the last pass stops being one answer to a question that
   * has dozens. The movement pass re-reads the derived ranking and records only
   * what actually moved, which is the one thing about a rank no derivation can
   * recover later.
   *
   * It is last for `advanceWithinAuthority`'s own reason: everything above it
   * changes what the ledger says, and asking first would rank last tick's
   * evidence. And it gates nothing — no pass here refuses a piece, charges an
   * attempt, starts work or spends anything.
   */
  const monetization = await withActivity('cash:runMonetizationLedger', () => runMonetizationLedger(projectId, now));
  /*
   * Last of all, the standing of every piece as the passes above left it: each
   * derived dead end is given the watch that could reopen it, and a standing
   * event is written for each piece whose standing changed — and only those.
   * Composed once and read by both. Its own failure domain, for the same reason
   * as the reconsideration pass.
   */
  let standing:
    | { derived: DerivedCondition[]; changes: StandingChange[] }
    | { error: string }
    | { skipped: string };
  try {
    if (!standingDue(projectId, now ? Date.parse(now) : Date.now(), triggeredThisTick(reconsidered))) {
      standing = { skipped: 'standing was composed recently; nothing triggered since' };
    } else {
    const standings = await withActivity('cash:projectStandings', () => projectStandings(projectId));
    const derived = await withActivity('cash:recordDerivedReopenConditions', () => recordDerivedReopenConditions(projectId, standings));
    standing = { derived, changes: await withActivity('cash:recordStandingChanges', () => recordStandingChanges(projectId, standings)) };
    }
  } catch (error) {
    standing = { error: error instanceof Error ? error.message.slice(0, 300) : 'failed' };
  }
  return {
    watchedSources: watched,
    reconsideration: reconsidered && 'readings' in reconsidered
      ? {
          changes: reconsidered.changes,
          triggered: reconsidered.triggered,
          watermarksMoved: reconsidered.watermarksMoved,
        }
      : reconsidered,
    standing,
    reclassified,
    capabilities,
    gaps,
    withdrawnResearch,
    decisions,
    research,
    proposed,
    continuations,
    dependentWork,
    positions,
    validations,
    failures,
    effects,
    authority,
    invoicing,
    monetization,
    journey,
    factory,
    jobs,
  };
}

export interface MonetizationPass {
  /** Possibilities added this pass. Empty on a pass over an unchanged project. */
  pathsAdded: string[];
  /** Paths that inherited a figure from the discovery their method stood for. */
  figuresCarried: string[];
  /** Possibilities a source named that the method table would not have produced. */
  evidenced: string[];
  /** Positions that changed. A ledger nothing moved in records nothing. */
  moved: number;
  evaluated: number;
  /** The questions Brain asked about a possibility this pass, and what came back. */
  commissions: CommissionPass;
}

/**
 * The monetization ledger is history and a reading — it gates nothing — and at
 * ~8 000 possibilities it is the largest synchronous derivation on the tick:
 * production, 2026-10-31, stalled the event loop 11.5 s with this pass the only
 * cash work in flight (`stalls in cash:runMonetizationLedger`). A position
 * recorded ten minutes late describes the same movement, so on the production
 * path it runs at most once per interval per project. A caller that supplies
 * `now` drives time itself and is never throttled.
 */
export const MONETIZATION_PASS_INTERVAL_MS = 10 * 60_000;
const lastMonetizationPass = new Map<string, number>();
function monetizationPassDue(projectId: string): boolean {
  const at = Date.now();
  const last = lastMonetizationPass.get(projectId);
  if (last !== undefined && at - last < MONETIZATION_PASS_INTERVAL_MS) return false;
  lastMonetizationPass.set(projectId, at);
  return true;
}

async function runMonetizationLedger(
  projectId: string,
  now?: string,
): Promise<MonetizationPass> {
  if (!now && !monetizationPassDue(projectId)) {
    return {
      pathsAdded: [],
      figuresCarried: [],
      evidenced: [],
      moved: 0,
      evaluated: 0,
      commissions: { opened: [], recorded: [], settled: [], declined: [], openNow: 0 },
    };
  }
  const enumerated = await enumeratePossibilities(projectId);

  /*
   * Ask and settle *before* the positions are recorded, so a movement this
   * pass's own answer caused is the movement that gets written down.
   *
   * `recordMovements` appends a snapshot only where the derived position
   * differs from the last recorded one, and it is what makes "why did this
   * move" answerable at all. Running it first would record the ledger as it
   * was before the answer landed, and the movement the answer caused would be
   * attributed to whatever happened next — §33's *the evidence was right and
   * the sentence about it was wrong*, at a rank history.
   *
   * `runCommissions` composes nothing of its own: it takes the ledger read
   * here, so the snapshot the allocator decided against and the snapshot a
   * reader sees are one object rather than two that could disagree.
   */
  const at = now ?? new Date().toISOString();
  const ledger = await composeLedger({ projectId, now: at });
  const commissions = await runCommissions({ projectId, ledger, now: at });
  /*
   * Recompose only when the commissions wrote something the ledger reads.
   * Their only such write is a filed answer (a path fact); opening, settling
   * and abandoning touch `monetization_commissions`, which `composeLedger`
   * does not read. Composing an identical ledger twice a tick was measured
   * load and changed no movement.
   */
  const movements = await recordMovements({
    projectId,
    now: at,
    ledger: commissions.recorded.length === 0 ? ledger : undefined,
  });
  return {
    pathsAdded: enumerated.added.flatMap((one) => one.pathIds),
    figuresCarried: enumerated.carried.map((one) => one.pathId),
    evidenced: enumerated.evidenced,
    moved: movements.movements.length,
    evaluated: movements.evaluated,
    commissions,
  };
}

export type { CashOpportunity };

/**
 * The standing pass reads every opportunity in the project (one dive check per
 * piece), so on the 30-second Russell tick it is the one remaining full read of
 * the portfolio. Standing is history, not a control: nothing waits on it, and
 * a standing event written five minutes late describes the same change. So it
 * runs at most every `BRAIN_STANDING_INTERVAL_MS` per project (default five
 * minutes, §61), and at once on any tick whose reconsideration pass triggered
 * something, because that is exactly when standing moved.
 */
const standingRanAt = new Map<string, number>();

function standingDue(projectId: string, nowMs: number, triggered: boolean): boolean {
  const interval = Number(process.env['BRAIN_STANDING_INTERVAL_MS'] ?? 5 * 60_000);
  const last = standingRanAt.get(projectId);
  const due = triggered || !Number.isFinite(interval) || interval <= 0 || last === undefined ||
    nowMs - last >= interval || nowMs < last;
  if (due) standingRanAt.set(projectId, nowMs);
  return due;
}

function triggeredThisTick(reconsidered: unknown): boolean {
  if (!reconsidered || typeof reconsidered !== 'object' || !('triggered' in reconsidered)) return false;
  const triggered = (reconsidered as { triggered: unknown }).triggered;
  return Array.isArray(triggered) ? triggered.length > 0 : Boolean(triggered);
}


/** Replies are read at most this often per project; the unibox allows 20 requests a minute. */
export const REPLY_SYNC_EVERY_MS = 5 * 60_000;
const lastReplySync = new Map<string, number>();
function replySyncDue(projectId: string, now = Date.now()): boolean {
  if (now - (lastReplySync.get(projectId) ?? 0) < REPLY_SYNC_EVERY_MS) return false;
  lastReplySync.set(projectId, now);
  return true;
}

/**
 * The blocker key of one held-back opening's position need. Pure; exported for tests.
 *
 * The need's own next step is "name an authorized licensed partner and agree a contract", which is a
 * supplier the piece lacks (`SUPPLIER`, routed to the commercial workflow, never to a person). The key is
 * the opening's own: its completion condition is that *this* opening's record shows a compliant position,
 * which turns on its product, its location and a contract in place for it (`assessRole`), and a published
 * practice is not an executed contract. Two openings performing the same activity can still differ in all
 * three, so sharing an activity is not sharing a resource, and a key built from the activity alone would
 * let the self-model group them as one acquisition that "serves all of them" — the same false shared
 * resource this key exists to dissolve. The activities stay in the key so a reader can see what kind of
 * partner it names; the opening id makes it one need's, and no group of two can form from it.
 *
 * All of that is for a *regulated* opening. One that performs no recognised regulated activity is held
 * back for a different reason: it is UNKNOWN, because no finding yet says what it performs (or that it
 * performs nothing regulated), and the funnel will not count its settled cash until one does. Nothing in
 * its record says it needs a licensed partner, so it is never keyed as needing one. What it lacks is
 * information about this one opening, so its key is `EVIDENCE:` named by the need's own request key (the
 * precedent in services/quant/needs.ts): routed to research, and unique to the opening.
 */
export function regulatedPositionBlockerKey(opportunityId: string, activities: readonly RegulatedActivity[]): BlockerKey | null {
  if (activities.length === 0) return parseBlockerKey(`EVIDENCE:${positionNeedKey(opportunityId)}`);
  return parseBlockerKey(`SUPPLIER:licensed-partner/${[...new Set(activities)].sort().join('+')}@${opportunityId}`);
}

/**
 * Give every open position need this pass sought, and that has no key yet, its typed blocker key.
 * Idempotent: a key once written is never replaced, and a need that already has one is not read.
 * Returns the ids of the needs keyed this pass.
 */
export async function typeRegulatedPositionNeeds(projectId: string, pass: PositionPass): Promise<string[]> {
  const sought = pass.sought.filter((one) => one.needId);
  if (sought.length === 0) return [];
  const open = await listNeeds({ projectId, states: ['OPEN'] });
  const unkeyed = new Map(open.filter((need) => !need.blockerKey).map((need) => [need.id, need]));
  const keyed: string[] = [];
  for (const one of sought) {
    const need = unkeyed.get(one.needId!);
    if (!need) continue;
    const assessment = await assessOpportunityRole({ projectId, opportunityId: one.opportunityId });
    const key = regulatedPositionBlockerKey(one.opportunityId, assessment.activities);
    if (key && (await setNeedBlockerKeyIfUnset(need.id, key))) keyed.push(need.id);
  }
  return keyed;
}
