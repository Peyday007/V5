/**
 * The whole-plan forecast of an exact session revision (docs/planning-final-plan-handoff.md, "Required integration
 * evidence"): `submitRevision` evaluates the revision's own structured inputs with Brain's model composition, quant
 * engine and acceptance rule (`forecastRevision`), and only that evaluation can bind `revisionForecast`.
 *
 * The world is the planning bench's (a migrated database, Cash Mode on, Brain's deliverables proved), with one opening
 * filed the way research files it (`fileOpening`): every card fact EVIDENCE, a measured 120 paid of 1,200, the owner's
 * stated sending capacity on the goal. Nothing here sets `revisionForecast` by hand.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { financialQualification, type ContractTerms, type PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import { revisionPortfolioInput } from '../server/services/goals/plan.ts';
import type { ModelInput, ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import type { PlanExecutor } from '../server/domain/planReady.ts';

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'forecast-author', model: 'claude-opus-5-5' };
const REVIEWER: PlanExecutor = { kind: 'MODEL', id: 'forecast-reviewer', model: 'claude-opus-5-5' };

let dir = '';
let goalId = '';
let opp = '';
let contractDigest = '';

const TERMS: ContractTerms = {
  targetCents: 300_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30,
  totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, exposureCapCents: 50_000,
  proofCondition: 'two paid orders from distinct buyers', ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN',
  exclusions: [], evidenceExclusions: [],
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revision-forecast-'));
  const { buildTemplate, proveDeliverables, fileOpening } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: t.file });
  await proveDeliverables();
  const { getCashMode } = await import('../server/repos/cashMode.ts');
  const cashModeId = (await getCashMode(t.projectId))!.id;
  opp = await fileOpening({
    key: 'property', title: 'Vendor-compliance spreadsheet for property managers', mechanism: 'PRODUCTIZED_SERVICE', industry: 'property management',
    payer: 'Property managers', price: 600, cost: 0, capital: 0, daysToCash: 5, hours: 0, performer: 'BRAIN',
    volume: '400 property managers are listed in the state directory; each needs one.', conversion: { paid: 120, of: 1200 },
  }, t, cashModeId, new Date());
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const created = await createGoal({ projectId: t.projectId, objective: 'Collect $3,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200.', actorRef: `person:${t.userId}`, userId: t.userId, now: new Date(Date.now() - 60_000) });
  if (!created.ok) throw new Error(created.reason);
  goalId = created.goal.id;
  // The owner's stated sending capacity, through the goal's own limits writer.
  const { setTargetLimits } = await import('../server/services/goals/target.ts');
  const { getWorkstream } = await import('../server/repos/register.ts');
  const limits = await setTargetLimits({ goal: (await getWorkstream(goalId))!, resources: '40 emails a day from the owner’s warmed mailboxes' });
  if (!limits.ok) throw new Error(limits.reason);
  const svc = await import('../server/services/planning/sessionPlanning.ts');
  await svc.linkOpening({ goalId, opportunityId: opp, actor: AUTHOR, why: 'the evidenced opening' });
  const c = await svc.establishContract({ goalId, words: 'Collect $3,000 in customer payments within 30 days…', source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-29' }, terms: TERMS, actor: AUTHOR });
  contractDigest = c.contract.digest;
}, 240_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A genuinely supported executable revision: Brain delivers at no direct cost, five prepaid orders from 400 contacts. */
function supported(over: Partial<PlanRevisionInput> = {}): PlanRevisionInput {
  return {
    goalId, contractDigest, parentRevisionId: null, stance: 'EXECUTABLE',
    strategy: { title: 'Vendor-compliance spreadsheets for property managers', opportunityIds: [opp], why: 'every link is on the card as evidence' },
    alternatives: [{ title: 'do nothing', why: 'collects nothing' }],
    steps: [
      { id: 'reach', kind: 'REACH', label: 'email property managers from the stated mailboxes', performer: 'BRAIN', costCents: 0, day: 1, dependsOn: null, evidence: ['conversion'] },
      { id: 'collect', kind: 'COLLECT', label: 'collect prepayment', performer: 'BRAIN', costCents: 0, day: 5, dependsOn: 'reach', evidence: ['price'] },
      { id: 'deliver', kind: 'DELIVER', label: 'Brain produces the spreadsheet', performer: 'BRAIN', costCents: 0, day: 6, dependsOn: 'collect', evidence: ['price'] },
    ],
    cash: [{ day: 5, kind: 'RECEIPT', amountCents: 300_000, label: 'five prepaid orders', settlesDay: 7 }],
    proofDay: 7,
    quantities: [
      { name: 'price', status: 'EVIDENCED', value: 600, unit: 'USD', sources: ['s1'], needs: null },
      { name: 'conversion', status: 'EVIDENCED', value: 10, unit: '% paid', sources: ['s2'], needs: null },
    ],
    sources: [
      { id: 's1', url: 'https://example.test/price', dated: '2026-11-01', claim: 'property managers pay $600', population: 'property managers', matchesBuyer: true, opportunityId: opp },
      { id: 's2', url: 'https://example.test/conversion', dated: '2026-11-01', claim: '120 paid pre-orders from 1,200 unique visitors', population: 'property managers', matchesBuyer: true, opportunityId: opp },
    ],
    validation: { proof: 'two paid orders', stop: ['no paid order by day 7'], continue: ['two paid orders'] },
    noPlan: null, reach: null, answers: [],
    chain: [{ opportunityId: opp, missing: [] }],
    resolves: [],
    members: [{ opportunityId: opp, deals: 5, price: 600, directCost: 0, capital: 0, settlesDay: 7, ownerHours: 0, contacts: 400 }],
    ...over,
  };
}

