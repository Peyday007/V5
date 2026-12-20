/**
 * The research funnel: how much research each discovery deserves (research-system assignment §6).
 *
 * Pure. Given the discoveries Brain holds — each with a *bounded* value (low/high, or unknown), its fit with the
 * resources Brain has, and the open questions about it — this decides per discovery whether to advance it (and which
 * question to ask next), keep it waiting for capacity, defer it with the condition that reopens it, reject it with a
 * reason that can be audited, or hand it to planning. Nothing is decided by a fixed funnel percentage, quota or
 * numeric threshold:
 *
 *   * **The cut is endogenous.** The decision a question can change is "is this among what Brain can carry into
 *     planning?". The cut is the pessimistic value of the weakest discovery that capacity can carry — read from the
 *     set itself, never typed in.
 *   * **Low potential ≠ insufficient information.** A discovery whose *optimistic* value is below the cut is low
 *     potential (deferred, reopened if the cut falls or its bound rises). A discovery with no bound is insufficient
 *     information — the cheapest question that bounds it is asked; it is never rejected for being unknown.
 *   * **Decision value.** A question is worth asking only when the discovery straddles the cut. Its value is the
 *     regret an answer can remove — min(high − cut, cut − low) — multiplied by how many other discoveries its answer
 *     is reused by, per minute it costs. A discovery entirely above the cut needs no more value research (only
 *     verification proportionate to consequence); entirely below needs none at all. Depth stops there.
 *   * **Exploration is reserved, and sized by measurement.** Unfamiliar discoveries keep a share of capacity equal to
 *     the share of useful discoveries unfamiliar ones have produced (`screeningPerformance`); with nothing measured,
 *     the smallest non-zero reserve — one question per pass — so unconventional openings are never starved by
 *     resemblance to past winners.
 *   * **Rejections are audited.** `auditSample` picks rejected and deferred discoveries for a missed-opportunity
 *     review: every distinct reason is represented, then the largest optimistic values (the costliest possible misses).
 */
import { goalRoutePrefix, routeGoalOf, SUPERSEDED_PREFIX } from './routeOrigin.ts';

export type ValueBound = { low: number | null; high: number | null };

export const FUNNEL_STAGES = ['SIGNAL', 'SCREENED', 'INVESTIGATING', 'MODELED', 'READY_FOR_PLANNING'] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export type ResourceFit = 'FITS' | 'STRETCH' | 'UNFIT' | 'UNKNOWN';
export type EvidenceQuality = 'NONE' | 'WEAK' | 'MODERATE' | 'STRONG';

export interface FunnelQuestion {
  id: string;
  text: string;
  /** Measured or estimated minutes to answer; null when nothing measured it. */
  costMinutes: number | null;
  /** Which bound the answer moves. */
  resolves: 'VALUE' | 'FIT' | 'BOTH';
  /** Other discoveries whose decision the same answer also informs (knowledge reuse). */
  reusedBy: number;
  /**
   * Why this question is exhausted on unchanged evidence (planning recorded it EXHAUSTED: asked every way it may be
   * asked without an answer), or absent. An exhausted question keeps its need but consumes no priority.
   */
  exhausted?: string | null;
}

export interface FunnelCandidate {
  id: string;
  /** Normalised identity for deduplication: buyer | offer | mechanism | market. */
  signature: string;
  title: string;
  /** Every monetization mechanism the discovery could be paid through (brokerage, resale, referral, …). */
  mechanisms: readonly string[];
  markets: readonly string[];
  /** Net value over the objective's horizon, minor units; bounds may be unknown. */
  value: ValueBound;
  fit: ResourceFit;
  /** Why it does not fit, when UNFIT. */
  unfitBecause?: string | null;
  evidence: EvidenceQuality;
  questions: readonly FunnelQuestion[];
  /** Days until the opening closes, when the source dates it. */
  closesInDays: number | null;
  /** Whether it resembles discoveries that succeeded before (same mechanism and industry). */
  familiar: boolean;
  /** Which discovery method produced it — for measured screening performance. */
  method: string;
  stage: FunnelStage;
  /**
   * The readiness stage of its core chain read from sourced card facts alone (`readinessStage` over EVIDENCE and
   * PERSON facts; a model's estimate or an unsourced column never establishes a link), when the caller read it.
   * SUPPORTED means payer, offer and price, fulfilment and payment are each established by evidence.
   */
  core?: 'SUPPORTED' | 'EXPLORATORY' | null;
  /**
   * Why evaluating this discovery is exhausted on unchanged evidence (planning's evaluation of it ran to its end and is
   * still unresolved), or absent. It is deferred, never discarded: new evidence or a recorded new approach reopens it.
   */
  exhausted?: string | null;
}

