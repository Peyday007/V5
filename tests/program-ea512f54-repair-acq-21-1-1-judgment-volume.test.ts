import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  judgmentOnRecordFromRows,
  readJudgmentOnRecord,
  recordAcquisitionJudgment,
  REPEATED_USE_WINDOW_MS,
  type AcquisitionEvidence,
  type AcquisitionNeed,
  type JudgmentKey,
  type RecordAcquisitionDeps,
} from '../server/services/sources/acquisition.ts';
import { readSource, resetSourceAccessMemory, sourceAccessDbLoad } from '../server/services/sources/access.ts';
import { getDb } from '../server/db/database.ts';
import { freshProject } from './helpers.ts';

/*
 * ACQ-21-1 repair, episode 1: the probe's read of the ACQUISITION_JUDGMENT rows
 * timed out on their volume. Every read wrote a judgment, unchanged or not. A
 * decision is now written when it changes, and an unchanged one is written at
 * most once per caller, host, capability, route and outcome inside the window.
 */

type Recorded = { eventType: string; outcome?: string | null; provider?: string | null; measures?: Record<string, unknown> };

const ACQUIRE = (host: string | null = 'vol.example'): AcquisitionNeed => ({ kind: 'ACQUIRE', purpose: 'read the catalogue', host });
const OPERATE = (host = 'vol.example'): AcquisitionNeed => ({ kind: 'OPERATE', purpose: 'run the export', host });
const HTTP: AcquisitionEvidence = { stableHttpDocuments: true, bulkSearchDone: true, repeatedUses: 1, repeatedUsesNeedingFallback: 0 };
const BROWSER: AcquisitionEvidence = { interactiveInterfaceOnly: true, bulkSearchDone: true, repeatedUses: 1, repeatedUsesNeedingFallback: 0 };
const OPERATE_EV: AcquisitionEvidence = { authorizedAccountOnRecord: true, interactiveInterfaceOnly: true, repeatedUses: 1, repeatedUsesNeedingFallback: 0 };

const judgmentRows = async (caller: string) =>
  (
    await getDb().all<{ provider: string | null; outcome: string; measures: string }>(
      `SELECT provider, outcome, measures FROM bin_events WHERE event_type = 'ACQUISITION_JUDGMENT' AND workload_class = ? ORDER BY at, id`,
      [caller],
    )
  ).map((r) => ({ provider: r.provider, outcome: r.outcome, m: JSON.parse(r.measures) as Record<string, unknown> }));

