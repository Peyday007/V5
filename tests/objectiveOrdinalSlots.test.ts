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

  it('checks the observatory timing in numbered slots and still checks older day-shaped schedules', () => {
    const objective = interpretObjective({
      title: 'Transfer observatory plate packets',
      intent: 'Produce an executable plan for a fictional observatory to transfer four checked plate packets into its sealed cabinet by the end of slot 6. ' +
        'The deadline includes the instant at which slot 6 ends. Each slot is 3 hours.',
      outcome: null,
      dueAt: null,
    }, new Date('2026-12-09T00:42:35Z'));
    expect(objective.constraints).toContainEqual(expect.objectContaining({
      id: 'deadline_slots', unit: 'days', value: 0.75, slotCount: 6,
    }));
    const ordinal = (finish: number) => parseStrategy({
      ...base, timeDays: null, steps: [at('a', 1, 2), at('b', 3, finish, ['a'])],
    }, sources, 'S1', true)!;
    const feasible = ordinal(6);
    expect(generatePrompt(objective, [], [], 4)).toContain('"startSlot":<integer>,"endSlot":<integer>');
    expect(revisePrompt(objective, [], [{ strategy: feasible, findings: [] }])).toContain('"timeDays":null');
    const revision = revisePrompt(objective, [], [{ strategy: feasible, findings: [] }], ['S1']);
    expect(revision).toContain('{"strategies":[{"key":"<the same key>","name":');
    expect(revision).toContain('"startSlot":<integer>,"endSlot":<integer>');
    expect(revision).toContain('No parseable revision for key S1 in the preceding round');
    expect(revision).not.toContain('Use fractional days for each step');
    expect(codeFindings(feasible, objective)).toEqual([]);
    expect(codeFindings(ordinal(7), objective)).toContainEqual(expect.objectContaining({
      kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', constraint: 'deadline_slots',
    }));

    // Production 48201482527 recorded the actual rejected values as 3 or 5 days, not 3 or 5 slots.
    const calendar = (days: number) => parseStrategy({
      ...base, timeDays: { low: days, high: days }, steps: [{ id: 'a', action: 'Work', dependsOn: [], days }],
    }, sources, 'S1')!;
    for (const days of [3, 5]) {
      expect(codeFindings(calendar(days), objective)).toContainEqual(expect.objectContaining({
        kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', constraint: 'deadline_slots',
        detail: `its fastest time, ${days} days, exceeds the stated deadline (done by the end of slot 6 (0.75 days of stated slots))`,
      }));
    }
    expect(codeFindings(calendar(0.75), objective)).toEqual([]);
    const calendarGoal = interpretObjective({
      title: 'Move the collection',
      intent: 'Produce a plan to relocate the collection within 6 days.',
      outcome: null,
      dueAt: null,
    }, new Date('2026-12-09T00:42:35Z'));
    expect(generatePrompt(calendarGoal, [], [], 4)).not.toContain('"startSlot":<integer>');
    expect(codeFindings(feasible, calendarGoal)).toContainEqual(expect.objectContaining({
      kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', unknown: true, constraint: null,
    }));
  });

  it('keeps strict slot deadlines exclusive in both elapsed and ordinal schedules', () => {
    const deadline = (cutoff: 'by' | 'before', slotLength = '') => interpretObjective({
      title: 'Move the collection',
      intent: `Produce a plan for moving the collection ${cutoff} the end of slot 6. ${slotLength}`,
      outcome: null,
      dueAt: null,
    });
    const strict = deadline('before', 'Each slot is one hour.');
    const inclusive = deadline('by', 'Each slot is one hour.');
    const window = 6 / 24;
    const timing = expect.objectContaining({ kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL' });
    expect(strict.constraints).toContainEqual(expect.objectContaining({
      id: 'deadline_slots', statement: 'done before the end of slot 6 (0.25 days of stated slots)',
      value: window, unit: 'days', exclusive: true,
    }));
    expect(strict.constraints.find((item) => item.id === 'deadline_slots')).not.toHaveProperty('slotCount');
    const calendar = (days: number) => parseStrategy({
      ...base, timeDays: { low: days, high: days }, steps: [{ id: 'a', action: 'Move the collection', dependsOn: [], days }],
    }, sources, 'S1')!;
    expect(codeFindings(calendar(window - 1 / 86_400), strict)).not.toContainEqual(timing);
    expect(codeFindings(calendar(window), strict)).toContainEqual(timing);
    expect(codeFindings(calendar(window + 1 / 86_400), strict)).toContainEqual(timing);
    expect(codeFindings(calendar(window), inclusive)).not.toContainEqual(timing);

    const claimed = window - 1 / 86_400;
    const chain = parseStrategy({
      ...base, timeDays: { low: claimed, high: claimed },
      steps: Array.from({ length: 6 }, (_, index) => ({
        id: String(index + 1), action: 'Do the next full-slot operation', dependsOn: index ? [String(index)] : [], days: 1 / 24,
      })),
    }, sources, 'S1')!;
    expect(codeFindings(chain, strict)).toContainEqual(expect.objectContaining({
      kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', detail: expect.stringContaining('required dependency chain'),
    }));
    expect(codeFindings(chain, inclusive)).not.toContainEqual(timing);

    const ordinal = (finish: number) => parseStrategy({
      ...base, timeDays: null, steps: [at('a', 1, finish)],
    }, sources, 'S1', true)!;
    for (const slotLength of ['', 'Each slot is one hour. Each slot is 30 minutes.']) {
      const ordinalStrict = deadline('before', slotLength);
      expect(ordinalStrict.constraints).toContainEqual(expect.objectContaining({
        id: 'deadline_ordinal_slots', statement: 'done before the end of slot 6', value: 6, unit: 'slots', exclusive: true,
      }));
      expect(codeFindings(ordinal(5), ordinalStrict)).not.toContainEqual(timing);
      expect(codeFindings(ordinal(6), ordinalStrict)).toContainEqual(timing);
      expect(codeFindings(ordinal(7), ordinalStrict)).toContainEqual(timing);
      expect(codeFindings(ordinal(6), deadline('by', slotLength))).not.toContainEqual(timing);
    }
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

  it('does not infer durations or remove missing dependency findings when checking a calendar path', () => {
    const objective = interpretObjective({
      title: 'Move the collection',
      intent: 'Produce a plan to relocate the collection within one day.',
      outcome: null,
      dueAt: null,
    });
    const calendar = (dependency: string) => parseStrategy({
      ...base,
      timeDays: { low: 0.5, high: 0.5 },
      steps: [
        { id: 'a', action: 'Prepare the collection', days: 0.5, dependsOn: [] },
        { id: 'b', action: 'Move the collection', days: 'unknown', dependsOn: [dependency] },
      ],
    }, sources, 'S1')!;
    expect(calendar('a').steps[1]?.days).toBeNull();
    expect(codeFindings(calendar('a'), objective)).toEqual([]);
    expect(codeFindings(calendar('missing'), objective)).toEqual([
      expect.objectContaining({ kind: 'MISSING_DEPENDENCY', severity: 'CRITICAL', by: 'CODE' }),
    ]);
  });

  it('allows the inclusive elapsed cutoff when accumulated fractional days round above it', () => {
    const objective = interpretObjective({
      title: 'Move the collection',
      intent: 'Produce a plan for moving the collection by the end of slot 3. Each slot is 2.4 hours.',
      outcome: null,
      dueAt: null,
    });
    const duration = objective.constraints.find((c) => c.id === 'deadline_slots')!.value!;
    expect(0.1 + 0.1 + 0.1).toBeGreaterThan(duration);
    const calendar = parseStrategy({
      ...base,
      timeDays: { low: duration, high: duration },
      steps: [
        { id: 'a', action: 'Prepare the collection', days: 0.1, dependsOn: [] },
        { id: 'b', action: 'Move the collection', days: 0.1, dependsOn: ['a'] },
        { id: 'c', action: 'Lock the display', days: 0.1, dependsOn: ['b'] },
      ],
    }, sources, 'S1', true)!;
    expect(codeFindings(calendar, objective)).toEqual([]);
  });
});
