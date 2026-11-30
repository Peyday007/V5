/**
 * Compare two ways a research worker reads its sources, on the same fragments
 * and the same URLs (§126):
 *
 *   baseline — what `brain_fetch_source` did before: one network read per URL
 *              per fragment, the whole text returned into the worker's context;
 *   saved    — the saved-source store: each URL read once and reused by every
 *              later fragment while fresh, concurrent requests joined, and only
 *              the sentences bearing on the fragment's question returned.
 *
 * Usage:
 *   npx tsx scripts/research-toolkit-bench.ts --case bench/researchToolkit/case.json --out <dir>
 *
 * The case file names fragments as { id, query, urls[] } and optionally
 * `mustRetain` — passages a worker quoted from the full text — which are then
 * checked against what the saved route showed it. Output: `<out>/report.json`
 * plus each baseline text and each saved excerpt set, so a person can read
 * exactly what each worker would have seen. It reads public pages and writes
 * only to its own throwaway database under <out>.
 */
import fs from 'node:fs';
import path from 'node:path';
import { closeDatabase, initDatabase } from '../server/db/database.ts';
import { readSource } from '../server/services/sources/access.ts';
import { readSourceSaved, resetSavedReadStats, savedReadStats } from '../server/services/sources/snapshots.ts';
import { excerptsFor, figuresIn, compareFigures } from '../server/services/sources/excerpts.ts';
import { quotedIn } from '../server/services/freeLane/worker.ts';

interface Fragment {
  id: string;
  query: string;
  urls: string[];
  mustRetain?: { url: string; passage: string }[];
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function limited<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }));
  return out;
}

const safe = (s: string): string => s.replace(/[^a-z0-9]+/gi, '_').slice(0, 80);

