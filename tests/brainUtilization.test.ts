/**
 * The Brain-wide resource rule (§98): every pool Brain schedules work onto is
 * read from its own scheduler's counts, and capacity left idle beside waiting
 * work is recorded once per window and continued through that pool's own path.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { createGoal } from '../server/repos/russellAuthority.ts';
import { capture } from '../server/services/russell/judgment.ts';
import { brainUtilization, executionLifecycle, idleCounts, watchUtilization } from '../server/services/engineering/watchdog.ts';
import { claimDispatchIntent, createBin, ensureDispatchIntent, getBin } from '../server/repos/bins.ts';
import type { BinManifest } from '../server/domain/types.ts';

let projectId = '';
let userId = '';

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  const user = await createUser({
    email: `util-${Math.random().toString(36).slice(2, 10)}@example.test`,
    displayName: 'Test person',
    password: 'correct horse battery staple',
  });
  userId = user.id;
});

async function launchableIdea(title: string): Promise<string> {
  const captured = await capture({ title, statement: `establish ${title} from published sources`, projectId, visibility: 'SHARED' });
  const id = captured.candidate!.id;
  await getDb().run(`UPDATE russell_candidates SET state = 'QUEUED', judgment = ? WHERE id = ?`, [
    JSON.stringify({ missionSpec: { title } }),
    id,
  ]);
  return id;
}

describe('every pool is read, and idle capacity beside waiting work is acted on', () => {
  it('reads research slots from the grants, the holds and the launchable ideas', async () => {
    await createGoal({
      projectId,
      ownerUserId: userId,
      createdByUserId: userId,
      name: 'utilization',
      allowedWork: ['RESEARCH'],
      maxMissions: 5,
      maxFragments: 5,
      maxConcurrent: 3,
      maxProbes: 1,
    });
    await launchableIdea('Florida bonding');
    const slots = (await brainUtilization()).find((one) => one.pool === 'RESEARCH_SLOTS')!;
    expect(slots.waiting).toBeGreaterThanOrEqual(1);
    expect(slots.capacity).toBeGreaterThanOrEqual(3);
    expect(slots.idle).toBe(true);
    // The routines pool is always read, from the dispatcher's own counts.
    expect((await brainUtilization()).some((one) => one.pool === 'ROUTINES')).toBe(true);
  });

  it('records an idle pool once per window, naming the pool and the reason', async () => {
    await createGoal({
      projectId,
      ownerUserId: userId,
      createdByUserId: userId,
      name: 'utilization-record',
      allowedWork: ['RESEARCH'],
      maxMissions: 5,
      maxFragments: 5,
      maxConcurrent: 2,
      maxProbes: 1,
    });
    await launchableIdea('Ohio permits');
    const first = await watchUtilization({ continueWork: false });
    expect(first.recorded).toContain('RESEARCH_SLOTS');
    const second = await watchUtilization({ continueWork: false });
    expect(second.recorded).not.toContain('RESEARCH_SLOTS');
    const rows = await getDb().all<{ attempted_action: string }>(
      "SELECT attempted_action FROM engineering_interventions WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK' AND attempted_action LIKE 'RESEARCH_SLOTS:%'",
    );
    expect(rows.length).toBe(1);
    expect(rows[0]!.attempted_action).toMatch(/launchable idea/);
  });

  it('does not count another project\u2019s free slots for ideas whose own grant is full', async () => {
    await createGoal({
      projectId,
      ownerUserId: userId,
      createdByUserId: userId,
      name: 'full-grant',
      allowedWork: ['RESEARCH'],
      maxMissions: 5,
      maxFragments: 5,
      maxConcurrent: 0,
      maxProbes: 1,
    });
    const { createProject } = await import('../server/repos/projects.ts');
    const other = await createProject({ name: `Elsewhere ${Math.random().toString(36).slice(2, 8)}` });
    await createGoal({
      projectId: other.id,
      ownerUserId: userId,
      createdByUserId: userId,
      name: 'idle-elsewhere',
      allowedWork: ['RESEARCH'],
      maxMissions: 5,
      maxFragments: 5,
      maxConcurrent: 9,
      maxProbes: 1,
    });
    await launchableIdea('Kansas permits');
    const slots = (await brainUtilization()).find((one) => one.pool === 'RESEARCH_SLOTS')!;
    expect(slots.waiting).toBeGreaterThanOrEqual(1);
    expect(slots.idle).toBe(false);
    expect(slots.because).toMatch(/at-once ceiling/);
  });

  it('does not count a grant in the same project that does not govern research', async () => {
    await createGoal({
      projectId,
      ownerUserId: userId,
      createdByUserId: userId,
      name: 'research-full',
      allowedWork: ['RESEARCH'],
      maxMissions: 5,
      maxFragments: 5,
      maxConcurrent: 0,
      maxProbes: 1,
    });
    await createGoal({
      projectId,
      ownerUserId: userId,
      createdByUserId: userId,
      name: 'outreach-only',
      allowedWork: ['OUTREACH'],
      maxMissions: 5,
      maxFragments: 5,
      maxConcurrent: 26,
      maxProbes: 1,
    });
    await launchableIdea('Ohio permits');
    const slots = (await brainUtilization()).find((one) => one.pool === 'RESEARCH_SLOTS')!;
    expect(slots.idle).toBe(false);
    expect(slots.because).toMatch(/at-once ceiling/);
  });

  it('does not read free grant slots as idle while the free lane, which runs the missions, is backed up', async () => {
    await createGoal({
      projectId,
      ownerUserId: userId,
      createdByUserId: userId,
      name: 'lane-backlog',
      allowedWork: ['RESEARCH'],
      maxMissions: 5,
      maxFragments: 5,
      maxConcurrent: 3,
      maxProbes: 1,
    });
    await launchableIdea('Texas licensing');
    process.env['BRAIN_CHEAP_LLM_URL'] = 'http://lane.test/v1';
    process.env['BRAIN_CHEAP_LLM_MODELS'] = 'brain-a';
    try {
      await getDb().run('DELETE FROM free_lane_capacity', []);
      await getDb().run("DELETE FROM bin_events WHERE event_type = 'FREE_LANE_ITEM'", []);
      // A lane with room (19 proven slots, nothing waiting or busy): the free grant slot is idle capacity.
      await getDb().run("INSERT INTO free_lane_capacity (model, target, stable_high, updated_at, reason) VALUES ('brain-a', 19, 19, '2026-12-01T00:00:00Z', 't')", []);
      const { freeLaneSpareSurfaces, waitingNow } = await import('../server/services/freeLane/capacity.ts');
      expect(await freeLaneSpareSurfaces()).toBeGreaterThan(0);
      expect((await brainUtilization()).find((one) => one.pool === 'RESEARCH_SLOTS')!.idle).toBe(true);
      // The lane full: two proven slots and research already waiting on it.
      await getDb().run("UPDATE free_lane_capacity SET target = 2, stable_high = 2 WHERE model = 'brain-a'", []);
      const bin = await createBin({
        projectId,
        kind: 'RESEARCH_PACKET',
        title: 'lane backlog',
        objective: 'Establish something.',
        manifest: { objective: 'o', why: 'w', lineage: { projectId, layerId: null, goal: null, orchestrationId: null }, units: [], acceptableSources: [], excludedSources: [], evidence: [], outputs: [], authorizedActions: [], prohibitedActions: [], budgetUnits: 1, retry: { maxAttempts: 2, backoffSeconds: 30 } } as unknown as BinManifest,
        completionContract: 'DETERMINISTIC_UNITS_V1',
        createdByType: 'SYSTEM',
        createdById: 'test',
        ready: true,
      });
      await getDb().run("UPDATE bins SET purpose = 'PLAY_RESEARCH' WHERE id = ?", [bin.id]);
      const { enqueueWork } = await import('../server/repos/workQueue.ts');
      for (let i = 0; i < 5; i += 1) {
        await enqueueWork({ projectId, workType: 'RESEARCH_FRAGMENT', payload: {}, binId: bin.id, createdByType: 'SYSTEM', requiredScopes: [] });
      }
      expect(await waitingNow()).toBeGreaterThan(0);
      expect(await freeLaneSpareSurfaces()).toBe(0);
      const slots = (await brainUtilization()).find((one) => one.pool === 'RESEARCH_SLOTS')!;
      expect(slots.idle).toBe(false);
      expect(slots.because).toMatch(/held: the free lane's queue is backing up \(\d+ waiting\)/);
    } finally {
      delete process.env['BRAIN_CHEAP_LLM_URL'];
      delete process.env['BRAIN_CHEAP_LLM_MODELS'];
    }
  });

  it('says nothing is idle when nothing is waiting', async () => {
    const slots = (await brainUtilization()).find((one) => one.pool === 'RESEARCH_SLOTS')!;
    if (slots.waiting === 0) expect(slots.idle).toBe(false);
  });
});

describe('the most important work fires first', () => {
  it('claims the higher-priority bin\u2019s dispatch intent before an older, lower-priority one', async () => {
    const manifest = {
      objective: 'Return the sha-256 of one value carried in this manifest.',
      why: 'a bounded proof',
      lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
      units: [{ key: 'echo', establishes: 'answered', input: 'nonce', transform: 'sha256', dependsOn: [] }],
      acceptableSources: [],
      excludedSources: [],
      evidence: ['one unit result'],
      outputs: ['the sha-256'],
      authorizedActions: ['submit the unit result', 'complete this bin'],
      prohibitedActions: ['anything with an external effect'],
      budgetUnits: 1,
      retry: { maxAttempts: 2, backoffSeconds: 30 },
    } as unknown as BinManifest;
    const make = async (title: string, priority: number) =>
      (
        await createBin({
          projectId,
          kind: 'DETERMINISTIC_CHECK',
          title,
          objective: 'do the work',
          manifest,
          completionContract: 'DETERMINISTIC_UNITS_V1',
          workloadClass: 'SURFACE_PROBE_RESEARCH_V1',
          createdByType: 'SYSTEM',
          createdById: 'test',
          ready: true,
          maxAttempts: 2,
          priority,
        })
      ).id;
    // A bin the router just refused waits on that refusal, not on idle capacity.
    const refused = await make('refused by the router', 5);
    const before = (await idleCounts()).executableWork;
    const { recordBinEvent } = await import('../server/repos/bins.ts');
    await recordBinEvent({ eventType: 'DISPATCH_UNROUTED', binId: refused, projectId, outcome: 'NO_SURFACE_SERVES_THIS_FAMILY', reason: 'test' });
    expect((await idleCounts()).executableWork).toBe(before - 1);
    await getDb().run("UPDATE bins SET state = 'CANCELLED' WHERE id = ?", [refused]);
    // A bin pinned to a quarantined surface waits on that surface's repair, not on idle capacity.
    const { createAccount, createRoutine } = await import('../server/repos/fleet.ts');
    const account = await createAccount({ name: 'pinned-account' });
    const routine = await createRoutine({ accountId: account.id, routineRef: 'trig_pinned_test', name: 'pinned', tokenSecretName: 'T' });
    const pinned = await make('probe pinned to one surface', 5);
    await getDb().run('UPDATE bins SET pinned_routine_id = ? WHERE id = ?', [routine.id, pinned]);
    const withEnabled = (await idleCounts()).executableWork;
    await getDb().run("UPDATE fleet_routines SET state = 'QUARANTINED' WHERE id = ?", [routine.id]);
    expect((await idleCounts()).executableWork).toBe(withEnabled - 1);
    await getDb().run("UPDATE bins SET state = 'CANCELLED' WHERE id = ?", [pinned]);
    /*
     * A bin no surface serves waits on an operator for as long as its intent says so, not for fifteen
     * minutes after the refusal: production, 2026-11-30, the dispatcher re-asked each such bin about once
     * an hour and 686 of them read as idle Routine capacity between asks.
     */
    const { claimDispatchIntent: claim, markDispatchDeferred } = await import('../server/repos/bins.ts');
    const unserved = await make('in a project no Routine serves', 5);
    await ensureDispatchIntent((await getBin(unserved))!);
    const beforeRefusal = (await idleCounts()).executableWork;
    const intent = (await claim())!;
    expect(intent.binId).toBe(unserved);
    await markDispatchDeferred(intent.id, { refusal: 'NO_SURFACE_SERVES_THIS_PROJECT', message: 'test', retryAfterMs: 600_000 });
    // The refusal is an hour old and the intent's own backoff has long passed: still an operator's wait.
    const anHourOn = new Date(Date.now() + 60 * 60_000);
    await getDb().run('UPDATE bin_dispatch SET next_attempt_at = ? WHERE id = ?', [new Date().toISOString(), intent.id]);
    expect((await idleCounts(anHourOn)).executableWork).toBe(beforeRefusal - 1);
    // A capacity refusal resolves by itself, so that bin is still executable work beside the fleet.
    await markDispatchDeferred(intent.id, { refusal: 'ACCOUNT_TARGETS_REACHED', message: 'test', retryAfterMs: 0 });
    expect((await idleCounts(anHourOn)).executableWork).toBe(beforeRefusal);
    /*
     * And any refusal the dispatcher deferred the intent on waits on that decision until its time, not as idle
     * capacity (2026-12-01): an audit role no surface's next session could take was counted executable beside the
     * very dispatcher that had just, correctly, declined to fire it.
     */
    await markDispatchDeferred(intent.id, { refusal: 'NO_ELIGIBLE_AUDIT_SESSION', message: 'test', retryAfterMs: 30 * 60_000 });
    expect((await idleCounts()).executableWork).toBe(beforeRefusal - 1);
    // Once it is due and still not fired, it is executable work again.
    expect((await idleCounts(anHourOn)).executableWork).toBe(beforeRefusal);
    // And an intent the dispatcher has kept deferring for hours without ever sending counts again, whatever its next
    // attempt says: a dispatcher that keeps deferring is the fault this alarm exists for.
    await getDb().run('UPDATE bin_dispatch SET created_at = ? WHERE id = ?', [new Date(Date.now() - 3 * 60 * 60_000).toISOString(), intent.id]);
    expect((await idleCounts()).executableWork).toBe(beforeRefusal);
    await getDb().run("UPDATE bins SET state = 'CANCELLED' WHERE id = ?", [unserved]);
    await getDb().run("UPDATE bin_dispatch SET state = 'SUPERSEDED' WHERE id = ?", [intent.id]);
    const older = await make('older, ordinary', 5);
    await ensureDispatchIntent((await getBin(older))!);
    const urgent = await make('newer, revenue goal', 8);
    await ensureDispatchIntent((await getBin(urgent))!);
    expect((await claimDispatchIntent())?.binId).toBe(urgent);
    expect((await claimDispatchIntent())?.binId).toBe(older);
  });
});

