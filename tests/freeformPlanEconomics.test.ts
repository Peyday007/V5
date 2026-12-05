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
    expect(flip.economics).toMatchObject({ buyer: null, priceUsd: null, volume: null, settlement: null, performer: null, spendBeforePaymentUsd: null, directCostUsd: null });
  });

  it('gets one MAJOR finding naming each missing link', () => {
    const findings = codeFindings(flip, interp).filter((f) => f.kind === 'MISSING_COMMERCIAL_LINK');
    expect(findings.map((f) => f.severity)).toEqual(['MAJOR', 'MAJOR', 'MAJOR', 'MAJOR', 'MAJOR', 'MAJOR']);
    for (const link of ['buyer', 'price', 'volume', 'settlement', 'performer', 'directCost']) expect(findings.some((f) => f.detail.includes(`names no ${link}`))).toBe(true);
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
    expect(decision.reasons.join(' ')).toMatch(/names no buyer, price, volume, settlement, performer, directCost/);
    expect(decision.verdict).toBe('NEEDS_EVIDENCE');
    for (const link of ['buyer', 'price', 'volume', 'settlement', 'performer', 'directCost']) expect(decision.questions.some((q) => q.startsWith('Digital Asset Flip:') && q.includes(`states no ${link}`))).toBe(true);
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
        directCostUsd: { low: 0, high: 20 },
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

describe('a sale that costs what it pays (independent evaluation 2026-12-05, wst_b3f2: resale at $5,000–15,000 with no cost of goods)', () => {
  const B3F2 = 'Produce a starter plan to resell refurbished lab equipment from university surplus auctions to small biotech startups, with the owner doing no physical handling';
  const resale = interpretObjective({ title: B3F2.slice(0, 60), intent: B3F2, outcome: null, dueAt: null }, now);
  const dropShip = (directCostUsd: { low: number; high: number } | undefined) =>
    parseStrategy(
      {
        ...flipRaw,
        name: 'Drop-Ship Reseller',
        mechanism: 'a third-party refurbisher ships surplus equipment directly to biotech startups',
        economics: {
          buyer: 'small biotech startups',
          priceUsd: { low: 5000, high: 15000 },
          volume: { low: 5, high: 15, unit: 'sales within 90 days' },
          settlement: 'paid via payment gateway before shipment',
          performer: 'third-party refurbisher and shipper',
          spendBeforePaymentUsd: { low: 500, high: 500 },
          ...(directCostUsd ? { directCostUsd } : {}),
        },
      },
      new Set(),
      'S1',
    )!;

  it('names the missing cost of a sale as a missing link — the production strategy passed with none', () => {
    expect(resale.commercial).toBe(true);
    const f = codeFindings(dropShip(undefined), resale).filter((one) => one.kind === 'MISSING_COMMERCIAL_LINK');
    expect(f.map((one) => one.detail)).toEqual([expect.stringMatching(/names no directCost/)]);
  });

  it('refuses a sale that costs at least its price, flags one that may, and passes a positive margin', () => {
    expect(codeFindings(dropShip({ low: 16000, high: 20000 }), resale).find((f) => f.kind === 'LOSS_MAKING')?.severity).toBe('CRITICAL');
    expect(codeFindings(dropShip({ low: 3000, high: 6000 }), resale).find((f) => f.kind === 'LOSS_MAKING')?.severity).toBe('MAJOR');
    expect(codeFindings(dropShip({ low: 2000, high: 4000 }), resale).filter((f) => f.kind === 'LOSS_MAKING')).toEqual([]);
  });

  it('a loss on every deal rejects the strategy unless a revision answers it', () => {
    const s = dropShip({ low: 16000, high: 20000 });
    const j: JudgedStrategy = { strategy: s, original: null, status: 'REJECTED', findings: codeFindings(s, resale), rejectedBecause: ['each sale loses money'] };
    expect(decideObjective(resale, [j]).chosen).toBeNull();
  });
});

describe('an absent measure is not a restriction, and a first sale is a success measure (independent evaluation 2026-12-05, wst_df34)', () => {
  const DF34 = 'Produce a starter plan to win the first paying customer for a bookkeeping clean-up service for small online stores. No revenue target.';
  const AC38 = 'Produce a starter plan to get a first paying client for remote grant-writing support for small nonprofits, using no more than $300 before the first client pays';

  it('"No revenue target." adds no rule every strategy can fail, and the first paying customer is the measure', () => {
    const i = interpretObjective({ title: DF34.slice(0, 60), intent: DF34, outcome: null, dueAt: null }, now);
    expect(i.constraints.filter((c) => c.kind === 'STATED_RULE')).toEqual([]);
    expect(i.successMeasure?.statement).toMatch(/first paying customer/);
    expect(i.questions).toEqual([]);
  });

  it('keeps a real restriction beside a first-sale measure', () => {
    const i = interpretObjective({ title: AC38.slice(0, 60), intent: AC38, outcome: null, dueAt: null }, now);
    expect(i.constraints.find((c) => c.kind === 'SPEND_BEFORE_PAYMENT')?.value).toBe(300);
    expect(i.successMeasure?.statement).toMatch(/first paying client/);
  });

  it('still keeps "no Upwork" and "no deadline extensions" as restrictions', () => {
    const i = interpretObjective({ title: 'x', intent: 'Win the first paying client in 14 days. No Upwork. No deadline extensions', outcome: null, dueAt: null }, now);
    expect(i.constraints.some((c) => c.kind === 'EXCLUSION' || /Upwork/.test(c.statement))).toBe(true);
    expect(i.constraints.some((c) => /deadline extensions/.test(c.statement))).toBe(true);
  });
  it('states the no-physical-work rule as §91 does: no hired manager, and selling or arranging stays the owner\'s', () => {
    const b3f2 = 'Produce a starter plan to resell refurbished lab equipment from university surplus auctions to small biotech startups, with the owner doing no physical handling.';
    const rule = interpretObjective({ title: b3f2.slice(0, 60), intent: b3f2, outcome: null, dueAt: null }, now).constraints.find((c) => c.id === 'rule_no_physical_work');
    expect(rule?.statement).toContain('"with the owner doing no physical handling"');
    expect(rule?.statement).not.toMatch(/managed by a hired manager/);
    expect(rule?.statement).toMatch(/no hired manager is required/);
    expect(rule?.statement).toMatch(/broker, contract, schedule/);
  });
});
