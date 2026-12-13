/**
 * CAPABILITY:GOAL_PLAN.OPENINGS.SEARCH_WIDENS (attempt 3, 2026-12-13): a goal
 * short of a recommendable plan keeps opening rounds when the fleet has no
 * spare research surface.
 *
 * Production read 0 of 20 short goals opening a round in the window. Between
 * plan refreshes the goal pass tops a short goal's search up, and it did so
 * only when `cashSpareSurfaces` reported a spare surface — so while the fleet
 * was busy a goal not due for a re-read asked nothing at all, even with its
 * own live cap empty. Spare surfaces raise the cap; they never decide whether
 * a short goal searches. The live cap, each lens's cool-off and the discovery
 * gate still refuse inside the openers, and this test holds them to it.
 *
 * Driven through the entry point production runs (`advanceGoalPlans`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../server/services/cash/researchRoom.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../server/services/cash/researchRoom.ts')>();
  // The busy fleet production ran on: no research surface is idle.
  return { ...real, cashSpareSurfaces: async () => 0 };
});

// Pass-through spies: review F2 — the zero-spare top-up must not run the whole widening for every short goal.
const widenSpies = vi.hoisted(() => ({ paths: [] as number[], routes: [] as number[] }));
vi.mock('../server/services/goals/pathResearch.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../server/services/goals/pathResearch.ts')>();
  return { ...real, researchGoalPaths: (...args: Parameters<typeof real.researchGoalPaths>) => { widenSpies.paths.push(Date.now()); return real.researchGoalPaths(...args); } };
});
vi.mock('../server/services/goals/routeProposal.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../server/services/goals/routeProposal.ts')>();
  return {
    ...real,
    armRouteProposal: (...args: Parameters<typeof real.armRouteProposal>) => {
      // The retry-only ask runs on every pass by design; only the widening's own ask is counted.
      const retryOnly = (args[4] as { retryOnly?: boolean } | undefined)?.retryOnly === true;
      if (!retryOnly) widenSpies.routes.push(Date.now());
      return real.armRouteProposal(...args);
    },
  };
});

import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate, setLifecycle } from '../server/services/cash/lifecycle.ts';
import { listRounds } from '../server/repos/cashDiscovery.ts';
import { getDb } from '../server/db/database.ts';
import { MAX_LIVE_GOAL_ROUNDS, ROUND_COOL_OFF_MS } from '../server/services/cash/discovery.ts';
import type { CashDiscoveryRound } from '../server/domain/types.ts';

let projectId = '';
let userId = '';
let goalId = '';

const MIN = 60_000;

beforeEach(async () => {
  const fixture = await freshProject();
  projectId = fixture.project.id;
  const user = await createUser({
    email: `search-widens-${Math.random().toString(36).slice(2, 10)}@example.test`,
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

/** Every round of this goal, lens and constructed. */
async function mine(): Promise<CashDiscoveryRound[]> {
  return (await listRounds(projectId)).filter((r) => r.bucketId === `goal-${goalId}` || r.bucketId.startsWith(`goal-${goalId}-`));
}
const open = async () => (await mine()).filter((r) => r.state === 'OPEN');
const lens = (rs: readonly CashDiscoveryRound[]) => rs.filter((r) => !r.bucketId.includes('-mx-'));

async function pass(at: number): Promise<{ asked: number; read: number }> {
  const { advanceGoalPlans } = await import('../server/services/goals/plan.ts');
  const out = await advanceGoalPlans(new Date(at));
  return { asked: out.asked, read: (out as unknown as { read?: number }).read ?? 0 };
}

/** Settle every OPEN round of the goal as searched-and-found-nothing, `ago` ms in the past. */
async function settle(ago: number): Promise<void> {
  const at = new Date(Date.now() - ago).toISOString();
  for (const r of await open()) {
    await getDb().run("UPDATE cash_discovery_rounds SET state = 'HARVESTED', harvested_at = ?, opened_at = ? WHERE id = ?", [at, at, r.id]);
  }
}

