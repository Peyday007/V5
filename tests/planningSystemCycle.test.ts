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
  planningMeter,
  repairsAcross,
  routeFinding,
  type Finding,
  type MeterInput,
} from '../server/domain/planningCycle.ts';
import { reviewsVisibleTo, type PlanExecutor } from '../server/domain/planReady.ts';
import { contractMismatches, financialQualification, type PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import { planningDefectWeaknesses, METRIC_KEYS } from '../server/domain/improvement.ts';
import { NETWORK_VOLUME_USD_PER_GB_MONTH, RECIPES, podSpec, podVolume, retainedStorageUsdPerMonth } from '../server/services/cheap/runpodRestore.ts';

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
    samples: [], capacity: {}, gpu: null, subscriptionUsdPerMonth: null, routed: [], repairs: [], history: [], reliability: null, ...over,
  };
}
const samples = (kind: string, minutes: number[]) => minutes.map((m) => ({ kind, minutes: m, failed: false, source: `work_items ${kind}` }));
function figures(x: unknown, out: { kind: string; source: string }[] = []): { kind: string; source: string }[] {
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    if ('kind' in o && 'source' in o && 'unit' in o) out.push({ kind: String(o['kind']), source: String(o['source']) });
    else for (const v of Object.values(o)) figures(v, out);
  }
  return out;
}

