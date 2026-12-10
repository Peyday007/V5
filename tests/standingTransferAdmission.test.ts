import { expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { createOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { createUser } from '../server/repos/identity.ts';
import { closeIndustryRound, openIndustryRound } from '../server/repos/industry.ts';
import { createGoal } from '../server/repos/russellAuthority.ts';
import { EXPLORE_EVERY } from '../server/services/industry/allocate.ts';
import { graphSnapshot } from '../server/services/industry/graph.ts';
import { planFrom, runIndustryKernel, STANDING_PURPOSES } from '../server/services/industry/kernel.ts';
import { seedSubject } from '../server/services/industry/seed.ts';
import { transferOfBucket } from '../server/services/industry/transfer.ts';

// Optional arrangement composition is separate from the admission decision.
vi.mock('../server/services/cash/arrangementLibrary.ts', async (load) => ({
  ...(await load<typeof import('../server/services/cash/arrangementLibrary.ts')>()),
  standingLibraryPass: async () => ({ created: 0, updated: 0, unchanged: 0 }),
}));

it('admits repeated one-slot standing transfers while preserving ordinary exploration and discovery', async () => {
  const { project } = await freshProject();
  const projectId = project.id;
  const owner = await createUser({
    email: 'standing-transfer@example.test', displayName: 'Owner', password: 'correct horse battery staple',
  });
  const precedent = await createOpportunity({
    projectId, cashModeId: null, ownerUserId: owner.id, currency: 'USD',
    title: 'Dental practices contract for independent sterilisation audits',
    mechanism: 'SUBCONTRACTED_FULFILMENT', industry: 'Dentistry', source: 'Fixture publisher',
  });
  await updateOpportunity(precedent.id, { payer: 'Dental practices' });
  for (const [field, value] of [['payer', 'Dental practices'], ['revenueRange', 'Practices pay $350 per audit.']] as const) {
    await recordCardFact({ projectId, opportunityId: precedent.id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}`, decidedBy: 'BRAIN' });
  }
  await createGoal({
    projectId, ownerUserId: owner.id, createdByUserId: owner.id, name: 'Standing research',
    allowedWork: ['RESEARCH'], maxMissions: 0, maxFragments: 0, maxConcurrent: 1, maxProbes: 0, workPolicy: 'UNCAPPED',
  });
  const kitchens = await seedSubject({ projectId, name: 'Commercial kitchens', actorRef: owner.id });
  const seedBuyer = (name: string) => seedSubject({ projectId, name, kind: 'BUYER_TYPE', parentId: kitchens.node.id, actorRef: owner.id });
  const restaurants = await seedBuyer('Independent restaurants');

  let ordinary = 0;
  async function settleOrdinary(count: number) {
    for (let index = 0; index < count; index++) {
      const round = ++ordinary;
      const opened = await openIndustryRound({
        projectId, cashModeId: null, nodeId: kitchens.node.id,
        purpose: 'MAP', round, candidateId: `ordinary-standing-${round}`,
      });
      await closeIndustryRound({ id: opened.round.id, to: 'HARVESTED', found: 1 });
    }
  }

  async function nextRound() {
    const pass = await runIndustryKernel(projectId);
    expect(pass.failures ?? []).toEqual([]);
    expect(pass.basis).toBe('STANDING');
    expect(pass.opened).toHaveLength(1);
    return pass.opened[0]!;
  }

  // An explicitly reserved breadth turn survives even with enough history for transfer.
  await settleOrdinary(2 * EXPLORE_EVERY - 1);
  const plan = await planFrom(await graphSnapshot(projectId), { cap: 1, purposes: STANDING_PURPOSES, standing: true });
  expect(plan.asks).toHaveLength(1);
  expect(plan.asks[0]?.score?.pick).toBe('EXPLORE');
  const exploration = await nextRound();
  expect(transferOfBucket(exploration.bucketId)).toBeNull();
  await closeIndustryRound({ id: exploration.roundId, to: 'HARVESTED', found: 1 });

  const first = await nextRound();
  expect(first.nodeId).toBe(restaurants.node.id);
  expect(transferOfBucket(first.bucketId)?.precedentId).toBe(precedent.id);
  await closeIndustryRound({ id: first.roundId, to: 'ABANDONED', found: 0 });

  // Even an abandoned transfer consumes its turn, and abandoned ordinary work counts as effort.
  const caterers = await seedBuyer('Independent caterers');
  const next = await nextRound();
  expect(transferOfBucket(next.bucketId)).toBeNull();
  await closeIndustryRound({ id: next.roundId, to: 'ABANDONED', found: 0 });
  await settleOrdinary(EXPLORE_EVERY - 1);
  const second = await nextRound();
  expect(second.nodeId).toBe(caterers.node.id);
  expect(transferOfBucket(second.bucketId)?.precedentId).toBe(precedent.id);
  await closeIndustryRound({ id: second.roundId, to: 'HARVESTED', found: 1 });

  // Both target pairs have been tried, so the next available slot stays with ordinary discovery.
  await settleOrdinary(EXPLORE_EVERY);
  expect(transferOfBucket((await nextRound()).bucketId)).toBeNull();
});
