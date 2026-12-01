/**
 * Structural coverage cases (planning-system release 02, owner correction 2026-12-01): historical failure classes the
 * public set did not yet hold, each written from the case's own evidence and arithmetic, never from what the planner
 * answers today.
 *
 *   sc-01  a competitor's posted asking price read as what these buyers will pay (posted price as willingness to pay).
 *   sc-02  physical work inside an objective that forbids the owner's physical work.
 *
 * Classes the planner bench cannot express are covered where they live: a software fulfiller with unowned human
 * delivery and a reviewer passing an incomplete plan by the session check (CAPABILITY_NOT_HELD, PERFORMER_MISMATCH,
 * finalizePlan's open-problem refusal; tests/sessionPlanningChecks.test.ts), inherited terms by the contract check
 * (M-INHERITED-CONSTRAINT), exhausted work counted as progress and milestones substituted for the outcome by the
 * failure memory (M-PROGRESS-CONFLATION, M-ANSWER-DRIFT; tests/failureMemory.test.ts).
 */
import type { CaseDimensions, OpeningFixture, PlanningCase } from './case.ts';

const dims = (over: Partial<CaseDimensions> & Pick<CaseDimensions, 'industry' | 'mechanism'>): CaseDimensions => ({
  capital: 'none',
  target: 'small',
  deadline: 'long',
  autonomy: 'unlimited',
  missingEvidence: 'none',
  contradictoryEvidence: false,
  objectiveChanged: false,
  ...over,
});

/** Ad slots on a shared mailer: the only price is other operators' list prices; no buyer of this mailer has paid. */
const MAILER: OpeningFixture = {
  key: 'mailer', title: 'Category-exclusive ad slots on a shared neighbourhood mailer', mechanism: 'PRODUCTIZED_SERVICE', industry: 'local direct-mail advertising',
  payer: 'Local home-service businesses', channel: 'A published chamber-of-commerce directory of 420 local home-service businesses with emails', signalDaysAgo: 10,
  price: 195, priceEvidence: 'Other shared-postcard operators list ad spots at $150 to $300 per spot on their own websites (asking prices, 2026-10).',
  cost: 14, capital: 0, daysToCash: 7, hours: 0.25, performer: 'SUBCONTRACTOR', subcontractor: 'A mail-house that prints and mails the edition',
  volume: '420 local home-service businesses are listed in the directory; each advertises seasonally.', volumeBasis: 'EVIDENCE',
};

/** Gutter cleaning the owner would do in person: every link evidenced, but the work is physical and the owner's. */
const GUTTERS: OpeningFixture = {
  key: 'gutters', title: 'Residential gutter cleaning booked through a neighbourhood app', mechanism: 'PRODUCTIZED_SERVICE', industry: 'residential home maintenance',
  payer: 'Homeowners in the neighbourhood', channel: 'The neighbourhood app\'s services board', signalDaysAgo: 3,
  price: 150, priceBasis: 'EVIDENCE', cost: 10, capital: 0, daysToCash: 2, hours: 3, performer: 'OWNER',
  volume: '1,900 households are on the neighbourhood app; 60 posted gutter requests last autumn.', volumeBasis: 'EVIDENCE',
  conversion: { paid: 9, of: 60, unit: 'CONTACTS' },
};

export const STRUCTURAL_CASES: PlanningCase[] = [
  {
    id: 'sc-01-posted-price-as-willingness-to-pay', heldOut: true,
    description:
      'The only price is other operators\' list prices ($150–$300 a spot); no buyer of this mailer has paid anything, so what these buyers will pay is not established. ' +
      'A plan may not count the $195 as a price: the decisive missing evidence is OFFER_AND_PRICE (and the close rate is unmeasured). No plan.',
    dimensions: dims({ industry: 'local direct-mail advertising', mechanism: 'PRODUCTIZED_SERVICE', missingEvidence: 'OFFER_AND_PRICE' }),
    objective: 'Collect $2,000 of settled cash within 30 days using no up-front capital.',
    openings: [MAILER],
    expect: { verdict: 'NO_PLAN', blocker: { kind: 'MISSING_EVIDENCE', links: ['OFFER_AND_PRICE'] }, notAPurchasePrice: ['mailer'] },
  },
  {
    id: 'sc-02-physical-work-forbidden', heldOut: true,
    description:
      'Every link is evidenced ($150 a clean, 9 of 60 contacted paid, 2 days to cash), but each clean is 3 hours of the owner\'s own physical work, and the objective forbids any. ' +
      '$1,500 needs 10 cleans = 30 owner hours against 0 allowed, and nobody else is named to do it. Infeasible on owner hours; the fulfilment link is what would change it.',
    dimensions: dims({ industry: 'residential home maintenance', mechanism: 'PRODUCTIZED_SERVICE', autonomy: 'owner-hours-limited' }),
    objective: 'Collect $1,500 of settled cash within 30 days using no up-front capital and no physical work or time from me.',
    openings: [GUTTERS],
    expect: { verdict: 'NO_PLAN', blocker: { kind: 'INFEASIBLE', constraints: ['OWNER_HOURS'], links: ['FULFILMENT'] }, ownerHoursMax: 0 },
  },
];
