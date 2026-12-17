/**
 * ORIGINATED:GOAL_CONSTRAINT:OPENINGS.SEARCH_WIDENS (2026-12-16): a short goal
 * whose plan is not re-read still widens its search, even with no spare
 * research surface.
 *
 * Production read 4 of 20 goals short of a recommendable plan opening a round
 * in the window, and one goal was unchanged for 7 days after a HELD repair. The
 * goal pass widened in only two places: after a fresh read, and in the top-up,
 * which widens only into idle capacity (`cashSpareSurfaces > 0`). A goal whose
 * re-read was held back (a failed read's backoff, or NOT_SUPPORTED with
 * unchanged inputs) therefore opened nothing for as long as the fleet stayed
 * busy. Each such goal now widens at the base cap once per
 * `GOAL_WIDEN_FLOOR_MS`. The openers' caps, cool-offs and gates are unchanged.
 *
 * Driven through `advanceGoalPlans`, the entry point production runs. The
 * goal's first read is real. Every later read fails, which is the held-back
 * re-read, and the fleet has no spare surface.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKindInProject } from '../server/repos/cashMode.ts';
import { closeRound, listRounds } from '../server/repos/cashDiscovery.ts';
import { cashSpareSurfaces } from '../server/services/cash/researchRoom.ts';
import { GOAL_DISCOVERY_REFUSED_EVENT, MAX_LIVE_GOAL_ROUNDS } from '../server/services/cash/discovery.ts';
import type { CashDiscoveryRound } from '../server/domain/types.ts';

type ReadPlan = typeof import('../server/services/goals/plan.ts').readGoalPlan;

const MIN = 60_000;
let projectId = '';
let userId = '';
let goalId = '';

const focusBefore = process.env['BRAIN_CASH_RESEARCH_MAX'];
afterEach(() => {
  if (focusBefore === undefined) delete process.env['BRAIN_CASH_RESEARCH_MAX'];
  else process.env['BRAIN_CASH_RESEARCH_MAX'] = focusBefore;
});

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  const user = await createUser({
    email: `widen-cadence-${Math.random().toString(36).slice(2, 10)}@example.test`,
    displayName: 'Owner',
    password: 'correct horse battery staple',
  });
  userId = user.id;
  const { forgetGoalReadings } = await import('../server/services/goals/plan.ts');
  forgetGoalReadings();
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize additional usable cash over the next few weeks.' })).ok).toBe(true);
  goalId = await shortGoal();
});

/** A live goal far short of its target, so every plan read wants more openings. */
async function shortGoal(): Promise<string> {
  const { createWorkstream, getWorkstream } = await import('../server/repos/register.ts');
  const { setTerms } = await import('../server/services/goals/decide.ts');
  const { setTarget } = await import('../server/services/goals/target.ts');
  const day = 24 * 60 * MIN;
  const g = await createWorkstream({ projectId, title: 'Collect cash fast', intent: 'Collect settled cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  await setTerms(g.id, { dueAt: new Date(Date.now() + 25 * day).toISOString(), ownerUserId: userId }, `person:${userId}`);
  expect(
    (await setTarget({
      goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 100_000_000, currency: 'USD', projectId,
      capitalCeilingCents: 300_000, hoursCeiling: 200, now: new Date(Date.now() - MIN),
    } as Parameters<typeof setTarget>[0])).ok,
  ).toBe(true);
  return g.id;
}

async function goalRounds(): Promise<CashDiscoveryRound[]> {
  return (await listRounds(projectId)).filter((r) => r.bucketId === `goal-${goalId}` || r.bucketId.startsWith(`goal-${goalId}-`));
}

/** Settle every round the goal holds, as the discovery pass does once their research ends. */
async function settleAll(): Promise<void> {
  for (const r of await goalRounds()) if (r.state === 'OPEN') await closeRound({ id: r.id, to: 'HARVESTED', found: 1 });
}

/**
 * The real read once, then every read fails: the goal's re-read is held back,
 * as the failed-read backoff and the NOT_SUPPORTED unchanged-inputs rule both hold it back.
 */
async function firstReadOnly(): Promise<ReadPlan> {
  const { readGoalPlan } = await import('../server/services/goals/plan.ts');
  let reads = 0;
  return (async (input: Parameters<typeof readGoalPlan>[0]) => {
    reads += 1;
    if (reads === 1) return readGoalPlan(input);
    throw new Error('plan read failed (test: the re-read is held back)');
  }) as typeof readGoalPlan;
}

/** One pass at `at`: whether it widened this goal, and what it asked. */
async function pass(at: number, readPlan: ReadPlan): Promise<{ widened: boolean; asked: number }> {
  const { advanceGoalPlans } = await import('../server/services/goals/plan.ts');
  let widened = false;
  const result = await advanceGoalPlans(new Date(at), {
    readPlan,
    onPhase: (phase, id) => {
      if (phase === 'WIDEN_SEARCH' && id === goalId) widened = true;
    },
  }).catch((error: unknown) => {
    // The failing reads are reported once the pass has read every other goal; the pass itself still ran.
    if (String((error as Error)?.message ?? error).includes('goal plan pass failed')) return { asked: 0 };
    throw error;
  });
  return { widened, asked: result.asked };
}

describe('a short goal whose plan is not re-read keeps widening its search with no spare surface (ORIGINATED:GOAL_CONSTRAINT:OPENINGS.SEARCH_WIDENS)', () => {
  it('widens at the base cap once the floor interval has passed, and not sooner', async () => {
    const { GOAL_WIDEN_FLOOR_MS, heldReading } = await import('../server/services/goals/plan.ts');
    // The recorded condition: the fleet has no spare surface, so the top-up alone never widens.
    expect(await cashSpareSurfaces(projectId)).toBe(0);
    const readPlan = await firstReadOnly();
    const t0 = Date.now();

    const first = await pass(t0, readPlan);
    expect(heldReading(goalId)?.needsMoreOpenings).toBe(true);
    expect(first.widened).toBe(true);
    // Those rounds settle, so the goal's live cap has room: what is left to decide is whether anything asks again.
    await settleAll();
    const afterFirst = (await goalRounds()).length;

    // Inside the floor interval, with no spare surface and the re-read failing: no widening.
    for (const offset of [5, 10, 20]) {
      expect((await pass(t0 + offset * MIN, readPlan)).widened).toBe(false);
    }
    expect((await goalRounds()).length).toBe(afterFirst);

    // Past it: the base code widened nothing here for as long as the fleet stayed busy; now the goal widens.
    let widenedAt: number | null = null;
    for (const offset of [31, 36, 41, 46]) {
      const at = t0 + offset * MIN;
      if ((await pass(at, readPlan)).widened) {
        widenedAt = at;
        break;
      }
    }
    expect(widenedAt).not.toBeNull();
    expect(widenedAt! - t0).toBeGreaterThanOrEqual(GOAL_WIDEN_FLOOR_MS);
    // A new round, under the goal's bucket, opened by that widening.
    expect((await goalRounds()).filter((r) => r.state === 'OPEN').length).toBeGreaterThanOrEqual(1);
    expect((await goalRounds()).length).toBeGreaterThan(afterFirst);

    // And the next one waits out the interval again: no spare surface means one base-cap ask per interval, not per pass.
    expect((await pass(widenedAt! + 5 * MIN, readPlan)).widened).toBe(false);
  });

  it('an ask the gate refused does not restart the floor: the goal gets its round once the gate clears, not a whole interval later (F2)', async () => {
    const { GOAL_WIDEN_FLOOR_MS, GOAL_TOP_UP_MS } = await import('../server/services/goals/plan.ts');
    expect(await cashSpareSurfaces(projectId)).toBe(0);
    const readPlan = await firstReadOnly();
    const t0 = Date.now();
    expect((await pass(t0, readPlan)).widened).toBe(true);
    await settleAll();
    const afterFirst = (await goalRounds()).length;

    // A gate closes (routine focus with a ceiling of 0, which also stops constructed rounds): the floor's ask past its interval is refused, opens nothing, and says why.
    process.env['BRAIN_CASH_RESEARCH_MAX'] = '0';
    // The pass at the refresh interval spends itself on the scheduled re-read, which fails; the next is the floor's.
    expect((await pass(t0 + GOAL_WIDEN_FLOOR_MS + MIN, readPlan)).widened).toBe(false);
    const askedAt = t0 + GOAL_WIDEN_FLOOR_MS + 3 * MIN;
    expect((await pass(askedAt, readPlan)).widened).toBe(true);
    expect((await goalRounds()).length).toBe(afterFirst);
    const refusals = (await cashEventsOfKindInProject(projectId, GOAL_DISCOVERY_REFUSED_EVENT)).filter((e) => (e.detail as Record<string, unknown>)?.goalId === goalId);
    expect(refusals.some((e) => (e.detail as Record<string, unknown>).reason === 'FOCUS')).toBe(true);

    // The gate opens again. Within the top-up cadence of the refused ask, the goal is not asked again (no per-pass hammering)...
    delete process.env['BRAIN_CASH_RESEARCH_MAX'];
    expect((await pass(askedAt + MIN, readPlan)).widened).toBe(false);
    // ...and once it has passed, the refused ask did not restart the floor: the goal is given a round now, not GOAL_WIDEN_FLOOR_MS after the refusal.
    const retryAt = askedAt + GOAL_TOP_UP_MS + MIN;
    expect(retryAt - askedAt).toBeLessThan(GOAL_WIDEN_FLOOR_MS);
    expect((await pass(retryAt, readPlan)).widened).toBe(true);
    expect((await goalRounds()).length).toBeGreaterThan(afterFirst);
    // A widening that opened a round restarts the floor as before.
    expect((await pass(retryAt + GOAL_TOP_UP_MS + MIN, readPlan)).widened).toBe(false);
  });

  it('never adds rounds past the goal\'s live cap however many floor intervals pass', async () => {
    const { GOAL_WIDEN_FLOOR_MS } = await import('../server/services/goals/plan.ts');
    expect(await cashSpareSurfaces(projectId)).toBe(0);
    const readPlan = await firstReadOnly();
    const t0 = Date.now();
    await pass(t0, readPlan);
    for (let k = 1; k <= 2 * MAX_LIVE_GOAL_ROUNDS; k += 1) {
      await pass(t0 + k * (GOAL_WIDEN_FLOOR_MS + MIN), readPlan);
      const open = (await goalRounds()).filter((r) => r.state === 'OPEN');
      // Lens rounds and construction's share together stay inside the base cap (spare is 0).
      expect(open.length).toBeLessThanOrEqual(MAX_LIVE_GOAL_ROUNDS);
    }
  });

  it('a goal past its deadline is not widened by the floor (C-10)', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const readPlan = await firstReadOnly();
    const t0 = Date.now();
    await pass(t0, readPlan);
    // The deadline passes between reads.
    await getDb().run('UPDATE workstreams SET due_at = ? WHERE id = ?', [new Date(t0 + 10 * MIN).toISOString(), goalId]);
    for (const offset of [31, 36, 41, 46]) {
      expect((await pass(t0 + offset * MIN, readPlan)).widened).toBe(false);
    }
  });
});

describe('the restart seed reads only this goal\'s rounds (repair-F3)', () => {
  it('a bucket that differs from the goal id only where the id has `_` is not this goal\'s round', async () => {
    const { getDb } = await import('../server/db/database.ts');
    const { lastWidenedAt, forgetGoalReadings } = await import('../server/services/goals/plan.ts');
    expect(goalId).toContain('_');
    const readPlan = await firstReadOnly();
    await pass(Date.now(), readPlan);
    const own = await goalRounds();
    expect(own.length).toBeGreaterThan(0);
    // Move every round the goal opened under a lookalike bucket: `_` → `X`, the one character an unescaped LIKE matches anywhere.
    const lookalike = (bucket: string) => bucket.replace(`goal-${goalId}`, `goal-${goalId.replace(/_/g, 'X')}`);
    for (const r of own) {
      await getDb().run('UPDATE cash_discovery_rounds SET bucket_id = ? WHERE id = ?', [lookalike(r.bucketId), r.id]);
    }
    expect(await goalRounds()).toHaveLength(0);
    // A restart: the process record is gone, so the seed comes from the rows.
    forgetGoalReadings();
    expect(await lastWidenedAt(goalId)).toBe(0);
    // And the goal's own rounds are still read: put one back under its real bucket.
    const first = own[0]!;
    await getDb().run('UPDATE cash_discovery_rounds SET bucket_id = ? WHERE id = ?', [first.bucketId, first.id]);
    forgetGoalReadings();
    expect(await lastWidenedAt(goalId)).toBe(Date.parse(first.openedAt));
  });
});
