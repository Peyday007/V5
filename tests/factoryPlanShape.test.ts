/**
 * A plan is checked for whether it can run in parallel, and told when it cannot.
 *
 * The recorded failure class: the Development stage dominated cycle time because
 * an architect's plan was a pure dependency chain (or one unit owned most of the
 * change), and `validatePlan` accepted it silently. The shape is advisory — it
 * never refuses a plan that was otherwise valid.
 */
import { describe, expect, it } from 'vitest';
import { validatePlan, type UnitSpec } from '../server/services/factory/planner.ts';
import type { FactoryChangeRequest } from '../server/domain/factory.ts';

const changeRequest = {
  repository: 'local/plan-shape-subject',
  objective: 'Change several independent modules and prove each with its own test.',
  verificationCommands: ['npm test', 'npm run typecheck'],
  mutationScope: ['src/**', 'lib/**', 'docs/**', 'scripts/**', 'tests/**'],
  acceptanceConditions: [{ id: 'A01', statement: 'done', verification: 'npm test', mandatory: true }],
} as unknown as FactoryChangeRequest;

function unit(overrides: Partial<UnitSpec> & { key: string; ownedPaths: string[] }): Record<string, unknown> {
  return {
    kind: 'IMPLEMENTATION',
    title: overrides.key,
    objective: `Do the part of the change that ${overrides.key} is responsible for, completely.`,
    acceptance: [`${overrides.key} is done`],
    requiredContext: [],
    verification: ['npm test'],
    expectedArtifact: 'a commit',
    risk: 'LOW',
    criticalPath: false,
    modelClass: 'FAST',
    dependsOn: [],
    serves: ['A01'],
    ...overrides,
  };
}

describe('validatePlan reports the plan shape', () => {
  it('a 4-unit pure chain stays valid but is measured as serial and warned about', () => {
    const validation = validatePlan(
      {
        units: [
          unit({ key: 'unit-a', ownedPaths: ['src/a.ts'] }),
          unit({ key: 'unit-b', ownedPaths: ['src/b.ts'], dependsOn: ['unit-a'] }),
          unit({ key: 'unit-c', ownedPaths: ['src/c.ts'], dependsOn: ['unit-b'] }),
          unit({ key: 'unit-d', ownedPaths: ['src/d.ts'], dependsOn: ['unit-c'] }),
        ],
      },
      changeRequest,
    );
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);
    expect(validation.shape).toEqual({ units: 4, depth: 4, width: 1, oversizedUnits: [] });
    const serial = validation.warnings.filter((w) => w.startsWith('Serial chain:'));
    expect(serial).toHaveLength(1);
    expect(serial[0]).toContain('unit-a -> unit-b -> unit-c -> unit-d');
  });

  it('an independent plan has depth 1, width equal to its units, and no serial warning', () => {
    const validation = validatePlan(
      {
        units: ['a', 'b', 'c', 'd'].map((x) => unit({ key: `unit-${x}`, ownedPaths: [`src/${x}.ts`] })),
      },
      changeRequest,
    );
    expect(validation.ok).toBe(true);
    expect(validation.shape).toEqual({ units: 4, depth: 1, width: 4, oversizedUnits: [] });
    expect(validation.warnings.some((w) => w.startsWith('Serial chain:'))).toBe(false);
  });

  it('a 2-unit chain is not called serial', () => {
    const validation = validatePlan(
      {
        units: [
          unit({ key: 'unit-a', ownedPaths: ['src/a.ts'] }),
          unit({ key: 'unit-b', ownedPaths: ['src/b.ts'], dependsOn: ['unit-a'] }),
        ],
      },
      changeRequest,
    );
    expect(validation.shape.depth).toBe(2);
    expect(validation.warnings.some((w) => w.startsWith('Serial chain:'))).toBe(false);
  });

  it('names a unit that owns too many paths or too many top-level directories, without refusing', () => {
    const validation = validatePlan(
      {
        units: [
          unit({
            key: 'too-many-paths',
            ownedPaths: ['src/1.ts', 'src/2.ts', 'src/3.ts', 'src/4.ts', 'src/5.ts', 'src/6.ts', 'src/7.ts'],
          }),
          unit({
            key: 'too-many-dirs',
            ownedPaths: ['lib/x.ts', 'docs/x.md', 'scripts/x.mjs', 'tests/x.test.ts'],
          }),
          unit({ key: 'just-right', ownedPaths: ['lib/y.ts', 'docs/y.md', 'scripts/y.mjs'] }),
        ],
      },
      changeRequest,
    );
    expect(validation.ok).toBe(true);
    expect(validation.shape.oversizedUnits).toEqual(['too-many-paths', 'too-many-dirs']);
    const oversized = validation.warnings.filter((w) => w.startsWith('Oversized unit:'));
    expect(oversized).toHaveLength(2);
    expect(oversized[0]).toContain('too-many-paths');
    expect(oversized[1]).toContain('too-many-dirs');
  });

  it('every early refusal still carries a shape', () => {
    for (const proposed of [null, { units: 'no' }, { units: [] }]) {
      const validation = validatePlan(proposed, changeRequest);
      expect(validation.ok).toBe(false);
      expect(validation.shape).toEqual({ units: 0, depth: 0, width: 0, oversizedUnits: [] });
    }
  });
});
