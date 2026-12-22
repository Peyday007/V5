/**
 * FAILURE:<goal>:UNFAMILIAR:no answer within <n> s — a planner read that outlasts runBrain's limit.
 *
 * Production, 2026-12-22, goal wst_2e937999ee3e4a83a7bb: the read was recorded as failed at 300 s and raised an
 * engineering repair. The planner call was never cancelled, so its reading, when it came, was thrown away, and the next
 * call began the whole read again under the same limit: a goal whose planner needs longer than the limit could never be
 * read. The late reading is now kept for the next call, under the rule that already decides which running read may be
 * joined, and a failure is reported only when the call ends without a reading or stays silent for a further limit.
 *
 * SYNTHETIC: the planner's slowness is injected by holding `readGoalPlan`; the reading itself is the real planner's.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanExecutor } from '../server/domain/planReady.ts';

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'late-author', model: 'test' };
const LIMIT_MS = 200;

let dir = '';
let proved = '';
let cases = 0;
let world: { projectId: string; userId: string };
let goalId = '';
let svc: typeof import('../server/services/planning/sessionPlanning.ts');
let plan: typeof import('../server/services/goals/plan.ts');

async function openDb(file: string) {
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: file });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'late-reading-'));
  const { buildTemplate, proveDeliverables } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  proved = path.join(dir, 'proved.db');
  fs.copyFileSync(t.file, proved);
  await openDb(proved);
  await proveDeliverables();
  await (await import('../server/db/database.ts')).closeDatabase({ drainMs: 50 });
  world = { projectId: t.projectId, userId: t.userId };
  svc = await import('../server/services/planning/sessionPlanning.ts');
  plan = await import('../server/services/goals/plan.ts');
}, 180_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

// Each case has its own database and goal, so one case's kept reading or recorded failure is never another's.
beforeEach(async () => {
  const file = path.join(dir, `case-${++cases}.db`);
  fs.copyFileSync(proved, file);
  await openDb(file);
  const { createGoal } = await import('../server/services/goals/decide.ts');
  const r = await createGoal({ projectId: world.projectId, objective: 'Collect $3,000 in customer payments within 30 days. Maximum total spending: $500.', actorRef: `person:${world.userId}`, userId: world.userId });
  if (!r.ok) throw new Error(`goal not created: ${r.reason}`);
  goalId = r.goal.id;
});

afterEach(() => { vi.restoreAllMocks(); });

/** The next planner call is held until released, then answers with a real reading; every later one is the real planner's. */
async function holdNextRead() {
  const reading = await plan.readGoalPlan({ goalId, persist: true, evaluations: 400 });
  expect(reading).not.toBeNull();
  let release!: () => void;
  let fail!: (e: Error) => void;
  const held = new Promise<typeof reading>((resolve, reject) => { release = () => resolve(reading); fail = reject; });
  const spy = vi.spyOn(plan, 'readGoalPlan').mockImplementationOnce(() => held);
  return { spy, release, fail };
}

async function timedOut(limit = LIMIT_MS) {
  const run = await svc.runBrain({ goalId, actor: AUTHOR, timeoutMs: limit });
  expect(run.completed).toBe(false);
  expect(run.error).toMatch(/no answer within/);
  return run;
}

async function investigations(): Promise<string[]> {
  const { getDb } = await import('../server/db/database.ts');
  const rows = await getDb().all<{ detail: string }>(`SELECT detail FROM failure_events WHERE kind = 'INVESTIGATION' AND operation = 'brain_planner_read' AND goal_id = ?`, [goalId]);
  return rows.map((r) => r.detail);
}

async function brainRuns(): Promise<{ completed: boolean; at: string }[]> {
  const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
  const rows = await workstreamEventsOfKind(goalId, svc.PLANNING_EVENTS.brain, '1970-01-01T00:00:00.000Z', 50);
  return rows.map((e) => e.detail['summary'] as { completed: boolean; at: string });
}

