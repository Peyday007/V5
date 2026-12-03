/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:40f37b94da145ed0 — prevention checks not invoked, and repairs not reaching consumers.
 *
 * A failure reported through the reactive door (`reportFailure`) carries a failure code from the mechanism's signature
 * (`ACCEPTED_NOT_CONSUMED`), while the check that guards the same mechanism at its consumer records under its own check
 * id (`ACCEPTED_EVIDENCE_CONSUMED`). `verifyRepairs` read the check rows by `check_id = failure_code` alone, so the
 * mechanism's own check — the consumer of the repair — was never consulted: the repair could neither be VERIFIED when
 * that check passed on the goal afterwards, nor REOPENED when it detected the failure again. The repair ended without
 * effect in the memory whatever happened downstream.
 *
 * The second half holds the R02 shape (M-DESTINATION-AUTHORITY): a missing authority is PREVENTED at preflight, and a
 * permission refusal at push is matched to that mechanism and routed to the owner, never to engineering.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { flushChecks, recordFailureEvent } from '../server/repos/failureMemory.ts';
import { applyChecks, consultAtPreflight, reportFailure, verifyRepairs } from '../server/services/failureMemory/guard.ts';

const GOAL = 'wst_consumer_goal';
const MECH = 'M-PRODUCER-CONSUMER';
const CODE = 'ACCEPTED_NOT_CONSUMED';
const CHECK = 'ACCEPTED_EVIDENCE_CONSUMED';
const ctx = { cycle: 'PLANNING' as const, entryPoint: 'ACCEPTANCE' as const, goalId: GOAL, operation: 'verify_research' };

async function failedReactively(): Promise<void> {
  const inv = await reportFailure({ ...ctx, message: 'accepted research did not reach the card', failureCode: CODE, classification: 'BROKEN_SOFTWARE_OR_HANDOFF' });
  expect(inv?.matches.find((m) => m.certified)?.mechanismId).toBe(MECH);
}

async function repaired(workRef: string): Promise<void> {
  await recordFailureEvent({ kind: 'REPAIRED', cycle: 'SHARED', entryPoint: 'RECOVERY', goalId: GOAL, mechanismId: MECH, failureCode: CODE, workRef, detail: 'engineering delivered a repair' });
  const earlier = new Date(Date.now() - 60_000).toISOString();
  await getDb().run(`UPDATE failure_events SET first_at = ?, last_at = ?, created_at = ? WHERE kind IN ('REPAIRED', 'INVESTIGATION')`, [earlier, earlier, earlier]);
}

async function consumerCheck(outcome: 'PASS' | 'DETECTED', goalId: string = GOAL): Promise<void> {
  await applyChecks({ ...ctx, goalId }, [{ checkId: CHECK, mechanismId: MECH, outcome, detail: outcome === 'PASS' ? 'accepted research reached the card' : 'accepted research did not reach the card', ...(outcome === 'DETECTED' ? { classification: 'BROKEN_SOFTWARE_OR_HANDOFF' as const } : {}) }]);
  await flushChecks();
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

describe('a repair of a reactively reported failure reaches the mechanism check at its consumer', () => {
  it('is reopened when the mechanism check detects the failure again on the goal', async () => {
    await failedReactively();
    await repaired('imc_consumer_again');
    await consumerCheck('DETECTED');
    const out = await verifyRepairs();
    expect(out.reopened).toContain('imc_consumer_again');
    expect(out.verified).not.toContain('imc_consumer_again');
    expect(await kindsFor('imc_consumer_again')).toEqual(['REPAIRED', 'REOPENED']);
    const row = await getDb().get<{ detail: string }>(`SELECT detail FROM failure_events WHERE kind = 'REOPENED' AND work_ref = ?`, ['imc_consumer_again']);
    expect(row?.detail).toContain(`the check ${CHECK} detected it 1 time(s)`);
    expect(row?.detail).not.toContain('reportFailure');
  });

  it('is verified when the mechanism check passes on the goal after the repair and nothing recurs', async () => {
    await failedReactively();
    await repaired('imc_consumer_held');
    await consumerCheck('PASS');
    const out = await verifyRepairs();
    expect(out.verified).toContain('imc_consumer_held');
    expect(await kindsFor('imc_consumer_held')).toEqual(['REPAIRED', 'VERIFIED']);
  });

  it('is not verified by the mechanism check passing on another goal', async () => {
    await failedReactively();
    await repaired('imc_consumer_elsewhere');
    await consumerCheck('PASS', 'wst_some_other_goal');
    const out = await verifyRepairs();
    expect(out.verified).not.toContain('imc_consumer_elsewhere');
    expect(out.reopened).not.toContain('imc_consumer_elsewhere');
    expect(await kindsFor('imc_consumer_elsewhere')).toEqual(['REPAIRED']);
  });

  it('is still reopened by a reactive recurrence even when the mechanism check passed', async () => {
    await failedReactively();
    await repaired('imc_consumer_mixed');
    await consumerCheck('PASS');
    await failedReactively();
    const out = await verifyRepairs();
    expect(out.reopened).toContain('imc_consumer_mixed');
    expect(out.verified).not.toContain('imc_consumer_mixed');
  });
});

describe('R02: an authorization mismatch for the destination is detected and prevented', () => {
  it('a missing authority is PREVENTED at preflight, never assumed', async () => {
    await consultAtPreflight({ known: [], humanAuthorityRequired: true, taskRef: 'bin_r02' });
    await flushChecks();
    const rows = await getDb().all<{ kind: string }>(`SELECT kind FROM failure_events WHERE check_id = 'AUTHORITY_AT_PREFLIGHT' AND mechanism_id = 'M-DESTINATION-AUTHORITY'`);
    expect(rows.map((r) => r.kind).sort()).toEqual(['CHECKED', 'PREVENTED']);
  });

  it('a permission refusal at push is matched to M-DESTINATION-AUTHORITY and routed to the owner, not engineering', async () => {
    const inv = await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'RECOVERY', goalId: null, operation: 'push', message: 'remote: Permission to the destination repository denied (403)', failureCode: 'PERMISSION_DENIED', workRef: 'bin_r02' });
    expect(inv?.matches.find((m) => m.certified)?.mechanismId).toBe('M-DESTINATION-AUTHORITY');
    expect(inv?.classification).toBe('MISSING_INFORMATION_OR_OWNER_AUTHORITY');
    expect(inv?.route).toBe('OWNER_ONLY');
    const row = await getDb().get<{ mechanism_id: string | null }>(`SELECT mechanism_id FROM failure_events WHERE kind = 'INVESTIGATION' AND failure_code = 'PERMISSION_DENIED'`);
    expect(row?.mechanism_id).toBe('M-DESTINATION-AUTHORITY');
  });
});
