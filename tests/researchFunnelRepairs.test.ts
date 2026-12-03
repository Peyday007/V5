/**
 * Research-system release 04, audit findings F-03, F-05, F-06, F-07 and "an ADVANCE produces or connects to work", on
 * real Brain services and a fresh project. Each case reproduces the mechanism the audit found (goal-blind selection,
 * an impossible "evidence changed" condition, exhausted work keeping priority, ADVANCE dispatching nothing, estimates
 * handed over beside an empty unknown list) and checks the repaired behaviour. Synthetic rows stand in for the world:
 * this is test evidence, not a production observation.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity } from '../server/repos/cashPortfolio.ts';
import { createWorkstream, getWorkstream, recordWorkstreamEvent, workstreamEventsOfKind } from '../server/repos/register.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { getDb } from '../server/db/database.ts';
import { FUNNEL_EVENT, funnelInputs, handoffLinks, runResearchFunnel } from '../server/services/research/researchOperation.ts';
import * as gate from '../server/services/intent/gate.ts';
import { readinessStage } from '../server/domain/openingReadiness.ts';

let projectId = '';
let userId = '';
let cashModeId = '';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `rf-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Find fast cash with little capital.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
  gate.forgetIntentCache();
});

async function goal(title: string, intent: string, metric: string, amountCents: number, limits: { capitalCeilingCents?: number | null } = {}): Promise<string> {
  const g = await createWorkstream({ projectId, title, intent, purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  const set = await setTarget({ goal: (await getWorkstream(g.id))!, metric, amountCents, currency: 'USD', projectId, now: new Date(Date.now() - 60_000), ...limits });
  expect(set.ok).toBe(true);
  return g.id;
}

async function opening(title: string, mechanism: string, cols: Record<string, string | number | null> = {}): Promise<string> {
  const o = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: mechanism as never, currency: 'USD', sourceClaimId: null, source: 'INDEX_SCREEN' });
  for (const [k, v] of Object.entries(cols)) await getDb().run(`UPDATE cash_opportunities SET ${k} = ? WHERE id = ?`, [v, o.id]);
  return o.id;
}

async function question(opportunityId: string, what: string): Promise<string> {
  const r = await raiseNeed({ projectId, opportunityId, actorRef: 'BRAIN', blockedAction: `${what} for the opening`, whyItMatters: 'test', recommendedPath: 'look it up', setupEffort: 'One bounded look.', nextStep: 'look it up', completionCondition: 'recorded', blocksState: 'EXECUTING', requestKey: `question:${opportunityId}:${what}` });
  expect(r.ok).toBe(true);
  return r.ok ? r.value.id : '';
}

async function cardFact(opportunityId: string, field: string, value: string, at = new Date().toISOString()): Promise<void> {
  await getDb().run(
    `INSERT INTO cash_card_facts (id, project_id, opportunity_id, field, kind, value, claim_id, need_id, basis, assumptions, uncertainty, decided_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'PERSON', ?, NULL, NULL, NULL, NULL, NULL, 'test', ?, ?)`,
    [`ccf_${Math.random().toString(36).slice(2, 12)}`, projectId, opportunityId, field, value, at, at],
  );
}

/** A previous pass under the governing research objective, as the funnel records one. */
async function previousPass(goalId: string, at: string, deferred: string[]): Promise<void> {
  const h = (await gate.governing(gate.RESEARCH_INTENT))!;
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: FUNNEL_EVENT,
    summary: 'an earlier pass',
    detail: { at, cut: null, shape: {}, advanced: [], deferred: deferred.map((id) => ({ id, why: 'no open question can move it across the cut', reopenWhen: 'a new question is raised about it, or the cut moves' })), rejected: [], ready: [], audit: [], intent: { intentId: h.intentId, version: h.version, digest: h.digest } },
    actorRef: 'test',
  });
}

const latestPass = async (goalId: string) => (await workstreamEventsOfKind(goalId, FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 1))[0]!.detail as Record<string, unknown> & { advanced: { id: string }[]; rejected: { id: string; why: string }[]; deferred: { id: string; why: string }[] };
const noReconsider = { reconsider: async () => true };

