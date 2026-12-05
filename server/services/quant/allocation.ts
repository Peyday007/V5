/**
 * Marginal allocation across opportunities: how far to take each one, and which combination to run
 * (research-system assignment §8–§9; a general Brain planning capability, not a research-only one).
 *
 * Pure. `optimizePortfolio` (portfolio.ts) answers "which combination most probably reaches the target" by simulating
 * worlds; it treats an activity's scale as fixed (or three outreach shares) and its returns as linear up to a cap.
 * This answers the question it cannot: **the economically attractive extent of each opportunity**, when returns
 * diminish, buyers overlap, capacity is shared and capital is recycled — and therefore whether one opportunity or a
 * combination is stronger, and what part of an objective nothing currently covers.
 *
 *   * An opportunity is a sequence of **tranches** (its scale curve): each a step of units with its own bounded net per
 *     unit, capital, owner hours, shared resources and buyers. Marginal returns, saturation and capacity limits are
 *     the curve. Nothing invents a curve: a model with one tranche is linear and says so (`curve: 'LINEAR_ONLY'`).
 *   * The search is exact (branch and bound over levels) up to `EXACT_LIMIT` level combinations, and a marginal-
 *     benefit greedy beyond it, labelled as such. Values are bounded scenarios: the plan is chosen on the *low*
 *     (pessimistic) bound and the high bound is reported beside it, never blended into a point.
 *   * Buyer pools, shared resources and mutual exclusions are counted once across the whole arrangement, so revenue or
 *     capacity is never double-counted. A synergy (a shared channel's fixed cost) is credited once when both run.
 *   * Capital is simulated over time: a tranche starts only when cash is on hand, and cash returned by an earlier
 *     tranche funds a later one (reinvestment). Dependencies sequence starts after the dependency's first cash.
 *   * With a target, the arrangement reaches it at the least scarce use; short of it, the **remainder** and what
 *     binds are named and turned into research requests. Without a target, total pessimistic value is maximised —
 *     no placeholder number is inserted.
 *   * Concentration and correlated failure are measured and reported; diversification is never forced. Among
 *     arrangements of equal value the less concentrated one is preferred.
 */

export interface Bound {
  low: number;
  high: number;
}

export interface Tranche {
  /** Units in this step (sales, placements, lots, …). */
  units: number;
  /** Net contribution per unit after direct costs, minor units, bounded. */
  netPerUnit: Bound;
  capitalPerUnit: number;
  ownerHoursPerUnit: number;
  /** Shared capacity used per unit, by resource id (worker hours, compute hours, outreach sends, …). */
  resourcesPerUnit?: Record<string, number>;
  /** Buyers consumed per unit, by buyer pool id (overlapping demand is a shared pool). */
  buyersPerUnit?: Record<string, number>;
  /** Days from the tranche's start until its cash arrives. */
  daysToCash: number;
}

export interface OpportunityModel {
  id: string;
  title: string;
  tranches: readonly Tranche[];
  /** Fixed set-up cost and hours paid once if the opportunity runs at all. */
  fixedCost?: number;
  fixedOwnerHours?: number;
  /** Whether tranches run one after another (a cycle scaled by repetition) or all from day 0. */
  sequential?: boolean;
  /** Correlated failure: opportunities in one group fail together. */
  riskGroups?: readonly string[];
  /** Opportunities that must run (at level ≥ 1) before this one can start; its start waits for their first cash. */
  dependsOn?: readonly string[];
  /** Opportunities that cannot run beside this one (the same deal under two framings, a conflicting commitment). */
  excludes?: readonly string[];
  /** Fixed cost saved when this runs beside another (shared channel, shared supplier onboarding). */
  synergies?: ReadonlyArray<{ with: string; saves: number }>;
}

export interface AllocationProblem {
  opportunities: readonly OpportunityModel[];
  /** Money target in minor units, or null when the objective states none. Never defaulted. */
  target: number | null;
  /** Horizon in days: cash arriving later does not count. Null when the objective states none. */
  horizonDays: number | null;
  startingCapital: number;
  /** Owner hours available; null when the objective does not bound them. */
  ownerHours: number | null;
  /** Shared resource capacity by id; a resource with no entry is unbounded. */
  capacity?: Record<string, number>;
  /** Buyer pool sizes by id. */
  buyerPools?: Record<string, number>;
}

