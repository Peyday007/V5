/**
 * PLAN_REVIEW_V1 parks a bin whose review item no worker can complete.
 *
 * Reproduces ORIGINATED:FAILURE_PATTERN:plan-review:the-bin-used-all-n-attempts-without-sati:
 * a planning review bin whose PLAN_VERIFY item had FAILED (or sat QUEUED with its attempts
 * spent) was answered RETRY — "claim it with brain_bin_next_item" — on every activation
 * until the bin's own six attempts ran out, when nothing any worker did could satisfy it.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { createBin, getBin } from '../server/repos/bins.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { reconcileBins, reopenParkedBin } from '../server/services/bins/service.ts';
import { judgePlanReview, planReviewItemParkReason, type PlanReviewItem } from '../server/services/bins/contracts.ts';
import type { BinManifest } from '../server/domain/types.ts';
import { freshProject } from './helpers.ts';

const item = (over: Partial<PlanReviewItem> = {}): PlanReviewItem => ({
  id: 'wki_review0000000000000001',
  workType: 'PLAN_VERIFY',
  state: 'QUEUED',
  attemptCount: 0,
  maxAttempts: 3,
  ...over,
});

const RETRY_REASON = 'claim it with brain_bin_next_item';

describe('PLAN_REVIEW_V1 on an item no worker can complete', () => {
  it('answers HUMAN, not RETRY, when the PLAN_VERIFY item has FAILED', () => {
    const verdict = judgePlanReview([item({ state: 'FAILED', attemptCount: 3 })]);
    expect(verdict.satisfied).toBe(false);
    expect(verdict.disposition).toBe('HUMAN');
    expect(verdict.reasons.join(' ')).toContain('PLAN_VERIFY');
    expect(verdict.reasons.join(' ')).toContain('FAILED');
    expect(verdict.reasons.join(' ')).not.toContain(RETRY_REASON);
  });

  it('answers HUMAN when the item is QUEUED with its attempts spent, which the queue never hands out again', () => {
    const verdict = judgePlanReview([item({ state: 'QUEUED', attemptCount: 3, maxAttempts: 3 })]);
    expect(verdict.disposition).toBe('HUMAN');
    expect(verdict.reasons.join(' ')).toContain('3 of 3');
    expect(verdict.reasons.join(' ')).not.toContain(RETRY_REASON);
  });

  it('answers HUMAN when any item is beyond a worker, since the bin could then never be satisfied', () => {
    const verdict = judgePlanReview([item({ id: 'wki_a', state: 'FAILED' }), item({ id: 'wki_b', workType: 'PLAN_REVIEW' })]);
    expect(verdict.disposition).toBe('HUMAN');
  });
});

describe('controls: the rule lowers no gate', () => {
  it('still answers RETRY, with the existing instruction, for a claimable QUEUED item', () => {
    const verdict = judgePlanReview([item({ attemptCount: 1 })]);
    expect(verdict.disposition).toBe('RETRY');
    expect(verdict.reasons.join(' ')).toContain(RETRY_REASON);
  });

  it('never parks a LEASED item, even on its last attempt: that is a live worker', () => {
    expect(planReviewItemParkReason(item({ state: 'LEASED', attemptCount: 3, maxAttempts: 3 }))).toBeNull();
    expect(judgePlanReview([item({ state: 'LEASED', attemptCount: 3, maxAttempts: 3 })]).disposition).toBe('RETRY');
  });

  it('is satisfied only when every item SUCCEEDED or was CANCELLED', () => {
    expect(judgePlanReview([item({ state: 'SUCCEEDED' })]).disposition).toBe('SATISFIED');
    expect(judgePlanReview([item({ state: 'SUCCEEDED' }), item({ id: 'wki_c', state: 'CANCELLED' })]).satisfied).toBe(true);
    expect(judgePlanReview([item({ state: 'SUCCEEDED' }), item({ id: 'wki_d', state: 'FAILED' })]).satisfied).toBe(false);
  });

  it('still answers HUMAN for a bin with no review item', () => {
    const verdict = judgePlanReview([]);
    expect(verdict.disposition).toBe('HUMAN');
    expect(verdict.reasons[0]).toContain('no review item');
  });

  it('is deterministic: the same rows give the same verdict', () => {
    const rows = [item({ state: 'FAILED' })];
    expect(judgePlanReview(rows)).toEqual(judgePlanReview(rows));
  });
});

/*
 * The reconcile tick parks such a bin before a check-in deals it (repair F2): the HUMAN verdict used to act only when
 * a worker reached brain_bin_complete or the exhaustion sweep ran, so each one still cost an activation.
 */
