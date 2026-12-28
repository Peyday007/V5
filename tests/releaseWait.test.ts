/**
 * The merge hold in `scripts/release-wait.ts`: a merge waits while a Deploy of
 * the canonical tip is in its gate, and goes otherwise. The forge is a stub.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  type CheckRun,
  deployOnPush,
  mergeReadiness,
  prPostgresCheck,
  reachedFly,
  readDeployOnPush,
  readLane,
  readReleaseReceipt,
  releaseLane,
  waitForPrPostgresCheck,
  waitForReleaseLane,
  type GitHubGet,
  type LaneJob,
} from '../scripts/release-wait.ts';

const REPO = 'owner/repo';
const TIP = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

const gating: LaneJob[] = [
  { name: 'Typecheck and tests', status: 'in_progress', steps: [{ name: 'Tests', status: 'in_progress' }] },
  { name: 'Deploy to Fly', status: 'queued', steps: [] },
];
const preflight: LaneJob[] = [
  { name: 'Typecheck and tests', status: 'completed' },
  {
    name: 'Deploy to Fly',
    status: 'in_progress',
    steps: [
      { name: 'Pre-flight against the cloud database', status: 'in_progress' },
      { name: 'Deploy', status: 'pending' },
    ],
  },
];
const flying: LaneJob[] = [
  { name: 'Typecheck and tests', status: 'completed' },
  {
    name: 'Deploy to Fly',
    status: 'in_progress',
    steps: [
      { name: 'The ref must still be the canonical tip, now', status: 'completed' },
      { name: 'Deploy', status: 'in_progress' },
    ],
  },
];

function forge(runs: { id: number; status: string; conclusion?: string | null; head_sha: string; jobs: LaneJob[] }[], tip = TIP): GitHubGet {
  return async (path) => {
    if (path === `/repos/${REPO}/branches/production`) return { commit: { sha: tip } };
    if (path.startsWith(`/repos/${REPO}/actions/workflows/deploy.yml/runs`)) {
      return { workflow_runs: runs.map(({ jobs: _jobs, ...run }) => ({ ...run, head_branch: 'production' })) };
    }
    const id = Number(/actions\/runs\/(\d+)\/jobs/.exec(path)?.[1]);
    const run = runs.find((r) => r.id === id);
    return run ? { jobs: run.jobs } : null;
  };
}

describe('releaseLane', () => {
  it('waits while a Deploy of the tip is in its test gate or pre-flight', async () => {
    expect((await readLane(forge([{ id: 1, status: 'in_progress', head_sha: TIP, jobs: gating }]), REPO, 'production'))?.decision).toBe('wait');
    expect((await readLane(forge([{ id: 2, status: 'in_progress', head_sha: TIP, jobs: preflight }]), REPO, 'production'))?.decision).toBe('wait');
    expect((await readLane(forge([{ id: 3, status: 'queued', head_sha: TIP, jobs: [] }]), REPO, 'production'))?.holding).toEqual([3]);
  });

  it('goes once the run has reached Fly, when it is over, or when nothing is in flight', async () => {
    expect((await readLane(forge([{ id: 1, status: 'in_progress', head_sha: TIP, jobs: flying }]), REPO, 'production'))?.decision).toBe('go');
    expect((await readLane(forge([{ id: 1, status: 'completed', head_sha: TIP, jobs: gating }]), REPO, 'production'))?.decision).toBe('go');
    expect((await readLane(forge([]), REPO, 'production'))?.decision).toBe('go');
  });

  it('goes past a run for an older commit: it is already superseded', async () => {
    expect((await readLane(forge([{ id: 1, status: 'in_progress', head_sha: OLD, jobs: gating }]), REPO, 'production'))?.decision).toBe('go');
  });

  it('reads reaching Fly from the Deploy step or a finished Fly job', () => {
    expect(reachedFly(flying)).toBe(true);
    expect(reachedFly(preflight)).toBe(false);
    expect(reachedFly([{ name: 'Deploy to Fly', status: 'completed', steps: [] }])).toBe(true);
    expect(releaseLane({ branch: 'production', tip: TIP, runs: [{ run: { id: 9, status: 'in_progress', head_branch: 'feature', head_sha: TIP }, jobs: gating }] }).decision).toBe('go');
  });
});

describe('waitForReleaseLane', () => {
  it('holds until the run reaches Fly, then goes — and cancels nothing', async () => {
    let clock = 0;
    let polls = 0;
    const calls: string[] = [];
    const get: GitHubGet = async (path) => {
      calls.push(path);
      return forge([{ id: 1, status: 'in_progress', head_sha: TIP, jobs: polls >= 2 ? flying : gating }])(path);
    };
    const lines: string[] = [];
    const result = await waitForReleaseLane({
      get,
      repo: REPO,
      branch: 'production',
      log: (line) => lines.push(line),
      now: () => clock,
      sleep: async (ms) => {
        polls += 1;
        clock += ms;
      },
    });
    expect(result).toBe('go');
    expect(polls).toBe(2);
    expect(lines.filter((l) => l.startsWith('RELEASE-LANE: WAIT'))).toHaveLength(2);
    expect(calls.every((path) => !/cancel/.test(path))).toBe(true);
  });

  it('is bounded: it stops waiting at the timeout', async () => {
    let clock = 0;
    const result = await waitForReleaseLane({
      get: forge([{ id: 1, status: 'in_progress', head_sha: TIP, jobs: gating }]),
      repo: REPO,
      branch: 'production',
      log: () => {},
      timeoutMs: 75 * 60_000,
      pollMs: 30_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    expect(result).toBe('timeout');
    expect(clock).toBe(75 * 60_000);
  });

  it('fails open when the Actions API cannot be read', async () => {
    expect(await waitForReleaseLane({ get: async () => null, repo: REPO, branch: 'production', log: () => {} })).toBe('unreadable');
  });
});

describe("the PR's own Postgres check refuses a merge while it is red", () => {
  // 2026-12-03: tests/freeLaneCapacity.test.ts passed test:impacted on SQLite and failed the canonical branch's
  // Postgres suite after merge (run 47028727206, shard 8). The PR check runs that selection on Postgres first.
  const HEAD = 'c'.repeat(40);
  function prForge(runs: CheckRun[] | null, pulls: unknown = [{ number: 7, head: { sha: HEAD } }]): { get: GitHubGet; calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      get: async (path) => {
        calls.push(path);
        if (path.startsWith(`/repos/${REPO}/pulls?`)) return pulls;
        if (path.startsWith(`/repos/${REPO}/actions/workflows/postgres-impacted.yml/runs?head_sha=${HEAD}`)) return runs ? { workflow_runs: runs } : null;
        return null;
      },
    };
  }
  const wait = (get: GitHubGet, extra: Partial<Parameters<typeof waitForPrPostgresCheck>[0]> = {}) =>
    waitForPrPostgresCheck({ get, repo: REPO, base: 'production', branch: 'claude/x', log: () => {}, ...extra });

  it('reads the newest run on exactly the PR head', () => {
    const runs: CheckRun[] = [
      { id: 1, status: 'completed', conclusion: 'failure', head_sha: HEAD },
      { id: 2, status: 'completed', conclusion: 'success', head_sha: HEAD },
      { id: 3, status: 'completed', conclusion: 'failure', head_sha: OLD },
    ];
    expect(prPostgresCheck({ head: HEAD, runs }).decision).toBe('go');
    expect(prPostgresCheck({ head: HEAD, runs: runs.slice(0, 1) }).decision).toBe('red');
    expect(prPostgresCheck({ head: HEAD, runs: [{ id: 4, status: 'in_progress', head_sha: HEAD }] }).decision).toBe('wait');
    expect(prPostgresCheck({ head: HEAD, runs: [runs[2]!] }).decision).toBe('absent');
  });

  it('refuses a red check, and asks for the open PR from this branch into the canonical one', async () => {
    const { get, calls } = prForge([{ id: 9, status: 'completed', conclusion: 'failure', head_sha: HEAD }]);
    expect(await wait(get)).toBe('red');
    expect(calls[0]).toBe(`/repos/${REPO}/pulls?state=open&base=production&head=${encodeURIComponent('owner:claude/x')}`);
  });

  it('holds while the check runs, then goes when it passes', async () => {
    let clock = 0;
    let polls = 0;
    const get: GitHubGet = async (path) =>
      prForge([{ id: 9, status: polls >= 1 ? 'completed' : 'in_progress', conclusion: polls >= 1 ? 'success' : null, head_sha: HEAD }]).get(path);
    const result = await wait(get, {
      now: () => clock,
      sleep: async (ms) => {
        polls += 1;
        clock += ms;
      },
    });
    expect(result).toBe('go');
    expect(polls).toBe(1);
  });

  it('fails open on no PR, no run or an unreadable API: no evidence is not red', async () => {
    expect(await wait(prForge([], []).get)).toBe('unreadable');
    expect(await wait(prForge([]).get)).toBe('absent');
    expect(await wait(prForge(null).get)).toBe('unreadable');
    let clock = 0;
    const running = prForge([{ id: 9, status: 'queued', head_sha: HEAD }]).get;
    const result = await wait(running, {
      timeoutMs: 60_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    expect(result).toBe('timeout');
  });
});

/**
 * A merge releases itself (2026-12-03): `release-on-push.yml` asks `deployOnPush`
 * on every canonical push, so a Deploy no longer depends on the merging session's
 * process surviving. It never cancels and never puts one SHA through the gate twice.
 */
