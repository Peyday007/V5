import { execFileSync } from 'node:child_process';
import { getLayer } from '../server/repos/layers.ts';
import { registerRunArtifact, targetVersionForRun } from '../server/services/runArtifacts.ts';
import { chargedFailureDetail, freeLaneSkips } from '../server/services/freeLane/worker.ts';
import { createProject, getProject } from '../server/repos/projects.ts';
import { cancelWork } from '../server/repos/workQueue.ts';
import { standingProducerAdmissionReadings, standingVerifierAdmissionReadings, standingVerifierTurnReadings } from '../server/services/freeLane/worker.ts';
import { processReadings } from '../server/services/infra/incidents.ts';
import { setTimeout as waitForAsyncWork } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { createBin } from '../server/repos/bins.ts';
import { recordBinEvent } from '../server/repos/bins.ts';
import { getCandidate } from '../server/repos/russellCandidates.ts';
import { createFragments, createOrchestration, finishPass, getOrchestration, insertClaims, startPass, updateOrchestration, listClaimsForFragment, listFragments, updateFragment } from '../server/repos/research.ts';
import { createRun, getRun } from '../server/repos/runs.ts';
import { STANDING_PRODUCER_CONTINUATION_SQL, STANDING_PRODUCER_EXACT_FAILURE_SQL, STANDING_REPLACEMENT_EXHAUSTION_SQL, claimWork, type ClaimInput, completeWork, enqueueWork, getWorkItem, listLeases, listWorkItemsForOrchestration, releaseWork } from '../server/repos/workQueue.ts';
import { laneConfig, type Completer } from '../server/services/cheap/lane.ts';
import { ensureFreeWorkers, fragmentsWorkedNow, recordRouteOutcome, resetFreeLaneFitness, resetFreeLaneMemberships, resetRouteHealth, routeHold, ROUTE_FAILURE_LIMIT, standingVerificationRoleWitness, takeOne } from '../server/services/freeLane/worker.ts';
import { controlStep, startAdaptivePool, standingVerificationObservation, standingVerificationRecoveryExecutors, stopAdaptivePool } from '../server/services/freeLane/capacity.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { launch, type LaunchInput } from '../server/services/russell/launch.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { advancePacket, concludeUnworkablePackets } from '../server/services/research/packetRunner.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import type { SourceFetch } from '../server/services/sources/fetchForWorker.ts';
import { resetSearchState, SEARCH_OUTAGE_FRAGMENTS, webSearch } from '../server/services/sources/discover.ts';
import { freshProject, teardown, testDatabaseKind } from './helpers.ts';
import { createWorker } from '../server/repos/identity.ts';
import { getMissionByOrchestration, renewLiveMissionReservations } from '../server/repos/russellMissions.ts';
import { getReservation, revokeGoal } from '../server/repos/russellAuthority.ts';
import { takePairProbe, unfitNow, useStandingFragmentOpportunity } from '../server/services/freeLane/worker.ts';
import { getActiveSystemCommercialDiscoveryGrant } from '../server/services/industry/systemCommercialAuthority.ts';
import { readStandingVerificationRecovery } from '../server/services/research/packetRunner.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
import { forgetLiveGoalPackets, liveGoalWorkItemClause } from '../server/services/goals/goalWork.ts';
import { fragmentSearchRoom, webSearchRefusing } from '../server/services/sources/discover.ts';

afterEach(async () => {
  stopAdaptivePool();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await teardown();
});

it.skipIf(testDatabaseKind !== 'sqlite')('retains current standing producer witnesses and turn counters in the liveness workflow tail', async () => {
  await freshProject();
  const witnesses = Array.from({ length: 32 }, (_, index) => ({ workItemId: `wki_current_${index}`, stage: 'REFUSED' }));
  const turns = Array.from({ length: 4 }, (_, index) => ({ workerIndex: index, producerScans: index + 1 }));
  const db = getDb();
  for (let index = 1; index <= 6; index += 1) {
    const at = `2026-12-0${index}T00:00:00.000Z`;
    const readings = index === 6 ? { standingProducerAdmission: witnesses, standingVerifierTurns: turns } : {
      standingProducerAdmission: [{ workItemId: 'wki_historical_producer' }],
      standingVerifierAdmission: Array.from({ length: 32 }, () => ({ workItemId: 'wki_historical_verifier' })),
    };
    await db.run('INSERT INTO runtime_liveness (instance_id, started_at, alive_at, readings) VALUES (?, ?, ?, ?)',
      [`fixture-${index}`, at, at, JSON.stringify(readings)]);
  }
  const file = (await db.all<{ file: string }>('PRAGMA database_list')).find((row) => row.file)!.file;
  const lines = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/diagnose-readings.ts', 'liveness'], {
    env: { ...process.env, BRAIN_DATABASE_PROVIDER: 'sqlite', BRAIN_DB_PATH: file, BRAIN_STORAGE_PROVIDER: 'local' },
    encoding: 'utf8', timeout: 15_000,
  }).trimEnd().split('\n');
  expect(lines.length).toBeGreaterThan(60);
  const tail = lines.slice(-60).join('\n');
  expect(tail).toContain('standingProducerAdmission: fixture-6');
  expect(tail).not.toContain('wki_historical_producer');
  for (const witness of witnesses) expect(tail).toContain(`standingProducerAdmission: ${JSON.stringify(witness)}`);
  for (const turn of turns) expect(tail).toContain(`standingVerifierTurn: ${JSON.stringify(turn)}`);
}, 30_000);

it('distinguishes a missing bounded rank snapshot from an empty standing SQL page', async () => {
  await freshProject();
  const onStandingVerifierRead = vi.fn();
  const input: ClaimInput = {
    workerId: 'fixture-worker',
    systemCommercialFreeLane: true,
    scopes: [{ projectId: SYSTEM_COMMERCIAL_PROJECT_ID, scopes: ['queue:claim', 'research:write'] }],
    workTypes: ['RESEARCH_VERIFY'],
    excludeResearchProducer: true,
    standingVerifierFallback: true,
    admit: vi.fn(async () => ({ ok: true })),
    onStandingVerifierRead,
  };
  forgetLiveGoalPackets();
  const dbReads = vi.spyOn(getDb(), 'all');
  try {
    expect(await claimWork(input)).toEqual([]);
    expect(onStandingVerifierRead.mock.calls).toEqual([['cacheMiss']]);
    expect(dbReads).not.toHaveBeenCalled();

    await liveGoalWorkItemClause();
    dbReads.mockClear();
    onStandingVerifierRead.mockClear();
    expect(await claimWork(input)).toEqual([]);
    expect(onStandingVerifierRead.mock.calls).toEqual([['empty']]);
    expect(dbReads).toHaveBeenCalledTimes(1);
    expect(input.admit).not.toHaveBeenCalled();
  } finally {
    forgetLiveGoalPackets();
  }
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
  await checkStandingResearchTurn('BOOTSTRAP');
});

it('offers a held neutral standing SCAN ahead of ordinary queued research', async () => {
  await checkStandingResearchTurn('SCAN');
});

async function checkStandingResearchTurn(purpose: 'BOOTSTRAP' | 'SCAN') {
  const actualNow = Date.now.bind(Date);
  // The bootstrap control can leave the process-wide lookup cadence armed.
  const startOffset = purpose === 'SCAN' ? 120_000 : 0;
  if (startOffset) vi.spyOn(Date, 'now').mockImplementation(() => actualNow() + startOffset);
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  resetFreeLaneMemberships();
  const fixture = await freshProject();
  const projectId = fixture.project.id;
  const layerId = (await fixture.layerByName('Monetization Logic')).id;
  const reserved = await readyStandingBootstrap();
  if (purpose === 'SCAN') {
    const { createNode } = await import('../server/repos/industry.ts');
    const { node } = await createNode({
      projectId: reserved.projectId, parentId: null, kind: 'SECTOR', name: 'Wholesale trade', origin: 'SEED',
    });
    const updated = await getDb().run(
      "UPDATE industry_rounds SET purpose = 'SCAN', node_id = ?, bucket_id = 'quick-new-rule' WHERE project_id = ? AND purpose = 'BOOTSTRAP'",
      [node.id, reserved.projectId],
    );
    expect(updated.changes).toBe(1);
  }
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
  const producerLookup = () => standingVerifierTurnReadings()
    .find((entry) => entry.workerIndex === 0 && !entry.spillover)?.producerLookup;
  const beforeLookup = producerLookup();
  const latePacket = new Promise<{ id: string }>((resolve) => {
    release = () => resolve({ id: reserved.orchestrationId });
  });
  const read = vi.spyOn(db, 'get').mockImplementation((sql, params) =>
    sql.includes('SELECT m.orchestration_id AS id') ? latePacket : originalGet(sql, params),
  );
  try {
    const ordinaryTurn = await takeOne(input);
    expect(standingProducerAdmissionReadings().find((entry) => entry.workItemId === reserved.bootstrap.id)).toBeUndefined();

    expect(ordinaryTurn.claimed).toMatchObject({ projectId, leaseGeneration: 1 });
    expect(ordinary.map((item) => item.id)).toContain(ordinaryTurn.claimed!.workItemId);
    expect(standingVerifierTurnReadings()).toContainEqual(expect.objectContaining({
      workerIndex: 0, spillover: false,
      latest: expect.objectContaining({ standingScope: true, canAskVerify: false, askedVerify: false, claimedType: 'RESEARCH_FRAGMENT' }),
    }));
    expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 0 });
    release();
    await latePacket;
    expect(producerLookup()).toMatchObject({
      attempts: (beforeLookup?.attempts ?? 0) + 1,
      timeout: (beforeLookup?.timeout ?? 0) + 1,
      found: beforeLookup?.found ?? 0,
    });
    expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', leaseGeneration: 0 });
    const nextOrdinary = await takeOne(input);
    expect(nextOrdinary.claimed).toMatchObject({ projectId });
    expect(read.mock.calls.filter(([sql]) => sql.includes('SELECT m.orchestration_id AS id'))).toHaveLength(1);
  } finally {
    read.mockRestore();
    release();
  }
  vi.spyOn(Date, 'now').mockImplementation(() => actualNow() + startOffset + 61_000);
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
  if (purpose === 'SCAN') {
    vi.spyOn(Date, 'now').mockImplementation(() => actualNow() + startOffset + 6 * 60_000);
    await db.run("UPDATE work_items SET state = 'QUEUED', available_at = ? WHERE id = ?", ['2000-01-01T00:00:00.000Z', reserved.bootstrap.id]);
    const producerTurn = () => standingVerifierTurnReadings().find((entry) => entry.workerIndex === 0 && !entry.spillover)!;
    const searchRoom = vi.spyOn(await import('../server/services/sources/discover.ts'), 'fragmentSearchRoom').mockReturnValue(0);
    try {
      const lookupBefore = producerLookup();
      await takeOne(input);
      expect(producerTurn().lastProducerCapacityRefusal).toMatchObject({ fragmentsInFlight: 0, ordinaryLimit: 0 });
      expect(producerLookup()).toEqual(lookupBefore);
    } finally {
      searchRoom.mockRestore();
    }
    const heldBefore = producerTurn().producerTurnsWithStandingRoomHeld;
    const capacityBefore = producerTurn().producerTurnsWithoutSearchRoom;
    const scannedBefore = producerTurn().producerScans;
    expect(await useStandingFragmentOpportunity(() => true, 30_000, async () => {
      await takeOne(input);
      return true;
    })).toBe(true);
    expect(producerTurn().producerTurnsWithStandingRoomHeld).toBe(heldBefore + 1);
    expect(producerTurn().producerTurnsWithoutSearchRoom).toBe(capacityBefore);
    expect(producerTurn().producerScans).toBe(scannedBefore);
    for (let failure = 0; failure < ROUTE_FAILURE_LIMIT; failure += 1) {
      recordRouteOutcome('free-fixture', { ok: false, why: 'model call failed [provider availability]: fixture hold' });
    }
    await takeOne(input);
    expect(standingProducerAdmissionReadings()).toContainEqual(expect.objectContaining({
      workItemId: reserved.bootstrap.id, leaseGeneration: 1, stage: 'REFUSED', reason: 'ROUTE_HELD_OR_COOLING',
    }));
    const ownTurn = standingVerifierTurnReadings().find((entry) => entry.workerIndex === 0 && !entry.spillover);
    expect(ownTurn?.producerTurns).toBeGreaterThan(0);
    expect(ownTurn?.producerScans).toBeGreaterThan(0);
    resetRouteHealth();
  }
}

async function ordinaryResearch(projectId: string, layerId: string) {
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
  return (priority: number, targetWorkerId?: string) => enqueueWork({
    projectId, orchestrationId: orchestration.id, fragmentId: fragment!.id, workType: 'RESEARCH_FRAGMENT',
    priority, targetWorkerId, createdByType: 'SYSTEM',
  });
}

async function claimFixture() {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  resetFreeLaneFitness();
  resetFreeLaneMemberships();
  const { project, layerByName } = await freshProject();
  const { id: layerId } = await layerByName('Monetization Logic');
  return { projectId: project.id, layerId, reserved: await readyStandingBootstrap() };
}

const url = 'https://www.census.gov/library/publications/2026/econ/industry-classification.html';
const structure = 'The industry classification divides economic activity into agriculture, manufacturing, and services.';
const payment = 'Manufacturing firms sell fabricated components to business buyers through purchase orders.';
const page = ['Industry classification. The classification identifies the narrower industries and economic activity in each sector.', structure, payment].join(' ');
const readSource = vi.fn(async (asked: string): Promise<SourceFetch> => ({
  readable: true, requestedUrl: asked, finalUrl: asked, status: 200, contentType: 'text/html',
  retrievedAt: new Date().toISOString(), sha256: 'fixture', text: page, truncated: false, totalChars: page.length,
}));

