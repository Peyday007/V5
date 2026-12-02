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
    const waiting = await enqueueWork({ projectId, workType: 'SYNTHETIC_ECHO', payload: { value: 'z' }, createdByType: 'SYSTEM', requiredScopes: [] });
    await getDb().run('UPDATE work_items SET available_at = ? WHERE id = ?', [new Date(Date.now() - 90 * 60_000).toISOString(), waiting.id]);
    expect((await executionLifecycle(new Date(), 0)).queueWork.oldestReadyAgeMin).toBeGreaterThanOrEqual(89);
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

describe('an execution defect is verified closed by the watchdog that found it (§129, assignment §5)', () => {
  it('records VERIFIED for an open idle finding once the condition clears, and only once', async () => {
    await freshProject();
    const { watchIdle, IDLE_OPERATION } = await import('../server/services/engineering/watchdog.ts');
    const { reportFailure } = await import('../server/services/failureMemory/guard.ts');
    await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: IDLE_OPERATION, message: 'test finding', classification: null });
    const count = async (kind: string) =>
      Number((await getDb().get<{ n: number | string }>('SELECT COUNT(*) AS n FROM failure_events WHERE operation = ? AND kind = ?', [IDLE_OPERATION, kind]))?.n ?? 0);
    expect(await count('INVESTIGATION')).toBe(1);
    // Nothing executable now: the watchdog reads the condition cleared and closes the finding.
    const reading = await watchIdle({ continueWork: false });
    expect(reading.idle).toBe(false);
    expect(await count('VERIFIED')).toBe(1);
    await watchIdle({ continueWork: false });
    expect(await count('VERIFIED')).toBe(1);
  });
});