describe('a fire in flight is arriving work, not executable work beside idle capacity (2026-12-03)', () => {
  it('counts a bin whose current intent was just SENT as active, and as executable again once the no-show window passes', async () => {
    const bin = await createBin({
      projectId,
      kind: 'DETERMINISTIC_CHECK',
      title: 'fired, awaiting arrival',
      objective: 'do the work',
      manifest: { objective: 'x', units: [] } as unknown as BinManifest,
      completionContract: 'DETERMINISTIC_UNITS_V1',
      workloadClass: 'SURFACE_PROBE_RESEARCH_V1',
      createdByType: 'SYSTEM',
      createdById: 'test',
      ready: true,
      maxAttempts: 2,
      priority: 9,
    });
    await ensureDispatchIntent((await getBin(bin.id))!);
    const before = await idleCounts();
    const intent = (await claimDispatchIntent())!;
    expect(intent.binId).toBe(bin.id);
    const { markDispatchSent } = await import('../server/repos/bins.ts');
    await markDispatchSent(intent.id, { routineRef: 'trig_arriving_test' });
    // Production, 2026-12-03 01:16Z: "5 executable, 14 eligible, 4 active against a target of 12: unexplainedly idle"
    // beside 11 fires awaiting arrival. The dispatcher cannot fire this bin again; its session is on its way.
    const arriving = await idleCounts();
    expect(arriving.executableWork).toBe(before.executableWork - 1);
    expect(arriving.activeWork).toBe(before.activeWork + 1);
    // A fire nobody answered within the no-show window stops holding a slot, exactly as the router reads it.
    const later = await idleCounts(new Date(Date.now() + 9 * 60_000));
    expect(later.executableWork).toBe(before.executableWork);
    await getDb().run("UPDATE bins SET state = 'CANCELLED' WHERE id = ?", [bin.id]);
  });
});

