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
import { estimateQuestionKey, questionKey } from '../server/services/cash/conditions.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import type { ChainLink } from '../server/services/goals/plan.ts';
import { createCandidate, transitionCandidate } from '../server/repos/russellCandidates.ts';
import { startDependentWork } from '../server/services/cash/operate.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { neverBecameResearch, neverStartedElsewhere, REASK_AFTER_MS, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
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

/*
 * Reviewer finding repair-F4: on an estimate-keyed pass the field's standard `question:<id>:<field>` need with no
 * candidate — which `startDependentWork` launches on its next tick — was read as another path's question that nothing
 * launches, so a second question on the same link was raised beside it and both were launched.
 */
describe('an estimate-keyed pass beside the standard question nothing has started yet (repair-F4)', () => {
  const plan = (id: string) => [{ opportunityId: id, title: `Opening ${id}`, links: ['OFFER_AND_PRICE'] as ChainLink[], estimates: [{ name: 'price', link: 'OFFER_AND_PRICE' as ChainLink }] }];
  const empty: PathResearchReading = { considered: [], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
  const standardNeed = async (id: string) => {
    const raised = await raiseNeed({
      projectId,
      opportunityId: id,
      actorRef: 'BRAIN',
      blockedAction: `Price for "Opening ${id}"`,
      whyItMatters: 'This card cannot be tested without it.',
      recommendedPath: 'Find the published price.',
      setupEffort: 'One bounded look.',
      nextStep: 'Find the published price.',
      completionCondition: 'The revenueRange is recorded on this card.',
      blocksState: 'EXECUTING',
      requestKey: questionKey(id, 'revenueRange'),
      blockerKey: parseBlockerKey('FIELD:revenueRange'),
    });
    if (!raised.ok) throw new Error(raised.reason);
    return raised.value.id;
  };
  const openOnField = async (id: string) =>
    (await listNeeds({ projectId, states: ['OPEN'] })).filter((n) => n.opportunityId === id && (n.requestKey ?? '').startsWith(`question:${id}:`) && (n.requestKey ?? '').endsWith(':revenueRange'));

  it('classifies a never-started question under another question key as queued for launch, not as nothing', () => {
    const key = estimateQuestionKey('cop_1', 'revenueRange', 'price');
    expect(neverBecameResearch({ candidateId: null, requestKey: questionKey('cop_1', 'revenueRange') }, key)).toBe('QUEUED');
    expect(neverStartedElsewhere({ candidateId: null, requestKey: questionKey('cop_1', 'revenueRange') }, key)).toBe(false);
    expect(neverBecameResearch({ candidateId: null, requestKey: 'goal-plan-x' }, key)).toBe('ELSEWHERE');
  });

  it('never leaves two un-started questions on one link: at most one question:… need on the field is open after the pass', async () => {
    const id = await opening('Shared mailer slots');
    await recordCardFact({ projectId, opportunityId: id, field: 'revenueRange', kind: 'EVIDENCE', value: 'US-wide trade price, not this route', claimId: 'clm_us', decidedBy: 'BRAIN' });
    const standard = await standardNeed(id);
    expect((await getNeed(standard))!.candidateId).toBeNull();

    const trace: string[] = [];
    await researchGoalPaths({ reading: empty, projectId, now, dryRun: false, trace, planOpenings: plan(id) });
    const open = await openOnField(id);
    expect(open.length).toBe(1);
    // Either the standard question was settled by its own condition and the exact quantity is asked, or the pass waits on it.
    const settled = (await getNeed(standard))!.state === 'RESOLVED';
    expect(open[0]!.requestKey).toBe(settled ? estimateQuestionKey(id, 'revenueRange', 'price') : questionKey(id, 'revenueRange'));
    expect(trace.some((t) => t.includes(settled ? 'settled, asked here' : 'queued for launch'))).toBe(true);

    // A second pass raises nothing further on the link.
    await researchGoalPaths({ reading: empty, projectId, now, dryRun: false, planOpenings: plan(id) });
    expect((await openOnField(id)).length).toBe(1);
  });
});

/*
 * Reviewer finding repair-F3: the cause of the 68 is not "nothing launches it". `startDependentWork` launches every
 * candidate-less `question:` need its gates admit — and then never again: a need that names an idea is skipped, and
 * every idea it creates names its opening, so once that research failed the FIELD:fulfillment question stayed OPEN on
 * a dead idea for ever. Path research re-asked only openings a goal plan weighs; bug bounties, magazine submissions
 * and job postings were in none.
 */
describe('a card question whose research ended, on an opening no goal plan weighs (repair-F3)', () => {
  const none: PathResearchReading = { considered: [], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
  const later = () => new Date(Date.now() + REASK_AFTER_MS + 60_000);

  it('reproduces the strand: the launcher starts it once and never again after its research ends', async () => {
    const id = await opening('Bug bounty program pays researchers');
    const need = await cardPassNeed(id);
    const launched = await startDependentWork(projectId);
    expect(launched.map((w) => w.needId)).toContain(need);
    const idea = (await getNeed(need))!.candidateId!;
    expect(await transitionCandidate({ candidateId: idea, from: 'CAPTURED', to: 'PARKED' })).toBe(true);
    // The launcher does not touch it again: this is the stranded state production held 68 of.
    expect((await startDependentWork(projectId)).map((w) => w.needId)).not.toContain(need);
    expect((await getNeed(need))!.candidateId).toBe(idea);
  });

  it('is asked again by a different method, and the launcher starts the new question', async () => {
    const id = await opening('Magazine pays for puzzle submissions');
    const need = await cardPassNeed(id);
    await startDependentWork(projectId);
    const idea = (await getNeed(need))!.candidateId!;
    expect(await transitionCandidate({ candidateId: idea, from: 'CAPTURED', to: 'PARKED' })).toBe(true);

    // Not before its research has been over for a while.
    expect(await researchGoalPaths({ reading: none, projectId, now: new Date(), dryRun: false })).toEqual([]);
    expect((await getNeed(need))!.state).toBe('OPEN');

    const trace: string[] = [];
    const raised = await researchGoalPaths({ reading: none, projectId, now: later(), dryRun: false, trace });
    expect(raised).toHaveLength(1);
    expect(trace.some((t) => t.includes('asked again (OTHER_SOURCES)'))).toBe(true);
    expect((await getNeed(need))!.state).toBe('WITHDRAWN');
    const again = (await getNeed(raised[0]!))!;
    expect(again.requestKey).toBe(questionKey(id, 'fulfillment'));
    expect(again.blockerKey).toBe('FIELD:fulfillment');
    expect(again.candidateId).toBeNull();
    expect(again.nextStep).toContain('Do not repeat that approach');
    expect((await fulfillmentNeeds(id)).map((n) => n.id)).toEqual([again.id]);

    // The ordinary launcher, every gate intact, turns it into research.
    expect((await startDependentWork(projectId)).map((w) => w.needId)).toContain(again.id);
    // And a further pass while it runs asks nothing more.
    expect(await researchGoalPaths({ reading: none, projectId, now: later(), dryRun: false })).toEqual([]);
  });

  it('stops once every method has ended without an answer on unchanged evidence', async () => {
    const id = await opening('Animation studio hiring hand-drawn animators');
    let current = await cardPassNeed(id);
    const methods: string[] = [];
    for (let round = 0; round < 4; round += 1) {
      await startDependentWork(projectId);
      const idea = (await getNeed(current))!.candidateId!;
      expect(await transitionCandidate({ candidateId: idea, from: 'CAPTURED', to: 'PARKED' })).toBe(true);
      const trace: string[] = [];
      const raised = await researchGoalPaths({ reading: none, projectId, now: later(), dryRun: false, trace });
      if (raised.length === 0) {
        expect(trace.some((t) => t.includes('exhausted'))).toBe(true);
        break;
      }
      methods.push(trace.find((t) => t.includes('asked again'))!.replace(/.*\((\w+)\)$/, '$1'));
      current = raised[0]!;
    }
    expect(methods).toEqual(['OTHER_SOURCES', 'COMPARABLES']);
    expect((await getNeed(current))!.state).toBe('OPEN');
  });
});
