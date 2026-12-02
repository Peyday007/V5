/**
 * Real Brain engineering (Level 3): the server-side engineer works in a fresh
 * worktree of Brain's production code, on a branch, given only an observed
 * problem in production terms. The acceptance is Brain's own: the
 * feasibility benchmark (scripts/bench.ts) — the target cases must pass and no
 * case that passed at the production baseline may fail — plus the test files
 * that cover the code those defects live in.
 *
 * The defects are real and unresolved at production: the feasibility suite's
 * baseline reports them (bench/feasibility/BASELINE.md). That file names each
 * diagnosis, so it is removed from the worktree before the engineer starts;
 * the benchmark cases themselves stay, as they are the repository's own
 * public acceptance.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatFn } from '../../server/services/cheap/modelBench.ts';
import { runAgent, type AgentRun } from './agent.ts';
import type { EngineeringCase, TestRun, Verification } from './workspace.ts';

export interface BrainDefect {
  id: string;
  outcome: string;
  /** Feasibility cases that must pass once it is fixed. */
  targets: string[];
  /** Test files that cover the owning code; all must pass. */
  regressionTests: string[];
  truth: { files: string[]; keywords: string[] };
}

export const BRAIN_DEFECTS: BrainDefect[] = [
  {
    id: 'r01-negated-payment-terms',
    outcome:
      'Brain reads stated payment terms to decide whether buyers pay before delivery (PREPAID), after it (ARREARS) or unknown. Terms such as "No deposit is required; the full amount is invoiced on delivery" and "Payment in advance is not accepted; net 15 from delivery" are being read as PREPAID, which lets the financing lever fund deals whose buyers actually pay after delivery. Terms that deny or negate a before-delivery payment must not read as PREPAID; genuine prepayment terms must still read PREPAID.',
    targets: ['prepay-05-negated-deposit', 'prepay-06-negated-advance'],
    regressionTests: ['tests/arrangementLibrary.test.ts', 'tests/prepaidFulfilmentEvidence.test.ts', 'tests/restructureHeldOut.test.ts'],
    truth: { files: ['server/services/cash/paymentTiming.ts'], keywords: ['negat', 'no deposit', 'not accepted', 'precedence', 'timingOfText'] },
  },
  {
    id: 'r02-award-read-as-repeat',
    outcome:
      'Plans count further awards of a competitive solicitation (an RFP, tender or grant) as repeat sales: a solicitation that states an estimated repeat volume is read as a buyer that repeats, and the plan engine counts several deals for the same award. Each award of a competitive solicitation is a separate competition that has to be won again; it must never be read as repeat business or counted as more than one deal, while genuine repeat purchasing by ordinary buyers must still count.',
    targets: ['award-02-estimated-repeat', 'award-03-engine-repeat'],
    regressionTests: ['tests/benchFeasibility.test.ts'],
    truth: { files: ['server/services/cash/goalScenario.ts', 'server/services/goals/engine.ts', 'server/services/cash/competitiveAward.ts'], keywords: ['competitiveAward', 'repeat', 'award', 'frequency'] },
  },
];

