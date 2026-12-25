/**
 * ORIGINATED:UNMET_NEED:field-directcosts. Several openings waited on the same open need, their direct costs, whose
 * research had FINISHED and settled nothing. The application pass leaves such a need open, and path research read a DONE
 * mission as "with the application pass" for ever, so the question was never asked another way on any of them.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKind, getCashMode } from '../server/repos/cashMode.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { createOpportunity, listNeeds, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { createOrchestration } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import { applyResearchAnswers } from '../server/services/cash/answers.ts';
import { REASK_AFTER_MS, RESEARCH_ATTEMPT_EVENT, differentMethod, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
let missions = 0;
let claims = 0;
const HOUR = 60 * 60 * 1000;
const t0 = Date.parse('2026-12-01T00:00:00.000Z');

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `cost-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function opening(title: string): Promise<string> {
  return (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' })).id;
}

function reading(ids: string[]): PathResearchReading {
  const considered = ids.map((id): ConsideredOpening => ({ opportunityId: id, title: `Opening ${id}`, modelled: true, missing: ['ECONOMICS'], supportedReach: 10_000, potentialReach: 10_000, competitiveAward: false, volumeEstablished: true, paysOnce: false, stage: 'A_THEORETICAL' }));
  return { considered, target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
}

const pass = (at: number, ids: string[]) => researchGoalPaths({ reading: reading(ids), projectId, now: new Date(at), dryRun: false });

const costNeeds = async (id: string) => (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && n.blockerKey === 'FIELD:directCosts');
const openCost = async (id: string) => (await costNeeds(id)).filter((n) => n.state === 'OPEN');

/** A packet holding one accepted, sourced claim of `claimType`, filed just before `at`. */
async function packetWith(claimType: string, claim: string, at: number): Promise<string> {
  const layerId = (await getDb().get<{ id: string }>('SELECT id FROM layers WHERE project_id = ? LIMIT 1', [projectId]))!.id;
  const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'costs' });
  const packet = await createOrchestration({ projectId, layerId, runId: run.id, title: 'costs', assignment: 'costs', provider: 'WORKER', autoApprove: false });
  const id = `clm_cost_${++claims}`;
  await getDb().run(
    `INSERT INTO research_claims (id, orchestration_id, pass_key, claim, claim_type, source_url, confidence, contradiction_state, validation_state, sourced, derived, derived_from, accepted, content_hash, created_at)
     VALUES (?, ?, 'RESEARCH', ?, ?, 'https://example.test/fees', 0.9, 'UNCHALLENGED', 'VALID', 1, 0, '[]', 1, ?, ?)`,
    [id, packet.id, claim, claimType, `h_${id}`, new Date(at - 1000).toISOString()],
  );
  return packet.id;
}

/** Research that finished with an accepted claim that answers nothing: a sourced statement that no cost is published. */
async function finishedWithAbsence(needId: string, at: number): Promise<void> {
  await researched(needId, 'DONE', at, await packetWith('NEGATIVE_EXISTENCE', 'No price for this cost line is published.', at));
}

/** The need's research as a mission in `state`, last moved at `at`; without a packet, no claim the gate accepted. */
async function researched(needId: string, state: 'DONE' | 'RUNNING', at: number, packetId: string | null = null): Promise<void> {
  const idea = await createCandidate({ projectId, title: 't', statement: 's' });
  await setNeedCandidate(needId, idea.id);
  const id = `rms_cost_${++missions}`;
  const when = new Date(at).toISOString();
  await getDb().run(
    `INSERT INTO russell_missions (id, project_id, candidate_id, orchestration_id, objective, why_now, state, idempotency_key, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, ?, 'direct costs', 'the plan needs it', ?, ?, ?, ?, ?)`,
    [id, projectId, idea.id, packetId, state, `key_${id}`, when, when, state === 'DONE' ? when : null],
  );
}

async function methods(id: string): Promise<unknown[]> {
  return (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>).filter((d) => d['field'] === 'directCosts').map((d) => d['method']);
}