describe('F-03: research selection reads each goal’s own stored terms', () => {
  it('two goals in one project: one forbidding physical work and capping spend rejects what the other advances; identical evidence and no constraint gives identical decisions', async () => {
    const remote = await goal('Remote cash', 'Collect $5,000 in customer payments with no physical work by the owner.', 'SETTLED_CASH', 500_000, { capitalCeilingCents: 30_000 });
    const open = await goal('Any cash', 'Collect cash any way that works.', 'COLLECTED_CASH', 50_000_000);
    const physical = await opening('Door-to-door flyer distribution for local restaurants', 'CONTRACT');
    await question(physical, 'Price');
    const capital = await opening('Equipment lease resale to regional gyms', 'RESALE', { peak_funding_cents: 500_000 });
    await question(capital, 'Price');
    const both = await opening('Remote bookkeeping cleanup for SaaS startups', 'CONTRACT');
    await question(both, 'Price');
    // Above both goals' targets, and inside a Postgres INTEGER (price_cents is INTEGER on that backend; 10_000_000_000 overflowed it).
    const huge = await opening('Enterprise data-platform migration', 'CONTRACT', { price_cents: 2_000_000_000 });
    await question(huge, 'Payer');

    await runResearchFunnel(remote, new Date(), noReconsider);
    await runResearchFunnel(open, new Date(), noReconsider);
    const a = await latestPass(remote);
    const b = await latestPass(open);
    // The remote goal rejects what its own terms exclude, each with its reason.
    expect(a.rejected.find((r) => r.id === physical)?.why).toMatch(/OWNER_PHYSICAL_WORK/);
    expect(a.rejected.find((r) => r.id === capital)?.why).toMatch(/CAPITAL_ABOVE_GOAL_CAP.*\$300/);
    // The other goal states neither term, so neither constrains it: both are researched for it.
    expect(b.rejected.map((r) => r.id)).not.toContain(physical);
    expect(b.rejected.map((r) => r.id)).not.toContain(capital);
    expect(b.advanced.map((x) => x.id)).toEqual(expect.arrayContaining([physical, capital]));
    // Same evidence, no term that bears on it: the same decision for both goals (no manufactured difference).
    expect(a.advanced.map((x) => x.id)).toContain(both);
    expect(b.advanced.map((x) => x.id)).toContain(both);
    // An opening contributes at most the goal's own target to it; a goal with no figure for a dimension borrows none.
    const ai = (await funnelInputs(remote))!;
    const bi = (await funnelInputs(open))!;
    expect(ai.candidates.find((c) => c.id === huge)!.value.high).toBe(500_000);
    expect(bi.candidates.find((c) => c.id === huge)!.value.high).toBe(50_000_000);
    expect(ai.terms).toMatchObject({ targetCents: 500_000, totalSpendCapCents: 30_000, ownerPhysicalWork: 'FORBIDDEN' });
    expect(bi.terms).toMatchObject({ targetCents: 50_000_000, totalSpendCapCents: null, ownerPhysicalWork: 'UNSTATED' });
    // Shared evidence is untouched: the openings and their needs are the project's, whatever either goal decided.
    expect((await getDb().get<{ n: number }>(`SELECT COUNT(*) AS n FROM cash_needs WHERE opportunity_id IN (?, ?) AND state = 'OPEN'`, [physical, capital]))!.n).toBe(2);
    expect((await getDb().get<{ state: string }>('SELECT state FROM cash_opportunities WHERE id = ?', [physical]))!.state).toBe('DISCOVERED');
  }, 120_000);
});

describe('F-07: a deferred opening is reopened by a recorded change, not by list membership', () => {
  it('reopens the one with a new card fact or a changed saved source; not the one without, and not one only the funnel itself reconsidered', async () => {
    const g = await goal('Cash', 'Collect cash.', 'SETTLED_CASH', 500_000);
    const fact = await opening('Licensing unused cold-storage hours', 'LICENSING');
    const unchanged = await opening('Freight-capacity brokerage for idle trucks', 'BROKERAGE');
    const source = await opening('Pallet resale to regional retailers', 'RESALE');
    const earlier = new Date(Date.now() - 10 * 60_000).toISOString();
    await previousPass(g, earlier, [fact, unchanged, source]);
    const now = new Date().toISOString();
    await cardFact(fact, 'payer', 'Regional grocery cooperatives');
    await getDb().run(`INSERT INTO cash_reconsideration_triggers (opportunity_id, change_ref, project_id, blocker_key, kind, created_at) VALUES (?, ?, ?, NULL, 'LIVE_REQUEST', ?)`, [source, 'source-changed:snap_test', projectId, now]);
    // The funnel's own audit request is not evidence about the opening.
    await getDb().run(`INSERT INTO cash_reconsideration_triggers (opportunity_id, change_ref, project_id, blocker_key, kind, created_at) VALUES (?, ?, ?, NULL, 'LIVE_REQUEST', ?)`, [unchanged, `funnel-audit:${g}:${now.slice(0, 10)}`, projectId, now]);

    const refs: string[] = [];
    const r = await runResearchFunnel(g, new Date(), { reconsider: async (_p, o, ref) => (refs.push(`${o}|${ref}`), true) });
    expect(r.recorded).toBe(true);
    expect(r.reopened).toEqual(expect.arrayContaining([fact, source]));
    expect(r.reopened).not.toContain(unchanged);
    const d = await latestPass(g);
    const why = d['reopenedWhy'] as { id: string; why: string }[];
    expect(why.find((x) => x.id === fact)!.why).toMatch(/card fact "payer"/);
    expect(why.find((x) => x.id === source)!.why).toMatch(/saved source it rests on changed/);
    // The reconsideration names the change, so a later change can reopen it again.
    expect(refs.find((x) => x.startsWith(`${fact}|funnel-reopen:`))).toMatch(/:changed:/);
  }, 120_000);
});

