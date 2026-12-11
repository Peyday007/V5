/**
 * L6, free-form goals: the critic's findings are re-checked before they decide anything (independent evaluation
 * 2026-12-05, N2 N6 N11 N12 N13 M8 — wst_c5fd, wst_b3f2, wst_df34, wst_ac38).
 *
 * Each goal is replayed with the strategies, revisions and critic findings production read on 5cbd678 (2026-12-05
 * 21:18–21:27; `fixtures/freeformReadings20261205.json`, extracted verbatim from the stored readings), through the
 * real planObjective with the model calls stubbed to give those answers. Code's own findings are recomputed by the code
 * under test. What must hold: the false findings no longer reject, a genuinely infeasible strategy still does, a
 * model-tagged constraint no longer makes a NOT_SUPPORTED, and "No revenue target." is not a constraint.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { freshProject } from './helpers.ts';
import { createWorkstream } from '../server/repos/register.ts';
import {
  codeFindings,
  interpretObjective,
  parseStrategy,
  perSaleCost,
  planObjective,
  verifyModelFindings,
  type CritiqueFinding,
  type JudgedStrategy,
  type ObjectiveModel,
  type ObjectiveRole,
  type ObjectiveStrategy,
  type RefutedFinding,
} from '../server/services/goals/objectivePlan.ts';

interface Recorded {
  readAt: string;
  objective: string;
  verdict: string;
  originals: Record<string, unknown>[];
  revisions: Record<string, Record<string, unknown>>;
  modelFindings: { strategy: string; kind: string; severity: string; detail: string; constraint: string }[][];
}
const READINGS = JSON.parse(readFileSync(new URL('./fixtures/freeformReadings20261205.json', import.meta.url), 'utf8')) as Record<string, Recorded>;
const C5FD = READINGS['wst_c5fd6cc11d1c4ef4ad35']!;
const B3F2 = READINGS['wst_b3f29a77575b4a13bcd3']!;
const DF34 = READINGS['wst_df34a1375d9a48fe9384']!;
const AC38 = READINGS['wst_ac38f085f926438fb9f5']!;

const now = new Date('2026-12-05T22:00:00.000Z');
const SOURCES = new Set<string>();

/** The goal's title and intent, as production joined them into the objective ("<title>. <intent>"). */
function goalWords(r: Recorded): { title: string; intent: string } {
  const at = r.objective.lastIndexOf(`. ${r.objective.slice(0, 20)}`);
  return { title: r.objective.slice(0, at), intent: r.objective.slice(at + 2) };
}
const interpOf = (r: Recorded) => interpretObjective({ ...goalWords(r), outcome: null, dueAt: null }, now);
const strategyOf = (raw: Record<string, unknown>, key: string): ObjectiveStrategy => {
  const s = parseStrategy(raw, SOURCES, key);
  if (!s) throw new Error(`recorded strategy ${key} did not parse`);
  return s;
};
const parsedFindings = (r: Recorded, round: number, key: string, constraints: Set<string>): CritiqueFinding[] =>
  (r.modelFindings[round] ?? [])
    .filter((f) => f.strategy === key)
    .map((f) => ({ strategy: f.strategy, kind: f.kind as CritiqueFinding['kind'], severity: f.severity as CritiqueFinding['severity'], detail: f.detail, constraint: constraints.has(f.constraint) ? f.constraint : null, by: 'MODEL' as const }));

/** The first critique, as code now reads it: code's findings and the model's, re-checked. */
function firstCritique(r: Recorded, key: string) {
  const interp = interpOf(r);
  const s = strategyOf(r.originals[Number(key.slice(1)) - 1]!, key);
  const code = codeFindings(s, interp);
  const checked = verifyModelFindings(s, interp, parsedFindings(r, 0, key, new Set(interp.constraints.map((c) => c.id))), code);
  return { s, interp, code, kept: checked.kept, refuted: checked.refuted, all: [...code, ...checked.kept] };
}
const criticalOf = (f: CritiqueFinding[]) => f.filter((one) => one.severity === 'CRITICAL');

