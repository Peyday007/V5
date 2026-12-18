/**
 * The recorded production failure, end to end through the MCP tool layer (OPERATOR:RECURRING_OPERATIONAL_FAILURE:
 * da7d0c41eae19c32). Goal wst_2e937999ee3e4a83a7bb had 53 revisions, 162 openings a revision must account for and 134
 * open problems: `brain_planning_state` timed out at 60 s five times on 2026-12-16, `brain_planning_context` showed
 * "mustAccount: only the first 81 of 162" and "revisions: only the first 14 of 53" with the parent revision a PLAN_CONTINUE
 * payload named absent, and PLAN_CONTINUE wki_78ab0bd7877a45999115 burned 5 of 6 attempts.
 *
 * A worker's journey on a real database shaped like that goal: read the state and the context through the real tools
 * (authorization, `fitted` at the app's 40 KB budget), gather every mustAccount id and the parent revision from what the
 * tools return, build a revision from those reads alone, and submit it through the real `submitRevision`. Its check must
 * raise no OPENING_UNACCOUNTED, and a revision missing one of those ids must be refused for exactly that id.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlanExecutor } from '../server/domain/planReady.ts';

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'journey-session-author', model: 'claude-opus-5-5' };
const REVISIONS = 53;
const OPENINGS = 162;
const PROBLEMS = 134;
const REVIEWS_PER_REVISION = 5;
/**
 * The size of the replayed record below which this fixture would not reproduce the recorded failure class (review finding
 * F2: at 39 KB of revisions and no reviews it answered in 3.3 s on the code that timed out in production). Measured on this
 * fixture against the fitting before the fix (1d68f02): 5.7 MB answered in 12 s, 12.7 MB in 45 s, 15.3 MB in 64 s and
 * 17.8 MB (what is written below) in 76 s, past the 60 s MCP timeout; after the fix the same record answers in under 2 s.
 */
const MIN_RECORD_BYTES = 15_000_000;
/** The MCP client's timeout; every read must finish far inside it. */
const MCP_TIMEOUT_MS = 60_000;
const BOUND_MS = 10_000;
const APP_BUDGET = 40 * 1024;

