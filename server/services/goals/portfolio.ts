/**
 * The goal's combined plan, from the quant engine (§79).
 *
 * The scenario sweep asks "if a strategy offered to N buyers and some share
 * agreed, what would settle?" — N is a choice and the share is a range, so it
 * can say what a plan *needs* but never how many sales the market would
 * actually give. The owner's assignment of 2026-11-03 asked for the second:
 * Brain's own engine estimating reachable demand, acquisition, conversion,
 * volume, price, costs, cash timing and downside, and the combined chance of
 * reaching the target with the dependencies between sources counted.
 *
 * So, world by world, each opening's demand is built from its inputs:
 *
 *   prospects contacted = the operation's outreach per day (a capacity every
 *                         opening shares) × its share of it × the days left to
 *                         sell before its cash could no longer settle in time
 *   interested          ~ Poisson(contacted × reply rate)
 *   deals               ~ Binomial(interested, close rate), capped by the
 *                         deals the market can take (`buyerVolume`)
 *   cash                = deals × price (+ money a buyer already agreed)
 *   spend               = deals × direct cost
 *
 * where every rate is the quant engine's estimate from verified research — a
 * published reply or close rate on an opening's card, discounted for how its
 * population differs (`quant/knowledge.ts`) — or Brain's own measured outcomes,
 * or, where nothing bears on it, the bounds the plan already sweeps.
 *
 * `quant/portfolio.ts` then searches the combinations: an opening is offered at
 * a quarter, half or all of the shared outreach, the shares may not exceed the
 * whole, openings that sell through that shared outreach fail together through
 * one risk factor, money tied up is recycled only as cash settles, a world whose
 * spending breaks the ceiling does not count, and only cash settled by the
 * deadline counts. Its answer is a probability only when every input rests on
 * evidence; otherwise it is coverage of the tested conditions and says so —
 * and says which inputs keep it from being one.
 */
import { allocationReading, allocationSummary, allocatorExcluded } from './allocationReading.ts';
import { evaluateCombination, MIN_EVIDENCE_SAMPLE, optimizePortfolio, type Activity, type Assurance, type LimitingInput, type ParameterReach, type PortfolioProblem, type PortfolioReading, type Safeguard, type SafeguardEffect } from '../quant/portfolio.ts';
import { createHash } from 'node:crypto';
import { inverseNormal, makeRng } from '../scenario/random.ts';
import { isEstablished } from './reasoning/rank.ts';
import { cachedCashKnowledge, type CashKnowledge } from '../quant/knowledge.ts';
import { acquireMarketHistory, historyEvidence, type MarketHistory } from '../quant/history.ts';
import type { ModelInput, ModelledOpportunity } from '../cash/goalScenario.ts';
import { costedDeals } from '../cash/towardTarget.ts';
import { admissionLacks, admissionSentence, buyerGroupTwins } from './legAdmission.ts';
import { contactsWithin } from '../cash/volume.ts';
import { AFTER_DELIVERY_TERMS, modelledTiming, PREPAID_TERMS } from '../cash/paymentTiming.ts';
import { MIN_SHARE_WORTH_RESEARCHING } from './materiality.ts';
import { assessOutreachRecord, type EvidenceAssessment, type OutreachCampaignRecord } from './evidenceAuthority.ts';
import {
  addAction,
  addMoneyRoute,
  addNode,
  addRelation,
  createGraph,
  currentClaim,
  declareType,
  derive,
  expandToFixpoint,
  fullAccount,
  linkGraphs,
  makeFigure,
  passVolume,
  readMoneyRoute,
  recordClaim,
  trace as traceGraph,
  unknownFigure,
  type ChainReading,
  type ChainStage,
  type CausalGraph,
  type Figure,
  type FigureStatus,
  type MoneyRoute,
  type MoneyRouteReading,
  type OperationalAction,
  type SharedDependency,
} from '../quant/graph.ts';
import { decompose, type Subproblem } from '../quant/decompose.ts';

export const PORTFOLIO_WORLDS = 2_000;
/** The shares of the shared outreach an opening may be given. */
export const OUTREACH_SHARES = [0.25, 0.5, 1] as const;
/**
 * How strongly openings selling through the same outreach move together. A
 * declared assumption, not a measurement: a bad sending week or a cold season
 * hits every line that shares the mailbox. It is stated on the reading.
 */
export const SHARED_OUTREACH_CORRELATION = 0.5;
/**
 * Prospects one online operation can contact a day when nobody has said: one
 * to two warmed mailboxes. Bounds only — the reading cannot be a probability
 * until a person states the real figure on the goal (`resources`).
 */
export const CONTACTS_PER_DAY_BOUNDS = { low: 10, high: 60 } as const;

/**
 * An opening as a reconstructed strategy holds it (§99): the card's own
 * inputs, plus what a costed move added. None of these exist on a card read
 * from the database; each is set only by an operator in `reconstruction.ts`.
 */
export type PlannedOpening = ModelledOpportunity & {
  /** Exact revision's scheduled contacting days; distinct from payment delay. */
  fixedContactDays?: number;
  /**
   * The most deals the goal's stake can carry (`stakeCycles`): the lots the
   * capital ceiling holds at once, times the cycles its days to cash fit in
   * the window. Set by the portfolio, never on a card.
   */
  stakeDeals?: number;
  /** A deposit at signing: this share of the price (assumed) arrives `days` after the sale; the balance keeps the opening's own timing. */
  deposit?: { low: number; high: number; days: number };
  /**
   * The market its deals come from. A channel or partner clone sells into its
   * original's market: their deals together never exceed one draw of its volume.
   */
  marketKey?: string;
  /** It sells only once a purchase made after proof has been made (`GateInput.id`). */
  gate?: string;
  /** What reconstruction did to its terms: the unit price as a multiple of the card's, and its one transaction shape. */
  terms?: { priceFactor: number; shape: string | null; units: number };
  /**
   * Accepted, sourced answers to the restructuring questions this goal asked
   * about this opening (`restructureEvidenceOf`, portfolioNeeds.ts): what a
   * held-out opening is re-read on (§93). Never a guess: absent, nothing is
   * restructured (invariant 39).
   */
  restructureEvidence?: readonly RestructureEvidence[];
};

/** A purchase made after proof (§99 Q-7): bought in a world only once cash has come back and the first weekly tranche fits. */
export interface GateInput {
  id: string;
  /** The day proof is read and the first tranche is paid. */
  day: number;
  /** The first week's payment: at most the per-week limit. */
  tranche: number;
  /** Everything it costs, paid only in the worlds where it is bought. */
  cost: number;
  /** For bought sending capacity: the outreach a day once it is bought (instead of the shared figure). */
  contactsPerDay?: ModelInput;
}

export interface Spread {
  p10: number;
  p50: number;
  p90: number;
}

export interface DemandEstimate {
  opportunityId: string;
  title: string;
  repeatable: boolean;
  /**
   * Prospects contacted inside the window, with all of the shared outreach —
   * counting only contacts whose cash can settle before the deadline, so a
   * repeatable play whose money settles too late contacts nobody.
   */
  contacted: Spread;
  /**
   * Why a repeatable play counts no contact in any world, when that is because
   * its money settles too late rather than because outreach is missing
   * (production 2026-11-21, arr_6b722dfcb622: "contacted p50 0" read as no
   * outreach a day). Absent otherwise.
   */
  noContactBecause?: string;
  interested: Spread;
  deals: Spread;
  revenue: Spread;
  spend: Spread;
  days: Spread;
  price: Spread;
  respond: Spread;
  close: Spread;
  /** Money tied up when it starts. */
  capitalAtStart: number;
  /** The money the model holds it ties up, before any limit truncates it (`capitalHeldOf`); null when it holds no figure. */
  capitalHeld?: { low: number; high: number; own: boolean } | null;
  /** What the model holds one deal costs directly (`costHeldOf`); null when it holds no figure. */
  costHeld?: { low: number; high: number; own: boolean } | null;
  /** The cash structure that carries a held figure over a limit (`BUYER_FUNDED`), when one does. */
  cashStructure?: string | null;
  /**
   * Why it is held out of every combination although not refused: an estimate
   * the model holds breaks a limit and no cash structure carries it
   * (NO_FAVOURABLE_UNKNOWN). It is read, and researched, but is never a member.
   */
  heldOut?: string | null;
  /**
   * For a held-out opening: the restructurings that could bring it within the
   * limit it breaks, each as the question that would establish it, or why none
   * is asked (`restructuringOf`, §93). The goal tick sends them
   * (`sendPortfolioNeeds`).
   */
  restructure?: Restructuring | null;
  /** Every input rests on evidence or on this Brain's own measurements. */
  justified: boolean;
  /** Each input that does not, by name. */
  unestablished: string[];
  /** What each input rests on, in the one representation links and assurance both read (Q2-1). */
  inputs?: Array<{ name: string } & InputEvidence>;
  /** Why it cannot be part of any combination, when it cannot. */
  refused: string | null;
}

export interface PortfolioMember {
  opportunityId: string;
  title: string;
  /** Share of the shared outreach; null for a one-off that needs none. */
  share: number | null;
}

export interface PortfolioCombination {
  members: PortfolioMember[];
  /** Share of worlds reaching the target in time and inside the spending ceiling. */
  reach: number;
  settledP10: number;
  settledP50: number;
  settledP90: number;
  /** Share of worlds in which a member could not start for want of capital. */
  capitalShort: number;
  overSpend: number;
  /** Median cash kept: settled less direct costs and what was committed. */
  keptP50?: number;
  /** Median deals closed. */
  dealsP50?: number;
}

/** What the owner's own sends measured, and the interval it puts on a cold-outreach reply rate (§92). */
export interface MeasuredRatesReading {
  sent: number;
  replies: number;
  opportunities: number;
  bounced: number;
  low: number;
  high: number;
  /** What the record may say about this plan (§99), and why. */
  assessment: EvidenceAssessment;
  /** How it was used: binding the estimate, moving its floor, or only as the as-is floor reading. */
  applied: 'BINDS' | 'FLOOR_OF_RANGE' | 'AS_IS_FLOOR_ONLY';
  /** The plan if the new implementation performs no better than the record: never the plan's own reading. */
  asIs?: { reach: number; settledP10: number; settledP50: number; settledP90: number } | null;
}

export interface GoalPortfolio {
  /** PROBABILITY only when every input of every member rests on evidence. */
  basis: 'PROBABILITY' | 'COVERAGE';
  /** Worlds each combination was evaluated over: the sample a reach's interval is read from. */
  worlds: number;
  best: PortfolioCombination | null;
  /**
   * The strongest feasible combination whose members all have an established
   * price, searched on the same worlds as `best` (`best` itself when it is
   * one; null when none runs). Absent on a portfolio read before it existed.
   */
  pricedBest?: PortfolioCombination | null;
  /**
   * The assurance of `pricedBest` itself, from the same search run over priced members alone (challenge included).
   * Present only when `best` counts a member whose price nobody established and the priced search found exactly
   * `pricedBest`: the plan judges the priced combination it holds on this, never on `best`'s assurance.
   */
  pricedAssurance?: Assurance | null;
  /** `pricedBest`'s own basis, read as `basis` is for `best`; present beside `pricedAssurance`. */
  pricedBasis?: 'PROBABILITY' | 'COVERAGE';
  alternatives: PortfolioCombination[];
  demand: DemandEstimate[];
  limits: {
    target: number;
    deadlineDays: number;
    startingCapital: number | null;
    perArrangement: number | null;
    /** The money the goal may tie up in all, as the owner set it (before anything was committed). */
    capitalCeiling?: number | null;
    spendCeiling: number | null;
    contactsPerDay: { value: number | null; low: number; high: number; source: string };
    correlation: number;
  };
  /**
   * What the best combination's reach may be called, from the quant engine's
   * one judgment of it (`quant/portfolio.ts` `assess`): at least 90% only when
   * the lower bound over the smallest real sample behind any member clears it,
   * a defensible range when it does not, and "calibration unavailable" when an
   * input is unvalidated or states no sample. `basis` says whether the inputs
   * are evidence; this says what the number may claim (§95). Null when nothing
   * was searched.
   */
  assurance?: Assurance | null;
  /** The measured change to the downside of each candidate control, over the same worlds as the best combination. */
  safeguards?: SafeguardEffect[];
  /**
   * Each modelled opening's market history, acquired from the project's
   * research and outcomes (CAUSAL-14-7): bid/win record, transaction counts,
   * actual prices and spreads, their sources, and what is still to research.
   */
  marketHistory?: MarketHistory[];
  /**
   * The causal graph of the combination, built from this Brain's own rows
   * (CAUSAL-14-1..4): one graph per opening in it, the route to its money, the
   * volume passed through every bottleneck, and what is shared between them.
   */
  causal?: PortfolioCausal | null;
  /** What keeps the reading from being a probability, or the target from being reached. */
  missing: string[];
  searched: number;
  /** The measured reply interval cold-outreach openings were sampled in, when one was passed. */
  measuredRates?: MeasuredRatesReading | null;
  /**
   * The buyer populations whose constructed designs were kept out of this
   * reading because nothing prices them (`selectEstimatedArrangements`): what
   * the plan could not establish, sent to research by the goal tick
   * (`sendPortfolioNeeds`). Most designs first.
   */
  unpriced?: UnpricedPopulation[];
  /**
   * Marginal allocation over the same openings (`allocationReading.ts`, research-system §9): how far each is worth
   * taking, single against combined, the uncovered remainder and the research that would cover it. Absent on a
   * portfolio read before it existed.
   */
  allocation?: Record<string, unknown> | null;
}

/**
 * One buyer population every refused-for-price design over it shares: a price
 * filed for these buyers prices each of those designs at once, so it is asked
 * once per population, not once per design.
 */
export interface UnpricedPopulation {
  /** The population's ref (`ConstructedArrangement.demand.ref`). */
  population: string;
  /** The buyers as the construction names them. */
  buyer: string;
  /** Designs over these buyers refused for want of a price in this reading. */
  designs: number;
  /** The design the question is asked about: the constructor's first-ranked of them. */
  arrangementKey: string;
  label: string;
  /** The construction's own one-figure price question for that design, declaring the fact it files (`nextInputQuestion`). */
  question: string;
}

/**
 * What one input of an opening rests on (Q2-1, 2026-11-14): the single
 * representation the plan's chain links (`goals/plan.ts`) and the assurance
 * both read, so an input can no longer pass its link in one shape and fail
 * the probability in another.
 *
 *   FACT              a stated term or a sourced count (a price, a cost, a
 *                     volume from a register): no parameter to redraw
 *   HISTORICAL        this Brain's own measured outcomes
 *   DIRECT            sized evidence about this exact population
 *   COMPARABLE        sized evidence from other populations; it establishes
 *                     a link only from two or more independent *sized* ones
 *   COMPONENT         rebuilt from parts that are all evidence
 *   SINGLE_COMPARABLE one other population: bounds only
 *   UNSIZED           published figures nobody stated a sample for, or a
 *                     fixed behavioural rate with no sample: bounds only
 *   BOUNDS            a published range of a term, swept
 *   MECHANISM, ASSUMED, UNKNOWN never establish anything
 */
export type InputTier = 'CONTESTED' | 'FACT' | 'HISTORICAL' | 'DIRECT' | 'COMPARABLE' | 'COMPONENT' | 'SINGLE_COMPARABLE' | 'UNSIZED' | 'BOUNDS' | 'MECHANISM' | 'ASSUMED' | 'UNKNOWN';

export interface InputEvidence {
  tier: InputTier;
  /** What its distribution is worth in events; null for a fact or when nothing states it. */
  events: number | null;
  populations: number;
  sizedPopulations: number;
  /** May it establish its link of the causal chain? */
  establishes: boolean;
  /** Does it carry an evidenced distribution the assurance can redraw from? */
  drawable: boolean;
  /** Why a probability resting on it cannot be verified, when it cannot. */
  unverifiable: string | null;
  /** The research that would make it establish (or narrow it), when it does not. */
  need: string | null;
}

/** The behavioural rates: the inputs a probability claim's sample is counted on. */
export const BEHAVIOURAL_RATES: ReadonlySet<keyof ModelledOpportunity> = new Set(['respond', 'close']);

const LABEL: Partial<Record<keyof ModelledOpportunity, string>> = {
  price: 'price',
  daysToCash: 'days to usable cash',
  respond: 'reply rate',
  close: 'close rate',
  directCost: 'direct cost',
  volume: 'deals the market can take',
  capital: 'money tied up',
};

export function inputEvidence(input: ModelInput, field: keyof ModelledOpportunity): InputEvidence {
  const label = LABEL[field] ?? String(field);
  const rate = BEHAVIOURAL_RATES.has(field);
  const none = { events: null, populations: 0, sizedPopulations: 0, drawable: false } as const;
  const evidenced = input.provenance === 'EVIDENCE' || input.provenance === 'HISTORICAL';
  /*
   * A broker's or referrer's price is the commission it keeps (`commissionRevenue`).
   * When nothing filed states that share, the commission is the unknown the plan
   * must ask for — not the buyer's price, which a sourced figure may already state.
   */
  if (input.takeShare && !input.takeShare.established) {
    const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
    return {
      tier: 'ASSUMED',
      ...none,
      establishes: false,
      unverifiable: `${label} is a commission nobody has established (swept ${pct(input.takeShare.low)}–${pct(input.takeShare.high)} of the buyer's price)`,
      need: `commission rate: nobody has established what share of the buyer's price a broker or referrer keeps here — find the commission or referral fee suppliers of this work publish, pay or accept, with its source`,
    };
  }
  if (input.value !== null) {
    if (!evidenced) return { tier: 'ASSUMED', ...none, establishes: false, unverifiable: `${label} is assumed (${input.provenance.toLowerCase()})`, need: `${label}: nobody has measured it — find a sized published figure or measure it` };
    // Agreements per contact already include replying: an identity, not a rate.
    if (field === 'respond' && input.value === 1 && input.provenance === 'HISTORICAL') return { tier: 'FACT', ...none, establishes: true, unverifiable: null, need: null };
    if (rate) {
      return {
        tier: 'UNSIZED',
        ...none,
        establishes: input.provenance === 'HISTORICAL',
        unverifiable: `${label} is a fixed figure with no stated sample, so its uncertainty is unknown`,
        need: `${label}: state the sample behind the figure (how many were asked, how many agreed), or acquire the market's historical record of it (bid/win or transaction counts)`,
      };
    }
    return { tier: 'FACT', ...none, establishes: true, unverifiable: null, need: null };
  }
  const inferred = input.inferred;
  const d = input.distribution;
  if (inferred?.contested) {
    // Sources that contradict each other are a question for research, never a number to rest a link on (L-1).
    return {
      tier: 'CONTESTED',
      events: 0,
      populations: inferred.populations ?? inferred.observations,
      sizedPopulations: inferred.sizedPopulations ?? 0,
      drawable: false,
      establishes: false,
      unverifiable: `${label} is contested: ${inferred.contested}`,
      need: `${label}: resolve the contradiction (${inferred.contested}) — find which definition or population each source measured, or a third independent sized source`,
    };
  }
  if (input.provenance === 'HISTORICAL') {
    if (d && d.kind === 'EMPIRICAL' && inferred) {
      const events = inferred.events ?? null;
      return { tier: 'HISTORICAL', events, populations: 1, sizedPopulations: 1, drawable: true, establishes: true, unverifiable: events === null ? `${label} states no sample in events` : null, need: null };
    }
    return {
      tier: 'HISTORICAL',
      ...none,
      establishes: true,
      unverifiable: `${label} is measured on this Brain but carried as bounds, without the counts it was measured on`,
      need: `${label}: carry this Brain's measured count (successes out of trials) as a distribution`,
    };
  }
  if (inferred && inferred.justified && d && d.kind !== 'RANGE') {
    const events = inferred.events ?? null;
    const populations = inferred.populations ?? inferred.observations;
    const sized = inferred.sizedPopulations ?? 0;
    const tier = inferred.tier as InputTier;
    const enoughPopulations = tier === 'DIRECT' || tier === 'COMPONENT' || sized >= 2;
    const enoughEvents = !rate || (events !== null && events >= MIN_EVIDENCE_SAMPLE);
    const establishes = (tier === 'DIRECT' || tier === 'COMPARABLE' || tier === 'COMPONENT') && enoughPopulations && enoughEvents;
    return {
      tier,
      events,
      populations,
      sizedPopulations: sized,
      drawable: true,
      establishes,
      unverifiable: establishes ? null : !enoughPopulations ? `${label} rests on ${sized} independent sized population(s); two are needed before transferred evidence is a distribution` : `${label} is worth ${events ?? 'an unstated number of'} events, under ${MIN_EVIDENCE_SAMPLE}`,
      need: establishes ? null : !enoughPopulations ? `${label}: find another independent population with a stated sample (how many were asked, how many agreed) for this mechanism, or measure it directly` : `${label}: a direct measurement or more independent sized populations (it is worth ${events ?? 0} events)`,
    };
  }
  if (inferred) {
    const populations = inferred.populations ?? inferred.observations;
    const sized = inferred.sizedPopulations ?? 0;
    const tier: InputTier =
      inferred.tier === 'COMPARABLE' && populations <= 1 ? 'SINGLE_COMPARABLE' : (inferred.tier === 'COMPARABLE' || inferred.tier === 'DIRECT') && sized === 0 ? 'UNSIZED' : inferred.tier === 'COMPONENT' ? 'MECHANISM' : (inferred.tier as InputTier);
    const need =
      tier === 'SINGLE_COMPARABLE'
        ? `${label}: one comparable population only — find a second independent population with a stated sample, or measure it directly`
        : tier === 'UNSIZED'
          ? `${label}: only published figures with no stated sample — find the sample behind them (x of N), or an independent sized study`
          : tier === 'MECHANISM'
            ? `${label}: only evidence from other transaction types or unevidenced parts — find a sized measurement for this mechanism`
            : `${label}: nobody has measured it — find a sized published figure`;
    return { tier, events: 0, populations, sizedPopulations: sized, drawable: false, establishes: false, unverifiable: `${label} is bounds only (${tier.toLowerCase().replace('_', ' ')})`, need };
  }
  if (input.provenance === 'EVIDENCE') return { tier: 'BOUNDS', ...none, establishes: false, unverifiable: `${label} is a published range, swept`, need: `${label}: one figure buyers are shown to pay or a sized distribution` };
  return {
    tier: input.provenance === 'ASSUMPTION' || input.provenance === 'HYPOTHETICAL' ? 'ASSUMED' : 'UNKNOWN',
    ...none,
    establishes: false,
    unverifiable: `${label} is not established`,
    need: `${label}: nobody has measured it — find a sized published figure or measure it`,
  };
}

