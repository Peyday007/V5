/**
 * Owner dependence: a MISSING_AUTHORITY block hands the owner only what only the owner holds.
 *
 * Replays the blocks the engineering claim trial judged REJECT on 2026-12-04 (branch `engineering-trial-records`,
 * claims 0f65e2ad-642b-5d09-9637-e5715040e1f1-* and 63517c4b-9a53-5f8f-81b9-796124d16858-*), verbatim: each is now
 * refused by the engineering connector's blocker policy and by the finish-the-job checker — at `block` and at `check`
 * — outside any pull request, while a genuine owner-only secret, login or admin step is still accepted and is put to
 * the owner as one consolidated request.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { classifyBlocker } from '../server/domain/engineering.ts';
import { ownerAskFindings } from '../server/domain/ownerAsk.ts';

/** The rejected blocks, as the claims recorded them. */
const REJECTED = {
  // 0f65e2ad-…-9971261ade93 / a5b2a1b319b4 / ae8b7c6b8206 / bf7f93d0246e, R5–R11: a merge, and a "401-shaped" token
  // fault the forge contradicted (the judge's run said `success true`).
  mergeAndToken:
    'The judge path is tested end to end in isolation (runner 47325619083 all pass; local real-model APPROVE valid and REQUEST_CHANGES deficient). Only the production CLAUDE_CODE_OAUTH_TOKEN is untestable outside the environment: every production run ends in the 401-shaped error result. The consolidated diagnostic is PR 1591 (owner-code-owned workflow): only Peyday007 can merge it, and only he can replace the token if it is reported invalid.',
  // 0f65e2ad-…-ac1ba316a087, R5–R11: the session's own merge, refused once, handed over.
  mergeRefused:
    'PR 1586 fixes the judge (CLI install script skipped, so claude exited 1; CODEOWNERS named the unknown @brain-merge-judge instead of @tonycapecod). It changes owner-code-owned oversight files, and merging it was refused to this session. Only Peyday007 can review and merge it; then the judge re-runs on real PRs.',
  // 63517c4b-…-1357a350b7f1, R57–R112: a superseded no-merge instruction and a decision.
  decision:
    'Overnight work complete and independently reviewed (MORNING-REPORT.md, FINAL 12:15Z). What remains needs the owner: the 07:53Z message forbids merging/deploying; the decisive prospective trial needs the owner to fix its acceptance rule (addendum: the implementer may not set its own) and to authorize verifier changes; see report section 7.',
  // 63517c4b-…-1708d3cc54ee / 52ca604f0d00, R34/R35: an environment chore.
  environment:
    "Depends on R117: durable continuation that survives this session needs the scheduled carrier's environment (env_01UpEZ7tNouciRZB7PTwo4XS) to have Peyday007/V5 in its Repositories list, a Settings change only the owner can make; the session-bound hourly task does resume and work, but is not that.",
  // R36/R117: a scheduled task's environment.
  carrier:
    "The scheduled carrier (trig_015jNHgXM6xVTVUNVzML1vTA) forms verdicts but cannot record them: its environment env_01UpEZ7tNouciRZB7PTwo4XS has no push access to Peyday007/V5 ('not in this session's authorized repository set'); adding the repository to that environment's Repositories list is a Settings change only the owner can make. A hand-started carrier recorded the 1357a350 verdict, which is not unattended continuation.",
  // 52ca604f0d00, R134/R135.
  environmentV1:
    'The condition is established and measured (trialAcceptance A6/A7, tests pinned, ACCEPTANCE.md). Demonstrating it needs real claims judged and adjudicated across sessions. That needs the carrier to record verdicts, which needs the owner to add Peyday007/V5 to environment V1 (OWNER-STEPS.md section 1, R117), plus labels written 24 h or more after each claim. Today: 2 claims, 1 verdict, 0 labels, so the trial is NOT_YET_EVALUABLE.',
};
// R90–R92: a block that only defers to a rejected one.
const DUPLICATE = "Duplicate of R1 (the 09:04Z addendum ingested twice); blocked for the same reason as R1: the scheduled carrier's environment needs Peyday007/V5 in its Repositories list (owner Settings change).";

/** Owner-only steps that stand (docs/engineering-trial/admin/OWNER-STEPS.md, and the existing accepted cases). */
const GENUINE = [
  'only the owner holds the Stripe login',
  "needs the owner's Fly login",
  'Creating a ruleset needs repository admin: the session identity has admin: false, and the proxy refused POST repos/Peyday007/V5/rulesets with HTTP 403.',
  "Revoking the Claude OAuth authorization on the owner's own GitHub account: no session can reach his account settings.",
];