describe('fixed-slot timing critique', () => {
  // Verbatim S4 finding in production 48050208372, reading gor_7c95c0e981634f838d4a.
  // That record exposes no chosen strategy. The step and total figures below
  // independently reproduce the arithmetic the recorded finding names.
  const arithmetic: CritiqueFinding = { strategy: 'S4', by: 'MODEL', kind: 'INCONSISTENT_CALCULATION', severity: 'CRITICAL', constraint: null, detail: 'The strategy defines steps as 0.0416666667 days (1 hour) but lists the total time as 0.25 days, which is only 6 hours total, failing to account for the 6-slot requirement correctly.' };
  const intent = 'Produce an executable plan to move the exhibition through validation by the end of slot 6. Each slot is one hour.';
  const interp = interpretObjective({ title: 'Time-bounded operation', intent, outcome: null, dueAt: null }, now);
  const base = strategyOf(DF34.originals[0]!, 'S4');
  const strategy = { ...base, timeDays: { low: 0.25, high: 0.25 }, steps: Array.from({ length: 6 }, (_, i) => ({ id: `${i + 1}`, action: 'Perform one required operation', dependsOn: i ? [`${i}`] : [], days: 0.0416666667 })) };

  it('refutes the observed conversion error with the stated slots and reported durations', () => {
    const result = verifyModelFindings(strategy, interp, [arithmetic], codeFindings(strategy, interp));
    expect(result.kept).toEqual([]);
    expect(result.refuted[0]).toMatchObject({ finding: arithmetic, reason: expect.stringContaining('6 slots') });
  });

  it('verifies the same quantities in a different order and with a different slot duration', () => {
    const otherIntent = 'Prepare a plan to transfer the displays by the end of slot 3. Each slot lasts 30 minutes.';
    const interpreted = interpretObjective({ title: 'Transfer', intent: otherIntent, outcome: null, dueAt: null }, now);
    const fixture = { ...strategy, timeDays: { low: 0.0625, high: 0.0625 }, steps: strategy.steps.slice(0, 3).map((step) => ({ ...step, days: 30 / 1440 })) };
    const finding = { ...arithmetic, detail: 'For 3 slots the reported total of 90 minutes (0.0625 days) is wrong. Each step takes 30 minutes, or 0.0208333333 days.' };
    expect(verifyModelFindings(fixture, interpreted, [finding], codeFindings(fixture, interpreted)).refuted[0]?.finding).toEqual(finding);
  });

  it('keeps identical quantities that the critic attached to different propositions', () => {
    const reversed = { ...arithmetic, detail: 'Each step takes 0.25 days (6 hours), but the total takes 0.0416666667 days (1 hour) for 6 slots.' };
    const mismatched = { ...arithmetic, detail: 'Each step takes 0.0416666667 days (6 hours), but the total is 0.25 days (1 hour) for 6 slots.' };
    expect(verifyModelFindings(strategy, interp, [reversed, mismatched], codeFindings(strategy, interp))).toEqual({ kept: [reversed, mismatched], refuted: [] });
  });

  it('keeps a timing objection when the duration does not reconcile or the finding alleges a resource conflict', () => {
    const late = { ...strategy, steps: [...strategy.steps.slice(0, -1), { ...strategy.steps.at(-1)!, days: 0.06 }] };
    const overlap: CritiqueFinding = { ...arithmetic, kind: 'INFEASIBLE_TIMING', detail: 'The same technician is scheduled for simultaneous export and validation in slot 4.' };
    const mixed = { ...arithmetic, detail: `${arithmetic.detail} The same technician is scheduled for simultaneous export and validation in slot 4.` };
    const sequence: CritiqueFinding = { ...overlap, detail: 'The strategy requires 6 slots to complete, but the validation step must occur after both exports are finished, and the packaging step must occur after validation, leaving no margin for error if any step is delayed or if the sequence is strictly interpreted as requiring completion before the end of slot 6.' };
    expect(verifyModelFindings(late, interp, [arithmetic], codeFindings(late, interp)).kept).toEqual([arithmetic]);
    expect(verifyModelFindings(strategy, interp, [overlap, mixed, sequence], codeFindings(strategy, interp)).kept).toEqual([overlap, mixed, sequence]);

    const wrongUnit = { ...strategy, timeDays: { low: 6, high: 6 } };
    const code = codeFindings(wrongUnit, interp);
    expect(code).toContainEqual(expect.objectContaining({ kind: 'INFEASIBLE_TIMING', constraint: 'deadline_slots', severity: 'CRITICAL' }));
    expect(verifyModelFindings(wrongUnit, interp, [arithmetic], code).kept).toEqual([arithmetic]);
  });
});