describe('F-06: work planning exhausted on unchanged inputs leaves research priority, and new evidence reopens it', () => {
  it('demotes an exhausted question and an exhausted evaluation to DEFER with the reason, keeps the need, and lifts it when evidence changes', async () => {
    const g = await goal('Cash', 'Collect cash.', 'SETTLED_CASH', 500_000);
    const asked = await opening('CCR preparation resale through a subcontractor', 'SUBCONTRACTED_FULFILMENT');
    const need = await question(asked, 'requiredCapital');
    const evaluated = await opening('Shared-mail postcard distribution', 'RESALE');
    await question(evaluated, 'Price');
    const live = await opening('Remote bookkeeping cleanup for SaaS startups', 'CONTRACT');
    await question(live, 'Price');
    await recordWorkstreamEvent({
      workstreamId: g,
      kind: 'PLANNING_CONTINUATION',
      summary: 'Planning ACTIVE',
      detail: { phase: 'STATE', status: 'ACTIVE', exhausted: [{ key: `research:${need}:3`, kind: 'RESEARCH_QUESTION', why: 'asked 3 times, each a different way, without an answer' }, { key: `evaluate:${evaluated}:fp1`, kind: 'EVALUATE_OPENING', why: 'already attempted in wki_x (FAILED) on unchanged inputs and still unresolved' }] },
      actorRef: 'test',
    });

    const first = await runResearchFunnel(g, new Date(), noReconsider);
    const d1 = await latestPass(g);
    expect(d1.advanced.map((a) => a.id)).not.toContain(asked);
    expect(d1.advanced.map((a) => a.id)).not.toContain(evaluated);
    expect(d1.advanced.map((a) => a.id)).toContain(live);
    expect(d1.deferred.find((x) => x.id === asked)!.why).toMatch(/exhausted on unchanged evidence/);
    expect(d1.deferred.find((x) => x.id === evaluated)!.why).toMatch(/exhausted on unchanged evidence/);
    expect(first.exhausted!.map((x) => x.id)).toEqual(expect.arrayContaining([asked, evaluated]));
    // The unresolved need is kept; the opening is not discarded.
    expect((await getDb().get<{ state: string }>('SELECT state FROM cash_needs WHERE id = ?', [need]))!.state).toBe('OPEN');
    expect((await getDb().get<{ state: string }>('SELECT state FROM cash_opportunities WHERE id = ?', [asked]))!.state).toBe('DISCOVERED');

    // Substantive new evidence about one of them lifts its exhaustion; the other stays demoted.
    await cardFact(asked, 'payer', 'Facilities managers at mid-size hospitals');
    const second = await runResearchFunnel(g, new Date(), noReconsider);
    const d2 = await latestPass(g);
    expect(d2.advanced.map((a) => a.id)).toContain(asked);
    expect(second.exhausted!.map((x) => x.id)).not.toContain(asked);
    expect(second.exhausted!.map((x) => x.id)).toContain(evaluated);
    expect((d2['exhaustionLifted'] as { id: string }[]).map((x) => x.id)).toContain(asked);
  }, 120_000);
});

