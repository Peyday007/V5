import { modelledTiming } from './server/services/cash/paymentTiming.ts';
export function established(input: ModelInput): boolean {
  if (input.provenance !== 'EVIDENCE' && input.provenance !== 'HISTORICAL') return false;
  return input.value !== null || (input.distribution !== undefined && input.distribution.kind !== 'RANGE');
}
export function costHeldOf(one: ModelledOpportunity): { low: number; high: number; own: boolean } | null {
  const c = one.directCost;
  if (c.value !== null) return { low: c.value, high: c.value, own: established(c) };
  const inf = c.inferred;
  if (!inf || inf.tier === 'MECHANISM') return null;
  return { low: inf.p10, high: inf.p90, own: established(c) };
}
export function evidencedRestructuring(one: PlannedOpening): { offset: number; share: number | null; termDays: number | null; basis: string } | null {
  const answers = one.restructureEvidence ?? [];
  if (answers.length === 0) return null;
  const parts: string[] = [];
  let offset = 0;
  let share: number | null = null;
  let termDays: number | null = null;
  const prepaid = answers.filter((a) => a.mechanism === 'PREPAYMENT' && a.share !== undefined && Number.isFinite(a.share) && a.share > 0 && a.share <= 1);
  const price = one.price.low ?? one.price.value;
  if (prepaid.length > 0 && stated(one.opportunity.paymentTerms) === null && modelledTiming(one).timing === 'UNKNOWN' && price !== null && price > 0) {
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
const whole = (n: number): string => String(Math.round(n));
const percentOf = (x: number): string => `${Math.min(100, Math.ceil(x * 100 - 1e-9))}%`;
const stated = (value: string | null | undefined): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