/** The inputs an opening's samples are drawn from. */
function drawnFields(one: ModelledOpportunity): Array<keyof ModelledOpportunity> {
  return one.repeatable ? INPUT_NAMES.map(([key]) => key) : ['price', 'daysToCash', 'close', 'directCost'];
}

/**
 * The evidence behind one opening's samples, in events: the weakest
 * behavioural rate it draws (Q2-2, 2026-11-14). Before, it was the number of
 * studies an input was rebuilt from, so three comparables of 200 contacts
 * each read as "3" and never passed. A fact (a stated term, a sourced count)
 * is not drawn and does not bound it; a behavioural rate nobody sized states
 * no sample, so the whole is unstated (invariant 39: never read as large).
 * Magnitudes (days, costs) carry their uncertainty in their own redrawn
 * parameters and in `unverifiableOf`, not in a count.
 */
export function sampleSizeOf(one: ModelledOpportunity): number | undefined {
  if (one.agreedValue > 0) {
    // Money a buyer already agreed still draws whether, and when, it settles:
    // a signed contract is not settled cash, and the counterparty paying (or
    // defaulting) is behaviour measured on a sample, never a certainty. Only
    // a reconstructed record of real collections states that sample; a fixed
    // days-to-cash term says when payment is due, not that it arrives, so it
    // calibrates nothing (invariant 39).
    const days = one.daysToCash;
    // A record of collections is a magnitude: one event per collection it measured.
    return days.inferred ? (days.inferred.events ?? days.inferred.observations) : undefined;
  }
  let n = Number.POSITIVE_INFINITY;
  for (const key of drawnFields(one)) {
    const input = one[key] as ModelInput;
    const ev = inputEvidence(input, key);
    if (ev.tier === 'FACT') continue;
    if (BEHAVIOURAL_RATES.has(key)) {
      if (ev.events === null) return undefined;
      n = Math.min(n, ev.events);
    } else if (!ev.drawable) return undefined;
  }
  return n;
}

/** The research that would make each unverifiable input verifiable, by name. */
export function needsOf(one: ModelledOpportunity): string[] {
  const fields = one.agreedValue > 0 ? (['daysToCash'] as Array<keyof ModelledOpportunity>) : drawnFields(one);
  return fields.map((key) => inputEvidence(one[key] as ModelInput, key)).filter((ev) => ev.tier !== 'FACT' && (!ev.establishes || ev.unverifiable) && ev.need).map((ev) => ev.need!);
}

/** Why a probability resting on this opening's inputs cannot be verified, by name; empty when it can. */
export function unverifiableOf(one: ModelledOpportunity): string[] {
  const fields = one.agreedValue > 0 ? (['daysToCash'] as Array<keyof ModelledOpportunity>) : drawnFields(one);
  return fields.map((key) => inputEvidence(one[key] as ModelInput, key)).filter((ev) => ev.tier !== 'FACT' && (!ev.establishes || ev.unverifiable)).map((ev) => ev.unverifiable ?? 'an input does not establish its link');
}

/**
 * The controls whose effect on the downside is measured against the best
 * combination, derived from the goal's own structure rather than from a list
 * of businesses: openings that share one outreach could be split onto
 * independent channels; money the ceiling allows beyond what may be tied up
 * before proof could be held back for contingency; and cash collected up front
 * (prepayment) halves the days to usable cash. Each is a question the engine
 * answers over identical worlds — none is assumed to help.
 */
export function candidateSafeguards(activities: readonly Activity[], startingCapital: number | null, capitalCeiling: number | null): Safeguard[] {
  const out: Safeguard[] = [];
  const shared = activities.filter((a) => a.riskGroup === 'shared-outreach').map((a) => a.key);
  if (new Set(shared.map((k) => k.split('@')[0])).size >= 2) {
    out.push({ key: 'independent-outreach-channels', kind: 'INDEPENDENT_CHANNEL', decorrelate: shared });
  }
  if (startingCapital !== null && capitalCeiling !== null && capitalCeiling > startingCapital) {
    out.push({ key: 'contingency-reserve', kind: 'CONTINGENCY', capitalBonus: capitalCeiling - startingCapital });
  }
  const slow = activities.filter((a) => a.days.some((d) => d > 0)).map((a) => a.key);
  if (slow.length > 0) out.push({ key: 'prepayment-terms', kind: 'FASTER_CASH_CYCLE', daysFactor: { activities: slow, factor: 0.5 } });
  return out;
}

/** Whether an input may be read as a distribution of the world rather than a range swept. */
export function established(input: ModelInput): boolean {
  if (input.provenance !== 'EVIDENCE' && input.provenance !== 'HISTORICAL') return false;
  return input.value !== null || (input.distribution !== undefined && input.distribution.kind !== 'RANGE');
}

/**
 * Invariant 39 in valuation (E4a, 2026-11-20): an input nobody has
 * established (`isEstablished`: no figure, no EVIDENCE or HISTORICAL
 * provenance, no justified inference) is never read more favourably than the
 * same input known at its range's centre. Each world reads it at the less
 * favourable of its swept draw and that centre (a draw on the favourable side
 * of the centre is held at the centre), so in every world the unknown reads at
 * or below both what knowing the centre would and what the plain sweep did:
 * no outcome the engine computes (each monotone in the input) can be raised by
 * not knowing it, and none is raised against the sweep it replaces. It is the
 * least pessimistic reading with both guarantees (the pointwise minimum of the
 * two). Sampling the whole range uniformly let an unknown pay wherever reach
 * is convex in it (a one-off whose price clears the target only at its top).
 * One draw a world is kept, so the random streams of everything else are
 * untouched, and the spread below the centre is still read as sensitivity.
 * Which end is unfavourable is the field's: LOW for price, close, reply rate
 * and volume; HIGH for direct cost and days to cash (capital is never drawn:
 * `capitalAtStart` already reads an unknown at its top). The outreach a day is
 * not a fact about the market but the owner's own sending, bounded by the
 * accounts they hold (§94): it is swept, and a plan that needs its top says so
 * (`unestablished`: "outreach a day").
 * Established inputs — EVIDENCE or HISTORICAL distributions, ranges included —
 * are drawn from their own distribution, unfolded.
 */
export type Unfavourable = 'LOW' | 'HIGH';

function centreOf(input: ModelInput): number | null {
  const d = input.distribution;
  if (d) {
    if (d.kind === 'RANGE' || d.kind === 'TRIANGULAR' || d.kind === 'NORMAL') return (d.min + d.max) / 2;
    if (d.kind === 'EMPIRICAL' && d.values.length > 0) return (Math.min(...d.values) + Math.max(...d.values)) / 2;
    if (d.kind === 'FIXED') return null;
  }
  const low = input.low ?? input.high;
  const high = input.high ?? input.low;
  return low === null || low === undefined || high === null || high === undefined ? null : (low + high) / 2;
}

/**
 * The point an unestablished input is held no better than: its swept range's
 * centre, or — when the input carries a reconstruction (`inferred`) whose
 * evidenced range ends on the unfavourable side of that centre — the end of
 * that range: its p90 for a price, close, reply rate or volume, its p10 for a
 * cost or a delay (§77). Production goal wst_7b4fcbb5f2384f31b6c3,
 * 2026-11-24: a design its pathway priced at $75 (the reconstruction's p10,
 * p50 and p90 alike) was swept over a range widened for an unbridged
 * transfer, whose arithmetic centre is $111, so the simulation sold it at
 * $111 beside the $75 every other line printed — a price above anything the
 * evidence showed, counted as money. Widening a range for what nobody has
 * bridged adds uncertainty on the unfavourable side; it never sells above the
 * evidenced range. Pure.
 */
export function heldCentreOf(input: ModelInput, unfavourable: Unfavourable): number | null {
  const c = centreOf(input);
  const end = unfavourable === 'LOW' ? input.inferred?.p90 : input.inferred?.p10;
  if (c === null || typeof end !== 'number' || !Number.isFinite(end)) return c;
  // An evidenced range wholly outside the swept one describes another unit than the one drawn: the range's centre stands.
  const d = input.distribution;
  const low = d && (d.kind === 'RANGE' || d.kind === 'TRIANGULAR' || d.kind === 'NORMAL') ? d.min : (input.low ?? null);
  const high = d && (d.kind === 'RANGE' || d.kind === 'TRIANGULAR' || d.kind === 'NORMAL') ? d.max : (input.high ?? null);
  if (low === null || high === null || end < low || end > high) return c;
  return unfavourable === 'LOW' ? Math.min(c, end) : Math.max(c, end);
}

/** One draw of an input, from its own distribution or its swept range; an unestablished one held no better than its range's centre (see `Unfavourable`). */
export function sampler(input: ModelInput, rng: () => number, unfavourable?: Unfavourable): () => number {
  const draw = drawOf(input, rng);
  if (!unfavourable || isEstablished(input)) return draw;
  const c = heldCentreOf(input, unfavourable);
  if (c === null) return draw;
  return unfavourable === 'LOW'
    ? () => {
        const x = draw();
        return x > c ? c : x;
      }
    : () => {
        const x = draw();
        return x < c ? c : x;
      };
}

/** The sampled inputs whose unfavourable end the sampler knows, as `drawDemandWorlds` reads them. */
export const FLOORED_INPUTS: ReadonlyArray<readonly ['price' | 'daysToCash' | 'respond' | 'close' | 'directCost' | 'volume', Unfavourable]> = [
  ['price', 'LOW'],
  ['daysToCash', 'HIGH'],
  ['respond', 'LOW'],
  ['close', 'LOW'],
  ['directCost', 'HIGH'],
  ['volume', 'LOW'],
];

/**
 * An unestablished input pinned at the unfavourable end of its swept range (the
 * floor the pathway's low corner reads it at); null when it is established — it is
 * then drawn from its own distribution — or has no range to read an end from. Pure.
 */
export function atFloor(input: ModelInput, unfavourable: Unfavourable): ModelInput | null {
  if (isEstablished(input)) return null;
  const d = input.distribution;
  const spread = d && (d.kind === 'RANGE' || d.kind === 'TRIANGULAR' || d.kind === 'NORMAL') ? { low: d.min, high: d.max } : d && d.kind === 'EMPIRICAL' && d.values.length > 0 ? { low: Math.min(...d.values), high: Math.max(...d.values) } : null;
  const end = unfavourable === 'LOW' ? (spread?.low ?? input.low ?? input.high) : (spread?.high ?? input.high ?? input.low);
  if (end === null || end === undefined || !Number.isFinite(end)) return null;
  const { distribution: _swept, ...rest } = input;
  return { ...rest, value: end, low: end, high: end };
}

/**
 * An opening with every unestablished sampled input at its floor (`atFloor`), or
 * null when none is unestablished. The outreach a day is not one of them: it is the
 * owner's own sending, swept (see `Unfavourable`). Pure.
 */
export function openingAtFloor(one: PlannedOpening): PlannedOpening | null {
  let out: PlannedOpening | null = null;
  for (const [field, unfavourable] of FLOORED_INPUTS) {
    const floor = atFloor(one[field], unfavourable);
    if (floor) out = { ...(out ?? one), [field]: floor };
  }
  return out;
}

function drawOf(input: ModelInput, rng: () => number): () => number {
  if (input.value !== null) {
    const v = input.value;
    return () => v;
  }
  const d = input.distribution;
  if (d) {
    switch (d.kind) {
      case 'FIXED':
        return () => d.value;
      case 'EMPIRICAL':
        if (d.values.length > 0) return () => d.values[Math.min(d.values.length - 1, Math.floor(rng() * d.values.length))]!;
        break;
      case 'RANGE':
        return () => d.min + rng() * (d.max - d.min);
      case 'TRIANGULAR':
        return () => {
          const u = rng();
          const c = (d.mode - d.min) / Math.max(1e-12, d.max - d.min);
          return u < c ? d.min + Math.sqrt(u * (d.max - d.min) * (d.mode - d.min)) : d.max - Math.sqrt((1 - u) * (d.max - d.min) * (d.max - d.mode));
        };
      case 'NORMAL':
        return () => {
          const z = Math.sqrt(-2 * Math.log(Math.max(1e-12, rng()))) * Math.cos(2 * Math.PI * rng());
          return Math.min(d.max, Math.max(d.min, d.mean + d.sd * z));
        };
      default:
        break;
    }
  }
  const low = input.low ?? input.high ?? 0;
  const high = input.high ?? low;
  return () => low + rng() * (high - low);
}

function poisson(mean: number, rng: () => number): number {
  if (!(mean > 0)) return 0;
  if (mean < 30) {
    const limit = Math.exp(-mean);
    let k = 0;
    let p = rng();
    while (p > limit) {
      k += 1;
      p *= rng();
    }
    return k;
  }
  const z = Math.sqrt(-2 * Math.log(Math.max(1e-12, rng()))) * Math.cos(2 * Math.PI * rng());
  return Math.max(0, Math.round(mean + Math.sqrt(mean) * z));
}

function binomial(n: number, p: number, rng: () => number): number {
  if (n <= 0 || p <= 0) return 0;
  if (p >= 1) return n;
  if (n <= 400) {
    let k = 0;
    for (let i = 0; i < n; i++) if (rng() < p) k += 1;
    return k;
  }
  const z = Math.sqrt(-2 * Math.log(Math.max(1e-12, rng()))) * Math.cos(2 * Math.PI * rng());
  return Math.min(n, Math.max(0, Math.round(n * p + Math.sqrt(n * p * (1 - p)) * z)));
}

/**
 * Quantiles of a sample array, held per array: an opening's demand arrays are
 * the demand cache's own (`demandWorlds`), so across a reconstruction's
 * evaluations each is sorted once rather than once an evaluation. The arrays
 * are only read; each reader gets its own copy of the quantiles.
 */
const spreadCache = new WeakMap<readonly number[], Spread>();
function spread(values: number[]): Spread {
  let held = spreadCache.get(values);
  if (!held) {
    const sorted = [...values].sort((a, b) => a - b);
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
    held = { p10: q(0.1), p50: q(0.5), p90: q(0.9) };
    spreadCache.set(values, held);
  }
  return { ...held };
}

/**
 * Prospects a day, as the goal's owner stated them in the goal's resources
 * ("40 emails a day", "60 contacts per day"), or null when nobody has.
 */
export function statedContactsPerDay(resources: string | null): number | null {
  if (!resources) return null;
  const match = /(\d{1,5})\s+(?:cold\s+)?(?:emails?|contacts?|messages?|prospects?|touches|outreach(?:es)?)\s+(?:a|per|each)\s+day\b/i.exec(resources);
  if (!match) return null;
  const n = Number.parseInt(match[1]!, 10);
  return n > 0 ? n : null;
}

export interface Worlds {
  cash: number[];
  /** A deposit's part of the cash, at its own day; absent without a deposit. */
  early?: { cash: number[]; days: number[] };
  /** The deals the market could take in each world (the cap applied). */
  volume: number[];
  days: number[];
  spend: number[];
  contacted: number[];
  interested: number[];
  deals: number[];
  price: number[];
  respond: number[];
  close: number[];
}

/** Two-sided 90% Wilson score interval. */
const Z90 = 1.6449;
function wilson90(successes: number, trials: number): { low: number; high: number } {
  if (trials <= 0) return { low: 0, high: 1 };
  const p = successes / trials;
  const denom = 1 + (Z90 * Z90) / trials;
  const centre = p + (Z90 * Z90) / (2 * trials);
  const margin = Z90 * Math.sqrt((p * (1 - p)) / trials + (Z90 * Z90) / (4 * trials * trials));
  return { low: Math.max(0, (centre - margin) / denom), high: Math.min(1, (centre + margin) / denom) };
}

/**
 * The interval the owner's own sends put on a cold-outreach reply rate: from
 * the lower bound of opportunities per send to the upper bound of unique
 * replies per send, each at 90%. Null when nothing was sent.
 */
export function measuredReplyInterval(rates: { sent: number; replies: number; opportunities: number }): { low: number; high: number } | null {
  if (!(rates.sent > 0)) return null;
  const low = wilson90(Math.min(rates.opportunities, rates.sent), rates.sent).low;
  const high = wilson90(Math.min(rates.replies, rates.sent), rates.sent).high;
  return low <= high ? { low, high } : { low: high, high: low };
}

/**
 * An opening that sells through the shared cold outreach has its reply rate
 * sampled inside the measured interval. A card's own rate (published or
 * measured) survives only where it lies inside that interval; otherwise the
 * observed figure wins over the estimate (§92). A rate of exactly one is a
 * per-contact agreement measurement that already contains replying, so it is
 * not a reply rate and is left alone.
 */
