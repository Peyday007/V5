/**
 * The release path's rollback lands the revert through a route this run's token
 * already holds, or is HELD with the owner action named — never a 403 with the
 * regression left live.
 *
 * Production (ENG-ROLLBACK-2): 9 of 9 Factory rollbacks failed with "the revert pull
 * request could not be opened 403: GitHub Actions is not permitted to create or
 * approve pull requests", and the measured-regression merges #1099, #1115, #1288 and
 * #1360 stayed live beside open revert PRs #1119, #1176, #1310, #1380.
 *
 * A real git origin (a bare repository with a `production` branch carrying a merge)
 * and a forge client that refuses pull requests from Actions, exactly as GitHub did.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ACTIONS_PR_SETTING, landRevert, type RevertDeps } from '../scripts/factory-release.ts';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'release',
  GIT_AUTHOR_EMAIL: 'release@example.test',
  GIT_COMMITTER_NAME: 'release',
  GIT_COMMITTER_EMAIL: 'release@example.test',
};

let root = '';
let origin = '';
let work = '';
let mergeSha = '';

function git(cwd: string, args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...IDENTITY } });
  return { ok: result.status === 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}
function must(cwd: string, args: string[]): string {
  const result = git(cwd, args);
  if (!result.ok) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}
const tip = () => must(origin, ['rev-parse', 'refs/heads/production']);

/** GitHub as Actions' token met it: no pull request may be opened. */
const refusingForge: RevertDeps['gh'] = async <T>(method: string, route: string) => {
  if (method === 'POST' && route.endsWith('/pulls')) {
    return {
      status: 403,
      body: { message: 'GitHub Actions is not permitted to create or approve pull requests.' } as T,
    };
  }
  throw new Error(`unexpected forge call ${method} ${route}`);
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-rollback-'));
  origin = path.join(root, 'origin.git');
  const seed = path.join(root, 'seed');
  work = path.join(root, 'work');
  must(root, ['init', '--quiet', '--bare', origin]);
  must(root, ['init', '--quiet', '-b', 'production', seed]);
  fs.writeFileSync(path.join(seed, 'app.txt'), 'healthy\n');
  must(seed, ['add', '.']);
  must(seed, ['commit', '--quiet', '-m', 'base']);
  must(seed, ['checkout', '--quiet', '-b', 'factory/campaign/fcp_x']);
  fs.writeFileSync(path.join(seed, 'regression.txt'), 'measured bad\n');
  must(seed, ['add', '.']);
  must(seed, ['commit', '--quiet', '-m', 'the change']);
  must(seed, ['checkout', '--quiet', 'production']);
  must(seed, ['merge', '--quiet', '--no-ff', '-m', 'Merge the factory release', 'factory/campaign/fcp_x']);
  mergeSha = must(seed, ['rev-parse', 'HEAD']);
  must(seed, ['remote', 'add', 'origin', origin]);
  must(seed, ['push', '--quiet', 'origin', 'production']);
  must(root, ['clone', '--quiet', '--branch', 'production', origin, work]);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('a rollback the forge refuses a pull request for', () => {
  it('still puts the revert on production, as a fast-forward with the job\'s contents: write', async () => {
    const before = tip();
    const outcome = await landRevert('frr_test', mergeSha, { git: (args) => git(work, args), gh: refusingForge, repo: 'o/r' });

    expect(outcome.ok).toBe(true);
    expect(outcome.held).toBe(false);
    expect(outcome.route).toBe('DIRECT_PUSH');
    expect(outcome.detail).toContain('403');
    // Production moved forward by exactly the revert, and the regression is gone from its tree.
    expect(tip()).toBe(outcome.revertSha);
    expect(must(origin, ['rev-parse', `${outcome.revertSha}^`])).toBe(before);
    expect(git(origin, ['cat-file', '-e', 'production:regression.txt']).ok).toBe(false);
    expect(must(origin, ['show', 'production:app.txt'])).toBe('healthy');
  });

  it('is HELD with the exact owner action when the branch refuses the push too, and nothing moves', async () => {
    // A branch rule the token cannot pass: the push is refused, never forced.
    const hook = path.join(origin, 'hooks', 'pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\nwhile read old new ref; do [ "$ref" = refs/heads/production ] && { echo "protected branch" >&2; exit 1; }; done\nexit 0\n');
    fs.chmodSync(hook, 0o755);
    const before = tip();

    const outcome = await landRevert('frr_test', mergeSha, { git: (args) => git(work, args), gh: refusingForge, repo: 'o/r' });

    expect(outcome.ok).toBe(false);
    expect(outcome.held).toBe(true);
    expect(outcome.detail.startsWith('ROLLBACK HELD, owner action:')).toBe(true);
    expect(outcome.detail).toContain(ACTIONS_PR_SETTING);
    expect(outcome.detail).toContain('factory-release/revert-frr_test');
    // Kept so verification re-asks it (`reverifyUnansweredRelease`).
    expect(outcome.detail).toMatch(/the revert did not land/);
    expect(tip()).toBe(before);
  });

  it('uses the pull request when the forge allows one, and pushes nothing to production itself', async () => {
    const before = tip();
    const calls: string[] = [];
    const allowingForge: RevertDeps['gh'] = async <T>(method: string, route: string) => {
      calls.push(`${method} ${route}`);
      if (method === 'POST' && route.endsWith('/pulls')) return { status: 201, body: { number: 7 } as T };
      if (method === 'PUT' && route.endsWith('/pulls/7/merge')) return { status: 200, body: { merged: true } as T };
      throw new Error(`unexpected forge call ${method} ${route}`);
    };
    const outcome = await landRevert('frr_test', mergeSha, { git: (args) => git(work, args), gh: allowingForge, repo: 'o/r' });
    expect(outcome).toMatchObject({ ok: true, held: false, route: 'PULL_REQUEST' });
    expect(calls).toEqual(['POST /repos/o/r/pulls', 'PUT /repos/o/r/pulls/7/merge']);
    expect(tip()).toBe(before);
  });
});
