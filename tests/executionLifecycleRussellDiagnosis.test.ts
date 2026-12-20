/**
 * A stale Russell reading names where the tick is stuck (M-MISLEADING-DIAGNOSIS). Production 2026-12-13→12-19
 * recorded "no Russell tick started or finished since …" 229 times on unchanged input: the text named the symptom,
 * never the awaited pass, so each repair attempt guessed again.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { executionLifecycle } from '../server/services/engineering/watchdog.ts';
import { observeRussellPass, observeRussellTick } from '../server/services/planning/planningMeter.ts';

const PREFIX = /^(.*; )?no Russell tick started or finished since /;

async function stampRussell(minutesAgo: number): Promise<void> {
  const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  await getDb().run('UPDATE russell_cycle SET updated_at = ?, last_ran_at = ?', [at, at]);
}

beforeEach(async () => {
  await freshProject();
});

describe('a stale Russell reading names the first blocked transition', () => {
  it('names the awaited pass when this instance holds the tick', async () => {
    await stampRussell(40);
    const report = {};
    const release = observeRussellTick(report, 7);
    let reason = '';
    try {
      await observeRussellPass(report, 'x', async () => {
        reason = (await executionLifecycle(new Date(), 0)).supervision.reason;
      });
    } finally {
      release();
    }
    expect(reason).toMatch(PREFIX);
    expect(reason).toMatch(/no Russell tick started or finished since [^;]+; tick 7 awaiting pass x for 0 min/);
  });

  it('says no tick is held when this instance holds none', async () => {
    await stampRussell(40);
    const reading = await executionLifecycle(new Date(), 0);
    expect(reading.supervision.stale).toBe(true);
    expect(reading.supervision.reason).toMatch(PREFIX);
    expect(reading.supervision.reason).toMatch(/no Russell tick started or finished since [^;]+; no tick held by this instance/);
  });

  it('leaves the reason unchanged within the bound', async () => {
    await stampRussell(5);
    const reason = (await executionLifecycle(new Date(), 0)).supervision.reason;
    expect(reason).not.toMatch(/Russell tick/);
    expect(reason).not.toMatch(/tick held|awaiting pass/);
  });
});
