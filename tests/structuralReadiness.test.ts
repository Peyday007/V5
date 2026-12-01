/**
 * The planning system's governing objective (owner correction 2026-12-01, objectives/programs/planning-system/release-02.md):
 * readiness is structural soundness by the complete rubric — the verdict level AND the end-to-end execution level — with
 * no percentage finish line, and its forecast is measured from Brain's own recorded evaluation history.
 */
import { describe, expect, it } from 'vitest';
import { PLANNING_GOAL, SUPERSEDED_READINESS, structuralClasses, structuralReadiness, type StructuralResult } from '../server/domain/planningCycle.ts';

const CRITICAL = new Set(['FALSE_EXECUTABLE', 'UNCERTAINTY_AS_FAVOURABLE']);
const ok = (id: string) => ({ id, hidden: false, failures: [], e2e: { pass: true, failures: [] } });
const bad = (id: string, e2e: string[], failures: string[] = []) => ({ id, hidden: id.startsWith('hidden:'), failures, e2e: { pass: false, failures: e2e } });
const run = (at: string, cases: StructuralResult['cases']): StructuralResult => ({ sha: `sha${at}`, ranAt: `2026-12-0${at}T00:00:00.000Z`, cases });

describe('the governing goal and what it supersedes', () => {
  it('states the owner\'s goal verbatim and keeps the superseded criteria as history only', () => {
    const r = structuralReadiness({ now: '2026-12-02T00:00:00.000Z', history: [run('1', [ok('a')])], repairs: [], critical: CRITICAL });
    expect(r.goal.text).toBe(PLANNING_GOAL);
    expect(r.goal.text.startsWith('Brain must reliably produce structurally sound, executable and defensible plans for unfamiliar objectives')).toBe(true);
    expect(r.goal.text.endsWith('continue until no known critical structural defect remains.')).toBe(true);
    expect(SUPERSEDED_READINESS).toEqual(expect.arrayContaining(['universal planner accuracy ≥ 0.90', 'financial-goal probability', 'Stripe or buyer-contact authorization']));
  });
});

describe('a case is structurally sound only when the complete rubric passes', () => {
  it('a verdict pass with an end-to-end failure is a structural failure, named by its class', () => {
    expect(structuralClasses(bad('fam-02', ['ESTIMATES_CONTRADICT']))).toEqual(['ESTIMATES_CONTRADICT']);
    // The verdict classes stand behind VERDICT_INCORRECT, so the mechanism is named, not the symptom.
    expect(structuralClasses(bad('ho-03', ['VERDICT_INCORRECT', 'ESTIMATES_CONTRADICT'], ['UNSUPPORTED_REACH']))).toEqual(['UNSUPPORTED_REACH', 'ESTIMATES_CONTRADICT']);
    expect(structuralClasses(ok('x'))).toEqual([]);
  });
  it('groups failing cases by mechanism, critical first, and counts unfamiliar cases apart', () => {
    const r = structuralReadiness({ now: '2026-12-02T00:00:00.000Z', history: [run('1', [ok('fam-01'), bad('fam-02', ['ESTIMATES_CONTRADICT']), bad('ho-03', ['ESTIMATES_CONTRADICT']), bad('hidden:x', ['VERDICT_INCORRECT'], ['FALSE_EXECUTABLE'])])], repairs: [], critical: CRITICAL });
    expect(r.baseline).toMatchObject({ cases: 4, sound: 1, criticalCases: 1 });
    expect(r.mechanisms[0]).toMatchObject({ mechanism: 'FALSE_EXECUTABLE', critical: true, cases: ['hidden:x'] });
    expect(r.mechanisms[1]).toMatchObject({ mechanism: 'ESTIMATES_CONTRADICT', cases: ['fam-02', 'ho-03'] });
  });
  it('is READY only when every evaluated case passes the complete rubric — no percentage stands in for it', () => {
    const nearly = structuralReadiness({ now: '2026-12-02T00:00:00.000Z', history: [run('1', [...Array.from({ length: 49 }, (_, i) => ok(`c${i}`)), bad('c49', ['STEP_UNSCHEDULED'])])], repairs: [], critical: CRITICAL });
    expect(nearly.forecast.status).not.toBe('READY');
    const all = structuralReadiness({ now: '2026-12-02T00:00:00.000Z', history: [run('1', [ok('a'), ok('b')])], repairs: [], critical: CRITICAL });
    expect(all.forecast).toMatchObject({ status: 'READY', kind: 'MEASURED' });
  });
});

describe('the timeline is measured from recorded results', () => {
  it('counts repairs, cases fixed per repair, regressions and intervals across consecutive results', () => {
    const history = [
      run('1', [bad('a', ['X']), bad('b', ['X']), bad('c', ['Y']), bad('d', ['Y']), ok('e')]),
      run('2', [ok('a'), ok('b'), bad('c', ['Y']), bad('d', ['Y']), ok('e')]),
      run('3', [ok('a'), ok('b'), ok('c'), bad('d', ['Y']), bad('e', ['Z'])]),
      run('4', [ok('a'), ok('b'), ok('c'), bad('d', ['Y']), ok('e')]),
    ];
    const r = structuralReadiness({ now: '2026-12-04T00:00:00.000Z', history, repairs: [], critical: CRITICAL });
    expect(r.throughput).toMatchObject({ results: 4, repairs: 3 });
    expect(r.throughput.fixedPerRepair).toBeCloseTo(4 / 3, 5);
    expect(r.throughput.regressionShare).toBeCloseTo(1 / 5, 5);
    expect(r.forecast.kind).toBe('FORECAST');
    // One failing case, 1.33 fixed per repair, repairs a day apart, a fifth of changes regressions: (1/1.33)/0.8 days at p50.
    expect(Date.parse(r.forecast.expected!) - Date.parse('2026-12-04T00:00:00.000Z')).toBeCloseTo(((1 / (4 / 3)) / 0.8) * 1440 * 60_000, -3);
  });
  it('with too few measured repairs the date is UNKNOWN, and the dependency says how it gets measured', () => {
    const r = structuralReadiness({ now: '2026-12-02T00:00:00.000Z', history: [run('1', [bad('a', ['X'])]), run('2', [ok('a'), bad('b', ['Y'])])], repairs: [{ id: 'exp_1', deficiency: 'ESTIMATES_CONTRADICT', state: 'EVALUATING', createdAt: '2026-12-01T00:00:00Z' }], critical: CRITICAL });
    expect(r.forecast).toMatchObject({ kind: 'UNKNOWN', expected: null });
    expect(r.forecast.dependency).toMatch(/repair-and-evaluation cycles/);
    expect(r.repairs).toHaveLength(1);
  });
});
