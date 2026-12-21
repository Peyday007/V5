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
import { createBin } from '../server/repos/bins.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import {
  CLAIM_WINDOW, claimScanReadings, ensureFreeWorkers, EXHAUSTED_ASK_MS, resetFreeLaneMemberships, resetRouteHealth,
  resetSharedQueueReads, takeOne, waitingPackets, waitingTypes,
} from '../server/services/freeLane/worker.ts';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';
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

/*
 * Review F2: coalescing the aggregates did not touch the claim scans. Every
 * slot of a model asks the same asks for the same worker, and the head of the
 * queue is mostly work that worker declines — here the other worker's audits,
 * which a slot asks for by type and refuses by role — so each slot read the
 * whole window (`CLAIM_WINDOW`, three pages) and got the same nothing. These
 * tests count the claim scans the lane issues (`claimScanReadings`).
 */
describe('the free lane\'s claim scans over a window its worker declines end to end', () => {
  const CONFIG: LaneConfig = { url: 'http://lane.test/v1', key: null, models: ['brain-a', 'brain-b'], dailyBudget: 100, timeoutMs: 1000 };
  const never: Completer = async () => { throw new Error('no model call is expected: nothing is admitted'); };

  /** Audits whose role belongs to the other worker (`workerFor`): offered to worker 0 by type, declined by role. */
  async function othersAudits(n: number, priority = 5): Promise<void> {
    for (let i = 0; i < n; i += 1) {
      await enqueueWork({ projectId: play.project.id, workType: 'RESEARCH_AUDIT', priority, payload: { role: 'PRIMARY' }, createdByType: 'SYSTEM' });
    }
  }

  async function lane() {
    // The lane serves a project through an open research bin in it (`ensureMemberships`).
    const title = 'Claim-scan fixture';
    await createBin({
      projectId: play.project.id, kind: 'RESEARCH_PACKET', title, objective: title,
      manifest: {
        objective: title, why: 'test', lineage: { projectId: play.project.id, layerId: null, goal: title, orchestrationId: null },
        units: [], acceptableSources: [], excludedSources: [], evidence: [], outputs: [], authorizedActions: [],
        prohibitedActions: [], budgetUnits: 1, retry: { maxAttempts: 3, backoffSeconds: 60 }, stoppingConditions: [],
      },
      completionContract: 'RESEARCH_PACKET_V1', createdByType: 'SYSTEM', createdById: 'test', ready: true,
    });
    resetFreeLaneMemberships();
    const workers = await ensureFreeWorkers(CONFIG);
    const turn = (slot: string | undefined = 'slot#0') => takeOne({
      workers, worker: workers[0]!, index: 0, completer: never, slot,
      fetchSource: async () => { throw new Error('no fetch expected'); }, search: async () => [], config: CONFIG,
    });
    return { turn };
  }

  it('scans an exhausted window once for K concurrent slots of one worker, not K times, and none of them claims', async () => {
    await othersAudits(CLAIM_WINDOW + 4);
    const { turn } = await lane();
    const K = 6;
    const results = await Promise.all(Array.from({ length: K }, (_, k) => turn(`slot#${k}`)));
    for (const result of results) expect(result.claimed).toBeNull();
    // Before the change every slot read the same declined window: scans === K.
    expect(claimScanReadings().scans).toBe(1);
    expect(claimScanReadings().skippedExhausted).toBe(K - 1);
    // Sibling slots that come after it, inside the window, do not read it again either…
    await turn('slot#7');
    await turn('slot#8');
    expect(claimScanReadings().scans).toBe(1);
  });

  it('always lets the slot that found the window exhausted read it again, and never skips a caller with no slot', async () => {
    await othersAudits(CLAIM_WINDOW + 4);
    const { turn } = await lane();
    await turn('slot#0');
    await turn('slot#0');
    expect(claimScanReadings()).toMatchObject({ scans: 2, skippedExhausted: 0 });
    await turn(undefined);
    expect(claimScanReadings()).toMatchObject({ scans: 3, skippedExhausted: 0 });
  });

  it('scans again as soon as more important work of the asked type is waiting', async () => {
    await othersAudits(CLAIM_WINDOW + 4);
    const { turn } = await lane();
    await turn('slot#0');
    expect(claimScanReadings().scans).toBe(1);
    await turn('slot#1');
    expect(claimScanReadings()).toMatchObject({ scans: 1, skippedExhausted: 1 });
    // A more important row of the asked type: the fingerprint (top priority) moved.
    await othersAudits(1, 9);
    await turn('slot#1');
    expect(claimScanReadings().scans).toBe(2);
    // A row of the same priority queued, or one cancelled: the claimable count moved.
    await othersAudits(1);
    await turn('slot#2');
    expect(claimScanReadings().scans).toBe(3);
    await getDb().run(
      "UPDATE work_items SET state = 'CANCELLED' WHERE id = (SELECT id FROM work_items WHERE project_id = ? AND work_type = 'RESEARCH_AUDIT' AND priority = 5 LIMIT 1)",
      [play.project.id],
    );
    await turn('slot#3');
    expect(claimScanReadings().scans).toBe(4);
  });

  it('lets a sibling scan again once the remembered window is older than EXHAUSTED_ASK_MS', async () => {
    await othersAudits(CLAIM_WINDOW + 4);
    const { turn } = await lane();
    await turn('slot#0');
    const actual = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(actual + EXHAUSTED_ASK_MS);
    await turn('slot#1');
    expect(claimScanReadings().scans).toBe(2);
  });

  it('scans again when admission state the lane holds in memory changes (route health)', async () => {
    await othersAudits(CLAIM_WINDOW + 4);
    const { turn } = await lane();
    await turn('slot#0');
    resetRouteHealth();
    await turn('slot#1');
    expect(claimScanReadings().scans).toBe(2);
  });

  it('does not let an own-roles window stand for a spillover take, which admits the other role', async () => {
    await othersAudits(CLAIM_WINDOW + 4);
    resetFreeLaneMemberships();
    const { turn } = await lane();
    await turn('slot#0');
    expect(claimScanReadings().scans).toBe(1);
    const workers = await ensureFreeWorkers(CONFIG);
    // Spillover may take the other role's audit, so it must read the window itself (and here it claims).
    const spill = await takeOne({
      workers, worker: workers[0]!, index: 0, spillover: true, slot: 'slot#1', completer: never,
      fetchSource: async () => { throw new Error('no fetch expected'); }, search: async () => [], config: CONFIG,
    }).catch(() => null);
    expect(claimScanReadings().skippedExhausted).toBe(0);
    expect(claimScanReadings().scans).toBeGreaterThanOrEqual(2);
    void spill;
  });

  it('never remembers a window that was not full: a short queue is rescanned every turn', async () => {
    await othersAudits(5);
    const { turn } = await lane();
    await turn('slot#0');
    await turn('slot#1');
    expect(claimScanReadings()).toMatchObject({ scans: 2, skippedExhausted: 0 });
  });
});
