import { afterEach, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { laneCoverage } from '../server/services/freeLane/coverage.ts';
import { freshProject, teardown } from './helpers.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await teardown();
});

it('leaves historical consumption unknown on its statement deadline and keeps readiness usable', async () => {
  await freshProject();
  const db = getDb();
  const healthy = await laneCoverage(new Date(), { consumption: true });
  expect(healthy.consumedLastDay).toBe(0);
  if (db.dialect === 'postgres') {
    await db.transaction(async () => {
      await db.run("SET LOCAL statement_timeout = '20s'");
      expect((await laneCoverage(new Date(), { consumption: true })).consumedLastDay).toBe(0);
      expect(await db.get('SHOW statement_timeout')).toMatchObject({ statement_timeout: '20s' });
    });
  }
  const get = db.get.bind(db);
  const fail = new Error('canceling statement due to statement timeout');
  const timeout = vi.spyOn(db, 'get').mockImplementation((sql, params) => {
    if (!sql.includes('WITH recently_submitted')) return get(sql, params);
    if (db.dialect === 'postgres') return get('SELECT pg_sleep(6)');
    return Promise.reject(fail);
  });
  expect(await laneCoverage(new Date(), { consumption: true })).toEqual({ ...healthy, consumedLastDay: null });
  timeout.mockRestore();
  expect(await laneCoverage(new Date(), { consumption: true })).toEqual(healthy);

  for (const failure of [
    new Error('relation does not exist'),
    Object.assign(new Error('canceling statement due to user request'), { code: '57014' }),
  ]) {
    const badRead = vi.spyOn(db, 'get').mockImplementation((sql, params) =>
      sql.includes('WITH recently_submitted') ? Promise.reject(failure) : get(sql, params));
    try {
      await expect(laneCoverage(new Date(), { consumption: true })).rejects.toBe(failure);
    } finally {
      badRead.mockRestore();
    }
  }
}, 20_000);
