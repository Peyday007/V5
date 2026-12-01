#!/usr/bin/env node
// The production evidence for the instruction-fidelity control plane (§128): reads the log of an Admin workflow run
// that executed `intent show` or `intent demonstrate` against production, and exits non-zero unless that run succeeded
// and printed every expected line. Opens no database. A Dispatch diagnose run (read-only by construction, §129) is
// accepted the same way, marked by its own `DIAGNOSE:` line rather than `ADMIN: OK`.
// Usage: node scripts/intent-live-proof.mjs <run id> <pattern> [<pattern> …]
import { execFileSync } from 'node:child_process';

const [run, ...patterns] = process.argv.slice(2);
if (!run) {
  console.error('usage: node scripts/intent-live-proof.mjs <run id> <pattern> …');
  process.exit(2);
}
const repo = process.env.GITHUB_REPOSITORY ?? 'Peyday007/V5';
const api = (path) => execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 << 20 });
const runInfo = JSON.parse(api(`repos/${repo}/actions/runs/${run}`));
const MARKER = { Admin: 'ADMIN: OK', 'Dispatch diagnose': 'DIAGNOSE: ' }[runInfo.name];
if (!MARKER) fail(`run ${run} is "${runInfo.name}", not the production Admin or Dispatch diagnose workflow`);
if (runInfo.conclusion !== 'success') fail(`run ${run} concluded ${runInfo.conclusion}`);
let log = '';
for (const job of JSON.parse(api(`repos/${repo}/actions/runs/${run}/jobs`)).jobs) {
  try {
    log += api(`repos/${repo}/actions/jobs/${job.id}/logs`);
  } catch {
    /* a job without a log adds nothing */
  }
}
if (!log.includes(MARKER)) fail(`run ${run} printed no ${MARKER.trim()}`);
for (const p of patterns) if (!new RegExp(p).test(log)) fail(`run ${run} lacks: ${p}`);
console.log(`run ${run}: production printed every expected line`);

function fail(why) {
  console.error(why);
  process.exit(1);
}
