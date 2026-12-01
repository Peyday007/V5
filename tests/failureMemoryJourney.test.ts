/**
 * The shared failure memory through the actual planning and research entry points, on Brain's real services (the
 * planning bench's migrated template), for the owner's assignment of 2026-12-01
 * (objectives/programs/failure-prevention/release-01.md, VERIFY BOTH GLASS BALLS):
 *
 *  - a relevant historical lesson is retrieved and its check executed at the cycle's own entry point;
 *  - a known bad condition is prevented (R18: a bug bounty is never applied as a price), a valid one allowed;
 *  - a previously unseen variant is detected and handled (accepted research the application pass never read;
 *    a malformed funnel record that breaks a research pass), and the serious one-goal blocker reaches the improvement
 *    loop as engineering work at once;
 *  - after the repair the goal resumes, the corrected result is consumed downstream and the check verifies the repair;
 *  - the same lesson protects both cycles without carrying one goal's terms into another;
 *  - unanswerable research stays honestly unresolved — neither a success nor a software defect;
 *  - a restart preserves the goal and the lesson.
 *
 * SYNTHETIC FAULT INJECTION, isolated to this test's throwaway database and labelled where it happens: a need's request
 * key is rewritten so the application pass cannot see it (standing in for a producer/consumer break), and a funnel
 * pass record is written malformed (standing in for an unfamiliar software failure). Nothing here touches production.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlanExecutor } from '../server/domain/planReady.ts';

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'fm-author', model: 'claude-opus-5-5' };
const VERIFIER: PlanExecutor = { kind: 'MODEL', id: 'fm-verifier', model: 'claude-opus-5-5' };
const MATCH = { geography: 'MATCH', timeframe: 'MATCH', population: 'MATCH', definitions: 'MATCH' };

let dir = '';
let dbFile = '';
let world: { projectId: string; userId: string };

async function openDb(file: string) {
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: file });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'failure-memory-'));
  const { buildTemplate, proveDeliverables } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  dbFile = path.join(dir, 'fm.db');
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

async function goalFrom(objective: string): Promise<string> {
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const r = await createGoal({ projectId: world.projectId, objective, actorRef: `person:${world.userId}`, userId: world.userId });
  if (!r.ok) throw new Error(`goal not created: ${r.reason}`);
  return r.goal.id;
}

async function events(where: string, params: unknown[]) {
  const { flushChecks } = await import('../server/repos/failureMemory.ts');
  await flushChecks();
  const { getDb } = await import('../server/db/database.ts');
  return getDb().all<{ kind: string; cycle: string; entry_point: string; check_id: string | null; mechanism_id: string | null; goal_id: string | null; classification: string | null; failure_code: string | null; occurrences: number; detail: string | null; signature: string }>(`SELECT * FROM failure_events WHERE ${where}`, params as never);
}

const sourced = (claim: string, url: string) => ({ claim, sourceUrl: url, sourceTitle: 'Published page', sourcePublisher: 'Publisher', sourceDate: '2026-10-01', evidenceExcerpt: claim, evidenceLocator: 'paragraph 1', primarySource: true });

describe('the failure memory at the planning and research entry points', () => {
  let goalA = '';
  let goalB = '';
  let opp = '';
  const statementFor = (field: string) => field === 'buyerVolume'
    ? 'The state dental board lists 2,140 independent dental practices, each closing its books every year.'
    : `Independent dental practices report ${field} for year-end bookkeeping clean-ups in the state survey.`;

  it('sets up a goal through the planning path; the assignment and monitoring checks run on its continuation', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    goalA = await goalFrom('Collect $3,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200.');
    await svc.establishContract({ goalId: goalA, words: 'Collect $3,000…', source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-12-01' }, terms: terms() as never, actor: AUTHOR });
    const a = await svc.admitRoutes({ goalId: goalA, routes: [route()], actor: AUTHOR });
    expect(a.refused).toEqual([]);
    opp = a.filed[0]!.id;
    expect((await svc.runBrain({ goalId: goalA, actor: AUTHOR })).completed).toBe(true);
    await svc.continuePlanning(goalA);
    const checked = await events(`goal_id = ? AND kind = 'CHECKED' AND cycle = 'PLANNING'`, [goalA]);
    // The historical lesson R22 (an inherited, unsourced constraint) is retrieved and its check executed at assignment…
    expect(checked.some((e) => e.check_id === 'CONTRACT_TERMS_SOURCED' && e.entry_point === 'ASSIGNMENT')).toBe(true);
    // …and passes: every term is the stored goal's (a valid condition is allowed, not blocked).
    expect((await events(`goal_id = ? AND kind = 'DETECTED' AND check_id = 'CONTRACT_TERMS_SOURCED'`, [goalA]))).toEqual([]);
  }, 240_000);

  it('a valid answer is allowed and consumed downstream; R18\'s bounty is refused as a price in the shared answer pass, honestly unresolved', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const questions = (await svc.openQuestions(goalA)).filter((q) => q.opportunityId === opp);
    expect(questions.length).toBeGreaterThan(1);
    // The price lane: revenueRange is the field whose answer says what buyers pay (cash/construct PRICE_SHOWN_FIELDS).
    const price = questions.find((q) => q.field === 'revenueRange');
    expect(price, `open fields: ${questions.map((q) => q.field).join(', ')}`).toBeTruthy();

    // Known bad condition (R18): a bug bounty, sourced and confirmed true by the verifier, is not what a buyer pays.
    const bounty = await svc.answerResearch({ goalId: goalA, needId: price!.needId, actor: AUTHOR, method: 'search', claims: [sourced('Independent dental practices pay $10,000 per critical finding in a public bug bounty program run by the state dental board.', 'https://example.test/bounty')] });
    const refused = await svc.verifyResearch({ goalId: goalA, needId: price!.needId, verifier: VERIFIER, verdicts: [{ claimId: bounty.claims[0]!.claimId, supportsClaim: true, scopeMatch: MATCH, note: 'the page says it' }], sufficiency: 'SUFFICIENT' });
    expect(refused.answered).toBeNull();
    expect(refused.unanswered?.detail).toMatch(/not a purchase/);
    // Not a software defect, not a success: the question stays open on its evidence.
    expect(refused.failureMemory).toMatchObject({ outcome: 'NOT_APPLICABLE', classification: 'INVALID_EVIDENCE_OR_REASONING' });
    expect((await svc.openQuestions(goalA)).some((q) => q.needId === price!.needId)).toBe(true);
    const prevented = await events(`kind = 'PREVENTED' AND check_id = 'PRICE_IS_A_PURCHASE'`, []);
    expect(prevented.length).toBeGreaterThan(0);
    expect(prevented[0]!.detail).toMatch(/contingent reward/);

    // A valid price — a buyer paying a supplier — is allowed through the same check and reaches the card.
    const sale = await svc.answerResearch({ goalId: goalA, needId: price!.needId, actor: AUTHOR, method: 'rate card read', claims: [sourced('Independent dental practices pay $750 for a year-end bookkeeping clean-up.', 'https://example.test/rates')] });
    const accepted = await svc.verifyResearch({ goalId: goalA, needId: price!.needId, verifier: VERIFIER, verdicts: [{ claimId: sale.claims[0]!.claimId, supportsClaim: true, scopeMatch: MATCH, note: 'rate card' }], sufficiency: 'SUFFICIENT' });
    expect(accepted.answered).not.toBeNull();
    expect(accepted.failureMemory).toMatchObject({ outcome: 'PASS' });
    expect(accepted.input.after?.kind).toBe('EVIDENCE');
    expect((await events(`kind = 'ALLOWED' AND check_id = 'PRICE_IS_A_PURCHASE'`, [])).length).toBeGreaterThan(0);
    // The planning cycle's acceptance is recorded as the planning cycle's: the shared gate's scope check and the shared
    // answer pass's price check both run on this path, labelled PLANNING (production read them as never invoked).
    const planningAcceptance = await events(`goal_id = ? AND kind = 'CHECKED' AND cycle = 'PLANNING' AND entry_point = 'ACCEPTANCE'`, [goalA]);
    expect(planningAcceptance.map((e) => e.check_id)).toEqual(expect.arrayContaining(['SCOPE_MATCH_AT_GATE', 'PRICE_IS_A_PURCHASE']));
  }, 240_000);

  it('unanswerable research remains honestly unresolved, never forced into success or into a software failure', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const q = (await svc.openQuestions(goalA)).find((one) => one.opportunityId === opp && one.field !== 'revenueRange')!;
    const r = await svc.answerResearch({ goalId: goalA, needId: q.needId, actor: AUTHOR, method: 'searched three directories', claims: [], unanswered: true }) as { failureMemory: { outcome: string; classification: string } | null };
    expect(r.failureMemory).toMatchObject({ outcome: 'NOT_APPLICABLE', classification: 'NEGATIVE_RESEARCH_FINDING' });
    expect(await events(`goal_id = ? AND kind = 'INVESTIGATION' AND classification = 'BROKEN_SOFTWARE_OR_HANDOFF'`, [goalA])).toEqual([]);
    expect((await svc.openQuestions(goalA)).some((one) => one.needId === q.needId)).toBe(true);
  }, 120_000);

  let brokenNeed = '';
  let brokenKey = '';
  it('an unseen producer/consumer break is detected at acceptance, and the one-goal blocker reaches engineering at once', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { getDb } = await import('../server/db/database.ts');
    const q = (await svc.openQuestions(goalA)).find((one) => one.opportunityId === opp && one.field !== 'revenueRange')!;
    brokenNeed = q.needId;
    const sub = await svc.answerResearch({ goalId: goalA, needId: q.needId, actor: AUTHOR, method: 'directory read', claims: [sourced(statementFor(q.field), 'https://example.test/directory')] });
    // SYNTHETIC FAULT (test database only): the need loses its link to its research, so the application pass skips it silently.
    const row = await getDb().get<{ candidate_id: string }>('SELECT candidate_id FROM cash_needs WHERE id = ?', [q.needId]);
    brokenKey = row!.candidate_id;
    await getDb().run('UPDATE cash_needs SET candidate_id = NULL WHERE id = ?', [q.needId]);
    const v = await svc.verifyResearch({ goalId: goalA, needId: q.needId, verifier: VERIFIER, verdicts: [{ claimId: sub.claims[0]!.claimId, supportsClaim: true, scopeMatch: MATCH, note: 'directory' }], sufficiency: 'SUFFICIENT' });
    expect(v.claims.some((c) => c.accepted)).toBe(true);
    expect(v.answered).toBeNull();
    // A "missing evidence" reading would hide it; the check does not.
    expect(v.failureMemory).toMatchObject({ outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF' });
    const inv = await events(`goal_id = ? AND kind = 'INVESTIGATION'`, [goalA]);
    expect(inv.some((e) => e.mechanism_id === 'M-PRODUCER-CONSUMER' && e.classification === 'BROKEN_SOFTWARE_OR_HANDOFF' && JSON.parse(e.signature).route === 'ENGINEERING_REPAIR')).toBe(true);
    // One goal is enough: the improvement loop's detection raises it now (the statistical detector needs three goals).
    const { detectWeaknesses } = await import('../server/services/improvement/loop.ts');
    const weaknesses = await detectWeaknesses(new Date());
    expect(weaknesses.map((w) => w.key)).toContain(`FAILURE:${goalA}:M-PRODUCER-CONSUMER:ACCEPTED_EVIDENCE_CONSUMED`);
  }, 240_000);

  it('the repair is delivered, the goal resumes, the original journey re-runs, the corrected result is consumed, and the check verifies the repair', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { improvementTick } = await import('../server/services/improvement/loop.ts');
    const { listCandidates, patchCandidate } = await import('../server/repos/improvement.ts');
    // The loop registers the blocker as a candidate (the owner's switch on, as in production when engineering runs).
    await getDb().run(`INSERT INTO brain_switches (name, enabled, updated_at, updated_by, reason) VALUES ('improvement_loop', 1, ?, 'test', 'test') ON CONFLICT (name) DO UPDATE SET enabled = 1`, [new Date().toISOString()]);
    await improvementTick(new Date(Date.now() + 1000));
    const key = `FAILURE:${goalA}:M-PRODUCER-CONSUMER:ACCEPTED_EVIDENCE_CONSUMED`;
    const candidate = (await listCandidates()).find((c) => c.weaknessKey === key);
    expect(candidate, 'the blocker is a registered improvement candidate').toBeTruthy();
    // The repair (SYNTHETIC: removing the injected fault stands in for the Factory change) and its delivery.
    await getDb().run('UPDATE cash_needs SET candidate_id = ? WHERE id = ?', [brokenKey, brokenNeed]);
    await patchCandidate(candidate!.id, { deliveredAt: new Date().toISOString(), deliveredRef: 'test-repair' } as never);
    const tick = await improvementTick(new Date(Date.now() + 2000));
    expect(tick.advanced.join(' ')).toMatch(/goal resumed after the repair/);
    expect((await events(`goal_id = ? AND kind = 'RESUMED'`, [goalA])).length).toBe(1);
    // The original failed journey, re-run: a fresh submission, verified, is applied — consumed downstream.
    const q = (await svc.openQuestions(goalA)).find((one) => one.needId === brokenNeed)!;
    const again = await svc.answerResearch({ goalId: goalA, needId: brokenNeed, actor: AUTHOR, method: 'directory read, again', claims: [sourced(statementFor(q.field), 'https://example.test/directory-2')] });
    const v = await svc.verifyResearch({ goalId: goalA, needId: brokenNeed, verifier: VERIFIER, verdicts: [{ claimId: again.claims[0]!.claimId, supportsClaim: true, scopeMatch: MATCH, note: 'directory' }], sufficiency: 'SUFFICIENT' });
    expect(v.failureMemory).toMatchObject({ outcome: 'PASS' });
    expect(v.answered).not.toBeNull();
    expect(v.input.after?.kind).toBe('EVIDENCE');
    const { verifyRepairs } = await import('../server/services/failureMemory/guard.ts');
    const verified = await verifyRepairs();
    expect(verified.verified).toContain(candidate!.id);
    expect(verified.reopened).toEqual([]);
  }, 300_000);

  it('the same lesson protects the research cycle, and one goal\'s terms are never another\'s', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { runResearchFunnel } = await import('../server/services/research/researchOperation.ts');
    // Goal B: a starter request with no revenue target, sharing goal A's project (its research lands in the same rows).
    goalB = await goalFrom('Give me a starter plan for a weekend pet-sitting side business. I have no revenue target yet.');
    const { getDb } = await import('../server/db/database.ts');
    await getDb().run('UPDATE workstreams SET target_project_id = ? WHERE id = ?', [world.projectId, goalB]);
    expect((await svc.storedTerms(goalB)).targetCents).toBeNull();
    const t = terms({ targetCents: null, windowDays: null, totalSpendCapCents: null, preProofSpendCapCents: null, exposureCapCents: null, proofCondition: null, ownerPhysicalWork: 'UNSTATED' });
    await svc.establishContract({ goalId: goalB, words: 'starter', source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-12-01' }, terms: t as never, actor: AUTHOR });
    const passes = [await runResearchFunnel(goalA), await runResearchFunnel(goalB)];
    expect(passes.map((p) => p.reason)).not.toContain('the goal names no project');
    for (const g of [goalA, goalB]) {
      const rows = await events(`goal_id = ? AND cycle = 'RESEARCH' AND entry_point = 'ASSIGNMENT' AND check_id = 'CONTRACT_TERMS_SOURCED'`, [g]);
      expect(rows.some((r) => r.kind === 'CHECKED')).toBe(true);
      expect(rows.some((r) => r.kind === 'ALLOWED')).toBe(true);
      expect(rows.some((r) => r.kind === 'DETECTED')).toBe(false);
    }
    // Each goal is checked against its own terms: goal A's $3,000 target and $500 cap did not become goal B's.
    expect((await svc.currentContract(goalB))!.terms.targetCents).toBeNull();
    expect((await svc.currentContract(goalB))!.terms.totalSpendCapCents).toBeNull();
    expect((await svc.currentContract(goalA))!.terms.targetCents).toBe(300_000);
  }, 240_000);

  it('an unfamiliar failure in a research pass is investigated without stopping the other goals\' passes', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const { researchFunnelTick, FUNNEL_EVENT } = await import('../server/services/research/researchOperation.ts');
    const old = new Date(Date.now() - 3 * 3_600_000).toISOString();
    // Both goals are due; SYNTHETIC FAULT for goal B only: an earlier pass record written malformed.
    await getDb().run(`UPDATE workstream_events SET created_at = ? WHERE workstream_id IN (?, ?) AND kind = ?`, [old, goalA, goalB, FUNNEL_EVENT]);
    await getDb().run(
      `INSERT INTO workstream_events (id, workstream_id, kind, summary, detail, actor_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['wse_fm_malformed', goalB, FUNNEL_EVENT, 'malformed (test)', JSON.stringify({ at: old, advanced: 7, ready: [], audit: [], deferred: [], rejected: [] }), 'test', old],
    );
    const results = await researchFunnelTick(new Date(), 10);
    const b = results.find((r) => r.goalId === goalB);
    const a = results.find((r) => r.goalId === goalA);
    expect(b?.recorded).toBe(false);
    expect(b?.reason).toMatch(/BROKEN_SOFTWARE_OR_HANDOFF, ENGINEERING_REPAIR/);
    expect(a, 'goal A\'s pass still ran').toBeTruthy();
    const inv = await events(`goal_id = ? AND kind = 'INVESTIGATION' AND entry_point = 'RECOVERY'`, [goalB]);
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ mechanism_id: null, classification: 'BROKEN_SOFTWARE_OR_HANDOFF', cycle: 'RESEARCH' });
    // The investigation says whether its diagnosis started from the component's own report: this one is an exception's
    // text alone (no code, no resource), so the first blocked transition was not read from the resource.
    const transition = await events(`goal_id = ? AND check_id = 'FIRST_BLOCKED_TRANSITION'`, [goalB]);
    expect(transition.map((e) => e.kind)).toEqual(expect.arrayContaining(['CHECKED', 'DETECTED']));
    const { detectWeaknesses } = await import('../server/services/improvement/loop.ts');
    expect((await detectWeaknesses(new Date())).some((w) => w.key.startsWith(`FAILURE:${goalB}:UNFAMILIAR:`))).toBe(true);
  }, 240_000);

  it('a restart preserves the goal and the lesson; both reports show what the memory did', async () => {
    const { flushChecks } = await import('../server/repos/failureMemory.ts');
    await flushChecks();
    await openDb(dbFile);
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    // The goal survived, and its planning continues where it was.
    expect((await svc.currentContract(goalA))!.terms.targetCents).toBe(300_000);
    await svc.continuePlanning(goalA);
    const { planningReport } = await import('../server/services/planning/planningMeter.ts');
    const report = await planningReport(goalA, new Date(), { poolReadBoundMs: 1_000 });
    expect(report.failureMemory.prevented).toBeGreaterThan(0);
    expect(report.failureMemory.checksExecuted).toBeGreaterThan(0);
    expect(report.failureMemory.resumedWork).toHaveLength(1);
    expect(report.failureMemory.verified).toBeGreaterThan(0);
    expect(report.failureMemory.lessonsConsulted).toEqual(expect.arrayContaining(['M-INHERITED-CONSTRAINT', 'M-PRODUCER-CONSUMER']));
    // Every check this goal's planning path reached is counted as invoked — none of these stays in `neverInvoked`:
    // the report itself is read against the database's pressure (M-DB-CONTENTION, §63).
    for (const id of ['PRESSURE_DEFERRAL@MONITORING/PLANNING', 'SCOPE_MATCH_AT_GATE@ACCEPTANCE/PLANNING', 'PRICE_IS_A_PURCHASE@ACCEPTANCE/PLANNING']) {
      expect(report.failureMemory.neverInvoked, id).not.toContain(id);
    }
    const { researchReport } = await import('../server/services/research/researchOperation.ts');
    const research = await researchReport(goalA);
    expect(research.failureMemory.checksExecuted).toBeGreaterThan(0);
    expect(research.failureMemory.lessonsConsulted).toEqual(expect.arrayContaining(['M-INHERITED-CONSTRAINT', 'M-QUANTITY-MEANING']));
    // Goal B's unfamiliar defect is unrepaired, so it is reported unresolved — and it is not hidden: B's own report
    // still meets it, until engineering repairs the record reader.
    await expect(researchReport(goalB)).rejects.toThrow(/not iterable/);
    const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
    const { failureMemoryReport } = await import('../server/domain/failureMemory.ts');
    const forB = failureMemoryReport(await listFailureEvents({ goalId: goalB }), { cycle: 'RESEARCH', goalId: goalB });
    expect(forB.unresolved.some((u) => u.goalId === goalB && u.classification === 'BROKEN_SOFTWARE_OR_HANDOFF')).toBe(true);
    // The lesson is code, not a row: after the restart it is still applied at the same decision.
    const { lessonsFor } = await import('../server/domain/failureMemory.ts');
    expect(lessonsFor('ACCEPTANCE', 'RESEARCH').map((l) => l.check.id)).toContain('PRICE_IS_A_PURCHASE');
  }, 300_000);
});
