/**
 * One offering, one opening (Glass Ball 2, 2026-12-05).
 *
 * Production held ten records of one idea — lead-safe (EPA RRP) certification
 * booking for Philadelphia landlords — six of them route proposals with no
 * source document and the rest harvests of different documents, each planned
 * on its own price ($25, $79, $99, $199). `duplicates.ts` joined records only
 * by source document, and its guarded write refused any record carrying
 * evidence, which every route proposal and harvest writes in the pass that
 * files it. These pin the offering identity, the write that links a researched
 * record without touching its evidence, and the contested price the survivor's
 * plan reads instead of whichever record survived.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, getOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { cardFactsFor, recordCardFact } from '../server/repos/cashCardFacts.ts';
import { markDuplicateOpenings, offeringGroups, sameOffering } from '../server/services/cash/duplicates.ts';
import { modelOpportunity } from '../server/services/cash/goalScenario.ts';
import { getDb } from '../server/db/database.ts';

const card = (payer: string, offerScope: string, currency = 'USD') => ({ payer, offerScope, currency });

describe('sameOffering: the same buyers paying for the same thing, from the card columns', () => {
  it('joins a narrower wording of the buyer and the deliverable, whatever the punctuation or order', () => {
    expect(sameOffering(card('Philadelphia landlords', 'Lead‑safe certification'), card('Philadelphia rental landlords', 'lead-safe certification booking via certified dust-wipe technicians'))).toBe(true);
    expect(sameOffering(card('Landlords in Philadelphia', 'Lead-Safe Certifications'), card('Philadelphia landlords', 'lead safe certification'))).toBe(true);
  });

  it('keeps a different buyer, a different deliverable, a one-word market and another currency apart', () => {
    expect(sameOffering(card('Philadelphia landlords', 'lead-safe certification'), card('Baltimore landlords', 'lead-safe certification'))).toBe(false);
    expect(sameOffering(card('Philadelphia landlords', 'lead-safe certification'), card('Philadelphia landlords', 'rental licence renewal'))).toBe(false);
    expect(sameOffering(card('landlords', 'lead-safe certification'), card('Philadelphia landlords', 'lead-safe certification'))).toBe(false);
    expect(sameOffering(card('Philadelphia landlords', 'lead-safe certification'), card('Philadelphia landlords', 'lead-safe certification', 'EUR'))).toBe(false);
    expect(sameOffering({ payer: null, offerScope: 'lead-safe certification', currency: 'USD' }, card('Philadelphia landlords', 'lead-safe certification'))).toBe(false);
  });

  it('groups every record of the offering, transitively, and leaves a lone offering out', () => {
    const rows = [
      { id: 'a', ...card('Philadelphia landlords', 'lead-safe certification') },
      { id: 'b', ...card('Philadelphia rental landlords', 'lead-safe certification booking') },
      { id: 'c', ...card('Philadelphia rental property landlords', 'lead-safe certification booking via Thumbtack') },
      { id: 'd', ...card('Small Shopify stores', 'holiday email campaigns') },
    ];
    const groups = offeringGroups(rows);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.map((one) => one.id).sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('markDuplicateOpenings: researched records of one offering converge, and keep their evidence', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';
  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `offering-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Collect 10000 dollars of settled cash within 30 days.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function route(title: string, payer: string, offer: string, price: number, at: string) {
    const created = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'EXPLICIT_PAID_REQUEST', currency: 'USD', requiredCapabilities: [] });
    await updateOpportunity(created.id, { payer, offer_scope: offer, price_cents: price * 100 });
    await getDb().run('UPDATE cash_opportunities SET created_at = ? WHERE id = ?', [at, created.id]);
    // What every route proposal and harvest writes in the pass that files it: sourced evidence on its own card.
    await recordCardFact({ projectId, opportunityId: created.id, field: 'price', kind: 'EVIDENCE', value: `$${price} per booking`, claimId: `clm_${created.id}`, decidedBy: 'BRAIN' });
    return (await getOpportunity(created.id))!;
  }

  it('links every further record to the oldest, keeps each record’s evidence, and records the disagreeing prices', async () => {
    const first = await route('Lead‑Safe Cert Booking Philly', 'Philadelphia landlords', 'Lead-safe certification booking', 79, '2026-11-20T00:00:00.000Z');
    const second = await route('Lead‑Safe Certification via Thumbtack', 'Philadelphia rental landlords', 'lead-safe certification booking via Thumbtack', 199, '2026-11-21T00:00:00.000Z');
    const third = await route('Philadelphia Lead-Safe Certification Broker', 'Philadelphia landlords', 'lead-safe certification', 25, '2026-11-22T00:00:00.000Z');
    const other = await route('Holiday email campaigns', 'Small Shopify stores', 'holiday email campaigns', 1000, '2026-11-23T00:00:00.000Z');
    // A person's own word on a record keeps it separate: nobody's answer is folded away by Brain.
    const answered = await route('Lead-safe booking a person priced', 'Philadelphia landlords', 'lead-safe certification booking', 120, '2026-11-24T00:00:00.000Z');
    await recordCardFact({ projectId, opportunityId: answered.id, field: 'payer', kind: 'PERSON', value: 'Philadelphia landlords', decidedBy: userId });

    const marked = await markDuplicateOpenings(projectId);
    expect(marked.sort()).toEqual([second.id, third.id].sort());
    expect((await getOpportunity(second.id))?.duplicateOfId).toBe(first.id);
    expect((await getOpportunity(third.id))?.duplicateOfId).toBe(first.id);
    expect((await getOpportunity(first.id))?.duplicateOfId).toBeNull();
    expect((await getOpportunity(other.id))?.duplicateOfId).toBeNull();
    expect((await getOpportunity(answered.id))?.duplicateOfId).toBeNull();
    // Nothing is deleted: each record's evidence stays on its own row.
    for (const one of [second, third]) expect((await cardFactsFor(one.id)).some((f) => f.field === 'price' && f.kind === 'EVIDENCE')).toBe(true);
    const events = await getDb().all<{ opportunity_id: string; detail: string }>(
      `SELECT opportunity_id, detail FROM cash_events WHERE project_id = ? AND kind = 'CASH_OPPORTUNITY_DUPLICATE'`,
      [projectId],
    );
    expect(events.map((e) => e.opportunity_id).sort()).toEqual([second.id, third.id].sort());
    const detail = JSON.parse(events[0]!.detail) as { basis: string; records: { price: number }[] };
    expect(detail.basis).toBe('SAME_OFFERING');
    expect(detail.records.map((r) => r.price).sort((a, b) => a - b)).toEqual([25, 79, 120, 199]);

    // Idempotent: a second pass marks nothing more.
    expect(await markDuplicateOpenings(projectId)).toEqual([]);
  });

  it('the survivor’s price is contested by its records’ prices, never the survivor’s alone', async () => {
    const first = await route('Lead‑Safe Cert Booking Philly', 'Philadelphia landlords', 'Lead-safe certification booking', 79, '2026-11-20T00:00:00.000Z');
    const modelledAlone = await modelOpportunity(first, 0, 'A', 'USD', [], null, new Date('2026-12-05T00:00:00.000Z'));
    if ('reason' in modelledAlone) throw new Error(modelledAlone.reason);
    expect(modelledAlone.price.contested).toBeUndefined();

    const modelled = await modelOpportunity(first, 0, 'A', 'USD', [], null, new Date('2026-12-05T00:00:00.000Z'), 30, [], [25, 199, 85]);
    if ('reason' in modelled) throw new Error(modelled.reason);
    expect(modelled.price.value).toBeNull();
    expect(modelled.price.low).toBe(25);
    expect(modelled.price.high).toBe(199);
    expect(modelled.price.contested).toEqual({ card: 79, stated: 199 });
    expect(modelled.price.note).toContain('further record(s) of the same offering state 25, 199');
  });
});
