/**
 * The goals door on a terminal (`sh scripts/goals.sh <command> …`). The
 * commands, and everything that reads or decides a goal, are in
 * scripts/goalsCli.ts; this file is the entry point, and it stays light.
 *
 * `plan` and `check` read in child processes this process bounds from outside
 * (scripts/boundedChild.ts: #1180, #1209). The parent of those reads only
 * spawns, waits and prints, so it imports nothing of the application and never
 * opens the database: production OOM, 2026-11-21 (21:08:22Z, exit 137 on the
 * 4096 MB machine) had three full Node processes on the box during a release
 * check — the app, this parent with the whole application imported and the
 * database open, and an uncapped child — and the kernel killed the app. Each
 * child now runs under a heap cap (`BRAIN_GOALS_CHILD_HEAP_MB`, 700 MB by
 * default); a child that outgrows it is that goal's `ERROR … (out of memory)`.
 *
 * Every other command, and the children themselves (`BRAIN_PLAN_CHILD`,
 * `BRAIN_CHECK_CHILD`), load scripts/goalsCli.ts and run in this process.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { GoalsReadClaim, GoalsReadIdentity } from '../server/repos/goalsReadAdmission.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../server/domain/systemCommercialScope.ts';
import { AFTER_VERDICT_GRACE_MS, failureReason, goalsChildHeapMb, MACHINE_MEMORY_GUARD, runBoundedChild, VERDICT_LINE, type MemoryGuard } from './boundedChild.ts';

/**
 * `goals plan` inside goals.yml's 30-minute step: the read, and the listing
 * after it, are killed at this bound. 20 minutes, not 26: run 44960240885
 * (2026-11-21) left a 26-minute bound four minutes of a step that also opens
 * the SSH session, and goals.yml bounds that session on the runner at 27.
 */
export const PLAN_TOTAL_MS = 20 * 60_000;
/** One goal's plan read inside the release check, and the whole check, kept inside goals.yml's 30-minute step. */
const CHECK_PER_GOAL_MS = 6 * 60_000;
const CHECK_TOTAL_MS = 26 * 60_000;
// The detached Goals workflow polls for 27 minutes. Include listing and leave
// time for child teardown and a final log poll to collect the checkpoint.
const CHECK_CONTINUATION_MS = 24 * 60_000;
/** Listing the active targeted goals is one query. */
const LIST_MS = 3 * 60_000;

interface CheckContinuation {
  revision: string;
  resume?: string;
  now?: () => number;
}
interface CheckCheckpoint {
  revision: string;
  ids: string[];
  results: ('OK' | 'FAILED')[];
}

function checkContinuation(env: NodeJS.ProcessEnv): CheckContinuation | undefined {
  const expected = env['GOALS_INTEGRITY_REVISION'];
  if (!expected) return undefined;
  const resume = env['GOALS_INTEGRITY_RESUME'];
  return {
    revision: expected === env['BRAIN_REVISION'] ? expected : '',
    resume: resume === undefined ? undefined : Buffer.from(resume, 'base64').toString('utf8'),
  };
}

function readCheckpoint(raw: string, revision: string): CheckCheckpoint | null {
  if (raw.length > 24_000) return null;
  try {
    const value = JSON.parse(raw) as CheckCheckpoint | null;
    if (!value || value.revision !== revision || !Array.isArray(value.ids) || !Array.isArray(value.results) ||
        value.ids.length <= value.results.length || new Set(value.ids).size !== value.ids.length ||
        !value.ids.every((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)) ||
        !value.results.every((result) => result === 'OK' || result === 'FAILED')) return null;
    return value;
  } catch {
    return null;
  }
}

/** How the reads are spawned: this script again, under the parent's node flags, with a capped heap. Replaceable in tests. */
export interface ReadChildren {
  script: string;
  execArgv: string[];
  env: NodeJS.ProcessEnv;
  heapMb: number;
  write: (text: string) => void;
  /** Production's guard (`MACHINE_MEMORY_GUARD`); tests leave it out and spawn unguarded. */
  memoryGuard?: MemoryGuard;
}