// ---------------------------------------------------------------------------
// The replayed lane
// ---------------------------------------------------------------------------

/** A sound deposit-funded broker for wst_c5fd's objective, written for this test (production never proposed one): the answer to the restructure ask. */
const depositBroker = {
  name: 'Deposit-funded restaurant equipment broker',
  mechanism: 'Broker used restaurant equipment from a dealer to newly opening restaurants; the buyer’s 50% deposit pays the dealer, so nothing is spent on stock.',
  summary: 'A dealer supplies and delivers; the owner sells and invoices.',
  steps: [
    { id: '1', action: 'Sign a resale agreement with a used restaurant-equipment dealer at a fixed $1,800 per unit', dependsOn: [], days: 2 },
    { id: '2', action: 'Email owners of 80 restaurants opening this month with the dealer’s units and prices', dependsOn: ['1'], days: 4 },
    { id: '3', action: 'Take a 50% deposit by Stripe invoice before ordering the unit', dependsOn: ['2'], days: 3 },
    { id: '4', action: 'Pay the dealer from the deposit; the dealer delivers and installs', dependsOn: ['3'], days: 3 },
    { id: '5', action: 'Invoice and collect the balance on delivery', dependsOn: ['4'], days: 2 },
  ],
  resources: ['dealer resale agreement', 'Stripe invoicing'],
  timeDays: { low: 10, high: 14 },
  costUsd: { low: 50, high: 50 },
  risks: ['no restaurant buys within the window'],
  assumptions: [{ statement: 'opening restaurants buy used equipment at $2,400 a unit', basis: 'ASSUMPTION' }],
  wouldChange: ['three restaurant owners decline at $2,400'],
  killCriteria: ['no deposit after 40 emails'],
  obligations: ['the dealer’s warranty and returns terms are passed through in the resale agreement'],
  economics: {
    buyer: 'owners of restaurants opening this month',
    priceUsd: { low: 2400, high: 2400 },
    volume: { low: 3, high: 3, unit: 'units within 14 days' },
    settlement: 'Stripe invoice: deposit before ordering, balance on delivery',
    performer: 'the dealer delivers and installs',
    spendBeforePaymentUsd: { low: 50, high: 50 },
    directCostUsd: { low: 1850, high: 1850 },
    costLines: [
      { item: 'dealer unit price', usd: { low: 1800, high: 1800 }, perSale: true },
      { item: 'Stripe processing fees', usd: { low: 50, high: 50 }, perSale: true },
      { item: 'email sending tool', usd: { low: 50, high: 50 }, perSale: false },
    ],
    payoutUsd: { low: 1600, high: 1600 },
  },
};