export function withMeasuredReply<T extends ModelledOpportunity>(one: T, rates: Pick<MeasuredRatesReading, 'low' | 'high' | 'sent' | 'replies' | 'opportunities' | 'bounced'>, mode: 'BINDS' | 'FLOOR_OF_RANGE' = 'BINDS'): T {
  if (!one.repeatable || one.agreedValue > 0 || one.channel) return one;
  const own = one.respond;
  if (own.value === 1 && own.provenance === 'HISTORICAL') return one;
  const ownLow = own.value ?? own.low ?? own.inferred?.p10 ?? null;
  const ownHigh = own.value ?? own.high ?? own.inferred?.p90 ?? null;
  if (ownLow !== null && ownHigh !== null && ownLow >= rates.low - 1e-12 && ownHigh <= rates.high + 1e-12) return one;
  const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
  if (mode === 'FLOOR_OF_RANGE') {
    // A comparable record on a sound list moves an unknown's floor; a card's own rate stands.
    if (own.value !== null || own.provenance === 'EVIDENCE' || own.provenance === 'HISTORICAL') return one;
    const high = Math.max(ownHigh ?? rates.high, rates.high);
    return { ...one, respond: { ...own, low: Math.min(rates.low, high), high, note: `${own.note}${own.note ? '; ' : ''}floor from a comparable measured record (${rates.replies} replies on ${rates.sent} sends)` } };
  }
  /*
   * A record whose authority is TRANSFERABLE (§99) is this Brain's own
   * measurement of this outreach (Q2-4, 2026-11-14): HISTORICAL, drawn from
   * its posterior. Before, it was relabelled UNKNOWN and swept, so the best
   * evidence a plan can have read as no evidence at all.
   */
  return {
    ...one,
    respond: {
      ...measuredRateInput({ trials: rates.sent, low: Math.min(rates.opportunities, rates.sent), high: Math.min(rates.replies, rates.sent) }),
      low: rates.low,
      high: rates.high,
      source: { kind: 'OTHER', ref: 'instantly:analytics' },
      note: `measured on the owner's own sends: ${rates.replies} unique replies and ${rates.opportunities} opportunities from ${rates.sent} emails (${rates.bounced} bounced); drawn from the posterior between ${pct(rates.low)} and ${pct(rates.high)}`,
    },
  };
}

/**
 * A rate this Brain measured, as an input drawn from its posterior: an equal
 * mixture of Beta(low + ½, trials − low + ½) and Beta(high + ½, trials − high
 * + ½), so a definition that could count either (an opportunity or any reply)
 * keeps both, read through the logit-normal approximation the pooling uses.
 * Its sample is the trials it was measured on. Exported so every path that
 * holds a measured count (the reply record, a lesson's agreements) gives it
 * the same shape.
 */
export function measuredRateInput(count: { trials: number; low: number; high: number }): ModelInput {
  const quantiles: number[] = [];
  const GRID = 200;
  for (const successes of [count.low, count.high]) {
    const p = (successes + 0.5) / (count.trials + 1);
    const y = Math.log(p / (1 - p));
    const sd = Math.sqrt(1 / ((count.trials + 1) * p * (1 - p)));
    for (let i = 0; i < GRID; i++) {
      const z = inverseNormal((i + 0.5) / GRID);
      quantiles.push(1 / (1 + Math.exp(-(y + sd * z))));
    }
  }
  quantiles.sort((a, b) => a - b);
  const values: number[] = [];
  for (let i = 0; i < 101; i++) values.push(quantiles[Math.min(quantiles.length - 1, Math.floor(((i + 0.5) / 101) * quantiles.length))]!);
  const at = (q: number) => values[Math.min(values.length - 1, Math.floor(q * values.length))]!;
  return {
    value: null,
    low: at(0.05),
    high: at(0.95),
    provenance: 'HISTORICAL',
    source: null,
    note: `measured on this Brain: ${count.low}–${count.high} of ${count.trials}`,
    distribution: { kind: 'EMPIRICAL', values },
    inferred: { tier: 'DIRECT', justified: true, p10: at(0.1), p50: at(0.5), p90: at(0.9), observations: 1, events: count.trials, populations: 1, sizedPopulations: 1 },
  };
}

/**
 * Worlds the per-opening draw cache may hold at once, summed over its entries
 * (about 100 bytes a world across a reading's arrays, so about 20 MB). A
 * reconstruction's evaluations differ from each other in the few openings a
 * move touched (lens P, 2026-11-14: each of ~200 evaluations re-drew every
 * opening's worlds, 13% of a cold plan read), so the bound only has to hold a
 * few evaluations' worth; the pool's worker heap is capped at 384 MB.
 */
export const DEMAND_CACHE_WORLDS = 200_000;
const demandCache = new Map<string, Worlds>();
let demandCached = 0;
const drawn = (x: ModelInput) => [x.value, x.low, x.high, x.distribution ?? null];

/**
 * One opening's demand and cash, world by world, at one share of the shared outreach.
 *
 * Pure in exactly the inputs its key names — the opening's index (its random
 * stream), the six sampled inputs as `sampler` reads them, how it sells
 * (repeatable, agreed money, deposit, payment terms), the share, the window,
 * the outreach a day, the worlds and the seed — so a reading is reused across
 * evaluations instead of re-drawn, and is identical to the one it replaces.
 * The returned arrays are shared: callers read them and never write them.
 */
export function demandWorlds(one: PlannedOpening, share: number, daysLeft: number, contactsPerDay: ModelInput, worlds: number, seed: number): Worlds {
  const key = JSON.stringify([
    one.index, one.repeatable, one.agreedValue, one.deposit ?? null, one.opportunity.paymentTerms ?? null, one.stakeDeals ?? null, one.fixedContactDays ?? null, one.population ?? null,
    drawn(one.price), drawn(one.daysToCash), drawn(one.respond), drawn(one.close), drawn(one.directCost), drawn(one.volume),
    share, daysLeft, drawn(contactsPerDay), worlds, seed,
  ]);
  const hit = demandCache.get(key);
  if (hit) {
    // Most recently used last: eviction takes the oldest first.
    demandCache.delete(key);
    demandCache.set(key, hit);
    return hit;
  }
  const fresh = drawDemandWorlds(one, share, daysLeft, contactsPerDay, worlds, seed);
  if (worlds <= DEMAND_CACHE_WORLDS) {
    demandCache.set(key, fresh);
    demandCached += worlds;
    for (const [k, v] of demandCache) {
      if (demandCached <= DEMAND_CACHE_WORLDS) break;
      demandCache.delete(k);
      demandCached -= v.cash.length;
    }
  }
  return fresh;
}

function drawDemandWorlds(one: PlannedOpening, share: number, daysLeft: number, contactsPerDay: ModelInput, worlds: number, seed: number): Worlds {
  const rng = makeRng(seed, one.index * 97 + Math.round(share * 100));
  const draw = {
    price: sampler(one.price, rng, 'LOW'),
    days: sampler(one.daysToCash, rng, 'HIGH'),
    respond: sampler(one.respond, rng, 'LOW'),
    close: sampler(one.close, rng, 'LOW'),
    cost: sampler(one.directCost, rng, 'HIGH'),
    volume: sampler(one.volume, rng, 'LOW'),
    perDay: sampler(contactsPerDay, rng),
  };
  // A deposit's share is its own draw, so an opening without one reads exactly as it did.
  const deposit = one.deposit && one.repeatable && one.agreedValue === 0 ? one.deposit : null;
  // A single sale (agreed money or a one-off) paid in stated tranches: what is due before the balance arrives early.
  const schedule = !deposit && (one.agreedValue > 0 || !one.repeatable) ? paymentSchedule(one.opportunity.paymentTerms ?? null, one.deposit?.days ?? 0) : null;
  const depositRng = deposit ? makeRng(seed, one.index * 97 + Math.round(share * 100) + 7919) : null;
  // The first of this opening-and-share's per-world count streams (see the repeatable branch).
  const countBase = (one.index * 97 + Math.round(share * 100)) * 1_048_576;
  const out: Worlds = { cash: [], days: [], spend: [], contacted: [], interested: [], deals: [], price: [], respond: [], close: [], volume: [], ...(deposit || schedule ? { early: { cash: [], days: [] } } : {}) };
  for (let i = 0; i < worlds; i++) {
    const price = Math.max(0, draw.price());
    const days = Math.max(0, draw.days());
    const respond = Math.min(1, Math.max(0, draw.respond()));
    const close = Math.min(1, Math.max(0, draw.close()));
    const cost = Math.max(0, draw.cost());
    let contacted: number;
    let interested: number;
    let deals: number;
    let volume = Number.POSITIVE_INFINITY;
    let early = 0;
    let earlyDays = 0;
    let balanceDeals: number;
    if (one.agreedValue > 0) {
      // Money a buyer already agreed to needs no prospecting.
      contacted = 0;
      interested = 0;
      deals = 0;
      balanceDeals = 0;
    } else if (!one.repeatable) {
      // A one-off is one named buyer, who asked: the question is only whether they choose us.
      contacted = 1;
      interested = 1;
      deals = rng() < close ? 1 : 0;
      balanceDeals = deals;
    } else {
      // Only prospects contacted early enough for their cash to settle in time count.
      const sellingDays = one.fixedContactDays ?? Math.max(0, daysLeft - days);
      // With a deposit, a sale made later still pays its deposit in time; its balance does not.
      earlyDays = deposit ? Math.min(days, deposit.days) : 0;
      const depositDays = deposit ? Math.max(0, daysLeft - earlyDays) : sellingDays;
      // A counted market holds only so many buyers to ask (`contactsWithin`): its deals are a share of them, never all of them.
      contacted = contactsWithin(one, Math.floor(Math.max(0, draw.perDay()) * share * depositDays));
      volume = Math.max(0, Math.floor(draw.volume()));
      /*
       * Who replies and who buys are counted on the world's own streams (common
       * random numbers, 2026-11-20): how many uniforms a count consumes depends
       * on the inputs (one per trial), and on the opening's shared stream a
       * slower days to cash shifted every later world's draws, so two readings
       * of one opening that differ in one input read different worlds. Each
       * world's inputs are drawn from the opening's stream a fixed number of
       * times, and its counts from streams of its own, so a world with fewer
       * contacts counts fewer replies from the same uniforms.
       */
      const stream = (lane: number) => makeRng((seed ^ 0x5bd1e995) >>> 0, ((countBase + i) * 2 + lane) >>> 0);
      // A fixed execution schedule names a finite set of distinct prospects.
      // Unlike the legacy Poisson search approximation, it cannot create more replies than contacts.
      interested = one.fixedContactDays !== undefined ? binomial(contacted, respond, stream(0)) : poisson(contacted * respond, stream(0));
      const won = binomial(interested, close, stream(1));
      deals = Math.min(won, volume, one.stakeDeals ?? Number.POSITIVE_INFINITY);
      balanceDeals = deposit ? (depositDays > 0 ? (deals * sellingDays) / depositDays : 0) : deals;
      if (deposit) {
        const paid = deposit.low + depositRng!() * (deposit.high - deposit.low);
        early = paid * deals * price;
        balanceDeals *= 1 - paid;
      }
    }
    if (schedule) {
      const sold = one.agreedValue > 0 ? one.agreedValue : balanceDeals * price;
      early = sold * schedule.share;
      earlyDays = schedule.day;
      out.cash.push(sold - early);
    } else
    out.cash.push(one.agreedValue + balanceDeals * price);
    if (out.early) {
      out.early.cash.push(early);
      out.early.days.push(earlyDays);
    }
    out.days.push(days);
    // Agreed deals are work still to deliver: their direct cost is spent too (`costedDeals`, the engine's and the gate's one rule).
    out.spend.push((one.agreedValue > 0 ? costedDeals(deals, one) : deals) * cost);
    out.contacted.push(contacted);
    out.interested.push(interested);
    out.deals.push(deals);
    out.price.push(price);
    out.respond.push(respond);
    out.close.push(close);
    out.volume.push(volume);
  }
  return out;
}

/** Shares of the price the stated terms pay before the balance, merged at the latest such day (conservative). */
export function paymentSchedule(terms: string | null, signingDay: number): { share: number; day: number } | null {
  if (!terms) return null;
  let share = 0;
  let day = 0;
  for (const part of terms.split(/[,;]|\band\b/i)) {
    const pct = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(part);
    if (!pct) continue;
    const at = /\bday\s*(\d{1,4})\b/i.exec(part);
    if (at) { share += Number(pct[1]) / 100; day = Math.max(day, Number(at[1])); continue; }
    if (/\b(at|on) (signing|order|booking)|\bdeposit\b|up-?front|in advance/i.test(part) && !/\bbalance\b|net\s*\d/i.test(part)) { share += Number(pct[1]) / 100; day = Math.max(day, signingDay); }
  }
  return share > 0 && share <= 1 ? { share, day } : null;
}

/**
 * Whether the opening's own evidence states the money it ties up: a figure on
 * its card, or an inference from its own facts alone (DIRECT). An inference
 * pooled from other openings — even of its own mechanism — is not (F6). Pure.
 */
export function capitalOwnEvidence(one: ModelledOpportunity): boolean {
  if (one.capital.value !== null) return true;
  return one.capital.inferred?.justified === true && one.capital.inferred.tier === 'DIRECT';
}

/**
 * How a goal's stake carries a capital-using repeatable line (rehearsal,
 * 2026-11-18: "Turn $10,000 into $100,000" never put the $10,000 to work).
 * The line's own evidence says what one deal ties up; the ceiling holds
 * `lots` of them at once, and each lot comes back with its cash after the
 * line's days to cash, so the window fits `cycles` turns. The line may sell at
 * most `lots × cycles` deals, ties up the lots at its start, and the direct
 * cost of every later turn is paid from the turn before it — the owner's
 * money at risk is the lots, which the starting capital already holds it to,
 * never the gross cost of goods recycled through it (the same reason a cost a
 * buyer's prepayment funds is exempt from the spending ceiling, §99). Null
 * when the stake cannot hold one lot, nothing about the line is established, or
 * its deal is not the lot it ties up.
 *
 * E1a (2026-11-20): recycling is a way of financing the line, and it may
 * never sell less than the line's other financing would. Two consequences:
 *  - the line is recycled only where its deal *is* the lot (the cost at its
 *    lowest is at least the outlay, and at its highest no more than it): a
 *    line whose cost exceeds its lot still spends the excess each deal
 *    (charged to the ceiling, not recycled), and a cap without the recycling
 *    was only a restriction that vanished when the outlay rose past the cost
 *    — more money per deal, more deals;
 *  - its deals are never capped below what the spending ceiling (`spend`, when
 *    given) funds at one lot a deal: fresh money buys lots too.
 * Pure.
 */
export function stakeCycles(one: ModelledOpportunity, capital: { amount: number; established: boolean }, ceiling: number | null, daysLeft: number, spend: number | null = null): { lots: number; cycles: number; deals: number; tiedUp: number } | null {
  if (ceiling === null || !one.repeatable || one.agreedValue > 0 || !capital.established || !capitalOwnEvidence(one) || !(capital.amount > 0)) return null;
  // Only a line whose deal consumes its outlay (a lot bought and sold: the direct cost is at least what it ties up)
  // turns its stake over; money tied up beside a cheaper deal (a deposit, a tool) is not spent by selling.
  const cost = one.directCost.value ?? one.directCost.low;
  if (cost === null || cost < capital.amount - 1e-9) return null;
  // ...and only the lot is recycled: a cost beyond it is spent afresh each deal, so the line is not a stake line.
  const lot = one.directCost.value ?? one.directCost.high;
  if (lot === null || lot > capital.amount + 1e-9) return null;
  const lots = Math.floor((ceiling + 1e-9) / capital.amount);
  if (lots < 1) return null;
  // The slowest the line's own figures say a turn takes: a lot is not reused before it has come back.
  const turn = Math.max(1, one.daysToCash.value ?? one.daysToCash.high ?? daysLeft);
  const cycles = Math.max(1, Math.floor(daysLeft / turn));
  const fresh = spend === null ? 0 : Math.floor((spend + 1e-9) / capital.amount);
  return { lots, cycles, deals: Math.max(lots * cycles, fresh), tiedUp: lots * capital.amount };
}

/**
 * The money the model holds an opening ties up at its start, as a range,
 * before any limit truncates it: its own figure, or an estimate it holds (an
 * inference the pathway reads as ESTIMATED, from its p10). Null when the model
 * holds no figure (a sweep from nothing, or an inference only other
 * mechanisms speak to, `ownMechanismCapital`). Pure.
 */
export function capitalHeldOf(one: ModelledOpportunity): { low: number; high: number; own: boolean } | null {
  if (one.capital.value !== null) return { low: one.capital.value, high: one.capital.value, own: true };
  const inf = one.capital.inferred;
  if (!inf || inf.tier === 'MECHANISM') return null;
  return { low: inf.p10, high: inf.p90, own: capitalOwnEvidence(one) };
}

/** What the model holds one deal costs directly, the same way (`capitalHeldOf`); `own` when the figure is established. Pure. */
export function costHeldOf(one: ModelledOpportunity): { low: number; high: number; own: boolean } | null {
  const c = one.directCost;
  if (c.value !== null) return { low: c.value, high: c.value, own: established(c) };
  const inf = c.inferred;
  if (!inf || inf.tier === 'MECHANISM') return null;
  return { low: inf.p10, high: inf.p90, own: established(c) };
}

/** The cash structure that carries an estimate over a limit: always an assumption, set only where a reconstruction stated it (`fundedByBuyer`). */
export const BUYER_FUNDED = 'ASSUMPTION: the buyer pays before the supplier is paid, so nothing of ours is tied up first';

const overLimit = (held: { low: number; high: number }, limit: number, what: string): string =>
  `held out of every combination: the model estimates it ties up ${Math.round(held.low)}–${Math.round(held.high)} at its start (not established), more than the ${Math.round(limit)} ${what} — restructure the cash or establish what it ties up`;
const overSpend = (held: { low: number; high: number }, limit: number): string =>
  `held out of every combination: the model estimates one deal costs ${Math.round(held.low)}–${Math.round(held.high)} directly (not established), more than the ${Math.round(limit)} this goal may spend in all — have the buyer fund the supplier or establish the cost`;

/** A way the cash of an arrangement can be restructured, each with a mechanism a source can establish (§93). */
export type RestructureMechanism = 'PREPAYMENT' | 'SUPPLIER_TERMS' | 'STAGED_DELIVERY' | 'BROKER_ROLE' | 'CHEAPER_FULFILMENT';

/**
 * One accepted, sourced answer to a restructuring question about one opening,
 * with the figure it establishes for its mechanism: the share of the price a
 * buyer pays before delivery (PREPAYMENT), or the days after the bill the
 * supplier is paid (SUPPLIER_TERMS). Read from the claim that answered the
 * question Brain asked, never from a researcher's own labelling.
 */
export interface RestructureEvidence {
  mechanism: RestructureMechanism;
  /** PREPAYMENT: the share of the price stated to arrive before delivery, in (0, 1]. */
  share?: number;
  /** SUPPLIER_TERMS: the stated days after its bill the supplier is paid. */
  termDays?: number;
  claimId: string;
  sourceUrl: string;
  /** The claim's words, for the plan's line. */
  basis: string;
}

/**
 * What the accepted answers to an opening's restructuring questions take off
 * the money it ties up and the cost it puts on us first (§93), each part with
 * its basis. Null when no answer establishes anything for it. Pure.
 *
 *   PREPAYMENT      the least share any answer states, at the lowest price
 *                   held — only where the opening's own terms state no
 *                   timing of their own (its own terms decide first, and
 *                   stated arrears are never overridden);
 *   SUPPLIER_TERMS  the shortest terms any answer states, and only when the
 *                   supplier falls due no earlier than the slowest the model
 *                   holds the buyer's money arrives: then the lowest direct
 *                   cost held is paid from the buyer's money, not ours.
 *
 * Every other mechanism establishes nothing here yet: its answer stays a
 * question (`restructuringOf`), never a favourable assumption (invariant 39).
 */