export type FunnelDecision =
  | { kind: 'READY'; why: string; verify: boolean }
  | { kind: 'ADVANCE'; question: FunnelQuestion; decisionValue: number; why: string; exploration: boolean }
  | { kind: 'WAIT'; question: FunnelQuestion; decisionValue: number; why: string }
  | { kind: 'DEFER'; why: string; potential: 'LOW_POTENTIAL' | 'NO_DECISIVE_QUESTION' | 'EXHAUSTED'; reopenWhen: string }
  | { kind: 'REJECT'; reason: 'UNFIT' | 'IRRELEVANT' | 'EXPIRED'; why: string }
  | { kind: 'DUPLICATE'; of: string; why: string };

export interface FunnelEntry {
  candidate: FunnelCandidate;
  decision: FunnelDecision;
  /** LOW_POTENTIAL / INSUFFICIENT_INFORMATION / UNCERTAIN / PROMISING — kept distinct (§6). */
  information: 'LOW_POTENTIAL' | 'INSUFFICIENT_INFORMATION' | 'UNCERTAIN' | 'PROMISING' | 'NOT_APPLICABLE';
}

export interface FunnelCapacity {
  /** Research minutes available this pass (measured from the lane, not assumed). */
  minutes: number;
  /** How many discoveries planning can carry at once (investigation slots). */
  planningSlots: number;
  /** Median measured minutes per question, used where a question has no cost of its own; null when none measured. */
  medianQuestionMinutes: number | null;
  /** Measured share of useful discoveries that came from unfamiliar ones; null when unmeasured. */
  unfamiliarUsefulShare: number | null;
}

export interface FunnelPass {
  cut: number | null;
  cutBecause: string;
  entries: FunnelEntry[];
  spentMinutes: number;
  reservedForExploration: number;
  /** Counts per decision kind — the funnel's shape, observed rather than prescribed. */
  shape: Record<FunnelDecision['kind'], number>;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9|]+/g, ' ').replace(/\s+/g, ' ').trim();
const EVIDENCE_RANK: Record<EvidenceQuality, number> = { NONE: 0, WEAK: 1, MODERATE: 2, STRONG: 3 };

/**
 * Equivalent discoveries collapse into one survivor that carries every mechanism and market the copies named. The
 * survivor is the better-evidenced one, then the one with more questions answered (fewer open), then the earlier id.
 */
