/**
 * FAILURE:wst_5e3a85b8ae854e2a9cc4:M-INHERITED-CONSTRAINT:CONTRACT_TERMS_SOURCED — the recorded failure class.
 *
 * A goal's contract was written before its stored record stated two exclusions (WEBSITE_REPAIR, DOMAIN_SPECULATION).
 * `contractMismatches` refused the unchanged contract on every planning continuation and research pass ("exclusions:
 * the stored goal excludes …; the contract must keep it", 209 recurrences) and nothing repaired it, because the
 * contract's owner (`correctContractDrift`) only nulled unsourced numbers. The correction now carries the stored goal's
 * own limits into the contract, append-only, and leaves an explained difference alone.
 *
 * SYNTHETIC FAULT INJECTION, isolated to this test's throwaway database and labelled where it happens: the stored goal's
 * outcome is rewritten after the contract was established, standing in for a goal whose record came to state an
 * exclusion its contract never carried. Nothing here touches production.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PlanExecutor } from '../server/domain/planReady.ts';

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'fmx-author', model: 'claude-opus-5-5' };
const SOURCE = { kind: 'OWNER_MESSAGE', ref: 't', at: '2026-12-14' };
/** One goal per figure per ledger: each case states its own target. */
const objective = (dollars: number) => `Collect $${dollars.toLocaleString('en-US')} in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200.`;
const EXCLUDING = 'No website repair plays and no domain speculation.';

let dir = '';
let world: { projectId: string; userId: string };

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'failure-memory-exclusions-'));
  const { buildTemplate } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const dbFile = path.join(dir, 'fmx.db');
  fs.copyFileSync(t.file, dbFile);
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: dbFile });
  world = { projectId: t.projectId, userId: t.userId };
}, 180_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

const terms = (dollars: number, over: Record<string, unknown> = {}) => ({
  targetCents: dollars * 100, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30,
  totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, exposureCapCents: 50_000,
  proofCondition: 'two paid orders from distinct buyers', ownerHoursPerWeek: null, ownerPhysicalWork: 'UNSTATED',
  exclusions: [], evidenceExclusions: [], ...over,
});

async function goalFrom(objective: string): Promise<string> {
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const r = await createGoal({ projectId: world.projectId, objective, actorRef: `person:${world.userId}`, userId: world.userId });
  if (!r.ok) throw new Error(`goal not created: ${r.reason}`);
  return r.goal.id;
}

/** One live cash goal per ledger: each case archives its goal so the next can be created on the same project. */
afterEach(async () => {
  const { getDb } = await import('../server/db/database.ts');
  await getDb().run(`UPDATE workstreams SET archived_at = ?, archived_reason = 'test case finished' WHERE archived_at IS NULL AND (project_id = ? OR target_project_id = ?)`, [new Date().toISOString(), world.projectId, world.projectId]);
});

/** SYNTHETIC FAULT INJECTION: the stored record comes to state limits the already-established contract never carried. */
async function storedGoalNowStates(goalId: string, words: string): Promise<void> {
  const { getDb } = await import('../server/db/database.ts');
  await getDb().run(`UPDATE workstreams SET outcome = ? WHERE id = ?`, [words, goalId]);
}

async function detected(goalId: string) {
  const { flushChecks } = await import('../server/repos/failureMemory.ts');
  await flushChecks();
  const { getDb } = await import('../server/db/database.ts');
  return getDb().all<{ detail: string | null }>(`SELECT detail FROM failure_events WHERE goal_id = ? AND kind = 'DETECTED' AND check_id = 'CONTRACT_TERMS_SOURCED'`, [goalId]);
}

