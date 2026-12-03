/**
 * Safeguard ablation (release 03 §6): "deliberately weaken or disable a safeguard in an isolated environment to
 * determine whether existing tests detect its absence. If disabling a required safeguard does not cause an
 * appropriate test failure, the verification mechanism is insufficient."
 *
 *   npx tsx bench/engineering/ablation.ts [--only ID,ID] [--commission N] [--concurrency 2]
 *
 * For every safeguard in `safeguards.ts`, in a detached git worktree of HEAD (never the checkout itself):
 *   1. the guard text must occur exactly once (else STALE: the registry no longer describes the code);
 *   2. the tests a developer's gate would run — every test that imports the file directly, as
 *      `npm run test:impacted` selects them, plus any the entry names — must pass on the intact code (else
 *      BASELINE_RED: the verdict would mean nothing);
 *   3. with the guard switched off, the same tests must fail (KILLED). Passing is SURVIVED: the safeguard's
 *      absence would ship unnoticed. No covering test at all is UNCOVERED.
 * SURVIVED and UNCOVERED are verification gaps. Each becomes an engineering assignment through the same record
 * gate (`admit`) and the same Factory door (`watch.delegate`) the survey uses, remembered in the survey memory so a
 * gap is commissioned once and followed up there, never re-sent.
 *
 * Code decides every verdict; no model is involved. Output: one `ENGINEERING-ABLATION` line per safeguard and an
 * `ENGINEERING-ABLATION-SUMMARY`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { SAFEGUARDS, type Safeguard } from './safeguards.ts';
import { admit, type AssignmentRecord } from './assignment.ts';

export type AblationVerdict = 'KILLED' | 'SURVIVED' | 'UNCOVERED' | 'STALE' | 'BASELINE_RED' | 'INCONCLUSIVE';

export interface AblationResult {
  id: string;
  system: string;
  verdict: AblationVerdict;
  tests: string[];
  detail: string;
  seconds: number;
  /** Tests that failed on intact code and then passed: load-sensitive, reported as their own finding. */
  flaky?: string[];
}

/** The failing tests a vitest run names (`FAIL  tests/x.test.ts > suite > case`), colour codes removed. */
export function failingTests(out: string): string[] {
  const plain = out.replace(/\u001b\[[0-9;]*m/g, '');
  return [...new Set([...plain.matchAll(/FAIL\s+(tests\/\S+\.test\.tsx?(?: > [^\n]+)?)/g)].map((m) => m[1]!.trim().slice(0, 200)))];
}

/** How many times the guard text occurs in the file's contents. */
export function occurrences(text: string, find: string): number {
  if (!find) return 0;
  let n = 0;
  for (let i = text.indexOf(find); i !== -1; i = text.indexOf(find, i + find.length)) n += 1;
  return n;
}

/**
 * The tests that import `file` directly (static non-type import, side-effect import or dynamic import), the same
 * selection `scripts/test-impacted.mjs` makes for a changed file. Paths are repository-relative.
 */
export function coveringTests(file: string, root = '.'): string[] {
  const dir = join(root, 'tests');
  if (!existsSync(dir)) return [];
  const target = normalize(file).replace(/\.ts$/, '');
  const out: string[] = [];
  for (const name of readdirSync(dir).filter((n) => /\.test\.tsx?$/.test(n))) {
    const rel = `tests/${name}`;
    const text = readFileSync(join(root, rel), 'utf8');
    const specs: string[] = [];
    for (const m of text.matchAll(/(?:^|\n)\s*(import|export)\s+(type\s+)?[^;'"]*?\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g)) if (!m[2]) specs.push(m[3]!);
    for (const m of text.matchAll(/(?:^|\n)\s*import\s+['"](\.{1,2}\/[^'"]+)['"]/g)) specs.push(m[1]!);
    for (const m of text.matchAll(/import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]/g)) specs.push(m[1]!);
    if (specs.some((s) => normalize(join(dirname(rel), s)).replace(/\.(ts|tsx|mjs|js)$/, '') === target)) out.push(rel);
  }
  return out.sort();
}

export type TestRun = { status: number | null; out: string; timedOut: boolean };
export type TestRunner = (cwd: string, tests: string[]) => TestRun | Promise<TestRun>;

/**
 * Runs the selected test files with the repository's own vitest, bounded. Asynchronous, so the lanes of one run
 * really run side by side (a synchronous spawn blocked the event loop and serialized them).
 */
export const vitestRunner: TestRunner = (cwd, tests) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [join(cwd, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--reporter=dot', ...tests], { cwd, env: { ...process.env, CI: '1' } });
    let out = '';
    const keep = (b: Buffer) => (out = (out + b.toString()).slice(-4000));
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, 900_000);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, out: out.slice(-2000), timedOut });
    });
  });

/**
 * Ablates one safeguard in `worktree` (a disposable copy of the repository) and restores the file afterwards.
 * The verdict is decided here, from exit statuses only.
 */
