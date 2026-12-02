/**
 * The survey's experiment executor (release 02, §7 "unknown capabilities", §9 "fastest useful experiment").
 *
 * An UNTESTED responsibility is an unknown, not a defect. This resolves it from the repository itself, read-only:
 * a server-side model reads the code and the tests that bear on the responsibility and concludes HOLDS (the
 * behaviour is implemented and a test exercises it), DIVERGES (the code shows it does not hold, or a test that
 * should hold fails) or NOT_DETERMINABLE (nothing in the repository can show it either way — production
 * measurement is the next experiment).
 *
 * The model's conclusion is a claim. Code decides what it is worth: every test it relies on is run here (vitest,
 * no credentials), every file it cites must exist, and HOLDS needs at least one cited test that passes; DIVERGES
 * needs a cited test that fails or a cited file:line that exists. A claim that fails these is NOT_DETERMINABLE.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatFn, Message } from '../../server/services/cheap/modelBench.ts';
import { executeTool } from './agent.ts';
import { cleanEnv, stripAnsi } from './brainRepo.ts';

export interface Conclusion {
  status: 'HOLDS' | 'DIVERGES' | 'NOT_DETERMINABLE';
  evidence: string;
  tests: { file: string; passed: boolean; timedOut?: boolean }[];
  citations: string[];
  ownerPaths: string[];
  mechanism: string;
  turns: number;
  claimed: string | null;
  downgraded: string | null;
}

const TOOLS = [
  { type: 'function', function: { name: 'list_files', description: 'List one directory (default the root).', parameters: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false } } },
  { type: 'function', function: { name: 'read_file', description: 'Read lines of a file (400 at a time).', parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'number' }, end_line: { type: 'number' } }, required: ['path'], additionalProperties: false } } },
  { type: 'function', function: { name: 'search', description: 'git grep -E across the repository; returns path:line: text (first 120 hits).', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'], additionalProperties: false } } },
  {
    type: 'function',
    function: {
      name: 'conclude',
      description: 'Conclude the experiment. Your claim is checked: every test you list is run, every citation must exist.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['HOLDS', 'DIVERGES', 'NOT_DETERMINABLE'] },
          evidence: { type: 'string', description: 'What the code and tests show, citing path:line.' },
          tests: { type: 'array', items: { type: 'string' }, description: 'Test files (tests/....test.ts) that exercise the responsibility.' },
          citations: { type: 'array', items: { type: 'string' }, description: 'path:line references that show it.' },
          owner_paths: { type: 'array', items: { type: 'string' } },
          mechanism: { type: 'string', description: 'For DIVERGES: the mechanism that makes it fail.' },
        },
        required: ['status', 'evidence'],
      },
    },
  },
];

const SYSTEM =
  "You investigate whether one responsibility of Brain (a large TypeScript repository: server/, tests/, scripts/) holds. Read the code and the tests that bear on it; do not guess. Conclude HOLDS only when code implements it and a test exercises it; DIVERGES only when the code shows it does not hold (cite the lines) or a test that should pass fails; otherwise NOT_DETERMINABLE. Be brief: at most a dozen reads, then call conclude.";

/**
 * Runs each cited test. A run cut off by the time bound is not a failure: tests/goalPlan.test.ts takes over five
 * minutes, and a killed run read as "a cited test fails" turned a HOLDS into a false DIVERGES (watch tick
 * 46987223974). A timed-out test is marked and counts as neither pass nor fail.
 */
export function runTests(dir: string, files: string[], timeoutMs = 300_000): { file: string; passed: boolean; timedOut?: boolean }[] {
  return files.map((file) => {
    const r = spawnSync('bash', ['-lc', `npx vitest run ${file} 2>&1 | tail -5; echo "EXIT \${PIPESTATUS[0]}"`], { cwd: dir, encoding: 'utf8', timeout: timeoutMs, env: cleanEnv(), maxBuffer: 16 * 1024 * 1024 });
    const out = stripAnsi(`${r.stdout ?? ''}`).trim();
    if (r.error || r.signal || !/EXIT \d+\s*$/.test(out)) return { file, passed: false, timedOut: true };
    return { file, passed: /EXIT 0\s*$/.test(out) };
  });
}

