/**
 * Recorded failure class FAILURE:wst_*:M-INHERITED-CONSTRAINT:CONTRACT_TERMS_SOURCED (production, 2026-12-01, goal
 * wst_5e3a85b8ae854e2a9cc4): the stored goal's exclusions grew after its planning contract was established
 * (WEBSITE_REPAIR and DOMAIN_SPECULATION), nothing restated the contract, and every pass recorded the stale contract as
 * a Brain defect. The planning loop now carries the stored exclusions into the next contract version — a narrowing
 * only — before it checks the terms, and a contract that drops a stored exclusion is still refused.
 *
 * On Brain's real services (the planning bench's migrated template), in a throwaway database. The goal's stored words
 * are edited in that database to stand in for the record gaining exclusions after the contract was set.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlanExecutor } from '../server/domain/planReady.ts';
import { contractMismatches, storedExclusionsMissing } from '../server/domain/sessionPlanning.ts';

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'inherited-exclusions-author', model: 'claude-opus-5-5' };

let dir = '';
let world: { projectId: string; userId: string };

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inherited-exclusions-'));
  const { buildTemplate, proveDeliverables } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const file = path.join(dir, 'ie.db');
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

const terms = (over: Record<string, unknown> = {}) => ({
  targetCents: 300_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30,
  totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, exposureCapCents: 50_000,
  proofCondition: 'two paid orders from distinct buyers', ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN',
  exclusions: [] as string[], evidenceExclusions: [] as string[], ...over,
});

/** A NO_PLAN revision on a contract: the smallest revision `submitRevision` records. */
function noPlan(goalId: string, digest: string) {
  return {
    goalId, contractDigest: digest, parentRevisionId: null, stance: 'NO_PLAN' as const,
    strategy: { title: 'no plan', opportunityIds: [], why: 'no weighed opening reaches the target inside the limits' },
    alternatives: [{ title: 'do nothing', why: 'collects nothing' }],
    steps: [], cash: [], proofDay: null, quantities: [], sources: [], validation: null,
    noPlan: { decisiveGap: 'the buyers’ conversion is unmeasured', resolution: 'measure it', decisiveLinks: ['CONVERSION'], basis: 'MISSING_EVIDENCE' },
    reach: null, answers: [], chain: [], resolves: ['CONVERSION'],
  } as never;
}

async function detected(goalId: string) {
  const { flushChecks } = await import('../server/repos/failureMemory.ts');
  await flushChecks();
  const { getDb } = await import('../server/db/database.ts');
  return getDb().all<{ kind: string; detail: string | null }>(`SELECT kind, detail FROM failure_events WHERE goal_id = ? AND kind = 'DETECTED' AND check_id = 'CONTRACT_TERMS_SOURCED'`, [goalId]);
}

describe('storedExclusionsMissing', () => {
  it('is the exclusion rule contractMismatches applies: missing and unexplained only', () => {
    expect(storedExclusionsMissing({ exclusions: ['A'] }, { exclusions: ['A', 'B', 'B'] })).toEqual(['B']);
    expect(storedExclusionsMissing({ exclusions: [] }, { exclusions: ['B'] }, { exclusions: 'the owner lifted it' })).toEqual([]);
    expect(storedExclusionsMissing({ exclusions: ['A'] }, {})).toEqual([]);
  });
});

