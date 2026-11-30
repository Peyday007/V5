/**
 * Research-to-plan rehearsal, negative controls (owner's brief, 2026-11-29). Each world holds only the feasible
 * arrangement with exactly one material record of the outside world changed. Everything downstream is Brain's real
 * pipeline (tests/fixtures/rehearsal.ts); the control passes when qualification changes the way the changed fact
 * requires and the reason names that fact — never because a value was invented for a missing one.
 */
import { describe, expect, it } from 'vitest';
import { buildWorld, feasibleLibrary, json, record, route, search, setupRehearsal, type Library } from './fixtures/rehearsal.ts';

setupRehearsal('negatives');

async function control(name: string, change: Library) {
  const w = await buildWorld([{
    key: 'audit', defect: name,
    route: route({ title: 'Synthetic: compliance audit pack for test-world clinic operators', industry: 'test-world clinics', payer: 'Test-world clinic operators', offer: 'A compliance audit pack', price: 1250, fulfiller: 'Synthetic audit studio' }),
    library: { ...feasibleLibrary(), ...change },
  }]);
  const s = await search(w);
  const audit = w.ids.get('audit')!;
  const last = s.attempts.at(-1) ?? null;
  const reasons = [...(s.links.get(audit) ?? []), ...(last?.problems ?? []), ...(last?.gaps ?? [])];
  return { w, s, last, reasons, detail: { change, links: s.links.get(audit), lastAttempt: last && { revisionId: last.revisionId, digest: last.digest, status: last.status, lowerBound: last.lowerBound, arithmetic: last.arithmetic, problems: last.problems, gaps: last.gaps }, unanswered: w.research.filter((r) => r.outcome.startsWith('UNANSWERED')).map((r) => r.field) } };
}

