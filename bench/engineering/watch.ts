/**
 * Continuous engineering: one tick of the server's own maintenance loop.
 *
 *   npx tsx bench/engineering/watch.ts --lane gpu|free [--ref origin/production]
 *
 * Nobody names the problem. Each tick:
 *   1. DISCOVER — runs Brain's own feasibility benchmark on production and
 *      reads every failing case (its id, class, description and the observed
 *      judgment). These are discrepancies between intended and actual
 *      behaviour that the repository itself states.
 *   2. SELECT — skips a case already delivered (an `engineering/watch-<case>-*`
 *      branch exists) and a case whose recorded attempts this cycle already
 *      tried with this lane and method; takes the first remaining case, in the
 *      order of the suite.
 *   3. ENGINEER — the server-side engineer works in a fresh production worktree
 *      given only the observed problem, written by this code from the
 *      benchmark's own words (never a diagnosis).
 *   4. VERIFY — the target case passes, no case that passed at the baseline
 *      fails, and the test files that cover the changed code pass
 *      (`test:impacted --list`, the repository's own selection).
 *   5. DELIVER — on success the harness pushes `engineering/watch-<case>-<run>`
 *      and opens a draft pull request against the canonical branch; on failure
 *      the attempt is recorded so the next tick changes lane or method instead
 *      of repeating it (`--history` is the attempts already made).
 *
 * Prints ENGINEERING-WATCH and ENGINEERING-RESULT lines; collect.ts gathers them.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatFor } from '../../server/services/cheap/modelBench.ts';
import { runAgent } from './agent.ts';
import { cleanEnv, prepareWorktree, stripAnsi } from './brainRepo.ts';
import type { EngineeringCase, TestRun, Verification } from './workspace.ts';

export interface BenchFailure {
  id: string;
  cls: string;
  description: string;
  observed: string;
}

/** Runs a command; only the harness's own git pushes get the token (`withToken`), never code the engineer touched. */
function sh(dir: string, command: string, timeoutMs = 900_000, withToken = false): { status: number | null; out: string } {
  const env = withToken ? { ...cleanEnv(), GITHUB_TOKEN: process.env['GITHUB_TOKEN'] ?? '', GITHUB_REPOSITORY: process.env['GITHUB_REPOSITORY'] ?? '' } : cleanEnv();
  const r = spawnSync('bash', ['-lc', command], { cwd: dir, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env });
  return { status: r.status, out: stripAnsi(`${r.stdout ?? ''}${r.stderr ?? ''}`) };
}

/** Runs the feasibility bench in dir: every case's pass, and each failure's observed line. */
export function runBench(dir: string): { pass: Map<string, boolean>; observed: Map<string, string> } {
  const file = join(tmpdir(), `watch-${process.pid}-${Date.now()}.json`);
  const r = sh(dir, `npx tsx scripts/bench.ts --suite feasibility --out ${file} 2>&1`);
  const pass = new Map<string, boolean>();
  if (existsSync(file)) {
    for (const c of (JSON.parse(readFileSync(file, 'utf8')) as { cases: { id: string; pass: boolean }[] }).cases) pass.set(c.id, c.pass);
    rmSync(file, { force: true });
  }
  const observed = new Map<string, string>();
  for (const line of r.out.split('\n')) {
    const m = /^FAIL (\S+) — (.*)$/.exec(line.trim());
    if (m) observed.set(m[1]!, m[2]!);
  }
  return { pass, observed };
}

/** The problem statement, written from the benchmark's own words: what is expected and what was observed, never why. */
export function problemOf(f: BenchFailure): string {
  return (
    `Brain's planning benchmark (scripts/bench.ts --suite feasibility) has a failing case: ${f.id} (class ${f.cls}). ` +
    `What the case requires: ${f.description} ` +
    `What Brain does now: ${f.observed}. ` +
    'Make Brain itself behave as the case requires. The benchmark and its cases are the acceptance and must not be changed; every case that passes now must still pass, and the tests covering the code you change must pass.'
  );
}

export async function loadFailures(dir: string, observed: Map<string, string>): Promise<BenchFailure[]> {
  const mod = (await import(join(dir, 'bench/feasibility/cases.ts'))) as { PUBLIC_CASES: { id: string; class: string; description: string }[] };
  return mod.PUBLIC_CASES.filter((c) => observed.has(c.id)).map((c) => ({ id: c.id, cls: c.class, description: c.description, observed: observed.get(c.id)! }));
}

