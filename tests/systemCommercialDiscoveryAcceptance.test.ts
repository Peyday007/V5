import { afterEach, expect, it, vi } from 'vitest';
import { SYSTEM_COMMERCIAL_PROJECT_ID, SYSTEM_COMMERCIAL_PROJECT_SLUG } from '../server/domain/systemCommercialScope.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createUser, getUser, grantMembership, listMembershipsForPrincipal } from '../server/repos/identity.ts';
import { listIndustryRounds } from '../server/repos/industry.ts';
import { getProjectBySlug } from '../server/repos/projects.ts';
import { createGoal, listGoals } from '../server/repos/russellAuthority.ts';
import { kernelAuthority, runIndustryKernel } from '../server/services/industry/kernel.ts';
import { seedSubject } from '../server/services/industry/seed.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { systemCommercialDiscoveryEnabled } from '../server/services/industry/systemCommercialControl.ts';
import { freshProject, restartDatabase } from './helpers.ts';

afterEach(() => vi.unstubAllEnvs());

it('converges on a dedicated free-only grant, stops across a database restart and preserves unrelated authority', async () => {
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  const { project: unrelated } = await freshProject();
  const member = await createUser({ email: 'unrelated-member@example.test', displayName: 'Unrelated member', password: 'correct horse battery staple' });
  await grantMembership({
    projectId: unrelated.id, principalType: 'HUMAN', principalId: member.id, role: 'MEMBER',
    scopes: ['project:read'], grantedByType: 'SYSTEM', grantedById: 'test',
  });
  const membership = await listMembershipsForPrincipal('HUMAN', member.id);
  const unrelatedGrant = await createGoal({
    projectId: unrelated.id, ownerUserId: member.id, createdByUserId: member.id, name: 'Existing research',
    allowedWork: ['RESEARCH'], maxConcurrent: 1, maxMissions: 0, maxFragments: 0, maxProbes: 0,
  });
  await seedSubject({ projectId: unrelated.id, name: 'Existing research subject', actorRef: member.id });
  expect((await kernelAuthority(unrelated.id)).allowed).toBe(true);
  expect(await getProjectBySlug(SYSTEM_COMMERCIAL_PROJECT_SLUG)).toBeNull();

  expect(systemCommercialDiscoveryEnabled()).toBe(true);
  const first = await provisionSystemCommercialDiscoveryAuthority();
  expect(first).toMatchObject({ projectId: SYSTEM_COMMERCIAL_PROJECT_ID, created: true });
  expect(await provisionSystemCommercialDiscoveryAuthority()).toMatchObject({
    projectId: SYSTEM_COMMERCIAL_PROJECT_ID, grantId: first!.grantId, created: false,
  });
  expect(await getProjectBySlug(SYSTEM_COMMERCIAL_PROJECT_SLUG)).toMatchObject({ id: SYSTEM_COMMERCIAL_PROJECT_ID });
  expect(await getCashMode(SYSTEM_COMMERCIAL_PROJECT_ID)).toBeNull();
  const grants = await listGoals(SYSTEM_COMMERCIAL_PROJECT_ID);
  expect(grants).toHaveLength(1);
  expect(grants[0]).toMatchObject({ id: first!.grantId, purpose: 'STANDING', state: 'ACTIVE', allowedWork: ['RESEARCH'], maxExternalSpend: 0, maxConcurrent: 1, expiresAt: null });
  expect(await getUser(grants[0]!.ownerUserId)).toMatchObject({ kind: 'SYSTEM', disabledAt: expect.any(String), email: null, isBrainAdmin: false });
  expect(await listMembershipsForPrincipal('HUMAN', member.id)).toEqual(membership);
  expect(await listGoals(unrelated.id)).toEqual([unrelatedGrant]);

  expect(await kernelAuthority(SYSTEM_COMMERCIAL_PROJECT_ID)).toMatchObject({ allowed: true, basis: 'STANDING', objective: null, commercialBootstrap: true });
  expect((await runIndustryKernel(SYSTEM_COMMERCIAL_PROJECT_ID)).opened).toEqual([expect.objectContaining({ purpose: 'BOOTSTRAP' })]);
  expect((await runIndustryKernel(SYSTEM_COMMERCIAL_PROJECT_ID)).opened).toHaveLength(0);
  const [bootstrap] = await listIndustryRounds(SYSTEM_COMMERCIAL_PROJECT_ID);
  expect(bootstrap).toMatchObject({ cashModeId: null, purpose: 'BOOTSTRAP' });

  vi.stubEnv('BRAIN_GB2_STOP', '1');
  expect(systemCommercialDiscoveryEnabled()).toBe(false);
  expect(await provisionSystemCommercialDiscoveryAuthority()).toBeNull();
  expect((await kernelAuthority(SYSTEM_COMMERCIAL_PROJECT_ID)).allowed).toBe(false);
  expect((await runIndustryKernel(SYSTEM_COMMERCIAL_PROJECT_ID)).opened).toHaveLength(0);
  await restartDatabase();
  expect(await provisionSystemCommercialDiscoveryAuthority()).toBeNull();
  expect((await kernelAuthority(SYSTEM_COMMERCIAL_PROJECT_ID)).allowed).toBe(false);
  expect(await listIndustryRounds(SYSTEM_COMMERCIAL_PROJECT_ID)).toEqual([bootstrap]);
  expect((await kernelAuthority(unrelated.id)).allowed).toBe(true);
  expect(await listGoals(unrelated.id)).toEqual([unrelatedGrant]);
  expect(await listMembershipsForPrincipal('HUMAN', member.id)).toEqual(membership);

  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  expect(await provisionSystemCommercialDiscoveryAuthority()).toMatchObject({
    projectId: SYSTEM_COMMERCIAL_PROJECT_ID, grantId: first!.grantId, created: false,
  });
  expect((await kernelAuthority(SYSTEM_COMMERCIAL_PROJECT_ID)).allowed).toBe(true);
  expect((await runIndustryKernel(SYSTEM_COMMERCIAL_PROJECT_ID)).opened).toHaveLength(0);
  expect(await listIndustryRounds(SYSTEM_COMMERCIAL_PROJECT_ID)).toEqual([bootstrap]);
});
