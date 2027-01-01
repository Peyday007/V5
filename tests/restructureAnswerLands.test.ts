/**
 * Owner, 2026-11-20: "If a verified restructuring reduces required exposure
 * to $1,000, Brain can reconsider the opportunity. … This is not permission
 * to invent favorable assumptions."
 *
 * Before this change an opening held out on a limit sent one research
 * question per restructuring mechanism (`sendRestructureNeeds`), and the
 * accepted, sourced answer had nowhere to land: only a share stated on the
 * opening's own terms was ever read (`statedPrepayment`). A sourced answer
 * that suppliers in this trade invoice net 30, or that buyers pay a 50%
 * deposit, never reached the plan, so the opening stayed held out forever.
 *
 * The answer is traced to the question Brain asked (claim → orchestration →
 * mission → idea, whose scope names the goal and the opening and whose
 * wording names the mechanism), filed against that opening and mechanism
 * (`restructureEvidenceOf`), and the next portfolio read re-reads the held-out
 * opening on it (`evidencedRestructuring`): readmitted only when the
 * evidenced structure brings its exposure inside the goal's limit.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { launchMission, linkMission } from '../server/repos/russellMissions.ts';
import { createRun } from '../server/repos/runs.ts';
import { claimsAnsweringScope, createFragments, createOrchestration, insertClaims, recordClaimInvalidationMet } from '../server/repos/research.ts';
import { sendNeeds } from '../server/services/quant/needs.ts';
import { evaluateGoalPortfolio, type PlannedOpening } from '../server/services/goals/portfolio.ts';
import { goalGraphScope, restructureAnswerOf, restructureEvidenceOf, restructureNeedsOf, restructureQuestionOf } from '../server/services/goals/portfolioNeeds.ts';
import type { ModelInput, ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import type { Layer } from '../server/domain/types.ts';

const fixed = (v: number): ModelInput => ({ value: v, low: v, high: v, provenance: 'EVIDENCE', source: null, note: '' });
const swept = (low: number, high: number): ModelInput => ({ value: null, low, high, provenance: 'UNKNOWN', source: null, note: '' });
const estimatedCapital: ModelInput = {
  value: null,
  low: 4_000,
  high: 4_200,
  provenance: 'UNKNOWN',
  source: null,
  note: 'inferred from comparable openings',
  inferred: { tier: 'COMPARABLE', justified: false, p10: 4_000, p50: 4_100, p90: 4_200, observations: 3 },
};

const ID = 'cop_install';
const TITLE = 'Commercial kitchen equipment install';
const GOAL = 'wst_restructure';
function opening(over: Partial<PlannedOpening> = {}): PlannedOpening {
  return {
    opportunity: { id: ID, title: TITLE, paymentTerms: null } as unknown as ModelledOpportunity['opportunity'],
    index: 1,
    tier: 'QUALIFIED',
    repeatable: false,
    price: fixed(4_000),
    capital: estimatedCapital,
    hours: fixed(4),
    daysToCash: fixed(7),
    close: swept(0.3, 0.6),
    respond: swept(0.05, 0.15),
    directCost: fixed(2_500),
    volume: fixed(1),
    agreed: false,
    agreedValue: 0,
    agreedDeals: 0,
    fulfilledBy: null,
    competitiveAward: false,
    ...over,
  } as PlannedOpening;
}

const LIMITS = { remaining: 10_000, daysLeft: 30, capitalCeiling: 3_000, beforeProof: null, perWeek: null, resources: '40 emails a day', worlds: 400, seed: 7 };
const read = (one: PlannedOpening) => {
  const p = evaluateGoalPortfolio({ ...LIMITS, openings: [one] });
  return { p, d: p.demand.find((x) => x.opportunityId === ID)! };
};
const members = (p: ReturnType<typeof read>['p']): string[] => [...(p.best?.members ?? []), ...p.alternatives.flatMap((a) => a.members)].map((m) => m.opportunityId);

let projectId = '';
let layer: Layer;
let ownerId = '';

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  layer = await fixture.layerByName('Monetization Logic');
  const owner = await createUser({ email: `restructure-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'a-long-enough-password', isBrainAdmin: true });
  const started = await activate({ projectId, ownerUserId: owner.id, actorUserId: owner.id, objective: 'Collect 10000 dollars of settled cash.' });
  if (!started.ok) throw new Error('could not activate');
  ownerId = owner.id;
});

/** Send the held-out opening's restructuring questions exactly as `sendRestructureNeeds` does; the idea opened for each mechanism. */
async function askRestructuring(): Promise<Map<string, string>> {
  const { d } = read(opening());
  expect(d.heldOut).toMatch(/^held out of every combination/);
  const ideas = new Map<string, string>();
  for (const need of restructureNeedsOf(d)) {
    const [delivered] = await sendNeeds({ projectId, actorRef: ownerId, graphScope: goalGraphScope(GOAL, ID), needs: [need] });
    if (!delivered?.sent || delivered.to !== 'RESEARCH_CANDIDATE') throw new Error('restructuring question not sent');
    ideas.set(need.subject.replace(/^.*: /, ''), delivered.ref);
  }
  return ideas;
}

