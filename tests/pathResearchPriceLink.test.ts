/**
 * ORIGINATED:UNMET_NEED:field-price: 82 openings held an open `price` question raised from the card (operate.ts,
 * FIELD:price, "Quote one price, read from what comparable work is published at") that the goal's path research never
 * saw. Path research asks the same OFFER_AND_PRICE link as `revenueRange`, and read only that field: an ended price
 * question was never counted as an attempt, so the link was asked again the same way (DIRECT) instead of moving to
 * another method, a price question still being researched was duplicated, and a recorded price never stopped the ask.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKind, getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { CORE_LINK_FIELDS } from '../server/domain/openingReadiness.ts';
import { RESEARCH_ATTEMPT_EVENT, SIBLING_FIELDS, linkFields, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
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
});
