/**
 * PLAN_REVIEW_V1 tells a worker the action that item's completion guard accepts,
 * and does not keep a bin retrying on an item no reassignment can advance.
 *
 * The recorded failure (ORIGINATED:FAILURE_PATTERN:plan-review:the-bin-used-all-n-attempts-without-sati,
 * production 2026-12): 36 of 43 PLAN_REVIEW bins ended NEEDS_HUMAN with "The bin used all 6 attempts
 * without satisfying PLAN_REVIEW_V1 v1. Outstanding: The PLAN_CONTINUE item is not complete: claim it with
 * brain_bin_next_item, record brain_planning_review (or brain_planning_verify_research) …". A PLAN_CONTINUE
 * item is completed by planning work (a revision or research), never by a review, so a worker following the
 * contract's own instruction could never complete it and every reassignment spent an attempt.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { createBin, getBin } from '../server/repos/bins.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { evaluateContract } from '../server/services/bins/contracts.ts';
import type { BinManifest } from '../server/domain/types.ts';
import { freshProject } from './helpers.ts';

let projectId = '';

function manifest(): BinManifest {
  return {
    objective: 'Continue planning on a goal.',
    why: 'A finding leaves work, and the work is queued here.',
    lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
    units: [],
    acceptableSources: [],
    excludedSources: [],
    evidence: [],
    outputs: ['one brain_planning_submit_revision'],
    authorizedActions: ["claim the bin's one item with brain_bin_next_item"],
    prohibitedActions: ['reviewing or certifying the plan'],
    budgetUnits: null,
    retry: { maxAttempts: 6, backoffSeconds: 60 },
    stoppingConditions: ['the item is complete'],
  };
}

async function planBin(workType: string): Promise<{ binId: string; itemId: string }> {
  const bin = await createBin({
    projectId,
    kind: 'RESEARCH_PACKET',
    title: 'Continue planning',
    objective: 'Continue planning on a goal.',
    manifest: manifest(),
    completionContract: 'PLAN_REVIEW_V1',
    createdByType: 'SYSTEM',
    createdById: 'test',
    ready: true,
  });
  const item = await enqueueWork({
    projectId,
    binId: bin.id,
    workType,
    payload: { goalId: 'goal_x' },
    requiredScopes: ['project:read', 'queue:complete'],
    createdByType: 'SYSTEM',
    createdById: 'test',
  });
  return { binId: bin.id, itemId: item.id };
}

async function verdict(binId: string) {
  return evaluateContract((await getBin(binId))!);
}

describe('PLAN_REVIEW_V1 (recorded failure: the bin used all N attempts without satisfying PLAN_REVIEW_V1)', () => {
  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
  });

  it('tells a PLAN_CONTINUE holder to record planning work, not a review', async () => {
    const { binId } = await planBin('PLAN_CONTINUE');
    const v = await verdict(binId);
    expect(v.disposition).toBe('RETRY');
    const text = v.reasons.join(' ');
    expect(text).toContain('PLAN_CONTINUE item is not complete');
    expect(text).toContain('brain_planning_submit_revision');
    expect(text).not.toContain('record brain_planning_review');
  });

  it('keeps the review and verification instruction for PLAN_REVIEW and PLAN_VERIFY items', async () => {
    for (const workType of ['PLAN_REVIEW', 'PLAN_VERIFY']) {
      const { binId } = await planBin(workType);
      const v = await verdict(binId);
      expect(v.disposition).toBe('RETRY');
      expect(v.reasons.join(' ')).toContain(
        `The ${workType} item is not complete: claim it with brain_bin_next_item, record brain_planning_review (or brain_planning_verify_research), then brain_complete_work.`,
      );
    }
  });

  it('decides at once on a FAILED item instead of retrying the bin until its attempts run out', async () => {
    const { binId, itemId } = await planBin('PLAN_CONTINUE');
    await getDb().run(`UPDATE work_items SET state = 'FAILED' WHERE id = ?`, [itemId]);
    const v = await verdict(binId);
    expect(v.disposition).toBe('HUMAN');
    expect(v.reasons.join(' ')).toContain(itemId);
    expect(v.reasons.join(' ')).toContain('FAILED');
    // Counted with its failure class: a count by recorded reason text still matches it.
    expect(v.reasons.join(' ')).toContain('The PLAN_CONTINUE item is not complete');
  });

  it('decides at once on a waiting item whose own attempts are spent', async () => {
    const { binId, itemId } = await planBin('PLAN_VERIFY');
    await getDb().run(`UPDATE work_items SET attempt_count = max_attempts WHERE id = ?`, [itemId]);
    const v = await verdict(binId);
    expect(v.disposition).toBe('HUMAN');
    expect(v.reasons.join(' ')).toContain(itemId);
    expect(v.reasons.join(' ')).toMatch(/used all \d+ of its attempts/);
    // The method research counts this class by 'The PLAN_VERIFY item is not complete'.
    expect(v.reasons.join(' ')).toContain('The PLAN_VERIFY item is not complete');
  });

  it('is satisfied only when every item SUCCEEDED or was CANCELLED, and an empty bin is still a decision', async () => {
    const { binId, itemId } = await planBin('PLAN_CONTINUE');
    await getDb().run(`UPDATE work_items SET state = 'SUCCEEDED' WHERE id = ?`, [itemId]);
    expect((await verdict(binId)).satisfied).toBe(true);

    const empty = await createBin({
      projectId,
      kind: 'RESEARCH_PACKET',
      title: 'Empty',
      objective: 'Nothing.',
      manifest: manifest(),
      completionContract: 'PLAN_REVIEW_V1',
      createdByType: 'SYSTEM',
      createdById: 'test',
      ready: true,
    });
    expect((await verdict(empty.id)).disposition).toBe('HUMAN');
  });
});
