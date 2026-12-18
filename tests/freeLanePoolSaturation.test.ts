/**
 * OPERATOR:RECURRING_OPERATIONAL_FAILURE:71893dd30167e7d2 — "dfx_free_lane_pool inventory: 8365 items
 * waiting, current pool 8, 24 workers, DB saturated". Every free-lane slot met Brain's full database
 * pool on its own, and each idle slot's next claim pass went straight back to it, so the lane's own
 * asking kept the pool full. One observation that Brain was not reached now holds the whole lane's
 * new claims; the queued items wait, uncharged, and are claimed again once the hold ends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject, type TestProject } from './helpers.ts';
import { createBin } from '../server/repos/bins.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration } from '../server/repos/research.ts';
import { enqueueWork, getWorkItem } from '../server/repos/workQueue.ts';
import * as queue from '../server/repos/workQueue.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { getDb } from '../server/db/database.ts';
import { setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import {
  BRAIN_HOLD_MAX_MS,
  BRAIN_HOLD_MS,
  brainHoldRemainingMs,
  brainHoldSkipCount,
  brainHoldStreakCount,
  ensureFreeWorkers,
  FREE_LANE_HOLD_CLASS,
  freeLaneHoldReading,
  freeLaneSkips,
  noteBrainAnswered,
  noteBrainUnavailable,
  resetBrainHold,
  resetFreeLaneFitness,
  takeOne,
} from '../server/services/freeLane/worker.ts';
import { resetSearchState } from '../server/services/sources/discover.ts';
import {
  CONNECTION_LOAD_MIN_SAMPLES,
  controlStep,
  HOLD_RESUME_STAGGER_MS,
  IDLE_SLEEP_MS,
  laneSlotsPerConnection,
  lastControlReading,
  poolShare,
  SLOTS_PER_DB_CONNECTION,
  slotPauseMs,
  slotShare,
  slotsPerConnection,
  startAdaptivePool,
  stopAdaptivePool,
  type ConnectionLoad,
  type Pressure,
} from '../server/services/freeLane/capacity.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';
import type { SourceFetch } from '../server/services/sources/fetchForWorker.ts';

const CONFIG: LaneConfig = { url: 'http://lane.test/v1', key: null, models: ['brain-a', 'brain-b'], dailyBudget: 100, timeoutMs: 1000 };
const POOL_FULL = 'The database pool had no free connection within 10000ms: 8/8 connection(s) in use, 0 idle, 24 caller(s) waiting.';
const SLOTS = 12;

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
  prompt.includes('Name up to') ? JSON.stringify({ urls: ['https://www.example.gov/rates/2026.htm'] }) : '{}';

let play: TestProject;

async function fragmentQueued(n: number): Promise<string> {
  const projectId = play.project.id;
  const layerId = (await play.layerByName('Monetization Logic')).id;
  const title = `Contractor rates ${n}`;
  const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: title });
  const orchestration = await createOrchestration({
    projectId, layerId, runId: run.id, title, assignment: `What does an agency pay contractors (${n})?`, provider: 'WORKER', autoApprove: false,
  });
  const [fragment] = await createFragments([{
    orchestrationId: orchestration.id,
    projectId,
    layerId,
    fragmentIndex: 0,
    fragmentKey: `rates-${n}`,
    question: `What does the agency pay reclamation contractors per job (${n})?`,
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
  }]);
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
      units: [], acceptableSources: [], excludedSources: [], evidence: [], outputs: [],
      authorizedActions: [], prohibitedActions: [], budgetUnits: 1,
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

beforeEach(async () => {
  play = await freshProject();
  resetFreeLaneFitness();
  resetSearchState();
  resetBrainHold();
  await setBrainOnlyMode(true, 'test', 'free lane pool saturation suite');
});

afterEach(() => {
  stopAdaptivePool();
  vi.restoreAllMocks();
  resetBrainHold();
  resetSearchState();
});

describe('the free lane under a saturated Brain database pool', () => {
  it('holds every slot\'s new claims after one slot finds the pool full, so the lane stops adding to it', async () => {
    const ids = [await fragmentQueued(1), await fragmentQueued(2)];
    const workers = await ensureFreeWorkers(CONFIG);
    let claimPasses = 0;
    vi.spyOn(queue, 'claimWork').mockImplementation(async () => {
      claimPasses += 1;
      throw new Error(POOL_FULL);
    });
    const slotPass = (k: number) => takeOne({
      workers, worker: workers[k % workers.length]!, index: k % workers.length, completer, fetchSource, search: async () => [], config: CONFIG,
    }).then((r) => r.claimed, (error: Error) => error);

    // The first wave meets the full pool: each slot that was already asking fails as before.
    const first = await Promise.all(Array.from({ length: SLOTS }, (_, k) => slotPass(k)));
    expect(first.some((r) => r instanceof Error && /no free connection/.test(r.message))).toBe(true);
    const firstPasses = claimPasses;
    expect(firstPasses).toBeGreaterThan(0);
    expect(firstPasses).toBeLessThanOrEqual(SLOTS);
    expect(brainHoldRemainingMs()).toBeGreaterThan(0);

    // Every later pass inside the hold reaches no claim at all. Before the hold, each of these
    // waves cost the saturated pool another SLOTS claim passes (the recorded failure class).
    for (let wave = 0; wave < 3; wave += 1) {
      const later = await Promise.all(Array.from({ length: SLOTS }, (_, k) => slotPass(k)));
      expect(later).toEqual(Array.from({ length: SLOTS }, () => null));
    }
    expect(claimPasses).toBe(firstPasses);
    expect(brainHoldSkipCount()).toBe(3 * SLOTS);
    expect(Object.keys(freeLaneSkips()).some((key) => /lane holding new claims/.test(key))).toBe(true);

    // The outage charged nothing: the items wait, queued, with no attempt spent.
    for (const id of ids) expect(await getWorkItem(id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 0 });
  });

  it('claims the waiting backlog again once Brain answers, and drains it', async () => {
    const ids = [await fragmentQueued(1), await fragmentQueued(2), await fragmentQueued(3)];
    const workers = await ensureFreeWorkers(CONFIG);
    const full = vi.spyOn(queue, 'claimWork').mockImplementation(async () => { throw new Error(POOL_FULL); });
    await expect(takeOne({
      workers, worker: workers[0]!, index: 0, completer, fetchSource, search: async () => [], config: CONFIG,
    })).rejects.toThrow(/no free connection/);
    expect(brainHoldRemainingMs()).toBeGreaterThan(0);
    full.mockRestore();

    // The hold ends (the database answered for its length): the lane claims every waiting item again.
    resetBrainHold();
    const taken = new Set<string>();
    for (let pass = 0; pass < ids.length * 2 && taken.size < ids.length; pass += 1) {
      const { claimed } = await takeOne({
        workers, worker: workers[pass % workers.length]!, index: pass % workers.length, completer, fetchSource, search: async () => [], config: CONFIG,
        spillover: true,
      });
      if (claimed) taken.add(claimed.workItemId);
    }
    expect([...taken].sort()).toEqual([...ids].sort());
    // None is left waiting unclaimed: each was leased and worked to an outcome of the lane's own.
    for (const id of ids) {
      const item = await getWorkItem(id);
      expect(item!.leaseGeneration).toBeGreaterThan(0);
    }
    expect(brainHoldRemainingMs()).toBe(0);
  });

  it('ends the doubling streak through takeOne itself once a pass is answered, including one with nothing to claim', async () => {
    const id = await fragmentQueued(1);
    const workers = await ensureFreeWorkers(CONFIG);
    let clock = 5_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const pass = () => takeOne({ workers, worker: workers[0]!, index: 0, completer, fetchSource, search: async () => [], config: CONFIG });

    // Two holds that each ended into a pool still full: the streak is two, the next hold would be four times the shortest.
    const full = vi.spyOn(queue, 'claimWork').mockImplementation(async () => { throw new Error(POOL_FULL); });
    await expect(pass()).rejects.toThrow(/no free connection/);
    clock += brainHoldRemainingMs(clock);
    await expect(pass()).rejects.toThrow(/no free connection/);
    expect(brainHoldStreakCount()).toBe(2);

    // Inside the hold a pass is skipped without asking Brain, and that is not an answer.
    const skipped = await pass();
    expect(skipped.claimed).toBeNull();
    expect(brainHoldStreakCount()).toBe(2);

    // The hold ends and Brain answers a pass that finds nothing queued: the streak ends there.
    clock += brainHoldRemainingMs(clock);
    full.mockRestore();
    const nothing = vi.spyOn(queue, 'claimWork').mockImplementation(async () => []);
    const answered = await pass();
    expect(nothing).toHaveBeenCalled();
    nothing.mockRestore();
    expect(answered.claimed).toBeNull();
    expect(brainHoldStreakCount()).toBe(0);

    // So the next saturation is held for the shortest time again, not four times it.
    vi.spyOn(queue, 'claimWork').mockImplementation(async () => { throw new Error(POOL_FULL); });
    await expect(pass()).rejects.toThrow(/no free connection/);
    expect(brainHoldRemainingMs(clock)).toBe(BRAIN_HOLD_MS);
    // None of it charged the waiting item.
    expect(await getWorkItem(id)).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 0 });
  });

  it('ends the streak on a pass Brain answered that returned before any claim (no project to claim for)', async () => {
    const workers = await ensureFreeWorkers(CONFIG);
    let clock = 9_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    // Two holds that ended into a pool still full.
    noteBrainUnavailable(new Error(POOL_FULL), clock);
    clock += brainHoldRemainingMs(clock);
    noteBrainUnavailable(new Error(POOL_FULL), clock);
    clock += brainHoldRemainingMs(clock);
    expect(brainHoldStreakCount()).toBe(2);

    // Nothing is queued anywhere: the pass reads the worker's projects, finds none and returns
    // before it reaches a claim. Brain answered it all the same.
    const claims = vi.spyOn(queue, 'claimWork');
    const result = await takeOne({ workers, worker: workers[0]!, index: 0, completer, fetchSource, search: async () => [], config: CONFIG });
    expect(result.claimed).toBeNull();
    expect(claims).not.toHaveBeenCalled();
    expect(brainHoldStreakCount()).toBe(0);
    noteBrainUnavailable(new Error(POOL_FULL), clock);
    expect(brainHoldRemainingMs(clock)).toBe(BRAIN_HOLD_MS);
  });

  // Review finding F4: the hold was a second, process-local throttle the controller's reading and the
  // operator's inventory could not see — it only incremented the decline tally, so thousands waited
  // beside idle slots with no recorded reason. It is now recorded where the controller records its
  // own responses to database pressure, and read beside the waiting count.
  it('records the hold where the controller records its responses, with its cause and the passes it skipped', async () => {
    await fragmentQueued(1);
    const workers = await ensureFreeWorkers(CONFIG);
    const claim = vi.spyOn(queue, 'claimWork').mockImplementation(async () => { throw new Error(POOL_FULL); });
    const slotPass = (k: number) => takeOne({
      workers, worker: workers[k % workers.length]!, index: k % workers.length, completer, fetchSource, search: async () => [], config: CONFIG,
    }).then((r) => r.claimed, (error: Error) => error);
    await Promise.all(Array.from({ length: SLOTS }, (_, k) => slotPass(k)));
    await Promise.all(Array.from({ length: SLOTS }, (_, k) => slotPass(k)));

    // The reading says the lane is holding, why, and how much it declined — not only a tally.
    const reading = freeLaneHoldReading();
    expect(reading).toMatchObject({ held: true, streak: 1, skipped: SLOTS });
    expect(reading.cause).toMatch(/no free connection/);
    expect(reading.since).not.toBeNull();

    type Row = { outcome: string; reason: string; measures: string; evidence_class: string };
    const rows = async () => getDb().all<Row>(
      "SELECT outcome, reason, measures, evidence_class FROM bin_events WHERE event_type = 'FREE_LANE_CAPACITY' AND workload_class = ? ORDER BY at, id",
      [FREE_LANE_HOLD_CLASS],
    );
    // One row per hold, never one per slot.
    await vi.waitFor(async () => expect((await rows()).map((r) => r.outcome)).toEqual(['HOLD']));
    const [hold] = await rows();
    expect(hold!.evidence_class).toBe('MEASURED');
    expect(hold!.reason).toMatch(/holding new claims .*Brain database unavailable/);
    expect(JSON.parse(hold!.measures)).toMatchObject({ holdMs: BRAIN_HOLD_MS, streak: 1 });

    // Brain answers a claim pass after the hold: the lane resumes and records how long it held and what it skipped.
    claim.mockImplementation(async () => []);
    const later = Date.now() + BRAIN_HOLD_MS + 1;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await slotPass(0);
    await vi.waitFor(async () => expect((await rows()).map((r) => r.outcome)).toEqual(['HOLD', 'RESUME']));
    const resume = (await rows())[1]!;
    expect(resume.reason).toMatch(/claims resumed after \d+ms held \(12 claim pass\(es\) skipped\)/);
    expect(JSON.parse(resume.measures)).toMatchObject({ skipped: SLOTS, cause: expect.stringMatching(/no free connection/) });
    expect(freeLaneHoldReading(later)).toMatchObject({ held: false, streak: 0, since: null, skipped: 0 });
  });

  it('holds longer while the pool stays full, never past the ceiling, and starts short again once Brain answers', () => {
    const t0 = 1_000_000;
    expect(noteBrainUnavailable(new Error('HTTP 429 from provider'), t0)).toBe(false);
    expect(brainHoldRemainingMs(t0)).toBe(0);

    expect(noteBrainUnavailable(new Error(POOL_FULL), t0)).toBe(true);
    expect(brainHoldRemainingMs(t0)).toBe(BRAIN_HOLD_MS);
    // A second slot's failure inside the hold is the same observation, not a longer hold.
    expect(noteBrainUnavailable(new Error('too many clients already'), t0 + 1)).toBe(true);
    expect(brainHoldRemainingMs(t0 + 1)).toBe(BRAIN_HOLD_MS - 1);

    let now = t0 + BRAIN_HOLD_MS;
    const lengths: number[] = [];
    for (let k = 0; k < 6; k += 1) {
      noteBrainUnavailable(new Error('Brain is temporarily busy'), now);
      lengths.push(brainHoldRemainingMs(now));
      now += brainHoldRemainingMs(now);
    }
    expect(lengths).toEqual([2, 4, 8, 8, 8, 8].map((x) => Math.min(BRAIN_HOLD_MAX_MS, BRAIN_HOLD_MS * x)));

    // An answer inside a hold does not end the streak: the hold is still running.
    noteBrainAnswered(now - 1);
    expect(brainHoldStreakCount()).toBeGreaterThan(0);
    // Once the hold is over, Brain answering a pass ends the streak, and the next hold is the shortest.
    noteBrainAnswered(now);
    expect(brainHoldStreakCount()).toBe(0);
    noteBrainUnavailable(new Error(POOL_FULL), now);
    expect(brainHoldRemainingMs(now)).toBe(BRAIN_HOLD_MS);

    // A statement whose outcome is unknown still holds new claims (it is never retried: invariant 26).
    resetBrainHold();
    expect(noteBrainUnavailable(new Error('The database did not answer in time.'), t0)).toBe(true);
  });
  it('pauses a slot for the hold in force, staggered by slot, and only outside a hold for the idle or claimed cases', () => {
    // Outside a hold nothing changes: an empty pass sleeps the idle interval, a claimed one goes straight on.
    expect(slotPauseMs({ claimed: false, holdRemainingMs: 0, slot: 0 })).toBe(IDLE_SLEEP_MS);
    expect(slotPauseMs({ claimed: true, holdRemainingMs: 0, slot: 7 })).toBe(0);
    // Inside a hold every slot waits it out — a slot that just finished a job too — and they resume apart.
    const hold = 4 * BRAIN_HOLD_MS;
    for (const claimed of [false, true]) {
      expect(Array.from({ length: 4 }, (_, slot) => slotPauseMs({ claimed, holdRemainingMs: hold, slot })))
        .toEqual([0, 1, 2, 3].map((k) => hold + k * HOLD_RESUME_STAGGER_MS));
    }
    // The stagger never adds more than one idle interval, and a negative index is read as the first slot.
    expect(slotPauseMs({ claimed: false, holdRemainingMs: hold, slot: 10_000 })).toBe(hold + IDLE_SLEEP_MS);
    expect(slotPauseMs({ claimed: false, holdRemainingMs: hold, slot: -3 })).toBe(hold);
    // A hold longer than the old fixed sleep is waited out in full (the round-1 finding: it was not).
    expect(slotPauseMs({ claimed: false, holdRemainingMs: BRAIN_HOLD_MAX_MS, slot: 0 })).toBeGreaterThan(IDLE_SLEEP_MS);
  });

  it('keeps every running slot of the adaptive pool asleep until the hold ends, then resumes them staggered', async () => {
    await fragmentQueued(1);
    await fragmentQueued(2);
    await fragmentQueued(3);
    // Holds that already ended into a pool still full: the next one is the longest, well past the old fixed sleep.
    let past = Date.now() - 10 * BRAIN_HOLD_MAX_MS;
    for (let k = 0; k < 3; k += 1) {
      noteBrainUnavailable(new Error(POOL_FULL), past);
      past += brainHoldRemainingMs(past);
    }
    expect(brainHoldStreakCount()).toBe(3);
    expect(brainHoldRemainingMs()).toBe(0);

    let claimPasses = 0;
    const claim = vi.spyOn(queue, 'claimWork').mockImplementation(async () => {
      claimPasses += 1;
      throw new Error(POOL_FULL);
    });
    // A slot's sleep is the only long timer the lane sets; record it with when it was set instead of running it.
    const realSetTimeout = globalThis.setTimeout;
    const sleeps: Array<{ at: number; delay: number; wake: () => void }> = [];
    const recording = ((fn: () => void, delay?: number, ...rest: unknown[]) => {
      if ((delay ?? 0) > 10_000) {
        sleeps.push({ at: Date.now(), delay: delay!, wake: fn });
        return { unref() { return this; }, ref() { return this; }, hasRef: () => false, refresh() { return this; }, [Symbol.toPrimitive]: () => 0 };
      }
      return realSetTimeout(fn, delay, ...rest);
    }) as unknown as typeof setTimeout;
    globalThis.setTimeout = recording;
    try {
      startAdaptivePool({
        completer, fetchSource, search: async () => [], config: CONFIG,
        pressure: () => ({ db: false, lagMs: 0, cpu: 0 }), poolMax: null, grants: async () => [], stageReading: async () => null,
      }, 60_000);
      await vi.waitFor(async () => {
        expect((await controlStep())?.models.every((m) => m.running > 0 && m.busy === 0)).toBe(true);
        expect(sleeps.length).toBeGreaterThanOrEqual(2);
      }, { timeout: 10_000 });

      // The pool met the full database: the lane is held for the longest hold, not the old fixed sleep.
      const heldUntil = Date.now() + brainHoldRemainingMs();
      expect(brainHoldRemainingMs()).toBeGreaterThan(IDLE_SLEEP_MS);
      // No slot wakes before the hold ends, and the slots wake apart rather than together.
      for (const s of sleeps) expect(s.at + s.delay).toBeGreaterThanOrEqual(heldUntil - 5);
      const offsets = new Set(sleeps.map((s) => Math.round((s.at + s.delay - heldUntil) / HOLD_RESUME_STAGGER_MS)));
      expect(offsets.size).toBeGreaterThan(1);
      // While every slot sleeps the hold out, the saturated pool is asked for nothing more.
      const passesAtHold = claimPasses;
      expect(passesAtHold).toBeGreaterThan(0);
      await controlStep();
      expect(claimPasses).toBe(passesAtHold);

      // The hold ends with Brain answering: the slots wake and claim the waiting items again.
      claim.mockRestore();
      resetBrainHold();
      const before = sleeps.length;
      for (const s of sleeps.slice(0, before)) s.wake();
      await vi.waitFor(async () => {
        const leased = await getDb().all<{ n: number }>("SELECT COUNT(*) AS n FROM work_items WHERE lease_generation > 0", []);
        expect(Number(leased[0]!.n)).toBeGreaterThan(0);
      }, { timeout: 10_000 });
    } finally {
      stopAdaptivePool();
      globalThis.setTimeout = realSetTimeout;
    }
  });
});

/*
 * Review finding F2 (OPERATOR:RECURRING_OPERATIONAL_FAILURE:71893dd30167e7d2): the share cap's
 * slots per connection may rise above SLOTS_PER_DB_CONNECTION from measured load. The recorded
 * failure was the lane meeting a full pool of 8 at exactly 8 × 3 = 24 slots, so raising that
 * multiple is safe only while every guard that returns it to 3 holds. These pin each one.
 */
