/**
 * ORIGINATED:UNMET_NEED:field-fulfillment, reviewer finding repair-F1 — the production failure class itself.
 *
 * Production raises every "Who does the work for …" need under `questionKey(opening, 'fulfillment')` with blocker key
 * FIELD:fulfillment (operate.ts, researchOperation.ts, quant/knowledge.ts and path research alike), so the earlier fix —
 * which only recognised a need under a *foreign* request key — never ran for them: the need shared this pass's own
 * key, had no research candidate, and `researchAlive(null)` read it as "being researched" on every pass for ever.
 *
 * Reproduced here exactly as operate.ts raises it. Now that need is started through the per-need launcher
 * (`startNeedWork`, every launch gate intact), not re-raised and not left standing in for research.
 *
 * Note: this file sits outside vitest's `tests/**\/*.test.ts` include (the path is the one the unit was given); run it
 * with an explicit include, or import it from a `.test.ts` file.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from '../helpers.ts';
import { createUser } from '../../server/repos/identity.ts';
import { activate } from '../../server/services/cash/lifecycle.ts';
import { getCashMode } from '../../server/repos/cashMode.ts';
import { createOpportunity, getNeed, listNeeds } from '../../server/repos/cashPortfolio.ts';
import { raiseNeed } from '../../server/services/cash/needs.ts';
import { questionKey } from '../../server/services/cash/conditions.ts';
import { parseBlockerKey } from '../../server/domain/types.ts';
import { neverBecameResearch, neverStartedElsewhere, researchGoalPaths, type PathResearchReading } from '../../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../../server/services/goals/plan.ts';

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

/** The need exactly as operate.ts raises it: this pass's own key, FIELD:fulfillment, no research candidate. */
async function productionNeed(id: string, title: string): Promise<string> {
  const raised = await raiseNeed({
    projectId,
    opportunityId: id,
    actorRef: 'BRAIN',
    blockedAction: `Who does the work for "${title}"`,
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

describe('a FIELD:fulfillment need under this pass\'s own key that never became research (repair-F1)', () => {
  it('is recognised: the shape production raises is not read as research under way', () => {
    const key = 'question:opp_1:fulfillment';
    expect(neverBecameResearch({ candidateId: null, requestKey: key }, key)).toBe('HERE');
    expect(neverBecameResearch({ candidateId: null, requestKey: 'goal-plan-x' }, key)).toBe('ELSEWHERE');
    expect(neverBecameResearch({ candidateId: 'cnd_1', requestKey: key }, key)).toBeNull();
    expect(neverStartedElsewhere({ candidateId: null, requestKey: 'goal-plan-x' }, key)).toBe(true);
  });

  it('is started as research through the launcher, once, and no second question is raised', async () => {
    const title = 'Commercial mechanical service';
    const id = await opening(title);
    const needId = await productionNeed(id, title);
    expect((await getNeed(needId))!.candidateId).toBeNull();

    const trace: string[] = [];
    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false, trace })).toEqual([]);
    expect(trace.some((t) => t.includes('never became research; started here'))).toBe(true);
    const started = await getNeed(needId);
    expect(started!.state).toBe('OPEN');
    expect(started!.candidateId).not.toBeNull();

    // Nothing re-raised: the one production need is the only open fulfillment question, and a second pass keeps it.
    const open = async () => (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && n.state === 'OPEN' && n.blockerKey === 'FIELD:fulfillment');
    expect((await open()).map((n) => n.id)).toEqual([needId]);
    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: false })).toEqual([]);
    expect((await open()).map((n) => n.id)).toEqual([needId]);
    expect((await getNeed(needId))!.candidateId).toBe(started!.candidateId);
  });

  it('a dry run starts nothing', async () => {
    const title = 'Animation studio contract';
    const id = await opening(title);
    const needId = await productionNeed(id, title);
    expect(await researchGoalPaths({ reading: reading(id), projectId, now, dryRun: true })).toEqual([]);
    expect((await getNeed(needId))!.candidateId).toBeNull();
  });
});
