import { describe, expect, it } from 'vitest';

/*
 * Production 2026-12-04 (pool-holders): the goal pass's planning forecast read every claim and terminal Brain ever
 * recorded once per batch of work items — `bin_events` has no `work_item_id` index and a boot migration may not build
 * one (§61) — and one call held a pool connection for over 106 s. The read is now ranged by the items' own lifetimes.
 * And what ended a lease is written against its bin, never its work item, so a read by work item paired nothing and
 * every lease read OPEN (review of #1599): ends are read by the claims' bins.
 */
describe('a work item lease history is read within the items’ lifetimes and paired on its bin', () => {
  it('pairs each claim with its own lease’s end, for items days apart and a still-running one, and reads nothing outside the range', async () => {
    const { freshProject } = await import('./helpers.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { leaseHistory } = await import('../server/services/planning/planningMeter.ts');
    await freshProject();
    const tag = Math.random().toString(36).slice(2, 8);
    const t = (iso: string) => new Date(iso).toISOString();
    const event = async (e: { type: string; at: string; item?: string; bin: string; lease: string | null; gen: number; ms?: number; outcome?: string }) =>
      getDb().run(
        `INSERT INTO bin_events (id, event_type, at, work_item_id, bin_id, lease_id, lease_generation, duration_ms, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [`bev_${tag}_${Math.random().toString(36).slice(2, 10)}`, e.type, e.at, e.item ?? null, `bin_${tag}_${e.bin}`, e.lease, e.gen, e.ms ?? null, e.outcome ?? null],
      );
    const old = { id: `wki_${tag}_old`, createdAt: t('2026-11-01T00:00:00Z'), completedAt: t('2026-11-01T02:00:00Z') };
    const recent = { id: `wki_${tag}_new`, createdAt: t('2026-12-03T00:00:00Z'), completedAt: t('2026-12-03T01:00:00Z') };
    const running = { id: `wki_${tag}_run`, createdAt: t('2026-12-04T00:00:00Z'), completedAt: null };
    // The old item: one lease, ended by a terminal carrying the lease id (and no work item, as production writes it).
    await event({ type: 'BIN_ITEM_CLAIMED', at: t('2026-11-01T00:10:00Z'), item: old.id, bin: 'a', lease: 'l1', gen: 1 });
    // Its duration_ms is the bin lease's (from before this item's claim), not this item's.
    await event({ type: 'BIN_TERMINAL', at: t('2026-11-01T01:00:00Z'), bin: 'a', lease: 'l1', gen: 1, ms: 90 * 60_000, outcome: 'COMPLETE' });
    // The recent item: the first lease expired, the second ended by a terminal that names only its generation.
    await event({ type: 'BIN_ITEM_CLAIMED', at: t('2026-12-03T00:05:00Z'), item: recent.id, bin: 'b', lease: 'l2', gen: 1 });
    await event({ type: 'BIN_LEASE_EXPIRED', at: t('2026-12-03T00:35:00Z'), bin: 'b', lease: 'l2', gen: 1, outcome: 'EXPIRED' });
    await event({ type: 'BIN_ITEM_CLAIMED', at: t('2026-12-03T00:40:00Z'), item: recent.id, bin: 'b', lease: 'l3', gen: 2 });
    await event({ type: 'BIN_TERMINAL', at: t('2026-12-03T00:55:00Z'), bin: 'b', lease: null, gen: 2, outcome: 'COMPLETE' });
    // The running item: claimed, not ended; another lease's end on the same bin is not its end.
    await event({ type: 'BIN_ITEM_CLAIMED', at: t('2026-12-20T00:00:00Z'), item: running.id, bin: 'c', lease: 'l4', gen: 3 });
    await event({ type: 'BIN_RELEASED', at: t('2026-12-20T01:00:00Z'), bin: 'c', lease: 'other', gen: 4, outcome: 'RELEASED' });
    // A row outside the item's lifetime is outside the read.
    await event({ type: 'BIN_ITEM_CLAIMED', at: t('2026-10-01T00:00:00Z'), item: recent.id, bin: 'b', lease: 'l0', gen: 0 });

    const leases = await leaseHistory([recent, running, old]);
    expect(leases.get(old.id)).toEqual([{ claimedAt: t('2026-11-01T00:10:00Z'), endedAt: t('2026-11-01T01:00:00Z'), heldMs: 50 * 60_000, outcome: 'BIN_TERMINAL:COMPLETE' }]);
    expect(leases.get(recent.id)).toEqual([
      { claimedAt: t('2026-12-03T00:05:00Z'), endedAt: t('2026-12-03T00:35:00Z'), heldMs: 30 * 60_000, outcome: 'BIN_LEASE_EXPIRED:EXPIRED' },
      { claimedAt: t('2026-12-03T00:40:00Z'), endedAt: t('2026-12-03T00:55:00Z'), heldMs: 15 * 60_000, outcome: 'BIN_TERMINAL:COMPLETE' },
    ]);
    expect(leases.get(running.id)).toEqual([{ claimedAt: t('2026-12-20T00:00:00Z'), endedAt: null, heldMs: null, outcome: 'OPEN' }]);
  });

  it('ends each item drained from one bin lease at its own completion, not at the bin lease’s end', async () => {
    const { freshProject } = await import('./helpers.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { leaseHistory } = await import('../server/services/planning/planningMeter.ts');
    await freshProject();
    const tag = Math.random().toString(36).slice(2, 8);
    const t = (iso: string) => new Date(iso).toISOString();
    const row = async (type: string, at: string, item: string | null, outcome: string | null) =>
      getDb().run(
        `INSERT INTO bin_events (id, event_type, at, work_item_id, bin_id, lease_id, lease_generation, outcome) VALUES (?, ?, ?, ?, ?, 'L', 1, ?)`,
        [`bev_${tag}_${Math.random().toString(36).slice(2, 10)}`, type, at, item, `bin_${tag}`, outcome],
      );
    const a = { id: `wki_${tag}_a`, createdAt: t('2026-12-04T09:00:00Z'), completedAt: t('2026-12-04T10:15:00Z') };
    const c = { id: `wki_${tag}_c`, createdAt: t('2026-12-04T09:00:00Z'), completedAt: t('2026-12-04T10:35:00Z') };
    await row('BIN_ITEM_CLAIMED', t('2026-12-04T10:00:00Z'), a.id, 'CLAIMED');
    await row('BIN_ITEM_CLAIMED', t('2026-12-04T10:20:00Z'), c.id, 'CLAIMED');
    await row('BIN_TERMINAL', t('2026-12-04T10:40:00Z'), null, 'COMPLETE');
    const leases = await leaseHistory([a, c]);
    expect(leases.get(a.id)).toEqual([{ claimedAt: t('2026-12-04T10:00:00Z'), endedAt: a.completedAt, heldMs: 15 * 60_000, outcome: 'ITEM_COMPLETED' }]);
    expect(leases.get(c.id)).toEqual([{ claimedAt: t('2026-12-04T10:20:00Z'), endedAt: c.completedAt, heldMs: 15 * 60_000, outcome: 'ITEM_COMPLETED' }]);
  });
});
