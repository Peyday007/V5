/**
 * A plan review whose bin ran out of attempts while the review was being done.
 *
 * Production, the 7 days to 2026-12-06: 46 of 114 PLAN_REVIEW bins that ended
 * ended NEEDS_HUMAN reading "The bin used all 6 attempts without satisfying
 * PLAN_REVIEW_V1 v1. Outstanding: The PLAN_CONTINUE item is not complete: claim
 * it with brain_bin_next_item…".
 *
 * The cause these tests pin: while one session holds the bin's single item
 * under a live lease, every other holder of the bin is handed nothing —
 * `openWorkForSession` answers WAIT and `recordWithheld` writes NOT_CLAIMABLE,
 * which `creditRefusedAssignments` rightly does not give back — so each of
 * those assignments costs the bin an attempt. At the ceiling `reconcileBins`
 * escalated it to a person, although the review was progressing. Its
 * WORK_IN_PROGRESS_ELSEWHERE exemption covered research packets only.
 *
 * The second recorded path — assignments handed back NOT_THIS_SESSION because
 * the admission rule refused every item — is already answered by
 * `creditRefusedAssignments`, and the test below proves it for this contract
 * rather than changing it.
 *
 * And the bar stays where it was: an exhausted review bin whose item nobody
 * holds is still escalated with the existing reason.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createBin, getBin, recordBinEvent } from '../server/repos/bins.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { PLAN_REVIEW_HOLD_CEILING_MS, reconcileBins } from '../server/services/bins/service.ts';
import { createWorker } from '../server/repos/identity.ts';

const MAX_ATTEMPTS = 6;

describe('an exhausted PLAN_REVIEW_V1 bin', () => {
  let projectId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
  });
  afterEach(async () => {
    await teardown();
  });

  /** The bin `reviewBin` makes, carrying one PLAN_CONTINUE item, with every attempt spent. */
  async function exhaustedReviewBin(): Promise<{ binId: string; itemId: string }> {
    const bin = await createBin({
      projectId,
      kind: 'PLAN_REVIEW',
      title: 'Continue plan revision rev_test',
      objective: 'Continue the plan from the recorded revision.',
      manifest: {
        objective: 'Continue the plan from the recorded revision.',
        why: 'A plan is published only after a reviewer other than its author passes the exact revision Brain checked.',
        lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
        units: [],
        acceptableSources: ['brain_planning_state and brain_planning_context for the goal'],
        excludedSources: [],
        evidence: ['the review recorded by this worker against the exact revision named'],
        outputs: ['one brain_planning_review record'],
        authorizedActions: ["claim the bin's one item with brain_bin_next_item"],
        prohibitedActions: ['changing the plan, the goal or its terms'],
        budgetUnits: 1,
        retry: { maxAttempts: MAX_ATTEMPTS, backoffSeconds: 60 },
        stoppingConditions: ['the item is complete'],
      },
      completionContract: 'PLAN_REVIEW_V1',
      workloadClass: 'RESEARCH_PLAN_REVIEW_V1',
      maxAttempts: MAX_ATTEMPTS,
      priority: 9,
      ready: true,
      createdByType: 'SYSTEM',
      createdById: 'session-planning',
    });
    const item = await enqueueWork({
      projectId,
      binId: bin.id,
      workType: 'PLAN_CONTINUE',
      payload: { goalId: 'goal_test', revisionId: 'rev_test' },
      requiredScopes: ['project:read', 'queue:complete'],
      createdByType: 'SYSTEM',
      createdById: 'session-planning',
    });
    // Six assignments that each found the item held elsewhere and claimed nothing.
    await getDb().run('UPDATE bins SET attempt_count = ?, lease_generation = ? WHERE id = ?', [
      MAX_ATTEMPTS,
      MAX_ATTEMPTS,
      bin.id,
    ]);
    return { binId: bin.id, itemId: item.id };
  }

  /** Claimed at `leasedAt` (default: just now) and, by heartbeats, held until `expiresAt`. */
  async function leaseItem(itemId: string, expiresAt: string, leasedAt: string | null = new Date().toISOString()): Promise<void> {
    const reviewer = await createWorker({ name: 'reviewer-elsewhere', createdByType: 'SYSTEM', createdById: 'test' });
    await getDb().run(
      `UPDATE work_items SET state = 'LEASED', worker_id = ?, lease_id = ?, leased_at = ?, heartbeat_at = ?,
              lease_expires_at = ?, attempt_count = 1
        WHERE id = ?`,
      [reviewer.id, 'wls_elsewhere', leasedAt, leasedAt, expiresAt, itemId],
    );
  }

  it('is not escalated while its PLAN_CONTINUE item is under a live lease to another worker (case a)', async () => {
    const { binId, itemId } = await exhaustedReviewBin();
    await leaseItem(itemId, new Date(Date.now() + 10 * 60_000).toISOString());

    const report = await reconcileBins(projectId);

    const detail = report.details.find((d) => d.binId === binId);
    expect(detail?.disposition).toBe('WORK_IN_PROGRESS_ELSEWHERE');
    expect(detail?.reason).toContain(itemId);
    expect(report.escalated).toBe(0);
    const after = await getBin(binId);
    expect(after?.state).toBe('READY');
    expect(after?.attemptCount).toBe(MAX_ATTEMPTS); // no ceiling raised
  });

  it('is escalated, naming the hold, when one claim has been heartbeated past the ceiling without completing (F2)', async () => {
    const { binId, itemId } = await exhaustedReviewBin();
    // Claimed long ago and kept alive by heartbeats: the lease is live, the review is not moving.
    const claimed = new Date(Date.now() - PLAN_REVIEW_HOLD_CEILING_MS - 60_000).toISOString();
    await leaseItem(itemId, new Date(Date.now() + 10 * 60_000).toISOString(), claimed);

    const report = await reconcileBins(projectId);

    const detail = report.details.find((d) => d.binId === binId);
    expect(detail?.disposition).toBe('NEEDS_HUMAN');
    expect(detail?.reason).toContain(
      `The bin used all ${MAX_ATTEMPTS} attempts without satisfying PLAN_REVIEW_V1 v1. Outstanding: The PLAN_CONTINUE item is not complete`,
    );
    expect(detail?.reason).toContain(`item ${itemId} has been held under one claim since ${claimed}`);
    expect(report.escalated).toBe(1);
    expect((await getBin(binId))?.state).toBe('NEEDS_HUMAN');
  });

  it('is still left alone just inside the ceiling', async () => {
    const { binId, itemId } = await exhaustedReviewBin();
    const claimed = new Date(Date.now() - PLAN_REVIEW_HOLD_CEILING_MS + 5 * 60_000).toISOString();
    await leaseItem(itemId, new Date(Date.now() + 10 * 60_000).toISOString(), claimed);

    const report = await reconcileBins(projectId);

    expect(report.details.find((d) => d.binId === binId)?.disposition).toBe('WORK_IN_PROGRESS_ELSEWHERE');
    expect((await getBin(binId))?.state).toBe('READY');
  });

  it('is escalated with the existing reason once that lease has lapsed with nothing completed', async () => {
    const { binId, itemId } = await exhaustedReviewBin();
    await leaseItem(itemId, '2000-01-01T00:00:00.000Z');

    const report = await reconcileBins(projectId);

    const detail = report.details.find((d) => d.binId === binId);
    expect(detail?.disposition).toBe('NEEDS_HUMAN');
    expect(detail?.reason).toContain(
      `The bin used all ${MAX_ATTEMPTS} attempts without satisfying PLAN_REVIEW_V1 v1. Outstanding: The PLAN_CONTINUE item is not complete`,
    );
    expect((await getBin(binId))?.state).toBe('NEEDS_HUMAN');
  });

  it('is escalated with the existing reason when its item is queued and nobody holds it', async () => {
    const { binId } = await exhaustedReviewBin();

    const report = await reconcileBins(projectId);

    const detail = report.details.find((d) => d.binId === binId);
    expect(detail?.disposition).toBe('NEEDS_HUMAN');
    expect(detail?.reason).toContain('Outstanding: The PLAN_CONTINUE item is not complete');
    expect((await getBin(binId))?.state).toBe('NEEDS_HUMAN');
  });

  it('gets back assignments the admission rule handed back NOT_THIS_SESSION, and is not escalated (case b)', async () => {
    const { binId } = await exhaustedReviewBin();
    for (let generation = 1; generation <= MAX_ATTEMPTS; generation += 1) {
      await recordBinEvent({
        eventType: 'BIN_ITEM_WITHHELD',
        binId,
        projectId,
        workerId: `wkr_author_${generation}`,
        leaseId: `bls_${generation}`,
        leaseGeneration: generation,
        measures: { openItems: 1, refusedItems: 1 },
        outcome: 'REFUSED_BY_ADMISSION',
        reason: 'PLAN_CONTINUE: this worker wrote the work under review',
      });
    }

    const report = await reconcileBins(projectId);

    expect(report.escalated).toBe(0);
    expect(report.details.find((d) => d.binId === binId)?.disposition).not.toBe('NEEDS_HUMAN');
    const after = await getBin(binId);
    expect(after?.state).toBe('READY');
    expect(after!.attemptCount).toBeLessThan(MAX_ATTEMPTS);
  });
});