it('reads the active reserved role pair without provisioning, dispatching, or making a provider call', async () => {
  const { projectId, reserved } = await claimFixture();
  await getDb().run("UPDATE work_items SET available_at = '9999-01-01T00:00:00.000Z' WHERE id = ?", [reserved.bootstrap.id]);
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'fixture-a,fixture-b' })!;
  const workers = await ensureFreeWorkers(config);
  const expected = { researcherWorkerId: workers[0]!.workerId, verifierWorkerId: workers[1]!.workerId };
  expect(standingVerificationRoleWitness(reserved.projectId, workers, config)).toBeNull();
  expect(await standingVerificationRecoveryExecutors(reserved.projectId)).toBeNull();
  expect(standingVerificationObservation()?.outcome).toBe('POOL_UNAVAILABLE');
  const completer = vi.fn(async () => { throw new Error('The role witness does not call providers'); });
  const search = vi.fn(async () => []);
  startAdaptivePool({
    config, completer, fetchSource: readSource, search, pressure: () => ({ db: false, lagMs: 0, cpu: 0 }),
    poolMax: null, grants: async () => [], stageReading: async () => null,
  }, 60_000);
  await vi.waitFor(async () => {
    expect(await standingVerificationRecoveryExecutors(reserved.projectId)).toEqual(expected);
  }, { timeout: 12_000, interval: 100 });
  const db = getDb();
  const get = vi.spyOn(db, 'get');
  const all = vi.spyOn(db, 'all');
  const run = vi.spyOn(db, 'run');
  const before = [get.mock.calls.length, all.mock.calls.length, run.mock.calls.length];
  const exact = standingVerificationRecoveryExecutors(reserved.projectId);
  const ordinary = standingVerificationRecoveryExecutors(projectId);
  expect([get.mock.calls.length, all.mock.calls.length, run.mock.calls.length]).toEqual(before);
  await expect(exact).resolves.toEqual(expected);
  await expect(ordinary).resolves.toBeNull();
  expect(standingVerificationObservation()?.outcome).toBe('PAIR_READY');
  resetFreeLaneMemberships();
  await expect(standingVerificationRecoveryExecutors(reserved.projectId)).resolves.toBeNull();
  await expect(standingVerificationRecoveryExecutors(reserved.projectId, { confirmStalledMemberships: true })).resolves.toEqual(expected);
  await db.run('UPDATE project_memberships SET scopes = ? WHERE project_id = ? AND principal_id = ?',
    [JSON.stringify(['project:read']), reserved.projectId, workers[1]!.workerId]);
  resetFreeLaneMemberships();
  await expect(standingVerificationRecoveryExecutors(reserved.projectId, { confirmStalledMemberships: true })).resolves.toBeNull();
  expect(standingVerificationObservation()?.outcome).toBe('PROJECT_MEMBERSHIP_NOT_ACTIVE');
  expect(standingVerificationRoleWitness(reserved.projectId, workers, config, Date.now() + 61_000)).toBeNull();
  vi.stubEnv('BRAIN_GB2_STOP', '1');
  expect(await standingVerificationRecoveryExecutors(reserved.projectId)).toBeNull();
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  await vi.waitFor(async () => {
    expect((await controlStep())?.models).toEqual([
      expect.objectContaining({ busy: 0 }),
      expect.objectContaining({ busy: 0 }),
    ]);
  }, { timeout: 12_000, interval: 100 });
  stopAdaptivePool();
  expect(await standingVerificationRecoveryExecutors(reserved.projectId)).toBeNull();
  expect(completer).not.toHaveBeenCalled();
  expect(search).not.toHaveBeenCalled();
  expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 0 });
}, 30_000);

it('records the exact capacity refusal until a fresh role witness replaces it', async () => {
  const { projectId, layerId, reserved } = await claimFixture();
  await getDb().run("UPDATE work_items SET available_at = '9999-01-01T00:00:00.000Z' WHERE id = ?", [reserved.bootstrap.id]);
  const offerFirst = await ordinaryResearch(projectId, layerId);
  const offerSecond = await ordinaryResearch(projectId, layerId);
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'fixture-a,fixture-b' })!;
  const workers = await ensureFreeWorkers(config);
  const expected = { researcherWorkerId: workers[0]!.workerId, verifierWorkerId: workers[1]!.workerId };
  resetSearchState();
  await webSearch('fixture capacity limit', {
    env: {}, fetchImpl: async () => new Response('', { status: 202 }), sleepMs: async () => {},
  });

  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const completer = vi.fn(async () => {
    await gate;
    return '{}';
  });
  const search = vi.fn(async () => []);
  startAdaptivePool({
    config, completer, fetchSource: readSource, search, pressure: () => ({ db: false, lagMs: 0, cpu: 0 }),
    poolMax: null, grants: async () => [], stageReading: async () => null,
  }, 60_000);
  let working: Promise<unknown> = Promise.resolve();
  try {
    await vi.waitFor(async () => {
      expect(await standingVerificationRecoveryExecutors(reserved.projectId)).toEqual(expected);
    }, { timeout: 12_000 });
    await offerFirst(8);
    await offerSecond(7);
    // The warmed pool may be sleeping. Exercise its real claim path directly.
    const input = { workers, worker: workers[0]!, index: 0, config, completer, fetchSource: readSource, search };
    working = Promise.allSettled([takeOne(input), takeOne(input)]);
    await vi.waitFor(() => expect(completer.mock.calls.length).toBeGreaterThanOrEqual(2), { timeout: 12_000 });
    expect(fragmentsWorkedNow()).toBe(SEARCH_OUTAGE_FRAGMENTS);

    const db = getDb();
    const reads = [vi.spyOn(db, 'get'), vi.spyOn(db, 'all'), vi.spyOn(db, 'run')];
    const before = reads.map((spy) => spy.mock.calls.length);
    const providerCalls = [completer.mock.calls.length, search.mock.calls.length];
    const current = standingVerificationRecoveryExecutors(reserved.projectId);
    expect(reads.map((spy) => spy.mock.calls.length)).toEqual(before);
    expect([completer.mock.calls.length, search.mock.calls.length]).toEqual(providerCalls);
    await expect(current).resolves.toBeNull();
    const refusal = standingVerificationObservation();
    expect(refusal).toMatchObject({
      at: expect.any(String), outcome: 'FRAGMENT_CAPACITY',
      fragmentCapacity: { reservedFragments: SEARCH_OUTAGE_FRAGMENTS, keylessFragmentLimit: SEARCH_OUTAGE_FRAGMENTS },
    });

    release();
    await vi.waitFor(() => expect(fragmentsWorkedNow()).toBe(0), { timeout: 12_000 });
    expect(standingVerificationObservation()).toEqual(refusal);
    await expect(standingVerificationRecoveryExecutors(reserved.projectId)).resolves.toEqual(expected);
    expect(standingVerificationObservation()?.outcome).toBe('PAIR_READY');
    expect(standingVerificationObservation()).not.toHaveProperty('fragmentCapacity');
  } finally {
    release();
    await working;
    resetSearchState();
  }
}, 45_000);

it.each([
  { models: 'fixture-a', sharedPrincipal: false, missing: 'a second worker' },
  { models: 'fixture-a,fixture-a', sharedPrincipal: false, missing: 'a distinct free route' },
  { models: 'fixture-a,fixture-b', sharedPrincipal: true, missing: 'a distinct worker principal' },
])('does not start reserved research without $missing', async ({ models, sharedPrincipal }) => {
  const { reserved } = await claimFixture();
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: models })!;
  const workers = await ensureFreeWorkers(config);
  if (sharedPrincipal) workers[1] = { ...workers[1]!, workerId: workers[0]!.workerId };
  const completer = vi.fn(async () => { throw new Error('The incomplete route configuration must be refused before model use'); });
  const noSources = vi.fn(async () => []);
  for (const [index, worker] of workers.entries()) {
    expect((await takeOne({
      worker, workers, index, config, spillover: true, completer,
      fetchSource: readSource, search: noSources, systemCommercialIo: { fetchSource: readSource, search: noSources },
    })).claimed).toBeNull();
  }
  expect(completer).not.toHaveBeenCalled();
  expect(noSources).not.toHaveBeenCalled();
  expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 0 });
});

function evidence(source: string, prompt: string, evidenceLane: string, finding: string, subject: string) {
  const line = prompt.split('\n').find((one) => one.startsWith('[S') && one.includes(source));
  const ref = /\[S(\d+)\.(\d+)\]/.exec(line ?? '');
  if (!ref) throw new Error('Expected source sentence was absent from the fixture prompt: ' + source);
  return {
    claim: source, claim_type: 'SOURCED_FACT', source: Number(ref[1]), sentences: [Number(ref[2])],
    source_title: 'Industry classification', source_publisher: 'U.S. Census Bureau', source_date: '2026-11-01',
    evidence_lane: evidenceLane, structural_finding: finding, structural_subject: subject,
    primary_source: true, confidence: 0.9,
  };
}

it.each([
  { waitForPreferred: true, researchRoute: 'fixture-a', verifyRoute: 'fixture-b' },
  { waitForPreferred: false, researchRoute: 'fixture-b', verifyRoute: 'fixture-a' },
])('reserves one GB2 verifier with research on $researchRoute and verification on $verifyRoute', verifyReservedFixture);

it.each([
  { checkerGate: 'held default' as const },
  { checkerGate: 'unfit default' as const },
])('applies verifier gates to the independent route with $checkerGate', async ({ checkerGate }) => {
  await verifyReservedFixture({
    waitForPreferred: false, researchRoute: 'fixture-b', verifyRoute: 'fixture-a', checkerGate,
  });
}, 30_000);

it('recovers a saturated verifier window in rank order without expanding standing authority', async () => {
  await verifyReservedFixture({
    waitForPreferred: true, researchRoute: 'fixture-a', verifyRoute: 'fixture-b', rankedBacklog: true,
  });
}, 30_000);

it('gives an independent spillover verifier one scoped turn after both ordinary rank windows miss', async () => {
  await verifyReservedFixture({
    waitForPreferred: true, researchRoute: 'fixture-b', verifyRoute: 'fixture-a',
    rankedBacklog: true, scopedBacklog: true,
  });
}, 30_000);

it('gives the native verifier a standing turn between ordinary verifier claims', async () => {
  await verifyReservedFixture({
    waitForPreferred: true, researchRoute: 'fixture-a', verifyRoute: 'fixture-b', nativeStandingTurn: true,
  });
}, 30_000);

it('uses the independent route pair after a producer provider cooldown elapses without recovery', async () => {
  await verifyReservedFixture({
    waitForPreferred: true, researchRoute: 'fixture-b', verifyRoute: 'fixture-a', producerProviderFailure: true,
  });
});

it('records when producer fitness keeps a refunded standing fragment on its original route', async () => {
  await verifyReservedFixture({
    waitForPreferred: true, researchRoute: 'fixture-a', verifyRoute: 'fixture-b', producerProviderFailure: true,
    alternateProducerUnfit: true,
  });
});

