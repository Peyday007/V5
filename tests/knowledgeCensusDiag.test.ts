/**
 * The census DIAG section (2026-11-15): why production holds no construction
 * fact and no researched arrangement, read from the functions the tick runs and
 * the back-fill's own selection as a dry run — and nothing written.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createProject } from '../server/repos/projects.ts';
import { createUser } from '../server/repos/identity.ts';
import { createGoal } from '../server/repos/russellAuthority.ts';
import { activate, setLifecycle } from '../server/services/cash/lifecycle.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration, insertClaims } from '../server/repos/research.ts';
import { listProjectConstructionFacts } from '../server/repos/construction.ts';
import { seedSubject } from '../server/services/industry/seed.ts';
import { backfillClaimFacts } from '../server/services/industry/expand.ts';
import { profileFor } from '../server/services/russell/compilerProfiles.ts';
import { diagLines, diagProject, diagProjectIds, standingDiscoveryAuthority } from '../scripts/knowledge-census.ts';
import type { EvidenceLane, Layer } from '../server/domain/types.ts';

const LANES: EvidenceLane[] = profileFor('RUSSELL_CASH_VALIDATION_V1')!.lanes;

let projectId = '';
let layer: Layer;
let ownerId = '';

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  layer = await fixture.layerByName('Monetization Logic');
  await getDb().run('UPDATE projects SET slug = ? WHERE id = ?', [`diag-${Math.random().toString(36).slice(2, 8)}`, projectId]);
  const owner = await createUser({ email: `d-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'a-long-enough-password', isBrainAdmin: true });
  ownerId = owner.id;
  const started = await activate({ projectId, ownerUserId: owner.id, actorUserId: owner.id, objective: 'Maximize additional usable cash over the next few weeks.' });
  if (!started.ok) throw new Error('could not activate');
});

/** Declared UNIT_ECONOMIC claims, one per qualifier, outside any kernel round. */
async function unitEconomicClaims(qualifiers: (string | null)[]): Promise<void> {
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'x' });
  const orchestration = await createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: 'x', assignment: 'x', provider: 'WORKER', autoApprove: false });
  const [fragment] = await createFragments([
    { orchestrationId: orchestration.id, projectId, layerId: layer.id, fragmentIndex: 0, fragmentKey: 'f', question: 'q', geography: null, timeframe: null, population: null, definitions: null, requiredEvidence: LANES, acceptableSourceTypes: [], excludedSourceTypes: [], completionCriteria: [], dependsOn: [], minIndependentSources: 1, status: 'QUEUED' },
  ]);
  await insertClaims(
    qualifiers.map((qualifier, i) => ({
      orchestrationId: orchestration.id, fragmentId: fragment!.id, passId: null, passKey: 'TARGETED' as const,
      claim: `They pay $${300 + i} per cleaning (${i}).`, claimType: 'SOURCED_FACT' as const, sourceUrl: `https://example.org/${i}`, sourceTitle: 'Survey',
      sourcePublisher: 'Assoc', sourceDate: '2026-09-01', evidenceExcerpt: 'x', evidenceLocator: 'x', evidenceLane: 'payer',
      retrievedAt: '2026-10-07T12:00:00.000Z', confidence: 0.8, validationState: 'SOURCED' as const, validationDetail: null,
      sourced: true, accepted: true, rejectionReason: null, contentHash: `diag:${i}:${qualifier}`,
      structuralFinding: 'UNIT_ECONOMIC' as const, structuralSubject: 'price_per_unit', structuralQualifier: qualifier, structuralAmountCents: (300 + i) * 100,
    })),
  );
}

