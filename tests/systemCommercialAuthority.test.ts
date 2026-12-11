import { afterEach, expect, it, vi } from 'vitest';
import { SYSTEM_COMMERCIAL_PROJECT_ID, SYSTEM_COMMERCIAL_PROJECT_SLUG } from '../server/domain/systemCommercialScope.ts';
import { listEventsByEntity } from '../server/repos/events.ts';
import { createUser, getUser } from '../server/repos/identity.ts';
import { listLayers } from '../server/repos/layers.ts';
import { getProjectBySlug } from '../server/repos/projects.ts';
import { getGoal, revokeGoal } from '../server/repos/russellAuthority.ts';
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
