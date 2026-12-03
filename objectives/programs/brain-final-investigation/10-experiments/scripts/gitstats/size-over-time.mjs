#!/usr/bin/env node
// System size at sampled dates (last first-parent commit of REF before each date).
// Usage: node size-over-time.mjs REPO_DIR REF DATE1 DATE2 ...   (dates as YYYY-MM-DD, sampled at 23:59:59Z)
// LOC = newline count of text files (`git grep -I -c '' <sha> -- <dir>`; binary files excluded).
import { execFileSync } from 'node:child_process';
const [repo, ref, ...dates] = process.argv.slice(2);
const git = (...a) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 30 }); } catch (e) { return e.stdout ?? ''; } };
const DIRS = ['server', 'client', 'tests', 'scripts', '.github', 'docs', 'objectives'];
const loc = (sha, dir) => git('grep', '-I', '-c', '', sha, '--', dir + '/').split('\n').filter(Boolean).reduce((s, l) => s + +l.split(':').at(-1), 0);
const tree = (sha, dir) => git('ls-tree', '-r', '-l', sha, '--', dir + '/').split('\n').filter(Boolean).map((l) => { const [meta, p] = l.split('\t'); return { p, size: +meta.trim().split(/\s+/)[3] || 0 }; });
const rows = [];
for (const d of dates) {
  const sha = git('rev-list', '-1', '--first-parent', `--before=${d}T23:59:59Z`, ref).trim();
  if (!sha) continue;
  const r = { date: d, sha: sha.slice(0, 9) };
  for (const dir of DIRS) r['loc:' + dir] = loc(sha, dir);
  r.sqliteMigrations = tree(sha, 'server/db/migrations').filter((f) => f.p.endsWith('.sql')).length;
  r.pgMigrations = tree(sha, 'server/db/pg-migrations').filter((f) => f.p.endsWith('.sql')).length;
  const all = git('ls-tree', '-r', '--name-only', sha).split('\n').filter(Boolean);
  r.testFiles = all.filter((p) => /\.test\.tsx?$/.test(p)).length;
  r.workflows = all.filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)).length;
  r.serverTsFiles = all.filter((p) => p.startsWith('server/') && /\.tsx?$/.test(p)).length;
  for (const dir of ['docs', 'objectives']) {
    const t = tree(sha, dir);
    r[dir + ':files'] = t.length;
    r[dir + ':md'] = t.filter((f) => f.p.endsWith('.md')).length;
    r[dir + ':MB'] = (t.reduce((s, f) => s + f.size, 0) / 1e6).toFixed(1);
  }
  r['CLAUDE.md lines'] = git('grep', '-c', '', sha, '--', 'CLAUDE.md').split(':').at(-1).trim();
  rows.push(r);
}
const keys = Object.keys(rows[0]);
console.log('| ' + keys.join(' | ') + ' |');
console.log('|' + keys.map(() => '---').join('|') + '|');
for (const r of rows) console.log('| ' + keys.map((k) => r[k]).join(' | ') + ' |');
