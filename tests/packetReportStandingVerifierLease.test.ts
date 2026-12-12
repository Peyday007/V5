import { execFileSync } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { getCandidate } from '../server/repos/russellCandidates.ts';
import { cancelWork, claimWork, enqueueWork, getWorkItem, heartbeatWork, listLeases, listWorkItemsForOrchestration, releaseWork } from '../server/repos/workQueue.ts';
import { laneConfig } from '../server/services/cheap/lane.ts';
import { ensureFreeWorkers } from '../server/services/freeLane/worker.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { launch, type LaunchInput } from '../server/services/russell/launch.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { freshProject, teardown, testDatabaseKind } from './helpers.ts';

afterEach(async () => {
  vi.unstubAllEnvs();
  await teardown();
});

it.skipIf(testDatabaseKind !== 'sqlite')('reports exact standing verifier lease evidence across first claim, heartbeat and refunded release', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  await freshProject();
  const authority = (await provisionSystemCommercialDiscoveryAuthority())!;
  const projectId = authority.projectId;
  const [round] = (await runIndustryKernel(projectId)).opened;
  const candidateId = round!.candidateId;
  await judgeCandidate(candidateId);
  const candidate = (await getCandidate(candidateId))!;
  const spec = candidate.judgment['missionSpec'] as Omit<LaunchInput, 'candidateId'>;
  const launched = await launch({ ...spec, candidateId });
  const orchestrationId = launched.mission!.orchestrationId!;
  const [bootstrap] = await listWorkItemsForOrchestration(orchestrationId);
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'fixture-a,fixture-b' })!;
  const [verifier] = await ensureFreeWorkers(config);
  const workerId = verifier!.workerId;
  // Exercise the queue ledger without starting an adaptive pool that can claim the fixture concurrently.
  const queued = await enqueueWork({
    projectId, orchestrationId, fragmentId: bootstrap!.fragmentId, workType: 'RESEARCH_VERIFY', createdByType: 'SYSTEM',
    priority: 7, availableAt: '2000-01-01T00:00:00.000Z', targetWorkerId: workerId,
    requiredScopes: [...workType('RESEARCH_VERIFY').requiredScopes],
  });
  const file = (await getDb().all<{ file: string }>('PRAGMA database_list')).find((row) => row.file)!.file;
  const read = () => execFileSync(process.execPath, ['--import', 'tsx', 'scripts/packet-report.ts', '--orchestration', orchestrationId], {
    env: { ...process.env, BRAIN_DATABASE_PROVIDER: 'sqlite', BRAIN_DB_PATH: file, BRAIN_STORAGE_PROVIDER: 'local' },
    encoding: 'utf8', timeout: 15_000,
  });

  const neverLeased = read();
  expect(neverLeased).toContain(`verifier lease ${queued!.id} item generation 0 · item heartbeat — expires —
        no recorded lease`);
  expect(neverLeased).toContain(
    `verifier admission ${queued.id} priority 7 available 2000-01-01T00:00:00.000Z` +
    ` · target worker ${workerId} required scopes ${workType('RESEARCH_VERIFY').requiredScopes.join(', ')}`,
  );

  const [lease] = await claimWork({
    workerId, systemCommercialFreeLane: true, orchestrationId,
    workTypes: ['RESEARCH_VERIFY'], scopes: [{ projectId, scopes: [...workType('RESEARCH_VERIFY').requiredScopes] }],
  });
  expect(lease).toMatchObject({ workItemId: queued!.id, leaseGeneration: 1 });
  const proof = { ...lease!, workerId };
  expect(await heartbeatWork(proof)).toMatchObject({ ok: true });
  const item = (await getWorkItem(queued!.id))!;
  const [ledger] = await listLeases(item.id);
  const active = read();
  expect(active).toContain(
    `verifier lease ${item.id} item generation 1 · item heartbeat ${item.heartbeatAt} expires ${item.leaseExpiresAt}`,
  );
  expect(active).toContain(
    `latest lease generation 1 worker ${workerId} claimed ${ledger!.claimedAt} · heartbeat ${ledger!.lastHeartbeatAt}` +
    ` count 1 expires ${ledger!.expiresAt} · ended — outcome —`,
  );
  expect(active).not.toContain(lease!.leaseId);

  expect(await releaseWork(proof, 'PRIVATE_FIXTURE_RELEASE')).toMatchObject({
    ok: true, item: { state: 'QUEUED', attemptCount: 0, leaseGeneration: 1 },
  });
  const refunded = read();
  expect(refunded).toContain(`RESEARCH_VERIFY ${item.id} QUEUED attempt 0/`);
  expect(refunded).toContain(`verifier lease ${item.id} item generation 1 · item heartbeat — expires —`);
  expect(refunded).toContain('outcome RELEASED');
  expect(refunded).not.toContain('no recorded lease');
  expect(refunded).not.toContain('PRIVATE_FIXTURE_RELEASE');

  expect(await cancelWork(item.id, 'Fixture cleanup')).toMatchObject({ ok: true, item: { leaseGeneration: 2 } });
  const fenced = read();
  expect(fenced).toContain(`verifier lease ${item.id} item generation 2 · item heartbeat — expires —`);
  expect(fenced).toContain(`latest lease generation 1 worker ${workerId}`);
  expect(fenced).toContain('outcome RELEASED');
}, 30_000);