function spawnedHere(): ReadChildren {
  return {
    script: process.argv[1]!,
    execArgv: process.execArgv,
    env: process.env,
    heapMb: goalsChildHeapMb(),
    write: (text) => void process.stdout.write(text),
    memoryGuard: MACHINE_MEMORY_GUARD,
  };
}

/** A child's own verdict line is the parent's to print, once. */
function passThrough(io: ReadChildren): { write: (text: string) => void; flush: () => void } {
  const maxLineLength = 64 * 1024;
  let partial = '';
  let discarding = false;
  const reserved = (line: string): boolean => VERDICT_LINE.test(line) ||
    line.startsWith('GOALS ADMISSION: ') || line.startsWith('GOALS_INTEGRITY_');
  function emit() {
    if (!discarding && !reserved(partial)) io.write(partial + '\n');
    partial = '';
    discarding = false;
  }
  return {
    write(text) {
      const lines = text.replace(/\r/g, '').split('\n');
      for (const [index, line] of lines.entries()) {
        if (!discarding && partial.length + line.length <= maxLineLength) partial += line;
        else {
          partial = '';
          discarding = true;
        }
        if (index + 1 < lines.length) emit();
      }
    },
    flush() {
      if (partial || discarding) emit();
    },
  };
}

function words(): string[] {
  const out: string[] = [];
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i]!.startsWith('--')) {
      i += 1;
      continue;
    }
    out.push(argv[i]!);
  }
  return out;
}

/** The small standing-yield observation uses the same heap and host-memory
 * guard as full goal checks, but never queues behind their per-goal reads.
 * Reuse the actual inventory implementation in the child; no second query
 * implementation or authority. A partial/nonclean child is not an observation.
 */
export async function standingYield(io: ReadChildren = spawnedHere(), ms = 120_000): Promise<boolean> {
  const run = await runBoundedChild({
    args: [...io.execArgv, io.script, 'inventory', 'standing-yield', '--project', SYSTEM_COMMERCIAL_PROJECT_ID],
    env: { ...io.env, BRAIN_STANDING_YIELD_CHILD: '1' },
    ms,
    heapMb: io.heapMb,
    memoryGuard: io.memoryGuard,
  });
  if (run.verdict !== 'GOALS: OK' || run.exitCode !== 0 || run.signal !== null || run.killed !== null ||
      run.out.trimEnd().split('\n').filter((line) => line.startsWith('GOALS: ')).length !== 1 ||
      !run.out.trimEnd().endsWith('\nGOALS: OK')) {
    io.write(`STANDING-YIELD: FAILED ${failureReason(run, ms, io.heapMb) ?? 'incomplete or unclean inventory read'}\nGOALS: FAILED\n`);
    return false;
  }
  io.write(run.out.trimEnd() + '\n');
  return true;
}

/**
 * `goals plan <goal>`: the read runs in a child (BRAIN_PLAN_CHILD=1). Goal C's
 * read in run 44935606985 (2026-11-21) printed its plan and `GOALS: OK` at
 * 18:29:39 and then never exited; the child's verdict now ends it, and a child
 * with no verdict at the bound, or one that outgrew its heap, is the failure.
 */
