/**
 * The owner's hourly operations report (owner, 2026-11-13): built from real rows, honest about
 * what is unmeasured, ranking real bottlenecks, and delivered in the owner's conversation through
 * the existing owner-notice path — once per hour, newest only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createWorkstream } from '../server/repos/register.ts';
import { finishOperatorRun, startOperatorRun } from '../server/repos/operator.ts';
import { recordEvent } from '../server/repos/events.ts';
import { bottlenecks, renderReport, scalingDecisions, timeToPlan, type OpsWindow, type PlanReadingFacts, type QueueReading } from '../server/domain/operationsReport.ts';

const q = (over: Partial<QueueReading> = {}): QueueReading => ({ queued: 0, running: 0, blocked: 0, completed: 0, failed: 0, oldestWaitMin: null, avgWaitMin: null, ...over });

function win(over: Partial<OpsWindow> = {}): OpsWindow {
  return {
    start: '2026-11-13T10:00:00.000Z',
    end: '2026-11-13T11:00:00.000Z',
    hermes: {
      runsStarted: 2, runsDone: 1, runsFailed: 1, models: ['free-router'], toolCalls: 12, toolCallsFailed: 2,
      toolsByName: { brain_operator_goal: { ok: 3, failed: 0 } }, runMinutes: 30, lostMinutes: 10, failureReasons: { model: 1 },
      decisions: 1, decisionsByKind: { RESEARCH: 1 }, challenged: 1, actionsExecuted: 1, commissioned: 0, reprioritized: 0,
      strategyChanges: 0, outcomesResolved: 0, outcomesNotResolved: 0, verifications: 0, lessons: 1,
      goalsInspected: 3, problemsIdentified: 1, outcomesReceived: 0, repeatedToolFailures: { brain_operator_goal_plan: 2 },
    },
    pipeline: { opportunitiesDiscovered: 4, opportunitiesQualified: 1, researchCompleted: 3, researchFailed: 1, strategiesConstructed: 2, evaluationsCompleted: 1, evaluationsFailed: 0, evidenceValidated: 3, planReadings: 1, plansAccepted: 0, executionStarted: 0, leadsPrepared: 5, repliesReceived: 1 },
    queues: { research: q({ queued: 5, running: 2, completed: 3, failed: 1, oldestWaitMin: 90, avgWaitMin: 40 }), coding: q(), factoryUnits: q(), otherWork: q() },
    factory: { campaignsActive: 1, campaignsBlocked: 0, campaignsCompleted: 0, workers: [{ name: 'claude-1', modelClass: 'STRONGEST', availability: 'AVAILABLE', maxConcurrency: 2, leased: 2, rateLimited: false }], waitingByClass: {} },
    models: { researchJobsByModel: { opus: { done: 3, failed: 1, avgSeconds: 120 } }, cheapCallsByModel: { qwen: { ok: 40, failed: 2 } } },
    money: { collectedCents: 0, spentCents: 0, spendHeldMicros: null, spendCeilingMicros: null },
    incidents: [],
    integrationFailures: [],
    ...over,
  };
}

function plan(over: Partial<PlanReadingFacts> = {}): PlanReadingFacts {
  return {
    goalId: 'wst_x', goalTitle: '$10K in 30 days', readAt: '2026-11-13T10:30:00.000Z', verdict: 'NEEDS_EVIDENCE', acceptance: 'CANDIDATE_ONLY',
    candidate: 'Dental audits + referrals', reach: 0.009, reachBasis: 'COVERAGE', lowerBound: null, required: 0.9, settledP50: 2400,
    shortfalls: ['the reach is coverage of assumed inputs, not a probability', 'reply rate measured at 0.37%'], binding: 'reply rate',
    targetCents: 1_000_000, remainingCents: 1_000_000, collectedCents: 0, daysLeft: 26, capitalCeilingCents: 300_000,
    nextTest: { test: 'Send 200 offers and measure replies', by: 'BRAIN', blocker: null }, personBlockers: [],
    ...over,
  };
}

describe('the bottlenecks are real and ranked: the plan first, then what holds the work that would move it', () => {
  it('leads with the plan shortfall and its binding factor, then failing Hermes runs', () => {
    const b = bottlenecks(win({ hermes: { ...win().hermes, runsStarted: 4, runsFailed: 3, failureReasons: { model: 3 } } }), plan());
    expect(b[0]!.key).toBe('plan:reply rate');
    expect(b[0]!.cause).toContain('reply rate');
    expect(b[1]!.key).toBe('hermes:failing:model');
    expect(b[1]!.evidence).toContain('model ×3');
  });

  it('tells a scheduling fault (work waits beside free workers) from a capacity fault', () => {
    const waiting = { factoryUnits: q({ queued: 4, oldestWaitMin: 120 }) };
    const healthy = { ...win().hermes, runsFailed: 0, failureReasons: {} };
    const scheduling = bottlenecks(win({ hermes: healthy, queues: { ...win().queues, ...waiting }, factory: { ...win().factory, workers: [{ name: 'w', modelClass: 'FAST', availability: 'AVAILABLE', maxConcurrency: 2, leased: 0, rateLimited: false }] } }), null);
    expect(scheduling[0]!.key).toBe('factory:scheduling');
    const capacity = bottlenecks(win({ hermes: healthy, queues: { ...win().queues, ...waiting } }), null);
    expect(capacity[0]!.key).toBe('factory:capacity');
  });

  it('flags a bottleneck that survived three reports for a new diagnosis, not the same fix', () => {
    const b = bottlenecks(win(), plan(), { 'plan:reply rate': 3 });
    expect(b[0]!.intervention).toMatch(/^Survived 3 reports unchanged — reconsider the diagnosis/);
  });
});

describe('scaling calls are made only as far as the rows support them', () => {
  it('says NO to more agents when work waits beside free workers, YES only when every capable worker is saturated for an hour', () => {
    const waiting = { ...win().queues, factoryUnits: q({ queued: 3, oldestWaitMin: 90 }) };
    expect(scalingDecisions(win({ queues: waiting, factory: { ...win().factory, workers: [{ name: 'w', modelClass: 'FAST', availability: 'AVAILABLE', maxConcurrency: 2, leased: 1, rateLimited: false }] } }), null).agents.call).toBe('NO');
    // YES only once the pools were read and none is idle beside work (owner, 2026-11-23).
    const pools = [{ pool: 'FACTORY', waiting: 3, running: 2, capacity: 2, idle: false }];
    expect(scalingDecisions(win({ queues: waiting, pools, factory: { ...win().factory, waitingByClass: { STRONGEST: 3 } } }), null).agents.call).toBe('YES');
    expect(scalingDecisions(win({ queues: waiting, factory: { ...win().factory, waitingByClass: { STRONGEST: 3 } } }), null).agents.call).toBe('NO');
    expect(scalingDecisions(win(), null).agents.call).toBe('NO');
  });

  it('never calls for a stronger model, GPU or capital the rows do not show is the limit', () => {
    const calls = scalingDecisions(win({ hermes: { ...win().hermes, runsFailed: 1, failureReasons: { brain: 1 } } }), plan());
    expect(calls.model.call).toBe('NO');
    expect(calls.gpu.call).toBe('NO');
    expect(calls.capital.call).toBe('NO');
    expect(scalingDecisions(win({ hermes: { ...win().hermes, runsStarted: 4, runsFailed: 3, failureReasons: { model: 3 } } }), plan()).model.call).toBe('YES');
  });
});

describe('the time to a qualifying plan is never invented', () => {
  it('is unknown, with the reason and what would resolve it, while the reach is coverage', () => {
    const t = timeToPlan([{ at: '2026-11-13T09:00:00Z', reach: 0.009, basis: 'COVERAGE', lowerBound: null }], 0.9);
    expect(t.eta).toBeNull();
    expect(t.why).toMatch(/Cannot be estimated.*coverage.*What would resolve it/);
  });

  it('is a stated rate only when a probability lower bound rises across readings', () => {
    const t = timeToPlan([
      { at: '2026-11-13T00:00:00Z', reach: 0.5, basis: 'PROBABILITY', lowerBound: 0.4 },
      { at: '2026-11-13T10:00:00Z', reach: 0.6, basis: 'PROBABILITY', lowerBound: 0.5 },
    ], 0.9);
    expect(t.eta).toBe('~40 h at the last 10 h\'s rate');
    expect(timeToPlan([
      { at: '2026-11-13T00:00:00Z', reach: 0.5, basis: 'PROBABILITY', lowerBound: 0.5 },
      { at: '2026-11-13T10:00:00Z', reach: 0.5, basis: 'PROBABILITY', lowerBound: 0.5 },
    ], 0.9).eta).toBeNull();
  });
});

describe('the report', () => {
  it('opens with the executive summary and carries every section the owner listed, explaining why nothing moved', () => {
    const r = renderReport({
      hourEnding: '2026-11-13T11:00:00.000Z', now: win(), prev: win({ pipeline: { ...win().pipeline, researchCompleted: 1 } }), baseline: { hours: 5, pipeline: win().pipeline }, partial: [],
      plan: plan(), planPrev: plan(), planHistory: [], hermesSummary: 'Inspected the goal; recorded a lesson.', openEngineering: [], persistence: {}, lastKeys: ['hermes:inactive'],
      ownerOpportunities: [], unmeasured: ['per-call token counts'],
    });
    expect(r.text.startsWith('BRAIN — $10K PLAN OPERATIONS REPORT\nHour ending: 2026-11-13T11:00:00.000Z\n\n$10K PLAN — ACTIVE BOTTLENECK ELIMINATION')).toBe(true);
    for (const s of ['Plan readiness:', 'Main remaining constraint:', 'Constraints eliminated this hour: hermes:inactive', 'Work being performed right now:', 'Independent fixes running simultaneously:', 'Resource or intelligence bottlenecks:', 'Initiated by Hermes without being asked:', 'What actually improved:', 'Would agents, compute or capital accelerate it:', 'Remaining time to a qualifying plan:', '$10K PLAN DEVELOPMENT', 'Pipeline (this hour', 'HERMES PERFORMANCE', 'Runs / actions / real outcomes:', 'A thought:', 'B decided:', 'C executed:', 'D improved:', 'PIPELINE PERFORMANCE', 'RESOURCE UTILIZATION', 'TOP 3 BOTTLENECKS', 'SCALING DECISIONS', 'MORE AGENTS:', 'STRONGER MODEL:', 'MORE GPU CAPACITY:', 'MORE RESEARCH CAPACITY:', 'MORE FINANCIAL CAPITAL:', "HERMES' NEXT ACTIONS", 'OWNER OPPORTUNITIES', 'NONE.', 'MODEL ADEQUACY', 'ENGINEERING CAPACITY', 'INTERVENTION TRACKING', 'resolved hermes:inactive', 'Goals inspected 3', 'brain_operator_goal_plan ×2', 'Customer acquisition:', 'Goal-advancing this hour:', 'Estimated improvement:', 'Stronger model?', 'Scarce capabilities:', 'Not instrumented (stated, not estimated): per-call token counts']) {
      expect(r.text).toContain(s);
    }
    expect(r.text).toContain('Plan reach did not move because its binding factor (reply rate) received no new evidence');
    expect(r.text).toContain('expected revenue is not collected revenue');
    expect(r.text).toContain('coverage of assumed inputs, not a probability');
    expect(r.text).not.toContain('Nothing to announce');
    expect(r.text).toContain('research done 3 (+2)');
    expect(r.text).not.toContain('PARTIAL REPORT');
  });

  it('shows the four capacity pools, so an empty worker table or cheap lane is not read as missing capacity (2026-11-23)', () => {
    const now = win({ pools: [
      { pool: 'ROUTINES', waiting: 1, running: 0, capacity: 12, idle: true },
      { pool: 'FREE_LANE', waiting: 153, running: 32, capacity: 42, idle: false },
      { pool: 'FACTORY', waiting: 1, running: 0, capacity: 2, idle: true },
    ] });
    const r = renderReport({
      hourEnding: '2026-11-23T21:00:00.000Z', now, prev: win(), baseline: { hours: 5, pipeline: win().pipeline }, partial: [],
      plan: plan(), planPrev: plan(), planHistory: [], hermesSummary: '', openEngineering: [], persistence: {}, lastKeys: [],
      ownerOpportunities: [], unmeasured: [],
    });
    // Each pool says what it counts (2026-12-01): routines are cloud sessions against a fleet target, the free lane is
    // server workers against a controller target, and an idle pool is named in "Idle or constrained".
    expect(r.text).toContain('Capacity pools (brain_operator_capacity');
    expect(r.text).toContain('- ROUTINES — Claude Code routines (cloud sessions fired by the dispatcher, not Brain server workers): leased bins / configured fleet target: 0 running / 12, 1 waiting, IDLE beside waiting work');
    expect(r.text).toContain('- FREE_LANE — server workers inside the Brain process');
    expect(r.text).toMatch(/Idle or constrained: ROUTINES idle beside 1 waiting/);
    expect(r.text).toContain('Cheap screening lane (GPU calls outside the free lane)');
    expect(r.text).toContain('Factory workers (registered-worker table; Factory surfaces are counted in the pools above)');
    // Owner, 2026-11-23: no subscription is proposed while existing capacity sits idle beside work.
    expect(r.text).toMatch(/MORE AGENTS: NO — No purchase: existing capacity is idle beside waiting work/);
    expect(r.text).not.toMatch(/MORE RESEARCH CAPACITY: YES/);
  });

  it('publishes a partial report that names what it could not read and shows those figures as n/a, never as zero', () => {
    const now = win();
    now.hermes.runsStarted = Number.NaN;
    now.pipeline.researchCompleted = Number.NaN;
    const r = renderReport({
      hourEnding: '2026-11-13T11:00:00.000Z', now, prev: null, baseline: null, partial: ['operator runs (could not be read)', 'research fragments (skipped: the report\'s read budget ran out)'],
      plan: plan(), planPrev: null, planHistory: [], hermesSummary: null, openEngineering: [], persistence: {}, lastKeys: [], ownerOpportunities: [], unmeasured: [],
    });
    expect(r.text.split('\n')[2]).toBe("PARTIAL REPORT — not readable this hour: operator runs (could not be read); research fragments (skipped: the report's read budget ran out). Those figures show as n/a, never as zero.");
    expect(r.text).toContain('research done n/a');
    expect(r.text).toContain('Runs / actions / real outcomes: n/a started');
    expect(r.text).toContain('no previous hour measured');
    expect(r.text).toContain('no earlier reports yet');
    expect(r.text).not.toContain('NaN');
  });

  it('says UNKNOWN, naming the unread reads, for a conclusion whose inputs the budget skipped (production, 2026-12-03T07:00Z)', () => {
    // The production hour: operator runs and events were read (2 runs, both done, 15/20 tool calls); these 35 were
    // skipped and fell back to empty lists, no plan and n/a counts.
    const now = win({ factory: { campaignsActive: 0, campaignsBlocked: 0, campaignsCompleted: 0, workers: [], waitingByClass: {} }, integrationFailures: [] });
    Object.assign(now.hermes, { runsStarted: 2, runsDone: 2, runsFailed: 0, toolCalls: 20, toolCallsFailed: 5, failureReasons: {} });
    now.queues.research = q({ queued: Number.NaN, running: Number.NaN, completed: Number.NaN, failed: Number.NaN });
    now.models.cheapCallsByModel = {};
    const skipped = ['operator lessons', 'opportunities', 'qualified opportunities', 'research fragments', 'failed research', 'validated evidence', 'scenario runs', 'failed scenario runs', 'constructions', 'plan readings', 'opportunities in execution', 'sales leads', 'sales replies', 'research work items', 'research bins', 'coding bins', 'other work items', 'factory units', 'factory campaigns', 'factory workers', 'worker leases', 'capacity pools', 'research jobs', 'cheap-lane calls', 'collected money', 'spent money', 'spend ledger', 'infrastructure incidents', 'integration events', 'report goal', 'plan reading', 'last operator run', 'operator tool access', 'serving process', 'open engineering']
      .map((w) => `${w} (skipped: the report's read budget ran out)`);
    expect(skipped).toHaveLength(35);
    const r = renderReport({
      hourEnding: '2026-12-03T07:00:00.000Z', now, prev: null, baseline: null, partial: skipped,
      plan: null, planPrev: null, planHistory: [], hermesSummary: null, openEngineering: [], persistence: {}, lastKeys: [], ownerOpportunities: [], unmeasured: [],
    });
    expect(r.text).not.toContain('None the rows identify');
    expect(r.text).not.toContain('none identified from the rows');
    expect(r.text).toMatch(/TOP 3 BOTTLENECKS\nUNKNOWN — not computed: its inputs were not read this hour \(report goal, plan reading, factory units/);
    expect(r.text).toMatch(/Main remaining constraint: UNKNOWN — .*plan reading/);
    expect(r.text).toMatch(/STRONGER MODEL: UNKNOWN — 2 run\(s\) completed with 15\/20 tool calls succeeding; whether the plan's shortfall is reasoning is not computed: its inputs were not read this hour \(report goal, plan reading\)/);
    expect(r.text).toContain('MORE RESEARCH CAPACITY: UNKNOWN — not computed: its inputs were not read this hour (report goal, plan reading, capacity pools, research work items, research bins)');
    expect(r.text).toContain('MORE FINANCIAL CAPITAL: UNKNOWN — not computed: its inputs were not read this hour (report goal, plan reading)');
    expect(r.text).toMatch(/MORE AGENTS: UNKNOWN/);
    expect(r.text).toMatch(/MORE GPU CAPACITY: UNKNOWN/);
    expect(r.text).not.toMatch(/(STRONGER MODEL|MORE RESEARCH CAPACITY|MORE FINANCIAL CAPITAL|MORE AGENTS): NO/);
  });

  it('keeps a call whose inputs were all read even when unrelated reads were skipped', () => {
    const r = renderReport({
      hourEnding: '2026-11-13T11:00:00.000Z', now: win(), prev: null, baseline: null, partial: ["sales replies (skipped: the report's read budget ran out)"],
      plan: plan(), planPrev: null, planHistory: [], hermesSummary: null, openEngineering: [], persistence: {}, lastKeys: [], ownerOpportunities: [], unmeasured: [],
    });
    expect(r.text).not.toContain('UNKNOWN');
  });

  it('keeps a stronger-model YES drawn from failing runs that were read, with the plan unread', () => {
    const now = win();
    Object.assign(now.hermes, { runsStarted: 2, runsDone: 0, runsFailed: 2, failureReasons: { model: 2 } });
    const r = renderReport({
      hourEnding: '2026-12-03T06:00:00.000Z', now, prev: null, baseline: null, partial: ["plan reading (skipped: the report's read budget ran out)"],
      plan: null, planPrev: null, planHistory: [], hermesSummary: null, openEngineering: [], persistence: {}, lastKeys: [], ownerOpportunities: [], unmeasured: [],
    });
    expect(r.text).toMatch(/STRONGER MODEL: YES/);
  });
});

/* ------------------------------------------------------------------------- */
/* On real rows                                                               */
/* ------------------------------------------------------------------------- */

