/**
 * ORIGINATED:UNMET_NEED:field-exposure — 85 of 356 openings blocked on one open
 * need: "Exposure … → State the maximum cash out before the money is usable."
 *
 * The card's load-bearing `exposure` field is research's to answer (card.ts,
 * BRAIN_RESEARCH) and its answer lands on `peak_funding_cents` (answers.ts
 * COLUMN). Path research asked the peak cash out as `requiredCapital` instead —
 * a field Brain proposes from published costs, with no column — so no research
 * answer could ever reach the exposure and every FIELD:exposure need stayed
 * open. These pin the routing for every future job of this kind: each field the
 * pass asks is one research owns and one an answer can land on.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKind, getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration, currentFragments, decideClaim, insertClaims, updateFragment } from '../server/repos/research.ts';
import { launchMission, linkMission, transitionMission } from '../server/repos/russellMissions.ts';
import { parseBlockerKey, type Layer } from '../server/domain/types.ts';
import { questionKey } from '../server/services/cash/conditions.ts';
import { exposureQuestionUnanswerable, reconcileDiscoverableGaps, startNeedWork } from '../server/services/cash/operate.ts';
import {
  RESEARCH_ATTEMPT_EVENT,
  askFor,
  askedField,
  attemptHistory,
  linkOfField,
  planFieldsFor,
  quantityFields,
  researchFields,
  researchGoalPaths,
  noExposureToAsk,
  rewordQueuedQuestions,
  type PathResearchReading,
} from '../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';
import { COLUMN, applyResearchAnswers, figureFor } from '../server/services/cash/answers.ts';
import { evidenceCard, fieldOwner } from '../server/services/cash/card.ts';
import type { CashOpportunity } from '../server/domain/types.ts';
import type { PlanReading } from '../server/services/goals/plan.ts';

/**
 * Fields whose answer is a card fact the plan reads directly (goalScenario, revisionForecast) rather than a column.
 * Listed explicitly so a new ask must be placed in one category or the other.
 */
const FACT_ONLY = new Set(['timeToFirstCash', 'directCosts', 'buyerVolume', 'conversionRates', 'revenueRange']);
/** Written to its own dated column by `writeEvidenceAnswerOrWhy`, outside COLUMN. */
const OWN_COLUMN = new Set(['buyingEvidence']);

function priority(field: string, opportunityId = 'opp_1'): Pick<PlanReading, 'researchPriority'> {
  return {
    researchPriority: [{ variable: `plan:${opportunityId}:${field}`, opportunityId, field, decision: 'RESEARCH_FIRST', value: 1, reason: 'test' }],
  } as unknown as Pick<PlanReading, 'researchPriority'>;
}

describe('path research asks the peak cash out where an answer can land (field-exposure)', () => {
  it('asks the economics link for the exposure, a column research owns', () => {
    const economics = researchFields().filter((one) => one.link === 'ECONOMICS').map((one) => one.field);
    expect(economics).toContain('exposure');
    expect(economics).not.toContain('requiredCapital');
    expect(COLUMN['exposure']).toBe('peak_funding_cents');
    expect(linkOfField('exposure')).toBe('ECONOMICS');
  });

  it('asks only fields research owns, each with somewhere for its answer to land', () => {
    for (const { field } of researchFields()) {
      expect(fieldOwner(field), field).toBe('BRAIN_RESEARCH');
      expect(field in COLUMN || OWN_COLUMN.has(field) || FACT_ONLY.has(field), `${field} has no column and is not a listed fact-only field`).toBe(true);
    }
  });

  it('routes a plan condition on the exposure, or on its capital alias, to the one exposure question', () => {
    expect(planFieldsFor(priority('exposure'), 'opp_1')).toEqual(['exposure']);
    expect(planFieldsFor(priority('requiredCapital'), 'opp_1')).toEqual(['exposure']);
    expect(askedField('requiredCapital')).toBe('exposure');
    expect(askedField('payer')).toBe('payer');
  });
});

/*
 * Repair F3: path research and operate.ts share the question key (`questionKey`) and the blocker (FIELD:exposure), so
 * the card's own question — "State the maximum cash out before the money is usable." — was what path research found
 * and deferred to. Queued with no research behind it, it read as "being researched" and nothing was asked; finished
 * with its mission DONE, it was left to the application pass for ever; and an opening no goal reading considers was
 * never reached at all. In each case the path wording (payments, their timing, the payment terms) never reached the
 * work.
 */