export function dedupe(candidates: readonly FunnelCandidate[]): { survivors: FunnelCandidate[]; duplicates: Array<{ id: string; of: string }> } {
  const groups = new Map<string, FunnelCandidate[]>();
  for (const c of candidates) {
    const key = c.signature.split('|').map(norm).join('|');
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const survivors: FunnelCandidate[] = [];
  const duplicates: Array<{ id: string; of: string }> = [];
  for (const group of groups.values()) {
    const sorted = [...group].sort(
      (a, b) => EVIDENCE_RANK[b.evidence] - EVIDENCE_RANK[a.evidence] || a.questions.length - b.questions.length || (a.id < b.id ? -1 : 1),
    );
    const head = sorted[0]!;
    survivors.push({
      ...head,
      mechanisms: [...new Set(sorted.flatMap((c) => c.mechanisms))],
      markets: [...new Set(sorted.flatMap((c) => c.markets))],
      value: mergeBounds(sorted.map((c) => c.value)),
    });
    for (const dup of sorted.slice(1)) duplicates.push({ id: dup.id, of: head.id });
  }
  return { survivors, duplicates };
}

/** Bounds from several equivalent reports: the tightest supported interval (max of lows, min of highs) when they agree. */
function mergeBounds(bounds: readonly ValueBound[]): ValueBound {
  const lows = bounds.map((b) => b.low).filter((x): x is number => x !== null);
  const highs = bounds.map((b) => b.high).filter((x): x is number => x !== null);
  const low = lows.length ? Math.max(...lows) : null;
  const high = highs.length ? Math.min(...highs) : null;
  // Disagreeing reports (low above high) keep the wider envelope: a contradiction widens uncertainty, never narrows it.
  if (low !== null && high !== null && low > high) return { low: Math.min(...lows), high: Math.max(...highs) };
  return { low, high };
}

/**
 * The cut: the pessimistic value of the weakest discovery planning could carry. Read from the fitting discoveries'
 * lower bounds — the `planningSlots`-th largest. With fewer bounded discoveries than slots there is no cut: every
 * bounded discovery is carried and the question is only what bounds the rest.
 */
export function cutOf(candidates: readonly FunnelCandidate[], planningSlots: number): { cut: number | null; because: string } {
  const lows = candidates
    .filter((c) => c.fit !== 'UNFIT' && c.value.low !== null)
    .map((c) => c.value.low!)
    .sort((a, b) => b - a);
  if (planningSlots <= 0) return { cut: null, because: 'no planning capacity is measured; nothing is cut' };
  if (lows.length < planningSlots) return { cut: null, because: `${lows.length} bounded discoveries for ${planningSlots} planning slots: capacity is not the binding constraint` };
  const cut = lows[planningSlots - 1]!;
  return { cut, because: `the ${planningSlots}th-best pessimistic value among bounded discoveries that fit (${planningSlots} planning slots)` };
}

function informationOf(c: FunnelCandidate, cut: number | null): FunnelEntry['information'] {
  if (c.value.high === null || c.value.low === null) return 'INSUFFICIENT_INFORMATION';
  if (cut === null) return c.fit === 'UNKNOWN' ? 'UNCERTAIN' : 'PROMISING';
  if (c.value.high < cut) return 'LOW_POTENTIAL';
  if (c.value.low >= cut && c.fit === 'FITS') return 'PROMISING';
  return 'UNCERTAIN';
}

/**
 * The regret an answer can remove, before reuse and cost. For a straddling bound it is min(high − cut, cut − low):
 * how wrong either decision could be. For an unknown bound the regret is the set's own spread above the cut (the most
 * an unbounded discovery could turn out to be worth relative to what is carried), so an unknown is never valued at zero
 * and never at infinity.
 *
 * A discovery whose upper bound is known (its price, capped at the goal's target) but whose lower bound is not can be
 * worth at most that upper bound: its regret is its own optimistic value above the cut, never the whole set's spread.
 * Charging it the spread gave every opening outside the plan's allocation the same regret, so with one median cost
 * every such question tied (production 2026-12-02: 3,480,133.724 on every listed Detroit question).
 */
export function regretOf(c: FunnelCandidate, cut: number | null, spread: number): number {
  const { low, high } = c.value;
  if (high === null) return spread;
  if (low === null) return Math.min(spread, Math.max(0, high - (cut ?? 0)));
  if (cut === null) return c.fit === 'UNKNOWN' || c.fit === 'STRETCH' ? Math.max(0, high - low) : 0;
  if (high < cut) return 0;
  if (low >= cut) return c.fit === 'FITS' ? 0 : Math.max(0, high - cut);
  return Math.min(high - cut, cut - low);
}

function questionCost(q: FunnelQuestion, capacity: FunnelCapacity): number {
  return q.costMinutes ?? capacity.medianQuestionMinutes ?? 1;
}

/** The decision value of one question, per minute: regret × (1 + reuse) / cost. */
export function decisionValue(c: FunnelCandidate, q: FunnelQuestion, cut: number | null, spread: number, capacity: FunnelCapacity): number {
  const regret = regretOf(c, cut, spread);
  // A fit question only matters when fit is in doubt; a value question only when value is.
  const fitInDoubt = c.fit === 'UNKNOWN' || c.fit === 'STRETCH';
  const valueInDoubt = c.value.low === null || c.value.high === null || (cut !== null && c.value.low < cut && c.value.high >= cut);
  const relevant = q.resolves === 'BOTH' || (q.resolves === 'FIT' ? fitInDoubt : valueInDoubt || cut === null);
  if (!relevant || regret <= 0) return 0;
  return (regret * (1 + Math.max(0, q.reusedBy))) / Math.max(questionCost(q, capacity), 1e-9);
}

/** What reopens an exhausted discovery: never a clock, only a change in what it rests on or in how it is asked. */
export const EXHAUSTED_REOPEN = 'new evidence about it (a card fact, an accepted or invalidated claim, a screening decision, a changed saved source) or a recorded new approach (a new question raised about it)';

/** One pass of the funnel. Deterministic for the same inputs. */
export function runFunnel(input: readonly FunnelCandidate[], capacity: FunnelCapacity): FunnelPass {
  const { survivors, duplicates } = dedupe(input);
  const { cut, because } = cutOf(survivors, capacity.planningSlots);
  const highs = survivors.map((c) => c.value.high).filter((x): x is number => x !== null);
  // With nothing bounded above the cut, every unknown carries the same unit regret, so reuse and cost alone order them.
  const spread = Math.max(0, (highs.length ? Math.max(...highs) : 0) - (cut ?? 0)) || 1;
  const entries: FunnelEntry[] = [];
  const asks: Array<{ c: FunnelCandidate; q: FunnelQuestion; v: number }> = [];

  for (const c of survivors) {
    const information = c.fit === 'UNFIT' ? 'NOT_APPLICABLE' : informationOf(c, cut);
    if (c.fit === 'UNFIT') {
      entries.push({ candidate: c, information, decision: { kind: 'REJECT', reason: 'UNFIT', why: c.unfitBecause ?? 'it does not fit the resources Brain holds' } });
      continue;
    }
    // A window that has already closed is not research's and not planning's: the screen's first rule (EXPIRED), applied
    // here too because a goal's screen decision may not exist yet. Never funded first as "closing soonest".
    if (c.closesInDays !== null && c.closesInDays < 0) {
      const ago = Math.max(1, Math.round(-c.closesInDays));
      entries.push({ candidate: c, information: 'NOT_APPLICABLE', decision: { kind: 'REJECT', reason: 'EXPIRED', why: `its window closed ${ago} day(s) ago; a re-dated or reopened source reopens it` } });
      continue;
    }
    // Already qualified by the evidence card (payer, offer, delivery and exposure credible): planning's, not research's.
    if (c.stage === 'READY_FOR_PLANNING') {
      entries.push({ candidate: c, information, decision: { kind: 'READY', why: 'its evidence card already qualifies it for planning', verify: false } });
      continue;
    }
    if (c.mechanisms.length === 0 && c.value.high !== null && c.value.high <= 0) {
      entries.push({ candidate: c, information, decision: { kind: 'REJECT', reason: 'IRRELEVANT', why: 'no monetization mechanism and no positive value at any bound' } });
      continue;
    }
    const ranked = (qs: readonly FunnelQuestion[]) =>
      qs
        .map((q) => ({ q, v: decisionValue(c, q, cut, spread, capacity) }))
        .filter((x) => x.v > 0)
        .sort((a, b) => b.v - a.v || (a.q.id < b.q.id ? -1 : 1))[0];
    // An exhausted question keeps its need but consumes no priority: only live questions compete for capacity.
    const best = ranked(c.questions.filter((q) => !q.exhausted));
    const exhaustedBest = best ? undefined : ranked(c.questions.filter((q) => q.exhausted));
    if (c.exhausted) {
      entries.push({ candidate: c, information, decision: { kind: 'DEFER', potential: 'EXHAUSTED', why: `exhausted on unchanged evidence: ${c.exhausted}`, reopenWhen: EXHAUSTED_REOPEN } });
      continue;
    }
    if (information === 'LOW_POTENTIAL') {
      entries.push({
        candidate: c,
        information,
        decision: { kind: 'DEFER', potential: 'LOW_POTENTIAL', why: `even its optimistic value (${c.value.high}) is below the cut (${cut})`, reopenWhen: `the cut falls below ${c.value.high}, or new evidence raises its upper bound` },
      });
      continue;
    }
    if (!best && exhaustedBest) {
      entries.push({
        candidate: c,
        information,
        decision: { kind: 'DEFER', potential: 'EXHAUSTED', why: `exhausted on unchanged evidence: its decisive question ("${exhaustedBest.q.text.slice(0, 80)}") ${exhaustedBest.q.exhausted}`, reopenWhen: EXHAUSTED_REOPEN },
      });
      continue;
    }
    if (information === 'PROMISING' && !best) {
      entries.push({ candidate: c, information, decision: { kind: 'READY', why: 'no open question can change the decision to carry it', verify: EVIDENCE_RANK[c.evidence] < EVIDENCE_RANK.MODERATE } });
      continue;
    }
    // Its core chain is established by evidence and nothing is left to ask: planning's. Deferring it as "no question can
    // move it across the cut" stranded it, because its missing lower bound is one only a plan's allocation supplies.
    if (!best && c.core === 'SUPPORTED' && (cut === null || c.value.high === null || c.value.high >= cut)) {
      entries.push({ candidate: c, information, decision: { kind: 'READY', why: 'its core chain (payer, offer and price, fulfilment, payment) is established by evidence and no open question remains', verify: EVIDENCE_RANK[c.evidence] < EVIDENCE_RANK.MODERATE } });
      continue;
    }
    if (!best) {
      entries.push({
        candidate: c,
        information,
        decision: { kind: 'DEFER', potential: 'NO_DECISIVE_QUESTION', why: 'no open question can move it across the cut', reopenWhen: 'a new question is raised about it, or the cut moves' },
      });
      continue;
    }
    asks.push({ c, q: best.q, v: best.v });
    entries.push({ candidate: c, information, decision: { kind: 'WAIT', question: best.q, decisionValue: best.v, why: 'worth asking; waiting for capacity' } });
  }
  for (const d of duplicates) {
    const c = input.find((x) => x.id === d.id)!;
    entries.push({ candidate: c, information: 'NOT_APPLICABLE', decision: { kind: 'DUPLICATE', of: d.of, why: `the same buyer, offer, mechanism and market as ${d.of}` } });
  }

  // Exploration reserve, sized by measurement (or one question when nothing is measured).
  const unfamiliarAsks = asks.filter((a) => !a.c.familiar);
  const reserveMinutes =
    unfamiliarAsks.length === 0
      ? 0
      : capacity.unfamiliarUsefulShare !== null
        ? capacity.minutes * capacity.unfamiliarUsefulShare
        : Math.min(capacity.minutes, questionCost(unfamiliarAsks.sort((a, b) => b.v - a.v)[0]!.q, capacity));

  const byValue = (a: { c: FunnelCandidate; v: number }, b: { c: FunnelCandidate; v: number }) => {
    // A window that closes before the next pass goes first (earliest deadline), then decision value per minute.
    const da = a.c.closesInDays ?? Infinity;
    const db = b.c.closesInDays ?? Infinity;
    // Only a window still open counts as closing soon; a past one never reaches here (rejected above as EXPIRED).
    const soonA = da >= 0 && da <= 1;
    const soonB = db >= 0 && db <= 1;
    if ((soonA || soonB) && da !== db) return soonA && soonB ? da - db : soonA ? -1 : 1;
    return b.v - a.v || (a.c.id < b.c.id ? -1 : 1);
  };
  let spent = 0;
  let reserved = 0;
  const funded = new Map<string, boolean>();
  for (const a of [...unfamiliarAsks].sort(byValue)) {
    const cost = questionCost(a.q, capacity);
    if (reserved + cost > reserveMinutes || spent + cost > capacity.minutes) continue;
    reserved += cost;
    spent += cost;
    funded.set(a.c.id, true);
  }
  for (const a of [...asks].sort(byValue)) {
    if (funded.has(a.c.id)) continue;
    const cost = questionCost(a.q, capacity);
    if (spent + cost > capacity.minutes) continue;
    spent += cost;
    funded.set(a.c.id, false);
  }
  for (const e of entries) {
    if (e.decision.kind !== 'WAIT' || !funded.has(e.candidate.id)) continue;
    const exploration = funded.get(e.candidate.id)!;
    e.decision = {
      kind: 'ADVANCE',
      question: e.decision.question,
      decisionValue: e.decision.decisionValue,
      exploration,
      why: exploration ? 'funded from the exploration reserve: unfamiliar, and an answer could change the decision' : 'the highest decision value per minute that capacity covers',
    };
  }
  const shape = { READY: 0, ADVANCE: 0, WAIT: 0, DEFER: 0, REJECT: 0, DUPLICATE: 0 } as Record<FunnelDecision['kind'], number>;
  for (const e of entries) shape[e.decision.kind] += 1;
  return { cut, cutBecause: because, entries, spentMinutes: spent, reservedForExploration: reserved, shape };
}

/**
 * Discoveries to re-examine: deferred ones whose reopen condition is now met (the cut fell below their optimistic
 * value, or evidence about them changed). `changedIds` must come from actual change records since the pass that
 * deferred them (card facts, claims, decisions, source changes) — never from list membership, which made the
 * evidence condition impossible (audit F-07). `changedWhy` says what changed, when known.
 */
export function reconsiderDeferred(
  deferred: ReadonlyArray<{ id: string; valueHigh: number | null }>,
  now: { cut: number | null; changedIds: ReadonlySet<string>; changedWhy?: ReadonlyMap<string, string> },
): Array<{ id: string; why: string }> {
  const out: Array<{ id: string; why: string }> = [];
  for (const d of deferred) {
    if (now.changedIds.has(d.id)) out.push({ id: d.id, why: `evidence about it changed${now.changedWhy?.get(d.id) ? `: ${now.changedWhy.get(d.id)}` : ''}` });
    else if (d.valueHigh !== null && (now.cut === null || d.valueHigh >= now.cut)) out.push({ id: d.id, why: now.cut === null ? 'capacity no longer binds' : `the cut (${now.cut}) fell to its optimistic value (${d.valueHigh})` });
  }
  return out;
}

/** A stable pseudo-random order, so an audit sample is reproducible from its inputs. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Rejected and deferred discoveries chosen for a missed-opportunity audit: one per distinct reason first (so a
 * systematic blind spot in any single rule is examined), then the largest optimistic values (the costliest possible
 * misses), then a seeded spread over the rest.
 */
export function auditSample(entries: readonly FunnelEntry[], budget: number, seed: string): FunnelEntry[] {
  const pool = entries.filter((e) => e.decision.kind === 'REJECT' || e.decision.kind === 'DEFER');
  if (budget <= 0 || pool.length === 0) return [];
  const reasonOf = (e: FunnelEntry) => (e.decision.kind === 'REJECT' ? `REJECT:${e.decision.reason}` : e.decision.kind === 'DEFER' ? `DEFER:${e.decision.potential}` : e.decision.kind);
  const chosen: FunnelEntry[] = [];
  const take = (e: FunnelEntry) => {
    if (chosen.length < budget && !chosen.includes(e)) chosen.push(e);
  };
  const byHigh = [...pool].sort((a, b) => (b.candidate.value.high ?? Infinity) - (a.candidate.value.high ?? Infinity) || (a.candidate.id < b.candidate.id ? -1 : 1));
  for (const reason of [...new Set(pool.map(reasonOf))].sort()) take(byHigh.find((e) => reasonOf(e) === reason)!);
  for (const e of byHigh.slice(0, Math.ceil(budget / 2))) take(e);
  for (const e of [...pool].sort((a, b) => hash(seed + a.candidate.id) - hash(seed + b.candidate.id))) take(e);
  return chosen;
}

/** What happened to a screened discovery afterwards — the measurement screening is judged by. */
export interface ScreeningOutcome {
  id: string;
  method: string;
  familiar: boolean;
  decision: FunnelDecision['kind'];
  /** USEFUL: reached planning or produced a qualified opportunity; WASTED: researched and went nowhere;
   *  MISSED: an audit found a rejected/deferred one valuable; CONFIRMED: an audit upheld the rejection. */
  outcome: 'USEFUL' | 'WASTED' | 'MISSED' | 'CONFIRMED' | 'PENDING';
  researchMinutes: number;
}

/** Reached planning (READY: payer, offer, delivery and exposure credible) or went further into execution. */
export const FUNNEL_READY_STATES: ReadonlySet<string> = new Set(['READY', 'EXECUTING', 'DELIVERING', 'COLLECTED']);
/** Ended without reaching planning. */
export const FUNNEL_ENDED_STATES: ReadonlySet<string> = new Set(['ARCHIVED', 'DECLINED']);

/** The parts of an opening its advanced outcome is read from. */
export interface OutcomeOpening {
  id: string;
  state: string;
  archivedReason?: string | null;
  externalRecordId?: string | null;
  createdAt?: string | null;
}

/** Whether an opening's state reached planning or went further. The one reading every outcome measurement uses. */
export const reachedPlanning = (state: string | null | undefined): boolean => state != null && FUNNEL_READY_STATES.has(state);
/** Whether an opening's state ended without reaching planning. */
export const endedWithoutPlanning = (state: string | null | undefined): boolean => state != null && FUNNEL_ENDED_STATES.has(state);

/** A scouted direction archived as superseded: its research informed its goal's next routes, so it was not refuted. */
export const isSuperseded = (o: OutcomeOpening): boolean => o.state === 'ARCHIVED' && (o.archivedReason ?? '').trim().startsWith(SUPERSEDED_PREFIX);

/**
 * What became of an opening an audit re-examined after the funnel deferred or rejected it. MISSED when it reached
 * planning anyway; ENDED when it ended without reaching planning (the deferral or rejection held); PENDING while it
 * is still worked. `outcomesOf` (services/research/researchOperation.ts) and `researchDefects`
 * (services/improvement/scoreboard.ts) both read audits through this, so the two measurements cannot diverge. Pure.
 */
export function auditedOutcome(opening: OutcomeOpening | undefined): 'MISSED' | 'ENDED' | 'PENDING' {
  if (!opening) return 'PENDING';
  if (reachedPlanning(opening.state)) return 'MISSED';
  if (endedWithoutPlanning(opening.state)) return 'ENDED';
  return 'PENDING';
}

/**
 * What became of an advanced opening. Ready-family: USEFUL. Declined, or archived for any reason but supersession:
 * WASTED. A scouted direction archived as superseded was not refuted — its research informed the routes its goal
 * filed next (`goals/routeProposal.ts` supersedeScouts) — so its outcome is theirs: USEFUL when any successor route
 * of the same goal reached planning, WASTED only when every successor ended, PENDING while any is still worked (or
 * none is visible). A successor is another route opening of the same goal (its `external_record_id` prefix) filed
 * no earlier than the scout and not itself superseded. Pure.
 */
export function advancedOutcome(opening: OutcomeOpening | undefined, openings: readonly OutcomeOpening[]): 'USEFUL' | 'WASTED' | 'PENDING' {
  if (!opening) return 'PENDING';
  if (reachedPlanning(opening.state)) return 'USEFUL';
  if (!endedWithoutPlanning(opening.state)) return 'PENDING';
  if (!isSuperseded(opening)) return 'WASTED';
  const goalId = routeGoalOf(opening);
  if (!goalId) return 'PENDING';
  const prefix = goalRoutePrefix(goalId);
  const successors = openings.filter(
    (o) => o.id !== opening.id && (o.externalRecordId ?? '').startsWith(prefix) && !isSuperseded(o) && (!opening.createdAt || !o.createdAt || o.createdAt >= opening.createdAt),
  );
  if (successors.some((o) => reachedPlanning(o.state))) return 'USEFUL';
  if (successors.length > 0 && successors.every((o) => endedWithoutPlanning(o.state))) return 'WASTED';
  return 'PENDING';
}

export interface ScreeningPerformance {
  decided: number;
  /** Of what was advanced and has an outcome, the share that turned out useful. Null with nothing resolved. */
  advancePrecision: number | null;
  /** Of audited rejections/deferrals, the share an audit found valuable. Null with none audited. */
  auditMissRate: number | null;
  minutesPerUseful: number | null;
  unfamiliarUsefulShare: number | null;
  byMethod: Array<{ method: string; useful: number; wasted: number; missed: number; minutes: number; minutesPerUseful: number | null }>;
}

export function screeningPerformance(outcomes: readonly ScreeningOutcome[]): ScreeningPerformance {
  const advanced = outcomes.filter((o) => (o.decision === 'ADVANCE' || o.decision === 'READY') && (o.outcome === 'USEFUL' || o.outcome === 'WASTED'));
  const audited = outcomes.filter((o) => o.outcome === 'MISSED' || o.outcome === 'CONFIRMED');
  const useful = outcomes.filter((o) => o.outcome === 'USEFUL');
  const minutes = outcomes.reduce((s, o) => s + o.researchMinutes, 0);
  const methods = [...new Set(outcomes.map((o) => o.method))].sort();
  return {
    decided: outcomes.length,
    advancePrecision: advanced.length ? advanced.filter((o) => o.outcome === 'USEFUL').length / advanced.length : null,
    auditMissRate: audited.length ? audited.filter((o) => o.outcome === 'MISSED').length / audited.length : null,
    minutesPerUseful: useful.length ? minutes / useful.length : null,
    unfamiliarUsefulShare: useful.length ? useful.filter((o) => !o.familiar).length / useful.length : null,
    byMethod: methods.map((method) => {
      const mine = outcomes.filter((o) => o.method === method);
      const u = mine.filter((o) => o.outcome === 'USEFUL').length;
      const m = mine.reduce((s, o) => s + o.researchMinutes, 0);
      return {
        method,
        useful: u,
        wasted: mine.filter((o) => o.outcome === 'WASTED').length,
        missed: mine.filter((o) => o.outcome === 'MISSED').length,
        minutes: m,
        minutesPerUseful: u ? m / u : null,
      };
    }),
  };
}
