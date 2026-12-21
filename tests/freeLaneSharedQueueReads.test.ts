/**
 * OPERATOR:RECURRING_OPERATIONAL_FAILURE:1e461e1624b12a9e — FREE_LANE connection
 * pool exhausted with 8,300+ work items queued.
 *
 * Every free-lane slot, on every turn, began with the same full-queue
 * aggregates (`waitingTypes`, and on a declined window `waitingPackets`). The
 * slots of every model run at once, so on a slow, contended database K slots
 * issued K identical aggregates on the pool their own claims needed, and the
 * reads grew with the very concurrency the lane was trying to use. These tests
 * hold the aggregate in flight while K turns ask for it and count what reaches
 * the database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { resetSharedQueueReads, waitingPackets, waitingTypes } from '../server/services/freeLane/worker.ts';
import { freshProject, type TestProject } from './helpers.ts';

let play: TestProject;

beforeEach(async () => {
  play = await freshProject();
  resetSharedQueueReads();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetSharedQueueReads();
});

const isTypesAggregate = (sql: string) => /SELECT work_type, MAX\(priority\) AS top FROM work_items/.test(sql);
const isPacketsAggregate = (sql: string) => /SELECT orchestration_id, MIN\(project_id\) AS project_id/.test(sql) && /\blive\b/.test(sql);

/** Counts the aggregate reads that reach the database, holding each in flight until released. */
function slowAggregates(match: (sql: string) => boolean) {
  const db = getDb();
  const original = db.all.bind(db);
  let reads = 0;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  vi.spyOn(db, 'all').mockImplementation((async (sql: string, params?: unknown[]) => {
    if (match(sql)) {
      reads += 1;
      await gate;
    }
    return original(sql, params as never);
  }) as typeof db.all);
  return { reads: () => reads, release: () => open() };
}

async function queue(n: number, workType = 'RESEARCH_FRAGMENT', priority = 5): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await enqueueWork({ projectId: play.project.id, workType, priority, createdByType: 'SYSTEM' });
  }
}