describe('a stored exclusion added after the contract was established', () => {
  it('is carried into the next contract version, the check records no defect, and dropping one is still refused', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createGoal } = await import('../server/services/goals/decide.ts');
    const { updateWorkstream, getWorkstream } = await import('../server/repos/register.ts');
    const { exclusionsIn } = await import('../server/services/cash/exclusions.ts');
    const words = 'Collect $3,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200. No Upwork or public freelance bidding.';
    const g = await createGoal({ projectId: world.projectId, objective: words, actorRef: `person:${world.userId}`, userId: world.userId });
    if (!g.ok) throw new Error(`goal not created: ${g.reason}`);
    const goalId = g.goal.id;
    const before = (await svc.storedTerms(goalId)).exclusions ?? [];
    expect(before).toContain('FREELANCE_BIDDING');
    const v1 = await svc.establishContract({ goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-12-01' }, terms: terms({ exclusions: before }) as never, actor: AUTHOR });
    expect(v1.contract.version).toBe(1);
    // A revision built on v1: the carried narrowing must invalidate it, because it may propose what the goal now excludes.
    await svc.submitRevision({ revision: noPlan(goalId, v1.contract.digest), actor: AUTHOR, today: '2026-12-01' });
    const recorded = await svc.revisions(goalId);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.contractDigest).toBe(v1.contract.digest);
    const builtId = recorded[0]!.revisionId;

    // The stored goal gains WEBSITE_REPAIR and DOMAIN_SPECULATION after the contract (stands in for the record growing).
    const added = 'No broken-website repair plays. No high-priced domain speculation.';
    expect(exclusionsIn(added)).toEqual(expect.arrayContaining(['WEBSITE_REPAIR', 'DOMAIN_SPECULATION']));
    const goal = await getWorkstream(goalId);
    await updateWorkstream(goalId, { intent: `${goal!.intent}\n${added}` });
    const stored = await svc.storedTerms(goalId);
    expect(stored.exclusions).toEqual(expect.arrayContaining(['FREELANCE_BIDDING', 'WEBSITE_REPAIR', 'DOMAIN_SPECULATION']));

    // Without the carry, the recorded failure: both exclusions reported unsourced.
    const stale = contractMismatches(v1.contract.terms, stored, v1.contract.explanations);
    expect(stale).toEqual(expect.arrayContaining([
      'exclusions: the stored goal excludes WEBSITE_REPAIR; the contract must keep it',
      'exclusions: the stored goal excludes DOMAIN_SPECULATION; the contract must keep it',
    ]));

    // The planning pass carries them, then checks the terms.
    await svc.continuePlanning(goalId);
    const current = await svc.currentContract(goalId);
    expect(current!.version).toBe(2);
    expect(current!.terms.exclusions).toEqual(expect.arrayContaining(['FREELANCE_BIDDING', 'WEBSITE_REPAIR', 'DOMAIN_SPECULATION']));
    // A narrowing only: no prior exclusion removed, no other term changed, and the explanation sits on the change, not in `explanations`.
    for (const x of v1.contract.terms.exclusions) expect(current!.terms.exclusions).toContain(x);
    expect({ ...current!.terms, exclusions: [] }).toEqual({ ...v1.contract.terms, exclusions: [] });
    expect(current!.explanations).toEqual(v1.contract.explanations);
    expect(current!.changes?.map((c) => c.term)).toEqual(['exclusions']);
    expect(current!.changes?.[0]?.why).toMatch(/stored goal record/);
    expect(contractMismatches(current!.terms, await svc.storedTerms(goalId), current!.explanations)).toEqual([]);
    expect(await detected(goalId)).toEqual([]);
    // The side effect is stated, not silent: the revision built on v1 is recorded as invalidated by v2.
    const { listWorkstreamEvents } = await import('../server/repos/register.ts');
    const invalidations = (await listWorkstreamEvents(goalId)).filter((e) => e.kind === svc.PLANNING_EVENTS.invalidated);
    expect(invalidations).toHaveLength(1);
    expect(invalidations[0]!.detail as { revisions: string[]; from: string; to: string }).toMatchObject({ revisions: [builtId], from: v1.contract.digest, to: current!.digest });

    // Idempotent: a second pass adds nothing, starts no new version and invalidates nothing.
    expect(await svc.carryStoredExclusions(goalId)).toEqual({ added: [], version: 2, invalidated: [] });
    await svc.continuePlanning(goalId);
    expect((await svc.currentContract(goalId))!.version).toBe(2);

    // The gate is unchanged: a contract that explicitly drops a stored exclusion is still refused.
    await expect(svc.establishContract({ goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 't2', at: '2026-12-02' }, terms: terms({ exclusions: ['FREELANCE_BIDDING', 'WEBSITE_REPAIR'] }) as never, actor: AUTHOR }))
      .rejects.toThrow(/the stored goal excludes DOMAIN_SPECULATION; the contract must keep it/);
  }, 240_000);
});

