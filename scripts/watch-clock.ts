/**
 * The engineering watch's own clock — `engineering-watch.yml`'s `next-tick` job.
 *
 * Why: the watch had two clocks and both failed on 2026-12-02/03. Its cron
 * ('23 *\/3 * * *') was due four times on 2026-12-02 and GitHub fired none of
 * them; its `workflow_run` on the Postgres suite fires only when somebody pushes
 * production, so without pushes the autonomous watch stops.
 *
 * Brain's production server cannot be the third clock: it holds no forge
 * credential at all (`server/services/factory/forge.ts` is read-only and
 * unauthenticated by design, §27, and `BRAIN_FORGE_TOKEN` is not among the
 * deployment's secrets), and a write token on the server is a new credential.
 *
 * So each tick schedules the next. A `workflow_dispatch` raised with the run's
 * own `GITHUB_TOKEN` is the one event that token may raise, and dispatches are
 * not shed the way schedules are (`deploy.yml`'s hand-off job relies on the
 * same). The job waits until the interval has passed since the newest watch
 * run started, then dispatches the next — unless another run is already queued,
 * which then carries the clock. At most one run waits in the watch's
 * concurrency group, so there is never more than one chain; the cron and the
 * `workflow_run` stay as restarts if a dispatch is ever lost. To stop the
 * chain, disable the workflow or cancel the run.
 */
import { cliGet, type GitHubGet } from './release-wait.ts';

export const WATCH_INTERVAL_MS = 3 * 60 * 60 * 1000;
export const WATCH_WORKFLOW = 'engineering-watch.yml';

export interface WatchRun {
  id: number;
  status: string;
  created_at: string;
  run_started_at?: string | null;
}

export type ClockDecision = { decision: 'dispatch' | 'wait' | 'skip'; waitMs: number; reason: string };

/** Dispatch the next tick once the newest watch run is `intervalMs` old, unless another run already waits. */
export function watchClock(input: { now: number; selfRunId: number; runs: WatchRun[]; intervalMs?: number }): ClockDecision {
  const interval = input.intervalMs ?? WATCH_INTERVAL_MS;
  const waiting = input.runs.filter((run) => run.id !== input.selfRunId && run.status !== 'completed').map((run) => run.id);
  if (waiting.length) {
    return { decision: 'skip', waitMs: 0, reason: `watch run ${waiting.join(', ')} is already queued or running; it carries the clock` };
  }
  const starts = input.runs.map((run) => Date.parse(run.run_started_at ?? run.created_at)).filter((t) => Number.isFinite(t));
  if (!starts.length) return { decision: 'dispatch', waitMs: 0, reason: 'no watch run on record' };
  const newest = Math.max(...starts);
  const age = input.now - newest;
  const minutes = (ms: number) => Math.round(ms / 60_000);
  if (age >= interval) return { decision: 'dispatch', waitMs: 0, reason: `the newest watch run started ${minutes(age)} min ago` };
  return { decision: 'wait', waitMs: interval - age, reason: `the newest watch run started ${minutes(age)} min ago; next tick in ${minutes(interval - age)} min` };
}

export async function readWatchClock(get: GitHubGet, repo: string, selfRunId: number, now: number, intervalMs?: number): Promise<ClockDecision | null> {
  const listing = (await get(`/repos/${repo}/actions/workflows/${WATCH_WORKFLOW}/runs?per_page=20`)) as { workflow_runs?: WatchRun[] } | null;
  if (!listing?.workflow_runs) return null;
  return watchClock({ now, selfRunId, runs: listing.workflow_runs, intervalMs });
}

/**
 * Poll (every ≤15 min) until the clock says dispatch or skip. An unreadable API
 * waits out the interval from this job's own start and then dispatches: a
 * duplicate coalesces in the watch's one pending slot, a lost tick stops the loop.
 */
export async function awaitWatchClock(options: {
  get: GitHubGet;
  repo: string;
  selfRunId: number;
  log: (line: string) => void;
  intervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<'dispatch' | 'skip'> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const interval = options.intervalMs ?? WATCH_INTERVAL_MS;
  const fallbackDue = now() + interval;
  const POLL = 15 * 60_000;
  for (;;) {
    let clock: ClockDecision | null = null;
    try {
      clock = await readWatchClock(options.get, options.repo, options.selfRunId, now(), interval);
    } catch {
      clock = null;
    }
    if (!clock) {
      if (now() >= fallbackDue) {
        options.log('WATCH-CLOCK: UNREADABLE — the interval has passed; dispatching.');
        return 'dispatch';
      }
      options.log('WATCH-CLOCK: UNREADABLE — waiting and asking again.');
      await sleep(Math.min(POLL, fallbackDue - now()));
      continue;
    }
    options.log(`WATCH-CLOCK: ${clock.decision.toUpperCase()} — ${clock.reason}.`);
    if (clock.decision !== 'wait') return clock.decision;
    await sleep(Math.min(POLL, clock.waitMs));
  }
}

async function main(): Promise<void> {
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const selfRunId = Number(process.env.GITHUB_RUN_ID ?? 0);
  if (!repo) throw new Error('GITHUB_REPOSITORY is not set');
  const verdict = await awaitWatchClock({ get: cliGet(), repo, selfRunId, log: (line) => process.stdout.write(`${line}\n`) });
  process.exit(verdict === 'dispatch' ? 0 : 3);
}

if (process.argv[1] && process.argv[1].endsWith('watch-clock.ts')) {
  main().catch((error: unknown) => {
    process.stderr.write(`WATCH-CLOCK: ERROR ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
