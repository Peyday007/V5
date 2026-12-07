/**
 * The planner's share of campaign cycle time (OPERATOR:RECURRING_OPERATIONAL_FAILURE:b0a030f31d243bc1).
 *
 * The recorded failure class: validatePlan took the model's `criticalPath` flag and every declared
 * edge verbatim, so the claim priority landed on whatever the model guessed rather than the longest
 * chain of implement-and-integrate rounds, and an edge already implied by two others was installed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FactoryChangeRequest } from '../server/domain/factory.ts';
import { installPlan, shapeSchedule, validatePlan, type UnitSpec } from '../server/services/factory/planner.ts';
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

  it('removes a transitively redundant edge without changing what waits for what', () => {
    const proposed = [unit('aaa', []), unit('bbb', ['aaa']), unit('ccc', ['bbb', 'aaa'])];
    const before = reachability(proposed as unknown as UnitSpec[]);
    const validation = validatePlan({ units: proposed }, changeRequest);
    expect(validation.ok).toBe(true);
    const ccc = validation.units.find((u) => u.key === 'ccc')!;
    expect(ccc.dependsOn).toEqual(['bbb']);
    expect(reachability(validation.units)).toEqual(before);
    expect(validation.warnings.join('\n')).toMatch(/ccc -> aaa/);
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
  it('carries every dropped edge and every critical-path mark it added as a rewrite on the unit it changed', () => {
    // ccc -> aaa is implied by ccc -> bbb -> aaa; aaa and bbb were not flagged, ccc was.
    const validation = validatePlan(
      { units: [unit('aaa', []), unit('bbb', ['aaa']), unit('ccc', ['bbb', 'aaa'], true)] },
      changeRequest,
    );
    expect(validation.ok).toBe(true);
    const scheduled = validation.units.flatMap((u) => u.scheduleRewrites ?? []);
    expect(scheduled.map((r) => [r.action, r.from, r.to])).toEqual([
      ['MARK_CRITICAL_PATH', 'aaa', 'aaa'],
      ['MARK_CRITICAL_PATH', 'bbb', 'bbb'],
      ['DROP_REDUNDANT_EDGE', 'ccc', 'aaa'],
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
        ['DROP_REDUNDANT_EDGE', 'ccc', 'aaa'],
        ['MARK_CRITICAL_PATH', 'ccc', 'ccc'],
      ]);
    });
  });
});
