import { expect, it } from 'vitest';
import { createUser } from '../server/repos/identity.ts';
import { createGoal } from '../server/repos/russellAuthority.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration, decideClaim, insertClaims, updateFragment } from '../server/repos/research.ts';
import { listOpportunities } from '../server/repos/cashPortfolio.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { seedSubject } from '../server/services/industry/seed.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { freshProject } from './helpers.ts';

it('files accepted commercial evidence once under a standing grant without a sprint', async () => {
  const { project, layerByName } = await freshProject();
  const layer = await layerByName('Discovery Logic');
  const owner = await createUser({
    email: 'standing-filing@example.test', displayName: 'Owner', password: 'correct horse battery staple',
  });
  const run = await createRun({
    projectId: project.id, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'Commercial demand',
  });
  const orchestration = await createOrchestration({
    projectId: project.id, layerId: layer.id, runId: run.id, title: 'Commercial demand', assignment: 'Read published buyer evidence',
    provider: 'WORKER', autoApprove: false,
  });
  const [fragment] = await createFragments([{
    projectId: project.id, layerId: layer.id, orchestrationId: orchestration.id,
    fragmentIndex: 0, fragmentKey: 'market-signal', question: 'Who buys linen services?', geography: 'Germany',
    requiredEvidence: [{ id: 'demand_pattern', description: 'Published recurring purchase', necessity: 'REQUIRED', minSources: 1 }],
    acceptableSourceTypes: ['buyer notice'], excludedSourceTypes: [], completionCriteria: ['Name buyer and transaction'],
    dependsOn: [], minIndependentSources: 1,
  }]);
  const now = new Date().toISOString();
  await updateFragment(fragment!.id, { status: 'ACCEPTED', completedAt: now, blockedReason: null });
  const claimText = 'Hotels in Germany pay 1.10 EUR per kilogram for outsourced linen services, re-tendered every year.';
  const sourceUrl = 'https://buyers.example.test/linen-tender';
  const [claim] = await insertClaims([{
    orchestrationId: orchestration.id, fragmentId: fragment!.id, passId: null, passKey: 'TARGETED',
    claim: claimText, sourceUrl, sourceTitle: 'Linen tender', sourcePublisher: 'Hotel purchasing consortium',
    sourceDate: now.slice(0, 10), evidenceExcerpt: claimText, evidenceLocator: 'Tender conditions', evidenceLane: 'demand_pattern',
    retrievedAt: now, confidence: 0.9, validationState: 'SOURCED', validationDetail: null, sourced: true,
    claimType: 'SOURCED_FACT', opportunitySignal: 'RECURRING_OUTSOURCED_WORK', contentHash: 'standing-linen-tender',
  }]);
  await decideClaim(claim!.id, { accepted: true });

  await seedSubject({ projectId: project.id, name: 'Commercial laundry services in Germany', actorRef: owner.id });
  expect(await getCashMode(project.id)).toBeNull();
  await runIndustryKernel(project.id);
  expect(await listOpportunities({ projectId: project.id })).toEqual([]);

  await createGoal({
    projectId: project.id, ownerUserId: owner.id, createdByUserId: owner.id, name: 'Standing research',
    allowedWork: ['RESEARCH'], maxMissions: 0, maxFragments: 0, maxConcurrent: 2, maxProbes: 0, workPolicy: 'UNCAPPED',
  });
  const result = await runIndustryKernel(project.id);
  expect(result.failures ?? []).toEqual([]);
  expect(result.harvested).toBe(1);
  await runIndustryKernel(project.id);
  const openings = await listOpportunities({ projectId: project.id });
  expect(openings).toHaveLength(1);
  expect(openings[0]).toMatchObject({ cashModeId: null, ownerUserId: owner.id, sourceClaimId: claim!.id });
});
