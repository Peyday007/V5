/**
 * ORIGINATED:UNMET_NEED:field-fulfillment — 68 openings stayed blocked on "Who does the work for …" for ever.
 *
 * The cause, reproduced here: `reconcileDiscoverableGaps` raises each "Who does the work" need under
 * `question:<id>:fulfillment` (FIELD:fulfillment) and `startDependentWork` launches it. When that research finished
 * (mission DONE) without a claim the application pass could put on the card, the need stayed OPEN with its candidate,
 * and nothing could ask it again: `startDependentWork` skips a need that already has a candidate, and
 * `researchGoalPaths` read every DONE mission as "with the application pass" and waited on it for ever.
 *
 * Now a question still OPEN a day after its research finished is research that ended without an answer: it is
 * withdrawn and asked the next way (OTHER_SOURCES), within MAX_ASKINGS. Less than a day after, it still waits for the
 * application pass.
 *
 * Also kept: another path's need (its own request key, never launched) does not stand in for research, and one whose
 * research is alive still suppresses a second question.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKind, getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { launchMission } from '../server/repos/russellMissions.ts';
import { getDb } from '../server/db/database.ts';
import { questionKey } from '../server/services/cash/conditions.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { researchGoalPaths, REASK_AFTER_MS, RESEARCH_ATTEMPT_EVENT, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
const now = new Date('2026-11-20T00:00:00.000Z');

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `ful-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function opening(title: string): Promise<string> {
  return (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' })).id;
}

function reading(id: string): PathResearchReading {
  const one: ConsideredOpening = { opportunityId: id, title: `Opening ${id}`, modelled: true, missing: ['FULFILMENT'], supportedReach: 10_000, potentialReach: 10_000, competitiveAward: false, volumeEstablished: true, paysOnce: false, stage: 'A_THEORETICAL' };
  return { considered: [one], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
}

/** Another path's "Who does the work" need: FIELD:fulfillment, its own request key, no research candidate. */
async function foreignPlaceholder(id: string): Promise<string> {
  const raised = await raiseNeed({
    projectId,
    opportunityId: id,
    actorRef: 'BRAIN',
    blockedAction: `Who does the work for "Opening ${id}"`,
    whyItMatters: 'This card cannot be tested without it.',
    recommendedPath: 'Name the operator, contractor or tool that fulfils this.',
    setupEffort: 'One bounded look.',
    nextStep: 'Name the operator, contractor or tool that fulfils this.',
    completionCondition: 'The who does the work is recorded on this card.',
    blocksState: 'EXECUTING',
    requestKey: `goal-plan-wst_x:fulfillment-${id}`,
    blockerKey: parseBlockerKey('FIELD:fulfillment'),
  });
  if (!raised.ok) throw new Error(raised.reason);
  return raised.value.id;
}

const fulfillmentNeeds = async (id: string) =>
  (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && n.state === 'OPEN' && (n.requestKey === `question:${id}:fulfillment` || n.blockerKey === 'FIELD:fulfillment'));

describe('a foreign FIELD:fulfillment need that never became research (ORIGINATED:UNMET_NEED:field-fulfillment)', () => {
  it('does not stand in for research: the fulfillment question is asked exactly once, under its own key', async () => {
    const id = await opening('Commercial mechanical service');
    const placeholder = await foreignPlaceholder(id);

    const raised = await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false });
    expect(raised).toHaveLength(1);
    const open = await fulfillmentNeeds(id);
    const mine = open.filter((n) => n.requestKey === `question:${id}:fulfillment`);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.id).toBe(raised[0]);
    expect(mine[0]!.blockerKey).toBe('FIELD:fulfillment');
    // The foreign need is left as it was: not closed or withdrawn by hand.
    expect(open.map((n) => n.id)).toContain(placeholder);

    // A second pass does not ask again: its own question is now the open attempt.
    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false })).toEqual([]);
    expect((await fulfillmentNeeds(id)).filter((n) => n.requestKey === `question:${id}:fulfillment`)).toHaveLength(1);
  });

  it('still waits on a foreign need whose research is alive: no duplicate research', async () => {
    const id = await opening('Animation studio contract');
    const placeholder = await foreignPlaceholder(id);
    const idea = await createCandidate({ projectId, title: 'who does the work', statement: 'Name the provider.' });
    expect(await setNeedCandidate(placeholder, idea.id)).toBe(true);

    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false })).toEqual([]);
    expect((await fulfillmentNeeds(id)).map((n) => n.id)).toEqual([placeholder]);
  });
});