const dbDeps = (caller: string): RecordAcquisitionDeps => ({ caller, discover: null, proposalOnRecord: async () => true, handoffOnRecord: async () => true });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('an unchanged judgment is written once per window, against the database', () => {
  it('repeated reads of one host with the same decision write one row', async () => {
    await freshProject();
    const caller = 'vol-repeat';
    for (let i = 0; i < 10; i++) await recordAcquisitionJudgment(ACQUIRE(), HTTP, dbDeps(caller));
    const rows = await judgmentRows(caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ provider: 'HTTP', outcome: 'ROUTE_SELECTED' });
    expect(rows[0]!.m.capability).toBe('ACQUIRE');
  });

  it('a changed route is written with its reason and capability, and a change back is written again', async () => {
    await freshProject();
    const caller = 'vol-change';
    // Each judgment a second apart, so the rows have an order (a tie is written; see below).
    vi.useFakeTimers({ toFake: ['Date'] });
    let t = Date.parse('2026-12-17T12:00:00Z');
    for (const ev of [HTTP, BROWSER, BROWSER, HTTP]) {
      vi.setSystemTime((t += 1000));
      await recordAcquisitionJudgment(ACQUIRE(), ev, dbDeps(caller));
    }
    vi.useRealTimers();
    const rows = await judgmentRows(caller);
    expect(rows.map((r) => r.provider)).toEqual(['HTTP', 'BROWSER', 'HTTP']);
    for (const r of rows) expect(r.m.capability).toBe('ACQUIRE');
    const reasons = await getDb().all<{ reason: string | null }>(`SELECT reason FROM bin_events WHERE event_type = 'ACQUISITION_JUDGMENT' AND workload_class = ?`, [caller]);
    for (const r of reasons) expect((r.reason ?? '').length).toBeGreaterThan(0);
  });

  it('a changed outcome is written', async () => {
    await freshProject();
    const caller = 'vol-outcome';
    await recordAcquisitionJudgment(ACQUIRE(), { stableHttpDocuments: true, repeatedUses: 1 }, dbDeps(caller));
    await recordAcquisitionJudgment(ACQUIRE(), HTTP, dbDeps(caller));
    expect((await judgmentRows(caller)).map((r) => r.outcome).sort()).toEqual(['ROUTE_SELECTED', 'SEARCH_FIRST']);
  });

  it('OPERATE and ACQUIRE on one host stay two rows: two capabilities, not one', async () => {
    await freshProject();
    const caller = 'vol-capability';
    for (let i = 0; i < 3; i++) {
      await recordAcquisitionJudgment(ACQUIRE(), BROWSER, dbDeps(caller));
      await recordAcquisitionJudgment(OPERATE(), OPERATE_EV, dbDeps(caller));
    }
    const rows = await judgmentRows(caller);
    expect(rows.map((r) => r.m.capability).sort()).toEqual(['ACQUIRE', 'OPERATE']);
    expect(rows.every((r) => r.provider === 'BROWSER')).toBe(true);
  });

  it('different hosts and different callers are each their own record', async () => {
    await freshProject();
    await recordAcquisitionJudgment(ACQUIRE('one.example'), HTTP, dbDeps('vol-host'));
    await recordAcquisitionJudgment(ACQUIRE('two.example'), HTTP, dbDeps('vol-host'));
    await recordAcquisitionJudgment(ACQUIRE('one.example'), HTTP, dbDeps('vol-host-other'));
    expect(await judgmentRows('vol-host')).toHaveLength(2);
    expect(await judgmentRows('vol-host-other')).toHaveLength(1);
  });

  it('a judgment with no host is always written', async () => {
    await freshProject();
    const caller = 'vol-nohost';
    await recordAcquisitionJudgment(ACQUIRE(null), HTTP, dbDeps(caller));
    await recordAcquisitionJudgment(ACQUIRE(null), HTTP, dbDeps(caller));
    expect(await judgmentRows(caller)).toHaveLength(2);
  });

  it('a row older than the window does not stand for the decision', async () => {
    await freshProject();
    const caller = 'vol-window';
    const real = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(real - REPEATED_USE_WINDOW_MS - 60_000);
    // The writer stamps `at` itself; age the row by hand so it sits outside the window.
    await recordAcquisitionJudgment(ACQUIRE(), HTTP, dbDeps(caller));
    spy.mockRestore();
    await getDb().run(`UPDATE bin_events SET at = ? WHERE event_type = 'ACQUISITION_JUDGMENT' AND workload_class = ?`, [
      new Date(real - REPEATED_USE_WINDOW_MS - 60_000).toISOString(),
      caller,
    ]);
    await recordAcquisitionJudgment(ACQUIRE(), HTTP, dbDeps(caller));
    expect(await judgmentRows(caller)).toHaveLength(2);
  });
});

