/**
 * The commercial opportunity model (research-system assignment §8), read off what Brain already holds about an
 * opening — the engine card's entries (`cash/engineCard.ts`: card columns, gated card facts, estimates with their
 * basis) and the plan's marginal allocation (`quant/allocation.ts`) — never a second model store.
 *
 * Pure. Each of the nineteen dimensions the owner listed is answered from the entries that bear on it, with its
 * status (FACT / ESTIMATE / DECISION / UNKNOWN, as the card records it) and, where it is unknown, the task that would
 * resolve it — so "remaining uncertainty and how it could be resolved" is a list, not prose. Quality is never reduced
 * to viable/nonviable: the model reports how established each dimension is, and the allocation reports how the
 * opportunity changes with the resources committed (its curve, attractive extent and what limits it).
 */

export type DimensionStatus = 'FACT' | 'ESTIMATE' | 'DECISION' | 'UNKNOWN';

export interface CardEntryLike {
  key: string;
  label: string;
  value: string | null;
  kind: DimensionStatus;
  task: string;
  claimId?: string | null;
  basis?: string | null;
}

/** The nineteen dimensions of §8, each with the card and engine entries that answer it. */
export const OPPORTUNITY_DIMENSIONS = [
  { key: 'activity', label: 'What commercial activity exists', from: ['buyingEvidence', 'offer'] },
  { key: 'monetize', label: 'What we could sell or monetize', from: ['offer', 'captureMechanism'] },
  { key: 'payer', label: 'Who would pay', from: ['payer'] },
  { key: 'why', label: 'Why they would pay', from: ['buyingEvidence', 'acceptance'] },
  { key: 'access', label: 'How accessible those buyers are', from: ['access', 'acquisitionAccess'] },
  { key: 'acquisition', label: 'What acquisition mechanisms are available', from: ['acquisitionAccess', 'access', 'conversionRates'] },
  { key: 'payment', label: 'How payment occurs', from: ['price', 'cashDates'] },
  { key: 'fulfilment', label: 'How fulfillment occurs', from: ['fulfillment', 'delivery', 'fulfilmentModel'] },
  { key: 'dependencies', label: 'Required capabilities and dependencies', from: ['eligibility', 'laborNeeds', 'phoneDependency'] },
  { key: 'costs', label: 'Complete costs', from: ['directCosts', 'economics'] },
  { key: 'capital', label: 'Required capital', from: ['requiredCapital', 'exposure'] },
  { key: 'timeToPayment', label: 'Time to payment', from: ['timeToFirstCash', 'cashDates'] },
  { key: 'ownerInvolvement', label: 'Required owner involvement', from: ['hours'] },
  { key: 'obligations', label: 'Recurring obligations', from: ['acceptance', 'laborNeeds'] },
  { key: 'exposure', label: 'Financial exposure', from: ['exposure', 'requiredCapital'] },
  { key: 'capacity', label: 'Available capacity', from: ['buyerVolume', 'laborNeeds'] },
  { key: 'scalability', label: 'Scalability', from: ['scalingLever', 'buyerVolume'] },
  { key: 'limits', label: 'Factors limiting additional revenue', from: ['bottleneck', 'buyerVolume'] },
  { key: 'failure', label: 'Material failure conditions', from: ['disqualifiers', 'exitEvidence'] },
] as const;

export interface DimensionReading {
  key: string;
  label: string;
  status: DimensionStatus;
  value: string | null;
  /** The card entries it was read from, and the gated claim when one establishes it. */
  sources: Array<{ entry: string; kind: DimensionStatus; claimId: string | null }>;
  /** What would resolve it, when it is not established by a fact. */
  resolveBy: string | null;
}

export interface AllocationView {
  level: number;
  units: number;
  value: { low: number; high: number };
  curve: string;
  limitedBy: string;
  marginal?: number[];
}

export interface OpportunityModelView {
  opportunityId: string;
  dimensions: DimensionReading[];
  /** Counts per status: how developed the model is, never a viable/nonviable verdict. */
  development: Record<DimensionStatus, number>;
  /** How it changes with resources committed, when the plan's allocation modelled it. */
  scale: AllocationView | null;
  /** Remaining uncertainty, most decisive first (unknowns before estimates), each with how to resolve it. */
  uncertainty: Array<{ dimension: string; status: DimensionStatus; resolveBy: string }>;
}

const RANK: Record<DimensionStatus, number> = { FACT: 3, DECISION: 2, ESTIMATE: 1, UNKNOWN: 0 };

export function opportunityModelOf(opportunityId: string, entries: readonly CardEntryLike[], scale: AllocationView | null = null): OpportunityModelView {
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const dimensions: DimensionReading[] = OPPORTUNITY_DIMENSIONS.map((d) => {
    const found = d.from.map((k) => byKey.get(k)).filter((e): e is CardEntryLike => !!e);
    // The dimension is as established as its best-established answered entry.
    const answered = found.filter((e) => e.value !== null && e.kind !== 'UNKNOWN').sort((a, b) => RANK[b.kind] - RANK[a.kind]);
    const best = answered[0] ?? null;
    const status: DimensionStatus = best ? best.kind : 'UNKNOWN';
    const open = found.find((e) => e.value === null || e.kind === 'UNKNOWN') ?? found[0] ?? null;
    return {
      key: d.key,
      label: d.label,
      status,
      value: best?.value ?? null,
      sources: found.map((e) => ({ entry: e.key, kind: e.value === null ? 'UNKNOWN' : e.kind, claimId: e.claimId ?? null })),
      resolveBy: status === 'FACT' ? null : (open?.task ?? `research ${d.label.toLowerCase()}`),
    };
  });
  const development: Record<DimensionStatus, number> = { FACT: 0, DECISION: 0, ESTIMATE: 0, UNKNOWN: 0 };
  for (const d of dimensions) development[d.status] += 1;
  const uncertainty = dimensions
    .filter((d) => d.status === 'UNKNOWN' || d.status === 'ESTIMATE')
    .sort((a, b) => RANK[a.status] - RANK[b.status])
    .map((d) => ({ dimension: d.label, status: d.status, resolveBy: d.resolveBy! }));
  return { opportunityId, dimensions, development, scale, uncertainty };
}
