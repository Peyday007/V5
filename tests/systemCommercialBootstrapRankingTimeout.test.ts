import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
import { closeIndustryRound, createNode } from '../server/repos/industry.ts';
import { getCandidate } from '../server/repos/russellCandidates.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { judgeUnjudgedCandidates, runPass } from '../server/services/russell/loop.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { freshProject, teardown } from './helpers.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await teardown();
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

it('judges the first standing SCAN before a failing broad ranking read', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  await freshProject();
  await provisionSystemCommercialDiscoveryAuthority();
  const projectId = SYSTEM_COMMERCIAL_PROJECT_ID;
  const [bootstrap] = (await runIndustryKernel(projectId)).opened;
  expect(bootstrap).toMatchObject({ purpose: 'BOOTSTRAP' });
  await closeIndustryRound({ id: bootstrap!.roundId, to: 'HARVESTED', found: 1 });
  await createNode({ projectId, parentId: null, kind: 'SECTOR', name: 'Fixture industry', origin: 'SEED' });
  const [scan] = (await runIndustryKernel(projectId)).opened;
  expect(scan).toMatchObject({ purpose: 'SCAN' });
  const db = getDb();
  const all = db.all.bind(db);
  vi.spyOn(db, 'all').mockImplementation((sql, params) => {
    if (sql.includes('SELECT w.id FROM (') && sql.includes('ROW_NUMBER() OVER (') && sql.includes('PARTITION BY c.project_id')) {
      return Promise.reject(new Error('canceling statement due to statement timeout'));
    }
    return all(sql, params);
  });
  const offered: string[] = [];
  const judge = async (id: string) => {
    offered.push(id);
    expect(await judgeCandidate(id)).toMatchObject({ ok: true });
  };
  vi.stubEnv('BRAIN_GB2_STOP', '1');
  await expect(judgeUnjudgedCandidates(1, judge)).rejects.toThrow('statement timeout');
  expect(offered).toEqual([]);
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  for (let turn = 0; turn < 2; turn += 1) {
    await expect(judgeUnjudgedCandidates(1, judge)).rejects.toThrow('statement timeout');
  }
  expect(offered).toEqual([scan!.candidateId]);
  expect(await getCandidate(scan!.candidateId)).toMatchObject({
    state: 'QUEUED',
    judgment: { missionSpec: { projectId, envelopeId: 'RUSSELL_CASH_DISCOVERY_V1' } },
  });
});
