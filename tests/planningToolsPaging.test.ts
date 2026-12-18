/**
 * brain_planning_context pages its mustAccount and revisions lists, uncut, so every id is retrievable however much the full
 * context compacts (production, 2026-12-16, goal wst_2e937999…: 53 revisions and 162 mustAccount openings; the full context
 * showed "mustAccount: only the first 81 of 162" and "revisions: only the first 14 of 53", the PLAN_CONTINUE parent was
 * absent, and PLAN_CONTINUE wki_78ab… burned 5 of 6 attempts). The service is stubbed at the size of that goal; the tool,
 * its authorization and the app-budget fitting are the real ones.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const GOAL = 'wst_paging_fixture';
const PROJECT = 'prj_paging_fixture';
const CURRENT = 'contract_current';
const MUST = Array.from({ length: 162 }, (_, i) => `opp_${String(i).padStart(4, '0')}_${'x'.repeat(24)}`);
const REVS = Array.from({ length: 53 }, (_, i) => ({
  revisionId: `rev_${String(i).padStart(4, '0')}_${'r'.repeat(12)}`,
  digest: `${'d'.repeat(56)}${String(i).padStart(8, '0')}`,
  parentRevisionId: i === 0 ? null : `rev_${String(i - 1).padStart(4, '0')}_${'r'.repeat(12)}`,
  stance: 'PLAN',
  contractDigest: i < 40 ? 'contract_old' : CURRENT,
  // The bulk a real revision carries, which the summaries must not.
  steps: Array.from({ length: 30 }, (_, s) => ({ note: `step ${s} `.repeat(40) })),
}));
// The parent a PLAN_CONTINUE payload names — beyond what the compacted full context showed.
const PARENT = REVS[47]!.revisionId;

vi.mock('../server/repos/register.ts', () => ({ getWorkstream: async (id: string) => (id === GOAL ? { id, projectId: PROJECT } : null) }));
vi.mock('../server/services/planning/sessionPlanning.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../server/services/planning/sessionPlanning.ts')>();
  return {
    ...real,
    accountForIds: async () => [...MUST],
    revisions: async () => REVS.map((r) => ({ ...r })),
    currentContract: async () => ({ digest: CURRENT }),
    // The full context at this goal's size: every list whole, which `fitted` then has to compact.
    planningContext: async () => ({ goal: { id: GOAL }, mustAccount: [...MUST], revisions: REVS, openings: Array.from({ length: 8 }, (_, i) => ({ id: `opp_${i}`, card: 'c'.repeat(9000) })) }),
    blindReviewOf: async () => null,
    contextFulfilers: async () => MUST.map((opportunityId, i) => ({ opportunityId, by: 'PROVIDER', name: `Provider ${i} `.padEnd(400, 'n'), capability: null, capabilityState: null })),
  };
});

const reader = { type: 'WORKER', id: 'wkr_paging_reader', memberships: [{ active: true, projectId: PROJECT, scopes: ['project:read'] }] } as never;
const stranger = { type: 'WORKER', id: 'wkr_paging_stranger', memberships: [{ active: true, projectId: 'prj_other', scopes: ['project:read'] }] } as never;

type Page = { total: number; offset: number; items: unknown[]; nextOffset: number | null; compacted?: unknown };

async function tool() {
  const { PLANNING_TOOLS } = await import('../server/mcp/planningTools.ts');
  return PLANNING_TOOLS.find((t) => t.name === 'brain_planning_context')!;
}

async function readAll(section: string, limit?: number): Promise<{ items: unknown[]; pages: number; slowestMs: number }> {
  const t = await tool();
  const items: unknown[] = [];
  let offset: number | null = 0;
  let pages = 0;
  let slowestMs = 0;
  while (offset !== null) {
    const started = Date.now();
    const out = (await t.run({ goal_id: GOAL, section, offset, ...(limit ? { limit } : {}) }, { principal: reader, requestId: 'r' } as never)) as unknown as { value: Page };
    slowestMs = Math.max(slowestMs, Date.now() - started);
    expect(out.value.compacted).toBeUndefined();
    expect(out.value.offset).toBe(offset);
    items.push(...out.value.items);
    offset = out.value.nextOffset;
    if (++pages > 500) throw new Error('paging did not terminate');
  }
  return { items, pages, slowestMs };
}

describe('brain_planning_context section paging', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reproduces the failure class: the full context at this size compacts mustAccount and revisions', async () => {
    const t = await tool();
    const out = (await t.run({ goal_id: GOAL }, { principal: reader, requestId: 'r' } as never)) as unknown as { value: { mustAccount: string[]; revisions: { revisionId: string }[]; compacted?: string[] } };
    expect(out.value.compacted?.length).toBeGreaterThan(0);
    const shown = out.value.mustAccount.length < MUST.length || out.value.revisions.length < REVS.length;
    expect(shown).toBe(true);
  });

  it('pages mustAccount to the end and recovers every id exactly once, uncut, well under the 60 s MCP timeout', async () => {
    for (const limit of [undefined, 25, 7]) {
      const { items, slowestMs } = await readAll('mustAccount', limit);
      expect(items).toEqual(MUST);
      expect(new Set(items).size).toBe(MUST.length);
      expect(slowestMs).toBeLessThan(5_000);
    }
  });

  it('pages revisions to the end, every revision once with its parent and staleness, including the PLAN_CONTINUE parent', async () => {
    const { items, slowestMs } = await readAll('revisions', 10);
    const ids = (items as { revisionId: string }[]).map((r) => r.revisionId);
    expect(ids).toEqual(REVS.map((r) => r.revisionId));
    expect(ids).toContain(PARENT);
    const parent = (items as Record<string, unknown>[]).find((r) => r['revisionId'] === PARENT)!;
    expect(parent).toEqual({ revisionId: PARENT, digest: REVS[47]!.digest, parentRevisionId: REVS[46]!.revisionId, stance: 'PLAN', contractDigest: CURRENT, stale: false });
    expect((items as { stale: boolean }[]).filter((r) => r.stale)).toHaveLength(40);
    expect(slowestMs).toBeLessThan(5_000);
  });

  it('a revision built from the paged reads accounts for every mustAccount opening and names a parent that exists', async () => {
    const must = (await readAll('mustAccount')).items as string[];
    const revs = (await readAll('revisions')).items as { revisionId: string }[];
    const chain = must.slice(0, 3).map((opportunityId) => ({ opportunityId }));
    const excluded = must.slice(3).map((opportunityId) => ({ opportunityId, why: 'outside the objective' }));
    const accounted = new Set([...chain, ...excluded].map((x) => x.opportunityId));
    // The completeness rule the check applies (OPENING_UNACCOUNTED, domain/sessionPlanning.ts): every id placed.
    expect(MUST.filter((id) => !accounted.has(id))).toEqual([]);
    expect(revs.map((r) => r.revisionId)).toContain(PARENT);
  });

  it('refuses the paged reads to a principal without project:read exactly as the full context, and rejects a bad section', async () => {
    const t = await tool();
    const full = await t.run({ goal_id: GOAL }, { principal: stranger, requestId: 'r' } as never).then(() => null, (e: unknown) => e as Error);
    const paged = await t.run({ goal_id: GOAL, section: 'mustAccount' }, { principal: stranger, requestId: 'r' } as never).then(() => null, (e: unknown) => e as Error);
    expect(full).toBeInstanceOf(Error);
    expect(paged).toBeInstanceOf(Error);
    expect(paged!.message).toBe(full!.message);
    expect(JSON.stringify(paged)).toBe(JSON.stringify(full));
    expect((paged as unknown as { code?: unknown }).code).toEqual((full as unknown as { code?: unknown }).code);
    await expect(t.run({ goal_id: GOAL, section: 'openings' }, { principal: reader, requestId: 'r' } as never)).rejects.toThrow(/section must be one of/);
  });

  // Review finding F3: a verbatim key withheld from the full context for its size names a section that returns it uncut.
  it('pages fulfilers to the end, every fulfiller name whole, so a fulfilers map withheld from the full context stays retrievable', async () => {
    const { items } = await readAll('fulfilers', 50);
    expect((items as { opportunityId: string }[]).map((f) => f.opportunityId)).toEqual(MUST);
    expect((items as { name: string }[]).every((f) => f.name.length === 400)).toBe(true);
  });
});

describe('brain_planning_state replays the goal record once per request', () => {
  it('hands the replay it returns to the continuation instead of letting the continuation replay it again', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const replay = { goalId: GOAL, revisions: REVS, current: REVS[REVS.length - 1], reviews: [], final: null };
    const planningState = vi.spyOn(svc, 'planningState').mockResolvedValue(replay as never);
    const planningContinuation = vi.spyOn(svc, 'planningContinuation').mockResolvedValue({ status: 'ACTIVE', actions: [], facts: {}, projectId: PROJECT, authorPrincipal: null } as never);
    const { PLANNING_TOOLS } = await import('../server/mcp/planningTools.ts');
    const t = PLANNING_TOOLS.find((x) => x.name === 'brain_planning_state')!;
    const out = (await t.run({ goal_id: GOAL }, { principal: reader, requestId: 'r' } as never)) as unknown as { value: { continuation: { status: string } | null } };
    expect(planningState).toHaveBeenCalledTimes(1);
    expect(planningContinuation).toHaveBeenCalledTimes(1);
    // The continuation is given exactly the replay the tool returns, so it does not call planningState itself.
    expect(planningContinuation.mock.calls[0]![1]).toBe(await planningState.mock.results[0]!.value);
    expect(out.value.continuation?.status).toBe('ACTIVE');
  });
});