/** Research run on one idea, and one claim it produced. */
async function answer(candidateId: string, text: string, gate: { sourceUrl?: string | null; accepted?: boolean; invalidatedBy?: string } = {}): Promise<string> {
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'restructure' });
  const orchestration = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: 'Restructure', assignment: 'restructure', provider: 'WORKER', autoApprove: false });
  const [fragment] = await createFragments([
    {
      orchestrationId: orchestration.id, projectId, layerId: layer.id, fragmentIndex: 0, fragmentKey: 'restructure',
      question: 'How can it be restructured?', geography: 'United States', timeframe: 'as at 2026', population: null, definitions: null,
      requiredEvidence: [], acceptableSourceTypes: ['published terms'], excludedSourceTypes: [], completionCriteria: ['Terms.'],
      dependsOn: [], minIndependentSources: 1, status: 'ACCEPTED',
    },
  ]);
  const { mission } = await launchMission({ projectId, visibility: 'SHARED', objective: 'restructure', whyNow: 'test', idempotencyKey: `restructure:${candidateId}:${Math.random()}`, candidateId });
  await linkMission({ missionId: mission.id, orchestrationId: orchestration.id });
  const [row] = await insertClaims([
    {
      orchestrationId: orchestration.id, fragmentId: fragment!.id, passId: null, passKey: 'TARGETED' as const,
      invalidatedBy: gate.invalidatedBy ?? null, claim: text, claimType: 'SOURCED_FACT' as const, sourceUrl: gate.sourceUrl === undefined ? 'https://example.org/terms' : gate.sourceUrl, sourceTitle: 'Terms',
      sourcePublisher: 'A distributor', sourceDate: '2026-11-01', evidenceExcerpt: text, evidenceLocator: 'terms', evidenceLane: 'economics',
      retrievedAt: '2026-11-20T10:00:00.000Z', confidence: 0.8, validationState: 'SOURCED' as const, validationDetail: null,
      sourced: true, accepted: gate.accepted ?? true, rejectionReason: null, contentHash: `restructure:${Math.random()}:${text}`,
      structuralFinding: null, structuralSubject: null, structuralQualifier: null, structuralAmountCents: null,
    },
  ]);
  return row!.id;
}

/** The next portfolio read, with this goal's answers attached as `composeGoalModel` attaches them. */
async function nextRead() {
  const answers = await restructureEvidenceOf(projectId, GOAL);
  const evidence = answers.get(ID);
  return read(evidence?.length ? opening({ restructureEvidence: evidence }) : opening());
}

describe('an accepted, sourced answer to a restructuring question lands on the opening and mechanism it asked about', () => {
  it('supplier terms: "net 30" defers the supplier bill past the buyer\'s money, and the opening is readmitted at 1500–1700', async () => {
    const ideas = await askRestructuring();
    expect([...ideas.keys()]).toEqual(['prepayment', 'supplier terms', 'staged delivery', 'broker role', 'cheaper fulfilment']);
    expect(members((await nextRead()).p)).not.toContain(ID);

    const claimId = await answer(ideas.get('supplier terms')!, 'Restaurant equipment distributors invoice new commercial accounts on net 30 terms.');
    const answers = await restructureEvidenceOf(projectId, GOAL);
    expect(answers.get(ID)).toEqual([expect.objectContaining({ mechanism: 'SUPPLIER_TERMS', termDays: 30, claimId, sourceUrl: 'https://example.org/terms' })]);

    const { p, d } = await nextRead();
    expect(d.heldOut).toBeNull();
    expect(d.refused).toBeNull();
    expect(d.restructure).toBeNull();
    // 4000–4200 less the lowest held supplier cost (2500), paid 30 days after its bill, after the buyer's money (7 days).
    expect(d.capitalAtStart).toBe(1_700);
    expect(d.cashStructure).toMatch(/^EVIDENCE: the accepted answer "Restaurant equipment distributors invoice new commercial accounts on net 30 terms\." \(https:\/\/example\.org\/terms\): the supplier is paid 30 days after its bill.*so it ties up 1500–1700 at its start$/);
    expect(d.unestablished).toContain('money tied up');
    expect(members(p)).toContain(ID);
  });

  it('prepayment: "buyers pay a 50% deposit" brings 4000–4200 down to 2000–2200 inside the 3000 limit', async () => {
    const ideas = await askRestructuring();
    await answer(ideas.get('prepayment')!, 'Buyers of commercial kitchen installs pay a 50% deposit at order, the balance on completion.');
    const { p, d } = await nextRead();
    expect(d.heldOut).toBeNull();
    expect(d.capitalAtStart).toBe(2_200);
    expect(d.cashStructure).toMatch(/50% of the price \(at least 2000\) arrives before delivery.*so it ties up 2000–2200 at its start$/);
    expect(members(p)).toContain(ID);

    // A current buyer term reverses the old favorable research assumption. Keep
    // the accepted claim in the ledger, but it must not finance the revised opening.
    const answers = await restructureEvidenceOf(projectId, GOAL);
    expect(answers.get(ID)).toEqual([expect.objectContaining({ mechanism: 'PREPAYMENT', share: 0.5 })]);
    const changed = read(opening({
      opportunity: { ...opening().opportunity, paymentTerms: 'no payment upfront' },
      restructureEvidence: answers.get(ID),
    }));
    expect(changed.d.heldOut).toMatch(/^held out of every combination/);
    expect(changed.d.cashStructure ?? null).toBeNull();
    expect(members(changed.p)).not.toContain(ID);
  });

  it('an unsourced, unaccepted or off-question answer changes nothing', async () => {
    const ideas = await askRestructuring();
    await answer(ideas.get('supplier terms')!, 'Distributors invoice on net 30 terms.', { sourceUrl: null });
    await answer(ideas.get('prepayment')!, 'Buyers pay a 50% deposit at order.', { accepted: false });
    // Answers the mechanism establishes nothing from: a deposit with no share, terms only for established accounts, and terms shorter than the buyer takes to pay.
    await answer(ideas.get('prepayment')!, 'A deposit is taken at order.');
    await answer(ideas.get('supplier terms')!, 'Net 30 terms are offered only to established accounts.');
    // A broker answer is not yet read as a figure: it stays a question.
    await answer(ideas.get('broker role')!, 'Installers pay a 10% referral commission.');
    expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toBeUndefined();
    const { p, d } = await nextRead();
    expect(d.heldOut).toMatch(/^held out of every combination/);
    expect(d.cashStructure ?? null).toBeNull();
    expect(members(p)).not.toContain(ID);
  });

  it('an answer whose structure still leaves exposure over the limit, or whose terms fall due before the buyer pays, does not readmit it', async () => {
    const ideas = await askRestructuring();
    await answer(ideas.get('supplier terms')!, 'Distributors invoice on net 5 terms.');
    await answer(ideas.get('prepayment')!, 'Buyers pay a 10% deposit at order.');
    expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)?.map((e) => e.mechanism).sort()).toEqual(['PREPAYMENT', 'SUPPLIER_TERMS']);
    const { p, d } = await nextRead();
    // 10% of 4000 = 400 off 4000–4200 is 3600–3800, still over 3000; net 5 falls due before the buyer's 7 days.
    expect(d.heldOut).toMatch(/^held out of every combination/);
    expect(members(p)).not.toContain(ID);
    // Both mechanisms are answered, so neither is asked again; the rest still are.
    expect(d.restructure!.mechanisms.map((m) => m.mechanism)).toEqual(['STAGED_DELIVERY', 'BROKER_ROLE', 'CHEAPER_FULFILMENT']);
  });
});

