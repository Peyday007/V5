import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The hook is executable plain JavaScript.
import { codexHook } from '../.codex/hooks/finish-job.mjs';
// @ts-expect-error The existing finish ledger is executable plain JavaScript.
import { codexClaimOwner, hook, unfinishedReport } from '../.claude/hooks/finish-job.mjs';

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

  it('reports every owner row when a previous check covered only part of the assignment', () => {
    send('UserPromptSubmit', { prompt: '1. Implement the repair.\n2. Verify deployment.\n3. Verify the served revision.' });
    const checked = ledger();
    checked.lastCheck = { rows: [{ id: 'R1', status: 'done', detail: 'local test passed' }] };
    checked.requirements[1].block = { code: 'MISSING_AUTHORITY', detail: 'claimed unavailable' };
    const report = unfinishedReport(checked);
    expect(report.requirements).toMatchObject([
      { id: 'R1', status: 'locally_checked', returnedFinding: null },
      { id: 'R2', status: 'blocker_claimed', claimedBlocker: { detail: 'claimed unavailable' } },
      { id: 'R3', status: 'no_work_recorded', text: '3. Verify the served revision.' },
    ]);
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

  it('records a terminal claim from the real native Stop and does not record it twice', () => {
    send('UserPromptSubmit', { prompt: assignment });
    const checked = ledger();
    checked.status = 'DONE';
    checked.lastCheck = { at: new Date().toISOString(), word: 'DONE', rows: [] };
    fs.writeFileSync(path.join(root, '.claude/finish-job', `${session}.json`), JSON.stringify(checked));

    const repo = process.cwd();
    const nativeHook = path.join(root, '.codex/hooks/finish-job.mjs');
    fs.mkdirSync(path.dirname(nativeHook), { recursive: true });
    fs.copyFileSync(path.join(repo, '.codex/hooks/finish-job.mjs'), nativeHook);
    fs.symlinkSync(path.join(repo, '.claude/hooks'), path.join(root, '.claude/hooks'), 'dir');
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.copyFileSync(path.join(repo, 'scripts/engineering-trial.ts'), path.join(root, 'scripts/engineering-trial.ts'));
    fs.symlinkSync(path.join(repo, 'server'), path.join(root, 'server'), 'dir');
    fs.symlinkSync(path.join(repo, 'node_modules'), path.join(root, 'node_modules'), 'dir');
    const transcript = path.join(root, 'rollout.jsonl');
    fs.writeFileSync(transcript, [
      { type: 'session_meta', payload: { id: session } },
      { type: 'event_msg', timestamp: checked.lastCheck.at, payload: { type: 'user_message', message: assignment } },
    ].map((entry) => JSON.stringify(entry)).join('\n'));
    const store = path.join(root, 'trial');
    const stop = () => spawnSync(process.execPath, [nativeHook], {
      cwd: root,
      encoding: 'utf8',
      input: JSON.stringify({ hook_event_name: 'Stop', session_id: session, transcript_path: transcript }),
      env: { ...process.env, FINISH_JOB_ROOT: root, CODEX_THREAD_ID: session, ENGINEERING_TRIAL_STORE: store, ENGINEERING_TRIAL_OFFLINE: '1' },
      timeout: 20_000,
    });

    expect(stop()).toMatchObject({ status: 0, stdout: '{}' });
    expect(ledger()).toMatchObject({ status: 'DONE', trial: { last: expect.stringMatching(/^captured /) } });
    const claims = path.join(store, 'claims');
    const entries = fs.readdirSync(claims);
    expect(entries).toHaveLength(1);
    const claim = JSON.parse(fs.readFileSync(path.join(claims, entries[0]!, 'claim.json'), 'utf8'));
    expect(claim).toMatchObject({ sessionId: session, word: 'DONE', owner: [{ text: assignment }] });
    expect(stop()).toMatchObject({ status: 0, stdout: '{}' });
    expect(fs.readdirSync(claims)).toEqual(entries);
    expect(ledger().trial.captured).toHaveLength(1);

    fs.writeFileSync(path.join(claims, entries[0]!, 'verdict.json'), JSON.stringify({
      word: 'REJECT',
      findings: [{ requirementId: 'R1', status: 'NOT_MET', why: 'Verify the deployed revision.' }],
    }));
    const pending = ledger();
    delete pending.trial.returnPolledAt;
    fs.writeFileSync(path.join(root, '.claude/finish-job', `${session}.json`), JSON.stringify(pending));
    vi.stubEnv('ENGINEERING_TRIAL_STORE', store);
    const claudeStop = hook({ hook_event_name: 'Stop', session_id: session });
    expect(JSON.parse(claudeStop.out)).toMatchObject({
      decision: 'block', reason: expect.stringContaining('R1 NOT_MET: Verify the deployed revision.'),
    });
    expect(hook({ hook_event_name: 'Stop', session_id: session })).toEqual({});
    fs.writeFileSync(path.join(root, '.claude/finish-job', `${session}.json`), JSON.stringify(pending));
    expect(send('SessionStart', { source: 'resume' }).hookSpecificOutput.additionalContext)
      .toContain('R1 NOT_MET: Verify the deployed revision.');
    expect(ledger().status).toBe('ACTIVE');
  }, 45_000);
});

describe('Codex claims use the active native owner turns', () => {
  const digest = (text: string) => createHash('sha256').update(text.trim()).digest('hex');
  const header = (id: string) => ({ type: 'session_meta', payload: { id } });
  const event = (message: string, type = 'user_message') => ({ type: 'event_msg', timestamp: '2026-12-06T10:00:00Z', payload: { type, message } });
  const encode = (entries: object[]) => entries.map((entry) => JSON.stringify(entry)).join('\n');

  it('recovers the verbatim matched owner turns without accepting continuation feedback or assistant text', () => {
    const more = 'Verify the exact deployed SHA.';
    const jsonl = encode([header(session), event(assignment), event(more, 'agent_message'),
      event('FINISH-JOB CODEX CONTINUATION\nTry again.'), event(more), event(assignment)]);
    expect(codexClaimOwner(jsonl, session, [digest(assignment), digest(more)]).map((row: { text: string }) => row.text))
      .toEqual([assignment, more]);
    expect(codexClaimOwner(jsonl, 'someone-else', [digest(assignment)])).toEqual([]);
    expect(codexClaimOwner(jsonl, session, [digest(assignment), digest('missing')])).toEqual([]);
  });

  it('ignores malformed, pre-header, and scheduler events and refuses a conflicting session header', () => {
    const scheduled = 'Continuation run for the next scheduled repair.';
    const valid = encode([event(assignment), header(session), event(scheduled)]);
    expect(codexClaimOwner(valid, session, [digest(assignment)])).toEqual([]);
    expect(codexClaimOwner(valid, session, [digest(scheduled)])).toEqual([]);
    const interrupted = `${valid}\n{invalid json\n${encode([event(assignment)])}`;
    expect(codexClaimOwner(interrupted, session, [digest(assignment)])).toHaveLength(1);
    expect(codexClaimOwner(`${interrupted}\n${encode([header('other-session')])}`, session, [digest(assignment)])).toEqual([]);
  });
});