describe('built from production rows, recorded once an hour, and read by the owner\'s conversation', () => {
  let projectId = '';
  let goalId = '';
  const reader = () => ({
    type: 'WORKER', id: 'wkr_c', handle: 'worker-05', displayName: 'worker-05', isBrainAdmin: false, mustChangePassword: false,
    credentialId: 'cred_x', authMethod: 'OAUTH_BEARER', requestId: 'req_x',
    memberships: [{ projectId, principalType: 'WORKER', principalId: 'wkr_c', role: null, scopes: ['project:read', 'checkpoints:write'], active: true }],
  }) as unknown as import('../server/domain/types.ts').Principal;
  const tool = async (name: string, args: Record<string, unknown>) => {
    const { findTool } = await import('../server/mcp/tools.ts');
    return (await findTool(name)!.run(args, { principal: reader() } as never)).value as Record<string, unknown>;
  };

  beforeEach(async () => {
    // The pools are the watchdog's reading, not this report's statements (its own suite pins it).
    (await import('../server/services/operator/operationsReport.ts')).setPoolReaderForTests(async () => [{ pool: 'ROUTINES', waiting: 0, running: 0, capacity: 12, idle: false }]);
    ({ project: { id: projectId } } = await freshProject());
    goalId = (await createWorkstream({ projectId, title: 'Collect $10,000 in 30 days', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: null })).id;
    await getDb().run('UPDATE workstreams SET target_metric = ?, target_amount_cents = ?, capital_ceiling_cents = ?, target_project_id = ? WHERE id = ?', ['SETTLED_CASH', 1_000_000, 300_000, projectId, goalId]);
  });

  it('counts what actually happened: Hermes runs, failures and their reason, decisions, and the plan reading', async () => {
    const ok = await startOperatorRun('free-router');
    await finishOperatorRun({ id: ok.id, state: 'DONE', summary: 'Inspected the goal.', toolCalls: [{ tool: 'brain_operator_goal', ok: true }, { tool: 'brain_operator_continue_idle', ok: true }], error: null });
    const bad = await startOperatorRun('free-router → runpod');
    await finishOperatorRun({ id: bad.id, state: 'FAILED', summary: null, toolCalls: [], error: '429 rate limit from the free router' });
    await recordEvent({ projectId, entityType: 'PROJECT', entityId: 'opd_1', eventType: 'OPERATOR_DECISION', payload: { input: { kind: 'RESEARCH' }, challenge: { verdict: 'PROCEED' } } });
    await getDb().run(
      `INSERT INTO goal_plan_readings (id, workstream_id, digest, scenario_model_id, scenario_run_id, verdict, chosen_strategy, strategies, next_test, forecast, created_at) VALUES (?, ?, ?, NULL, NULL, ?, NULL, '[]', ?, ?, ?)`,
      ['gpr_1', goalId, 'd1', 'NEEDS_EVIDENCE', JSON.stringify({ test: 'Send 200 offers', by: 'BRAIN', blocker: null }),
        JSON.stringify({ acceptance: { status: 'CANDIDATE_ONLY', required: 0.9, probability: null, candidate: { label: 'Dental audits', reach: 0.009, reachBasis: 'COVERAGE', settledP50: 2400 }, shortfalls: ['the reach is coverage, not a probability'] }, remainingCents: 1_000_000, daysLeft: 26, reconstruction: { binding: 'reply rate' } }),
        new Date().toISOString()],
    );
    const { buildOperationsReport } = await import('../server/services/operator/operationsReport.ts');
    const report = await buildOperationsReport(Date.now() + 3_600_000, goalId);
    expect(report.text).toContain('Runs / actions / real outcomes: 2 started, 1 done, 1 failed / 1 executed / 0 improved');
    expect(report.text).toContain('rate_limit ×1');
    expect(report.text).toContain('Decisions by kind: RESEARCH 1');
    expect(report.text).toContain('Best evidence-backed candidate: Dental audits');
    expect(report.text).toContain('Failed acceptance conditions: the reach is coverage, not a probability');
    expect(report.text).toContain('Next action for acceptance: Send 200 offers (BRAIN)');
    expect(report.bottleneckKeys[0]).toBe('plan:reply rate');
  });

  it('counts as eligible only the Factory units the line could run, and every other READY unit under why it is not (2026-12-03)', async () => {
    const { ensureChangeRequest, ensureCampaign, ensureUnit } = await import('../server/repos/factory.ts');
    const { readWindow } = await import('../server/services/operator/operationsReport.ts');
    const campaignWithReadyUnit = async (label: string, state: string, mode: 'REMOTE' | 'LOCAL') => {
      const { changeRequest } = await ensureChangeRequest({
        projectId, submissionKey: `ops-${label}-${Math.random().toString(36).slice(2)}`, objective: `objective ${label}`, expectedOutcome: 'lands',
        nonGoals: [], acceptanceConditions: [{ id: 'A01', statement: 'works', verification: 'npm test', mandatory: true }],
        repository: 'https://github.com/example/repo', repositoryRoot: '', baseBranch: 'main', baseSha: 'a'.repeat(40), environment: 'LOCAL',
        riskClass: 'LOW', mutationScope: ['**'], deploymentPolicy: 'NONE', rollbackRequirement: 'revert', verificationCommands: ['npm test'],
      });
      const { campaign } = await ensureCampaign({ changeRequestId: changeRequest.id, projectId, baseSha: 'a'.repeat(40), laneTarget: 1, laneTargetReason: 'test', executionMode: mode });
      await ensureUnit({
        campaignId: campaign.id, unitKey: label, kind: 'IMPLEMENTATION', role: 'IMPLEMENTER', title: label, objective: `Implement ${label}.`,
        acceptance: ['works'], ownedPaths: [`src/${label}.ts`], requiredContext: [], verification: ['npm test'], expectedArtifact: 'code',
        risk: 'LOW', criticalPath: false, priority: 5, modelClass: 'STRONGEST', state: 'READY',
      });
      await getDb().run('UPDATE factory_campaigns SET state = ? WHERE id = ?', [state, campaign.id]);
    };
    const nowMs = Date.now();
    const read = () => readWindow(new Date(nowMs - 3_600_000).toISOString(), new Date(nowMs).toISOString(), nowMs, []);
    const before = await read();
    await campaignWithReadyUnit('finished', 'COMPLETE', 'REMOTE');
    await campaignWithReadyUnit('cancelled', 'CANCELLED', 'REMOTE');
    await campaignWithReadyUnit('blocked', 'BLOCKED', 'REMOTE');
    await campaignWithReadyUnit('local', 'EXECUTING', 'LOCAL');
    await campaignWithReadyUnit('live', 'EXECUTING', 'REMOTE');
    const after = await read();
    // Production: "16 Factory unit(s) waiting, oldest 85,050 min" beside a FACTORY pool reading "Nothing is queued".
    // Only the live REMOTE campaign's unit is work the line could run.
    expect(after.queues.factoryUnits.queued - before.queues.factoryUnits.queued).toBe(1);
    expect((after.factory.waitingByClass['STRONGEST'] ?? 0) - (before.factory.waitingByClass['STRONGEST'] ?? 0)).toBe(1);
    const delta = (k: 'CAMPAIGN_FINISHED' | 'CAMPAIGN_BLOCKED' | 'LOCAL_CAMPAIGN') => (after.factory.notEligible?.[k] ?? 0) - (before.factory.notEligible?.[k] ?? 0);
    expect(delta('CAMPAIGN_FINISHED')).toBe(2);
    expect(delta('CAMPAIGN_BLOCKED')).toBe(1);
    expect(delta('LOCAL_CAMPAIGN')).toBe(1);
    const text = renderReport({
      hourEnding: new Date(nowMs).toISOString(), now: after, prev: null, baseline: null, partial: [], plan: null, planPrev: null, planHistory: [],
      hermesSummary: null, openEngineering: [], persistence: {}, lastKeys: [], ownerOpportunities: [], unmeasured: [],
    } as never).text;
    expect(text).toMatch(/Not eligible \(not waiting for capacity\): .*unit\(s\) of a finished or cancelled campaign/);
  });

  it('describes the live goal, not a paused configured one whose plan the goal pass rightly stopped reading (production 2026-12-03)', async () => {
    // The configured goal: paused by the owner, its last assessment a week old.
    await getDb().run('UPDATE workstreams SET paused_at = ? WHERE id = ?', ['2026-11-26T06:39:52.000Z', goalId]);
    const reading = (id: string, wst: string, label: string, at: string) => getDb().run(
      `INSERT INTO goal_plan_readings (id, workstream_id, digest, scenario_model_id, scenario_run_id, verdict, chosen_strategy, strategies, next_test, forecast, created_at) VALUES (?, ?, ?, NULL, NULL, 'NEEDS_EVIDENCE', NULL, '[]', NULL, ?, ?)`,
      [id, wst, id, JSON.stringify({ acceptance: { status: 'CANDIDATE_ONLY', required: 0.9, probability: null, candidate: { label, reach: 0.204, reachBasis: 'COVERAGE' }, shortfalls: [] }, remainingCents: 1_000_000, daysLeft: 30 }), at],
    );
    const end = Date.parse('2026-12-03T01:00:00.000Z');
    await reading('gpr_old', goalId, 'Paused goal candidate', '2026-11-26T05:40:04.336Z');
    // The project's ACTIVE goal, read four hours before the report's hour ends.
    const active = (await createWorkstream({ projectId, title: 'Collect $10,000 (active)', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: null })).id;
    await getDb().run('UPDATE workstreams SET target_metric = ?, target_amount_cents = ?, target_project_id = ? WHERE id = ?', ['COLLECTED_CASH', 1_000_000, projectId, active]);
    await reading('gpr_new', active, 'Active goal candidate', '2026-12-02T20:49:02.905Z');
    const { buildOperationsReport } = await import('../server/services/operator/operationsReport.ts');
    const report = await buildOperationsReport(end + 60_000, goalId, { hourEnding: '2026-12-03T01:00:00.000Z' });
    expect(report.plan?.facts.goalId).toBe(active);
    expect(report.text).toContain("plan assessment taken 2026-12-02T20:49:02.905Z, 4 h before this hour's end");
    expect(report.text).toContain(`goal ${active}]`);
    expect(report.text).toContain('Best evidence-backed candidate: Active goal candidate');
    expect(report.text).not.toContain('2026-11-26T05:40:04.336Z');
  });

  it('records one report per hour as an owner notice, offers only the newest, and the conversation marks it delivered', async () => {
    const { recordHourlyReport, reportNoticeId } = await import('../server/services/operator/operationsReport.ts');
    // Five minutes into the current hour, so "a minute later" is always the same hour (this flaked when the run began in an hour's last minute).
    const t0 = Math.floor(Date.now() / 3_600_000) * 3_600_000 + 5 * 60_000;
    const first = await recordHourlyReport(t0);
    expect(first?.created).toBe(true);
    expect((await recordHourlyReport(t0 + 60_000))?.created).toBe(false); // same hour: never twice
    const second = await recordHourlyReport(t0 + 3_600_000);
    expect(second?.created).toBe(true);
    const notices = (await tool('brain_list_projects', {}))['ownerNotices'] as { noticeId: string; kind: string; text: string }[];
    const reports = notices.filter((n) => n.kind === 'REPORT');
    expect(reports.map((n) => n.noticeId)).toEqual([second!.noticeId]); // the missed hour is superseded, not queued
    expect(reports[0]!.text.startsWith('BRAIN — $10K PLAN OPERATIONS REPORT')).toBe(true);
    expect(second!.noticeId).toBe(reportNoticeId(new Date(Math.floor((t0 + 3_600_000) / 3_600_000) * 3_600_000).toISOString()));
    await tool('brain_owner_notice_delivered', { project_id: projectId, notice_id: second!.noticeId, where: 'session_test' });
    expect(((await tool('brain_list_projects', {}))['ownerNotices'] as unknown[]).filter((n) => (n as { kind: string }).kind === 'REPORT')).toEqual([]);
  });

  it('reads the operational tables once per hour: the hour before, the baseline and the history come from recorded reports', async () => {
    const mod = await import('../server/services/operator/operationsReport.ts');
    const db = getDb() as unknown as { all: (...a: unknown[]) => Promise<unknown>; get: (...a: unknown[]) => Promise<unknown> };
    const counted = async (fn: () => Promise<unknown>): Promise<number> => {
      const all = db.all.bind(db);
      const get = db.get.bind(db);
      let n = 0;
      db.all = (...a: unknown[]) => { n += 1; return all(...a); };
      db.get = (...a: unknown[]) => { n += 1; return get(...a); };
      try { await fn(); } finally { db.all = all; db.get = get; }
      return n;
    };
    const t0 = Date.parse('2026-11-13T09:30:00.000Z');
    const cold = await counted(() => mod.recordHourlyReport(t0)); // no earlier report: the hour before is read from the tables
    const warm = await counted(() => mod.recordHourlyReport(t0 + 3_600_000)); // the hour before is the report just recorded
    expect(warm).toBeLessThan(cold);
    expect(warm).toBeLessThan(60);
    const later = await mod.buildOperationsReport(t0 + 2 * 3_600_000);
    expect(later.text).toContain('per-hour baseline over 2 earlier report(s)');
  });

  it('stops reading at its budget and publishes the report partial, naming every skipped read', async () => {
    const { recordHourlyReport } = await import('../server/services/operator/operationsReport.ts');
    const t0 = Date.parse('2026-11-13T05:30:00.000Z');
    const r = await recordHourlyReport(t0, { budgetMs: -1 });
    expect(r?.created).toBe(true);
    expect(r!.partial.length).toBeGreaterThan(10);
    expect(r!.partial.every((m) => m.endsWith("(skipped: the report's read budget ran out)"))).toBe(true);
    const row = await getDb().get<{ payload: string }>(`SELECT payload FROM project_events WHERE entity_id = ? AND payload LIKE '%"status":"READY"%'`, [r!.noticeId]);
    const text = String((JSON.parse(row!.payload) as { text: string }).text);
    expect(text).toContain("PARTIAL REPORT — not readable this hour: earlier reports (skipped: the report's read budget ran out); operator runs (skipped");
    expect(text).not.toContain('$n/a');
    expect(text).not.toContain('NaN');
    expect(text).toContain('Runs / actions / real outcomes: n/a started');
    // Every conclusion drawn from skipped reads is UNKNOWN, never NO or None (production, 2026-12-03T07:00Z).
    expect(text).not.toContain('None the rows identify');
    for (const call of ['MORE AGENTS', 'STRONGER MODEL', 'MORE GPU CAPACITY', 'MORE RESEARCH CAPACITY', 'MORE FINANCIAL CAPITAL']) expect(text).toContain(`${call}: UNKNOWN — not computed`);
  });

  it('runs in the background: the tick returns at once, one generation at a time, recovering missed hours without duplicates', async () => {
    const mod = await import('../server/services/operator/operationsReport.ts');
    mod.resetReportScheduleForTests(0);
    const t = Date.parse('2026-11-13T12:20:00.000Z');
    expect(mod.operationsReportTick(t)).toBe('STARTED');
    expect(mod.operationsReportTick(t + 1000)).toBe('IN_FLIGHT');
    await vi.waitFor(async () => expect(mod.operationsReportTick(t + 2000)).not.toBe('IN_FLIGHT'), { timeout: 20_000 });
    const ids = async () => (await getDb().all<{ entity_id: string; n: number }>(
      `SELECT entity_id, COUNT(*) AS n FROM project_events WHERE event_type = 'OWNER_OPERATIONS_REPORT' AND payload LIKE '%"status":"READY"%' GROUP BY entity_id ORDER BY entity_id DESC`, [],
    ));
    // The hour just ended, and the newest missed hour before it, recovered and marked so.
    expect((await ids()).map((x) => x.entity_id)).toEqual(['ops-report.20261113T12', 'ops-report.20261113T11']);
    const recovered = await getDb().get<{ payload: string }>(`SELECT payload FROM project_events WHERE entity_id = 'ops-report.20261113T11'`, []);
    expect(JSON.parse(recovered!.payload).text).toContain('Recovered at 2026-11-13T12:20:00.000Z after the hour was missed');
    // Later ticks keep recovering the window, one hour at a time, and never record an hour twice.
    for (let i = 0; i < 4; i += 1) {
      mod.operationsReportTick(t + 60_000 * (i + 2));
      await vi.waitFor(async () => expect(mod.operationsReportTick(t + 60_000 * (i + 2) + 1)).not.toBe('IN_FLIGHT'), { timeout: 20_000 });
    }
    const all = await ids();
    expect(all).toHaveLength(mod.REPORT_RECOVERY_HOURS);
    expect(all.every((x) => Number(x.n) === 1)).toBe(true);
    expect(mod.operationsReportTick(t + 10 * 60_000)).toBe('NOT_DUE'); // this hour is done
    // The conversation is offered the hour just ended, not the last hour recovered.
    const notices = (await tool('brain_list_projects', {}))['ownerNotices'] as { noticeId: string; kind: string }[];
    expect(notices.filter((n) => n.kind === 'REPORT').map((n) => n.noticeId)).toEqual(['ops-report.20261113T12']);
  });

  it('retries a failed generation after a pause, and never blocks Hermes while a report is slow or hung', async () => {
    const mod = await import('../server/services/operator/operationsReport.ts');
    mod.resetReportScheduleForTests(0);
    const db = getDb() as unknown as { all: (sql: string, p?: unknown[]) => Promise<unknown> };
    const all = db.all.bind(db);
    // 1. The database refuses the report's reads: the generation fails, is logged, and waits REPORT_RETRY_MS.
    db.all = (sql: string, p?: unknown[]) => (sql.includes('OWNER_OPERATIONS_REPORT') ? Promise.reject(new Error('Connection terminated due to connection timeout')) : all(sql, p));
    const t = Date.parse('2026-11-13T15:10:00.000Z');
    try {
      expect(mod.operationsReportTick(t)).toBe('STARTED');
      await vi.waitFor(() => expect(mod.operationsReportTick(t + 1000)).toBe('NOT_DUE'), { timeout: 20_000 });
      expect(mod.operationsReportTick(t + mod.REPORT_RETRY_MS - 1000)).toBe('NOT_DUE');
    } finally {
      db.all = all;
    }
    // 2. A report that hangs: Hermes' tick still completes, and no second generation piles up.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    db.all = (sql: string, p?: unknown[]) => (sql.includes('OWNER_OPERATIONS_REPORT') ? gate.then(() => all(sql, p)) : all(sql, p));
    try {
      const retryAt = t + mod.REPORT_RETRY_MS + 1000;
      expect(mod.operationsReportTick(retryAt)).toBe('STARTED');
      const { operatorTickIfDue } = await import('../server/services/operator/run.ts');
      const started = Date.now();
      await operatorTickIfDue(retryAt, {});
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(mod.operationsReportTick(retryAt + 60_000)).toBe('IN_FLIGHT');
      // Hung past REPORT_HUNG_MS, it no longer blocks the next attempt.
      expect(mod.operationsReportTick(retryAt + mod.REPORT_HUNG_MS + 1000)).toBe('STARTED');
    } finally {
      release();
      db.all = all;
    }
    await vi.waitFor(async () => {
      const rows = await getDb().all<{ n: number }>(`SELECT COUNT(*) AS n FROM project_events WHERE entity_id = 'ops-report.20261113T15' AND payload LIKE '%"status":"READY"%'`, []);
      expect(Number(rows[0]!.n)).toBe(1);
    }, { timeout: 20_000 });
  });

  it('serves the latest saved report on demand: age, delivery and unreadable sections, from rows only, and refuses a stranger alike', async () => {
    const { recordOwnerNotice, markOwnerNoticeDelivered } = await import('../server/services/ownerNotices.ts');
    const { findTool } = await import('../server/mcp/tools.ts');
    const add = (hour: string, partial: string[]) => recordOwnerNotice({
      kind: 'REPORT', projectId, noticeId: `ops-report.${hour}`, subject: `S ${hour}`, text: `BRAIN — $10K PLAN OPERATIONS REPORT ${hour}`,
      detail: { hourEnding: `${hour}`, partial, recovered: false },
    });
    await add('20261202T00', []);
    await markOwnerNoticeDelivered({ noticeId: 'ops-report.20261202T00', deliveredBy: 'test', where: 'session_x' });
    await add('20261202T01', ['capacity pools']);
    const latest = await tool('brain_owner_latest_report', { project_id: projectId });
    const reports = latest['reports'] as { noticeId: string; deliveredAt: string | null; unavailableSections: string[]; ageSeconds: number }[];
    expect(reports.map((r) => r.noticeId)).toEqual(['ops-report.20261202T01']); // newest only by default
    expect(reports[0]!.deliveredAt).toBeNull(); // recorded but not yet delivered reads as such, not as missing
    expect(reports[0]!.unavailableSections).toEqual(['capacity pools']);
    expect(reports[0]!.ageSeconds).toBeGreaterThanOrEqual(0);
    const two = (await tool('brain_owner_latest_report', { project_id: projectId, limit: 2 }))['reports'] as { noticeId: string; deliveredAt: string | null }[];
    expect(two[1]!.noticeId).toBe('ops-report.20261202T00');
    expect(two[1]!.deliveredAt).not.toBeNull();
    const generation = latest['generation'] as { hourEnding: string; bootedAt: string; recorded: boolean };
    expect(typeof generation.hourEnding).toBe('string');
    expect(typeof generation.bootedAt).toBe('string');
    // Reading it marks nothing offered or delivered: the delivery channel still sees the undelivered one.
    await expect((await import('../server/services/ownerNotices.ts')).undeliveredOwnerNotices([projectId]).then((n) => n.map((x) => x.noticeId))).resolves.toContain('ops-report.20261202T01');
    const stranger = { ...reader(), memberships: [] } as unknown as import('../server/domain/types.ts').Principal;
    const refusedA = await findTool('brain_owner_latest_report')!.run({ project_id: projectId }, { principal: stranger } as never).then(() => null, (e: Error) => e.message);
    const refusedB = await findTool('brain_owner_latest_report')!.run({ project_id: 'prj_does_not_exist' }, { principal: stranger } as never).then(() => null, (e: Error) => e.message);
    expect(refusedA).not.toBeNull();
    expect(refusedA).toBe(refusedB);
  });

  it("puts the latest report's bottlenecks first in Hermes' next brief, so it acts on them", async () => {
    const { recordHourlyReport } = await import('../server/services/operator/operationsReport.ts');
    await recordHourlyReport(Date.now());
    const { engineeringBrief } = await import('../server/services/operator/director.ts');
    const brief = await engineeringBrief();
    expect(brief.startsWith('OPERATIONS REPORT — act first on what Brain may resolve itself')).toBe(true);
  });
});

