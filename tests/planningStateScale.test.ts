/**
 * A goal whose planning record has grown large: production, 2026-12-16, goal wst_2e937999ee3e4a83a7bb (53 revisions,
 * 162 openings a revision must account for, 134 open problems). `brain_planning_state` never answered within the 60 s
 * MCP timeout, and `brain_planning_context` arrived with "mustAccount: only the first 81 of 162 shown" and "revisions:
 * only the first 14 of 53 shown" — the parent revision a PLAN_CONTINUE payload named was not among them — so no worker
 * could build a revision that accounts for every opening and names its parent
 * (OPERATOR:RECURRING_OPERATIONAL_FAILURE:da7d0c41eae19c32).
 *
 * The record is replayed from workstream events, so the fixture writes those events at production's shape and size and
 * reads them back through the real service.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlanExecutor } from '../server/domain/planReady.ts';

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'scale-session-author', model: 'claude-opus-5-5' };
const REVISIONS = 53;
const OPENINGS = 162;
const PROBLEMS = 134;
/** The MCP client's timeout. A read must finish far inside it, so the bound asserted is a small fraction of it. */
const MCP_TIMEOUT_MS = 60_000;
const BOUND_MS = 10_000;
const APP_BUDGET = 40 * 1024;

let dir = '';
let goalId = '';
const ids = Array.from({ length: OPENINGS }, (_, i) => `cop_scale_${String(i).padStart(4, '0')}`);
const revIds = Array.from({ length: REVISIONS }, (_, i) => `rev_scale_${String(i).padStart(4, '0')}`);
const long = (n: number, tag: string) => `${tag} `.padEnd(n, 'evidence text ');

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planning-scale-'));
  const { buildTemplate } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const dbFile = path.join(dir, 'scale.db');
  fs.copyFileSync(t.file, dbFile);
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: dbFile });
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const g = await createGoal({ projectId: t.projectId, objective: 'Collect $10,000 in customer payments within 30 days. Maximum total spending: $1,000.', actorRef: `person:${t.userId}`, userId: t.userId });
  if (!g.ok) throw new Error(`goal not created: ${g.reason}`);
  goalId = g.goal.id;
  const svc = await import('../server/services/planning/sessionPlanning.ts');
  const c = await svc.establishContract({
    goalId, words: 'Collect $10,000 in customer payments within 30 days. Maximum total spending: $1,000.', source: { kind: 'OWNER_MESSAGE', ref: 'scale', at: '2026-12-01' },
    terms: { targetCents: 1_000_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30, totalSpendCapCents: 100_000, preProofSpendCapCents: 100_000, exposureCapCents: 100_000, proofCondition: 'paid orders', ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [] } as never,
    actor: AUTHOR,
  });
  const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
  const at = (i: number, s = 0) => new Date(Date.UTC(2026, 11, 2, 0, i, s)).toISOString();
  // Brain's planner weighed every opening: the reading `mustAccount` is read from.
  const weighed = ids.map((id, k) => ({ opportunityId: id, title: `Opening ${k}`, stage: 'WEIGHED', missing: ['CONVERSION', 'VOLUME'], links: [{ link: 'PRICE', ok: true, basis: long(300, id) }, { link: 'CONVERSION', ok: false, basis: long(300, id) }], card: { notes: long(1500, id) } }));
  const summary = { at: at(0), completed: true, verdict: 'NO_PLAN', summary: long(800, 'summary'), openings: weighed, excluded: [], scope: null, nextTest: null, inferred: [], committee: null };
  await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.brain, summary: 'planner reading', detail: { summary }, actorRef: 'test:planner', at: at(0) });
  for (let r = 0; r < REVISIONS; r++) {
    const revision = {
      revisionId: revIds[r], digest: `dg_${r}`, goalId, contractDigest: c.contract.digest, parentRevisionId: r ? revIds[r - 1] : null, stance: 'EXPERIMENT',
      author: AUTHOR, createdAt: at(r + 1), strategy: { title: `Strategy ${r}`, opportunityIds: ids.slice(0, 3), why: long(600, 'why') },
      chain: ids.slice(0, 81).map((id) => ({ opportunityId: id, missing: ['CONVERSION'], note: long(200, id) })),
      excluded: ids.slice(81).map((id) => ({ opportunityId: id, why: long(200, `outside scope ${id}`) })),
      steps: Array.from({ length: 12 }, (_, s) => ({ id: `s${s}`, kind: 'REACH', label: long(200, `step ${s}`), performer: 'BRAIN', costCents: 100 })),
    };
    await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.revision, summary: `revision ${r}`, detail: { revision }, actorRef: 'test', at: at(r + 1) });
    const problems = Array.from({ length: PROBLEMS }, (_, p) => ({ code: 'OPENING_UNACCOUNTED', detail: long(240, `problem ${p}`), ref: ids[p % OPENINGS] }));
    await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.check, summary: `check ${r}`, detail: { revisionId: revIds[r], digest: `dg_${r}`, contractDigest: c.contract.digest, problems, trace: null, brain: summary }, actorRef: 'test', at: at(r + 1, 30) });
  }
}, 300_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

