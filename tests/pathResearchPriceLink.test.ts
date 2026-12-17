/**
 * ORIGINATED:UNMET_NEED:field-price: 82 openings held an open `price` question raised from the card (operate.ts,
 * FIELD:price, "Quote one price, read from what comparable work is published at") that the goal's path research never
 * saw. Path research asks the same OFFER_AND_PRICE link as `revenueRange`, and read only that field: an ended price
 * question was never counted as an attempt, so the link was asked again the same way (DIRECT) instead of moving to
 * another method, a price question still being researched was duplicated, and a recorded price never stopped the ask.
 *
 * And the deeper cause (review F1): the card's price question is settled only by `price_cents` (operate.ts filled-gap
 * pass), and a `revenueRange` answer fills that only on a route opening (validation.ts). So asking the range beside an
 * open price question unblocked nothing. While the card holds an open price question and no price, path research asks
 * that question itself, under its own key: its answer writes `price_cents` (answers.ts) and the card is released.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration, currentFragments, decideClaim, insertClaims, updateFragment } from '../server/repos/research.ts';
import { launchMission, linkMission, transitionMission } from '../server/repos/russellMissions.ts';
import { applyResearchAnswers } from '../server/services/cash/answers.ts';
import { questionKey } from '../server/services/cash/conditions.ts';
import type { Layer } from '../server/domain/types.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKind, getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { cardFact, recordCardFact } from '../server/repos/cashCardFacts.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { CORE_LINK_FIELDS } from '../server/domain/openingReadiness.ts';
import { PRICE_FROM_HELD_EVIDENCE_EVENT, RESEARCH_ATTEMPT_EVENT, SIBLING_FIELDS, askedField, linkFields, linkOfField, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
let layer: Layer;
const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.parse('2026-11-20T00:00:00.000Z');
const CARD_PRICE_TASK = 'Quote one price, read from what comparable work is published at. A missing supplier price is a research task, not a discount.';

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  layer = await fixture.layerByName('Discovery Logic');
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

/** A finished mission for the need's idea, whose fragment the gate accepted with these claims (as production lands one). */
async function researched(needId: string, claims: string[]): Promise<void> {
  const idea = await createCandidate({ projectId, title: `q ${needId}`, statement: 's' });
  await setNeedCandidate(needId, idea.id);
  const need = (await getDb().get<{ next_step: string }>('SELECT next_step FROM cash_needs WHERE id = ?', [needId]))!;
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: need.next_step });
  const orchestration = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: need.next_step, assignment: need.next_step, provider: 'WORKER', autoApprove: false });
  await createFragments([
    {
      orchestrationId: orchestration.id, projectId, layerId: layer.id, geography: 'the market', requiredEvidence: [{ id: 'lane', description: 'a published source', necessity: 'REQUIRED' }],
      acceptableSourceTypes: ['published pages'], excludedSourceTypes: [], completionCriteria: ['a passage'], minIndependentSources: 1, maxRepairs: 2, fragmentIndex: 0, fragmentKey: 'q', question: need.next_step, dependsOn: [], attempt: 1,
    },
  ] as unknown as Parameters<typeof createFragments>[0]);
  const [fragment] = await currentFragments(orchestration.id);
  await updateFragment(fragment!.id, { status: 'ACCEPTED', completedAt: new Date().toISOString(), blockedReason: null });
  const inserted = await insertClaims(
    claims.map((claim) => ({
      orchestrationId: orchestration.id, fragmentId: fragment!.id, passId: null, passKey: 'BROAD_SCAN' as const, claim, sourceUrl: 'https://example.test/rates', sourceTitle: 'Published rates', sourcePublisher: 'Org',
      sourceDate: '2026-11-01', evidenceExcerpt: claim, evidenceLocator: 'body', evidenceLane: 'lane', retrievedAt: null, confidence: 0.9, validationState: 'SOURCED' as const, validationDetail: null, sourced: true, claimType: 'SOURCED_FACT' as const, contentHash: `${needId}|${claim}`,
    })) as never,
  );
  for (const c of inserted) await decideClaim(c.id, { accepted: true });
  const { mission } = await launchMission({ projectId, layerId: layer.id, visibility: 'SHARED', objective: need.next_step, whyNow: 'w', idempotencyKey: `m:${orchestration.id}`, candidateId: idea.id });
  await linkMission({ missionId: mission.id, orchestrationId: orchestration.id });
  await transitionMission({ missionId: mission.id, from: 'PLANNED', to: 'RUNNING' });
  await transitionMission({ missionId: mission.id, from: 'RUNNING', to: 'DONE' });
}

