/**
 * ORIGINATED:UNMET_NEED:field-price: 82 openings held an open `price` question raised from the card (operate.ts,
 * FIELD:price, "Quote one price, read from what comparable work is published at") that the goal's path research never
 * saw. Path research asks the same OFFER_AND_PRICE link as `revenueRange`, and read only that field: an ended price
 * question was never counted as an attempt, so the link was asked again the same way (DIRECT) instead of moving to
 * another method, a price question still being researched was duplicated, and a recorded price never stopped the ask.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKind, getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { cardFact, recordCardFact } from '../server/repos/cashCardFacts.ts';
import { closeNeed, raiseNeed } from '../server/services/cash/needs.ts';
import { writeEvidenceAnswer } from '../server/services/cash/answers.ts';
import { createOrchestration, getClaim } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { RESEARCH_ATTEMPT_EVENT, linkFields, researchGoalPaths, settleSiblingQuestions, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.parse('2026-11-20T00:00:00.000Z');
const CARD_PRICE_TASK = 'Quote one price, read from what comparable work is published at. A missing supplier price is a research task, not a discount.';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `price-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function opening(title: string): Promise<string> {
  return (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' })).id;
}

function reading(id: string): PathResearchReading {
  const one: ConsideredOpening = { opportunityId: id, title: `Opening ${id}`, modelled: true, missing: ['OFFER_AND_PRICE'], supportedReach: 10_000, potentialReach: 10_000, competitiveAward: false, volumeEstablished: true, paysOnce: false, stage: 'A_THEORETICAL' };
  return { considered: [one], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
}

/** The card's own price question, exactly as operate.ts raises it. */
async function cardPriceQuestion(id: string): Promise<string> {
  const need = await raiseNeed({
    projectId,
    opportunityId: id,
    actorRef: 'BRAIN',
    blockedAction: `Price for "Opening ${id}"`,
    whyItMatters: 'This card cannot be tested without it.',
    recommendedPath: CARD_PRICE_TASK,
    setupEffort: 'One bounded look.',
    nextStep: CARD_PRICE_TASK,
    completionCondition: 'The price is recorded on this card.',
    blocksState: 'EXECUTING',
    requestKey: `question:${id}:price`,
    blockerKey: parseBlockerKey('FIELD:price'),
  });
  if (!need.ok) throw new Error(need.reason);
  return need.value.id;
}

/** The need's research is turned away at `at`, with nothing found. */
async function endedAt(needId: string, at: number): Promise<void> {
  const idea = await createCandidate({ projectId, title: 't', statement: 's' });
  await setNeedCandidate(needId, idea.id);
  await getDb().run(`UPDATE russell_candidates SET state = 'PARKED', updated_at = ? WHERE id = ?`, [new Date(at).toISOString(), idea.id]);
}

const priceLinkNeeds = async (id: string) =>
  (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && (n.blockerKey === 'FIELD:price' || n.blockerKey === 'FIELD:revenueRange'));

const pass = (at: number, id: string) => researchGoalPaths({ reading: reading(id), projectId, now: new Date(at), dryRun: false });