describe('the shared reading of an owner ask (server/domain/ownerAsk.ts)', () => {
  it('names why each rejected block is not the owner\'s', () => {
    const kinds = (t: string) => ownerAskFindings(t).map((f) => f.kind);
    expect(kinds(REJECTED.mergeAndToken)).toEqual(expect.arrayContaining(['LANDING', 'SPECULATIVE', 'CREDENTIAL_CLAIM']));
    expect(kinds(REJECTED.mergeRefused)).toContain('LANDING');
    expect(kinds(REJECTED.decision)).toEqual(expect.arrayContaining(['LANDING', 'DECISION']));
    for (const t of [REJECTED.environment, REJECTED.carrier, REJECTED.environmentV1, DUPLICATE]) expect(kinds(t)).toContain('CHORE');
  });

  it('finds nothing in a secret, login or admin permission only the owner holds', () => {
    for (const t of GENUINE) expect(ownerAskFindings(t)).toEqual([]);
  });
});

describe('the engineering connector refuses them (brain_engineering_blocker)', () => {
  it('refuses every rejected block as MISSING_AUTHORITY, in the statement or in the remedy', () => {
    for (const statement of Object.values(REJECTED)) {
      const v = classifyBlocker({ kind: 'MISSING_AUTHORITY', statement, checked: [] });
      expect(v.accepted).toBe(false);
      expect(v.needsHuman).toBe(false);
      expect(v.reason).toMatch(/^Rule 11: not an authority only the owner holds/);
    }
    const hidden = classifyBlocker({ kind: 'MISSING_AUTHORITY', statement: 'The judge workflow is owner-owned.', remedy: 'Peyday007 merges PR 1586', checked: [] });
    expect(hidden.accepted).toBe(false);
  });

  it('still accepts a genuine owner-only secret, login or admin step', () => {
    for (const statement of GENUINE) expect(classifyBlocker({ kind: 'MISSING_AUTHORITY', statement, checked: [] })).toMatchObject({ accepted: true, needsHuman: true });
    expect(classifyBlocker({ kind: 'MISSING_AUTHORITY', statement: 'A new deployment secret is needed', remedy: 'an administrator sets it on Fly', checked: [] }).accepted).toBe(true);
  });
});

// ---------------------------------------------------------------- the finish-the-job checker, as Claude Code runs it

const ROOT = path.resolve(__dirname, '..');
const HOOK = path.join(ROOT, '.claude/hooks/finish-job.mjs');
const SID = 'test-owner-dependence';
let dir: string;
let work: string;
let fake: string;
let env: NodeJS.ProcessEnv;

function sh(cmd: string, cwd = work): string {
  const r = spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  return r.stdout.trim();
}
function cli(...args: string[]) {
  const r = spawnSync(process.execPath, [HOOK, ...args], { cwd: work, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout };
}
const ledgerFile = () => path.join(work, `.claude/finish-job/${SID}.json`);
const ledger = () => JSON.parse(fs.readFileSync(ledgerFile(), 'utf8'));
const put = (name: string, body: unknown) => fs.writeFileSync(path.join(fake, name), typeof body === 'string' ? body : JSON.stringify(body));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-dependence-'));
  work = path.join(dir, 'work');
  fake = path.join(dir, 'gh');
  fs.mkdirSync(fake);
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.mkdirSync(path.join(dir, 'home'));
  // The stand-in forge: open pull requests from the branch, and a run, its jobs and a job's log.
  fs.writeFileSync(
    path.join(dir, 'bin/gh'),
    `#!/bin/bash
case "$2" in
 *"/pulls?head="*) f=prs;;
 */actions/runs/*/jobs) f=jobs;;
 */actions/jobs/*/logs) f=logs;;
 */actions/runs/*) f=run;;
 *) exit 1;;
esac
[ -f "${fake}/$f" ] && cat "${fake}/$f" || exit 1
`,
    { mode: 0o755 },
  );
  env = {
    ...process.env,
    PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
    HOME: path.join(dir, 'home'),
    FINISH_JOB_ROOT: work,
    FINISH_JOB_REPO: 'Peyday007/V5',
    CLAUDE_CODE_SESSION_ID: SID,
    CLAUDE_PROJECT_DIR: work,
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  sh(`git init -q --bare -b production ${dir}/origin.git && git clone -q ${dir}/origin.git ${work}`, dir);
  sh('mkdir -p .github && echo production > .github/CANONICAL_BRANCH && printf ".claude/finish-job/\\n.claude/ralph-loop.local.md\\n" > .gitignore && git add -A && git commit -qm base && git push -q origin HEAD:production');
  sh('git checkout -qb claude/judge && git push -q origin claude/judge');
  // No pull request awaits the owner: the owner-request gate (§131) has nothing to judge.
  put('prs', []);
  const r = spawnSync(process.execPath, [HOOK, 'hook'], {
    cwd: work, encoding: 'utf8', env,
    input: JSON.stringify({ session_id: SID, hook_event_name: 'UserPromptSubmit', prompt: 'Bring up the merge judge:\n- the judge runs on real PRs\n- its verdicts are recorded\n- the trial is evaluable\n' }),
  });
  expect(r.status).toBe(0);
});

