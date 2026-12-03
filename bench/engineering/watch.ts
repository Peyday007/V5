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
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardLane, laneFields, resolveLane } from './lane.ts';
import { runAgent } from './agent.ts';
import { admit, settle, type AssignmentRecord } from './assignment.ts';
import { ROUTE_CAPABILITY } from './systems.ts';
import { cleanEnv, prepareWorktree, stripAnsi } from './brainRepo.ts';
import type { EngineeringCase, TestRun, Verification } from './workspace.ts';

export interface BenchFailure {
  id: string;
  cls: string;
  description: string;
  observed: string;
}

/** Runs a command; only the harness's own git pushes get the token (`withToken`), never code the engineer touched. */
function sh(dir: string, command: string, timeoutMs = 900_000, withToken: boolean | 'fly' = false): { status: number | null; out: string } {
  const env =
    withToken === 'fly'
      ? { ...cleanEnv(), FLY_API_TOKEN: process.env['FLY_API_TOKEN'] ?? '' }
      : withToken
        ? { ...cleanEnv(), GITHUB_TOKEN: process.env['GITHUB_TOKEN'] ?? '', GITHUB_REPOSITORY: process.env['GITHUB_REPOSITORY'] ?? '' }
        : cleanEnv();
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

/**
 * The evolution evaluator's hidden feasibility cases (AC-4), fetched from the deployed Brain. No implementing agent can
 * read them: they exist on the runner only for the length of one judged bench run, outside every worktree, and are
 * deleted straight after. Null when they cannot be read — then nothing is verified (a missing check is not a pass).
 */
function fetchHiddenCases(): unknown[] | null {
  const app = /^app = "([^"]+)"/m.exec(readFileSync('fly.toml', 'utf8'))?.[1];
  if (!app || !process.env['FLY_API_TOKEN']) return null;
  const r = sh(process.cwd(), `timeout 300 flyctl ssh console --app "${app}" -C "sh -c 'cd /app && env BRAIN_DATABASE_POOL_SIZE=1 node --import tsx scripts/evolution.ts hidden --suite feasibility --json'" 2>/dev/null`, 330_000, 'fly');
  const start = r.out.indexOf('[');
  const end = r.out.lastIndexOf(']');
  if (start < 0 || end < start) return null;
  try {
    const parsed = JSON.parse(r.out.slice(start, end + 1)) as unknown;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Runs the hidden cases in dir: each hidden case's pass, keyed by its own id (without the bench's `hidden:` prefix). */
function runHidden(dir: string, cases: unknown[]): Map<string, boolean> {
  const stamp = `${process.pid}-${Date.now()}`;
  const casesFile = join(tmpdir(), `watch-hidden-${stamp}.json`);
  const out = join(tmpdir(), `watch-hidden-out-${stamp}.json`);
  const pass = new Map<string, boolean>();
  try {
    writeFileSync(casesFile, JSON.stringify(cases), { mode: 0o600 });
    sh(dir, `npx tsx scripts/bench.ts --suite feasibility --cases ${casesFile} --out ${out} >/dev/null 2>&1`);
    if (existsSync(out)) {
      for (const c of (JSON.parse(readFileSync(out, 'utf8')) as { cases: { id: string; pass: boolean }[] }).cases) {
        if (c.id.startsWith('hidden:')) pass.set(c.id.slice('hidden:'.length), c.pass);
      }
    }
  } finally {
    rmSync(casesFile, { force: true });
    rmSync(out, { force: true });
  }
  return pass;
}

/**
 * The hidden check's verdict on a delivered branch (AC-4): a fix fitted to the public examples fails it. Every hidden
 * case of the target's class must pass, and no hidden case production passes may fail. Only ids and counts leave this
 * function, never a case's content. No hidden case of the class at all is reported, not treated as a failure.
 */
export function hiddenVerdict(cases: { id: string; class: string }[], production: Map<string, boolean>, branch: Map<string, boolean>, targetClass: string): { ok: boolean; failing: string[]; checked: number } {
  const failing: string[] = [];
  for (const c of cases) {
    const now = branch.get(c.id) === true;
    if (c.class === targetClass && !now) failing.push(`hidden ${c.id} (class ${c.class}) fails`);
    else if (c.class !== targetClass && production.get(c.id) === true && !now) failing.push(`hidden ${c.id} regressed`);
  }
  return { ok: failing.length === 0, failing, checked: cases.length };
}

