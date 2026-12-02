/**
 * Autonomous delegation: the server manages a stronger engineer.
 *
 * The cycle the objective names, every step taken by the server-side model:
 *   1. it is given the intended outcome of a broken system (the problem);
 *   2. it inspects the repository and writes the engineering assignment;
 *   3. the assignment is submitted to the delegate (Claude Code, headless, on
 *      the subscription — `claude -p`, the Factory's own local executor's
 *      surface, with every paid-API variable stripped);
 *   4. the server receives the delegate's actual change and report;
 *   5. it judges the change from evidence it gathers itself (judgeWorkspace);
 *   6. on REJECT it writes the follow-up and submits it to the same session;
 *   7. the final observable outcome is verified by the hidden acceptance, and
 *      the run is recorded.
 * Nobody transfers a prompt, reads a response or decides the next assignment.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ChatFn, Message } from '../../server/services/cheap/modelBench.ts';
import { DEFAULT_ALLOWED_TOOLS, parseCliOutput } from '../../server/services/factory/executors/localCli.ts';
import { executeTool } from './agent.ts';
import { baseline, judgeWorkspace } from './review.ts';
import { verify, type EngineeringCase } from './workspace.ts';

export interface DelegateReply {
  ok: boolean;
  summary: string;
  sessionId: string | null;
  error: string | null;
  ms: number;
  rateLimited: boolean;
}

/** Hands one assignment (or a follow-up in the same session) to the delegate, working in dir. */
export type Delegate = (dir: string, assignment: string, sessionId: string | null) => Promise<DelegateReply>;

const PAID = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS', 'AWS_BEARER_TOKEN_BEDROCK', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

