/**
 * An opening whose every deal loses money is not SUPPORTED for planning (independent evaluation, 2026-12-05).
 *
 * cop_239bf8e5 (virtual staging) was handed to planning SUPPORTED while the planner recorded "each deal loses money:
 * a direct cost of 37 against a price of 5": readiness read payer, offer, fulfilment and payment and never the unit
 * economics. Readiness now reads the card's established price and direct cost the way the planner does, and names the
 * failure as the ECONOMICS link; an unknown or estimated figure changes nothing (invariant 39).
 */
import { describe, expect, it } from 'vitest';
import { readinessStage, unestablishedChainLinks } from '../server/domain/openingReadiness.ts';
import { engineCardReadiness, unitLoss } from '../server/services/cash/engineCard.ts';

const entry = (key: string, kind: string, value: string | null = 'v') => ({ key, kind, value });
const CORE = [entry('payer', 'FACT'), entry('offer', 'DECISION'), entry('price', 'FACT', 'USD 5.00'), entry('fulfillment', 'FACT'), entry('delivery', 'FACT'), entry('cashDates', 'FACT')];

describe('readiness reads unit economics', () => {
  it('cost 37 against price 5, both established: EXPLORATORY with the ECONOMICS link named, never SUPPORTED', () => {
    const entries = [...CORE, entry('directCosts', 'FACT', 'Each staged photo costs $37 to produce.')];
    expect(unitLoss(entries, 'USD')).toBe('each deal loses money: a direct cost of 37 against a price of 5');
    const r = engineCardReadiness({ entries }, 'USD');
    expect(r.stage).toBe('EXPLORATORY');
    expect(r.losesMoney).toBe('each deal loses money: a direct cost of 37 against a price of 5');
    expect(r.summary).toContain('each deal loses money');
    expect(unestablishedChainLinks(r)).toEqual(['ECONOMICS']);
  });

  it('the same core chain without the loss is still SUPPORTED', () => {
    expect(engineCardReadiness({ entries: CORE }, 'USD').stage).toBe('SUPPORTED');
    expect(engineCardReadiness({ entries: [...CORE, entry('directCosts', 'FACT', '$2 per order in fees')] }, 'USD').stage).toBe('SUPPORTED');
    expect(readinessStage(CORE).losesMoney).toBeUndefined();
  });

  it('an unknown or estimated cost or price is no verdict: the stage is unchanged', () => {
    expect(engineCardReadiness({ entries: [...CORE, entry('directCosts', 'RECOMMENDATION', '$37')] }, 'USD').stage).toBe('SUPPORTED');
    expect(engineCardReadiness({ entries: [...CORE, entry('directCosts', 'UNKNOWN', null)] }, 'USD').stage).toBe('SUPPORTED');
    const estimatedPrice = [...CORE.filter((e) => e.key !== 'price'), entry('price', 'ESTIMATE', 'USD 5.00'), entry('directCosts', 'FACT', '$37')];
    expect(unitLoss(estimatedPrice, 'USD')).toBeNull();
    // A figure in no stated currency is not read as one (figures.ts), so it decides nothing.
    expect(unitLoss([...CORE, entry('directCosts', 'FACT', '37')], 'USD')).toBeNull();
    expect(unitLoss([...CORE, entry('directCosts', 'FACT', '$37')], null)).toBeNull();
  });

  it('a one-time cost is not a per-deal cost', () => {
    expect(unitLoss([...CORE, entry('directCosts', 'FACT', 'A one-time setup fee of $37.')], 'USD')).toBeNull();
  });
});
