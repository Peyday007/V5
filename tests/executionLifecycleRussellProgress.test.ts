/**
 * EXECUTION:supervision_stale — a long Russell tick that is making progress is not a stalled one.
 *
 * Production 2026-12-13 → 12-19: "no Russell tick started or finished since …" was recorded 229 times and cleared
 * 129 times. `russell_cycle.updated_at` was written only at a tick's claim and its completion, so every tick longer
 * than the 30-minute supervision bound read as stopped while it was working through its passes. Each settled pass
 * now stamps progress (fenced on the tick's generation and owner); a pass that never settles stamps nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { claimCycle } from '../server/repos/russellCycle.ts';
import { executionLifecycle } from '../server/services/engineering/watchdog.ts';
import { beginRussellProgress, runPass } from '../server/services/russell/loop.ts';

const RUSSELL_STALE = /no Russell tick started or finished since/;
const FORTY_MIN_AGO = () => new Date(Date.now() - 40 * 60_000).toISOString();

let owner = '';
let generation = 0;

beforeEach(async () => {
  process.env['BRAIN_RUSSELL_PASS_LIMIT_MS'] = '1000';
  await freshProject();
  owner = `test-owner-${Math.random().toString(36).slice(2, 10)}`;
  // Release any lease left by another suite so this owner can claim the singleton.
  await getDb().run('UPDATE russell_cycle SET lease_owner = NULL, lease_expires_at = NULL');
  const claim = await claimCycle({ owner, leaseMs: 60 * 60_000 });
  expect(claim.ok).toBe(true);
  generation = claim.generation!;
  // The tick was claimed forty minutes ago and the previous one finished before that: the recorded failure's input.
  await getDb().run('UPDATE russell_cycle SET updated_at = ?, last_ran_at = ?', [FORTY_MIN_AGO(), FORTY_MIN_AGO()]);
});

afterEach(async () => {
  delete process.env['BRAIN_RUSSELL_PASS_LIMIT_MS'];
  await getDb().run('UPDATE russell_cycle SET lease_owner = NULL, lease_expires_at = NULL WHERE lease_owner = ?', [owner]);
});

describe('Russell supervision reads progress from settled passes', () => {
  it('reproduces the failure: a tick claimed 40 min ago with nothing settled reads stale', async () => {
    expect((await executionLifecycle(new Date(), 0)).supervision.reason).toMatch(RUSSELL_STALE);
  });

  it('a long tick whose passes keep settling is not read as stopped', async () => {
    const report = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    const end = beginRussellProgress(report, owner, generation);
    try {
      expect(await runPass(report, 'progress-ok', async () => undefined)).toBe(true);
      expect((await executionLifecycle(new Date(), 0)).supervision.reason).not.toMatch(RUSSELL_STALE);
      // A pass that settled with an error is progress too.
      await getDb().run('UPDATE russell_cycle SET updated_at = ?', [FORTY_MIN_AGO()]);
      expect(await runPass(report, 'progress-throws', async () => { throw new Error('ordinary failure'); })).toBe(false);
      expect((await executionLifecycle(new Date(), 0)).supervision.reason).not.toMatch(RUSSELL_STALE);
    } finally {
      end();
    }
  });

  it('a pass that never settles stamps nothing, so a hung tick still reads stale', async () => {
    const report = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    const end = beginRussellProgress(report, owner, generation);
    let release: () => void = () => undefined;
    const never = new Promise<void>((resolve) => (release = resolve));
    try {
      expect(await runPass(report, 'progress-hung', () => never, 20)).toBe(false);
      expect(report.passFailures[0]?.error).toMatch(/did not settle/);
      expect((await executionLifecycle(new Date(), 0)).supervision.reason).toMatch(RUSSELL_STALE);
    } finally {
      release();
      end();
    }
  });

  it('a superseded generation, another report or a disarmed tick stamps nothing', async () => {
    const report = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    const before = (await getDb().get<{ updated_at: string }>('SELECT updated_at FROM russell_cycle'))!.updated_at;

    const endStale = beginRussellProgress(report, owner, generation - 1);
    expect(await runPass(report, 'progress-superseded', async () => undefined)).toBe(true);
    endStale();

    const end = beginRussellProgress(report, owner, generation);
    const other = { passFailures: [] as { pass: string; error: string }[], deferred: [] as string[] };
    expect(await runPass(other, 'progress-other-report', async () => undefined)).toBe(true);
    end();
    expect(await runPass(report, 'progress-disarmed', async () => undefined)).toBe(true);

    expect((await getDb().get<{ updated_at: string }>('SELECT updated_at FROM russell_cycle'))!.updated_at).toBe(before);
    expect((await executionLifecycle(new Date(), 0)).supervision.reason).toMatch(RUSSELL_STALE);
  });
});