export interface OpportunityAllocation {
  id: string;
  level: number;
  units: number;
  value: Bound;
  capital: number;
  ownerHours: number;
  /** Marginal pessimistic net per unit of each tranche — the return curve. */
  marginal: number[];
  /** The highest level whose marginal pessimistic contribution is positive: the attractive extent on its own. */
  attractiveLevel: number;
  /** Why it stops where it does in this arrangement. */
  limitedBy: string;
  curve: 'DIMINISHING' | 'CONSTANT' | 'LINEAR_ONLY' | 'INCREASING';
  firstCashDay: number | null;
}

export interface Arrangement {
  levels: Record<string, number>;
  value: Bound;
  ownerHours: number;
  peakCapital: number;
  lastCashDay: number | null;
  feasible: boolean;
  infeasibleBecause: string | null;
}

export interface ResearchRequest {
  kind: 'MORE_BUYERS' | 'MORE_CAPACITY' | 'CAPITAL_LIGHT_OPPORTUNITY' | 'BOUND_NEXT_TRANCHE' | 'NEW_OPPORTUNITY' | 'FASTER_CASH';
  subject: string;
  why: string;
}

export interface AllocationResult {
  method: 'EXACT' | 'GREEDY_MARGINAL';
  /** True when the time budget ended the search: the arrangement is the best found, not proven best. */
  truncated: boolean;
  objective: 'REACH_TARGET' | 'MAXIMISE_PESSIMISTIC_VALUE';
  best: Arrangement;
  allocations: OpportunityAllocation[];
  /** Each opportunity alone at its best feasible level, for comparison. */
  singles: Array<{ id: string; arrangement: Arrangement }>;
  /** SINGLE when one opportunity alone is as strong as the best combination; COMBINATION otherwise. */
  preferred: 'SINGLE' | 'COMBINATION' | 'NONE';
  preferredBecause: string;
  /** Largest single opportunity's share of the pessimistic value, and value at risk per risk group. */
  concentration: { largestShare: number | null; largestId: string | null; byRiskGroup: Array<{ group: string; valueAtRisk: number }> };
  /** Constraints that bind the best arrangement. */
  binding: string[];
  /** target − pessimistic value, when a target exists and is not reached; null otherwise. */
  remainder: number | null;
  researchRequests: ResearchRequest[];
  /** Combinations examined (for the glass-ball record). */
  examined: number;
}

/** Above this many level combinations the search is greedy and says so. */
export const EXACT_LIMIT = 1_000;

const unitsAt = (o: OpportunityModel, level: number) => o.tranches.slice(0, level).reduce((s, t) => s + t.units, 0);

