/**
 * EXECUTION:supervision_stale — "no planning continuation since … with N contracted live goal(s)" — recurred 147 times
 * on unchanged input, and every episode cleared by itself. The watchdog read the continuation's liveness from
 * `failure_events` rows under operation `continue_planning`, which are a side effect of the pass: `noteCheck` holds a
 * check's counts in memory and writes them only when a later check arrives a minute after the previous flush. A
 * continuation that had run read as lapsed while its evidence sat unflushed, and the next flush "recovered" it.
 *
 * The reading now measures the continuation's own last success: it is never behind this process's own buffer, and
 * the goal's PLANNING_CONTINUATION record counts. A continuation with no evidence inside the bound is still stale.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { executionLifecycle, PLANNING_CONTINUATION_LAPSE_MS } from '../server/services/engineering/watchdog.ts';
import { flushChecks, heldCheckCount, noteCheck } from '../server/repos/failureMemory.ts';
import { createWorkstream, recordWorkstreamEvent } from '../server/repos/register.ts';

const LAPSED = /no planning continuation since/;

async function contractedGoal(): Promise<string> {
  const { project } = await freshProject();
  const g = await createWorkstream({ projectId: project.id, title: 'SYNTHETIC continuation liveness', intent: 'synthetic', purpose: 'CAPABILITY', createdByUserId: null });
  await recordWorkstreamEvent({ workstreamId: g.id, kind: 'PLANNING_CONTRACT', summary: 'synthetic contract', actorRef: 'test' });
  await getDb().run("DELETE FROM failure_events WHERE operation = 'continue_planning'");
  return g.id;
}

beforeEach(async () => {
  await flushChecks();
});

describe('supervision reads the planning continuation it ran, not the flush of its side effect', () => {
  it('a continuation whose continue_planning checks are still held in memory is not reported stopped', async () => {
    const goalId = await contractedGoal();
    // The pass ran its ASSIGNMENT check just after a flush: the count is held, exactly as production left it.
    await flushChecks();
    noteCheck({ kind: 'CHECKED', cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', checkId: 'CONTRACT_TERMS_SOURCED', goalId, operation: 'continue_planning' });
    expect(heldCheckCount()).toBeGreaterThan(0);
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.reason).not.toMatch(LAPSED);
    expect(reading.supervision.planningContinuationLastAt).not.toBeNull();
  });

  it("a continuation recorded only as the goal's own PLANNING_CONTINUATION event is not reported stopped", async () => {
    const goalId = await contractedGoal();
    await recordWorkstreamEvent({ workstreamId: goalId, kind: 'PLANNING_CONTINUATION', summary: 'Planning WAITING: synthetic', detail: { phase: 'STATE', status: 'WAITING' }, actorRef: 'brain:session-planning' });
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.reason).not.toMatch(LAPSED);
  });

  it('a contracted live goal with no continuation evidence inside the bound is still stale, with the same reason', async () => {
    const goalId = await contractedGoal();
    const old = new Date(Date.now() - PLANNING_CONTINUATION_LAPSE_MS - 60_000).toISOString();
    await recordWorkstreamEvent({ workstreamId: goalId, kind: 'PLANNING_CONTINUATION', summary: 'Planning WAITING: synthetic', detail: { phase: 'STATE', status: 'WAITING' }, actorRef: 'brain:session-planning' });
    await getDb().run("UPDATE workstream_events SET created_at = ? WHERE workstream_id = ? AND kind = 'PLANNING_CONTINUATION'", [old, goalId]);
    const { recordFailureEvent } = await import('../server/repos/failureMemory.ts');
    const id = await recordFailureEvent({ kind: 'CHECKED', cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', goalId, operation: 'continue_planning' });
    await getDb().run('UPDATE failure_events SET last_at = ? WHERE id = ?', [old, id]);
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.stale).toBe(true);
    expect(reading.supervision.reason).toMatch(/no planning continuation since \S+ with \d+ contracted live goal\(s\)/);
  });

  it('a continuation that threw is not a success: its RECOVERY record does not clear a lapse', async () => {
    const goalId = await contractedGoal();
    // Exactly what goals/plan.ts continueSessionPlanning records when continuePlanning throws.
    const { reportFailure } = await import('../server/services/failureMemory/guard.ts');
    await reportFailure({ cycle: 'PLANNING', entryPoint: 'RECOVERY', goalId, operation: 'continue_planning', message: 'synthetic: continuation threw' });
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.stale).toBe(true);
    expect(reading.supervision.reason).toMatch(LAPSED);
  });
});