describe('PLAN_REVIEW_V1 bins are parked by the reconcile tick, not by a dealt worker', () => {
  let projectId = '';
  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
  });

  const manifest = (): BinManifest => ({
    objective: 'Independent review of one plan revision.',
    why: 'A plan is published only after an independent reviewer passes it.',
    lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
    units: [],
    acceptableSources: [],
    excludedSources: [],
    evidence: ['the recorded review'],
    outputs: ['one brain_planning_review record'],
    authorizedActions: ['claim the bin\'s one item with brain_bin_next_item'],
    prohibitedActions: ['reviewing work this worker wrote'],
    budgetUnits: 1,
    retry: { maxAttempts: 6, backoffSeconds: 60 },
    stoppingConditions: ['the item is complete'],
  });

  async function reviewBin(itemState: 'QUEUED' | 'FAILED' | null, attempts = 0): Promise<string> {
    const bin = await createBin({
      projectId,
      kind: 'PLAN_REVIEW',
      title: 'Review a revision',
      objective: 'Independent review of one plan revision.',
      manifest: manifest(),
      completionContract: 'PLAN_REVIEW_V1',
      maxAttempts: 6,
      ready: true,
      createdByType: 'SYSTEM',
      createdById: 'test',
    });
    if (itemState) {
      const item = await enqueueWork({ projectId, workType: 'PLAN_VERIFY', binId: bin.id, maxAttempts: 3, createdByType: 'SYSTEM', createdById: 'test' } as Parameters<typeof enqueueWork>[0]);
      await getDb().run('UPDATE work_items SET state = ?, attempt_count = ? WHERE id = ?', [itemState, attempts, item.id]);
    }
    return bin.id;
  }

  it('parks a READY bin whose PLAN_VERIFY item has FAILED, with attempts still unspent', async () => {
    const binId = await reviewBin('FAILED', 3);
    const report = await reconcileBins(projectId);
    const bin = (await getBin(binId))!;
    expect(bin.state).toBe('NEEDS_HUMAN');
    expect(bin.attemptCount).toBe(0);
    expect(bin.terminalReason).toContain('FAILED');
    expect(bin.terminalReason).not.toContain(RETRY_REASON);
    expect(report.details.some((d) => d.binId === binId && d.disposition === 'NEEDS_HUMAN')).toBe(true);
  });

  it('parks a READY bin whose item is QUEUED with its attempts spent', async () => {
    const binId = await reviewBin('QUEUED', 3);
    await reconcileBins(projectId);
    expect((await getBin(binId))!.state).toBe('NEEDS_HUMAN');
  });

  it('does not reopen it on the next tick, and refuses a reopen while the item is still beyond a worker', async () => {
    const binId = await reviewBin('FAILED', 3);
    await reconcileBins(projectId);
    await reconcileBins(projectId);
    expect((await getBin(binId))!.state).toBe('NEEDS_HUMAN');
    const outcome = await reopenParkedBin({ binId, operator: 'test', reason: 'try again' });
    expect(outcome.ok).toBe(false);
  });

  it('leaves a bin with a claimable item READY', async () => {
    const binId = await reviewBin('QUEUED', 1);
    await reconcileBins(projectId);
    expect((await getBin(binId))!.state).toBe('READY');
  });

  it('leaves a bin whose item is not yet enqueued READY: that is the instant of its own creation', async () => {
    const binId = await reviewBin(null);
    await reconcileBins(projectId);
    expect((await getBin(binId))!.state).toBe('READY');
  });
});
