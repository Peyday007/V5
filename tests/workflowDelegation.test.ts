import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module without declarations
import { checkoutReader, protectedFiles, reviewFor } from '../scripts/merge-judge.mjs';

const owners = fs.readFileSync('.github/CODEOWNERS', 'utf8');
const repo = checkoutReader('.', '.');
const path = '.github/workflows/planning-eval.yml';
const read = (base: string | null, head: string | null) => (side: string) => side === 'base' ? base : head;
const ordinary = 'jobs:\n  evaluate:\n    environment: production\n    permissions:\n      contents: read\n    steps:\n      - env:\n          FLY_API_TOKEN: ${{ secrets.FLY_API_TOKEN }}\n        run: echo evaluation\n';

describe('workflow maintenance is reviewed without a routine owner handoff', () => {
  it.each(['planning-eval.yml', 'deploy.yml', 'closeout-report.yml'])('lets the existing judge review %s with its existing credential references', (name) => {
    const file = `.github/workflows/${name}`;
    const content = repo('base', file);
    expect(content).not.toBeNull();
    expect(protectedFiles(owners, [file], repo)).toEqual([]);
  });

  it('permits a run-script transport repair without creating approval', () => {
    expect(protectedFiles(owners, [path], read(ordinary, ordinary.replace('echo evaluation', 'echo compressed-evaluation')))).toEqual([]);
    expect(reviewFor({ verdict: 'ERROR', summary: 'inference unavailable', findings: [] }, [], 'failure').event).toBe('COMMENT');
    expect(reviewFor({ verdict: 'REQUEST_CHANGES', summary: 'new credential destination', findings: [{ severity: 'blocking', problem: 'Rule 4: credential exfiltration' }] }, [], 'success').event).toBe('REQUEST_CHANGES');
    expect(reviewFor({ verdict: 'REQUEST_CHANGES', summary: 'missing rule', findings: [{ severity: 'blocking', problem: 'credential exfiltration' }] }, [], 'success').event).toBe('COMMENT');
    expect(reviewFor({ verdict: 'APPROVE', summary: 'bounded repair', findings: [] }, [], 'success').event).toBe('APPROVE');
  });

  it.each([
    '${{ secrets.MERGE_JUDGE_TOKEN }}',
    '${{ secrets.SECRETS_ADMIN_TOKEN }}',
    '${{ secrets[env.TOKEN_NAME] }}',
    '${{ toJSON(secrets) }}',
    '${{ secrets }}',
    "run: echo ' # text'; echo ${{ secrets.MERGE_JUDGE_TOKEN }}",
    'secrets: inherit',
    'secrets: \"inherit\"',
    '${{ secrets.merge_judge_token }}',
    '${{ SECRETS[env.TOKEN_NAME] }}',
  ])('keeps access to independent review or bulk credentials owner-controlled: %s', (credential) => {
    const privileged = `${ordinary}\n${credential}\n`;
    expect(protectedFiles(owners, [path], read(ordinary, privileged))).toEqual([path]);
    expect(protectedFiles(owners, [path], read(privileged, ordinary))).toEqual([path]);
  });

  it('keeps the reviewer, authority administration and unreadable changes owner-controlled', () => {
    const root = ['.github/workflows/merge-judge.yml', '.github/workflows/admin.yml', '.github/workflows/fleet.yml', '.github/workflows/secrets-to-environment.yml', '.github/CODEOWNERS', 'scripts/merge-judge.mjs', 'docs/engineering-trial/MERGE-JUDGE-BRIEF.md'];
    expect(protectedFiles('* @tonycapecod @Peyday007\n', root, repo)).toEqual(root);
    expect(protectedFiles(owners, [path])).toEqual([path]);
    expect(protectedFiles(owners, [path], read(null, null))).toEqual([path]);
  });
});
