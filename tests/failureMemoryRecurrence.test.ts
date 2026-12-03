/**
 * The recorded class (operator deficiency RECURRING_OPERATIONAL_FAILURE:65312289b09a2de6, 2026-12-02):
 * EXECUTION_STARVATION and STALE_LEASE were each "repaired and verified" four times in 24 h with
 * `recovery.reopened = 0`, and HIGH PUBLISHED_UNREFEREED sat ACKNOWLEDGED from 2026-11-28 with no corrective work.
 * A recurrence inside the monitoring window after VERIFIED must reopen the finding and investigate its mechanism; a
 * HIGH acknowledgement past its bound must become corrective work, once per episode.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { recordFailureEvent } from '../server/repos/failureMemory.ts';
import { findingStage, type FailureKind, type FailureReading } from '../server/domain/coordinator.ts';
import {
  ACKNOWLEDGEMENT_SLA_MS,
  AGED_ACKNOWLEDGEMENT_OPERATION,
  RECURRENCE_WINDOW_MS,
  agedAcknowledgements,
  correctiveRefFor,
  escalateAged,
  recurrenceOf,
  reopenOnRecurrence,
  type AcknowledgedFinding,
  type PriorClosure,
} from '../server/services/failureMemory/recurrence.ts';

const H = 3_600_000;
const NOW = Date.parse('2026-12-02T23:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

const closure = (over: Partial<PriorClosure> = {}): PriorClosure => ({
  code: 'EXECUTION_STARVATION',
  key: 'starvation:PLANNING_SYSTEM',
  mechanismId: null,
  cause: null,
  verifiedAt: iso(NOW - 2 * H),
  workRef: 'imp_starvation_1',
  goalId: null,
  ...over,
});

beforeEach(async () => {
  await freshProject();
});

describe('recurrenceOf: a verified finding that comes back inside its window is reopened', () => {
  it('four verified closures of EXECUTION_STARVATION in 24 h and a fifth occurrence: REOPEN, counted, against the latest closure', () => {
    const closures = [20, 14, 8, 2].map((h, i) => closure({ verifiedAt: iso(NOW - h * H), workRef: `imp_starvation_${i + 1}` }));
    const v = recurrenceOf({ code: 'EXECUTION_STARVATION', key: 'starvation:PLANNING_SYSTEM', mechanismId: null, cause: null }, closures, NOW);
    expect(v.verdict).toBe('REOPEN');
    expect(v.recurrences).toBe(4);
    expect(v.prior?.workRef).toBe('imp_starvation_4');
  });

  it('after the window with a different cause, a different subject, or never verified: NEW', () => {
    const old = closure({ verifiedAt: iso(NOW - RECURRENCE_WINDOW_MS - H), cause: 'dispatcher lease starvation' });
    expect(recurrenceOf({ code: 'EXECUTION_STARVATION', key: 'starvation:PLANNING_SYSTEM', mechanismId: null, cause: 'worker OAuth expired' }, [old], NOW).verdict).toBe('NEW');
    expect(recurrenceOf({ code: 'EXECUTION_STARVATION', key: 'starvation:PLANNING_SYSTEM', mechanismId: null, cause: null }, [old], NOW).verdict).toBe('NEW');
    // Inside the window but a recorded different cause: a different failure.
    expect(recurrenceOf({ code: 'EXECUTION_STARVATION', key: 'starvation:PLANNING_SYSTEM', mechanismId: null, cause: 'worker OAuth expired' }, [closure({ cause: 'dispatcher lease starvation' })], NOW).verdict).toBe('NEW');
    expect(recurrenceOf({ code: 'STALE_LEASE', key: 'stale:PLANNING_SYSTEM', mechanismId: null, cause: null }, [closure()], NOW).verdict).toBe('NEW');
    expect(recurrenceOf({ code: 'EXECUTION_STARVATION', key: 'starvation:RESEARCH_SYSTEM', mechanismId: null, cause: null }, [closure()], NOW).verdict).toBe('NEW');
    expect(recurrenceOf({ code: 'EXECUTION_STARVATION', key: 'starvation:PLANNING_SYSTEM', mechanismId: null, cause: null }, [], NOW).verdict).toBe('NEW');
  });
});

async function readings(code: string): Promise<FailureReading[]> {
  const rows = await getDb().all<{ goal_id: string | null; mechanism_id: string | null; failure_code: string | null; cycle: string; kind: string; classification: string | null; detail: string | null; last_at: string }>(
    `SELECT goal_id, mechanism_id, failure_code, cycle, kind, classification, detail, last_at FROM failure_events WHERE failure_code = ?`,
    [code],
  );
  return rows.map((r) => ({ goalId: r.goal_id, mechanismId: r.mechanism_id, failureCode: r.failure_code, cycle: r.cycle, kind: r.kind as FailureKind, classification: r.classification, route: null, detail: r.detail, lastAt: r.last_at }) as FailureReading);
}

describe('reopenOnRecurrence: the stage is no longer VERIFIED and the mechanism is investigated', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes REOPENED against the original work and one mechanism INVESTIGATION routed ENGINEERING_REPAIR, once per closure', async () => {
    // Every row is stamped by a clock the test sets (reviewer finding F1): the closure is verified two hours before
    // the recurrence, so VERIFIED and REOPENED can never share a millisecond and the stage below is decided by the
    // lifecycle, never by how fast the statements happened to run. Only Date is faked; the database's I/O is real.
    vi.useFakeTimers({ toFake: ['Date'] });
    const routedAt = iso(NOW - 3 * H);
    const verifiedAt = iso(NOW - 2 * H);
    vi.setSystemTime(Date.parse(verifiedAt));
    await recordFailureEvent({ kind: 'INVESTIGATION', cycle: 'ENGINEERING', entryPoint: 'MONITORING', operation: 'execution_starvation', failureCode: 'EXECUTION_STARVATION', workRef: 'imp_starvation_4' });
    await recordFailureEvent({ kind: 'VERIFIED', cycle: 'ENGINEERING', entryPoint: 'MONITORING', operation: 'execution_starvation', failureCode: 'EXECUTION_STARVATION', workRef: 'imp_starvation_4' });
    vi.setSystemTime(NOW);
    const finding = { goalId: null, code: 'EXECUTION_STARVATION' as const, route: { owner: 'EXECUTION' } as never };
    expect(findingStage(finding, routedAt, await readings('EXECUTION_STARVATION'), true)).toBe('VERIFIED');

    const prior = closure({ verifiedAt, workRef: 'imp_starvation_4' });
    const v = recurrenceOf(prior, [prior], NOW);
    expect(v.verdict).toBe('REOPEN');
    const ctx = { cycle: 'ENGINEERING' as const, entryPoint: 'MONITORING' as const, goalId: null, operation: 'execution_starvation' };
    const first = await reopenOnRecurrence(ctx, v);
    expect(first.reopened).toBe(true);
    expect(first.investigation?.route).toBe('ENGINEERING_REPAIR');

    const reopened = await getDb().all<{ work_ref: string | null }>(`SELECT work_ref FROM failure_events WHERE kind = 'REOPENED' AND failure_code = 'EXECUTION_STARVATION'`);
    expect(reopened).toEqual([{ work_ref: 'imp_starvation_4' }]);
    const inv = await getDb().get<{ detail: string }>(`SELECT detail FROM failure_events WHERE kind = 'INVESTIGATION' AND failure_code = 'EXECUTION_STARVATION' AND detail LIKE 'ENGINEERING_REPAIR%'`);
    expect(inv?.detail).toMatch(/recurring failure/);
    expect(inv?.detail).toMatch(/1 verified closure/);
    expect(findingStage(finding, routedAt, await readings('EXECUTION_STARVATION'), true)).toBe('REOPENED');

    // The same closure is reopened once, however often the recurrence is seen.
    expect((await reopenOnRecurrence(ctx, v)).reopened).toBe(false);
    expect((await getDb().all(`SELECT id FROM failure_events WHERE kind = 'REOPENED'`)).length).toBe(1);
  });

  it('a NEW verdict writes nothing', async () => {
    const r = await reopenOnRecurrence({ cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: 'stale_lease' }, { prior: null, recurrences: 0 });
    expect(r).toEqual({ reopened: false, investigation: null });
    expect((await getDb().all(`SELECT id FROM failure_events WHERE kind = 'REOPENED'`)).length).toBe(0);
  });
});

const ack = (over: Partial<AcknowledgedFinding> = {}): AcknowledgedFinding => ({
  key: 'PUBLISHED_UNREFEREED:wst_5e3a85b8ae854e2a9cc4:PLAN',
  code: 'PUBLISHED_UNREFEREED',
  severity: 'HIGH',
  stage: 'ACKNOWLEDGED',
  goalId: 'wst_5e3a85b8ae854e2a9cc4',
  acknowledgedAt: '2026-11-28T09:00:00.000Z',
  correctiveRef: null,
  ...over,
});

describe('agedAcknowledgements and escalateAged: an acknowledgement is not corrective work', () => {
  it('names HIGH PUBLISHED_UNREFEREED acknowledged since 2026-11-28 with nothing assigned; not one inside its bound, assigned, lower severity, or past ACKNOWLEDGED', () => {
    const aged = agedAcknowledgements(
      [
        ack(),
        ack({ key: 'fresh', acknowledgedAt: iso(NOW - 2 * H) }),
        ack({ key: 'assigned', correctiveRef: 'imp_fix' }),
        ack({ key: 'low', severity: 'LOW' }),
        ack({ key: 'repaired', stage: 'REPAIRED' }),
      ],
      ACKNOWLEDGEMENT_SLA_MS,
      NOW,
    );
    expect(aged.map((a) => a.finding.key)).toEqual(['PUBLISHED_UNREFEREED:wst_5e3a85b8ae854e2a9cc4:PLAN']);
    expect(aged[0]!.ageMs).toBeGreaterThan(aged[0]!.slaMs);
  });

  it('records one corrective ENGINEERING_REPAIR investigation per episode', async () => {
    const [aged] = agedAcknowledgements([ack({ acknowledgedAt: new Date(Date.now() - 4 * 24 * H).toISOString() })], ACKNOWLEDGEMENT_SLA_MS, Date.now());
    const first = await escalateAged({ cycle: 'PLANNING' }, aged!);
    expect(first.escalated).toBe(true);
    expect(first.investigation?.route).toBe('ENGINEERING_REPAIR');
    expect((await escalateAged({ cycle: 'PLANNING' }, aged!)).escalated).toBe(false);
    const rows = await getDb().all<{ work_ref: string; goal_id: string }>(`SELECT work_ref, goal_id FROM failure_events WHERE kind = 'INVESTIGATION' AND operation = ?`, [AGED_ACKNOWLEDGEMENT_OPERATION]);
    expect(rows).toEqual([{ work_ref: 'PUBLISHED_UNREFEREED:wst_5e3a85b8ae854e2a9cc4:PLAN', goal_id: 'wst_5e3a85b8ae854e2a9cc4' }]);
  });
});

describe('correctiveRefFor: corrective work already open is a corrective assignment (reviewer finding F5)', () => {
  const f = { key: 'PUBLISHED_UNREFEREED:wst_5e3a85b8ae854e2a9cc4:PLAN', code: 'PUBLISHED_UNREFEREED', goalId: 'wst_5e3a85b8ae854e2a9cc4' };
  it("reads the improvement loop's failure-memory blocker on the finding's goal and code, any attempt", () => {
    expect(correctiveRefFor(f, [{ id: 'imp_a', weaknessKey: 'FAILURE:wst_5e3a85b8ae854e2a9cc4:UNFAMILIAR:PUBLISHED_UNREFEREED' }])).toBe('imp_a');
    expect(correctiveRefFor(f, [{ id: 'imp_b', weaknessKey: 'FAILURE:wst_5e3a85b8ae854e2a9cc4:M-LOST-HANDOFF:PUBLISHED_UNREFEREED#2' }])).toBe('imp_b');
    expect(correctiveRefFor(f, [{ id: 'imp_c', weaknessKey: `COORDINATOR:${f.key}` }])).toBe('imp_c');
  });
  it('another goal, another code, or nothing open is no assignment', () => {
    expect(correctiveRefFor(f, [])).toBeNull();
    expect(correctiveRefFor(f, [{ id: 'x', weaknessKey: 'FAILURE:wst_other:UNFAMILIAR:PUBLISHED_UNREFEREED' }])).toBeNull();
    expect(correctiveRefFor(f, [{ id: 'y', weaknessKey: 'FAILURE:wst_5e3a85b8ae854e2a9cc4:UNFAMILIAR:STALE_LEASE' }])).toBeNull();
    expect(correctiveRefFor({ ...f, goalId: null }, [{ id: 'z', weaknessKey: 'FAILURE:null:UNFAMILIAR:PUBLISHED_UNREFEREED' }])).toBeNull();
  });
  it('an aged acknowledgement whose corrective work is open is not escalated', () => {
    const open = [{ id: 'imp_a', weaknessKey: 'FAILURE:wst_5e3a85b8ae854e2a9cc4:UNFAMILIAR:PUBLISHED_UNREFEREED' }];
    expect(agedAcknowledgements([ack({ correctiveRef: correctiveRefFor(ack(), open) })], ACKNOWLEDGEMENT_SLA_MS, NOW)).toEqual([]);
  });
});
