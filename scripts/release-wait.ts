/**
 * Hold a merge into the canonical branch while a Deploy of the current tip is
 * still in its test gate — `npm run release-wait`, and the same check inside
 * the Factory release's merge (`scripts/factory-release.ts`).
 *
 * Why: a Deploy run asks three times whether its commit is still the canonical
 * tip, and a run whose tip moved deploys nothing (FAC-6, "Superseded by a newer
 * canonical tip"). Measured over 67 hours ending 2026-11-18: 113 Deploy runs,
 * 44 live, 39 skipped their "Deploy to Fly" because another merge — a Factory
 * release or a session's — landed while they were in their ~30-minute gate.
 * Each supersession threw that gate away. A merge that waits for the in-flight
 * run to reach `flyctl deploy` costs the merger minutes and saves the lane the
 * whole gate; the next Deploy then releases both.
 *
 * It waits, it never cancels: the in-flight run is left alone, and the wait is
 * bounded (75 minutes) and fails open, like `.github/actions/await-release` —
 * a stuck Deploy must not stop every merge, and an unreadable Actions API is a
 * warning, not a refusal. Only a run on the canonical branch whose head *is*
 * the tip holds anything: a run for an older commit is already superseded and
 * waiting for it would save nothing.
 *
 * It also refuses one merge outright: the pull request's own `Postgres
 * (impacted)` check (`.github/workflows/postgres-impacted.yml`) red on the PR
 * head. That check runs the database-reaching tests the change reaches against
 * Postgres, which `test:impacted` on SQLite cannot see; merging past it red is
 * how the canonical branch went red after merge twice on 2026-12-03 (Postgres
 * suite run 47028727206), a whole Deploy cycle each. It waits for that check
 * while it runs, exits 4 when it is red, and — like the lane — passes with a
 * warning when it cannot be read or never ran, because no evidence is not red.
 * The other half of the lane, `--deploy-on-push` (`deployOnPush` below, run by
 * `.github/workflows/release-on-push.yml` on every push to the canonical
 * branch): a merge releases itself. On 2026-12-03 a session's background
 * "release-wait && merge && dispatch Deploy" died with its container (exit 137)
 * and the release was lost for ~20 minutes; and the release queue was 72% of
 * the engineering critical path (dfx_9f48b5843ef7). So the Deploy is no longer
 * a step somebody's process must survive to take: the push asks for it. It
 * dispatches only when no Deploy of the tip is queued, in flight or already
 * released, and it never cancels one — a newer push coalesces into the Deploy
 * group's single pending slot, which is the newest tip.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

export interface LaneRun {
  id: number;
  status: string;
  conclusion?: string | null;
  head_branch?: string | null;
  run_attempt?: number;
  head_sha: string;
}

export interface LaneJob {
  name: string;
  status: string;
  conclusion?: string | null;
  steps?: { name: string; status: string }[];
}

export type LaneDecision = { decision: 'wait' | 'go'; holding: number[]; reason: string };

/** The job and the step that put an image on Fly, as `deploy.yml` names them. */
export const FLY_JOB = 'Deploy to Fly';
export const FLY_STEP = 'Deploy';

/** Whether a Deploy run has reached `flyctl deploy` (or finished its Fly job). */
export function reachedFly(jobs: LaneJob[]): boolean {
  return jobs.some(
    (job) =>
      job.name === FLY_JOB &&
      (job.status === 'completed' ||
        (job.steps ?? []).some((step) => step.name === FLY_STEP && step.status !== 'queued' && step.status !== 'pending')),
  );
}

/** Wait while a Deploy of the canonical tip is in flight and has not reached Fly; go otherwise. */
export function releaseLane(input: { branch: string; tip: string; runs: { run: LaneRun; jobs: LaneJob[] }[] }): LaneDecision {
  const holding = input.runs
    .filter(({ run }) => run.status !== 'completed')
    .filter(({ run }) => (run.head_branch ?? input.branch) === input.branch && run.head_sha === input.tip)
    .filter(({ jobs }) => !reachedFly(jobs))
    .map(({ run }) => run.id);
  return holding.length
    ? {
        decision: 'wait',
        holding,
        reason: `Deploy run ${holding.join(', ')} of ${input.tip.slice(0, 12)} is in its gate; a merge now would supersede it`,
      }
    : { decision: 'go', holding: [], reason: 'no Deploy of the canonical tip is short of Fly' };
}

