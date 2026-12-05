/**
 * The planner for a goal with no cash target (G-1).
 *
 * `plan.ts` plans a cash target and nothing else: a goal such as "build or
 * expand a cleaning business in Harrisburg", "cut our research rounds'
 * no-report rate below 20%" or "launch a product with three dependent
 * workstreams" got no strategy, no critique and no revision. This is that
 * goal's planner, built from what Brain already has:
 *
 *   1. Interpret (code): the goal's own words → objective, constraints, the
 *      success measure (or the question that it is unknown — invariant 39),
 *      the resources stated.
 *   2. Generate (free lane, §101): four or more strategies that differ in
 *      mechanism, each with dependent steps, resources, time, cost, risks,
 *      labelled assumptions, what evidence would change it and kill criteria.
 *      When an industry is named, §92's `goalConstruction` is read and its
 *      decision and research questions go in as evidence.
 *   3. Critique: a second, adversarial call — the lane's other model when it
 *      has one — attacks each strategy; code adds the checks it can make
 *      itself (budget, deadline, dependency order).
 *   4. Revise once what had a critical finding, critique it again, and reject
 *      what is still critical, with the reasons.
 *   5. Decide (code, never the model): PLAN_READY, NEEDS_EVIDENCE with the
 *      questions that would decide it, or NOT_SUPPORTED naming the constraint
 *      every strategy fails. A malformed answer is refused and the reading is
 *      DEGRADED; nothing here fabricates success.
 *
 * The model's words are a reading's content (§8): they are stored in
 * `goal_objective_readings` and change no other row. Every answer is
 * validated before it is read, as `invent.ts` validates its methods, and an
 * assumption that cites a source Brain did not give it is relabelled an
 * assumption.
 */
import { createHash } from 'node:crypto';
import { httpCompleter, laneConfig, type Completer, type LaneConfig } from '../cheap/lane.ts';
import { getDb } from '../../db/database.ts';
import { getWorkstream, listLinks, recordWorkstreamEvent } from '../../repos/register.ts';
import { recordEvent } from '../../repos/events.ts';
import { insertObjectiveReading, objectiveReadingsForKey, type ObjectiveReadingRecord, type ObjectiveVerdict } from '../../repos/objectiveReadings.ts';
import { interpretIntent, readGeography, readObjective } from '../industry/construction/intent.ts';
import { EXCLUSION_CLASSES, exclusionsIn, type ExclusionClass } from '../cash/exclusions.ts';
import { clauseBefore, NEGATORS } from '../russell/negation.ts';
import { goalConstruction } from '../industry/construction/service.ts';
import type { Workstream } from '../../domain/register.ts';
import { daysLeftOf } from '../../domain/executionWindow.ts';
import { sendNeeds, type Need } from '../quant/needs.ts';
import { claimsAnsweringScope } from '../../repos/research.ts';
import { BRAIN_REVISION } from '../../env.ts';

/** §91 in the critic's terms: what the rule forbids, and the selling, brokering and coordination it leaves the owner. */
export const NO_PHYSICAL_WORK =
  'the owner does no physical work: someone else picks up, handles, ships, installs or performs it; the owner may still buy, sell, broker, contract, schedule and pay for that work remotely, and no hired manager is required';

export const OBJECTIVE_REFRESH_MS = 6 * 3_600_000;
export const OBJECTIVE_MIN_STRATEGIES = 4;
/*
 * One model call's ceiling, and the reading's. Production 2026-12-05 09:33 (wst_c5fd): the first critique of five
 * strategies answered inside 60 s and the re-critique of fewer did not ("The operation was aborted due to timeout"),
 * so the cut was the free lane's latency tail, not the prompt. That tail is on record past 60 s more than once: the
 * cash planner's model calls failed 4 of 4 at INVENT_TIMEOUT_MS = 90 s (audit 2026-11-23), and the lane's gateway cut
 * calls with HTTP 524 at about 125 s on 2 of 3 runs (INTELLIGENCE-TEST-30Q 2026-11-26). A call is therefore allowed
 * 120 s — under the gateway's own cut, past which waiting buys nothing — and an availability failure is asked once
 * more with what is left of the reading's budget. The budget bounds the whole reading, because the goal-plans pass
 * waits on it (`russell/loop.ts` startGoalPlans): five calls at their ceiling, with room for one retry.
 */
export const OBJECTIVE_CALL_TIMEOUT_MS = 120_000;
export const OBJECTIVE_READING_BUDGET_MS = 12 * 60_000;
/** A retry is not started with less than this left: a call that short is a timeout already decided. */
export const OBJECTIVE_RETRY_MIN_MS = 20_000;
/** Attempts per model call: the call, and one retry on an availability failure (timeout, transport error, refused answer). */
export const OBJECTIVE_CALL_ATTEMPTS = 2;
/**
 * The background pass re-reads a DEGRADED reading on its next pass, but not sooner than this after it, so a lane that
 * is down is not asked continuously; the cash planner re-asks its model on the same interval (INVENT_EVERY_MS).
 * `goals plan <id>` re-reads one at once.
 */
export const OBJECTIVE_DEGRADED_RETRY_MS = 15 * 60_000;
const MAX_STRATEGIES = 8;
const MAX_STEPS = 12;

// ---------------------------------------------------------------------------
// 1. Interpretation (code)
// ---------------------------------------------------------------------------

/**
 * What a constraint is. The list is not closed over what an owner may say: a
 * restriction no kind classifies is kept verbatim as a STATED_RULE the plan
 * must honour, never dropped.
 *
 *  - SPEND_BEFORE_PAYMENT: a spending limit that holds only until the first
 *    customer pays ("≤$200 before the first customer pays") — never an
 *    unconditional BUDGET.
 *  - EXCLUSION: a channel or play the owner left out ("no Upwork/Fiverr"),
 *    read by `cash/exclusions.ts`'s vocabulary.
 */
export type ConstraintKind = 'BUDGET' | 'SPEND_BEFORE_PAYMENT' | 'DEADLINE' | 'QUANTITY' | 'RATE' | 'EXCLUSION' | 'STATED_RULE';

export interface ObjectiveConstraint {
  id: string;
  kind: ConstraintKind;
  statement: string;
  /** BUDGET and SPEND_BEFORE_PAYMENT in dollars, DEADLINE in days, QUANTITY a count, RATE a percentage. */
  value: number | null;
  unit: string | null;
  /** EXCLUSION only: the class excluded, whose `matches` code checks a strategy against. */
  excludes?: ExclusionClass;
}

export interface ObjectiveInterpretation {
  objective: string;
  constraints: ObjectiveConstraint[];
  /** Null when the goal states none: then `questions` asks for it. */
  successMeasure: { statement: string; from: 'OUTCOME' | 'STATED' } | null;
  resources: string[];
  industry: string | null;
  geography: string | null;
  questions: string[];
  /**
   * The money the objective is measured by, when its words name one in dollars: the amount and whether it is read net
   * of costs (settled cash or contribution — what reaches the owner after suppliers, fees and spend are paid) or gross
   * (cash collected from customers). Absent on a reading stored before it existed.
   */
  target?: { amountUsd: number; metric: 'SETTLED_CASH' | 'COLLECTED_CASH' | 'CONTRIBUTION'; net: boolean } | null;
  /**
   * Whether the objective is commercial — money to bring in, an industry, a
   * limit before the first customer pays, or a sale in the words — so every
   * strategy must name its commercial chain (buyer, price, volume, settlement,
   * performer) or carry a finding for each link it does not.
   */
  commercial: boolean;
}

const WORD_NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, twenty: 20 };
const UNIT_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };

function count(raw: string): number | null {
  const n = Number(raw.replace(/,/g, ''));
  if (Number.isFinite(n)) return n;
  return WORD_NUMBERS[raw.toLowerCase()] ?? null;
}

/** The industry a business objective names, as §92 reads it, or "a cleaning business" → "cleaning". */
export function objectiveIndustry(text: string): string | null {
  const read = interpretIntent(text).industry;
  if (read) return read;
  const m = /\b(?:a|an|the|our|my)\s+([a-z][a-z-]+(?:\s[a-z][a-z-]+)?)\s+(?:business|company|firm|agency|service|shop|practice)\b/i.exec(text);
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * The text's clauses, in order and once each: the title often repeats the
 * intent, sometimes cut short, so a clause another one begins with is the same
 * clause. A comma inside a figure ("$1,500") does not split one.
 */
function clausesOf(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[.;,!?](?=\s|$)|\s[—–]\s/)) {
    const clause = raw.trim();
    if (!clause) continue;
    const lower = clause.toLowerCase();
    const at = out.findIndex((one) => one.toLowerCase().startsWith(lower) || lower.startsWith(one.toLowerCase()));
    if (at < 0) out.push(clause);
    else if (clause.length > out[at]!.length) out[at] = clause;
  }
  return out;
}

