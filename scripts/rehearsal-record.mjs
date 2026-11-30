#!/usr/bin/env node
/**
 * The research-to-plan rehearsal's pass/fail record (§125): runs the three rehearsal files with REHEARSAL_RECORD_DIR set,
 * then renders each stage's JSON — inputs, calculations, revision identities, review records — into one Markdown file.
 *
 *   npm run rehearsal -- [--out docs/rehearsals/RESEARCH-TO-PLAN-REHEARSAL.md] [--render-only <dir>]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const out = flag('--out') ?? 'docs/rehearsals/RESEARCH-TO-PLAN-REHEARSAL.md';
let dir = flag('--render-only');
const FILES = ['positive', 'comparable', 'negatives'];
if (!dir) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-record-'));
  const run = spawnSync('npx', ['vitest', 'run', '--reporter=default', '--reporter=json', `--outputFile.json=${path.join(dir, 'vitest.json')}`, ...FILES.map((f) => `tests/rehearsal${f[0].toUpperCase()}${f.slice(1)}.test.ts`)], { stdio: 'inherit', env: { ...process.env, REHEARSAL_RECORD_DIR: dir } });
  if (run.status !== 0) console.error(`rehearsal files exited ${run.status}; rendering what was recorded`);
}

const money = (c) => (typeof c === 'number' ? `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
const pct = (x) => (typeof x === 'number' ? `${(x * 100).toFixed(2)}%` : '—');
const j = (v) => '```json\n' + JSON.stringify(v, null, 2) + '\n```';
const lines = [
  '# Research-to-plan rehearsal — pass/fail record',
  '',
  `Generated ${new Date().toISOString()} by \`npm run rehearsal\` (§125). Every world is an isolated, migrated database; the outside`,
  'world is labelled synthetic fixtures (`https://synthetic.rehearsal.test/…`); nothing here is a real business, buyer,',
  'payment or success record, and nothing was written to the real goal. A pass shows the machinery constructs a qualifying',
  'plan when sufficient evidence exists — not that the real goal has that evidence.',
  '',
];
let total = 0;
let passed = 0;
for (const f of FILES) {
  const file = path.join(dir, `${f}.json`);
  if (!fs.existsSync(file)) { lines.push(`## ${f}: NO RECORD (the file did not finish)`, ''); continue; }
  for (const s of JSON.parse(fs.readFileSync(file, 'utf8'))) {
    total += 1;
    if (s.pass) passed += 1;
    lines.push(`## ${s.pass ? 'PASS' : 'FAIL'} — ${s.stage}`, '');
    const d = s.detail;
    const a = d.accepted?.arithmetic ?? d.lastAttempt?.arithmetic ?? d.accepted?.arithmetic;
    if (a) lines.push(`Schedule: ${a.orders} orders × ${money(a.priceCents)} = ${money(a.grossCents)} gross; fixed ${money(a.fixedCents)} + delivery ${money(a.deliveryCents)} + fees ${money(a.feeCents)} = ${money(a.totalCents)}; ${a.contactsPerDay}/day to day ${a.lastContactDay} (${a.contacts} contacts), delivered day ${a.deliveryDay}, settled day ${a.settlesDay}.`, '');
    const lb = d.accepted?.lowerBound ?? d.lastAttempt?.lowerBound ?? d.childLowerBound ?? d.lowerBound;
    if (lb !== undefined) lines.push(`Whole-plan lower bound (Brain's forecast): ${pct(lb)} against 90.00% required${d.recheck ? ' — before the change' : ''}.`, '');
    if (d.recheck) lines.push(`Re-check after the change: revision ${d.recheck.revisionId}, financial status ${d.recheck.status}; ${(d.recheck.reasons ?? d.recheck.problems ?? []).concat(d.recheck.gaps ?? []).slice(0, 3).join('; ')}.`, '');
    lines.push('<details><summary>record</summary>', '', j(d), '', '</details>', '');
  }
}
// A failed stage records nothing of its own, so the test run's verdict is the authority: each failed test is a FAIL stage.
const report = path.join(dir, 'vitest.json');
if (fs.existsSync(report)) {
  for (const file of JSON.parse(fs.readFileSync(report, 'utf8')).testResults ?? []) {
    for (const t of file.assertionResults ?? []) {
      if (t.status === 'passed') continue;
      total += 1;
      lines.push(`## FAIL — ${t.title}`, '', '```', (t.failureMessages ?? []).join('\n').slice(0, 4000), '```', '');
    }
  }
} else {
  lines.push('## FAIL — the test run left no report, so a failed stage cannot be ruled out', '');
  total += 1;
}
lines.splice(7, 0, `**${passed} of ${total} stages pass.**`, '');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, lines.join('\n'));
console.log(`${passed}/${total} stages pass — written to ${out}`);
process.exit(passed === total && total > 0 ? 0 : 1);
