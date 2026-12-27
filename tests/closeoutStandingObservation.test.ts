import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SYSTEM_COMMERCIAL_PROJECT_ID as project } from '../server/domain/systemCommercialScope.ts';

const workflow = readFileSync('.github/workflows/closeout-report.yml', 'utf8');
const fullReport = workflow.split('      - name: Report\n')[1]!.split('      # Annotations')[0]!;
const script = fullReport.slice(fullReport.indexOf('        run: |\n') + '        run: |\n'.length)
  .replace(/^ {10}/gm, '');
// Actual serving revision from successful Closeout 52140525183, job 161228170515.
// The standing-yield stdout below is controlled, not a captured successor or claim.
const revision = 'f17ecc7d69f1215dd53883c907fd37f714cbb5b4';
const key = createHash('sha256').update(`closeout-standing-yield-v1\n${revision}\n${project}\n`).digest('hex');
const packet = 'orc_08694634789b4fe28f2a';
const packetKey = '35e1877a8c21dfd5a7b91205bb42283298bf4243faecf074bdbeb322ddde7f6c';
const launch = { projectId: project, candidateId: null, slots: null, eligible: false };
const scan = { round: { id: 'irn_controlled', purpose: 'SCAN', state: 'HARVESTED', openedAt: '2026-12-14T09:55:40.054Z', nodeId: 'ind_controlled', bucketId: 'quick-new-rule', number: 1 }, candidate: null, mission: null, eligible: false };
const bootstrap = {
  round: { id: 'irn_bootstrap', purpose: 'BOOTSTRAP', state: 'HARVESTED', openedAt: '2026-12-14T09:55:40.054Z' },
  candidate: null,
  mission: null,
};
const standing = [
  `SERVING_REVISION ${revision}`, `GB2 serving revision ${revision}`,
  `GB2_LAUNCH ${JSON.stringify(launch)}`, `GB2_SCAN ${JSON.stringify(scan)}`,
  `GB2_BOOTSTRAP ${JSON.stringify(bootstrap)}`, 'GOALS: OK',
].join('\n') + '\n';
const packetLines = [
  `SERVING_REVISION ${revision}`,
  'PACKET-REPORT: OK status=COMPLETE_WITH_GAPS claimable=0 synth=1 audits=1 bytes=10370',
].join('\n') + '\n';