async function verifyReservedFixture({
  waitForPreferred, researchRoute, verifyRoute, checkerGate, rankedBacklog, scopedBacklog, nativeStandingTurn, producerProviderFailure,
  alternateProducerUnfit,
}: {
  waitForPreferred: boolean;
  researchRoute: string;
  verifyRoute: string;
  checkerGate?: 'held default' | 'unfit default';
  rankedBacklog?: boolean;
  scopedBacklog?: boolean;
  nativeStandingTurn?: boolean;
  producerProviderFailure?: boolean;
  alternateProducerUnfit?: boolean;
}): Promise<void> {
  const { projectId, layerId, reserved } = await claimFixture();
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'fixture-a,fixture-b' })!;
  const nativeWorkers = await ensureFreeWorkers(config);
  // A replacement fragment can have been produced by the other principal.
  const workers = scopedBacklog ? [...nativeWorkers].reverse() : nativeWorkers;
  let nowOffset = 0;
  const now = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => now() + nowOffset);
  let refund = true;
  const extractionRoutes: string[] = [];
  const verificationRoutes: string[] = [];
  const complete: Completer = async (_config, route, _system, prompt) => {
    if (prompt.includes('Name up to')) return JSON.stringify({ urls: [url] });
    if (prompt.includes('Extract the material claims')) {
      if (refund && producerProviderFailure) throw new Error('cheap lane HTTP 429');
      if (refund) return '';
      extractionRoutes.push(route);
      return JSON.stringify({ claims: [
        evidence(structure, prompt, 'sub_structure', 'SUB_INDUSTRY', 'manufacturing'),
        evidence(payment, prompt, 'money_path', 'TRANSACTION_TYPE', 'purchase orders for fabricated components'),
      ] });
    }
    if (prompt.includes('For each claim decide')) {
      verificationRoutes.push(route);
      const ids = [...new Set([...prompt.matchAll(/"claimId":\s*"([^"]+)"/g)].map((one) => one[1]!))];
      return JSON.stringify({ verdicts: ids.map((id) => ({
        claim_id: id, supports_claim: true, geography: 'MATCH', timeframe: 'MATCH', population: 'MATCH', definitions: 'MATCH',
        geography_basis: 'The source states the economy and market in scope.',
        timeframe_basis: 'The current period is covered.',
        population_basis: 'The actual industry is in scope.',
        definitions_basis: 'The classification defines the terms explicitly.',
      })), sufficiency: 'SUFFICIENT', missing_lanes: [] });
    }
    return '{}';
  };
  const noSearch = async () => [];
  let take = (index: number, spillover = false, lane = config, orderedWorkers = workers) => takeOne({
    worker: orderedWorkers[index]!, workers: orderedWorkers, index, config: lane, spillover, completer: complete,
    fetchSource: readSource, search: noSearch, systemCommercialIo: { fetchSource: readSource, search: noSearch },
  });

  const handedBack = await take(0);
  expect(handedBack).toMatchObject({ ok: false, claimed: { workItemId: reserved.bootstrap.id } });
  expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 1 });
  expect(standingVerificationRoleWitness(reserved.projectId, workers, config)).toBeNull();

  expect((await take(1, true)).claimed).toBeNull();
  expect(standingVerificationRoleWitness(reserved.projectId, workers, config)).toEqual({
    researcherWorkerId: workers[0]!.workerId, verifierWorkerId: workers[1]!.workerId,
  });

  refund = false;
  if (!waitForPreferred) {
    // A switched extraction still needs its original route for independent verification.
    // Neither a held alternate nor a globally held prospective checker may take this retry.
    for (const route of ['fixture-a', 'fixture-b']) {
      for (let failure = 0; failure < ROUTE_FAILURE_LIMIT; failure += 1) {
        recordRouteOutcome(route, { ok: false, why: 'model call failed [provider availability]: fixture hold' });
      }
      expect(routeHold(route)).not.toBeNull();
      expect(standingVerificationRoleWitness(reserved.projectId, workers, config)).toBeNull();
      const observeRefusal = vi.fn();
      expect(standingVerificationRoleWitness(reserved.projectId, workers, config, Date.now(), observeRefusal)).toBeNull();
      expect(observeRefusal.mock.calls).toEqual([['ROUTE_HELD']]);
      expect((await take(0)).claimed).toBeNull();
      expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 1 });
      resetRouteHealth();
    }
  }
  if (alternateProducerUnfit) {
    const prior = await enqueueWork({ projectId, workType: 'RESEARCH_FRAGMENT', createdByType: 'SYSTEM' });
    await getDb().run("UPDATE work_items SET state = 'FAILED' WHERE id = ?", [prior.id]);
    for (let rejected = 0; rejected < 5; rejected += 1) {
      await recordBinEvent({
        eventType: 'FREE_LANE_ITEM', projectId, workItemId: prior.id, workloadClass: 'RESEARCH_FRAGMENT',
        outcome: 'FAILED_RETRYABLE', reason: 'model fixture-b: fixture answer was rejected',
      });
    }
    resetFreeLaneFitness();
    expect(await unfitNow(config.models)).toContain('fixture-b|RESEARCH_FRAGMENT');
  }
  if (waitForPreferred) nowOffset = 6 * 60_000;
  expect(await take(0)).toMatchObject({ ok: true, claimed: { workItemId: reserved.bootstrap.id, leaseGeneration: 2 } });
  expect(new Set(extractionRoutes)).toEqual(new Set([researchRoute]));
  if (producerProviderFailure) {
    const events = await getDb().all<{ outcome: string; measures: string }>(
      "SELECT outcome, measures FROM bin_events WHERE work_item_id = ? AND event_type = 'FREE_LANE_ITEM' ORDER BY at ASC",
      [reserved.bootstrap.id],
    );
    expect(events.map(({ outcome, measures }) => ({ outcome, route: JSON.parse(measures).standingProducerRoute }))).toEqual([
      { outcome: 'RELEASED_TRANSIENT', route: { leaseGeneration: 1, preferred: 'fixture-a', alternate: 'fixture-b', selected: 'fixture-a', reason: 'PREFERRED_NO_ITEM_FAILURE' } },
      { outcome: 'SUBMITTED', route: { leaseGeneration: 2, preferred: 'fixture-a', alternate: 'fixture-b', selected: researchRoute, reason: alternateProducerUnfit
        ? 'ALTERNATE_PRODUCER_UNFIT' : 'PREFERRED_PROVIDER_FAILURE_MEMORY' } },
    ]);
  }
  const items = await listWorkItemsForOrchestration(reserved.orchestrationId);
  const verification = items.find((item) => item.workType === 'RESEARCH_VERIFY');
  expect(verification).toMatchObject({ state: 'QUEUED', attemptCount: 0 });
  expect(standingVerifierAdmissionReadings().find((reading) => reading.workItemId === verification!.id)).toBeUndefined();
  expect((await take(0, true)).claimed?.workItemId).not.toBe(verification!.id);
  if (checkerGate === 'held default') {
    expect((await take(1, false, { ...config, models: [researchRoute], alternateModel: null })).claimed).toBeNull();
    expect(standingVerifierAdmissionReadings()).toContainEqual(expect.objectContaining({
      workItemId: verification!.id, workerId: workers[1]!.workerId, leaseGeneration: 0,
      stage: 'REFUSED', reason: 'NO_INDEPENDENT_MODEL',
    }));
    const hold = (route: string) => {
      for (let failure = 0; failure < ROUTE_FAILURE_LIMIT; failure += 1) {
        recordRouteOutcome(route, { ok: false, why: 'model call failed [provider availability]: fixture hold' });
      }
      expect(routeHold(route)).not.toBeNull();
    };
    // Holding the actually independent route must still prevent a lease.
    hold(researchRoute);
    hold(verifyRoute);
    expect((await take(1)).claimed).toBeNull();
    expect(await listLeases(verification!.id)).toEqual([]);
    expect(processReadings()['standingVerifierAdmission']).toContainEqual(expect.objectContaining({
      workItemId: verification!.id, workerId: workers[1]!.workerId, leaseGeneration: 0,
      stage: 'REFUSED', reason: 'INDEPENDENT_ALTERNATE_HELD', route: verifyRoute, spillover: false,
    }));
    const heartbeat = JSON.parse(JSON.stringify(processReadings()));
    expect(heartbeat['standingVerifierAdmission']).toEqual(expect.arrayContaining([
      expect.objectContaining({
        workItemId: verification!.id, workerId: workers[0]!.workerId, leaseGeneration: 0,
        stage: 'REFUSED', reason: 'PRODUCER_PRINCIPAL', spillover: true,
      }),
      expect.objectContaining({
        workItemId: verification!.id, workerId: workers[1]!.workerId, leaseGeneration: 0,
        stage: 'REFUSED', reason: 'INDEPENDENT_ALTERNATE_HELD',
      }),
    ]));
    resetRouteHealth();
    hold(researchRoute);
    expect(routeHold(verifyRoute)).toBeNull();
  }
  if (checkerGate === 'unfit default') {
    // Make the checker's configured route unfit and not due a probe. It will
    // not answer this check anyway because it produced the fragment.
    const prior = await enqueueWork({ projectId, workType: 'RESEARCH_VERIFY', createdByType: 'SYSTEM' });
    await getDb().run("UPDATE work_items SET state = 'FAILED' WHERE id = ?", [prior.id]);
    for (let rejected = 0; rejected < 5; rejected += 1) {
      await recordBinEvent({
        eventType: 'FREE_LANE_ITEM', projectId, workItemId: prior.id, workloadClass: 'RESEARCH_VERIFY',
        outcome: 'FAILED_RETRYABLE', reason: `model ${researchRoute}: fixture's answer was rejected`,
      });
    }
    resetFreeLaneFitness();
    takePairProbe(researchRoute, 'RESEARCH_VERIFY');
    const unfit = await unfitNow(config.models);
    expect(unfit.has(`${researchRoute}|RESEARCH_VERIFY`)).toBe(true);
    expect(unfit.has(`${verifyRoute}|RESEARCH_VERIFY`)).toBe(false);
  }
  if (rankedBacklog) {
    expect(verification).toMatchObject({ priority: 7, targetWorkerId: null, leaseGeneration: 0, attemptCount: 0 });
    const checker = workers[1]!;
    const foregroundSize = 60;
    const addVerifier = async (producerWorkerId: string, priority: number, refunded = false) => {
      const addResearch = await ordinaryResearch(projectId, layerId);
      const producer = await addResearch(8);
      const [lease] = await claimWork({
        workerId: producerWorkerId, orchestrationId: producer.orchestrationId, workTypes: ['RESEARCH_FRAGMENT'],
        scopes: [{ projectId, scopes: workType('RESEARCH_FRAGMENT').requiredScopes }],
      });
      expect(lease).toMatchObject({ workItemId: producer.id });
      const proof = { ...lease!, workerId: producerWorkerId };
      if (refunded) {
        expect(await releaseWork(proof, 'Refunded foreground fixture')).toMatchObject({ ok: true });
        await cancelWork(producer.id, 'Producer lease history is preserved across its replacement');
      } else {
        expect(await completeWork(proof, { summary: 'Foreground claims fixture' })).toMatchObject({ ok: true });
      }
      await updateFragment(producer.fragmentId!, { status: 'VALIDATING' });
      const item = await enqueueWork({
        projectId, orchestrationId: producer.orchestrationId, fragmentId: producer.fragmentId, workType: 'RESEARCH_VERIFY',
        requiredScopes: workType('RESEARCH_VERIFY').requiredScopes, createdByType: 'SYSTEM', priority,
      });
      return { item, producer };
    };
    const { item: mixed, producer: mixedProducer } = await addVerifier(workers[0]!.workerId, 9);
    await getDb().run('UPDATE work_items SET available_at = ? WHERE id = ?', ['2000-01-01T00:00:00.000Z', mixed.id]);
    await recordBinEvent({
      eventType: 'FREE_LANE_ITEM', projectId, workItemId: mixedProducer.id, workloadClass: 'RESEARCH_FRAGMENT',
      outcome: 'SUBMITTED', reason: 'model fixture-a', measures: { servedBy: [...config.models] },
    });
    resetFreeLaneFitness();
    for (let index = 0; index < foregroundSize; index += 1) {
      await addVerifier(checker.workerId, 9, index === 0);
    }
    const { item: ordinary } = await addVerifier(workers[0]!.workerId, 8);
    await insertClaims([{
      orchestrationId: ordinary.orchestrationId!, fragmentId: ordinary.fragmentId!, passId: null, passKey: 'TARGETED',
      claim: structure, sourceUrl: url, sourceTitle: 'Fixture text', sourcePublisher: 'Fixture',
      evidenceExcerpt: page, evidenceLocator: 'section 1', evidenceLane: 'sub_structure',
      sourceDate: '2026-12-01', retrievedAt: '2026-12-01', confidence: 0.8, validationState: 'SOURCED',
      validationDetail: null, sourced: true, accepted: false, contentHash: 'higher-rank-ordinary-fixture',
    }]);
    const foreign = await createProject({ name: 'Unassigned verifier project', slug: 'unassigned-verifier-fixture' });
    const unreachable = await enqueueWork({
      projectId: foreign.id, workType: 'RESEARCH_VERIFY', requiredScopes: workType('RESEARCH_VERIFY').requiredScopes,
      createdByType: 'SYSTEM', priority: 9,
    });
    resetFreeLaneMemberships();
    const producerRefusals = () => Object.entries(freeLaneSkips())
      .find(([reason]) => reason.startsWith(`${checker.model}: NOT_INDEPENDENT:`))?.[1] ?? 0;
    const filteredCalls = (queries: ReadonlyArray<readonly unknown[]>) => queries.filter(([sql]) =>
      typeof sql === 'string' && sql.includes('AND (SELECT 1 FROM work_items f JOIN work_leases l'),
    ).length;
    const db = getDb();
    const readAll = db.all.bind(db);
    const all = vi.spyOn(db, 'all');
    const checkerMeter = () => standingVerifierTurnReadings().find((reading) => reading.workerIndex === 1 && !reading.spillover);
    const failedBefore = checkerMeter()?.failuresBeforeVerify ?? 0;
    all.mockImplementation((sql, params) => sql.includes('SELECT work_type, MAX(priority) AS top FROM work_items')
      ? Promise.reject(new Error('Fixture waiting-type read failed')) : readAll(sql, params));
    await expect(take(1)).rejects.toThrow('Fixture waiting-type read failed');
    expect(checkerMeter()).toMatchObject({
      failuresBeforeVerify: failedBefore + 1, lastFailureBeforeVerify: 'WAITING_TYPES',
      latest: { standingScope: true, askedVerify: false, claimedType: null },
    });
    all.mockImplementation(readAll);
    all.mockClear();
    const mixedBefore = producerRefusals();
    expect((await take(1)).claimed).toBeNull();
    expect(producerRefusals() - mixedBefore).toBe(55 + 9);
    expect(filteredCalls(all.mock.calls)).toBe(0);
    expect(await listLeases(mixed.id)).toEqual([]);
    await cancelWork(mixed.id, 'Remove the fixture model refusal to isolate immutable principal refusals');
    all.mockClear();
    const before = producerRefusals();
    const beforeScan = checkerMeter()!;
    expect(await take(1)).toMatchObject({ claimed: { workItemId: ordinary.id } });
    const callCount = all.mock.calls.length;
    expect(checkerMeter()).toMatchObject({
      verifyScans: beforeScan.verifyScans + 2,
      verifyScansCompleted: beforeScan.verifyScansCompleted + 2,
      standingScopedVerifyScans: beforeScan.standingScopedVerifyScans + 2,
      filteredVerifyScans: beforeScan.filteredVerifyScans + 1,
      verifierOffers: beforeScan.verifierOffers + 57,
      standingVerifierOffers: beforeScan.standingVerifierOffers,
      latest: { standingScope: true, canAskVerify: true, waitingVerifyPriority: 9, askedVerify: true, claimedType: 'RESEARCH_VERIFY' },
    });
    expect(all.mock.calls).toHaveLength(callCount);
    expect(filteredCalls(all.mock.calls)).toBe(1);
    all.mockRestore();
    expect(producerRefusals() - before).toBe(56);
    expect(await listLeases(ordinary.id)).toEqual([expect.objectContaining({ workerId: checker.workerId })]);
    expect(await listLeases(verification!.id)).toEqual([]);
    expect(await listLeases(unreachable.id)).toEqual([]);

    const mission = await getMissionByOrchestration(reserved.orchestrationId);
    expect(mission?.reservationId).toBeTruthy();
    const expired = '2000-01-01T00:00:00.000Z';
    await getDb().run('UPDATE russell_budget_reservations SET expires_at = ? WHERE id = ?', [expired, mission!.reservationId]);
    expect(await getReservation(mission!.reservationId!)).toMatchObject({ state: 'HELD', expiresAt: expired });

    const routesBeforeStop = verificationRoutes.length;
    vi.stubEnv('BRAIN_GB2_STOP', '1');
    expect((await take(1)).claimed).toBeNull();
    expect(await listLeases(verification!.id)).toEqual([]);
    expect(verificationRoutes).toHaveLength(routesBeforeStop);
    expect(standingVerifierAdmissionReadings()).toContainEqual(expect.objectContaining({
      workItemId: verification!.id, workerId: checker.workerId, leaseGeneration: 0,
      stage: 'REFUSED', reason: 'STANDING_AUTHORITY_UNAVAILABLE',
    }));
    vi.stubEnv('BRAIN_GB2_STOP', undefined);
    if (scopedBacklog) {
      for (let index = 0; index < 8; index += 1) {
        const { producer } = await addVerifier(workers[0]!.workerId, 8);
        await recordBinEvent({
          eventType: 'FREE_LANE_ITEM', projectId, workItemId: producer.id, workloadClass: 'RESEARCH_FRAGMENT',
          outcome: 'SUBMITTED', reason: 'model fixture-b', measures: { servedBy: [...config.models] },
        });
      }
      resetFreeLaneFitness();
      const beforeRankMiss = checkerMeter()!;
      const queries = vi.spyOn(db, 'all');
      try {
        expect((await take(1)).claimed).toBeNull();
        expect(filteredCalls(queries.mock.calls)).toBe(1);
        expect(checkerMeter()).toMatchObject({ standingVerifierOffers: beforeRankMiss.standingVerifierOffers });
        expect(await listLeases(verification!.id)).toEqual([]);
      } finally {
        queries.mockRestore();
      }
    }
  }
  if (nativeStandingTurn) {
    expect(verification).toMatchObject({ priority: 7, leaseGeneration: 0 });
    const checker = workers[1]!;
    const ordinary = [];
    for (let count = 0; count < 4; count += 1) {
      const addResearch = await ordinaryResearch(projectId, layerId);
      const producer = await addResearch(8);
      const [lease] = await claimWork({
        workerId: workers[0]!.workerId, orchestrationId: producer.orchestrationId,
        workTypes: ['RESEARCH_FRAGMENT'], scopes: [{ projectId, scopes: workType('RESEARCH_FRAGMENT').requiredScopes }],
      });
      expect(lease).toMatchObject({ workItemId: producer.id });
      expect(await completeWork({ ...lease!, workerId: workers[0]!.workerId }, { summary: 'Producer fixture' }))
        .toMatchObject({ ok: true });
      ordinary.push(await enqueueWork({
        projectId, orchestrationId: producer.orchestrationId, fragmentId: producer.fragmentId,
        workType: 'RESEARCH_VERIFY', requiredScopes: workType('RESEARCH_VERIFY').requiredScopes,
        createdByType: 'SYSTEM', priority: 9,
      }));
    }
    await liveGoalWorkItemClause();
    const standingScans = () => standingVerifierTurnReadings()
      .find((reading) => reading.workerIndex === 1 && !reading.spillover)?.standingOnlyVerifyScans ?? 0;
    const scansBefore = standingScans();
    vi.stubEnv('BRAIN_GB2_STOP', '1');
    expect((await take(1)).claimed).toMatchObject({ workItemId: ordinary[0]!.id });
    expect(standingScans()).toBe(scansBefore);
    expect(await listLeases(verification!.id)).toEqual([]);
    vi.stubEnv('BRAIN_GB2_STOP', undefined);

    expect((await take(1)).claimed).toMatchObject({ workItemId: ordinary[1]!.id });
    expect(await listLeases(verification!.id)).toEqual([]);
    const db = getDb();
    const readAll = db.all.bind(db);
    const queries = vi.spyOn(db, 'all');
    try {
      const scopedRank = (sql: string, params?: readonly unknown[]) => /SELECT work_items\.\*\s+FROM \(/.test(sql) &&
        params?.includes(reserved.projectId) && !params.includes(projectId);
      queries.mockImplementation((sql, params) => scopedRank(sql, params)
        ? Promise.reject(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }))
        : readAll(sql, params));
      expect((await take(1)).claimed).toMatchObject({ workItemId: ordinary[2]!.id });
      expect(await listLeases(verification!.id)).toEqual([]);
      expect(standingScans()).toBe(scansBefore + 1);
      expect(standingVerifierTurnReadings()).toContainEqual(expect.objectContaining({
        workerIndex: 1, spillover: false, standingOnlyVerifyReads: expect.objectContaining({ transientFailure: 1 }),
      }));

      const clock = performance.now.bind(performance);
      let advanceClock = 120_000;
      vi.spyOn(performance, 'now').mockImplementation(() => clock() + advanceClock);
      queries.mockImplementation(readAll);
      queries.mockClear();
      expect(await take(1)).toMatchObject({ ok: true, claimed: { workItemId: verification!.id } });
      const scoped = queries.mock.calls.filter(([sql, params]) => scopedRank(sql, params));
      expect(scoped).toHaveLength(1);
      expect(scoped[0]![0]).toContain('LIMIT 8');
      expect(standingScans()).toBe(scansBefore + 2);
      expect(await listLeases(verification!.id)).toEqual([expect.objectContaining({
        workerId: checker.workerId, outcome: 'SUCCEEDED',
      })]);

      advanceClock += 120_000;
      expect((await take(1)).claimed).toMatchObject({ workItemId: ordinary[3]!.id });
      expect(standingScans()).toBe(scansBefore + 2);
    } finally {
      queries.mockRestore();
    }
    const claims = await listClaimsForFragment(reserved.bootstrap.fragmentId!);
    expect(claims.length).toBe(2);
    expect(claims.every((claim) => claim.accepted)).toBe(true);
    return;
  }
  if (scopedBacklog) {
    const takeWithRoles = take;
    take = async () => {
      take = takeWithRoles;
      const spill = () => takeWithRoles(0, true, config, nativeWorkers);
      expect((await spill()).claimed).toMatchObject({ workType: 'RESEARCH_FRAGMENT', projectId });
      expect(await listLeases(verification!.id)).toEqual([]);
      const db = getDb();
      const later = '9999-01-01T00:00:00.000Z';
      const deferOtherFixtureWork = () => db.run(`UPDATE work_items SET available_at = ? WHERE project_id IN (?, ?)
        AND work_type <> 'RESEARCH_VERIFY' AND state = 'QUEUED'`, [later, projectId, reserved.projectId]);
      await deferOtherFixtureWork();
      const queries = vi.spyOn(db, 'all');
      const scopedScans = () => queries.mock.calls.filter(([sql, params]) => /SELECT work_items\.\*\s+FROM \(/.test(sql) &&
        params?.includes(reserved.projectId) && !params.includes(projectId));
      const tierReads = () => queries.mock.calls.filter(([sql]) => sql.includes('live_packets LIMIT')).length;
      const standingScans = () => standingVerifierTurnReadings()
        .find((reading) => reading.workerIndex === 0 && reading.spillover)?.standingOnlyVerifyScans ?? 0;
      const initialStandingScans = standingScans();
      const standingReadRows = () => standingVerifierTurnReadings()
        .find((reading) => reading.workerIndex === 0 && reading.spillover)?.standingOnlyVerifyReads.rows ?? 0;
      const initialStandingReadRows = standingReadRows();
      try {
        const routesBeforeStop = verificationRoutes.length;
        vi.stubEnv('BRAIN_GB2_STOP', '1');
        expect((await spill()).claimed).toBeNull();
        expect(scopedScans()).toHaveLength(0);
        expect(verificationRoutes).toHaveLength(routesBeforeStop);
        expect(await listLeases(verification!.id)).toEqual([]);
        const existingTierReads = tierReads();
        vi.stubEnv('BRAIN_GB2_STOP', undefined);

        queries.mockClear();
        const observed = await spill();
        expect(observed).toMatchObject({ ok: true, claimed: { workItemId: verification!.id } });
        expect(scopedScans()).toHaveLength(1);
        expect(scopedScans()[0]![0]).toContain('LIMIT 8');
        expect(standingScans()).toBe(initialStandingScans + 1);
        expect(standingReadRows()).toBe(initialStandingReadRows + 1);
        expect(tierReads()).toBe(existingTierReads);
        expect(await listLeases(verification!.id)).toEqual([
          expect.objectContaining({ workerId: nativeWorkers[0]!.workerId, outcome: 'SUCCEEDED' }),
        ]);
        await deferOtherFixtureWork();
        queries.mockClear();
        expect((await spill()).claimed).toBeNull();
        expect(scopedScans()).toHaveLength(0);
        expect(standingScans()).toBe(initialStandingScans + 1);
        expect(standingReadRows()).toBe(initialStandingReadRows + 1);
        return observed;
      } finally {
        queries.mockRestore();
      }
    };
  }
  expect(await take(1)).toMatchObject({ ok: true, claimed: { workItemId: verification!.id } });
  expect(new Set(verificationRoutes)).toEqual(new Set([verifyRoute]));
  expect(standingVerifierAdmissionReadings().filter((reading) => reading.workItemId === verification!.id && reading.workerId === workers[1]!.workerId)).toEqual([
    expect.objectContaining({
      workItemId: verification!.id, workerId: workers[1]!.workerId, leaseGeneration: 0,
      stage: 'PASSED_ADMISSION', route: verifyRoute, spillover: scopedBacklog === true,
    }),
  ]);
  if (checkerGate === 'held default') expect(routeHold(researchRoute)).not.toBeNull();
  const ledger = await getDb().all<{ worker_id: string; outcome: string }>(
    'SELECT worker_id, outcome FROM work_leases WHERE work_item_id = ? ORDER BY lease_generation', [reserved.bootstrap.id],
  );
  expect(ledger).toEqual([
    { worker_id: workers[0]!.workerId, outcome: 'RELEASED' },
    { worker_id: workers[0]!.workerId, outcome: 'SUCCEEDED' },
  ]);
  const claims = await listClaimsForFragment(reserved.bootstrap.fragmentId!);
  expect(claims).toHaveLength(2);
  expect(claims.every((claim) => claim.accepted)).toBe(true);

  if (rankedBacklog) {
    const remaining = await getDb().get<{ n: number | string }>(
      "SELECT COUNT(*) AS n FROM work_items WHERE project_id = ? AND work_type = 'RESEARCH_VERIFY' AND priority = 9 AND state = 'QUEUED' AND lease_generation = 0",
      [projectId],
    );
    expect(Number(remaining?.n)).toBe(60);
    await getDb().run("UPDATE work_items SET available_at = '9999-01-01T00:00:00.000Z' WHERE project_id = ? AND work_type = ?", [
      projectId, 'RESEARCH_VERIFY',
    ]);
  }
  if (checkerGate === 'held default') resetRouteHealth();

  // Isolate ordinary claim eligibility from the synthesis stage that the verified
  // reserved packet just queued. The standing grant remains active throughout.
  await getDb().run(
    "UPDATE work_items SET available_at = '9999-01-01T00:00:00.000Z' WHERE orchestration_id = ? AND state = 'QUEUED'",
    [reserved.orchestrationId],
  );
  refund = true;
  const addOrdinary = await ordinaryResearch(projectId, layerId);
  for (const index of [0, 1]) {
    const ordinary = await addOrdinary(9);
    resetFreeLaneMemberships();
    expect(await take(index, true)).toMatchObject({ claimed: { workItemId: ordinary.id, projectId } });
    expect(await getDb().all('SELECT worker_id FROM work_leases WHERE work_item_id = ?', [ordinary.id])).toEqual([
      { worker_id: workers[index]!.workerId },
    ]);
    // Do not offer the same ordinary item while testing the other worker.
    await getDb().run("UPDATE work_items SET available_at = '9999-01-01T00:00:00.000Z' WHERE id = ?", [ordinary.id]);
  }
  if (checkerGate === 'held default') {
    const ordinaryVerifier = await enqueueWork({ projectId, workType: 'RESEARCH_VERIFY', createdByType: 'SYSTEM', priority: 9 });
    expect(await take(1, true)).toMatchObject({ claimed: { workItemId: ordinaryVerifier.id, projectId } });
    expect(standingVerifierAdmissionReadings().find((reading) => reading.workItemId === ordinaryVerifier.id)).toBeUndefined();
  }
}

