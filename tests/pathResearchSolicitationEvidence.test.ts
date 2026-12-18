/**
 * ORIGINATED:UNMET_NEED:field-buyingevidence — 57 openings (federal prize/challenge competitions on challenge.gov,
 * SAM.gov contract opportunities, state bid notices among them) sat on one open need: a dated sign that the buyer wants
 * it now. The CURRENT_DEMAND question sent research to forums and job boards, and its third asking answered "from the
 * closest comparable published cases" — a comparable is never a current request, so the evidence gate could never take
 * it. The buyer's own published notice is the dated buying evidence: the question now names it first, with everything
 * a usable notice carries, and the third asking queries the official registries instead of comparables.
 *
 * These drive the real pass over real opening rows and assert the needs it raises.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { capture } from '../server/services/cash/opportunities.ts';
import { reconcileDiscoverableGaps } from '../server/services/cash/operate.ts';
import { evidenceCard } from '../server/services/cash/card.ts';
import { writeEvidenceAnswerOrWhy } from '../server/services/cash/answers.ts';
import type { ResearchClaim } from '../server/domain/types.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { launchMission } from '../server/repos/russellMissions.ts';
import { differentMethod, nextApproach, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.parse('2026-12-01T00:00:00.000Z');
const PRIZE = 'Paid task: federal government-sponsored prize/challenge competitions listed on Challenge.gov that request a specific deliverable';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `notice-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function opening(title: string): Promise<string> {
  return (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' })).id;
}

function reading(id: string): PathResearchReading {
  const one: ConsideredOpening = { opportunityId: id, title: PRIZE, modelled: true, missing: ['CURRENT_DEMAND'], supportedReach: 10_000, potentialReach: 10_000, competitiveAward: false, volumeEstablished: true, paysOnce: false, stage: 'A_THEORETICAL' };
  return { considered: [one], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
}

const demandNeeds = async (id: string) => (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && n.requestKey === `question:${id}:buyingEvidence`);

/** The need's research is turned away at `at`, with nothing found. */
async function endedAt(needId: string, at: number): Promise<void> {
  const idea = await createCandidate({ projectId, title: 't', statement: 's' });
  await setNeedCandidate(needId, idea.id);
  await getDb().run(`UPDATE russell_candidates SET state = 'PARKED', updated_at = ? WHERE id = ?`, [new Date(at).toISOString(), idea.id]);
}

/** The need's research ran and ended in `state` at `at` (NEEDS_HUMAN: parked on a person, a Needs-You request). */
async function missionEnded(needId: string, at: number, state: 'NEEDS_HUMAN' | 'FAILED'): Promise<void> {
  const idea = await createCandidate({ projectId, title: 't', statement: 's' });
  await setNeedCandidate(needId, idea.id);
  const { mission } = await launchMission({ projectId, visibility: 'PRIVATE', objective: 'buying evidence', whyNow: 'the plan needs it', idempotencyKey: `m_${needId}`, candidateId: idea.id });
  const iso = new Date(at).toISOString();
  await getDb().run(`UPDATE russell_missions SET state = ?, waiting_on = ?, completed_at = ?, updated_at = ? WHERE id = ?`, [state, state === 'NEEDS_HUMAN' ? 'a SAM.gov API key' : null, iso, iso, mission.id]);
}

