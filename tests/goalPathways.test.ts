/**
 * The goal-to-transaction reasoning loop (§93), on openings shaped like the
 * $10K goal's production pool on 2026-11-08: a supplier's own price page
 * (Rev.com, $1.99 a minute), one publication paying $50 a puzzle, and a
 * constructed arrangement priced only by reconstruction.
 */
import { describe, expect, it } from 'vitest';
import type { ModelInput, ModelledOpportunity } from '../server/services/cash/goalScenario.ts';
import type { CashOpportunity } from '../server/domain/types.ts';
import {
  acquisitionOf,
  brainProduces,
  byCollectibility,
  collectibility,
  informationValue,
  livingPortfolio,
  pathwayOf,
  readPathways,
  reasoningFailures,
  renderPathways,
  requiredStructures,
  type TransactionPathway,
} from '../server/services/goals/pathways.ts';
import { mergeDiagnosis, pathwayTurn } from '../server/services/goals/plan.ts';

const NOW = new Date('2026-11-08T03:00:00Z');
const unknown = (low: number, high: number, note = 'swept'): ModelInput => ({ value: null, low, high, provenance: 'UNKNOWN', source: null, note });
const evidence = (value: number, note = 'a gated claim'): ModelInput => ({ value, low: value, high: value, provenance: 'EVIDENCE', source: null, note });
const assumed = (value: number, note = 'a person said'): ModelInput => ({ value, low: value, high: value, provenance: 'ASSUMPTION', source: null, note });

function opening(over: Partial<CashOpportunity>): CashOpportunity {
  return {
    id: 'cop_x',
    projectId: 'prj_1',
    title: 'x',
    mechanism: 'OTHER',
    industry: null,
    payer: null,
    reachableChannel: null,
    buyingSignal: null,
    signalObservedAt: null,
    offerScope: null,
    priceCents: null,
    currency: 'USD',
    fulfillmentOwner: null,
    economicsNote: null,
    expiresAt: null,
    requiredCapabilities: [],
    opportunitySignal: null,
    state: 'EVIDENCE_CARD',
    ...over,
  } as unknown as CashOpportunity;
}

function modelled(o: CashOpportunity, over: Partial<ModelledOpportunity> = {}): ModelledOpportunity {
  return {
    opportunity: o,
    index: 1,
    tier: 'CANDIDATE',
    repeatable: false,
    price: unknown(10, 1000),
    capital: unknown(0, 375),
    hours: unknown(1, 40),
    daysToCash: unknown(3, 60),
    close: unknown(0.02, 0.5),
    respond: unknown(0.002, 0.15),
    directCost: unknown(0, 100),
    volume: assumed(1),
    agreed: false,
    agreedValue: 0,
    agreedDeals: 0,
    fulfilledBy: null,
    competitiveAward: false,
    ...over,
  };
}

const rev = modelled(
  opening({ id: 'cop_rev', title: 'Rev.com publishes a per-minute price of $1.99 for its human transcription', payer: null, reachableChannel: 'Rev pricing page: email and telephone support' }),
  { price: evidence(1.99, 'Rev pricing page'), directCost: evidence(79, 'Rev subscription') },
);
const sudoku = modelled(
  opening({
    id: 'cop_sudoku',
    title: 'Artisanal Sudoku (a Substack publication of variant-Sudoku puzzles) pays $50 per puzzle submission',
    payer: 'Artisanal Sudoku, editor jwsinclair',
    reachableChannel: 'email with a link to the puzzle',
    buyingSignal: 'its submission page says contributors are paid $50',
    offerScope: 'one original variant-Sudoku puzzle',
    fulfillmentOwner: 'Brain (puzzle solver)',
  }),
  // Brain writes the puzzle itself: its direct cost is small next to the $50, not the generic $0–$100 sweep,
  // whose arithmetic centre (R-PORTFOLIO-COST) would net it nothing.
  // Every column answered by a gated claim (its submission page): filled alone would be estimated (W2).
  {
    price: assumed(50, 'its submission page'),
    daysToCash: unknown(1, 30),
    directCost: unknown(0, 10),
    columns: { payer: 'EVIDENCE', reachableChannel: 'EVIDENCE', buyingSignal: 'EVIDENCE', offerScope: 'EVIDENCE', fulfillmentOwner: 'EVIDENCE' },
  },
);
const constructed = modelled(opening({ id: 'arr_db8ca023bf0a', title: 'Constructed: Reverse: pool several buyers’ purchases with one supplier' }), {
  repeatable: true,
  price: { value: null, low: 300, high: 3000, provenance: 'ASSUMPTION', source: null, note: 'reconstructed', inferred: { tier: 'COMPARABLE', justified: false, p10: 300, p50: 1170, p90: 3000, observations: 4 } },
  volume: unknown(1, 200),
  estimated: { arrangementKey: 'db8ca023bf0a', tier: 'COMPARABLE', observations: 4 },
});
const ctx = { remaining: 10_000, daysLeft: 19, currency: 'USD', perArrangement: 375, outreachPerDay: 60, permissionsMissing: ['CONTACT_BUYER'], now: NOW };

