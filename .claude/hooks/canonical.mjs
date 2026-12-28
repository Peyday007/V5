/**
 * Enforcement runs as the canonical branch has it, not as the session's branch had it when it was cut.
 *
 * Measured, 2026-12-05 (execution-repair directive, `docs/execution-repair/FAILURE-CLASSES.md`): PR #1628 taught the
 * completion ledger to record a later owner message written as prose (`laterInstruction`). The owner merged it at
 * 09:39:15Z, and one minute later sent a nine-instruction directive to a session whose checkout was a branch cut at
 * 08:15Z. The hooks are run from the working tree (`$CLAUDE_PROJECT_DIR/.claude/hooks`), so that session ran the old
 * ledger: the directive was dropped from the ledger (replayed: the old `addOwnerMessage` returns false on it, the new
 * one records it). A merged enforcement change governed only the sessions that happened to check it out.
 *
 * So each hook entry point first asks `canonicalHooks()` for the canonical branch's copy of the hooks' import closure
 * (`CLOSURE`), and runs that instead of itself when (a) the local `origin/<canonical>` holds a different closure and
 * (b) this branch did not change the closure itself (a session developing the hooks runs its own). The copy is
 * extracted once per canonical closure into a private cache in the repository's git directory and reused. Only `origin/<canonical>` is
 * ever run, which is the reviewed, merged code; the ledger and every other path stay the project's (`CLAUDE_PROJECT_DIR`).
 *
 * It fails open: any error, a missing ref or a shallow checkout runs the local hooks, exactly as before. Which hooks are
 * registered (`.claude/settings.json`) is still read by the harness from the working tree at session start.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Every file the hooks import, transitively (a test checks that nothing they import lies outside it). */
export const CLOSURE = ['.claude/hooks', 'scripts/merge-judge.mjs', 'scripts/engineering-trial-destination.mjs', 'server/domain/deadlinePlan.ts', 'server/domain/ownerAsk.ts'];

/** Set in the canonical copy's environment, so it never delegates again. */
export const RUNNING_CANONICAL = 'BRAIN_HOOKS_CANONICAL';

const git = (root, ...args) => {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 5_000 });
  return r.status === 0 ? r.stdout.trim() : null;
};

/**
 * Where the extracted copies live: inside the repository's own git directory, which only its owner can write. Not the
 * shared temp directory, where another user on the host could pre-create the predictable path with altered hooks that
 * would then run as this session (merge judge on #1645).
 */
const defaultCacheRoot = (root) => {
  const common = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return common ? path.join(common, 'brain-canonical-hooks') : null;
};

/** The cache is used only when this user owns it and nobody else can write it. */
const privateDir = (dir) => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.statSync(dir);
  const uid = typeof process.getuid === 'function' ? process.getuid() : st.uid;
  return st.isDirectory() && st.uid === uid && (st.mode & 0o022) === 0;
};

/**
 * The directory holding the canonical branch's hook closure, when it should run instead of this checkout's; else null.
 * `cacheRoot` is for the tests.
 */
export function canonicalHooks(root, cacheRoot = defaultCacheRoot(root)) {
  try {
    if (process.env[RUNNING_CANONICAL]) return null;
    if (!cacheRoot || !privateDir(cacheRoot)) return null;
    let canonical = 'main';
    try { canonical = fs.readFileSync(path.join(root, '.github/CANONICAL_BRANCH'), 'utf8').trim() || 'main'; } catch { /* default */ }
    const ref = `origin/${canonical}`;
    const tree = (rev) => CLOSURE.map((p) => git(root, 'rev-parse', `${rev}:${p}`) ?? '-').join(' ');
    const theirs = tree(ref);
    if (theirs.split(' ').every((t) => t === '-')) return null;
    if (tree('HEAD') === theirs) return null;
    // A branch that changed the closure is developing it: it runs its own, as before.
    const base = git(root, 'merge-base', 'HEAD', ref);
    if (!base) return null;
    const changed = git(root, 'diff', '--name-only', base, 'HEAD', '--', ...CLOSURE);
    if (changed === null || changed !== '') return null;
    // A working-tree edit to the closure is local development too.
    const dirty = git(root, 'status', '--porcelain', '--', ...CLOSURE);
    if (dirty === null || dirty !== '') return null;
    const dir = path.join(cacheRoot, createHash('sha256').update(theirs).digest('hex').slice(0, 16));
    if (!fs.existsSync(path.join(dir, '.claude/hooks/finish-job.mjs'))) {
      const tmp = fs.mkdtempSync(path.join(cacheRoot, 'x-'));
      // Only the paths the ref holds: `git archive` refuses a pathspec that matches nothing.
      const present = CLOSURE.filter((_, i) => theirs.split(' ')[i] !== '-');
      const archive = spawnSync('git', ['-C', root, 'archive', '--format=tar', ref, '--', ...present], { timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
      if (archive.status !== 0) return null;
      const untar = spawnSync('tar', ['-x', '-C', tmp], { input: archive.stdout, timeout: 10_000 });
      if (untar.status !== 0) return null;
      try { fs.renameSync(tmp, dir); } catch { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    return fs.existsSync(path.join(dir, '.claude/hooks/finish-job.mjs')) ? dir : null;
  } catch {
    return null;
  }
}

/**
 * Run `file` (a path under `.claude/hooks/`) from the canonical copy with this process's arguments, pass its output
 * through and exit with its code. A hook (`readStdin`) hands its event over on stdin; a terminal command shares this
 * process's stdin, which is never read here (it may be a terminal, or a pipe nobody closes). Returns null, doing
 * nothing, when this checkout's hooks should run, or `{ stdin }` when the canonical copy could not start, so the caller
 * runs its own with the event already read.
 */
export function delegateToCanonical(file, { readStdin }, root = process.env.CLAUDE_PROJECT_DIR || process.cwd()) {
  const dir = canonicalHooks(root);
  if (!dir) return null;
  let input;
  if (readStdin) {
    try { input = fs.readFileSync(0, 'utf8'); } catch { input = ''; }
  }
  const r = spawnSync(process.execPath, [path.join(dir, '.claude/hooks', file), ...process.argv.slice(2)], {
    ...(readStdin ? { input } : { stdio: ['inherit', 'pipe', 'pipe'] }),
    encoding: 'utf8',
    cwd: process.cwd(),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, [RUNNING_CANONICAL]: dir },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error || r.status === null) {
    process.env[RUNNING_CANONICAL] = 'failed';
    return { stdin: input };
  }
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exit(r.status);
}
