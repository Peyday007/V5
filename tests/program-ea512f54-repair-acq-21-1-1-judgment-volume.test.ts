import { describe, expect, it } from 'vitest';
import { hostMeasuresPattern, judgmentKey, judgmentSignature, JUDGMENT_ROWS_MAX, latestJudgmentsFromRows } from '../server/services/sources/acquisition.ts';
import { readSource, resetSourceAccessMemory, sourceAccessDbLoad } from '../server/services/sources/access.ts';
import { judgmentProblem } from '../server/services/factory/program/release01/acquisitionProbe.ts';
import { recordBinEvent } from '../server/repos/bins.ts';
import { getDb } from '../server/db/database.ts';
import { freshProject } from './helpers.ts';

/*
 * ACQ-21-1 repair, episode 1. The probe's 30-day read of ACQUISITION_JUDGMENT
 * rows hit the statement timeout because the read path wrote an unchanged
 * judgment once per caller per five-minute refresh per process. A decision is
 * now written once per caller, host and capability while it stays the same
 * inside the window, seeded from the record so a restart or a refresh does not
 * write it again; a changed decision is still written at once, with its reason.
 */

const PAGE = 'The dashboard lists 41,000 records for the account in 2025. '.repeat(10);
const ok = (url: string) => ({ readable: true as const, requestedUrl: url, finalUrl: url, status: 200, contentType: 'text/html', retrievedAt: 'now', sha256: 'x', text: PAGE, truncated: false, totalChars: PAGE.length });
const empty = (url: string) => ({ readable: false as const, requestedUrl: url, finalUrl: url, status: 200, retrievedAt: 'now', reason: 'EMPTY' as never, detail: 'needs a browser' });

const browserRead = (url: string, caller: string) =>
  readSource(url, {
    resolve: async () => ['93.184.216.34'],
    robotsAllow: async () => true,
    archive: async () => null,
    sitemap: async () => null,
    search: null,
    connector: async () => null,
    direct: async (u) => empty(u),
    browser: async (u) => ok(u),
    caller,
  });

interface Row {
  provider: string | null;
  outcome: string | null;
  reason: string | null;
  measures: string | null;
  at: string;
}
const judgmentsOf = (host: string) =>
  getDb().all<Row>(
    `SELECT provider, outcome, reason, measures, at FROM bin_events WHERE event_type = 'ACQUISITION_JUDGMENT' AND measures LIKE ? ESCAPE '\\' ORDER BY at, id`,
    [hostMeasuresPattern(host)],
  );

