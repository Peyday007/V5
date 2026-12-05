/**
 * The free lane's claim-discovery reads are shared by the slots that ask them at once
 * (OPERATOR:RECURRING_OPERATIONAL_FAILURE:09c81ed684bccc93; production 2026-12-05 08:47Z,
 * `brain_operator_capacity` reporting the FREE_LANE pool held by "Brain database saturated"
 * with 6,275 items waiting).
 *
 * Every take of every slot opened with the same scan of `work_items` on a pooled connection of its
 * own. This reproduces that load against a pool of a fixed size and reads it through the lane's own
 * saturation rule: before the change N slots queued N identical scans, waited past
 * `SATURATION_WAIT_MS`, and the lane halved itself. Slots are independent loops that drift apart
 * after `fill` opens them (review F1), so the load is reproduced both as a wave and as slots that
 * never overlap one another's read — the case sharing only an in-flight read did not cover.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { claimWork, enqueueWork } from '../server/repos/workQueue.ts';
import { databaseSaturation, SATURATION_WAIT_MS } from '../server/services/freeLane/capacity.ts';
import { CLAIM_READ_WINDOW_MS, claimReadsPending, forgetClaimReads, sharedClaimRead, waitingPackets, waitingTypes } from '../server/services/freeLane/worker.ts';
import { CONNECTOR_SCOPES } from '../server/domain/types.ts';
import { createWorker } from '../server/repos/identity.ts';

let play: TestProject;

/** A pool of `max` connections in front of the real database, each statement holding one for `holdMs`. */
function pool(max: number, holdMs: number) {
  const db = getDb();
  const real = db.all.bind(db);
  let busy = 0;
  const queue: Array<() => void> = [];
  const reading = { scans: 0, peakWaiting: 0, longestWaitMs: 0 };
  const spy = vi.spyOn(db, 'all').mockImplementation((async (sql: string, params?: unknown[]) => {
    if (/FROM work_items/.test(sql) && /GROUP BY/.test(sql)) reading.scans += 1;
    const asked = Date.now();
    if (busy >= max) {
      await new Promise<void>((resolve) => {
        queue.push(resolve);
        reading.peakWaiting = Math.max(reading.peakWaiting, queue.length);
      });
    }
    busy += 1;
    reading.longestWaitMs = Math.max(reading.longestWaitMs, Date.now() - asked);
    try {
      await new Promise((resolve) => setTimeout(resolve, holdMs));
      return await real(sql, params as never);
    } finally {
      busy -= 1;
      queue.shift()?.();
    }
  }) as typeof db.all);
  return { reading, restore: () => spy.mockRestore() };
}

async function seed(n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await enqueueWork({ projectId: play.project.id, workType: 'RESEARCH_VERIFY', priority: i % 5, createdByType: 'SYSTEM' });
  }
}

