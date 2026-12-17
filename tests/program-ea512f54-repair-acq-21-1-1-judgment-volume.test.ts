import { describe, expect, it } from 'vitest';
import { readJudgmentOnRecord, recordAcquisitionJudgment, judgmentSignature, type AcquisitionEvidence, type AcquisitionNeed, type RecordAcquisitionDeps } from '../server/services/sources/acquisition.ts';
import { readSource, resetSourceAccessMemory, sourceAccessDbLoad } from '../server/services/sources/access.ts';
import { recordBinEvent, type RecordBinEventInput } from '../server/repos/bins.ts';
import { getDb } from '../server/db/database.ts';
import { freshProject } from './helpers.ts';

/*
 * Repair of ACQ-21-1, episode 1. probe r01.acq-21-1 timed out reading the 30-day
 * ACQUISITION_JUDGMENT rows because every source read appended one. An unchanged
 * judgment that is already the latest on record for its caller, host, capability
 * and follow-up flag is not appended again; a changed one always is, with its
 * reason, and both capabilities stay distinct rows.
 */

const judgments = async (caller: string) =>
  (
    await getDb().all<{ provider: string | null; outcome: string | null; reason: string | null; measures: string }>(
      `SELECT provider, outcome, reason, measures FROM bin_events WHERE event_type = 'ACQUISITION_JUDGMENT' AND workload_class = ? ORDER BY at`,
      [caller],
    )
  ).map((r) => ({ provider: r.provider, outcome: r.outcome, reason: r.reason, m: JSON.parse(r.measures) as Record<string, unknown> }));

const countOf = async (eventType: string, caller: string) =>
  ((await getDb().get<{ n: number }>(`SELECT COUNT(*) AS n FROM bin_events WHERE event_type = ? AND workload_class = ?`, [eventType, caller]))?.n ?? 0);

const acquire = (host: string): AcquisitionNeed => ({ kind: 'ACQUIRE', purpose: `read https://${host}/x`, host });
const http: AcquisitionEvidence = { stableHttpDocuments: true, bulkSearchDone: true, existingBulkSources: [], repeatedUses: 1, repeatedUsesNeedingFallback: 0 };
const deps = (caller: string, extra: Partial<RecordAcquisitionDeps> = {}): RecordAcquisitionDeps => ({
  caller,
  discoveryOnRecord: async () => null,
  proposalOnRecord: async () => true,
  handoffOnRecord: async () => true,
  discover: null,
  ...extra,
});