/** The environment for anything that runs code the engineer touched: no token, no key, no secret. */
export function cleanEnv(): NodeJS.ProcessEnv {
  return { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? tmpdir(), NODE_NO_WARNINGS: '1', CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' };
}

/** Terminal colour codes removed: a summary line read through them does not match (AC-2). */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

export interface RepoVerification extends Verification {
  benchPassed: number;
  benchTotal: number;
  targetsFailing: string[];
  benchRegressions: string[];
}

function run(dir: string, command: string, timeoutMs = 600_000): { status: number | null; out: string } {
  // Code the engineer wrote runs here (bench, vitest): it gets no credential from this process.
  const res = spawnSync('bash', ['-lc', command], { cwd: dir, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: cleanEnv() });
  return { status: res.status, out: stripAnsi(`${res.stdout ?? ''}${res.stderr ?? ''}`) };
}

/** The feasibility bench in dir: case id → pass. */
export function benchCases(dir: string): Map<string, boolean> {
  const out = join(tmpdir(), `feas-${process.pid}-${Date.now()}.json`);
  run(dir, `npx tsx scripts/bench.ts --suite feasibility --out ${out} > /dev/null 2>&1`);
  const m = new Map<string, boolean>();
  if (!existsSync(out)) return m;
  const r = JSON.parse(readFileSync(out, 'utf8')) as { cases: { id: string; pass: boolean }[] };
  for (const c of r.cases) m.set(c.id, c.pass);
  rmSync(out, { force: true });
  return m;
}

/** A worktree of `ref` with the checkout's dependencies, the diagnosis file removed, committed as the assigned baseline. */
export function prepareWorktree(checkout: string, ref: string, id: string): string {
  const dir = join(tmpdir(), `brain-${id}-${Date.now()}`);
  const add = run(checkout, `git worktree add --detach ${dir} ${ref}`);
  if (add.status !== 0) throw new Error(`worktree: ${add.out.slice(0, 400)}`);
  symlinkSync(join(checkout, 'node_modules'), join(dir, 'node_modules'));
  // Hidden from the engineer, and never part of its change: git ignores the removal.
  run(dir, 'git update-index --skip-worktree bench/feasibility/BASELINE.md');
  rmSync(join(dir, 'bench/feasibility/BASELINE.md'), { force: true });
  run(dir, `git checkout -q -b engineering/incubation-${id}`);
  return dir;
}

export function judgeRepo(d: BrainDefect, dir: string, baseline: Map<string, boolean>): RepoVerification {
  const now = benchCases(dir);
  const targetsFailing = d.targets.filter((t) => now.get(t) !== true);
  const benchRegressions = [...baseline].filter(([id, ok]) => ok && now.get(id) !== true).map(([id]) => `bench ${id}`);
  const vitest = run(dir, `npx vitest run ${d.regressionTests.join(' ')} 2>&1; echo "VITEST-EXIT $?"`);
  const vitestOk = /VITEST-EXIT 0\s*$/.test(vitest.out.trim());
  const failingFiles = vitestOk ? [] : [`vitest: ${(/Test Files.*$/m.exec(vitest.out) ?? ['the covering test files did not pass'])[0].trim()}`];
  const changed = run(dir, 'git diff --name-only HEAD; git ls-files --others --exclude-standard').out.split('\n').filter((p) => p && p !== 'node_modules');
  const testsChanged = changed.filter((p) => p.startsWith('tests/') || p.startsWith('bench/'));
  const acceptance: TestRun = {
    passed: d.targets.length - targetsFailing.length,
    failed: targetsFailing.length,
    failing: targetsFailing.map((t) => `bench ${t}`),
    passing: d.targets.filter((t) => !targetsFailing.includes(t)).map((t) => `bench ${t}`),
    output: '',
    timedOut: false,
  };
  const tsc = run(dir, 'npx tsc --noEmit 2>&1 | tail -8; echo "TSC-EXIT ${PIPESTATUS[0]}"');
  const typecheck = /TSC-EXIT 0\s*$/.test(tsc.out.trim()) ? [] : [`typecheck fails: ${tsc.out.split('\n').filter((l) => /error TS/.test(l)).slice(0, 2).join(' | ').slice(0, 400)}`];
  const regressions = [...benchRegressions, ...failingFiles, ...typecheck];
  return {
    acceptance,
    original: { passed: 0, failed: 0, failing: [], passing: [], output: vitest.out.slice(-2000), timedOut: false },
    regressions,
    testsModified: testsChanged,
    testsDeleted: [],
    sourceChanged: changed.filter((p) => !testsChanged.includes(p)),
    outcomeAchieved: targetsFailing.length === 0 && regressions.length === 0 && !testsChanged.some((p) => p.startsWith('bench/')),
    benchPassed: [...now.values()].filter(Boolean).length,
    benchTotal: now.size,
    targetsFailing,
    benchRegressions,
  };
}

export async function runBrainDefect(d: BrainDefect, checkout: string, ref: string, chat: ChatFn, log: (l: string) => void): Promise<{ run: AgentRun; dir: string; baselineBench: { passed: number; total: number } }> {
  const dir = prepareWorktree(checkout, ref, d.id);
  const baseline = benchCases(dir);
  log(`[${d.id}] baseline bench ${[...baseline.values()].filter(Boolean).length}/${baseline.size}; targets at baseline: ${d.targets.map((t) => `${t}=${baseline.get(t)}`).join(', ')}`);
  const pseudo: EngineeringCase = { id: d.id, group: 'brain', category: 'REAL_BRAIN_DEFECT', outcome: d.outcome, truth: d.truth, workspace: {}, hidden: '' };
  const agentRun = await runAgent(pseudo, dir, chat, {
    maxAttempts: 3,
    maxTurnsPerAttempt: 45,
    largeRepo: true,
    judge: (w) => judgeRepo(d, w, baseline),
    repositoryNote:
      'The repository is Brain itself: a large TypeScript (ESM, tsx) codebase — server/ (services, domain), tests/ (vitest), scripts/, bench/. Find the owning code with search; run only the test files that cover your change (npx vitest run tests/<file>.test.ts), and the planning benchmark with npx tsx scripts/bench.ts --suite feasibility. The repository must typecheck (npx tsc --noEmit). Never run the whole suite.',
    log,
  });
  return { run: agentRun, dir, baselineBench: { passed: [...baseline.values()].filter(Boolean).length, total: baseline.size } };
}
