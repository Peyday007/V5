import { afterEach, expect, it, vi } from 'vitest';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
import { createUser } from '../server/repos/identity.ts';
import { listLayers } from '../server/repos/layers.ts';
import { getProject } from '../server/repos/projects.ts';
import { createOrchestration, getOrchestration } from '../server/repos/research.ts';
import { createGoal } from '../server/repos/russellAuthority.ts';
import { createCandidate, getCandidate, recordJudgment } from '../server/repos/russellCandidates.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { runOrchestration, startResearch } from '../server/services/research/orchestrator.ts';
import { startPacket } from '../server/services/research/startPacket.ts';
import { applyReviewDecisions } from '../server/services/research/review.ts';
import { compileMission } from '../server/services/russell/compiler.ts';
import { launch, researchMissionSlots, type LaunchInput } from '../server/services/russell/launch.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { openProbe } from '../server/services/russell/probe.ts';
import { resumeParkedAcrossProjects } from '../server/services/russell/resumeParked.ts';
import { freshProject } from './helpers.ts';

afterEach(() => vi.unstubAllEnvs());

it('launches only owned standing work under the exact system grant and pauses without parking', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  await freshProject();
  const projectId = SYSTEM_COMMERCIAL_PROJECT_ID;
  const provisioned = (await provisionSystemCommercialDiscoveryAuthority())!;
  const project = (await getProject(projectId))!;
  const [layer] = await listLayers(projectId);
  const member = await createUser({ email: 'dispatch-test@example.test', displayName: 'Dispatch test', password: 'correct horse battery staple' });
  await createGoal({
    projectId, ownerUserId: member.id, createdByUserId: member.id, name: 'Legacy standing research',
    allowedWork: ['RESEARCH'], maxConcurrent: 8, maxMissions: 0, maxFragments: 0, maxProbes: 0,
  });
  expect(await researchMissionSlots(projectId)).toMatchObject({ goalId: provisioned.grantId, cap: 1 });

  const unrelated = await createCandidate({ projectId, title: 'An unowned task', statement: 'Ask an arbitrary question.', visibility: 'SHARED' });
  expect(await compileMission({ project, candidate: unrelated, archive: { claimsConsidered: 0, contradicting: [] } })).toMatchObject({ ok: false });
  expect(await openProbe({ candidateId: unrelated.id, question: unrelated.statement, maxLookups: 1 })).toMatchObject({ ok: false });
  await expect(startResearch({ layerId: layer!.id, assignment: 'An unrelated research assignment.' })).rejects.toThrow('Unknown layer');
  await expect(startPacket({ projectId, layerId: layer!.id, title: 'Unowned task', assignment: unrelated.statement, approval: { mode: 'PER_PACKET' } })).rejects.toThrow('No such layer');
  await expect(createOrchestration({ projectId, layerId: layer!.id, runId: 'unbound', title: 'Unowned task', assignment: unrelated.statement, provider: 'WORKER', autoApprove: false })).rejects.toThrow('authorized standing mission');

  const [bootstrap] = (await runIndustryKernel(projectId)).opened;
  const candidateId = bootstrap!.candidateId;
  vi.stubEnv('BRAIN_GB2_STOP', '1');
  expect(await researchMissionSlots(projectId)).toBeNull();
  expect(await judgeCandidate(candidateId)).toMatchObject({ ok: false });
  expect(await getCandidate(candidateId)).toMatchObject({ state: 'CAPTURED', priority: null });
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  expect(await judgeCandidate(candidateId)).toMatchObject({ ok: true, launchable: true });
  const candidate = (await getCandidate(candidateId))!;
  const spec = candidate.judgment['missionSpec'] as Omit<LaunchInput, 'candidateId'>;
  expect(await launch({ ...spec, candidateId: unrelated.id })).toMatchObject({ ok: false });
  expect(await launch({ ...spec, candidateId, envelopeId: 'RUSSELL_CASH_DISCOVERY_V1' })).toMatchObject({ ok: false });
  expect(await launch({ ...spec, candidateId, assignment: 'An altered assignment.' })).toMatchObject({ ok: false });
  expect(await researchMissionSlots(projectId)).toMatchObject({ live: 0 });
  vi.stubEnv('BRAIN_GB2_STOP', '1');
  expect(await launch({ ...spec, candidateId })).toMatchObject({ ok: false });
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  const result = await launch({ ...spec, candidateId });
  expect(result).toMatchObject({ ok: true, mission: { state: 'RUNNING', goalId: provisioned.grantId } });
  const orchestrationId = result.mission!.orchestrationId!;
  expect(await getOrchestration(orchestrationId)).toMatchObject({ approvalEnvelopeId: spec.envelopeId, provider: 'WORKER' });
  await expect(applyReviewDecisions(orchestrationId, { approve: true, autoApprove: true })).rejects.toThrow('Unknown research run');
  expect(await getOrchestration(orchestrationId)).toMatchObject({ autoApprove: false });
  await expect(runOrchestration(orchestrationId)).rejects.toThrow('Unknown research run');
});

it('recovers only the exact historical layerless bootstrap park after system authority is enabled', async () => {
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  await freshProject();
  const projectId = SYSTEM_COMMERCIAL_PROJECT_ID;
  await provisionSystemCommercialDiscoveryAuthority();
  const [bootstrap] = (await runIndustryKernel(projectId)).opened;
  const affected = bootstrap!.candidateId;
  const unrelated = await createCandidate({ projectId, title: 'Other research', statement: 'Unrelated question', visibility: 'SHARED' });
  const oldJudgment = {
    decidedBy: 'COMPILER', blockedBy: 'this project having a layer to file the work under', envelopeId: 'RUSSELL_INDUSTRY_MAP_V1',
  };
  for (const candidateId of [affected, unrelated.id]) {
    await recordJudgment({ candidateId, state: 'PARKED', priority: 'PARKED', reason: 'The filing layer was missing.', judgment: oldJudgment });
  }
  vi.stubEnv('BRAIN_GB2_STOP', '1');
  expect(await resumeParkedAcrossProjects()).toEqual([]);
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  const resumed = await Promise.all([resumeParkedAcrossProjects(), resumeParkedAcrossProjects()]);
  expect(resumed.flat()).toEqual([{ candidateId: affected, projectId, previousReason: 'The filing layer was missing.' }]);
  expect(await getCandidate(unrelated.id)).toMatchObject({ state: 'PARKED' });
  expect(await judgeCandidate(affected)).toMatchObject({ ok: true, launchable: true });
});