/** A clause in which the owner restricts what the plan may do. "no-report" is a noun, not a restriction. */
const RESTRICTS = /(?:^|[\s(])(?:no(?![-\w'])|not|never|without|avoid\w*|exclud\w*|except|only|must|mustn't|don't|do not|does not|doesn't|cannot|can't|won't|will not|shouldn't|should not|≤|<=)/i;
/**
 * A clause that says a measure is absent ("No revenue target.", "no deadline") restricts nothing: it removes a
 * constraint, it does not add one (independent evaluation 2026-12-05, wst_df34: "No revenue target." became a
 * STATED_RULE every one of five strategies was judged to "fail", so a feasible objective got no plan). The whole
 * clause must be the absence, so "no Upwork" and "no more than $300" stay restrictions.
 */
const ABSENT_MEASURE = /^\s*(?:there\s+is\s+)?no\s+(?:[a-z-]+\s+){0,2}(?:target|quota|goal|deadline|time\s+limit|minimum)s?\s*$/i;
/** "win the first paying customer", "get a first paying client": the first sale is the stated result. */
const FIRST_SALE = /\b(?:win|get|land|sign|close|find|secure|acquire)\s+(?:the|a|our|my|its)\s+first\s+(?:paying\s+)?(customer|client|buyer|sale|order|contract|subscriber)s?\b/i;
const negated = (text: string, index: number): boolean => {
  const clause = clauseBefore(text, index);
  return NEGATORS.test(clause) || /\b(?:no|not|exclud\w*|leave out|leaving out|skip|other than)\b/i.test(clause);
};

/** Pure: the goal's own words, read into an objective. Nothing is inferred that the words do not say, and no stated restriction is dropped. */
export function interpretObjective(goal: Pick<Workstream, 'title' | 'intent' | 'outcome' | 'dueAt'> & Partial<Pick<Workstream, 'executionWindowDays' | 'executionStartedAt'>>, now: Date = new Date()): ObjectiveInterpretation {
  const text = [goal.title, goal.intent, goal.outcome].filter((one): one is string => !!one && !!one.trim()).join('. ').replace(/\s+/g, ' ').trim();
  const constraints: ObjectiveConstraint[] = [];
  const intent = interpretIntent(text);
  // The objective reader's capital, never the bare first figure: "Collect $10,000 …" is $10,000 to make, not to spend.
  const capital = intent.capital;
  const reading = readObjective(text, now);
  const clauses = clausesOf(text);
  /** Clauses a constraint below already states, so the verbatim pass does not repeat them. */
  const covered = new Set<string>();
  const clauseWith = (re: RegExp): string | null => clauses.find((c) => re.test(c)) ?? null;
  const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
  // "≤$200 before the first customer pays" is a limit until the first payment, not on the whole plan.
  const beforePayment = reading.beforeProof;
  const conditionalOnly = capital !== null && beforePayment !== null && reading.capitalCeiling === null && capital.high === beforePayment;
  if (capital && !conditionalOnly) constraints.push({ id: 'budget', kind: 'BUDGET', statement: `spend at most ${usd(capital.high)}`, value: capital.high, unit: 'USD' });
  if (beforePayment !== null) {
    const said = clauseWith(/\bbefore\b[^.;]*\b(?:first|any|paid|proof|a)\b/i);
    if (said) covered.add(said);
    constraints.push({
      id: 'spend_before_payment',
      kind: 'SPEND_BEFORE_PAYMENT',
      statement: `spend at most ${usd(beforePayment)} before the first customer payment${said ? ` (the owner's words: "${said}")` : ''}`,
      value: beforePayment,
      unit: 'USD',
    });
  }
  const deadline = /\b(?:in|within|over|by|inside)\s+(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(day|week|month|year)s?\b/i.exec(text);
  if (deadline) {
    const n = count(deadline[1]!);
    if (n !== null) constraints.push({ id: 'deadline', kind: 'DEADLINE', statement: `done within ${deadline[0].replace(/^\w+\s+/, '')}`, value: n * UNIT_DAYS[deadline[2]!.toLowerCase()]!, unit: 'days' });
  } else if (goal.dueAt) {
    const days = Math.max(0, daysLeftOf({ dueAt: goal.dueAt, executionWindowDays: goal.executionWindowDays ?? null, executionStartedAt: goal.executionStartedAt ?? null }, now) ?? 0);
    if (Number.isFinite(days)) constraints.push({ id: 'deadline', kind: 'DEADLINE', statement: goal.executionWindowDays && !goal.executionStartedAt ? `done within ${days} days of the start of commercial execution` : `done by ${goal.dueAt.slice(0, 10)} (${days} days)`, value: days, unit: 'days' });
  }
  const quantity = /\b(?:open|opening|launch|build|hire|sign|win|reach|ship|close|serve|add|recruit|onboard)\s+(\d[\d,]*|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty)\s+(?:new\s+)?([a-z][a-z-]+)/i.exec(text);
  if (quantity) {
    const n = count(quantity[1]!);
    if (n !== null) constraints.push({ id: 'quantity', kind: 'QUANTITY', statement: quantity[0], value: n, unit: quantity[2]!.toLowerCase() });
  }
  const rate = /\b(below|under|above|over|at least|at most|less than|more than)\s+(\d+(?:\.\d+)?)\s?%/i.exec(text);
  if (rate) constraints.push({ id: 'rate', kind: 'RATE', statement: rate[0], value: Number(rate[2]), unit: '%' });
  // §92's HARD requirements beyond the budget, which is read above — in the owner's words where they said it.
  for (const r of intent.requirements.filter((one) => one.from === 'OPERATOR' && one.kind === 'HARD' && one.id !== 'capital').slice(0, 4)) {
    const said = r.id === 'no_physical_work' ? clauseWith(/\bphysical|\bhandl|\bpersonally\b|\bmyself\b|\bdeliver/i) : null;
    if (said) covered.add(said);
    /*
     * The owner's rule as the owner stated it (§91: "My restriction is against ME performing physical work, not against
     * selling or brokering services fulfilled by other people"). It carried Brain's own elaboration, "independent
     * operators or employees managed by a hired manager do it", and the critic read the hired manager as a requirement:
     * every strategy of wst_b3f2 was rejected for "no step to hire a manager", and arranging freight or bidding online
     * was called physical work (independent evaluation 2026-12-05).
     */
    const statement = said ? `${NO_PHYSICAL_WORK} (the owner's words: "${said}")` : r.statement;
    constraints.push({ id: `rule_${r.id}`.slice(0, 40), kind: 'STATED_RULE', statement, value: null, unit: null });
  }
  // A channel or play the owner left out ("no Upwork/Fiverr"), in the vocabulary every other planner reads.
  for (const key of exclusionsIn(text)) {
    const said = clauses.find((c) => EXCLUSION_CLASSES[key].triggers.test(c)) ?? null;
    if (said) covered.add(said);
    constraints.push({ id: `exclude_${key.toLowerCase()}`.slice(0, 40), kind: 'EXCLUSION', statement: `never through ${EXCLUSION_CLASSES[key].label}${said ? ` (the owner's words: "${said}")` : ''}`, value: null, unit: null, excludes: key });
  }
  // Whatever else the owner restricted, verbatim: unclassified is never a reason to drop it.
  const stated = [deadline?.[0], quantity?.[0], rate?.[0]].filter((one): one is string => !!one);
  let n = 0;
  for (const clause of clauses) {
    if (n >= 8 || covered.has(clause) || !RESTRICTS.test(clause) || ABSENT_MEASURE.test(clause)) continue;
    // A clause that only states a figure already read (the budget, the deadline) is not a second rule.
    const rest = stated.reduce((acc, one) => acc.replace(one, ' '), clause).replace(/(?:at most|no more than|only|up to|under|max(?:imum)?)\s+\$?\s?[\d,.]+\s?k?\b[^,;]*?\b(?:capital|budget|to spend|to invest)\b/i, ' ');
    if (!RESTRICTS.test(rest)) continue;
    n += 1;
    constraints.push({ id: `rule_owner_${n}`, kind: 'STATED_RULE', statement: `the owner's words: "${clause}"`, value: null, unit: null });
  }
  const outcome = goal.outcome?.trim();
  const firstSale = FIRST_SALE.exec(text);
  const successMeasure = outcome
    ? { statement: outcome, from: 'OUTCOME' as const }
    : rate
      ? { statement: `the measured rate is ${rate[0]}`, from: 'STATED' as const }
      : quantity
        ? { statement: `${quantity[0]} done`, from: 'STATED' as const }
        : reading.amount !== null
          ? { statement: amountMeasure(reading, constraints.find((c) => c.kind === 'DEADLINE') ?? null), from: 'STATED' as const }
          : firstSale
            ? { statement: `the first paying ${firstSale[1]!.toLowerCase()} has paid (the owner's words: "${firstSale[0]}")`, from: 'STATED' as const }
            : null;
  const questions = successMeasure ? [] : ['What observable result would show this objective is achieved, and by when? (No success measure is stated; an unknown never makes a plan ready.)'];
  const resources = [...intent.assets, ...(capital && !conditionalOnly ? [`capital ${usd(capital.high)}`] : [])];
  return {
    objective: text,
    constraints,
    successMeasure,
    resources,
    industry: objectiveIndustry(text),
    geography: intent.geography ?? readGeography(text),
    questions,
    target:
      reading.kind === 'CASH' && reading.amount !== null && reading.amount > 0 && (reading.currency === null || reading.currency === 'USD')
        ? { amountUsd: reading.amount, metric: reading.metric ?? 'SETTLED_CASH', net: reading.metric !== 'COLLECTED_CASH' }
        : null,
    commercial: reading.kind === 'CASH' || beforePayment !== null || objectiveIndustry(text) !== null || SELLS.test(text),
  };
}

/** Words that put a sale in the objective: someone is to pay for something. */
const SELLS = /\b(?:sell\w*|resell\w*|resale|broker\w*|flip\w*|customers?|clients?|buyers?|revenue|profit\w*|earn\w*|income|paid|commission\w*|grants?)\b/i;

/** "$1,500 in 14 days": the amount the words say is to be brought in, as an observable result. */
function amountMeasure(reading: ReturnType<typeof readObjective>, deadline: ObjectiveConstraint | null): string {
  const figure = `${reading.currency === 'USD' || reading.currency === null ? '$' : `${reading.currency} `}${reading.amount!.toLocaleString('en-US')}`;
  const what = reading.metric === 'CONTRIBUTION' ? 'kept after direct costs' : reading.metric === 'COLLECTED_CASH' ? 'collected from customers' : 'brought in as settled cash';
  return `${figure}${reading.recurring === 'MONTHLY' ? ' a month' : ''} ${what}${deadline ? `, ${deadline.statement}` : ''}`;
}

// ---------------------------------------------------------------------------
// 2–4. The model's answers, validated
// ---------------------------------------------------------------------------

export interface StrategyStep {
  id: string;
  action: string;
  dependsOn: string[];
  days: number | null;
}

export interface StrategyAssumption {
  statement: string;
  basis: 'EVIDENCE' | 'ASSUMPTION';
  /** A ref Brain gave the model; an EVIDENCE claim without one is relabelled ASSUMPTION. */
  source: string | null;
}

/**
 * The commercial chain a strategy's money moves along: who pays, what, how
 * many, how the payment reaches the owner, and who does the work. A link the
 * model did not state is null — a finding and a question, never a default.
 */
export interface StrategyEconomics {
  buyer: string | null;
  priceUsd: { low: number; high: number } | null;
  volume: { low: number; high: number; unit: string } | null;
  settlement: string | null;
  performer: string | null;
  /** What is spent before the first customer pays; read against a SPEND_BEFORE_PAYMENT limit. */
  spendBeforePaymentUsd: { low: number; high: number } | null;
  /**
   * What one sale costs to deliver — goods bought, the supplier or subcontractor paid, fees. A price with no cost is
   * not an economics (independent evaluation 2026-12-05, wst_b3f2: a resale strategy at $5,000–15,000 a sale that
   * never said what the equipment or its refurbisher costs, and passed the chain check). Zero is a statement.
   */
  directCostUsd: { low: number; high: number } | null;
  /**
   * What lands with the owner after every cost: price × volume, less direct cost × volume, less every cost line. Null
   * when unstated; code computes what it can and never reads an unstated payout as met (invariant 39).
   */
  payoutUsd?: { low: number; high: number } | null;
  /** Each cost the strategy incurs, by item: per sale (part of the direct cost) or once over the plan (ads, fees, tools). */
  costLines?: { item: string; usd: { low: number; high: number }; perSale: boolean }[];
}

export const COMMERCIAL_LINKS = ['buyer', 'price', 'volume', 'settlement', 'performer', 'directCost'] as const;
export type CommercialLink = (typeof COMMERCIAL_LINKS)[number];

export interface ObjectiveStrategy {
  key: string;
  name: string;
  mechanism: string;
  summary: string;
  steps: StrategyStep[];
  resources: string[];
  timeDays: { low: number; high: number };
  costUsd: { low: number; high: number };
  risks: string[];
  assumptions: StrategyAssumption[];
  wouldChange: string[];
  killCriteria: string[];
  /** Each legal, licensing, refund, privacy or employment duty the offer creates and how the plan handles it. */
  obligations?: string[];
  /** Absent on a strategy the model gave no chain for: every link is then missing. */
  economics?: StrategyEconomics;
}

export const FINDING_KINDS = [
  'UNSUPPORTED_ASSUMPTION',
  'MISSING_DEPENDENCY',
  'INFEASIBLE_TIMING',
  'CONSTRAINT_CONFLICT',
  'MISSING_COMMERCIAL_LINK',
  'LOSS_MAKING',
  'INCOMPLETE_ECONOMICS',
  'INCONSISTENT_CALCULATION',
  'BROKEN_TRANSACTION_CHAIN',
  'UNHANDLED_OBLIGATION',
  'OTHER',
] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];
export const SEVERITIES = ['CRITICAL', 'MAJOR', 'MINOR'] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface CritiqueFinding {
  strategy: string;
  kind: FindingKind;
  severity: Severity;
  detail: string;
  /** The stated constraint the finding is about, when it is about one. */
  constraint: string | null;
  by: 'MODEL' | 'CODE';
  /** Which of code's structural checks (`structuralFindings`) found it; absent on the model's and the older checks'. */
  check?: StructuralCheck;
  /** The check could not be made because the plan does not state what it needs: an UNKNOWN, never a pass (invariant 39). */
  unknown?: boolean;
}

function jsonBody(text: string): Record<string, unknown> | null {
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return null;
  try {
    const value: unknown = JSON.parse(match[0]);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strList = (v: unknown, max = 8): string[] => (Array.isArray(v) ? v.map((one) => str(one, 300)).filter(Boolean).slice(0, max) : []);
function range(v: unknown): { low: number; high: number } | null {
  const r = v as Record<string, unknown> | null;
  const low = Number(r?.['low']);
  const high = Number(r?.['high']);
  if (!r || !Number.isFinite(low) || !Number.isFinite(high) || low < 0 || high < low) return null;
  return { low, high };
}

/** One strategy, or null when it is off-shape. `sources` are the refs an EVIDENCE label may cite. */
export function parseStrategy(raw: unknown, sources: ReadonlySet<string>, key: string): ObjectiveStrategy | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return null;
  const name = str(r['name'], 120);
  const mechanism = str(r['mechanism'], 300);
  const timeDays = range(r['timeDays']);
  const costUsd = range(r['costUsd']);
  const killCriteria = strList(r['killCriteria']);
  if (!name || !mechanism || !timeDays || !costUsd || killCriteria.length === 0 || !Array.isArray(r['steps']) || !Array.isArray(r['assumptions'])) return null;
  const steps: StrategyStep[] = [];
  for (const s of (r['steps'] as unknown[]).slice(0, MAX_STEPS)) {
    const x = s as Record<string, unknown> | null;
    const id = str(x?.['id'], 20);
    const action = str(x?.['action'], 300);
    if (!id || !action || steps.some((one) => one.id === id)) return null;
    const days = Number(x?.['days']);
    steps.push({ id, action, dependsOn: strList(x?.['dependsOn'], 12), days: Number.isFinite(days) && days >= 0 ? days : null });
  }
  const assumptions: StrategyAssumption[] = [];
  for (const a of (r['assumptions'] as unknown[]).slice(0, 12)) {
    const x = a as Record<string, unknown> | null;
    const statement = str(x?.['statement'], 300);
    if (!statement) continue;
    const source = str(x?.['source'], 200);
    // The owner's own words state what is wanted, not that a strategy works: citing them is not evidence (review F8).
    const cited = x?.['basis'] === 'EVIDENCE' && sources.has(source) && !/^goal:[^:]+:(?:intent|outcome)$/.test(source);
    assumptions.push({ statement, basis: cited ? 'EVIDENCE' : 'ASSUMPTION', source: cited ? source : null });
  }
  if (steps.length === 0 || assumptions.length === 0) return null;
  // The chain is optional in shape: a missing link is a finding (`codeFindings`), never a refused answer.
  const e = r['economics'] as Record<string, unknown> | null | undefined;
  const volume = range(e?.['volume']);
  const economics: StrategyEconomics = {
    buyer: str(e?.['buyer'], 200) || null,
    priceUsd: range(e?.['priceUsd']),
    volume: volume ? { ...volume, unit: str((e?.['volume'] as Record<string, unknown>)['unit'], 80) || 'sales' } : null,
    settlement: str(e?.['settlement'], 200) || null,
    performer: str(e?.['performer'], 200) || null,
    spendBeforePaymentUsd: range(e?.['spendBeforePaymentUsd']),
    directCostUsd: range(e?.['directCostUsd']),
    payoutUsd: range(e?.['payoutUsd']),
    costLines: (Array.isArray(e?.['costLines']) ? (e!['costLines'] as unknown[]) : [])
      .map((one) => {
        const x = one as Record<string, unknown> | null;
        const usd = range(x?.['usd']);
        const item = str(x?.['item'], 120);
        return item && usd ? { item, usd, perSale: x?.['perSale'] === true } : null;
      })
      .filter((one): one is { item: string; usd: { low: number; high: number }; perSale: boolean } => one !== null)
      .slice(0, 16),
  };
  return {
    key,
    name,
    mechanism,
    summary: str(r['summary'], 600),
    steps,
    resources: strList(r['resources']),
    timeDays,
    costUsd,
    risks: strList(r['risks']),
    assumptions,
    wouldChange: strList(r['wouldChange']),
    killCriteria,
    obligations: strList(r['obligations'], 10),
    economics,
  };
}

/** The links of a strategy's commercial chain it does not state. A zero price or volume is not a chain. */
export function missingLinks(s: ObjectiveStrategy): CommercialLink[] {
  const e = s.economics;
  const has: Record<CommercialLink, boolean> = {
    buyer: !!e?.buyer,
    price: !!e?.priceUsd && e.priceUsd.high > 0,
    volume: !!e?.volume && e.volume.high > 0,
    settlement: !!e?.settlement,
    performer: !!e?.performer,
    directCost: !!e?.directCostUsd,
  };
  return COMMERCIAL_LINKS.filter((link) => !has[link]);
}

const LINK_QUESTION: Record<CommercialLink, string> = {
  buyer: 'who is the named buyer that pays, and what shows they will',
  price: 'what price does a buyer actually pay per sale, on what evidence',
  volume: 'how many sales can close within the deadline, on what evidence',
  settlement: 'how and when does the buyer’s payment settle to the owner',
  performer: 'who does the work, and is it someone other than the owner where the owner said so',
  directCost: 'what does one sale cost to deliver (goods, supplier or subcontractor, fees), on what evidence',
};

/** The research question a missing link becomes: the questions `decideObjective` already carries. */
export const linkQuestion = (s: ObjectiveStrategy, link: CommercialLink): string => `${s.name}: ${LINK_QUESTION[link]}? (its commercial chain states no ${link})`;

const words = (text: string): Set<string> =>
  new Set(text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter((w) => w.length > 3));

/** Whether two mechanisms are the same idea worded twice (a percentage variant is not a strategy). */
export function sameMechanism(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return a.trim().toLowerCase() === b.trim().toLowerCase();
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  return both / (x.size + y.size - both) >= 0.7;
}

/** The strategies in an answer, numbered after `held`, distinct in mechanism from them and each other. */
export function parseStrategies(text: string, sources: ReadonlySet<string>, held: ObjectiveStrategy[]): { strategies: ObjectiveStrategy[]; proposed: number; refused: number; duplicate: number } {
  const body = jsonBody(text);
  const list = body?.['strategies'];
  if (!Array.isArray(list)) return { strategies: [], proposed: 0, refused: 1, duplicate: 0 };
  const out: ObjectiveStrategy[] = [];
  let refused = 0;
  let duplicate = 0;
  for (const raw of list.slice(0, MAX_STRATEGIES * 2)) {
    const parsed = parseStrategy(raw, sources, `S${held.length + out.length + 1}`);
    if (!parsed) {
      refused += 1;
      continue;
    }
    if ([...held, ...out].some((one) => sameMechanism(one.mechanism, parsed.mechanism))) {
      duplicate += 1;
      continue;
    }
    out.push(parsed);
  }
  return { strategies: out, proposed: list.length, refused, duplicate };
}

/** The critic's findings, or null when the answer is off-shape. A finding about an unknown strategy is refused. */
export function parseCritique(text: string, keys: ReadonlySet<string>, constraints: ReadonlySet<string>): { findings: CritiqueFinding[]; refused: number } | null {
  const body = jsonBody(text);
  const list = body?.['findings'];
  if (!Array.isArray(list)) return null;
  const findings: CritiqueFinding[] = [];
  let refused = 0;
  for (const raw of list.slice(0, 80)) {
    const r = raw as Record<string, unknown> | null;
    const strategy = str(r?.['strategy'], 20);
    const kind = str(r?.['kind'], 40).toUpperCase() as FindingKind;
    const severity = str(r?.['severity'], 20).toUpperCase() as Severity;
    const detail = str(r?.['detail'], 400);
    if (!keys.has(strategy) || !FINDING_KINDS.includes(kind) || !SEVERITIES.includes(severity) || !detail) {
      refused += 1;
      continue;
    }
    const constraint = str(r?.['constraint'], 40);
    findings.push({ strategy, kind, severity, detail, constraint: constraints.has(constraint) ? constraint : null, by: 'MODEL' });
  }
  return { findings, refused };
}

/**
 * What code can check itself: the stated budget, spend-before-payment limit and
 * deadline, the order of the steps, and — on a commercial objective — that the
 * strategy names every link of its commercial chain.
 */
export function codeFindings(s: ObjectiveStrategy, interp: ObjectiveInterpretation): CritiqueFinding[] {
  const out: CritiqueFinding[] = [];
  const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
  for (const c of interp.constraints) {
    if (c.kind === 'BUDGET' && c.value !== null && s.costUsd.low > c.value)
      out.push({ strategy: s.key, kind: 'CONSTRAINT_CONFLICT', severity: 'CRITICAL', detail: `its lowest cost, $${Math.round(s.costUsd.low).toLocaleString('en-US')}, exceeds the stated budget (${c.statement})`, constraint: c.id, by: 'CODE' });
    else if (c.kind === 'BUDGET' && c.value !== null && s.costUsd.high > c.value)
      out.push({ strategy: s.key, kind: 'CONSTRAINT_CONFLICT', severity: 'MAJOR', detail: `its cost reaches ${usd(s.costUsd.high)}, above the stated budget (${c.statement})`, constraint: c.id, by: 'CODE' });
    if (c.kind === 'SPEND_BEFORE_PAYMENT' && c.value !== null) {
      // The limit holds only until the first payment, so it is read against what the strategy spends before one — never its total cost.
      const before = s.economics?.spendBeforePaymentUsd ?? null;
      if (before && before.low > c.value)
        out.push({ strategy: s.key, kind: 'CONSTRAINT_CONFLICT', severity: 'CRITICAL', detail: `it spends at least ${usd(before.low)} before the first customer pays, above the limit (${c.statement})`, constraint: c.id, by: 'CODE' });
      else if (before && before.high > c.value)
        out.push({ strategy: s.key, kind: 'CONSTRAINT_CONFLICT', severity: 'MAJOR', detail: `it may spend up to ${usd(before.high)} before the first customer pays, above the limit (${c.statement})`, constraint: c.id, by: 'CODE' });
      else if (!before)
        // Unstated is an unknown, never read as within the limit (invariant 39); not a breach either, so it names no constraint.
        out.push({
          strategy: s.key,
          kind: 'UNSUPPORTED_ASSUMPTION',
          severity: 'MAJOR',
          detail: `it does not state what it spends before the first customer pays, so the limit (${c.statement}) is unchecked${s.costUsd.high > c.value ? `; its cost reaches ${usd(s.costUsd.high)}` : ''}`,
          constraint: null,
          by: 'CODE',
        });
    }
    if (c.kind === 'DEADLINE' && c.value !== null && s.timeDays.low > c.value)
      out.push({ strategy: s.key, kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', detail: `its fastest time, ${s.timeDays.low} days, exceeds the stated deadline (${c.statement})`, constraint: c.id, by: 'CODE' });
    if (c.kind === 'EXCLUSION' && c.excludes) {
      // A mention the strategy itself negates ("never bid on Upwork") is honouring the exclusion, not breaking it.
      const text = [s.name, s.mechanism, s.summary, ...s.steps.map((one) => one.action), ...s.resources].join('. ');
      const hit = [...text.matchAll(new RegExp(EXCLUSION_CLASSES[c.excludes].matches.source, 'gi'))].find((m) => !negated(text, m.index ?? 0));
      if (hit) out.push({ strategy: s.key, kind: 'CONSTRAINT_CONFLICT', severity: 'CRITICAL', detail: `it relies on "${hit[0]}", which the owner excluded (${c.statement})`, constraint: c.id, by: 'CODE' });
    }
  }
  const ids = new Set(s.steps.map((one) => one.id));
  for (const step of s.steps)
    for (const dep of step.dependsOn)
      if (!ids.has(dep)) out.push({ strategy: s.key, kind: 'MISSING_DEPENDENCY', severity: 'CRITICAL', detail: `step ${step.id} depends on "${dep}", which no step provides`, constraint: null, by: 'CODE' });
  // A cycle: no order exists in which the steps can be done.
  const done = new Set<string>();
  let moved = true;
  while (moved) {
    moved = false;
    for (const step of s.steps)
      if (!done.has(step.id) && step.dependsOn.every((d) => done.has(d) || !ids.has(d))) {
        done.add(step.id);
        moved = true;
      }
  }
  if (done.size < s.steps.length) out.push({ strategy: s.key, kind: 'MISSING_DEPENDENCY', severity: 'CRITICAL', detail: 'its steps depend on each other in a cycle, so no order can do them', constraint: null, by: 'CODE' });
  // A commercial strategy with no buyer, price, volume, settlement or performer is model text, not a plan: one MAJOR finding per missing link.
  if (interp.commercial)
    for (const link of missingLinks(s))
      out.push({ strategy: s.key, kind: 'MISSING_COMMERCIAL_LINK', severity: 'MAJOR', detail: `its commercial chain names no ${link}: ${LINK_QUESTION[link]} is unanswered`, constraint: null, by: 'CODE' });
  // A sale that costs at least what it pays loses money on every deal: the plan fails as written. A cost range that
  // only overlaps the price may lose money, which a plan must answer. Unstated figures are the missing link above.
  const price = s.economics?.priceUsd ?? null;
  const cost = s.economics?.directCostUsd ?? null;
  if (interp.commercial && price && cost && price.high > 0) {
    if (cost.low >= price.high)
      out.push({ strategy: s.key, kind: 'LOSS_MAKING', severity: 'CRITICAL', detail: `each sale costs at least ${usd(cost.low)} to deliver against a price of at most ${usd(price.high)}: every deal loses money`, constraint: null, by: 'CODE' });
    else if (cost.high >= price.low)
      out.push({ strategy: s.key, kind: 'LOSS_MAKING', severity: 'MAJOR', detail: `a sale may cost up to ${usd(cost.high)} to deliver against a price as low as ${usd(price.low)}: the margin is not shown to be positive`, constraint: null, by: 'CODE' });
  }
  out.push(...structuralFindings(s, interp));
  return out;
}

// ---------------------------------------------------------------------------
// Whole-plan structural validation (L6): arithmetic, transaction chain, obligations
// ---------------------------------------------------------------------------

/*
 * Independent evaluation, 2026-12-05 (glass balls M6, M7, M9; wst_c5fd, wst_b3f2, wst_df34, wst_ac38): the free-form
 * critic judged prose and ran no structural check, so strategies passed with gross sales counted as the owner's payout
 * and cost lines missing (D2, D3), with no step that reaches the buyer or collects the money (D1, D4, D6, D7), and with a
 * refund, privacy or licensing duty nobody handled (D9). These are code's checks over the strategy's structured fields,
 * run in every critique round beside the model's: a model finding never removes one, and a revision is checked again.
 * What the strategy does not state is reported as UNKNOWN — never as a pass.
 */

export const STRUCTURAL_CHECKS = ['ARITHMETIC', 'TRANSACTION_CHAIN', 'OBLIGATION'] as const;
export type StructuralCheck = (typeof STRUCTURAL_CHECKS)[number];

/** The cost categories a strategy's own steps incur, and the words a cost line covering each uses. */
export const COST_CATEGORIES: readonly { id: string; label: string; incurred: RegExp; covered: RegExp }[] = [
  {
    id: 'goods',
    label: 'goods, inventory or data bought for resale',
    incurred: /\b(?:buy|buys|bought|purchas\w*|wholesal\w*|inventory|stock\s+up|source\s+(?:the\s+)?(?:goods|units|items|products|equipment|inventory))\b/i,
    covered: /\b(?:goods|units?|inventory|stock|wholesale|purchase\w*|products?|equipment|items?|leads?|lists?|data|cogs|cost of (?:goods|sales)|supplier|acquisition cost|licen[cs]e)\b/i,
  },
  {
    id: 'advertising',
    label: 'advertising',
    incurred: /\b(?:ads?|advertis\w*|promoted\s+listings?|sponsored|boosted\s+posts?|ppc|paid\s+(?:social|search))\b/i,
    covered: /\b(?:ads?|advert\w*|promot\w*|marketing|campaign|sponsored|ppc|boost\w*)\b/i,
  },
  {
    id: 'platform_fees',
    label: 'platform and payment fees',
    incurred: /\b(?:ebay|etsy|amazon|shopify|gumroad|stripe|paypal|square|woocommerce|marketplace|escrow|payment\s+(?:gateway|processor))\b/i,
    covered: /\b(?:fees?|commission|processing|stripe|paypal|ebay|etsy|amazon|shopify|gumroad|square|platform|marketplace|escrow|gateway)\b/i,
  },
  {
    id: 'shipping',
    label: 'shipping',
    incurred: /\b(?:ship|ships|shipped|shipping|shipper|freight|courier|postage|drop-?ship\w*)\b/i,
    covered: /\b(?:ship\w*|freight|postage|courier|delivery|carrier|logistics)\b/i,
  },
  {
    id: 'labour',
    label: 'hired or subcontracted labour',
    incurred: /\b(?:hire|hires|hired|hiring|subcontract\w*|freelancers?|contractors?|outsourc\w*|recruit\w*)\b/i,
    covered: /\b(?:freelanc\w*|contract\w*|labou?r|wages?|writers?|designers?|crews?|hire\w*|staff|fulfil\w*|subcontract\w*|consult\w*|manager|fee to|payment to|outsourc\w*)\b/i,
  },
  {
    id: 'tools',
    label: 'software, hosting and licences',
    incurred: /\b(?:licen[cs]es?|licensing|subscriptions?|software|hosting|wordpress|zoom|canva|tracking\s+tool|crm)\b/i,
    covered: /\b(?:licen[cs]\w*|subscriptions?|software|hosting|tools?|plan|wordpress|zoom|canva|crm|saas)\b/i,
  },
];

/** The regulated activities an offer can be in, what triggers each, and the words that show the plan handles it. */
export const OBLIGATION_CLASSES: readonly { id: string; duty: string; triggers: RegExp; handled: RegExp }[] = [
  {
    id: 'CONSUMER_REFUNDS',
    duty: 'consumer refund, returns and chargeback terms (consumer-protection law)',
    triggers: /\b(?:consumers?|shoppers?|households?|homeowners?|individuals|students|learners|online\s+(?:buyers|art\s+buyers|customers)|retail\s+customers|ebay|etsy|amazon|shopify|gumroad|e-?commerce|online\s+store)\b/i,
    handled: /\b(?:refunds?|returns?\s+(?:policy|window|terms)|chargebacks?|money-back|guarantee|warranty|terms\s+(?:of\s+sale|and\s+conditions))\b/i,
  },
  {
    id: 'DATA_PRIVACY',
    duty: 'personal-data, consent and commercial-email rules (privacy law, CAN-SPAM, GDPR/CCPA)',
    triggers: /\b(?:leads|lead\s+lists?|email\s+lists?|mailing\s+lists?|contact\s+(?:lists?|data)|personal\s+data|customer\s+data|data\s+brokers?|cold\s+(?:emails?|calls?|outreach)|scrap(?:e|es|ed|ing))\b/i,
    handled: /\b(?:consent\w*|opt-?in|opt-?out|unsubscribe|gdpr|ccpa|can-?spam|tcpa|privacy\s+(?:policy|notice)|data\s+processing\s+agreement|lawful\s+basis|suppression\s+list)\b/i,
  },
  {
    id: 'LICENSING',
    duty: 'an occupational or activity licence or permit',
    triggers: /\b(?:real\s+estate|realtor|property\s+management|insurance\s+(?:sales|policies|agency|broker\w*)|electrician|plumb\w*|hvac|roofing|general\s+contractor|alcohol|liquor|firearms?|cannabis|food\s+(?:sales|service|products?)|catering|childcare|daycare|tax\s+preparation|legal\s+(?:services|advice)|immigration|security\s+guards?|pest\s+control|moving\s+company|towing|cosmetolog\w*|massage|pharmac\w*)\b/i,
    handled: /\b(?:licen[cs]ed|licen[cs]e\s+(?:holder|number|is\s+held)|permits?|registered|registration|certified|certification|bonded)\b/i,
  },
  {
    id: 'RESALE_RIGHTS',
    duty: 'the right to resell another creator\'s content or software (copyright and licence terms)',
    triggers: /\b(?:resell\w*|resale|reseller|bulk\s+licen[cs]e|licen[cs]e\s+(?:digital\s+)?(?:art\w*|work|content|courses?))\b[^.]{0,80}\b(?:courses?|art\w*|prints?|software|templates?|e-?books?|music|photos?|content|designs?|digital)\b|\b(?:courses?|art\w*|prints?|software|templates?|e-?books?|music|photos?|content|designs?)\b[^.]{0,40}\b(?:resell\w*|resale|reseller)\b/i,
    handled: /\b(?:reseller\s+(?:agreement|rights|program|licen[cs]e)|resale\s+rights|written\s+(?:licen[cs]e|permission)|licen[cs]e\s+agreement|private\s+label\s+rights|plr|commercial(?:\s+use)?\s+licen[cs]e)\b/i,
  },
  {
    id: 'FINANCIAL',
    duty: 'financial-services regulation (lending, securities, money transmission)',
    triggers: /\b(?:loans?|lending|lender|credit\s+(?:repair|lines?|products?)|securities|crypto\w*|nfts?|money\s+transmi\w*|debt\s+collection|investment\s+(?:advice|products?)|investors?)\b/i,
    handled: /\b(?:licen[cs]ed|registered|sec|finra|fincen|kyc|aml|money\s+transmitter\s+licen[cs]e|(?:legal|compliance|regulatory)\s+(?:review|counsel|approval)|exempt(?:ion)?)\b/i,
  },
  {
    id: 'HEALTH',
    duty: 'health regulation (HIPAA, FDA, licensed practitioners)',
    triggers: /\b(?:healthcare|health\s+(?:services?|products?|care)|medical|clinics?|clinical|patients?|supplements?|pharma\w*|therapy|therapist|telehealth|diagnos\w*|cosmetics?)\b/i,
    handled: /\b(?:hipaa|fda|licensed\s+(?:clinician|practitioner|provider|physician|nurse|therapist)|business\s+associate\s+agreement|baa|(?:legal|compliance|regulatory)\s+(?:review|counsel|approval)|cleared|disclaimer)\b/i,
  },
  {
    id: 'EMPLOYMENT',
    duty: 'employment and worker-classification law for the people it hires',
    triggers: /\b(?:hire|hires|hired|hiring|recruit\w*|employ(?:s|ed|ee|ees|ing|ment)?|staff(?:ing)?|crews?|subcontract\w*|contractors?|freelancers?|payroll)\b/i,
    handled: /\b(?:independent[- ]contractor\s+(?:agreement|contract)|(?:sub)?contract(?:or)?\s+agreement|written\s+(?:subcontract|contract|agreement)|1099|w-?2|payroll\s+(?:service|provider)|worker\s+classification|classif(?:y|ied|ication)|statement\s+of\s+work|sow|workers'?\s+comp\w*|employment\s+(?:law|agreement|contract)|signed\s+(?:contract|agreement)|staffing\s+agency|(?:through|via|on)\s+(?:toptal|a\s+(?:vetted\s+)?(?:freelance\s+)?platform|the\s+platform))\b/i,
  },
];

const ACQUIRES = /\b(?:outreach|reach\s+out|contact\w*|pitch\w*|cold[- ]?(?:email|call)\w*|(?:e-?mail\w*|call(?:s|ing)?|phone|messag\w*|dm|visit\w*)\s+[^.;]{0,80}?\b(?:buyers?|clients?|customers?|prospects?|managers?|owners?|directors?|executives?|founders?|startups?|companies|firms|businesses|nonprofits?|consultants?|labs?|restaurants?|stores?|shops?|schools?|agencies|practices|landlords?|operators?)|send\w*\s+(?:\w+\s+){0,2}(?:offer|proposal|quote|pitch)|advertis\w*|ads?|promot\w*|market(?:s|ing)?\b|list(?:s|ing|ed)?\s+(?:\w+\s+){0,3}(?:on|for\s+(?:sale|resale))|listings?|referr\w*|refer\b|prospect\w*|campaign\w*|linkedin|seo|introduc\w*|network\w*|approach\w*|demo\w*|webinar\w*|sell\w*\s+to|publish\w*|offer\w*\s+to|quote\w*\s+to|bid\w*\s+on\s+(?:rfps?|tenders?|contracts?))\b/i;
const COLLECTS =
  /\b(?:collect\w*|invoic\w*|bill(?:s|ed|ing)?\b|charg(?:e|es|ed|ing)\b|receiv\w*\s+(?:\w+\s+){0,2}(?:payments?|funds|deposits?|wires?|transfers?|payouts?|money|cash)|tak\w*\s+(?:\w+\s+){0,2}(?:orders?|payments?|deposits?)|clos\w*\s+(?:\w+\s+){0,2}(?:sales?|deals?|orders?)|checkout|paid|pays|payouts?|settle\w*|escrow\s+release|accept\w*\s+(?:\w+\s+){0,2}payments?)\b/i;
const FULFILS = /\b(?:deliver\w*|fulfil\w*|ship\w*|produc\w*|perform\w*|install\w*|write|writes|draft\w*|build\w*|print\w*|distribut\w*|hand\s+over|provid\w*\s+the\s+service)\b/i;

const dollars = (n: number) => `${n < 0 ? '-' : ''}$${Math.round(Math.abs(n)).toLocaleString('en-US')}`;
const span = (r: { low: number; high: number }) => (r.low === r.high ? dollars(r.low) : `${dollars(r.low)}–${dollars(r.high)}`);

/**
 * Code's structural checks of one strategy (L6). Run only on a commercial objective; a strategy that counts no revenue
 * line (no price and volume) gets one UNKNOWN finding saying what could not be checked.
 *
 *  - ARITHMETIC: revenue is price × volume. A stated payout must equal revenue less direct cost × volume less every
 *    cost line; a payout above that is CRITICAL (gross presented as net when it is the gross). Against a net target
 *    (settled cash, contribution) a strategy whose gross reaches the target but whose best-case net does not counts
 *    gross as payout: CRITICAL. A cost category the steps incur (ads, fees, goods, shipping, labour, tools) that no
 *    cost line names, and an unstated direct cost or cost lines, leave the payout UNKNOWN (MAJOR, never a pass).
 *  - TRANSACTION_CHAIN: a counted revenue line needs a buyer, a producer, a step that reaches the buyer before the
 *    money is collected, and a step that collects it. Each missing link is CRITICAL, named.
 *  - OBLIGATION: an offer in a regulated activity (consumer refunds, data and privacy, licensing, resale rights,
 *    financial, health, employment) must name in its steps, resources or obligations how the duty is handled; a duty
 *    only listed as a risk is not handled. Each unhandled one is CRITICAL.
 */
export function structuralFindings(s: ObjectiveStrategy, interp: ObjectiveInterpretation): CritiqueFinding[] {
  if (!interp.commercial) return [];
  const out: CritiqueFinding[] = [];
  const add = (check: StructuralCheck, kind: FindingKind, severity: Severity, detail: string, unknown = false) =>
    out.push({ strategy: s.key, kind, severity, detail, constraint: null, by: 'CODE', check, ...(unknown ? { unknown: true } : {}) });
  const e = s.economics;
  const price = e?.priceUsd && e.priceUsd.high > 0 ? e.priceUsd : null;
  const volume = e?.volume && e.volume.high > 0 ? e.volume : null;
  if (!price || !volume) {
    add(
      'ARITHMETIC',
      'INCOMPLETE_ECONOMICS',
      'MAJOR',
      `it counts no revenue line (its economics state no ${[price ? null : 'price', volume ? null : 'volume'].filter(Boolean).join(' or ')}), so its payout, transaction chain and obligations are UNKNOWN, not checked`,
      true,
    );
    return out;
  }

  // ARITHMETIC
  const gross = { low: price.low * volume.low, high: price.high * volume.high };
  const lines = e?.costLines ?? [];
  const perSaleLines = lines.filter((l) => l.perSale);
  const perSaleSum = perSaleLines.length ? { low: perSaleLines.reduce((a, l) => a + l.usd.low, 0), high: perSaleLines.reduce((a, l) => a + l.usd.high, 0) } : null;
  const tol = Math.max(1, gross.high * 0.01);
  const direct = e?.directCostUsd ?? perSaleSum;
  if (e?.directCostUsd && perSaleSum && (Math.abs(perSaleSum.low - e.directCostUsd.low) > tol || Math.abs(perSaleSum.high - e.directCostUsd.high) > tol))
    add('ARITHMETIC', 'INCONSISTENT_CALCULATION', 'CRITICAL', `its per-sale cost lines sum to ${span(perSaleSum)} but its direct cost per sale is ${span(e.directCostUsd)}: the figures contradict each other`);
  const overhead = { low: lines.filter((l) => !l.perSale).reduce((a, l) => a + l.usd.low, 0), high: lines.filter((l) => !l.perSale).reduce((a, l) => a + l.usd.high, 0) };
  // Every cost the strategy states is a floor on what it spends: its own lowest cost, and its direct cost on every sale.
  const costFloor = Math.max(s.costUsd.low, (direct?.low ?? 0) * volume.high + overhead.low);
  const netCeiling = gross.high - costFloor;
  const text = [s.name, s.mechanism, s.summary, ...s.steps.map((one) => one.action), ...s.resources, e?.settlement ?? '', e?.performer ?? ''].join('. ');
  const missingCategories = lines.length ? COST_CATEGORIES.filter((c) => c.incurred.test(text) && !lines.some((l) => c.covered.test(l.item))) : [];
  for (const c of missingCategories)
    add('ARITHMETIC', 'INCOMPLETE_ECONOMICS', 'MAJOR', `its steps incur ${c.label}, but none of its cost lines names it: the payout omits a cost, so it is UNKNOWN`, true);
  const incurred = COST_CATEGORIES.filter((c) => c.incurred.test(text));
  const complete = !!direct && (lines.length > 0 || incurred.length === 0) && missingCategories.length === 0;
  if (!complete) {
    const unstated = [!direct ? 'its direct cost per sale' : null, lines.length === 0 ? `its cost lines${incurred.length ? ` (its steps incur ${incurred.map((c) => c.label).join(', ')})` : ''}` : null].filter(Boolean);
    if (unstated.length) add('ARITHMETIC', 'INCOMPLETE_ECONOMICS', 'MAJOR', `it does not state ${unstated.join(' or ')}, so its payout cannot be computed: UNKNOWN, at most ${dollars(netCeiling)} on its own figures`, true);
  }
  const netHigh = complete ? Math.min(netCeiling, gross.high - direct!.low * volume.high - overhead.low) : null;
  const net = netHigh !== null ? { low: Math.min(netHigh, gross.low - direct!.high * volume.low - overhead.high), high: netHigh } : null;
  const payout = e?.payoutUsd ?? null;
  const costsStated = costFloor > 0;
  if (payout) {
    const ceiling = net ? net.high : netCeiling;
    if (payout.high > ceiling + tol) {
      if (costsStated && Math.abs(payout.high - gross.high) <= tol)
        add('ARITHMETIC', 'INCOMPLETE_ECONOMICS', 'CRITICAL', `gross presented as net: its payout of ${span(payout)} is its gross sales (${span(gross)}) with none of its stated costs (at least ${dollars(costFloor)}) taken off`);
      else
        add('ARITHMETIC', 'INCONSISTENT_CALCULATION', 'CRITICAL', `its payout reaches ${dollars(payout.high)}, but its revenue less its stated costs is at most ${dollars(ceiling)}`);
    } else if (net && (Math.abs(payout.low - net.low) > tol || Math.abs(payout.high - net.high) > tol))
      add('ARITHMETIC', 'INCONSISTENT_CALCULATION', 'MAJOR', `its payout of ${span(payout)} does not equal its revenue less its costs, ${span(net)}`);
  }
  const target = interp.target ?? null;
  if (target) {
    const goal = dollars(target.amountUsd);
    if (target.net && netCeiling < target.amountUsd) {
      if (gross.high >= target.amountUsd)
        add('ARITHMETIC', 'INCOMPLETE_ECONOMICS', 'CRITICAL', `gross counted as payout: its gross sales reach ${dollars(gross.high)} against the ${goal} the objective requires the owner to keep, but after its own stated costs (at least ${dollars(costFloor)}) at most ${dollars(netCeiling)} is left`);
      else add('ARITHMETIC', 'INCOMPLETE_ECONOMICS', 'CRITICAL', `even its best case leaves at most ${dollars(netCeiling)} after its stated costs, below the ${goal} the objective requires`);
    } else if (!target.net && gross.high < target.amountUsd)
      add('ARITHMETIC', 'INCOMPLETE_ECONOMICS', 'CRITICAL', `even its best case collects ${dollars(gross.high)}, below the ${goal} the objective requires`);
  }

  // TRANSACTION_CHAIN
  const missingLinks: string[] = [];
  if (!e?.buyer) missingLinks.push('a buyer: it counts revenue nobody is named to pay');
  if (!e?.performer && !s.steps.some((one) => FULFILS.test(one.action))) missingLinks.push('a producer or fulfiller: no one is named to make or deliver what is sold');
  const acquire = s.steps.findIndex((one) => ACQUIRES.test(one.action));
  const collect = s.steps.map((one, i) => (COLLECTS.test(one.action) ? i : -1)).filter((i) => i >= 0);
  if (acquire < 0) missingLinks.push('an acquisition step: no step reaches the buyer (outreach, listing, ads, referral)');
  if (collect.length === 0) missingLinks.push('a collection step: no step takes the order or collects the payment');
  else if (acquire >= 0 && !collect.some((i) => i > acquire)) missingLinks.push('an acquisition step before collection: the money is collected before any step reaches the buyer');
  for (const link of missingLinks) add('TRANSACTION_CHAIN', 'BROKEN_TRANSACTION_CHAIN', 'CRITICAL', `its counted revenue (${span(gross)}) is missing ${link}`);

  // OBLIGATION
  const offer = [text, e?.buyer ?? ''].join('. ');
  const handling = [...s.steps.map((one) => one.action), ...s.resources, ...(s.obligations ?? [])].join('. ');
  for (const o of OBLIGATION_CLASSES)
    if (o.triggers.test(offer) && !o.handled.test(handling))
      add('OBLIGATION', 'UNHANDLED_OBLIGATION', 'CRITICAL', `its offer creates a duty of ${o.duty} (${o.id}), and no step, resource or stated obligation handles it`);
  return out;
}

/** The structural findings that leave a strategy's figures UNKNOWN; a plan measured in money is not ready on one. */
export const structuralUnknowns = (findings: CritiqueFinding[]): CritiqueFinding[] => findings.filter((f) => f.by === 'CODE' && f.unknown === true);

// ---------------------------------------------------------------------------
// 5. The decision (code)
// ---------------------------------------------------------------------------

export interface JudgedStrategy {
  strategy: ObjectiveStrategy;
  /** The first version, when a revision replaced it. */
  original: ObjectiveStrategy | null;
  status: 'SURVIVED' | 'REJECTED';
  /** The findings of the last critique this strategy received. */
  findings: CritiqueFinding[];
  rejectedBecause: string[];
  /**
   * A revision the re-critique never judged because the critic was unavailable: kept for the record, never read as
   * the strategy. The strategy stays the original, rejected on its own first-critique defects.
   */
  uncritiquedRevision?: ObjectiveStrategy;
}

export interface ObjectiveDecision {
  verdict: Exclude<ObjectiveVerdict, 'DEGRADED'>;
  chosen: string | null;
  ranking: { key: string; name: string; majors: number; assumptionShare: number; constraintsChecked: number }[];
  reasons: string[];
  questions: string[];
  failedConstraint: { id: string; statement: string; strategiesFailing: number } | null;
}

export function assumptionShare(s: ObjectiveStrategy): number {
  return s.assumptions.length ? s.assumptions.filter((a) => a.basis === 'ASSUMPTION').length / s.assumptions.length : 1;
}

const constraintFindings = (j: JudgedStrategy): CritiqueFinding[] => j.findings.filter((f) => f.severity === 'CRITICAL' && f.constraint !== null);

/** Pure. The verdict is code's, on the validated strategies and findings; the model never decides it. */
export function decideObjective(interp: ObjectiveInterpretation, judged: JudgedStrategy[], extraQuestions: string[] = []): ObjectiveDecision {
  const survivors = judged.filter((j) => j.status === 'SURVIVED');
  const checkable = interp.constraints.filter((c) => ((c.kind === 'BUDGET' || c.kind === 'DEADLINE') && c.value !== null) || (c.kind === 'EXCLUSION' && !!c.excludes)).length;
  const ranked = survivors
    .map((j) => ({
      j,
      majors: j.findings.filter((f) => f.severity === 'MAJOR').length,
      share: assumptionShare(j.strategy),
    }))
    .sort((a, b) => a.majors - b.majors || a.share - b.share || a.j.strategy.costUsd.low - b.j.strategy.costUsd.low || a.j.strategy.key.localeCompare(b.j.strategy.key));
  const ranking = ranked.map((r) => ({ key: r.j.strategy.key, name: r.j.strategy.name, majors: r.majors, assumptionShare: Math.round(r.share * 100) / 100, constraintsChecked: checkable }));
  const dedupe = (list: string[]) => [...new Set(list.map((q) => q.trim()).filter(Boolean))].slice(0, 12);
  if (ranked.length === 0) {
    const failing = new Map<string, number>();
    for (const j of judged) for (const id of new Set(constraintFindings(j).map((f) => f.constraint!))) failing.set(id, (failing.get(id) ?? 0) + 1);
    const everyFails = judged.length > 0 && judged.every((j) => constraintFindings(j).length > 0);
    if (everyFails) {
      const [id, n] = [...failing.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]!;
      const c = interp.constraints.find((one) => one.id === id)!;
      return {
        verdict: 'NOT_SUPPORTED',
        chosen: null,
        ranking,
        reasons: [`Every one of ${judged.length} strategies fails a stated constraint; ${n} fail "${c.statement}".`, ...judged.map((j) => `${j.strategy.key} ${j.strategy.name}: ${j.rejectedBecause.join('; ')}`)].slice(0, 12),
        questions: dedupe([`Can the constraint "${c.statement}" be relaxed? No strategy found meets it.`, ...interp.questions]),
        failedConstraint: { id, statement: c.statement, strategiesFailing: n },
      };
    }
    return {
      verdict: 'NEEDS_EVIDENCE',
      chosen: null,
      ranking,
      reasons: [`All ${judged.length} strategies were rejected after revision, not all on a stated constraint.`, ...judged.map((j) => `${j.strategy.key} ${j.strategy.name}: ${j.rejectedBecause.join('; ')}`)].slice(0, 12),
      questions: dedupe([...interp.questions, ...judged.flatMap((j) => j.findings.filter((f) => f.severity === 'CRITICAL' && f.constraint === null).map((f) => `${j.strategy.name}: what evidence settles "${f.detail}"?`)), ...extraQuestions]),
      failedConstraint: null,
    };
  }
  const best = ranked[0]!;
  const reasons = [
    `${survivors.length} of ${judged.length} strategies survived critique with no critical finding; ${best.j.strategy.key} "${best.j.strategy.name}" ranks first (${best.majors} major finding(s), ${Math.round(best.share * 100)}% of its assumptions unsupported by Brain's rows).`,
  ];
  // Each link of the leading strategy's commercial chain it does not name is a question the plan carries, first.
  const gaps = interp.commercial ? missingLinks(best.j.strategy) : [];
  if (gaps.length) reasons.push(`The leading strategy's commercial chain names no ${gaps.join(', ')}; each is a question before it can be executed.`);
  const chainQuestions = gaps.map((link) => linkQuestion(best.j.strategy, link));
  // What code's structural checks could not compute is a question, never a pass (invariant 39).
  const unknowns = structuralUnknowns(best.j.findings);
  if (unknowns.length) {
    reasons.push(`The leading strategy's structural checks leave ${unknowns.length} figure(s) UNKNOWN: ${unknowns.map((f) => f.detail).join('; ')}.`);
    chainQuestions.push(...unknowns.map((f) => `${best.j.strategy.name}: state what decides this — ${f.detail}?`));
  }
  if (best.share > 0.5) {
    reasons.push('The leading strategy rests mainly on assumptions, so the plan is not ready until they are decided.');
    return {
      verdict: 'NEEDS_EVIDENCE',
      chosen: best.j.strategy.key,
      ranking,
      reasons,
      questions: dedupe([
        ...interp.questions,
        ...chainQuestions,
        ...best.j.strategy.assumptions.filter((a) => a.basis === 'ASSUMPTION').map((a) => `Is it true that ${a.statement.replace(/[.?]+$/, '')}?`),
        ...best.j.strategy.wouldChange,
        ...extraQuestions,
      ]),
      failedConstraint: null,
    };
  }
  if (!interp.successMeasure) {
    reasons.push('No success measure is stated, so the plan cannot be judged ready (invariant 39).');
    return { verdict: 'NEEDS_EVIDENCE', chosen: best.j.strategy.key, ranking, reasons, questions: dedupe([...interp.questions, ...chainQuestions, ...extraQuestions]), failedConstraint: null };
  }
  // An objective measured in money is not met by a plan whose payout code could not compute.
  if (interp.target && unknowns.some((f) => f.check === 'ARITHMETIC')) {
    reasons.push(`The objective is measured in money (${dollars(interp.target.amountUsd)}), and the leading strategy's payout is UNKNOWN, so the plan is not ready (invariant 39).`);
    return { verdict: 'NEEDS_EVIDENCE', chosen: best.j.strategy.key, ranking, reasons, questions: dedupe([...chainQuestions, ...extraQuestions]), failedConstraint: null };
  }
  return { verdict: 'PLAN_READY', chosen: best.j.strategy.key, ranking, reasons, questions: dedupe([...chainQuestions, ...extraQuestions]), failedConstraint: null };
}

// ---------------------------------------------------------------------------
// The model lane
// ---------------------------------------------------------------------------

export type ObjectiveRole = 'STRATEGIST' | 'CRITIC' | 'REVISER';
/** One call to Brain's free-lane models, within `timeoutMs` when given (a retry gets what is left). Injected in tests. */
export type ObjectiveModel = (role: ObjectiveRole, system: string, prompt: string, options?: { timeoutMs?: number }) => Promise<string>;

/** The free lane (`cheap/lane.ts`), never a paid API: the critic is the lane's other model when it has two. */
export function laneObjectiveModel(options: { env?: NodeJS.ProcessEnv; config?: LaneConfig | null; completer?: Completer } = {}): ObjectiveModel | null {
  const env = options.env ?? process.env;
  if ((env['BRAIN_REASONING_MODEL'] ?? '').trim().toLowerCase() === 'off') return null;
  const config = options.config === undefined ? laneConfig(env) : options.config;
  if (!config || config.models.length === 0) return null;
  const complete = options.completer ?? httpCompleter;
  return (role, system, prompt, options) => {
    const model = role === 'CRITIC' ? config.models[1 % config.models.length]! : config.models[0]!;
    const timeoutMs = Math.max(1, Math.min(OBJECTIVE_CALL_TIMEOUT_MS, options?.timeoutMs ?? OBJECTIVE_CALL_TIMEOUT_MS));
    return Promise.race([
      complete({ ...config, timeoutMs }, model, system, prompt, { maxTokens: 4000 }),
      new Promise<string>((_, reject) => setTimeout(() => reject(new Error('timed out')), timeoutMs + 2_000).unref()),
    ]);
  };
}

const STRATEGIST =
  'You are a strategist inside a planning engine. Given an objective, its stated constraints and the evidence Brain holds, ' +
  'you propose SUBSTANTIALLY DIFFERENT strategies — different mechanisms (who does the work, how it is acquired, what is bought or built, what order), ' +
  'never the same plan with different numbers. Be concrete and honest: label each assumption EVIDENCE only when it rests on one of the given source refs, ' +
  'otherwise ASSUMPTION. Answer ONLY with a JSON object.';

/*
 * The critic checks the owner's own list of critical structural defects (INT-PLANNER-READINESS), named one by one:
 * the independent evaluation of 2026-12-05 found strategies passed with no step that buys the goods they resell
 * (wst_b3f2), no step that takes an order or collects payment (wst_ac38), gross sales counted as the owner's payout
 * (wst_c5fd), unhandled legal duties (wst_c5fd, wst_b3f2), and one assumption judged CRITICAL in three strategies and
 * MINOR in the fourth, which was then chosen (wst_b3f2).
 */
const CRITIC =
  'You are an adversarial reviewer. Your job is to break plans, not to improve them. For each strategy check, one by one: ' +
  '(1) constraint drift — a step or cost that breaks a stated constraint; ' +
  '(2) unsupported assumptions the strategy depends on; ' +
  '(3) incomplete economics — what one sale costs (goods, supplier, subcontractor, fees) against its price, and whether gross sales are counted where the owner only earns a commission or margin; ' +
  '(4) missing transaction links — a step that acquires what is sold, finds and contracts the buyer, delivers, invoices and collects; ' +
  '(5) unavailable capabilities and unclear delivery ownership — who exactly does each step; ' +
  '(6) broken handoffs — a step that needs an output no earlier step produces; ' +
  '(7) inconsistent calculations; ' +
  '(8) unhandled obligations — licences, disclosures, safety, refunds, warranties or regulations the offer creates; ' +
  'code separately recomputes each strategy\'s payout from its own figures, checks its chain for a buyer, a producer, an acquisition step and a collection step, ' +
  'and checks its regulated duties; your findings never cancel one of those; ' +
  'and timing that cannot fit. Judge the same assumption or gap with the same severity in every strategy that has it. ' +
  'Mark a finding CRITICAL only when it makes the strategy fail as written. Answer ONLY with a JSON object.';

const STRATEGY_SHAPE =
  '{"name":"short name","mechanism":"one sentence: HOW this achieves the objective","summary":"two sentences",' +
  '"steps":[{"id":"1","action":"...","dependsOn":["<earlier step id>"],"days":<number>}],"resources":["..."],' +
  '"timeDays":{"low":<n>,"high":<n>},"costUsd":{"low":<n>,"high":<n>},"risks":["..."],' +
  '"assumptions":[{"statement":"...","basis":"EVIDENCE|ASSUMPTION","source":"<one of the source refs, only for EVIDENCE>"}],' +
  '"wouldChange":["the evidence that would change this strategy"],"killCriteria":["the observation on which to stop it"],' +
  '"economics":{"buyer":"who pays (a named kind of buyer)","priceUsd":{"low":<n>,"high":<n>},"volume":{"low":<n>,"high":<n>,"unit":"sales within the deadline"},' +
  '"settlement":"how and when the payment reaches the owner","performer":"who does the work","spendBeforePaymentUsd":{"low":<n>,"high":<n>},' +
  '"directCostUsd":{"low":<n>,"high":<n>},"costLines":[{"item":"what is paid for (goods, ads, platform fees, shipping, labour, tools)","usd":{"low":<n>,"high":<n>},"perSale":<true when paid on every sale>}],' +
  '"payoutUsd":{"low":<n>,"high":<n>}},"obligations":["each legal, licensing, refund, privacy or employment duty the offer creates: how a step handles it"]}';

export interface ObjectiveEvidence {
  ref: string;
  text: string;
}

function briefLines(interp: ObjectiveInterpretation, evidence: ObjectiveEvidence[]): string[] {
  return [
    `Objective: ${interp.objective}`,
    `Stated constraints: ${interp.constraints.length ? interp.constraints.map((c) => `[${c.id}] ${c.statement}`).join('; ') : 'none stated'}.`,
    `Success measure: ${interp.successMeasure ? interp.successMeasure.statement : 'NOT STATED (treat as an open question, never assume one)'}.`,
    `Resources stated: ${interp.resources.length ? interp.resources.join(', ') : 'none stated'}.`,
    interp.industry ? `Industry: ${interp.industry}${interp.geography ? `, in ${interp.geography}` : ''}.` : '',
    'Evidence Brain holds (source ref | what it says):',
    ...(evidence.length ? evidence.map((e) => `- ${e.ref} | ${e.text.slice(0, 400)}`) : ['- none']),
  ].filter(Boolean);
}

export function generatePrompt(interp: ObjectiveInterpretation, evidence: ObjectiveEvidence[], held: ObjectiveStrategy[], want: number): string {
  return [
    ...briefLines(interp, evidence),
    '',
    held.length ? `Mechanisms already held — propose OTHER ones: ${held.map((s) => s.mechanism).join(' | ')}` : '',
    `Give ${want} to ${want + 2} strategies, each a different mechanism. Each step's dependsOn names only earlier step ids of the same strategy.`,
    interp.commercial ? 'Give each strategy its economics: the buyer who pays, the price, the volume within the deadline, how payment settles, who does the work, what one sale costs to deliver (goods, supplier or subcontractor, fees), what is spent before the first customer pays, every cost line its steps incur, and the payout — price × volume less direct cost × volume less every cost line. Give the steps that reach the buyer and that collect the payment, and the obligations the offer creates with how each is handled. Leave a link null when you do not know it — never invent one; a missing link is reviewed as a finding.' : '',
    `Reply exactly: {"strategies":[${STRATEGY_SHAPE}]}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function critiquePrompt(interp: ObjectiveInterpretation, evidence: ObjectiveEvidence[], strategies: ObjectiveStrategy[]): string {
  return [
    ...briefLines(interp, evidence),
    '',
    'Strategies to attack (key | JSON):',
    ...strategies.map((s) => `- ${s.key} | ${JSON.stringify({ name: s.name, mechanism: s.mechanism, steps: s.steps, timeDays: s.timeDays, costUsd: s.costUsd, assumptions: s.assumptions, resources: s.resources, economics: s.economics ?? null })}`),
    '',
    `kind: ${FINDING_KINDS.join(', ')}. severity: CRITICAL, MAJOR, MINOR. constraint: the [id] of the stated constraint the finding is about, or "".`,
    'Reply exactly: {"findings":[{"strategy":"<key>","kind":"...","severity":"...","detail":"one sentence","constraint":""}]}',
  ].join('\n');
}

export function revisePrompt(interp: ObjectiveInterpretation, evidence: ObjectiveEvidence[], items: { strategy: ObjectiveStrategy; findings: CritiqueFinding[] }[]): string {
  return [
    ...briefLines(interp, evidence),
    '',
    'Each strategy below received critical findings. Revise each ONCE so it answers them, keeping its mechanism. If a finding cannot be answered, keep it visible in risks.',
    ...items.map((i) => `- ${i.strategy.key} | ${JSON.stringify(i.strategy)}\n  findings: ${i.findings.map((f) => `[${f.severity} ${f.kind}${f.constraint ? ` ${f.constraint}` : ''}] ${f.detail}`).join(' / ')}`),
    `Reply exactly: {"strategies":[{"key":"<the same key>", ...${STRATEGY_SHAPE.slice(1)}]}`,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// One reading
// ---------------------------------------------------------------------------

export interface ObjectivePlanOptions {
  now?: Date;
  /** The model lane; defaults to `laneObjectiveModel()`. Null when no lane is configured. */
  model?: ObjectiveModel | null;
  /** Off by default in tests that do not want §92's construction read. */
  construction?: boolean;
  /** The research entrance a NEEDS_EVIDENCE reading's unknowns are sent through; injected in tests. */
  sendNeeds?: typeof sendNeeds;
  /** Where the answers to those questions are read back; injected in tests. */
  claimsAnsweringScope?: typeof claimsAnsweringScope;
  /** The revision of the code reading the plan; defaults to the image's BRAIN_REVISION. */
  revision?: string | null;
  /** The whole reading's budget for model calls; defaults to OBJECTIVE_READING_BUDGET_MS. */
  budgetMs?: number;
}

// ---------------------------------------------------------------------------
// Research the unknowns (INT-PLANNING-SYSTEM: "research important unknowns")
// ---------------------------------------------------------------------------

/*
 * Independent evaluation, 2026-12-05 (GB1 0/7): every free-form reading was NEEDS_EVIDENCE with 100% of the leading
 * strategy's assumptions unsupported, and could never be anything else — the only evidence a reading was given was the
 * owner's own words and the goal's links, and the questions it asked ("Is it true that …?") went nowhere. The loop is
 * closed through the owners the cash planner's restructuring questions already use: a NEEDS_EVIDENCE reading sends the
 * leading strategy's unsupported assumptions to research (`sendNeeds`, keyed by the goal and the assumption — never its
 * figures — so a re-read asks nothing new), and the next reading is given the accepted, sourced answers as evidence it
 * can cite (`claimsAnsweringScope`). An answer that arrives changes the reading's key, so the plan is re-read then and
 * not only when the refresh window turns.
 */

/** The scope a free-form goal's research questions are opened under (`For causal graph <scope>, …`). */
export function objectiveScope(goalId: string): string {
  return `goal:${goalId}:objective`;
}

/** At most this many questions are sent per reading; the rest wait for the next. */
export const OBJECTIVE_ASKS_PER_READ = 3;
/** At most this many answers are given to a reading as evidence. */
const OBJECTIVE_ANSWERS_MAX = 20;

/** The research needs a reading's decision leaves: the leading strategy's unsupported assumptions, or — with none leading — the critical unsupported findings. Pure. */
export function objectiveNeeds(interp: ObjectiveInterpretation, judged: JudgedStrategy[], decision: Pick<ObjectiveDecision, 'verdict' | 'chosen'>): Need[] {
  if (decision.verdict !== 'NEEDS_EVIDENCE') return [];
  const lead = judged.find((j) => j.strategy.key === decision.chosen);
  const unknowns = lead
    ? lead.strategy.assumptions.filter((a) => a.basis === 'ASSUMPTION').map((a) => a.statement)
    : judged.flatMap((j) => j.findings.filter((f) => f.severity === 'CRITICAL' && f.kind === 'UNSUPPORTED_ASSUMPTION').map((f) => f.detail));
  const objective = interp.objective.slice(0, 300);
  const seen = new Set<string>();
  const out: Need[] = [];
  for (const raw of unknowns) {
    const statement = raw.replace(/\s+/g, ' ').replace(/[.?]+$/, '').trim();
    const key = statement.toLowerCase();
    if (!statement || seen.has(key)) continue;
    seen.add(key);
    out.push({
      subject: `whether ${statement}`.slice(0, 180),
      question:
        `A plan for the objective "${objective}" rests on this unverified assumption: "${statement}". ` +
        'Establish from published sources whether it is true: name the specific providers, buyers, listings, prices, terms or rules that confirm or refute it, with each source.',
      route: 'RESEARCH',
      permissions: [],
    });
    if (out.length >= OBJECTIVE_ASKS_PER_READ) break;
  }
  return out;
}

/** The accepted, sourced answers to this goal's questions, as evidence a reading can cite. */
async function objectiveAnswers(goal: Workstream, read: typeof claimsAnsweringScope): Promise<ObjectiveEvidence[]> {
  if (!goal.projectId) return [];
  try {
    const rows = await read(goal.projectId, objectiveScope(goal.id));
    return rows.slice(-OBJECTIVE_ANSWERS_MAX).map(({ claim, idea }) => ({
      ref: `claim:${claim.id}`,
      text: `answer to "${idea.title.replace(/^Causal unknown: /, '')}": ${claim.claim} (source: ${claim.sourceUrl})`,
    }));
  } catch {
    return [];
  }
}

interface Inputs {
  goal: Workstream;
  interp: ObjectiveInterpretation;
  evidence: ObjectiveEvidence[];
  digest: string;
  readingKey: string;
}

async function readInputs(
  goal: Workstream,
  now: Date,
  read: typeof claimsAnsweringScope = claimsAnsweringScope,
  revision: string | null = BRAIN_REVISION,
): Promise<Inputs> {
  const interp = interpretObjective(goal, now);
  const links = await listLinks(goal.id);
  const evidence: ObjectiveEvidence[] = [{ ref: `goal:${goal.id}:intent`, text: `the owner's stated intent: ${goal.intent}` }];
  if (goal.outcome) evidence.push({ ref: `goal:${goal.id}:outcome`, text: `the owner's stated outcome: ${goal.outcome}` });
  for (const l of links.slice(0, 20)) evidence.push({ ref: `link:${l.kind}:${l.ref}`, text: `${l.relation.toLowerCase()} ${l.kind.toLowerCase()}: ${l.label}` });
  const answers = await objectiveAnswers(goal, read);
  evidence.push(...answers);
  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        t: goal.title,
        i: goal.intent,
        o: goal.outcome,
        d: goal.dueAt,
        p: goal.projectId,
        l: links.map((l) => `${l.kind}:${l.ref}:${l.relation}`).sort(),
        // Only when answers exist, so a goal with none keeps the key it was read under.
        ...(answers.length ? { a: answers.map((a) => a.ref).sort() } : {}),
      }),
    )
    .digest('hex');
  const window = Math.floor(now.getTime() / OBJECTIVE_REFRESH_MS);
  // The code that read the plan is one of its inputs: a reading made by the previous release is not the plan the
  // current one would make (2026-12-05: the free-form goals still showed 09:33 readings, made before #1642 and #1653,
  // at 17:00). A process with no revision keeps the key it always had.
  const by = revision ? `:${revision.slice(0, 12)}` : '';
  return { goal, interp, evidence, digest, readingKey: `${digest.slice(0, 32)}:${window}${by}` };
}

/** §92's construction for a named industry: its decision and decisive research questions, as evidence and questions. */
async function constructionFor(goalId: string, interp: ObjectiveInterpretation, now: Date): Promise<{ evidence: ObjectiveEvidence[]; questions: string[]; note: string | null }> {
  if (!interp.industry) return { evidence: [], questions: [], note: null };
  try {
    const read = await goalConstruction(goalId, { now, overrides: { industry: interp.industry, ...(interp.geography ? { geography: interp.geography } : {}) } });
    if (!read) return { evidence: [], questions: [], note: 'construction: goal not found' };
    const c = read.construction;
    const evidence: ObjectiveEvidence[] = [
      { ref: `construction:${goalId}`, text: `§92 industry construction for "${interp.industry}": ${c.decision.verdict} — ${c.decision.headline}${c.decision.decisiveObstacle ? `; obstacle: ${c.decision.decisiveObstacle}` : ''}` },
    ];
    const questions = c.research.filter((q) => q.decisive).slice(0, 5).map((q) => q.question);
    return { evidence, questions, note: `construction ${c.decision.verdict}` };
  } catch (error) {
    return { evidence: [], questions: [], note: `construction failed: ${String((error as Error)?.message ?? error).slice(0, 160)}` };
  }
}

interface CallLog {
  strategist: number;
  critic: number;
  reviser: number;
  refused: number;
  duplicate: number;
  errors: string[];
  /** Calls asked again after an availability failure. */
  retries?: number;
  /** Each attempt, how long it took and how it ended: the record the call ceiling is set from. */
  attempts?: { role: ObjectiveRole; ms: number; outcome: 'ANSWERED' | 'REFUSED' | 'FAILED' }[];
}

/** A model call that could not be had: who failed, how many times it was asked, and the last reason. */
export interface ModelUnavailable {
  role: ObjectiveRole;
  attempts: number;
  reason: string;
}

/**
 * Ask one role, and ask once more when the answer could not be had: a timeout, an abort, a transport error, or an
 * answer `accept` refuses (empty or off-shape — the model did not answer the question). The retry gets what is left of
 * the reading's budget, and is not started with less than OBJECTIVE_RETRY_MIN_MS. An availability failure is never a
 * judgement about what was asked: the caller degrades the reading with it (production 2026-12-05, wst_c5fd: a
 * re-critique timeout rejected all five strategies and the reading said NEEDS_EVIDENCE).
 */
async function ask<T>(
  model: ObjectiveModel,
  log: CallLog,
  deadline: number,
  role: ObjectiveRole,
  system: string,
  prompt: string,
  accept: (answer: string) => T | null,
): Promise<{ ok: true; value: T } | { ok: false; unavailable: ModelUnavailable }> {
  let reason = 'the reading spent its budget before the call';
  let attempts = 0;
  for (let attempt = 0; attempt < OBJECTIVE_CALL_ATTEMPTS; attempt++) {
    const left = deadline - Date.now();
    if (left < (attempt === 0 ? 1 : OBJECTIVE_RETRY_MIN_MS)) break;
    if (attempt > 0) log.retries = (log.retries ?? 0) + 1;
    attempts += 1;
    if (role === 'STRATEGIST') log.strategist += 1;
    else if (role === 'CRITIC') log.critic += 1;
    else log.reviser += 1;
    const started = Date.now();
    const record = (outcome: 'ANSWERED' | 'REFUSED' | 'FAILED') => (log.attempts ??= []).push({ role, ms: Date.now() - started, outcome });
    let answer: string;
    try {
      answer = await model(role, system, prompt, { timeoutMs: Math.min(OBJECTIVE_CALL_TIMEOUT_MS, left) });
    } catch (error) {
      record('FAILED');
      reason = String((error as Error)?.message ?? error).slice(0, 160);
      log.errors.push(`${role}: ${reason}`);
      continue;
    }
    const value = accept(answer);
    if (value !== null) {
      record('ANSWERED');
      return { ok: true, value };
    }
    record('REFUSED');
    reason = 'answer refused (off-shape)';
    log.errors.push(`${role}: ${reason}`);
  }
  return { ok: false, unavailable: { role, attempts, reason } };
}

const unavailableText = (u: ModelUnavailable, stage: string): string =>
  `${u.role} unavailable on ${stage} after ${u.attempts} attempt${u.attempts === 1 ? '' : 's'} (${u.reason})`;

/** Critique strategies: the model's findings plus code's, or why the critic could not be had. */
async function critique(
  model: ObjectiveModel,
  log: CallLog,
  deadline: number,
  interp: ObjectiveInterpretation,
  evidence: ObjectiveEvidence[],
  strategies: ObjectiveStrategy[],
): Promise<{ ok: true; findings: Map<string, CritiqueFinding[]> } | { ok: false; unavailable: ModelUnavailable }> {
  const keys = new Set(strategies.map((s) => s.key));
  const ids = new Set(interp.constraints.map((c) => c.id));
  const answer = await ask(model, log, deadline, 'CRITIC', CRITIC, critiquePrompt(interp, evidence, strategies), (text) => parseCritique(text, keys, ids));
  if (!answer.ok) return answer;
  log.refused += answer.value.refused;
  const out = new Map<string, CritiqueFinding[]>();
  for (const s of strategies) out.set(s.key, [...codeFindings(s, interp), ...answer.value.findings.filter((f) => f.strategy === s.key)]);
  return { ok: true, findings: out };
}

const critical = (findings: CritiqueFinding[]) => findings.filter((f) => f.severity === 'CRITICAL');

export interface ObjectivePlanResult {
  reading: ObjectiveReadingRecord;
  created: boolean;
}

/**
 * Plan one goal with no cash target. Returns null for a goal that has a target
 * (that is `plan.ts`'s), no intent, or does not exist. Keyed: a second call on
 * the same inputs in the same refresh window returns the stored reading and
 * makes no model call.
 */
export async function planObjective(goalId: string, options: ObjectivePlanOptions = {}): Promise<ObjectivePlanResult | null> {
  const now = options.now ?? new Date();
  const goal = await getWorkstream(goalId);
  if (!goal || goal.target || !goal.intent.trim()) return null;
  const base = await readInputs(goal, now, options.claimsAnsweringScope, options.revision === undefined ? BRAIN_REVISION : options.revision);
  // A DEGRADED reading is a failure to read, not a plan: it is never held, and the key is read again as `<key>~<n>`.
  const stored = await objectiveReadingsForKey(goal.id, base.readingKey);
  if (stored.latest && stored.latest.verdict !== 'DEGRADED') return { reading: stored.latest, created: false };
  const inputs: Inputs = stored.count ? { ...base, readingKey: `${base.readingKey}~${stored.count}` } : base;
  const { interp, evidence: given } = inputs;
  const construction = options.construction === false ? { evidence: [], questions: [], note: null } : await constructionFor(goal.id, interp, now);
  const evidence = [...given, ...construction.evidence];
  const sources = new Set(evidence.map((e) => e.ref));
  const log: CallLog = { strategist: 0, critic: 0, reviser: 0, refused: 0, duplicate: 0, errors: [], retries: 0, attempts: [] };
  const model = options.model === undefined ? laneObjectiveModel() : options.model;
  const deadline = Date.now() + (options.budgetMs ?? OBJECTIVE_READING_BUDGET_MS);

  const degraded = (error: string, strategies: unknown[] = [], critiqueRounds: unknown[] = [], unavailable: ModelUnavailable | null = null) =>
    persist(inputs, now, {
      verdict: 'DEGRADED',
      chosen: null,
      strategies,
      critique: critiqueRounds,
      decision: { constructionNote: construction.note, ...(unavailable ? { unavailable } : {}), ...(stored.count ? { reReadOf: stored.latest?.id ?? null } : {}) },
      log,
      error,
    });

  if (!model) return degraded('no model lane configured');

  // 2. Generate: up to two calls, the second asked for mechanisms the first did not give.
  let strategies: ObjectiveStrategy[] = [];
  let generationUnavailable: ModelUnavailable | null = null;
  for (let round = 0; round < 2 && strategies.length < OBJECTIVE_MIN_STRATEGIES; round++) {
    const answer = await ask(model, log, deadline, 'STRATEGIST', STRATEGIST, generatePrompt(interp, evidence, strategies, OBJECTIVE_MIN_STRATEGIES - strategies.length), (text) => (text.trim() ? text : null));
    if (!answer.ok) {
      generationUnavailable = answer.unavailable;
      continue;
    }
    const parsed = parseStrategies(answer.value, sources, strategies);
    log.refused += parsed.refused;
    log.duplicate += parsed.duplicate;
    if (parsed.proposed === 0 && parsed.refused > 0) log.errors.push('STRATEGIST: answer refused (off-shape)');
    strategies = [...strategies, ...parsed.strategies].slice(0, MAX_STRATEGIES);
  }
  if (strategies.length < OBJECTIVE_MIN_STRATEGIES)
    return degraded(
      `${strategies.length} valid, distinct strateg${strategies.length === 1 ? 'y' : 'ies'} from the model; ${OBJECTIVE_MIN_STRATEGIES} are required before anything is judged${generationUnavailable ? `; ${unavailableText(generationUnavailable, 'generation')}` : ''}`,
      strategies,
      [],
      generationUnavailable,
    );

  // 3. Independent critique.
  const first = await critique(model, log, deadline, interp, evidence, strategies);
  if (!first.ok)
    return degraded(`${unavailableText(first.unavailable, 'the first critique')}: the critique was refused; no plan is judged without an independent critique`, strategies, [], first.unavailable);
  const rounds: { round: number; findings: CritiqueFinding[] }[] = [{ round: 1, findings: [...first.findings.values()].flat() }];

  // 4. Revise once what was critical, critique the revisions, reject what is still critical.
  const judged: JudgedStrategy[] = strategies.map((s) => ({ strategy: s, original: null, status: 'SURVIVED', findings: first.findings.get(s.key) ?? [], rejectedBecause: [] }));
  const toRevise = judged.filter((j) => critical(j.findings).length > 0);
  /*
   * A strategy the first critique found critical is rejected on those defects — by code or by the model — whenever no
   * critiqued revision answers them. When the reviser or the re-critique could not be had, that is the whole reason
   * given: the availability failure is the reading's (DEGRADED, named), never a strategy's.
   */
  const rejectOnFirst = (j: JudgedStrategy) => {
    j.status = 'REJECTED';
    j.rejectedBecause = critical(j.findings).map((f) => `[${f.kind}${f.constraint ? ` ${f.constraint}` : ''}] ${f.detail} (${f.by === 'CODE' ? 'code' : 'critic'}, first critique)`);
  };
  if (toRevise.length) {
    const answer = await ask(model, log, deadline, 'REVISER', STRATEGIST, revisePrompt(interp, evidence, toRevise.map((j) => ({ strategy: j.strategy, findings: critical(j.findings) }))), (text) => {
      const body = jsonBody(text);
      return Array.isArray(body?.['strategies']) ? (body!['strategies'] as unknown[]) : null;
    });
    if (!answer.ok) {
      for (const j of toRevise) rejectOnFirst(j);
      return degraded(`${unavailableText(answer.unavailable, 'the revision')}: no revision was made, so no plan is judged`, judged, rounds, answer.unavailable);
    }
    const list = answer.value;
    const revised: ObjectiveStrategy[] = [];
    for (const j of toRevise) {
      const raw = list.find((one) => str((one as Record<string, unknown> | null)?.['key'], 20) === j.strategy.key);
      const parsed = raw ? parseStrategy(raw, sources, j.strategy.key) : null;
      if (!parsed) {
        if (raw) log.refused += 1;
        j.status = 'REJECTED';
        j.rejectedBecause = [...critical(j.findings).map((f) => f.detail), 'no valid revision was given'];
        continue;
      }
      j.original = j.strategy;
      j.strategy = parsed;
      revised.push(parsed);
    }
    if (revised.length) {
      const second = await critique(model, log, deadline, interp, evidence, revised);
      if (!second.ok) {
        // The revisions were never judged: each strategy stands as it was critiqued, rejected on its own defects.
        const pending = toRevise.filter((one) => one.original);
        for (const j of pending) {
          j.uncritiquedRevision = j.strategy;
          j.strategy = j.original!;
          j.original = null;
          rejectOnFirst(j);
        }
        return degraded(
          `${unavailableText(second.unavailable, 'the re-critique')}: the revisions of ${pending.map((j) => j.strategy.key).join(', ')} were not critiqued, so no plan is judged`,
          judged,
          rounds,
          second.unavailable,
        );
      }
      rounds.push({ round: 2, findings: [...second.findings.values()].flat() });
      for (const j of toRevise.filter((one) => one.original)) {
        j.findings = second.findings.get(j.strategy.key) ?? [];
        const still = critical(j.findings);
        if (still.length) {
          j.status = 'REJECTED';
          j.rejectedBecause = still.map((f) => `[${f.kind}${f.constraint ? ` ${f.constraint}` : ''}] ${f.detail}`);
        }
      }
    }
  }

  // 5. Decide.
  const decision = decideObjective(interp, judged, construction.questions);

  // 6. Send what the decision does not know to research; its answers are the next reading's evidence.
  const research = { asked: 0, opened: 0, answers: evidence.filter((e) => e.ref.startsWith('claim:')).length, refused: [] as string[] };
  const needs = objectiveNeeds(interp, judged, decision);
  if (needs.length && goal.projectId) {
    try {
      const delivered = await (options.sendNeeds ?? sendNeeds)({ projectId: goal.projectId, actorRef: 'BRAIN', graphScope: objectiveScope(goal.id), needs });
      for (const d of delivered) {
        if (d.sent) {
          research.asked += 1;
          if (d.created) research.opened += 1;
        } else research.refused.push(`${d.subject}: ${d.reason}`.slice(0, 200));
      }
    } catch (error) {
      research.refused.push(`research entrance failed: ${String((error as Error)?.message ?? error).slice(0, 160)}`);
    }
  }
  return persist(inputs, now, {
    verdict: decision.verdict,
    chosen: decision.chosen,
    strategies: judged,
    critique: rounds,
    decision: { ...decision, constructionNote: construction.note, research },
    log,
    error: log.errors.length ? log.errors.join(' | ').slice(0, 600) : null,
  });
}

async function persist(
  inputs: Inputs,
  now: Date,
  out: { verdict: ObjectiveVerdict; chosen: string | null; strategies: unknown[]; critique: unknown[]; decision: Record<string, unknown>; log: CallLog; error: string | null },
): Promise<ObjectivePlanResult> {
  const { goal, interp } = inputs;
  const result = await insertObjectiveReading({
    goalId: goal.id,
    readingKey: inputs.readingKey,
    inputsDigest: inputs.digest,
    verdict: out.verdict,
    chosenStrategy: out.chosen,
    interpretation: interp as unknown as Record<string, unknown>,
    strategies: out.strategies,
    critique: out.critique,
    decision: out.decision,
    calls: out.log as unknown as Record<string, unknown>,
    error: out.error,
    createdAt: now.toISOString(),
  });
  if (!result.created) return result;
  const reading = result.reading;
  const failed = (out.decision as Partial<ObjectiveDecision>).failedConstraint ?? null;
  const summary = (
    out.verdict === 'DEGRADED'
      ? `Objective plan degraded: ${out.error ?? 'unknown'}`
      : `Objective plan: ${out.verdict}${out.chosen ? `, leading ${out.chosen}` : ''}${failed ? `; every strategy fails "${failed.statement}"` : ''}.`
  ).slice(0, 400);
  const detail = { readingId: reading.id, verdict: out.verdict, chosen: out.chosen, strategies: out.strategies.length, failedConstraint: failed, error: out.error };
  await recordWorkstreamEvent({ workstreamId: goal.id, kind: 'OBJECTIVE_PLAN_READ', summary, detail, actorRef: 'BRAIN' });
  // project_events needs a project; a Brain-wide goal's history is its workstream_events row above.
  if (goal.projectId) await recordEvent({ projectId: goal.projectId, entityType: 'workstream', entityId: goal.id, eventType: 'GOAL_OBJECTIVE_PLAN_READ', payload: detail });
  return result;
}

// ---------------------------------------------------------------------------
// The tick
// ---------------------------------------------------------------------------

let inFlight = false;

/**
 * Plan at most one live, unpaused, untargeted goal per call: the one whose
 * last reading is oldest (never read first) and whose inputs or refresh window
 * have moved since. Safe on restart: the reading is keyed, and a goal whose
 * key is already stored is skipped without a model call.
 */
export async function advanceObjectivePlans(now: Date = new Date(), options: Omit<ObjectivePlanOptions, 'now'> = {}): Promise<{ read: number; goalId: string | null; verdict: ObjectiveVerdict | null; skipped: string | null }> {
  const model = options.model === undefined ? laneObjectiveModel() : options.model;
  if (!model) return { read: 0, goalId: null, verdict: null, skipped: 'no model lane configured' };
  if (inFlight) return { read: 0, goalId: null, verdict: null, skipped: 'a reading is in flight' };
  inFlight = true;
  try {
    const rows = await getDb().all<{ id: string; last: string | null }>(
      `SELECT w.id AS id, (SELECT MAX(r.created_at) FROM goal_objective_readings r WHERE r.workstream_id = w.id) AS last
         FROM workstreams w
        WHERE w.target_metric IS NULL AND w.archived_at IS NULL AND w.cancelled_at IS NULL AND w.paused_at IS NULL
          AND TRIM(w.intent) <> ''`,
    );
    rows.sort((a, b) => (a.last ?? '').localeCompare(b.last ?? '') || a.id.localeCompare(b.id));
    for (const row of rows) {
      const goal = await getWorkstream(row.id);
      if (!goal || goal.target) continue;
      const inputs = await readInputs(goal, now, options.claimsAnsweringScope, options.revision === undefined ? BRAIN_REVISION : options.revision);
      // A plan on these inputs is held; a DEGRADED reading is due again on the next pass once its retry interval passed.
      const stored = await objectiveReadingsForKey(goal.id, inputs.readingKey);
      if (stored.latest && (stored.latest.verdict !== 'DEGRADED' || now.getTime() - Date.parse(stored.latest.createdAt) < OBJECTIVE_DEGRADED_RETRY_MS)) continue;
      const planned = await planObjective(goal.id, { ...options, model, now });
      if (!planned) continue;
      return { read: planned.created ? 1 : 0, goalId: goal.id, verdict: planned.reading.verdict, skipped: null };
    }
    return { read: 0, goalId: null, verdict: null, skipped: 'no goal due' };
  } finally {
    inFlight = false;
  }
}
