/**
 * OPERATOR:RECURRING_OPERATIONAL_FAILURE:cb2275f23a4f3ba9 — "B-1: ROUTINES pool idle with 42 waiting items, 0 running,
 * capacity 12"; "bin assignment and dispatch tick missing".
 *
 * The failure class: `planningCycle` routes a planning question's independent verification (PLAN_VERIFY) to the free
 * lane, but the free lane never claimed that work type, and under brain-only mode `purposeAdmitsSql` keeps every Claude
 * routine off a PLAY_RESEARCH bin that is not an owner-directed goal's. Such an item was claimable by no worker: it sat
 * QUEUED beside idle capacity. Here it is reproduced on Brain's real services (the planning bench's template database,
 * a real goal, a real session submission, the real queue and the real tool) and the free lane now leases it, records
 * the verification through `brain_planning_verify_research`, and completes it — with every check that tool and the
 * queue already make left exactly as it was.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Completer, LaneConfig } from '../server/services/cheap/lane.ts';
import type { SourceFetch } from '../server/services/sources/fetchForWorker.ts';

const CONFIG: LaneConfig = { url: 'http://lane.test/v1', key: null, models: ['brain-a', 'brain-b'], dailyBudget: 100, timeoutMs: 1000 };
const SOURCE = 'https://example.test/dental/price-survey';
const STATEMENT = 'Independent dental practices pay $750 for a year-end bookkeeping clean-up.';
const PAGE = `Dental Business Review price survey. ${STATEMENT} The survey covered 412 practices in 2026. `.repeat(3);

let dir = '';
let world: { projectId: string; userId: string };

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-lane-plan-verify-'));
  const { buildTemplate, proveDeliverables } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const dbFile = path.join(dir, 'plan-verify.db');
  fs.copyFileSync(t.file, dbFile);
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: dbFile });
  await proveDeliverables();
  world = { projectId: t.projectId, userId: t.userId };
}, 180_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

const fetchSource = async (url: string): Promise<SourceFetch> =>
  url === SOURCE
    ? { readable: true, requestedUrl: url, finalUrl: url, status: 200, contentType: 'text/html', retrievedAt: new Date().toISOString(), sha256: 'x', text: PAGE, truncated: false, totalChars: PAGE.length } as SourceFetch
    : { readable: false, requestedUrl: url, finalUrl: null, status: 404, retrievedAt: new Date().toISOString(), reason: 'HTTP_ERROR' as never, detail: '404' } as SourceFetch;

/** A free model that verifies the claims it is shown: one verdict per claim id in the prompt. */
function verifier(): { completer: Completer; prompts: string[] } {
  const prompts: string[] = [];
  const completer: Completer = async (_config, _name, _system, prompt) => {
    prompts.push(prompt);
    const ids = JSON.parse(/naming each by "claim_id" exactly as given: (\[[^\]]*\])/.exec(prompt)?.[1] ?? '[]') as string[];
    return JSON.stringify({
      verdicts: ids.map((id) => ({ claim_id: id, supportsClaim: true, scopeMatch: { geography: 'MATCH', timeframe: 'MATCH', population: 'MATCH', definitions: 'MATCH' }, note: 'the survey states the price' })),
      sufficiency: 'SUFFICIENT',
    });
  };
  return { completer, prompts };
}

