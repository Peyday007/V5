/**
 * EXECUTION:supervision_stale — "no planning continuation since … with N contracted live goal(s)" — recurred 147 times
 * on unchanged input, and every episode cleared by itself. The watchdog read the continuation's liveness from
 * `failure_events` rows under operation `continue_planning`, which are a side effect of the pass: `noteCheck` holds a
 * check's counts in memory and writes them only when a later check arrives a minute after the previous flush. A
 * continuation that had run read as lapsed while its evidence sat unflushed, and the next flush "recovered" it.
 *
 * The reading now measures the continuation's own last success: it is never behind this process's own buffer, and
 * the goal's PLANNING_CONTINUATION record counts. A continuation with no evidence inside the bound is still stale.
 *
 * Repair F3: every source is read for contracted live goals only (an uncontracted goal's pass is not evidence), a
 * failed pass's RECOVERY rows are not a pass that ran, and a contracted goal whose session is still constructing
 * leaves its MONITORING checks in the database on return — the cross-process record, since its STATE event is written
 * only on a change and was the only per-pass trace that path left besides the hourly terms check.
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

  it("an uncontracted goal's continuation does not stand in for a contracted goal's", async () => {
    const goalId = await contractedGoal();
    const old = new Date(Date.now() - PLANNING_CONTINUATION_LAPSE_MS - 60_000).toISOString();
    const { recordFailureEvent } = await import('../server/repos/failureMemory.ts');
    const id = await recordFailureEvent({ kind: 'CHECKED', cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', goalId, operation: 'continue_planning' });
    await getDb().run('UPDATE failure_events SET last_at = ? WHERE id = ?', [old, id]);
    // A live starter goal no session contracted continues now: its rows and its event are fresh.
    const projectId = (await getDb().get<{ project_id: string }>('SELECT project_id FROM workstreams WHERE id = ?', [goalId]))!.project_id;
    const starter = await createWorkstream({ projectId, title: 'SYNTHETIC uncontracted goal', intent: 'synthetic', purpose: 'CAPABILITY', createdByUserId: null });
    await recordFailureEvent({ kind: 'CHECKED', cycle: 'PLANNING', entryPoint: 'MONITORING', goalId: starter.id, operation: 'continue_planning' });
    await recordWorkstreamEvent({ workstreamId: starter.id, kind: 'PLANNING_CONTINUATION', summary: 'Planning ACTIVE: synthetic', detail: { phase: 'STATE', status: 'ACTIVE' }, actorRef: 'brain:session-planning' });
    await getDb().run("UPDATE workstream_events SET created_at = ? WHERE kind = 'PLANNING_CONTINUATION' AND workstream_id <> ?", [old, starter.id]);
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.stale).toBe(true);
    expect(reading.supervision.reason).toMatch(/no planning continuation since \S+ with \d+ contracted live goal\(s\)/);
  });

  it('a continuation that failed is not read as one that ran', async () => {
    const goalId = await contractedGoal();
    await getDb().run("UPDATE workstream_events SET created_at = ? WHERE kind = 'PLANNING_CONTINUATION'", [new Date(Date.now() - PLANNING_CONTINUATION_LAPSE_MS - 60_000).toISOString()]);
    const { recordFailureEvent } = await import('../server/repos/failureMemory.ts');
    // What `reportFailure` leaves for a continuation that threw: its RECOVERY investigation and transition check.
    await recordFailureEvent({ kind: 'INVESTIGATION', cycle: 'PLANNING', entryPoint: 'RECOVERY', goalId, operation: 'continue_planning' });
    await recordFailureEvent({ kind: 'CHECKED', cycle: 'PLANNING', entryPoint: 'RECOVERY', checkId: 'FIRST_BLOCKED_TRANSITION', goalId, operation: 'continue_planning' });
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.reason).toMatch(LAPSED);
  });

  it('a contracted goal whose session is still constructing leaves its pass in the database when the pass returns', async () => {
    const goalId = await contractedGoal();
    // A revision submitted, no review dispatched yet: no stop point, so the pass returns early.
    await recordWorkstreamEvent({ workstreamId: goalId, kind: 'PLANNING_REVISION', summary: 'synthetic revision', detail: { revision: { revisionId: 'rev_synthetic', goalId, stance: 'EXECUTABLE', author: { kind: 'APP_SESSION', id: 'synthetic-author' }, strategy: { title: 't', opportunityIds: [], why: 't' }, alternatives: [], chain: [], excluded: [] } }, actorRef: 'test' });
    const { continuePlanning, planningContinuation } = await import('../server/services/planning/sessionPlanning.ts');
    const c = await planningContinuation(goalId);
    expect(c.facts.revisionId).toBe('rev_synthetic');
    expect(c.facts.stopPoint).toBeNull();
    await getDb().run("DELETE FROM failure_events WHERE operation = 'continue_planning'");
    await continuePlanning(goalId);
    // Read from the rows, as another process reads them: nothing of the pass is left only in this process's buffer.
    const rows = await getDb().all<{ entry_point: string }>("SELECT entry_point FROM failure_events WHERE goal_id = ? AND operation = 'continue_planning' AND entry_point = 'MONITORING'", [goalId]);
    expect(rows.length).toBeGreaterThan(0);
  }, 60_000);
});
