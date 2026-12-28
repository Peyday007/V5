import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { createWorker } from '../server/repos/identity.ts';
import { createOrchestration } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import { claimWork, enqueueWork } from '../server/repos/workQueue.ts';
import { forgetLiveGoalPackets, liveGoalWorkItemClause } from '../server/services/goals/goalWork.ts';
import { freshProject, teardown } from './helpers.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  forgetLiveGoalPackets();
  await teardown();
});

it.each([false, true])('keeps packet pages and bypasses fleet tiers (warm cache: %s)', async (warm) => {
  const fixture = await freshProject();
  const projectId = fixture.project.id;
  const layerId = (await fixture.layerByName('Discovery Logic')).id;
  const worker = await createWorker({ name: 'packet-rank', createdByType: 'SYSTEM', createdById: 'test' });
  const packet = async (title: string) => {
    const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: title });
    return createOrchestration({ projectId, layerId, runId: run.id, title, assignment: title, provider: 'WORKER', autoApprove: false });
  };
  const scoped = await packet('scoped');
  const older = await packet('older');
  const db = getDb();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO workstreams (id, project_id, title, intent, purpose, target_metric, target_amount_cents, target_currency, created_at, updated_at)
     VALUES ('wst_packet_rank', ?, 'Earn cash', 'Earn cash', 'REVENUE_DIRECT', 'SETTLED_CASH', 500000, 'USD', ?, ?)`,
    [projectId, now, now],
  );
  await db.run(
    `INSERT INTO workstream_links (id, workstream_id, kind, ref, relation, recorded_by, created_at)
     VALUES ('wsl_packet_rank', 'wst_packet_rank', 'PACKET', ?, 'PURSUES', 'BRAIN', ?)`,
    [scoped.id, now],
  );
  const enqueue = (orchestrationId: string) => enqueueWork({
    projectId, orchestrationId, workType: 'RESEARCH_VERIFY', createdByType: 'SYSTEM', requiredScopes: ['queue:claim'], priority: 6,
  });
  const backlog = await enqueue(older.id);
  await db.run("UPDATE work_items SET available_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", [backlog.id]);
  const expected: string[] = [];
  for (let i = 0; i < 27; i += 1) {
    const item = await enqueue(scoped.id);
    const at = new Date(Date.UTC(2001, 0, 1, 0, i)).toISOString();
    await db.run('UPDATE work_items SET available_at = ?, created_at = ? WHERE id = ?', [at, at, item.id]);
    expected.push(item.id);
  }
  vi.stubEnv('BRAIN_LIVE_GOAL_PACKETS_TTL_MS', '600000');
  forgetLiveGoalPackets();
  if (warm) expect((await liveGoalWorkItemClause()).params).toContain(scoped.id);
  const all = vi.spyOn(db, 'all');
  const offered: string[] = [];
  const input = {
    workerId: worker.id, scopes: [{ projectId, scopes: ['queue:claim' as const] }], workTypes: ['RESEARCH_VERIFY'],
  };
  const claims = await claimWork({
    ...input, orchestrationId: scoped.id,
    admit: async (item) => {
      offered.push(item.id);
      return { ok: item.id === expected[26] };
    },
  });
  expect(claims.map((item) => item.workItemId)).toEqual([expected[26]]);
  expect(offered).toEqual(expected);
  expect(all.mock.calls.filter(([sql]) => sql.includes(') live_packets LIMIT'))).toHaveLength(0);
  const pages = all.mock.calls.filter(([sql]) => sql.includes('SELECT work_items.*'));
  expect(pages.map(([sql]) => Number(/LIMIT (\d+)/.exec(sql)?.[1]))).toEqual([8, 16, 32]);
  expect(pages.map(([, params]) => params?.filter((p) => p === scoped.id).length)).toEqual([1, 1, 1]);

  // Global ranking still prefers the live packet to older backlog at equal priority.
  const [global] = await claimWork(input);
  expect(global?.workItemId).toBe(expected[0]);
});
