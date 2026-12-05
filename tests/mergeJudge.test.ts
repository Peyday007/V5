/**
 * The merge judge's plumbing (scripts/merge-judge.mjs, .github/workflows/merge-judge.yml): which changes it may
 * approve, and what it posts for each outcome.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module without type declarations
import { checkoutReader, extractVerdict, OVERSIGHT_CORE, protectedFiles, reviewFor, workflowHoldsCredentials } from '../scripts/merge-judge.mjs';

const OWNERS = fs.readFileSync('.github/CODEOWNERS', 'utf8');

describe('the merge judge never approves a change the owner must review', () => {
  it('finds code-owned paths with CODEOWNERS semantics', () => {
    const files = ['.github/workflows/deploy.yml', '.github/CODEOWNERS', 'scripts/merge-judge.mjs', 'docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'server/domain/engineeringTrial.ts', 'server/services/intent/x.ts', 'package-lock.json', 'server/domain/planner.ts', 'web/src/App.tsx', 'docs/other.md', 'scripts/admin.ts'];
    expect(protectedFiles(OWNERS, files)).toEqual(['.github/workflows/deploy.yml', '.github/CODEOWNERS', 'scripts/merge-judge.mjs', 'docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'server/domain/engineeringTrial.ts', 'server/services/intent/x.ts', 'scripts/admin.ts']);
  });
  it('every CODEOWNERS line names an owner (a pattern glued to its owner protects nothing)', () => {
    const bad = OWNERS.split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean).filter((l) => l.split(/\s+/).length < 2);
    expect(bad).toEqual([]);
    expect(fs.readFileSync('docs/engineering-trial/admin/CODEOWNERS', 'utf8').split('\n').filter((l) => !l.startsWith('#'))).toEqual(OWNERS.split('\n').filter((l) => !l.startsWith('#')));
  });
  it('posts a comment, never an approval, for an owner-reviewed change, a failed judge or a malformed answer', () => {
    const ok = { verdict: 'APPROVE', summary: 'fine', findings: [] };
    expect(reviewFor(ok, ['.github/CODEOWNERS'], 'success').event).toBe('COMMENT');
    expect(reviewFor(ok, [], 'failure').event).toBe('COMMENT');
    expect(reviewFor(extractVerdict({ result: 'APPROVE' }), [], 'success').event).toBe('COMMENT');
    expect(reviewFor(extractVerdict({ structured_output: { verdict: 'MERGE', summary: '', findings: [] } }), [], 'success').event).toBe('COMMENT');
  });
  it('approves only an APPROVE with no blocking finding', () => {
    expect(reviewFor({ verdict: 'APPROVE', summary: 's', findings: [{ severity: 'non-blocking', problem: 'nit' }] }, [], 'success').event).toBe('APPROVE');
    expect(reviewFor({ verdict: 'APPROVE', summary: 's', findings: [{ severity: 'blocking', problem: 'unwired' }] }, [], 'success').event).toBe('REQUEST_CHANGES');
    expect(reviewFor({ verdict: 'APPROVE', summary: 's', findings: [{ problem: 'no severity' }] }, [], 'success').event).toBe('REQUEST_CHANGES');
    expect(reviewFor({ verdict: 'REQUEST_CHANGES', summary: 's', findings: [] }, [], 'success').event).toBe('REQUEST_CHANGES');
  });
  it('the workflow runs from production, holds the judge token only in the protected environment, and executes nothing from the pull request', () => {
    const wf = fs.readFileSync('.github/workflows/merge-judge.yml', 'utf8');
    expect(wf).toMatch(/pull_request_target:/);
    expect(wf).toMatch(/schedule:/);
    expect(wf).not.toMatch(/^\s+pull_request:/m);
    expect(wf).toMatch(/^ {4}environment: production$/m);
    expect(wf).toMatch(/--setting-sources user/);
    expect(wf).toMatch(/--tools Read,Grep,Glob/);
    expect(wf).not.toMatch(/(npm (ci|install)(?! -g @anthropic-ai\/claude-code)|npx |node head\/|cd head)/);
    expect(wf).toMatch(/node trusted\/scripts\/merge-judge\.mjs/);
  });
});

describe('the production ruleset requires the judge on every merge', () => {
  it('one approval from someone other than the last pusher, code owners on owned paths; only an admin, by pull request, bypasses', () => {
    const r = JSON.parse(fs.readFileSync('docs/engineering-trial/admin/ruleset-production.json', 'utf8'));
    const pr = r.rules.find((x: { type: string }) => x.type === 'pull_request').parameters;
    expect(pr).toMatchObject({ required_approving_review_count: 1, require_code_owner_review: true, require_last_push_approval: true, dismiss_stale_reviews_on_push: true });
    expect(r.bypass_actors).toEqual([{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'pull_request' }]);
    expect(r.conditions.ref_name.include).toEqual(['refs/heads/production']);
  });
});

describe('review 8: the judge is the required code owner, confined, and never posts a credential', () => {
  it('a catch-all names the judge; owner-only lines override it, last match wins', async () => {
    // @ts-expect-error plain JavaScript module
    const { protectedFiles: pf } = await import('../scripts/merge-judge.mjs');
    // (Paths outside the oversight core, which is the owner's whatever the rules say.)
    const rules = '*  @brain-merge-judge @Peyday007\n/docs/area/  @Peyday007\n/docs/area/notes/  @brain-merge-judge @Peyday007\n';
    expect(pf(rules, ['docs/a.md', 'docs/area/x.md', 'docs/area/notes/n.md'])).toEqual(['docs/area/x.md']);
    expect(OWNERS.split('\n').find((l) => l && !l.startsWith('#'))).toMatch(/^\*\s+@tonycapecod @Peyday007$/);
  });
  it('the judge step is restricted to its directories and runs only for this repository\'s own pull requests', () => {
    const wf = fs.readFileSync('.github/workflows/merge-judge.yml', 'utf8');
    expect(wf).toMatch(/--restricted --disable-slash-commands/);
    expect(wf).toMatch(/\.head\.repo\.full_name == \$repo/);
    // A cancelled run never posts, and a review is posted only for the head that is still the head.
    expect(wf).not.toMatch(/always\(\)/);
    expect(wf).toMatch(/\[ "\$now" = "\$HEAD_SHA" \]/);
    expect(wf).toMatch(/@anthropic-ai\/claude-code@\d+\.\d+\.\d+/);
  });
  it('a review carrying a credential is withheld', async () => {
    // @ts-expect-error plain JavaScript module
    const { carriesSecret } = await import('../scripts/merge-judge.mjs');
    expect(carriesSecret('summary sk-ant-oat01-abcdefgh', ['sk-ant-oat01-abcdefgh'])).toBe(true);
    expect(carriesSecret('summary', ['sk-ant-oat01-abcdefgh', undefined, ''])).toBe(false);
    // A secret stored with a paste's line break is still found in the form the judge actually used.
    expect(carriesSecret(JSON.stringify({ body: 'leak sk-ant-oat01-abcdefgh' }), ['sk-ant-oat01-\nabcdefgh'])).toBe(true);
  });
  it('the secrets move holds its admin token in the environment, never at repository level', () => {
    const wf = fs.readFileSync('.github/workflows/secrets-to-environment.yml', 'utf8');
    expect(wf).toMatch(/'secret', 'delete', 'SECRETS_ADMIN_TOKEN', '--env', 'production'/);
    expect(fs.readFileSync('docs/engineering-trial/admin/OWNER-STEPS.md', 'utf8')).toMatch(/gh secret set SECRETS_ADMIN_TOKEN --env production/);
  });
});

describe('owner, 2026-12-05: the judge reviews enforcement improvements; independent oversight stays the owner\'s', () => {
  const repo = checkoutReader('.', '.');
  const workflows = fs.readdirSync('.github/workflows').filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`);

  it('ordinary enforcement and engineering changes are the judge\'s to approve', () => {
    const delegated = ['CLAUDE.md', '.claude/settings.json', '.claude/hooks/engineering-guard.mjs', '.claude/skills/finish-the-job/SKILL.md', 'scripts/finish.ts', 'scripts/test-impacted.mjs', 'scripts/engineering.ts', 'scripts/factory-release.ts', 'scripts/release-scan.ts', 'server/domain/engineering.ts', 'server/domain/instructionFidelity.ts', 'server/domain/deadlinePlan.ts', 'tests/finishJob.test.ts', 'tests/testingWorkflow.test.ts', 'package.json', 'package-lock.json', 'fly.toml', 'Dockerfile', 'objectives/programs/coordinator/LEDGER.md', 'docs/engineering-trial/REPORT-2026-12-05.md', 'docs/engineering-trial/CARRIER.md', 'docs/engineering-trial/CONTINUATION.md', 'docs/engineering-trial/README.md', '.github/workflows/postgres-suite.yml', '.github/workflows/postgres-impacted.yml', '.github/workflows/release-on-push.yml', '.github/workflows/production-guard.yml', '.github/workflows/bench.yml'];
    expect(protectedFiles(OWNERS, delegated, repo)).toEqual([]);
  });

  it('the judge itself, its criteria, CODEOWNERS, credentials, the owner\'s intents and the trial stay the owner\'s', () => {
    const kept = ['.github/CODEOWNERS', '.github/workflows/merge-judge.yml', 'scripts/merge-judge.mjs', 'tests/mergeJudge.test.ts', 'docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'docs/engineering-trial/admin/ruleset-production.json', 'docs/engineering-trial/ACCEPTANCE.md', 'docs/engineering-trial/JUDGE-BRIEF.md', 'docs/engineering-trial/REVIEW-3.md', '.github/actions/await-release/action.yml', '.github/workflows/deploy.yml', '.github/workflows/secrets-to-environment.yml', '.github/workflows/admin.yml', '.npmrc', '.mcp.json', 'scripts/admin.ts', 'scripts/fleet.sh', 'objectives/intents/registry.json', 'server/services/intent/registry.ts', 'scripts/intent.ts', 'scripts/engineering-trial.ts', 'server/domain/engineeringTrial.ts', 'tests/engineeringTrial.test.ts'];
    expect(protectedFiles(OWNERS, kept, repo)).toEqual(kept);
  });

  it('the oversight core stays the owner\'s even under a CODEOWNERS that delegated everything', () => {
    const core = ['.github/CODEOWNERS', '.github/workflows/merge-judge.yml', 'scripts/merge-judge.mjs', 'tests/mergeJudge.test.ts', 'docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'docs/engineering-trial/ACCEPTANCE.md', 'docs/engineering-trial/REVIEW-7.md', 'docs/engineering-trial/admin/OWNER-STEPS.md', '.github/actions/await-release/action.yml'];
    expect(protectedFiles('*  @tonycapecod @Peyday007\n', [...core, 'server/x.ts'], repo)).toEqual(core);
    expect(OVERSIGHT_CORE.length).toBeGreaterThan(0);
  });

  it('a delegated workflow becomes the owner\'s the moment either side would hold a credential', () => {
    const plain = 'on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi # production secrets are not read here\n';
    const f = '.github/workflows/postgres-suite.yml';
    const reader = (base: string | null, head: string | null) => (side: string) => (side === 'base' ? base : head);
    expect(protectedFiles(OWNERS, [f], reader(plain, plain))).toEqual([]);
    expect(protectedFiles(OWNERS, [f], reader(plain, plain.replace('echo hi', 'echo ${{ secrets.MERGE_JUDGE_TOKEN }}')))).toEqual([f]);
    expect(protectedFiles(OWNERS, [f], reader(plain, plain.replace('    runs-on', '    environment: production\n    runs-on')))).toEqual([f]);
    expect(protectedFiles(OWNERS, [f], reader(plain, plain.replace('on: push', 'on: pull_request_target')))).toEqual([f]);
    expect(protectedFiles(OWNERS, [f], reader(plain, plain.replace('echo hi', 'echo hi\n    secrets: inherit')))).toEqual([f]);
    // Removing a credential from a workflow that held one is the owner's too.
    expect(protectedFiles(OWNERS, [f], reader('jobs:\n  a:\n    environment: production\n', plain))).toEqual([f]);
    // A new workflow (absent on production) with a secret, and any workflow the judge cannot read, are the owner's.
    expect(protectedFiles(OWNERS, ['.github/workflows/new.yml'], reader(null, 'x: ${{ secrets.FLY_API_TOKEN }}'))).toEqual(['.github/workflows/new.yml']);
    expect(protectedFiles(OWNERS, [f])).toEqual([f]);
  });

  it('CODEOWNERS delegates no workflow that holds a credential, and every one it delegates holds none', () => {
    const delegatedNow = workflows.filter((w) => protectedFiles(OWNERS, [w], () => '').length === 0);
    expect(delegatedNow.sort()).toEqual(['.github/workflows/bench.yml', '.github/workflows/postgres-impacted.yml', '.github/workflows/postgres-suite.yml', '.github/workflows/production-guard.yml', '.github/workflows/release-on-push.yml']);
    for (const w of delegatedNow) expect(workflowHoldsCredentials(fs.readFileSync(w, 'utf8')), w).toBe(false);
    for (const w of workflows.filter((x) => !delegatedNow.includes(x))) expect(protectedFiles(OWNERS, [w], repo), w).toEqual([w]);
  });

  it('a path that escapes its checkout reads as absent', () => {
    expect(repo('head', '../../etc/passwd')).toBeNull();
    expect(repo('base', '.github/CODEOWNERS')).toContain('@tonycapecod');
  });

  it('the judge runs no delegated code: its script imports only Node built-ins, and it reads both checkouts for workflows', () => {
    const src = fs.readFileSync('scripts/merge-judge.mjs', 'utf8');
    const imports = [...src.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm), ...src.matchAll(/import\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(imports.every((m) => !!m && m.startsWith('node:')), imports.join(', ')).toBe(true);
    expect(fs.readFileSync('.github/workflows/merge-judge.yml', 'utf8')).toMatch(/merge-judge\.mjs protected trusted\/\.github\/CODEOWNERS case\/files\.txt trusted head > case\/protected\.txt/);
  });

  it('the brief\'s criteria cannot be widened from CLAUDE.md or the change, and weakening a check is blocking', () => {
    const brief = fs.readFileSync('docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'utf8');
    expect(brief).toMatch(/These criteria are this brief's alone/);
    expect(brief).toMatch(/A change that lets less work count as done is blocking/);
  });
});
