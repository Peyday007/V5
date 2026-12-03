#!/usr/bin/env node
// Pull-request statistics from prs.json (written by fetch-prs.sh).
// Usage: node pr-stats.mjs DATA_DIR NOW_ISO
import { readFileSync } from 'node:fs';
const [dir, nowIso = new Date().toISOString()] = process.argv.slice(2);
const prs = JSON.parse(readFileSync(dir + '/prs.json', 'utf8'));
const FIX_RE = /\b(fix(es|ed|ing)?|repair(s|ed|ing)?|revert(s|ed)?|hotfix|guard(s|ed)?|restore(s|d)?|regression|broken|bug|crash(es|ed)?|unblock(s|ed)?|rollback|roll back|correct(s|ed)?|stop(s|ped)? .*(fail|loop|crash|leak|hang|stall)|deadlock|leak(s)?|race)\b/i;
const weekOf = (iso) => { const d = new Date(iso); const day = (d.getUTCDay() + 6) % 7; return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10); };
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a');
const tbl = (h, rows) => { console.log('| ' + h.join(' | ') + ' |'); console.log('|' + h.map(() => '---').join('|') + '|'); for (const r of rows) console.log('| ' + r.join(' | ') + ' |'); console.log(''); };
const kind = (p) => (p.head.startsWith('claude/') ? 'claude' : p.head.startsWith('factory/') ? 'factory' : 'other');

console.log(`PRs ${prs.length} (#${Math.min(...prs.map((p) => p.number))}..#${Math.max(...prs.map((p) => p.number))}); merged ${prs.filter((p) => p.merged_at).length}; closed unmerged ${prs.filter((p) => p.state === 'closed' && !p.merged_at).length}; open ${prs.filter((p) => p.state === 'open').length}`);
const byKind = {}; for (const p of prs) { const k = kind(p); byKind[k] ??= { n: 0, m: 0 }; byKind[k].n++; if (p.merged_at) byKind[k].m++; }
console.log('by head-branch prefix: ' + Object.entries(byKind).map(([k, v]) => `${k} ${v.n} (merged ${v.m})`).join('; '));
console.log('');

const wk = new Map();
const get = (w) => wk.get(w) ?? (wk.set(w, { opened: 0, merged: 0, closedUnmerged: 0, mergedFix: 0, mergedFactory: 0 }), wk.get(w));
for (const p of prs) {
  get(weekOf(p.created_at)).opened++;
  if (p.merged_at) { const r = get(weekOf(p.merged_at)); r.merged++; if (FIX_RE.test(p.title)) r.mergedFix++; if (kind(p) === 'factory') r.mergedFactory++; }
  else if (p.closed_at) get(weekOf(p.closed_at)).closedUnmerged++;
}
console.log('### PRs per week');
tbl(['week', 'opened', 'merged', 'merged with fix-class title', 'fix share', 'merged from factory/*', 'closed unmerged'],
  [...wk.entries()].sort().map(([w, r]) => [w, r.opened, r.merged, r.mergedFix, pct(r.mergedFix, r.merged), r.mergedFactory, r.closedUnmerged]));
const merged = prs.filter((p) => p.merged_at);
const mf = merged.filter((p) => FIX_RE.test(p.title)).length;
console.log(`merged fix-class titles: ${mf}/${merged.length} (${pct(mf, merged.length)})`);
console.log('');

console.log('### PRs whose title begins "Revert" or mentions rollback');
tbl(['PR', 'state', 'created', 'merged', 'head', 'title'], prs.filter((p) => /^revert|rollback|roll back/i.test(p.title)).map((p) => ['#' + p.number, p.merged_at ? 'merged' : p.state, p.created_at, p.merged_at ?? '', p.head, p.title.replace(/\|/g, '/').slice(0, 100)]));

// time open -> merged
const ttm = merged.map((p) => (new Date(p.merged_at) - new Date(p.created_at)) / 3600000).sort((a, b) => a - b);
const q = (a, f) => a[Math.min(a.length - 1, Math.floor(f * a.length))];
console.log(`open->merge hours: median ${q(ttm, 0.5).toFixed(2)}, p75 ${q(ttm, 0.75).toFixed(2)}, p90 ${q(ttm, 0.9).toFixed(2)}`);
console.log('');

// concurrency of claude/* PRs: open interval [created, merged|closed|now]
const iv = prs.filter((p) => kind(p) === 'claude').map((p) => [new Date(p.created_at).getTime(), new Date(p.merged_at ?? p.closed_at ?? nowIso).getTime(), p.head]);
const ev = iv.flatMap(([a, b]) => [[a, 1], [b, -1]]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
const dayMax = new Map(); let open = 0;
for (const [t, d] of ev) { open += d; const day = new Date(t).toISOString().slice(0, 10); dayMax.set(day, Math.max(dayMax.get(day) ?? 0, open)); }
// distinct claude/* heads merged per day and distinct claude/* heads with any PR activity per day
const mergedHeads = new Map();
for (const p of merged) if (kind(p) === 'claude') { const d = p.merged_at.slice(0, 10); (mergedHeads.get(d) ?? mergedHeads.set(d, new Set()).get(d)).add(p.head); }
console.log('### claude/* PR concurrency (max simultaneously open claude/* PRs in the day) and distinct claude/* heads merged that day, by week');
const wk2 = new Map();
for (const [d, m] of dayMax) { const w = weekOf(d + 'T00:00:00Z'); const r = wk2.get(w) ?? { maxOpen: 0, heads: new Set(), maxHeadsDay: 0 }; r.maxOpen = Math.max(r.maxOpen, m); wk2.set(w, r); }
for (const [d, s] of mergedHeads) { const w = weekOf(d + 'T00:00:00Z'); const r = wk2.get(w) ?? { maxOpen: 0, heads: new Set(), maxHeadsDay: 0 }; for (const h of s) r.heads.add(h); r.maxHeadsDay = Math.max(r.maxHeadsDay, s.size); wk2.set(w, r); }
tbl(['week', 'max open claude/* PRs at once', 'distinct claude/* heads merged', 'max distinct heads merged in one day'], [...wk2.entries()].sort().map(([w, r]) => [w, r.maxOpen, r.heads.size, r.maxHeadsDay]));
const top = [...mergedHeads.entries()].sort((a, b) => b[1].size - a[1].size).slice(0, 5);
console.log('top days by distinct claude/* heads merged: ' + top.map(([d, s]) => `${d}=${s.size}`).join(', '));
const top2 = [...dayMax.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
console.log('top days by max simultaneously open claude/* PRs: ' + top2.map(([d, n]) => `${d}=${n}`).join(', '));
