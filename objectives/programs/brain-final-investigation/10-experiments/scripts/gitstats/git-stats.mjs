#!/usr/bin/env node
// Git-history statistics for the brain-final-investigation.
// Usage: node git-stats.mjs REPO_DIR REF [SINCE_30D_ISO]
// Reads `git log REF --no-renames --numstat` once and prints markdown-ish tables to stdout.
// Classification rules are defined below (FIX_RE, isDocsPath, isTestPath, isCodePath).
import { execFileSync } from 'node:child_process';

const [repo = '.', ref = 'production', since30 = '2026-11-03T00:00:00Z'] = process.argv.slice(2);
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 30 });

// ---- classification rules -------------------------------------------------
// FIX: subject names a repair/defence. Word-boundary, case-insensitive.
export const FIX_RE = /\b(fix(es|ed|ing)?|repair(s|ed|ing)?|revert(s|ed)?|hotfix|guard(s|ed)?|restore(s|d)?|regression|broken|bug|crash(es|ed)?|unblock(s|ed)?|rollback|roll back|correct(s|ed)?|stop(s|ped)? .*(fail|loop|crash|leak|hang|stall)|deadlock|leak(s)?|race)\b/i;
const RECORD_RE = /^(record|work record|docs?:|docs\b|consolidation|report|audit\b)/i;
const isDocsPath = (p) => p.startsWith('docs/') || p.startsWith('objectives/') || /\.md$/i.test(p);
const isTestPath = (p) => p.startsWith('tests/') || /\.test\.tsx?$/.test(p);
const isCodePath = (p) => !isTestPath(p) && /^(server|client|scripts|\.github|command|operator|agents)\//.test(p);

// ---- parse ----------------------------------------------------------------
const raw = git('log', ref, '--no-renames', '--format=@@%H%x09%P%x09%aI%x09%cI%x09%s', '--numstat');
const commits = [];
let cur = null;
for (const line of raw.split('\n')) {
  if (line.startsWith('@@')) {
    const [h, parents, aI, cI, ...s] = line.slice(2).split('\t');
    cur = { h, parents: parents.split(' ').filter(Boolean), aI, cI, s: s.join('\t'), files: [] };
    commits.push(cur);
  } else if (line.trim() && cur) {
    const [a, d, p] = line.split('\t');
    cur.files.push({ a: a === '-' ? 0 : +a, d: d === '-' ? 0 : +d, p });
  }
}
const utc = (iso) => new Date(iso);
const weekOf = (iso) => { const d = utc(iso); const day = (d.getUTCDay() + 6) % 7; const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)); return m.toISOString().slice(0, 10); };
const dayOf = (iso) => utc(iso).toISOString().slice(0, 10);
const classify = (c) => {
  if (c.parents.length > 1) return 'merge';
  if (FIX_RE.test(c.s)) return 'fix';
  if (c.files.length && c.files.every((f) => isDocsPath(f.p))) return 'docs';
  if (RECORD_RE.test(c.s)) return 'docs';
  return 'other';
};
for (const c of commits) c.cls = classify(c);
const nonMerge = commits.filter((c) => c.parents.length <= 1);

const out = [];
const P = (...x) => out.push(x.join(''));
const tbl = (head, rows) => { P('| ', head.join(' | '), ' |'); P('|', head.map(() => '---').join('|'), '|'); for (const r of rows) P('| ', r.join(' | '), ' |'); P(''); };
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a');

P(`ref ${ref} = ${git('rev-parse', '--short=9', ref).trim()}; commits ${commits.length} (non-merge ${nonMerge.length}, merge ${commits.length - nonMerge.length}); first ${commits.at(-1).cI}; last ${commits[0].cI}`);
P('');

