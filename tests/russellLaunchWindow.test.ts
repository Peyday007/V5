/**
 * The launch window holds only ideas that could launch.
 *
 * `nextLaunchable` used to `LIMIT` every QUEUED candidate in the Brain and drop
 * the ones it could not act on afterwards. A launched idea stays QUEUED by
 * design, and an idea with no compiled specification is skipped without a
 * word, so once enough of either sat at the front of the order nothing behind
 * them was ever looked at. Production, 2026-10-01: a hundred QUEUED ideas, and
 * thirty-two deep dives closed by the stall backstop with `passes 0/0`.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createCandidate, deriveMissionSpecReady, recordJudgment } from '../server/repos/russellCandidates.ts';
import { getDb } from '../server/db/database.ts';
import { launchMission, transitionMission } from '../server/repos/russellMissions.ts';
import { nextLaunchable } from '../server/services/russell/loop.ts';

let projectId: string;

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
});

async function queued(title: string, priority: 'MUST_DO' | 'WORTH_DOING', spec: boolean) {
  const candidate = await createCandidate({ projectId, title, statement: `${title} statement` });
  await recordJudgment({
    candidateId: candidate.id,
    state: 'QUEUED',
    priority,
    reason: 'test',
    judgment: spec ? { missionSpec: { projectId, objective: title } } : {},
  });
  return candidate;
}

async function missionFor(candidateId: string, key: string) {
  return (
    await launchMission({
      projectId,
      visibility: 'SHARED',
      objective: key,
      whyNow: 'test',
      idempotencyKey: key,
      candidateId,
    })
  ).mission;
}

describe('the launch window', () => {
  it('is not filled by ideas that already have a mission, or have no specification', async () => {
    // Ahead of it in the order: more than the window of launched ideas and
    // unspecified ones, every one a higher priority than the idea behind them.
    for (let i = 0; i < 6; i += 1) {
      const live = await queued(`live ${i}`, 'MUST_DO', true);
      await missionFor(live.id, `live-${i}`);
      await queued(`unspecified ${i}`, 'MUST_DO', false);
    }
    const done = await queued('done', 'MUST_DO', true);
    const finished = await missionFor(done.id, 'done');
    await transitionMission({ missionId: finished.id, from: 'PLANNED', to: 'RUNNING' });
    await transitionMission({ missionId: finished.id, from: 'RUNNING', to: 'DONE' });

    const failed = await queued('failed', 'MUST_DO', true);
    const lost = await missionFor(failed.id, 'failed');
    await transitionMission({ missionId: lost.id, from: 'PLANNED', to: 'FAILED', terminalReason: 'x' });

    const behind = await queued('behind', 'WORTH_DOING', true);

    const ids = (await nextLaunchable(5)).map((entry) => entry.candidateId);
    // A window of five, smaller than the twelve unlaunchable rows ahead of it.
    expect(ids).toContain(behind.id);
    // A FAILED mission leaves the idea eligible: a new specification may launch.
    expect(ids).toContain(failed.id);
    expect(ids).not.toContain(done.id);
    expect(ids).toHaveLength(2);
  });
});

describe('the launch window reads readiness from its column, not the judgment (§129)', () => {
  it('launches a legacy row once derived, records readiness on write, and reads judgments only for the window', async () => {
    const legacy = await queued('legacy', 'MUST_DO', true);
    const unspecified = await queued('unspecified', 'MUST_DO', false);
    // Written before the column existed: NULL, so the predicate falls back to the judgment.
    await getDb().run('UPDATE russell_candidates SET mission_spec_ready = NULL WHERE id IN (?, ?)', [legacy.id, unspecified.id]);
    expect((await nextLaunchable(5)).map((entry) => entry.candidateId)).toEqual([legacy.id]);

    expect(await deriveMissionSpecReady(50)).toBeGreaterThanOrEqual(2);
    const rows = await getDb().all<{ id: string; mission_spec_ready: number | null }>(
      'SELECT id, mission_spec_ready FROM russell_candidates WHERE id IN (?, ?)',
      [legacy.id, unspecified.id],
    );
    expect(Object.fromEntries(rows.map((row) => [row.id, Number(row.mission_spec_ready)]))).toEqual({ [legacy.id]: 1, [unspecified.id]: 0 });
    expect(await deriveMissionSpecReady(50)).toBe(0);

    // A write records it directly.
    const fresh = await queued('fresh', 'MUST_DO', true);
    const row = await getDb().get<{ mission_spec_ready: number }>('SELECT mission_spec_ready FROM russell_candidates WHERE id = ?', [fresh.id]);
    expect(Number(row?.mission_spec_ready)).toBe(1);

    // The window itself never selects a judgment; only the chosen rows' are read, by id.
    const db = getDb();
    const original = db.all.bind(db);
    const seen: string[] = [];
    db.all = (async (sql: string, params?: unknown[]) => {
      seen.push(sql);
      return original(sql, params as never);
    }) as typeof db.all;
    try {
      const ids = (await nextLaunchable(5)).map((entry) => entry.candidateId);
      expect(ids).toEqual(expect.arrayContaining([legacy.id, fresh.id]));
    } finally {
      db.all = original;
    }
    const windowSql = seen.find((sql) => sql.includes('ROW_NUMBER()'))!;
    expect(windowSql).not.toMatch(/c\.judgment,/);
    expect(seen.some((sql) => /SELECT id, judgment FROM russell_candidates WHERE id IN/.test(sql))).toBe(true);
  });
});
