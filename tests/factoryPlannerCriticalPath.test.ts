/**
 * The planner's share of campaign cycle time (OPERATOR:RECURRING_OPERATIONAL_FAILURE:b0a030f31d243bc1).
 *
 * The recorded failure, verbatim: "ROOT_CAUSE_CONFIRMED for dfx_3c36a2378748, Factory idle", with
 * development cycle time 335min against a 185min target. Factory idle is the line's own term
 * (line.ts, FACTORY_IDLE_STARTED): free Factory surfaces, nothing running, beside work that is not
 * finished. The recorded reading had twelve Routines with nothing running beside a Factory bin the
 * router refused `NO_SURFACE_SERVES_THIS_PROJECT`. The first block below drives exactly that state
 * through the real admission (`admitQueued`) and line reading (`readLine`): with the default
 * admission limit of one, the campaign no clock will move held the only slot, so a queued objective
 * on a project the free surface serves never started. Lane contention never occurs in that state,
 * so the claim-order blocks further down are not that failure; they pin a separate property of the
 * planner's schedule (rounds and idle lane-rounds when ready units outnumber lanes).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * One Factory surface: enabled, bound to an active worker, free unless `fleet.busy`, and serving
 * exactly the projects `fleet.servesProjects` names. Only the line's admission and reading read it.
 */
const fleet = vi.hoisted(() => ({ servesProjects: [] as string[], busy: false }));
vi.mock('../server/services/dispatch/candidates.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/dispatch/candidates.ts')>();
  const snapshot = async () => ({
    candidates: [
      {
        routine: {
          id: 'rtn_factory_idle',
          name: 'Factory surface',
          routineRef: 'trig_factory_idle',
          capabilities: ['repository'],
          state: 'ENABLED',
          workerId: 'wkr_factory_idle',
          retryAt: null,
        },
        account: { name: 'Factory account', state: 'ENABLED', retryAt: null },
        workerActive: true,
        servesProjects: fleet.servesProjects,
        servesFamilies: null,
        routineInFlight: fleet.busy ? 1 : 0,
        routineTarget: 1,
        accountInFlight: fleet.busy ? 1 : 0,
        accountTarget: 1,
      },
    ],
    fleetPolicy: null,
    fleetInFlight: 0,
    factoryInFlight: 0,
    missingSecrets: [],
  });
  return { ...actual, fleetSnapshot: snapshot, sharedFleetSnapshot: snapshot };
});
vi.mock('../server/services/dispatch/router.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/dispatch/router.ts')>();
  return { ...actual, surfaceIneligibility: () => null };
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FactoryChangeRequest } from '../server/domain/factory.ts';
import { installPlan, plannerCycleReading, shapeSchedule, validatePlan, type UnitSpec } from '../server/services/factory/planner.ts';
import { cycleOrigin, developmentByOrigin, type CycleRecord } from '../server/domain/engineeringCycle.ts';
import { PLANNER_DEVELOPMENT_TARGET_MINUTES } from '../server/services/engineering/cycle.ts';
import { orderCandidates, type SchedulableUnit } from '../server/services/factory/scheduler.ts';
import { freshProject, teardown, type TestProject } from './helpers.ts';
import { ensureCampaign, ensureChangeRequest, getCampaignByChangeRequest, patchCampaign } from '../server/repos/factory.ts';
import { createBin } from '../server/repos/bins.ts';
import { createProject } from '../server/repos/projects.ts';
import { getDb } from '../server/db/database.ts';
import { admitQueued, queueObjective, readLine } from '../server/services/factory/line.ts';
import { listFactoryEvents } from '../server/repos/factoryFleet.ts';
import { createUser } from '../server/repos/identity.ts';
import { approveObjective, submitObjective } from '../server/services/factory/contract.ts';
import { run } from '../server/services/factory/git.ts';

const changeRequest = {
  repository: 'example/repo',
  objective: 'Improve the example repository.',
  mutationScope: ['src/**'],
  verificationCommands: ['npm run typecheck'],
  acceptanceConditions: [{ id: 'A01', text: 'it works', mandatory: true }],
} as unknown as FactoryChangeRequest;

function unit(key: string, dependsOn: string[], criticalPath = false) {
  return {
    key,
    kind: 'IMPLEMENTATION',
    title: key,
    objective: `Change src/${key}.ts so that the campaign objective is satisfied.`,
    acceptance: ['it changed'],
    ownedPaths: [`src/${key}.ts`],
    requiredContext: [],
    verification: ['npm run typecheck'],
    expectedArtifact: 'a commit',
    risk: 'LOW',
    criticalPath,
    modelClass: 'FAST',
    dependsOn,
    serves: ['A01'],
  };
}

