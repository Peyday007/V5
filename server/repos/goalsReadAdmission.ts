import { getDb } from '../db/database.ts';
import { newId, nowIso } from './util.ts';

export interface GoalsReadIdentity {
  runId: string;
  attempt: number;
  revision: string;
  machine: string;
}

export interface GoalsReadClaim {
  id: string;
  identity: GoalsReadIdentity;
}

/** A separate admission child can acquire this without opening DB in the supervisor. */
export async function admitGoalsRead(identity: GoalsReadIdentity): Promise<GoalsReadClaim | null> {
  if (!/^[1-9][0-9]*$/.test(identity.runId) ||
      !Number.isSafeInteger(identity.attempt) || identity.attempt < 1 || identity.attempt > 2_147_483_647 ||
      !/^[a-f0-9]{40}$/.test(identity.revision) || !/^[a-f0-9]{14}$/.test(identity.machine)) {
    throw new Error('Invalid Goals read identity.');
  }
  const id = newId('goalread');
  const inserted = await getDb().run(
    `INSERT INTO goals_read_admission (id, run_id, run_attempt, revision, machine)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [id, identity.runId, identity.attempt, identity.revision, identity.machine],
  );
  return inserted.changes === 1 ? { id, identity } : null;
}

/**
 * A trusted supervisor may settle only after all of its read children have
 * closed. No timeout or automatic takeover clears this slot. The legacy
 * hold is excluded and needs separately reviewed replacement evidence.
 */
export async function settleClosedGoalsRead(claim: GoalsReadClaim): Promise<boolean> {
  const { identity } = claim;
  const settled = await getDb().run(
    `UPDATE goals_read_admission SET settled_at = ?
      WHERE id = ? AND run_id = ? AND run_attempt = ? AND revision = ? AND machine = ?
        AND settled_at IS NULL AND run_attempt > 0`,
    [nowIso(), claim.id, identity.runId, identity.attempt, identity.revision, identity.machine],
  );
  return settled.changes === 1;
}
