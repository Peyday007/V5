/**
 * Collects an incubation run's results from its workflow logs into the
 * program's evidence folder, so the capability report is computed from
 * recorded runs and never from memory.
 *
 *   npx tsx bench/engineering/collect.ts <run id> [<run id> …]
 *
 * Writes objectives/programs/autonomous-engineering/evidence/<run>-<job>.json:
 * { runId, jobId, jobName, sha, startedAt, lines: [{kind, ...json}] }.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = process.env['ENG_REPO'] ?? 'Peyday007/V5';
export const EVIDENCE_DIR = 'objectives/programs/autonomous-engineering/evidence';

function gh(path: string): string {
  return execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

export function parseLog(log: string): { kind: string; data: Record<string, unknown> }[] {
  const out: { kind: string; data: Record<string, unknown> }[] = [];
  // The workflow echoes its summary lines again as annotations; a record counts once.
  const seen = new Set<string>();
  for (const raw of log.split('\n')) {
    const line = raw.replace(/^\S+Z /, '').replace(/^##\[(error|warning|notice)\]/, '');
    const blocked = /^ENGINEERING-BLOCKED (.*)$/.exec(line);
    if (blocked) {
      out.push({ kind: 'BLOCKED', data: { reason: blocked[1]! } });
      continue;
    }
    const m = /^ENGINEERING-(RESULT|REVIEW|DELEGATION|SUMMARY|WATCH|SURVEY|SURVEY-SUMMARY|SURVEY-EVIDENCE|SURVEY-WARNING|ASSIGNMENT|EXPERIMENT|FOLLOW-UP|PARKED) (\{.*\})\s*$/.exec(line);
    if (!m) continue;
    if (seen.has(m[0])) continue;
    seen.add(m[0]);
    try {
      out.push({ kind: m[1]!, data: JSON.parse(m[2]!) as Record<string, unknown> });
    } catch {
      /* a truncated line is not evidence */
    }
  }
  return out;
}

function main(): void {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  for (const runId of process.argv.slice(2)) {
    const run = JSON.parse(gh(`repos/${REPO}/actions/runs/${runId}`)) as { head_sha: string; run_started_at: string; status: string };
    const jobs = (JSON.parse(gh(`repos/${REPO}/actions/runs/${runId}/jobs`)) as { jobs: { id: number; name: string; status: string; conclusion: string | null }[] }).jobs;
    for (const job of jobs.filter((j) => j.name.startsWith('engineer') || j.name === 'tick')) {
      if (job.status !== 'completed') {
        console.log(`skip ${runId}/${job.id}: ${job.status}`);
        continue;
      }
      const lines = parseLog(gh(`repos/${REPO}/actions/jobs/${job.id}/logs`));
      const file = join(EVIDENCE_DIR, `${runId}-${job.id}.json`);
      writeFileSync(file, `${JSON.stringify({ runId: Number(runId), jobId: job.id, jobName: job.name, conclusion: job.conclusion, sha: run.head_sha, startedAt: run.run_started_at, lines }, null, 1)}\n`);
      console.log(`${file}: ${lines.length} record(s)`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
