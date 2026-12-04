/**
 * Several activities toward one target, under the constraints they share.
 *
 * Individual readings cannot be summed. Two openings that each need the
 * owner's whole week cannot both run; money one returns on day 6 can fund one
 * that starts on day 8 and not one that starts on day 3; two openings exposed
 * to the same market shock fail together, so their combined chance is not the
 * product of their chances. This module evaluates a *combination* world by
 * world:
 *
 *   * every activity's settled cash and days-to-cash are drawn jointly from its
 *     own samples, with activities sharing a risk group drawn through a common
 *     factor (a Gaussian copula with the declared correlation);
 *   * capacity resources (hours, a vehicle, a licence slot) are checked per
 *     combination — over capacity, the combination is infeasible, not trimmed;
 *   * capital is recycled in start order: an activity may start only if the
 *     starting capital plus cash already settled by its start day covers what
 *     it ties up, otherwise it does not run in that world;
 *   * only cash that settles by the deadline counts toward the target.
 *   * a resource an activity needs (a platform, a supplier) is drawn up or down
 *     once per world, so every activity that needs it fails in the same
 *     worlds; streams sharing a resource are never summed at their best case.
 *     `quant/graph.ts` reads shared-resource streams through this evaluator,
 *     so there is one treatment of shared capacity, risk and failure.
 *
 * Search is exhaustive over subsets up to `EXHAUSTIVE_LIMIT` activities and
 * greedy beyond it. The answer is a share of worlds; it is a probability only
 * when every activity's samples rest on evidence (`justified`), and the result
 * says which.
 */
import { inverseNormal, makeRng, normalCdf } from '../scenario/random.ts';
import { capitalTurnover, objectiveScore, type RouteObjective } from './deadline.ts';
import { challengePlan, type ChallengeSummary, type PlanChallengeOptions } from './challenge.ts';
import { modelChallengeFor } from './modelChallenge.ts';

export interface Activity {
  key: string;
  /**
   * What its world resample is seeded by, when not its key. A key may carry a
   * database identifier, and the same activity under another identifier must
   * read the same worlds (an identifier is not economic content): a caller
   * whose key holds one names here the stable position its samples were drawn
   * at (goals: the opening's index and share, the same seed its demand worlds
   * were drawn from). Absent, the key.
   */
  stream?: string;
  label: string;
  /** Cash it settles, per world (major units). Paired with `days`. */
  cash: number[];
  /** Days from start until that cash is usable, per world. */
  days: number[];
  /** True when its samples rest on evidence and may be read as probabilities. */
  justified: boolean;
  /** Capacity used: resource → amount (hours, units). */
  uses?: Record<string, number>;
  /** Money it ties up at its start. */
  capital?: number;
  /** The day it starts. */
  startDay?: number;
  /** A shared risk: activities in one group move together. */
  riskGroup?: string;
  /** Keys it cannot run alongside (one market, one buyer, one slot). */
  excludes?: string[];
  /**
   * Resources it cannot run without (a platform, a supplier, a licence). In a
   * world where any of them has failed it settles nothing and the capital it
   * tied up does not come back. Each needs a failure probability in the
   * problem's `resourceFailure`; one without is refused, never assumed reliable.
   * Activities needing the same resource fail together in the same worlds.
   */
  needs?: string[];
  /**
   * Money it pays out in each world, paired with `cash` by index (what it buys
   * to fulfil, what it pays a subcontractor, what it spends to reach buyers).
   * Read against the problem's `spendCeiling`, because a spending limit binds on
   * the combination in one world, never on an activity's average.
   */
  spend?: number[];
  /**
   * Its spend is paid from the buyer's own prepayment (§99 prepaid
   * fulfilment): it still leaves the cash kept, but it does not count against
   * the spending ceiling, which limits the owner's money only.
   */
  ceilingExempt?: boolean;
  /**
   * Part of its cash that arrives earlier than the rest (a deposit at signing),
   * paired with `cash` by index: `cash` is then the balance, at `days`.
   */
  early?: { cash: number[]; days: number[] };
  /** Deals it closes per sample, paired with `cash`: the units a market cap counts. */
  deals?: number[];
  /**
   * The market its deals come from. Activities naming one market share it: in
   * a world their deals together never exceed the market's volume, drawn once
   * (`marketVolume`, paired with `cash`), and each member is cut in proportion.
   */
  market?: string;
  marketVolume?: number[];
  /** It may start only once some member's cash has settled by its start day (first proof). */
  requiresProof?: boolean;
  /**
   * The same activity's samples when a gate (a purchase made after proof)
   * has opened in the world: read instead of `cash`/`days`/`spend`/`deals`.
   */
  gated?: { gate: string; cash: number[]; days: number[]; spend?: number[]; deals?: number[]; early?: { cash: number[]; days: number[] } };
  /**
   * What the samples rest on. Absent means nothing is stated, which is never read
   * as favourable: a probability claim needs a stated sample size.
   */
  evidence?: {
    /**
     * Independent real observations behind the samples (not the number of
     * simulated draws). A goal's portfolio states it in events — the weakest
     * evidenced input's worth (Q2-2) — never in studies.
     */
    sampleSize?: number;
    /**
     * Why this activity's figure cannot be verified whatever its sample: an
     * input that rests on one comparable, on unsized rates only, or on a fixed
     * behavioural rate nobody sized. Each is a validation problem, by name.
     */
    unverifiable?: string[];
    /** The research that would make each unverifiable input verifiable, by name (Q2-6). */
    researchNeeds?: string[];
    /** True when conditions have changed since the observations, so they may not transfer. */
    conditionsChanged?: boolean;
    /**
     * The market's own historical record, acquired from research and outcomes
     * (`quant/history.ts`, CAUSAL-14-7): bid/win counts, transaction counts,
     * actual prices. Its bids are real outcomes of the behavioural rate, so
     * when no sample is otherwise stated they are the sample; what it lacks is
     * a research need, never a favourable assumption.
     */
    history?: {
      sampleSize?: number;
      winRate?: { wins: number; bids: number };
      marketTransactions?: number;
      priceObservations: number;
      sources: string[];
      researchNeeds: string[];
    };
  };
}

/** A control whose effect on the downside is measured, not asserted. */
export interface Safeguard {
  key: string;
  kind: 'INDEPENDENT_CHANNEL' | 'DIVERSIFIED_COUNTERPARTY' | 'RESERVE_CAPACITY' | 'FASTER_CASH_CYCLE' | 'CONTINGENCY';
  /** Members of a risk group stop sharing its shock (independent channel, diversified counterparty). */
  decorrelate?: string[];
  /** Added capacity per resource (reserve capacity). */
  capacityBonus?: Record<string, number>;
  /** Multiplies days-to-cash of the named activities, 0 < f <= 1 (faster cash cycle). */
  daysFactor?: { activities: string[]; factor: number };
  /** Added starting capital held back for contingency. */
  capitalBonus?: number;
}

export interface PortfolioProblem {
  activities: Activity[];
  target: number;
  deadlineDays: number;
  /** Capacity per resource. A resource no activity names is ignored. */
  capacity?: Record<string, number>;
  startingCapital?: number;
  /** Correlation within a risk group, 0–0.95. */
  riskCorrelation?: Record<string, number>;
  /** Total money the combination may pay out in one world. A world over it does not reach the target. */
  spendCeiling?: number;
  /** Probability, for the period, that a resource some activity `needs` fails. */
  resourceFailure?: Record<string, number>;
  /** Controls to quantify against the best combination, over the same worlds. */
  safeguards?: Safeguard[];
  /**
   * What reaching the target means. `SETTLED` (the default, for callers whose
   * target is gross receipts): cash settled by the deadline. `KEPT` (a goal's
   * cash target, §99): settled cash less everything the combination paid out
   * — its direct costs, buyer-funded or not, and `fixedCost`.
   */
  reachOn?: 'SETTLED' | 'KEPT';
  /** Money already committed outside the activities (capacity or channels bought before proof); it leaves the cash kept in every world. */
  fixedCost?: number;
  /**
   * Purchases made only after proof (§99 Q-7): in a world, a gate opens at
   * `day` only if some cash has settled by then and the capital left covers
   * its first `tranche`; then `cost` is paid, and activities naming it read
   * their `gated` samples. A gate no member names is never bought.
   */
  gates?: Array<{ id: string; day: number; tranche: number; cost: number }>;
  /**
   * Reach of a combination under parameter uncertainty (Q2-2): the caller, who
   * knows what each activity's samples were built from, redraws the evidenced
   * parameters in an outer loop and returns the reach of each draw. When
   * given, `assess` reads its claim from the fifth percentile of those reaches
   * rather than from a binomial interval on one reach.
   */
  parameterReach?: (keys: string[]) => ParameterReach | null;
  worlds?: number;
  seed?: number;
  /**
   * What the challenge of the recommendation may add (CHAL-33): facts behind
   * each activity, independent checks, an acceptance or an actual result. The
   * plan alone decides how deep it goes. `false` only for a caller that reads
   * nothing but the ranking; a plan read never passes it.
   */
  challenge?: PlanChallengeOptions | false;
  /**
   * The activities a held combination may be built from (a goal plan: those
   * whose price is established). When given, the result also carries
   * `bestEligible`, the strongest feasible combination of only these,
   * searched the way `best` is (exhaustively, or greedily over just these) on
   * the same worlds. A reader that cannot hold `best` reads this instead of
   * the first eligible entry of the truncated `ranked`, which depended on how
   * many ineligible combinations happened to rank above it (planMetamorphic P6).
   */
  eligible?: (key: string) => boolean;
}

/** One input whose uncertainty limits the fifth-percentile reach, and what would settle it (Q2-6). */
export interface LimitingInput {
  /** The opening(s) it belongs to. */
  opportunityIds: string[];
  /** The input, by name ("close rate"). */
  input: string;
  /** The planned-opening field it is (`close`, `respond`, `daysToCash`…), so evidence behind it can be found (W-12). */
  field?: string;
  /** |Spearman ρ| between the input's draw and the reach of that draw: its share of the uncertainty that matters. */
  sensitivity: number;
  have: { tier: string; events: number; populations: number; sizedPopulations: number };
  /** The research that would narrow it, in words a researcher can act on. */
  need: string;
}