/** A goal with a contract, an admitted route and the planner's questions raised, as the session path builds it. */
async function goalWithQuestion(dollars: number, actorRef = `person:${world.userId}`): Promise<{ goalId: string; needId: string }> {
  const svc = await import('../server/services/planning/sessionPlanning.ts');
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const AUTHOR = { kind: 'APP_SESSION' as const, id: 'test-session-author', model: 'claude-opus-5-5' };
  const created = await createGoal({ projectId: world.projectId, objective: `Collect $${dollars.toLocaleString('en-US')} in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200.`, actorRef, userId: world.userId });
  if (!created.ok) throw new Error(`goal not created: ${created.reason}`);
  const goalId = created.goal.id;
  await svc.establishContract({
    goalId, words: `Collect $${dollars.toLocaleString('en-US')}…`, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-11-26' }, actor: AUTHOR,
    terms: { targetCents: dollars * 100, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30, totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, exposureCapCents: 50_000, proofCondition: 'two paid orders from distinct buyers', ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [] } as never,
  });
  const admitted = await svc.admitRoutes({
    goalId, actor: AUTHOR,
    routes: [{
      title: 'Bookkeeping clean-up for dental practices', buyerKind: 'B2B', mechanism: 'CAPABILITY_ARBITRAGE', industry: 'dental practices',
      payer: 'Independent dental practices', offer: 'A year-end bookkeeping clean-up', price: 750, channel: 'Email to practice managers',
      performer: 'SUBCONTRACTOR', fulfiller: 'A quoted bookkeeping contractor', directCost: 150, capital: 150, ownerHoursPerDeal: 0,
      acquisitionCostPerSale: null, daysToFirstCash: 10, buyerCount: null, volumeBasis: '', assumptions: 'test route', ownerFit: 'no owner work',
      searches: { price: [], demand: [], volume: [] },
    }] as never,
  });
  const opp = admitted.filed[0]!.id;
  await svc.runBrain({ goalId, actor: AUTHOR });
  const open = await svc.openQuestions(goalId);
  const q = open.find((one) => one.opportunityId === opp) ?? open[0];
  if (!q) throw new Error('the planner raised no question');
  return { goalId, needId: q.needId };
}

