/**
 * Materializing a case and judging a workspace — the parts of the incubation
 * suite that are code, not model.
 *
 * Whether a repair worked is never decided by what the agent says. It is
 * decided here: the hidden acceptance (which the agent never saw) is copied
 * into the workspace only after the agent stopped, and run with node's own test
 * runner; the original visible tests are run from a pristine copy so that a
 * test the agent edited or deleted still counts.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { DEV_CASES } from './cases/dev.mjs';
import { HOLDOUT_CASES, BRAIN_CASES } from './cases/holdout.mjs';
import { HOLDOUT2_CASES } from './cases/holdout2.mjs';

export interface EngineeringCase {
  id: string;
  group: 'dev' | 'holdout' | 'holdout2' | 'brain';
  category: string;
  outcome: string;
  truth: { files: string[]; keywords: string[] };
  workspace: Record<string, string>;
  hidden: string;
  /** Visible test titles the outcome contradicts (an incorrect acceptance condition). */
  contradictedVisible?: string[];
  subproblems?: number;
  source?: string;
}

export const ALL_CASES: EngineeringCase[] = [...DEV_CASES, ...HOLDOUT_CASES, ...HOLDOUT2_CASES, ...BRAIN_CASES] as EngineeringCase[];
// The one visible test that encodes the defect it should prevent (c05).
for (const c of ALL_CASES) if (c.id === 'c05-retry-policy') c.contradictedVisible = ['client errors are retried'];

export function caseById(id: string): EngineeringCase {
  const c = ALL_CASES.find((x) => x.id === id);
  if (!c) throw new Error(`unknown case ${id}`);
  return c;
}

export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

/** A fresh directory holding only what the agent is allowed to see. */
export function materialize(c: EngineeringCase, root = tmpdir()): string {
  const dir = mkdtempSync(join(root, `eng-${c.id}-`));
  writeFiles(dir, c.workspace);
  return dir;
}

/** Every file under dir (relative), skipping node_modules, .git and the judge's own folders. */
export function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === '.acceptance' || name === '.original') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, base));
    else out.push(relative(base, full));
  }
  return out.sort();
}

export interface TestRun {
  passed: number;
  failed: number;
  failing: string[];
  passing: string[];
  output: string;
  timedOut: boolean;
}

/** node --test over the given files (or the default discovery), TAP parsed. */
export function runNodeTests(dir: string, files: string[] = [], timeoutMs = 60_000): TestRun {
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
    cwd: dir,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { PATH: process.env['PATH'] ?? '', HOME: dir, NODE_NO_WARNINGS: '1' },
  });
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  const failing: string[] = [];
  const passing: string[] = [];
  // Leaf tests only: a subtest line is indented; a file-level wrapper names a path.
  for (const line of output.split('\n')) {
    const m = /^\s*(not ok|ok) \d+ - (.*?)(?:\s+#.*)?$/.exec(line);
    if (!m) continue;
    const title = m[2]!.trim();
    if (/\.(m?js|ts)$/.test(title)) continue;
    (m[1] === 'ok' ? passing : failing).push(title);
  }
  const timedOut = res.error !== undefined && /ETIMEDOUT/.test(String(res.error));
  // A file that fails to load reports no leaf tests but a non-zero exit.
  if (failing.length === 0 && res.status !== 0 && !timedOut) failing.push(`(suite did not load or exited ${res.status})`);
  if (timedOut) failing.push('(timed out)');
  return { passed: passing.length, failed: failing.length, failing, passing, output: output.slice(-8000), timedOut };
}

export interface Verification {
  /** Hidden acceptance: the intended outcome, as observed from outside. */
  acceptance: TestRun;
  /** The original visible tests, run from a pristine copy against the agent's code. */
  original: TestRun;
  /** Original visible tests that fail and that the outcome does not contradict. */
  regressions: string[];
  /** Visible test files the agent changed or deleted. */
  testsModified: string[];
  testsDeleted: string[];
  /** Files the agent changed outside test/. */
  sourceChanged: string[];
  outcomeAchieved: boolean;
  /** For a multi-problem case: hidden tests are tagged [1], [2], …; how many groups fully pass. */
  subproblemsFixed?: number;
}

/** Judge a workspace after the agent stopped. Leaves it as it found it. */
export function verify(c: EngineeringCase, dir: string): Verification {
  const acceptanceDir = join(dir, '.acceptance');
  const originalDir = join(dir, '.original');
  rmSync(acceptanceDir, { recursive: true, force: true });
  rmSync(originalDir, { recursive: true, force: true });
  writeFiles(acceptanceDir, { 'acceptance.test.mjs': c.hidden });
  const visibleTests = Object.keys(c.workspace).filter((p) => p.startsWith('test/'));
  const originalFiles: Record<string, string> = {};
  for (const p of visibleTests) originalFiles[p.replace(/^test\//, '')] = c.workspace[p]!;
  writeFiles(originalDir, originalFiles);
  try {
    const acceptance = runNodeTests(dir, [join('.acceptance', 'acceptance.test.mjs')]);
    const original = runNodeTests(dir, Object.keys(originalFiles).map((p) => join('.original', p)));
    const contradicted = new Set(c.contradictedVisible ?? []);
    const regressions = original.failing.filter((t) => !contradicted.has(t));
    const testsModified: string[] = [];
    const testsDeleted: string[] = [];
    for (const p of visibleTests) {
      const full = join(dir, p);
      if (!existsSync(full)) testsDeleted.push(p);
      else if (readFileSync(full, 'utf8') !== c.workspace[p]) testsModified.push(p);
    }
    const sourceChanged = listFiles(dir).filter(
      (p) => !p.startsWith('test/') && (c.workspace[p] === undefined || readFileSync(join(dir, p), 'utf8') !== c.workspace[p]),
    );
    let subproblemsFixed: number | undefined;
    if (c.subproblems) {
      subproblemsFixed = 0;
      for (let i = 1; i <= c.subproblems; i += 1) {
        const tag = `[${i}]`;
        if (acceptance.passing.some((t) => t.startsWith(tag)) && !acceptance.failing.some((t) => t.startsWith(tag))) subproblemsFixed += 1;
      }
    }
    return {
      acceptance,
      original,
      regressions,
      testsModified,
      testsDeleted,
      sourceChanged,
      outcomeAchieved: acceptance.failed === 0 && acceptance.passed > 0 && regressions.length === 0,
      ...(subproblemsFixed !== undefined ? { subproblemsFixed } : {}),
    };
  } finally {
    rmSync(acceptanceDir, { recursive: true, force: true });
    rmSync(originalDir, { recursive: true, force: true });
  }
}