export interface ParameterReach {
  /** Reach of the combination at each outer draw of the parameters. */
  draws: number[];
  /** EVIDENCE when every drawn parameter rests on evidence; ASSUMED_RANGES when some are swept bounds. */
  basis: 'EVIDENCE' | 'ASSUMED_RANGES';
  /** Inputs ranked by how much their uncertainty moves reach. */
  limiting: LimitingInput[];
  /** Simulated worlds per draw: stated so nobody reads them as evidence. */
  innerWorlds: number;
}

export interface PortfolioReading {
  keys: string[];
  /** Share of worlds reaching the target by the deadline. */
  reach: number;
  settledP10: number;
  settledP50: number;
  settledP90: number;
  /** Share of worlds in which some member could not start for want of capital. */
  capitalShort: number;
  /** Share of worlds in which the spending ceiling bound: some member's sales were cut to what it still funds (`ceilingShare`; 0 when there is none). */
  overSpend: number;
  /** Median cash kept (settled less paid out) across worlds. */
  keptP50?: number;
  /** Median deals closed across worlds, when members state their deals. */
  dealsP50?: number;
  /**
   * Risk-adjusted collectible contribution: the mean over every world of the
   * cash its members settle by the deadline less everything they paid out —
   * a world where a member never started or its cash landed late contributes
   * what it actually collected, so the risk is in the average, not beside it.
   * Gross settled cash (the percentiles above) is kept distinct from it.
   */
  contribution: number;
  /** That contribution per unit of capital tied up per day of cycle (`capitalTurnover`). */
  capitalTurnover: number;
  feasible: boolean;
  /** Why it cannot run at all, when it cannot. */
  infeasibleBecause: string | null;
  basis: 'PROBABILITY' | 'COVERAGE';
}

export interface PortfolioResult {
  best: PortfolioReading | null;
  /** The best few, then every single activity, for comparison. */
  ranked: PortfolioReading[];
  singles: PortfolioReading[];
  /** Combinations refused before any world was drawn. */
  refused: Array<{ keys: string[]; reason: string }>;
  searched: number;
  /** What the best combination's number may be called. Added alongside, never replacing, the readings. */
  assurance?: Assurance;
  /** Measured change to the downside from each safeguard, on the identical worlds. Present when safeguards were given. */
  safeguardEffects?: SafeguardEffect[];
  /**
   * The challenge's repair, adopted (CHAL-33): the combination the optimizer
   * first ranked best rode on a shared dependency whose failure the challenge
   * measured as blocking, and its recommended independent substitute or
   * reduced commitment survives that failure, so `best` is the repaired plan,
   * recomputed on the same worlds, with its own assurance and challenge. The
   * original stays in `ranked` and is reported here with the finding that
   * replaced it. Absent when nothing was adopted.
   */
  adoption?: ChallengeAdoption;
  /** The strongest feasible combination of only `problem.eligible` activities; present only when `eligible` was given. */
  bestEligible?: PortfolioReading | null;
  /**
   * `bestEligible`'s own assurance, challenge bound, read on the same worlds as `best`'s (invariant 39; glass ball 1,
   * 2026-12-04). Present only when `bestEligible` is a different combination from `best`: a caller that holds the
   * eligible combination judges it on this, never on `best`'s assurance. No repair is adopted on it.
   */
  eligibleAssurance?: Assurance | null;
}

export interface ChallengeAdoption {
  kind: 'INDEPENDENT_SUBSTITUTE' | 'REDUCED_COMMITMENT';
  exposure: string;
  description: string;
  from: { keys: string[]; reach: number };
  to: { keys: string[]; reach: number };
  /** The blocking finding the original plan failed on: the assumption, its test and the safer structure. */
  because: { assumption: string; test: string; saferStructure: string };
  /** The original plan's challenge, kept so the reason it was replaced stays readable. */
  original: ChallengeSummary;
}

export interface SafeguardEffect {
  key: string;
  kind: Safeguard['kind'];
  reachBefore: number;
  reachAfter: number;
  /** Change in the share of worlds reaching the target (positive helps). */
  reachChange: number;
  /** Change in the tenth-percentile settled cash: the bad-world outcome. */
  downsideChange: number;
  capitalShortChange: number;
}

export type AssuranceStatus = 'CLAIMS_AT_LEAST_90' | 'RANGE' | 'CALIBRATION_UNAVAILABLE';

export interface Assurance {
  status: AssuranceStatus;
  /** The strongest defensible range for reaching the target; null when calibration is unavailable. */
  range: { low: number; high: number } | null;
  /** True only when status is CLAIMS_AT_LEAST_90. */
  claimsAtLeast90: boolean;
  /** Share of simulated worlds reaching the target. Coverage of scenarios; not a probability unless status says so. */
  coverage: number | null;
  /** Inputs that make the figure a validation problem, never a favourable assumption. */
  validationProblems: string[];
  /** Tail: what the tenth-percentile world settles, against the target. */
  tailSettledP10: number | null;
  /**
   * The historical market data each member's figure used (CAUSAL-14-7): where
   * its sample came from, the bid/win record and transaction counts acquired,
   * and the sources. Empty when no member carried any history.
   */
  history?: Array<{
    key: string;
    sampleFrom: 'STATED' | 'HISTORY' | 'NONE';
    sampleSize: number | null;
    winRate: { wins: number; bids: number; rate: number } | null;
    marketTransactions: number | null;
    priceObservations: number;
    sources: string[];
  }>;
  /** Historical data a member still needs before its figure is calibrated: targeted research, not an assumption. */
  researchNeeds?: string[];
  /**
   * The smallest evidence behind any member, in events, and where it came
   * from: what `range` is read over. Structured, so no reader parses `reason`.
   */
  sample?: { events: number | null; from: 'STATED' | 'HISTORY' | 'NONE' };
  /**
   * The reach of the best combination under parameter uncertainty, always
   * stated when it was computed: its 5th, 50th and 95th percentiles over the
   * outer draws. With basis ASSUMED_RANGES it is sensitivity to assumptions,
   * never a probability. Present even when calibration is unavailable.
   */
  parameterInterval?: { low: number; p50: number; high: number; draws: number; basis: ParameterReach['basis'] } | null;
  /** The inputs that most limit the fifth-percentile reach (Q2-6). */
  limitingInputs?: LimitingInput[];
  /**
   * The independent challenge of the recommendation, at the depth its
   * consequence earns (CHAL-33, `quant/challenge.ts` `challengePlan`): the
   * assumptions that matter, the test of each and a safer structure, shared
   * exposures with substitutes or reduced commitment recomputed on the same
   * worlds, and the four kinds of figure kept apart. Set by `optimizePortfolio`
   * on every result that has a best combination; it travels wherever the
   * assurance does.
   */
  challenge?: ChallengeSummary;
  reason: string;
}

/**
 * The sample behind one activity's figure. A stated sample (the observations
 * its inputs were reconstructed from) stands; where none is stated, the bids
 * of the market's acquired bid/win history are real outcomes of the very rate
 * the figure rests on and are the sample. An absent sample is never read as a large one.
 */
export function effectiveSample(one: Activity): { size: number | undefined; from: 'STATED' | 'HISTORY' | 'NONE' } {
  // A sample is a count of real observations: an infinite or non-numeric one
  // is no sample at all, and would collapse the interval to a certainty.
  const stated = one.evidence?.sampleSize;
  if (stated !== undefined && Number.isFinite(stated)) return { size: stated, from: 'STATED' };
  const fromHistory = one.evidence?.history?.sampleSize;
  if (fromHistory !== undefined && Number.isFinite(fromHistory) && fromHistory > 0) return { size: fromHistory, from: 'HISTORY' };
  return { size: undefined, from: 'NONE' };
}

/**
 * The least evidence a member's figure may rest on. On a goal's portfolio it
 * is counted in events (Q2-2, 2026-11-14), not in studies: three comparables
 * of 200 contacts each are worth what their spread allows (~40 events), where
 * read as "3 studies" they could never pass however large each was.
 */
export const MIN_EVIDENCE_SAMPLE = 20;
/** The fifth percentile of reach over parameter draws is what a ≥90% claim is read at. */
export const CLAIM_PERCENTILE = 0.05;
/** One-sided 95% normal quantile, used for the lower bound of a claim. */
const Z95 = 1.6449;
export const CLAIM_THRESHOLD = 0.9;

export const EXHAUSTIVE_LIMIT = 12;
const DEFAULT_WORLDS = 2_000;

function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h >>> 0;
}

/**
 * Every world, drawn once so every combination sees the same worlds: each
 * activity's sample index, and which needed resources are down. A resource is
 * drawn once per world, so every activity needing it fails in the same world.
 */
interface Worlds {
  picks: number[][];
  /** Resource → 1 in the worlds where it has failed. */
  down: Map<string, Uint8Array>;
}

/** Resources some activity needs whose failure probability is absent or impossible. */
export function missingResourceFailure(problem: PortfolioProblem): string[] {
  const needed = [...new Set(problem.activities.flatMap((one) => one.needs ?? []))];
  return needed.filter((id) => {
    const p = problem.resourceFailure?.[id];
    return p === undefined || !(p >= 0 && p <= 1);
  });
}

function drawOutages(problem: PortfolioProblem, worlds: number): Map<string, Uint8Array> {
  const seed = problem.seed ?? 20261031;
  const missing = missingResourceFailure(problem);
  if (missing.length > 0) throw new Error(`No failure probability is stated for ${missing.join(', ')}.`);
  const down = new Map<string, Uint8Array>();
  for (const id of [...new Set(problem.activities.flatMap((one) => one.needs ?? []))].sort()) {
    const p = problem.resourceFailure![id]!;
    const rng = makeRng(seed, seedOf(`resource:${id}`));
    const out = new Uint8Array(worlds);
    for (let i = 0; i < worlds; i++) out[i] = rng() < p ? 1 : 0;
    down.set(id, out);
  }
  return down;
}

