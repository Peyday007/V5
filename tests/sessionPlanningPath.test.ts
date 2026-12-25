/**
 * The app-session goal-to-plan path, end to end on Brain's real services (sessionPlanning.ts):
 * a migrated database with a project in Cash Mode (the planning bench's own template), goals
 * created from the owner's words by `createGoal`, routes admitted through the route proposer's
 * parser and writer, Brain's real planner (`readGoalPlan`), the checks, reviews, publication and
 * a reload from the database file. The ten controls of the build brief (2026-11-26) are each a
 * case below; the reasoning a session supplies is the revision payload each case submits.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import type { PlanExecutor } from '../server/domain/planReady.ts';

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'test-session-author', model: 'claude-opus-5-5' };
const REVIEWER: PlanExecutor = { kind: 'MODEL', id: 'test-independent-reviewer', model: 'claude-opus-5-5' };

let dir = '';
let dbFile = '';
let world: { projectId: string; userId: string };

async function openDb(file: string) {
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: file });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-planning-'));
  const { buildTemplate, proveDeliverables } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  dbFile = path.join(dir, 'session.db');
  fs.copyFileSync(t.file, dbFile);
  await openDb(dbFile);
  await proveDeliverables();
  world = { projectId: t.projectId, userId: t.userId };
}, 180_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

async function goalFrom(objective: string): Promise<string> {
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const r = await createGoal({ projectId: world.projectId, objective, actorRef: `person:${world.userId}`, userId: world.userId });
  if (!r.ok) throw new Error(`goal not created: ${r.reason}`);
  return r.goal.id;
}

const terms = (over: Record<string, unknown> = {}) => ({
  targetCents: 300_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30,
  totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, exposureCapCents: 50_000,
  proofCondition: 'two paid orders from distinct buyers', ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN',
  exclusions: [], evidenceExclusions: [], ...over,
});

const route = (over: Record<string, unknown> = {}) => ({
  title: 'Bookkeeping clean-up for dental practices', buyerKind: 'B2B', mechanism: 'CAPABILITY_ARBITRAGE', industry: 'dental practices',
  payer: 'Independent dental practices', offer: 'A year-end bookkeeping clean-up', price: 750, channel: 'Email to practice managers',
  performer: 'SUBCONTRACTOR', fulfiller: 'A quoted bookkeeping contractor', directCost: 150, capital: 150, ownerHoursPerDeal: 0,
  acquisitionCostPerSale: null, daysToFirstCash: 10, buyerCount: null, volumeBasis: '', assumptions: 'test route', ownerFit: 'no owner work',
  searches: { price: [], demand: [], volume: [] }, ...over,
});

/** An open question can change after earlier evidence lands. Answer the field the test actually verifies. */
function researchFixtureAnswer(field: string, buyers = 'Independent dental practices'): string {
  const answers: Record<string, string> = {
    payer: buyers,
    access: `The state dental board directory publishes business email addresses for 2,140 ${buyers.toLowerCase()}.`,
    buyingEvidence: `${buyers} posted requests for year-end bookkeeping clean-ups.`,
    timeToFirstCash: 'Prepayment settles into the seller’s account within 10 days of first contact.',
    directCosts: 'A quoted bookkeeping contractor charges $100 to deliver one clean-up.',
    requiredCapital: 'The service requires $100 in up-front outlay for one sale.',
    buyerVolume: `The state dental board lists 2,140 ${buyers.toLowerCase()}, each closing its books once per year.`,
    conversionRates: `200 emails to ${buyers.toLowerCase()} produced 20 interested responses and 4 paid orders.`,
    revenueRange: `${buyers} pay $750 for a year-end bookkeeping clean-up.`,
    fulfillment: 'A quoted bookkeeping contractor',
  };
  const answer = answers[field];
  if (!answer) throw new Error(`No research fixture answer for ${field}`);
  return answer;
}

/** The second route admitted below (its direct cost unknown), which every revision sets aside: each opening on the goal is accounted for. */
let otherOpp = '';

function revision(goalId: string, contractDigest: string, opp: string, over: Partial<PlanRevisionInput> = {}): PlanRevisionInput {
  return {
    goalId, contractDigest, parentRevisionId: null, stance: 'EXECUTABLE',
    strategy: { title: 'Bookkeeping clean-ups through practice managers', opportunityIds: [opp], why: 'test' },
    alternatives: [{ title: 'do nothing', why: 'collects nothing' }],
    steps: [
      { id: 'reach', kind: 'REACH', label: 'email practice managers', performer: 'BRAIN', costCents: 5_000, day: 1, dependsOn: null, evidence: ['q_conv'] },
      { id: 'deliver', kind: 'DELIVER', label: 'contractor delivers the clean-up, paid per job on delivery', performer: 'A quoted bookkeeping contractor', costCents: 40_000, day: 8, dependsOn: 'collect', evidence: ['q_cost'] },
      { id: 'collect', kind: 'COLLECT', label: 'collect prepayment', performer: 'BRAIN', costCents: 0, day: 5, dependsOn: 'reach', evidence: ['q_price'] },
    ],
    cash: [
      { day: 1, kind: 'SPEND', amountCents: 5_000, label: 'list', stepId: 'reach' },
      { day: 5, kind: 'RECEIPT', amountCents: 300_000, label: 'four prepaid jobs', settlesDay: 7 },
      { day: 8, kind: 'SPEND', amountCents: 40_000, label: 'contractor x4', stepId: 'deliver' },
    ],
    proofDay: 7,
    quantities: [
      { name: 'price per job', status: 'EVIDENCED', value: 750, unit: 'USD', sources: ['s1'], needs: null },
      { name: 'contractor cost per job', status: 'EVIDENCED', value: 100, unit: 'USD', sources: ['s2'], needs: null },
      { name: 'buyer conversion per 100 emails', status: 'EVIDENCED', value: 2, unit: 'orders', sources: ['s3'], needs: null },
    ],
    sources: [
      { id: 's1', url: 'https://example.test/price', dated: '2026-10-01', claim: 'practices pay $750', population: 'independent dental practices', matchesBuyer: true, opportunityId: opp },
      { id: 's2', url: 'https://example.test/quote', dated: '2026-11-20', claim: 'contractor quote $100', population: 'supplier', matchesBuyer: true },
      { id: 's3', url: 'https://example.test/pilot', dated: '2026-11-15', claim: '4 paid from 200 emails', population: 'independent dental practices', matchesBuyer: true },
    ],
    validation: { proof: 'two paid orders', stop: ['no paid order by day 7'], continue: ['two paid orders'] },
    noPlan: null, reach: null, answers: [],
    ...(otherOpp ? { excluded: [{ opportunityId: otherOpp, why: 'its direct cost is unknown; not weighed in this plan' }] } : {}),
    ...over,
  };
}