/** The arrangement at given levels, simulated in time: capital, reinvestment, dependencies, pools, capacity. */
export function evaluateArrangement(problem: AllocationProblem, levels: Record<string, number>): Arrangement {
  const byId = new Map(problem.opportunities.map((o) => [o.id, o]));
  const running = problem.opportunities.filter((o) => (levels[o.id] ?? 0) > 0);
  const fail = (why: string): Arrangement => ({ levels, value: { low: 0, high: 0 }, ownerHours: 0, peakCapital: 0, lastCashDay: null, feasible: false, infeasibleBecause: why });

  for (const o of running) {
    for (const ex of o.excludes ?? []) if ((levels[ex] ?? 0) > 0) return fail(`${o.id} excludes ${ex}`);
    for (const dep of o.dependsOn ?? []) if ((levels[dep] ?? 0) <= 0) return fail(`${o.id} depends on ${dep}, which is not running`);
  }

  // Shared pools and capacity, counted once across the arrangement.
  const used: Record<string, number> = {};
  const buyers: Record<string, number> = {};
  let hours = 0;
  for (const o of running) {
    hours += o.fixedOwnerHours ?? 0;
    for (const t of o.tranches.slice(0, levels[o.id])) {
      hours += t.ownerHoursPerUnit * t.units;
      for (const [r, n] of Object.entries(t.resourcesPerUnit ?? {})) used[r] = (used[r] ?? 0) + n * t.units;
      for (const [p, n] of Object.entries(t.buyersPerUnit ?? {})) buyers[p] = (buyers[p] ?? 0) + n * t.units;
    }
  }
  if (problem.ownerHours !== null && hours > problem.ownerHours + 1e-9) return fail(`owner hours ${hours} exceed ${problem.ownerHours}`);
  for (const [r, n] of Object.entries(used)) {
    const cap = problem.capacity?.[r];
    if (cap !== undefined && n > cap + 1e-9) return fail(`resource ${r}: ${n} used of ${cap}`);
  }
  for (const [p, n] of Object.entries(buyers)) {
    const size = problem.buyerPools?.[p];
    if (size !== undefined && n > size + 1e-9) return fail(`buyer pool ${p}: ${n} buyers needed of ${size} (counted once across opportunities)`);
  }

  // Timeline: starts and cash events. Dependencies start after their dependency's first cash.
  type Ev = { day: number; kind: 'START' | 'CASH'; capital: number; low: number; high: number };
  const firstCash = new Map<string, number>();
  const events: Ev[] = [];
  const startOf = new Map<string, number>();
  const order = topo(running, byId);
  if (!order) return fail('dependencies form a cycle');
  for (const o of order) {
    const start = Math.max(0, ...(o.dependsOn ?? []).map((d) => firstCash.get(d) ?? 0));
    startOf.set(o.id, start);
    let t0 = start;
    const fixed = o.fixedCost ?? 0;
    const saved = (o.synergies ?? []).filter((s) => (levels[s.with] ?? 0) > 0 && o.id < s.with).reduce((s, x) => s + x.saves, 0);
    // The fixed cost is spent at the start and settled (net of any synergy) when the first tranche pays.
    const settle = start + (o.tranches[0]?.daysToCash ?? 0);
    events.push({ day: start, kind: 'START', capital: fixed, low: 0, high: 0 });
    events.push({ day: settle, kind: 'CASH', capital: fixed, low: -fixed + saved, high: -fixed + saved });
    for (const t of o.tranches.slice(0, levels[o.id])) {
      const capital = t.capitalPerUnit * t.units;
      events.push({ day: t0, kind: 'START', capital, low: 0, high: 0 });
      const cashDay = t0 + t.daysToCash;
      events.push({ day: cashDay, kind: 'CASH', capital, low: t.netPerUnit.low * t.units, high: t.netPerUnit.high * t.units });
      if (!firstCash.has(o.id)) firstCash.set(o.id, cashDay);
      if (o.sequential) t0 = cashDay;
    }
  }
  // Cash before starts on the same day: money that arrives in the morning can fund the afternoon.
  events.sort((a, b) => a.day - b.day || (a.kind === b.kind ? 0 : a.kind === 'CASH' ? -1 : 1));
  let cash = problem.startingCapital;
  let outstanding = 0;
  let peak = 0;
  let low = 0;
  let high = 0;
  let last: number | null = null;
  for (const e of events) {
    if (e.kind === 'START') {
      if (e.capital > cash + 1e-9) return fail(`capital: ${e.capital} needed on day ${e.day}, ${Math.max(0, cash)} on hand`);
      cash -= e.capital;
      outstanding += e.capital;
      peak = Math.max(peak, outstanding);
    } else {
      // The pessimistic return funds what comes next; capital comes back with it.
      cash += e.capital + e.low;
      outstanding -= e.capital;
      if (problem.horizonDays === null || e.day <= problem.horizonDays) {
        low += e.low;
        high += e.high;
        if (e.low !== 0 || e.high !== 0) last = Math.max(last ?? 0, e.day);
      }
    }
  }
  return { levels, value: { low, high }, ownerHours: hours, peakCapital: peak, lastCashDay: last, feasible: true, infeasibleBecause: null };
}

