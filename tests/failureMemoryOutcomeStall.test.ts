/**
 * FAILURE:wst_5e3a85b8ae854e2a9cc4:M-NO-OUTCOME-PROGRESS:STAGNATION — "Planning … is active but not advancing: 9 planning
 * event(s) in the last day but no revision, check, review or final for 108 h (activity is not progress)."
 *
 * The failure class: a parked open question is handed to the research owner (`startNeedWork`), which REFUSES it; every
 * later pass must neither re-send it nor record it as planning activity the coordinator counts while no revision, check,
 * review or final is produced. Before this change a recorded refusal exhausted the question by its action key, but the
 * refusal carried no record of the need it was judged on: a need that changed after the refusal (re-asked a different
 * way, reopened) stayed exhausted for good and was never researched again — and a pass that
 * re-sent a known refusal still recorded a QUEUED event. After it, a refusal on an unchanged need is exhausted (the stop
 * it leaves is still challenged by an independent reviewer), a pass that only re-hits a known refusal records nothing,
 * a need that changed is dispatched again, and research that was allocated is untouched.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import type { PlanExecutor } from '../server/domain/planReady.ts';

/** Needs the research owner refuses in this test; every other need goes to the real owner. */
const refuse = new Set<string>();
const dispatched: string[] = [];
vi.mock('../server/services/cash/operate.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/services/cash/operate.ts')>();
  return {
    ...actual,
    startNeedWork: async (...args: Parameters<typeof actual.startNeedWork>) => {
      dispatched.push(args[0].id);
      if (refuse.has(args[0].id)) return { kind: 'REFUSED' as const, needId: args[0].id, reason: 'its opening is not worth researching: the recorded test refusal' };
      return actual.startNeedWork(...args);
    },
  };
});

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'stall-author/s1', model: 'claude-opus-5-5' };

let dir = '';
let world: { projectId: string; userId: string };

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outcome-stall-'));
  const { buildTemplate, proveDeliverables } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const file = path.join(dir, 'stall.db');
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

const OBJECTIVE = 'Collect $10,000 in customer revenue within 30 days. Maximum total spending: $2,000.';
const terms = {
  targetCents: 1_000_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30, totalSpendCapCents: 200_000, preProofSpendCapCents: 200_000, exposureCapCents: 200_000,
  proofCondition: 'two paid orders from distinct buyers', ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [],
};
const route = (over: Record<string, unknown> = {}) => ({
  title: 'Bookkeeping clean-up for dental practices', buyerKind: 'B2B', mechanism: 'CAPABILITY_ARBITRAGE', industry: 'dental practices',
  payer: 'Independent dental practices', offer: 'A year-end bookkeeping clean-up', price: 750, channel: 'Email to practice managers',
  performer: 'SUBCONTRACTOR', fulfiller: 'A quoted bookkeeping contractor', directCost: 150, capital: 150, ownerHoursPerDeal: 0,
  acquisitionCostPerSale: null, daysToFirstCash: 10, buyerCount: null, volumeBasis: '', assumptions: 'test route', ownerFit: 'no owner work',
  searches: { price: [], demand: [], volume: [] }, ...over,
});

