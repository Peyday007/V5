/**
 * A goal's optimization objective (GOAL-18-4, S-0199/S-0200; GOAL-13-6, S-0107).
 *
 * A monetary target is a MINIMUM threshold, never a stopping point: a plan that
 * reaches it does not end the search for more value. What a goal optimizes is
 * configurable per goal and read from the goal's own words through
 * `interpretObjective` — the confidence it requires, and any targets it states
 * for expected collections, upside, downside protection, capability growth and
 * reusable capital. What the words do not state is recorded as unstated, never
 * as something the owner said: a goal whose words state no likelihood carries
 * no probability requirement at all (INT-FINANCIAL-90 — the 90% standard
 * applies only "if a goal explicitly requires a defensible 90% likelihood").
 * Its plans are judged on structural soundness, and their probability is
 * reported beside them, never compared with an imported number.
 *
 * A confidence goal is represented as what it is: "X% chance of at least T"
 * means a modelled probability of finishing below T of at most 1 − X, if the
 * model is reliable. It is never a worst-case floor. A cash floor is reported
 * only from enforceable mechanisms the rows establish — committed receivables,
 * escrow, deposits, guarantees — with its correlated and systemic limits
 * named; otherwise it is null and downside protection is quantified as a cash
 * buffer and over-target margin instead of being manufactured.
 *
 * Pure: no database, no clock beyond the one passed. The plan reads it.
 */
import { interpretObjective } from './objectivePlan.ts';
import type { Workstream } from '../../domain/register.ts';

/**
 * What an unstated confidence means. There is no default value: a goal whose
 * words state no likelihood has no probability requirement (F-04, research-system
 * release 04 — a universal floor was an imported standard).
 */
export const DEFAULT_CONFIDENCE_SOURCE = 'no probability requirement applies (INT-FINANCIAL-90 applies a likelihood only where the goal explicitly requires one)';

export type ObjectiveSource = 'STATED' | 'DEFAULT' | 'UNSTATED';

export interface ObjectiveTarget {
  /** Dollars for money targets; null when the goal states the aim without a figure, or not at all. */
  value: number | null;
  source: ObjectiveSource;
  /** The goal's own words this target was read from, or why there is none. */
  statement: string;
}

export interface GoalObjective {
  /** The target the goal counts, in dollars: a minimum threshold, not a stopping point. */
  threshold: number | null;
  /** Reaching the threshold never ends the search (S-0199). Always true; recorded so a reader sees the rule. */
  continueBeyondThreshold: true;
  /**
   * The likelihood the goal's own words require, or null (source UNSTATED) when they state none or state it
   * ambiguously: then no probability requirement applies and qualification is structural.
   */
  requiredConfidence: { value: number | null; source: Exclude<ObjectiveSource, 'DEFAULT'>; statement: string };
  /** What a confidence goal means, in words a person reads. */
  meaning: string;
  targets: {
    expectedCollections: ObjectiveTarget;
    upside: ObjectiveTarget;
    downsideProtection: ObjectiveTarget;
    capabilityGrowth: ObjectiveTarget;
    reusableCapital: ObjectiveTarget;
  };
  /** Deadline in days, when the goal or its due date states one. */
  horizonDays: number | null;
}

type GoalWords = Pick<Workstream, 'title' | 'intent' | 'outcome' | 'dueAt'> & { target?: { amountCents: number } | null };

const MONEY = String.raw`\$\s?(\d[\d,]*(?:\.\d+)?)\s*(k|m)?\b`;

function dollars(raw: string, suffix: string | undefined): number {
  const n = Number(raw.replace(/,/g, ''));
  const s = suffix?.toLowerCase();
  return s === 'k' ? n * 1_000 : s === 'm' ? n * 1_000_000 : n;
}

function textOf(goal: GoalWords): string {
  return [goal.title, goal.intent, goal.outcome].filter((one): one is string => !!one && !!one.trim()).join('. ').replace(/\s+/g, ' ').trim();
}

/**
 * What a goal's words say about the confidence it requires.
 *
 *  - `REACH`: a percentage tied to reaching the target ("with a 90% chance",
 *    "80% likely to hit $10K", "with 80% probability in 90 days").
 *  - `SHORTFALL`: a percentage of missing it ("no more than a 10% chance of
 *    falling short", "at most 20% probability of missing"). S-0200 defines a
 *    90% goal as at most a 10% modelled chance below target, so the required
 *    confidence is 1 − p.
 *  - `AMBIGUOUS`: a probability phrase that is about something else ("50%
 *    likely we need a partner"), or a bound in the wrong direction ("at least
 *    10% chance of missing"), or two readings that disagree. That reading never
 *    sets the bar. The recorded default applies, and the objective says so.
 *  - `NONE`: no probability phrase at all.
 */