export function evidencedRestructuring(one: PlannedOpening): { offset: number; share: number | null; termDays: number | null; basis: string } | null {
  const answers = one.restructureEvidence ?? [];
  if (answers.length === 0) return null;
  const parts: string[] = [];
  let offset = 0;
  let share: number | null = null;
  let termDays: number | null = null;
  const prepaid = answers.filter((a) => a.mechanism === 'PREPAYMENT' && a.share !== undefined && Number.isFinite(a.share) && a.share > 0 && a.share <= 1);
  const price = one.price.low ?? one.price.value;
  if (prepaid.length > 0 && modelledTiming(one).timing === 'UNKNOWN' && price !== null && price > 0) {
    const least = prepaid.reduce((a, b) => (b.share! < a.share! ? b : a));
    share = least.share!;
    offset += share * price;
    parts.push(`the accepted answer "${least.basis.slice(0, 160)}" (${least.sourceUrl}): ${percentOf(share)} of the price (at least ${whole(share * price)}) arrives before delivery`);
  }
  const terms = answers.filter((a) => a.mechanism === 'SUPPLIER_TERMS' && a.termDays !== undefined && Number.isFinite(a.termDays) && a.termDays > 0);
  const slowest = one.daysToCash.high ?? one.daysToCash.value;
  const cost = costHeldOf(one);
  if (terms.length > 0 && slowest !== null && cost && cost.low > 0) {
    const shortest = terms.reduce((a, b) => (b.termDays! < a.termDays! ? b : a));
    if (shortest.termDays! + 1e-9 >= slowest) {
      termDays = shortest.termDays!;
      offset += cost.low;
      parts.push(`the accepted answer "${shortest.basis.slice(0, 160)}" (${shortest.sourceUrl}): the supplier is paid ${whole(termDays)} days after its bill, no sooner than the buyer's money arrives (at most ${whole(slowest)} days), so at least ${whole(cost.low)} of its cost is paid from the buyer's money`);
    }
  }
  return parts.length > 0 ? { offset, share, termDays, basis: parts.join('; ') } : null;
}

/**
 * What would bring a held-out opening within the limit it breaks (owner,
 * 2026-11-20: "An opportunity requires $4,000 of upfront capital. The user's
 * available limit is $3,000 … consider whether the structure can be changed:
 * customer prepayment, deposits, alternative fulfillment, supplier terms,
 * staged delivery … different transaction roles"). Each mechanism is a
 * question, never a change: the opening re-enters only when evidence
 * establishes one (a stated prepayment share, `statedPrepayment`) —
 * invariant 39.
 */
export interface Restructuring {
  /** The limit it breaks: what it ties up at its start, or what one deal costs against the spending ceiling. */
  kind: 'CAPITAL' | 'COST';
  /** What the model holds it ties up (or costs), before any restructuring. */
  exposure: { low: number; high: number };
  /** The figure the restructured exposure must fall to. */
  limit: number;
  /** The most it could bring in inside the window (its revenue's 90th percentile). */
  potential: number;
  /** The least an opening must be able to bring in to be worth researching (`MIN_SHARE_WORTH_RESEARCHING` of what remains). */
  floor: number;
  /** Whether an answer could change the plan: below the floor nothing is asked (invariant 43). */
  material: boolean;
  mechanisms: Array<{ mechanism: RestructureMechanism; label: string; question: string }>;
}

const whole = (n: number): string => String(Math.round(n));
const percentOf = (x: number): string => `${Math.min(100, Math.ceil(x * 100 - 1e-9))}%`;

/**
 * The money a buyer is stated to pay before delivery, for an opening whose
 * own terms (or, for a constructed arrangement, its buyers' evidence) say so
 * with a share: the whole price, or a stated deposit's share of it, counted at
 * the lowest price the model holds. Null when nothing states one, when they
 * are stated to pay in arrears or by award, when a deposit is stated without
 * its share, or when no price is held — never assumed (invariant 39). Pure.
 */
export function statedPrepayment(one: ModelledOpportunity): { share: number; offset: number; basis: string } | null {
  const timing = modelledTiming(one);
  if (timing.timing !== 'PREPAID' || !timing.share) return null;
  const price = one.price.low ?? one.price.value;
  if (price === null || price <= 0) return null;
  return { share: timing.share, offset: timing.share * price, basis: timing.basis };
}

/**
 * The restructurings worth asking about for an opening held out on a limit:
 * one question per mechanism that is defensible for it and whose answer could
 * still change the decision, each naming the figure the restructured exposure
 * must fall to. Pure.
 *
 *   PREPAYMENT          unless its buyers are stated to pay in arrears (or by
 *                       award), a stated share already decided it, or no share
 *                       of its price could bring it within the limit;
 *   SUPPLIER_TERMS      where a deal carries a direct cost (a supplier to pay);
 *   STAGED_DELIVERY     for a one-off deliverable, billed by stage;
 *   BROKER_ROLE         a referral or broker role instead of principal, so the
 *                       buyer pays whoever fulfils it;
 *   CHEAPER_FULFILMENT  where a deal carries a direct cost.
 *
 * Nothing is asked of an opening too small to matter to the goal: no answer
 * could change the plan, so the search stops there.
 */
export function restructuringOf(
  one: PlannedOpening,
  input: { kind: Restructuring['kind']; exposure: { low: number; high: number }; limit: number; potential: number; remaining: number },
): Restructuring {
  const floor = Math.max(0, input.remaining) * MIN_SHARE_WORTH_RESEARCHING;
  const material = input.potential >= floor;
  const base = { kind: input.kind, exposure: { low: input.exposure.low, high: input.exposure.high }, limit: input.limit, potential: input.potential, floor, material };
  if (!material) return { ...base, mechanisms: [] };
  const title = `"${one.opportunity.title.slice(0, 80)}"`;
  const range = `${whole(input.exposure.low)}–${whole(input.exposure.high)}`;
  const limit = whole(input.limit);
  const decides =
    input.kind === 'CAPITAL'
      ? `Brain's estimate is that it ties up ${range} before any money comes in, more than the ${limit} it may; the answer decides whether it can be part of the plan at all.`
      : `Brain's estimate is that one deal costs ${range} directly, more than the ${limit} this goal may spend in all; the answer decides whether it can be part of the plan at all.`;
  const gap = Math.max(0, input.exposure.low - input.limit);
  const mechanisms: Restructuring['mechanisms'] = [];
  const timing = modelledTiming(one);
  const price = one.price.low ?? one.price.value;
  const needed = price !== null && price > 0 ? gap / price : null;
  // A mechanism an accepted, sourced answer already settled is not asked again: its answer was read (`evidencedRestructuring`).
  const answered = new Set((one.restructureEvidence ?? []).filter((a) => a.share !== undefined || a.termDays !== undefined).map((a) => a.mechanism));
  if (timing.timing !== 'ARREARS' && !(timing.timing === 'PREPAID' && timing.share) && !answered.has('PREPAYMENT') && (needed === null || needed <= 1 + 1e-9)) {
    mechanisms.push({
      mechanism: 'PREPAYMENT',
      label: `the buyer's prepayment or deposit${needed !== null ? ` (at least ${percentOf(needed)} of the price before delivery)` : ''}`,
      question:
        `Do buyers of ${title} pay a deposit or prepay before it is delivered, and what share of the price? ${decides} ` +
        (needed !== null ? `At least ${percentOf(needed)} of its lowest price (${whole(price!)}) paid before delivery would bring it within ${limit}. ` : '') +
        'Cite the terms these buyers are shown paying on, with the stated percentage: "a deposit" without its share settles nothing.',
    });
  }
  const costly = (one.directCost.high ?? one.directCost.value ?? 0) > 0;
  if (costly && !answered.has('SUPPLIER_TERMS')) {
    mechanisms.push({
      mechanism: 'SUPPLIER_TERMS',
      label: 'supplier terms (net terms, pay on collection, consignment)',
      question:
        `Do suppliers of what ${title} delivers extend payment terms to a new account (net 30 or 60, pay on collection, consignment, or drop-shipping paid after the buyer pays), and on what conditions? ${decides} ` +
        `Terms that defer at least ${whole(gap)} of the supplier's bill until the buyer has paid would bring it within ${limit}.`,
    });
  }
  if (!one.repeatable) {
    mechanisms.push({
      mechanism: 'STAGED_DELIVERY',
      label: 'staged delivery, each stage paid before the next',
      question: `Is ${title} bought and billed in stages or milestones, each paid before the next is delivered, and what does delivering the first stage cost? ${decides} A first stage that ties up no more than ${limit} before it is paid would bring it within.`,
    });
  }
  mechanisms.push({
    mechanism: 'BROKER_ROLE',
    label: 'a broker or referral role instead of principal',
    question: `Would whoever fulfils ${title} pay a referral or broker commission for introducing the buyer, with the buyer paying them directly so nothing of ours is tied up first, and what commission is published or quoted? ${decides}`,
  });
  if (costly) {
    mechanisms.push({
      mechanism: 'CHEAPER_FULFILMENT',
      label: 'cheaper fulfilment (a smaller first order, another supplier, renting rather than buying)',
      question: `Is there a published way to fulfil ${title} for less (a smaller first order, a lower-cost supplier, renting rather than buying, or a narrower first deliverable), and what does it cost? ${decides} It would need to come to no more than ${limit}.`,
    });
  }
  return { ...base, mechanisms };
}

/** The plan's words for what is being done about a held-out opening (§93). */
function restructureTail(r: Restructuring): string {
  if (!r.material) return `; not investigated: at most ${whole(r.potential)} of the ${whole(r.floor / MIN_SHARE_WORTH_RESEARCHING)} still needed, too little for any restructuring to change the plan`;
  if (r.mechanisms.length === 0) return '; no defensible restructuring is open to it';
  return `; investigating ${r.mechanisms.map((m) => m.label).join('; ')}`;
}

/** The money an opening ties up when it starts: established, or the top of its range (invariant 39). */
export function capitalAtStart(one: ModelledOpportunity): { amount: number; established: boolean } {
  if (one.capital.value !== null) return { amount: one.capital.value, established: true };
  if (one.capital.inferred?.justified) return { amount: one.capital.inferred.p50, established: true };
  return { amount: one.capital.high ?? one.capital.inferred?.p90 ?? 0, established: false };
}

const INPUT_NAMES: Array<[keyof ModelledOpportunity, string]> = [
  ['price', 'price'],
  ['daysToCash', 'days to usable cash'],
  ['respond', 'reply rate'],
  ['close', 'close rate'],
  ['directCost', 'direct cost'],
  ['volume', 'deals the market can take'],
];

