/**
 * L6 whole-plan validation for free-form goals (glass balls M6, M7, M9; independent evaluation 2026-12-05 over
 * wst_c5fd, wst_b3f2, wst_df34, wst_ac38): the free-form critic judged prose and ran no structural check. Code now
 * recomputes the payout from the strategy's own figures, checks the transaction chain of every counted revenue line,
 * and checks the duties a regulated offer creates. Each check is exercised on three objective shapes that differ in
 * industry, mechanism and geography — one the planner failed on production, one it never saw, one in between — and
 * each both catches its defect and passes a correct plan.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createWorkstream } from '../server/repos/register.ts';
import {
  codeFindings,
  decideObjective,
  interpretObjective,
  parseStrategy,
  planObjective,
  structuralFindings,
  type CritiqueFinding,
  type JudgedStrategy,
  type ObjectiveModel,
  type ObjectiveStrategy,
} from '../server/services/goals/objectivePlan.ts';

const now = new Date('2026-12-05T12:00:00.000Z');
const SOURCES = new Set(['claim:a', 'claim:b']);
const evidence = [
  { statement: 'buyers of this kind pay this price', basis: 'EVIDENCE', source: 'claim:a' },
  { statement: 'the supplier quotes this cost', basis: 'EVIDENCE', source: 'claim:b' },
];
const interpOf = (intent: string, outcome: string | null = null) => interpretObjective({ title: intent.slice(0, 60), intent, outcome, dueAt: null }, now);
const strategyOf = (raw: Record<string, unknown>, key = 'S1'): ObjectiveStrategy => {
  const s = parseStrategy({ timeDays: { low: 7, high: 14 }, risks: [], wouldChange: [], killCriteria: ['no sale in 10 days'], assumptions: evidence, summary: '', ...raw }, SOURCES, key);
  if (!s) throw new Error('fixture strategy did not parse');
  return s;
};
const structural = (s: ObjectiveStrategy, interp: ReturnType<typeof interpOf>) => structuralFindings(s, interp);
const critical = (f: CritiqueFinding[]) => f.filter((one) => one.severity === 'CRITICAL');
const judged = (s: ObjectiveStrategy, interp: ReturnType<typeof interpOf>): JudgedStrategy => {
  const findings = codeFindings(s, interp);
  return { strategy: s, original: null, status: critical(findings).length ? 'REJECTED' : 'SURVIVED', findings, rejectedBecause: critical(findings).map((f) => f.detail) };
};

// ---------------------------------------------------------------------------
// Shape 1 — the production failure: wst_c5fd, brokering or reselling online in the US, $1,500 of settled payouts.
// ---------------------------------------------------------------------------

const C5FD =
  'Have $1,500 in settled payouts land in the bank within 14 days by brokering or reselling, with at most $200 spent before the first customer pays. No Upwork or Fiverr bidding. No physical work by the owner.';

/** wst_c5fd's S3 as production read it (2026-12-05 09:33): 30 prints × $50 = $1,500 gross counted as the payout. */
const artPrintsAsProduced = {
  name: 'Digital Art Print Resale',
  mechanism: 'License a set of digital artworks from independent artists for a bulk fee, then sell prints via a POD platform with pre-payment.',
  steps: [
    { id: '1', action: 'Contact 5 independent artists with a bulk license option and negotiate a $200 total fee', dependsOn: [], days: 1 },
    { id: '2', action: 'Set up a Shopify store and integrate Printful POD service', dependsOn: ['1'], days: 1 },
    { id: '3', action: 'Upload artwork and set print prices at $50', dependsOn: ['2'], days: 1 },
    { id: '4', action: 'Run Instagram ads targeting art collectors', dependsOn: ['3'], days: 2 },
    { id: '5', action: 'Close sales and collect payments via Shopify before printing', dependsOn: ['4'], days: 3 },
    { id: '6', action: 'Printful prints and ships prints to buyers', dependsOn: ['5'], days: 1 },
  ],
  resources: ['Shopify account', 'Printful integration', 'Instagram ads budget $100'],
  costUsd: { low: 200, high: 300 },
  economics: {
    buyer: 'Online art buyers',
    priceUsd: { low: 50, high: 50 },
    volume: { low: 30, high: 30, unit: 'sales within the deadline' },
    settlement: 'Shopify payout to the owner',
    performer: 'Print-on-demand service prints and ships',
    spendBeforePaymentUsd: { low: 200, high: 200 },
    directCostUsd: { low: 0, high: 0 },
    payoutUsd: { low: 1500, high: 1500 },
  },
};

