import { expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID, SYSTEM_COMMERCIAL_PROJECT_SLUG } from '../server/domain/systemCommercialScope.ts';
import { createNode, openIndustryRound } from '../server/repos/industry.ts';
import { listLayers } from '../server/repos/layers.ts';
import { createProject } from '../server/repos/projects.ts';
import { createOrchestration } from '../server/repos/research.ts';
import { createCandidate, recordJudgment } from '../server/repos/russellCandidates.ts';
import { launchMission, linkMission } from '../server/repos/russellMissions.ts';
import { createRun } from '../server/repos/runs.ts';
import { standingBootstrapLines } from '../scripts/goalsCli.ts';

it('reports the reserved bootstrap before a packet exists and refuses cross-project links', async () => {
  const { project: { id: projectId } } = await freshProject();
  await expect(standingBootstrapLines(projectId)).rejects.toThrow('Standing bootstrap requires the reserved --project');
  const reserved = SYSTEM_COMMERCIAL_PROJECT_ID;
  await createProject({ name: 'Standing commercial research', slug: SYSTEM_COMMERCIAL_PROJECT_SLUG }, reserved);
  const bootstrap = async () => {
    const line = (await standingBootstrapLines(reserved)).at(-1)!;
    expect(line).toMatch(/^GB2_BOOTSTRAP /);
    return JSON.parse(line.slice('GB2_BOOTSTRAP '.length)) as unknown;
  };
  expect(await bootstrap()).toBeNull();
  const older = await createCandidate({ projectId: reserved, title: 'Historical bootstrap', statement: 'An older round.' });
  const { round: historical } = await openIndustryRound({
    projectId: reserved, purpose: 'BOOTSTRAP', nodeId: null, cashModeId: null, candidateId: older.id, round: 1,
  });
  await getDb().run('UPDATE industry_rounds SET opened_at = ? WHERE id = ?', ['2026-01-01T00:00:00.000Z', historical.id]);

  const candidate = await createCandidate({ projectId: reserved, title: 'Bootstrap', statement: 'Map the standing research scope.' });
  const { round } = await openIndustryRound({
    projectId: reserved, purpose: 'BOOTSTRAP', nodeId: null, cashModeId: null, candidateId: candidate.id, round: 2,
  });
  const exactRound = { id: round.id, purpose: 'BOOTSTRAP', state: 'OPEN', openedAt: round.openedAt };
  expect(await bootstrap()).toEqual({
    round: exactRound,
    candidate: {
      id: candidate.id, state: 'CAPTURED', priority: null, ordinal: null, reason: null,
      judgment: { decidedBy: null, refusal: null, blockedBy: null }, missionSpecPresent: false,
      createdAt: candidate.createdAt, updatedAt: candidate.updatedAt,
    },
    mission: null,
  });

  const refusal = 'The test compiler could not classify this scope.';
  await recordJudgment({
    candidateId: candidate.id, state: 'PARKED', priority: 'PARKED', reason: refusal,
    judgment: { decidedBy: 'COMPILER', refusal, blockedBy: 'The fixture scope lacks a matching profile.' },
  });
  expect(await bootstrap()).toMatchObject({
    round: exactRound, candidate: {
      state: 'PARKED', priority: 'PARKED', reason: refusal, missionSpecPresent: false,
      judgment: { decidedBy: 'COMPILER', refusal, blockedBy: 'The fixture scope lacks a matching profile.' },
    }, mission: null,
  });

  await recordJudgment({
    candidateId: candidate.id, state: 'QUEUED', priority: 'WORTH_DOING', ordinal: 4, reason: 'Test specification',
    judgment: { decidedBy: 'COMPILER', missionSpec: { assignment: 'This fixture prose must not be printed.' } },
  });
  const queued = {
    id: candidate.id, state: 'QUEUED', priority: 'WORTH_DOING', ordinal: 4, reason: 'Test specification',
    judgment: { decidedBy: 'COMPILER', refusal: null, blockedBy: null }, missionSpecPresent: true,
    createdAt: candidate.createdAt, updatedAt: expect.any(String),
  };
  expect(await bootstrap()).toEqual({ round: exactRound, candidate: queued, mission: null });

  const { mission } = await launchMission({
    projectId: reserved, visibility: 'SHARED', objective: 'Bootstrap', whyNow: 'Test', idempotencyKey: 'bootstrap-report', candidateId: candidate.id,
  });
  const pending = {
    id: mission.id, state: 'PLANNED', createdAt: mission.createdAt, updatedAt: expect.any(String), completedAt: null,
    orchestrationId: null, packet: null,
  };
  expect(await bootstrap()).toEqual({ round: exactRound, candidate: queued, mission: pending });

  const layer = (await listLayers(projectId))[0]!;
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'test' });
  const packet = await createOrchestration({
    projectId, layerId: layer.id, runId: run.id, title: 'Test packet', assignment: 'Test assignment', provider: 'WORKER', autoApprove: false,
  });
  await linkMission({ missionId: mission.id, orchestrationId: packet.id });
  expect(await bootstrap()).toEqual({ round: exactRound, candidate: queued, mission: pending });
  await getDb().run('UPDATE research_orchestrations SET project_id = ? WHERE id = ?', [reserved, packet.id]);
  expect(await bootstrap()).toEqual({
    round: exactRound, candidate: queued, mission: {
      ...pending, orchestrationId: packet.id, packet: {
        state: packet.status, createdAt: packet.createdAt, updatedAt: packet.updatedAt, completedAt: packet.completedAt,
      },
    },
  });
  expect(await standingBootstrapLines(reserved)).toContain(`GB2 serving revision ${process.env['BRAIN_REVISION'] ?? 'UNKNOWN'}`);
  await getDb().run('UPDATE research_orchestrations SET fixture = 1 WHERE id = ?', [packet.id]);
  expect(await bootstrap()).toEqual({ round: exactRound, candidate: queued, mission: pending });
  await getDb().run('UPDATE research_orchestrations SET fixture = 0 WHERE id = ?', [packet.id]);

  await getDb().run('UPDATE russell_missions SET project_id = ? WHERE id = ?', [projectId, mission.id]);
  expect(await bootstrap()).toEqual({ round: exactRound, candidate: queued, mission: null });
  await getDb().run('UPDATE russell_missions SET project_id = ? WHERE id = ?', [reserved, mission.id]);
  await getDb().run('UPDATE russell_candidates SET project_id = ? WHERE id = ?', [projectId, candidate.id]);
  expect(await bootstrap()).toEqual({ round: exactRound, candidate: null, mission: null });
});

