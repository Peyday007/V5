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
import { createOpportunity, listNeeds, setNeedCandidate, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { createFragments, createOrchestration, updateFragment } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import { applyResearchAnswers } from '../server/services/cash/answers.ts';
import { REASK_AFTER_MS, RESEARCH_ATTEMPT_EVENT, differentMethod, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import { withdrawResearchNotWorthIt } from '../server/services/cash/operate.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import { clearMateriality, recordMateriality } from '../server/services/goals/materiality.ts';
import { setTerms } from '../server/services/goals/decide.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { createWorkstream, getWorkstream } from '../server/repos/register.ts';
import { readGoalPlan, type ConsideredOpening } from '../server/services/goals/plan.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
let missions = 0;
let claims = 0;
const HOUR = 60 * 60 * 1000;
const t0 = Date.parse('2026-12-01T00:00:00.000Z');

beforeEach(async () => {
  clearMateriality();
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

/** A packet whose one accepted fragment holds one accepted, sourced claim of `claimType`, filed just before `at`: citable, so the application pass reads it. */
async function packetWith(claimType: string, claim: string, at: number): Promise<string> {
  const layerId = (await getDb().get<{ id: string }>('SELECT id FROM layers WHERE project_id = ? LIMIT 1', [projectId]))!.id;
  const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'costs' });
  const packet = await createOrchestration({ projectId, layerId, runId: run.id, title: 'costs', assignment: 'costs', provider: 'WORKER', autoApprove: false });
  const [fragment] = await createFragments([
    {
      orchestrationId: packet.id, projectId, layerId, geography: 'the market', requiredEvidence: [{ id: 'lane', description: 'a published source', necessity: 'REQUIRED' }],
      acceptableSourceTypes: ['published pages'], excludedSourceTypes: [], completionCriteria: ['a passage'], minIndependentSources: 1, maxRepairs: 2, fragmentIndex: 0, fragmentKey: 'q', question: 'costs', dependsOn: [], attempt: 1,
    },
  ] as unknown as Parameters<typeof createFragments>[0]);
  await updateFragment(fragment!.id, { status: 'ACCEPTED', completedAt: new Date(at).toISOString(), blockedReason: null });
  const id = `clm_cost_${++claims}`;
  await getDb().run(
    `INSERT INTO research_claims (id, orchestration_id, fragment_id, pass_key, claim, claim_type, source_url, confidence, contradiction_state, validation_state, sourced, derived, derived_from, accepted, content_hash, created_at)
     VALUES (?, ?, ?, 'RESEARCH', ?, ?, 'https://example.test/fees', 0.9, 'UNCHALLENGED', 'VALID', 1, 0, '[]', 1, ?, ?)`,
    [id, packet.id, fragment!.id, claim, claimType, `h_${id}`, new Date(at - 1000).toISOString()],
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

  /*
   * The bound is on the question, not on why its findings were refused: a claim the gate accepted and the application
   * pass turned away (money that is not a purchase, a buying signal with no date) settles nothing either.
   */
  it.each([
    { refused: 'bounty money offered as a price', link: 'OFFER_AND_PRICE', field: 'revenueRange', claim: 'The program pays researchers a bug bounty of $617 for each valid report.', why: /not a purchase/ },
    { refused: 'an undated buying signal', link: 'CURRENT_DEMAND', field: 'buyingEvidence', claim: 'A company asks for puzzle contributors on its website.', why: /has none/ },
  ] as const)('is bounded on every path field: $refused, filed by every finished round, never restarts the methods', async ({ link, field, claim, why }) => {
    const id = await opening('Accepted findings the card refuses');
    const base = reading([id]);
    const asking: PathResearchReading = { ...base, considered: [{ ...base.considered[0]!, missing: [link] }] };
    const passField = (at: number) => researchGoalPaths({ reading: asking, projectId, now: new Date(at), dryRun: false });
    const fieldNeeds = async () => (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && n.blockerKey === `FIELD:${field}`);
    let at = t0;
    await passField(at);
    for (let round = 0; round < 3; round += 1) {
      const open = (await fieldNeeds()).filter((n) => n.state === 'OPEN');
      expect(open).toHaveLength(1);
      await researched(open[0]!.id, 'DONE', at + HOUR, await packetWith('SOURCED_FACT', claim, at + HOUR));
      const read = await applyResearchAnswers(projectId);
      expect(read.applied).toEqual([]);
      expect(read.unanswered.find((u) => u.needId === open[0]!.id)?.detail).toMatch(why);
      at += REASK_AFTER_MS + 2 * HOUR;
      await passField(at);
    }
    for (let day = 1; day <= 2; day += 1) expect(await passField(at + day * REASK_AFTER_MS)).toEqual([]);
    const asked = (await cashEventsOfKind(id, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>).filter((d) => d['field'] === field);
    expect(asked.map((d) => d['method'])).toEqual(['DIRECT', 'OTHER_SOURCES', 'COMPARABLES']);
    expect(await fieldNeeds()).toHaveLength(3);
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

/**
 * The recorded openings are small: a puzzle pays $50 and a bounty pays once, against a goal a tenth of which is far
 * more. The cases above give every opening the whole goal's reach, so they never met the pass's size floor.
 */
describe('the recorded openings, which are below the size floor, reach the re-ask', () => {
  const SUDOKU = 'Artisanal Sudoku (a Substack publication of variant-Sudoku puzzles) publishes submission guidelines: contributors are paid $50 per puzzle';
  const BOUNTY = "Market: GitHub's public bug bounty program (global, online). Reward decisions rest with GitHub security engineers";
  const AFTER = t0 + REASK_AFTER_MS + HOUR;

  const small = (id: string, over: Partial<ConsideredOpening>): PathResearchReading => {
    const base = reading([id]);
    return { ...base, considered: [{ ...base.considered[0]!, supportedReach: 0, potentialReach: 50, ...over }] };
  };
  const passOn = (r: PathResearchReading, at: number) => researchGoalPaths({ reading: r, projectId, now: new Date(at), dryRun: false });

  /** An opening whose direct-costs question was asked while it was worth asking, and whose research finished with nothing. */
  async function stranded(title: string): Promise<{ id: string; needId: string }> {
    const id = await opening(title);
    await pass(t0, [id]);
    const needId = (await openCost(id))[0]!.id;
    await researched(needId, 'DONE', t0);
    return { id, needId };
  }

  it("reproduces the finding on the planner's own reading: both are below the floor, and both are asked another way", async () => {
    const sudoku = await stranded(SUDOKU);
    const bounty = await stranded(BOUNTY);
    // The planner weighs an opening only with a payer and a way to be paid; production's own path questions show both were weighed.
    for (const [id, payer, cents] of [[sudoku.id, 'Artisanal Sudoku', 5_000], [bounty.id, 'GitHub, Inc.', 61_700]] as const) {
      await updateOpportunity(id, { payer, price_cents: cents, offer_scope: 'One accepted submission', reachable_channel: 'Its published submission page' });
      for (const [field, value] of [[CAPTURE_KEY, 'Submit one piece and be paid on acceptance.'], ['payer', payer], ['price', `$${cents / 100}`]] as const) {
        await recordCardFact({ projectId, opportunityId: id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${id}`, needId: null, decidedBy: 'BRAIN' });
      }
    }
    const g = await createWorkstream({ projectId, title: 'Collect cash', intent: 'Collect settled cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
    await setTerms(g.id, { dueAt: new Date(Date.now() + 30 * 24 * HOUR).toISOString(), ownerUserId: userId }, `person:${userId}`);
    expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 1_000_000, currency: 'USD', projectId, capitalCeilingCents: null, hoursCeiling: 200 })).ok).toBe(true);
    const plan = (await readGoalPlan({ goalId: g.id, evaluations: 500 }))!;
    const floor = plan.target.remainingCents / 100 / 10;
    for (const { id } of [sudoku, bounty]) {
      const one = plan.considered.find((c) => c.opportunityId === id)!;
      expect(one).toMatchObject({ modelled: true, paysOnce: true });
      expect(one.missing).toContain('ECONOMICS');
      expect(Math.max(one.supportedReach, one.potentialReach!)).toBeLessThan(floor);
    }
    // Only the sizes and links are under test: nothing is being sold, and the sweep ranked nothing.
    await passOn({ ...reading([]), considered: plan.considered, target: plan.target }, AFTER);
    for (const { id, needId } of [sudoku, bounty]) {
      expect((await costNeeds(id)).find((n) => n.id === needId)!.state).toBe('WITHDRAWN');
      expect((await openCost(id)).map((n) => n.id)).not.toEqual([needId]);
      expect(await methods(id)).toEqual(['DIRECT', 'OTHER_SOURCES']);
    }
  }, 60_000);

  it('follows a stranded question where the price is not supported yet, beside the price question', async () => {
    const { id } = await stranded('A repeat service at a guessed price');
    await passOn(small(id, { potentialReach: 10_000 }), AFTER);
    expect(await methods(id)).toEqual(['DIRECT', 'OTHER_SOURCES']);
    expect((await listNeeds({ projectId, states: ['OPEN'] })).some((n) => n.opportunityId === id && n.blockerKey === 'FIELD:revenueRange')).toBe(true);
  });

  it('starts no new question below the floor, and leaves one inside its window alone', async () => {
    const fresh = await opening('Small and never asked');
    await passOn(small(fresh, {}), t0);
    expect((await listNeeds({ projectId })).filter((n) => n.opportunityId === fresh)).toHaveLength(0);
    await passOn(small(fresh, { potentialReach: 10_000 }), t0);
    expect(await costNeeds(fresh)).toHaveLength(0);
    const { id, needId } = await stranded('Finished just now');
    await passOn(small(id, {}), t0 + HOUR);
    expect((await openCost(id)).map((n) => n.id)).toEqual([needId]);
  });

  it("a small opening outside the goal's plan is not researched again: its question is withdrawn, never left stranded", async () => {
    const { id, needId } = await stranded(SUDOKU);
    const outside = small(id, { modelled: false, paysOnce: true });
    await passOn(outside, AFTER);
    expect(await methods(id)).toEqual(['DIRECT']);
    recordMateriality('wst_goal', 10_000, outside.considered);
    expect(await withdrawResearchNotWorthIt(projectId)).toContain(needId);
    expect(await openCost(id)).toHaveLength(0);
  });
});
