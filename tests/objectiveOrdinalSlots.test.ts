import { describe, expect, it } from 'vitest';
import { codeFindings, decideObjective, interpretObjective, parseStrategy } from '../server/services/goals/objectivePlan.ts';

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

describe('ordinal slot schedules', () => {
  it('reads a historical day strategy without certifying it against an ordinal cutoff', () => {
    const legacy = parseStrategy({
      ...base, timeDays: { low: 5, high: 5 },
      steps: [{ id: '1', action: 'Do the work', days: 5, dependsOn: [] }],
    }, sources, 'S1')!;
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
