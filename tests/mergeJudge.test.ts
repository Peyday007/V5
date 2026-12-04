/**
 * The merge judge's plumbing (scripts/merge-judge.mjs, .github/workflows/merge-judge.yml): which changes it may
 * approve, and what it posts for each outcome.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module without type declarations
import { extractVerdict, protectedFiles, reviewFor } from '../scripts/merge-judge.mjs';

const OWNERS = fs.readFileSync('.github/CODEOWNERS', 'utf8');

describe('the merge judge never approves a change the owner must review', () => {
  it('finds code-owned paths with CODEOWNERS semantics', () => {
    const files = ['.github/workflows/deploy.yml', '.github/CODEOWNERS', 'scripts/merge-judge.mjs', 'docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'server/domain/engineeringTrial.ts', 'server/services/intent/x.ts', 'package-lock.json', 'server/domain/planner.ts', 'web/src/App.tsx', 'docs/other.md', 'scripts/admin.ts'];
    expect(protectedFiles(OWNERS, files)).toEqual(['.github/workflows/deploy.yml', '.github/CODEOWNERS', 'scripts/merge-judge.mjs', 'docs/engineering-trial/MERGE-JUDGE-BRIEF.md', 'server/domain/engineeringTrial.ts', 'server/services/intent/x.ts', 'package-lock.json', 'scripts/admin.ts']);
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
    const rules = '*  @brain-merge-judge @Peyday007\n/docs/engineering-trial/  @Peyday007\n/docs/engineering-trial/notes/  @brain-merge-judge @Peyday007\n';
    expect(pf(rules, ['docs/a.md', 'docs/engineering-trial/x.md', 'docs/engineering-trial/notes/n.md'])).toEqual(['docs/engineering-trial/x.md']);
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