describe('the question and the answer are read from Brain\'s own wording', () => {
  it('reads the opening and mechanism from the idea, even where a long title cut the mechanism off', () => {
    const scope = goalGraphScope(GOAL, ID);
    const statement = `For causal graph ${scope}, establish from sourced evidence: Do suppliers of what "${TITLE}" delivers extend payment terms to a new account …`;
    expect(restructureQuestionOf(GOAL, { title: `Causal unknown: whether "${TITLE}" can be restructured within the goal's limit: supplier terms`, statement })).toEqual({ opportunityId: ID, mechanism: 'SUPPLIER_TERMS' });
    expect(restructureQuestionOf(GOAL, { title: `Causal unknown: whether "${'x'.repeat(120)}" can be restructured within the goal's li`, statement })).toEqual({ opportunityId: ID, mechanism: 'SUPPLIER_TERMS' });
    // Another goal's question, or a question that is not a restructuring one, is not this goal's answer.
    expect(restructureQuestionOf('wst_other', { title: 'Causal unknown: whether "x" can be restructured within the goal\'s limit: prepayment', statement })).toBeNull();
    expect(restructureQuestionOf(GOAL, { title: 'Causal unknown: the price', statement: `For causal graph ${scope}, establish from sourced evidence: What is the price?` })).toBeNull();
  });

  it('keeps every gate on the claim', () => {
    const claim = { id: 'c1', claim: 'Suppliers invoice net 60.', accepted: true, sourceUrl: 'https://example.org' };
    expect(restructureAnswerOf(claim, 'SUPPLIER_TERMS')).toMatchObject({ termDays: 60 });
    expect(restructureAnswerOf({ ...claim, accepted: false }, 'SUPPLIER_TERMS')).toEqual({ refused: 'claim is not gated (accepted)' });
    expect(restructureAnswerOf({ ...claim, sourceUrl: null }, 'SUPPLIER_TERMS')).toEqual({ refused: 'claim has no source URL' });
    expect(restructureAnswerOf({ ...claim, claim: 'Buyers are invoiced net 30 after delivery.' }, 'PREPAYMENT')).toMatchObject({ refused: expect.stringMatching(/ARREARS/) });
    expect(restructureAnswerOf({ ...claim, claim: 'Suppliers do not extend terms to new accounts.' }, 'SUPPLIER_TERMS')).toMatchObject({ refused: expect.any(String) });
  });
});

describe('accepted funding changes wake the existing held-plan reader', () => {
  it('re-reads after an admitted scoped answer even when the opening and money rows did not change', async () => {
    const { planInputsFingerprint, inputsTakenOver, planDue, PLAN_EVIDENCE_FLOOR_MS, PLAN_REFRESH_MS } = await import('../server/services/goals/plan.ts');
    const ideas = await askRestructuring();
    const before = await planInputsFingerprint(projectId, GOAL);
    await answer(ideas.get('supplier terms')!, 'Suppliers invoice net 30.', { accepted: false });
    expect(await planInputsFingerprint(projectId, GOAL)).toBe(before);
    const when = { since: 1, now: PLAN_EVIDENCE_FLOOR_MS + 1, lastInputs: before };
    expect(planDue({ ...when, inputs: before })).toBeNull();
    await answer(ideas.get('supplier terms')!, 'Restaurant equipment distributors invoice new commercial accounts on net 30 terms.');
    expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toHaveLength(1);
    const after = await planInputsFingerprint(projectId, GOAL);
    expect(after).not.toBe(before);
    expect(planDue({ ...when, inputs: after })).toBe('EVIDENCE');
    expect(inputsTakenOver(before, after)).toBe(before);
    expect(planDue({ ...when, inputs: after, lastInputs: after })).toBeNull();
    expect(await planInputsFingerprint(projectId, GOAL)).toBe(after);
    expect(planDue({ ...when, now: PLAN_REFRESH_MS + 1, inputs: after })).toBe('REFRESH');
    // A held portfolio can take the same ordinary read; no new approval.
    expect((await nextRead()).d.capitalAtStart).toBe(1_700);
  });
});