function reachability(units: UnitSpec[]): Set<string> {
  const byKey = new Map(units.map((u) => [u.key, u]));
  const pairs = new Set<string>();
  for (const start of units) {
    const stack = [...start.dependsOn];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const key = stack.pop()!;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.add(`${start.key}>${key}`);
      stack.push(...(byKey.get(key)?.dependsOn ?? []));
    }
  }
  return pairs;
}

/** Every unit that transitively waits on each unit — what refreshDownstreamCounts stores. */
function downstreamCounts(units: UnitSpec[]): Map<string, number> {
  const dependents = new Map<string, string[]>();
  for (const u of units) for (const dep of u.dependsOn) dependents.set(dep, [...(dependents.get(dep) ?? []), u.key]);
  const counts = new Map<string, number>();
  for (const u of units) {
    const seen = new Set<string>();
    const stack = [...(dependents.get(u.key) ?? [])];
    while (stack.length > 0) {
      const key = stack.pop()!;
      if (seen.has(key)) continue;
      seen.add(key);
      stack.push(...(dependents.get(key) ?? []));
    }
    counts.set(u.key, seen.size);
  }
  return counts;
}

/**
 * The campaign as the factory runs it: each round, the ready units (every dependency landed) are
 * put through the real claim order and the first `lanes` are claimed; each claimed unit lands at
 * the end of the round (one implement-and-integrate round per unit). Returns the rounds the
 * campaign took (cycle time) and the lane-rounds that sat idle before it finished.
 */
function runCampaign(units: UnitSpec[], lanes: number): { rounds: number; idleLaneRounds: number } {
  const downstream = downstreamCounts(units);
  const landed = new Set<string>();
  let rounds = 0;
  let idleLaneRounds = 0;
  while (landed.size < units.length) {
    const ready: SchedulableUnit[] = units
      .filter((u) => !landed.has(u.key) && u.dependsOn.every((dep) => landed.has(dep)))
      .map((u) => ({
        id: u.key,
        unitKey: u.key,
        kind: u.kind,
        role: 'IMPLEMENTER',
        modelClass: u.modelClass,
        ownedPaths: u.ownedPaths,
        criticalPath: u.criticalPath,
        downstreamCount: downstream.get(u.key) ?? 0,
        priority: 0,
        risk: u.risk,
        attempt: 1,
        maxAttempts: 2,
      }));
    if (ready.length === 0) throw new Error('the graph cannot finish');
    const claimed = orderCandidates(ready).slice(0, lanes);
    idleLaneRounds += lanes - claimed.length;
    for (const c of claimed) landed.add(c.unitKey);
    rounds += 1;
  }
  return { rounds, idleLaneRounds };
}