async function main(): Promise<void> {
  const casePath = arg('case');
  const outDir = arg('out');
  if (!casePath || !outDir) throw new Error('usage: --case <file.json> --out <dir>');
  const fragments = (JSON.parse(fs.readFileSync(casePath, 'utf8')) as { fragments: Fragment[] }).fragments;
  fs.mkdirSync(outDir, { recursive: true });
  const dbPath = path.join(outDir, 'bench.db');
  fs.rmSync(dbPath, { force: true });
  await initDatabase({ dbPath });

  // Order matters for elapsed time (the second route meets warm DNS and connections),
  // so `--saved-first` runs the saved route first; compare both orders.
  const savedFirst = process.argv.includes('--saved-first');
  const baseline: Record<string, unknown>[] = [];
  let baselineMs = 0;
  const runBaseline = async (): Promise<void> => {
  // Baseline: one network read per URL per fragment, the whole text to the worker.
  const baseStart = Date.now();
  for (const f of fragments) {
    const t0 = Date.now();
    let networkReads = 0;
    let chars = 0;
    let readable = 0;
    for (const url of f.urls) {
      networkReads += 1;
      const r = await readSource(url, { caller: 'bench-baseline' });
      if (r.readable) {
        readable += 1;
        // What the old tool sent: the whole source object, as JSON.
        chars += JSON.stringify({ source: r }).length;
        fs.writeFileSync(path.join(outDir, `baseline_${safe(f.id)}_${safe(url)}.txt`), r.text);
      }
    }
    baseline.push({ fragment: f.id, networkReads, readable, charsToWorker: chars, ms: Date.now() - t0 });
  }
  baselineMs = Date.now() - baseStart;
  };

  const saved: Record<string, unknown>[] = [];
  let savedMs = 0;
  const runSaved = async (): Promise<void> => {
  // Saved: the store, batched, excerpts by question.
  resetSavedReadStats();
  const savedStart = Date.now();
  const shown = new Map<string, string>();
  for (const f of fragments) {
    const before = { ...savedReadStats };
    const t0 = Date.now();
    const reads = await limited(f.urls, 4, (url) => readSourceSaved(url, { caller: 'bench-saved', workItemId: f.id }));
    let chars = 0;
    let readable = 0;
    const bySource: { url: string; figures: ReturnType<typeof figuresIn> }[] = [];
    const seen = new Set<string>();
    reads.forEach((r, i) => {
      const url = f.urls[i]!;
      if (!r.readable) return;
      readable += 1;
      if (seen.has(r.sha256)) return;
      seen.add(r.sha256);
      const ex = excerptsFor(r.text, f.query);
      const text = ex.map((e) => e.text).join('\n');
      // What the tool sends for this source, as JSON (excerpts as strings, figures without sentences).
      const figs = figuresIn(ex.map((e) => e.text)).map(({ sentence: _s, ...f }) => f);
      chars += JSON.stringify({ url, readable: true, finalUrl: r.finalUrl, retrievedAt: r.retrievedAt, sha256: r.sha256, saved: r.saved, excerpts: ex.map((e) => e.text), figures: figs }).length;
      shown.set(`${f.id}|${url}`, text);
      bySource.push({ url, figures: figuresIn(ex.map((e) => e.text)) });
      fs.writeFileSync(path.join(outDir, `saved_${safe(f.id)}_${safe(url)}.txt`), text);
    });
    const retain = (f.mustRetain ?? []).map((m) => ({ ...m, retained: quotedIn(m.passage, shown.get(`${f.id}|${m.url}`) ?? '') }));
    saved.push({
      fragment: f.id,
      networkReads: savedReadStats.fetched - before.fetched,
      reusedFromSaved: savedReadStats.reused - before.reused,
      joinedInFlight: savedReadStats.joined - before.joined,
      readable,
      charsToWorker: chars,
      ms: Date.now() - t0,
      figuresCompared: compareFigures(bySource).slice(0, 8).map((c) => ({ unit: c.unit, per: c.per, low: c.low, high: c.high, divergent: c.divergent, sources: c.sources.length })),
      retention: retain,
    });
  }
  savedMs = Date.now() - savedStart;
  };

  if (savedFirst) {
    await runSaved();
    await runBaseline();
  } else {
    await runBaseline();
    await runSaved();
  }
  const sum = (rows: Record<string, unknown>[], k: string): number => rows.reduce((n, r) => n + Number(r[k] ?? 0), 0);
  const report = {
    ranAt: new Date().toISOString(),
    order: savedFirst ? 'saved-first' : 'baseline-first',
    fragments: fragments.map((f) => ({ id: f.id, urls: f.urls.length })),
    baseline: { perFragment: baseline, networkReads: sum(baseline, 'networkReads'), charsToWorker: sum(baseline, 'charsToWorker'), elapsedMs: baselineMs },
    saved: { perFragment: saved, networkReads: sum(saved, 'networkReads'), charsToWorker: sum(saved, 'charsToWorker'), elapsedMs: savedMs },
    retention: (() => {
      const all = saved.flatMap((s) => (s['retention'] as { retained: boolean }[]) ?? []);
      return { checked: all.length, retained: all.filter((r) => r.retained).length };
    })(),
  };
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ baseline: { networkReads: report.baseline.networkReads, charsToWorker: report.baseline.charsToWorker, elapsedMs: baselineMs }, saved: { networkReads: report.saved.networkReads, charsToWorker: report.saved.charsToWorker, elapsedMs: savedMs }, retention: report.retention }, null, 1));
  await closeDatabase();
  // `--assert`: fail unless the saved route kept every quoted passage, read the network
  // less, sent the worker less, and answered the follow-up fragment from what was saved.
  if (process.argv.includes('--assert')) {
    const last = saved[saved.length - 1] ?? {};
    const problems = [
      report.retention.checked > 0 && report.retention.retained === report.retention.checked ? null : 'a quoted passage was not retained',
      report.saved.networkReads < report.baseline.networkReads ? null : 'no fewer network reads',
      report.saved.charsToWorker < report.baseline.charsToWorker ? null : 'no less sent to the worker',
      fragments.length < 2 || (Number(last['networkReads']) === 0 && Number(last['reusedFromSaved']) > 0) ? null : 'the follow-up fragment did not reuse saved sources',
    ].filter(Boolean);
    if (problems.length) {
      console.error(`ASSERT FAILED: ${problems.join('; ')}`);
      process.exit(1);
    }
    console.log('ASSERT OK');
  }
}

main().catch(async (error) => {
  console.error(error);
  await closeDatabase().catch(() => undefined);
  process.exit(1);
});
