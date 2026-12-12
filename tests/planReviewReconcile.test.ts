/**
 * A plan review bin whose one item is being worked is not a decision for a person.
 *
 * Production, one week to 2026-12-12: 36 of 43 PLAN_REVIEW bins that ended did
 * so NEEDS_HUMAN with "The bin used all 6 attempts without satisfying
 * PLAN_REVIEW_V1 v1. Outstanding: The PLAN_CONTINUE item is not complete".
 * `reviewBin` leaves the item claimable directly (`brain_claim_work`), and such
 * a claim credits the bin only when the item completes, so `reconcileBins`
 * parked bins whose item was held under a live lease. The research-packet
 * exemption (WORK_IN_PROGRESS_ELSEWHERE) already said why that is wrong; it
 * now says it for PLAN_REVIEW_V1 too, and a lapsed lease escalates as before.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createWorker } from '../server/repos/identity.ts';
import { createBin, getBin } from '../server/repos/bins.ts';
import { enqueueWork, MAX_LEASE_MS } from '../server/repos/workQueue.ts';
import { reconcileBins } from '../server/services/bins/service.ts';
import type { BinManifest } from '../server/domain/types.ts';

let fixture: TestProject;
let binId = '';
let itemId = '';

function manifest(): BinManifest {
  return {
    objective: 'Review one plan revision.',
    why: 'a reconcile test',
    lineage: { projectId: fixture.project.id, layerId: null, goal: null, orchestrationId: null },
    units: [],
    acceptableSources: [],
    excludedSources: [],
    evidence: ['the review recorded against the exact revision'],
    outputs: ['one brain_planning_review record'],
    authorizedActions: ['claim the bin\'s one item with brain_bin_next_item'],
    prohibitedActions: ['reviewing work this worker wrote'],
    budgetUnits: 1,
    retry: { maxAttempts: 6, backoffSeconds: 60 },
    stoppingConditions: ['the item is complete'],
  };
}

beforeEach(async () => {
  fixture = await freshProject();
  const bin = await createBin({
    projectId: fixture.project.id,
    kind: 'PLAN_REVIEW',
    title: 'Review plan revision rev_x',
    objective: 'Review one plan revision.',
    manifest: manifest(),
    completionContract: 'PLAN_REVIEW_V1',
    workloadClass: 'RESEARCH_PLAN_REVIEW_V1',
    maxAttempts: 6,
    ready: true,
    createdByType: 'SYSTEM',
    createdById: 'test',
  });
  binId = bin.id;
  const item = await enqueueWork({
    projectId: fixture.project.id,
    binId,
    workType: 'PLAN_CONTINUE',
    payload: { goalId: 'goal_x' },
    requiredScopes: ['project:read', 'queue:complete'],
    createdByType: 'SYSTEM',
  });
  itemId = item.id;
  // Every attempt spent, nobody holds the bin: exactly what reconcileBins acts on.
  await getDb().run('UPDATE bins SET attempt_count = max_attempts WHERE id = ?', [binId]);
});

async function leaseItemElsewhere(expiresAt: string, leasedAt: string = new Date().toISOString()): Promise<void> {
  const elsewhere = await createWorker({
    name: `elsewhere-${Math.random().toString(36).slice(2, 8)}`,
    createdByType: 'SYSTEM',
    createdById: 'test',
  });
  const now = new Date().toISOString();
  await getDb().run(
    `UPDATE work_items SET state = 'LEASED', worker_id = ?, lease_id = 'wls_elsewhere',
       leased_at = ?, heartbeat_at = ?, lease_expires_at = ?, attempt_count = 1
      WHERE id = ?`,
    [elsewhere.id, leasedAt, now, expiresAt, itemId],
  );
}

describe('an exhausted PLAN_REVIEW_V1 bin', () => {
  it('is left WORK_IN_PROGRESS_ELSEWHERE while its item is under a live lease', async () => {
    await leaseItemElsewhere(new Date(Date.now() + 60 * 60_000).toISOString());

    const report = await reconcileBins(fixture.project.id);

    const detail = report.details.find((d) => d.binId === binId);
    expect(detail?.disposition).toBe('WORK_IN_PROGRESS_ELSEWHERE');
    expect(report.details.some((d) => d.binId === binId && d.disposition === 'NEEDS_HUMAN')).toBe(false);
    expect((await getBin(binId))!.state).toBe('READY');
  });

  it('is escalated NEEDS_HUMAN as before once the lease has lapsed', async () => {
    await leaseItemElsewhere(new Date(Date.now() - 1000).toISOString());

    const report = await reconcileBins(fixture.project.id);

    const detail = report.details.find((d) => d.binId === binId);
    expect(detail?.disposition).toBe('NEEDS_HUMAN');
    expect(detail?.reason).toContain('The bin used all 6 attempts without satisfying PLAN_REVIEW_V1 v1.');
    expect(detail?.reason).toContain('The PLAN_CONTINUE item is not complete');
    expect((await getBin(binId))!.state).toBe('NEEDS_HUMAN');
  });

  it('is escalated NEEDS_HUMAN when a lease kept alive by heartbeats has outlived one maximum lease window', async () => {
    // Taken over an hour ago and still being renewed: a holder that heartbeats
    // without ever completing must not keep an exhausted bin from a person.
    await leaseItemElsewhere(
      new Date(Date.now() + 5 * 60_000).toISOString(),
      new Date(Date.now() - MAX_LEASE_MS - 60_000).toISOString(),
    );

    const report = await reconcileBins(fixture.project.id);

    const detail = report.details.find((d) => d.binId === binId);
    expect(detail?.disposition).toBe('NEEDS_HUMAN');
    expect(detail?.reason).toContain('The PLAN_CONTINUE item is not complete');
    expect((await getBin(binId))!.state).toBe('NEEDS_HUMAN');
  });

  it('is escalated NEEDS_HUMAN as before when nobody holds its item', async () => {
    const report = await reconcileBins(fixture.project.id);
    expect(report.details.find((d) => d.binId === binId)?.disposition).toBe('NEEDS_HUMAN');
  });
});
