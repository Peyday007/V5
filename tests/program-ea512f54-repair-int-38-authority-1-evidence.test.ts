/**
 * INT-38-AUTHORITY repair, episode 1.
 *
 * r01.int-38-authority was cancelled on production by the statement timeout in
 * `SELECT ... FROM cash_events WHERE kind IN (?) ORDER BY created_at, id`,
 * which AUTH-34's `policyToActionEvidence` issued once per kind it reads
 * (decision, effect, stop/resume, suspension). It now reads every kind it needs
 * in one kind-filtered statement with no ORDER BY and sorts in memory, and must
 * judge exactly as before — including rows written out of created_at order and
 * same-instant ties broken by id.
 */
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { AUTHORITY_DECISION_KIND, AUTHORITY_EFFECT_KIND, EMERGENCY_RESUME_KIND, EMERGENCY_STOP_KIND } from '../server/services/cash/authority.ts';
import { AUTHORITY_SUSPENDED_KIND, policyToActionEvidence } from '../server/services/cash/authorityEvidence.ts';

let projectId = '';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const T = (n: number): string => `2026-12-01T00:00:0${n}.000Z`;

async function row(id: string, kind: string, at: string, detail: Record<string, unknown>): Promise<void> {
  await getDb().run(
    `INSERT INTO cash_events (id, project_id, opportunity_id, kind, actor_ref, summary, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, projectId, null, kind, 'BRAIN', kind, JSON.stringify(detail), at],
  );
}

function decision(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    action: 'SUBMIT_BID',
    consequenceClass: 'EXTERNALLY_CONSEQUENTIAL',
    path: 'API',
    disposition: 'AUTHORIZED',
    cause: 'OWNER_APPROVED',
    principal: 'usr_owner',
    scope: { projectId },
    policyVersion: 1,
    amountCents: 1000,
    ok: true,
    ...extra,
  };
}

const suspension = { heldCommitmentIds: [], heldCents: 0, remainingSafeWork: ['research'], needsAuthorization: 'SUBMIT_BID' };

/** Every cash_events statement policyToActionEvidence issues. */
async function judgedWithQueries(): Promise<{ ok: boolean; detail: string; cashQueries: string[] }> {
  const db = getDb();
  const all = vi.spyOn(db, 'all');
  const result = await policyToActionEvidence();
  const cashQueries = all.mock.calls.map((c) => String(c[0])).filter((sql) => /FROM\s+cash_events/i.test(sql));
  all.mockRestore();
  return { ...result, cashQueries };
}

describe('AUTH-34 evidence reads cash_events once, unsorted, and judges as before', () => {
  it('issues one kind-filtered cash_events query with no ORDER BY, and passes on rows written out of order', async () => {
    // Written newest first: the database's insertion order is the reverse of time.
    await row('cse_sus1', AUTHORITY_SUSPENDED_KIND, T(5), suspension);
    await row('cse_eff1', AUTHORITY_EFFECT_KIND, T(4), { disposition: 'PERFORMED', decisionId: 'cse_dec1', action: 'SUBMIT_BID' });
    await row('cse_dec1', AUTHORITY_DECISION_KIND, T(3), decision());
    await row('cse_res1', EMERGENCY_RESUME_KIND, T(2), {});
    await row('cse_stp1', EMERGENCY_STOP_KIND, T(1), {});

    const judged = await judgedWithQueries();
    expect(judged.ok).toBe(true);
    expect(judged.detail).toBe(
      '1 ledger decision(s) (0 on a browser path, 0 proposed only), each with principal, scope, class and grant version; no consequential effect under a stop or outside a grant; 1 effect receipt(s) (1 performed), each naming the authorization it followed; 1 suspension(s), each keeping its obligations and naming the renewal',
    );
    expect(judged.cashQueries).toHaveLength(1);
    expect(judged.cashQueries[0]).toMatch(/WHERE kind IN \(/);
    expect(judged.cashQueries.some((sql) => /ORDER BY/i.test(sql))).toBe(false);
  });

  it('still sees a stop that follows a resume, whatever order the rows were written in', async () => {
    await row('cse_dec1', AUTHORITY_DECISION_KIND, T(3), decision());
    await row('cse_stp1', EMERGENCY_STOP_KIND, T(2), {});
    await row('cse_res1', EMERGENCY_RESUME_KIND, T(1), {});
    const judged = await judgedWithQueries();
    expect(judged).toMatchObject({ ok: false, detail: 'decision cse_dec1 performed SUBMIT_BID while the emergency stop was on' });
    expect(judged.cashQueries).toHaveLength(1);
  });

  it('a resume that precedes the decision lifts the stop', async () => {
    await row('cse_dec1', AUTHORITY_DECISION_KIND, T(3), decision());
    await row('cse_res1', EMERGENCY_RESUME_KIND, T(2), {});
    await row('cse_stp1', EMERGENCY_STOP_KIND, T(1), {});
    expect((await policyToActionEvidence()).ok).toBe(true);
  });

  it('breaks a same-instant tie between decisions by id, as ORDER BY created_at, id did', async () => {
    // Both incomplete; the first in (created_at, id) order is the one named. Written in the other order.
    await row('cse_b', AUTHORITY_DECISION_KIND, T(1), decision({ action: '' }));
    await row('cse_a', AUTHORITY_DECISION_KIND, T(1), decision({ path: 'NOWHERE' }));
    await row('cse_0', AUTHORITY_DECISION_KIND, T(2), decision({ cause: '' }));
    expect(await policyToActionEvidence()).toEqual({ ok: false, detail: 'decision cse_a names no path' });
  });

  it('breaks a same-instant tie between effect receipts by id', async () => {
    await row('cse_dec1', AUTHORITY_DECISION_KIND, T(1), decision());
    await row('cse_effz', AUTHORITY_EFFECT_KIND, T(2), { disposition: 'PERFORMED', decisionId: 'cse_missing', action: 'SUBMIT_BID' });
    await row('cse_effa', AUTHORITY_EFFECT_KIND, T(2), { disposition: 'NOT_A_DISPOSITION' });
    expect(await policyToActionEvidence()).toEqual({ ok: false, detail: 'effect cse_effa does not say what happened' });
  });

  it('judges the earliest bad suspension first', async () => {
    await row('cse_dec1', AUTHORITY_DECISION_KIND, T(1), decision());
    await row('cse_sus2', AUTHORITY_SUSPENDED_KIND, T(3), { ...suspension, needsAuthorization: '' });
    await row('cse_sus1', AUTHORITY_SUSPENDED_KIND, T(2), { ...suspension, remainingSafeWork: [] });
    expect(await policyToActionEvidence()).toEqual({ ok: false, detail: 'suspension cse_sus1 names no safe work that continues' });
  });

  it('is still not demonstrated on an empty ledger', async () => {
    const judged = await judgedWithQueries();
    expect(judged).toMatchObject({ ok: false, detail: 'no authority decision is recorded on this Brain yet' });
    expect(judged.cashQueries).toHaveLength(1);
  });
});
