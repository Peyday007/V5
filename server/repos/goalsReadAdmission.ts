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

export interface VerifiedLegacyGoalsReplacement {
  legacyRun: string;
  legacyAttempt: number;
  legacyRevision: string;
  machine: string;
  launchedAt: string;
  replacedAt: string;
  deployRun: string;
  deployAttempt: number;
  deployedRevision: string;
}

/** The protected caller must verify the receipt against GitHub and Fly first. */
export async function settleLegacyGoalsRead(receipt: VerifiedLegacyGoalsReplacement): Promise<boolean> {
  const launchedAt = Date.parse(receipt.launchedAt);
  const replacedAt = Date.parse(receipt.replacedAt);
  if (receipt.legacyRun !== '52426729851' || receipt.legacyAttempt !== 1 ||
      receipt.legacyRevision !== '9514c5433397e82e96a8607e069bb579b64711e3' ||
      receipt.machine !== '8d99e47ae63de8' || !(replacedAt > launchedAt) ||
      !/^[1-9][0-9]*$/.test(receipt.deployRun) || receipt.deployRun === receipt.legacyRun ||
      !Number.isSafeInteger(receipt.deployAttempt) || receipt.deployAttempt < 1 ||
      !/^[a-f0-9]{40}$/.test(receipt.deployedRevision)) {
    throw new Error('Invalid legacy Goals replacement receipt.');
  }
  const settled = await getDb().run(
    `UPDATE goals_read_admission SET settled_at = ?, replacement_receipt = ?
      WHERE id = 'legacy-hold' AND run_id = '' AND run_attempt = 0
        AND revision = '' AND machine = '' AND settled_at IS NULL AND replacement_receipt IS NULL`,
    [nowIso(), JSON.stringify(receipt)],
  );
  return settled.changes === 1;
}
