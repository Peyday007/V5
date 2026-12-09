import { expect, it } from 'vitest';
import { standingThroughputLines } from '../scripts/standing-throughput.ts';
import { getDb } from '../server/db/database.ts';
import { recordBinEvent } from '../server/repos/bins.ts';
import { recordCashEvent } from '../server/repos/cashMode.ts';
import { createOpportunity } from '../server/repos/cashPortfolio.ts';
import { createUser } from '../server/repos/identity.ts';
import { openIndustryRound } from '../server/repos/industry.ts';
import { createOrchestration } from '../server/repos/research.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { launchMission, linkMission } from '../server/repos/russellMissions.ts';
import { createRun } from '../server/repos/runs.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { seedSubject } from '../server/services/industry/seed.ts';
import { freshProject } from './helpers.ts';

it('measures a standing scan across window boundaries and only counts a completed recovery and sourced harvest', async () => {
  const { project, layers } = await freshProject();
  const projectId = project.id;
  const layerId = layers[0]!.id;
  const db = getDb();
  const now = new Date('2026-12-09T10:00:00.000Z');
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  expect((await standingThroughputLines(projectId, 1, now)).join('\n')).toContain('standing scans (0.00/h)');

  const candidate = await createCandidate({ projectId, title: 'Standing scan', statement: 'Find the demand signal.' });
  const { node } = await seedSubject({ projectId, name: 'Repair services', actorRef: 'BRAIN' });
  const prior = await openIndustryRound({ projectId, cashModeId: null, nodeId: node.id, purpose: 'SCAN', bucketId: 'initial', round: 1, candidateId: 'rcn_prior' });
  await db.run(`UPDATE industry_rounds SET state = 'HARVESTED', opened_at = ?, harvested_at = ?, found = 1 WHERE id = ?`, [ago(120), ago(90), prior.round.id]);
  const { round } = await openIndustryRound({ projectId, cashModeId: null, nodeId: node.id, purpose: 'SCAN', bucketId: 'evidence', round: 1, candidateId: candidate.id });
  await db.run(`UPDATE industry_rounds SET state = 'HARVESTED', opened_at = ?, harvested_at = ?, found = 1 WHERE id = ?`, [ago(65), ago(10), round.id]);

  const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'Find the evidence.' });
  async function attempt(number: number, state: 'FAILED' | 'COMPLETE', queued: number, started: number, ended: number) {
    const packet = await createOrchestration({ projectId, layerId, runId: run.id, title: 'Scan', assignment: 'Read the source.', provider: 'WORKER' });
    const { mission } = await launchMission({ projectId, candidateId: candidate.id, visibility: 'SHARED', objective: 'Scan', whyNow: 'Standing research', idempotencyKey: `${candidate.id}:${number}`, attempt: number });
    await linkMission({ missionId: mission.id, orchestrationId: packet.id });
    await db.run(`UPDATE research_orchestrations SET status = ?, queued_at = ?, started_at = ?, completed_at = ?, failed_at = ? WHERE id = ?`,
      [state, ago(queued), ago(started), state === 'COMPLETE' ? ago(ended) : null, state === 'FAILED' ? ago(ended) : null, packet.id]);
    return packet;
  }
  await attempt(1, 'FAILED', 64, 58, 42);
  const recovered = await attempt(2, 'COMPLETE', 40, 35, 11);
  const work = await enqueueWork({ projectId, orchestrationId: recovered.id, workType: 'RESEARCH_FRAGMENT', createdByType: 'SYSTEM' });
  await recordBinEvent({ eventType: 'FREE_LANE_ITEM', projectId, workItemId: work.id, outcome: 'SUBMITTED', reason: 'model auto/research', durationMs: 120_000, measures: { servedBy: ['provider/fallback'] } });
  await db.run('UPDATE bin_events SET at = ? WHERE work_item_id = ?', [ago(15), work.id]);
  const owner = await createUser({ email: `${projectId}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' });
  await db.run(`INSERT INTO research_claims (id, orchestration_id, pass_key, claim, source_url, sourced, accepted, content_hash, created_at)
                VALUES (?, ?, 'RESEARCH', 'Demand', 'https://example.test/source', 1, 1, ?, ?)`, ['clm_standing', recovered.id, 'standing', ago(8)]);
  const opening = await createOpportunity({ projectId, cashModeId: null, title: 'Documented demand', ownerUserId: owner.id, currency: 'USD', mechanism: 'EXISTING_BUYING_SIGNAL', sourceClaimId: 'clm_standing' });
  for (const minutes of [2, 1]) {
    const event = await recordCashEvent({ projectId, opportunityId: opening.id, kind: 'CASH_OPPORTUNITY_HARVESTED', actorRef: 'BRAIN', summary: 'Harvested', detail: { orchestrationId: recovered.id } });
    await db.run(`UPDATE cash_events SET created_at = ? WHERE id = ?`, [ago(minutes), event.id]);
  }

  const reading = (await standingThroughputLines(projectId, 1, now)).join('\n');
  expect(reading).toContain('0 opened, 0 still open at read; 1/1 settled as harvested');
  expect(reading).toContain('p50 55.0, p90 55.0 min (n=1)');
  expect(reading).toContain('1/1 harvested revisits yielded recorded findings');
  expect(reading).toContain('Recovery: 1 harvested round(s)');
  expect(reading).toContain('Accepted evidence: 1 sourced claim records filed by standing research (1.00/h)');
  expect(reading).toContain('1 distinct accepted, sourced BRAIN openings from standing scans (1.00/h)');
  expect(reading).toContain('2 started; 1/2 terminal packets complete (0 with gaps, 1 failed, 0 cancelled)');
  expect(reading).toContain('Queued to start: p50 5.0, p90 6.0 min (n=2)');
  expect(reading).toContain('Started to complete: p50 24.0, p90 24.0 min (n=1)');
  expect(reading).toContain('Free-lane model route auto/research: 1/1 item attempts submitted; 2.0 worker min (n=1); responding models: provider/fallback');
  expect((await standingThroughputLines(projectId, 1, new Date(ago(-59)))).join('\n')).toContain('standing scans (0.00/h)');
});
