/**
 * The free lane when the database has no connection to give (recorded failure class
 * RECURRING_OPERATIONAL_FAILURE, "Free Lane DB connections exhausted"): every way a connection
 * is refused is Brain's outage and never the item's failure, and a slot starts no claim into a
 * pool that already has a full pool's worth of callers queued. The backlog itself is drained at the
 * end, through the real worker and a pool that really runs out. That is the mechanism, not production:
 * what the live queue and `BRAIN_DATABASE_POOL_SIZE` read is measured after release.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as database from '../server/db/database.ts';
import { describePoolExhaustion } from '../server/db/adapters/postgres.ts';
import { createBin } from '../server/repos/bins.ts';
import { createFragments, createOrchestration, listClaimsForFragment } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import { enqueueWork, getWorkItem } from '../server/repos/workQueue.ts';
import { setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';
import { SLOTS_PER_DB_CONNECTION } from '../server/services/freeLane/capacity.ts';
import * as lane from '../server/services/freeLane/worker.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import type { SourceFetch } from '../server/services/sources/fetchForWorker.ts';
import { freshProject, type TestProject } from './helpers.ts';

const FULL = describePoolExhaustion({ total: 7, idle: 0, waiting: 12, max: 7, timeoutMs: 10_000 });
const BELOW_CEILING = describePoolExhaustion({ total: 3, idle: 0, waiting: 4, max: 7, timeoutMs: 10_000 });
const NO_CONNECTION: [string, string][] = [
  ['Brain’s own pool full', FULL],
  ['the pool below its ceiling with nothing handed out', BELOW_CEILING],
  ['the pooler refusing the client', '(EMAXCONNSESSION) max clients reached in session mode'],
  ['the pooler finding no backend', '(ECHECKOUTTIMEOUT) unable to check out connection from the pool after 15000ms in Session mode'],
  ['Postgres keeping its last slots', 'remaining connection slots are reserved for roles with the SUPERUSER attribute'],
  ['Postgres refusing another client', 'sorry, too many clients already'],
];

function classify(message: string) {
  const read = lane.classifyItemFailure({
    ok: false,
    why: lane.thrownReason(new Error(message)),
    workType: 'RESEARCH_AUDIT',
    touched: false,
    webSearchRefusing: false,
    searchStarved: false,
  });
  return { ...read, refunded: lane.refundsFailure({ ...read, strikes: 1, releasesSoFar: 0 }) };
}

describe('an error that says no connection was obtained', () => {
  it.each(NO_CONNECTION)('%s is asked again, and never charged to the item', async (_name, message) => {
    let calls = 0;
    const once = async () => {
      calls += 1;
      if (calls === 1) throw new Error(message);
      return 'submitted';
    };
    await expect(lane.retryNotReached(once, [1])).resolves.toBe('submitted');
    expect(calls).toBe(2);
    expect(classify(message)).toMatchObject({ brainUnavailable: true, refunded: true });
  });

  it.each(['The database did not answer in time.', 'Brain is temporarily busy', 'canceling statement due to statement timeout'])(
    'an outcome it cannot know is not asked again: %s',
    async (message) => {
      let calls = 0;
      await expect(lane.retryNotReached(async () => { calls += 1; throw new Error(message); }, [1, 1])).rejects.toThrow(message);
      expect(calls).toBe(1);
    },
  );

  it('still charges an answer Brain refused', () => {
    expect(classify('the claim cites no sentence')).toMatchObject({ brainUnavailable: false, refunded: false });
  });
});

const CONFIG: LaneConfig = { url: 'http://lane.test/v1', key: null, models: ['brain-a', 'brain-b'], dailyBudget: 100, timeoutMs: 1000 };
const PAGE_URL = 'https://www.bls.gov/ooh/office-and-administrative-support/receptionists.htm';
const PAGE =
  'Receptionists. Summary. The median hourly wage for receptionists was $17.39 in May 2024. ' +
  'Employment of receptionists is projected to show little or no change from 2024 to 2034. '.repeat(3);

const completer: Completer = async (_config, _model, _system, prompt) => {
  if (prompt.includes('Claims to verify:')) {
    const ids = [...prompt.matchAll(/"claimId": "([^"]+)"/g)].map((one) => one[1]);
    return JSON.stringify({
      verdicts: ids.map((claim_id) => ({
        claim_id, supports_claim: true, geography: 'MATCH', timeframe: 'MATCH', population: 'MATCH', definitions: 'MATCH',
        geography_basis: 'The page is the US national figure.', timeframe_basis: 'May 2024, inside the window.',
        population_basis: 'Receptionists, the population asked about.', definitions_basis: 'Median hourly wage as asked.',
      })),
      sufficiency: 'SUFFICIENT', missing_lanes: [],
    });
  }
  if (prompt.includes('Name up to')) return JSON.stringify({ urls: [PAGE_URL], search: 'receptionist wage' });
  const line = prompt.split('\n').find((one) => one.startsWith('[S') && one.includes('median hourly wage'));
  const ref = /\[S(\d+)\.(\d+)\]/.exec(line ?? '');
  return JSON.stringify({
    claims: [
      {
        claim: 'The US median hourly wage for receptionists was $17.39 in May 2024.',
        claim_type: 'SOURCED_FACT',
        source: Number(ref?.[1]),
        sentences: [Number(ref?.[2])],
        source_title: 'Receptionists',
        source_publisher: 'U.S. Bureau of Labor Statistics',
        source_date: '2025-04-18',
        evidence_lane: 'wage',
        primary_source: true,
        confidence: 0.9,
      },
    ],
  });
};

const fetchSource = async (url: string): Promise<SourceFetch> => ({
  readable: true, requestedUrl: url, finalUrl: url, status: 200, contentType: 'text/html',
  retrievedAt: new Date().toISOString(), sha256: 'x', text: PAGE, truncated: false, totalChars: PAGE.length,
});

/** One packet with `count` wage fragments, each queued as its own work item. */
async function queueFragments(play: TestProject, count: number): Promise<{ itemIds: string[]; fragmentIds: string[] }> {
  const projectId = play.project.id;
  const layerId = (await play.layerByName('Monetization Logic')).id;
  const title = 'Receptionist wage';
  const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: title });
  const orchestration = await createOrchestration({ projectId, layerId, runId: run.id, title, assignment: title, provider: 'WORKER', autoApprove: false });
  const fragments = await createFragments(
    Array.from({ length: count }, (_, index) => ({
      orchestrationId: orchestration.id, projectId, layerId, fragmentIndex: index, fragmentKey: index === 0 ? 'wage' : `wage-${index}`,
      question: 'What is the US median hourly wage of a receptionist?',
      geography: 'United States', timeframe: '2024', population: 'Receptionists', definitions: 'Median hourly wage',
      requiredEvidence: [{ id: 'wage', description: 'an official wage statistic', necessity: 'REQUIRED' as const }],
      acceptableSourceTypes: ['official statistics'], excludedSourceTypes: [], completionCriteria: ['One official wage figure'],
      dependsOn: [], minIndependentSources: 1, status: 'QUEUED' as const,
    })),
  );
  await createBin({
    projectId, kind: 'RESEARCH_PACKET', title, objective: title, orchestrationId: orchestration.id,
    manifest: {
      objective: title, why: 'test', lineage: { projectId, layerId, goal: title, orchestrationId: orchestration.id },
      units: [], acceptableSources: [], excludedSources: [], evidence: [], outputs: [], authorizedActions: [],
      prohibitedActions: [], budgetUnits: 1, retry: { maxAttempts: 3, backoffSeconds: 60 }, stoppingConditions: [],
    },
    completionContract: 'RESEARCH_PACKET_V1', createdByType: 'SYSTEM', createdById: 'test', ready: true,
  });
  const definition = workType('RESEARCH_FRAGMENT');
  const itemIds: string[] = [];
  for (const fragment of fragments) {
    itemIds.push((await enqueueWork({
      projectId, workType: 'RESEARCH_FRAGMENT', payload: definition.validate({}), requiredScopes: definition.requiredScopes,
      orchestrationId: orchestration.id, fragmentId: fragment.id, createdByType: 'SYSTEM',
    })).id);
  }
  return { itemIds, fragmentIds: fragments.map((one) => one.id) };
}

