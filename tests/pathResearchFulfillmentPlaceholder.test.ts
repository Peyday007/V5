/**
 * ORIGINATED:UNMET_NEED:field-fulfillment — 68 openings stayed blocked on "Who does the work for …" for ever.
 *
 * The cause, reproduced here in the shape production holds: the card pass (`cash/operate.ts`) raises one need per
 * opening and empty load-bearing field — blockedAction `Who does the work for "<title>"`, request key
 * `questionKey(<id>, 'fulfillment')` = `question:<id>:fulfillment`, blocker FIELD:fulfillment, no research candidate.
 * That is this pass's own key, so `researchGoalPaths` read it as its own question "waiting to be asked"
 * (`researchAlive(null)`) and noted "being researched" on every pass, though no research path had ever asked it.
 *
 * Now a same-key need no research path ever recorded an attempt on is adopted: this pass records its attempt on that
 * very need (no duplicate, nothing withdrawn), within the same caps, and a later pass waits on it. A card question
 * whose research is alive still suppresses a second question.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { questionKey } from '../server/services/cash/conditions.ts';
import { cashEventsOfKind } from '../server/repos/cashMode.ts';
import { RESEARCH_ATTEMPT_EVENT, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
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

/**
 * The card pass's "Who does the work" need exactly as `cash/operate.ts` raises it for an empty load-bearing
 * BRAIN_RESEARCH field: `questionKey(<id>, 'fulfillment')`, FIELD:fulfillment, no research candidate.
 */
async function cardQuestion(id: string, title: string): Promise<string> {
  const raised = await raiseNeed({
    projectId,
    opportunityId: id,
    actorRef: 'BRAIN',
    blockedAction: `Who does the work for "${title}"`,
    whyItMatters:
      'This card cannot be tested without it, and it is a fact about the world rather than a decision of yours — so Brain looks it up rather than asking you.',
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

describe('the card pass\'s FIELD:fulfillment question that no research path ever asked (ORIGINATED:UNMET_NEED:field-fulfillment)', () => {
  it('is adopted and asked: one attempt recorded on that very need, no duplicate, nothing withdrawn', async () => {
    const title = 'Vertical Mechanical Group commercial mechanical service';
    const id = await opening(title);
    const placeholder = await cardQuestion(id, title);
    expect(await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).toHaveLength(0);

    const raised = await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false });
    // Before the change this was [] — the card's own-key need read as "being researched" on every pass.
    expect(raised).toEqual([placeholder]);
    const open = await fulfillmentNeeds(id);
    expect(open.map((n) => n.id)).toEqual([placeholder]);
    expect(open[0]!.blockerKey).toBe('FIELD:fulfillment');
    const attempts = await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT);
    expect(attempts).toHaveLength(1);
    expect((attempts[0]!.detail as { needId?: string }).needId).toBe(placeholder);

    // A second pass does not ask again: the adopted question is now this pass's open attempt.
    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false })).toEqual([]);
    expect((await fulfillmentNeeds(id)).map((n) => n.id)).toEqual([placeholder]);
    expect(await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).toHaveLength(1);
  });

  it('still waits on a card question whose research is alive: no duplicate research', async () => {
    const title = 'Animation studio contract';
    const id = await opening(title);
    const placeholder = await cardQuestion(id, title);
    const idea = await createCandidate({ projectId, title: 'who does the work', statement: 'Name the provider.' });
    expect(await setNeedCandidate(placeholder, idea.id)).toBe(true);

    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false })).toEqual([]);
    expect((await fulfillmentNeeds(id)).map((n) => n.id)).toEqual([placeholder]);
  });
});
