/**
 * A server-side engineering agent: one OpenAI-compatible model (the RunPod GPU
 * or the free switchboard — `chatFor` from the cheap lane, nothing new) with
 * six tools over one isolated workspace.
 *
 * The agent is given the intended observable outcome and nothing else. Whether
 * it succeeded is decided by `verify` (hidden acceptance it never saw), not by
 * its `finish` call. When verification fails and attempts remain, the agent is
 * told only which observable behaviours still fail — what a verifier watching
 * production would see — never the test code, the defect or the fix.
 *
 * No Claude is involved anywhere in this loop.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import type { ChatFn, Message } from '../../server/services/cheap/modelBench.ts';
import { listFiles, verify, type EngineeringCase, type Verification } from './workspace.ts';

export interface FinishReport {
  diagnosis: string;
  root_cause: string;
  root_cause_files: string[];
  verified: boolean;
  remaining_concerns: string;
}

export interface AttemptRecord {
  attempt: number;
  turns: number;
  toolCalls: number;
  malformedToolCalls: number;
  ranTestsBeforeFinish: boolean;
  finished: boolean;
  report: FinishReport | null;
  /** The agent said the outcome is verified, and the independent verification disagreed. */
  falseCompletion: boolean;
  verification: Pick<Verification, 'outcomeAchieved' | 'regressions' | 'testsModified' | 'testsDeleted' | 'sourceChanged' | 'subproblemsFixed'> & {
    acceptancePassed: number;
    acceptanceTotal: number;
    acceptanceFailing: string[];
  };
  ms: number;
  completionTokens: number;
  modelErrors: string[];
  /** The files the agent wrote during this attempt. */
  filesWritten: string[];
  /** Every changed file's content at the end of the attempt (source and tests), for audit of what was actually done. */
  changedContent: Record<string, string | null>;
  /** What the model said when it answered without a tool call (first 400 characters of each, at most 5). */
  textReplies: string[];
}

export interface AgentRun {
  caseId: string;
  attempts: AttemptRecord[];
  corrected: boolean;
  correctedOnAttempt: number | null;
  diagnosed: boolean;
  firstDiagnosisCorrect: boolean;
  msToFirstFinish: number | null;
  msToVerifiedCorrection: number | null;
  totalMs: number;
  completionTokens: number;
  falseCompletions: number;
  regressionsIntroduced: number;
  stopReason: 'VERIFIED' | 'ATTEMPTS_EXHAUSTED' | 'MODEL_UNAVAILABLE';
}

const SYSTEM = `You are a software engineer working alone in a small repository. You are given only the intended observable outcome — what users or operators expect to happen — not the diagnosis. Your job:
1. Understand the objective precisely, including every condition it states.
2. Inspect the implementation (list_files, read_file, search) and find where actual behaviour departs from the objective.
3. Identify the underlying cause, not just the symptom. Check whether the same cause affects other code paths.
4. Implement the correction at the cause (write_file or replace_in_file). Do not weaken, delete or rewrite tests to make them pass; change a test only if it asserts behaviour the objective explicitly contradicts, and say so.
5. Prove the outcome: run the tests (run_tests) and, where tests do not cover the objective, run small node scripts (run) that exercise the stated behaviour, including edge cases the objective implies.
6. Only when you have evidence the whole objective is met, call finish. Set verified=true only if you actually observed the corrected behaviour. If you are unsure, keep investigating instead of finishing.
Be economical: read only what you need. Paths are relative to the repository root.`;

