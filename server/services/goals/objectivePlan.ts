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
 *   4. Re-check the critic's findings against each strategy's own fields
 *      (`verifyModelFindings`), then repair: revise what has a confirmed
 *      critical finding and critique it again, round after round while rounds
 *      fix something (`repairLoop`); reject what is still critical, with the
 *      reasons. When every strategy fails on its own economics, ask once for a
 *      different money flow (`restructureRound`).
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
import { concreteReportedModel } from '../cheap/reportedModel.ts';
import { createHash } from 'node:crypto';
import { httpCompleter, laneConfig, servedRoute, type Completer, type CompletionMetadata, type LaneConfig } from '../cheap/lane.ts';
import { getDb } from '../../db/database.ts';
import { getWorkstream, listLinks, recordWorkstreamEvent } from '../../repos/register.ts';
import { recordEvent } from '../../repos/events.ts';
import { goalPlanningRuntime } from '../planning/planningMeter.ts';
import { insertObjectiveReading, latestObjectiveReading, latestObjectiveTurnReadings, objectiveReadingsForKey, type ObjectiveReadingRecord, type ObjectiveTurnReading, type ObjectiveVerdict } from '../../repos/objectiveReadings.ts';
import { interpretIntent, readGeography, readObjective } from '../industry/construction/intent.ts';
import { EXCLUSION_CLASSES, exclusionsIn, type ExclusionClass } from '../cash/exclusions.ts';
import { clauseBefore, NEGATORS } from '../russell/negation.ts';
import { goalConstruction } from '../industry/construction/service.ts';
import type { Workstream } from '../../domain/register.ts';
import { daysLeftOf } from '../../domain/executionWindow.ts';
import { needKeyOf, sendNeeds, type Need } from '../quant/needs.ts';
import { claimsAnsweringScope } from '../../repos/research.ts';
import { BRAIN_REVISION } from '../../env.ts';
import { currentVersion, headerOf } from '../../domain/instructionFidelity.ts';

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
  /** BUDGET and SPEND_BEFORE_PAYMENT in dollars, DEADLINE in days or slots, QUANTITY a count, RATE a percentage. */
  value: number | null;
  unit: string | null;
  /** A DEADLINE that excludes the stated completion instant. */
  exclusive?: true;
  /** Inclusive numbered slot bound when a fixed slot length also gives this deadline in days. */
  slotCount?: number;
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
 * clause. A comma inside a figure ("$1,500") does not split one. A run of stops is one boundary: the title and the
 * intent are joined with ". ", so a title that ends in its own full stop gave "No revenue target.. Produce …", the
 * first stop did not split, and the clause kept its "." — which no clause pattern anchored at its end then read
 * (production 2026-12-05 21:24, wst_df34: "No revenue target." became a STATED_RULE every strategy "failed").
 */
function clausesOf(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[.;,!?]+(?=\s|$)|\s[—–]\s/)) {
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
const ABSENT_MEASURE = /^\s*(?:there\s+is\s+)?no\s+(?:[a-z-]+\s+){0,2}(?:target|quota|goal|deadline|time\s+limit|minimum)s?[\s.;,!?]*$/i;
/** "win the first paying customer", "get a first paying client": the first sale is the stated result. */
const FIRST_SALE = /\b(?:win|get|land|sign|close|find|secure|acquire)\s+(?:the|a|our|my|its)\s+first\s+(?:paying\s+)?(customer|client|buyer|sale|order|contract|subscriber)s?\b/i;
/** Read the owner's explicit job and numbered cutoff from a bounded operational plan request. */
function statedOperationalResult(clauses: string[]): string | null {
  const request = /^(?:produce|prepare|create|design|develop|draft|write|make|build|provide)\s+(?:a|an|the|one)\s+(?:[a-z-]+\s+){0,2}plan\s+(?:for|to)\s+(.+?\s+(?:by|before)\s+(?:the\s+)?end\s+of\s+(?:slot|shift|stage|round|day|week|hour|minute)\s+[1-9]\d*)$/i;
  const operation = /^(?:.+?\s+to\s+)?(?:mov(?:e|ing)|relocat(?:e|ing)|transfer(?:ring)?|cop(?:y|ying)|migrat(?:e|ing)|install(?:ing)?|assembl(?:e|ing)|deliver(?:ing)?|packag(?:e|ing)|seal(?:ing)?|restor(?:e|ing)|reconcil(?:e|ing)|validat(?:e|ing)|calibrat(?:e|ing))\s+/i;
  for (const clause of clauses) {
    const result = request.exec(clause)?.[1];
    if (result && operation.test(result)) return result;
  }
  return null;
}

/** Convert a numbered operating cutoff only when the owner states an unambiguous fixed slot length. */
function statedSlotDeadline(result: string | null, clauses: string[]): ObjectiveConstraint | null {
  const end = /\b(by|before)\s+(?:the\s+)?end\s+of\s+slot\s+([1-9]\d*)$/i.exec(result ?? '');
  const slots = Number(end?.[2]);
  if (!Number.isSafeInteger(slots)) return null;
  const exclusive = end?.[1]?.toLowerCase() === 'before';
  const statement = `done ${exclusive ? 'before' : 'by'} the end of slot ${slots}`;
  const ordinal: ObjectiveConstraint = {
    id: 'deadline_ordinal_slots', kind: 'DEADLINE', statement, value: slots, unit: 'slots',
    ...(exclusive ? { exclusive: true } : {}),
  };
  const lengths = new Set<number>();
  for (const clause of clauses) {
    const length = /^each slot (?:is|lasts) (\d+(?:\.\d+)?|[a-z]+) (hour|minute)s?(?:\s+and\s+((?:neither|either|both|each|the|no|all)\b.+))?$/i.exec(clause);
    if (!length) continue;
    if (/\b(?:slots?|hours?|minutes?)\b/i.test(length[3] ?? '')) return ordinal;
    const amount = count(length[1]!);
    if (amount === null || amount <= 0) return ordinal;
    lengths.add(amount / (length[2]!.toLowerCase() === 'hour' ? 24 : 1440));
  }
  if (lengths.size !== 1) return ordinal;
  const value = slots * [...lengths][0]!;
  return Number.isFinite(value) && value > 0
    ? { id: 'deadline_slots', kind: 'DEADLINE', statement: `${statement} (${value} days of stated slots)`, value, unit: 'days',
        ...(exclusive ? { exclusive: true } : { slotCount: slots }) }
    : ordinal;
}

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
  const operationalResult = statedOperationalResult(clauses);
  /** Clauses a constraint below already states, so the verbatim pass does not repeat them. */
  const covered = new Set<string>();
  const clauseWith = (re: RegExp): string | null => clauses.find((c) => re.test(c)) ?? null;
  const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
  // "≤$200 before the first customer pays" is a limit until the first payment, not on the whole plan.
  const beforePayment = reading.beforeProof;
  const explicitCommercial = reading.kind === 'CASH' || beforePayment !== null || SELLS.test(text) || GRANT_FUNDING.test(text);
  // In a self-contained schedule repair, incidental resource prose is not an industry signal.
  const suppliedSchedule = operationalResult !== null && suppliedOrdinalRedo(goal.intent, forbidsExternalResearch(goal.intent));
  const industry = suppliedSchedule && !explicitCommercial ? null : objectiveIndustry(text);
  // An industry can describe an existing operation whose bills the owner wants to reduce.
  const reducingOperatingCosts = industry !== null && clauses.some((clause) => {
    const at = clause.search(OPERATING_COST_REDUCTION);
    return at >= 0 && !negated(clause, at);
  });
  const commercial = explicitCommercial ||
    (industry !== null && !reducingOperatingCosts);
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
  } else if (!commercial) {
    const slotDeadline = statedSlotDeadline(operationalResult, clauses);
    if (slotDeadline) constraints.push(slotDeadline);
  }
  const quantity = /\b(?:open|opening|launch|build|hire|sign|win|reach|ship|close|serve|add|recruit|onboard)\s+(\d[\d,]*|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty)\s+(?:new\s+)?([a-z][a-z-]+)/i.exec(text);
  if (quantity) {
    const n = count(quantity[1]!);
    if (n !== null) constraints.push({ id: 'quantity', kind: 'QUANTITY', statement: quantity[0], value: n, unit: quantity[2]!.toLowerCase() });
  }
  let rate: RegExpMatchArray | undefined;
  const guardedRates = new Map<string, { statement: string; value: number }>();
  for (const bound of text.matchAll(/\b(below|under|above|over|at least|at most|less than|more than)\s+(\d+(?:\.\d+)?)\s?%/gi)) {
    // "Without letting uptime fall below 99.9%" preserves an inclusive floor
    // during other work. The same bare comparator can also be the desired result.
    const before = clauseBefore(text, bound.index);
    const metric = /\bwithout\s+(?:letting|allowing)\s+([a-z][a-z-]*(?:\s+[a-z][a-z-]*){0,4}?)\s+(?:to\s+)?(?:fall|drop|rise|go)\s+$/i.exec(before)?.[1];
    const direction = bound[1]!.toLowerCase();
    if (!metric || !/^(?:below|under|above|over)$/.test(direction)) {
      rate ??= bound;
      continue;
    }
    const limit = direction === 'below' || direction === 'under' ? 'at least' : 'at most';
    const statement = `${metric} ${limit} ${bound[2]}%`;
    guardedRates.set(statement.toLowerCase(), { statement, value: Number(bound[2]) });
  }
  if (rate) constraints.push({ id: 'rate', kind: 'RATE', statement: rate[0], value: Number(rate[2]), unit: '%' });
  for (const [index, bound] of [...guardedRates.values()].entries()) {
    constraints.push({ id: `rate_guardrail_${index + 1}`, kind: 'RATE', ...bound, unit: '%' });
  }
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
            : operationalResult
              ? { statement: operationalResult, from: 'STATED' as const }
              : null;
  const questions = successMeasure ? [] : ['What observable result would show this objective is achieved, and by when? (No success measure is stated; an unknown never makes a plan ready.)'];
  const resources = [...intent.assets, ...(capital && !conditionalOnly ? [`capital ${usd(capital.high)}`] : [])];
  return {
    objective: text,
    constraints,
    successMeasure,
    resources,
    industry,
    geography: intent.geography ?? readGeography(text),
    questions,
    target:
      reading.kind === 'CASH' && reading.amount !== null && reading.amount > 0 && (reading.currency === null || reading.currency === 'USD')
        ? { amountUsd: reading.amount, metric: reading.metric ?? 'SETTLED_CASH', net: reading.metric !== 'COLLECTED_CASH' }
        : null,
    commercial,
  };
}

/** Words that put a sale in the objective: someone is to pay for something. */
const SELLS = /\b(?:sell\w*|resell\w*|resale|broker\w*|flip\w*|customers?|clients?|buyers?|revenue|profit\w*|earn\w*|income|paid|commission\w*)\b/i;
const OPERATING_COST_REDUCTION = /\b(?:cut|reduce|lower|trim|decrease)\s+(?:(?:the|our|its|my|their)\s+)?(?:(?:monthly|annual|recurring)\s+)?(?:cloud|hosting|infrastructure|operating)\s+(?:bills?|costs?|spend(?:ing)?|expenses?)\b/i;
// A bare "grant" can be a permission verb, as in "cannot grant a vendor access".
const GRANT_FUNDING = /\b(?:grants?[- ](?:funding|funded|applications?|awards?)|(?:apply for|secure|obtain|receive|win|get|find)\s+(?:(?:a|an|the|some)\s+)?(?:[a-z-]+\s+){0,2}grants?)\b/i;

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
  startSlot?: number;
  endSlot?: number;
}

export interface StrategyAssumption {
  statement: string;
  basis: 'EVIDENCE' | 'GIVEN' | 'ASSUMPTION';
  /** A ref Brain supplied for evidence or an exact premise of a closed case. */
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
  timeDays: { low: number; high: number } | null;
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
  /**
   * A model finding code re-checked against the strategy's own fields (`verifyModelFindings`) and changed: its severity
   * lowered (an unknown with a cheap kill test is a test to run, not a broken chain), or its constraint tag removed
   * (its content does not breach that constraint). What it was and why are kept.
   */
  verified?: { was: { severity: Severity; constraint: string | null }; reason: string };
  /** The strategy's kill test that decides this unknown: the plan runs it before anything else is spent. */
  test?: string;
}

