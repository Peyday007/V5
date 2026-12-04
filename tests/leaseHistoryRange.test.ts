import { describe, expect, it } from 'vitest';

/*
 * The planning meter's lease history is the queue's own lease record (`work_leases`), read by its work-item index.
 *
 * It was rebuilt from `bin_events`: production 2026-12-04 (pool-holders) found that read holding a pool connection for
 * over 106 s inside the goal pass (no work-item index on bin_events, and a boot migration may not build one, §61), what
 * ends a lease is written there against the bin and never the item, so no claim was ever paired with its end, and
 * pairing claims with bin ends held an item for the rest of its bin (reviews of #1599 and #1600).
 */
describe('a work item lease history is the queue’s own lease record', () => {
  it('reads each lease from its claim to its own end — a release, then a completion — and a held lease as OPEN', async () => {
    const { freshProject } = await import('./helpers.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { enqueueWork, claimWork, releaseWork, completeWork } = await import('../server/repos/workQueue.ts');
    const { leaseHistory } = await import('../server/services/planning/planningMeter.ts');
    const project = await freshProject();
    const workerId = (await createWorker({ name: `wkr-lease-${Math.random().toString(36).slice(2, 8)}`, createdByType: 'SYSTEM', createdById: 't' })).id;
    const scopes = [{ projectId: project.project.id, scopes: ['queue:claim' as const] }];
    const enqueue = () => enqueueWork({ projectId: project.project.id, workType: 'LEASE_HISTORY_TEST', requiredScopes: ['queue:claim'], createdByType: 'SYSTEM' });
    const claim = async () => {
      const [one] = await claimWork({ workerId, scopes, workTypes: ['LEASE_HISTORY_TEST'], limit: 1 });
      expect(one).toBeDefined();
      return one!;
    };
    const proofOf = (c: Awaited<ReturnType<typeof claim>>) => ({ workItemId: c.workItemId, workerId, leaseId: c.leaseId, leaseGeneration: c.leaseGeneration });

    const done = await enqueue();
    const first = await claim();
    expect(first.workItemId).toBe(done.id);
    expect((await releaseWork(proofOf(first), 'handed back')).ok).toBe(true);
    const second = await claim();
    expect(second.workItemId).toBe(done.id);
    expect((await completeWork(proofOf(second))).ok).toBe(true);

    const held = await enqueue();
    const third = await claim();
    expect(third.workItemId).toBe(held.id);

    const leases = await leaseHistory([{ id: done.id }, { id: held.id }, { id: 'wki_never_leased' }]);
    const doneLeases = leases.get(done.id)!;
    expect(doneLeases.map((l) => l.outcome)).toEqual(['RELEASED', 'SUCCEEDED']);
    for (const l of doneLeases) {
      expect(l.endedAt).not.toBeNull();
      expect(l.heldMs).toBe(Date.parse(l.endedAt!) - Date.parse(l.claimedAt));
    }
    expect(leases.get(held.id)).toHaveLength(1);
    expect(leases.get(held.id)![0]).toMatchObject({ endedAt: null, heldMs: null, outcome: 'OPEN' });
    expect(leases.has('wki_never_leased')).toBe(false);
  });
});
