import { afterEach, expect, it, vi } from 'vitest';
import * as database from '../server/db/database.ts';
import * as pressure from '../server/db/pressure.ts';
import { startDispatcher, stopDispatcher } from '../server/services/dispatch/loop.ts';
import { readGoalPlanningRuntime, touchLiveness } from '../server/services/infra/incidents.ts';
import { goalPlanningRuntime } from '../server/services/planning/planningMeter.ts';
import { freshProject } from './helpers.ts';

afterEach(() => {
  stopDispatcher();
  goalPlanningRuntime.checkpoint = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('publishes planner liveness during a stuck dispatch only when workload capacity is idle', async () => {
  await freshProject();
  const revision = 'served-planner-revision';
  vi.stubEnv('BRAIN_REVISION', revision);
  await touchLiveness(true);
  const db = database.getDb();
  const all = db.all.bind(db);
  let hungSql: string | null = null;
  let dispatchReads = 0;
  vi.spyOn(db, 'all').mockImplementation(((sql: string, params?: unknown[]) => {
    hungSql ??= sql;
    if (sql === hungSql) {
      dispatchReads += 1;
      return new Promise(() => undefined);
    }
    return all(sql, params as never);
  }) as typeof db.all);
  const workload = { total: 8, max: 8, idle: 0, waiting: 2, timeoutMs: 10_000 };
  vi.spyOn(database, 'databasePoolReadings').mockReturnValue({ workload, control: null });
  const reading = pressure.databasePressure();
  const livePressure = vi.spyOn(pressure, 'databasePressure').mockReturnValue({ ...reading, state: 'SHEDDING' });
  const run = db.run.bind(db);
  let leaveWritePending = false;
  const writes = vi.spyOn(db, 'run').mockImplementation(((sql: string, params?: unknown[]) => {
    if (leaveWritePending && sql.startsWith('UPDATE runtime_liveness')) return new Promise(() => undefined);
    return run(sql, params as never);
  }) as typeof db.run);
  const livenessWrites = () => writes.mock.calls.filter(([sql]) => sql.startsWith('UPDATE runtime_liveness')).length;

  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  startDispatcher(10_000);
  await vi.advanceTimersByTimeAsync(130_000);
  expect(dispatchReads).toBe(1);
  expect(livenessWrites()).toBe(0);
  expect(await readGoalPlanningRuntime(revision)).toMatchObject({ status: 'UNOBSERVED' });

  // Neither an idle connection under shedding nor a normal pool with waiters can publish.
  workload.idle = 1;
  await vi.advanceTimersByTimeAsync(10_000);
  livePressure.mockReturnValue({ ...reading, state: 'NORMAL' });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(livenessWrites()).toBe(0);

  workload.waiting = 0;
  const checkpoint = { at: new Date().toISOString(), decision: 'STARTED' as const };
  goalPlanningRuntime.checkpoint = checkpoint;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await readGoalPlanningRuntime(revision)).toMatchObject({ status: 'OBSERVED', activity: { checkpoint } });
  expect(livenessWrites()).toBe(1);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(livenessWrites()).toBe(1);

  leaveWritePending = true;
  await vi.advanceTimersByTimeAsync(70_000);
  expect(livenessWrites()).toBe(2);
  expect(dispatchReads).toBe(1);
});