describe('the free lane drains planning verification no other worker may take (cb2275f23a4f3ba9)', () => {
  it('maps a model verification to the tool shape, never inventing a reading or a sufficiency', async () => {
    const { planVerifyArgs } = await import('../server/services/freeLane/worker.ts');
    const ok = planVerifyArgs({ verdicts: [{ claim_id: 'c1', supports_claim: 'true', scope_match: { geography: 'match', timeframe: 'MISMATCH' }, basis: 'states it' }, { claim_id: 'stray', supportsClaim: true }], sufficiency: 'sufficient' }, ['c1']);
    expect(ok).toEqual({ verdicts: [{ claimId: 'c1', supportsClaim: true, scopeMatch: { geography: 'MATCH', timeframe: 'MISMATCH', population: 'UNSTATED', definitions: 'UNSTATED' }, note: 'states it' }], sufficiency: 'SUFFICIENT' });
    // A claim left unjudged refuses the whole answer: the tool refuses a partial verification.
    expect(planVerifyArgs({ verdicts: [{ claim_id: 'c1', supportsClaim: true, note: 'n' }] }, ['c1', 'c2'])).toEqual({ why: expect.stringMatching(/no verdict on c2/) });
    // A verdict that says neither true nor false is not read as support.
    expect(planVerifyArgs({ verdicts: [{ claim_id: 'c1', supportsClaim: 'maybe' }] }, ['c1'])).toEqual({ why: expect.stringMatching(/neither true nor false/) });
    // A verdict with no basis is not given one.
    expect(planVerifyArgs({ verdicts: [{ claim_id: 'c1', supportsClaim: true }] }, ['c1'])).toEqual({ why: expect.stringMatching(/gives no note/) });
    // Sufficiency is never assumed.
    expect(planVerifyArgs({ verdicts: [{ claim_id: 'c1', supportsClaim: false, note: 'n' }] }, ['c1'])).toMatchObject({ sufficiency: 'INSUFFICIENT' });
  });

  it('asks the verifier slot for PLAN_VERIFY, so the type is offered at all', async () => {
    const { planningAsks, FREE_LANE_WORK_TYPES } = await import('../server/services/freeLane/worker.ts');
    expect(FREE_LANE_WORK_TYPES).toContain('PLAN_VERIFY');
    const workers = [{ model: 'brain-a' }, { model: 'brain-b' }];
    expect(planningAsks(workers, 1)).toEqual([['PLAN_VERIFY']]);
    expect(planningAsks(workers, 0)).toEqual([]);
    expect(planningAsks(workers, 0, true)).toEqual([['PLAN_VERIFY']]);
    expect(planningAsks([{ model: 'brain-a' }], 0)).toEqual([['PLAN_VERIFY']]);
  });

  it('leases, verifies and completes a PLAN_VERIFY item of a brain-only PLAY_RESEARCH bin that no Claude routine may claim', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const { binPurposeAdmits } = await import('../server/repos/bins.ts');
    const { getWorkItem } = await import('../server/repos/workQueue.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const lane = await import('../server/services/freeLane/worker.ts');

    // A planning-evaluation goal: Brain's own trial of an objective, which is not the owner's directed goal (§118),
    // so the owner's one exception to brain-only mode does not reach its bins.
    const { EVALUATION_GOAL_ACTOR_PREFIX } = await import('../server/domain/binPurpose.ts');
    const { goalId, needId } = await goalWithQuestion(3_000, `${EVALUATION_GOAL_ACTOR_PREFIX}cb2275f23a4f3ba9`);
    // The researcher is an app session behind its own principal; the free lane is never it.
    const researcher = await createWorker({ name: `plan-verify-researcher-${Date.now()}`, displayName: 'Researcher', createdByType: 'HUMAN', createdById: world.userId } as never);
    const sub = await svc.answerResearch({ goalId, needId, actor: { kind: 'APP_SESSION', id: `${researcher.id}/app-session-1`, model: 'claude-opus-5-5' }, method: 'search', claims: [{ claim: STATEMENT, sourceUrl: SOURCE, sourceTitle: 'Price survey', sourcePublisher: 'Dental Business Review', sourceDate: '2026-10-01', evidenceExcerpt: STATEMENT, evidenceLocator: 'Table 2', primarySource: true }] });
    const itemId = (sub as unknown as { verifyItem: { id: string } }).verifyItem.id;
    const item = (await getWorkItem(itemId))!;
    expect(item.workType).toBe('PLAN_VERIFY');

    // Production's state: brain-only mode on, the review bin commercial research (PLAY_RESEARCH) of a goal that is not
    // the owner's directed one, so `purposeAdmitsSql` admits no Claude routine to it.
    // The switch row as production holds it (`setBrainOnlyMode` also asks the lane's live coverage, which a test has no provider for).
    await getDb().run(
      `INSERT INTO brain_switches (name, enabled, updated_at, updated_by, reason) VALUES ('brain_only_mode', 1, ?, 'test', 'cb2275f23a4f3ba9')
       ON CONFLICT (name) DO UPDATE SET enabled = 1`,
      [new Date().toISOString()],
    );
    await getDb().run(`UPDATE bins SET purpose = 'PLAY_RESEARCH', purpose_basis = 'test' WHERE id = ?`, [item.binId!]);
    lane.resetPurposeCache();
    lane.resetFreeLaneMemberships();
    expect(await binPurposeAdmits(item.binId!)).toBe(false);

    const workers = await lane.ensureFreeWorkers(CONFIG);
    const { completer, prompts } = verifier();
    const base = { workers, completer, fetchSource, search: async () => [] as string[], config: CONFIG };
    // The verification role is the second worker's; the first never takes it.
    expect((await lane.takeOne({ ...base, worker: workers[0]!, index: 0 })).claimed).toBeNull();
    const taken = await lane.takeOne({ ...base, worker: workers[1]!, index: 1 });
    expect(taken.claimed?.workItemId).toBe(itemId);
    expect(taken.ok).toBe(true);
    // The model was shown the claim and the page Brain fetched, not a recollection of it.
    expect(prompts[0]).toContain(sub.claims[0]!.claimId);
    expect(prompts[0]).toContain(`URL ${SOURCE}`);
    expect(await svc.verificationRecordedBy(goalId, needId, workers[1]!.workerId)).toBe(true);
    expect((await getWorkItem(itemId))?.state).toBe('SUCCEEDED');
    // One live cash target per ledger: the next case opens its own goal.
    const { cancel } = await import('../server/services/goals/decide.ts');
    await cancel(goalId, 'test finished', `person:${world.userId}`);
  }, 240_000);

  it('reproduces "ROUTINES pool idle with N waiting items, 0 running" over a review bin the lane answered, and reads not idle once it has', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const { binPurposeAdmits, getBin } = await import('../server/repos/bins.ts');
    const { getWorkItem } = await import('../server/repos/workQueue.ts');
    const { createWorker, grantMembership } = await import('../server/repos/identity.ts');
    const { createAccount, createRoutine, bindRoutineWorker } = await import('../server/repos/fleet.ts');
    const { brainUtilization, traceExecutableBins, watchIdle } = await import('../server/services/engineering/watchdog.ts');
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const lane = await import('../server/services/freeLane/worker.ts');

    // One eligible Routine able to serve the project: the capacity the recorded incident read as idle.
    const tag = Math.random().toString(36).slice(2, 8);
    const account = await createAccount({ provider: 'anthropic', name: `plan-verify-${tag}` });
    const routineWorker = await createWorker({ name: `plan-verify-routine-${tag}`, createdByType: 'SYSTEM', createdById: 'test' });
    await grantMembership({ projectId: world.projectId, principalType: 'WORKER', principalId: routineWorker.id, role: 'MEMBER', scopes: ['project:read', 'queue:claim', 'research:write'], grantedByType: 'SYSTEM', grantedById: 'test' });
    const routine = await createRoutine({ accountId: account.id, routineRef: `trig_plan_verify_${tag}`, name: 'plan-verify-routine', tokenSecretName: 'PLAN_VERIFY_TEST_SECRET' });
    await bindRoutineWorker(routine.id, routineWorker.id);
    process.env['PLAN_VERIFY_TEST_SECRET'] = 'not-a-real-token';
    let goalId = '';
    try {
      // The owner's own goal (§118), so its review bin is one a Routine may be given: the ROUTINES pool counts it.
      const opened = await goalWithQuestion(5_000);
      goalId = opened.goalId;
      const needId = opened.needId;
      const researcher = await createWorker({ name: `plan-verify-researcher-c-${Date.now()}`, displayName: 'Researcher', createdByType: 'HUMAN', createdById: world.userId } as never);
      const sub = await svc.answerResearch({ goalId, needId, actor: { kind: 'APP_SESSION', id: `${researcher.id}/app-session-3`, model: 'claude-opus-5-5' }, method: 'search', claims: [{ claim: STATEMENT, sourceUrl: SOURCE, sourceTitle: 'Price survey', sourcePublisher: 'Dental Business Review', sourceDate: '2026-10-01', evidenceExcerpt: STATEMENT, evidenceLocator: 'Table 2', primarySource: true }] });
      const itemId = (sub as unknown as { verifyItem: { id: string } }).verifyItem.id;
      const binId = (await getWorkItem(itemId))!.binId!;
      await getDb().run(`UPDATE bins SET purpose = 'PLAY_RESEARCH', purpose_basis = 'test' WHERE id = ?`, [binId]);
      lane.resetPurposeCache();
      lane.resetFreeLaneMemberships();
      expect(await binPurposeAdmits(binId)).toBe(true);

      // The recorded state: the review bin waits as ROUTINES work, nothing runs, and capacity is eligible.
      const before = await watchIdle({ continueWork: false });
      expect((await traceExecutableBins(new Date(), 10_000)).oldest.map((one) => one.id)).toContain(binId);
      expect(before.executableWork).toBeGreaterThanOrEqual(1);
      expect(before.activeWork).toBe(0);
      expect(before.eligibleCapacity).toBeGreaterThanOrEqual(1);
      expect(before.idle).toBe(true);
      const poolBefore = (await brainUtilization()).find((one) => one.pool === 'ROUTINES')!;
      expect(poolBefore.idle).toBe(true);
      const startedAt = new Date().toISOString();
      expect(poolBefore.because).toMatch(/unexplainedly idle/);

      // The free lane drains the verification ...
      const workers = await lane.ensureFreeWorkers(CONFIG);
      const { completer } = verifier();
      const taken = await lane.takeOne({ workers, completer, fetchSource, search: async () => [] as string[], config: CONFIG, worker: workers[1]!, index: 1 });
      expect(taken.claimed?.workItemId).toBe(itemId);
      expect(taken.ok).toBe(true);
      expect((await getWorkItem(itemId))?.state).toBe('SUCCEEDED');
      // ... and the bin it answered no longer waits as executable work for a Routine that would find nothing to claim.
      expect((await getBin(binId))?.state).toBe('COMPLETE');
      const after = await watchIdle({ continueWork: false });
      // A settled question moves planning on: work created by the answer (a PLAN_CONTINUE for a Routine) is new,
      // claimable work, not the answered bin waiting again. Every bin the reading counts now has an item to claim.
      const stranded = await getDb().all<{ id: string }>(
        `SELECT b.id FROM bins b WHERE b.goal_id = ? AND b.state = 'READY'
            AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.bin_id = b.id AND w.state IN ('QUEUED', 'LEASED'))`,
        [goalId],
      );
      expect(stranded).toEqual([]);
      const created = await getDb().get<{ n: number | string }>(
        `SELECT COUNT(*) AS n FROM bins b WHERE b.goal_id = ? AND b.state = 'READY' AND b.created_at >= ?
            AND EXISTS (SELECT 1 FROM work_items w WHERE w.bin_id = b.id AND w.state = 'QUEUED')`,
        [goalId, startedAt],
      );
      const newWork = Number(created?.n ?? 0);
      expect(after.executableWork).toBe(before.executableWork - 1 + newWork);
      const poolAfter = (await brainUtilization()).find((one) => one.pool === 'ROUTINES')!;
      expect(poolAfter.waiting).toBe(poolBefore.waiting - 1 + newWork);
      // What the incident read — the answered bins themselves — is gone: without the work the answer created, the
      // ROUTINES pool's own idle rule reads not idle, where before the lane's drain it read idle.
      const { idleCheck } = await import('../server/domain/engineering.ts');
      expect(idleCheck({ ...after, executableWork: after.executableWork - newWork }).idle).toBe(false);
      // The sweep finds nothing left to close, and never closes a bin whose item is still open.
      expect(await lane.closeAnsweredReviewBins()).toBe(0);
    } finally {
      if (goalId) {
        const { cancel } = await import('../server/services/goals/decide.ts');
        await cancel(goalId, 'test finished', `person:${world.userId}`).catch(() => undefined);
      }
      delete process.env['PLAN_VERIFY_TEST_SECRET'];
      await getDb().run(`UPDATE fleet_routines SET state = 'DISABLED' WHERE id = ?`, [routine.id]).catch(() => undefined);
    }
  }, 240_000);

  it('never takes the planning verification of a bin the lane does not own, and fails a refused answer instead of completing it', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const { getWorkItem } = await import('../server/repos/workQueue.ts');
    const { createWorker } = await import('../server/repos/identity.ts');
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const lane = await import('../server/services/freeLane/worker.ts');

    const { goalId, needId } = await goalWithQuestion(4_000);
    const researcher = await createWorker({ name: `plan-verify-researcher-b-${Date.now()}`, displayName: 'Researcher', createdByType: 'HUMAN', createdById: world.userId } as never);
    const sub = await svc.answerResearch({ goalId, needId, actor: { kind: 'APP_SESSION', id: `${researcher.id}/app-session-2`, model: 'claude-opus-5-5' }, method: 'search', claims: [{ claim: STATEMENT, sourceUrl: SOURCE, sourceTitle: 'Price survey', sourcePublisher: 'Dental Business Review', sourceDate: '2026-10-01', evidenceExcerpt: STATEMENT, evidenceLocator: 'Table 2', primarySource: true }] });
    const itemId = (sub as unknown as { verifyItem: { id: string } }).verifyItem.id;
    const binId = (await getWorkItem(itemId))!.binId!;
    const workers = await lane.ensureFreeWorkers(CONFIG);
    const base = { workers, fetchSource, search: async () => [] as string[], config: CONFIG, worker: workers[1]!, index: 1 };

    // Legal work is never the lane's, and Brain's own is not without the improvement gate: no permission widened.
    for (const purpose of ['BLOCKED_LEGAL', 'BRAIN_IMPROVEMENT']) {
      await getDb().run(`UPDATE bins SET purpose = ?, purpose_basis = 'test' WHERE id = ?`, [purpose, binId]);
      lane.resetPurposeCache();
      expect(await lane.freeLaneAdmits((await getDb().get<never>('SELECT * FROM work_items WHERE id = ?', [itemId]))!)).toBe(false);
    }

    // The lane's own: a model that never judges the claim is refused by Brain's checks, and the item is not completed.
    await getDb().run(`UPDATE bins SET purpose = 'PLAY_RESEARCH', purpose_basis = 'test' WHERE id = ?`, [binId]);
    lane.resetPurposeCache();
    lane.resetFreeLaneMemberships();
    const silent: Completer = async () => JSON.stringify({ verdicts: [], sufficiency: 'SUFFICIENT' });
    const taken = await lane.takeOne({ ...base, completer: silent });
    expect(taken.claimed?.workItemId).toBe(itemId);
    expect(taken.ok).toBe(false);
    expect(await svc.verificationRecordedBy(goalId, needId, workers[1]!.workerId)).toBe(false);
    expect((await getWorkItem(itemId))?.state).not.toBe('SUCCEEDED');
  }, 240_000);
});

