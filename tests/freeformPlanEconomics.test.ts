/**
 * The free-form planner reviews a strategy's commercial chain (independent
 * evaluation of production goal plans, 2026-12-04): wst_c5fd's chosen "Digital
 * Asset Flip — domain names, NFTs" had no buyer, price, volume, settlement or
 * performer, cost $200–250 against "≤$200 before the first customer pays", and
 * the reading still said "0 major finding(s)". Code now finds each missing link
 * as a MAJOR finding, reads a stated pre-payment spend against the limit, and
 * carries each missing link of the leading strategy as a question.
 */
import { describe, expect, it } from 'vitest';
import { codeFindings, decideObjective, interpretObjective, parseStrategy, type JudgedStrategy, type ObjectiveStrategy } from '../server/services/goals/objectivePlan.ts';

const now = new Date('2026-12-04T12:00:00.000Z');
const C5FD = '$1,500 in 14 days by brokering, ≤$200 before the first customer pays, no Upwork/Fiverr, no physical work';
const interp = interpretObjective({ title: C5FD.slice(0, 60), intent: C5FD, outcome: null, dueAt: null }, now);

/** wst_c5fd's chosen strategy as the model gave it: no economics at all. */
const flipRaw = {
  name: 'Digital Asset Flip',
  mechanism: 'buy undervalued digital assets such as domain names and NFTs and resell them at a markup',
  summary: 'Buy low, sell high.',
  steps: [
    { id: '1', action: 'buy domain names and NFTs', dependsOn: [], days: 2 },
    { id: '2', action: 'list them for resale', dependsOn: ['1'], days: 5 },
  ],
  resources: ['owner time'],
  timeDays: { low: 7, high: 14 },
  costUsd: { low: 200, high: 250 },
  risks: ['assets do not sell'],
  assumptions: [{ statement: 'digital assets resell at a markup', basis: 'ASSUMPTION' }],
  wouldChange: [],
  killCriteria: ['nothing sold in 10 days'],
};

const judged = (s: ObjectiveStrategy, findings = codeFindings(s, interp)): JudgedStrategy => ({ strategy: s, original: null, status: 'SURVIVED', findings, rejectedBecause: [] });

describe('wst_c5fd: a chosen strategy with an empty commercial chain', () => {
  const flip = parseStrategy(flipRaw, new Set(), 'S1')!;

  it('is read as commercial, and the strategy parses with every link null rather than being refused', () => {
    expect(interp.commercial).toBe(true);
    expect(flip).not.toBeNull();
    expect(flip.economics).toMatchObject({ buyer: null, priceUsd: null, volume: null, settlement: null, performer: null, spendBeforePaymentUsd: null });
  });

  it('gets one MAJOR finding naming each missing link', () => {
    const findings = codeFindings(flip, interp).filter((f) => f.kind === 'MISSING_COMMERCIAL_LINK');
    expect(findings.map((f) => f.severity)).toEqual(['MAJOR', 'MAJOR', 'MAJOR', 'MAJOR', 'MAJOR']);
    for (const link of ['buyer', 'price', 'volume', 'settlement', 'performer']) expect(findings.some((f) => f.detail.includes(`names no ${link}`))).toBe(true);
  });

  it('flags the unstated spend before the first payment, naming its $250 cost against the $200 limit', () => {
    const f = codeFindings(flip, interp).find((one) => /before the first customer pays/.test(one.detail));
    expect(f?.severity).toBe('MAJOR');
    expect(f?.detail).toMatch(/\$250/);
    expect(f?.detail).toMatch(/\$200/);
  });

  it('never presents "0 major finding(s)", and each missing link becomes a question the plan carries', () => {
    const decision = decideObjective(interp, [judged(flip)]);
    expect(decision.ranking[0]!.majors).toBeGreaterThanOrEqual(6);
    expect(decision.reasons[0]).not.toMatch(/\b0 major finding/);
    expect(decision.reasons.join(' ')).toMatch(/names no buyer, price, volume, settlement, performer/);
    expect(decision.verdict).toBe('NEEDS_EVIDENCE');
    for (const link of ['buyer', 'price', 'volume', 'settlement', 'performer']) expect(decision.questions.some((q) => q.startsWith('Digital Asset Flip:') && q.includes(`states no ${link}`))).toBe(true);
  });
});

describe('a strategy that states its chain', () => {
  const brokered = parseStrategy(
    {
      ...flipRaw,
      name: 'Broker surplus lab gear',
      mechanism: 'broker surplus lab equipment from university labs to biotech startups for a commission',
      costUsd: { low: 50, high: 600 },
      economics: {
        buyer: 'biotech startups buying used centrifuges',
        priceUsd: { low: 300, high: 500 },
        volume: { low: 3, high: 5, unit: 'commissions in 14 days' },
        settlement: 'the buyer pays the seller by invoice; the seller pays the commission within 7 days',
        performer: 'the seller ships; the owner only brokers by email',
        spendBeforePaymentUsd: { low: 50, high: 150 },
      },
    },
    new Set(),
    'S2',
  )!;

  it('has no missing-link finding, and a pre-payment spend within the limit is no finding', () => {
    const findings = codeFindings(brokered, interp);
    expect(findings.filter((f) => f.kind === 'MISSING_COMMERCIAL_LINK')).toEqual([]);
    expect(findings.filter((f) => /before the first customer pays/.test(f.detail))).toEqual([]);
  });

  it('ranks above the strategy with an empty chain', () => {
    const flip = parseStrategy(flipRaw, new Set(), 'S1')!;
    expect(decideObjective(interp, [judged(flip), judged(brokered)]).chosen).toBe('S2');
  });

  it('is refused when its stated pre-payment spend breaks the limit, and flagged when it may', () => {
    const over = { ...brokered, economics: { ...brokered.economics!, spendBeforePaymentUsd: { low: 220, high: 300 } } };
    expect(codeFindings(over, interp).find((f) => f.constraint === 'spend_before_payment')?.severity).toBe('CRITICAL');
    const may = { ...brokered, economics: { ...brokered.economics!, spendBeforePaymentUsd: { low: 100, high: 250 } } };
    expect(codeFindings(may, interp).find((f) => f.constraint === 'spend_before_payment')?.severity).toBe('MAJOR');
  });
});

describe('scope', () => {
  it('asks no commercial chain of an objective with no sale in it', () => {
    const rate = interpretObjective({ title: 'Rate', intent: "Cut our research rounds' no-report rate below 20%", outcome: null, dueAt: null }, now);
    expect(rate.commercial).toBe(false);
    const s = parseStrategy(flipRaw, new Set(), 'S1')!;
    expect(codeFindings(s, rate).filter((f) => f.kind === 'MISSING_COMMERCIAL_LINK')).toEqual([]);
  });

  it('flags a cost that may exceed a stated budget as MAJOR (the lowest cost above it stays CRITICAL)', () => {
    const grant = interpretObjective({ title: 'Grant writing', intent: 'Start a grant writing service with a $300 cap', outcome: null, dueAt: null }, now);
    const budget = grant.constraints.find((c) => c.kind === 'BUDGET');
    expect(budget?.value).toBe(300);
    const s = parseStrategy({ ...flipRaw, costUsd: { low: 100, high: 450 } }, new Set(), 'S1')!;
    expect(codeFindings(s, grant).find((f) => f.constraint === budget!.id)?.severity).toBe('MAJOR');
  });
});