function topo(running: readonly OpportunityModel[], byId: Map<string, OpportunityModel>): OpportunityModel[] | null {
  const out: OpportunityModel[] = [];
  const state = new Map<string, 1 | 2>();
  const visit = (o: OpportunityModel): boolean => {
    const s = state.get(o.id);
    if (s === 2) return true;
    if (s === 1) return false;
    state.set(o.id, 1);
    for (const d of o.dependsOn ?? []) {
      const dep = byId.get(d);
      if (dep && running.includes(dep) && !visit(dep)) return false;
    }
    state.set(o.id, 2);
    out.push(o);
    return true;
  };
  for (const o of [...running].sort((a, b) => (a.id < b.id ? -1 : 1))) if (!visit(o)) return null;
  return out;
}

/**
 * Which arrangement is better under the objective. With a target: reaching it on the pessimistic bound beats not
 * reaching it; among those that reach, fewer owner hours, then earlier last cash, then less peak capital; among those
 * that do not, more pessimistic value. Without a target: more pessimistic value, then fewer owner hours, then earlier
 * cash. Ties go to the less concentrated arrangement — preference, never a forced split.
 */
export function better(a: Arrangement, b: Arrangement, target: number | null, concentration: (x: Arrangement) => number): boolean {
  if (a.feasible !== b.feasible) return a.feasible;
  const eps = 1e-6;
  if (target !== null) {
    const ra = a.value.low >= target - eps;
    const rb = b.value.low >= target - eps;
    if (ra !== rb) return ra;
    if (ra) {
      if (Math.abs(a.ownerHours - b.ownerHours) > eps) return a.ownerHours < b.ownerHours;
      if ((a.lastCashDay ?? Infinity) !== (b.lastCashDay ?? Infinity)) return (a.lastCashDay ?? Infinity) < (b.lastCashDay ?? Infinity);
      if (Math.abs(a.peakCapital - b.peakCapital) > eps) return a.peakCapital < b.peakCapital;
      return concentration(a) < concentration(b) - eps;
    }
  }
  if (Math.abs(a.value.low - b.value.low) > eps) return a.value.low > b.value.low;
  if (Math.abs(a.ownerHours - b.ownerHours) > eps) return a.ownerHours < b.ownerHours;
  if ((a.lastCashDay ?? Infinity) !== (b.lastCashDay ?? Infinity)) return (a.lastCashDay ?? Infinity) < (b.lastCashDay ?? Infinity);
  return concentration(a) < concentration(b) - eps;
}

function valueOf(problem: AllocationProblem, id: string, level: number): number {
  const o = problem.opportunities.find((x) => x.id === id)!;
  if (level === 0) return 0;
  return o.tranches.slice(0, level).reduce((s, t) => s + t.netPerUnit.low * t.units, 0) - (o.fixedCost ?? 0);
}

function largestShare(problem: AllocationProblem, a: Arrangement): number {
  if (a.value.low <= 0) return 0;
  return Math.max(0, ...Object.entries(a.levels).map(([id, l]) => valueOf(problem, id, l) / a.value.low));
}