describe('the card price question is the same OFFER_AND_PRICE link path research asks (field-price)', () => {
  it('declares price as the revenueRange sibling', () => {
    expect(linkFields('revenueRange')).toEqual(['revenueRange', 'price']);
    expect(linkFields('payer')).toEqual(['payer']);
  });

  it('reproduces the failure: an ended card price question advances the method instead of being asked the same way again', async () => {
    const id = await opening('Commercial mechanical service contracts');
    const priceNeed = await cardPriceQuestion(id);
    await endedAt(priceNeed, t0);

    const raised = await pass(t0 + 2 * DAY, id);
    expect(raised).toHaveLength(1);
    const asked = (await priceLinkNeeds(id)).find((n) => n.id === raised[0])!;
    expect(asked.blockerKey).toBe('FIELD:revenueRange');
    // Before the fix this was a fresh DIRECT ask: the ended price question was not an attempt on this link.
    expect(asked.nextStep).toMatch(/Do not repeat that approach/);
    const events = (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>);
    expect(events.at(-1)).toMatchObject({ needId: asked.id, field: 'revenueRange', link: 'OFFER_AND_PRICE', method: 'OTHER_SOURCES', tried: ['DIRECT'] });
    // The card's own question is left to the card: its answer settles it, nothing here withdraws it.
    expect((await priceLinkNeeds(id)).find((n) => n.id === priceNeed)!.state).toBe('OPEN');

    // A second pass on unchanged evidence raises nothing new.
    expect(await pass(t0 + 2 * DAY + 60_000, id)).toEqual([]);
    expect((await priceLinkNeeds(id)).filter((n) => n.state === 'OPEN')).toHaveLength(2);
  });

  it('does not duplicate a card price question whose research is under way', async () => {
    const id = await opening('Bug bounty triage');
    const priceNeed = await cardPriceQuestion(id);
    const idea = await createCandidate({ projectId, title: 't', statement: 's' });
    await setNeedCandidate(priceNeed, idea.id);
    expect(await pass(t0, id)).toEqual([]);
  });

  it('a card price question nobody started does not hold the link', async () => {
    const id = await opening('Puzzle submissions');
    await cardPriceQuestion(id);
    const raised = await pass(t0, id);
    expect(raised).toHaveLength(1);
  });

  it('asks nothing when the card already holds a sourced price', async () => {
    const id = await opening('Children’s magazine poems');
    await recordCardFact({ projectId, opportunityId: id, field: 'price', kind: 'EVIDENCE', value: '$10 per poem', claimId: `clm_price_${id}`, decidedBy: 'BRAIN' });
    expect(await pass(t0, id)).toEqual([]);
    expect(await priceLinkNeeds(id)).toHaveLength(0);
  });

  /*
   * The failure class itself: the opening is held by its card price question until that question is answered. Path
   * research asks the link as revenueRange and its answer lands on revenueRange alone (`applyResearchAnswers` resolves
   * the need it was asked by); before the fix the card's FIELD:price question stayed OPEN beside the answered link with
   * price_cents blank, so the opening never left EXECUTING's blockers.
   */
  async function answerRevenueRange(id: string, needId: string, claimId: string, text: string, at: number): Promise<void> {
    const layerId = (await getDb().get<{ id: string }>('SELECT id FROM layers WHERE project_id = ? LIMIT 1', [projectId]))!.id;
    const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'price' });
    const research = await createOrchestration({ projectId, layerId, runId: run.id, title: 'price', assignment: 'price', provider: 'WORKER', autoApprove: false });
    await getDb().run(
      `INSERT INTO research_claims (id, orchestration_id, pass_key, claim, source_url, confidence, contradiction_state, validation_state, sourced, derived, derived_from, accepted, content_hash, created_at)
       VALUES (?, ?, 'RESEARCH', ?, 'https://example.test/rates', 0.9, 'UNCHALLENGED', 'VALID', 1, 0, '[]', 1, ?, ?)`,
      [claimId, research.id, text, `h_${claimId}`, new Date(at).toISOString()],
    );
    // Exactly what `applyOne` does with a gated answer to the revenueRange question.
    const opportunity = (await getOpportunity(id))!;
    expect(await writeEvidenceAnswer({ opportunity, field: 'revenueRange', claim: (await getClaim(claimId))!, needId })).toBe(true);
    expect((await closeNeed({ needId, to: 'RESOLVED', resolution: 'Established by research.', actorUserId: 'BRAIN', verifiedBy: 'BRAIN_READ_THE_ROW' })).ok).toBe(true);
  }

  it('reproduces the class: the revenueRange answer answers the card price question and releases the opening', async () => {
    const id = await opening('Commercial mechanical service contracts (DC, MD, VA)');
    const priceNeed = await cardPriceQuestion(id);
    await endedAt(priceNeed, t0);
    const [asked] = await pass(t0 + 2 * DAY, id);
    expect(asked).toBeDefined();

    await answerRevenueRange(id, asked!, 'clm_mech_rate', 'Commercial building owners in the region pay $4,500 to $9,000 for an annual mechanical service contract.', t0 + 3 * DAY);
    // Before the fix: the link was answered and the card's price question still held the opening, price unknown.
    expect(await pass(t0 + 4 * DAY, id)).toEqual([]);

    const held = (await priceLinkNeeds(id)).filter((n) => n.state === 'OPEN');
    expect(held).toEqual([]);
    const settled = (await priceLinkNeeds(id)).find((n) => n.id === priceNeed)!;
    expect(settled.state).toBe('RESOLVED');
    expect(settled.resolution).toMatch(/revenueRange research/);
    // The low end of the published range, through the same money writer every research answer uses.
    expect((await getOpportunity(id))!.priceCents).toBe(450_000);
    expect(await cardFact(id, 'price')).toMatchObject({ kind: 'EVIDENCE', claimId: 'clm_mech_rate', needId: priceNeed });
    // Settled once: a later pass finds nothing to settle and asks nothing.
    expect(await settleSiblingQuestions(projectId, id)).toEqual([]);
    expect(await pass(t0 + 5 * DAY, id)).toEqual([]);
  });

  it('keeps the price question open when the answer states no purchase figure — no bar is lowered', async () => {
    const id = await opening('Puzzle submissions without a stated rate');
    const priceNeed = await cardPriceQuestion(id);
    await endedAt(priceNeed, t0);
    const [asked] = await pass(t0 + 2 * DAY, id);
    await answerRevenueRange(id, asked!, 'clm_no_figure', 'Puzzle editors say rates are negotiated per piece and vary widely.', t0 + 3 * DAY);
    await pass(t0 + 4 * DAY, id);
    expect((await priceLinkNeeds(id)).find((n) => n.id === priceNeed)!.state).toBe('OPEN');
    expect((await getOpportunity(id))!.priceCents).toBeNull();
    expect(await cardFact(id, 'price')).toBeNull();
  });

  it('never settles the price from an invalidated answer', async () => {
    const id = await opening('Shared services consolidation');
    const priceNeed = await cardPriceQuestion(id);
    await endedAt(priceNeed, t0);
    const [asked] = await pass(t0 + 2 * DAY, id);
    await answerRevenueRange(id, asked!, 'clm_stale', 'Mid-size firms pay $12,000 for a shared-services assessment.', t0 + 3 * DAY);
    await getDb().run(`UPDATE research_claims SET invalidation_met_at = ? WHERE id = 'clm_stale'`, [new Date(t0 + 3 * DAY).toISOString()]);
    expect(await settleSiblingQuestions(projectId, id)).toEqual([]);
    expect((await priceLinkNeeds(id)).find((n) => n.id === priceNeed)!.state).toBe('OPEN');
    expect((await getOpportunity(id))!.priceCents).toBeNull();
  });
});
