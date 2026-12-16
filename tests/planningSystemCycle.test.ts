/**
 * The planning-system assignment (objectives/programs/planning-system/release-01.md, 2026-11-30): the parts of the
 * planning cycle this change adds to the existing owners, each pinned on the pure rule and, where it touches stored
 * state, on Brain's real services (the planning bench's migrated template, a goal from the owner's words).
 *
 *  - findings routed to explicit return paths, grouped by mechanism, repairs measured across revisions, an ineffective
 *    repair detected, a recurring Brain defect handed to the improvement loop (§87) as engineering repair;
 *  - reviewers' first findings independent: a reviewer holding a review sees no other verdict on that revision;
 *  - a starter plan with no numerical target: no target invented, no $1 placeholder, no historical budget imported;
 *  - the meter and forecast: every figure MEASURED / DERIVED / FORECAST / UNKNOWN with its source, an unmeasured
 *    duration UNKNOWN with the smallest calibration (never a default × factor), the requested deadline kept apart,
 *    the resource what-if, actual charges kept apart from estimates;
 *  - the RunPod planning pool: one shared 48 GB card (A40, L40 benched beside it), persistent storage only on an
 *    owner-configured network volume, its retained cost reported apart.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  RETURN_PATH,
  REPAIR_DOMAIN,
  classifyFinding,
  forecastCompletion,
  groupByMechanism,
  ineffectiveRepairs,
  mechanismOf,
  itemTiming,
  planningMeter,
  repairsAcross,
  routeFinding,
  type Figure,
  type Finding,
  type MeterAction,
  type MeterInput,
} from '../server/domain/planningCycle.ts';
import { reviewsVisibleTo, type PlanExecutor } from '../server/domain/planReady.ts';
import { contractMismatches, financialQualification, type PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import { planningDefectWeaknesses, METRIC_KEYS } from '../server/domain/improvement.ts';
import { AMPERE_GPUS, NETWORK_VOLUME_USD_PER_GB_MONTH, RECIPES, podSpec, podVolume, retainedStorageUsdPerMonth } from '../server/services/cheap/runpodRestore.ts';

const at = (m: number) => new Date(Date.parse('2026-11-30T00:00:00.000Z') + m * 60_000).toISOString();
const finding = (over: Partial<Finding>): Finding => ({ origin: 'CHECK', code: 'X', basis: null, detail: 'd', revisionId: 'rev_1', at: at(0), ...over });

describe('return paths: every finding goes to the work that answers it', () => {
  it('routes the six paths of the assignment and keeps Brain repair apart from the arrangement', () => {
    expect(routeFinding(finding({ code: 'CHAIN_STEP_MISSING', basis: 'MISSING_EVIDENCE' })).path).toBe('RESEARCH');
    expect(routeFinding(finding({ code: 'ARITHMETIC_UNSTATED', basis: 'MISSING_EVIDENCE' })).path).toBe('RECALCULATE_DEPENDENT_CONCLUSIONS');
    expect(routeFinding(finding({ origin: 'CONTINUATION', code: 'EVALUATE_ALTERNATIVE' })).path).toBe('DEVELOP_AND_COMPARE');
    expect(routeFinding(finding({ code: 'FULFILMENT_UNESTABLISHED', basis: 'MISSING_EVIDENCE' })).path).toBe('VERIFY_ALTERNATIVES_OR_REDESIGN');
    expect(routeFinding(finding({ code: 'TOTAL_SPEND_OVER', basis: 'OWNER_CONSTRAINT' })).path).toBe('REVISE_AND_RECHECK');
    const brain = routeFinding(finding({ origin: 'FORECAST', code: 'FORECAST_SOFTWARE_LIMITATION', basis: 'SOFTWARE_LIMITATION', detail: 'unsupported target metric GROSS' }));
    expect(brain).toMatchObject({ cls: 'BRAIN_DEFECT', path: 'ENGINEERING_REPAIR_AND_REGRESSION', domain: 'SYSTEM' });
    // Whatever code carries it, a software limit is Brain's defect, never a reason the business fails.
    expect(classifyFinding({ origin: 'CHECK', code: 'TARGET_NOT_CARRIED', basis: 'SOFTWARE_LIMITATION' })).toBe('BRAIN_DEFECT');
    expect(Object.values(REPAIR_DOMAIN).filter((d) => d === 'SYSTEM')).toHaveLength(1);
    expect(Object.keys(RETURN_PATH)).toHaveLength(7);
  });

  it('groups failures by mechanism, not by the opening or the number they mention', () => {
    const a = mechanismOf({ code: 'CHAIN_STEP_MISSING', detail: 'opp_12ab lacks a price for "dental clean-up" at $750' });
    const b = mechanismOf({ code: 'CHAIN_STEP_MISSING', detail: 'opp_99zz lacks a price for "payroll set-up" at $1,200' });
    expect(a).toBe(b);
    const groups = groupByMechanism([routeFinding(finding({ code: 'CHAIN_STEP_MISSING', basis: 'MISSING_EVIDENCE', detail: 'opp_12ab lacks a price', revisionId: 'r1' })), routeFinding(finding({ code: 'CHAIN_STEP_MISSING', basis: 'MISSING_EVIDENCE', detail: 'opp_77cc lacks a price', revisionId: 'r2' }))], 'r2');
    expect(groups).toEqual([expect.objectContaining({ occurrences: 2, revisions: ['r1', 'r2'], open: true, path: 'RESEARCH' })]);
  });

  it('measures what a revision repaired, and calls a mechanism that survives three revisions an ineffective repair', () => {
    const f = (code: string, rev: string) => routeFinding(finding({ code, detail: `${code} detail`, revisionId: rev }));
    const byRevision = [
      { revisionId: 'r1', at: at(0), findings: [f('ARITHMETIC_UNSTATED', 'r1'), f('CHAIN_STEP_MISSING', 'r1')] },
      { revisionId: 'r2', at: at(10), findings: [f('CHAIN_STEP_MISSING', 'r2')] },
      { revisionId: 'r3', at: at(20), findings: [f('CHAIN_STEP_MISSING', 'r3')] },
    ];
    const repairs = repairsAcross(byRevision);
    expect(repairs[0]).toMatchObject({ revisionId: 'r2', resolved: [mechanismOf({ code: 'ARITHMETIC_UNSTATED', detail: 'ARITHMETIC_UNSTATED detail' })], problemsBefore: 2, problemsAfter: 1 });
    expect(ineffectiveRepairs(repairs)).toEqual([mechanismOf({ code: 'CHAIN_STEP_MISSING', detail: 'CHAIN_STEP_MISSING detail' })]);
  });

  it('hands a Brain defect recurring across goals to the improvement loop as one engineering repair', () => {
    expect(METRIC_KEYS).toContain('PLANNING_BRAIN_DEFECT_RATE');
    const [w] = planningDefectWeaknesses([{ cls: 'FORECAST_SOFTWARE_LIMITATION: unsupported target metric <n>', n: 6, samples: ['unsupported target metric GROSS'], goals: 4 }], 20);
    expect(w).toMatchObject({ kind: 'PLANNING_BRAIN_DEFECT', metric: 'PLANNING_BRAIN_DEFECT_RATE', scope: 'GENERAL', ownerComponent: 'server/services/planning/' });
    // One goal's trouble is that goal's, not a general defect.
    expect(planningDefectWeaknesses([{ cls: 'x', n: 6, samples: [], goals: 1 }], 20)).toEqual([]);
  });
});

describe('independent review: first findings before seeing anyone else’s', () => {
  const review = (revisionId: string, reviewer: string) => ({ revisionId, reviewer: { kind: 'MODEL' as const, id: `${reviewer}/s`, model: 'm' } });
  it('withholds other verdicts on the revision being reviewed, and nothing else', () => {
    const all = [review('rev_2', 'first'), review('rev_1', 'first'), review('rev_2', 'second')];
    const blind = reviewsVisibleTo(all, 'second', 'rev_2');
    expect(blind.withheld).toBe(1);
    expect(blind.reviews.map((r) => `${r.revisionId}:${r.reviewer.id}`)).toEqual(['rev_1:first/s', 'rev_2:second/s']);
    expect(reviewsVisibleTo(all, 'second', null)).toEqual({ reviews: all, withheld: 0 });
  });
});

describe('a starter plan: no numerical target, nothing invented', () => {
  const stored = { targetCents: null, currency: null, windowDays: null, capitalCeilingCents: null, capitalBeforeProofCents: null, hoursCeiling: null };
  const terms = { targetCents: null, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: null, totalSpendCapCents: null, preProofSpendCapCents: null, exposureCapCents: null, proofCondition: null, ownerHoursPerWeek: null, ownerPhysicalWork: 'UNSTATED' as const, exclusions: [], evidenceExclusions: [] };
  it('accepts the request as stated and refuses a $1 placeholder or an imported $10,000 budget', () => {
    expect(contractMismatches(terms, stored, {})).toEqual([]);
    expect(contractMismatches({ ...terms, targetCents: 100 }, stored, {}).join(' ')).toMatch(/never inserted/);
    // The historical $10,000 business goal is another goal's; it does not govern a starter request.
    expect(contractMismatches({ ...terms, targetCents: 1_000_000 }, stored, {}).join(' ')).toMatch(/does not state|never inserted/);
  });

  it('judges a starter plan on its evidence and execution, never on a reach it was not asked for', () => {
    const revision = { goalId: 'g', contractDigest: 'c', parentRevisionId: null, stance: 'EXECUTABLE', strategy: { title: 's', opportunityIds: [], why: 'w' }, alternatives: [], steps: [], cash: [], proofDay: null, quantities: [], sources: [], validation: null, reach: null, answers: [], chain: [], digest: 'd' } as unknown as PlanRevisionInput & { digest: string };
    const check = { digest: 'd', problems: [], trace: { collectedInWindowCents: 0 }, brain: { completed: true, error: null, financial: null } };
    const starter = financialQualification({ revision, check, targetCents: null, required: 0.9 });
    expect(starter).toMatchObject({ qualifies: true, probability: null });
    // The same plan under a cash target needs Brain's financial acceptance.
    expect(financialQualification({ revision, check, targetCents: 300_000, required: 0.9 }).qualifies).toBe(false);
    // An unsupported starter plan still does not qualify: evidence, not the absent target, decides.
    expect(financialQualification({ revision: { ...revision, stance: 'CONDITIONAL' } as never, check, targetCents: null, required: 0.9 }).qualifies).toBe(false);
  });
});

function meterInput(over: Partial<MeterInput> = {}): MeterInput {
  return {
    goalId: 'goal_1', now: at(600), items: [], events: [{ kind: 'PLANNING_CONTRACT', at: at(0) }],
    continuation: { status: 'ACTIVE', reason: 'r', actions: [] }, contract: { targetCents: null, windowDays: null, deadline: null },
    readiness: { goalStatus: 'NO_PUBLISHED_PLAN', satisfiesGoal: false, currentRevision: 'rev_1', checkProblems: 2 },
    samples: [], queueSamples: [], pools: { ROUTINES: { capacity: 2, running: 0, waiting: 0 }, FREE_LANE: { capacity: 4, running: 0, waiting: 0 } }, poolsSource: 'test pools',
    gpu: null, subscriptionUsdPerMonth: null, routed: [], repairs: [], history: [], reliability: null, ...over,
  };
}
const samples = (kind: string, minutes: number[]) => minutes.map((m) => ({ kind, minutes: m, failed: false, source: `work_items ${kind}` }));
const measuredDurations = [...samples('RESEARCH', [30, 30, 30, 40]), ...samples('PLAN_REVIEW', [10, 10, 12]), ...samples('PLAN_CONTINUE', [20, 20, 20]), ...samples('PLAN_VERIFY', [5, 5, 5])];
const action = (key: string, kind: string, state = 'READY', over: Partial<MeterAction> = {}): MeterAction => ({ key, kind, state, why: `${kind} ${key}`, resolves: `requirement of ${key}`, ...over });
function figures(x: unknown, out: { kind: string; source: string }[] = []): { kind: string; source: string }[] {
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    if ('kind' in o && 'source' in o && 'unit' in o) out.push({ kind: String(o['kind']), source: String(o['source']) });
    else for (const v of Object.values(o)) figures(v, out);
  }
  return out;
}

describe('progress and completion semantics (correction 2026-12-01)', () => {
  it('an exhausted approach is not progress: its requirement stays unresolved and listed with it', () => {
    const m = planningMeter(meterInput({ continuation: { status: 'STOP_PROPOSED', reason: 'r', actions: [action('evaluate:b', 'EVALUATE_OPENING', 'EXHAUSTED', { why: 'evaluated on unchanged inputs', resolves: 'whether opening b can carry the goal' })] } }));
    expect(m.progress.satisfied).toEqual([]);
    expect(m.progress.exhausted).toEqual([expect.objectContaining({ key: 'evaluate:b', approachSpent: 'evaluated on unchanged inputs', stillUnresolved: 'whether opening b can carry the goal' })]);
    expect(m.progress.unresolved).toEqual([]);
  });

  it('satisfied requires outcome evidence: a mechanism a later revision no longer has', () => {
    const f = (code: string, rev: string) => routeFinding({ origin: 'CHECK', code, basis: 'MISSING_EVIDENCE', detail: `${code} d`, revisionId: rev, at: at(0) });
    const repairs = repairsAcross([{ revisionId: 'r1', at: at(0), findings: [f('CHAIN_STEP_MISSING', 'r1')] }, { revisionId: 'r2', at: at(5), findings: [] }]);
    expect(planningMeter(meterInput({ repairs })).progress.satisfied).toEqual([expect.objectContaining({ evidence: expect.stringMatching(/revision r2/) })]);
  });

  it('failed and cancelled work is reported as failed, never as completed progress', () => {
    const m = planningMeter(meterInput({ items: [
      { id: 'w1', workType: 'PLAN_REVIEW', state: 'FAILED', createdAt: at(0), leasedAt: at(1), completedAt: at(9), attempts: 3, workerId: 'r', failure: 'PROVIDER' },
      { id: 'w2', workType: 'PLAN_CONTINUE', state: 'CANCELLED', createdAt: at(0), leasedAt: null, completedAt: at(2), attempts: 0, workerId: null, failure: null },
    ] }));
    expect(m.status.completeItems).toBe(0);
    expect(m.progress.failedWork.map((x) => x.state)).toEqual(['FAILED', 'CANCELLED']);
  });

  it('unreadable continuation data is an explicit error and UNKNOWN, never an empty (complete) list', () => {
    const m = planningMeter(meterInput({ continuation: null, continuationError: 'connection reset' }));
    expect(m.errors[0]).toMatch(/CONTINUATION_UNREADABLE: connection reset/);
    expect(m.progress.unresolved).toBeNull();
    expect(m.progress.workflow.state).toBe('UNKNOWN');
    expect(m.forecast).toEqual({ error: expect.stringMatching(/CONTINUATION_UNREADABLE/) });
  });

  it('no queued work while the objective is unmet is not completion', () => {
    const m = planningMeter(meterInput({ continuation: { status: 'BLOCKED', reason: 'contact authority', actions: [action('auth', 'OWNER_AUTHORIZATION', 'BLOCKED', { dependency: { kind: 'AUTHORITY', ref: 'CONTACT_BUYER', resumeWhen: 'the owner grants CONTACT_BUYER' } })] } }));
    const f = m.forecast as Exclude<typeof m.forecast, { error: string }>;
    expect(f.knownWork).toMatchObject({ at: null, kind: 'UNKNOWN', source: expect.stringMatching(/not completion of the objective/) });
    expect(f.outcome.kind).toBe('UNKNOWN');
    expect(m.progress.readiness.outcome).toBe('NOT_ACHIEVED');
    expect(m.progress.blocked).toEqual([expect.objectContaining({ resumeWhen: 'the owner grants CONTACT_BUYER' })]);
  });

  it('a published conditional experiment stays distinct from an accepted executable plan', () => {
    const m = planningMeter(meterInput({ readiness: { goalStatus: 'EXPERIMENT_NOT_QUALIFYING', satisfiesGoal: false, currentRevision: 'r1', checkProblems: 0, publishedStance: 'CONDITIONAL' } }));
    expect(m.progress.readiness).toMatchObject({ outcome: 'EXPERIMENT_PUBLISHED_NOT_ACHIEVED', publishedStance: 'CONDITIONAL' });
  });

  it('keeps readiness, workflow activity and general reliability as three separate states', () => {
    const m = planningMeter(meterInput({
      items: [{ id: 'w1', workType: 'PLAN_CONTINUE', state: 'SUCCEEDED', createdAt: at(500), leasedAt: at(510), completedAt: at(540), attempts: 1, workerId: 'a', failure: null }],
      reliability: { metrics: { accuracy: 0.9 }, sha: 'abc', ranAt: at(0) },
    }));
    expect(m.progress.readiness.outcome).toBe('NOT_ACHIEVED');
    expect(m.progress.workflow.state).toBe('ADVANCING');
    expect(m.progress.generalReliability).toMatchObject({ metrics: { accuracy: 0.9 }, kind: 'MEASURED', source: expect.stringMatching(/sha abc/) });
    expect(planningMeter(meterInput()).progress.generalReliability).toMatchObject({ metrics: null, kind: 'UNKNOWN', source: expect.stringMatching(/evolution_results/) });
    const stalled = planningMeter(meterInput({ continuation: { status: 'ACTIVE', reason: 'r', actions: [action('e1', 'EVALUATE_OPENING')] } }));
    expect(stalled.progress.workflow.state).toBe('STALLED');
  });

  it('completed tasks with an unresolved delivery dependency are not the outcome', () => {
    const m = planningMeter(meterInput({
      items: [{ id: 'w1', workType: 'PLAN_CONTINUE', state: 'SUCCEEDED', createdAt: at(0), leasedAt: at(1), completedAt: at(9), attempts: 1, workerId: 'a', failure: null }],
      continuation: { status: 'ACTIVE', reason: 'fulfilment unverified', actions: [action('alt:fulfil', 'EVALUATE_ALTERNATIVE')] },
    }));
    expect(m.status.completeItems).toBe(1);
    expect(m.progress.readiness.outcome).toBe('NOT_ACHIEVED');
    expect(m.progress.unresolved).toEqual([expect.objectContaining({ kind: 'EVALUATE_ALTERNATIVE', state: 'READY' })]);
  });
});

describe('timing, attempts and spend windows', () => {
  it('elapsed, worker-held and waiting come from every lease; active compute is UNKNOWN', () => {
    const item = { id: 'w', workType: 'PLAN_REVIEW', state: 'SUCCEEDED', createdAt: at(0), leasedAt: at(40), completedAt: at(50), attempts: 2, workerId: 'r', failure: null,
      leases: [{ claimedAt: at(5), endedAt: at(20), heldMs: 15 * 60_000, outcome: 'BIN_LEASE_EXPIRED' }, { claimedAt: at(40), endedAt: at(50), heldMs: 10 * 60_000, outcome: 'BIN_TERMINAL:COMPLETE' }] };
    const t = itemTiming(item, at(600));
    expect(t.elapsed).toMatchObject({ value: 50, kind: 'MEASURED' });
    expect(t.workerHeld).toMatchObject({ value: 25, kind: 'MEASURED' });
    expect(t.waiting).toMatchObject({ value: 25, kind: 'DERIVED' });
    expect(t.activeCompute).toMatchObject({ value: null, kind: 'UNKNOWN' });
    expect(t.attempts.value).toBe(2);
    // Without lease history, a retried item's last lease is only a lower bound.
    const floor = itemTiming({ ...item, leases: undefined }, at(600));
    expect(floor.workerHeld).toMatchObject({ value: 10, kind: 'DERIVED', source: expect.stringMatching(/lower bound/) });
  });

  it('names spend by its window: calendar day vs rolling 24 h; no samples is UNKNOWN, not $0', () => {
    const gpu = { status: 'RUNNING', usdPerHour: 0.59, calendarDayUsd: 1.1, rolling24h: { dollars: 3.2, samples: 280, unpricedRunningSamples: 0 }, storageUsdPerMonth: 7, jobsPerRunningHour: 30, concurrencyTarget: 12, source: 'gpuStatus' };
    const m = planningMeter(meterInput({ gpu }));
    const g = m.compute.gpu as { calendarDayUtc: Figure; rolling24h: Figure; retainedStoragePerMonth: Figure };
    expect(g.calendarDayUtc).toMatchObject({ value: 1.1, kind: 'MEASURED', source: expect.stringMatching(/00:00 UTC/) });
    expect(g.rolling24h).toMatchObject({ value: 3.2, kind: 'MEASURED', source: expect.stringMatching(/last 24 h/) });
    const off = planningMeter(meterInput({ gpu: { ...gpu, status: 'NOT_CONFIGURED (pod EXITED)', calendarDayUsd: null, rolling24h: { dollars: 0, samples: 0, unpricedRunningSamples: 0 } } }));
    expect((off.compute.gpu as { rolling24h: Figure }).rolling24h).toMatchObject({ value: null, kind: 'UNKNOWN' });
    expect((off.compute.gpu as { calendarDayUtc: Figure }).calendarDayUtc.kind).toBe('UNKNOWN');
    expect(planningMeter(meterInput({ gpu: null })).compute.gpu).toMatchObject({ status: 'UNREAD' });
  });
});

describe('the completion forecast (correction 2026-12-01)', () => {
  const fc = (over: Partial<MeterInput>, acts: MeterAction[]) => forecastCompletion(meterInput({ samples: measuredDurations, ...over }), acts);

  it('historical workers are not capacity: a pool with zero capacity, or no reading, gives no finite forecast', () => {
    const zero = fc({ pools: { ROUTINES: { capacity: 0, running: 0, waiting: 3 }, FREE_LANE: { capacity: 4, running: 0, waiting: 0 } } }, [action('r', 'REVIEW_REVISION')]);
    expect(zero.knownWork).toMatchObject({ at: null, kind: 'UNKNOWN', source: expect.stringMatching(/ROUTINES has zero capacity/) });
    const unknownCap = fc({ pools: { FREE_LANE: { capacity: 4, running: 0, waiting: 0 } } }, [action('r', 'REVIEW_REVISION')]);
    expect(unknownCap.knownWork).toMatchObject({ kind: 'UNKNOWN', source: expect.stringMatching(/ROUTINES capacity is UNKNOWN/) });
    expect(unknownCap.calibration.join(' ')).toMatch(/read the ROUTINES pool/);
    expect(fc({}, [action('r', 'REVIEW_REVISION')]).knownWork.kind).toBe('FORECAST');
  });

  it('keeps dependencies and lets independent pools overlap', () => {
    // A continuation (20 min) then its review (12 p80) on ROUTINES; research (40 p80) runs alongside on FREE_LANE.
    const f = fc({}, [action('c', 'EVALUATE_OPENING'), action('r', 'REVIEW_REVISION'), action('q', 'RESEARCH_QUESTION')]);
    const planned = f.knownWork.uncertainty!.plannedMin.value!;
    expect(planned).toBeLessThan(20 + 12 + 40);
    expect(planned).toBeGreaterThanOrEqual(40);
    // The review waits for the continuation: with only them it is sequential, never parallel.
    const seq = fc({ pools: { ROUTINES: { capacity: 5, running: 0, waiting: 0 }, FREE_LANE: { capacity: 4, running: 0, waiting: 0 } } }, [action('c', 'EVALUATE_OPENING'), action('r', 'REVIEW_REVISION')]);
    expect(seq.knownWork.uncertainty!.plannedMin.value).toBeGreaterThanOrEqual(20 + 10);
    expect(seq.constraints.sequential.join(' ')).toMatch(/PLAN_REVIEW r after 1/);
  });

  it('two workers on one constrained pool contend; more slots on that pool overlap them', () => {
    const acts = [action('q1', 'RESEARCH_QUESTION'), action('q2', 'RESEARCH_QUESTION')];
    const one = fc({ pools: { ROUTINES: { capacity: 2, running: 0, waiting: 0 }, FREE_LANE: { capacity: 1, running: 0, waiting: 0 } } }, acts);
    const two = fc({ pools: { ROUTINES: { capacity: 2, running: 0, waiting: 0 }, FREE_LANE: { capacity: 2, running: 0, waiting: 0 } } }, acts);
    expect(one.knownWork.uncertainty!.plannedMin.value!).toBeGreaterThan(two.knownWork.uncertainty!.plannedMin.value!);
  });

  it('running work counts by its elapsed time, and an overrun has no remaining-time guarantee', () => {
    const items = [{ id: 'wi_r', workType: 'PLAN_REVIEW', state: 'LEASED', createdAt: at(500), leasedAt: at(595), completedAt: null, attempts: 1, workerId: 'r', failure: null }];
    const acts = [action('item:wi_r', 'REVIEW_REVISION', 'WAITING', { dependency: { kind: 'WORK_ITEM', ref: 'wi_r', resumeWhen: 'done' } })];
    const fresh = fc({ items }, acts);
    expect(fresh.knownWork.kind).toBe('FORECAST');
    expect(fresh.knownWork.uncertainty!.plannedMin.value!).toBeLessThan(12);
    const overrun = fc({ items: [{ ...items[0]!, leasedAt: at(400) }] }, acts);
    expect(overrun.knownWork).toMatchObject({ kind: 'UNKNOWN', source: expect.stringMatching(/no remaining-time guarantee/) });
  });

  it('separates the known-work drain from the requested outcome; external waits stay visible', () => {
    const f = fc({}, [action('c', 'EVALUATE_OPENING'), action('auth', 'OWNER_AUTHORIZATION', 'BLOCKED', { dependency: { kind: 'AUTHORITY', ref: 'CONTACT_BUYER', resumeWhen: 'the owner grants CONTACT_BUYER' } })]);
    expect(f.knownWork).toMatchObject({ kind: 'FORECAST', scope: expect.stringMatching(/currently known schedulable work only/) });
    expect(f.outcome).toMatchObject({ at: null, kind: 'UNKNOWN', source: expect.stringMatching(/unbounded/) });
    expect(f.externalWaits).toEqual([expect.objectContaining({ kind: 'OWNER_AUTHORIZATION', resumeWhen: 'the owner grants CONTACT_BUYER' })]);
    expect(f.conditionalInternal).toMatch(/if every external wait ended now/);
    // A measured base rate of goals that reached a qualifying plan gives the outcome a forecast, labelled as such.
    const based = fc({ outcomeDurations: [600, 900, 1200] }, [action('c', 'EVALUATE_OPENING')]);
    expect(based.outcome).toMatchObject({ kind: 'FORECAST', scope: expect.stringMatching(/base rate/) });
  });

  it('missing performance data: UNKNOWN with the smallest calibration, no default and no factor', () => {
    const f = forecastCompletion(meterInput({ samples: samples('RESEARCH', [20]) }), [action('q1', 'RESEARCH_QUESTION'), action('r', 'REVIEW_REVISION')]);
    expect(f.knownWork).toMatchObject({ at: null, kind: 'UNKNOWN' });
    expect(f.calibration).toEqual(expect.arrayContaining([expect.stringMatching(/complete 2 more RESEARCH/), expect.stringMatching(/complete 3 more PLAN_REVIEW/)]));
  });

  it('keeps repeated horizons for one drained goal below the three-goal calibration floor', () => {
    const acts = [action('c', 'EVALUATE_OPENING')];
    const unadjusted = fc({}, acts);
    const sameDrain = [
      { goalId: 'one-goal', predicts: 'KNOWN_WORK' as const, forecastMin: 150, actualMin: 300 },
      { goalId: 'one-goal', predicts: 'KNOWN_WORK' as const, forecastMin: 96, actualMin: 240 },
      { goalId: 'one-goal', predicts: 'KNOWN_WORK' as const, forecastMin: 45, actualMin: 180 },
    ];
    const repeated = fc({ history: sameDrain }, acts);
    expect(repeated.biasCorrection).toMatchObject({ value: null, kind: 'UNKNOWN' });
    expect(repeated.knownWork.at).toBe(unadjusted.knownWork.at);

    const distinct = fc({ history: [
      ...sameDrain,
      { goalId: 'second-goal', predicts: 'KNOWN_WORK', forecastMin: 90, actualMin: 225 },
      { goalId: 'third-goal', predicts: 'KNOWN_WORK', forecastMin: 90, actualMin: 225 },
    ] }, acts);
    expect(distinct.biasCorrection).toMatchObject({ value: 2.5, kind: 'MEASURED' });
    expect(Date.parse(distinct.knownWork.at!)).toBeGreaterThan(Date.parse(unadjusted.knownWork.at!));
  });

  it('calibrates only against what a forecast predicted', () => {
    const acts = [action('c', 'EVALUATE_OPENING')];
    const base = fc({}, acts);
    const biased = fc({ history: [1, 2, 3].map((i) => ({ goalId: `g${i}`, predicts: 'KNOWN_WORK' as const, forecastMin: 100, actualMin: 150 })) }, acts);
    expect(biased.biasCorrection).toMatchObject({ value: 1.5, kind: 'MEASURED' });
    expect(Date.parse(biased.knownWork.at!)).toBeGreaterThan(Date.parse(base.knownWork.at!));
    // Outcome predictions never calibrate the known-work drain.
    const wrong = fc({ history: [1, 2, 3].map((i) => ({ goalId: `g${i}`, predicts: 'OUTCOME' as const, forecastMin: 100, actualMin: 900 })) }, acts);
    expect(wrong.biasCorrection.kind).toBe('UNKNOWN');
  });
});

describe('resource changes are evidence-based', () => {
  const acts = [action('c', 'EVALUATE_OPENING'), action('c2', 'EVALUATE_OPENING'), action('q', 'RESEARCH_QUESTION')];
  const gpu = { status: 'RUNNING', usdPerHour: 0.59, calendarDayUsd: 0, rolling24h: null, storageUsdPerMonth: null, jobsPerRunningHour: 30, concurrencyTarget: 12, source: 'gpuStatus' };
  const changes = (over: Partial<MeterInput> = {}) => forecastCompletion(meterInput({ samples: measuredDurations, pools: { ROUTINES: { capacity: 1, running: 0, waiting: 0 }, FREE_LANE: { capacity: 2, running: 0, waiting: 0 } }, gpu, ...over }), acts).whatIf;
  const named = (list: ReturnType<typeof changes>, prefix: string) => list.find((c) => c.change.startsWith(prefix))!;

  it('another session is scheduled on its own pool; the GPU changes have no assumed scaling', () => {
    const w = changes();
    expect(named(w, 'ADD_SESSION').timeSavedMin).toMatchObject({ kind: 'FORECAST' });
    expect(named(w, 'ADD_SESSION').timeSavedMin.value!).toBeGreaterThan(0);
    expect(named(w, 'GPU_CONCURRENCY')).toMatchObject({ timeSavedMin: { kind: 'UNKNOWN' }, incrementalCostUsd: { value: 0, kind: 'DERIVED' } });
    expect(named(w, 'GPU_CONCURRENCY').calibration).toMatch(/target \+1/);
    expect(named(w, 'ADD_GPU')).toMatchObject({ timeSavedMin: { kind: 'UNKNOWN' }, incrementalCostUsd: { kind: 'FORECAST' } });
    expect(named(w, 'ADD_GPU').totalCostNote).toMatch(/only the added card is incremental/);
    expect(named(w, 'CHANGE_GPU_OR_MODEL').timeSavedMin.source).toMatch(/not ready|no benchmark/i);
    expect(named(w, 'CPU_ONLY').timeSavedMin).toMatchObject({ value: 0, kind: 'DERIVED' });
    expect(named(w, 'REMOVE_SESSION').timeSavedMin.kind).toBe('UNKNOWN');
  });

  it('an unmeasured duration leaves every time saving UNKNOWN', () => {
    const w = forecastCompletion(meterInput({ samples: [], gpu }), acts).whatIf;
    expect(w.every((c) => c.timeSavedMin.kind === 'UNKNOWN' || c.timeSavedMin.value === 0)).toBe(true);
  });

  it('a resource change changes the recorded forecast’s inputs', () => {
    const a = forecastCompletion(meterInput({ samples: measuredDurations, pools: { ROUTINES: { capacity: 1, running: 0, waiting: 0 }, FREE_LANE: { capacity: 2, running: 0, waiting: 0 } } }), acts);
    const b = forecastCompletion(meterInput({ samples: measuredDurations, pools: { ROUTINES: { capacity: 3, running: 0, waiting: 0 }, FREE_LANE: { capacity: 2, running: 0, waiting: 0 } } }), acts);
    expect(a.knownWork.source).not.toBe(b.knownWork.source);
    expect(a.knownWork.at).not.toBe(b.knownWork.at);
  });
});

describe('the RunPod planning pool', () => {
  it('one shared 48 GB card per recipe, A40 first with the L40 benched beside it, nothing created here', () => {
    for (const key of ['qwen3-32b-awq-a40', 'qwen3-32b-awq-l40']) {
      const r = RECIPES[key]!;
      expect(r.gpuCount ?? 1).toBe(1);
      expect(r.minGpuGb).toBe(48);
      expect(r.clouds[0]).toBe('SECURE');
    }
    expect(RECIPES['qwen3-32b-awq-a40']!.gpus).toEqual(['NVIDIA A40']);
    expect(RECIPES['qwen3-32b-awq-l40']!.gpus).toEqual(['NVIDIA L40']);
  });

  it('no recipe that can land on an Ampere card asks for an FP8 KV cache (the A40 startup failure)', () => {
    // cheap-lane 46512048832: an A40 with --kv-cache-dtype fp8 restarted in a loop on `fp8e4nv not supported`.
    const offending = Object.values(RECIPES)
      .filter((r) => r.args.join(' ').includes('--kv-cache-dtype fp8'))
      .filter((r) => r.gpus.some((g) => AMPERE_GPUS.has(g)))
      .map((r) => r.key);
    expect(offending).toEqual([]);
    expect(RECIPES['qwen3-32b-awq-a40']!.args).not.toContain('fp8');
    expect(RECIPES['qwen3-32b-awq-l40']!.args).toContain('fp8');
  });

  it('persists weights and checkpoints only on an owner-configured network volume, and reports its cost apart', () => {
    expect(podVolume({})).toBeNull();
    expect(podSpec('k', undefined, 'SECURE', RECIPES['qwen3-32b-awq-a40']!, 'brain-vllm', {})).toMatchObject({ volumeInGb: 0 });
    expect(podSpec('k', undefined, 'SECURE', RECIPES['qwen3-32b-awq-a40']!, 'brain-vllm', {})).not.toHaveProperty('networkVolumeId');
    const env = { BRAIN_RUNPOD_NETWORK_VOLUME_ID: 'vol_abc', BRAIN_RUNPOD_VOLUME_GB: '50' };
    expect(podSpec('k', undefined, 'SECURE', RECIPES['qwen3-32b-awq-a40']!, 'brain-vllm', env)).toMatchObject({ networkVolumeId: 'vol_abc', volumeMountPath: '/workspace', env: { HF_HOME: '/workspace/hf' } });
    expect(retainedStorageUsdPerMonth(env)).toBeCloseTo(50 * NETWORK_VOLUME_USD_PER_GB_MONTH, 2);
    expect(retainedStorageUsdPerMonth({ BRAIN_RUNPOD_VOLUME_GB: '50' })).toBeNull();
  });
});

// ----------------------------------------------------------------------------- on Brain's real services

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'cycle-author/s1', model: 'claude-opus-5-5' };
const FIRST: PlanExecutor = { kind: 'MODEL', id: 'cycle-first-reviewer/r1', model: 'claude-opus-5-5' };
let dir = '';
let world: { projectId: string; userId: string };

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planning-cycle-'));
  const { buildTemplate, proveDeliverables } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const file = path.join(dir, 'cycle.db');
  fs.copyFileSync(t.file, file);
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: file });
  await proveDeliverables();
  world = { projectId: t.projectId, userId: t.userId };
}, 180_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the planning cycle on real Brain services', () => {
  it('does not treat three forecasts resolved by one stored drain as three finished goals', async () => {
    const { createGoal } = await import('../server/services/goals/decide.ts');
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    const { planningReport } = await import('../server/services/planning/planningMeter.ts');
    const made = await createGoal({
      projectId: world.projectId, objective: 'Draft a plan for an internal training day.',
      actorRef: `person:${world.userId}`, userId: world.userId,
    });
    if (!made.ok) throw new Error(made.reason);
    const workstreamId = made.goal.id;
    const start = Date.parse('2026-12-10T10:00:00Z');
    const time = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    for (const [index, forecastMin] of [150, 96, 45].entries()) {
      await recordWorkstreamEvent({
        workstreamId, kind: 'PLANNING_FORECAST', at: time(index * 60),
        summary: 'Prior fixture known-work forecast', actorRef: 'brain:planning-meter',
        detail: { predicts: 'KNOWN_WORK', forecastMin },
      });
    }
    await recordWorkstreamEvent({
      workstreamId, kind: 'PLANNING_CONTINUATION', at: time(300),
      summary: 'Fixture work drained', actorRef: 'brain:planning-meter',
      detail: { phase: 'STATE', unfinished: [] },
    });
    const report = await planningReport(workstreamId);
    if ('error' in report.forecast) throw new Error(report.forecast.error);
    expect(report.forecast.biasCorrection).toMatchObject({ value: null, kind: 'UNKNOWN' });
  }, 120_000);

  it('a starter request with no revenue target is supported directly: no target is stored, invented or imported', async () => {
    const { createGoal } = await import('../server/services/goals/decide.ts');
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const words = 'Give me a starter plan for a weekend pet-sitting side business. I have no revenue target yet.';
    const g = await createGoal({ projectId: world.projectId, objective: words, actorRef: `person:${world.userId}`, userId: world.userId });
    expect(g.ok).toBe(true);
    if (!g.ok) return;
    const goalId = g.goal.id;
    expect((await svc.storedTerms(goalId)).targetCents).toBeNull();
    const terms = { targetCents: null, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: null, totalSpendCapCents: null, preProofSpendCapCents: null, exposureCapCents: null, proofCondition: null, ownerHoursPerWeek: null, ownerPhysicalWork: 'UNSTATED', exclusions: [], evidenceExclusions: [] };
    await expect(svc.establishContract({ goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-30' }, terms: { ...terms, targetCents: 100 } as never, actor: AUTHOR })).rejects.toThrow(/never inserted/);
    await expect(svc.establishContract({ goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-30' }, terms: { ...terms, targetCents: 1_000_000 } as never, actor: AUTHOR })).rejects.toThrow(/never inserted/);
    const c = await svc.establishContract({ goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-30' }, terms: terms as never, actor: AUTHOR });
    expect(c.contract.terms.targetCents).toBeNull();
    expect(c.contract.words).toBe(words);
    const { insertObjectiveReading } = await import('../server/repos/objectiveReadings.ts');
    const iterations = [{ round: 1, found: [], fixed: [], introduced: [] }];
    const research = { asked: 1, opened: 1, answers: 0 };
    const { reading } = await insertObjectiveReading({
      goalId, readingKey: 'meter-test', inputsDigest: 'fixture', verdict: 'NEEDS_EVIDENCE', chosenStrategy: null,
      interpretation: {}, strategies: [], critique: [], decision: { iterations, research }, calls: {}, error: null,
      createdAt: new Date().toISOString(),
    });
    // The report reads it: no requested deadline invented, readiness reported, every figure labelled.
    const { planningReport } = await import('../server/services/planning/planningMeter.ts');
    const report = await planningReport(goalId);
    expect(report.errors).toEqual([]);
    expect('error' in report.forecast ? null : report.forecast.requestedDeadline).toMatchObject({ at: null, kind: 'UNKNOWN' });
    expect(report.progress.readiness.goalStatus).toBe('NO_PUBLISHED_PLAN');
    expect(report.objectiveLoop).toMatchObject({ readingId: reading.id, verdict: 'NEEDS_EVIDENCE', elapsedMs: null, iterations, research });
    await (await import('../server/repos/register.ts')).archiveWorkstream(goalId, 'next test case');
  }, 300_000);

  it('returns a stored checked objective receipt only for an exact project-authorized report read', async () => {
    const { createWorkstream, archiveWorkstream } = await import('../server/repos/register.ts');
    const { insertObjectiveReading } = await import('../server/repos/objectiveReadings.ts');
    const { planningReport } = await import('../server/services/planning/planningMeter.ts');
    const { PLANNING_TOOLS } = await import('../server/mcp/planningTools.ts');
    const tool = PLANNING_TOOLS.find((entry) => entry.name === 'brain_planning_report')!;
    const goal = await createWorkstream({ projectId: world.projectId, title: 'Private receipt fixture', intent: 'Read one checked result.', purpose: 'CAPABILITY', createdByUserId: world.userId });
    const other = await createWorkstream({ projectId: world.projectId, title: 'Second receipt fixture', intent: 'Read its own checked result.', purpose: 'CAPABILITY', createdByUserId: world.userId });
    const checked = { key: 'S1', name: 'PRIVATE_CHECKED_STRATEGY', assumptions: [{ basis: 'EVIDENCE', statement: 'Checked premise', source: 'claim:PRIVATE_CITATION_REF' }] };
    const critique = [{ round: 1, findings: [{ strategy: 'S1', detail: 'PRIVATE_ARCHIVED_CRITIQUE' }], refuted: [] }];
    const interpretation = { objective: 'PRIVATE_INTERPRETATION' };
    const now = new Date();
    const { reading } = await insertObjectiveReading({
      goalId: goal.id, readingKey: 'exact-private-receipt', inputsDigest: 'private-fixture', verdict: 'PLAN_READY',
      chosenStrategy: 'S1', interpretation, strategies: [{
        strategy: checked, status: 'SURVIVED', findings: [], uncritiquedRevision: { key: 'S1', name: 'UNCHECKED_DRAFT' },
      }], critique, decision: { schedulerTurn: 'REGULAR' },
      calls: { rawProviderData: 'RAW_PROVIDER_PAYLOAD' }, error: null, createdAt: now.toISOString(),
    });
    const principal = { type: 'WORKER', id: 'wkr_receipt', memberships: [{ active: true, projectId: world.projectId, scopes: ['project:read'] }] } as never;
    const outsider = { type: 'WORKER', id: 'wkr_outside', memberships: [] } as never;
    const args = { goal_id: goal.id, objective_reading_id: reading.id };
    const readPage = async (readingId: string, byteOffset: number) => {
      const result = await tool.run({ ...args, objective_reading_id: readingId, byte_offset: byteOffset }, { principal } as never);
      expect(result).toMatchObject({ projectId: world.projectId });
      // Check the adapted MCP tool response after JSON serialization, including transport escaping.
      const wire = JSON.stringify({ result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
      expect(Buffer.byteLength(wire)).toBeLessThan(24 * 1024);
      return (result as unknown as { value: { objectiveReceipt: {
        sha256: string; byteOffset: number; nextByteOffset: number | null; totalBytes: number;
      } & ({ encoding: 'json'; data: Record<string, unknown> } | { encoding: 'base64-utf8-json'; data: string }) } }).value.objectiveReceipt;
    };
    const readReceipt = async (readingId: string) => {
      const first = await readPage(readingId, 0);
      if (first.encoding === 'json') {
        const bytes = Buffer.from(JSON.stringify(first.data));
        expect(first.nextByteOffset).toBeNull();
        expect(bytes.length).toBe(first.totalBytes);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(first.sha256);
        return { value: first.data, pageCount: 1, totalBytes: first.totalBytes };
      }
      expect(first.encoding).toBe('base64-utf8-json');
      const chunks = [Buffer.from(first.data, 'base64')];
      let next = first.nextByteOffset;
      while (next !== null) {
        const page = await readPage(readingId, next);
        expect(page.byteOffset).toBe(next);
        if (page.encoding !== 'base64-utf8-json') throw new Error('An export page returned the wrong encoding');
        expect(page.sha256).toBe(first.sha256);
        expect(page.totalBytes).toBe(first.totalBytes);
        chunks.push(Buffer.from(page.data, 'base64'));
        next = page.nextByteOffset;
      }
      const bytes = Buffer.concat(chunks);
      expect(bytes.length).toBe(first.totalBytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(first.sha256);
      return { value: JSON.parse(bytes.toString('utf8')), pageCount: chunks.length, totalBytes: first.totalBytes };
    };
    try {
      const inline = await readPage(reading.id, 0);
      expect(inline).toMatchObject({ encoding: 'json', nextByteOffset: null, data: { readingId: reading.id, checked: { strategy: checked } } });
      const result = await readReceipt(reading.id);
      expect(result.value).toMatchObject({
        goalId: goal.id, readingId: reading.id, interpretation, checkedStatus: 'SELECTED',
        checked: { strategy: checked, status: 'SURVIVED', round: null }, critique,
      });
      expect(JSON.stringify(result.value)).not.toMatch(/UNCHECKED_DRAFT|RAW_PROVIDER_PAYLOAD/);
      await expect(tool.run(args, { principal: outsider } as never)).rejects.toThrow();
      await expect(tool.run({ ...args, goal_id: other.id }, { principal } as never)).rejects.toThrow();

      // The public Goals workflow serializes this ordinary service result as REPORT_JSON.
      const publicReport = await planningReport(goal.id, now);
      expect(publicReport.objectiveLoop).toMatchObject({ readingId: reading.id, verdict: 'PLAN_READY' });
      expect(publicReport).not.toHaveProperty('objectiveReceipt');
      expect(publicReport.objectiveLoop).not.toHaveProperty('receipt');
      expect(JSON.stringify(publicReport)).not.toMatch(/PRIVATE_CHECKED_STRATEGY|PRIVATE_CITATION_REF|PRIVATE_ARCHIVED_CRITIQUE|PRIVATE_INTERPRETATION|UNCHECKED_DRAFT|RAW_PROVIDER_PAYLOAD/);

      const largeCritique = [{ round: 1, findings: [{ strategy: 'S1', detail: 'é💡"\\'.repeat(45_000) }], refuted: [] }];
      const interrupted = {
        goalId: goal.id, inputsDigest: 'private-fixture', verdict: 'DEGRADED' as const, chosenStrategy: null,
        interpretation, strategies: [{
          strategy: checked, status: 'REJECTED', findings: largeCritique[0]!.findings,
          uncritiquedRevision: { key: 'S1', name: 'UNCHECKED_DRAFT' },
        }], critique: largeCritique, decision: {
          suppliedOrdinalRedo: true, checkedRepairContext: 'a'.repeat(64),
          failedRound: { stage: 're-critique', round: 2 }, unavailable: { role: 'CRITIC' },
          iterations: [{ round: 1 }],
        }, calls: { rawProviderData: 'RAW_PROVIDER_PAYLOAD' },
        error: 'RAW_PROVIDER_FAILURE', createdAt: new Date(now.getTime() + 1).toISOString(),
      };
      const { reading: later } = await insertObjectiveReading({ ...interrupted, readingKey: 'later-degraded-receipt' });
      expect(await readReceipt(reading.id)).toEqual(result);
      expect((await readPage(later.id, 0)).encoding).toBe('base64-utf8-json');
      const degraded = await readReceipt(later.id);
      expect(degraded.totalBytes).toBeGreaterThan(256 * 1024);
      expect(degraded.pageCount).toBeGreaterThan(1);
      expect(degraded.value).toMatchObject({ readingId: later.id, chosenStrategy: null, verdict: 'DEGRADED',
        checkedStatus: 'LAST_CHECKED_REJECTED', checked: { strategy: checked, status: 'REJECTED', round: 1 },
        critique: largeCritique,
      });
      expect(JSON.stringify(degraded.value)).not.toMatch(/UNCHECKED_DRAFT|RAW_PROVIDER_(PAYLOAD|FAILURE)/);
      await expect(tool.run({ ...args, objective_reading_id: later.id, byte_offset: degraded.totalBytes }, { principal } as never)).rejects.toThrow();
      await expect(tool.run({ ...args, objective_reading_id: later.id, byte_offset: 12_288 }, { principal: outsider } as never)).rejects.toThrow();

      // A failed-round marker and rejected row alone cannot establish a completed check.
      const { reading: unbound } = await insertObjectiveReading({
        ...interrupted, readingKey: 'missing-completed-critique', critique: [],
        createdAt: new Date(now.getTime() + 2).toISOString(),
      });
      const unavailable = await readReceipt(unbound.id);
      expect(unavailable.value).toMatchObject({ readingId: unbound.id, checkedStatus: 'UNAVAILABLE', checked: null, critique: null });
    } finally {
      await archiveWorkstream(goal.id, 'next test case');
      await archiveWorkstream(other.id, 'next test case');
    }
  }, 120_000);

  it('a pool reading that does not arrive names why capacity is UNKNOWN; a slow one is waited for when the caller allows', async () => {
    const { poolsNow } = await import('../server/services/planning/planningMeter.ts');
    const { forgetUtilization } = await import('../server/services/engineering/watchdog.ts');
    forgetUtilization();
    const failed = await poolsNow(1_000, () => Promise.reject(new Error('pool read refused')));
    expect(failed.pools).toEqual({});
    expect(failed.source).toMatch(/unavailable: the live read failed \(pool read refused\)/);
    forgetUtilization();
    const slow = () => new Promise<never[]>((resolve) => setTimeout(() => resolve([]), 300)).then(() => [
      { pool: 'ROUTINES', capacity: 3, running: 1, waiting: 4, idle: false, because: 't' },
      { pool: 'FREE_LANE', capacity: 2, running: 0, waiting: 1, idle: false, because: 't' },
    ] as never);
    const timedOut = await poolsNow(10, slow);
    expect(timedOut.source).toMatch(/did not finish within 0 s/);
    forgetUtilization();
    const waited = await poolsNow(5_000, slow);
    expect(waited.pools).toEqual({ ROUTINES: { capacity: 3, running: 1, waiting: 4 }, FREE_LANE: { capacity: 2, running: 0, waiting: 1 } });
    forgetUtilization();
  });

  it('a second reviewer holding the review cannot read the first reviewer’s verdict until it records its own; findings are routed and reported', async () => {
    const { createGoal } = await import('../server/services/goals/decide.ts');
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { claimWork, getWorkItem } = await import('../server/repos/workQueue.ts');
    const OBJECTIVE = 'Collect $3,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200.';
    const g = await createGoal({ projectId: world.projectId, objective: OBJECTIVE, actorRef: `person:${world.userId}`, userId: world.userId });
    if (!g.ok) throw new Error(g.reason);
    const goalId = g.goal.id;
    const terms = { targetCents: 300_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30, totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, exposureCapCents: 50_000, proofCondition: 'two paid orders from distinct buyers', ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [] };
    const c = await svc.establishContract({ goalId, words: OBJECTIVE, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-30' }, terms: terms as never, actor: AUTHOR });
    const a = await svc.admitRoutes({
      goalId, actor: AUTHOR,
      routes: [{ title: 'Inventory count for florists', buyerKind: 'B2B', mechanism: 'CAPABILITY_ARBITRAGE', industry: 'florists', payer: 'Independent florists', offer: 'A stock count', price: 750, channel: 'Email to shop owners', performer: 'SUBCONTRACTOR', fulfiller: 'A quoted stock-count contractor', directCost: 150, capital: 150, ownerHoursPerDeal: 0, acquisitionCostPerSale: null, daysToFirstCash: 10, buyerCount: null, volumeBasis: '', assumptions: 'test route', ownerFit: 'no owner work', searches: { price: [], demand: [], volume: [] } }],
    });
    expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
    const ids = a.filed.map((f) => f.id);
    const others = (await svc.accountForIds(goalId)).filter((id) => !ids.includes(id)).map((opportunityId) => ({ opportunityId, why: 'another goal\'s route' }));
    const revision: PlanRevisionInput = {
      goalId, contractDigest: c.contract.digest, parentRevisionId: null, stance: 'CONDITIONAL' as never,
      strategy: { title: 'no plan yet', opportunityIds: [], why: 'conversion unmeasured' }, alternatives: [{ title: 'do nothing', why: 'collects nothing' }],
      steps: [], cash: [], proofDay: null, quantities: [], sources: [], validation: null, excluded: others,
      noPlan: { decisiveGap: 'the buyers’ conversion is unmeasured', resolution: 'measure it', decisiveLinks: ['CONVERSION'], basis: 'MISSING_EVIDENCE' },
      reach: null, answers: [], chain: ids.map((id) => ({ opportunityId: id, missing: ['CONVERSION'] })), resolves: ['CONVERSION'],
    };
    const r = await svc.submitRevision({ revision, actor: AUTHOR, today: '2026-11-30' });
    const item = await svc.requestReview(goalId, r.revision);
    // The first reviewer records its verdict (operator authority).
    await svc.recordReview({ goalId, revisionId: r.revision.revisionId, reviewer: FIRST, verdict: 'REVISE', reasons: 'conversion has no test that decides it', findings: ['no decisive test'] });
    // The second reviewer takes the review item through the queue.
    const second = await createWorker({ name: `cycle-second-${Date.now()}`, displayName: 'Second reviewer', createdByType: 'HUMAN', createdById: world.userId } as never);
    const binId = (await getWorkItem(item.id))!.binId!;
    const [held] = await claimWork({ workerId: second.id, limit: 1, scopes: [{ projectId: world.projectId, scopes: ['project:read', 'queue:claim', 'queue:complete'] }], bin: { id: binId, orchestrationId: null } });
    expect(held?.workItemId).toBe(item.id);
    expect(await svc.blindReviewOf(goalId, second.id)).toBe(r.revision.revisionId);
    const state = await svc.planningState(goalId);
    const seen = reviewsVisibleTo(state.reviews, second.id, r.revision.revisionId);
    expect(state.reviews.some((x) => x.reviewer.id === FIRST.id)).toBe(true);
    expect(seen.withheld).toBe(1);
    expect(seen.reviews.some((x) => x.reviewer.id === FIRST.id)).toBe(false);
    // The author, reading as itself, is not blinded.
    expect(await svc.blindReviewOf(goalId, 'cycle-author')).toBeNull();
    // Once the second reviewer has recorded its own, the window closes and it sees the first one's verdict.
    await svc.recordReview({ goalId, revisionId: r.revision.revisionId, reviewer: { kind: 'MODEL', id: `${second.id}/s`, model: 'claude-opus-5-5' }, verdict: 'REVISE', reasons: 'independently: the test is not decisive', findings: [] });
    expect(await svc.blindReviewOf(goalId, second.id)).toBeNull();

    // The report connects it: the check's findings routed to return paths, time per stage, the forecast's basis.
    const { planningReport } = await import('../server/services/planning/planningMeter.ts');
    const report = await planningReport(goalId);
    expect(report.findings.routed.length).toBeGreaterThan(0);
    expect(report.findings.routed.every((f) => Object.values(RETURN_PATH).includes(f.path as never))).toBe(true);
    expect(report.time.stages.map((s) => s.workType)).toContain('PLAN_REVIEW');
    expect(report.status.running.map((x) => x.id)).toContain(item.id);
    expect(report.errors).toEqual([]);
    const f = report.forecast as Exclude<typeof report.forecast, { error: string }>;
    expect(['FORECAST', 'UNKNOWN']).toContain(f.knownWork.kind);
    // The objective is not met, so its outcome forecast is never the queue drain.
    expect(f.outcome.scope).toMatch(/requested planning outcome/);
    expect(report.progress.readiness.outcome).toBe('NOT_ACHIEVED');
    // The pools are read now; the test world has no utilization reading, so capacity is said to be unknown, not assumed.
    expect(Object.keys(report.compute.pools)).toEqual(['ROUTINES', 'FREE_LANE']);
    for (const f of figures(report)) expect(['MEASURED', 'DERIVED', 'FORECAST', 'UNKNOWN']).toContain(f.kind);
  }, 300_000);
});