describe('deployOnPush', () => {
  const shipped: LaneJob[] = [
    { name: 'Typecheck and tests', status: 'completed', conclusion: 'success' },
    { name: 'Deploy to Fly', status: 'completed', conclusion: 'success' },
  ];
  const supersededJobs: LaneJob[] = [
    { name: 'Refuse a branch that is not canonical', status: 'completed', conclusion: 'success' },
    { name: 'Deploy to Fly', status: 'completed', conclusion: 'skipped' },
  ];
  const decide = async (runs: Parameters<typeof forge>[0], tip = TIP) => (await readDeployOnPush(forge(runs, tip), REPO, 'production'))?.decision;

  it('dispatches when no Deploy of the tip exists, even while an older commit is in its gate', async () => {
    expect(await decide([])).toBe('dispatch');
    expect(await decide([{ id: 1, status: 'in_progress', head_sha: OLD, jobs: gating }])).toBe('dispatch');
    expect(await decide([{ id: 1, status: 'completed', conclusion: 'success', head_sha: OLD, jobs: shipped }])).toBe('dispatch');
  });

  it('does not dispatch a second Deploy while one of the tip is queued or in its gate', async () => {
    expect(await decide([{ id: 7, status: 'queued', head_sha: TIP, jobs: [] }])).toBe('skip');
    const held = await readDeployOnPush(forge([{ id: 8, status: 'in_progress', head_sha: TIP, jobs: gating }]), REPO, 'production');
    expect(held).toMatchObject({ decision: 'skip', runs: [8] });
  });

  it('never puts a released tip through the gate again, but reads a green superseded run as not released', async () => {
    expect(await decide([{ id: 3, status: 'completed', conclusion: 'success', head_sha: TIP, jobs: shipped }])).toBe('skip');
    expect(await decide([{ id: 4, status: 'completed', conclusion: 'success', head_sha: TIP, jobs: supersededJobs }])).toBe('dispatch');
  });

  it('redispatches after an evicted (cancelled) Deploy, and leaves a failed gate to the fix\'s own push', async () => {
    expect(await decide([{ id: 5, status: 'completed', conclusion: 'cancelled', head_sha: TIP, jobs: [] }])).toBe('dispatch');
    expect(await decide([{ id: 6, status: 'completed', conclusion: 'failure', head_sha: TIP, jobs: [] }])).toBe('skip');
  });

  it('decides on the current tip, not the pushed commit, and ignores other branches', () => {
    const feature = { run: { id: 9, status: 'in_progress', head_branch: 'feature', head_sha: TIP }, jobs: gating };
    expect(deployOnPush({ branch: 'production', tip: TIP, runs: [feature] }).decision).toBe('dispatch');
  });

  it('is unreadable rather than guessed when the Actions API does not answer', async () => {
    expect(await readDeployOnPush(async () => null, REPO, 'production')).toBeNull();
  });

  it('is run on every canonical push, dispatches only deploy.yml, and never cancels a Deploy', () => {
    const workflow = fs.readFileSync('.github/workflows/release-on-push.yml', 'utf8');
    const canonical = fs.readFileSync('.github/CANONICAL_BRANCH', 'utf8').trim();
    expect(workflow).toMatch(new RegExp(`^  push:\\n    branches: \\[${canonical}\\]$`, 'm'));
    expect(workflow).toContain('scripts/release-wait.ts --deploy-on-push');
    expect([...workflow.matchAll(/gh workflow run (\S+)/g)].map((m) => m[1])).toEqual(['deploy.yml']);
    expect(workflow).not.toMatch(/gh run cancel|\/cancel\b|group: brain-release/);
    expect(workflow).not.toMatch(/^\s*flyctl\b/m);
  });
});

