/**
 * The shared coordinator (§130; objectives/programs/coordinator/release-01.md).
 *
 * Pure parts: the versioned status interface (duplicates, out-of-order, conflicts), delivery states, cadence and its
 * delivery schedule, measured timelines, and the claims the coordinator refuses to count. Journey on a real throwaway
 * database (SYNTHETIC rows, labelled as such): a governing objective with live planning and research workflows; a
 * team going silent and a missed research→planning handoff; each finding routed to failure memory and acknowledged;
 * a repair delivered, the original workflow resumed by the coordinator, the repair verified; a dependency completing
 * while the coordinator is offline; a rejected referee verdict; an example offered as system completion; a task
 * marked complete over an open audit finding; a report generated once per period, a restart between generation and
 * delivery, the delivery receipts, a failed delivery escalated; and the supervisor restarting a silent coordinator.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshProject, restartDatabase, teardown } from './helpers.ts';
import {
  STATUS_SCHEMA,
  deliveryCron,
  deliveryState,
  deriveView,
  readinessTimeline,
  reduceStatusEvents,
  renderCoordinatorReport,
  reportNoticeId,
  reportPeriod,
  validateStatusEvent,
  EXISTING_OWNER_CADENCE,
  type CoordinatorReadings,
  type TeamStatusEventV1,
} from '../server/domain/coordinator.ts';

const T0 = Date.parse('2026-12-01T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const ev = (over: Partial<TeamStatusEventV1>): TeamStatusEventV1 => ({
  schema: STATUS_SCHEMA, eventId: 'e1', objective: null, objectiveClass: 'PLANNING_SYSTEM', subject: { kind: 'GOAL', ref: 'wst_a' }, producer: 'PLANNING',
  observedAt: iso(T0), sequence: 1, status: 'RUNNING', evidence: [], finding: null, responsibleOwner: null, nextAction: null, dependencies: [], resolutionCondition: null, ...over,
});
const readings = (over: Partial<CoordinatorReadings> = {}): CoordinatorReadings => ({
  now: iso(T0), intents: [{ intentId: 'INT-PLANNING-SYSTEM', version: 2, digest: 'abcdef0123', observableOutcome: 'the planning outcome', source: 'x' }], goals: [], verdicts: [], failures: [], statusEvents: [], pools: [],
  routed: {}, resumptions: {}, missing: [], lastPassAt: null, notices: [], cadence: EXISTING_OWNER_CADENCE, ...over,
});

describe('the versioned status interface', () => {
  it('validates the shape and refuses what is not one', () => {
    expect(validateStatusEvent(ev({})).problems).toEqual([]);
    expect(validateStatusEvent({ schema: 'v0' }).problems.length).toBeGreaterThan(3);
  });

  it('a duplicate counts once, an out-of-order event never regresses a newer one, and contradicting producers are a conflict', () => {
    const a = ev({ eventId: 'a', sequence: 2, status: 'WAITING', observedAt: iso(T0 + 2000) });
    const dup = ev({ eventId: 'a', sequence: 2, status: 'WAITING', observedAt: iso(T0 + 2000) });
    const late = ev({ eventId: 'b', sequence: 1, status: 'DONE', observedAt: iso(T0 + 3000) });
    const r = reduceStatusEvents([a, dup, late]);
    expect(r.statuses[0]!.current.eventId).toBe('a');
    expect(r.statuses[0]!.duplicates).toEqual(['a']);
    expect(r.statuses[0]!.outOfOrder).toEqual(['b']);
    const c = reduceStatusEvents([ev({ eventId: 'x', status: 'DONE' }), ev({ eventId: 'y', producer: 'RESEARCH', status: 'FAILED' })]);
    expect(c.conflicts).toHaveLength(1);
    const view = deriveView(readings({ statusEvents: [ev({ eventId: 'x', status: 'DONE' }), ev({ eventId: 'y', producer: 'RESEARCH', status: 'FAILED' })] }));
    expect(view.findings.map((f) => f.code)).toContain('CONFLICTING_REPORTS');
  });
});

describe('claims the coordinator does not count', () => {
  it('a subject reported DONE while the referee rejected it is refused, and the referee is not overruled', () => {
    const view = deriveView(readings({
      statusEvents: [ev({ eventId: 'd', subject: { kind: 'ARTIFACT', ref: 'plan:wst_a:rev1' }, status: 'DONE' })],
      verdicts: [{ subjectKind: 'PLAN', subjectRef: 'plan:wst_a:rev1', verdict: 'REJECTED', intentId: 'INT-PLANNING-SYSTEM', firstDivergence: 'OUTCOME_NOT_DEMONSTRATED', at: iso(T0) }],
    }));
    expect(view.refusedClaims[0]!.reason).toMatch(/REJECTED/);
    expect(view.findings.find((f) => f.code === 'REFEREE_REJECTED')!.owner).toBe('REFEREE');
  });

  it('a subject the referee judges, reported DONE with no verdict at all, is refused like a rejected one (§128, release 03)', () => {
    const done = ev({ eventId: 'u', subject: { kind: 'ARTIFACT', ref: 'campaign:fcp_x' }, status: 'DONE' });
    const unjudged = deriveView(readings({ statusEvents: [done] }));
    expect(unjudged.refusedClaims[0]!.reason).toMatch(/has not judged campaign:fcp_x/);
    expect(unjudged.findings.find((f) => f.code === 'DONE_UNREFEREED')!.owner).toBe('REFEREE');
    const accepted = deriveView(readings({ statusEvents: [done], verdicts: [{ subjectKind: 'RELEASE', subjectRef: 'campaign:fcp_x', verdict: 'ACCEPTED', intentId: 'INT-PLANNING-SYSTEM', firstDivergence: null, at: iso(T0) }] }));
    expect(accepted.refusedClaims).toEqual([]);
    // A subject outside the referee's convention is not held to a verdict it is never given.
    expect(deriveView(readings({ statusEvents: [ev({ eventId: 'g', status: 'DONE' })] })).refusedClaims).toEqual([]);
  });

  it('one example offered as the glass ball\'s completion is refused', () => {
    const view = deriveView(readings({ statusEvents: [ev({ eventId: 's', subject: { kind: 'SYSTEM', ref: 'PLANNING_SYSTEM' }, status: 'DONE', evidence: [{ kind: 'GOAL', ref: 'wst_mailer' }] })] }));
    expect(view.findings.map((f) => f.code)).toContain('EXAMPLE_AS_SYSTEM_COMPLETION');
    expect(view.refusedClaims[0]!.reason).toMatch(/single goal/);
  });

  it('a task marked complete over an unresolved audit finding is refused', () => {
    const view = deriveView(readings({
      statusEvents: [ev({ eventId: 'c', status: 'DONE' })],
      failures: [{ goalId: 'wst_a', mechanismId: 'M-ANSWER-DRIFT', failureCode: 'AUDIT_GAP', cycle: 'PLANNING', kind: 'INVESTIGATION', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', route: 'ENGINEERING_REPAIR', detail: null, firstAt: iso(T0 - 3600_000), lastAt: iso(T0 - 3600_000) }],
    }));
    expect(view.findings.find((f) => f.code === 'COMPLETE_WITH_OPEN_FINDING')!.detail).toMatch(/AUDIT_GAP/);
  });
});

describe('objectives stay distinct', () => {
  it('a commercial goal\'s terms never become a glass ball\'s, and the research glass ball without an intent is a gap with an owner', () => {
    const goal = { goalId: 'wst_m', title: 'Mailer $10,000', purpose: 'REVENUE_DIRECT', projectId: 'p', live: true, paused: false, terms: { targetAmountCents: 1_000_000, currency: 'USD', capitalCeilingCents: 200_000, dueAt: null, executionWindowDays: 30 }, hasPlanningContract: true, lastPlanningEventAt: iso(T0 - 60_000), lastPlanningProgressAt: iso(T0 - 60_000), lastPlanningWorkAt: iso(T0 - 60_000), planningEventsLastDay: 3, publishedPlanAt: null, lastFunnelPassAt: null, lastFunnelReady: 0, lastFunnelReadyAt: null };
    const view = deriveView(readings({ goals: [goal] }));
    const plan = view.objectives.find((o) => o.objectiveClass === 'PLANNING_SYSTEM')!;
    expect(JSON.stringify(plan.acceptance)).not.toMatch(/10,000|1000000|30-day/);
    expect(view.objectives.find((o) => o.objectiveClass === 'COMMERCIAL_GOAL')!.goals[0]!.terms!.targetAmountCents).toBe(1_000_000);
    const gap = view.findings.find((f) => f.code === 'NO_GOVERNING_INTENT')!;
    expect(gap.objectiveClass).toBe('RESEARCH_SYSTEM');
    expect(gap.owner).toBe('REFEREE');
    const { text } = renderCoordinatorReport(view, { prev: null, cadence: EXISTING_OWNER_CADENCE, periodEnd: iso(T0), deliveryLine: null });
    expect(text).toMatch(/\[FACT\]/);
    expect(text).toMatch(/owner-selected, preserved/);
    expect(text).toMatch(/not glass-ball progress/);
  });
});

describe('lifecycle rows and commercial goals', () => {
  it('a repair verified on SHARED lifecycle rows counts for the glass ball its investigation belongs to', () => {
    const at = (h: number) => iso(T0 - h * 3600_000);
    const rows = (code: string, invH: number, verH: number) => [
      { goalId: 'wst_p', mechanismId: 'M-LOST-HANDOFF', failureCode: code, cycle: 'PLANNING', kind: 'INVESTIGATION' as const, classification: 'BROKEN_SOFTWARE_OR_HANDOFF', route: 'ENGINEERING_REPAIR', detail: null, firstAt: at(invH), lastAt: at(invH) },
      { goalId: 'wst_p', mechanismId: null, failureCode: code, cycle: 'SHARED', kind: 'VERIFIED' as const, classification: null, route: null, detail: null, firstAt: at(verH), lastAt: at(verH) },
    ];
    const view = deriveView(readings({ failures: [...rows('A', 30, 5), ...rows('B', 20, 4), ...rows('C', 10, 2)] }));
    const plan = view.objectives.find((o) => o.objectiveClass === 'PLANNING_SYSTEM')!;
    expect(plan.verifiedProgress.length).toBe(3);
    expect(view.timelines.find((t) => t.id === 'PLANNING_READINESS')!.sampleSize).toBe(3);
  });

  it('a commercial goal\'s stalled planning is that goal\'s problem, not the planning glass ball\'s', () => {
    const g = { goalId: 'wst_m', title: 'Mailer', purpose: 'REVENUE_DIRECT', projectId: 'p', live: true, paused: false, terms: { targetAmountCents: 1, currency: 'USD', capitalCeilingCents: null, dueAt: null, executionWindowDays: null }, hasPlanningContract: true, lastPlanningEventAt: iso(T0 - 20 * 3600_000), lastPlanningProgressAt: null, lastPlanningWorkAt: null, planningEventsLastDay: 0, publishedPlanAt: null, lastFunnelPassAt: null, lastFunnelReady: 0, lastFunnelReadyAt: null };
    const view = deriveView(readings({ goals: [g] }));
    expect(view.findings.find((f) => f.code === 'TEAM_SILENT')!.objectiveClass).toBe('COMMERCIAL_GOAL');
    expect(view.objectives.find((o) => o.objectiveClass === 'PLANNING_SYSTEM')!.goals).toEqual([]);
  });

  it('a published plan the referee rejected is a finding on real rows, not counted as progress', () => {
    const g = { goalId: 'wst_x', title: 'Unfamiliar', purpose: 'CAPABILITY', projectId: 'p', live: true, paused: false, terms: { targetAmountCents: null, currency: null, capitalCeilingCents: null, dueAt: null, executionWindowDays: null }, hasPlanningContract: true, lastPlanningEventAt: iso(T0 - 60_000), lastPlanningProgressAt: iso(T0 - 60_000), lastPlanningWorkAt: iso(T0 - 60_000), planningEventsLastDay: 2, publishedPlanAt: iso(T0 - 7200_000), lastFunnelPassAt: null, lastFunnelReady: 0, lastFunnelReadyAt: null };
    const view = deriveView(readings({ goals: [g], verdicts: [{ subjectKind: 'PLAN', subjectRef: 'plan:wst_x:rev1', verdict: 'REJECTED', intentId: 'INT-PLANNING-SYSTEM', firstDivergence: 'OUTCOME_NOT_DEMONSTRATED', at: iso(T0 - 3600_000) }] }));
    expect(view.findings.find((f) => f.code === 'REFEREE_REJECTED')!.goalId).toBe('wst_x');
  });

  it('two teams both running one subject is a conflicting assignment', () => {
    const view = deriveView(readings({ statusEvents: [ev({ eventId: 'r1', status: 'RUNNING' }), ev({ eventId: 'r2', producer: 'RESEARCH', status: 'RUNNING' })] }));
    expect(view.findings.map((f) => f.code)).toContain('CONFLICTING_ASSIGNMENT');
  });
});

describe('cadence, delivery and timelines', () => {
  it('30 minutes, hourly and a custom interval each have a delivery schedule; a period has one report id', () => {
    expect(deliveryCron(30)).toMatchObject({ cron: '15,45 * * * *', exact: true });
    expect(deliveryCron(60)).toMatchObject({ cron: '15 * * * *', exact: true });
    expect(deliveryCron(120)).toMatchObject({ cron: '15 */2 * * *', exact: true });
    expect(deliveryCron(90).exact).toBe(false);
    // The scheduler refuses one task firing under an hour apart: 30 minutes is two hourly tasks, offset.
    expect(deliveryCron(30).schedules).toEqual(['15 * * * *', '45 * * * *']);
    const a = reportPeriod(T0 + 5 * 60_000, 30);
    const b = reportPeriod(T0 + 25 * 60_000, 30);
    expect(reportNoticeId(a.end)).toBe(reportNoticeId(b.end));
  });

  it('delivery states say only what the channel can establish', () => {
    const n = (rows: { status: 'READY' | 'OFFERED' | 'DELIVERED' | 'FAILED'; at: string }[]) => ({ noticeId: 'coord-report.x', kind: 'COORDINATION' as const, rows });
    expect(deliveryState(n([{ status: 'READY', at: iso(T0) }]), iso(T0 + 60_000), null, 105).state).toBe('GENERATED');
    expect(deliveryState(n([{ status: 'READY', at: iso(T0) }, { status: 'OFFERED', at: iso(T0) }]), iso(T0 + 60_000), null, 105).state).toBe('SUBMITTED');
    expect(deliveryState(n([{ status: 'READY', at: iso(T0) }, { status: 'OFFERED', at: iso(T0) }]), iso(T0 + 30 * 60_000), null, 105).state).toBe('UNKNOWN');
    expect(deliveryState(n([{ status: 'READY', at: iso(T0) }, { status: 'DELIVERED', at: iso(T0) }]), iso(T0), null, 105).state).toBe('DELIVERED');
    expect(deliveryState(n([{ status: 'READY', at: iso(T0) }, { status: 'FAILED', at: iso(T0) }]), iso(T0), null, 105).state).toBe('FAILED');
    expect(deliveryState(n([{ status: 'READY', at: iso(T0) }]), iso(T0 + 200 * 60_000), null, 105).state).toBe('MISSED');
    expect(deliveryState(n([{ status: 'READY', at: iso(T0) }]), iso(T0), iso(T0), 105).state).toBe('SUPERSEDED');
  });

  it('a forecast is never made from fewer than three measured cycles, and names the missing measurement', () => {
    const u = readinessTimeline({ id: 'PLANNING_READINESS', title: 'p', governed: true, openDefects: 4, repairCycles: [100, 200], verifiedLast7d: 2, nowIso: iso(T0) });
    expect(u.kind).toBe('UNSUPPORTED');
    expect(u.missingMeasurement).toMatch(/at least 3 measured/);
    const f = readinessTimeline({ id: 'PLANNING_READINESS', title: 'p', governed: true, openDefects: 4, repairCycles: [100, 200, 300, 400], verifiedLast7d: 2, nowIso: iso(T0) });
    expect(f.kind).toBe('FORECAST');
    expect(f.basis).toMatch(/n=4/);
    expect(readinessTimeline({ id: 'RESEARCH_READINESS', title: 'r', governed: false, openDefects: 0, repairCycles: [], verifiedLast7d: 0, nowIso: iso(T0) }).kind).toBe('UNSUPPORTED');
  });
});

