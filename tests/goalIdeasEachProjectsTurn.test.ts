import type { ResearchFragment, ResearchOrchestration } from '../server/domain/types.ts';
/**
 * A live goal's ideas are judged and launched in each project's turn, not in
 * the order of the Brain-wide backlog.
 *
 * Production, 2026-11-25: twelve fresh evaluation goals, each its own project
 * with its own research grant, had route deep dives started 04:00-07:04Z
 * (CASH_VALIDATION_STARTED x4-6 per project, linked to the goal as
 * CANDIDATE/PURSUES) and no research packet hours later, while RESEARCH_SLOTS
 * read "43-56 launchable idea(s) have a free slot in their own project's
 * grant" sample after sample. Judging took the oldest goal ideas Brain-wide
 * and a launch pass started the best-ranked fitting ideas Brain-wide, a few
 * per tick — so an older goal's deeper, better-ranked backlog took every turn
 * and a new goal waited for it to empty, though its own grant had room.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { createGoal, listGoals, revokeGoal } from '../server/repos/russellAuthority.ts';
import { createProject, getProject } from '../server/repos/projects.ts';
import { createCandidate, getCandidate, recordJudgment } from '../server/repos/russellCandidates.ts';
import { SLOT_FILL_PER_TICK, GOAL_JUDGMENTS_PER_TICK, nextLaunchable, unjudgedGoalIdeas } from '../server/services/russell/loop.ts';

let userId = '';
let n = 0;

beforeEach(async () => {
  await freshProject();
  userId = (
    await createUser({
      email: `turns-${Math.random().toString(36).slice(2, 10)}@example.test`,
      displayName: 'Test person',
      password: 'correct horse battery staple',
    })
  ).id;
});

afterEach(async () => {
  await teardown();
});

/** A project with a research grant and a live, person-set goal. */
async function goalProject(name: string, maxConcurrent: number): Promise<{ projectId: string; goalId: string }> {
  const projectId = (await createProject({ name: `${name} ${Math.random().toString(36).slice(2, 8)}` })).id;
  await createGoal({
    projectId,
    ownerUserId: userId,
    createdByUserId: userId,
    name: `${name} research`,
    allowedWork: ['RESEARCH'],
    maxMissions: 100,
    maxFragments: 100,
    maxConcurrent,
    maxProbes: 1,
  });
  const goalId = `wst_${(++n).toString(16).padStart(8, '0')}turns`;
  const now = new Date().toISOString();
  await getDb().run(
    `INSERT INTO workstreams (id, project_id, title, intent, purpose, target_metric, target_amount_cents, target_currency, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'REVENUE_DIRECT', 'SETTLED_CASH', 1000000, 'USD', ?, ?)`,
    [goalId, projectId, `Earn for ${name}`, `Earn for ${name}`, now, now],
  );
  return { projectId, goalId };
}

/** An idea the goal pursues (as `startValidations` links a route dive), created at `at`. */
async function goalIdea(
  goal: { projectId: string; goalId: string },
  title: string,
  at: string,
  judged: 'MUST_DO' | 'WORTH_DOING' | null,
): Promise<string> {
  const candidate = await createCandidate({ projectId: goal.projectId, title, statement: `establish ${title} from published sources` });
  await getDb().run(`UPDATE russell_candidates SET created_at = ? WHERE id = ?`, [at, candidate.id]);
  await getDb().run(
    `INSERT INTO workstream_links (id, workstream_id, kind, ref, relation, recorded_by, created_at)
     VALUES (?, ?, 'CANDIDATE', ?, 'PURSUES', 'BRAIN', ?)`,
    [`wsl_${++n}`, goal.goalId, candidate.id, at],
  );
  if (judged) {
    await recordJudgment({
      candidateId: candidate.id,
      state: 'QUEUED',
      priority: judged,
      reason: 'test',
      judgment: { missionSpec: { projectId: goal.projectId, objective: title } },
    });
  }
  return candidate.id;
}

const hoursAgo = (h: number, i = 0) => new Date(Date.now() - h * 3_600_000 + i * 1000).toISOString();