/** The best arrangement. */
export function allocate(problem: AllocationProblem, options: { budgetMs?: number; maxEvaluations?: number } = {}): AllocationResult {
  // A bound, shared by the search: past it the search stops with the best arrangement found and says so. A count of
  // arrangements evaluated (`maxEvaluations`) is deterministic — the same inputs give the same plan whatever the load;
  // a wall-clock budget (`budgetMs`) is not, so a plan read must not use it (Postgres suite on 5a40f60, 2026-11-30:
  // two reads of one plan examined 729 and 637 arrangements and disagreed).
  const deadline = options.budgetMs !== undefined ? performance.now() + options.budgetMs : Infinity;
  const evaluationCap = options.maxEvaluations ?? Infinity;
  let truncated = false;
  const over = () => (examined >= evaluationCap || performance.now() > deadline ? (truncated = true) : false);
  const ops = [...problem.opportunities].sort((a, b) => (a.id < b.id ? -1 : 1));
  const conc = (a: Arrangement) => largestShare(problem, a);
  const zero = Object.fromEntries(ops.map((o) => [o.id, 0]));
  let best = evaluateArrangement(problem, zero);
  let examined = 1;
  const space = ops.reduce((s, o) => s * (o.tranches.length + 1), 1);
  const method: AllocationResult['method'] = space <= EXACT_LIMIT ? 'EXACT' : 'GREEDY_MARGINAL';

  if (method === 'EXACT') {
    // Optimistic remaining value per suffix, for pruning: no arrangement can exceed what every remaining opportunity
    // contributes at its best positive pessimistic level.
    const bestPossible = ops.map((o) => Math.max(0, ...o.tranches.map((_, i) => valueOf(problem, o.id, i + 1))) + (o.synergies ?? []).reduce((s, x) => s + Math.max(0, x.saves), 0));
    const suffix = ops.map((_, i) => bestPossible.slice(i).reduce((s, x) => s + x, 0));
    const levels: Record<string, number> = { ...zero };
    const walk = (i: number, partial: number) => {
      if (truncated || over()) return;
      if (i === ops.length) {
        examined += 1;
        const a = evaluateArrangement(problem, { ...levels });
        if (better(a, best, problem.target, conc)) best = a;
        return;
      }
      // Prune only when the objective is pure value and even the optimistic remainder cannot beat the incumbent.
      if (best.feasible && partial + suffix[i]! < best.value.low - 1e-6 && (problem.target === null || best.value.low < problem.target)) return;
      const o = ops[i]!;
      for (let l = 0; l <= o.tranches.length; l++) {
        levels[o.id] = l;
        // Optimistic: a synergy may be credited, so the partial bound includes it.
        walk(i + 1, partial + valueOf(problem, o.id, l) + (l > 0 ? (o.synergies ?? []).reduce((s, x) => s + Math.max(0, x.saves), 0) : 0));
      }
      levels[o.id] = 0;
    };
    walk(0, 0);
  } else {
    // Greedy by marginal pessimistic value: repeatedly take the next tranche with the largest feasible gain.
    const levels: Record<string, number> = { ...zero };
    for (;;) {
      if (over()) break;
      let pick: { id: string; a: Arrangement } | null = null;
      for (const o of ops) {
        if (levels[o.id]! >= o.tranches.length) continue;
        const a = evaluateArrangement(problem, { ...levels, [o.id]: levels[o.id]! + 1 });
        examined += 1;
        if (!a.feasible) continue;
        if (!pick || better(a, pick.a, null, conc)) pick = { id: o.id, a };
      }
      if (!pick || pick.a.value.low <= best.value.low + 1e-9) break;
      levels[pick.id] = levels[pick.id]! + 1;
      best = pick.a;
      if (problem.target !== null && best.value.low >= problem.target) break;
    }
  }

  // Singles: each opportunity alone at its best level.
  const singles = ops.map((o) => {
    let s = evaluateArrangement(problem, zero);
    for (let l = 1; l <= o.tranches.length; l++) {
      const a = evaluateArrangement(problem, { ...zero, [o.id]: l });
      examined += 1;
      if (better(a, s, problem.target, conc)) s = a;
    }
    return { id: o.id, arrangement: s };
  });
  const bestSingle = singles.reduce<{ id: string; arrangement: Arrangement } | null>((acc, s) => (!acc || better(s.arrangement, acc.arrangement, problem.target, conc) ? s : acc), null);
  const runningCount = Object.values(best.levels).filter((l) => l > 0).length;
  let preferred: AllocationResult['preferred'] = 'NONE';
  let preferredBecause = 'no opportunity has positive pessimistic value at any feasible level';
  if (runningCount === 1) {
    preferred = 'SINGLE';
    preferredBecause = 'one opportunity alone is at least as strong as every combination examined';
  } else if (runningCount > 1) {
    const singleIsAsGood = bestSingle && !better(best, bestSingle.arrangement, problem.target, conc);
    preferred = singleIsAsGood ? 'SINGLE' : 'COMBINATION';
    preferredBecause = singleIsAsGood
      ? `${bestSingle!.id} alone is as strong as the combination`
      : `the combination's pessimistic value ${best.value.low} exceeds the best single (${bestSingle?.id}: ${bestSingle?.arrangement.value.low ?? 0})`;
    if (singleIsAsGood) best = bestSingle!.arrangement;
  }

  const allocations = ops.map((o) => allocationOf(problem, o, best));
  const binding = bindingOf(problem, best);
  const remainder = problem.target !== null && best.value.low < problem.target ? problem.target - best.value.low : null;
  const byGroup = new Map<string, number>();
  for (const o of ops) for (const g of o.riskGroups ?? []) byGroup.set(g, (byGroup.get(g) ?? 0) + valueOf(problem, o.id, best.levels[o.id] ?? 0));
  const shares = Object.entries(best.levels).filter(([, l]) => l > 0).map(([id, l]) => ({ id, v: valueOf(problem, id, l) }));
  const largest = shares.sort((a, b) => b.v - a.v)[0];
  return {
    method,
    truncated,
    objective: problem.target === null ? 'MAXIMISE_PESSIMISTIC_VALUE' : 'REACH_TARGET',
    best,
    allocations,
    singles,
    preferred,
    preferredBecause,
    concentration: {
      largestShare: largest && best.value.low > 0 ? largest.v / best.value.low : null,
      largestId: largest?.id ?? null,
      byRiskGroup: [...byGroup.entries()].map(([group, valueAtRisk]) => ({ group, valueAtRisk })).sort((a, b) => b.valueAtRisk - a.valueAtRisk),
    },
    binding,
    remainder,
    researchRequests: remainder !== null || problem.target === null ? researchFor(problem, best, allocations, binding, remainder) : [],
    examined,
  };
}