describe('Factory idle: free surfaces and nothing running beside work a free surface could take', () => {
  let fixture: TestProject;
  let adminId = '';

  beforeEach(async () => {
    fixture = await freshProject();
    fleet.servesProjects = [fixture.project.id];
    fleet.busy = false;
    adminId = (
      await createUser({
        email: `factory-idle-${Math.random().toString(36).slice(2, 10)}@test.local`,
        displayName: 'The approver',
        password: 'a-long-enough-password',
        isBrainAdmin: true,
      })
    ).id;
  });

  afterEach(async () => {
    await teardown();
  });

  async function changeRequestOn(projectId: string, scope: string): Promise<string> {
    const { changeRequest } = await ensureChangeRequest({
      projectId,
      submissionKey: `factory-idle-${Math.random().toString(36).slice(2)}`,
      objective: `Change ${scope}`,
      expectedOutcome: `${scope} changed`,
      nonGoals: [],
      acceptanceConditions: [{ id: 'A01', statement: 'it changed', verification: 'npm test', mandatory: true }],
      repository: 'not-a-forge-remote',
      baseBranch: 'production',
      baseSha: 'a'.repeat(40),
      environment: 'LOCAL',
      riskClass: 'LOW',
      mutationScope: [`${scope}/**`],
      deploymentPolicy: 'NONE',
      rollbackRequirement: 'discard the branch',
      verificationCommands: [],
    });
    return changeRequest.id;
  }

  /** A campaign admitted, EXECUTING, with one READY stage bin on `projectId` — the recorded reading's campaign. */
  async function executingCampaignOn(projectId: string): Promise<string> {
    const changeRequestId = await changeRequestOn(projectId, 'server/unserved');
    await queueObjective({ changeRequestId, userId: adminId, priority: 5 });
    const campaignId = (await admitQueued()).admitted[0]!.campaignId;
    await patchCampaign(campaignId, { state: 'EXECUTING' });
    await getDb().run(`DELETE FROM bins WHERE factory_campaign_id = ?`, [campaignId]);
    await createBin({
      projectId,
      kind: 'FACTORY_PLAN',
      title: 'plan',
      objective: 'Plan the stage.',
      manifest: {
        objective: 'Plan the stage.',
        why: 'factory idle test',
        lineage: { projectId, layerId: null, goal: null, orchestrationId: null },
        units: [{ key: 'plan', establishes: 'a plan', input: '{}', transform: 'FACTORY_PLAN', dependsOn: [] }],
        acceptableSources: [],
        excludedSources: [],
        evidence: ['a plan'],
        outputs: ['one plan'],
        authorizedActions: ['plan'],
        prohibitedActions: ['anything else'],
        budgetUnits: null,
        retry: { maxAttempts: 2, backoffSeconds: 60 },
        stoppingConditions: ['a plan'],
      },
      completionContract: 'FACTORY_PLAN_V1',
      createdByType: 'SYSTEM',
      createdById: 'test',
      ready: true,
      factoryCampaignId: campaignId,
    });
    return campaignId;
  }

  it('reproduces the recorded state, then starts the objective the free surface serves', async () => {
    // The recorded reading: the free surface serves this project only; the executing campaign is
    // on a project no Routine serves, so the router refuses its bin NO_SURFACE_SERVES_THIS_PROJECT.
    const unserved = await createProject({ name: 'Unserved', slug: `unserved-${Math.random().toString(36).slice(2, 8)}` });
    const stuck = await executingCampaignOn(unserved.id);
    const servedRequest = await changeRequestOn(fixture.project.id, 'server/served');
    await queueObjective({ changeRequestId: servedRequest, userId: adminId, priority: 1 });

    const before = await readLine();
    expect(before.policy.maxActive).toBe(1);
    expect(before.capacity.freeSurfaces).toBe(1);
    expect(before.active.leasedBins).toBe(0);
    expect(before.active.arriving).toBe(0);
    const stuckRow = before.campaigns.find((row) => row.campaign.id === stuck)!;
    expect(stuckRow.bins[0]!.waiting).toMatch(/NO_SURFACE_SERVES_THIS_PROJECT/);
    // A campaign only an operator's write can move holds no slot, and says what that write is.
    expect(stuckRow.working).toBe(false);
    expect(stuckRow.blocked?.kind).toBe('NO_SURFACE_SERVES_THIS_PROJECT');
    expect(stuckRow.blocked?.wait).toBe('PERSON');
    expect(stuckRow.blocked?.remedy).toMatch(/access grant/);
    // So the queued objective the free surface serves is executable now — the line no longer
    // reads "queued behind 1 working campaign" over a free surface with nothing running.
    expect(before.queue[0]!.executableNow).toBe(true);
    expect(before.unexplainedIdle).toBe(true);

    const admission = await admitQueued();
    expect(admission.admitted.map((row) => row.changeRequestId)).toEqual([servedRequest]);
    expect((await getCampaignByChangeRequest(servedRequest))?.id).toBe(admission.admitted[0]!.campaignId);
  });

  it('keeps the slot with a campaign the router would place, so the admission limit is not lowered', async () => {
    const elsewhere = await createProject({ name: 'Served too', slug: `served-${Math.random().toString(36).slice(2, 8)}` });
    fleet.servesProjects = [fixture.project.id, elsewhere.id];
    const moving = await executingCampaignOn(elsewhere.id);
    const queued = await changeRequestOn(fixture.project.id, 'server/served');
    await queueObjective({ changeRequestId: queued, userId: adminId, priority: 1 });

    const line = await readLine();
    expect(line.campaigns.find((row) => row.campaign.id === moving)!.working).toBe(true);
    expect(line.queue[0]!.executableNow).toBe(false);
    expect((await admitQueued()).admitted).toEqual([]);
  });

  it('keeps the slot with a campaign waiting on capacity, which resolves by itself', async () => {
    const elsewhere = await createProject({ name: 'Busy', slug: `busy-${Math.random().toString(36).slice(2, 8)}` });
    fleet.servesProjects = [fixture.project.id, elsewhere.id];
    const waiting = await executingCampaignOn(elsewhere.id);
    fleet.busy = true;
    const queued = await changeRequestOn(fixture.project.id, 'server/served');
    await queueObjective({ changeRequestId: queued, userId: adminId, priority: 1 });

    const line = await readLine();
    expect(line.campaigns.find((row) => row.campaign.id === waiting)!.working).toBe(true);
    expect((await admitQueued()).admitted).toEqual([]);
  });
});