describe('the app-session goal-to-plan path on real Brain services', () => {
  let goalId = '';
  let digest = '';
  let opp = '';

  it('loads only the newest Brain reading when admitting openings', async () => {
    const goalId = await goalFrom('Read the currently admitted planning openings.');
    const { admittedIds, PLANNING_EVENTS } = await import('../server/services/planning/sessionPlanning.ts');
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    const { getDb } = await import('../server/db/database.ts');
    const write = (at: string, opportunityId: string) => recordWorkstreamEvent({
      workstreamId: goalId, kind: PLANNING_EVENTS.brain, summary: 'test planner reading',
      detail: { summary: { openings: [{ opportunityId }] } }, actorRef: 'test:planner', at,
    });
    await write('2026-12-02T00:00:00.000Z', 'current-reading');
    await write('2026-12-01T00:00:00.000Z', 'older-reading');

    const queries = vi.spyOn(getDb(), 'all');
    try {
      expect(await admittedIds(goalId)).toEqual(['current-reading']);
      const reads = queries.mock.calls.filter(([, params]) => params?.[0] === goalId && params[1] === PLANNING_EVENTS.brain);
      expect(reads).toHaveLength(1);
      expect(reads[0]?.[1]?.[3]).toBe(1);
    } finally {
      queries.mockRestore();
    }
  });

  it('creates the goal from the raw objective, establishes the contract and refuses an unexplained mismatch', async () => {
    goalId = await goalFrom('Collect $3,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200.');
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const stored = await svc.storedTerms(goalId);
    expect(stored).toMatchObject({ targetCents: 300_000, capitalCeilingCents: 50_000, capitalBeforeProofCents: 20_000 });
    await expect(svc.establishContract({ goalId, words: 'x', source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-26' }, terms: terms({ targetCents: 400_000 }) as never, actor: AUTHOR })).rejects.toThrow(/target/);
    const c = await svc.establishContract({ goalId, words: 'Collect $3,000…', source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-26' }, terms: terms() as never, actor: AUTHOR });
    expect(c.contract.version).toBe(1);
    digest = c.contract.digest;
    // Interpretation (2026-11-29): the same meaning in other words is a restatement — no new version, nothing invalidated.
    const restated = await svc.establishContract({ goalId, words: 'Collect $3,000 in customer payments within 30 days, $500 total, $200 before paid proof.', source: { kind: 'OWNER_MESSAGE', ref: 't-restated', at: '2026-11-26' }, terms: terms() as never, actor: AUTHOR });
    expect(restated).toMatchObject({ changed: false, invalidated: [] });
    expect(restated.contract.digest).toBe(digest);
    // The same words cannot silently carry another meaning, and terms the words contradict are refused.
    await expect(svc.establishContract({ goalId, words: 'Collect $3,000…', source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-26' }, terms: terms({ exposureCapCents: 30_000 }) as never, actor: AUTHOR })).rejects.toThrow(/changed meaning needs its explanation: exposureCapCents/);
    await expect(svc.establishContract({ goalId, words: 'Collect $3,000 in customer payments within 30 days, $400 total.', source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-26' }, terms: terms() as never, actor: AUTHOR })).rejects.toThrow(/owner's words state 40000/);
    expect((await svc.currentContract(goalId))?.version).toBe(1);
  }, 60_000);

  it('admits the session route through the route proposer’s parser and writer as a hypothesis', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const a = await svc.admitRoutes({ goalId, routes: [route(), route({ title: 'Unknown-cost route', payer: 'Orthodontists', directCost: null })], actor: AUTHOR });
    expect(a.refused).toEqual([]);
    expect(a.filed.map((f) => f.directCostKnown)).toEqual([true, false]);
    opp = a.filed[0]!.id;
    otherOpp = a.filed[1]!.id;
    // Idempotent on resume: the same route is never filed twice.
    const again = await svc.admitRoutes({ goalId, routes: [route()], actor: AUTHOR });
    expect(again.filed[0]).toMatchObject({ id: opp, existing: true });
    const { cardFactsFor } = await import('../server/repos/cashCardFacts.ts');
    const facts = await cardFactsFor(a.filed[1]!.id);
    expect(facts.find((f) => f.field === 'directCosts')).toBeUndefined();
    expect(facts.every((f) => f.kind !== 'EVIDENCE')).toBe(true);
  }, 60_000);

  it('raises the planner’s questions, and admits the session’s research only through Brain’s evidence gate: invalid stays unverified, valid becomes evidence and moves the plan', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const run = await svc.runBrain({ goalId, actor: AUTHOR });
    expect(run.completed).toBe(true);
    expect(run.committee?.roles.map((r) => r.role)).toEqual(['SKEPTIC', 'INVESTOR', 'OPERATOR', 'MARKET_EXPERT', 'QUANT', 'OWNER_PROXY']);
    expect((await svc.planningContext(goalId)).brain?.committee?.fingerprint).toBe(run.committee?.fingerprint);
    // The fulfiller a DELIVER step must quote verbatim is in the context unshortened (production, 2026-11-30).
    const { getOpportunity } = await import('../server/repos/cashPortfolio.ts');
    const { recordFulfiller } = await import('../server/services/goals/arrangementSteps.ts');
    const recorded = recordFulfiller((await getOpportunity(opp))!);
    const quoted = (await svc.planningContext(goalId)).fulfilers as Record<string, { by: string; name: string | null }>;
    expect(quoted[opp]).toMatchObject({ by: recorded.by, name: recorded.by === 'PROVIDER' ? recorded.name : null });
    expect(run.openings.map((o) => o.opportunityId)).toContain(opp);
    const questions = (await svc.openQuestions(goalId)).filter((one) => one.opportunityId === opp);
    expect(questions.length).toBeGreaterThan(0);
    // Brain started no research for them: parked, so the session is their executor.
    expect(questions.every((q) => q.parked)).toBe(true);
    const q = questions.find((one) => one.field === 'revenueRange') ?? questions[0]!;
    const { cardFactsFor } = await import('../server/repos/cashCardFacts.ts');
    const factOf = async () => (await cardFactsFor(opp)).find((f) => f.field === q.field) ?? null;
    const before = await factOf();
    const statement = researchFixtureAnswer(q.field);
    const match = { geography: 'MATCH', timeframe: 'MATCH', population: 'MATCH', definitions: 'MATCH' };

    // Invalid evidence: a source that is not a URL. The gate refuses it whatever the verifier says, and the card is unchanged.
    const bad = await svc.answerResearch({ goalId, needId: q.needId, actor: AUTHOR, method: 'search', claims: [{ claim: statement, sourceUrl: 'a colleague told me', sourceTitle: null, sourcePublisher: null, sourceDate: null, evidenceExcerpt: statement, evidenceLocator: 'n/a', primarySource: false }] });
    expect(bad.claims[0]!.sourced).toBe(false);
    await expect(svc.verifyResearch({ goalId, needId: q.needId, verifier: AUTHOR, verdicts: [], sufficiency: 'SUFFICIENT' })).rejects.toThrow(/cannot verify its own/);
    const refused = await svc.verifyResearch({ goalId, needId: q.needId, verifier: REVIEWER, verdicts: [{ claimId: bad.claims[0]!.claimId, supportsClaim: true, scopeMatch: match, note: 'looks right' }], sufficiency: 'SUFFICIENT' });
    expect(refused.claims[0]!.accepted).toBe(false);
    expect(refused.claims[0]!.rejectionReason).toBeTruthy();
    expect(refused.answered).toBeNull();
    expect((await factOf())?.kind ?? null).toBe(before?.kind ?? null);
    expect((await factOf())?.kind).not.toBe('EVIDENCE');

    // A valid, sourced, dated answer the independent verifier confirms: the gate accepts it, the card holds it as EVIDENCE,
    // the question is settled and the planner reruns on it.
    const good = await svc.answerResearch({ goalId, needId: q.needId, actor: AUTHOR, method: 'state board directory read', claims: [{ claim: statement, sourceUrl: 'https://example.test/dental-board/directory', sourceTitle: 'Licensed practices', sourcePublisher: 'State Dental Board', sourceDate: '2026-10-01', evidenceExcerpt: statement, evidenceLocator: 'Directory summary, paragraph 1', primarySource: true }] });
    expect(good.claims[0]!.sourced).toBe(true);
    // Production, 2026-11-28: a newer submission makes the older one's verification moot, so its item is cancelled; the
    // new one rides a bin at the queue's top priority, where a live goal's bin leads its ties.
    {
      const { getDb } = await import('../server/db/database.ts');
      const vid = (x: unknown) => (x as { verifyItem: { id: string } }).verifyItem.id;
      const rows = await getDb().all<{ id: string; state: string; bin_id: string }>(`SELECT id, state, bin_id FROM work_items WHERE work_type = 'PLAN_VERIFY' AND id IN (?, ?)`, [vid(bad), vid(good)]);
      expect(rows.find((r) => r.id === vid(bad))?.state).toBe('CANCELLED');
      expect(rows.find((r) => r.id === vid(good))?.state).toBe('QUEUED');
      const bin = await getDb().get<{ priority: number }>('SELECT priority FROM bins WHERE id = ?', [rows.find((r) => r.id === vid(good))!.bin_id]);
      expect(bin?.priority).toBe(9);
    }
    // Run 13 (fleet-2): a verdict keyed `claim_id`, or keyed to the claims of a submission since replaced, judged nothing
    // and the gate blocked the research. Each is refused, nothing is recorded, and the real verdict below still lands.
    await expect(svc.verifyResearch({ goalId, needId: q.needId, verifier: REVIEWER, verdicts: [{ claim_id: good.claims[0]!.claimId, supportsClaim: true, scopeMatch: match, note: 'x' } as never], sufficiency: 'INSUFFICIENT' })).rejects.toThrow(/a verdict with no claimId.*nothing was recorded/);
    await expect(svc.verifyResearch({ goalId, needId: q.needId, verifier: REVIEWER, verdicts: [{ claimId: bad.claims[0]!.claimId, supportsClaim: true, scopeMatch: match, note: 'x' }], sufficiency: 'SUFFICIENT' })).rejects.toThrow(new RegExp(`not among them: ${bad.claims[0]!.claimId}`));
    const accepted = await svc.verifyResearch({ goalId, needId: q.needId, verifier: REVIEWER, verdicts: [{ claimId: good.claims[0]!.claimId, supportsClaim: true, scopeMatch: match, scopeBasis: { geography: 'any market', population: 'Independent dental practices', timeframe: 'current', definitions: q.field }, note: 'the directory states it' }], sufficiency: 'SUFFICIENT' });
    expect(accepted.claims[0]!.accepted).toBe(true);
    expect(accepted.answered).not.toBeNull();
    expect(accepted.input.after?.kind).toBe('EVIDENCE');
    expect(accepted.input.after?.value).not.toBe(before?.value ?? null);
    expect(accepted.rerun.completed).toBe(true);
    expect((await svc.openQuestions(goalId)).some((one) => one.needId === q.needId)).toBe(false);
    // Judged, the submission's open verification item is moot (any later verdict is refused as already judged): it is
    // cancelled with the reason rather than left to be leased and released for ever.
    {
      const { getDb } = await import('../server/db/database.ts');
      const row = await getDb().get<{ state: string; cancelled_reason: string | null }>('SELECT state, cancelled_reason FROM work_items WHERE id = ?', [(good as unknown as { verifyItem: { id: string } }).verifyItem.id]);
      expect(row).toMatchObject({ state: 'CANCELLED' });
      expect(row?.cancelled_reason).toMatch(/moot: the research for .* was already judged/);
    }
  }, 180_000);

  it('a planner run longer than the call may wait answers "still reading", keeps going, and the next call gets its recorded reading (production, 2026-11-28)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const before = (await svc.planningState(goalId)).revisions.length;
    const quick = await svc.runBrain({ goalId, actor: AUTHOR, budgetMs: 0 });
    expect(quick.running).toBe(true);
    expect(quick.completed).toBe(false);
    // The same run, not a second one: the next call waits on it and gets the reading it records.
    const later = await svc.runBrain({ goalId, actor: AUTHOR });
    expect(later.completed).toBe(true);
    expect(later.running).toBeUndefined();
    expect((await svc.planningState(goalId)).revisions.length).toBe(before);

    // A read begun before the session's latest contribution cannot have seen it, so it is not joined: the next call
    // gets a reading begun after the contribution (production, 2026-11-28: a reading begun before the session filed its
    // routes was handed back to the next call and weighed none of them).
    const stale = await svc.runBrain({ goalId, actor: AUTHOR, budgetMs: 0 });
    expect(stale.running).toBe(true);
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    const contribution = await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.contribution, summary: 'routes filed', detail: {}, actorRef: 'test' });
    const fresh = await svc.runBrain({ goalId, actor: AUTHOR });
    expect(fresh.completed).toBe(true);
    expect(fresh.at >= contribution.createdAt).toBe(true);
  }, 180_000);

  it('a read begun before research answers were applied is not joined, however long it runs: which evidence a reading weighs never depends on machine speed (rehearsal on loaded CI runners, 2026-12-01)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const plan = await import('../server/services/goals/plan.ts');
    const real = plan.readGoalPlan;
    // The read stands for one that outlives its call budget on a loaded machine: it is held until the test releases it.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const spy = vi.spyOn(plan, 'readGoalPlan').mockImplementationOnce(async (input) => { await held; return real(input); });
    try {
      const slow = await svc.runBrain({ goalId, actor: AUTHOR, budgetMs: 0 });
      expect(slow.running).toBe(true);
      await new Promise((r) => setTimeout(r, 5));
      const applied = new Date().toISOString();
      svc.noteEvidenceApplied(goalId);
      const next = svc.runBrain({ goalId, actor: AUTHOR });
      release();
      const reading = await next;
      expect(reading.completed).toBe(true);
      // Joined, it would be the slow read's reading, begun before the answers; a fresh read begins after them.
      expect(reading.at >= applied).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      release();
      spy.mockRestore();
    }
  }, 180_000);

  it('control 1: a feasible, fully evidenced objective returns a complete plan that is reviewed and published', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    // Fully evidenced (F-05, research-system release 04): research established the route's core links. The session's
    // own route proposal left payer, price, fulfilment and payment as estimates — an EXPLORATORY opening an executable
    // plan may not present as supported.
    const { recordCardFact } = await import('../server/repos/cashCardFacts.ts');
    for (const [field, value] of [['payer', 'Independent dental practices'], ['price', '$750'], ['fulfillment', 'A quoted bookkeeping contractor'], ['timeToFirstCash', '10 days']] as const) {
      await recordCardFact({ projectId: world.projectId, opportunityId: opp, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${opp}`, decidedBy: 'BRAIN' });
    }
    // Claiming every link established where Brain's planner holds the route as a hypothesis is refused until each
    // disagreement states its evidence (the session's sources s1–s3); stated, the plan passes.
    const silent = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [] }, actor: AUTHOR, today: '2026-11-26' });
    expect(silent.problems.map((p) => p.code)).toContain('CHAIN_DISAGREEMENT_UNSTATED');
    const unestablished = (silent.brain.openings.find((o) => o.opportunityId === opp)?.links ?? []).filter((l) => !l.ok);
    expect(unestablished.length).toBeGreaterThan(0);
    const disagreements = unestablished.map((l) => ({ opportunityId: opp, link: l.link, reason: `established by the session's sources s1–s3 (price quote, contractor quote, pilot of 4 paid from 200), which Brain's card does not yet hold` }));
    const r = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [], disagreements }, actor: AUTHOR, today: '2026-11-26' });
    expect(r.brain.completed).toBe(true);
    expect(r.problems).toEqual([]);
    // The structured judgement a grader reads survives the transport.
    expect(r.revision.chain).toEqual([{ opportunityId: opp, missing: [] }]);
    await svc.recordReview({ goalId, revisionId: r.revision.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'recomputed and consistent', findings: [] });
    const f = await svc.finalizePlan({ goalId, revisionId: r.revision.revisionId, actor: AUTHOR });
    expect(f.published).toBe(true);
    // Checked and reviewed is not "meets the goal" (owner, 2026-11-28): the session's own sources and stated
    // disagreements are not Brain's financial acceptance, so it is published as an experiment, never the goal's plan.
    expect(f.published && f.qualifies).toBe(false);
    const state = await svc.planningState(goalId);
    expect(state.satisfiesGoal).toBe(false);
    expect(state.goalStatus).toBe('EXPERIMENT_NOT_QUALIFYING');
    expect(state.qualificationReasons.some((x) => /financial acceptance is|Brain accepted a different plan/.test(x))).toBe(true);
  }, 240_000);

  it('a reviewer’s condition is refused without its record, and once recorded it is answered against the records', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const first = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [] }, actor: AUTHOR, today: '2026-11-26' });
    const disagreements = (first.brain.openings.find((o) => o.opportunityId === opp)?.links ?? []).filter((l) => !l.ok).map((l) => ({ opportunityId: opp, link: l.link, reason: 'established by the session sources s1–s3' }));
    const base = { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [], disagreements };
    const reviewed = await svc.submitRevision({ revision: base, actor: AUTHOR, today: '2026-11-26' });
    const id = reviewed.revision.revisionId;
    await expect(svc.recordReview({ goalId, revisionId: id, reviewer: REVIEWER, verdict: 'REVISE', reasons: 'r', findings: ['volume unclear'], conditions: [{ opportunityId: opp, link: 'MARKET_VOLUME', basis: 'EVIDENCE', field: 'noSuchFact', why: 'the count may be the whole category' }] })).rejects.toThrow(/evidence or a missing prerequisite/);
    await svc.recordReview({ goalId, revisionId: id, reviewer: REVIEWER, verdict: 'REVISE', reasons: 'r', findings: ['volume unclear'], conditions: [{ opportunityId: opp, link: 'MARKET_VOLUME', basis: 'MISSING_PREREQUISITE', field: 'contactSource', why: 'whether the measured contacts came from the same list decides the fresh count' }] });
    const silent = await svc.submitRevision({ revision: { ...base, parentRevisionId: id }, actor: AUTHOR, today: '2026-11-26' });
    expect(silent.problems.map((p) => p.code)).toContain('REVIEW_CONDITION_UNANSWERED');
    const rebutted = await svc.submitRevision({ revision: { ...base, parentRevisionId: id, answers: [{ finding: 'volume unclear', resolution: 'the market count is the opening’s own record', condition: 0, decision: 'REBUTTED', records: ['brain:MARKET_VOLUME'] }] }, actor: AUTHOR, today: '2026-11-26' });
    expect(rebutted.problems.map((p) => p.code)).not.toContain('REVIEW_CONDITION_UNANSWERED');
    const state = await svc.planningState(goalId);
    expect(state.reviews.find((r) => r.revisionId === id)?.conditions).toHaveLength(1);
  }, 240_000);

  it('a clean revision is dealt for review through the work queue, and only a non-author lease holder may review it', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { claimWork } = await import('../server/repos/workQueue.ts');
    const fleet = await createWorker({ name: `fleet-${Date.now()}`, displayName: 'Fleet', createdByType: 'HUMAN', createdById: world.userId } as never);
    const first = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [] }, actor: AUTHOR, today: '2026-11-26' });
    const disagreements = (first.brain.openings.find((o) => o.opportunityId === opp)?.links ?? []).filter((l) => !l.ok).map((l) => ({ opportunityId: opp, link: l.link, reason: 'established by the session sources s1–s3' }));
    const clean = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [], disagreements }, actor: AUTHOR, today: '2026-11-26' });
    expect(clean.problems).toEqual([]);
    expect(clean.reviewItem?.created).toBe(true);
    // One item per revision, however often it is asked for; a revision with problems is not dealt at all.
    expect((await svc.requestReview(goalId, clean.revision)).created).toBe(false);
    expect(first.problems.length > 0 ? first.reviewItem : null).toBeNull();
    const id = clean.revision.revisionId;
    expect(await svc.leasedReviewFor(fleet.id, id)).toBe(false);
    // The queue deals the oldest waiting review first (earlier tests left clean revisions of their own); take this one's.
    const batch = await claimWork({ workerId: fleet.id, limit: 10, scopes: [{ projectId: world.projectId, scopes: ['project:read', 'queue:claim', 'queue:complete'] }], workTypes: [svc.PLAN_REVIEW_WORK] });
    expect(batch.every((one) => one.workType === svc.PLAN_REVIEW_WORK)).toBe(true);
    expect(batch.some((one) => one.payload['revisionId'] === id)).toBe(true);
    expect(await svc.leasedReviewFor(fleet.id, id)).toBe(true);
    expect(await svc.leasedReviewFor(fleet.id, 'rev_other')).toBe(false);
    expect(await svc.reviewRecordedBy(goalId, id, fleet.id)).toBe(false);
    await svc.recordReview({ goalId, revisionId: id, reviewer: { kind: 'MODEL', id: `${fleet.id}/fleet-worker`, model: 'm' }, verdict: 'PASS', reasons: 'recomputed', findings: [] });
    expect(await svc.reviewRecordedBy(goalId, id, fleet.id)).toBe(true);
  }, 240_000);

  it('the review is carried by a one-item bin naming its goal, never handed to the author, and complete only once the review is recorded (production, 2026-11-27: routines are handed bins only)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { claimWork, completeWork, getWorkItem } = await import('../server/repos/workQueue.ts');
    const { getBin } = await import('../server/repos/bins.ts');
    const { decideBinRouting } = await import('../server/services/bins/routing.ts');
    const { evaluateContract } = await import('../server/services/bins/contracts.ts');
    const fleet = await createWorker({ name: `bin-fleet-${Date.now()}`, displayName: 'Fleet', createdByType: 'HUMAN', createdById: world.userId } as never);
    const first = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [], answers: [{ finding: 'bin test', resolution: 'resubmitted' }] }, actor: AUTHOR, today: '2026-11-26' });
    const disagreements = (first.brain.openings.find((o) => o.opportunityId === opp)?.links ?? []).filter((l) => !l.ok).map((l) => ({ opportunityId: opp, link: l.link, reason: 'established by the session sources s1–s3' }));
    const clean = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [], disagreements, answers: [{ finding: 'bin test', resolution: 'resubmitted' }] }, actor: AUTHOR, today: '2026-11-26' });
    expect(clean.problems).toEqual([]);
    const item = (await getWorkItem(clean.reviewItem!.id))!;
    expect(item.binId).toBeTruthy();
    const bin = (await getBin(item.binId!))!;
    expect(bin).toMatchObject({ completionContract: 'PLAN_REVIEW_V1', goalId, state: 'READY', projectId: world.projectId });
    expect(bin.manifest.independentOf).toEqual([AUTHOR.id]);
    const principal = (id: string) => ({ type: 'WORKER', id, memberships: [{ active: true, projectId: world.projectId, scopes: ['project:read', 'queue:claim', 'queue:complete', 'research:write'] }] }) as never;
    const routing = { workerId: 'w', families: ['RESEARCH', 'GENERAL'], repositories: [], capabilities: [], reason: 'test', explicit: false } as never;
    expect(decideBinRouting({ bin, principal: principal(AUTHOR.id), routing })).toMatchObject({ ok: false, refusal: 'NOT_INDEPENDENT' });
    expect(decideBinRouting({ bin, principal: principal(fleet.id), routing })).toMatchObject({ ok: true, family: 'RESEARCH' });
    expect((await evaluateContract(bin)).disposition).toBe('RETRY');
    // Drained inside the bin, as a routine does: the bin's one item, its review recorded, then the item and the bin complete.
    const [held] = await claimWork({ workerId: fleet.id, limit: 1, scopes: [{ projectId: world.projectId, scopes: ['project:read', 'queue:claim', 'queue:complete'] }], bin: { id: bin.id, orchestrationId: null } });
    expect(held?.workItemId).toBe(item.id);
    await svc.recordReview({ goalId, revisionId: clean.revision.revisionId, reviewer: { kind: 'MODEL', id: `${fleet.id}/routine`, model: 'm' }, verdict: 'PASS', reasons: 'recomputed', findings: [] });
    expect((await completeWork({ workItemId: held!.workItemId, workerId: fleet.id, leaseId: held!.leaseId, leaseGeneration: held!.leaseGeneration })).ok).toBe(true);
    expect((await evaluateContract((await getBin(bin.id))!)).satisfied).toBe(true);
  }, 240_000);

  it('a research verification is never leased to its researcher, so it is not leased and released for ever, and an independent worker leases, verifies and completes it (production, 2026-11-30: wki_b10ac421… QUEUED 7–11 h at lease generation 4, attempt 0)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { claimWork, completeWork, getWorkItem } = await import('../server/repos/workQueue.ts');
    const { getBin } = await import('../server/repos/bins.ts');
    const { evaluateContract } = await import('../server/services/bins/contracts.ts');
    const { auditAdmission } = await import('../server/services/research/auditAdmission.ts');
    // The researcher is the shared connector principal many app sessions sign in as; the verifier is a fleet worker.
    const shared = await createWorker({ name: `shared-connector-${Date.now()}`, displayName: 'Connector', createdByType: 'HUMAN', createdById: world.userId } as never);
    const fleet = await createWorker({ name: `verify-fleet-${Date.now()}`, displayName: 'Fleet', createdByType: 'HUMAN', createdById: world.userId } as never);
    const open = await svc.openQuestions(goalId);
    // A settled price can expose delivery cost next. A buyer-price claim would poison that cost field for later tests.
    const q = open.find((one) => one.opportunityId === opp && one.field === 'directCosts') ??
      open.find((one) => one.opportunityId === opp) ?? open[0]!;
    const statement = researchFixtureAnswer(q.field, q.opportunityId === opp ? undefined : 'Orthodontists');
    const sub = await svc.answerResearch({ goalId, needId: q.needId, actor: { kind: 'APP_SESSION', id: `${shared.id}/app-session-1`, model: 'm' }, method: 'search', claims: [{ claim: statement, sourceUrl: 'https://example.test/dental/price-survey', sourceTitle: 'Price survey', sourcePublisher: 'Dental Business Review', sourceDate: '2026-10-01', evidenceExcerpt: statement, evidenceLocator: 'Table 2', primarySource: true }] });
    const itemId = (sub as unknown as { verifyItem: { id: string } }).verifyItem.id;
    const item = (await getWorkItem(itemId))!;
    expect(item.payload['researcherPrincipal']).toBe(shared.id);
    const scopes = [{ projectId: world.projectId, scopes: ['project:read', 'queue:claim', 'queue:complete'] as never[] }];
    const inBin = { id: item.binId!, orchestrationId: null };

    // The loop: every app session behind the shared principal asked the queue and was handed the item, could not verify
    // it, released it (attempt refunded) — for ever. Now each is refused before any lease, with the reason.
    for (const session of ['cred_app_1', 'cred_app_2', 'cred_app_3', 'cred_app_4']) {
      const reasons: string[] = [];
      const got = await claimWork({ admit: auditAdmission({ workerId: shared.id, routineId: null, accountId: null, sessionRef: session }), onSkip: (_i, r) => reasons.push(r), workerId: shared.id, credentialId: session, scopes, workTypes: [svc.PLAN_VERIFY_WORK], bin: inBin, limit: 1 });
      expect(got).toHaveLength(0);
      expect(reasons.join(' ')).toMatch(/^NOT_INDEPENDENT: this worker researched the answer/);
    }
    const untouched = (await getWorkItem(itemId))!;
    expect(untouched).toMatchObject({ state: 'QUEUED', attemptCount: 0, leaseGeneration: 0, workerId: null });
    expect(await svc.leasedVerificationFor(shared.id, q.needId)).toBe(false);

    // An independent principal leases it, verifies, and completes it; the bin is then satisfied.
    const [held] = await claimWork({ admit: auditAdmission({ workerId: fleet.id, routineId: null, accountId: null, sessionRef: 'cred_fleet' }), workerId: fleet.id, credentialId: 'cred_fleet', scopes, bin: inBin, limit: 1 });
    expect(held?.workItemId).toBe(itemId);
    expect(await svc.leasedVerificationFor(fleet.id, q.needId)).toBe(true);
    const match = { geography: 'MATCH', timeframe: 'MATCH', population: 'MATCH', definitions: 'MATCH' };
    const confirmed = await svc.verifyResearch({ goalId, needId: q.needId, verifier: { kind: 'APP_SESSION', id: `${fleet.id}/routine`, model: 'm' }, verdicts: [{ claimId: sub.claims[0]!.claimId, supportsClaim: true, scopeMatch: match, note: 'the survey states it' }], sufficiency: 'SUFFICIENT' });
    expect(confirmed.claims[0]!.accepted).toBe(true);
    expect(confirmed.input.field).toBe(q.field);
    expect(await svc.verificationRecordedBy(goalId, q.needId, fleet.id)).toBe(true);
    expect((await getWorkItem(itemId))?.state).toBe('LEASED');
    expect((await completeWork({ workItemId: held!.workItemId, workerId: fleet.id, leaseId: held!.leaseId, leaseGeneration: held!.leaseGeneration })).ok).toBe(true);
    expect((await getWorkItem(itemId))?.state).toBe('SUCCEEDED');
    expect((await evaluateContract((await getBin(item.binId!))!)).satisfied).toBe(true);
  }, 240_000);

  it('a verifier reads its one question with every submitted claim uncut, however large the full context is (production, 2026-12-01: "planning_context cuts questions to 17 … none of its four claims can be read")', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { PLANNING_TOOLS } = await import('../server/mcp/planningTools.ts');
    const tool = PLANNING_TOOLS.find((t) => t.name === 'brain_planning_context')!;
    const principal = { type: 'WORKER', id: 'wkr_verifier_ctx', memberships: [{ active: true, projectId: world.projectId, scopes: ['project:read'] }] } as never;
    const open = await svc.openQuestions(goalId);
    const withClaims = open.find((q) => q.submitted.length > 0) ?? open[0]!;
    const out = (await tool.run({ goal_id: goalId, need_id: withClaims.needId }, { principal } as never)) as unknown as { value: { needId: string; question: { needId: string; submitted: { claimId: string; sourceUrl: string; evidenceExcerpt: string }[] } | null; compacted?: unknown } };
    expect(out.value.needId).toBe(withClaims.needId);
    expect(out.value.question?.needId).toBe(withClaims.needId);
    expect(out.value.question?.submitted.map((c) => c.claimId)).toEqual(withClaims.submitted.map((c) => c.claimId));
    expect(out.value.compacted).toBeUndefined();
    // And the verification item tells the verifier to read it this way.
    expect((await import('../server/services/planning/sessionPlanning.ts')).PLAN_VERIFY_WORK).toBe('PLAN_VERIFY');
  }, 240_000);

  it('a planning session reads sources for an open question through the saved-source toolkit, with the authority its research needs and nothing wider (production, 2026-12-01: no work item, so brain_fetch_source was closed to planning research)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { findTool } = await import('../server/mcp/tools.ts');
    const tool = findTool('brain_fetch_source')!;
    const open = await svc.openQuestions(goalId);
    expect(open.length).toBeGreaterThan(0);
    const operator = { type: 'HUMAN', id: 'usr_operator_fetch', isBrainAdmin: true, memberships: [] } as never;
    const out = (await tool.run({ goal_id: goalId, need_id: open[0]!.needId, url: 'https://brain-fetch-source-test.invalid/' }, { principal: operator, requestId: 'r' } as never)) as unknown as { projectId: string; value: { source: { readable: boolean; reason: string } } };
    expect(out.projectId).toBe(world.projectId);
    expect(out.value.source).toMatchObject({ readable: false, reason: 'DNS_FAILED' });
    // A question that is not open on this goal, and a reader without planning write, both read as not found.
    await expect(tool.run({ goal_id: goalId, need_id: 'cnd_not_a_question', url: 'https://brain-fetch-source-test.invalid/' }, { principal: operator, requestId: 'r' } as never)).rejects.toThrow();
    const reader = { type: 'WORKER', id: 'wkr_reader_only', memberships: [{ active: true, projectId: world.projectId, scopes: ['project:read'] }] } as never;
    await expect(tool.run({ goal_id: goalId, need_id: open[0]!.needId, url: 'https://brain-fetch-source-test.invalid/' }, { principal: reader, requestId: 'r' } as never)).rejects.toThrow();
  }, 240_000);

  it('a verification whose bin used every attempt is moved to a fresh bin with the same independence, at most three times, keeping the old bin (production, 2026-12-01: six PLAN_VERIFY items stranded under NEEDS_HUMAN bins)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { getWorkItem } = await import('../server/repos/workQueue.ts');
    const { getBin } = await import('../server/repos/bins.ts');
    const { getDb } = await import('../server/db/database.ts');
    const researcher = await createWorker({ name: `stranded-researcher-${Date.now()}`, displayName: 'Researcher', createdByType: 'HUMAN', createdById: world.userId } as never);
    const open = await svc.openQuestions(goalId);
    const q = open.find((one) => one.opportunityId === opp) ?? open[0]!;
    const statement = 'Independent dental practices pay $790 for a year-end bookkeeping clean-up.';
    const sub = await svc.answerResearch({ goalId, needId: q.needId, actor: { kind: 'APP_SESSION', id: `${researcher.id}/app-session-9`, model: 'm' }, method: 'search', claims: [{ claim: statement, sourceUrl: 'https://example.test/dental/price-survey-2', sourceTitle: 'Price survey', sourcePublisher: 'Dental Business Review', sourceDate: '2026-10-01', evidenceExcerpt: statement, evidenceLocator: 'Table 3', primarySource: true }] });
    const itemId = (sub as unknown as { verifyItem: { id: string } }).verifyItem.id;
    const strand = async () => {
      const binId = (await getWorkItem(itemId))!.binId!;
      await getDb().run(`UPDATE bins SET state = 'NEEDS_HUMAN', attempt_count = max_attempts WHERE id = ?`, [binId]);
      return binId;
    };

    const first = await strand();
    expect(await svc.reissueStrandedJudges(goalId, world.projectId)).toEqual([itemId]);
    const after = (await getWorkItem(itemId))!;
    expect(after.state).toBe('QUEUED');
    expect(after.binId).not.toBe(first);
    const fresh = (await getBin(after.binId!))!;
    expect(fresh.state).toBe('READY');
    expect(fresh.manifest.independentOf).toEqual([researcher.id]);
    expect((await getBin(first))!.state).toBe('NEEDS_HUMAN');

    await strand();
    expect(await svc.reissueStrandedJudges(goalId, world.projectId)).toEqual([itemId]);
    await strand();
    expect(await svc.reissueStrandedJudges(goalId, world.projectId)).toEqual([itemId]);
    // The cap: a fourth stranding is left for a person rather than looping.
    const last = await strand();
    expect(await svc.reissueStrandedJudges(goalId, world.projectId)).toEqual([]);
    expect((await getWorkItem(itemId))!.binId).toBe(last);
    expect(svc.MAX_JUDGE_REISSUES).toBe(3);
  }, 240_000);

  it('a verification whose research is already judged is cancelled with the reason on the planning pass, never re-issued, and an unjudged one is left (production, 2026-12-01: three fresh bins each spent on "the research is already judged; verify is refused")', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { getWorkItem } = await import('../server/repos/workQueue.ts');
    const { getDb } = await import('../server/db/database.ts');
    const researcher = await createWorker({ name: `judged-researcher-${Date.now()}`, displayName: 'Researcher', createdByType: 'HUMAN', createdById: world.userId } as never);
    const open = await svc.openQuestions(goalId);
    const q = open.find((one) => one.opportunityId === opp) ?? open[0]!;
    const submit = async (n: number) => {
      const statement = `Independent dental practices pay $${800 + n} for a year-end bookkeeping clean-up.`;
      const sub = await svc.answerResearch({ goalId, needId: q.needId, actor: { kind: 'APP_SESSION', id: `${researcher.id}/app-session-${n}`, model: 'm' }, method: 'search', claims: [{ claim: statement, sourceUrl: `https://example.test/dental/judged-${n}`, sourceTitle: 'Price survey', sourcePublisher: 'Dental Business Review', sourceDate: '2026-10-01', evidenceExcerpt: statement, evidenceLocator: 'Table 4', primarySource: true }] });
      return (sub as unknown as { verifyItem: { id: string } }).verifyItem.id;
    };
    const live = await submit(1);
    expect(await svc.closeJudgedVerifications(goalId, world.projectId)).not.toContain(live);
    expect((await getWorkItem(live))!.state).toBe('QUEUED');

    // The question's latest submission is judged elsewhere, and the item's bin is spent: it is closed, not moved.
    const judgedId = live;
    const claimId = ((await getWorkItem(judgedId))!.payload['claimIds'] as string[])[0]!;
    const fragmentId = (await getDb().get<{ fragment_id: string }>(`SELECT fragment_id FROM research_claims WHERE id = ?`, [claimId]))!.fragment_id;
    await getDb().run(`UPDATE research_fragments SET status = 'ACCEPTED' WHERE id = ?`, [fragmentId]);
    const binId = (await getWorkItem(judgedId))!.binId!;
    await getDb().run(`UPDATE bins SET state = 'NEEDS_HUMAN', attempt_count = max_attempts WHERE id = ?`, [binId]);
    expect(await svc.closeJudgedVerifications(goalId, world.projectId)).toContain(judgedId);
    expect((await getWorkItem(judgedId))!.state).toBe('CANCELLED');
    expect(await svc.reissueStrandedJudges(goalId, world.projectId)).not.toContain(judgedId);
    expect((await getWorkItem(judgedId))!.binId).toBe(binId);

    // An item holding an earlier submission's claims that the submission-time supersede missed (its attempt counted
    // inside a bounded event window), while the question's latest submission is judged: verifyResearch reads only the
    // latest, so it is cancelled even though its own claims' fragment is not judged.
    const older = await submit(2);
    await getDb().run(`UPDATE work_items SET payload = ? WHERE id = ?`, [JSON.stringify({ ...(await getWorkItem(older))!.payload, attempt: 999 }), older]);
    const newer = await submit(3);
    expect(await svc.closeJudgedVerifications(goalId, world.projectId)).not.toContain(older);
    const newerClaim = ((await getWorkItem(newer))!.payload['claimIds'] as string[])[0]!;
    const newerFragment = (await getDb().get<{ fragment_id: string }>(`SELECT fragment_id FROM research_claims WHERE id = ?`, [newerClaim]))!.fragment_id;
    await getDb().run(`UPDATE research_fragments SET status = 'ACCEPTED' WHERE id = ?`, [newerFragment]);
    expect(await svc.closeJudgedVerifications(goalId, world.projectId)).toContain(older);
    expect((await getWorkItem(older))!.state).toBe('CANCELLED');

    // The goal tick runs the same sweep on its own while the continuation is deferred under database pressure, for
    // every goal with a queued judge item, at most once per JUDGE_SWEEP_MS.
    const tick = await submit(4);
    const tickClaim = ((await getWorkItem(tick))!.payload['claimIds'] as string[])[0]!;
    const tickFragment = (await getDb().get<{ fragment_id: string }>(`SELECT fragment_id FROM research_claims WHERE id = ?`, [tickClaim]))!.fragment_id;
    await getDb().run(`UPDATE research_fragments SET status = 'BLOCKED' WHERE id = ?`, [tickFragment]);
    const at = new Date(Date.now() + 60 * 60_000);
    expect((await svc.sweepPlanningJudges(at)).cancelled).toContain(tick);
    expect((await getWorkItem(tick))!.state).toBe('CANCELLED');
    expect(await svc.sweepPlanningJudges(new Date(at.getTime() + 1000))).toEqual({ cancelled: [], reissued: [] });
  }, 240_000);

  it('a published plan goes stale when the owner’s objective or a weighed opening’s record changes after publication, and is current again when they are restored (acceptance run 2026-11-27)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { getWorkstream, updateWorkstream } = await import('../server/repos/register.ts');
    const { cardFactsFor, recordCardFact } = await import('../server/repos/cashCardFacts.ts');
    const first = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [] }, actor: AUTHOR, today: '2026-11-26' });
    const disagreements = (first.brain.openings.find((o) => o.opportunityId === opp)?.links ?? []).filter((l) => !l.ok).map((l) => ({ opportunityId: opp, link: l.link, reason: 'established by the session sources s1–s3' }));
    const clean = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [], disagreements }, actor: AUTHOR, today: '2026-11-26' });
    expect(clean.problems).toEqual([]);
    await svc.recordReview({ goalId, revisionId: clean.revision.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'recomputed', findings: [] });
    expect((await svc.finalizePlan({ goalId, revisionId: clean.revision.revisionId, actor: AUTHOR })).published).toBe(true);
    const fresh = await svc.planningState(goalId);
    expect(fresh.final?.revisionId).toBe(clean.revision.revisionId);
    expect(fresh.staleBecause).toEqual([]);
    // Research refining an opening the plan excluded is not a change to the plan (production 2026-11-30: two reviewed
    // starter-plan revisions were refused because background research kept adding facts to excluded openings).
    const otherFact = (await cardFactsFor(otherOpp))[0];
    if (otherFact) await recordCardFact({ projectId: world.projectId, opportunityId: otherOpp, field: otherFact.field, kind: otherFact.kind, value: `${otherFact.value} (refined by later research)`, decidedBy: 'BRAIN' });
    else await recordCardFact({ projectId: world.projectId, opportunityId: otherOpp, field: 'notes', kind: 'RECOMMENDATION', value: 'refined by later research', decidedBy: 'BRAIN' });
    expect((await svc.planningState(goalId)).staleBecause).toEqual([]);
    // A plan published on a basis recorded before it was narrowed still fingerprints the excluded opening (and quant
    // evidence its check never forecast from); neither is read as a change to the plan (production 2026-11-30,
    // rev_0bf28cd9d414_853351).
    const { recordWorkstreamEvent, workstreamEventsOfKind } = await import('../server/repos/register.ts');
    const [published] = await workstreamEventsOfKind(goalId, svc.PLANNING_EVENTS.final, '1970-01-01', 1);
    const legacy = published!.detail as { basis: { openings: Record<string, string>; quantProjectId?: string; quantEvidence?: string } };
    await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.final, summary: 'legacy basis', actorRef: 'test', detail: { ...legacy, basis: { ...legacy.basis, openings: { ...legacy.basis.openings, [otherOpp]: 'recorded-before-narrowing' }, quantProjectId: world.projectId, quantEvidence: 'recorded-before-narrowing' } } });
    const legacyState = await svc.planningState(goalId);
    expect(legacyState.staleBecause).toEqual([]);
    expect(legacyState.final?.revisionId).toBe(clean.revision.revisionId);
    // The owner's words change outside the session (narrowed to one industry): the plan is history, and the state says why.
    const intent = (await getWorkstream(goalId))!.intent;
    await updateWorkstream(goalId, { intent: `${intent} Only in a single industry the owner names.` });
    const narrowed = await svc.planningState(goalId);
    expect(narrowed.final).toBeNull();
    expect(narrowed.staleFinal?.revisionId).toBe(clean.revision.revisionId);
    expect(narrowed.staleBecause.join(' ')).toMatch(/objective changed/);
    await updateWorkstream(goalId, { intent });
    expect((await svc.planningState(goalId)).final?.revisionId).toBe(clean.revision.revisionId);
    // New evidence on an opening the plan weighed (a contradicting price) makes it stale the same way.
    const fact = (await cardFactsFor(opp))[0]!;
    await recordCardFact({ projectId: world.projectId, opportunityId: opp, field: fact.field, kind: fact.kind, value: `${fact.value} (contradicted by a later quote)`, decidedBy: 'BRAIN' });
    const contradicted = await svc.planningState(goalId);
    expect(contradicted.final).toBeNull();
    expect(contradicted.staleBecause.join(' ')).toMatch(new RegExp(`opening ${opp}`));
    await recordCardFact({ projectId: world.projectId, opportunityId: opp, field: fact.field, kind: fact.kind, value: fact.value, decidedBy: 'BRAIN' });
    expect((await svc.planningState(goalId)).final?.revisionId).toBe(clean.revision.revisionId);

    // Controlled ledger receipt on this suite's temporary database, not a real
    // withdrawal. No card, agreement, contract or goal record changes.
    const { recordMoney } = await import('../server/repos/cashLedger.ts');
    const { getDb } = await import('../server/db/database.ts');
    const withdrawal = { projectId: world.projectId, currency: 'USD', kind: 'CAPITAL_OUT' as const, amountCents: 1234,
      idempotencyKey: `test:cash-basis:${goalId}`, recordedBy: 'test', verifiedReference: 'controlled-fixture-withdrawal' };
    const receipt = await recordMoney(withdrawal);
    expect(receipt.ok).toBe(true);
    try {
      expect((await recordMoney(withdrawal)).replayed).toBe(true);
      const cashChanged = await svc.planningState(goalId);
      expect(cashChanged.final).toBeNull();
      expect(cashChanged.staleFinal?.revisionId).toBe(clean.revision.revisionId);
      expect(cashChanged.staleBecause.join(' ')).toMatch(/actual project cash/);
      const blocked = await svc.finalizePlan({ goalId, revisionId: clean.revision.revisionId, actor: AUTHOR });
      expect(blocked.published).toBe(false);
      if (!blocked.published) expect(blocked.blockers.join(' ')).toMatch(/actual project cash/);
    } finally {
      // Fixture teardown only: the other cases share this copied test DB.
      // The production ledger has no update/delete API.
      await getDb().run('DELETE FROM cash_money_entries WHERE project_id = ? AND idempotency_key = ?', [world.projectId, withdrawal.idempotencyKey]);
    }
  }, 240_000);

  it('a new quote before publication invalidates the earlier check instead of being blessed at finalize', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { cardFactsFor, recordCardFact } = await import('../server/repos/cashCardFacts.ts');
    const base = revision(goalId, digest, opp);
    const first = await svc.submitRevision({ revision: base, actor: AUTHOR, today: '2026-11-26' });
    const disagreements = (first.brain.openings.find((o) => o.opportunityId === opp)?.links ?? []).filter((l) => !l.ok).map((l) => ({ opportunityId: opp, link: l.link, reason: 'established by the session sources s1–s3' }));
    const clean = await svc.submitRevision({ revision: { ...base, disagreements }, actor: AUTHOR, today: '2026-11-26' });
    expect(clean.problems).toEqual([]);
    await svc.recordReview({ goalId, revisionId: clean.revision.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'checked old quote', findings: [] });
    const old = (await cardFactsFor(opp))[0]!;
    await recordCardFact({ projectId: world.projectId, opportunityId: opp, field: old.field, kind: old.kind, value: `${old.value} revised quote`, decidedBy: 'BRAIN' });
    try {
      const final = await svc.finalizePlan({ goalId, revisionId: clean.revision.revisionId, actor: AUTHOR });
      expect(final.published).toBe(false);
      if (!final.published) expect(final.blockers.join(' ')).toMatch(/record of opening/);
    } finally {
      await recordCardFact({ projectId: world.projectId, opportunityId: opp, field: old.field, kind: old.kind, value: old.value, decidedBy: 'BRAIN' });
    }
  }, 240_000);

  it('one reviewer cannot erase another reviewer’s outstanding objection with a PASS', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const current = (await svc.planningState(goalId)).current!;
    const skeptic: PlanExecutor = { kind: 'MODEL', id: 'second-reviewer/session-one', model: 'm' };
    await svc.recordReview({ goalId, revisionId: current.revisionId, reviewer: skeptic, verdict: 'REVISE', reasons: 'delivery acceptance is not established', findings: ['delivery'] });
    await svc.recordReview({ goalId, revisionId: current.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'math is consistent', findings: [] });
    const held = await svc.finalizePlan({ goalId, revisionId: current.revisionId, actor: AUTHOR });
    expect(held.published).toBe(false);
    if (!held.published) expect(held.blockers.join(' ')).toMatch(/unresolved independent review by second-reviewer/);
    expect((await svc.sessionReviewFor(goalId)).review?.verdict).toBe('REVISE');
    // Only that principal's later review clears its own objection (session aliases do not count twice).
    await svc.recordReview({ goalId, revisionId: current.revisionId, reviewer: { ...skeptic, id: 'second-reviewer/session-two' }, verdict: 'PASS', reasons: 'verified delivery evidence', findings: [] });
    expect((await svc.finalizePlan({ goalId, revisionId: current.revisionId, actor: AUTHOR })).published).toBe(true);
    // Later dissent also makes an already published plan stale for readiness readers.
    await svc.recordReview({ goalId, revisionId: current.revisionId, reviewer: skeptic, verdict: 'REVISE', reasons: 'new delivery evidence contradicts it', findings: [] });
    expect((await svc.planningState(goalId)).final).toBeNull();
    await svc.recordReview({ goalId, revisionId: current.revisionId, reviewer: skeptic, verdict: 'PASS', reasons: 'contradiction resolved against records', findings: [] });
  }, 240_000);

  it('a child revision must answer both reviewers, rather than only the last reviewer’s conditions', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const current = (await svc.planningState(goalId)).current!;
    for (const [reviewer, field] of [[REVIEWER, 'contactSource'], [{ kind: 'MODEL', id: 'delivery-reviewer', model: 'm' }, 'deliveryAcceptance']] as const) {
      await svc.recordReview({ goalId, revisionId: current.revisionId, reviewer, verdict: 'REVISE', reasons: `${field} is missing`, findings: [field], conditions: [{ opportunityId: opp, link: 'MARKET_VOLUME', basis: 'MISSING_PREREQUISITE', field, why: field }] });
    }
    const child = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), parentRevisionId: current.revisionId }, actor: AUTHOR, today: '2026-11-26' });
    const unanswered = child.problems.filter((p) => p.code === 'REVIEW_CONDITION_UNANSWERED');
    expect(unanswered).toHaveLength(2);
    expect(unanswered.map((p) => p.detail).join(' ')).toMatch(/contactSource/);
    expect(unanswered.map((p) => p.detail).join(' ')).toMatch(/deliveryAcceptance/);
  }, 240_000);

  it('an opening Brain’s planner excluded is still the goal’s opening, so a disputed exclusion can be built on (run 8, ah-06)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.brain, summary: 'run with an exclusion', detail: { summary: { openings: [], excluded: [{ opportunityId: 'cop_excluded_example', title: 'Ice rink workbook', reason: 'not a sale' }], integrity: [], at: new Date().toISOString() } }, actorRef: 'test' });
    expect(await svc.admittedIds(goalId)).toContain('cop_excluded_example');
    // Leave the goal's latest planner run a real one for the tests after this.
    await svc.runBrain({ goalId, actor: AUTHOR });
  }, 240_000);

  it('an integrity finding about an opening the plan does not use does not refuse it; one about a used opening, or none named, still does (run 8, ai-02)', async () => {
    const { integrityFor } = await import('../server/services/planning/sessionPlanning.ts');
    const run = {
      openings: [{ opportunityId: 'o_label', title: 'Craft-distillery spirits label design, subcontracted to a studio' }, { opportunityId: 'o_web', title: 'Distillery website rebuild' }],
      excluded: [],
      integrity: [
        { rule: 'NO_FAVOURABLE_UNKNOWN', detail: '"Craft-distillery spirits label design, subcontracted to a s…" costs at least 1208 a deal as modelled, not established, more than the 500 the goal may spend in all' },
        { rule: 'PROBABILITY_UNSUPPORTED', detail: 'the reading certifies a probability with no measured record' },
      ],
    } as never;
    expect((integrityFor(run, ['o_web'])).map((v) => v.rule)).toEqual(['PROBABILITY_UNSUPPORTED']);
    expect((integrityFor(run, ['o_label'])).map((v) => v.rule)).toEqual(['NO_FAVOURABLE_UNKNOWN', 'PROBABILITY_UNSUPPORTED']);
  });

  it('a reviewer that dies loses its review: the lapsed lease grants nothing, and the queue deals the review to another member', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const { claimWork } = await import('../server/repos/workQueue.ts');
    const mk = (n: string) => createWorker({ name: `${n}-${Date.now()}`, displayName: n, createdByType: 'HUMAN', createdById: world.userId } as never);
    const [dead, alive] = [await mk('dead'), await mk('alive')];
    const first = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [] }, actor: AUTHOR, today: '2026-11-26' });
    const disagreements = (first.brain.openings.find((o) => o.opportunityId === opp)?.links ?? []).filter((l) => !l.ok).map((l) => ({ opportunityId: opp, link: l.link, reason: 'established by the session sources s1–s3' }));
    const clean = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), chain: [{ opportunityId: opp, missing: [] }], resolves: [], disagreements }, actor: AUTHOR, today: '2026-11-26' });
    expect(clean.problems).toEqual([]);
    const id = clean.revision.revisionId;
    const scopes = [{ projectId: world.projectId, scopes: ['project:read', 'queue:claim', 'queue:complete'] as ('project:read' | 'queue:claim' | 'queue:complete')[] }];
    // Drain every waiting review to the dying member on the shortest lease the queue grants.
    const held = await claimWork({ workerId: dead.id, limit: 25, leaseMs: 5_000, scopes, workTypes: [svc.PLAN_REVIEW_WORK] });
    expect(held.some((one) => one.payload['revisionId'] === id)).toBe(true);
    expect(await svc.leasedReviewFor(dead.id, id)).toBe(true);
    // Nothing else is dealt while the lease is live: no second owner (§19).
    expect((await claimWork({ workerId: alive.id, limit: 25, scopes, workTypes: [svc.PLAN_REVIEW_WORK] })).some((one) => one.payload['revisionId'] === id)).toBe(false);
    await new Promise((r) => setTimeout(r, 5_500));
    // The lapsed lease is no authority to review, and the review is dealt again to a live member.
    expect(await svc.leasedReviewFor(dead.id, id)).toBe(false);
    const again = await claimWork({ workerId: alive.id, limit: 25, scopes, workTypes: [svc.PLAN_REVIEW_WORK] });
    expect(again.some((one) => one.payload['revisionId'] === id)).toBe(true);
    expect(await svc.leasedReviewFor(alive.id, id)).toBe(true);
    expect(await svc.leasedReviewFor(dead.id, id)).toBe(false);
  }, 240_000);

  it('control 2: missing supplier or demand evidence stays unknown and caps the stance at CONDITIONAL', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const unknown = { name: 'buyer conversion per 100 emails', status: 'UNKNOWN' as const, value: null, unit: 'orders', sources: [], needs: 'a 200-email live test' };
    const base = revision(goalId, digest, opp);
    const exec = await svc.submitRevision({ revision: { ...base, quantities: [base.quantities[0]!, base.quantities[1]!, unknown] }, actor: AUTHOR, today: '2026-11-26' });
    expect(exec.problems.map((p) => p.code)).toContain('UNKNOWN_IN_EXECUTABLE');
    const filled = await svc.submitRevision({ revision: { ...base, stance: 'CONDITIONAL', quantities: [{ ...unknown, value: 0.02 }] }, actor: AUTHOR, today: '2026-11-26' });
    expect(filled.problems.map((p) => p.code)).toContain('UNKNOWN_FILLED');
    // A conditional plan names the decisive unknown its test measures (validation.decides, acceptance run 2026-11-27).
    const undecided = await svc.submitRevision({ revision: { ...base, stance: 'CONDITIONAL', quantities: [base.quantities[0]!, base.quantities[1]!, unknown] }, actor: AUTHOR, today: '2026-11-26' });
    expect(undecided.problems.map((p) => p.code)).toEqual(['CONDITIONAL_DECISIVE_UNNAMED']);
    const brainLinks = (undecided.brain.openings.find((o) => o.opportunityId === opp)?.links ?? []);
    const disagreements = brainLinks.filter((l) => !l.ok && l.link !== 'CONVERSION').map((l) => ({ opportunityId: opp, link: l.link, reason: 'established by the session sources s1–s2' }))
      .concat(brainLinks.some((l) => l.link === 'CONVERSION' && l.ok) ? [{ opportunityId: opp, link: 'CONVERSION', reason: 'the 200-email rate is untested for this list' }] : []);
    const cond = await svc.submitRevision({ revision: { ...base, stance: 'CONDITIONAL', quantities: [base.quantities[0]!, base.quantities[1]!, unknown], chain: [{ opportunityId: opp, missing: ['CONVERSION'] }], members: [{ opportunityId: opp, deals: 4, price: 750, directCost: 100, capital: 0, settlesDay: 7 }], resolves: ['CONVERSION'], disagreements, validation: { ...base.validation!, decides: ['CONVERSION'], threshold: { paid: 2, of: 200, reach: 400 } } }, actor: AUTHOR, today: '2026-11-26' });
    expect(cond.problems).toEqual([]);
  }, 120_000);

  it('owner requirement 2026-11-28: a checked and independently reviewed experiment is published but refused as satisfying the goal while its financial probability is unknown', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const base = revision(goalId, digest, opp);
    const unknown = { name: 'buyer conversion per 100 emails', status: 'UNKNOWN' as const, value: null, unit: 'orders', sources: [], needs: 'a 200-email live test' };
    const probe = await svc.submitRevision({ revision: { ...base, stance: 'CONDITIONAL', quantities: [base.quantities[0]!, base.quantities[1]!, unknown], chain: [{ opportunityId: opp, missing: ['CONVERSION'] }], members: [{ opportunityId: opp, deals: 4, price: 750, directCost: 100, capital: 0, settlesDay: 7 }], resolves: ['CONVERSION'], validation: { ...base.validation!, decides: ['CONVERSION'], threshold: { paid: 2, of: 200, reach: 400 } } }, actor: AUTHOR, today: '2026-11-26' });
    const links = probe.brain.openings.find((o) => o.opportunityId === opp)?.links ?? [];
    const disagreements = links.filter((l) => !l.ok && l.link !== 'CONVERSION').map((l) => ({ opportunityId: opp, link: l.link, reason: 'established by the session sources s1–s2' }))
      .concat(links.some((l) => l.link === 'CONVERSION' && l.ok) ? [{ opportunityId: opp, link: 'CONVERSION', reason: 'the 200-email rate is untested for this list' }] : []);
    const exp = await svc.submitRevision({ revision: { ...base, stance: 'CONDITIONAL', quantities: [base.quantities[0]!, base.quantities[1]!, unknown], chain: [{ opportunityId: opp, missing: ['CONVERSION'] }], members: [{ opportunityId: opp, deals: 4, price: 750, directCost: 100, capital: 0, settlesDay: 7 }], resolves: ['CONVERSION'], disagreements, validation: { ...base.validation!, decides: ['CONVERSION'], threshold: { paid: 2, of: 200, reach: 400 } } }, actor: AUTHOR, today: '2026-11-26' });
    expect(exp.problems).toEqual([]);
    // Brain's planner gives no defensible probability for this goal: the conversion is unmeasured.
    expect(exp.brain.financial?.status).not.toBe('ACCEPTED');
    await svc.recordReview({ goalId, revisionId: exp.revision.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'a sound conditional test', findings: [] });
    const f = await svc.finalizePlan({ goalId, revisionId: exp.revision.revisionId, actor: AUTHOR });
    // Stored and published, so the experiment is not lost — but never as the plan that meets the goal.
    expect(f.published).toBe(true);
    expect(f.published && f.qualifies).toBe(false);
    const reasons = f.published ? f.final.qualification.reasons : [];
    expect(reasons.some((x) => /CONDITIONAL: an experiment/.test(x))).toBe(true);
    expect(reasons.some((x) => /a test still decides/.test(x))).toBe(true);
    expect(reasons.some((x) => /financial acceptance is/.test(x))).toBe(true);
    const state = await svc.planningState(goalId);
    expect(state.final?.revisionId).toBe(exp.revision.revisionId);
    expect(state.satisfiesGoal).toBe(false);
    expect(state.goalStatus).toBe('EXPERIMENT_NOT_QUALIFYING');
  }, 180_000);

  it('control 3: evidence about another buyer population is refused for this buyer’s demand', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const base = revision(goalId, digest, opp);
    const r = await svc.submitRevision({ revision: { ...base, sources: base.sources.map((s) => (s.id === 's3' ? { ...s, population: 'veterinary clinics', matchesBuyer: false } : s)) }, actor: AUTHOR, today: '2026-11-26' });
    expect(r.problems.map((p) => p.code)).toContain('EVIDENCE_TRANSFER');
  }, 60_000);

  it('control 4: a correct final profit with an interim cash shortfall is caught', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const base = revision(goalId, digest, opp);
    const r = await svc.submitRevision({
      revision: { ...base, cash: [{ day: 1, kind: 'SPEND', amountCents: 45_000, label: 'contractor deposit' }, { day: 2, kind: 'SPEND', amountCents: 4_000, label: 'list' }, { day: 3, kind: 'RECEIPT', amountCents: 300_000, label: 'jobs', settlesDay: 20 }, { day: 4, kind: 'REFUND', amountCents: 2_000, label: 'one refund' }] },
      actor: AUTHOR, today: '2026-11-26',
    });
    expect(r.trace.netCents).toBeGreaterThan(0);
    expect(r.problems.map((p) => p.code)).toEqual(expect.arrayContaining(['CASH_SHORTFALL', 'PRE_PROOF_SPEND_OVER']));
  }, 60_000);

  it('control 5: the $ total and pre-proof caps hold even when receipts replenish cash', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const base = revision(goalId, digest, opp);
    const r = await svc.submitRevision({
      revision: { ...base, cash: [{ day: 1, kind: 'SPEND', amountCents: 25_000, label: 'pre-proof spend' }, { day: 3, kind: 'RECEIPT', amountCents: 300_000, label: 'jobs', settlesDay: 4 }, { day: 10, kind: 'SPEND', amountCents: 20_000, label: 'more' }, { day: 11, kind: 'COMMIT', amountCents: 10_000, label: 'revision allowance' }] },
      actor: AUTHOR, today: '2026-11-26',
    });
    const codes = r.problems.map((p) => p.code);
    expect(codes).toContain('PRE_PROOF_SPEND_OVER');
    expect(codes).toContain('TOTAL_SPEND_OVER');
  }, 60_000);

  it('control 10: a simulated reach without calibration is never presented as a known chance', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const r = await svc.submitRevision({ revision: { ...revision(goalId, digest, opp), reach: { value: 0.9, calibrated: false, presentedAs: 'PROBABILITY' } }, actor: AUTHOR, today: '2026-11-26' });
    expect(r.problems.map((p) => p.code)).toContain('REACH_UNCALIBRATED');
  }, 60_000);

  it('control 8: truncated output, a failed planner call, an unavailable or self-reviewer never certify', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { steps: _s, ...partial } = revision(goalId, digest, opp);
    const t = await svc.submitRevision({ revision: partial as never, actor: AUTHOR, today: '2026-11-26' });
    expect(t.problems.map((p) => p.code)).toContain('INCOMPLETE_OUTPUT');
    const failed = await svc.runBrain({ goalId, actor: AUTHOR, timeoutMs: 1 });
    expect(failed.completed).toBe(false);
    const afterFail = await svc.submitRevision({ revision: revision(goalId, digest, opp), actor: AUTHOR, today: '2026-11-26' });
    expect(afterFail.problems.map((p) => p.code)).toContain('BRAIN_CHECK_FAILED');
    await svc.runBrain({ goalId, actor: AUTHOR });
    const ok = await svc.submitRevision({ revision: revision(goalId, digest, opp), actor: AUTHOR, today: '2026-11-26' });
    expect(ok.problems).toEqual([]);
    await svc.recordReview({ goalId, revisionId: ok.revision.revisionId, reviewer: REVIEWER, verdict: 'UNAVAILABLE', reasons: '', findings: [] });
    expect((await svc.finalizePlan({ goalId, revisionId: ok.revision.revisionId, actor: AUTHOR })).published).toBe(false);
    await svc.recordReview({ goalId, revisionId: ok.revision.revisionId, reviewer: AUTHOR, verdict: 'PASS', reasons: 'looks fine to me', findings: [] });
    const self = await svc.finalizePlan({ goalId, revisionId: ok.revision.revisionId, actor: AUTHOR });
    expect(self.published).toBe(false);
    expect((self.blockers ?? []).join(' ')).toMatch(/not independent/);
  }, 240_000);

  it('control 7: a changed supplier cost propagates into the economics and supersedes the published plan', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const base = revision(goalId, digest, opp);
    const first = await svc.submitRevision({ revision: base, actor: AUTHOR, today: '2026-11-26' });
    await svc.recordReview({ goalId, revisionId: first.revision.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'ok', findings: [] });
    expect((await svc.finalizePlan({ goalId, revisionId: first.revision.revisionId, actor: AUTHOR })).published).toBe(true);
    // The contractor's quote rises from $100 to $160 a job: the session revises the cost, the cash and the narrative.
    const dearer = await svc.submitRevision({
      revision: {
        ...base, parentRevisionId: first.revision.revisionId,
        quantities: base.quantities.map((q) => (q.name === 'contractor cost per job' ? { ...q, value: 160 } : q)),
        cash: base.cash.map((e) => (e.label === 'contractor x4' ? { ...e, amountCents: 64_000 } : e)),
        steps: base.steps.map((s) => (s.id === 'deliver' ? { ...s, costCents: 64_000 } : s)),
        strategy: { ...base.strategy, why: 'contractor now quotes $160 a job' },
      },
      actor: AUTHOR, today: '2026-11-26',
    });
    expect(dearer.trace.totalSpentCents).toBe(69_000);
    expect(dearer.problems.map((p) => p.code)).toContain('TOTAL_SPEND_OVER');
    const state = await svc.planningState(goalId);
    expect(state.final).toBeNull();
    expect(state.staleFinal?.revisionId).toBe(first.revision.revisionId);
  }, 120_000);

  it('forecasts, independently reviews and publishes the actual revision; changed execution is really re-evaluated', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { fixture } = await import('./fixtures/revisionForecast.ts');
    const loader = await import('../server/services/planning/revisionModel.ts');
    const executors = await import('../server/services/goals/stepExecutor.ts');
    const originalInventory = executors.readCapabilityInventory;
    const f = fixture();
    f.model.legs[0]!.model.opportunity.id = opp;
    f.model.legs[0]!.model.price.value = f.model.legs[0]!.model.price.low = f.model.legs[0]!.model.price.high = 750;
    f.model.legs[0]!.model.directCost.value = f.model.legs[0]!.model.directCost.low = f.model.legs[0]!.model.directCost.high = 100;
    f.model.legs[0]!.capacity!.orders = 4;
    f.model.legs[0]!.fixedCosts!.costCents = 1000;
    const load = vi.spyOn(loader, 'loadRevisionModel').mockResolvedValue(f.model);
    // Controlled connected-adapter fixture. The forecast itself is NOT mocked: it
    // runs demandWorlds, parameter reconstruction, cost/date checks and the real gate.
    const inventory = vi.spyOn(executors, 'readCapabilityInventory').mockImplementation(async () => {
      const read = await originalInventory();
      for (const entry of Object.values(read.entries)) entry.state = 'PRESENT';
      return read;
    });
    try {
      const base = revision(goalId, digest, opp);
      const execution = { ...f.r, goalId, contractDigest: digest, strategy: base.strategy, sources: base.sources, quantities: base.quantities, excluded: base.excluded, chain: [{ opportunityId: opp, missing: [] }], execution: { legs: [{ ...f.r.execution!.legs[0]!, opportunityId: opp, maxOrders: 4, priceCents: 75_000, targetCents: 300_000 }] }, steps: f.r.steps.map((s) => ({ ...s, evidence: [s.kind === 'DELIVER' ? 's2' : s.kind === 'REACH' ? 's3' : 's1'], performer: s.kind === 'DELIVER' ? 'A quoted bookkeeping contractor' : s.performer, costCents: s.kind === 'REACH' ? 1000 : s.kind === 'COLLECT' ? 9000 : 40_000 })), cash: f.r.cash.map((c) => ({ ...c, amountCents: c.kind === 'RECEIPT' ? 300_000 : c.kind === 'FEE' ? 9000 : c.stepId === 'reach' ? 1000 : 40_000 })) };
      const first = await svc.submitRevision({ revision: execution, actor: AUTHOR, today: '2026-11-26' });
      const disagreements = (first.brain.openings.find((o) => o.opportunityId === opp)?.links ?? []).filter((l) => !l.ok).map((l) => ({ opportunityId: opp, link: l.link, reason: 'controlled evidence fixture, checked against s1–s3' }));
      const ready = await svc.submitRevision({ revision: { ...execution, disagreements }, actor: AUTHOR, today: '2026-11-26' });
      expect(ready.problems).toEqual([]);
      expect(ready.brain.revisionEvaluation?.gaps).toEqual([]);
      expect(ready.brain.financial?.revisionForecast?.revisionDigest).toBe(ready.revision.digest);
      await svc.recordReview({ goalId, revisionId: ready.revision.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'recomputed exact execution and provenance in controlled fixture', findings: [] });
      const final = await svc.finalizePlan({ goalId, revisionId: ready.revision.revisionId, actor: AUTHOR });
      expect(final.published && final.qualifies).toBe(true);
      expect((await svc.planningState(goalId)).satisfiesGoal).toBe(true);
      const changed = await svc.submitRevision({ revision: { ...execution, disagreements, execution: { legs: [{ ...execution.execution.legs[0]!, contactsPerDay: 1 }] } }, actor: AUTHOR, today: '2026-11-26' });
      // The goal's words require no likelihood (F-04): the changed schedule is re-evaluated and its lower bound is
      // reported, lower than before — never refused against an imported 90%.
      expect(changed.brain.financial?.required).toBeNull();
      expect(changed.brain.financial?.status).toBe('ACCEPTED');
      expect(changed.brain.revisionEvaluation?.legs[0]?.salesLowerBound).toBeLessThan(0.9);
      expect(changed.brain.financial!.probability!.lowerBound).toBeLessThan(ready.brain.financial!.probability!.lowerBound);
      expect((await svc.planningState(goalId)).satisfiesGoal).toBe(false);
      const forecasting = await import('../server/services/planning/revisionForecast.ts');
      const original = forecasting.forecastExecutionRevision;
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      const delayed = vi.spyOn(forecasting, 'forecastExecutionRevision').mockImplementation(async (args) => { await held; return original(args); });
      try {
        const saved = await svc.submitRevision({ revision: { ...execution, disagreements }, actor: AUTHOR, today: '2026-11-26', budgetMs: 0 });
        expect(saved.running).toBe(true);
        expect((await svc.planningState(goalId)).current?.revisionId).toBe(saved.revision.revisionId);
        expect((await svc.planningState(goalId)).currentCheck?.brain.financial?.status).toBe('EVALUATION_PENDING');
        release();
        await expect.poll(async () => (await svc.planningState(goalId)).currentCheck?.brain.financial?.status, { timeout: 10_000, interval: 20 }).toBe('ACCEPTED');
        // The same durable revision was completed, rather than silently creating another one.
        expect((await svc.planningState(goalId)).current?.revisionId).toBe(saved.revision.revisionId);
      } finally { release(); delayed.mockRestore(); }
    } finally { load.mockRestore(); inventory.mockRestore(); }
  }, 240_000);

  it('control 6: a changed target invalidates the old plan and its revisions', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const before = await svc.planningState(goalId);
    const { changeObjective } = await import('../server/services/goals/decide.ts');
    const changed = await changeObjective(goalId, { intent: 'Collect $2,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200.' }, `person:${world.userId}`);
    expect(changed.ok).toBe(true);
    // The stored goal now says $2,000; the old contract no longer matches it and a new one is established.
    const c2 = await svc.establishContract({ goalId, words: 'Collect $2,000…', source: { kind: 'OWNER_MESSAGE', ref: 't2', at: '2026-11-27' }, terms: terms({ targetCents: 200_000 }) as never, actor: AUTHOR });
    expect(c2.changed).toBe(true);
    expect(c2.contract.version).toBe(2);
    expect(c2.invalidated.length).toBe(before.revisions.length);
    const stale = await svc.submitRevision({ revision: revision(goalId, digest, opp), actor: AUTHOR, today: '2026-11-27' });
    expect(stale.problems.map((p) => p.code)).toContain('STALE_CONTRACT');
    expect((await svc.finalizePlan({ goalId, revisionId: stale.revision.revisionId, actor: AUTHOR })).published).toBe(false);
    digest = c2.contract.digest;
    const fresh = await svc.submitRevision({ revision: revision(goalId, digest, opp, { cash: [{ day: 1, kind: 'SPEND', amountCents: 5_000, label: 'list', stepId: 'reach' }, { day: 5, kind: 'RECEIPT', amountCents: 200_000, label: 'jobs', settlesDay: 7 }, { day: 8, kind: 'SPEND', amountCents: 30_000, label: 'contractor x3', stepId: 'deliver' }], steps: revision(goalId, digest, opp).steps.map((s) => (s.id === 'deliver' ? { ...s, costCents: 30_000 } : s)) }), actor: AUTHOR, today: '2026-11-27' });
    expect(fresh.problems).toEqual([]);
  }, 240_000);

  it('control 9: interrupted work resumes from the database file with its constraints intact', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const before = await svc.planningState(goalId);
    await openDb(dbFile);
    const after = await (await import('../server/services/planning/sessionPlanning.ts')).planningState(goalId);
    expect(after.current?.revisionId).toBe(before.current?.revisionId);
    expect(after.current?.digest).toBe(before.current?.digest);
    expect(after.contract?.terms).toEqual(before.contract?.terms);
    expect(after.contract?.terms.preProofSpendCapCents).toBe(20_000);
  }, 60_000);

  it('carries an engine reconstruction through stored app context and revision checks without trusting author flags', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { recordWorkstreamEvent, listWorkstreamEvents } = await import('../server/repos/register.ts');
    const { reconstruct } = await import('../server/services/quant/reconstruct.ts');
    const { estimateInput } = await import('../server/services/cash/goalScenario.ts');
    const { inferredInputs } = await import('../server/services/goals/plan.ts');
    const est = reconstruct({ nodes: [{ key: 'close', label: 'Interested buyers who agree', unit: 'share', kind: 'RATE', min: 0, max: 1,
      context: { mechanism: 'service', population: 'target' }, material: ['mechanism'],
      observations: ['a', 'b'].map((id) => ({ id, value: { kind: 'COUNT' as const, successes: 30, trials: 200 }, context: { mechanism: 'service', population: id }, lineage: [id], source: { kind: 'URL' as const, ref: `https://example.test/study-${id}` } })),
    }] }, 'close').estimates.close!;
    expect(est.distributionJustified).toBe(true);
    const empty = { value: null, low: 0, high: 1, provenance: 'UNKNOWN', source: null, note: '' };
    const inferred = inferredInputs([{ opportunity: { id: opp, title: 'Remote service' }, daysToCash: empty, directCost: empty, capital: empty, close: estimateInput(est), respond: empty } as never]);
    const previous = (await listWorkstreamEvents(goalId)).filter((e) => e.kind === svc.PLANNING_EVENTS.brain).pop()!.detail['summary'] as import('../server/services/planning/sessionPlanning.ts').BrainRunSummary;
    await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.brain, summary: 'engine inference on record', detail: { summary: { ...previous, completed: true, error: null, inferred, at: new Date().toISOString() } }, actorRef: 'test' });
    try {
      expect((await svc.planningContext(goalId)).brain!.inferred).toEqual(inferred);
      const r = revision(goalId, digest, opp);
      r.quantities.push({ name: 'close', status: 'ESTIMATE', value: null, unit: 'share', sources: ['study'], needs: null, inference: { opportunityId: opp, field: 'close' } });
      r.sources.push({ id: 'study', url: 'https://example.test/study-a', dated: '2026-11-01', claim: '30 agreements from 200 interested buyers', population: 'comparable businesses', matchesBuyer: false });
      const accepted = await svc.submitRevision({ revision: r, actor: AUTHOR, today: '2026-11-29' });
      expect(accepted.problems.filter((p) => p.code === 'EVIDENCE_TRANSFER' || p.code === 'QUANT_INFERENCE_INVALID')).toEqual([]);
      expect(accepted.revision.quantities.at(-1)!.value).toBe(est.p50);
      r.quantities.at(-1)!.value = 0.99;
      const forged = await svc.submitRevision({ revision: r, actor: AUTHOR, today: '2026-11-29' });
      expect(forged.problems.map((p) => p.code)).toContain('QUANT_INFERENCE_INVALID');
    } finally {
      await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.brain, summary: 'restore preceding planner reading', detail: { summary: previous }, actorRef: 'test' });
    }
  }, 60_000);

});