export async function ablate(s: Safeguard, worktree: string, run: TestRunner = vitestRunner): Promise<AblationResult> {
  const started = Date.now();
  const done = (verdict: AblationVerdict, tests: string[], detail: string): AblationResult => ({ id: s.id, system: s.system, verdict, tests, detail, seconds: Math.round((Date.now() - started) / 1000) });
  const path = join(worktree, s.file);
  if (!existsSync(path)) return done('STALE', [], `${s.file} does not exist`);
  const original = readFileSync(path, 'utf8');
  const n = occurrences(original, s.find);
  if (n !== 1) return done('STALE', [], `the guard text occurs ${n} times in ${s.file}, not once`);
  const tests = [...new Set([...coveringTests(s.file, worktree), ...(s.tests ?? []).filter((t) => existsSync(join(worktree, t)))])].sort();
  if (!tests.length) return done('UNCOVERED', [], `no test imports ${s.file}: disabling "${s.responsibility}" cannot fail any developer gate`);
  let base = await run(worktree, tests);
  let flaky: string[] = [];
  if (!base.timedOut && base.status !== 0) {
    // Red on intact code is either a real red or a test that fails under load (Deploy 46963945262 failed on one).
    // Once more decides which; a test that flips is named, so it becomes its own finding rather than hiding the verdict.
    const first = failingTests(base.out);
    base = await run(worktree, tests);
    if (base.status === 0) flaky = first.length ? first : ['(unnamed)'];
  }
  if (base.timedOut) return done('INCONCLUSIVE', tests, 'the covering tests did not finish on the intact code');
  if (base.status !== 0) return done('BASELINE_RED', tests, `the covering tests fail on the intact code, twice: ${failingTests(base.out).join('; ') || base.out.slice(-300)}`);
  const note = flaky.length ? ` (baseline flaky under load: ${flaky.join('; ')})` : '';
  try {
    writeFileSync(path, original.replace(s.find, s.replace));
    const r = await run(worktree, tests);
    if (r.timedOut) return done('INCONCLUSIVE', tests, 'the covering tests did not finish with the safeguard disabled');
    return r.status === 0
      ? { ...done('SURVIVED', tests, `with "${s.responsibility}" switched off, all ${tests.length} covering test file(s) still pass${note}`), flaky }
      : { ...done('KILLED', tests, `the covering tests fail with the safeguard disabled: ${failingTests(r.out).slice(0, 3).join('; ') || `exit ${r.status}`}${note}`), flaky };
  } finally {
    writeFileSync(path, original);
  }
}

/** The assignment a verification gap becomes: the full record, gated like every other engineering dispatch. */
export function assignmentForGap(s: Safeguard, r: AblationResult, now = new Date()): AssignmentRecord {
  return {
    id: `asg-ablation-${s.id}`,
    system: s.system,
    route: 'FACTORY',
    governingObjective: `Release 03 §6: if disabling a required safeguard does not cause an appropriate test failure, the verification mechanism is insufficient. Safeguard ${s.id}: ${s.responsibility}`,
    problem: `Safeguard ${s.id} ${r.verdict}: ${r.detail}`,
    evidence: `ENGINEERING-ABLATION ${s.id}: guard \`${s.find.slice(0, 200)}\` in ${s.file} replaced by \`${s.replace.slice(0, 120)}\`; covering tests: ${r.tests.join(', ') || 'none'}; verdict ${r.verdict}`,
    intendedOutcome: `A test that imports ${s.file} fails whenever "${s.responsibility}" is switched off.`,
    demonstratedCapabilities: ['Factory campaigns write and merge regression tests (routine workers)'],
    unprovenCapabilities: ['delegated work reaching a verified production correction'],
    approach: `Write a regression test, importing ${s.file}, that exercises the rule "${s.responsibility}" through its real entry point and fails when the guard \`${s.find.slice(0, 160)}\` is replaced by \`${s.replace.slice(0, 80)}\`. Do not change the guard itself.`,
    ownerPaths: [s.file],
    responsible: 'Factory (Brain campaign → Claude Code routine workers)',
    dependencies: ['Factory line has a free surface'],
    estimatedMinutes: 90,
    estimatedResources: 'one Factory campaign, CI minutes',
    acceptance: `\`npx tsx bench/engineering/ablation.ts --only ${s.id}\` reports KILLED on the merged commit.`,
    verificationMethod: 'the next ablation run re-executes the ablation on the canonical branch: code decides KILLED or not',
    progress: 'DISCOVERED by safeguard ablation',
    blockers: [],
    results: [],
    discovery: { independent: true, knownAs: null },
    prediction: {
      expectsToSolve: 'UNCERTAIN',
      basis: 'test-only change with a mechanical acceptance check; no delegated campaign has yet reached a verified production correction',
      difficulty: 'LOW',
      durationMinutes: 90,
      resources: 'one Factory campaign',
      dependencies: [],
      uncertainties: ['whether the rule can be reached from a test without a database (most repositories here run on SQLite in tests)'],
      madeAt: now.toISOString(),
    },
  };
}

