/**
 * A NO_PLAN finding, a completed review or a published experiment is a point in a goal's planning, never its end
 * (owner's brief, 2026-11-29). `planningContinuationOf` (domain/sessionPlanning.ts) reads what is left;
 * `continuePlanning` (services/planning/sessionPlanning.ts) queues it through the research owner and the work queue,
 * holds a search only on a named dependency, authority or resource limit with its resume condition, never repeats an
 * unchanged attempt, and lets a stop become final only after an independent reviewer upholds it.
 *
 * The four regression cases of the brief, on Brain's real services (the planning bench's migrated template, goals from
 * the owner's words, Brain's real planner), each preceded by the same rule on the pure function.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planningContinuationOf, type ContinuationFacts, type PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import type { PlanExecutor } from '../server/domain/planReady.ts';

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'continuation-author/s1', model: 'claude-opus-5-5' };
const REVIEWER: PlanExecutor = { kind: 'MODEL', id: 'continuation-reviewer/r1', model: 'claude-opus-5-5' };

const facts = (over: Partial<ContinuationFacts> = {}): ContinuationFacts => ({
  stopPoint: 'a NO_PLAN finding', revisionId: 'rev_1', openings: [], alternatives: [], questions: [], pending: [], authority: null, stale: null, attempts: [], stopReviews: [], ...over,
});
const opening = (id: string, over: Partial<ContinuationFacts['openings'][number]> = {}) => ({ opportunityId: id, title: `Opening ${id}`, weighed: false, excludedWhy: null, ruledOutBy: null, fingerprint: `fp-${id}`, ...over });

describe('planningContinuationOf (pure)', () => {
  it('a goal with no revision queues constructing the first one; an attempt in flight is in progress; one that ended without a revision is a named blocker (release 04)', () => {
    // Production 2026-12-02 (wst_ac38f085f926438fb9f5): a fresh goal read ACTIVE "still constructing" with no action, so nothing was ever queued.
    const fresh = planningContinuationOf(facts({ stopPoint: null, revisionId: null }));
    expect(fresh.status).toBe('ACTIVE');
    expect(fresh.actions[0]).toMatchObject({ kind: 'CONSTRUCT_PLAN', state: 'READY' });
    const running = planningContinuationOf(facts({ stopPoint: null, revisionId: null, attempts: [{ key: 'construct:first-revision', ref: 'wi_1', terminal: false, outcome: null }] as never }));
    expect(running.actions[0]).toMatchObject({ kind: 'CONSTRUCT_PLAN', state: 'IN_PROGRESS' });
    const ended = planningContinuationOf(facts({ stopPoint: null, revisionId: null, attempts: [{ key: 'construct:first-revision', ref: 'wi_1', terminal: true, outcome: 'COMPLETED' }] as never }));
    expect(ended.status).toBe('BLOCKED');
    expect(ended.actions[0]).toMatchObject({ kind: 'CONSTRUCT_PLAN', state: 'BLOCKED', dependency: { kind: 'RESOURCE' } });
  });

  it('1. a NO_PLAN finding with an unevaluated promising opening keeps the search active; a weighed or reasoned-out one does not', () => {
    const c = planningContinuationOf(facts({ openings: [opening('a', { weighed: true }), opening('b'), opening('c', { excludedWhy: 'its buyers are excluded by the owner' }), opening('d', { ruledOutBy: 'ruled out by its card' })] }));
    expect(c.status).toBe('ACTIVE');
    expect(c.continues).toBe(true);
    expect(c.actions.filter((a) => a.kind === 'EVALUATE_OPENING').map((a) => a.subject)).toEqual(['b']);
  });

  it('2. a pending review waits without holding back an open question', () => {
    const c = planningContinuationOf(facts({ stopPoint: 'a revision awaiting its independent review', pending: [{ itemId: 'wi_review', workType: 'PLAN_REVIEW', subject: 'rev_1', stop: false }], questions: [{ needId: 'need_1', opportunityId: 'a', field: 'buyerVolume', parked: true, researchAlive: false, notStarted: false, occurrence: 1, maxAskings: 3 }] }));
    expect(c.status).toBe('ACTIVE');
    expect(c.actions.find((a) => a.kind === 'REVIEW_REVISION')).toMatchObject({ state: 'WAITING', dependency: { kind: 'WORK_ITEM', ref: 'wi_review' } });
    expect(c.actions.find((a) => a.kind === 'RESEARCH_QUESTION')?.state).toBe('READY');
  });

  it('a question whose research never started is waiting at every asking, never ended or exhausted; one that ended is', () => {
    const asked = (occurrence: number, notStarted: boolean) => planningContinuationOf(facts({ questions: [{ needId: 'need_1', opportunityId: 'a', field: 'buyerVolume', parked: false, researchAlive: false, notStarted, occurrence, maxAskings: 3 }] }));
    for (const occurrence of [1, 2, 3]) {
      const c = asked(occurrence, true);
      expect(c.status).toBe('WAITING');
      expect(c.actions).toEqual([expect.objectContaining({ kind: 'RESEARCH_QUESTION', state: 'WAITING', why: expect.stringMatching(/has not started/), dependency: expect.objectContaining({ kind: 'RESEARCH', ref: 'need_1' }) })]);
      expect(c.actions[0]!.why).not.toMatch(/ended/);
    }
    expect(asked(1, false).actions[0]).toMatchObject({ state: 'WAITING', why: expect.stringMatching(/ended without an answer/) });
    expect(asked(3, false).status).toBe('STOP_PROPOSED');
    expect(asked(3, false).actions[0]).toMatchObject({ kind: 'RESEARCH_QUESTION', state: 'EXHAUSTED' });
  });

  it('3. a search with only an authority left is BLOCKED with its resume condition, and resumes once the authority is granted', () => {
    const blocked = planningContinuationOf(facts({ authority: { kind: 'AUTHORIZE_CONTACT', gap: 'reply rates need real outreach', action: 'CONTACT_BUYER', granted: false } }));
    expect(blocked).toMatchObject({ status: 'BLOCKED', continues: false });
    expect(blocked.resumeWhen.join(' ')).toMatch(/grants CONTACT_BUYER/);
    const resumed = planningContinuationOf(facts({ authority: { kind: 'AUTHORIZE_CONTACT', gap: 'reply rates need real outreach', action: 'CONTACT_BUYER', granted: true } }));
    expect(resumed.status).toBe('ACTIVE');
    expect(resumed.actions.map((a) => a.kind)).toEqual(['REVISE_ON_AUTHORITY']);
  });

  it('4. an attempt that ended on unchanged inputs is exhausted, not repeated; the stop then awaits an independent challenge', () => {
    const key = 'evaluate:b:fp-b';
    const ran = planningContinuationOf(facts({ openings: [opening('b')], attempts: [{ key, ref: 'wi_1', terminal: false, outcome: 'item queued' }] }));
    expect(ran.actions[0]).toMatchObject({ state: 'IN_PROGRESS', dependency: { ref: 'wi_1' } });
    const spent = planningContinuationOf(facts({ openings: [opening('b')], attempts: [{ key, ref: 'wi_1', terminal: true, outcome: 'item succeeded' }] }));
    expect(spent.actions[0]?.state).toBe('EXHAUSTED');
    expect(spent.status).toBe('STOP_PROPOSED');
    expect(spent.continues).toBe(true);
    // New evidence on the opening is a new approach: it is evaluated again.
    expect(planningContinuationOf(facts({ openings: [opening('b', { fingerprint: 'fp-b2' })], attempts: [{ key, ref: 'wi_1', terminal: true, outcome: 'item succeeded' }] })).status).toBe('ACTIVE');
    // Only an independent PASS makes the stop final; an objection reopens the work.
    const k = spent.stopKey!;
    const upheld = planningContinuationOf(facts({ openings: [opening('b')], attempts: [{ key, ref: 'wi_1', terminal: true, outcome: 'x' }], stopReviews: [{ stopKey: k, verdict: 'PASS', reviewer: 'author/s', reasons: 'mine', independent: false }] }));
    expect(upheld.status).toBe('STOP_PROPOSED');
    const final = planningContinuationOf(facts({ openings: [opening('b')], attempts: [{ key, ref: 'wi_1', terminal: true, outcome: 'x' }], stopReviews: [{ stopKey: k, verdict: 'PASS', reviewer: 'r/s', reasons: 'nothing left', independent: true }] }));
    expect(final).toMatchObject({ status: 'STOPPED', continues: false });
    const objected = planningContinuationOf(facts({ openings: [opening('b')], attempts: [{ key, ref: 'wi_1', terminal: true, outcome: 'x' }], stopReviews: [{ stopKey: k, verdict: 'REVISE', reviewer: 'r/s', reasons: 'opening b has a published price', independent: true }] }));
    expect(objected.status).toBe('ACTIVE');
    expect(objected.actions.some((a) => a.kind === 'ANSWER_STOP_OBJECTION' && a.state === 'READY')).toBe(true);
  });

  it('a known structural defect is repaired, and a repair that leaves it is a blocker — planning never stops past it (release 03, independent audit finding 1)', () => {
    const defects = { revisionId: 'rev_1', codes: ['APPROVAL_OF_INCOMPLETE_PLAN'], detail: 'settlement MISSING' };
    const first = planningContinuationOf(facts({ stopPoint: 'a revision with a known structural defect', defects }));
    expect(first.status).toBe('ACTIVE');
    const repair = first.actions.find((a) => a.kind === 'REPAIR_STRUCTURE')!;
    expect(repair.state).toBe('READY');
    // Even a stop an independent reviewer already upheld does not end planning while the defect is known.
    const tried = planningContinuationOf(facts({ stopPoint: 'a revision with a known structural defect', defects, attempts: [{ key: repair.key, ref: 'wi_r', terminal: true, outcome: 'item succeeded' }] }));
    expect(tried.status).toBe('BLOCKED');
    expect(tried.actions.find((a) => a.kind === 'REPAIR_STRUCTURE')).toMatchObject({ state: 'BLOCKED', dependency: { kind: 'RESOURCE', ref: 'rev_1' } });
    expect(tried.actions.some((a) => a.kind === 'CHALLENGE_STOP')).toBe(false);
  });
});

describe('a published plan rests on the governing owner intent (release 03, independent audit finding 2)', () => {
  it('is stale once the owner corrects the intent, or when it predates the referee; unchanged or unreadable is no change', async () => {
    const { intentDrift } = await import('../server/services/planning/sessionPlanning.ts');
    const v2 = { intentId: 'INT-PLANNING-SYSTEM', version: 2, digest: 'd2' };
    const v3 = { intentId: 'INT-PLANNING-SYSTEM', version: 3, digest: 'd3' };
    expect(intentDrift(v2, v2)).toBeNull();
    expect(intentDrift(v2, null)).toBeNull();
    expect(intentDrift(v2, v3)).toMatch(/changed since publication \(INT-PLANNING-SYSTEM v2 → INT-PLANNING-SYSTEM v3\)/);
    expect(intentDrift(null, v3)).toMatch(/carries no governing-intent stamp/);
  });
});

// ----------------------------------------------------------------------------- on Brain's real services

let dir = '';
let world: { projectId: string; userId: string };

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planning-continuation-'));
  const { buildTemplate, proveDeliverables } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const file = path.join(dir, 'continuation.db');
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

const OBJECTIVE = 'Collect $3,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200.';
const terms = {
  targetCents: 300_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30, totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, exposureCapCents: 50_000,
  proofCondition: 'two paid orders from distinct buyers', ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [],
};
const route = (over: Record<string, unknown> = {}) => ({
  title: 'Bookkeeping clean-up for dental practices', buyerKind: 'B2B', mechanism: 'CAPABILITY_ARBITRAGE', industry: 'dental practices',
  payer: 'Independent dental practices', offer: 'A year-end bookkeeping clean-up', price: 750, channel: 'Email to practice managers',
  performer: 'SUBCONTRACTOR', fulfiller: 'A quoted bookkeeping contractor', directCost: 150, capital: 150, ownerHoursPerDeal: 0,
  acquisitionCostPerSale: null, daysToFirstCash: 10, buyerCount: null, volumeBasis: '', assumptions: 'test route', ownerFit: 'no owner work',
  searches: { price: [], demand: [], volume: [] }, ...over,
});

/** A goal from the owner's words, its contract, the routes admitted and Brain's planner read once. */
let previousGoal: string | null = null;
async function plannedGoal(routes: Record<string, unknown>[]): Promise<{ goalId: string; digest: string; ids: string[]; others: { opportunityId: string; why: string }[] }> {
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const svc = await import('../server/services/planning/sessionPlanning.ts');
  // One live target of this figure per ledger: the previous case's goal is archived first.
  if (previousGoal) await (await import('../server/repos/register.ts')).archiveWorkstream(previousGoal, 'next test case');
  const g = await createGoal({ projectId: world.projectId, objective: OBJECTIVE, actorRef: `person:${world.userId}`, userId: world.userId });
  if (!g.ok) throw new Error(`goal not created: ${g.reason}`);
  const goalId = g.goal.id;
  previousGoal = goalId;
  const c = await svc.establishContract({ goalId, words: OBJECTIVE, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-29' }, terms: terms as never, actor: AUTHOR });
  const a = await svc.admitRoutes({ goalId, routes, actor: AUTHOR });
  expect(a.refused).toEqual([]);
  expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
  const ids = a.filed.map((f) => f.id);
  // Brain's planner also weighs the project's other openings (earlier cases' routes) for this goal: a case that is about
  // its own openings sets those aside with a reason, as a session would.
  const others = (await svc.accountForIds(goalId)).filter((id) => !ids.includes(id)).map((opportunityId) => ({ opportunityId, why: 'another goal\'s route; its buyers are not this goal\'s' }));
  return { goalId, digest: c.contract.digest, ids, others };
}

/** A NO_PLAN finding that weighs `weighed` and names its decisive gap. */
function noPlan(goalId: string, digest: string, weighed: string[], over: Partial<PlanRevisionInput> = {}): PlanRevisionInput {
  return {
    goalId, contractDigest: digest, parentRevisionId: null, stance: 'NO_PLAN',
    strategy: { title: 'no plan', opportunityIds: [], why: 'no weighed opening reaches the target inside the limits' },
    alternatives: [{ title: 'do nothing', why: 'collects nothing' }],
    steps: [], cash: [], proofDay: null, quantities: [], sources: [], validation: null,
    noPlan: { decisiveGap: 'the buyers’ conversion is unmeasured', resolution: 'measure it', decisiveLinks: ['CONVERSION'], basis: 'MISSING_EVIDENCE' },
    reach: null, answers: [], chain: weighed.map((id) => ({ opportunityId: id, missing: ['CONVERSION'] })), resolves: ['CONVERSION'],
    ...over,
  };
}

/** Research settled for every question open on these openings, so only what a case sets up is left. */
async function settleQuestions(goalId: string): Promise<void> {
  const svc = await import('../server/services/planning/sessionPlanning.ts');
  const { closeNeed } = await import('../server/services/cash/needs.ts');
  for (const q of await svc.openQuestions(goalId)) await closeNeed({ needId: q.needId, to: 'WITHDRAWN', resolution: 'settled for this test', actorUserId: 'BRAIN' });
  expect(await svc.openQuestions(goalId)).toEqual([]);
}

async function itemsOf(goalId: string) {
  const { getDb } = await import('../server/db/database.ts');
  const rows = await getDb().all<{ id: string; work_type: string; state: string; correlation_id: string; payload: string }>(`SELECT id, work_type, state, correlation_id, payload FROM work_items WHERE work_type IN ('PLAN_CONTINUE', 'PLAN_REVIEW', 'PLAN_VERIFY')`);
  return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) as Record<string, unknown> })).filter((r) => r.payload['goalId'] === goalId);
}