describe('the execution lifecycle is read from rows, with every deferral named (§129)', () => {
  it('names a deferral blocked on an operator, its owner, and stale supervision', async () => {
    const { projectId } = { projectId: (await freshProject()).project.id };
    const bin = await createBin({
      projectId,
      kind: 'RESEARCH_PACKET',
      title: 'lifecycle',
      objective: 'Establish something.',
      manifest: {
        objective: 'Return the sha-256 of one value.',
        why: 'a bounded proof',
        lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
        units: [{ key: 'echo', establishes: 'answered', input: 'nonce', transform: 'sha256', dependsOn: [] }],
        acceptableSources: [],
        excludedSources: [],
        evidence: ['one unit result'],
        outputs: ['the sha-256'],
        authorizedActions: ['submit the unit result'],
        prohibitedActions: ['anything with an external effect'],
        budgetUnits: 1,
        retry: { maxAttempts: 2, backoffSeconds: 30 },
      } as unknown as BinManifest,
      completionContract: 'DETERMINISTIC_UNITS_V1',
      createdByType: 'SYSTEM',
      createdById: 'test',
      ready: true,
    });
    await ensureDispatchIntent((await getBin(bin.id))!);
    const { markDispatchDeferred } = await import('../server/repos/bins.ts');
    const intent = (await claimDispatchIntent())!;
    await markDispatchDeferred(intent.id, { refusal: 'NO_SURFACE_SERVES_THIS_PROJECT', message: 'test', retryAfterMs: 600_000 });
    const reading = await executionLifecycle(new Date(), 3);
    expect(reading.basis).toBe('MEASURED');
    expect(reading.routineWork.ready).toBe(3);
    const held = reading.routineWork.deferred.find((one) => one.refusal === 'NO_SURFACE_SERVES_THIS_PROJECT')!;
    expect(held).toMatchObject({ disposition: 'BLOCKED', waits: 'OPERATOR', intents: 1 });
    expect(held.nextTransitionOwner).toMatch(/operator write/);
    // A wait only a person's write ends is listed as an owner intervention.
    expect(reading.ownerInterventions).toContainEqual(expect.objectContaining({ kind: 'OPERATOR_WRITE', subject: 'NO_SURFACE_SERVES_THIS_PROJECT' }));
    // Nothing in this database has ticked, so supervision reads as stopped rather than as fine.
    expect(reading.supervision.stale).toBe(true);
    // Accepted throughput is read by completion time: a completed item has no lease left to range on.
    const { enqueueWork } = await import('../server/repos/workQueue.ts');
    const queued = await enqueueWork({ projectId, workType: 'SYNTHETIC_ECHO', payload: { value: 'x' }, createdByType: 'SYSTEM', requiredScopes: [] });
    // As `completeWork` leaves it: SUCCEEDED, completed, and the lease cleared.
    const leasedAt = new Date(Date.now() - 4 * 60_000).toISOString();
    await getDb().run(
      "UPDATE work_items SET state = 'SUCCEEDED', leased_at = ?, completed_at = ?, lease_expires_at = NULL WHERE id = ?",
      [leasedAt, new Date().toISOString(), queued.id],
    );
    // A second, real item; the probe above is counted apart from throughput.
    const real = await enqueueWork({ projectId, workType: 'SYNTHETIC_ECHO', payload: { value: 'y' }, createdByType: 'SYSTEM', requiredScopes: [] });
    await getDb().run(
      "UPDATE work_items SET work_type = 'RESEARCH_VERIFY', state = 'SUCCEEDED', leased_at = ?, completed_at = ?, lease_expires_at = NULL WHERE id = ?",
      [leasedAt, new Date().toISOString(), real.id],
    );
    const after = await executionLifecycle(new Date(), 0);
    expect(after.queueWork.succeeded24h['RESEARCH_VERIFY']).toBe(1);
    expect(after.queueWork.succeeded24h['SYNTHETIC_ECHO']).toBeUndefined();
    expect(after.queueWork.probes24h).toBe(1);
    // A ready item that has waited is visible as waiting, whatever the completed-item medians say.
    // A worker holds a membership in this project, so the claim scan can hand its ready work out.
    const { createWorker } = await import('../server/repos/identity.ts');
    const { grantMembership } = await import('../server/repos/identity.ts');
    const worker = await createWorker({ name: `lifecycle-${Math.random().toString(36).slice(2, 8)}`, createdByType: 'SYSTEM', createdById: 'test' });
    await grantMembership({ projectId, principalType: 'WORKER', principalId: worker.id, role: 'MEMBER', scopes: [], grantedByType: 'SYSTEM', grantedById: 'test' });
    const waiting = await enqueueWork({ projectId, workType: 'SYNTHETIC_ECHO', payload: { value: 'z' }, createdByType: 'SYSTEM', requiredScopes: [] });
    await getDb().run('UPDATE work_items SET available_at = ? WHERE id = ?', [new Date(Date.now() - 90 * 60_000).toISOString(), waiting.id]);
    expect((await executionLifecycle(new Date(), 0)).queueWork.oldestReadyAgeMin).toBeGreaterThanOrEqual(89);
    // An older orphan no worker can be handed (its project has no worker member) does not set the backlog's age:
    // it is counted apart, under its own label.
    const { createProject } = await import('../server/repos/projects.ts');
    const orphanProject = (await createProject({ name: `Orphan ${Math.random().toString(36).slice(2, 8)}` })).id;
    const orphan = await enqueueWork({ projectId: orphanProject, workType: 'SYNTHETIC_ECHO', payload: { value: 'o' }, createdByType: 'SYSTEM', requiredScopes: [] });
    await getDb().run('UPDATE work_items SET available_at = ? WHERE id = ?', [new Date(Date.now() - 500 * 60_000).toISOString(), orphan.id]);
    // And one at its attempt ceiling in the member project: the claim scan would not hand it out either.
    const spent = await enqueueWork({ projectId, workType: 'SYNTHETIC_ECHO', payload: { value: 's' }, createdByType: 'SYSTEM', requiredScopes: [] });
    await getDb().run('UPDATE work_items SET available_at = ?, attempt_count = max_attempts WHERE id = ?', [new Date(Date.now() - 400 * 60_000).toISOString(), spent.id]);
    const aged = (await executionLifecycle(new Date(), 0)).queueWork;
    expect(aged.oldestReadyAgeMin).toBeGreaterThanOrEqual(89);
    expect(aged.oldestReadyAgeMin).toBeLessThan(150);
    expect(aged.unclaimableReady).toBeGreaterThanOrEqual(2);
    expect(aged.oldestUnclaimableAgeMin).toBeGreaterThanOrEqual(499);
    // What the report does not measure is named, never shown as zero; an unread count is null, not 0.
    expect(after.unmeasured.length).toBeGreaterThan(0);
    expect((await executionLifecycle(new Date())).routineWork.ready).toBeNull();
    expect(after.queueWork.executionMedianMin).not.toBeNull();
  });
});

