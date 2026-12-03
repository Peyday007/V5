/**
 * A goal round whose idea is waiting its turn in the launch queue is not
 * retired as "never launched" (dfx_7d5218be66c4, dfx_def38ba2b0fe).
 *
 * Production, 2026-12-03: 129 research rounds of goal wst_8338db0c964f47609b88
 * and 33 of wst_5e3a85b8ae854e2a9cc4 ended ABANDONED in seven days — every one
 * round 1 of a fresh lens — while RESEARCH_SLOTS read "341 launchable idea(s)
 * have a free slot in their own project's grant" and the launch pass, bounded
 * per tick under a saturated database, started a few a tick. The discovery pass
 * retired every goal round unlaunched for six hours unless the research grant
 * was full, so a judged, launchable idea that was only queued was REJECTED, its
 * round closed ABANDONED, and the lens asked in its place was a newer idea at
 * the back of the same queue. The goal's search ran on a treadmill and no
 * report reached its plan.
 *
 * Driven through the discovery pass production runs (`harvest` →
 * `closeEndedRounds`), with the ideas judged by the judgment writer
 * (`recordJudgment`) into the launch queue the launch pass reads.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { createGoal } from '../server/repos/russellAuthority.ts';
import { getCandidate, recordJudgment } from '../server/repos/russellCandidates.ts';
import { researchMissionSlotsFull, RESEARCH_WORK_CLASS } from '../server/services/russell/launch.ts';
import { nextLaunchable, queuedForLaunch } from '../server/services/russell/loop.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { listRounds } from '../server/repos/cashDiscovery.ts';
import { listCashEvents } from '../server/repos/cashMode.ts';
import { getDb } from '../server/db/database.ts';
import {
  harvest,
  MAX_LIVE_GOAL_ROUNDS,
  UNLAUNCHED_GOAL_ROUND_MS,
  UNLAUNCHED_QUEUED_GOAL_ROUND_MS,
} from '../server/services/cash/discovery.ts';
import type { CashDiscoveryRound } from '../server/domain/types.ts';

let projectId = '';
let userId = '';
let goalId = '';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (
    await createUser({
      email: `queued-goal-round-${Math.random().toString(36).slice(2, 10)}@example.test`,
      displayName: 'Owner',
      password: 'correct horse battery staple',
    })
  ).id;
  const { forgetGoalReadings } = await import('../server/services/goals/plan.ts');
  forgetGoalReadings();
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize additional usable cash over the next few weeks.' })).ok).toBe(true);
  const { createWorkstream, getWorkstream } = await import('../server/repos/register.ts');
  const { setTerms } = await import('../server/services/goals/decide.ts');
  const { setTarget } = await import('../server/services/goals/target.ts');
  const day = 24 * 60 * 60 * 1000;
  const g = await createWorkstream({ projectId, title: 'Collect cash fast', intent: 'Collect settled cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  await setTerms(g.id, { dueAt: new Date(Date.now() + 25 * day).toISOString(), ownerUserId: userId }, `person:${userId}`);
  expect(
    (await setTarget({
      goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 100_000_000, currency: 'USD', projectId,
      capitalCeilingCents: 300_000, hoursCeiling: 200, now: new Date(Date.now() - 60_000),
    } as Parameters<typeof setTarget>[0])).ok,
  ).toBe(true);
  goalId = g.id;
  // A research grant with room: the wait is never the grant's in these cases.
  await createGoal({
    projectId, ownerUserId: userId, createdByUserId: userId, name: 'Research grant',
    allowedWork: [RESEARCH_WORK_CLASS], maxMissions: 100, maxFragments: 1000, maxConcurrent: 50, maxProbes: 10,
  });
});

async function goalRounds(): Promise<CashDiscoveryRound[]> {
  return (await listRounds(projectId)).filter((r) => r.state === 'OPEN' && r.bucketId.startsWith(`goal-${goalId}`));
}

/** The goal pass asks its rounds, as production's plan pass does. */
async function openGoalRounds(): Promise<CashDiscoveryRound[]> {
  const { advanceGoalPlans } = await import('../server/services/goals/plan.ts');
  const start = Date.now();
  for (let k = 0; k < 2 * MAX_LIVE_GOAL_ROUNDS; k += 1) await advanceGoalPlans(new Date(start + k * 31 * 60_000));
  const open = await goalRounds();
  expect(open.length).toBeGreaterThanOrEqual(1);
  return open;
}

