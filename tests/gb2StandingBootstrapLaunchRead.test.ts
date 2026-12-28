import { afterEach, expect, it, vi } from 'vitest';
import { standingBootstrapLines } from '../scripts/goalsCli.ts';
import { getDb } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
import { reserve } from '../server/repos/russellAuthority.ts';
import { createCandidate, recordJudgment } from '../server/repos/russellCandidates.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { freshProject, teardown } from './helpers.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await teardown();
});

it('reads the reserved launch slot and the exact bootstrap eligibility without writing', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  const { project } = await freshProject();
  const projectId = SYSTEM_COMMERCIAL_PROJECT_ID;
  const read = async () => {
    const writes = vi.spyOn(getDb(), 'run');
    try {
      const line = (await standingBootstrapLines(projectId)).find((entry) => entry.startsWith('GB2_LAUNCH '));
      expect(line).toBeDefined();
      expect(writes).not.toHaveBeenCalled();
      return JSON.parse(line!.slice('GB2_LAUNCH '.length)) as unknown;
    } finally {
      writes.mockRestore();
    }
  };
  await expect(standingBootstrapLines(project.id)).rejects.toThrow('requires the reserved --project');
  expect(await read()).toEqual({ projectId, candidateId: null, slots: null, eligible: false });

  const grant = await provisionSystemCommercialDiscoveryAuthority();
  const [opened] = (await runIndustryKernel(projectId)).opened;
  const candidateId = opened!.candidateId;
  const other = await createCandidate({ projectId, title: 'Different idea', statement: 'Different question' });
  await recordJudgment({
    candidateId: other.id, state: 'QUEUED', priority: 'WORTH_DOING', reason: 'fixture',
    judgment: { missionSpec: { projectId } },
  });
  const slots = { goalId: grant!.grantId, cap: 1, live: 0 };
  expect(await read()).toEqual({ projectId, candidateId, slots, eligible: false });

  expect(await judgeCandidate(candidateId)).toMatchObject({ ok: true });
  expect(await read()).toEqual({ projectId, candidateId, slots, eligible: true });
  const hold = await reserve({ goalId: grant!.grantId, kind: 'MISSION', idempotencyKey: 'fixture:standing-hold' });
  expect(hold.ok).toBe(true);
  expect(await read()).toEqual({ projectId, candidateId, slots: { ...slots, live: 1 }, eligible: true });

  vi.stubEnv('BRAIN_GB2_STOP', '1');
  expect(await read()).toEqual({ projectId, candidateId, slots: null, eligible: true });
});