describe('the measured slots per connection, on the pool whose saturation is the recorded failure', () => {
  const calm: Pressure = { db: false, dbContended: false, lagMs: 5, cpu: 0.1 };
  const contended: Pressure = { ...calm, dbContended: true };
  const saturated: Pressure = { ...calm, db: true };
  // Twelve slots busy beside two connections in use, every sample of a full window: six per connection.
  const roomy: ConnectionLoad = { samples: CONNECTION_LOAD_MIN_SAMPLES, busySlots: 12 * CONNECTION_LOAD_MIN_SAMPLES, inUse: 2 * CONNECTION_LOAD_MIN_SAMPLES };

  it('reads nothing from a window too short, or one with no busy slot', () => {
    expect(slotsPerConnection({ ...roomy, samples: CONNECTION_LOAD_MIN_SAMPLES - 1 })).toBeNull();
    expect(slotsPerConnection({ samples: 0, busySlots: 0, inUse: 0 })).toBeNull();
    expect(slotsPerConnection({ ...roomy, busySlots: 0 })).toBeNull();
    expect(slotsPerConnection(roomy)).toBe(6);
  });

  it('rises above the old budget only while the database is neither contended nor saturated', () => {
    expect(laneSlotsPerConnection({ pressure: calm, load: roomy })).toBe(6);
    expect(laneSlotsPerConnection({ pressure: contended, load: roomy })).toBe(SLOTS_PER_DB_CONNECTION);
    expect(laneSlotsPerConnection({ pressure: saturated, load: roomy })).toBe(SLOTS_PER_DB_CONNECTION);
    expect(laneSlotsPerConnection({ pressure: { ...saturated, dbContended: true }, load: roomy })).toBe(SLOTS_PER_DB_CONNECTION);
    // Too few samples is one moment, not a window: the old budget.
    expect(laneSlotsPerConnection({ pressure: calm, load: { ...roomy, samples: CONNECTION_LOAD_MIN_SAMPLES - 1 } })).toBe(SLOTS_PER_DB_CONNECTION);
    expect(laneSlotsPerConnection({ pressure: calm, load: { samples: 0, busySlots: 0, inUse: 0 } })).toBe(SLOTS_PER_DB_CONNECTION);
  });

  it('never falls below the old budget, and never above what the lane itself kept busy', () => {
    // A pool carrying fewer slots per connection than the floor keeps the floor: a reading never lowers the budget.
    expect(laneSlotsPerConnection({ pressure: calm, load: { samples: 10, busySlots: 10, inUse: 80 } })).toBe(SLOTS_PER_DB_CONNECTION);
    for (const busy of [1, 4, 24, 96, 1000]) {
      for (const inUse of [0, 1, 8, 64]) {
        const load = { samples: 10, busySlots: busy * 10, inUse: inUse * 10 };
        const measured = slotsPerConnection(load)!;
        // Busy slots over connections in use, never more than the lane's own mean busy slots: slots
        // busy while no connection was in use read as one connection, the most cautious reading.
        expect(measured).toBeLessThanOrEqual(busy);
        const applied = laneSlotsPerConnection({ pressure: calm, load });
        expect(applied).toBeGreaterThanOrEqual(SLOTS_PER_DB_CONNECTION);
        expect(applied).toBeLessThanOrEqual(Math.max(SLOTS_PER_DB_CONNECTION, busy));
        expect(Number.isInteger(applied)).toBe(true);
      }
    }
  });

  it('at the old budget the cap is the recorded 24 slots on a pool of 8, and a measured multiple scales it', () => {
    expect(slotShare(1, 8)).toBe(8 * SLOTS_PER_DB_CONNECTION);
    expect(slotShare(2, 8)).toBe(12);
    expect(slotShare(2, 8, 6)).toBe(24);
    expect(poolShare({ gpu: false, models: 2, othersTarget: 12, poolMax: 8 })).toBe(12);
    expect(poolShare({ gpu: false, models: 2, othersTarget: 24, poolMax: 8, perConnection: 6 })).toBe(24);
    // The GPU takes only what the others leave of the same budget, at whichever multiple applies.
    expect(poolShare({ gpu: true, models: 2, othersTarget: 12, poolMax: 8 })).toBe(12);
    expect(poolShare({ gpu: true, models: 2, othersTarget: 12, poolMax: 8, perConnection: 6 })).toBe(36);
    // An unmeasured pool caps nothing, at either multiple.
    expect(poolShare({ gpu: false, models: 2, othersTarget: 0, poolMax: null, perConnection: 6 })).toBeNull();
  });

  it('a real control step returns the lane to the old budget on its first contended, saturated or unmeasured step', async () => {
    stopAdaptivePool();
    await fragmentQueued(1);
    await fragmentQueued(2);
    await getDb().run('DELETE FROM free_lane_capacity', []);
    // Learned 48 each before a restart: the lane resumes at 24 per model, above the old 12-per-model share.
    await getDb().run(
      "INSERT INTO free_lane_capacity (model, target, stable_high, updated_at, reason) VALUES ('brain-a', 48, 48, '2026-12-01T00:00:00Z', 't'), ('brain-b', 48, 48, '2026-12-01T00:00:00Z', 't')",
      [],
    );
    let pressure: Pressure = calm;
    let load: ConnectionLoad = { samples: CONNECTION_LOAD_MIN_SAMPLES, busySlots: 24 * CONNECTION_LOAD_MIN_SAMPLES, inUse: 4 * CONNECTION_LOAD_MIN_SAMPLES };
    const before = lastControlReading();
    startAdaptivePool({
      config: CONFIG, completer, fetchSource, search: async () => [],
      pressure: () => pressure, connectionLoad: () => load, grants: async () => [], startedAt: 0, poolMax: 8,
    }, 60_000);
    for (let i = 0; i < 200 && lastControlReading() === before; i += 1) await new Promise((r) => setTimeout(r, 25));
    const uncontended = lastControlReading()!;
    expect(uncontended).not.toBe(before);
    // Six per connection measured, uncontended: the budget is 8 × 6 = 48, and the resumed 24 per model fits it.
    expect(uncontended.perConnection).toBe(6);
    const total = (r: typeof uncontended) => r.models.reduce((sum, m) => sum + m.target, 0);
    expect(total(uncontended)).toBeLessThanOrEqual(8 * 6);
    expect(Math.max(...uncontended.models.map((m) => m.target))).toBeGreaterThan(12);

    for (const step of [
      { pressure: contended, load },
      { pressure: saturated, load },
      { pressure: calm, load: { ...load, samples: CONNECTION_LOAD_MIN_SAMPLES - 1 } },
    ]) {
      pressure = step.pressure;
      load = step.load;
      const reading = (await controlStep())!;
      expect(reading.perConnection).toBe(SLOTS_PER_DB_CONNECTION);
      // Back inside the budget the recorded failure was measured at: 8 connections × 3 = 24 slots.
      expect(total(reading)).toBeLessThanOrEqual(8 * SLOTS_PER_DB_CONNECTION);
      for (const model of reading.models) expect(model.target).toBeLessThanOrEqual(12);
      // Restore the higher reading for the next guard, so each one is shown pulling it back on its own.
      pressure = calm;
      load = { samples: CONNECTION_LOAD_MIN_SAMPLES, busySlots: 24 * CONNECTION_LOAD_MIN_SAMPLES, inUse: 4 * CONNECTION_LOAD_MIN_SAMPLES };
      await getDb().run("UPDATE free_lane_capacity SET target = 48, stable_high = 48", []);
      stopAdaptivePool();
      const again = lastControlReading();
      startAdaptivePool({
        config: CONFIG, completer, fetchSource, search: async () => [],
        pressure: () => pressure, connectionLoad: () => load, grants: async () => [], startedAt: 0, poolMax: 8,
      }, 60_000);
      for (let i = 0; i < 200 && lastControlReading() === again; i += 1) await new Promise((r) => setTimeout(r, 25));
      expect(lastControlReading()!.perConnection).toBe(6);
    }
  }, 30_000);
});