/** The judgment pass queues the idea with a compiled specification: the launch pass will take it in its turn. */
async function judgeIntoLaunchQueue(candidateId: string): Promise<void> {
  expect(
    await recordJudgment({
      candidateId,
      state: 'QUEUED',
      priority: 'EXPLORE',
      reason: 'worth asking',
      judgment: { missionSpec: { title: 'a goal question', objective: 'establish it', whyNow: 'the goal is short' } },
    }),
  ).toBe(true);
}

async function backdate(rounds: readonly CashDiscoveryRound[], ms: number): Promise<void> {
  const at = new Date(Date.now() - ms).toISOString();
  for (const r of rounds) await getDb().run('UPDATE cash_discovery_rounds SET opened_at = ? WHERE id = ?', [at, r.id]);
}

async function stopCauses(): Promise<Map<string, unknown>> {
  const out = new Map<string, unknown>();
  for (const e of await listCashEvents(projectId, 500)) {
    if (e.kind === 'CASH_DISCOVERY_ROUND_STOPPED') out.set(String((e.detail as Record<string, unknown>).roundId), (e.detail as Record<string, unknown>).cause);
  }
  return out;
}

describe('a queued goal idea keeps its round past the unlaunched expiry (dfx_7d5218be66c4)', () => {
  it('with research slots free, a round whose idea waits in the launch queue stays OPEN and its idea stays launchable', async () => {
    const open = await openGoalRounds();
    for (const r of open) await judgeIntoLaunchQueue(r.candidateId);
    expect(await researchMissionSlotsFull(projectId)).toBe(false);
    for (const r of open) expect(await queuedForLaunch(r.candidateId)).toBe(true);

    // Waited past the six-hour expiry behind other ideas, as production's did.
    await backdate(open, UNLAUNCHED_GOAL_ROUND_MS + 2 * 3_600_000);
    await harvest({ projectId, limit: 50 });

    const rounds = await listRounds(projectId);
    for (const r of open) {
      expect(rounds.find((x) => x.id === r.id)!.state).toBe('OPEN');
      expect((await getCandidate(r.candidateId))!.state).toBe('QUEUED');
    }
    // And the launch pass still reaches them in their turn.
    const window = (await nextLaunchable(50)).map((entry) => entry.candidateId);
    for (const r of open) expect(window).toContain(r.candidateId);
  });

  it('an idea that cannot launch from where it is (never judged) is still retired at six hours', async () => {
    const open = await openGoalRounds();
    for (const r of open) expect(await queuedForLaunch(r.candidateId)).toBe(false);
    await backdate(open, UNLAUNCHED_GOAL_ROUND_MS + 2 * 3_600_000);
    await harvest({ projectId, limit: 50 });
    const rounds = await listRounds(projectId);
    const causes = await stopCauses();
    for (const r of open) {
      expect(rounds.find((x) => x.id === r.id)!.state).toBe('ABANDONED');
      expect(causes.get(r.id)).toBe('ROUND_CAP_UNLAUNCHED_6H');
    }
  });

  it('a queued idea is not held for ever: past the queued bound its round is retired, kept and recorded', async () => {
    const open = await openGoalRounds();
    for (const r of open) await judgeIntoLaunchQueue(r.candidateId);
    await backdate(open, UNLAUNCHED_QUEUED_GOAL_ROUND_MS + 3_600_000);
    await harvest({ projectId, limit: 50 });
    const rounds = await listRounds(projectId);
    const causes = await stopCauses();
    for (const r of open) {
      expect(rounds.find((x) => x.id === r.id)!.state).toBe('ABANDONED');
      expect(causes.get(r.id)).toBe('ROUND_CAP_UNLAUNCHED_6H');
      expect((await getCandidate(r.candidateId))!.state).toBe('REJECTED');
    }
  });
});
