/**
 * The watchdog's execution recovery reads an execution finding as closed only on VERIFIED (§87, §129). A REPAIRED is a
 * delivery, not an outcome: a finding repaired after its last INVESTIGATION but never verified stays open. This is the
 * covering test for the WATCHDOG-REPAIR-IS-NOT-VERIFIED safeguard (bench/engineering/safeguards.ts).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { recordFailureEvent } from '../server/repos/failureMemory.ts';
import { EXECUTION_OPERATIONS } from '../server/domain/failureMemory.ts';
import { executionLifecycle } from '../server/services/engineering/watchdog.ts';

const OPERATION = 'supervision_stale';

beforeEach(async () => {
  await freshProject();
  await getDb().run('DELETE FROM failure_events WHERE operation = ?', [OPERATION]);
});

/** Record one goal-less ENGINEERING event for the operation, at `at`. */
async function record(kind: 'INVESTIGATION' | 'REPAIRED' | 'VERIFIED', at: Date): Promise<void> {
  const id = await recordFailureEvent({ kind, cycle: 'ENGINEERING', entryPoint: 'ASSIGNMENT', goalId: null, operation: OPERATION });
  await getDb().run('UPDATE failure_events SET first_at = ?, last_at = ? WHERE id = ?', [at.toISOString(), at.toISOString(), id]);
}

describe('execution recovery closes a finding only on VERIFIED', () => {
  it('keeps a finding open after a REPAIRED, and closes it once a VERIFIED follows its investigation', async () => {
    expect(EXECUTION_OPERATIONS).toContain(OPERATION);
    const now = new Date();
    const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

    await record('INVESTIGATION', minutesAgo(60));
    await record('REPAIRED', minutesAgo(30));
    const repaired = await executionLifecycle(now, 0);
    expect(repaired.recovery.repaired).toBeGreaterThanOrEqual(1);
    expect(repaired.recovery.verified).toBe(0);
    expect(repaired.recovery.open).toContain(OPERATION);

    await record('VERIFIED', minutesAgo(10));
    const verified = await executionLifecycle(now, 0);
    expect(verified.recovery.verified).toBeGreaterThanOrEqual(1);
    expect(verified.recovery.open).not.toContain(OPERATION);
  });
});
