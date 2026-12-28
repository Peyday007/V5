import { afterEach, expect, it, vi } from 'vitest';
import { getDb, outsideTransaction } from '../server/db/database.ts';
import { createWorker } from '../server/repos/identity.ts';
import { createRun } from '../server/repos/runs.ts';
import { getMissionByOrchestration, renewLiveMissionReservations, STALLED_HOLD_HOURS } from '../server/repos/russellMissions.ts';
import { authorityNow, getReservation, readmitReservationOutcome, reserve, revokeGoal } from '../server/repos/russellAuthority.ts';
import { getCandidate } from '../server/repos/russellCandidates.ts';
import { createFragments, createOrchestration, currentFragments, getOrchestration, insertClaims, listClaimsForFragment, listFragments, updateFragment } from '../server/repos/research.ts';
import { cancelWork, claimWork, completeWork, enqueueWork, getWorkItem, listLeases, listWorkItemsForOrchestration, proveLeaseOwnership, releaseWork } from '../server/repos/workQueue.ts';
import { laneConfig } from '../server/services/cheap/lane.ts';
import { ensureFreeWorkers } from '../server/services/freeLane/worker.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { getActiveSystemCommercialDiscoveryGrant, provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { verifierAdmission } from '../server/services/research/auditAdmission.ts';
import { advancePacket, concludeUnworkablePackets, PACKET_STALL_WINDOW_MS, readStandingVerificationRecovery, repairPlanInputFor, revisitStandingVerificationAfterStartup } from '../server/services/research/packetRunner.ts';
import { buildRepairPlan } from '../server/services/research/repair.ts';
import { FragmentNotRetryable, NotFinished, reissueMissingVerification, retryFragment } from '../server/services/research/reissue.ts';
import { launch, type LaunchInput } from '../server/services/russell/launch.ts';
import { tick } from '../server/services/russell/loop.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { freshProject, teardown, testDatabaseKind } from './helpers.ts';

const roleWitness = vi.hoisted(() => vi.fn<(_projectId: string) => Promise<{
  researcherWorkerId: string;
  verifierWorkerId: string;
} | null>>());
const poolRunning = vi.hoisted(() => vi.fn(() => false));
vi.mock('../server/services/freeLane/capacity.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/services/freeLane/capacity.ts')>()),
  standingVerificationRecoveryExecutors: roleWitness,
  adaptivePoolRunning: poolRunning,
}));

afterEach(async () => {
  vi.restoreAllMocks();
  roleWitness.mockReset();
  poolRunning.mockReset();
  vi.unstubAllEnvs();
  await teardown();
});

async function standingPacket() {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  const grant = (await provisionSystemCommercialDiscoveryAuthority())!;
  const [round] = (await runIndustryKernel(grant.projectId)).opened;
  expect(await judgeCandidate(round!.candidateId)).toMatchObject({ ok: true });
  const candidate = (await getCandidate(round!.candidateId))!;
  const spec = candidate.judgment['missionSpec'] as Omit<LaunchInput, 'candidateId'>;
  const launched = await launch({ ...spec, candidateId: candidate.id });
  expect(launched).toMatchObject({ ok: true, mission: { orchestrationId: expect.any(String) } });
  return { projectId: grant.projectId, orchestrationId: launched.mission!.orchestrationId! };
}

async function ordinaryPacket() {
  const fixture = await freshProject();
  const projectId = fixture.project.id;
  const layerId = (await fixture.layerByName('Monetization Logic')).id;
  const question = 'What published buying requirement applies to the fixture group?';
  const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: question });
  const orchestration = await createOrchestration({
    projectId, layerId, runId: run.id, title: question, assignment: question, provider: 'WORKER', autoApprove: false,
  });
  const [fragment] = await createFragments([{
    orchestrationId: orchestration.id, projectId, layerId, fragmentIndex: 0, fragmentKey: 'ordinary',
    question, geography: 'United States', timeframe: '2025', population: 'Fixture buyers',
    definitions: 'Purchasing', requiredEvidence: [], acceptableSourceTypes: ['official statistics'],
    excludedSourceTypes: [], completionCriteria: ['One figure'], dependsOn: [], minIndependentSources: 1,
    maxRepairs: 1, status: 'QUEUED',
  }]);
  await enqueueWork({
    projectId, orchestrationId: orchestration.id, fragmentId: fragment!.id, workType: 'RESEARCH_FRAGMENT',
    requiredScopes: workType('RESEARCH_FRAGMENT').requiredScopes, createdByType: 'SYSTEM',
  });
  return { projectId, orchestrationId: orchestration.id };
}