it('uses the active native pair to resume an original verifier excluded by both research leases', async () => {
  const { reserved: { projectId, orchestrationId, bootstrap } } = await claimFixture();
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'fixture-a,fixture-b' })!;
  const workers = await ensureFreeWorkers(config);
  const [researcher, verifier] = workers;
  // Seed the actual lease history left by the previous claim policy. The
  // current native take path will preserve the second worker on the repair.
  for (const [index, worker] of workers.entries()) {
    const [lease] = await claimWork({
      workerId: worker.workerId, systemCommercialFreeLane: true, orchestrationId,
      workTypes: ['RESEARCH_FRAGMENT'], scopes: [{ projectId, scopes: [...workType('RESEARCH_FRAGMENT').requiredScopes] }],
    });
    expect(lease).toMatchObject({ workItemId: bootstrap.id, leaseGeneration: index + 1 });
    const proof = { ...lease!, workerId: worker.workerId };
    expect(index === 0 ? await releaseWork(proof, 'Fixture timeout') : await completeWork(proof, { summary: 'Fixture claims' }))
      .toMatchObject({ ok: true });
  }
  const [original] = await listFragments(orchestrationId);
  const claims = await insertClaims([{
    orchestrationId, fragmentId: original!.id, passId: null, passKey: 'TARGETED',
    claim: structure, sourceUrl: url, sourceTitle: 'Fixture text', sourcePublisher: 'Fixture',
    evidenceExcerpt: page, evidenceLocator: 'section 1', evidenceLane: 'sub_structure',
    sourceDate: '2026-12-01', retrievedAt: '2026-12-01', confidence: 0.8, validationState: 'SOURCED',
    validationDetail: null, sourced: true, accepted: false, contentHash: 'fixture',
  }]);
  await updateFragment(original!.id, { status: 'VALIDATING' });
  await advancePacket(orchestrationId);
  const [queued] = (await listWorkItemsForOrchestration(orchestrationId)).filter((item) => item.workType === 'RESEARCH_VERIFY');
  expect(queued).toMatchObject({ state: 'QUEUED', leaseGeneration: 0 });
  const oldLeases = await listLeases(bootstrap.id);
  const completer = vi.fn(async () => { throw new Error('The reconciliation does not call providers'); });
  const search = vi.fn(async () => []);
  startAdaptivePool({
    config, completer, fetchSource: readSource, search, pressure: () => ({ db: false, lagMs: 0, cpu: 0 }),
    poolMax: null, grants: async () => [], stageReading: async () => null,
  }, 60_000);
  await vi.waitFor(async () => {
    expect(await standingVerificationRecoveryExecutors(projectId)).toEqual({
      researcherWorkerId: researcher!.workerId, verifierWorkerId: verifier!.workerId,
    });
  }, { timeout: 12_000, interval: 100 });
  expect(await concludeUnworkablePackets(10)).toEqual([{ orchestrationId, retired: 1 }]);
  expect(await getWorkItem(queued!.id)).toMatchObject({ state: 'CANCELLED', attemptCount: 0, leaseGeneration: 1 });
  expect(await listLeases(queued!.id)).toEqual([]);
  const [previous, repair] = await listFragments(orchestrationId);
  expect(previous).toMatchObject({ id: original!.id, status: 'BLOCKED' });
  expect(repair).toMatchObject({ attempt: 2, parentFragmentId: original!.id });
  expect(await listClaimsForFragment(repair!.id)).toEqual([]);
  expect(await listClaimsForFragment(original!.id)).toEqual(claims);
  expect(await listLeases(bootstrap.id)).toEqual(oldLeases);
}, 30_000);

