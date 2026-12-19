/**
 * INT-38-AUTHORITY repair, episode 1: the probe `r01.int-38-authority` failed on
 * production with `canceling statement due to statement timeout` in
 * `SELECT … FROM cash_events WHERE kind IN ($1) ORDER BY created_at, id`.
 *
 * `cash_events` has no index on `kind`, and the reader issued that statement
 * five times, four of them at once, each a full scan sorting its matches in the
 * database. The reader now takes one unsorted snapshot of every kind it needs
 * and orders it itself. These tests pin that it asks once, that it asks without
 * ORDER BY, and that it still reads the same rows in the same order.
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

describe('the INT-38 reader reads cash_events once, unsorted', () => {
  it('issues one kind-filtered cash_events statement covering every kind it reads, with no ORDER BY', async () => {
    await setEmergencyStop({ projectId, on: true, actorUserId: userId, reason: 'pause' });
    await setEmergencyStop({ projectId, on: false, actorUserId: userId, reason: 'resume' });
    const { statements, reading } = await readingWithStatements();
    expect(reading.ok).not.toBeUndefined();
    // REMEDY_CARRIED_OUT is read by this reader alone (AUTH-34's evidence never asks for it).
    const mine = statements.filter((s) => /FROM cash_events/.test(s.sql) && s.params.includes(REMEDY_CARRIED_OUT));
    expect(mine).toHaveLength(1);
    expect(mine[0]!.sql).not.toMatch(/ORDER BY/i);
    expect([...mine[0]!.params].sort()).toEqual([...READER_KINDS].sort());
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

  it('with nothing performed, the verdict is unchanged: nothing performed yet, proving nothing', async () => {
    const reading = await actionsObeyAuthorityOnRows();
    expect(reading.ok).toBe(true);
    expect(reading.counts.effects).toBe(0);
    expect(reading.detail).toMatch(/^nothing performed yet/);
  });
});

/**
 * F2 (review round 1): the reader's cost claims are measurements, not figures.
 * What can be measured here is the statement count and the query plan; the plan
 * also records, honestly, that the scan itself is still there.
 */
describe('the cost claims are measured', () => {
  const planOf = async (sql: string, params: unknown[]): Promise<string> =>
    (await getDb().all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params as never)).map((r) => r.detail).join(' | ');

  it('five sorted statements became one unsorted one', async () => {
    const { statements } = await readingWithStatements();
    const kindReads = statements.filter((s) => /FROM cash_events\s+WHERE kind IN/.test(s.sql));
    expect(kindReads).toHaveLength(1);
    expect(kindReads.every((s) => !/ORDER BY/i.test(s.sql))).toBe(true);
  });

  it('on SQLite: both shapes scan cash_events; only the old one builds a temporary B-tree to sort', async () => {
    if (getDb().dialect !== 'sqlite') return;
    const { statements } = await readingWithStatements();
    const mine = statements.find((s) => /FROM cash_events\s+WHERE kind IN/.test(s.sql));
    expect(mine).toBeDefined();
    const now = await planOf(mine!.sql, mine!.params);
    const before = await planOf(`SELECT id, project_id, kind, detail, created_at FROM cash_events WHERE kind IN (?) ORDER BY created_at, id`, [AUTHORITY_DECISION_KIND]);
    expect(before).toMatch(/TEMP B-TREE FOR ORDER BY/);
    expect(now).not.toMatch(/TEMP B-TREE/);
    // The full scan the reviewer named is still there: no index leads on kind.
    expect(before).toMatch(/SCAN cash_events/);
    expect(now).toMatch(/SCAN cash_events/);
  });
});