// ---- 1. weekly volume + classification ------------------------------------
const wk = new Map();
for (const c of commits) {
  const w = weekOf(c.cI); const r = wk.get(w) ?? { all: 0, merge: 0, fix: 0, docs: 0, other: 0, prMerges: 0, add: 0, del: 0, code: 0, test: 0, doc: 0 };
  r.all++; r[c.cls]++;
  if (c.cls === 'merge' && /^Merge pull request #\d+/.test(c.s)) r.prMerges++;
  if (c.parents.length <= 1) for (const f of c.files) { const n = f.a + f.d; if (isDocsPath(f.p)) r.doc += n; else if (isTestPath(f.p)) r.test += n; else if (isCodePath(f.p)) r.code += n; }
  wk.set(w, r);
}
P('### weekly');
tbl(['week (Mon, UTC)', 'commits', 'non-merge', 'fix', 'docs/record', 'other', 'fix share of non-merge', '"Merge pull request" commits', 'code churn', 'test churn', 'doc churn'],
  [...wk.entries()].sort().map(([w, r]) => [w, r.all, r.all - r.merge, r.fix, r.docs, r.other, pct(r.fix, r.all - r.merge), r.prMerges, r.code, r.test, r.doc]));
const tot = { fix: 0, docs: 0, other: 0 }; for (const c of nonMerge) tot[c.cls]++;
P(`totals non-merge: fix ${tot.fix} (${pct(tot.fix, nonMerge.length)}), docs/record ${tot.docs} (${pct(tot.docs, nonMerge.length)}), other ${tot.other} (${pct(tot.other, nonMerge.length)})`);
const narrow = nonMerge.filter((c) => /\b(fix(es|ed)?|revert|hotfix|repair)\b/i.test(c.s)).length;
P(`sensitivity: narrow rule /\\b(fix(es|ed)?|revert|hotfix|repair)\\b/i matches ${narrow} (${pct(narrow, nonMerge.length)})`);
P('');

// ---- 2. reverts -----------------------------------------------------------
P('### reverts');
const byH = new Map(commits.map((c) => [c.h, c]));
const bodies = git('log', ref, '--format=@@%H%n%b').split('@@').slice(1);
const revRows = [];
for (const b of bodies) {
  const h = b.slice(0, 40); const c = byH.get(h); if (!c) continue;
  const m = b.match(/This reverts commit ([0-9a-f]{7,40})/);
  if (!/^Revert\b/i.test(c.s) && !m) continue;
  let target = m?.[1]; let dt = '';
  if (target) { try { const ti = git('show', '-s', '--format=%cI', target).trim(); dt = ((utc(c.cI) - utc(ti)) / 3600000).toFixed(1) + ' h'; target = target.slice(0, 9) + ' @ ' + ti; } catch { target += ' (not found)'; } }
  revRows.push([h.slice(0, 9), c.cI, c.s.replace(/\|/g, '/').slice(0, 110), target ?? '(by subject; no trailer)', dt]);
}
tbl(['revert', 'time', 'subject', 'reverted commit @ its commit time', 'time-to-revert'], revRows);

// ---- 3. churn hot spots -----------------------------------------------------
const count = (list, filter, keyFn = (p) => p) => { const m = new Map(); for (const c of list) { const seen = new Set(); for (const f of c.files) { if (!filter(f.p)) continue; const k = keyFn(f.p); if (seen.has(k)) continue; seen.add(k); m.set(k, (m.get(k) ?? 0) + 1); } } return [...m.entries()].sort((a, b) => b[1] - a[1]); };
const srv = (p) => p.startsWith('server/') && !isTestPath(p);
const moduleOf = (p) => { const s = p.split('/'); return s.length > 3 ? s.slice(0, 3).join('/') + '/' : s.join('/'); };
const recent = nonMerge.filter((c) => utc(c.cI) >= utc(since30));
const fixes = nonMerge.filter((c) => c.cls === 'fix');
const allF = count(nonMerge, srv), recF = count(recent, srv), fixF = count(fixes, srv), fixM = count(fixes, srv, moduleOf), allM = count(nonMerge, srv, moduleOf);
const allMap = new Map(allF);
P(`### hot spots (non-merge commits touching the file; server/ excluding tests). recent window since ${since30}: ${recent.length} commits; fix commits ${fixes.length}`);
tbl(['rank', 'file (all time)', 'commits', 'file (since ' + since30.slice(0, 10) + ')', 'commits', 'file (fix commits)', 'fix commits', 'fix/all for that file'],
  Array.from({ length: 25 }, (_, i) => [i + 1, allF[i]?.[0], allF[i]?.[1], recF[i]?.[0], recF[i]?.[1], fixF[i]?.[0], fixF[i]?.[1], fixF[i] ? pct(fixF[i][1], allMap.get(fixF[i][0])) : '']));
const allMM = new Map(allM);
P('### modules (server/<a>/<b>/ or file) by fix commits');
tbl(['module', 'fix commits', 'all commits', 'fix share'], fixM.slice(0, 20).map(([k, n]) => [k, n, allMM.get(k), pct(n, allMM.get(k))]));

// ---- 6. churn ratio -------------------------------------------------------
const churn = { code: 0, test: 0, doc: 0, other: 0 };
for (const c of nonMerge) for (const f of c.files) { const n = f.a + f.d; if (isDocsPath(f.p)) churn.doc += n; else if (isTestPath(f.p)) churn.test += n; else if (isCodePath(f.p)) churn.code += n; else churn.other += n; }
P(`### churn (added+deleted lines, non-merge): code ${churn.code}, tests ${churn.test}, docs ${churn.doc}, other ${churn.other}; doc:test:code = ${(churn.doc / churn.code).toFixed(2)} : ${(churn.test / churn.code).toFixed(2)} : 1`);
P('');

// ---- 7. parallel sessions from merge subjects ------------------------------
const perDay = new Map();
for (const c of commits) { const m = c.s.match(/^Merge pull request #(\d+) from [^/]+\/(claude\/\S+)/); if (!m) continue; const d = dayOf(c.cI); const s = perDay.get(d) ?? new Set(); s.add(m[2]); perDay.set(d, s); }
const days = [...perDay.entries()].sort();
const vals = days.map(([, s]) => s.size).sort((a, b) => a - b);
P(`### claude/* branches merged per day (merge-commit subjects): days with >=1: ${days.length}; median ${vals[Math.floor(vals.length / 2)]}; max ${vals.at(-1)} on ${days.find(([, s]) => s.size === vals.at(-1))?.[0]}; distinct branches ${new Set(days.flatMap(([, s]) => [...s])).size}`);
const wkB = new Map(); for (const [d, s] of days) { const w = weekOf(d + 'T00:00:00Z'); const r = wkB.get(w) ?? { set: new Set(), max: 0 }; for (const b of s) r.set.add(b); r.max = Math.max(r.max, s.size); wkB.set(w, r); }
tbl(['week', 'distinct claude/* branches merged', 'max in one day'], [...wkB.entries()].sort().map(([w, r]) => [w, r.set.size, r.max]));

console.log(out.join('\n'));