describe('planning continuation on real Brain services', () => {
  it('1. a NO_PLAN finding with an unevaluated promising opening keeps the search active and queues its evaluation', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { goalId, digest, ids } = await plannedGoal([route(), route({ title: 'Payroll set-up for veterinary clinics', payer: 'Independent veterinary clinics', industry: 'veterinary clinics', offer: 'A payroll set-up' })]);
    const [a, b] = ids as [string, string];
    // The finding weighs A and says nothing of B, the goal's own second opening.
    await svc.submitRevision({ revision: noPlan(goalId, digest, [a]), actor: AUTHOR, today: '2026-11-29' });
    const before = await svc.planningContinuation(goalId);
    expect(before.facts.stopPoint).toBe('a NO_PLAN finding');
    expect(before.status).toBe('ACTIVE');
    expect(before.actions.find((x) => x.kind === 'EVALUATE_OPENING')).toMatchObject({ subject: b, state: 'READY' });
    const { continuation, queued } = await svc.continuePlanning(goalId);
    expect(continuation.status).toBe('ACTIVE');
    expect(continuation.continues).toBe(true);
    expect(queued.item?.created).toBe(true);
    const item = (await itemsOf(goalId)).find((i) => i.id === queued.item!.id)!;
    expect(item).toMatchObject({ work_type: svc.PLAN_CONTINUE_WORK, state: 'QUEUED' });
    expect((item.payload['actions'] as { subject: string; resolves: string }[]).map((x) => x.subject)).toContain(b);
    // The evaluation is now under way through that item, and no open question was left parked with no executor.
    expect(continuation.actions.find((x) => x.kind === 'EVALUATE_OPENING')).toMatchObject({ state: 'IN_PROGRESS', dependency: { ref: queued.item!.id } });
    expect(continuation.actions.filter((x) => x.kind === 'RESEARCH_QUESTION' && x.state === 'READY')).toEqual([]);
    // The state the session reads says so too.
    const { PLANNING_TOOLS } = await import('../server/mcp/planningTools.ts');
    expect(PLANNING_TOOLS.find((t) => t.name === 'brain_planning_state')?.description).toMatch(/continuation/);
  }, 300_000);

  it('2. waiting for an independent review does not stop unrelated research on the goal', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { goalId, digest, ids } = await plannedGoal([route({ title: 'Inventory count for florists', payer: 'Independent florists', industry: 'florists', offer: 'A stock count' })]);
    const r = await svc.submitRevision({ revision: noPlan(goalId, digest, ids, { stance: 'CONDITIONAL' as never }), actor: AUTHOR, today: '2026-11-29' });
    const review = await svc.requestReview(goalId, r.revision);
    const parked = (await svc.openQuestions(goalId)).filter((q) => q.parked);
    expect(parked.length).toBeGreaterThan(0);
    const before = await svc.planningContinuation(goalId);
    expect(before.facts.stopPoint).toBe('a revision awaiting its independent review');
    expect(before.actions.find((x) => x.kind === 'REVIEW_REVISION')).toMatchObject({ state: 'WAITING', dependency: { kind: 'WORK_ITEM', ref: review.id } });
    expect(before.actions.filter((x) => x.kind === 'RESEARCH_QUESTION' && x.state === 'READY').length).toBe(parked.length);
    const { continuation, queued } = await svc.continuePlanning(goalId);
    // Every parked question went to Brain's research owner while the review waits; the review item is untouched.
    expect(queued.research.map((x) => x.needId).sort()).toEqual(parked.map((q) => q.needId).sort());
    expect(queued.research.some((x) => x.outcome === 'ALLOCATED')).toBe(true);
    expect((await itemsOf(goalId)).find((i) => i.id === review.id)?.state).toBe('QUEUED');
    expect(continuation.status).toBe('ACTIVE');
    expect(continuation.actions.some((x) => x.kind === 'RESEARCH_QUESTION' && x.state === 'IN_PROGRESS')).toBe(true);
    expect(continuation.actions.find((x) => x.kind === 'REVIEW_REVISION')?.state).toBe('WAITING');
    expect((await svc.openQuestions(goalId)).filter((q) => q.parked).length).toBeLessThan(parked.length);
    // The review lands: a completed review is not the end either while that research runs.
    await svc.recordReview({ goalId, revisionId: r.revision.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'a sound conditional test', findings: [] });
    const reviewed = await svc.planningContinuation(goalId);
    // This PASS approves a revision whose evidence chain is still open, so the instruction gate refuses it as evidence
    // (APPROVAL_AS_EVIDENCE): it is not a completed review to stop on, and the defect it names is repair work (release 03,
    // independent audit finding 1). The research keeps running beside it.
    expect(reviewed.facts.stopPoint).toBe('a revision with a known structural defect');
    expect(reviewed.facts.defects?.codes).toContain('APPROVAL_AS_EVIDENCE');
    expect(reviewed.actions.some((x) => x.kind === 'REPAIR_STRUCTURE')).toBe(true);
    expect(reviewed.status).toBe('ACTIVE');
    expect(reviewed.actions.some((x) => x.kind === 'REVIEW_REVISION')).toBe(false);
  }, 300_000);

  it('3. a genuinely blocked search pauses with an accurate reason and resumes when the authority is granted', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { goalId, digest, ids, others } = await plannedGoal([route({ title: 'Menu translation for restaurants', payer: 'Independent restaurants', industry: 'restaurants', offer: 'A menu translation' })]);
    await svc.submitRevision({
      revision: noPlan(goalId, digest, ids, {
        excluded: others,
        noPlan: { decisiveGap: 'reply rates can only be measured by contacting restaurant owners', resolution: 'a contact test once authorized', decisiveLinks: ['CONVERSION'], basis: 'MISSING_AUTHORITY' },
        ownerAction: { kind: 'AUTHORIZE_CONTACT', gap: 'reply rates can only be measured by contacting restaurant owners', attempted: { research: [], inference: [] } },
      }),
      actor: AUTHOR, today: '2026-11-29',
    });
    await settleQuestions(goalId);
    const { continuation } = await svc.continuePlanning(goalId);
    expect(continuation.status).toBe('BLOCKED');
    expect(continuation.continues).toBe(false);
    expect(continuation.reason).toMatch(/OWNER_AUTHORIZATION CONTACT_BUYER/);
    expect(continuation.resumeWhen).toEqual([expect.stringMatching(/the owner grants CONTACT_BUYER for this project/)]);
    // The unfinished work and its resume condition are on the record; nothing was queued to spin on it.
    const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
    const record = (await workstreamEventsOfKind(goalId, svc.PLANNING_EVENTS.continuation, '1970-01-01T00:00:00.000Z', 50)).find((e) => e.detail['phase'] === 'STATE');
    expect(record?.detail['status']).toBe('BLOCKED');
    expect(record?.detail['unfinished']).toEqual([expect.objectContaining({ kind: 'OWNER_AUTHORIZATION', state: 'BLOCKED' })]);
    expect((await itemsOf(goalId)).filter((i) => i.work_type === 'PLAN_CONTINUE')).toEqual([]);
    expect((await svc.continuePlanning(goalId)).continuation.status).toBe('BLOCKED');

    // The owner grants contact: the next pass resumes the search with the revision the finding waited for.
    const { createAuthority } = await import('../server/repos/cashAuthority.ts');
    await createAuthority({ projectId: world.projectId, ownerUserId: world.userId, createdByUserId: world.userId, name: 'contact grant', allowedActions: ['CONTACT_BUYER'], prohibitions: [], maxCommittedCents: 10_000, maxPerActionCents: 5_000, maxConcurrent: 2, currency: 'USD' } as never);
    const resumed = await svc.continuePlanning(goalId);
    expect(resumed.continuation.status).toBe('ACTIVE');
    expect(resumed.continuation.actions.find((x) => x.kind === 'REVISE_ON_AUTHORITY')).toMatchObject({ state: 'IN_PROGRESS', subject: 'CONTACT_BUYER' });
    expect(resumed.queued.item?.created).toBe(true);
  }, 300_000);

  it('4. exhausted work does not generate endless duplicate tasks, and the stop is final only after an independent challenge', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { claimWork, completeWork } = await import('../server/repos/workQueue.ts');
    const { goalId, digest, ids, others } = await plannedGoal([route({ title: 'Grant paperwork for nurseries', payer: 'Plant nurseries', industry: 'nurseries', offer: 'Grant paperwork' }), route({ title: 'Label printing for bakeries', payer: 'Independent bakeries', industry: 'bakeries', offer: 'Label printing' })]);
    const [a] = ids as [string, string];
    const finding = noPlan(goalId, digest, [a], { excluded: others, noPlan: { decisiveGap: 'the deals needed exceed the spend cap', resolution: 'none inside the limits', decisiveLinks: ['ECONOMICS'], basis: 'OWNER_CONSTRAINT' } });
    await svc.submitRevision({ revision: finding, actor: AUTHOR, today: '2026-11-29' });
    await settleQuestions(goalId);
    const first = await svc.continuePlanning(goalId);
    expect(first.queued.item?.created).toBe(true);
    // Asked again and again, the same work is one item.
    for (let i = 0; i < 3; i += 1) {
      const again = await svc.continuePlanning(goalId);
      expect(again.queued.item).toBeNull();
      expect(again.continuation.status).toBe('ACTIVE');
    }
    expect((await itemsOf(goalId)).filter((i) => i.work_type === 'PLAN_CONTINUE').length).toBe(1);

    // A worker takes it and the attempt changes nothing: the same finding, the opening still unweighed.
    const fleet = await createWorker({ name: `continuation-fleet-${Date.now()}`, displayName: 'Fleet', createdByType: 'HUMAN', createdById: world.userId } as never);
    const { getWorkItem } = await import('../server/repos/workQueue.ts');
    const binId = (await getWorkItem(first.queued.item!.id))!.binId!;
    expect(binId).toBeTruthy();
    const [held] = await claimWork({ workerId: fleet.id, limit: 1, scopes: [{ projectId: world.projectId, scopes: ['project:read', 'queue:claim', 'queue:complete'] }], bin: { id: binId, orchestrationId: null } });
    expect(held?.workItemId).toBe(first.queued.item!.id);
    expect(await svc.leasedContinuationFor(fleet.id, goalId)).toBe(true);
    await svc.submitRevision({ revision: finding, actor: AUTHOR, today: '2026-11-29' });
    expect((await completeWork({ workItemId: held!.workItemId, workerId: fleet.id, leaseId: held!.leaseId, leaseGeneration: held!.leaseGeneration })).ok).toBe(true);

    // Nothing was learned, so it is exhausted with its reason and never queued again; the stop is proposed once.
    const spent = await svc.continuePlanning(goalId);
    expect(spent.continuation.actions.filter((x) => x.kind === 'EVALUATE_OPENING')).toEqual([expect.objectContaining({ subject: ids[1], state: 'EXHAUSTED', why: expect.stringMatching(/unchanged inputs/) })]);
    expect(spent.continuation.status).toBe('STOP_PROPOSED');
    expect(spent.queued.item).toBeNull();
    expect(spent.queued.stopItem?.created).toBe(true);
    for (let i = 0; i < 3; i += 1) expect((await svc.continuePlanning(goalId)).queued.stopItem).toEqual({ id: spent.queued.stopItem!.id, created: false });
    const items = await itemsOf(goalId);
    expect(items.filter((i) => i.work_type === 'PLAN_CONTINUE').length).toBe(1);
    expect(items.filter((i) => i.work_type === 'PLAN_REVIEW' && i.payload['stop'] === true).length).toBe(1);

    // The author cannot certify its own stop; an independent reviewer's PASS makes it final.
    const stopKey = spent.continuation.stopKey!;
    await expect(svc.recordStopReview({ goalId, stopKey: 'other', reviewer: REVIEWER, verdict: 'PASS', reasons: 'x' })).rejects.toThrow(/no stop other is proposed/);
    expect((await svc.recordStopReview({ goalId, stopKey, reviewer: AUTHOR, verdict: 'PASS', reasons: 'I looked' })).continuation.status).toBe('STOP_PROPOSED');
    const upheld = await svc.recordStopReview({ goalId, stopKey, reviewer: REVIEWER, verdict: 'PASS', reasons: 'every opening is weighed or exhausted with its reason; no question remains' });
    expect(upheld).toMatchObject({ independent: true, continuation: { status: 'STOPPED', continues: false } });
    expect(await svc.stopReviewRecordedBy(goalId, stopKey, 'continuation-reviewer')).toBe(true);
    const settled = await svc.continuePlanning(goalId);
    expect(settled.continuation.status).toBe('STOPPED');
    expect(settled.queued).toMatchObject({ item: null, stopItem: null, research: [] });
    expect((await itemsOf(goalId)).length).toBe(items.length);
  }, 300_000);

  it('5. a question whose idea sat unstarted for days keeps the search waiting on its last asking; once the idea is turned away it is exhausted', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { closeNeed } = await import('../server/services/cash/needs.ts');
    const { getNeed } = await import('../server/repos/cashPortfolio.ts');
    const { researchAlive, MAX_ASKINGS } = await import('../server/services/goals/pathResearch.ts');
    const { goalId, digest, ids, others } = await plannedGoal([route({ title: 'Sign repainting for barbers', payer: 'Independent barbers', industry: 'barbers', offer: 'A sign repaint' })]);
    await svc.submitRevision({ revision: noPlan(goalId, digest, ids, { excluded: others }), actor: AUTHOR, today: '2026-11-29' });
    const { queued } = await svc.continuePlanning(goalId);
    const asked = queued.research.find((x) => x.outcome === 'ALLOCATED')!;
    expect(asked).toBeTruthy();
    // Only that question is left, on its last asking, its idea captured, never judged and untouched for two days.
    for (const q of await svc.openQuestions(goalId)) if (q.needId !== asked.needId) await closeNeed({ needId: q.needId, to: 'WITHDRAWN', resolution: 'settled for this test', actorUserId: 'BRAIN' });
    const candidateId = (await getNeed(asked.needId))!.candidateId!;
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    await getDb().run(`UPDATE russell_candidates SET state = 'CAPTURED', priority = NULL, updated_at = ? WHERE id = ?`, [old, candidateId]);
    await getDb().run(`UPDATE cash_needs SET occurrence = ? WHERE id = ?`, [MAX_ASKINGS, asked.needId]);
    expect(await researchAlive(candidateId)).toBe(false);

    const waiting = await svc.planningContinuation(goalId);
    expect(waiting.facts.questions).toEqual([expect.objectContaining({ needId: asked.needId, researchAlive: false, notStarted: true, occurrence: MAX_ASKINGS })]);
    expect(waiting.actions.filter((x) => x.kind === 'RESEARCH_QUESTION')).toEqual([expect.objectContaining({ state: 'WAITING', why: expect.stringMatching(/has not started/) })]);
    expect(waiting.status).toBe('WAITING');
    expect(waiting.stopKey).toBeNull();

    // An idea that was turned away did end its asking, and that was the last one.
    await getDb().run(`UPDATE russell_candidates SET state = 'REJECTED' WHERE id = ?`, [candidateId]);
    const ended = await svc.planningContinuation(goalId);
    expect(ended.actions.find((x) => x.kind === 'RESEARCH_QUESTION')).toMatchObject({ state: 'EXHAUSTED' });
    expect(ended.status).toBe('STOP_PROPOSED');
  }, 300_000);
});
