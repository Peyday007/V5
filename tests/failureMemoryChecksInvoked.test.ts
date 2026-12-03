/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:40f37b94da145ed0 — "checks not invoked and repairs not reaching consumers";
 * recorded reason "R15 shows research work lost to lease expiry".
 *
 * The planning cycle's MONITORING entry point (`planningMonitoring`, server/services/failureMemory/cycles.ts) runs
 * M-LOST-HANDOFF's DEPENDENCY_STILL_LIVE over every action waiting on a work item. It is throttled per process
 * (MONITOR_RECHECK_MS) so unchanged rows are not re-read on every verdict. The throttle was keyed on the goal and the
 * continuation's status alone, so when the work an action waits on ended (a lease that expired out of attempts, a
 * cancellation) — or a repair pointed the action at new work — the next pass inside the window skipped the check, and
 * the lost handoff was neither CHECKED nor DETECTED by the pass that saw it. A changed dependency is re-checked at once,
 * exactly as a changed contract already is for the terms check; unchanged rows stay throttled. Running on every changed
 * dependency exposed a false detection the throttle had hidden: a research attempt is carried as a WORK_ITEM dependency
 * whose ref is a research candidate, which no queue row matches. It is judged by the research the candidate stands for
 * (its latest mission), so live research is never lost work and research lost to lease expiry behind it (R15) is.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { launchMission, transitionMission } from '../server/repos/russellMissions.ts';
import { flushChecks } from '../server/repos/failureMemory.ts';
import { MONITOR_RECHECK_MS, planningMonitoring, resetFailureMemoryThrottles } from '../server/services/failureMemory/cycles.ts';

let projectId = '';
const goalId = 'wst_checks_invoked_goal';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  resetFailureMemoryThrottles();
});

async function item(): Promise<string> {
  const w = await enqueueWork({ projectId, workType: 'RESEARCH_AUDIT', payload: {}, createdByType: 'SYSTEM', requiredScopes: ['queue:claim'] });
  return w.id;
}

const waitingOn = (ref: string) => ({ status: 'WAITING', actions: [{ key: 'research-price', kind: 'RESEARCH', state: 'WAITING', dependency: { kind: 'WORK_ITEM', ref } }] });

async function liveness(): Promise<{ kind: string; detail: string | null; occurrences: number }[]> {
  await flushChecks();
  return getDb().all<{ kind: string; detail: string | null; occurrences: number }>(
    `SELECT kind, detail, occurrences FROM failure_events WHERE check_id = 'DEPENDENCY_STILL_LIVE' AND goal_id = ? ORDER BY created_at`,
    [goalId],
  );
}
/** How many times the check was invoked: CHECKED rows aggregate their occurrences. */
const invocations = async () => (await liveness()).filter((e) => e.kind === 'CHECKED').reduce((n, e) => n + Number(e.occurrences), 0);

describe('DEPENDENCY_STILL_LIVE is invoked by the pass that sees a changed dependency', () => {
  it('detects work lost to lease expiry inside the throttle window, on the very next pass', async () => {
    const ref = await item();
    const t0 = Date.now();
    await planningMonitoring(goalId, projectId, waitingOn(ref), t0);
    expect((await liveness()).filter((e) => e.kind === 'DETECTED')).toEqual([]);

    // The lease expired out of attempts: the work the action waits on is gone (R15).
    await getDb().run(`UPDATE work_items SET state = 'FAILED' WHERE id = ?`, [ref]);
    await planningMonitoring(goalId, projectId, waitingOn(ref), t0 + 60_000);
    const detected = (await liveness()).filter((e) => e.kind === 'DETECTED');
    expect(detected).toHaveLength(1);
    expect(detected[0]!.detail).toContain(ref);
  }, 60_000);

  it('checks a repaired dependency (the action now waits on new work) at once', async () => {
    const gone = await item();
    await getDb().run(`UPDATE work_items SET state = 'CANCELLED' WHERE id = ?`, [gone]);
    const t0 = Date.now();
    await planningMonitoring(goalId, projectId, waitingOn(gone), t0);
    expect((await liveness()).filter((e) => e.kind === 'DETECTED')).toHaveLength(1);

    const repaired = await item();
    const before = await invocations();
    await planningMonitoring(goalId, projectId, waitingOn(repaired), t0 + 30_000);
    expect(await invocations()).toBe(before + 1);
  }, 60_000);

  it('still throttles a pass over unchanged rows', async () => {
    const ref = await item();
    const t0 = Date.now();
    await planningMonitoring(goalId, projectId, waitingOn(ref), t0);
    expect(await invocations()).toBe(1);
    await planningMonitoring(goalId, projectId, waitingOn(ref), t0 + 60_000);
    expect(await invocations()).toBe(1);
    await planningMonitoring(goalId, projectId, waitingOn(ref), t0 + MONITOR_RECHECK_MS + 1);
    expect(await invocations()).toBe(2);
  }, 60_000);

  /** A research attempt as `planningContinuationOf` carries it: a WORK_ITEM dependency on its research candidate. */
  const researching = (candidateId: string) => ({ status: 'WAITING', actions: [{ key: 'research:cnd_x:1', kind: 'RESEARCH', state: 'IN_PROGRESS', dependency: { kind: 'WORK_ITEM', ref: candidateId } }] });

  async function researchUnderWay(): Promise<{ candidateId: string; missionId: string }> {
    const candidate = await createCandidate({ projectId, title: 'price of the input', statement: `what the input costs ${Math.random()}` });
    const { mission } = await launchMission({ projectId, visibility: 'SHARED', objective: 'price the input', whyNow: 'planning session', idempotencyKey: `checks-invoked:${candidate.id}`, candidateId: candidate.id });
    expect(await transitionMission({ missionId: mission.id, from: 'PLANNED', to: 'RUNNING' })).toBe(true);
    return { candidateId: candidate.id, missionId: mission.id };
  }

  it('never reads live research behind a candidate ref (not a queue row) as lost work', async () => {
    const { candidateId } = await researchUnderWay();
    await planningMonitoring(goalId, projectId, researching(candidateId), Date.now());
    const rows = await liveness();
    expect(rows.filter((e) => e.kind === 'DETECTED')).toEqual([]);
    expect(rows.filter((e) => e.kind === 'ALLOWED').length).toBe(1);
  }, 60_000);

  it('detects research lost to lease expiry behind a candidate ref on the very next pass (R15)', async () => {
    const { candidateId, missionId } = await researchUnderWay();
    const t0 = Date.now();
    await planningMonitoring(goalId, projectId, researching(candidateId), t0);
    expect((await liveness()).filter((e) => e.kind === 'DETECTED')).toEqual([]);

    // The mission's work ran out of attempts and the mission failed: the research the action waits on is gone.
    expect(await transitionMission({ missionId, from: 'RUNNING', to: 'FAILED', terminalReason: 'lease expired out of attempts' })).toBe(true);
    await planningMonitoring(goalId, projectId, researching(candidateId), t0 + 60_000);
    const detected = (await liveness()).filter((e) => e.kind === 'DETECTED');
    expect(detected).toHaveLength(1);
    expect(detected[0]!.detail).toContain(`${candidateId} (FAILED)`);
  }, 60_000);

  it('detects a candidate ref that resolves to no research at all', async () => {
    await planningMonitoring(goalId, projectId, researching('rcn_0123456789abcdef0123'), Date.now());
    const detected = (await liveness()).filter((e) => e.kind === 'DETECTED');
    expect(detected).toHaveLength(1);
    expect(detected[0]!.detail).toContain('rcn_0123456789abcdef0123 (missing)');
  }, 60_000);
});