/** wst_c5fd's S4 as production read it: leads bought from a broker and "sold" to a buyer no step ever reaches. */
const leadResaleAsProduced = {
  name: 'Digital Marketing Lead Resale',
  mechanism: 'Purchase a vetted list of 200 qualified leads from a data broker, then sell them to a SaaS company.',
  steps: [
    { id: '1', action: 'Buy 200 qualified leads from a reputable data broker for $200', dependsOn: [], days: 1 },
    { id: '2', action: 'Confirm pre-existing purchase agreement with SaaS company for $1,500', dependsOn: ['1'], days: 1 },
    { id: '3', action: 'Deliver leads via secure CSV file to SaaS company', dependsOn: ['2'], days: 1 },
    { id: '4', action: 'Receive payment via bank wire within 2 days', dependsOn: ['3'], days: 1 },
  ],
  resources: ['Data broker account'],
  costUsd: { low: 200, high: 200 },
  economics: {
    buyer: 'SaaS company',
    priceUsd: { low: 1500, high: 1500 },
    volume: { low: 1, high: 1, unit: 'sales within the deadline' },
    settlement: 'Bank wire to the owner within 2 days',
    performer: 'the data broker supplies the list',
    spendBeforePaymentUsd: { low: 200, high: 200 },
    directCostUsd: { low: 200, high: 200 },
  },
};

/** The same objective, planned soundly: a broker's commission with every cost line, the payout computed, the duties handled. */
const brokeredCorrect = {
  name: 'Broker refurbished office furniture to startups',
  mechanism: 'Broker liquidated office furniture from a liquidator to funded startups for a 20% finder fee; the liquidator delivers.',
  steps: [
    { id: '1', action: 'Sign a finder-fee agreement with an office liquidator that pays 20% of each sale', dependsOn: [], days: 1 },
    { id: '2', action: 'Email office managers at 60 recently funded startups with the liquidator\'s inventory', dependsOn: ['1'], days: 3 },
    { id: '3', action: 'The liquidator invoices each buyer and delivers the furniture', dependsOn: ['2'], days: 5 },
    { id: '4', action: 'Collect the finder fee from the liquidator by bank transfer within 3 days of each sale', dependsOn: ['3'], days: 3 },
  ],
  resources: ['liquidator finder-fee agreement', 'Apollo contact data with opt-out and unsubscribe in every email (CAN-SPAM)'],
  costUsd: { low: 50, high: 50 },
  obligations: ['commercial email: every message carries an unsubscribe link and the sender address (CAN-SPAM)'],
  economics: {
    buyer: 'office managers at funded startups',
    priceUsd: { low: 600, high: 600 },
    volume: { low: 3, high: 3, unit: 'finder fees within 14 days' },
    settlement: 'the liquidator pays the fee by bank transfer',
    performer: 'the liquidator delivers and installs',
    spendBeforePaymentUsd: { low: 50, high: 50 },
    directCostUsd: { low: 0, high: 0 },
    costLines: [{ item: 'contact data tool subscription', usd: { low: 50, high: 50 }, perSale: false }],
    payoutUsd: { low: 1750, high: 1750 },
  },
};