describe('an autonomous merge still needs a protected, approved head', () => {
  const pr = {
    state: 'OPEN', baseRefName: 'production', headRefName: 'engineering/change', headRefOid: TIP,
    isDraft: false, isCrossRepository: false, reviewDecision: 'APPROVED', statusCheckRollup: [],
  };

  it('refuses missing approval, a changed head, and a pull request outside the release lane', () => {
    expect(mergeReadiness(pr, 'production', TIP)).toBeNull();
    expect(mergeReadiness({ ...pr, reviewDecision: 'REVIEW_REQUIRED' }, 'production')).toMatch(/required approval/);
    expect(mergeReadiness(pr, 'production', OLD)).toMatch(/head changed/);
    expect(mergeReadiness({ ...pr, isDraft: true }, 'production')).toMatch(/open, ready/);
    expect(mergeReadiness({ ...pr, isCrossRepository: true }, 'production')).toMatch(/same-repository/);
    expect(mergeReadiness(pr, 'staging')).toMatch(/canonical branch/);
  });
});

describe('the protected deployment receipt for a merged PR', () => {
  function forge({ fly = 'success', exact = 'failure', comparison = 'ahead' } = {}): GitHubGet {
    return async path => {
      if (path.endsWith('/pulls/12')) return { merged: true, merge_commit_sha: OLD, base: { ref: 'production' } };
      if (path.endsWith('/git/ref/tags/deployed/production')) return { object: { type: 'commit', sha: TIP } };
      if (path.endsWith(`/compare/${OLD}...${TIP}`)) return { status: comparison };
      if (path.includes(`head_sha=${TIP}`)) return { workflow_runs: [{ id: 12, run_attempt: 2, status: 'completed', conclusion: 'success', head_sha: TIP }] };
      if (path.includes(`head_sha=${OLD}`)) return { workflow_runs: [
        { id: 11, status: exact === 'queued' ? 'queued' : 'completed', conclusion: exact, head_sha: OLD },
      ] };
      if (path.includes('/runs/12/attempts/2/jobs')) return { jobs: [{ name: 'Deploy to Fly', status: 'completed', conclusion: fly }] };
      throw new Error(`unexpected request: ${path}`);
    };
  }

  it('binds the deployed descendant to a successful Fly job', async () => {
    await expect(readReleaseReceipt(forge(), REPO, 'production', '12')).resolves.toEqual({
      status: 'released', mergeSha: OLD, markedSha: TIP, runId: 12, runAttempt: 2, match: 'descendant',
    });
  });

  it('refuses an observation when the deployment marker changes while reading the run', async () => {
    const stable = forge();
    let markersRead = 0;
    const get: GitHubGet = async path => {
      if (path.endsWith('/git/ref/tags/deployed/production') && ++markersRead > 1) {
        return { object: { type: 'commit', sha: OLD } };
      }
      return stable(path);
    };
    await expect(readReleaseReceipt(get, REPO, 'production', '12')).resolves.toEqual({
      status: 'unverified', mergeSha: OLD, markedSha: OLD,
    });
  });

  it('distinguishes a pending or failed exact release from a green workflow that skipped Fly', async () => {
    await expect(readReleaseReceipt(forge({ fly: 'skipped' }), REPO, 'production', '12')).resolves.toMatchObject({
      status: 'failed', runId: 11,
    });
    await expect(readReleaseReceipt(forge({ fly: 'skipped', exact: 'queued' }), REPO, 'production', '12')).resolves.toMatchObject({
      status: 'pending', runId: 11,
    });
    await expect(readReleaseReceipt(forge({ comparison: 'diverged', exact: 'success' }), REPO, 'production', '12')).resolves.toMatchObject({
      status: 'unverified',
    });
  });
});
