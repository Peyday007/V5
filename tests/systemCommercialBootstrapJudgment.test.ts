import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
import { createUser } from '../server/repos/identity.ts';
import { revokeGoal } from '../server/repos/russellAuthority.ts';
import { createCandidate, getCandidate, recordJudgment } from '../server/repos/russellCandidates.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { GOAL_JUDGMENTS_MAX_PER_TICK, judgeUnjudgedCandidates, prepareOrdinaryJudgments, runPass, unjudgedGoalIdeas } from '../server/services/russell/loop.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { freshProject, teardown } from './helpers.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await teardown();
});

it('gives a live standing bootstrap a bounded judgment turn without starving the existing ordinary queue', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  const { project } = await freshProject();
  const ordinary = [];
  for (let index = 0; index <= GOAL_JUDGMENTS_MAX_PER_TICK; index++) {
    ordinary.push(await createCandidate({
      title: `Older idea ${index}`,
      statement: `A distinct older ordinary question ${index}`,
      projectId: project.id,
      visibility: 'SHARED',
    }));
  }
  const authority = await provisionSystemCommercialDiscoveryAuthority();
  const stray = await createCandidate({
    title: 'Unattached idea in the standing project',
    statement: 'An unrelated candidate cannot inherit the bootstrap turn',
    projectId: SYSTEM_COMMERCIAL_PROJECT_ID,
    visibility: 'SHARED',
  });
  const [opened] = (await runIndustryKernel(SYSTEM_COMMERCIAL_PROJECT_ID)).opened;
  expect(opened).toMatchObject({ purpose: 'BOOTSTRAP' });
  const candidateId = opened!.candidateId;
  expect(await getCandidate(candidateId)).toMatchObject({ state: 'CAPTURED', priority: null });
  const goals = await unjudgedGoalIdeas(GOAL_JUDGMENTS_MAX_PER_TICK);
  expect(goals).toEqual([]);
  const offered: string[] = [];
  // A transient failure can return without a judgment. The next pass must still give ordinary
  // work its normal turn even when the same bootstrap candidate remains unjudged.
  const stillUnjudged = async (id: string) => { offered.push(id); };
  await judgeUnjudgedCandidates(1, stillUnjudged);
  expect(offered).toEqual([candidateId]);
  await judgeUnjudgedCandidates(1, stillUnjudged);
  expect(offered).toEqual([candidateId, ordinary[0]!.id]);

  offered.length = 0;
  const report = { passFailures: [] };
  const read = vi.spyOn(getDb(), 'get').mockRejectedValueOnce(new Error('Standing bootstrap lookup failed'));
  expect(await runPass(report, 'judge-unjudged', () => judgeUnjudgedCandidates(1, stillUnjudged))).toBe(false);
  expect(report.passFailures).toEqual([{ pass: 'judge-unjudged', error: 'Standing bootstrap lookup failed' }]);
  expect(offered).toEqual([ordinary[0]!.id]);
  await judgeUnjudgedCandidates(1, stillUnjudged);
  expect(offered).toEqual([ordinary[0]!.id, ordinary[0]!.id]);
  expect(read).toHaveBeenCalledTimes(1);
  read.mockRestore();

  offered.length = 0;
  vi.stubEnv('BRAIN_GB2_STOP', '1');
  await judgeUnjudgedCandidates(1, stillUnjudged);
  expect(offered).toEqual([ordinary[0]!.id]);
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  const admin = await createUser({
    email: 'standing-judgment-admin@example.test',
    displayName: 'Standing judgment test admin',
    password: 'correct horse battery staple',
    isBrainAdmin: true,
  });
  expect(await revokeGoal({ goalId: authority!.grantId, actorUserId: admin.id, reason: 'Stop research' })).toBe(true);
  await judgeUnjudgedCandidates(1, stillUnjudged);
  expect(offered).toEqual([ordinary[0]!.id, ordinary[0]!.id]);
  expect(offered).not.toContain(stray.id);
  expect(await unjudgedGoalIdeas(GOAL_JUDGMENTS_MAX_PER_TICK)).toEqual(goals);

  // A goal pass can update candidates between ordinary selection and execution.
  const earlierTurn = await prepareOrdinaryJudgments(1, goals);
  await recordJudgment({
    candidateId: ordinary[0]!.id, state: 'PARKED', priority: 'PARKED', reason: 'Judged after selection', judgment: {},
  });
  offered.length = 0;
  await earlierTurn(stillUnjudged);
  await judgeUnjudgedCandidates(1, stillUnjudged);
  expect(offered).toEqual([ordinary[0]!.id, ordinary[1]!.id]);
});

it('stores the normal standing mission specification even when the broad goal ranking times out', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  await freshProject();
  await provisionSystemCommercialDiscoveryAuthority();
  const [opened] = (await runIndustryKernel(SYSTEM_COMMERCIAL_PROJECT_ID)).opened;
  expect(opened).toMatchObject({ purpose: 'BOOTSTRAP' });
  const db = getDb();
  const all = db.all.bind(db);
  const broadTimeout = new Error('canceling statement due to statement timeout');
  let timedOut = false;
  vi.spyOn(db, 'all').mockImplementation((sql, params) => {
    if (sql.includes('SELECT w.id FROM (') && sql.includes('ROW_NUMBER() OVER (') && sql.includes('PARTITION BY c.project_id')) {
      timedOut = true;
      return Promise.reject(broadTimeout);
    }
    return all(sql, params);
  });
  const report = { passFailures: [] };
  expect(await runPass(report, 'judge-unjudged', () => judgeUnjudgedCandidates(1, async (id) => {
    expect(id).toBe(opened!.candidateId);
    expect(await judgeCandidate(id)).toMatchObject({ ok: true });
  }))).toBe(false);
  expect(timedOut).toBe(true);
  expect(report.passFailures).toEqual([{ pass: 'judge-unjudged', error: expect.stringContaining(broadTimeout.message) }]);
  expect(await getCandidate(opened!.candidateId)).toMatchObject({
    state: 'QUEUED',
    judgment: { missionSpec: { projectId: SYSTEM_COMMERCIAL_PROJECT_ID, envelopeId: 'RUSSELL_INDUSTRY_MAP_V1' } },
  });
});