export async function planGoal(goalId: string, io: ReadChildren = spawnedHere(), ms: number = PLAN_TOTAL_MS): Promise<boolean> {
  const output = passThrough(io);
  const errors = passThrough(io);
  const run = await runBoundedChild({
    args: [...io.execArgv, io.script, 'plan', goalId],
    env: { ...io.env, BRAIN_PLAN_CHILD: '1' },
    ms,
    heapMb: io.heapMb,
    memoryGuard: io.memoryGuard,
    onStdout: output.write,
    onStderr: errors.write,
  });
  output.flush();
  errors.flush();
  if (run.killed === 'AFTER_VERDICT') io.write(`  exit        the read printed its verdict and did not exit; stopped ${Math.round(AFTER_VERDICT_GRACE_MS / 1000)}s after it\n`);
  const ok = run.verdict !== null && /^GOALS: OK/.test(run.verdict);
  if (!ok) io.write(`  error       ${failureReason(run, ms, io.heapMb) ?? `the plan read ended without a passing verdict (${run.verdict})`}\n`);
  io.write(ok ? 'GOALS: OK\n' : 'GOALS: FAILED\n');
  return ok;
}

/**
 * The release check (`sh /app/scripts/goals.sh check [goalIds…]`): each goal
 * read in its own child, killed at its bound (check 44718014146, 2026-11-20:
 * one read held the event loop for twenty minutes, so no in-process timer
 * could fire). A child that is killed, or that outgrows its heap cap, is that
 * goal's ERROR; the others are still read. With no ids, a child lists every
 * active goal with a cash target, so this process never opens the database.
 */
export async function checkGoals(
  ids: string[], io: ReadChildren = spawnedHere(), continuation: CheckContinuation | undefined = checkContinuation(io.env),
): Promise<boolean> {
  const revision = continuation?.revision;
  const checkpoint = continuation?.resume === undefined ? null : readCheckpoint(continuation.resume, revision!);
  if (continuation && (ids.length || !revision || !/^[a-f0-9]{40}$/.test(revision) ||
      (continuation.resume !== undefined && !checkpoint))) {
    io.write('INTEGRITY - ERROR invalid full-check continuation or serving revision changed\n');
    io.write('GOALS: INTEGRITY INCOMPLETE\n');
    return false;
  }
  const now = continuation?.now ?? Date.now;
  const continuationDeadline = continuation ? now() + CHECK_CONTINUATION_MS : null;
  let goalIds = checkpoint?.ids ?? ids;
  if (!checkpoint && goalIds.length === 0) {
    const errors = passThrough(io);
    const listed = await runBoundedChild({
      args: [...io.execArgv, io.script, 'check'],
      env: { ...io.env, BRAIN_CHECK_CHILD: 'list' },
      ms: LIST_MS,
      heapMb: io.heapMb,
      memoryGuard: io.memoryGuard,
      onStderr: errors.write,
    });
    errors.flush();
    if (listed.verdict === null || !/^GOALS: OK/.test(listed.verdict)) {
      io.write(`INTEGRITY - ERROR the active goals could not be listed: ${failureReason(listed, LIST_MS, io.heapMb) ?? listed.verdict}\n`);
      io.write('GOALS: INTEGRITY FAILED\n');
      return false;
    }
    goalIds = [...listed.out.matchAll(/^GOAL (\S+)$/gm)].map((match) => match[1]!);
  }
  let failed = 0;
  let incompleteGoal: string | undefined;
  const results = checkpoint?.results ?? [];
  const deadline = continuationDeadline ?? now() + CHECK_TOTAL_MS;
  for (const goalId of goalIds.slice(results.length)) {
    const left = deadline - now();
    if (left < 60_000) {
      if (continuation) break;
      failed += 1;
      io.write(`INTEGRITY ${goalId} ERROR not reached: the check's ${Math.round(CHECK_TOTAL_MS / 60000)}-minute budget was spent on the goals before it\n`);
      continue;
    }
    const result = await checkInChild(goalId, Math.min(CHECK_PER_GOAL_MS, left), io, Boolean(continuation));
    if (continuation && result === 'INCOMPLETE') {
      incompleteGoal = goalId;
      break;
    }
    if (result !== 'OK') failed += 1;
    if (continuation) results.push(result === 'OK' ? 'OK' : 'FAILED');
  }
  if (continuation) {
    if (results.length < goalIds.length) {
      for (const goalId of goalIds.slice(results.length)) {
        if (goalId === incompleteGoal) continue;
        io.write(`INTEGRITY ${goalId} INCOMPLETE awaiting a full check\n`);
      }
      io.write(`GOALS_INTEGRITY_CHECKPOINT ${JSON.stringify({ revision, ids: goalIds, results })}\n`);
      io.write('GOALS: INTEGRITY INCOMPLETE\n');
      return false;
    }
    failed = results.filter((result) => result === 'FAILED').length;
    io.write(`GOALS_INTEGRITY_COVERAGE ${JSON.stringify({ revision, ids: goalIds, results })}\n`);
  }
  io.write(failed > 0 ? 'GOALS: INTEGRITY FAILED\n' : 'GOALS: OK\n');
  return failed === 0;
}