describe('the dedupe never suppresses what a judgment sets in motion', () => {
  it('a skipped judgment still proposes its connector', async () => {
    const events: Recorded[] = [];
    const judgment = await recordAcquisitionJudgment(OPERATE(), { ...OPERATE_EV, repeatedUses: 30 }, {
      caller: 'vol-proposal',
      record: async (e) => void events.push(e as Recorded),
      judgmentOnRecord: async () => true,
      proposalOnRecord: async () => false,
      discover: null,
    });
    expect(judgment.reusableConnectorJustified).toBe(true);
    expect(events.map((e) => e.eventType)).toEqual(['CONNECTOR_PROPOSED']);
  });

  it('a skipped judgment still opens its handoff', async () => {
    const events: Recorded[] = [];
    const judgment = await recordAcquisitionJudgment(ACQUIRE(), { blockedAtBoundary: true, bulkSearchDone: true, repeatedUses: 1 }, {
      caller: 'vol-handoff',
      record: async (e) => void events.push(e as Recorded),
      judgmentOnRecord: async () => true,
      handoffOnRecord: async () => false,
      discover: null,
    });
    expect(judgment.route).toBe('HUMAN_HANDOFF');
    expect(events.map((e) => e.eventType)).toEqual(['ACCESS_HANDOFF']);
  });

  it('SEARCH_FIRST -> discovery -> the follow-up judgment is asked as its own key and written when it differs', async () => {
    const events: Recorded[] = [];
    const asked: JudgmentKey[] = [];
    const followed = await recordAcquisitionJudgment(ACQUIRE(), { stableHttpDocuments: true, repeatedUses: 1 }, {
      caller: 'vol-discovery',
      record: async (e) => void events.push(e as Recorded),
      discoveryOnRecord: async () => null,
      // The SEARCH_FIRST judgment is already on record; the follow-up is not.
      judgmentOnRecord: async (k) => {
        asked.push(k);
        return !k.followsDiscovery;
      },
      discover: async () => ({ query: 'q', candidates: ['https://vol.example/a'], bulkCandidates: [], searched: true }),
      proposalOnRecord: async () => true,
    });
    expect(asked.map((k) => [k.outcome, k.followsDiscovery])).toEqual([
      ['SEARCH_FIRST', false],
      ['ROUTE_SELECTED', true],
    ]);
    expect(followed.outcome).toBe('ROUTE_SELECTED');
    expect(events.map((e) => e.eventType)).toEqual(['SOURCE_DISCOVERY', 'ACQUISITION_JUDGMENT']);
    expect(events[1]!.measures?.followsDiscovery).toBe(true);
  });

  it('an unreadable record fails open: the judgment is written', async () => {
    const events: Recorded[] = [];
    await recordAcquisitionJudgment(ACQUIRE(), HTTP, {
      caller: 'vol-failopen',
      record: async (e) => void events.push(e as Recorded),
      judgmentOnRecord: async () => {
        throw new Error('statement timeout');
      },
      proposalOnRecord: async () => true,
      discover: null,
    });
    expect(events.map((e) => e.eventType)).toEqual(['ACQUISITION_JUDGMENT']);
  });
});

