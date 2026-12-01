/**
 * Independent units the graph and the fleet can both hold start together.
 *
 * OPERATOR:RECURRING_OPERATIONAL_FAILURE:591a21ff74213595 — "Development stage
 * dominates cycle time": a wide plan started at INITIAL_LANE_TARGET and the
 * tuner added one lane per tick, so six independent units on six free slots
 * took four ticks to all reach a worker. These pin the replacement: with
 * nothing measured, the target opens to the independent demand in one
 * decision, and every lowering reason still wins over growth.
 */
import { describe, expect, it } from 'vitest';
import {
  INITIAL_LANE_TARGET,
  MAX_LANE_TARGET,
  decide,
  independentDemand,
  tuneLaneTarget,
  type SchedulableUnit,
  type SchedulerEvidence,
} from '../server/services/factory/scheduler.ts';
import type { WorkerSlot } from '../server/services/factory/registry.ts';

const AT = '2026-11-30T00:00:00.000Z';

const evidence: SchedulerEvidence = {
  firstPassSuccessRate: null,
  overlapRefusals: 0,
  rateLimitedSessions: 0,
  maxObservedConcurrency: 0,
  mergedUnits: 0,
  failedUnits: 0,
};

function slot(over: Partial<WorkerSlot> = {}): WorkerSlot {
  return {
    workerId: 'w1',
    name: 'w1',
    kind: 'LOCAL_CLI',
    accountRef: 'a1',
    model: 'opus',
    modelClass: 'STRONGEST',
    capabilities: ['IMPLEMENT'],
    freeSlots: 1,
    running: 0,
    availability: 'AVAILABLE',
    rateLimitedUntil: null,
    ...over,
  };
}

function unit(key: string, ownedPaths: string[]): SchedulableUnit {
  return {
    id: key,
    unitKey: key,
    kind: 'IMPLEMENTATION',
    role: 'IMPLEMENTER',
    modelClass: 'STRONGEST',
    ownedPaths,
    criticalPath: false,
    downstreamCount: 0,
    priority: 5,
    risk: 'HIGH',
    attempt: 0,
    maxAttempts: 4,
  };
}

const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((key) => unit(key, [`src/${key}/**`]));
const sixSlots = ['w1', 'w2', 'w3'].map((id) => slot({ workerId: id, name: id, freeSlots: 2 }));

describe('lane growth with nothing measured', () => {
  it('opens to the independent demand in a single call', () => {
    const tuned = tuneLaneTarget(INITIAL_LANE_TARGET, evidence, 6, 6);
    expect(tuned.target).toBe(6);
    expect(tuned.reason).toMatch(/at once/);
  });

  it('assigns six independent units on six free slots in one decision', () => {
    const decision = decide({
      at: AT,
      campaignId: 'c1',
      laneTarget: INITIAL_LANE_TARGET,
      candidates: six,
      live: [],
      slots: sixSlots,
      evidence,
      implementedBy: {},
    });
    expect(decision.laneTarget).toBe(6);
    expect(decision.assignments.map((a) => a.unitId).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(decision.refusals.filter((r) => /lane target/.test(r.reason))).toEqual([]);
  });

  it('never exceeds the ceiling, and never the free slots', () => {
    expect(tuneLaneTarget(3, evidence, 40, 40).target).toBe(MAX_LANE_TARGET);
    expect(tuneLaneTarget(3, evidence, 8, 5).target).toBe(5);
  });

  it('keeps one lane per tick once a first-pass rate is measured', () => {
    const tuned = tuneLaneTarget(3, { ...evidence, firstPassSuccessRate: 0.9, mergedUnits: 5 }, 6, 6);
    expect(tuned.target).toBe(4);
  });
});

describe('every lowering reason still wins over growth', () => {
  it('a provider refusal lowers by one', () => {
    const tuned = tuneLaneTarget(4, { ...evidence, rateLimitedSessions: 1 }, 8, 8);
    expect(tuned.target).toBe(3);
    expect(tuned.reason).toMatch(/provider refusal/);
  });

  it('overlap contention lowers by one', () => {
    const tuned = tuneLaneTarget(4, { ...evidence, overlapRefusals: 5, mergedUnits: 1 }, 8, 8);
    expect(tuned.target).toBe(3);
    expect(tuned.reason).toMatch(/overlapping ownership/);
  });

  it('low first-pass success lowers by one', () => {
    const tuned = tuneLaneTarget(4, { ...evidence, firstPassSuccessRate: 0.2, mergedUnits: 4 }, 8, 8);
    expect(tuned.target).toBe(3);
    expect(tuned.reason).toMatch(/first-pass success/);
  });

  it('overlapping units are still serialised, however wide the target', () => {
    const decision = decide({
      at: AT,
      campaignId: 'c1',
      laneTarget: INITIAL_LANE_TARGET,
      candidates: [unit('a', ['src/shared/**']), unit('b', ['src/shared/thing.ts']), unit('c', ['src/c/**'])],
      live: [],
      slots: sixSlots,
      evidence,
      implementedBy: {},
    });
    expect(decision.assignments.map((a) => a.unitId).sort()).toEqual(['a', 'c']);
    expect(decision.refusals.find((r) => r.unitId === 'b')?.reason).toMatch(/overlaps/);
  });
});

describe('demand is the independent work, not every queued unit', () => {
  const shared = ['s1', 's2', 's3', 's4', 's5'].map((key) => unit(key, ['src/shared/**']));
  const independent = ['x', 'y', 'z'].map((key) => unit(key, [`src/${key}/**`]));

  it('counts overlapping candidates once, and none that overlap a running lane', () => {
    expect(independentDemand([...shared, ...independent], [])).toBe(4);
    expect(
      independentDemand([...shared, ...independent], [{ unitId: 'r', workerId: 'w1', ownedPaths: ['src/shared/x.ts'] }]),
    ).toBe(3);
    expect(independentDemand([{ ...independent[0]!, attempt: 4, maxAttempts: 4 }], [])).toBe(0);
  });

  it('does not open lanes for overlapping units the graph could never fill', () => {
    const decision = decide({
      at: AT,
      campaignId: 'c1',
      laneTarget: INITIAL_LANE_TARGET,
      candidates: [...shared, ...independent],
      live: [],
      slots: sixSlots,
      evidence,
      implementedBy: {},
    });
    expect(decision.laneTarget).toBe(4);
    expect(decision.laneTargetReason).toMatch(/^4 independent unit\(s\)/);
    expect(decision.assignments).toHaveLength(4);
    expect(decision.refusals.filter((r) => /lane target/.test(r.reason))).toEqual([]);
  });
});