const priceLinkNeeds = async (id: string) =>
  (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && (n.blockerKey === 'FIELD:price' || n.blockerKey === 'FIELD:revenueRange'));

const pass = (at: number, id: string) => researchGoalPaths({ reading: reading(id), projectId, now: new Date(at), dryRun: false });

describe('the card price question is the same OFFER_AND_PRICE link path research asks (field-price)', () => {
  it('declares price as the revenueRange sibling, and asks the card its own price question while it is open and unpriced', () => {
    expect(linkFields('revenueRange')).toEqual(['revenueRange', 'price']);
    expect(linkFields('payer')).toEqual(['payer']);
    expect(linkOfField('price')).toBe('OFFER_AND_PRICE');
    expect(askedField('revenueRange', { priceCents: null, priceQuestionOpen: true })).toBe('price');
    expect(askedField('revenueRange', { priceCents: null, priceQuestionOpen: false })).toBe('revenueRange');
    expect(askedField('revenueRange', { priceCents: 1_000, priceQuestionOpen: true })).toBe('revenueRange');
    expect(askedField('payer', { priceCents: null, priceQuestionOpen: true })).toBe('payer');
  });

  it('a sibling is declared only where openingReadiness reads both fields as one price group', () => {
    for (const [field, siblings] of Object.entries(SIBLING_FIELDS)) {
      for (const sibling of siblings) {
        const shared = Object.values(CORE_LINK_FIELDS).some((groups) => groups.some((g) => g.fields.includes(field) && g.fields.includes(sibling)));
        expect(shared, `${field} ↔ ${sibling}`).toBe(true);
      }
    }
  });

  it('the SIBLING_FIELDS comment does not claim answers.ts proposes a price from a revenueRange answer (F4)', () => {
    const source = readFileSync(new URL('../server/services/goals/pathResearch.ts', import.meta.url), 'utf8');
    const at = source.indexOf('export const SIBLING_FIELDS');
    const doc = source.slice(source.lastIndexOf('/**', at), at).replace(/\s*\n\s*\*\s?/g, ' ');
    expect(doc).not.toMatch(/revenueRange answer cites is what `answers\.ts` proposes/);
    // The price proposal reads `economics` and the buyer's signal; revenueRange is not one of its sources.
    const answers = readFileSync(new URL('../server/services/cash/answers.ts', import.meta.url), 'utf8');
    expect(answers).toContain("fact('economics')");
    expect(answers).not.toMatch(/fact\(['"]revenueRange['"]\)/);
  });

  it('reproduces the failure and releases the card: an ended card price question is re-asked by the next method, and its answer settles the price', async () => {
    const id = await opening('Commercial mechanical service contracts');
    const priceNeed = await cardPriceQuestion(id);
    await endedAt(priceNeed, t0);

    const raised = await pass(t0 + 2 * DAY, id);
    expect(raised).toHaveLength(1);
    const asked = (await priceLinkNeeds(id)).find((n) => n.id === raised[0])!;
    // The card's own question, under its own key: only its answer writes price_cents and settles the card.
    expect(asked.blockerKey).toBe('FIELD:price');
    expect(asked.requestKey).toBe(questionKey(id, 'price'));
    // Before the fix this was a fresh DIRECT ask: the ended price question was not an attempt on this link.
    expect(asked.nextStep).toMatch(/Do not repeat that approach/);
    const events = (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>);
    expect(events.at(-1)).toMatchObject({ needId: asked.id, field: 'price', link: 'OFFER_AND_PRICE', method: 'OTHER_SOURCES', tried: ['DIRECT'] });
    // The stale question is withdrawn, never resolved: nothing was established by it.
    expect((await priceLinkNeeds(id)).find((n) => n.id === priceNeed)!.state).toBe('WITHDRAWN');
    // No parallel revenueRange question that could never settle the card.
    expect((await priceLinkNeeds(id)).filter((n) => n.state === 'OPEN').map((n) => n.id)).toEqual([asked.id]);

    // A second pass on unchanged evidence raises nothing new.
    expect(await pass(t0 + 2 * DAY + 60_000, id)).toEqual([]);

    // The research lands as production lands it: the card's price is written and the question is settled.
    expect((await getOpportunity(id))!.priceCents).toBeNull();
    await researched(asked.id, ['Commercial building owners in the region pay $4,500 for an annual mechanical service contract.']);
    await applyResearchAnswers(projectId);
    expect((await getOpportunity(id))!.priceCents).toBe(450_000);
    expect((await priceLinkNeeds(id)).filter((n) => n.state === 'OPEN')).toHaveLength(0);
    expect((await priceLinkNeeds(id)).find((n) => n.id === asked.id)!.state).toBe('RESOLVED');
    // And nothing asks the link again once the card holds the price.
    expect(await pass(t0 + 3 * DAY, id)).toEqual([]);
  });

  it('a revenueRange answer on the card does not stand in for the price the card question waits on', async () => {
    const id = await opening('Shared services back-office work');
    const priceNeed = await cardPriceQuestion(id);
    await recordCardFact({ projectId, opportunityId: id, field: 'revenueRange', kind: 'EVIDENCE', value: 'Buyers publish $2,000 to $6,000 a month', claimId: `clm_range_${id}`, decidedBy: 'BRAIN' });
    // Unstarted, the card question is the one this link is asked by: it waits for its own research, and no second
    // question is raised beside it.
    expect(await pass(t0, id)).toEqual([]);
    expect((await priceLinkNeeds(id)).filter((n) => n.state === 'OPEN').map((n) => n.requestKey)).toEqual([questionKey(id, 'price')]);
    // Ended, it is re-asked: the range on the card is not the price, so the link is not "already established".
    // Before the fix the range read as established and the card's price question sat OPEN for ever.
    await endedAt(priceNeed, t0);
    const raised = await pass(t0 + 2 * DAY, id);
    expect(raised).toHaveLength(1);
    const asked = (await priceLinkNeeds(id)).find((n) => n.id === raised[0])!;
    expect(asked.requestKey).toBe(questionKey(id, 'price'));
    expect(asked.blockerKey).toBe('FIELD:price');
  });

  it('does not duplicate a card price question whose research is under way', async () => {
    const id = await opening('Bug bounty triage');
    const priceNeed = await cardPriceQuestion(id);
    const idea = await createCandidate({ projectId, title: 't', statement: 's' });
    await setNeedCandidate(priceNeed, idea.id);
    expect(await pass(t0, id)).toEqual([]);
  });

  it('without a card price question the link is still asked as revenueRange', async () => {
    const id = await opening('Puzzle submissions');
    const raised = await pass(t0, id);
    expect(raised).toHaveLength(1);
    expect((await priceLinkNeeds(id)).find((n) => n.id === raised[0])!.blockerKey).toBe('FIELD:revenueRange');
  });

  it('asks nothing when the card already holds a sourced price', async () => {
    const id = await opening('Children’s magazine poems');
    await recordCardFact({ projectId, opportunityId: id, field: 'price', kind: 'EVIDENCE', value: '$10 per poem', claimId: `clm_price_${id}`, decidedBy: 'BRAIN' });
    expect(await pass(t0, id)).toEqual([]);
    expect(await priceLinkNeeds(id)).toHaveLength(0);
  });

  /*
   * The class itself (ORIGINATED:UNMET_NEED:field-price): an opening held by the card's own open FIELD:price question
   * while the link already holds a published price as a sourced revenueRange. openingReadiness reads the link satisfied,
   * so nothing asks it again, and the question sat OPEN for ever with price_cents blank. The same question must be
   * answered — RESOLVED, not withdrawn and re-raised — and the opening released, through the evidence writer and the
   * purchase screen every research answer passes, without lowering any bar.
   */
  async function heldRange(id: string, claimId: string, text: string): Promise<void> {
    const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'range' });
    const orchestration = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: 'range', assignment: 'range', provider: 'WORKER', autoApprove: false });
    await getDb().run(
      `INSERT INTO research_claims (id, orchestration_id, pass_key, claim, source_url, confidence, contradiction_state, validation_state, sourced, derived, derived_from, accepted, content_hash, created_at)
       VALUES (?, ?, 'RESEARCH', ?, 'https://example.test/rates', 0.9, 'UNCHALLENGED', 'VALID', 1, 0, '[]', 1, ?, ?)`,
      [claimId, orchestration.id, text, `h_${claimId}`, new Date(t0).toISOString()],
    );
    await recordCardFact({ projectId, opportunityId: id, field: 'revenueRange', kind: 'EVIDENCE', value: text, claimId, decidedBy: 'BRAIN' });
  }

  it('answers the card’s own price question from a published price already held on the link, and releases the opening', async () => {
    const id = await opening('Commercial mechanical construction and service (DC, MD, VA)');
    const priceNeed = await cardPriceQuestion(id);
    await heldRange(id, 'clm_held_mech', 'Commercial building owners in the region pay $4,500 to $9,000 for an annual mechanical service contract.');
    expect((await getOpportunity(id))!.priceCents).toBeNull();

    expect(await pass(t0, id)).toEqual([]);

    const settled = (await priceLinkNeeds(id)).find((n) => n.id === priceNeed)!;
    expect(settled.state).toBe('RESOLVED');
    expect(settled.resolution).toMatch(/clm_held_mech/);
    expect((await priceLinkNeeds(id)).filter((n) => n.state === 'OPEN')).toEqual([]);
    // The lowest published figure, through the one money writer.
    expect((await getOpportunity(id))!.priceCents).toBe(450_000);
    expect(await cardFact(id, 'price')).toMatchObject({ kind: 'EVIDENCE', claimId: 'clm_held_mech', needId: priceNeed });
    expect((await cashEventsOfKind(id, PRICE_FROM_HELD_EVIDENCE_EVENT)).map((e) => e.detail)).toEqual([expect.objectContaining({ claimId: 'clm_held_mech', closedNeeds: [priceNeed] })]);
    // No research was raised for it, and a later pass changes nothing.
    expect(await pass(t0 + DAY, id)).toEqual([]);
    expect(await cashEventsOfKind(id, PRICE_FROM_HELD_EVIDENCE_EVENT)).toHaveLength(1);
  });

  it('never makes a bounty the price: the held claim must state a purchase', async () => {
    const id = await opening('GitHub bug bounty submissions');
    const priceNeed = await cardPriceQuestion(id);
    await heldRange(id, 'clm_held_bounty', 'GitHub pays security researchers a bounty of $617 to $30,000 for each valid vulnerability report.');
    await pass(t0, id);
    expect((await priceLinkNeeds(id)).find((n) => n.id === priceNeed)!.state).toBe('OPEN');
    expect((await getOpportunity(id))!.priceCents).toBeNull();
    expect(await cardFact(id, 'price')).toBeNull();
    expect(await cashEventsOfKind(id, PRICE_FROM_HELD_EVIDENCE_EVENT)).toHaveLength(0);
  });

  it('never settles the price from a held claim that was invalidated or states no figure', async () => {
    const stale = await opening('Shared services assessment');
    const staleNeed = await cardPriceQuestion(stale);
    await heldRange(stale, 'clm_held_stale', 'Mid-size firms pay $12,000 for a shared-services assessment.');
    await getDb().run(`UPDATE research_claims SET invalidation_met_at = ? WHERE id = 'clm_held_stale'`, [new Date(t0).toISOString()]);
    const vague = await opening('Puzzle submissions, rate negotiated');
    const vagueNeed = await cardPriceQuestion(vague);
    await heldRange(vague, 'clm_held_vague', 'Puzzle editors say rates are negotiated per piece and vary widely.');
    await pass(t0, stale);
    await pass(t0, vague);
    for (const [id, needId] of [[stale, staleNeed], [vague, vagueNeed]] as const) {
      expect((await priceLinkNeeds(id)).find((n) => n.id === needId)!.state).toBe('OPEN');
      expect((await getOpportunity(id))!.priceCents).toBeNull();
      expect(await cardFact(id, 'price')).toBeNull();
    }
  });
});
