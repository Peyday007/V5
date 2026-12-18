import { afterEach, expect, it, vi } from 'vitest';
import { createBin, listDispatchableBinHeads, assignNextBin } from '../server/repos/bins.ts';
import { createWorker } from '../server/repos/identity.ts';
import { claimWork, enqueueWork, getWorkItem } from '../server/repos/workQueue.ts';
import { laneConfig } from '../server/services/cheap/lane.ts';
import { systemCommercialFreeLaneRoute } from '../server/services/freeLane/worker.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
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
      units: [{ key: 'check', establishes: 'the fixture input was read', input: 'fixture', transform: 'sha256', dependsOn: [] }], acceptableSources: [], excludedSources: [], evidence: [], outputs: [],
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
