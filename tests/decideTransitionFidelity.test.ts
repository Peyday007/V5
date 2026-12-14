/**
 * The owner-objective transition (`changeObjective`) blocks words it cannot carry to the stored target, and a refusal
 * writes nothing (OPERATOR:CAPABILITY_BELOW_TARGET:53d90a5019e89339).
 *
 * Reproduced at db70d58: a goal counting $3,000 had its objective changed to "Earn $1,000 a week within 30 days". The
 * reader places no amount ("a rate, not a total"), so `restated` was null and the unplaced-money guard — which
 * `createGoal` applies to every cash reading — was skipped: the new words were stored with `ok: true` while the target
 * kept counting $3,000. The goal then planned the owner's new instruction against the old figure (ho-14), with nothing
 * blocking and nothing saying so. A change whose words name money the reader cannot place is now refused before any
 * write, exactly as creating the goal with those words would be.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { getWorkstream, listWorkstreamEvents } from '../server/repos/register.ts';
import { changeObjective, createGoal } from '../server/services/goals/decide.ts';

describe('changing a goal objective whose money the reader cannot place is refused, and writes nothing', () => {
  let projectId = '';
  let userId = '';

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `fid-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  });

  async function goalCounting3000() {
    const created = await createGoal({ projectId, objective: 'Collect $3,000 of settled cash within 30 days using no up-front capital.', actorRef: `person:${userId}`, userId, interpreter: null });
    if (!created.ok) throw new Error(created.reason);
    expect(created.target?.amountCents).toBe(300_000);
    return created.goal.id;
  }

  it('a rate the reader cannot read as a total: refused; intent, terms and target exactly as they were; no change event', async () => {
    const goalId = await goalCounting3000();
    const before = (await getWorkstream(goalId))!;
    const eventsBefore = (await listWorkstreamEvents(goalId)).length;

    const changed = await changeObjective(goalId, { intent: 'Earn $1,000 a week within 30 days.' }, `person:${userId}`);

    expect(changed.ok).toBe(false);
    expect(changed.reason).toMatch(/could not be read as the amount or a limit/);
    expect(changed.consequence).toBe('Nothing changed.');
    const after = (await getWorkstream(goalId))!;
    expect(after.intent).toBe(before.intent);
    expect(after.outcome).toBe(before.outcome);
    // dueAt is derived from an unstarted execution window and the clock (§119); the stored terms are these.
    expect(after.executionWindowDays).toBe(before.executionWindowDays);
    expect(after.executionStartedAt).toBe(before.executionStartedAt);
    expect(after.target).toEqual(before.target);
    const events = await listWorkstreamEvents(goalId);
    expect(events.length).toBe(eventsBefore);
    expect(events.some((one) => one.kind === 'GOAL_OBJECTIVE_CHANGED')).toBe(false);
  });

  it('a figure the reader cannot place beside a stated amount stays refused (unchanged behaviour)', async () => {
    const goalId = await goalCounting3000();
    const before = (await getWorkstream(goalId))!;
    const changed = await changeObjective(goalId, { intent: 'Collect $5,000 of settled cash within 30 days with $2,000 and $900.' }, `person:${userId}`);
    expect(changed.ok).toBe(false);
    expect((await getWorkstream(goalId))!.intent).toBe(before.intent);
    expect((await getWorkstream(goalId))!.target).toEqual(before.target);
  });

  it('words that state no money at all still change the objective and leave the target as it was', async () => {
    const goalId = await goalCounting3000();
    const changed = await changeObjective(goalId, { intent: 'Collect settled cash from repeat buyers.' }, `person:${userId}`);
    expect(changed.ok).toBe(true);
    const after = (await getWorkstream(goalId))!;
    expect(after.intent).toBe('Collect settled cash from repeat buyers.');
    expect(after.target?.amountCents).toBe(300_000);
  });

  it('a goal with no target keeps accepting words a goal without a target could be created with', async () => {
    const created = await createGoal({ projectId, objective: 'Find out which repeat buyers would pay for a weekly delivery.', actorRef: `person:${userId}`, userId, interpreter: null });
    if (!created.ok) throw new Error(created.reason);
    expect(created.goal.target).toBeNull();
    const changed = await changeObjective(created.goal.id, { intent: 'Find out which repeat buyers would pay $50 a week for a delivery.' }, `person:${userId}`);
    expect(changed.ok).toBe(true);
  });
});
