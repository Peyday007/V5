#!/usr/bin/env node
// Workflow-run statistics from runs-<file>.json (fetch-runs.sh) + prs.json + the local git repo.
// Usage: node runs-stats.mjs DATA_DIR REPO_DIR REF NOW_ISO
//   Part A: Deploy and Postgres suite per week (all events / canonical branch).
//   Part B: Deploy red streaks; PR merge -> first successful Deploy containing the merge.
//   Part C: scheduled runs vs the cron in the workflow file now (window = since the cron line last changed, max 30 d).
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const [dir, repo, ref = 'production', nowIso = new Date().toISOString()] = process.argv.slice(2);
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 30 });
const load = (f) => JSON.parse(readFileSync(`${dir}/runs-${f}.json`, 'utf8')).sort((a, b) => a.created_at.localeCompare(b.created_at));
const weekOf = (iso) => { const d = new Date(iso); const day = (d.getUTCDay() + 6) % 7; return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10); };
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a');
const tbl = (h, rows) => { console.log('| ' + h.join(' | ') + ' |'); console.log('|' + h.map(() => '---').join('|') + '|'); for (const r of rows) console.log('| ' + r.join(' | ') + ' |'); console.log(''); };
const q = (a, f) => (a.length ? a[Math.min(a.length - 1, Math.floor(f * a.length))] : NaN);
const hrs = (ms) => (ms / 3600000).toFixed(2);

function weekly(name, runs, canonicalOnly) {
  const rs = canonicalOnly ? runs.filter((r) => r.head_branch === ref) : runs;
  const wk = new Map();
  for (const r of rs) { const w = weekOf(r.created_at); const x = wk.get(w) ?? { n: 0, success: 0, failure: 0, cancelled: 0, other: 0 }; x.n++; x[['success', 'failure', 'cancelled'].includes(r.conclusion) ? r.conclusion : 'other']++; wk.set(w, x); }
  console.log(`### ${name} runs per week (${canonicalOnly ? 'head_branch=' + ref : 'all branches'}; ${rs.length} runs ${rs[0]?.created_at}..${rs.at(-1)?.created_at})`);
  tbl(['week', 'runs', 'success', 'failure', 'cancelled', 'other/in-progress', 'failure rate = failure/(success+failure)'],
    [...wk.entries()].sort().map(([w, x]) => [w, x.n, x.success, x.failure, x.cancelled, x.other, pct(x.failure, x.success + x.failure)]));
  const t = rs.reduce((s, r) => ((s[r.conclusion] = (s[r.conclusion] ?? 0) + 1), s), {});
  console.log(`totals: ${JSON.stringify(t)}; failure rate ${pct(t.failure ?? 0, (t.success ?? 0) + (t.failure ?? 0))}; events ${JSON.stringify(rs.reduce((s, r) => ((s[r.event] = (s[r.event] ?? 0) + 1), s), {}))}`);
  console.log('');
}

const deploy = load('deploy.yml');
const pg = load('postgres-suite.yml');
weekly('Deploy', deploy, false);
weekly('Deploy', deploy, true);
weekly('Postgres suite', pg, true);
for (const f of ['postgres-impacted.yml', 'release-on-push.yml']) if (existsSync(`${dir}/runs-${f}.json`)) weekly(f, load(f), false);

// ---- red streaks on the canonical branch (cancelled runs skipped, they neither break nor extend a streak)
const dp = deploy.filter((r) => r.head_branch === ref && r.conclusion && r.conclusion !== 'cancelled');
const streaks = []; let s = null;
for (const r of dp) {
  if (r.conclusion === 'failure') { s ??= { first: r, n: 0, shas: new Set() }; s.n++; s.last = r; s.shas.add(r.head_sha); }
  else if (r.conclusion === 'success') { if (s) { s.greenAt = r.updated_at; s.greenRun = r.id; streaks.push(s); } s = null; }
}
if (s) streaks.push(s);
streaks.sort((a, b) => b.n - a.n);
console.log(`### Deploy red streaks on ${ref} (consecutive failed runs, cancelled ignored): ${streaks.length} streaks; top 10 by length`);
tbl(['failed runs', 'distinct SHAs', 'first failed run', 'first failure at', 'next success run', 'green again at', 'red duration (h)'],
  streaks.slice(0, 10).map((x) => [x.n, x.shas.size, x.first.id, x.first.created_at, x.greenRun ?? '(still red)', x.greenAt ?? '', hrs(new Date(x.greenAt ?? nowIso) - new Date(x.first.created_at))]));
