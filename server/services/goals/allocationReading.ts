/**
 * The goal plan's openings as opportunity models for marginal allocation (research-system §9: portfolio optimization
 * as a general planning capability, inside Brain's ordinary plan read).
 *
 * `evaluateGoalPortfolio` (portfolio.ts) already searches which combination most probably reaches the target. This
 * reads the same openings into `quant/allocation.ts` to say, beside it, how far each one is worth taking, whether one
 * opening alone is the stronger arrangement, what part of the objective nothing covers, and which research would
 * cover it. Nothing here invents a curve or a number:
 *
 *   * The established part of an opening's volume (its low bound) is the first tranche, valued at its pessimistic net
 *     (lowest price − highest direct cost). Volume above the established bound is a second tranche whose pessimistic
 *     value per unit is **zero** — those deals may not exist — and whose optimistic value is the best net. That is the
 *     honest shape of "diminishing returns" with no measured curve: a one-tranche opening is reported LINEAR_ONLY.
 *   * An input without any bound makes the opening unmodelled (listed, not guessed).
 *   * Owner hours bind only when the goal states them; capital is the goal's ceiling (or unbounded when none).
 *   * With no target (a starter plan), the objective is the arrangement's pessimistic value — no number is inserted.
 */
import { allocate, NO_POSITIVE_TRANCHE, type AllocationResult, type OpportunityModel, type Tranche } from '../quant/allocation.ts';
import type { PlannedOpening } from './portfolio.ts';
import type { ModelInput } from '../cash/goalScenario.ts';

const lowOf = (m: ModelInput): number | null => m.low ?? m.value;
const highOf = (m: ModelInput): number | null => m.high ?? m.value;

/**
 * The allocation's share of one plan read, as a count of arrangements evaluated: past it the best arrangement found is
 * reported as truncated. A count, not milliseconds, so a re-read of an unchanged plan reads the same plan under any
 * load (a 15 ms budget made two reads disagree on the Postgres suite, 2026-11-30). 4,000 evaluations stay inside the
 * ~20 ms the time budget was sized for at 80 openings (CI on 7c6ad44).
 */
export const ALLOCATION_MAX_EVALUATIONS = 4_000;

export interface AllocationReading {
  result: AllocationResult | null;
  /** Openings that could not be modelled, with the input that had no bound. */
  unmodelled: Array<{ opportunityId: string; title: string; missing: string[] }>;
  /** Units: the goal currency's major units, as the plan's inputs are. */
  unit: 'MAJOR';
}

/**
 * The deals an opening can actually win inside the window: the portfolio's own demand estimate (`DemandEstimate.deals`),
 * which already passes the market's volume through the shared outreach, the reply rate and the close rate. Production,
 * 2026-11-30 (goal wst_5e3a85b8ae85): reading the market's whole volume as units valued one opening at 8,148,606 sales
 * and $2.0bn — a number of buyers is not a number of sales.
 */
export interface ReachableDeals {
  low: number;
  high: number;
  /** Why the opening is in no combination (refused or held out), when it is not. */
  excluded: string | null;
}

export function openingModel(one: PlannedOpening, reachable: ReachableDeals | null = null): { model: OpportunityModel | null; missing: string[] } {
  if (reachable?.excluded) return { model: null, missing: [`not in any combination: ${reachable.excluded.slice(0, 160)}`] };
  const priceLow = lowOf(one.price);
  const priceHigh = highOf(one.price);
  const costLow = lowOf(one.directCost) ?? 0;
  const costHigh = highOf(one.directCost) ?? costLow;
  const capital = highOf(one.capital) ?? 0;
  const hours = lowOf(one.hours) ?? 0;
  const days = highOf(one.daysToCash);
  // Reachable deals when the portfolio estimated them; the market's own volume only bounds them, never replaces them.
  const marketLow = one.repeatable ? lowOf(one.volume) : 1;
  const marketHigh = one.repeatable ? highOf(one.volume) : 1;
  const volLow = reachable ? Math.min(reachable.low, marketLow ?? reachable.low) : marketLow;
  const volHigh = reachable ? Math.min(reachable.high, marketHigh ?? reachable.high) : marketHigh;
  const missing: string[] = [];
  if (priceLow === null || priceHigh === null) missing.push('price');
  if (days === null) missing.push('days to cash');
  if (volLow === null || volHigh === null) missing.push('volume');
  if (missing.length > 0) return { model: null, missing };
  const best = priceHigh! - costLow;
  const worst = priceLow! - costHigh;
  const base = { capitalPerUnit: capital, ownerHoursPerUnit: hours, daysToCash: days! };
  const established = Math.max(0, Math.floor(volLow!));
  const extra = Math.max(0, Math.floor(volHigh!) - established);
  const tranches: Tranche[] = [];
  if (established > 0) tranches.push({ ...base, units: established, netPerUnit: { low: worst, high: best } });
  if (extra > 0) tranches.push({ ...base, units: extra, netPerUnit: { low: Math.min(0, worst), high: best } });
  if (tranches.length === 0) return { model: null, missing: ['volume (no deal established at any bound)'] };
  return {
    model: {
      id: one.opportunity.id,
      title: one.opportunity.title,
      tranches,
      // Everything on the shared cold outreach fails together when that channel fails (portfolio.ts's correlation).
      riskGroups: [one.channel?.riskGroup ?? 'shared-outreach'],
    },
    missing: [],
  };
}