describe('two callers carrying the same stored exclusion at once', () => {
  it('record exactly one next contract version (continuePlanning and runResearchFunnel both carry)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createGoal } = await import('../server/services/goals/decide.ts');
    const { updateWorkstream, getWorkstream, workstreamEventsOfKind } = await import('../server/repos/register.ts');
    const { PLANNING_EVENTS } = svc;
    const words = 'Collect $4,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200. No Upwork or public freelance bidding.';
    // One live target per figure per ledger: the earlier test's goal is cancelled first (throwaway database).
    const { getDb } = await import('../server/db/database.ts');
    await getDb().run(`UPDATE workstreams SET cancelled_at = ? WHERE project_id = ? AND cancelled_at IS NULL`, [new Date().toISOString(), world.projectId]);
    const g = await createGoal({ projectId: world.projectId, objective: words, actorRef: `person:${world.userId}`, userId: world.userId });
    if (!g.ok) throw new Error(`goal not created: ${g.reason}`);
    const goalId = g.goal.id;
    const before = (await svc.storedTerms(goalId)).exclusions ?? [];
    const v1 = await svc.establishContract({ goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-12-01' }, terms: terms({ targetCents: 400_000, exclusions: before }) as never, actor: AUTHOR });
    await svc.submitRevision({ revision: noPlan(goalId, v1.contract.digest), actor: AUTHOR, today: '2026-12-01' });
    const builtId = (await svc.revisions(goalId))[0]!.revisionId;
    const goal = await getWorkstream(goalId);
    await updateWorkstream(goalId, { intent: `${goal!.intent}\nNo broken-website repair plays. No high-priced domain speculation.` });

    const results = await Promise.all([svc.carryStoredExclusions(goalId), svc.carryStoredExclusions(goalId), svc.carryStoredExclusions(goalId)]);
    expect(results.every((r) => r.version === 2 && !r.refused)).toBe(true);
    // The caller that recorded v2 is told which revision it invalidated; the others, which found nothing to carry, are told none.
    expect(results.map((r) => r.invalidated).sort((a, b) => b.length - a.length)).toEqual([[builtId], [], []]);
    const contracts = await workstreamEventsOfKind(goalId, PLANNING_EVENTS.contract, '1970-01-01T00:00:00.000Z', 100);
    expect(contracts.map((e) => (e.detail['contract'] as { version: number }).version).sort()).toEqual([1, 2]);
    expect((await svc.currentContract(goalId))!.version).toBe(2);
  }, 240_000);
});

describe('a carry establishContract refuses for another reason', () => {
  it('is reported with its reason by both callers, and the terms check still records the mismatch', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { runResearchFunnel } = await import('../server/services/research/researchOperation.ts');
    const { createGoal } = await import('../server/services/goals/decide.ts');
    const { updateWorkstream, getWorkstream } = await import('../server/repos/register.ts');
    const { getDb } = await import('../server/db/database.ts');
    const { vi } = await import('vitest');
    await getDb().run(`UPDATE workstreams SET cancelled_at = ? WHERE project_id = ? AND cancelled_at IS NULL`, [new Date().toISOString(), world.projectId]);
    const words = 'Collect $6,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200. No Upwork or public freelance bidding.';
    const g = await createGoal({ projectId: world.projectId, objective: words, actorRef: `person:${world.userId}`, userId: world.userId });
    if (!g.ok) throw new Error(`goal not created: ${g.reason}`);
    const goalId = g.goal.id;
    const before = (await svc.storedTerms(goalId)).exclusions ?? [];
    await svc.establishContract({ goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-12-01' }, terms: terms({ targetCents: 600_000, exclusions: before }) as never, actor: AUTHOR });
    // The record gains exclusions and also a different window, so the narrowed contract no longer matches the goal.
    const goal = await getWorkstream(goalId);
    await updateWorkstream(goalId, { intent: `${goal!.intent}\nNo broken-website repair plays. No high-priced domain speculation.` });
    await getDb().run(`UPDATE workstreams SET execution_window_days = 45 WHERE id = ?`, [goalId]);
    expect((await svc.storedTerms(goalId)).windowDays).toBe(45);

    const direct = await svc.carryStoredExclusions(goalId);
    expect(direct.added).toEqual([]);
    expect(direct.version).toBe(1);
    expect(direct.refused).toMatch(/the contract does not match the goal/);

    const warned: string[] = [];
    const r = await svc.carryStoredExclusionsReported(goalId, 'planning', (m) => warned.push(m));
    expect(r?.refused).toBe(direct.refused);
    expect(warned).toEqual([`[planning] carrying stored exclusions into goal ${goalId}'s contract was refused: ${direct.refused}`]);

    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await svc.continuePlanning(goalId);
      await runResearchFunnel(goalId);
      const lines = spy.mock.calls.map((c) => c.map(String).join(' '));
      expect(lines).toContain(`[planning] carrying stored exclusions into goal ${goalId}'s contract was refused: ${direct.refused}`);
      expect(lines).toContain(`[research] carrying stored exclusions into goal ${goalId}'s contract was refused: ${direct.refused}`);
    } finally {
      spy.mockRestore();
    }
    // Reporting is not a pass: the contract is unchanged and the mismatch is still recorded as a defect.
    expect((await svc.currentContract(goalId))!.version).toBe(1);
    expect((await detected(goalId)).length).toBeGreaterThan(0);
  }, 240_000);
});
