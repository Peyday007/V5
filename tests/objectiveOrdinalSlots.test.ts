import { describe, expect, it } from 'vitest';
import { codeFindings, decideObjective, generatePrompt, interpretObjective, parseStrategy, revisePrompt } from '../server/services/goals/objectivePlan.ts';

const interpretation = interpretObjective({
  title: 'Move the canisters',
  intent: 'Produce an executable plan for relocating eight fictional film canisters from a staging area to a sealed cabinet by the end of slot 5.',
  outcome: null,
  dueAt: null,
}, new Date('2026-12-08T00:00:00Z'));
const sources = new Set(['fixture:fact']);
const base = {
  name: 'A proposed schedule', mechanism: 'Use consecutive stages', costUsd: { low: 0, high: 0 },
  assumptions: [{ statement: 'A case fact', basis: 'EVIDENCE', source: 'fixture:fact' }],
  killCriteria: ['Stop if the test fails'],
};
const at = (id: string, startSlot: number, endSlot: number, dependsOn: string[] = []) =>
  ({ id, action: 'Do the scheduled work', startSlot, endSlot, dependsOn });

describe('ordinal slot schedules', () => {
  it('preserves slot units and verifies an inclusive completion boundary', () => {
    expect(interpretation.constraints).toContainEqual(expect.objectContaining({ kind: 'DEADLINE', unit: 'slots', value: 5 }));
    const raw = { ...base, timeDays: null, steps: [at('a', 1, 2), at('b', 3, 5, ['a'])] };
    expect(parseStrategy(raw, sources, 'S1')).toBeNull();
    const plan = parseStrategy(raw, sources, 'S1', true)!;
    expect(plan.timeDays).toBeNull();
    expect(plan.steps.map((step) => step.days)).toEqual([null, null]);
    expect(codeFindings(plan, interpretation)).toEqual([]);
    expect(generatePrompt(interpretation, [], [], 4)).toContain('"startSlot":<integer>,"endSlot":<integer>');
    expect(revisePrompt(interpretation, [], [{ strategy: plan, findings: [] }])).toContain('"timeDays":null');
    const late = parseStrategy({ ...raw, steps: [at('a', 1, 2), at('b', 3, 6, ['a'])] }, sources, 'S1', true)!;
    expect(codeFindings(late, interpretation)).toContainEqual(expect.objectContaining({
      kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', constraint: 'deadline_ordinal_slots',
    }));
    const overlapping = parseStrategy({ ...raw, steps: [at('a', 1, 2), at('b', 2, 5, ['a'])] }, sources, 'S1', true)!;
    expect(codeFindings(overlapping, interpretation)).toContainEqual(expect.objectContaining({
      kind: 'MISSING_DEPENDENCY', severity: 'CRITICAL',
    }));
    expect(parseStrategy({ ...raw, steps: [at('a', 1, 1.5)] }, sources, 'S1', true)).toBeNull();
    expect(parseStrategy({ ...raw, steps: [at('a', 2, 1)] }, sources, 'S1', true)).toBeNull();
    expect(parseStrategy({ ...raw, steps: [{ ...at('a', 1, 1), days: 1 }] }, sources, 'S1', true)).toBeNull();
  });

  it('reads a historical day strategy without certifying it against an ordinal cutoff', () => {
    const legacy = parseStrategy({
      ...base, timeDays: { low: 5, high: 5 },
      steps: [{ id: '1', action: 'Do the work', days: 5, dependsOn: [] }],
    }, sources, 'S1', true)!;
    expect(legacy.timeDays).toEqual({ low: 5, high: 5 });
    const findings = codeFindings(legacy, interpretation);
    expect(findings).toContainEqual(expect.objectContaining({
      kind: 'INFEASIBLE_TIMING', constraint: null, severity: 'CRITICAL', unknown: true,
    }));
    expect(decideObjective(interpretation, [{
      strategy: legacy, original: null, status: 'REJECTED', findings, rejectedBecause: [],
    }]).verdict).toBe('NEEDS_EVIDENCE');
  });
});