export function allocationReading(input: {
  openings: readonly PlannedOpening[];
  /** What the goal still needs, major units; null for a goal with no target. */
  remaining: number | null;
  daysLeft: number | null;
  capitalCeiling: number | null;
  hours: number | null;
  /** The portfolio's demand estimates for the same openings, by opportunity id: what bounds each opening's units. */
  reachable?: ReadonlyMap<string, ReachableDeals>;
}): AllocationReading {
  const models: OpportunityModel[] = [];
  const unmodelled: AllocationReading['unmodelled'] = [];
  const seen = new Set<string>();
  for (const one of input.openings) {
    // One opening, one model: the same opening twice in a reading is counted once.
    if (seen.has(one.opportunity.id)) continue;
    seen.add(one.opportunity.id);
    const reach = input.reachable?.get(one.opportunity.id) ?? null;
    // With demand estimated, an opening the estimate does not cover is not sized from the market alone.
    const { model, missing } = input.reachable && !reach ? { model: null, missing: ['no demand estimate (deals reachable through outreach)'] } : openingModel(one, reach);
    if (model) models.push(model);
    else unmodelled.push({ opportunityId: one.opportunity.id, title: one.opportunity.title, missing });
  }
  if (models.length === 0) return { result: null, unmodelled, unit: 'MAJOR' };
  const result = allocate(
    {
      opportunities: models,
      target: input.remaining !== null && input.remaining > 0 ? input.remaining : null,
      horizonDays: input.daysLeft,
      startingCapital: input.capitalCeiling ?? Number.MAX_SAFE_INTEGER,
      ownerHours: input.hours,
    },
    // The plan read is synchronous work beside the server's requests (§90): the allocation gets a bounded slice.
    { maxEvaluations: ALLOCATION_MAX_EVALUATIONS },
  );
  return { result, unmodelled, unit: 'MAJOR' };
}

/** The reading in the compact form a plan record and a report carry. */
export function allocationSummary(r: AllocationReading): Record<string, unknown> | null {
  if (!r.result) return r.unmodelled.length ? { unmodelled: r.unmodelled } : null;
  const x = r.result;
  return {
    method: x.method,
    truncated: x.truncated,
    objective: x.objective,
    preferred: x.preferred,
    preferredBecause: x.preferredBecause,
    value: x.best.value,
    ownerHours: x.best.ownerHours,
    peakCapital: x.best.peakCapital,
    levels: x.allocations.filter((a) => a.level > 0).map((a) => ({ id: a.id, level: a.level, units: a.units, value: a.value, curve: a.curve, limitedBy: a.limitedBy })),
    notRun: x.allocations.filter((a) => a.level === 0).map((a) => ({ id: a.id, limitedBy: a.limitedBy })),
    binding: x.binding,
    remainder: x.remainder,
    concentration: x.concentration,
    researchRequests: x.researchRequests,
    examined: x.examined,
    unmodelled: r.unmodelled,
  };
}

/**
 * The openings the portfolio's own marginal allocation excluded on value (`quant/allocation.ts`): run at no level,
 * because no tranche of theirs has positive pessimistic value. Read from the allocation summary the portfolio carries
 * (`allocationSummary`'s `notRun`); a portfolio without one excludes nothing. Pure.
 */
export function allocatorExcluded(portfolio: { allocation?: Record<string, unknown> | null } | null | undefined): Set<string> {
  const notRun = (portfolio?.allocation as { notRun?: unknown } | null | undefined)?.notRun;
  if (!Array.isArray(notRun)) return new Set();
  return new Set(
    notRun
      .filter((one): one is { id: string; limitedBy: string } => !!one && typeof one === 'object' && typeof (one as { id?: unknown }).id === 'string' && (one as { limitedBy?: unknown }).limitedBy === NO_POSITIVE_TRANCHE)
      .map((one) => one.id),
  );
}
