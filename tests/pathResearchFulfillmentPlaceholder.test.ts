/**
 * ORIGINATED:UNMET_NEED:field-fulfillment — 68 openings stayed blocked on "Who does the work for …" for ever.
 *
 * The cause, reproduced here: `attemptHistory` counts every unresolved need naming the same card field
 * (`blocker_key` FIELD:fulfillment) as an attempt, and `researchAlive(null)` reads a need with no research candidate as
 * "waiting to be asked". So another path's need — raised under its own request key and never turned into research —
 * made `researchGoalPaths` note "being researched (asked by another path)" on every pass and never ask the
 * fulfillment question itself, while nothing else ever asked it either.
 *
 * Now a foreign need that never started research does not stand in for research: the question is asked under this
 * pass's own key (`question:<id>:fulfillment`, FIELD:fulfillment), within the same caps, and the foreign need is left
 * as it is (its own completion condition closes it when the card field lands). A foreign need whose research is alive
 * still suppresses a second question.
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
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { estimateQuestionKey, questionKey } from '../server/services/cash/conditions.ts';
import { neverBecameResearch, neverStartedElsewhere, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ChainLink, ConsideredOpening } from '../server/services/goals/plan.ts';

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

/*
 * repair-F4: on an estimate-keyed pass (a fact is on the card but the plan still estimates the quantity), the field's
 * standard question `question:<id>:<field>` with no candidate is the question `startDependentWork` launches. It was
 * read as another path's (`neverStartedElsewhere`), so this pass raised a second question on the same link beside it
 * and both were launched — the same link, the same attempt (release 04, F-13).
 */
describe('an estimate-keyed pass beside the field\'s own standard question that never became research (repair-F4)', () => {
  it('reads the standard question as this field\'s own, not another path\'s', () => {
    const standard = questionKey('opp_1', 'revenueRange');
    const estimateKey = estimateQuestionKey('opp_1', 'revenueRange', 'price');
    expect(neverBecameResearch({ candidateId: null, requestKey: standard }, estimateKey, [standard])).toBe('HERE');
    expect(neverStartedElsewhere({ candidateId: null, requestKey: standard }, estimateKey, [standard])).toBe(false);
    // Another path's key is still elsewhere, and a started one is still research.
    expect(neverStartedElsewhere({ candidateId: null, requestKey: 'goal-plan-x' }, estimateKey, [standard])).toBe(true);
    expect(neverBecameResearch({ candidateId: 'cnd_1', requestKey: standard }, estimateKey, [standard])).toBeNull();
  });

  it('raises no second question on the same link: the standard question is the one attempt', async () => {
    const title = 'Shared mailer slots';
    const id = await opening(title);
    await recordCardFact({ projectId, opportunityId: id, field: 'revenueRange', kind: 'EVIDENCE', value: 'Market (US-wide trade price)', claimId: 'clm_us', decidedBy: 'BRAIN' });
    const standard = await raiseNeed({
      projectId,
      opportunityId: id,
      actorRef: 'BRAIN',
      blockedAction: `What it pays for "${title}"`,
      whyItMatters: 'This card cannot be tested without it.',
      recommendedPath: 'Find the published price.',
      setupEffort: 'One bounded look.',
      nextStep: 'Find the published price.',
      completionCondition: 'The revenueRange is recorded on this card.',
      blocksState: 'EXECUTING',
      requestKey: questionKey(id, 'revenueRange'),
      blockerKey: parseBlockerKey('FIELD:revenueRange'),
    });
    if (!standard.ok) throw new Error(standard.reason);
    const plan = [{ opportunityId: id, title, links: ['OFFER_AND_PRICE'] as ChainLink[], estimates: [{ name: 'price', link: 'OFFER_AND_PRICE' as ChainLink }] }];
    const empty: PathResearchReading = { considered: [], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };

    const raised = await researchGoalPaths({ reading: empty, projectId, now, dryRun: false, planOpenings: plan });
    expect(raised).toEqual([]);
    const onLink = async () => (await listNeeds({ projectId, states: ['OPEN'] })).filter((n) => n.opportunityId === id && (n.blockerKey === 'FIELD:revenueRange' || n.requestKey?.endsWith(':revenueRange')));
    expect((await onLink()).map((n) => n.requestKey)).toEqual([questionKey(id, 'revenueRange')]);
    expect((await listNeeds({ projectId })).some((n) => n.requestKey === estimateQuestionKey(id, 'revenueRange', 'price'))).toBe(false);
  });
});