const byDur = [...streaks].sort((a, b) => (new Date(b.greenAt ?? nowIso) - new Date(b.first.created_at)) - (new Date(a.greenAt ?? nowIso) - new Date(a.first.created_at)));
console.log('longest by duration: ' + byDur.slice(0, 5).map((x) => `${x.first.created_at} -> ${x.greenAt} (${hrs(new Date(x.greenAt ?? nowIso) - new Date(x.first.created_at))} h, ${x.n} failed runs, first run ${x.first.id})`).join('; '));
console.log('');

// ---- merge -> first successful canonical Deploy whose head contains the merge (first-parent index order)
const fp = git('rev-list', '--first-parent', '--reverse', ref).trim().split('\n');
const idx = new Map(fp.map((h, i) => [h, i]));
const okDeploys = deploy.filter((r) => r.head_branch === ref && r.conclusion === 'success' && idx.has(r.head_sha)).map((r) => ({ ...r, i: idx.get(r.head_sha) }));
const prs = JSON.parse(readFileSync(`${dir}/prs.json`, 'utf8')).filter((p) => p.merged_at && p.base === ref);
const lat = []; let notOnFp = 0, never = 0; const wkLat = new Map();
for (const p of prs) {
  const i = idx.get(p.merge_commit_sha); if (i === undefined) { notOnFp++; continue; }
  const d = okDeploys.find((r) => r.created_at >= p.merged_at && r.i >= i);
  if (!d) { never++; continue; }
  const h = (new Date(d.updated_at) - new Date(p.merged_at)) / 3600000; lat.push(h);
  const w = weekOf(p.merged_at); (wkLat.get(w) ?? wkLat.set(w, []).get(w)).push(h);
}
lat.sort((a, b) => a - b);
console.log(`### merge -> successful Deploy completion (PRs merged into ${ref}: ${prs.length}; measured ${lat.length}; merge commit not on first-parent chain ${notOnFp}; no later successful Deploy containing it ${never})`);
console.log(`hours: median ${q(lat, 0.5).toFixed(2)}, p75 ${q(lat, 0.75).toFixed(2)}, p90 ${q(lat, 0.9).toFixed(2)}, max ${lat.at(-1)?.toFixed(1)}`);
tbl(['week merged', 'PRs measured', 'median h', 'p90 h'], [...wkLat.entries()].sort().map(([w, a]) => { a.sort((x, y) => x - y); return [w, a.length, q(a, 0.5).toFixed(2), q(a, 0.9).toFixed(2)]; }));