describe('direct costs whose research finished without settling them (ORIGINATED:UNMET_NEED:field-directcosts)', () => {
  it('reproduces the failure: every opening on the same stranded need is asked another way', async () => {
    const ids = [await opening('A contributor paid per accepted piece'), await opening('A public reward programme')];
    await pass(t0, ids);
    const first = new Map<string, string>();
    for (const id of ids) {
      const [need] = await openCost(id);
      expect(need).toBeTruthy();
      first.set(id, need!.id);
      // One finished with nothing accepted, the other with an accepted claim that answers nothing.
      if (id === ids[0]) await researched(need!.id, 'DONE', t0);
      else await finishedWithAbsence(need!.id, t0);
    }
    // The application pass has its turn and nothing supports an answer, so the needs stay open.
    await applyResearchAnswers(projectId);
    for (const id of ids) expect((await openCost(id)).map((n) => n.id)).toEqual([first.get(id)]);

    await pass(t0 + REASK_AFTER_MS + HOUR, ids);
    for (const id of ids) {
      const all = await costNeeds(id);
      expect(all.find((n) => n.id === first.get(id))!.state).toBe('WITHDRAWN');
      const open = all.filter((n) => n.state === 'OPEN');
      expect(open).toHaveLength(1);
      expect(open[0]!.id).not.toBe(first.get(id));
      expect(open[0]!.nextStep).toMatch(/Do not repeat that approach.*price and fee pages of the suppliers/);
      expect(await methods(id)).toEqual(['DIRECT', 'OTHER_SOURCES']);
    }
  });

  it('waits for the application pass inside the window, and never re-asks research still running', async () => {
    const [recent, running] = [await opening('Finished an hour ago'), await opening('Still running')];
    await pass(t0, [recent, running]);
    await researched((await openCost(recent))[0]!.id, 'DONE', t0 + REASK_AFTER_MS);
    await researched((await openCost(running))[0]!.id, 'RUNNING', t0);
    const before = [(await openCost(recent))[0]!.id, (await openCost(running))[0]!.id];
    await pass(t0 + REASK_AFTER_MS + HOUR, [recent, running]);
    expect([(await openCost(recent)).map((n) => n.id), (await openCost(running)).map((n) => n.id)]).toEqual([[before[0]], [before[1]]]);
    expect(await methods(recent)).toEqual(['DIRECT']);
    expect(await methods(running)).toEqual(['DIRECT']);
  });

  it('asks nothing where the card already holds the costs', async () => {
    const id = await opening('Costs already established');
    await recordCardFact({ projectId, opportunityId: id, field: 'directCosts', kind: 'EVIDENCE', value: 'The processor charges 2.9% + $0.30 per payment.', claimId: null, needId: null, decidedBy: 'BRAIN' });
    await pass(t0, [id]);
    expect(await costNeeds(id)).toHaveLength(0);
  });

  it('tries each method once and then stops while the evidence is unchanged', async () => {
    const id = await opening('Costs nobody publishes');
    let at = t0;
    await pass(at, [id]);
    for (let round = 0; round < 3; round += 1) {
      const open = await openCost(id);
      expect(open).toHaveLength(1);
      await researched(open[0]!.id, 'DONE', at);
      at += REASK_AFTER_MS + HOUR;
      await pass(at, [id]);
    }
    expect(await methods(id)).toEqual(['DIRECT', 'OTHER_SOURCES', 'COMPARABLES']);
    expect(await pass(at + REASK_AFTER_MS, [id])).toEqual([]);
    expect(await costNeeds(id)).toHaveLength(3);
  }, 60_000);

  it('is bounded the same way when every finished round files an accepted claim that settles nothing, until new evidence arrives', async () => {
    const id = await opening('Costs research says nobody publishes');
    let at = t0;
    await pass(at, [id]);
    for (let round = 0; round < 3; round += 1) {
      const open = await openCost(id);
      expect(open).toHaveLength(1);
      await finishedWithAbsence(open[0]!.id, at + HOUR);
      expect((await applyResearchAnswers(projectId)).applied).toEqual([]);
      at += REASK_AFTER_MS + 2 * HOUR;
      await pass(at, [id]);
    }
    expect(await methods(id)).toEqual(['DIRECT', 'OTHER_SOURCES', 'COMPARABLES']);
    // Exhausted, and it stays so on later passes: its own findings are not new evidence.
    for (let day = 1; day <= 2; day += 1) expect(await pass(at + day * REASK_AFTER_MS, [id])).toEqual([]);
    expect(await costNeeds(id)).toHaveLength(3);

    // Evidence from elsewhere (the opening's own deep dive) is a new state, and the question is asked again.
    const dive = await packetWith('SOURCED_FACT', 'The puzzle tool is sold at $5 a month.', at + HOUR);
    await getDb().run('UPDATE cash_opportunities SET validation_orchestration_id = ? WHERE id = ?', [dive, id]);
    expect(await pass(at + 3 * REASK_AFTER_MS, [id])).toHaveLength(1);
    expect((await methods(id)).at(-1)).toBe('DIRECT');
  }, 60_000);

  it("asks for the seller's own cost lines, each from whoever charges it, and never reads an unpublished one as zero", async () => {
    const id = await opening('Any opening');
    await pass(t0, [id]);
    const asked = (await openCost(id))[0]!.nextStep!;
    expect(asked).toMatch(/the seller — the party paid on this card — bears, never what the buyer or the platform pays/);
    expect(asked).toMatch(/each cost line separately from the published price or fee schedule of whoever charges it/);
    expect(asked).toMatch(/unknown, never zero/);
    // Other fields, and a caller that names none, keep the wording they had.
    const general = differentMethod('Q', 2, 'nothing');
    expect(general).toMatch(/the buyer’s or platform’s own published terms and payout pages/);
    expect(differentMethod('Q', 2, 'nothing', 'payer')).toBe(general);
    expect(differentMethod('Q', 2, 'nothing', 'directCosts')).not.toBe(general);
  });
});