describe('the path question reaches every opening blocked on the card exposure question (repair F3)', () => {
  const CARD_TASK = 'State the maximum cash out before the money is usable.';
  const DAY = 24 * 60 * 60 * 1000;
  const t0 = Date.parse('2026-11-20T00:00:00.000Z');
  let projectId = '';
  let userId = '';
  let cashModeId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `exp-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function opening(title: string): Promise<string> {
    return (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' })).id;
  }

  /** The card question operate.ts raises: the card's words, under the shared key and blocker. */
  async function cardQuestion(id: string): Promise<string> {
    const need = await raiseNeed({ projectId, opportunityId: id, actorRef: 'BRAIN', blockedAction: `Exposure for "${id}"`, whyItMatters: 'This card cannot be tested without it.', recommendedPath: CARD_TASK, setupEffort: 'One bounded look.', nextStep: CARD_TASK, completionCondition: 'The exposure is recorded on this card.', blocksState: 'EXECUTING', requestKey: questionKey(id, 'exposure'), blockerKey: parseBlockerKey('FIELD:exposure') });
    if (!need.ok) throw new Error(need.reason);
    return need.value.id;
  }

  function reading(ids: string[]): PathResearchReading {
    const considered: ConsideredOpening[] = ids.map((id) => ({ opportunityId: id, title: `Opening ${id}`, modelled: true, missing: ['ECONOMICS'], supportedReach: 10_000, potentialReach: 10_000, competitiveAward: false, volumeEstablished: true, paysOnce: false, stage: 'A_THEORETICAL' }));
    return { considered, target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
  }

  const exposureNeeds = async (id: string) => (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && n.blockerKey === 'FIELD:exposure');
  const openExposure = async (id: string) => (await exposureNeeds(id)).filter((n) => n.state === 'OPEN');

  it('replaces a queued card question on a considered opening with the path question, under the same key', async () => {
    const id = await opening('Commercial mechanical service contracts');
    const card = await cardQuestion(id);
    await researchGoalPaths({ reading: reading([id]), projectId, now: new Date(t0) });
    const open = await openExposure(id);
    expect(open).toHaveLength(1);
    expect(open[0]!.id).not.toBe(card);
    expect(open[0]!.requestKey).toBe(questionKey(id, 'exposure'));
    expect(open[0]!.nextStep).toMatch(/payment terms/);
    expect((await exposureNeeds(id)).find((n) => n.id === card)!.state).toBe('WITHDRAWN');
    // A second pass is not a second replacement: the path question is its own and waits on its research.
    await researchGoalPaths({ reading: reading([id]), projectId, now: new Date(t0 + DAY) });
    expect((await openExposure(id)).map((n) => n.id)).toEqual([open[0]!.id]);
    expect(await exposureNeeds(id)).toHaveLength(2);
  });

  it('reaches an opening blocked on the card question that no goal reading considers', async () => {
    const considered = await opening('Considered opening');
    const elsewhere = await opening('Group purchasing organisations');
    const card = await cardQuestion(elsewhere);
    await researchGoalPaths({ reading: reading([considered]), projectId, now: new Date(t0) });
    const open = await openExposure(elsewhere);
    expect(open).toHaveLength(1);
    expect(open[0]!.id).not.toBe(card);
    expect(open[0]!.nextStep).toMatch(/payment terms/);
    expect(open[0]!.blocksState).toBe('EXECUTING');
    const recorded = (await cashEventsOfKind(elsewhere, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ needId: open[0]!.id, field: 'exposure', method: 'DIRECT', replacedNeedId: card });
    // A dry run changes nothing.
    const other = await opening('Dry run opening');
    const otherCard = await cardQuestion(other);
    await researchGoalPaths({ reading: reading([considered]), projectId, now: new Date(t0), dryRun: true });
    expect((await openExposure(other)).map((n) => n.id)).toEqual([otherCard]);
  });

  it('leaves a card question that research already holds alone', async () => {
    const id = await opening('Held by research');
    const card = await cardQuestion(id);
    const idea = await createCandidate({ projectId, title: 'exposure', statement: 'exposure' });
    await setNeedCandidate(card, idea.id);
    await researchGoalPaths({ reading: reading([]), projectId, now: new Date(t0) });
    expect((await openExposure(id)).map((n) => n.id)).toEqual([card]);
  });

  it('asks again, by another method, a question whose mission finished a day ago without settling it', async () => {
    const id = await opening('Finished without a figure');
    const card = await cardQuestion(id);
    const idea = await createCandidate({ projectId, title: 'exposure', statement: 'exposure' });
    await setNeedCandidate(card, idea.id);
    const layerId = (await getDb().get<{ id: string }>('SELECT id FROM layers WHERE project_id = ? LIMIT 1', [projectId]))!.id;
    const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'exposure' });
    const orchestration = await createOrchestration({ projectId, layerId, runId: run.id, title: 'exposure', assignment: 'exposure', provider: 'WORKER', autoApprove: false });
    const at = new Date(t0).toISOString();
    await getDb().run(
      `INSERT INTO russell_missions (id, project_id, candidate_id, objective, why_now, state, orchestration_id, idempotency_key, created_at, updated_at)
       VALUES ('rms_exposure_done', ?, ?, 'exposure', 'the card needs it', 'DONE', ?, 'key_rms_exposure_done', ?, ?)`,
      [projectId, idea.id, orchestration.id, at, at],
    );
    // Within the day the application pass owns it: nothing is asked.
    await researchGoalPaths({ reading: reading([id]), projectId, now: new Date(t0 + DAY / 2) });
    expect((await openExposure(id)).map((n) => n.id)).toEqual([card]);
    // A day on it is still open: its findings did not settle it, and it is asked again by a different method.
    await researchGoalPaths({ reading: reading([id]), projectId, now: new Date(t0 + 2 * DAY) });
    const open = await openExposure(id);
    expect(open).toHaveLength(1);
    expect(open[0]!.id).not.toBe(card);
    expect(open[0]!.nextStep).toMatch(/payment terms/);
    expect(open[0]!.nextStep).toMatch(/Do not repeat that approach/);
    const recorded = (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>);
    expect(recorded[recorded.length - 1]).toMatchObject({ needId: open[0]!.id, field: 'exposure', method: 'OTHER_SOURCES', tried: ['DIRECT'] });
  }, 30_000);

  /*
   * Review finding F1-raise-withdraw-loop: path research asked the exposure of an opening the reconcile's rule
   * (exposureQuestionUnanswerable) says has none to find, and reconcileDiscoverableGaps withdrew it — every pass, without
   * end, one more WITHDRAWN need and one more RESEARCH_ATTEMPT_EVENT each time. Both passes now read the one rule.
   */
  const attemptsOn = async (id: string) => (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).filter((e) => (e.detail as { field?: unknown }).field === 'exposure');

  it('does not raise again, pass after pass, an exposure question the reconcile withdraws (F1-raise-withdraw-loop)', async () => {
    const id = await opening('The United States has over 600 active group purchasing organizations.');
    await cardQuestion(id);
    for (let pass = 0; pass < 4; pass++) {
      await researchGoalPaths({ reading: reading([id]), projectId, now: new Date(t0 + pass * 2 * DAY) });
      await rewordQueuedQuestions({ projectId });
      await reconcileDiscoverableGaps(projectId);
    }
    // Only the card question ever existed and the reconcile withdrew it: nothing was raised in its place, nothing recorded.
    const all = await exposureNeeds(id);
    expect(all).toHaveLength(1);
    expect(all[0]!.state).toBe('WITHDRAWN');
    expect(await attemptsOn(id)).toHaveLength(0);
  }, 30_000);

  it('keeps one question, not a growing pile, on a paid-for-work opening path research answers with a sourced zero', async () => {
    const id = await opening('GitHub, Inc. is the payer: it runs the bug bounty program and says it pays researchers');
    await cardQuestion(id);
    for (let pass = 0; pass < 4; pass++) {
      await researchGoalPaths({ reading: reading([id]), projectId, now: new Date(t0 + pass * 2 * DAY) });
      await reconcileDiscoverableGaps(projectId);
    }
    expect(await openExposure(id)).toHaveLength(1);
    expect(await exposureNeeds(id)).toHaveLength(2);
    expect(await attemptsOn(id)).toHaveLength(1);
  }, 30_000);
});

describe('path research and the reconcile read one exposure rule (F1-raise-withdraw-loop)', () => {
  it('declines, under either key of the quantity, exactly what the reconcile withdraws', () => {
    for (const title of [
      'Shared services is the consolidation of business functions used across multiple departments into a single internal unit that serves the whole organization',
      'The United States has over 600 active group purchasing organizations.',
    ]) {
      const opportunity = { title, peakFundingCents: null };
      expect(exposureQuestionUnanswerable(opportunity), title).not.toBeNull();
      expect(noExposureToAsk(opportunity, 'exposure'), title).toBe(exposureQuestionUnanswerable(opportunity));
      expect(noExposureToAsk(opportunity, 'requiredCapital'), title).not.toBeNull();
      expect(noExposureToAsk(opportunity, 'directCosts'), title).toBeNull();
    }
    const bounty = { title: 'GitHub, Inc. is the payer: it runs the bug bounty program and says it pays researchers', peakFundingCents: null };
    expect(noExposureToAsk(bounty, 'exposure')).toBeNull();
    expect(noExposureToAsk({ title: 'The United States has over 600 active group purchasing organizations.', peakFundingCents: 0 }, 'exposure')).toBeNull();
  });
});

/*
 * The failure class through the real entry points (reviewer finding F2): an opening carries the card path's open
 * FIELD:exposure question (operate.ts, card.ts's task "State the maximum cash out before the money is usable."), its
 * research ended without an answer, and a goal plan rests on the opening with its economics missing. Before the change
 * the path research pass asked `requiredCapital` beside it — an answer that lands on no column — so the exposure stayed
 * blank and the need stayed open for ever. After it, the pass re-asks the exposure itself (a changed method, under the
 * same key and blocker), and a sourced figure answering it lands on `peak_funding_cents` and resolves the question.
 */
describe('an open exposure need is re-asked by path research and its answer lands (field-exposure, end to end)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const t0 = Date.parse('2026-11-20T00:00:00.000Z');
  let projectId = '';
  let userId = '';
  let cashModeId = '';
  let layer: Layer;

  beforeEach(async () => {
    const fixture = await freshProject();
    projectId = fixture.project.id;
    layer = await fixture.layerByName('Discovery Logic');
    userId = (await createUser({ email: `exp-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function opening(title: string): Promise<string> {
    return (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' })).id;
  }

  function reading(id: string): PathResearchReading {
    const one: ConsideredOpening = { opportunityId: id, title: `Opening ${id}`, modelled: true, missing: ['ECONOMICS'], supportedReach: 10_000, potentialReach: 10_000, competitiveAward: false, volumeEstablished: true, paysOnce: false, stage: 'A_THEORETICAL' };
    return { considered: [one], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
  }

  /** The card path's exposure question, exactly as operate.ts raises it, whose research was turned away at `at`. */
  async function staleCardExposureNeed(id: string, at: number): Promise<string> {
    const task = 'State the maximum cash out before the money is usable.';
    const raised = await raiseNeed({ projectId, opportunityId: id, actorRef: 'BRAIN', blockedAction: `Exposure for "${id}"`, whyItMatters: 'w', recommendedPath: task, setupEffort: 'One bounded look.', nextStep: task, completionCondition: 'The exposure is recorded on this card.', blocksState: 'EXECUTING', requestKey: questionKey(id, 'exposure'), blockerKey: parseBlockerKey('FIELD:exposure') });
    if (!raised.ok) throw new Error(raised.reason);
    const idea = await createCandidate({ projectId, title: 't', statement: 's' });
    await setNeedCandidate(raised.value.id, idea.id);
    await getDb().run(`UPDATE russell_candidates SET state = 'PARKED', updated_at = ? WHERE id = ?`, [new Date(at).toISOString(), idea.id]);
    return raised.value.id;
  }

  /** A finished mission for the need's idea, whose fragment the gate accepted with this claim. */
  async function researched(needId: string, claim: string): Promise<void> {
    let need = (await getDb().get<{ candidate_id: string | null; next_step: string }>('SELECT candidate_id, next_step FROM cash_needs WHERE id = ?', [needId]))!;
    if (!need.candidate_id) {
      const idea = await createCandidate({ projectId, title: `q ${needId}`, statement: 's' });
      await setNeedCandidate(needId, idea.id);
      need = { ...need, candidate_id: idea.id };
    }
    const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: need.next_step });
    const orchestration = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: need.next_step, assignment: need.next_step, provider: 'WORKER', autoApprove: false });
    await createFragments([
      {
        orchestrationId: orchestration.id, projectId, layerId: layer.id, geography: 'the market', requiredEvidence: [{ id: 'lane', description: 'a published source', necessity: 'REQUIRED' }],
        acceptableSourceTypes: ['published pages'], excludedSourceTypes: [], completionCriteria: ['a passage'], minIndependentSources: 1, maxRepairs: 2, fragmentIndex: 0, fragmentKey: 'q', question: need.next_step, dependsOn: [], attempt: 1,
      },
    ] as unknown as Parameters<typeof createFragments>[0]);
    const [fragment] = await currentFragments(orchestration.id);
    await updateFragment(fragment!.id, { status: 'ACCEPTED', completedAt: new Date().toISOString(), blockedReason: null });
    const inserted = await insertClaims([
      {
        orchestrationId: orchestration.id, fragmentId: fragment!.id, passId: null, passKey: 'BROAD_SCAN' as const, claim, sourceUrl: 'https://example.test/terms', sourceTitle: 'Payment terms', sourcePublisher: 'Org',
        sourceDate: '2026-11-01', evidenceExcerpt: claim, evidenceLocator: 'body', evidenceLane: 'lane', retrievedAt: null, confidence: 0.9, validationState: 'SOURCED' as const, validationDetail: null, sourced: true, claimType: 'SOURCED_FACT' as const, contentHash: `${needId}|${claim}`,
      },
    ] as never);
    for (const c of inserted) await decideClaim(c.id, { accepted: true });
    const { mission } = await launchMission({ projectId, layerId: layer.id, visibility: 'SHARED', objective: need.next_step, whyNow: 'w', idempotencyKey: `m:${orchestration.id}`, candidateId: need.candidate_id! });
    await linkMission({ missionId: mission.id, orchestrationId: orchestration.id });
    await transitionMission({ missionId: mission.id, from: 'PLANNED', to: 'RUNNING' });
    await transitionMission({ missionId: mission.id, from: 'RUNNING', to: 'DONE' });
  }

  const PEAK = 'The subcontractor is paid $4,500 at mobilisation and the client pays its first milestone 30 days after acceptance, so $4,500 goes out before any money comes back.';

  it('reproduces the failure: a capital answer asked as requiredCapital never reaches the exposure', async () => {
    const id = await opening('Commercial mechanical service contracts');
    // The question the base asked for the economics link's peak cash out: an answer with no column to land on.
    const capital = await raiseNeed({ projectId, opportunityId: id, actorRef: 'BRAIN', blockedAction: 'b', whyItMatters: 'w', recommendedPath: 'r', setupEffort: 's', nextStep: 'State the most money that goes out before any comes back for one sale, and when it goes out.', completionCondition: 'c', requestKey: questionKey(id, 'requiredCapital') });
    if (!capital.ok) throw new Error(capital.reason);
    await researched(capital.value.id, PEAK);
    await applyResearchAnswers(projectId);
    expect((await getOpportunity(id))!.peakFundingCents).toBeNull();
  });

  it('re-asks the stale exposure question itself, not requiredCapital, and its sourced figure lands on peak_funding_cents', async () => {
    const id = await opening('Commercial mechanical repositioning work');
    const stale = await staleCardExposureNeed(id, t0);

    await researchGoalPaths({ reading: reading(id), projectId, now: new Date(t0 + 2 * DAY), dryRun: false });

    const needs = (await listNeeds({ projectId })).filter((n) => n.opportunityId === id);
    // Nothing is asked under the field that has no column.
    expect(needs.filter((n) => n.requestKey === questionKey(id, 'requiredCapital'))).toEqual([]);
    // The card path's stale question was withdrawn and the exposure asked again, by this pass, under the same key and blocker.
    expect(needs.find((n) => n.id === stale)!.state).toBe('WITHDRAWN');
    const asked = needs.filter((n) => n.state === 'OPEN' && n.requestKey === questionKey(id, 'exposure'));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.blockerKey).toBe('FIELD:exposure');
    expect(asked[0]!.nextStep).toMatch(/maximum cash out before the money is usable/);
    expect(asked[0]!.nextStep).toMatch(/payment terms/);

    // Research answers it with a sourced figure: the answer reaches the exposure column and settles the question.
    await researched(asked[0]!.id, PEAK);
    const out = await applyResearchAnswers(projectId);
    expect(out.applied.filter((a) => a.opportunityId === id).map((a) => a.field)).toContain('exposure');
    expect((await getOpportunity(id))!.peakFundingCents).toBe(450_000);
    const after = (await listNeeds({ projectId })).find((n) => n.id === asked[0]!.id)!;
    expect(after.state).toBe('RESOLVED');
  }, 60_000);
});

