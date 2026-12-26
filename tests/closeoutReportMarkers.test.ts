import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The closeout report decides success by grepping the command's output for a
 * marker. A marker of `.` matches any output at all — a stack trace included —
 * so on 2026-10-13 a `campaigns` read that died on `ECHECKOUTTIMEOUT` before
 * printing a row went green. Every marker must be a line only success prints.
 */
describe('closeout-report markers', () => {
  const text = readFileSync('.github/workflows/closeout-report.yml', 'utf8');
  const markers = [...text.matchAll(/marker='([^']*)'/g)].map((m) => m[1]!);

  it('reads every marker the workflow declares', () => {
    expect(markers.length).toBeGreaterThanOrEqual(12);
  });

  it('declares no marker that a failure would also match', () => {
    for (const marker of markers) {
      expect(marker, `marker '${marker}'`).not.toBe('.');
      expect(marker.length, `marker '${marker}'`).toBeGreaterThan(3);
      for (const failure of [
        'PACKET-REPORT: FAILED',
        'DatabaseConfigurationError: Brain is configured for Postgres but could not reach',
      ]) {
        expect(new RegExp(marker, 'm').test(failure), `marker '${marker}' on '${failure}'`).toBe(false);
      }
    }
  });
});

describe('correlated Closeout packet observation', () => {
  const workflow = readFileSync('.github/workflows/closeout-report.yml', 'utf8');
  const fullReport = workflow.split('      - name: Report\n')[1]!.split('      # Annotations')[0]!;
  const script = fullReport.slice(fullReport.indexOf('        run: |\n') + '        run: |\n'.length)
    .replace(/^ {10}/gm, '');
  const revision = 'a'.repeat(40);
  const packet = 'orc_packet';
  const key = createHash('sha256').update(`closeout-packet-v1\n${revision}\n${packet}\n`).digest('hex');

  function runReport(env: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'closeout-observer-'));
    try {
      writeFileSync(join(dir, 'fly.toml'), 'app = "brain-fixture"\n');
      writeFileSync(join(dir, 'packet.sh'), [
        'printf "PACKET READ\n"',
        'printf "SERVING_REVISION %s\n" "${ATTESTED_REVISION:-$BRAIN_REVISION}"',
        'printf "PACKET-REPORT: OK status=READY claimable=2 synth=1 audits=0 bytes=123\n"',
        'if [ -n "$EXTRA_PACKET_LINE" ]; then printf "%s\n" "$EXTRA_PACKET_LINE"; fi',
        'exit "$PACKET_EXIT"',
      ].join('\n'));
      const fly = `flyctl() { bash -c "$(printf '%s' "$6" | sed 's|/app/scripts/packet-report.sh|./packet.sh|')"; }`;
      return spawnSync('bash', ['-e', '-c', `${fly}\n${script}`], {
        cwd: dir, encoding: 'utf8',
        env: { ...process.env, IN_WHAT: 'packet', IN_REF: packet, IN_CAMPAIGN: '', IN_PROJECT: '',
          EXPECTED_REVISION: revision, OBSERVATION_KEY: key, BRAIN_REVISION: revision, ATTESTED_REVISION: '',
          PACKET_EXIT: '0', EXTRA_PACKET_LINE: '', GITHUB_REF: 'refs/heads/production', GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '2', ...env },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('attests to the revision, packet and run only after a successful exact packet report', () => {
    const result = runReport();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain(`CLOSEOUT-OBSERVATION: OK key=${key} revision=${revision} packet=${packet} run=42 attempt=2`);
  });

  it.each([
    { BRAIN_REVISION: 'b'.repeat(40) },
    { OBSERVATION_KEY: 'b'.repeat(64) },
    { OBSERVATION_KEY: '' },
    { IN_REF: 'orc_different' },
    { GITHUB_REF: 'refs/heads/feature' },
  ])('refuses mismatched handoff inputs or image before reading the packet (%j)', (env) => {
    const result = runReport(env);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toMatch(/PACKET READ|CLOSEOUT-OBSERVATION: OK/);
  });

  it.each([
    { PACKET_EXIT: '1' },
    { ATTESTED_REVISION: 'b'.repeat(40) },
    { EXTRA_PACKET_LINE: 'PACKET-REPORT: FAILED' },
    { EXTRA_PACKET_LINE: 'SERVING_REVISION ' + revision },
  ])(
    'requires a successful transport and exact packet marker (%j)', (env) => {
      const result = runReport(env);
      expect(result.status).not.toBe(0);
      expect(result.stdout).toContain('PACKET READ');
      expect(result.stdout).not.toContain('CLOSEOUT-OBSERVATION: OK');
    },
  );

  it('suppresses workflow commands from packet text until the trusted receipt is emitted', () => {
    const forged = '::notice title=closeout observation::fake';
    const result = runReport({ EXTRA_PACKET_LINE: forged });
    expect(result.status).toBe(0);
    const token = /::stop-commands::([a-z0-9-]+)\n/.exec(result.stdout)?.[1];
    expect(token).toBeTruthy();
    const output = result.stdout.split(`::${token}::\n`);
    expect(output[0]).toContain(forged);
    expect(output[1]).toContain('::notice title=closeout observation::CLOSEOUT-OBSERVATION: OK');
    expect(output[1]).not.toContain(forged);
  });

  it('keeps legacy packet reporting available without a handoff key', () => {
    const result = runReport({ EXPECTED_REVISION: '', OBSERVATION_KEY: '', BRAIN_REVISION: 'b'.repeat(40) });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain('PACKET-REPORT: OK');
    expect(result.stdout).not.toContain('CLOSEOUT-OBSERVATION:');
  });
});