describe('the planning continuation is read from rows, so every process sees it (§129)', () => {
  it('reports the last continue_planning check and the goals it reached this hour', async () => {
    const { noteCheck, flushChecks } = await import('../server/repos/failureMemory.ts');
    noteCheck({ kind: 'CHECKED', mechanismId: null, cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', checkId: 'TERMS_SOURCED', goalId: 'wst_row_reading', projectId: null, operation: 'continue_planning', workRef: null } as never);
    await flushChecks();
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.planningContinuationLastAt).not.toBeNull();
    expect(reading.supervision.planningContinuationsLastHour).toBeGreaterThanOrEqual(1);
  });
});

describe('an execution defect is investigated, resumed and verified closed (§129, assignment §5)', () => {
  it('verifies an open idle finding only after its work was resumed, and only once', async () => {
    await freshProject();
    const { watchIdle, IDLE_OPERATION } = await import('../server/services/engineering/watchdog.ts');
    const { reportFailure, noteExecutionResumed, executionFindingState } = await import('../server/services/failureMemory/guard.ts');
    await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: IDLE_OPERATION, message: 'test finding', classification: null });
    const count = async (kind: string) =>
      Number((await getDb().get<{ n: number | string }>('SELECT COUNT(*) AS n FROM failure_events WHERE operation = ? AND kind = ?', [IDLE_OPERATION, kind]))?.n ?? 0);
    expect(await count('INVESTIGATION')).toBe(1);
    // The condition reads cleared, but nothing resumed the work: the finding is not verified, it stays open.
    expect((await watchIdle({ continueWork: false })).idle).toBe(false);
    expect(await count('VERIFIED')).toBe(0);
    expect((await executionFindingState(IDLE_OPERATION)).open).toBe(true);
    // The continuation sends the work on: RESUMED, once per episode.
    expect(await noteExecutionResumed(IDLE_OPERATION, 'a guarded dispatch pass ran')).toBe(true);
    expect(await noteExecutionResumed(IDLE_OPERATION, 'a guarded dispatch pass ran')).toBe(false);
    expect(await count('RESUMED')).toBe(1);
    // Now the cleared reading verifies it — once.
    await watchIdle({ continueWork: false });
    expect(await count('VERIFIED')).toBe(1);
    await watchIdle({ continueWork: false });
    expect(await count('VERIFIED')).toBe(1);
    expect((await executionFindingState(IDLE_OPERATION)).open).toBe(false);
  });
});

