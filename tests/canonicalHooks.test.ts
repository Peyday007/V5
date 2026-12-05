/**
 * Enforcement runs as the canonical branch has it (.claude/hooks/canonical.mjs). 2026-12-05: an owner directive sent a
 * minute after #1628 merged met a session whose branch predated it, and the old ledger dropped it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module without type declarations
import { CLOSURE, canonicalHooks } from '../.claude/hooks/canonical.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canon-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

const CANONICAL_SRC = fs.readFileSync('.claude/hooks/canonical.mjs', 'utf8');
/** A hook entry point that says which copy of it ran, and what event it was handed. */
const entry = (who: string) => `import fs from 'node:fs';\nimport { delegateToCanonical } from './canonical.mjs';\nconst local = delegateToCanonical('finish-job.mjs', { readStdin: process.argv[2] === 'hook' });\nprocess.stdout.write('${who} ' + (process.argv[2] === 'hook' ? (local?.stdin ?? fs.readFileSync(0, 'utf8')) : process.argv.slice(2).join(' ')));\n`;

function world(name: string) {
  const bare = path.join(tmp, `${name}.git`);
  const seed = path.join(tmp, `${name}-seed`);
  const clone = path.join(tmp, `${name}-clone`);
  sh(tmp, 'init', '-q', '--bare', '-b', 'production', bare);
  sh(tmp, 'clone', '-q', bare, seed);
  fs.mkdirSync(path.join(seed, '.claude/hooks'), { recursive: true });
  fs.mkdirSync(path.join(seed, '.github'), { recursive: true });
  fs.writeFileSync(path.join(seed, '.github/CANONICAL_BRANCH'), 'production\n');
  fs.writeFileSync(path.join(seed, '.claude/hooks/canonical.mjs'), CANONICAL_SRC);
  fs.writeFileSync(path.join(seed, '.claude/hooks/finish-job.mjs'), entry('OLD'));
  fs.writeFileSync(path.join(seed, 'README.md'), 'x\n');
  sh(seed, 'add', '-A');
  sh(seed, 'commit', '-qm', 'v1');
  sh(seed, 'push', '-q', 'origin', 'HEAD:production');
  sh(tmp, 'clone', '-q', '-b', 'production', bare, clone);
  sh(clone, 'checkout', '-q', '-b', 'feature');
  // Production moves on: its enforcement changes after the session's branch was cut.
  fs.writeFileSync(path.join(seed, '.claude/hooks/finish-job.mjs'), entry('NEW'));
  sh(seed, 'commit', '-qam', 'v2');
  sh(seed, 'push', '-q', 'origin', 'HEAD:production');
  sh(clone, '-c', 'protocol.version=1', 'fetch', '-q', 'origin');
  return { clone, cache: path.join(tmp, `${name}-cache`) };
}
const run = (clone: string, args: string[], input = '') => spawnSync(process.execPath, [path.join(clone, '.claude/hooks/finish-job.mjs'), ...args], { cwd: clone, input, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: clone, BRAIN_HOOKS_CANONICAL: '' } });

describe('a session runs the canonical branch\'s enforcement, not its branch\'s stale copy', () => {
  it('a branch cut before an enforcement merge runs the merged hook, event and arguments passed through', () => {
    const { clone } = world('stale');
    const hook = run(clone, ['hook'], '{"hook_event_name":"UserPromptSubmit"}');
    expect(hook.stdout).toBe('NEW {"hook_event_name":"UserPromptSubmit"}');
    expect(run(clone, ['check', '--x']).stdout).toBe('NEW check --x');
  });

  it('a branch that changed the hooks itself runs its own (it is developing them)', () => {
    const { clone, cache } = world('dev');
    fs.writeFileSync(path.join(clone, '.claude/hooks/finish-job.mjs'), entry('MINE'));
    expect(canonicalHooks(clone, cache)).toBeNull();
    expect(run(clone, ['hook'], 'e').stdout).toBe('MINE e');
    sh(clone, 'commit', '-qam', 'mine');
    expect(canonicalHooks(clone, cache)).toBeNull();
  });

  it('nothing is delegated when the branch already has the canonical hooks, or inside the canonical copy itself', () => {
    const { clone, cache } = world('same');
    sh(clone, 'merge', '-q', 'origin/production');
    expect(canonicalHooks(clone, cache)).toBeNull();
    expect(run(clone, ['hook'], 'e').stdout).toBe('NEW e');
    const { clone: c2, cache: k2 } = world('inside');
    process.env.BRAIN_HOOKS_CANONICAL = '/somewhere';
    try { expect(canonicalHooks(c2, k2)).toBeNull(); } finally { delete process.env.BRAIN_HOOKS_CANONICAL; }
  });

  it('fails open: with no canonical ref it runs the local hooks', () => {
    const { clone, cache } = world('noref');
    sh(clone, 'update-ref', '-d', 'refs/remotes/origin/production');
    expect(canonicalHooks(clone, cache)).toBeNull();
    expect(run(clone, ['hook'], 'e').stdout).toBe('OLD e');
  });

  it('the copy is cached privately in the repository\'s git directory, and a cache others can write is not trusted', () => {
    const { clone } = world('private');
    const dir = canonicalHooks(clone);
    expect(dir).toBe(path.join(fs.realpathSync(path.join(clone, '.git')), 'brain-canonical-hooks', path.basename(dir!)));
    expect(fs.statSync(path.dirname(dir!)).mode & 0o077).toBe(0);
    // A pre-created cache another user could write (the shared-temp-directory attack) runs the local hooks instead.
    const open = path.join(tmp, 'open-cache');
    fs.mkdirSync(open);
    fs.chmodSync(open, 0o777);
    expect(canonicalHooks(clone, open)).toBeNull();
  });

  it('the closure holds every file the hooks import', () => {
    const inClosure = (p: string) => CLOSURE.some((c: string) => p === c || p.startsWith(`${c}/`));
    const seen = new Set<string>();
    const queue = fs.readdirSync('.claude/hooks').filter((f) => /\.mjs$/.test(f)).map((f) => `.claude/hooks/${f}`);
    while (queue.length) {
      const file = queue.shift()!;
      if (seen.has(file)) continue;
      seen.add(file);
      expect(inClosure(file), file).toBe(true);
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;'"]*?from\s+['"](\.{1,2}\/[^'"]+)['"]/g)) queue.push(path.normalize(path.join(path.dirname(file), m[1]!)));
      for (const m of src.matchAll(/import\(\s*['"](\.{1,2}\/[^'"]+)['"]/g)) queue.push(path.normalize(path.join(path.dirname(file), m[1]!)));
    }
    expect(seen.size).toBeGreaterThan(4);
  });

  it('every hook entry point the settings register asks for the canonical copy first', () => {
    const settings = fs.readFileSync('.claude/settings.json', 'utf8');
    const entries = [...new Set([...settings.matchAll(/\.claude\/hooks\/([\w-]+\.mjs)/g)].map((m) => m[1]!))];
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) expect(fs.readFileSync(`.claude/hooks/${e}`, 'utf8'), e).toMatch(new RegExp(`delegateToCanonical\\('${e.replace('.', '\\.')}'`));
  });
});
