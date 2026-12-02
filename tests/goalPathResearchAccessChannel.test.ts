/**
 * ORIGINATED:UNMET_NEED:field-access — 208 openings blocked on one open "Access for …" need.
 *
 * Most of them were a posted request: a federal prize or challenge, a jobs page, a market's published submission
 * specs. The `access` question asked research only for a directory of buyers, which a posted request does not have —
 * the request is the buyer reaching out — so the research answered nothing, and every re-asking turned to "other kinds
 * of source" for the same directory. For a posted request the channel is its own submission route, and what decides
 * access is who may submit (GSA's prize toolkit: eligibility, not a data channel; Challenge.gov sunset 2026-03-30, each
 * challenge now on its sponsor's own site).
 *
 * The first test drives the real pass over a real opening row and reads the need it raises; the second reads the
 * re-asking method the pass uses after a failed mission.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, listNeeds } from '../server/repos/cashPortfolio.ts';
import { getDb } from '../server/db/database.ts';
import { differentMethod, ELIGIBILITY_IS_THE_ANSWER, researchGoalPaths } from '../server/services/goals/pathResearch.ts';
import type { PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
const now = new Date();

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `access-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

const CHALLENGE =
  'Paid task: federal government-sponsored prize/challenge competitions listed on Challenge.gov that request a specific deliverable or work product';

function reading(openings: ConsideredOpening[]): PathResearchReading {
  return { considered: openings, target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
}

describe('field-access: a posted request is asked for its own submission route and who may submit', () => {
  it('reproduces the failure class: the access question on a prize/challenge opening asks for its submission route, deadline, format and eligibility', async () => {
    const id = (
      await createOpportunity({
        projectId,
        cashModeId,
        ownerUserId: userId,
        title: CHALLENGE,
        mechanism: 'PRODUCTIZED_SERVICE',
        currency: 'USD',
        sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`,
        opportunitySignal: 'RECURRING_OUTSOURCED_WORK',
      })
    ).id;
    const opening: ConsideredOpening = {
      opportunityId: id,
      title: CHALLENGE,
      modelled: true,
      missing: ['REACHABLE_BUYER'],
      supportedReach: 10_000,
      potentialReach: 10_000,
      competitiveAward: false,
      volumeEstablished: true,
      paysOnce: false,
      stage: 'A_THEORETICAL',
    };
    await researchGoalPaths({ reading: reading([opening]), projectId, now });
    const access = (await listNeeds({ projectId, states: ['OPEN'] })).find((one) => one.requestKey === `question:${id}:access`);
    expect(access).toBeDefined();
    expect(access!.blockerKey).toBe('FIELD:access');
    // Before the change it asked only for "a directory, register, marketplace category, association list…".
    expect(access!.nextStep).toMatch(/posted request/);
    expect(access!.nextStep).toMatch(/own submission or application route/);
    expect(access!.nextStep).toMatch(/deadline and the submission format/);
    expect(access!.nextStep).toMatch(/eligibility conditions that decide who\s+may submit/);
    // Who may submit is asked as the published conditions; this seller's own standing is not researched (see the last test).
    expect(access!.nextStep).toContain(ELIGIBILITY_IS_THE_ANSWER);
    expect(access!.nextStep).toMatch(/sponsor’s\s+own rules page/);
    // The directory branch stays for buyers who did not post a request.
    expect(access!.nextStep).toMatch(/directory, register, marketplace/);
    // Research, not a person: the need is raised by Brain and asks nothing of the owner.
    expect(access!.nextStep).not.toMatch(/\bask the owner\b|\byou\b/i);
  });

  it('a re-asked access question turns to the request’s own rules and submission page, never another directory search', () => {
    const ask = 'Find the published channel …';
    const why = 'No directory of challenge sponsors was found.';
    const again = differentMethod(ask, 2, why, 'access');
    expect(again).toMatch(/Do not search for a directory of buyers again/);
    expect(again).toMatch(/rules,\s+submission or application page/);
    expect(again).toMatch(/sponsor’s or publisher’s own site/);
    expect(again).toMatch(/eligibility conditions/);
    expect(again).toContain(why);
    // Every other field keeps the method it had, so nothing else changes how it is re-asked.
    expect(differentMethod(ask, 2, why, 'payer')).toBe(differentMethod(ask, 2, why));
    expect(differentMethod(ask, 3, why)).toMatch(/closest comparable published cases/);
  });

  it('the third asking of an access question is not a repeat of the second', () => {
    const ask = 'Find the published channel …';
    const why = 'No route was published on the sponsor site.';
    const second = differentMethod(ask, 2, why, 'access');
    const third = differentMethod(ask, 3, why, 'access');
    expect(third).not.toBe(second);
    expect(third).toMatch(/closest comparable published cases/);
    expect(third).toMatch(/reached or entered them/);
    expect(third).not.toMatch(/Do not search for a directory of buyers again/);
    expect(third).toContain(why);
    expect(third).not.toMatch(/\bask the owner\b|\byou\b/i);
  });

  it('a re-asked access question on an opening that is not a posted request still looks for a reachable channel', async () => {
    /*
     * Reviewer finding (round 2): the re-asking forbade the directory search unconditionally and sent research to "the
     * posted request's own rules", which a market statistic or a buyer population does not have — most of the recorded
     * field-access failures are of that kind ("Market: United States residential solar PV…", "…Japanese anime production
     * companies outsource…"). The pass is driven over such an opening, and its need is re-asked the way the pass re-asks.
     */
    const MARKET = 'Market: United States residential solar PV (Solarize programs, Oregon, Massachusetts, Connecticut). Solarize campaigns are pooled purchases by households';
    const id = (
      await createOpportunity({
        projectId,
        cashModeId,
        ownerUserId: userId,
        title: MARKET,
        mechanism: 'PRODUCTIZED_SERVICE',
        currency: 'USD',
        sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`,
        opportunitySignal: 'RECURRING_OUTSOURCED_WORK',
      })
    ).id;
    const opening: ConsideredOpening = {
      opportunityId: id,
      title: MARKET,
      modelled: true,
      missing: ['REACHABLE_BUYER'],
      supportedReach: 10_000,
      potentialReach: 10_000,
      competitiveAward: false,
      volumeEstablished: true,
      paysOnce: false,
      stage: 'A_THEORETICAL',
    };
    await researchGoalPaths({ reading: reading([opening]), projectId, now });
    const access = (await listNeeds({ projectId, states: ['OPEN'] })).find((one) => one.requestKey === `question:${id}:access`);
    expect(access).toBeDefined();
    const why = 'No directory of Solarize program buyers was found.';
    const again = differentMethod(access!.nextStep, 2, why, 'access');
    // The prohibition on another directory search binds a posted request only…
    expect(again).toMatch(/If this opening is itself a posted request[^:]*: Do not search for a directory of buyers again/);
    // …and an opening that posted no request is still sent to find a reachable channel, in other kinds of source than before.
    expect(again).toMatch(/Otherwise, when no request was posted, do not repeat that approach: look for a reachable channel in other kinds of source/);
    expect(again).toMatch(/procurement, supplier, vendor-registration or contact pages/);
    expect(again).toMatch(/association member lists/);
    expect(again).toMatch(/how many buyers it reaches and what acquiring each buyer through it costs/);
    expect(again).toContain(why);
    expect(again).not.toMatch(/\bask the owner\b|\byou\b/i);
    // The third asking is still the comparable-cases method, distinct from the second, for both kinds of opening.
    const third = differentMethod(access!.nextStep, 3, why, 'access');
    expect(third).not.toBe(again);
    expect(third).toMatch(/comparable requests or\s+buyers of this kind/);
  });

  it('attempt 2 was REVERTED on owner interventions: eligibility is recorded as a research answer, never a fact asked of the owner', async () => {
    /*
     * The revert's measure is Needs-You requests plus packets settled NEEDS_HUMAN. Asking research to judge "when a
     * seller like this one is not eligible" asked it for this company's own citizenship, incorporation or accreditation —
     * which no source publishes and only a person establishes (§42) — so the required answer could not be met from
     * sources and the packet parked on a person. Every asking now names the published conditions, exclusions included,
     * as the complete answer and rules the seller's standing out of the question.
     */
    const id = (
      await createOpportunity({
        projectId,
        cashModeId,
        ownerUserId: userId,
        title: CHALLENGE,
        mechanism: 'PRODUCTIZED_SERVICE',
        currency: 'USD',
        sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`,
        opportunitySignal: 'RECURRING_OUTSOURCED_WORK',
      })
    ).id;
    const opening: ConsideredOpening = {
      opportunityId: id,
      title: CHALLENGE,
      modelled: true,
      missing: ['REACHABLE_BUYER'],
      supportedReach: 10_000,
      potentialReach: 10_000,
      competitiveAward: false,
      volumeEstablished: true,
      paysOnce: false,
      stage: 'A_THEORETICAL',
    };
    await researchGoalPaths({ reading: reading([opening]), projectId, now });
    const access = (await listNeeds({ projectId, states: ['OPEN'] })).find((one) => one.requestKey === `question:${id}:access`);
    expect(access).toBeDefined();
    const why = 'No route was found.';
    const asks = [access!.nextStep, differentMethod(access!.nextStep, 2, why, 'access'), differentMethod(access!.nextStep, 3, why, 'access')];
    for (const ask of asks) {
      // No asking puts a question about this seller's own standing to research…
      expect(ask).not.toMatch(/seller(s)? like this one/);
      expect(ask).toContain(ELIGIBILITY_IS_THE_ANSWER);
      // …a published exclusion is itself the answer…
      expect(ask).toMatch(/including any that exclude some sellers, are themselves the answer and complete it/);
      expect(ask).toMatch(/whether this seller meets them is not part of this question/);
      // …and an unmet or unknown condition never stops the research or becomes a question for a person.
      expect(ask).toMatch(/never a reason to stop,\s+leave the answer incomplete or ask a person/);
      expect(ask).not.toMatch(/\bask the owner\b|\byou\b/i);
    }
    // The third asking still turns to comparable cases, so the change does not collapse it into the second.
    expect(asks[2]).toMatch(/closest comparable published cases/);
    // The need is a research field, not a person's: its blocker is the field, and the pass opened no Needs-You request.
    expect(access!.blockerKey).toBe('FIELD:access');
    const asked = await getDb().get<{ n: number | string }>('SELECT COUNT(*) AS n FROM russell_human_requests WHERE project_id = ?', [projectId]);
    expect(Number(asked?.n ?? 0)).toBe(0);
  });
});
