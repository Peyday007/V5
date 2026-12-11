import { expect, it } from 'vitest';
import { freshProject, postgresTestConnection } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID, SYSTEM_COMMERCIAL_PROJECT_SLUG } from '../server/domain/systemCommercialScope.ts';
import { closeIndustryRound, createNode, openIndustryRound } from '../server/repos/industry.ts';
import { recordCashEvent } from '../server/repos/cashMode.ts';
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
  const filed = async () => {
    const line = (await standingBootstrapLines(reserved)).find((entry) => entry.startsWith('GB2_FILED_FOLLOWUP '))!;
    return JSON.parse(line.slice('GB2_FILED_FOLLOWUP '.length)) as unknown;
  };
  expect(await bootstrap()).toBeNull();
  expect(await filed()).toEqual({ status: 'BOOTSTRAP_UNSETTLED' });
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

  const db = getDb();
  await db.run('UPDATE russell_candidates SET project_id = ? WHERE id = ?', [reserved, candidate.id]);
  await db.run("UPDATE russell_missions SET state = 'DONE' WHERE id = ?", [mission.id]);
  await db.run("UPDATE research_orchestrations SET status = 'COMPLETE', completed_at = ? WHERE id = ?", [round.openedAt, packet.id]);
  await closeIndustryRound({ id: round.id, to: 'HARVESTED', found: 1 });
  expect(await filed()).toEqual({ status: 'READ', packetId: packet.id, nodes: [], settledFollowups: [], truncated: false });

  const insertSource = async (id: string, orchestrationId: string, sourceUrl: string) => {
    await db.run(`INSERT INTO research_claims (id, orchestration_id, pass_key, claim, source_url, sourced, accepted, content_hash, created_at)
                  VALUES (?, ?, 'RESEARCH', 'Fixture claim', ?, 1, 1, ?, ?)`, [id, orchestrationId, sourceUrl, id, round.openedAt]);
  };
  const bootstrapClaim = { id: 'clm_bootstrap_fixture', url: 'https://example.test/sectors?token=fixture-not-to-print#private-fragment' };
  await insertSource(bootstrapClaim.id, packet.id, bootstrapClaim.url);
  const { node } = await createNode({ projectId: reserved, parentId: null, kind: 'SECTOR', name: 'Fixture sector', origin: 'BOOTSTRAP', sourceClaimId: bootstrapClaim.id });
  const next = await createCandidate({ projectId: reserved, title: 'Follow-up', statement: 'Investigate this filed sector.' });
  const { round: followup } = await openIndustryRound({ projectId: reserved, cashModeId: null, nodeId: node.id, purpose: 'SCAN', bucketId: 'fixture', candidateId: next.id, round: 1 });
  const { mission: nextMission } = await launchMission({ projectId: reserved, visibility: 'SHARED', objective: 'Follow-up', whyNow: 'Fixture', idempotencyKey: 'bootstrap-followup', candidateId: next.id });
  const nextPacket = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: 'Follow-up packet', assignment: 'Fixture', provider: 'WORKER' });
  await db.run('UPDATE research_orchestrations SET project_id = ? WHERE id = ?', [reserved, nextPacket.id]);
  await linkMission({ missionId: nextMission.id, orchestrationId: nextPacket.id });
  await db.run("UPDATE russell_missions SET state = 'DONE' WHERE id = ?", [nextMission.id]);
  await db.run("UPDATE research_orchestrations SET status = 'COMPLETE', completed_at = ? WHERE id = ?", [followup.openedAt, nextPacket.id]);
  const followupClaim = { id: 'clm_followup_fixture', url: 'https://example.test/buyers' };
  await insertSource(followupClaim.id, nextPacket.id, followupClaim.url);
  await closeIndustryRound({ id: followup.id, to: 'HARVESTED', found: 1 });
  const event = { projectId: reserved, kind: 'INDUSTRY_ROUND_OPENED', summary: 'Opened', detail: { roundId: followup.id, candidateId: next.id, nodeId: node.id } };
  await recordCashEvent({ ...event, actorRef: 'PERSON' });
  expect(await filed()).toMatchObject({ settledFollowups: [{ id: followup.id, brainOpeningRecorded: false }] });
  await recordCashEvent({ ...event, actorRef: 'BRAIN' });
  expect(await filed()).toEqual({
    status: 'READ', packetId: packet.id, truncated: false,
    nodes: [{ id: node.id, claimId: bootstrapClaim.id, sourceUrl: 'https://example.test/sectors?token=REDACTED', filedAt: node.createdAt }],
    settledFollowups: [{
      id: followup.id, nodeId: node.id, purpose: 'SCAN', candidateId: next.id, missionId: nextMission.id, packetId: nextPacket.id,
      openedAt: followup.openedAt, harvestedAt: expect.any(String), found: 1, openedAfterBootstrapCompletion: true, brainOpeningRecorded: true,
      source: { claimId: followupClaim.id, sourceUrl: followupClaim.url },
    }],
  });
  await db.run('UPDATE research_orchestrations SET fixture = 1 WHERE id = ?', [nextPacket.id]);
  expect(await filed()).toMatchObject({ settledFollowups: [] });

  const postgres = postgresTestConnection();
  if (postgres) {
    const { Client } = await import('pg');
    const blocker = new Client({ connectionString: postgres.connectionString });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(`LOCK TABLE "${postgres.schema}".industry_nodes IN ACCESS EXCLUSIVE MODE`);
      await db.transaction(async () => {
        await db.get("SELECT set_config('statement_timeout', '200', true)");
        expect(await filed()).toEqual({ status: 'UNMEASURED' });
        expect(await db.get("SELECT setting FROM pg_settings WHERE name = 'statement_timeout'")).toMatchObject({ setting: '200' });
        expect(await db.get('SELECT 1 AS alive')).toMatchObject({ alive: 1 });
      });
    } finally {
      await blocker.end();
    }
  }
});
