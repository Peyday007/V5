/**
 * Glass ball 1 (2026-12-05, independent evaluation D6): a delivery step named a research claim's sentence as its
 * performer, because the card's fulfiller field held the sentence. `fulfillerName` reads the supplier's name from it.
 */
import { describe, expect, it } from 'vitest';
import { fulfillerName, recordFulfiller } from '../server/services/goals/arrangementSteps.ts';

describe('fulfillerName: a supplier is named, not described', () => {
  it('reads the subject of a claim sentence (production wst_5e3a85b8)', () => {
    expect(fulfillerName('Klaviyo publishes a free plan (up to 250 active profiles, 500 emails/month) and paid Email plans from $20/month for 500 contacts')).toBe('Klaviyo');
  });

  it('says a self-serve tool is one (production wst_2e937999)', () => {
    expect(fulfillerName('A self-serve tool that could fulfil the work: Hyperleap publishes an HVAC AI website front desk at $40/month (Plus), $10')).toBe('Hyperleap (a self-serve tool)');
  });

  it('keeps a short name with its qualifiers as written', () => {
    expect(fulfillerName('A named subcontractor (quoted)')).toBe('A named subcontractor (quoted)');
    expect(fulfillerName('CertifyPro (VIP rush service)')).toBe('CertifyPro (VIP rush service)');
  });

  it('cuts a long description off at the comma', () => {
    expect(fulfillerName('Mountaineer Heating and Cooling, a 15-employee HVAC installer and servicer in northern West Virginia')).toBe('Mountaineer Heating and Cooling');
  });

  it('does not cut a name that holds a generic verb', () => {
    expect(fulfillerName('Jones Is Right Printing')).toBe('Jones Is Right Printing');
    expect(fulfillerName('Jones Is Right Printing is a print shop in Dayton that prints and mails postcards for local businesses')).toBe('Jones Is Right Printing');
  });

  it('leaves a bare name as it was', () => {
    expect(fulfillerName('Acme Translation Ltd')).toBe('Acme Translation Ltd');
  });

  it('returns a text with no short subject as it was, cut at 120 characters', () => {
    const long = 'any of the dozens of freelance copywriters who work with small ecommerce stores across the United States and Canada and who would take this on';
    expect(fulfillerName(long)).toBe(long.slice(0, 120));
  });

  it('the record reading names the provider by its name, and a tool as nobody (glass balls M5)', () => {
    expect(recordFulfiller({ fulfillmentOwner: 'Jones Is Right Printing is a print shop in Dayton that prints and mails postcards for local businesses', requiredCapabilities: [] })).toEqual({ by: 'PROVIDER', name: 'Jones Is Right Printing' });
    // A software product the buyer operates is not who does the work: "Klaviyo" was named as the performer (17:00Z evaluation).
    expect(recordFulfiller({ fulfillmentOwner: 'Klaviyo publishes a free plan', requiredCapabilities: [] }).by).toBe('NOBODY');
    expect(recordFulfiller({ fulfillmentOwner: 'The owner, personally', requiredCapabilities: [] }).by).toBe('OWNER');
  });
});