let previousGoal: string | null = null;
/** A goal with a current revision that weighs all its openings, and exactly one parked open question left. */
async function goalWithOneParkedQuestion(over: Record<string, unknown>): Promise<{ goalId: string; needId: string }> {
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const svc = await import('../server/services/planning/sessionPlanning.ts');
  const { closeNeed } = await import('../server/services/cash/needs.ts');
  if (previousGoal) await (await import('../server/repos/register.ts')).archiveWorkstream(previousGoal, 'next test case');
  const g = await createGoal({ projectId: world.projectId, objective: OBJECTIVE, actorRef: `person:${world.userId}`, userId: world.userId });
  if (!g.ok) throw new Error(`goal not created: ${g.reason}`);
  const goalId = g.goal.id;
  previousGoal = goalId;
  const c = await svc.establishContract({ goalId, words: OBJECTIVE, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-12-03' }, terms: terms as never, actor: AUTHOR });
  const a = await svc.admitRoutes({ goalId, routes: [route(over)], actor: AUTHOR });
  expect(a.refused).toEqual([]);
  expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
  const ids = a.filed.map((f) => f.id);
  const others = (await svc.accountForIds(goalId)).filter((id) => !ids.includes(id)).map((opportunityId) => ({ opportunityId, why: "another goal's route" }));
  const revision: PlanRevisionInput = {
    goalId, contractDigest: c.contract.digest, parentRevisionId: null, stance: 'NO_PLAN',
    strategy: { title: 'no plan', opportunityIds: [], why: 'no weighed opening reaches the target inside the limits' },
    alternatives: [{ title: 'do nothing', why: 'collects nothing' }],
    steps: [], cash: [], proofDay: null, quantities: [], sources: [], validation: null,
    noPlan: { decisiveGap: 'the deals needed exceed the spend cap', resolution: 'none inside the limits', decisiveLinks: ['ECONOMICS'], basis: 'OWNER_CONSTRAINT' },
    reach: null, answers: [], chain: ids.map((id) => ({ opportunityId: id, missing: ['ECONOMICS'] })), resolves: ['ECONOMICS'], excluded: others,
  };
  await svc.submitRevision({ revision, actor: AUTHOR, today: '2026-12-03' });
  if (!(await svc.openQuestions(goalId)).some((q) => q.parked)) {
    // The world raised no question on this opening yet: raise one the way Brain keys it, parked (no research started).
    const { createNeed } = await import('../server/repos/cashPortfolio.ts');
    const { questionKey } = await import('../server/services/cash/conditions.ts');
    await createNeed({ projectId: world.projectId, opportunityId: ids[0]!, blockedAction: 'plan', whyItMatters: 'the plan rests on it', recommendedPath: 'research it', setupEffort: 'research', nextStep: 'establish the buyer volume', completionCondition: 'a sourced buyer volume', requestKey: questionKey(ids[0]!, 'buyerVolume') });
  }
  const parked = (await svc.openQuestions(goalId)).filter((q) => q.parked);
  expect(parked.length).toBeGreaterThan(0);
  const [keep, ...rest] = parked;
  for (const q of [...rest, ...(await svc.openQuestions(goalId)).filter((x) => !x.parked)]) await closeNeed({ needId: q.needId, to: 'WITHDRAWN', resolution: 'settled for this test', actorUserId: 'BRAIN' });
  expect((await svc.openQuestions(goalId)).map((q) => q.needId)).toEqual([keep!.needId]);
  return { goalId, needId: keep!.needId };
}

async function queuedEvents(goalId: string) {
  const svc = await import('../server/services/planning/sessionPlanning.ts');
  const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
  return (await workstreamEventsOfKind(goalId, svc.PLANNING_EVENTS.continuation, '1970-01-01T00:00:00.000Z', 500)).filter((e) => e.detail['phase'] === 'QUEUED');
}

describe('M-NO-OUTCOME-PROGRESS: a refused research dispatch is not re-sent as planning activity', () => {
  it('a question the research owner refuses is exhausted, records no further activity, and leaves a challenged stop; a changed need is dispatched again', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { goalId, needId } = await goalWithOneParkedQuestion({ title: 'Grant paperwork for nurseries', payer: 'Plant nurseries', industry: 'nurseries', offer: 'Grant paperwork' });
    refuse.add(needId);
    const before = await svc.planningContinuation(goalId);
    expect(before.actions.find((x) => x.kind === 'RESEARCH_QUESTION')).toMatchObject({ subject: needId, state: 'READY' });

    // Pass 1: the owner refuses it. That is a new fact, recorded once with the need version it was judged on.
    const first = await svc.continuePlanning(goalId);
    expect(first.queued.research).toEqual([expect.objectContaining({ needId, outcome: 'REFUSED', needVersion: expect.any(String) })]);
    expect((await queuedEvents(goalId)).length).toBe(1);

    // Pass 2 and later: nothing is re-sent, nothing is recorded as activity, and the question is exhausted with a stop
    // an independent reviewer must challenge — not an endless READY research action.
    const sent = dispatched.filter((x) => x === needId).length;
    for (let i = 0; i < 3; i += 1) {
      const again = await svc.continuePlanning(goalId);
      expect(again.queued.research).toEqual([]);
      expect(again.continuation.actions.filter((x) => x.kind === 'RESEARCH_QUESTION')).toEqual([expect.objectContaining({ subject: needId, state: 'EXHAUSTED', why: expect.stringMatching(/refused by the research owner/) })]);
      expect(again.continuation.actions.some((x) => x.kind === 'RESEARCH_QUESTION' && x.state === 'READY')).toBe(false);
      expect(again.continuation.status).toBe('STOP_PROPOSED');
      expect(again.continuation.actions.some((x) => x.kind === 'CHALLENGE_STOP')).toBe(true);
    }
    expect(dispatched.filter((x) => x === needId).length).toBe(sent);
    expect((await queuedEvents(goalId)).length).toBe(1);

    // The need changes after the refusal (re-asked a different way): it is a different question and is dispatched again.
    const { getDb } = await import('../server/db/database.ts');
    await getDb().run('UPDATE cash_needs SET next_step = ?, updated_at = ? WHERE id = ?', ['ask it a different way', new Date(Date.now() + 1000).toISOString(), needId]);
    const reasked = await svc.planningContinuation(goalId);
    expect(reasked.actions.find((x) => x.kind === 'RESEARCH_QUESTION' && x.subject === needId)?.state).toBe('READY');
    const resent = await svc.continuePlanning(goalId);
    expect(resent.queued.research).toEqual([expect.objectContaining({ needId, outcome: 'REFUSED' })]);
    expect(dispatched.filter((x) => x === needId).length).toBe(sent + 1);
    expect((await queuedEvents(goalId)).length).toBe(2);
    // …and refused again on that version, it is exhausted again rather than looping.
    expect((await svc.continuePlanning(goalId)).queued.research).toEqual([]);
  }, 300_000);

  it('a question whose research is allocated is unaffected', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { goalId, needId } = await goalWithOneParkedQuestion({ title: 'Inventory count for florists', payer: 'Independent florists', industry: 'florists', offer: 'A stock count' });
    const first = await svc.continuePlanning(goalId);
    expect(first.queued.research).toEqual([expect.objectContaining({ needId, outcome: 'ALLOCATED' })]);
    expect((await queuedEvents(goalId)).length).toBe(1);
    const again = await svc.continuePlanning(goalId);
    expect(again.continuation.actions.find((x) => x.kind === 'RESEARCH_QUESTION' && x.subject === needId)?.state).toBe('IN_PROGRESS');
    expect(again.continuation.actions.some((x) => x.state === 'EXHAUSTED' && x.subject === needId)).toBe(false);
  }, 300_000);
});