describe('a short goal keeps searching with no spare research surface (CAPABILITY:GOAL_PLAN.OPENINGS.SEARCH_WIDENS)', () => {
  it('between refreshes, with the fleet busy and its cap not held, the top-up opens a lens round', async () => {
    const start = Date.now();
    // The first pass reads the plan (due: FIRST) and asks its first lens at the base cap.
    await pass(start);
    const first = lens(await open());
    expect(first.length).toBeGreaterThanOrEqual(1);
    expect((await open()).length).toBeLessThan(MAX_LIVE_GOAL_ROUNDS + 1);
    // Six minutes on: not due for a re-read (inputs unchanged, inside the refresh), past the top-up interval.
    const before = (await mine()).length;
    const topUp = await pass(start + 6 * MIN);
    // Before the fix the top-up asked only with a spare surface: zero here, so nothing opened.
    expect(topUp.asked).toBeGreaterThanOrEqual(1);
    expect((await mine()).length).toBeGreaterThan(before);
  });

  it('with no spare surface the top-up opens only a lens round, not the whole widening (review F2, §63)', async () => {
    const start = Date.now();
    await pass(start);
    widenSpies.paths.length = 0;
    widenSpies.routes.length = 0;
    const roundsBefore = await mine();
    const topUp = await pass(start + 6 * MIN);
    // Still searching: one lens round opened at the base cap.
    expect(topUp.read).toBe(0);
    expect(topUp.asked).toBe(1);
    const added = (await mine()).filter((r) => !roundsBefore.some((b) => b.id === r.id));
    expect(lens(added)).toHaveLength(added.length);
    // But no path research, no route proposal and no construction ran for this goal in the top-up.
    expect(widenSpies.paths).toHaveLength(0);
    expect(widenSpies.routes).toHaveLength(0);
  });

  it('after a restart (no reading held in process) the search keeps opening rounds, through the re-read and the top-up after it', async () => {
    const start = Date.now();
    await pass(start);
    const { forgetGoalReadings } = await import('../server/services/goals/plan.ts');
    forgetGoalReadings();
    const before = (await mine()).length;
    // A restart forgets what the inputs were, so the plan is re-read once its floor passes, and the read widens.
    const reread = await pass(start + 6 * MIN);
    expect(reread.read).toBeGreaterThanOrEqual(1);
    expect((await mine()).length).toBeGreaterThan(before);
    // The re-read holds a reading again; the next pass is not due for one (inside the refresh), so it is the
    // top-up that must keep the short goal searching with the fleet still busy — the path production starved.
    // That re-read filled the live cap; let those rounds settle barren a cool-off ago, so neither the cap nor a
    // cool-off refuses and only the fleet being busy stands between the goal and its next round.
    await settle(ROUND_COOL_OFF_MS + MIN);
    expect(await open()).toHaveLength(0);
    const afterReread = (await mine()).length;
    const topUp = await pass(start + 12 * MIN);
    expect(topUp.read).toBe(0);
    expect(topUp.asked).toBeGreaterThanOrEqual(1);
    expect((await mine()).length).toBeGreaterThan(afterReread);
  });

  it('the live cap still refuses: a goal whose cap is held opens nothing more', async () => {
    const start = Date.now();
    let k = 0;
    for (; k < 6 * MAX_LIVE_GOAL_ROUNDS; k += 1) {
      const out = await pass(start + k * 6 * MIN);
      if (k > 0 && out.asked === 0) break;
    }
    const held = await open();
    expect(lens(held).length).toBeGreaterThanOrEqual(1);
    expect(held.length).toBeGreaterThanOrEqual(MAX_LIVE_GOAL_ROUNDS);
    const lensBefore = lens(held).length;
    const out = await pass(start + (k + 1) * 6 * MIN);
    expect(out.asked).toBe(0);
    expect(lens(await open()).length).toBe(lensBefore);
  });

  it('the discovery gate still refuses: with Cash Mode no longer active the top-up opens nothing', async () => {
    const start = Date.now();
    await pass(start);
    expect((await setLifecycle({ projectId, to: 'WINDING_DOWN', actorUserId: userId, reason: 'test: the sprint is winding down' })).ok).toBe(true);
    const before = (await mine()).length;
    const out = await pass(start + 6 * MIN);
    expect(out.asked).toBe(0);
    expect((await mine()).length).toBe(before);
  });

  it('the cool-off still refuses: a lens asked inside its cool-off is not asked again', async () => {
    const start = Date.now();
    await pass(start);
    // Every round settles barren just now: each lens asked is inside its cool-off.
    await settle(MIN);
    const asked = new Set((await mine()).map((r) => r.bucketId));
    await pass(start + 6 * MIN);
    const reasked = (await mine()).filter((r) => r.state === 'OPEN' && asked.has(r.bucketId));
    expect(reasked).toHaveLength(0);
    expect(ROUND_COOL_OFF_MS).toBeGreaterThan(6 * MIN);
  });
});
