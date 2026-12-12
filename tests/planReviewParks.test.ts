/**
 * PLAN_REVIEW_V1 parks a bin whose review item no worker can complete.
 *
 * Reproduces ORIGINATED:FAILURE_PATTERN:plan-review:the-bin-used-all-n-attempts-without-sati:
 * a planning review bin whose PLAN_VERIFY item had FAILED (or sat QUEUED with its attempts
 * spent) was answered RETRY — "claim it with brain_bin_next_item" — on every activation
 * until the bin's own six attempts ran out, when nothing any worker did could satisfy it.
 */
import { describe, expect, it } from 'vitest';
import { judgePlanReview, planReviewItemParkReason, type PlanReviewItem } from '../server/services/bins/contracts.ts';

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
