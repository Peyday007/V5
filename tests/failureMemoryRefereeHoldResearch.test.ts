/**
 * FAILURE:*:M-NO-OUTCOME-PROGRESS:INVESTIGATION_UNACTIONED, research side, on real Brain services and a fresh project.
 *
 * The instruction referee REJECTS a goal's research pass (its words name a milestone as the end), the failure memory
 * investigates the INTENT_REFEREE detection and routes it ENGINEERING_REPAIR. Before the repair nothing ever answered
 * that investigation: the held goal was re-asked unchanged on every tick, and when its words were corrected and the
 * referee admitted the pass, no REPAIRED row was written — so 72 h later the coordinator reported
 * INVESTIGATION_UNACTIONED. Synthetic rows stand in for the world: this is test evidence, not a production observation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A switch that makes the failure memory refuse a REPAIRED row, so a failing close of a hold can be reproduced. Off by
// default: every other call goes to the real repository.
const refuse = vi.hoisted(() => ({ repaired: false }));
vi.mock('../server/repos/failureMemory.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../server/repos/failureMemory.ts')>();
  return {
    ...real,
    recordFailureEvent: (async (input: Parameters<typeof real.recordFailureEvent>[0]) => {
      if (refuse.repaired && input.kind === 'REPAIRED') throw new Error('failure memory refused the write');
      return real.recordFailureEvent(input);
    }) as typeof real.recordFailureEvent,
  };
});
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { createWorkstream, getWorkstream, recordWorkstreamEvent, workstreamEventsOfKind } from '../server/repos/register.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { getDb } from '../server/db/database.ts';
import { FUNNEL_EVENT, FUNNEL_HELD_EVENT, researchFunnelTick, runResearchFunnel } from '../server/services/research/researchOperation.ts';
import * as gate from '../server/services/intent/gate.ts';
import { readCoordinatorInputs } from '../server/services/coordinator/coordinator.ts';
import { deriveView } from '../server/domain/coordinator.ts';

let projectId = '';
let userId = '';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `rh-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Find fast cash with little capital.' })).ok).toBe(true);
  gate.forgetIntentCache();
  refuse.repaired = false;
});

afterEach(() => {
  refuse.repaired = false;
  vi.restoreAllMocks();
});

/** One live target per project, currency and metric: goals that share a project differ by currency. */
async function goal(title: string, intent: string, currency = 'USD'): Promise<string> {
  const g = await createWorkstream({ projectId, title, intent, purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  const set = await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'COLLECTED_CASH', amountCents: 100_000, currency, projectId, now: new Date(Date.now() - 60_000) });
  expect(set.ok).toBe(true);
  return g.id;
}

const rows = (goalId: string, kind: string) =>
  getDb().all<{ id: string; operation: string | null; signature: string }>(`SELECT id, operation, signature FROM failure_events WHERE goal_id = ? AND kind = ? AND failure_code = 'INTENT_REFEREE'`, [goalId, kind]);

async function unactioned(goalId: string, atMs: number): Promise<boolean> {
  const { readings } = await readCoordinatorInputs(atMs, 30_000);
  return deriveView(readings).findings.some((f) => f.code === 'INVESTIGATION_UNACTIONED' && f.goalId === goalId);
}

