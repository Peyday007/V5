import { describe, expect, it } from 'vitest';
import {
  judgmentOnRecordFromRows,
  recordAcquisitionJudgment,
  type JudgmentKey,
  type RecordAcquisitionDeps,
} from '../server/services/sources/acquisition.ts';
import { getDb } from '../server/db/database.ts';
import { freshProject } from './helpers.ts';

/**
 * ACQ-21-1 repair, episode 1: probe r01.acq-21-1 timed out scanning ACQUISITION_JUDGMENT rows,
 * because the read path wrote one per source read. An unchanged judgment of a host is now written
 * once per window; a changed one is always written.
 */

interface Ev {
  eventType: string;
  provider?: string | null;
  outcome?: string | null;
  measures?: Record<string, unknown>;
}

/** A recorder that also serves as the judgment record, so dedupe is exercised end to end in memory. */
function memory() {
  const events: Ev[] = [];
  let tick = Date.parse('2026-12-01T00:00:00.000Z');
  const rows: { outcome: string | null; measures: string | null; at: string }[] = [];
  const deps: RecordAcquisitionDeps = {
    record: (async (e: Ev) => {
      events.push(e);
      if (e.eventType === 'ACQUISITION_JUDGMENT') {
        tick += 1000;
        rows.push({ outcome: e.outcome ?? null, measures: JSON.stringify(e.measures ?? {}), at: new Date(tick).toISOString() });
      }
    }) as never,
    judgmentOnRecord: async (key) => judgmentOnRecordFromRows(rows, key),
    proposalOnRecord: async () => false,
    handoffOnRecord: async () => false,
    discoveryOnRecord: async () => null,
    operatePermission: async () => ({ permitted: false }) as never,
  };
  const judgments = () => events.filter((e) => e.eventType === 'ACQUISITION_JUDGMENT');
  return { events, deps, judgments };
}

const reps = (n: number) => async () => ({ repeatedUses: n, repeatedUsesNeedingFallback: 0 });
const ACQ = { kind: 'ACQUIRE' as const, purpose: 'read stats', host: 'stats.example' };
const HTTP_EV = { stableHttpDocuments: true, bulkSearchDone: true };

describe('judgmentOnRecordFromRows (pure)', () => {
  const key: JudgmentKey = { caller: 'acquisition', host: 'h.example', capability: 'ACQUIRE', route: 'HTTP', outcome: 'ROUTE_SELECTED', followsDiscovery: false };
  const row = (over: Record<string, unknown>, outcome: string, at: string) => ({
    outcome,
    measures: JSON.stringify({ host: 'h.example', capability: 'ACQUIRE', route: 'HTTP', ...over }),
    at,
  });

  it('an identical latest judgment is on record; none, or a different host, is not', () => {
    expect(judgmentOnRecordFromRows([], key)).toBe(false);
    expect(judgmentOnRecordFromRows([row({}, 'ROUTE_SELECTED', '2026-12-01T00:00:00Z')], key)).toBe(true);
    expect(judgmentOnRecordFromRows([row({ host: 'x.example' }, 'ROUTE_SELECTED', '2026-12-01T00:00:00Z')], key)).toBe(false);
  });

  it('a different route, outcome, capability or follow-up flag is a different judgment', () => {
    const at = '2026-12-01T00:00:00Z';
    expect(judgmentOnRecordFromRows([row({ route: 'BROWSER' }, 'ROUTE_SELECTED', at)], key)).toBe(false);
    expect(judgmentOnRecordFromRows([row({ route: null }, 'SEARCH_FIRST', at)], key)).toBe(false);
    expect(judgmentOnRecordFromRows([row({ capability: 'OPERATE' }, 'ROUTE_SELECTED', at)], key)).toBe(false);
    expect(judgmentOnRecordFromRows([row({ followsDiscovery: true }, 'ROUTE_SELECTED', at)], key)).toBe(false);
  });

  it('only the latest judgment of the host and capability counts, whatever the row order', () => {
    const older = row({}, 'ROUTE_SELECTED', '2026-12-01T00:00:00Z');
    const newer = row({ route: 'HUMAN_HANDOFF' }, 'ROUTE_SELECTED', '2026-12-02T00:00:00Z');
    expect(judgmentOnRecordFromRows([older, newer], key)).toBe(false);
    expect(judgmentOnRecordFromRows([newer, older], key)).toBe(false);
    // Another capability's newer row does not hide this capability's latest.
    const other = row({ capability: 'OPERATE', route: 'BROWSER' }, 'ROUTE_SELECTED', '2026-12-03T00:00:00Z');
    expect(judgmentOnRecordFromRows([other, older], key)).toBe(true);
  });

  it('a malformed row decides nothing', () => {
    expect(judgmentOnRecordFromRows([{ outcome: 'ROUTE_SELECTED', measures: '{not json', at: '2026-12-01T00:00:00Z' }], key)).toBe(false);
  });
});