it('reads the latest standing SCAN before and after a mission is linked', async () => {
  await freshProject();
  const projectId = SYSTEM_COMMERCIAL_PROJECT_ID;
  await createProject({ name: 'Standing commercial research', slug: SYSTEM_COMMERCIAL_PROJECT_SLUG }, projectId);
  const scan = async () => {
    const line = (await standingBootstrapLines(projectId)).find((entry) => entry.startsWith('GB2_SCAN '))!;
    return JSON.parse(line.slice('GB2_SCAN '.length));
  };
  expect(await scan()).toBeNull();
  const { node } = await createNode({ projectId, parentId: null, kind: 'SECTOR', name: 'Fixture industry', origin: 'SEED' });
  const candidate = await createCandidate({ projectId, title: 'Fixture scan', statement: 'Find a sourced commercial opening.' });
  const { round } = await openIndustryRound({
    projectId, purpose: 'SCAN', nodeId: node.id, bucketId: 'fixture', cashModeId: null, candidateId: candidate.id, round: 1,
  });
  expect(await scan()).toMatchObject({
    round: { id: round.id, nodeId: node.id, purpose: 'SCAN', state: 'OPEN', number: 1 },
    candidate: { id: candidate.id, state: 'CAPTURED' }, mission: null, eligible: false,
  });
  const { mission } = await launchMission({
    projectId, visibility: 'SHARED', objective: 'Fixture scan', whyNow: 'Test', idempotencyKey: 'scan-report', candidateId: candidate.id,
  });
  expect(await scan()).toMatchObject({
    round: { id: round.id }, candidate: { id: candidate.id }, mission: { id: mission.id, state: 'PLANNED', packet: null },
  });
});


it('keeps the bootstrap receipt when the separate SCAN lineage read fails', async () => {
  await freshProject();
  const projectId = SYSTEM_COMMERCIAL_PROJECT_ID;
  await createProject({ name: 'Standing commercial research', slug: SYSTEM_COMMERCIAL_PROJECT_SLUG }, projectId);
  const before = await standingBootstrapLines(projectId);
  const db = getDb();
  const read = db.get.bind(db);
  const intercepted = vi.spyOn(db, 'get').mockImplementation(async (sql, params) => {
    if (sql.includes('FROM industry_rounds') && params?.[1] === 'SCAN') throw new Error('fixture read failed');
    return read(sql, params);
  });
  try {
    const lines = await standingBootstrapLines(projectId);
    expect(lines).toContain('GB2_SCAN {"error":"SCAN_LINEAGE_READ_FAILED"}');
    expect(lines.filter((line) => !line.startsWith('GB2_SCAN ')))
      .toEqual(before.filter((line) => !line.startsWith('GB2_SCAN ')));
  } finally {
    intercepted.mockRestore();
  }
});