function read(env: NodeJS.ProcessEnv = {}, output = standing) {
  const dir = mkdtempSync(join(tmpdir(), 'standing-yield-closeout-'));
  try {
    writeFileSync(join(dir, 'fly.toml'), 'app = "brain-fixture"\n');
    writeFileSync(join(dir, 'fixture-output'), output);
    writeFileSync(join(dir, 'flyctl'), [
      '#!/bin/bash', 'printf "%s\n" "$*" > invoked',
      'cmd="${6}"',
      // Invoke only the existing revision-gated shell, replacing a fixed
      // read command with local captured/controlled stdout. No remote calls.
      'cmd="$(printf "%s" "$cmd" | sed -e \'s|sh /app/scripts/goals.sh inventory standing-yield --project prj_10cb43246ad64cc1acaf|cat fixture-output; exit "$FIXTURE_EXIT"|\' -e \'s|sh /app/scripts/packet-report.sh --orchestration orc_08694634789b4fe28f2a|cat fixture-output; exit "$FIXTURE_EXIT"|\')"',
      'case "$cmd" in *"/app/"*) exit 97;; esac',
      'bash -c "$cmd"',
    ].join('\n'), { mode: 0o755 });
    const result = spawnSync('bash', ['-e', '-c', script], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, IN_WHAT: 'standing-yield',
        IN_PROJECT: project, IN_REF: '', IN_CAMPAIGN: '', EXPECTED_REVISION: revision, OBSERVATION_KEY: key,
        BRAIN_REVISION: revision, FIXTURE_EXIT: '0', GITHUB_REF: 'refs/heads/production',
        GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', ...env },
    });
    return { ...result, invoked: existsSync(join(dir, 'invoked')) ? readFileSync(join(dir, 'invoked'), 'utf8') : null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('exact standing-yield read in existing Closeout workflow', () => {
  it('routes a distinct correlated reserved-project observation and keeps output data inert', () => {
    const result = read({}, standing.replace('GB2_SCAN ', '::notice title=fake::fake\nGB2_SCAN '));
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.invoked).toContain(`sh /app/scripts/goals.sh inventory standing-yield --project ${project}`);
    expect(result.invoked).toContain('BRAIN_DATABASE_POOL_SIZE=1');
    expect(result.stdout).toContain(`CLOSEOUT-STANDING-OBSERVATION: OK key=${key} revision=${revision} project=${project} run=42 attempt=1`);
    const token = /::stop-commands::([a-z0-9-]+)\n/.exec(result.stdout)?.[1];
    expect(token).toBeTruthy();
    expect(result.stdout.split(`::${token}::\n`)[0]).toContain('::notice title=fake::fake');
    expect(result.stdout.split(`::${token}::\n`)[1]).not.toContain('::notice title=fake::fake');
  });

  it.each([
    { OBSERVATION_KEY: '' }, { EXPECTED_REVISION: '' }, { EXPECTED_REVISION: 'b'.repeat(40) },
    { OBSERVATION_KEY: packetKey }, { GITHUB_REF: 'refs/heads/feature' },
    { IN_PROJECT: 'prj_wrong' }, { IN_PROJECT: '' }, { IN_REF: packet }, { IN_CAMPAIGN: 'fcp_wrong' },
  ])('refuses unbound, wrong scope, or wrong revision-key inputs before SSH (%j)', (env) => {
    const result = read(env);
    expect(result.status).not.toBe(0);
    expect(result.invoked).toBeNull();
  });

  it('rejects stale image before the read', () => {
    const result = read({ BRAIN_REVISION: 'b'.repeat(40) });
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain('GB2_LAUNCH');
    expect(result.stdout).not.toContain('CLOSEOUT-STANDING-OBSERVATION: OK');
  });

  it.each([
    standing.replace(`GB2 serving revision ${revision}`, 'GB2 serving revision UNKNOWN'),
    standing.replace(`SERVING_REVISION ${revision}`, `SERVING_REVISION ${'b'.repeat(40)}`),
    standing.replace('GOALS: OK', 'GOALS: FAILED'),
    standing + 'GOALS: OK\n',
    standing.replace('GB2_SCAN ' + JSON.stringify(scan), 'GB2_SCAN {"error":"SCAN_LINEAGE_READ_FAILED"}'),
    standing.replace('GB2_SCAN ' + JSON.stringify(scan), 'GB2_SCAN {'),
    standing.replace('GB2_SCAN ' + JSON.stringify(scan), ''),
    standing.replace(project, 'prj_other'),
    standing.replace('"slots":null', '"slots":{"error":"STANDING_SLOT_READ_FAILED"}'),
    standing.replace('"eligible":false', '"eligible":{"error":"LAUNCH_ELIGIBILITY_READ_FAILED"}'),
    standing.replace('"candidateId":null', '"candidateId":"rcn_unrelated"'),
    standing.replace('"candidate":null', '"candidate":42'),
    standing.replace('"number":1', '"number":true'),
    standing.replace('"mission":null', '"mission":{"id":"rms_missing"}'),
    standing.replace('"candidate":null', '"candidate":{"id":"rcn_missing","state":"DONE"}'),
    standing.replace('"nodeId":"ind_controlled"', '"unboundNodeId":"ind_controlled"'),
    standing.replace('"candidate":null,"mission":null',
      '"candidate":{"id":"rcn_controlled","state":"DONE","missionSpecPresent":true},' +
      '"mission":{"id":"rms_controlled","state":"DONE","orchestrationId":"orc_controlled","packet":null}'),
  ])('rejects incomplete, failed or mixed stdout without a correlated receipt', (output) => {
    const result = read({}, output);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain('CLOSEOUT-STANDING-OBSERVATION: OK');
  });

  it('requires clean transport even when all stdout is present', () => {
    const result = read({ FIXTURE_EXIT: '1' });
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain('CLOSEOUT-STANDING-OBSERVATION: OK');
  });

  it('a genuinely empty scan is a valid observation, not an accepted opportunity', () => {
    const result = read({}, standing.replace('GB2_SCAN ' + JSON.stringify(scan), 'GB2_SCAN null'));
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain('GB2_SCAN null');
  });

  it('preserves the actual terminal packet marker and key from the captured completed closeout', () => {
    const result = read({ IN_WHAT: 'packet', IN_REF: packet, IN_PROJECT: '', OBSERVATION_KEY: packetKey }, packetLines);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain(`CLOSEOUT-OBSERVATION: OK key=${packetKey} revision=${revision} packet=${packet} run=42 attempt=1`);
    expect(result.stdout).not.toContain('CLOSEOUT-STANDING-OBSERVATION:');
  });
});
