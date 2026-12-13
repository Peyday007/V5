/**
 * Independent units the graph and the fleet can both hold start together.
 *
 * OPERATOR:RECURRING_OPERATIONAL_FAILURE:591a21ff74213595 — "Development stage
 * dominates cycle time": a wide plan started at INITIAL_LANE_TARGET and the
 * tuner added one lane per tick, so six independent units on six free slots
 * left the second wave queued behind the first for a whole unit duration. These pin the replacement: with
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

/*
 * A03 in minutes, not ticks.
 *
 * A deterministic clock drives the real `decide()` tick after tick: a lane
 * runs for UNIT_MINUTES, then frees its slot. The baseline is the same
 * simulation with the target held at INITIAL_LANE_TARGET, which is what the
 * tuner did before this change in both scenarios below: with nothing measured
 * it compared the queue with the target and never grew past the first wave.
 * The production effect is still measured by the improvement loop after
 * deployment; this pins that the mechanism removes one whole unit duration of
 * queueing from the Development stage, so it cannot quietly regress.
 */
const UNIT_MINUTES = 20;
const TICK_MINUTES = 1;
/** Between the lowering bar (0.4) and the growth bar (0.6): the tuner holds the target. */
const HOLDING: SchedulerEvidence = { ...evidence, firstPassSuccessRate: 0.5, mergedUnits: 2 };

function simulate(arrivals: Array<{ at: number; unit: SchedulableUnit }>, tunerEvidence: SchedulerEvidence): number {
  const capacity = 6;
  let laneTarget = INITIAL_LANE_TARGET;
  const running: Array<{ unit: SchedulableUnit; endsAt: number }> = [];
  const done = new Set<string>();
  let finishedAt = 0;
  for (let minute = 0; minute < 24 * 60 && done.size < arrivals.length; minute += TICK_MINUTES) {
    for (let i = running.length - 1; i >= 0; i -= 1) {
      const lane = running[i]!;
      if (lane.endsAt <= minute) {
        done.add(lane.unit.id);
        finishedAt = Math.max(finishedAt, lane.endsAt);
        running.splice(i, 1);
      }
    }
    const busy = new Set(running.map((lane) => lane.unit.id));
    const candidates = arrivals
      .filter((a) => a.at <= minute && !done.has(a.unit.id) && !busy.has(a.unit.id))
      .map((a) => a.unit);
    const decision = decide({
      at: AT,
      campaignId: 'c1',
      laneTarget,
      candidates,
      live: running.map((lane) => ({ unitId: lane.unit.id, workerId: 'w1', ownedPaths: lane.unit.ownedPaths })),
      slots: [slot({ freeSlots: capacity - running.length })],
      evidence: tunerEvidence,
      implementedBy: {},
    });
    laneTarget = decision.laneTarget;
    for (const assignment of decision.assignments) {
      const unit = candidates.find((candidate) => candidate.id === assignment.unitId)!;
      running.push({ unit, endsAt: minute + UNIT_MINUTES });
    }
  }
  expect(done.size).toBe(arrivals.length);
  return finishedAt;
}

describe('A03: Development-stage minutes saved', () => {
  it('six independent units ready together finish more than 15 minutes sooner', () => {
    const arrivals = six.map((unit) => ({ at: 0, unit }));
    const before = simulate(arrivals, HOLDING);
    const after = simulate(arrivals, evidence);
    expect(before).toBe(2 * UNIT_MINUTES);
    expect(after).toBe(UNIT_MINUTES);
    expect(before - after).toBeGreaterThan(15);
  });

  it('a second wave arriving while the first runs is not held behind it', () => {
    const arrivals = six.map((unit, index) => ({ at: index < 3 ? 0 : 2, unit }));
    const before = simulate(arrivals, HOLDING);
    const after = simulate(arrivals, evidence);
    expect(before).toBe(2 * UNIT_MINUTES);
    expect(after).toBe(2 + UNIT_MINUTES);
    expect(before - after).toBeGreaterThan(15);
  });

  it('counts running lanes on both sides: three running and three queued on three free slots opens to six', () => {
    const decision = decide({
      at: AT,
      campaignId: 'c1',
      laneTarget: INITIAL_LANE_TARGET,
      candidates: six.slice(3),
      live: six.slice(0, 3).map((u) => ({ unitId: u.id, workerId: 'w1', ownedPaths: u.ownedPaths })),
      slots: [slot({ freeSlots: 3 })],
      evidence,
      implementedBy: {},
    });
    expect(decision.laneTarget).toBe(6);
    expect(decision.assignments.map((a) => a.unitId).sort()).toEqual(['d', 'e', 'f']);
  });

  it('never opens lanes past real capacity when running lanes are counted', () => {
    const decision = decide({
      at: AT,
      campaignId: 'c1',
      laneTarget: INITIAL_LANE_TARGET,
      candidates: six.slice(3),
      live: six.slice(0, 3).map((u) => ({ unitId: u.id, workerId: 'w1', ownedPaths: u.ownedPaths })),
      slots: [slot({ freeSlots: 1 })],
      evidence,
      implementedBy: {},
    });
    expect(decision.laneTarget).toBe(4);
    expect(decision.assignments).toHaveLength(1);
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

  it('adds running lanes to the independent queue, never the overlapping remainder', () => {
    const decision = decide({
      at: AT,
      campaignId: 'c1',
      laneTarget: INITIAL_LANE_TARGET,
      candidates: [...shared, ...independent],
      live: [{ unitId: 'r', workerId: 'w1', ownedPaths: ['src/r/**'] }],
      slots: [slot({ freeSlots: 8 })],
      evidence,
      implementedBy: {},
    });
    // 4 independent queued + 1 running = 5, not 8 queued + 1 running = 9.
    expect(decision.laneTarget).toBe(5);
    expect(decision.assignments).toHaveLength(4);
  });
});
