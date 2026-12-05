/**
 * One reading, one plan (glass ball 1, independent evaluation 2026-12-05): an unproven reading's summary names the plan
 * its acceptance holds, never a differently ranked strategy as "the closest plan" (production wst_a532, wst_2e93).
 */
import { describe, expect, it } from 'vitest';
import { unprovenHead } from '../server/services/goals/plan.ts';

const held = (label: string | null, shortfalls: string[] = []) => ({
  candidate: label ? ({ label, opportunityIds: ['cop_held'], source: 'QUANT_PORTFOLIO', settledP50: null, reach: null, reachBasis: null } as never) : null,
  shortfalls,
});
const ranked = { label: 'Only: GBP Optimization via Paige', missingFirst: 'a dated sign they need it now', research: null };

describe('unprovenHead', () => {
  it('names the held plan and its first shortfall, and says a differently ranked strategy is not the plan', () => {
    const head = unprovenHead(held('Community Card Ad Slot Resale', ['the plan counts legs nobody priced']), ranked);
    expect(head).toBe('Not yet proven. The plan held is "Community Card Ad Slot Resale", and what stops it first is that the plan counts legs nobody priced. The best-ranked strategy, "Only: GBP Optimization via Paige", is not the plan held.');
    expect(head).not.toMatch(/closest plan/);
  });

  it('does not repeat the strategy when it is the plan held', () => {
    expect(unprovenHead(held('Only: GBP Optimization via Paige'), ranked)).toBe('Not yet proven. The plan held is "Only: GBP Optimization via Paige".');
  });

  it('names the ranked strategy as the closest plan only when the acceptance holds nothing', () => {
    expect(unprovenHead(held(null), ranked)).toBe('Not yet proven. The closest plan is "Only: GBP Optimization via Paige", and what it is missing first is a dated sign they need it now.');
  });
  it('never puts a shortfall that names a leg by id into the sentence', () => {
    const head = unprovenHead(held('Done-for-you campaigns', ['the plan counts legs the allocator refused to run: cop_257f5b63f7024b6894ee', 'reply rate not established']), null);
    expect(head).toBe('Not yet proven. The plan held is "Done-for-you campaigns", and what stops it first is that reply rate not established.');
    expect(unprovenHead(held('Done-for-you campaigns', ['legs cop_257f5b63f7024b6894ee']), null)).toBe('Not yet proven. The plan held is "Done-for-you campaigns".');
  });
  it('says plainly that nothing is held or ranked, never "undefined"', () => {
    expect(unprovenHead(held(null), null)).toBe('Not yet proven. No plan is held and no strategy is ranked yet.');
  });
});