describe('the decision signature and the latest decision on record (pure)', () => {
  const m = (extra: Record<string, unknown> = {}) => ({ host: 'a.example', capability: 'ACQUIRE', reusableConnectorJustified: false, convertToScript: false, bespokeCrawlerMayBeProposed: false, boundaries: [], ...extra });

  it('a changed route, outcome, flag, boundary or discovery follow-up is a different decision', () => {
    const base = judgmentSignature('ROUTE_SELECTED', 'BROWSER', m());
    expect(judgmentSignature('ROUTE_SELECTED', 'BROWSER', m({ repeatedUses: 9, purpose: 'other' }))).toBe(base);
    expect(judgmentSignature('ROUTE_SELECTED', 'HTTP', m())).not.toBe(base);
    expect(judgmentSignature('SEARCH_FIRST', 'BROWSER', m())).not.toBe(base);
    expect(judgmentSignature('ROUTE_SELECTED', 'BROWSER', m({ reusableConnectorJustified: true }))).not.toBe(base);
    expect(judgmentSignature('ROUTE_SELECTED', 'BROWSER', m({ boundaries: ['AUTHENTICATION'] }))).not.toBe(base);
    expect(judgmentSignature('ROUTE_SELECTED', 'BROWSER', m({ followsDiscovery: true }))).not.toBe(base);
  });

  it('OPERATE and ACQUIRE on one host are two decisions, and the newest of each wins', () => {
    const rows = [
      { workload_class: 'c', provider: 'HTTP', outcome: 'ROUTE_SELECTED', measures: JSON.stringify(m()), at: '2026-12-01T00:00:00.000Z' },
      { workload_class: 'c', provider: 'BROWSER', outcome: 'ROUTE_SELECTED', measures: JSON.stringify(m()), at: '2026-12-02T00:00:00.000Z' },
      { workload_class: 'c', provider: 'BROWSER', outcome: 'ROUTE_SELECTED', measures: JSON.stringify(m({ capability: 'OPERATE', host: 'A.example' })), at: '2026-12-01T00:00:00.000Z' },
      { workload_class: 'c', provider: 'HTTP', outcome: 'ROUTE_SELECTED', measures: 'not json', at: '2026-12-03T00:00:00.000Z' },
      { workload_class: 'c', provider: 'HTTP', outcome: 'ROUTE_SELECTED', measures: JSON.stringify({ capability: 'ACQUIRE' }), at: '2026-12-03T00:00:00.000Z' },
    ];
    const latest = latestJudgmentsFromRows(rows);
    expect(latest.size).toBe(2);
    // Another caller's decision on the same host is its own.
    expect(latestJudgmentsFromRows([{ ...rows[0]!, workload_class: 'd' }, rows[1]!]).size).toBe(2);
    expect(latest.get(judgmentKey('c', 'a.example', 'ACQUIRE'))?.signature).toBe(judgmentSignature('ROUTE_SELECTED', 'BROWSER', m()));
    expect(latest.get(judgmentKey('c', 'a.example', 'OPERATE'))).toBeDefined();
    expect(JUDGMENT_ROWS_MAX).toBeGreaterThan(0);
  });
});

describe('an unchanged decision is written once per window, not once per refresh or restart', () => {
  it('a restart writes no second row for the same decision, and the history stays two queries', async () => {
    await freshProject();
    resetSourceAccessMemory();
    const host = 'volume.example';
    const url = `https://${host}/workflow`;
    for (let i = 0; i < 20; i++) await browserRead(url, 'volume-caller-a');
    const first = await judgmentsOf(host);
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(20);

    // A new process (memory gone): the decision is read back from the record, not written again.
    resetSourceAccessMemory();
    for (let i = 0; i < 20; i++) await browserRead(url, 'volume-caller-a');
    const after = await judgmentsOf(host);
    expect(after.length).toBe(first.length);
    const load = sourceAccessDbLoad();
    expect(load.queries).toBe(2);
    expect(load.judgmentsSkipped).toBeGreaterThanOrEqual(20);

    // What is written is what the probe reads: a capability, an outcome, a reason, a method.
    for (const row of after) expect(judgmentProblem(row)).toBeNull();
  });

  it('a decision different from the one on record is written at once, with its reason and capability', async () => {
    await freshProject();
    resetSourceAccessMemory();
    const host = 'changed.example';
    // The record says this host was last judged a plain HTTP read.
    await recordBinEvent({
      eventType: 'ACQUISITION_JUDGMENT',
      provider: 'HTTP',
      workloadClass: 'seed',
      outcome: 'ROUTE_SELECTED',
      reason: 'seeded prior decision',
      evidenceClass: 'MEASURED',
      measures: { capability: 'ACQUIRE', route: 'HTTP', host, reusableConnectorJustified: false, convertToScript: false, bespokeCrawlerMayBeProposed: false, boundaries: [] },
    });
    await browserRead(`https://${host}/page`, 'changed-caller');
    const rows = await judgmentsOf(host);
    expect(rows.length).toBe(2);
    const latest = rows[rows.length - 1]!;
    expect(latest.provider).not.toBe('HTTP');
    expect((latest.reason ?? '').trim()).not.toBe('');
    expect((JSON.parse(latest.measures ?? '{}') as { capability?: string }).capability).toBe('ACQUIRE');
    expect(judgmentProblem(latest)).toBeNull();
  });
});