describe('a claim while the database pool is full', () => {
  let play: TestProject;
  let itemId = '';
  let fragmentId = '';

  const pool = (waiting: number, max = 7) =>
    vi.spyOn(database, 'databasePoolReadings').mockReturnValue({ workload: { total: max, idle: 0, waiting, max, timeoutMs: 10_000 }, control: null });

  async function take(over: Partial<lane.TakeInput> = {}) {
    const workers = await lane.ensureFreeWorkers(CONFIG);
    return () => lane.takeOne({ workers, worker: workers[0]!, index: 0, completer, fetchSource, search: async () => [], config: CONFIG, ...over });
  }

  beforeEach(async () => {
    play = await freshProject();
    lane.resetFreeLaneFitness();
    lane.resetFreeLaneMemberships();
    lane.resetPurposeCache();
    await setBrainOnlyMode(true, 'test', 'free lane exhaustion suite');
    ({ itemIds: [itemId], fragmentIds: [fragmentId] } = await queueFragments(play, 1) as { itemIds: [string]; fragmentIds: [string] });
  });

  afterEach(() => vi.restoreAllMocks());

  it('starts nothing and reads nothing, leaves the item queued, says why, and takes it once the pool drains', async () => {
    const run = await take();
    const reading = pool(7);
    const db = database.getDb();
    const statements = [vi.spyOn(db, 'all'), vi.spyOn(db, 'get'), vi.spyOn(db, 'run')];
    const before = lane.freeLaneSkips()[lane.POOL_FULL] ?? 0;
    expect((await run()).claimed).toBeNull();
    for (const one of statements) expect(one).not.toHaveBeenCalled();
    for (const one of statements) one.mockRestore();
    expect(lane.freeLaneSkips()[lane.POOL_FULL]).toBe(before + 1);
    expect(await getWorkItem(itemId)).toMatchObject({ state: 'QUEUED', attemptCount: 0 });

    reading.mockReturnValue({ workload: { total: 7, idle: 3, waiting: 0, max: 7, timeoutMs: 10_000 }, control: null });
    const taken = await run();
    expect(taken.claimed?.workItemId).toBe(itemId);
    expect(taken.ok).toBe(true);
  });

  it('claims as before with one momentary waiter', async () => {
    const run = await take();
    pool(1);
    expect((await run()).claimed?.workItemId).toBe(itemId);
  });

  it('keeps renewing and submits work already leased when the pool fills', async () => {
    let filled = false;
    const slow: Completer = async (...args) => {
      if (!filled) pool(50);
      filled = true;
      await new Promise((resolve) => setTimeout(resolve, 120));
      return completer(...args);
    };
    const run = await take({ completer: slow, heartbeatMs: 20 });
    const taken = await run();
    expect(filled).toBe(true);
    expect(taken).toMatchObject({ ok: true });
    const lease = await database.getDb().get<{ heartbeat_count: number; outcome: string | null }>(
      'SELECT heartbeat_count, outcome FROM work_leases WHERE work_item_id = ?', [itemId],
    );
    expect(Number(lease?.heartbeat_count)).toBeGreaterThan(0);
    expect(lease?.outcome).toBe('SUCCEEDED');
    expect(await listClaimsForFragment(fragmentId)).toHaveLength(1);
  });

  it('holds only at a full pool’s worth of waiters, and never on an unmeasured pool', () => {
    expect(lane.poolTooFullToClaim(null)).toBe(false);
    expect(lane.poolTooFullToClaim({ waiting: 0, max: 0 })).toBe(false);
    expect(lane.poolTooFullToClaim({ waiting: 6, max: 7 })).toBe(false);
    expect(lane.poolTooFullToClaim({ waiting: 7, max: 7 })).toBe(true);
  });
});