describe('free-lane claim discovery under a wave of slots', () => {
  beforeEach(async () => {
    forgetClaimReads();
    play = await freshProject();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers N concurrent slots with one scan, so the lane no longer reads its own wave as "Brain database saturated"', async () => {
    await seed(12);
    const slots = 48;
    const workloadMax = 4;
    const { reading, restore } = pool(workloadMax, 150);
    try {
      const answers = await Promise.all(Array.from({ length: slots }, () => waitingTypes([play.project.id])));
      // Every slot got the real answer.
      for (const answer of answers) expect(answer.get('RESEARCH_VERIFY')).toBe(4);
      // One scan for the whole wave, not one per slot (48 on the base commit).
      expect(reading.scans).toBe(1);
    } finally {
      restore();
    }
    const verdict = databaseSaturation({
      failures: 0,
      peakWaiting: reading.peakWaiting,
      peakControlWaiting: 0,
      workloadMax,
      longestWorkloadWaitMs: reading.longestWaitMs,
      longestControlWaitMs: 0,
    });
    // On the base commit: 48 scans through 4 connections at 150 ms waited ~1.65 s with 44 queued → db: true.
    expect(reading.longestWaitMs).toBeLessThan(SATURATION_WAIT_MS);
    expect(verdict.db).toBe(false);
  });

  it('shares the per-packet scan the same way, keyed by the types asked', async () => {
    await seed(3);
    const { reading, restore } = pool(4, 50);
    try {
      await Promise.all([
        ...Array.from({ length: 10 }, () => waitingPackets([play.project.id], ['RESEARCH_VERIFY'])),
        ...Array.from({ length: 10 }, () => waitingPackets([play.project.id], ['RESEARCH_AUDIT'])),
      ]);
      expect(reading.scans).toBe(2);
    } finally {
      restore();
    }
  });

  it('answers slots that drifted apart — none overlapping another\'s read — with one scan per window', async () => {
    await seed(12);
    const slots = 24;
    const workloadMax = 4;
    const { reading, restore } = pool(workloadMax, 20);
    try {
      // Each slot loops on its own clock (capacity.ts `slot`): here each takes only after the one before
      // it has settled, so no read is ever in flight when the next slot asks — 24 scans when only an
      // in-flight read was shared (3090e31), one now.
      for (let k = 0; k < slots; k += 1) {
        const answer = await waitingTypes([play.project.id]);
        expect(answer.get('RESEARCH_VERIFY')).toBe(4);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(reading.scans).toBe(1);
    } finally {
      restore();
    }
  });

  it('reads afresh once the window has passed, so work enqueued since is seen by a later take', async () => {
    let clock = Date.parse('2026-12-05T09:00:00.000Z');
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    expect((await waitingTypes([play.project.id])).has('RESEARCH_VERIFY')).toBe(false);
    await seed(1);
    // Within the window the reading stands: a take may be up to one window late to new work, never later.
    clock += CLAIM_READ_WINDOW_MS - 1;
    expect((await waitingTypes([play.project.id])).has('RESEARCH_VERIFY')).toBe(false);
    clock += 1;
    expect((await waitingTypes([play.project.id])).has('RESEARCH_VERIFY')).toBe(true);
    // Expired readings are not kept.
    clock += CLAIM_READ_WINDOW_MS;
    expect(claimReadsPending(clock)).toBe(0);
  });

  it('holds the window well under an idle slot\'s sleep, so no take sees work later than an idle slot would', () => {
    expect(CLAIM_READ_WINDOW_MS).toBeLessThan(20_000);
  });

  it('lets a take that found nothing re-ask over a reading no older than itself, so it never idles on a stale one', async () => {
    let clock = Date.parse('2026-12-05T09:00:00.000Z');
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    let reads = 0;
    const read = async () => (reads += 1);
    await sharedClaimRead('types|p', read);
    clock += 1_000;
    const asked = Date.now();
    const first = { since: -Infinity, oldest: Infinity };
    // A busy take within the window shares the held reading and says how old it was.
    expect(await sharedClaimRead('types|p', read, first)).toBe(1);
    expect(first.oldest).toBeLessThan(asked);
    // The same take, having claimed nothing, asks again with its own start: a fresh read.
    const again = { since: asked, oldest: Infinity };
    expect(await sharedClaimRead('types|p', read, again)).toBe(2);
    expect(again.oldest).toBe(asked);
    // That fresh reading then answers every other slot for its window.
    expect(await sharedClaimRead('types|p', read)).toBe(2);
    expect(reads).toBe(2);
  });

  it('does not hand a failed read to the next take', async () => {
    let calls = 0;
    const failing = () => {
      calls += 1;
      return Promise.reject(new Error('The database pool had no free connection within 5000ms'));
    };
    const joined = await Promise.allSettled([sharedClaimRead('k', failing), sharedClaimRead('k', failing)]);
    expect(joined.every((one) => one.status === 'rejected')).toBe(true);
    expect(calls).toBe(1);
    expect(claimReadsPending()).toBe(0);
    await expect(sharedClaimRead('k', async () => 'answered')).resolves.toBe('answered');
  });

  it('leaves the claim itself guarded: concurrent slots that shared one read still lease distinct items', async () => {
    await seed(6);
    const scopes = [{ projectId: play.project.id, scopes: [...CONNECTOR_SCOPES] }];
    const workers: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const made = await createWorker({ name: `shared-scan-slot-${i}`, displayName: `slot ${i}`, workerType: 'MCP', description: 'a free-lane slot', createdByType: 'SYSTEM', createdById: 'test' } as never);
      workers.push(made.id);
    }
    const claims = await Promise.all(
      workers.map(async (workerId) => {
        await waitingTypes([play.project.id]);
        const [one] = await claimWork({ workerId, scopes, workTypes: ['RESEARCH_VERIFY'], limit: 1, leaseMs: 60_000 } as never);
        return one?.workItemId ?? null;
      }),
    );
    const ids = claims.filter((id): id is string => id !== null);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