describe('a planner read that outlasts its limit', () => {
  it('finishes late and is used by the next call: one planner call, one completed reading, no engineering failure', async () => {
    const { spy, release } = await holdNextRead();
    const failed = await timedOut(1_000);
    release();
    await spy.mock.results[0]!.value;
    const next = await svc.runBrain({ goalId, actor: AUTHOR });
    expect(next.completed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    // The reading says when it really began, not when it was picked up.
    expect(next.at).toBe(failed.at);
    expect((await brainRuns()).map((r) => r.completed).sort()).toEqual([false, true]);
    expect(await investigations()).toEqual([]);
    // Used once: the call after it reads afresh.
    expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
  }, 120_000);

  it('is adopted while it is still working', async () => {
    const { spy, release } = await holdNextRead();
    // The limit leaves room for the next call to arrive before the late one is judged hung.
    await timedOut(2_000);
    const next = svc.runBrain({ goalId, actor: AUTHOR });
    await new Promise((r) => setTimeout(r, 50));
    release();
    expect((await next).completed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await investigations()).toEqual([]);
  }, 120_000);

  it('records nothing until a later call adopts it, so nothing certifies on the timed-out read', async () => {
    const { spy, release } = await holdNextRead();
    await timedOut(1_000);
    release();
    await spy.mock.results[0]!.value;
    await new Promise((r) => setTimeout(r, 50));
    expect((await brainRuns()).map((r) => r.completed)).toEqual([false]);
  }, 120_000);

  it('is not adopted once research answers were applied after it began', async () => {
    const { spy, release } = await holdNextRead();
    await timedOut(1_000);
    release();
    await spy.mock.results[0]!.value;
    svc.noteEvidenceApplied(goalId);
    expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
  }, 120_000);

  it('is not adopted once the session contributed after it began', async () => {
    const { spy, release } = await holdNextRead();
    await timedOut(1_000);
    release();
    await spy.mock.results[0]!.value;
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    const contribution = await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.contribution, summary: 'routes filed', detail: {}, actorRef: 'test' });
    const fresh = await svc.runBrain({ goalId, actor: AUTHOR });
    expect(fresh.completed).toBe(true);
    expect(fresh.at >= contribution.createdAt).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
  }, 120_000);

  /** A read that timed out and then answered, with nobody having used it yet. */
  async function keptReading() {
    const { spy, release } = await holdNextRead();
    await timedOut(1_000);
    release();
    await spy.mock.results[0]!.value;
    return spy;
  }
  const goalNow = async () => (await (await import('../server/repos/register.ts')).getWorkstream(goalId))!;

  it('is not adopted once the owner moved the target after it began', async () => {
    const spy = await keptReading();
    const { setTarget } = await import('../server/services/goals/target.ts');
    const goal = await goalNow();
    expect(goal.target!.amountCents).toBe(300_000);
    expect((await setTarget({ goal, metric: goal.target!.metric, amountCents: 900_000, currency: 'USD', projectId: goal.target!.projectId })).ok).toBe(true);
    const fresh = await svc.runBrain({ goalId, actor: AUTHOR });
    expect(fresh.completed).toBe(true);
    expect(fresh.scope?.targetCents).toBe(900_000);
    expect(spy).toHaveBeenCalledTimes(2);
  }, 120_000);

  it('is not adopted once the owner changed only the limits, which writes no event or one dated before the read', async () => {
    const { setTarget, setTargetLimits } = await import('../server/services/goals/target.ts');
    const spy = await keptReading();
    expect((await setTargetLimits({ goal: await goalNow(), hoursCeiling: 7 })).ok).toBe(true);
    const limited = await svc.runBrain({ goalId, actor: AUTHOR });
    expect(limited.scope?.hoursCeiling).toBe(7);
    expect(spy).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();

    const again = await keptReading();
    const goal = await goalNow();
    expect((await setTarget({ goal, metric: goal.target!.metric, amountCents: goal.target!.amountCents, currency: 'USD', projectId: goal.target!.projectId, hoursCeiling: 9 })).ok).toBe(true);
    const reset = await svc.runBrain({ goalId, actor: AUTHOR });
    expect(reset.scope?.hoursCeiling).toBe(9);
    expect(again.mock.calls.length).toBeGreaterThan(1);
  }, 120_000);

  it.each(['GOAL_TERMS_SET', 'WORKSTREAM_AMENDED'])('is not adopted once the owner decided %s after it began', async (kind) => {
    const spy = await keptReading();
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    await recordWorkstreamEvent({ workstreamId: goalId, kind, summary: 'the owner changed the goal', detail: {}, actorRef: 'test' });
    expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
  }, 120_000);

  it('is not adopted once the planning contract moved to a new version after it began', async () => {
    const spy = await keptReading();
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.contract, summary: 'contract', detail: { contract: { version: 1, digest: 'd1' } }, actorRef: 'test' });
    expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
  }, 120_000);

  it('is not used by a read waiting behind it when the owner changed the goal during that wait', async () => {
    const { spy, release } = await holdNextRead();
    await timedOut();
    await vi.waitFor(async () => expect(await investigations()).toHaveLength(1), { timeout: 10_000 });
    const waiting = svc.runBrain({ goalId, actor: AUTHOR, timeoutMs: 20_000 });
    await new Promise((r) => setTimeout(r, 100));
    const { setTargetLimits } = await import('../server/services/goals/target.ts');
    expect((await setTargetLimits({ goal: await goalNow(), hoursCeiling: 7 })).ok).toBe(true);
    release();
    const run = await waiting;
    expect(run.completed).toBe(true);
    expect(run.scope?.hoursCeiling).toBe(7);
    expect(spy).toHaveBeenCalledTimes(2);
  }, 120_000);

  it('is not adopted when nobody used it for longer than a kept reading may wait', async () => {
    const spy = await keptReading();
    const real = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + svc.LATE_READING_KEPT_MS + 1_000);
    expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
  }, 120_000);

  it('is still adopted when Brain only linked work to the goal, which is not an owner instruction', async () => {
    const spy = await keptReading();
    const { linkWorkstream } = await import('../server/repos/register.ts');
    await linkWorkstream({ workstreamId: goalId, kind: 'OPPORTUNITY', ref: 'cop_linked', relation: 'PURSUES', label: 'test', recordedBy: 'BRAIN' });
    expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  }, 120_000);

  it('is reported with its real error when it fails late, and the next call reads afresh', async () => {
    const unhandled: unknown[] = [];
    const note = (e: unknown) => { unhandled.push(e); };
    process.on('unhandledRejection', note);
    try {
      const { spy, fail } = await holdNextRead();
      await timedOut(1_000);
      expect(await investigations()).toEqual([]);
      fail(new Error('the allocator divided by an empty set'));
      await vi.waitFor(async () => expect(await investigations()).toHaveLength(1), { timeout: 10_000 });
      expect((await investigations())[0]).toContain('the allocator divided by an empty set');
      expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
    }
  }, 120_000);

  it('is used even when it answers after it was reported as unanswered, if nothing read the goal since', async () => {
    const { spy, release } = await holdNextRead();
    await timedOut();
    await vi.waitFor(async () => expect(await investigations()).toHaveLength(1), { timeout: 10_000 });
    release();
    await spy.mock.results[0]!.value;
    expect((await svc.runBrain({ goalId, actor: AUTHOR })).completed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await investigations()).toHaveLength(1);
  }, 120_000);

  it('is reported once as unanswered when it stays silent for a further limit, and is not waited on again', async () => {
    const { spy, release } = await holdNextRead();
    try {
      await timedOut();
      await vi.waitFor(async () => expect(await investigations()).toHaveLength(1), { timeout: 10_000 });
      expect((await investigations())[0]).toMatch(/ENGINEERING_REPAIR: no answer within \d+ s/);
      // The hung call does not hold the goal: a fresh read starts once the bounded wait behind it ends.
      expect((await svc.runBrain({ goalId, actor: AUTHOR, timeoutMs: 20_000, budgetMs: 60_000 })).completed).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(await investigations()).toHaveLength(1);
    } finally {
      release();
    }
  }, 120_000);

  /** Two planner calls held at once: the hung one, and the fresh read started beside it. */
  async function holdTwoReads() {
    const reading = await plan.readGoalPlan({ goalId, persist: true, evaluations: 400 });
    const release: (() => void)[] = [];
    const hold = () => new Promise<typeof reading>((resolve) => { release.push(() => resolve(reading)); });
    const spy = vi.spyOn(plan, 'readGoalPlan').mockImplementationOnce(hold).mockImplementationOnce(hold);
    return { spy, release };
  }

  it('is read however long it takes: polled again after it was judged hung, its answer is still used', async () => {
    const { spy, release } = await holdTwoReads();
    const first = await timedOut();
    await vi.waitFor(async () => expect(await investigations()).toHaveLength(1), { timeout: 10_000 });
    // Polled twice past the hung mark: a fresh call starts beside the hung one and outlasts its limit too.
    await timedOut();
    expect(spy).toHaveBeenCalledTimes(2);
    await timedOut();
    release[0]!();
    const next = await svc.runBrain({ goalId, actor: AUTHOR });
    expect(next.completed).toBe(true);
    expect(next.at).toBe(first.at);
    expect(spy).toHaveBeenCalledTimes(2);
    release[1]!();
  }, 120_000);

  it('is used by the fresh read already running beside it, and the fresh call serves the read after', async () => {
    const { spy, release } = await holdTwoReads();
    const first = await timedOut();
    await vi.waitFor(async () => expect(await investigations()).toHaveLength(1), { timeout: 10_000 });
    const polled = svc.runBrain({ goalId, actor: AUTHOR, timeoutMs: 3_000 });
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2), { timeout: 10_000 });
    release[0]!();
    const used = await polled;
    expect(used.completed).toBe(true);
    expect(used.at).toBe(first.at);
    release[1]!();
    const after = await svc.runBrain({ goalId, actor: AUTHOR });
    expect(after.completed).toBe(true);
    expect(after.at > first.at).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
  }, 120_000);

  it('is used by a read waiting behind it, without a second planner call', async () => {
    const { spy, release } = await holdTwoReads();
    const first = await timedOut();
    await vi.waitFor(async () => expect(await investigations()).toHaveLength(1), { timeout: 10_000 });
    const waiting = svc.runBrain({ goalId, actor: AUTHOR, timeoutMs: 5_000 });
    await new Promise((r) => setTimeout(r, 100));
    release[0]!();
    const run = await waiting;
    expect(run.completed).toBe(true);
    expect(run.at).toBe(first.at);
    expect(spy).toHaveBeenCalledTimes(1);
  }, 120_000);

  it('is not used by a read waiting behind it when the session contributed during that wait', async () => {
    const { spy, release } = await holdTwoReads();
    await timedOut();
    await vi.waitFor(async () => expect(await investigations()).toHaveLength(1), { timeout: 10_000 });
    const waiting = svc.runBrain({ goalId, actor: AUTHOR, timeoutMs: 5_000 });
    await new Promise((r) => setTimeout(r, 100));
    const { recordWorkstreamEvent } = await import('../server/repos/register.ts');
    const contribution = await recordWorkstreamEvent({ workstreamId: goalId, kind: svc.PLANNING_EVENTS.contribution, summary: 'routes filed', detail: {}, actorRef: 'test' });
    release[0]!();
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2), { timeout: 10_000 });
    release[1]!();
    const run = await waiting;
    expect(run.completed).toBe(true);
    expect(run.at >= contribution.createdAt).toBe(true);
  }, 120_000);
});
