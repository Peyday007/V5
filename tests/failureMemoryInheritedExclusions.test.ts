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

    // Idempotent: a second pass adds nothing and starts no new version.
    expect(await svc.carryStoredExclusions(goalId)).toEqual({ added: [], version: 2 });
    await svc.continuePlanning(goalId);
    expect((await svc.currentContract(goalId))!.version).toBe(2);

    // The gate is unchanged: a contract that explicitly drops a stored exclusion is still refused.
    await expect(svc.establishContract({ goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 't2', at: '2026-12-02' }, terms: terms({ exclusions: ['FREELANCE_BIDDING', 'WEBSITE_REPAIR'] }) as never, actor: AUTHOR }))
      .rejects.toThrow(/the stored goal excludes DOMAIN_SPECULATION; the contract must keep it/);
  }, 240_000);

  it('a carry the contract refuses for another reason is reported on the goal, once per reason, and the check still records the defect', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { createGoal } = await import('../server/services/goals/decide.ts');
    const { updateWorkstream, getWorkstream, workstreamEventsOfKind } = await import('../server/repos/register.ts');
    // One cash figure counted by two live goals on one ledger is refused (createGoal): the previous case's goal is archived.
    const { getDb } = await import('../server/db/database.ts');
    const { archiveWorkstream } = await import('../server/repos/register.ts');
    for (const row of await getDb().all<{ id: string }>(`SELECT id FROM workstreams WHERE target_project_id = ? AND archived_at IS NULL AND cancelled_at IS NULL`, [world.projectId])) await archiveWorkstream(row.id, 'test: one live cash goal per ledger');
    const words = 'Collect $4,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200.';
    const g = await createGoal({ projectId: world.projectId, objective: words, actorRef: `person:${world.userId}`, userId: world.userId });
    if (!g.ok) throw new Error(`goal not created: ${g.reason}`);
    const goalId = g.goal.id;
    expect((await svc.storedTerms(goalId)).ownerPhysicalWork).toBe('UNSTATED');
    await svc.establishContract({ goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-12-01' }, terms: terms({ targetCents: 400_000, ownerPhysicalWork: 'UNSTATED', exclusions: (await svc.storedTerms(goalId)).exclusions ?? [] }) as never, actor: AUTHOR });

    // The record gains an exclusion and, in the same edit, forbids owner physical work: the carry alone cannot satisfy the
    // contract check (it narrows exclusions only, never another term), so establishContract refuses it.
    const goal = await getWorkstream(goalId);
    await updateWorkstream(goalId, { intent: `${goal!.intent}\nNo high-priced domain speculation. No physical work by the owner.` });
    const stored = await svc.storedTerms(goalId);
    expect(stored.exclusions).toContain('DOMAIN_SPECULATION');
    expect(stored.ownerPhysicalWork).toBe('FORBIDDEN');

    const r = await svc.carryStoredExclusions(goalId);
    expect(r.added).toEqual([]);
    expect(r.version).toBe(1);
    expect(r.refused).toMatch(/ownerPhysicalWork/);
    const refusals = async () => workstreamEventsOfKind(goalId, svc.PLANNING_EVENTS.carryRefused, '1970-01-01T00:00:00.000Z', 50);
    expect(await refusals()).toHaveLength(1);
    const [row] = await refusals();
    expect(row!.detail).toMatchObject({ missing: ['DOMAIN_SPECULATION'], contractVersion: 1 });
    expect(String(row!.detail['refused'])).toMatch(/ownerPhysicalWork/);

    // Through both entry points' path: the planning pass reports the same refusal without a second row, the contract is
    // unchanged, and the check still records the unsourced terms as a defect (nothing is hidden).
    await svc.continuePlanning(goalId);
    expect(await refusals()).toHaveLength(1);
    expect((await svc.currentContract(goalId))!.version).toBe(1);
    const found = await detected(goalId);
    expect(found.length).toBeGreaterThan(0);
    expect(found.map((f) => f.detail ?? '').join(' ')).toMatch(/DOMAIN_SPECULATION/);
  }, 240_000);
});