/**
 * Finding F5 (field-exposure, attempt 3): the peak cash out has two keys. Path research asks it as `exposure`, while
 * revisionForecast, the research funnel, pathways and the engine card still raise it — and research still answers it —
 * as `requiredCapital`, which goalScenario reads as research's capital over a route's own unevidenced
 * `peak_funding_cents`. Read through one key, the pass re-asked a quantity research had answered under the other, and
 * raised a second open question beside one already asked under the other.
 */
describe('the exposure and its capital alias are one quantity to path research (F5)', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';
  const at = new Date('2026-12-01T00:00:00.000Z');

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `exp-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function opening(title: string, peakFundingCents: number | null = null): Promise<string> {
    const id = (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' })).id;
    // A route's own capital hypothesis: a figure on the column with no evidence behind it.
    if (peakFundingCents !== null) await getDb().run('UPDATE cash_opportunities SET peak_funding_cents = ? WHERE id = ?', [peakFundingCents, id]);
    return id;
  }

  function reading(id: string): PathResearchReading {
    const one: ConsideredOpening = { opportunityId: id, title: `Opening ${id}`, modelled: true, missing: ['ECONOMICS'], supportedReach: 10_000, potentialReach: 10_000, competitiveAward: false, volumeEstablished: true, paysOnce: false, stage: 'A_THEORETICAL' };
    return { considered: [one], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
  }

  const capitalNeeds = async (id: string) =>
    (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && n.state === 'OPEN' && (n.blockerKey === 'FIELD:exposure' || n.blockerKey === 'FIELD:requiredCapital' || n.requestKey === questionKey(id, 'exposure')));

  it('names both keys of the one quantity, the asked one first', () => {
    expect(quantityFields('exposure')).toEqual(['exposure', 'requiredCapital']);
    expect(quantityFields('requiredCapital')).toEqual(['exposure', 'requiredCapital']);
    expect(quantityFields('payer')).toEqual(['payer']);
  });

  it('still asks the exposure of an opening whose only capital figure is its route’s own hypothesis', async () => {
    const id = await opening('Mechanical service contracts', 2_500_000);
    await researchGoalPaths({ reading: reading(id), projectId, now: at, dryRun: false });
    expect((await capitalNeeds(id)).map((n) => n.requestKey)).toContain(questionKey(id, 'exposure'));
  });

  it('does not re-ask a peak cash out research already answered as requiredCapital', async () => {
    const id = await opening('Group purchasing rebates', 2_500_000);
    await recordCardFact({ projectId, opportunityId: id, field: 'requiredCapital', kind: 'EVIDENCE', value: '$0 goes out before the customer pays.', claimId: 'clm_capital', decidedBy: 'BRAIN' });
    const notes: string[] = [];
    await researchGoalPaths({ reading: reading(id), projectId, now: at, dryRun: false, trace: notes });
    expect(await capitalNeeds(id)).toHaveLength(0);
    expect(notes.some((n) => /exposure: already established/.test(n))).toBe(true);
    // The researched figure stays where goalScenario reads it over the route's hypothesis: nothing displaced it.
    expect((await getDb().get<{ kind: string }>(`SELECT kind FROM cash_card_facts WHERE opportunity_id = ? AND field = 'requiredCapital'`, [id]))?.kind).toBe('EVIDENCE');
  });

  it('still asks when the only capital fact is Brain’s own proposal', async () => {
    const id = await opening('Shared services bookkeeping');
    await recordCardFact({ projectId, opportunityId: id, field: 'requiredCapital', kind: 'RECOMMENDATION', value: 'About $200 out before payment.', decidedBy: 'BRAIN' });
    await researchGoalPaths({ reading: reading(id), projectId, now: at, dryRun: false });
    expect((await capitalNeeds(id)).map((n) => n.requestKey)).toContain(questionKey(id, 'exposure'));
  });

  it('leaves a queued card exposure question alone when research already answered the quantity as requiredCapital', async () => {
    const id = await opening('Mechanical retrofit tenders', 2_500_000);
    const card = await raiseNeed({ projectId, opportunityId: id, actorRef: 'BRAIN', blockedAction: 'exposure', whyItMatters: 'w', recommendedPath: 'State the maximum cash out before the money is usable.', setupEffort: 's', nextStep: 'State the maximum cash out before the money is usable.', completionCondition: 'c', requestKey: questionKey(id, 'exposure'), blockerKey: parseBlockerKey('FIELD:exposure') });
    if (!card.ok) throw new Error(card.reason);
    await recordCardFact({ projectId, opportunityId: id, field: 'requiredCapital', kind: 'EVIDENCE', value: '$0 goes out before the customer pays.', claimId: 'clm_capital_2', decidedBy: 'BRAIN' });
    expect(await rewordQueuedQuestions({ projectId })).toEqual([]);
  });

  it('counts a question another path raised as requiredCapital as an attempt on the exposure, and does not raise a second', async () => {
    const id = await opening('Bug bounty triage');
    const other = await raiseNeed({ projectId, opportunityId: id, actorRef: 'BRAIN', blockedAction: 'capital', whyItMatters: 'w', recommendedPath: 'How much goes out first?', setupEffort: 's', nextStep: 'How much goes out first?', completionCondition: 'c', requestKey: questionKey(id, 'requiredCapital'), blockerKey: parseBlockerKey('FIELD:requiredCapital') });
    if (!other.ok) throw new Error(other.reason);
    const history = await attemptHistory(id, 'exposure', questionKey(id, 'exposure'));
    expect(history.attempts.map((a) => a.needId)).toContain(other.value.id);
    // …and from the alias's side, the same.
    expect((await attemptHistory(id, 'requiredCapital', questionKey(id, 'requiredCapital'))).attempts.map((a) => a.needId)).toContain(other.value.id);
    await researchGoalPaths({ reading: reading(id), projectId, now: at, dryRun: false });
    expect((await capitalNeeds(id)).map((n) => n.id)).toEqual([other.value.id]);
  });
});

/*
 * Finding F4: the recorded blocked openings are mostly ones where nothing goes out before payment — an employer's role
 * (Bardel Entertainment), a bug bounty (GitHub via HackerOne), a puzzle submission. The ask told research that "an
 * absence of costs is not zero" and that the peak "cannot be read without" published payment terms, steering it away
 * from the one answer that settles those cards: 0, with the page showing no upfront cost.
 */
describe('the exposure ask admits a sourced zero, and is the question the need carries (F4)', () => {
  const ask = askFor('exposure')!;

  it('opens with the card question every FIELD:exposure need carries', () => {
    const card = evidenceCard({ currency: 'USD', peakFundingCents: null } as unknown as CashOpportunity);
    const task = card.fields.find((f) => f.key === 'exposure')!.task;
    expect(task).toBe('State the maximum cash out before the money is usable.');
    expect(ask.startsWith(task)).toBe(true);
    expect(askFor('requiredCapital')).toBe(ask);
  });

  it('names a sourced zero as the answer where nothing is paid up front, and does not discourage it', () => {
    expect(ask).toMatch(/the answer is 0 in the opening’s currency/);
    expect(ask).toMatch(/quote the page that shows no fee or purchase is required/);
    expect(ask).not.toMatch(/absence of costs is not zero/i);
    expect(ask).not.toMatch(/cannot be read without/i);
    // Payment terms are asked for only where money goes out first.
    expect(ask).toMatch(/If money does go out first[^.]*published payment terms/);
  });

  it('a zero answered in the form the ask names lands on the exposure column', () => {
    for (const answer of ['USD 0 — Bardel publishes no fee to apply.', 'The peak is $0: HackerOne submissions are free.']) {
      expect(figureFor('exposure', answer, 'USD')).toBe(0);
    }
    expect(figureFor('exposure', 'CAD 0 — no entry fee for puzzle submissions.', 'CAD')).toBe(0);
  });
});

/*
 * Repair F2: one owner decides the exposure of an opening whose payer pays for work done. Path research asks it and
 * accepts a sourced zero (F4); operate.ts's withdrawal rule (F1) used to call the same openings "no figure to find" and
 * withdraw the question, leaving them blocked on the need path research resolves. The recorded failure classes,
 * verbatim from production: a paid-for-work opening keeps its question (path research answers it with a zero); a
 * definition or a bare market statistic — no transaction at all — is still withdrawn.
 */
describe('a paid-for-work opening has one answer to its exposure question, and path research owns it (F2)', () => {
  const opening = (title: string) => ({ title, peakFundingCents: null });
  const paidForWork = [
    'Bardel Entertainment itself (Vancouver) is the named payer/employer for the Traditional 2D Animator (Hand drawn) role in its 2D Animation department.',
    'GitHub, Inc. is the payer: it runs the bug bounty program and says it pays researchers; submissions go through HackerOne (hackerone.com/github).',
    "Not closed (Ohio, this opening): no closing date, expiry or listing-status end is published for puzzle submissions.",
  ];

  it('does not withdraw the exposure question path research answers with a sourced zero', () => {
    const ask = askFor('exposure')!;
    expect(ask).toMatch(/an employer hiring, a bounty or submission paid on acceptance/);
    for (const title of paidForWork) expect(exposureQuestionUnanswerable(opening(title))).toBeNull();
  });

  it('still withdraws the question for a definition or a bare market statistic, which name no transaction', () => {
    for (const title of [
      'Shared services is the consolidation of business functions used across multiple departments into a single internal unit that serves the whole organization.',
      'The United States has over 600 active group purchasing organizations.',
    ]) {
      expect(exposureQuestionUnanswerable(opening(title))).toMatch(/definition or a market statistic/);
    }
  });
});

/*
 * Review finding repair-F3-untested-rule: `exposureQuestionUnanswerable` decides which openings lose their exposure
 * question, and the reconcile (withdraw) and the launch (`needQuestionUnanswerable`, through `startNeedWork`) act on it.
 * These pin every branch of the rule — the MONEY_GOES_OUT carve-out, both DEFINITION forms, the BARE_STATISTIC form and
 * its payer/buyer-spend exceptions — against the recorded failure texts verbatim, and both effects it drives.
 */
describe('the exposure rule, branch by branch, against the recorded failure texts (repair-F3-untested-rule)', () => {
  const rule = (title: string, peakFundingCents: number | null = null) => exposureQuestionUnanswerable({ title, peakFundingCents });
  const WITHDRAWN = /definition or a market statistic/;
  const SHARED_SERVICES =
    'Shared services is the consolidation of business functions used across multiple departments into a single internal unit that serves the whole org';
  const GPO = 'The United States has over 600 active group purchasing organizations.';

  it('reads each recorded failure text the way the objective requires', () => {
    // Recorded verbatim in the objective (their "…" truncation kept): two name no transaction, the rest pay for work.
    expect(rule(SHARED_SERVICES)).toMatch(WITHDRAWN);
    expect(rule(GPO)).toMatch(WITHDRAWN);
    for (const title of [
      'Vertical Mechanical Group is a top-rated commercial mechanical construction, repositioning, and service firm in Washington DC, Maryland, and Virg…',
      'Bardel Entertainment itself (Vancouver) is the named payer/employer for the Traditional 2D Animator (Hand drawn) role in its 2D Animation departm…',
      'GitHub, Inc. is the payer: it runs the bug bounty program and says it pays researchers; submissions go through HackerOne (hackerone.com/github). …',
      "Not closed (Ohio, this opening): no closing date, expiry or listing-status end is published for puzzle submissions. The Writers page says 'it's N…",
    ]) {
      expect(rule(title), title).toBeNull();
    }
  });

  it('keeps the question when the fact also names money going out first (MONEY_GOES_OUT)', () => {
    expect(rule(`${SHARED_SERVICES}; the provider carries payroll and equipment before the first invoice.`)).toBeNull();
    expect(rule('The United States has over 600 active group purchasing organizations, most requiring a deposit.')).toBeNull();
    expect(rule('There are over 3,000 independent pharmacies in Ohio that buy inventory monthly.')).toBeNull();
  });

  it('withdraws both definition forms and a "there are N" statistic', () => {
    expect(rule('Factoring is defined as the sale of receivables to a third party at a discount.')).toMatch(WITHDRAWN);
    expect(rule('Net-30 refers to a payment term under which the invoice is due thirty days after it is issued.')).toMatch(WITHDRAWN);
    expect(rule('Revenue cycle management is the process of tracking claims from registration to payment.')).toMatch(WITHDRAWN);
    expect(rule('There are over 3,000 independent pharmacies in Ohio.')).toMatch(WITHDRAWN);
  });

  it('keeps a statistic that names a payer or a buyer who spends (NAMES_A_PAYER, BUYER_SPEND)', () => {
    expect(rule('The United States has over 600 hospitals.')).toMatch(WITHDRAWN);
    expect(rule('The United States has over 600 hospitals seeking medical coders.')).toBeNull();
    expect(rule('The United States has over 600 hospitals that outsource medical coding.')).toBeNull();
  });

  it('never withdraws a question the card already answered, a zero included', () => {
    expect(rule(SHARED_SERVICES, 0)).toBeNull();
    expect(rule(GPO, 125_000)).toBeNull();
  });

  describe('the effects it drives', () => {
    const CARD_TASK = 'State the maximum cash out before the money is usable.';
    let projectId = '';
    let userId = '';
    let cashModeId = '';

    beforeEach(async () => {
      projectId = (await freshProject()).project.id;
      userId = (await createUser({ email: `rule-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
      expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
      cashModeId = (await getCashMode(projectId))!.id;
    });

    async function openingWithCardQuestion(title: string): Promise<{ id: string; needId: string }> {
      const id = (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' })).id;
      const need = await raiseNeed({ projectId, opportunityId: id, actorRef: 'BRAIN', blockedAction: `Exposure for "${title}"`, whyItMatters: 'This card cannot be tested without it.', recommendedPath: CARD_TASK, setupEffort: 'One bounded look.', nextStep: CARD_TASK, completionCondition: 'The exposure is recorded on this card.', blocksState: 'EXECUTING', requestKey: questionKey(id, 'exposure'), blockerKey: parseBlockerKey('FIELD:exposure') });
      if (!need.ok) throw new Error(need.reason);
      return { id, needId: need.value.id };
    }
    const stateOf = async (needId: string) => (await listNeeds({ projectId })).find((n) => n.id === needId)!;

    it('withdraws an open exposure question on a definition, resolving nothing, and leaves the carve-outs open', async () => {
      const definition = await openingWithCardQuestion(SHARED_SERVICES);
      const outflow = await openingWithCardQuestion(`${SHARED_SERVICES}; the provider carries payroll before the first invoice.`);
      const bounty = await openingWithCardQuestion('GitHub, Inc. is the payer: it runs the bug bounty program and says it pays researchers');

      await reconcileDiscoverableGaps(projectId);

      const withdrawn = await stateOf(definition.needId);
      expect(withdrawn.state).toBe('WITHDRAWN');
      expect(withdrawn.resolution).toMatch(/Not researched: it is a definition or a market statistic/);
      expect(withdrawn.resolution).toContain('Nothing was established');
      expect((await getOpportunity(definition.id))!.peakFundingCents).toBeNull();
      expect((await stateOf(outflow.needId)).state).toBe('OPEN');
      expect((await stateOf(bounty.needId)).state).toBe('OPEN');
      expect(await listNeeds({ projectId, states: ['RESOLVED'] })).toEqual([]);
    }, 30_000);

    it('refuses to launch an exposure question the rule rules out, and only that one (needQuestionUnanswerable)', async () => {
      const statistic = await openingWithCardQuestion(GPO);
      const refused = await startNeedWork((await stateOf(statistic.needId)), 'RESEARCH');
      expect(refused).toMatchObject({ kind: 'REFUSED', reason: expect.stringMatching(/its question has no answer to find: it is a definition or a market statistic/) });

      const outflow = await openingWithCardQuestion('The United States has over 600 active group purchasing organizations, most requiring a deposit.');
      const work = await startNeedWork((await stateOf(outflow.needId)), 'RESEARCH');
      expect(work.kind === 'REFUSED' ? work.reason : '').not.toMatch(/no answer to find/);
    }, 30_000);
  });
});