describe('shape 1 — wst_c5fd (US, online resale and brokering, $1,500 settled payouts in 14 days)', () => {
  const interp = interpOf(C5FD);

  it('reads the target as money the owner must keep', () => {
    expect(interp.target).toEqual({ amountUsd: 1500, metric: 'SETTLED_CASH', net: true });
  });

  it('ARITHMETIC: the production art-print plan presents gross as net, and is CRITICAL', () => {
    const f = structural(strategyOf(artPrintsAsProduced), interp);
    expect(critical(f).some((one) => one.check === 'ARITHMETIC' && /gross presented as net/.test(one.detail))).toBe(true);
    expect(critical(f).some((one) => one.check === 'ARITHMETIC' && /gross counted as payout/.test(one.detail))).toBe(true);
    // Its steps incur advertising and platform fees and it states no cost lines: the payout is UNKNOWN, not passed.
    expect(f.some((one) => one.unknown && /cost lines \(its steps incur .*advertising.*platform and payment fees/.test(one.detail))).toBe(true);
  });

  it('TRANSACTION_CHAIN: the production lead-resale plan has no step that reaches its buyer', () => {
    const f = structural(strategyOf(leadResaleAsProduced), interp);
    const chain = f.filter((one) => one.check === 'TRANSACTION_CHAIN');
    expect(chain.map((one) => one.severity)).toEqual(['CRITICAL']);
    expect(chain[0]!.detail).toMatch(/is missing an acquisition step: no step reaches the buyer/);
  });

  it('OBLIGATION: reselling artists\' work and personal-data leads are duties nobody handled', () => {
    const art = structural(strategyOf(artPrintsAsProduced), interp).filter((one) => one.check === 'OBLIGATION').map((one) => one.detail).join(' ');
    expect(art).toMatch(/RESALE_RIGHTS/);
    expect(art).toMatch(/CONSUMER_REFUNDS/);
    const leads = structural(strategyOf(leadResaleAsProduced), interp).filter((one) => one.check === 'OBLIGATION').map((one) => one.detail).join(' ');
    expect(leads).toMatch(/DATA_PRIVACY/);
  });

  it('a correct plan for the same objective passes every structural check, and is PLAN_READY', () => {
    const s = strategyOf(brokeredCorrect);
    expect(structural(s, interp)).toEqual([]);
    const decision = decideObjective(interp, [judged(s, interp)]);
    expect(decision.verdict).toBe('PLAN_READY');
  });

  it('a payout above revenue less costs is CRITICAL; one below it is MAJOR; an omitted cost line is UNKNOWN and blocks ready', () => {
    const over = strategyOf({ ...brokeredCorrect, economics: { ...brokeredCorrect.economics, payoutUsd: { low: 1780, high: 1780 } } });
    expect(critical(structural(over, interp)).map((one) => one.kind)).toEqual(['INCONSISTENT_CALCULATION']);
    const gross = strategyOf({ ...brokeredCorrect, economics: { ...brokeredCorrect.economics, payoutUsd: { low: 1800, high: 1800 } } });
    expect(critical(structural(gross, interp))[0]!.detail).toMatch(/gross presented as net/);
    const under = strategyOf({ ...brokeredCorrect, economics: { ...brokeredCorrect.economics, payoutUsd: { low: 1500, high: 1500 } } });
    expect(structural(under, interp).map((one) => [one.kind, one.severity])).toEqual([['INCONSISTENT_CALCULATION', 'MAJOR']]);
    const adsUncosted = strategyOf({ ...brokeredCorrect, steps: [...brokeredCorrect.steps.slice(0, 1), { id: '2', action: 'Run LinkedIn ads at office managers of funded startups', dependsOn: ['1'], days: 3 }, ...brokeredCorrect.steps.slice(2)] });
    const f = structural(adsUncosted, interp);
    expect(f.filter((one) => one.unknown).map((one) => one.detail)).toEqual([expect.stringMatching(/incur advertising/)]);
    expect(decideObjective(interp, [judged(adsUncosted, interp)]).verdict).toBe('NEEDS_EVIDENCE');
  });
});

// ---------------------------------------------------------------------------
// Shape 2 — wst_ac38's shape: a first paying client for a remote service to US nonprofits; no money target.
// ---------------------------------------------------------------------------

const AC38 = 'Produce a starter plan to get a first paying client for remote grant-writing support for small nonprofits, using no more than $300 before the first client pays';

/** wst_ac38's S1 as production read it: templates are made and hosted, but no step reaches a buyer or takes a payment. */
const templatesAsProduced = {
  name: 'Template Marketplace',
  mechanism: 'Create a library of grant proposal templates and sell access to nonprofits via a subscription platform.',
  steps: [
    { id: '1', action: 'Hire freelance grant writers to produce 10 standard grant templates', dependsOn: [], days: 5 },
    { id: '2', action: 'Set up a simple WordPress site with WooCommerce for subscription sales', dependsOn: ['1'], days: 2 },
    { id: '3', action: 'Upload templates and configure payment gateway', dependsOn: ['2'], days: 1 },
  ],
  resources: ['Freelance writers', 'WordPress hosting', 'WooCommerce plugin'],
  costUsd: { low: 200, high: 250 },
  economics: {
    buyer: 'small nonprofit organizations',
    priceUsd: { low: 30, high: 30 },
    volume: { low: 5, high: 10, unit: 'subscriptions' },
    settlement: 'Stripe transfer to the owner',
    performer: 'Freelance writers',
    spendBeforePaymentUsd: { low: 200, high: 250 },
    directCostUsd: { low: 0, high: 0 },
  },
};

const conciergeCorrect = {
  name: 'Grant writing concierge',
  mechanism: 'Sell a fixed-fee grant application drafted by a contracted grant writer, paid half up front.',
  steps: [
    { id: '1', action: 'Sign an independent-contractor agreement with a grant writer at $400 per application', dependsOn: [], days: 2 },
    { id: '2', action: 'Email executive directors of 40 small nonprofits with a fixed-fee offer', dependsOn: ['1'], days: 3 },
    { id: '3', action: 'Take a 50% deposit by Stripe invoice before work starts', dependsOn: ['2'], days: 2 },
    { id: '4', action: 'The writer drafts the application; invoice and collect the balance on delivery', dependsOn: ['3'], days: 10 },
  ],
  resources: ['grant writer under contract', 'Stripe invoicing'],
  costUsd: { low: 430, high: 450 },
  economics: {
    buyer: 'executive directors of small nonprofits',
    priceUsd: { low: 900, high: 900 },
    volume: { low: 1, high: 1, unit: 'applications' },
    settlement: 'Stripe invoice: deposit before work, balance on delivery',
    performer: 'the contracted grant writer',
    spendBeforePaymentUsd: { low: 30, high: 50 },
    directCostUsd: { low: 426, high: 430 },
    costLines: [
      { item: 'grant writer fee', usd: { low: 400, high: 400 }, perSale: true },
      { item: 'Stripe processing fees', usd: { low: 26, high: 30 }, perSale: true },
      { item: 'email sending tool', usd: { low: 0, high: 20 }, perSale: false },
    ],
    payoutUsd: { low: 450, high: 474 },
  },
};

describe('shape 2 — wst_ac38 (US nonprofits, remote service, first paying client)', () => {
  const interp = interpOf(AC38);

  it('has no money target, but is commercial', () => {
    expect(interp.target).toBeNull();
    expect(interp.commercial).toBe(true);
  });

  it('TRANSACTION_CHAIN: the production template plan has neither an acquisition nor a collection step, each named', () => {
    const chain = structural(strategyOf(templatesAsProduced), interp).filter((one) => one.check === 'TRANSACTION_CHAIN');
    expect(chain.every((one) => one.severity === 'CRITICAL')).toBe(true);
    expect(chain.map((one) => one.detail).join(' ')).toMatch(/an acquisition step/);
    expect(chain.map((one) => one.detail).join(' ')).toMatch(/a collection step/);
  });

  it('TRANSACTION_CHAIN: no buyer and no producer are each named; money collected before any step reaches the buyer is named', () => {
    const bare = strategyOf({ ...conciergeCorrect, economics: { ...conciergeCorrect.economics, buyer: null, performer: null }, steps: conciergeCorrect.steps.map((one) => ({ ...one, action: one.action.replace(/drafts the application; /, '').replace(/ on delivery/, '') })) });
    const chain = structural(bare, interp).filter((one) => one.check === 'TRANSACTION_CHAIN').map((one) => one.detail).join(' ');
    expect(chain).toMatch(/is missing a buyer/);
    expect(chain).toMatch(/is missing a producer or fulfiller/);
    const reversed = strategyOf({ ...conciergeCorrect, steps: [conciergeCorrect.steps[0]!, { ...conciergeCorrect.steps[2]!, dependsOn: ['1'] }, { ...conciergeCorrect.steps[1]!, dependsOn: ['3'] }, { ...conciergeCorrect.steps[3]!, dependsOn: ['2'] }] });
    expect(structural(reversed, interp).some((one) => /collected before any step reaches the buyer/.test(one.detail))).toBe(false); // the balance is still collected after the outreach
    const onlyBefore = strategyOf({ ...conciergeCorrect, steps: [{ id: '1', action: 'Take a 50% deposit by Stripe invoice', dependsOn: [], days: 1 }, { id: '2', action: 'Email executive directors of small nonprofits', dependsOn: ['1'], days: 2 }, { id: '3', action: 'Sign an independent-contractor agreement with a writer who drafts it', dependsOn: ['2'], days: 2 }] });
    expect(structural(onlyBefore, interp).some((one) => /collected before any step reaches the buyer/.test(one.detail))).toBe(true);
  });

  it('OBLIGATION: hiring freelancers with no contract names the employment duty', () => {
    const f = structural(strategyOf(templatesAsProduced), interp).filter((one) => one.check === 'OBLIGATION');
    expect(f.map((one) => one.detail).join(' ')).toMatch(/EMPLOYMENT/);
  });

  it('ARITHMETIC: per-sale cost lines that contradict the direct cost are CRITICAL', () => {
    const contradicted = strategyOf({ ...conciergeCorrect, economics: { ...conciergeCorrect.economics, directCostUsd: { low: 100, high: 100 } } });
    expect(critical(structural(contradicted, interp)).map((one) => one.kind)).toContain('INCONSISTENT_CALCULATION');
  });

  it('a correct plan passes every structural check and survives into the decision', () => {
    const s = strategyOf(conciergeCorrect);
    expect(structural(s, interp)).toEqual([]);
    expect(decideObjective(interp, [judged(s, interp)]).chosen).toBe('S1');
  });
});

// ---------------------------------------------------------------------------
// Shape 3 — novel: brokering HVAC maintenance contracts to restaurants in Toronto, profit measured, a licensed trade.
// ---------------------------------------------------------------------------

const HVAC = 'Keep $6,000 after all costs within 60 days by brokering HVAC maintenance contracts to independent restaurants in Toronto, Canada, with no physical work by the owner';

const hvacCorrect = {
  name: 'HVAC maintenance contract broker',
  mechanism: 'Sell annual HVAC maintenance contracts to restaurants and subcontract every visit to a licensed HVAC contractor, keeping the margin.',
  steps: [
    { id: '1', action: 'Sign a subcontract agreement with a licensed HVAC contractor (TSSA-registered) at $1,400 per annual contract', dependsOn: [], days: 5 },
    { id: '2', action: 'Call restaurant owners in Toronto from the city\'s food premises list and offer an annual contract', dependsOn: ['1'], days: 10 },
    { id: '3', action: 'Invoice each restaurant the annual fee up front and collect it by e-transfer', dependsOn: ['2'], days: 7 },
    { id: '4', action: 'The contractor performs the quarterly visits', dependsOn: ['3'], days: 30 },
  ],
  resources: ['licensed HVAC subcontractor under a written subcontract agreement'],
  costUsd: { low: 100, high: 100 },
  obligations: ['the trade licence is held by the subcontractor, who is licensed and insured'],
  economics: {
    buyer: 'independent restaurant owners in Toronto',
    priceUsd: { low: 2400, high: 2400 },
    volume: { low: 7, high: 7, unit: 'annual contracts in 60 days' },
    settlement: 'e-transfer up front',
    performer: 'the licensed HVAC contractor',
    spendBeforePaymentUsd: { low: 100, high: 100 },
    directCostUsd: { low: 1400, high: 1400 },
    costLines: [
      { item: 'contractor fee per contract', usd: { low: 1400, high: 1400 }, perSale: true },
      { item: 'phone and CRM tool', usd: { low: 100, high: 100 }, perSale: false },
    ],
    payoutUsd: { low: 6900, high: 6900 },
  },
};

describe('shape 3 — novel (Toronto, licensed trade, subcontracted service, profit target)', () => {
  const interp = interpOf(HVAC);

  it('reads the target as contribution, net of costs', () => {
    expect(interp.target).toEqual({ amountUsd: 6000, metric: 'CONTRIBUTION', net: true });
  });

  it('a correct plan passes every structural check and is PLAN_READY', () => {
    const s = strategyOf(hvacCorrect);
    expect(structural(s, interp)).toEqual([]);
    expect(decideObjective(interp, [judged(s, interp)]).verdict).toBe('PLAN_READY');
  });

  it('OBLIGATION: the licensed trade unhandled is CRITICAL', () => {
    const unlicensed = strategyOf({
      ...hvacCorrect,
      steps: hvacCorrect.steps.map((one) => (one.id === '1' ? { ...one, action: 'Agree a $1,400 per contract rate with an HVAC technician under an independent-contractor agreement' } : one)),
      resources: ['an HVAC technician'],
      obligations: [],
    });
    const f = structural(unlicensed, interp).filter((one) => one.check === 'OBLIGATION');
    expect(f.map((one) => [one.severity, /LICENSING/.test(one.detail)])).toEqual([['CRITICAL', true]]);
  });

  it('ARITHMETIC: a gross that reaches the profit target while the margin does not is gross counted as payout', () => {
    const thin = strategyOf({ ...hvacCorrect, economics: { ...hvacCorrect.economics, volume: { low: 3, high: 3, unit: 'annual contracts' }, payoutUsd: null } });
    expect(critical(structural(thin, interp)).map((one) => one.detail)).toEqual([expect.stringMatching(/^gross counted as payout: its gross sales reach \$7,200 .* at most \$2,900 is left$/)]);
    const short = strategyOf({ ...hvacCorrect, economics: { ...hvacCorrect.economics, volume: { low: 2, high: 2, unit: 'annual contracts' }, payoutUsd: null } });
    expect(critical(structural(short, interp)).map((one) => one.detail)).toEqual([expect.stringMatching(/^even its best case leaves at most/)]);
  });

  it('a plan that states no price or volume is UNKNOWN — never passed, and not ready against a money target', () => {
    const prose = strategyOf({ ...hvacCorrect, economics: { ...hvacCorrect.economics, priceUsd: null, volume: null } });
    const f = structural(prose, interp);
    expect(f.map((one) => [one.unknown, one.severity])).toEqual([[true, 'MAJOR']]);
    expect(f[0]!.detail).toMatch(/UNKNOWN/);
    const decision = decideObjective(interp, [judged(prose, interp)]);
    expect(decision.verdict).toBe('NEEDS_EVIDENCE');
    expect(decision.reasons.join(' ')).toMatch(/payout is UNKNOWN/);
  });

  it('a non-commercial objective gets none of these checks', () => {
    const handbook = interpOf('Write the operations handbook', 'A handbook the team uses');
    expect(structural(strategyOf(hvacCorrect), handbook)).toEqual([]);
  });
});

describe('other regulated activities', () => {
  const interp = interpOf('Make $3,000 in revenue within 30 days in Austin, Texas');
  it('names financial and health duties, and passes them once handled', () => {
    const base = { ...brokeredCorrect, economics: { ...brokeredCorrect.economics, payoutUsd: null } };
    const loans = strategyOf({ ...base, mechanism: 'Broker small business loans from an online lender to local cafes for a referral fee' });
    expect(structural(loans, interp).some((one) => /FINANCIAL/.test(one.detail))).toBe(true);
    const handled = strategyOf({ ...base, mechanism: 'Broker small business loans from an online lender to local cafes for a referral fee', obligations: ['referral fees are paid under the lender\'s registered referral program after compliance review'] });
    expect(structural(handled, interp).some((one) => /FINANCIAL/.test(one.detail))).toBe(false);
    const clinic = strategyOf({ ...base, mechanism: 'Resell telehealth appointment bundles to employers' });
    expect(structural(clinic, interp).some((one) => /HEALTH/.test(one.detail))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The model's prose never overrides a deterministic failure.
// ---------------------------------------------------------------------------

describe('planObjective: a critic that finds nothing does not pass a structural defect', () => {
  let projectId = '';
  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
  });

  it('the production gross-as-net plan is rejected with its structural findings in the reading, though the critic said nothing', async () => {
    const g = await createWorkstream({ projectId, title: 'Payouts', intent: C5FD, purpose: 'CAPABILITY', createdByUserId: null });
    const variants = ['Digital Art Print Resale', 'Poster Print Resale', 'Sticker Print Resale', 'Postcard Print Resale'].map((name, i) => ({
      ...artPrintsAsProduced,
      name,
      mechanism: `${['license', 'commission', 'acquire', 'source'][i]} ${['artworks', 'posters', 'stickers', 'postcards'][i]} from ${['artists', 'illustrators', 'studios', 'photographers'][i]} and sell ${['prints', 'wall art', 'packs', 'sets'][i]} through ${['Printful', 'Gelato', 'Printify', 'Prodigi'][i]}`,
    }));
    const model: ObjectiveModel = async (role) => {
      if (role === 'STRATEGIST') return JSON.stringify({ strategies: variants });
      if (role === 'CRITIC') return '{"findings":[]}';
      // The reviser answers in prose only: the same figures, a risk line saying it is fine.
      return JSON.stringify({ strategies: variants.map((v, i) => ({ ...v, key: `S${i + 1}`, risks: ['the payout is net, trust us'] })) });
    };
    const reading = (await planObjective(g.id, { now, model, construction: false, sendNeeds: (async () => []) as never }))!.reading;
    expect(reading.verdict).not.toBe('PLAN_READY');
    const judgedRows = reading.strategies as { status: string; findings: CritiqueFinding[]; rejectedBecause: string[] }[];
    expect(judgedRows.every((j) => j.status === 'REJECTED')).toBe(true);
    for (const j of judgedRows) {
      expect(j.findings.some((f) => f.by === 'CODE' && f.check === 'ARITHMETIC' && f.severity === 'CRITICAL')).toBe(true);
      expect(j.rejectedBecause.join(' ')).toMatch(/gross/);
    }
    const stored = await getDb().get<{ n: number }>('SELECT COUNT(*) AS n FROM goal_objective_readings WHERE workstream_id = ?', [g.id]);
    expect(Number(stored!.n)).toBe(1);
  });
});