describe('an ADVANCE produces or connects to existing work', () => {
  it('links an advanced opening to its open need, raises the decisive question through raiseNeed where none asks it, and never twice', async () => {
    const g = await goal('Cash', 'Collect cash.', 'SETTLED_CASH', 500_000);
    const asked = await opening('Freight-capacity brokerage for idle trucks', 'BROKERAGE');
    const existing = await question(asked, 'Price');
    const bare = await opening('Licensing unused cold-storage hours', 'LICENSING');

    const r1 = await runResearchFunnel(g, new Date(), noReconsider);
    const linked = r1.work!.find((w) => w.id === asked)!;
    expect(linked).toMatchObject({ needId: existing, created: false });
    const raised = r1.work!.find((w) => w.id === bare)!;
    expect(raised.created).toBe(true);
    expect(raised.field).toBe('payer');
    const row = await getDb().get<{ request_key: string; state: string }>('SELECT request_key, state FROM cash_needs WHERE id = ?', [raised.needId]);
    expect(row).toMatchObject({ request_key: `question:${bare}:payer`, state: 'OPEN' });
    expect(((await latestPass(g))['work'] as { id: string; needId: string }[]).find((w) => w.id === bare)!.needId).toBe(raised.needId);

    // The next pass connects to the same need: no duplicate work.
    const r2 = await runResearchFunnel(g, new Date(), noReconsider);
    expect(r2.work!.find((w) => w.id === bare)).toMatchObject({ needId: raised.needId, created: false });
    expect((await getDb().get<{ n: number }>(`SELECT COUNT(*) AS n FROM cash_needs WHERE request_key = ?`, [`question:${bare}:payer`]))!.n).toBe(1);
  }, 120_000);
});

describe('F-05: a handoff states its readiness stage and never presents an estimate as established', () => {
  const LINK_KEYS = ['payer', 'access', 'why', 'monetize', 'payment', 'capacity', 'acquisition', 'fulfilment', 'costs', 'capital', 'timeToPayment', 'obligations', 'exposure'];
  const CORE_FIELDS = ['payer', 'offer', 'price', 'fulfillment', 'delivery', 'cashDates'];
  const readiness = (estimated: string[]) => readinessStage(CORE_FIELDS.map((key) => ({ key, kind: estimated.includes(key) ? 'ESTIMATE' : 'FACT', value: 'v' })));
  const model = (estimate: string[], estimatedCore: string[] = []) => ({ opportunityId: 'cop_x', title: 'x', dimensions: LINK_KEYS.map((key) => ({ key, status: estimate.includes(key) ? 'ESTIMATE' : 'FACT', resolveBy: estimate.includes(key) ? `research ${key}` : null })), readiness: readiness(estimatedCore) });

  it('keeps ESTABLISHED, ESTIMATE and UNKNOWN distinct in the listing; the stage is readinessStage over the card, never the listing', () => {
    const exploratory = handoffLinks(model(['monetize', 'payment', 'fulfilment', 'costs', 'obligations'], ['price', 'fulfillment', 'delivery']));
    expect(exploratory.stage).toBe('EXPLORATORY');
    expect(exploratory.core.estimates).toEqual(['OFFER_AND_PRICE', 'FULFILMENT']);
    expect(exploratory.estimate).toEqual(['capture mechanism', 'offer and price', 'fulfilment', 'costs and capacity', 'obligations and exposure']);
    expect(exploratory.unknown).toEqual([]);
    expect(exploratory.established).toBe(6);
    expect(exploratory.establishedLinks).not.toContain('offer and price');
    const supported = handoffLinks(model([]));
    expect(supported.stage).toBe('SUPPORTED');
    expect(supported.estimate).toEqual([]);
    // One definition with planning's: the listing's estimates do not decide the stage; readinessStage does.
    const coreOnly = handoffLinks(model(['monetize', 'capacity', 'costs', 'payment']));
    expect(coreOnly.stage).toBe('SUPPORTED');
    expect(coreOnly.estimate).toEqual(['capture mechanism', 'offer and price', 'market volume', 'costs and capacity']);
    expect(handoffLinks(model([], ['cashDates'])).stage).toBe('EXPLORATORY');
    // A card that could not be read is EXPLORATORY with every core link unknown, never supported.
    expect(handoffLinks({ ...model([]), readiness: null })).toMatchObject({ stage: 'EXPLORATORY', core: { unknowns: ['PAYER', 'OFFER_AND_PRICE', 'FULFILMENT', 'PAYMENT'] } });
  });

  it('hands a ready opening to planning with its stage and its unestablished links in the pass', async () => {
    const g = await goal('Cash', 'Collect cash.', 'SETTLED_CASH', 500_000);
    const ready = await opening('Pallet resale to regional retailers', 'RESALE', { state: 'READY', payer: 'Regional discount retailers' });
    const r = await runResearchFunnel(g, new Date(), noReconsider);
    expect(r.handedOver).toContain(ready);
    const stage = r.handoff!.find((h) => h.opportunityId === ready)!;
    expect(stage.stage).toBe('EXPLORATORY');
    expect(stage.estimate.length + stage.unknown.length).toBeGreaterThan(0);
    expect(((await latestPass(g))['handoff'] as { opportunityId: string; stage: string }[]).find((h) => h.opportunityId === ready)!.stage).toBe('EXPLORATORY');
  }, 120_000);
});