function drawWorlds(problem: PortfolioProblem, worlds: number): Worlds {
  return { picks: drawPicks(problem, worlds), down: drawOutages(problem, worlds) };
}

/**
 * Each activity's drawn world order, keyed by its cash samples (the array
 * itself) and everything else the draw reads: the seed, the worlds, its key
 * (its random stream) and its shared-risk group and correlation. A
 * reconstruction evaluates hundreds of variants that differ in the few
 * openings a move touched, and their samples are the same arrays from the
 * demand cache (`demandWorlds`), so each untouched activity's order is drawn
 * once instead of sorted again on every evaluation (lens P: drawPicks and its
 * sort were about a tenth of a plan read). The arrays are only read.
 */
const pickCache = new WeakMap<readonly number[], Map<string, number[]>>();

function drawPicks(problem: PortfolioProblem, worlds: number): number[][] {
  const seed = problem.seed ?? 20261031;
  const groups = new Map<string, Float64Array>();
  const factor = (group: string) => {
    let g = groups.get(group);
    if (!g) {
      const rng = makeRng(seed, seedOf(`group:${group}`));
      g = new Float64Array(worlds);
      for (let i = 0; i < worlds; i++) g[i] = inverseNormal(rng());
      groups.set(group, g);
    }
    return g;
  };
  return problem.activities.map((activity) => {
    const n = activity.cash.length;
    if (n === 0 || activity.days.length !== n) throw new Error(`Activity "${activity.key}" needs paired cash and days samples.`);
    if (activity.spend && activity.spend.length !== n) throw new Error(`Activity "${activity.key}" needs spend samples paired with its cash samples.`);
    for (const [name, xs] of [['early', activity.early?.cash], ['deals', activity.deals], ['market volume', activity.marketVolume], ['gated', activity.gated?.cash]] as const) {
      if (xs && xs.length !== n) throw new Error(`Activity "${activity.key}" needs ${name} samples paired with its cash samples.`);
    }
    const rho = activity.riskGroup ? Math.min(0.95, Math.max(0, problem.riskCorrelation?.[activity.riskGroup] ?? 0.5)) : 0;
    const stream = activity.stream ?? activity.key;
    const memoKey = `${seed}|${worlds}|${stream}|${activity.riskGroup ?? ''}|${rho}`;
    let held = pickCache.get(activity.cash);
    const hit = held?.get(memoKey);
    if (hit) return hit;
    // Rank worlds by cash so a bad shared shock means low cash for every member.
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => activity.cash[a]! - activity.cash[b]!);
    const rng = makeRng(seed, seedOf(`activity:${stream}`));
    const g = activity.riskGroup ? factor(activity.riskGroup) : null;
    const out = new Array<number>(worlds);
    for (let i = 0; i < worlds; i++) {
      const e = inverseNormal(rng());
      const z = g ? Math.sqrt(rho) * g[i]! + Math.sqrt(1 - rho) * e : e;
      out[i] = order[Math.min(n - 1, Math.floor(normalCdf(z) * n))]!;
    }
    if (!held) {
      held = new Map();
      pickCache.set(activity.cash, held);
    }
    held.set(memoKey, out);
    return out;
  });
}

function refuse(problem: PortfolioProblem, members: number[]): string | null {
  const acts = members.map((m) => problem.activities[m]!);
  const keys = new Set(acts.map((one) => one.key));
  for (const one of acts) {
    const clash = (one.excludes ?? []).find((other) => keys.has(other));
    if (clash) return `"${one.key}" and "${clash}" cannot run together`;
  }
  const used = new Map<string, number>();
  for (const one of acts) for (const [r, amount] of Object.entries(one.uses ?? {})) used.set(r, (used.get(r) ?? 0) + amount);
  for (const [r, amount] of used) {
    const cap = problem.capacity?.[r];
    if (cap !== undefined && amount > cap + 1e-9) return `needs ${round(amount)} ${r} and only ${round(cap)} is available`;
  }
  return null;
}

function round(x: number): number {
  return Math.round(x * 100) / 100;
}

/**
 * The share of a member's sales the spending ceiling still funds in one world
 * (E1a, 2026-11-20). A ceiling is a limit on the money committed, so a plan
 * that respects it sells only what the ceiling funds: once the ceiling is
 * spent, a member's remaining deals are not made (its cash, spend and deals
 * cut in proportion), rather than the whole world being counted as a miss.
 * Failing a world that passed the ceiling made anything that capped a
 * member's deals (more capital tied up per deal, `stakeCycles`) raise reach:
 * needing more money helped the plan. Read this way, the ceiling can only
 * take sales away, so a plan is never helped by needing more money.
 * 1 when the ceiling does not bind; `spend` is what counts against it.
 */
function ceilingShare(ceiling: number | undefined, spend: number, used: number): number {
  if (ceiling === undefined || !(spend > 0) || used + spend <= ceiling + 1e-9) return 1;
  return Math.max(0, (ceiling - used) / spend);
}

function evaluate(problem: PortfolioProblem, members: number[], drawn: Worlds, worlds: number): PortfolioReading {
  return evaluateWorlds(problem, members, drawn, worlds).reading;
}

interface WorldsReading {
  reading: PortfolioReading;
  /** Settled cash per world, ascending. Empty when the combination cannot run. */
  settled: number[];
  /** Share of worlds in which no resource any member needs has failed. */
  allNeedsUp: number;
}