/** A detached worktree of HEAD sharing the checkout's node_modules; removed by the caller. */
export function makeWorktree(root = '.'): string {
  const dir = mkdtempSync(join(tmpdir(), 'ablation-'));
  const r = spawnSync('git', ['worktree', 'add', '--detach', dir, 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git worktree add failed: ${r.stderr}`);
  const nm = join(root, 'node_modules');
  if (existsSync(nm)) symlinkSync(normalize(join(process.cwd(), nm)), join(dir, 'node_modules'));
  return dir;
}

export function removeWorktree(dir: string, root = '.'): void {
  spawnSync('git', ['worktree', 'remove', '--force', dir], { cwd: root });
  rmSync(dir, { recursive: true, force: true });
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main(): Promise<void> {
  const only = arg('only')?.split(',').filter(Boolean);
  const selected = SAFEGUARDS.filter((s) => !only || only.includes(s.id));
  const concurrency = Math.max(1, Number(arg('concurrency') ?? 2));
  // One worktree per lane, so two ablations never edit the same file under each other.
  const lanes = Array.from({ length: Math.min(concurrency, selected.length) }, () => makeWorktree());
  const results: AblationResult[] = [];
  try {
    let next = 0;
    await Promise.all(
      lanes.map(async (wt) => {
        while (next < selected.length) {
          const s = selected[next++]!;
          const r = await ablate(s, wt);
          results.push(r);
          console.log(`ENGINEERING-ABLATION ${JSON.stringify(r)}`);
        }
      }),
    );
  } finally {
    for (const wt of lanes) removeWorktree(wt);
  }

  // Gaps become engineering work through the survey's memory and Factory door; each is commissioned once.
  const gaps = results.filter((r) => r.verdict === 'SURVIVED' || r.verdict === 'UNCOVERED');
  const maxCommission = Math.max(0, Number(arg('commission') ?? 0));
  let commissioned = 0;
  if (gaps.length) {
    const { readMemory, writeMemory } = await import('./survey.ts');
    const { delegate } = await import('./watch.ts');
    const memory = readMemory();
    for (const r of gaps) {
      const s = selected.find((x) => x.id === r.id)!;
      const a = assignmentForGap(s, r);
      const gate = admit(a, 'DISPATCH');
      const key = `ablation::${s.id}`;
      let dispatched: Record<string, unknown> | null = null;
      if (gate.ok && commissioned < maxCommission && process.env['FLY_API_TOKEN'] && !memory.commissioned[key]) {
        dispatched = delegate({ caseId: a.id, title: `Ablation gap: ${s.id}`, problem: `${a.problem}\nGoverning objective: ${a.governingObjective}\nApproach: ${a.approach}`, evidence: a.evidence, cause: 'no test exercises the guard through a path that fails when it is removed', ownerPaths: [...a.ownerPaths!, 'tests/'], acceptance: a.acceptance, attempts: 0, runId: process.env['GITHUB_RUN_ID'] ?? 'local' });
        commissioned += 1;
        const cid = dispatched && typeof dispatched['candidateId'] === 'string' ? (dispatched['candidateId'] as string) : null;
        memory.commissioned[key] = { at: new Date().toISOString(), run: process.env['GITHUB_RUN_ID'] ?? 'local', result: JSON.stringify(dispatched).slice(0, 300), candidateId: cid, attempts: 1, title: `Ablation gap: ${s.id}`, status: 'COMMISSIONED' };
      }
      console.log(`ENGINEERING-ASSIGNMENT ${JSON.stringify({ ...a, progress: gate.ok ? (dispatched ? 'DISPATCHED to Factory' : memory.commissioned[key] ? `already commissioned (${memory.commissioned[key]!.status})` : a.progress) : 'REFUSED AT DISPATCH: record incomplete', blockers: gate.ok ? [] : gate.refused })}`);
    }
    if (commissioned) writeMemory(memory);
  }
  const by = results.reduce<Record<string, number>>((m, r) => ((m[r.verdict] = (m[r.verdict] ?? 0) + 1), m), {});
  const flaky = [...new Set(results.flatMap((r) => r.flaky ?? []))];
  console.log(`ENGINEERING-ABLATION-SUMMARY ${JSON.stringify({ safeguards: results.length, ...by, gaps: gaps.map((g) => g.id), commissioned, flaky })}`);
  // STALE means the registry no longer describes the code: that fails the run, so it is repaired with the code.
  if (results.some((r) => r.verdict === 'STALE')) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.log(`ENGINEERING-ABLATION-FAILED ${String((e as Error)?.message ?? e).slice(0, 400)}`);
    process.exit(1);
  });
}