describe('durably recorded forecast correction wakes a held reader independently of callback', () => {
  it('scopes the arrival to the corrected goal and preserves it during a read', async () => {
    const { createWorkstream, recordWorkstreamEvent } = await import('../server/repos/register.ts');
    const { planInputsFingerprint, inputsTakenOver, planDue, PLAN_EVIDENCE_FLOOR_MS } = await import('../server/services/goals/plan.ts');
    const make = (title: string) => createWorkstream({ projectId, title, intent: 'Controlled correction replay', purpose: 'REVENUE_DIRECT', createdByUserId: ownerId });
    const goal = await make('Correction target');
    const other = await make('Other goal');
    const f = () => planInputsFingerprint(projectId, goal.id);
    const before = await f();
    const note = (workstreamId: string, kind: string) => recordWorkstreamEvent({ workstreamId, kind, summary: 'Controlled forecast correction', detail: { key: 'fixture-correction', recompute: true }, actorRef: 'BRAIN' });
    await note(other.id, 'FORECAST_CORRECTION');
    await note(goal.id, 'CONTROLLED_UNRELATED');
    expect(await f()).toBe(before);
    // The durable note is inserted; the volatile replan notification is deliberately absent.
    await note(goal.id, 'FORECAST_CORRECTION');
    const after = await f();
    const when = { since: 1, now: PLAN_EVIDENCE_FLOOR_MS + 1, lastInputs: before };
    expect(after).not.toBe(before);
    expect(planDue({ ...when, inputs: after })).toBe('EVIDENCE');
    expect(inputsTakenOver(before, after)).toBe(before);
    expect(planDue({ ...when, inputs: after, lastInputs: after })).toBeNull();
    expect(await f()).toBe(after);
  });
});

describe('contradictory accepted restructuring terms do not finance a revised opening', () => {
  it('holds a formerly feasible supplier-funded route when sourced terms reverse, and wakes the existing plan reader', async () => {
    const { planInputsFingerprint, planDue, PLAN_EVIDENCE_FLOOR_MS } = await import('../server/services/goals/plan.ts');
    const ideas = await askRestructuring();
    const supplier = ideas.get('supplier terms')!;
    const oldClaim = await answer(supplier, 'Restaurant equipment distributors invoice new commercial accounts on net 30 terms.');
    const admitted = await nextRead();
    expect(admitted.d.capitalAtStart).toBe(1_700);
    expect(members(admitted.p)).toContain(ID);
    const prior = await planInputsFingerprint(projectId, GOAL);

    await answer(supplier, 'Suppliers do not extend terms to new accounts.', { accepted: false });
    expect(await planInputsFingerprint(projectId, GOAL)).toBe(prior);
    const adverseClaim = await answer(supplier, 'Suppliers do not extend terms to new accounts.');
    const retained = await claimsAnsweringScope(projectId, goalGraphScope(GOAL, ''));
    expect(retained.map(({ claim }) => claim.id)).toEqual(expect.arrayContaining([oldClaim, adverseClaim]));
    const current = await planInputsFingerprint(projectId, GOAL);
    expect(current).not.toBe(prior);
    expect(planDue({ since: 1, now: PLAN_EVIDENCE_FLOOR_MS + 1, lastInputs: prior, inputs: current })).toBe('EVIDENCE');
    const reversed = await nextRead();
    expect(reversed.d.heldOut).toMatch(/^held out of every combination/);
    expect(reversed.d.cashStructure ?? null).toBeNull();
    expect(members(reversed.p)).not.toContain(ID);
    expect(await planInputsFingerprint(projectId, GOAL)).toBe(current);
  });

  it('holds a formerly feasible buyer advance on contradictory accepted terms without dropping a separate supplier answer', async () => {
    const ideas = await askRestructuring();
    const prepay = ideas.get('prepayment')!;
    await answer(prepay, 'Buyers of commercial kitchen installs pay a 50% deposit at order, the balance on completion.');
    expect((await nextRead()).d.capitalAtStart).toBe(2_200);
    // A distributor's outgoing terms are not a contradiction of buyer funding.
    const { planInputsFingerprint } = await import('../server/services/goals/plan.ts');
    const before = await planInputsFingerprint(projectId, GOAL);
    for (const text of ['Distributors pay on delivery.', 'Distributors pay net 30.', 'Distributors are not required to prepay.']) {
      await answer(prepay, text);
      expect((await nextRead()).d.capitalAtStart).toBe(2_200);
      expect(await planInputsFingerprint(projectId, GOAL)).toBe(before);
    }
    await answer(prepay, 'Buyers have no need to prepay.');
    const reversed = await nextRead();
    expect(reversed.d.heldOut).toMatch(/^held out of every combination/);
    expect(reversed.d.cashStructure ?? null).toBeNull();
    expect(members(reversed.p)).not.toContain(ID);

    await answer(ideas.get('supplier terms')!, 'Restaurant equipment distributors invoice new commercial accounts on net 30 terms.');
    const independent = await nextRead();
    expect(independent.d.capitalAtStart).toBe(1_700);
    expect(independent.d.cashStructure).toMatch(/supplier is paid 30 days/);
    expect(independent.d.cashStructure).not.toMatch(/50% of the price/);
    expect(members(independent.p)).toContain(ID);
  });
});

