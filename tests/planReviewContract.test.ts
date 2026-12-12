/**
 * PLAN_REVIEW_V1 must tell an item a worker can still take from one nobody can.
 *
 * The failure this file is written from (ORIGINATED:FAILURE_PATTERN:plan-review:
 * the-bin-used-all-n-attempts-without-sati): 46 of 114 PLAN_REVIEW bins that
 * ended in seven days ended NEEDS_HUMAN with "The bin used all 6 attempts
 * without satisfying PLAN_REVIEW_V1 v1. Outstanding: The PLAN_CONTINUE item is
 * not complete: claim it with brain_bin_next_item…". `evaluatePlanReview`
 * treated every item that was not SUCCEEDED or CANCELLED as open and answered
 * RETRY with that sentence, including an item that had FAILED or was QUEUED
 * past its own attempt ceiling. No worker can claim either of those
 * (`openWorkForSession` and `claimWork` skip them), so every assignment
 * of the bin was a wasted activation until its attempts ran out.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createBin, getBin } from '../server/repos/bins.ts';
import { claimWork, enqueueWork } from '../server/repos/workQueue.ts';
import { createWorker, grantMembership } from '../server/repos/identity.ts';
import { evaluateContract } from '../server/services/bins/contracts.ts';
import type { Bin } from '../server/domain/types.ts';

const RETRY_SENTENCE = /item is not complete: claim it with brain_bin_next_item/;

describe('PLAN_REVIEW_V1 and an item no worker can claim', () => {
  let projectId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
  });
  afterEach(async () => {
    await teardown();
  });

  async function reviewBinWith(
    workType: 'PLAN_CONTINUE' | 'PLAN_REVIEW' | 'PLAN_VERIFY',
    shape: { state: 'QUEUED' | 'LEASED' | 'FAILED' | 'SUCCEEDED' | 'CANCELLED'; attemptCount: number; maxAttempts: number },
  ): Promise<{ bin: Bin; itemId: string }> {
    const created = await createBin({
      projectId,
      kind: 'PLAN_REVIEW',
      title: `One ${workType} item`,
      objective: 'Answer the one planning item this bin carries.',
      manifest: {
        objective: 'Answer the one planning item this bin carries.',
        why: 'Fixture for the PLAN_REVIEW_V1 contract.',
        lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
        units: [],
        acceptableSources: [],
        excludedSources: [],
        evidence: ['the item completed'],
        outputs: ['one completed item'],
        authorizedActions: ['claim the bin\'s one item'],
        prohibitedActions: ['anything else'],
        budgetUnits: 1,
        retry: { maxAttempts: 6, backoffSeconds: 60 },
        stoppingConditions: ['the item is complete'],
      },
      completionContract: 'PLAN_REVIEW_V1',
      maxAttempts: 6,
      createdByType: 'SYSTEM',
      createdById: 'test',
    });
    const item = await enqueueWork({
      projectId,
      workType,
      payload: { goalId: 'wst_fixture' },
      binId: created.id,
      maxAttempts: shape.maxAttempts,
      createdByType: 'SYSTEM',
      createdById: 'test',
    });
    if (shape.state === 'LEASED') {
      // A real lease, held by another worker, through the queue's own claim.
      await getDb().run(`UPDATE work_items SET attempt_count = ? WHERE id = ?`, [shape.attemptCount - 1, item.id]);
      const worker = await createWorker({ name: 'elsewhere', createdByType: 'SYSTEM', createdById: 'test' });
      await grantMembership({
        principalType: 'WORKER',
        principalId: worker.id,
        projectId,
        role: 'MEMBER',
        scopes: ['project:read', 'queue:claim'],
        grantedByType: 'SYSTEM',
        grantedById: 'test',
      });
      const claimed = await claimWork({
        workerId: worker.id,
        scopes: [{ projectId, scopes: ['project:read', 'queue:claim'] }],
        bin: { id: created.id, orchestrationId: null },
        leaseMs: 10 * 60_000,
      });
      expect(claimed.map((c) => c.workItemId)).toEqual([item.id]);
    } else {
      await getDb().run(`UPDATE work_items SET state = ?, attempt_count = ? WHERE id = ?`, [
        shape.state,
        shape.attemptCount,
        item.id,
      ]);
    }
    const bin = await getBin(created.id);
    return { bin: bin!, itemId: item.id };
  }

  it.each(['PLAN_CONTINUE', 'PLAN_REVIEW', 'PLAN_VERIFY'] as const)(
    'a FAILED %s item is not answered with "claim it": no worker can, so the bin is a decision now',
    async (workType) => {
      const { bin, itemId } = await reviewBinWith(workType, { state: 'FAILED', attemptCount: 3, maxAttempts: 3 });
      const verdict = await evaluateContract(bin);
      expect(verdict.satisfied).toBe(false);
      expect(verdict.disposition).toBe('HUMAN');
      expect(verdict.reasons.join(' ')).not.toMatch(RETRY_SENTENCE);
      expect(verdict.reasons.join(' ')).toContain(itemId);
      expect(verdict.reasons.join(' ')).toContain('FAILED');
    },
  );

  it('a QUEUED item past its own attempt ceiling is not answered with "claim it"', async () => {
    const { bin, itemId } = await reviewBinWith('PLAN_CONTINUE', { state: 'QUEUED', attemptCount: 3, maxAttempts: 3 });
    const verdict = await evaluateContract(bin);
    expect(verdict.satisfied).toBe(false);
    expect(verdict.disposition).toBe('HUMAN');
    expect(verdict.reasons.join(' ')).not.toMatch(RETRY_SENTENCE);
    expect(verdict.reasons.join(' ')).toContain(itemId);
    expect(verdict.reasons.join(' ')).toContain('3/3');
  });

  it('a QUEUED item with attempts left is still RETRY with the claim instruction', async () => {
    const { bin } = await reviewBinWith('PLAN_CONTINUE', { state: 'QUEUED', attemptCount: 1, maxAttempts: 3 });
    const verdict = await evaluateContract(bin);
    expect(verdict.disposition).toBe('RETRY');
    expect(verdict.reasons.join(' ')).toMatch(RETRY_SENTENCE);
  });

  it('a LEASED item is still RETRY, even on its last attempt: it is being worked', async () => {
    const { bin } = await reviewBinWith('PLAN_CONTINUE', { state: 'LEASED', attemptCount: 3, maxAttempts: 3 });
    const verdict = await evaluateContract(bin);
    expect(verdict.disposition).toBe('RETRY');
    expect(verdict.reasons.join(' ')).toMatch(RETRY_SENTENCE);
  });

  it('a LEASED item whose lease lapsed on its last attempt is not answered with "claim it": no worker can reclaim it', async () => {
    const { bin, itemId } = await reviewBinWith('PLAN_CONTINUE', { state: 'LEASED', attemptCount: 3, maxAttempts: 3 });
    await getDb().run(`UPDATE work_items SET lease_expires_at = ? WHERE id = ?`, ['2000-01-01T00:00:00.000Z', itemId]);
    const verdict = await evaluateContract(bin);
    expect(verdict.satisfied).toBe(false);
    expect(verdict.disposition).toBe('HUMAN');
    expect(verdict.reasons.join(' ')).not.toMatch(RETRY_SENTENCE);
    expect(verdict.reasons.join(' ')).toContain(itemId);
    expect(verdict.reasons.join(' ')).toContain('lapsed lease');
    expect(verdict.reasons.join(' ')).toContain('3/3');
  });

  it('a LEASED item whose lease lapsed with attempts left is still RETRY: the queue reclaims it', async () => {
    const { bin, itemId } = await reviewBinWith('PLAN_CONTINUE', { state: 'LEASED', attemptCount: 2, maxAttempts: 3 });
    await getDb().run(`UPDATE work_items SET lease_expires_at = ? WHERE id = ?`, ['2000-01-01T00:00:00.000Z', itemId]);
    const verdict = await evaluateContract(bin);
    expect(verdict.disposition).toBe('RETRY');
    expect(verdict.reasons.join(' ')).toMatch(RETRY_SENTENCE);
  });

  it('no bar is lowered: SUCCEEDED or CANCELLED items alone satisfy it, an unworkable item never does', async () => {
    const done = await reviewBinWith('PLAN_CONTINUE', { state: 'SUCCEEDED', attemptCount: 1, maxAttempts: 3 });
    expect((await evaluateContract(done.bin)).satisfied).toBe(true);
    const failed = await reviewBinWith('PLAN_CONTINUE', { state: 'FAILED', attemptCount: 3, maxAttempts: 3 });
    expect((await evaluateContract(failed.bin)).satisfied).toBe(false);
  });

  it('the verdict is deterministic: evaluating twice answers the same', async () => {
    const { bin } = await reviewBinWith('PLAN_CONTINUE', { state: 'FAILED', attemptCount: 3, maxAttempts: 3 });
    const first = await evaluateContract(bin);
    const second = await evaluateContract(bin);
    expect(second).toEqual(first);
  });
});