async function nativeVerificationFixture(stalled = false) {
  const { projectId: ordinaryProject, layerId, reserved: { projectId, orchestrationId, bootstrap } } = await claimFixture();
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'fixture-a,fixture-b' })!;
  const workers = await ensureFreeWorkers(config);
  const [researcher, verifier] = workers;
  // Seed the actual lease history left by the previous claim policy. The
  // current native take path will preserve the second worker on the repair.
  for (const [index, worker] of workers.entries()) {
    const [lease] = await claimWork({
      workerId: worker.workerId, systemCommercialFreeLane: true, orchestrationId,
      workTypes: ['RESEARCH_FRAGMENT'], scopes: [{ projectId, scopes: [...workType('RESEARCH_FRAGMENT').requiredScopes] }],
    });
    expect(lease).toMatchObject({ workItemId: bootstrap.id, leaseGeneration: index + 1 });
    const proof = { ...lease!, workerId: worker.workerId };
    expect(index === 0 ? await releaseWork(proof, 'Fixture timeout') : await completeWork(proof, { summary: 'Fixture claims' }))
      .toMatchObject({ ok: true });
  }
  const [original] = await listFragments(orchestrationId);
  const claims = await insertClaims([{
    orchestrationId, fragmentId: original!.id, passId: null, passKey: 'TARGETED',
    claim: structure, sourceUrl: url, sourceTitle: 'Fixture text', sourcePublisher: 'Fixture',
    evidenceExcerpt: page, evidenceLocator: 'section 1', evidenceLane: 'sub_structure',
    sourceDate: '2026-12-01', retrievedAt: '2026-12-01', confidence: 0.8, validationState: 'SOURCED',
    validationDetail: null, sourced: true, accepted: false, contentHash: 'fixture',
  }]);
  await updateFragment(original!.id, { status: 'VALIDATING' });
  await advancePacket(orchestrationId);
  const [queued] = (await listWorkItemsForOrchestration(orchestrationId)).filter((item) => item.workType === 'RESEARCH_VERIFY');
  expect(queued).toMatchObject({ state: 'QUEUED', leaseGeneration: 0 });
  const oldLeases = await listLeases(bootstrap.id);
  const mission = (await getMissionByOrchestration(orchestrationId))!;
  if (stalled) {
    const expiredAt = new Date(Date.now() - 720 * 60_000).toISOString();
    await getDb().run('UPDATE research_orchestrations SET updated_at = ? WHERE id = ?', [expiredAt, orchestrationId]);
    await getDb().run('UPDATE russell_budget_reservations SET expires_at = ? WHERE id = ?', [expiredAt, mission.reservationId]);
    expect(await readStandingVerificationRecovery(orchestrationId)).toMatchObject({ selectedNext: true, stalledHold: true });
  }
  const reservation = await getReservation(mission.reservationId!);
  const completer = vi.fn(async () => { throw new Error('The reconciliation does not call providers'); });
  const search = vi.fn(async () => []);
  startAdaptivePool({
    config, completer, fetchSource: readSource, search, pressure: () => ({ db: false, lagMs: 0, cpu: 0 }),
    poolMax: null, grants: async () => [], stageReading: async () => null,
  }, 60_000);
  await vi.waitFor(async () => {
    expect(await standingVerificationRecoveryExecutors(projectId)).toEqual({
      researcherWorkerId: researcher!.workerId, verifierWorkerId: verifier!.workerId,
    });
  }, { timeout: 12_000, interval: 100 });
  return {
    ordinaryProject, layerId, projectId, orchestrationId, bootstrap, config, workers, researcher,
    original, claims, queued, oldLeases, mission, reservation, completer, search,
  };
}

it.each([
  'recover', 'stop', 'pool stop', 'pass expired', 'pass expires during write',
  'candidate displaced', 'grant revoked', 'two exhausted windows',
] as const)('offers the exact stalled verification one bounded opening under five ordinary leases: %s', async (mode) => {
  const {
    ordinaryProject, layerId, projectId, orchestrationId, bootstrap, config, workers, researcher,
    original, claims, queued, oldLeases, mission, reservation, completer, search,
  } = await nativeVerificationFixture(true);
  await vi.waitFor(async () => {
    expect((await controlStep())?.models).toEqual([
      expect.objectContaining({ busy: 0 }),
      expect.objectContaining({ busy: 0 }),
    ]);
  }, { timeout: 12_000, interval: 100 });
  resetSearchState();
  expect(fragmentSearchRoom({})).toBeGreaterThanOrEqual(6);
  const refused = vi.fn(async () => new Response('', { status: 202 })) as typeof fetch;
  expect(await webSearch('fixture ordinary versus keyless capacity', {
    fetchImpl: refused, env: {}, sleepMs: async () => {},
  })).toEqual([]);
  expect(refused).toHaveBeenCalledTimes(2);
  expect(webSearchRefusing({})).toBe(true);
  expect(fragmentSearchRoom({})).toBe(2);
  // Let ordinary admission see a configured keyed route. The controlled
  // provider below intercepts every actual invocation and never calls it.
  vi.stubEnv('BRAIN_SEARCH_API_KEY', 'AIzaSyTEST-not-a-real-key-0123456789abc');
  vi.stubEnv('BRAIN_SEARCH_ENGINE_ID', 'a1b2c3d4e5f6g7h8i');
  expect(fragmentSearchRoom()).toBe(Infinity);
  const waiting: { finish: () => void; result: ReturnType<typeof takeOne> }[] = [];
  async function occupyOne() {
    const add = await ordinaryResearch(ordinaryProject, layerId);
    const item = await add(9);
    resetFreeLaneMemberships();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const provider = vi.fn(async () => {
      await gate;
      throw new Error('Local fixture releases the search slot');
    });
    const result = takeOne({ worker: researcher!, workers, index: 0, config, completer, fetchSource: readSource, search: provider });
    waiting.push({ finish, result });
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1), { timeout: 2_000 });
    expect(await getWorkItem(item.id)).toMatchObject({ state: 'LEASED', attemptCount: 1 });
  }
  let passActive = true;
  try {
    for (let i = 0; i < 5; i += 1) await occupyOne();
    const windowCase = mode === 'two exhausted windows';
    if (windowCase) vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
    const recovery = concludeUnworkablePackets(10, undefined, () => passActive);
    await vi.waitFor(() => expect(standingVerificationObservation()).toMatchObject({
      outcome: 'FRAGMENT_CAPACITY', fragmentCapacity: { reservedFragments: 5, keylessFragmentLimit: 2 },
    }));
    expect(await getWorkItem(queued!.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 0 });
    expect(await getReservation(mission.reservationId!)).toEqual(reservation);
    const unrelatedOffer = vi.fn();
    await expect(standingVerificationRecoveryExecutors(ordinaryProject, {
      confirmStalledMemberships: true, onFragmentCapacity: unrelatedOffer,
    })).resolves.toBeNull();
    expect(unrelatedOffer).not.toHaveBeenCalled();

    const add = await ordinaryResearch(ordinaryProject, layerId);
    const refill = await add(9);
    const model = vi.fn(async () => 'not-json');
    const io = { worker: researcher!, workers, index: 0, config, completer: model, fetchSource: readSource, search };
    if (windowCase) {
      expect((await takeOne(io)).claimed).toBeNull();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await recovery).toEqual([]);

      // No earlier lease drains. Ordinary keyed work is eligible in the
      // intervening turn but the same exact verifier cannot reopen a pause.
      expect(await concludeUnworkablePackets(10)).toEqual([]);
      expect((await takeOne(io)).claimed?.workItemId).toBe(refill.id);
      const addSecond = await ordinaryResearch(ordinaryProject, layerId);
      const secondRefill = await addSecond(9);
      await vi.advanceTimersByTimeAsync(20_000);
      const beforeSecond = standingVerificationObservation();
      let secondSettled = false;
      const second = concludeUnworkablePackets(10).finally(() => { secondSettled = true; });
      await vi.waitFor(() => {
        expect(standingVerificationObservation()).not.toBe(beforeSecond);
        expect(standingVerificationObservation()).toMatchObject({
          outcome: 'FRAGMENT_CAPACITY', fragmentCapacity: { reservedFragments: 5, keylessFragmentLimit: 2 },
        });
        expect(secondSettled).toBe(false);
      });
      expect((await takeOne(io)).claimed).toBeNull();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await second).toEqual([]);
      expect((await takeOne(io)).claimed?.workItemId).toBe(secondRefill.id);
      expect(await getWorkItem(queued!.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 0 });
      expect(await getReservation(mission.reservationId!)).toEqual(reservation);
      return;
    }
    if (mode === 'recover') {
      const plan = await enqueueWork({
        projectId: ordinaryProject, orchestrationId: refill.orchestrationId, workType: 'RESEARCH_PLAN',
        priority: 10, createdByType: 'SYSTEM',
      });
      expect((await takeOne(io)).claimed?.workItemId).toBe(plan.id);
      expect(await getWorkItem(refill.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0 });
    }
    if (mode === 'stop') vi.stubEnv('BRAIN_GB2_STOP', '1');
    if (mode === 'pool stop') stopAdaptivePool();
    if (mode === 'pass expired') passActive = false;
    let expectedHold = reservation;
    if (mode === 'grant revoked') {
      const grant = (await getActiveSystemCommercialDiscoveryGrant(projectId))!;
      expect(await revokeGoal({ goalId: grant.id, actorUserId: grant.createdByUserId, reason: 'Fixture revocation' })).toBe(true);
      expectedHold = await getReservation(mission.reservationId!);
    }
    let sawCancellation = false;
    if (mode === 'pass expires during write') {
      const db = getDb();
      const run = db.run.bind(db);
      vi.spyOn(db, 'run').mockImplementation(async (sql, params) => {
        const result = await run(sql, params);
        if (sql.includes("SET state = 'CANCELLED'") && params?.includes(queued!.id)) {
          sawCancellation = result.changes === 1;
          passActive = false;
        }
        return result;
      });
    }
    if (mode === 'candidate displaced') {
      expect(await claimWork({
        workerId: (await createWorker({ name: 'Fixture new verifier', createdByType: 'SYSTEM', createdById: 'test' })).id, orchestrationId, workTypes: ['RESEARCH_VERIFY'],
        systemCommercialFreeLane: true, scopes: [{ projectId, scopes: [...workType('RESEARCH_VERIFY').requiredScopes] }],
      })).toMatchObject([{ workItemId: queued!.id, leaseGeneration: 1 }]);
    }

    for (let i = 0; i < 4; i += 1) {
      const slot = waiting.shift()!;
      slot.finish();
      await slot.result;
      if (mode === 'recover' && i < 3) {
        expect((await takeOne(io)).claimed).toBeNull();
        expect((await getWorkItem(refill.id))?.attemptCount).toBe(0);
      }
    }
    if (mode !== 'recover') {
      expect(await recovery).toEqual([]);
      expect(await getReservation(mission.reservationId!)).toEqual(expectedHold);
      if (mode === 'pass expires during write') expect(sawCancellation).toBe(true);
      expect(await listFragments(orchestrationId)).toMatchObject([{ id: original!.id, status: 'VALIDATING' }]);
      expect(await getWorkItem(queued!.id)).toMatchObject(mode === 'candidate displaced'
        ? { state: 'LEASED', attemptCount: 1, leaseGeneration: 1 }
        : { state: 'QUEUED', attemptCount: 0, leaseGeneration: 0 });
      expect(await listClaimsForFragment(original!.id)).toEqual(claims);
      return;
    }
    expect(await recovery).toEqual([{ orchestrationId, retired: 1 }]);
    expect(await concludeUnworkablePackets(10)).toEqual([]);
    expect((await takeOne(io)).claimed?.workItemId).toBe(refill.id);
    expect(search).toHaveBeenCalledTimes(1);
  } finally {
    if (mode === 'two exhausted windows') vi.useRealTimers();
    for (const slot of waiting) slot.finish();
    await Promise.all(waiting.map((slot) => slot.result));
  }
  expect(await getWorkItem(queued!.id)).toMatchObject({ state: 'CANCELLED', attemptCount: 0, leaseGeneration: 1 });
  expect(await listLeases(queued!.id)).toEqual([]);
  const [previous, repair] = await listFragments(orchestrationId);
  expect(previous).toMatchObject({ id: original!.id, status: 'BLOCKED' });
  expect(repair).toMatchObject({ attempt: 2, parentFragmentId: original!.id });
  expect(await listClaimsForFragment(repair!.id)).toEqual([]);
  expect(await listClaimsForFragment(original!.id)).toEqual(claims);
  expect(await listLeases(bootstrap.id)).toEqual(oldLeases);
}, 60_000);

