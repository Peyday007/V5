/**
 * Research-system release 04, the independent evaluator's findings on the first repairs (F-03, F-05, F-06/F-07, F-13),
 * on real Brain services and a fresh project. Each case reproduces the mechanism the evaluator found — two readiness
 * definitions, unreadable terms read as "no terms", any new row read as a substantive change, the funnel re-dispatching
 * an exhausted method — and checks the general repair. Synthetic rows stand in for the world: test evidence only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKind, getCashMode, recordCashEvent } from '../server/repos/cashMode.ts';
import { createOpportunity, setNeedCandidate } from '../server/repos/cashPortfolio.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { createWorkstream, getWorkstream, recordWorkstreamEvent, workstreamEventsOfKind } from '../server/repos/register.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { closeNeed, raiseNeed } from '../server/services/cash/needs.ts';
import { getDb } from '../server/db/database.ts';
import { FUNNEL_EVENT, FUNNEL_HELD_EVENT, goalSelectionTerms, openingChangesSince, runResearchFunnel } from '../server/services/research/researchOperation.ts';
import { RESEARCH_ATTEMPT_EVENT } from '../server/services/goals/pathResearch.ts';
import * as planning from '../server/services/planning/sessionPlanning.ts';
import * as gate from '../server/services/intent/gate.ts';

let projectId = '';
let userId = '';
let cashModeId = '';

beforeEach(async () => {
  vi.restoreAllMocks();
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `er-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Find fast cash with little capital.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
  gate.forgetIntentCache();
});

async function goal(title: string, intent: string, metric = 'SETTLED_CASH'): Promise<string> {
  const g = await createWorkstream({ projectId, title, intent, purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric, amountCents: 500_000, currency: 'USD', projectId, now: new Date(Date.now() - 60_000) })).ok).toBe(true);
  return g.id;
}

async function opening(title: string, mechanism: string, cols: Record<string, string | number | null> = {}): Promise<string> {
  const o = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: mechanism as never, currency: 'USD', sourceClaimId: null, source: 'INDEX_SCREEN' });
  for (const [k, v] of Object.entries(cols)) await getDb().run(`UPDATE cash_opportunities SET ${k} = ? WHERE id = ?`, [v, o.id]);
  return o.id;
}

let seq = 0;
async function cardFact(opportunityId: string, field: string, value: string, kind = 'PERSON', at = new Date().toISOString()): Promise<void> {
  await getDb().run(
    `INSERT INTO cash_card_facts (id, project_id, opportunity_id, field, kind, value, claim_id, need_id, basis, assumptions, uncertainty, decided_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, 'test', ?, ?)`,
    [`ccf_${++seq}_${Math.random().toString(36).slice(2, 8)}`, projectId, opportunityId, field, kind, value, at, at],
  );
}

async function decision(goalId: string, opportunityId: string, verdict: string, evidence: string[], at: string, changeRef = `chg_${++seq}`): Promise<void> {
  await getDb().run(`UPDATE cash_decisions SET is_current = 0 WHERE opportunity_id = ? AND goal_id = ?`, [opportunityId, goalId]);
  await getDb().run(
    `INSERT INTO cash_decisions (id, project_id, opportunity_id, goal_id, verdict, reason, detail, missing_facts, evidence_ids, reopen_condition, change_ref, is_current, decided_at)
     VALUES (?, ?, ?, ?, ?, 'R', 'd', '[]', ?, 'r', ?, 1, ?)`,
    [`cdc_${++seq}`, projectId, opportunityId, goalId, verdict, JSON.stringify(evidence), changeRef, at],
  );
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const noReconsider = { reconsider: async () => true };

describe('F-05: one readiness definition for research and planning', () => {
  it('the same opening is at the same stage in the research handoff and in planning, and the handoff decision carries it', async () => {
    const g = await goal('Cash', 'Collect cash.');
    // Core links established by a person's recorded decisions: planning's readinessStage reads them as ESTABLISHED,
    // where the eleven-link listing (built from the opportunity model) reads DECISION as an estimate.
    const decided = await opening('Pallet resale to regional retailers', 'RESALE', { state: 'READY', payer: 'Regional discount retailers' });
    for (const [field, value] of [['offer', 'Graded pallets, delivered'], ['price', '$40 a pallet'], ['fulfillment', 'A contracted hauler'], ['cashDates', 'Paid on delivery']]) await cardFact(decided, field!, value!);
    const bare = await opening('Licensing unused cold-storage hours', 'LICENSING', { state: 'READY', payer: 'Food distributors' });

    const r = await runResearchFunnel(g, new Date(), noReconsider);
    expect(r.handedOver).toEqual(expect.arrayContaining([decided, bare]));
    const plan = await planning.readinessFacts([decided, bare]);
    for (const id of [decided, bare]) expect(r.handoff!.find((h) => h.opportunityId === id)!.stage).toBe(plan[id]!.stage);
    expect(plan[decided]!.stage).toBe('SUPPORTED');
    expect(plan[bare]!.stage).toBe('EXPLORATORY');

    const recorded = await planning.recordHandoffDecisions(g);
    expect(recorded.find((d) => d.opportunityId === decided)!.stage).toBe('SUPPORTED');
    expect(recorded.find((d) => d.opportunityId === bare)!.stage).toBe('EXPLORATORY');
  }, 120_000);
});

describe('F-03: terms that could not be read are not "no terms"', () => {
  it('holds the pass with its reason when a terms reader fails; a goal stating no term runs unconstrained', async () => {
    const stated = await goal('Any cash', 'Collect cash any way that works.');
    await opening('Remote bookkeeping cleanup for SaaS startups', 'CONTRACT');
    // A goal that states no term: every reader answers, nothing is unreadable, the pass runs.
    const terms = await goalSelectionTerms(stated);
    expect(terms.unreadable).toEqual([]);
    expect(terms.totalSpendCapCents).toBeNull();
    expect((await runResearchFunnel(stated, new Date(), noReconsider)).recorded).toBe(true);

    // The same goal whose stored terms cannot be read: held with the reason, nothing selected.
    const other = await goal('Other cash', 'Collect cash with no physical work by the owner.', 'COLLECTED_CASH');
    vi.spyOn(planning, 'storedTerms').mockRejectedValue(new Error('database is locked'));
    expect((await goalSelectionTerms(other)).unreadable[0]).toMatch(/stored goal terms: database is locked/);
    const r = await runResearchFunnel(other, new Date(), noReconsider);
    expect(r.recorded).toBe(false);
    expect(r.held).toMatchObject({ code: 'GOAL_TERMS_UNREADABLE' });
    expect(r.reason).toMatch(/database is locked/);
    expect(await workstreamEventsOfKind(other, FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 5)).toHaveLength(0);
    const [heldEvent] = await workstreamEventsOfKind(other, FUNNEL_HELD_EVENT, '1970-01-01T00:00:00.000Z', 1);
    expect(heldEvent!.detail['code']).toBe('GOAL_TERMS_UNREADABLE');
  }, 120_000);
});

describe('F-06/F-07: only a substantive change reopens an opening', () => {
  it('a same-verdict re-decision, a reworded need, a RECOMMENDATION fact and a funnel-driven re-decision do not count; new evidence or a changed verdict does', async () => {
    const g = await goal('Cash', 'Collect cash.');
    const [same, reworded, estimate, funnel, evidence, flipped, cites] = await Promise.all(
      ['Pallet resale', 'Cold-storage hours', 'Freight brokerage', 'Shared-mail postcards', 'Bookkeeping cleanup', 'Equipment lease resale', 'Parcel searches'].map((t) => opening(t, 'RESALE')),
    );
    const before = ago(60 * 60_000);
    const since = ago(30 * 60_000);
    for (const id of [same!, funnel!, flipped!, cites!]) await decision(g, id, 'HOLD', ['clm_a'], before);
    // Re-decided after `since` with the same verdict on the same evidence (order of ids aside): not a change.
    await decision(g, same!, 'HOLD', ['clm_a'], ago(10 * 60_000));
    // Re-decided in response to the funnel's own reconsideration, even with a new verdict: never a change.
    await decision(g, funnel!, 'PRIORITIZE', ['clm_a'], ago(10 * 60_000), `funnel-audit:${g}:2026-12-01`);
    // A changed verdict, and the same verdict on different evidence: both substantive.
    await decision(g, flipped!, 'REJECT', ['clm_a'], ago(10 * 60_000));
    await decision(g, cites!, 'HOLD', ['clm_a', 'clm_b'], ago(10 * 60_000));
    // A reworded need with no new approach or evidence state recorded: not a change.
    const n1 = await raiseNeed({ projectId, opportunityId: reworded!, actorRef: 'BRAIN', blockedAction: 'Who pays for cold-storage hours?', whyItMatters: 'w', recommendedPath: 'r', setupEffort: 's', nextStep: 'n', completionCondition: 'c', blocksState: 'EXECUTING', requestKey: `question:${reworded}:payer-again` });
    expect(n1.ok).toBe(true);
    // Brain's own estimate is not new information; evidence is.
    await cardFact(estimate!, 'price', '$30 an hour', 'RECOMMENDATION');
    await cardFact(evidence!, 'price', '$30 an hour', 'EVIDENCE');

    const changes = await openingChangesSince(projectId, g, since, [same!, reworded!, estimate!, funnel!, evidence!, flipped!, cites!]);
    expect(changes.has(same!)).toBe(false);
    expect(changes.has(reworded!)).toBe(false);
    expect(changes.has(estimate!)).toBe(false);
    expect(changes.has(funnel!)).toBe(false);
    expect(changes.get(evidence!)![0]!.why).toMatch(/card fact "price" \(EVIDENCE\)/);
    expect(changes.get(flipped!)![0]!.why).toMatch(/changed from HOLD to REJECT/);
    expect(changes.get(cites!)![0]!.why).toMatch(/cites different evidence/);

    // A research attempt is a change only on a new approach or evidence state, never a repeat of a recorded one.
    const attempt = (method: string, digest: string) => recordCashEvent({ projectId, opportunityId: reworded!, kind: RESEARCH_ATTEMPT_EVENT, actorRef: 'BRAIN', summary: 's', detail: { field: 'payer', method, evidenceDigest: digest } });
    await attempt('DIRECT', 'd1');
    const firstAttempt = await openingChangesSince(projectId, g, since, [reworded!]);
    expect(firstAttempt.get(reworded!)?.[0]?.why).toMatch(/new approach or ran on new evidence \(DIRECT/);
    const after = new Date(Date.now() + 5).toISOString();
    await new Promise((r) => setTimeout(r, 10));
    await attempt('DIRECT', 'd1');
    expect((await openingChangesSince(projectId, g, after, [reworded!])).has(reworded!)).toBe(false);
    await attempt('OTHER_SOURCES', 'd1');
    expect((await openingChangesSince(projectId, g, after, [reworded!])).get(reworded!)![0]!.why).toMatch(/OTHER_SOURCES/);
  }, 120_000);

  it('the funnel does not reopen a deferred opening pass after pass on its own reconsideration', async () => {
    const g = await goal('Cash', 'Collect cash.');
    const deferred = await opening('Freight-capacity brokerage for idle trucks', 'BROKERAGE');
    const h = (await gate.governing(gate.RESEARCH_INTENT))!;
    await recordWorkstreamEvent({
      workstreamId: g,
      kind: FUNNEL_EVENT,
      summary: 'an earlier pass',
      detail: { at: ago(20 * 60_000), cut: null, shape: {}, advanced: [], deferred: [{ id: deferred, why: 'below the cut', reopenWhen: 'a change' }], rejected: [], ready: [], audit: [], intent: { intentId: h.intentId, version: h.version, digest: h.digest } },
      actorRef: 'test',
    });
    // The funnel's own audit, and the re-decision it produced (same verdict), are all that happened since.
    await decision(g, deferred, 'HOLD', [], ago(30 * 60_000));
    await getDb().run(`INSERT INTO cash_reconsideration_triggers (opportunity_id, change_ref, project_id, blocker_key, kind, created_at) VALUES (?, ?, ?, NULL, 'LIVE_REQUEST', ?)`, [deferred, `funnel-audit:${g}:x`, projectId, ago(10 * 60_000)]);
    await decision(g, deferred, 'HOLD', [], ago(5 * 60_000), `funnel-audit:${g}:x`);
    const r = await runResearchFunnel(g, new Date(), noReconsider);
    expect(r.reopened).not.toContain(deferred);
  }, 120_000);
});

describe('F-13 on the funnel path: an ADVANCE does not re-dispatch an exhausted method', () => {
  async function endedAttempt(opportunityId: string, field: string, method: string): Promise<string> {
    const raised = await raiseNeed({ projectId, opportunityId, actorRef: 'BRAIN', blockedAction: `${field} (${method})`, whyItMatters: 'w', recommendedPath: 'r', setupEffort: 's', nextStep: `ask ${method}`, completionCondition: 'c', blocksState: 'EXECUTING', requestKey: `question:${opportunityId}:${field}` });
    if (!raised.ok) throw new Error(raised.reason);
    const idea = await createCandidate({ projectId, title: 't', statement: 's' });
    await setNeedCandidate(raised.value.id, idea.id);
    await getDb().run(`UPDATE russell_candidates SET state = 'PARKED', updated_at = ? WHERE id = ?`, [ago(3 * 86_400_000), idea.id]);
    await recordCashEvent({ projectId, opportunityId, kind: RESEARCH_ATTEMPT_EVENT, actorRef: 'BRAIN', summary: 's', detail: { needId: raised.value.id, field, method, evidenceDigest: 'x' } });
    expect((await closeNeed({ needId: raised.value.id, to: 'WITHDRAWN', resolution: 'ended without an answer', actorUserId: 'BRAIN' })).ok).toBe(true);
    return raised.value.id;
  }

  it('raises the next untried method with its recorded reason, and proposes nothing once every method is exhausted on unchanged evidence', async () => {
    const g = await goal('Cash', 'Collect cash.');
    const once = await opening('Licensing unused cold-storage hours', 'LICENSING', { price_cents: 50_000 });
    await endedAttempt(once, 'payer', 'DIRECT');
    const spent = await opening('Pallet resale to regional retailers', 'RESALE', { price_cents: 50_000 });
    for (const m of ['DIRECT', 'OTHER_SOURCES', 'COMPARABLES']) await endedAttempt(spent, 'payer', m);

    const r = await runResearchFunnel(g, new Date(), noReconsider);
    const raised = r.work!.find((w) => w.id === once)!;
    expect(raised).toMatchObject({ created: true, field: 'payer', approach: { method: 'OTHER_SOURCES' } });
    expect(raised.approach!.why).toMatch(/DIRECT ended without an answer on unchanged evidence/);
    const need = await getDb().get<{ next_step: string }>('SELECT next_step FROM cash_needs WHERE id = ?', [raised.needId]);
    expect(need!.next_step).toMatch(/Do not repeat that approach/);
    const recorded = (await cashEventsOfKind(once, RESEARCH_ATTEMPT_EVENT)).map((e) => e.detail as Record<string, unknown>).pop()!;
    expect(recorded).toMatchObject({ needId: raised.needId, field: 'payer', method: 'OTHER_SOURCES', by: 'research-funnel' });
    expect(typeof recorded['evidenceDigest']).toBe('string');

    // Every method ended on unchanged evidence: no payer question is proposed or raised for it.
    expect(r.work!.find((w) => w.id === spent && w.field === 'payer')).toBeUndefined();
    expect((await getDb().get<{ n: number }>(`SELECT COUNT(*) AS n FROM cash_needs WHERE opportunity_id = ? AND state = 'OPEN'`, [spent]))!.n).toBe(0);
  }, 120_000);
});