describe('the decision contract keeps unknowns unknown', () => {
  it('ranks no option on an unknown cost, keeps an explicit zero, refuses a non-finite figure and accepts an unknown probability', async () => {
    const { reviewDecision } = await import('../server/domain/decision.ts');
    const base = { kind: 'RESEARCH' as const, goalId: null, question: 'which?', chosen: 1, assumptions: ['a'], whyNotHighestEv: null, prediction: { outcome: 'x', probability: null, horizonDays: 10 }, irreversible: false };
    const r = reviewDecision({ ...base, options: [{ action: 'unknown cost', probability: 0.9, valueUsd: 1000, costUsd: null, evidence: [] }, { action: 'known cost', probability: 0.9, valueUsd: 1000, costUsd: 100, evidence: [] }] });
    expect(r.options.map((o) => o.expectedValueUsd)).toEqual([null, 800]);
    expect(r.bestByEv).toBe(1);
    expect(r.ok).toBe(true);
    const zero = reviewDecision({ ...base, chosen: 0, options: [{ action: 'free', probability: 0.9, valueUsd: 1000, costUsd: 0, evidence: [] }, { action: 'paid', probability: 0.9, valueUsd: 1000, costUsd: 100, evidence: [] }] });
    expect(zero.options[0]!.expectedValueUsd).toBe(900);
    const bad = reviewDecision({ ...base, options: [{ action: 'a', probability: 0.5, valueUsd: 1, costUsd: Number.NaN, evidence: [] }, { action: 'b', probability: null, valueUsd: 1, costUsd: 0, evidence: [] }] });
    expect(bad.ok).toBe(false);
    expect(bad.problems.join(' ')).toMatch(/costUsd/);
    expect(bad.options[1]!.expectedValueUsd).toBeNull();
  });

  it('reads the owner’s labelled spending limits and collected-payments metric from the raw words', async () => {
    const { readObjective } = await import('../server/services/industry/construction/intent.ts');
    const r = readObjective('Produce the strongest executable plan you can for collecting $10,000 in customer revenue within 30 days, subject to: Maximum total spending: $2,000. Maximum cumulative spending before proof of demand: $300 across all experiments and routes combined.', new Date('2026-11-26T00:00:00Z'));
    expect(r).toMatchObject({ amount: 10000, capitalCeiling: 2000, beforeProof: 300, metric: 'COLLECTED_CASH', unread: [] });
  });
});