const memberOf = (over: Record<string, unknown>) => [{ ...supported().members![0]!, ...over }];

describe('the whole-plan forecast of the exact submitted revision', () => {
  let baseline: Awaited<ReturnType<typeof import('../server/services/planning/sessionPlanning.ts')['submitRevision']>>;

  it('(a) positive service-path control: a supported revision, evaluated on its own inputs by the existing engine, binds the forecast, passes review and qualifies', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    baseline = await svc.submitRevision({ revision: supported(), actor: AUTHOR, today: '2026-11-29' });
    expect(baseline.problems).toEqual([]);
    const f = baseline.brain.financial!;
    expect(f.gaps).toEqual([]);
    expect(f.status).toBe('ACCEPTED');
    expect(f.probability?.basis).toBe('EVIDENCED_PORTFOLIO');
    expect(f.probability!.lowerBound).toBeGreaterThanOrEqual(0.9);
    expect(f.acceptedIds).toEqual([opp]);
    expect(f.revisionForecast).toMatchObject({ revisionDigest: baseline.revision.digest, contractDigest, scope: 'WHOLE_PLAN', engine: { basis: 'PROBABILITY', members: [opp] } });
    expect(f.revisionForecast?.inputsKey).toMatch(/^[0-9a-f]{64}$/);
    // The evaluation read the revision's own inputs, each named.
    expect(f.applied!.join(' | ')).toMatch(/price evaluated at the revision's 600/);
    expect(f.applied!.join(' | ')).toMatch(/outreach: 400 contacts over 29 days/);
    // The goal-level search is kept beside it, labelled, and never qualifies the revision.
    expect(baseline.brain.goalFinancial?.revisionForecast ?? null).toBeNull();
    await svc.recordReview({ goalId, revisionId: baseline.revision.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'recomputed the forecast inputs against the card', findings: [] });
    const final = await svc.finalizePlan({ goalId, revisionId: baseline.revision.revisionId, actor: AUTHOR });
    expect(final.published).toBe(true);
    if (final.published) expect(final.final.qualification.reasons).toEqual([]);
    expect(final.published && final.qualifies).toBe(true);
    const state = await svc.planningState(goalId);
    expect(state.satisfiesGoal).toBe(true);
  }, 240_000);

  /*
   * (b) Each input changed independently: the prior approval does not carry to the changed revision (its binding names
   * the old digest), and the re-evaluation reads the new figure — recorded in `applied` or as a gap — rather than only
   * writing a new digest.
   */
  const mutations: Array<{ name: string; over: () => Partial<PlanRevisionInput>; reads: RegExp; qualifies: boolean }> = [
    {
      name: 'price above what buyers are shown to pay',
      over: () => ({ members: memberOf({ price: 900, deals: 4 }), cash: [{ day: 5, kind: 'RECEIPT', amountCents: 360_000, label: 'four prepaid orders', settlesDay: 7 }], quantities: [{ ...supported().quantities[0]!, value: 900 }, supported().quantities[1]!] }),
      reads: /charges 900, above the 600/,
      qualifies: false,
    },
    {
      name: 'a delivery and processing fee after proof',
      over: () => ({
        steps: supported().steps.map((s) => (s.id === 'deliver' ? { ...s, costCents: 15_000 } : s)),
        cash: [...supported().cash, { day: 8, kind: 'FEE', amountCents: 15_000, label: 'hosting and payment processing', stepId: 'deliver' }],
      }),
      reads: /150 committed beyond them/,
      qualifies: false,
    },
    {
      name: 'outreach volume cut to 20 contacts',
      over: () => ({ members: memberOf({ contacts: 20 }) }),
      reads: /outreach: 20 contacts over 29 days/,
      qualifies: false,
    },
    {
      name: 'outreach volume beyond the stated sending capacity',
      over: () => ({ members: memberOf({ contacts: 5_000 }) }),
      reads: /more than the 40 a day/,
      qualifies: false,
    },
    {
      name: 'delivery capacity of two',
      over: () => ({ members: memberOf({ capacity: 2 }) }),
      reads: /deals capped at 2/,
      qualifies: false,
    },
    {
      name: 'delivery on day 28',
      over: () => ({ steps: supported().steps.map((s) => (s.id === 'deliver' ? { ...s, day: 28 } : s)) }),
      reads: /evaluated at the revision's 27/,
      qualifies: false,
    },
    {
      name: 'settlement on day 29',
      over: () => ({ members: memberOf({ settlesDay: 29 }), cash: [{ day: 5, kind: 'RECEIPT', amountCents: 300_000, label: 'five orders paid on net terms', settlesDay: 29 }] }),
      reads: /evaluated at the revision's 28/,
      qualifies: false,
    },
  ];

  for (const m of mutations) {
    it(`(b) ${m.name}: the old approval does not qualify the changed revision, and its re-evaluation reads the new input`, async () => {
      const svc = await import('../server/services/planning/sessionPlanning.ts');
      const changed = await svc.submitRevision({ revision: supported(m.over()), actor: AUTHOR, today: '2026-11-29' });
      expect(changed.revision.digest).not.toBe(baseline.revision.digest);
      // The prior financial approval, carried onto the changed revision, does not qualify it.
      const borrowed = financialQualification({ revision: changed.revision, check: { digest: changed.revision.digest, problems: [], trace: { collectedInWindowCents: 1_000_000 }, brain: baseline.brain }, targetCents: TERMS.targetCents, required: 0.9 });
      expect(borrowed.qualifies).toBe(false);
      expect(borrowed.reasons.join(' ')).toMatch(/did not evaluate this exact revision/);
      // The re-evaluation is of the new input.
      const f = changed.brain.financial!;
      expect([...(f.applied ?? []), ...(f.gaps ?? [])].join(' | ')).toMatch(m.reads);
      if (f.revisionForecast) {
        expect(f.revisionForecast.revisionDigest).toBe(changed.revision.digest);
        expect(f.revisionForecast.inputsKey).not.toBe(baseline.brain.financial!.revisionForecast!.inputsKey);
      }
      // Within the caps: the check finds nothing, so what refuses it is the evaluation itself (or a gap it names).
      expect(changed.problems).toEqual([]);
      const own = financialQualification({ revision: changed.revision, check: { digest: changed.revision.digest, problems: changed.problems, trace: changed.trace, brain: changed.brain }, targetCents: TERMS.targetCents, required: 0.9 });
      expect(own.qualifies).toBe(m.qualifies);
      // The published plan is no longer the current revision.
      expect((await svc.planningState(goalId)).satisfiesGoal).toBe(false);
    }, 240_000);
  }

  it('(b) a cheaper price inside the evidence is re-evaluated on the new figure and binds only the new digest', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const cheaper = await svc.submitRevision({ revision: supported({ members: memberOf({ price: 500, deals: 6 }), cash: [{ day: 5, kind: 'RECEIPT', amountCents: 300_000, label: 'six prepaid orders', settlesDay: 7 }] }), actor: AUTHOR, today: '2026-11-29' });
    const f = cheaper.brain.financial!;
    expect(f.applied!.join(' | ')).toMatch(/price evaluated at the revision's 500/);
    expect(f.revisionForecast?.revisionDigest).toBe(cheaper.revision.digest);
    expect(f.revisionForecast?.inputsKey).not.toBe(baseline.brain.financial!.revisionForecast!.inputsKey);
  }, 240_000);

  it('(b) a changed contract: the old approval is stale, and re-evaluation reads the new contract’s target', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const next = await svc.establishContract({ goalId, words: 'Collect $3,000… and the owner now also wants $9,000', source: { kind: 'OWNER_MESSAGE', ref: 't2', at: '2026-11-29' }, terms: { ...TERMS, targetCents: 900_000 }, explanations: { targetCents: 'the owner raised the target in a later message; the record will follow' }, actor: AUTHOR });
    expect(next.changed).toBe(true);
    const old = await svc.planningState(goalId);
    expect(old.satisfiesGoal).toBe(false);
    const borrowed = financialQualification({ revision: { ...baseline.revision, contractDigest: next.contract.digest }, check: { digest: baseline.revision.digest, problems: [], trace: { collectedInWindowCents: 1_000_000 }, brain: baseline.brain }, targetCents: 900_000, required: 0.9 });
    expect(borrowed.qualifies).toBe(false);
    const r = await svc.submitRevision({ revision: supported({ contractDigest: next.contract.digest, members: memberOf({ deals: 15 }), cash: [{ day: 5, kind: 'RECEIPT', amountCents: 900_000, label: 'fifteen prepaid orders', settlesDay: 7 }] }), actor: AUTHOR, today: '2026-11-29' });
    const f = r.brain.financial!;
    expect(f.applied!.join(' | ')).toMatch(/contract: 9000 still to collect/);
    if (f.revisionForecast) expect(f.revisionForecast.contractDigest).toBe(next.contract.digest);
  }, 240_000);
});

