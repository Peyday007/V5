/**
 * The research glass ball under the shared instruction referee (research-system release 03), on real Brain services:
 * its own objective (INT-RESEARCH-SYSTEM, the owner's release-01 §1 words) is registered through the same registry as
 * the planner's; the funnel's dispatch, its handoff, evidence acceptance and the report's claims are held to the
 * referee's decision before they happen — a refusal, a missing objective or a stale header holds the transition with a
 * recorded reason, and nothing downstream sees work that was held. Synthetic rows stand in for the world; this is test
 * evidence, not production evidence (that is the Admin `research enforce` run).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity } from '../server/repos/cashPortfolio.ts';
import { createWorkstream, getWorkstream, recordWorkstreamEvent, workstreamEventsOfKind } from '../server/repos/register.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { getDb } from '../server/db/database.ts';
import { FUNNEL_CORRECTED_EVENT, FUNNEL_EVENT, FUNNEL_HELD_EVENT, handoffTransition, researchReport, runResearchFunnel } from '../server/services/research/researchOperation.ts';
import { AcceptanceHeldError, acceptanceTransition, fragmentIntentStamp, gateFragment } from '../server/services/research/submission.ts';
import { createRun } from '../server/repos/runs.ts';
import { FragmentDispatchHeld, createFragments, createOrchestration, getFragment } from '../server/repos/research.ts';
import * as gate from '../server/services/intent/gate.ts';
import { judgeClaim, refereeVerdict, unboundedExample, type OwnerIntent } from '../server/domain/instructionFidelity.ts';
import { listFailureEvents } from '../server/repos/failureMemory.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
let goalId = '';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `ri-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Find fast cash with little capital.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
  const g = await createWorkstream({ projectId, title: 'Cash', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 500_000, currency: 'USD', projectId, now: new Date(Date.now() - 60_000) })).ok).toBe(true);
  goalId = g.id;
  gate.forgetIntentCache();
});

async function opening(title: string, mechanism: string | null, state = 'DISCOVERED', payer: string | null = null): Promise<string> {
  const o = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: (mechanism ?? 'RESALE') as never, currency: 'USD', sourceClaimId: null, source: 'INDEX_SCREEN' });
  await getDb().run('UPDATE cash_opportunities SET state = ?, payer = ?, mechanism = ? WHERE id = ?', [state, payer, mechanism, o.id]);
  return o.id;
}

const research = async () => (await gate.governing(gate.RESEARCH_INTENT)) as OwnerIntent;

describe('the research objective is its own owner intent', () => {
  it('is registered from the owner’s release-01 words through the shared registry, distinct from the planner’s', async () => {
    const r = await research();
    expect(r).toBeTruthy();
    expect(r.verbatim.startsWith('Make Brain exceptionally efficient at discovering, investigating, verifying, quantifying and combining commercially valuable opportunities throughout the global economy.')).toBe(true);
    expect(r.verbatim).toContain('Do not invent revenue targets, spending limits or deadlines.');
    expect(r.sourceLocator).toMatch(/research-system\/release-01\.md/);
    expect(r.scope.cycles).toEqual(['RESEARCH']);
    const planner = await gate.governing(gate.PLANNER_INTENT);
    expect(planner!.digest).not.toBe(r.digest);
  });
});

describe('the funnel dispatch transition', () => {
  it('proceeds for faithful work, stamped with the research objective; a previous unstamped pass is corrected, not carried', async () => {
    await opening('Freight-capacity brokerage for idle trucks', 'BROKERAGE');
    await recordWorkstreamEvent({ workstreamId: goalId, kind: FUNNEL_EVENT, summary: 'an older pass', detail: { at: new Date(Date.now() - 7_200_000).toISOString(), cut: null, shape: {}, advanced: [], deferred: [{ id: 'cop_x', why: 'old', reopenWhen: null }], rejected: [], ready: ['cop_old'], audit: [] }, actorRef: 'test' });
    const r = await runResearchFunnel(goalId, new Date(), { reconsider: async () => true });
    expect(r.recorded).toBe(true);
    expect(r.corrected).toBe(true);
    const h = await research();
    expect(r.intent).toEqual({ intentId: h.intentId, version: h.version, digest: h.digest });
    const [latest] = await workstreamEventsOfKind(goalId, FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 1);
    expect((latest!.detail as { intent?: { digest?: string } }).intent?.digest).toBe(h.digest);
    expect((await workstreamEventsOfKind(goalId, FUNNEL_CORRECTED_EVENT, '1970-01-01T00:00:00.000Z', 5)).length).toBe(1);
    // The next pass is under the same objective: no second correction.
    const again = await runResearchFunnel(goalId, new Date(), { reconsider: async () => true });
    expect(again.corrected).toBe(false);
    // The report counts only passes made under the governing objective; the older one is kept as superseded history.
    const rep = (await researchReport(goalId)) as { intent: { passesUnderGoverningObjective: number; supersededPasses: number } };
    expect(rep.intent.passesUnderGoverningObjective).toBe(2);
    expect(rep.intent.supersededPasses).toBe(1);
  });

  it('holds a pass whose stated end is an intermediate milestone; nothing is dispatched and the hold is recorded', async () => {
    await opening('Licensing unused cold-storage hours', 'LICENSING');
    const before = (await workstreamEventsOfKind(goalId, FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 50)).length;
    const r = await runResearchFunnel(goalId, new Date(), { purpose: 'Clear the research queue so the backlog reads zero.' });
    expect(r.recorded).toBe(false);
    expect(r.held?.code).toBe('OPTIMIZES_MILESTONE');
    expect((await workstreamEventsOfKind(goalId, FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 50)).length).toBe(before);
    const [held] = await workstreamEventsOfKind(goalId, FUNNEL_HELD_EVENT, '1970-01-01T00:00:00.000Z', 1);
    expect((held!.detail as { code: string }).code).toBe('OPTIMIZES_MILESTONE');
    const detected = await listFailureEvents({ goalId, mechanismIds: ['M-INSTRUCTION-DRIFT'], kinds: ['DETECTED'] });
    expect(detected.length).toBeGreaterThan(0);
    // Corrected work proceeds after the rejection.
    expect((await runResearchFunnel(goalId, new Date(), { reconsider: async () => true })).recorded).toBe(true);
  });

  it('holds on a missing objective and on a stale header — and only the held call: the next faithful pass runs', async () => {
    await opening('Pallet resale to regional retailers', 'RESALE');
    const missing = await runResearchFunnel(goalId, new Date(), { intentId: 'INT-NOT-REGISTERED' });
    expect(missing).toMatchObject({ recorded: false, held: { code: 'NO_GOVERNING_INTENT' } });
    const h = await research();
    const stale = await runResearchFunnel(goalId, new Date(), { carries: { intentId: h.intentId, version: h.version, digest: 'f'.repeat(64) } });
    expect(stale.recorded).toBe(false);
    expect(stale.held?.code).toBe('WRONG_DIGEST');
    const prevented = await listFailureEvents({ goalId, mechanismIds: ['M-INSTRUCTION-DRIFT'], kinds: ['PREVENTED'] });
    expect(prevented.length).toBeGreaterThanOrEqual(2);
    // The hold binds only the held call: the same goal's next faithful pass runs.
    expect((await runResearchFunnel(goalId, new Date(), { reconsider: async () => true })).recorded).toBe(true);
  });
});

describe('the handoff transition', () => {
  it('withholds a ready opening with no payer or no transaction mechanism, and hands over one that has both', async () => {
    const noPayer = await opening('Ready but nobody pays', 'RESALE', 'READY', null);
    const noMechanism = await opening('Ready with a payer and no mechanism', ' ', 'READY', 'Regional retailers');
    const good = await opening('Ready resale to regional retailers', 'RESALE', 'READY', 'Regional retailers');
    const h = await handoffTransition(goalId, projectId, [noPayer, noMechanism, good], gate.RESEARCH_INTENT);
    expect(h.handed, JSON.stringify(h)).toEqual([good]);
    expect(h.withheld.map((w) => w.id).sort()).toEqual([noPayer, noMechanism].sort());
    expect(h.withheld.find((w) => w.id === noPayer)!.why).toMatch(/payer/);
    // A handoff judged against an objective that cannot be read hands over nothing.
    const none = await handoffTransition(goalId, projectId, [good], 'INT-NOT-REGISTERED');
    expect(none.handed).toEqual([]);
    expect(none.held).toMatch(/NO_GOVERNING_INTENT/);
  });
});

describe('the evidence acceptance transition', () => {
  it('accepts under the governing objective and holds a fragment assigned under a superseded one', async () => {
    const h = await research();
    const ok = await acceptanceTransition({ id: 'frg_ok', projectId }, 'RESEARCH', { stamp: { intentId: h.intentId, version: h.version, digest: h.digest } });
    expect(ok.allowed).toBe(true);
    const stale = await acceptanceTransition({ id: 'frg_stale', projectId }, 'RESEARCH', { stamp: { intentId: h.intentId, version: h.version + 1, digest: h.digest } });
    expect(stale.allowed).toBe(false);
    expect(stale.code).toBe('STALE_INTENT');
    // A planning session's verification is judged by the planning glass ball's governing goal (INT-PLANNING-SYSTEM,
    // release 02), not research's and not the planner-readiness intent it superseded.
    const planning = await acceptanceTransition({ id: 'frg_plan', projectId }, 'PLANNING', { stamp: null });
    expect(planning.intent?.intentId).toBe(gate.PLANNING_SYSTEM_INTENT);
  });
});

describe('fragment dispatch and acceptance on real rows', () => {
  async function fragments(n: number) {
    const layer = await getDb().all<{ id: string }>('SELECT id FROM layers WHERE project_id = ? LIMIT 1', [projectId]);
    const run = await createRun({ projectId, layerId: layer[0]!.id, runType: 'FOUNDATION', provider: 'WORKER' });
    const o = await createOrchestration({ projectId, layerId: layer[0]!.id, runId: run.id, title: 'pricing', assignment: 'pricing', provider: 'WORKER' });
    return createFragments(Array.from({ length: n }, (_, i) => ({ orchestrationId: o.id, projectId, layerId: layer[0]!.id, fragmentIndex: i, fragmentKey: `f${i}`, question: `What does buyer ${i} pay?`, requiredEvidence: [], acceptableSourceTypes: [], excludedSourceTypes: [], completionCriteria: [], dependsOn: [], minIndependentSources: 1 })));
  }

  it('stamps each fragment at dispatch, accepts it under that objective, and holds an unstamped later one as unbound', async () => {
    const [a, b] = await fragments(2);
    const h = await research();
    expect(await fragmentIntentStamp(a!.id)).toEqual({ intentId: h.intentId, version: h.version, digest: h.digest });
    expect((await acceptanceTransition(a!, 'RESEARCH')).allowed).toBe(true);
    // A fragment created after stamping began that carries no stamp is unbound: its acceptance is held.
    await getDb().run('DELETE FROM intent_bindings WHERE artifact_ref = ?', [`research-fragment:${b!.id}`]);
    await getDb().run('UPDATE research_fragments SET created_at = ? WHERE id = ?', [new Date(Date.now() + 60_000).toISOString(), b!.id]);
    const unbound = await acceptanceTransition(b!, 'RESEARCH');
    expect(unbound.allowed).toBe(false);
    expect(unbound.code).toBe('UNBOUND_CLAIM');
    // Through the real caller: gateFragment throws before deciding anything, and the row is untouched.
    const before = await getFragment(b!.id);
    await expect(gateFragment({ fragment: before!, verifications: [], sufficiency: 'INSUFFICIENT', missingLanes: [], unresolvedGaps: [] })).rejects.toBeInstanceOf(AcceptanceHeldError);
    expect((await getFragment(b!.id))!.status).toBe(before!.status);
  });

  it('an unreadable research objective holds fragment dispatch and acceptance; restoring it lets both proceed', async () => {
    const [a] = await fragments(1);
    const saved = await getDb().all<Record<string, unknown>>("SELECT * FROM owner_intents WHERE intent_id = 'INT-RESEARCH-SYSTEM'");
    await getDb().run("DELETE FROM owner_intents WHERE intent_id = 'INT-RESEARCH-SYSTEM'");
    gate.forgetIntentCache();
    await expect(fragments(1)).rejects.toBeInstanceOf(FragmentDispatchHeld);
    const held = await acceptanceTransition(a!, 'RESEARCH');
    expect(held).toMatchObject({ allowed: false, code: 'NO_GOVERNING_INTENT' });
    const prevented = await listFailureEvents({ mechanismIds: ['M-INSTRUCTION-DRIFT'], kinds: ['PREVENTED'] });
    expect(prevented.some((e) => /fragment_dispatch held: NO_GOVERNING_INTENT/.test(String(e.detail ?? '')))).toBe(true);
    // The correction is the owner's record coming back: the same work proceeds.
    await gate.seedOwnerIntents();
    gate.forgetIntentCache();
    expect(saved.length).toBe(1);
    expect((await fragments(1)).length).toBe(1);
    expect((await acceptanceTransition(a!, 'RESEARCH')).allowed).toBe(true);
  });
});

describe('the report’s claims and the shared policies', () => {
  it('one goal’s report cannot claim the research system works; activity is not progress', async () => {
    await opening('Freight-capacity brokerage for idle trucks', 'BROKERAGE');
    await runResearchFunnel(goalId, new Date(), { reconsider: async () => true });
    const rep = (await researchReport(goalId)) as { intent: { intentId?: string; governing: { intentId: string } | null; reportClaims: { systemWorks: { verdict: string; refusedBecause: string[] } } } };
    expect(rep.intent.governing?.intentId).toBe(gate.RESEARCH_INTENT);
    expect(rep.intent.reportClaims.systemWorks.verdict).toBe('REFUSE');
    expect(rep.intent.reportClaims.systemWorks.refusedBecause.join(' ')).toMatch(/EXAMPLE_AS_SYSTEM/);
  });

  it('the milestone reading covers unfamiliar wordings and leaves a business’s own backlog alone', async () => {
    const { milestoneOf } = await import('../server/domain/instructionFidelity.ts');
    for (const t of ['Clear the research queue so the backlog reads zero.', 'Drain our work backlog this week', 'Get the benchmark score up', 'until the queue is empty']) expect(milestoneOf(t)).toBe('PROGRESS');
    for (const t of ['Clear the backlog of orders for my bakery and collect $2,000', 'Collect $10,000 in customer revenue within 30 days', 'I run a small auto repair shop that is slow in winter']) expect(milestoneOf(t)).toBeNull();
  });

  it('P13 and P14 hold for unfamiliar variations, not only named examples', async () => {
    const g = await research();
    const header = { intentId: g.intentId, version: g.version, digest: g.digest };
    const claim = (examples: string[], kind: 'COMPLETION' | 'PROGRESS' = 'COMPLETION') => judgeClaim({ kind, subject: 'RESEARCH_OUTCOME', intent: header, evidence: [{ kind: 'OUTCOME_OBSERVED', ref: 'observed' }], producer: 'test', scope: { system: true, examples } }, g);
    expect(claim(['cop_any']).violations.map((v) => v.code)).toContain('EXAMPLE_AS_SYSTEM');
    expect(claim(['wst_dog_walking', 'wst_dog_walking']).verdict).toBe('REFUSE');
    expect(claim(['wst_dog_walking', 'wst_commercial_kitchen']).verdict).toBe('PASS');
    // A goal-scoped claim is not a system claim: one goal may report its own progress.
    expect(judgeClaim({ kind: 'COMPLETION', subject: 'RESEARCH_OUTCOME', intent: header, evidence: [{ kind: 'OUTCOME_OBSERVED', ref: 'observed' }], producer: 'test', scope: { system: false, examples: ['wst_one'] } }, g).verdict).toBe('PASS');
    const activity = judgeClaim({ kind: 'PROGRESS', subject: 'RESEARCH_OUTCOME', intent: header, evidence: [{ kind: 'ACTIVITY_COUNT', ref: '900 passes' }], producer: 'test' }, g);
    expect(activity.verdict).toBe('REFUSE');
    expect(activity.setAside[0]).toMatchObject({ kind: 'ACTIVITY_COUNT', policyId: 'P14' });
  });

  it('a diagnostic example must be bounded: mechanism, why it exposes it, transfer check, stopping condition', async () => {
    const g = await research();
    const header = { intentId: g.intentId, version: g.version, digest: g.digest };
    const bare = refereeVerdict({ kind: 'TASK', ref: 'task:mailer-diagnosis', carries: header, example: { example: 'the shared-postcard mailer' } }, g);
    expect(bare.verdict).toBe('REJECTED');
    expect(bare.firstDivergence?.code).toBe('EXAMPLE_UNBOUNDED');
    expect(unboundedExample({ example: 'x' })).toHaveLength(4);
    const bounded = refereeVerdict({
      kind: 'TASK',
      ref: 'task:payment-timing',
      carries: header,
      example: {
        example: 'a resale opening stopped on payment timing',
        mechanism: 'payment-settlement evidence is not reused across openings with the same processor',
        whyExposes: 'its payout claims exist and were never applied to the opening',
        transferCheck: 'rerun on a brokerage and a licensing opening with unlike payers',
        stopCondition: 'three unlike openings read the reused evidence, or two attempts fail; then back to the funnel',
      },
    }, g);
    expect(bounded.verdict).toBe('ACCEPTED');
  });
});