/** A GitHub GET: the parsed body, or null when it could not be read. */
export type GitHubGet = (path: string) => Promise<unknown>;

export async function readLane(get: GitHubGet, repo: string, branch: string): Promise<LaneDecision | null> {
  const head = (await get(`/repos/${repo}/branches/${encodeURIComponent(branch)}`)) as { commit?: { sha?: string } } | null;
  const tip = head?.commit?.sha;
  const listing = (await get(`/repos/${repo}/actions/workflows/deploy.yml/runs?branch=${encodeURIComponent(branch)}&per_page=20`)) as {
    workflow_runs?: LaneRun[];
  } | null;
  if (!tip || !listing?.workflow_runs) return null;
  const runs: { run: LaneRun; jobs: LaneJob[] }[] = [];
  for (const run of listing.workflow_runs) {
    if (run.status === 'completed' || run.head_sha !== tip) continue;
    const jobs = (await get(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=50`)) as { jobs?: LaneJob[] } | null;
    if (!jobs?.jobs) return null;
    runs.push({ run, jobs: jobs.jobs });
  }
  return releaseLane({ branch, tip, runs });
}

/** The pull-request check that runs the impacted, database-reaching tests on Postgres. */
export const PR_POSTGRES_WORKFLOW = 'postgres-impacted.yml';

export interface CheckRun {
  id: number;
  status: string;
  conclusion?: string | null;
  head_sha: string;
  html_url?: string;
}

export type PrCheckDecision = { decision: 'wait' | 'go' | 'red' | 'absent'; reason: string };

/** The newest run of the PR check on exactly this head: red, still running, green, or none. */
export function prPostgresCheck(input: { head: string; runs: CheckRun[] }): PrCheckDecision {
  const run = input.runs.filter((r) => r.head_sha === input.head).sort((a, b) => b.id - a.id)[0];
  const at = input.head.slice(0, 12);
  if (!run) return { decision: 'absent', reason: `no ${PR_POSTGRES_WORKFLOW} run on ${at}` };
  if (run.status !== 'completed') return { decision: 'wait', reason: `${PR_POSTGRES_WORKFLOW} run ${run.id} on ${at} is ${run.status}` };
  // Cancelled means a newer push superseded it, and that push is not this head; skipped and neutral ran nothing.
  if (run.conclusion === 'success') return { decision: 'go', reason: `${PR_POSTGRES_WORKFLOW} run ${run.id} passed on ${at}` };
  return {
    decision: 'red',
    reason: `${PR_POSTGRES_WORKFLOW} run ${run.id} on ${at} concluded ${run.conclusion ?? 'without a conclusion'}${run.html_url ? ` (${run.html_url})` : ''}: the impacted tests fail on Postgres`,
  };
}

/** The open PR from `branch` into the canonical branch, and its check's state on the PR head; null when unreadable or no PR. */
export async function readPrPostgresCheck(get: GitHubGet, repo: string, base: string, branch: string): Promise<PrCheckDecision | null> {
  const owner = repo.split('/')[0] ?? '';
  const pulls = (await get(`/repos/${repo}/pulls?state=open&base=${encodeURIComponent(base)}&head=${encodeURIComponent(`${owner}:${branch}`)}`)) as
    | { number: number; head?: { sha?: string } }[]
    | null;
  const head = Array.isArray(pulls) ? pulls[0]?.head?.sha : undefined;
  if (!head) return null;
  const listing = (await get(`/repos/${repo}/actions/workflows/${PR_POSTGRES_WORKFLOW}/runs?head_sha=${head}&per_page=20`)) as { workflow_runs?: CheckRun[] } | null;
  if (!listing?.workflow_runs) return null;
  return prPostgresCheck({ head, runs: listing.workflow_runs });
}

/** Wait while the PR check runs; 'red' refuses the merge. Bounded, and fails open on what it cannot read. */
export async function waitForPrPostgresCheck(options: {
  get: GitHubGet;
  repo: string;
  base: string;
  branch: string;
  log: (line: string) => void;
  timeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<'go' | 'red' | 'absent' | 'timeout' | 'unreadable'> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + (options.timeoutMs ?? 45 * 60 * 1000);
  for (;;) {
    let check: PrCheckDecision | null = null;
    try {
      check = await readPrPostgresCheck(options.get, options.repo, options.base, options.branch);
    } catch {
      check = null;
    }
    if (!check) {
      options.log(`PR-POSTGRES: UNREADABLE — no open PR from ${options.branch}, or the Actions API could not be read; not holding.`);
      return 'unreadable';
    }
    if (check.decision === 'go') {
      options.log(`PR-POSTGRES: GO — ${check.reason}.`);
      return 'go';
    }
    if (check.decision === 'red') {
      options.log(`PR-POSTGRES: RED — ${check.reason}. Fix it on the branch; do not merge.`);
      return 'red';
    }
    if (check.decision === 'absent') {
      options.log(`PR-POSTGRES: ABSENT — ${check.reason}; merging on the SQLite evidence alone.`);
      return 'absent';
    }
    if (now() >= deadline) {
      options.log(`PR-POSTGRES: TIMEOUT — ${check.reason}, still; not holding for ever.`);
      return 'timeout';
    }
    options.log(`PR-POSTGRES: WAIT — ${check.reason}.`);
    await sleep(options.pollMs ?? 30_000);
  }
}

export type PushDecision = { decision: 'dispatch' | 'skip'; tip: string; runs: number[]; reason: string };

/** A Deploy run whose "Deploy to Fly" job succeeded: released, not merely green (a superseded run is green too). */
export function released(jobs: LaneJob[]): boolean {
  return jobs.some((job) => job.name === FLY_JOB && job.conclusion === 'success');
}

/**
 * Whether a push to the canonical branch should dispatch Deploy for its tip.
 *
 * Skip when a Deploy of the tip is queued or in flight (it releases this tip),
 * when one already released it (never the full gate twice on one SHA), or when
 * one failed (a failed gate is a verdict; the fix is a new commit, whose push
 * asks again). Dispatch otherwise — including after a cancelled one, which is
 * what GitHub's one-pending-run-per-group eviction looks like. Runs of older
 * commits never hold it: they are superseded already, and the new Deploy waits
 * behind whichever of them is past its gate in the group, without cancelling it.
 */
export function deployOnPush(input: { branch: string; tip: string; runs: { run: LaneRun; jobs: LaneJob[] }[] }): PushDecision {
  const tip = input.tip;
  const short = tip.slice(0, 12);
  const ofTip = input.runs.filter(({ run }) => (run.head_branch ?? input.branch) === input.branch && run.head_sha === tip);
  const live = ofTip.filter(({ run }) => run.status !== 'completed').map(({ run }) => run.id);
  if (live.length) return { decision: 'skip', tip, runs: live, reason: `Deploy run ${live.join(', ')} of ${short} is queued or in flight and releases it` };
  const done = ofTip.find(({ run, jobs }) => run.conclusion === 'success' && released(jobs));
  if (done) return { decision: 'skip', tip, runs: [done.run.id], reason: `Deploy run ${done.run.id} already released ${short}` };
  const failed = ofTip.find(({ run }) => run.conclusion === 'failure' || run.conclusion === 'timed_out');
  if (failed) {
    return {
      decision: 'skip',
      tip,
      runs: [failed.run.id],
      reason: `Deploy run ${failed.run.id} of ${short} ended ${failed.run.conclusion}; a failed gate is a verdict, and the fix's own push asks again`,
    };
  }
  return { decision: 'dispatch', tip, runs: [], reason: `no Deploy of ${short} is queued, in flight or released` };
}

export async function readDeployOnPush(get: GitHubGet, repo: string, branch: string): Promise<PushDecision | null> {
  const head = (await get(`/repos/${repo}/branches/${encodeURIComponent(branch)}`)) as { commit?: { sha?: string } } | null;
  const tip = head?.commit?.sha;
  const listing = (await get(`/repos/${repo}/actions/workflows/deploy.yml/runs?branch=${encodeURIComponent(branch)}&per_page=30`)) as {
    workflow_runs?: LaneRun[];
  } | null;
  if (!tip || !listing?.workflow_runs) return null;
  const runs: { run: LaneRun; jobs: LaneJob[] }[] = [];
  for (const run of listing.workflow_runs) {
    if (run.head_sha !== tip) continue;
    // Only a green run needs its jobs read: green-and-superseded released nothing.
    if (run.status === 'completed' && run.conclusion === 'success') {
      const jobs = (await get(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=50`)) as { jobs?: LaneJob[] } | null;
      if (!jobs?.jobs) return null;
      runs.push({ run, jobs: jobs.jobs });
    } else {
      runs.push({ run, jobs: [] });
    }
  }
  return deployOnPush({ branch, tip, runs });
}

export type ReleaseReceipt = {
  status: 'released' | 'pending' | 'failed' | 'unverified';
  mergeSha: string;
  markedSha: string | null;
  runId?: number;
  runAttempt?: number;
  match?: 'exact' | 'descendant';
};

/** Read the protected deployment receipt for a merged PR without taking any release action. */
export async function readReleaseReceipt(get: GitHubGet, repo: string, branch: string, number: string): Promise<ReleaseReceipt> {
  if (!/^[1-9][0-9]*$/.test(number)) throw new Error('Pass a pull request number to --verify-pr.');
  const read = (path: string) => get(`/repos/${repo}/${path}`);
  const pr = await read(`pulls/${number}`) as { merged?: boolean; merge_commit_sha?: string; base?: { ref?: string } } | null;
  const mergeSha = pr?.merge_commit_sha;
  if (!pr?.merged || pr.base?.ref !== branch || !mergeSha || !/^[a-f0-9]{40}$/.test(mergeSha)) {
    throw new Error('No merged pull request into the canonical branch was verified.');
  }
  const readMarker = async (): Promise<string | null> => {
    const marker = await read(`git/ref/tags/deployed/${encodeURIComponent(branch)}`) as { object?: { type?: string; sha?: string } } | null;
    const sha = marker?.object?.sha;
    return marker?.object?.type === 'commit' && sha && /^[a-f0-9]{40}$/.test(sha) ? sha : null;
  };
  const markedSha = await readMarker();
  const base = { mergeSha, markedSha };
  if (markedSha) {
    const comparison = markedSha === mergeSha ? 'identical'
      : (await read(`compare/${mergeSha}...${markedSha}`) as { status?: string } | null)?.status;
    if (comparison === 'identical' || comparison === 'ahead') {
      const listing = await read(`actions/workflows/deploy.yml/runs?branch=${encodeURIComponent(branch)}&head_sha=${markedSha}&per_page=20`) as { workflow_runs?: LaneRun[] } | null;
      for (const run of listing?.workflow_runs ?? []) {
        if (run.head_sha !== markedSha || run.status !== 'completed' || run.conclusion !== 'success'
          || !run.run_attempt || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) continue;
        const jobs = await read(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=50`) as { jobs?: LaneJob[] } | null;
        if (jobs?.jobs && released(jobs.jobs)) {
          const current = await readMarker();
          if (current !== markedSha) return { mergeSha, markedSha: current, status: 'unverified' };
          return { ...base, status: 'released', runId: run.id, runAttempt: run.run_attempt, match: markedSha === mergeSha ? 'exact' : 'descendant' };
        }
      }
    }
  }
  const listing = await read(`actions/workflows/deploy.yml/runs?branch=${encodeURIComponent(branch)}&head_sha=${mergeSha}&per_page=20`) as { workflow_runs?: LaneRun[] } | null;
  const exact = (listing?.workflow_runs ?? []).filter((run) => run.head_sha === mergeSha).sort((a, b) => b.id - a.id)[0];
  if (exact && exact.status !== 'completed') return { ...base, status: 'pending', runId: exact.id, runAttempt: exact.run_attempt };
  if (exact && (exact.conclusion === 'failure' || exact.conclusion === 'timed_out')) {
    return { ...base, status: 'failed', runId: exact.id, runAttempt: exact.run_attempt };
  }
  return { ...base, status: 'unverified' };
}

export const RELEASE_WAIT_MS = 75 * 60 * 1000;

/** Poll until the lane says go, or the bound passes. Fails open: never throws for the API's sake. */
export async function waitForReleaseLane(options: {
  get: GitHubGet;
  repo: string;
  branch: string;
  log: (line: string) => void;
  timeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<'go' | 'timeout' | 'unreadable'> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + (options.timeoutMs ?? RELEASE_WAIT_MS);
  const started = now();
  for (;;) {
    let lane: LaneDecision | null = null;
    try {
      lane = await readLane(options.get, options.repo, options.branch);
    } catch {
      lane = null;
    }
    if (!lane) {
      options.log('RELEASE-LANE: UNREADABLE — could not read the Actions API; merging without waiting.');
      return 'unreadable';
    }
    const waited = Math.round((now() - started) / 1000);
    if (lane.decision === 'go') {
      options.log(`RELEASE-LANE: GO — ${lane.reason}${waited ? ` (waited ${waited}s)` : ''}.`);
      return 'go';
    }
    if (now() >= deadline) {
      options.log(`RELEASE-LANE: TIMEOUT — ${lane.reason}, still, after ${waited}s; merging rather than holding for ever.`);
      return 'timeout';
    }
    options.log(`RELEASE-LANE: WAIT — ${lane.reason} (waited ${waited}s).`);
    await sleep(options.pollMs ?? 30_000);
  }
}

function repoFromGit(): string {
  const url = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout.trim();
  return /([^/:]+\/[^/]+?)(?:\.git)?$/.exec(url)?.[1] ?? '';
}

/**
 * The `gh` CLI when it is installed (it honours the session's proxy and its own
 * sign-in or GH_TOKEN; Node's fetch honours neither proxy), else fetch with a token.
 */
export function cliGet(): GitHubGet {
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? '';
  const hasGh = !spawnSync('gh', ['--version'], { encoding: 'utf8' }).error;
  if (!hasGh) {
    return async (path) => {
      const reply = await fetch(`https://api.github.com${path}`, {
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(30_000),
      });
      return reply.ok ? reply.json() : null;
    };
  }
  return async (path) => {
    const result = spawnSync('gh', ['api', path.replace(/^\//, '')], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    return result.status === 0 ? (JSON.parse(result.stdout) as unknown) : null;
  };
}

interface MergeablePull {
  state: string;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  reviewDecision: string | null;
  statusCheckRollup: { status?: string; conclusion?: string; state?: string }[];
}

export function mergeReadiness(pr: MergeablePull, base: string, expectedHead?: string): string | null {
  if (pr.state !== 'OPEN' || pr.baseRefName !== base || pr.isDraft || pr.isCrossRepository) {
    return 'Expected an open, ready, same-repository PR into the canonical branch.';
  }
  if (!/^[a-f0-9]{40}$/.test(pr.headRefOid) || (expectedHead && expectedHead !== pr.headRefOid)) {
    return 'The reviewed head changed or could not be read.';
  }
  if (pr.reviewDecision !== 'APPROVED') return 'GitHub has not recorded the required approval.';
  return null;
}

async function mergeApprovedPr(get: GitHubGet, repo: string, base: string, number: string): Promise<void> {
  if (!/^[1-9][0-9]*$/.test(number)) throw new Error('Pass a pull request number to --merge-pr.');
  const view = (): MergeablePull => {
    const fields = 'state,baseRefName,headRefName,headRefOid,isDraft,isCrossRepository,reviewDecision,statusCheckRollup';
    const proc = spawnSync('gh', ['pr', 'view', number, '--repo', repo, '--json', fields], { encoding: 'utf8' });
    if (proc.status !== 0) throw new Error(`Could not read approval for PR #${number}.`);
    return JSON.parse(proc.stdout) as MergeablePull;
  };
  const log = (line: string): void => { process.stdout.write(`${line}\n`); };
  const pr = view();
  const before = mergeReadiness(pr, base);
  if (before) throw new Error(before);

  const check = await waitForPrPostgresCheck({ get, repo, base, branch: pr.headRefName, log });
  if (check !== 'go') throw new Error('The impacted Postgres check did not pass. No merge was attempted.');
  await waitForReleaseLane({ get, repo, branch: base, log });
  const lane = await readLane(get, repo, base);
  if (lane?.decision !== 'go') throw new Error('The production release lane did not clear. No merge was attempted.');

  const current = view();
  const after = mergeReadiness(current, base, pr.headRefOid);
  if (after) throw new Error(after);
  const terminalChecks = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
  if (!Array.isArray(current.statusCheckRollup) || current.statusCheckRollup.some((check) =>
    check.status ? check.status !== 'COMPLETED' || !terminalChecks.has(check.conclusion ?? '') : check.state !== 'SUCCESS')) {
    throw new Error('A pull request check is incomplete or failed. No merge was attempted.');
  }
  const runs = await get(`/repos/${repo}/actions/workflows/${PR_POSTGRES_WORKFLOW}/runs?head_sha=${pr.headRefOid}&per_page=20`) as { workflow_runs?: CheckRun[] } | null;
  if (prPostgresCheck({ head: pr.headRefOid, runs: runs?.workflow_runs ?? [] }).decision !== 'go') {
    throw new Error('The current Postgres check is no longer green. No merge was attempted.');
  }
  // The forge still enforces current code ownership and the independent last-push approval.
  const merge = spawnSync('gh', ['pr', 'merge', number, '--repo', repo, '--merge', '--match-head-commit', pr.headRefOid], { stdio: 'inherit' });
  if (merge.status !== 0) throw new Error(`GitHub did not merge PR #${number}.`);
  log(`PR #${number} merged at reviewed head ${pr.headRefOid}. The canonical push starts the existing deployment workflow.`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const repo = flag('repo') ?? process.env.GITHUB_REPOSITORY ?? repoFromGit();
  const branch = fs.existsSync('.github/CANONICAL_BRANCH') ? fs.readFileSync('.github/CANONICAL_BRANCH', 'utf8').trim() : 'production';
  const get = cliGet();
  if (args.includes('--verify-pr')) {
    if (['--merge-pr', '--once', '--deploy-on-push'].some((option) => args.includes(option))) {
      throw new Error('Use --verify-pr on its own.');
    }
    const result = await readReleaseReceipt(get, repo, branch, flag('verify-pr') ?? '');
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.status !== 'released') process.exitCode = result.status === 'failed' ? 4 : 3;
    return;
  }
  if (args.includes('--merge-pr')) {
    if (args.includes('--once') || args.includes('--deploy-on-push')) throw new Error('Use --merge-pr on its own.');
    await mergeApprovedPr(get, repo, branch, flag('merge-pr') ?? '');
    return;
  }
  if (args.includes('--deploy-on-push')) {
    // Exit 0: dispatch (also when unreadable — a duplicate coalesces in the Deploy
    // group's pending slot; a missed release leaves production behind). Exit 3: skip.
    const push = await readDeployOnPush(get, repo, branch).catch(() => null);
    process.stdout.write(
      push ? `DEPLOY-ON-PUSH: ${push.decision.toUpperCase()} — ${push.reason}\n` : 'DEPLOY-ON-PUSH: UNREADABLE — dispatching; a duplicate coalesces.\n',
    );
    process.exit(push?.decision === 'skip' ? 3 : 0);
  }
  // The PR's own Postgres check first: a red one refuses the merge before the lane is worth waiting for.
  const current = flag('branch') ?? spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  if (current && current !== 'HEAD' && current !== branch) {
    const check = await waitForPrPostgresCheck({
      get,
      repo,
      base: branch,
      branch: current,
      log: (line) => process.stdout.write(`${line}\n`),
      ...(args.includes('--once') ? { timeoutMs: 0 } : {}),
    });
    if (check === 'red') process.exit(4);
  }
  if (args.includes('--once')) {
    const lane = await readLane(get, repo, branch).catch(() => null);
    process.stdout.write(`RELEASE-LANE: ${lane ? `${lane.decision.toUpperCase()} — ${lane.reason}` : 'UNREADABLE'}\n`);
    process.exit(lane?.decision === 'wait' ? 3 : 0);
  }
  const minutes = Number(flag('timeout-minutes') ?? 75);
  await waitForReleaseLane({ get, repo, branch, timeoutMs: minutes * 60_000, log: (line) => process.stdout.write(`${line}\n`) });
}

if (process.argv[1] && process.argv[1].endsWith('release-wait.ts')) {
  main().catch((error: unknown) => {
    process.stderr.write(`RELEASE-LANE: ERROR ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
