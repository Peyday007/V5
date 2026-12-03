/**
 * Coverage by construction (release 03 §4): the survey's responsibility map keeps every responsibility any run
 * stated; one a later run omits is carried and, unless it was last shown FULFILLED, handed back as an omission that
 * becomes an experiment. A system that failed to parse omitted nothing.
 */
import { describe, expect, it } from 'vitest';
import { reconcileMap } from '../bench/engineering/survey.ts';

const r = (system: string, responsibility: string, status: 'FULFILLED' | 'PARTIAL' | 'NOT_FULFILLED' | 'UNTESTED') => ({ system, responsibility, status, evidence: 'e', ownerPaths: [] });

describe('responsibility map', () => {
  it('a material responsibility a later run omits is carried and returned as omitted, never dropped', () => {
    const first = reconcileMap({}, [r('referee', 'A missing verdict blocks DONE', 'PARTIAL'), r('referee', 'Verdicts are append-only', 'FULFILLED')], new Set(['referee']), new Date('2026-12-03T00:00:00Z'));
    expect(Object.keys(first.map)).toHaveLength(2);
    expect(first.omitted).toEqual([]);
    const second = reconcileMap(first.map, [], new Set(['referee']), new Date('2026-12-03T03:00:00Z'));
    expect(Object.keys(second.map)).toHaveLength(2);
    expect(second.omitted.map((e) => e.responsibility)).toEqual(['A missing verdict blocks DONE']);
    expect(second.omitted[0]!.missedRuns).toBe(1);
    expect(second.omitted[0]!.firstSeen).toBe('2026-12-03T00:00:00.000Z');
  });
  it('a system this run did not understand omitted nothing', () => {
    const first = reconcileMap({}, [r('planning', 'Plans are re-assessed when evidence arrives', 'NOT_FULFILLED')], new Set(['planning']));
    const second = reconcileMap(first.map, [], new Set());
    expect(second.omitted).toEqual([]);
    expect(Object.values(second.map)[0]!.missedRuns).toBe(0);
  });
  it('a restated responsibility updates its row and resets the miss count', () => {
    const a = reconcileMap({}, [r('coordinator', 'Open problems stay visible', 'UNTESTED')], new Set(['coordinator']));
    const b = reconcileMap(a.map, [], new Set(['coordinator']));
    const c = reconcileMap(b.map, [r('coordinator', 'Open problems stay visible', 'FULFILLED')], new Set(['coordinator']));
    const row = Object.values(c.map)[0]!;
    expect(row.status).toBe('FULFILLED');
    expect(row.missedRuns).toBe(0);
    expect(c.omitted).toEqual([]);
  });
});