/**
 * One goal's release check in a child process: its INTEGRITY lines are passed
 * through, and a child that is killed at `ms`, outgrows its heap cap or exits
 * without a verdict is reported as that goal's ERROR. True when it printed GOALS: OK.
 */
async function checkInChild(goalId: string, ms: number, io: ReadChildren, reportIncomplete: boolean): Promise<'OK' | 'FAILED' | 'INCOMPLETE'> {
  const output = passThrough(io);
  const errors = passThrough(io);
  const run = await runBoundedChild({
    args: [...io.execArgv, io.script, 'check', goalId],
    env: { ...io.env, BRAIN_CHECK_CHILD: '1' },
    ms,
    heapMb: io.heapMb,
    memoryGuard: io.memoryGuard,
    onStdout: output.write,
    onStderr: errors.write,
  });
  output.flush();
  errors.flush();
  const reason = failureReason(run, ms, io.heapMb);
  // A clipped slice timeout or a memory deferral has not exercised the
  // complete per-goal check. Retain it in the pending tail.
  const incomplete = Boolean(run.deferred) || (run.killed === 'TIMEOUT' && ms < CHECK_PER_GOAL_MS);
  if (reason) io.write(`INTEGRITY ${goalId} ${incomplete && reportIncomplete ? 'INCOMPLETE' : 'ERROR'} ${reason}\n`);
  if (run.verdict !== null && /^GOALS: OK/.test(run.verdict)) return 'OK';
  return incomplete ? 'INCOMPLETE' : 'FAILED';
}

interface GoalsAdmission {
  admit: (identity: GoalsReadIdentity) => Promise<GoalsReadClaim | null>;
  settle: (claim: GoalsReadClaim) => Promise<boolean>;
}

/** Release only after checkGoals has joined each spawned child on close. */
export async function checkGoalsWithAdmission(
  identity: GoalsReadIdentity, io: ReadChildren, continuation: CheckContinuation, admission: GoalsAdmission,
): Promise<boolean> {
  if (identity.revision !== continuation.revision) {
    io.write('GOALS ADMISSION: UNPROVEN\n');
    return false;
  }
  const claim = await admission.admit(identity);
  if (!claim) {
    io.write('GOALS ADMISSION: BLOCKED\n');
    return false;
  }
  let terminal = '';
  let footer = '';
  const result = await checkGoals([], {
    ...io,
    write(text) {
      if (text.startsWith('GOALS: ')) terminal = text;
      else if (text.startsWith('GOALS_INTEGRITY_CHECKPOINT ') || text.startsWith('GOALS_INTEGRITY_COVERAGE ')) footer = text;
      else io.write(text);
    },
  }, continuation);
  if (!await admission.settle(claim)) {
    io.write('GOALS ADMISSION: UNPROVEN\n');
    return false;
  }
  io.write('GOALS ADMISSION: SETTLED\n' + footer + terminal);
  return result;
}