async function planningEventCount(goalId: string): Promise<number> {
  const { getDb } = await import('../server/db/database.ts');
  const row = await getDb().get<{ n: number }>(`SELECT COUNT(*) AS n FROM workstream_events WHERE workstream_id = ? AND kind LIKE 'PLANNING_%'`, [goalId]);
  return Number(row?.n ?? 0);
}

async function stopChallenges(goalId: string) {
  const { getDb } = await import('../server/db/database.ts');
  const rows = await getDb().all<{ id: string; state: string; payload: unknown }>(`SELECT id, state, payload FROM work_items WHERE work_type = 'PLAN_REVIEW'`, []);
  return rows
    .map((r) => ({ ...r, p: (typeof r.payload === 'string' ? JSON.parse(r.payload || '{}') : (r.payload ?? {})) as Record<string, unknown> }))
    .filter((r) => r.p['goalId'] === goalId && r.p['stop'] === true);
}

/*
 * The loop the reviewer asked for, established from the rows planning itself writes: a NO_PLAN finding is proposed as a
 * stop, an independent reviewer objects (PLANNING_STOP_REVIEW), the objection goes to a session (PLANNING_CONTINUATION
 * QUEUED), the session ends with nothing changed, and the identical stop (same revision, same exhausted work, so the
 * same stop key) was challenged again in the next round — STATE, a new challenge item, another objection — for ever.
 * None of those is a revision, check, review or final, which is exactly the coordinator's STAGNATION reading.
 */