describe('restructuring evidence must finance the counterparty named by its question', () => {
  // These are controlled claims inserted via the existing native research path,
  // not observed transactions. Keep the rejected records for later reconciliation.
  const cases = [
    {
      question: 'prepayment',
      wrong: ['Suppliers require 100% prepaid.', 'Vendors require 100% deposit.', 'Distributors require 100% deposit.',
        'Suppliers require 100% prepaid, buyers unspecified.'],
      independentQuestion: 'supplier terms',
      independentText: 'Suppliers offer net 30.',
      independentMechanism: 'SUPPLIER_TERMS',
      independentCapital: 1_700,
      independentBasis: /supplier is paid 30 days/,
      excludedBasis: /of the price .*arrives before delivery/,
      correctText: 'Clients pay a 50% deposit at order.',
      correctMechanism: 'PREPAYMENT',
      correctFigure: { share: 0.5 },
    },
    {
      question: 'supplier terms',
      wrong: ['Customers receive net 30.', 'Buyers receive net 30.', 'Clients receive net 30.',
        'Customers receive net 30, suppliers unspecified.'],
      independentQuestion: 'prepayment',
      independentText: 'Buyers pay a 50% deposit at order.',
      independentMechanism: 'PREPAYMENT',
      independentCapital: 2_200,
      independentBasis: /50% of the price/,
      excludedBasis: /supplier is paid 30 days/,
      correctText: 'Vendors offer net 30.',
      correctMechanism: 'SUPPLIER_TERMS',
      correctFigure: { termDays: 30 },
    },
  ] as const;

  for (const scenario of cases) {
    it(`does not admit opposite/mixed-party ${scenario.question} or inflate independent financing`, async () => {
      const { planInputsFingerprint, planDue, PLAN_EVIDENCE_FLOOR_MS } = await import('../server/services/goals/plan.ts');
      const ideas = await askRestructuring();
      const wrongQuestion = ideas.get(scenario.question)!;
      const before = await planInputsFingerprint(projectId, GOAL);
      const wrongIds: string[] = [];
      for (const text of scenario.wrong) {
        wrongIds.push(await answer(wrongQuestion, text));
        expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toBeUndefined();
        const held = await nextRead();
        expect(held.d.heldOut).toMatch(/^held out of every combination/);
        expect(held.d.cashStructure ?? null).toBeNull();
        expect(members(held.p)).not.toContain(ID);
        expect(await planInputsFingerprint(projectId, GOAL)).toBe(before);
      }

      const independentId = await answer(ideas.get(scenario.independentQuestion)!, scenario.independentText);
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toEqual([
        expect.objectContaining({ claimId: independentId, mechanism: scenario.independentMechanism }),
      ]);
      const independent = await nextRead();
      expect(independent.d.capitalAtStart).toBe(scenario.independentCapital);
      expect(independent.d.heldOut).toBeNull();
      expect(independent.d.cashStructure).toMatch(scenario.independentBasis);
      expect(independent.d.cashStructure).not.toMatch(scenario.excludedBasis);
      expect(members(independent.p)).toContain(ID);
      const afterIndependent = await planInputsFingerprint(projectId, GOAL);
      expect(afterIndependent).not.toBe(before);
      expect(planDue({ since: 1, now: PLAN_EVIDENCE_FLOOR_MS + 1, lastInputs: before, inputs: afterIndependent })).toBe('EVIDENCE');

      // A delayed/repeated wrong-side answer must neither inflate the capital
      // offset nor wake a fresh evaluation with a false evidence arrival.
      wrongIds.push(await answer(wrongQuestion, scenario.wrong[0]));
      expect(await planInputsFingerprint(projectId, GOAL)).toBe(afterIndependent);
      expect((await nextRead()).d.capitalAtStart).toBe(scenario.independentCapital);

      // If there really is a correctly scoped figure for the mechanism, retain
      // that answer while the independent mechanism remains admitted.
      const correctId = await answer(wrongQuestion, scenario.correctText);
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toEqual(expect.arrayContaining([
        expect.objectContaining({ claimId: independentId, mechanism: scenario.independentMechanism }),
        expect.objectContaining({ claimId: correctId, mechanism: scenario.correctMechanism, ...scenario.correctFigure }),
      ]));
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toHaveLength(2);
      expect(await planInputsFingerprint(projectId, GOAL)).not.toBe(afterIndependent);
      const retained = await claimsAnsweringScope(projectId, goalGraphScope(GOAL, ''));
      expect(retained.map(({ claim }) => claim.id)).toEqual(expect.arrayContaining([...wrongIds, independentId, correctId]));
    });
  }
});

