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
 *
 * Every state here is reached the way production reaches it, with no SQL: the
 * item's lease comes from `claimWork`, each spent attempt is a real
 * `assignNextBin` assignment that asked through `nextItemInBin` (or handed the
 * bin back) and completed nothing, and a lapsed lease is the clock moving past
 * it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { assignNextBin, createBin, getBin } from '../server/repos/bins.ts';
import { claimWork, enqueueWork, getWorkItem } from '../server/repos/workQueue.ts';
import { nextItemInBin, reconcileBins, release } from '../server/services/bins/service.ts';
import { createWorker, grantMembership, setWorkerRouting } from '../server/repos/identity.ts';
import type { Principal, WorkerScope } from '../server/domain/types.ts';

const MAX_ATTEMPTS = 6;

describe('an exhausted PLAN_REVIEW_V1 bin', () => {
  let projectId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
  });
  afterEach(async () => {
    vi.useRealTimers();
    await teardown();
  });

  const SCOPES: WorkerScope[] = ['project:read', 'queue:claim', 'queue:complete'];

  /** A worker identity with a real membership in the project, and the principal it authenticates as. */
  async function memberWorker(
    name: string,
    families: string[] = ['RESEARCH'],
  ): Promise<{ workerId: string; principal: Principal }> {
    const worker = await createWorker({ name, createdByType: 'SYSTEM', createdById: 'test' });
    await grantMembership({
      principalType: 'WORKER',
      principalId: worker.id,
      projectId,
      role: 'MEMBER',
      scopes: SCOPES,
      grantedByType: 'SYSTEM',
      grantedById: 'test',
    });
    // A plan reviewer is a research worker, as the fleet registers one.
    await setWorkerRouting({
      workerId: worker.id,
      families,
      repositories: [],
      capabilities: [],
      reason: 'plan reviewer',
      setBy: 'test',
    });
    const principal = {
      type: 'WORKER',
      id: worker.id,
      handle: name,
      displayName: name,
      isBrainAdmin: false,
      mustChangePassword: false,
      credentialId: `cred_${name}`,
      authMethod: 'WORKER_BEARER',
      memberships: [
        { projectId, principalType: 'WORKER', principalId: worker.id, role: 'MEMBER', scopes: SCOPES, active: true },
      ],
      requestId: `req_${name}`,
    } as unknown as Principal;
    return { workerId: worker.id, principal };
  }

  /** The bin `reviewBin` makes, carrying one PLAN_CONTINUE item, with no attempt spent yet. */
  async function reviewBin(): Promise<{ binId: string; itemId: string }> {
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
    expect((await getBin(bin.id))?.attemptCount).toBe(0);
    return { binId: bin.id, itemId: item.id };
  }

  /** Another worker takes the item through the queue's own claim, under a lease of `leaseMs`. */
  async function leaseItemElsewhere(binId: string, itemId: string, leaseMs: number): Promise<void> {
    const reviewer = await memberWorker('reviewer-elsewhere');
    const claimed = await claimWork({
      workerId: reviewer.workerId,
      scopes: [{ projectId, scopes: SCOPES }],
      bin: { id: binId, orchestrationId: null },
      leaseMs,
    });
    expect(claimed.map((c) => c.workItemId)).toEqual([itemId]);
    expect((await getWorkItem(itemId))?.state).toBe('LEASED');
  }

  /**
   * How each of the `MAX_ATTEMPTS` sessions handed the bin spent its
   * assignment, every one of them through the bin's real entrances and none of
   * them completing anything:
   *
   * - `ITEM_HELD_ELSEWHERE` — asked for the next item and was given nothing,
   *   because another worker holds it (`NOT_CLAIMABLE`, not credited back);
   * - `HANDED_BACK` — the session handed the bin back without claiming
   *   anything (a session that ended, or gave up);
   * - `REFUSED_BY_ADMISSION` — asked for the next item and Brain's admission
   *   rule handed the bin back because the work is for a different session.
   */
  type Spend = 'ITEM_HELD_ELSEWHERE' | 'HANDED_BACK' | 'REFUSED_BY_ADMISSION';

  async function spendEveryAttempt(binId: string, how: Spend): Promise<void> {
    for (let n = 1; n <= MAX_ATTEMPTS; n += 1) {
      // A non-research session is one the admission rule refuses this work to.
      const holder = await memberWorker(`holder-${n}`, how === 'REFUSED_BY_ADMISSION' ? ['GENERAL'] : ['RESEARCH']);
      const assigned = await assignNextBin({ workerId: holder.workerId, projectIds: [projectId] });
      expect(assigned?.bin.id).toBe(binId);
      const proof = {
        binId,
        leaseId: assigned!.leaseId,
        leaseGeneration: assigned!.leaseGeneration,
        workerId: holder.workerId,
      };
      if (how === 'HANDED_BACK') {
        await release(proof, 'session ended before claiming anything');
        continue;
      }
      const next = await nextItemInBin({ principal: holder.principal, workerId: holder.workerId, proof });
      expect(next.held).toBe(true);
      expect((next as { item?: unknown }).item ?? null).toBeNull();
      const handedBack = (next as { released?: { reason: string } }).released;
      if (how === 'REFUSED_BY_ADMISSION') {
        // Brain refused this session the work and handed the bin back itself.
        expect(handedBack?.reason).toContain('for a different session');
      } else {
        expect(handedBack).toBeUndefined();
        await release(proof, 'nothing claimable for this session');
      }
    }
    const spent = await getBin(binId);
    expect(spent?.state).toBe('READY');
    if (how !== 'REFUSED_BY_ADMISSION') expect(spent?.attemptCount).toBe(MAX_ATTEMPTS);
  }

  it('is not escalated while its PLAN_CONTINUE item is under a live lease to another worker (case a)', async () => {
    const { binId, itemId } = await reviewBin();
    await leaseItemElsewhere(binId, itemId, 10 * 60_000);
    await spendEveryAttempt(binId, 'ITEM_HELD_ELSEWHERE');

    const report = await reconcileBins(projectId);

    const detail = report.details.find((d) => d.binId === binId);
    expect(detail?.disposition).toBe('WORK_IN_PROGRESS_ELSEWHERE');
    expect(detail?.reason).toContain(itemId);
    expect(report.escalated).toBe(0);
    const after = await getBin(binId);
    expect(after?.state).toBe('READY');
    expect(after?.attemptCount).toBe(MAX_ATTEMPTS); // no ceiling raised
  });

  it('is escalated with the existing reason once that lease has lapsed with nothing completed', async () => {
    const { binId, itemId } = await reviewBin();
    await leaseItemElsewhere(binId, itemId, 10 * 60_000);
    await spendEveryAttempt(binId, 'ITEM_HELD_ELSEWHERE');
    // The reviewer's lease runs out with nothing completed.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });

    const report = await reconcileBins(projectId);

    const detail = report.details.find((d) => d.binId === binId);
    expect(detail?.disposition).toBe('NEEDS_HUMAN');
    expect(detail?.reason).toContain(
      `The bin used all ${MAX_ATTEMPTS} attempts without satisfying PLAN_REVIEW_V1 v1. Outstanding: The PLAN_CONTINUE item is not complete`,
    );
    expect((await getBin(binId))?.state).toBe('NEEDS_HUMAN');
  });

  it('is escalated with the existing reason when its item is queued and nobody holds it', async () => {
    const { binId, itemId } = await reviewBin();
    await spendEveryAttempt(binId, 'HANDED_BACK');
    expect((await getWorkItem(itemId))?.state).toBe('QUEUED');

    const report = await reconcileBins(projectId);

    const detail = report.details.find((d) => d.binId === binId);
    expect(detail?.disposition).toBe('NEEDS_HUMAN');
    expect(detail?.reason).toContain('Outstanding: The PLAN_CONTINUE item is not complete');
    expect((await getBin(binId))?.state).toBe('NEEDS_HUMAN');
  });

  it('gets back assignments the admission rule handed back NOT_THIS_SESSION, and is not escalated (case b)', async () => {
    const { binId } = await reviewBin();
    await spendEveryAttempt(binId, 'REFUSED_BY_ADMISSION');

    const report = await reconcileBins(projectId);

    expect(report.escalated).toBe(0);
    expect(report.details.find((d) => d.binId === binId)?.disposition).not.toBe('NEEDS_HUMAN');
    const after = await getBin(binId);
    expect(after?.state).toBe('READY');
    expect(after!.attemptCount).toBeLessThan(MAX_ATTEMPTS);
  });
});