describe('field-buyingevidence attempt 3: research that parked on a person is not re-dispatched by another method', () => {
  it('reproduces the attempt-2 regression class: a parked research is not asked again, so no second Needs-You request is made', async () => {
    const id = await opening(PRIZE);
    await researchGoalPaths({ reading: reading(id), projectId, now: new Date(t0), dryRun: false });
    const [first] = (await demandNeeds(id)).filter((n) => n.state === 'OPEN');
    expect(first).toBeTruthy();
    await missionEnded(first!.id, t0, 'NEEDS_HUMAN');
    const trace: string[] = [];
    const raised = await researchGoalPaths({ reading: reading(id), projectId, now: new Date(t0 + 2 * DAY), dryRun: false, trace });
    expect(raised).toHaveLength(0);
    const after = await demandNeeds(id);
    // The question the person is holding stays as it was; nothing new is raised beside it.
    expect(after).toHaveLength(1);
    expect(after[0]!.id).toBe(first!.id);
    expect(after[0]!.state).toBe('OPEN');
    expect(trace.join('\n')).toMatch(/buyingEvidence: exhausted — its research parked on a person/);
  });

  it('research that failed without a person is still asked again by another method (control)', async () => {
    const id = await opening(PRIZE);
    await researchGoalPaths({ reading: reading(id), projectId, now: new Date(t0), dryRun: false });
    const [first] = (await demandNeeds(id)).filter((n) => n.state === 'OPEN');
    await missionEnded(first!.id, t0, 'FAILED');
    const raised = await researchGoalPaths({ reading: reading(id), projectId, now: new Date(t0 + 2 * DAY), dryRun: false });
    expect(raised).toHaveLength(1);
    const open = (await demandNeeds(id)).filter((n) => n.state === 'OPEN');
    expect(open).toHaveLength(1);
    expect(open[0]!.nextStep ?? '').toMatch(/Do not repeat that approach/);
  });

  it('nextApproach: a parked attempt exhausts the link on unchanged evidence, and new evidence opens it again', () => {
    const parked = [{ needId: 'n1', method: 'DIRECT' as const, endedAt: '2026-12-02T00:00:00.000Z', parkedOnPerson: true }];
    const stuck = nextApproach(parked, []);
    expect(stuck.method).toBeNull();
    expect(stuck.why).toMatch(/parked on a person/);
    const fresh = nextApproach(parked, [{ id: 'clm_answer', at: '2026-12-03T00:00:00.000Z' }]);
    expect(fresh.method).toBe('DIRECT');
    expect(nextApproach([{ ...parked[0]!, parkedOnPerson: false }], []).method).toBe('OTHER_SOURCES');
  });

  it('the registry method reads only public sources and never asks a person for a key or login', () => {
    const step = differentMethod('Ask.', 3, 'nothing found', 'buyingEvidence');
    expect(step).toMatch(/without an account, key or payment/);
    expect(step).toMatch(/never asked of a person/);
  });
});

describe('field-buyingevidence: current demand is asked from the buyer’s own dated notice', () => {
  it('path research’s own first asking of a prize-competition opening names the published notice with date, deadline, deliverable, award and eligibility', async () => {
    const id = await opening(PRIZE);
    await researchGoalPaths({ reading: reading(id), projectId, now: new Date(t0), dryRun: false });
    const [need] = (await demandNeeds(id)).filter((n) => n.state === 'OPEN');
    expect(need).toBeTruthy();
    const step = need!.nextStep ?? '';
    expect(step).toMatch(/buyer’s own published notice/);
    expect(step).toMatch(/posting date/);
    expect(step).toMatch(/deadline/);
    expect(step).toMatch(/specific deliverable/);
    expect(step).toMatch(/award, purse or contract/);
    expect(step).toMatch(/eligibility rules/);
    // The date rule is unchanged: the posting date, never the page's modification or retrieval date.
    expect(step).toMatch(/never when the page was last modified or retrieved/);
  });

  it('the third asking queries the official registries and never answers from comparable cases', async () => {
    const id = await opening(PRIZE);
    let at = t0;
    await researchGoalPaths({ reading: reading(id), projectId, now: new Date(at), dryRun: false });
    for (let round = 0; round < 2; round += 1) {
      const open = (await demandNeeds(id)).filter((n) => n.state === 'OPEN');
      expect(open).toHaveLength(1);
      await endedAt(open[0]!.id, at);
      at += 2 * DAY;
      await researchGoalPaths({ reading: reading(id), projectId, now: new Date(at), dryRun: false });
    }
    const third = (await demandNeeds(id)).filter((n) => n.state === 'OPEN');
    expect(third).toHaveLength(1);
    const step = third[0]!.nextStep ?? '';
    expect(step).not.toMatch(/Answer from the closest comparable published cases/);
    expect(step).toMatch(/Do not answer from comparable cases/);
    expect(step).toMatch(/challenge\.gov/);
    expect(step).toMatch(/SAM\.gov/);
    expect(step).toMatch(/Say plainly if no open, dated notice exists/);
  }, 60_000);

  it('other fields keep the comparables method on their third asking', () => {
    expect(differentMethod('Ask.', 3, 'nothing found', 'payer')).toMatch(/closest comparable published cases/);
    expect(differentMethod('Ask.', 3, 'nothing found')).toMatch(/closest comparable published cases/);
    expect(differentMethod('Ask.', 3, 'nothing found', 'buyingEvidence')).not.toMatch(/closest comparable published cases/);
    expect(differentMethod('Ask.', 2, 'nothing found', 'buyingEvidence')).toMatch(/Do not repeat that approach/);
  });
});

