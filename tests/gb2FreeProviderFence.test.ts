import { afterEach, expect, it, vi } from 'vitest';
import { createBin, getBin, listDispatchableBinHeads, assignNextBin } from '../server/repos/bins.ts';
import { createWorker, listMembershipsForPrincipal } from '../server/repos/identity.ts';
import { getCandidate } from '../server/repos/russellCandidates.ts';
import { claimWork, enqueueWork, getWorkItem } from '../server/repos/workQueue.ts';
import { laneConfig } from '../server/services/cheap/lane.ts';
import { freeLaneDemand } from '../server/services/freeLane/capacity.ts';
import { ensureFreeWorkers, systemCommercialFreeLaneRoute, takeOne } from '../server/services/freeLane/worker.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { launch, type LaunchInput } from '../server/services/russell/launch.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { freshProject } from './helpers.ts';

afterEach(() => vi.unstubAllEnvs());

it('uses the configured free switchboard and fails closed with a GPU-only lane', () => {
  const runpod = { BRAIN_RUNPOD_MODE: 'primary', BRAIN_RUNPOD_URL: 'https://gpu.test/v1' };
  const mixed = laneConfig({
    ...runpod, BRAIN_CHEAP_LLM_URL: 'https://free-lane.test/v1', BRAIN_CHEAP_LLM_MODELS: 'free-first,free-checker',
  })!;
  expect(systemCommercialFreeLaneRoute(mixed, mixed.models[0]!)).toBe('free-checker');
  expect(systemCommercialFreeLaneRoute(mixed, mixed.models[1]!)).toBe('free-first');
  expect(systemCommercialFreeLaneRoute(mixed, 'unconfigured')).toBeNull();
  const gpuOnly = laneConfig(runpod)!;
  expect(systemCommercialFreeLaneRoute(gpuOnly, gpuOnly.models[0]!)).toBeNull();
});

it('keeps an eligible GB2 project out of generic queue claims and Routine assignment', async () => {
  await freshProject();
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.stubEnv('BRAIN_GB2_STOP', '0');
  const authority = await provisionSystemCommercialDiscoveryAuthority();
  expect(authority).not.toBeNull();
  const projectId = authority!.projectId;
  const worker = await createWorker({ name: 'external-test-worker', createdByType: 'SYSTEM', createdById: 'test' });
  const item = await enqueueWork({ projectId, workType: 'RESEARCH_PLAN', createdByType: 'SYSTEM', requiredScopes: ['queue:claim'] });
  const bin = await createBin({
    projectId,
    kind: 'DETERMINISTIC_CHECK',
    title: 'Determine a value',
    objective: 'Record a checkable value.',
    createdByType: 'SYSTEM',
    completionContract: 'DETERMINISTIC_UNITS_V1',
    ready: true,
    manifest: {
      objective: 'Record a checkable value.',
      why: 'Exercise Routine admission.',
      lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
      units: [], acceptableSources: [], excludedSources: [], evidence: [], outputs: [],
      authorizedActions: [], prohibitedActions: [], budgetUnits: 1,
      retry: { maxAttempts: 1, backoffSeconds: 30 }, stoppingConditions: [],
    },
  });

  expect(await claimWork({
    workerId: worker.id, scopes: [{ projectId, scopes: ['queue:claim'] }], workTypes: ['RESEARCH_PLAN'],
  })).toEqual([]);
  expect((await getWorkItem(item.id))?.attemptCount).toBe(0);
  expect((await listDispatchableBinHeads()).map((head) => head.id)).not.toContain(bin.id);
  expect(await assignNextBin({ workerId: worker.id, projectIds: [projectId] })).toBeNull();
});

it('uses the internal worker for a real standing bootstrap and hands its lease back on stop', async () => {
  await freshProject();
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.stubEnv('BRAIN_GB2_STOP', '0');
  const authority = (await provisionSystemCommercialDiscoveryAuthority())!;
  const { projectId } = authority;
  const { opened } = await runIndustryKernel(projectId);
  expect(opened).toHaveLength(1);
  const { candidateId } = opened[0]!;
  expect(await judgeCandidate(candidateId)).toMatchObject({ ok: true, launchable: true });
  const spec = (await getCandidate(candidateId))!.judgment['missionSpec'] as Omit<LaunchInput, 'candidateId'>;
  const launched = await launch({ ...spec, candidateId });
  expect(launched).toMatchObject({ ok: true, mission: { state: 'RUNNING', goalId: authority.grantId } });
  const mission = launched.mission!;
  expect(await getBin(mission.binId!)).toMatchObject({ projectId, purpose: 'PLAY_RESEARCH' });
  const demand = await freeLaneDemand({ includeImprovement: false });
  expect(demand.total).toBeGreaterThan(0);
  expect(demand.runpod).toBe(0);

  const config = laneConfig({
    BRAIN_RUNPOD_MODE: 'primary', BRAIN_RUNPOD_URL: 'https://gpu.test/v1',
    BRAIN_CHEAP_LLM_URL: 'https://free-lane.test/v1', BRAIN_CHEAP_LLM_MODELS: 'free-first,free-checker',
  })!;
  const workers = await ensureFreeWorkers(config);
  const source = vi.fn(async () => { throw new Error('unexpected source request'); });
  const search = vi.fn(async () => []);
  const completer = vi.fn(async (usedConfig, route: string) => {
    expect(usedConfig).toMatchObject({ runpod: null, url: 'https://free-lane.test/v1' });
    expect(route).toBe('free-checker');
    vi.stubEnv('BRAIN_GB2_STOP', '1');
    return '{}';
  });
  const worker = workers[0]!;
  const call = { workers, worker, index: 0, config, completer, fetchSource: source, search,
    systemCommercialIo: { fetchSource: source, search } };
  const taken = await takeOne(call);
  expect(taken.claimed).toMatchObject({ projectId });
  expect(await listMembershipsForPrincipal('WORKER', worker.workerId)).toEqual(
    expect.arrayContaining([expect.objectContaining({ projectId, active: true })]),
  );
  expect(completer).toHaveBeenCalledTimes(1);
  expect(source).not.toHaveBeenCalled();
  expect(search).not.toHaveBeenCalled();
  expect(await getWorkItem(taken.claimed!.workItemId)).toMatchObject({ state: 'QUEUED', attemptCount: 0 });
  expect((await takeOne(call)).claimed).toBeNull();
});
