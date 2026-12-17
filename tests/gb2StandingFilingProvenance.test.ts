import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
import { createUser } from '../server/repos/identity.ts';
import { openIndustryRound } from '../server/repos/industry.ts';
import { currentFragments, insertClaims, listClaims, signalledClaims } from '../server/repos/research.ts';
import { createGoal, getGoal, revokeGoal } from '../server/repos/russellAuthority.ts';
import { listOpportunities } from '../server/repos/cashPortfolio.ts';
import { createCandidate, getCandidate } from '../server/repos/russellCandidates.ts';
import { transitionMission } from '../server/repos/russellMissions.ts';
import { harvest, SEARCH_BUCKETS } from '../server/services/cash/discovery.ts';
import { runIndustryKernel } from '../server/services/industry/kernel.ts';
import { scanQuestion } from '../server/services/industry/questions.ts';
import { seedSubject } from '../server/services/industry/seed.ts';
import { provisionSystemCommercialDiscoveryAuthority } from '../server/services/industry/systemCommercialAuthority.ts';
import { launch, type LaunchInput } from '../server/services/russell/launch.ts';
import { judgeCandidate } from '../server/services/russell/planning.ts';
import { freshProject } from './helpers.ts';

afterEach(() => vi.unstubAllEnvs());

/** Supply accepted fixture evidence after the real standing judgment and launch. */
async function settleWithFindings(
  candidateId: string,
  findings: readonly { claim: string; url: string; population: string }[],
): Promise<string> {
  expect(await judgeCandidate(candidateId)).toMatchObject({ ok: true });
  const candidate = (await getCandidate(candidateId))!;
  const spec = candidate.judgment['missionSpec'] as Omit<LaunchInput, 'candidateId'>;
  const launched = await launch({ ...spec, candidateId });
  expect(launched).toMatchObject({ ok: true, mission: { orchestrationId: expect.any(String) } });
  const mission = launched.mission!;
  const orchestrationId = mission.orchestrationId!;
  const [fragment] = await currentFragments(orchestrationId);
  const now = new Date().toISOString();
  await insertClaims(findings.map((finding, index) => ({
    orchestrationId, fragmentId: fragment!.id, passId: null, passKey: 'TARGETED',
    claim: finding.claim, sourceUrl: finding.url, sourceTitle: 'A buyer page',
    sourcePublisher: 'A publisher', sourceDate: now.slice(0, 10), evidenceExcerpt: finding.claim,
    evidenceLocator: 'the page', evidenceLane: 'demand_pattern', retrievedAt: now,
    confidence: 0.9, validationState: 'SOURCED', validationDetail: null, sourced: true, accepted: true,
    claimType: 'SOURCED_FACT', opportunitySignal: 'RECURRING_OUTSOURCED_WORK',
    population: finding.population, contentHash: `${candidateId}-${index}`.padStart(64, 'g'),
  })));
  await getDb().run("UPDATE research_fragments SET status = 'ACCEPTED' WHERE id = ?", [fragment!.id]);
  expect(await transitionMission({ missionId: mission.id, from: mission.state, to: 'DONE' })).toBe(true);
  return orchestrationId;
}