const timed = async <T>(f: () => Promise<T>): Promise<{ value: T; ms: number }> => {
  const t0 = performance.now();
  const value = await f();
  return { value, ms: performance.now() - t0 };
};

describe('a goal with a large planning record (OPERATOR:RECURRING_OPERATIONAL_FAILURE:da7d0c41eae19c32)', () => {
  it('planningState answers well inside the MCP timeout', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { value, ms } = await timed(() => svc.planningState(goalId));
    console.info(`planningState: ${ms.toFixed(0)} ms over ${REVISIONS} revisions`);
    expect(value.revisions).toHaveLength(REVISIONS);
    expect(ms).toBeLessThan(Math.min(BOUND_MS, MCP_TIMEOUT_MS));
  }, 120_000);

  it('fitContext over the state at the app budget is fast and within budget', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const state = await svc.planningState(goalId);
    const { value, ms } = await timed(async () => svc.fitContext(state as unknown as Record<string, unknown>, APP_BUDGET));
    console.info(`fitContext(state, 40 KB): ${ms.toFixed(0)} ms from ${Buffer.byteLength(JSON.stringify(state))} bytes`);
    expect(Buffer.byteLength(JSON.stringify(value))).toBeLessThanOrEqual(APP_BUDGET);
    expect(ms).toBeLessThan(BOUND_MS);
  }, 120_000);

  it('planningContext answers inside the bound and keeps every mustAccount id and the parent revision', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { value: ctx, ms } = await timed(() => svc.planningContext(goalId));
    console.info(`planningContext: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(BOUND_MS);
    for (const budget of [svc.CONTEXT_BUDGET_BYTES, APP_BUDGET]) {
      const fit = svc.fitContext(ctx as unknown as Record<string, unknown>, budget) as typeof ctx;
      expect(Buffer.byteLength(JSON.stringify(fit))).toBeLessThanOrEqual(budget);
      expect([...fit.mustAccount].sort()).toEqual([...ids].sort());
      expect(fit.revisionCount).toBe(REVISIONS);
      // The parent a PLAN_CONTINUE payload names (its `revisionId`: the current revision) survives however far the history is cut.
      expect(fit.currentRevision).toMatchObject({ revisionId: revIds[REVISIONS - 1], parentRevisionId: revIds[REVISIONS - 2] });
    }
  }, 120_000);

  it('a revision built from those reads accounts for every opening (no OPENING_UNACCOUNTED)', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const { checkRevision } = await import('../server/domain/sessionPlanning.ts');
    const fit = svc.fitContext(await svc.planningContext(goalId) as unknown as Record<string, unknown>, APP_BUDGET) as Awaited<ReturnType<typeof svc.planningContext>>;
    const contract = await svc.currentContract(goalId);
    const [first, ...rest] = fit.mustAccount;
    const revision = (excluded: string[]) => ({
      goalId, contractDigest: contract!.digest, parentRevisionId: fit.currentRevision!.revisionId, stance: 'EXPERIMENT',
      strategy: { title: 'Test the first opening', opportunityIds: [first!], why: 'its price is evidenced' },
      chain: [{ opportunityId: first!, missing: ['CONVERSION'] }],
      excluded: excluded.map((opportunityId) => ({ opportunityId, why: 'outside the objective as its record states' })),
      alternatives: [], steps: [], cash: [], proofDay: null, quantities: [], sources: [], validation: { proof: 'two paid orders', stop: [], continue: [] }, noPlan: null, reach: null, answers: [],
    });
    const brain = { admittedOpportunityIds: [], accountFor: ids, integrity: [], completed: true, error: null };
    const unaccounted = (r: ReturnType<typeof revision>) => checkRevision(contract!, r as never, brain as never, '2026-12-17').filter((p) => p.code === 'OPENING_UNACCOUNTED');
    // Built only from the reads: every opening placed, parent named — the completeness check is satisfied.
    expect(unaccounted(revision(rest))).toEqual([]);
    // Control: the same revision missing the last opening the context listed is refused for exactly that opening.
    expect(unaccounted(revision(rest.slice(0, -1))).map((p) => p.at)).toEqual([rest[rest.length - 1]]);
  }, 120_000);
});

describe('fitContext stays linear in the size of what it cuts', () => {
  it('a multi-megabyte value with many nested lists fits the app budget quickly, each cut named', async () => {
    const { fitContext } = await import('../server/services/planning/sessionPlanning.ts');
    const big = {
      revisions: Array.from({ length: 120 }, (_, r) => ({ revisionId: `rev_${r}`, chain: Array.from({ length: 160 }, (_, i) => ({ opportunityId: `cop_${i}`, missing: ['CONVERSION', 'VOLUME'], note: 'n'.repeat(50) })) })),
      checks: Array.from({ length: 120 }, (_, r) => ({ revisionId: `rev_${r}`, problems: Array.from({ length: 140 }, (_, p) => ({ code: 'X', ref: `cop_${p}`, detail: 'd'.repeat(50) })) })),
    };
    expect(Buffer.byteLength(JSON.stringify(big))).toBeGreaterThan(3_000_000);
    const t0 = performance.now();
    const fit = fitContext(big, APP_BUDGET);
    const ms = performance.now() - t0;
    console.info(`fitContext(${Buffer.byteLength(JSON.stringify(big))} bytes, 40 KB): ${ms.toFixed(0)} ms`);
    expect(Buffer.byteLength(JSON.stringify(fit))).toBeLessThanOrEqual(APP_BUDGET);
    expect(fit.compacted?.some((n) => /only the first \d+ of \d+ shown/.test(n))).toBe(true);
    expect(fit.revisions[0]!.revisionId).toBe('rev_0');
    expect(ms).toBeLessThan(BOUND_MS);
  }, 120_000);

  // Review finding F3: verbatim keys were set aside without a ceiling, so a mustAccount or fulfilers map larger than the
  // budget carried the result past it. Each must still be whole or absent — never a cut list that reads as complete.
  it('verbatim keys larger than the budget are withheld whole, named, and the result stays within budget', async () => {
    const { fitContext } = await import('../server/services/planning/sessionPlanning.ts');
    const must = Array.from({ length: 3000 }, (_, i) => `cop_verbatim_${String(i).padStart(6, '0')}`);
    const fulfilers = Object.fromEntries(must.map((id) => [id, { by: 'PROVIDER', name: `Provider ${id} `.padEnd(80, 'p'), capability: null, capabilityState: null }]));
    const ctx = { goal: { id: 'wst_x' }, mustAccount: must, fulfilers, currentRevision: { revisionId: 'rev_parent', parentRevisionId: 'rev_grand' }, revisionCount: 53, openings: Array.from({ length: 40 }, (_, i) => ({ id: `o${i}`, card: 'c'.repeat(4000) })) };
    expect(Buffer.byteLength(JSON.stringify(must))).toBeGreaterThan(APP_BUDGET);
    for (const budget of [APP_BUDGET, 200 * 1024]) {
      const fit = fitContext(ctx, budget) as Partial<typeof ctx> & { compacted?: string[] };
      expect(Buffer.byteLength(JSON.stringify(fit))).toBeLessThanOrEqual(budget);
      for (const key of ['mustAccount', 'fulfilers'] as const) {
        if (key in fit) expect(fit[key]).toEqual(ctx[key]);
        else expect(fit.compacted?.some((n) => n.startsWith(`${key}: withheld whole`) && n.includes(`section=${key}`))).toBe(true);
      }
      // The small verbatim keys still arrive whole: the parent a PLAN_CONTINUE names is never withheld for a large list.
      expect(fit.currentRevision).toEqual(ctx.currentRevision);
      expect(fit.revisionCount).toBe(53);
    }
    // At the app budget both large keys are withheld; nothing about them is cut.
    const app = fitContext(ctx, APP_BUDGET) as Record<string, unknown> & { compacted?: string[] };
    expect('mustAccount' in app || 'fulfilers' in app).toBe(false);
    expect(app.compacted?.filter((n) => /withheld whole/.test(n))).toHaveLength(2);
    // Under the ceiling nothing changes: the 162-id mustAccount of production stays inline, whole.
    const small = { ...ctx, mustAccount: must.slice(0, 162), fulfilers: {} };
    expect((fitContext(small, APP_BUDGET) as typeof small).mustAccount).toEqual(must.slice(0, 162));
  }, 120_000);
});