describe('claim order under lane contention: rounds and idle lane-rounds when ready units outnumber lanes', () => {
  // A four-round chain aaa -> bbb -> ccc -> ddd, and two one-round side units the model called critical.
  const proposal = () => [
    unit('aaa', []),
    unit('bbb', ['aaa']),
    unit('ccc', ['bbb']),
    unit('ddd', ['ccc']),
    unit('side1', [], true),
    unit('side2', [], true),
  ];

  it('takes an extra round when the model\'s flags are taken verbatim', () => {
    // What the claim loop did before: both lanes go to the side units in round one, the chain's head
    // waits, and every later chain round runs alone beside an idle lane.
    const verbatim = runCampaign(proposal() as unknown as UnitSpec[], 2);
    expect(verbatim).toEqual({ rounds: 5, idleLaneRounds: 4 });
  });

  it('after validatePlan the campaign takes exactly its serial depth, with less idle capacity', () => {
    const validation = validatePlan({ units: proposal() }, changeRequest);
    expect(validation.ok).toBe(true);
    const shaped = runCampaign(validation.units, 2);
    const verbatim = runCampaign(proposal() as unknown as UnitSpec[], 2);
    // The graph's own floor: four serial rounds. Nothing the claim order does can beat it, and now
    // nothing the model guessed makes it worse.
    expect(shaped.rounds).toBe(4);
    expect(validation.warnings.join('\n')).toMatch(/4 serial implement-and-integrate round/);
    expect(shaped.rounds).toBeLessThan(verbatim.rounds);
    // Six units over 2 lanes x 4 rounds: the 2 idle lane-rounds left are the chain's tail, which no
    // order can fill. The two the verbatim flags added are gone.
    expect(shaped.idleLaneRounds).toBe(2);
    expect(shaped.idleLaneRounds).toBeLessThan(verbatim.idleLaneRounds);
  });

  it('holds for any lane count: never more rounds than the verbatim order, and the floor whenever lanes suffice', () => {
    for (let lanes = 1; lanes <= 6; lanes += 1) {
      const validation = validatePlan({ units: proposal() }, changeRequest);
      const shaped = runCampaign(validation.units, lanes);
      const verbatim = runCampaign(proposal() as unknown as UnitSpec[], lanes);
      expect(shaped.rounds).toBeLessThanOrEqual(verbatim.rounds);
      expect(shaped.idleLaneRounds).toBeLessThanOrEqual(verbatim.idleLaneRounds);
      // With one lane the work is 6 rounds whatever the order; with two or more the chain sets the pace.
      expect(shaped.rounds).toBe(lanes === 1 ? 6 : 4);
    }
  });
});