function localAdmission(io: ReadChildren): GoalsAdmission {
  async function exchange(mode: 'admit' | 'settle', request: GoalsReadIdentity | GoalsReadClaim): Promise<unknown> {
    const errors = passThrough(io);
    const run = await runBoundedChild({
      args: [...io.execArgv, fileURLToPath(new URL('./goalsReadAdmissionChild.ts', import.meta.url))],
      env: { ...io.env, GOALS_ADMISSION_MODE: mode, GOALS_ADMISSION_REQUEST: JSON.stringify(request) },
      ms: 60_000,
      heapMb: 160,
      memoryGuard: io.memoryGuard,
      onStderr: errors.write,
    });
    errors.flush();
    if (run.exitCode !== 0 || run.killed) throw new Error('Goals admission storage did not confirm the operation.');
    const line = run.out.split('\n').find((text) => text.startsWith('GOALS_ADMISSION_RESULT '));
    if (!line) throw new Error('Goals admission storage returned no receipt.');
    return JSON.parse(line.slice('GOALS_ADMISSION_RESULT '.length)) as unknown;
  }
  return {
    async admit(identity) {
      const result = await exchange('admit', identity) as GoalsReadClaim | null;
      if (result && (!result.id || result.identity.runId !== identity.runId ||
          result.identity.attempt !== identity.attempt || result.identity.revision !== identity.revision ||
          result.identity.machine !== identity.machine)) throw new Error('Goals admission receipt mismatched.');
      return result;
    },
    async settle(claim) { return await exchange('settle', claim) === true; },
  };
}

/**
 * Ends this process once everything written to stdout has left it. A pipe's
 * writes are queued in this process, and `process.exit` does not wait for
 * them, so the verdict line, the last thing written, could be lost behind a
 * slow SSH session. Bounded, so a reader that never drains cannot hold it.
 */
function exitAfterFlush(code: number): void {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 5_000).unref();
  process.stdout.write('', () => process.exit(code));
}

async function main(): Promise<void> {
  const [command, ...rest] = words();
  const inChild = process.env['BRAIN_PLAN_CHILD'] === '1' || Boolean(process.env['BRAIN_CHECK_CHILD']);
  const args = process.argv.slice(2);
  if (command === 'inventory' && rest[0] === 'standing-yield' &&
      args.length === 4 && args[2] === '--project' && args[3] === SYSTEM_COMMERCIAL_PROJECT_ID &&
      process.env['BRAIN_STANDING_YIELD_CHILD'] !== '1') {
    return exitAfterFlush((await standingYield()) ? 0 : 1);
  }
  if (!inChild && command === 'plan') {
    const goalId = rest[0];
    if (!goalId) {
      console.error('plan needs a goal id.');
      console.log('GOALS: FAIL');
      process.exit(1);
    }
    // The verdict is printed; end the process (as the children do, #1158).
    return exitAfterFlush((await planGoal(goalId)) ? 0 : 1);
  }
  if (!inChild && command === 'check' && process.env.GOALS_INTEGRITY_ADMISSION_RUN_ID !== undefined) {
    const io = spawnedHere();
    const continuation = checkContinuation(io.env);
    if (rest.length || !continuation) {
      io.write('GOALS ADMISSION: UNPROVEN\n');
      return exitAfterFlush(1);
    }
    const identity = {
      runId: process.env.GOALS_INTEGRITY_ADMISSION_RUN_ID,
      attempt: Number(io.env.GOALS_INTEGRITY_ADMISSION_ATTEMPT),
      revision: continuation.revision,
      machine: io.env.FLY_MACHINE_ID ?? '',
    };
    try {
      return exitAfterFlush((await checkGoalsWithAdmission(identity, io, continuation, localAdmission(io))) ? 0 : 1);
    } catch {
      io.write('GOALS ADMISSION: UNPROVEN\n');
      return exitAfterFlush(1);
    }
  }
  if (!inChild && command === 'check') return exitAfterFlush((await checkGoals(rest)) ? 0 : 1);
  const { run } = await import('./goalsCli.ts');
  await run();
}

function isEntryPoint(): boolean {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]!) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) void main();