it('files a dedicated standing scan behind old accepted leads from its bootstrap packet', async () => {
  await freshProject();
  vi.stubEnv('BRAIN_GB2_STOP', undefined);
  vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
  const authority = await provisionSystemCommercialDiscoveryAuthority();
  expect(authority?.projectId).toBe(SYSTEM_COMMERCIAL_PROJECT_ID);
  const projectId = authority!.projectId;
  const owner = (await getGoal(authority!.grantId))!.ownerUserId;
  const [bootstrap] = (await runIndustryKernel(projectId)).opened;
  expect(bootstrap?.purpose).toBe('BOOTSTRAP');
  const bootstrapPacket = await settleWithFindings(
    bootstrap!.candidateId,
    Array.from({ length: 5 }, (_, index) => ({
      claim: `Buyer ${index} pays 40 EUR for commercial laundry weekly.`,
      url: `https://buyer-${index}.example.test/tenders`,
      population: `Buyer ${index}`,
    })),
  );

  const { node } = await seedSubject({ projectId, name: 'Commercial laundry services in Germany', actorRef: owner });
  const bucket = SEARCH_BUCKETS[0]!;
  const candidate = await createCandidate({
    projectId, visibility: 'SHARED', title: 'Discovery: linen buyers',
    statement: scanQuestion({ bucket, path: [node.name], objective: null, round: 1, foundSoFar: 0 }),
  });
  const scan = await openIndustryRound({
    projectId, nodeId: node.id, cashModeId: null, purpose: 'SCAN', bucketId: bucket.id, round: 1, candidateId: candidate.id,
  });
  const scanPacket = await settleWithFindings(scan.round.candidateId, [{
    claim: 'A hotel consortium pays 42 EUR per recurring weekly linen pickup.',
    url: 'https://hotels.example.test/linen-contract',
    population: 'Hotel consortium',
  }]);

  const filed = await harvest({ projectId, limit: 1 });
  expect(filed.map((one) => one.opportunity)).toEqual([
    expect.objectContaining({ cashModeId: null, orchestrationId: scanPacket, industryNodeId: node.id }),
  ]);
  expect(await harvest({ projectId, limit: 1 })).toEqual([]);
  expect((await listClaims(bootstrapPacket)).filter((claim) => claim.accepted)).toHaveLength(5);
});

it.each(['no mission grant', 'different mission grant', 'stopped authority', 'revoked authority'] as const)(
  'does not return or file a dedicated scan with %s',
  async (situation) => {
    const { project: ordinaryProject } = await freshProject();
    vi.stubEnv('BRAIN_GB2_STOP', undefined);
    vi.stubEnv('BRAIN_GB2_TEST_ENABLE', '1');
    const authority = (await provisionSystemCommercialDiscoveryAuthority())!;
    const { projectId, grantId } = authority;
    const owner = (await getGoal(grantId))!.ownerUserId;
    const { node } = await seedSubject({ projectId, name: 'Commercial laundry services in Germany', actorRef: owner });
    const bucket = SEARCH_BUCKETS[0]!;
    const candidate = await createCandidate({
      projectId, visibility: 'SHARED', title: 'Discovery: linen buyers',
      statement: scanQuestion({ bucket, path: [node.name], objective: null, round: 1, foundSoFar: 0 }),
    });
    const scan = await openIndustryRound({
      projectId, nodeId: node.id, cashModeId: null, purpose: 'SCAN', bucketId: bucket.id, round: 1, candidateId: candidate.id,
    });
    const orchestrationId = await settleWithFindings(scan.round.candidateId, [{
      claim: 'A hotel consortium pays 42 EUR per recurring weekly linen pickup.',
      url: 'https://hotels.example.test/linen-contract',
      population: 'Hotel consortium',
    }]);
    expect(await signalledClaims({ projectId, limit: 1 })).toEqual([expect.objectContaining({ orchestrationId })]);

    if (situation === 'stopped authority') {
      vi.stubEnv('BRAIN_GB2_STOP', '1');
    } else if (situation === 'no mission grant') {
      await getDb().run('UPDATE russell_missions SET goal_id = NULL WHERE orchestration_id = ?', [orchestrationId]);
    } else {
      const admin = await createUser({
        email: 'filing-provenance-admin@example.test', displayName: 'Fixture admin',
        password: 'correct horse battery staple', isBrainAdmin: true,
      });
      if (situation === 'revoked authority') {
        expect(await revokeGoal({ goalId: grantId, actorUserId: admin.id, reason: 'Stop fixture research' })).toBe(true);
      } else {
        const other = await createGoal({
          projectId: ordinaryProject.id, ownerUserId: admin.id, createdByUserId: admin.id,
          name: 'Unrelated research', allowedWork: ['RESEARCH'], maxConcurrent: 1,
          maxMissions: 0, maxFragments: 0, maxProbes: 0, workPolicy: 'UNCAPPED',
        });
        await getDb().run('UPDATE russell_missions SET goal_id = ? WHERE orchestration_id = ?', [other.id, orchestrationId]);
      }
    }
    expect(await signalledClaims({ projectId, limit: 1 })).toEqual([]);
    expect(await harvest({ projectId, limit: 1 })).toEqual([]);
    expect(await listOpportunities({ projectId })).toEqual([]);
    expect((await listClaims(orchestrationId)).filter((claim) => claim.accepted)).toHaveLength(1);
  },
);