export type ConfidenceReading =
  | { kind: 'REACH' | 'SHORTFALL'; value: number; statement: string }
  | { kind: 'AMBIGUOUS'; statement: string }
  | { kind: 'NONE' };

const PCT = String.raw`(\d{1,3}(?:\.\d+)?)\s?%`;
const CONFIDENCE_PHRASES = [
  // "90% chance", "10% probability", "80% likely", "90% confident", "10% risk"
  new RegExp(PCT + String.raw`\s*(?:(?:defensible|modell?ed|calculated|evidenced|measured)\s+)?(?:chance|confiden(?:ce|t)|probability|likelihood|likely|odds|certain(?:ty)?|sure|risk)\b`, 'gi'),
  // "probability of 90%", "confidence of at least 80%"
  new RegExp(String.raw`\b(?:confidence|probability|likelihood|chance|odds)\s+(?:of\s+|at\s+)?(?:at\s+least\s+)?` + PCT, 'gi'),
];
/** Words that make a percentage the chance of missing the target. */
const SHORTFALL_CUE = /\b(?:miss(?:es|ed|ing)?|fall(?:s|ing)?\s+short|shortfall|short\s+of|(?:finish(?:es|ing)?|end(?:s|ing)?|land(?:s|ing)?|com(?:e|es|ing)\s+in)\s+(?:below|under)|below\s+(?:the\s+)?(?:target|goal|\$)|under\s+(?:the\s+)?(?:target|goal|\$)|fail(?:s|ed|ing|ure)?|not\s+(?:reach|hit|mak|get|meet|achiev)\w*)/i;
/** What may follow a percentage for it to be the chance of reaching the target. */
const REACH_AFTER = /^(?:[.!]*$|,|\(|(?:is|are|being)\s+(?:required|needed)\b|required\b|(?:in|by|within|before|over|during|this|next)\b|(?:of|to|for)\s+(?:(?:at\s+least|reaching|hitting|making|earning|collecting|getting|achieving|meeting|clearing|exceeding|success|succeeding|it|that|this|the\s+(?:target|goal))\b|\$)|(?:to\s+)?(?:reach|hit|make|earn|collect|get|achieve|meet|clear|exceed|succeed)\b|(?:that\s+)?(?:we|i|brain|it|the\s+goal)\s+(?:will\s+|can\s+|would\s+)?(?:reach|hit|make|earn|collect|get|achieve|meet|clear|exceed|succeed)\w*\b)/i;
/** A bound phrased in the direction that makes it no requirement at all. */
const WRONG_WAY_BEFORE = (kind: 'REACH' | 'SHORTFALL') =>
  kind === 'SHORTFALL' ? /\b(?:at\s+least|(?<!\bno\s)(?<!\bnot\s)more\s+than|over|above|minimum(?:\s+of)?)\s+(?:an?\s+)?$/i : /\b(?:at\s+most|no\s+more\s+than|less\s+than|under|below|maximum(?:\s+of)?)\s+(?:an?\s+)?$/i;

/** Read the confidence the goal's words state, and which way they state it. Pure. */
export function readConfidence(text: string): ConfidenceReading {
  const readings: Array<{ kind: 'REACH' | 'SHORTFALL'; value: number; statement: string }> = [];
  let ambiguous: string | null = null;
  for (const clause of text.split(/[.;!?](?=\s|$)/)) {
    for (const pattern of CONFIDENCE_PHRASES) {
      pattern.lastIndex = 0;
      for (let m = pattern.exec(clause); m; m = pattern.exec(clause)) {
        const p = Number(m[1]) / 100;
        if (!(p > 0 && p < 1)) continue;
        const before = clause.slice(0, m.index);
        // What follows, up to the next conjunction or percentage: a second phrase is its own reading.
        const after = clause.slice(m.index + m[0].length).split(/\b(?:and|but|or|while|whereas)\b|,|\d+(?:\.\d+)?\s?%/i)[0]!.trim();
        const near = `${before.slice(-30).split(/\d+(?:\.\d+)?\s?%/).pop() ?? ''} ${m[0]} ${after.slice(0, 40)}`;
        const isRisk = /\brisk\b/i.test(m[0]);
        const kind: 'REACH' | 'SHORTFALL' | null = SHORTFALL_CUE.test(near) ? 'SHORTFALL' : !isRisk && REACH_AFTER.test(after) ? 'REACH' : null;
        if (!kind || WRONG_WAY_BEFORE(kind).test(before)) {
          ambiguous ??= m[0];
          continue;
        }
        const value = kind === 'SHORTFALL' ? Math.round((1 - p) * 10_000) / 10_000 : p;
        if (!readings.some((r) => r.statement === m![0] && r.value === value)) readings.push({ kind, value, statement: m[0] });
      }
    }
  }
  const values = new Set(readings.map((r) => r.value));
  if (values.size > 1) return { kind: 'AMBIGUOUS', statement: readings.map((r) => r.statement).join(' / ') };
  if (readings[0]) return readings[0];
  return ambiguous ? { kind: 'AMBIGUOUS', statement: ambiguous } : { kind: 'NONE' };
}

/**
 * The confidence of REACHING the target the goal's words require, as a
 * fraction, or null when they state none or state it ambiguously. A shortfall
 * phrasing is converted to 1 − p; an ambiguous one never lowers the bar.
 */
export function statedConfidence(text: string): { value: number; statement: string } | null {
  const r = readConfidence(text);
  return r.kind === 'REACH' || r.kind === 'SHORTFALL' ? { value: r.value, statement: r.statement } : null;
}

function statedMoney(text: string, cue: RegExp): { value: number; statement: string } | null {
  const m = new RegExp(cue.source + String.raw`[^.$]{0,30}?` + MONEY, 'i').exec(text);
  if (!m) return null;
  const groups = m.slice(1).filter((one) => one !== undefined);
  const suffix = /^(k|m)$/i.test(groups[groups.length - 1] ?? '') ? groups.pop() : undefined;
  const raw = groups[groups.length - 1];
  if (!raw) return null;
  return { value: dollars(raw, suffix), statement: m[0] };
}

function target(text: string, money: RegExp | null, aim: RegExp | null, unstated: string): ObjectiveTarget {
  const figure = money ? statedMoney(text, money) : null;
  if (figure) return { value: figure.value, source: 'STATED', statement: figure.statement };
  const word = aim ? aim.exec(text) : null;
  if (word) return { value: null, source: 'STATED', statement: word[0] };
  return { value: null, source: 'UNSTATED', statement: unstated };
}

/**
 * The goal's objective, read from its own words. Two goals stating different
 * confidences get different required thresholds; a goal stating none has no
 * probability requirement and says so.
 */
export function goalObjective(goal: GoalWords, now: Date = new Date()): GoalObjective {
  const interp = interpretObjective(goal, now);
  const text = textOf(goal);
  const reading = readConfidence(text);
  const requiredConfidence: GoalObjective['requiredConfidence'] =
    reading.kind === 'REACH' || reading.kind === 'SHORTFALL'
      ? {
          value: reading.value,
          source: 'STATED' as const,
          statement: reading.kind === 'SHORTFALL' ? `"${reading.statement}" is the chance of falling short; read as a ${Math.round(reading.value * 1000) / 10}% required chance of reaching the target` : reading.statement,
        }
      : {
          value: null,
          source: 'UNSTATED' as const,
          statement:
            reading.kind === 'AMBIGUOUS'
              ? `"${reading.statement}" is not clearly the chance of reaching the target, so it sets no requirement; ${DEFAULT_CONFIDENCE_SOURCE}`
              : `no confidence stated; ${DEFAULT_CONFIDENCE_SOURCE}`,
        };
  const threshold = goal.target ? goal.target.amountCents / 100 : null;
  const deadline = interp.constraints.find((c) => c.kind === 'DEADLINE');
  const required = requiredConfidence.value;
  const t = threshold === null ? 'the target' : `$${threshold.toLocaleString('en-US')}`;
  return {
    threshold,
    continueBeyondThreshold: true,
    requiredConfidence,
    meaning:
      required === null
        ? `the strongest executable plan for at least ${t}: no likelihood is required, so a plan qualifies on structural soundness and its modelled probability is reported, never compared with a number the goal did not state`
        : `a ${Math.round(required * 1000) / 10}% chance of at least ${t}: at most a ${Math.round((1 - required) * 1000) / 10}% modelled probability of finishing below ${t}, if the model is reliable — not a guarantee that the worst outcome reaches ${t}`,
    targets: {
      expectedCollections: target(text, /\b(?:expect(?:ed)?|collect(?:ions)?|aim(?:ing)? for)\b/, null, 'no expected-collections target stated; the threshold is the minimum'),
      upside: target(text, /\b(?:stretch|upside|up to|ideally|exceed)\b/, /\b(?:exceed|overperform\w*|as much as possible|more if possible)\b/i, 'no upside target stated; upper-range outcomes are still searched'),
      downsideProtection: target(text, /\b(?:buffer|reserve|worst case|floor|never (?:fall|drop) below|downside)\b/, /\b(?:protect(?:ed)? (?:the )?downside|low[- ]risk|safe)\b/i, 'no downside target stated; the buffer and over-target margin are quantified, not assumed'),
      capabilityGrowth: target(text, null, /\b(?:build|grow|develop|learn)\w*\s+(?:a\s+|our\s+|new\s+)?(?:capabilit\w+|skills?|system|repeatable\s+\w+)/i, 'no capability-growth aim stated'),
      reusableCapital: target(text, /\b(?:reinvest|reusable|keep)\b/, /\b(?:reinvest\w*|reusable capital|compound\w*|fund (?:the )?next)\b/i, 'no reusable-capital aim stated'),
    },
    horizonDays: deadline?.value ?? null,
  };
}

// ---------------------------------------------------------------------------
// Readings of a settled distribution
// ---------------------------------------------------------------------------

/** One mechanism that makes cash enforceable before it settles. Only a row establishes one. */
export const FLOOR_MECHANISMS = ['COMMITTED_RECEIVABLE', 'ESCROW', 'DEPOSIT', 'GUARANTEE'] as const;
export type FloorMechanism = (typeof FLOOR_MECHANISMS)[number];

export interface EnforceableCommitment {
  kind: FloorMechanism;
  /** Dollars. */
  amount: number;
  /** Who owes it — the concentration a floor is limited by. */
  counterparty: string;
  /** The row that establishes it. A commitment without one is not counted. */
  sourceRowId: string | null;
  /** Settles inside the goal's horizon. */
  settlesInHorizon: boolean;
}

export interface OutcomeReading {
  /** Mean of the settled worlds. */
  expected: number;
  /** Upper-range outcome: the 90th percentile. */
  upper: number;
  /** Adverse case: the quantile at 1 − required confidence. */
  adverse: number;
  /** The adverse quantile read: 1 − the required confidence, or the 10th percentile (mirroring `upper`) when none is required. */
  adverseQuantile: number;
  /** Share of worlds below the threshold. */
  modelledBelowTarget: number | null;
  /** At most this share may fall below the threshold for the confidence goal to hold; null when the goal requires no likelihood. */
  allowedBelowTarget: number | null;
  /** Whether the modelled reading satisfies the confidence goal; null when the model is not calibrated, there is no threshold, or no likelihood is required. */
  meetsConfidence: boolean | null;
  /**
   * CANDIDATE until a calibrated model meets the configured objective; ACCEPTED only then (S-0107). With no likelihood
   * required, a calibrated model is the structural condition, and its probability is only reported.
   */
  status: 'CANDIDATE' | 'ACCEPTED';
  /** Why a published confidence is withheld, when it is. */
  confidenceWithheld: string | null;
  /** A true cash floor from enforceable commitments; null when no row establishes one. */
  floor: { amount: number; mechanisms: FloorMechanism[]; limits: string[] } | null;
  /** Downside protection quantified instead of a manufactured floor. */
  protection: {
    /** Cash held now against the adverse case (dollars), when stated. */
    cashBuffer: number | null;
    /** Expected less threshold. */
    overTargetMargin: number | null;
    /** Adverse less threshold: negative means the adverse case falls short. */
    adverseMargin: number | null;
  };
  /** Surplus over the threshold available to finance successors; never a reason to stop. */
  surplusForSuccessors: number;
  continueExploring: true;
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)));
  return sorted[i]!;
}

