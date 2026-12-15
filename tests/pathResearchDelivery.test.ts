/**
 * ORIGINATED:UNMET_NEED:field-delivery — "Delivery for …" open on 65 of 353 openings.
 *
 * The card's load-bearing `delivery` field (card.ts, owner BRAIN_RESEARCH) is asked by operate.ts on every opening under
 * `question:<opening>:delivery`, and an answer lands on `delivery_method` (answers.ts COLUMN). `researchGoalPaths` asks
 * the same field under the same key from the FULFILMENT link.
 *
 * A researched `delivery_method` fills the engine card entry every qualification bar counting `delivery` reads — the
 * test-first bar included, which is meant to rest on Brain's own capability reading (`deliveryReading`, tier.ts). So the
 * ask takes only this opening's own publication, is never put to a test-first play, and is never answered from
 * comparable cases: none of them may let a description of somebody else's work stand in for that bar (review finding F4).
 *
 * These drive the real pass over real opening rows and assert the needs it raises.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { getDb } from '../server/db/database.ts';
import { isTestFirstPlay } from '../server/services/cash/tier.ts';
import { linkOfField, researchGoalPaths, researchesDelivery } from '../server/services/goals/pathResearch.ts';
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

async function opening(title: string, requiredCapabilities: string[] = []): Promise<string> {
  const o = await createOpportunity({
    requiredCapabilities,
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

  it('an opening whose delivery a source already established is not asked again', async () => {
    const id = await opening('Already delivered the same way');
    await recordCardFact({ projectId, opportunityId: id, field: 'delivery', kind: 'EVIDENCE', value: 'Remote: the buyer uploads the brief; the report is emailed', claimId: `clm_delivery_${id}`, decidedBy: 'BRAIN' });
    await researchGoalPaths({ reading: reading([considered(id, ['FULFILMENT'], 10_000)]), projectId, now, dryRun: false });
    expect((await openQuestions(id)).map((one) => one.requestKey)).not.toContain(`question:${id}:delivery`);
  });
});

describe('field-delivery: a researched delivery never stands in for Brain\'s capability reading (F4)', () => {
  it('asks only for this opening\'s own published source, never a comparable provider\'s process', async () => {
    const id = await opening('Monthly bookkeeping for a named clinic');
    await researchGoalPaths({ reading: reading([considered(id, ['FULFILMENT'], 10_000)]), projectId, now, dryRun: false });
    const delivery = (await openQuestions(id)).find((one) => one.requestKey === `question:${id}:delivery`)!;
    expect(delivery.nextStep).toMatch(/this opening’s own published source/);
    expect(delivery.nextStep).toMatch(/Another provider’s process is not this opening’s delivery/);
    expect(delivery.nextStep).not.toMatch(/comparable provider/);
  });

  it('reproduces the failure: a test-first play, whose delivery bar is Brain\'s own reading, is not asked its delivery', async () => {
    const id = await opening('Weekly newsletter drafts for a named agency', ['PRODUCE_NEWSLETTER']);
    // The bar this guards: delivery is one of the two facts a test-first play qualifies on, and the reading answers it.
    expect(isTestFirstPlay((await getOpportunity(id))!)).toBe(true);
    expect(researchesDelivery((await getOpportunity(id))!)).toBe(false);
    await researchGoalPaths({ reading: reading([considered(id, ['FULFILMENT'], 10_000)]), projectId, now, dryRun: false });
    const keys = (await openQuestions(id)).map((one) => one.requestKey);
    // Before the fix the published-description question was raised here, and its answer filled the bar's own entry.
    expect(keys).not.toContain(`question:${id}:delivery`);
    // Who fulfils it is still a published fact and still asked.
    expect(keys).toContain(`question:${id}:fulfillment`);
  });

  it('never answers delivery from comparable cases: after the direct and other-source attempts it is exhausted', async () => {
    const id = await opening('Service contract with published scope');
    const key = `question:${id}:delivery`;
    const DAY = 24 * 60 * 60 * 1000;
    let at = Date.parse('2026-11-20T00:00:00.000Z');
    const pass = () => researchGoalPaths({ reading: reading([considered(id, ['FULFILMENT'], 10_000)]), projectId, now: new Date(at), dryRun: false });
    const deliveryNeeds = async () => (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && n.requestKey === key);
    await pass();
    for (let round = 0; round < 2; round += 1) {
      const open = (await deliveryNeeds()).filter((n) => n.state === 'OPEN');
      expect(open).toHaveLength(1);
      // Its research is turned away with nothing found.
      const idea = await createCandidate({ projectId, title: 't', statement: 's' });
      await setNeedCandidate(open[0]!.id, idea.id);
      await getDb().run(`UPDATE russell_candidates SET state = 'PARKED', updated_at = ? WHERE id = ?`, [new Date(at).toISOString(), idea.id]);
      at += 2 * DAY;
      await pass();
    }
    const all = await deliveryNeeds();
    // DIRECT, then OTHER_SOURCES; the third method would answer from comparable cases, so nothing is dispatched.
    expect(all).toHaveLength(2);
    expect(all.some((n) => /Do not repeat that approach/.test(n.nextStep ?? ''))).toBe(true);
    expect(all.some((n) => /comparable published cases/.test(n.nextStep ?? ''))).toBe(false);
  }, 60_000);
});
