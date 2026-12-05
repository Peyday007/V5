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
import { createOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { createRun } from '../server/repos/runs.ts';
import { createOrchestration } from '../server/repos/research.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { questionKey } from '../server/services/cash/conditions.ts';
import {
  RESEARCH_ATTEMPT_EVENT,
  askedField,
  linkOfField,
  planFieldsFor,
  researchFields,
  researchGoalPaths,
  type PathResearchReading,
} from '../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';
import { COLUMN } from '../server/services/cash/answers.ts';
import { fieldOwner } from '../server/services/cash/card.ts';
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
});