describe('backward from the goal', () => {
  const s = requiredStructures({ remaining: 10_000, daysLeft: 19, currency: 'USD', perArrangement: 375, spendCeiling: 3000, outreachPerDay: { low: 10, high: 60, stated: false } });

  it('solves high-ticket, mid, high-frequency, recurring and combined structures from the figures', () => {
    const kinds = new Set(s.structures.map((one) => one.kind));
    for (const kind of ['HIGH_TICKET', 'MID_TICKET', 'HIGH_FREQUENCY', 'RECURRING', 'COMBINATION']) expect(kinds.has(kind as never)).toBe(true);
    const one = s.structures.find((x) => x.deals === 1)!;
    expect(one.netPerDeal).toBe(10_000);
    expect(s.structures.find((x) => x.deals === 1000)!.netPerDeal).toBe(10);
  });

  it('rejects only arithmetic impossibilities: a thousand deals need buyers who come to the offer', () => {
    const thousand = s.structures.find((x) => x.deals === 1000)!;
    expect(thousand.verdict).toBe('NEEDS_INBOUND_CHANNEL');
    // Three large deals are reachable by outreach only at the best conversion: conversion is the decisive unknown.
    expect(s.structures.find((x) => x.deals === 3)!.verdict).toBe('ONLY_AT_BEST_CONVERSION');
    expect(s.searchBrief).toMatch(/buyers already asking/);
    expect(s.minimumNetForOutreach).toBeGreaterThan(100);
    expect(s.searchBrief).toMatch(/supplier's published price/);
  });

  it('a recurring buyer pays once with 19 days left, and says so', () => {
    const recurring = s.structures.find((x) => x.kind === 'RECURRING')!;
    expect(recurring.paymentsPerBuyer).toBe(1);
    expect(recurring.reason).toMatch(/pays once before the deadline/);
  });

  it('nothing settles with no days left', () => {
    const none = requiredStructures({ remaining: 10_000, daysLeft: 0, currency: 'USD', perArrangement: null, spendCeiling: null, outreachPerDay: { low: 10, high: 60, stated: false } });
    expect(none.structures.every((x) => x.verdict === 'IMPOSSIBLE')).toBe(true);
  });

  it('a goal of a day or two is not impossible by arithmetic: only an outreach sale is (planning recovery G-3)', () => {
    for (const daysLeft of [1, 2]) {
      const short = requiredStructures({ remaining: 100, daysLeft, currency: 'USD', perArrangement: 0, spendCeiling: 0, outreachPerDay: { low: 10, high: 60, stated: false } });
      const possible = short.structures.filter((x) => x.verdict !== 'IMPOSSIBLE');
      expect(possible.length).toBeGreaterThan(0);
      expect(possible.every((x) => x.kind === 'INSTANT' && x.verdict === 'NEEDS_INBOUND_CHANNEL')).toBe(true);
      expect(short.structures.filter((x) => x.kind !== 'INSTANT').every((x) => x.verdict === 'IMPOSSIBLE')).toBe(true);
    }
  });
});

describe('a transaction model per opening', () => {
  it('separates proven, estimated and unknown on every field', () => {
    const p = pathwayOf(sudoku, null, ctx);
    expect(p.buyer.status).toBe('PROVEN');
    expect(p.channel.status).toBe('PROVEN');
    expect(p.revenuePerDeal.status).toBe('ESTIMATED');
    expect(p.daysToCash.status).toBe('UNKNOWN');
    expect(p.acquisitionCost.status).toBe('ESTIMATED');
    expect(p.counts.proven + p.counts.estimated + p.counts.unknown).toBe(14);
    expect(p.dependencies).toContain('CONTACT_BUYER');
  });

  it('a filled column is proven only by a gated claim: a proposal or a bare column is estimated (W2)', () => {
    const bare = pathwayOf({ ...sudoku, columns: undefined }, null, ctx);
    for (const f of [bare.buyer, bare.channel, bare.offer, bare.motivation, bare.fulfiller]) expect(f.status).toBe('ESTIMATED');
    // Brain's proposal (a RECOMMENDATION card fact) reads as an ASSUMPTION through kindToProvenance: never proven.
    const proposed = pathwayOf({ ...sudoku, columns: { payer: 'ASSUMPTION', reachableChannel: 'ASSUMPTION', offerScope: 'ASSUMPTION' } }, null, ctx);
    expect([proposed.buyer.status, proposed.channel.status, proposed.offer.status]).toEqual(['ESTIMATED', 'ESTIMATED', 'ESTIMATED']);
    expect(proposed.counts.proven).toBeLessThan(pathwayOf(sudoku, null, ctx).counts.proven);
    // An empty column stays unknown whatever its provenance.
    expect(pathwayOf({ ...rev, columns: { payer: 'EVIDENCE' } }, null, ctx).buyer.status).not.toBe('PROVEN');
  });

  it('a supplier\'s price page is supply without a buyer, and Brain constructs the buyer side against its price', () => {
    const p = pathwayOf(rev, null, ctx);
    expect(p.gaps).toContain('SUPPLY_WITHOUT_BUYER');
    expect(p.gaps).toContain('NO_MARGIN');
    const flip = p.moves.find((m) => m.gap === 'SUPPLY_WITHOUT_BUYER' && m.action === 'CONSTRUCT')!;
    expect(flip.construct).toMatch(/supplier's own buyers below its published 1\.99/);
    expect(flip.variant!.revenuePerDeal.status).toBe('ESTIMATED');
    // The construction never invents our cost: it stays unknown.
    expect(flip.variant!.costPerDeal.status).toBe('UNKNOWN');
    expect(p.moves.some((m) => m.gap === 'NO_MARGIN')).toBe(true);
    // Its buyers are constructed by the flip; a supplier is not "one buyer" to transfer.
    expect(p.gaps).not.toContain('ONE_BUYER');
    expect(p.executable).toBe(false);
  });

  it('one small buyer is transferred to its population instead of dropped, and its sale proceeds blocked only by the permission', () => {
    const p = pathwayOf(sudoku, null, ctx);
    expect(p.gaps).toContain('ONE_BUYER');
    const transfer = p.moves.find((m) => m.gap === 'ONE_BUYER')!;
    expect(transfer.action).toBe('CONSTRUCT');
    expect(transfer.mustHit).toMatch(/20 buyers like it at 50 USD carry a tenth/);
    const sell = p.moves.find((m) => m.action === 'SELL')!;
    expect(sell.construct).toMatch(/once CONTACT_BUYER is granted; everything else proceeds now/);
    expect(p.fit.verdict).toBe('TOO_SMALL_AS_IS');
    expect(p.fit.lever.variable).toBe('VOLUME');
  });

  it('a constructed estimate is never executable and says why', () => {
    const p = pathwayOf(constructed, null, ctx);
    expect(p.origin).toBe('CONSTRUCTED');
    expect(p.executable).toBe(false);
    expect(p.notExecutable.join(' ')).toMatch(/constructed/);
    expect(p.gaps).not.toContain('ONE_BUYER');
    expect(p.revenuePerDeal.status).toBe('ESTIMATED');
  });

  it('a ticket resale is an arbitrage, not a supplier\'s price page', () => {
    const resale = modelled(opening({ id: 'cop_tix', title: "On FIFA's Official Resale Marketplace, a Category 1 ticket lists for $3,450" }), { price: evidence(3450) });
    expect(pathwayOf(resale, null, ctx).gaps).not.toContain('SUPPLY_WITHOUT_BUYER');
    // Its "population" is more tickets bought first, which is capital, not buyers.
    expect(pathwayOf(resale, null, ctx).gaps).not.toContain('ONE_BUYER');
    expect(pathwayOf(resale, null, ctx).moves.some((m) => m.action === 'SELL')).toBe(false);
  });

  it('a closed opening contributes nothing', () => {
    const closed = modelled(opening({ id: 'cop_closed', title: 'Ticket resale', expiresAt: '2026-10-13T00:00:00Z' }), { price: evidence(649) });
    const p = pathwayOf(closed, null, ctx);
    expect(p.gaps).toContain('CLOSED');
    expect(p.contribution.p90).toBe(0);
  });
});

describe('the quantity shapes the search', () => {
  it('ranks the unknowns by how far they move the plan', () => {
    const pathways = [pathwayOf(constructed, null, ctx), pathwayOf(sudoku, null, ctx)];
    const ranked = informationValue(pathways, { remaining: 10_000, daysLeft: 19, outreachPerDay: 60, leaders: new Set(['arr_db8ca023bf0a']), marginal: pathways[0]!.contribution.p50 });
    expect(ranked.length).toBeGreaterThan(0);
    for (let i = 1; i < ranked.length; i += 1) {
      const a = ranked[i - 1]!;
      const b = ranked[i]!;
      expect(Number(a.changesPlan) > Number(b.changesPlan) || (a.changesPlan === b.changesPlan && a.swing >= b.swing)).toBe(true);
    }
    const arr = ranked.find((r) => r.opportunityId === 'arr_db8ca023bf0a' && r.variable === 'conversion')!;
    const small = ranked.find((r) => r.opportunityId === 'cop_sudoku' && r.variable === 'conversion')!;
    expect(arr.swing).toBeGreaterThan(small.swing * 10);
    expect(arr.field).toBe('conversionRates');
  });
});

describe('a living portfolio', () => {
  it('combines under the gap, keeps a fallback outside the leader\'s group, and counts gross apart from net', () => {
    const pathways: TransactionPathway[] = [pathwayOf(constructed, null, ctx), pathwayOf(sudoku, null, ctx), pathwayOf(rev, null, ctx)];
    const p = livingPortfolio(pathways, { remaining: 10_000, capitalCeiling: 3000 });
    expect(p.leading).not.toBeNull();
    // No margin: Rev is never a member.
    expect(p.leading!.members).not.toContain('cop_rev');
    expect(p.leading!.net.p50).toBeLessThanOrEqual(10_000);
    expect(p.leading!.gross.p50).toBeGreaterThanOrEqual(p.leading!.net.p50);
    expect(p.note).toMatch(/never a probability/);
    expect(p.permissions).toContain('CONTACT_BUYER');
  });
});

describe('its own reasoning failures', () => {
  it('names an acquisition problem and a repeated gap as method changes', () => {
    const supply = [1, 2, 3, 4].map((n) =>
      pathwayOf(modelled(opening({ id: `cop_s${n}`, title: `Vendor ${n} publishes its pricing page at $${n * 10} per page` }), { price: evidence(n * 10) }), null, ctx),
    );
    const failures = reasoningFailures(supply, [
      { state: 'ABANDONED', found: 0 },
      { state: 'ABANDONED', found: 0 },
      { state: 'HARVESTED', found: 0 },
      { state: 'ABANDONED', found: 0 },
    ]);
    const causes = failures.map((f) => f.cause);
    expect(causes).toContain('CONSTRUCTION_FAILURE');
    expect(causes).toContain('ACQUISITION_FAILURE');
    expect(causes).toContain('REPEATED_GAP');
    // The method's own failures lead, and a repeated cause is kept once.
    const merged = mergeDiagnosis(failures, [{ cause: 'NO_BUYER', evidence: 'e', instruction: 'i' }, { cause: 'ACQUISITION_FAILURE', evidence: 'dup', instruction: 'dup' }]);
    expect(merged[0]!.cause).toBe(failures[0]!.cause);
    expect(merged.filter((f) => f.cause === 'ACQUISITION_FAILURE')).toHaveLength(1);
  });
});

describe('the whole reading', () => {
  it('produces next actions — sell, construct, research — and renders every field', () => {
    const reading = readPathways({
      modelled: [rev, sudoku, constructed],
      considered: [],
      target: { remainingCents: 1_000_000, daysLeft: 19, currency: 'USD', capitalCeilingCents: 300_000, capitalBeforeProofCents: 37_500 },
      portfolio: null,
      permissionsMissing: ['CONTACT_BUYER', 'a message provider'],
      rounds: [],
      now: NOW,
    });
    expect(reading.nextActions[0]!.action).toBe('SELL');
    expect(reading.nextActions[0]!.blockedBy).toContain('CONTACT_BUYER');
    expect(reading.nextActions.some((a) => a.action === 'CONSTRUCT' && a.opportunityId === 'cop_rev')).toBe(true);
    expect(reading.measures.pathways).toBe(3);
    expect(reading.measures.variants).toBeGreaterThan(0);
    expect(reading.measures.proceedWithoutEngineering).toBe(1);
    const lines = renderPathways(reading).join('\n');
    expect(lines).toMatch(/reasoning {3}goal-to-transaction loop/);
    expect(lines).toMatch(/structure HIGH_TICKET/);
    expect(lines).toMatch(/buyer P Artisanal Sudoku/);
    expect(lines).toMatch(/leading/);
  });
});

describe('pathway constructions take turns with the arrangements', () => {
  it('goes after an arrangement, never twice running, and never first', () => {
    expect(pathwayTurn([], 'wst_g')).toBe(false);
    expect(pathwayTurn([{ bucketId: 'goal-wst_g-mx-abc', openedAt: '2026-11-08T01:00:00Z' }], 'wst_g')).toBe(true);
    expect(pathwayTurn([{ bucketId: 'goal-wst_g-mx-abc', openedAt: '2026-11-08T01:00:00Z' }, { bucketId: 'goal-wst_g-mx-pw123', openedAt: '2026-11-08T02:00:00Z' }], 'wst_g')).toBe(false);
    // Another goal's rounds and lens rounds are not this goal's construction.
    expect(pathwayTurn([{ bucketId: 'goal-wst_g-open', openedAt: '2026-11-08T03:00:00Z' }, { bucketId: 'goal-wst_h-mx-pw1', openedAt: '2026-11-08T04:00:00Z' }, { bucketId: 'goal-wst_g-mx-abc', openedAt: '2026-11-08T01:00:00Z' }], 'wst_g')).toBe(true);
  });
});

describe('fulfilment Brain proves it can do, and how buyers are reached (§93)', () => {
  const caps = { delivers: ['business document', 'spreadsheet'], puzzleFormats: ['sudoku', 'word search', 'maze', 'cryptogram'] };

  it('credits Brain as the fulfiller only for what it produces, never a variant its generator does not make', () => {
    expect(brainProduces('Verblio publishes per-word content pricing', caps)).toBe('business document');
    expect(brainProduces('Monthly word search pages for a newsletter', caps)).toMatch(/word search/);
    expect(brainProduces('Artisanal Sudoku (a Substack publication of variant-Sudoku puzzles)', caps)).toBeNull();
    expect(brainProduces('Rev.com human transcription per minute', caps)).toBeNull();
    expect(brainProduces('Category 3 ticket resale', caps)).toBeNull();
    expect(brainProduces('Verblio content', null)).toBeNull();
  });

  it('a supplier price page Brain can produce for becomes a priced competing offer, and a partner route', () => {
    const verblio = modelled(opening({ id: 'cop_verblio', title: 'Verblio publishes per-word content pricing on its own pricing page' }), { price: evidence(0.06) });
    const p = pathwayOf(verblio, null, { ...ctx, capabilities: caps });
    expect(p.fulfiller.status).toBe('ESTIMATED');
    expect(p.producedBy).toBe('business document');
    const flip = p.moves.find((m) => m.gap === 'SUPPLY_WITHOUT_BUYER' && m.variant)!;
    expect(flip.construct).toMatch(/produced by Brain \(business document\)/);
    expect(flip.variant!.costPerDeal.status).toBe('ESTIMATED');
    expect(flip.variant!.net.status).toBe('ESTIMATED');
    expect(p.moves.some((m) => /partner who already serves them/.test(m.construct) && m.field === 'access')).toBe(true);
  });

  it('names the acquisition method; only cold outreach is bound by the outreach ceiling', () => {
    expect(acquisitionOf('email', 'its submission page says contributors are paid $50').method).toBe('DIRECT_DEMAND');
    expect(acquisitionOf('Etsy listing', null).method).toBe('MARKETPLACE');
    expect(acquisitionOf('the vendor partner program', null).method).toBe('PARTNER');
    expect(acquisitionOf('Clutch directory of agencies', null).method).toBe('DIRECTORY');
    expect(acquisitionOf('published email', null).method).toBe('COLD_OUTREACH');
    expect(acquisitionOf(null, null).method).toBe('UNKNOWN');
  });

  it('orders constructions by cash collectible before the deadline, not theoretical value', () => {
    const slowBig = pathwayOf(modelled(opening({ id: 'cop_slow', title: 'Award pays on publication', reachableChannel: 'email', payer: 'A' }), { price: evidence(5000), daysToCash: evidence(90) }), null, ctx);
    const fastSmall = pathwayOf(modelled(opening({ id: 'cop_fast', title: 'Monthly word search pages', reachableChannel: 'Etsy listing', payer: 'B', fulfillmentOwner: 'Brain' }), { price: evidence(30), daysToCash: evidence(3), repeatable: true, volume: unknown(1, 100) }), null, ctx);
    expect(byCollectibility(fastSmall, slowBig, 19)).toBeLessThan(0);
    expect(collectibility(slowBig, 19)[0]).toBe(0);
  });
});

describe('the buyer is never its own fulfiller', () => {
  it('reads a card naming the payer as fulfiller as nobody, and does not offer the sale', () => {
    const caps = { delivers: ['business document'], puzzleFormats: ['sudoku'] };
    const card = modelled(
      opening({ id: 'cop_as', title: 'Artisanal Sudoku (a Substack publication of variant-Sudoku puzzles) pays $50 per puzzle submission', payer: 'Artisanal Sudoku, editor jwsinclair', reachableChannel: 'email', offerScope: 'one variant sudoku', buyingSignal: 'its submission page says contributors are paid $50' }),
      { price: assumed(50), fulfilledBy: { value: 'Artisanal Sudoku (Substack, author James Sinclair) states contributors are paid', provenance: 'EVIDENCE', source: null } },
    );
    const p = pathwayOf(card, null, { ...ctx, capabilities: caps });
    expect(p.fulfiller.status).toBe('UNKNOWN');
    expect(p.gaps).toContain('NO_SUPPLIER');
    expect(p.moves.some((m) => m.action === 'SELL')).toBe(false);
    expect(p.moves.find((m) => m.gap === 'NO_SUPPLIER')!.construct).toMatch(/Factory/);
  });
});

describe('R-PORTFOLIO-COST: the portfolio does not lead with a deal only someone else\'s money could carry', () => {
  it('keeps a $600K estimated deal with an unknown $0–$881K cost out of the combination under a $3,000 ceiling', () => {
    const utility = modelled(opening({ id: 'arr_utility', title: 'Constructed: state technical utility services bureaus: Brain produces it' }), {
      repeatable: true,
      price: { value: null, low: 600_000, high: 600_000, provenance: 'ASSUMPTION', source: null, note: 'reconstructed', inferred: { tier: 'COMPARABLE', justified: false, p10: 600_000, p50: 600_000, p90: 600_000, observations: 2 } },
      directCost: unknown(0, 881_310),
      volume: unknown(1, 200),
      estimated: { arrangementKey: 'utility', tier: 'COMPARABLE', observations: 2 },
    });
    const pathways = [pathwayOf(utility, null, ctx), pathwayOf(constructed, null, ctx), pathwayOf(sudoku, null, ctx)];
    const p = livingPortfolio(pathways, { remaining: 10_000, capitalCeiling: 3000 });
    expect(p.unfunded).toEqual(['arr_utility']);
    expect(p.leading?.members ?? []).not.toContain('arr_utility');
    // With no ceiling stated nothing is judged against it.
    expect(livingPortfolio(pathways, { remaining: 10_000, capitalCeiling: null }).unfunded).toEqual([]);
  });
});

describe('R-PORTFOLIO-COST: research on an unfunded deal does not claim to change the plan', () => {
  it('only a cost answer that makes it fundable can bring it into the leading combination', () => {
    const utility = modelled(opening({ id: 'arr_utility2', title: 'Constructed: state technical utility services bureaus: Brain produces it' }), {
      repeatable: true,
      price: { value: null, low: 341_057, high: 1_000_000, provenance: 'ASSUMPTION', source: null, note: 'reconstructed', inferred: { tier: 'COMPARABLE', justified: false, p10: 341_057, p50: 600_000, p90: 1_000_000, observations: 2 } },
      directCost: unknown(0, 881_310),
      volume: unknown(1, 200),
      estimated: { arrangementKey: 'utility2', tier: 'COMPARABLE', observations: 2 },
    });
    const pathways = [pathwayOf(utility, null, ctx), pathwayOf(sudoku, null, ctx)];
    const rows = informationValue(pathways, { remaining: 10_000, daysLeft: 19, outreachPerDay: 60, leaders: new Set(['cop_sudoku']), marginal: 100, capitalCeiling: 3000 });
    const mine = rows.filter((r) => r.opportunityId === 'arr_utility2');
    expect(mine.length).toBeGreaterThan(0);
    for (const r of mine) expect(r.changesPlan).toBe(r.variable === 'directCost');
  });
});

describe('written agreements already held count toward the pathway (planning-system release 02, cycle 1)', () => {
  // Reproduced from 11 of 14 ESTIMATES_CONTRADICT bench cases: three signed $900 retainers against a $2,000 gap netted
  // ~$10 at the pathway's low corner, because only new deals at the measured close were counted.
  const retainer = modelled(opening({ id: 'cop_dental', title: 'Monthly bookkeeping retainer', payer: 'Dental practices', reachableChannel: 'existing clients', offerScope: 'monthly books', priceCents: 90_000 }), {
    price: evidence(900), directCost: evidence(450), daysToCash: evidence(7), close: unknown(0.02, 0.5), agreed: true, agreedValue: 2700, agreedDeals: 3,
  });
  it('the signed value, less the cost of delivering it, is in every corner whose settlement lands inside the days left', () => {
    const p = pathwayOf(retainer, null, { ...ctx, remaining: 2000 });
    // Net: 2,700 agreed less 3 × 450 still to deliver = 1,350, before any new deal.
    expect(p.contribution.p10).toBeGreaterThanOrEqual(1350);
    expect(p.gross.p10).toBeGreaterThanOrEqual(2700);
  });
  it('agreements that settle after the deadline count nowhere', () => {
    const late = pathwayOf({ ...retainer, daysToCash: evidence(40) }, null, { ...ctx, remaining: 2000, daysLeft: 19 });
    expect(late.contribution.p10).toBe(0);
    expect(late.gross.p50).toBe(0);
  });
  it('no agreements: the contribution is exactly the new deals, as before', () => {
    const none = pathwayOf({ ...retainer, agreed: false, agreedValue: 0, agreedDeals: 0 }, null, { ...ctx, remaining: 2000 });
    expect(none.contribution.p10).toBeLessThan(1350);
  });
});
