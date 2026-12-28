import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { privateTrialGitArgs, verifyPrivateTrialDestination } from '../scripts/engineering-trial-destination.mjs';
import { main, storeFor } from '../scripts/engineering-trial.ts';

const repo = 'example/private-trial';
const url = `https://github.com/${repo}.git`;
const metadata = {
  full_name: repo, id: 12345, visibility: 'private', private: true, clone_url: url,
  permissions: { pull: true, push: true },
};

let root: string;
let bin: string;
let realGit: string;
let metadataPath: string;

beforeEach(() => {
  realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-private-route-'));
  bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  spawnSync(realGit, ['init', '-q', root]);
  metadataPath = path.join(root, 'metadata.json');
  fs.writeFileSync(metadataPath, JSON.stringify(metadata));
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
[ "$*" = "api --hostname github.com repos/${repo}" ] || exit 2
cat "$TRIAL_METADATA_FIXTURE"
`, { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  vi.stubEnv('TRIAL_METADATA_FIXTURE', metadataPath);
  vi.stubEnv('TRIAL_TEST_REAL_GIT', realGit);
  vi.stubEnv('ENGINEERING_TRIAL_PRIVATE_REPO', repo);
  vi.stubEnv('ENGINEERING_TRIAL_PRIVATE_REPO_ID', '12345');
  vi.stubEnv('ENGINEERING_TRIAL_STORE', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the explicit private trial destination', () => {
  it('pins GitHub metadata and the exact Git fetch and push endpoints', () => {
    const destination = verifyPrivateTrialDestination(root);
    expect(destination).toEqual({ repo, id: '12345', url });
    expect(privateTrialGitArgs(root, destination!)).toContain('http.followRedirects=false');
    spawnSync(realGit, ['config', 'url.https://github.com/other/.insteadOf', 'https://github.com/example/'], {
      cwd: root,
    });
    expect(() => privateTrialGitArgs(root, destination!)).toThrow('does not match');
  });

  it.each([
    { visibility: 'public', private: false },
    { visibility: 'internal' },
    { id: 12346 },
    { full_name: 'example/another' },
    { clone_url: 'https://github.com/example/another.git' },
    { permissions: { pull: true, push: false } },
  ])('rejects unverified metadata before a store can be selected (%j)', (overrides) => {
    fs.writeFileSync(metadataPath, JSON.stringify({ ...metadata, ...overrides }));
    expect(() => storeFor(root)).toThrow('could not verify');
  });

  it('never falls back when either private selector is missing, a test store conflicts, or GitHub is unavailable', () => {
    vi.stubEnv('ENGINEERING_TRIAL_PRIVATE_REPO_ID', undefined);
    expect(() => storeFor(root)).toThrow('requires an exact GitHub');
    vi.stubEnv('ENGINEERING_TRIAL_PRIVATE_REPO_ID', '12345');
    vi.stubEnv('ENGINEERING_TRIAL_STORE', root);
    expect(() => storeFor(root)).toThrow('cannot be combined');
    vi.stubEnv('ENGINEERING_TRIAL_STORE', undefined);
    fs.rmSync(metadataPath);
    expect(() => storeFor(root)).toThrow('could not verify');
  });

  it('distinguishes an authenticated empty records branch from an unavailable destination', () => {
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
case " $* " in
  *" fetch "*) exit 128 ;;
  *" ls-remote --exit-code "*) exit "$TRIAL_LS_STATUS" ;;
esac
exec "$TRIAL_TEST_REAL_GIT" "$@"
`, { mode: 0o755 });
    vi.stubEnv('TRIAL_LS_STATUS', '2');
    expect(storeFor(root).list('claims')).toEqual([]);
    vi.stubEnv('TRIAL_LS_STATUS', '128');
    expect(() => storeFor(root).list('claims')).toThrow('could not establish');
  });

  it('rechecks privacy before the store touches Git after initial selection', () => {
    const store = storeFor(root);
    fs.writeFileSync(metadataPath, JSON.stringify({ ...metadata, visibility: 'public', private: false }));
    expect(() => store.list('claims')).toThrow('could not verify');
  });
  it('refuses to capture or checkpoint a bound ledger against another destination', () => {
    const ledger = path.join(root, 'ledger.json');
    fs.writeFileSync(ledger, JSON.stringify({ trialPrivateDestinationId: '56789' }));
    for (const command of ['capture', 'checkpoint']) {
      expect(main([command, '--ledger', ledger], root)).toMatchObject({
        code: 1, out: expect.stringContaining('bound to a different private trial destination'),
      });
    }
  });
});
