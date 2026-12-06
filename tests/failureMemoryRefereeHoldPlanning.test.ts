/**
 * A planning hold the instruction referee placed is closed when the same operation is later ACCEPTED
 * (sessionPlanning.refereeHold; failure class M-NO-OUTCOME-PROGRESS INVESTIGATION_UNACTIONED on INTENT_REFEREE).
 *
 * Recorded failure, reproduced: a REJECTED verdict holds a planning transition and the referee DETECTs INTENT_REFEREE,
 * so failure memory opens an investigation routed ENGINEERING_REPAIR. The corrected subject is then ACCEPTED and the
 * transition proceeds — but nothing reached failure_events, so after 72 h the coordinator reported the investigation
 * INVESTIGATION_UNACTIONED for a goal whose planning had already moved on. After the change the acceptance records
 * REPAIRED and RESUMED once per hold, and the coordinator no longer reports it.
 *
 * Real throwaway database, real failure memory and coordinator reader; only the referee's verdict is scripted.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshProject, teardown } from './helpers.ts';

const script: { verdict: 'ACCEPTED' | 'REJECTED' } = { verdict: 'REJECTED' };

vi.mock('../server/services/intent/gate.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/intent/gate.ts')>();
  return {
    ...actual,
    // The referee's verdict is scripted; what it does on a rejection is the real gate's: DETECTED into failure memory.
    referee: async (ctx: { cycle: 'PLANNING'; entryPoint: string; operation: string; goalId?: string | null; workRef?: string | null; stage: string }, subject: { kind: string; ref: string }) => {
      const intent = { intentId: 'INT-PLANNING-SYSTEM', version: 2, digest: 'synthetic' };
      if (script.verdict === 'ACCEPTED') return { verdict: 'ACCEPTED', intent, firstDivergence: null, divergences: [] };
      const first = { stage: ctx.stage, code: 'DIVERGES', detail: 'SYNTHETIC divergence', routeTo: 'planning' };
      const { applyChecks } = await import('../server/services/failureMemory/guard.ts');
      await applyChecks(
        { cycle: ctx.cycle, entryPoint: ctx.entryPoint as never, goalId: ctx.goalId ?? null, projectId: null, operation: ctx.operation, workRef: ctx.workRef ?? null },
        [{ checkId: 'INTENT_REFEREE', mechanismId: 'M-INSTRUCTION-DRIFT', outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `REJECTED ${subject.kind} ${subject.ref} at ${first.stage}: ${first.code} — ${first.detail} (route: ${first.routeTo})`, evidence: { firstBlockedTransition: `${ctx.operation}@${ctx.entryPoint}` } }],
      );
      return { verdict: 'REJECTED', intent, firstDivergence: first, divergences: [first] };
    },
  };
});

let projectId = '';
beforeAll(async () => {
  projectId = (await freshProject()).project.id;
});
afterAll(async () => {
  await teardown();
});

describe('a referee hold on a planning goal is closed by the acceptance that follows it', () => {
  it('REJECTED → INVESTIGATION_UNACTIONED; a later ACCEPTED on the same operation records REPAIRED+RESUMED once, and the coordinator stops reporting it', async () => {
    const { createWorkstream } = await import('../server/repos/register.ts');
    const { refereeHold } = await import('../server/services/planning/sessionPlanning.ts');
    const { readCoordinatorInputs } = await import('../server/services/coordinator/coordinator.ts');
    const { deriveView } = await import('../server/domain/coordinator.ts');
    const { getDb } = await import('../server/db/database.ts');
    const goal = await createWorkstream({ projectId, title: 'SYNTHETIC referee-held planning goal', intent: 'synthetic', purpose: 'CAPABILITY', createdByUserId: null });
    const g = goal.id;
    const carries = { intentId: 'INT-PLANNING-SYSTEM', version: 2, digest: 'synthetic' };

    // The recorded failure: the referee rejects the acceptance of a research result; the transition is held.
    script.verdict = 'REJECTED';
    expect(await refereeHold(g, 'accept_research', 'REVIEW', { kind: 'RESEARCH', ref: `research:${g}:need-1:1`, carries } as never)).toMatch(/REJECTED/);

    const later = Date.now() + 73 * 3_600_000;
    const goalReading = { goalId: g, title: goal.title, purpose: 'CAPABILITY', projectId, live: true, paused: false, terms: { targetAmountCents: null, currency: null, capitalCeilingCents: null, dueAt: null, executionWindowDays: null }, hasPlanningContract: true, planningContractAt: null, lastPlanningEventAt: new Date().toISOString(), lastPlanningProgressAt: new Date().toISOString(), lastPlanningWorkAt: new Date().toISOString(), planningEventsLastDay: 1, publishedPlanAt: null, lastFunnelPassAt: null, lastFunnelReady: 0, lastFunnelReadyAt: null };
    const unactioned = async () => {
      const { readings } = await readCoordinatorInputs(later);
      const view = deriveView({ ...readings, now: new Date(later).toISOString(), goals: [goalReading] });
      return view.findings.filter((f) => f.code === 'INVESTIGATION_UNACTIONED' && f.goalId === g && f.subject === `${g}|INTENT_REFEREE`);
    };
    const inv = await getDb().get<{ signature: string }>(`SELECT signature FROM failure_events WHERE kind = 'INVESTIGATION' AND goal_id = ? AND failure_code = 'INTENT_REFEREE'`, [g]);
    expect(JSON.parse(inv!.signature).route).toBe('ENGINEERING_REPAIR');
    expect(await unactioned()).toHaveLength(1);

    // The corrected result is accepted on the same operation: the hold's lifecycle closes, once.
    script.verdict = 'ACCEPTED';
    expect(await refereeHold(g, 'accept_research', 'REVIEW', { kind: 'RESEARCH', ref: `research:${g}:need-1:2`, carries } as never)).toBeNull();
    expect(await refereeHold(g, 'accept_research', 'REVIEW', { kind: 'RESEARCH', ref: `research:${g}:need-1:3`, carries } as never)).toBeNull();
    // An unrelated operation never held is not "resumed".
    expect(await refereeHold(g, 'dispatch_review', 'EXECUTION', { kind: 'REVISION', ref: `revision:${g}:r1`, carries } as never)).toBeNull();

    const rows = await getDb().all<{ kind: string; cycle: string; entry_point: string; check_id: string; mechanism_id: string; failure_code: string; work_ref: string; operation: string; detail: string }>(
      `SELECT kind, cycle, entry_point, check_id, mechanism_id, failure_code, work_ref, operation, detail FROM failure_events WHERE goal_id = ? AND kind IN ('REPAIRED', 'RESUMED') ORDER BY kind`, [g],
    );
    expect(rows.map((r) => r.kind)).toEqual(['REPAIRED', 'RESUMED']);
    for (const r of rows) {
      expect(r).toMatchObject({ cycle: 'PLANNING', entry_point: 'ACCEPTANCE', check_id: 'INTENT_REFEREE', mechanism_id: 'M-INSTRUCTION-DRIFT', failure_code: 'INTENT_REFEREE', operation: 'accept_research', work_ref: `research:${g}:need-1:2` });
    }
    expect(rows[0]!.detail).toMatch(/SYNTHETIC divergence/);
    expect(await unactioned()).toHaveLength(0);

    // A new hold on the same operation is a new episode: its acceptance closes it once more.
    script.verdict = 'REJECTED';
    expect(await refereeHold(g, 'accept_research', 'REVIEW', { kind: 'RESEARCH', ref: `research:${g}:need-2:1`, carries } as never)).toMatch(/REJECTED/);
    await new Promise((r) => setTimeout(r, 5));
    script.verdict = 'ACCEPTED';
    expect(await refereeHold(g, 'accept_research', 'REVIEW', { kind: 'RESEARCH', ref: `research:${g}:need-2:2`, carries } as never)).toBeNull();
    const n = await getDb().get<{ n: number }>(`SELECT COUNT(*) AS n FROM failure_events WHERE goal_id = ? AND kind = 'RESUMED'`, [g]);
    expect(Number(n!.n)).toBe(2);
  }, 60_000);
});
