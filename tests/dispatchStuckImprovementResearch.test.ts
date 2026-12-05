/**
 * Improvement research the free lane left unclaimed is offered to the Claude send pass.
 *
 * ORIGINATED:IDLE_CAPACITY:improvement-activation — `improvement:activation`
 * recorded "<n> improvement research item(s) claimable for 60 min with no
 * free-lane claim" seven times in 24 hours. Its only remedy re-read the free
 * lane's memberships and restarted its pool; when the free lane still did not
 * take the work, nothing else was asked, although the bins holding it are
 * BRAIN_IMPROVEMENT and the Claude routines are admitted to them — and the
 * dispatch page (`listDispatchableBinHeads`, by priority) never reached a
 * lower-priority research packet behind a full page of other bins.
 *
 * These tests reproduce that state — a BRAIN_IMPROVEMENT research packet of an
 * improvement candidate's research goal, its fragment claimable for more than
 * the stuck window, no free-lane claim, and the bin outside the dispatch page —
 * and hold the fix: the dispatch pass gives that bin its intent and records the
 * hand-off, while a bin the free lane is working, a bin that is not
 * BRAIN_IMPROVEMENT, and work still inside the free lane's window are left alone.
 *
 * repair-F4: the hand-off first waited the same 60 minutes the activation waits
 * before recording IDLE_WITH_EXECUTABLE_WORK, and the tick ran the activation
 * fallback first, so every stuck episode was recorded as idle before the
 * hand-off could act. The last block holds that the hand-off acts strictly
 * inside the defect window, and is asked before the fallback in the tick.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { IMPROVEMENT_HANDOFF_PRIORITY } from '../server/services/dispatch/loop.ts';
import { assignNextBin } from '../server/repos/bins.ts';
import { createWorker, setWorkerRouting } from '../server/repos/identity.ts';
import { classesForFamilies } from '../server/services/bins/routing.ts';
import { getWorkItem } from '../server/repos/workQueue.ts';
import { setProjectRepository } from '../server/repos/factory.ts';
import { evaluateActivation, resetActivationCache } from '../server/services/improvement/activation.ts';
import { nextItemInBin } from '../server/services/bins/service.ts';
import type { Principal } from '../server/domain/types.ts';
import type { AssignedBin, BinProof } from '../server/repos/bins.ts';
import {
  createBin,
  getBin,
  listBinEvents,
  listDispatchableBinHeads,
  listDispatchesForBin,
  markDispatchSent,
  recordBinEvent,
} from '../server/repos/bins.ts';
import { createProject } from '../server/repos/projects.ts';
import { createRun } from '../server/repos/runs.ts';
import { createFragments, createOrchestration } from '../server/repos/research.ts';
import { enqueueWork } from '../server/repos/workQueue.ts';
import { workType } from '../server/services/queue/workTypes.ts';
import { setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import { createLayer } from '../server/repos/layers.ts';
import { createUser } from '../server/repos/identity.ts';
import { createResearchGoal } from '../server/repos/russellAuthority.ts';
import { IMPROVEMENT_RESEARCH_STUCK_MINUTES } from '../server/domain/improvement.ts';
import { readFileSync } from 'node:fs';
import { IMPROVEMENT_HANDOFF_MINUTES, handOffStuckImprovementResearch } from '../server/services/dispatch/loop.ts';

let play: TestProject;
let seq = 0;

interface Packet {
  binId: string;
  orchestrationId: string;
  itemId: string;
}

/** A research packet with one queued fragment item, its bin READY. */
async function packet(projectId: string, layerId: string, title: string, priority = 5): Promise<Packet> {
  const run = await createRun({ projectId, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: title });
  const orchestration = await createOrchestration({
    projectId,
    layerId,
    runId: run.id,
    title,
    assignment: 'How should Brain judge a source?',
    provider: 'WORKER',
    autoApprove: false,
  });
  const [fragment] = await createFragments([
    {
      orchestrationId: orchestration.id,
      projectId,
      layerId,
      fragmentIndex: 0,
      fragmentKey: `method-${(seq += 1)}`,
      question: 'What makes a source primary?',
      geography: 'Global',
      timeframe: '2026',
      population: 'Research sources',
      definitions: 'Primary source',
      requiredEvidence: [{ id: 'def', description: 'a published definition', necessity: 'REQUIRED' }],
      acceptableSourceTypes: ['documentation'],
      excludedSourceTypes: [],
      completionCriteria: ['One definition'],
      dependsOn: [],
      minIndependentSources: 1,
      status: 'QUEUED',
    },
  ]);
  const bin = await createBin({
    projectId,
    kind: 'RESEARCH_PACKET',
    title,
    objective: title,
    orchestrationId: orchestration.id,
    priority,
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
    binId: bin.id,
    createdByType: 'SYSTEM',
  });
  return { binId: bin.id, orchestrationId: orchestration.id, itemId: item.id };
}

