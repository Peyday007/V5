import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { createBin } from '../server/repos/bins.ts';
import { getCandidate } from '../server/repos/russellCandidates.ts';
import { createFragments, createOrchestration } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import { enqueueWork, getWorkItem, listWorkItemsForOrchestration } from '../server/repos/workQueue.ts';
import { laneConfig } from '../server/services/cheap/lane.ts';
import { ensureFreeWorkers, resetFreeLaneMemberships, takeOne } from '../server/services/freeLane/worker.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { launch, type LaunchInput } from '../server/services/russell/launch.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { freshProject, teardown } from './helpers.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await teardown();
});

async function readyStandingBootstrap() {
  const authority = await provisionSystemCommercialDiscoveryAuthority();
  expect(authority).not.toBeNull();
  const projectId = authority!.projectId;
  const [round] = (await runIndustryKernel(projectId)).opened;
  const candidateId = round!.candidateId;
  expect(await judgeCandidate(candidateId)).toMatchObject({ ok: true });
  const candidate = await getCandidate(candidateId);
  const spec = candidate!.judgment['missionSpec'] as Omit<LaunchInput, 'candidateId'>;
  const launched = await launch({ ...spec, candidateId });
  expect(launched).toMatchObject({ ok: true, mission: { orchestrationId: expect.any(String) } });
  const orchestrationId = launched.mission!.orchestrationId!;
  const [bootstrap] = (await listWorkItemsForOrchestration(orchestrationId)).filter((item) => item.workType === 'RESEARCH_FRAGMENT');
  expect(bootstrap).toMatchObject({ state: 'QUEUED', attemptCount: 0 });
  expect(bootstrap!.priority).toBeLessThan(9);
  return { projectId, orchestrationId, bootstrap: bootstrap! };
}

it('bounds a standing claim turn while preserving the ordinary queue and exact free authority', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  resetFreeLaneMemberships();
  const fixture = await freshProject();
  const projectId = fixture.project.id;
  const layerId = (await fixture.layerByName('Monetization Logic')).id;
  const reserved = await readyStandingBootstrap();
  const question = 'Find official purchasing data for the fixture.';
  const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: question });
  const orchestration = await createOrchestration({
    projectId, layerId, runId: run.id, title: question, assignment: question, provider: 'WORKER', autoApprove: false,
  });
  const [fragment] = await createFragments([{
    orchestrationId: orchestration.id, projectId, layerId, fragmentIndex: 0, fragmentKey: 'ordinary',
    question, geography: 'United States', timeframe: '2025', population: 'Purchasing managers',
    definitions: 'Units purchased', requiredEvidence: [{ id: 'units', description: 'official data', necessity: 'REQUIRED' }],
    acceptableSourceTypes: ['official statistics'], excludedSourceTypes: [], completionCriteria: ['A published figure'],
    dependsOn: [], minIndependentSources: 1, status: 'QUEUED',
  }]);
  await createBin({
    projectId, kind: 'RESEARCH_PACKET', title: question, objective: question, orchestrationId: orchestration.id,
    completionContract: 'RESEARCH_PACKET_V1', createdByType: 'SYSTEM', ready: true,
    manifest: {
      objective: question, why: 'Local claim fixture',
      lineage: { projectId, layerId, goal: question, orchestrationId: orchestration.id },
      units: [], acceptableSources: [], excludedSources: [], evidence: [], outputs: [],
      authorizedActions: [], prohibitedActions: [], budgetUnits: 1,
      retry: { maxAttempts: 3, backoffSeconds: 60 }, stoppingConditions: [],
    },
  });
  const ordinary = [];
  for (let i = 0; i < 4; i += 1) {
    ordinary.push(await enqueueWork({
      projectId, orchestrationId: orchestration.id, fragmentId: fragment!.id, workType: 'RESEARCH_FRAGMENT',
      priority: reserved.bootstrap.priority + 1, createdByType: 'SYSTEM',
    }));
  }
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'free-fixture,free-checker' })!;
  const workers = await ensureFreeWorkers(config);
  const freeModel = vi.fn(async () => { throw new Error('Fixture stopped before any provider request'); });
  const noFetch = vi.fn(async () => { throw new Error('Unexpected source call'); });
  const ordinarySearch = vi.fn(async () => { throw new Error('Fixture stopped before ordinary search'); });
  const keylessSearch = vi.fn(async () => { throw new Error('Fixture stopped before keyless search'); });
  const input = {
    worker: workers[0]!, workers, index: 0, config, completer: freeModel, fetchSource: noFetch, search: ordinarySearch,
    systemCommercialIo: { fetchSource: noFetch, search: keylessSearch },
  };
  const db = getDb();
  const originalGet = db.get.bind(db);
  let release!: () => void;
  const latePacket = new Promise<{ id: string }>((resolve) => {
    release = () => resolve({ id: reserved.orchestrationId });
  });
  const read = vi.spyOn(db, 'get').mockImplementation((sql, params) =>
    sql.includes('SELECT m.orchestration_id AS id') ? latePacket : originalGet(sql, params),
  );
  try {
    const ordinaryTurn = await takeOne(input);
    expect(ordinaryTurn.claimed).toMatchObject({ projectId, leaseGeneration: 1 });
    expect(ordinary.map((item) => item.id)).toContain(ordinaryTurn.claimed!.workItemId);
    expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 0 });
    release();
    await latePacket;
    expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', leaseGeneration: 0 });
    const nextOrdinary = await takeOne(input);
    expect(nextOrdinary.claimed).toMatchObject({ projectId });
    expect(read.mock.calls.filter(([sql]) => sql.includes('SELECT m.orchestration_id AS id'))).toHaveLength(1);
  } finally {
    read.mockRestore();
    release();
  }
  const actualNow = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => actualNow() + 61_000);
  expect(ordinarySearch).toHaveBeenCalled();
  expect(keylessSearch).not.toHaveBeenCalled();
  vi.stubEnv('BRAIN_GB2_STOP', '1');
  const stoppedTurn = await takeOne(input);
  expect(stoppedTurn.claimed).toMatchObject({ projectId });
  expect(keylessSearch).not.toHaveBeenCalled();
  expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', leaseGeneration: 0 });
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  ordinarySearch.mockClear();
  freeModel.mockClear();

  const standingTurn = await takeOne(input);
  expect(standingTurn.claimed).toMatchObject({
    workItemId: reserved.bootstrap.id, projectId: reserved.projectId, leaseGeneration: 1,
  });
  expect(freeModel).toHaveBeenCalledWith(
    expect.objectContaining({ key: null, runpod: null, fallbackModel: null }), 'free-fixture',
    expect.any(String), expect.any(String), expect.any(Object),
  );
  expect(noFetch).not.toHaveBeenCalled();
  expect(ordinarySearch).not.toHaveBeenCalled();
  expect(keylessSearch).toHaveBeenCalled();

  const nextTurn = await takeOne(input);
  expect(nextTurn.claimed).toMatchObject({ projectId });
  expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ leaseGeneration: 1 });
});