function evaluateWorlds(problem: PortfolioProblem, members: number[], drawn: Worlds, worlds: number): WorldsReading {
  const { picks, down } = drawn;
  const keys = members.map((m) => problem.activities[m]!.key);
  const refusal = refuse(problem, members);
  const justified = members.every((m) => problem.activities[m]!.justified);
  if (refusal) return { reading: { keys, reach: 0, settledP10: 0, settledP50: 0, settledP90: 0, capitalShort: 0, overSpend: 0, contribution: 0, capitalTurnover: 0, feasible: false, infeasibleBecause: refusal, basis: justified ? 'PROBABILITY' : 'COVERAGE' }, settled: [], allNeedsUp: 0 };
  const memberNeeds = [...new Set(members.flatMap((m) => problem.activities[m]!.needs ?? []))];
  let allUp = 0;
  const onKept = problem.reachOn === 'KEPT';
  // A cost committed outside the activities leaves the cash kept; gross receipts are a different target.
  const fixedCost = onKept ? Math.max(0, problem.fixedCost ?? 0) : 0;
  // Gates a member names are bought in start order with the members; one nobody names is not bought.
  const named = new Set(members.flatMap((m) => (problem.activities[m]!.gated ? [problem.activities[m]!.gated!.gate] : [])));
  const gates = (problem.gates ?? []).filter((g) => named.has(g.id));
  type Gate = (typeof gates)[number];
  type Entry = { m: number; gate: null; start: number } | { m: -1; gate: Gate; start: number };
  const ordered: Entry[] = [
    ...members.map((m): Entry => ({ m, gate: null, start: problem.activities[m]!.startDay ?? 0 })),
    ...gates.map((gate): Entry => ({ m: -1, gate, start: gate.day })),
  ].sort((a, b) => a.start - b.start || (a.gate ? 1 : 0) - (b.gate ? 1 : 0));
  // Members drawing on one market cap their deals together, world by world.
  const markets = new Map<string, number[]>();
  for (const m of members) {
    const key = problem.activities[m]!.market;
    if (key) markets.set(key, [...(markets.get(key) ?? []), m]);
  }
  const grouped = [...markets.values()].filter((g) => g.length > 1);
  const anyDeals = members.some((m) => problem.activities[m]!.deals);
  const settled = new Float64Array(worlds);
  const keptAt = new Float64Array(worlds);
  const dealsAt = new Float64Array(worlds);
  const scale = new Float64Array(problem.activities.length).fill(1);
  const gateOpen = new Map<string, boolean>();
  let reached = 0;
  let short = 0;
  let over = 0;
  let contributed = 0;
  let tied = 0;
  let cycled = 0;
  const pending: Array<{ day: number; cash: number; back: number }> = [];
  type Arrays = { cash: number[]; days: number[]; spend?: number[]; deals?: number[]; early?: { cash: number[]; days: number[] } };
  const arraysOf = (act: Activity, open: boolean): Arrays => (open && act.gated ? act.gated : act);
  /** What one member brings in one world from one set of its samples. */
  const contribution = (act: Activity, a: Arrays, s: number, start: number, f: number) => {
    const day = start + a.days[s]!;
    const cash = a.cash[s]! * f;
    const early = a.early ? { day: start + a.early.days[s]!, cash: a.early.cash[s]! * f } : null;
    const inTime = (day <= problem.deadlineDays ? cash : 0) + (early && early.day <= problem.deadlineDays ? early.cash : 0);
    const spend = (a.spend?.[s] ?? 0) * f;
    return { day, cash, early, inTime, spend, ceiling: act.ceilingExempt ? 0 : spend, deals: (a.deals?.[s] ?? 0) * f };
  };
  const undecided: Array<{ act: Activity; s: number; start: number; f: number; gate: string }> = [];
  const ceiling = problem.spendCeiling;
  for (let i = 0; i < worlds; i++) {
    let capital = problem.startingCapital ?? Infinity;
    let total = 0;
    let wasShort = false;
    let spent = 0;
    let ceilingSpent = 0;
    let deals = 0;
    let held = 0;
    let lastDay = 0;
    let proof = 0;
    let bound = false;
    pending.length = 0;
    undecided.length = 0;
    gateOpen.clear();
    if (memberNeeds.every((id) => down.get(id)![i] === 0)) allUp += 1;
    // One market's members together sell at most what the market takes in this world (one draw), each cut in proportion.
    for (const g of grouped) {
      const volume = problem.activities[g[0]!]!.marketVolume?.[picks[g[0]!]![i]!];
      let sum = 0;
      for (const m of g) sum += problem.activities[m]!.deals?.[picks[m]![i]!] ?? 0;
      const f = volume !== undefined && sum > volume ? Math.max(0, volume) / sum : 1;
      for (const m of g) scale[m] = f;
    }
    for (const entry of ordered) {
      const start = entry.start;
      // Cash settled by this start day returns to the pool, once.
      for (let p = pending.length - 1; p >= 0; p--) {
        if (pending[p]!.day <= start) {
          capital += pending[p]!.cash + pending[p]!.back;
          proof += pending[p]!.cash;
          pending.splice(p, 1);
        }
      }
      if (entry.gate) {
        // A purchase after proof: some cash has come back, and what is left covers its first tranche.
        const g = entry.gate;
        // A purchase the spending ceiling cannot fund is not made (`ceilingShare`).
        const open = proof >= 1 && g.tranche <= capital + 1e-9 && (ceiling === undefined || ceilingSpent + g.cost <= ceiling + 1e-9);
        gateOpen.set(g.id, open);
        if (open) {
          capital -= g.tranche;
          spent += g.cost;
          ceilingSpent += g.cost;
        }
        continue;
      }
      const m = entry.m;
      const act = problem.activities[m]!;
      const s = picks[m]![i]!;
      const need = act.capital ?? 0;
      if (act.requiresProof && proof < 1) continue;
      if (need > capital + 1e-9) {
        wasShort = true;
        continue;
      }
      capital -= need;
      held += need;
      // A needed resource is down in this world: nothing settles, and the capital tied up is not recovered.
      if ((act.needs ?? []).some((id) => down.get(id)![i] === 1)) continue;
      const gate = act.gated?.gate;
      // The hot path reads the samples in place: one combination is read over every world, hundreds of times a plan.
      const a = arraysOf(act, gate !== undefined && gateOpen.get(gate) === true);
      // Sold only as far as the spending ceiling still funds it (`ceilingShare`).
      const t = act.ceilingExempt || !a.spend ? 1 : ceilingShare(ceiling, a.spend[s]! * scale[m]!, ceilingSpent);
      if (t < 1) bound = true;
      const f = scale[m]! * t;
      if (gate !== undefined && !gateOpen.has(gate)) undecided.push({ act, s, start, f, gate });
      const day = start + a.days[s]!;
      const cash = a.cash[s]! * f;
      if (day > lastDay) lastDay = day;
      const spend = a.spend ? a.spend[s]! * f : 0;
      spent += spend;
      if (!act.ceilingExempt) ceilingSpent += spend;
      if (a.deals) deals += a.deals[s]! * f;
      // Capital comes back with the cash it earned.
      pending.push({ day, cash, back: need });
      if (day <= problem.deadlineDays) total += cash;
      if (a.early) {
        const earlyDay = start + a.early.days[s]!;
        const earlyCash = a.early.cash[s]! * f;
        pending.push({ day: earlyDay, cash: earlyCash, back: 0 });
        if (earlyDay <= problem.deadlineDays) total += earlyCash;
      }
    }
    // A member that started before its gate sold on the capacity it had; once the gate opened, on the capacity bought.
    for (const u of undecided) {
      if (!gateOpen.get(u.gate)) continue;
      const before = contribution(u.act, arraysOf(u.act, false), u.s, u.start, u.f);
      const full = contribution(u.act, arraysOf(u.act, true), u.s, u.start, u.f);
      // What it sells on the bought capacity is held to what the ceiling still funds, beside what it already spent.
      const t = ceilingShare(ceiling, full.ceiling, ceilingSpent - before.ceiling);
      if (t < 1) bound = true;
      const after = t < 1 ? contribution(u.act, arraysOf(u.act, true), u.s, u.start, u.f * t) : full;
      total += after.inTime - before.inTime;
      spent += after.spend - before.spend;
      ceilingSpent += after.ceiling - before.ceiling;
      deals += after.deals - before.deals;
      if (after.day > lastDay) lastDay = after.day;
    }
    settled[i] = total;
    const keep = total - spent - fixedCost;
    keptAt[i] = keep;
    dealsAt[i] = deals;
    contributed += keep;
    tied += held;
    cycled += lastDay;
    const overCeiling = ceiling !== undefined && ceilingSpent > ceiling + 1e-9;
    // `overSpend`: the worlds the spending ceiling bound (sales cut to what it funds).
    if (overCeiling || bound) over += 1;
    if ((onKept ? keep : total) >= problem.target && !overCeiling) reached += 1;
    if (wasShort) short += 1;
  }
  // Typed sorts are numeric and in place: no comparator call per pair.
  const sorted = Array.from(settled.sort());
  const q = (p: number) => sorted[Math.min(worlds - 1, Math.floor(p * worlds))]!;
  const median = (xs: Float64Array) => xs.sort()[Math.min(worlds - 1, Math.floor(0.5 * worlds))]!;
  const meanKept = contributed / worlds;
  const turnover = capitalTurnover(meanKept, tied / worlds, cycled / worlds) ?? 0;
  return {
    reading: {
      keys,
      reach: reached / worlds,
      settledP10: q(0.1),
      settledP50: q(0.5),
      settledP90: q(0.9),
      capitalShort: short / worlds,
      overSpend: over / worlds,
      keptP50: median(keptAt),
      ...(anyDeals ? { dealsP50: median(dealsAt) } : {}),
      contribution: meanKept,
      capitalTurnover: turnover,
      feasible: true,
      infeasibleBecause: null,
      basis: justified ? 'PROBABILITY' : 'COVERAGE',
    },
    settled: sorted,
    allNeedsUp: allUp / worlds,
  };
}

/*
 * The greedy search's fast path (§109, 2026-11-14). The optimizer reads
 * hundreds of combinations a plan read, each over every world, and the
 * greedy reads exactly one shape: the current combination plus one candidate.
 * Read from scratch, a 60-opening goal took ~30 s per evaluation, most of the
 * ~20 s of CPU a minute that held the server's event loop in production.
 *
 * Every world's state after the current combination is held (`Prefix`), so a
 * candidate that runs last in start order costs one member per world. It is
 * used only where it cannot change a reading: no member is gated (a gate is an
 * entry interleaved by its own day, decided by every member before it, and
 * settled after the loop), and no two members share a market (a shared market
 * rescales every member of it). Anything else is read by `evaluateWorlds`.
 * `turn` and `readAfter` are `evaluateWorlds`'s member step and world tail,
 * with the same arithmetic in the same order; `tests/quantOffLoop.test.ts`
 * holds them equal to it.
 */

/** One member resolved for the world loop. */
interface Plan {
  act: Activity;
  start: number;
  need: number;
  pick: number[];
  downs: Uint8Array[];
}

function planOf(problem: PortfolioProblem, drawn: Worlds, m: number): Plan {
  const act = problem.activities[m]!;
  return { act, start: act.startDay ?? 0, need: act.capital ?? 0, pick: drawn.picks[m]!, downs: (act.needs ?? []).map((id) => drawn.down.get(id)!) };
}

/** Every world's state after some members have run in start order; pending cash kept `width` (day, cash, back) slots per world. */
interface Prefix {
  /** The members it ran, in start order. */
  members: number[];
  maxStart: number;
  markets: Set<string>;
  capital: Float64Array;
  total: Float64Array;
  spent: Float64Array;
  ceilingSpent: Float64Array;
  deals: Float64Array;
  held: Float64Array;
  lastDay: Float64Array;
  proof: Float64Array;
  short: Uint8Array;
  /** Worlds in which the spending ceiling cut some member's sales (`ceilingShare`). */
  bound: Uint8Array;
  up: Uint8Array;
  pending: Int32Array;
  width: number;
  pendingDay: Float64Array;
  pendingCash: Float64Array;
  pendingBack: Float64Array;
}

function emptyPrefix(problem: PortfolioProblem, worlds: number): Prefix {
  return {
    members: [],
    maxStart: -Infinity,
    markets: new Set(),
    capital: new Float64Array(worlds).fill(problem.startingCapital ?? Infinity),
    total: new Float64Array(worlds),
    spent: new Float64Array(worlds),
    ceilingSpent: new Float64Array(worlds),
    deals: new Float64Array(worlds),
    held: new Float64Array(worlds),
    lastDay: new Float64Array(worlds),
    proof: new Float64Array(worlds),
    short: new Uint8Array(worlds),
    bound: new Uint8Array(worlds),
    up: new Uint8Array(worlds).fill(1),
    pending: new Int32Array(worlds),
    width: 0,
    pendingDay: new Float64Array(0),
    pendingCash: new Float64Array(0),
    pendingBack: new Float64Array(0),
  };
}

/** Whether `act` may be read on the fast path at all. */
function prefixable(act: Activity): boolean {
  return !act.gated;
}

function anyDown(plan: Plan, i: number): boolean {
  for (let r = 0; r < plan.downs.length; r++) if (plan.downs[r]![i] === 1) return true;
  return false;
}

