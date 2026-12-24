/**
 * The free lane when the database has no connection to give (recorded failure class
 * RECURRING_OPERATIONAL_FAILURE, "Free Lane DB connections exhausted"): every way a connection
 * is refused is Brain's outage and never the item's failure, and a slot starts no claim into a
 * pool whose connections are all in use while its queue is costing callers a real wait. A burst
 * that clears in milliseconds, over idle connections or busy ones, holds nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as database from '../server/db/database.ts';
import { describePoolExhaustion } from '../server/db/adapters/postgres.ts';
import { countDatabaseFailure, noteCheckout, resetInfraCounters } from '../server/db/infra.ts';
import { createBin } from '../server/repos/bins.ts';
import { createFragments, createOrchestration, listClaimsForFragment } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import { enqueueWork, getWorkItem } from '../server/repos/workQueue.ts';
import { setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';
import { SATURATION_WAIT_MS } from '../server/services/freeLane/capacity.ts';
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

describe('a claim while the database pool is full', () => {
  let play: TestProject;
  let itemId = '';
  let fragmentId = '';

  const pool = (waiting: number, { max = 7, idle = 0, total = 7 }: { max?: number; idle?: number; total?: number } = {}) =>
    vi.spyOn(database, 'databasePoolReadings').mockReturnValue({ workload: { total, idle, waiting, max, timeoutMs: 10_000 }, control: null });

  async function take(over: Partial<lane.TakeInput> = {}) {
    const workers = await lane.ensureFreeWorkers(CONFIG);
    return () => lane.takeOne({ workers, worker: workers[0]!, index: 0, completer, fetchSource, search: async () => [], config: CONFIG, ...over });
  }

  beforeEach(async () => {
    play = await freshProject();
    resetInfraCounters();
    lane.resetFreeLaneFitness();
    lane.resetFreeLaneMemberships();
    lane.resetPurposeCache();
    await setBrainOnlyMode(true, 'test', 'free lane exhaustion suite');
    const projectId = play.project.id;
    const layerId = (await play.layerByName('Monetization Logic')).id;
    const title = 'Receptionist wage';
    const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: title });
    const orchestration = await createOrchestration({ projectId, layerId, runId: run.id, title, assignment: title, provider: 'WORKER', autoApprove: false });
    const [fragment] = await createFragments([
      {
        orchestrationId: orchestration.id, projectId, layerId, fragmentIndex: 0, fragmentKey: 'wage',
        question: 'What is the US median hourly wage of a receptionist?',
        geography: 'United States', timeframe: '2024', population: 'Receptionists', definitions: 'Median hourly wage',
        requiredEvidence: [{ id: 'wage', description: 'an official wage statistic', necessity: 'REQUIRED' }],
        acceptableSourceTypes: ['official statistics'], excludedSourceTypes: [], completionCriteria: ['One official wage figure'],
        dependsOn: [], minIndependentSources: 1, status: 'QUEUED',
      },
    ]);
    fragmentId = fragment!.id;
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
    itemId = (await enqueueWork({
      projectId, workType: 'RESEARCH_FRAGMENT', payload: definition.validate({}), requiredScopes: definition.requiredScopes,
      orchestrationId: orchestration.id, fragmentId, createdByType: 'SYSTEM',
    })).id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetInfraCounters();
  });

  it('starts nothing and reads nothing, leaves the item queued, says why, and takes it once the pool drains', async () => {
    const run = await take();
    const reading = pool(7);
    noteCheckout('WORKLOAD', 1_500);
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
      if (!filled) {
        pool(50);
        noteCheckout('WORKLOAD', 1_500);
      }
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

  it.each([
    ['every connection idle, the burst not yet handed out', { idle: 7 }, 1_500],
    ['one connection idle', { idle: 1 }, 1_500],
    ['the pool still opening connections', { total: 3 }, 1_500],
    ['every connection in use, no caller having really waited', {}, 28],
  ])('claims through a momentary queue as long as the pool: %s', async (_name, shape, waitedMs) => {
    const run = await take();
    pool(12, shape);
    noteCheckout('WORKLOAD', waitedMs);
    expect((await run()).claimed?.workItemId).toBe(itemId);
  });

  it('holds when the callers ahead gave up without ever getting a connection', async () => {
    const run = await take();
    pool(12);
    countDatabaseFailure('POOL_CHECKOUT_TIMEOUT');
    expect((await run()).claimed).toBeNull();
    expect(await getWorkItem(itemId)).toMatchObject({ state: 'QUEUED', attemptCount: 0 });
  });

  it('does not hold on a wait older than one checkout timeout, or on the control pool’s', async () => {
    const run = await take();
    pool(12);
    noteCheckout('CONTROL', 5_000);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 11_000);
    noteCheckout('WORKLOAD', 5_000);
    clock.mockRestore();
    expect((await run()).claimed?.workItemId).toBe(itemId);
  });

  it('claims while a burst of reads is queued on the real pool', async () => {
    const run = await take();
    const max = database.databasePoolReadings()?.workload.max ?? 4;
    // Issued in the same tick as the claim: on Postgres all of them are queued when the gate reads the pool.
    const burst = Array.from({ length: max * 2 }, () => database.getDb().get('SELECT 1 AS n'));
    const before = lane.freeLaneSkips()[lane.POOL_FULL] ?? 0;
    const claim = run();
    expect(lane.freeLaneSkips()[lane.POOL_FULL] ?? 0).toBe(before);
    await Promise.all(burst);
    expect((await claim).claimed?.workItemId).toBe(itemId);
  });

  it('holds only when every connection is in use, a full pool’s worth waits, and the wait was real', () => {
    const full = { total: 7, idle: 0, waiting: 7, max: 7, longestWaitMs: lane.CLAIM_HOLD_WAIT_MS };
    expect(lane.poolTooFullToClaim(full)).toBe(true);
    expect(lane.poolTooFullToClaim(null)).toBe(false);
    for (const short of [{ total: 0, waiting: 0, max: 0 }, { waiting: 6 }, { idle: 1 }, { total: 6 }, { longestWaitMs: lane.CLAIM_HOLD_WAIT_MS - 1 }]) {
      expect(lane.poolTooFullToClaim({ ...full, ...short }), JSON.stringify(short)).toBe(false);
    }
    // One line for the lane's two readers of the same queue.
    expect(lane.CLAIM_HOLD_WAIT_MS).toBe(SATURATION_WAIT_MS);
  });
});