describe('revisionPortfolioInput: each structured input is applied or named as a gap (pure)', () => {
  const fixed = (value: number): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: null, note: 'card' });
  const card = (over: Partial<ModelledOpportunity> = {}): ModelledOpportunity => ({
    opportunity: { id: 'cop_x', title: 'x', projectId: 'p' } as ModelledOpportunity['opportunity'], index: 1, tier: 'QUALIFIED', repeatable: true,
    price: fixed(600), capital: fixed(0), hours: fixed(0), daysToCash: fixed(5), close: fixed(0.1), respond: fixed(1), directCost: fixed(20), volume: fixed(400),
    agreed: false, agreedValue: 0, agreedDeals: 0, fulfilledBy: null, competitiveAward: false, ...over,
  });
  const base = (over: Partial<ModelledOpportunity> = {}) => ({ openings: [card(over)], remaining: 3000, daysLeft: 30, capitalCeiling: 500, beforeProof: 200, perWeek: null, resources: '40 emails a day', hours: null, knowledge: null });
  const plan = (member: Record<string, unknown> = {}, over: Partial<PlanRevisionInput> = {}) => ({
    strategy: { title: 't', opportunityIds: ['cop_x'], why: 'w' },
    steps: [
      { id: 'reach', kind: 'REACH' as const, label: 'r', performer: 'BRAIN', costCents: 0, day: 2, dependsOn: null, evidence: [] },
      { id: 'deliver', kind: 'DELIVER' as const, label: 'd', performer: 'BRAIN', costCents: 10_000, day: 6, dependsOn: null, evidence: [], executor: { operation: 'BRAIN_PRODUCES', performedBy: 'BRAIN' as const, provider: null, capabilities: [{ id: 'PRODUCE_SPREADSHEET', state: 'PRESENT' }], routine: true } },
    ],
    cash: [{ day: 5, kind: 'RECEIPT' as const, amountCents: 300_000, label: 'r', settlesDay: 8 }, { day: 6, kind: 'SPEND' as const, amountCents: 10_000, label: 'd', stepId: 'deliver' }],
    members: [{ opportunityId: 'cop_x', deals: 5, price: 600, directCost: 20, capital: 0, settlesDay: 8, contacts: 280, ...member }],
    ...over,
  });
  const terms = { targetCents: 300_000, windowDays: 30, totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, exposureCapCents: 40_000, ownerHoursPerWeek: null };

  it('control: a supported plan maps onto the engine input with no gap, under the contract', () => {
    const out = revisionPortfolioInput(base(), plan(), terms, { collected: 0 });
    expect(out.gaps).toEqual([]);
    const one = out.input!.openings[0]!;
    expect(one.price.value).toBe(600);
    expect(one.directCost.value).toBe(20);
    // Selling from day 2: the first receipt settles on day 8, so a deal takes at least 6 days to cash.
    expect(one.daysToCash.value).toBe(6);
    expect(out.input!.daysLeft).toBe(28);
    expect(out.input!.contactsPerDay?.value).toBe(10);
    // The tighter of the total-spend and exposure caps is the ceiling; 5 deals × $20 is all the schedule pays.
    expect(out.input).toMatchObject({ capitalCeiling: 400, beforeProof: 200, remaining: 3000, committed: { capital: 0, spend: 0 } });
  });

  it('a cost, outlay or delay better than the evidence, a missing member, receipt or delivery step are gaps, never dropped', () => {
    expect(revisionPortfolioInput(base(), plan({ directCost: 5 }), terms, { collected: 0 }).gaps.join(' ')).toMatch(/direct cost per deal: the revision states 5, more favourable than the 20/);
    expect(revisionPortfolioInput(base({ capital: fixed(50) }), plan({ capital: 0 }), terms, { collected: 0 }).gaps.join(' ')).toMatch(/money tied up: the revision states 0, more favourable than the 50/);
    expect(revisionPortfolioInput(base({ daysToCash: fixed(12) }), plan(), terms, { collected: 0 }).gaps.join(' ')).toMatch(/states 6, more favourable than the 12/);
    expect(revisionPortfolioInput(base(), plan({}, { members: [] }), terms, { collected: 0 }).gaps.join(' ')).toMatch(/no structured arithmetic/);
    expect(revisionPortfolioInput(base(), plan({}, { cash: [] }), terms, { collected: 0 }).gaps.join(' ')).toMatch(/no receipt/);
    expect(revisionPortfolioInput(base(), plan({}, { steps: plan().steps.filter((s) => s.kind !== 'DELIVER') }), terms, { collected: 0 }).gaps.join(' ')).toMatch(/no delivery step/);
    expect(revisionPortfolioInput(base(), plan({ contacts: null }), terms, { collected: 0 }).gaps.join(' ')).toMatch(/no outreach volume/);
    expect(revisionPortfolioInput({ ...base(), resources: null }, plan(), terms, { collected: 0 }).gaps.join(' ')).toMatch(/no sending capacity is evidenced/);
    expect(revisionPortfolioInput(base({ price: { ...fixed(600), provenance: 'ASSUMPTION' } }), plan(), terms, { collected: 0 }).gaps.join(' ')).toMatch(/no evidence that buyers pay it/);
  });

  it('a provider’s delivery needs a stated capacity and a performer; a missing capability is a gap', () => {
    const provider = plan().steps.map((s) => (s.kind === 'DELIVER' ? { ...s, performer: 'Acme Bookkeeping', executor: { operation: 'SUPPLIER_DELIVERS', performedBy: 'PROVIDER' as const, provider: 'Acme Bookkeeping', capabilities: [], routine: true } } : s));
    expect(revisionPortfolioInput(base(), plan({}, { steps: provider }), terms, { collected: 0 }).gaps.join(' ')).toMatch(/no delivery capacity/);
    const capped = revisionPortfolioInput(base(), plan({ capacity: 12 }, { steps: provider }), terms, { collected: 0 });
    expect(capped.gaps).toEqual([]);
    expect(capped.input!.openings[0]!.volume.value).toBe(12);
    const missing = plan().steps.map((s) => (s.kind === 'DELIVER' ? { ...s, executor: { ...s.executor!, capabilities: [{ id: 'PRODUCE_SPREADSHEET', state: 'NOT_DECLARED' }] } } : s));
    expect(revisionPortfolioInput(base(), plan({}, { steps: missing }), terms, { collected: 0 }).gaps.join(' ')).toMatch(/PRODUCE_SPREADSHEET is NOT_DECLARED/);
  });

  it('fees, refunds and costs beyond direct cost × deals are committed money; a schedule paying less than the deals cost is a gap', () => {
    const fee = plan({}, { cash: [...plan().cash, { day: 9, kind: 'FEE', amountCents: 4_500, label: 'processing', stepId: 'deliver' }, { day: 12, kind: 'REFUND', amountCents: 6_000, label: 'one refund' }] });
    expect(revisionPortfolioInput(base(), fee, terms, { collected: 0 }).input!.committed).toEqual({ capital: 0, spend: 105 });
    expect(revisionPortfolioInput(base(), plan({ directCost: 40 }), terms, { collected: 0 }).gaps.join(' ')).toMatch(/costs are missing from the schedule/);
  });

  it('the contract’s target, window and caps are the ones evaluated, not the goal record’s', () => {
    const out = revisionPortfolioInput(base(), plan(), { ...terms, targetCents: 500_000, windowDays: 20, totalSpendCapCents: 30_000, exposureCapCents: null }, { collected: 1000 });
    expect(out.input).toMatchObject({ remaining: 4000, daysLeft: 18, capitalCeiling: 300 });
  });
});