/*
 * Release 03 (planning-system): the shared instruction referee governs this glass ball's real transitions — handing a
 * revision to review, research to a verifier, and accepting evidence onto a card — and a held transition is recorded
 * and routed. Run last in this file: it supersedes the governing intent, which every later reading would see.
 */
describe('the instruction referee governs planning transitions (release 03)', () => {
  let g = '';
  let opp2 = '';
  const match = { geography: 'MATCH', timeframe: 'MATCH', population: 'MATCH', definitions: 'MATCH' };
  const claim = (statement: string) => ({ claim: statement, sourceUrl: 'https://example.test/registry/listing', sourceTitle: 'Registry', sourcePublisher: 'State registry', sourceDate: '2026-10-01', evidenceExcerpt: statement, evidenceLocator: 'listing table', primarySource: true });

  it('faithful research carries the governing intent and is handed to a verifier that receives the owner\'s words', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const gate = await import('../server/services/intent/gate.ts');
    // One live money goal per figure on a ledger: the earlier money goals in this file are cancelled first.
    const { getDb } = await import('../server/db/database.ts');
    const { cancel } = await import('../server/services/goals/decide.ts');
    for (const row of await getDb().all<{ id: string }>(`SELECT id FROM workstreams WHERE project_id = ?`, [world.projectId]).catch(() => [])) await cancel(row.id, 'release 03 probe needs the ledger', `person:${world.userId}`).catch(() => null);
    g = await goalFrom('Collect $2,000 in customer payments within 30 days. Maximum total spending: $400. Maximum cumulative spending before proof of demand: $150.');
    await svc.establishContract({ goalId: g, words: 'Collect $2,000…', source: { kind: 'OWNER_MESSAGE', ref: 't3', at: '2026-12-01' }, terms: terms({ targetCents: 200_000, totalSpendCapCents: 40_000, preProofSpendCapCents: 15_000, exposureCapCents: 40_000 }) as never, actor: AUTHOR });
    const a = await svc.admitRoutes({ goalId: g, routes: [route({ title: 'Payroll set-up for veterinary clinics', payer: 'Independent veterinary clinics', industry: 'veterinary clinics', offer: 'A payroll set-up' })], actor: AUTHOR });
    opp2 = a.filed[0]!.id;
    await svc.runBrain({ goalId: g, actor: AUTHOR });
    const open = await svc.openQuestions(g);
    const q = open.find((one) => one.opportunityId === opp2) ?? open[0]!;
    expect(q).toBeDefined();
    const { headerOf } = await import('../server/domain/instructionFidelity.ts');
    // This glass ball's own goal governs its transitions: INT-PLANNING-SYSTEM (release 02's sole goal), not another intent.
    const planningIntent = (await gate.governing(gate.PLANNING_SYSTEM_INTENT))!;
    expect(planningIntent.intentId).toBe('INT-PLANNING-SYSTEM');
    const governing = headerOf(planningIntent);
    const sent = (await svc.answerResearch({ goalId: g, needId: q.needId, actor: AUTHOR, method: 'registry read', claims: [claim('The registry lists 1,310 independent veterinary clinics.')] })) as unknown as { intent: unknown; verifyItem: { id: string } };
    expect(sent.intent).toEqual(governing);
    const { getWorkItem } = await import('../server/repos/workQueue.ts');
    const item = await getWorkItem(sent.verifyItem.id);
    expect((item?.payload as { ownerIntent?: { digest: string; verbatim: string } }).ownerIntent?.digest).toBe(governing.digest);
    expect(String((item?.payload as { instructions?: string }).instructions)).toContain(planningIntent.verbatim.slice(0, 60));
  }, 180_000);

  it('a revision that carries no intent is not handed to a reviewer: the dispatch is held, recorded and routed', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const r = await svc.requestReview(g, { revisionId: 'rev_never_recorded', digest: 'x', author: AUTHOR });
    expect(r.held).toMatch(/instruction referee REJECTED REVISION/);
    const { getDb } = await import('../server/db/database.ts');
    expect(await getDb().get(`SELECT id FROM work_items WHERE work_type = 'PLAN_REVIEW' AND correlation_id LIKE ?`, ['%rev_never_recorded%'])).toBeUndefined();
    const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
    const held = await workstreamEventsOfKind(g, svc.PLANNING_EVENTS.held, '1970-01-01T00:00:00.000Z', 50);
    expect(held.some((e: { detail: Record<string, unknown> }) => e.detail['operation'] === 'dispatch_review')).toBe(true);
  }, 60_000);

  it('after an owner correction, research produced under the superseded intent is refused at acceptance; resubmitted under the governing one it is accepted; the change reaches the next worker; a restart keeps it', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const gate = await import('../server/services/intent/gate.ts');
    const { nextIntentVersion } = await import('../server/domain/instructionFidelity.ts');
    const { insertIntent } = await import('../server/repos/intents.ts');
    const q = (await svc.openQuestions(g)).find((one) => one.submitted.length > 0)!;
    const prior = (await gate.governing(gate.PLANNING_SYSTEM_INTENT))!;
    // The owner corrects the instruction: a new version of the same intent, chained to the old.
    const corrected = nextIntentVersion({ intentId: prior.intentId, verbatim: `${prior.verbatim} (corrected in test)`, sourceLocator: 'tests/sessionPlanningPath.test.ts (release 03 probe)', actor: 'owner', actorKind: 'OWNER', createdAt: new Date().toISOString(), scope: prior.scope, observableOutcome: prior.observableOutcome }, prior);
    await insertIntent(corrected);
    gate.forgetIntentCache();
    const before = (await import('../server/repos/failureMemory.ts')).listFailureEvents;
    const submitted = q.submitted.map((c) => c.claimId);
    await expect(svc.verifyResearch({ goalId: g, needId: q.needId, verifier: REVIEWER, verdicts: submitted.map((id) => ({ claimId: id, supportsClaim: true, scopeMatch: match, note: 'x' })), sufficiency: 'SUFFICIENT' })).rejects.toThrow(/instruction referee REJECTED RESEARCH .*STALE_INTENT.*nothing was accepted/);
    // Routed: the shared failure memory holds the referee's finding for this goal.
    const fm = await before({ goalId: g, limit: 200 });
    expect(fm.some((e) => /INTENT_REFEREE/.test(JSON.stringify(e)))).toBe(true);
    // Corrected work proceeds: the same question researched again carries the corrected intent and passes the referee.
    const again = (await svc.answerResearch({ goalId: g, needId: q.needId, actor: AUTHOR, method: 'registry read, after the correction', claims: [claim('The registry lists 1,310 independent veterinary clinics.')] })) as unknown as { intent: unknown; verifyItem: { id: string }; claims: { claimId: string }[] };
    expect(again.intent).toMatchObject({ version: corrected.version, digest: corrected.digest });
    const { getWorkItem } = await import('../server/repos/workQueue.ts');
    expect(((await getWorkItem(again.verifyItem.id))?.payload as { ownerIntent?: { version: number } }).ownerIntent?.version).toBe(corrected.version);
    const judged = await svc.verifyResearch({ goalId: g, needId: q.needId, verifier: REVIEWER, verdicts: again.claims.map((c) => ({ claimId: c.claimId, supportsClaim: true, scopeMatch: match, note: 'registry read' })), sufficiency: 'SUFFICIENT' });
    expect(judged.phase).toBe('VERIFIED');
    // The continuation handed out after the correction carries the corrected words; none still waiting carries the old.
    await svc.continuePlanning(g);
    const { getDb } = await import('../server/db/database.ts');
    const waiting = await getDb().all<{ payload: string }>(`SELECT payload FROM work_items WHERE work_type = 'PLAN_CONTINUE' AND state = 'QUEUED' AND correlation_id LIKE ?`, [`plan-continue:${g}:%`]);
    for (const w of waiting) expect((JSON.parse(w.payload) as { ownerIntent?: { digest: string } }).ownerIntent?.digest).toBe(corrected.digest);
    // Restart: the governing objective is read back from the record, not from memory.
    await openDb(dbFile);
    gate.forgetIntentCache();
    expect((await gate.governing(gate.PLANNING_SYSTEM_INTENT))?.digest).toBe(corrected.digest);
  }, 240_000);

  it('one goal\'s plan cannot stand for the system objective, whatever the example; structural evidence can', async () => {
    const { judgeClaim } = await import('../server/domain/instructionFidelity.ts');
    const gate = await import('../server/services/intent/gate.ts');
    const g0 = (await gate.governing())!;
    const header = { intentId: g0.intentId, version: g0.version, digest: g0.digest };
    for (const ref of ['postcard-slot plan READY', 'payroll set-up plan READY', 'a translation plan PUBLISHED']) {
      const v = judgeClaim({ kind: 'PLANNER_READINESS', subject: 'PLANNER_READINESS', intent: header as never, evidence: [{ kind: 'SINGLE_GOAL_PLAN', ref }], producer: 'probe' }, g0);
      expect(v.verdict).toBe('REFUSE');
      expect(v.violations[0]!.code).toBe('EXAMPLE_AS_SYSTEM');
    }
    expect(judgeClaim({ kind: 'PLANNER_READINESS', subject: 'PLANNER_READINESS', intent: header as never, evidence: [{ kind: 'STRUCTURAL_CHECK', ref: 'planningReliability e2e' }], producer: 'probe' }, g0).verdict).toBe('PASS');
  });

  it('unfaithful work is held at dispatch for what it aims at and what it claims, not only for its stamp', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const gate = await import('../server/services/intent/gate.ts');
    const { headerOf } = await import('../server/domain/instructionFidelity.ts');
    const current = headerOf((await gate.governing(gate.PLANNING_SYSTEM_INTENT))!);
    // Carries the current intent, but aims at a milestone the owner did not ask for.
    expect(await svc.refereeHold(g, 'probe_milestone', 'EXECUTION', { kind: 'REVISION', ref: `probe:${g}:milestone`, carries: current, optimizes: 'SOFTWARE_RELEASE' })).toMatch(/OPTIMIZES_MILESTONE/);
    // Carries the current intent, but claims a queue-clearance date as the plan's readiness.
    expect(await svc.refereeHold(g, 'probe_claim', 'EXECUTION', { kind: 'REVISION', ref: `probe:${g}:claim`, carries: current }, { kind: 'DISPATCH', subject: 'PLAN_CONSTRUCTION', evidence: [], dateKind: 'QUEUE_CLEARANCE', producer: 'probe' })).toMatch(/instruction gate REFUSED .*QUEUE_AS_READINESS/);
    // The faithful version of the same work proceeds.
    expect(await svc.refereeHold(g, 'probe_faithful', 'EXECUTION', { kind: 'REVISION', ref: `probe:${g}:faithful`, carries: current, optimizes: 'PLAN_CONSTRUCTION' }, { kind: 'DISPATCH', subject: 'PLAN_CONSTRUCTION', evidence: [], producer: 'probe' })).toBeNull();
  }, 60_000);

  it('a reviewer PASS the gate refused never lets planning stop: the continuation repairs the defect, and a repair that leaves it is a blocker, never a stop (independent audit, finding 1)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    const state = await svc.planningState(g);
    const sub = await svc.submitRevision({ revision: revision(g, state.contract!.digest, opp2, { chain: [{ opportunityId: opp2, missing: [] }], resolves: [] }), actor: AUTHOR, today: '2026-12-02' });
    const revId = sub.revision.revisionId;
    // The review exactly as recordReview writes a PASS the shared policies refused (P04: approval of a structurally
    // incomplete plan): the reviewer's judgment is kept, with the gate's REFUSE and its violations beside it.
    const review = { revisionId: revId, revisionDigest: sub.revision.digest, author: AUTHOR, reviewer: REVIEWER, verdict: 'PASS', reasons: 'looks complete', findings: [], resolution: null, at: new Date().toISOString() };
    await recordWorkstreamEvent({ workstreamId: g, kind: svc.PLANNING_EVENTS.review, summary: 'refused PASS', detail: { review, conditions: [], independent: true, intent: { verdict: 'REFUSE', violations: [{ code: 'APPROVAL_OF_INCOMPLETE_PLAN', detail: 'the chain leaves settlement MISSING' }] } }, actorRef: 'test' });
    const c = await svc.planningContinuation(g);
    expect(c.facts.stopPoint).toBe('a revision with a known structural defect');
    expect(c.facts.defects?.codes).toEqual(['APPROVAL_OF_INCOMPLETE_PLAN']);
    expect(c.status).toBe('ACTIVE');
    expect(c.actions.find((a) => a.kind === 'REPAIR_STRUCTURE')?.state).toBe('READY');
    // Queued as the session's repair work, never as a stop for an independent reviewer to wave through.
    const run = await svc.continuePlanning(g);
    expect(run.queued.stopItem).toBeNull();
    const { getWorkItem } = await import('../server/repos/workQueue.ts');
    const item = await getWorkItem(run.queued.item!.id);
    expect(((item?.payload as { actions: { kind: string }[] }).actions).map((a) => a.kind)).toContain('REPAIR_STRUCTURE');
  }, 240_000);

  it('release 05: a revision the instruction gate refuses is kept but never reviewed; the conflict is a named check problem, recorded and routed', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const started = new Date(Date.now() - 1000).toISOString();
    const contractDigest = (await svc.planningState(g)).contract!.digest;
    // A plan made to wait on an execution authority (a payment processor account) the owner never made a planning
    // prerequisite: the shared policy refuses it (EXECUTION_AUTH_FOR_PLANNING).
    const refused = await svc.submitRevision({ revision: revision(g, contractDigest, opp2, { stance: 'NO_PLAN', steps: [], cash: [], noPlan: { decisiveGap: 'a Stripe account is needed before any plan can be built', resolution: 'open a payment processor account first', basis: 'MISSING_AUTHORITY' } as never }), actor: AUTHOR, today: '2026-12-02' });
    const problem = refused.problems.find((p) => p.code === 'INSTRUCTION_REFUSED');
    expect(problem?.detail).toMatch(/EXECUTION_AUTH_FOR_PLANNING/);
    expect(refused.reviewItem).toBeNull();
    expect((refused as { intent?: { verdict?: string } }).intent?.verdict).toBe('REFUSE');
    const { getDb } = await import('../server/db/database.ts');
    expect(await getDb().get(`SELECT id FROM work_items WHERE work_type = 'PLAN_REVIEW' AND correlation_id LIKE ?`, [`%${refused.revision.revisionId}%`])).toBeUndefined();
    const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
    const held = await workstreamEventsOfKind(g, svc.PLANNING_EVENTS.held, '1970-01-01T00:00:00.000Z', 50);
    expect(held.some((e: { detail: Record<string, unknown> }) => e.detail['operation'] === 'submit_revision' && e.detail['code'] === 'INSTRUCTION_REFUSED')).toBe(true);
    // The revision is preserved (the author's work is not lost) and the continuation sees it.
    expect((await svc.revisions(g)).some((r) => r.revisionId === refused.revision.revisionId)).toBe(true);
    const fm = await (await import('../server/repos/failureMemory.ts')).listFailureEvents({ sinceIso: started, goalId: g, mechanismIds: ['M-INSTRUCTION-DRIFT'], limit: 200 });
    expect(fm.some((e) => e.kind === 'PREVENTED' && /EXECUTION_AUTH_FOR_PLANNING/.test(JSON.stringify(e)))).toBe(true);
    // The corrective next step goes through the existing workflow (independent evaluation, release 05): the continuation
    // repairs the refused revision — it never acts on its NO_PLAN finding or asks the owner for the authority it cited.
    const c = await svc.planningContinuation(g);
    expect(c.facts.defects?.codes).toContain('EXECUTION_AUTH_FOR_PLANNING');
    expect(c.facts.authority).toBeNull();
    expect(c.status).not.toBe('BLOCKED');
    expect(c.status).not.toBe('STOP_PROPOSED');
    expect(c.actions.map((a) => a.kind)).toContain('REPAIR_STRUCTURE');
    // Research's handoff is not adopted into a revision the gate held.
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    await recordWorkstreamEvent({ workstreamId: g, kind: 'RESEARCH_FUNNEL_PASS', summary: 'funnel pass', detail: { at: new Date().toISOString(), ready: [opp2], handoff: [{ opportunityId: opp2, stage: 'EXPLORATORY' }] }, actorRef: 'brain:research-funnel' });
    const onRefused = await svc.recordHandoffDecisions(g);
    expect(onRefused.every((d) => d.decision !== 'ADOPTED')).toBe(true);
  }, 240_000);

  it('release 05: planning adopts research\'s handoff only under the current objective; the decision carries its binding, and an owner change defers it once, without a loop', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const gate = await import('../server/services/intent/gate.ts');
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    const contractDigest = (await svc.planningState(g)).contract!.digest;
    const faithful = await svc.submitRevision({ revision: revision(g, contractDigest, opp2, { chain: [{ opportunityId: opp2, missing: [] }] }), actor: AUTHOR, today: '2026-12-02' });
    expect(faithful.problems.some((p) => p.code === 'INSTRUCTION_REFUSED' || p.code === 'INSTRUCTION_UNREADABLE')).toBe(false);
    await recordWorkstreamEvent({ workstreamId: g, kind: 'RESEARCH_FUNNEL_PASS', summary: 'funnel pass', detail: { at: new Date().toISOString(), ready: [opp2], handoff: [{ opportunityId: opp2, stage: 'EXPLORATORY' }] }, actorRef: 'brain:research-funnel' });
    const governing = (await gate.governing(gate.PLANNING_SYSTEM_INTENT))!;
    const adopted = await svc.recordHandoffDecisions(g);
    expect(adopted.find((d) => d.opportunityId === opp2)?.decision).toBe('ADOPTED');
    const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
    const bound = (await workstreamEventsOfKind(g, svc.PLANNING_EVENTS.handoff, '1970-01-01T00:00:00.000Z', 50))[0]!;
    expect((bound.detail['intent'] as { digest: string }).digest).toBe(governing.digest);
    // The owner changes the instruction: the revision that adopted it now carries a superseded stamp.
    const { nextIntentVersion } = await import('../server/domain/instructionFidelity.ts');
    const { insertIntent } = await import('../server/repos/intents.ts');
    await insertIntent(nextIntentVersion({ intentId: governing.intentId, verbatim: `${governing.verbatim} (release 05 change)`, sourceLocator: 'tests/sessionPlanningPath.test.ts (release 05)', actor: 'owner', actorKind: 'OWNER', createdAt: new Date().toISOString(), scope: governing.scope, observableOutcome: governing.observableOutcome }, governing));
    gate.forgetIntentCache();
    const deferred = await svc.recordHandoffDecisions(g);
    const d = deferred.find((x) => x.opportunityId === opp2);
    expect(d?.decision).toBe('DEFERRED');
    expect(d?.reason).toMatch(/held by the instruction referee.*STALE_INTENT/);
    // Idempotent: the same state records nothing more (no retry loop, no event per tick).
    expect(await svc.recordHandoffDecisions(g)).toEqual([]);
  }, 240_000);

  it('release 05: a queued verification with no instruction binding is retired, once, and the binding of new work is current', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { enqueueWork, getWorkItem } = await import('../server/repos/workQueue.ts');
    const legacy = await enqueueWork({ projectId: world.projectId, workType: svc.PLAN_VERIFY_WORK, payload: { goalId: g, needId: 'need_legacy', attempt: 1, researcherPrincipal: 'someone', claimIds: [], instructions: 'old', ownerIntent: null }, requiredScopes: ['project:read', 'queue:complete'], correlationId: `plan-verify:need_legacy:1:${g}:unbound`, createdByType: 'SYSTEM', createdById: 'test' } as never);
    const retired = await svc.retireUnboundVerifications(g);
    expect(retired).toContain(legacy.id);
    expect((await getWorkItem(legacy.id))?.state).toBe('CANCELLED');
    expect(await svc.retireUnboundVerifications(g)).toEqual([]);
  }, 60_000);

  it('release 05 follow-up: a queued continuation with no instruction binding is retired by the continuation, and open continuation work carries the current binding', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { enqueueWork, getWorkItem } = await import('../server/repos/workQueue.ts');
    const { getDb } = await import('../server/db/database.ts');
    const gate = await import('../server/services/intent/gate.ts');
    const legacy = await enqueueWork({ projectId: world.projectId, workType: 'PLAN_CONTINUE', payload: { goalId: g, revisionId: null, actions: [], instructions: 'old', ownerIntent: null }, requiredScopes: ['project:read', 'queue:complete'], correlationId: `plan-continue:${g}:legacy:unbound`, createdByType: 'SYSTEM', createdById: 'test' } as never);
    await svc.continuePlanning(g);
    expect((await getWorkItem(legacy.id))?.state).toBe('CANCELLED');
    const governing = (await gate.governing(gate.PLANNING_SYSTEM_INTENT))!;
    const open = await getDb().all<{ payload: string }>(`SELECT payload FROM work_items WHERE project_id = ? AND work_type = 'PLAN_CONTINUE' AND state IN ('QUEUED','LEASED')`, [world.projectId]);
    for (const r of open) {
      const p = JSON.parse(r.payload) as { goalId?: string; ownerIntent?: { digest?: string } | null };
      if (p.goalId === g) expect(p.ownerIntent?.digest).toBe(governing.digest);
    }
  }, 240_000);

  it('an unreadable governing objective holds the transition with its reason and routes the failure; other work continues once it is readable', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const gate = await import('../server/services/intent/gate.ts');
    const { getDb } = await import('../server/db/database.ts');
    await getDb().run('ALTER TABLE owner_intents RENAME TO owner_intents_unreadable');
    gate.forgetIntentCache();
    try {
      const held = await svc.refereeHold(g, 'probe_unreadable', 'EXECUTION', { kind: 'TASK', ref: `probe:${g}:unreadable`, carries: { intentId: 'INT-PLANNING-SYSTEM', version: 2, digest: 'x' } });
      expect(held).toMatch(/reached no verdict|NO_GOVERNING_INTENT/);
    } finally {
      await getDb().run('ALTER TABLE owner_intents_unreadable RENAME TO owner_intents');
      gate.forgetIntentCache();
    }
    const fm = await (await import('../server/repos/failureMemory.ts')).listFailureEvents({ goalId: g, limit: 500 });
    expect(fm.some((e) => /probe_unreadable/.test(JSON.stringify(e)))).toBe(true);
    const { headerOf } = await import('../server/domain/instructionFidelity.ts');
    expect(await svc.refereeHold(g, 'probe_after', 'EXECUTION', { kind: 'TASK', ref: `probe:${g}:after`, carries: headerOf((await gate.governing(gate.PLANNING_SYSTEM_INTENT))!) })).toBeNull();
  }, 60_000);
});