function replay(r: Recorded, options: { restructure?: Record<string, unknown>[] } = {}) {
  const calls: { role: ObjectiveRole; prompt: string }[] = [];
  let strategist = 0;
  let critic = 0;
  const model: ObjectiveModel = async (role, _system, prompt) => {
    calls.push({ role, prompt });
    const keys = [...prompt.matchAll(/^- (S\d+) \|/gm)].map((m) => m[1]!);
    if (role === 'STRATEGIST') return JSON.stringify({ strategies: ++strategist === 1 ? r.originals : (options.restructure ?? []) });
    if (role === 'CRITIC') {
      // The first critique is production's first; every later one, production's re-critique of those keys (or nothing).
      const round = ++critic === 1 ? r.modelFindings[0]! : (r.modelFindings[1] ?? []);
      return JSON.stringify({ findings: round.filter((f) => keys.includes(f.strategy)) });
    }
    // The reviser gives production's revision where production had one; where it timed out (c5fd, b3f2), nothing.
    return JSON.stringify({ strategies: keys.filter((k) => r.revisions[k]).map((k) => ({ ...r.revisions[k], key: k })) });
  };
  return { model, calls };
}

let projectId = '';
beforeEach(async () => {
  projectId = (await freshProject()).project.id;
});

async function read(r: Recorded, options: { restructure?: Record<string, unknown>[] } = {}) {
  const g = await createWorkstream({ projectId, ...goalWords(r), purpose: 'CAPABILITY', createdByUserId: null });
  const lane = replay(r, options);
  const reading = (await planObjective(g.id, { now, model: lane.model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
  return { reading, judged: reading.strategies as (JudgedStrategy & { refuted: RefutedFinding[] })[], calls: lane.calls, decision: reading.decision as Record<string, unknown> };
}

const reasons = (j: { rejectedBecause: string[] }) => j.rejectedBecause.join(' || ');
const byKey = <T extends { strategy: { key: string } }>(rows: T[], key: string): T => rows.find((one) => one.strategy.key === key)!;

describe('M8: an absent measure is not a constraint', () => {
  it('"No revenue target." as production joined title and intent ("… target.. Produce …") adds no rule', () => {
    expect(DF34.objective).toContain('No revenue target.. Produce');
    const interp = interpOf(DF34);
    expect(interp.objective).toBe(DF34.objective);
    expect(interp.constraints).toEqual([]);
    expect(interp.successMeasure?.statement).toMatch(/first paying customer/);
  });
});

describe('N2: arithmetic the critic or a misread field invented no longer rejects', () => {
  it('c5fd: a direct cost that is a total over the volume is not multiplied by the volume again ("stated costs at least $14,550")', () => {
    const s1 = firstCritique(C5FD, 'S1');
    expect(perSaleCost(s1.s.economics)).toMatchObject({ reading: 'TOTAL', low: 155, high: 195 });
    const text = s1.all.map((f) => f.detail).join(' ');
    expect(text).not.toMatch(/14,550|12,750|1,200 to deliver/);
    expect(s1.all.find((f) => f.kind === 'INCONSISTENT_CALCULATION' && /total over the volume/.test(f.detail))?.severity).toBe('MAJOR');
    // b3f2 S5 the same: no "-$30,050".
    expect(firstCritique(B3F2, 'S5').all.map((f) => f.detail).join(' ')).not.toMatch(/30,050/);
  });

  it('ac38: the critic\'s invented losses are refuted from the strategy\'s own figures ("lose $58" where 250 − 150 − 8 = +92)', () => {
    const s4 = firstCritique(AC38, 'S4');
    const refuted = s4.refuted.find((r) => /lose \$58/.test(r.finding.detail));
    expect(refuted?.reason).toMatch(/one sale nets \$92 \(a price of \$250 less \$158 per sale\)/);
    expect(criticalOf(s4.all)).toEqual([]);
  });

  it('ac38: a rounding difference ($7.55 vs $8) is refuted, not CRITICAL', () => {
    const interp = interpOf(AC38);
    const revised = strategyOf({ ...AC38.revisions['S4']!, key: 'S4' }, 'S4');
    const checked = verifyModelFindings(revised, interp, parsedFindings(AC38, 1, 'S4', new Set(interp.constraints.map((c) => c.id))), codeFindings(revised, interp));
    expect(checked.refuted.map((r) => r.finding.detail)).toEqual(expect.arrayContaining([expect.stringMatching(/\$7\.55, not \$8/)]));
    expect(criticalOf(checked.kept)).toEqual([]);
  });

  it('df34: payment fees beside a $0 delivery cost are fees, not a contradiction', () => {
    for (const key of ['S1', 'S2', 'S3', 'S4', 'S5']) {
      const one = firstCritique(DF34, key);
      expect(perSaleCost(one.s.economics)?.reading).toBe('PLUS_FEES');
      expect(one.all.some((f) => /contradict each other/.test(f.detail))).toBe(false);
    }
  });

  it('steps the critic said were missing are found: b3f2 step 1 acquires, df34 step 3 submits proposals', () => {
    const b3f2 = firstCritique(B3F2, 'S5');
    expect(b3f2.refuted.find((r) => /No acquisition step/.test(r.finding.detail))?.reason).toMatch(/^step 1 acquires what is sold from its supplier: "Secure surplus equipment/);
    const df34 = firstCritique(DF34, 'S2');
    expect(df34.all.some((f) => /missing an acquisition step/.test(f.detail))).toBe(false);
  });
});

describe('N13: a duty is read from who does the work, not from a keyword', () => {
  it('no RESALE_RIGHTS on the owner\'s own t-shirt design, and no EMPLOYMENT for buying a freelancer\'s deliverable at a stated fee', () => {
    expect(firstCritique(C5FD, 'S2').all.some((f) => /RESALE_RIGHTS/.test(f.detail))).toBe(false);
    expect(firstCritique(C5FD, 'S5').all.some((f) => /EMPLOYMENT/.test(f.detail))).toBe(false);
    for (const key of ['S1', 'S2', 'S3', 'S4']) expect(firstCritique(AC38, key).all.some((f) => /EMPLOYMENT/.test(f.detail))).toBe(false);
    // A duty that is real stays: c5fd S3 buys a stock-photo bundle to resell it.
    expect(criticalOf(firstCritique(C5FD, 'S3').all).some((f) => /RESALE_RIGHTS/.test(f.detail))).toBe(true);
  });
});

describe('N6 and M8: a constraint fails only on content that breaches it', () => {
  it('b3f2: a finding tagged "no physical work" that has someone else handling the goods is not a breach', () => {
    const s1 = firstCritique(B3F2, 'S1');
    expect(s1.all.some((f) => f.constraint === 'rule_no_physical_work')).toBe(false);
    const untagged = s1.kept.filter((f) => f.verified?.was.constraint === 'rule_no_physical_work');
    expect(untagged.length).toBeGreaterThan(0);
    expect(untagged[0]!.verified!.reason).toMatch(/does not have the owner doing physical work/);
  });

  it('c5fd: S5 is not refused for "relying on Fiverr" where it says it lists there "not via bidding"; bidding there still is', () => {
    expect(firstCritique(C5FD, 'S5').all.some((f) => f.kind === 'CONSTRAINT_CONFLICT')).toBe(false);
    const interp = interpOf(C5FD);
    const bidding = strategyOf({ ...C5FD.originals[4]!, summary: 'Win clients by bidding on Fiverr buyer requests.' }, 'S5');
    expect(codeFindings(bidding, interp).find((f) => f.kind === 'CONSTRAINT_CONFLICT')?.detail).toMatch(/Fiverr/);
  });
});

describe('N11: an unknown conversion with a cheap kill test is a test to run', () => {
  it('df34: "outreach does not guarantee conversion" is MAJOR with the strategy\'s kill test', () => {
    const tests = firstCritique(DF34, 'S1').kept.filter((f) => f.test);
    expect(tests.length).toBeGreaterThan(0);
    expect(tests.every((f) => f.severity === 'MAJOR' && f.verified?.was.severity === 'CRITICAL' && f.test === 'No responses after 10 outreach attempts')).toBe(true);
  });
});

describe('the four goals, replayed through planObjective', () => {
  it('c5fd: S1 still loses money on every sale; every strategy fails on its economics, so a different money flow is asked for and judged', async () => {
    const { reading, judged, calls, decision } = await read(C5FD, { restructure: [depositBroker] });
    expect(reasons(byKey(judged, 'S1'))).toMatch(/^\[LOSS_MAKING\] each sale costs at least \$155 to deliver against a price of at most \$150/);
    for (const j of judged) expect(reasons(j)).not.toMatch(/14,550|30,209|Fiverr|EMPLOYMENT/);
    expect(reasons(byKey(judged, 'S2'))).not.toMatch(/RESALE_RIGHTS/);
    expect(judged.slice(0, 5).every((j) => j.status === 'REJECTED')).toBe(true);
    // N12: the strategist was asked once more, for a different money flow, with code's economic findings.
    const restructureAsk = calls.filter((c) => c.role === 'STRATEGIST')[1]!;
    expect(restructureAsk.prompt).toMatch(/MONEY FLOWS DIFFERENTLY/);
    expect(restructureAsk.prompt).toMatch(/each sale costs at least \$155/);
    expect(decision['restructure']).toMatchObject({ asked: true, judged: ['S6'], survived: ['S6'] });
    expect(byKey(judged, 'S6').status).toBe('SURVIVED');
    expect(reading.chosenStrategy).toBe('S6');
  });

  it('b3f2: no longer NOT_SUPPORTED on a constraint the critic tagged; the loss-making lease stays rejected', async () => {
    const { reading, judged, decision } = await read(B3F2);
    expect(B3F2.verdict).toBe('NOT_SUPPORTED');
    expect(reading.verdict).not.toBe('NOT_SUPPORTED');
    expect(decision['failedConstraint']).toBeNull();
    expect(byKey(judged, 'S5').status).toBe('REJECTED');
    expect(reasons(byKey(judged, 'S5'))).toMatch(/LOSS_MAKING\] each sale costs at least \$1,060 to deliver against a price of at most \$500/);
    for (const key of ['S1', 'S2', 'S3', 'S4']) expect(byKey(judged, key).status).toBe('SURVIVED');
    expect(reading.chosenStrategy).toMatch(/^S[1-4]$/);
  });

  it('df34: no longer NOT_SUPPORTED on "No revenue target."; feasible starter plans lead, on their kill tests', async () => {
    const { reading, judged, decision } = await read(DF34);
    expect(DF34.verdict).toBe('NOT_SUPPORTED');
    expect((reading.interpretation as { constraints: unknown[] }).constraints).toEqual([]);
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    expect(decision['failedConstraint']).toBeNull();
    expect(judged.filter((j) => j.status === 'SURVIVED').length).toBeGreaterThanOrEqual(4);
    expect((decision['questions'] as string[]).some((q) => /run the kill test/.test(q))).toBe(true);
  });

  it('ac38: S1 and S4 survive (production rejected them on invented losses and false duties); S2 with no collection step stays rejected', async () => {
    const { reading, judged } = await read(AC38);
    for (const key of ['S1', 'S4']) expect(byKey(judged, key).status).toBe('SURVIVED');
    for (const j of judged) expect(reasons(j)).not.toMatch(/EMPLOYMENT|lose \$58|7\.55/);
    expect(byKey(judged, 'S2').status).toBe('REJECTED');
    expect(reasons(byKey(judged, 'S2'))).toMatch(/missing a collection step/);
    /*
     * S3 is not kept rejected: its own figures net $24–$80 a sale ($200 less the $120 writer, the $50 commission and the
     * $6 PayPal fee), so the critic's "loss" is refuted, not confirmed. There is no loss on its figures to keep.
     */
    expect(byKey(judged, 'S3').refuted.find((r) => /lose \$96 per sale/.test(r.finding.detail))?.reason).toMatch(/nets \$24–\$80/);
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
  });
});