describe('an execution defect its continuation does not clear is routed to repair (assignment §5)', () => {
  it('becomes an EXECUTION weakness when open past its bound or recurring, and not when it recovered', async () => {
    const { executionDefectWeaknesses, EXECUTION_OPEN_BOUND_MS } = await import('../server/domain/failureMemory.ts');
    const now = '2026-12-02T12:00:00.000Z';
    const ago = (ms: number) => new Date(Date.parse(now) - ms).toISOString();
    const base = { detail: 'd', occurrences: 1, firstAt: ago(3 * 3_600_000), resumedAt: null, closedAt: null, verifiedAt: null, episodesClosed: 0 };
    const out = executionDefectWeaknesses(
      [
        { ...base, operation: 'dispatch_tick_stuck', lastAt: ago(EXECUTION_OPEN_BOUND_MS + 60_000) },
        { ...base, operation: 'supervision_stale', lastAt: ago(5 * 60_000) },
        { ...base, operation: 'dispatch_idle_with_executable_work', lastAt: ago(2 * 3_600_000), closedAt: ago(3_600_000), episodesClosed: 1 },
        { ...base, operation: 'dispatch_tick_abandoned', occurrences: 4, lastAt: ago(2 * 3_600_000), closedAt: ago(3_600_000), episodesClosed: 3 },
      ],
      now,
    );
    expect(out.map((w) => w.key).sort()).toEqual(['EXECUTION:dispatch_tick_abandoned', 'EXECUTION:dispatch_tick_stuck']);
    expect(out.every((w) => w.metric === 'AUTO_RECOVERY_RATE' && w.mutationScope.length > 0)).toBe(true);
    // A goal-less finding the execution path does not own (a referee verdict, an operator run) raises nothing here.
    expect(executionDefectWeaknesses([{ ...base, operation: 'factory_release', lastAt: ago(2 * 3_600_000) }], now)).toEqual([]);
  });

  it('reads the rows, and a delivered repair resumes the work, is verified after its watch, or reopens on recurrence', async () => {
    await freshProject();
    const { executionInvestigations } = await import('../server/repos/failureMemory.ts');
    const { reportFailure, afterExecutionRepairDelivered, verifyExecutionRepairs, verifyExecutionFinding, executionFindingState, EXECUTION_REPAIR_WATCH_MS } = await import('../server/services/failureMemory/guard.ts');
    await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'RECOVERY', goalId: null, operation: 'dispatch_tick_failed', message: 'a tick threw', classification: null });
    const rows = await executionInvestigations(new Date(Date.now() - 3_600_000).toISOString());
    expect(rows.find((r) => r.operation === 'dispatch_tick_failed')?.occurrences).toBe(1);
    // Only the execution route's own operations are read: other goal-less findings have their own owners.
    await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: 'factory_release', message: 'referee REJECTED', classification: null });
    expect((await executionInvestigations(new Date(Date.now() - 3_600_000).toISOString())).map((r) => r.operation)).not.toContain('factory_release');
    const candidate = { id: 'imp_exec_test', weaknessKey: 'EXECUTION:dispatch_tick_failed', deliveredRef: 'pr:1', deliveredAt: new Date().toISOString() };
    expect((await afterExecutionRepairDelivered(candidate))?.resumed).toBe(true);
    expect((await afterExecutionRepairDelivered(candidate))?.resumed).toBe(false);
    // A delivered repair is not a resolution (release 03): the finding stays open, repaired and awaiting verification.
    const repaired = await executionFindingState('dispatch_tick_failed');
    expect(repaired.open).toBe(true);
    expect(repaired.repairedAt).not.toBeNull();
    expect(repaired.verifiedAt).toBeNull();
    // Inside the watch window nothing is decided; past it, silence alone verifies nothing — the operation never ran.
    expect((await verifyExecutionRepairs()).verified).toEqual([]);
    expect((await verifyExecutionRepairs(Date.now() + EXECUTION_REPAIR_WATCH_MS + 1)).verified).toEqual([]);
    expect((await executionFindingState('dispatch_tick_failed')).open).toBe(true);
    // The operation's own monitor sees the transition hold (a clean tick after the repair): now the finding closes,
    // and past its watch with no recurrence the repair is verified on that positive evidence.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await verifyExecutionFinding('dispatch_tick_failed', 'a dispatch tick settled cleanly')).toBe(true);
    expect((await executionFindingState('dispatch_tick_failed')).open).toBe(false);
    expect((await verifyExecutionRepairs(Date.now() + EXECUTION_REPAIR_WATCH_MS + 1)).verified).toEqual(['imp_exec_test']);
    // A second repair whose finding recurs is reopened.
    const again = { ...candidate, id: 'imp_exec_test2', weaknessKey: 'EXECUTION:dispatch_tick_stuck' };
    await afterExecutionRepairDelivered(again);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'RECOVERY', goalId: null, operation: 'dispatch_tick_stuck', message: 'stalled again', classification: null });
    expect((await verifyExecutionRepairs()).reopened).toEqual(['imp_exec_test2']);
  });
});

