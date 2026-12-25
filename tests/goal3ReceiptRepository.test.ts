import { it, expect, vi } from 'vitest';
import { recordCashEvidenceEventOnce } from '../server/repos/cashMode.ts';
const held = vi.hoisted(() => ({ rows: new Map<string, unknown[]>(), run: vi.fn(async (sql: string, params: unknown[]) => {
  expect(sql).toContain('ON CONFLICT (id) DO NOTHING'); expect(sql).toContain('NULL');
  const key = String(params[0]); if (held.rows.has(key)) return {changes:0};
  held.rows.set(key, params); return {changes:1};
}) }));
vi.mock('../server/db/database.ts', () => ({ getDb: () => ({run: held.run}) }));
vi.mock('../server/repos/util.ts', () => ({toJson: JSON.stringify, nowIso: ()=>'2026-12-24T23:00:00Z', newId: ()=>{throw Error('random key is not idempotent');},parseJson: JSON.parse}));
it('uses deterministic project-scoped receipt keys and retains distinct changed readings', async () => {
  const base={projectId:'p',kind:'CASH_PROVIDER_REPLY_RECEIPT',actorRef:'BRAIN',summary:'diagnostic',receiptKey:'email:status-1',detail:{interestStatus:1}};
  expect(await recordCashEvidenceEventOnce(base)).toBe(true);
  expect(await recordCashEvidenceEventOnce(base)).toBe(false);
  expect(await recordCashEvidenceEventOnce({...base,projectId:'q'})).toBe(true);
  expect(await recordCashEvidenceEventOnce({...base,receiptKey:'email:status-4',detail:{interestStatus:4}})).toBe(true);
  expect(held.rows.size).toBe(3);
  expect([...held.rows.values()].filter(row=>row[1]==='p').map(row=>JSON.parse(String(row[5])).interestStatus)).toEqual([1,4]);
});