describe('M-NO-OUTCOME-PROGRESS: an objected stop answered with nothing changed is not challenged again', () => {
  const REVIEWER: PlanExecutor = { kind: 'MODEL', id: 'stall-reviewer/r1', model: 'claude-opus-5-5' };

  it('blocks on the standing objection instead of re-proposing the identical stop, records nothing further, and resumes when an input changes', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { goalId, needId } = await goalWithOneParkedQuestion({ title: 'Menu translation for restaurants', payer: 'Independent restaurants', industry: 'restaurants', offer: 'Menu translation' });
    refuse.add(needId);
    await svc.continuePlanning(goalId);
    const proposed = await svc.continuePlanning(goalId);
    expect(proposed.continuation.status).toBe('STOP_PROPOSED');
    expect(proposed.queued.stopItem).not.toBeNull();
    const stopKey = proposed.continuation.stopKey!;

    // Round 0: an independent reviewer objects; the objection is queued to a session.
    const objected = await svc.recordStopReview({ goalId, stopKey, reviewer: REVIEWER, verdict: 'REVISE', reasons: 'the buyer volume could be read from a trade association directory' });
    expect(objected.continuation.status).toBe('ACTIVE');
    const answering = await svc.continuePlanning(goalId);
    const answer = answering.continuation.actions.find((a) => a.kind === 'ANSWER_STOP_OBJECTION');
    expect(answer?.state).toBe('IN_PROGRESS');
    // The session's item ends and nothing changed: no revision, no opening, no evidence.
    await getDb().run(`UPDATE work_items SET state = 'SUCCEEDED', updated_at = ? WHERE id = ?`, [new Date().toISOString(), answer!.dependency!.ref]);

    const challengesBefore = (await stopChallenges(goalId)).length;
    const held = await svc.continuePlanning(goalId);
    // Not the same stop proposed to a fresh reviewer: a named blocker carrying the objection, resumable by a revision.
    expect(held.continuation.status).toBe('BLOCKED');
    expect(held.continuation.continues).toBe(false);
    expect(held.continuation.stopKey).toBe(stopKey);
    expect(held.continuation.actions.find((a) => a.kind === 'ANSWER_STOP_OBJECTION')?.state).toBe('EXHAUSTED');
    expect(held.continuation.actions.find((a) => a.kind === 'CHALLENGE_STOP')).toMatchObject({ state: 'BLOCKED', dependency: { kind: 'RESOURCE', ref: stopKey, resumeWhen: expect.stringMatching(/revision that answers independent reviewer stall-reviewer\/r1's objection/) } });
    expect(held.continuation.actions.some((a) => a.state === 'READY')).toBe(false);
    expect(held.continuation.resumeWhen).toHaveLength(1);
    expect(held.queued.stopItem).toBeNull();
    expect(held.queued.item).toBeNull();
    expect((await stopChallenges(goalId)).filter((r) => r.state === 'QUEUED')).toEqual([]);
    expect((await stopChallenges(goalId)).length).toBe(challengesBefore);
    // Nothing is forced into success: the stop was never upheld.
    expect(held.continuation.status).not.toBe('STOPPED');

    // Every later pass is silent: no new challenge, no planning event — no activity that is not progress.
    const events = await planningEventCount(goalId);
    for (let i = 0; i < 3; i += 1) {
      const again = await svc.continuePlanning(goalId);
      expect(again.continuation.status).toBe('BLOCKED');
      expect(again.queued).toMatchObject({ item: null, stopItem: null, research: [], cancelled: [] });
    }
    expect(await planningEventCount(goalId)).toBe(events);
    expect((await stopChallenges(goalId)).length).toBe(challengesBefore);

    // An input changes (the question is asked a different way): the work resumes on its own.
    await getDb().run('UPDATE cash_needs SET next_step = ?, updated_at = ? WHERE id = ?', ['read the trade association directory', new Date(Date.now() + 1000).toISOString(), needId]);
    refuse.delete(needId);
    const resumed = await svc.planningContinuation(goalId);
    expect(resumed.status).toBe('ACTIVE');
    expect(resumed.actions.find((a) => a.kind === 'RESEARCH_QUESTION' && a.subject === needId)?.state).toBe('READY');
  }, 300_000);

  it('a stop whose objection was never answered, or whose challenge is already out, is untouched', () => {
    const base = { status: 'STOP_PROPOSED' as const, continues: true, reason: 'r', resumeWhen: [], stopKey: 'k1', stopRound: 1 };
    const challenge = { key: 'stop:k1:1', kind: 'CHALLENGE_STOP' as const, subject: 'rev', resolves: 'x', state: 'READY' as const, why: 'y' };
    return import('../server/services/planning/sessionPlanning.ts').then((svc) => {
      // No objection on record for this stop: the first challenge is dispatched as before.
      const fresh = { ...base, stopRound: 0, actions: [challenge] };
      expect(svc.unansweredObjectionHolds(fresh as never, [])).toBe(fresh);
      // The challenge for this round is already dispatched (WAITING): it is left to finish.
      const out = { ...base, actions: [{ key: 'objection:k1:1', kind: 'ANSWER_STOP_OBJECTION' as const, subject: 'r/s', resolves: 'o', state: 'EXHAUSTED' as const, why: 'w' }, { ...challenge, state: 'WAITING' as const }] };
      expect(svc.unansweredObjectionHolds(out as never, [])).toBe(out);
      // Any other status is untouched.
      const active = { ...base, status: 'ACTIVE' as const, actions: [] };
      expect(svc.unansweredObjectionHolds(active as never, [])).toBe(active);
    });
  });
});

