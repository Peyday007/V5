/**
 * CAPABILITY:GOAL_PLAN.EVIDENCE.BUYER_PRICE — "no payer", "undated signal", "price a guess".
 *
 * Production read 0 of 56 considered openings with a reachable buyer, current
 * demand and a supported price. `researchGoalPaths` turned an opening's missing
 * links into questions through a table with no entry for REACHABLE_BUYER or
 * CURRENT_DEMAND, so outside a deep dive nothing ever asked who pays, how they
 * are reached, or for a dated sign of demand; and an opening below the
 * materiality floor was asked its price alone, with no payer to read it against.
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
import { researchGoalPaths, MAX_OPEN_PATH_QUESTIONS } from '../server/services/goals/pathResearch.ts';
import type { PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ChainLink, ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
const now = new Date();

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `buyer-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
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

/**
 * Every field the pass reads, typed and with no cast: a target, the considered
 * openings, nothing else ranked. When the pass reads a new field it joins
 * `PathResearchReading` and this stops compiling until it is supplied here.
 */
function reading(openings: ConsideredOpening[], remainingCents = 1_000_000): PathResearchReading {
  return { considered: openings, target: { remainingCents }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
}

async function askedOn(id: string): Promise<string[]> {
  return (await listNeeds({ projectId, states: ['OPEN'] })).filter((one) => one.opportunityId === id).map((one) => one.requestKey ?? '');
}

describe('EVIDENCE.BUYER_PRICE: path research asks for the buyer and the demand a plan is judged on', () => {
  it('reproduces the failure: an opening missing REACHABLE_BUYER and CURRENT_DEMAND is asked who pays, how they are reached and for a dated signal', async () => {
    const id = await opening('Monthly owner reports');
    // Large enough to be worth every question: the gap is 10 000, this could bring all of it.
    await researchGoalPaths({ reading: reading([considered(id, ['REACHABLE_BUYER', 'CURRENT_DEMAND'], 10_000)]), projectId, now, dryRun: false });
    const asked = await askedOn(id);
    // Before the change none of these was ever raised: the table had no entry for either link.
    expect(asked).toContain(`question:${id}:payer`);
    expect(asked).toContain(`question:${id}:access`);
    expect(asked).toContain(`question:${id}:buyingEvidence`);
    const signal = (await listNeeds({ projectId, states: ['OPEN'] })).find((one) => one.requestKey === `question:${id}:buyingEvidence`)!;
    // The date asked for is the request's own, never a page's modification date.
    expect(signal.nextStep).toMatch(/date it was published/);
    expect(signal.nextStep).toMatch(/never when the page was last modified/);
  });

  it('below the floor, who pays is asked beside what they pay — never the price alone', async () => {
    const id = await opening('A small report');
    // No price on the card (potential reach unknown) and supported reach 0 of a 10 000 gap: the pass narrows to the
    // price question, and now keeps the payer beside it.
    await researchGoalPaths({ reading: reading([{ ...considered(id, ['REACHABLE_BUYER', 'CURRENT_DEMAND', 'OFFER_AND_PRICE'], 0), potentialReach: null }]), projectId, now, dryRun: false });
    const asked = await askedOn(id);
    expect(asked).toContain(`question:${id}:revenueRange`);
    expect(asked).toContain(`question:${id}:payer`);
    // Still narrow: the rest waits until the price says it is worth asking.
    expect(asked).not.toContain(`question:${id}:buyingEvidence`);
    expect(asked).not.toContain(`question:${id}:access`);
  });

  it('does not ask again what a source already established, and the question cap still bounds the pass', async () => {
    const known = await opening('Already evidenced');
    for (const [field, value] of [
      ['payer', 'Property managers'],
      ['access', 'The state directory of licensed property managers'],
      ['buyingEvidence', 'Posted asking for a monthly owner report'],
    ] as const) {
      await recordCardFact({ projectId, opportunityId: known, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${known}`, decidedBy: 'BRAIN' });
    }
    const others = [] as string[];
    for (let i = 0; i < 6; i += 1) others.push(await opening(`Other opening ${i}`));
    await researchGoalPaths({
      reading: reading([considered(known, ['REACHABLE_BUYER', 'CURRENT_DEMAND'], 10_000), ...others.map((id) => considered(id, ['REACHABLE_BUYER', 'CURRENT_DEMAND'], 10_000))]),
      projectId,
      now,
      dryRun: false,
    });
    expect(await askedOn(known)).toEqual([]);
    const all = (await listNeeds({ projectId, states: ['OPEN'] })).filter((one) => one.requestKey?.startsWith('question:'));
    expect(all.length).toBeLessThanOrEqual(MAX_OPEN_PATH_QUESTIONS);
    expect(all.length).toBeGreaterThan(0);
  });
});

describe('the current revision\'s own openings: the evidence its estimates stand in for is asked', () => {
  it('reproduces the failure: an opening a session selected, which Brain\'s planner never weighed, gets no question while its price and route size are estimates', async () => {
    const selected = await opening('9x12 postcard slot resale');
    const crowd = await Promise.all(Array.from({ length: MAX_OPEN_PATH_QUESTIONS + 2 }, (_, i) => opening(`Other opening ${i}`)));
    // Without the revision's openings: the pass knows only Brain's planner's openings, and the selected one is never asked.
    await researchGoalPaths({ reading: reading(crowd.map((id) => considered(id, ['OFFER_AND_PRICE'], 50_000))), projectId, now, dryRun: true });
    expect(await askedOn(selected)).toEqual([]);
    // With them: asked first and outside the shared cap, for exactly the links its estimates stand in for.
    await researchGoalPaths({
      reading: reading(crowd.map((id) => considered(id, ['OFFER_AND_PRICE'], 50_000))),
      projectId,
      now,
      planOpenings: [{ opportunityId: selected, title: '9x12 postcard slot resale', links: ['OFFER_AND_PRICE', 'MARKET_VOLUME'] }],
    });
    const asked = await askedOn(selected);
    expect(asked).toEqual(expect.arrayContaining([`question:${selected}:revenueRange`, `question:${selected}:buyerVolume`]));
    // A second pass deduplicates: nothing is raised twice.
    await researchGoalPaths({ reading: reading([]), projectId, now, planOpenings: [{ opportunityId: selected, title: '9x12 postcard slot resale', links: ['OFFER_AND_PRICE', 'MARKET_VOLUME'] }] });
    expect((await askedOn(selected)).length).toBe(asked.length);
  });

  it('an estimated figure already established on the card from a source is not asked again', async () => {
    const selected = await opening('Shared mailer slots');
    await recordCardFact({ projectId, opportunityId: selected, field: 'revenueRange', kind: 'EVIDENCE', value: '$195 per slot, 2,438 homes', claimId: 'clm_price', decidedBy: 'BRAIN' });
    await researchGoalPaths({ reading: reading([]), projectId, now, planOpenings: [{ opportunityId: selected, title: 'Shared mailer slots', links: ['OFFER_AND_PRICE'] }] });
    expect(await askedOn(selected)).not.toContain(`question:${selected}:revenueRange`);
  });

  it('a broader fact on the card does not settle the exact quantity the revision still estimates: that quantity is asked under its own key (production, 2026-12-01)', async () => {
    const { estimateQuestionField, estimateQuestionKey, readNeedCondition } = await import('../server/services/cash/conditions.ts');
    const selected = await opening('9x12 postcard slot resale');
    // What production held: a US-wide trade price and a county buyer count, while the plan estimates its own price and route homes.
    await recordCardFact({ projectId, opportunityId: selected, field: 'revenueRange', kind: 'EVIDENCE', value: 'Market (US shared-postcard trade, not Philadelphia-specific)', claimId: 'clm_us', decidedBy: 'BRAIN' });
    await recordCardFact({ projectId, opportunityId: selected, field: 'buyerVolume', kind: 'EVIDENCE', value: 'Buyer volume, Philadelphia County PA', claimId: 'clm_county', decidedBy: 'BRAIN' });
    const plan = [{ opportunityId: selected, title: '9x12 postcard slot resale', links: ['OFFER_AND_PRICE', 'MARKET_VOLUME'] as ChainLink[], estimates: [{ name: 'price', link: 'OFFER_AND_PRICE' as ChainLink }, { name: 'routeHomes', link: 'MARKET_VOLUME' as ChainLink }] }];
    await researchGoalPaths({ reading: reading([]), projectId, now, planOpenings: plan });
    const asked = await askedOn(selected);
    const priceKey = estimateQuestionKey(selected, 'revenueRange', 'price');
    const homesKey = estimateQuestionKey(selected, 'buyerVolume', 'routeHomes');
    expect(asked).toEqual(expect.arrayContaining([priceKey, homesKey]));
    // The plain field questions stay unasked: the field is established; only the exact quantity is open.
    expect(asked).not.toContain(`question:${selected}:revenueRange`);
    // The answer lands on the field, and the recorded broader fact does not settle the question.
    expect(estimateQuestionField(selected, priceKey)).toBe('revenueRange');
    expect(estimateQuestionField('cop_other', priceKey)).toBeNull();
    const need = (await listNeeds({ projectId, states: ['OPEN'] })).find((one) => one.requestKey === priceKey)!;
    expect(need.nextStep).toMatch(/estimates "price"/);
    expect(await readNeedCondition(need)).toBeNull();
    // A second pass deduplicates.
    await researchGoalPaths({ reading: reading([]), projectId, now, planOpenings: plan });
    expect((await askedOn(selected)).length).toBe(asked.length);
  });
});
