/**
 * TEL-07-1: the rolling reading carries every listed measure in every window,
 * a rate is null at a zero denominator, and a measure that cannot be read is
 * UNKNOWN rather than 0.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import {
  TELEMETRY_WINDOWS,
  formatTelemetry,
  rollingTelemetry,
  telemetryMeasureKeys,
} from '../server/services/cash/screenMetrics.ts';

const LISTED = [
  'jobs', 'claimsAccepted', 'claimsRejected', 'usefulClaims', 'auditCompletion', 'readableSources',
  'openingsFiled', 'actionableOpenings', 'mechanismDiversity', 'constructedVariants', 'usableOffers', 'salesAndReceipts',
  'queue', 'utilization', 'idleTime', 'retries', 'providerFailure', 'providerQuota', 'cost',
  'improvementPrOutcomes',
];

let projectId: string;

beforeEach(async () => {
  ({ project: { id: projectId } } = await freshProject());
});

describe('rolling telemetry (TEL-07-1)', () => {
  it('declares every listed measure', () => {
    for (const key of LISTED) expect(telemetryMeasureKeys()).toContain(key);
  });

  it('carries every measure in all of the 1h, 6h and 24h windows with its window bounds and denominator wording', async () => {
    const now = new Date('2026-11-10T12:00:00.000Z');
    const reading = await rollingTelemetry(now);
    expect(Object.keys(reading.windows).sort()).toEqual(['1h', '24h', '6h']);
    for (const w of TELEMETRY_WINDOWS) {
      const figures = reading.windows[w.key];
      expect(figures.map((f) => f.measure).sort()).toEqual([...telemetryMeasureKeys()].sort());
      for (const f of figures) {
        expect(f.window.key).toBe(w.key);
        expect(f.window.until).toBe(now.toISOString());
        expect(Date.parse(f.window.until) - Date.parse(f.window.since)).toBe(w.ms);
        expect(f.denominatorIs.length).toBeGreaterThan(0);
      }
    }
  });

  it('reads a rate as null at a zero denominator, and counts zero rows as 0, not unknown', async () => {
    const reading = await rollingTelemetry(new Date('2000-01-01T00:00:00.000Z'));
    for (const w of TELEMETRY_WINDOWS) {
      for (const f of reading.windows[w.key]) {
        if (f.basis !== 'ROWS' || f.denominator !== 0) continue;
        expect(f.rate).toBeNull();
        expect(f.numerator).toBe(0);
      }
    }
    const claims = reading.windows['1h'].find((f) => f.measure === 'claimsAccepted')!;
    expect(claims.basis).toBe('ROWS');
    expect(claims.denominator).toBe(0);
    expect(claims.rate).toBeNull();
  });

  it('reads one shared queue snapshot and distinguishes delay, exhausted attempts and expired leases', async () => {
    const db = getDb();
    const now = '2026-11-10T12:00:00.000Z';
    const older = '2026-11-10T11:00:00.000Z';
    const due = '2026-11-10T11:45:00.000Z';
    const later = '2026-11-10T12:15:00.000Z';
    const workerId = 'queue-telemetry-worker';
    await db.run(
      `INSERT INTO workers (id, name, display_name, created_by_type, created_by_id, created_at, updated_at)
       VALUES (?, ?, 'Queue telemetry worker', 'SYSTEM', 'telemetry-test', ?, ?)`,
      [workerId, workerId, older, older],
    );
    const rows = [
      { id: 'ready', type: 'PLAN_OBJECTIVE', state: 'QUEUED', availableAt: due, attempts: 0, expiresAt: null },
      { id: 'exhausted', type: 'PLAN_OBJECTIVE', state: 'QUEUED', availableAt: older, attempts: 3, expiresAt: null },
      { id: 'delayed', type: 'PLAN_OBJECTIVE', state: 'QUEUED', availableAt: later, attempts: 1, expiresAt: null },
      { id: 'delayed-exhausted', type: 'PLAN_OBJECTIVE', state: 'QUEUED', availableAt: later, attempts: 3, expiresAt: null },
      { id: 'expired', type: 'RESEARCH_FRAGMENT', state: 'LEASED', availableAt: older, attempts: 1, expiresAt: now },
      { id: 'held', type: 'RESEARCH_FRAGMENT', state: 'LEASED', availableAt: older, attempts: 1, expiresAt: later },
      { id: 'done', type: 'PLAN_OBJECTIVE', state: 'SUCCEEDED', availableAt: older, attempts: 1, expiresAt: null },
    ];
    for (const { id, type, state, availableAt, attempts, expiresAt } of rows) {
      await db.run(
        `INSERT INTO work_items (id, project_id, work_type, state, available_at, attempt_count,
                                 lease_id, worker_id, lease_expires_at, created_by_type, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYSTEM', ?, ?)`,
        [id, projectId, type, state, availableAt, attempts, expiresAt ? `lease-${id}` : null, expiresAt ? workerId : null, expiresAt, older, older],
      );
    }
    const readAll = vi.spyOn(db, 'all');
    try {
      const reading = await rollingTelemetry(new Date(now));
      expect(readAll.mock.calls.filter(([sql]) => /FROM work_items\s+WHERE state/.test(sql))).toHaveLength(1);
      for (const window of TELEMETRY_WINDOWS) {
        expect(reading.windows[window.key].find((figure) => figure.measure === 'queue')).toMatchObject({
          numerator: 4, denominator: 6, groups: [{ key: 'PLAN_OBJECTIVE', count: 4 }],
        });
      }
      expect(reading.queue).toEqual([
        { key: 'PLAN_OBJECTIVE', ready: 1, delayed: 1, queuedExhausted: 2, leasedUnexpired: 0, leasedExpired: 0, oldestReadyAt: due },
        { key: 'RESEARCH_FRAGMENT', ready: 0, delayed: 0, queuedExhausted: 0, leasedUnexpired: 1, leasedExpired: 1, oldestReadyAt: null },
      ]);
    } finally {
      readAll.mockRestore();
    }
  });

  it('reads a measure whose rows cannot be read as UNKNOWN with no number, never 0', async () => {
    const db = getDb();
    await db.run('ALTER TABLE quota_pauses RENAME TO quota_pauses_hidden', []);
    try {
      const reading = await rollingTelemetry(new Date('2026-11-10T12:00:00.000Z'));
      for (const w of TELEMETRY_WINDOWS) {
        const quota = reading.windows[w.key].find((f) => f.measure === 'providerQuota')!;
        expect(quota.basis).toBe('UNKNOWN');
        expect(quota.numerator).toBeNull();
        expect(quota.denominator).toBeNull();
        expect(quota.rate).toBeNull();
        expect(quota.note).toMatch(/^unreadable:/);
        // the failure is confined to the measure that could not be read
        const others = reading.windows[w.key].filter((f) => f.measure !== 'providerQuota');
        expect(others.every((f) => f.basis === 'ROWS')).toBe(true);
      }
      expect(formatTelemetry(reading).join('\n')).toMatch(/providerQuota\s+1h unknown/);
    } finally {
      await db.run('ALTER TABLE quota_pauses_hidden RENAME TO quota_pauses', []);
    }
  });
});
