/**
 * The planner's share of campaign cycle time (OPERATOR:RECURRING_OPERATIONAL_FAILURE:b0a030f31d243bc1).
 *
 * The recorded failure class: validatePlan took the model's `criticalPath` flag and every declared
 * edge verbatim, so the claim priority landed on whatever the model guessed rather than the longest
 * chain of implement-and-integrate rounds, and an edge already implied by two others was installed.
 */
import { describe, expect, it } from 'vitest';
import type { FactoryChangeRequest } from '../server/domain/factory.ts';
import { shapeSchedule, validatePlan, type UnitSpec } from '../server/services/factory/planner.ts';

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
