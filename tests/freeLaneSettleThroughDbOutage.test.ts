/**
 * A failed free-lane item's lease is settled through a Brain database outage, not left to expire.
 *
 * Recorded failure class OPERATOR:RECURRING_OPERATIONAL_FAILURE:1e461e1624b12a9e — FREE_LANE_FAILURE_RETRY
 * (1,292 failures in seven days), dfx_inv_DB-CONN-BOTTLENECK: the item loop stopped the lease heartbeat as soon
 * as the model finished, then released (or failed) the item through `call`, whose backoff gives up after ~13 s.
 * A pool saturated for longer made that settle throw "The database pool had no free connection"; the catch
 * swallowed it as "lease already gone", nothing renewed the live lease, and the queue's expiry charged the
 * attempt (LEASE_EXPIRED, then ATTEMPTS_EXHAUSTED) for a failure the lane had just refunded as Brain's own.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  BRAIN_PAUSE_MS,
  BRAIN_PAUSE_REASON,
  NOT_REACHED_BACKOFF_MS,
  SETTLE_BACKOFF_MS,
  brainPauseRemaining,
  connectionMeasures,
  freeLaneSkips,
  keepLeaseAlive,
  noteBrainUnavailable,
  resetBrainPause,
  retryNotReached,
  settleLease,
  takeOne,
} from '../server/services/freeLane/worker.ts';

const POOL_FULL = 'The database pool had no free connection within 5000 ms (593 caller(s) waiting)';
const BUSY = 'Brain is temporarily busy (its database did not answer in time). This is not an authorization problem and nothing was refused: send the same call again shortly.';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A queue's lease as the database keeps it: a heartbeat extends it only while the database answers, a settle
 * lands only while it answers, and the expiry sweep charges the attempt once it has run out unsettled.
 */
function fakeLease(input: { leaseMs: number; outageMs: number }) {
  const start = Date.now();
  let expiresAt = start + input.leaseMs;
  let settled = false;
  let expired = false;
  let renewals = 0;
  const down = () => Date.now() - start < input.outageMs;
  const sweep = () => {
    if (!settled && Date.now() > expiresAt) expired = true;
  };
  return {
    renew: async () => {
      sweep();
      if (expired) throw Object.assign(new Error('This lease is no longer current'), { category: 'FENCE_LOST' });
      if (down()) throw new Error(POOL_FULL);
      renewals += 1;
      expiresAt = Date.now() + input.leaseMs;
    },
    release: async () => {
      sweep();
      if (expired) throw Object.assign(new Error('This lease is no longer current'), { category: 'FENCE_LOST' });
      if (down()) throw new Error(POOL_FULL);
      settled = true;
    },
    state: () => {
      sweep();
      return { settled, expired, renewals };
    },
  };
}

afterEach(() => resetBrainPause());

describe('settling a free-lane lease through a Brain database outage', () => {
  it('reproduces the recorded class: the old settle (heartbeat stopped, ~13 s backoff, error swallowed) lets a live lease expire', async () => {
    // The outage outlasts the settle's backoff (scaled: the ~13 s of NOT_REACHED_BACKOFF_MS becomes 13 ms) but not the
    // lease (20 min in production): the item is lost only because nobody settles or renews it afterwards.
    const lease = fakeLease({ leaseMs: 200, outageMs: 100 });
    const scaled = NOT_REACHED_BACKOFF_MS.map((ms) => ms / 1000);
    const stop = keepLeaseAlive(lease.renew, 10);
    // The model finishes: the heartbeat stopped here, before the settle.
    stop();
    try {
      await retryNotReached(lease.release, scaled);
    } catch {
      // "Lease already gone: the queue's expiry returns it." — it was not gone.
    }
    await sleep(250);
    expect(lease.state()).toMatchObject({ settled: false, expired: true });
  });

  it('keeps the heartbeat running and asks again until the release lands, so the lease never expires', async () => {
    const lease = fakeLease({ leaseMs: 200, outageMs: 100 });
    const stop = keepLeaseAlive(lease.renew, 10);
    const settled = await settleLease(lease.release, [30, 30, 30, 30, 30, 30, 30, 30]);
    stop();
    expect(settled.outcome).toBe('SETTLED');
    expect(settled.attempts).toBeGreaterThan(1);
    const state = lease.state();
    expect(state.settled).toBe(true);
    expect(state.expired).toBe(false);
    await sleep(250);
    expect(lease.state()).toMatchObject({ settled: true, expired: false });
  });

  it('asks again on "Brain is temporarily busy" exactly like a full pool', async () => {
    let calls = 0;
    const settled = await settleLease(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error(BUSY);
      },
      [1, 1, 1],
      async () => {},
    );
    expect(settled).toEqual({ outcome: 'SETTLED', attempts: 3 });
  });

  it('stops at once when the queue refuses the lease itself, and never retries an error that is not Brain being unreachable', async () => {
    let calls = 0;
    const gone = await settleLease(async () => {
      calls += 1;
      throw Object.assign(new Error('This lease is no longer current'), { category: 'FENCE_LOST' });
    }, [1, 1, 1], async () => {});
    expect(gone.outcome).toBe('LEASE_GONE');
    expect(calls).toBe(1);

    calls = 0;
    const refused = await settleLease(async () => {
      calls += 1;
      throw new Error('detail must be at most 600 characters');
    }, [1, 1, 1], async () => {});
    expect(refused.outcome).toBe('REFUSED');
    expect(calls).toBe(1);
  });

  it('says UNSETTLED_BRAIN_UNAVAILABLE past its bound instead of claiming the lease was gone', async () => {
    const waits: number[] = [];
    const settled = await settleLease(
      async () => {
        throw new Error(POOL_FULL);
      },
      SETTLE_BACKOFF_MS,
      async (ms) => {
        waits.push(ms);
      },
    );
    expect(settled.outcome).toBe('UNSETTLED_BRAIN_UNAVAILABLE');
    expect(settled.attempts).toBe(SETTLE_BACKOFF_MS.length + 1);
    expect(settled.error).toMatch(/no free connection/);
    expect(waits).toEqual(SETTLE_BACKOFF_MS);
    // Bounded well inside the 20-minute lease the heartbeat keeps renewing meanwhile.
    expect(SETTLE_BACKOFF_MS.reduce((a, b) => a + b, 0)).toBeLessThan(5 * 60_000);
  });
});

