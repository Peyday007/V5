import { execFileSync } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { binForOrchestration, createBin, recordBinEvent } from '../server/repos/bins.ts';
import { createWorker } from '../server/repos/identity.ts';
import { reserveOperation } from '../server/repos/idempotency.ts';
import { createFragments, createOrchestration } from '../server/repos/research.ts';
import { createProject } from '../server/repos/projects.ts';
import { createRun } from '../server/repos/runs.ts';
import { getCandidate } from '../server/repos/russellCandidates.ts';
import { cancelWork, claimWork, enqueueWork, getWorkItem, heartbeatWork, listLeases, listWorkItemsForOrchestration, releaseWork } from '../server/repos/workQueue.ts';
import { laneConfig } from '../server/services/cheap/lane.ts';
import { ensureFreeWorkers } from '../server/services/freeLane/worker.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { launch, type LaunchInput } from '../server/services/russell/launch.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { STANDING_PRODUCER_METADATA_SQL, STANDING_PRODUCER_LEASES_SQL, standingProducerMetadata, standingProducerLeaseWitnessQuery, standingProducerLeaseKey } from '../scripts/standing-completion-summary.ts';
import { freshProject, teardown, testDatabaseKind } from './helpers.ts';

afterEach(async () => {
  vi.unstubAllEnvs();
  await teardown();
});

