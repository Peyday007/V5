import { describe, expect, it } from 'vitest';

/*
 * Production 2026-12-04 (pool-holders): the goal pass's planning forecast read every claim and terminal Brain ever
 * recorded once per batch of work items — `bin_events` has no `work_item_id` index and a boot migration may not build
 * one (§61) — and one call held a pool connection for over 106 s. The read is now ranged by the items' own lifetimes.
 */
describe('a work item lease history is read within the items’ lifetimes', () => {
  it('pairs every lease of items days apart, of a still-running item, and reads nothing outside the range', async () => {
    const { freshProject } = await import('./helpers.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { leaseHistory } = await import('../server/services/planning/planningMeter.ts');
    await freshProject();
    const tag = Math.random().toString(36).slice(2, 8);
    const t = (iso: string) => new Date(iso).toISOString();
    const event = async (item: string, type: string, at: string, lease: string, durationMs: number | null, outcome: string | null) =>
      getDb().run(
        `INSERT INTO bin_events (id, event_type, at, work_item_id, lease_id, duration_ms, outcome) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [`bev_${tag}_${Math.random().toString(36).slice(2, 10)}`, type, at, item, lease, durationMs, outcome],
      );
    const old = { id: `wki_${tag}_old`, createdAt: t('2026-11-01T00:00:00Z'), completedAt: t('2026-11-01T02:00:00Z') };
    const recent = { id: `wki_${tag}_new`, createdAt: t('2026-12-03T00:00:00Z'), completedAt: t('2026-12-03T01:00:00Z') };
    const running = { id: `wki_${tag}_run`, createdAt: t('2026-12-04T00:00:00Z'), completedAt: null };
    await event(old.id, 'BIN_ITEM_CLAIMED', t('2026-11-01T00:10:00Z'), 'l1', null, null);
    await event(old.id, 'BIN_TERMINAL', t('2026-11-01T01:00:00Z'), 'l1', 50 * 60_000, 'COMPLETE');
    await event(recent.id, 'BIN_ITEM_CLAIMED', t('2026-12-03T00:05:00Z'), 'l2', null, null);
    await event(recent.id, 'BIN_LEASE_EXPIRED', t('2026-12-03T00:35:00Z'), 'l2', 30 * 60_000, null);
    await event(running.id, 'BIN_ITEM_CLAIMED', t('2026-12-20T00:00:00Z'), 'l3', null, null);
    // A row outside the item's lifetime is outside the read.
    await event(recent.id, 'BIN_ITEM_CLAIMED', t('2026-10-01T00:00:00Z'), 'l0', null, null);

    const leases = await leaseHistory([recent, running, old]);
    expect(leases.get(old.id)).toEqual([{ claimedAt: t('2026-11-01T00:10:00Z'), endedAt: t('2026-11-01T01:00:00Z'), heldMs: 50 * 60_000, outcome: 'BIN_TERMINAL:COMPLETE' }]);
    expect(leases.get(recent.id)).toEqual([{ claimedAt: t('2026-12-03T00:05:00Z'), endedAt: t('2026-12-03T00:35:00Z'), heldMs: 30 * 60_000, outcome: 'BIN_LEASE_EXPIRED' }]);
    expect(leases.get(running.id)).toEqual([{ claimedAt: t('2026-12-20T00:00:00Z'), endedAt: null, heldMs: null, outcome: 'OPEN' }]);
  });
});