describe('the record of a judgment is read by its newest row, and the read is bounded', () => {
  const key: JudgmentKey = { caller: 'c', host: 'h.example', capability: 'ACQUIRE', route: 'HTTP', outcome: 'ROUTE_SELECTED', followsDiscovery: false };
  const row = (route: string | null, outcome: string, extra: Record<string, unknown> = {}, workload_class: string | null = 'c') => ({
    provider: route,
    outcome,
    workload_class,
    measures: JSON.stringify({ host: 'h.example', capability: 'ACQUIRE', route, ...extra }),
  });

  it('only the newest row for the key decides, so a change back is not hidden by an older row', () => {
    expect(judgmentOnRecordFromRows([row('HTTP', 'ROUTE_SELECTED')], key)).toBe(true);
    expect(judgmentOnRecordFromRows([row('BROWSER', 'ROUTE_SELECTED'), row('HTTP', 'ROUTE_SELECTED')], key)).toBe(false);
    expect(judgmentOnRecordFromRows([row('HTTP', 'REFUSED')], key)).toBe(false);
  });

  it('another caller, another capability, another host or the other discovery step is not this record', () => {
    expect(judgmentOnRecordFromRows([row('HTTP', 'ROUTE_SELECTED', {}, 'other')], key)).toBe(false);
    expect(judgmentOnRecordFromRows([row('HTTP', 'ROUTE_SELECTED', { capability: 'OPERATE' })], key)).toBe(false);
    expect(judgmentOnRecordFromRows([row('HTTP', 'ROUTE_SELECTED', { host: 'x.example' })], key)).toBe(false);
    expect(judgmentOnRecordFromRows([row('HTTP', 'ROUTE_SELECTED', { followsDiscovery: true })], key)).toBe(false);
    expect(judgmentOnRecordFromRows([row('HTTP', 'ROUTE_SELECTED', { followsDiscovery: true })], { ...key, followsDiscovery: true })).toBe(true);
    expect(judgmentOnRecordFromRows([{ provider: 'HTTP', outcome: 'ROUTE_SELECTED', measures: '{not json' }], key)).toBe(false);
  });

  it('rows tied on their timestamp are on record only when every one of them agrees', () => {
    const at = (r: ReturnType<typeof row>, t: string) => ({ ...r, at: t });
    const T = '2026-12-17T00:00:00.000Z';
    const E = '2026-12-16T00:00:00.000Z';
    expect(judgmentOnRecordFromRows([at(row('HTTP', 'ROUTE_SELECTED'), T), at(row('BROWSER', 'ROUTE_SELECTED'), T)], key)).toBe(false);
    expect(judgmentOnRecordFromRows([at(row('BROWSER', 'ROUTE_SELECTED'), T), at(row('HTTP', 'ROUTE_SELECTED'), T)], key)).toBe(false);
    expect(judgmentOnRecordFromRows([at(row('HTTP', 'ROUTE_SELECTED'), T), at(row('HTTP', 'ROUTE_SELECTED'), T), at(row('BROWSER', 'ROUTE_SELECTED'), E)], key)).toBe(true);
  });

  it('the database read takes a window and a limit, never the whole history', async () => {
    const source = readFileSync(new URL('../server/services/sources/acquisition.ts', import.meta.url), 'utf8');
    const fn = source.slice(source.indexOf('export async function readJudgmentOnRecord'));
    const sql = fn.slice(0, fn.indexOf('judgmentOnRecordFromRows(rows'));
    expect(sql).toMatch(/event_type = 'ACQUISITION_JUDGMENT' AND at >= \?/);
    expect(sql).toMatch(/LIMIT \$\{JUDGMENT_ROWS_MAX\}/);
    await freshProject();
    expect(await readJudgmentOnRecord({ ...key, caller: 'nobody' })).toBe(false);
  });
});

describe('the read path holds its last decision for the window, without a query per read', () => {
  const PAGE = 'The register lists 12,000 filings for 2025 across the region. '.repeat(10);
  const ok = (url: string) => ({ readable: true as const, requestedUrl: url, finalUrl: url, status: 200, contentType: 'text/html', retrievedAt: 'now', sha256: 'x', text: PAGE, truncated: false, totalChars: PAGE.length });
  const empty = (url: string) => ({ readable: false as const, requestedUrl: url, finalUrl: url, status: 200, retrievedAt: 'now', reason: 'EMPTY' as never, detail: 'needs a browser' });
  const read = (url: string, caller: string) =>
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

  it('an unchanged decision is not re-written after the history refreshes', async () => {
    await freshProject();
    resetSourceAccessMemory();
    const caller = 'vol-readpath';
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    await read('https://readpath.example/flow', caller);
    const first = (await judgmentRows(caller)).length;
    expect(first).toBeGreaterThan(0);
    // Well past one history refresh (minutes), well inside the repeated-use window (days).
    for (let i = 1; i <= 6; i++) {
      clock.mockReturnValue(start + i * 30 * 60_000);
      await read('https://readpath.example/flow', caller);
    }
    const rows = await judgmentRows(caller);
    // Repetition grows across these reads and may change the decision once (a connector becomes
    // justified); it may not add a row per read.
    expect(rows.length).toBeLessThanOrEqual(first + 1);
    expect(sourceAccessDbLoad().judgmentsSkipped).toBeGreaterThan(0);
    const keys = rows.map((r) => JSON.stringify([r.outcome, r.provider, r.m.capability, r.m.reusableConnectorJustified]));
    expect(new Set(keys).size).toBe(keys.length);
  });
});
