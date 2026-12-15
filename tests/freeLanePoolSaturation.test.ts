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
import { setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import {
  BRAIN_HOLD_MAX_MS,
  BRAIN_HOLD_MS,
  brainHoldRemainingMs,
  brainHoldSkipCount,
  brainHoldStreakCount,
  ensureFreeWorkers,
  freeLaneSkips,
  noteBrainAnswered,
  noteBrainUnavailable,
  resetBrainHold,
  resetFreeLaneFitness,
  takeOne,
} from '../server/services/freeLane/worker.ts';
import { resetSearchState } from '../server/services/sources/discover.ts';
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
});
