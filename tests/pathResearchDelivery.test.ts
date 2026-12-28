/**
 * ORIGINATED:UNMET_NEED:field-delivery — "Delivery for …" open on 65 of 353 openings, settled by nothing.
 *
 * The production state, reproduced through the real entry points rather than assumed:
 *
 *  1. operate.ts (`reconcileDiscoverableGaps`) raises the card's load-bearing `delivery` question on every opening —
 *     blockedAction `Delivery for "<title>"`, requestKey `question:<id>:delivery`, blockerKey `FIELD:delivery`;
 *  2. `startDependentWork` launches it as research (the need gains a candidate);
 *  3. the research finishes (mission DONE) and its findings do not settle the field, so the application pass leaves the
 *     need OPEN.
 *
 * From there nothing ever asked again: `startDependentWork` skips a need that already has a candidate, and the path
 * research pass read a DONE mission's open question as "with the application pass" for ever. These assert that the pass
 * now re-asks it, by a different method, once the application pass has had its day — and not before.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { reconcileDiscoverableGaps, startDependentWork } from '../server/services/cash/operate.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { CARD_REASKS_PER_PASS, REASK_AFTER_MS, askForField, linkOfField, researchGoalPaths, researchMayAnswer } from '../server/services/goals/pathResearch.ts';
import { getOpportunity } from '../server/repos/cashPortfolio.ts';
import { isTestFirstPlay } from '../server/services/cash/tier.ts';
import type { PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ChainLink, ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
let n = 0;
const HOUR = 60 * 60 * 1000;

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `delivery-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function opening(title: string, requiredCapabilities?: string[]): Promise<string> {
  const o = await createOpportunity({
    ...(requiredCapabilities ? { requiredCapabilities } : {}),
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

const deliveryNeeds = async (id: string, state?: string) =>
  (await listNeeds({ projectId })).filter((one) => one.opportunityId === id && one.blockerKey === 'FIELD:delivery' && (!state || one.state === state));

/**
 * operate.ts's own "Delivery for …" question on this opening, launched by `startDependentWork`. Raised through the real
 * card pass when that pass asks it here; otherwise in exactly the shape that pass writes (the opening's other facts
 * decide whether the card pass asks this opening at all, which is not what this test is about).
 */