/** The record a watch case carries into engineering (release 02, §7–§8), its prediction from the route's measured capability. */
export function watchRecord(f: BenchFailure, problem: string, lane: string, method: string, model: string, now: Date): AssignmentRecord {
  const cap = ROUTE_CAPABILITY.WATCH;
  return {
    id: `asg-watch-${f.id}-${lane}-${method}`,
    system: 'Planning glass ball',
    route: 'WATCH',
    governingObjective: 'Plans and pathways must not treat a hypothetical answer to a constraint as available (feasibility benchmark, planning-system releases).',
    problem,
    evidence: `scripts/bench.ts --suite feasibility on production: ${f.id} fails — ${f.observed}`.slice(0, 800),
    intendedOutcome: `Feasibility case ${f.id} passes on production, no other case regresses, and the fix generalizes to the hidden cases of class ${f.cls}.`,
    demonstratedCapabilities: cap.demonstrated,
    unprovenCapabilities: cap.unproven,
    approach: `Server-side engineering on an isolated worktree (lane ${lane}, model ${model}, method ${method}); the engineer is given the outcome, not the diagnosis.`,
    responsible: `engineering watch (${lane} lane)`,
    dependencies: ['the GPU pod or free route answers', 'the release lane, for the branch to reach production'],
    estimatedMinutes: cap.medianMinutes,
    estimatedResources: `one runner, up to 3 attempts x 45 turns on the ${lane} lane`,
    acceptance: 'The case passes; no baseline-passing case fails; transitive covering tests and tsc pass; every hidden case of its class passes (AC-3..AC-6).',
    verificationMethod: "The next tick re-judges the pushed branch under the current acceptance, including the evolution evaluator's hidden cases.",
    progress: 'SELECTED by the watch',
    blockers: [],
    results: [],
    discovery: { independent: false, knownAs: `feasibility:${f.id}` },
    prediction: {
      expectsToSolve: cap.expects,
      basis: cap.basis,
      difficulty: 'HIGH',
      durationMinutes: cap.medianMinutes,
      resources: `one runner on the ${lane} lane`,
      dependencies: ['the lane answers'],
      uncertainties: ['whether a fix generalizes beyond the public examples', ...cap.unproven.slice(0, 1)],
      madeAt: now.toISOString(),
    },
  };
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

function judge(dir: string, target: string, baseline: Map<string, boolean>, full = true): Verification {
  const now = runBench(dir).pass;
  const targetOk = now.get(target) === true;
  const benchRegressions = [...baseline].filter(([id, ok]) => ok && now.get(id) !== true).map(([id]) => `bench ${id}`);
  // Through the module graph (AC-5): the first merged watch fix broke a planner world test that reaches the changed
  // file only transitively, and direct importers alone did not run it.
  // Full (a delivered branch's verdict): through the module graph. An attempt inside the engineering loop runs the
  // direct importers only — the transitive set made one attempt take tens of minutes, and a tick of two cases ran past
  // its 120-minute limit (46946329226); the branch is re-judged in full before it can count as verified.
  const list = sh(dir, `node scripts/test-impacted.mjs --list${full ? ' --transitive' : ''} 2>/dev/null`).out;
  const tests = [...new Set(list.split('\n').map((l) => l.trim()).filter((l) => /^tests\/\S+\.test\.tsx?$/.test(l)))];
  let vitestOk = true;
  let vitestLine = '';
  if (tests.length) {
    const v = sh(dir, `npx vitest run ${tests.join(' ')} 2>&1; echo "VITEST-EXIT $?"`);
    vitestLine = (/Test Files.*$/m.exec(v.out) ?? [''])[0].trim();
    vitestOk = /VITEST-EXIT 0\s*$/.test(v.out.trim());
  }
  // The repository typechecks (AC-3): the first delivered fix passed the benchmark and its tests and broke tsc.
  const tsc = sh(dir, 'npx tsc --noEmit 2>&1 | tail -8; echo "TSC-EXIT ${PIPESTATUS[0]}"');
  const tscOk = /TSC-EXIT 0\s*$/.test(tsc.out.trim());
  if (!tscOk) vitestOk = false;
  if (!tscOk) vitestLine = `typecheck fails: ${tsc.out.split('\n').filter((l) => /error TS/.test(l)).slice(0, 2).join(' | ').slice(0, 400)}`;
  const changed = sh(dir, 'git diff --name-only HEAD; git ls-files --others --exclude-standard').out.split('\n').filter((p) => p && p !== 'node_modules');
  // A judgement that ran no covering test is not a pass: a change with source files and no selected test is unverified.
  const committed = sh(dir, `git diff --name-only $(git merge-base origin/production HEAD 2>/dev/null || echo HEAD) HEAD`).out.split('\n').filter((p) => /^(server|scripts|bench)\//.test(p));
  if (tests.length === 0 && (committed.length > 0 || changed.some((p) => /^(server|scripts)\//.test(p)))) {
    vitestOk = false;
    vitestLine = 'no covering test was selected for the changed files: the change was not tested';
  }
  const testsChanged = changed.filter((p) => p.startsWith('bench/'));
  const acceptance: TestRun = { passed: targetOk ? 1 : 0, failed: targetOk ? 0 : 1, failing: targetOk ? [] : [`bench ${target}`], passing: targetOk ? [`bench ${target}`] : [], output: '', timedOut: false };
  const regressions = [...benchRegressions, ...(vitestOk ? [] : [vitestLine.startsWith('typecheck') ? vitestLine : `covering tests: ${vitestLine || 'did not pass'}`])];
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

/** The latest completed run of each gate on the canonical branch: which pass, which fail, at which commit. */
export async function readCi(repo: string, token: string, gates = ['Postgres suite', 'Deploy', 'Production guard'], fetchImpl: typeof fetch = fetch): Promise<{ read: boolean; gates: { name: string; conclusion: string | null; sha: string | null; url: string | null }[]; failing: string[] }> {
  if (!repo || !token) return { read: false, gates: [], failing: [] };
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/actions/runs?branch=production&status=completed&per_page=100`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json()) as { workflow_runs?: { name: string; conclusion: string | null; head_sha: string; html_url: string }[] };
    const runs = body.workflow_runs ?? [];
    const out = gates.map((name) => {
      const r = runs.find((x) => x.name === name);
      return { name, conclusion: r?.conclusion ?? null, sha: r?.head_sha?.slice(0, 12) ?? null, url: r?.html_url ?? null };
    });
    return { read: res.ok, gates: out, failing: out.filter((g) => g.conclusion === 'failure').map((g) => `${g.name} @ ${g.sha}`) };
  } catch {
    return { read: false, gates: [], failing: [] };
  }
}

/** Commissions the handoff on the deployed Brain (scripts/engineering-delegate.sh) over the operator terminal. */
export function delegate(handoff: unknown, mode: 'commission' | 'status' = 'commission'): Record<string, unknown> | null {
  const app = /^app = "([^"]+)"/m.exec(readFileSync('fly.toml', 'utf8'))?.[1];
  if (!app || !process.env['FLY_API_TOKEN']) return { refused: 'no Fly app or FLY_API_TOKEN on this runner' };
  const b64 = Buffer.from(JSON.stringify(handoff)).toString('base64');
  const r = sh(process.cwd(), `timeout 600 flyctl ssh console --app "${app}" -C "sh -c 'echo ${b64} | sh /app/scripts/engineering-delegate.sh${mode === 'status' ? ' --status' : ''}'" 2>&1`, 660_000, 'fly');
  const m = /DELEGATE-RESULT (\{.*\})/.exec(r.out);
  if (m) {
    try {
      return JSON.parse(m[1]!) as Record<string, unknown>;
    } catch {
      /* fall through */
    }
  }
  return { refused: (/DELEGATE-REFUSED (.*)/.exec(r.out)?.[1] ?? r.out.slice(-300)).trim() };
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

/** Delegations already made, case → campaign id, from `engineering-delegated/<case>/<campaign>` tags. */
export function delegatedFromTags(lsRemote: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of lsRemote.split('\n')) {
    const m = /refs\/tags\/engineering-delegated\/([^/\s]+)\/(fcp_[a-z0-9]+)$/.exec(line.trim());
    if (m) out.set(m[1]!, m[2]!);
  }
  return out;
}

/** What the watch hands Factory: the problem, its own engineer's best diagnosis, and the evidence of its attempts. */
export function handoffOf(f: BenchFailure, problem: string, report: { root_cause?: string; root_cause_files?: string[] } | null, attempts: number, runId: string, feedback: string | null) {
  return {
    caseId: f.id,
    title: `Feasibility case ${f.id} fails (${f.cls})`,
    problem: feedback ? `${problem}\n\nA previous change did not meet it: ${feedback}` : problem,
    evidence: `Engineering watch run ${runId}: bench/feasibility case ${f.id} observed "${f.observed}". The server-side engineer tried it ${attempts} time(s) on a production worktree without meeting the acceptance.`,
    cause: report?.root_cause?.trim() || null,
    ownerPaths: (report?.root_cause_files ?? []).filter((p) => /^(server|scripts)\//.test(p)).slice(0, 6),
    acceptance: `npx tsx scripts/bench.ts --suite feasibility: case ${f.id} passes and no case that passes on production fails; the tests covering the changed files pass. The benchmark and its cases are not changed.`,
    attempts,
    runId,
  };
}

/** Failing cases in the order to work them: classes with more failing cases first, then the suite's order. */
export function prioritize(failures: BenchFailure[]): BenchFailure[] {
  const count = new Map<string, number>();
  for (const f of failures) count.set(f.cls, (count.get(f.cls) ?? 0) + 1);
  return failures.map((f, i) => ({ f, i })).sort((a, b) => (count.get(b.f.cls)! - count.get(a.f.cls)!) || a.i - b.i).map((x) => x.f);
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
  const lanes = (arg('lanes') ?? 'gpu,free').split(',').filter((l) => l === 'gpu' || l === 'free');
  const concurrent = Math.max(1, Math.min(3, Number(arg('concurrent') ?? 2)));
  const methods = (arg('methods') ?? 'A,B').split(',').filter((m): m is 'A' | 'B' => m === 'A' || m === 'B');
  const ref = arg('ref') ?? 'origin/production';
  const checkout = process.cwd();
  const tickStarted = Date.now();
  const tried = triedFromTags(sh(checkout, 'git ls-remote --tags "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" "engineering-tried/*"', 120_000, true).out);

  // 1. DISCOVER on the production code itself.
  const probe = prepareWorktree(checkout, ref, 'discover');
  const { pass: baseline, observed } = runBench(probe);
  const failures = await loadFailures(probe, observed);
  sh(checkout, `git worktree remove --force ${probe}`);
  // The hidden cases and production's reading of them, fetched once per tick and only when a branch reaches them.
  let rawHidden: unknown[] | null = null;
  let hidden: { cases: { id: string; class: string }[]; production: Map<string, boolean> } | null | undefined;
  const hiddenJudge = (dir: string, targetClass: string): { ok: boolean; failing: string[] } => {
    if (hidden === undefined) {
      const raw = fetchHiddenCases();
      if (!raw) hidden = null;
      else {
        const prod = prepareWorktree(checkout, ref, 'hidden-baseline');
        hidden = { cases: raw.map((c) => ({ id: String((c as { id?: unknown }).id), class: String((c as { class?: unknown }).class) })), production: runHidden(prod, raw) };
        sh(checkout, `git worktree remove --force ${prod}`);
        rawHidden = raw;
      }
    }
    if (!hidden || !rawHidden) return { ok: false, failing: ['hidden cases could not be read: not verified'] };
    const r = hiddenVerdict(hidden.cases, hidden.production, runHidden(dir, rawHidden), targetClass);
    console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'HIDDEN_CHECK', checked: r.checked, ok: r.ok, failing: r.failing })}`);
    return r;
  };
  const remote = '"https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY"';
  const branches = sh(checkout, `git ls-remote --heads ${remote} "engineering/watch-*"`, 120_000, true).out.split('\n').map((l) => /refs\/heads\/(engineering\/watch-(.+)-(\d+))$/.exec(l.trim())).filter(Boolean) as RegExpExecArray[];
  const verdictTags = sh(checkout, `git ls-remote --tags ${remote} "engineering-verified/*" "engineering-rejected/*"`, 120_000, true).out;
  const delivered = new Set<string>();
  const rejectedFeedback = new Map<string, string>();
  const rejectedRun = new Map<string, string>();
  // A delivered branch is judged again by the current acceptance until it is verified or rejected: a branch is a claim, not a result.
  for (const [, branch, caseId, runId] of branches) {
    if (verdictTags.includes(`engineering-rejected/${caseId}/${runId}`)) {
      rejectedRun.set(caseId!, runId!);
      rejectedFeedback.set(caseId!, `${branch} was rejected by the acceptance`);
      continue;
    }
    // A verified branch whose case still fails on production was reverted or never merged: it is judged again under
    // the current acceptance rather than counted as delivered for ever (AC-5).
    if (verdictTags.includes(`engineering-verified/${caseId}/${runId}`) && baseline.get(caseId!) === true) {
      delivered.add(caseId!);
      continue;
    }
    if (verdictTags.includes(`engineering-verified/${caseId}/${runId}`) && verdictTags.includes(`engineering-rejected/${caseId}/${runId}`)) continue;
    sh(checkout, `git fetch -q ${remote} "${branch}:refs/remotes/watch/${runId}"`, 300_000, true);
    // Already in production's history while its case fails there: it was merged and reverted. Its change set against
    // production is empty, so a re-judge would select no test and read as verified (capability-07, tick 46946329226).
    if (sh(checkout, `git merge-base --is-ancestor refs/remotes/watch/${runId} ${ref} && echo MERGED`).out.includes('MERGED')) {
      sh(checkout, `git push -q ${remote} refs/remotes/watch/${runId}:refs/tags/engineering-rejected/${caseId}/${runId} 2>&1`, 120_000, true);
      const why = 'it was merged into production and reverted; the case fails on production again';
      console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'DELIVERED_REJECTED', case: caseId, branch, failing: [why] })}`);
      rejectedFeedback.set(caseId!, `${branch}: ${why} (a change that passes the case can still break the planner's world tests)`);
      rejectedRun.set(caseId!, runId!);
      continue;
    }
    const wt = prepareWorktree(checkout, `refs/remotes/watch/${runId}`, `rejudge-${caseId}`);
    const v = judge(wt, caseId!, baseline);
    // The public acceptance is necessary, not sufficient: the evaluator's hidden cases decide verified (AC-4).
    if (v.outcomeAchieved) {
      const h = hiddenJudge(wt, failures.find((f) => f.id === caseId)?.cls ?? '');
      if (!h.ok) {
        v.outcomeAchieved = false;
        v.regressions.push(...h.failing);
      }
    }
    sh(checkout, `git worktree remove --force ${wt}`);
    const verdict = v.outcomeAchieved ? 'verified' : 'rejected';
    sh(checkout, `git push -q ${remote} refs/remotes/watch/${runId}:refs/tags/engineering-${verdict}/${caseId}/${runId} 2>&1`, 120_000, true);
    console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: v.outcomeAchieved ? 'DELIVERED_VERIFIED' : 'DELIVERED_REJECTED', case: caseId, branch, failing: [...v.acceptance.failing, ...v.regressions] })}`);
    if (v.outcomeAchieved) delivered.add(caseId!);
    else {
      rejectedFeedback.set(caseId!, `${branch} made the case pass but ${[...v.acceptance.failing, ...v.regressions].join('; ')}`);
      rejectedRun.set(caseId!, runId!);
    }
  }
  console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'DISCOVER', ref, benchPassed: [...baseline.values()].filter(Boolean).length, benchTotal: baseline.size, failing: failures.map((f) => f.id), delivered: [...delivered] })}`);

  // 1a. CI: the canonical branch's own verdicts, read from the forge — a failing gate is a discrepancy like a failing case.
  const ci = await readCi(process.env['GITHUB_REPOSITORY'] ?? '', process.env['GITHUB_TOKEN'] ?? '');
  console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'CI', ...ci })}`);

  // 1b. FOLLOW UP what was delegated: judge the Factory branch itself, never its report.
  const delegated = delegatedFromTags(sh(checkout, 'git ls-remote --tags "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" "engineering-delegated/*"', 120_000, true).out);
  for (const [caseId, campaign] of delegated) {
    if (delivered.has(caseId)) continue;
    const branch = `factory/campaign/${campaign}`;
    const has = sh(checkout, `git ls-remote --heads "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" "${branch}"`, 120_000, true).out.trim();
    if (!has) {
      console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'DELEGATED_WAITING', case: caseId, campaign, reason: 'Factory has not pushed a branch yet' })}`);
      continue;
    }
    sh(checkout, `git fetch -q "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" "${branch}:refs/remotes/factory/${campaign}"`, 300_000, true);
    const wt = prepareWorktree(checkout, `refs/remotes/factory/${campaign}`, `judge-${caseId}`);
    const v = judge(wt, caseId, baseline);
    const failure = failures.find((f) => f.id === caseId);
    if (v.outcomeAchieved) {
      const h = hiddenJudge(wt, failure?.cls ?? '');
      if (!h.ok) {
        v.outcomeAchieved = false;
        v.regressions.push(...h.failing);
      }
    }
    sh(checkout, `git worktree remove --force ${wt}`);
    console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: v.outcomeAchieved ? 'DELEGATED_VERIFIED' : 'DELEGATED_REJECTED', case: caseId, campaign, branch, failing: [...v.acceptance.failing, ...v.regressions] })}`);
    const tag = v.outcomeAchieved ? `engineering-verified/${caseId}/${campaign}` : null;
    if (tag) sh(checkout, `git push -q "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" refs/remotes/factory/${campaign}:refs/tags/${tag} 2>&1`, 120_000, true);
    else if (failure) {
      // The follow-up assignment: the same defect reaches the same campaign, now carrying what the server observed.
      const result = delegate(handoffOf(failure, problemOf(failure), null, 2, process.env['GITHUB_RUN_ID'] ?? 'local', `${branch} leaves ${[...v.acceptance.failing, ...v.regressions].join('; ')}`));
      console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'DELEGATED_FOLLOW_UP', case: caseId, campaign, result })}`);
    }
  }

  // 2. SELECT the first case nobody delivered, with a lane and method not already tried on it.
  for (const caseId of delegated.keys()) delivered.add(caseId);
  // After a rejection the case starts a new round of approaches, remembered under `<case>~<rejected run>` so the round
  // advances through lanes and methods instead of repeating its first one every tick.
  const roundKey = (id: string) => (rejectedRun.has(id) ? `${id}~${rejectedRun.get(id)}` : id);
  // Prioritize: a class with several failing cases first (one cause may clear them all), then the suite's order.
  const ranked = prioritize(failures);
  const pick = choose(ranked.map((f) => ({ ...f, id: roundKey(f.id) })), new Set([...delivered].map(roundKey)), tried, lanes, methods);
  if (pick) pick.failure = failures.find((f) => roundKey(f.id) === pick.failure.id)!;
  if (!pick) {
    const reason = failures.length ? 'every failing case is delivered or was tried with every lane and method: each needs a stronger resource (delegation) or a person' : 'the benchmark has no failing case';
    console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'IDLE', reason })}`);
    report('WAITING', reason, baseline);
    return;
  }
  // Independent cases are engineered concurrently (one worktree each); the rest wait for the next tick.
  const picks = [pick];
  for (let i = 1; i < concurrent; i += 1) {
    const taken = new Set(picks.map((p) => p.failure.id));
    const more = choose(ranked.filter((f) => !taken.has(f.id)).map((f) => ({ ...f, id: roundKey(f.id) })), new Set([...delivered].map(roundKey)), tried, lanes, methods);
    if (!more) break;
    more.failure = failures.find((f) => roundKey(f.id) === more.failure.id)!;
    // A second case goes to the other lane where it can, so the two do not queue on one model.
    if (lanes.length > 1 && more.lane === picks[0]!.lane) {
      const other = lanes.find((l) => l !== picks[0]!.lane && !tried.has(`${roundKey(more.failure.id)}:${l}:${more.method}`));
      if (other) more.lane = other;
    }
    picks.push(more);
  }
  // The tick reports before its job ends: engineering still running at the budget is recorded as such and the tick
  // moves on to PROGRESS and REPORTED (a tick that ran past its limit reported nothing, 46946329226).
  const budgetMs = Math.max(10, Number(arg('budget-minutes') ?? 140)) * 60_000 - (Date.now() - tickStarted);
  const outcomes = await Promise.all(
    picks.map((p) =>
      Promise.race([
        engineerOne(p.failure, p.lane, p.method),
        new Promise<{ caseId: string; lane: string; method: string; corrected: boolean; branch: string | null }>((resolve) =>
          setTimeout(() => {
            console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'BUDGET', case: p.failure.id, lane: p.lane, method: p.method, note: 'still engineering at the tick budget; recorded as not corrected this tick' })}`);
            resolve({ caseId: p.failure.id, lane: p.lane, method: p.method, corrected: false, branch: null });
          }, Math.max(60_000, budgetMs)).unref(),
        ),
      ]),
    ),
  );
  // An accurate account of overall progress: every failing case and where it stands.
  const state = failures.map((f) => {
    const done = outcomes.find((o) => o.caseId === f.id);
    const triedHere = [...tried].filter((t) => t.startsWith(`${roundKey(f.id)}:`)).map((t) => t.split(':').slice(1).join('/'));
    return { case: f.id, cls: f.cls, state: done ? (done.corrected ? 'DELIVERED_THIS_TICK' : 'FAILED_THIS_TICK') : delivered.has(f.id) ? (delegated.has(f.id) ? 'DELEGATED' : 'DELIVERED') : rejectedRun.has(f.id) ? 'REJECTED_REWORK' : triedHere.length ? 'TRIED' : 'NOT_STARTED', tried: triedHere };
  });
  console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'PROGRESS', benchPassed: [...baseline.values()].filter(Boolean).length, benchTotal: baseline.size, cases: state })}`);
  report('RUNNING', outcomes.map((o) => `${o.caseId} (${o.lane}/${o.method}): ${o.corrected ? `corrected, branch ${o.branch}` : 'not corrected'}`).join('; ') + `. Open: ${state.filter((x) => !x.state.startsWith('DELIVERED')).length} of ${state.length} failing cases.`, baseline);

  async function engineerOne(next: BenchFailure, lane: string, method: 'A' | 'B'): Promise<{ caseId: string; lane: string; method: string; corrected: boolean; branch: string | null }> {
    // Found the way Brain finds its pod, proven on /v1/models before any work; a lane that does not answer is skipped
    // this tick and not recorded as a tried method (the method was never tried).
    const resolved = await resolveLane(lane);
    const endpoint = resolved.endpoint;
    console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'LANE', case: next.id, ...laneFields(resolved), url: endpoint.url, ok: resolved.ok, reason: resolved.reason, notes: resolved.notes })}`);
    if (!resolved.ok) return { caseId: next.id, lane, method, corrected: false, branch: null };
    const guard = guardLane(resolved, { callDeadlineMs: 300_000, breakerAfter: 4 });
    const earlier = rejectedFeedback.get(next.id);
    const problem = earlier ? `${problemOf(next)} An earlier change was rejected: ${earlier}. Fix that as well.` : problemOf(next);
    console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'SELECT', case: next.id, lane, method, problem })}`);

    // The record is the gate (release 02, §7): no record, no engineering. The prediction is written now and kept.
    const record = watchRecord(next, problem, lane, method, endpoint.model, new Date());
    const gate = admit(record, 'DISPATCH');
    if (!gate.ok) {
      console.log(`ENGINEERING-ASSIGNMENT ${JSON.stringify({ ...record, progress: 'REFUSED AT DISPATCH: record incomplete', blockers: gate.refused })}`);
      return { caseId: next.id, lane, method, corrected: false, branch: null };
    }
    const engineeringStarted = Date.now();

    // 3-4. ENGINEER and VERIFY on a fresh worktree.
    const dir = prepareWorktree(checkout, ref, next.id);
    const pseudo: EngineeringCase = { id: next.id, group: 'brain', category: `WATCH:${next.cls}`, outcome: problem, truth: { files: [], keywords: [] }, workspace: {}, hidden: '' };
    const run = await runAgent(pseudo, dir, guard.chat, {
      maxAttempts: 3,
      maxTurnsPerAttempt: 45,
      largeRepo: true,
      method,
      judge: (w) => judge(w, next.id, baseline, false),
      repositoryNote:
        'The repository is Brain itself: a large TypeScript (ESM, tsx) codebase — server/ (services, domain), tests/ (vitest), scripts/, bench/. The benchmark case lives in bench/feasibility/cases.ts and its judge in bench/feasibility/judge.ts; the behaviour lives in server/. Run one case with npx tsx scripts/bench.ts --suite feasibility --only <id>; run only the test files that cover your change, and the repository must typecheck (npx tsc --noEmit).',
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
      const tag = `engineering-tried/${roundKey(next.id)}/${lane}-${method}`;
      const t = sh(checkout, `git push -q "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" ${ref.replace(/^origin\//, 'refs/remotes/origin/')}:refs/tags/${tag} 2>&1`, 120_000, true);
      delivery = { ...delivery, triedTag: tag, tagPushed: t.status === 0 };
    }
    // The server's own engineer failed it with two different approaches: hand it to a stronger resource with what was learned.
    const triesNow = [...tried].filter((t) => t.startsWith(`${roundKey(next.id)}:`)).length + 1;
    if (!run.corrected && triesNow >= 2 && process.env['FLY_API_TOKEN']) {
      const reported = [...run.attempts].reverse().find((a) => a.report)?.report ?? null;
      // Where the engineer reported no cause, the files it actually changed still say where it looked.
      const touched = [...new Set(run.attempts.flatMap((a) => a.verification.sourceChanged))];
      const report = { root_cause: reported?.root_cause ?? '', root_cause_files: reported?.root_cause_files?.length ? reported.root_cause_files : touched };
      const result = delegate(handoffOf(next, problem, report, triesNow * 3, process.env['GITHUB_RUN_ID'] ?? 'local', null));
      delivery = { ...delivery, delegated: result };
      const campaign = typeof result?.['campaignId'] === 'string' ? (result['campaignId'] as string) : null;
      if (campaign && process.env['GITHUB_TOKEN']) {
        sh(checkout, `git push -q "https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPOSITORY" ${ref.replace(/^origin\//, 'refs/remotes/origin/')}:refs/tags/engineering-delegated/${next.id}/${campaign} 2>&1`, 120_000, true);
      }
    }
    console.log(`ENGINEERING-RESULT ${JSON.stringify({ lane, model: endpoint.model, method, group: 'watch', category: pseudo.category, ...run, delivery })}`);
    // The actual result beside the prediction: delivered is not verified — the next tick's independent re-judge decides.
    const settled = settle(record, {
      outcome: run.corrected ? 'DELIVERED_UNVERIFIED' : 'FAILED',
      durationMinutes: Math.round((Date.now() - engineeringStarted) / 60_000),
      evidence: run.corrected ? `branch ${String(delivery['branch'] ?? '(not pushed)')}; verified only by the next tick's re-judge and hidden check` : `not corrected in ${run.attempts.length} attempt(s)`,
      at: new Date().toISOString(),
    });
    console.log(`ENGINEERING-ASSIGNMENT ${JSON.stringify({ ...settled, progress: run.corrected ? 'DELIVERED, awaiting independent verification' : 'FAILED; the next tick changes lane or method' })}`);
    console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: run.corrected ? 'DELIVERED' : 'FAILED', case: next.id, lane, method, delivery, next: run.corrected ? 'next failing case' : 'next tick tries another lane or method on it' })}`);
    sh(checkout, `git worktree remove --force ${dir}`);

    return { caseId: next.id, lane, method, corrected: run.corrected, branch: typeof delivery['branch'] === 'string' ? (delivery['branch'] as string) : null };
  }
}

/** One status per tick into the coordinator's owner report (§130): what the watch found, did, and what is next. */
export function statusEvent(status: 'RUNNING' | 'WAITING' | 'BLOCKED', summary: string, benchPassed: number, benchTotal: number, runId: string, now = new Date()) {
  return {
    schema: 'coordination.status/v1',
    eventId: `engineering-watch-${runId}`,
    objective: null,
    objectiveClass: 'SUPPORT_INFRASTRUCTURE',
    subject: { kind: 'SYSTEM', ref: 'engineering-watch' },
    producer: 'IMPROVEMENT',
    observedAt: now.toISOString(),
    sequence: Math.floor(now.getTime() / 1000),
    status,
    evidence: [{ kind: 'WORKFLOW_RUN', ref: `engineering-watch ${runId}` }],
    finding: null,
    responsibleOwner: 'IMPROVEMENT',
    nextAction: `Feasibility benchmark ${benchPassed}/${benchTotal}. ${summary}`.slice(0, 900),
    dependencies: [],
    resolutionCondition: 'Every feasibility case passes on production through reviewed, merged fixes.',
  };
}

function report(status: 'RUNNING' | 'WAITING' | 'BLOCKED', summary: string, baseline: Map<string, boolean>): void {
  if (!process.env['FLY_API_TOKEN']) return;
  const r = delegate(statusEvent(status, summary, [...baseline.values()].filter(Boolean).length, baseline.size, process.env['GITHUB_RUN_ID'] ?? 'local'), 'status');
  console.log(`ENGINEERING-WATCH ${JSON.stringify({ phase: 'REPORTED', result: r })}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // Exit once reported: engineering left running at the budget must not hold the job open.
  main().then(
    () => process.exit(0),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
