/**
 * Planning-system release 02, repairs 2 and 3: a candidate holding a member that cannot transact — no way to the
 * buyer, no offer and price, nobody to fulfil it — states neither a reach nor a simulated outcome. The engine's figure
 * over that assumption is kept apart (`untransactableReach`), never presented as the plan's result.
 * Reproduced from planningReliability fam-15 (reach 1.000 from a farm opening nobody can fulfil), ho-03 (reach 0.711
 * with no way to the maritime buyer) and fam-17 (an adverse case "collecting" $9,000 for an install nobody performs).
 */
import { describe, expect, it } from 'vitest';
import { heldDistribution, withoutUntransactableReach } from '../server/services/goals/plan.ts';

const candidate = (ids: string[], reach: number | null) => ({ label: 'x', opportunityIds: ids, source: 'STRATEGY' as const, settledP50: 900, reach, reachBasis: 'COVERAGE' as const });

describe('reach and outcome from members that cannot transact', () => {
  it('a member missing its buyer channel, offer and price, or fulfiller withdraws the reach and lists the member', () => {
    for (const link of ['REACHABLE_BUYER', 'OFFER_AND_PRICE', 'FULFILMENT'] as const) {
      const c = withoutUntransactableReach(candidate(['cop_a', 'cop_b'], 0.711), [{ opportunityId: 'cop_a', missing: [link] }, { opportunityId: 'cop_b', missing: [] }]);
      expect(c).toMatchObject({ reach: null, reachBasis: null, untransactableReach: 0.711, unsupported: ['cop_a'] });
    }
  });
  it('a member lacking only what selling measures (conversion) or a size keeps its reach: it can transact', () => {
    const c = withoutUntransactableReach(candidate(['cop_a'], 0.4), [{ opportunityId: 'cop_a', missing: ['CONVERSION', 'MARKET_VOLUME'] }]);
    expect(c).toMatchObject({ reach: 0.4 });
    expect(c!.untransactableReach).toBeUndefined();
  });
  it('a candidate whose reach was withdrawn has no simulated outcome to read', () => {
    const portfolio = { best: { members: [{ opportunityId: 'cop_a' }], settledP10: 9000, settledP50: 9000, settledP90: 9000, reach: 1 }, pricedBest: null, alternatives: [] } as never;
    const broken = withoutUntransactableReach(candidate(['cop_a'], 1), [{ opportunityId: 'cop_a', missing: ['FULFILMENT'] }]);
    expect(heldDistribution({ accepted: null, candidate: broken }, portfolio, null)).toBeNull();
  });
});
