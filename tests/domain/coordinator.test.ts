/**
 * Reviewer finding F4 on the 2026-12-02T23:00Z report class (operator deficiency
 * RECURRING_OPERATIONAL_FAILURE:65312289b09a2de6):
 *  - interventions whose next transition belongs to a Brain owner ("not an owner action — …") were pushed into
 *    ownerActions, which the report prints under OWNER ACTION NEEDED and truncates to five, so a non-owner line could
 *    appear under that heading and push a real owner action out of the visible five;
 *  - verifiedProgress kept listing a VERIFIED repair that a recurrence later REOPENED as "repair … verified", so the
 *    recurrences read as progress.
 * The coordinated view the service hands the renderer (`deriveCoordinatorView`) must make neither true. Pure: no
 * database is opened.
 */
import { describe, expect, it } from 'vitest';
import { EXISTING_OWNER_CADENCE, renderCoordinatorReport, type CoordinatorReadings, type FailureReading } from '../../server/domain/coordinator.ts';
import { deriveCoordinatorView, reopenedRepairLines } from '../../server/services/coordinator/coordinator.ts';

const NOW = '2026-12-02T23:00:00.000Z';
const T0 = Date.parse(NOW);
const at = (h: number) => new Date(T0 - h * 3_600_000).toISOString();

type Lifecycle = NonNullable<CoordinatorReadings['lifecycle']>;
const lifecycle = (ownerInterventions: { kind: string; subject: string; detail: string }[]): Lifecycle => ({
  readAt: NOW,
  routineWork: { ready: 0, dueIntents: 0, awaitingArrival: 0, running: 0, recovering: 0, deferred: [] },
  handoffs: { packetsAwaitingAdvance: 0, packetsPastSweepWindow: 0, sweepWindowMinutes: 30 },
  supervision: {},
  ownerInterventions,
} as unknown as Lifecycle);

const readings = (over: Partial<CoordinatorReadings> = {}): CoordinatorReadings => ({
  now: NOW, intents: [{ intentId: 'INT-PLANNING-SYSTEM', version: 2, digest: 'abcdef0123', observableOutcome: 'the planning outcome', source: 'x' }], goals: [], verdicts: [], failures: [], statusEvents: [], pools: [],
  routed: {}, resumptions: {}, missing: [], lastPassAt: null, notices: [], cadence: EXISTING_OWNER_CADENCE, ...over,
});

const ownerSection = (text: string) => text.split('OWNER ACTION NEEDED')[1]!.split('\n\n')[0]!;

describe('OWNER ACTION NEEDED holds only what needs a person', () => {
  const interventions = [
    { kind: 'SURFACE_RECOVERY_EXHAUSTED', subject: 'Factory surface 1', detail: '3 automatic probe(s) failed; last REAUTH_REQUIRED. Sign in again on the Factory surface.' },
    { kind: 'SURFACE_RECOVERY_EXHAUSTED', subject: 'Caleb 3-C', detail: '3 automatic probe(s) failed; last NO_MCP.' },
    { kind: 'PLAN_APPROVAL', subject: 'pkt_1', detail: 'wait for a person to approve the plan' },
    { kind: 'OPERATOR_WRITE', subject: 'NO_SURFACE_SERVES_THIS_PROJECT', detail: '1198 intent(s) wait for an operator write' },
    // Three whose next transition belongs to a Brain owner: before the fix they filled the visible five.
    { kind: 'OPERATOR_WRITE', subject: 'NO_CAPACITY', detail: '4 intent(s) wait for the dispatcher' },
    { kind: 'OPERATOR_WRITE', subject: 'LEASE_HELD', detail: '2 intent(s) wait for the work queue to reclaim a lease' },
    { kind: 'OPERATOR_WRITE', subject: 'BACKOFF', detail: '1 intent(s) wait for their retry window' },
    // A real owner action listed after them.
    { kind: 'SECRET_MISSING', subject: 'Instantly', detail: 'the owner must paste the workspace key' },
  ];

  it('a Brain-owned intervention is never printed under the heading and never pushes a real owner action out of the five', () => {
    const view = deriveCoordinatorView(readings({ lifecycle: lifecycle(interventions) }));
    expect(view.ownerActions.some((a) => a.startsWith('not an owner action'))).toBe(false);
    expect(view.brainOwnedInterventions).toHaveLength(3);
    expect(view.brainOwnedInterventions.every((a) => a.startsWith('OPERATOR_WRITE ') && /Brain owner/.test(a))).toBe(true);
    const section = ownerSection(renderCoordinatorReport(view, { prev: null, cadence: EXISTING_OWNER_CADENCE, periodEnd: NOW, deliveryLine: null }).text);
    expect(section).not.toMatch(/not an owner action/);
    expect(section).not.toMatch(/NO_CAPACITY|LEASE_HELD|BACKOFF/);
    expect(section).toMatch(/REAUTH_REQUIRED/);
    expect(section).toMatch(/SECRET_MISSING Instantly/);
  });

  it('with only Brain-owned interventions the section reads none, and an unread lifecycle still reads unknown', () => {
    const brainOnly = deriveCoordinatorView(readings({ lifecycle: lifecycle(interventions.slice(4, 7)) }));
    expect(brainOnly.ownerActions).toEqual([]);
    expect(brainOnly.brainOwnedInterventions).toHaveLength(3);
    const unread = deriveCoordinatorView(readings({ lifecycle: null }));
    expect(unread.ownerActions).toHaveLength(1);
    expect(unread.ownerActions[0]).toMatch(/^UNKNOWN/);
  });
});