describe('rehearsal: negative controls, one material input at a time', () => {
  it('lower purchase rate: 500 of 10,000 replies buy instead of 5,000 — the forecast falls below 90%', async () => {
    const c = await control('lower purchase rate', { conversionRates: '10,000 out of 100,000 contacted test-world clinic operators replied to the audit-pack email. 500 out of 10,000 leads bought the audit pack; the purchase denominator is the 10,000 leads who answered, not the 100,000 contacts.' });
    expect(c.s.accepted).toBeNull();
    expect(c.last!.lowerBound!).toBeLessThan(0.9);
    expect(c.reasons.join(' ')).toMatch(/lower bound of this exact schedule is/);
    record('Control: lower purchase rate', true, c.detail);
  }, 900_000);

  it('higher delivery cost: $80 an order — the $1,000 total no longer holds', async () => {
    const c = await control('higher delivery cost', { directCosts: 'Delivering one audit pack costs the seller $80, which the synthetic audit studio invoices only after the customer payment settles.' });
    expect(c.s.accepted).toBeNull();
    expect(c.last!.arithmetic).toMatchObject({ deliveryCents: 80_000, totalCents: 131_550 });
    expect(c.reasons.join(' ')).toMatch(/TOTAL_SPEND_OVER/);
    record('Control: higher delivery cost', true, c.detail);
  }, 900_000);

  it('higher processing fees: 6.9% plus $0.30 — the $1,000 total no longer holds', async () => {
    const c = await control('higher fees', { paymentFees: `Synthetic processor fee schedule: 6.9% plus $0.30 per card payment. ${json({ basisPoints: 690, fixedCents: 30 })}` });
    expect(c.s.accepted).toBeNull();
    expect(c.last!.arithmetic).toMatchObject({ feeCents: 86_550, totalCents: 121_550 });
    expect(c.reasons.join(' ')).toMatch(/TOTAL_SPEND_OVER/);
    record('Control: higher processing fees', true, c.detail);
  }, 900_000);

  it('settlement beyond the deadline: 45 days to the bank — the money does not arrive in the window', async () => {
    const c = await control('slow settlement', { timeToFirstCash: 'Card payments for the audit pack settle to the seller\'s bank in 45 days.' });
    expect(c.s.accepted).toBeNull();
    expect(c.reasons.join(' ')).toMatch(/SETTLES_IN_TIME: 45 days|settle|deadline|window/i);
    record('Control: settlement beyond the deadline', true, c.detail);
  }, 900_000);

  it('reduced capacity: 5 orders in the window — $6,250 cannot carry $10,000', async () => {
    const c = await control('reduced capacity', { deliveryCapacity: `Synthetic studio capacity record: it delivers up to 5 audit packs within 5 days of the order. ${json({ orders: 5, withinDays: 5, ownerHoursPerOrder: 0, recurringCostAfterWindowCents: 0, recurringPayer: 'NONE' })}` });
    expect(c.s.accepted).toBeNull();
    expect(c.last!.arithmetic).toMatchObject({ orders: 5, grossCents: 625_000 });
    expect(c.reasons.join(' ')).toMatch(/do not carry the goal|target|TARGET/);
    record('Control: reduced capacity', true, c.detail);
  }, 900_000);

  it('required owner work: the owner delivers each pack in person — refused under the no-physical-work constraint', async () => {
    const c = await control('owner work', { fulfillment: 'The owner personally delivers each audit pack on site; no studio or provider delivers it.', hours: '4 owner hours per sale: the owner delivers each pack on site.', deliveryCapacity: `Synthetic capacity record: the owner can deliver up to 10 packs within 5 days, 4 owner hours each. ${json({ orders: 10, withinDays: 5, ownerHoursPerOrder: 4, recurringCostAfterWindowCents: 0, recurringPayer: 'NONE' })}` });
    expect(c.s.accepted).toBeNull();
    expect(c.reasons.join(' ')).toMatch(/owner/i);
    record('Control: required owner work', true, c.detail);
  }, 900_000);

  it('contradictory evidence: a second record says 20 of 10,000 replies buy — the close rate is contested, never averaged into a pass', async () => {
    const c = await control('contradictory evidence', { buyingEvidence: 'Test-world clinic operators posted 40 requests for a compliance audit pack this week. A second synthetic survey found 20 out of 10,000 leads bought the audit pack.' });
    expect(c.s.accepted).toBeNull();
    expect(c.reasons.join(' ')).toMatch(/CONTESTED|contest|contradict/i);
    record('Control: contradictory evidence', true, c.detail);
  }, 900_000);

  it('missing information: no fee schedule exists — it stays a specific research gap; the author’s reserve is never read as evidence', async () => {
    const c = await control('missing fee record', { paymentFees: null });
    expect(c.s.accepted).toBeNull();
    expect(c.detail.unanswered).toContain('paymentFees');
    expect(c.reasons.join(' ')).toMatch(/paymentFees evidence is missing/);
    record('Control: missing information stays a gap', true, c.detail);
  }, 900_000);

  it('a withdrawn source: the funnel’s publisher withdraws it after the plan qualified — the plan is re-checked and no longer qualifies', async () => {
    const c = await control('withdrawn source', { conversionRates: { text: '10,000 out of 100,000 contacted test-world clinic operators replied to the audit-pack email. 5,000 out of 10,000 leads bought the audit pack; the purchase denominator is the 10,000 leads who answered, not the 100,000 contacts.', invalidatedBy: 'the publisher withdraws the funnel record' } });
    expect(c.s.accepted).not.toBeNull();
    const funnel = c.w.research.find((r) => r.field === 'conversionRates' && r.claimId)!;
    const { recordClaimInvalidationMet } = await import('../server/repos/research.ts');
    expect(await recordClaimInvalidationMet(funnel.claimId!, 'SYNTHETIC: the publisher withdrew the funnel record')).not.toBeNull();
    const { forgetKnowledge } = await import('../server/services/quant/knowledge.ts');
    forgetKnowledge();
    const svc = await import('../server/services/planning/sessionPlanning.ts');
    const recheck = await svc.submitRevision({ revision: c.s.accepted!.built.revision, actor: { kind: 'APP_SESSION', id: 'rehearsal-author', model: 'rehearsal' }, today: '2026-11-30' });
    expect(recheck.brain.financial?.status).not.toBe('ACCEPTED');
    const reasons = [...recheck.problems.map((p) => `${p.code}: ${p.detail}`), ...(recheck.brain.revisionEvaluation?.gaps ?? [])];
    expect(reasons.join(' ')).toMatch(/respond|close|conversion|withdrawn|invalid/i);
    record('Control: a withdrawn source', true, { ...c.detail, qualifiedBefore: { revisionId: c.s.accepted!.revisionId, lowerBound: c.s.accepted!.lowerBound }, withdrawnClaim: funnel.claimId, recheck: { revisionId: recheck.revision.revisionId, status: recheck.brain.financial?.status, reasons } });
  }, 900_000);
});
