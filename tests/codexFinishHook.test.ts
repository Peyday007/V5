import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The hook is executable plain JavaScript.
import { codexHook } from '../.codex/hooks/finish-job.mjs';

const session = 'codex-test-session';
const send = (name: string, extra = {}) => codexHook({ hook_event_name: name, session_id: session, ...extra });
const assignment = 'Implement the change.\n\nAdd an independent test and verify the expected behavior.';
let root: string;

describe('Codex uses the shared finish ledger', () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-finish-'));
    vi.stubEnv('FINISH_JOB_ROOT', root);
    vi.stubEnv('FINISH_JOB_STOP_DRIVER', 'codex');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function ledger() {
    return JSON.parse(fs.readFileSync(path.join(root, '.claude/finish-job', `${session}.json`), 'utf8'));
  }

  it('blocks premature stop and keeps its own feedback out of the owner requirements', () => {
    expect(send('UserPromptSubmit', { prompt: assignment }).hookSpecificOutput.additionalContext).toContain('FINISH-THE-JOB');
    const original = ledger().ownerDigests;
    const stop = send('Stop');
    expect(stop).toMatchObject({ decision: 'block', reason: expect.stringContaining('FINISH-JOB CONTINUE') });
    send('UserPromptSubmit', { prompt: stop.reason });
    expect(ledger().ownerDigests).toEqual(original);
    expect(fs.existsSync(path.join(root, '.claude/ralph-loop.local.md'))).toBe(false);
  });

  it('restores the live ledger at startup and allows an owner cancellation', () => {
    send('UserPromptSubmit', { prompt: assignment });
    expect(send('SessionStart', { source: 'resume' }).hookSpecificOutput.additionalContext).toContain('independent test');
    send('UserPromptSubmit', { prompt: 'Cancel this assignment.' });
    expect(ledger().status).toBe('CANCELLED');
    expect(send('Stop')).toEqual({});
  });

  it('denies patches targeting the shared ledger and leaves unrelated sessions alone', () => {
    send('UserPromptSubmit', { prompt: assignment });
    expect(send('PreToolUse', { tool_name: 'apply_patch', tool_input: { command: '*** Update File: .claude/finish-job/codex-test-session.json' } })).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' },
    });
    expect(send('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npx vitest run' } })).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' },
    });
    expect(codexHook({ hook_event_name: 'Stop', session_id: 'unrelated-session' })).toEqual({});
  });
});
