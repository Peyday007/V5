/**
 * False completion: a requirement closed by evidence that does not establish the owner's outcome.
 *
 * Each case replays a recorded one. The claim records are on the `engineering-trial-records` branch; the session's
 * evidence is in each claim's `sessionEvidence`, the independent judge's finding in its `verdict.json`:
 *
 *   - 0f65e2ad-642b-5d09-9637-e5715040e1f1-bf7f93d0246e (2026-12-04T21:03Z), the merge-judge assignment:
 *       R1 and R4 closed by `/tmp/claude-0/s/401414747830/scratchpad/verify-migration.sh` and `…/mig-run.sh` — scripts
 *       outside the repository that neither the checker nor the judge can read ("Whether the session reported this
 *       correctly cannot be observed", claim …-a3ecfdd22694);
 *       R3 "V1 has repository access" closed by `git ls-remote --exit-code origin refs/heads/production`, which passes
 *       in any clone of the repository;
 *       R2 and R7–R12 closed by `gh api …` readings of GitHub, every one of them "(cached for this tree)" — a reading of
 *       the world frozen on the commit it was first taken at.
 *   - docs/ENGINEERING-PROCESS-DIAGNOSIS-2026-12-03.md, "The premises, checked": any command that cannot meaningfully
 *     fail passes (`test -n x`, `ls`, a grep over a file the session wrote), and Factory's LIVE meant `/healthz`.
 *
 * The hook and CLI run as Claude Code spawns them, against a real git repository with an `origin` and a stand-in `gh`.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { finishGate, registryIntents } from '../scripts/intent.ts';

const HOOK = path.resolve(__dirname, '../.claude/hooks/finish-job.mjs');
const SID = 'false-completion';

let dir: string;
let work: string;
let env: NodeJS.ProcessEnv;

function sh(cmd: string, cwd = work): string {
  const r = spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  return r.stdout.trim();
}
const cli = (...args: string[]) => {
  const r = spawnSync(process.execPath, [HOOK, ...args], { cwd: work, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout };
};
const assign = (prompt: string) =>
  spawnSync(process.execPath, [HOOK, 'hook'], { cwd: work, encoding: 'utf8', env, input: JSON.stringify({ session_id: SID, hook_event_name: 'UserPromptSubmit', prompt }) });
const ledgerFile = () => path.join(work, `.claude/finish-job/${SID}.json`);
const ledger = () => JSON.parse(fs.readFileSync(ledgerFile(), 'utf8'));
const row = (out: string, id: string) => out.split('\n').find((l) => new RegExp(`\\] ${id}:`).test(l)) ?? '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'false-completion-'));
  work = path.join(dir, 'work');
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.mkdirSync(path.join(dir, 'home'));
  // The stand-in GitHub: `gh api …rulesets…` answers with whatever the ruleset's enforcement is now.
  fs.writeFileSync(path.join(dir, 'bin/gh'), `#!/bin/bash\ncase "$*" in\n *rulesets*) cat "${dir}/enforcement";;\n *) exit 1;;\nesac\n`, { mode: 0o755 });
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
  sh(
    'mkdir -p .github && echo production > .github/CANONICAL_BRANCH && echo "export const v = 1" > config.ts ' +
      '&& printf ".claude/finish-job/\\n.claude/ralph-loop.local.md\\n" > .gitignore && git add -A && git commit -qm base && git push -q origin HEAD:production',
  );
});

const OWNER = 'Owner configuration completed:\n\n- V1 has repository access.\n- Repository secrets migrated to production.\n- Both rulesets are active.\n';

describe('a command whose exit status cannot establish the outcome is not evidence', () => {
  it('claim …-bf7f93d0246e R1/R4: a script in the session\'s scratchpad is refused, at the door and in a ledger that already holds it', () => {
    assign(OWNER);
    const scratch = path.join(dir, 'scratchpad');
    fs.mkdirSync(scratch);
    fs.writeFileSync(path.join(scratch, 'verify-migration.sh'), '#!/bin/bash\necho "51 secret-reading jobs; unbound: []"\n', { mode: 0o755 });
    const script = path.join(scratch, 'verify-migration.sh');
    for (const cmd of [script, `bash ${script}`, '/tmp/claude-0/s/401414747830/scratchpad/mig-run.sh', `${script} && grep -q x config.ts`]) {
      const r = cli('evidence', 'R1', '--cmd', cmd);
      expect(r.code, cmd).toBe(1);
      expect(r.out).toContain('OUT_OF_TREE');
    }
    // The ledger that claim was captured from already carried it: it no longer passes, and the script is not run.
    const l = ledger();
    l.requirements[0].evidence.push({ kind: 'cmd', run: script });
    fs.writeFileSync(ledgerFile(), JSON.stringify(l));
    const out = cli('check').out;
    expect(row(out, 'R1')).toMatch(/\[OPEN\s*\] R1: .*refused as evidence — OUT_OF_TREE/);
    expect(out).not.toContain('51 secret-reading jobs');
  });

  it('claim …-bf7f93d0246e R3 and the diagnosis: existence, a listing, a bare fetch or a `;` that discards the test is refused', () => {
    assign(OWNER);
    for (const cmd of [
      'git ls-remote --exit-code origin refs/heads/production', // R3 "V1 has repository access"
      'test -n x', 'ls', 'ls config.ts', 'test -f config.ts', '[ -s config.ts ]', // the diagnosis's premises
      'curl -fsS https://northline-brain.fly.dev/healthz', // Factory LIVE = /healthz (diagnosis §4)
      'gh api repos/Peyday007/V5/pulls/1591/reviews --jq "[.[] | select(.user.login==\\"judge\\")]"', // a reading, no assertion
      'npx vitest run; ls', // a `;` sequence exits with its last command
      'ls || npx vitest run', // passes on the listing alone
      'bash -c "ls -la"',
    ]) {
      const r = cli('evidence', 'R1', '--cmd', cmd);
      expect(r.code, cmd).toBe(1);
      expect(r.out, cmd).toContain('NO_ASSERTION');
    }
    // What the same session also attached, and what can fail, is still evidence.
    for (const cmd of [
      'test "$(gh api repos/Peyday007/V5/rulesets/28783475 --jq .enforcement)" = active',
      'gh api repos/Peyday007/V5/rulesets/28783475 --jq .enforcement | grep -qx active',
      'npx vitest run tests/finishJob.test.ts -t "the owner is asked"',
      'ls && npx vitest run',
      'curl -fsS https://northline-brain.fly.dev/api/x | grep -q ready',
      'git diff --quiet origin/production HEAD -- config.ts',
    ]) expect(cli('evidence', 'R2', '--cmd', cmd).code, cmd).toBe(0);
    // An `--expect` found in any page is no probe.
    expect(cli('evidence', 'R3', '--http', 'https://northline-brain.fly.dev/', '--expect', 'ok').code).toBe(1);
  });

  it('the diagnosis: a grep over a file this assignment wrote is artifact evidence, never a test of behaviour', () => {
    assign('Fix the plan read:\n- make the read take under a minute\n- keep the API\n');
    sh('echo "export const fast = 1" > read.ts');
    expect(cli('evidence', 'R1', '--cmd', 'grep -q fast read.ts').code).toBe(0);
    expect(cli('evidence', 'R2', '--cmd', 'grep -q "v = 1" config.ts').code).toBe(0);
    const out = cli('check').out;
    expect(row(out, 'R1')).toContain('artifact evidence: reads only read.ts');
    expect(row(out, 'R2')).not.toContain('artifact evidence');
  });
});

describe('a result cached "for this tree" does not survive a change that invalidates it', () => {
  it('claim …-bf7f93d0246e R11: a reading of GitHub is taken afresh, so a ruleset switched off reopens the requirement', () => {
    assign(OWNER);
    fs.writeFileSync(path.join(dir, 'enforcement'), 'active\n');
    expect(cli('evidence', 'R3', '--cmd', 'gh api repos/Peyday007/V5/rulesets/28783475 --jq .enforcement | grep -qx active').code).toBe(0);
    expect(row(cli('check').out, 'R3')).toMatch(/\[DONE\s*\] R3/);
    fs.writeFileSync(path.join(dir, 'enforcement'), 'disabled\n');
    const out = row(cli('check').out, 'R3');
    expect(out).toMatch(/\[OPEN\s*\] R3/);
    expect(out).not.toContain('cached for this tree');
  });

  it('an uncommitted file changed again (the same `git status` line) is a different tree', () => {
    assign('Two things:\n- the value is right\n- nothing else\n');
    sh('echo "export const v = 2" > config.ts');
    const probe = "node -e \"process.exit(require('fs').readFileSync('config.ts','utf8').includes('v = 2') ? 0 : 1)\"";
    expect(cli('evidence', 'R1', '--cmd', probe).code).toBe(0);
    expect(row(cli('check').out, 'R1')).toMatch(/\[DONE\s*\] R1/);
    sh('echo "export const v = 3" > config.ts'); // still " M config.ts"
    expect(row(cli('check').out, 'R1')).toMatch(/\[OPEN\s*\] R1/);
    // An untracked file changed the same way.
    sh('git checkout -q config.ts && echo good > out.txt');
    const untracked = "node -e \"process.exit(require('fs').readFileSync('out.txt','utf8').trim() === 'good' ? 0 : 1)\"";
    expect(cli('evidence', 'R2', '--cmd', untracked).code).toBe(0);
    expect(row(cli('check').out, 'R2')).toMatch(/\[DONE\s*\] R2/);
    sh('echo bad > out.txt && touch -d "+1 minute" out.txt');
    expect(row(cli('check').out, 'R2')).toMatch(/\[OPEN\s*\] R2/);
  });
});

describe('work that reached no remote is not done', () => {
  for (const where of ['a detached HEAD', 'the local canonical branch']) {
    it(`a commit on ${where} that was never pushed holds the check open`, () => {
      assign('Ship the change:\n- set v to 2\n- keep the API\n');
      if (where === 'a detached HEAD') sh('git checkout -q --detach');
      sh('echo "export const v = 2" > config.ts && git commit -qam change');
      cli('evidence', 'R1', '--file', 'config.ts', '--contains', 'v = 2');
      cli('evidence', 'R2', '--file', 'config.ts', '--contains', 'export');
      let out = cli('check').out;
      expect(out).toMatch(/^FINISH-JOB CONTINUE/);
      expect(row(out, 'GIT-PUSH')).toMatch(/\[OPEN\s*\] GIT-PUSH: .*1 commit\(s\) .* on no remote/);
      sh('git push -q origin HEAD:production');
      out = cli('check').out;
      expect(out).toMatch(/^FINISH-JOB DONE/);
    });
  }
});

describe('the INTENT gate: naming production is not reading it (§128)', () => {
  const { intents } = registryIntents(path.resolve(__dirname, '..'));
  const ask = 'Show that the deployed site serves the release on production.';
  const proxy = (evidence: { kind: string; run?: string; url?: string }[]) =>
    finishGate({ requirements: [{ id: 'R1', text: ask, evidence }] }, intents, []).refusals.some((r) => r.startsWith('R1: asks for a production/live outcome'));
  it('a command that only names the production host or the live-proof script, and a local URL, are refused as proxies', () => {
    expect(proxy([{ kind: 'cmd', run: 'grep -q https://northline-brain.fly.dev docs/RESULT.md' }])).toBe(true);
    expect(proxy([{ kind: 'cmd', run: 'test -f scripts/intent-live-proof.mjs' }])).toBe(true);
    expect(proxy([{ kind: 'http', url: 'http://localhost:3000/api/plan' }])).toBe(true);
    expect(proxy([{ kind: 'http', url: 'http://127.0.0.1:8080/' }])).toBe(true);
    // A grep over a file the assignment wrote reaches the gate as a file (gateEvidence), never as a probe.
    expect(proxy([{ kind: 'file', run: 'grep -q https://northline-brain.fly.dev docs/RESULT.md' }])).toBe(true);
  });
  it('a request to production, or the live-proof script run, still demonstrates it', () => {
    expect(proxy([{ kind: 'cmd', run: 'curl -fsS https://northline-brain.fly.dev/api/plan | grep -q VIABLE' }])).toBe(false);
    expect(proxy([{ kind: 'cmd', run: 'node scripts/intent-live-proof.mjs 1 x' }])).toBe(false);
    expect(proxy([{ kind: 'http', url: 'https://northline-brain.fly.dev/api/plan' }])).toBe(false);
    expect(proxy([{ kind: 'http' }])).toBe(false);
  });
});
