import { beforeEach, describe, expect, it } from 'vitest';
import { activeDatabaseConfig, getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { commit, createAuthority, getAuthority, listCommitments, revokeAuthority } from '../server/repos/cashAuthority.ts';
import { freshProject } from './helpers.ts';

let projectId: string;
let userId: string;
beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `commit-fence-${Math.random().toString(36).slice(2)}@example.test`, displayName: 'Controlled Owner', password: 'correct horse battery staple' })).id;
});

function grant() {
  return createAuthority({
    projectId, ownerUserId: userId, createdByUserId: userId, name: 'Controlled commercial authority',
    allowedActions: ['QUOTE_AND_INVOICE'], prohibitions: [], maxCommittedCents: 1000,
    maxPerActionCents: 1000, maxConcurrent: 1, currency: 'USD',
  });
}
function reserve(authorityId: string, goalLimitAfter?: () => Promise<string | null>) {
  return commit({ authorityId, projectId, amountCents: 50, currency: 'USD', purpose: 'controlled',
    expectedResult: 'controlled', stopCondition: 'controlled', idempotencyKey: 'controlled-grant-fence',
    createdBy: userId, goalLimitAfter });
}

describe('Goal 3 new-commitment original-grant fence', () => {
  it('serializes on the original live grant without changing its data; existing holds survive revocation', async () => {
    const a = await grant();
    const before = await getAuthority(a.id);
    expect((await reserve(a.id)).ok).toBe(true);
    expect(await getAuthority(a.id)).toEqual(before);
    expect(await revokeAuthority({ authorityId: a.id, actorUserId: userId, reason: 'controlled' })).toBe(true);
    expect((await listCommitments(projectId)).map(c => c.state)).toEqual(['HELD']);
  });

  it('rolls back on a changed original grant after the earlier budget gate', async () => {
    const a = await grant();
    const decision = await reserve(a.id, async () => {
      await getDb().run('UPDATE cash_authorities SET policy_version = policy_version + 1 WHERE id = ?', [a.id]);
      return null;
    });
    expect(decision).toMatchObject({ ok: false, refusedBy: 'AUTHORITY_CHANGED' });
    expect(await listCommitments(projectId)).toHaveLength(0);
    expect(await getAuthority(a.id)).toEqual(a);
  });

  it('Postgres: independently committed revocation while a new hold waits at its final budget callback wins', async (ctx) => {
    if (activeDatabaseConfig()?.provider !== 'postgres') { ctx.skip(); return; }
    const a = await grant();
    let ready!: () => void;
    let resume!: () => void;
    const atGate = new Promise<void>(resolve => { ready = resolve; });
    const resumeGate = new Promise<void>(resolve => { resume = resolve; });
    const pending = reserve(a.id, async () => { ready(); await resumeGate; return null; });
    await Promise.race([atGate, pending.then(() => { throw new Error('new commitment did not reach its budget callback'); })]);
    // The awaiting test context is outside the pending transaction. The
    // revoked row's separate transaction must commit before its final fence.
    const withdrawn = revokeAuthority({ authorityId: a.id, actorUserId: userId, reason: 'controlled concurrent revocation' });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let revocationWon: boolean | null;
    try {
      revocationWon = await Promise.race([withdrawn, new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), 3000); })]);
    } finally {
      clearTimeout(timeout);
      resume();
    }
    const result = await pending;
    await withdrawn;
    expect(revocationWon).toBe(true);
    expect(result).toMatchObject({ ok: false, refusedBy: 'AUTHORITY_CHANGED' });
    expect(await listCommitments(projectId)).toHaveLength(0);
    expect((await getAuthority(a.id))?.state).toBe('REVOKED');
  });
});