async function unleasedVerification(packet: { projectId: string; orchestrationId: string }) {
  const { projectId, orchestrationId } = packet;
  // Models only cause the existing two native identities to be provisioned.
  // No configured provider is called or inferred to be reachable.
  const config = laneConfig({
    BRAIN_CHEAP_LLM_URL: 'https://test.invalid/v1', BRAIN_CHEAP_LLM_MODELS: 'native-a,native-b',
  })!;
  const workers = await ensureFreeWorkers(config);
  expect(workers).toHaveLength(2);
  const [fragment] = await currentFragments(orchestrationId);
  const [research] = (await listWorkItemsForOrchestration(orchestrationId)).filter((item) => item.workType === 'RESEARCH_FRAGMENT');
  const take = async (workerId: string, type: 'RESEARCH_FRAGMENT' | 'RESEARCH_VERIFY') =>
    await claimWork({
      workerId, orchestrationId, systemCommercialFreeLane: true, scopes: [{ projectId, scopes: [...workType(type).requiredScopes] }], workTypes: [type], limit: 1,
      ...(type === 'RESEARCH_VERIFY' && { admit: (item) => verifierAdmission({ workerId, routineId: null, accountId: null, sessionRef: '' }, item) }),
    });
  const [first] = await take(workers[0]!.workerId, 'RESEARCH_FRAGMENT');
  const firstProof = { ...first!, workerId: workers[0]!.workerId };
  expect(first!.workItemId).toBe(research!.id);
  expect(await releaseWork(firstProof, 'No provider response in the fixture')).toMatchObject({ ok: true });
  const [second] = await take(workers[1]!.workerId, 'RESEARCH_FRAGMENT');
  const secondProof = { ...second!, workerId: workers[1]!.workerId };
  expect(second!.workItemId).toBe(research!.id);
  expect(await proveLeaseOwnership(firstProof)).toBe(false);
  expect(await proveLeaseOwnership(secondProof)).toBe(true);

  await insertClaims(Array.from({ length: 4 }, (_entry, index) => ({
    orchestrationId, fragmentId: fragment!.id, passId: null, passKey: 'TARGETED',
    claim: `Local fixture claim ${index} awaits independent verification.`, sourceUrl: `https://test.invalid/source/${index}`,
    sourceTitle: 'Fixture table', sourcePublisher: 'Fixture', sourceDate: '2025-04-01',
    evidenceExcerpt: 'A recorded fixture assertion.', evidenceLocator: 'Table 1', evidenceLane: null,
    retrievedAt: '2025-04-05', confidence: 0.8, validationState: 'SOURCED',
    validationDetail: null, sourced: true, accepted: false, contentHash: `fixture-hash-${index}`,
  })));
  await updateFragment(fragment!.id, { status: 'VALIDATING' });
  expect(await completeWork(secondProof, { summary: 'Candidate claims stored' })).toMatchObject({ ok: true });
  await advancePacket(orchestrationId);
  const [verify] = (await listWorkItemsForOrchestration(orchestrationId)).filter((item) => item.workType === 'RESEARCH_VERIFY');
  expect(verify).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 0 });
  for (const worker of workers) expect(await take(worker.workerId, 'RESEARCH_VERIFY')).toEqual([]);
  const claims = await listClaimsForFragment(fragment!.id);
  const leases = await listLeases(research!.id);
  expect(claims).toHaveLength(4);
  expect(claims.every((claim) => !claim.accepted)).toBe(true);
  expect(claims.map((claim) => claim.sourceUrl).sort()).toEqual(
    Array.from({ length: 4 }, (_entry, index) => `https://test.invalid/source/${index}`),
  );
  expect(leases.map(({ workerId, outcome }) => [workerId, outcome])).toEqual([
    [workers[0]!.workerId, 'RELEASED'], [workers[1]!.workerId, 'SUCCEEDED'],
  ]);
  const nativePair = { researcherWorkerId: workers[0]!.workerId, verifierWorkerId: workers[1]!.workerId };
  return { verify: verify!, fragment: fragment!, research: research!, claims, leases, take, nativePair };
}