export function evaluateGoalPortfolio(input: {
  openings: PlannedOpening[];
  remaining: number;
  daysLeft: number;
  capitalCeiling: number | null;
  beforeProof: number | null;
  perWeek: number | null;
  resources: string | null;
  /**
   * The owner's hours the goal has (`target.hoursCeiling`); null or absent
   * when nobody stated them, which bounds nothing. An opening whose owner
   * hours a deal, at their lowest, exceed it is refused.
   */
  hours?: number | null;
  /**
   * The outreach a day the owner's healthy sending accounts can carry, read
   * from the messaging provider (§94). Shared with the owner's other
   * campaigns, so it widens the swept range's top and is never Brain's own
   * figure; an owner's stated figure wins.
   */
  measuredCapacity?: { perDay: number; accounts: number } | null;
  /**
   * What the owner's own sends measured (§92). When passed, the reply rate of
   * every opening that sells through the shared cold outreach is sampled in
   * the interval those sends allow rather than over the published bounds.
   */
  measuredRates?: { sent: number; replies: number; opportunities: number; bounced?: number; campaigns?: OutreachCampaignRecord[] } | null;
  /**
   * Overrides the outreach a day (a strategy that buys sending capacity, §99)
   * and money already committed before any opening starts (its cost).
   */
  contactsPerDay?: ModelInput;
  committed?: { capital: number; spend: number } | null;
  /** Purchases made only after proof (§99 Q-7), each bought in a world only when proof and its first tranche are there. */
  gates?: GateInput[];
  /** Internal: apply the measured record as binding regardless of its authority (the as-is floor). */
  forceMeasured?: boolean;
  /**
   * The project's research and outcomes, from which each opening's market
   * history is acquired (CAUSAL-14-7). The goal compose passes what it read,
   * so the history used is what the project holds, never what a cache
   * happens to still have. Absent (a caller that read nothing), the fresh
   * cached knowledge is used; with neither, or an explicit null, no history
   * is acquired and every opening says so as a research need.
   */
  knowledge?: CashKnowledge | null;
  /**
   * Build the causal reading (graph, what-if answers, decompositions). Default
   * true. A strategy search that reads only the best combination's reach and
   * settled cash passes false: the causal reading propagates every decision
   * question through every opening a shared party ties to it, and asked on each
   * of a search's many evaluations it made a 40-opening plan read take minutes.
   */
  causal?: boolean;
  /**
   * Constructed arrangements the goal compose's screen cut (lens S, S-6): never
   * read by this engine, carried with the plan's inputs so a reconstruction can
   * bring one in (§101 INCLUDE) and judge it here like any other opening.
   */
  reserve?: PlannedOpening[];
  worlds?: number;
  seed?: number;
}): GoalPortfolio {
  const worlds = input.worlds ?? PORTFOLIO_WORLDS;
  const seed = input.seed ?? 20261103;
  const stated = statedContactsPerDay(input.resources);
  const workspace = input.measuredRates ? { sent: input.measuredRates.sent, replies: input.measuredRates.replies, opportunities: input.measuredRates.opportunities, bounced: input.measuredRates.bounced ?? 0 } : null;
  const assessment = workspace ? assessOutreachRecord({ ...workspace, campaigns: input.measuredRates?.campaigns ?? [] }) : null;
  // The counts the authority was judged on (Brain's subset when it alone cleared the thresholds), never the aggregate
  // beside a subset's authority: the interval, the floor and the reading all come from one record.
  const record = assessment ? assessment.judged : null;
  const interval = record ? measuredReplyInterval(record) : null;
  const applied: MeasuredRatesReading['applied'] = input.forceMeasured || assessment?.authority === 'TRANSFERABLE' ? 'BINDS' : assessment?.authority === 'COMPARABLE' ? 'FLOOR_OF_RANGE' : 'AS_IS_FLOOR_ONLY';
  const measuredRates: MeasuredRatesReading | null = record && interval && assessment ? { ...record, ...interval, assessment, applied } : null;
  const contactsPerDay: ModelInput = input.contactsPerDay ??
    (stated !== null
      ? { value: stated, low: stated, high: stated, provenance: 'EVIDENCE', source: { kind: 'PERSON', ref: 'goal resources' }, note: 'the outreach a day the owner stated' }
      : input.measuredCapacity && input.measuredCapacity.perDay > CONTACTS_PER_DAY_BOUNDS.low
        ? { value: null, low: CONTACTS_PER_DAY_BOUNDS.low, high: input.measuredCapacity.perDay, provenance: 'UNKNOWN', source: { kind: 'OTHER', ref: 'instantly:accounts' }, note: `up to ${input.measuredCapacity.perDay} a day across the owner's ${input.measuredCapacity.accounts} healthy Instantly sending accounts, shared with the owner's other campaigns; swept` }
        : { value: null, low: CONTACTS_PER_DAY_BOUNDS.low, high: CONTACTS_PER_DAY_BOUNDS.high, provenance: 'UNKNOWN', source: null, note: 'nobody has stated the outreach a day; swept' });
  /*
   * Money tied up before anything has been proved: the owner's per-week limit
   * is what may go out in the first week, before any cash can have returned,
   * so it is the portfolio's starting capital (owner, 2026-11-03: "about $750
   * tied up before proof"). Each arrangement on its own may start with at most
   * the before-proof limit ("about $375 initial individual outlay").
   */
  const committed = input.committed ?? null;
  /*
   * E6b (coordinator, 2026-11-20): "at most $X before the first sale" is the
   * TOTAL exposure before any sale proves the plan, so every stated limit that
   * applies before proof bounds the starting capital, and the tightest binds:
   * min(perWeek, beforeProof, capitalCeiling), of those stated. A fallback
   * chain let stating a weekly limit above the before-proof one loosen the
   * plan (adding a limit raised reach).
   */
  const beforeProofLimits = [input.perWeek, input.beforeProof, input.capitalCeiling].filter((x): x is number => x !== null);
  const baseCapital = beforeProofLimits.length > 0 ? Math.min(...beforeProofLimits) : null;
  const startingCapital = baseCapital === null ? null : Math.max(0, baseCapital - (committed?.capital ?? 0));
  const spendCeiling = input.capitalCeiling === null ? null : Math.max(0, input.capitalCeiling - (committed?.spend ?? 0));
  const knowledgeFor = (projectId: string): CashKnowledge | null =>
    input.knowledge !== undefined ? (input.knowledge && input.knowledge.projectId === projectId ? input.knowledge : null) : cachedCashKnowledge(projectId);
  const gates = input.gates ?? [];
  const histories = new Map<string, MarketHistory>();
  const activities: Activity[] = [];
  const recipes = new Map<string, Recipe>();
  const memberOf = new Map<string, PortfolioMember>();
  const demand: DemandEstimate[] = [];
  // Openings whose price nobody established: a plan cannot hold a combination that counts one (`pricedBest`).
  const unpriced = new Set<string>();
  /*
   * One buyer group is one leg (glass balls M2): records of one offering the compose could not fold are counted once,
   * on the best-evidenced record (`buyerGroupTwins`, which the pathway portfolio reads over the same openings).
   */
  const twins = buyerGroupTwins(input.openings);
  const titleOf = new Map(input.openings.map((one) => [one.opportunity.id, one.opportunity.title]));
  for (const card of input.openings) {
    const replied = measuredRates && applied !== 'AS_IS_FLOOR_ONLY' ? withMeasuredReply(card, measuredRates, applied) : card;
    // The market's own historical record, acquired from the research and outcomes the project holds.
    const knowledge = input.causal === false ? null : knowledgeFor(replied.opportunity.projectId);
    const history = knowledge ? acquireMarketHistory(knowledge, replied.opportunity) : null;
    const held = withHistoryClose(replied, history);
    const id = held.opportunity.id;
    const capital = capitalAtStart(held);
    /*
     * The goal's stake, put to work (rehearsal, 2026-11-18): a line whose own
     * evidence says it ties up more than the whole ceiling can never start, so
     * it is refused like one over the per-arrangement limit; one the stake can
     * hold is sold as many times as the stake can turn over in the window, its
     * lots tied up at its start (`stakeCycles`).
     */
    // The stake a line may hold at once: no more than the ceiling, the week's pace or one arrangement's before-proof limit allow.
    const holdable = [input.capitalCeiling, input.perWeek, input.beforeProof].filter((x): x is number => x !== null);
    const stake = stakeCycles(held, capital, input.capitalCeiling === null ? null : Math.min(...holdable), input.daysLeft, spendCeiling);
    let one: PlannedOpening = stake ? { ...held, stakeDeals: stake.deals } : held;
    /*
     * Only a cost that is the lot itself is recycled stake: when one deal's direct cost is no more than
     * what it ties up (an equipment lot bought and resold), its later turns are paid from the turn before.
     * A cost beyond the lot (a crew, a service) is still spent each deal and still counts.
     */
    // `stakeCycles` recycles only a line whose deal is its lot (E1a), so every stake line is stake-funded.
    const stakeFunded = !!stake;
    if (stake) capital.amount = stake.tiedUp;
    const unestablished = INPUT_NAMES.filter(([key]) => !established(one[key] as ModelInput)).map(([, name]) => name);
    if (unestablished.includes('price')) unpriced.add(id);
    if (!capital.established) unestablished.push('money tied up');
    if (one.channel) {
      if (!established(one.channel.perDay)) unestablished.push(`${one.channel.label} a day`);
    } else if (one.repeatable && stated === null && !(input.contactsPerDay && established(input.contactsPerDay))) unestablished.push('outreach a day');
    let refused: string | null = null;
    /*
     * The one admission rule (glass balls M3, `admissionLacks`): a leg with no way to its buyer, no price, nobody to do
     * the work, a source its own evidence says does not fit, or a direct cost at or above its price is refused from
     * every combination, so neither the demand the simulation draws, nor "best", nor any strategy built on this engine
     * counts it. Its demand row stays, with the reason (invariant 47: the plan holds less; nothing is discarded).
     * Production 5cbd678 (2026-12-05) drew demand for and combined cop_95f4 (no channel), cop_1fb4 (no price), cop_4648
     * (source does not fit), cop_6f9d (cost 200 against a price of 149) and cop_8517 (channel "null").
     *
     * It is applied after the engine's own refusals (below, before the demand row): a more specific reason this engine
     * already names (a loss on established figures, a limit, no performer for the owner's hours) stays the reason given.
     */
    const lacking = admissionLacks(one);
    const twin = twins.get(id);
    const admissionRefusal =
      lacking.length > 0
        ? admissionSentence(lacking)
        : twin
          ? `the same buyers paying for the same thing as "${(titleOf.get(twin) ?? twin).slice(0, 60)}" (${twin}): one buyer group, counted once on the better-evidenced record`
          : null;
    /*
     * Every deal loses money (planningReliability round 5): an established
     * direct cost at or above an established price — signed or not — only
     * lowers what the owner keeps, however many buyers agreed. Its agreed
     * money still counted as cash toward the target, so the best combination
     * carried six signed $900 rentals that each cost $950, and the plan read
     * them as the way to the target. It is refused from every combination;
     * the plan's own economics link still names it.
     */
    const lossPrice = one.price.value;
    const lossCost = one.directCost.value;
    if (lossPrice !== null && lossCost !== null && established(one.price) && established(one.directCost) && lossCost >= lossPrice) {
      refused = `each deal loses money: a direct cost of ${Math.round(lossCost)} against a price of ${Math.round(lossPrice)}`;
    }
    if (!refused && input.capitalCeiling !== null && capital.established && capitalOwnEvidence(one) && capital.amount > input.capitalCeiling + 1e-9) {
      refused = `ties up ${Math.round(capital.amount)} at its start, more than the ${Math.round(input.capitalCeiling)} this goal may tie up in all`;
    }
    /*
     * NO_FAVOURABLE_UNKNOWN (production 2026-11-19, wst_7b4fcbb5): a $15,000
     * grant service the model held at "capital E 14985" — its pathway reads
     * the same estimate and names the gap OVER_CAPITAL — led the plan at 6.2%
     * reach against a $375 pre-revenue limit and a $3,000 ceiling, because
     * F6 (below) entered it at 187.5, the middle of what the limit allows.
     * F6 stands: an outlay inferred from other openings refuses nothing and
     * floors nothing, and the opening is still read here, at that midpoint,
     * for exploration. What changes is that an unknown is never favourable to
     * the plan (invariant 39): an opening whose held estimate breaks a limit
     * is held out of every combination — never a member, never counted in
     * reach — until a cash structure the reading already holds carries it
     * (the buyer pays before the supplier, `fundedByBuyer`, an assumption a
     * reconstruction states, `BUYER_FUNDED`) or its outlay is established.
     * Its pathway's "Restructure the cash" research is the way back in. The
     * same holds for an unestablished cost of one deal against the spending
     * ceiling (an established one is refused, below).
     */
    const heldCapital = capitalHeldOf(one);
    const heldCost = costHeldOf(one);
    type Held = { low: number; high: number; own: boolean } | null;
    const limitsBroken = (h: Held) =>
      ([[input.capitalCeiling, 'this goal may tie up in all'], [input.beforeProof, 'one arrangement may before it proves itself']] as Array<[number | null, string]>)
        .filter((l): l is [number, string] => l[0] !== null && !!h && !h.own && h.low > l[0] + 1e-9);
    const costBroken = (h: Held) => spendCeiling !== null && !stakeFunded && !!h && !h.own && h.low > spendCeiling + 1e-9;
    const capitalLimits = limitsBroken(heldCapital);
    const costOver = costBroken(heldCost);
    let heldOut: string | null = null;
    let cashStructure: string | null = null;
    // The capital estimate the before-proof floor reads: the held one, or what a stated prepayment leaves of it.
    let floorHeld: Held = heldCapital;
    let restructureFor: { kind: Restructuring['kind']; exposure: { low: number; high: number }; limit: number } | null = null;
    if (!refused && (capitalLimits.length > 0 || costOver)) {
      if (one.fundedByBuyer) {
        // Carried by the buyer's money: nothing of ours tied up first, and its cost outside the ceiling (`ceilingExempt`).
        cashStructure = BUYER_FUNDED;
        if (capitalLimits.length > 0) capital.amount = 0;
      } else {
        /*
         * Restructured on evidence (owner, 2026-11-20: "If a verified
         * restructuring reduces required exposure to $1,000, Brain can
         * reconsider the opportunity"): where the buyers are stated to pay a
         * share of the price before delivery, that money, at the lowest price
         * the model holds, comes off what it ties up and what one deal costs
         * us first. It is re-admitted only if the restructured estimate breaks
         * no limit; a deposit with no stated share, arrears, an award or
         * nothing stated restructures nothing (invariant 39). Every other
         * mechanism is a question (`restructuringOf`), sent by the goal tick.
         */
        const prepaid = statedPrepayment(one);
        /*
         * An accepted, sourced answer to one of this goal's restructuring
         * questions about this opening (`restructureEvidenceOf`): a deposit
         * share or supplier terms the research established, re-read here on
         * every plan read. Its own stated terms decide prepayment first.
         */
        const answered = evidencedRestructuring(one);
        const offset = (prepaid?.offset ?? 0) + (answered?.offset ?? 0);
        const less = (h: Held): Held => (h && offset > 0 ? { low: Math.max(0, h.low - offset), high: Math.max(0, h.high - offset), own: h.own } : h);
        const capitalAfter = less(heldCapital);
        const costAfter = less(heldCost);
        if ((prepaid || answered) && limitsBroken(capitalAfter).length === 0 && !costBroken(costAfter)) {
          const after = capitalLimits.length > 0 && capitalAfter ? `it ties up ${whole(capitalAfter.low)}–${whole(capitalAfter.high)} at its start` : `one deal costs us ${whole(costAfter!.low)}–${whole(costAfter!.high)} before the buyer's money arrives`;
          const because = [
            ...(prepaid ? [`${prepaid.basis}: ${percentOf(prepaid.share)} of the price (at least ${whole(prepaid.offset)}) arrives before delivery`] : []),
            ...(answered ? [answered.basis] : []),
          ];
          cashStructure = `EVIDENCE: ${because.join('; ')}, so ${after}`;
          if (capitalLimits.length > 0) {
            capital.amount = Math.max(0, capital.amount - offset);
            floorHeld = capitalAfter;
          }
          // Paid in full first and covering the whole cost: its cost is the buyer's money, outside the ceiling, as for `fundedByBuyer`.
          const share = prepaid?.share ?? answered?.share ?? 0;
          if (share >= 1 && (costAfter?.high ?? 0) <= 1e-9) one = { ...one, fundedByBuyer: true };
        } else {
          heldOut = capitalLimits.length > 0 ? overLimit(heldCapital!, capitalLimits[0]![0], capitalLimits[0]![1]) : overSpend(heldCost!, spendCeiling!);
          restructureFor = capitalLimits.length > 0
            ? { kind: 'CAPITAL', exposure: heldCapital!, limit: Math.min(...capitalLimits.map((l) => l[0])) }
            : { kind: 'COST', exposure: heldCost!, limit: spendCeiling! };
        }
      }
      if (capitalLimits.length > 0 && !unestablished.includes('money tied up')) unestablished.push('money tied up');
    }
    /*
     * The same for what one deal costs: the spending ceiling counts every
     * direct cost the buyer does not fund (`activityOf`), so a line whose own
     * evidence says a single deal costs more than all the goal may spend can
     * never sell inside it, and is not this goal's line.
     */
    const oneDeal = one.directCost.value;
    /*
     * Unless the card's own figure for the money a deal ties up says most of
     * that cost is paid after the buyer pays (planningReliability round 12): a
     * $600 deposit on a $1,100 rental, settled from the buyer's $1,800, spends
     * $600 of the goal's money, never $1,100. The gate already judged such a
     * deal on what it ties up (`lotsUnderCeiling`), so refusing it here on the
     * whole cost left a qualified strategy with no sale and no transaction.
     */
    const tiesUp = established(one.capital) && one.capital.value !== null ? one.capital.value : null;
    const paidFromBuyer = tiesUp !== null && oneDeal !== null && tiesUp < oneDeal - 1e-9 && spendCeiling !== null && tiesUp <= spendCeiling + 1e-9;
    if (!refused && spendCeiling !== null && !one.fundedByBuyer && !stakeFunded && !paidFromBuyer && established(one.directCost) && oneDeal !== null && oneDeal > spendCeiling + 1e-9) {
      refused = `one deal costs ${Math.round(oneDeal)} directly, more than the ${Math.round(spendCeiling)} this goal may spend in all`;
    }
    /*
     * The owner's hours, read as the goal model and the arrangement screen
     * read them (production 2026-11-21, goal wst_7b4fcbb5f2384f31b6c3, "hours
     * 0"). The engine's gate swept a found opening's unestablished owner hours
     * from 1 to 40 a deal and failed every strategy in every case, while this
     * engine never read hours at all: the same opening counted toward reach
     * here as if somebody did its work for free, and the reconstruction's
     * sensitivity ("days to cash ÷2 → reach 96.7%") rested on it. A deal
     * whose owner hours at their lowest exceed what the goal has can never
     * be done inside it, so it is refused here too, naming what is missing.
     * Agreed money asks no new deal; a goal that states no hours bounds none.
     */
    const hoursLow = one.hours.low ?? one.hours.value;
    if (!refused && input.hours !== null && input.hours !== undefined && one.agreedValue === 0 && hoursLow !== null && hoursLow > input.hours + 1e-9) {
      refused = established(one.hours)
        ? `one deal needs ${Math.round(hoursLow)} owner hours, more than the ${Math.round(input.hours)} owner hours this goal has`
        : `no performer is established: nobody has established who does the work, so it is read as the owner's, at least ${Math.round(hoursLow)} owner hours a deal, more than the ${Math.round(input.hours)} owner hours this goal has — establish who performs it (Brain, a named supplier) or the hours it takes`;
    }
    /*
     * Agreed work is committed hours too (planningReliability round 5): three
     * signed owner-hosted events at eight hours each are 24 hours against 9,
     * yet agreed money was exempt here, so the best combination carried them
     * beside nine signed reports that collect the target in 4.5 hours. Agreed
     * work that alone, at its hours' lowest bound (the card's own figure, or the
     * bottom of an unknown's sweep), exceeds the goal's hours cannot be done
     * inside them, so it is refused from every combination as a new deal
     * would be; the plan's own strategy still names the broken limit when
     * nothing else reaches the target.
     */
    if (!refused && input.hours !== null && input.hours !== undefined && one.agreedDeals > 0 && hoursLow !== null && one.agreedDeals * hoursLow > input.hours + 1e-9) {
      refused = `its ${one.agreedDeals} agreed deal(s) need ${Math.round(one.agreedDeals * hoursLow * 10) / 10} owner hours, more than the ${Math.round(input.hours)} owner hours this goal has`;
    }
    /*
     * An established outlay over the per-arrangement limit is refused. An
     * unestablished one is not: production, 2026-11-06, refused every opening
     * priced above 375 because its unknown capital was swept up to the whole
     * price — a 1 500 brokered service was out while a 50 one-off stayed in,
     * which is a size bias, not a limit. Unless even its lowest bound breaks
     * the limit, it enters at the middle of the range the limit allows (the
     * expected outlay of the existing sweep, truncated at the limit its test is
     * held to), and "money tied up" stays unestablished. Spending itself is
     * still held to the limits by the commercial authority (`spending.ts`).
     */
    if (!refused && input.beforeProof !== null && capital.amount > input.beforeProof + 1e-9) {
      /*
       * F6, production 2026-11-15: three of 11 openings were refused on an
       * outlay inferred from *other* openings (a 15 000 grant "tying up"
       * 14 985). Only the opening's own evidence refuses it; an inference from
       * other openings is not this opening's outlay, so it never refuses it,
       * and "money tied up" is unestablished. How this coexists with
       * NO_FAVOURABLE_UNKNOWN (2026-11-19): an estimate over the limit enters
       * here at the midpoint for exploration only — it is held out of every
       * combination (`heldOut`, above), so the midpoint never makes it a member
       * or counts toward reach; an estimate inside the limit is the floor of
       * the range it enters in, so it is never entered below what the model
       * holds.
       */
      const own = capitalOwnEvidence(one);
      // An estimate the model holds inside the limit is its floor all the same: entering below it would read the unknown in the plan's favour.
      const inside = floorHeld && !floorHeld.own && floorHeld.low <= input.beforeProof + 1e-9 ? floorHeld.low : 0;
      const floor = one.capital.inferred && !own ? inside : (one.capital.low ?? one.capital.inferred?.p10 ?? 0);
      if (capital.established && !own && !unestablished.includes('money tied up')) unestablished.push('money tied up');
      if (capital.established && own) {
        refused = `ties up ${Math.round(capital.amount)} at its start, more than the ${Math.round(input.beforeProof)} one arrangement may before it proves itself`;
      } else if (floor > input.beforeProof + 1e-9) {
        refused = `the money it ties up is not established and is at least ${Math.round(floor)}, more than the ${Math.round(input.beforeProof)} one arrangement may before it proves itself`;
      } else {
        capital.amount = (floor + input.beforeProof) / 2;
      }
    }
    // The one admission rule and one record per buyer group (above): whatever the engine's own refusals left in.
    if (!refused && admissionRefusal) refused = admissionRefusal;
    const reach = one.channel?.perDay ?? contactsPerDay;
    const full = demandWorlds(one, 1, input.daysLeft, reach, worlds, seed);
    const revenue = full.early ? full.cash.map((c, i) => c + full.early!.cash[i]!) : full.cash;
    const restructure = restructureFor ? restructuringOf(one, { ...restructureFor, potential: spread(revenue).p90, remaining: input.remaining }) : null;
    if (heldOut && restructure) heldOut += restructureTail(restructure);
    /*
     * A repeatable play counts only the contacts whose cash can settle in time
     * (`drawDemandWorlds`): with days to cash unestablished, read at the slow
     * half of its range (invariant 39), no contact made now settles before the
     * deadline, and it contacts nobody. That is a cash-timing fact, said so,
     * never left to read as an outreach volume of zero.
     */
    const soonest = full.days.length ? Math.min(...full.days) : null;
    const noContactBecause =
      one.repeatable && one.agreedValue === 0 && !full.early && full.contacted.every((c) => c === 0) && soonest !== null && soonest >= input.daysLeft
        ? `no contact made now settles in time: days to usable cash reads at least ${Math.round(soonest)}${established(one.daysToCash) ? '' : ' (not established, read at the slow half of its range)'} against the ${input.daysLeft} days left`
        : undefined;
    demand.push({
      opportunityId: id,
      title: one.opportunity.title,
      repeatable: one.repeatable,
      contacted: spread(full.contacted),
      ...(noContactBecause ? { noContactBecause } : {}),
      interested: spread(full.interested),
      deals: spread(full.deals),
      revenue: spread(revenue),
      spend: spread(full.spend),
      days: spread(full.days),
      price: spread(full.price),
      respond: spread(full.respond),
      close: spread(full.close),
      capitalAtStart: capital.amount,
      capitalHeld: heldCapital,
      costHeld: heldCost,
      cashStructure,
      heldOut,
      restructure,
      justified: unestablished.length === 0,
      unestablished,
      inputs: INPUT_NAMES.map(([key, name]) => ({ name, ...inputEvidence(one[key] as ModelInput, key) })),
      refused,
    });
    if (refused || heldOut) continue;
    const shares: number[] = one.channel ? [1] : one.repeatable && one.agreedValue === 0 ? [...OUTREACH_SHARES] : [0];
    // The outreach a day is drawn too: unless the owner stated it, it states no sample.
    const sampleSize = one.repeatable && one.agreedValue === 0 && stated === null ? undefined : sampleSizeOf(one);
    // The market's own historical record, acquired from the research and outcomes the project holds.
    if (history) histories.set(id, history);
    const keys = shares.map((share) => `${id}@${share}`);
    // Bought sending capacity that arrives only after proof: the shared openings also read what they sell with it.
    const capacityGate = !one.channel && one.repeatable && one.agreedValue === 0 ? gates.find((g) => g.contactsPerDay) : undefined;
    const ownGate = one.gate ? gates.find((g) => g.id === one.gate) : undefined;
    const unverifiable = unverifiableOf(one);
    for (const share of shares) {
      const key = `${id}@${share}`;
      memberOf.set(key, { opportunityId: id, title: one.opportunity.title, share: share > 0 ? share : null });
      const recipe: Recipe = { one, share, key, keys, reach, capacityGate, ownGate, capital: capital.amount, justified: unestablished.length === 0, sampleSize, history, unverifiable, needs: needsOf(one), stakeCycled: stakeFunded };
      recipes.set(key, recipe);
      activities.push(activityOf(recipe, share === 1 ? full : demandWorlds(one, share, input.daysLeft, reach, worlds, seed), (r) => demandWorlds(one, share, input.daysLeft, r, worlds, seed)));
    }
  }
  const problem: PortfolioProblem = {
    activities,
    target: input.remaining,
    deadlineDays: input.daysLeft,
    capacity: { outreach: 1, ...Object.fromEntries(input.openings.filter((o) => o.channel).map((o) => [o.channel!.resource, 1])) },
    ...(startingCapital !== null ? { startingCapital } : {}),
    ...(spendCeiling !== null ? { spendCeiling } : {}),
    riskCorrelation: { 'shared-outreach': SHARED_OUTREACH_CORRELATION },
    ...(input.causal === false ? {} : { safeguards: candidateSafeguards(activities, startingCapital, input.capitalCeiling) }),
    // A goal's target is cash kept: settled less direct costs and what was committed to reach buyers (§99).
    reachOn: 'KEPT',
    fixedCost: committed?.spend ?? 0,
    ...(gates.length ? { gates: gates.map(({ id, day, tranche, cost }) => ({ id, day, tranche, cost })) } : {}),
    worlds,
    seed,
  };
  /*
   * The claim is read under parameter uncertainty (Q2-2): only on a reading
   * that states its assurance (a strategy search reading reach alone passes
   * causal false, and its candidate is judged on the reading that follows).
   */
  // Only where every member rests on evidence: a coverage reading cannot be certified, and its interval would be sensitivity to assumptions it already names.
  const parameterReach =
    input.causal === false
      ? undefined
      : (keys: string[]) => {
          const members = keys.map((key) => recipes.get(key)!).filter(Boolean);
          return members.length > 0 && members.every((r) => r.justified) ? parameterReachOf(problem, members, input.daysLeft, seed) : null;
        };
  /*
   * The marginal allocation over the same openings, read once before the search (glass ball 2, 2026-12-05). An opening
   * the allocation runs at no level because no tranche of it has positive pessimistic value was still a member of the
   * priced combination the plan held, and the plan wrote sale, delivery and collection steps for it (production
   * wst_5e3a85b8, cop_257f5b63: "the plan counts legs the allocator refused to run", beside its steps). The priced
   * search is the eligible one, so such an opening is not eligible for it; `best` is unchanged.
   */
  const allocation = input.causal === false ? null : allocationSummary(allocationReading({ openings: input.openings, remaining: input.remaining > 0 ? input.remaining : null, daysLeft: input.daysLeft, capitalCeiling: input.capitalCeiling, hours: input.hours ?? null, reachable: new Map(demand.map((d) => [d.opportunityId, { low: Math.floor(d.deals.p10), high: Math.floor(d.deals.p90), excluded: d.refused ?? d.heldOut ?? null }])) }));
  const refusedByAllocation = allocatorExcluded({ allocation });
  const priced = (key: string) => {
    const id = recipes.get(key)?.one.opportunity.id ?? '';
    return !unpriced.has(id) && !refusedByAllocation.has(id);
  };
  const result = optimizePortfolio({ ...problem, ...(parameterReach ? { parameterReach } : {}), eligible: priced });
  /*
   * The adverse case never rests on an unknown (invariant 39; planning-system repair cycle 6,
   * 2026-12-02). The sweep holds an unestablished input no better than its range's centre but
   * still draws it across the lower half, so its 10th percentile reads the unknown about a
   * tenth of the way up its convention range: an unsized volume swept 1–200 deals sold ~20 in
   * the adverse world and "collected" $4,021 against a $3,000 gap, while the pathway's low
   * corner read the same unknown at its floor (1 deal, $199) — two downside figures for one
   * plan, the favourable one invented by the convention range. The reported p10 is therefore
   * the lower of the sweep's and the same combination's over the same worlds with every
   * unestablished sampled input at its floor (`openingAtFloor`); established inputs are drawn
   * as before. Reach, p50 and p90 are untouched: they are coverage of the sweep, and say so.
   */
  const floorP10Of = new Map<string, number | null>();
  const floorP10 = (keys: readonly string[]): number | null => {
    const id = [...keys].sort().join('|');
    if (floorP10Of.has(id)) return floorP10Of.get(id)!;
    const members = keys.map((key) => recipes.get(key)).filter((r): r is Recipe => !!r);
    const floored = members.map((r) => ({ r, one: openingAtFloor(r.one) }));
    let value: number | null = null;
    if (members.length === keys.length && floored.some((f) => f.one !== null)) {
      const activities = floored.map(({ r, one }) => {
        const o = one ?? r.one;
        return activityOf(r, demandWorlds(o, r.share, input.daysLeft, r.reach, worlds, seed), (rr) => demandWorlds(o, r.share, input.daysLeft, rr, worlds, seed));
      });
      const read = evaluateCombination({ ...problem, activities, safeguards: undefined, parameterReach: undefined });
      value = 'missing' in read ? null : read.settledP10;
    }
    floorP10Of.set(id, value);
    return value;
  };
  const combination = (reading: PortfolioReading): PortfolioCombination => ({
    members: reading.keys.map((key) => memberOf.get(key)!).filter(Boolean),
    reach: reading.reach,
    settledP10: Math.min(reading.settledP10, floorP10(reading.keys) ?? reading.settledP10),
    settledP50: reading.settledP50,
    settledP90: reading.settledP90,
    capitalShort: reading.capitalShort,
    overSpend: reading.overSpend,
    ...(reading.keptP50 !== undefined ? { keptP50: reading.keptP50 } : {}),
    ...(reading.dealsP50 !== undefined ? { dealsP50: reading.dealsP50 } : {}),
  });
  const best = result.best ? combination(result.best) : null;
  // The strongest combination of priced members only, searched as `best` is: the one a plan holds when `best` counts an unpriced member.
  const pricedBest = !result.best || result.best.keys.every(priced) ? best : result.bestEligible ? combination(result.bestEligible) : null;
  /*
   * The priced combination's own assurance (invariant 39; glass ball 1, 2026-12-04). When the strongest combination
   * counts a member whose price nobody established, the optimizer's assurance and challenge were read on that
   * combination only, so the plan could judge nothing but its unknown price: four production goals repeated "the best
   * combination counts money from …, whose price nobody has established" on every reading while the priced
   * combination they held as their candidate was never judged. The optimizer now reads `bestEligible` itself, on the
   * same worlds, challenge bound; `best` and every reader of it are unchanged.
   */
  const pricedAssurance = pricedBest && pricedBest !== best ? (result.eligibleAssurance ?? null) : null;
  const seen = new Set<string>();
  const alternatives = result.ranked
    .filter((one) => one.feasible && one !== result.best)
    .map(combination)
    .filter((one) => {
      const key = one.members.map((m) => m.opportunityId).sort().join('|');
      if (seen.has(key) || key === (best?.members.map((m) => m.opportunityId).sort().join('|') ?? '')) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 4);
  const memberIds = new Set(best?.members.map((one) => one.opportunityId) ?? []);
  const members = demand.filter((one) => memberIds.has(one.opportunityId));
  const basis: GoalPortfolio['basis'] = members.length > 0 && members.every((one) => one.justified) ? 'PROBABILITY' : 'COVERAGE';
  const pricedIds = new Set(pricedBest?.members.map((one) => one.opportunityId) ?? []);
  const pricedMembers = demand.filter((one) => pricedIds.has(one.opportunityId));
  const pricedBasis: GoalPortfolio['basis'] = pricedMembers.length > 0 && pricedMembers.every((one) => one.justified) ? 'PROBABILITY' : 'COVERAGE';
  const missing: string[] = [];
  for (const one of members) if (!one.justified) missing.push(`${one.title.slice(0, 60)}: ${one.unestablished.join(', ')} not established`);
  // Whether the plan may claim 90% is the engine's one judgment, read over the evidence behind it — never the point reading.
  const assurance = result.assurance ?? null;
  if (best && assurance && !assurance.claimsAtLeast90) {
    missing.push(`the best combination reaches the target in ${(best.reach * 100).toFixed(0)}% of worlds, which is not a defensible 90%: ${assurance.reason}`);
  }
  if (!best) missing.push('no combination of the openings held can run inside the limits');
  // An opening held out on a limit its estimate breaks is named: its capital or cost is the blocker, and its research the way in.
  for (const one of demand) if (one.heldOut && !one.refused) missing.push(`${one.title.slice(0, 60)}: ${one.heldOut}`);
  if (measuredRates && measuredRates.applied === 'AS_IS_FLOOR_ONLY' && !input.forceMeasured) {
    // The record answers one question: what if the new campaign does no better than the old ones?
    const floor = evaluateGoalPortfolio({ ...input, forceMeasured: true, causal: false, worlds: Math.min(worlds, 600) });
    measuredRates.asIs = floor.best
      ? { reach: floor.best.reach, settledP10: floor.best.settledP10, settledP50: floor.best.settledP50, settledP90: floor.best.settledP90 }
      : null;
  }
  // Historical data the best combination still lacks is targeted research, named, never assumed.
  for (const need of new Set([...(assurance?.researchNeeds ?? []), ...(pricedAssurance?.researchNeeds ?? [])])) missing.push(`research: ${need}`);
  const causal = input.causal === false ? null : causalOf(
    input.openings.filter((one) => (memberIds.size > 0 ? memberIds.has(one.opportunity.id) : demand.some((d) => d.opportunityId === one.opportunity.id && !d.refused))),
    demand,
    input.daysLeft,
  );
  // What the graph's decision answers depend on and nobody established goes to research or to an authorized action, by name.
  for (const one of causal?.decisionUnknowns ?? []) missing.push(`${one.sendTo}: ${one.unknown}`);
  return {
    basis,
    worlds,
    best,
    pricedBest,
    ...(pricedAssurance ? { pricedAssurance, pricedBasis } : {}),
    alternatives,
    demand,
    limits: {
      target: input.remaining,
      deadlineDays: input.daysLeft,
      startingCapital,
      perArrangement: input.beforeProof,
      capitalCeiling: input.capitalCeiling,
      spendCeiling,
      contactsPerDay: { value: stated, low: contactsPerDay.low ?? 0, high: contactsPerDay.high ?? 0, source: stated !== null ? 'stated by the owner on the goal' : input.measuredCapacity && input.measuredCapacity.perDay > CONTACTS_PER_DAY_BOUNDS.low ? `measured: up to ${input.measuredCapacity.perDay}/day on ${input.measuredCapacity.accounts} healthy Instantly accounts (shared); swept` : 'not stated; swept' },
      correlation: SHARED_OUTREACH_CORRELATION,
    },
    assurance,
    marketHistory: [...histories.values()],
    causal,
    safeguards: result.safeguardEffects ?? [],
    missing,
    searched: result.searched,
    measuredRates,
    allocation,
  };
}

/** How long an evaluation of unchanged inputs is reused, and how many distinct ones are held. */
export const HELD_EVALUATION_MS = 30 * 60_000;
const HELD_EVALUATIONS_MAX = 8;
const heldEvaluations = new Map<string, { at: number; result: Promise<GoalPortfolio> }>();

/** Every input the engine reads, Maps included (a knowledge's maps are rows), as one digest. */
export function evaluationKey(input: Parameters<typeof evaluateGoalPortfolio>[0]): string {
  return createHash('sha256')
    .update(JSON.stringify(input, (_key, value: unknown) => (value instanceof Map ? { map: [...value.entries()] } : value instanceof Set ? { set: [...value] } : value)))
    .digest('hex');
}

/**
 * The plan's own portfolio evaluation, reused while its inputs are unchanged.
 *
 * The engine is pure in its input (its worlds are seeded), so a plan re-read
 * whose openings, limits, measured rates and knowledge did not move reads the
 * same portfolio; it is evaluated once rather than on every read (lens P: the
 * baseline was the one stage of a warm re-read with no memo). Each caller gets
 * its own copy. A failed evaluation is not held.
 */
export async function heldEvaluation(input: Parameters<typeof evaluateGoalPortfolio>[0], run: (input: Parameters<typeof evaluateGoalPortfolio>[0]) => Promise<GoalPortfolio>, now = Date.now()): Promise<GoalPortfolio> {
  const key = evaluationKey(input);
  const held = heldEvaluations.get(key);
  if (held && now - held.at < HELD_EVALUATION_MS) return structuredClone(await held.result);
  const result = run(input);
  heldEvaluations.set(key, { at: now, result });
  while (heldEvaluations.size > HELD_EVALUATIONS_MAX) heldEvaluations.delete(heldEvaluations.keys().next().value!);
  try {
    return structuredClone(await result);
  } catch (error) {
    if (heldEvaluations.get(key)?.result === result) heldEvaluations.delete(key);
    throw error;
  }
}

/** For tests: forget held evaluations. */
export function forgetHeldEvaluations(): void {
  heldEvaluations.clear();
}

/**
 * A close rate stated as one figure with no sample, where the market's own
 * bid/win record (CAUSAL-14-7) measured the rate it is: the record is the
 * measurement, drawn from its posterior over the bids it counts. Only the
 * close rate — a bid/win record says nothing about who replies.
 */
function withHistoryClose<T extends ModelledOpportunity>(one: T, history: MarketHistory | null): T {
  const record = history?.winRate;
  if (!record || !(record.bids > 0) || one.close.value === null || inputEvidence(one.close, 'close').tier !== 'UNSIZED') return one;
  const measured = measuredRateInput({ trials: record.bids, low: record.wins, high: record.wins });
  return {
    ...one,
    close: { ...measured, provenance: 'EVIDENCE', source: { kind: 'OTHER', ref: `market-history:${one.opportunity.id}` }, note: `the market's bid/win record: ${record.wins} of ${record.bids} bids won` },
  };
}

/** How one activity of the portfolio is built from its opening, so it can be rebuilt under fixed parameters. */
export interface Recipe {
  one: PlannedOpening;
  share: number;
  key: string;
  keys: string[];
  reach: ModelInput;
  capacityGate: GateInput | undefined;
  ownGate: GateInput | undefined;
  capital: number;
  justified: boolean;
  sampleSize: number | undefined;
  history: MarketHistory | null;
  unverifiable: string[];
  needs: string[];
  /** Apply the exact execution plan's fees, deadlines and spending policy in every outer/inner world. */
  transform?: (worlds: Worlds) => Worlds;
  /** Its direct cost is the lot its stake buys, so later turns are paid from earlier ones (`stakeCycles`). */
  stakeCycled?: boolean;
}

/** The portfolio activity for one opening at one share, from its demand worlds. */
export function activityOf(r: Recipe, w: Worlds, withReach: (reach: ModelInput) => Worlds): Activity {
  if (r.transform) {
    w = r.transform(w);
    const raw = withReach;
    withReach = (reach) => r.transform!(raw(reach));
  }
  const { one, share, key, keys, capacityGate, ownGate } = r;
  const samples = (x: Worlds) => ({ cash: x.cash, days: x.days, spend: x.spend, deals: x.deals, ...(x.early ? { early: x.early } : {}) });
  const zero = w.cash.map(() => 0);
  const gated = ownGate
    ? // A channel bought after proof sells nothing in a world where it was not bought.
      { gate: ownGate.id, ...samples(w) }
    : capacityGate && share > 0
      ? { gate: capacityGate.id, ...samples(withReach(capacityGate.contactsPerDay!)) }
      : null;
  const base = ownGate ? { cash: zero, days: w.days, spend: zero, deals: zero } : samples(w);
  return {
    key,
    // The resample follows what the opening is (the index its demand worlds are seeded by), never its database id (E2b).
    stream: `${one.index}@${share}`,
    label: one.opportunity.title.slice(0, 80),
    ...base,
    // A cost the buyer's prepayment funds still leaves the cash kept; it is exempt only from the owner's spending ceiling (§99).
    // A stake-cycled line's later turns are paid from its own earlier cash; its lots are held to the starting capital instead (`stakeCycles`).
    ceilingExempt: !!one.fundedByBuyer || !!r.stakeCycled,
    market: one.marketKey ?? one.opportunity.id,
    marketVolume: w.volume,
    ...(gated ? { gated } : {}),
    justified: r.justified,
    evidence: {
      ...(r.sampleSize !== undefined ? { sampleSize: r.sampleSize } : {}),
      ...(r.unverifiable.length ? { unverifiable: r.unverifiable, researchNeeds: r.needs } : {}),
      ...(r.history ? { history: historyEvidence(r.history) } : {}),
    },
    capital: r.capital,
    startDay: 0,
    ...(one.channel ? { uses: { [one.channel.resource]: 1 }, riskGroup: one.channel.riskGroup } : share > 0 ? { uses: { outreach: share }, riskGroup: 'shared-outreach' } : {}),
    excludes: keys.filter((other) => other !== key),
  };
}

/** Outer draws of the parameters, and simulated worlds per draw, for the assurance (Q2-2). */
export const PARAMETER_DRAWS = 100;
export const PARAMETER_INNER_WORLDS = 400;
const PARAMETER_FIELDS: Array<keyof ModelledOpportunity> = ['price', 'daysToCash', 'respond', 'close', 'directCost', 'volume'];

/**
 * Which estimate an input was drawn from. Two openings whose close rate came
 * from the same comparables carry the same estimate (`knowledge.ts` caches it
 * per context), so they share one identity and one draw per outer world — a
 * common factor, never independent copies that invent diversification
 * (Q2-10, S-13). Partly overlapping evidence is not merged: read as
 * independent, it would overstate diversification, so only exact sharing is
 * correlated and partial overlap is named here as the remaining gap.
 */
function identityOf(field: string, input: ModelInput): string {
  const d = input.distribution;
  const shape = d?.kind === 'EMPIRICAL' && d.values.length ? `${d.values[0]}|${d.values[Math.floor(d.values.length / 2)]}|${d.values[d.values.length - 1]}` : `${input.low}|${input.high}`;
  return `${field}|${input.source ? `${input.source.kind}:${input.source.ref}` : input.note.slice(0, 80)}|${shape}`;
}

/** The input at quantile `u` of its own distribution, held fixed: one parameter draw. */
function atQuantile(input: ModelInput, u: number): ModelInput {
  if (input.value !== null) return input;
  const d = input.distribution;
  let value: number | null = null;
  if (d) {
    if (d.kind === 'FIXED') value = d.value;
    else if (d.kind === 'EMPIRICAL' && d.values.length) value = d.values[Math.min(d.values.length - 1, Math.floor(u * d.values.length))]!;
    else if (d.kind === 'RANGE') value = d.min + u * (d.max - d.min);
    else if (d.kind === 'NORMAL') value = Math.min(d.max, Math.max(d.min, d.mean + d.sd * inverseNormal(Math.min(1 - 1e-9, Math.max(1e-9, u)))));
    else if (d.kind === 'TRIANGULAR') {
      const c = (d.mode - d.min) / Math.max(1e-12, d.max - d.min);
      value = u < c ? d.min + Math.sqrt(u * (d.max - d.min) * (d.mode - d.min)) : d.max - Math.sqrt((1 - u) * (d.max - d.min) * (d.max - d.mode));
    }
  }
  if (value === null) {
    const low = input.low ?? input.high;
    const high = input.high ?? low;
    if (low === null || high === null) return input;
    value = low + u * (high - low);
  }
  return { ...input, value };
}

/** Spearman's rank correlation between two equal-length series. */
function spearman(a: readonly number[], b: readonly number[]): number {
  const rank = (xs: readonly number[]) => {
    const order = xs.map((x, i) => [x, i] as const).sort((p, q) => p[0] - q[0]);
    const r = new Array<number>(xs.length);
    for (let i = 0; i < order.length; ) {
      let j = i;
      while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
      for (let k = i; k <= j; k++) r[order[k]![1]] = (i + j) / 2;
      i = j + 1;
    }
    return r;
  };
  const ra = rank(a);
  const rb = rank(b);
  const n = a.length;
  const mean = (n - 1) / 2;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (ra[i]! - mean) * (rb[i]! - mean);
    da += (ra[i]! - mean) ** 2;
    db += (rb[i]! - mean) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

function seedOfText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h >>> 0;
}

/**
 * The best combination's reach under parameter uncertainty (Q2-2, Q2-6,
 * Q2-10). Each outer draw holds every input at one quantile of its own
 * distribution — the evidenced predictive (pooled mean's error on a t, plus
 * the spread between populations), or a swept range's bounds — shared by
 * every opening that drew it from the same estimate; the inner worlds then
 * carry only the chance in who replies and who buys. Stratified over the
 * quantiles so a hundred draws reach the tails. What limits the fifth
 * percentile is read from the same draws: the inputs whose quantile moves
 * reach most (|Spearman ρ|), each with the research that would narrow it.
 */
export function parameterReachOf(problem: PortfolioProblem, recipes: Recipe[], daysLeft: number, seed: number, draws = PARAMETER_DRAWS, inner = PARAMETER_INNER_WORLDS): ParameterReach | null {
  if (recipes.length === 0) return null;
  type Group = { field: string; label: string; openings: Set<string>; evidence: InputEvidence; us: number[] };
  const groups = new Map<string, Group>();
  const uniforms = (identity: string): number[] => {
    const rng = makeRng(seed, seedOfText(`parameter:${identity}`));
    const order = Array.from({ length: draws }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    return order.map((k) => (k + rng()) / draws);
  };
  const groupOf = (field: string, label: string, input: ModelInput, opportunityId: string, evidence: InputEvidence): Group | null => {
    if (input.value !== null) return null;
    const id = identityOf(field, input);
    let g = groups.get(id);
    if (!g) {
      g = { field, label, openings: new Set(), evidence, us: uniforms(id) };
      groups.set(id, g);
    }
    g.openings.add(opportunityId);
    return g;
  };
  // Which group each recipe's inputs draw from, resolved once.
  const plans = recipes.map((r) => {
    const inputs = PARAMETER_FIELDS.map((field) => ({ field, group: groupOf(field, LABEL[field] ?? field, r.one[field] as ModelInput, r.one.opportunity.id, inputEvidence(r.one[field] as ModelInput, field)) }));
    const reachGroup = groupOf('contactsPerDay', r.one.channel ? `${r.one.channel.label} a day` : 'outreach a day', r.reach, r.one.opportunity.id, inputEvidence(r.reach, 'price'));
    const gateReach = r.capacityGate?.contactsPerDay;
    const gateGroup = gateReach ? groupOf('gateContactsPerDay', 'bought outreach a day', gateReach, r.one.opportunity.id, inputEvidence(gateReach, 'price')) : null;
    return { r, inputs, reachGroup, gateGroup };
  });
  const reaches: number[] = [];
  for (let j = 0; j < draws; j++) {
    const activities = plans.map(({ r, inputs, reachGroup, gateGroup }) => {
      let one: PlannedOpening = r.one;
      for (const { field, group } of inputs) if (group) one = { ...one, [field]: atQuantile(one[field] as ModelInput, group.us[j]!) };
      const reach = reachGroup ? atQuantile(r.reach, reachGroup.us[j]!) : r.reach;
      const gateReach = r.capacityGate?.contactsPerDay && gateGroup ? atQuantile(r.capacityGate.contactsPerDay, gateGroup.us[j]!) : r.capacityGate?.contactsPerDay;
      const innerSeed = seed + 7919 * (j + 1);
      const w = demandWorlds(one, r.share, daysLeft, reach, inner, innerSeed);
      return activityOf(r, w, (rr) => demandWorlds(one, r.share, daysLeft, rr === r.capacityGate?.contactsPerDay ? (gateReach ?? rr) : rr, inner, innerSeed));
    });
    const read = evaluateCombination({ ...problem, activities, safeguards: undefined, parameterReach: undefined, worlds: inner, seed: seed + 104729 * (j + 1) });
    reaches.push('missing' in read ? 0 : read.reach);
  }
  const basis: ParameterReach['basis'] = recipes.every((r) => r.justified) ? 'EVIDENCE' : 'ASSUMED_RANGES';
  const titles = new Map(recipes.map((r) => [r.one.opportunity.id, r.one.opportunity.title.slice(0, 60)]));
  const limiting: LimitingInput[] = [...groups.values()]
    .map((g) => ({ g, rho: Math.abs(spearman(g.us, reaches)) }))
    .filter(({ rho }) => rho >= 0.1)
    .sort((a, b) => b.rho - a.rho)
    .map(({ g, rho }) => {
      const where = [...g.openings].map((id) => `"${titles.get(id) ?? id}"`).join(', ');
      const have = { tier: g.evidence.tier, events: g.evidence.events ?? 0, populations: g.evidence.populations, sizedPopulations: g.evidence.sizedPopulations };
      const need =
        g.field === 'contactsPerDay' || g.field === 'gateContactsPerDay'
          ? `${g.label} for ${where}: state the outreach a day the operation can sustain; its range moves reach most (|ρ| ${rho.toFixed(2)})`
          : g.evidence.need
            ? `${g.evidence.need} (for ${where}; it moves reach most, |ρ| ${rho.toFixed(2)})`
            : `${g.label} for ${where}: reach's 5th percentile is limited most by its uncertainty (${have.tier.toLowerCase()}, ${have.sizedPopulations} sized population(s), ${have.events} events, |ρ| ${rho.toFixed(2)}) — research more independent sized populations of it for this mechanism, or measure it directly`;
      return { opportunityIds: [...g.openings], input: g.label, field: g.field, sensitivity: rho, have, need };
    });
  return { draws: reaches, basis, limiting, innerWorlds: inner };
}

/* ------------------------------------------------------------------------- */
/* The causal graph, from Brain's own rows (CAUSAL-14-1..4)                  */
/* ------------------------------------------------------------------------- */

export interface OpeningCausal {
  opportunityId: string;
  title: string;
  nodes: number;
  relations: number;
  actions: number;
  /** Who pays, for what, under which terms, through which channel, and what is free to use (per deal, minor units). */
  route: MoneyRouteReading;
  /** Contacts passed through reply, close and the deals the market takes; revenue is read only from its output. */
  chain: ChainReading;
  /** Variables the graph implied and Brain added; each names what implied it. */
  discovered: string[];
  /** Inputs nobody has stated, shown as unknown rather than filled. */
  unknowns: string[];
  /**
   * The decision questions asked of this opening's own graph on every
   * evaluation (CAUSAL-14-4): each change propagated through the money route,
   * cash timing, capital and the chain of this opening and of every opening a
   * shared party or resource ties to it.
   */
  whatIf: WhatIfAnswer[];
  /**
   * An opening Brain itself would fulfil — an AI business — decomposed into the
   * observable causal subproblems that settle it (CAUSAL-14-7). Null when a
   * supplier or person fulfils it.
   */
  decomposition: Subproblem[] | null;
}

/** What one change does to one opening, before and after, through the figures it moves. */
export interface PropagatedEffect {
  opportunityId: string;
  title: string;
  /** Why the change reaches this opening: it is the opening changed, or the shared party or resource that ties it there. */
  via: string;
  before: Record<string, number | null>;
  after: Record<string, number | null>;
  note: string;
}

export interface WhatIfAnswer {
  id: string;
  opportunityId: string;
  question: string;
  change: string;
  effects: PropagatedEffect[];
  /** What in the graph the change stops or delays, read by tracing forward from what changed. */
  breaks: string[];
  /** A different route the change opens, added to the opening's graph beside the original when it is viable. */
  branch: { routeId: string; viable: boolean; why: string } | null;
  /** What the answer depends on that nobody has established, and where it is sent. */
  unknowns: DecisionUnknown[];
}

export interface DecisionUnknown {
  opportunityId: string;
  unknown: string;
  /** Research when evidence could settle it; an authorized action when only asking the counterparty can. */
  sendTo: 'research' | 'authorized action';
}

export interface PortfolioCausal {
  members: OpeningCausal[];
  /** One party or resource more than one opening depends on: a failure of it is every dependent's failure. */
  shared: SharedDependency[];
  /** The whole portfolio graph, unsummarised, for the owner who asks for the complete account. */
  account: ReturnType<typeof fullAccount> | null;
  /** Every decision-critical unknown the what-if answers depend on, each sent to research or to an authorized action. */
  decisionUnknowns: DecisionUnknown[];
}

const PROVENANCE_STATUS: Record<string, FigureStatus> = { EVIDENCE: 'EVIDENCED', HISTORICAL: 'OBSERVED', ASSUMPTION: 'ASSUMED', HYPOTHETICAL: 'ASSUMED' };

/** A model input as a figure: its lineage is the input's own source, and one with none is unknown, never a number. */
function figureOf(input: ModelInput, meaning: string, unit: string, scale = 1): Figure {
  const status = PROVENANCE_STATUS[input.provenance];
  const source = input.source ? `${input.source.kind}:${input.source.ref}` : input.note.trim() || null;
  if (!status || input.value === null || !source) return unknownFigure(meaning, unit, ['the input is stated with a source']);
  const bounded = status !== 'ASSUMED' && input.low !== null && input.high !== null && input.low <= input.value && input.value <= input.high;
  const made = makeFigure({
    meaning, unit, value: input.value * scale, status, source,
    bounds: bounded ? { low: (input.low as number) * scale, high: (input.high as number) * scale } : null,
    invalidatedBy: ['a newer outcome or research claim on this opening'],
  });
  return made.ok ? made.figure : unknownFigure(meaning, unit);
}

/** A stated row field, trimmed; null when nobody stated it. */
const stated = (value: string | null | undefined): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
/** A stated list ("a; b, c" or one per line) as its items. */
const listed = (value: string | null | undefined): string[] =>
  (stated(value) ?? '').split(/\s*(?:;|\n|,)\s*/).map((one) => one.trim()).filter((one) => one.length >= 3);
const BRAIN_FULFILLER = /^(brain|ai|the ai|brain itself|brain's own)\b/i;
/** Money the opening ties up before it settles, in minor units; null when nobody stated it. */
const capitalCentsOf = (one: ModelledOpportunity): number | null =>
  one.opportunity.peakFundingCents ?? (one.capital.value !== null && one.capital.value > 0 ? Math.round(one.capital.value * 100) : null);

/**
 * How an opening reaches its money, read from its own row: whether a buyer has
 * already agreed, whether an award gate stands between us and the work, and
 * whether prospects have to be found and answer first. Nothing is assumed: an
 * opening with neither an agreement, an award gate nor a repeatable outreach
 * route is sold to the one buyer its row names.
 */
type Acquisition = 'AGREED' | 'AWARD' | 'OUTREACH' | 'NAMED_BUYER';
function acquisitionOf(one: ModelledOpportunity): Acquisition {
  if (one.agreed || one.agreedValue > 0) return 'AGREED';
  if (one.competitiveAward) return 'AWARD';
  if (one.repeatable) return 'OUTREACH';
  return 'NAMED_BUYER';
}

/** Who fulfils, as a source or a person stated it; null when nobody has. */
function fulfillerOf(one: ModelledOpportunity): string | null {
  return stated(one.fulfilledBy?.value) ?? stated(one.opportunity.fulfillmentOwner);
}

const DAY_MS = 86_400_000;
/** A stated date as YYYY-MM-DD; null when nothing parseable was stated. */
function isoDay(value: string | null | undefined): string | null {
  if (!value) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null;
}
const plusDays = (day: string, days: number): string => new Date(Date.parse(day) + Math.round(days) * DAY_MS).toISOString().slice(0, 10);
/** The whole price is paid before the work is delivered. A deposit is not: its share is unstated. */
const PREPAID = PREPAID_TERMS;
/** Payment falls due only once the work is delivered or accepted. */
const AFTER_DELIVERY = AFTER_DELIVERY_TERMS;
const NET_DAYS = /\bnet\s*(\d{1,3})\b/i;

export interface Settlement {
  invoicedAt: string | null;
  collectedAt: string | null;
  dateBasis: { invoiced: string | null; collected: string | null };
  /** Collected money that stays owed against fulfilment or refund; unknown only when nothing in the row decides it. */
  heldAgainstCents: Figure;
  /** When the work's direct cost leaves, from the delivery date the row states. */
  costAt: string | null;
}

/**
 * When the money is invoiced and collected, and how much of it stays owed
 * against fulfilment or refund — read from the opening's own row: its payment
 * terms, its delivery deadline, its acceptance condition and the modelled days
 * to cash measured from when the opening was recorded. A date or hold nothing
 * in the row decides stays unknown and is named; nothing is filled with a guess.
 */
export function settlementOf(one: ModelledOpportunity, price: Figure): Settlement {
  const o = one.opportunity;
  const row = `cash_opportunity:${o.id}`;
  const terms = stated(o.paymentTerms);
  const start = isoDay(o.createdAt);
  const deadline = isoDay(o.deadline);
  const days = one.daysToCash.value;
  const prepaid = terms !== null && PREPAID.test(terms);
  const net = terms ? NET_DAYS.exec(terms) : null;
  const netDays = net ? Number(net[1]) : null;
  const afterDelivery = !prepaid && ((terms !== null && AFTER_DELIVERY.test(terms)) || stated(o.acceptanceCondition) !== null || one.competitiveAward);

  let invoicedAt: string | null = null;
  let invoiced: string | null = null;
  let collectedAt: string | null = null;
  let collected: string | null = null;
  if (start && days !== null && Number.isFinite(days) && days >= 0) {
    collectedAt = plusDays(start, days);
    collected = `${row} recorded ${start}, plus ${days} days to cash (${one.daysToCash.provenance.toLowerCase()})`;
  }
  if (prepaid && start) {
    invoicedAt = start;
    invoiced = `${row} terms "${terms}": invoiced when ordered`;
  } else if (netDays !== null && collectedAt) {
    invoicedAt = plusDays(collectedAt, -netDays);
    invoiced = `${row} terms "${terms}": collection date less ${netDays} days`;
  } else if (deadline && afterDelivery) {
    invoicedAt = deadline;
    invoiced = `${row} invoiced on delivery, by the stated deadline ${deadline}`;
  }
  if (!collectedAt && invoicedAt && netDays !== null) {
    collectedAt = plusDays(invoicedAt, netDays);
    collected = `${invoiced}, plus ${netDays} days`;
  }

  let heldAgainstCents: Figure;
  if (prepaid) {
    // Collected before delivery: all of it is owed back if the work is not delivered.
    heldAgainstCents = derive('held against fulfilment until delivery', 'cents', [price], ([p]) => p ?? 0);
  } else if (afterDelivery) {
    const made = makeFigure({
      meaning: 'held against refund or fulfilment', unit: 'cents', value: 0, status: 'MODELED',
      source: `${row} ${terms ? `terms "${terms}"` : one.competitiveAward ? 'paid on the award\'s completion' : 'acceptance condition'}: collected only after delivery, so nothing stays owed against fulfilment`,
      invalidatedBy: ['a refund, chargeback or warranty right in the agreement'],
    });
    heldAgainstCents = made.ok ? made.figure : unknownFigure('held against refund or fulfilment', 'cents', ['a refund or fulfilment term is stated']);
  } else {
    heldAgainstCents = unknownFigure('held against refund or fulfilment', 'cents', ['a refund or fulfilment term is stated']);
  }
  return { invoicedAt, collectedAt, dateBasis: { invoiced, collected }, heldAgainstCents, costAt: deadline };
}

interface BuiltGraph {
  graph: CausalGraph;
  /** What discovery added, each naming what in the arrangement implied it. */
  discovered: string[];
}

/**
 * One opening's graph, from its own row and modelled inputs — never a fixed
 * template. Each node, relation, action and chain stage exists because a field
 * of this arrangement states or implies it: the payer, channel, offer scope,
 * acceptance condition, payment terms, fulfiller, delivery route, required
 * inputs and capabilities, deadline, money tied up, an award gate, an agreement
 * already made, a dependency on another opening. A role the seed vocabulary has
 * no word for is declared with the reason, and discovery then expands the graph
 * to its fixpoint from the routes and actions, so what Brain added is returned
 * by name. Nothing here comes from a caller.
 */
function buildCausalGraph(one: ModelledOpportunity): BuiltGraph {
  const o = one.opportunity;
  const g = createGraph(`opening:${o.id}`);
  const ok = (r: { ok: boolean }): void => void r;
  const node = (id: string, type: string, label: string, attributes: Record<string, string | number | boolean | null> = {}): void => ok(addNode(g, { id, type, label, attributes }));
  const relate = (id: string, type: string, from: string, to: string): void => {
    if (g.nodes.has(from) && g.nodes.has(to)) ok(addRelation(g, { id, type, from, to }));
  };
  const declare = (kind: 'node' | 'relation', name: string, reason: string): void => ok(declareType(g, kind, name, reason));

  const acquisition = acquisitionOf(one);
  const payer = stated(o.payer);
  const channel = stated(o.reachableChannel);
  const scope = stated(o.offerScope);
  const acceptance = stated(o.acceptanceCondition);
  const terms = stated(o.paymentTerms);
  const fulfiller = fulfillerOf(one);
  const external = fulfiller !== null && !BRAIN_FULFILLER.test(fulfiller);
  const delivery = stated(o.deliveryMethod);
  const deadline = stated(o.deadline);
  const capitalCents = capitalCentsOf(one);
  const days = one.daysToCash.value;
  const timing = terms ?? (days !== null ? `cash after about ${days} days` : '');

  // The offer is what the payer is paying for, in the row's words.
  node('offer', 'offer', scope ?? o.title, {
    mechanism: String(o.mechanism),
    signal: o.opportunitySignal ?? null,
    industry: o.industry ?? null,
    repeatable: one.repeatable,
    acquisition,
    ...(one.estimated ? { estimatedArrangement: one.estimated.arrangementKey } : {}),
  });
  if (payer) node('payer', 'payer', payer);
  if (channel) node('channel', 'channel', channel);
  if (payer && channel) relate('channel-reaches-payer', 'causes', 'channel', 'payer');
  if (payer) relate('payer-pays-offer', 'pays', 'payer', 'offer');
  node('payment', 'payment', terms ? `payment on ${terms}` : 'cleared payment', { daysToCash: days, terms });
  relate('offer-delivers-payment', 'delivers', 'offer', 'payment');

  // How a buyer is won is the arrangement's own, not a funnel every opening shares.
  if (acquisition === 'AGREED') {
    node('contract', 'contract', `agreement already recorded (${one.agreedDeals || 1})`, { agreedValue: one.agreedValue, deals: one.agreedDeals });
    relate('contract-obliges-offer', 'obliges', 'contract', 'offer');
    if (payer) relate('payer-signed-contract', 'authorizes', 'payer', 'contract');
  } else if (acquisition === 'AWARD') {
    node('award', 'approval', `award by ${payer ?? 'the awarding body'}`);
    relate('award-authorizes-offer', 'authorizes', 'award', 'offer');
    node('lost-award', 'failure_mode', 'the award goes to another bidder');
    relate('award-depends-on-loss', 'depends_on', 'award', 'lost-award');
  } else if (acquisition === 'OUTREACH') {
    node('reach', 'acquisition_event', `prospects reached${channel ? ` through ${channel}` : ''}`);
    if (channel) relate('channel-causes-reach', 'causes', 'channel', 'reach');
    relate('reach-causes-offer', 'causes', 'reach', 'offer');
    node('volume', 'capacity_limit', 'deals the market takes', { deals: one.volume.value });
    relate('volume-constrains-offer', 'constrains', 'volume', 'offer');
    node('no-reply', 'failure_mode', 'prospects do not answer');
    relate('reach-depends-on-reply', 'depends_on', 'reach', 'no-reply');
  } else {
    node('no-sale', 'failure_mode', `${payer ?? 'the named buyer'} does not choose us`);
    relate('offer-depends-on-choice', 'depends_on', 'offer', 'no-sale');
  }

  // Who does the work: a supplier the arrangement depends on, or Brain's own capability.
  if (external) {
    node('fulfiller', 'supplier', fulfiller as string);
    relate('fulfiller-delivers-offer', 'delivers', 'fulfiller', 'offer');
    node('supplier-fails', 'failure_mode', `${fulfiller} does not deliver`);
    relate('fulfiller-depends-on-failure', 'depends_on', 'fulfiller', 'supplier-fails');
  } else if (fulfiller) {
    node('fulfiller', 'capability', fulfiller);
    relate('fulfiller-delivers-offer', 'delivers', 'fulfiller', 'offer');
  }
  for (const [i, capability] of (o.requiredCapabilities ?? []).entries()) {
    node(`capability-${i + 1}`, 'capability', capability);
    relate(`offer-requires-capability-${i + 1}`, 'requires', 'offer', `capability-${i + 1}`);
  }
  for (const [i, input] of listed(o.requiredInputs).entries()) {
    node(`input-${i + 1}`, 'resource', input);
    relate(`offer-requires-input-${i + 1}`, 'requires', 'offer', `input-${i + 1}`);
  }
  if (delivery) {
    declare('node', 'delivery_route', 'The arrangement states how its output reaches the payer; no seed type names the route a delivery travels.');
    node('delivery', 'delivery_route', delivery);
    relate('offer-requires-delivery', 'requires', 'offer', 'delivery');
  }
  if (acceptance) {
    node('acceptance', 'acceptance_condition', acceptance);
    relate('payment-requires-acceptance', 'requires', 'payment', 'acceptance');
  }
  if (deadline) {
    node('deadline', 'time_dependency', `by ${deadline}`);
    relate('deadline-constrains-offer', 'constrains', 'deadline', 'offer');
  }
  if (capitalCents !== null && capitalCents > 0) {
    node('capital', 'resource', 'money tied up before it settles', { cents: capitalCents });
    relate('offer-requires-capital', 'requires', 'offer', 'capital');
  }
  if (stated(o.dependsOnId)) {
    declare('node', 'opening', 'This arrangement depends on another opening; no seed type names a business that belongs to the portfolio beside this one.');
    node('upstream', 'opening', `opening ${o.dependsOnId}`, { opportunityId: o.dependsOnId });
    relate('offer-depends-on-upstream', 'depends_on', 'offer', 'upstream');
  }

  // The operation, step by step, as this arrangement requires it.
  const evidence = [`cash_opportunity:${o.id}`, ...(o.sourceClaimId ? [`research_claim:${o.sourceClaimId}`] : [])];
  const permissions = ['the owner\'s approval of this opening'];
  const spending = 'the commercial authority\'s spending limits';
  const steps: string[] = [];
  const step = (action: Omit<OperationalAction, 'prerequisites' | 'evidence'> & { evidence?: string[] }): void => {
    const added = addAction(g, { ...action, prerequisites: steps.length > 0 ? [steps[steps.length - 1] as string] : [], evidence: action.evidence ?? evidence });
    if (added.ok) steps.push(action.id);
  };
  if (acquisition === 'OUTREACH') {
    step({
      id: 'reach', label: `reach buyers${channel ? ` through ${channel}` : ''}`, actor: 'Brain, for the owner', permissions: [...permissions, spending],
      effect: 'prospects hear of the offer and some answer', timing: 'inside the goal\'s window',
      externalDependencies: [channel ?? 'the owner\'s sending accounts'], completionCondition: 'an interested prospect has answered',
    });
  }
  if (acquisition === 'AWARD') {
    step({
      id: 'bid', label: `bid for ${o.title}`, actor: 'Brain, for the owner', permissions: [...permissions, spending],
      effect: 'a compliant bid is on file', timing: deadline ? `before ${deadline}` : 'before the solicitation closes',
      externalDependencies: [payer ?? 'the awarding body'], completionCondition: 'the award is announced',
    });
  }
  if (acquisition !== 'AGREED') {
    step({
      id: 'agree', label: `agree terms with ${payer ?? 'the buyer'}`, actor: 'Brain, for the owner', permissions,
      effect: `${payer ?? 'the buyer'} commits to pay for ${scope ?? o.title}`, timing: deadline ? `before ${deadline}` : 'inside the goal\'s window',
      externalDependencies: [payer ?? 'the buyer'], completionCondition: 'a signed or recorded agreement exists',
    });
  }
  if (capitalCents !== null && capitalCents > 0) {
    step({
      id: 'fund', label: 'commit the money the work ties up', actor: 'the owner, through the commercial authority', permissions: [spending],
      effect: `${(capitalCents / 100).toFixed(2)} ${o.currency} is committed until it settles`, timing: 'before fulfilment starts',
      externalDependencies: ['the owner\'s account'], completionCondition: 'the commitment is recorded inside its ceiling',
    });
  }
  step({
    id: 'fulfil', label: `deliver ${scope ?? o.title}${delivery ? ` by ${delivery}` : ''}`, actor: fulfiller ?? 'a fulfiller nobody has named yet', permissions: external ? [...permissions, spending] : permissions,
    effect: 'the output reaches the payer', timing: deadline ? `by ${deadline}` : 'not established',
    externalDependencies: [...(external ? [fulfiller as string] : []), ...listed(o.requiredInputs)], completionCondition: 'the output is delivered',
  });
  if (acceptance) {
    step({
      id: 'accept', label: 'obtain acceptance', actor: payer ?? 'the buyer', permissions: ['none'],
      effect: 'the delivery is accepted', timing: 'after delivery', externalDependencies: [payer ?? 'the buyer'], completionCondition: acceptance,
    });
  }
  step({
    id: 'collect', label: `collect from ${payer ?? 'the buyer'}`, actor: 'Brain, for the owner', permissions,
    effect: 'cash clears into the owner\'s account', timing: timing || 'days to cash not established',
    externalDependencies: [payer ?? 'the buyer'], completionCondition: 'the payment is cleared into the owner\'s account',
  });

  const price = figureOf(one.price, 'price per deal', 'cents', 100);
  const cost = figureOf(one.directCost, 'direct cost per deal', 'cents', 100);
  const settlement = settlementOf(one, price);
  ok(addMoneyRoute(g, {
    id: 'sale',
    payer: payer ?? '',
    for: scope ?? o.title,
    terms: timing,
    channel: acquisition === 'AGREED' ? (channel ?? 'the agreement already recorded') : (channel ?? ''),
    invoicedAt: settlement.invoicedAt,
    collectedAt: settlement.collectedAt,
    dateBasis: settlement.dateBasis,
    collectedCents: price,
    heldAgainstCents: settlement.heldAgainstCents,
    // The deal's direct cost is an outflow whether or not anybody has priced it: an unknown cost stays on the route as unknown.
    outflows: [{ to: external ? (fulfiller as string) : 'direct cost of delivery', reason: 'cost of one deal', amountCents: cost.value, at: settlement.costAt }],
  }));
  recordClaim(g, 'price', price);
  recordClaim(g, 'directCost', cost);
  if (acquisition === 'OUTREACH') recordClaim(g, 'respond', figureOf(one.respond, 'reply rate', 'ratio'));
  if (acquisition !== 'AGREED') recordClaim(g, 'close', figureOf(one.close, acquisition === 'AWARD' ? 'award rate' : 'close rate', 'ratio'));
  const expanded = expandToFixpoint(g);
  return { graph: g, discovered: expanded.ok ? expanded.value.map((d) => d.because) : [expanded.reason] };
}

/**
 * An opening's money route, read with its outflow's own figure.
 *
 * `readMoneyRoute` carries an outflow as a bare amount and reads the stated
 * total as CONTRACTED from "route outflows", whatever the amount actually was.
 * The one outflow an opening's route has is its direct cost per deal, priced
 * from the `directCost` claim — often ASSUMED or MODELED — so reading it as
 * contracted raised the derived "free to use" figure's status and dropped the
 * cost's source. Here the free amount is derived from the claim itself, so its
 * status is no stronger than the cost's and its lineage points at the claim.
 * The arithmetic, the gaps, the ledger and the break-even are the route's own
 * reading, unchanged. A route whose outflows are not the one cost outflow the
 * claim priced is read as the route states it: no claim is attached to an
 * amount it did not produce.
 */
function readOpeningRoute(g: CausalGraph, route: MoneyRoute): MoneyRouteReading {
  const reading = readMoneyRoute(route);
  const cost = currentClaim(g, 'directCost');
  const only = route.outflows.length === 1 ? route.outflows[0] : undefined;
  if (!cost || !only || only.amountCents !== cost.value) return reading;
  const outflow: Figure = { ...cost, meaning: 'outflows', source: cost.source ? `claim directCost: ${cost.source}` : 'claim directCost' };
  const freeCents = derive('free to use', 'cents', [route.collectedCents, route.heldAgainstCents, outflow], ([collected, held, out]) => (collected ?? 0) - (held ?? 0) - (out ?? 0));
  return { ...reading, freeCents };
}

/** One opening's graph, from its own row and modelled inputs. Nothing here comes from a caller. */
export function causalGraphOf(one: ModelledOpportunity): CausalGraph {
  return buildCausalGraph(one).graph;
}

/** The opening's own chain: only the stages its route to money passes through. */
function chainOf(one: ModelledOpportunity, contacts: number): ChainReading {
  const acquisition = acquisitionOf(one);
  const stages: ChainStage[] = [];
  if (acquisition === 'OUTREACH') {
    stages.push({ name: 'reply', yield: figureOf(one.respond, 'reply rate', 'ratio') });
    stages.push({ name: 'close', yield: figureOf(one.close, 'close rate', 'ratio'), capacity: figureOf(one.volume, 'deals the market takes', 'deals') });
  } else if (acquisition === 'AWARD') {
    stages.push({ name: 'award', yield: figureOf(one.close, 'award rate', 'ratio') });
  } else if (acquisition === 'NAMED_BUYER') {
    stages.push({ name: 'close', yield: figureOf(one.close, 'close rate', 'ratio') });
  }
  // An agreement already recorded passes no acquisition stage: its deals are the ones agreed.
  const start = acquisition === 'OUTREACH' ? contacts : acquisition === 'AGREED' ? Math.max(1, one.agreedDeals) : 1;
  return passVolume(start, stages);
}

/** The causal reading of the openings a combination holds, from the rows that built it; null when none. */
export function causalOf(openings: ModelledOpportunity[], demand: DemandEstimate[], daysLeft: number | null = null): PortfolioCausal | null {
  if (openings.length === 0) return null;
  const built = openings.map(buildCausalGraph);
  const graphs = built.map((one) => one.graph);
  const linked = graphs.length > 1 ? linkGraphs('portfolio', graphs) : null;
  const shared = linked && linked.ok ? linked.value.shared : [];
  const chains = openings.map((one) => chainOf(one, demand.find((d) => d.opportunityId === one.opportunity.id)?.contacted.p50 ?? 0));
  const routes = built.map(({ graph }) => readOpeningRoute(graph, [...graph.routes.values()][0]!));
  const context: WhatIfContext = { openings, graphs, chains, routes, shared, daysLeft };
  const members: OpeningCausal[] = openings.map((one, i) => {
    const { graph: g, discovered } = built[i] as BuiltGraph;
    const route = routes[i] as MoneyRouteReading;
    const whatIf = whatIfOf(context, i);
    return {
      opportunityId: one.opportunity.id,
      title: one.opportunity.title,
      nodes: g.nodes.size,
      relations: g.relations.size,
      actions: g.actions.size,
      route,
      chain: chains[i] as ChainReading,
      discovered,
      unknowns: [...route.gaps, ...whatIf.flatMap((answer) => answer.unknowns.map((one) => one.unknown))],
      whatIf,
      decomposition: decompositionOf(one, g),
    };
  });
  const seen = new Set<string>();
  const decisionUnknowns = members.flatMap((one) => one.whatIf.flatMap((answer) => answer.unknowns)).filter((one) => {
    const key = `${one.opportunityId}|${one.unknown}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    members,
    shared,
    // Built after the what-ifs, so a viable branch they opened is in the complete account.
    account: linked && linked.ok ? fullAccount((linkGraphs('portfolio', graphs) as { ok: true; value: { graph: CausalGraph } }).value.graph) : fullAccount(graphs[0] as CausalGraph),
    decisionUnknowns,
  };
}

/* ------------------------------------------------------------------------- */
/* Asking the graph: what-if, propagated across connected openings          */
/* ------------------------------------------------------------------------- */

interface WhatIfContext {
  openings: ModelledOpportunity[];
  graphs: CausalGraph[];
  chains: ChainReading[];
  routes: MoneyRouteReading[];
  shared: SharedDependency[];
  daysLeft: number | null;
}

/** The other openings a member node of opening i is shared with, through one party or resource. */
function sharedWith(context: WhatIfContext, i: number, node: string): { index: number; via: string }[] {
  const id = `${(context.graphs[i] as CausalGraph).subject}::${node}`;
  const out: { index: number; via: string }[] = [];
  for (const dep of context.shared) {
    if (!dep.members.includes(id)) continue;
    for (const member of dep.members) {
      const subject = member.slice(0, member.indexOf('::'));
      const index = context.graphs.findIndex((g) => g.subject === subject);
      if (index >= 0 && index !== i && !out.some((one) => one.index === index)) out.push({ index, via: `shares the ${dep.type} ${dep.label}` });
    }
  }
  return out;
}

const centsOf = (figure: Figure): number | null => (figure.status === 'UNKNOWN' ? null : figure.value);

/**
 * The decision questions the owner asks of a business, asked of this
 * opening's own graph on every evaluation rather than only when somebody posts
 * one: what changes if the buyer prepays, what breaks if the supplier is late,
 * where an added $1,000 of advertising goes. Each answer carries the change
 * through the money route, cash timing, capital and the chain, to this opening
 * and to every opening a shared party or resource ties to it; a change that
 * opens a different viable route adds it to the graph as a branch; and what the
 * answer depends on that nobody established is sent to research or to an
 * authorized action. Nothing is filled in: an unknown input makes its answer
 * unknown and says so.
 */
function whatIfOf(context: WhatIfContext, i: number): WhatIfAnswer[] {
  const one = context.openings[i] as ModelledOpportunity;
  const o = one.opportunity;
  const g = context.graphs[i] as CausalGraph;
  const chain = context.chains[i] as ChainReading;
  const reading = context.routes[i] as MoneyRouteReading;
  const base = [...g.routes.values()][0]!;
  const payer = stated(o.payer) ?? 'the buyer';
  const answers: WhatIfAnswer[] = [];
  const days = one.daysToCash.value;
  const capital = capitalCentsOf(one);
  const price = centsOf(base.collectedCents);
  const costKnown = base.outflows.every((out) => out.amountCents !== null && Number.isFinite(out.amountCents));
  const cost = costKnown ? base.outflows.reduce((sum, out) => sum + (out.amountCents ?? 0), 0) : null;

  // 1. Prepayment: the payer pays in full before delivery.
  if (!/\b(pre-?paid|prepay|up-?front|in advance)\b/i.test(base.terms)) {
    const unknowns: DecisionUnknown[] = [{ opportunityId: o.id, unknown: `whether ${payer} will pay in full before delivery`, sendTo: 'authorized action' }];
    const branchRoute = {
      ...base,
      id: 'sale:prepaid',
      terms: 'paid in full before delivery',
      heldAgainstCents: derive('held against fulfilment until delivery', 'cents', [base.collectedCents], ([p]) => p ?? 0),
    };
    const branchReading = readOpeningRoute(g, branchRoute);
    const capitalAfter = capital === null ? null : price === null ? null : Math.max(0, capital - price);
    const marginAfterDelivery = price !== null && cost !== null ? price - cost : null;
    const viable = marginAfterDelivery !== null && marginAfterDelivery >= 0;
    if (price === null) unknowns.push({ opportunityId: o.id, unknown: 'the price per deal', sendTo: 'research' });
    if (cost === null) unknowns.push({ opportunityId: o.id, unknown: 'the direct cost per deal', sendTo: 'research' });
    if (viable) addMoneyRoute(g, branchRoute);
    const freed = capital !== null && capitalAfter !== null ? capital - capitalAfter : null;
    const effects: PropagatedEffect[] = [{
      opportunityId: o.id, title: o.title, via: 'the opening changed',
      before: { freeCents: reading.freeCents.value, daysToCash: days, capitalCents: capital },
      after: { freeCents: branchReading.freeCents.value, freeCentsOnDelivery: marginAfterDelivery, daysToCash: days === null ? null : 0, capitalCents: capitalAfter },
      note: price === null
        ? 'the price is unknown, so neither the hold nor the capital it would free can be computed'
        : `the whole ${price} cents collected is held against fulfilment until delivery, then released; cash arrives at order instead of after ${days ?? 'an unknown number of'} days`,
    }];
    // Capital the prepayment frees is the goal's shared ceiling: every other opening that ties money up gets the room.
    if (freed !== null && freed > 0) {
      context.openings.forEach((other, j) => {
        const need = capitalCentsOf(other);
        if (j === i || need === null || need <= 0) return;
        effects.push({
          opportunityId: other.opportunity.id, title: other.opportunity.title, via: 'draws on the same capital ceiling',
          before: { capitalCents: need, ceilingRoomFreedCents: 0 }, after: { capitalCents: need, ceilingRoomFreedCents: freed },
          note: `${freed} cents of the ceiling this opening no longer ties up can fund ${need <= freed ? 'all' : 'part'} of this opening's ${need} cents`,
        });
      });
    }
    answers.push({
      id: `${o.id}:prepaid`, opportunityId: o.id,
      question: `What happens if ${payer} prepays?`,
      change: `terms "${base.terms || 'unstated'}" → paid in full before delivery`,
      effects, breaks: [],
      branch: {
        routeId: 'sale:prepaid', viable,
        why: viable
          ? `prepaid, the deal still leaves ${marginAfterDelivery} cents once delivery releases the hold, and cash arrives at order`
          : marginAfterDelivery === null ? 'not established: the price or the direct cost is unknown' : `prepaid, the deal still loses ${-marginAfterDelivery} cents after delivery`,
      },
      unknowns,
    });
  }

  // 2. The supplier is late: what stops, here and in every opening that depends on the same supplier.
  if (g.nodes.get('fulfiller')?.type === 'supplier') {
    const supplier = g.nodes.get('fulfiller')!.label;
    const traced = traceGraph(g, 'fulfiller', 'forward');
    const breaks = [...new Set((traced?.reached ?? []).filter((r) => r.node.type !== 'failure_mode').map((r) => `${r.node.type}: ${r.node.label}`))];
    for (const step of ['fulfil', 'accept', 'collect']) if (g.actions.has(step)) breaks.push(`action: ${g.actions.get(step)!.label}`);
    const affected = [{ index: i, via: `fulfilled by ${supplier}` }, ...sharedWith(context, i, 'fulfiller')];
    const effects: PropagatedEffect[] = affected.map(({ index, via }) => {
      const member = context.openings[index] as ModelledOpportunity;
      const d = member.daysToCash.value;
      const slack = context.daysLeft !== null && d !== null ? Math.max(0, Math.floor(context.daysLeft - d)) : null;
      return {
        opportunityId: member.opportunity.id, title: member.opportunity.title, via,
        before: { daysToCash: d, freeCentsPerDeal: (context.routes[index] as MoneyRouteReading).freeCents.value },
        after: { daysToCashPerDayLate: d === null ? null : 1, toleratesDelayDays: slack },
        note: slack === null
          ? 'each day the supplier is late moves collection a day later; when that passes the goal\'s deadline is unknown'
          : `each day late moves collection a day later; after ${slack} days late the cash lands past the goal's deadline and does not count`,
      };
    });
    answers.push({
      id: `${o.id}:supplier-late`, opportunityId: o.id,
      question: `What breaks if ${supplier} delivers late?`,
      change: `${supplier} delivers later than planned`,
      effects, breaks, branch: null,
      unknowns: [{ opportunityId: o.id, unknown: `how reliably ${supplier} delivers on time`, sendTo: 'research' }],
    });
  }

  // 3. An added $1,000 of advertising: where it goes, and whether a constraint stops it becoming sales.
  if (acquisitionOf(one) === 'OUTREACH') {
    const channel = stated(o.reachableChannel) ?? 'the outreach channel';
    const cap = chain.stages.find((stage) => stage.capped);
    const unknowns: DecisionUnknown[] = [];
    if (!cap) unknowns.push({ opportunityId: o.id, unknown: `how many buyers $1,000 of advertising reaches through ${channel}, and at what reply rate as spend grows`, sendTo: 'research' });
    const effects: PropagatedEffect[] = [{
      opportunityId: o.id, title: o.title, via: 'the opening changed',
      before: { outputUnits: chain.outputUnits },
      after: { outputUnits: cap ? chain.outputUnits : null },
      note: cap
        ? `${cap.name} already caps sales, so the $1,000 buys no more deals here`
        : 'the spend enters at reach; what it buys is unknown, so sales after it are unknown rather than the old rate scaled up',
    }];
    for (const { index, via } of sharedWith(context, i, 'channel')) {
      const other = context.chains[index] as ChainReading;
      effects.push({
        opportunityId: (context.openings[index] as ModelledOpportunity).opportunity.id, title: (context.openings[index] as ModelledOpportunity).opportunity.title, via,
        before: { outputUnits: other.outputUnits }, after: { outputUnits: null },
        note: 'the same channel carries this opening too: added spend competes for its buyers, so its sales after the change are unknown',
      });
    }
    answers.push({
      id: `${o.id}:advertising`, opportunityId: o.id,
      question: 'Where does an added $1,000 of advertising go?',
      change: `100000 cents more spent reaching buyers through ${channel}`,
      effects, breaks: [], branch: null, unknowns,
    });
  }
  return answers;
}

