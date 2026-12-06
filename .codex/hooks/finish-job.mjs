import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { captureCodexTerminal, cli, hook, loadLedger, returnRejected, sessionContext } from '../../.claude/hooks/finish-job.mjs';
import { engineeringRefusal } from '../../.claude/hooks/engineering-guard.mjs';

const continuationPrefix = 'FINISH-JOB CODEX CONTINUATION\n';
const closed = new Set(['DONE', 'CANCELLED', 'DISMISSED', 'DELIVERED']);
const releaseStop = /^FINISH-JOB (?:DONE|WAITING|BLOCKED|STALLED) — /;

function context(name, message) {
  return message ? { hookSpecificOutput: { hookEventName: name, additionalContext: message } } : {};
}

export function codexHook(event) {
  const name = event.hook_event_name;
  const session = event.session_id;
  if (typeof session !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(session)) return {};

  if (name === 'UserPromptSubmit') {
    // A native Stop decision becomes a continuation prompt, not an owner instruction.
    if (String(event.prompt ?? '').startsWith(continuationPrefix)) return {};
    const result = hook(event);
    return result.out ? JSON.parse(result.out) : {};
  }

  if (name === 'SessionStart') {
    const correction = returnRejected(session);
    // The trial can restore a lost workspace through its leased claim. Do not infer owner authority
    // from text in an assistant's transcript or accept a transcript path supplied by a tool.
    return context(name, [correction, sessionContext({ session_id: session })].filter(Boolean).join('\n\n'));
  }

  if (name === 'PreToolUse') {
    const correction = returnRejected(session);
    // Codex's shell hook exposes Bash even when the model called a different shell tool.
    const command = String(event.tool_input?.command ?? '');
    if (event.tool_name === 'Bash' && /\bCODEX_THREAD_ID\b/.test(command) &&
        !/^\s*printenv\s+CODEX_THREAD_ID\s*$/.test(command)) {
      return { hookSpecificOutput: {
        hookEventName: name, permissionDecision: 'deny',
        permissionDecisionReason: 'The launcher binds the Codex thread identity. Use printenv CODEX_THREAD_ID to read it.',
      } };
    }
    const tool = event.tool_name === 'apply_patch' ? { ...event, tool_name: 'Bash' } : event;
    const policy = engineeringRefusal(event);
    const result = policy ? { code: 2, err: policy } : hook(tool);
    if (result.code === 2) {
      return { hookSpecificOutput: {
        hookEventName: name, permissionDecision: 'deny', permissionDecisionReason: result.err,
      } };
    }
    return context(name, correction);
  }

  if (name === 'Stop') {
    const correction = returnRejected(session);
    const ledger = loadLedger(session);
    if (!ledger) return {};
    if (closed.has(ledger.status)) {
      if (ledger.status === 'DONE') captureCodexTerminal(session);
      return {};
    }
    const result = cli(['check', '--session', session]);
    if (releaseStop.test(result.out)) return {};
    const details = result.out.split('\n').filter((line) => !line.startsWith('FINISH-JOB-LEDGER ')).join('\n');
    return { decision: 'block', reason: continuationPrefix + [correction, details].filter(Boolean).join('\n\n') };
  }

  return {};
}

function main() {
  process.env.FINISH_JOB_ROOT = fileURLToPath(new URL('../../', import.meta.url));
  process.env.FINISH_JOB_STOP_DRIVER = 'codex';
  const event = JSON.parse(readFileSync(0, 'utf8'));
  try {
    const session = event.session_id;
    if (typeof session !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(session) ||
        (process.env.CODEX_THREAD_ID && process.env.CODEX_THREAD_ID !== session)) {
      throw new Error('The native hook session does not match its launcher identity.');
    }
    delete process.env.CLAUDE_CODE_SESSION_ID;
    delete process.env.FINISH_JOB_CODEX_TRANSCRIPT;
    process.env.CODEX_THREAD_ID = session;
    if (typeof event.transcript_path === 'string') process.env.FINISH_JOB_CODEX_TRANSCRIPT = event.transcript_path;
    process.stdout.write(JSON.stringify(codexHook(event)));
  } catch (error) {
    if (event.hook_event_name === 'Stop') {
      process.stdout.write(JSON.stringify({
        decision: 'block',
        reason: continuationPrefix + 'The finish checker failed. Diagnose it and rerun the completion check before stopping.',
      }));
    } else {
      throw error;
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
