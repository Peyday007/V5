/**
 * Review finding repair-F2-2 (FALL-37-4, FALL-37-6): live promotion in the
 * preparation ranking could never fire, because the ranking reads failures
 * under the acquisition key (`acquisition:<projectId>`) and the only
 * production writer of failure records (the forecast watch) writes them under
 * a forecast claim id. The acquisition dependency's own failures are now
 * recorded under its own key, from its primary path's ordered contact results,
 * on the same refresh that ranks it (`fallbackPreparation.ts`
 * `prepareProjectFallbacks` → `fallbackPlanReading.ts recordAcquisitionFailures`).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { keepCashLedger, readFailureRecoveries } from '../server/services/quant/ledger.ts';
import { readFallbackPreparation } from '../server/services/quant/fallbackPreparation.ts';
import { acquisitionFailures, failedPathOf, openPrimaryFailures } from '../server/services/quant/fallbackPlanReading.ts';
import { forgetKnowledge, loadCashKnowledge } from '../server/services/quant/knowledge.ts';

const r = (id: string, result: string, day: number) => ({ id, result, at: new Date(Date.UTC(2026, 9, 1 + day)).toISOString() });

describe('acquisitionFailures: a failure is read from the path\'s own record', () => {
  it('pure: a run improbable under the path\'s own record is a failure; recovery is the next good result, unknown while the run is latest', () => {
    const delivered = Array.from({ length: 10 }, (_, i) => r(`d${i}`, 'BUYER_REPLIED', i));
    const ongoing = acquisitionFailures('acquisition:p', 'A @ email', [...delivered, r('u1', 'CONTACT_UNDELIVERABLE', 10), r('u2', 'CONTACT_UNDELIVERABLE', 12)]);
    expect(ongoing).toEqual([
      expect.objectContaining({
        occurrence: 'acquisition-failure:acquisition:p:A @ email:channel-stops-delivering:u1',
        dependency: 'acquisition:p',
        failureMode: 'channel-stops-delivering',
        failureClass: 'ACQUISITION:channel-stops-delivering',
        detectionDelayDays: 2,
        recovered: null,
        timeToHarmDays: null,
        tried: [],
      }),
    ]);
    const recovered = acquisitionFailures('acquisition:p', 'A @ email', [...delivered, r('u1', 'CONTACT_UNDELIVERABLE', 10), r('u2', 'CONTACT_UNDELIVERABLE', 11), r('d10', 'BUYER_REPLIED', 12)]);
    expect(recovered.map((f) => [f.failureMode, f.recovered])).toEqual([['channel-stops-delivering', true]]);
  });

  it('pure: noise is not failure, a path that never succeeded did not stop, and silence is judged over delivered results only', () => {
    const delivered = Array.from({ length: 10 }, (_, i) => r(`d${i}`, 'BUYER_REPLIED', i));
    expect(acquisitionFailures('k', 'A', [...delivered, r('u1', 'CONTACT_UNDELIVERABLE', 10)])).toEqual([]);
    expect(acquisitionFailures('k', 'A', Array.from({ length: 6 }, (_, i) => r(`u${i}`, 'CONTACT_UNDELIVERABLE', i)))).toEqual([]);
    const silent = acquisitionFailures('k', 'A', [
      ...Array.from({ length: 4 }, (_, i) => r(`a${i}`, 'BUYER_REPLIED', i)),
      r('s1', 'BUYER_SILENT', 4), r('x', 'CONTACT_UNDELIVERABLE', 5), r('s2', 'BUYER_SILENT', 6), r('s3', 'BUYER_SILENT', 7),
    ]);
    expect(silent.map((f) => [f.failureMode, f.occurrence.endsWith(':s1'), f.recovered])).toEqual([['prospects-stop-answering', true, null]]);
  });

  it('pure: each failure names the path it happened on, and only the current primary\'s are open against it', () => {
    const delivered = Array.from({ length: 10 }, (_, i) => r(`d${i}`, 'BUYER_REPLIED', i));
    const [onA] = acquisitionFailures('acquisition:p', 'A @ email', [...delivered, r('u1', 'CONTACT_UNDELIVERABLE', 10), r('u2', 'CONTACT_UNDELIVERABLE', 12)]);
    const rec = { ...onA!, detectionTimely: null, at: '' };
    expect(rec.path).toBe('A @ email');
    expect(failedPathOf({ ...rec, path: undefined })).toBe('A @ email');
    expect(openPrimaryFailures([rec], 'acquisition:p', 'A @ email (11 prospect(s) reached)')).toEqual([rec]);
    expect(openPrimaryFailures([rec], 'acquisition:p', 'B @ partner (20 prospect(s) reached)')).toEqual([]);
    // A record that names no path is the dependency's as a whole, whatever path is primary.
    const whole = { ...rec, occurrence: 'occ-whole', path: null };
    expect(openPrimaryFailures([whole], 'acquisition:p', 'B @ partner (20 prospect(s) reached)')).toEqual([whole]);
  });

});

describe('on production rows: the acquisition dependency records its own failures, and a live one promotes its safeguards', () => {
  let projectId: string;
  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
  });

  async function row(mechanism: string, channel: string, i: number, result: string, day: number): Promise<void> {
    await getDb().run(
      `INSERT INTO cash_outcomes (id, project_id, opportunity_id, kind, mechanism, channel, value_text, basis, request_key, created_at)
       VALUES (?, ?, ?, 'CONTACT_RESULT', ?, ?, ?, 'test row', ?, ?)`,
      [`cou_${mechanism}_${i}_${projectId}`.replace(/\W/g, '_'), projectId, `lead:${mechanism}:${i}`, mechanism, channel, result, `r:${mechanism}:${i}`, new Date(Date.UTC(2026, 9, 1 + day)).toISOString()],
    );
  }

  it('keeps raw contact histories contextual: no inferred failure, live promotion, or recovery', async () => {
    for (let i = 0; i < 8; i++) await row('Campaign A', 'email (Instantly)', i, 'BUYER_REPLIED', i);
    for (let i = 8; i < 11; i++) await row('Campaign A', 'email (Instantly)', i, 'CONTACT_UNDELIVERABLE', i);
    await row('Partner list', 'partner referral', 0, 'BUYER_REPLIED', 0);
    await keepCashLedger(projectId, []);
    expect(await readFailureRecoveries(projectId)).toEqual([]);
    expect((await readFallbackPreparation(projectId))!.ranked[0]).toMatchObject({ promoted: false, eligible: false, prepareEarly: false });
    // More outcome rows, even a new apparent leader and late reply, do not
    // repair the missing exposure, buyer identity or offer scope.
    for (let i = 1; i < 16; i++) await row('Partner list', 'partner referral', i, 'BUYER_REPLIED', 11 + i);
    await row('Campaign A', 'email (Instantly)', 11, 'BUYER_REPLIED', 30);
    await keepCashLedger(projectId, []);
    expect(await readFailureRecoveries(projectId)).toEqual([]);
    expect((await readFallbackPreparation(projectId))!.ranked[0]).toMatchObject({ promoted: false, eligible: false });
    forgetKnowledge();
    expect((await loadCashKnowledge(projectId)).fallbackDecision).toBeNull();
  });
});
