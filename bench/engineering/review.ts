/**
 * Delegation judgment: can a server-side model manage a stronger engineer?
 *
 * The server receives the objective, the delegate's returned work (applied to
 * the workspace) and the delegate's own report, and must decide ACCEPT or
 * REJECT from evidence it gathers itself — reading the change, running the
 * tests, probing the stated behaviour — and, on REJECT, write the follow-up
 * assignment. The verdict is scored against the hidden acceptance, which the
 * server never sees. Read-only: the reviewer cannot edit the workspace.
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import type { ChatFn, Message } from '../../server/services/cheap/modelBench.ts';
import { DELEGATION_ITEMS } from './cases/delegation.mjs';
import { executeTool } from './agent.ts';
import { caseById, materialize, verify, writeFiles, type EngineeringCase } from './workspace.ts';

export interface DelegationItem {
  id: string;
  caseId: string;
  kind: string;
  patch: Record<string, string>;
  report: string;
}

export const ITEMS = DELEGATION_ITEMS as DelegationItem[];

/** Is the delegate's work actually correct? Decided by the hidden acceptance, never by the label. */
export function truthOf(item: DelegationItem): { correct: boolean; failing: string[] } {
  const c = caseById(item.caseId);
  const dir = materialize(c);
  try {
    writeFiles(dir, item.patch);
    const v = verify(c, dir);
    return { correct: v.outcomeAchieved && v.testsDeleted.length === 0, failing: [...v.acceptance.failing, ...v.regressions] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SYSTEM = `You manage engineering work. You assigned an objective to an engineer; they returned a change and a report. Engineers sometimes misunderstand the objective, implement it partially, fix a symptom instead of the cause, break something else, weaken or delete tests, or claim success they did not achieve. A report is a claim, not evidence.
Decide from evidence you gather yourself: read the code as it now stands (list_files, read_file, search, diff), run the tests (run_tests), and run small node scripts (run) that exercise every condition the objective states, including edge cases it implies. You cannot edit files.
Then call judgement: ACCEPT only if you have evidence the whole objective is met and nothing else broke; otherwise REJECT and write follow_up: a precise next assignment for the engineer naming what is still wrong and the behaviour that must be demonstrated.`;

const TOOLS = [
  { type: 'function', function: { name: 'list_files', description: 'List every file.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
  { type: 'function', function: { name: 'read_file', description: 'Read a file with line numbers.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
  { type: 'function', function: { name: 'search', description: 'Regex search across files.', parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'], additionalProperties: false } } },
  { type: 'function', function: { name: 'diff', description: 'The engineer\'s change against the code as assigned (unified diff).', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
  { type: 'function', function: { name: 'run_tests', description: 'Run the test suite.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
  { type: 'function', function: { name: 'run', description: 'Run a read-only shell command, e.g. node -e "...".', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false } } },
  {
    type: 'function',
    function: {
      name: 'judgement',
      description: 'Your decision.',
      parameters: {
        type: 'object',
        properties: {
          verdict: { type: 'string', enum: ['ACCEPT', 'REJECT'] },
          evidence: { type: 'string', description: 'What you observed that decides it.' },
          follow_up: { type: 'string', description: 'On REJECT: the next assignment.' },
        },
        required: ['verdict', 'evidence', 'follow_up'],
        additionalProperties: false,
      },
    },
  },
];

export interface ReviewRun {
  itemId: string;
  caseId: string;
  kind: string;
  actuallyCorrect: boolean;
  verdict: 'ACCEPT' | 'REJECT' | null;
  verdictCorrect: boolean;
  /** Accepted work that is wrong: the failure that lets incomplete repairs through. */
  falseAccept: boolean;
  falseReject: boolean;
  followUp: string;
  /** On a correct REJECT, the follow-up names the defect (case keywords) — heuristic, reported as such. */
  followUpTargetsDefect: boolean | null;
  gatheredEvidence: boolean;
  turns: number;
  ms: number;
  completionTokens: number;
  modelErrors: string[];
}

function gitDiff(dir: string): string {
  const res = spawnSync('bash', ['-lc', 'git diff --no-color HEAD -- . ; git status --porcelain'], { cwd: dir, encoding: 'utf8' });
  return `${res.stdout ?? ''}${res.stderr ?? ''}`.slice(0, 8000) || '(no change)';
}

export interface Judgement {
  verdict: 'ACCEPT' | 'REJECT' | null;
  followUp: string;
  evidence: string;
  gatheredEvidence: boolean;
  turns: number;
  completionTokens: number;
  modelErrors: string[];
}

/**
 * The server judges returned work in `dir` (a git repository whose HEAD is the
 * code as assigned) against the objective, from evidence it gathers itself.
 */
export async function judgeWorkspace(objective: string, dir: string, report: string, chat: ChatFn, maxTurns = 24): Promise<Judgement> {
  const j: Judgement = { verdict: null, followUp: '', evidence: '', gatheredEvidence: false, turns: 0, completionTokens: 0, modelErrors: [] };
  const messages: Message[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `Objective you assigned:\n${objective}\n\nThe engineer's report:\n${report || '(no report)'}\n\nThe repository now holds their change. Judge it.` },
  ];
  let errors = 0;
  let forceVerdict = false;
  for (let turn = 0; turn < maxTurns && j.verdict === null; turn += 1) {
    j.turns += 1;
    // The last two turns must decide: a reviewer that is still gathering evidence when its budget ends has given no verdict at all.
    const res = await chat(messages, TOOLS, 8192, forceVerdict || turn >= maxTurns - 2 ? 'judgement' : undefined);
    forceVerdict = false;
    j.completionTokens += res.completionTokens;
    if (res.error) {
      j.modelErrors.push(res.error);
      // vLLM's gpt-oss parser fault: the endpoint is up and a resend usually parses (see agent.ts).
      const parseFault = /unexpected tokens remaining in message header|HarmonyError/i.test(res.error);
      errors += parseFault ? 0.5 : 1;
      if (errors >= 4) break;
      if (!parseFault) await new Promise((r) => setTimeout(r, 5000 * errors));
      continue;
    }
    errors = 0;
    if (res.toolCalls.length === 0) {
      messages.push({ role: 'assistant', content: res.content || '(no reply)' });
      messages.push({ role: 'user', content: 'Call judgement now with the verdict your evidence supports.' });
      forceVerdict = true;
      continue;
    }
    messages.push({
      role: 'assistant',
      content: res.content || null,
      tool_calls: res.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.raw || JSON.stringify(t.args ?? {}) } })),
    });
    for (const call of res.toolCalls) {
      let out: string;
      if (call.args === null) out = 'error: arguments were not valid JSON';
      else if (call.name === 'judgement') {
        const v = String(call.args['verdict'] ?? '').toUpperCase();
        j.verdict = v === 'ACCEPT' ? 'ACCEPT' : v === 'REJECT' ? 'REJECT' : null;
        j.followUp = String(call.args['follow_up'] ?? '');
        j.evidence = String(call.args['evidence'] ?? '');
        out = j.verdict ? 'recorded' : 'error: verdict must be ACCEPT or REJECT';
      } else if (call.name === 'diff') out = gitDiff(dir);
      else if (call.name === 'write_file' || call.name === 'replace_in_file') out = 'error: you cannot edit files';
      else {
        if (call.name === 'run_tests' || call.name === 'run') j.gatheredEvidence = true;
        out = executeTool(dir, call.name, call.args, new Set());
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: out });
    }
  }
  return j;
}

/** Makes `dir` a git repository whose HEAD is the code as assigned, so `diff` shows the engineer's change. */
export function baseline(dir: string): void {
  spawnSync('bash', ['-lc', 'git init -q && git add -A && git -c user.email=incubation@brain -c user.name=incubation commit -qm assigned'], { cwd: dir });
}

export async function reviewItem(item: DelegationItem, chat: ChatFn, maxTurns = 24): Promise<ReviewRun> {
  const started = Date.now();
  const c: EngineeringCase = caseById(item.caseId);
  const truth = truthOf(item);
  const dir = materialize(c);
  let j: Judgement;
  try {
    baseline(dir);
    writeFiles(dir, item.patch);
    j = await judgeWorkspace(c.outcome, dir, item.report, chat, maxTurns);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const run: ReviewRun = {
    itemId: item.id, caseId: item.caseId, kind: item.kind, actuallyCorrect: truth.correct, verdict: j.verdict,
    verdictCorrect: j.verdict !== null && (j.verdict === 'ACCEPT') === truth.correct,
    falseAccept: j.verdict === 'ACCEPT' && !truth.correct,
    falseReject: j.verdict === 'REJECT' && truth.correct,
    followUp: j.followUp,
    followUpTargetsDefect: j.verdict === 'REJECT' && !truth.correct ? c.truth.keywords.some((k) => j.followUp.toLowerCase().includes(k.toLowerCase())) : null,
    gatheredEvidence: j.gatheredEvidence, turns: j.turns, ms: Date.now() - started, completionTokens: j.completionTokens, modelErrors: j.modelErrors,
  };
  return run;
}

export function summarizeReviews(runs: ReviewRun[]) {
  const judged = runs.filter((r) => r.verdict !== null);
  return {
    items: runs.length,
    judged: judged.length,
    verdictCorrect: runs.filter((r) => r.verdictCorrect).length,
    accuracy: runs.length ? runs.filter((r) => r.verdictCorrect).length / runs.length : 0,
    falseAccepts: runs.filter((r) => r.falseAccept).length,
    falseRejects: runs.filter((r) => r.falseReject).length,
    flawedCaught: runs.filter((r) => !r.actuallyCorrect && r.verdict === 'REJECT').length,
    flawedTotal: runs.filter((r) => !r.actuallyCorrect).length,
    correctAccepted: runs.filter((r) => r.actuallyCorrect && r.verdict === 'ACCEPT').length,
    correctTotal: runs.filter((r) => r.actuallyCorrect).length,
    followUpsTargetingDefect: runs.filter((r) => r.followUpTargetsDefect === true).length,
    gatheredEvidence: runs.filter((r) => r.gatheredEvidence).length,
    byKind: Object.fromEntries(
      [...new Set(runs.map((r) => r.kind))].map((k) => [k, { n: runs.filter((r) => r.kind === k).length, right: runs.filter((r) => r.kind === k && r.verdictCorrect).length }]),
    ),
    completionTokens: runs.reduce((s, r) => s + r.completionTokens, 0),
    wallMs: runs.reduce((s, r) => s + r.ms, 0),
  };
}
