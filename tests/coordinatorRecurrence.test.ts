/**
 * The 2026-12-02T23:00Z report class (operator deficiency RECURRING_OPERATIONAL_FAILURE:65312289b09a2de6):
 *  - EXECUTION_STARVATION and STALE_LEASE were each closed (VERIFIED) and re-routed four times in 24 h with
 *    `recovery.reopened = 0` — a recurrence inside the window must reopen the closure and investigate the mechanism;
 *  - HIGH PUBLISHED_UNREFEREED sat ACKNOWLEDGED from 2026-11-28 with no corrective work — past its bound it must be
 *    escalated to corrective work, once;
 *  - the report said "OWNER ACTION NEEDED: none" while the execution owner listed eight ownerInterventions (Factory
 *    surface REAUTH_REQUIRED, Caleb NO_MCP, PLAN_APPROVAL packets, routine intents BLOCKED on an operator write).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshProject, teardown } from './helpers.ts';
import { STATUS_SCHEMA, renderCoordinatorReport, type CoordinatorReadings, type CoordinatorView } from '../server/domain/coordinator.ts';

const H = 3_600_000;

type Lifecycle = NonNullable<CoordinatorReadings['lifecycle']>;
const lifecycle = (ownerInterventions: { kind: string; subject: string; detail: string }[]): Lifecycle => ({
  readAt: '2026-12-02T23:00:00.000Z',
  routineWork: { ready: 0, dueIntents: 0, awaitingArrival: 0, running: 0, recovering: 0, deferred: [] },
  handoffs: { packetsAwaitingAdvance: 0, packetsPastSweepWindow: 0, sweepWindowMinutes: 30 },
  supervision: {},
  ownerInterventions,
} as unknown as Lifecycle);

const RECORDED = [
  { kind: 'SURFACE_RECOVERY_EXHAUSTED', subject: 'Factory surface 1', detail: '3 automatic probe(s) failed; last REAUTH_REQUIRED at 2026-12-02T22:40:00Z. Sign in again on the Factory surface.' },
  { kind: 'SURFACE_RECOVERY_EXHAUSTED', subject: 'Caleb 3-C', detail: '3 automatic probe(s) failed; last NO_MCP at 2026-12-02T22:41:00Z.' },
  ...['pkt_1', 'pkt_2', 'pkt_3', 'pkt_4', 'pkt_5'].map((id) => ({ kind: 'PLAN_APPROVAL', subject: id, detail: 'A research packet whose proposed fragments wait for a person to approve the plan (no envelope or research goal authorizes it).' })),
  { kind: 'OPERATOR_WRITE', subject: 'NO_SURFACE_SERVES_THIS_PROJECT', detail: '1198 intent(s) wait for an operator write (a membership, a Routine binding or a fleet change); the re-arm pass wakes the intent on it' },
];

describe('the owner-action section reads the execution owner\'s interventions', () => {
  it('lists each that needs a person, names why one does not, and the report never reads "none"', async () => {
    const { ownerActionsWithInterventions } = await import('../server/services/coordinator/coordinator.ts');
    const actions = ownerActionsWithInterventions([], lifecycle([...RECORDED, { kind: 'OPERATOR_WRITE', subject: 'NO_CAPACITY', detail: '4 intent(s) wait for the dispatcher, when an eligible surface has headroom' }]));
    expect(actions.some((a) => a.startsWith('SURFACE_RECOVERY_EXHAUSTED Factory surface 1') && /REAUTH_REQUIRED/.test(a))).toBe(true);
    expect(actions.some((a) => a.startsWith('SURFACE_RECOVERY_EXHAUSTED Caleb 3-C') && /NO_MCP/.test(a))).toBe(true);
    expect(actions.some((a) => /^PLAN_APPROVAL: 5 research packet/.test(a))).toBe(true);
    expect(actions.some((a) => a.startsWith('OPERATOR_WRITE NO_SURFACE_SERVES_THIS_PROJECT') && /1198 intent/.test(a))).toBe(true);
    expect(actions.some((a) => a.startsWith('not an owner action — OPERATOR_WRITE NO_CAPACITY') && /Brain owner/.test(a))).toBe(true);

    const view = { at: '2026-12-02T23:00:00.000Z', execution: null, objectives: [], findings: [], conflicts: [], ignoredEvents: { duplicates: 0, outOfOrder: 0 }, refusedClaims: [], unknowns: [], ownerActions: actions.slice(0, 5), timelines: [], stagnant: false } as unknown as CoordinatorView;
    const { text } = renderCoordinatorReport(view, { prev: null, cadence: { intervalMinutes: 60, source: 'OWNER_EXISTING', basis: 'test', setAt: null }, periodEnd: '2026-12-02T23:00:00.000Z', deliveryLine: null });
    const section = text.split('OWNER ACTION NEEDED')[1]!.split('\n\n')[0]!;
    expect(section).not.toMatch(/none/);
    expect(section).toMatch(/REAUTH_REQUIRED/);
  });

  it('when the lifecycle could not be read, says unknown, never none', async () => {
    const { ownerActionsWithInterventions } = await import('../server/services/coordinator/coordinator.ts');
    const actions = ownerActionsWithInterventions([], null);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatch(/^UNKNOWN/);
    expect(ownerActionsWithInterventions(['NO_ELIGIBLE_OWNER: x'], lifecycle([]))).toEqual(['NO_ELIGIBLE_OWNER: x']);
  });
});

describe('the coordinator pass on a real database', () => {
  let anchorReady = false;
  beforeAll(async () => {
    await freshProject();
    const gate = await import('../server/services/intent/gate.ts');
    await gate.seedOwnerIntents();
    anchorReady = true;
  }, 120_000);
  afterAll(async () => { await teardown(); });

  const post = (sequence: number, status: 'RUNNING' | 'DONE', finding: { code: string; severity: 'HIGH'; detail: string } | null, observedAt: string) => ({
    schema: STATUS_SCHEMA, eventId: `syn-rec-${sequence}`, objective: null, objectiveClass: 'SUPPORT_INFRASTRUCTURE', subject: { kind: 'ARTIFACT', ref: 'dispatch:planning' }, producer: 'EXECUTION',
    observedAt, sequence, status, evidence: [], finding, responsibleOwner: null, nextAction: null, dependencies: [], resolutionCondition: null,
  });

  it('a finding closed (VERIFIED) and recurring inside the window is REOPENED and investigated, not only a new episode', async () => {
    expect(anchorReady).toBe(true);
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const { getDb } = await import('../server/db/database.ts');
    const t0 = Date.now();
    const starvation = { code: 'EXECUTION_STARVATION', severity: 'HIGH' as const, detail: 'SYNTHETIC ready planning work beside an idle capable worker' };
    expect(await svc.postTeamStatus(post(1, 'RUNNING', starvation, new Date(t0).toISOString()), 'test')).toMatchObject({ stored: true });
    svc.resetCoordinatorForTests();
    const first = (await svc.coordinatorPass(t0 + 60_000))!;
    const key = first.view.findings.find((f) => f.code === 'TEAM_REPORTED_FINDING' && f.subject.includes('EXECUTION_STARVATION'))!.key;
    expect(first.routed).toContain(key);

    // The condition clears on a complete read: the coordinator verifies and closes the episode.
    await svc.postTeamStatus(post(2, 'DONE', null, new Date(t0 + 2 * 60_000).toISOString()), 'test');
    svc.resetCoordinatorForTests();
    const cleared = (await svc.coordinatorPass(t0 + 3 * 60_000))!;
    expect(cleared.partial).toEqual([]);
    expect(cleared.closed).toContain(key);
    expect((await getDb().all(`SELECT id FROM failure_events WHERE kind = 'VERIFIED' AND work_ref = ?`, [key])).length).toBe(1);

    // Other findings close in the same window, more of them than any page of closures: they must not crowd this
    // finding's own closure out of the recurrence check.
    const { recordEvent } = await import('../server/repos/events.ts');
    const anchor = (await getDb().get<{ project_id: string }>(`SELECT project_id FROM project_events WHERE event_type = 'COORDINATION_CLOSED' AND entity_id = ?`, [`coord-finding.${key}`]))!.project_id;
    for (let i = 0; i < 60; i++) {
      await recordEvent({ projectId: anchor, entityType: 'PROJECT', entityId: `coord-finding.SYNTHETIC_OTHER:-:other-${i}`, eventType: 'COORDINATION_CLOSED', payload: { key: `SYNTHETIC_OTHER:-:other-${i}`, code: 'SYNTHETIC_OTHER', closedBecause: 'synthetic crowding closure' } });
    }

    // It comes back inside the window: the closure is reopened and the mechanism investigated.
    await svc.postTeamStatus(post(3, 'RUNNING', starvation, new Date(t0 + 4 * 60_000).toISOString()), 'test');
    svc.resetCoordinatorForTests();
    const again = (await svc.coordinatorPass(t0 + 5 * 60_000))!;
    expect(again.routed).toContain(key);
    const reopened = await getDb().all<{ work_ref: string }>(`SELECT work_ref FROM failure_events WHERE kind = 'REOPENED' AND work_ref = ?`, [key]);
    expect(reopened).toHaveLength(1);
    const inv = await getDb().all<{ detail: string }>(`SELECT detail FROM failure_events WHERE kind = 'INVESTIGATION' AND work_ref = ? AND detail LIKE '%recurring failure%'`, [key]);
    expect(inv.length).toBeGreaterThan(0);
    const routing = await getDb().all<{ payload: string }>(`SELECT payload FROM project_events WHERE event_type = 'COORDINATION_FINDING' AND entity_id = ? ORDER BY created_at`, [`coord-finding.${key}`]);
    expect(JSON.parse(routing.at(-1)!.payload)).toMatchObject({ reopened: true, recurrences: 1 });
    svc.resetCoordinatorForTests();
    const after = (await svc.coordinatorPass(t0 + 6 * 60_000))!;
    expect(after.view.findings.find((f) => f.key === key)!.stage).toBe('REOPENED');
  });

  it('a HIGH finding ACKNOWLEDGED past its bound with no corrective work is escalated to corrective work once', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const { getDb } = await import('../server/db/database.ts');
    const t0 = Date.now();
    const unrefereed = { code: 'PUBLISHED_UNREFEREED', severity: 'HIGH' as const, detail: 'SYNTHETIC a plan was published and no referee verdict is recorded' };
    await svc.postTeamStatus({ ...post(10, 'RUNNING', unrefereed, new Date(t0).toISOString()), subject: { kind: 'GOAL', ref: 'wst_5e3a85b8ae854e2a9cc4' }, producer: 'PLANNING', eventId: 'syn-ack-1' }, 'test');
    svc.resetCoordinatorForTests();
    const routedPass = (await svc.coordinatorPass(t0 + 60_000))!;
    const key = routedPass.view.findings.find((f) => f.subject.includes('PUBLISHED_UNREFEREED'))!.key;
    expect(routedPass.agedEscalated).not.toContain(key);
    svc.resetCoordinatorForTests();
    const acknowledged = (await svc.coordinatorPass(t0 + 2 * 60_000))!;
    expect(acknowledged.view.findings.find((f) => f.key === key)!.stage).toBe('ACKNOWLEDGED');
    expect(acknowledged.agedEscalated).not.toContain(key);

    // Four days later, still ACKNOWLEDGED and nothing assigned: escalated once.
    svc.resetCoordinatorForTests();
    const late = (await svc.coordinatorPass(t0 + 4 * 24 * H))!;
    expect(late.agedEscalated).toContain(key);
    svc.resetCoordinatorForTests();
    const later = (await svc.coordinatorPass(t0 + 4 * 24 * H + 11 * 60_000))!;
    expect(later.agedEscalated).not.toContain(key);
    const rows = await getDb().all<{ detail: string }>(`SELECT detail FROM failure_events WHERE kind = 'INVESTIGATION' AND operation = 'acknowledgement_aged' AND work_ref = ?`, [key]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toMatch(/^ENGINEERING_REPAIR/);
  });
  it('an aged acknowledgement whose corrective work is already open is not escalated (correctiveRef is read, not null)', async () => {
    const svc = await import('../server/services/coordinator/coordinator.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { upsertCandidate } = await import('../server/repos/improvement.ts');
    const t0 = Date.now();
    const goal = 'wst_corrective_open';
    const unrefereed = { code: 'PUBLISHED_UNREFEREED', severity: 'HIGH' as const, detail: 'SYNTHETIC a plan was published and no referee verdict is recorded (corrective work open)' };
    await svc.postTeamStatus({ ...post(20, 'RUNNING', unrefereed, new Date(t0).toISOString()), subject: { kind: 'GOAL', ref: goal }, producer: 'PLANNING', eventId: 'syn-ack-open-1' }, 'test');
    svc.resetCoordinatorForTests();
    const routedPass = (await svc.coordinatorPass(t0 + 60_000))!;
    const finding = routedPass.view.findings.find((f) => f.subject.includes('PUBLISHED_UNREFEREED') && f.goalId === goal);
    expect(finding).toBeDefined();
    svc.resetCoordinatorForTests();
    expect((await svc.coordinatorPass(t0 + 2 * 60_000))!.view.findings.find((f) => f.key === finding!.key)!.stage).toBe('ACKNOWLEDGED');

    // The improvement loop already holds the corrective work for this goal and code (the key failureMemoryWeaknesses mints).
    await upsertCandidate({
      weaknessKey: `FAILURE:${goal}:UNFAMILIAR:${finding!.code}`, kind: 'FAILURE_MEMORY_BLOCKER', title: 'SYNTHETIC', problem: 'SYNTHETIC',
      metric: 'PLANNING_BRAIN_DEFECT_RATE', downstreamMetric: 'OWNER_INTERVENTIONS_PER_DAY', ownerComponent: 'server/services/planning', frequency: 1, denominator: 1,
      scope: 'GENERAL', severity: 'HIGH', evidence: {},
    } as Parameters<typeof upsertCandidate>[0]);
    svc.resetCoordinatorForTests();
    const late = (await svc.coordinatorPass(t0 + 4 * 24 * H))!;
    expect(late.agedEscalated).not.toContain(finding!.key);
    const rows = await getDb().all(`SELECT id FROM failure_events WHERE kind = 'INVESTIGATION' AND operation = 'acknowledgement_aged' AND work_ref = ?`, [finding!.key]);
    expect(rows).toHaveLength(0);
  });
});