describe('the coordinator on a real database (SYNTHETIC journey)', () => {
  let projectId = '';
  let goalId = '';
  const H = 3_600_000;

  beforeAll(async () => {
    const p = await freshProject();
    projectId = p.project.id;
    const gate = await import('../server/services/intent/gate.ts');
    await gate.seedOwnerIntents();
    const { createWorkstream, recordWorkstreamEvent } = await import('../server/repos/register.ts');
    const g = await createWorkstream({ projectId, title: 'SYNTHETIC unfamiliar objective', intent: 'synthetic coordinator journey', purpose: 'CAPABILITY', createdByUserId: null });
    goalId = g.id;
    const now = Date.now();
    await recordWorkstreamEvent({ workstreamId: goalId, kind: 'PLANNING_CONTRACT', summary: 'synthetic contract', actorRef: 'test', at: iso(now - 20 * H) });
    await recordWorkstreamEvent({ workstreamId: goalId, kind: 'RESEARCH_FUNNEL_PASS', summary: 'synthetic pass', detail: { ready: ['opp_1', 'opp_2'] }, actorRef: 'test', at: iso(now - 30 * H) });
  }, 120_000);
  afterAll(async () => { await teardown(); });

  it('a silent team and a missed handoff become findings, routed once to failure memory, which acknowledges them', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const r = (await svc.coordinatorPass(Date.now()))!;
    const codes = r.view.findings.map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(['TEAM_SILENT', 'MISSED_HANDOFF']));
    // The research glass ball is governed by its own registered intent (INT-RESEARCH-SYSTEM), so it is no gap.
    expect(codes).not.toContain('NO_GOVERNING_INTENT');
    expect(r.view.objectives.find((o) => o.objectiveClass === 'RESEARCH_SYSTEM')!.intents.map((i) => i.intentId)).toContain('INT-RESEARCH-SYSTEM');
    expect(r.routed.length).toBeGreaterThanOrEqual(2);
    // Routed exactly once: a second pass in the same period routes nothing new and records no second report.
    svc.resetCoordinatorForTests();
    const again = (await svc.coordinatorPass(Date.now()))!;
    expect(again.routed).toEqual([]);
    expect(again.report!.created).toBe(false);
    const first = r.view.findings.find((f) => f.code === 'TEAM_SILENT' && f.goalId === goalId && f.objectiveClass === 'PLANNING_SYSTEM')!;
    const silent = again.view.findings.find((f) => f.key === first.key);
    if (silent) {
      expect(silent.stage).toBe('ACKNOWLEDGED');
      // The coordinator asked the planning owner to resume the work, and recorded it.
      const audit = await svc.coordinatorAudit();
      expect(audit.findings.find((f) => f.key === silent.key)!.resumedAt).not.toBeNull();
    } else {
      // The resumption itself moved the goal (release 04 queues constructing its first revision, a planning event), so
      // the silence cleared and failure memory verified it: the finding was routed and is closed, not left open.
      const { getDb } = await import('../server/db/database.ts');
      const verified = await getDb().get<{ n: number | string }>(
        "SELECT COUNT(*) AS n FROM failure_events WHERE goal_id = ? AND failure_code = 'TEAM_SILENT' AND kind = 'VERIFIED'", [goalId]);
      expect(Number(verified?.n ?? 0)).toBeGreaterThan(0);
    }
  });

  it('a repair delivered without resumption is resumed through the planning owner; verification closes it', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const { recordFailureEvent } = await import('../server/repos/failureMemory.ts');
    await recordFailureEvent({ kind: 'REPAIRED', cycle: 'SHARED', entryPoint: 'RECOVERY', goalId, mechanismId: 'M-PRODUCER-CONSUMER', failureCode: 'SYNTHETIC_LOST_RESULT', detail: 'SYNTHETIC repair delivered' });
    const later = Date.now() + 2 * H;
    const r = (await svc.coordinatorPass(later))!;
    const f = r.view.findings.find((x) => x.code === 'REPAIR_NOT_RESUMED' && x.goalId === goalId);
    expect(f).toBeDefined();
    expect(r.resumed).toContain(f!.key);
    await recordFailureEvent({ kind: 'VERIFIED', cycle: 'SHARED', entryPoint: 'MONITORING', goalId, mechanismId: 'M-PRODUCER-CONSUMER', failureCode: 'SYNTHETIC_LOST_RESULT', detail: 'SYNTHETIC verified' });
    await recordFailureEvent({ kind: 'VERIFIED', cycle: 'SHARED', entryPoint: 'MONITORING', goalId, mechanismId: 'M-PRODUCER-CONSUMER', failureCode: 'REPAIR_NOT_RESUMED', detail: 'SYNTHETIC verified' });
    const view = (await svc.coordinatorPass(later + 15 * 60_000))!.view;
    expect(view.findings.find((x) => x.code === 'REPAIR_NOT_RESUMED' && x.goalId === goalId)).toBeUndefined();
    expect(view.findings.find((x) => x.code === 'MISSED_HANDOFF' && x.goalId === goalId)?.stage ?? 'VERIFIED').toBe('VERIFIED');
  });

  it('a dependency that completes while the coordinator is offline is seen on its next pass (state is derived from rows)', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    // While no pass runs: research passes again and planning resumes and consumes the research hand-off.
    await recordWorkstreamEvent({ workstreamId: goalId, kind: 'RESEARCH_FUNNEL_PASS', summary: 'synthetic pass', detail: { ready: [] }, actorRef: 'test' });
    await recordWorkstreamEvent({ workstreamId: goalId, kind: 'PLANNING_REVISION', summary: 'synthetic revision', actorRef: 'test' });
    svc.resetCoordinatorForTests();
    const view = (await svc.coordinatorPass(Date.now() + 3 * H))!.view;
    expect(view.findings.find((f) => f.code === 'TEAM_SILENT')).toBeUndefined();
    expect(view.findings.find((f) => f.code === 'MISSED_HANDOFF' && f.goalId === goalId)).toBeUndefined();
    // The cleared episodes were closed in failure memory (the detecting check passes again), so a recurrence is new.
    const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
    const verified = await listFailureEvents({ kinds: ['VERIFIED'] });
    expect(verified.some((e) => e.failureCode === 'TEAM_SILENT')).toBe(true);
  });

  it('a routed finding that merely vanished is not VERIFIED; one that cleared after a recorded repair is (release 03)', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const { recordEvent } = await import('../server/repos/events.ts');
    const { recordFailureEvent } = await import('../server/repos/failureMemory.ts');
    const { getDb } = await import('../server/db/database.ts');
    const anchor = (await svc.coordinatorAnchor())!;
    const vanished = 'STALE_LEASE:-:syn_vanished';
    const repaired = `OPERATOR_TOOLS_UNAVAILABLE:${goalId}:syn_repaired`;
    for (const [key, code, g] of [[vanished, 'STALE_LEASE', null], [repaired, 'OPERATOR_TOOLS_UNAVAILABLE', goalId]] as const) {
      await recordEvent({ projectId: anchor, entityType: 'PROJECT', entityId: `coord-finding.${key}`, eventType: svc.COORDINATION_EVENTS.finding, payload: { key, code, goalId: g, mechanismId: 'M-LOST-HANDOFF' } });
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    await recordFailureEvent({ kind: 'REPAIRED', cycle: 'SHARED', entryPoint: 'RECOVERY', goalId, mechanismId: 'M-LOST-HANDOFF', failureCode: 'OPERATOR_TOOLS_UNAVAILABLE', detail: 'SYNTHETIC repair delivered' });
    svc.resetCoordinatorForTests();
    const r = (await svc.coordinatorPass(Date.now() + 4 * H))!;
    expect(r.closed).toEqual(expect.arrayContaining([vanished, repaired]));
    const of = async (key: string) => (await getDb().all<{ kind: string }>("SELECT kind FROM failure_events WHERE work_ref = ? AND kind IN ('VERIFIED', 'CHECKED')", [key])).map((e) => e.kind);
    // Gone from the view with no correction behind it: recorded, never verified.
    expect(await of(vanished)).toEqual(['CHECKED']);
    // Cleared after a repair delivered for it: the detecting condition passing is the outcome evidence.
    expect(await of(repaired)).toEqual(['VERIFIED']);
  });

  it('a report survives a restart between generation and delivery, is offered, delivered once, and a failed one is escalated', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const notices = await import('../server/services/ownerNotices.ts');
    const anchor = (await svc.coordinatorAnchor())!;
    const before = await notices.undeliveredOwnerNotices([anchor]);
    const report = before.filter((n) => n.kind === 'COORDINATION');
    expect(report).toHaveLength(1); // only the newest routine report, never a catch-up flood
    await restartDatabase();
    svc.resetCoordinatorForTests();
    const after = (await notices.undeliveredOwnerNotices([anchor])).filter((n) => n.kind === 'COORDINATION');
    expect(after.map((n) => n.noticeId)).toEqual(report.map((n) => n.noticeId));
    await notices.markOwnerNoticesOffered(after, 'test:delivery-task');
    const latest1 = await svc.latestReport(anchor);
    expect(latest1!.delivery.state).toBe('SUBMITTED');
    await notices.markOwnerNoticeDelivered({ noticeId: after[0]!.noticeId, deliveredBy: 'test', where: 'session_synthetic' });
    await notices.markOwnerNoticeDelivered({ noticeId: after[0]!.noticeId, deliveredBy: 'test', where: 'session_synthetic' });
    expect((await svc.latestReport(anchor))!.delivery.state).toBe('DELIVERED');
    expect((await notices.undeliveredOwnerNotices([anchor])).filter((n) => n.kind === 'COORDINATION')).toEqual([]);

    // The next period's report fails to deliver: the next pass finds it and escalates it promptly.
    const next = Date.now() + 5 * H;
    const r = (await svc.coordinatorPass(next))!;
    expect(r.report!.created).toBe(true);
    await notices.markOwnerNoticeFailed({ noticeId: r.report!.noticeId, reportedBy: 'test', reason: 'SYNTHETIC: Brain unreachable from the delivery task' });
    svc.resetCoordinatorForTests();
    const r2 = (await svc.coordinatorPass(next + 11 * 60_000))!;
    const failed = r2.view.findings.find((f) => f.code === 'OWNER_UPDATE_FAILED')!;
    expect(failed.owner).toBe('OWNER_CHANNEL');
    expect(r2.escalations.some((e) => e.includes('OWNER_UPDATE_FAILED'))).toBe(true);
    const esc = (await notices.undeliveredOwnerNotices([anchor])).filter((n) => n.kind === 'ESCALATION');
    expect(esc.some((n) => n.text.includes('OWNER_UPDATE_FAILED'))).toBe(true);
  });

  it('team status through the interface: a REJECTED verdict is enforced and a duplicate post is stored once', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const { insertVerdict } = await import('../server/repos/intents.ts');
    await insertVerdict({ subjectKind: 'PLAN', subjectRef: `plan:${goalId}:synthetic`, stage: 'COMPLETION', evaluatorKind: 'REFEREE', evaluator: 'test', intent: null, verdict: 'REJECTED', firstDivergence: { code: 'OUTCOME_NOT_DEMONSTRATED' }, divergences: [] });
    const post = { schema: STATUS_SCHEMA, eventId: 'syn-1', objective: null, objectiveClass: 'PLANNING_SYSTEM', subject: { kind: 'ARTIFACT', ref: `plan:${goalId}:synthetic` }, producer: 'PLANNING', observedAt: new Date().toISOString(), sequence: 1, status: 'DONE', evidence: [], finding: null, responsibleOwner: null, nextAction: null, dependencies: [], resolutionCondition: null };
    expect(await svc.postTeamStatus(post, 'test')).toMatchObject({ stored: true });
    expect(await svc.postTeamStatus(post, 'test')).toMatchObject({ stored: false, duplicate: true });
    const st = await svc.coordinatorStatus({ objective: 'PLANNING' });
    expect(st.refusedClaims.some((c) => /REJECTED/.test(c.reason))).toBe(true);
  });

  it('the cadence is the owner\'s: preserved hourly until set, then 30 minutes; a bad interval is refused', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const anchor = (await svc.coordinatorAnchor())!;
    expect((await svc.readCadence(anchor)).source).toBe('OWNER_EXISTING');
    expect(await svc.setCadence({ intervalMinutes: 5, setBy: 'test', basis: 'x' })).toHaveProperty('refused');
    const set = await svc.setCadence({ intervalMinutes: 30, setBy: 'test', basis: 'SYNTHETIC owner request: every 30 minutes' });
    expect(set).toMatchObject({ cadence: { intervalMinutes: 30, source: 'OWNER' }, deliveryCron: { cron: '15,45 * * * *' } });
  });

  it('the supervisor, not the coordinator, restarts a silent coordinator and records it in failure memory', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    expect(await svc.superviseCoordinator(Date.now() + 10 * H)).toBe('RESTARTED');
    // The restart starts a pass in the background; it must settle here, or it closes the next test's synthetic
    // finding mid-test (2026-12-02: the Postgres suite failed on production 53fb658 exactly so).
    await svc.coordinatorInFlight();
    const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
    expect((await listFailureEvents({ kinds: ['INVESTIGATION'] })).some((e) => e.failureCode === 'COORDINATOR_INACTIVE')).toBe(true);
  });

  it('the supervisor starts a pass when the period\'s report is not recorded (2026-12-02: the 07:00 report was generated at 07:21, after its delivery)', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const { reportNoticeId, reportPeriod } = await import('../server/domain/coordinator.ts');
    const { recordOwnerNotice } = await import('../server/services/ownerNotices.ts');
    const anchor = (await svc.coordinatorAnchor())!;
    const cadence = await svc.readCadence(anchor);
    const at = Date.now() + 50 * H;
    expect(await svc.currentReportMissing(at)).toBe(true);
    await recordOwnerNotice({ kind: 'COORDINATION', projectId: anchor, noticeId: reportNoticeId(reportPeriod(at, cadence.intervalMinutes).end), subject: 'SYNTHETIC', text: 'SYNTHETIC report', detail: {} });
    expect(await svc.currentReportMissing(at)).toBe(false);
  });

});

