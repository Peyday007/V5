/**
 * ORIGINATED:UNMET_NEED:field-delivery — "Delivery for …" open on 65 of 353 openings, answered by nothing.
 *
 * The card's load-bearing `delivery` field (card.ts, owner BRAIN_RESEARCH) is answered through the research path, and its
 * answer lands on `delivery_method` (answers.ts COLUMN). But `researchGoalPaths` turned an opening's missing links into
 * questions through a table whose FULFILMENT entry asked only `fulfillment`: no question on `delivery` was ever raised, so
 * the FIELD:delivery need operate.ts raised on every opening could never be settled and the opening was never ready.
 *
 * These drive the real pass over real opening rows and assert the needs it raises.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, listNeeds } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { linkOfField, researchGoalPaths } from '../server/services/goals/pathResearch.ts';
import type { PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ChainLink, ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
const now = new Date();

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `delivery-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function opening(title: string): Promise<string> {
  const o = await createOpportunity({
    projectId,
    cashModeId,
    ownerUserId: userId,
    title,
    mechanism: 'PRODUCTIZED_SERVICE',
    currency: 'USD',
    sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`,
    opportunitySignal: 'RECURRING_OUTSOURCED_WORK',
  });
  return o.id;
}

function considered(id: string, missing: ChainLink[], supportedReach: number): ConsideredOpening {
  return {
    opportunityId: id,
    title: `Opening ${id}`,
    modelled: true,
    missing,
    supportedReach,
    potentialReach: supportedReach,
    competitiveAward: false,
    volumeEstablished: true,
    paysOnce: false,
    stage: 'A_THEORETICAL',
  };
}

function reading(openings: ConsideredOpening[], remainingCents = 1_000_000): PathResearchReading {
  return { considered: openings, target: { remainingCents }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
}

async function openQuestions(id: string) {
  return (await listNeeds({ projectId, states: ['OPEN'] })).filter((one) => one.opportunityId === id);
}

describe('field-delivery: the research path asks how the work is actually done', () => {
  it('the delivery field establishes the FULFILMENT link', () => {
    // Before the change no link asked it: linkOfField returned null and the plan's own research priority dropped it.
    expect(linkOfField('delivery')).toBe('FULFILMENT');
  });

  it('reproduces the failure: an opening missing FULFILMENT with no delivery method is asked for its delivery', async () => {
    const id = await opening('Vertical mechanical service contract');
    await researchGoalPaths({ reading: reading([considered(id, ['FULFILMENT'], 10_000)]), projectId, now, dryRun: false });
    const asked = await openQuestions(id);
    const delivery = asked.find((one) => one.requestKey === `question:${id}:delivery`);
    // Before the change only `fulfillment` was raised; the card's `delivery` field had no question that could settle it.
    expect(delivery).toBeDefined();
    expect(delivery!.blockerKey).toBe('FIELD:delivery');
    expect(delivery!.nextStep).toMatch(/how the work is actually done/);
    expect(delivery!.nextStep).toMatch(/inputs the customer/);
    // The fulfiller is still asked beside it: one link, two load-bearing fields.
    expect(asked.map((one) => one.requestKey)).toContain(`question:${id}:fulfillment`);
  });

  it('an opening whose delivery a source already established is not asked again, while one beside it is', async () => {
    /*
     * The skip alone guards nothing: before the change no opening was ever asked its delivery, so "not asked" held
     * vacuously. The established opening is read beside one that is not, in the same pass, and the pass must reach the
     * delivery field on both — asking the open one and recognising the established one by its recorded fact.
     */
    const established = await opening('Already delivered the same way');
    const open = await opening('Delivery never described');
    await recordCardFact({ projectId, opportunityId: established, field: 'delivery', kind: 'EVIDENCE', value: 'Remote: the buyer uploads the brief; the report is emailed', claimId: `clm_delivery_${established}`, decidedBy: 'BRAIN' });
    const trace: string[] = [];
    await researchGoalPaths({
      reading: reading([considered(established, ['FULFILMENT'], 10_000), considered(open, ['FULFILMENT'], 10_000)]),
      projectId,
      now,
      trace,
      dryRun: false,
    });
    // The open opening is asked its delivery: the field has a research path (fails before the change).
    expect((await openQuestions(open)).map((one) => one.requestKey)).toContain(`question:${open}:delivery`);
    // The established one reached the delivery field and was skipped because of its fact, not because nothing asks it.
    expect(trace.some((line) => line.startsWith(`Opening ${established}`) && /delivery: already established \(Remote: the buyer uploads/.test(line))).toBe(true);
    const askedEstablished = (await openQuestions(established)).map((one) => one.requestKey);
    expect(askedEstablished).not.toContain(`question:${established}:delivery`);
    // Its fulfiller, which no fact established, is still asked: the skip is per field, not per opening.
    expect(askedEstablished).toContain(`question:${established}:fulfillment`);
  });
});