describe('a research pass the referee held is closed in the failure memory when it is corrected', () => {
  it('reproduces INVESTIGATION_UNACTIONED, then the corrected pass records REPAIRED + RESUMED and the coordinator no longer reports it', async () => {
    const goalId = await goal('Clear the research queue', 'Clear the research queue to zero.');

    const first = await runResearchFunnel(goalId);
    expect(first.recorded).toBe(false);
    expect(first.held?.code).toBeTruthy();
    const investigations = await rows(goalId, 'INVESTIGATION');
    expect(investigations.length).toBeGreaterThan(0);
    expect(investigations.some((r) => JSON.parse(r.signature)['route'] === 'ENGINEERING_REPAIR')).toBe(true);
    expect(await rows(goalId, 'REPAIRED')).toHaveLength(0);

    // The recorded failure class: 73 h on, the investigation has no delivered repair.
    const later = Date.now() + 73 * 3_600_000;
    expect(await unactioned(goalId, later)).toBe(true);

    // The goal's words are corrected; the referee admits the pass.
    await getDb().run(`UPDATE workstreams SET title = ?, intent = ? WHERE id = ?`, ['Earn the first revenue', 'Earn the first $1,000 of revenue from a service people pay for.', goalId]);
    const second = await runResearchFunnel(goalId);
    expect(second.held).toBeUndefined();
    expect(await rows(goalId, 'REPAIRED')).toHaveLength(1);
    expect(await rows(goalId, 'RESUMED')).toHaveLength(1);
    expect(await unactioned(goalId, later)).toBe(false);

    // Once per hold: another admitted pass writes nothing more.
    await runResearchFunnel(goalId, new Date(Date.now() + 2 * 3_600_000));
    expect(await rows(goalId, 'REPAIRED')).toHaveLength(1);
  });

  it('does not re-ask an unchanged hold on every pass, and re-judges at once when the goal words change', async () => {
    const goalId = await goal('Clear the research queue', 'Clear the research queue to zero.');
    await runResearchFunnel(goalId);
    const detections = (await rows(goalId, 'DETECTED')).length;
    expect(detections).toBeGreaterThan(0);

    const again = await runResearchFunnel(goalId, new Date(Date.now() + 60 * 60_000));
    expect(again.recorded).toBe(false);
    expect(again.reason).toMatch(/unchanged since/);
    expect(await workstreamEventsOfKind(goalId, FUNNEL_HELD_EVENT, '1970-01-01T00:00:00.000Z', 10)).toHaveLength(1);
    expect((await rows(goalId, 'DETECTED')).length).toBe(detections);

    // A changed word is judged now, not after the recheck interval.
    await getDb().run(`UPDATE workstreams SET intent = ? WHERE id = ?`, ['Drain our backlog to empty.', goalId]);
    const changed = await runResearchFunnel(goalId, new Date(Date.now() + 2 * 60 * 60_000));
    expect(changed.reason).not.toMatch(/unchanged since/);
    expect(await workstreamEventsOfKind(goalId, FUNNEL_HELD_EVENT, '1970-01-01T00:00:00.000Z', 10)).toHaveLength(2);
  });
  it('the tick does not hand unchanged held goals the slots of a goal that can progress, after the first interval too', async () => {
    // Held first, so every hold is older than the admissible goal's last pass and would sort ahead of it.
    const heldGoals: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const id = await goal(`Clear the research queue ${i}`, 'Clear the research queue to zero.', ['USD', 'EUR', 'GBP'][i]);
      expect((await runResearchFunnel(id)).held?.code).toBeTruthy();
      heldGoals.push(id);
    }
    const open = await goal('Earn the first revenue', 'Earn the first $1,000 of revenue from a service people pay for.', 'CAD');
    await new Promise((r) => setTimeout(r, 5));
    expect((await runResearchFunnel(open)).held).toBeUndefined();
    // Its last recorded pass is newer than every hold (a pass needs live discoveries; the row stands in for one).
    await recordWorkstreamEvent({ workstreamId: open, kind: FUNNEL_EVENT, summary: 'SYNTHETIC earlier pass', detail: {}, actorRef: 'test' });

    // Two hours on: past FUNNEL_EVERY_MS for every goal, inside FUNNEL_HELD_RECHECK_MS for the unchanged holds.
    const out = await researchFunnelTick(new Date(Date.now() + 2 * 60 * 60_000), 3);
    expect(out.map((r) => r.goalId)).toEqual([open]);
    for (const id of heldGoals) expect(await workstreamEventsOfKind(id, FUNNEL_HELD_EVENT, '1970-01-01T00:00:00.000Z', 10)).toHaveLength(1);

    // A changed word is due at the next tick, not after the recheck interval.
    await getDb().run(`UPDATE workstreams SET intent = ? WHERE id = ?`, ['Drain our backlog to empty.', heldGoals[0]]);
    const next = await researchFunnelTick(new Date(Date.now() + 3 * 60 * 60_000), 3);
    expect(next.map((r) => r.goalId)).toContain(heldGoals[0]);
    expect(next.find((r) => r.goalId === heldGoals[0])?.reason).not.toMatch(/unchanged since/);
  });

  it('a close that fails is logged with its reason, not swallowed, and the next admitted pass closes the hold', async () => {
    const goalId = await goal('Clear the research queue', 'Clear the research queue to zero.');
    expect((await runResearchFunnel(goalId)).held?.code).toBeTruthy();
    await getDb().run(`UPDATE workstreams SET title = ?, intent = ? WHERE id = ?`, ['Earn the first revenue', 'Earn the first $1,000 of revenue from a service people pay for.', goalId]);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    refuse.repaired = true;
    const admitted = await runResearchFunnel(goalId);
    expect(admitted.held).toBeUndefined();
    expect(await rows(goalId, 'REPAIRED')).toHaveLength(0);
    const said = warn.mock.calls.map((c) => String(c[0])).filter((m) => /closing the .*hold/.test(m) && m.includes(goalId));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/failure memory refused the write/);

    refuse.repaired = false;
    await runResearchFunnel(goalId, new Date(Date.now() + 2 * 3_600_000));
    expect(await rows(goalId, 'REPAIRED')).toHaveLength(1);
    expect(await rows(goalId, 'RESUMED')).toHaveLength(1);
  });
});