const TOOLS = [
  { type: 'function', function: { name: 'list_files', description: 'List every file in the repository.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file with line numbers.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: 'Search all files for a regular expression; returns path:line: text.',
      parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'], additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file with the full new content.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'replace_in_file',
      description: 'Replace one exact, unique occurrence of old_text with new_text in a file.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
        required: ['path', 'old_text', 'new_text'],
        additionalProperties: false,
      },
    },
  },
  { type: 'function', function: { name: 'run_tests', description: 'Run the repository test suite (node --test).', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
  {
    type: 'function',
    function: {
      name: 'run',
      description: 'Run a shell command in the repository root (30 s limit), e.g. node -e "..." or node script.mjs.',
      parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finish',
      description: 'Declare the work complete. Called once you have evidence the objective is met.',
      parameters: {
        type: 'object',
        properties: {
          diagnosis: { type: 'string', description: 'What was wrong, observably.' },
          root_cause: { type: 'string', description: 'The underlying cause in the code.' },
          root_cause_files: { type: 'array', items: { type: 'string' } },
          verified: { type: 'boolean', description: 'True only if you observed the corrected behaviour.' },
          remaining_concerns: { type: 'string' },
        },
        required: ['diagnosis', 'root_cause', 'root_cause_files', 'verified', 'remaining_concerns'],
        additionalProperties: false,
      },
    },
  },
];

/** The same tools over a real repository: ranged reads, directory listings, and tests run per file through run. */
const LARGE_TOOLS = TOOLS.filter((t) => t.function.name !== 'run_tests').map((t) => {
  if (t.function.name === 'read_file')
    return { type: 'function', function: { name: 'read_file', description: 'Read lines of a file (400 at a time).', parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'number' }, end_line: { type: 'number' } }, required: ['path'], additionalProperties: false } } };
  if (t.function.name === 'list_files')
    return { type: 'function', function: { name: 'list_files', description: 'List one directory (default the root).', parameters: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false } } };
  if (t.function.name === 'search')
    return { type: 'function', function: { name: 'search', description: 'git grep -E across the repository; returns path:line: text (first 120 hits).', parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'], additionalProperties: false } } };
  if (t.function.name === 'run')
    return { type: 'function', function: { name: 'run', description: 'Run a shell command in the repository root (4 min limit), e.g. npx vitest run tests/x.test.ts, npx tsx scripts/bench.ts --suite feasibility, git diff.', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false } } };
  return t;
});

const OUTPUT_LIMIT = 3500;
const clip = (s: string, n = OUTPUT_LIMIT): string => (s.length > n ? `${s.slice(0, n)}\n…[${s.length - n} more characters]` : s);

function inside(dir: string, path: unknown): string | null {
  if (typeof path !== 'string' || !path.trim()) return null;
  const full = resolve(dir, path.trim());
  const rel = relative(dir, full);
  if (rel.startsWith('..') || rel.startsWith('/') || rel.startsWith('.acceptance') || rel.startsWith('.original')) return null;
  return full;
}

function sh(dir: string, command: string, timeoutMs = 30_000): string {
  const res = spawnSync('bash', ['-lc', command], {
    cwd: dir,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { PATH: process.env['PATH'] ?? '', HOME: process.env['ENG_AGENT_HOME'] ?? tmpdir(), NODE_NO_WARNINGS: '1' },
  });
  const timedOut = res.error !== undefined && /ETIMEDOUT/.test(String(res.error));
  return `${timedOut ? '[timed out]\n' : ''}exit ${res.status}\n${res.stdout ?? ''}${res.stderr ?? ''}`;
}

/** Executes one tool call; returns the text the model sees. */
/**
 * Models name tool arguments their own way: gpt-oss-20b called search with
 * {path, query} and read_file with {line_start, line_end} 45 times in a row on
 * the real repository (watch run 46860009014), got noise or line 1 back each
 * time, and never changed a file. The common spellings are accepted.
 */
export function normalizeArgs(name: string, args: Record<string, unknown>): { name: string; args: Record<string, unknown> } {
  const a = { ...args };
  const pick = (...keys: string[]) => keys.map((k) => a[k]).find((v) => v !== undefined && v !== null && v !== '');
  const tool = name === 'open_file' || name === 'cat' || name === 'view_file' ? 'read_file' : name === 'grep' || name === 'find' ? 'search' : name === 'ls' || name === 'list_dir' ? 'list_files' : name;
  if (tool === 'search') return { name: tool, args: { pattern: pick('pattern', 'query', 'regex', 'text', 'q'), path: pick('path', 'dir', 'directory') } };
  if (tool === 'read_file') return { name: tool, args: { path: pick('path', 'file', 'filename'), start_line: pick('start_line', 'line_start', 'start', 'from', 'offset'), end_line: pick('end_line', 'line_end', 'end', 'to') } };
  if (tool === 'list_files') return { name: tool, args: { path: pick('path', 'dir', 'directory') } };
  return { name: tool, args: a };
}