describe('claiming nothing new while Brain is unavailable', () => {
  it('pauses new claims after Brain did not answer, counts the decline, and reopens after the pause', async () => {
    expect(brainPauseRemaining()).toBe(0);
    const now = Date.now();
    noteBrainUnavailable(now);
    expect(brainPauseRemaining(now)).toBe(BRAIN_PAUSE_MS);
    expect(brainPauseRemaining(now + BRAIN_PAUSE_MS)).toBe(0);

    const before = freeLaneSkips()[BRAIN_PAUSE_REASON] ?? 0;
    // The pause declines before anything reaches Brain: no project lookup, no claim, no lease.
    const taken = await takeOne({} as Parameters<typeof takeOne>[0]);
    expect(taken).toEqual({ claimed: null, ok: false, ms: 0 });
    expect(freeLaneSkips()[BRAIN_PAUSE_REASON]).toBe(before + 1);
  });
});

describe('every FREE_LANE_ITEM row carries the connection state, not only a failed one', () => {
  // Reviewer finding F2: `measures.settle` was set only in the release and fail branches, so a row for a
  // submitted item carried no connection-state field and the rows could not show Brain's database answering.
  it('a submitted item says its lease was settled by the submission, with Brain available', () => {
    expect(connectionMeasures({ ok: true, refund: false, settled: null, pausedMs: 0 })).toEqual({
      settle: { outcome: 'SETTLED', by: 'SUBMIT' },
      brain: { pausedMs: 0, available: true },
    });
  });

  it('a submitted item during a claim pause still says Brain recently failed to answer', () => {
    expect(connectionMeasures({ ok: true, refund: false, settled: null, pausedMs: 42_000 }).brain).toEqual({ pausedMs: 42_000, available: false });
  });

  it('a released or failed item keeps the measured settle outcome and attempts, and says which call settled it', () => {
    expect(connectionMeasures({ ok: false, refund: true, settled: { outcome: 'SETTLED', attempts: 3 }, pausedMs: 0 }).settle).toEqual({
      outcome: 'SETTLED',
      by: 'RELEASE',
      attempts: 3,
    });
    expect(
      connectionMeasures({ ok: false, refund: false, settled: { outcome: 'UNSETTLED_BRAIN_UNAVAILABLE', attempts: 7, error: POOL_FULL }, pausedMs: BRAIN_PAUSE_MS }),
    ).toEqual({ settle: { outcome: 'UNSETTLED_BRAIN_UNAVAILABLE', by: 'FAIL', attempts: 7 }, brain: { pausedMs: BRAIN_PAUSE_MS, available: false } });
  });

  it('a failed item with no settle is recorded as null, never as an invented outcome', () => {
    expect(connectionMeasures({ ok: false, refund: false, settled: null, pausedMs: 0 }).settle).toBeNull();
  });
});