describe('supervision covers the planning continuation, not only dispatch and Russell (assignment §4)', () => {
  it('reads stale when a contracted live goal has had no continuation past its bound, and clear once one runs', async () => {
    const { project } = await freshProject();
    const { createWorkstream, recordWorkstreamEvent } = await import('../server/repos/register.ts');
    const g = await createWorkstream({ projectId: project.id, title: 'SYNTHETIC continuation supervision', intent: 'synthetic', purpose: 'CAPABILITY', createdByUserId: null });
    await recordWorkstreamEvent({ workstreamId: g.id, kind: 'PLANNING_CONTRACT', summary: 'synthetic contract', actorRef: 'test' });
    const { PLANNING_CONTINUATION_LAPSE_MS } = await import('../server/services/engineering/watchdog.ts');
    const { recordFailureEvent } = await import('../server/repos/failureMemory.ts');
    await getDb().run("DELETE FROM failure_events WHERE operation = 'continue_planning'");
    const stale = await executionLifecycle(new Date(), 0);
    expect(stale.supervision.stale).toBe(true);
    expect(stale.supervision.reason).toMatch(/no planning continuation since ever with \d+ contracted live goal/);
    const id = await recordFailureEvent({ kind: 'CHECKED', cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', goalId: g.id, operation: 'continue_planning' });
    await getDb().run('UPDATE failure_events SET last_at = ? WHERE id = ?', [new Date(Date.now() - PLANNING_CONTINUATION_LAPSE_MS - 60_000).toISOString(), id]);
    expect((await executionLifecycle(new Date(), 0)).supervision.reason).toMatch(/no planning continuation since/);
    await getDb().run('UPDATE failure_events SET last_at = ? WHERE id = ?', [new Date().toISOString(), id]);
    expect((await executionLifecycle(new Date(), 0)).supervision.reason).not.toMatch(/planning continuation/);
  });
});

describe('downstream consumption and recovery are measured in the execution report (assignment §7)', () => {
  it('counts consumed and stranded results from the consuming stage check, and recovery from failure memory', async () => {
    await freshProject();
    const { applyChecks, reportFailure, noteExecutionResumed } = await import('../server/services/failureMemory/guard.ts');
    const { checkAcceptedConsumed } = await import('../server/domain/failureMemory.ts');
    const { flushChecks } = await import('../server/repos/failureMemory.ts');
    const before = (await executionLifecycle(new Date(), 0)).consumption;
    await applyChecks({ cycle: 'RESEARCH', entryPoint: 'ACCEPTANCE', goalId: null, operation: 'verify_research' }, [
      checkAcceptedConsumed({ needId: 'need_a', acceptedClaims: 2, applied: true, unanswered: null }),
      checkAcceptedConsumed({ needId: 'need_b', acceptedClaims: 1, applied: false, unanswered: null, expectedField: 'price', opportunityId: 'opp_1' }),
      checkAcceptedConsumed({ needId: 'need_c', acceptedClaims: 0, applied: false, unanswered: null }),
    ]);
    await flushChecks();
    const after = await executionLifecycle(new Date(), 0);
    expect(after.consumption.checked - before.checked).toBe(3);
    expect(after.consumption.consumed - before.consumed).toBe(1);
    expect(after.consumption.stranded - before.stranded).toBe(1);
    expect(after.unmeasured.join(' ')).not.toMatch(/accepted-and-consumed throughput/);
    await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'RECOVERY', goalId: null, operation: 'dispatch_tick_failed', message: 'synthetic', classification: null });
    await noteExecutionResumed('dispatch_tick_failed', 'synthetic resume');
    const recovery = (await executionLifecycle(new Date(), 0)).recovery;
    expect(recovery.investigated).toBeGreaterThanOrEqual(1);
    expect(recovery.resumed).toBeGreaterThanOrEqual(1);
    expect(recovery.open).toContain('dispatch_tick_failed');
    // A close recorded under another cycle still closes the finding in the report, as it does in executionFindingState.
    const { recordFailureEvent } = await import('../server/repos/failureMemory.ts');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await recordFailureEvent({ kind: 'VERIFIED', cycle: 'SHARED', entryPoint: 'MONITORING', operation: 'dispatch_tick_failed', detail: 'closed elsewhere' });
    const closed = (await executionLifecycle(new Date(), 0)).recovery;
    expect(closed.open).not.toContain('dispatch_tick_failed');
    await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: 'operator:run', message: 'synthetic', classification: null });
    const named = (await executionLifecycle(new Date(), 0)).recovery;
    expect(named.open).not.toContain('operator:run');
    expect(named.ownedElsewhere).toContain('operator:run');
  });
});