it('expires a held room offer even when its single callback has not returned', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
  try {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const first = useStandingFragmentOpportunity(() => true, 100, async (mayBegin) => {
      expect(mayBegin()).toBe(true);
      await gate;
      return mayBegin();
    });
    await vi.advanceTimersByTimeAsync(0);
    const duplicate = vi.fn(async () => true);
    await expect(useStandingFragmentOpportunity(() => true, 100, duplicate)).resolves.toBeNull();
    expect(duplicate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await expect(useStandingFragmentOpportunity(() => true, 100, duplicate)).resolves.toBeNull();
    expect(duplicate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await expect(useStandingFragmentOpportunity(() => true, 100, async (mayBegin) => mayBegin())).resolves.toBe(true);
    finish();
    await expect(first).resolves.toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('does not let a retired native pool claim work when its idle slots wake after a pool restart', async () => {
  const testProject = await freshProject();
  const { project, layerByName } = testProject;
  const layer = await layerByName('Monetization Logic');
  const addOrdinary = await ordinaryResearch(project.id, layer.id);
  const poolConfig = (models: string) => laneConfig({
    BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: models,
  })!;
  const options = {
    completer: async () => '',
    fetchSource: readSource,
    search: async () => [],
    pressure: () => ({ db: false, lagMs: 0, cpu: 0 }),
    poolMax: null,
    grants: async () => [],
    stageReading: async () => null,
  };
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  // A spy on a fake global timer would restore the fake again in afterEach.
  const fakeSetTimeout = globalThis.setTimeout;
  const schedule = vi.fn(fakeSetTimeout);
  globalThis.setTimeout = Object.assign(schedule, { __promisify__: fakeSetTimeout.__promisify__ }) as unknown as typeof fakeSetTimeout;
  const idleWakeups = () => schedule.mock.calls
    .filter(([, delay]) => delay === 20_000)
    .map(([wake]) => wake as () => void);
  try {
    const retired = poolConfig('retired-a,retired-b');
    const retiredWorkers = await ensureFreeWorkers(retired);
    const [retiredWorker] = retiredWorkers;
    startAdaptivePool({ ...options, config: retired }, 60_000);
    await vi.waitFor(async () => {
      expect((await controlStep())?.models).toEqual(retired.models.map((model) => expect.objectContaining({
        model, busy: 0, running: expect.any(Number),
      })));
    });
    await vi.waitFor(() => expect(idleWakeups().length).toBeGreaterThan(0));
    const retiredWakeups = idleWakeups();
    stopAdaptivePool();
    // Keep the previous principals valid for the stale lease test, while
    // allowing the new pool to provision different principals for its slots.
    for (const [index, worker] of retiredWorkers.entries()) {
      await getDb().run('UPDATE workers SET name = ? WHERE id = ?', [`fixture-retired-${index}`, worker.workerId]);
    }
    const current = poolConfig('current-a,current-b');
    const [currentWorker] = await ensureFreeWorkers(current);
    expect(currentWorker!.workerId).not.toBe(retiredWorker!.workerId);
    startAdaptivePool({ ...options, config: current }, 60_000);
    await vi.waitFor(async () => {
      expect((await controlStep())?.models).toEqual(current.models.map((model) => expect.objectContaining({
        model, busy: 0, running: expect.any(Number),
      })));
    });
    await vi.waitFor(() => expect(idleWakeups().length).toBeGreaterThan(retiredWakeups.length));
    const currentWakeups = idleWakeups().slice(retiredWakeups.length);
    const item = await addOrdinary(9, retiredWorker!.workerId);
    resetFreeLaneMemberships();

    // Wake only the retired generation first, as can happen after an
    // in-process stop/start while its old idle deadlines remain outstanding.
    for (const wake of retiredWakeups) wake();
    await waitForAsyncWork(200);
    expect(await listLeases(item.id)).toEqual([]);

    const currentItem = await addOrdinary(9, currentWorker!.workerId);
    for (const wake of currentWakeups) wake();
    await vi.waitFor(async () => {
      expect(await listLeases(currentItem.id)).toMatchObject([{ workerId: currentWorker!.workerId }]);
    });
    expect(await listLeases(item.id)).toEqual([]);
  } finally {
    stopAdaptivePool();
    globalThis.setTimeout = fakeSetTimeout;
    vi.clearAllTimers();
    vi.useRealTimers();
  }
}, 30_000);

it.each(['independent route cooling', 'producer route held'] as const)('gates final standing audit with %s', async (gate) => {
  const { reserved: { projectId, orchestrationId, bootstrap } } = await claimFixture();
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'fixture-a,fixture-b' })!;
  const workers = await ensureFreeWorkers(config);
  const [author, judge] = workers;
  await cancelWork(bootstrap.id, 'Fixture starts after synthesis');
  const orchestration = (await getOrchestration(orchestrationId))!;
  const project = (await getProject(projectId))!;
  const layer = (await getLayer(orchestration.layerId))!;
  const run = (await getRun(orchestration.runId))!;
  const version = await targetVersionForRun(run, layer.id, project.id);
  const filed = await registerRunArtifact({
    project, layer, run, originalFilename: `${layer.name} ${version}.md`,
    contents: Buffer.from('# Standing report\n\nThis fixture has no confirmed payment mechanism.'),
  });
  expect(filed.imported.documentId).toBeTruthy();
  await updateOrchestration(orchestrationId, { status: 'AUDITING', documentId: filed.imported.documentId });
  const synthesis = await enqueueWork({ projectId, orchestrationId, workType: 'RESEARCH_SYNTHESIZE', createdByType: 'SYSTEM' });
  await cancelWork(synthesis.id, 'Fixture records pre-existing synthesis provenance');
  await recordBinEvent({
    eventType: 'FREE_LANE_ITEM', projectId, workItemId: synthesis.id, workloadClass: 'RESEARCH_SYNTHESIZE',
    outcome: 'SUBMITTED', reason: 'model fixture-b: ok', measures: { servedBy: ['fixture-b'] },
  });
  for (const [ordinal, passKey, session, model] of [
    [4, 'SYNTHESIS', 'synthesis', 'fixture-b'],
    [5, 'AUDIT', 'primary', 'fixture-a'],
    [6, 'AUDIT', 'adversarial', 'fixture-b'],
  ] as const) {
    const pass = await startPass({
      orchestrationId, ordinal, passKey, provider: 'WORKER', model,
      prompt: 'Fixture', promptSha256: 'fixture', executorSessionRef: session, executorWorkerId: author!.workerId,
    });
    await finishPass(pass.id, { status: 'COMPLETE', rawResponse: '{}' });
  }
  const item = await enqueueWork({
    projectId, orchestrationId, workType: 'RESEARCH_AUDIT', payload: { role: 'JUDGE' }, createdByType: 'SYSTEM',
  });
  const routes: string[] = [];
  const complete: Completer = async (_config, route) => {
    routes.push(route);
    throw new Error('cheap lane HTTP 429');
  };
  const take = (lane = config) => takeOne({
    worker: judge!, workers, index: 1, config: lane, completer: complete, fetchSource: readSource, search: async () => [],
  });
  expect((await take({ ...config, models: ['fixture-b'], alternateModel: null })).claimed).toBeNull();
  expect(routes).toEqual([]);
  if (gate === 'producer route held') {
    for (let failure = 0; failure < ROUTE_FAILURE_LIMIT; failure += 1) {
      recordRouteOutcome('fixture-b', { ok: false, why: 'model call failed [provider availability]: fixture hold' });
    }
    expect(routeHold('fixture-b')).not.toBeNull();
  }
  expect(await take()).toMatchObject({ ok: false, claimed: { workItemId: item.id, leaseGeneration: 1 } });
  expect(routes).toEqual(['fixture-a', 'fixture-a']);
  expect(await getWorkItem(item.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 1 });
  expect(routeHold('fixture-a')).toBeNull();
  expect((await take()).claimed).toBeNull();
  expect(routes).toEqual(['fixture-a', 'fixture-a']);
});

it('records the standing SCAN extraction phase without repeating an HTTP 413', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  await freshProject();
  const { closeIndustryRound, createNode } = await import('../server/repos/industry.ts');
  const { projectId } = (await provisionSystemCommercialDiscoveryAuthority())!;
  const [initial] = (await runIndustryKernel(projectId)).opened;
  await closeIndustryRound({ id: initial!.roundId, to: 'HARVESTED', found: 1 });
  await createNode({ projectId, parentId: null, kind: 'SECTOR', name: 'Manufacturing', origin: 'SEED' });
  const [scan] = (await runIndustryKernel(projectId)).opened;
  expect(scan).toMatchObject({ purpose: 'SCAN' });
  await judgeCandidate(scan!.candidateId);
  const candidate = (await getCandidate(scan!.candidateId))!;
  const launched = await launch({ ...(candidate.judgment['missionSpec'] as Omit<LaunchInput, 'candidateId'>), candidateId: candidate.id });
  const orchestrationId = launched.mission!.orchestrationId!;
  const [producerItem] = await listWorkItemsForOrchestration(orchestrationId);
  const reserved = { orchestrationId, bootstrap: producerItem! };
  const config = { ...laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'figure-a,figure-b' })!, timeoutMs: 30_000 };
  const workers = await ensureFreeWorkers(config);
  const urls = Array.from({ length: 6 }, (_, index) => url.replace('.html', `-${index}.html`));
  const longPage = page + '\n' + scan!.question + '\n' + Array.from({ length: 70 }, (_, index) =>
    `Published industry classification reference ${index}: ${'sectors and classifications with dated published definitions '.repeat(4)}.`).join('\n');
  const prompts: string[] = [];
  const deadlines: number[] = [];
  const complete: Completer = async (transport, _route, system, prompt) => {
    deadlines.push(transport.timeoutMs);
    expect(transport.runpod).toBeNull();
    expect(transport.fallbackModel).toBeNull();
    if (!prompt.includes('Extract the material claims')) return JSON.stringify({ urls });
    prompts.push(prompt);
    const estimated = Math.ceil((system.length + prompt.length) / 3) + 64;
    if (estimated + 1500 > 8000) throw new Error('cheap lane HTTP 413');
    return JSON.stringify({ claims: [
      evidence(structure, prompt, 'sub_structure', 'SUB_INDUSTRY', 'manufacturing'),
      evidence(payment, prompt, 'money_path', 'TRANSACTION_TYPE', 'purchase orders for fabricated components'),
    ] });
  };
  const fetchSource = async (asked: string): Promise<SourceFetch> => {
    const source = await readSource(asked);
    return source.readable ? { ...source, text: longPage, totalChars: longPage.length } : source;
  };
  const search = async () => urls;
  const result = await takeOne({
    worker: workers[0]!, workers, index: 0, config, completer: complete, fetchSource, search,
    systemCommercialIo: { fetchSource, search },
  });
  expect(result).toMatchObject({ ok: false, claimed: { workItemId: reserved.bootstrap.id, leaseGeneration: 1 } });
  expect(prompts).toHaveLength(1);
  expect(deadlines.length).toBeGreaterThanOrEqual(2);
  expect(deadlines.every((ms) => ms === 180_000)).toBe(true);
  for (const source of urls) expect(prompts[0]).toContain(source);
  const outcome = await getDb().get<{ reason: string }>(
    "SELECT reason FROM bin_events WHERE work_item_id = ? AND event_type = 'FREE_LANE_ITEM'",
    [reserved.bootstrap.id],
  );
  expect(outcome?.reason).toMatch(/HTTP 413.*standing claims extraction.*[0-9]+ input characters/);
});