describe('a reopened repair is not verified progress', () => {
  const row = (code: string, kind: FailureReading['kind'], h: number, goalId: string | null = 'wst_p'): FailureReading => ({
    goalId, mechanismId: kind === 'INVESTIGATION' ? 'M-LOST-HANDOFF' : null, failureCode: code, cycle: kind === 'INVESTIGATION' ? 'PLANNING' : 'SHARED', kind,
    classification: kind === 'INVESTIGATION' ? 'BROKEN_SOFTWARE_OR_HANDOFF' : null, route: kind === 'INVESTIGATION' ? 'ENGINEERING_REPAIR' : null, detail: null, firstAt: at(h), lastAt: at(h),
  });

  it('drops a VERIFIED closure a later REOPENED row of the same code and goal undid, and keeps the rest', () => {
    const failures = [
      row('EXECUTION_STARVATION', 'INVESTIGATION', 20), row('EXECUTION_STARVATION', 'VERIFIED', 10), row('EXECUTION_STARVATION', 'REOPENED', 6),
      row('STALE_LEASE', 'INVESTIGATION', 20), row('STALE_LEASE', 'VERIFIED', 9), row('STALE_LEASE', 'REOPENED', 3),
      row('MISSED_HANDOFF', 'INVESTIGATION', 20), row('MISSED_HANDOFF', 'VERIFIED', 8),
      // A reopening older than the closure (an earlier episode) does not undo it.
      row('REPAIR_NOT_RESUMED', 'INVESTIGATION', 30), row('REPAIR_NOT_RESUMED', 'REOPENED', 12), row('REPAIR_NOT_RESUMED', 'VERIFIED', 7),
      // Another goal's reopening does not undo this goal's closure.
      row('TEAM_SILENT', 'INVESTIGATION', 20), row('TEAM_SILENT', 'VERIFIED', 5), row('TEAM_SILENT', 'REOPENED', 2, 'wst_other'),
    ];
    expect([...reopenedRepairLines(failures)].sort()).toEqual([`repair of EXECUTION_STARVATION verified ${at(10)} on wst_p`, `repair of STALE_LEASE verified ${at(9)} on wst_p`]);
    const plan = deriveCoordinatorView(readings({ failures })).objectives.find((o) => o.objectiveClass === 'PLANNING_SYSTEM')!;
    expect(plan.verifiedProgress.some((l) => /EXECUTION_STARVATION|STALE_LEASE/.test(l))).toBe(false);
    expect(plan.verifiedProgress.filter((l) => /MISSED_HANDOFF|REPAIR_NOT_RESUMED|TEAM_SILENT/.test(l))).toHaveLength(3);
  });
});