describe('episodes of a routed finding (pure fold over its routing and close rows)', () => {
  const row = (key: string, at: string) => ({ entity_id: `coord-finding.${key}`, created_at: at, payload: '{}' });
  it('a finding routed twice in one episode keeps its first routing, so it is escalated once (2026-12-02: duplicate escalations at 04:15)', async () => {
    const { foldEpisodes } = await import('../server/services/coordinator/coordinator.ts');
    // Rows arrive newest first, as the reader orders them.
    const open = foldEpisodes([row('K', '2026-12-02T04:03:00Z'), row('K', '2026-12-02T03:45:00Z')], []);
    expect(open.get('K')?.at).toBe('2026-12-02T03:45:00Z');
  });
  it('a routing after the episode closed opens a new episode dated by that routing', async () => {
    const { foldEpisodes } = await import('../server/services/coordinator/coordinator.ts');
    const opened = [row('K', '2026-12-02T05:10:00Z'), row('K', '2026-12-02T05:05:00Z'), row('K', '2026-12-02T03:45:00Z')];
    const closed = [{ entity_id: 'coord-finding.K', created_at: '2026-12-02T04:30:00Z' }];
    expect(foldEpisodes(opened, closed).get('K')?.at).toBe('2026-12-02T05:05:00Z');
    expect(foldEpisodes([row('K', '2026-12-02T03:45:00Z')], closed).has('K')).toBe(false);
  });
});

