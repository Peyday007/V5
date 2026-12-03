/**
 * The engineering watch's third clock (`scripts/watch-clock.ts`): each tick
 * dispatches the next once the newest watch run is three hours old, unless a run
 * is already queued. On 2026-12-02 GitHub fired 0 of 4 due crons, and the other
 * clock needs a production push; this one needs neither. The forge is a stub.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { awaitWatchClock, watchClock, WATCH_INTERVAL_MS, type WatchRun } from '../scripts/watch-clock.ts';
import type { GitHubGet } from '../scripts/release-wait.ts';

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-03T00:00:00Z');
const at = (ms: number) => new Date(T0 + ms).toISOString();
const run = (id: number, status: string, startedMs: number): WatchRun => ({ id, status, created_at: at(startedMs), run_started_at: at(startedMs) });

describe('watchClock', () => {
  it('waits while the newest watch run is younger than three hours, for exactly the remainder', () => {
    const clock = watchClock({ now: T0 + 1 * HOUR, selfRunId: 10, runs: [run(10, 'in_progress', 0), run(9, 'completed', -3 * HOUR)] });
    expect(clock.decision).toBe('wait');
    expect(clock.waitMs).toBe(2 * HOUR);
  });

  it('dispatches once the newest watch run is three hours old', () => {
    expect(watchClock({ now: T0 + 3 * HOUR, selfRunId: 10, runs: [run(10, 'in_progress', 0)] }).decision).toBe('dispatch');
    expect(watchClock({ now: T0 + 5 * HOUR, selfRunId: 10, runs: [run(10, 'in_progress', 0), run(9, 'completed', -3 * HOUR)] }).decision).toBe('dispatch');
  });

  it('measures age from the newest run, not from this one', () => {
    // A later run started an hour after this one: the clock is that run's.
    const clock = watchClock({ now: T0 + 3 * HOUR, selfRunId: 10, runs: [run(10, 'in_progress', 0), run(11, 'completed', 1 * HOUR)] });
    expect(clock).toMatchObject({ decision: 'wait', waitMs: 1 * HOUR });
  });

  it('skips when another run is already queued: that run carries the clock, so there is one chain', () => {
    const clock = watchClock({ now: T0 + 4 * HOUR, selfRunId: 10, runs: [run(10, 'in_progress', 0), run(12, 'queued', 3.5 * HOUR)] });
    expect(clock).toMatchObject({ decision: 'skip' });
  });

  it('dispatches when there is no run on record', () => {
    expect(watchClock({ now: T0, selfRunId: 1, runs: [] }).decision).toBe('dispatch');
  });
});

describe('awaitWatchClock', () => {
  const forge = (runs: () => WatchRun[]): GitHubGet => async (path) =>
    path.startsWith('/repos/o/r/actions/workflows/engineering-watch.yml/runs') ? { workflow_runs: runs() } : null;

  it('sleeps until the run is three hours old and then dispatches, polling at most every 15 minutes', async () => {
    let clock = T0 + 10 * 60_000;
    const sleeps: number[] = [];
    const verdict = await awaitWatchClock({
      get: forge(() => [run(10, 'in_progress', 0)]),
      repo: 'o/r',
      selfRunId: 10,
      log: () => {},
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });
    expect(verdict).toBe('dispatch');
    expect(clock).toBe(T0 + WATCH_INTERVAL_MS);
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(15 * 60_000);
  });

  it('stands down when a run was queued while it slept', async () => {
    let clock = T0;
    const runs: WatchRun[] = [run(10, 'in_progress', 0)];
    const verdict = await awaitWatchClock({
      get: forge(() => runs),
      repo: 'o/r',
      selfRunId: 10,
      log: () => {},
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        if (clock >= T0 + HOUR && runs.length === 1) runs.push(run(12, 'queued', HOUR));
      },
    });
    expect(verdict).toBe('skip');
  });

  it('fails open after the interval when the Actions API never answers', async () => {
    let clock = T0;
    const verdict = await awaitWatchClock({
      get: async () => null,
      repo: 'o/r',
      selfRunId: 10,
      log: () => {},
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    expect(verdict).toBe('dispatch');
    expect(clock).toBe(T0 + WATCH_INTERVAL_MS);
  });
});

describe('engineering-watch.yml', () => {
  const workflow = fs.readFileSync('.github/workflows/engineering-watch.yml', 'utf8');

  it('carries its own clock: a job that dispatches the next tick, beside the cron and the push clock', () => {
    const job = workflow.slice(workflow.indexOf('\n  next-tick:'));
    expect(job.length).toBeGreaterThan(20);
    expect(job).toContain('npx tsx scripts/watch-clock.ts');
    expect(job).toContain('gh workflow run engineering-watch.yml');
    expect(job).toMatch(/actions: write/);
    // It waits from the start of the run, so it does not depend on the tick finishing.
    expect(job).not.toMatch(/^\s{4}needs:/m);
    expect(workflow).toMatch(/schedule:/);
    expect(workflow).toMatch(/workflow_run:/);
    expect(workflow).toMatch(/workflow_dispatch:/);
  });

  it('keeps one concurrency group that never cancels a running tick, so the dispatched tick waits', () => {
    expect(workflow).toMatch(/concurrency:\n {2}group: engineering-watch\n {2}cancel-in-progress: false/);
  });
});
