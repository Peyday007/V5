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

/*
 * Reviewer finding F7-consumer-untested: the recurrence a coordinator pass records must reach a consumer. Production,
 * 2026-12-02: the coordinator closed EXECUTION_STARVATION / STALE_LEASE VERIFIED and reopened them under
 * `coordinator:<code>` (filed under cycle PLANNING), while `execution.recovery` read {verified: 25, reopened: 0} and no
 * improvement work was raised. These read the rows through the two real consumers — the watchdog's
 * `executionLifecycle().recovery` and the improvement loop's `executionInvestigations` → `executionDefectWeaknesses`
 * (server/services/improvement/loop.ts) — so a regression in any link fails here.
 */
describe('a reopened execution finding and a goal-less aged acknowledgement reach their consumers', () => {
  const week = () => iso(Date.now() - 7 * 24 * H);
  const lifecycle = async (code: string, opts: { cycle: 'PLANNING' | 'ENGINEERING' }) => {
    const operation = `coordinator:${code}`;
    const key = `${code}:-:${code === 'STALE_LEASE' ? 'stale' : 'starvation'}:PLANNING_SYSTEM`;
    // As the coordinator writes them: the investigation (pre-F7 passes filed it under PLANNING), its VERIFIED close
    // (closeCleared, cycle SHARED), and the REOPENED the recurrence writes (reopenOnRecurrence).
    await recordFailureEvent({ kind: 'INVESTIGATION', cycle: opts.cycle, entryPoint: 'MONITORING', operation, failureCode: code, detail: `SYNTHETIC ${code}`, workRef: key });
    await recordFailureEvent({ kind: 'VERIFIED', cycle: 'SHARED', entryPoint: 'MONITORING', operation, failureCode: code, checkId: code, detail: 'condition cleared', workRef: key });
    await recordFailureEvent({ kind: 'REOPENED', cycle: 'ENGINEERING', entryPoint: 'MONITORING', operation, failureCode: code, detail: `${code} recurred after it was verified`, workRef: key });
    return operation;
  };

  it('watchdog execution.recovery counts the reopening of a coordinator execution-owned finding (was reopened: 0)', async () => {
    await lifecycle('EXECUTION_STARVATION', { cycle: 'PLANNING' });
    await lifecycle('STALE_LEASE', { cycle: 'ENGINEERING' });
    const { executionLifecycle } = await import('../server/services/engineering/watchdog.ts');
    const recovery = (await executionLifecycle(new Date())).recovery;
    expect(recovery.reopened).toBe(2);
    expect(recovery.verified).toBe(2);
    expect(recovery.ownedElsewhere).not.toContain('coordinator:EXECUTION_STARVATION');
    expect(recovery.ownedElsewhere).not.toContain('coordinator:STALE_LEASE');
  });

  it('one REOPENED makes a coordinator execution finding repair work scoped to the execution owner, whatever cycle filed it', async () => {
    const starvation = await lifecycle('EXECUTION_STARVATION', { cycle: 'PLANNING' });
    const stale = await lifecycle('STALE_LEASE', { cycle: 'ENGINEERING' });
    const { executionInvestigations } = await import('../server/repos/failureMemory.ts');
    const { executionDefectWeaknesses } = await import('../server/domain/failureMemory.ts');
    const rows = await executionInvestigations(week());
    for (const op of [starvation, stale]) {
      const row = rows.find((r) => r.operation === op);
      expect(row, op).toBeDefined();
      expect(row!.reopenedCount).toBe(1);
      expect(row!.episodesClosed).toBe(1);
    }
    const weaknesses = executionDefectWeaknesses(rows, iso(Date.now()));
    for (const op of [starvation, stale]) {
      const w = weaknesses.find((x) => x.key === `EXECUTION:${op}`);
      expect(w, op).toBeDefined();
      expect(w!.title).toMatch(/keeps recurring/);
      expect(w!.problem).toMatch(/reopened 1 time\(s\) after a verified repair/);
      expect(w!.mutationScope).toContain('server/services/dispatch/**');
    }
  });

  it('a goal-less finding acknowledged past its bound becomes repair work scoped to its owning team', async () => {
    const aged: AcknowledgedFinding = { key: 'STALE_LEASE:-:stale:PLANNING_SYSTEM', code: 'STALE_LEASE', severity: 'CRITICAL', stage: 'ACKNOWLEDGED', goalId: null, acknowledgedAt: iso(Date.now() - 2 * 24 * H), correctiveRef: null };
    const [one] = agedAcknowledgements([aged], ACKNOWLEDGEMENT_SLA_MS, Date.now());
    expect(one).toBeDefined();
    expect((await escalateAged({ cycle: 'ENGINEERING' }, one!)).escalated).toBe(true);
    const { executionInvestigations } = await import('../server/repos/failureMemory.ts');
    const { executionDefectWeaknesses } = await import('../server/domain/failureMemory.ts');
    const rows = await executionInvestigations(week());
    const row = rows.find((r) => r.operation === `${AGED_ACKNOWLEDGEMENT_OPERATION}:STALE_LEASE`);
    expect(row).toBeDefined();
    // Open, never resumed or verified: past the open bound it is repair work for the owner of STALE_LEASE.
    const { EXECUTION_OPEN_BOUND_MS } = await import('../server/domain/failureMemory.ts');
    const later = iso(Date.parse(row!.lastAt) + EXECUTION_OPEN_BOUND_MS + 60_000);
    const w = executionDefectWeaknesses(rows, later).find((x) => x.key === `EXECUTION:${AGED_ACKNOWLEDGEMENT_OPERATION}:STALE_LEASE`);
    expect(w).toBeDefined();
    expect(w!.mutationScope.length).toBeGreaterThan(0);
    expect(w!.mutationScope.every((s) => s.endsWith('/**'))).toBe(true);
  });
});
