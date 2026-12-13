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

  it('a stop objected to and answered without a revision is not challenged again for ever: activity without outcome ends in a named blocker', async () => {
    // The recorded failure class itself. A stop is proposed, an independent reviewer objects, a session answers the
    // objection and the item ends without a revision, and the same stop is proposed and challenged again. Every round
    // records planning events (a queued continuation, a stop review, state changes) and no revision, check, review or
    // final: "N planning event(s) in the last day but no revision, check, review or final for 108 h".
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { claimWork, completeWork, getWorkItem } = await import('../server/repos/workQueue.ts');
    const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
    const { goalId, needId } = await goalWithOneParkedQuestion({ title: 'Menu translation for restaurants', payer: 'Independent restaurants', industry: 'restaurants', offer: 'Menu translation' });
    refuse.add(needId);
    const fleet = await createWorker({ name: `stall-fleet-${Date.now()}`, displayName: 'Fleet', createdByType: 'HUMAN', createdById: world.userId } as never);
    const planningEvents = async () => {
      let n = 0;
      for (const kind of Object.values(svc.PLANNING_EVENTS)) n += (await workstreamEventsOfKind(goalId, kind, '1970-01-01T00:00:00.000Z', 500)).length;
      return n;
    };
    const outcomes = async () => {
      let n = 0;
      for (const kind of [svc.PLANNING_EVENTS.revision, svc.PLANNING_EVENTS.check, svc.PLANNING_EVENTS.review, svc.PLANNING_EVENTS.final]) n += (await workstreamEventsOfKind(goalId, kind, '1970-01-01T00:00:00.000Z', 500)).length;
      return n;
    };

    let pass = await svc.continuePlanning(goalId);
    expect(pass.continuation.status).toBe('STOP_PROPOSED');
    const stopKey = pass.continuation.stopKey!;
    const outcomeCount = await outcomes();
    for (let round = 0; round < svc.MAX_UNCHANGED_STOP_ROUNDS; round += 1) {
      // The stop is challenged; an independent reviewer objects.
      expect(pass.continuation).toMatchObject({ status: 'STOP_PROPOSED', stopKey, stopRound: round });
      expect(pass.continuation.actions.find((a) => a.kind === 'CHALLENGE_STOP')?.state).toMatch(/READY|WAITING/);
      const objected = await svc.recordStopReview({ goalId, stopKey, reviewer: { kind: 'MODEL', id: `stall-reviewer-${round}/r`, model: 'claude-opus-5-5' }, verdict: 'REVISE', reasons: `round ${round}: the buyer volume can be inferred from a trade association count` });
      expect(objected.continuation.status).toBe('ACTIVE');
      // A session is handed the objection (recording the review queued it) and its item ends without a revision.
      const answer = await svc.continuePlanning(goalId);
      const answering = answer.continuation.actions.find((a) => a.kind === 'ANSWER_STOP_OBJECTION');
      expect(answering).toMatchObject({ state: 'IN_PROGRESS', dependency: { kind: 'WORK_ITEM' } });
      const itemId = answering!.dependency!.ref;
      const binId = (await getWorkItem(itemId))!.binId!;
      const [held] = await claimWork({ workerId: fleet.id, limit: 1, scopes: [{ projectId: world.projectId, scopes: ['project:read', 'queue:claim', 'queue:complete'] }], bin: { id: binId, orchestrationId: null } });
      expect(held?.workItemId).toBe(itemId);
      expect((await completeWork({ workItemId: held!.workItemId, workerId: fleet.id, leaseId: held!.leaseId, leaseGeneration: held!.leaseGeneration })).ok).toBe(true);
      pass = await svc.continuePlanning(goalId);
    }
    // Nothing the stop rests on changed and no outcome was produced in any round.
    expect(await outcomes()).toBe(outcomeCount);
    expect(pass.continuation.stopKey).toBe(stopKey);
    // Before the bound this was STOP_PROPOSED again with a fresh stop-review item, the loop with no end. Now the same stop
    // is not challenged a third time: planning is BLOCKED and names the objection and what resumes it.
    expect(pass.continuation.status).toBe('BLOCKED');
    expect(pass.continuation.continues).toBe(false);
    expect(pass.continuation.reason).toMatch(/objected to 2 time\(s\).*without a revision/);
    expect(pass.continuation.actions.find((a) => a.kind === 'CHALLENGE_STOP')).toMatchObject({ state: 'BLOCKED', dependency: { kind: 'RESOURCE' } });
    expect(pass.continuation.resumeWhen).toEqual([expect.stringMatching(/a revision of the plan that answers the objection/)]);
    expect(pass.queued.stopItem).toBeNull();
    // …and later passes add no activity: no stop-review item, no queued continuation, no state event.
    const settled = await planningEvents();
    for (let i = 0; i < 3; i += 1) {
      const again = await svc.continuePlanning(goalId);
      expect(again.continuation.status).toBe('BLOCKED');
      expect(again.queued).toMatchObject({ item: null, stopItem: null, research: [] });
    }
    expect(await planningEvents()).toBe(settled);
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