// ---- scheduled runs vs cron
const expand = (field, max) => field.split(',').flatMap((part) => { const [rng, step = '1'] = part.split('/'); const [lo, hi] = rng === '*' ? [0, max - 1] : rng.includes('-') ? rng.split('-').map(Number) : [Number(rng), part.includes('/') ? max - 1 : Number(rng)]; const o = []; for (let v = lo; v <= hi; v += Number(step)) o.push(v); return o; });
const fires = (cron, from, to) => { const [mi, ho] = cron.split(/\s+/); const M = expand(mi, 60), H = new Set(expand(ho, 24)); let n = 0; const t = new Date(from); t.setUTCMinutes(0, 0, 0); for (; t < to; t.setUTCHours(t.getUTCHours() + 1)) { if (!H.has(t.getUTCHours())) continue; for (const m of M) { const f = new Date(t); f.setUTCMinutes(m); if (f >= from && f < to) n++; } } return n; };
console.log('### scheduled runs vs cron (cron = expression(s) in the file at REF; window starts when a cron line last changed in git, capped at 30 days)');
const rows = [];
const now = new Date(nowIso);
for (const f of ['agentrx.yml', 'cheap-lane.yml', 'engineering-cycle.yml', 'engineering-watch.yml', 'evolution-eval.yml', 'expansion-outreach.yml', 'factory-release.yml', 'integrations.yml', 'launch.yml', 'neighbor-card.yml', 'production-guard.yml']) {
  if (!existsSync(`${dir}/runs-${f}.json`)) continue;
  const path = `.github/workflows/${f}`;
  const crons = [...git('show', `${ref}:${path}`).matchAll(/cron:\s*'([^']+)'/g)].map((m) => m[1]);
  const changed = new Date(git('log', '-1', '--format=%cI', '-G', 'cron:', ref, '--', path).trim());
  const from = new Date(Math.max(changed, now - 30 * 86400000));
  const sched = load(f).filter((r) => r.event === 'schedule' && new Date(r.created_at) >= from && new Date(r.created_at) < now);
  const exp = crons.reduce((s, c) => s + fires(c, from, now), 0);
  const gaps = sched.map((r, i) => (i ? (new Date(r.created_at) - new Date(sched[i - 1].created_at)) / 60000 : null)).filter((x) => x !== null).sort((a, b) => a - b);
  rows.push([f, crons.join(' ; '), from.toISOString().slice(0, 16), exp, sched.length, pct(sched.length, exp), gaps.length ? q(gaps, 0.5).toFixed(0) : '', gaps.length ? gaps.at(-1).toFixed(0) : '']);
}
tbl(['workflow', 'cron(s)', 'window start (UTC)', 'expected fires', 'scheduled runs observed', 'delivered', 'median gap (min)', 'max gap (min)'], rows);

// ---- runs per SHA (canonical branch) and success duration
for (const [name, runs] of [['Deploy', deploy], ['Postgres suite', pg]]) {
  const r = runs.filter((x) => x.head_branch === ref); const m = new Map();
  for (const x of r) (m.get(x.head_sha) ?? m.set(x.head_sha, []).get(x.head_sha)).push(x.conclusion);
  const shas = [...m.keys()];
  const failThenOk = shas.filter((s) => { const a = m.get(s); /* ascending by created_at */ const i = a.indexOf('failure'); return i >= 0 && a.indexOf('success', i) > i; }).length;
  const dur = r.filter((x) => x.conclusion === 'success' && x.run_started_at).map((x) => (new Date(x.updated_at) - new Date(x.run_started_at)) / 60000).sort((a, b) => a - b);
  console.log(`${name} on ${ref}: runs ${r.length}, distinct SHAs ${shas.length}, SHAs with >1 run ${shas.filter((s) => m.get(s).length > 1).length}, SHAs with >1 success ${shas.filter((s) => m.get(s).filter((c) => c === 'success').length > 1).length}, SHAs failed-then-succeeded ${failThenOk}; successful run wall time (min) median ${q(dur, 0.5).toFixed(1)} p90 ${q(dur, 0.9).toFixed(1)}`);
}
console.log('');

// ---- scheduled runs per ISO week, all time
console.log('### scheduled runs per week (event=schedule)');
const sw = new Map(); const names = [];
for (const f of ['production-guard.yml', 'factory-release.yml', 'cheap-lane.yml', 'evolution-eval.yml', 'engineering-cycle.yml', 'launch.yml', 'integrations.yml']) {
  if (!existsSync(`${dir}/runs-${f}.json`)) continue; names.push(f);
  for (const r of load(f).filter((x) => x.event === 'schedule')) { const w = weekOf(r.created_at); const o = sw.get(w) ?? {}; o[f] = (o[f] ?? 0) + 1; sw.set(w, o); }
}
tbl(['week', ...names], [...sw.entries()].sort().map(([w, o]) => [w, ...names.map((n) => o[n] ?? '')]));