let dir = '';
let goalId = '';
let projectId = '';
let reader: unknown;
const ids = Array.from({ length: OPENINGS }, (_, i) => `cop_journey_${String(i).padStart(4, '0')}`);
const revIds = Array.from({ length: REVISIONS }, (_, i) => `rev_journey_${String(i).padStart(4, '0')}`);
const long = (n: number, tag: string) => `${tag} `.padEnd(n, 'evidence text ');

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planning-journey-'));
  const { buildTemplate } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const dbFile = path.join(dir, 'journey.db');
  fs.copyFileSync(t.file, dbFile);
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: dbFile });
  projectId = t.projectId;
  reader = { type: 'WORKER', id: 'wkr_journey_reader', memberships: [{ active: true, projectId, scopes: ['project:read'] }] };
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const objective = 'Collect $10,000 in customer payments within 30 days. Maximum total spending: $1,000.';
  const g = await createGoal({ projectId, objective, actorRef: `person:${t.userId}`, userId: t.userId });
  if (!g.ok) throw new Error(`goal not created: ${g.reason}`);
  goalId = g.goal.id;
  const svc = await import('../server/services/planning/sessionPlanning.ts');
  const c = await svc.establishContract({
    goalId, words: objective, source: { kind: 'OWNER_MESSAGE', ref: 'journey', at: '2026-12-01' },
    terms: { targetCents: 1_000_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30, totalSpendCapCents: 100_000, preProofSpendCapCents: 100_000, exposureCapCents: 100_000, proofCondition: 'paid orders', ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [] } as never,
    actor: AUTHOR,
  });
  const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
  const at = (i: number, s = 0) => new Date(Date.UTC(2026, 11, 2, 0, i, s)).toISOString();
  // Brain's planner weighed every opening: the reading `mustAccount` (and the check's `accountFor`) is read from.
  const weighed = ids.map((id, k) => ({ opportunityId: id, title: `Opening ${k}`, stage: 'WEIGHED', missing: ['CONVERSION', 'VOLUME'], links: [{ link: 'PRICE', ok: true, basis: long(300, id) }, { link: 'CONVERSION', ok: false, basis: long(300, id) }], card: { notes: long(1500, id) } }));
  const summary = { at: at(0), completed: true, error: null, verdict: 'NO_PLAN', summary: long(800, 'summary'), openings: weighed, excluded: [], scope: null, nextTest: null, inferred: [], integrity: [], committee: null };
  await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.brain, summary: 'planner reading', detail: { summary }, actorRef: 'test:planner', at: at(0) });
  for (let r = 0; r < REVISIONS; r++) {
    const revision = {
      revisionId: revIds[r], digest: `dg_${r}`, goalId, contractDigest: c.contract.digest, parentRevisionId: r ? revIds[r - 1] : null, stance: 'EXPERIMENT',
      author: AUTHOR, createdAt: at(r + 1), strategy: { title: `Strategy ${r}`, opportunityIds: ids.slice(0, 3), why: long(600, 'why') },
      chain: ids.slice(0, 81).map((id) => ({ opportunityId: id, missing: ['CONVERSION'] })),
      excluded: ids.slice(81).map((id) => ({ opportunityId: id, why: long(200, `outside scope ${id}`) })),
      steps: Array.from({ length: 12 }, (_, s) => ({ id: `s${s}`, kind: 'REACH', label: long(200, `step ${s}`), performer: 'BRAIN', costCents: 100 })),
      // What a production revision carries beside its chain: the sources it cites and the quantities it rests on.
      sources: ids.slice(0, 40).map((id) => ({ ref: `https://example.org/${id}`, excerpt: long(300, `source ${id}`) })),
      quantities: ids.slice(0, 20).map((id) => ({ name: `buyers reached via ${id}`, value: 100, basis: long(200, `quantity ${id}`) })),
      // A no-plan or conditional result carries the arithmetic for every opening it weighs (PlanRevisionInput.members),
      // and answers each finding of the review before it.
      members: ids.map((id) => ({ opportunityId: id, deals: null, price: null, directCost: 40, capital: null, settlesDay: null, contacts: 200, capacity: 20 })),
      disagreements: ids.slice(0, 40).map((id) => ({ opportunityId: id, link: 'CONVERSION', reason: long(200, `disagree ${id}`) })),
      answers: r ? Array.from({ length: 6 }, (_, f) => ({ finding: long(200, `finding ${f}`), resolution: long(300, `answer ${f}`), decision: 'ACCEPTED', records: ids.slice(f * 10, f * 10 + 10) })) : [],
    };
    await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.revision, summary: `revision ${r}`, detail: { revision }, actorRef: 'test', at: at(r + 1) });
    // Each revision was reviewed and sent back with a condition on every opening it must account for, as production's were
    // (the reviews replay in full into brain_planning_state).
    for (let k = 0; k < REVIEWS_PER_REVISION; k++) {
      const review = { revisionId: revIds[r], revisionDigest: `dg_${r}`, author: AUTHOR, reviewer: { kind: 'APP_SESSION', id: `journey-reviewer-${k}`, model: 'claude-opus-5-5' }, verdict: 'REVISE', reasons: long(600, `review ${r}.${k}`), findings: Array.from({ length: 6 }, (_, f) => long(200, `finding ${f}`)), resolution: null, at: at(r + 1, 40 + k) };
      const conditions = ids.map((id) => ({ opportunityId: id, link: 'CONVERSION', basis: 'MISSING_PREREQUISITE', field: 'conversionRate', why: long(160, `condition ${id}`) }));
      await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.review, summary: `review ${r}.${k}`, detail: { review, conditions, independent: true }, actorRef: 'test', at: at(r + 1, 40 + k) });
    }
    const problems = Array.from({ length: PROBLEMS }, (_, p) => ({ code: 'OPENING_UNACCOUNTED', detail: long(240, `problem ${p}`), at: ids[p % OPENINGS], basis: 'MISSING_EVIDENCE' }));
    await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.check, summary: `check ${r}`, detail: { revisionId: revIds[r], digest: `dg_${r}`, contractDigest: c.contract.digest, problems, trace: null, brain: summary }, actorRef: 'test', at: at(r + 1, 30) });
  }
}, 300_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

async function tool(name: string) {
  const { PLANNING_TOOLS } = await import('../server/mcp/planningTools.ts');
  const t = PLANNING_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
}

async function call<T>(name: string, args: Record<string, unknown>): Promise<{ value: T; ms: number; bytes: number }> {
  const t = await tool(name);
  const t0 = performance.now();
  const out = (await t.run(args, { principal: reader, requestId: 'journey' } as never)) as unknown as { value: T };
  return { value: out.value, ms: performance.now() - t0, bytes: Buffer.byteLength(JSON.stringify(out.value)) };
}

// A fast local database can conceal reading the same large replay twice. Count the real event query, not latency.
async function oneCheckReplay<T>(read: () => Promise<T>): Promise<T> {
  const { getDb } = await import('../server/db/database.ts');
  const db = getDb() as unknown as Record<'all', (...args: unknown[]) => unknown>;
  const original = db.all;
  let checks = 0;
  db.all = (...args: unknown[]) => {
    const [sql, params] = args;
    if (typeof sql === 'string' && sql.includes('FROM workstream_events WHERE workstream_id') && Array.isArray(params) && params[0] === goalId && params[1] === 'PLANNING_CHECK') checks++;
    return original.apply(db, args);
  };
  try {
    const value = await read();
    expect(checks).toBe(1);
    return value;
  } finally { db.all = original; }
}

type Page<T> = { total: number; items: T[]; nextOffset: number | null };
async function pageAll<T>(section: string): Promise<{ items: T[]; slowestMs: number }> {
  const items: T[] = [];
  let offset: number | null = 0;
  let slowestMs = 0;
  for (let pages = 0; offset !== null; pages++) {
    if (pages > 500) throw new Error('paging did not terminate');
    const r: { value: Page<T>; ms: number } = await call<Page<T>>('brain_planning_context', { goal_id: goalId, section, offset });
    slowestMs = Math.max(slowestMs, r.ms);
    items.push(...r.value.items);
    offset = r.value.nextOffset;
  }
  return { items, slowestMs };
}