/**
 * The allocator's exclusion of an opportunity on value: not one of its tranches is worth anything at the pessimistic
 * end, so no arrangement should run it. A plan reads this to refuse a combination that still counts it.
 */
export const NO_POSITIVE_TRANCHE = 'no tranche has positive pessimistic value';

function allocationOf(problem: AllocationProblem, o: OpportunityModel, best: Arrangement): OpportunityAllocation {
  const level = best.levels[o.id] ?? 0;
  const marginal = o.tranches.map((t) => t.netPerUnit.low);
  let attractiveLevel = 0;
  for (let l = 1; l <= o.tranches.length; l++) if (marginal[l - 1]! > 0) attractiveLevel = l;
  const curve: OpportunityAllocation['curve'] =
    marginal.length <= 1 ? 'LINEAR_ONLY' : marginal.every((m, i) => i === 0 || m <= marginal[i - 1]! + 1e-9) ? (marginal.every((m) => Math.abs(m - marginal[0]!) < 1e-9) ? 'CONSTANT' : 'DIMINISHING') : 'INCREASING';
  let limitedBy: string;
  if (level === o.tranches.length) limitedBy = o.tranches.length === 1 ? 'its only modelled tranche is taken' : 'its whole modelled curve is taken (saturation)';
  else if (level >= attractiveLevel) limitedBy = level === 0 && attractiveLevel === 0 ? NO_POSITIVE_TRANCHE : 'the next tranche’s pessimistic marginal value is not positive (diminishing returns)';
  else {
    const next = evaluateArrangement(problem, { ...best.levels, [o.id]: level + 1 });
    limitedBy = next.feasible ? 'a stronger use of the shared resources exists' : next.infeasibleBecause!;
  }
  const v = level === 0 ? { low: 0, high: 0 } : { low: valueOf(problem, o.id, level), high: o.tranches.slice(0, level).reduce((s, t) => s + t.netPerUnit.high * t.units, 0) - (o.fixedCost ?? 0) };
  return {
    id: o.id,
    level,
    units: unitsAt(o, level),
    value: v,
    capital: o.tranches.slice(0, level).reduce((s, t) => s + t.capitalPerUnit * t.units, 0) + (level > 0 ? (o.fixedCost ?? 0) : 0),
    ownerHours: level === 0 ? 0 : (o.fixedOwnerHours ?? 0) + o.tranches.slice(0, level).reduce((s, t) => s + t.ownerHoursPerUnit * t.units, 0),
    marginal,
    attractiveLevel,
    limitedBy,
    curve,
    firstCashDay: level === 0 ? null : o.tranches[0]!.daysToCash,
  };
}

