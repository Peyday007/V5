/**
 * ORIGINATED:UNMET_NEED:payer-for-v — reverted.
 *
 * Merge 6e96597 withheld the payer question from signals whose fact read as a
 * supplier's price or a resale quote, and wrote a payer a source claim stated
 * outright. Failures that required owner intervention regressed (Poisson rate
 * z = 2.56), so it was reverted: the gap pass asks every signal its payer
 * again, and nothing is withheld, recorded as skipped or withdrawn on that
 * ground. The buyer-spend case below held before and after the change.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { listNeeds } from '../server/repos/cashPortfolio.ts';
import { cashEventsOfKindInProject } from '../server/repos/cashMode.ts';
import { capture } from '../server/services/cash/opportunities.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { questionKey } from '../server/services/cash/conditions.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { reconcileDiscoverableGaps } from '../server/services/cash/operate.ts';
import { QUESTION_SKIPPED_EVENT } from '../server/services/cash/screenMetrics.ts';

const ADOBE =
  'Adobe Stock publishes a standard-license image subscription price of $29.99/month for 10 Stock credits (images, vectors, music, templates use one credit each)';
const TCG =
  'As of the most recent tracked sale on September 17, 2026 (via TCGPlayer), the Prismatic Evolutions Elite Trainer Box traded at $145 (current market)';
const COPART =
  "Preferred Auto Brokers (PAB), whose registration terms are published on Copart's own site, charges buyers who register through it a $195.00 annual registration fee";
const STUBHUB =
  'As of April 9, 2026 at 4pm PT, StubHub listed Coachella 2026 Weekend 1 resale tickets at $2,905 for general admission and $5,061 for VIP — a specific listing';
// Review round 1 (F1): buyer-side spend facts that merely carry a billing cadence.
const BUYER_SPEND_FACTS = [
  'Acme Dental pays $4,000 per month to an outside agency for appointment-reminder calls',
  'Shopify merchants spend $500/month on product photography retouching',
  'The City of Austin budgets $12,000 per month for translation services',
  'Regional law firms outsource document review at $3,000/mo per matter',
];
const GITHUB =
  "GitHub is the payer; its bug bounty is run through HackerOne (hackerone.com/github). The program's own site says 'If you have found a vulnerability, submit it'";

let projectId = '';
let userId = '';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (
    await createUser({
      email: `payer-${Math.random().toString(36).slice(2, 10)}@example.test`,
      displayName: 'Owner',
      password: 'correct horse battery staple',
    })
  ).id;
  expect(
    (await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash.' })).ok,
  ).toBe(true);
});

async function signal(title: string) {
  const captured = await capture({
    projectId,
    actorRef: userId,
    ownerUserId: userId,
    title,
    mechanism: 'EXPLICIT_PAID_REQUEST',
    currency: 'USD',
  });
  if (!captured.ok) throw new Error(captured.reason);
  return captured.value;
}

describe('the signal gap pass, with the payer-for-v rule reverted', () => {
  it('asks every signal its payer again, supplier prices and resale quotes included, and skips nothing', async () => {
    const ids = [ADOBE, TCG, COPART, STUBHUB, GITHUB];
    const opened = [];
    for (const title of ids) opened.push((await signal(title)).id);
    const gaps = await reconcileDiscoverableGaps(projectId);
    expect(gaps.filter((one) => one.field === 'payer').map((one) => one.opportunityId).sort()).toEqual([...opened].sort());
    const skipped = await cashEventsOfKindInProject(projectId, QUESTION_SKIPPED_EVENT);
    expect(skipped.filter((event) => (event.detail as { field: string }).field === 'payer')).toEqual([]);
  });

  it('leaves a payer question already open on a supplier-price signal open, and withdraws nothing', async () => {
    const adobe = await signal(ADOBE);
    const key = questionKey(adobe.id, 'payer');
    const raised = await raiseNeed({
      projectId,
      opportunityId: adobe.id,
      actorRef: 'BRAIN',
      blockedAction: `Payer for "${adobe.title}"`,
      whyItMatters: 'Raised before the change.',
      recommendedPath: 'Name the person or role who can approve payment.',
      setupEffort: 'One bounded look.',
      nextStep: 'Name the person or role who can approve payment.',
      completionCondition: 'The payer is recorded on this card.',
      blocksState: 'EXECUTING',
      requestKey: key,
      blockerKey: parseBlockerKey('FIELD:payer'),
    });
    expect(raised.ok).toBe(true);
    await reconcileDiscoverableGaps(projectId);
    expect(await listNeeds({ projectId, states: ['WITHDRAWN'] })).toEqual([]);
    expect((await listNeeds({ projectId, states: ['OPEN'] })).some((one) => one.requestKey === key)).toBe(true);
  });

  it('asks a buyer-spend signal its payer and leaves its open payer question open', async () => {
    const spend = await signal(BUYER_SPEND_FACTS[0]!);
    const key = questionKey(spend.id, 'payer');
    const fresh = await reconcileDiscoverableGaps(projectId);
    expect(fresh.filter((one) => one.field === 'payer').map((one) => one.opportunityId)).toEqual([spend.id]);

    await reconcileDiscoverableGaps(projectId);
    expect((await listNeeds({ projectId, states: ['OPEN'] })).some((one) => one.requestKey === key)).toBe(true);
    expect(await listNeeds({ projectId, states: ['WITHDRAWN'] })).toEqual([]);
    const skipped = await cashEventsOfKindInProject(projectId, QUESTION_SKIPPED_EVENT);
    expect(skipped.filter((event) => event.opportunityId === spend.id)).toEqual([]);
  });
});