function judge(dir: string, target: string, baseline: Map<string, boolean>): Verification {
  const now = runBench(dir).pass;
  const targetOk = now.get(target) === true;
  const benchRegressions = [...baseline].filter(([id, ok]) => ok && now.get(id) !== true).map(([id]) => `bench ${id}`);
  const list = sh(dir, 'node scripts/test-impacted.mjs --list 2>/dev/null').out;
  const tests = [...new Set(list.split('\n').map((l) => l.trim()).filter((l) => /^tests\/\S+\.test\.tsx?$/.test(l)))];
  let vitestOk = true;
  let vitestLine = '';
  if (tests.length) {
    const v = sh(dir, `npx vitest run ${tests.join(' ')} 2>&1; echo "VITEST-EXIT $?"`);
    vitestLine = (/Test Files.*$/m.exec(v.out) ?? [''])[0].trim();
    vitestOk = /VITEST-EXIT 0\s*$/.test(v.out.trim());
  }
  const changed = sh(dir, 'git diff --name-only HEAD; git ls-files --others --exclude-standard').out.split('\n').filter((p) => p && p !== 'node_modules');
  const testsChanged = changed.filter((p) => p.startsWith('bench/'));
  const acceptance: TestRun = { passed: targetOk ? 1 : 0, failed: targetOk ? 0 : 1, failing: targetOk ? [] : [`bench ${target}`], passing: targetOk ? [`bench ${target}`] : [], output: '', timedOut: false };
  const regressions = [...benchRegressions, ...(vitestOk ? [] : [`covering tests: ${vitestLine || 'did not pass'}`])];
  return {
    acceptance,
    original: { passed: 0, failed: 0, failing: [], passing: tests, output: vitestLine, timedOut: false },
    regressions,
    testsModified: testsChanged,
    testsDeleted: [],
    sourceChanged: changed.filter((p) => !testsChanged.includes(p)),
    outcomeAchieved: targetOk && regressions.length === 0 && testsChanged.length === 0,
  };
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

/** Attempts already made, as `case:lane:method`, read from the `engineering-tried/*` tags each failed attempt leaves. */
export function triedFromTags(lsRemote: string): Set<string> {
  const out = new Set<string>();
  for (const line of lsRemote.split('\n')) {
    const m = /refs\/tags\/engineering-tried\/([^/\s]+)\/([a-z]+)-([AB])$/.exec(line.trim());
    if (m) out.add(`${m[1]}:${m[2]}:${m[3]}`);
  }
  return out;
}

/** The first failing, undelivered case with an untried (lane, method) — lanes and methods in preference order. */
export function choose(failures: BenchFailure[], delivered: Set<string>, tried: Set<string>, lanes: string[], methods: ('A' | 'B')[]): { failure: BenchFailure; lane: string; method: 'A' | 'B' } | null {
  for (const failure of failures) {
    if (delivered.has(failure.id)) continue;
    for (const method of methods) for (const lane of lanes) if (!tried.has(`${failure.id}:${lane}:${method}`)) return { failure, lane, method };
  }
  return null;
}

async function main(): Promise<void> {
  const { endpointFor } = await import('./run.ts');
  const lanes = (arg('lanes') ?? 'gpu,free').split(',').filter((l) => l === 'gpu' || l === 'free');
  const methods = (arg('methods') ?? 'A,B').split(',').filter((m): m is 'A' | 'B' => m === 'A' || m === 'B');
  const ref = arg('ref') ?? 'origin/production';
  const checkout = process.cwd();
  const tried = triedFromTags(sh(checkout, 'git ls-remote --tags "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" "engineering-tried/*"', 120_000, true).out);

  // 1. DISCOVER on the production code itself.
  const probe = prepareWorktree(checkout, ref, 'discover');
  const { pass: baseline, observed } = runBench(probe);
  const failures = await loadFailures(probe, observed);
  sh(checkout, `git worktree remove --force ${probe}`);
  const delivered = new Set(
    sh(checkout, 'git ls-remote --heads "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" "engineering/watch-*"', 120_000, true).out.split('\n').map((l) => /refs\/heads\/engineering\/watch-(.+)-\d+$/.exec(l.trim())?.[1]).filter(Boolean) as string[],
  );
  console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'DISCOVER', ref, benchPassed: [...baseline.values()].filter(Boolean).length, benchTotal: baseline.size, failing: failures.map((f) => f.id), delivered: [...delivered] })}`);

  // 2. SELECT the first case nobody delivered, with a lane and method not already tried on it.
  const pick = choose(failures, delivered, tried, lanes, methods);
  if (!pick) {
    console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'IDLE', reason: failures.length ? 'every failing case is delivered or was tried with every lane and method: each needs a stronger resource (delegation) or a person' : 'the benchmark has no failing case' })}`);
    return;
  }
  const { failure: next, lane, method } = pick;
  const endpoint = endpointFor(lane);
  if (lane === 'gpu' && process.env['RUNPOD_API_KEY']?.trim()) {
    const { findPod } = await import('../../server/services/cheap/runpodRestore.ts');
    const pod = await findPod({ apiKey: process.env['RUNPOD_API_KEY']!.trim(), oldUrl: endpoint.url }).catch(() => null);
    if (pod) endpoint.url = pod.url;
  }
  const problem = problemOf(next);
  console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'SELECT', case: next.id, lane, method, problem })}`);

  // 3-4. ENGINEER and VERIFY on a fresh worktree.
  const dir = prepareWorktree(checkout, ref, next.id);
  const pseudo: EngineeringCase = { id: next.id, group: 'brain', category: `WATCH:${next.cls}`, outcome: problem, truth: { files: [], keywords: [] }, workspace: {}, hidden: '' };
  const run = await runAgent(pseudo, dir, chatFor(endpoint, fetch, 300_000), {
    maxAttempts: 3,
    maxTurnsPerAttempt: 45,
    largeRepo: true,
    method,
    judge: (w) => judge(w, next.id, baseline),
    repositoryNote:
      'The repository is Brain itself: a large TypeScript (ESM, tsx) codebase — server/ (services, domain), tests/ (vitest), scripts/, bench/. The benchmark case lives in bench/feasibility/cases.ts and its judge in bench/feasibility/judge.ts; the behaviour lives in server/. Run one case with npx tsx scripts/bench.ts --suite feasibility --only <id>; run only the test files that cover your change.',
    log: (l) => console.log(`[${next.id}]${l}`),
  });

  // 5. DELIVER: the harness pushes the server's branch; the engineer holds no credential.
  let delivery: Record<string, unknown> = { pushed: false };
  if (run.corrected && process.env['GITHUB_TOKEN'] && process.env['GITHUB_REPOSITORY']) {
    const branch = `engineering/watch-${next.id}-${process.env['GITHUB_RUN_ID'] ?? Date.now()}`;
    sh(dir, `rm -f node_modules && git add -A && git -c user.email=incubation@brain -c user.name="Brain engineering watch" commit -qm "${next.id}: server-side engineering fix (watch, unreviewed)"`);
    const push = sh(dir, `git push -q "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" HEAD:refs/heads/${branch} 2>&1`, 120_000, true);
    delivery = { pushed: push.status === 0, branch, pushError: push.status === 0 ? null : push.out.replace(/x-access-token:[^@]+@/g, '***@').slice(0, 300) };
    if (push.status === 0) {
      const res = await fetch(`https://api.github.com/repos/${process.env['GITHUB_REPOSITORY']}/pulls`, {
        method: 'POST',
        headers: { authorization: `Bearer ${process.env['GITHUB_TOKEN']}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
        body: JSON.stringify({
          title: `Engineering watch: ${next.id} (server-side engineering, draft)`,
          head: branch,
          base: 'production',
          draft: true,
          body: `Found and fixed by the server-side engineering watch (run ${process.env['GITHUB_RUN_ID']}, lane ${lane}, model ${endpoint.model}, method ${method}); no person named the problem.\n\nProblem (written from the benchmark's own words):\n> ${problem}\n\nThe engineer's diagnosis: ${run.attempts.at(-1)?.report?.root_cause ?? '(it reported none)'}\n\nVerified by the harness, not claimed: ${next.id} passes; no baseline-passing feasibility case fails; the covering tests (test:impacted) pass.\n\nDraft, incubation output: review before merging.`,
        }),
      });
      const pr = (await res.json()) as { number?: number; html_url?: string; message?: string };
      delivery = { ...delivery, prStatus: res.status, pr: pr.number ?? null, prUrl: pr.html_url ?? null, prError: res.ok ? null : pr.message ?? null };
    }
  }
  if (!run.corrected && process.env['GITHUB_TOKEN'] && process.env['GITHUB_REPOSITORY']) {
    // The attempt is remembered, so the next tick changes lane or method instead of repeating it.
    const tag = `engineering-tried/${next.id}/${lane}-${method}`;
    const t = sh(checkout, `git push -q "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" ${ref.replace(/^origin\//, 'refs/remotes/origin/')}:refs/tags/${tag} 2>&1`, 120_000, true);
    delivery = { ...delivery, triedTag: tag, tagPushed: t.status === 0 };
  }
  console.log(`ENGINEERING-RESULT ${JSON.stringify({ lane, model: endpoint.model, method, group: 'watch', category: pseudo.category, ...run, delivery })}`);
  console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: run.corrected ? 'DELIVERED' : 'FAILED', case: next.id, lane, method, delivery, next: run.corrected ? 'next failing case' : 'next tick tries another lane or method on it' })}`);
  sh(checkout, `git worktree remove --force ${dir}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
