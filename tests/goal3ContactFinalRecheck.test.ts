import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { listAttempts, latestSentAttempt } from '../server/repos/idempotency.ts';
import { runExternalEffect } from '../server/services/effects/external.ts';
import { outcomesOf } from '../server/services/effects/posture.ts';
import { clearAdapters } from '../server/services/effects/adapter.ts';
import {
  nativeIdempotentAdapter, NATIVE_IDEMPOTENT, registerSyntheticAdapters, resetSynthetic, sendCount,
} from '../server/services/effects/synthetic.ts';
import { freshProject } from './helpers.ts';

let projectId: string;
beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  clearAdapters();
  registerSyntheticAdapters();
  resetSynthetic();
});

function run(recheckBeforeSend: () => Promise<string | null>, key = 'goal3-final-check-0001') {
  return runExternalEffect({
    adapter: nativeIdempotentAdapter,
    namespace: { name: nativeIdempotentAdapter.namespace, version: 1, principalScope: 'PRINCIPAL', retention: 'PERMANENT' },
    projectId, key, businessId: key, payload: { note: 'controlled, never a real business effect' },
    principalType: 'HUMAN', principalId: 'controlled-user',
    beforeNewSend: async () => null, recheckBeforeSend,
  });
}

describe('Goal 3 final new-send dependency recheck', () => {
  it('keeps a late refusal as closed unsent intent, retries only with a current check, and replays after completion', async () => {
    let phase: string | undefined;
    const held = await run(async () => {
      const row = await getDb().get<{ phase: string }>(
        'SELECT a.phase FROM effect_attempts a JOIN idempotency_operations o ON o.id = a.operation_id WHERE o.project_id = ? ORDER BY a.attempt_number DESC LIMIT 1',
        [projectId],
      );
      phase = row?.phase;
      return 'controlled material reversal';
    });
    expect(phase).toBe('SENT');
    expect(held.status).toBe('FAILED');
    expect(held.operation.failureCategory).toBe('NOT_AUTHORIZED');
    expect(sendCount(NATIVE_IDEMPOTENT)).toBe(0);
    const attempts = await listAttempts(held.operation.id);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ phase: 'INTENT', outcome: 'FAILED' });
    expect(attempts[0]?.endedAt).not.toBeNull();
    expect(await latestSentAttempt(held.operation.id)).toBeNull();
    expect(outcomesOf(held.operation, attempts)).toEqual([]);
    const current = await run(async () => null);
    expect(current.status).toBe('CONFIRMED');
    expect(current.operation.id).toBe(held.operation.id);
    expect(sendCount(NATIVE_IDEMPOTENT)).toBe(1);
    expect((await run(async () => { throw new Error('must not recheck a replay'); })).status).toBe('REPLAYED');
    expect(sendCount(NATIVE_IDEMPOTENT)).toBe(1);
  });

  it('does not let a closed unsent intent supersede an earlier possibly-sent native-idempotent attempt', async () => {
    const first = await run(async () => null, 'goal3-final-check-0002');
    expect(first.status).toBe('CONFIRMED');
    // Controlled crash-window state: deliberately remove only the local
    // outcome from a synthetic adapter attempt; actual provider never touched.
    await getDb().run("UPDATE idempotency_operations SET state = 'RESERVED', completed_at = NULL, result_ref = NULL, recover_after = ? WHERE id = ?",
      [new Date(Date.now() - 1000).toISOString(), first.operation.id]);
    await getDb().run("UPDATE effect_attempts SET phase = 'SENT', outcome = NULL, receipt_ref = NULL, ended_at = NULL WHERE operation_id = ?", [first.operation.id]);
    const held = await run(async () => 'controlled grant revoked', 'goal3-final-check-0002');
    expect(['UNCERTAIN', 'RECONCILED']).toContain(held.status);
    expect(sendCount(NATIVE_IDEMPOTENT)).toBe(1);
    expect((await listAttempts(first.operation.id)).find((a) => a.attemptNumber === 2)).toMatchObject({ phase: 'INTENT', outcome: 'FAILED' });
    expect((await latestSentAttempt(first.operation.id))?.attemptNumber).toBe(1);
  });
});