describe('field-buyingevidence: the need production actually holds — raised by the card path — reaches the notice ask and an answer', () => {
  /** The production shape: the opening captured, its buying-evidence need raised by the card pass with the card's own task. */
  async function cardPathNeed(): Promise<{ id: string; needId: string; step: string }> {
    const captured = await capture({ projectId, actorRef: userId, ownerUserId: userId, title: PRIZE, mechanism: 'EXPLICIT_PAID_REQUEST', currency: 'USD' });
    if (!captured.ok) throw new Error(captured.reason);
    const id = captured.value.id;
    const gaps = await reconcileDiscoverableGaps(projectId);
    expect(gaps.map((g) => g.field)).toContain('buyingEvidence');
    const open = (await demandNeeds(id)).filter((n) => n.state === 'OPEN');
    expect(open).toHaveLength(1);
    return { id, needId: open[0]!.id, step: open[0]!.nextStep ?? '' };
  }

  it('the recorded failure is gone at its producer: the card-path need’s first asking names the buyer’s dated notice and what it must carry', async () => {
    const { step } = await cardPathNeed();
    // The recorded path of the 57 blocked openings is still the start of the ask (its date rule is unchanged) …
    expect(step).toMatch(/^Record the current request, deadline, prior conversation or confirmed pain/);
    expect(step).toMatch(/A signal with no date is not evidence about now/);
    // … and it no longer stops there: before this change the first asking never named the notice (the failure class).
    expect(step).toMatch(/buyer’s own published notice/);
    expect(step).toMatch(/posting date/);
    expect(step).toMatch(/submission deadline/);
    expect(step).toMatch(/specific deliverable/);
    expect(step).toMatch(/award, purse or contract value/);
    expect(step).toMatch(/eligibility rules/);
  });

  it('the card’s own buying-evidence task — what the card path dispatches as research — names the notice; no other field’s task does', async () => {
    const captured = await capture({ projectId, actorRef: userId, ownerUserId: userId, title: PRIZE, mechanism: 'EXPLICIT_PAID_REQUEST', currency: 'USD' });
    if (!captured.ok) throw new Error(captured.reason);
    const fields = evidenceCard((await getOpportunity(captured.value.id))!).fields;
    expect(fields.find((f) => f.key === 'buyingEvidence')?.task).toMatch(/buyer’s own published notice/);
    for (const f of fields.filter((x) => x.key !== 'buyingEvidence')) expect(f.task ?? '').not.toMatch(/published notice/);
  });

  it('once that need’s research ends without an answer, path research withdraws it and asks from the dated notice instead', async () => {
    const { id, needId } = await cardPathNeed();
    await endedAt(needId, t0);
    await researchGoalPaths({ reading: reading(id), projectId, now: new Date(t0 + 2 * DAY), dryRun: false });
    const all = await demandNeeds(id);
    expect(all.find((n) => n.id === needId)?.state).toBe('WITHDRAWN');
    const open = all.filter((n) => n.state === 'OPEN');
    expect(open).toHaveLength(1);
    expect(open[0]!.id).not.toBe(needId);
    const step = open[0]!.nextStep ?? '';
    expect(step).toMatch(/buyer’s own published notice/);
    expect(step).toMatch(/posting date/);
    expect(step).toMatch(/eligibility rules/);
    // The card path's request was asked, ended, and is not dispatched again in the same words.
    expect(step).not.toMatch(/^Record the current request, deadline, prior conversation or confirmed pain/);
  }, 60_000);

  it('the answer the notice ask requests is one the card takes: a dated notice settles buying evidence, an undated one does not', async () => {
    const { id } = await cardPathNeed();
    const opportunity = (await getOpportunity(id))!;
    expect(evidenceCard(opportunity).fields.find((f) => f.key === 'buyingEvidence')?.value).toBeNull();
    const claim = (sourceDate: string | null): ResearchClaim =>
      ({
        id: `clm_${Math.random().toString(36).slice(2, 12)}`,
        claim: 'Challenge.gov notice: the agency requests a working prototype; submissions due 2027-02-15; $250,000 purse; open to U.S. entities and citizens.',
        sourceUrl: 'https://www.challenge.gov/',
        sourceDate,
        retrievedAt: null,
      }) as unknown as ResearchClaim;
    expect(await writeEvidenceAnswerOrWhy({ opportunity, field: 'buyingEvidence', claim: claim(null), needId: null })).toBe('SIGNAL_UNDATED');
    expect(await writeEvidenceAnswerOrWhy({ opportunity, field: 'buyingEvidence', claim: claim('2026-12-10'), needId: null })).toBe(true);
    const value = evidenceCard((await getOpportunity(id))!).fields.find((f) => f.key === 'buyingEvidence')?.value ?? '';
    expect(value).toMatch(/Challenge\.gov notice/);
    expect(value).toMatch(/observed 2026-12-10/);
  });
});