describe('competing supplier-credit terms do not depend on mention or claim order', () => {
  // Controlled native-ledger claims: not actual supplier commitments or cash.
  const termCases = [
    ['long first in one answer', ['Suppliers offer net 30 or net 3.']],
    ['short first in one answer', ['Suppliers offer net 3 or net 30.']],
    ['long first across answers', ['Suppliers offer net 30.', 'Suppliers offer net 3.']],
    ['short first across answers', ['Suppliers offer net 3.', 'Suppliers offer net 30.']],
  ] as const;

  for (const [name, texts] of termCases) {
    it(`uses the shortest stated term: ${name}`, async () => {
      const ideas = await askRestructuring();
      const supplier = ideas.get('supplier terms')!;
      const claimIds: string[] = [];
      for (const text of texts) claimIds.push(await answer(supplier, text));

      const evidence = (await restructureEvidenceOf(projectId, GOAL)).get(ID) ?? [];
      expect(Math.min(...evidence.filter((a) => a.mechanism === 'SUPPLIER_TERMS').map((a) => a.termDays ?? Infinity))).toBe(3);
      const short = await nextRead();
      expect(short.d.heldOut).toMatch(/^held out of every combination/);
      expect(short.d.cashStructure ?? null).toBeNull();
      expect(members(short.p)).not.toContain(ID);

      const buyerId = await answer(ideas.get('prepayment')!, 'Buyers pay a 50% deposit at order.');
      const independent = await nextRead();
      expect(independent.d.capitalAtStart).toBe(2_200);
      expect(independent.d.heldOut).toBeNull();
      expect(independent.d.cashStructure).toMatch(/50% of the price/);
      expect(independent.d.cashStructure).not.toMatch(/supplier is paid/);
      expect(members(independent.p)).toContain(ID);
      const retained = await claimsAnsweringScope(projectId, goalGraphScope(GOAL, ''));
      expect(retained.map(({ claim }) => claim.id)).toEqual(expect.arrayContaining([...claimIds, buyerId]));
    });
  }

  it('contests earlier supplier credit when a later accepted answer includes trailing net zero, without losing buyer funding', async () => {
    const { planInputsFingerprint, planDue, PLAN_EVIDENCE_FLOOR_MS } = await import('../server/services/goals/plan.ts');
    const ideas = await askRestructuring();
    const supplier = ideas.get('supplier terms')!;
    const oldId = await answer(supplier, 'Suppliers offer net 30.');
    const admitted = await nextRead();
    expect(admitted.d.capitalAtStart).toBe(1_700);
    expect(admitted.d.cashStructure).toMatch(/supplier is paid 30 days/);
    expect(members(admitted.p)).toContain(ID);
    const buyerId = await answer(ideas.get('prepayment')!, 'Buyers pay a 50% deposit at order.');
    const prior = await planInputsFingerprint(projectId, GOAL);

    const adverse = 'Suppliers offer net 30 or net 0.';
    await answer(supplier, adverse, { accepted: false });
    expect(await planInputsFingerprint(projectId, GOAL)).toBe(prior);
    const adverseId = await answer(supplier, adverse);
    expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toEqual([
      expect.objectContaining({ claimId: buyerId, mechanism: 'PREPAYMENT', share: 0.5 }),
    ]);
    const revised = await nextRead();
    expect(revised.d.capitalAtStart).toBe(2_200);
    expect(revised.d.cashStructure).toMatch(/50% of the price/);
    expect(revised.d.cashStructure).not.toMatch(/supplier is paid/);
    expect(revised.d.heldOut).toBeNull();
    expect(members(revised.p)).toContain(ID);

    const current = await planInputsFingerprint(projectId, GOAL);
    expect(current).not.toBe(prior);
    expect(planDue({ since: 1, now: PLAN_EVIDENCE_FLOOR_MS + 1, lastInputs: prior, inputs: current })).toBe('EVIDENCE');
    const retained = await claimsAnsweringScope(projectId, goalGraphScope(GOAL, ''));
    expect(retained.map(({ claim }) => claim.id)).toEqual(expect.arrayContaining([oldId, adverseId, buyerId]));
    expect(await planInputsFingerprint(projectId, GOAL)).toBe(current);
  });
});

describe('standalone zero or deferred buyer claims contest older advance independently of claim order', () => {
  // Controlled sourced claims, not actual buyer commitments or cash.
  for (const adverse of ['0% prepaid', 'Buyers pay later.', 'Buyers pay a 0% deposit at order.']) {
    it(`contests only the older buyer advance after accepted "${adverse}" and wakes the existing reader`, async () => {
      const { planInputsFingerprint, planDue, PLAN_EVIDENCE_FLOOR_MS } = await import('../server/services/goals/plan.ts');
      const ideas = await askRestructuring();
      const buyer = ideas.get('prepayment')!;
      const oldId = await answer(buyer, 'Buyers pay a 50% deposit at order.');
      const supplierId = await answer(ideas.get('supplier terms')!, 'Suppliers offer net 30.');
      const expected = [
        expect.objectContaining({ claimId: oldId, mechanism: 'PREPAYMENT', share: 0.5 }),
        expect.objectContaining({ claimId: supplierId, mechanism: 'SUPPLIER_TERMS', termDays: 30 }),
      ];
      const funded = (await restructureEvidenceOf(projectId, GOAL)).get(ID);
      expect(funded).toEqual(expect.arrayContaining(expected));
      expect(funded).toHaveLength(2);
      const prior = await planInputsFingerprint(projectId, GOAL);
      const financeable = await nextRead();
      expect(financeable.d.capitalAtStart).toBe(0);
      expect(financeable.d.heldOut).toBeNull();
      expect(members(financeable.p)).toContain(ID);
      await answer(buyer, adverse, { accepted: false });
      await answer(buyer, adverse, { sourceUrl: null });
      expect(await planInputsFingerprint(projectId, GOAL)).toBe(prior);
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toEqual(expect.arrayContaining(expected));
      const adverseId = await answer(buyer, adverse);
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toEqual([expect.objectContaining({ claimId: supplierId, mechanism: 'SUPPLIER_TERMS', termDays: 30 })]);
      const revised = await nextRead();
      expect(revised.d.capitalAtStart).toBe(1_700);
      expect(revised.d.heldOut).toBeNull();
      expect(revised.d.cashStructure).toMatch(/supplier is paid 30 days/);
      expect(revised.d.cashStructure).not.toMatch(/of the price .*arrives before delivery/);
      expect(members(revised.p)).toContain(ID);
      const current = await planInputsFingerprint(projectId, GOAL);
      expect(current).not.toBe(prior);
      const due = { since: 1, now: PLAN_EVIDENCE_FLOOR_MS + 1, inputs: current };
      expect(planDue({ ...due, lastInputs: prior })).toBe('EVIDENCE');
      const repeatId = await answer(buyer, adverse);
      expect(await planInputsFingerprint(projectId, GOAL)).toBe(current);
      expect(planDue({ ...due, lastInputs: current })).toBeNull();
      const retained = await claimsAnsweringScope(projectId, goalGraphScope(GOAL, ''));
      expect(retained.map(({ claim }) => claim.id)).toEqual(expect.arrayContaining([oldId, supplierId, adverseId, repeatId]));
    });
  }

  for (const [name, terms] of [
    ['zero before positive', ['0% prepaid', '100% prepaid']],
    ['full-sentence zero before positive', ['Buyers pay a 0% deposit at order.', 'Buyers pay a 50% deposit at order.']],
    ['defer before positive', ['pay later', '100% prepaid']],
    ['joint zero', ['100% prepaid or 0% prepaid']],
    ['joint defer', ['100% prepaid or pay later']],
  ] as const) {
    it(`does not fund buyer-only opening for ${name}; independent supplier funding still works`, async () => {
      const { planInputsFingerprint } = await import('../server/services/goals/plan.ts');
      const ideas = await askRestructuring();
      const buyer = ideas.get('prepayment')!;
      const before = await planInputsFingerprint(projectId, GOAL);
      const claimIds: string[] = [];
      for (const term of terms) {
        claimIds.push(await answer(buyer, term));
        expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toBeUndefined();
        expect(await planInputsFingerprint(projectId, GOAL)).toBe(before);
      }
      const held = await nextRead();
      expect(held.d.heldOut).toMatch(/^held out of every combination/);
      expect(held.d.cashStructure ?? null).toBeNull();
      expect(members(held.p)).not.toContain(ID);
      const supplierId = await answer(ideas.get('supplier terms')!, 'Suppliers offer net 30.');
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toEqual([expect.objectContaining({ claimId: supplierId, mechanism: 'SUPPLIER_TERMS', termDays: 30 })]);
      const supplierOnly = await nextRead();
      expect(supplierOnly.d.capitalAtStart).toBe(1_700);
      expect(supplierOnly.d.heldOut).toBeNull();
      expect(supplierOnly.d.cashStructure).toMatch(/supplier is paid 30 days/);
      expect(supplierOnly.d.cashStructure).not.toMatch(/of the price .*arrives before delivery/);
      expect(members(supplierOnly.p)).toContain(ID);
      const retained = await claimsAnsweringScope(projectId, goalGraphScope(GOAL, ''));
      expect(retained.map(({ claim }) => claim.id)).toEqual(expect.arrayContaining([...claimIds, supplierId]));
    });
  }
});