describe('the planning meter and forecast', () => {
  it('reports time per stage, status and progress, each figure with its kind and source', () => {
    const m = planningMeter(meterInput({
      items: [
        { id: 'w1', workType: 'PLAN_REVIEW', state: 'SUCCEEDED', createdAt: at(0), leasedAt: at(30), completedAt: at(50), attempts: 2, workerId: 'r', failure: null },
        { id: 'w2', workType: 'PLAN_VERIFY', state: 'FAILED', createdAt: at(0), leasedAt: at(5), completedAt: at(15), attempts: 3, workerId: 'v', failure: 'PROVIDER' },
        { id: 'w3', workType: 'PLAN_CONTINUE', state: 'QUEUED', createdAt: at(500), leasedAt: null, completedAt: null, attempts: 0, workerId: null, failure: null },
      ],
      continuation: { status: 'BLOCKED', reason: 'contact authority', actions: [{ key: 'auth', kind: 'OWNER_AUTHORIZATION', state: 'BLOCKED', why: 'needs CONTACT_BUYER', dependency: { resumeWhen: 'the owner grants CONTACT_BUYER' } }] },
    }));
    const review = m.time.stages.find((s) => s.workType === 'PLAN_REVIEW')!;
    expect(review.activeMin).toMatchObject({ value: 20, kind: 'MEASURED' });
    expect(review.queueMin).toMatchObject({ value: 30, kind: 'MEASURED' });
    expect(review.retries.value).toBe(1);
    expect(m.time.loopMin).toMatchObject({ value: 600, kind: 'DERIVED' });
    expect(m.status.queued).toHaveLength(1);
    expect(m.status.blocked[0]).toMatchObject({ resumeWhen: 'the owner grants CONTACT_BUYER' });
    expect(m.failures).toEqual([{ id: 'w2', workType: 'PLAN_VERIFY', cause: 'PROVIDER' }]);
    expect(m.time.externalWaits.map((w) => w.kind)).toEqual(['OWNER_AUTHORIZATION']);
    for (const f of figures(m)) {
      expect(['MEASURED', 'DERIVED', 'FORECAST', 'UNKNOWN']).toContain(f.kind);
      expect(f.source.length).toBeGreaterThan(3);
    }
  });

  it('keeps actual charges apart from estimates, never invoices an estimate, never divides the subscription per goal', () => {
    const m = planningMeter(meterInput({ gpu: { status: 'RUNNING', usdPerHour: 0.59, spentUsd24h: 3.2, storageUsdPerMonth: 7, source: 'RUNPOD_POD samples' } }));
    expect(m.compute.gpu.actualSpend24h).toMatchObject({ value: 3.2, kind: 'MEASURED' });
    expect(m.compute.gpu.retainedStoragePerMonth).toMatchObject({ value: 7, kind: 'MEASURED' });
    expect(m.compute.subscription).toMatchObject({ value: null, kind: 'UNKNOWN' });
    expect(m.compute.estimatedModelUsage).toMatchObject({ value: null, kind: 'UNKNOWN' });
    expect(m.compute.subscription.source).toMatch(/never divided per goal/);
  });

  it('keeps this plan’s readiness apart from Brain’s general planning reliability', () => {
    const m = planningMeter(meterInput({ reliability: { score: 27, of: 30, source: 'bench planningReliability run X' } }));
    expect(m.progress.readiness).toMatchObject({ goalStatus: 'NO_PUBLISHED_PLAN', satisfiesObjective: false });
    expect(m.progress.generalReliability).toMatchObject({ value: 0.9, kind: 'DERIVED', source: 'bench planningReliability run X' });
  });

  it('completed tasks with an unresolved delivery dependency are not the outcome', () => {
    const m = planningMeter(meterInput({
      items: [{ id: 'w1', workType: 'PLAN_CONTINUE', state: 'SUCCEEDED', createdAt: at(0), leasedAt: at(1), completedAt: at(9), attempts: 1, workerId: 'a', failure: null }],
      continuation: { status: 'ACTIVE', reason: 'fulfilment unverified', actions: [{ key: 'alt:fulfil', kind: 'EVALUATE_ALTERNATIVE', state: 'READY', why: 'no established fulfiller' }] },
    }));
    expect(m.status.completeItems).toBe(1);
    expect(m.progress.readiness.satisfiesObjective).toBe(false);
    expect(m.progress.remaining).toEqual([expect.objectContaining({ kind: 'EVALUATE_ALTERNATIVE', state: 'READY' })]);
  });

  it('with no performance data the finish is UNKNOWN and names the smallest calibration — no default, no factor', () => {
    const remaining = [{ key: 'q1', kind: 'RESEARCH_QUESTION', state: 'READY', why: 'price unknown' }, { key: 'rv', kind: 'REVIEW_REVISION', state: 'WAITING', why: 'review' }];
    const f = forecastCompletion(meterInput({ samples: samples('RESEARCH', [20]) }), remaining);
    expect(f.predictedFinish).toMatchObject({ at: null, kind: 'UNKNOWN' });
    expect(f.calibration).toEqual(expect.arrayContaining([expect.stringMatching(/complete 2 more RESEARCH/), expect.stringMatching(/complete 3 more PLAN_REVIEW/)]));
    expect(f.whatIf.every((w) => w.timeSavedMin.kind === 'UNKNOWN')).toBe(true);
  });

  it('with measured durations: a forecast with basis, uncertainty and bottleneck, the deadline kept apart, and the compute what-if', () => {
    const remaining = [1, 2, 3, 4].map((i) => ({ key: `q${i}`, kind: 'RESEARCH_QUESTION', state: 'READY', why: 'x' })).concat([{ key: 'rv', kind: 'REVIEW_REVISION', state: 'WAITING', why: 'review' }]);
    const input = meterInput({
      samples: [...samples('RESEARCH', [30, 30, 30, 40]), ...samples('PLAN_REVIEW', [10, 10, 12])],
      capacity: { RESEARCH: 1, PLAN_REVIEW: 1 },
      contract: { targetCents: null, windowDays: 14, deadline: '2026-12-14T00:00:00.000Z' },
      gpu: { status: 'RUNNING', usdPerHour: 0.59, spentUsd24h: 1, storageUsdPerMonth: null, source: 'samples' },
    });
    const f = forecastCompletion(input, remaining);
    expect(f.predictedFinish.kind).toBe('FORECAST');
    expect(f.predictedFinish.at).not.toBe('2026-12-14T00:00:00.000Z');
    expect(f.requestedDeadline).toMatchObject({ at: '2026-12-14T00:00:00.000Z', source: expect.stringMatching(/never moved/) });
    expect(f.bottleneck).toBe('RESEARCH');
    expect(f.uncertainty!.optimisticMin.value!).toBeLessThan(f.uncertainty!.plannedMin.value!);
    expect(f.constraints).toMatchObject({ computeAccelerable: ['RESEARCH'], subscriptionBound: ['PLAN_REVIEW'] });
    const more = f.whatIf.find((w) => w.change === '+1 worker on RESEARCH')!;
    expect(more.current).toBe('1 worker(s) on RESEARCH');
    expect(more.timeSavedMin.value!).toBeGreaterThan(0);
    expect(more.addedCost.kind).toBe('FORECAST');
    expect(more.supportingMeasurements).toMatch(/4 completed RESEARCH/);
    expect(f.whatIf.find((w) => w.change === '+1 worker on PLAN_REVIEW')!.addedCost.kind).toBe('UNKNOWN');
    // Earlier forecasts that ran 1.5× short correct this one, from three finished goals or more.
    const corrected = forecastCompletion({ ...input, history: [1, 2, 3].map((i) => ({ goalId: `g${i}`, forecastMin: 100, actualMin: 150 })) }, remaining);
    expect(corrected.biasCorrection).toMatchObject({ value: 1.5, kind: 'MEASURED' });
    expect(Date.parse(corrected.predictedFinish.at!)).toBeGreaterThan(Date.parse(f.predictedFinish.at!));
  });

  it('a search waiting only on the owner has an UNKNOWN finish that says what it waits on', () => {
    const f = forecastCompletion(meterInput(), [{ key: 'a', kind: 'OWNER_AUTHORIZATION', state: 'BLOCKED', why: 'contact' }]);
    expect(f.predictedFinish).toMatchObject({ at: null, kind: 'UNKNOWN', source: expect.stringMatching(/external/) });
    expect(f.bottleneck).toBe('EXTERNAL');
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
    // The report reads it: no requested deadline invented, readiness reported, every figure labelled.
    const { planningReport } = await import('../server/services/planning/planningMeter.ts');
    const report = await planningReport(goalId);
    expect(report.forecast.requestedDeadline).toMatchObject({ at: null, kind: 'UNKNOWN' });
    expect(report.progress.readiness.goalStatus).toBe('NO_PUBLISHED_PLAN');
    await (await import('../server/repos/register.ts')).archiveWorkstream(goalId, 'next test case');
  }, 300_000);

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
    expect(['FORECAST', 'UNKNOWN', 'DERIVED']).toContain(report.forecast.predictedFinish.kind);
    for (const f of figures(report)) expect(['MEASURED', 'DERIVED', 'FORECAST', 'UNKNOWN']).toContain(f.kind);
  }, 300_000);
});