async function expectSweepPreserves(packet: Awaited<ReturnType<typeof standingPacket>>, fixture: Awaited<ReturnType<typeof unleasedVerification>>) {
  const { verify, fragment, research, claims, leases } = fixture;
  expect(await concludeUnworkablePackets(10)).toEqual([]);
  expect(await listFragments(packet.orchestrationId)).toMatchObject([{ id: fragment.id, status: 'VALIDATING' }]);
  expect(await getWorkItem(verify.id)).toEqual(verify);
  expect(await listLeases(verify.id)).toEqual([]);
  expect(await listClaimsForFragment(fragment.id)).toEqual(claims);
  expect(await listLeases(research.id)).toEqual(leases);
}

it('leaves an unleased verification and its intact evidence when the configured native principals both researched it', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  expect(fixture.fragment).toMatchObject({ attempt: 1, maxRepairs: 2 });
  const orchestration = (await getOrchestration(packet.orchestrationId))!;
  const proposedBlocked = { ...fixture.fragment, status: 'BLOCKED' as const };
  const repair = buildRepairPlan(repairPlanInputFor(orchestration, proposedBlocked, fixture.claims, []));
  expect(repair.strategies).not.toContain('MARK_UNRESOLVED');
  const lastAttempt = { ...proposedBlocked, attempt: 2, repairPlan: repair };
  expect(buildRepairPlan(repairPlanInputFor(orchestration, lastAttempt, [], [proposedBlocked])).strategies).toEqual(['MARK_UNRESOLVED']);
  const actor = { type: 'SYSTEM' as const, id: 'test' };
  await expect(reissueMissingVerification({ workItemId: fixture.verify.id, actor })).rejects.toBeInstanceOf(NotFinished);
  await expect(retryFragment({ fragmentId: fixture.fragment.id, reason: 'Local fixture', actor })).rejects.toBeInstanceOf(FragmentNotRetryable);
  await expectSweepPreserves(packet, fixture);
  roleWitness.mockResolvedValue(fixture.nativePair);
  vi.stubEnv('BRAIN_GB2_STOP', '1');
  expect(await getActiveSystemCommercialDiscoveryGrant(packet.projectId)).toBeNull();
  await expectSweepPreserves(packet, fixture);
});

it('does not recover an ordinary packet or cancel a distinct verifier holding a generation', async () => {
  const packet = await ordinaryPacket();
  const fixture = await unleasedVerification(packet);
  await expectSweepPreserves(packet, fixture);

  // This exercises the real admission/claim rule for a separate fixture
  // principal, without asserting that any such route exists in production.
  const distinct = await createWorker({ name: 'fixture-independent-verifier', createdByType: 'SYSTEM', createdById: 'test' });
  const [lease] = await fixture.take(distinct.id, 'RESEARCH_VERIFY');
  expect(lease).toMatchObject({ workItemId: fixture.verify.id, leaseGeneration: 1 });
  const proof = { ...lease!, workerId: distinct.id };
  expect(await concludeUnworkablePackets(10)).toEqual([]);
  expect(await proveLeaseOwnership(proof)).toBe(true);
  expect(await cancelWork(fixture.verify.id, 'Fixture retirement CAS', { onlyNeverLeased: true })).toEqual({
    ok: false, reason: 'CLAIMED',
  });
  expect(await getWorkItem(fixture.verify.id)).toMatchObject({ state: 'LEASED', leaseGeneration: 1, workerId: distinct.id });
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
  expect(await listLeases(fixture.research.id)).toEqual(fixture.leases);
});