describe('the free lane\'s per-turn queue reads under a contended database', () => {
  it('issues one waiting-types aggregate for K concurrent turns, not K, and every turn gets the same answer', async () => {
    await queue(40);
    const K = 12;
    const counted = slowAggregates(isTypesAggregate);
    // Project order differs between slots; the scope is the same.
    const turns = Array.from({ length: K }, (_, k) =>
      waitingTypes(k % 2 ? [play.project.id, 'prj_other'] : ['prj_other', play.project.id]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Before the change every turn had its own aggregate on the pool: reads === K.
    expect(counted.reads()).toBe(1);
    counted.release();
    const answers = await Promise.all(turns);
    for (const answer of answers) expect([...answer]).toEqual([['RESEARCH_FRAGMENT', 5]]);
  });

  it('keeps nothing once the read settles, so a newly queued type is seen by the next turn', async () => {
    await queue(3);
    expect([...(await waitingTypes([play.project.id]))]).toEqual([['RESEARCH_FRAGMENT', 5]]);
    await queue(1, 'RESEARCH_VERIFY', 9);
    const next = await waitingTypes([play.project.id]);
    expect(next.get('RESEARCH_VERIFY')).toBe(9);
    expect(next.get('RESEARCH_FRAGMENT')).toBe(5);
  });

  it('does not share a read across different scopes', async () => {
    await queue(2);
    const counted = slowAggregates(isTypesAggregate);
    const ours = waitingTypes([play.project.id]);
    const none = waitingTypes(['prj_absent']);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(counted.reads()).toBe(2);
    counted.release();
    expect((await ours).size).toBe(1);
    expect((await none).size).toBe(0);
  });

  it('issues one waiting-packets aggregate for K concurrent declined windows', async () => {
    await queue(5);
    const K = 8;
    const counted = slowAggregates(isPacketsAggregate);
    const turns = Array.from({ length: K }, () => waitingPackets([play.project.id], ['RESEARCH_VERIFY', 'RESEARCH_FRAGMENT']));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(counted.reads()).toBe(1);
    counted.release();
    const answers = await Promise.all(turns);
    for (const answer of answers) expect(answer).toEqual(answers[0]);
  });

  it('hands every concurrent caller an answer it cannot mutate, so one slot cannot corrupt another\'s', async () => {
    await queue(2);
    const [types, alsoTypes] = await Promise.all([waitingTypes([play.project.id]), waitingTypes([play.project.id])]);
    // One shared object per scope: the sharing is the point, so mutation must be refused.
    expect(alsoTypes).toBe(types);
    // @ts-expect-error — the shared answer is a ReadonlyMap; a caller may not set on it.
    expect(typeof types.set).toBe('function');
    // @ts-expect-error — nor delete from it.
    void types.delete;
    // @ts-expect-error — nor clear it.
    void types.clear;
    const [packets, alsoPackets] = await Promise.all([
      waitingPackets([play.project.id], ['RESEARCH_FRAGMENT']),
      waitingPackets([play.project.id], ['RESEARCH_FRAGMENT']),
    ]);
    expect(alsoPackets).toBe(packets);
    // @ts-expect-error — the shared packet list is readonly string[]; a caller may not push.
    void packets.push;
    // And at run time the list is frozen, so even an untyped caller cannot change it under another slot.
    expect(Object.isFrozen(packets)).toBe(true);
    expect(() => (packets as string[]).push('orc_injected')).toThrow(TypeError);
    expect(alsoPackets).not.toContain('orc_injected');
  });

  it('lets a failed read fail its waiters and reads afresh on the next turn', async () => {
    await queue(1);
    const db = getDb();
    const original = db.all.bind(db);
    let fail = true;
    vi.spyOn(db, 'all').mockImplementation((async (sql: string, params?: unknown[]) => {
      if (isTypesAggregate(sql) && fail) {
        fail = false;
        throw new Error('pool timeout');
      }
      return original(sql, params as never);
    }) as typeof db.all);
    const [a, b] = await Promise.allSettled([waitingTypes([play.project.id]), waitingTypes([play.project.id])]);
    expect(a.status).toBe('rejected');
    expect(b.status).toBe('rejected');
    expect((await waitingTypes([play.project.id])).size).toBe(1);
  });
});

/**
 * Review repair-F1: the outcome (backlog < 100 in 7 days, median release
 * latency ≤ 35 min, no SLA impact) is measured in production by the
 * improvement loop, not here. What this test asserts is the bound the code
 * owns on the way there: across a whole drain of a backlog by K concurrent
 * slots on a slow database, the lane's per-turn aggregate puts one read — not
 * K — on the pool each turn, never holds more than one pool connection for it
 * at once (the connections other services and the claims themselves need),
 * and every turn's answer follows the backlog down to empty.
 */
describe('the free lane\'s queue reads across a backlog drain on a contended database', () => {
  it('puts one aggregate per turn on the pool, holds at most one connection for it, and tracks the backlog to empty', async () => {
    const { cancelWork } = await import('../server/repos/workQueue.ts');
    const BACKLOG = 36;
    const K = 12;
    const ids: string[] = [];
    for (let i = 0; i < BACKLOG; i += 1) {
      ids.push((await enqueueWork({ projectId: play.project.id, workType: 'RESEARCH_FRAGMENT', priority: 5, createdByType: 'SYSTEM' })).id);
    }
    const db = getDb();
    const original = db.all.bind(db);
    let reads = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    vi.spyOn(db, 'all').mockImplementation((async (sql: string, params?: unknown[]) => {
      if (!isTypesAggregate(sql)) return original(sql, params as never);
      reads += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        // A contended database: the aggregate is slow enough that every slot's turn overlaps it.
        await new Promise((resolve) => setTimeout(resolve, 15));
        return await original(sql, params as never);
      } finally {
        inFlight -= 1;
      }
    }) as typeof db.all);

    let turns = 0;
    let remaining = BACKLOG;
    while (true) {
      turns += 1;
      const answers = await Promise.all(Array.from({ length: K }, () => waitingTypes([play.project.id])));
      // Every slot sees the same, current answer for this turn.
      for (const answer of answers) expect(answer).toBe(answers[0]);
      if (remaining === 0) {
        expect(answers[0]!.size).toBe(0);
        break;
      }
      expect(answers[0]!.get('RESEARCH_FRAGMENT')).toBe(5);
      // Each slot takes one item this turn: the backlog falls by K.
      for (const id of ids.splice(0, K)) await cancelWork(id, 'drained by a slot (test)');
      remaining = ids.length;
      expect(turns).toBeLessThanOrEqual(BACKLOG / K + 1);
    }

    // BACKLOG / K turns to drain plus the turn that sees it empty.
    expect(turns).toBe(BACKLOG / K + 1);
    // Before the shared read this was K per turn (K * turns in all).
    expect(reads).toBe(turns);
    expect(maxInFlight).toBe(1);
  });
});