/**
 * The cash floor the enforceable commitments establish, or null. Commitments
 * without a source row, or settling outside the horizon, do not count. A floor
 * still names what limits it: concentration in one counterparty, and the
 * systemic risk no contract removes.
 */
export function cashFloor(commitments: readonly EnforceableCommitment[]): OutcomeReading['floor'] {
  const counted = commitments.filter((c) => c.sourceRowId && c.settlesInHorizon && c.amount > 0);
  if (counted.length === 0) return null;
  const amount = counted.reduce((a, c) => a + c.amount, 0);
  const by = new Map<string, number>();
  for (const c of counted) by.set(c.counterparty, (by.get(c.counterparty) ?? 0) + c.amount);
  const limits: string[] = [];
  for (const [who, sum] of by) {
    if (sum / amount > 0.5) limits.push(`correlated: ${Math.round((sum / amount) * 100)}% of the floor depends on ${who}`);
  }
  if (counted.some((c) => c.kind === 'COMMITTED_RECEIVABLE')) limits.push('a committed receivable can still default; it is enforceable, not collected');
  limits.push('systemic: a payment-rail, banking or market-wide failure can delay or void every commitment at once');
  return { amount, mechanisms: [...new Set(counted.map((c) => c.kind))], limits };
}

/**
 * Read expected, upper-range and adverse outcomes from a settled distribution
 * (dollars per world) against the goal's objective. `calibrated` says whether
 * the model's inputs rest on evidence; without it the confidence is withheld
 * and the plan stays a CANDIDATE.
 */
