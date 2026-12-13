/**
 * RESEARCH:WASTED:"Brain direction to scout for a goal" — the failure class. A scouted direction the funnel advanced
 * is archived by `supersedeScouts` with a `superseded:` reason once the grounded routes its research informed are
 * filed. `outcomesOf` used to read every ARCHIVED advanced opening as WASTED, so every scout whose research produced
 * the goal's routes was recorded as research that changed no decision. A superseded scout is judged by its successors.
 */
import { describe, expect, it } from 'vitest';
import { outcomesOf } from '../server/services/research/researchOperation.ts';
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