function bindingOf(problem: AllocationProblem, best: Arrangement): string[] {
  const out: string[] = [];
  for (const o of problem.opportunities) {
    const l = best.levels[o.id] ?? 0;
    if (l >= o.tranches.length) continue;
    const next = evaluateArrangement(problem, { ...best.levels, [o.id]: l + 1 });
    if (!next.feasible && next.infeasibleBecause) {
      const head = next.infeasibleBecause.split(':')[0]!.replace(/ \d.*$/, '');
      if (!out.includes(head)) out.push(head);
    }
  }
  return out.sort();
}

function researchFor(problem: AllocationProblem, best: Arrangement, allocations: readonly OpportunityAllocation[], binding: readonly string[], remainder: number | null): ResearchRequest[] {
  const out: ResearchRequest[] = [];
  for (const b of binding) {
    if (b.startsWith('buyer pool')) out.push({ kind: 'MORE_BUYERS', subject: b.replace('buyer pool ', ''), why: 'the shared buyer pool is exhausted; more reachable buyers would let a saturated opportunity scale' });
    else if (b.startsWith('resource')) out.push({ kind: 'MORE_CAPACITY', subject: b.replace('resource ', ''), why: 'shared capacity binds; an opportunity that does not use it, or more of it, would add value' });
    else if (b.startsWith('capital')) out.push({ kind: 'CAPITAL_LIGHT_OPPORTUNITY', subject: 'capital', why: 'capital binds; an opportunity paid before it spends (or faster cash for reinvestment) would add value' });
    else if (b.startsWith('owner hours')) out.push({ kind: 'MORE_CAPACITY', subject: 'owner hours', why: 'owner hours bind; delegated or automated fulfilment would add value' });
  }
  for (const a of allocations) {
    const o = problem.opportunities.find((x) => x.id === a.id)!;
    const next = o.tranches[a.level];
    if (next && next.netPerUnit.low <= 0 && next.netPerUnit.high > 0) {
      out.push({ kind: 'BOUND_NEXT_TRANCHE', subject: a.id, why: `its next tranche is worth ${next.netPerUnit.low}…${next.netPerUnit.high} per unit; narrowing that bound decides whether to scale it` });
    }
  }
  if (problem.horizonDays !== null && best.lastCashDay !== null && remainder !== null && problem.opportunities.some((o) => o.tranches.some((t) => t.daysToCash > problem.horizonDays!))) {
    out.push({ kind: 'FASTER_CASH', subject: 'horizon', why: 'some modelled cash arrives after the horizon; a faster-paying variant would count' });
  }
  if (remainder !== null || out.length === 0) {
    out.push({
      kind: 'NEW_OPPORTUNITY',
      subject: remainder !== null ? `remainder ${remainder}` : 'unused capacity',
      why: remainder !== null ? `the best arrangement leaves ${remainder} of the target uncovered; research opportunities that use the non-binding resources` : 'no target: research opportunities that use the capacity the arrangement leaves idle',
    });
  }
  return out;
}

/** What changes when an opportunity's model changes (underperformance, new evidence): the old and new levels. */
export function reallocate(previous: Record<string, number>, problem: AllocationProblem): { result: AllocationResult; changed: Array<{ id: string; from: number; to: number }> } {
  const result = allocate(problem);
  const ids = new Set([...Object.keys(previous), ...Object.keys(result.best.levels)]);
  const changed = [...ids]
    .map((id) => ({ id, from: previous[id] ?? 0, to: result.best.levels[id] ?? 0 }))
    .filter((c) => c.from !== c.to)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return { result, changed };
}