describe('Hermes wakes on a changed constraint, not only on the hour', () => {
  it('a new plan reading, or a report whose main bottleneck changed, wakes the operator; an unchanged one does not', async () => {
    const { project: { id: projectId } } = await freshProject();
    const goalId = (await createWorkstream({ projectId, title: 'Collect $10,000', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: null })).id;
    const { changedConstraintSince } = await import('../server/services/operator/director.ts');
    const report = (hour: string, keys: string[]) => recordEvent({
      projectId, entityType: 'PROJECT', entityId: `ops-report.${hour}`, eventType: 'OWNER_OPERATIONS_REPORT',
      payload: { status: 'READY', noticeId: `ops-report.${hour}`, subject: 's', text: 't', bottleneckKeys: keys },
    });
    await report('20261113T10', ['plan:reply rate']);
    const since = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 5));
    expect(await changedConstraintSince(since)).toBe(false);
    await report('20261113T11', ['plan:reply rate', 'hermes:inactive']);
    expect(await changedConstraintSince(since)).toBe(false); // same main constraint: the hourly run is enough
    await report('20261113T12', ['factory:scheduling', 'plan:reply rate']);
    expect(await changedConstraintSince(since)).toBe(true); // the main constraint moved
    const later = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 5));
    expect(await changedConstraintSince(later)).toBe(false);
    await getDb().run(
      `INSERT INTO goal_plan_readings (id, workstream_id, digest, scenario_model_id, scenario_run_id, verdict, chosen_strategy, strategies, next_test, forecast, created_at) VALUES (?, ?, 'd', NULL, NULL, 'NEEDS_EVIDENCE', NULL, '[]', NULL, '{}', ?)`,
      ['gpr_wake', goalId, new Date().toISOString()],
    );
    expect(await changedConstraintSince(later)).toBe(true); // the plan's conclusion changed
  });
});

