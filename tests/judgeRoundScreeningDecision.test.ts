/**
 * A judge park the sweep screens out leaves a documented decision behind.
 *
 * Production, 2026-12-03 (OPERATOR:CAPABILITY_BELOW_TARGET:9d36868cc4cca2a8):
 * "No evidence of systematic screening or rejection with documented rationale."
 * `resumeJudgeRound` decided that a parked packet's answer no longer bore on
 * any commercial decision (its cash need settled, asked again elsewhere, or its
 * opening declined or duplicated) and returned that reason to the tick report
 * only. No row recorded the screen, its criterion or its rationale.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createRun } from '../server/repos/runs.ts';
import { createOrchestration, getOrchestration } from '../server/repos/research.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { getMissionByOrchestration, launchMission, linkMission } from '../server/repos/russellMissions.ts';
import { closeRound, listRounds, openRound } from '../server/repos/cashDiscovery.ts';
import {
  JUDGE_SCREEN_EVENT,
  resumeJudgeParkedPackets,
  resumeJudgeRound,
  tallyJudgeRounds,
} from '../server/services/research/judgeRound.ts';

let t: TestProject;
beforeEach(async () => {
  t = await freshProject();
});

async function parkedForNeed(label: string, needState: string): Promise<string> {
  const layer = await t.layerByName('Discovery Logic');
  const run = await createRun({ projectId: t.project.id, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: label });
  const packet = await createOrchestration({ projectId: t.project.id, layerId: layer.id, runId: run.id, title: label, assignment: label, provider: 'WORKER', autoApprove: false });
  const at = new Date().toISOString();
  const audit = `aud_${packet.id}`;
  await getDb().run(`INSERT INTO audits (id, project_id, verdict, created_at) VALUES (?, ?, 'PATCH', ?)`, [audit, t.project.id, at]);
  await getDb().run(
    `UPDATE research_orchestrations SET status = 'NEEDS_HUMAN', verdict = 'PATCH', audit_id = ?,
            failure_reason = 'The judge''s verdict was PATCH: correct the report.', updated_at = ? WHERE id = ?`,
    [audit, at, packet.id],
  );
  const title = `Payer for "${label}"`;
  const candidate = await createCandidate({ projectId: t.project.id, visibility: 'SHARED', title, statement: 'This card cannot be tested without it.' });
  const { mission } = await launchMission({
    projectId: t.project.id, visibility: 'SHARED', objective: title, whyNow: 'test',
    idempotencyKey: `need-${packet.id}`, candidateId: candidate.id,
  });
  await linkMission({ missionId: mission.id, orchestrationId: packet.id });
  await getDb().run(
    `INSERT INTO cash_needs (id, project_id, blocked_action, why_it_matters, recommended_path, setup_effort,
       next_step, state, candidate_id, created_at, updated_at)
     VALUES (?, ?, ?, 'w', 'p', 'e', 'n', ?, ?, ?, ?)`,
    [`cnd_${packet.id}`, t.project.id, title, needState, candidate.id, at, at],
  );
  return packet.id;
}

async function screens(packetId: string): Promise<Array<Record<string, unknown>>> {
  const rows = await getDb().all<{ payload: string }>(
    `SELECT payload FROM project_events WHERE project_id = ? AND event_type = ?`,
    [t.project.id, JUDGE_SCREEN_EVENT],
  );
  return rows
    .map((row) => JSON.parse(row.payload) as Record<string, unknown>)
    .filter((payload) => payload['orchestrationId'] === packetId);
}

describe('judge-round screening', () => {
  it('records the criterion and rationale when a park is screened out, once per audit, and leaves the packet for a person', async () => {
    const packetId = await parkedForNeed('a published price list', 'RESOLVED');
    const result = await resumeJudgeRound(packetId);
    expect(result.outcome).toBe('CONTINUED_ELSEWHERE');

    const recorded = await screens(packetId);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      orchestrationId: packetId,
      auditId: `aud_${packetId}`,
      verdict: 'PATCH',
      because: 'NEED_NOT_OPEN',
    });
    expect(String(recorded[0]!['why'])).toContain('RESOLVED');
    expect(String(recorded[0]!['why'])).toBe(result.reason);

    // A second tick re-reads the same park and writes nothing new.
    await resumeJudgeRound(packetId);
    expect(await screens(packetId)).toHaveLength(1);
    // Nothing a person could still answer is moved.
    expect((await getOrchestration(packetId))!.status).toBe('NEEDS_HUMAN');
  });

  it('does not screen a park whose need is still open', async () => {
    const packetId = await parkedForNeed('an open need', 'OPEN');
    await resumeJudgeRound(packetId);
    expect(await screens(packetId)).toHaveLength(0);
  });

  it('records the screen of a packet whose discovery round already closed ABANDONED, and leaves the round row untouched', async () => {
    // Production's path (server/services/cash/discovery.ts): a round closes
    // ABANDONED the moment its mission parks. The screen documents why the
    // parked packet is not resumed; it is not a fix for, and must not rewrite,
    // the abandoned round, whose cause discovery.ts records on its own.
    const packetId = await parkedForNeed('an abandoned round', 'RESOLVED');
    const mission = await getMissionByOrchestration(packetId);
    const { round } = await openRound({
      projectId: t.project.id, cashModeId: 'csm_test', bucketId: `bucket-${packetId}`,
      mechanism: 'test', round: 1, candidateId: mission!.candidateId!,
    });
    expect(await closeRound({ id: round.id, to: 'ABANDONED', found: 0 })).toBe(true);
    const before = (await listRounds(t.project.id)).find((one) => one.id === round.id);

    const result = await resumeJudgeRound(packetId);
    expect(result.outcome).toBe('CONTINUED_ELSEWHERE');
    const recorded = await screens(packetId);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ because: 'NEED_NOT_OPEN', why: result.reason });

    const after = (await listRounds(t.project.id)).find((one) => one.id === round.id);
    expect(after).toEqual(before);
    expect(after?.state).toBe('ABANDONED');
  });

  it('counts what one sweep decided', async () => {
    const screened = await parkedForNeed('settled need', 'RESOLVED');
    const results = await resumeJudgeParkedPackets({ cap: 6 });
    const tally = tallyJudgeRounds(results);
    expect(results.find((r) => r.orchestrationId === screened)?.outcome).toBe('CONTINUED_ELSEWHERE');
    expect(tally.CONTINUED_ELSEWHERE).toBe(1);
    expect(tally.RESUMED + tally.PERSON + tally.CONTINUED_ELSEWHERE + tally.SKIPPED).toBe(results.length);
  });
});