/** Append one member to every world of `prefix`, in place (`evaluateWorlds`'s member step, no gate, unscaled). */
function turn(problem: PortfolioProblem, prefix: Prefix, plan: Plan, m: number, worlds: number): void {
  const need2 = 2 * (prefix.members.length + 1);
  if (need2 > prefix.width) {
    const width = Math.max(8, prefix.width * 2, need2);
    const day = new Float64Array(worlds * width);
    const cash = new Float64Array(worlds * width);
    const back = new Float64Array(worlds * width);
    for (let i = 0; i < worlds; i++) {
      for (let p = 0; p < prefix.pending[i]!; p++) {
        day[i * width + p] = prefix.pendingDay[i * prefix.width + p]!;
        cash[i * width + p] = prefix.pendingCash[i * prefix.width + p]!;
        back[i * width + p] = prefix.pendingBack[i * prefix.width + p]!;
      }
    }
    prefix.width = width;
    prefix.pendingDay = day;
    prefix.pendingCash = cash;
    prefix.pendingBack = back;
  }
  const { act, start, need } = plan;
  const a = act;
  const f0 = 1;
  const w = prefix.width;
  const deadline = problem.deadlineDays;
  for (let i = 0; i < worlds; i++) {
    if (plan.downs.length > 0 && anyDown(plan, i)) prefix.up[i] = 0;
    const base = i * w;
    let capital = prefix.capital[i]!;
    let proof = prefix.proof[i]!;
    let pending = prefix.pending[i]!;
    // Cash settled by this start day returns to the pool, once (newest first, as `evaluateWorlds` sums it).
    let returned = false;
    for (let p = pending - 1; p >= 0; p--) {
      if (prefix.pendingDay[base + p]! <= start) {
        capital += prefix.pendingCash[base + p]! + prefix.pendingBack[base + p]!;
        proof += prefix.pendingCash[base + p]!;
        returned = true;
      }
    }
    if (returned) {
      let kept = 0;
      for (let p = 0; p < pending; p++) {
        if (prefix.pendingDay[base + p]! <= start) continue;
        prefix.pendingDay[base + kept] = prefix.pendingDay[base + p]!;
        prefix.pendingCash[base + kept] = prefix.pendingCash[base + p]!;
        prefix.pendingBack[base + kept] = prefix.pendingBack[base + p]!;
        kept += 1;
      }
      pending = kept;
    }
    prefix.capital[i] = capital;
    prefix.proof[i] = proof;
    prefix.pending[i] = pending;
    if (act.requiresProof && proof < 1) continue;
    if (need > capital + 1e-9) {
      prefix.short[i] = 1;
      continue;
    }
    prefix.capital[i] = capital - need;
    prefix.held[i] = prefix.held[i]! + need;
    if (plan.downs.length > 0 && anyDown(plan, i)) continue;
    const s = plan.pick[i]!;
    const t = act.ceilingExempt || !a.spend ? 1 : ceilingShare(problem.spendCeiling, a.spend[s]! * f0, prefix.ceilingSpent[i]!);
    if (t < 1) prefix.bound[i] = 1;
    const f = f0 * t;
    const day = start + a.days[s]!;
    const cash = a.cash[s]! * f;
    if (day > prefix.lastDay[i]!) prefix.lastDay[i] = day;
    const spend = a.spend ? a.spend[s]! * f : 0;
    prefix.spent[i] = prefix.spent[i]! + spend;
    if (!act.ceilingExempt) prefix.ceilingSpent[i] = prefix.ceilingSpent[i]! + spend;
    if (a.deals) prefix.deals[i] = prefix.deals[i]! + a.deals[s]! * f;
    prefix.pendingDay[base + pending] = day;
    prefix.pendingCash[base + pending] = cash;
    prefix.pendingBack[base + pending] = need;
    pending += 1;
    if (day <= deadline) prefix.total[i] = prefix.total[i]! + cash;
    if (a.early) {
      const earlyDay = start + a.early.days[s]!;
      const earlyCash = a.early.cash[s]! * f;
      prefix.pendingDay[base + pending] = earlyDay;
      prefix.pendingCash[base + pending] = earlyCash;
      prefix.pendingBack[base + pending] = 0;
      pending += 1;
      if (earlyDay <= deadline) prefix.total[i] = prefix.total[i]! + earlyCash;
    }
    prefix.pending[i] = pending;
  }
  prefix.members.push(m);
  if (start > prefix.maxStart) prefix.maxStart = start;
  if (act.market) prefix.markets.add(act.market);
}

/** Members in the order `evaluateWorlds` runs them when none is gated: by start day, ties in the order given. */
function startOrder(problem: PortfolioProblem, members: number[]): number[] {
  return [...members].sort((a, b) => (problem.activities[a]!.startDay ?? 0) - (problem.activities[b]!.startDay ?? 0));
}

/** The prefix of `current`, or null when `current` cannot be read on the fast path. */
function prefixOf(problem: PortfolioProblem, current: number[], drawn: Worlds, worlds: number): Prefix | null {
  const markets = new Set<string>();
  for (const m of current) {
    const act = problem.activities[m]!;
    if (!prefixable(act)) return null;
    if (act.market) {
      if (markets.has(act.market)) return null;
      markets.add(act.market);
    }
  }
  const prefix = emptyPrefix(problem, worlds);
  for (const m of startOrder(problem, current)) turn(problem, prefix, planOf(problem, drawn, m), m, worlds);
  return prefix;
}

/** `evaluateWorlds`'s reading of `prefix`'s members followed by `last` (its member step, then its world tail). */
function readAfter(problem: PortfolioProblem, members: number[], prefix: Prefix, last: Plan, worlds: number): PortfolioReading {
  const keys = members.map((m) => problem.activities[m]!.key);
  const justified = members.every((m) => problem.activities[m]!.justified);
  const onKept = problem.reachOn === 'KEPT';
  const fixedCost = onKept ? Math.max(0, problem.fixedCost ?? 0) : 0;
  const anyDeals = members.some((m) => problem.activities[m]!.deals);
  const deadline = problem.deadlineDays;
  const { act, start, need } = last;
  const a = act;
  const f0 = 1;
  const w = prefix.width;
  const settled = new Float64Array(worlds);
  const keptAt = new Float64Array(worlds);
  const dealsAt = new Float64Array(worlds);
  let allUp = 0;
  let reached = 0;
  let short = 0;
  let over = 0;
  let contributed = 0;
  let tied = 0;
  let cycled = 0;
  for (let i = 0; i < worlds; i++) {
    let total = prefix.total[i]!;
    let spent = prefix.spent[i]!;
    let ceilingSpent = prefix.ceilingSpent[i]!;
    let deals = prefix.deals[i]!;
    let held = prefix.held[i]!;
    let lastDay = prefix.lastDay[i]!;
    let wasShort = prefix.short[i] === 1;
    let bound = prefix.bound[i] === 1;
    const failed = last.downs.length > 0 && anyDown(last, i);
    if (prefix.up[i] === 1 && !failed) allUp += 1;
    let capital = prefix.capital[i]!;
    let proof = prefix.proof[i]!;
    const base = i * w;
    for (let p = prefix.pending[i]! - 1; p >= 0; p--) {
      if (prefix.pendingDay[base + p]! <= start) {
        capital += prefix.pendingCash[base + p]! + prefix.pendingBack[base + p]!;
        proof += prefix.pendingCash[base + p]!;
      }
    }
    if (!(act.requiresProof && proof < 1)) {
      if (need > capital + 1e-9) {
        wasShort = true;
      } else {
        held += need;
        if (!failed) {
          const s = last.pick[i]!;
          const t = act.ceilingExempt || !a.spend ? 1 : ceilingShare(problem.spendCeiling, a.spend[s]! * f0, ceilingSpent);
          if (t < 1) bound = true;
          const f = f0 * t;
          const day = start + a.days[s]!;
          const cash = a.cash[s]! * f;
          if (day > lastDay) lastDay = day;
          const spend = a.spend ? a.spend[s]! * f : 0;
          spent += spend;
          if (!act.ceilingExempt) ceilingSpent += spend;
          if (a.deals) deals += a.deals[s]! * f;
          if (day <= deadline) total += cash;
          if (a.early) {
            const earlyDay = start + a.early.days[s]!;
            const earlyCash = a.early.cash[s]! * f;
            if (earlyDay <= deadline) total += earlyCash;
          }
        }
      }
    }
    settled[i] = total;
    const keep = total - spent - fixedCost;
    keptAt[i] = keep;
    dealsAt[i] = deals;
    contributed += keep;
    tied += held;
    cycled += lastDay;
    const overCeiling = problem.spendCeiling !== undefined && ceilingSpent > problem.spendCeiling + 1e-9;
    if (overCeiling || bound) over += 1;
    if ((onKept ? keep : total) >= problem.target && !overCeiling) reached += 1;
    if (wasShort) short += 1;
  }
  const sorted = settled.sort();
  const q = (p: number) => sorted[Math.min(worlds - 1, Math.floor(p * worlds))]!;
  const median = (xs: Float64Array) => xs.sort()[Math.min(worlds - 1, Math.floor(0.5 * worlds))]!;
  const meanKept = contributed / worlds;
  const turnover = capitalTurnover(meanKept, tied / worlds, cycled / worlds) ?? 0;
  return {
    keys,
    reach: reached / worlds,
    settledP10: q(0.1),
    settledP50: q(0.5),
    settledP90: q(0.9),
    capitalShort: short / worlds,
    overSpend: over / worlds,
    keptP50: median(keptAt),
    ...(anyDeals ? { dealsP50: median(dealsAt) } : {}),
    contribution: meanKept,
    capitalTurnover: turnover,
    feasible: true,
    infeasibleBecause: null,
    basis: justified ? 'PROBABILITY' : 'COVERAGE',
  };
}

/**
 * `current` (in the order the search added it) plus `extra`: from the held
 * prefix when that reads the same, otherwise by `evaluateWorlds`.
 */
function evaluateExtending(problem: PortfolioProblem, prefix: Prefix | null, current: number[], extra: number, drawn: Worlds, worlds: number): PortfolioReading {
  const members = [...current, extra];
  const act = problem.activities[extra]!;
  if (!prefix || !prefixable(act) || (act.market !== undefined && prefix.markets.has(act.market)) || (act.startDay ?? 0) < prefix.maxStart || refuse(problem, members)) {
    return evaluate(problem, members, drawn, worlds);
  }
  return readAfter(problem, members, prefix, planOf(problem, drawn, extra), worlds);
}

export interface CombinationReading extends PortfolioReading {
  /** Mean settled cash across worlds. */
  settledMean: number;
  /** Share of worlds in which every resource some member needs is up. */
  allNeedsUp: number;
  /** Share of worlds settling at or below `atOrBelow`, when it was asked for. */
  shareAtOrBelow: number | null;
  worlds: number;
}

/**
 * Evaluate every activity of the problem running together, over the same
 * drawn worlds the optimizer uses — the one evaluator for shared capacity,
 * shared risk and shared resource failure. Refuses a needed resource with no
 * stated failure probability rather than assuming it reliable.
 */
export function evaluateCombination(problem: PortfolioProblem, atOrBelow?: number): CombinationReading | { missing: string[] } {
  const missing = missingResourceFailure(problem);
  if (missing.length > 0) return { missing };
  const worlds = problem.worlds ?? DEFAULT_WORLDS;
  const members = problem.activities.map((_, i) => i);
  const { reading, settled, allNeedsUp } = evaluateWorlds(problem, members, drawWorlds(problem, worlds), worlds);
  const settledMean = settled.length ? settled.reduce((sum, x) => sum + x, 0) / settled.length : 0;
  const shareAtOrBelow = atOrBelow === undefined || !settled.length ? null : settled.filter((x) => x <= atOrBelow + 1e-9).length / settled.length;
  return { ...reading, settledMean, allNeedsUp, shareAtOrBelow, worlds };
}

