/**
 * RESEARCH:WASTED:"Brain direction to scout for a goal" — the failure class. A scouted direction the funnel advanced
 * is archived by `supersedeScouts` with a `superseded:` reason once the grounded routes its research informed are
 * filed. `outcomesOf` used to read every ARCHIVED advanced opening as WASTED, so every scout whose research produced
 * the goal's routes was recorded as research that changed no decision. A superseded scout is judged by its successors.
 */
import { describe, expect, it } from 'vitest';
import { advancedEndings, outcomesOf } from '../server/services/research/researchOperation.ts';
import { screeningPerformance } from '../server/domain/researchFunnel.ts';
import { routeRecordId, SUPERSEDED_PREFIX } from '../server/domain/routeOrigin.ts';
import type { FunnelPassRecord } from '../server/domain/researchMeter.ts';

const SCOUT = 'Brain direction to scout for a goal (a hypothesis to check before anything is priced; no published source yet)';
const GOAL = 'ws_goal1';

function pass(ids: string[]): FunnelPassRecord {
  return { at: '2026-12-01T00:00:00.000Z', cut: null, shape: {}, advanced: ids.map((id) => ({ id, question: 'q', decisionValue: 1, exploration: false })), deferred: [], rejected: [], ready: [], audit: [] };
}
function scout(id: string, archivedReason: string, goal = GOAL) {
  return { id, state: 'ARCHIVED', source: SCOUT, mechanism: null, createdAt: '2026-12-01T00:00:00.000Z', archivedReason, externalRecordId: routeRecordId(goal, id) };
}
function route(id: string, state: string, goal = GOAL) {
  return { id, state, source: 'Brain route', mechanism: null, createdAt: '2026-12-02T00:00:00.000Z', archivedReason: null, externalRecordId: routeRecordId(goal, id) };
}
const supersededReason = `${SUPERSEDED_PREFIX} its research informed the routes proposed next (A route)`;

describe('a scout superseded by the routes its research produced', () => {
  it('is USEFUL when a route of the same goal reached planning (it was WASTED before)', () => {
    const out = outcomesOf([pass(['s1'])], [scout('s1', supersededReason), route('r1', 'READY')], [], [], null);
    expect(out.find((o) => o.id === 's1')?.outcome).toBe('USEFUL');
    const perf = screeningPerformance(out);
    expect(perf.byMethod.find((m) => m.method === SCOUT)).toMatchObject({ useful: 1, wasted: 0 });
  });

  it('stays WASTED when every successor route ended', () => {
    const out = outcomesOf([pass(['s1'])], [scout('s1', supersededReason), route('r1', 'DECLINED'), route('r2', 'ARCHIVED')], [], [], null);
    expect(out[0]?.outcome).toBe('WASTED');
  });

  it('is PENDING while no successor is found or one is still open', () => {
    expect(outcomesOf([pass(['s1'])], [scout('s1', supersededReason)], [], [], null)[0]?.outcome).toBe('PENDING');
    expect(outcomesOf([pass(['s1'])], [scout('s1', supersededReason), route('r1', 'DISCOVERED')], [], [], null)[0]?.outcome).toBe('PENDING');
  });

  it('does not borrow another goal’s ready route', () => {
    expect(outcomesOf([pass(['s1'])], [scout('s1', supersededReason), route('r1', 'READY', 'ws_other')], [], [], null)[0]?.outcome).toBe('PENDING');
  });

  it('a scout archived for any other reason stays WASTED', () => {
    const out = outcomesOf([pass(['s1'])], [scout('s1', 'refuted: no buyer pays for this'), route('r1', 'READY')], [], [], null);
    expect(out[0]?.outcome).toBe('WASTED');
  });
});

/*
 * Reviewer finding F1: the recorded failure reasons read only "cop_… ended ARCHIVED", so a WASTED total could not say
 * how many were superseded scouts and how many were refuted or declined. The report now splits WASTED by the cause the
 * row records — the production 194 is read as that split, never assumed to be all supersession.
 */
describe('the WASTED total is split by the cause each row records', () => {
  it('counts superseded scouts apart from refuted and declined ones, and leaves the others WASTED', () => {
    const opps = [
      scout('s1', supersededReason), // successors: r1 READY -> USEFUL
      scout('s2', supersededReason, 'ws_goal2'), // every successor ended -> WASTED, superseded
      route('r2', 'DECLINED', 'ws_goal2'),
      scout('s3', 'refuted: no buyer pays for this'),
      scout('s4', 'refuted: price below cost'),
      { ...scout('s5', ''), state: 'DECLINED' },
      scout('s6', ''),
      route('r1', 'READY'),
    ];
    const outcomes = outcomesOf([pass(['s1', 's2', 's3', 's4', 's5', 's6'])], opps, [], [], null);
    const e = advancedEndings(outcomes, opps);
    expect(e.advanced).toBe(6);
    expect(e.superseded).toEqual({ total: 2, useful: 1, wasted: 1, pending: 0 });
    expect(e.wastedByCause).toEqual({ 'ARCHIVED: superseded:': 1, 'ARCHIVED: refuted:': 2, DECLINED: 1, 'ARCHIVED: no reason recorded': 1 });
    const total = Object.values(e.wastedByCause).reduce((a, b) => a + b, 0);
    expect(total).toBe(outcomes.filter((o) => o.outcome === 'WASTED').length);
    expect(e.wastedByMethod).toEqual([{ method: SCOUT, wasted: 5, supersededWasted: 1, byCause: e.wastedByCause }]);
  });

  it('a WASTED set with no superseded scout reports zero supersession rather than hiding the split', () => {
    const opps = [scout('s1', 'refuted: no buyer'), scout('s2', 'refuted: no buyer')];
    const e = advancedEndings(outcomesOf([pass(['s1', 's2'])], opps, [], [], null), opps);
    expect(e.superseded.total).toBe(0);
    expect(e.wastedByCause).toEqual({ 'ARCHIVED: refuted:': 2 });
  });
});
