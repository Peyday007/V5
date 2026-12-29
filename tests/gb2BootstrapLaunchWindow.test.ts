import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
import { closeIndustryRound, createNode } from '../server/repos/industry.ts';
import { createUser } from '../server/repos/identity.ts';
import { createGoal, releaseReservation, reserve, revokeGoal } from '../server/repos/russellAuthority.ts';
import { createCandidate, getCandidate, recordJudgment } from '../server/repos/russellCandidates.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { hungRussellPasses, nextLaunchable, withReservedBootstrapLaunchTurn } from '../server/services/russell/loop.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { freshProject, teardown } from './helpers.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await teardown();
});

it('offers one existing launch-window position to a ready neutral bootstrap behind fitting live-goal work', async () => {
  await exerciseStandingLaunchWindow('BOOTSTRAP');
});

it('offers one existing launch-window position to a ready standing scan behind fitting live-goal work', async () => {
  await exerciseStandingLaunchWindow('SCAN');
});

async function exerciseStandingLaunchWindow(purpose: 'BOOTSTRAP' | 'SCAN'): Promise<void> {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  const { project } = await freshProject();
  const owner = await createUser({
    email: 'standing-launch-window@example.test', displayName: 'Test owner',
    password: 'correct horse battery staple',
  });
  const windowLimit = 50;
  await createGoal({
    projectId: project.id, ownerUserId: owner.id, createdByUserId: owner.id,
    name: 'Live goal research', allowedWork: ['RESEARCH'], maxConcurrent: windowLimit,
    maxMissions: 100, maxFragments: 100, maxProbes: 0,
  });
  const workstreamId = 'wst_b00757a0a11oper';
  const now = new Date().toISOString();
  const db = getDb();
  await db.run(
    `INSERT INTO workstreams (id, project_id, title, intent, purpose, target_metric, target_amount_cents, target_currency, created_at, updated_at)
     VALUES (?, ?, 'Live goal', 'Earn a target', 'REVENUE_DIRECT', 'SETTLED_CASH', 1000000, 'USD', ?, ?)`,
    [workstreamId, project.id, now, now],
  );
  for (let index = 0; index < windowLimit; index += 1) {
    const idea = await createCandidate({ projectId: project.id, title: `Goal idea ${index}`, statement: `Goal question ${index}` });
    await db.run(
      `INSERT INTO workstream_links (id, workstream_id, kind, ref, relation, recorded_by, created_at)
       VALUES (?, ?, 'CANDIDATE', ?, 'PURSUES', 'BRAIN', ?)`,
      [`wsl_bootstrap_window_${index}`, workstreamId, idea.id, now],
    );
    await recordJudgment({
      candidateId: idea.id, state: 'QUEUED', priority: 'WORTH_DOING', reason: 'Live goal fixture',
      judgment: { missionSpec: { projectId: project.id, objective: idea.title } },
    });
  }

  const grant = await provisionSystemCommercialDiscoveryAuthority();
  const [bootstrap] = (await runIndustryKernel(SYSTEM_COMMERCIAL_PROJECT_ID)).opened;
  let round = bootstrap;
  if (purpose === 'SCAN') {
    await closeIndustryRound({ id: bootstrap!.roundId, to: 'HARVESTED', found: 1 });
    await createNode({ projectId: SYSTEM_COMMERCIAL_PROJECT_ID, parentId: null, kind: 'SECTOR', name: 'Fixture industry', origin: 'SEED' });
    [round] = (await runIndustryKernel(SYSTEM_COMMERCIAL_PROJECT_ID)).opened;
  }
  expect(round).toMatchObject({ purpose });
  const candidateId = round!.candidateId;
  expect(await judgeCandidate(candidateId)).toMatchObject({ ok: true });
  const ordinary = await nextLaunchable(windowLimit);
  expect(ordinary).toHaveLength(windowLimit);
  expect(ordinary.every(({ spec, fitsFreeSlot }) => spec.projectId === project.id && fitsFreeSlot)).toBe(true);
  const wider = await nextLaunchable(windowLimit + 1);
  const reserved = wider.at(-1)!;
  expect(reserved).toMatchObject({ candidateId, fitsFreeSlot: true });

  const report = { passFailures: [] };
  const writes = vi.spyOn(db, 'run');
  const admitted = await withReservedBootstrapLaunchTurn(report, ordinary, windowLimit);
  expect(admitted).toEqual([reserved, ...ordinary.slice(0, windowLimit - 1)]);
  expect(await withReservedBootstrapLaunchTurn(report, ordinary, windowLimit)).toBe(ordinary);
  // A reserved entry already within the window moves once and does not displace a second idea.
  const within = [...ordinary.slice(0, windowLimit - 1), reserved];
  expect(await withReservedBootstrapLaunchTurn(report, within, windowLimit)).toEqual(admitted);
  expect(await withReservedBootstrapLaunchTurn(report, ordinary, windowLimit)).toBe(ordinary);
  expect(await nextLaunchable(windowLimit)).toEqual(ordinary);
  expect(writes).not.toHaveBeenCalled();
  writes.mockRestore();

  const held = await reserve({ goalId: grant!.grantId, kind: 'MISSION', idempotencyKey: 'fixture:standing-launch-window-hold' });
  expect(held.ok).toBe(true);
  expect(await withReservedBootstrapLaunchTurn(report, ordinary, windowLimit)).toBe(ordinary);
  await releaseReservation({ reservationId: held.reservation!.id, reason: 'Fixture released its only slot' });

  vi.stubEnv('BRAIN_GB2_STOP', '1');
  expect(await withReservedBootstrapLaunchTurn(report, ordinary, windowLimit)).toBe(ordinary);
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  expect(report.passFailures).toEqual([]);

  const launchPass = 'reserved-bootstrap-launch-window';
  let releaseLookup!: () => void;
  const blocked = new Promise<undefined>((resolve) => { releaseLookup = () => resolve(undefined); });
  const get = db.get.bind(db);
  const read = vi.spyOn(db, 'get').mockImplementation((sql, params) =>
    sql.includes("r.purpose = 'BOOTSTRAP'") ? blocked : get(sql, params));
  try {
    expect(await withReservedBootstrapLaunchTurn(report, ordinary, windowLimit, 20)).toBe(ordinary);
    expect(report.passFailures).toEqual([
      { pass: launchPass, error: expect.stringContaining('did not settle') },
    ]);
    expect(await withReservedBootstrapLaunchTurn(report, ordinary, windowLimit, 20)).toBe(ordinary);
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    releaseLookup();
    read.mockRestore();
    // Releasing the mocked query does not settle the guarded pass synchronously.
    await vi.waitFor(() => expect(hungRussellPasses()).not.toContain(launchPass));
  }
  const failuresBeforeRevocation = report.passFailures.length;
  expect(await revokeGoal({ goalId: grant!.grantId, actorUserId: owner.id, reason: 'Fixture revoked authority' })).toBe(true);
  expect(await withReservedBootstrapLaunchTurn(report, ordinary, windowLimit)).toBe(ordinary);
  expect(report.passFailures).toHaveLength(failuresBeforeRevocation);
  expect(await getCandidate(candidateId)).toMatchObject({ state: 'QUEUED' });
}
