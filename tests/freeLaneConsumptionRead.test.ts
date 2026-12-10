import { afterEach, expect, it } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { recordBinEvent } from '../server/repos/bins.ts';
import { createOrchestration } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { laneCoverage } from '../server/services/freeLane/coverage.ts';
import { freshProject, teardown } from './helpers.ts';

afterEach(teardown);

it('counts recent work strictly after each relevant packet’s first-ever submission, once per item', async () => {
  const fixture = await freshProject();
  const projectId = fixture.project.id;
  const layerId = (await fixture.layerByName('Monetization Logic')).id;
  const db = getDb();
  const now = new Date('2026-12-10T12:00:00.000Z');
  const stamp = (h: number) => new Date(now.getTime() + h * 3_600_000).toISOString();
  async function packet(title: string) {
    const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: title });
    return createOrchestration({
      projectId, layerId, runId: run.id, title, assignment: title, provider: 'WORKER', autoApprove: false,
    });
  }
  async function item(orchestrationId: string | null, created: number, submitted?: number, duplicate = false) {
    const work = await enqueueWork({ projectId, orchestrationId, workType: 'RESEARCH_FRAGMENT', createdByType: 'SYSTEM' });
    await db.run('UPDATE work_items SET created_at = ? WHERE id = ?', [stamp(created), work.id]);
    if (submitted === undefined) return;
    const event = { eventType: 'FREE_LANE_ITEM', workItemId: work.id, outcome: 'SUBMITTED', evidenceClass: 'MEASURED' } as const;
    await recordBinEvent(event);
    if (duplicate) await recordBinEvent(event);
    await db.run('UPDATE bin_events SET at = ? WHERE work_item_id = ?', [stamp(submitted), work.id]);
  }

  const relevant = await packet('First before the window, recent submission');
  await item(relevant.id, -49, -48);
  await item(relevant.id, -25);
  await item(relevant.id, -24);
  await item(relevant.id, -10);
  await item(relevant.id, -3, -2, true);

  const recent = await packet('First submission inside the window');
  await item(recent.id, -8, -6);
  await item(recent.id, -6);
  await item(recent.id, -5);

  const stale = await packet('No recent submission');
  await item(stale.id, -50, -49);
  await item(stale.id, -2);
  await item(null, -4, -3);

  const baseline = await db.get<{ n: number | string }>(
    `SELECT COUNT(*) AS n FROM work_items w
      WHERE w.created_at >= ? AND w.orchestration_id IN (
        SELECT DISTINCT wi.orchestration_id FROM work_items wi
          JOIN bin_events e ON e.work_item_id = wi.id
         WHERE e.event_type = 'FREE_LANE_ITEM' AND e.outcome = 'SUBMITTED' AND e.at >= ?)
        AND w.created_at > (SELECT MIN(e2.at) FROM bin_events e2
                             JOIN work_items w2 ON w2.id = e2.work_item_id
                            WHERE e2.event_type = 'FREE_LANE_ITEM' AND e2.outcome = 'SUBMITTED'
                              AND w2.orchestration_id = w.orchestration_id)`,
    [stamp(-24), stamp(-24)],
  );
  expect(Number(baseline?.n)).toBe(4);
  expect((await laneCoverage(now)).consumedLastDay).toBeNull();
  expect((await laneCoverage(now, { consumption: true })).consumedLastDay).toBe(4);
});
