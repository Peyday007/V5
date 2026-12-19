/**
 * INT-38-AUTHORITY repair, episode 1: the probe `r01.int-38-authority` failed on
 * production with `canceling statement due to statement timeout` in
 * `SELECT … FROM cash_events WHERE kind IN ($1) ORDER BY created_at, id`.
 *
 * The cause was the scan, not the sort: `cash_events` has no index that leads
 * on `kind`, so a statement filtered only by kind reads the whole table. The
 * reader now reaches its rows through the `(opportunity_id, kind, created_at)`
 * index — the null-opportunity range plus one range per opportunity a loose
 * index scan finds — and orders them itself. These tests pin that no statement
 * it sends scans `cash_events`, that none sorts in the database, and that it
 * still reads the same rows in the same order, opportunity rows included.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { createAuthority } from '../server/repos/cashAuthority.ts';
import { recordCashEvent } from '../server/repos/cashMode.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import {
  ALWAYS_PROHIBITED_COMMERCIAL,
  AUTHORITY_DECISION_KIND,
  AUTHORITY_EFFECT_KIND,
  COMMERCIAL_ACTIONS,
  EMERGENCY_RESUME_KIND,
  EMERGENCY_STOP_KIND,
  setEmergencyStop,
} from '../server/services/cash/authority.ts';
import { AUTHORITY_SUSPENDED_KIND } from '../server/services/cash/authorityEvidence.ts';
import { REMEDY_CARRIED_OUT } from '../server/services/cash/deliverables/exceptions.ts';
import { actionsObeyAuthorityOnRows } from '../server/services/cash/authorityIntegration.ts';
import { clearAdapters } from '../server/services/effects/adapter.ts';

let projectId = '';
let userId = '';

beforeEach(async () => {
  clearAdapters();
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `int38r1-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize additional usable cash over the next few weeks.' })).ok).toBe(true);
  await createAuthority({
    projectId, ownerUserId: userId, createdByUserId: userId, name: 'Cash Mode commercial authority',
    allowedActions: [...COMMERCIAL_ACTIONS], prohibitions: [...ALWAYS_PROHIBITED_COMMERCIAL],
    maxCommittedCents: 500_000, maxPerActionCents: 200_000, maxConcurrent: 5, currency: 'USD',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  clearAdapters();
});

/** Every statement the reading sends through `all`, with its parameters. */
async function readingWithStatements(): Promise<{ statements: { sql: string; params: unknown[] }[]; reading: Awaited<ReturnType<typeof actionsObeyAuthorityOnRows>> }> {
  const db = getDb();
  const statements: { sql: string; params: unknown[] }[] = [];
  const original = db.all.bind(db);
  vi.spyOn(db, 'all').mockImplementation(((sql: string, params?: unknown[]) => {
    statements.push({ sql, params: params ?? [] });
    return original(sql, params as never);
  }) as typeof db.all);
  const reading = await actionsObeyAuthorityOnRows();
  return { statements, reading };
}

const READER_KINDS = [AUTHORITY_DECISION_KIND, AUTHORITY_EFFECT_KIND, REMEDY_CARRIED_OUT, AUTHORITY_SUSPENDED_KIND, EMERGENCY_STOP_KIND, EMERGENCY_RESUME_KIND];

const POSTGRES = Boolean(process.env['BRAIN_TEST_DATABASE_URL']);

/** SQLite's plan lines for a statement that read `cash_events` without an index. */
async function tableScans(sql: string, params: unknown[]): Promise<string[]> {
  const plan = await getDb().all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params as never);
  return plan.map((p) => p.detail).filter((d) => /^SCAN (cash_events|c)\b/.test(d) && !/INDEX/.test(d));
}