describe('a fresh goal beside an older goal’s backlog', () => {
  // Free-form evidence uses the same goal tier as ordinary linked ideas and loses that tier when paused or withdrawn.
  it('prioritizes research linked to a live free-form objective through judging and launch', async () => {
    // The suite opens a fresh database before each case and tears it down afterward.
    const { sendNeeds } = await import('../server/services/quant/needs.ts');
    const { objectiveScope } = await import('../server/services/goals/objectivePlan.ts');
    const older = await goalProject('older research backlog', 5);
    const objective = await goalProject('accessibility migration', 5);
    await getDb().run(`UPDATE workstreams SET purpose = 'LONG_TERM', target_metric = NULL, target_amount_cents = NULL, target_currency = NULL WHERE id = ?`, [objective.goalId]);
    const targeted = await goalIdea(older, 'older linked research', hoursAgo(25), null);
    for (let i = 0; i < GOAL_JUDGMENTS_PER_TICK; i += 1) await goalIdea(older, `older ${i}`, hoursAgo(24, i), null);
    const question = { subject: 'published caption requirements', question: 'Which published standards govern the captions?', route: 'RESEARCH' as const, permissions: [] };
    const [delivery] = await sendNeeds({ projectId: objective.projectId, actorRef: 'BRAIN', graphScope: objectiveScope(objective.goalId), needs: [question] });
    const [unrelated] = await sendNeeds({ projectId: objective.projectId, actorRef: 'BRAIN', graphScope: objectiveScope(older.goalId), needs: [question] });
    expect(delivery).toMatchObject({ sent: true, to: 'RESEARCH_CANDIDATE' });
    expect(unrelated).toMatchObject({ sent: true, to: 'RESEARCH_CANDIDATE' });
    if (!delivery?.sent || !unrelated?.sent) throw new Error('Expected research candidates');

    const { GOAL_TIER_NONE, goalFirstSql, goalIdeaSql, objectiveQuestionSql } = await import('../server/services/goals/goalWork.ts');
    const rank = async (id: string) => {
      // point_owned reads the same membership through the enqueue caller's
      // narrow scope. It must agree with the bulk classification for each idea.
      const row = await getDb().get<{ objective: number | boolean; owned: number | boolean; point_owned: number | boolean; tier: number }>(
        `SELECT ${objectiveQuestionSql('c')} AS objective, ${goalIdeaSql('c')} AS owned,
                ${goalIdeaSql('c', true)} AS point_owned, ${goalFirstSql('c')} AS tier FROM russell_candidates c WHERE c.id = ?`,
        [id],
      );
      expect(Boolean(row?.point_owned)).toBe(Boolean(row?.owned));
      return { objective: Boolean(row?.objective), owned: Boolean(row?.owned), tier: Number(row?.tier) };
    };
    expect(await rank(delivery.ref)).toEqual({ objective: true, owned: true, tier: 3 });
    expect(await rank(unrelated.ref)).toEqual({ objective: false, owned: false, tier: GOAL_TIER_NONE });
    expect(await rank(targeted)).toEqual({ objective: false, owned: true, tier: 3 });
    const { compileMission } = await import('../server/services/russell/compiler.ts');
    const project = (await getProject(objective.projectId))!;
    const compile = async (candidateId: string) => compileMission({
      candidate: (await getCandidate(candidateId))!,
      project,
      archive: { claimsConsidered: 0, contradicting: [] },
    });
    const compiled = await compile(delivery.ref);
    expect(compiled).toMatchObject({ ok: true, mission: { envelopeId: 'RUSSELL_OBJECTIVE_EVIDENCE_V1' } });
    if (!compiled.ok) throw new Error(compiled.reason);
    const { envelopeAvailable, getApprovalEnvelope, planFitsEnvelope } = await import('../server/services/research/approvalEnvelope.ts');
    const envelope = getApprovalEnvelope(compiled.mission.envelopeId)!;
    const orchestration = { assignment: compiled.mission.spec.assignment } as ResearchOrchestration;
    const fragments = compiled.mission.fragments as unknown as ResearchFragment[];
    expect(planFitsEnvelope({ envelope, orchestration, fragments })).toMatchObject({ fits: true });
    expect(await envelopeAvailable({ envelope, projectId: project.id, projectSlug: project.slug, orchestrationId: 'unlinked' }))
      .toMatchObject({ available: false });
    expect(planFitsEnvelope({
      envelope, orchestration,
      fragments: [{ ...fragments[0]!, question: 'Contact the provider to ask for private records.' }],
    })).toMatchObject({ fits: false });
    expect(await compile(unrelated.ref)).toMatchObject({ ok: false });

    const queue = (await unjudgedGoalIdeas(GOAL_JUDGMENTS_PER_TICK)).map(({ id }) => id);
    expect(queue).toContain(delivery.ref);
    expect(queue).not.toContain(unrelated.ref);
    for (const candidateId of [delivery.ref, unrelated.ref]) {
      await recordJudgment({ candidateId, state: 'QUEUED', priority: 'WORTH_DOING', reason: 'test', judgment: { missionSpec: { projectId: objective.projectId, objective: question.question } } });
    }
    expect((await nextLaunchable(2))[0]).toMatchObject({ candidateId: delivery.ref, fitsFreeSlot: true });
    const { createLayer } = await import('../server/repos/layers.ts');
    const { launch } = await import('../server/services/russell/launch.ts');
    const layer = await createLayer({ projectId: project.id, name: 'Planning evidence', orderIndex: 0 });
    const launched = await launch({
      ...compiled.mission.spec,
      projectId: project.id,
      layerId: layer.id,
      candidateId: delivery.ref,
      envelopeId: envelope.id,
      plan: compiled.mission.fragments,
      visibility: 'SHARED',
      authorizedBy: userId,
      startedBy: { kind: 'BRAIN', id: 'BRAIN' },
    });
    expect(launched, launched.reason).toMatchObject({ ok: true, mission: { orchestrationId: expect.any(String) } });
    expect(await envelopeAvailable({
      envelope, projectId: project.id, projectSlug: project.slug, orchestrationId: launched.mission!.orchestrationId!,
    })).toMatchObject({ available: true });

    await getDb().run("UPDATE cash_needs SET state = 'WITHDRAWN' WHERE candidate_id = ?", [delivery.ref]);
    expect(await rank(delivery.ref)).toEqual({ objective: false, owned: false, tier: GOAL_TIER_NONE });
    await getDb().run("UPDATE cash_needs SET state = 'OPEN' WHERE candidate_id = ?", [delivery.ref]);
    await getDb().run('UPDATE workstreams SET paused_at = ? WHERE id = ?', [hoursAgo(1), objective.goalId]);
    expect(await rank(delivery.ref)).toEqual({ objective: false, owned: false, tier: GOAL_TIER_NONE });
    expect(await compile(delivery.ref)).toMatchObject({ ok: false });
    await getDb().run('UPDATE workstreams SET paused_at = NULL WHERE id = ?', [objective.goalId]);
    const [grant] = await listGoals(objective.projectId);
    expect(await revokeGoal({ goalId: grant!.id, actorUserId: userId, reason: 'End the test research grant' })).toBe(true);
    expect(await compile(delivery.ref)).toMatchObject({ ok: false });
  });

  it('gets a launch in the first tick’s fill though the older goal’s ideas rank higher', async () => {
    const older = await goalProject('older goal', 20);
    const fresh = await goalProject('fresh goal', 6);
    // More better-ranked, older ideas than a tick fills, all fitting free slots.
    for (let i = 0; i < SLOT_FILL_PER_TICK + 3; i += 1) await goalIdea(older, `older ${i}`, hoursAgo(24, i), 'MUST_DO');
    const diveA = await goalIdea(fresh, 'dive a', hoursAgo(2, 0), 'WORTH_DOING');
    const diveB = await goalIdea(fresh, 'dive b', hoursAgo(2, 1), 'WORTH_DOING');

    const window = await nextLaunchable(50);
    const fill = window.filter((entry) => entry.fitsFreeSlot).slice(0, SLOT_FILL_PER_TICK).map((entry) => entry.candidateId);
    // The fresh goal's best dive is in this tick's fill, second only to the older goal's best.
    expect(fill.slice(0, 2)).toContain(diveA);
    // Each project's second idea comes only after every project's first.
    expect(fill.slice(2, 4)).toContain(diveB);
    // Both grants still bound what fits: nothing beyond the window's free slots is marked.
    expect(window.filter((entry) => entry.fitsFreeSlot)).toHaveLength(SLOT_FILL_PER_TICK + 3 + 2);
  });

  it('is judged in the first tick though the older goal has more unjudged ideas than a tick judges', async () => {
    const older = await goalProject('older goal', 5);
    const fresh = await goalProject('fresh goal', 5);
    for (let i = 0; i < GOAL_JUDGMENTS_PER_TICK * 3; i += 1) await goalIdea(older, `older ${i}`, hoursAgo(24, i), null);
    const dive = await goalIdea(fresh, 'dive', hoursAgo(1), null);

    const picked = (await unjudgedGoalIdeas(GOAL_JUDGMENTS_PER_TICK)).map((one) => one.id);
    expect(picked).toHaveLength(GOAL_JUDGMENTS_PER_TICK);
    expect(picked).toContain(dive);
  });

  it('keeps per-project turns and sequence tie breaks at the judgment cutoff', async () => {
    const older = await goalProject('first project with tied ideas', 3);
    const newer = await goalProject('second project with tied ideas', 3);
    const at = hoursAgo(2);
    const first = await goalIdea(older, 'first project first marked idea', at, null);
    const second = await goalIdea(older, 'first project second marked idea', at, null);
    const third = await goalIdea(newer, 'second project first marked idea', at, null);
    const fourth = await goalIdea(newer, 'second project second marked idea', at, null);

    expect((await unjudgedGoalIdeas(3)).map(({ id }) => id)).toEqual([first, third, second]);
    expect((await unjudgedGoalIdeas(4)).map(({ id }) => id)).toEqual([first, third, second, fourth]);
  });

  it("holds no cancelled or paused goal's backlog in the goal queue ahead of a live goal (fresh batch, 2026-11-26)", async () => {
    // The production shape: the backlog is the goal's price questions (`sendPortfolioNeeds`), matched as goal work by how they were made.
    const { sendPortfolioNeeds } = await import('../server/services/goals/portfolioNeeds.ts');
    const unpriced = [1, 2, 3].map((k) => ({ population: `pop_${k}`, buyer: `buyers number ${k}`, designs: 3, arrangementKey: `k${k}`, label: `Design ${k}`, question: `What does one buyer described as "buyers number ${k}" pay, in USD, for one purchase? Look for published price lists.` }));
    const portfolio = { best: null, causal: null, marketHistory: [], unpriced } as never;
    const stopped = await goalProject('cancelled goal', 5);
    const paused = await goalProject('paused goal', 5);
    const live = await goalProject('live goal', 5);
    await sendPortfolioNeeds({ goalId: stopped.goalId, projectId: stopped.projectId, portfolio });
    await sendPortfolioNeeds({ goalId: paused.goalId, projectId: paused.projectId, portfolio });
    const first = await goalIdea(live, 'live dive', hoursAgo(1), null);
    await getDb().run(`UPDATE workstreams SET cancelled_at = ? WHERE id = ?`, [hoursAgo(2), stopped.goalId]);
    await getDb().run(`UPDATE workstreams SET paused_at = ? WHERE id = ?`, [hoursAgo(2), paused.goalId]);
    const stoppedIdeas = (await getDb().all<{ id: string }>(`SELECT id FROM russell_candidates WHERE project_id IN (?, ?)`, [stopped.projectId, paused.projectId])).map((one) => one.id);
    expect(stoppedIdeas.length).toBeGreaterThan(0);

    const queue = (await unjudgedGoalIdeas(40)).map((one) => one.id);
    expect(queue).toContain(first);
    expect(queue.filter((id) => stoppedIdeas.includes(id))).toEqual([]);
  });

  it("launches a live goal's judged idea before a paused goal's judged price questions (fresh batch launch window, 2026-11-26)", async () => {
    // Production shape (planningEval launching, 09:45Z): 30 live goals' 143 judged ideas with free slots launched none in 3 h,
    // while paused and ended goals' price questions and rounds, ranked as goal work, took every tick's fill.
    const { sendPortfolioNeeds } = await import('../server/services/goals/portfolioNeeds.ts');
    const unpriced = [1, 2, 3].map((k) => ({ population: `pop_${k}`, buyer: `buyers number ${k}`, designs: 3, arrangementKey: `k${k}`, label: `Design ${k}`, question: `What does one buyer described as "buyers number ${k}" pay, in USD, for one purchase? Look for published price lists.` }));
    const portfolio = { best: null, causal: null, marketHistory: [], unpriced } as never;
    const paused = await goalProject('paused goal', 5);
    const live = await goalProject('live goal', 5);
    await sendPortfolioNeeds({ goalId: paused.goalId, projectId: paused.projectId, portfolio });
    const pausedIdeas = (await getDb().all<{ id: string }>(`SELECT id FROM russell_candidates WHERE project_id = ?`, [paused.projectId])).map((one) => one.id);
    expect(pausedIdeas.length).toBeGreaterThan(0);
    for (const id of pausedIdeas) {
      await recordJudgment({ candidateId: id, state: 'QUEUED', priority: 'MUST_DO', reason: 'test', judgment: { missionSpec: { projectId: paused.projectId, objective: id } } });
    }
    const liveIdea = await goalIdea(live, 'live dive', hoursAgo(1), 'WORTH_DOING');
    await getDb().run(`UPDATE workstreams SET paused_at = ? WHERE id = ?`, [hoursAgo(2), paused.goalId]);

    const window = (await nextLaunchable(50)).filter((entry) => entry.fitsFreeSlot).map((entry) => entry.candidateId);
    expect(window).toContain(liveIdea);
    expect(window[0]).toBe(liveIdea);
  });
});