it('resumes exactly one ordinary repair after a committed no-live-work transition', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const reason = 'Fixture: independent verification could not be assigned.';
  const db = getDb();

  // Seed the state that would already be committed before a crash. This
  // fixture does not authorize or test the initial retirement decision.
  await db.transaction(async () => {
    expect(await cancelWork(fixture.verify.id, reason)).toMatchObject({ ok: true });
    await updateFragment(fixture.fragment.id, { status: 'BLOCKED', blockedReason: reason });
    await db.run('UPDATE research_orchestrations SET updated_at = ? WHERE id = ?', [
      new Date(Date.now() - PACKET_STALL_WINDOW_MS - 1_000).toISOString(), packet.orchestrationId,
    ]);
  });

  await concludeUnworkablePackets(10);
  await concludeUnworkablePackets(10);
  const attempts = await listFragments(packet.orchestrationId);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatchObject({ id: fixture.fragment.id, attempt: 1, status: 'BLOCKED' });
  expect(attempts[1]).toMatchObject({ attempt: 2, maxRepairs: 2, status: 'QUEUED', parentFragmentId: fixture.fragment.id });
  expect(await listClaimsForFragment(attempts[1]!.id)).toEqual([]);
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
  expect(await listLeases(fixture.research.id)).toEqual(fixture.leases);
  expect(await listLeases(fixture.verify.id)).toEqual([]);
  expect(await getWorkItem(fixture.verify.id)).toMatchObject({ state: 'CANCELLED', attemptCount: 0, leaseGeneration: 1 });
  const remaining = (await listWorkItemsForOrchestration(packet.orchestrationId)).filter((item) => item.state === 'QUEUED' || item.state === 'LEASED');
  expect(remaining).toMatchObject([{ workType: 'RESEARCH_FRAGMENT', fragmentId: attempts[1]!.id, state: 'QUEUED' }]);
});

it('retires only the never-leased standing verifier and mints one repair through the ordinary ladder', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  roleWitness.mockResolvedValue(fixture.nativePair);
  expect(await concludeUnworkablePackets(10)).toEqual([{ orchestrationId: packet.orchestrationId, retired: 1 }]);
  expect(roleWitness).toHaveBeenCalledOnce();
  expect(roleWitness).toHaveBeenCalledWith(packet.projectId);
  expect(await concludeUnworkablePackets(10)).toEqual([]);
  const attempts = await listFragments(packet.orchestrationId);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatchObject({ id: fixture.fragment.id, status: 'BLOCKED' });
  expect(attempts[1]).toMatchObject({ parentFragmentId: fixture.fragment.id, attempt: 2, status: 'QUEUED' });
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
  expect(await listClaimsForFragment(attempts[1]!.id)).toEqual([]);
  expect(await listLeases(fixture.research.id)).toEqual(fixture.leases);
  expect(await listLeases(fixture.verify.id)).toEqual([]);
  expect(await getWorkItem(fixture.verify.id)).toMatchObject({ state: 'CANCELLED', attemptCount: 0, leaseGeneration: 1 });
  expect((await listWorkItemsForOrchestration(packet.orchestrationId)).filter((item) => item.state === 'QUEUED'))
    .toMatchObject([{ workType: 'RESEARCH_FRAGMENT', fragmentId: attempts[1]!.id }]);
});

it('preserves the original when the standing hold expires between the route read and the transition', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const mission = (await getMissionByOrchestration(packet.orchestrationId))!;
  roleWitness.mockImplementation(async () => {
    await getDb().run('UPDATE russell_budget_reservations SET expires_at = ? WHERE id = ?', [
      new Date(Date.now() - 1_000).toISOString(), mission.reservationId,
    ]);
    return fixture.nativePair;
  });
  await expectSweepPreserves(packet, fixture);
  expect(roleWitness).toHaveBeenCalledOnce();
});

it('preserves the original when a distinct local verifier claims it before the guarded write', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const distinct = await createWorker({ name: 'distinct-fixture-worker', createdByType: 'SYSTEM', createdById: 'test' });
  // A deliberately adversarial synthetic claim between admission and
  // reconciliation. No third production role or route is asserted here.
  roleWitness.mockImplementation(async () => {
    const [lease] = await fixture.take(distinct.id, 'RESEARCH_VERIFY');
    expect(lease).toMatchObject({ workItemId: fixture.verify.id, leaseGeneration: 1 });
    return fixture.nativePair;
  });
  expect(await concludeUnworkablePackets(10)).toEqual([]);
  expect(roleWitness).toHaveBeenCalledOnce();
  expect(await getWorkItem(fixture.verify.id)).toMatchObject({ state: 'LEASED', workerId: distinct.id, leaseGeneration: 1 });
  expect(await listFragments(packet.orchestrationId)).toMatchObject([{ id: fixture.fragment.id, status: 'VALIDATING' }]);
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
});

