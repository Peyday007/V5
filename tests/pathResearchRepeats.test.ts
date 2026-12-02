/**
 * Research-system release 04, F-13: repeated research is recognized by the opening, the decision-critical link and the
 * evidence state, not by the exact request key. A question about the same link on the same evidence — re-raised after
 * another path withdrew it, or raised by another path under different words — is the same attempt: the method that
 * already ended without an answer is not dispatched again, the changed approach records why it could succeed, and
 * once every method is exhausted on unchanged evidence nothing is dispatched until new evidence arrives.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKind, getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { closeNeed, raiseNeed } from '../server/services/cash/needs.ts';
import { createRun } from '../server/repos/runs.ts';
import { createOrchestration } from '../server/repos/research.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import { RESEARCH_ATTEMPT_EVENT, nextApproach, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.parse('2026-11-20T00:00:00.000Z');

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `rep-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function opening(title: string): Promise<string> {
  return (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' })).id;
}

function reading(id: string): PathResearchReading {
  const one: ConsideredOpening = { opportunityId: id, title: `Opening ${id}`, modelled: true, missing: ['REACHABLE_BUYER'], supportedReach: 10_000, potentialReach: 10_000, competitiveAward: false, volumeEstablished: true, paysOnce: false, stage: 'A_THEORETICAL' };
  return { considered: [one], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
}

const payerNeeds = async (id: string) => (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && (n.requestKey === `question:${id}:payer` || n.blockerKey === 'FIELD:payer'));

/** The need's research is turned away at `at`, with nothing found. */
async function endedAt(needId: string, at: number): Promise<void> {
  const idea = await createCandidate({ projectId, title: 't', statement: 's' });
  await setNeedCandidate(needId, idea.id);
  await getDb().run(`UPDATE russell_candidates SET state = 'PARKED', updated_at = ? WHERE id = ?`, [new Date(at).toISOString(), idea.id]);
}

async function pass(at: number, id: string): Promise<string[]> {
  return researchGoalPaths({ reading: reading(id), projectId, now: new Date(at), dryRun: false });
}