describe('assessment A2: research is never funded on an opening that is closed or that this goal rejected', () => {
  it('drops a past close date from the live set, leaves this goal’s REJECT unfunded, and scopes the report’s verdicts to the goal', async () => {
    const { recordDecision } = await import('../server/repos/cashDecisions.ts');
    const { researchReport } = await import('../server/services/research/researchOperation.ts');
    const g = await goal('Ten thousand', 'Collect $10,000 in customer payments.', 'SETTLED_CASH', 1_000_000);
    const other = await goal('Other cash', 'Collect cash any way that works.', 'COLLECTED_CASH', 5_000_000);
    const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
    // The St. Louis shape: a priced bid whose window closed a month ago, still DISCOVERED, with an open question.
    const expired = await opening('Print-and-mail bid for a city utility', 'CONTRACT', { price_cents: 900_000, expires_at: day(-30).slice(0, 10) });
    await question(expired, 'Payer');
    // Closes today (a bare date closes at the end of that day): still open, still researchable.
    const today = await opening('Same-day courier bid', 'CONTRACT', { price_cents: 50_000, expires_at: new Date().toISOString().slice(0, 10) });
    await question(today, 'Payer');
    const rejectedHere = await opening('Shared postcard slots', 'CONTRACT', { price_cents: 50_000 });
    await question(rejectedHere, 'Payer');
    await recordDecision({ projectId, opportunityId: rejectedHere, goalId: g, verdict: 'REJECT', reason: 'CAPITAL_TOO_HIGH', detail: 'print run before any slot is sold', reopenCondition: 'pre-sold slots', changeRef: 'test:reject-here' });
    const rejectedElsewhere = await opening('Virtual staging per photo', 'CONTRACT', { price_cents: 3_000 });
    await question(rejectedElsewhere, 'Payer');
    await recordDecision({ projectId, opportunityId: rejectedElsewhere, goalId: other, verdict: 'REJECT', reason: 'CAPITAL_TOO_HIGH', detail: 'another goal’s cap', reopenCondition: 'n/a', changeRef: 'test:reject-elsewhere' });
    const live = await opening('Bookkeeping cleanup for SaaS startups', 'CONTRACT', { price_cents: 200_000 });
    await question(live, 'Payer');

    const inputs = (await funnelInputs(g))!;
    const ids = inputs.candidates.map((c) => c.id);
    expect(ids).not.toContain(expired);
    expect(ids).toEqual(expect.arrayContaining([today, live, rejectedHere, rejectedElsewhere]));
    expect(inputs.candidates.find((c) => c.id === today)!.closesInDays).toBeGreaterThanOrEqual(0);

    await runResearchFunnel(g, new Date(), noReconsider);
    const pass = await latestPass(g);
    const advanced = pass.advanced.map((a) => a.id);
    // No open research question is funded on an opening with a past close date or with this goal's current REJECT.
    expect(advanced).not.toContain(expired);
    expect(advanced).not.toContain(rejectedHere);
    expect(pass.rejected.find((r) => r.id === rejectedHere)?.why).toMatch(/CAPITAL_TOO_HIGH/);
    // Another goal's REJECT does not decide this goal's selection (F-03), and the window still open today is worked.
    expect(advanced).toEqual(expect.arrayContaining([today, live, rejectedElsewhere]));

    // The report reads the same decision scope the funnel does: this goal's verdicts, never another goal's.
    const report = (await researchReport(g)) as unknown as { toolkit: { questions: { list: Array<{ opportunityId: string | null; decision: string | null; expectedValue: number | null }> } } };
    const listed = report.toolkit.questions.list;
    const of = (id: string) => listed.find((q) => q.opportunityId === id);
    expect(of(rejectedElsewhere)?.decision ?? '').not.toMatch(/REJECT/);
    expect(of(rejectedHere)?.decision).toMatch(/REJECT \(CAPITAL_TOO_HIGH\)/);
    // A question on a closed or rejected opening carries no research value; every valued question is on a live one.
    for (const q of listed.filter((x) => x.expectedValue !== null)) expect([expired, rejectedHere]).not.toContain(q.opportunityId);
    // Lineage: the rows and their open questions stay; exclusion is a read-side filter.
    expect((await getDb().get<{ n: number }>(`SELECT COUNT(*) AS n FROM cash_needs WHERE opportunity_id IN (?, ?) AND state = 'OPEN'`, [expired, rejectedHere]))!.n).toBe(2);
    expect((await getDb().get<{ state: string }>('SELECT state FROM cash_opportunities WHERE id = ?', [expired]))!.state).toBe('DISCOVERED');
  }, 120_000);
});