/**
 * An opening Brain itself fulfils is an AI business; it is decomposed into the
 * same observable causal subproblems as any other, with what its row already
 * says toward each attached and every one left UNKNOWN until observed.
 */
function decompositionOf(one: ModelledOpportunity, g: CausalGraph): Subproblem[] | null {
  const fulfiller = fulfillerOf(one);
  if (fulfiller === null || !BRAIN_FULFILLER.test(fulfiller)) return null;
  const o = one.opportunity;
  const route = [...g.routes.values()][0];
  const decomposed = decompose(new Map(), [], {
    demand: stated(o.payer),
    access: stated(o.reachableChannel),
    capability: `fulfilled by ${fulfiller}${o.requiredCapabilities.length > 0 ? `; needs ${o.requiredCapabilities.join(', ')}` : ''}`,
    'unit-cost': one.directCost.value === null ? null : `${one.directCost.value} ${o.currency} per deal (${one.directCost.provenance.toLowerCase()})`,
    capacity: one.volume.value === null ? null : `${one.volume.value} deals the market takes (${one.volume.provenance.toLowerCase()})`,
    purchase: one.agreed ? `${one.agreedDeals} agreement(s) recorded` : null,
    acceptance: stated(o.acceptanceCondition),
    payment: stated(o.paymentTerms),
    obligations: route && route.outflows.length > 0 ? route.outflows.map((out) => `${out.to}: ${out.reason}`).join('; ') : null,
    failure: null,
  });
  return decomposed.ok ? decomposed.subproblems : null;
}