describe('the INT-38 reader reaches cash_events through an index, unsorted', () => {
  it('sends no kind-only statement: every read of a kind is bounded by opportunity_id, and none sorts in the database', async () => {
    await setEmergencyStop({ projectId, on: true, actorUserId: userId, reason: 'pause' });
    await setEmergencyStop({ projectId, on: false, actorUserId: userId, reason: 'resume' });
    await recordCashEvent({ projectId, opportunityId: 'opp_int38_a', kind: REMEDY_CARRIED_OUT, actorRef: 'BRAIN', summary: 'carried out' });
    const { statements, reading } = await readingWithStatements();
    expect(reading.ok).not.toBeUndefined();
    // REMEDY_CARRIED_OUT is read by this reader alone (AUTH-34's evidence never asks for it).
    const mine = statements.filter((s) => /FROM cash_events/.test(s.sql) && s.params.includes(REMEDY_CARRIED_OUT));
    expect(mine.length).toBeGreaterThanOrEqual(2);
    for (const s of mine) {
      expect(s.sql).toMatch(/WHERE opportunity_id (IS NULL|IN \()/);
      expect(s.sql).not.toMatch(/ORDER BY/i);
      expect(s.params.filter((p) => READER_KINDS.includes(p as string)).sort()).toEqual([...READER_KINDS].sort());
    }
    expect(statements.some((s) => /FROM cash_events\s+WHERE kind IN/i.test(s.sql))).toBe(false);
  });

  it.skipIf(POSTGRES)('is served by an index on every statement it sends: no plan scans the cash_events table', async () => {
    await setEmergencyStop({ projectId, on: true, actorUserId: userId, reason: 'pause' });
    for (let i = 0; i < 3; i++) {
      await recordCashEvent({ projectId, opportunityId: `opp_int38_${i}`, kind: REMEDY_CARRIED_OUT, actorRef: 'BRAIN', summary: 'carried out' });
      await recordCashEvent({ projectId, opportunityId: `opp_int38_${i}`, kind: 'UNRELATED_KIND', actorRef: 'BRAIN', summary: 'not read' });
    }
    const { statements } = await readingWithStatements();
    const reads = statements.filter((s) => /FROM cash_events/.test(s.sql) && s.params.includes(REMEDY_CARRIED_OUT) || /WITH RECURSIVE/.test(s.sql));
    expect(reads.length).toBeGreaterThanOrEqual(3);
    for (const s of reads) expect(await tableScans(s.sql, s.params)).toEqual([]);
    // The statement production cancelled is a table scan here too, so the check above can fail.
    expect(await tableScans(`SELECT id FROM cash_events WHERE kind IN (?)`, [AUTHORITY_DECISION_KIND])).not.toEqual([]);
  });
});

describe('the snapshot reads the same rows, in the same order, as the statements it replaced', () => {
  it('counts what the five sorted statements would have read, and orders a same-instant tie by id', async () => {
    await setEmergencyStop({ projectId, on: true, actorUserId: userId, reason: 'pause' });
    await setEmergencyStop({ projectId, on: false, actorUserId: userId, reason: 'resume' });
    // A suspension recorded in the same instant as another, inserted out of id order.
    const at = '2026-12-01T00:00:00.000Z';
    for (const id of ['cse_zz_tie', 'cse_aa_tie']) {
      await getDb().run(
        `INSERT INTO cash_events (id, project_id, opportunity_id, kind, actor_ref, summary, detail, created_at) VALUES (?, ?, NULL, ?, 'BRAIN', 'held', ?, ?)`,
        [id, projectId, AUTHORITY_SUSPENDED_KIND, JSON.stringify({ heldCommitmentIds: ['cmt_gone'] }), at],
      );
    }
    await recordCashEvent({ projectId, kind: 'UNRELATED_KIND', actorRef: 'BRAIN', summary: 'not read' });

    const legacy = async (kinds: string[]) =>
      getDb().all<{ id: string }>(`SELECT id, project_id, kind, detail, created_at FROM cash_events WHERE kind IN (${kinds.map(() => '?').join(', ')}) ORDER BY created_at, id`, kinds);
    const reading = await actionsObeyAuthorityOnRows();
    expect(reading.counts.decisions).toBe((await legacy([AUTHORITY_DECISION_KIND])).length);
    expect(reading.counts.suspensions).toBe((await legacy([AUTHORITY_SUSPENDED_KIND])).length);
    expect(reading.counts.remedies).toBe((await legacy([REMEDY_CARRIED_OUT])).length);
    // The first suspension in (created_at, id) order is the one the reading names: cse_aa_tie, not the one inserted first.
    expect(reading.ok).toBe(false);
    expect(reading.violation?.rowId).toBe('cse_aa_tie');
  });

  it('reads every row that carries an opportunity, across more opportunities than one indexed probe holds', async () => {
    for (let i = 0; i < 205; i++) {
      await recordCashEvent({ projectId, opportunityId: `opp_int38_${String(i).padStart(3, '0')}`, kind: REMEDY_CARRIED_OUT, actorRef: 'BRAIN', summary: 'carried out' });
    }
    await recordCashEvent({ projectId, opportunityId: 'opp_int38_000', kind: 'UNRELATED_KIND', actorRef: 'BRAIN', summary: 'not read' });
    await recordCashEvent({ projectId, opportunityId: 'opp_int38_204', kind: AUTHORITY_SUSPENDED_KIND, actorRef: 'BRAIN', summary: 'held', detail: { heldCommitmentIds: [] } });
    const legacy = async (kinds: string[]) =>
      getDb().all<{ id: string }>(`SELECT id FROM cash_events WHERE kind IN (${kinds.map(() => '?').join(', ')})`, kinds);
    const reading = await actionsObeyAuthorityOnRows();
    expect(reading.counts.remedies).toBe((await legacy([REMEDY_CARRIED_OUT])).length);
    expect(reading.counts.remedies).toBeGreaterThanOrEqual(205);
    expect(reading.counts.suspensions).toBe((await legacy([AUTHORITY_SUSPENDED_KIND])).length);
    expect(reading.counts.suspensions).toBeGreaterThanOrEqual(1);
  });

  it('with nothing performed, the verdict is unchanged: nothing performed yet, proving nothing', async () => {
    const reading = await actionsObeyAuthorityOnRows();
    expect(reading.ok).toBe(true);
    expect(reading.counts.effects).toBe(0);
    expect(reading.detail).toMatch(/^nothing performed yet/);
  });
});

/**
 * F1 (review round 2): the cost claims stay measured (§33), and now they say
 * the scan is gone. The plan of the statement production cancelled is pinned
 * beside the plan of every statement the reader sends, so the comparison fails
 * if either side changes.
 */
describe('the cost claims are measured', () => {
  const planOf = async (sql: string, params: unknown[]): Promise<string> =>
    (await getDb().all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params as never)).map((r) => r.detail).join(' | ');

  it('on SQLite: the cancelled statement scans cash_events and sorts; no statement the reader sends does either', async () => {
    if (getDb().dialect !== 'sqlite') return;
    await recordCashEvent({ projectId, opportunityId: 'opp_int38_plan', kind: REMEDY_CARRIED_OUT, actorRef: 'BRAIN', summary: 'carried out' });
    const before = await planOf(`SELECT id, project_id, kind, detail, created_at FROM cash_events WHERE kind IN (?) ORDER BY created_at, id`, [AUTHORITY_DECISION_KIND]);
    expect(before).toMatch(/SCAN cash_events/);
    expect(before).toMatch(/TEMP B-TREE FOR ORDER BY/);
    const { statements } = await readingWithStatements();
    const reads = statements.filter((s) => (/FROM cash_events/.test(s.sql) && s.params.includes(REMEDY_CARRIED_OUT)) || /WITH RECURSIVE/.test(s.sql));
    expect(reads.length).toBeGreaterThanOrEqual(3);
    for (const s of reads) {
      const now = await planOf(s.sql, s.params);
      expect(now).toMatch(/idx_cash_events_opportunity/);
      expect(now).not.toMatch(/SCAN cash_events(?! USING)/);
      expect(now).not.toMatch(/TEMP B-TREE/);
    }
  });
});
