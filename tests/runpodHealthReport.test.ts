import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('runs the scheduled health report through the deployed shell wrapper without running the full goal report', () => {
  const folder = mkdtempSync(join(tmpdir(), 'runpod-health-report-'));
  try {
    const output = execFileSync('sh', ['scripts/runpod-report.sh', '--hours', '1', '--health-only'], {
      env: {
        ...process.env,
        BRAIN_DATA_DIR: folder,
        BRAIN_DB_PATH: join(folder, 'brain.db'),
        BRAIN_DATABASE_PROVIDER: 'sqlite',
        BRAIN_STORAGE_PROVIDER: 'local',
        BRAIN_RUNPOD_API_KEY: '',
        BRAIN_RUNPOD_POD_ID: '',
      },
      encoding: 'utf8',
      timeout: 45_000,
    });
    expect(output).toContain('FREE-LANE RESEARCH JOBS, last 1h');
    expect(output).toContain('GOAL_STORED_COUNT 0 (historical readings only; NOT_RECOMPUTED; not current plan approval)');
    expect(output).toMatch(/^RUNPOD-REPORT: HEALTH_OK$/m);
    expect(output).not.toMatch(/^RUNPOD-REPORT: OK$/m);
    expect(output).not.toMatch(/^RUNPOD_GOAL_OPENINGS /m);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 60_000);