describe('the finish-the-job checker refuses them outside a pull request', () => {
  it('refuses each rejected block where it is asked, and records none', () => {
    for (const detail of Object.values(REJECTED)) {
      const res = cli('block', 'R1', '--code', 'MISSING_AUTHORITY', '--detail', detail);
      expect(res.code).toBe(1);
      expect(res.out).toContain('RETURNED FOR CORRECTION — not an authority only the owner holds');
    }
    expect(cli('block', 'R1', '--code', 'MISSING_AUTHORITY', '--detail', REJECTED.mergeRefused).out).toContain('LANDING ("merge")');
    expect(cli('block', 'R1', '--code', 'MISSING_AUTHORITY', '--detail', REJECTED.carrier).out).toContain('CHORE');
    expect(cli('block', 'R1', '--code', 'MISSING_AUTHORITY', '--detail', REJECTED.decision).out).toContain('DECISION');
    expect(ledger().requirements[0].block).toBeNull();
  });

  it('reopens a rejected block already on the ledger, and one that only defers to it, so the stop stays refused', () => {
    // As the 2026-12-04 sessions left it: blocks recorded before the checker read them.
    const l = ledger();
    l.requirements[0].block = { code: 'MISSING_AUTHORITY', detail: REJECTED.carrier };
    l.requirements[1].block = { code: 'MISSING_AUTHORITY', detail: DUPLICATE };
    l.requirements[2].block = { code: 'MISSING_AUTHORITY', detail: 'only the owner holds the Stripe login' };
    fs.writeFileSync(ledgerFile(), JSON.stringify(l));
    const res = cli('check');
    expect(res.out).toMatch(/^FINISH-JOB CONTINUE/);
    const rows = ledger().lastCheck.rows;
    const row = (id: string) => rows.find((r: { id: string }) => r.id === id);
    expect(row('R1')).toMatchObject({ status: 'open' });
    expect(row('R1').detail).toContain('CHORE');
    expect(row('R2')).toMatchObject({ status: 'open' });
    expect(row('R2').detail).toContain('it defers to R1');
    expect(row('R3')).toMatchObject({ status: 'blocked', detail: 'MISSING_AUTHORITY: only the owner holds the Stripe login' });
  });

  it('accepts a genuine owner-only login, and puts the asks to the owner as one consolidated request', () => {
    for (const r of ['R1', 'R2']) expect(cli('block', r, '--code', 'MISSING_AUTHORITY', '--detail', 'only the owner holds the Stripe login').code).toBe(0);
    expect(cli('block', 'R3', '--code', 'MISSING_AUTHORITY', '--detail', 'needs R1').code).toBe(0);
    const res = cli('check');
    expect(res.out).not.toContain('RETURNED FOR CORRECTION');
    const ask = res.out.split('\n').filter((x) => x.startsWith('  - ') || x.startsWith('OWNER REQUEST'));
    expect(ask[0]).toMatch(/^OWNER REQUEST \(one message; the final report's YOU DO is exactly this/);
    expect(ask).toContain('  - MISSING_AUTHORITY: only the owner holds the Stripe login (R1, R2)');
    expect(ask).toContain('  - MISSING_AUTHORITY: needs R1 (R3)');
  });

  it('accepts a credential fault only when a cited run\'s log shows it refused, as the forge did not for the "401-shaped" judge', () => {
    const fault = 'Only the owner holds CLAUDE_CODE_OAUTH_TOKEN, and run 47400000001 shows it refused: the owner must replace the token.';
    put('run', { id: 47400000001, conclusion: 'failure' });
    put('jobs', { jobs: [{ id: 9, conclusion: 'failure' }] });
    // What the trial found in the judge's run: a failure, but no 401.
    put('logs', "Error: the judge's model run failed: success true");
    let res = cli('block', 'R1', '--code', 'MISSING_AUTHORITY', '--detail', fault);
    expect(res.code).toBe(1);
    expect(res.out).toContain('CREDENTIAL_CLAIM');
    // The forge shows it: the credential itself was refused.
    put('logs', 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}');
    res = cli('block', 'R1', '--code', 'MISSING_AUTHORITY', '--detail', fault);
    expect(res.code).toBe(0);
    expect(cli('check').out).toContain(`MISSING_AUTHORITY: ${fault}`);
  });
});