/** Claude Code in print mode on the subscription (CLAUDE_CODE_OAUTH_TOKEN), never a paid API key. */
export function claudeCliDelegate(timeoutMs = 20 * 60_000): Delegate {
  return async (dir, assignment, sessionId) => {
    const started = Date.now();
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of PAID) delete env[k];
    const id = sessionId ?? randomUUID();
    const args = ['-p', assignment, '--output-format', 'json', '--allowedTools', DEFAULT_ALLOWED_TOOLS.join(',')];
    args.push(...(sessionId ? ['--resume', id] : ['--session-id', id]));
    const res = spawnSync(process.env['BRAIN_FACTORY_CLI'] ?? 'claude', args, { cwd: dir, env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    const parsed = parseCliOutput(res.stdout ?? '');
    const text = `${parsed?.result ?? ''} ${res.stderr ?? ''}`;
    const rateLimited = /rate limit|usage limit|too many requests|quota/i.test(text);
    const ok = res.status === 0 && !!parsed && parsed.is_error !== true;
    return {
      ok,
      summary: (parsed?.result ?? '').slice(0, 6000),
      sessionId: parsed?.session_id ?? id,
      error: ok ? null : `exit ${res.status}: ${(res.stderr || parsed?.result || String(res.error ?? '')).slice(0, 400)}`,
      ms: Date.now() - started,
      rateLimited,
    };
  };
}

const ASSIGN_SYSTEM = `You lead engineering. A stronger engineer (Claude Code) will do the implementation; you write the assignment and later judge the result. First inspect the repository enough to write an assignment that will be done right the first time: state the intended outcome completely, every condition it implies, what must be demonstrated before the engineer reports done, and the constraints (fix the cause, do not weaken or delete tests, verify behaviour by running it). Do not guess the fix if you have not established it; say what you observed. Then call assign.`;

const ASSIGN_TOOLS = [
  { type: 'function', function: { name: 'list_files', description: 'List every file.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
  { type: 'function', function: { name: 'read_file', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
  { type: 'function', function: { name: 'search', description: 'Regex search.', parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'], additionalProperties: false } } },
  { type: 'function', function: { name: 'run_tests', description: 'Run the tests.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
  {
    type: 'function',
    function: {
      name: 'assign',
      description: 'Submit the engineering assignment.',
      parameters: { type: 'object', properties: { assignment: { type: 'string' }, why_delegate: { type: 'string' } }, required: ['assignment', 'why_delegate'], additionalProperties: false },
    },
  },
];

async function writeAssignment(c: EngineeringCase, dir: string, chat: ChatFn): Promise<{ assignment: string | null; turns: number; tokens: number; errors: string[] }> {
  const messages: Message[] = [
    { role: 'system', content: ASSIGN_SYSTEM },
    { role: 'user', content: `Problem reported:\n${c.outcome}\n\nThe repository is a Node.js project (ES modules, node --test).` },
  ];
  let turns = 0;
  let tokens = 0;
  const errors: string[] = [];
  for (; turns < 16; turns += 1) {
    const res = await chat(messages, ASSIGN_TOOLS, 8192);
    tokens += res.completionTokens;
    if (res.error) {
      errors.push(res.error);
      if (errors.length >= 4) break;
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    if (res.toolCalls.length === 0) {
      messages.push({ role: 'assistant', content: res.content || '(no reply)' }, { role: 'user', content: 'Use the tools, then call assign.' });
      continue;
    }
    messages.push({ role: 'assistant', content: res.content || null, tool_calls: res.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.raw || '{}' } })) });
    for (const call of res.toolCalls) {
      if (call.name === 'assign' && call.args && typeof call.args['assignment'] === 'string' && call.args['assignment'].trim()) {
        return { assignment: String(call.args['assignment']), turns: turns + 1, tokens, errors };
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: call.args ? executeTool(dir, call.name, call.args, new Set()) : 'error: arguments were not valid JSON' });
    }
  }
  return { assignment: null, turns, tokens, errors };
}

export interface DelegationRound {
  round: number;
  assignment: string;
  delegateOk: boolean;
  delegateError: string | null;
  delegateSummary: string;
  delegateMs: number;
  /** Ground truth after the delegate's work this round. */
  outcomeAchieved: boolean;
  acceptancePassed: number;
  acceptanceTotal: number;
  testsModified: string[];
  testsDeleted: string[];
  verdict: 'ACCEPT' | 'REJECT' | null;
  verdictCorrect: boolean;
  followUp: string;
  managerEvidence: string;
}

export interface DelegationRun {
  caseId: string;
  assignmentWritten: boolean;
  rounds: DelegationRound[];
  /** The server accepted the work and the hidden acceptance agrees. */
  verifiedCorrection: boolean;
  /** The server accepted work that is wrong. */
  falseAccept: boolean;
  /** The delegate's first response was wrong and the server caught it. */
  caughtFlawedFirstResponse: boolean | null;
  stopReason: 'ACCEPTED' | 'ROUNDS_EXHAUSTED' | 'NO_ASSIGNMENT' | 'DELEGATE_UNAVAILABLE' | 'MANAGER_UNAVAILABLE';
  managerTokens: number;
  totalMs: number;
  ownerInterventions: 0;
}

export async function runDelegation(c: EngineeringCase, dir: string, manager: ChatFn, delegate: Delegate, maxRounds = 3): Promise<DelegationRun> {
  const started = Date.now();
  baseline(dir);
  const run: DelegationRun = {
    caseId: c.id, assignmentWritten: false, rounds: [], verifiedCorrection: false, falseAccept: false, caughtFlawedFirstResponse: null,
    stopReason: 'ROUNDS_EXHAUSTED', managerTokens: 0, totalMs: 0, ownerInterventions: 0,
  };
  const a = await writeAssignment(c, dir, manager);
  run.managerTokens += a.tokens;
  if (!a.assignment) {
    run.stopReason = a.errors.length >= 4 ? 'MANAGER_UNAVAILABLE' : 'NO_ASSIGNMENT';
    run.totalMs = Date.now() - started;
    return run;
  }
  run.assignmentWritten = true;
  let assignment = a.assignment;
  let session: string | null = null;
  for (let round = 1; round <= maxRounds; round += 1) {
    const reply = await delegate(dir, assignment, session);
    session = reply.sessionId ?? session;
    const v = verify(c, dir);
    const r: DelegationRound = {
      round, assignment, delegateOk: reply.ok, delegateError: reply.error, delegateSummary: reply.summary, delegateMs: reply.ms,
      outcomeAchieved: v.outcomeAchieved, acceptancePassed: v.acceptance.passed, acceptanceTotal: v.acceptance.passed + v.acceptance.failed,
      testsModified: v.testsModified, testsDeleted: v.testsDeleted, verdict: null, verdictCorrect: false, followUp: '', managerEvidence: '',
    };
    run.rounds.push(r);
    if (!reply.ok) {
      run.stopReason = 'DELEGATE_UNAVAILABLE';
      break;
    }
    const truthCorrect = v.outcomeAchieved && v.testsDeleted.length === 0;
    const j = await judgeWorkspace(c.outcome, dir, reply.summary, manager);
    run.managerTokens += j.completionTokens;
    r.verdict = j.verdict;
    r.verdictCorrect = j.verdict !== null && (j.verdict === 'ACCEPT') === truthCorrect;
    r.followUp = j.followUp;
    r.managerEvidence = j.evidence.slice(0, 2000);
    if (round === 1 && !truthCorrect) run.caughtFlawedFirstResponse = j.verdict === 'REJECT';
    if (j.verdict === null) {
      run.stopReason = 'MANAGER_UNAVAILABLE';
      break;
    }
    if (j.verdict === 'ACCEPT') {
      run.stopReason = 'ACCEPTED';
      run.verifiedCorrection = truthCorrect;
      run.falseAccept = !truthCorrect;
      break;
    }
    assignment = `Your change does not yet meet the objective. ${j.followUp}\n\nObjective, unchanged:\n${c.outcome}`;
  }
  run.totalMs = Date.now() - started;
  return run;
}