/** A model finding code refuted from the strategy's own fields: dropped from the judgement, kept in the record with why. */
export interface RefutedFinding {
  finding: CritiqueFinding;
  reason: string;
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

type StrategySources = ReadonlySet<string> | ReadonlyMap<string, ObjectiveEvidence>;

/** One strategy, or null when it is off-shape. `sources` are the refs a grounding label may cite. */
export function parseStrategy(raw: unknown, sources: StrategySources, key: string, allowOrdinal = false): ObjectiveStrategy | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return null;
  const name = str(r['name'], 120);
  const mechanism = str(r['mechanism'], 300);
  const timeDays = range(r['timeDays']);
  const ordinal = allowOrdinal && r['timeDays'] === null;
  const costUsd = range(r['costUsd']);
  const killCriteria = strList(r['killCriteria']);
  if (!name || !mechanism || (!timeDays && !ordinal) || !costUsd || killCriteria.length === 0 || !Array.isArray(r['steps']) || !Array.isArray(r['assumptions'])) return null;
  const steps: StrategyStep[] = [];
  for (const s of (r['steps'] as unknown[]).slice(0, MAX_STEPS)) {
    const x = s as Record<string, unknown> | null;
    const id = str(x?.['id'], 20);
    const action = str(x?.['action'], 300);
    if (!id || !action || steps.some((one) => one.id === id)) return null;
    const dependsOn = strList(x?.['dependsOn'], 12);
    const startSlot = x?.['startSlot'];
    const endSlot = x?.['endSlot'];
    const days = x?.['days'];
    if (ordinal) {
      if (days != null || typeof startSlot !== 'number' || typeof endSlot !== 'number' ||
          !Number.isSafeInteger(startSlot) || !Number.isSafeInteger(endSlot) || startSlot < 1 || endSlot < startSlot) return null;
      steps.push({ id, action, dependsOn, days: null, startSlot, endSlot });
    } else {
      if (allowOrdinal && (startSlot !== undefined || endSlot !== undefined)) return null;
      const calendarDays = days == null ? NaN : Number(days);
      steps.push({ id, action, dependsOn, days: Number.isFinite(calendarDays) && calendarDays >= 0 ? calendarDays : null });
    }
  }
  const assumptions: StrategyAssumption[] = [];
  for (const a of (r['assumptions'] as unknown[]).slice(0, 12)) {
    const x = a as Record<string, unknown> | null;
    const claimedStatement = x?.['statement'];
    const statement = str(claimedStatement, 300);
    if (!statement) continue;
    const source = str(x?.['source'], 200);
    // The owner's own words state what is wanted, not that a strategy works: citing them is not evidence (review F8).
    const record = 'get' in sources ? sources.get(source) : undefined;
    const given = x?.['basis'] === 'GIVEN' && record?.given === true && typeof claimedStatement === 'string' && claimedStatement.trim() === record.text;
    const cited = x?.['basis'] === 'EVIDENCE' && sources.has(source) && !/^goal:[^:]+:(?:intent|outcome|premise:\d+)$/.test(source);
    assumptions.push({ statement, basis: given ? 'GIVEN' : cited ? 'EVIDENCE' : 'ASSUMPTION', source: given || cited ? source : null });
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
export function parseStrategies(text: string, sources: StrategySources, held: ObjectiveStrategy[], allowOrdinal = false): { strategies: ObjectiveStrategy[]; proposed: number; refused: number; duplicate: number } {
  const body = jsonBody(text);
  const list = body?.['strategies'];
  if (!Array.isArray(list)) return { strategies: [], proposed: 0, refused: 1, duplicate: 0 };
  return parseStrategyList(list, sources, held, allowOrdinal);
}

function parseStrategyList(list: unknown[], sources: StrategySources, held: ObjectiveStrategy[], allowOrdinal: boolean) {
  const out: ObjectiveStrategy[] = [];
  let refused = 0;
  let duplicate = 0;
  for (const raw of list.slice(0, MAX_STRATEGIES * 2)) {
    const parsed = parseStrategy(raw, sources, `S${held.length + out.length + 1}`, allowOrdinal);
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

type CritiqueRefusal = 'EMPTY_ANSWER' | 'INVALID_JSON_OBJECT' | 'NO_FINDINGS_ARRAY';
type FormatRefusal = CritiqueRefusal | 'NO_STRATEGIES_ARRAY';
type AnswerRefusal = FormatRefusal | 'NO_ACTIONABLE_REVISIONS';
const FORMAT_REFUSAL_DETAIL: Record<FormatRefusal, string> = {
  EMPTY_ANSWER: 'did not contain any message content',
  INVALID_JSON_OBJECT: 'did not contain a valid JSON object',
  NO_FINDINGS_ARRAY: 'did not contain a top-level findings array',
  NO_STRATEGIES_ARRAY: 'did not contain a top-level strategies array',
};

function criticFormatRetry(refusal: CritiqueRefusal): string {
  return `The previous critique ${FORMAT_REFUSAL_DETAIL[refusal]}. Return one JSON object matching the response format above. Include the findings array and every required deliverable review.`;
}

/** The critic's findings, or null when the answer is off-shape. A finding about an unknown strategy is refused. */
export function parseCritique(
  text: string,
  keys: ReadonlySet<string>,
  constraints: ReadonlySet<string>,
  onRefused?: (category: CritiqueRefusal) => void,
): { findings: CritiqueFinding[]; refused: number } | null {
  const body = jsonBody(text);
  const list = body?.['findings'];
  if (!Array.isArray(list)) {
    const empty = typeof text === 'string' && !text.trim();
    onRefused?.(body ? 'NO_FINDINGS_ARRAY' : empty ? 'EMPTY_ANSWER' : 'INVALID_JSON_OBJECT');
    return null;
  }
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

/** The sentence of `text` that holds `index`. */
function sentenceAt(text: string, index: number): string {
  const start = Math.max(text.lastIndexOf('. ', index), text.lastIndexOf('; ', index)) + 1;
  const ends = [text.indexOf('. ', index), text.indexOf('; ', index)].filter((i) => i >= 0);
  return text.slice(start, ends.length ? Math.min(...ends) : text.length);
}

/*
 * What the owner excluded is a way of working, not a name. "No Upwork or Fiverr bidding" excludes winning work by
 * bidding on those marketplaces; a strategy that says in the same sentence that it does not bid there, or that only
 * buys a freelancer's service from one, is outside it (independent evaluation 2026-12-05, wst_c5fd: S5 was refused
 * for "relying on Fiverr" in "lists it on a marketplace like Fiverr Business (not via bidding)").
 */
const NOT_BIDDING = /\b(?:not|never|no|without)\s+(?:\w+\s+){0,2}bid(?:s|ding)?\b/i;
const BUYS_FROM_FREELANCER = /\b(?:hire|hires|hiring|buy|buys|bought|purchas\w*|source|sources|sourcing|outsourc\w*|commission\w*|order)\b[^.;]{0,60}\b(?:freelancers?|writers?|designers?|services?|gigs?)\b[^.;]{0,30}\b(?:on|from|via|through)\b/i;
function outsideExclusion(key: ExclusionClass, sentence: string): boolean {
  if (key !== 'FREELANCE_BIDDING') return false;
  return NOT_BIDDING.test(sentence) || (BUYS_FROM_FREELANCER.test(sentence) && !/\bbid(?:s|ding)?\b|\bproposals?\b|\bapply\b/i.test(sentence.replace(NOT_BIDDING, ' ')));
}

function missesDeadline(finish: number, cutoff: number, exclusive?: true): boolean {
  return exclusive ? finish >= cutoff : finish > cutoff;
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
    if (c.kind === 'DEADLINE' && c.value !== null) {
      const slotCount = deadlineSlotCount(c);
      if (s.timeDays === null && slotCount !== null) {
        const finish = Math.max(...s.steps.map((step) => step.endSlot!));
        if (missesDeadline(finish, slotCount, c.exclusive))
          out.push({ strategy: s.key, kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', detail: `it finishes in slot ${finish}, ${c.exclusive ? 'not before' : 'after'} the stated cutoff (${c.statement})`, constraint: c.id, by: 'CODE' });
      } else if (c.unit === 'slots') {
        out.push({ strategy: s.key, kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', detail: 'it does not provide a schedule in the stated ordinal slots', constraint: null, unknown: true, by: 'CODE' });
      } else if (s.timeDays && missesDeadline(s.timeDays.low, c.value, c.exclusive)) {
        out.push({ strategy: s.key, kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', detail: `its fastest time, ${s.timeDays.low} days, ${c.exclusive ? 'is at or past' : 'exceeds'} the stated deadline (${c.statement})`, constraint: c.id, by: 'CODE' });
      }
    }
    if (c.kind === 'EXCLUSION' && c.excludes) {
      // A mention the strategy itself negates ("never bid on Upwork") is honouring the exclusion, not breaking it.
      const text = [s.name, s.mechanism, s.summary, ...s.steps.map((one) => one.action), ...s.resources].join('. ');
      const hit = [...text.matchAll(new RegExp(EXCLUSION_CLASSES[c.excludes].matches.source, 'gi'))].find((m) => !negated(text, m.index ?? 0) && !outsideExclusion(c.excludes!, sentenceAt(text, m.index ?? 0)));
      if (hit) out.push({ strategy: s.key, kind: 'CONSTRAINT_CONFLICT', severity: 'CRITICAL', detail: `it relies on "${hit[0]}", which the owner excluded (${c.statement})`, constraint: c.id, by: 'CODE' });
    }
  }
  if (s.timeDays === null) {
    if (!ordinalSchedule(interp)) {
      out.push({ strategy: s.key, kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', detail: 'ordinal placement does not establish a calendar schedule', constraint: null, unknown: true, by: 'CODE' });
    } else {
      const placements = new Map(s.steps.map((step) => [step.id, step]));
      for (const step of s.steps) {
        for (const dep of step.dependsOn) {
          const prior = placements.get(dep);
          if (prior && prior.endSlot! >= step.startSlot!)
            out.push({ strategy: s.key, kind: 'MISSING_DEPENDENCY', severity: 'CRITICAL', detail: `step ${step.id} starts in slot ${step.startSlot} before dependency ${dep} has finished its slot ${prior.endSlot}`, constraint: null, by: 'CODE' });
        }
      }
    }
  }
  const ids = new Set(s.steps.map((one) => one.id));
  for (const step of s.steps)
    for (const dep of step.dependsOn)
      if (!ids.has(dep)) out.push({ strategy: s.key, kind: 'MISSING_DEPENDENCY', severity: 'CRITICAL', detail: `step ${step.id} depends on "${dep}", which no step provides`, constraint: null, by: 'CODE' });
  // A cycle: no order exists in which the steps can be done.
  const finishDays = new Map<string, number>();
  let moved = true;
  while (moved) {
    moved = false;
    for (const step of s.steps)
      if (!finishDays.has(step.id) && step.dependsOn.every((d) => finishDays.has(d) || !ids.has(d))) {
        const earliestStart = Math.max(0, ...step.dependsOn.map((d) => finishDays.get(d) ?? 0));
        // Only declared dependencies require serial time. Unknown durations
        // contribute no known time to this lower bound.
        finishDays.set(step.id, earliestStart + (step.days ?? 0));
        moved = true;
      }
  }
  if (finishDays.size < s.steps.length) {
    out.push({ strategy: s.key, kind: 'MISSING_DEPENDENCY', severity: 'CRITICAL', detail: 'its steps depend on each other in a cycle, so no order can do them', constraint: null, by: 'CODE' });
  } else if (!interp.commercial && s.timeDays) {
    const reported = s.timeDays.low;
    const duration = Math.max(0, ...finishDays.values());
    const deadline = interp.constraints.find((c) => {
      if (c.kind !== 'DEADLINE' || c.unit !== 'days' || c.value === null || missesDeadline(reported, c.value, c.exclusive)) return false;
      if (!c.exclusive) return duration - c.value > 1 / 86_400_000;
      // Repeated fractional-day additions can round a chain at the cutoff a few bits below it.
      const roundoff = Number.EPSILON * c.value * (s.steps.length - 1);
      return duration >= c.value - roundoff;
    });
    if (deadline) {
      out.push({ strategy: s.key, kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', detail: `its required dependency chain takes at least ${duration} days, ${deadline.exclusive ? 'not verifiably before' : 'beyond'} the stated deadline (${deadline.statement})`, constraint: deadline.id, by: 'CODE' });
    }
  }
  // A commercial strategy with no buyer, price, volume, settlement or performer is model text, not a plan: one MAJOR finding per missing link.
  if (interp.commercial)
    for (const link of missingLinks(s))
      out.push({ strategy: s.key, kind: 'MISSING_COMMERCIAL_LINK', severity: 'MAJOR', detail: `its commercial chain names no ${link}: ${LINK_QUESTION[link]} is unanswered`, constraint: null, by: 'CODE' });
  // A sale that costs at least what it pays loses money on every deal: the plan fails as written. A cost range that
  // only overlaps the price may lose money, which a plan must answer. Unstated figures are the missing link above.
  // The cost of one sale is read from both its direct cost and its per-sale cost lines (`perSaleCost`), never from a
  // total over the volume mislabelled as one sale.
  const price = s.economics?.priceUsd ?? null;
  const cost = perSaleCost(s.economics);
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

/** A per-sale cost line that is a payment, platform or referral fee — never a person's pay for the work. */
const FEE_ITEM = /\b(?:fees?|commission|processing|stripe|paypal|square|gumroad|gateway|transaction|platform|marketplace|escrow|referral|affiliate|card)\b/i;
const LABOUR_ITEM = /\b(?:writers?|freelanc\w*|contractors?|subcontract\w*|designers?|labou?r|crews?|technicians?|refurbish\w*|winners?|prizes?|wages?|staff|editors?|developers?|consultants?)\b/i;

/**
 * How a strategy's direct cost and its per-sale cost lines were read into the cost of one sale:
 *  - AGREE: they state the same figure;
 *  - LINES / DIRECT: only one of them is stated;
 *  - PLUS_FEES: the lines are the direct cost plus payment and platform fees (direct $150, lines writer $150 + Stripe $8);
 *  - ADDITIVE: the lines are fewer than the direct cost, so they are either inside it or on top of it — read as the
 *    range from one to the other (direct $150, lines Upwork fee $30 + Stripe $8: $150–$188);
 *  - TOTAL: the direct cost is above the price yet within price × volume — a total over the volume put in the per-sale
 *    field (production 2026-12-05, wst_c5fd S1: direct $1,200–$1,800 at a $120–$150 price for 10–12 sales, read as a
 *    per-sale cost and multiplied by the volume again: "stated costs at least $14,550"; wst_b3f2 S5: "-$30,050"). With
 *    per-sale lines the lines are the cost of one sale; without them, the cost of one sale is the range from the total
 *    spread over the volume to the figure itself — UNKNOWN which;
 *  - CONTRADICTED: the lines name a cost of the work itself that the direct cost does not (direct $100, writer $400).
 */
export type PerSaleReading = 'AGREE' | 'LINES' | 'DIRECT' | 'PLUS_FEES' | 'ADDITIVE' | 'TOTAL' | 'CONTRADICTED';

export function perSaleCost(e: StrategyEconomics | undefined | null): { low: number; high: number; reading: PerSaleReading; lines: { low: number; high: number } | null } | null {
  const lines = (e?.costLines ?? []).filter((l) => l.perSale);
  const sum = lines.length ? { low: lines.reduce((a, l) => a + l.usd.low, 0), high: lines.reduce((a, l) => a + l.usd.high, 0) } : null;
  const direct = e?.directCostUsd ?? null;
  if (!direct) return sum ? { ...sum, reading: 'LINES', lines: sum } : null;
  const price = e?.priceUsd && e.priceUsd.high > 0 ? e.priceUsd : null;
  const volume = e?.volume && e.volume.high > 1 ? e.volume : null;
  const tol = Math.max(1, (price ? price.high * (volume?.high ?? 1) : direct.high) * 0.01);
  if (price && volume && direct.low > price.high + tol && direct.high <= price.high * volume.high + tol)
    return sum
      ? { ...sum, reading: 'TOTAL', lines: sum }
      : { low: direct.low / volume.high, high: direct.high, reading: 'TOTAL', lines: null };
  if (!sum) return { ...direct, reading: 'DIRECT', lines: null };
  if (Math.abs(sum.low - direct.low) <= tol && Math.abs(sum.high - direct.high) <= tol) return { ...direct, reading: 'AGREE', lines: sum };
  if (sum.low <= direct.low && sum.high <= direct.high) return { low: direct.low, high: direct.high + sum.high, reading: 'ADDITIVE', lines: sum };
  const work = lines.filter((l) => LABOUR_ITEM.test(l.item) || !FEE_ITEM.test(l.item));
  const workSum = { low: work.reduce((a, l) => a + l.usd.low, 0), high: work.reduce((a, l) => a + l.usd.high, 0) };
  if (sum.low >= direct.low && sum.high >= direct.high && Math.abs(workSum.low - direct.low) <= tol && Math.abs(workSum.high - direct.high) <= tol)
    return { ...sum, reading: 'PLUS_FEES', lines: sum };
  return { low: Math.min(direct.low, sum.low), high: Math.max(direct.high, sum.high), reading: 'CONTRADICTED', lines: sum };
}

/*
 * Who did the work decides whether a duty exists, not a keyword (independent evaluation 2026-12-05, wst_c5fd, wst_ac38):
 * RESALE_RIGHTS was put on the owner's own t-shirt design, and EMPLOYMENT on buying one proposal from an independent
 * freelancer at a fixed fee, CRITICAL in four strategies. Reselling is another creator's right only when the strategy
 * takes the content from someone; buying a deliverable at a stated price is a purchase, while hiring people to work —
 * staff, crews, payroll, or freelancers engaged with no price per deliverable — is employment's question.
 */
const TAKES_CONTENT = /\b(?:purchas\w*|buy|buys|bought|licen[cs]\w*|acquir\w*|wholesale|bundles?\s+from|reseller\s+(?:agreement|rights)|from\s+(?:a|an|the|independent|other)?\s*(?:creators?|authors?|publishers?|artists?|illustrators?|photographers?|studios?|vendors?|sellers?|designers?|developers?))\b/i;
const EMPLOYS = /\b(?:employ(?:s|ed|ee|ees|ing|ment)?|staff(?:ing)?|crews?|payroll|recruit\w*|wages?|full[- ]time|part[- ]time)\b/i;
const FREELANCE_PARTY = /\b(?:freelanc\w*|contractors?|subcontract\w*|writers?|designers?|winners?)\b/i;
const PRICED_DELIVERABLE = /\$\s?\d|\bfixed\s+(?:fee|price|rate)\b|\bper\s+(?:proposal|job|project|deliverable|order|piece|article|application|task|gig|sale)\b|\bprize\b/i;
function buysDeliverables(s: ObjectiveStrategy): boolean {
  const steps = s.steps.map((one) => one.action);
  const labourLines = (s.economics?.costLines ?? []).filter((l) => l.perSale && LABOUR_ITEM.test(l.item));
  const engaged = steps.filter((a) => FREELANCE_PARTY.test(a));
  if (!engaged.length && !labourLines.length) return false;
  return labourLines.length > 0 || engaged.every((a) => PRICED_DELIVERABLE.test(a));
}

/** The regulated activities an offer can be in, what triggers each, and the words that show the plan handles it. */
export const OBLIGATION_CLASSES: readonly { id: string; duty: string; triggers: RegExp; handled: RegExp; appliesTo?: (s: ObjectiveStrategy, offer: string) => boolean }[] = [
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
    appliesTo: (s) => TAKES_CONTENT.test([s.name, s.mechanism, s.summary, ...s.steps.map((one) => one.action), ...s.resources].join('. ')),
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
    appliesTo: (s, offer) => EMPLOYS.test(offer) || !buysDeliverables(s),
  },
];

const ACQUIRES = /\b(?:outreach|reach\s+out|contact\w*|pitch\w*|cold[- ]?(?:email|call)\w*|(?:e-?mail\w*|call(?:s|ing)?|phone|messag\w*|dm|visit\w*)\s+[^.;]{0,80}?\b(?:buyers?|clients?|customers?|prospects?|managers?|owners?|directors?|executives?|founders?|startups?|companies|firms|businesses|nonprofits?|consultants?|labs?|restaurants?|stores?|shops?|schools?|agencies|practices|landlords?|operators?)|send\w*\s+(?:\w+\s+){0,2}(?:offer|proposal|quote|pitch)|advertis\w*|ads?|promot\w*|market(?:s|ing)?\b|list(?:s|ing|ed)?\s+(?:\w+\s+){0,3}(?:on|for\s+(?:sale|resale))|listings?|referr\w*|refer\b|prospect\w*|campaign\w*|linkedin|seo|introduc\w*|network\w*|approach\w*|demo\w*|webinar\w*|sell\w*\s+to|publish\w*|offer\w*\s+to|quote\w*\s+to|bid\w*\s+on\s+(?:rfps?|tenders?|contracts?)|submit\w*\s+(?:\w+\s+){0,2}(?:proposals?|bids?|quotes?|offers?|applications?|pitch\w*)|apply\w*\s+(?:to|for)\s+(?:\w+\s+){0,2}(?:jobs?|projects?|gigs?|rfps?|tenders?|contracts?)|respond\w*\s+to\s+(?:\w+\s+){0,2}(?:jobs?|rfps?|tenders?|posts?|inquiries))\b/i;
const COLLECTS =
  /\b(?:collect\w*|invoic\w*|bill(?:s|ed|ing)?\b|charg(?:e|es|ed|ing)\b|receiv\w*\s+(?:\w+\s+){0,2}(?:payments?|funds|deposits?|wires?|transfers?|payouts?|money|cash)|tak\w*\s+(?:\w+\s+){0,2}(?:orders?|payments?|deposits?)|clos\w*\s+(?:\w+\s+){0,2}(?:sales?|deals?|orders?)|checkout|paid|pays|payouts?|settle\w*|escrow\s+release|accept\w*\s+(?:\w+\s+){0,2}payments?)\b/i;
const FULFILS = /\b(?:deliver\w*|fulfil\w*|ship\w*|produc\w*|perform\w*|install\w*|write|writes|draft\w*|build\w*|print\w*|distribut\w*|hand\s+over|provid\w*\s+the\s+service)\b/i;

const dollars = (n: number) => `${n < 0 ? '-' : ''}$${Math.round(Math.abs(n)).toLocaleString('en-US')}`;
const span = (r: { low: number; high: number }) => (r.low === r.high ? dollars(r.low) : `${dollars(r.low)}–${dollars(r.high)}`);

/**
 * Code's structural checks of one strategy (L6). Run only on a commercial objective; a strategy that counts no revenue
 * line (no price and volume) gets one UNKNOWN finding saying what could not be checked.
 *
 *  - ARITHMETIC: one sale's cost is read by `perSaleCost` (a total over the volume is never multiplied by it again;
 *    fees beside a delivery cost are fees; only lines that name a cost of the work the direct cost does not are a
 *    CRITICAL contradiction). Revenue is price × volume. A stated payout must equal revenue less direct cost × volume less every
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
  const tol = Math.max(1, gross.high * 0.01);
  const unit = perSaleCost(e);
  const direct = unit ? { low: unit.low, high: unit.high } : null;
  if (unit?.reading === 'CONTRADICTED' && e?.directCostUsd && unit.lines)
    add('ARITHMETIC', 'INCONSISTENT_CALCULATION', 'CRITICAL', `its per-sale cost lines sum to ${span(unit.lines)} but its direct cost per sale is ${span(e.directCostUsd)}: the figures contradict each other`);
  else if (unit?.reading === 'TOTAL' && e?.directCostUsd)
    add(
      'ARITHMETIC',
      'INCONSISTENT_CALCULATION',
      'MAJOR',
      unit.lines
        ? `its direct cost (${span(e.directCostUsd)}) is above its price (${span(price)}) but within price × volume, so it is a total over the volume, not one sale's cost: one sale is read from its per-sale cost lines, ${span(unit.lines)}`
        : `its direct cost (${span(e.directCostUsd)}) is above its price (${span(price)}) but within price × volume: whether it is one sale's cost or a total over the volume is UNKNOWN, so one sale costs ${span(unit)}`,
      !unit.lines,
    );
  else if (unit?.reading === 'ADDITIVE' && e?.directCostUsd && unit.lines)
    add('ARITHMETIC', 'INCONSISTENT_CALCULATION', 'MINOR', `its per-sale cost lines (${span(unit.lines)}) are below its direct cost (${span(e.directCostUsd)}): read as inside it or on top of it, one sale costs ${span(unit)}`);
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
    if (o.triggers.test(offer) && (!o.appliesTo || o.appliesTo(s, offer)) && !o.handled.test(handling))
      add('OBLIGATION', 'UNHANDLED_OBLIGATION', 'CRITICAL', `its offer creates a duty of ${o.duty} (${o.id}), and no step, resource or stated obligation handles it`);
  return out;
}

/** The structural findings that leave a strategy's figures UNKNOWN; a plan measured in money is not ready on one. */
export const structuralUnknowns = (findings: CritiqueFinding[]): CritiqueFinding[] => findings.filter((f) => f.by === 'CODE' && f.unknown === true);

// ---------------------------------------------------------------------------
// The critic's findings, re-checked (L6): a model's claim is not a fact
// ---------------------------------------------------------------------------

/*
 * Independent evaluation, 2026-12-05 (N2, N6, N11; wst_c5fd, wst_b3f2, wst_df34, wst_ac38): the critic's findings were
 * taken as fact and decided all four free-form verdicts. It invented losses ("lose $58 per sale" where 250 − 150 − 8 =
 * +92), graded "$7.55, not $8" CRITICAL, reported steps missing that the strategy has ("no acquisition step" when step 1
 * secures the equipment), tagged every finding with the goal's only constraint so that all five strategies "failed"
 * it, and graded an unknown conversion that the strategy's own kill test decides as a broken chain. Each claim code can
 * check from the strategy's own fields is checked before it can reject:
 *
 *  - an arithmetic claim (a loss, a miscalculation, a cost not accounted for) that would reject is refuted when the
 *    strategy's figures can be computed and code's own recomputation finds no defect that fails it — code's checks run
 *    on the same figures and are the authority on them;
 *  - a claim that a step is missing (the supply bought, the buyer reached or contracted, the payment collected) is
 *    refuted by the step that does it;
 *  - a constraint tag stands only when the finding's content breaches that constraint: a limit code checks numerically
 *    breaches only when code's check of it fires; the no-physical-work rule only when the owner is the one doing the
 *    physical work; an owner's verbatim rule only when the finding speaks of what that rule says;
 *  - an unknown — an unsupported assumption, a conversion that "may not" happen — on a strategy whose chain code found
 *    whole, and whose kill test is cheap (what it spends before a customer pays is within the owner's limit and no more
 *    than one sale brings in), is a test to run, not a broken chain: MAJOR, with the test named, and never ready.
 *
 * A refuted finding is dropped from the judgement and kept in the reading with the reason; a changed one keeps what it
 * was. Nothing the model says removes a code finding.
 */

const ARITHMETIC_CLAIM = /\$\s?\d|\b(?:los[es]|loss\w*|lose|negative|incorrect|wrong|equals?|margin|profit\w*|payout|does\s+not\s+account|unprofitable|exceed\w*|insufficient|calculat\w*|fees?)\b/i;
const MISSING_CLAIM = /\b(?:no|missing|lacks?|without|absent)\b[^.;]{0,40}\b(?:steps?|mechanism|stage|link|way|process)\b|\bnot\s+(?:properly\s+)?(?:sequenced|linked|connected)\b/i;
const SUPPLY_CLAIM = /\b(?:acquir\w*|purchas\w*|buy\w*|secur\w*|obtain\w*|procur\w*|title|ownership|consign\w*|pay\w*\s+for)\b[^.;]{0,80}\b(?:from|equipment|goods|inventory|stock|service|work|proposal|writer|freelancer|subcontractor|winner|supplier|refurbisher|vendor|auction\w*|seller|items?)\b/i;
const BUYER_CLAIM = /\b(?:buyers?|clients?|customers?|nonprofits?|startups?|purchasers?|subscribers?)\b/i;
const COLLECT_CLAIM = /\b(?:collect\w*|invoic\w*|take\w*\s+(?:the\s+)?(?:order|payment))\b/i;
const SUPPLIES =
  /\b(?:purchas\w*|buy|buys|bought|acquir\w*|secur\w*|consign\w*|source\w*|procur\w*|hire\w*|subcontract\w*|contract\w*|post\w*\s+a\s+(?:job|contest)|select\w*\s+(?:a\s+|the\s+)?(?:\w+\s+)?(?:freelancers?|writers?|winners?|suppliers?|vendors?|partners?|refurbishers?|contractors?|drop-?shippers?)|pay\w*\s+(?:the\s+)?(?:\w+\s+){0,3}(?:writers?|freelancers?|winners?|subcontractors?|suppliers?|refurbishers?|contractors?)|forward\w*\s+(?:the\s+)?(?:order|\w+\s+details)|agree\w*\s+on\s+(?:a\s+)?(?:fixed\s+)?(?:fee|price|rate)|negotiat\w*\s+[^.;]{0,50}\b(?:purchase|terms|agreement|commission|consignment|price)|partner\w*\s+with|find\s+(?:and\s+contract\s+)?(?:a\s+)?(?:\w+\s+)?(?:freelancers?|suppliers?|refurbishers?|contractors?))\b/i;
const COMMITS = /\b(?:sign\w*|agreement|contracts?|clos\w*|accept\w*|negotiat\w*|propos\w*|deposit|onboard\w*|refer\w*|introduc\w*|book\w*|schedul\w*|offer\w*)\b/i;
const UNCERTAIN = /\b(?:guarantee\w*|ensures?|may\s+not|might\s+not|could\s+not|no\s+evidence|unverified|unproven|uncertain\w*|unknown|convert\w*|conversion|materiali[sz]\w*|committed|will\s+actually|actually\s+(?:pay|purchase|buy|hire)|assum\w*|willing\w*|demand|respond\w*|interest)\b/i;
const OWNER_PHYSICAL =
  /\b(?:the\s+owner|owner|you|yourself|personally|in\s+person|by\s+hand|manually|on[- ]site)\b(?:\s+[\w'-]+){0,4}?\s+(?:physical\w*|pick\w*\s+up|handl\w*|ship\w*|pack\w*|install\w*|driv\w*|carr\w*|inspect\w*|refurbish\w*|clean\w*|lift\w*|transport\w*|load\w*|unload\w*|stor\w*|deliver\w*\s+(?:it\s+)?in\s+person|visit\w*)\b/i;
const STOP = new Set(['the', 'owner', "owner's", 'words', 'with', 'that', 'this', 'from', 'than', 'more', 'only', 'must', 'never', 'none', 'into', 'their', 'there', 'what', 'which', 'before', 'after', 'until', 'without']);
const contentWords = (text: string): string[] => [...new Set(text.toLowerCase().replace(/[^a-z0-9$ ]+/g, ' ').split(' ').filter((w) => w.length > 3 && !STOP.has(w)))];

/** The step that does what a missing-step claim says no step does, or null when the claim names nothing code can look for. */
function stepAnswering(s: ObjectiveStrategy, detail: string): { step: StrategyStep; link: string } | null | undefined {
  if (!MISSING_CLAIM.test(detail)) return undefined;
  const at = (re: RegExp) => s.steps.findIndex((one) => re.test(one.action));
  if (SUPPLY_CLAIM.test(detail)) {
    const supply = at(SUPPLIES);
    const deliver = s.steps.findIndex((one, i) => i > 0 && FULFILS.test(one.action) && !SUPPLIES.test(one.action));
    return supply >= 0 && (deliver < 0 || supply <= deliver) ? { step: s.steps[supply]!, link: 'acquires what is sold from its supplier' } : null;
  }
  if (BUYER_CLAIM.test(detail)) {
    const reach = at(ACQUIRES);
    const commit = s.steps.findIndex((one, i) => i >= reach && (COMMITS.test(one.action) || COLLECTS.test(one.action)));
    if (reach >= 0 && commit >= 0) return { step: s.steps[reach]!, link: `reaches the buyer (step ${s.steps[commit]!.id} contracts or collects)` };
    return null;
  }
  if (COLLECT_CLAIM.test(detail)) {
    const collect = at(COLLECTS);
    return collect >= 0 ? { step: s.steps[collect]!, link: 'collects the payment' } : null;
  }
  return undefined;
}

/** Whether a finding's content breaches the constraint it was tagged with, and why not when it does not. */
function breaches(c: ObjectiveConstraint, f: CritiqueFinding, code: CritiqueFinding[]): string | null {
  if (c.unit === 'slots' && code.some((one) => one.kind === 'INFEASIBLE_TIMING' && one.unknown))
    return 'the strategy supplies no comparable ordinal schedule for code to verify';
  if (c.kind === 'BUDGET' || c.kind === 'SPEND_BEFORE_PAYMENT' || c.kind === 'DEADLINE' || c.kind === 'EXCLUSION')
    return code.some((one) => one.constraint === c.id) ? null : `code's own check of "${c.statement}" finds this strategy within it`;
  if (c.id === 'rule_no_physical_work')
    return OWNER_PHYSICAL.test(f.detail) ? null : 'the finding does not have the owner doing physical work, which is all the rule forbids';
  const rule = contentWords(c.statement.replace(/^the owner's words:\s*/i, ''));
  const said = new Set(contentWords(f.detail));
  const shared = rule.filter((w) => said.has(w)).length;
  return rule.length > 0 && shared >= Math.min(2, rule.length) ? null : `the finding does not speak of what the rule says ("${c.statement}")`;
}

/** Whether the strategy's kill test is cheap: it spends, before a customer pays, no more than the owner allows and no more than one sale brings in. */
function cheapTest(s: ObjectiveStrategy, interp: ObjectiveInterpretation): boolean {
  if (!s.killCriteria.length) return false;
  const spend = s.economics?.spendBeforePaymentUsd ?? s.costUsd;
  const limit = interp.constraints.find((c) => (c.kind === 'SPEND_BEFORE_PAYMENT' || c.kind === 'BUDGET') && c.value !== null)?.value ?? null;
  const price = s.economics?.priceUsd && s.economics.priceUsd.low > 0 ? s.economics.priceUsd.low : null;
  if (limit === null && price === null) return false;
  return (limit === null || spend.high <= limit) && (price === null || spend.high <= price);
}

// Do not refute a mixed finding: every word outside the quantities must belong to the unit-conversion claim.
const SLOT_ARITHMETIC_WORDS = new Set('a account accounting accounts adds alleged amount and are as assumes but calculation calls claimed claims compute computed conversion converts correctly defines duration durations each equal equals equivalent error exactly fails failing figure for gives has in inaccurate inconsistent is it lists makes mathematically miscalculated number of only or per reported reports required requirement says short should states step steps strategy sum takes than that the therefore time to too total totals uses when which with wrong yet'.split(' '));

/** Recompute a pure slot conversion claim. Claims about sequencing or resources need their own evidence. */
function slotArithmeticAnswer(s: ObjectiveStrategy, interp: ObjectiveInterpretation, finding: CritiqueFinding, code: readonly CritiqueFinding[]): string | null {
  if (interp.commercial || finding.kind !== 'INCONSISTENT_CALCULATION') return null;
  if (code.some((f) => f.severity === 'CRITICAL' && (f.kind === 'INFEASIBLE_TIMING' || f.kind === 'MISSING_DEPENDENCY'))) return null;
  const cutoff = interp.constraints.find((c) => c.id === 'deadline_slots' && c.kind === 'DEADLINE');
  const days = cutoff?.value;
  const slots = Number(/^done (?:by|before) the end of slot (\d+) \(/.exec(cutoff?.statement ?? '')?.[1]);
  if (!s.timeDays || !days || slots !== s.steps.length || slots === 0) return null;
  // Allow decimal representations of a fraction of a day, to within one millisecond.
  const equal = (a: number, b: number) => Math.abs(a - b) <= 1 / 86_400_000;
  const slotDays = days / slots;
  if (!equal(s.timeDays.low, days) || !equal(s.timeDays.high, days) ||
      !s.steps.every((step) => step.days !== null && equal(step.days, slotDays))) return null;

  const text = finding.detail.toLowerCase();
  const pair = /\b(\d+(?:\.\d+)?)\s+(day|hour|minute)s?\b(?:\s*\(\s*|\s*,\s*(?:which is (?:only )?|or )|\s+(?:or|equals?|is equivalent to)\s+)(\d+(?:\.\d+)?)\s+(day|hour|minute)s?\b/g;
  const durations = new Set<string>();
  const toDays = (value: string, unit: string) => Number(value) / (unit === 'day' ? 1 : unit === 'hour' ? 24 : 1440);
  let after = 0;
  for (const match of text.matchAll(pair)) {
    // A pair has a role in the clause that introduces it. Its amounts cannot be swapped with another pair.
    const clause = text.slice(after, match.index);
    const each = /\b(?:each step|per[- ]step|steps? (?:as|is|are|takes?|lasts?))\b/.test(clause);
    const total = /\b(?:total|overall (?:time|duration))\b/.test(clause);
    if (each === total || (match[2] === 'day') === (match[4] === 'day')) return null;
    const role = each ? 'step' : 'total';
    const expected = each ? slotDays : days;
    if (durations.has(role) || !equal(toDays(match[1]!, match[2]!), expected) || !equal(toDays(match[3]!, match[4]!), expected)) return null;
    durations.add(role);
    after = match.index + match[0].length;
  }
  const slotCount = /\b(\d+)\s*[- ]?\s*slots?\b/g;
  const reportedSlots = [...text.matchAll(slotCount)];
  const remaining = text.replace(pair, ' ').replace(slotCount, ' ');
  if (durations.size !== 2 || reportedSlots.length !== 1 || Number(reportedSlots[0]![1]) !== slots ||
      remaining.match(/[\p{L}\p{N}]+/gu)?.some((word) => !SLOT_ARITHMETIC_WORDS.has(word))) return null;
  return `on the owner's fixed slot length, ${slots} slots of ${slotDays * 24} hour(s) total ${days} days, exactly the reported duration and stated cutoff`;
}

/**
 * Pure. The model's findings for one strategy, re-checked against its own fields and code's findings on it: the ones
 * that stand (some changed, each saying how) and the ones refuted, with why.
 */
export function verifyModelFindings(
  s: ObjectiveStrategy,
  interp: ObjectiveInterpretation,
  model: CritiqueFinding[],
  code: CritiqueFinding[],
): { kept: CritiqueFinding[]; refuted: RefutedFinding[] } {
  const kept: CritiqueFinding[] = [];
  const refuted: RefutedFinding[] = [];
  const e = s.economics;
  const price = e?.priceUsd && e.priceUsd.high > 0 ? e.priceUsd : null;
  const volume = e?.volume && e.volume.high > 0 ? e.volume : null;
  const unit = perSaleCost(e);
  const computable = interp.commercial && !!price && !!volume && !!unit && !(unit.reading === 'TOTAL' && !unit.lines);
  const codeFailsArithmetic = code.some((one) => one.severity === 'CRITICAL' && (one.check === 'ARITHMETIC' || one.kind === 'LOSS_MAKING'));
  const chainWhole = interp.commercial && !code.some((one) => one.check === 'TRANSACTION_CHAIN' && one.severity === 'CRITICAL');
  for (const raw of model) {
    let f: CritiqueFinding = raw;
    const was = { severity: raw.severity, constraint: raw.constraint };
    const notes: string[] = [];
    // The constraint tag: content, not a label.
    if (f.constraint) {
      const c = interp.constraints.find((one) => one.id === f.constraint);
      const why = c ? breaches(c, f, code) : 'no such constraint';
      if (why) {
        notes.push(`not a breach of [${f.constraint}]: ${why}`);
        f = { ...f, constraint: null };
      }
    }
    if (f.severity === 'CRITICAL') {
      // Arithmetic: code recomputes the same figures.
      const slots = slotArithmeticAnswer(s, interp, f, code);
      if (slots) {
        refuted.push({ finding: raw, reason: slots });
        continue;
      }
      const arithmetic = f.kind === 'LOSS_MAKING' || f.kind === 'INCONSISTENT_CALCULATION' || (f.kind === 'INCOMPLETE_ECONOMICS' && ARITHMETIC_CLAIM.test(f.detail));
      if (arithmetic && computable && !codeFailsArithmetic) {
        const margin = { low: price!.low - unit!.high, high: price!.high - unit!.low };
        refuted.push({
          finding: raw,
          reason: `on its own figures one sale nets ${span(margin)} (a price of ${span(price!)} less ${span(unit!)} per sale), and code's recomputation of its payout from them finds no defect that fails it`,
        });
        continue;
      }
      // A step said to be missing that the strategy has. A claim that a step exists but may not convert is an unknown (below), not this.
      if ((f.kind === 'BROKEN_TRANSACTION_CHAIN' || f.kind === 'MISSING_COMMERCIAL_LINK' || f.kind === 'MISSING_DEPENDENCY') && !UNCERTAIN.test(f.detail)) {
        const answer = stepAnswering(s, f.detail);
        if (answer) {
          refuted.push({ finding: raw, reason: `step ${answer.step.id} ${answer.link}: "${answer.step.action}"` });
          continue;
        }
      }
      // An unknown the strategy's own cheap kill test decides.
      const unknownKind = f.kind === 'UNSUPPORTED_ASSUMPTION' || ((f.kind === 'BROKEN_TRANSACTION_CHAIN' || f.kind === 'MISSING_COMMERCIAL_LINK') && UNCERTAIN.test(f.detail));
      if (unknownKind && f.constraint === null && chainWhole && cheapTest(s, interp)) {
        notes.push(`an unknown its kill test decides before more is spent ("${s.killCriteria[0]}"), not a defect that fails it as written`);
        f = { ...f, severity: 'MAJOR', test: s.killCriteria[0]! };
      }
    }
    kept.push(notes.length ? { ...f, verified: { was, reason: notes.join('; ') } } : f);
  }
  return { kept, refuted };
}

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
  /** From the independent critique of this exact closed-case strategy version. */
  deliverableReview?: DeliverableReview | null;
  /**
   * A revision the re-critique never judged because the critic was unavailable: kept for the record, never read as
   * the strategy. The strategy stays the original, rejected on its own first-critique defects.
   */
  uncritiquedRevision?: ObjectiveStrategy;
  /** The critic's findings of the last critique that code refuted from the strategy's own fields, with why. */
  refuted?: RefutedFinding[];
}

export interface ObjectiveDecision {
  verdict: Exclude<ObjectiveVerdict, 'DEGRADED'>;
  chosen: string | null;
  ranking: { key: string; name: string; majors: number; assumptionShare: number; constraintsChecked: number }[];
  reasons: string[];
  questions: string[];
  failedConstraint: { id: string; statement: string; strategiesFailing: number } | null;
}

const MAX_UNSUPPORTED_SHARE = 0.5;

export function assumptionShare(s: ObjectiveStrategy): number {
  return s.assumptions.length ? s.assumptions.filter((a) => a.basis === 'ASSUMPTION').length / s.assumptions.length : 1;
}

const constraintFindings = (j: JudgedStrategy): CritiqueFinding[] => j.findings.filter((f) => f.severity === 'CRITICAL' && f.constraint !== null);

/** Pure. The verdict is code's, on the validated strategies and findings; the model never decides it. */
export function decideObjective(interp: ObjectiveInterpretation, judged: JudgedStrategy[], extraQuestions: string[] = []): ObjectiveDecision {
  const survivors = judged.filter((j) => j.status === 'SURVIVED');
  const checkable = interp.constraints.filter((c) => ((c.kind === 'BUDGET' || c.kind === 'DEADLINE') && c.value !== null) || (c.kind === 'EXCLUSION' && !!c.excludes)).length;
  const ranked = survivors
    .map((j) => {
      const majors = j.findings.filter((f) => f.severity === 'MAJOR').length;
      const share = assumptionShare(j.strategy);
      const unknowns = structuralUnknowns(j.findings);
      const tests = j.findings.filter((f) => f.test);
      const unknownPayout = !!interp.target && unknowns.some((f) => f.check === 'ARITHMETIC');
      // Prefer a usable closed-case alternative to an incomplete one. Keep the existing order among usable plans.
      const verified = j.deliverableReview?.verdict === 'COMPLETE' && share <= MAX_UNSUPPORTED_SHARE &&
        !!interp.successMeasure && !unknownPayout && !tests.length;
      return { j, majors, share, unknowns, tests, unknownPayout, verified };
    })
    .sort((a, b) => Number(b.verified) - Number(a.verified) || a.majors - b.majors ||
      a.share - b.share || a.j.strategy.costUsd.low - b.j.strategy.costUsd.low || a.j.strategy.key.localeCompare(b.j.strategy.key));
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
  const { unknowns, tests } = best;
  if (unknowns.length) {
    reasons.push(`The leading strategy's structural checks leave ${unknowns.length} figure(s) UNKNOWN: ${unknowns.map((f) => f.detail).join('; ')}.`);
    chainQuestions.push(...unknowns.map((f) => `${best.j.strategy.name}: state what decides this — ${f.detail}?`));
  }
  // An unknown its kill test decides is the plan's first step, and still an unknown: never ready on it (invariant 39).
  if (tests.length) {
    reasons.push(`The leading strategy rests on ${tests.length} unknown(s) its own kill test decides before more is spent: ${[...new Set(tests.map((f) => f.test!))].join('; ')}.`);
    chainQuestions.push(...tests.map((f) => `${best.j.strategy.name}: run the kill test "${f.test}" — it decides: ${f.detail}`));
  }
  if (best.share > MAX_UNSUPPORTED_SHARE) {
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
  if (interp.target && best.unknownPayout) {
    reasons.push(`The objective is measured in money (${dollars(interp.target.amountUsd)}), and the leading strategy's payout is UNKNOWN, so the plan is not ready (invariant 39).`);
    return { verdict: 'NEEDS_EVIDENCE', chosen: best.j.strategy.key, ranking, reasons, questions: dedupe([...chainQuestions, ...extraQuestions]), failedConstraint: null };
  }
  if (tests.length) {
    reasons.push('The plan starts with that test; it is not ready until the test has been run (invariant 39).');
    return { verdict: 'NEEDS_EVIDENCE', chosen: best.j.strategy.key, ranking, reasons, questions: dedupe([...chainQuestions, ...extraQuestions]), failedConstraint: null };
  }
  if (best.j.deliverableReview !== undefined && best.j.deliverableReview?.verdict !== 'COMPLETE') {
    const detail = best.j.deliverableReview?.detail ?? 'The independent critique did not confirm the requested outputs.';
    reasons.push(detail);
    return { verdict: 'NEEDS_EVIDENCE', chosen: best.j.strategy.key, ranking, reasons, questions: dedupe([...chainQuestions, ...extraQuestions]), failedConstraint: null };
  }
  return { verdict: 'PLAN_READY', chosen: best.j.strategy.key, ranking, reasons, questions: dedupe([...chainQuestions, ...extraQuestions]), failedConstraint: null };
}

// ---------------------------------------------------------------------------
// The model lane
// ---------------------------------------------------------------------------

export type ObjectiveRole = 'STRATEGIST' | 'CRITIC' | 'REVISER';

/** Served route labels and concrete model IDs are separate evidence for excluding overlap. */
type WriterRoutes = { labels: string[]; incomplete: boolean; reportedModels?: string[] };

/** One call to Brain's free-lane models, within `timeoutMs` when given (a retry gets what is left). Injected in tests. */
export type ObjectiveModel = (role: ObjectiveRole, system: string, prompt: string, options?: {
  timeoutMs?: number;
  retry?: boolean;
  preferAlternateCritic?: boolean;
  writerRoutes?: WriterRoutes;
  onRequested?: (model: string) => void;
  onServed?: (model: string) => void;
  onReportedModels?: (models: string[]) => void;
  onCompletionMetadata?: (metadata: CompletionMetadata) => void;
}) => Promise<string>;

/** The free lane (`cheap/lane.ts`), never a paid API: the critic is the lane's other model when it has two. */
export function laneObjectiveModel(options: { env?: NodeJS.ProcessEnv; config?: LaneConfig | null; completer?: Completer } = {}): ObjectiveModel | null {
  const env = options.env ?? process.env;
  if ((env['BRAIN_REASONING_MODEL'] ?? '').trim().toLowerCase() === 'off') return null;
  const config = options.config === undefined ? laneConfig(env) : options.config;
  if (!config || config.models.length === 0) return null;
  const complete = options.completer ?? httpCompleter;
  return async (role, system, prompt, options) => {
    const writer = config.models[0]!;
    const critic = config.models[1 % config.models.length]!;
    const alternate = config.alternateModel;
    // Only the existing configured critic routes can be selected.
    const alternateCritic = alternate && alternate !== writer && alternate !== config.fallbackModel ? alternate : critic;
    const useAlternate = Boolean(options?.retry) !== Boolean(options?.preferAlternateCritic);
    const model = role === 'CRITIC' ? (useAlternate ? alternateCritic : critic) : writer;
    const timeoutMs = Math.max(1, Math.min(OBJECTIVE_CALL_TIMEOUT_MS, options?.timeoutMs ?? OBJECTIVE_CALL_TIMEOUT_MS));
    options?.onRequested?.(model);
    const writers = role === 'CRITIC' ? options?.writerRoutes : undefined;
    if (writers && (writers.incomplete || writers.labels.length === 0)) {
      throw new Error('independent critique unavailable: the writer route was not fully reported');
    }
    if (writers?.labels.includes(servedRoute(config, model).model)) {
      throw new Error('independent critique unavailable: the current critic route served the writer');
    }
    let served: string | undefined;
    let reportedModels: string[] = [];
    const reply = await Promise.race([
      complete({ ...config, timeoutMs }, model, system, prompt, {
        maxTokens: 4000,
        json: role === 'CRITIC',
        onCompletionMetadata: options?.onCompletionMetadata,
        onServed: (label) => { served = label; options?.onServed?.(label); },
        onReportedModels: (names) => {
          reportedModels = names.map(concreteReportedModel).filter((name) => name !== undefined);
          if (reportedModels.length) options?.onReportedModels?.(reportedModels);
        },
      }),
      new Promise<string>((_, reject) => setTimeout(() => reject(new Error('timed out')), timeoutMs + 2_000).unref()),
    ]);
    if (writers && (!served || writers.labels.includes(served))) {
      throw new Error('independent critique unavailable: the served critic route overlaps the writer or was not reported');
    }
    if (reportedModels.some((name) => writers?.reportedModels?.includes(name))) {
      throw new Error('independent critique unavailable: a reported critic model matches a reported writer model');
    }
    return reply;
  };
}

const STRATEGIST =
  'You are a strategist inside a planning engine. Given an objective, its stated constraints and the evidence Brain holds, ' +
  'you propose SUBSTANTIALLY DIFFERENT strategies — different mechanisms (who does the work, how it is acquired, what is bought or built, what order), ' +
  'never the same plan with different numbers. Be concrete and honest: label each assumption EVIDENCE only when it rests on an evidence ref. ' +
  'Label an exact quotation of a listed case premise GIVEN, using its own ref. Label anything else ASSUMPTION. Answer ONLY with a JSON object.';

const REDO_STRATEGIST =
  'Repair the supplied candidate schedule inside the prescribed procedure. Keep the objective, resources, constraints and authoritative premises. ' +
  'The candidate is a draft to correct, not a source of facts. Propose one revised schedule with all requested checks. ' +
  'Label an exact quotation of a given premise GIVEN with its own ref and mark any unsupported assumption ASSUMPTION. Answer ONLY with a JSON object.';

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
  '(9) whole-plan consistency — compare what the mechanism and summary promise with what the ordered steps actually do, including concurrent work and the resources available at each step. ' +
  'code separately recomputes each strategy\'s payout from its own figures, checks its chain for a buyer, a producer, an acquisition step and a collection step, ' +
  'and checks its regulated duties; your findings never cancel one of those; ' +
  'code also re-checks each of your findings against the strategy\'s own figures and steps, and drops one they refute; ' +
  'tag a constraint only when the finding\'s content breaks that constraint; an unknown the strategy\'s own cheap kill test decides is MAJOR, not CRITICAL; ' +
  'and timing that cannot fit. Judge the same assumption or gap with the same severity in every strategy that has it. ' +
  'Mark a finding CRITICAL only when it makes the strategy fail as written. Answer ONLY with a JSON object.';

const STRATEGY_SHAPE =
  '{"name":"short name","mechanism":"one sentence: HOW this achieves the objective","summary":"two sentences",' +
  '"steps":[{"id":"1","action":"...","dependsOn":["<earlier step id>"],"days":<number>}],"resources":["..."],' +
  '"timeDays":{"low":<n>,"high":<n>},"costUsd":{"low":<n>,"high":<n>},"risks":["..."],' +
  '"assumptions":[{"statement":"...","basis":"EVIDENCE|GIVEN|ASSUMPTION","source":"<the EVIDENCE or GIVEN ref>"}],' +
  '"wouldChange":["the evidence that would change this strategy"],"killCriteria":["the observation on which to stop it"],' +
  '"economics":{"buyer":"who pays (a named kind of buyer)","priceUsd":{"low":<n>,"high":<n>},"volume":{"low":<n>,"high":<n>,"unit":"sales within the deadline"},' +
  '"settlement":"how and when the payment reaches the owner","performer":"who does the work","spendBeforePaymentUsd":{"low":<n>,"high":<n>},' +
  '"directCostUsd":{"low":<n>,"high":<n>},"costLines":[{"item":"what is paid for (goods, ads, platform fees, shipping, labour, tools)","usd":{"low":<n>,"high":<n>},"perSale":<true when paid on every sale>}],' +
  '"payoutUsd":{"low":<n>,"high":<n>}},"obligations":["each legal, licensing, refund, privacy or employment duty the offer creates: how a step handles it"]}';

const ORDINAL_STRATEGY_SHAPE = STRATEGY_SHAPE.replace('"days":<number>', '"startSlot":<integer>,"endSlot":<integer>')
  .replace('"timeDays":{"low":<n>,"high":<n>}', '"timeDays":null');

export interface ObjectiveEvidence {
  ref: string;
  text: string;
  /** A premise is authoritative only within its explicitly self-contained objective. */
  given?: true;
}

function casePremises(goalId: string, intent: string): ObjectiveEvidence[] {
  const facts = /(?:^|[.!?]\s+)(?:all case facts (?:follow and are authoritative|below are authoritative and sufficient)|the supplied facts are the complete authoritative operating record)\.\s+(.+)/i.exec(intent)?.[1];
  if (!facts) return [];
  const block = facts.split(/(?<=[.!?])\s+(?:the candidate\b|initial candidate\b|work out\b|give a\b)/i, 1)[0] ?? '';
  return block.split(/(?<=[.!?])\s+/).filter((line) => line.length <= 300).slice(0, 16)
    .map((line, i) => ({ ref: `goal:${goalId}:premise:${i + 1}`, text: line, given: true }));
}

function deadlineSlotCount(c: ObjectiveConstraint): number | null {
  return c.unit === 'slots' ? c.value : c.slotCount ?? null;
}

function ordinalSchedule(interp: ObjectiveInterpretation): boolean {
  return !interp.commercial && interp.constraints.some((c) => c.kind === 'DEADLINE' && deadlineSlotCount(c) !== null);
}

function strategyShape(interp: ObjectiveInterpretation): string {
  return ordinalSchedule(interp) ? ORDINAL_STRATEGY_SHAPE : STRATEGY_SHAPE;
}

function briefLines(interp: ObjectiveInterpretation, evidence: ObjectiveEvidence[], forWriter = false): string[] {
  const sourced = evidence.filter((one) => !one.given);
  const premises = evidence.filter((one) => one.given);
  return [
    `Objective: ${interp.objective}`,
    `Stated constraints: ${interp.constraints.length ? interp.constraints.map((c) => `[${c.id}] ${c.statement}`).join('; ') : 'none stated'}.`,
    interp.constraints.some((c) => c.id === 'deadline_slots' && c.slotCount === undefined) ? 'Use fractional days for each step’s days and for timeDays. For example, 1 hour is 1/24 day and 1 minute is 1/1440 day. Write numeric values in the JSON.' : '',
    ordinalSchedule(interp) ? 'Schedule each step at numbered startSlot and endSlot, both inclusive. A one-slot step has equal startSlot and endSlot. Its successors start in later slots. Keep timeDays null. Use slot numbers in the schedule, and use a stated slot length only to explain time totals.' : '',
    `Success measure: ${interp.successMeasure ? interp.successMeasure.statement : 'NOT STATED (treat as an open question, never assume one)'}.`,
    `Resources stated: ${interp.resources.length ? interp.resources.join(', ') : 'none stated'}.`,
    interp.industry ? `Industry: ${interp.industry}${interp.geography ? `, in ${interp.geography}` : ''}.` : '',
    'Evidence Brain holds (source ref | what it says):',
    ...(sourced.length ? sourced.map((e) => `- ${e.ref} | ${e.text.slice(0, 400)}`) : ['- none']),
    ...(forWriter && premises.length ? [
      'In each returned strategy, review its assumptions against the listed case premises. Replace restatements of a given premise with its exact quote and ref.',
      'When several premises support a step, cite each exact premise as GIVEN. Show combinations or calculations separately, and keep any extra condition as an ASSUMPTION.',
    ] : []),
    ...(premises.length ? ['Given premises for this case only (quote exactly with the GIVEN basis):', ...premises.map((e) => `- ${e.ref} | ${e.text}`)] : []),
  ].filter(Boolean);
}

export function generatePrompt(interp: ObjectiveInterpretation, evidence: ObjectiveEvidence[], held: ObjectiveStrategy[], want: number): string {
  return [
    ...briefLines(interp, evidence, true),
    '',
    held.length ? `Mechanisms already held — propose OTHER ones: ${held.map((s) => s.mechanism).join(' | ')}` : '',
    `Give ${want} to ${want + 2} strategies, each a different mechanism. Each step's dependsOn names only earlier step ids of the same strategy.`,
    interp.commercial ? 'Give each strategy its economics: the buyer who pays, the price, the volume within the deadline, how payment settles, who does the work, what one sale costs to deliver (goods, supplier or subcontractor, fees), what is spent before the first customer pays, every cost line its steps incur, and the payout — price × volume less direct cost × volume less every cost line. Give the steps that reach the buyer and that collect the payment, and the obligations the offer creates with how each is handled. Leave a link null when you do not know it — never invent one; a missing link is reviewed as a finding.' : '',
    `Reply exactly: {"strategies":[${strategyShape(interp)}]}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** Explicit single-schedule redo of an operator-supplied draft, with no request for alternatives. */
function suppliedOrdinalRedo(intent: string, researchForbidden: boolean): boolean {
  const text = intent.replace(/\s+/g, ' ').trim();
  const explicitlySelfContained = /[.!?] no outside research, contacts, purchases, or additional data are needed[.!?]/i.test(text);
  const request = /[.!?] (?:identify consequential defects, then )?(?:give|return|provide) a dependency[- ]ordered (?:revised )?schedule\b([^.!?]*)[.!?]?(?: (?:give|return|provide|supply) (?:one|a single) (?:fully )?checked schedule by the (?:inclusive )?deadline[.!?]?)?$/i.exec(text);
  return (researchForbidden || explicitlySelfContained) && !!request &&
    /[.!?] the candidate to critique and repair (?:says|proposes|is deliberately defective and proposes) [^.!?]+[.!?]/i.test(text) &&
    !/\b(?:alternatives?|variants?|options?|compar(?:e|ed|ing|ison|isons)|weigh (?:both|different)|or other solutions?|different (?:plans?|schedules?|strategies|mechanisms)|(?:two|three|four|multiple|several) (?:plans?|schedules?|strategies|mechanisms))\b/i.test(text) &&
    !/\b(?:research|external|outside|online|contacts?|purchases?|seek evidence|gather data)\b/i.test(request[1] ?? '') &&
    !/(?:^|[.!?] )(?:(?:first|then|also) )?(?:research|look up|search|contact|purchase|consult external|gather additional data)\b/i.test(text);
}

function redoPrompt(interp: ObjectiveInterpretation, evidence: ObjectiveEvidence[]): string {
  return [
    ...briefLines(interp, evidence, true),
    'Repair only the explicit candidate in the objective, using the prescribed tasks and facts. Do not add alternative mechanisms.',
    "Each step's dependsOn names only earlier step ids of the same strategy.",
    'Reply with one strategy in this shape: {"strategies":[' + strategyShape(interp) + ']}',
  ].join('\n');
}

/** Give the scoped writer feedback from the parser without repeating the previous reply. */
function redoGenerationFeedback({ proposed, refused }: Pick<ReturnType<typeof parseStrategies>, 'proposed' | 'refused'>): string {
  if (proposed === 0) {
    return refused > 0
      ? 'The previous reply did not parse as a JSON object with a strategies array. Return only that JSON object, with one candidate in the array.'
      : 'The previous strategies array was empty. Include one candidate for independent critique.';
  }
  return 'The previous candidate output failed schedule schema validation. Supply nonempty name and mechanism strings, a nonempty killCriteria list, and finite numeric costUsd.low and costUsd.high with 0 <= low <= high. Invent no prices. ' +
    'Keep assumptions nonempty even when no unsupported assumptions are needed: use the exact statement and source ref of a relevant GIVEN premise. ' +
    'Set timeDays to null. Use unique string step ids, nonempty actions and integer startSlot and endSlot (1 or higher, end at or after start). ' +
    'Omit days or set it to null. Each dependsOn entry names an earlier step id; use an empty array for root steps. The critic will check the schedule and evidence after parsing.';
}

/** Reuse only the owner's explicit safeguard deliverables already retained as verbatim rules. */
function safeguardOutputAnchors(interp: ObjectiveInterpretation): ObjectiveConstraint[] {
  return interp.constraints.filter((constraint) => constraint.kind === 'STATED_RULE' &&
    constraint.id.startsWith('rule_owner_') && /^the owner's words: "how to avoid\b/i.test(constraint.statement));
}

export function critiquePrompt(interp: ObjectiveInterpretation, evidence: ObjectiveEvidence[], strategies: ObjectiveStrategy[], reviewDeliverables: boolean | 'per-strategy' = false): string {
  const findingsShape = '{"findings":[{"strategy":"<key>","kind":"...","severity":"...","detail":"one sentence","constraint":""}]}';
  const safeguards = reviewDeliverables ? safeguardOutputAnchors(interp) : [];
  const safeguardShape = safeguards.length
    ? ',"safeguardChecks":[{"constraint":"<requested safeguard ID>","actionQuote":"verbatim safeguard action","checkQuote":"verbatim observable check","reason":"how the action and check address the request"}]'
    : '';
  const receiptShape = `{"verdict":"COMPLETE|INCOMPLETE","detail":"what was verified or what is missing","outputQuotes":["verbatim excerpt from this strategy"]${safeguardShape}}`;
  const reviewShape = reviewDeliverables === 'per-strategy'
    ? `${findingsShape.slice(0, -1)},"deliverableReviews":{"<strategy key>":${receiptShape}}}`
    : `${findingsShape.slice(0, -1)},"deliverableReview":${receiptShape}}`;
  return [
    ...briefLines(interp, evidence),
    '',
    'Check that the returned strategy contains each deliverable the owner explicitly requested, even if the steps are otherwise consistent. ' +
      'Quote the request and identify the missing output or unverified condition in the strategy. ' +
      'When totals or condition checks are requested, look for the stated totals and the supporting steps or figures. Do not add requirements or change the severity rule.',
    ...(!interp.commercial ? [
      'When the owner asks how to avoid or detect a failure: Identify the concrete safeguard and what would show that it worked. ' +
        'A step that only names a check does not explain how it works. Check the stated steps, obligations and stop criteria before reporting an omission.',
    ] : []),
    'Strategies to attack (key | JSON):',
    ...strategies.map((s) => `- ${s.key} | ${JSON.stringify({ name: s.name, mechanism: s.mechanism, summary: s.summary, steps: s.steps, timeDays: s.timeDays, costUsd: s.costUsd, assumptions: s.assumptions, resources: s.resources, economics: s.economics ?? null,
      ...(!interp.commercial ? { obligations: s.obligations ?? [], killCriteria: s.killCriteria } : {}),
    })}`),
    '',
    `kind: ${FINDING_KINDS.join(', ')}. severity: CRITICAL, MAJOR, MINOR. constraint: the [id] of the stated constraint the finding is about, or "".`,
    ...(reviewDeliverables ? [
      'Check that each cited given premise supports the strategy. Verify requested totals against the steps and return INCOMPLETE if a requested output, total or condition check is absent or unsupported. An empty findings array alone does not verify the deliverables.',
      // Initial and structural re-critique use a receipt per key. Grounding reviews only the revised strategy.
      // The parser checks that each excerpt appears in that exact candidate, not that its numbers are correct.
      'For COMPLETE, put verbatim excerpts supporting every requested output in outputQuotes, using only this strategy’s summary, mechanism, step actions, resources, obligations or kill criteria. Copy claimed totals with their units. Use at most 12 excerpts, grouping outputs in one excerpt where possible. For INCOMPLETE, give the missing or unsupported output in detail and use an empty outputQuotes array.',
    ] : []),
    ...(safeguards.length ? [
      `Explicit safeguard requests: ${safeguards.map(({ id, statement }) => `[${id}] ${statement}`).join(' / ')}.`,
      'For COMPLETE, provide one safeguardChecks entry per listed ID. Quote the action and the observable pass, failure or stop condition from the exact candidate. A quote can serve both fields when it contains both. Explain why the quoted action and check address this request. A schedule, a generic check label or a restatement of the risk does not show how to avoid it. For INCOMPLETE use an empty safeguardChecks array.',
    ] : []),
    ...(reviewDeliverables === 'per-strategy' ? ['Return a separate deliverable review keyed by each strategy id, even when findings is empty.'] : []),
    `Reply exactly: ${reviewDeliverables ? reviewShape : findingsShape}`,
  ].join('\n');
}

export function revisePrompt(
  interp: ObjectiveInterpretation,
  evidence: ObjectiveEvidence[],
  items: {
    strategy: ObjectiveStrategy;
    findings: CritiqueFinding[];
    previously?: string[];
    clearedChecks?: readonly DefectRef[];
    priorRepair?: Pick<RepairIteration, 'fixed' | 'introduced'>;
  }[],
  previouslyUnparsed: readonly string[] = [],
): string {
  const codeChanges = (key: string, defects: readonly DefectRef[] = []) => defects
    .filter((defect) => defect.strategy === key && defect.by === 'CODE')
    .map(({ kind, detail }) => `[${kind}] ${detail}`)
    .join(' / ');
  return [
    ...briefLines(interp, evidence, true),
    '',
    'Revise each strategy below to address its critical findings while preserving its workable approach. ' +
      'CODE marks a defect found by a deterministic check. MODEL marks a finding raised by the critic. ' +
      'For a MODEL finding, check its claim against the exact stated premise and the affected step or figure before changing the plan. ' +
      'Repair actual breaches and preserve work that already complies. Update any mechanism, summary, resources or assumptions affected by the revised steps. ' +
      'Put the missing deliverable in the returned strategy when the owner explicitly requested it. Show the steps or figures that support any requested totals or condition checks. ' +
      'Do not infer a different deadline or claim a check passed without support. ' +
      'If any finding remains unresolved or disputed, explain why in risks, citing the relevant premise and step or figure. ' +
      'Return one complete strategy object per requested key. Keep the strategy fields alongside the key, and retain the original key exactly. Each revision will be checked and critiqued again.',
    ...items.map((i) => {
      const fixed = codeChanges(i.strategy.key, i.priorRepair?.fixed);
      const introduced = codeChanges(i.strategy.key, i.priorRepair?.introduced);
      const justMentioned = new Set(fixed && introduced ? i.priorRepair?.fixed.map(defectKey) : []);
      const cleared = codeChanges(i.strategy.key, i.clearedChecks?.filter((defect) => !justMentioned.has(defectKey(defect))));
      return `- ${i.strategy.key} | ${JSON.stringify(i.strategy)}\n  findings: ${i.findings.map((f) => `[${f.by} ${f.severity} ${f.kind}${f.constraint ? ` ${f.constraint}` : ''}] ${f.detail}`).join(' / ')}` +
        (fixed && introduced ? `\n  Prior repair changed deterministic checks: no longer failed ${fixed}; newly failed ${introduced}. Preserve the correction while resolving the new failure.` : '') +
        (cleared ? `\n  Earlier deterministic failures to avoid: ${cleared}. These details describe earlier failures. Keep these checks passing while repairing the current findings.` : '') +
        (i.previously?.length ? `\n  a previous reading rejected it because: ${i.previously.join(' / ')}` : '') +
        (previouslyUnparsed.includes(i.strategy.key) ? `\n  No parseable revision for key ${i.strategy.key} in the preceding round. Keep its key and include every required field at the top level of the strategy.` : '');
    }),
    `Reply exactly: {"strategies":[{"key":"<the same key>",${strategyShape(interp).slice(1)}]}`,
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

const NO_EXTERNAL_RESEARCH = /^(?:no (?:outside|external) research(?: or actions)?(?: (?:is|are) permitted)?|use no (?:outside|external) research, contacts, or purchases|(?:do not|must not|never) (?:conduct|use) (?:outside|external) research)$/i;

// A conditional clause or a limit on the initial draft is no blanket prohibition.
const forbidsExternalResearch = (intent: string): boolean =>
  intent.replace(/\s+/g, ' ').split(/[.!?]+(?=\s|$)/).some((sentence) => NO_EXTERNAL_RESEARCH.test(sentence.trim()));

/** The research needs a reading's decision leaves: the leading strategy's unsupported assumptions, or — with none leading — the critical unsupported findings. Pure. */
export function objectiveNeeds(interp: ObjectiveInterpretation, judged: JudgedStrategy[], decision: Pick<ObjectiveDecision, 'verdict' | 'chosen'>, ownerIntent = interp.objective): Need[] {
  if (decision.verdict !== 'NEEDS_EVIDENCE') return [];
  if (forbidsExternalResearch(ownerIntent)) return [];
  const lead = judged.find((j) => j.strategy.key === decision.chosen);
  const unknowns = lead ? lead.strategy.assumptions.filter((a) => a.basis === 'ASSUMPTION').map((a) => a.statement) : [];
  if (!lead) {
    const afterConstraintRepair: string[] = [];
    for (const strategy of judged) {
      // An answer alone cannot resolve this strategy's code-confirmed breach.
      // Keep its questions for repair, behind questions without that breach.
      const target = constraintFindings(strategy).some((finding) => finding.by === 'CODE') ? afterConstraintRepair : unknowns;
      for (const finding of strategy.findings) {
        if (finding.severity === 'CRITICAL' && finding.kind === 'UNSUPPORTED_ASSUMPTION') target.push(finding.detail);
      }
    }
    unknowns.push(...afterConstraintRepair);
  }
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
  }
  return out;
}

/**
 * Use each reading's research slots on unresolved questions that have yet to
 * receive a candidate before revisiting questions already delivered. Keep the
 * planner's order within each group and the existing retry policy in sendNeeds.
 */
async function objectiveResearchBatch(projectId: string, graphScope: string, needs: Need[]): Promise<Need[]> {
  const keyed = new Map<string, Need>();
  // sendNeeds has one owner per request key. Count the first such question
  // once even if different long assumptions share its truncated subject.
  for (const need of needs) {
    const key = needKeyOf(graphScope, need);
    if (!keyed.has(key)) keyed.set(key, need);
  }
  if (keyed.size <= OBJECTIVE_ASKS_PER_READ) return [...keyed.values()];
  const keys = [...keyed.keys()];
  const rows = await getDb().all<{ request_key: string }>(
    `SELECT DISTINCT request_key FROM cash_needs
      WHERE project_id = ? AND candidate_id IS NOT NULL AND request_key IN (${keys.map(() => '?').join(', ')})`,
    [projectId, ...keys],
  );
  const asked = new Set(rows.map((row) => row.request_key));
  // A parked candidate is still a delivered question. Only sendNeeds may
  // replace it, under its existing retry limit, when an old question is chosen.
  return [...keys.filter((key) => !asked.has(key)), ...keys.filter((key) => asked.has(key))]
    .slice(0, OBJECTIVE_ASKS_PER_READ)
    .map((key) => keyed.get(key)!);
}

/** The accepted, sourced answers to this goal's questions, as evidence a reading can cite. */
async function objectiveAnswers(goal: Workstream, read: typeof claimsAnsweringScope): Promise<ObjectiveEvidence[]> {
  if (!goal.projectId) return [];
  try {
    const rows = await read(goal.projectId, objectiveScope(goal.id));
    // Source-change propagation invalidates a claim without changing its acceptance record.
    return rows.filter(({ claim }) => !claim.invalidationMetAt).slice(-OBJECTIVE_ANSWERS_MAX).map(({ claim, idea }) => ({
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
  if (!interp.commercial) evidence.push(...casePremises(goal.id, goal.intent));
  const linkedEvidence = links.slice(0, 20).map((link) => ({
    ref: `link:${link.kind}:${link.ref}`,
    text: `${link.relation.toLowerCase()} ${link.kind.toLowerCase()}: ${link.label}`,
  }));
  evidence.push(...linkedEvidence);
  const answers = await objectiveAnswers(goal, read);
  evidence.push(...answers);
  // The mapper projects an unstarted execution window onto the current clock.
  // Its duration is the input until execution anchors a calendar deadline.
  const relativeDeadlineDays = !goal.executionStartedAt && (goal.executionWindowDays ?? 0) > 0
    ? goal.executionWindowDays
    : null;
  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        t: goal.title,
        i: goal.intent,
        o: goal.outcome,
        d: relativeDeadlineDays === null ? goal.dueAt : { daysFromExecutionStart: relativeDeadlineDays },
        p: goal.projectId,
        l: links.map((l) => `${l.kind}:${l.ref}:${l.relation}`).sort(),
        // A link can be corrected in place under its original source reference.
        // Re-read when the bounded evidence the writer sees changes.
        ...(linkedEvidence.length ? { le: linkedEvidence.map(({ ref, text }) => JSON.stringify([ref, text])).sort() } : {}),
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
  if (!interp.commercial || !interp.industry) return { evidence: [], questions: [], note: null };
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

type ConcreteWriter = { readonly servedModel: string; readonly reportedModels: readonly string[] };

interface CallLog {
  strategist: number;
  critic: number;
  reviser: number;
  refused: number;
  duplicate: number;
  errors: string[];
  /** Calls asked again after an availability failure. */
  retries?: number;
  /** Within this reading, which critic route last recovered a timeout or observed writer overlap. */
  preferAlternateCritic?: boolean;
  carriedWriterRoutes?: WriterRoutes;
  /** Set when a resumed reading is created. New writers belong to attempts; they never replace this predecessor receipt. */
  readonly frozenDraftWriter?: ConcreteWriter;
  /** Each attempt, how long it took and how it ended: the record the call ceiling is set from. */
  attempts?: { role: ObjectiveRole; ms: number; outcome: 'ANSWERED' | 'REFUSED' | 'FAILED'; requestedModel?: string; servedModel?: string; reportedModels?: string[]; refusalCategory?: AnswerRefusal; completion?: CompletionMetadata }[];
}

function newObjectiveCallLog(frozenDraftWriter?: ConcreteWriter): CallLog {
  return { strategist: 0, critic: 0, reviser: 0, refused: 0, duplicate: 0, errors: [], retries: 0, attempts: [],
    ...(frozenDraftWriter ? { frozenDraftWriter } : {}) };
}

/** Later writers in a resumed reading must also report the concrete model that produced their draft. */
function concreteWriter(attempt: NonNullable<CallLog['attempts']>[number]): ConcreteWriter | null {
  const servedModel = attempt.servedModel;
  const reportedModels = (Array.isArray(attempt.reportedModels) ? attempt.reportedModels : [])
    .map(concreteReportedModel).filter((name) => name !== undefined);
  return typeof servedModel === 'string' && servedModel.trim() && reportedModels.length ? { servedModel, reportedModels } : null;
}

function answeredWriters(log: CallLog) {
  return (log.attempts ?? []).filter(({ role, outcome }) => role !== 'CRITIC' && outcome === 'ANSWERED');
}

/** Whole-reading exclusion, including the writer routes behind carried candidates. */
function writerRoutesFrom(attempts: unknown, carried: unknown): WriterRoutes {
  const inherited = (carried ?? {}) as Partial<WriterRoutes>;
  const labels = new Set(Array.isArray(inherited.labels) ? inherited.labels.filter((label) => typeof label === 'string' && !!label.trim()) : []);
  const reportedModels = new Set(Array.isArray(inherited.reportedModels)
    ? inherited.reportedModels.map(concreteReportedModel).filter((name) => name !== undefined) : []);
  let incomplete = inherited.incomplete === true;
  for (const attempt of Array.isArray(attempts) ? attempts : []) {
    if ((attempt?.role !== 'STRATEGIST' && attempt?.role !== 'REVISER') || attempt?.outcome !== 'ANSWERED') continue;
    if (typeof attempt.servedModel === 'string' && attempt.servedModel.trim()) labels.add(attempt.servedModel);
    else incomplete = true;
    for (const name of Array.isArray(attempt.reportedModels) ? attempt.reportedModels : []) {
      const model = concreteReportedModel(name);
      if (model) reportedModels.add(model);
    }
  }
  return {
    labels: [...labels], incomplete: incomplete || labels.size === 0,
    ...(reportedModels.size ? { reportedModels: [...reportedModels] } : {}),
  };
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
  accept: (answer: string, onRefused: (category: FormatRefusal) => void) => T | null,
  retryNoProgress?: (value: T) => string | null,
  initialFormatRetry?: string,
): Promise<{ ok: true; value: T } | { ok: false; unavailable: ModelUnavailable }> {
  let reason = 'the reading spent its budget before the call';
  let attempts = 0;
  let noProgress: { value: T; retryHint: string } | null = null;
  let firstCriticFailure: { route: string; overlappingWriterModels?: string[] } | undefined;
  const preferAlternateCritic = log.preferAlternateCritic ?? false;
  let formatRetry = initialFormatRetry;
  for (let attempt = 0; attempt < OBJECTIVE_CALL_ATTEMPTS; attempt++) {
    const left = deadline - Date.now();
    if (left < (attempt === 0 ? 1 : OBJECTIVE_RETRY_MIN_MS)) break;
    if (attempt > 0) log.retries = (log.retries ?? 0) + 1;
    attempts += 1;
    if (role === 'STRATEGIST') log.strategist += 1;
    else if (role === 'CRITIC') log.critic += 1;
    else log.reviser += 1;
    const started = Date.now();
    let requestedModel: string | undefined;
    let servedModel: string | undefined;
    let reportedModels: string[] = [];
    let completion: CompletionMetadata | undefined;
    const record = (outcome: 'ANSWERED' | 'REFUSED' | 'FAILED', refusalCategory?: AnswerRefusal) =>
      (log.attempts ??= []).push({
        role, ms: Date.now() - started, outcome, requestedModel, servedModel,
        ...(reportedModels.length ? { reportedModels } : {}), ...(refusalCategory ? { refusalCategory } : {}),
        ...(completion ? { completion } : {}),
      });
    let answer: string;
    try {
      const retryHint = noProgress?.retryHint ?? formatRetry;
      answer = await model(role, system, retryHint ? `${prompt}\n${retryHint}` : prompt, {
        timeoutMs: Math.min(OBJECTIVE_CALL_TIMEOUT_MS, left),
        retry: attempt > 0,
        preferAlternateCritic,
        ...(role === 'CRITIC' ? {
          writerRoutes: writerRoutesFrom(log.attempts, log.carriedWriterRoutes),
          onCompletionMetadata: (metadata: CompletionMetadata) => { completion = metadata; },
        } : {}),
        onRequested: (name) => { requestedModel = name; },
        onServed: (name) => { servedModel = name; },
        onReportedModels: (names) => { reportedModels = names.map(concreteReportedModel).filter((name) => name !== undefined); },
      });
      if (role === 'CRITIC' && log.frozenDraftWriter) {
        // Every repair goes through ask. Its answered writer receipt joins the existing exclusion set;
        // the frozen writer still names the predecessor, including when a later repair is rejected.
        const writers = writerRoutesFrom(log.attempts, log.carriedWriterRoutes);
        if (!servedModel || !reportedModels.length || writers.incomplete ||
            !answeredWriters(log).every(concreteWriter) || writers.labels.includes(servedModel) ||
            reportedModels.some((name) => writers.reportedModels?.includes(name))) {
          throw new Error('independent critique unavailable: concrete critic and resumed writer identities are not distinct and complete');
        }
      }
    } catch (error) {
      record('FAILED');
      reason = String((error as Error)?.message ?? error).slice(0, 160);
      if (role === 'CRITIC' && attempt === 0 && requestedModel) {
        const writerModels = writerRoutesFrom(log.attempts, log.carriedWriterRoutes).reportedModels;
        const overlap = writerModels?.some((name) => reportedModels.includes(name));
        if (overlap || (error as Error)?.name === 'TimeoutError' || /\b(timed out|timeout)\b/i.test(reason)) {
          firstCriticFailure = { route: requestedModel, overlappingWriterModels: overlap ? writerModels : undefined };
        }
      }
      log.errors.push(`${role}: ${reason}`);
      continue;
    }
    let refusalCategory: FormatRefusal | undefined;
    const value = accept(answer, (category) => { refusalCategory = category; });
    if (value !== null) {
      const retryHint = retryNoProgress?.(value);
      if (retryHint) {
        noProgress = { value, retryHint };
        record('REFUSED', 'NO_ACTIONABLE_REVISIONS');
        continue;
      }
      record('ANSWERED');
      // A usable alternate after an observed identity overlap needs its own
      // non-overlapping report to become the next round's first choice.
      const writerModels = firstCriticFailure?.overlappingWriterModels;
      if (firstCriticFailure && requestedModel && requestedModel !== firstCriticFailure.route && servedModel === requestedModel &&
          (!writerModels || (reportedModels.length > 0 && !reportedModels.some((name) => writerModels.includes(name))))) {
        log.preferAlternateCritic = !preferAlternateCritic;
      }
      return { ok: true, value };
    }
    record('REFUSED', refusalCategory);
    if (attempt === 0 && refusalCategory) {
      if (role === 'CRITIC' && refusalCategory !== 'NO_STRATEGIES_ARRAY') {
        formatRetry = criticFormatRetry(refusalCategory);
      } else if (role === 'REVISER' && refusalCategory !== 'NO_FINDINGS_ARRAY') {
        formatRetry = `The previous revision ${FORMAT_REFUSAL_DETAIL[refusalCategory]}. Return one JSON object matching the response format above. Include the strategies array with complete revisions using the original keys.`;
      }
    }
    reason = 'answer refused (off-shape)';
    log.errors.push(`${role}: ${reason}`);
  }
  // A shaped revision reply with no applicable changes is still a no-progress
  // round if the bounded retry cannot improve it. Keep the last judged plans.
  if (noProgress) return { ok: true, value: noProgress.value };
  return { ok: false, unavailable: { role, attempts, reason } };
}

const unavailableText = (u: ModelUnavailable, stage: string): string =>
  `${u.role} unavailable on ${stage} after ${u.attempts} attempt${u.attempts === 1 ? '' : 's'} (${u.reason})`;

interface DeliverableReviewBasis {
  candidateDigest: string;
  evidenceDigest: string;
  critic: { ms: number; requestedModel?: string; servedModel?: string; reportedModels?: string[] };
  writerRoutes: WriterRoutes;
  /** Null when the records cannot establish distinct reported model identities. */
  modelIdentityDistinct: boolean | null;
}

interface SafeguardCheck {
  constraint: string;
  actionQuote: string;
  checkQuote: string;
  reason: string;
}

interface DeliverableReview {
  verdict: 'COMPLETE' | 'INCOMPLETE';
  detail: string;
  outputQuotes?: string[];
  safeguardChecks?: SafeguardCheck[];
  basis?: DeliverableReviewBasis;
}

/** Record the accepted critique call without retaining the prompt or response body. */
function deliverableReviewBasis(
  log: CallLog,
  interp: ObjectiveInterpretation,
  evidence: ObjectiveEvidence[],
): Omit<DeliverableReviewBasis, 'candidateDigest'> | null {
  const attempts = log.attempts ?? [];
  const critic = attempts.at(-1);
  if (critic?.role !== 'CRITIC' || critic.outcome !== 'ANSWERED') return null;
  const { ms, requestedModel, servedModel, reportedModels } = critic;
  const writerRoutes = writerRoutesFrom(attempts, log.carriedWriterRoutes);
  const writers = answeredWriters(log);
  const sharedModel = reportedModels?.some((name) => writerRoutes.reportedModels?.includes(name));
  // Carried records retain the union of reported identities, but cannot tell
  // us whether each individual writer attempt reported a concrete model.
  const identitiesKnown = !!servedModel && !writerRoutes.labels.includes(servedModel) && !writerRoutes.incomplete &&
    !!reportedModels?.length && (log.frozenDraftWriter
      ? writers.every(concreteWriter)
      : !log.carriedWriterRoutes && writers.length > 0 && writers.every((writer) => !!writer.reportedModels?.length));
  return {
    evidenceDigest: groundingSignature(briefLines(interp, evidence).join('\n')),
    critic: { ms, requestedModel, servedModel, reportedModels },
    writerRoutes,
    modelIdentityDistinct: sharedModel ? false : identitiesKnown ? true : null,
  };
}

/** Match the words in this candidate. Their correctness still belongs to the independent review and structural checks. */
function candidateOutputQuotes(strategy: ObjectiveStrategy, raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 12) return null;
  const fields = [
    strategy.summary, strategy.mechanism, ...strategy.steps.map((step) => step.action),
    ...strategy.resources, ...(strategy.obligations ?? []), ...strategy.killCriteria,
  ];
  return raw.every((quote): quote is string => typeof quote === 'string' && quote.length <= 600 &&
    /[\p{L}\p{N}]/u.test(quote) && fields.some((field) => field.includes(quote))) ? raw : null;
}

/** Check the receipt's coverage and exact quotations. The critic still judges what they show. */
function candidateSafeguardChecks(
  strategy: ObjectiveStrategy, anchors: readonly ObjectiveConstraint[], raw: unknown,
): SafeguardCheck[] | null {
  if (!Array.isArray(raw) || raw.length !== anchors.length) return null;
  const checks: SafeguardCheck[] = [];
  for (const { id } of anchors) {
    const check = raw.find((entry) => entry?.constraint === id);
    const quotes = candidateOutputQuotes(strategy, [check?.actionQuote, check?.checkQuote]);
    const reason = str(check?.reason, 600);
    if (!quotes || !reason) return null;
    checks.push({ constraint: id, actionQuote: quotes[0]!, checkQuote: quotes[1]!, reason });
  }
  return checks;
}

/** Critique strategies: the model's findings plus code's, or why the critic could not be had. */
async function critique(
  model: ObjectiveModel,
  log: CallLog,
  deadline: number,
  interp: ObjectiveInterpretation,
  evidence: ObjectiveEvidence[],
  strategies: ObjectiveStrategy[],
  requireDeliverableReview: boolean | 'per-strategy' = false,
  previousRefusal?: CritiqueRefusal,
): Promise<{ ok: true; findings: Map<string, CritiqueFinding[]>; refuted: Map<string, RefutedFinding[]>; deliverableReviews: Map<string, DeliverableReview> } | { ok: false; unavailable: ModelUnavailable }> {
  const keys = new Set(strategies.map((s) => s.key));
  const ids = new Set(interp.constraints.map((c) => c.id));
  const prompt = critiquePrompt(interp, evidence, strategies, requireDeliverableReview);
  const safeguards = requireDeliverableReview ? safeguardOutputAnchors(interp) : [];
  const answer = await ask(model, log, deadline, 'CRITIC', CRITIC, prompt,
    (text, onRefused) => {
      const parsed = parseCritique(text, keys, ids, onRefused);
      if (!parsed) return null;
      const deliverableReviews = new Map<string, DeliverableReview>();
      const body = requireDeliverableReview && parsed.refused === 0 ? jsonBody(text) : null;
      const reviews = body?.['deliverableReviews'] as Record<string, unknown> | undefined;
      for (const strategy of strategies) {
        const key = strategy.key;
        const review = (requireDeliverableReview === 'per-strategy' ? reviews?.[key] : body?.['deliverableReview']) as Partial<DeliverableReview> | undefined;
        const verdict = review?.verdict;
        const detail = str(review?.detail, 600);
        if (verdict === 'COMPLETE') {
          const outputQuotes = candidateOutputQuotes(strategy, review?.outputQuotes);
          const safeguardChecks = safeguards.length
            ? candidateSafeguardChecks(strategy, safeguards, review?.safeguardChecks)
            : [];
          if (!detail || !outputQuotes) {
            deliverableReviews.set(key, { verdict: 'INCOMPLETE', detail: 'The independent critique did not quote the requested outputs from this exact candidate.' });
          } else if (!safeguardChecks) {
            deliverableReviews.set(key, { verdict: 'INCOMPLETE', detail: `The independent critique did not ground each requested safeguard action and check in this exact candidate: ${safeguards.map(({ statement }) => statement).join(' / ')}.` });
          } else {
            deliverableReviews.set(key, { verdict, detail, outputQuotes, ...(safeguardChecks.length ? { safeguardChecks } : {}) });
          }
        } else if (verdict === 'INCOMPLETE' && detail) {
          deliverableReviews.set(key, { verdict, detail });
        }
      }
      return { ...parsed, deliverableReviews };
    }, undefined, previousRefusal ? criticFormatRetry(previousRefusal) : undefined);
  if (!answer.ok) return answer;
  log.refused += answer.value.refused;
  const out = new Map<string, CritiqueFinding[]>();
  const refuted = new Map<string, RefutedFinding[]>();
  const basis = [...answer.value.deliverableReviews.values()].some((review) => review.verdict === 'COMPLETE')
    ? deliverableReviewBasis(log, interp, evidence)
    : null;
  for (const s of strategies) {
    const review = answer.value.deliverableReviews.get(s.key);
    if (basis && review?.verdict === 'COMPLETE') {
      review.basis = { ...basis, candidateDigest: groundingSignature(s) };
    }
    const code = codeFindings(s, interp);
    const checked = verifyModelFindings(s, interp, answer.value.findings.filter((f) => f.strategy === s.key), code);
    out.set(s.key, [...code, ...checked.kept]);
    refuted.set(s.key, checked.refuted);
  }
  return { ok: true, findings: out, refuted, deliverableReviews: answer.value.deliverableReviews };
}

const critical = (findings: CritiqueFinding[]) => findings.filter((f) => f.severity === 'CRITICAL');

/** Code's own finding that a strategy fails on its money: a loss on each sale, or a payout or target its figures do not reach. */
const economicFailure = (j: JudgedStrategy): CritiqueFinding | null =>
  j.findings.find((f) => f.by === 'CODE' && f.severity === 'CRITICAL' && (f.kind === 'LOSS_MAKING' || f.check === 'ARITHMETIC')) ?? null;

export function restructurePrompt(interp: ObjectiveInterpretation, evidence: ObjectiveEvidence[], failed: JudgedStrategy[]): string {
  return [
    ...briefLines(interp, evidence),
    '',
    'Every strategy so far fails on its own economics, as code computed from its figures:',
    ...failed.map((j) => `- ${j.strategy.name} (${j.strategy.mechanism}): ${economicFailure(j)?.detail ?? j.rejectedBecause[0] ?? 'rejected'}`),
    'Give 1 to 2 strategies whose MONEY FLOWS DIFFERENTLY, so those defects cannot apply — for example the buyer pays a deposit before any supplier is paid, ' +
      'or the supplier pays the owner a commission on a sale it fulfils, or the owner is paid a fee per introduction. Not the same mechanism with other numbers.',
    'Give each its full economics: price, volume within the deadline, what one sale costs, every cost line and the payout. Leave a link null when you do not know it.',
    `Reply exactly: {"strategies":[${STRATEGY_SHAPE}]}`,
  ].join('\n');
}

/*
 * Independent evaluation, 2026-12-05 (N12, wst_c5fd): all five strategies for "$1,500 in 14 days by brokering or
 * reselling, ≤ $200 before the first customer pays" failed on their own economics, and the reading ended there, though
 * a brokering objective of that size is attainable (a deposit-funded broker, a supplier-paid commission). When every
 * strategy is rejected and each on code's own economic finding, the strategist is asked once for one or two strategies
 * with a different money flow; they are critiqued like any other (code and the critic, re-checked), not revised, and
 * judged beside the rest. This is one more call of the existing roles, inside the reading's budget; when it cannot be
 * had the verdict stands on what was judged and says so.
 */
async function restructureRound(
  model: ObjectiveModel,
  log: CallLog,
  deadline: number,
  interp: ObjectiveInterpretation,
  evidence: ObjectiveEvidence[],
  sources: StrategySources,
  judged: JudgedStrategy[],
  rounds: { round: number; findings: CritiqueFinding[]; refuted: RefutedFinding[] }[],
): Promise<{ asked: true; proposed: number; judged: string[]; survived: string[]; unavailable: string | null } | null> {
  if (!interp.commercial || judged.length === 0 || judged.some((j) => j.status === 'SURVIVED') || !judged.every((j) => economicFailure(j) !== null)) return null;
  const answer = await ask(model, log, deadline, 'STRATEGIST', STRATEGIST, restructurePrompt(interp, evidence, judged), (text) => (text.trim() ? text : null));
  if (!answer.ok) return { asked: true, proposed: 0, judged: [], survived: [], unavailable: unavailableText(answer.unavailable, 'the restructure') };
  const parsed = parseStrategies(answer.value, sources, judged.flatMap((j) => (j.original ? [j.original, j.strategy] : [j.strategy])));
  log.refused += parsed.refused;
  log.duplicate += parsed.duplicate;
  const fresh = parsed.strategies.slice(0, 2).map((s, i) => ({ ...s, key: `S${judged.length + i + 1}` }));
  if (!fresh.length) return { asked: true, proposed: parsed.proposed, judged: [], survived: [], unavailable: null };
  const checked = await critique(model, log, deadline, interp, evidence, fresh);
  if (!checked.ok) return { asked: true, proposed: parsed.proposed, judged: [], survived: [], unavailable: unavailableText(checked.unavailable, 'the restructure critique') };
  rounds.push({ round: rounds.length + 1, findings: [...checked.findings.values()].flat(), refuted: [...checked.refuted.values()].flat() });
  for (const s of fresh) {
    const findings = checked.findings.get(s.key) ?? [];
    const still = critical(findings);
    judged.push({
      strategy: s,
      original: null,
      status: still.length ? 'REJECTED' : 'SURVIVED',
      findings,
      rejectedBecause: still.map((f) => `[${f.kind}${f.constraint ? ` ${f.constraint}` : ''}] ${f.detail} (restructure, not revised)`),
      refuted: checked.refuted.get(s.key) ?? [],
    });
  }
  return { asked: true, proposed: parsed.proposed, judged: fresh.map((s) => s.key), survived: fresh.filter((s) => judged.find((j) => j.strategy.key === s.key)?.status === 'SURVIVED').map((s) => s.key), unavailable: null };
}

// ---------------------------------------------------------------------------
// The repair loop
// ---------------------------------------------------------------------------

/*
 * Owner priority, 2026-12-05 (production audit of this file): after the strategist, the critic and ONE reviser pass,
 * every strategy still critical was rejected and nothing rebuilt it; a revision that failed to parse was a rejection;
 * and every reading started from nothing. Now the revise → re-critique steps are a loop over the confirmed critical
 * findings (those `verifyModelFindings` and code's own checks stand behind): it goes on while a round fixes something,
 * stops after OBJECTIVE_REPAIR_STALL_ROUNDS consecutive rounds that fix nothing, after OBJECTIVE_MAX_REPAIR_ROUNDS, or
 * when the reading's budget (#1664) has no room for another call. A revision that does not parse is asked for again in
 * the next round, never a rejection. Each round records the defects found, fixed (present in the round before, gone in
 * this one) and introduced (new in this one). A new reading starts from what the last one rejected, with why, and
 * records the same diff across readings; a reading that ends with confirmed critical findings is due again after
 * OBJECTIVE_DEGRADED_RETRY_MS (`repairDue`), so Brain re-enters the loop itself.
 */
export const OBJECTIVE_REPAIR_STALL_ROUNDS = 2;
export const OBJECTIVE_MAX_REPAIR_ROUNDS = 6;

/** One confirmed critical defect, as the repair record keeps it. */
export interface DefectRef {
  strategy: string;
  by: 'MODEL' | 'CODE';
  kind: FindingKind;
  check: StructuralCheck | null;
  constraint: string | null;
  detail: string;
}

export interface RepairIteration {
  round: number;
  /** Wall time for this round, including model retries and local checks. */
  elapsedMs?: number;
  revisionMs?: number;
  critiqueMs?: number;
  /** Strategies whose revision was critiqued in this round. */
  revised: string[];
  /** Strategies whose revision did not parse: asked for again, not rejected. */
  unparsed: string[];
  found: DefectRef[];
  fixed: DefectRef[];
  introduced: DefectRef[];
  /** Why the loop ended after this round, on the last one. */
  stopped?: 'NO_CRITICAL' | 'NO_PROGRESS' | 'MAX_ROUNDS' | 'BUDGET' | 'GROUNDING_RESERVED';
}

const defectRef = (f: CritiqueFinding, strategy = f.strategy): DefectRef => ({ strategy, by: f.by, kind: f.kind, check: f.check ?? null, constraint: f.constraint, detail: f.detail });
/** A defect's identity across rounds: the same kind of defect on the same strategy; code's figures may change with the revision, its wording does not. */
const defectKey = (d: DefectRef): string => [d.strategy, d.by, d.kind, d.check ?? '', d.constraint ?? '', d.by === 'CODE' ? d.detail.replace(/[-−$\d,.–]+/g, '#').slice(0, 90) : ''].join('|');
const confirmedDefects = (judged: JudgedStrategy[]): DefectRef[] => judged.flatMap((j) => critical(j.findings).map((f) => defectRef(f, j.strategy.key)));

function leadingClosedCaseCandidate(interp: ObjectiveInterpretation, judged: JudgedStrategy[]): JudgedStrategy | undefined {
  const clean = judged.filter((item) => critical(item.findings).length === 0);
  const decision = decideObjective(interp, clean);
  return decision.verdict === 'NEEDS_EVIDENCE' ? clean.find((item) => item.strategy.key === decision.chosen) : undefined;
}

/** Pure: what `after` fixed and introduced against `before`. */
export function defectDiff(before: DefectRef[], after: DefectRef[]): { fixed: DefectRef[]; introduced: DefectRef[] } {
  const was = new Set(before.map(defectKey));
  const is = new Set(after.map(defectKey));
  return { fixed: before.filter((d) => !is.has(defectKey(d))), introduced: after.filter((d) => !was.has(defectKey(d))) };
}

/** Use the existing deterministic defect identity, never paraphrased critic findings. */
function clearedCodeChecks(strategy: string, iterations: readonly RepairIteration[]): DefectRef[] {
  const seen = new Set(iterations.at(-1)?.found.map(defectKey));
  const cleared: DefectRef[] = [];
  for (const { fixed } of [...iterations].reverse()) {
    for (const defect of fixed) {
      if (defect.strategy !== strategy || defect.by !== 'CODE') continue;
      const key = defectKey(defect);
      if (seen.has(key)) continue;
      seen.add(key);
      cleared.push(defect);
      if (cleared.length === OBJECTIVE_MAX_REPAIR_ROUNDS) return cleared;
    }
  }
  return cleared;
}

type RepairOutcome =
  | { ok: true; iterations: RepairIteration[] }
  | { ok: false; stage: 'revision' | 're-critique'; unavailable: ModelUnavailable; pending: string[]; iterations: RepairIteration[]; failedRound: Pick<RepairIteration, 'round' | 'elapsedMs' | 'revisionMs' | 'critiqueMs'> };

async function repairLoop(
  model: ObjectiveModel,
  log: CallLog,
  deadline: number,
  interp: ObjectiveInterpretation,
  evidence: ObjectiveEvidence[],
  sources: StrategySources,
  judged: JudgedStrategy[],
  rounds: { round: number; findings: CritiqueFinding[]; refuted: RefutedFinding[] }[],
  previously: ReadonlyMap<string, string[]>,
  initialTiming: Pick<RepairIteration, 'elapsedMs' | 'critiqueMs'>,
  closedCase: boolean,
  resumedIterations?: RepairIteration[],
): Promise<RepairOutcome> {
  const iterations: RepairIteration[] = resumedIterations ?? [{ round: 1, ...initialTiming, revised: [], unparsed: [], found: confirmedDefects(judged), fixed: [], introduced: [] }];
  let round = iterations.at(-1)!.round;
  const lastRound = new Map(judged.map((j) => [j.strategy.key, round]));
  const label = (key: string) => (lastRound.get(key) === 1 ? 'first critique' : `critique round ${lastRound.get(key)}`);
  // Rejected on its own confirmed defects from the last critique it had — never on an outage or a refused answer.
  const rejectOnLast = (j: JudgedStrategy) => {
    j.status = 'REJECTED';
    j.rejectedBecause = critical(j.findings).map((f) => `[${f.kind}${f.constraint ? ` ${f.constraint}` : ''}] ${f.detail} (${f.by === 'CODE' ? 'code' : 'critic'}, ${label(j.strategy.key)})`);
  };
  let stalled = 0;
  for (let i = iterations.length - 1; i > 0 && iterations[i]!.fixed.length === 0; i--) stalled += 1;
  let stopped: RepairIteration['stopped'] = 'NO_CRITICAL';
  for (;;) {
    const toRevise = judged.filter((j) => critical(j.findings).length > 0);
    if (!toRevise.length) {
      stopped = 'NO_CRITICAL';
      break;
    }
    if (stalled >= OBJECTIVE_REPAIR_STALL_ROUNDS) {
      stopped = 'NO_PROGRESS';
      break;
    }
    if (round >= OBJECTIVE_MAX_REPAIR_ROUNDS) {
      stopped = 'MAX_ROUNDS';
      break;
    }
    // The first revision is always asked (an outage there degrades the reading); a later one only with room for it.
    if (round > 1 && deadline - Date.now() < OBJECTIVE_RETRY_MIN_MS) {
      stopped = 'BUDGET';
      break;
    }
    // Preserve the earlier structural repair rounds. Spend only the last round
    // on the already clean leader when its independent review names a remaining deliverable.
    if (closedCase && interp.successMeasure && round === OBJECTIVE_MAX_REPAIR_ROUNDS - 1 && deadline - Date.now() >= 2 * OBJECTIVE_RETRY_MIN_MS &&
        leadingClosedCaseCandidate(interp, judged)?.deliverableReview?.verdict === 'INCOMPLETE') {
      stopped = 'GROUNDING_RESERVED';
      break;
    }
    round += 1;
    const started = performance.now();
    // Earlier replies can still be repaired in another round. Reserve the
    // remaining attempt for a reply that would otherwise end this reading.
    const lastRepairChance = round === OBJECTIVE_MAX_REPAIR_ROUNDS || stalled + 1 >= OBJECTIVE_REPAIR_STALL_ROUNDS;
    const priorIteration = iterations[iterations.length - 1]!;
    const answer = await ask(
      model,
      log,
      deadline,
      'REVISER',
      STRATEGIST,
      revisePrompt(
        interp,
        evidence,
        toRevise.map((j) => ({
          strategy: j.strategy,
          findings: critical(j.findings),
          previously: previously.get(j.strategy.key),
          clearedChecks: clearedCodeChecks(j.strategy.key, iterations),
          // An unparsed reply leaves this strategy and its last checked changes intact.
          priorRepair: iterations.findLast((iteration) => iteration.revised.includes(j.strategy.key)),
        })),
        priorIteration.unparsed,
      ),
      (text, onRefused) => {
        const body = jsonBody(text);
        if (!body) {
          onRefused(text.trim() ? 'INVALID_JSON_OBJECT' : 'EMPTY_ANSWER');
          return null;
        }
        const strategies = body['strategies'];
        if (!Array.isArray(strategies)) {
          onRefused('NO_STRATEGIES_ARRAY');
          return null;
        }
        const parsed = new Map<string, ObjectiveStrategy>();
        let refused = 0;
        for (const { strategy } of toRevise) {
          const raw = strategies.find((one) => str((one as Record<string, unknown> | null)?.['key'], 20) === strategy.key);
          const revision = raw ? parseStrategy(raw, sources, strategy.key, ordinalSchedule(interp)) : null;
          if (revision) parsed.set(strategy.key, revision);
          else if (raw) refused += 1;
        }
        return { parsed, refused };
      },
      ({ parsed }) => !lastRepairChance || parsed.size ? null :
        `No parseable revision in the preceding attempt. Return a complete top-level strategy object for each original key: ${toRevise.map(({ strategy }) => strategy.key).join(', ')}.`,
    );
    if (!answer.ok) {
      for (const j of toRevise) rejectOnLast(j);
      const revisionMs = Math.round(performance.now() - started);
      return { ok: false, stage: 'revision', unavailable: answer.unavailable, pending: [], iterations, failedRound: { round, elapsedMs: revisionMs, revisionMs } };
    }
    const revised: ObjectiveStrategy[] = [];
    const unparsed: string[] = [];
    const before = new Map<string, ObjectiveStrategy>();
    log.refused += answer.value.refused;
    for (const j of toRevise) {
      const parsed = answer.value.parsed.get(j.strategy.key);
      if (!parsed) {
        unparsed.push(j.strategy.key);
        continue;
      }
      before.set(j.strategy.key, j.strategy);
      j.original ??= j.strategy;
      j.strategy = parsed;
      revised.push(parsed);
    }
    const revisionMs = Math.round(performance.now() - started);
    let critiqueMs: number | undefined;
    if (revised.length) {
      const critiqueStarted = performance.now();
      const next = await critique(model, log, deadline, interp, evidence, revised, closedCase && 'per-strategy');
      critiqueMs = Math.round(performance.now() - critiqueStarted);
      if (!next.ok) {
        // The revisions were never judged: each strategy stands as it was last critiqued, rejected on its own defects.
        for (const j of toRevise) {
          const was = before.get(j.strategy.key);
          if (was) {
            j.uncritiquedRevision = j.strategy;
            j.strategy = was;
            if (j.original === was) j.original = null;
          }
          rejectOnLast(j);
        }
        return { ok: false, stage: 're-critique', unavailable: next.unavailable, pending: [...before.keys()], iterations, failedRound: { round, elapsedMs: Math.round(performance.now() - started), revisionMs, critiqueMs } };
      }
      rounds.push({ round, findings: [...next.findings.values()].flat(), refuted: [...next.refuted.values()].flat() });
      for (const j of judged) {
        if (!before.has(j.strategy.key)) continue;
        j.findings = next.findings.get(j.strategy.key) ?? [];
        j.refuted = next.refuted.get(j.strategy.key) ?? [];
        if (closedCase) j.deliverableReview = next.deliverableReviews.get(j.strategy.key) ?? null;
        lastRound.set(j.strategy.key, round);
      }
    }
    const found = confirmedDefects(judged);
    const diff = defectDiff(iterations[iterations.length - 1]!.found, found);
    iterations.push({ round, elapsedMs: Math.round(performance.now() - started), revisionMs, critiqueMs, revised: [...before.keys()], unparsed, found, ...diff });
    stalled = diff.fixed.length ? 0 : stalled + 1;
  }
  iterations[iterations.length - 1]!.stopped = stopped;
  for (const j of judged) if (critical(j.findings).length) rejectOnLast(j);
  return { ok: true, iterations };
}

/** One optional completion pass for an independently reviewed, structurally clean closed-case candidate. */
async function groundClosedCase(
  model: ObjectiveModel,
  log: CallLog,
  deadline: number,
  interp: ObjectiveInterpretation,
  evidence: ObjectiveEvidence[],
  sources: StrategySources,
  judged: JudgedStrategy[],
  rounds: { round: number; findings: CritiqueFinding[]; refuted: RefutedFinding[] }[],
  iterations: RepairIteration[],
) {
  const last = iterations[iterations.length - 1];
  if (!last) return null;
  const reserved = last.stopped === 'GROUNDING_RESERVED';
  if ((!reserved && last.stopped !== 'NO_CRITICAL') || last.round >= OBJECTIVE_MAX_REPAIR_ROUNDS ||
      (!reserved && deadline - Date.now() < 2 * OBJECTIVE_RETRY_MIN_MS)) return null;

  const leading = leadingClosedCaseCandidate(interp, judged);
  if (!leading) return null;
  const unsupported = assumptionShare(leading.strategy) > MAX_UNSUPPORTED_SHARE;
  const incomplete = leading.deliverableReview?.verdict === 'INCOMPLETE' ? leading.deliverableReview.detail : null;
  if (!unsupported && !incomplete) return null;

  const original = leading.strategy;
  const round = last.round + 1;
  const started = performance.now();
  const prompt = [
    ...briefLines(interp, evidence),
    'Complete the documentation for this independently judged closed-case candidate. The code preserves its steps, mechanism, resources, and time and cost fields.',
    'Give a non-empty summary and an obligations array. Document the requested totals and condition checks in those fields, citing the supporting steps or figures. Do not claim a check passed without support.',
    ...(unsupported ? ['Re-ground the strategy using only relevant exact GIVEN premises and their refs. Show any derived checks in the requested outputs and explain their premises. Do not hide an unsupported condition the steps rely on. The independent reviewer will check the unchanged steps against the supplied facts.'] : []),
    ...(incomplete ? ['Resolve these missing deliverables from the independent critique: ' + JSON.stringify(incomplete)] : []),
    `- ${original.key} | ${JSON.stringify(original)}`,
    `Reply exactly: {"completion":{"key":"${original.key}","summary":"<summary>","obligations":["<condition or total>"]${unsupported ? ',"assumptions":[{"statement":"<exact premise>","basis":"GIVEN","source":"<premise ref>"}]' : ''}}}`,
  ].join('\n');
  const system = 'Document the requested outputs of the supplied plan. Preserve its executable work and do not invent facts. Answer only with a JSON object.';
  const written = await ask(model, log, deadline, 'REVISER', system, prompt,
    (text) => parseGroundingReply(text, original, sources, ordinalSchedule(interp), unsupported));
  const revisionMs = Math.round(performance.now() - started);
  const record = (outcome: string, critiqueMs?: number, review?: DeliverableReview | null) => {
    const elapsedMs = Math.round(performance.now() - started);
    if (reserved && outcome !== 'ACCEPTED') {
      delete last.stopped;
      iterations.push({ round, elapsedMs, revisionMs, critiqueMs, revised: [], unparsed: [],
        found: confirmedDefects(judged), fixed: [], introduced: [], stopped: 'MAX_ROUNDS' });
    }
    return {
      round, strategy: original.key, outcome, elapsedMs, revisionMs,
      ...(critiqueMs !== undefined ? { critiqueMs } : {}),
      ...(incomplete ? { missingDeliverables: incomplete } : {}),
      ...(review ? { review } : {}),
    };
  };
  if (!written.ok) return {
    ...record('REVISION_UNAVAILABLE'),
    pendingRevision: { inputSignature: groundingSignature(interp, evidence), originalSignature: groundingSignature(original) },
  };

  const revised = groundedDraft(original, written.value, unsupported);
  if (!revised) return record('REWRITE_NOT_ACCEPTED');
  const critiqueStarted = performance.now();
  const checked = await reviewGroundedDraft(model, log, deadline, interp, evidence, judged, leading, revised);
  const critiqueMs = Math.round(performance.now() - critiqueStarted);
  if (checked.outcome === 'CRITIQUE_UNAVAILABLE') return {
    ...record(checked.outcome, critiqueMs),
    pending: { revised, inputSignature: groundingSignature(interp, evidence), originalSignature: groundingSignature(original) },
  };
  if (checked.outcome === 'REVIEW_NOT_ACCEPTED') return {
    ...record(checked.outcome, critiqueMs, checked.review), rejectedDraft: checked.rejectedDraft,
  };
  const { proposal, findings, refuted, review } = checked;
  proposal.original ??= original;
  Object.assign(leading, proposal);
  rounds.push({ round, findings, refuted });
  delete last.stopped;
  const remaining = confirmedDefects(judged);
  iterations.push({ round, elapsedMs: Math.round(performance.now() - started), revisionMs, critiqueMs,
    revised: [revised.key], unparsed: [], found: remaining, fixed: [], introduced: [],
    stopped: remaining.length ? 'MAX_ROUNDS' : 'NO_CRITICAL' });
  return record('ACCEPTED', critiqueMs, review);
}


function parseGroundingReply(
  text: string, original: ObjectiveStrategy, sources: StrategySources, allowOrdinal: boolean, unsupported: boolean,
): ObjectiveStrategy | null {
  const body = jsonBody(text);
  if (!body) return null;
  if (!('completion' in body)) {
    // A full reply still passes the original parser and immutable-plan comparison.
    const strategies = body['strategies'];
    const row = Array.isArray(strategies) ? strategies.find((item) => item?.key === original.key) : null;
    return parseStrategy(row, sources, original.key, allowOrdinal);
  }

  const patch = body['completion'] as Record<string, unknown> | null;
  const fields = unsupported ? ['key', 'summary', 'obligations', 'assumptions'] : ['key', 'summary', 'obligations'];
  if (!patch || typeof patch !== 'object' || Object.keys(patch).some((key) => !fields.includes(key)) ||
      patch['key'] !== original.key || !str(patch['summary'], 600) ||
      !Array.isArray(patch['obligations']) || patch['obligations'].some((entry) => !str(entry, 300)) ||
      (unsupported && !Array.isArray(patch['assumptions']))) return null;
  const candidate = {
    ...original, summary: patch['summary'], obligations: patch['obligations'],
    assumptions: unsupported ? patch['assumptions'] as unknown[] : original.assumptions,
  };
  const authored = parseStrategy(candidate, sources, original.key, allowOrdinal);
  if (!authored || !unsupported || !assumptionShare(authored)) return authored;
  const assumptions = groundExactPremiseQuotes(candidate.assumptions, sources);
  const recovered = parseStrategy({ ...candidate, assumptions }, sources, original.key, allowOrdinal);
  // Restoring a citation cannot make an additional unsupported claim pass by lowering its share.
  return recovered && assumptionShare(recovered) === 0 ? recovered : authored;
}

/** Restore omitted citations only in the bounded completion reply, which still needs fresh independent review. */
function groundExactPremiseQuotes(assumptions: unknown[], sources: StrategySources): unknown[] {
  if (!('get' in sources)) return assumptions;
  const premises = [...sources.values()].filter((record) => record.given);
  return assumptions.map((item) => {
    const row = item as Partial<StrategyAssumption> | null;
    if (row?.basis !== 'ASSUMPTION' || row.source != null || typeof row.statement !== 'string') return item;
    const statement = row.statement.trim();
    const matches = premises.filter((premise) => premise.text === statement || premise.text === `${statement}.`);
    if (matches.length !== 1) return item;
    return { statement: matches[0]!.text, basis: 'GIVEN', source: matches[0]!.ref };
  });
}

function groundingSignature(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function groundedDraft(original: ObjectiveStrategy, draft: ObjectiveStrategy, unsupported: boolean) {
  const assumptions = unsupported ? draft.assumptions : original.assumptions;
  const given = assumptions.filter((item) => item.basis === 'GIVEN');
  const facts = (strategy: ObjectiveStrategy) => JSON.stringify([strategy.steps, strategy.mechanism, strategy.resources, strategy.timeDays, strategy.costUsd]);
  const originalGivenCount = original.assumptions.filter((item) => item.basis === 'GIVEN').length;
  const sameDeliverables = draft.summary === original.summary && JSON.stringify(draft.obligations) === JSON.stringify(original.obligations);
  if (facts(draft) !== facts(original) || assumptionShare(draft) > MAX_UNSUPPORTED_SHARE ||
      (unsupported && given.length <= originalGivenCount) || (!unsupported && sameDeliverables) ||
      new Set(given.map((item) => item.source)).size !== given.length) return null;

  return { ...original, summary: draft.summary, obligations: draft.obligations, assumptions };
}

async function reviewGroundedDraft(
  model: ObjectiveModel, log: CallLog, deadline: number, interp: ObjectiveInterpretation,
  evidence: ObjectiveEvidence[], judged: JudgedStrategy[], leading: JudgedStrategy, revised: ObjectiveStrategy,
) {
  const checked = await critique(model, log, deadline, interp, evidence, [revised], true);
  if (!checked.ok) return { outcome: 'CRITIQUE_UNAVAILABLE' as const };
  const findings = checked.findings.get(revised.key) ?? [];
  const refuted = checked.refuted.get(revised.key) ?? [];
  const review = checked.deliverableReviews.get(revised.key) ?? null;
  const proposal = { ...leading, strategy: revised, findings, refuted, deliverableReview: review };
  const evaluated = decideObjective(interp, judged.map((item) => item === leading ? proposal : item));
  if (findings.length || review?.verdict !== 'COMPLETE' ||
      evaluated.verdict !== 'PLAN_READY' || evaluated.chosen !== revised.key) {
    return {
      outcome: 'REVIEW_NOT_ACCEPTED' as const, review,
      rejectedDraft: { findings: findings.slice(0, 8), refuted: refuted.slice(0, 8), totalFindings: findings.length, totalRefuted: refuted.length },
    };
  }
  proposal.original ??= leading.strategy;
  return { outcome: 'ACCEPTED' as const, proposal, findings, refuted, review };
}

function pendingGroundingReview(reading: Pick<ObjectiveReadingRecord, 'decision' | 'verdict'>) {
  const grounding = reading.decision.closedCaseGrounding as {
    outcome?: string; strategy?: string; round?: number;
    sourceReadingKey?: string;
    sourceGoverningSignature?: string;
    pending?: { revised: unknown; inputSignature: string; originalSignature: string };
    pendingRevision?: { inputSignature: string; originalSignature: string };
  } | undefined;
  return reading.verdict === 'NEEDS_EVIDENCE' &&
    ((grounding?.outcome === 'CRITIQUE_UNAVAILABLE' && grounding.pending) ||
      (grounding?.outcome === 'REVISION_UNAVAILABLE' && grounding.pendingRevision)) ? grounding : null;
}


/** Revalidate the frozen structural draft of a supplied schedule, never its acceptance. */
function pendingStructuralCritique(
  previous: ObjectiveReadingRecord, checkedContext: string | null, sources: StrategySources,
) {
  if (previous.verdict !== 'DEGRADED' || previous.decision.suppliedOrdinalRedo !== true ||
      !checkedContext || previous.decision.checkedRepairContext !== checkedContext ||
      previous.strategies.length !== 1 || !previous.critique.length) return null;
  const failed = previous.decision.failedRound as { stage?: string; round?: number } | undefined;
  const unavailable = previous.decision.unavailable as Partial<ModelUnavailable> | undefined;
  const iterations = previous.decision.iterations as RepairIteration[] | undefined;
  const round = failed?.round;
  if (failed?.stage !== 're-critique' || unavailable?.role !== 'CRITIC' || round === undefined ||
      !Number.isSafeInteger(round) || round < 2 || round > OBJECTIVE_MAX_REPAIR_ROUNDS ||
      !Array.isArray(iterations) || iterations.length !== round - 1 ||
      iterations.at(-1)?.round !== round - 1 || iterations.at(-1)?.stopped) return null;
  // A resumed round can fail again, but it gets only one same-draft retry.
  // Only an earlier retry that reached a checked round permits a later draft to resume.
  const earlierRetry = previous.decision.structuralCritiqueRetry;
  if (earlierRetry != null) {
    const { predecessor, round: earlierRound } = earlierRetry as { predecessor?: unknown; round?: unknown };
    if (typeof predecessor !== 'string' || !/^gor_[a-f0-9]{20}$/.test(predecessor) ||
        typeof earlierRound !== 'number' || !Number.isSafeInteger(earlierRound) || earlierRound < 2 || earlierRound >= round ||
        iterations[earlierRound - 1]?.round !== earlierRound ||
        !previous.critique.some((entry) => (entry as { round?: unknown } | null)?.round === earlierRound)) return null;
  }
  const checked = previous.strategies[0] as JudgedStrategy | undefined;
  const draft = parseStrategy(checked?.uncritiquedRevision, sources, 'S1', true);
  if (checked?.status !== 'REJECTED' || checked.strategy?.key !== 'S1' || !draft ||
      groundingSignature(draft) !== groundingSignature(checked.uncritiquedRevision)) return null;
  const attempts = Array.isArray(previous.calls.attempts) ? previous.calls.attempts as NonNullable<CallLog['attempts']> : [];
  // In a single-strategy re-critique the last answered reviser produced the stored draft.
  const revisionIndex = attempts.findLastIndex((attempt) => attempt?.role === 'REVISER' && attempt.outcome === 'ANSWERED');
  const revision = attempts[revisionIndex];
  const writer = revision && concreteWriter(revision);
  const writerRoutes = writerRoutesFrom(attempts, previous.calls.carriedWriterRoutes);
  if (!writer || writerRoutes.incomplete) return null;
  // Only an allowlisted parser result for this exact draft can guide its resumed critique.
  // A later transport failure supplies no formatting feedback and does not erase the refusal.
  const refusal = attempts.slice(revisionIndex + 1).findLast((attempt) =>
    attempt?.role === 'CRITIC' && attempt.outcome === 'REFUSED')?.refusalCategory;
  const previousRefusal = refusal === 'EMPTY_ANSWER' || refusal === 'INVALID_JSON_OBJECT' || refusal === 'NO_FINDINGS_ARRAY'
    ? refusal : undefined;
  return { previous, checked, draft, round, iterations, writerRoutes, writer, previousRefusal };
}

interface Seed {
  previous: { id: string; readingKey: string; verdict: ObjectiveVerdict } | null;
  strategies: ObjectiveStrategy[];
  writerRoutes?: WriterRoutes;
  /** By the new key: why the previous reading rejected it. */
  previously: Map<string, string[]>;
  /** By the new key: its key and confirmed defects in the previous reading. */
  from: Map<string, { key: string; defects: DefectRef[] }>;
}

/** The previous reading's rejected strategies, renumbered and re-validated, with why each was rejected. */
function seedFromPrevious(
  prev: ObjectiveReadingRecord | null, sources: StrategySources, allowOrdinal: boolean, checkedRepairContext: string | null,
): Seed {
  const seed: Seed = { previous: null, strategies: [], previously: new Map(), from: new Map() };
  if (!prev) return seed;
  // Only a supplied case interrupted after a completed critique carries a checked repair seed.
  // The stored strategy is the last checked version; any uncritiqued revision is separate.
  if (prev.verdict === 'DEGRADED' && (!checkedRepairContext ||
      prev.decision.checkedRepairContext !== checkedRepairContext || !prev.critique.length)) return seed;
  const rows = (Array.isArray(prev.strategies) ? prev.strategies : []) as Partial<JudgedStrategy>[];
  for (const row of rows) {
    if (row?.status !== 'REJECTED' || !row.strategy || seed.strategies.length >= MAX_STRATEGIES) continue;
    const key = `S${seed.strategies.length + 1}`;
    const parsed = parseStrategy(row.strategy, sources, key, allowOrdinal);
    if (!parsed) continue;
    seed.strategies.push(parsed);
    seed.previously.set(key, (row.rejectedBecause ?? []).slice(0, 8));
    seed.from.set(key, { key: row.strategy.key, defects: critical(row.findings ?? []).map((f) => defectRef(f, key)) });
  }
  if (seed.strategies.length) {
    seed.previous = { id: prev.id, readingKey: prev.readingKey, verdict: prev.verdict };
    seed.writerRoutes = writerRoutesFrom(prev.calls['attempts'], prev.calls['carriedWriterRoutes']);
  }
  return seed;
}

/** Recover revalidated drafts from a generation shortfall on the owner's same supplied facts. */
function generationCarryFromPrevious(prev: ObjectiveReadingRecord | null, inputs: Inputs, sources: StrategySources, allowOrdinal: boolean) {
  if (!prev || inputs.interp.commercial || inputs.interp.industry || prev.inputsDigest !== inputs.digest ||
      prev.verdict !== 'DEGRADED' || prev.chosenStrategy !== null || prev.decision.failedRound || prev.critique.length ||
      typeof prev.calls.strategist !== 'number' || prev.calls.strategist < 1 || prev.calls.critic !== 0 || prev.calls.reviser !== 0 ||
      !prev.strategies.length || prev.strategies.length >= OBJECTIVE_MIN_STRATEGIES) return null;
  // Owner wording and premises are covered by inputs.digest. A linked source can change text under the same ref.
  const ownerRef = `goal:${inputs.goal.id}`;
  if (!inputs.evidence.some((entry) => entry.given) ||
      inputs.evidence.some((entry) => !entry.given && entry.ref !== `${ownerRef}:intent` && entry.ref !== `${ownerRef}:outcome`)) return null;

  const { strategies } = parseStrategyList(prev.strategies, sources, [], allowOrdinal);
  if (!strategies.length) return null;
  const writerRoutes = writerRoutesFrom(prev.calls.attempts, prev.calls.carriedWriterRoutes);
  return { readingId: prev.id, strategies, writerRoutes };
}

/** What the first critique of this reading found on the seeded strategies against what the previous reading left on them. */
function acrossReadingsRecord(seed: Seed, judged: JudgedStrategy[], firstRound: CritiqueFinding[]) {
  const keys = new Set(seed.from.keys());
  const before = [...seed.from.values()].flatMap((one) => one.defects);
  const found = critical(firstRound.filter((f) => keys.has(f.strategy))).map((f) => defectRef(f));
  return {
    previousReadingId: seed.previous!.id,
    seeded: [...seed.from.entries()].map(([key, one]) => ({ key, from: one.key, status: judged.find((j) => j.strategy.key === key)?.status ?? null })),
    found,
    ...defectDiff(before, found),
  };
}

/** A held reading that ended with confirmed critical findings is due again once the retry interval has passed. */
export function repairDue(reading: Pick<ObjectiveReadingRecord, 'verdict' | 'strategies' | 'createdAt' | 'decision'>, now: Date): boolean {
  if (reading.verdict === 'DEGRADED' || reading.verdict === 'PLAN_READY') return false;
  if (now.getTime() - Date.parse(reading.createdAt) < OBJECTIVE_DEGRADED_RETRY_MS) return false;
  if (pendingGroundingReview(reading)) return true;
  const rows = (Array.isArray(reading.strategies) ? reading.strategies : []) as Partial<JudgedStrategy>[];
  return rows.some((j) => j?.status === 'REJECTED' && critical(j.findings ?? []).length > 0);
}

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
  return readObjectivePlan(goalId, options);
}

async function readObjectivePlan(goalId: string, options: ObjectivePlanOptions, schedulerTurn?: 'REGULAR' | 'PREFERRED_REPAIR'): Promise<ObjectivePlanResult | null> {
  const readingStarted = performance.now();
  const now = options.now ?? new Date();
  const goal = await getWorkstream(goalId);
  if (!goal || goal.target || !goal.intent.trim()) return null;
  const revision = options.revision === undefined ? BRAIN_REVISION : options.revision;
  const base = await readInputs(goal, now, options.claimsAnsweringScope, revision);
  // A DEGRADED reading is a failure to read, not a plan: it is never held, and the key is read again as `<key>~<n>`.
  const stored = await objectiveReadingsForKey(goal.id, base.readingKey);
  if (stored.latest && stored.latest.verdict !== 'DEGRADED' && !repairDue(stored.latest, now)) return { reading: stored.latest, created: false };
  const inputs: Inputs = stored.count ? { ...base, readingKey: `${base.readingKey}~${stored.count}` } : base;
  // Anchor new work before construction and model calls. Returning a held key above keeps its original provenance,
  // including older readings with no stamp. The exact reading row's id is the evidence reference for this header.
  const governing = await import('../intent/gate.ts')
    .then((gate) => gate.storedIntents(gate.PLANNING_SYSTEM_INTENT))
    .then(({ intents }) => currentVersion(intents))
    .catch(() => null);
  const { interp, evidence: given } = inputs;
  const construction = options.construction === false ? { evidence: [], questions: [], note: null } : await constructionFor(goal.id, interp, now);
  const evidence = [...given, ...construction.evidence];
  const sources = new Map(evidence.map((e) => [e.ref, e]));
  let log = newObjectiveCallLog();
  const model = options.model === undefined ? laneObjectiveModel() : options.model;
  const deadline = Date.now() + (options.budgetMs ?? OBJECTIVE_READING_BUDGET_MS);

  const previous = model ? await latestObjectiveReading(goal.id) : null;
  const allowOrdinal = ordinalSchedule(interp);
  const researchForbidden = forbidsExternalResearch(goal.intent);
  const hasClosedPremises = !interp.commercial && evidence.some((item) => item.given);
  const inclusiveSlotCutoff = /\bby (?:the )?end of slot [1-9]\d*$/i.test(interp.successMeasure?.statement ?? '');
  const redo = hasClosedPremises && allowOrdinal && inclusiveSlotCutoff && suppliedOrdinalRedo(goal.intent, researchForbidden);
  const closedCase = hasClosedPremises && (researchForbidden || redo);
  // Unjudged drafts made by the open search were not generated as repairs of the supplied draft.
  const priorGeneration = redo && previous?.decision.suppliedOrdinalRedo !== true ? null : previous;
  const carried = generationCarryFromPrevious(priorGeneration, inputs, sources, allowOrdinal);
  const readingContext = {
    ...(redo ? { suppliedOrdinalRedo: true } : {}),
    provenance: { governingIntent: governing ? headerOf(governing) : null, codeRevision: revision && /^[0-9a-f]{40}$/i.test(revision) ? revision : null },
    ...(schedulerTurn ? { schedulerTurn } : {}),
    ...(carried ? { generationCarry: { readingId: carried.readingId, candidates: carried.strategies.length } } : {}),
  };

  const degraded = (error: string, strategies: unknown[] = [], critiqueRounds: unknown[] = [], unavailable: ModelUnavailable | null = null, extra: Record<string, unknown> = {}) =>
    persist(inputs, now, {
      verdict: 'DEGRADED',
      chosen: null,
      strategies,
      critique: critiqueRounds,
      decision: { ...readingContext, constructionNote: construction.note, elapsedMs: Math.round(performance.now() - readingStarted), ...(unavailable ? { unavailable } : {}), ...(stored.count ? { reReadOf: stored.latest?.id ?? null } : {}), ...extra },
      log,
      error,
    });

  const predecessor = stored.latest;
  const grounding = predecessor && pendingGroundingReview(predecessor);
  if (predecessor && grounding && (!model || !schedulerTurn)) return { reading: predecessor, created: false };
  const pendingContext = grounding?.pending ?? grounding?.pendingRevision;
  const sameGroundingContext = pendingContext && pendingContext.inputSignature === groundingSignature(interp, evidence) &&
    grounding?.sourceGoverningSignature === groundingSignature(readingContext.provenance.governingIntent);
  if (stored.count === 1 && predecessor && grounding && ((grounding.pending && sameGroundingContext) || grounding.pendingRevision)) {
    const started = performance.now();
    const judged = predecessor.strategies as JudgedStrategy[];
    const leading = leadingClosedCaseCandidate(interp, judged);
    const pending = grounding.pending;
    const exactInput = sameGroundingContext && grounding.sourceReadingKey === predecessor.readingKey &&
      predecessor.readingKey === base.readingKey && predecessor.inputsDigest === inputs.digest && closedCase;
    const original = leading?.strategy;
    const exactLead = original && original.key === grounding.strategy && original.key === predecessor.chosenStrategy &&
      pendingContext?.originalSignature === groundingSignature(original);
    const round = grounding.round;
    const priorCritique = predecessor.critique[predecessor.critique.length - 1] as { round?: number } | undefined;
    const priorIterations = (predecessor.decision.iterations ?? []) as RepairIteration[];
    const lastIteration = priorIterations[priorIterations.length - 1];
    // Unparseable structural revisions leave an iteration without a critique.
    const exactRound = round !== undefined && round <= OBJECTIVE_MAX_REPAIR_ROUNDS &&
      priorCritique?.round !== undefined && priorCritique.round > 0 && priorCritique.round < round && lastIteration !== undefined &&
      ((lastIteration.stopped === 'NO_CRITICAL' && lastIteration.round === round - 1) ||
        (lastIteration.stopped === 'MAX_ROUNDS' && lastIteration.round === round && round === OBJECTIVE_MAX_REPAIR_ROUNDS));
    const parsed = pending && exactInput && exactLead && exactRound ? parseStrategy(pending.revised, sources, original.key, allowOrdinal) : null;
    const draft = parsed && original ? groundedDraft(original, parsed, assumptionShare(original) > MAX_UNSUPPORTED_SHARE) : null;
    const exactDraft = pending && draft && groundingSignature(draft) === groundingSignature(pending.revised);
    log.carriedWriterRoutes = writerRoutesFrom(predecessor.calls.attempts, predecessor.calls.carriedWriterRoutes);
    const checked = model && leading && exactDraft
      ? await reviewGroundedDraft(model, log, deadline, interp, evidence, judged, leading, draft)
      : null;
    const critiqueRounds = [...predecessor.critique] as Parameters<typeof groundClosedCase>[7];
    let iterations = priorIterations;
    let revisionRetry: Awaited<ReturnType<typeof groundClosedCase>> = null;
    if (model && grounding.pendingRevision && exactInput && exactLead && exactRound) {
      // Reopen only the already allotted completion round, retaining the
      // independently checked candidate and the original attempt's receipt.
      const retryIterations = priorIterations.filter((item) => item.round < round).map((item) => ({ ...item }));
      const previousIteration = retryIterations.at(-1);
      if (previousIteration?.round === round - 1) {
        previousIteration.stopped = lastIteration.stopped === 'MAX_ROUNDS' ? 'GROUNDING_RESERVED' : 'NO_CRITICAL';
        revisionRetry = await groundClosedCase(model, log, deadline, interp, evidence, sources, judged, critiqueRounds, retryIterations);
        if (revisionRetry?.outcome === 'ACCEPTED') iterations = retryIterations;
      }
    }
    const elapsedMs = Math.round(performance.now() - started);
    if (leading && checked?.outcome === 'ACCEPTED' && round !== undefined) {
      Object.assign(leading, checked.proposal);
      critiqueRounds.push({ round, findings: checked.findings, refuted: checked.refuted });
      const remaining = confirmedDefects(judged);
      iterations = priorIterations.filter((item) => item.round < round).map((item) => ({ ...item }));
      const previousIteration = iterations[iterations.length - 1];
      if (previousIteration) delete previousIteration.stopped;
      iterations.push({ round, elapsedMs, critiqueMs: elapsedMs, revised: [leading.strategy.key],
        unparsed: [], found: remaining, fixed: [], introduced: [],
        stopped: remaining.length ? 'MAX_ROUNDS' : 'NO_CRITICAL' });
    }
    const decision = checked?.outcome === 'ACCEPTED' || revisionRetry?.outcome === 'ACCEPTED'
      ? decideObjective(interp, judged, construction.questions) : null;
    const outcome = checked?.outcome ?? revisionRetry?.outcome ?? 'INPUT_OR_DRAFT_MISMATCH';
    return persist(inputs, now, {
      verdict: decision?.verdict ?? predecessor.verdict,
      chosen: decision?.chosen ?? predecessor.chosenStrategy,
      strategies: judged, critique: critiqueRounds,
      decision: { ...(decision ?? decideObjective(interp, judged, construction.questions)), ...readingContext, elapsedMs: Math.round(performance.now() - readingStarted), iterations,
        closedCaseGroundingRetry: { predecessor: predecessor.id, outcome, round,
          strategy: grounding.strategy, elapsedMs,
          ...(revisionRetry ? { revisionMs: revisionRetry.revisionMs, critiqueMs: revisionRetry.critiqueMs, review: revisionRetry.review } : {}),
          ...(checked && 'review' in checked ? { review: checked.review } : {}) } },
      log, error: log.errors.length ? log.errors.join(' | ').slice(0, 600) : null,
    });
  }

  if (!model) return degraded('no model lane configured');

  // Bind interrupted repair to its exact evidence, interpreted constraints and governing intent.
  const governingIntent = readingContext.provenance.governingIntent;
  const checkedRepairContext = closedCase && governingIntent
    ? groundingSignature(inputs.digest, interp, evidence, governingIntent, redo)
    : null;
  // 1b. A goal read before starts from what the last reading rejected, with why, so it is repaired rather than regenerated.
  const seed = seedFromPrevious(previous, sources, allowOrdinal, checkedRepairContext);
  const resume = schedulerTurn && redo && previous &&
    now.getTime() - Date.parse(previous.createdAt) >= OBJECTIVE_DEGRADED_RETRY_MS
    ? pendingStructuralCritique(previous, checkedRepairContext, sources) : null;
  // Only the structural path reaches here; no model attempt has happened in this reading yet.
  if (resume) log = newObjectiveCallLog(resume.writer);
  const carriedWriterRoutes = resume?.writerRoutes ?? carried?.writerRoutes ?? seed.writerRoutes;
  if (carriedWriterRoutes) log.carriedWriterRoutes = carriedWriterRoutes;
  const resumedContext = resume ? { structuralCritiqueRetry: { predecessor: resume.previous.id, round: resume.round } } : {};

  // 2. Generate at most twice. A supplied single-schedule redo needs one candidate for independent critique.
  const candidateFloor = redo ? 1 : OBJECTIVE_MIN_STRATEGIES;
  let strategies: ObjectiveStrategy[] = resume ? [resume.draft] : carried?.strategies ?? seed.strategies;
  let generationUnavailable: ModelUnavailable | null = null;
  let redoFeedback: string | undefined;
  for (let round = 0; round < 2 && strategies.length < candidateFloor; round++) {
    const prompt = redo
      ? [redoPrompt(interp, evidence), redoFeedback].filter(Boolean).join('\n')
      : generatePrompt(interp, evidence, strategies, candidateFloor - strategies.length);
    const answer = await ask(model, log, deadline, 'STRATEGIST', redo ? REDO_STRATEGIST : STRATEGIST, prompt, (text) => (text.trim() ? text : null));
    if (!answer.ok) {
      generationUnavailable = answer.unavailable;
      continue;
    }
    const parsed = parseStrategies(answer.value, sources, strategies, allowOrdinal);
    log.refused += parsed.refused;
    log.duplicate += parsed.duplicate;
    if (parsed.proposed === 0 && parsed.refused > 0) log.errors.push('STRATEGIST: answer refused (off-shape)');
    strategies = [...strategies, ...parsed.strategies].slice(0, MAX_STRATEGIES);
    if (redo && !strategies.length) redoFeedback = redoGenerationFeedback(parsed);
  }
  if (strategies.length < candidateFloor)
    return degraded(
      `${strategies.length} valid, distinct strateg${strategies.length === 1 ? 'y' : 'ies'} from the model; ${redo ? 'one supplied-schedule repair is' : candidateFloor + ' are'} required before anything is judged${generationUnavailable ? `; ${unavailableText(generationUnavailable, 'generation')}` : ''}`,
      strategies,
      [],
      generationUnavailable,
    );

  // 3. Independent critique.
  const critiqueStarted = performance.now();
  const first = await critique(model, log, deadline, interp, evidence, strategies, closedCase && 'per-strategy', resume?.previousRefusal);
  const initialTiming = { elapsedMs: Math.round(performance.now() - readingStarted), critiqueMs: Math.round(performance.now() - critiqueStarted) };
  if (!first.ok && resume) {
    return degraded(`${unavailableText(first.unavailable, 'the resumed re-critique')}: the revision was not critiqued, so no plan is judged`,
      [resume.checked], resume.previous.critique, first.unavailable, {
        ...resumedContext, iterations: resume.iterations, checkedRepairContext,
        failedRound: { stage: 're-critique', round: resume.round, ...initialTiming },
      });
  }
  if (!first.ok)
    return degraded(`${unavailableText(first.unavailable, 'the first critique')}: the critique was refused; no plan is judged without an independent critique`, strategies, [], first.unavailable, { failedRound: { stage: 'initial-critique', round: 1, ...initialTiming } });
  const rounds = resume ? [...resume.previous.critique] as Parameters<typeof repairLoop>[7] : [];
  rounds.push({ round: resume?.round ?? 1, findings: [...first.findings.values()].flat(), refuted: [...first.refuted.values()].flat() });

  // 4. Repair: revise what is critical, critique the revisions, and go on while rounds fix something (`repairLoop`).
  const judged: JudgedStrategy[] = strategies.map((s) => ({
    strategy: s, original: resume?.checked.original ?? resume?.checked.strategy ?? null, status: 'SURVIVED', findings: first.findings.get(s.key) ?? [],
    rejectedBecause: [], refuted: first.refuted.get(s.key) ?? [],
    ...(closedCase ? { deliverableReview: first.deliverableReviews.get(s.key) ?? null } : {}),
  }));
  let resumedIterations: RepairIteration[] | undefined;
  if (resume) {
    const found = confirmedDefects(judged);
    resumedIterations = [...resume.iterations, {
      round: resume.round, ...initialTiming, revised: [resume.draft.key], unparsed: [], found,
      ...defectDiff(resume.iterations.at(-1)!.found, found),
    }];
  }
  const repair = await repairLoop(model, log, deadline, interp, evidence, sources, judged, rounds, seed.previously, initialTiming, closedCase, resumedIterations);
  const iterations = repair.iterations;
  const acrossReadings = !resume && seed.previous ? acrossReadingsRecord(seed, judged, rounds[0]!.findings) : null;
  if (!repair.ok) {
    const what = repair.stage === 'revision' ? 'no revision was made' : `the revisions of ${repair.pending.join(', ')} were not critiqued`;
    return degraded(`${unavailableText(repair.unavailable, repair.stage === 'revision' ? 'the revision' : 'the re-critique')}: ${what}, so no plan is judged`, judged, rounds, repair.unavailable, {
      ...resumedContext, iterations, acrossReadings, failedRound: { stage: repair.stage, ...repair.failedRound },
      ...(checkedRepairContext ? { checkedRepairContext } : {}),
    });
  }

  const groundingResult = closedCase
    ? await groundClosedCase(model, log, deadline, interp, evidence, sources, judged, rounds, iterations)
    : null;
  const closedCaseGrounding = groundingResult && {
    ...groundingResult, pending: stored.count === 0 && 'pending' in groundingResult ? groundingResult.pending : undefined,
    pendingRevision: stored.count === 0 && 'pendingRevision' in groundingResult ? groundingResult.pendingRevision : undefined,
    sourceReadingKey: inputs.readingKey,
    sourceGoverningSignature: groundingSignature(readingContext.provenance.governingIntent),
  };

  // 4b. Every strategy failed on its own money: ask once for a different money flow before the verdict is final.
  const restructure = await restructureRound(model, log, deadline, interp, evidence, sources, judged, rounds);

  // 5. Decide.
  const decision = decideObjective(interp, judged, construction.questions);
  if (restructure?.unavailable) decision.reasons.push(`A strategy with a different money flow was asked for and could not be had (${restructure.unavailable}); the verdict stands on the strategies judged.`);

  // 6. Send what the decision does not know to research; its answers are the next reading's evidence.
  const research = { asked: 0, opened: 0, answers: evidence.filter((e) => e.ref.startsWith('claim:')).length, refused: [] as string[] };
  const needs = redo ? [] : objectiveNeeds(interp, judged, decision, goal.intent);
  if (needs.length && goal.projectId) {
    try {
      const graphScope = objectiveScope(goal.id);
      const batch = await objectiveResearchBatch(goal.projectId, graphScope, needs);
      const delivered = await (options.sendNeeds ?? sendNeeds)({ projectId: goal.projectId, actorRef: 'BRAIN', graphScope, needs: batch });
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
    decision: { ...decision, ...readingContext, ...resumedContext, elapsedMs: Math.round(performance.now() - readingStarted), constructionNote: construction.note, research, iterations, ...(closedCaseGrounding ? { closedCaseGrounding } : {}), ...(acrossReadings ? { acrossReadings } : {}), ...(restructure ? { restructure } : {}) },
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

// Live delayed repair ranks were 5–7 rows deep. Stay near the head of the
// existing queue and fall back to its normal scan at once if nothing qualifies.
const REPAIR_LOOKAHEAD = 8;

type ObjectiveTurn = 'REGULAR' | 'PREFERRED_REPAIR';
type ObjectiveSelectionOutcome = 'GOAL_INACTIVE' | 'PREFERRED_INPUTS_CHANGED' | 'CURRENT_KEY_HELD' |
  'RETRY_COOLDOWN' | 'NO_READING' | 'SELECTED';

/** Actual selector decisions only. Inspecting more candidates than recorded means the receipt hit its cap. */
export interface ObjectiveSelectionReceipt {
  preferred: 'NO_AGED_PREFIX' | 'AFTER_PREFERRED_TURN' | 'TURN_HISTORY_UNKNOWN' | 'NO_OVERDUE_REPAIR' | 'OFFERED';
  inspected: number;
  candidates: { goalId: string; turn: ObjectiveTurn; outcome: ObjectiveSelectionOutcome }[];
  selectedTurn: ObjectiveTurn | null;
}

function overdueRepair(reading: ObjectiveTurnReading, now: Date): boolean {
  if (repairDue(reading, now)) return true;
  if (reading.verdict !== 'DEGRADED' || now.getTime() - Date.parse(reading.createdAt) < OBJECTIVE_DEGRADED_RETRY_MS) return false;
  const phase = (reading.decision.failedRound as { stage?: unknown } | undefined)?.stage;
  return phase === 'initial-critique' || phase === 're-critique' || phase === 'revision';
}

/**
 * Plan at most one live, unpaused, untargeted goal per call: the one whose
 * key is due. Preserve never-read order. Between normal oldest-first turns,
 * prefer a bounded overdue repair on unchanged inputs. The scheduler receipt
 * lives on the reading, so a restart does not erase the previous preferred turn.
 */
export async function advanceObjectivePlans(now: Date = new Date(), options: Omit<ObjectivePlanOptions, 'now'> = {}): Promise<{
  read: number; goalId: string | null; verdict: ObjectiveVerdict | null; skipped: string | null; selection?: ObjectiveSelectionReceipt;
}> {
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
    const newest = rows.at(-1);
    const nearHead = rows[0]?.last ? rows.slice(0, REPAIR_LOOKAHEAD).filter((row) => row.last && now.getTime() - Date.parse(row.last) >= OBJECTIVE_DEGRADED_RETRY_MS) : [];
    const turnIds = nearHead.length && newest ? [...new Set([...nearHead.map((row) => row.id), newest.id])] : [];
    const turns = await latestObjectiveTurnReadings(turnIds).catch(() => new Map<string, ObjectiveTurnReading>());
    const previousPreferred = newest && turns.get(newest.id)?.decision.schedulerTurn === 'PREFERRED_REPAIR';
    const preferred = newest && !previousPreferred
      ? nearHead.flatMap((row) => {
        const previous = turns.get(row.id);
        return previous && overdueRepair(previous, now) ? [{ id: row.id, digest: previous.inputsDigest }] : [];
      }) : [];
    const selection: ObjectiveSelectionReceipt = {
      preferred: !nearHead.length ? 'NO_AGED_PREFIX' : previousPreferred ? 'AFTER_PREFERRED_TURN'
        : preferred.length ? 'OFFERED' : turnIds.some((id) => !turns.has(id)) ? 'TURN_HISTORY_UNKNOWN' : 'NO_OVERDUE_REPAIR',
      inspected: 0, candidates: [], selectedTurn: null,
    };
    const note = (goalId: string, turn: ObjectiveTurn, outcome: ObjectiveSelectionOutcome) => {
      selection.inspected += 1;
      if (selection.candidates.length < REPAIR_LOOKAHEAD) selection.candidates.push({ goalId, turn, outcome });
    };
    const checked = new Set<string>();
    for (const row of [...preferred, ...rows]) {
      if (checked.has(row.id)) continue;
      const repair = 'digest' in row;
      const turn = repair ? 'PREFERRED_REPAIR' : 'REGULAR';
      const goal = await getWorkstream(row.id);
      if (!goal || goal.target || goal.archivedAt || goal.cancelledAt || goal.pausedAt) {
        note(row.id, turn, 'GOAL_INACTIVE');
        continue;
      }
      const inputs = await readInputs(goal, now, options.claimsAnsweringScope, options.revision === undefined ? BRAIN_REVISION : options.revision);
      if (repair && row.digest !== inputs.digest) {
        note(row.id, turn, 'PREFERRED_INPUTS_CHANGED');
        continue;
      }
      checked.add(row.id);
      // A plan on these inputs is held; a DEGRADED reading is due again on the next pass once its retry interval passed.
      const stored = await objectiveReadingsForKey(goal.id, inputs.readingKey);
      // So is a reading that ended with confirmed critical findings: Brain re-enters the repair loop itself (`repairDue`).
      if (stored.latest) {
        const held = stored.latest.verdict !== 'DEGRADED' && !repairDue(stored.latest, now);
        if (held || now.getTime() - Date.parse(stored.latest.createdAt) < OBJECTIVE_DEGRADED_RETRY_MS) {
          note(row.id, turn, held ? 'CURRENT_KEY_HELD' : 'RETRY_COOLDOWN');
          continue;
        }
      }
      goalPlanningRuntime.activeObjective = { goalId: goal.id, turn, startedAt: new Date().toISOString() };
      const planned = await readObjectivePlan(goal.id, { ...options, model, now }, turn).finally(() => {
        delete goalPlanningRuntime.activeObjective;
      });
      if (!planned) {
        note(row.id, turn, 'NO_READING');
        continue;
      }
      note(row.id, turn, 'SELECTED');
      selection.selectedTurn = turn;
      return { read: planned.created ? 1 : 0, goalId: goal.id, verdict: planned.reading.verdict, skipped: null, selection };
    }
    return { read: 0, goalId: null, verdict: null, skipped: 'no goal due', selection };
  } finally {
    inFlight = false;
  }
}
