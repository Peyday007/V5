/**
 * FAILURE:wst_5e3a85b8ae854e2a9cc4:M-INHERITED-CONSTRAINT:CONTRACT_TERMS_SOURCED, reproduced on Brain's real services.
 *
 * Production, 2026-12-01 → 12-08: a goal whose own words exclude broken-website repair and domain speculation had a live
 * contract recorded without those exclusions. CONTRACT_TERMS_SOURCED detected "the stored goal excludes WEBSITE_REPAIR;
 * the contract must keep it" (and DOMAIN_SPECULATION) on every cycle, 99 times on unchanged input, because the
 * continuation's self-correction (`correctContractDrift`) repaired only invented numbers and never wrote a dropped
 * exclusion back. This test writes such a legacy contract row (SYNTHETIC, in a throwaway database: establishContract
 * would refuse it today) and proves the continuation restores the goal's exclusions append-only, the check then passes,
 * and an exclusion a person explicitly explained away is left as the person set it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let dir = '';
let world: { projectId: string; userId: string };

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-exclusions-'));
  const { buildTemplate } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const file = path.join(dir, 'fm.db');
  fs.copyFileSync(t.file, file);
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: file });
  world = { projectId: t.projectId, userId: t.userId };
}, 180_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

const objective = (thousands: number) => `Collect $${thousands},000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200. No broken-website repair plays and no domain speculation.`;
const OBJECTIVE = objective(3);
const terms = (over: Record<string, unknown> = {}) => ({
  targetCents: 300_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30,
  totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, exposureCapCents: 50_000,
  proofCondition: 'two paid orders from distinct buyers', ownerHoursPerWeek: null, ownerPhysicalWork: 'UNSTATED',
  exclusions: [] as string[], evidenceExclusions: [] as string[], ...over,
});

async function goalFrom(objective: string): Promise<string> {
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const r = await createGoal({ projectId: world.projectId, objective, actorRef: `person:${world.userId}`, userId: world.userId });
  if (!r.ok) throw new Error(`goal not created: ${r.reason}`);
  return r.goal.id;
}

/** SYNTHETIC legacy row: a contract recorded before the goal's words were read for exclusions. */
async function legacyContract(goalId: string, explanations: Record<string, string> = {}, thousands = 3) {
  const svc = await import('../server/services/planning/sessionPlanning.ts');
  const { contractDigest } = await import('../server/domain/sessionPlanning.ts');
  const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
  const t = terms({ targetCents: thousands * 100_000 });
  const words = objective(thousands);
  const contract = { goalId, words, source: { kind: 'OWNER_MESSAGE', ref: 'legacy', at: '2026-11-30' }, terms: t, explanations, version: 1, digest: contractDigest({ goalId, words, terms: t as never }) };
  await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.contract, summary: 'legacy contract v1', detail: { contract, previous: null }, actorRef: 'test:legacy' });
}

async function mismatches(goalId: string): Promise<string[]> {
  const svc = await import('../server/services/planning/sessionPlanning.ts');
  const { contractMismatches } = await import('../server/domain/sessionPlanning.ts');
  const c = (await svc.currentContract(goalId))!;
  return contractMismatches(c.terms, await svc.storedTerms(goalId), c.explanations);
}

describe('M-INHERITED-CONSTRAINT: a live contract that dropped the goal\'s exclusions is corrected, not re-detected forever', () => {
  it('reproduces the recorded failure, restores the exclusions append-only, and the check passes afterwards', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const goal = await goalFrom(OBJECTIVE);
    const stored = await svc.storedTerms(goal);
    expect(stored.exclusions).toEqual(expect.arrayContaining(['WEBSITE_REPAIR', 'DOMAIN_SPECULATION']));
    await legacyContract(goal);

    // The recorded failure class, verbatim in shape.
    const before = await mismatches(goal);
    expect(before).toContain('exclusions: the stored goal excludes WEBSITE_REPAIR; the contract must keep it');
    expect(before).toContain('exclusions: the stored goal excludes DOMAIN_SPECULATION; the contract must keep it');

    const fixed = await svc.correctContractDrift(goal);
    expect(fixed).toMatchObject({ from: 1, to: 2, nulled: [] });
    expect(fixed!.restored).toEqual(expect.arrayContaining(['WEBSITE_REPAIR', 'DOMAIN_SPECULATION']));
    expect(await mismatches(goal)).toEqual([]);

    // Append-only: version 1 stays as history; the live one carries the exclusions with Brain's stated reason.
    const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
    const history = (await workstreamEventsOfKind(goal, svc.PLANNING_EVENTS.contract, '1970-01-01T00:00:00.000Z', 50)).reverse()
      .map((e) => e.detail['contract'] as { version: number; terms: { exclusions: string[] } });
    expect(history.map((c) => c.version)).toEqual([1, 2]);
    expect(history[0]!.terms.exclusions).toEqual([]);
    const live = (await svc.currentContract(goal))!;
    expect(live.terms.exclusions).toEqual(expect.arrayContaining(['WEBSITE_REPAIR', 'DOMAIN_SPECULATION']));
    expect(live.explanations.exclusions).toMatch(new RegExp(`^${svc.RESTORED_FROM_GOAL.replace(/[()]/g, '\\$&')}`));

    // Unchanged input does not repeat: a second continuation changes nothing, and the assignment check records no detection.
    expect(await svc.correctContractDrift(goal)).toBeNull();
    const { resetFailureMemoryThrottles, termsSourcedAtAssignment } = await import('../server/services/failureMemory/cycles.ts');
    resetFailureMemoryThrottles();
    await termsSourcedAtAssignment('PLANNING', goal, world.projectId, 'test');
    const { flushChecks } = await import('../server/repos/failureMemory.ts');
    await flushChecks();
    const { getDb } = await import('../server/db/database.ts');
    const detected = await getDb().all<{ n: number }>(`SELECT COUNT(*) AS n FROM failure_events WHERE goal_id = ? AND kind = 'DETECTED' AND check_id = 'CONTRACT_TERMS_SOURCED'`, [goal] as never);
    expect(detected[0]!.n).toBe(0);
    // One live money target per ledger: put this goal away so the next case can state its own.
    const { archiveWorkstream } = await import('../server/repos/register.ts');
    await archiveWorkstream(goal, 'test case finished');
  }, 240_000);

  it('leaves an exclusion a person explicitly explained away as the person set it', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const goal = await goalFrom(objective(4));
    await legacyContract(goal, { exclusions: 'the owner later allowed website repair and domain resale for this goal' }, 4);
    expect(await svc.correctContractDrift(goal)).toBeNull();
    expect((await svc.currentContract(goal))!.terms.exclusions).toEqual([]);
  }, 240_000);
});