describe('conditional supplier credit is not spendable and contests older credit in either claim order', () => {
  // Controlled sourced statements in the native research path, not actual supplier commitments.
  const restrictions = [
    'Net 30 terms are offered only to established accounts.',
    'Suppliers offer net 30 subject to credit approval.',
  ] as const;
  for (const adverse of restrictions) {
    it(`withdraws older supplier credit on accepted "${adverse}" while preserving independent buyer funds`, async () => {
      const { planInputsFingerprint, inputsTakenOver, planDue, PLAN_EVIDENCE_FLOOR_MS, PLAN_REFRESH_MS } = await import('../server/services/goals/plan.ts');
      const ideas = await askRestructuring();
      const supplier = ideas.get('supplier terms')!;
      const oldId = await answer(supplier, 'Suppliers offer net 30.');
      const admitted = await nextRead();
      expect(admitted.d.capitalAtStart).toBe(1_700);
      expect(members(admitted.p)).toContain(ID);
      const buyerId = await answer(ideas.get('prepayment')!, 'Buyers pay a 50% deposit at order.');
      const expected = [
        expect.objectContaining({ claimId: oldId, mechanism: 'SUPPLIER_TERMS', termDays: 30 }),
        expect.objectContaining({ claimId: buyerId, mechanism: 'PREPAYMENT', share: 0.5 }),
      ];
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toEqual(expect.arrayContaining(expected));
      expect((await nextRead()).d.capitalAtStart).toBe(0);
      const prior = await planInputsFingerprint(projectId, GOAL);
      const outOfScopeIds: string[] = [];
      const supplierNeed = restructureNeedsOf(read(opening()).d).find((n) => n.subject.endsWith(': supplier terms'))!;
      for (const scope of [goalGraphScope(GOAL, 'cop_other'), goalGraphScope('wst_other', ID)]) {
        const [delivered] = await sendNeeds({ projectId, actorRef: ownerId, graphScope: scope, needs: [supplierNeed] });
        if (!delivered?.sent || delivered.to !== 'RESEARCH_CANDIDATE') throw new Error('other-scope question not sent');
        expect(delivered.ref).not.toBe(supplier);
        outOfScopeIds.push(await answer(delivered.ref, adverse));
      }
      await answer(supplier, adverse, { accepted: false });
      await answer(supplier, adverse, { sourceUrl: null });
      expect(await planInputsFingerprint(projectId, GOAL)).toBe(prior);
      // Refusal to treat an unrelated or permissive sentence as a new answer
      // must not invalidate the genuinely unconditional earlier credit.
      for (const control of [
        'Buyers get net 30 subject to credit approval.',
        'Net 30, no credit approval required.',
        'Net 30, credit approval is not required.',
        'Suppliers offer net 30. Shipping only to Michigan.',
      ]) {
        const controlId = await answer(supplier, control);
        // A positive but redundant admitted supplier answer can change the
        // claim-set fingerprint; neither it nor a refused answer may remove old credit.
        const evidence = (await restructureEvidenceOf(projectId, GOAL)).get(ID) ?? [];
        expect(evidence).toEqual(expect.arrayContaining(expected));
        expect(evidence.filter((a) => a.claimId === controlId && a.mechanism === 'PREPAYMENT')).toHaveLength(0);
        expect((await nextRead()).d.capitalAtStart).toBe(0);
      }
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toEqual(expect.arrayContaining(expected));
      const beforeWithdrawal = await planInputsFingerprint(projectId, GOAL);
      const adverseId = await answer(supplier, adverse);
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toEqual([
        expect.objectContaining({ claimId: buyerId, mechanism: 'PREPAYMENT', share: 0.5 }),
      ]);
      const revised = await nextRead();
      expect(revised.d.capitalAtStart).toBe(2_200);
      expect(revised.d.heldOut).toBeNull();
      expect(revised.d.cashStructure).toMatch(/50% of the price/);
      expect(revised.d.cashStructure).not.toMatch(/supplier is paid/);
      expect(members(revised.p)).toContain(ID);
      const current = await planInputsFingerprint(projectId, GOAL);
      expect(current).not.toBe(beforeWithdrawal);
      const due = { since: 1, now: PLAN_EVIDENCE_FLOOR_MS + 1, inputs: current };
      expect(planDue({ ...due, lastInputs: beforeWithdrawal })).toBe('EVIDENCE');
      expect(inputsTakenOver(beforeWithdrawal, current)).toBe(beforeWithdrawal);
      const repeatId = await answer(supplier, adverse);
      expect(await planInputsFingerprint(projectId, GOAL)).toBe(current);
      expect(planDue({ ...due, lastInputs: current })).toBeNull();
      expect(planDue({ ...due, now: PLAN_REFRESH_MS + 1, lastInputs: current })).toBe('REFRESH');
      const retained = await claimsAnsweringScope(projectId, goalGraphScope(GOAL, ''));
      expect(retained.map(({ claim }) => claim.id)).toEqual(expect.arrayContaining([oldId, buyerId, adverseId, repeatId, outOfScopeIds[0]]));
    });

    it(`does not fund a supplier-only opening for adverse-first "${adverse}" or subsequently revive old credit`, async () => {
      const { planInputsFingerprint, planDue, PLAN_EVIDENCE_FLOOR_MS } = await import('../server/services/goals/plan.ts');
      const ideas = await askRestructuring();
      const supplier = ideas.get('supplier terms')!;
      const before = await planInputsFingerprint(projectId, GOAL);
      const adverseId = await answer(supplier, adverse);
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toBeUndefined();
      expect(await planInputsFingerprint(projectId, GOAL)).toBe(before);
      const olderId = await answer(supplier, 'Suppliers offer net 30.');
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toBeUndefined();
      expect(await planInputsFingerprint(projectId, GOAL)).toBe(before);
      const held = await nextRead();
      expect(held.d.heldOut).toMatch(/^held out of every combination/);
      expect(held.d.cashStructure ?? null).toBeNull();
      expect(members(held.p)).not.toContain(ID);

      const buyerId = await answer(ideas.get('prepayment')!, 'Buyers pay a 50% deposit at order.');
      expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)).toEqual([
        expect.objectContaining({ claimId: buyerId, mechanism: 'PREPAYMENT', share: 0.5 }),
      ]);
      const buyerOnly = await nextRead();
      expect(buyerOnly.d.capitalAtStart).toBe(2_200);
      expect(buyerOnly.d.heldOut).toBeNull();
      expect(buyerOnly.d.cashStructure).toMatch(/50% of the price/);
      expect(buyerOnly.d.cashStructure).not.toMatch(/supplier is paid/);
      expect(members(buyerOnly.p)).toContain(ID);
      const after = await planInputsFingerprint(projectId, GOAL);
      expect(after).not.toBe(before);
      expect(planDue({ since: 1, now: PLAN_EVIDENCE_FLOOR_MS + 1, lastInputs: before, inputs: after })).toBe('EVIDENCE');
      const retained = await claimsAnsweringScope(projectId, goalGraphScope(GOAL, ''));
      expect(retained.map(({ claim }) => claim.id)).toEqual(expect.arrayContaining([adverseId, olderId, buyerId]));
    });
  }
});

