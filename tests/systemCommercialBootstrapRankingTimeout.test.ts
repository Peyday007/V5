import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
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
