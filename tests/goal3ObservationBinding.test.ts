/**
 * Controlled diagnostic fixtures, not market receipts. An observation is one
 * event, not one answer for every contact made before its timestamp.
 */
import { describe, expect, it } from 'vitest';
import { acceptanceContested, agreementAnswering, contactEvidenceRef, observationContact, observationMayAnswer, type CashObservation } from '../server/domain/cashJourney.ts';

const contact = (id: string, day: number) => ({ id, createdAt: `2026-12-${String(day).padStart(2, '0')}T12:00:00.000Z` });
const c1 = contact('cac_one', 1);
const c2 = contact('cac_two', 3);
const observation = (over: Partial<CashObservation> = {}): CashObservation => ({
  id: 'cob_one', projectId: 'p', opportunityId: 'o', kind: 'BUYER_REPLIED',
  source: 'PROVIDER', channel: 'email', evidenceRef: 'provider:reply-one',
  amountCents: null, currency: null, note: null, observedAt: '2026-12-05T12:00:00.000Z',
  recordedBy: 'BRAIN', requestKey: 'observation:reply-one', createdAt: '2026-12-06T12:00:00.000Z',
  ...over,
});

describe('outcome receipt scope', () => {
  it('does not multiply one reply across two earlier contacts, or guess which offer it answered', () => {
    const reply = observation();
    expect(observationContact(reply, [c1, c2])).toBeNull();
    // Until attribution is resolved, neither earlier contact may be learned as silent.
    expect(observationMayAnswer(reply, c1, [c1, c2])).toBe(true);
    expect(observationMayAnswer(reply, c2, [c1, c2])).toBe(true);
  });
  it('binds an event that precedes the second contact to the only possible first contact', () => {
    const reply = observation({ observedAt: '2026-12-02T12:00:00.000Z' });
    expect(observationContact(reply, [c2, c1])?.id).toBe(c1.id);
    expect(observationMayAnswer(reply, c2, [c1, c2])).toBe(false);
  });
  it('binds derived silence only to its exact originating contact, even on delayed tick', () => {
    const silence = observation({ kind: 'BUYER_SILENT', source: 'BRAIN', requestKey: `silent:${c1.id}` });
    expect(observationContact(silence, [c1, c2])?.id).toBe(c1.id);
    expect(observationMayAnswer(silence, c2, [c1, c2])).toBe(false);
    expect(observationContact({ ...silence, source: 'PERSON' }, [c1, c2])).toBeNull();
    expect(observationContact({ ...silence, requestKey: 'silent:unknown' }, [c1, c2])).toBeNull();
  });
  it('never attributes pre-contact evidence, invalid timestamps, or tied contact times', () => {
    expect(observationContact(observation({ observedAt: '2026-11-30T12:00:00.000Z' }), [c1])).toBeNull();
    expect(observationContact(observation({ observedAt: 'invalid' }), [c1])).toBeNull();
    expect(observationContact(observation(), [c1, { ...c1, id: 'cac_tied' }])).toBeNull();
  });
  it('keeps a provider-matched reply on the original contact after a follow-up', () => {
    const matched = observation({
      evidenceRef: contactEvidenceRef('instantly:email:em_one', c1.id),
      requestKey: 'observation:instantly:em_one',
    });
    expect(observationContact(matched, [c1, c2])?.id).toBe(c1.id);
    expect(observationMayAnswer(matched, c2, [c1, c2])).toBe(false);
    expect(observationContact({ ...matched, observedAt: '2026-11-30T12:00:00.000Z' }, [c1, c2])).toBeNull();
    const unresolved = { ...matched, evidenceRef: contactEvidenceRef('instantly:email:em_one', 'ambiguous') };
    expect(observationContact(unresolved, [c1, c2])).toBeNull();
    expect(observationMayAnswer(unresolved, c1, [c1, c2])).toBe(true);
    expect(observationMayAnswer(unresolved, c2, [c1, c2])).toBe(true);
    expect(observationContact({ ...matched, source: 'PERSON' }, [c1, c2])).toBeNull();
  });
  it('an agreement recorded after a follow-up belongs to the acceptance receipt’s actual contact', () => {
    const matched = observation({
      kind: 'BUYER_ACCEPTED',
      evidenceRef: contactEvidenceRef('instantly:email:em_one:i_status:4', c1.id),
      requestKey: 'observation:instantly:em_one:BUYER_ACCEPTED',
    });
    const agreed = { id: 'agreement_one', observationId: matched.id, createdAt: '2026-12-06T12:00:00.000Z' };
    expect(agreementAnswering(c1, [c1, c2], [agreed], null, [matched])).toEqual(agreed);
    expect(agreementAnswering(c2, [c1, c2], [agreed], null, [matched])).toBeNull();
    expect(agreementAnswering(c2, [c1, c2], [agreed], null, [])).toBeNull();
  });
  it('holds a contradictory buyer acceptance or changed counter, but not an ordinary reply', () => {
    const accepted = observation({ kind: 'BUYER_ACCEPTED', id: 'accept' });
    const declined = observation({ kind: 'BUYER_DECLINED', id: 'decline' });
    const counter = observation({ kind: 'BUYER_COUNTERED', id: 'counter', amountCents: 500, currency: 'USD' });
    expect(acceptanceContested(accepted, c1, [c1], [accepted, declined])).toBe(true);
    expect(acceptanceContested(accepted, c1, [c1], [accepted, counter])).toBe(true);
    expect(acceptanceContested(accepted, c1, [c1], [accepted, observation()])).toBe(false);
    expect(acceptanceContested(counter, c1, [c1], [counter, { ...counter, id: 'revised', amountCents: 600 }])).toBe(true);
    expect(acceptanceContested(counter, c1, [c1], [counter, { ...counter, id: 'duplicate-same-terms' }])).toBe(false);
  });
  it('separates a provider delivery failure from a buyer answer while retaining its exact scope', () => {
    const failure = observation({ kind: 'CONTACT_UNDELIVERABLE', observedAt: '2026-12-02T12:00:00.000Z' });
    expect(observationContact(failure, [c1, c2])?.id).toBe(c1.id);
    expect(observationMayAnswer(failure, c2, [c1, c2])).toBe(false);
  });
});