it.each(['same-fragment replacement', 'direct repair', 'expired direct repair'] as const)('admits a ready standing SCAN %s after its mission hold lapses', async (continuation) => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  // Earlier cases advance the shared lookup cooldown with a mocked clock.
  const realTime = Date.now.bind(Date);
  const directRepair = continuation !== 'same-fragment replacement';
  const expiredRepair = continuation === 'expired direct repair';
  let offset = (expiredRepair ? 3 : directRepair ? 2 : 1) * 3_600_000;
  vi.spyOn(Date, 'now').mockImplementation(() => realTime() + offset);
  const ordinary = await freshProject();
  const { closeIndustryRound, createNode } = await import('../server/repos/industry.ts');
  const { projectId } = (await provisionSystemCommercialDiscoveryAuthority())!;
  const [bootstrap] = (await runIndustryKernel(projectId)).opened;
  await closeIndustryRound({ id: bootstrap!.roundId, to: 'HARVESTED', found: 1 });
  await createNode({ projectId, parentId: null, kind: 'SECTOR', name: 'Manufacturing', origin: 'SEED' });
  const [scan] = (await runIndustryKernel(projectId)).opened;
  expect(scan).toMatchObject({ purpose: 'SCAN' });
  await judgeCandidate(scan!.candidateId);
  const candidate = (await getCandidate(scan!.candidateId))!;
  const { mission } = await launch({ ...(candidate.judgment['missionSpec'] as Omit<LaunchInput, 'candidateId'>), candidateId: candidate.id });
  const orchestrationId = mission!.orchestrationId!;
  const reservationId = mission!.reservationId!;
  const [initial] = await listWorkItemsForOrchestration(orchestrationId);
  await getDb().run(
    "UPDATE work_items SET state = 'FAILED', failure_category = 'ATTEMPTS_EXHAUSTED', attempt_count = max_attempts WHERE id = ?",
    [initial!.id],
  );
  await advancePacket(orchestrationId);
  const sameFragment = (await listWorkItemsForOrchestration(orchestrationId)).find(
    (item) => item.workType === 'RESEARCH_FRAGMENT' && item.fragmentId === initial!.fragmentId && item.state === 'QUEUED',
  );
  expect(sameFragment).toBeDefined();
  let replacement = sameFragment!;
  let priorClaims: Awaited<ReturnType<typeof listClaimsForFragment>> = [];
  if (directRepair) {
    // Both spent producers belonged to the earlier attempt; the stored but
    // unaccepted evidence blocks another same-fragment research item. Let
    // advancePacket mint its ordinary bounded repair, not a fixture row.
    await getDb().run(
      "UPDATE work_items SET state = 'FAILED', failure_category = 'ATTEMPTS_EXHAUSTED', attempt_count = max_attempts WHERE id = ?",
      [sameFragment!.id],
    );
    await insertClaims([{
      orchestrationId, fragmentId: initial!.fragmentId!, passId: null, passKey: 'TARGETED',
      claim: structure, sourceUrl: url, sourceTitle: 'Fixture text', sourcePublisher: 'Fixture',
      evidenceExcerpt: page, evidenceLocator: 'section 1', evidenceLane: 'demand_signal',
      sourceDate: '2026-12-01', retrievedAt: '2026-12-01', confidence: 0.8, validationState: 'SOURCED',
      validationDetail: null, sourced: true, accepted: false, contentHash: 'fixture',
    }]);
    await advancePacket(orchestrationId);
    // Blocking an earlier attempt can explain its unjudged evidence. Preserve
    // that settled evidence snapshot across preference and the resumed lease.
    priorClaims = await listClaimsForFragment(initial!.fragmentId!);
    expect(priorClaims).toHaveLength(1);
    expect(priorClaims[0]).toMatchObject({ accepted: false });
    const [previous, repair] = await listFragments(orchestrationId);
    expect(previous).toMatchObject({ id: initial!.fragmentId, status: 'BLOCKED' });
    expect(repair).toMatchObject({ attempt: 2, parentFragmentId: previous!.id, fragmentKey: previous!.fragmentKey });
    const queued = (await listWorkItemsForOrchestration(orchestrationId)).filter(
      (item) => item.workType === 'RESEARCH_FRAGMENT' && item.state === 'QUEUED',
    );
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ fragmentId: repair!.id, attemptCount: 0, leaseGeneration: 0 });
    replacement = queued[0]!;

    // The exact previous predicate cannot see this ready repair, and unrelated
    // same-key history is not sufficient: the direct parent must bind it.
    const matches = async (predicate: string) => Boolean(await getDb().get(
      `SELECT replacement.id FROM work_items replacement WHERE replacement.id = ? AND ${predicate}`, [replacement.id],
    ));
    expect(await matches(STANDING_REPLACEMENT_EXHAUSTION_SQL)).toBe(false);
    expect(await matches(STANDING_PRODUCER_CONTINUATION_SQL)).toBe(true);
    await getDb().run('UPDATE research_fragments SET parent_fragment_id = NULL WHERE id = ?', [repair!.id]);
    expect(await matches(STANDING_PRODUCER_CONTINUATION_SQL)).toBe(false);
    await getDb().run('UPDATE research_fragments SET parent_fragment_id = ?, fragment_key = ? WHERE id = ?',
      [previous!.id, 'unrelated-sibling', repair!.id]);
    expect(await matches(STANDING_PRODUCER_CONTINUATION_SQL)).toBe(false);
    await getDb().run('UPDATE research_fragments SET fragment_key = ? WHERE id = ?', [previous!.fragmentKey, repair!.id]);
    expect(await matches(STANDING_PRODUCER_CONTINUATION_SQL)).toBe(true);
  }

  // The exact production predicate runs against the existing native SCAN
  // replacement/repair fixture, including the real db adapter in Postgres.
  const emptyA = chargedFailureDetail('figure-a', 'RESEARCH_FRAGMENT', 'no JSON in a 0-character reply: empty');
  const emptyB = chargedFailureDetail('figure-b', 'RESEARCH_FRAGMENT', 'no JSON in a 0-character reply: empty');
  const originalInitial = (await getWorkItem(initial!.id))!;
  const originalSame = directRepair ? (await getWorkItem(sameFragment!.id))! : null;
  const routeHistory = () => getDb().get<{ preferred_empty: number; alternate_empty: number }>(
    `SELECT CASE WHEN ${STANDING_PRODUCER_EXACT_FAILURE_SQL} THEN 1 ELSE 0 END AS preferred_empty,
            CASE WHEN ${STANDING_PRODUCER_EXACT_FAILURE_SQL} THEN 1 ELSE 0 END AS alternate_empty
       FROM work_items replacement
      WHERE replacement.id = ? AND replacement.project_id = ? AND replacement.orchestration_id = ?
        AND replacement.fragment_id = ? AND replacement.work_type = 'RESEARCH_FRAGMENT'`,
    [emptyA, emptyB, replacement.id, projectId, orchestrationId, replacement.fragmentId],
  );
  try {
    expect(await routeHistory()).toEqual({ preferred_empty: 0, alternate_empty: 0 });
    await getDb().run('UPDATE work_items SET result_summary = ? WHERE id = ?', [emptyA, initial!.id]);
    expect(await routeHistory()).toEqual({ preferred_empty: 1, alternate_empty: 0 });
    await getDb().run('UPDATE work_items SET result_summary = ? WHERE id = ?', [emptyB, initial!.id]);
    expect(await routeHistory()).toEqual({ preferred_empty: 0, alternate_empty: 1 });
    await getDb().run('UPDATE work_items SET result_summary = ? WHERE id = ?', [emptyA, initial!.id]);
    if (directRepair) {
      await getDb().run('UPDATE work_items SET result_summary = ? WHERE id = ?', [emptyB, sameFragment!.id]);
      expect(await routeHistory()).toEqual({ preferred_empty: 1, alternate_empty: 1 });
      await getDb().run('UPDATE research_fragments SET parent_fragment_id = NULL WHERE id = ?', [replacement.fragmentId]);
      try {
        expect(await routeHistory()).toEqual({ preferred_empty: 0, alternate_empty: 0 });
      } finally {
        await getDb().run('UPDATE research_fragments SET parent_fragment_id = ? WHERE id = ?', [initial!.fragmentId, replacement.fragmentId]);
      }
      await getDb().run('UPDATE work_items SET result_summary = ? WHERE id = ?', [originalSame!.resultSummary, sameFragment!.id]);
    }
    await getDb().run('UPDATE work_items SET result_summary = ? WHERE id = ?', [
      chargedFailureDetail('figure-a', 'RESEARCH_FRAGMENT', 'no JSON in a 900-character reply: prose'), initial!.id,
    ]);
    expect(await routeHistory()).toEqual({ preferred_empty: 0, alternate_empty: 0 });
  } finally {
    await getDb().run('UPDATE work_items SET result_summary = ? WHERE id = ?', [originalInitial.resultSummary, initial!.id]);
    if (originalSame) await getDb().run('UPDATE work_items SET result_summary = ? WHERE id = ?', [originalSame.resultSummary, sameFragment!.id]);
  }

  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'figure-a,figure-b' })!;
  const workers = await ensureFreeWorkers(config);
  if (directRepair) {
    const [lease] = await claimWork({
      workerId: workers[0]!.workerId, systemCommercialFreeLane: true, orchestrationId,
      workTypes: ['RESEARCH_FRAGMENT'], scopes: [{ projectId, scopes: [...workType('RESEARCH_FRAGMENT').requiredScopes] }],
    });
    expect(lease).toMatchObject({ workItemId: replacement.id, leaseGeneration: 1 });
    if (!expiredRepair) {
      expect(await releaseWork({ ...lease!, workerId: workers[0]!.workerId }, 'Fixture database checkout timeout'))
        .toMatchObject({ ok: true });
      expect(await getWorkItem(replacement.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 1 });
    }
  }
  const previousLeases = await listLeases(replacement.id);
  const aged = new Date(Date.now() - 7 * 3_600_000).toISOString();
  await getDb().run('UPDATE research_orchestrations SET updated_at = ? WHERE id = ?', [aged, orchestrationId]);
  await getDb().run('UPDATE work_items SET created_at = ? WHERE orchestration_id = ?', [aged, orchestrationId]);
  if (continuation === 'same-fragment replacement') {
    await getDb().run(
      'UPDATE work_items SET attempt_count = 1, lease_generation = 11 WHERE id = ?', [replacement.id],
    );
  }
  await getDb().run('UPDATE russell_budget_reservations SET expires_at = ? WHERE id = ?', [aged, reservationId]);

  expect(await renewLiveMissionReservations(10)).not.toContain(reservationId);
  expect(await getReservation(reservationId)).toMatchObject({ state: 'HELD', expiresAt: aged });
  expect(await getActiveSystemCommercialDiscoveryGrant(projectId)).toBeTruthy();

  const meter = () => standingVerifierTurnReadings().find((entry) => entry.workerIndex === 0 && !entry.spillover)?.producerLookup;
  const enqueueOrdinary = await ordinaryResearch(ordinary.project.id, ordinary.layers[0]!.id);
  const first = await enqueueOrdinary(9);
  const next = await enqueueOrdinary(9);
  await getDb().run('UPDATE work_items SET available_at = ? WHERE id = ?', [aged, first.id]);
  const search = async () => [];
  let markEntered!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { markEntered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const completer: Completer = async () => {
    markEntered();
    await gate;
    throw new Error('fixture provider unavailable');
  };
  vi.spyOn(await import('../server/services/sources/discover.ts'), 'fragmentSearchRoom').mockReturnValue(1);
  const take = () => takeOne({
    worker: workers[0]!, workers, index: 0, config,
    completer, fetchSource: readSource, search, systemCommercialIo: { fetchSource: readSource, search },
  });
  await getDb().run('UPDATE work_items SET available_at = ? WHERE id = ?',
    ['9999-01-01T00:00:00.000Z', replacement!.id]);
  const occupied = take();
  try {
    await Promise.race([entered, occupied.then(() => { throw new Error('turn exited without occupying test slot'); })]);
    expect(await getWorkItem(first.id)).toMatchObject({ state: 'LEASED' });
    await getDb().run('UPDATE work_items SET available_at = ? WHERE id = ?', [aged, replacement!.id]);
    const saturated = meter()?.attempts ?? 0;
    expect((await take()).claimed).toBeNull();
    expect(meter()?.attempts ?? 0).toBe(saturated);
  } finally {
    release();
    await occupied;
  }

  if (expiredRepair) {
    const active = (await getWorkItem(replacement.id))!;
    expect(active).toMatchObject({ state: 'LEASED', attemptCount: 1, leaseGeneration: 1 });
    const expiredAt = new Date(realTime() - 1000).toISOString();
    await getDb().run('UPDATE work_items SET lease_expires_at = ? WHERE id = ?', [expiredAt, replacement.id]);
    await getDb().run('UPDATE work_leases SET expires_at = ? WHERE work_item_id = ? AND lease_generation = 1',
      [expiredAt, replacement.id]);
  }
  offset += 61_000;
  const beforeReopen = meter() ?? { attempts: 0, found: 0 };
  const reopened = await take();
  expect(meter()).toMatchObject({ attempts: beforeReopen.attempts + 1, found: beforeReopen.found + 1 });
  expect(reopened.claimed).toMatchObject({ workItemId: replacement.id, leaseGeneration: directRepair ? 2 : 12 });
  expect(await getReservation(reservationId)).toMatchObject({ state: 'HELD', expiresAt: aged });
  if (directRepair) {
    expect(await listClaimsForFragment(initial!.fragmentId!)).toEqual(priorClaims);
    expect(await listClaimsForFragment(replacement.fragmentId!)).toEqual([]);
    const firstLease = (await listLeases(replacement.id)).filter((lease) => lease.leaseGeneration === 1);
    if (expiredRepair) expect(firstLease).toMatchObject([{ outcome: 'EXPIRED' }]);
    else expect(firstLease).toEqual(previousLeases);
    expect((await listWorkItemsForOrchestration(orchestrationId)).filter((item) => item.fragmentId === replacement.fragmentId))
      .toHaveLength(1);
  }
  // The offline failures above must not leave the single fixture route cooling.
  resetRouteHealth();
  expect((await take()).claimed).toMatchObject({ workItemId: next.id });

});

it.each(['The operation was aborted due to timeout', 'cheap lane HTTP 429'])(
  'hands back standing discovery after one provider refusal: %s',
  async (reason) => {
    const { reserved } = await claimFixture();
    const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'outage-fixture-a,outage-fixture-b' })!;
    const workers = await ensureFreeWorkers(config);
    const completer = vi.fn(async () => { throw new Error(reason); });
    const search = vi.fn(async () => []);
    const result = await takeOne({
      config, workers, worker: workers[0]!, index: 0, completer, fetchSource: readSource, search,
      systemCommercialIo: { fetchSource: readSource, search },
    });

    expect(result).toMatchObject({ ok: false, claimed: { workItemId: reserved.bootstrap.id } });
    expect(completer).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalled();
    expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0 });
    const receipt = await getDb().get<{ outcome: string; reason: string }>(
      "SELECT outcome, reason FROM bin_events WHERE work_item_id = ? AND event_type = 'FREE_LANE_ITEM'",
      [reserved.bootstrap.id],
    );
    expect(receipt).toMatchObject({ outcome: 'RELEASED_TRANSIENT' });
    expect(receipt?.reason).toContain('(standing source discovery)');
    expect(receipt?.reason).toContain(reason);
    expect(receipt?.reason).toMatch(/request chars [1-9]\d*; requested output tokens 8000; transport deadline 180000ms; elapsed \d+ms/);
  },
);

it('extracts and files evidence from keyless search after a standing discovery timeout', async () => {
  const { reserved } = await claimFixture();
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'fallback-fixture-a,fallback-fixture-b' })!;
  const workers = await ensureFreeWorkers(config);
  const phases: string[] = [];
  const completer: Completer = async (_config, _route, _system, prompt) => {
    if (!prompt.includes('Extract the material claims')) {
      phases.push('discovery');
      throw new Error('The operation was aborted due to timeout');
    }
    phases.push('extraction');
    return JSON.stringify({ claims: [
      evidence(structure, prompt, 'sub_structure', 'SUB_INDUSTRY', 'manufacturing'),
      evidence(payment, prompt, 'money_path', 'TRANSACTION_TYPE', 'purchase orders for fabricated components'),
    ] });
  };
  const search = vi.fn(async () => [url]);
  const result = await takeOne({
    config, workers, worker: workers[0]!, index: 0, completer, fetchSource: readSource, search,
    systemCommercialIo: { fetchSource: readSource, search },
  });

  expect(phases).toEqual(['discovery', 'extraction']);
  expect(result).toMatchObject({ ok: true, claimed: { workItemId: reserved.bootstrap.id } });
  expect((await listClaimsForFragment(reserved.bootstrap.fragmentId!)).length).toBeGreaterThan(0);
});