/** Make the packet the improvement loop's own research: its goal is an open candidate's research goal. */
async function ownedByImprovement(projectId: string, p: Packet): Promise<void> {
  const owner = await createUser({
    email: `imp-${(seq += 1)}@example.com`,
    displayName: 'Owner',
    password: 'correct horse battery staple 1',
    isBrainAdmin: true,
  });
  const goal = await createResearchGoal({
    projectId,
    ownerUserId: owner.id,
    createdByUserId: owner.id,
    name: `Improve ${seq}`,
    maxPackets: 1,
    maxFragments: 4,
    deadline: new Date(Date.now() + 86_400_000).toISOString(),
  });
  await getDb().run('UPDATE research_orchestrations SET goal_id = ? WHERE id = ?', [goal.id, p.orchestrationId]);
  const at = new Date().toISOString();
  await getDb().run(
    `INSERT INTO improvement_candidates (id, weakness_key, kind, title, problem, metric_key, owner_component, scope, severity, research_goal_id, created_at, updated_at)
     VALUES (?, ?, 'FREE_LANE_FAILURE', 't', 'p', 'FREE_LANE_FRAGMENT_PASS_RATE', 'server/services/freeLane/worker.ts', 'GENERAL', 'HIGH', ?, ?, ?)`,
    [`imp_${seq}`, `FREE_LANE:K${seq}`, goal.id, at, at],
  );
}

/** Claimable for longer than the activation's stuck window. */
async function stuck(p: Packet, minutes = IMPROVEMENT_RESEARCH_STUCK_MINUTES + 30): Promise<void> {
  const since = new Date(Date.now() - minutes * 60_000).toISOString();
  await getDb().run('UPDATE work_items SET available_at = ?, created_at = ? WHERE id = ?', [since, since, p.itemId]);
}

/** The free lane is configured, has slots, has had an answer accepted, and research results reach Factory: the activation is ACTIVE. */
async function laneActive(): Promise<void> {
  process.env['BRAIN_CHEAP_LLM_URL'] = 'http://lane.test/v1';
  process.env['BRAIN_CHEAP_LLM_MODELS'] = 'brain-a,brain-b';
  resetActivationCache();
  const brain = (await getDb().get<{ id: string }>("SELECT id FROM projects WHERE slug = 'brain-architecture'"))!;
  await setProjectRepository({ projectId: brain.id, grantId: 'brain', repositoryId: 'peyday007/v5', scopeKind: 'WHOLE_REPOSITORY', pathScope: [], reason: 'test', setBy: 'test' });
  const at = new Date().toISOString();
  await getDb().run(
    `INSERT INTO free_lane_capacity (model, target, stable_high, updated_at, reason) VALUES ('brain-a', 4, 4, ?, 'test')
     ON CONFLICT (model) DO NOTHING`,
    [at],
  );
  // An accepted answer on other work: the lane is operating, just not on this research.
  await recordBinEvent({ eventType: 'FREE_LANE_ITEM', workloadClass: 'RESEARCH_FRAGMENT', outcome: 'SUBMITTED', reason: 'model brain-a', evidenceClass: 'MEASURED' });
}

/** Rule 9's record from the activation, which is what production counted seven times. */
async function idleRecords(): Promise<number> {
  const row = await getDb().get<{ n: number | string }>(
    "SELECT COUNT(*) AS n FROM engineering_interventions WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK' AND actor_id = 'improvement:activation'",
  );
  return Number(row?.n ?? 0);
}

/** A Claude routine as production registers one: it serves research and general work. */
const ROUTINE_FAMILIES = ['RESEARCH', 'GENERAL'] as const;
async function routine() {
  const worker = await createWorker({ name: `routine-${(seq += 1)}`, createdByType: 'SYSTEM', createdById: 'test' });
  await setWorkerRouting({ workerId: worker.id, families: [...ROUTINE_FAMILIES], repositories: [], capabilities: [], reason: 'test', setBy: 'test' });
  return worker;
}