describe('repeated research is recognized by opening, link and evidence (F-13)', () => {
  it('reproduces the failure: a question withdrawn elsewhere is re-raised with the same method on the same evidence', async () => {
    const id = await opening('Monthly owner reports');
    await pass(t0, id);
    const [first] = (await payerNeeds(id)).filter((n) => n.state === 'OPEN');
    expect(first).toBeTruthy();
    await endedAt(first!.id, t0);
    // Another path (a backlog retirement, a person) withdraws it: the exact-key check no longer sees it.
    expect((await closeNeed({ needId: first!.id, to: 'WITHDRAWN', resolution: 'withdrawn by another pass', actorUserId: 'BRAIN' })).ok).toBe(true);
    await pass(t0 + 2 * DAY, id);
    const again = (await payerNeeds(id)).filter((n) => n.state === 'OPEN');
    expect(again).toHaveLength(1);
    // Not the same method again: the direct approach already ended without an answer on this evidence.
    expect(again[0]!.nextStep).not.toBe(first!.nextStep);
    expect(again[0]!.nextStep).toMatch(/Do not repeat that approach/);
    const recorded = (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>);
    const latest = recorded[recorded.length - 1]!;
    expect(latest).toMatchObject({ needId: again[0]!.id, field: 'payer', link: 'REACHABLE_BUYER', method: 'OTHER_SOURCES' });
    expect(latest['tried']).toEqual(['DIRECT']);
    expect(String(latest['why'])).toMatch(/DIRECT ended without an answer on unchanged evidence/);
  });

  it('a reworded question about the same link from another path is the same attempt', async () => {
    const id = await opening('Bookkeeping for clinics');
    // Another path asked the same link in its own words and under its own key; its research ended a while ago.
    const other = await raiseNeed({ projectId, opportunityId: id, actorRef: 'BRAIN', blockedAction: 'who pays', whyItMatters: 'w', recommendedPath: 'Which clinics pay for this and who signs?', setupEffort: 's', nextStep: 'Which clinics pay for this and who signs?', completionCondition: 'c', requestKey: `goal-plan-wst_x:payer-${id}`, blockerKey: parseBlockerKey('FIELD:payer') });
    if (!other.ok) throw new Error(other.reason);
    await endedAt(other.value.id, t0);
    await closeNeed({ needId: other.value.id, to: 'WITHDRAWN', resolution: 'its plan moved on', actorUserId: 'BRAIN' });
    await pass(t0 + 2 * DAY, id);
    const mine = (await payerNeeds(id)).filter((n) => n.state === 'OPEN' && n.requestKey === `question:${id}:payer`);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.nextStep).toMatch(/Do not repeat that approach/);
  });

  it('stops dispatching once every method is exhausted on unchanged evidence, and reopens on new evidence', async () => {
    const id = await opening('Freight loads');
    let at = t0;
    await pass(at, id);
    for (let round = 0; round < 3; round += 1) {
      const open = (await payerNeeds(id)).filter((n) => n.state === 'OPEN');
      expect(open).toHaveLength(1);
      await endedAt(open[0]!.id, at);
      at += 2 * DAY;
      await pass(at, id);
    }
    // Three methods, all ended without an answer on the same evidence: the last stays open, nothing new is raised.
    expect(await payerNeeds(id)).toHaveLength(3);
    // Even when that last question is withdrawn elsewhere, an exhausted method is not dispatched again.
    const last = (await payerNeeds(id)).find((n) => n.state === 'OPEN')!;
    await closeNeed({ needId: last.id, to: 'WITHDRAWN', resolution: 'withdrawn elsewhere', actorUserId: 'BRAIN' });
    at += 2 * DAY;
    expect(await pass(at, id)).toEqual([]);
    expect((await payerNeeds(id)).filter((n) => n.state === 'OPEN')).toHaveLength(0);

    // New evidence about the opening arrives (its deep dive accepted a claim): the direct approach is justified again.
    const layerId = (await getDb().get<{ id: string }>('SELECT id FROM layers WHERE project_id = ? LIMIT 1', [projectId]))!.id;
    const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'dive' });
    const dive = await createOrchestration({ projectId, layerId, runId: run.id, title: 'dive', assignment: 'dive', provider: 'WORKER', autoApprove: false });
    await getDb().run(`UPDATE cash_opportunities SET validation_orchestration_id = ? WHERE id = ?`, [dive.id, id]);
    await getDb().run(
      `INSERT INTO research_claims (id, orchestration_id, pass_key, claim, source_url, confidence, contradiction_state, validation_state, sourced, derived, derived_from, accepted, content_hash, created_at)
       VALUES ('clm_new_dive', ?, 'RESEARCH', 'Freight brokers in the state pay carriers within 30 days.', 'https://example.test/brokers', 0.9, 'UNCHALLENGED', 'VALID', 1, 0, '[]', 1, 'h_new', ?)`,
      [dive.id, new Date(at + DAY).toISOString()],
    );
    at += 2 * DAY;
    const raised = await pass(at, id);
    expect(raised).toHaveLength(1);
    const reopened = (await payerNeeds(id)).find((n) => n.id === raised[0])!;
    expect(reopened.nextStep).not.toMatch(/Do not repeat that approach|comparable published cases/);
    const recorded = (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>);
    const latest = recorded[recorded.length - 1]!;
    expect(latest).toMatchObject({ method: 'DIRECT', newEvidence: ['clm_new_dive'] });
    expect(String(latest['why'])).toMatch(/new evidence/);
  }, 60_000);
});

describe('nextApproach (pure)', () => {
  it('keys on evidence, never on the words asked', () => {
    const ended = (method: 'DIRECT' | 'OTHER_SOURCES' | 'COMPARABLES', at: string) => ({ needId: `n_${method}`, method, endedAt: at });
    const evidence = [{ id: 'c1', at: '2026-11-01T00:00:00.000Z' }];
    expect(nextApproach([], evidence).method).toBe('DIRECT');
    expect(nextApproach([ended('DIRECT', '2026-11-02T00:00:00.000Z')], evidence).method).toBe('OTHER_SOURCES');
    const all = [ended('DIRECT', '2026-11-02T00:00:00.000Z'), ended('OTHER_SOURCES', '2026-11-03T00:00:00.000Z'), ended('COMPARABLES', '2026-11-04T00:00:00.000Z')];
    expect(nextApproach(all, evidence).method).toBeNull();
    // A claim accepted after the last attempt ended is a different evidence state: methods start again.
    const fresh = nextApproach(all, [...evidence, { id: 'c2', at: '2026-11-05T00:00:00.000Z' }]);
    expect(fresh.method).toBe('DIRECT');
    expect(fresh.newEvidence).toEqual(['c2']);
    // An attempt still running is not a tried method.
    expect(nextApproach([{ needId: 'n', method: 'DIRECT', endedAt: null }], evidence).method).toBe('DIRECT');
  });
});
