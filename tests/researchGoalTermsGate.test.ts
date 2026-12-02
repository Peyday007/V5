/**
 * Instruction fidelity release 03 (both glass balls): research selection honours the goal terms it serves.
 *
 * The observed failure: a research question about an opening one goal excludes became work, because the launch only
 * refused when every live goal with a target excluded it, and the goal's own terms never reached the launch. Here the
 * goals that link an opening decide: excluded by every one of them → refused, recorded in the shared failure memory,
 * the question left open (not abandoned); served by any one → it proceeds; linked by none → shared discovery research,
 * which proceeds; terms that cannot be read → held. Synthetic rows on real Brain services: test evidence only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getNeed } from '../server/repos/cashPortfolio.ts';
import { createWorkstream, getWorkstream, linkWorkstream } from '../server/repos/register.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { startNeedWork } from '../server/services/cash/operate.ts';
import { goalTermsRefusal } from '../server/services/research/researchOperation.ts';
import * as planning from '../server/services/planning/sessionPlanning.ts';
import * as gate from '../server/services/intent/gate.ts';

let projectId = '';
let userId = '';
let cashModeId = '';

beforeEach(async () => {
  vi.restoreAllMocks();
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `gt-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Find fast cash with little capital.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
  gate.forgetIntentCache();
});

async function goal(title: string, intent: string, target = true, metric = 'SETTLED_CASH'): Promise<string> {
  const g = await createWorkstream({ projectId, title, intent, purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  if (target) expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric, amountCents: 500_000, currency: 'USD', projectId, now: new Date(Date.now() - 60_000) })).ok).toBe(true);
  return g.id;
}

async function opening(title: string): Promise<string> {
  return (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'SERVICE' as never, currency: 'USD', sourceClaimId: null, source: 'INDEX_SCREEN' })).id;
}

async function link(goalId: string, opportunityId: string): Promise<void> {
  await linkWorkstream({ workstreamId: goalId, kind: 'OPPORTUNITY', ref: opportunityId, relation: 'SOURCE', label: 'test', detail: {}, recordedBy: 'BRAIN', recordedByUserId: null });
}

describe('research selection honours the goal terms it serves (instruction fidelity release 03)', () => {
  it('refuses an opening every serving goal excludes, lets one any goal serves proceed, and leaves shared discovery alone', async () => {
    const excluding = await goal('Cash without marketplaces', 'Collect $5,000 in customer payments. No Upwork or Fiverr bidding.');
    // A second goal with no money target (one live money goal per ledger): the old launch rule skipped such goals.
    const open = await goal('Any cash', 'Find any lawful way to earn.', false);
    const gig = await opening('Upwork proposal-writing gigs for agencies');
    await link(excluding, gig);
    const only = await getOpportunity(gig);
    const refused = await goalTermsRefusal(only);
    expect(refused).toMatchObject({ kind: 'EXCLUDED', goals: [excluding] });
    expect(refused!.reason).toMatch(/GOAL_EXCLUSION/);

    // Another goal relies on the same opening and does not exclude it: its research serves that goal, so it proceeds.
    await link(open, gig);
    expect(await goalTermsRefusal(only)).toBeNull();

    // Linked by no goal: shared discovery research, governed by the research objective, not by one goal's terms.
    expect(await goalTermsRefusal(await getOpportunity(await opening('Upwork-sourced bookkeeping leads')))).toBeNull();
  }, 120_000);

  it('a launch refused for a goal\'s terms leaves the question open and reaches the shared failure memory; unreadable terms hold it', async () => {
    const excluding = await goal('Cash without marketplaces', 'Collect $5,000 in customer payments. No Upwork or Fiverr bidding.');
    // The observed failure: another live goal that does not exclude marketplaces made the old all-goals rule pass, so a
    // question about an opening only the excluding goal relies on became work.
    await goal('Any collected cash', 'Collect $5,000 any lawful way.', true, 'COLLECTED_CASH');
    const gig = await opening('Fiverr logo packages for restaurants');
    await link(excluding, gig);
    const raised = await raiseNeed({ projectId, opportunityId: gig, actorRef: 'BRAIN', blockedAction: 'The path to money', whyItMatters: 'w', recommendedPath: 'Find the price buyers pay.', setupEffort: 'One bounded look.', nextStep: 'Find the price buyers pay.', completionCondition: 'The price is recorded on this card.', blocksState: 'EXECUTING', requestKey: `question:${gig}:price`, blockerKey: null as never });
    expect(raised.ok).toBe(true);
    const need = raised.ok ? raised.value : null!;
    const work = await startNeedWork(need, 'RESEARCH');
    expect(work).toMatchObject({ kind: 'REFUSED' });
    expect((work as { reason: string }).reason).toMatch(/outside the goals it serves/);
    // Not abandoned: the question stays open, so a corrected goal or opening launches it later.
    expect((await getNeed(need.id))?.state).toBe('OPEN');
    const fm = await (await import('../server/repos/failureMemory.ts')).listFailureEvents({ goalId: excluding, limit: 50 });
    expect(fm.some((e) => /GOAL_TERMS_EXCLUDE/.test(JSON.stringify(e)))).toBe(true);

    // The goal's terms cannot be read: compliance cannot be established, so the launch is held with the reason.
    vi.spyOn(planning, 'storedTerms').mockRejectedValue(new Error('database is locked'));
    const held = await goalTermsRefusal(await getOpportunity(gig));
    expect(held).toMatchObject({ kind: 'HELD' });
    expect(held!.reason).toMatch(/database is locked/);
  }, 120_000);

  it('a goal with no money target keeps the spending limits its words state (release 04 production evaluation)', async () => {
    // Observed on production 2026-12-02: "a starter plan ... using no more than $300 before the first client pays"
    // stored no limit, so its planning was held to none. Permanent regression case.
    const g = await goal('Grant-writing starter plan', 'Produce a starter plan to get a first paying client for remote grant-writing support for small nonprofits, using no more than $300 before the first client pays and no physical work by the owner.', false);
    const terms = await planning.storedTerms(g);
    expect(terms).toMatchObject({ targetCents: null, capitalBeforeProofCents: 30_000, ownerPhysicalWork: 'FORBIDDEN' });
    // Nothing the words do not state is filled in.
    expect(terms.capitalCeilingCents).toBeNull();
  }, 120_000);
});

async function getOpportunity(id: string) {
  const { getOpportunity: read } = await import('../server/repos/cashPortfolio.ts');
  return (await read(id))!;
}