it('keeps the original queued when the live pair includes a principal who did not research it', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const distinct = await createWorker({ name: 'eligible-independent-fixture-worker', createdByType: 'SYSTEM', createdById: 'test' });
  roleWitness.mockResolvedValue({ ...fixture.nativePair, verifierWorkerId: distinct.id });
  await expectSweepPreserves(packet, fixture);
  expect(roleWitness).toHaveBeenCalledOnce();
});

it.skipIf(testDatabaseKind !== 'postgres')('loses the generation CAS to a concurrent claim after the transaction recheck', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const distinct = await createWorker({ name: 'racing-independent-fixture-worker', createdByType: 'SYSTEM', createdById: 'test' });
  roleWitness.mockResolvedValue(fixture.nativePair);
  const db = getDb();
  const originalRun = db.run.bind(db);
  let raced = false;
  vi.spyOn(db, 'run').mockImplementation(async (sql, params) => {
    if (!raced && sql.includes("AND state = 'QUEUED' AND attempt_count = 0 AND lease_generation = 0")) {
      raced = true;
      await outsideTransaction(async () => {
        const [lease] = await fixture.take(distinct.id, 'RESEARCH_VERIFY');
        expect(lease).toMatchObject({ workItemId: fixture.verify.id, leaseGeneration: 1 });
      });
    }
    return await originalRun(sql, params);
  });
  expect(await concludeUnworkablePackets(10)).toEqual([]);
  expect(raced).toBe(true);
  expect(await getWorkItem(fixture.verify.id)).toMatchObject({ state: 'LEASED', workerId: distinct.id, leaseGeneration: 1 });
  expect(await listFragments(packet.orchestrationId)).toMatchObject([{ id: fixture.fragment.id, status: 'VALIDATING' }]);
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
}, 30_000);

it.skipIf(testDatabaseKind !== 'postgres')('leaves the expired standing hold unchanged when a concurrent verifier wins the generation CAS', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const reservation = await lapseStalledHold(packet.orchestrationId);
  const distinct = await createWorker({ name: 'racing-independent-fixture-worker', createdByType: 'SYSTEM', createdById: 'test' });
  roleWitness.mockResolvedValue(fixture.nativePair);
  const db = getDb();
  const originalRun = db.run.bind(db);
  let raced = false;
  vi.spyOn(db, 'run').mockImplementation(async (sql, params) => {
    if (!raced && sql.includes("AND state = 'QUEUED' AND attempt_count = 0 AND lease_generation = 0")) {
      raced = true;
      await outsideTransaction(async () => {
        const [lease] = await fixture.take(distinct.id, 'RESEARCH_VERIFY');
        expect(lease).toMatchObject({ workItemId: fixture.verify.id, leaseGeneration: 1 });
      });
    }
    return await originalRun(sql, params);
  });
  expect(await concludeUnworkablePackets(10)).toEqual([]);
  expect(raced).toBe(true);
  expect(await getWorkItem(fixture.verify.id)).toMatchObject({ state: 'LEASED', workerId: distinct.id, leaseGeneration: 1 });
  expect(await listFragments(packet.orchestrationId)).toMatchObject([{ id: fixture.fragment.id, status: 'VALIDATING' }]);
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
  expect(await getReservation(reservation.id)).toEqual(reservation);
}, 30_000);

async function lapseStalledHold(orchestrationId: string) {
  const mission = (await getMissionByOrchestration(orchestrationId))!;
  await getDb().run('UPDATE research_orchestrations SET updated_at = ? WHERE id = ?', [
    new Date(Date.now() - (STALLED_HOLD_HOURS + 1) * 3_600_000).toISOString(), orchestrationId,
  ]);
  await renewLiveMissionReservations(10);
  const reservation = (await getReservation(mission.reservationId!))!;
  expect(reservation.expiresAt <= authorityNow()).toBe(true);
  return reservation;
}