describe('a coordinator silence is the supervisor\'s to recover, and the owner\'s only when it persists', () => {
  it('escalates COORDINATOR_INACTIVE only after two report periods (2026-12-02: a 30-min deploy-window gap reached the owner)', async () => {
    const { shouldEscalate, FINDING_ROUTES } = await import('../server/domain/coordinator.ts');
    const f = (since: string) => ({ key: 'COORDINATOR_INACTIVE:-:COORDINATOR', code: 'COORDINATOR_INACTIVE', severity: 'HIGH', objectiveClass: 'SUPPORT_INFRASTRUCTURE', goalId: null, subject: 'COORDINATOR', detail: '', evidence: [], nextAction: '', resolutionCondition: '', blocksObjective: false, since, handoff: null, stage: 'ACKNOWLEDGED', route: FINDING_ROUTES.COORDINATOR_INACTIVE }) as unknown as Parameters<typeof shouldEscalate>[0];
    expect(shouldEscalate(f('2026-12-02T06:05:00Z'), '2026-12-02T06:44:00Z', EXISTING_OWNER_CADENCE)).toBe(false);
    expect(shouldEscalate(f('2026-12-02T04:00:00Z'), '2026-12-02T06:44:00Z', EXISTING_OWNER_CADENCE)).toBe(true);
  });
});

describe('a readiness forecast is internally consistent', () => {
  it('its p90 bound is never below its estimate (2026-12-02: "about 5.6 days … p90 bound 0.1 days")', async () => {
    const { readinessTimeline } = await import('../server/domain/coordinator.ts');
    const t = readinessTimeline({ id: 'PLANNING_READINESS', title: 'Planning', governed: true, openDefects: 4, repairCycles: [179, 179, 179], verifiedLast7d: 5, nowIso: '2026-12-02T11:20:00Z' });
    const m = /about ([\d.]+) days .*p90 bound ([\d.]+) days/.exec(t.statement)!;
    expect(Number(m[2])).toBeGreaterThanOrEqual(Number(m[1]));
  });
});