describe('the report says how old its readings are and does not contradict itself (coordinator release 02, 2026-12-01)', () => {
  it('names the plan assessment\'s age and says when it is the same assessment as last time', () => {
    const p = plan({ readAt: '2026-11-13T02:00:00.000Z' });
    const r = renderReport({ hourEnding: '2026-11-13T11:00:00.000Z', now: win(), prev: null, baseline: null, partial: [], plan: p, planPrev: p, planHistory: [], hermesSummary: null, openEngineering: [], persistence: {}, lastKeys: [], ownerOpportunities: [], unmeasured: [] });
    expect(r.text).toContain('plan assessment taken 2026-11-13T02:00:00.000Z, 9 h before this hour\'s end; the same assessment as the previous report, not a fresh evaluation');
    expect(r.text).toContain('Since last report: no new plan assessment');
  });

  it('labels the last operator run as historical with its state and start, and states current tool access from the runs', () => {
    const r = renderReport({ hourEnding: '2026-11-13T11:00:00.000Z', now: win(), prev: null, baseline: null, partial: [], plan: null, planPrev: null, planHistory: [], hermesSummary: 'I cannot invoke the brain_operator_* commands because they are not exposed', hermesLast: { id: 'opr_x', state: 'FAILED', startedAt: '2026-11-13T10:30:00.000Z', error: 'the operator reached none of its Brain operator tools' }, hermesToolAccess: { runs: 5, reached: 3, since: '2026-11-13T05:00:00.000Z' }, openEngineering: [], persistence: {}, lastKeys: [], ownerOpportunities: [], unmeasured: [] });
    expect(r.text).toContain('Operator tool access (current, from its runs since 2026-11-13T05:00:00.000Z): 3 of 5 run(s) reached its Brain tools — 2 ran without them');
    expect(r.text).toContain('Last run summary (opr_x, FAILED, started 2026-11-13T10:30:00.000Z, 30 min before this hour\'s end; a historical summary, not the current state)');
  });

  it('puts idle pools in "Idle or constrained", and never recommends a worker from an empty registration table', () => {
    const now = win({ pools: [{ pool: 'ROUTINES', waiting: 76, running: 0, capacity: 12, idle: true, because: '76 executable item(s), 0 active against a target of 12' }, { pool: 'FACTORY', waiting: 3, running: 0, capacity: 1, idle: false, because: 'Nothing is queued' }], factory: { ...win().factory, workers: [] }, queues: { ...win().queues, factoryUnits: q({ queued: 3, oldestWaitMin: 120 }) } });
    const r = renderReport({ hourEnding: '2026-11-13T11:00:00.000Z', now, prev: null, baseline: null, partial: [], plan: null, planPrev: null, planHistory: [], hermesSummary: null, openEngineering: [], persistence: {}, lastKeys: [], ownerOpportunities: [], unmeasured: [] });
    expect(r.text).toMatch(/Idle or constrained: ROUTINES idle beside 76 waiting/);
    expect(r.text).not.toContain('One more worker of the scarce class');
    expect(r.text).toContain('no registered Factory workers: this table does not describe Factory capacity');
    expect(r.bottleneckKeys).toContain('factory:unaccounted');
  });
});
