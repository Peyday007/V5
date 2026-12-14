/**
 * Ordinary development runs the tests a change reaches; one full cross-system
 * gate runs on the SHA that is integrated and released.
 *
 * Both halves are properties of files rather than of behaviour, so this reads
 * the repository, for `operatorConsoleRemoved`'s reason: a branch adding itself
 * to the Postgres suite's push trigger, or the impacted runner disappearing,
 * passes every behavioural test there is.
 */
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** The branch names under `on.push.branches`, comments stripped. */
function pushBranches(workflow: string): string[] {
  const lines = workflow.split('\n');
  const push = lines.findIndex((line) => /^ {2}push:\s*$/.test(line));
  if (push === -1) return [];
  const out: string[] = [];
  for (const line of lines.slice(push + 1)) {
    if (/^ {0,3}\S/.test(line) && !/^\s*#/.test(line)) break;
    const entry = /^\s*-\s*'?([^'#\s]+)'?/.exec(line);
    if (entry && !/^\s*#/.test(line)) out.push(entry[1]!);
  }
  return out;
}

describe('the full Postgres suite runs on the integrated SHA only', () => {
  it('is pushed only on the canonical branch', () => {
    const canonical = read('.github/CANONICAL_BRANCH').trim();
    const branches = pushBranches(read('.github/workflows/postgres-suite.yml'));
    // Non-empty first, so a parser that found nothing cannot pass this.
    expect(branches.length).toBeGreaterThan(0);
    expect(branches).toEqual([canonical]);
  });

  it('is still dispatchable by hand for a deliberate full run', () => {
    expect(read('.github/workflows/postgres-suite.yml')).toMatch(/^\s{2}workflow_dispatch:/m);
  });
});

describe('the Postgres suite is sharded without shrinking', () => {
  const suite = read('.github/workflows/postgres-suite.yml');
  const job = (name: string) => {
    const start = suite.indexOf(`\n  ${name}:\n`);
    expect(start).toBeGreaterThan(-1);
    const rest = suite.slice(start + 1);
    const end = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
    return end === -1 ? rest : rest.slice(0, end + 1);
  };

  it('runs every shard of one count, each against its own cluster', () => {
    const shards = job('suite');
    const matrix = /shard: \[([\d, ]+)\]/.exec(shards)?.[1]?.split(',').map((n) => Number(n.trim()));
    expect(matrix).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(shards).toContain('npx vitest run --shard=${{ matrix.shard }}/8');
    // A cluster per job: the start step is inside the matrix job, not shared.
    expect(shards).toContain('ALTER SYSTEM SET max_locks_per_transaction');
    expect(shards).toContain('BRAIN_TEST_DATABASE_URL');
    expect(shards).not.toMatch(/\bnpm test\b(?!`)/);
  });

  it('still typechecks, and lists the whole suite for the verdict to hold the shards against', () => {
    const partition = job('partition');
    expect(partition).toContain('npm run typecheck');
    expect(partition).toContain('postgres-shards.sh all postgres-suite-files.txt');
    expect(fs.existsSync(path.join(ROOT, '.github/workflows/postgres-shards.sh'))).toBe(true);
    // Each shard reports what it ran, even when it went red.
    const shards = job('suite');
    expect(shards).toContain('--outputFile.json=postgres-shard-report.json');
    expect(shards).toMatch(/- name: What this shard ran\n\s+if: always\(\)/);
  });

  it('reaches one verdict that fails unless every shard passed and together they ran the whole suite once', () => {
    const verdict = job('verdict');
    expect(verdict).toContain('needs: [partition, suite]');
    // Runs, and fails, when a shard failed, was cancelled or was skipped.
    expect(verdict).toContain('if: ${{ always() }}');
    expect(verdict).toMatch(/\[ "\$PARTITION" != success \] \|\| \[ "\$SUITE" != success \]/);
    expect(verdict).toMatch(/exit 1/);
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) expect(verdict).toContain(`postgres-shard-${n}/postgres-shard-${n}.txt`);
    expect(verdict).toContain('postgres-shards.sh check');
    // Every other job feeds the verdict, so the run's conclusion — what
    // postgres-evidence.sh reads — is never success with a job left out.
    const jobs = [...suite.slice(suite.indexOf('\njobs:\n')).matchAll(/^ {2}([a-z][\w-]*):\n/gm)].map((m) => m[1]);
    expect(jobs.sort()).toEqual(['partition', 'suite', 'verdict']);
  });

  it('Deploy still reads the run conclusion on the exact commit', () => {
    const evidence = read('.github/workflows/postgres-evidence.sh');
    expect(evidence).toContain('postgres-suite.yml/runs?head_sha=$sha');
    expect(evidence).toMatch(/\.status == "completed" and \.conclusion == "success"/);
  });
});

describe('ordinary development has a focused runner', () => {
  it('is wired to npm and exists', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['test:impacted']).toBe('node scripts/test-impacted.mjs');
    expect(fs.existsSync(path.join(ROOT, 'scripts/test-impacted.mjs'))).toBe(true);
  });

  it('always runs the guards no module graph reaches, including this one', () => {
    const runner = read('scripts/test-impacted.mjs');
    for (const guard of ['tests/deploymentOwnership.test.ts', 'tests/testingWorkflow.test.ts']) {
      expect(runner).toContain(`'${guard}'`);
      expect(fs.existsSync(path.join(ROOT, guard))).toBe(true);
    }
    // And the migration chains whenever either one moved.
    expect(runner).toContain("'tests/migrations.test.ts'");
  });

  it('selects a test that reads a changed file as source text, not only one that imports it', () => {
    // Deploy 47017058471: a refactor of release/plan.ts passed the selection and failed the full gate, because
    // tests/instructionReferee.test.ts asserts on plan.ts through fs.readFileSync, not an import.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'impacted-'));
    try {
      execFileSync('git', ['worktree', 'add', '--detach', dir, 'HEAD'], { cwd: ROOT, stdio: 'ignore' });
      // The selector under test is this checkout's; it resolves files from its own location, so it runs in the copy.
      fs.copyFileSync(path.join(ROOT, 'scripts/test-impacted.mjs'), path.join(dir, 'scripts/test-impacted.mjs'));
      execFileSync('git', ['commit', '-qam', 'selector under test', '--no-verify', '--allow-empty'], { cwd: dir, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
      fs.appendFileSync(path.join(dir, 'server/services/factory/release/plan.ts'), '\n// touched\n');
      const out = execFileSync(process.execPath, ['scripts/test-impacted.mjs', '--list', '--base', 'HEAD'], { cwd: dir, encoding: 'utf8' });
      expect(out).toContain('tests/instructionReferee.test.ts');
      expect(out).toContain('tests/factoryRelease.test.ts');
      // A root-level file read as text (fe20995: package.json's test:pg, asserted by factoryPermissions as text).
      fs.appendFileSync(path.join(dir, 'package.json'), '\n');
      const root = execFileSync(process.execPath, ['scripts/test-impacted.mjs', '--list', '--base', 'HEAD'], { cwd: dir, encoding: 'utf8' });
      expect(root).toContain('tests/factoryPermissions.test.ts');
    } finally {
      execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: ROOT, stdio: 'ignore' });
    }
  }, 60_000);

  it('narrows the selection to the tests that reach the database, for the Postgres pass', () => {
    // Postgres suite run 47028727206, shard 8 (2026-12-03): a change to freeLane/capacity.ts passed test:impacted on
    // SQLite and failed the canonical branch on Postgres: freeLaneCapacity.test.ts reads the measured database pool,
    // which only Postgres has. The selection now names what must also run on Postgres, and the PR check runs it.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'impacted-pg-'));
    try {
      execFileSync('git', ['worktree', 'add', '--detach', dir, 'HEAD'], { cwd: ROOT, stdio: 'ignore' });
      fs.copyFileSync(path.join(ROOT, 'scripts/test-impacted.mjs'), path.join(dir, 'scripts/test-impacted.mjs'));
      execFileSync('git', ['commit', '-qam', 'selector under test', '--no-verify', '--allow-empty'], { cwd: dir, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
      fs.appendFileSync(path.join(dir, 'server/services/freeLane/capacity.ts'), '\n// touched\n');
      const all = execFileSync(process.execPath, ['scripts/test-impacted.mjs', '--list', '--base', 'HEAD'], { cwd: dir, encoding: 'utf8' });
      expect(all).toContain('tests/freeLaneCapacity.test.ts  (postgres)');
      const pg = execFileSync(process.execPath, ['scripts/test-impacted.mjs', '--list', '--postgres', '--base', 'HEAD'], { cwd: dir, encoding: 'utf8' });
      const listed = pg.split('\n').filter((line) => line.endsWith('  (postgres)')).map((line) => line.replace(/ {2}\(postgres\)$/, ''));
      expect(listed).toContain('tests/freeLaneCapacity.test.ts');
      // Narrowed, not the whole selection again: a guard that only reads files never opens a database.
      expect(all).toContain('tests/testingWorkflow.test.ts  (guard)');
      expect(listed).not.toContain('tests/testingWorkflow.test.ts');
      expect(listed).not.toContain('tests/deploymentOwnership.test.ts');
    } finally {
      execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: ROOT, stdio: 'ignore' });
    }
  }, 60_000);

  it('does not count a type-only import as covering a file', () => {
    // `import type` is erased before a test runs; counting it pulls most of the
    // suite in on any edit to domain/types.ts, which is the cost being removed.
    expect(read('scripts/test-impacted.mjs')).toMatch(/if \(!match\[2\]\) add\(match\[3\]\)/);
  });
});

describe('the Postgres half of the developer gate runs on the pull request, not the full suite', () => {
  const workflow = read('.github/workflows/postgres-impacted.yml');
  const code = workflow.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');

  it('triggers on a pull request into the canonical branch, and never on a push', () => {
    const canonical = read('.github/CANONICAL_BRANCH').trim();
    expect(code).toContain(`  pull_request:\n    branches:\n      - '${canonical}'\n`);
    expect(code).not.toMatch(/^ {2}push:/m);
  });

  it('runs only the database-reaching impacted selection, never the suite', () => {
    expect(code).toContain('node scripts/test-impacted.mjs --postgres --base "origin/$GITHUB_BASE_REF"');
    expect(code).toContain('fetch-depth: 0');
    expect(code).not.toMatch(/\bvitest\b|\bnpm (run )?test\b|--shard|--transitive/);
    expect(code).not.toMatch(/secrets\./);
  });

  it('partitions a large impacted selection across runners without changing the selection', () => {
    expect(code).toContain("partition: \${{ fromJSON(needs.selection.outputs.matrix) }}");
    expect(code).toContain('["1/8","2/8","3/8","4/8","5/8","6/8","7/8","8/8"]');
    expect(code).toContain('["1/1"]');
    expect(read('scripts/test-impacted.mjs')).toContain("run(['run', ...shard, ...postgresSelection])");
  });

  it('is what release-wait refuses a merge on, and Deploy never reads it', () => {
    const wait = read('scripts/release-wait.ts');
    expect(wait).toContain("PR_POSTGRES_WORKFLOW = 'postgres-impacted.yml'");
    expect(wait).toMatch(/if \(check === 'red'\) process\.exit\(4\)/);
    expect(read('.github/workflows/deploy.yml')).not.toContain('postgres-impacted');
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['test:pg']).toBe('node scripts/test-impacted.mjs --postgres');
  });
});

describe('the CI bench is developmental evidence on public cases, and nothing else', () => {
  const bench = read('.github/workflows/bench.yml');
  const shard = read('.github/workflows/bench-shard.sh');

  it('runs no test suite, so its feature-branch push trigger is not the full gate', () => {
    // Feature branches, narrowed to the planner's paths; never the full suite's trigger.
    expect(bench).toMatch(/^ {2}push:\n {4}branches:\n {6}- 'claude\/\*\*'\n {4}paths:\n/m);
    expect(bench).not.toMatch(/\bvitest\b|\bnpm (run )?test\b/);
    expect(shard).not.toMatch(/\bvitest\b|\bnpm (run )?test\b/);
  });

  it('never reaches a hidden case, a deployment secret or production', () => {
    // What runs, not what the comments explain.
    const code = (text: string) => text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
    for (const text of [bench, shard].map(code)) {
      expect(text).toMatch(/\S/);
      expect(text).not.toContain('--cases');
      expect(text).not.toMatch(/secrets\./);
      expect(text).not.toMatch(/\bflyctl\b|ssh console/);
      expect(text).not.toMatch(/evolution\.ts|hidden/);
    }
    expect(code(shard)).toContain('--shard');
    expect(read('scripts/bench.ts')).toContain("refuses --cases");
  });

  it('is never read by Deploy, so it cannot gate or stand in for a release', () => {
    expect(read('.github/workflows/deploy.yml')).not.toMatch(/bench\.yml|bench-verdict/);
    expect(bench).toMatch(/Level A\/B developmental evidence/);
    expect(read('scripts/bench-verdict.ts')).toMatch(/does not gate or substitute for Deploy/);
  });

  it('runs every shard of one count, and a verdict that fails unless all of them ran', () => {
    const n = Number(/SHARDS: '(\d+)'/.exec(bench)?.[1]);
    expect(n).toBeGreaterThan(1);
    const matrices = [...bench.matchAll(/shard: \[([\d, ]+)\]/g)].map((m) => m[1]!.split(',').map((x) => Number(x.trim())));
    expect(matrices).toEqual([Array.from({ length: n }, (_, i) => i + 1), Array.from({ length: n }, (_, i) => i + 1)]);
    expect(bench).toContain('needs: [resolve, baseline, head]');
    expect(bench).toMatch(/\[ "\$BASELINE" != success \] \|\| \[ "\$HEAD_SHARDS" != success \]/);
    expect(bench).toContain('scripts/bench-verdict.ts');
    // The baseline is cached by the commit it scored and the harness that scored it.
    expect(bench).toMatch(/key: bench-.*needs\.resolve\.outputs\.base.*needs\.resolve\.outputs\.harness/);
  });
});

// Engineering enforcement (owner, 2026-12-04): a session holds push, so a workflow it edits on its own branch runs from
// that branch. The only control the branch cannot edit is the `production` environment's deployment branch policy
// (it admits the canonical branch only — refused for a session branch on 2026-12-04, run 47273866344). So every job
// that reads a secret must run in that environment, and no secret-reading workflow may start from a push to a branch.
describe('every job that reads a secret runs in the protected production environment', () => {
  const dir = '.github/workflows';
  const files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  it('declares environment: production on each secret-reading job', () => {
    const missing: string[] = [];
    for (const f of files) {
      const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n');
      const jobsAt = lines.findIndex((l) => /^jobs:\s*(#.*)?$/.test(l));
      if (jobsAt < 0) continue;
      // A secret in a workflow-level env reaches every job, environment or not.
      if (/\bsecrets(\.|\[)/.test(lines.slice(0, jobsAt).filter((l) => !/^\s*#/.test(l)).join('\n'))) missing.push(`${f}: workflow-level env`);
      const starts = lines.map((l, i) => (i > jobsAt && /^ {2}[A-Za-z0-9_-]+:\s*(#.*)?$/.test(l) ? i : -1)).filter((i) => i >= 0);
      starts.forEach((s, k) => {
        const block = lines.slice(s, starts[k + 1] ?? lines.length).join('\n');
        if (/\bsecrets(\.|\[|\)|\s*:\s*inherit)/.test(block) && !/^ {4}environment: production\s*(#.*)?$/m.test(block)) missing.push(`${f}:${lines[s]!.trim()}`);
      });
    }
    expect(missing).toEqual([]);
  });
  it('starts no secret-reading workflow from a push to a non-canonical branch', () => {
    const offenders = files.filter((f) => {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      if (!/secrets\./.test(text)) return false;
      const on = text.slice(text.search(/^on:/m), text.search(/^(jobs|concurrency|permissions|env):/m));
      const push = /^ {2}push:\s*\n((?: {4}.*\n|\s*\n)*)/m.exec(on);
      if (!push) return false;
      return !/branches:\s*\n\s*-\s*['"]?production['"]?\s*\n(?!\s*-)/.test(push[1] ?? '') && !/branches:\s*\[\s*['"]?production['"]?\s*\]/.test(push[1] ?? '');
    });
    expect(offenders).toEqual([]);
  });
  it('pastes nothing a dispatcher or a branch controls into a script: such values reach `run:` and `script:` through env', () => {
    // A branch name, an input or an event field can carry `$(…)`; pasted into a script it runs. Through env it is data.
    const untrusted = /\$\{\{[^}]*\b(inputs\.|github\.event\.|github\.head_ref|github\.ref_name)/;
    const offenders: string[] = [];
    for (const f of files) {
      const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n');
      lines.forEach((l, i) => {
        const m = /^(\s*)(?:- )?(run|script):(.*)$/.exec(l);
        if (!m) return;
        if (!/^\s*[|>][-+]?\s*(#.*)?$/.test(m[3]!)) {
          if (untrusted.test(m[3]!)) offenders.push(`${f}:${i + 1}`);
          return;
        }
        const indent = m[1]!.length;
        for (let k = i + 1; k < lines.length; k++) {
          const t = lines[k]!;
          if (t.trim() && t.length - t.trimStart().length <= indent) break;
          if (untrusted.test(t)) offenders.push(`${f}:${k + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});

describe('a failed Postgres suite says what failed, so distinct failures are never counted as one', () => {
  // EXECUTION:release:full_gate, 2026-12-04 → 12-11: thirteen failed runs on thirteen commits, across at least
  // seven different tests (run 48743144931: tests/persistence.test.ts, index key order; runs 47497905318 … 47554467990:
  // the rehearsal trio), all recorded under the one constant verdict line. Brain read that as one failure repeated
  // "27 times on unchanged input". `scripts/test-postgres.sh summarize` names the failing tests and a signature.
  const run = (reports: string[]) => {
    try {
      return { code: 0, out: execFileSync('sh', ['scripts/test-postgres.sh', 'summarize', ...reports], { cwd: ROOT, encoding: 'utf8' }).trim() };
    } catch (error) {
      const failed = error as { status: number; stdout: string };
      return { code: failed.status, out: String(failed.stdout).trim() };
    }
  };
  const report = (dir: string, name: string, files: Record<string, Record<string, 'passed' | 'failed'>>) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, JSON.stringify({
      testResults: Object.entries(files).map(([test, results]) => ({
        name: path.join(ROOT, test),
        status: Object.values(results).includes('failed') ? 'failed' : 'passed',
        assertionResults: Object.entries(results).map(([fullName, status]) => ({ fullName, status })),
      })),
    }));
    return file;
  };
  const persistence = { 'tests/persistence.test.ts': { 'against a real Postgres refuses the same second row the local chain refuses': 'failed' as const, 'opens a database': 'passed' as const } };
  const rehearsal = { 'tests/rehearsalPositive.test.ts': { 'finishes the rehearsal': 'failed' as const } };
  const green = { 'tests/goalPlan.test.ts': { 'plans': 'passed' as const } };
  const signature = (out: string) => /signature: ([0-9a-f]{12})/.exec(out)?.[1];

  it('gives two different failures two different signatures, each naming its file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-summary-'));
    try {
      const a = run([report(dir, 'a.json', { ...persistence, ...green })]);
      const b = run([report(dir, 'b.json', { ...rehearsal, ...green })]);
      expect(a.code).toBe(1);
      expect(b.code).toBe(1);
      expect(a.out).toContain('tests/persistence.test.ts > against a real Postgres refuses the same second row the local chain refuses');
      expect(b.out).toContain('tests/rehearsalPositive.test.ts > finishes the rehearsal');
      expect(signature(a.out)).toBeDefined();
      expect(signature(b.out)).toBeDefined();
      expect(signature(a.out)).not.toBe(signature(b.out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives the same failing set the same signature however it is split across shards', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-summary-'));
    try {
      const together = run([report(dir, 'one.json', { ...persistence, ...rehearsal })]);
      const split = run([report(dir, 's2.json', rehearsal), report(dir, 's1.json', { ...green, ...persistence })]);
      expect(signature(together.out)).toBeDefined();
      expect(signature(split.out)).toBe(signature(together.out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names a shard that left no report rather than reading it as a pass, and passes only when nothing failed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-summary-'));
    try {
      const ok = report(dir, 'ok.json', green);
      expect(run([ok])).toEqual({ code: 0, out: 'no failing tests' });
      const lost = path.join(dir, 'postgres-shard-3', 'postgres-shard-report.json');
      const result = run([ok, lost]);
      expect(result.code).toBe(1);
      expect(result.out).toContain(`no report: ${lost}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/*
 * EXECUTION:release:full_gate. Thirteen Postgres suite failures between 2026-12-04 and 12-11, each on a different
 * head SHA and each run_attempt 1, reached the failure memory as one failure "recurred 27 times on unchanged input"
 * and were routed REASSESS_STRATEGY: `priorSameInput` counted every earlier investigation of RELEASE_GATE_FAILED,
 * whatever commit it failed on. These drive the real path — `measureAndRecord` → `reportFailure` → `investigate` — and
 * read what the failure memory stored.
 */
describe('a failed full gate on a new commit is not a repeat on unchanged input', () => {
  const REPO = 'Peyday007/V5';
  const T = Date.parse('2026-12-04T21:00:00.000Z');
  const at = (minutes: number) => new Date(T + minutes * 60_000).toISOString();
  // Five of the recorded failing head SHAs (shortened as the forge printed them).
  const SHAS = ['9c1573f82595', 'daa8a3499fec', '5c21e498871d', 'a6757e0d2b0f', 'e937ca87dd53'];
  type Run = { id: number; name: string; status: string; conclusion: string; head_branch: string; head_sha: string; created_at: string; updated_at: string; run_attempt: number };
  const gateFailure = (id: number, sha: string, minute: number, attempt = 1): Run =>
    ({ id, name: 'Postgres suite', status: 'completed', conclusion: 'failure', head_branch: 'production', head_sha: sha, created_at: at(minute), updated_at: at(minute + 20), run_attempt: attempt });

  async function record(runs: Run[]) {
    const { measureAndRecord } = await import('../server/services/engineering/cycle.ts');
    const sources = { repository: REPO, canonicalBranch: 'production', runs, jobs: {}, pulls: [], commits: {} };
    return measureAndRecord(sources as never, { from: at(-60), to: at(24 * 60) }, { record: true });
  }

  async function investigations() {
    const { getDb } = await import('../server/db/database.ts');
    const rows = await getDb().all<{ resource_ref: string | null; occurrences: number; signature: string }>(
      `SELECT resource_ref, occurrences, signature FROM failure_events WHERE kind = 'INVESTIGATION' AND operation = 'release:full_gate' ORDER BY first_at, resource_ref`,
    );
    return rows.map((r) => ({ resource: r.resource_ref, occurrences: Number(r.occurrences), ...(JSON.parse(r.signature) as { route: string; priorSameInput: number }) }));
  }

  it('five gate failures on five different commits are five inputs: none is counted as a prior of another, none reassessed', async () => {
    const { freshProject } = await import('./helpers.ts');
    await freshProject();
    const result = await record(SHAS.map((sha, i) => gateFailure(48_000_000 + i, sha, i * 60)));
    expect(result.failuresReported).toBe(SHAS.length);
    const rows = await investigations();
    expect(rows.map((r) => r.resource).sort()).toEqual(SHAS.map((sha) => `${REPO}@${sha}`).sort());
    expect(rows.map((r) => r.priorSameInput)).toEqual(SHAS.map(() => 0));
    expect(rows.some((r) => r.route === 'REASSESS_STRATEGY')).toBe(false);
    expect(rows.every((r) => r.route === 'ENGINEERING_REPAIR')).toBe(true);
  });

  it('the same commit failing again and again is the same input: its repeats are counted and the strategy is reassessed', async () => {
    const { freshProject } = await import('./helpers.ts');
    const { MAX_SAME_INPUT_ATTEMPTS } = await import('../server/domain/failureMemory.ts');
    const { reportFailure } = await import('../server/services/failureMemory/guard.ts');
    await freshProject();
    const sha = SHAS.at(-1)!;
    // Attempts 1..MAX on one run: each re-run is the unchanged input, and an unrelated commit's failure in between is not.
    const runs = Array.from({ length: MAX_SAME_INPUT_ATTEMPTS }, (_, i) => gateFailure(48_743_144_931, sha, i * 60, i + 1));
    runs.push(gateFailure(48_591_184_968, SHAS[0]!, 30));
    await record(runs);
    const rows = await investigations();
    const same = rows.filter((r) => r.resource === `${REPO}@${sha}`);
    expect(same).toHaveLength(1);
    expect(same[0]!.occurrences).toBe(MAX_SAME_INPUT_ATTEMPTS);
    expect(rows.find((r) => r.resource === `${REPO}@${SHAS[0]}`)!.priorSameInput).toBe(0);
    // One more failure on that unchanged commit has MAX priors on its own input and is routed to reassess the strategy.
    const next = await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: 'release:full_gate', failureCode: 'RELEASE_GATE_FAILED', message: `Postgres suite failed on production at ${sha} (attempt ${MAX_SAME_INPUT_ATTEMPTS + 1})`, resource: `${REPO}@${sha}` });
    expect(next!.route).toBe('REASSESS_STRATEGY');
    // ...while the same failure on a commit it has never failed on is a fresh input, repaired rather than reassessed.
    const fresh = await reportFailure({ cycle: 'ENGINEERING', entryPoint: 'MONITORING', goalId: null, operation: 'release:full_gate', failureCode: 'RELEASE_GATE_FAILED', message: 'Postgres suite failed on production at d41df1181986 (attempt 1)', resource: `${REPO}@d41df1181986` });
    expect(fresh!.route).toBe('ENGINEERING_REPAIR');
  });
});