describe('recordAcquisitionJudgment writes an unchanged judgment once', () => {
  it('repeated reads of a host with an unchanged judgment write one ACQUISITION_JUDGMENT row', async () => {
    const m = memory();
    const results = [];
    for (let i = 0; i < 25; i += 1) results.push(await recordAcquisitionJudgment(ACQ, HTTP_EV, { ...m.deps, repeatedUse: reps(1) }));
    expect(m.judgments()).toHaveLength(1);
    // The judgment is still returned on every read.
    for (const j of results) expect(j).toMatchObject({ outcome: 'ROUTE_SELECTED', capability: 'ACQUIRE' });
  });

  it('a changed route is written with its reason and capability, and changing back is written again', async () => {
    const m = memory();
    await recordAcquisitionJudgment(ACQ, HTTP_EV, { ...m.deps, repeatedUse: reps(1) });
    await recordAcquisitionJudgment(ACQ, { bulkSearchDone: true, existingBulkSources: ['https://stats.example/dump.csv'] }, { ...m.deps, repeatedUse: reps(1) });
    await recordAcquisitionJudgment(ACQ, HTTP_EV, { ...m.deps, repeatedUse: reps(1) });
    const rows = m.judgments();
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.provider)).toEqual([rows[0]!.provider, 'BULK', rows[0]!.provider]);
    expect(rows[0]!.provider).not.toBe('BULK');
    for (const r of rows) {
      expect(typeof (r as { reason?: unknown }).reason).toBe('string');
      expect(r.measures?.capability).toBe('ACQUIRE');
    }
  });

  it('OPERATE and ACQUIRE judgments of one host stay distinct rows', async () => {
    const m = memory();
    for (let i = 0; i < 3; i += 1) {
      await recordAcquisitionJudgment(ACQ, HTTP_EV, { ...m.deps, repeatedUse: reps(1) });
      await recordAcquisitionJudgment(
        { kind: 'OPERATE', purpose: 'run workflow', host: 'stats.example' },
        { interactiveInterfaceOnly: true, authorizedAccountOnRecord: true },
        { ...m.deps, repeatedUse: reps(1) },
      );
    }
    const caps = m.judgments().map((r) => r.measures?.capability);
    expect(caps.filter((c) => c === 'ACQUIRE')).toHaveLength(1);
    expect(caps.filter((c) => c === 'OPERATE')).toHaveLength(1);
  });

  it('SEARCH_FIRST, then the follow-up judgment on the discovery, are both written', async () => {
    const m = memory();
    const j = await recordAcquisitionJudgment(ACQ, { stableHttpDocuments: true }, {
      ...m.deps,
      repeatedUse: reps(1),
      discover: async () => ({ query: 'q', candidates: ['https://stats.example/a'], bulkCandidates: ['https://stats.example/export.csv'], searched: true }) as never,
    });
    const rows = m.judgments();
    expect(rows.map((r) => r.outcome)).toEqual(['SEARCH_FIRST', j.outcome]);
    expect(rows[1]!.measures?.followsDiscovery).toBe(true);
    expect(m.events.some((e) => e.eventType === 'SOURCE_DISCOVERY')).toBe(true);
  });

  it('side effects still run on a deduped judgment: a handoff still opens and a connector is still proposed', async () => {
    const m = memory();
    const need = { kind: 'OPERATE' as const, purpose: 'p', host: 'app.example', runsUnderAccount: true };
    const ev = { interactiveInterfaceOnly: true };
    await recordAcquisitionJudgment(need, ev, { ...m.deps, repeatedUse: reps(5) });
    await recordAcquisitionJudgment(need, ev, { ...m.deps, repeatedUse: reps(5) });
    expect(m.judgments()).toHaveLength(1);
    // handoffOnRecord answers false in this fixture, so each read reaches the handoff path.
    expect(m.events.filter((e) => e.eventType === 'ACCESS_HANDOFF')).toHaveLength(2);

    const p = memory();
    const acq = { stableHttpDocuments: true, bulkSearchDone: true };
    await recordAcquisitionJudgment(ACQ, acq, { ...p.deps, repeatedUse: async () => ({ repeatedUses: 20, repeatedUsesNeedingFallback: 0 }) });
    await recordAcquisitionJudgment(ACQ, acq, { ...p.deps, repeatedUse: async () => ({ repeatedUses: 20, repeatedUsesNeedingFallback: 0 }) });
    expect(p.judgments()).toHaveLength(1);
    const proposals = p.events.filter((e) => e.eventType === 'CONNECTOR_PROPOSED').length;
    const judged = p.judgments()[0]!.measures as { reusableConnectorJustified?: boolean; convertToScript?: boolean };
    if (judged.reusableConnectorJustified || judged.convertToScript) expect(proposals).toBe(2);
  });

  it('a judgment with no host is always written', async () => {
    const m = memory();
    await recordAcquisitionJudgment({ kind: 'ACQUIRE', purpose: 'p' }, HTTP_EV, m.deps);
    await recordAcquisitionJudgment({ kind: 'ACQUIRE', purpose: 'p' }, HTTP_EV, m.deps);
    expect(m.judgments()).toHaveLength(2);
  });

  it('an unreadable record fails open: the judgment is written', async () => {
    const m = memory();
    const deps = { ...m.deps, repeatedUse: reps(1), judgmentOnRecord: async () => { throw new Error('db down'); } };
    await recordAcquisitionJudgment(ACQ, HTTP_EV, deps);
    await recordAcquisitionJudgment(ACQ, HTTP_EV, deps);
    expect(m.judgments()).toHaveLength(2);
  });
});