describe('the planner derives the schedule from the graph', () => {
  it('marks the longest chain critical when the model flagged a side unit instead', () => {
    // a -> b -> c is three rounds; side is one round, and the model called it critical.
    const validation = validatePlan(
      { units: [unit('aaa', []), unit('bbb', ['aaa']), unit('ccc', ['bbb']), unit('side', [], true)] },
      changeRequest,
    );
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);
    const flags = Object.fromEntries(validation.units.map((u) => [u.key, u.criticalPath]));
    expect(flags).toEqual({ aaa: true, bbb: true, ccc: true, side: true });
    expect(validation.warnings.join('\n')).toMatch(/3 serial implement-and-integrate round/);
  });

  it('keeps a transitively implied edge as proposed, because it changes nothing the scheduler reads', () => {
    // ccc -> aaa is implied by ccc -> bbb -> aaa. Dropping it would rewrite the model's plan for no
    // gain: downstream counts are a transitive set, promotion already waits on bbb (which waits on
    // aaa), and the rounds the campaign takes are set by reachability. Prove that, then prove the
    // planner leaves the edge alone.
    const withEdge = [unit('aaa', []), unit('bbb', ['aaa']), unit('ccc', ['bbb', 'aaa'])] as unknown as UnitSpec[];
    const withoutEdge = [unit('aaa', []), unit('bbb', ['aaa']), unit('ccc', ['bbb'])] as unknown as UnitSpec[];
    expect(reachability(withEdge)).toEqual(reachability(withoutEdge));
    expect(downstreamCounts(withEdge)).toEqual(downstreamCounts(withoutEdge));
    for (let lanes = 1; lanes <= 3; lanes += 1) {
      expect(runCampaign(withEdge, lanes)).toEqual(runCampaign(withoutEdge, lanes));
    }
    expect(shapeSchedule(withEdge).serialDepth).toBe(shapeSchedule(withoutEdge).serialDepth);

    const validation = validatePlan(
      { units: [unit('aaa', []), unit('bbb', ['aaa']), unit('ccc', ['bbb', 'aaa'])] },
      changeRequest,
    );
    expect(validation.ok).toBe(true);
    expect(validation.units.find((u) => u.key === 'ccc')!.dependsOn).toEqual(['bbb', 'aaa']);
    expect(validation.warnings.join('\n')).not.toMatch(/redundant/);
  });

  it('adds nothing to a plan whose units all start at once', () => {
    const validation = validatePlan({ units: [unit('aaa', []), unit('bbb', [])] }, changeRequest);
    expect(validation.ok).toBe(true);
    expect(validation.units.every((u) => u.criticalPath === false)).toBe(true);
    expect(validation.warnings.filter((w) => /serial/.test(w))).toEqual([]);
  });

  it('never clears a flag the model set, and leaves a refused plan untouched', () => {
    const units = [unit('aaa', []), unit('bbb', ['aaa']), unit('lone', [], true)] as unknown as UnitSpec[];
    const shaped = shapeSchedule(units);
    expect(shaped.serialDepth).toBe(2);
    expect(units.map((u) => u.criticalPath)).toEqual([true, true, true]);

    const refused = validatePlan(
      { units: [{ ...unit('aaa', []), verification: ['rm -rf /'] }, unit('bbb', ['aaa'])] },
      changeRequest,
    );
    expect(refused.ok).toBe(false);
    expect(refused.units.every((u) => u.criticalPath === false)).toBe(true);
    expect(refused.warnings.filter((w) => /serial/.test(w))).toEqual([]);
  });
});