/**
 * The objective a tie on reach is broken by (MONEY-13-4: "optimize capital
 * turnover and risk-adjusted collectible contribution for the particular
 * objective"). Combinations that reach the target equally often are told
 * apart by how fast they turn the capital they tie up; combinations that never
 * reach it, by how much collectible contribution they bring toward it.
 */
export function tieObjective(reach: number): RouteObjective {
  return reach > 0 ? 'TURNOVER' : 'CONTRIBUTION';
}

function scoreOf(r: PortfolioReading, objective: RouteObjective): number {
  return objectiveScore({ capitalTurnover: r.capitalTurnover, riskAdjustedContribution: r.contribution }, objective) ?? -Infinity;
}

export function compareReadings(a: PortfolioReading, b: PortfolioReading): number {
  if (a.feasible !== b.feasible) return Number(b.feasible) - Number(a.feasible);
  if (a.reach !== b.reach) return b.reach - a.reach;
  const objective = tieObjective(a.reach);
  return scoreOf(b, objective) - scoreOf(a, objective) || b.settledP50 - a.settledP50 || a.keys.length - b.keys.length;
}

const better = compareReadings;

/** Find the combination most likely to reach the target, with every alternative ranked. */
export function optimizePortfolio(problem: PortfolioProblem): PortfolioResult {
  const worlds = problem.worlds ?? DEFAULT_WORLDS;
  const n = problem.activities.length;
  if (n === 0) return { best: null, ranked: [], singles: [], refused: [], searched: 0 };
  const missing = missingResourceFailure(problem);
  if (missing.length > 0) throw new Error(`No failure probability is stated for ${missing.join(', ')}.`);
  const picks = drawWorlds(problem, worlds);
  const readings: PortfolioReading[] = [];
  const refused: PortfolioResult['refused'] = [];
  const keep = (reading: PortfolioReading) => {
    if (!reading.feasible) refused.push({ keys: reading.keys, reason: reading.infeasibleBecause! });
    readings.push(reading);
    return reading;
  };
  const record = (members: number[]) => keep(evaluate(problem, members, picks, worlds));
  const singles = problem.activities.map((_, i) => record([i]));
  const all = problem.activities.map((_, i) => i);
  // Greedy: keep adding, from `pool`, the activity that most improves the reading.
  const greedy = (pool: number[], keepOne: (reading: PortfolioReading) => PortfolioReading): void => {
    let current: number[] = [];
    let currentReading: PortfolioReading | null = null;
    // Every world's state after `current`, so a candidate costs one member per world (see `Prefix`); null when it cannot.
    let prefix: Prefix | null = emptyPrefix(problem, worlds);
    for (;;) {
      let bestNext: { members: number[]; reading: PortfolioReading } | null = null;
      for (const i of pool) {
        if (current.includes(i)) continue;
        const reading = keepOne(evaluateExtending(problem, prefix, current, i, picks, worlds));
        if (!bestNext || better(reading, bestNext.reading) < 0) bestNext = { members: [...current, i], reading };
      }
      if (!bestNext || (currentReading && better(bestNext.reading, currentReading) >= 0)) break;
      current = bestNext.members;
      currentReading = bestNext.reading;
      const added = problem.activities[current[current.length - 1]!]!;
      const appends = prefix !== null && prefixable(added) && !(added.market !== undefined && prefix.markets.has(added.market)) && (added.startDay ?? 0) >= prefix.maxStart;
      if (appends) turn(problem, prefix!, planOf(problem, picks, current[current.length - 1]!), current[current.length - 1]!, worlds);
      else prefix = prefixOf(problem, current, picks, worlds);
    }
  };
  if (n <= EXHAUSTIVE_LIMIT) {
    for (let mask = 1; mask < 1 << n; mask++) {
      const members: number[] = [];
      for (let i = 0; i < n; i++) if (mask & (1 << i)) members.push(i);
      if (members.length > 1) record(members);
    }
  } else greedy(all, keep);
  const ranked = [...readings].sort(better);
  const best = ranked.find((one) => one.feasible) ?? null;
  const result: PortfolioResult = { best, ranked: ranked.slice(0, 8), singles, refused, searched: readings.length, assurance: assess(problem, best, best && problem.parameterReach ? problem.parameterReach(best.keys) : null) };
  // The eligible-only search's own readings (greedy path), so the held combination's runner-up is an eligible one.
  const eligibleOwn: PortfolioReading[] = [];
  if (problem.eligible) {
    const eligible = problem.eligible;
    const allEligible = (one: PortfolioReading) => one.feasible && one.keys.every((k) => eligible(k));
    if (best && allEligible(best)) result.bestEligible = best;
    else if (n <= EXHAUSTIVE_LIMIT) result.bestEligible = ranked.find(allEligible) ?? null;
    else {
      // The greedy path above was steered by ineligible members: search the eligible ones on their own, on the same worlds.
      const pool = all.filter((i) => eligible(problem.activities[i]!.key));
      if (pool.length > 0 && pool.length <= EXHAUSTIVE_LIMIT) {
        // A pool small enough to search whole is searched whole, as a run over eligible activities alone would be.
        for (let mask = 1; mask < 1 << pool.length; mask++) {
          const members = pool.filter((_, j) => mask & (1 << j));
          if (members.length > 1) eligibleOwn.push(evaluate(problem, members, picks, worlds));
        }
      } else if (pool.length > 0) greedy(pool, (reading) => (eligibleOwn.push(reading), reading));
      result.bestEligible = [...readings.filter(allEligible), ...eligibleOwn.filter(allEligible)].sort(better)[0] ?? null;
    }
  }
  const effectsOf = (one: PortfolioReading): SafeguardEffect[] | undefined => {
    if (!problem.safeguards?.length) return undefined;
    const members = one.keys.map((k) => problem.activities.findIndex((a) => a.key === k));
    return problem.safeguards.map((guard) => {
      const after = withSafeguard(problem, guard, members, worlds, picks);
      return {
        key: guard.key,
        kind: guard.kind,
        reachBefore: one.reach,
        reachAfter: after.reach,
        reachChange: after.reach - one.reach,
        downsideChange: after.settledP10 - one.settledP10,
        capitalShortChange: after.capitalShort - one.capitalShort,
      };
    });
  };
  if (best) {
    const effects = effectsOf(best);
    if (effects) result.safeguardEffects = effects;
  }
  if (best && result.assurance && problem.challenge !== false) {
    const readKeys = (keys: string[]): PortfolioReading | null => {
      const members = keys.map((k) => problem.activities.findIndex((a) => a.key === k));
      if (members.some((i) => i < 0)) return null;
      return evaluate(problem, members, picks, worlds);
    };
    bindChallenge(problem, result, problem.challenge || {}, readKeys, effectsOf);
  }
  const held = result.bestEligible;
  if (held && held !== result.best && (!result.best || held.keys.join('|') !== result.best.keys.join('|'))) {
    const assurance = assess(problem, held, problem.parameterReach ? problem.parameterReach(held.keys) : null);
    if (assurance && problem.challenge !== false) {
      // Challenged as `best` is, on a view of the result whose best is the held combination; nothing is adopted.
      const { adoption: _adoption, safeguardEffects: _effects, ...rest } = result;
      const effects = effectsOf(held);
      /*
       * The view's ranking holds eligible combinations only: the challenge reads the runner-up from `ranked`, and an
       * ineligible `best` ranked above the held one would read its decision impact as 0 and lower its review depth —
       * the unknown making acceptance easier (invariant 39). The runner-up is the one an eligible-only search finds.
       */
      const eligible = problem.eligible!;
      const seenKeys = new Set<string>();
      const eligibleRanked = [...readings, ...eligibleOwn]
        .filter((one) => one.feasible && one.keys.every((k) => eligible(k)))
        .sort(better)
        .filter((one) => {
          const key = [...one.keys].sort().join('|');
          if (seenKeys.has(key)) return false;
          seenKeys.add(key);
          return true;
        })
        .slice(0, 8);
      const view: PortfolioResult = { ...rest, best: held, ranked: eligibleRanked, assurance, ...(effects ? { safeguardEffects: effects } : {}) };
      applyChallengeToAssurance(assurance, challengeSummaryOf(problem, view, problem.challenge || {}));
    }
    result.eligibleAssurance = assurance;
  }
  return result;
}

/**
 * The challenge of `result.best`, with a deep plan's required model challenge asked through Brain's existing
 * challenger (`modelChallenge.ts`, CHAL-33 F3) unless the caller supplied the answer itself; its verdict enters as an
 * INDEPENDENT_MODEL check. An answer not yet given leaves the challenge due, which holds the claim.
 */
function challengeSummaryOf(problem: PortfolioProblem, result: PortfolioResult, options: PlanChallengeOptions): ChallengeSummary {
  const plain = challengePlan(problem, result, options);
  if (options.modelChallenge !== undefined || !plain.modelChallenge.due) return plain;
  const answer = modelChallengeFor(problem, result, plain);
  return answer ? challengePlan(problem, result, { ...options, modelChallenge: answer }) : plain;
}

/**
 * How much reach an adopted repair may give up for surviving the shared
 * failure: none. A repair that survives the failure but reaches the target in
 * fewer worlds is a trade a person weighs from the challenge's proposals; the
 * optimizer adopts only a repair that is more robust and no worse.
 */
export const ADOPTION_REACH_TOLERANCE = 0;