/**
 * A pool of `max` connections in front of the suite's own database, whichever backend that is. Every
 * statement outside a transaction, and every transaction for its whole length, checks one out and holds
 * it for a round trip; callers beyond `max` queue first come first served, and one that waits past the
 * timeout is refused in the adapter's own words. `databasePoolReadings` reports this pool's live
 * counters, so what the lane reads is the queue its own statements made.
 */
function boundedPool(max: number, { roundTripMs = 1, timeoutMs = 10_000 } = {}) {
  const db = database.getDb();
  const queue: (() => void)[] = [];
  const seen = { inUse: 0, peakInUse: 0, peakWaiting: 0, refused: 0 };
  const checkout = async (): Promise<void> => {
    if (seen.inUse >= max) {
      await new Promise<void>((resolve, reject) => {
        const granted = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => {
          queue.splice(queue.indexOf(granted), 1);
          seen.refused += 1;
          reject(new Error(describePoolExhaustion({ total: max, idle: 0, waiting: queue.length, max, timeoutMs })));
        }, timeoutMs);
        queue.push(granted);
        seen.peakWaiting = Math.max(seen.peakWaiting, queue.length);
      });
      return; // The connection was handed over, so `inUse` did not change.
    }
    seen.inUse += 1;
    seen.peakInUse = Math.max(seen.peakInUse, seen.inUse);
  };
  const giveBack = (): void => {
    const next = queue.shift();
    if (next) next();
    else seen.inUse -= 1;
  };
  for (const method of ['all', 'get', 'run', 'exec', 'transaction'] as const) {
    const real = (db[method] as (...args: unknown[]) => Promise<unknown>).bind(db);
    vi.spyOn(db, method).mockImplementation((async (...args: unknown[]) => {
      if (database.inTransaction()) return real(...args);
      await checkout();
      try {
        await new Promise((resolve) => setTimeout(resolve, roundTripMs));
        return await real(...args);
      } finally {
        giveBack();
      }
    }) as never);
  }
  vi.spyOn(database, 'databasePoolReadings').mockImplementation(() => ({
    workload: { total: seen.inUse, idle: 0, waiting: queue.length, max, timeoutMs }, control: null,
  }));
  /** Callers that are not the lane take every connection and queue a full pool's worth behind; returns their release. */
  const occupy = async (): Promise<() => void> => {
    for (let n = 0; n < max; n += 1) await checkout();
    const queued = Array.from({ length: max }, () => checkout());
    return () => {
      for (let n = 0; n < max; n += 1) giveBack();
      for (const one of queued) void one.then(giveBack);
    };
  };
  return { seen, occupy };
}

