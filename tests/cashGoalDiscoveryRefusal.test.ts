/**
 * ORIGINATED:GOAL_CONSTRAINT:OPENINGS.SEARCH_WIDENS — a short goal that opens
 * no round says why.
 *
 * Production: a goal sat blocked at GOAL_SEARCH_WIDENS for seven days and a
 * repair was HELD, because `openGoalDiscovery` returned null from one of five
 * branches and left no row naming which. Each null branch now records one
 * `CASH_GOAL_DISCOVERY_REFUSED` row naming its reason and the counts that
 * decided it, at most once per goal per reason per hour; the opening path
 * records none. No cap, cool-off, gate or focus rule changes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { cashEventsOfKindInProject } from '../server/repos/cashMode.ts';
import {
  GOAL_DISCOVERY_REFUSED_EVENT,
  MAX_LIVE_GOAL_ROUNDS,
  openGoalDiscovery,
  type GoalDiscoveryRefusalReason,
} from '../server/services/cash/discovery.ts';

let projectId = '';
let userId = '';
let goal: { id: string; title: string };
const savedFocus = process.env['BRAIN_CASH_RESEARCH_MAX'];

beforeEach(async () => {
  delete process.env['BRAIN_CASH_RESEARCH_MAX'];
  const fixture = await freshProject();
  projectId = fixture.project.id;
  const user = await createUser({
    email: `goal-refusal-${Math.random().toString(36).slice(2, 10)}@example.test`,
    displayName: 'Owner',
    password: 'correct horse battery staple',
  });
  userId = user.id;
  goal = await shortGoal();
});

/** A live goal with a due date and a settled-cash target far from reached. */
async function shortGoal(): Promise<{ id: string; title: string }> {
  const { createWorkstream, getWorkstream } = await import('../server/repos/register.ts');
  const { setTerms } = await import('../server/services/goals/decide.ts');
  const { setTarget } = await import('../server/services/goals/target.ts');
  const day = 24 * 60 * 60 * 1000;
  const g = await createWorkstream({ projectId, title: 'Collect cash fast', intent: 'Collect settled cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  await setTerms(g.id, { dueAt: new Date(Date.now() + 14 * day).toISOString(), ownerUserId: userId }, `person:${userId}`);
  expect(
    (await setTarget({
      goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 150_000, currency: 'USD', projectId,
      capitalCeilingCents: 20_000, hoursCeiling: 200, now: new Date(Date.now() - 60_000),
    } as Parameters<typeof setTarget>[0])).ok,
  ).toBe(true);
  return { id: g.id, title: g.title };
}

afterEach(() => {
  if (savedFocus === undefined) delete process.env['BRAIN_CASH_RESEARCH_MAX'];
  else process.env['BRAIN_CASH_RESEARCH_MAX'] = savedFocus;
});

async function activateSprint(): Promise<void> {
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize additional usable cash over the next few weeks.' })).ok).toBe(true);
}

function target(over: Partial<{ daysLeft: number | null; remainingCents: number }> = {}) {
  return {
    projectId,
    remainingCents: over.remainingCents ?? 150_000,
    currency: 'USD',
    metricLabel: 'settled cash',
    daysLeft: over.daysLeft === undefined ? 14 : over.daysLeft,
    capitalCeilingCents: 20_000,
    resources: null,
  };
}

async function refusals(): Promise<{ reason: GoalDiscoveryRefusalReason; detail: Record<string, unknown> }[]> {
  return (await cashEventsOfKindInProject(projectId, GOAL_DISCOVERY_REFUSED_EVENT)).map((e) => {
    const detail = (e.detail ?? {}) as Record<string, unknown>;
    return { reason: detail.reason as GoalDiscoveryRefusalReason, detail };
  });
}

const T0 = Date.parse('2026-12-01T12:00:00.000Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

/** Refused once, recorded once; refused again inside the hour, nothing new; past the hour, one more. */
async function expectOneRowPerHour(reason: GoalDiscoveryRefusalReason, ask: (now: string) => Promise<unknown>, offset = 0): Promise<void> {
  const before = (await refusals()).filter((r) => r.reason === reason).length;
  expect(await ask(at(offset))).toBeNull();
  const once = (await refusals()).filter((r) => r.reason === reason);
  expect(once.length).toBe(before + 1);
  expect(once.at(-1)!.detail.goalId).toBe(goal.id);
  expect(await ask(at(offset + 30))).toBeNull();
  expect((await refusals()).filter((r) => r.reason === reason).length).toBe(before + 1);
  expect(await ask(at(offset + 61))).toBeNull();
  expect((await refusals()).filter((r) => r.reason === reason).length).toBe(before + 2);
}

describe('a goal that opens no round records why (ORIGINATED:GOAL_CONSTRAINT:OPENINGS.SEARCH_WIDENS)', () => {
  it('GATE_CLOSED: no active sprint', async () => {
    await expectOneRowPerHour('GATE_CLOSED', (now) => openGoalDiscovery({ goal, target: target(), bestReach: null, now }));
    expect((await refusals()).every((r) => r.reason === 'GATE_CLOSED')).toBe(true);
  });

  it('FOCUS: routine focus on and the free lane does not own the research', async () => {
    await activateSprint();
    process.env['BRAIN_CASH_RESEARCH_MAX'] = '0';
    await expectOneRowPerHour('FOCUS', (now) => openGoalDiscovery({ goal, target: target(), bestReach: null, now }));
  });

  it('WINDOW_CLOSED: no days left, or nothing left to reach', async () => {
    await activateSprint();
    await expectOneRowPerHour('WINDOW_CLOSED', (now) => openGoalDiscovery({ goal, target: target({ daysLeft: 0 }), bestReach: null, now }));
    const row = (await refusals()).find((r) => r.reason === 'WINDOW_CLOSED')!;
    expect(row.detail.daysLeft).toBe(0);
  });

  it('CAP_HELD and NO_LENS_DUE; the opening path records no refusal', async () => {
    await activateSprint();
    // The opening path: rounds open until the live cap is held, and none of them leaves a refusal.
    for (let i = 0; i < MAX_LIVE_GOAL_ROUNDS; i += 1) {
      expect(await openGoalDiscovery({ goal, target: target(), bestReach: null, now: at(i) })).not.toBeNull();
    }
    expect(await refusals()).toEqual([]);

    // The cap is held by rounds that are young, not stalled: nothing gives its place.
    await expectOneRowPerHour('CAP_HELD', (now) => openGoalDiscovery({ goal, target: target(), bestReach: null, now }), 10);
    const cap = (await refusals()).find((r) => r.reason === 'CAP_HELD')!;
    expect(cap.detail.liveCap).toBe(MAX_LIVE_GOAL_ROUNDS);
    expect(cap.detail.holding).toBeGreaterThanOrEqual(MAX_LIVE_GOAL_ROUNDS);

    // With room for every lens, rounds open until each lens is open, and then no lens is due.
    let opened = 0;
    let last: unknown = {};
    for (let i = 0; i < 500 && last !== null; i += 1) {
      last = await openGoalDiscovery({ goal, target: target(), bestReach: null, now: at(200), liveCap: 10_000 });
      if (last !== null) opened += 1;
    }
    expect(last).toBeNull();
    expect(opened).toBeGreaterThan(0);
    const due = (await refusals()).filter((r) => r.reason === 'NO_LENS_DUE');
    expect(due.length).toBe(1);
    expect(due[0]!.detail.lenses).toBe(due[0]!.detail.open);
    expect(due[0]!.detail.coolingOff).toBe(0);
    // Asked again inside the hour: still refused, still one row.
    expect(await openGoalDiscovery({ goal, target: target(), bestReach: null, now: at(230), liveCap: 10_000 })).toBeNull();
    expect((await refusals()).filter((r) => r.reason === 'NO_LENS_DUE').length).toBe(1);
  }, 120_000);
});