describe('census DIAG', () => {
  it('reads standing research authority outside active sprints, including a project without a map', async () => {
    const standing = await createProject({ name: 'Standing discovery without a map' });
    const expired = await createProject({ name: 'Expired discovery grant' });
    const mapped = await createProject({ name: 'Standing discovery with a map' });
    await seedSubject({ projectId: mapped.id, name: 'Commercial laundry services', actorRef: ownerId });
    const now = new Date();
    const past = new Date(now.getTime() - 3600_000).toISOString();
    const issue = (projectId: string, expiresAt: string | null) => createGoal({
      projectId, ownerUserId: ownerId, createdByUserId: ownerId, name: 'Commercial research',
      allowedWork: ['RESEARCH'], maxMissions: 4, maxFragments: 12, maxConcurrent: 2, maxProbes: 2,
      startsAt: past, expiresAt,
    });
    await issue(standing.id, null);
    await issue(mapped.id, null);
    await issue(expired.id, new Date(now.getTime() - 1000).toISOString());
    await issue(projectId, null);

    const scopes = await standingDiscoveryAuthority(now);
    expect(scopes).toHaveLength(2);
    expect(scopes).toEqual(expect.arrayContaining([
      { projectId: standing.id, liveNodes: 0, kernelSkip: expect.stringContaining('no map') },
      { projectId: mapped.id, liveNodes: 1, kernelSkip: null },
    ]));
  });

  it('keeps a mapped project without a cash sprint in the bounded sample', async () => {
    const standing = await createProject({ name: 'Standing industry map' });
    const standingId = 'prj_zz_census_standing';
    await getDb().run('UPDATE projects SET id = ? WHERE id = ?', [standingId, standing.id]);
    await seedSubject({ projectId: standingId, name: 'Commercial laundry services', actorRef: ownerId });

    expect(await diagProjectIds(1)).toEqual([standingId]);
    expect(await diagProjectIds(2)).toEqual([standingId, projectId]);
  });

  it('reports the back-fill pool as the writer computes it, with each rejection’s reason, and writes nothing', async () => {
    const root = await seedSubject({ projectId, name: 'Food service', actorRef: ownerId });
    await seedSubject({ projectId, name: 'Independent restaurants', kind: 'BUYER_TYPE', parentId: root.node.id, actorRef: ownerId });
    await unitEconomicClaims(['independent restaurant', 'independent restaurants', 'Hospitals', null]);

    expect(await diagProjectIds()).toContain(projectId);
    const diag = await diagProject(projectId);
    expect(diag.errors).toEqual([]);
    expect(diag.cashMode).toEqual({ exists: true, state: 'ACTIVE' });
    expect(diag.kernelSkips).toBeNull();
    expect(diag.kernelAuthority).toMatchObject({ allowed: true, basis: 'SPRINT' });
    expect(diag.knowledgeResearch).toMatchObject({ allowed: true, basis: 'SPRINT' });
    expect(diag.backfill).toMatchObject({ hasBuyerTypes: true, unitEconomicRead: 4, read: 4, candidates: 2, candidatesBySource: { UNIT_ECONOMIC: 2 }, rejected: 2 });
    if ('error' in diag.backfill) throw new Error(diag.backfill.error);
    expect(diag.backfill.topReasons).toEqual(
      expect.arrayContaining([
        { reason: 'UNIT_ECONOMIC: buyer qualifier matches no mapped buyer type', n: 1 },
        { reason: 'UNIT_ECONOMIC: claim names no buyer qualifier', n: 1 },
      ]),
    );
    expect(diag.backfill.topUnmatchedBuyers).toEqual([{ buyer: 'Hospitals', n: 1 }]);
    const lines = diagLines(diag);
    expect(lines.some((line) => line.includes('backfillRejected') && line.includes('matches no mapped buyer type'))).toBe(true);
    expect(lines.some((line) => line.includes('backfillUnmatchedBuyer') && line.includes('Hospitals'))).toBe(true);

    // A dry run: nothing filed — and the writer then files exactly the two candidates.
    expect(await listProjectConstructionFacts(projectId)).toHaveLength(0);
    expect((await backfillClaimFacts(projectId)).filed).toHaveLength(2);
  });

  it('names why nothing opens once the sprint is wound down with no standing grant', async () => {
    await setLifecycle({ projectId, to: 'WINDING_DOWN', actorUserId: ownerId, reason: 'the sprint is over' });
    const diag = await diagProject(projectId);
    expect(diag.cashMode.state).toBe('WINDING_DOWN');
    expect(diag.standingGrant.live).toBe(false);
    expect(diag.kernelAuthority.allowed).toBe(false);
    expect(diag.knowledgeResearch.allowed).toBe(false);
    expect(diag.knowledgeResearch.reason).toContain('No standing research grant');
    expect(diag.backfill).toMatchObject({ hasBuyerTypes: false, read: 0, candidates: 0 });
    expect(diag.constructedRounds24h).toEqual({});
    const lines = diagLines(diag);
    expect(lines).toContain(`DIAG ${projectId} cashMode WINDING_DOWN`);
    expect(lines.some((line) => line.includes('knowledgeResearch REFUSED') && line.includes('No standing research grant'))).toBe(true);
    expect(lines.some((line) => line.includes('buyerTypes=NONE'))).toBe(true);
  });
});
