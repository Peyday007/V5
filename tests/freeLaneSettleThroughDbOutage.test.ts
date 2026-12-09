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
import { freshProject, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { findTool } from '../server/mcp/tools.ts';
import { createBin } from '../server/repos/bins.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration } from '../server/repos/research.ts';
import { enqueueWork, getWorkItem } from '../server/repos/workQueue.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import { resetSearchState, webSearch, webSearchRefusing } from '../server/services/sources/discover.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';
import type { SourceFetch } from '../server/services/sources/fetchForWorker.ts';
import {
  BRAIN_PAUSE_MS,
  BRAIN_PAUSE_REASON,
  NOT_REACHED_BACKOFF_MS,
  SETTLE_BACKOFF_MS,
  brainPauseRemaining,
  ensureFreeWorkers,
  connectionMeasures,
  freeLaneSkips,
  keepLeaseAlive,
  noteBrainUnavailable,
  resetBrainPause,
  resetFreeLaneFitness,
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

  it('does not record a refusal after an unanswered ask as the lease being taken back: that ask may have committed', async () => {
    // The recorded ambiguity: the first release commits, but its answer is lost to a timeout ("Brain is temporarily
    // busy (its database did not answer in time)" — an unknown outcome, invariant 26). The repeat meets the fence.
    let committed = false;
    let calls = 0;
    const settled = await settleLease(
      async () => {
        calls += 1;
        if (committed) throw Object.assign(new Error('This lease is no longer current'), { category: 'FENCE_LOST' });
        committed = true;
        throw new Error(BUSY);
      },
      [1, 1, 1],
      async () => {},
    );
    expect(committed).toBe(true);
    expect(calls).toBe(2);
    // Not LEASE_GONE: the rows must not say the queue took back a lease this worker may have settled.
    expect(settled.outcome).toBe('LEASE_GONE_AFTER_UNKNOWN');
    expect(settled.outcome).not.toBe('LEASE_GONE');
    expect(settled.attempts).toBe(2);

    // A full pool on the earlier ask is the same unknown.
    calls = 0;
    const afterPool = await settleLease(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error(POOL_FULL);
        throw Object.assign(new Error('This lease is no longer current'), { category: 'FENCE_LOST' });
      },
      [1, 1, 1],
      async () => {},
    );
    expect(afterPool).toMatchObject({ outcome: 'LEASE_GONE_AFTER_UNKNOWN', attempts: 2 });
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

/*
 * The same recorded class through the lane's real entry point, `takeOne`: a fragment fails, and Brain's database
 * refuses the settle (`brain_fail_work`, or `brain_release_work` when the failure is refunded) for longer than
 * `call`'s own backoff. Before the fix the heartbeat had already stopped and the settle's error was swallowed, so
 * the item stayed LEASED with nothing renewing it until the queue's expiry charged it. Now the heartbeat runs
 * until the settle lands, the settle asks again, and the item's FREE_LANE_ITEM row says SETTLED.
 */
describe('takeOne settles a failed item through a Brain database outage', () => {
  const CONFIG: LaneConfig = { url: 'http://lane.test/v1', key: null, models: ['brain-a', 'brain-b'], dailyBudget: 100, timeoutMs: 1000 };
  /** Every page the model names is gone, so the fragment fails with no readable source. */
  const fetchSource = async (url: string): Promise<SourceFetch> => ({
    readable: false,
    requestedUrl: url,
    finalUrl: null,
    status: 404,
    retrievedAt: new Date().toISOString(),
    reason: 'HTTP_ERROR' as never,
    detail: '404',
  });
  const completer: Completer = async (_config, _name, _system, prompt) =>
    prompt.includes('Name up to') ? JSON.stringify({ urls: ['https://www.example.gov/rates/2026-contractor-rates.htm'] }) : '{}';

  // Production's backoffs (13 s inside `call`, minutes inside `settleLease`) scaled to milliseconds, in place,
  // because `call` and `takeOne` read them by reference; restored after every test.
  const notReached = [...NOT_REACHED_BACKOFF_MS];
  const settleBackoff = [...SETTLE_BACKOFF_MS];
  const restores: (() => void)[] = [];
  afterEach(() => {
    NOT_REACHED_BACKOFF_MS.splice(0, NOT_REACHED_BACKOFF_MS.length, ...notReached);
    SETTLE_BACKOFF_MS.splice(0, SETTLE_BACKOFF_MS.length, ...settleBackoff);
    while (restores.length > 0) restores.pop()!();
    resetSearchState();
  });

  /** Wrap one of Brain's real tools for the length of a test. */
  function wrapTool(name: string, wrap: (run: (...args: never[]) => Promise<unknown>) => (...args: never[]) => Promise<unknown>): void {
    const tool = findTool(name) as unknown as { run: (...args: never[]) => Promise<unknown> };
    const original = tool.run;
    tool.run = wrap(original.bind(tool));
    restores.push(() => {
      tool.run = original;
    });
  }

  async function fragmentQueued(play: TestProject): Promise<string> {
    const projectId = play.project.id;
    const layerId = (await play.layerByName('Monetization Logic')).id;
    const title = 'Contractor rates';
    const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: title });
    const orchestration = await createOrchestration({
      projectId,
      layerId,
      runId: run.id,
      title,
      assignment: 'What does PA DEP pay abandoned mine reclamation contractors?',
      provider: 'WORKER',
      autoApprove: false,
    });
    const [fragment] = await createFragments([
      {
        orchestrationId: orchestration.id,
        projectId,
        layerId,
        fragmentIndex: 0,
        fragmentKey: 'amr-rates',
        question: 'What does PA DEP pay abandoned mine reclamation contractors per job?',
        geography: 'Pennsylvania',
        timeframe: '2026',
        population: 'Reclamation contractors',
        definitions: 'Contract award value',
        requiredEvidence: [{ id: 'price', description: 'a published award value', necessity: 'REQUIRED' }],
        acceptableSourceTypes: ['official procurement records'],
        excludedSourceTypes: [],
        completionCriteria: ['One award value'],
        dependsOn: [],
        minIndependentSources: 1,
        status: 'QUEUED',
      },
    ]);
    await createBin({
      projectId,
      kind: 'RESEARCH_PACKET',
      title,
      objective: title,
      orchestrationId: orchestration.id,
      manifest: {
        objective: title,
        why: 'test',
        lineage: { projectId, layerId, goal: title, orchestrationId: orchestration.id },
        units: [],
        acceptableSources: [],
        excludedSources: [],
        evidence: [],
        outputs: [],
        authorizedActions: [],
        prohibitedActions: [],
        budgetUnits: 1,
        retry: { maxAttempts: 3, backoffSeconds: 60 },
        stoppingConditions: [],
      },
      completionContract: 'RESEARCH_PACKET_V1',
      createdByType: 'SYSTEM',
      createdById: 'test',
      ready: true,
    });
    const definition = workType('RESEARCH_FRAGMENT');
    const item = await enqueueWork({
      projectId,
      workType: 'RESEARCH_FRAGMENT',
      payload: definition.validate({}),
      requiredScopes: definition.requiredScopes,
      orchestrationId: orchestration.id,
      fragmentId: fragment!.id,
      createdByType: 'SYSTEM',
    });
    return item.id;
  }

  for (const path of [
    { settleTool: 'brain_fail_work', searchRefusing: false, outcome: 'FAILED_RETRYABLE', attemptCount: 1 },
    { settleTool: 'brain_release_work', searchRefusing: true, outcome: 'RELEASED_TRANSIENT', attemptCount: 0 },
  ]) {
    it(`keeps renewing the lease until ${path.settleTool} lands, and records the settle as SETTLED`, async () => {
      const play = await freshProject();
      resetFreeLaneFitness();
      resetSearchState();
      await setBrainOnlyMode(true, 'test', 'free lane settle-through-outage suite');
      if (path.searchRefusing) {
        // Both DuckDuckGo endpoints answer with an anomaly page: the failure is refunded and the item released.
        const refused = (async () => new Response('', { status: 202 })) as unknown as typeof fetch;
        await webSearch('pa dep abandoned mine reclamation contractor rates', { fetchImpl: refused, sleepMs: async () => {} });
        expect(webSearchRefusing()).toBe(true);
      }
      const id = await fragmentQueued(play);

      NOT_REACHED_BACKOFF_MS.splice(0, NOT_REACHED_BACKOFF_MS.length, 5, 5, 5);
      SETTLE_BACKOFF_MS.splice(0, SETTLE_BACKOFF_MS.length, 40, 40, 40, 40, 40, 40);

      // Brain's pool stays full for the settle's first eight tries: two whole `call` backoffs, then it answers.
      let settleTries = 0;
      let outageStarted = false;
      let settledAt = false;
      let heartbeatsDuringOutage = 0;
      wrapTool(path.settleTool, (run) => async (...args) => {
        settleTries += 1;
        if (settleTries <= 8) {
          outageStarted = true;
          throw new Error(POOL_FULL);
        }
        const value = await run(...args);
        settledAt = true;
        return value;
      });
      wrapTool('brain_heartbeat_work', (run) => async (...args) => {
        if (outageStarted && !settledAt) heartbeatsDuringOutage += 1;
        return run(...args);
      });

      const workers = await ensureFreeWorkers(CONFIG);
      const taken = await takeOne({ workers, worker: workers[0]!, index: 0, completer, fetchSource, search: async () => [], config: CONFIG, heartbeatMs: 10 });
      expect(taken.claimed?.workItemId).toBe(id);

      // The settle reached Brain once the pool answered: the item is back in the queue, not stranded LEASED.
      expect(settleTries).toBe(9);
      const item = await getWorkItem(id);
      expect(item?.state).toBe('QUEUED');
      expect(item?.attemptCount).toBe(path.attemptCount);
      // The lease was renewed all through the outage, not abandoned when the model finished.
      expect(heartbeatsDuringOutage).toBeGreaterThanOrEqual(2);

      const [row] = await getDb().all<{ outcome: string; measures: string }>(
        "SELECT outcome, measures FROM bin_events WHERE event_type = 'FREE_LANE_ITEM' AND work_item_id = ?",
        [id],
      );
      expect(row?.outcome).toBe(path.outcome);
      const measures = JSON.parse(row!.measures);
      expect(measures.settle).toEqual({ outcome: 'SETTLED', by: path.settleTool === 'brain_fail_work' ? 'FAIL' : 'RELEASE', attempts: 3 });
      // The row carries the lane's view of Brain's database too: the settle landed, so no claim pause is running.
      expect(measures.brain).toEqual({ pausedMs: 0, available: true });
      // The settle landed: the lane does not pause new claims.
      expect(brainPauseRemaining()).toBe(0);
    });
  }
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