describe('a contract that lacks the stored goal’s own limits is repaired, not re-detected', () => {
  it('reproduces the recorded mismatch, then carries both exclusions into a new contract version', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { contractMismatches } = await import('../server/domain/sessionPlanning.ts');
    const goalId = await goalFrom(objective(3_000));
    const v1 = await svc.establishContract({ goalId, words: objective(3_000), source: SOURCE as never, terms: terms(3_000) as never, actor: AUTHOR });
    await storedGoalNowStates(goalId, EXCLUDING);

    // The recorded failure, verbatim in shape: the unchanged contract is refused for both exclusions.
    const stored = await svc.storedTerms(goalId);
    expect(stored.exclusions).toEqual(expect.arrayContaining(['WEBSITE_REPAIR', 'DOMAIN_SPECULATION']));
    const before = contractMismatches(v1.contract.terms, stored, v1.contract.explanations);
    expect(before).toContain('exclusions: the stored goal excludes WEBSITE_REPAIR; the contract must keep it');
    expect(before).toContain('exclusions: the stored goal excludes DOMAIN_SPECULATION; the contract must keep it');

    const fixed = await svc.correctContractDrift(goalId);
    expect(fixed).not.toBeNull();
    expect(fixed!.added).toEqual(expect.arrayContaining(['exclusions:WEBSITE_REPAIR', 'exclusions:DOMAIN_SPECULATION']));
    expect(fixed!.to).toBeGreaterThan(fixed!.from);

    const now = (await svc.currentContract(goalId))!;
    expect(now.version).toBe(fixed!.to);
    expect(now.terms.exclusions).toEqual(expect.arrayContaining(['WEBSITE_REPAIR', 'DOMAIN_SPECULATION']));
    // The change is explained, and marked as Brain's own carry rather than a person's explanation.
    expect(String(now.explanations?.exclusions ?? '').startsWith(svc.CARRIED_FROM_STORED_GOAL)).toBe(true);
    expect(contractMismatches(now.terms, await svc.storedTerms(goalId), now.explanations)).toEqual([]);
    // Idempotent: a repaired contract is not re-established.
    expect(await svc.correctContractDrift(goalId)).toBeNull();

    // The assignment check at the research funnel's entry point finds nothing to detect on the repaired contract.
    const { termsSourcedAtAssignment } = await import('../server/services/failureMemory/cycles.ts');
    await termsSourcedAtAssignment('RESEARCH', goalId, world.projectId, 'research_funnel');
    await termsSourcedAtAssignment('PLANNING', goalId, world.projectId, 'continue_planning');
    expect(await detected(goalId)).toEqual([]);

    // Brain's own explanation never silences a limit the stored goal states later: it is carried in on the next pass.
    await storedGoalNowStates(goalId, `${EXCLUDING} No Upwork or public freelance bidding.`);
    const later = await svc.correctContractDrift(goalId);
    expect(later?.added).toEqual(['exclusions:FREELANCE_BIDDING']);
    expect((await svc.currentContract(goalId))!.terms.exclusions).toEqual(expect.arrayContaining(['WEBSITE_REPAIR', 'DOMAIN_SPECULATION', 'FREELANCE_BIDDING']));
  }, 120_000);

  it('carries a stored ban on owner physical work into the contract', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const goalId = await goalFrom(objective(4_000));
    await svc.establishContract({ goalId, words: objective(4_000), source: SOURCE as never, terms: terms(4_000) as never, actor: AUTHOR });
    await storedGoalNowStates(goalId, 'The owner does no physical work.');
    const stored = await svc.storedTerms(goalId);
    if (stored.ownerPhysicalWork !== 'FORBIDDEN') return expect.fail(`the reader did not read the ban: ${stored.ownerPhysicalWork}`);
    const fixed = await svc.correctContractDrift(goalId);
    expect(fixed?.added).toContain('ownerPhysicalWork:FORBIDDEN');
    expect((await svc.currentContract(goalId))!.terms.ownerPhysicalWork).toBe('FORBIDDEN');
  }, 120_000);

  it('leaves an explained exclusion difference as it is', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const goalId = await goalFrom(objective(5_000));
    const v1 = await svc.establishContract({ goalId, words: objective(5_000), source: SOURCE as never, terms: terms(5_000) as never, explanations: { exclusions: 'the owner lifted these exclusions for this goal in writing' } as never, actor: AUTHOR });
    await storedGoalNowStates(goalId, EXCLUDING);
    expect(await svc.correctContractDrift(goalId)).toBeNull();
    expect((await svc.currentContract(goalId))!.version).toBe(v1.contract.version);
  }, 120_000);
});