describe('ACQ-21-1 repair: an unchanged judgment is written once per window, a change always', () => {
  it('repeated reads of one host with an unchanged judgment write one row, and the judgment is still returned', async () => {
    await freshProject();
    const caller = 'acq-volume-1';
    const results: Awaited<ReturnType<typeof recordAcquisitionJudgment>>[] = [];
    for (let i = 0; i < 10; i++) results.push(await recordAcquisitionJudgment(acquire('vol.example'), { ...http, repeatedUses: i + 1 }, deps(caller)));
    expect(results.every((j) => j.outcome === results[0]!.outcome && j.route === results[0]!.route)).toBe(true);
    const rows = await judgments(caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.m.capability).toBe('ACQUIRE');
  });

  it('a judgment whose route or outcome changed is written with its reason, and changing back is written again', async () => {
    await freshProject();
    const caller = 'acq-volume-2';
    await recordAcquisitionJudgment(acquire('chg.example'), http, deps(caller));
    await recordAcquisitionJudgment(acquire('chg.example'), { ...http, requiresLicence: true }, deps(caller));
    await recordAcquisitionJudgment(acquire('chg.example'), { ...http, requiresLicence: true }, deps(caller));
    await recordAcquisitionJudgment(acquire('chg.example'), http, deps(caller));
    const rows = await judgments(caller);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.provider).toBe(rows[2]!.provider);
    expect(judgmentSignature(rows[0]!.provider, rows[0]!.outcome, rows[0]!.m)).not.toBe(judgmentSignature(rows[1]!.provider, rows[1]!.outcome, rows[1]!.m));
    for (const r of rows) {
      expect(r.reason && r.reason.length > 0).toBe(true);
      expect(r.m.capability).toBe('ACQUIRE');
    }
  });

  it('OPERATE and ACQUIRE on one host stay distinct rows: two capabilities, not conflated', async () => {
    await freshProject();
    const caller = 'acq-volume-3';
    const operate: AcquisitionNeed = { kind: 'OPERATE', purpose: 'run the dashboard export', host: 'two.example' };
    for (let i = 0; i < 3; i++) {
      await recordAcquisitionJudgment(acquire('two.example'), http, deps(caller));
      await recordAcquisitionJudgment(operate, { interactiveInterfaceOnly: true, repeatedUses: 1, repeatedUsesNeedingFallback: 0 }, deps(caller, { operatePermission: async () => ({ permitted: false }) as never }));
    }
    const caps = (await judgments(caller)).map((r) => r.m.capability).sort();
    expect(caps).toEqual(['ACQUIRE', 'OPERATE']);
  });

  it('the follow-up judgment after a discovery is still written, and once', async () => {
    await freshProject();
    const caller = 'acq-volume-4';
    const searchFirst: AcquisitionEvidence = { stableHttpDocuments: true, repeatedUses: 1, repeatedUsesNeedingFallback: 0 };
    const discover = async () => ({ query: 'q', candidates: ['https://data.example/dump.csv'], bulkCandidates: ['https://data.example/dump.csv'] });
    for (let i = 0; i < 3; i++) await recordAcquisitionJudgment(acquire('disc.example'), searchFirst, deps(caller, { discover }));
    const rows = await judgments(caller);
    expect(rows.filter((r) => r.outcome === 'SEARCH_FIRST')).toHaveLength(1);
    expect(rows.filter((r) => r.m.followsDiscovery === true)).toHaveLength(1);
    // Discovery itself is still recorded on every search that ran: its own rows are unchanged by this repair.
    expect(await countOf('SOURCE_DISCOVERY', caller)).toBe(3);
  });

  it('connector proposals and handoffs are still acted on when the judgment row is not rewritten', async () => {
    await freshProject();
    const caller = 'acq-volume-5';
    const seen: string[] = [];
    const record = async (e: RecordBinEventInput) => {
      seen.push(e.eventType);
      await recordBinEvent(e);
    };
    const licence: AcquisitionEvidence = { ...http, requiresLicence: true };
    for (let i = 0; i < 3; i++)
      await recordAcquisitionJudgment(acquire('hand.example'), licence, deps(caller, { record, handoffOnRecord: async () => false, judgmentOnRecord: async () => i > 0 }));
    expect(seen.filter((t) => t === 'ACQUISITION_JUDGMENT')).toHaveLength(1);
    expect(seen.filter((t) => t === 'ACCESS_HANDOFF')).toHaveLength(3);
  });

  it('a judgment with no host is always written, and an unreadable record fails open', async () => {
    await freshProject();
    const caller = 'acq-volume-6';
    const noHost: AcquisitionNeed = { kind: 'ACQUIRE', purpose: 'a need with no host' };
    for (let i = 0; i < 2; i++) await recordAcquisitionJudgment(noHost, http, deps(caller));
    expect(await judgments(caller)).toHaveLength(2);
    for (let i = 0; i < 2; i++)
      await recordAcquisitionJudgment(acquire('fail.example'), http, deps(caller, { judgmentOnRecord: async () => { throw new Error('read failed'); } }));
    expect((await judgments(caller)).filter((r) => r.m.host === 'fail.example')).toHaveLength(2);
  });

  it('the record check reads only the window and a LIMIT, and only the latest row of its stream decides', async () => {
    await freshProject();
    const caller = 'acq-volume-7';
    const event = (provider: string, at?: string): RecordBinEventInput => ({
      eventType: 'ACQUISITION_JUDGMENT', provider, outcome: 'ROUTE_SELECTED', workloadClass: caller,
      measures: { capability: 'ACQUIRE', route: provider, host: 'win.example', boundaries: [] }, ...(at ? { at } : {}),
    } as RecordBinEventInput);
    expect(await readJudgmentOnRecord(event('HTTP'))).toBe(false);
    await recordBinEvent(event('HTTP'));
    expect(await readJudgmentOnRecord(event('HTTP'))).toBe(true);
    expect(await readJudgmentOnRecord(event('BROWSER'))).toBe(false);
    // Another caller's identical judgment is its own stream.
    expect(await readJudgmentOnRecord({ ...event('HTTP'), workloadClass: 'someone-else' })).toBe(false);
    // A row older than the window is outside the read: aged out, the judgment is written again.
    await getDb().run(`UPDATE bin_events SET at = ? WHERE workload_class = ?`, ['2000-01-01T00:00:00.000Z', caller]);
    expect(await readJudgmentOnRecord(event('HTTP'))).toBe(false);
    const src = (await import('node:fs')).readFileSync(new URL('../server/services/sources/acquisition.ts', import.meta.url), 'utf8');
    const query = src.slice(src.indexOf('export async function readJudgmentOnRecord'), src.indexOf('export async function recordAcquisitionJudgment'));
    expect(query).toMatch(/event_type = 'ACQUISITION_JUDGMENT' AND at >= \?/);
    expect(query).toMatch(/LIMIT \$\{JUDGMENT_ROWS_MAX\}/);
  });

  it('the read path: a restart of the process does not append an unchanged judgment again', async () => {
    await freshProject();
    const caller = 'acq-volume-read';
    const PAGE = 'A table of 4,100 filings for 2025 with dates and amounts. '.repeat(10);
    const read = (url: string) =>
      readSource(url, {
        resolve: async () => ['93.184.216.34'],
        robotsAllow: async () => true,
        archive: async () => null,
        sitemap: async () => null,
        search: null,
        connector: async () => null,
        direct: async (u) => ({ readable: true as const, requestedUrl: u, finalUrl: u, status: 200, contentType: 'text/html', retrievedAt: 'now', sha256: 'x', text: PAGE, truncated: false, totalChars: PAGE.length }),
        browser: null,
        caller,
      });
    resetSourceAccessMemory();
    for (let i = 0; i < 5; i++) await read('https://restart.example/a');
    const first = (await judgments(caller)).length;
    expect(first).toBeGreaterThan(0);
    // A fresh process (memory cleared) asks the record once instead of appending the same judgment.
    resetSourceAccessMemory();
    for (let i = 0; i < 5; i++) await read('https://restart.example/a');
    expect((await judgments(caller)).length).toBe(first);
    expect(sourceAccessDbLoad().judgmentReads).toBeGreaterThan(0);
    expect(sourceAccessDbLoad().judgmentReads).toBeLessThan(5);
  });
});