async function operateDeliveryQuestion(id: string, title: string): Promise<string> {
  await reconcileDiscoverableGaps(projectId);
  let [need] = await deliveryNeeds(id, 'OPEN');
  if (!need) {
    const raised = await raiseNeed({
      projectId,
      opportunityId: id,
      actorRef: 'BRAIN',
      blockedAction: `Delivery for "${title}"`,
      whyItMatters: 'This card cannot be tested without it.',
      recommendedPath: 'Say how the work is actually done, and what access and customer inputs it needs.',
      setupEffort: 'One bounded look.',
      nextStep: 'Say how the work is actually done, and what access and customer inputs it needs.',
      completionCondition: 'The delivery is recorded on this card.',
      blocksState: 'EXECUTING',
      requestKey: `question:${id}:delivery`,
      blockerKey: parseBlockerKey('FIELD:delivery'),
    });
    expect(raised.ok).toBe(true);
    [need] = await deliveryNeeds(id, 'OPEN');
  }
  expect(need!.requestKey).toBe(`question:${id}:delivery`);
  expect(need!.blockedAction).toMatch(/^Delivery for "/);
  await startDependentWork(projectId);
  let launched = (await deliveryNeeds(id, 'OPEN'))[0]!;
  if (!launched.candidateId) {
    const idea = await createCandidate({ projectId, title: launched.blockedAction, statement: 'How is the work done?' });
    await setNeedCandidate(launched.id, idea.id);
    launched = (await deliveryNeeds(id, 'OPEN'))[0]!;
  }
  expect(launched.candidateId).toBeTruthy();
  return launched.id;
}

/** The research that question launched finishes at `at`, and its findings settle nothing (the need stays OPEN). */
async function researchFinished(needId: string, at: Date): Promise<void> {
  const need = (await listNeeds({ projectId })).find((one) => one.id === needId)!;
  const iso = at.toISOString();
  await getDb().run(
    `INSERT INTO russell_missions (id, project_id, candidate_id, objective, why_now, state, idempotency_key, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, 'how the work is done', 'the card needs it', 'DONE', ?, ?, ?, ?)`,
    [`rms_delivery_${++n}`, projectId, need.candidateId, `key_delivery_${n}`, iso, iso, iso],
  );
}

describe('field-delivery: a delivery question whose research finished unanswered is asked again', () => {
  it('the delivery field establishes the FULFILMENT link', () => {
    expect(linkOfField('delivery')).toBe('FULFILMENT');
  });

  it('reproduces the failure: operate.ts’s launched delivery question, research DONE a day ago, is re-asked by another method', async () => {
    const title = 'Vertical mechanical service contract';
    const id = await opening(title);
    const first = await operateDeliveryQuestion(id, title);
    const finished = new Date('2026-12-01T00:00:00.000Z');
    await researchFinished(first, finished);
    const trace: string[] = [];
    await researchGoalPaths({ reading: reading([considered(id, ['FULFILMENT'], 10_000)]), projectId, now: new Date(finished.getTime() + REASK_AFTER_MS + HOUR), dryRun: false, trace });
    // Before the change: "delivery: … its finished research is with the application pass", for ever.
    expect(trace.some((line) => / delivery: asked \((OTHER_SOURCES|COMPARABLES)\)/.test(line))).toBe(true);
    const all = await deliveryNeeds(id);
    expect(all.find((one) => one.id === first)!.state).toBe('WITHDRAWN');
    const open = all.filter((one) => one.state === 'OPEN');
    expect(open).toHaveLength(1);
    expect(open[0]!.id).not.toBe(first);
    expect(open[0]!.requestKey).toBe(`question:${id}:delivery`);
    // Not the method that already ended without an answer.
    expect(open[0]!.nextStep).toMatch(/Do not repeat that approach|comparable published cases/);
  });

  it('within the day the application pass owns it: not re-asked while its findings may still land', async () => {
    const title = 'Just finished';
    const id = await opening(title);
    const first = await operateDeliveryQuestion(id, title);
    const finished = new Date('2026-12-01T00:00:00.000Z');
    await researchFinished(first, finished);
    const trace: string[] = [];
    await researchGoalPaths({ reading: reading([considered(id, ['FULFILMENT'], 10_000)]), projectId, now: new Date(finished.getTime() + HOUR), dryRun: false, trace });
    expect(trace.some((line) => / delivery: asked/.test(line))).toBe(false);
    // It reached the field and left it to the application pass, rather than never reaching it at all.
    expect(trace.some((line) => / delivery: ended less than a day ago, or its finished research is with the application pass/.test(line))).toBe(true);
    const open = await deliveryNeeds(id, 'OPEN');
    expect(open.map((one) => one.id)).toEqual([first]);
  });

  it('an opening whose delivery a source already established is not asked again, while one beside it is', async () => {
    /*
     * The skip alone guards nothing: before the change the pass never reached the delivery field at all, so "not
     * asked" held vacuously (repair-F3). Both openings here carry production's state — operate.ts's launched question,
     * its research DONE a day ago — and the pass must reach the delivery field on both: re-asking the one nothing
     * established, and recognising the other by its recorded fact rather than re-asking it.
     */
    const establishedTitle = 'Already delivered the same way';
    const openTitle = 'Delivery never described';
    const established = await opening(establishedTitle);
    const open = await opening(openTitle);
    const finished = new Date('2026-12-01T00:00:00.000Z');
    const establishedNeed = await operateDeliveryQuestion(established, establishedTitle);
    const openNeed = await operateDeliveryQuestion(open, openTitle);
    await researchFinished(establishedNeed, finished);
    await researchFinished(openNeed, finished);
    await recordCardFact({ projectId, opportunityId: established, field: 'delivery', kind: 'EVIDENCE', value: 'Remote: the buyer uploads the brief; the report is emailed', claimId: `clm_delivery_${established}`, decidedBy: 'BRAIN' });
    const trace: string[] = [];
    await researchGoalPaths({
      reading: reading([considered(established, ['FULFILMENT'], 10_000), considered(open, ['FULFILMENT'], 10_000)]),
      projectId,
      now: new Date(finished.getTime() + REASK_AFTER_MS + HOUR),
      dryRun: false,
      trace,
      // operate.ts's other card questions on two openings already fill the busy-fleet cap of live path questions; idle
      // research surfaces lift it, so the delivery field of both openings is reached in one pass.
      spare: 4,
    });
    // The one nothing established is asked again (fails before the change: the pass never reached the field).
    expect(trace.some((line) => line.startsWith(`Opening ${open}`) && / delivery: asked \(/.test(line))).toBe(true);
    expect((await deliveryNeeds(open, 'OPEN')).map((one) => one.id)).not.toContain(openNeed);
    // The established one reached the delivery field and was skipped because of its fact, not because nothing asks it.
    expect(trace.some((line) => line.startsWith(`Opening ${established}`) && /delivery: already established \(Remote: the buyer uploads/.test(line))).toBe(true);
    expect(trace.some((line) => line.startsWith(`Opening ${established}`) && / delivery: asked/.test(line))).toBe(false);
    // Nothing new was raised on it, and its own question was not withdrawn to be asked again.
    expect((await deliveryNeeds(established)).map((one) => [one.id, one.state])).toEqual([[establishedNeed, 'OPEN']]);
  });
});

/*
 * Repair F4: a test-first play qualifies on `delivery` from Brain's own capability reading only (tier.ts
 * TEST_FIRST_QUALIFICATION), and a researched `delivery_method` lands on the same card field the tier reads. So the
 * delivery ask must never be put to research for such a play, and must never offer another provider's process as the
 * answer for any opening — either would let a published sentence stand where the capability reading is the bar.
 */
describe('field-delivery: research never stands in for a test-first play’s capability reading', () => {
  it('the delivery ask does not accept another provider’s process as this opening’s delivery', () => {
    const ask = askForField('delivery')!;
    expect(ask).not.toMatch(/comparable provider/i);
    expect(ask).toMatch(/this opening’s own published source/);
  });

  it('a test-first play’s delivery is not researchable; an ordinary opening’s is', async () => {
    const play = (await getOpportunity(await opening('Monthly blog posts', ['PRODUCE_ARTICLE'])))!;
    expect(isTestFirstPlay(play)).toBe(true);
    expect(researchMayAnswer(play, 'delivery')).toBe(false);
    expect(researchMayAnswer(play, 'fulfillment')).toBe(true);
    const ordinary = (await getOpportunity(await opening('Mechanical service contract')))!;
    expect(isTestFirstPlay(ordinary)).toBe(false);
    expect(researchMayAnswer(ordinary, 'delivery')).toBe(true);
  });

  it('reproduces the finding: a test-first play’s unanswered delivery question is not re-asked of research', async () => {
    const title = 'Monthly blog posts for dentists';
    const id = await opening(title, ['PRODUCE_ARTICLE']);
    const first = await operateDeliveryQuestion(id, title);
    const finished = new Date('2026-12-01T00:00:00.000Z');
    await researchFinished(first, finished);
    const trace: string[] = [];
    await researchGoalPaths({ reading: reading([considered(id, ['FULFILMENT'], 10_000)]), projectId, now: new Date(finished.getTime() + REASK_AFTER_MS + HOUR), dryRun: false, trace });
    expect(trace.some((line) => / delivery: asked/.test(line))).toBe(false);
    expect(trace.some((line) => / delivery: not asked — a test-first play/.test(line))).toBe(true);
    // Nothing raised in its place: the only delivery question is operate.ts's own, untouched.
    expect((await deliveryNeeds(id, 'OPEN')).map((one) => one.id)).toEqual([first]);
  });
});

/*
 * Review F1: the re-ask reached only openings a goal plan's reading weighs with FULFILMENT missing, at most four per goal.
 * Most of production's 65 "Delivery for …" questions sat on openings no plan considers (a resale listing, a bug bounty, a
 * job posting), so their finished-but-unanswered research was never asked again. The pass now asks the card's own
 * question again on those openings too — same key, the next method, bounded per pass.
 */
describe('field-delivery: a card question on an opening no goal plan considers is asked again', () => {
  it('reproduces the finding: operate.ts’s delivery question outside every plan, research DONE a day ago, is re-asked', async () => {
    const title = 'Resale listing nobody planned';
    const id = await opening(title);
    const first = await operateDeliveryQuestion(id, title);
    const finished = new Date('2026-12-01T00:00:00.000Z');
    await researchFinished(first, finished);
    const trace: string[] = [];
    // The plan considers nothing: before the change the pass never looked at this opening.
    const raised = await researchGoalPaths({ reading: reading([]), projectId, now: new Date(finished.getTime() + REASK_AFTER_MS + HOUR), dryRun: false, trace });
    expect(trace.some((line) => / delivery: card question asked again \((OTHER_SOURCES|COMPARABLES)\)/.test(line))).toBe(true);
    const all = await deliveryNeeds(id);
    expect(all.find((one) => one.id === first)!.state).toBe('WITHDRAWN');
    const open = all.filter((one) => one.state === 'OPEN');
    expect(open).toHaveLength(1);
    expect(raised).toContain(open[0]!.id);
    expect(open[0]!.requestKey).toBe(`question:${id}:delivery`);
    // Still operate.ts's card question, asked a different way.
    expect(open[0]!.blockedAction).toBe(`Delivery for "${title}"`);
    expect(open[0]!.nextStep).toMatch(/Do not repeat that approach|comparable published cases/);
  });

  it('not within the day, not a test-first play, and not beyond the per-pass bound', async () => {
    const finished = new Date('2026-12-01T00:00:00.000Z');
    const fresh = await opening('Finished an hour ago');
    const freshNeed = await operateDeliveryQuestion(fresh, 'Finished an hour ago');
    await researchFinished(freshNeed, new Date(finished.getTime() + REASK_AFTER_MS));
    const play = await opening('Monthly blog posts nobody planned', ['PRODUCE_ARTICLE']);
    const playNeed = await operateDeliveryQuestion(play, 'Monthly blog posts nobody planned');
    await researchFinished(playNeed, finished);
    const stale: string[] = [];
    for (let i = 0; i < CARD_REASKS_PER_PASS + 1; i += 1) {
      const id = await opening(`Unplanned opening ${i}`);
      await researchFinished(await operateDeliveryQuestion(id, `Unplanned opening ${i}`), finished);
      stale.push(id);
    }
    const trace: string[] = [];
    await researchGoalPaths({ reading: reading([]), projectId, now: new Date(finished.getTime() + REASK_AFTER_MS + HOUR), dryRun: false, trace });
    expect((await deliveryNeeds(fresh, 'OPEN')).map((one) => one.id)).toEqual([freshNeed]);
    expect((await deliveryNeeds(play, 'OPEN')).map((one) => one.id)).toEqual([playNeed]);
    let reasked = 0;
    for (const id of stale) if ((await deliveryNeeds(id, 'WITHDRAWN')).length > 0) reasked += 1;
    expect(reasked).toBe(CARD_REASKS_PER_PASS);
  });
});