it('reads the stalled packet selector and past research lease holders without changing recovery state', async () => {
  await freshProject();
  const packet = await standingPacket();
  expect(await readStandingVerificationRecovery(packet.orchestrationId)).toBeNull();
  const fixture = await unleasedVerification(packet);
  const reservation = await lapseStalledHold(packet.orchestrationId);
  const db = getDb();
  const writes = vi.spyOn(db, 'run');
  const transactions = vi.spyOn(db, 'transaction');
  expect(await readStandingVerificationRecovery(packet.orchestrationId)).toEqual({
    workId: fixture.verify.id, fragmentId: fixture.fragment.id, selectedNext: true, stalledHold: true,
    priorResearchWorkerIds: [fixture.nativePair.researcherWorkerId, fixture.nativePair.verifierWorkerId].sort(),
  });
  expect(await readStandingVerificationRecovery('orc_unrelated')).toBeNull();
  expect(roleWitness).not.toHaveBeenCalled();
  expect(writes).not.toHaveBeenCalled();
  expect(transactions).not.toHaveBeenCalled();
  expect(await getReservation(reservation.id)).toEqual(reservation);
  expect(await getWorkItem(fixture.verify.id)).toEqual(fixture.verify);
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
  expect(await listLeases(fixture.research.id)).toEqual(fixture.leases);
});

it('readmits the stalled standing hold for one ordinary repair and preserves the original evidence', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  roleWitness.mockResolvedValue(fixture.nativePair);
  const reservation = await lapseStalledHold(packet.orchestrationId);

  expect(await concludeUnworkablePackets(10)).toEqual([{ orchestrationId: packet.orchestrationId, retired: 1 }]);
  expect(await concludeUnworkablePackets(10)).toEqual([]);
  const attempts = await listFragments(packet.orchestrationId);
  expect(attempts).toMatchObject([
    { id: fixture.fragment.id, status: 'BLOCKED' },
    { attempt: 2, parentFragmentId: fixture.fragment.id, status: 'QUEUED' },
  ]);
  expect(await listClaimsForFragment(attempts[1]!.id)).toEqual([]);
  const runningPacket = await getOrchestration(packet.orchestrationId);
  expect(runningPacket).toMatchObject({ status: 'RESEARCHING' });
  await renewLiveMissionReservations(10);
  expect((await getReservation(reservation.id))!.expiresAt > authorityNow()).toBe(true);
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
  expect(await listLeases(fixture.research.id)).toEqual(fixture.leases);
});

it('revisits the exact deferred verifier inside the same Russell generation before the project walk', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  await lapseStalledHold(packet.orchestrationId);
  poolRunning.mockReturnValue(true).mockReturnValueOnce(false);
  roleWitness.mockResolvedValue(fixture.nativePair).mockResolvedValueOnce(null);

  const report = await tick('fixture-startup');
  expect(report.ran).toBe(true);
  expect(report.generation).toBeGreaterThan(0);
  expect(report.retiredPacketWork).toEqual([{ orchestrationId: packet.orchestrationId, retired: 1 }]);
  expect(roleWitness).toHaveBeenCalledTimes(2);
  expect(await getWorkItem(fixture.verify.id)).toMatchObject({ state: 'CANCELLED', attemptCount: 0, leaseGeneration: 1 });
  expect(await listFragments(packet.orchestrationId)).toMatchObject([
    { id: fixture.fragment.id, status: 'BLOCKED' },
    { attempt: 2, parentFragmentId: fixture.fragment.id, status: 'QUEUED' },
  ]);
});

it('revisits the exact startup-deferred verifier once through ordinary recovery after the pool is ready', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const reservation = await lapseStalledHold(packet.orchestrationId);
  const deferred = vi.fn();
  roleWitness.mockResolvedValue(null);
  expect(await concludeUnworkablePackets(10, deferred)).toEqual([]);
  expect(deferred.mock.calls).toEqual([[fixture.verify.id]]);
  expect(await getWorkItem(fixture.verify.id)).toEqual(fixture.verify);
  expect(await getReservation(reservation.id)).toEqual(reservation);
  expect(await revisitStandingVerificationAfterStartup(fixture.verify.id, () => true)).toBeNull();
  expect(roleWitness).toHaveBeenCalledOnce();

  poolRunning.mockReturnValue(true);
  roleWitness.mockResolvedValue(fixture.nativePair);
  expect(await revisitStandingVerificationAfterStartup(fixture.verify.id, () => true))
    .toEqual({ orchestrationId: packet.orchestrationId, retired: 1 });
  expect(await revisitStandingVerificationAfterStartup(fixture.verify.id, () => true)).toBeNull();
  expect(roleWitness).toHaveBeenCalledTimes(2);
  expect(await listFragments(packet.orchestrationId)).toMatchObject([
    { id: fixture.fragment.id, status: 'BLOCKED' },
    { attempt: 2, parentFragmentId: fixture.fragment.id, status: 'QUEUED' },
  ]);
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
  expect((await getReservation(reservation.id))!.expiresAt > authorityNow()).toBe(true);
});

