/** Controlled database rows, not actual market observations. A legacy contact
 * outcome contains neither a buyer identity nor offer, exposure and maturity
 * proof. The archived provider reports demonstrate that activity counts alone
 * do not supply that missing denominator. */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { readAcquisitionPaths, acquisitionDependency, readProjectIndependence } from '../server/services/quant/fallbackIndependence.ts';
import { readMeasuredPaths, readContactResults, acquisitionFailures, acquisitionFallbackStructure, readProjectFallbackPlan, recordAcquisitionFailures } from '../server/services/quant/fallbackPlanReading.ts';
import { readSwitchDecision, switchVerification } from '../server/services/quant/fallbackApply.ts';
import { unknownFigure } from '../server/services/quant/graph.ts';

const io = vi.hoisted(() => ({
  all: vi.fn(async (sql: string) => {
    if (sql.includes('SELECT id, value_text')) return [
      { id: 'r0', value_text: 'BUYER_REPLIED', created_at: '2026-11-01T00:00:00Z' },
      ...Array.from({ length: 8 }, (_, i) => ({ id: 'r' + (i + 1), value_text: 'BUYER_SILENT', created_at: '2026-11-02T00:00:00Z' })),
    ];
    return [
      { mechanism: 'A', channel: 'email', n: 9, results: 9, bounced: 0, undeliverable: 0, answered: 1, accepted: 0, refunded: 0, mean_ms: null },
      { mechanism: 'B', channel: 'referral', n: 4, results: 4, bounced: 0, undeliverable: 0, answered: 4, accepted: 0, refunded: 0, mean_ms: null },
    ];
  }),
  get: vi.fn(async (_sql?: string): Promise<{ measures: string } | undefined> => undefined),
  write: vi.fn(async () => { throw Error('no write permitted'); }),
}));
vi.mock('../server/db/database.ts', () => ({ getDb: () => ({ all: io.all, get: io.get }) }));
vi.mock('../server/repos/bins.ts', () => ({ recordBinEvent: io.write }));
vi.mock('../server/repos/cashMode.ts', () => ({ getCashMode: async () => null }));
vi.mock('../server/services/quant/ledger.ts', () => ({ readFailureRecoveries: async () => [], recordFailureRecovery: io.write }));

describe('legacy acquisition records must not trigger commercial adaptation', () => {
  it('replays an earlier reply and repeated silent contact rows without creating a demand failure', async () => {
    const [path] = await readMeasuredPaths('p');
    const results = await readContactResults('p', path!);
    expect(results).toHaveLength(9);
    expect(acquisitionFailures('acquisition:p', 'A @ email', results)).toEqual([]);
    expect(await recordAcquisitionFailures('p', 'acquisition:p', [path!])).toEqual([]);
    expect(switchVerification('channel-stops-delivering', '2026-10-01T00:00:00Z', results)).toBeNull();
  });
  it('does not validate the replacement or expose a buyer-response rate from the legacy aggregate', async () => {
    const paths = await readMeasuredPaths('p');
    const independent = await readAcquisitionPaths('p');
    const authority = { ok: true, reason: 'fixture' };
    expect(acquisitionDependency('p', independent, authority)?.substitutes[0]).toMatchObject({ readiness: 'LOCATED', capacity: { status: 'UNKNOWN' }, evidenceRoute: { verified: false } });
    const built = acquisitionFallbackStructure('p', paths, authority, unknownFigure('window', 'days'))!;
    expect(built.model.inputs.responseRate).toMatchObject({ status: 'UNKNOWN' });
    expect(built.model.inputs.deliverability).toMatchObject({ status: 'UNKNOWN' });
  });
  it('stops before consulting or applying historical switch ledgers without an admitted cohort', async () => {
    io.get.mockClear();
    expect(await readSwitchDecision('p')).toBeNull();
    expect(io.get).not.toHaveBeenCalled();
    expect(io.write).not.toHaveBeenCalled();
  });
  it('treats the previous persisted fallback and independence records as historical after the admission-policy change', async () => {
    io.get.mockResolvedValueOnce({ measures: JSON.stringify({ fallbackPlan: { signature: 'old', plan: {} } }) });
    expect(await readProjectFallbackPlan('p')).toBeNull();
    io.get.mockResolvedValueOnce({ measures: JSON.stringify({ independence: { signature: 'old', dependency: {} } }) });
    expect(await readProjectIndependence('p')).toBeNull();
  });
  it('retains correctly scoped diagnostic inputs as a control (not a claim that production has those cohorts)', () => {
    const rows = [{ id: 'good', result: 'BUYER_REPLIED', at: '2026-11-01' }, ...Array.from({ length: 8 }, (_, i) => ({ id: 'x' + i, result: 'BUYER_SILENT', at: '2026-11-02' }))];
    expect(acquisitionFailures('acquisition:p', 'A @ email', rows)).toHaveLength(1);
    expect(switchVerification('prospects-stop-answering', '2026-10-01', rows)?.id).toBe('good');
  });
  it('the two actual campaign readings are repeated send-event reports, not a cohort of delivered mature buyers', () => {
    const data = JSON.parse(readFileSync(new URL('../docs/goal3/2026-12-24-observation-receipts.json', import.meta.url), 'utf8'));
    const counts = (line: string) => line.match(/delivery: (\d+) sent, (\d+) bounced, (\d+) replied, (\d+) leads/)?.slice(1).map(Number);
    expect(counts(data.latest.line)).toEqual([1294, 19, 13, 448]);
    expect(counts(data.prior.line)).toEqual(counts(data.latest.line));
    expect(data.expansion.lines.every((line: string) => line.includes('0 sent, 0 replied'))).toBe(true);
  });
});