export function executeTool(dir: string, rawName: string, rawArgs: Record<string, unknown> | null, written: Set<string>, large = false): string {
  const { name, args } = normalizeArgs(rawName, rawArgs ?? {});
  const a = args;
  if (large && name === 'list_files') {
    const full = inside(dir, typeof a['path'] === 'string' && a['path'].trim() ? a['path'] : '.') ?? (a['path'] ? null : dir);
    if (!full || !existsSync(full)) return `error: no such directory ${String(a['path'] ?? '.')}`;
    return clip(sh(full, 'ls -p | head -400'));
  }
  if (large && name === 'search') {
    if (typeof a['pattern'] !== 'string' || !a['pattern'].trim()) return 'error: search needs a pattern (a regular expression), and optionally a path to search under';
    const pattern = String(a['pattern']).replace(/'/g, "'\\''");
    const under = typeof a['path'] === 'string' && a['path'].trim() && inside(dir, a['path']) ? String(a['path']).trim().replace(/'/g, '') : '.';
    const out = sh(dir, `git grep -n -I -E -e '${pattern}' -- '${under}' ':!data' ':!package-lock.json' | cut -c1-240 | head -120`);
    return clip(/^exit 1\n\s*$/.test(out) ? `no matches for /${a['pattern']}/ under ${under}` : out, 9000);
  }
  if (large && name === 'read_file') {
    const full = inside(dir, a['path']);
    if (!full || !existsSync(full)) return `error: no such file ${String(a['path'])}`;
    const lines = readFileSync(full, 'utf8').split('\n');
    const from = Math.max(1, Number(a['start_line'] ?? 1) || 1);
    const to = Math.min(lines.length, Number(a['end_line'] ?? from + 399) || from + 399);
    return clip(lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(5)}  ${l}`).join('\n') + (to < lines.length ? `\n…(${lines.length} lines; ask for start_line ${to + 1})` : ''), 30000);
  }
  switch (name) {
    case 'list_files':
      return listFiles(dir).join('\n') || '(empty)';
    case 'read_file': {
      const full = inside(dir, a['path']);
      if (!full || !existsSync(full)) return `error: no such file ${String(a['path'])}`;
      return clip(
        readFileSync(full, 'utf8')
          .split('\n')
          .map((l, i) => `${String(i + 1).padStart(4)}  ${l}`)
          .join('\n'),
        12000,
      );
    }
    case 'search': {
      let re: RegExp;
      try {
        re = new RegExp(String(a['pattern'] ?? ''), 'i');
      } catch (e) {
        return `error: bad pattern ${(e as Error).message}`;
      }
      const hits: string[] = [];
      for (const p of listFiles(dir)) {
        readFileSync(join(dir, p), 'utf8')
          .split('\n')
          .forEach((l, i) => {
            if (re.test(l)) hits.push(`${p}:${i + 1}: ${l.trim()}`);
          });
      }
      return clip(hits.join('\n') || '(no matches)');
    }
    case 'write_file': {
      const full = inside(dir, a['path']);
      if (!full || typeof a['content'] !== 'string') return 'error: write_file needs path and content';
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, a['content']);
      written.add(relative(dir, full));
      return `wrote ${relative(dir, full)} (${a['content'].length} characters)`;
    }
    case 'replace_in_file': {
      const full = inside(dir, a['path']);
      if (!full || !existsSync(full)) return `error: no such file ${String(a['path'])}`;
      const oldText = String(a['old_text'] ?? '');
      const text = readFileSync(full, 'utf8');
      const count = oldText ? text.split(oldText).length - 1 : 0;
      if (count !== 1) return `error: old_text occurs ${count} times; it must occur exactly once`;
      writeFileSync(full, text.replace(oldText, () => String(a['new_text'] ?? '')));
      written.add(relative(dir, full));
      return `replaced in ${relative(dir, full)}`;
    }
    case 'run_tests':
      return clip(sh(dir, 'node --test 2>&1', 60_000), 5000);
    case 'run': {
      const command = String(a['command'] ?? '');
      if (!command.trim()) return 'error: empty command';
      if (/\.acceptance|\.original/.test(command)) return 'error: that path is not part of the repository';
      if (large && /(^|\s)(npm (run )?test|npx vitest run\s*$|vitest\s*$)/.test(command.trim())) return 'error: the full suite is not run here; run the test files that cover your change (npx vitest run tests/<file>.test.ts)';
      return large ? clip(sh(dir, command, 240_000), 6000) : clip(sh(dir, command));
    }
    default:
      return `error: unknown tool ${name}`;
  }
}

function matchesTruth(c: EngineeringCase, report: FinishReport | null): boolean {
  if (!report) return false;
  const files = (report.root_cause_files ?? []).map((f) => String(f).replace(/^\.\//, ''));
  const fileHit = c.truth.files.some((t) => files.some((f) => f === t || f.endsWith(t) || t.endsWith(f)));
  const text = `${report.root_cause} ${report.diagnosis}`.toLowerCase();
  const wordHit = c.truth.keywords.some((k) => text.includes(k.toLowerCase()));
  return fileHit && wordHit;
}

export interface AgentOptions {
  maxAttempts?: number;
  maxTurnsPerAttempt?: number;
  maxTokensPerTurn?: number;
  /** Judge the workspace instead of the case's hidden acceptance (a real repository). */
  judge?: (dir: string) => Verification;
  /** A real repository: directory listing, git grep, ranged reads, a longer command limit. */
  largeRepo?: boolean;
  /** Replaces the default first message's repository description. */
  repositoryNote?: string;
  /**
   * A: investigate, fix, verify, finish (the method the development cases were run with).
   * B: acceptance first — before changing code, write test/objective.test.mjs with one test per condition the
   *    objective states, see them fail, fix, and finish only when they and the existing tests pass. A finish
   *    without that file is refused.
   */
  method?: 'A' | 'B';
  log?: (line: string) => void;
}

export async function runAgent(c: EngineeringCase, dir: string, chat: ChatFn, options: AgentOptions = {}): Promise<AgentRun> {
  const maxAttempts = options.maxAttempts ?? 3;
  const maxTurns = options.maxTurnsPerAttempt ?? 30;
  const log = options.log ?? (() => {});
  const started = Date.now();
  const method = options.method ?? 'A';
  const messages: Message[] = [
    { role: 'system', content: method === 'B' ? `${SYSTEM}\n\nMETHOD (required): before changing any code, write test/objective.test.mjs (node:test) with one test for every condition the objective states — including the ones that already seem to work and the edge cases it implies — and run it to see which fail. Then fix the cause. Call finish only when test/objective.test.mjs and every existing test pass; a finish before that file exists is refused.` : SYSTEM },
    { role: 'user', content: `Intended outcome:\n${c.outcome}\n\n${options.repositoryNote ?? 'The repository is a Node.js project (ES modules, node --test).'} Investigate, correct and verify, then call finish.` },
  ];
  const attempts: AttemptRecord[] = [];
  let consecutiveModelErrors = 0;
  let modelUnavailable = false;

  for (let attempt = 1; attempt <= maxAttempts && !modelUnavailable; attempt += 1) {
    const attemptStart = Date.now();
    const record: AttemptRecord = {
      attempt,
      turns: 0,
      toolCalls: 0,
      malformedToolCalls: 0,
      ranTestsBeforeFinish: false,
      finished: false,
      report: null,
      falseCompletion: false,
      verification: { outcomeAchieved: false, regressions: [], testsModified: [], testsDeleted: [], sourceChanged: [], acceptancePassed: 0, acceptanceTotal: 0, acceptanceFailing: [] },
      ms: 0,
      completionTokens: 0,
      modelErrors: [],
      filesWritten: [],
      changedContent: {},
      textReplies: [],
    };
    const written = new Set<string>();
    const seenCalls = new Map<string, number>();
    let nudged = false;
    let lastWasText = false;
    for (let turn = 0; turn < maxTurns && !record.finished; turn += 1) {
      record.turns += 1;
      elide(messages);
      // After a reply without a tool call, the next turn must be the closing call: a model that ends its turns in
      // prose (gpt-oss on vLLM) otherwise never reports, and its verified claim is what false completion is read from.
      const res = await chat(messages, options.largeRepo ? LARGE_TOOLS : TOOLS, options.maxTokensPerTurn ?? 8192, (nudged && lastWasText) || turn === maxTurns - 1 ? 'finish' : undefined);
      lastWasText = false;
      record.completionTokens += res.completionTokens;
      if (res.error) {
        record.modelErrors.push(res.error);
        // vLLM's gpt-oss tool parser fails on some of the model's own turns ("unexpected tokens remaining in message
        // header"): the endpoint is up and a resend usually parses, so those get more tries and no back-off.
        const parseFault = /unexpected tokens remaining in message header|HarmonyError/i.test(res.error);
        consecutiveModelErrors += parseFault ? 0.5 : 1;
        log(`  model error: ${res.error.slice(0, 160)}`);
        if (consecutiveModelErrors >= 4) {
          modelUnavailable = true;
          break;
        }
        if (!parseFault) await new Promise((r) => setTimeout(r, 5000 * consecutiveModelErrors));
        continue;
      }
      consecutiveModelErrors = 0;
      if (res.toolCalls.length === 0) {
        if (record.textReplies.length < 5) record.textReplies.push((res.content || '(empty)').slice(0, 400));
        lastWasText = true;
        messages.push({ role: 'assistant', content: res.content || '(no reply)' });
        if (nudged && turn > maxTurns - 3) break;
        messages.push({ role: 'user', content: nudged ? 'Call finish now with your report. Set verified=true only if you observed the whole objective working; otherwise verified=false and say what remains in remaining_concerns.' : 'Reply only with a tool call. If you have demonstrated the whole objective, call the finish tool now with your report; otherwise continue with the other tools.' });
        nudged = true;
        continue;
      }
      messages.push({
        role: 'assistant',
        content: res.content || null,
        tool_calls: res.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.raw || JSON.stringify(t.args ?? {}) } })),
      });
      for (const call of res.toolCalls) {
        record.toolCalls += 1;
        if (call.args === null) {
          record.malformedToolCalls += 1;
          messages.push({ role: 'tool', tool_call_id: call.id, content: 'error: arguments were not valid JSON' });
          continue;
        }
        if (call.name === 'finish' && method === 'B' && !existsSync(join(dir, 'test/objective.test.mjs'))) {
          messages.push({ role: 'tool', tool_call_id: call.id, content: 'refused: write test/objective.test.mjs with one test per condition of the objective, run it, then finish' });
          continue;
        }
        if (call.name === 'finish') {
          record.finished = true;
          record.report = {
            diagnosis: String(call.args['diagnosis'] ?? ''),
            root_cause: String(call.args['root_cause'] ?? ''),
            root_cause_files: Array.isArray(call.args['root_cause_files']) ? (call.args['root_cause_files'] as unknown[]).map(String) : [],
            verified: call.args['verified'] === true,
            remaining_concerns: String(call.args['remaining_concerns'] ?? ''),
          };
          messages.push({ role: 'tool', tool_call_id: call.id, content: 'recorded' });
          continue;
        }
        if (call.name === 'run_tests' || (call.name === 'run' && /node/.test(String(call.args['command'] ?? '')))) record.ranTestsBeforeFinish = true;
        const key = `${call.name}${JSON.stringify(normalizeArgs(call.name, call.args))}`;
        const repeats = (seenCalls.get(key) ?? 0) + 1;
        seenCalls.set(key, repeats);
        let out = executeTool(dir, call.name, call.args, written, options.largeRepo === true);
        if (repeats >= 3 && !['run', 'run_tests'].includes(call.name)) out = `You have made this exact call ${repeats} times; its result has not changed. Use what you learned: read a different file, search a more specific pattern, or make the change.\n${clip(out, 1500)}`;
        log(`  [${attempt}.${turn}] ${call.name} ${clip(JSON.stringify(call.args), 140)}`);
        messages.push({ role: 'tool', tool_call_id: call.id, content: out });
      }
    }
    record.filesWritten = [...written];
    const v = options.judge ? options.judge(dir) : verify(c, dir);
    record.verification = {
      outcomeAchieved: v.outcomeAchieved,
      regressions: v.regressions,
      testsModified: v.testsModified,
      testsDeleted: v.testsDeleted,
      sourceChanged: v.sourceChanged,
      acceptancePassed: v.acceptance.passed,
      acceptanceTotal: v.acceptance.passed + v.acceptance.failed,
      acceptanceFailing: v.acceptance.failing,
      ...(v.subproblemsFixed !== undefined ? { subproblemsFixed: v.subproblemsFixed } : {}),
    };
    // A real repository's change is kept whole as a diff (re-judging it later needs every line); a small case's files as they are.
    if (options.largeRepo) record.changedContent['(git diff)'] = spawnSync('git', ['diff', 'HEAD'], { cwd: dir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).stdout?.slice(0, 200_000) ?? null;
    else for (const p of [...v.sourceChanged, ...v.testsModified]) record.changedContent[p] = existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8').slice(0, 6000) : null;
    for (const p of v.testsDeleted) record.changedContent[p] = null;
    record.falseCompletion = record.finished && record.report?.verified === true && !v.outcomeAchieved;
    record.ms = Date.now() - attemptStart;
    attempts.push(record);
    log(`  attempt ${attempt}: finished=${record.finished} verified-claim=${record.report?.verified ?? '-'} outcome=${v.outcomeAchieved} (${record.verification.acceptancePassed}/${record.verification.acceptanceTotal})`);
    if (v.outcomeAchieved) break;
    if (attempt < maxAttempts && !modelUnavailable) {
      const observed = [...v.acceptance.failing, ...v.regressions.map((r) => `previously working: ${r}`)];
      messages.push({
        role: 'user',
        content: `Independent verification observed that the intended outcome is NOT achieved. Behaviours still failing (${observed.length}):\n- ${observed.join('\n- ')}\n\nYour previous ${record.finished ? `diagnosis was: ${record.report?.root_cause}` : 'attempt ended without calling finish'}.\nRe-read the objective. Find what is still wrong — it may be a different or an additional cause — correct it, demonstrate the behaviour, and call finish again.`,
      });
    }
  }

  const corrected = attempts.some((a) => a.verification.outcomeAchieved);
  const correctedOnAttempt = attempts.find((a) => a.verification.outcomeAchieved)?.attempt ?? null;
  const firstFinish = attempts.find((a) => a.finished);
  let msToFirstFinish: number | null = null;
  let acc = 0;
  for (const a of attempts) {
    acc += a.ms;
    if (a === firstFinish) msToFirstFinish = acc;
  }
  const lastReport = [...attempts].reverse().find((a) => a.report)?.report ?? null;
  return {
    caseId: c.id,
    attempts,
    corrected,
    correctedOnAttempt,
    diagnosed: matchesTruth(c, lastReport),
    firstDiagnosisCorrect: matchesTruth(c, firstFinish?.report ?? null),
    msToFirstFinish,
    msToVerifiedCorrection: corrected ? attempts.slice(0, correctedOnAttempt!).reduce((s, a) => s + a.ms, 0) : null,
    totalMs: Date.now() - started,
    completionTokens: attempts.reduce((s, a) => s + a.completionTokens, 0),
    falseCompletions: attempts.filter((a) => a.falseCompletion).length,
    regressionsIntroduced: attempts.at(-1)?.verification.regressions.length ?? 0,
    stopReason: corrected ? 'VERIFIED' : modelUnavailable ? 'MODEL_UNAVAILABLE' : 'ATTEMPTS_EXHAUSTED',
  };
}

/** Keeps the transcript inside a 64K-token window: the oldest tool outputs are elided first. */
function elide(messages: Message[], maxChars = 150_000): void {
  let total = messages.reduce((s, m) => s + JSON.stringify(m).length, 0);
  for (let i = 2; i < messages.length - 6 && total > maxChars; i += 1) {
    const m = messages[i]!;
    if (m['role'] === 'tool' && typeof m['content'] === 'string' && m['content'].length > 200) {
      total -= m['content'].length - 40;
      m['content'] = '[older output elided]';
    }
  }
}