export function readOutcome(
  objective: GoalObjective,
  settled: readonly number[],
  options: { calibrated: boolean; commitments?: readonly EnforceableCommitment[]; cashOnHand?: number | null; uncalibratedReason?: string } = { calibrated: false },
): OutcomeReading {
  const sorted = [...settled].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const expected = sorted.length ? sorted.reduce((a, v) => a + v, 0) / sorted.length : 0;
  const required = objective.requiredConfidence.value;
  const allowedBelowTarget = required === null ? null : Math.round((1 - required) * 1e9) / 1e9;
  const adverseQuantile = allowedBelowTarget ?? 0.1;
  const threshold = objective.threshold;
  const modelledBelowTarget = threshold === null || sorted.length === 0 ? null : sorted.filter((v) => v < threshold).length / sorted.length;
  const calibrated = options.calibrated && sorted.length > 0;
  const meetsConfidence = !calibrated || modelledBelowTarget === null || allowedBelowTarget === null ? null : modelledBelowTarget <= allowedBelowTarget;
  const adverse = quantile(sorted, adverseQuantile);
  return {
    expected,
    upper: quantile(sorted, 0.9),
    adverse,
    adverseQuantile,
    modelledBelowTarget,
    allowedBelowTarget,
    meetsConfidence,
    status: meetsConfidence === true || (allowedBelowTarget === null && calibrated) ? 'ACCEPTED' : 'CANDIDATE',
    confidenceWithheld: calibrated
      ? null
      : options.uncalibratedReason ?? 'the model is not calibrated: its inputs do not all rest on evidence, so no probability is published and the plan stays a candidate',
    floor: cashFloor(options.commitments ?? []),
    protection: {
      cashBuffer: options.cashOnHand ?? null,
      overTargetMargin: threshold === null ? null : expected - threshold,
      adverseMargin: threshold === null ? null : adverse - threshold,
    },
    surplusForSuccessors: threshold === null ? 0 : Math.max(0, expected - threshold),
    continueExploring: true,
  };
}