describe('what the schedule changed about the proposal is a rewrite, not only a warning', () => {
  it('carries every critical-path mark it added as a rewrite on the unit it changed', () => {
    // aaa and bbb were not flagged, ccc was; the implied edge ccc -> aaa is not a change it makes.
    const validation = validatePlan(
      { units: [unit('aaa', []), unit('bbb', ['aaa']), unit('ccc', ['bbb', 'aaa'], true)] },
      changeRequest,
    );
    expect(validation.ok).toBe(true);
    const scheduled = validation.units.flatMap((u) => u.scheduleRewrites ?? []);
    expect(scheduled.map((r) => [r.action, r.from, r.to])).toEqual([
      ['MARK_CRITICAL_PATH', 'aaa', 'aaa'],
      ['MARK_CRITICAL_PATH', 'bbb', 'bbb'],
    ]);
    // A flag the model already set is not a change the factory made.
    expect(scheduled.some((r) => r.from === 'ccc' && r.action === 'MARK_CRITICAL_PATH')).toBe(false);
    // The ownership rewrites are their own list; the schedule does not pose as one of them.
    expect(validation.rewrites).toEqual([]);
    for (const rewrite of scheduled) {
      expect(validation.warnings).toContain(`Rewritten: ${rewrite.detail}`);
    }
  });

  it('records nothing for a plan it did not change', () => {
    const validation = validatePlan({ units: [unit('aaa', []), unit('bbb', [])] }, changeRequest);
    expect(validation.units.every((u) => u.scheduleRewrites === undefined)).toBe(true);
  });

  describe('at install', () => {
    let fixture: TestProject;
    let repoRoot: string;
    let approverId: string;

    beforeEach(async () => {
      fixture = await freshProject();
      repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-critical-path-'));
      fs.writeFileSync(
        path.join(repoRoot, 'package.json'),
        JSON.stringify({ name: 'subject', scripts: { typecheck: 'node -e "0"', test: 'node -e "0"' } }, null, 2),
      );
      fs.mkdirSync(path.join(repoRoot, 'src'), { recursive: true });
      for (const key of ['aaa', 'bbb', 'ccc']) fs.writeFileSync(path.join(repoRoot, 'src', `${key}.ts`), 'export {};\n');
      await run('git', ['init', '-b', 'main'], { cwd: repoRoot });
      await run('git', ['config', 'user.email', 'factory@test'], { cwd: repoRoot });
      await run('git', ['config', 'user.name', 'Factory Test'], { cwd: repoRoot });
      await run('git', ['add', '-A'], { cwd: repoRoot });
      await run('git', ['commit', '-m', 'initial', '--no-verify'], { cwd: repoRoot });
      approverId = (
        await createUser({
          email: 'critical-path-approver@test.local',
          displayName: 'Critical Path Approver',
          password: 'a-long-enough-password',
          isBrainAdmin: true,
        })
      ).id;
    });

    afterEach(async () => {
      await teardown();
      fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('lands each schedule rewrite on the PLAN_REWRITTEN ledger once, however often the plan is installed', async () => {
      const submitted = await submitObjective({
        projectId: fixture.project.id,
        objective: 'Change aaa, bbb and ccc in order, and prove it with the tests.',
        expectedOutcome: 'src/aaa.ts, src/bbb.ts and src/ccc.ts carry the change.',
        acceptanceConditions: [{ statement: 'the change is in place', verification: 'npm test' }],
        repositoryRoot: repoRoot,
        mutationScope: ['src/**'],
      });
      const approval = await approveObjective({ changeRequestId: submitted.changeRequest.id, via: 'PERSON', userId: approverId });
      expect(approval.ok).toBe(true);
      const real = approval.changeRequest;
      const { campaign } = await ensureCampaign({
        changeRequestId: real.id,
        projectId: fixture.project.id,
        baseSha: real.baseSha,
        laneTarget: 3,
        laneTargetReason: 'initial',
      });
      const plan = {
        units: [unit('aaa', []), unit('bbb', ['aaa']), unit('ccc', ['bbb', 'aaa'])].map((u) => ({
          ...u,
          verification: ['npm test'],
        })),
      };
      const validation = validatePlan(plan, real);
      expect(validation.errors).toEqual([]);
      await installPlan(campaign.id, validation.units, { rewrites: validation.rewrites });
      // A redelivered plan bin validates and installs the same proposal again.
      const again = validatePlan(plan, real);
      await installPlan(campaign.id, again.units, { rewrites: again.rewrites });

      const events = (await listFactoryEvents(campaign.id)).filter((e) => e.kind === 'PLAN_REWRITTEN');
      expect(events.map((e) => [e.detail['action'], e.detail['from'], e.detail['to']])).toEqual([
        ['MARK_CRITICAL_PATH', 'aaa', 'aaa'],
        ['MARK_CRITICAL_PATH', 'bbb', 'bbb'],
        ['MARK_CRITICAL_PATH', 'ccc', 'ccc'],
      ]);
    });
  });
});

/*
 * The reviewer's finding (repair-F2-2): "Nothing shows cycle time returning to 185 min or
 * less ... likely NOT_MEASURED in practice." These are the forge's own figures, read with
 * `gh api` on 2026-12-07 for every pull request merged into production between
 * 2026-11-28T21:00Z and 2026-12-03T16:00Z (182 of them): DEVELOPMENT is the earliest
 * commit author date on the pull request to the pull request's created_at, in whole
 * minutes, exactly as measureCycles defines the stage. Nothing here is invented: the
 * pull request numbers and head branches can be checked against the forge.
 */
const FACTORY_CAMPAIGN_PULLS: [number, string, number][] = [
  [1379, 'factory/campaign/fcp_1a9213c310994a2db2e4', 570],
  [1429, 'factory/campaign/fcp_5630ec81348b4a62a7df', 489],
  [1550, 'factory/campaign/fcp_bde6d0a9c59d4e1c8933', 48],
  [1552, 'factory/campaign/fcp_ad394fb71d9c4cfb985f', 170],
  [1553, 'factory/campaign/fcp_d147ac1f4aec4f1db290', 36],
  [1556, 'factory/campaign/fcp_3e0f0a9cf038463f91f3', 198],
  [1571, 'factory/campaign/fcp_a9d12b93f1134c51ad48', 69],
  [1574, 'factory/campaign/fcp_8deee5d4d29f4d3fb784', 106],
  [1576, 'factory/campaign/fcp_4c88a373a58a4482a586', 647],
];
const OTHER_PULL_DEVELOPMENT_MINUTES: [number, number][] = [
  [1381, 820], [1382, 927], [1383, 976], [1384, 1030], [1385, 1147], [1386, 1238], [1387, 1317], [1388, 1392],
  [1389, 1485], [1390, 2104], [1391, 0], [1392, 0], [1393, 0], [1394, 37], [1395, 0], [1396, 52],
  [1397, 53], [1398, 139], [1399, 168], [1400, 0], [1401, 1], [1402, 0], [1403, 9], [1404, 35],
  [1405, 316], [1406, 0], [1407, 0], [1408, 290], [1409, 16], [1410, 14], [1411, 2], [1412, 44],
  [1413, 131], [1415, 930], [1416, 0], [1417, 4], [1418, 485], [1419, 517], [1420, 1], [1421, 1061],
  [1422, 591], [1423, 90], [1424, 0], [1425, 682], [1426, 1171], [1427, 0], [1428, 2], [1430, 0],
  [1431, 3], [1432, 164], [1433, 205], [1435, 2], [1436, 0], [1437, 7], [1438, 0], [1439, 0],
  [1440, 404], [1441, 5], [1442, 452], [1443, 8], [1444, 0], [1445, 539], [1446, 0], [1447, 578],
  [1448, 0], [1449, 12], [1450, 81], [1451, 681], [1452, 0], [1453, 0], [1454, 746], [1455, 185],
  [1456, 251], [1457, 0], [1458, 0], [1459, 1], [1460, 0], [1461, 327], [1462, 291], [1463, 5],
  [1464, 397], [1465, 0], [1466, 501], [1467, 0], [1468, 0], [1469, 662], [1470, 682], [1471, 0],
  [1472, 0], [1473, 718], [1474, 0], [1475, 807], [1476, 8], [1477, 0], [1478, 35], [1479, 45],
  [1480, 42], [1481, 22], [1482, 106], [1483, 0], [1485, 27], [1486, 232], [1487, 10], [1488, 0],
  [1489, 9], [1490, 0], [1491, 303], [1492, 38], [1493, 0], [1495, 0], [1496, 0], [1497, 381],
  [1499, 35], [1500, 0], [1501, 429], [1502, 0], [1503, 0], [1505, 0], [1506, 508], [1507, 0],
  [1508, 0], [1509, 0], [1510, 590], [1511, 629], [1512, 4], [1513, 0], [1514, 3], [1515, 0],
  [1516, 2], [1517, 0], [1518, 118], [1519, 27], [1520, 82], [1521, 56], [1522, 65], [1523, 0],
  [1524, 0], [1526, 4], [1527, 0], [1529, 0], [1530, 17], [1531, 0], [1532, 0], [1533, 0],
  [1534, 1], [1535, 40], [1536, 1], [1537, 0], [1538, 0], [1539, 1], [1540, 0], [1541, 6],
  [1542, 0], [1543, 0], [1544, 31], [1546, 0], [1547, 0], [1548, 0], [1549, 9], [1551, 0],
  [1555, 47], [1557, 4], [1560, 0], [1562, 242], [1564, 72], [1566, 4], [1567, 6], [1568, 0],
  [1569, 157], [1573, 411], [1575, 328], [1577, 0], [1578, 0],
];

const minutesToCycle = (pr: number, head: string, minutes: number): Pick<CycleRecord, 'stages' | 'origin'> => ({
  stages: { DEVELOPMENT: minutes / 60, INTEGRATION_WAIT: 0, RELEASE_QUEUE: 0, TEST: 0, RELEASE: 0, VERIFICATION: 0 },
  origin: cycleOrigin({ head: { ref: head } } as Parameters<typeof cycleOrigin>[0]),
});

describe("the Factory campaigns' DEVELOPMENT share, measured on the forge's own pull requests", () => {
  const factory = FACTORY_CAMPAIGN_PULLS.map(([pr, head, minutes]) => minutesToCycle(pr, head, minutes));
  const other = OTHER_PULL_DEVELOPMENT_MINUTES.map(([pr, minutes]) => minutesToCycle(pr, `claude/pr-${pr}`, minutes));
  const cycles = [...factory, ...other] as CycleRecord[];
  const allMinutes = [...FACTORY_CAMPAIGN_PULLS.map((p) => p[2]), ...OTHER_PULL_DEVELOPMENT_MINUTES.map((p) => p[1])].sort((a, b) => a - b);
  const reading = {
    from: '2026-11-28T21:00:00.000Z',
    to: '2026-12-03T16:00:00.000Z',
    cycles,
    developmentByOrigin: developmentByOrigin(cycles),
    stages: {
      DEVELOPMENT: { samples: allMinutes.length, medianHours: allMinutes[Math.floor(allMinutes.length / 2)]! / 60, p90Hours: null, totalHours: 0, share: 0 },
    } as Parameters<typeof plannerCycleReading>[0]['stages'],
  };

  it('attributes every Factory campaign pull request to FACTORY from its head branch, so the share is measured, not NOT_MEASURED', () => {
    expect(factory.every((c) => c.origin === 'FACTORY')).toBe(true);
    expect(other.every((c) => c.origin === 'OTHER')).toBe(true);
    expect(reading.developmentByOrigin.FACTORY.samples).toBe(9);
    expect(reading.developmentByOrigin.UNKNOWN.samples).toBe(0);
  });

  /*
   * Every pull request in this fixture merged before this change existed (the window ends
   * 2026-12-03T16:00Z; the planner change is integrated after the figures were read on
   * 2026-12-07). So this reading is the line *without* the change: a Factory median within
   * 185 min here says the target was already met on that population, never that this change
   * met it. Only a reading whose window starts after the change lands can show its effect,
   * and the post-deploy improvement loop is what judges that.
   */
  const CHANGE_LANDED_AFTER_THE_FIXTURE = '2026-12-07T00:00:00.000Z';

  it('measures the Factory DEVELOPMENT median on the pre-change pull requests as a baseline, not as the change\'s effect', () => {
    const planner = plannerCycleReading(reading, PLANNER_DEVELOPMENT_TARGET_MINUTES, { changeLandedAt: CHANGE_LANDED_AFTER_THE_FIXTURE });
    expect(PLANNER_DEVELOPMENT_TARGET_MINUTES).toBe(185);
    expect(planner.state).toBe('MEASURED');
    expect(planner.samples).toBe(9);
    expect(planner.medianMinutes).toBe(170);
    expect(planner.withinTarget).toBe(true);
    // What it may be cited as: the baseline, and the detail says so in words.
    expect(planner.attribution).toBe('BASELINE');
    expect(planner.detail).toContain('within the 185 min target');
    expect(planner.detail).toContain('cannot show the change\'s effect');
    // The forge-wide figure is shown beside the Factory share, never instead of it.
    expect(planner.allOriginsMedianMinutes).not.toBe(planner.medianMinutes);
  });

  it('attributes nothing to a change it was not told about, and nothing to a window that spans it', () => {
    expect(plannerCycleReading(reading, PLANNER_DEVELOPMENT_TARGET_MINUTES).attribution).toBe('NOT_ASSESSED');
    const spans = plannerCycleReading(reading, PLANNER_DEVELOPMENT_TARGET_MINUTES, { changeLandedAt: '2026-12-01T00:00:00.000Z' });
    expect(spans.attribution).toBe('SPANS_CHANGE');
    expect(spans.detail).toContain('cannot be attributed');
  });

  it('only a reading wholly after the change lands can speak to its effect, and it still says over target when it is', () => {
    const after = { ...reading, from: '2026-12-08T00:00:00.000Z', to: '2026-12-09T00:00:00.000Z' };
    const within = plannerCycleReading(after, PLANNER_DEVELOPMENT_TARGET_MINUTES, { changeLandedAt: CHANGE_LANDED_AFTER_THE_FIXTURE });
    expect(within.attribution).toBe('AFTER_CHANGE');
    expect(within.withinTarget).toBe(true);
    expect(within.detail).not.toContain('baseline');
    const slower = factory.map((c) => ({ ...c, stages: { ...c.stages, DEVELOPMENT: c.stages.DEVELOPMENT + 0.5 } }));
    const regressed = plannerCycleReading(
      { ...after, developmentByOrigin: developmentByOrigin([...slower, ...other] as CycleRecord[]) },
      PLANNER_DEVELOPMENT_TARGET_MINUTES,
      { changeLandedAt: CHANGE_LANDED_AFTER_THE_FIXTURE },
    );
    expect(regressed.attribution).toBe('AFTER_CHANGE');
    expect(regressed.withinTarget).toBe(false);
  });

  it('would say over target, not within, if the Factory share regressed past 185 min', () => {
    const slower = factory.map((c) => ({ ...c, stages: { ...c.stages, DEVELOPMENT: c.stages.DEVELOPMENT + 0.5 } }));
    const regressed = { ...reading, developmentByOrigin: developmentByOrigin([...slower, ...other] as CycleRecord[]) };
    const planner = plannerCycleReading(regressed, PLANNER_DEVELOPMENT_TARGET_MINUTES);
    expect(planner.medianMinutes).toBe(200);
    expect(planner.withinTarget).toBe(false);
  });

  it('never reads an absent Factory sample as a pass', () => {
    const none = { ...reading, cycles: other as CycleRecord[], developmentByOrigin: developmentByOrigin(other) };
    const planner = plannerCycleReading(none, PLANNER_DEVELOPMENT_TARGET_MINUTES);
    expect(planner.state).toBe('NOT_MEASURED');
    expect(planner.withinTarget).toBeNull();
  });
});