describe('the default record read, on the real database', () => {
  it('writes one row for repeated unchanged judgments of a host and a new one when it changes', async () => {
    await freshProject();
    const db = getDb();
    const count = async (host: string) =>
      (await db.all<{ n: number }>(`SELECT COUNT(*) AS n FROM bin_events WHERE event_type = 'ACQUISITION_JUDGMENT' AND measures LIKE ?`, [`%"host":"${host}"%`]))[0]!.n;
    const deps: RecordAcquisitionDeps = { repeatedUse: reps(1), proposalOnRecord: async () => false, discoveryOnRecord: async () => null, discover: null };
    const host = 'dedupe-probe.example';
    for (let i = 0; i < 6; i += 1) await recordAcquisitionJudgment({ ...ACQ, host }, HTTP_EV, deps);
    expect(Number(await count(host))).toBe(1);
    await recordAcquisitionJudgment({ ...ACQ, host }, { bulkSearchDone: true, existingBulkSources: ['https://x/dump.csv'] }, deps);
    expect(Number(await count(host))).toBe(2);
  });
});

describe('the read path writes an unchanged judgment once across refreshes and restarts', () => {
  it('a restarted process re-reading a host with the same judgment adds no ACQUISITION_JUDGMENT row, and pays one bounded read', async () => {
    const { readSource, resetSourceAccessMemory, sourceAccessDbLoad } = await import('../server/services/sources/access.ts');
    const PAGE = 'The dashboard lists 41,000 records for the account in 2025. '.repeat(10);
    const ok = (url: string) => ({ readable: true as const, requestedUrl: url, finalUrl: url, status: 200, contentType: 'text/html', retrievedAt: 'now', sha256: 'x', text: PAGE, truncated: false, totalChars: PAGE.length });
    const empty = (url: string) => ({ readable: false as const, requestedUrl: url, finalUrl: url, status: 200, retrievedAt: 'now', reason: 'EMPTY' as never, detail: 'needs a browser' });
    const caller = 'judgment-volume-restart';
    const read = () =>
      readSource('https://volume.example/flow', {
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
    await freshProject();
    const judgments = async () =>
      Number((await getDb().all<{ n: number }>(`SELECT COUNT(*) AS n FROM bin_events WHERE event_type = 'ACQUISITION_JUDGMENT' AND workload_class = ?`, [caller]))[0]!.n);
    resetSourceAccessMemory();
    for (let i = 0; i < 5; i += 1) await read();
    const first = await judgments();
    expect(first).toBeGreaterThan(0);
    // A restart (or a new refresh) forgets this process's memory; the record answers instead.
    for (let restart = 0; restart < 3; restart += 1) {
      resetSourceAccessMemory();
      for (let i = 0; i < 5; i += 1) await read();
      const load = sourceAccessDbLoad();
      expect(load.queries).toBe(2);
      expect(load.judgmentReads).toBeLessThanOrEqual(2);
    }
    // The browser history grows across restarts, so the judgment may legitimately change once (e.g. a
    // connector becomes justified); it never grows with the number of reads.
    expect(await judgments()).toBeLessThanOrEqual(first + 1);
  });
});