it('does not revisit a different eligible verifier after the early candidate is displaced', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const reservation = await lapseStalledHold(packet.orchestrationId);
  const deferred = vi.fn();
  roleWitness.mockResolvedValue(null);
  expect(await concludeUnworkablePackets(10, deferred)).toEqual([]);
  expect(deferred.mock.calls).toEqual([[fixture.verify.id]]);

  expect(await cancelWork(fixture.verify.id, 'fixture replacement')).toMatchObject({ ok: true });
  const replacement = await enqueueWork({
    projectId: packet.projectId, orchestrationId: packet.orchestrationId, fragmentId: fixture.fragment.id,
    workType: 'RESEARCH_VERIFY', maxAttempts: 2, createdByType: 'SYSTEM',
  });
  expect(await readStandingVerificationRecovery(packet.orchestrationId))
    .toMatchObject({ workId: replacement.id, selectedNext: true, stalledHold: true });
  poolRunning.mockReturnValue(true);
  roleWitness.mockResolvedValue(fixture.nativePair);
  expect(await revisitStandingVerificationAfterStartup(fixture.verify.id, () => true)).toBeNull();
  expect(roleWitness).toHaveBeenCalledOnce();
  expect(await getWorkItem(replacement.id)).toEqual(replacement);
  expect(await getReservation(reservation.id)).toEqual(reservation);
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
});

it.each(['before', 'during'])('does not revisit a verifier whose previously stalled hold is readmitted %s the role check', async (timing) => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const reservation = await lapseStalledHold(packet.orchestrationId);
  const deferred = vi.fn();
  roleWitness.mockResolvedValue(null);
  expect(await concludeUnworkablePackets(10, deferred)).toEqual([]);
  expect(deferred.mock.calls).toEqual([[fixture.verify.id]]);

  poolRunning.mockReturnValue(true);
  roleWitness.mockImplementation(async () => {
    if (timing === 'during') await readmitReservationOutcome(reservation.id);
    return fixture.nativePair;
  });
  if (timing === 'before') await readmitReservationOutcome(reservation.id);
  expect(await revisitStandingVerificationAfterStartup(fixture.verify.id, () => true)).toBeNull();
  expect(await readStandingVerificationRecovery(packet.orchestrationId))
    .toMatchObject({ workId: fixture.verify.id, selectedNext: true, stalledHold: false });
  expect(roleWitness).toHaveBeenCalledTimes(timing === 'before' ? 1 : 2);
  expect(await getWorkItem(fixture.verify.id)).toEqual(fixture.verify);
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
});

it.each(['STOP', 'REVOKED', 'PASS_TIMED_OUT'])('refuses the startup revisit when %s intervenes', async (condition) => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const reservation = await lapseStalledHold(packet.orchestrationId);
  const grant = (await getActiveSystemCommercialDiscoveryGrant(packet.projectId))!;
  const deferred = vi.fn();
  roleWitness.mockResolvedValue(null);
  expect(await concludeUnworkablePackets(10, deferred)).toEqual([]);
  expect(deferred.mock.calls).toEqual([[fixture.verify.id]]);

  poolRunning.mockReturnValue(true);
  let mayBegin = true;
  roleWitness.mockImplementation(async () => {
    if (condition === 'PASS_TIMED_OUT') mayBegin = false;
    return fixture.nativePair;
  });
  if (condition === 'STOP') vi.stubEnv('BRAIN_GB2_STOP', '1');
  if (condition === 'REVOKED') {
    expect(await revokeGoal({
      goalId: grant.id, actorUserId: grant.createdByUserId, reason: 'fixture revoked standing authority',
    })).toBe(true);
  }
  expect(await revisitStandingVerificationAfterStartup(fixture.verify.id, () => mayBegin)).toBeNull();
  expect(await getReservation(reservation.id)).toEqual(reservation);
  expect(await getWorkItem(fixture.verify.id)).toEqual(fixture.verify);
  expect(await listClaimsForFragment(fixture.fragment.id)).toEqual(fixture.claims);
});

