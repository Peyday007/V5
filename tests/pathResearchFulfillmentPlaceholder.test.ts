/**
 * ORIGINATED:UNMET_NEED:field-fulfillment — 68 openings stayed blocked on "Who does the work for …" for ever.
 *
 * The recorded failure, reproduced in production's own shape: the card pass (cash/operate.ts) raises "Who does the
 * work for …" under `questionKey(opening, 'fulfillment')` — `question:<id>:fulfillment`, blocker key FIELD:fulfillment —
 * the same key path research asks under. Such a need with no research candidate was read by `researchGoalPaths` as
 * "being researched" (`researchAlive(null)`) on every pass, though nothing had ever turned it into research.
 *
 * Now that need is started as research through the one per-need launcher (`startNeedWork`, every launch gate intact)
 * — not re-raised beside itself and not left standing in for research — and a need whose research is alive still
 * suppresses a second question. (Reviewer finding repair-F2: the earlier fixture raised the need under a
 * `goal-plan-…` key no production raiser uses with a FIELD blocker key.)
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getNeed, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { questionKey } from '../server/services/cash/conditions.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { RESEARCH_ATTEMPT_EVENT, REASK_AFTER_MS, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import { launchMission } from '../server/repos/russellMissions.ts';
import { cashEventsOfKind } from '../server/repos/cashMode.ts';
import { getDb } from '../server/db/database.ts';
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

/** The "Who does the work" need exactly as the card pass (operate.ts) raises it: question:<id>:fulfillment, FIELD:fulfillment, no candidate. */
async function cardPassNeed(id: string): Promise<string> {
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

const fulfillmentNeeds = async (id: string) =>
  (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && n.state === 'OPEN' && (n.requestKey === `question:${id}:fulfillment` || n.blockerKey === 'FIELD:fulfillment'));

describe('the card pass\'s FIELD:fulfillment need that never became research (ORIGINATED:UNMET_NEED:field-fulfillment)', () => {
  it('does not stand in for research: it is started as research once, and no second question is raised', async () => {
    const id = await opening('Commercial mechanical service');
    const need = await cardPassNeed(id);
    expect((await getNeed(need))!.requestKey).toBe(`question:${id}:fulfillment`);
    expect((await getNeed(need))!.candidateId).toBeNull();

    const trace: string[] = [];
    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false, trace })).toEqual([]);
    expect(trace.some((t) => t.includes('never became research; started here'))).toBe(true);
    expect(trace.some((t) => t.includes('being researched'))).toBe(false);
    const started = await getNeed(need);
    expect(started!.state).toBe('OPEN');
    expect(started!.candidateId).not.toBeNull();
    expect((await fulfillmentNeeds(id)).map((n) => n.id)).toEqual([need]);

    // A second pass does not ask again: the started need is now the live attempt.
    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false })).toEqual([]);
    expect((await fulfillmentNeeds(id)).map((n) => n.id)).toEqual([need]);
    expect((await getNeed(need))!.candidateId).toBe(started!.candidateId);
  });

  it('still waits on the need whose research is alive: no duplicate research', async () => {
    const id = await opening('Animation studio contract');
    const need = await cardPassNeed(id);
    const idea = await createCandidate({ projectId, title: 'who does the work', statement: 'Name the provider.' });
    expect(await setNeedCandidate(need, idea.id)).toBe(true);

    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false })).toEqual([]);
    expect((await fulfillmentNeeds(id)).map((n) => n.id)).toEqual([need]);
    expect((await getNeed(need))!.candidateId).toBe(idea.id);
  });
});

/**
 * Reviewer finding repair-F3: `startDependentWork` already launches every candidate-less question need unless a gate
 * holds it, so "never became research" was not why the 68 stayed open. What nothing re-asked was research that FINISHED
 * and settled nothing: the application pass reports it unanswered (no claim it can write), the need stays OPEN with its
 * idea, `startDependentWork` skips a need that has an idea, and this pass read a DONE mission as "with the application
 * pass" for ever.
 */
describe('a fulfillment question whose research finished without settling it (repair-F3)', () => {
  /** The need's research ran to DONE at `at`; its findings never reached the card (the field is still empty). */
  async function finishedWithoutAnswer(needId: string, at: Date): Promise<void> {
    const idea = await createCandidate({ projectId, title: 'who does the work', statement: 'For this specific opening — name the provider.' });
    expect(await setNeedCandidate(needId, idea.id)).toBe(true);
    const { mission } = await launchMission({ projectId, visibility: 'SHARED', objective: 'who does the work', whyNow: 'card field', idempotencyKey: `m:${idea.id}`, candidateId: idea.id });
    await getDb().run(`UPDATE russell_missions SET state = 'DONE', completed_at = ?, updated_at = ? WHERE id = ?`, [at.toISOString(), at.toISOString(), mission.id]);
  }

  it('reproduces the stall inside the application window, then asks it another way once that window has passed', async () => {
    const id = await opening('Commercial mechanical construction and service');
    const need = await cardPassNeed(id);
    await finishedWithoutAnswer(need, now);

    // Inside the window the application pass may still write the answer: nothing is re-asked.
    const early: string[] = [];
    expect(await researchGoalPaths({ reading: reading(id), projectId, now: new Date(now.getTime() + REASK_AFTER_MS / 2), dryRun: false, trace: early })).toEqual([]);
    expect(early.some((t) => t.includes('with the application pass until then'))).toBe(true);
    expect((await fulfillmentNeeds(id)).map((n) => n.id)).toEqual([need]);

    // A full window later the question is still open: the findings settled nothing. It is no longer read as in progress.
    const later = new Date(now.getTime() + 2 * REASK_AFTER_MS);
    const raised = await researchGoalPaths({ reading: reading(id), projectId, now: later, dryRun: false });
    expect(raised).toHaveLength(1);
    expect((await getNeed(need))!.state).toBe('WITHDRAWN');
    const open = await fulfillmentNeeds(id);
    expect(open.map((n) => n.id)).toEqual(raised);
    expect(open[0]!.requestKey).toBe(`question:${id}:fulfillment`);
    // Never the identical search twice: the direct approach finished without an answer, so other sources are read.
    expect(open[0]!.nextStep).toMatch(/Do not repeat that approach/);
    expect(open[0]!.nextStep).toMatch(/findings did not settle the question/);
    const events = (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>);
    expect(events[events.length - 1]).toMatchObject({ needId: raised[0], field: 'fulfillment', link: 'FULFILMENT', method: 'OTHER_SOURCES', tried: ['DIRECT'] });
  });
});