describe('a worker on a goal with a large planning record (OPERATOR:RECURRING_OPERATIONAL_FAILURE:da7d0c41eae19c32)', () => {
  let must: string[] = [];
  let parent = '';
  let contractDigest = '';

  it('the record is the size of production\'s, so this journey reproduces the timeout class rather than a small cousin of it', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const raw = Buffer.byteLength(JSON.stringify(await svc.planningState(goalId)));
    console.info(`replayed planning record: ${raw} bytes`);
    expect(raw).toBeGreaterThanOrEqual(MIN_RECORD_BYTES);
  }, 120_000);

  it('brain_planning_state answers well inside the MCP timeout, fitted to one result', async () => {
    const r = await oneCheckReplay(() => call<{ revisions: unknown[]; current: { revisionId: string } | null; compacted?: string[] }>('brain_planning_state', { goal_id: goalId }));
    console.info(`brain_planning_state: ${r.ms.toFixed(0)} ms, ${r.bytes} bytes`);
    expect(r.ms).toBeLessThan(Math.min(BOUND_MS, MCP_TIMEOUT_MS));
    expect(r.bytes).toBeLessThanOrEqual(APP_BUDGET);
    expect(r.value.current?.revisionId).toBe(revIds[REVISIONS - 1]);
  }, 120_000);

  it('brain_planning_context answers inside the bound with every mustAccount id and the parent revision', async () => {
    const r = await oneCheckReplay(() => call<{ mustAccount: string[]; currentRevision: { revisionId: string; parentRevisionId: string | null } | null; revisionCount: number; contract: { digest: string } | null; compacted?: string[] }>('brain_planning_context', { goal_id: goalId }));
    console.info(`brain_planning_context: ${r.ms.toFixed(0)} ms, ${r.bytes} bytes, compacted: ${(r.value.compacted ?? []).length} note(s)`);
    expect(r.ms).toBeLessThan(BOUND_MS);
    expect([...r.value.mustAccount].sort()).toEqual([...ids].sort());
    expect(r.value.revisionCount).toBe(REVISIONS);
    // The parent a PLAN_CONTINUE payload names is the current revision (its `revisionId`).
    expect(r.value.currentRevision?.revisionId).toBe(revIds[REVISIONS - 1]);
    must = r.value.mustAccount;
    parent = r.value.currentRevision!.revisionId;
    contractDigest = r.value.contract?.digest ?? '';
    expect(contractDigest).not.toBe('');
  }, 120_000);

  it('the paged sections return the same ids, each exactly once, every page inside the bound', async () => {
    const paged = await pageAll<string>('mustAccount');
    expect(paged.items).toEqual(must);
    expect(new Set(paged.items).size).toBe(OPENINGS);
    expect(paged.slowestMs).toBeLessThan(BOUND_MS);
    const revs = await pageAll<{ revisionId: string; parentRevisionId: string | null }>('revisions');
    expect(revs.items.map((x) => x.revisionId)).toEqual(revIds);
    expect(revs.items.find((x) => x.revisionId === parent)?.parentRevisionId).toBe(revIds[REVISIONS - 2]);
    expect(revs.slowestMs).toBeLessThan(BOUND_MS);
  }, 120_000);

  it('a revision built only from those reads passes the mustAccount completeness check in submitRevision', async () => {
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const [first, ...rest] = must;
    const revision = (excluded: string[]) => ({
      goalId, contractDigest, parentRevisionId: parent, stance: 'EXPERIMENT' as const,
      strategy: { title: 'Test the first opening', opportunityIds: [first!], why: 'its price is evidenced on its card' },
      alternatives: [], steps: [], cash: [], proofDay: null, quantities: [], sources: [],
      validation: { proof: 'two paid orders', stop: ['no paid order by day 7'], continue: ['two paid orders'] },
      noPlan: null, reach: null, answers: [],
      chain: [{ opportunityId: first!, missing: ['CONVERSION'] }],
      excluded: excluded.map((opportunityId) => ({ opportunityId, why: 'outside the objective as its record states' })),
    });
    const unaccounted = (p: { problems: { code: string; at: string | null }[] }) => p.problems.filter((x) => x.code === 'OPENING_UNACCOUNTED').map((x) => x.at);
    const complete = await svc.submitRevision({ revision: revision(rest) as never, actor: AUTHOR, today: '2026-12-17' });
    expect(complete.revision.parentRevisionId).toBe(parent);
    expect(unaccounted(complete)).toEqual([]);
    // Control: one id the tools returned left out is refused for exactly that id.
    const short = await svc.submitRevision({ revision: revision(rest.slice(0, -1)) as never, actor: AUTHOR, today: '2026-12-17' });
    expect(unaccounted(short)).toEqual([rest[rest.length - 1]]);
  }, 180_000);
});
