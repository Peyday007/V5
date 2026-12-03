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
import { noteCheck, openInvestigations, recordFailureEvent } from '../server/repos/failureMemory.ts';
import { afterRepairDelivered, applyChecks, reportFailure, verifyRepairs } from '../server/services/failureMemory/guard.ts';
import { failureMemoryWeaknesses, type Cycle } from '../server/domain/failureMemory.ts';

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

async function reopenedDetail(workRef: string): Promise<string> {
  const row = await getDb().get<{ detail: string | null }>(`SELECT detail FROM failure_events WHERE kind = 'REOPENED' AND work_ref = ?`, [workRef]);
  return row?.detail ?? '';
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

  it('names the door it came through: a reactive recurrence is not attributed to the check', async () => {
    await repaired('imc_door');
    await recurredReactively();
    await verifyRepairs();
    const detail = await reopenedDetail('imc_door');
    expect(detail).toContain('reported again through reportFailure 1 time(s)');
    expect(detail).not.toContain('the check');
  });

  it('counts a check detection once, though applyChecks also investigates it through reportFailure', async () => {
    await repaired('imc_check');
    await applyChecks({ cycle: 'RESEARCH', entryPoint: 'ASSIGNMENT', goalId: GOAL, operation: 'research_pass' }, [
      { checkId: CODE, mechanismId: 'M-WORK-WITHOUT-ROUTE', outcome: 'DETECTED', detail: 'the packet stalled again', classification: 'BROKEN_SOFTWARE_OR_HANDOFF' },
    ]);
    const out = await verifyRepairs();
    expect(out.reopened).toContain('imc_check');
    const detail = await reopenedDetail('imc_check');
    expect(detail).toContain(`the check ${CODE} detected it 1 time(s)`);
    expect(detail).not.toContain('reportFailure');
  });

  it('does not count occurrences from before the repair that share its hourly investigation row', async () => {
    await recurredReactively();
    await recurredReactively();
    // Those two happened before the repair (the row began two minutes ago); one more comes after it, into the same row.
    const before = new Date(Date.now() - 120_000).toISOString();
    await getDb().run(`UPDATE failure_events SET first_at = ?, last_at = ? WHERE kind = 'INVESTIGATION' AND goal_id = ?`, [before, before, GOAL]);
    await repaired('imc_straddle');
    await recurredReactively();
    const rows = await getDb().all<{ occurrences: number }>(`SELECT occurrences FROM failure_events WHERE kind = 'INVESTIGATION' AND goal_id = ?`, [GOAL]);
    expect(rows.map((r) => Number(r.occurrences))).toEqual([3]);
    await verifyRepairs();
    const detail = await reopenedDetail('imc_straddle');
    expect(detail).toContain('reported again through reportFailure at least 1 time(s)');
    expect(detail).not.toContain('3 time(s)');
  });
});

/**
 * Benchmark case asg-failure-memory-UHJldmVudC (Failure memory and correction): "Prevent established failure
 * mechanisms and detect emerging failures proactively", in BOTH the planning and the research cycle. Exercised end to
 * end through the improvement loop's own inputs (`openInvestigations` → `failureMemoryWeaknesses`, read by
 * `server/services/improvement/loop.ts`) and its repair pass (`afterRepairDelivered` → `verifyRepairs`): a failure on a
 * live goal becomes engineering work, a delivered repair silences it, and when the same mechanism recurs after the
 * repair it is detected again — the repair REOPENED and the engineering work raised again — rather than staying closed.
 */
describe('benchmark case asg-failure-memory-UHJldmVudC: an established failure is prevented from recurring silently', () => {
  for (const cycle of ['PLANNING', 'RESEARCH'] as const satisfies readonly Cycle[]) {
    it(`in the ${cycle.toLowerCase()} cycle: detected, repaired, and on recurrence reopened and raised again`, async () => {
      const p = await freshProject();
      const goal = `wst_bench_${cycle.toLowerCase()}`;
      const now = new Date().toISOString();
      await getDb().run(`INSERT INTO workstreams (id, project_id, title, intent, purpose, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, [goal, p.project.id, 'goal', 'a live goal', 'REVENUE_DIRECT', now, now]);
      const fail = (message: string) => reportFailure({ cycle, entryPoint: 'ASSIGNMENT', goalId: goal, operation: `${cycle.toLowerCase()}_pass`, message, failureCode: CODE, classification: 'BROKEN_SOFTWARE_OR_HANDOFF' });
      const raised = async () => failureMemoryWeaknesses(await openInvestigations(new Date(Date.now() - 3_600_000).toISOString())).map((w) => w.key);

      // Detected: the failure on a live goal is engineering work on the loop's next pass.
      expect(await fail('the packet stalled with no worker')).not.toBeNull();
      const [key] = await raised();
      expect(key).toMatch(new RegExp(`^FAILURE:${goal}:[^:]+:${CODE}$`));
      // The investigation happened two minutes ago; the repair below lands after it.
      const twoAgo = new Date(Date.now() - 120_000).toISOString();
      await getDb().run(`UPDATE failure_events SET first_at = ?, last_at = ?, created_at = ? WHERE kind = 'INVESTIGATION' AND goal_id = ?`, [twoAgo, twoAgo, twoAgo, goal]);

      // Repaired: the delivered repair is recorded against the goal and silences the blocker.
      const candidate = `imc_bench_${cycle.toLowerCase()}`;
      expect((await afterRepairDelivered({ id: candidate, weaknessKey: key!, deliveredRef: 'pr#1', deliveredAt: now }))?.resumed).toBe(true);
      const oneAgo = new Date(Date.now() - 60_000).toISOString();
      await getDb().run(`UPDATE failure_events SET first_at = ?, last_at = ?, created_at = ? WHERE kind IN ('REPAIRED', 'RESUMED') AND work_ref = ?`, [oneAgo, oneAgo, oneAgo, candidate]);
      expect(await raised()).toEqual([]);

      // Recurs: the established mechanism comes back on the goal. It is detected, not left closed.
      expect(await fail('the packet stalled again with no worker')).not.toBeNull();
      const out = await verifyRepairs();
      expect(out.reopened).toContain(candidate);
      expect(out.verified).not.toContain(candidate);
      expect(await kindsFor(candidate)).toEqual(['REPAIRED', 'RESUMED', 'REOPENED']);
      expect(await raised()).toEqual([key]);
    });
  }
});