it.skipIf(testDatabaseKind !== 'sqlite')('reports exact standing verifier lease evidence across first claim, heartbeat and refunded release', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  const fixture = await freshProject();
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
  const [verifier, replacementProducer] = await ensureFreeWorkers(config);
  const workerId = verifier!.workerId;
  // Exercise the queue ledger without starting an adaptive pool that can claim the fixture concurrently.
  const queued = await enqueueWork({
    projectId, orchestrationId, fragmentId: bootstrap!.fragmentId, workType: 'RESEARCH_VERIFY', createdByType: 'SYSTEM',
    priority: 7, availableAt: '2000-01-01T00:00:00.000Z', targetWorkerId: workerId,
    requiredScopes: [...workType('RESEARCH_VERIFY').requiredScopes],
  });
  const file = (await getDb().all<{ file: string }>('PRAGMA database_list')).find((row) => row.file)!.file;
  const read = (packetId = orchestrationId) => execFileSync(process.execPath, ['--import', 'tsx', 'scripts/packet-report.ts', '--orchestration', packetId], {
    env: { ...process.env, BRAIN_DATABASE_PROVIDER: 'sqlite', BRAIN_DB_PATH: file, BRAIN_STORAGE_PROVIDER: 'local' },
    encoding: 'utf8', timeout: 15_000,
  });

  const neverLeased = read();
  expect(neverLeased).toContain(`producer queue ${bootstrap!.id} QUEUED · queue ready yes`);
  expect(neverLeased).toContain("producer continuation lineage does not match · recorded parent fragment —");
  expect(neverLeased).toContain(`producer lease ${bootstrap!.id} item generation 0 · item heartbeat — expires —`);
  await getDb().run('UPDATE work_items SET available_at = ? WHERE id = ?', ['2999-01-01T00:00:00.000Z', bootstrap!.id]);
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
  expect(active).toContain(`producer queue ${bootstrap!.id} QUEUED_DELAYED · queue ready no`);
  expect(active).toContain('available 2999-01-01T00:00:00.000Z');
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
  await getDb().run('UPDATE work_items SET available_at = ?, attempt_count = max_attempts WHERE id = ?', ['2000-01-01T00:00:00.000Z', bootstrap!.id]);
  const refunded = read();
  expect(refunded).toContain(`producer queue ${bootstrap!.id} QUEUED · queue ready no`);
  expect(refunded).toContain(`RESEARCH_VERIFY ${item.id} QUEUED attempt 0/`);
  expect(refunded).toContain(`verifier lease ${item.id} item generation 1 · item heartbeat — expires —`);
  expect(refunded).toContain('outcome RELEASED');
  expect(refunded).not.toContain('no recorded lease');
  expect(refunded).not.toContain('PRIVATE_FIXTURE_RELEASE');
  expect(refunded).toContain('verifier lease generation 1 release reason category UNCLASSIFIED_DETAIL');

  const [retryLease] = await claimWork({
    workerId, systemCommercialFreeLane: true, orchestrationId,
    workTypes: ['RESEARCH_VERIFY'], scopes: [{ projectId, scopes: [...workType('RESEARCH_VERIFY').requiredScopes] }],
  });
  expect(retryLease).toMatchObject({ workItemId: item.id, leaseGeneration: 2 });
  expect(await releaseWork({ ...retryLease!, workerId }, 'free lane: model call failed [provider availability]: PRIVATE_PROVIDER_MESSAGE')).toMatchObject({
    ok: true, item: { state: 'QUEUED', attemptCount: 0, leaseGeneration: 2 },
  });
  await getDb().run(
    `INSERT INTO work_leases (id, work_item_id, project_id, attempt_number, lease_generation, worker_id, claimed_at, expires_at, ended_at, outcome, detail)
     VALUES ('wls_verifier_scope_fixture', ?, ?, 1, 100, ?, ?, ?, ?, 'RELEASED', 'free lane: model call failed [credentials]: PRIVATE_WRONG_VERIFIER_PROJECT')`,
    [item.id, fixture.project.id, workerId, '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z', '2026-01-01T00:00:01.000Z'],
  );
  const reasons = read();
  expect(reasons).toContain('verifier lease generation 2 release reason category PROVIDER_AVAILABILITY_TAG');
  expect(reasons).toContain('verifier lease generation 1 release reason category UNCLASSIFIED_DETAIL');
  expect(reasons).not.toContain('PRIVATE_PROVIDER_MESSAGE');
  expect(reasons).not.toContain('PRIVATE_WRONG_VERIFIER_PROJECT');
  expect(reasons).not.toContain('release reason category CREDENTIALS_TAG');
  expect(reasons).not.toContain('latest lease generation 100');
  expect(await cancelWork(item.id, 'Fixture cleanup')).toMatchObject({ ok: true, item: { leaseGeneration: 3 } });
  const fenced = read();
  expect(fenced).toContain(`verifier lease ${item.id} item generation 3 · item heartbeat — expires —`);
  expect(fenced).toContain(`latest lease generation 2 worker ${workerId}`);
  expect(fenced).toContain('outcome RELEASED');
  expect(fenced).toContain(
    `verifier producer lineage ${queued.id} fragment ${queued.fragmentId} · prior research lease workers none recorded for this packet fragment`,
  );

  const layerId = launched.mission!.layerId;
  if (!layerId) throw new Error('Standing fixture mission is missing its layer');
  const [replacement, unrelated] = await createFragments(['replacement', 'unrelated'].map((fragmentKey, index) => ({
    orchestrationId, projectId, layerId, fragmentIndex: index + 2, fragmentKey,
    question: 'Fixture only', requiredEvidence: [], acceptableSourceTypes: [], excludedSourceTypes: [],
    completionCriteria: [], dependsOn: [], minIndependentSources: 1,
  })));
  const replacementVerifier = await enqueueWork({
    projectId, orchestrationId, fragmentId: replacement!.id, workType: 'RESEARCH_VERIFY', createdByType: 'SYSTEM',
  });
  const researchScopes = [{ projectId, scopes: [...workType('RESEARCH_FRAGMENT').requiredScopes] }];
  // The older fragment's verifier lease above must not be mistaken for a producer lease.
  const claimResearch = async (fragmentId: string, producer: string) => {
    const work = await enqueueWork({
      projectId, orchestrationId, fragmentId, workType: 'RESEARCH_FRAGMENT', createdByType: 'SYSTEM',
      targetWorkerId: producer, priority: 9,
    });
    const [claimed] = await claimWork({
      workerId: producer, systemCommercialFreeLane: true, orchestrationId, workTypes: ['RESEARCH_FRAGMENT'],
      scopes: researchScopes,
    });
    expect(claimed?.workItemId).toBe(work.id);
    return { ...claimed!, workerId: producer };
  };
  const oldProducer = await createWorker({
    name: 'private-fixture-handle', displayName: 'Private Fixture Name',
    createdByType: 'SYSTEM', createdById: 'fixture',
  });
  const oldResearch = await claimResearch(queued.fragmentId!, oldProducer.id);
  expect(await releaseWork(oldResearch, 'PRIVATE_OLD_RESEARCH')).toMatchObject({ ok: true });
  const unrelatedResearch = await claimResearch(unrelated!.id, replacementProducer!.workerId);
  // Simulate interruption after the queue.release reservation but before an attempt row.
  const reservedRelease = await reserveOperation({
    scopeHash: 'fixture-release-scope', keyFingerprint: 'fixture-release-key', namespace: 'queue.release',
    namespaceVersion: 1, projectId, requestFingerprint: 'fixture-release-request', fingerprintVersion: 1,
    createdByType: 'WORKER', createdById: unrelatedResearch.workerId, workItemId: unrelatedResearch.workItemId,
    leaseGeneration: unrelatedResearch.leaseGeneration,
  });
  expect(reservedRelease.outcome).toBe('RESERVED');
  const reportBeforeReplacement = read();
  expect(reportBeforeReplacement).toContain(`release reservation generation 1 · attempts started 0 · attempt rows 0 · reserved ${reservedRelease.operation.reservedAt} · started — · recover after — · completed —`);
  expect(reportBeforeReplacement).not.toContain('fixture-release-key');
  expect(reportBeforeReplacement).not.toContain('fixture-release-request');
  expect(reportBeforeReplacement).toContain(`producer queue ${unrelatedResearch.workItemId} LEASED · queue ready no`);
  expect(reportBeforeReplacement).toContain(`producer lease ${unrelatedResearch.workItemId} item generation 1`);
  expect(reportBeforeReplacement).toContain(
    `verifier producer lineage ${replacementVerifier.id} fragment ${replacement!.id} · prior research lease workers none recorded for this packet fragment`,
  );

  // A distinct worker's refunded research lease is enough to exclude that worker.
  const replacementResearch = await claimResearch(replacement!.id, replacementProducer!.workerId);
  expect(await releaseWork(replacementResearch, 'PRIVATE_REPLACEMENT_RESEARCH')).toMatchObject({ ok: true });
  await getDb().run('UPDATE work_items SET lease_expires_at = ? WHERE id = ?', ['2000-01-01T00:00:00.000Z', unrelatedResearch.workItemId]);
  // Many newer terminal rows must neither displace the live producer nor grow the report.
  for (let index = 0; index < 12; index += 1) {
    const history = await enqueueWork({
      projectId, orchestrationId, fragmentId: replacement!.id, workType: 'RESEARCH_FRAGMENT', createdByType: 'SYSTEM',
    });
    await cancelWork(history.id, 'Fixture bounds producer history');
  }
  // A malformed ledger row from another project may never supply the latest receipt.
  await getDb().run(
    `INSERT INTO work_leases (id, work_item_id, project_id, attempt_number, lease_generation, worker_id, claimed_at, expires_at)
     VALUES ('wls_scope_fixture', ?, ?, 1, 100, ?, ?, ?)`,
    [unrelatedResearch.workItemId, fixture.project.id, oldProducer.id, '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z'],
  );
  const bin = (await binForOrchestration(orchestrationId))!;
  const standingProducerRoute = {
    preferred: 'fixture-a', alternate: 'fixture-b', selected: 'fixture-a',
    reason: 'PREFERRED_NO_ITEM_FAILURE', leaseGeneration: 1, rawPrompt: 'PRIVATE_ROUTE_PAYLOAD',
  };
  const standingCompletion = {
    total: 1, calls: [{
      phase: 'standing claims extraction', askAttempt: 1, itemCallOrdinal: 1, result: 'empty',
      metadata: { maxTokens: 8000, completionTokens: 4096, finishReason: 'length', wireResponseFormat: 'plain',
        rawReply: 'PRIVATE_COMPLETION_PAYLOAD' },
      rawPrompt: 'PRIVATE_COMPLETION_PROMPT',
    }],
  };
  await recordBinEvent({
    binId: bin.id, projectId, workItemId: replacementResearch.workItemId, eventType: 'FREE_LANE_ITEM',
    outcome: 'FAILED_RETRYABLE', reason: 'PRIVATE_EVENT_REASON', measures: { standingProducerRoute, standingCompletion },
  });
  await recordBinEvent({
    binId: bin.id, projectId: fixture.project.id, workItemId: replacementResearch.workItemId, eventType: 'FREE_LANE_ITEM',
    reason: 'PRIVATE_CROSS_PROJECT_EVENT', measures: {
      standingProducerRoute: { ...standingProducerRoute, selected: 'WRONG_SCOPE_ROUTE' }, standingCompletion,
    },
  });
  await recordBinEvent({
    binId: bin.id, projectId, workItemId: replacementResearch.workItemId, eventType: 'FREE_LANE_ITEM',
    reason: 'PRIVATE_UNMATCHED_LEASE', measures: {
      standingProducerRoute: { ...standingProducerRoute, leaseGeneration: 999, selected: 'UNMATCHED_GENERATION' }, standingCompletion,
    },
  });
  await recordBinEvent({
    binId: bin.id, projectId, workItemId: replacementResearch.workItemId, eventType: 'FREE_LANE_ITEM',
    reason: 'PRIVATE_OUT_OF_RANGE_LEASE', measures: {
      standingProducerRoute: { ...standingProducerRoute, leaseGeneration: 2147483648, selected: 'OUT_OF_RANGE_GENERATION' }, standingCompletion,
    },
  });
  for (const [reason, selected] of [
    ['PREFERRED_PREVIOUS_LINEAGE_EMPTY', 'fixture-b'],
    ['ALTERNATE_PREVIOUS_LINEAGE_EMPTY', 'fixture-a'],
    ['PRIVATE_UNRECOGNIZED_ROUTE_REASON', 'DENIED_ROUTE'],
  ]) {
    await recordBinEvent({
      binId: bin.id, projectId, workItemId: replacementResearch.workItemId, eventType: 'FREE_LANE_ITEM',
      outcome: 'FAILED_RETRYABLE', measures: {
        standingProducerRoute: { ...standingProducerRoute, reason, selected }, standingCompletion,
      },
    });
  }
  const final = read();
  expect(final).toContain('"reason":"PREFERRED_PREVIOUS_LINEAGE_EMPTY"');
  expect(final).toContain('"reason":"ALTERNATE_PREVIOUS_LINEAGE_EMPTY"');
  expect(final).not.toContain('PRIVATE_UNRECOGNIZED_ROUTE_REASON');
  expect(final).not.toContain('DENIED_ROUTE');
  expect(final).toContain(`producer metadata ${replacementResearch.workItemId} event=`);
  expect(final).toContain('"leaseGeneration":1');
  expect(final).toContain('"wireResponseFormat":"plain"');
  expect(final).toContain('producer metadata (current bin only): 3 ledger-generation matched, 1 unmatched lease, 2 unavailable/malformed, 0 older omitted; other bins not inspected');
  expect(final).toContain(`producer lease history ${replacementResearch.workItemId} gen=1 attempt=1`);
  expect(final).not.toContain('gen=100');
  for (const secret of ['PRIVATE_ROUTE_PAYLOAD', 'PRIVATE_COMPLETION_PAYLOAD', 'PRIVATE_COMPLETION_PROMPT',
    'PRIVATE_EVENT_REASON', 'PRIVATE_CROSS_PROJECT_EVENT', 'WRONG_SCOPE_ROUTE', 'PRIVATE_UNMATCHED_LEASE', 'UNMATCHED_GENERATION', 'PRIVATE_OUT_OF_RANGE_LEASE', 'OUT_OF_RANGE_GENERATION']) expect(final).not.toContain(secret);
  expect(final).toContain('producer queue receipts 8 shown, 8 omitted');
  expect(final.split('\n').filter((line) => /^      producer queue wki_/.test(line))).toHaveLength(8);
  expect(final).not.toContain('latest lease generation 100');
  expect(final).toContain(`producer queue ${unrelatedResearch.workItemId} LEASED_EXPIRED · queue ready yes`);
  expect(final).toContain(`producer queue ${replacementResearch.workItemId} QUEUED · queue ready yes`);
  const producerLedger = (await listLeases(replacementResearch.workItemId)).find((lease) => lease.projectId === projectId);
  expect(final).toContain(`latest lease generation 1 worker ${replacementProducer!.workerId} claimed ${producerLedger!.claimedAt}`);
  expect(final).toContain(`ended ${producerLedger!.endedAt} outcome RELEASED`);
  expect(final).not.toContain(replacementResearch.leaseId);
  const lineFor = (id: string) => final.split('\n').find((line) => line.includes(`verifier producer lineage ${id} `))?.trim();
  expect(lineFor(queued.id)).toBe(
    `verifier producer lineage ${queued.id} fragment ${queued.fragmentId} · prior research lease workers ${oldProducer.id}`,
  );
  expect(lineFor(replacementVerifier.id)).toBe(
    `verifier producer lineage ${replacementVerifier.id} fragment ${replacement!.id} · prior research lease workers ${replacementProducer!.workerId} (free-lane-b)`,
  );
  expect(final.split('\n').filter((line) => line.includes('verifier producer lineage'))).toHaveLength(2);
  expect(final).not.toContain('PRIVATE_REPLACEMENT_RESEARCH');
  expect(final).not.toContain('private-fixture-handle');
  expect(final).not.toContain('Private Fixture Name');

  const ordinary = { projectId: fixture.project.id, layerId: (await fixture.layerByName('Monetization Logic')).id };
  const run = await createRun({ ...ordinary, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'Fixture only' });
  const ordinaryPacket = await createOrchestration({
    ...ordinary, runId: run.id, title: 'Fixture only', assignment: 'Fixture only', provider: 'WORKER',
  });
  const ordinaryVerifier = await enqueueWork({
    projectId: ordinary.projectId, orchestrationId: ordinaryPacket.id, workType: 'RESEARCH_VERIFY', createdByType: 'SYSTEM',
  });
  const ordinaryProducer = await enqueueWork({
    projectId: ordinary.projectId, orchestrationId: ordinaryPacket.id, workType: 'RESEARCH_FRAGMENT', createdByType: 'SYSTEM',
  });
  const ordinaryReport = read(ordinaryPacket.id);
  expect(ordinaryReport).toContain(`RESEARCH_FRAGMENT ${ordinaryProducer.id} QUEUED`);
  expect(ordinaryReport).toContain(`RESEARCH_VERIFY ${ordinaryVerifier.id} QUEUED`);
  expect(ordinaryReport).not.toContain('verifier producer lineage');
  expect(ordinaryReport).not.toContain('producer queue');
  expect(ordinaryReport).not.toContain('producer metadata');
  expect(ordinaryReport).not.toContain('producer lease history');
}, 30_000);

