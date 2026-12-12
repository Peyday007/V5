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
import { researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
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