it('rolls back retirement of a stalled verifier when the standing mission slot is occupied', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const reservation = await lapseStalledHold(packet.orchestrationId);
  const occupyingHold = await reserve({
    goalId: reservation.goalId, kind: 'MISSION', idempotencyKey: 'fixture-occupied-stall-recovery',
  });
  expect(occupyingHold.ok).toBe(true);
  roleWitness.mockResolvedValue(fixture.nativePair);
  await expectSweepPreserves(packet, fixture);
  expect(roleWitness).toHaveBeenCalledOnce();
  expect(await getReservation(reservation.id)).toEqual(reservation);
});

it.each(['STOP', 'REVOKED'])('preserves a stalled verifier under %s standing authority', async (condition) => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  const reservation = await lapseStalledHold(packet.orchestrationId);
  const grant = (await getActiveSystemCommercialDiscoveryGrant(packet.projectId))!;
  roleWitness.mockResolvedValue(fixture.nativePair);
  if (condition === 'STOP') {
    vi.stubEnv('BRAIN_GB2_STOP', '1');
  } else {
    expect(await revokeGoal({
      goalId: grant.id, actorUserId: grant.createdByUserId, reason: 'fixture revoked standing authority',
    })).toBe(true);
  }
  await expectSweepPreserves(packet, fixture);
  expect(await getReservation(reservation.id)).toEqual(reservation);
});

it.skipIf(testDatabaseKind !== 'postgres')('serializes stalled recovery against a distinct readmission and publishes fresh progress with its hold', async () => {
  await freshProject();
  const packet = await standingPacket();
  const fixture = await unleasedVerification(packet);
  roleWitness.mockResolvedValue(fixture.nativePair);
  const reservation = await lapseStalledHold(packet.orchestrationId);
  const competing = await reserve({
    goalId: reservation.goalId, kind: 'MISSION', idempotencyKey: 'fixture-distinct-lapsed-hold',
  });
  expect(competing.ok).toBe(true);
  await getDb().run('UPDATE russell_budget_reservations SET expires_at = ? WHERE id = ?', [
    reservation.expiresAt, competing.reservation!.id,
  ]);

  const db = getDb();
  const originalRun = db.run.bind(db);
  let competingReadmit: Promise<string> | undefined;
  let startCompetingLock!: () => void;
  const competingLockReached = new Promise<void>((resolve) => { startCompetingLock = resolve; });
  let paused = false;
  vi.spyOn(db, 'run').mockImplementation(async (sql, params) => {
    if (paused && sql.includes('pg_advisory_xact_lock')) startCompetingLock();
    const result = await originalRun(sql, params);
    if (!paused && sql.includes('SELECT COALESCE(SUM(amount), 0)') && params?.[1] === reservation.id) {
      paused = true;
      // A second connection sees neither readmission nor replacement yet.
      await outsideTransaction(async () => {
        expect(await getReservation(reservation.id)).toEqual(reservation);
        expect(await listFragments(packet.orchestrationId)).toMatchObject([{ id: fixture.fragment.id }]);
        await renewLiveMissionReservations(10);
      });
      competingReadmit = outsideTransaction(() => readmitReservationOutcome(competing.reservation!.id));
      await Promise.race([competingReadmit, competingLockReached]);
    }
    return result;
  });

  expect(await concludeUnworkablePackets(10)).toEqual([{ orchestrationId: packet.orchestrationId, retired: 1 }]);
  expect(paused).toBe(true);
  expect(await competingReadmit).toBe('REFUSED');
  await renewLiveMissionReservations(10);
  expect((await getReservation(reservation.id))!.expiresAt > authorityNow()).toBe(true);
  expect((await getReservation(competing.reservation!.id))!.expiresAt <= authorityNow()).toBe(true);
  expect(await listFragments(packet.orchestrationId)).toMatchObject([
    { id: fixture.fragment.id, status: 'BLOCKED' },
    { attempt: 2, parentFragmentId: fixture.fragment.id, status: 'QUEUED' },
  ]);
}, 30_000);
