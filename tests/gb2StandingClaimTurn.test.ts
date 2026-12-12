import { afterEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { getDb } from '../server/db/database.ts';
import { binForOrchestration, createBin, recordBinEvent } from '../server/repos/bins.ts';
import { getCandidate } from '../server/repos/russellCandidates.ts';
import { createFragments, createOrchestration, insertClaims, listClaimsForFragment, listFragments, listPasses, updateFragment } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import { claimWork, completeWork, enqueueWork, getWorkItem, listLeases, listWorkItemsForOrchestration, releaseWork } from '../server/repos/workQueue.ts';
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
import { getMissionByOrchestration } from '../server/repos/russellMissions.ts';
import { getReservation, revokeGoal } from '../server/repos/russellAuthority.ts';
import { useStandingFragmentOpportunity } from '../server/services/freeLane/worker.ts';
import { getActiveSystemCommercialDiscoveryGrant } from '../server/services/industry/systemCommercialAuthority.ts';
import { readStandingVerificationRecovery } from '../server/services/research/packetRunner.ts';
import { fragmentSearchRoom, webSearchRefusing } from '../server/services/sources/discover.ts';

afterEach(async () => {
  stopAdaptivePool();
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
  return (priority: number) => enqueueWork({
    projectId, orchestrationId: orchestration.id, fragmentId: fragment!.id, workType: 'RESEARCH_FRAGMENT',
    priority, createdByType: 'SYSTEM',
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
])('reserves one GB2 verifier with research on $researchRoute and verification on $verifyRoute', async ({ waitForPreferred, researchRoute, verifyRoute }) => {
  const { projectId, layerId, reserved } = await claimFixture();
  const config = laneConfig({ BRAIN_CHEAP_LLM_URL: 'https://free-fixture.test/v1', BRAIN_CHEAP_LLM_MODELS: 'fixture-a,fixture-b' })!;
  const workers = await ensureFreeWorkers(config);
  let nowOffset = 0;
  const now = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => now() + nowOffset);
  let refund = true;
  const extractionRoutes: string[] = [];
  const verificationRoutes: string[] = [];
  let previousId: string | null = null;
  if (testDatabaseKind === 'sqlite' && waitForPreferred) {
    // Put the untouched older attempt beside the native worker fixture. All
    // new claims and verification on attempt 2 still use the ordinary worker entry.
    const [current] = await listFragments(reserved.orchestrationId);
    await getDb().run('UPDATE research_fragments SET attempt = 2 WHERE id = ?', [current!.id]);
    const [previous] = await createFragments([{ ...current!, attempt: 1, status: 'BLOCKED' }]);
    previousId = previous!.id;
    await getDb().run('UPDATE research_fragments SET parent_fragment_id = ? WHERE id = ?', [previousId, current!.id]);
    await insertClaims([{
      orchestrationId: reserved.orchestrationId, fragmentId: previousId, passId: null, passKey: 'TARGETED',
      claim: structure, sourceUrl: url, sourceTitle: 'Older fixture evidence', sourcePublisher: 'Fixture',
      evidenceExcerpt: page, evidenceLocator: 'section 1', evidenceLane: 'sub_structure',
      sourceDate: '2026-12-01', retrievedAt: '2026-12-01', confidence: 0.8, validationState: 'SOURCED',
      validationDetail: null, sourced: true, accepted: false, contentHash: 'older-fixture',
    }]);
  }
  const complete: Completer = async (_config, route, _system, prompt, options) => {
    if (previousId) {
      options?.onServed?.(route);
      options?.onReportedModels?.([`reported-${route}`]);
    }
    if (prompt.includes('Name up to')) return JSON.stringify({ urls: [url] });
    if (prompt.includes('Extract the material claims')) {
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
  const take = (index: number, spillover = false) => takeOne({
    worker: workers[index]!, workers, index, config, spillover, completer: complete,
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
  if (waitForPreferred) nowOffset = 6 * 60_000;
  expect(await take(0)).toMatchObject({ ok: true, claimed: { workItemId: reserved.bootstrap.id, leaseGeneration: 2 } });
  expect(new Set(extractionRoutes)).toEqual(new Set([researchRoute]));
  const items = await listWorkItemsForOrchestration(reserved.orchestrationId);
  const verification = items.find((item) => item.workType === 'RESEARCH_VERIFY');
  expect(verification).toMatchObject({ state: 'QUEUED', attemptCount: 0 });
  expect((await take(0, true)).claimed?.workItemId).not.toBe(verification!.id);
  expect(await take(1)).toMatchObject({ ok: true, claimed: { workItemId: verification!.id } });
  expect(new Set(verificationRoutes)).toEqual(new Set([verifyRoute]));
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
  if (previousId) {
    const bin = await binForOrchestration(reserved.orchestrationId);
    // A stored receipt with the right work id but another identity is not evidence for this pass.
    await recordBinEvent({
      eventType: 'FREE_LANE_ITEM', binId: bin!.id, projectId: reserved.projectId, workItemId: verification!.id,
      workerId: workers[0]!.workerId, sessionRef: 'fixture-other-session', outcome: 'SUBMITTED',
      reason: 'model unrelated-receipt', measures: { servedBy: ['unrelated-receipt'] },
    });
    expect(await getDb().get(
      'SELECT id FROM bin_events WHERE bin_id = ? AND work_item_id = ? AND session_ref = ?',
      [bin!.id, verification!.id, 'fixture-other-session'],
    )).toMatchObject({ id: expect.any(String) });
    const passes = await listPasses(reserved.orchestrationId);
    const researchPass = passes.find((pass) => pass.fragmentId === reserved.bootstrap.fragmentId &&
      pass.passKey === 'TARGETED' && pass.status === 'COMPLETE')!;
    const verifierPass = passes.find((pass) => pass.fragmentId === reserved.bootstrap.fragmentId &&
      pass.passKey === 'VERIFICATION' && pass.status === 'COMPLETE')!;
    expect(researchPass.executorWorkerId).toBe(workers[0]!.workerId);
    expect(verifierPass.executorWorkerId).toBe(workers[1]!.workerId);
    expect(verifierPass.executorWorkerId).not.toBe(researchPass.executorWorkerId);
    const nativeReceipts = await getDb().all<{ id: string; work_item_id: string }>(
      "SELECT id, work_item_id FROM bin_events WHERE bin_id = ? AND event_type = 'FREE_LANE_ITEM' AND outcome = 'SUBMITTED' AND session_ref <> ?",
      [bin!.id, 'fixture-other-session'],
    );
    const researchReceipt = nativeReceipts.find((receipt) => receipt.work_item_id === reserved.bootstrap.id)!;
    const verifierReceipt = nativeReceipts.find((receipt) => receipt.work_item_id === verification!.id)!;
    // Correct worker and item still cannot bind another session to this pass.
    await recordBinEvent({
      eventType: 'FREE_LANE_ITEM', binId: bin!.id, projectId: reserved.projectId, workItemId: verification!.id,
      workerId: verifierPass.executorWorkerId, sessionRef: 'fixture-wrong-session', outcome: 'SUBMITTED',
      reason: 'model wrong-session-receipt', measures: { servedBy: ['wrong-session-receipt'] },
    });
    expect(await getDb().get(
      'SELECT id FROM bin_events WHERE bin_id = ? AND work_item_id = ? AND session_ref = ?',
      [bin!.id, verification!.id, 'fixture-wrong-session'],
    )).toMatchObject({ id: expect.any(String) });
    const file = (await getDb().all<{ file: string }>('PRAGMA database_list')).find((row) => row.file)!.file;
    const report = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/packet-report.ts', '--orchestration', reserved.orchestrationId], {
      env: { ...process.env, BRAIN_DATABASE_PROVIDER: 'sqlite', BRAIN_DB_PATH: file, BRAIN_STORAGE_PROVIDER: 'local' },
      encoding: 'utf8', timeout: 15_000,
    });
    expect(report).toContain(`attempt 1 ${previousId} BLOCKED parent — · claims 1 stored, 0 accepted`);
    expect(report).toContain(`attempt 2 ${reserved.bootstrap.fragmentId} ACCEPTED parent ${previousId} · claims 2 stored, 2 accepted`);
    expect(report.split('\n')).toContainEqual(expect.stringMatching(
      new RegExp(`RESEARCH_FRAGMENT .*worker=${workers[0]!.workerId} .*asked=fixture-a served=\\[fixture-a\\] reported=\\[reported-fixture-a\\]`),
    ));
    expect(report.split('\n')).toContainEqual(expect.stringMatching(
      new RegExp(`RESEARCH_VERIFY .*worker=${workers[1]!.workerId} .*asked=fixture-b served=\\[fixture-b\\] reported=\\[reported-fixture-b\\]`),
    ));
    expect(report).toContain('STANDING EVIDENCE ATTEMPTS (2)');
    expect(report.split('\n')).toContain(
      `    RESEARCH_FRAGMENT pass=${researchPass.id} item=${reserved.bootstrap.id} worker=${workers[0]!.workerId}` +
      ` completed=${researchPass.completedAt} receipt=${researchReceipt.id} asked=fixture-a served=[fixture-a] reported=[reported-fixture-a]`,
    );
    expect(report.split('\n')).toContain(
      `    RESEARCH_VERIFY pass=${verifierPass.id} item=${verification!.id} worker=${workers[1]!.workerId}` +
      ` completed=${verifierPass.completedAt} receipt=${verifierReceipt.id} asked=fixture-b served=[fixture-b] reported=[reported-fixture-b]`,
    );
    expect(report).not.toContain('wrong-session-receipt');
    expect(report).not.toContain('unrelated-receipt');
    expect((await listClaimsForFragment(previousId)).map((claim) => claim.accepted)).toEqual([false]);
  }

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
});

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