/**
 * The same campaign's repair loop (fcp_ff0f359f, repair-F5, attempts a6 and a7): a reviewer recorded "A02 holds on the
 * reviewed SHA." — the PASS of an acceptance condition — as a finding, and `queueRepairs` dealt it as a repair whose
 * assignment ("make it untrue") contradicts its own acceptance ("A02 is satisfied"). No worker can meet that, so the
 * unit was re-dealt to idle routines without end. An affirmation is settled, never repaired; any dissent keeps it a
 * finding, so no defect is settled by this.
 */
describe('a reviewer affirming an acceptance condition is not a repair', () => {
  it('recognises the recorded affirmation and refuses anything that dissents', async () => {
    const { isAffirmationFinding } = await import('../server/services/factory/repair.ts');
    expect(isAffirmationFinding({ statement: 'A02 holds on the reviewed SHA.' })).toBe(true);
    expect(isAffirmationFinding({ statement: 'Acceptance condition A01 is satisfied.' })).toBe(true);
    expect(isAffirmationFinding({ statement: 'A3 passes' })).toBe(true);
    for (const statement of [
      'A02 does not hold on the reviewed SHA.',
      "A02 doesn't hold.",
      'A02 holds on the reviewed SHA but the migration is missing from the Postgres chain.',
      'A02 holds only for SQLite.',
      'A02 holds except when the lease expires.',
      'A02 holds on the reviewed SHA. A03 fails: the test is skipped.',
      'The free lane never claims PLAN_VERIFY, so A02 holds vacuously.',
      'server/repos/bins.ts:120 strands PLAN_VERIFY work.',
      '',
    ]) {
      expect(isAffirmationFinding({ statement }), statement).toBe(false);
    }
  });
});