function principalFor(workerId: string, projectId: string): Principal {
  return {
    type: 'WORKER',
    id: workerId,
    handle: `worker-${workerId}`,
    displayName: 'Routine',
    isBrainAdmin: false,
    mustChangePassword: false,
    credentialId: `cred-${workerId}`,
    authMethod: 'WORKER_BEARER',
    memberships: [{ projectId, role: null, scopes: [...workType('RESEARCH_FRAGMENT').requiredScopes, 'queue:read', 'queue:claim', 'queue:heartbeat', 'queue:complete'], active: true }] as Principal['memberships'],
    requestId: 'test-request',
  };
}

function proofFrom(assigned: AssignedBin, workerId: string): BinProof {
  return { binId: assigned.bin.id, leaseId: assigned.leaseId, leaseGeneration: assigned.leaseGeneration, workerId };
}

async function handoffs(binId: string) {
  return (await listBinEvents(binId)).filter((e) => e.eventType === 'DISPATCH_IMPROVEMENT_HANDOFF');
}

afterEach(() => {
  delete process.env['BRAIN_CHEAP_LLM_URL'];
  delete process.env['BRAIN_CHEAP_LLM_MODELS'];
});

describe('improvement research the free lane left unclaimed', () => {
  let brainId = '';
  let brainLayer = '';

  beforeEach(async () => {
    play = await freshProject();
    await setBrainOnlyMode(true, 'test', 'improvement hand-off suite');
    const brain =
      (await getDb().get<{ id: string }>("SELECT id FROM projects WHERE slug = 'brain-architecture'")) ??
      (await createProject({ name: 'Brain Architecture', slug: 'brain-architecture' }));
    brainId = brain.id;
    brainLayer = (await createLayer({ projectId: brainId, name: `Methods ${(seq += 1)}`, orderIndex: seq })).id;
  });

  it('reproduces the stranding: a BRAIN_IMPROVEMENT packet behind the dispatch page earns no intent, and its check-in is handed the bin ahead', async () => {
    const ours = await packet(brainId, brainLayer, 'Improve: source judging', 5);
    await ownedByImprovement(brainId, ours);
    await stuck(ours);
    // A higher-priority bin fills the page (scaled from production's 200 to 1).
    const ahead = await packet(brainId, brainLayer, 'Routine work ahead', 9);
    expect((await getBin(ours.binId))?.purpose).toBe('BRAIN_IMPROVEMENT');
    const page = await listDispatchableBinHeads(1, { onlyWithoutIntent: true });
    expect(page.map((b) => b.id)).toEqual([ahead.binId]);
    expect(await listDispatchesForBin(ours.binId)).toHaveLength(0);
    // The activation reads it as idle beside executable work: the recorded failure.
    await laneActive();
    expect((await evaluateActivation(new Date(), 'TICK')).recovered).toMatch(/1 improvement research item\(s\) claimable for 60 min with no free-lane claim/);
    expect(await idleRecords()).toBe(1);
    // Without a hand-off, an arriving session is handed the bin ahead, never ours.
    const worker = await routine();
    const before = await assignNextBin({ workerId: worker.id, projectIds: [brainId], families: classesForFamilies(ROUTINE_FAMILIES) });
    expect(before?.bin.id).toBe(ahead.binId);
  });

  it('feeds the capacity: the hand-off is what the next check-in is handed, its research is claimed, and the idle record stops', async () => {
    const ours = await packet(brainId, brainLayer, 'Improve: source judging', 5);
    await ownedByImprovement(brainId, ours);
    await stuck(ours);
    // The bin ahead stays claimable throughout — the condition the first version ignored.
    const ahead = await packet(brainId, brainLayer, 'Routine work ahead', 9);
    await laneActive();
    const t0 = new Date();
    expect((await evaluateActivation(t0, 'TICK')).recovered).not.toBeNull();
    expect(await idleRecords()).toBe(1);

    // The fix: the dispatch pass gives it its intent outside the page, and the head of the claim order, once.
    expect(await handOffStuckImprovementResearch()).toEqual([ours.binId]);
    const intents = await listDispatchesForBin(ours.binId);
    expect(intents).toHaveLength(1);
    expect(intents[0]!.state).toBe('PENDING');
    expect(await handoffs(ours.binId)).toHaveLength(1);
    expect((await getBin(ours.binId))?.priority).toBe(IMPROVEMENT_HANDOFF_PRIORITY);
    // Idempotent: the intent is keyed on (bin, generation) and the lift is guarded, so a second pass adds nothing.
    expect(await handOffStuckImprovementResearch()).toEqual([]);
    expect(await listDispatchesForBin(ours.binId)).toHaveLength(1);
    expect(await handoffs(ours.binId)).toHaveLength(1);
    // Only the improvement loop's research is handed off, never the bin ahead of it.
    expect(await handoffs(ahead.binId)).toHaveLength(0);

    // The session the fire starts checks in with the bin ahead still claimable, and is handed ours.
    const worker = await routine();
    const assigned = await assignNextBin({ workerId: worker.id, projectIds: [brainId], families: classesForFamilies(ROUTINE_FAMILIES) });
    expect(assigned?.bin.id).toBe(ours.binId);
    expect((await getBin(ahead.binId))?.state).toBe('READY');
    // It claims the stranded research item inside the bin it holds.
    const claimed = await nextItemInBin({ principal: principalFor(worker.id, brainId), workerId: worker.id, proof: proofFrom(assigned!, worker.id) });
    if (!claimed.held) throw new Error('the worker should still hold its bin');
    expect(claimed.item?.workItemId).toBe(ours.itemId);
    expect((await getWorkItem(ours.itemId))?.state).toBe('LEASED');

    // The activation's next reading, past its hourly limit, no longer finds idle capacity beside this work.
    const later = new Date(t0.getTime() + 61 * 60_000);
    expect((await evaluateActivation(later, 'TICK')).recovered).toBeNull();
    expect(await idleRecords()).toBe(1);
  });

  it('routes the session its fire started to the stranded bin, even when the bins ahead win every tie (repair-F1)', async () => {
    // The page ahead is older, at the head priority already: the lift only ties with it, and it wins on age.
    const ahead = await packet(brainId, brainLayer, 'Routine work ahead, older', IMPROVEMENT_HANDOFF_PRIORITY);
    await getDb().run('UPDATE bins SET created_at = ? WHERE id = ?', [new Date(Date.now() - 6 * 3_600_000).toISOString(), ahead.binId]);
    const ours = await packet(brainId, brainLayer, 'Improve: source judging', 5);
    await ownedByImprovement(brainId, ours);
    await stuck(ours);
    await laneActive();
    const t0 = new Date();
    expect((await evaluateActivation(t0, 'TICK')).recovered).not.toBeNull();
    expect(await idleRecords()).toBe(1);

    expect(await handOffStuckImprovementResearch()).toEqual([ours.binId]);
    expect((await getBin(ours.binId))?.priority).toBe(IMPROVEMENT_HANDOFF_PRIORITY);
    const [intent] = await listDispatchesForBin(ours.binId);
    expect(intent?.state).toBe('PENDING');

    // The recorded failure: the priority lift alone does not route anyone — a session Brain did not fire for it is handed the bin ahead.
    const bystander = await routine();
    const other = await assignNextBin({ workerId: bystander.id, projectIds: [brainId], families: classesForFamilies(ROUTINE_FAMILIES), sessionRef: 'cse_bystander' });
    expect(other?.bin.id).toBe(ahead.binId);
    // Another page bin is still claimable for the fired session, so the order really is contested.
    const stillAhead = await packet(brainId, brainLayer, 'More routine work ahead, older', IMPROVEMENT_HANDOFF_PRIORITY);
    await getDb().run('UPDATE bins SET created_at = ? WHERE id = ?', [new Date(Date.now() - 5 * 3_600_000).toISOString(), stillAhead.binId]);

    // The fire for the hand-off intent is sent, and the provider names the session it started.
    await markDispatchSent(intent!.id, { routineRef: 'routine-test', sessionRef: 'cse_handoff_fire' });
    const worker = await routine();
    const assigned = await assignNextBin({ workerId: worker.id, projectIds: [brainId], families: classesForFamilies(ROUTINE_FAMILIES), sessionRef: 'cse_handoff_fire' });
    expect(assigned?.bin.id).toBe(ours.binId);
    expect((await getBin(stillAhead.binId))?.state).toBe('READY');
    const claimed = await nextItemInBin({ principal: principalFor(worker.id, brainId), workerId: worker.id, proof: proofFrom(assigned!, worker.id) });
    if (!claimed.held) throw new Error('the worker should still hold its bin');
    expect(claimed.item?.workItemId).toBe(ours.itemId);
    expect((await getWorkItem(ours.itemId))?.state).toBe('LEASED');

    // And the activation's next reading records no further idle capacity.
    expect((await evaluateActivation(new Date(t0.getTime() + 61 * 60_000), 'TICK')).recovered).toBeNull();
    expect(await idleRecords()).toBe(1);
  });

  it('gives a fired session no bin it was not already eligible for', async () => {
    // Fired for a bin outside the worker's project scope: the order changes nothing about scope.
    const layer = (await play.layerByName('Monetization Logic')).id;
    const elsewhere = await packet(play.project.id, layer, 'Out of scope', 5);
    const local = await packet(brainId, brainLayer, 'In scope', 5);
    const generation = (await getBin(elsewhere.binId))!.leaseGeneration;
    await recordBinEvent({ eventType: 'DISPATCH_IMPROVEMENT_HANDOFF', binId: elsewhere.binId, leaseGeneration: generation, outcome: 'PENDING' });
    await recordBinEvent({ eventType: 'DISPATCH_SENT', binId: elsewhere.binId, leaseGeneration: generation, sessionRef: 'cse_scoped_fire', outcome: 'SENT' });
    const worker = await routine();
    const assigned = await assignNextBin({ workerId: worker.id, projectIds: [brainId], families: classesForFamilies(ROUTINE_FAMILIES), sessionRef: 'cse_scoped_fire' });
    expect(assigned?.bin.id).toBe(local.binId);
    expect((await getBin(elsewhere.binId))?.state).toBe('READY');
  });

  it('leaves an ordinary fire’s arrival on the unchanged order', async () => {
    // A fire for a bin the hand-off never touched: the arriving session gets the head of the order, as before.
    const ahead = await packet(brainId, brainLayer, 'Head of the order', 9);
    const ordinary = await packet(brainId, brainLayer, 'Ordinary fired bin', 5);
    const generation = (await getBin(ordinary.binId))!.leaseGeneration;
    await recordBinEvent({ eventType: 'DISPATCH_SENT', binId: ordinary.binId, leaseGeneration: generation, sessionRef: 'cse_ordinary_fire', outcome: 'SENT' });
    const worker = await routine();
    const assigned = await assignNextBin({ workerId: worker.id, projectIds: [brainId], families: classesForFamilies(ROUTINE_FAMILIES), sessionRef: 'cse_ordinary_fire' });
    expect(assigned?.bin.id).toBe(ahead.binId);
  });

  it('leaves the free lane its hand-off window', async () => {
    const ours = await packet(brainId, brainLayer, 'Improve: fresh', 5);
    await ownedByImprovement(brainId, ours);
    await stuck(ours, IMPROVEMENT_HANDOFF_MINUTES - 10);
    expect(await handOffStuckImprovementResearch()).toEqual([]);
    expect(await listDispatchesForBin(ours.binId)).toHaveLength(0);
  });

  it('does not hand off research the free lane is working', async () => {
    const ours = await packet(brainId, brainLayer, 'Improve: in the lane', 5);
    await ownedByImprovement(brainId, ours);
    await stuck(ours);
    await recordBinEvent({ eventType: 'FREE_LANE_ITEM', binId: ours.binId, projectId: brainId, workItemId: ours.itemId, outcome: 'SUBMITTED' });
    expect(await handOffStuckImprovementResearch()).toEqual([]);
    expect(await handoffs(ours.binId)).toHaveLength(0);
  });

  it('never makes a bin that is not BRAIN_IMPROVEMENT eligible', async () => {
    const layer = (await play.layerByName('Monetization Logic')).id;
    const theirs = await packet(play.project.id, layer, 'AI receptionist pricing', 5);
    await ownedByImprovement(play.project.id, theirs);
    await stuck(theirs);
    expect((await getBin(theirs.binId))?.purpose).not.toBe('BRAIN_IMPROVEMENT');
    expect(await handOffStuckImprovementResearch()).toEqual([]);
    expect(await listDispatchesForBin(theirs.binId)).toHaveLength(0);
  });

  it('does not hand off research that is not the improvement loop’s', async () => {
    const other = await packet(brainId, brainLayer, 'Brain packet, no candidate', 5);
    await stuck(other);
    expect(await handOffStuckImprovementResearch()).toEqual([]);
    expect(await listDispatchesForBin(other.binId)).toHaveLength(0);
  });

  describe('the hand-off acts before the idle defect is recorded (repair-F4)', () => {
    it('hands off strictly inside the activation stuck window', () => {
      expect(IMPROVEMENT_HANDOFF_MINUTES).toBeGreaterThan(0);
      expect(IMPROVEMENT_HANDOFF_MINUTES).toBeLessThan(IMPROVEMENT_RESEARCH_STUCK_MINUTES);
    });

    it('offers research stuck past the hand-off window but not yet past the defect window', async () => {
      const ours = await packet(brainId, brainLayer, 'Improve: before the record', 5);
      await ownedByImprovement(brainId, ours);
      // Between the two windows: recoverIfStuck would not yet record IDLE_WITH_EXECUTABLE_WORK.
      const minutes = Math.floor((IMPROVEMENT_HANDOFF_MINUTES + IMPROVEMENT_RESEARCH_STUCK_MINUTES) / 2);
      expect(minutes).toBeGreaterThan(IMPROVEMENT_HANDOFF_MINUTES);
      expect(minutes).toBeLessThan(IMPROVEMENT_RESEARCH_STUCK_MINUTES);
      await stuck(ours, minutes);
      expect(await handOffStuckImprovementResearch()).toEqual([ours.binId]);
      expect(await listDispatchesForBin(ours.binId)).toHaveLength(1);
      expect(await handoffs(ours.binId)).toHaveLength(1);
    });

    it('is asked before the activation fallback in the dispatch tick', () => {
      const source = readFileSync(new URL('../server/services/dispatch/loop.ts', import.meta.url), 'utf8');
      const tick = source.slice(source.indexOf('export async function dispatchTick'));
      const handOff = tick.indexOf('await handOffStuckImprovementResearch()');
      const fallback = tick.indexOf('await activationFallback()');
      expect(handOff).toBeGreaterThan(-1);
      expect(fallback).toBeGreaterThan(-1);
      expect(handOff).toBeLessThan(fallback);
    });
  });

  /*
   * repair-F3: the review found the first remedy asserted a cause nothing had
   * measured, and left the two the evidence showed. Both are in the free-lane
   * coverage reader the dispatch tick asks every minute (`watchDisplacedWork`).
   */
  describe('the coverage reader measures what has a worker (repair-F3)', () => {
    async function playPacket(title: string, type: string): Promise<Packet> {
      const layer = (await createLayer({ projectId: play.project.id, name: `Play ${(seq += 1)}`, orderIndex: seq })).id;
      const p = await packet(play.project.id, layer, title, 5);
      await getDb().run("UPDATE bins SET purpose = 'PLAY_RESEARCH' WHERE id = ?", [p.binId]);
      await getDb().run('UPDATE work_items SET work_type = ? WHERE id = ?', [type, p.itemId]);
      return p;
    }

    async function coverageRecords(): Promise<{ attempted_action: string; replacement_action: string }[]> {
      return getDb().all<{ attempted_action: string; replacement_action: string }>(
        "SELECT attempted_action, replacement_action FROM engineering_interventions WHERE actor_id = 'free-lane:coverage'",
      );
    }

    it('does not count an owner-directed goal\'s PLAN_VERIFY as displaced: routines may claim it (§118)', async () => {
      const { laneCoverage } = await import('../server/services/freeLane/coverage.ts');
      const { binPurposeAdmits } = await import('../server/repos/bins.ts');
      const verify = await playPacket('Verify: who pays', 'PLAN_VERIFY');
      // Before the goal directs it, nothing can take it: the routing gap, named with its count.
      let coverage = await laneCoverage();
      expect(coverage.displaced['PLAN_VERIFY']).toBe(1);
      expect(coverage.unsupported['PLAN_VERIFY']).toBe(1);
      expect(await binPurposeAdmits(verify.binId)).toBe(false);
      const owner = await createUser({ email: `f3-${(seq += 1)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' });
      const goalId = `wst_f3${String(seq).padStart(20, '0')}`;
      const now = new Date().toISOString();
      await getDb().run(
        `INSERT INTO workstreams (id, project_id, title, intent, purpose, owner_user_id, target_metric, target_amount_cents,
           target_currency, target_project_id, target_set_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'SETTLED_CASH', 300000, 'USD', ?, ?, ?, ?)`,
        [goalId, play.project.id, '$3K', 'Earn 3000 dollars', 'REVENUE_DIRECT', owner.id, play.project.id, now, now, now],
      );
      await getDb().run(
        `INSERT INTO workstream_links (id, workstream_id, kind, ref, relation, recorded_by, created_at)
         VALUES (?, ?, 'PACKET', ?, 'PURSUES', 'BRAIN', ?)`,
        [`wsl_f3_${seq}`, goalId, verify.orchestrationId, now],
      );
      // Routines are admitted to it under brain-only mode, so it is not displaced and not a gap.
      expect(await binPurposeAdmits(verify.binId)).toBe(true);
      coverage = await laneCoverage();
      expect(coverage.displaced['PLAN_VERIFY']).toBeUndefined();
      expect(coverage.unsupported).toEqual({});
    });

    it('does not report supported research as stalled because another type has no worker, and keeps the gate', async () => {
      const { laneCoverage, watchDisplacedWork } = await import('../server/services/freeLane/coverage.ts');
      const fragment = await playPacket('Fragment: market size', 'RESEARCH_FRAGMENT');
      const verify = await playPacket('Verify: who pays', 'PLAN_VERIFY');
      await stuck(fragment, 90);
      await stuck(verify, 90);
      process.env['BRAIN_CHEAP_LLM_URL'] = 'http://lane.test/v1';
      process.env['BRAIN_CHEAP_LLM_MODELS'] = 'brain-a,brain-b';
      // The lane is submitting the supported work.
      await recordBinEvent({ eventType: 'FREE_LANE_ITEM', workloadClass: 'RESEARCH_FRAGMENT', outcome: 'SUBMITTED', reason: 'model brain-a', evidenceClass: 'MEASURED' });
      const coverage = await laneCoverage();
      // The gate is not lowered: work no worker answers still keeps the lane not ready.
      expect(coverage.ready).toBe(false);
      expect(coverage.reason).toMatch(/does not answer PLAN_VERIFY \(1 PLAN_VERIFY waiting\)/);
      expect(coverage.reason).toMatch(/1 displaced item\(s\); the free lane submitted 1 in the last hour/);
      expect((await watchDisplacedWork()).stranded).toBe(true);
      const [record, ...rest] = await coverageRecords();
      expect(rest).toHaveLength(0);
      // Before: "Displaced research is not progressing: 2 item(s) waiting." — the total, as if the lane had stalled.
      expect(record!.attempted_action).not.toMatch(/not progressing/);
      expect(record!.attempted_action).toMatch(/1 displaced item\(s\) of free-lane types are progressing/);
      expect(record!.attempted_action).toMatch(/1 displaced item\(s\) have no worker/);
      // The remedy named is a route, not a free-lane tick that cannot take the type.
      expect(record!.replacement_action).toMatch(/^route PLAN_VERIFY/);
    });

    it('still records supported research that the lane is failing as not progressing', async () => {
      const { watchDisplacedWork } = await import('../server/services/freeLane/coverage.ts');
      const fragment = await playPacket('Fragment: market size', 'RESEARCH_FRAGMENT');
      await stuck(fragment, 90);
      process.env['BRAIN_CHEAP_LLM_URL'] = 'http://lane.test/v1';
      process.env['BRAIN_CHEAP_LLM_MODELS'] = 'brain-a,brain-b';
      await recordBinEvent({ eventType: 'FREE_LANE_ITEM', workloadClass: 'RESEARCH_FRAGMENT', outcome: 'FAILED_RETRYABLE', reason: 'model brain-a', evidenceClass: 'MEASURED' });
      expect((await watchDisplacedWork()).stranded).toBe(true);
      const [record] = await coverageRecords();
      expect(record!.attempted_action).toMatch(/Displaced research is not progressing: 1 item\(s\) of free-lane types waiting/);
      expect(record!.replacement_action).toMatch(/^free-lane tick/);
    });

    it('records where stuck improvement research sits, measured, rather than a cause nobody read', async () => {
      const ours = await packet(brainId, brainLayer, 'Improve: source judging', 5);
      await ownedByImprovement(brainId, ours);
      await stuck(ours);
      await laneActive();
      const recovered = (await evaluateActivation(new Date(), 'TICK')).recovered;
      expect(recovered).toMatch(/1 improvement research item\(s\) claimable for 60 min with no free-lane claim/);
      expect(recovered).toMatch(/measured: 1 under BRAIN_IMPROVEMENT; free lane leasing 0 other item\(s\); 0 dispatch hand-off\(s\) in the window/);
    });
  });
});