it.each([
  { both: false, route: 'route-memory-b', checker: 'route-memory-a', reason: 'PREFERRED_PREVIOUS_LINEAGE_EMPTY' },
  { both: true, route: 'route-memory-a', checker: 'route-memory-b', reason: 'ALTERNATE_PREVIOUS_LINEAGE_EMPTY' },
])('uses remembered standing producer history, and preserves bounded fallback ($reason)', async ({ both, route, checker, reason }) => {
  const { reserved } = await claimFixture();
  resetRouteHealth();
  resetSearchState();
  const config = laneConfig({
    BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1',
    BRAIN_CHEAP_LLM_MODELS: 'route-memory-a,route-memory-b',
  })!;
  const workers = await ensureFreeWorkers(config);
  // Seed the exact persisted charged outcome, then let the existing packet
  // runner create each bounded replacement. No alternate grant or work mint.
  const exhaust = async (id: string, model: string) => {
    await getDb().run(
      "UPDATE work_items SET state = 'FAILED', failure_category = 'ATTEMPTS_EXHAUSTED', attempt_count = max_attempts, result_summary = ? WHERE id = ?",
      [chargedFailureDetail(model, 'RESEARCH_FRAGMENT', 'no JSON in a 0-character reply: empty'), id],
    );
    await advancePacket(reserved.orchestrationId);
    const items = (await listWorkItemsForOrchestration(reserved.orchestrationId)).filter(
      (item) => item.workType === 'RESEARCH_FRAGMENT' && item.fragmentId === reserved.bootstrap.fragmentId,
    );
    const queued = items.filter((item) => item.state === 'QUEUED');
    expect(queued).toHaveLength(1);
    expect(items).toHaveLength(model === 'route-memory-a' ? 2 : 3);
    return queued[0]!;
  };
  let replacement = await exhaust(reserved.bootstrap.id, 'route-memory-a');
  if (both) replacement = await exhaust(replacement.id, 'route-memory-b');
  expect(replacement).toMatchObject({ attemptCount: 0, leaseGeneration: 0 });

  const extractionRoutes: string[] = [];
  const verificationRoutes: string[] = [];
  const completer: Completer = async (_lane, model, _system, prompt) => {
    if (prompt.includes('Extract the material claims')) {
      extractionRoutes.push(model);
      return JSON.stringify({ claims: [
        evidence(structure, prompt, 'sub_structure', 'SUB_INDUSTRY', 'manufacturing'),
        evidence(payment, prompt, 'money_path', 'TRANSACTION_TYPE', 'purchase orders for fabricated components'),
      ] });
    }
    if (prompt.includes('For each claim decide')) {
      verificationRoutes.push(model);
      const ids = [...new Set([...prompt.matchAll(/"claimId":\s*"([^"]+)"/g)].map((m) => m[1]!))];
      return JSON.stringify({ verdicts: ids.map((id) => ({
        claim_id: id, supports_claim: true, geography: 'MATCH', timeframe: 'MATCH', population: 'MATCH', definitions: 'MATCH',
        geography_basis: 'The source states the economy and market in scope.',
        timeframe_basis: 'The current period is covered.',
        population_basis: 'The actual industry is in scope.',
        definitions_basis: 'The classification defines the terms explicitly.',
      })), sufficiency: 'SUFFICIENT', missing_lanes: [] });
    }
    return JSON.stringify({ urls: [url] });
  };
  const search = async () => [url];
  const take = (index: number) => takeOne({
    config, workers, worker: workers[index]!, index, completer, fetchSource: readSource, search,
    systemCommercialIo: { fetchSource: readSource, search },
  });
  expect(await take(0)).toMatchObject({ ok: true, claimed: { workItemId: replacement.id, leaseGeneration: 1 } });
  expect(new Set(extractionRoutes)).toEqual(new Set([route]));
  const report = await getDb().get<{ measures: string }>(
    "SELECT measures FROM bin_events WHERE work_item_id = ? AND event_type = 'FREE_LANE_ITEM' AND outcome = 'SUBMITTED'",
    [replacement.id],
  );
  expect(JSON.parse(report!.measures).standingProducerRoute).toEqual({
    leaseGeneration: 1, preferred: 'route-memory-a', alternate: 'route-memory-b', selected: route, reason,
  });
  const claims = await listClaimsForFragment(replacement.fragmentId!);
  expect(claims.length).toBeGreaterThan(0);
  expect(claims.every((claim) => !claim.accepted)).toBe(true);
  const verification = (await listWorkItemsForOrchestration(reserved.orchestrationId)).find(
    (item) => item.workType === 'RESEARCH_VERIFY' && item.fragmentId === replacement.fragmentId,
  );
  expect(verification).toMatchObject({ state: 'QUEUED', attemptCount: 0 });
  expect(await take(1)).toMatchObject({ ok: true, claimed: { workItemId: verification!.id } });
  expect(new Set(verificationRoutes)).toEqual(new Set([checker]));
  expect(await listLeases(verification!.id)).toEqual([
    expect.objectContaining({ workerId: workers[1]!.workerId, outcome: 'SUCCEEDED' }),
  ]);
  expect(await listLeases(replacement.id)).toEqual([
    expect.objectContaining({ workerId: workers[0]!.workerId, outcome: 'SUCCEEDED' }),
  ]);
  const independentlyAccepted = await listClaimsForFragment(replacement.fragmentId!);
  expect(independentlyAccepted).toHaveLength(2);
  expect(independentlyAccepted.every((claim) => claim.accepted)).toBe(true);
});

it('submits cited evidence for independent verification after an empty length-limited extraction', async () => {
  const { reserved } = await claimFixture();
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'length-fixture-a,length-fixture-b' })!;
  const workers = await ensureFreeWorkers(config);
  const extractionPrompts: string[] = [];
  const completer: Completer = async (_config, _route, _system, prompt, options) => {
    if (!prompt.includes('Extract the material claims')) return JSON.stringify({ urls: [url] });
    extractionPrompts.push(prompt);
    if (extractionPrompts.length === 1) {
      options?.onCompletionMetadata?.({ maxTokens: 8000, finishReason: 'length', completionTokens: 4096 });
      return '';
    }
    return JSON.stringify({ claims: [
      evidence(structure, prompt, 'sub_structure', 'SUB_INDUSTRY', 'manufacturing'),
      evidence(payment, prompt, 'money_path', 'TRANSACTION_TYPE', 'purchase orders for fabricated components'),
    ] });
  };
  const search = async () => [url];
  const result = await takeOne({
    config, workers, worker: workers[0]!, index: 0, completer, fetchSource: readSource, search,
    systemCommercialIo: { fetchSource: readSource, search },
  });

  expect(extractionPrompts).toHaveLength(2);
  expect(extractionPrompts[1]).toContain(extractionPrompts[0]!);
  expect(extractionPrompts[1]).toContain('Return the JSON object directly');
  expect(result).toMatchObject({ ok: true, claimed: { workItemId: reserved.bootstrap.id } });
  const claims = await listClaimsForFragment(reserved.bootstrap.fragmentId!);
  expect(claims.length).toBeGreaterThan(0);
  expect(claims.every((claim) => !claim.accepted)).toBe(true);
  const items = await listWorkItemsForOrchestration(reserved.orchestrationId);
  expect(items.find((item) => item.workType === 'RESEARCH_VERIFY')).toMatchObject({ state: 'QUEUED', attemptCount: 0 });
});

it.each(['The operation was aborted due to timeout', 'cheap lane HTTP 429'])(
  'persists the standing extraction transport footprint after %s',
  async (reason) => {
    const { reserved } = await claimFixture();
    const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'extraction-fixture-a,extraction-fixture-b' })!;
    const workers = await ensureFreeWorkers(config);
    const extraction = vi.fn(async (_config: Parameters<Completer>[0], _model: string, _system: string, _prompt: string) => { throw reason; });
    const completer: Completer = async (lane, model, system, prompt) => prompt.includes('Extract the material claims')
      ? extraction(lane, model, system, prompt)
      : JSON.stringify({ urls: [url] });
    const search = async () => [url];
    const result = await takeOne({
      config, workers, worker: workers[0]!, index: 0, completer, fetchSource: readSource, search,
      systemCommercialIo: { fetchSource: readSource, search },
    });

    expect(result).toMatchObject({ ok: false, claimed: { workItemId: reserved.bootstrap.id } });
    expect(extraction).toHaveBeenCalledTimes(1);
    expect(await getWorkItem(reserved.bootstrap.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0 });
    const [,, system, prompt] = extraction.mock.calls[0]!;
    const receipt = await getDb().get<{ outcome: string; reason: string }>(
      "SELECT outcome, reason FROM bin_events WHERE work_item_id = ? AND event_type = 'FREE_LANE_ITEM'",
      [reserved.bootstrap.id],
    );
    expect(receipt).toMatchObject({ outcome: 'RELEASED_TRANSIENT' });
    expect(receipt?.reason).toContain(reason);
    expect(receipt?.reason).toContain(`request chars ${system.length + prompt.length}; requested output tokens 8000; transport deadline 180000ms`);
    expect(receipt?.reason).toMatch(/elapsed \d+ms\) \(standing claims extraction\)$/);
  },
);

it.each(['stop', 'revoke'] as const)('blocks the next provider operation on an admitted standing lease after %s', async (change) => {
  const { reserved } = await claimFixture();
  const grant = (await getActiveSystemCommercialDiscoveryGrant(reserved.projectId))!;
  const config = laneConfig({
    BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1',
    BRAIN_CHEAP_LLM_MODELS: 'mid-lease-fixture-a,mid-lease-fixture-b',
  })!;
  const workers = await ensureFreeWorkers(config);
  const completer = vi.fn(async () => {
    if (change === 'stop') {
      vi.stubEnv('BRAIN_GB2_STOP', '1');
    } else {
      expect(await revokeGoal({ goalId: grant.id, actorUserId: grant.ownerUserId, reason: 'Fixture revocation' })).toBe(true);
    }
    return JSON.stringify({ urls: [url] });
  });
  const search = vi.fn(async () => [url]);
  const fetchSource = vi.fn(readSource);

  const result = await takeOne({
    config, workers, worker: workers[0]!, index: 0, completer, fetchSource, search,
    systemCommercialIo: { fetchSource, search },
  });

  expect(result).toMatchObject({ ok: false, claimed: { workItemId: reserved.bootstrap.id } });
  expect(completer).toHaveBeenCalledTimes(1);
  expect(search).not.toHaveBeenCalled();
  expect(fetchSource).not.toHaveBeenCalled();
  expect(await getActiveSystemCommercialDiscoveryGrant(reserved.projectId)).toBeNull();
});

it('settles an expired standing scan with a stale released producer without retrying it', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  await freshProject();
  const { closeIndustryRound, createNode, listIndustryRounds } = await import('../server/repos/industry.ts');
  const { outcomeOf, writeBack } = await import('../server/services/russell/writeback.ts');
  const { projectId } = (await provisionSystemCommercialDiscoveryAuthority())!;
  const [initial] = (await runIndustryKernel(projectId)).opened;
  await closeIndustryRound({ id: initial!.roundId, to: 'HARVESTED', found: 1 });
  await createNode({ projectId, parentId: null, kind: 'SECTOR', name: 'Wholesale trade', origin: 'SEED' });
  const [scan] = (await runIndustryKernel(projectId)).opened;
  expect(scan).toMatchObject({ purpose: 'SCAN' });
  await judgeCandidate(scan!.candidateId);
  const candidate = (await getCandidate(scan!.candidateId))!;
  const launched = await launch({ ...(candidate.judgment['missionSpec'] as Omit<LaunchInput, 'candidateId'>), candidateId: candidate.id });
  const mission = launched.mission!;
  const orchestrationId = mission.orchestrationId!;
  const [producer] = await listWorkItemsForOrchestration(orchestrationId);
  const [fragment] = await listFragments(orchestrationId);

  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'fixture-a,fixture-b' })!;
  const [worker] = await ensureFreeWorkers(config);
  const [lease] = await claimWork({
    workerId: worker!.workerId, systemCommercialFreeLane: true, orchestrationId,
    workTypes: ['RESEARCH_FRAGMENT'], scopes: [{ projectId, scopes: [...workType('RESEARCH_FRAGMENT').requiredScopes] }],
  });
  expect(await releaseWork({ ...lease!, workerId: worker!.workerId }, 'Fixture reservation lapsed')).toMatchObject({ ok: true });
  const leases = await listLeases(producer!.id);
  const claims = await insertClaims([{
    orchestrationId, fragmentId: fragment!.id, passId: null, passKey: 'TARGETED',
    claim: structure, sourceUrl: url, sourceTitle: 'Fixture text', sourcePublisher: 'Fixture',
    evidenceExcerpt: page, evidenceLocator: 'section 1', evidenceLane: 'demand_signal',
    sourceDate: '2026-12-01', retrievedAt: '2026-12-01', confidence: 0.8, validationState: 'SOURCED',
    validationDetail: null, sourced: true, accepted: false, contentHash: 'fixture',
  }]);
  const old = new Date(Date.now() - 7 * 3_600_000).toISOString();
  const db = getDb();
  await db.run("UPDATE research_fragments SET status = 'QUEUED', attempt = max_repairs WHERE id = ?", [fragment!.id]);
  await db.run('UPDATE research_orchestrations SET updated_at = ? WHERE id = ?', [old, orchestrationId]);
  await db.run('UPDATE work_items SET created_at = ?, updated_at = ?, available_at = ? WHERE id = ?', [old, old, old, producer!.id]);
  await db.run('UPDATE russell_budget_reservations SET expires_at = ? WHERE id = ?', [old, mission.reservationId]);
  const hold = await getReservation(mission.reservationId!);
  const activeUntil = new Date(Date.now() + 3_600_000).toISOString();
  await db.run('UPDATE russell_budget_reservations SET expires_at = ? WHERE id = ?', [activeUntil, mission.reservationId]);
  expect(await concludeUnworkablePackets(10)).toEqual([]);
  await db.run('UPDATE russell_budget_reservations SET expires_at = ? WHERE id = ?', [old, mission.reservationId]);

  const fresh = new Date().toISOString();
  await db.run('UPDATE work_items SET updated_at = ? WHERE id = ?', [fresh, producer!.id]);
  expect(await concludeUnworkablePackets(10)).toEqual([]);
  await db.run('UPDATE work_items SET updated_at = ? WHERE id = ?', [old, producer!.id]);
  let passActive = true;
  const run = db.run.bind(db);
  const cancelAtDeadline = vi.spyOn(db, 'run').mockImplementation(async (sql, params) => {
    const result = await run(sql, params);
    if (sql.includes("SET state = 'CANCELLED'") && params?.includes(producer!.id) && result.changes === 1) passActive = false;
    return result;
  });
  expect(await concludeUnworkablePackets(10, undefined, () => passActive)).toEqual([]);
  cancelAtDeadline.mockRestore();
  expect(passActive).toBe(false);
  expect(await getOrchestration(orchestrationId)).toMatchObject({ status: 'RESEARCHING' });

  vi.stubEnv('BRAIN_GB2_STOP', '1');
  expect(await concludeUnworkablePackets(10)).toEqual([]);
  expect(await getWorkItem(producer!.id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 1 });
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  expect(await concludeUnworkablePackets(10)).toEqual([{ orchestrationId, retired: 1 }]);
  expect(await getOrchestration(orchestrationId)).toMatchObject({ status: 'FAILED', documentId: null });
  expect(await getWorkItem(producer!.id)).toMatchObject({ state: 'CANCELLED', attemptCount: 0, leaseGeneration: 2 });
  expect(await listLeases(producer!.id)).toEqual(leases);
  expect(await listClaimsForFragment(fragment!.id)).toEqual(claims);
  expect(await getReservation(mission.reservationId!)).toEqual(hold);
  expect(await concludeUnworkablePackets(10)).toEqual([]);

  expect(await outcomeOf(mission)).toBe('FAILED');
  expect(await writeBack({ missionId: mission.id, outcome: 'FAILED', conclusion: '', provenance: { orchestrationId } }))
    .toMatchObject({ ok: true, knowledgeIds: [] });
  const next = await runIndustryKernel(projectId);
  expect((await listIndustryRounds(projectId)).find((round) => round.id === scan!.roundId))
    .toMatchObject({ state: 'ABANDONED', found: 0 });
  expect(next.opened).not.toHaveLength(0);
  expect(next.opened.every((round) => round.roundId !== scan!.roundId)).toBe(true);
}, 30_000);
