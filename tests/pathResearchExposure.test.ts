/**
 * ORIGINATED:UNMET_NEED:field-exposure — 85 of 356 openings blocked on one open
 * need: "Exposure … → State the maximum cash out before the money is usable."
 *
 * The card's load-bearing `exposure` field is research's to answer (card.ts,
 * BRAIN_RESEARCH) and its answer lands on `peak_funding_cents` (answers.ts
 * COLUMN). Path research asked the peak cash out as `requiredCapital` instead —
 * a field Brain proposes from published costs, with no column — so no research
 * answer could ever reach the exposure and every FIELD:exposure need stayed
 * open. These pin the routing for every future job of this kind: each field the
 * pass asks is one research owns and one an answer can land on.
 */
import { describe, expect, it } from 'vitest';
import { askFor, askedField, linkOfField, planFieldsFor, researchFields } from '../server/services/goals/pathResearch.ts';
import { COLUMN, figureFor } from '../server/services/cash/answers.ts';
import { evidenceCard, fieldOwner } from '../server/services/cash/card.ts';
import type { CashOpportunity } from '../server/domain/types.ts';
import type { PlanReading } from '../server/services/goals/plan.ts';

/**
 * Fields whose answer is a card fact the plan reads directly (goalScenario, revisionForecast) rather than a column.
 * Listed explicitly so a new ask must be placed in one category or the other.
 */
const FACT_ONLY = new Set(['timeToFirstCash', 'directCosts', 'buyerVolume', 'conversionRates', 'revenueRange']);
/** Written to its own dated column by `writeEvidenceAnswerOrWhy`, outside COLUMN. */
const OWN_COLUMN = new Set(['buyingEvidence']);

function priority(field: string, opportunityId = 'opp_1'): Pick<PlanReading, 'researchPriority'> {
  return {
    researchPriority: [{ variable: `plan:${opportunityId}:${field}`, opportunityId, field, decision: 'RESEARCH_FIRST', value: 1, reason: 'test' }],
  } as unknown as Pick<PlanReading, 'researchPriority'>;
}

describe('path research asks the peak cash out where an answer can land (field-exposure)', () => {
  it('asks the economics link for the exposure, a column research owns', () => {
    const economics = researchFields().filter((one) => one.link === 'ECONOMICS').map((one) => one.field);
    expect(economics).toContain('exposure');
    expect(economics).not.toContain('requiredCapital');
    expect(COLUMN['exposure']).toBe('peak_funding_cents');
    expect(linkOfField('exposure')).toBe('ECONOMICS');
  });

  it('asks only fields research owns, each with somewhere for its answer to land', () => {
    for (const { field } of researchFields()) {
      expect(fieldOwner(field), field).toBe('BRAIN_RESEARCH');
      expect(field in COLUMN || OWN_COLUMN.has(field) || FACT_ONLY.has(field), `${field} has no column and is not a listed fact-only field`).toBe(true);
    }
  });

  it('routes a plan condition on the exposure, or on its capital alias, to the one exposure question', () => {
    expect(planFieldsFor(priority('exposure'), 'opp_1')).toEqual(['exposure']);
    expect(planFieldsFor(priority('requiredCapital'), 'opp_1')).toEqual(['exposure']);
    expect(askedField('requiredCapital')).toBe('exposure');
    expect(askedField('payer')).toBe('payer');
  });
});

/*
 * Finding F4: the recorded blocked openings are mostly ones where nothing goes out before payment — an employer's role
 * (Bardel Entertainment), a bug bounty (GitHub via HackerOne), a puzzle submission. The ask told research that "an
 * absence of costs is not zero" and that the peak "cannot be read without" published payment terms, steering it away
 * from the one answer that settles those cards: 0, with the page showing no upfront cost.
 */
describe('the exposure ask admits a sourced zero, and is the question the need carries (F4)', () => {
  const ask = askFor('exposure')!;

  it('opens with the card question every FIELD:exposure need carries', () => {
    const card = evidenceCard({ currency: 'USD', peakFundingCents: null } as unknown as CashOpportunity);
    const task = card.fields.find((f) => f.key === 'exposure')!.task;
    expect(task).toBe('State the maximum cash out before the money is usable.');
    expect(ask.startsWith(task)).toBe(true);
    expect(askFor('requiredCapital')).toBe(ask);
  });

  it('names a sourced zero as the answer where nothing is paid up front, and does not discourage it', () => {
    expect(ask).toMatch(/the answer is 0 in the opening’s currency/);
    expect(ask).toMatch(/quote the page that shows no fee or purchase is required/);
    expect(ask).not.toMatch(/absence of costs is not zero/i);
    expect(ask).not.toMatch(/cannot be read without/i);
    // Payment terms are asked for only where money goes out first.
    expect(ask).toMatch(/If money does go out first[^.]*published payment terms/);
  });

  it('a zero answered in the form the ask names lands on the exposure column', () => {
    for (const answer of ['USD 0 — Bardel publishes no fee to apply.', 'The peak is $0: HackerOne submissions are free.']) {
      expect(figureFor('exposure', answer, 'USD')).toBe(0);
    }
    expect(figureFor('exposure', 'CAD 0 — no entry fee for puzzle submissions.', 'CAD')).toBe(0);
  });
});