/**
 * The challenge of the recommendation decides what the optimizer returns
 * (CHAL-33). Before, the report was attached and nothing read it; the plan
 * read accepted on `assurance.claimsAtLeast90` alone. Now, in this order:
 *
 *  1. The best combination is challenged at the depth its own consequence
 *     earns — a small reversible plan runs basic invariants only, and nothing
 *     below is held by a heavier review it never needed.
 *  2. Where a blocking shared dependency was found and the challenge
 *     recommends an independent substitute or a reduced commitment that
 *     survives that failure, needs nothing that does not exist, and gives up
 *     no reach (`ADOPTION_REACH_TOLERANCE`), that repair is adopted:
 *     `best` becomes it, recomputed on the same worlds, with `assess()`'s own
 *     figure — never a raised one — and it is challenged in turn (once).
 *  3. The challenge binds the assurance every reader acts on: a refused or
 *     failed challenge, a blocking finding or a disagreeing independent check
 *     withdraws any 90% claim; the reason names the assumption, the test and
 *     the safer structure; and the challenge's improvements and research needs
 *     join `researchNeeds`, which the goal's portfolio turns into named work.
 */
function bindChallenge(
  problem: PortfolioProblem,
  result: PortfolioResult,
  options: PlanChallengeOptions,
  readKeys: (keys: string[]) => PortfolioReading | null,
  effectsOf: (one: PortfolioReading) => SafeguardEffect[] | undefined,
): void {
  const challenged = (): ChallengeSummary => challengeSummaryOf(problem, result, options);
  const first = challenged();
  const adopted = adoptionFrom(first, result.best!, readKeys);
  if (adopted) {
    const original = result.best!;
    result.best = adopted.reading;
    result.ranked = [adopted.reading, ...result.ranked.filter((one) => one !== adopted.reading && one.keys.join('|') !== adopted.reading.keys.join('|'))].slice(0, 8);
    if (!result.ranked.includes(original)) result.ranked.push(original);
    result.assurance = assess(problem, adopted.reading, problem.parameterReach ? problem.parameterReach(adopted.reading.keys) : null);
    const effects = effectsOf(adopted.reading);
    if (effects) result.safeguardEffects = effects;
    result.adoption = {
      kind: adopted.kind,
      exposure: adopted.exposure,
      description: adopted.description,
      from: { keys: original.keys, reach: original.reach },
      to: { keys: adopted.reading.keys, reach: adopted.reading.reach },
      because: adopted.because,
      original: first,
    };
  }
  const summary = adopted ? challenged() : first;
  applyChallengeToAssurance(result.assurance!, summary, result.adoption);
}

/** The repair a challenge recommends that the optimizer adopts, or null. Pure over its inputs. */
export function adoptionFrom(
  summary: ChallengeSummary,
  best: PortfolioReading,
  readKeys: (keys: string[]) => PortfolioReading | null,
): { kind: ChallengeAdoption['kind']; exposure: string; description: string; reading: PortfolioReading; because: ChallengeAdoption['because'] } | null {
  if (!summary.recommended) return null;
  const proposal = summary.proposals.find((p) => p.description === summary.recommended);
  if (!proposal || !proposal.defensible || proposal.requires.length > 0) return null;
  if (proposal.kind !== 'INDEPENDENT_SUBSTITUTE' && proposal.kind !== 'REDUCED_COMMITMENT') return null;
  const finding = summary.findings.find((f) => f.mode === 'SHARED_DEPENDENCY' && f.severity === 'BLOCKING' && f.subject === proposal.exposure);
  if (!finding) return null;
  const exposure = summary.exposures.find((e) => `${e.kind}:${e.id}` === proposal.exposure);
  if (!exposure || !(proposal.reachIfItFails > exposure.reachIfItFails + 1e-9)) return null;
  const reading = readKeys(proposal.keys);
  if (!reading || !reading.feasible || reading.reach < best.reach - ADOPTION_REACH_TOLERANCE - 1e-9) return null;
  return {
    kind: proposal.kind,
    exposure: proposal.exposure,
    description: proposal.description,
    reading,
    because: { assumption: finding.assumption, test: finding.test, saferStructure: finding.saferStructure },
  };
}

/**
 * Put the challenge on the assurance and let it bind: what withdraws a 90%
 * claim, what the reason says, and what becomes research. Never raises a
 * figure: a challenge can only take a claim away.
 */
export function applyChallengeToAssurance(assurance: Assurance, summary: ChallengeSummary, adoption?: ChallengeAdoption): void {
  assurance.challenge = summary;
  const blocking = summary.findings.filter((f) => f.severity === 'BLOCKING');
  const withdraw: string[] = [];
  if (summary.verdict === 'REFUSE') withdraw.push('the challenge refused the plan');
  if (summary.verdict === 'CHALLENGE_FAILED') withdraw.push(`the challenge could not run${summary.error ? ` (${summary.error.slice(0, 160)})` : ''}, and an unread challenge is not a pass`);
  for (const f of blocking.slice(0, 3)) withdraw.push(`${f.mode}: ${f.assumption} — test: ${f.test}; safer: ${f.saferStructure}`);
  if (summary.independentValidation.disagreeing > 0) withdraw.push(`${summary.independentValidation.disagreeing} independent check(s) disagree with the plan`);
  /*
   * A deep review requires the independent-model challenge (CHAL-33 F3). Until
   * it has answered, the plan is not validated by anything but itself — and a
   * model agreeing with itself is not independent validation — so a due
   * challenge holds the claim exactly as a failed one does, and asking it is
   * research the plan still owes.
   */
  const due = summary.modelChallenge?.due === true;
  if (due) withdraw.push(`the plan earns a deep review and its required independent model challenge has not answered (${summary.modelChallenge.because[0] ?? 'deep review'})`);
  const parts: string[] = [];
  if (adoption) parts.push(`the challenge replaced ${adoption.from.keys.join(' + ')} (${adoption.because.assumption}) with ${adoption.to.keys.join(' + ')}: ${adoption.description}`);
  if (withdraw.length > 0) {
    if (assurance.claimsAtLeast90) {
      assurance.claimsAtLeast90 = false;
      assurance.status = assurance.range ? 'RANGE' : 'CALIBRATION_UNAVAILABLE';
    }
    parts.push(`challenge (${summary.scrutiny.tier.toLowerCase()} review, ${summary.verdict}) holds the plan: ${withdraw.join('; ')}`);
  } else if (summary.verdict === 'IMPROVE_PLAN_AND_EVIDENCE') {
    parts.push(`challenge (${summary.scrutiny.tier.toLowerCase()} review): improve the plan and its evidence rather than read scenario coverage as the target met`);
  }
  const held = summary.steps.filter((s) => !s.mayProceed);
  if (summary.steps.length > 0 && held.length > 0) {
    parts.push(`may proceed now: ${summary.proceedNow.join(', ') || 'nothing'}; held: ${held.slice(0, 4).map((s) => `${s.key} (${s.heldBy[0] ?? s.scrutiny.tier})`).join('; ')}`);
  }
  if (parts.length > 0) assurance.reason = `${assurance.reason}; ${parts.join('; ')}`;
  const needs = new Set(assurance.researchNeeds ?? []);
  for (const n of summary.researchNeeds) needs.add(n);
  // Improvements are plan and evidence work; those already named by the assurance are not repeated.
  for (const one of summary.improvements) {
    const bare = one.replace(/^(research|evidence|plan): /, '');
    if (!needs.has(bare)) needs.add(one);
  }
  for (const f of blocking) needs.add(`test ${f.subject}: ${f.test}`);
  if (due) needs.add(`${MODEL_CHALLENGE_NEED}: ${summary.modelChallenge.because.join('; ')}`);
  assurance.researchNeeds = [...needs];
}

/** The research need a due independent-model challenge adds to the assurance (CHAL-33 F3). */
export const MODEL_CHALLENGE_NEED = 'ask the independent model challenge this plan\'s deep review requires';

/**
 * What the best combination's figure may be called. A probability is claimed only
 * when every member's samples rest on evidence with a stated sample size and
 * unchanged conditions; the range widens with the smallest sample behind any
 * member (the weakest link bounds the claim); at least 90% is claimed only when
 * the lower bound clears it. Otherwise the answer is a range, or that
 * calibration is unavailable. An input without evidence is a validation problem
 * and is never read as favourable.
 */
