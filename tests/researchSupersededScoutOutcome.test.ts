/**
 * RESEARCH:WASTED:"Brain direction to scout for a goal" — a scouted direction the goal's grounded routes replaced is
 * archived with `SUPERSEDED_PREFIX` (goals/routeProposal.ts supersedeScouts): its research informed those routes. The
 * funnel's outcome measurement read every ARCHIVED advanced opening as WASTED, so every scout whose research worked was
 * recorded as research that changed no decision. Its outcome is its successors'.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { advancedOutcome, FUNNEL_READY_STATES, screeningPerformance, type OutcomeOpening } from '../server/domain/researchFunnel.ts';
import { outcomesOf } from '../server/services/research/researchOperation.ts';
import { routeRecordId, SUPERSEDED_PREFIX } from '../server/domain/routeOrigin.ts';

const SCOUT_METHOD = 'Brain direction to scout for a goal (a hypothesis to check before anything is priced; no published source yet)';
const GOAL = 'ws_goal1';

const scout = (over: Partial<OutcomeOpening> = {}): OutcomeOpening & { source: string; mechanism: string | null } => ({
  id: 'cop_scout',
  state: 'ARCHIVED',
  archivedReason: `${SUPERSEDED_PREFIX} its research informed the routes proposed next (Route A)`,
  externalRecordId: routeRecordId(GOAL, 'scout-a'),
  createdAt: '2026-12-01T00:00:00.000Z',
  source: SCOUT_METHOD,
  mechanism: null,
  ...over,
});
const route = (id: string, state: string, over: Partial<OutcomeOpening> = {}) => ({
  id,
  state,
  archivedReason: null,
  externalRecordId: routeRecordId(GOAL, id),
  createdAt: '2026-12-02T00:00:00.000Z',
  source: 'Brain route for a goal',
  mechanism: null,
  ...over,
});

describe('a superseded scouted direction is judged by the routes its research informed', () => {
  it('reproduces the recorded class: superseded scout whose route reached planning is USEFUL, not WASTED', () => {
    const opps = [scout(), route('cop_route_a', 'READY')];
    const passes = [{ at: '2026-12-01T01:00:00.000Z', cut: null, shape: {}, advanced: [{ id: 'cop_scout', question: 'q', decisionValue: 1, exploration: false }], deferred: [], rejected: [], ready: [], audit: [] }];
    const outcomes = outcomesOf(passes as never, opps, [], [], null);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.outcome).toBe('USEFUL');
    expect(outcomes[0]!.method).toBe(SCOUT_METHOD);
    expect(screeningPerformance(outcomes).byMethod.find((m) => m.method === SCOUT_METHOD)!.wasted).toBe(0);
  });

  it('is WASTED when every successor route ended refuted', () => {
    expect(advancedOutcome(scout(), [scout(), route('cop_r1', 'DECLINED'), route('cop_r2', 'ARCHIVED', { archivedReason: 'no buyer pays' })])).toBe('WASTED');
  });

  it('is PENDING while any successor is still worked, or none is visible', () => {
    expect(advancedOutcome(scout(), [scout(), route('cop_r1', 'DECLINED'), route('cop_r2', 'EVIDENCE_CARD')])).toBe('PENDING');
    expect(advancedOutcome(scout(), [scout()])).toBe('PENDING');
  });

  it('ignores routes of another goal and routes filed before the scout', () => {
    const other = route('cop_other', 'READY', { externalRecordId: routeRecordId('ws_goal2', 'x') });
    const earlier = route('cop_old', 'READY', { createdAt: '2026-11-01T00:00:00.000Z' });
    expect(advancedOutcome(scout(), [scout(), other, earlier])).toBe('PENDING');
  });

  it('keeps a genuine end WASTED: archived for another reason, or declined', () => {
    const ready = route('cop_r', 'READY');
    expect(advancedOutcome(scout({ archivedReason: 'exhausted: no payer found' }), [ready])).toBe('WASTED');
    expect(advancedOutcome(scout({ archivedReason: null }), [ready])).toBe('WASTED');
    expect(advancedOutcome(scout({ state: 'DECLINED', archivedReason: null }), [ready])).toBe('WASTED');
  });

  it('reads a ready opening as USEFUL and a live one as PENDING', () => {
    expect(advancedOutcome(scout({ state: 'EXECUTING' }), [])).toBe('USEFUL');
    expect(advancedOutcome(scout({ state: 'DISCOVERED' }), [])).toBe('PENDING');
    expect(advancedOutcome(undefined, [])).toBe('PENDING');
  });
});

describe('the research operation reads the funnel\'s one classification', () => {
  const src = readFileSync(new URL('../server/services/research/researchOperation.ts', import.meta.url), 'utf8');

  it('holds no local copy of the ready or ended state sets', () => {
    // A literal set of ready-family or ended states beside advancedOutcome is a second reading that can diverge.
    expect(src).not.toMatch(/new Set\(\[\s*'READY',\s*'EXECUTING'/);
    expect(src).not.toMatch(/new Set\(\[\s*'ARCHIVED',\s*'DECLINED'/);
  });

  it('judges an audited opening ready by the same states advancedOutcome counts as USEFUL', () => {
    const at = '2026-12-02T00:00:00.000Z';
    for (const state of FUNNEL_READY_STATES) {
      const opp = { id: 'cop_a', state, source: 'S', mechanism: null };
      const [o] = outcomesOf([{ at, advanced: [], ready: [], audit: ['cop_a'], deferred: [], rejected: [] } as never], [opp], [], [], null);
      expect(o?.outcome).toBe('MISSED');
      expect(advancedOutcome(opp, [opp])).toBe('USEFUL');
    }
  });
});
