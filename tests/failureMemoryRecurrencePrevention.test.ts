/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:067b275f5585ed4b — known failure mechanisms recurred without the shared failure
 * memory noticing that a repair had not held.
 *
 * A goal's failure reaches the memory by two doors (`server/services/failureMemory/guard.ts`): a deterministic check
 * at an entry point (`applyChecks`, rows carrying `check_id`) and the reactive path (`reportFailure`, an INVESTIGATION
 * row carrying `failure_code` and no `check_id`) — the door a FREE_LANE_FAILURE, a PACKET_STALL or a CAPABILITY_BROKEN
 * comes through. `verifyRepairs` judged a delivered repair by the first door only, so a failure that came back through
 * the second was invisible to it: the repair was either left open forever, or VERIFIED on a check that passed on some
 * other input while the same failure kept recurring on the goal. A recurrence must reopen the repair, through the one
 * mechanism, whichever door it came through.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { noteCheck, recordFailureEvent } from '../server/repos/failureMemory.ts';
import { reportFailure, verifyRepairs } from '../server/services/failureMemory/guard.ts';

const GOAL = 'wst_recurrence_goal';
const CODE = 'PACKET_STALL';

async function repaired(workRef: string): Promise<void> {
  await recordFailureEvent({ kind: 'REPAIRED', cycle: 'SHARED', entryPoint: 'RECOVERY', goalId: GOAL, mechanismId: null, failureCode: CODE, workRef, detail: 'engineering delivered a repair' });
  // The repair landed a minute ago; everything below happens after it.
  const earlier = new Date(Date.now() - 60_000).toISOString();
  await getDb().run(`UPDATE failure_events SET first_at = ?, last_at = ?, created_at = ? WHERE kind = 'REPAIRED' AND work_ref = ?`, [earlier, earlier, earlier, workRef]);
}

function checkPassed(): void {
  const base = { mechanismId: 'M-WORK-WITHOUT-ROUTE', cycle: 'RESEARCH' as const, entryPoint: 'ASSIGNMENT' as const, checkId: CODE, goalId: GOAL, operation: 'research_pass' };
  noteCheck({ ...base, kind: 'CHECKED' });
  noteCheck({ ...base, kind: 'ALLOWED' });
}

async function recurredReactively(): Promise<void> {
  const inv = await reportFailure({ cycle: 'RESEARCH', entryPoint: 'ASSIGNMENT', goalId: GOAL, operation: 'research_pass', message: 'the packet stalled again with no worker', failureCode: CODE, classification: 'BROKEN_SOFTWARE_OR_HANDOFF' });
  expect(inv).not.toBeNull();
}

async function kindsFor(workRef: string): Promise<string[]> {
  const rows = await getDb().all<{ kind: string }>(`SELECT kind FROM failure_events WHERE work_ref = ? ORDER BY last_at`, [workRef]);
  return rows.map((r) => r.kind);
}

beforeEach(async () => {
  await freshProject();
});

afterAll(async () => {
  await teardown();
});

describe('a repaired failure that recurs through the reactive path', () => {
  it('is reopened, not verified, even when the check of the same code passed on another input', async () => {
    await repaired('imc_mixed');
    checkPassed();
    await recurredReactively();
    const out = await verifyRepairs();
    expect(out.verified).not.toContain('imc_mixed');
    expect(out.reopened).toContain('imc_mixed');
    expect(await kindsFor('imc_mixed')).toEqual(['REPAIRED', 'REOPENED']);
  });

  it('is reopened when nothing but the reactive path ever saw it', async () => {
    await repaired('imc_reactive');
    await recurredReactively();
    const out = await verifyRepairs();
    expect(out.reopened).toContain('imc_reactive');
    expect(await kindsFor('imc_reactive')).toEqual(['REPAIRED', 'REOPENED']);
  });

  it('still verifies a repair whose check passes and whose failure did not come back', async () => {
    await repaired('imc_held');
    checkPassed();
    const out = await verifyRepairs();
    expect(out.verified).toContain('imc_held');
    expect(out.reopened).toEqual([]);
    expect(await kindsFor('imc_held')).toEqual(['REPAIRED', 'VERIFIED']);
  });

  it('is judged once: a second pass writes nothing more', async () => {
    await repaired('imc_once');
    await recurredReactively();
    await verifyRepairs();
    const again = await verifyRepairs();
    expect(again.reopened).toEqual([]);
    expect(await kindsFor('imc_once')).toEqual(['REPAIRED', 'REOPENED']);
  });
});