export function assess(problem: PortfolioProblem, best: PortfolioReading | null, parameterReach: ParameterReach | null = null): Assurance {
  if (parameterReach && best) return assessUnderParameters(problem, best, parameterReach);
  if (!best) {
    return { status: 'CALIBRATION_UNAVAILABLE', range: null, claimsAtLeast90: false, coverage: null, validationProblems: ['no feasible combination'], tailSettledP10: null, history: [], researchNeeds: [], reason: 'no feasible combination exists, so there is nothing to calibrate' };
  }
  const members = problem.activities.filter((one) => best.keys.includes(one.key));
  const problems: string[] = [];
  const samples = new Map(members.map((one) => [one.key, effectiveSample(one)]));
  for (const one of members) {
    const sample = samples.get(one.key)!;
    if (!one.justified) problems.push(`"${one.key}": samples are not evidence-backed (invented or unvalidated inputs)`);
    else if (sample.size === undefined || !(sample.size >= MIN_EVIDENCE_SAMPLE)) {
      problems.push(`"${one.key}": sample size ${sample.size === undefined ? 'is not stated and no bid/win history was acquired' : `${sample.size} is under ${MIN_EVIDENCE_SAMPLE}${sample.from === 'HISTORY' ? ' (from acquired bid/win history)' : ''}`}`);
    }
    if (one.evidence?.conditionsChanged) problems.push(`"${one.key}": conditions changed since its observations, so they may not transfer`);
  }
  const history = members
    .filter((one) => one.evidence?.history)
    .map((one) => {
      const h = one.evidence!.history!;
      const sample = samples.get(one.key)!;
      return {
        key: one.key,
        sampleFrom: sample.from,
        sampleSize: sample.size ?? null,
        winRate: h.winRate && h.winRate.bids > 0 ? { ...h.winRate, rate: h.winRate.wins / h.winRate.bids } : null,
        marketTransactions: h.marketTransactions ?? null,
        priceObservations: h.priceObservations,
        sources: h.sources,
      };
    });
  const researchNeeds = [
    ...new Set(
      members.flatMap((one) => {
        if (samples.get(one.key)!.from === 'STATED' && one.justified) return [];
        const needs = one.evidence?.history?.researchNeeds ?? [];
        return needs.length > 0 || one.evidence?.history ? needs : [`"${one.key}": acquire the market's historical record (transaction counts, actual prices and spreads, bid/win rates)`];
      }),
    ),
  ];
  const sizes = members.map((one) => samples.get(one.key)!.size).filter((n): n is number => n !== undefined);
  const sample = { events: sizes.length === members.length && sizes.length > 0 ? Math.min(...sizes) : null, from: members.every((one) => samples.get(one.key)!.from === 'STATED') ? ('STATED' as const) : sizes.length > 0 ? ('HISTORY' as const) : ('NONE' as const) };
  const base = { coverage: best.reach, tailSettledP10: best.settledP10, validationProblems: problems, history, researchNeeds, sample };
  if (problems.length > 0) {
    return { ...base, status: 'CALIBRATION_UNAVAILABLE', range: null, claimsAtLeast90: false, reason: `calibration is unavailable: ${problems.length} input(s) fail validation; the ${round(best.reach * 100)}% is share of scenarios covered, not a probability` };
  }
  const nMin = Math.min(...members.map((one) => samples.get(one.key)!.size!));
  // Wilson interval on the weakest sample: unlike the normal interval it never collapses to zero width at 0% or 100%.
  const z2 = Z95 * Z95;
  const centre = (best.reach + z2 / (2 * nMin)) / (1 + z2 / nMin);
  const half = (Z95 * Math.sqrt((best.reach * (1 - best.reach)) / nMin + z2 / (4 * nMin * nMin))) / (1 + z2 / nMin);
  const low = Math.max(0, centre - half);
  const high = Math.min(1, centre + half);
  const claims = low >= CLAIM_THRESHOLD;
  return {
    ...base,
    status: claims ? 'CLAIMS_AT_LEAST_90' : 'RANGE',
    range: { low, high },
    claimsAtLeast90: claims,
    reason: claims
      ? `calibrated evidence (smallest sample ${nMin}) puts the lower bound at ${round(low * 100)}%, above ${CLAIM_THRESHOLD * 100}%`
      : `strongest defensible range is ${round(low * 100)}%–${round(high * 100)}% (smallest sample ${nMin}); the lower bound does not reach ${CLAIM_THRESHOLD * 100}%`,
  };
}

/** The p-th order statistic of `sorted`, conservatively (the lower one). */
function lowerQuantile(sorted: readonly number[], p: number): number {
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1))))]!;
}

/**
 * The claim read under parameter uncertainty (Q2-2, 2026-11-14).
 *
 * The share of simulated worlds reaching the target already averages over
 * the predictive distribution of each input, so putting a binomial interval on
 * it over "the smallest sample" counted the same uncertainty twice and in the
 * wrong unit (studies). Here the caller has redrawn each evidenced parameter
 * from its own sampling and between-population distribution in an outer loop,
 * held it for a block of inner worlds, and read reach per draw; at least 90%
 * is claimed only when the fifth percentile of those reaches clears it. More
 * inner worlds narrow nothing that matters: the spread across draws is the
 * evidence's, and an input with no parameter uncertainty stated (a behavioural
 * rate nobody sized, one comparable, unsized rates) is a validation problem,
 * never a certainty.
 */
function assessUnderParameters(problem: PortfolioProblem, best: PortfolioReading, parameterReach: ParameterReach): Assurance {
  const members = problem.activities.filter((one) => best.keys.includes(one.key));
  const problems: string[] = [];
  const samples = new Map(members.map((one) => [one.key, effectiveSample(one)]));
  for (const one of members) {
    const sample = samples.get(one.key)!;
    if (!one.justified) problems.push(`"${one.key}": samples are not evidence-backed (invented or unvalidated inputs)`);
    else if (sample.size === undefined || !(sample.size >= MIN_EVIDENCE_SAMPLE)) {
      problems.push(`"${one.key}": ${sample.size === undefined ? 'a drawn input states no sample' : `its weakest evidenced input is worth ${Math.round(sample.size)} events, under ${MIN_EVIDENCE_SAMPLE}`}`);
    }
    for (const why of one.evidence?.unverifiable ?? []) problems.push(`"${one.key}": ${why}`);
    if (one.evidence?.conditionsChanged) problems.push(`"${one.key}": conditions changed since its observations, so they may not transfer`);
  }
  const sorted = [...parameterReach.draws].sort((a, b) => a - b);
  const interval = sorted.length
    ? { low: lowerQuantile(sorted, CLAIM_PERCENTILE), p50: lowerQuantile(sorted, 0.5), high: lowerQuantile(sorted, 1 - CLAIM_PERCENTILE), draws: sorted.length, basis: parameterReach.basis }
    : null;
  const sizes = members.map((one) => samples.get(one.key)!.size).filter((n): n is number => n !== undefined);
  const sample = { events: sizes.length === members.length && sizes.length > 0 ? Math.min(...sizes) : null, from: sizes.length === members.length && sizes.length > 0 ? ('STATED' as const) : ('NONE' as const) };
  const pct = (x: number) => `${round(x * 100)}%`;
  const limitingNeeds = parameterReach.limiting.slice(0, 3).map((one) => one.need);
  const history = members
    .filter((one) => one.evidence?.history)
    .map((one) => {
      const h = one.evidence!.history!;
      const own = samples.get(one.key)!;
      return {
        key: one.key,
        sampleFrom: own.from,
        sampleSize: own.size ?? null,
        winRate: h.winRate && h.winRate.bids > 0 ? { ...h.winRate, rate: h.winRate.wins / h.winRate.bids } : null,
        marketTransactions: h.marketTransactions ?? null,
        priceObservations: h.priceObservations,
        sources: h.sources,
      };
    });
  const base = { coverage: best.reach, tailSettledP10: best.settledP10, history, sample, parameterInterval: interval, limitingInputs: parameterReach.limiting };
  if (problems.length > 0 || !interval || parameterReach.basis !== 'EVIDENCE') {
    const all = problems.length > 0 ? problems : ['a drawn parameter rests on an assumed range, not evidence'];
    return {
      ...base,
      validationProblems: all,
      researchNeeds: [...new Set([...members.flatMap((one) => one.evidence?.researchNeeds ?? []), ...limitingNeeds])],
      status: 'CALIBRATION_UNAVAILABLE',
      range: null,
      claimsAtLeast90: false,
      reason: `calibration is unavailable: ${all.length} input(s) fail validation; the ${round(best.reach * 100)}% is share of scenarios covered, not a probability${interval ? ` (under the parameters' stated ranges it runs ${pct(interval.low)}–${pct(interval.high)})` : ''}`,
    };
  }
  const claims = interval.low >= CLAIM_THRESHOLD;
  return {
    ...base,
    validationProblems: [],
    researchNeeds: claims ? [] : limitingNeeds,
    status: claims ? 'CLAIMS_AT_LEAST_90' : 'RANGE',
    range: { low: interval.low, high: interval.high },
    claimsAtLeast90: claims,
    reason: claims
      ? `under the uncertainty of its evidenced inputs (weakest ${sample.events} events; ${interval.draws} parameter draws), the 5th percentile of reach is ${pct(interval.low)}, above ${CLAIM_THRESHOLD * 100}%`
      : `under the uncertainty of its evidenced inputs (weakest ${sample.events} events; ${interval.draws} parameter draws), reach runs ${pct(interval.low)}–${pct(interval.high)} (5th–95th percentile); the 5th percentile does not reach ${CLAIM_THRESHOLD * 100}%${parameterReach.limiting[0] ? `, limited most by ${parameterReach.limiting[0].input}` : ''}`,
  };
}

/** Re-evaluates `members` with a safeguard applied, over the very same drawn worlds. */
function withSafeguard(problem: PortfolioProblem, guard: Safeguard, members: number[], worlds: number, picks: Worlds): PortfolioReading {
  const activities = problem.activities.map((one) => {
    let next = one;
    if (guard.decorrelate?.includes(one.key) && one.riskGroup) next = { ...next, riskGroup: undefined };
    if (guard.daysFactor?.activities.includes(one.key)) {
      const k = Math.min(1, Math.max(0, guard.daysFactor!.factor));
      next = { ...next, days: one.days.map((d) => d * k), ...(one.early ? { early: { cash: one.early.cash, days: one.early.days.map((d) => d * k) } } : {}) };
    }
    return next;
  });
  const capacity = { ...(problem.capacity ?? {}) };
  for (const [r, extra] of Object.entries(guard.capacityBonus ?? {})) capacity[r] = (capacity[r] ?? 0) + extra;
  const startingCapital = problem.startingCapital === undefined ? undefined : problem.startingCapital + (guard.capitalBonus ?? 0);
  const adjusted: PortfolioProblem = { ...problem, activities, capacity, startingCapital };
  // Decorrelating changes how worlds are drawn, so redraw only then; every other safeguard reuses the same picks.
  const usePicks = guard.decorrelate?.length ? { picks: drawPicks(adjusted, worlds), down: picks.down } : picks;
  return evaluate(adjusted, members, usePicks, worlds);
}

/**
 * A named combination read before and after one safeguard, on the very same
 * drawn worlds `optimizePortfolio` uses for its own safeguard effects — the
 * one re-evaluation, exported so a challenge (`quant/challenge.ts`) measures a
 * proposed safeguard instead of asserting it. Refuses a needed resource with no
 * stated failure probability, as every other entry point does.
 */
export function readWithSafeguard(problem: PortfolioProblem, keys: string[], guard: Safeguard): { before: PortfolioReading; after: PortfolioReading } {
  const missing = missingResourceFailure(problem);
  if (missing.length > 0) throw new Error(`No failure probability is stated for ${missing.join(', ')}.`);
  const worlds = problem.worlds ?? DEFAULT_WORLDS;
  const members = keys.map((k) => {
    const i = problem.activities.findIndex((a) => a.key === k);
    if (i < 0) throw new Error(`No activity "${k}" in the problem.`);
    return i;
  });
  const picks = drawWorlds(problem, worlds);
  return { before: evaluate(problem, members, picks, worlds), after: withSafeguard(problem, guard, members, worlds, picks) };
}