for (const invalidateBuyer of [true, false]) {
  it(`withdraws invalidated ${invalidateBuyer ? 'buyer' : 'supplier'} funding without deleting history`, async () => {
    const { planInputsFingerprint, planDue, PLAN_EVIDENCE_FLOOR_MS } = await import('../server/services/goals/plan.ts');
    const ideas = await askRestructuring();
    const condition = { invalidatedBy: 'terms withdrawn' };
    const buyer = await answer(ideas.get('prepayment')!, 'Buyers pay a 50% deposit at order.', invalidateBuyer ? condition : {});
    const supplier = await answer(ideas.get('supplier terms')!, 'Suppliers offer net 30.', invalidateBuyer ? {} : condition);
    const [id, keep] = invalidateBuyer ? [buyer, supplier] as const : [supplier, buyer] as const;
    const fp = () => planInputsFingerprint(projectId, GOAL);
    const before = await fp();
    expect((await nextRead()).d.capitalAtStart).toBe(0);
    expect(await recordClaimInvalidationMet(keep, 'no condition')).toBeNull();
    expect(await fp()).toBe(before);
    const at = '2026-11-21T10:00:00.000Z';
    const row = await recordClaimInvalidationMet(id, 'withdrawn', at);
    expect(row).toMatchObject({ accepted: true, invalidationMetAt: at });
    expect(restructureAnswerOf(row!, invalidateBuyer ? 'PREPAYMENT' : 'SUPPLIER_TERMS')).toHaveProperty('refused');
    expect((await restructureEvidenceOf(projectId, GOAL)).get(ID)?.map(a => a.claimId)).toEqual([keep]);
    expect((await nextRead()).d.capitalAtStart).toBe(invalidateBuyer ? 1_700 : 2_200);
    const after = await fp();
    const due = { since: 1, now: 1 + PLAN_EVIDENCE_FLOOR_MS, inputs: after };
    expect(planDue({ ...due, lastInputs: before })).toBe('EVIDENCE');
    await recordClaimInvalidationMet(id, 'confirmed', at);
    expect(await fp()).toBe(after);
    expect(planDue({ ...due, lastInputs: after })).toBeNull();
    const history = await claimsAnsweringScope(projectId, goalGraphScope(GOAL, ''));
    expect(history.map(x => x.claim.id)).toEqual(expect.arrayContaining([buyer, supplier]));
  });
}