/** Whether a `path:line` citation names a file that exists and a line inside it. */
export function citationExists(dir: string, c: string): boolean {
  const m = /^([\w./-]+?)(?::(\d+))?(?:[-–]\d+)?$/.exec(c.trim());
  if (!m || !existsSync(join(dir, m[1]!))) return false;
  if (!m[2]) return true;
  return Number(m[2]) <= readFileSync(join(dir, m[1]!), 'utf8').split('\n').length;
}

/** The code's reading of a claim: what the tests that ran and the citations that exist allow it to be. */
export function settleClaim(claimed: Conclusion['status'], tests: { file: string; passed: boolean }[], citationsOk: number): { status: Conclusion['status']; downgraded: string | null } {
  if (claimed === 'HOLDS' && !tests.some((t) => t.passed)) return { status: 'NOT_DETERMINABLE', downgraded: 'HOLDS claimed with no cited test that passes' };
  if (claimed === 'HOLDS' && tests.some((t) => !t.passed)) return { status: 'DIVERGES', downgraded: 'HOLDS claimed while a cited test fails' };
  if (claimed === 'DIVERGES' && !tests.some((t) => !t.passed) && citationsOk === 0) return { status: 'NOT_DETERMINABLE', downgraded: 'DIVERGES claimed with no failing test and no citation that exists' };
  return { status: claimed, downgraded: null };
}

export async function investigate(responsibility: string, context: string, dir: string, chat: ChatFn, maxTurns = 16): Promise<Conclusion> {
  const messages: Message[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `Responsibility: ${responsibility}\n\nContext (governing objective and the files that implement the system):\n${context.slice(0, 6000)}` },
  ];
  const written = new Set<string>();
  for (let turn = 0; turn < maxTurns; turn += 1) {
    const res = await chat(messages, TOOLS, 4096, turn >= maxTurns - 2 ? 'conclude' : undefined);
    if (res.error) {
      if (turn >= maxTurns - 1) break;
      continue;
    }
    if (res.toolCalls.length === 0) {
      messages.push({ role: 'assistant', content: res.content || '(no reply)' }, { role: 'user', content: 'Call conclude now.' });
      continue;
    }
    messages.push({ role: 'assistant', content: res.content || '', tool_calls: res.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.raw || '{}' } })) });
    for (const call of res.toolCalls) {
      if (call.name === 'conclude' && call.args) {
        const a = call.args;
        const claimed = (['HOLDS', 'DIVERGES', 'NOT_DETERMINABLE'].includes(String(a['status'])) ? a['status'] : 'NOT_DETERMINABLE') as Conclusion['status'];
        const testFiles = (Array.isArray(a['tests']) ? a['tests'] : []).filter((t): t is string => typeof t === 'string' && /^tests\/[\w./-]+\.test\.tsx?$/.test(t) && existsSync(join(dir, t))).slice(0, 4);
        const citations = (Array.isArray(a['citations']) ? a['citations'] : []).filter((c): c is string => typeof c === 'string').slice(0, 12);
        const tests = runTests(dir, testFiles);
        const ok = citations.filter((c) => citationExists(dir, c)).length;
        const settled = settleClaim(claimed, tests.filter((t) => !t.timedOut), ok);
        return {
          status: settled.status,
          evidence: String(a['evidence'] ?? '').slice(0, 1200),
          tests,
          citations: citations.filter((c) => citationExists(dir, c)),
          ownerPaths: (Array.isArray(a['owner_paths']) ? a['owner_paths'] : []).filter((p): p is string => typeof p === 'string' && existsSync(join(dir, p))).slice(0, 8),
          mechanism: String(a['mechanism'] ?? '').slice(0, 600),
          turns: turn + 1,
          claimed,
          downgraded: settled.downgraded,
        };
      }
      // Read-only: only the three reading tools are executed.
      const out = ['list_files', 'read_file', 'search'].includes(call.name) ? executeTool(dir, call.name, call.args, written, true) : 'error: read-only investigation (list_files, read_file, search, conclude)';
      messages.push({ role: 'tool', tool_call_id: call.id, content: out });
    }
  }
  return { status: 'NOT_DETERMINABLE', evidence: 'the investigator did not conclude within its budget', tests: [], citations: [], ownerPaths: [], mechanism: '', turns: maxTurns, claimed: null, downgraded: null };
}
