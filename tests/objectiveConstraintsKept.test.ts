/**
 * The free-form planner keeps every restriction the owner stated (independent
 * evaluation of production goal plans, 2026-12-04):
 *
 *  - wst_c5fd: "$1,500 in 14 days by brokering, ≤$200 before the first customer
 *    pays, no Upwork/Fiverr, no physical work" lost the Upwork/Fiverr exclusion,
 *    read the conditional $200 as an unconditional budget, and had no success
 *    measure;
 *  - wst_b3f2: lab-equipment resale where the owner does no physical handling
 *    had "constraints":[] — the no-handling rule was never read;
 *  - a restriction no kind classifies is kept verbatim, never dropped.
 */
import { describe, expect, it } from 'vitest';
import { codeFindings, decideObjective, interpretObjective, type ObjectiveStrategy } from '../server/services/goals/objectivePlan.ts';

const now = new Date('2026-12-04T12:00:00.000Z');
const read = (intent: string) => interpretObjective({ title: intent.slice(0, 60), intent, outcome: null, dueAt: null }, now);

function strategy(key: string, mechanism: string, costLow = 50): ObjectiveStrategy {
  return {
    key,
    name: `Strategy ${key}`,
    mechanism,
    summary: '',
    steps: [{ id: '1', action: mechanism, dependsOn: [], days: 3 }],
    resources: [],
    timeDays: { low: 5, high: 10 },
    costUsd: { low: costLow, high: costLow * 2 },
    risks: [],
    assumptions: [{ statement: 'buyers answer', basis: 'ASSUMPTION', source: null }],
    wouldChange: [],
    killCriteria: ['no reply in a week'],
  };
}

describe('wst_c5fd: brokering $1,500 in 14 days', () => {
  const interp = read('$1,500 in 14 days by brokering, ≤$200 before the first customer pays, no Upwork/Fiverr, no physical work');
  const byKind = (kind: string) => interp.constraints.filter((c) => c.kind === kind);

  it('keeps the Upwork/Fiverr exclusion as a constraint the plan must honour', () => {
    const [exclusion] = byKind('EXCLUSION');
    expect(exclusion?.excludes).toBe('FREELANCE_BIDDING');
    expect(exclusion?.statement).toMatch(/no Upwork\/Fiverr/);
  });

  it('reads "≤$200 before the first customer pays" as a limit until the first payment, never an unconditional budget', () => {
    expect(byKind('BUDGET')).toEqual([]);
    const [limit] = byKind('SPEND_BEFORE_PAYMENT');
    expect(limit?.value).toBe(200);
    expect(limit?.statement).toMatch(/before the first customer/);
    expect(interp.resources).not.toContain('capital $200');
  });

  it('keeps the deadline and the owner’s no-physical-work rule in the owner’s words', () => {
    expect(byKind('DEADLINE')[0]?.value).toBe(14);
    expect(interp.constraints.find((c) => c.id === 'rule_no_physical_work')?.statement).toMatch(/"no physical work"/);
  });

  it('states a success measure from the amount and deadline the words give', () => {
    expect(interp.successMeasure?.statement).toMatch(/\$1,500/);
    expect(interp.successMeasure?.statement).toMatch(/14 days/);
    expect(interp.questions).toEqual([]);
  });

  it('code refuses a strategy that relies on the excluded channel, and accepts one that refuses it', () => {
    const relies = codeFindings(strategy('S1', 'post a gig on Fiverr and bid on Upwork jobs'), interp);
    expect(relies.some((f) => f.kind === 'CONSTRAINT_CONFLICT' && f.severity === 'CRITICAL' && f.constraint === 'exclude_freelance_bidding')).toBe(true);
    const honours = codeFindings(strategy('S2', 'email facility managers directly, never through Upwork'), interp);
    expect(honours.filter((f) => f.constraint === 'exclude_freelance_bidding')).toEqual([]);
    // A total cost above $200 is not a breach of a limit that holds only until the first payment.
    expect(codeFindings(strategy('S3', 'broker office cleaning contracts by email', 600), interp).filter((f) => f.constraint !== null)).toEqual([]);
  });

  it('counts the exclusion among the constraints code checked', () => {
    const decision = decideObjective(interp, [{ strategy: strategy('S1', 'broker by email'), original: null, status: 'SURVIVED', findings: [], rejectedBecause: [] }]);
    expect(decision.ranking[0]?.constraintsChecked).toBe(2);
  });
});

describe('wst_b3f2: lab-equipment resale with no physical handling', () => {
  it('reads "does no physical handling" as the owner’s rule, not an empty constraint list', () => {
    const interp = read('Resell used lab equipment where the owner does no physical handling');
    const rule = interp.constraints.find((c) => c.id === 'rule_no_physical_work');
    expect(rule?.kind).toBe('STATED_RULE');
    expect(rule?.statement).toMatch(/no physical handling/);
  });
});

describe('a restriction no kind classifies', () => {
  it('is kept verbatim as a stated rule, never dropped', () => {
    const interp = read('Resell used lab equipment to university labs, never to private individuals, no cold calling');
    const rules = interp.constraints.filter((c) => c.kind === 'STATED_RULE').map((c) => c.statement);
    expect(rules).toEqual([`the owner's words: "never to private individuals"`, `the owner's words: "no cold calling"`]);
  });

  it('is not invented where the words restrict nothing', () => {
    expect(read("Cut our research rounds' no-report rate below 20%").constraints.map((c) => c.kind)).toEqual(['RATE']);
    expect(read('Build or expand a cleaning business in Harrisburg').constraints).toEqual([]);
  });
});