describe('a Russell tick in progress is not read as stopped supervision (seventh evaluation)', () => {
  it('reads alive from the tick claim when the previous tick ended past the bound', async () => {
    await freshProject();
    const { claimCycle, getCycle } = await import('../server/repos/russellCycle.ts');
    await claimCycle({ owner: 'test-russell' });
    expect(await getCycle()).not.toBeNull();
    const ended = new Date(Date.now() - 40 * 60_000).toISOString();
    // The previous tick ended 40 min ago and the current one was claimed 40 min ago too: stopped.
    await getDb().run('UPDATE russell_cycle SET last_ran_at = ?, updated_at = ?', [ended, ended]);
    expect((await executionLifecycle(new Date(), 0)).supervision.reason).toMatch(/no Russell tick started or finished since/);
    // A tick claimed a minute ago is running: alive, though the last one to finish ended 40 min ago.
    await getDb().run('UPDATE russell_cycle SET updated_at = ?', [new Date(Date.now() - 60_000).toISOString()]);
    expect((await executionLifecycle(new Date(), 0)).supervision.reason).not.toMatch(/Russell/);
  });
});

describe('idle is read from the dispatcher’s own routing decision (EXECUTION:dispatch_idle_with_executable_work#3)', () => {
  it('reads a bin the router refuses as limited, not idle, and diagnoses an unchanged input once', async () => {
    const { createWorker, grantMembership } = await import('../server/repos/identity.ts');
    const { createAccount, createRoutine, bindRoutineWorker, setPolicy } = await import('../server/repos/fleet.ts');
    const { dispatchTick } = await import('../server/services/dispatch/loop.ts');
    const { resetNetworkBlockCache } = await import('../server/services/dispatch/candidates.ts');
    const { watchIdle, idleInputFingerprint, IDLE_OPERATION } = await import('../server/services/engineering/watchdog.ts');
    const { executionFindingState } = await import('../server/services/failureMemory/guard.ts');
    const account = await createAccount({ provider: 'anthropic', name: `idle-${Math.random().toString(36).slice(2, 8)}` });
    const worker = await createWorker({ name: `idle-worker-${Math.random().toString(36).slice(2, 8)}`, createdByType: 'SYSTEM', createdById: 'test' });
    await grantMembership({
      projectId,
      principalType: 'WORKER',
      principalId: worker.id,
      role: 'MEMBER',
      scopes: ['project:read', 'queue:claim', 'research:write'],
      grantedByType: 'SYSTEM',
      grantedById: 'test',
    });
    const routine = await createRoutine({
      accountId: account.id,
      routineRef: `trig_idle_${Math.random().toString(36).slice(2, 8)}`,
      name: 'idle-routine',
      tokenSecretName: 'IDLE_ROUTER_TEST_SECRET',
    });
    await bindRoutineWorker(routine.id, worker.id);
    await setPolicy({ scope: 'ACCOUNT', scopeId: account.id, target: 1, actor: 'test', reason: 'one slot' });
    process.env['IDLE_ROUTER_TEST_SECRET'] = 'not-a-real-token';
    const realFetch = globalThis.fetch;
    let fires = 0;
    resetNetworkBlockCache();
    globalThis.fetch = (async () => {
      fires += 1;
      return new Response(JSON.stringify({ claude_code_session_id: `cse_idle_${fires}` }), { status: 200 });
    }) as typeof globalThis.fetch;
    try {
      const manifest = {
        objective: 'Return the sha-256 of one value carried in this manifest.',
        why: 'a bounded proof',
        lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
        units: [{ key: 'echo', establishes: 'answered', input: 'nonce', transform: 'sha256', dependsOn: [] }],
        acceptableSources: [],
        excludedSources: [],
        evidence: ['one unit result'],
        outputs: ['the sha-256'],
        authorizedActions: ['submit the unit result', 'complete this bin'],
        prohibitedActions: ['anything with an external effect'],
        budgetUnits: 1,
        retry: { maxAttempts: 2, backoffSeconds: 30 },
      } as unknown as BinManifest;
      const make = async (title: string) =>
        (
          await createBin({
            projectId,
            kind: 'DETERMINISTIC_CHECK',
            title,
            objective: 'do the work',
            manifest,
            completionContract: 'DETERMINISTIC_UNITS_V1',
            createdByType: 'SYSTEM',
            createdById: 'test',
            ready: true,
            maxAttempts: 2,
          })
        ).id;
      // The account's one slot is taken by a fire in flight; the second bin's only surface is at its target.
      const firedBin = await make('first, fired');
      expect((await dispatchTick({ burst: 1, projectIds: [projectId] })).fired).toBe(1);
      const waiting = await make('second, behind the account target');
      const tick = await dispatchTick({ burst: 4, projectIds: [projectId] });
      expect(tick.fired).toBe(0);
      expect(tick.unrouted['ACCOUNT_TARGETS_REACHED']).toBe(1);
      // The production state: the dispatcher has deferred it for longer than its deferral is trusted.
      await getDb().run('UPDATE bin_dispatch SET created_at = ? WHERE bin_id = ?', [new Date(Date.now() - 3 * 60 * 60_000).toISOString(), waiting]);
      await getDb().run("DELETE FROM bin_events WHERE bin_id = ? AND event_type = 'DISPATCH_UNROUTED'", [waiting]);

      const limitedReading = await idleCounts();
      expect(limitedReading.executableBinIds).not.toContain(waiting);
      expect(limitedReading.limited?.['ACCOUNT_TARGETS_REACHED'] ?? 0).toBeGreaterThanOrEqual(1);
      // Repair F3: the refusal is evidence the reading carries, not a claim argued in a comment.
      expect(limitedReading.routing).toMatch(/Router: .*limited \d+ \(.*ACCOUNT_TARGETS_REACHED=\d+/);

      // A bin the router would route now is still executable work beside idle capacity.
      await setPolicy({ scope: 'ACCOUNT', scopeId: account.id, target: 5, actor: 'test', reason: 'room' });
      const routable = await idleCounts();
      expect(routable.executableBinIds).toContain(waiting);
      expect(routable.routing).toMatch(/Router: routable \d+ \(DETERMINISTIC_CHECK\//);

      // And an unchanged input is recorded once as an occurrence, then diagnosed rather than repeated. The first fire
      // was never answered, so past the no-show window it holds no slot and its bin is executable again too.
      await getDb().run("UPDATE bin_dispatch SET sent_at = ? WHERE bin_id = ? AND state = 'SENT'", [new Date(Date.now() - 20 * 60_000).toISOString(), firedBin]);
      await getDb().run("DELETE FROM engineering_interventions WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK'");
      await getDb().run('DELETE FROM failure_events WHERE operation = ?', [IDLE_OPERATION]);
      const investigations = async () =>
        Number((await getDb().get<{ n: number | string }>("SELECT COALESCE(SUM(occurrences), 0) AS n FROM failure_events WHERE operation = ? AND kind = 'INVESTIGATION'", [IDLE_OPERATION]))?.n ?? 0);
      const first = await watchIdle({ continueWork: false });
      expect(first.idle).toBe(true);
      {
        const beforeRepeat = await investigations();
        await getDb().run("UPDATE engineering_interventions SET created_at = ? WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK'", [
          new Date(Date.now() - 60 * 60_000).toISOString(),
        ]);
        const second = await watchIdle({ continueWork: false });
        expect(second.intervened).toBe(true);
        const rows = await getDb().all<{ task_ref: string; attempted_action: string }>(
          "SELECT task_ref, attempted_action FROM engineering_interventions WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK' ORDER BY created_at ASC",
        );
        expect(rows).toHaveLength(2);
        expect(rows[0]!.task_ref).toBe(idleInputFingerprint(first));
        expect(rows[1]!.task_ref).toBe(rows[0]!.task_ref);
        // Every row names what the router said, so the stranding path is read from production rows.
        expect(rows[0]!.attempted_action).toMatch(/Router: routable \d+ \(DETERMINISTIC_CHECK\//);
        // The router would route these bins and the continuation fired none: a stranding between routing and claiming,
        // reported for repair once — never only re-recorded as a diagnosis.
        expect(rows[1]!.attempted_action).toMatch(/Router: routable .* Unchanged input since the last reading: routed but not fired; first blocked transition: dispatch /);
        expect(await investigations()).toBeGreaterThan(beforeRepeat);
      }
      {
        // A further repeat of the same input is not reported again, but its continuation still runs: when that tick
        // sends the work on, the finding records RESUMED, so the next clear reading can verify it closed.
        const before = await executionFindingState(IDLE_OPERATION);
        expect(before.open).toBe(true);
        expect(before.resumedAt).toBeNull();
        const reported = await investigations();
        await getDb().run("UPDATE engineering_interventions SET created_at = ? WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK'", [
          new Date(Date.now() - 60 * 60_000).toISOString(),
        ]);
        // Repair F1: the free-lane coverage monitor and the improvement activation recovery write the same kind, with
        // no input fingerprint, on their own windows. When one of them is the newest row (outside this watchdog's
        // window), the unchanged input is still a repeat — never reported to failure memory again as a fresh failure.
        const { recordIntervention } = await import('../server/repos/engineering.ts');
        for (const actorId of ['free-lane:coverage', 'improvement:activation']) {
          await recordIntervention({
            kind: 'IDLE_WITH_EXECUTABLE_WORK',
            rule: 'RULE_9_KEEP_CAPACITY_FED',
            attemptedAction: `another writer (${actorId})`,
            replacementAction: 'its own pass',
            actorType: 'BRAIN',
            actorId,
          });
        }
        await getDb().run(
          "UPDATE engineering_interventions SET created_at = ? WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK' AND actor_id IN ('free-lane:coverage', 'improvement:activation')",
          [new Date(Date.now() - 30 * 60_000).toISOString()],
        );
        const third = await watchIdle();
        expect(third.intervened).toBe(true);
        expect(third.fired).toBeGreaterThan(0);
        const latest = await getDb().get<{ attempted_action: string }>(
          "SELECT attempted_action FROM engineering_interventions WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK' ORDER BY created_at DESC LIMIT 1",
        );
        expect(latest?.attempted_action).toMatch(/Unchanged input since the last reading/);
        expect(await investigations()).toBe(reported);
        const after = await executionFindingState(IDLE_OPERATION);
        expect(after.resumedAt).not.toBeNull();
        expect(after.resumedAt! >= after.investigatedAt!).toBe(true);
      }
    } finally {
      globalThis.fetch = realFetch;
      delete process.env['IDLE_ROUTER_TEST_SECRET'];
      resetNetworkBlockCache();
    }
  });
});