describe('a backlog behind a full database pool', () => {
  const BACKLOG = 240;
  const PACKETS = 4;
  /** The recorded acceptance line: the queue falls below this many items. */
  const CLEARED_BELOW = 200;

  afterEach(() => vi.restoreAllMocks());

  // 12 is the size the recorded objective names; 7 is smaller. The hold reads the pool's own `max`, so neither
  // size is a condition of the drain. What production runs is a deployment secret nothing in this repository sets.
  it.each([12, 7])('is untouched while the pool is full and falls below 200 once it is not (pool of %i)', async (max) => {
    const play = await freshProject();
    lane.resetFreeLaneFitness();
    lane.resetFreeLaneMemberships();
    lane.resetPurposeCache();
    await setBrainOnlyMode(true, 'test', 'free lane backlog suite');
    for (let packet = 0; packet < PACKETS; packet += 1) await queueFragments(play, BACKLOG / PACKETS);
    const workers = await lane.ensureFreeWorkers(CONFIG);
    const db = database.getDb();
    // Bound before the pool goes in front, so the suite's own counting takes no connection from the lane.
    const realAll = db.all.bind(db) as typeof db.all;
    const rows = () => realAll<{ state: string; attempt_count: number; work_type: string; fragment_id: string | null }>(
      'SELECT state, attempt_count, work_type, fragment_id FROM work_items WHERE project_id = ?', [play.project.id],
    );
    const queued = async () => (await rows()).filter((one) => one.state === 'QUEUED').length;
    expect(await queued()).toBe(BACKLOG);

    const { seen, occupy } = boundedPool(max);
    const release = await occupy();
    let stop = false;
    let claims = 0;
    const failures: unknown[] = [];
    const slot = async (index: number): Promise<void> => {
      while (!stop) {
        const base: lane.TakeInput = { workers, worker: workers[index]!, index, completer, fetchSource, search: async () => [], config: CONFIG };
        try {
          let taken = await lane.takeOne(base);
          if (!taken.claimed && !stop) taken = await lane.takeOne({ ...base, spillover: true });
          if (taken.claimed) claims += 1;
          else await new Promise((resolve) => setTimeout(resolve, 20));
        } catch (error) {
          failures.push(error);
          return;
        }
      }
    };
    const heldBefore = lane.freeLaneSkips()[lane.POOL_FULL] ?? 0;
    const slots = Array.from({ length: max * SLOTS_PER_DB_CONNECTION }, (_, k) => slot(k % workers.length));
    try {
      await vi.waitFor(() => expect((lane.freeLaneSkips()[lane.POOL_FULL] ?? 0) - heldBefore).toBeGreaterThanOrEqual(slots.length), 5_000);
      // Every slot asked, and not one added a statement to the outsiders' queue.
      expect(seen.peakWaiting).toBe(max);
      expect(claims).toBe(0);
      expect(await queued()).toBe(BACKLOG);

      release();
      await vi.waitFor(async () => expect(await queued()).toBeLessThan(CLEARED_BELOW), { timeout: 60_000, interval: 50 });
    } finally {
      stop = true;
      await Promise.all(slots);
    }
    expect(failures).toEqual([]);
    expect(seen.refused).toBe(0);
    expect(seen.peakInUse).toBe(max);
    const after = await rows();
    // The queue fell because the work was done, not because items were failed or dropped.
    expect(after.filter((one) => one.state === 'SUCCEEDED').length).toBeGreaterThan(BACKLOG - CLEARED_BELOW);
    expect(after.filter((one) => !['QUEUED', 'SUCCEEDED'].includes(one.state))).toEqual([]);
    expect(after.filter((one) => one.state === 'QUEUED' && Number(one.attempt_count) > 0)).toEqual([]);
    // Items finishing together in one packet queued one check each, never one per completion.
    const checks = after.filter((one) => one.work_type === 'RESEARCH_VERIFY').map((one) => one.fragment_id);
    expect(checks.length).toBeGreaterThan(0);
    expect(new Set(checks).size).toBe(checks.length);
  }, 90_000);
});