// The report subprocess above is SQLite-only: it cannot use a test's isolated
// Postgres schema. Exercise its exact three query contracts using the native
// Postgres test connection, not a second report or a mock SQL implementation.
it.skipIf(testDatabaseKind !== 'postgres')('binds producer metadata to exact packet and lease generation in native Postgres', async () => {
  const fixture = await freshProject();
  const projectId = fixture.project.id;
  const otherProject = (await createProject({ name: 'Independent query fixture' })).id;
  const layerId = (await fixture.layerByName('Monetization Logic')).id;
  const makePacket = async () => {
    const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'Fixture only' });
    const packet = await createOrchestration({
      projectId, layerId, runId: run.id, title: 'Fixture only', assignment: 'Fixture only', provider: 'WORKER',
    });
    const bin = await createBin({
      projectId, layerId, orchestrationId: packet.id, kind: 'DETERMINISTIC_CHECK',
      title: 'Fixture only', objective: 'Exercise scoped query contracts',
      manifest: {
        objective: 'Fixture only', why: 'No provider or external action',
        lineage: { projectId, layerId, goal: null, orchestrationId: packet.id },
        units: [{ key: 'fixture', establishes: 'Local value', input: 'fixture', transform: 'sha256', dependsOn: [] }],
        acceptableSources: [], excludedSources: [], evidence: [], outputs: [],
        authorizedActions: [], prohibitedActions: ['external effects'],
        budgetUnits: 1, retry: { maxAttempts: 1, backoffSeconds: 30 }, stoppingConditions: ['fixture done'],
      },
      completionContract: 'DETERMINISTIC_UNITS_V1', createdByType: 'SYSTEM', ready: false,
    });
    return { packet, bin };
  };
  const { packet, bin } = await makePacket();
  const other = await makePacket();
  const enqueue = (orchestrationId: string, workType: 'RESEARCH_FRAGMENT' | 'RESEARCH_VERIFY') =>
    enqueueWork({ projectId, orchestrationId, workType, createdByType: 'SYSTEM' });
  const producer = await enqueue(packet.id, 'RESEARCH_FRAGMENT');
  const verifier = await enqueue(packet.id, 'RESEARCH_VERIFY');
  const otherProducer = await enqueue(other.packet.id, 'RESEARCH_FRAGMENT');
  const worker = await createWorker({ name: 'query-fixture-worker', createdByType: 'SYSTEM', createdById: 'fixture' });
  const db = getDb();
  // Historical synthetic ledger rows, deliberately not a new queue claim.
  // The corrupted-scope row has the same work ID but the wrong project.
  const addLease = async (id: string, itemId: string, scope: string, generation: number, second: string) => {
    await db.run(
      `INSERT INTO work_leases (id, work_item_id, project_id, attempt_number, lease_generation, worker_id, claimed_at, expires_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
      [id, itemId, scope, generation, worker.id, `2026-01-01T00:00:${second}.000Z`, '2026-01-01T00:01:00.000Z'],
    );
  };
  await addLease('wls_pg_old', producer.id, projectId, 1, '01');
  await addLease('wls_pg_new', producer.id, projectId, 2, '02');
  await addLease('wls_pg_verify', verifier.id, projectId, 1, '03');
  await addLease('wls_pg_other', otherProducer.id, projectId, 1, '04');
  await addLease('wls_pg_wrong_scope', producer.id, otherProject, 99, '05');
  const event = async (reason: string, itemId: string, generation: number, second: string,
    scope = projectId, binId = bin.id, eventType = 'FREE_LANE_ITEM') => {
    await recordBinEvent({ binId, projectId: scope, workItemId: itemId, eventType, reason, measures: {
      standingProducerRoute: {
        preferred: 'fixture-a', alternate: 'fixture-b', selected: 'fixture-a', reason: 'PREFERRED_NO_ITEM_FAILURE',
        leaseGeneration: generation, rawPrompt: 'PRIVATE_ROUTE_FIXTURE',
      },
    } });
    // The event writer intentionally swallows failures. Prove each adversarial
    // row really exists and give timestamps unambiguous ordering.
    expect((await db.run('UPDATE bin_events SET at=? WHERE bin_id=? AND reason=?',
      [`2026-01-01T00:00:${second}.000Z`, binId, reason])).changes).toBe(1);
  };
  await event('old-matched', producer.id, 1, '01');
  await event('new-matched', producer.id, 2, '02');
  await event('unmatched', producer.id, 3, '03');
  await event('out-of-range', producer.id, 2147483648, '04');
  await event('wrong-packet', otherProducer.id, 1, '05');
  await event('wrong-work-type', verifier.id, 1, '06');
  await event('wrong-project', producer.id, 99, '07', otherProject);
  await event('wrong-bin', producer.id, 99, '08', projectId, other.bin.id);
  await event('wrong-event-type', producer.id, 99, '09', projectId, bin.id, 'BIN_ITEM_CLAIMED');

  const rows = await db.all<{ work_item_id: string; measures: unknown; total: number | string }>(
    STANDING_PRODUCER_METADATA_SQL, [bin.id, projectId, packet.id, 64]);
  expect(rows).toHaveLength(4);
  expect(rows.every(row => row.work_item_id === producer.id && Number(row.total) === 4)).toBe(true);
  const parsed = rows.map(row => standingProducerMetadata(row.measures));
  expect(parsed.map(value => value?.route.leaseGeneration)).toEqual([undefined, 3, 2, 1]);
  expect(JSON.stringify(parsed)).not.toContain('PRIVATE_ROUTE_FIXTURE');
  const limited = await db.all<{ total: number | string }>(STANDING_PRODUCER_METADATA_SQL, [bin.id, projectId, packet.id, 1]);
  expect(limited).toHaveLength(1);
  expect(Number(limited[0]!.total)).toBe(4);

  await db.run('UPDATE work_leases SET outcome=?, detail=? WHERE id=?',
    ['RELEASED', 'free lane: the answer did not survive Brain: PRIVATE_LEASE_FIXTURE', 'wls_pg_new']);
  await db.run('UPDATE work_leases SET outcome=?, detail=? WHERE id=?',
    ['RELEASED', 'Free Lane: model call failed: PRIVATE_LEASE_FIXTURE', 'wls_pg_old']);
  const latest = await db.all<{ work_item_id: string; lease_generation: number; total: number | string }>(
    STANDING_PRODUCER_LEASES_SQL, [projectId, packet.id, 1]);
  expect(latest).toHaveLength(1);
  expect(latest[0]).toMatchObject({ work_item_id: producer.id, lease_generation: 2, release_category: 'ANSWER_REFUSED' });
  const history = await db.all<{ release_category: string | null }>(STANDING_PRODUCER_LEASES_SQL, [projectId, packet.id, 64]);
  expect(history.map(row => row.release_category)).toEqual(['ANSWER_REFUSED', 'UNCLASSIFIED']);
  await db.run('UPDATE work_leases SET outcome=?, detail=? WHERE id=?',
    ['EXPIRED', 'free lane: model call failed: PRIVATE_LEASE_FIXTURE', 'wls_pg_old']);
  const withExpiry = await db.all<{ release_category: string | null }>(STANDING_PRODUCER_LEASES_SQL, [projectId, packet.id, 64]);
  expect(withExpiry.map(row => row.release_category)).toEqual(['ANSWER_REFUSED', null]);
  expect(JSON.stringify(history)).not.toContain('PRIVATE_LEASE_FIXTURE');
  expect(Number(latest[0]!.total)).toBe(2);
  const query = standingProducerLeaseWitnessQuery([
    ...parsed.flatMap(value => value ? [{ workItemId: producer.id, generation: value.route.leaseGeneration }] : []),
    { workItemId: producer.id, generation: 99 },
    { workItemId: verifier.id, generation: 1 },
    { workItemId: otherProducer.id, generation: 1 },
  ], projectId, packet.id)!;
  const witnessed = await db.all<{ work_item_id: string; lease_generation: number }>(query.sql, query.params);
  expect(witnessed.map(row => standingProducerLeaseKey(row.work_item_id, row.lease_generation)).sort()).toEqual([
    standingProducerLeaseKey(producer.id, 1), standingProducerLeaseKey(producer.id, 2),
  ].sort());
  expect(standingProducerLeaseWitnessQuery([], projectId, packet.id)).toBeNull();
  expect(() => standingProducerLeaseWitnessQuery([{ workItemId: producer.id, generation: 2147483648 }], projectId, packet.id)).toThrow();
}, 30_000);
