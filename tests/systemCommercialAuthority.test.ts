import { getDb } from '../server/db/database.ts';
import { afterEach, expect, it, vi } from 'vitest';
import { SYSTEM_COMMERCIAL_PROJECT_ID, SYSTEM_COMMERCIAL_PROJECT_SLUG } from '../server/domain/systemCommercialScope.ts';
import { listEventsByEntity } from '../server/repos/events.ts';
import { createUser, getUser } from '../server/repos/identity.ts';
import { listLayers } from '../server/repos/layers.ts';
import { getProjectBySlug } from '../server/repos/projects.ts';
import { getGoal, hasDisabledStandingAttribution, readDedicatedStandingGrant, revokeGoal } from '../server/repos/russellAuthority.ts';
import { getActiveSystemCommercialDiscoveryGrant, provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { freshProject, restartDatabase } from './helpers.ts';

afterEach(() => vi.unstubAllEnvs());

it('provisions once with owner provenance, and never renews a revoked system grant', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.stubEnv('BRAIN_GB2_STOP', '1');
  await freshProject();
  expect(await provisionSystemCommercialDiscoveryAuthority()).toBeNull();
  expect(await getProjectBySlug(SYSTEM_COMMERCIAL_PROJECT_SLUG)).toBeNull();

  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  const [first, replay] = await Promise.all([
    provisionSystemCommercialDiscoveryAuthority(), provisionSystemCommercialDiscoveryAuthority(),
  ]);
  expect([first?.created, replay?.created].sort()).toEqual([false, true]);
  expect(first?.grantId).toEqual(replay?.grantId);
  const grant = await getActiveSystemCommercialDiscoveryGrant(SYSTEM_COMMERCIAL_PROJECT_ID);
  expect(grant).toMatchObject({ id: first!.grantId, allowedWork: ['RESEARCH'], maxExternalSpend: 0, maxConcurrent: 1, expiresAt: null });
  expect(await getUser(grant!.ownerUserId)).toMatchObject({ kind: 'SYSTEM', disabled: true, email: null, isBrainAdmin: false });
  expect(await listLayers(SYSTEM_COMMERCIAL_PROJECT_ID)).toMatchObject([{ name: 'Commercial knowledge' }]);
  expect(await listEventsByEntity('RUSSELL_GOAL', grant!.id)).toMatchObject([{
    eventType: 'RUSSELL_AUTHORITY_GRANTED',
    payload: { ownerDecision: 'I explicitly authorize continuous, economy-wide commercial discovery using existing authorized computing and research resources.' },
  }]);

  const admin = await createUser({ email: 'stage-one-admin@example.test', displayName: 'Admin', password: 'correct horse battery staple', isBrainAdmin: true });
  expect(await revokeGoal({ goalId: grant!.id, actorUserId: admin.id, reason: 'Stop research' })).toBe(true);
  await restartDatabase();
  expect(await provisionSystemCommercialDiscoveryAuthority()).toBeNull();
  expect(await getActiveSystemCommercialDiscoveryGrant(SYSTEM_COMMERCIAL_PROJECT_ID)).toBeNull();
  expect(await getGoal(grant!.id)).toMatchObject({ state: 'REVOKED' });
});

it('reads standing authority fresh in one statement per source and still requires owner provenance', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  await freshProject();
  const granted = (await provisionSystemCommercialDiscoveryAuthority())!;
  const db = getDb();
  const get = vi.spyOn(db, 'get');
  const all = vi.spyOn(db, 'all');
  try {
    const reads = await Promise.all(Array.from({ length: 6 }, () => getActiveSystemCommercialDiscoveryGrant(granted.projectId)));
    expect(reads.map((grant) => grant?.id)).toEqual(Array(6).fill(granted.grantId));
    expect(get.mock.calls.length + all.mock.calls.length).toBe(6);
    expect(get).not.toHaveBeenCalled();
    expect(all.mock.calls).toHaveLength(6);
    for (const [sql, params] of all.mock.calls) {
      expect(sql).toContain('JOIN project_events');
      expect(sql).toContain('NOT EXISTS (SELECT 1 FROM user_passkeys');
      expect(params).toEqual([
        granted.grantId, granted.projectId, SYSTEM_COMMERCIAL_PROJECT_SLUG,
        'usr_system_commercial_discovery', 'GB2_STANDING_RESEARCH_V1',
      ]);
    }
    expect(reads[0]).toMatchObject({
      id: granted.grantId, projectId: granted.projectId, state: 'ACTIVE',
      allowedWork: ['RESEARCH'], maxConcurrent: 1, maxExternalSpend: 0,
    });
    await db.run(
      "DELETE FROM project_events WHERE entity_type = 'RUSSELL_GOAL' AND entity_id = ? AND event_type = 'RUSSELL_AUTHORITY_GRANTED'",
      [granted.grantId],
    );
    expect(await getActiveSystemCommercialDiscoveryGrant(granted.projectId)).toBeNull();
  } finally {
    get.mockRestore();
    all.mockRestore();
  }
});

it('rejects a standing attribution principal with a password credential in both repository reads', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  await freshProject();
  const { grantId, projectId } = (await provisionSystemCommercialDiscoveryAuthority())!;
  const actorId = 'usr_system_commercial_discovery';
  const policy = 'GB2_STANDING_RESEARCH_V1';
  const input = { grantId, projectId, projectSlug: SYSTEM_COMMERCIAL_PROJECT_SLUG, actorId, policy };
  const db = getDb();

  expect(await hasDisabledStandingAttribution(actorId, policy)).toBe(true);
  expect(await hasDisabledStandingAttribution(actorId, 'wrong-policy')).toBe(false);
  expect(await readDedicatedStandingGrant(input)).toMatchObject({
    grant: { id: grantId, ownerUserId: actorId },
    ownerEvents: [expect.objectContaining({ systemActorId: actorId, surface: policy })],
  });

  await db.run('UPDATE users SET password_verifier = ? WHERE id = ?', ['fixture-credential', actorId]);
  expect(await hasDisabledStandingAttribution(actorId, policy)).toBe(false);
  expect(await readDedicatedStandingGrant(input)).toBeNull();
  expect(await getActiveSystemCommercialDiscoveryGrant(projectId)).toBeNull();

  await db.run('UPDATE users SET password_verifier = NULL WHERE id = ?', [actorId]);
  expect(await hasDisabledStandingAttribution(actorId, policy)).toBe(true);
  expect(await getActiveSystemCommercialDiscoveryGrant(projectId)).toMatchObject({ id: grantId });
});
