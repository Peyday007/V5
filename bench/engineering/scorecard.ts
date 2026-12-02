/**
 * The comparative scorecard across Brain's existing systems (release 02, §14), computed from recorded runs only.
 *
 *   npx tsx bench/engineering/scorecard.ts [--write]
 *
 * Reads the evidence folder (survey, assignment and experiment records collected from workflow logs) and prints
 * one row per system: responsibilities and their status, discoveries (independent / already known), experiments
 * resolved, assignments dispatched, verified corrections, failed repairs, remaining material defects and an
 * estimated remaining duration. `--write` appends the snapshot to SCORECARD.md with the change since the previous
 * snapshot, so earlier readings are kept, never rewritten.
 */
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVIDENCE_DIR } from './collect.ts';

interface Line {
  kind: string;
  data: Record<string, unknown>;
}
interface Evidence {
  runId: number;
  jobName: string;
  startedAt: string;
  lines: Line[];
}

export interface Row {
  system: string;
  run: number | null;
  responsibilities: number;
  fulfilled: number;
  partial: number;
  notFulfilled: number;
  untested: number;
  independent: number;
  known: number;
  experimentsResolved: number;
  experimentsDiverged: number;
  dispatched: number;
  verified: number;
  failed: number;
  remaining: number;
  estimateHours: number;
}

/** The latest survey of each system and every assignment/experiment record from that survey's job, as rows. */
export function scorecard(evidence: Evidence[], concurrency = 4): Row[] {
  const surveys = evidence.filter((e) => e.lines.some((l) => l.kind === 'SURVEY')).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.runId - b.runId);
  const latest = new Map<string, { e: Evidence; d: Record<string, unknown> }>();
  for (const e of surveys) for (const l of e.lines) if (l.kind === 'SURVEY' && l.data['understood']) latest.set(String(l.data['name']), { e, d: l.data });
  const rows: Row[] = [];
  for (const [system, { e, d }] of latest) {
    const counts = (d['counts'] ?? {}) as Record<string, number>;
    const disc = (d['discoveries'] ?? {}) as Record<string, number>;
    const mine = e.lines.filter((l) => (l.kind === 'ASSIGNMENT' || l.kind === 'EXPERIMENT') && l.data['system'] === system);
    const assignments = mine.filter((l) => l.kind === 'ASSIGNMENT').map((l) => l.data);
    const experiments = mine.filter((l) => l.kind === 'EXPERIMENT').map((l) => l.data);
    const results = (a: Record<string, unknown>) => (Array.isArray(a['results']) ? (a['results'] as { outcome: string }[]) : []);
    const defects = assignments.filter((a) => a['route'] !== 'EXPERIMENT');
    const verified = defects.filter((a) => results(a).some((r) => r.outcome === 'VERIFIED')).length;
    const failed = defects.filter((a) => results(a).some((r) => r.outcome === 'FAILED')).length;
    const open = assignments.filter((a) => !results(a).some((r) => r.outcome === 'VERIFIED'));
    const minutes = open.reduce((m, a) => m + (Number(a['estimatedMinutes']) || 0), 0);
    rows.push({
      system,
      run: e.runId,
      responsibilities: Object.values(counts).reduce((a, b) => a + b, 0),
      fulfilled: counts['FULFILLED'] ?? 0,
      partial: counts['PARTIAL'] ?? 0,
      notFulfilled: counts['NOT_FULFILLED'] ?? 0,
      untested: counts['UNTESTED'] ?? 0,
      independent: disc['independent'] ?? 0,
      known: disc['known'] ?? 0,
      experimentsResolved: experiments.filter((x) => x['status'] !== 'NOT_DETERMINABLE').length,
      experimentsDiverged: experiments.filter((x) => x['status'] === 'DIVERGES').length,
      dispatched: defects.filter((a) => /DISPATCHED/.test(String(a['progress']))).length,
      verified,
      failed,
      remaining: defects.length - verified,
      estimateHours: Math.round((minutes / concurrency / 60) * 10) / 10,
    });
  }
  return rows.sort((a, b) => a.system.localeCompare(b.system));
}

export function table(rows: Row[], previous: Map<string, Row> = new Map()): string {
  const delta = (now: number, was: number | undefined) => (was === undefined || was === now ? `${now}` : `${now} (${now - was >= 0 ? '+' : ''}${now - was})`);
  const head = '| system | responsibilities | fulfilled / partial / not / untested | discovered (independent / known) | experiments resolved (diverged) | dispatched | verified corrections | failed repairs | remaining defects | est. remaining h |';
  const lines = rows.map((r) => {
    const p = previous.get(r.system);
    return `| ${r.system} | ${r.responsibilities} | ${r.fulfilled} / ${r.partial} / ${r.notFulfilled} / ${r.untested} | ${delta(r.independent, p?.independent)} / ${delta(r.known, p?.known)} | ${r.experimentsResolved} (${r.experimentsDiverged}) | ${delta(r.dispatched, p?.dispatched)} | ${delta(r.verified, p?.verified)} | ${r.failed} | ${delta(r.remaining, p?.remaining)} | ${r.estimateHours} |`;
  });
  return [head, `|${'---|'.repeat(10)}`, ...lines].join('\n');
}

function loadEvidence(dir = EVIDENCE_DIR): Evidence[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Evidence);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = scorecard(loadEvidence());
  const file = 'objectives/programs/autonomous-engineering/SCORECARD.md';
  const previous = new Map<string, Row>();
  if (existsSync(file)) {
    const m = /<!-- rows (.*) -->\s*$/.exec(readFileSync(file, 'utf8').trim());
    if (m) for (const r of JSON.parse(m[1]!) as Row[]) previous.set(r.system, r);
  }
  const out = table(rows, previous);
  console.log(out);
  if (process.argv.includes('--write')) {
    appendFileSync(file, `\n\n## Snapshot ${new Date().toISOString()}\n\nComputed by \`bench/engineering/scorecard.ts\` from the survey runs in \`evidence/\`; parentheses show the change since the previous snapshot.\n\n${out}\n\n<!-- rows ${JSON.stringify(rows)} -->\n`);
  }
}
