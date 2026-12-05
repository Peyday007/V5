/**
 * OPERATOR:RECURRING_OPERATIONAL_FAILURE:09c81ed684bccc93 — production 2026-12-05 08:47Z: the free lane shrank on
 * "Brain database saturated" with 6,275 items waiting.
 *
 * A claim window the lane declines end to end is asked again once per waiting packet, and each re-ask used to judge
 * the same declined rows again: every judgment of Brain-owned research reads the owning bin's routing and the
 * improvement gate from the database. One idle slot's pass cost up to eleven windows of reads. A take now remembers the
 * declines it already judged (never an admission) and stops re-asking packets once it has judged `ADMISSION_BUDGET`
 * rows, counted as a skip. The test reproduces the recorded class — a backlog of declined rows spread over many
 * packets — through the worker's real admission path and counts the database reads it issues.
 *
 * Review F1: a budget cut stopped every pass at the same prefix of the packets' fixed order, so an admissible packet
 * behind large declined ones was never asked, tick after tick. A pass now asks the packets its round has not yet asked
 * first; the last test reproduces the reviewer's backlog (three Brain-owned packets of 60 rows, one commercial row at
 * lower priority), which at 88250ad claimed nothing on any pass.
 *
 * Review finding F3: the reproduction uses only exports the pre-change worker already had (`takeOne`,
 * `ensureFreeWorkers`, `freeLaneSkips`), so it runs against 7f6243b and fails there, and its ceilings are concrete:
 * the per-row routing judgment (`claudeCannotRoute`, the statement naming DISPATCH_UNROUTED) is read at most once per
 * declined row — 64 here, where the pre-change worker read it 120 times — and the whole pass reads fewer than two
 * statements per declined row (128), where the pre-change worker read 166. The new seams (`lastTakeAdmissions`,
 * `ADMISSION_BUDGET`) are read through the module namespace in the cases that test the new budget, so their absence
 * at base fails those cases and never stops the reproduction from loading.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createBin } from '../server/repos/bins.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration } from '../server/repos/research.ts';
import { enqueueWork, getWorkItem } from '../server/repos/workQueue.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import {
  ensureFreeWorkers,
  freeLaneSkips,
  resetFreeLaneFitness,
  resetPurposeCache,
  takeOne,
} from '../server/services/freeLane/worker.ts';
import * as freeLane from '../server/services/freeLane/worker.ts';
import { resetSearchState } from '../server/services/sources/discover.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';
import type { SourceFetch } from '../server/services/sources/fetchForWorker.ts';

const CONFIG: LaneConfig = { url: 'http://lane.test/v1', key: null, models: ['brain-a', 'brain-b'], dailyBudget: 100, timeoutMs: 1000 };
const fetchSource = async (url: string): Promise<SourceFetch> => ({
  readable: false,
  requestedUrl: url,
  finalUrl: null,
  status: 404,
  retrievedAt: new Date().toISOString(),
  reason: 'HTTP_ERROR' as never,
  detail: '404',
});
const completer: Completer = async () => '{}';

let play: TestProject;

/** One research packet with `count` queued fragments; `brainOwned` makes its bin Brain's own improvement work. */
async function packet(title: string, count: number, priority: number, brainOwned: boolean): Promise<string[]> {
  const projectId = play.project.id;
  const layerId = (await play.layerByName('Monetization Logic')).id;
  const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: title });
  const orchestration = await createOrchestration({ projectId, layerId, runId: run.id, title, assignment: title, provider: 'WORKER', autoApprove: false });
  const fragments = await createFragments(
    Array.from({ length: count }, (_, i) => ({
      orchestrationId: orchestration.id,
      projectId,
      layerId,
      fragmentIndex: i,
      fragmentKey: `f${i}`,
      question: `${title}: question ${i}?`,
      geography: 'US',
      timeframe: '2026',
      population: 'buyers',
      definitions: 'none',
      requiredEvidence: [{ id: 'price', description: 'a published price', necessity: 'REQUIRED' as const }],
      acceptableSourceTypes: ['official records'],
      excludedSourceTypes: [],
      completionCriteria: ['One price'],
      dependsOn: [],
      minIndependentSources: 1,
      status: 'QUEUED' as const,
    })),
  );
  const bin = await createBin({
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
  // Brain's own improvement research that no gate opened to the lane: declined as "not free-lane work" after reads.
  if (brainOwned) await getDb().run("UPDATE bins SET purpose = 'BRAIN_IMPROVEMENT' WHERE id = ?", [bin.id]);
  const definition = workType('RESEARCH_FRAGMENT');
  const ids: string[] = [];
  for (const fragment of fragments) {
    const item = await enqueueWork({
      projectId,
      workType: 'RESEARCH_FRAGMENT',
      payload: definition.validate({}),
      requiredScopes: definition.requiredScopes,
      orchestrationId: orchestration.id,
      fragmentId: fragment.id,
      createdByType: 'SYSTEM',
      priority,
    });
    ids.push(item.id);
  }
  return ids;
}

/**
 * The lane's workers join the projects that hold commercial research bins; a project of Brain-owned packets alone is
 * never asked. One commercial packet whose only row is not yet available keeps the project a member without offering it.
 */
async function membershipAnchor(): Promise<void> {
  const [id] = await packet('Commercial anchor', 1, 1, false);
  await getDb().run("UPDATE work_items SET available_at = '2999-01-01T00:00:00.000Z' WHERE id = ?", [id]);
}

/**
 * Count every statement the database adapter is asked while `fn` runs, and separately the per-row routing judgment
 * (`claudeCannotRoute`): the one read every judgment of a declined Brain-owned row issues, identified by the event it
 * reads (the bin-keyed statement naming DISPATCH_UNROUTED).
 */
async function countingReads<T>(fn: () => Promise<T>): Promise<{ result: T; reads: number; judgments: number }> {
  const db = getDb() as unknown as Record<string, (...args: unknown[]) => unknown>;
  const spies = (['get', 'all'] as const).map((method) => vi.spyOn(db, method));
  try {
    const result = await fn();
    const calls = spies.flatMap((spy) => spy.mock.calls);
    // Per row: the bin-keyed statement, not the once-per-pass membership scan that names the same event.
    const judgments = calls.filter((call) => {
      const sql = String(call[0]);
      return sql.includes("'DISPATCH_UNROUTED'") && /WHERE\s+b\.id\s*=\s*\?/.test(sql);
    }).length;
    return { result, reads: calls.length, judgments };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

beforeEach(async () => {
  play = await freshProject();
  resetFreeLaneFitness();
  resetPurposeCache();
  resetSearchState();
  await setBrainOnlyMode(true, 'test', 'free lane admission checkouts suite');
});

afterEach(() => resetSearchState());

describe('a claim pass over a backlog of declined rows (database saturation, 09c81ed684bccc93)', () => {
  it('judges each declined row once per pass, and the rows stay queued exactly as before', async () => {
    // Eight Brain-owned packets of eight rows: more than one claim window (56), so the window is re-asked per packet.
    await membershipAnchor();
    const declinedIds: string[] = [];
    for (let p = 0; p < 8; p += 1) declinedIds.push(...(await packet(`Brain packet ${p}`, 8, 7, true)));
    const workers = await ensureFreeWorkers(CONFIG);
    const base = { workers, completer, fetchSource, search: async () => [], config: CONFIG };
    const { result, reads, judgments } = await countingReads(() =>
      takeOne({ ...base, worker: workers[0]!, index: 0, spillover: true }),
    );
    expect(result.claimed).toBeNull();
    // Every declined row was judged, and none twice: the per-packet re-asks were answered from the pass's own
    // declines. The pre-change worker issued this read 120 times for these 64 rows.
    expect(judgments).toBeGreaterThan(0);
    expect(judgments).toBeLessThanOrEqual(declinedIds.length);
    // The whole pass reads fewer than two statements per declined row (128); the pre-change worker read 166.
    expect(reads).toBeLessThan(declinedIds.length * 2);
    // The decision is unchanged: every row declined, none leased, no attempt spent.
    for (const id of declinedIds) {
      const item = await getWorkItem(id);
      expect(item?.state).toBe('QUEUED');
      expect(item?.attemptCount).toBe(0);
    }
    expect(Object.keys(freeLaneSkips()).some((key) => key.startsWith('brain-a: not free-lane work'))).toBe(true);
  });

  it('says how many of its judgments were answered from its own declines', async () => {
    await membershipAnchor();
    const declinedIds: string[] = [];
    for (let p = 0; p < 8; p += 1) declinedIds.push(...(await packet(`Brain packet ${p}`, 8, 7, true)));
    const workers = await ensureFreeWorkers(CONFIG);
    const base = { workers, completer, fetchSource, search: async () => [], config: CONFIG };
    await takeOne({ ...base, worker: workers[0]!, index: 0, spillover: true });
    const { evaluated, remembered } = freeLane.lastTakeAdmissions();
    expect(evaluated).toBeLessThanOrEqual(declinedIds.length);
    expect(remembered).toBeGreaterThan(0);
  });

  it('stops re-asking packets once the pass has judged its budget, and says so', async () => {
    await membershipAnchor();
    for (let p = 0; p < 10; p += 1) await packet(`Brain packet ${p}`, 12, 7, true);
    const workers = await ensureFreeWorkers(CONFIG);
    const base = { workers, completer, fetchSource, search: async () => [], config: CONFIG };
    await takeOne({ ...base, worker: workers[0]!, index: 0, spillover: true, admissionBudget: 60 });
    const { evaluated } = freeLane.lastTakeAdmissions();
    // One window (56) is always judged; past the budget no further packet is asked, so at most one more window.
    expect(evaluated).toBeGreaterThanOrEqual(56);
    expect(evaluated).toBeLessThanOrEqual(60 + 56);
    expect(Object.keys(freeLaneSkips()).some((key) => key.includes(freeLane.ADMISSION_BUDGET_SPENT.slice(0, 40)))).toBe(true);
    expect(freeLane.ADMISSION_BUDGET).toBe(112);
  });

  it('still claims an admissible row behind the declined window: a decline is remembered, an admission never is', async () => {
    for (let p = 0; p < 8; p += 1) await packet(`Brain packet ${p}`, 8, 7, true);
    const [play1] = await packet('Commercial packet', 1, 3, false);
    const workers = await ensureFreeWorkers(CONFIG);
    const base = { workers, completer, fetchSource, search: async () => [], config: CONFIG };
    const taken = await takeOne({ ...base, worker: workers[0]!, index: 0, spillover: true });
    expect(taken.claimed?.workItemId).toBe(play1);
  });

  it('a budget cut resumes where the last pass stopped: an admissible packet behind large declined ones is reached', async () => {
    // The reviewer's backlog: the global window plus one packet's window spend the whole budget on declined rows.
    const declinedIds: string[] = [];
    for (let p = 0; p < 3; p += 1) declinedIds.push(...(await packet(`Brain packet ${p}`, 60, 7, true)));
    const [commercial] = await packet('Commercial packet', 1, 3, false);
    const workers = await ensureFreeWorkers(CONFIG);
    const base = { workers, completer, fetchSource, search: async () => [], config: CONFIG };
    let claimed: string | null = null;
    let passes = 0;
    let budgetCuts = 0;
    // Three declined packets ahead of it: each pass asks at least one packet its round has not asked, so it is reached
    // within one pass per packet ahead of it (plus the pass that asks it), never "next tick" for ever.
    while (claimed === null && passes < 4) {
      passes += 1;
      const before = Object.entries(freeLaneSkips()).filter(([key]) => key.includes(freeLane.ADMISSION_BUDGET_SPENT.slice(0, 40))).reduce((n, [, v]) => n + Number(v), 0);
      const taken = await takeOne({ ...base, worker: workers[0]!, index: 0, spillover: true });
      const after = Object.entries(freeLaneSkips()).filter(([key]) => key.includes(freeLane.ADMISSION_BUDGET_SPENT.slice(0, 40))).reduce((n, [, v]) => n + Number(v), 0);
      if (after > before) budgetCuts += 1;
      // The budget still binds every pass: no pass judges more than it did before (one window past the budget at most).
      expect(freeLane.lastTakeAdmissions().evaluated).toBeLessThanOrEqual(freeLane.ADMISSION_BUDGET);
      claimed = taken.claimed?.workItemId ?? null;
    }
    // The class reproduced: at least one pass was cut by the budget before the commercial row was asked.
    expect(budgetCuts).toBeGreaterThan(0);
    expect(claimed).toBe(commercial);
    expect(passes).toBeLessThanOrEqual(4);
    // The decision for Brain's rows is unchanged: declined, still queued, no attempt spent.
    for (const id of declinedIds) {
      const item = await getWorkItem(id);
      expect(item?.state).toBe('QUEUED');
      expect(item?.attemptCount).toBe(0);
    }
  });
});

/**
 * Review F2 of 09c81ed684bccc93: the round marked a packet as asked before asking it, whether or not it yielded a claim,
 * and kept the round on every pass. A claimable top-allocated packet G was sent behind X, Y and Z on the next pass, so
 * the research allocation's order (§78/§83) became a rotation, and each declined window ahead of G spent admissions.
 * `askPacketsInRound` is the loop both packet paths of a take run; these cases drive it across passes.
 */
describe('packet order across passes: a round only resumes a budget cut (review F2, 09c81ed684bccc93)', () => {
  /** One pass: ask `order` through the real loop, recording which packets were asked; `claimable` yield a claim. */
  async function pass(key: string, order: string[], claimable: Set<string>, budget = Infinity) {
    const asked: string[] = [];
    const got = await freeLane.askPacketsInRound(
      key,
      order,
      () => asked.length >= budget,
      async (id) => {
        asked.push(id);
        return claimable.has(id) ? `claim:${id}` : undefined;
      },
    );
    return { asked, got };
  }

  it('asks a claimable top-allocated packet first on both passes', async () => {
    const order = ['G', 'X', 'Y', 'Z'];
    const claimable = new Set(['G']);
    const first = await pass('w|allocated|RESEARCH_FRAGMENT', order, claimable);
    const second = await pass('w|allocated|RESEARCH_FRAGMENT', order, claimable);
    expect(first).toEqual({ asked: ['G'], got: 'claim:G' });
    // At 380190e the second pass asked X, Y and Z before G.
    expect(second).toEqual({ asked: ['G'], got: 'claim:G' });
  });

  it('keeps the caller order on every pass that is not cut, even when declined packets precede the claim', async () => {
    const order = ['X', 'G', 'Y', 'Z'];
    const claimable = new Set(['G']);
    for (let i = 0; i < 3; i += 1) {
      expect(await pass('w|allocated|RESEARCH_FRAGMENT', order, claimable)).toEqual({ asked: ['X', 'G'], got: 'claim:G' });
    }
    // A pass that asks the whole list and claims nothing also leaves the next pass in the caller order.
    expect((await pass('w|waiting|AUDIT', order, new Set())).asked).toEqual(order);
    expect((await pass('w|waiting|AUDIT', order, new Set())).asked).toEqual(order);
  });

  it('resumes after a budget cut, and returns to the caller order once the resumed pass claims', async () => {
    const order = ['A', 'B', 'C', 'D'];
    const claimable = new Set(['D']);
    const key = 'w|allocated|RESEARCH_FRAGMENT';
    // Each pass can afford two asks: the first is cut after A and B.
    expect(await pass(key, order, claimable, 2)).toEqual({ asked: ['A', 'B'], got: undefined });
    // The next pass resumes at the packets the round has not asked, and D is reached.
    expect(await pass(key, order, claimable, 2)).toEqual({ asked: ['C', 'D'], got: 'claim:D' });
    // The claim ended the round: the following pass starts at the caller's first packet again.
    expect((await pass(key, order, claimable, 2)).asked).toEqual(['A', 'B']);
  });
});