/** The need the card-gap pass raises: this pass's own key, FIELD:fulfillment. */
async function cardGapNeed(id: string): Promise<string> {
  const raised = await raiseNeed({
    projectId,
    opportunityId: id,
    actorRef: 'BRAIN',
    blockedAction: `Who does the work for "Opening ${id}"`,
    whyItMatters: 'This card cannot be tested without it.',
    recommendedPath: 'Name the operator, contractor or tool that fulfils this.',
    setupEffort: 'One bounded look.',
    nextStep: 'Name the operator, contractor or tool that fulfils this.',
    completionCondition: 'The who does the work is recorded on this card.',
    blocksState: 'EXECUTING',
    requestKey: questionKey(id, 'fulfillment'),
    blockerKey: parseBlockerKey('FIELD:fulfillment'),
  });
  if (!raised.ok) throw new Error(raised.reason);
  return raised.value.id;
}

/** Launched as `startDependentWork` does, and its research finished `ago` ms before `now` with nothing applied. */
async function finishedWithoutAnswer(needId: string, ago: number): Promise<void> {
  const idea = await createCandidate({ projectId, title: 'who does the work', statement: 'Name the provider.' });
  expect(await setNeedCandidate(needId, idea.id)).toBe(true);
  const { mission } = await launchMission({ projectId, visibility: 'SHARED', objective: 'who does the work', whyNow: 'card gap', idempotencyKey: `ful-${needId}`, candidateId: idea.id });
  const at = new Date(now.getTime() - ago).toISOString();
  await getDb().run(`UPDATE russell_missions SET state = 'DONE', completed_at = ?, updated_at = ? WHERE id = ?`, [at, at, mission.id]);
}

describe('a launched FIELD:fulfillment question whose research finished without an answer (the 68)', () => {
  it('is asked again, a different way, once the application pass has had a day', async () => {
    const id = await opening('Bug bounty program');
    const stranded = await cardGapNeed(id);
    await finishedWithoutAnswer(stranded, REASK_AFTER_MS + 60_000);

    const trace: string[] = [];
    const raised = await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false, trace });
    expect(raised).toHaveLength(1);
    const open = await fulfillmentNeeds(id);
    expect(open.map((n) => n.id)).toEqual(raised);
    expect(open.map((n) => n.id)).not.toContain(stranded);
    expect(open[0]!.requestKey).toBe(questionKey(id, 'fulfillment'));
    // Not the identical search: the direct attempt ended on this evidence, so the next method is used.
    const attempt = (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).find((e) => (e.detail as { needId?: string }).needId === raised[0]);
    expect((attempt?.detail as { method?: string }).method).toBe('OTHER_SOURCES');
    expect(open[0]!.nextStep).toMatch(/Do not repeat that approach/);
    // The stranded need is withdrawn with why, not resolved: nothing was established.
    const all = await listNeeds({ projectId });
    const old = all.find((n) => n.id === stranded)!;
    expect(old.state).toBe('WITHDRAWN');
  });

  it('still waits for the application pass within a day of the research finishing', async () => {
    const id = await opening('Magazine puzzle submissions');
    const recent = await cardGapNeed(id);
    await finishedWithoutAnswer(recent, 60_000);

    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false })).toEqual([]);
    expect((await fulfillmentNeeds(id)).map((n) => n.id)).toEqual([recent]);
  });
});
