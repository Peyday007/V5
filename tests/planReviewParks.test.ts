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

/*
 * The verdict above only acted when a worker had already been dealt the bin
 * (`requestCompletion`) or its attempts were gone (the exhaustion sweep), so a
 * check-in still dealt one activation that could only end RETRY. Admission —
 * the read a check-in asks of every candidate before the lease — now parks it.
 */
describe('PLAN_REVIEW_V1 is parked before it is dealt, not after', () => {
  async function setup() {
    const { freshProject } = await import('./helpers.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { createBin, getBin } = await import('../server/repos/bins.ts');
    const { enqueueWork } = await import('../server/repos/workQueue.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { binAdmission } = await import('../server/services/bins/service.ts');
    const fixture = await freshProject();
    const projectId = fixture.project.id;
    const workerId = (await createWorker({ name: 'plan-reviewer', createdByType: 'SYSTEM', createdById: 't' })).id;
    const principal = {
      type: 'WORKER',
      id: workerId,
      handle: workerId,
      displayName: workerId,
      isBrainAdmin: false,
      mustChangePassword: false,
      credentialId: `cred_${workerId}`,
      authMethod: 'WORKER_BEARER',
      memberships: [{ projectId, role: null, scopes: ['queue:read', 'queue:claim', 'queue:complete'], active: true }],
      requestId: 'req',
    } as unknown as import('../server/domain/types.ts').Principal;
    const bin = await createBin({
      projectId,
      kind: 'PLAN_REVIEW',
      title: 'Review plan revision r1',
      objective: 'Review one revision.',
      manifest: {
        objective: 'Review one revision.',
        why: 'a park test',
        independentOf: [],
        lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
        units: [],
        acceptableSources: [],
        excludedSources: [],
        evidence: ['a review'],
        outputs: ['one review'],
        authorizedActions: ['review'],
        prohibitedActions: ['anything else'],
        budgetUnits: 1,
        retry: { maxAttempts: 6, backoffSeconds: 60 },
        stoppingConditions: ['the item is complete'],
      },
      completionContract: 'PLAN_REVIEW_V1',
      maxAttempts: 6,
      ready: true,
      createdByType: 'SYSTEM',
      createdById: 'test',
    });
    const work = await enqueueWork({
      projectId,
      binId: bin.id,
      workType: 'PLAN_VERIFY',
      payload: { revisionId: 'r1' },
      createdByType: 'SYSTEM',
      requiredScopes: ['queue:claim'],
    });
    const admit = await binAdmission({ workerId, principal });
    const read = async () => (await getBin(bin.id))!;
    return { bin, work, admit, read, db: getDb() };
  }

  it('parks a bin whose PLAN_VERIFY item has FAILED as NEEDS_HUMAN, and deals it to nobody', async () => {
    const { work, admit, read, db } = await setup();
    await db.run("UPDATE work_items SET state = 'FAILED' WHERE id = ?", [work.id]);
    const verdict = await admit(await read());
    expect(verdict.ok).toBe(false);
    expect(verdict.quiet).toBe(true);
    const after = await read();
    expect(after.state).toBe('NEEDS_HUMAN');
    expect(after.attemptCount).toBe(0); // no activation was spent on it
    expect(after.terminalReason).toContain('FAILED');
    expect(after.terminalReason).not.toContain(RETRY_REASON);
  });

  it('parks a bin whose item is QUEUED with its attempts spent', async () => {
    const { work, admit, read, db } = await setup();
    await db.run('UPDATE work_items SET attempt_count = max_attempts WHERE id = ?', [work.id]);
    expect((await admit(await read())).ok).toBe(false);
    expect((await read()).state).toBe('NEEDS_HUMAN');
  });

  it('stays parked through the next reconcile tick: the admission-accounting reopen does not undo it', async () => {
    const { work, admit, read, db, bin } = await setup();
    await db.run("UPDATE work_items SET state = 'FAILED' WHERE id = ?", [work.id]);
    await admit(await read());
    expect((await read()).state).toBe('NEEDS_HUMAN');
    await reconcileBins(bin.projectId);
    expect((await read()).state).toBe('NEEDS_HUMAN');
  });

  it('control: a claimable item is not parked', async () => {
    const { admit, read } = await setup();
    await admit(await read());
    expect((await read()).state).toBe('READY');
  });
});
