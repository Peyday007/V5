/** Controlled provider responses against real parser/synchronizer. No real
 * contact, API requests, DB writes, or historical event claims. */
import { describe, expect, it, vi } from 'vitest';
import { BRAIN_CAMPAIGN_NAME, readInstantlyReplies } from '../server/services/cash/providers/instantly.ts';
import { syncInstantlyReplies } from '../server/services/cash/providers/instantlySync.ts';
import type { FetchLike } from '../server/services/cash/providers/http.ts';
const io = vi.hoisted(() => ({
  record: vi.fn(async (input: Record<string, unknown>): Promise<{ ok: boolean; message: string; value: Record<string, unknown> }> => ({ ok: true, message: 'Recorded.', value: { ...input, projectId: 'project-a', recordedBy: input.actorRef } })),
  contact: vi.fn(async () => ({ id: 'contact-a', opportunityId: 'deal-a' })),
}));
vi.mock('../server/repos/cashActions.ts', () => ({ contactByReference: io.contact }));
vi.mock('../server/services/cash/journey/deal.ts', () => ({ recordObservation: io.record }));
vi.mock('../server/services/cash/authority.ts', () => ({ BRAIN_PRINCIPAL: 'BRAIN', AUTHORITY_DECISION_KIND: 'test', decideAction: () => { throw Error('effect not permitted'); }, recordEffectReceipt: () => { throw Error('effect not permitted'); } }));
vi.mock('../server/repos/cashMode.ts', () => ({ cashEventsOfKind: () => { throw Error('database not available'); }, cashEventsOfKindInProject: () => { throw Error('database not available'); } }));
const campaign = '22222222-3333-4444-5555-666666666666';
const env = { BRAIN_MESSAGING_PROVIDER: 'instantly', INSTANTLY_API_KEY: 'instantly_test_key_goal3_receipt' } as NodeJS.ProcessEnv;
const good = { id: 'em-good', campaign_id: campaign, lead_id: 'lead-a', ue_type: 2, is_auto_reply: 0, timestamp_email: '2026-11-12T10:00:00.000Z', i_status: 4 };
function fake(rows: unknown[]): FetchLike {
  return async (url, init) => {
    if (init.method !== 'GET') throw Error('external mutation forbidden');
    const path = new URL(url).pathname.replace('/api/v2', '');
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (path.startsWith('/accounts')) return json({ items: [{ email: 'sender@example.test', status: 1, warmup_status: 1, daily_limit: 50 }] });
    if (path.startsWith('/campaigns')) return json({ items: [{ id: campaign, name: BRAIN_CAMPAIGN_NAME, status: 1 }] });
    if (path.startsWith('/emails')) return json({ items: rows });
    throw Error('unexpected path');
  };
}
describe('provider receipt integrity before attribution', () => {
  it('never substitutes record creation time for an absent email event time or coerces a malformed status to accepted', async () => {
    const rows = [
      { ...good, id: 'em-missing-time', timestamp_email: undefined, timestamp_created: '2026-11-14T12:00:00Z' },
      { ...good, id: 'em-invalid-time', timestamp_email: 'not a date' },
      { ...good, id: 'em-invalid-status', i_status: [4] },
    ];
    const r = await readInstantlyReplies({ campaignId: campaign, fetch: fake(rows), env });
    expect(r.ok).toBe(true);
    if (!r.ok) throw Error(r.reason);
    expect(r.replies.map((r) => [r.emailId, r.at, r.interestStatus])).toEqual([
      ['em-missing-time', null, 4], ['em-invalid-time', null, 4], ['em-invalid-status', good.timestamp_email, null],
    ]);
  });
  it('does not attach missing-time, missing-scope, or foreign-campaign email receipts to a deal, but retains a diagnostic', async () => {
    io.record.mockClear(); io.contact.mockClear();
    const report = await syncInstantlyReplies('project-a', { env, fetch: fake([
      { ...good, id: 'em-no-time', timestamp_email: undefined },
      { ...good, id: 'em-no-campaign', campaign_id: undefined },
      { ...good, id: 'em-other', campaign_id: 'other-campaign' },
      good,
    ]) });
    expect(io.contact).toHaveBeenCalledTimes(1);
    expect(io.record).toHaveBeenCalledTimes(2);
    expect(io.record.mock.calls.every(([input]) => (input as { observedAt?: string }).observedAt === good.timestamp_email)).toBe(true);
    expect(report).toMatchObject({ read: 4, recorded: 1, answers: 1, unmatched: 3, unattributed: [
      { emailId: 'em-no-time', reason: 'MISSING_OR_INVALID_EVENT_TIME' },
      { emailId: 'em-no-campaign', reason: 'UNVERIFIED_CAMPAIGN' },
      { emailId: 'em-other', reason: 'UNVERIFIED_CAMPAIGN' },
    ] });
  });
  it('deduplicates an identical receipt and holds conflicting email identity and unknown auto-reply status', async () => {
    io.record.mockClear(); io.contact.mockClear();
    const report = await syncInstantlyReplies('project-a', { env, fetch: fake([
      good, good,
      { ...good, id: 'conflict', lead_id: 'lead-a' },
      { ...good, id: 'conflict', lead_id: 'lead-b' },
      { ...good, id: 'unknown-auto', is_auto_reply: [0] },
      { ...good, id: 'invalid-calendar', timestamp_email: '2026-02-30T10:00:00.000Z' },
      { ...good, id: 'invalid-hour', timestamp_email: '2026-11-12T24:00:00.000Z' },
    ]) });
    expect(io.contact).toHaveBeenCalledTimes(1);
    expect(io.record).toHaveBeenCalledTimes(2);
    expect(report).toMatchObject({ read: 5, recorded: 1, answers: 1, unmatched: 4, unattributed: [
      { emailId: 'conflict', reason: 'CONFLICTING_EMAIL_ID' },
      { emailId: 'unknown-auto', reason: 'UNVERIFIED_REPLY_TYPE' },
      { emailId: 'invalid-calendar', reason: 'MISSING_OR_INVALID_EVENT_TIME' },
      { emailId: 'invalid-hour', reason: 'MISSING_OR_INVALID_EVENT_TIME' },
    ] });
  });
  it('does not mint a status acceptance on a different deal when a previous idempotent email receipt is already bound', async () => {
    io.record.mockClear(); io.contact.mockClear();
    io.record.mockResolvedValueOnce({ ok: true, message: 'This observation was already recorded.', value: {
      projectId: 'project-a', opportunityId: 'other-deal', kind: 'BUYER_REPLIED', source: 'PROVIDER',
      evidenceRef: 'instantly:email:em-good;contact=old-contact', observedAt: good.timestamp_email, requestKey: 'observation:instantly:em-good', recordedBy: 'BRAIN',
    } });
    const report = await syncInstantlyReplies('project-a', { env, fetch: fake([good]) });
    expect(io.record).toHaveBeenCalledTimes(1);
    expect(report).toMatchObject({ recorded: 0, answers: 0, unmatched: 1, unattributed: [{ emailId: 'em-good', reason: 'OBSERVATION_BINDING_CONFLICT' }] });
  });
});
