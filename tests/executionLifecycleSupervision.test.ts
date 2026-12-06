/**
 * EXECUTION:supervision_stale, recorded 26 times on unchanged input (2026-12-06): "no planning continuation since
 * … with 4 contracted live goal(s)" while the goal-plan pass was continuing those goals every five minutes.
 *
 * The watchdog read the continuation only from `continue_planning` failure-memory rows. A continuation writes one only
 * through its checks: the ASSIGNMENT terms check, re-run once per TERMS_RECHECK_MS (60 min), and MONITORING, reached
 * only by a goal past its stop point. A contracted goal still constructing leaves at most one row an hour — older
 * than PLANNING_CONTINUATION_LAPSE_MS (45 min) for a quarter of every hour — so a running continuation read as
 * stopped supervision. A pass this process ran is now read too; a continuation that truly stopped still reads stale.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ran = vi.hoisted(() => ({ passes: [] as Array<{ goalId: string; at: string }> }));

vi.mock('../server/services/goals/plan.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/goals/plan.ts')>();
  // The goal-plan pass's own record of the continuations it ran (`planningContinuationsRan`), set by each case.
  return { ...actual, planningContinuationsRan: () => ran.passes };
});

import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { TERMS_RECHECK_MS } from '../server/services/failureMemory/cycles.ts';
import { executionLifecycle, PLANNING_CONTINUATION_LAPSE_MS } from '../server/services/engineering/watchdog.ts';

let goalId = '';

beforeEach(async () => {
  const { project } = await freshProject();
  ran.passes = [];
  const { createWorkstream, recordWorkstreamEvent } = await import('../server/repos/register.ts');
  const g = await createWorkstream({ projectId: project.id, title: 'SYNTHETIC constructing goal', intent: 'synthetic', purpose: 'CAPABILITY', createdByUserId: null });
  await recordWorkstreamEvent({ workstreamId: g.id, kind: 'PLANNING_CONTRACT', summary: 'synthetic contract', actorRef: 'test' });
  goalId = g.id;
  await getDb().run("DELETE FROM failure_events WHERE operation = 'continue_planning'");
});

/** The hourly terms check's row, as the only `continue_planning` row a constructing goal leaves. */
async function termsRowAgo(ms: number): Promise<void> {
  const { recordFailureEvent } = await import('../server/repos/failureMemory.ts');
  const id = await recordFailureEvent({ kind: 'CHECKED', cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', checkId: 'TERMS_SOURCED', goalId, operation: 'continue_planning' } as never);
  await getDb().run('UPDATE failure_events SET last_at = ? WHERE id = ?', [new Date(Date.now() - ms).toISOString(), id]);
}

describe('a running planning continuation is not read as stopped supervision (EXECUTION:supervision_stale)', () => {
  it('the terms check that writes the row re-runs less often than the lapse bound: rows alone cannot carry liveness', () => {
    expect(TERMS_RECHECK_MS).toBeGreaterThan(PLANNING_CONTINUATION_LAPSE_MS);
  });

  it('reads alive when the continuation ran in this process minutes ago, though its last row is past the bound', async () => {
    await termsRowAgo(PLANNING_CONTINUATION_LAPSE_MS + 5 * 60_000);
    ran.passes = [{ goalId, at: new Date(Date.now() - 4 * 60_000).toISOString() }];
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.reason).not.toMatch(/planning continuation/);
    expect(reading.supervision.planningContinuationLastAt).toBe(ran.passes[0]!.at);
    expect(reading.supervision.planningContinuationsLastHour).toBeGreaterThanOrEqual(1);
  });

  it('still reads stale when the continuation truly stopped: no recent row and no recent pass', async () => {
    await termsRowAgo(PLANNING_CONTINUATION_LAPSE_MS + 5 * 60_000);
    ran.passes = [{ goalId, at: new Date(Date.now() - PLANNING_CONTINUATION_LAPSE_MS - 60_000).toISOString() }];
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.stale).toBe(true);
    expect(reading.supervision.reason).toMatch(/no planning continuation since .+ with \d+ contracted live goal/);
  });

  it('still reads stale with no row and no pass at all', async () => {
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.stale).toBe(true);
    expect(reading.supervision.reason).toMatch(/no planning continuation since ever with \d+ contracted live goal/);
  });

  it('still reads alive from a fresh row when this process ran nothing (another process, or before a restart)', async () => {
    await termsRowAgo(60_000);
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.reason).not.toMatch(/planning continuation/);
  });
});

/*
 * The other recorded reason of the same finding, "no dispatch liveness since 2026-12-02T17:26:10.877Z; this instance's
 * dispatch liveness stopped at 2026-12-02T17:26:10.877Z" (31 occurrences, 07:31 → 17:43Z, none since). Investigated:
 * not a watchdog defect. `runtime_liveness` is stamped by every dispatch tick, so the reading reports exactly what the
 * dispatcher did. That day's ticks were stuck (repaired in dispatch/loop.ts). These cases pin the reading as truthful
 * in both directions, so a later "fix" that silences a real stall, or one that reports a live dispatcher stale, fails.
 */
describe('dispatch liveness reads what the dispatcher stamped (EXECUTION:supervision_stale, 2026-12-02 history)', () => {
  async function stampAgo(instanceId: string, ms: number): Promise<string> {
    const at = new Date(Date.now() - ms).toISOString();
    await getDb().run('DELETE FROM runtime_liveness WHERE instance_id = ?', [instanceId]);
    await getDb().run('INSERT INTO runtime_liveness (instance_id, started_at, alive_at, readings) VALUES (?, ?, ?, ?)', [instanceId, at, at, null]);
    return at;
  }

  beforeEach(async () => {
    await getDb().run('DELETE FROM runtime_liveness');
  });

  it('reads alive when this instance stamped liveness within the bound', async () => {
    const { INSTANCE_ID } = await import('../server/services/infra/incidents.ts');
    await stampAgo(INSTANCE_ID, 30_000);
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.reason).not.toMatch(/dispatch liveness/);
  });

  it('reproduces the recorded 2026-12-02 reading when every tick stopped stamping: a true stall, reported as one', async () => {
    const { INSTANCE_ID } = await import('../server/services/infra/incidents.ts');
    const at = await stampAgo(INSTANCE_ID, 17 * 60_000);
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.stale).toBe(true);
    expect(reading.supervision.reason).toContain(`no dispatch liveness since ${at}`);
    expect(reading.supervision.reason).toContain(`this instance's dispatch liveness stopped at ${at}`);
  });

  it('a healthy second instance does not hide this instance stalling', async () => {
    const { INSTANCE_ID } = await import('../server/services/infra/incidents.ts');
    const at = await stampAgo(INSTANCE_ID, 17 * 60_000);
    await stampAgo('proc_other_instance', 30_000);
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.reason).not.toMatch(/no dispatch liveness since/);
    expect(reading.supervision.reason).toContain(`this instance's dispatch liveness stopped at ${at}`);
  });
});