// ---------------------------------------------------------------------------
// Explicit trade-offs between plans
// ---------------------------------------------------------------------------

export interface PlanTradeOffInput {
  key: string;
  reading: OutcomeReading;
  /** Median days to the threshold's cash, when modelled. */
  daysToCash: number | null;
  /** Channels, suppliers or buyers this plan shares with others in the set. */
  sharedDependencies: readonly string[];
  /** Expected value of the best alternative the same capacity forgoes (dollars), when known. */
  forgoneAlternative: number | null;
}

export interface PlanTradeOff {
  key: string;
  /** Dollars per day of the expected outcome; null when no time to cash is modelled. */
  cashVelocity: number | null;
  /** Spread between upper and adverse readings, relative to expected. */
  uncertainty: number | null;
  sharedDependencies: string[];
  /** Expected less the forgone alternative; null when the alternative is unknown. */
  opportunityCost: number | null;
  /** Upper-range outcome above the threshold. */
  upside: number | null;
  status: OutcomeReading['status'];
}

export function tradeOffs(objective: GoalObjective, plans: readonly PlanTradeOffInput[]): PlanTradeOff[] {
  return plans.map((p) => ({
    key: p.key,
    cashVelocity: p.daysToCash && p.daysToCash > 0 ? p.reading.expected / p.daysToCash : null,
    uncertainty: p.reading.expected > 0 ? (p.reading.upper - p.reading.adverse) / p.reading.expected : null,
    sharedDependencies: [...p.sharedDependencies],
    opportunityCost: p.forgoneAlternative === null ? null : p.reading.expected - p.forgoneAlternative,
    upside: objective.threshold === null ? null : p.reading.upper - objective.threshold,
    status: p.reading.status,
  }));
}
