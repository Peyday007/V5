/**
 * The planner's share of campaign cycle time (OPERATOR:RECURRING_OPERATIONAL_FAILURE:b0a030f31d243bc1).
 *
 * The recorded failure, verbatim: "ROOT_CAUSE_CONFIRMED for dfx_3c36a2378748, Factory idle", with
 * development cycle time 335min against a 185min target. Factory idle is free lanes beside a
 * campaign that is not finished. The planner's part in it: the claim order (`orderCandidates`,
 * critical path first) read the model's `criticalPath` flag verbatim, so lanes went to side units
 * the model guessed were critical while the head of the longest chain waited. Every later round of
 * that chain then ran alone with the other lanes idle, and the campaign took more rounds than its
 * graph needs. The first block below drives the real claim order over a fixed number of lanes and
 * measures exactly that — rounds (cycle time) and idle lane-rounds — before and after validatePlan.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FactoryChangeRequest } from '../server/domain/factory.ts';
import { installPlan, shapeSchedule, validatePlan, type UnitSpec } from '../server/services/factory/planner.ts';
import { orderCandidates, type SchedulableUnit } from '../server/services/factory/scheduler.ts';
import { freshProject, teardown, type TestProject } from './helpers.ts';
import { ensureCampaign } from '../server/repos/factory.ts';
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

describe('Factory idle: lanes beside an unfinished campaign, and the cycle time it costs', () => {
  // A four-round chain aaa -> bbb -> ccc -> ddd, and two one-round side units the model called critical.
  const proposal = () => [
    unit('aaa', []),
    unit('bbb', ['aaa']),
    unit('ccc', ['bbb']),
    unit('ddd', ['ccc']),
    unit('side1', [], true),
    unit('side2', [], true),
  ];

  it('reproduces the recorded failure when the model\'s flags are taken verbatim', () => {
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
