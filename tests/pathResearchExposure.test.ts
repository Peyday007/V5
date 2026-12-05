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
import { beforeEach, describe, expect, it } from 'vitest';
import { askedField, attemptHistory, linkOfField, planFieldsFor, quantityFields, researchFields, researchGoalPaths, type PathResearchReading } from '../server/services/goals/pathResearch.ts';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, listNeeds } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { raiseNeed } from '../server/services/cash/needs.ts';
import { questionKey } from '../server/services/cash/conditions.ts';
import { parseBlockerKey } from '../server/domain/types.ts';
import type { ConsideredOpening } from '../server/services/goals/plan.ts';
import { COLUMN } from '../server/services/cash/answers.ts';
import { fieldOwner } from '../server/services/cash/card.ts';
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

/**
 * Finding F5 (field-exposure, attempt 3): the peak cash out has two keys. Path research asks it as `exposure`, while
 * revisionForecast, the research funnel, pathways and the engine card still raise it — and research still answers it —
 * as `requiredCapital`, which goalScenario reads as research's capital over a route's own unevidenced
 * `peak_funding_cents`. Read through one key, the pass re-asked a quantity research had answered under the other, and
 * raised a second open question beside one already asked under the other.
 */
describe('the exposure and its capital alias are one quantity to path research (F5)', () => {
  let projectId = '';
  let userId = '';
  let cashModeId = '';
  const at = new Date('2026-12-01T00:00:00.000Z');

  beforeEach(async () => {
    projectId = (await freshProject()).project.id;
    userId = (await createUser({ email: `exp-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
    expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
    cashModeId = (await getCashMode(projectId))!.id;
  });

  async function opening(title: string, peakFundingCents: number | null = null): Promise<string> {
    const id = (await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD', sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK' })).id;
    // A route's own capital hypothesis: a figure on the column with no evidence behind it.
    if (peakFundingCents !== null) await getDb().run('UPDATE cash_opportunities SET peak_funding_cents = ? WHERE id = ?', [peakFundingCents, id]);
    return id;
  }

  function reading(id: string): PathResearchReading {
    const one: ConsideredOpening = { opportunityId: id, title: `Opening ${id}`, modelled: true, missing: ['ECONOMICS'], supportedReach: 10_000, potentialReach: 10_000, competitiveAward: false, volumeEstablished: true, paysOnce: false, stage: 'A_THEORETICAL' };
    return { considered: [one], target: { remainingCents: 1_000_000 }, researchPriority: [], sales: [], executionPolicy: 'EVIDENCE_FIRST', portfolio: null, pathways: null };
  }

  const capitalNeeds = async (id: string) =>
    (await listNeeds({ projectId })).filter((n) => n.opportunityId === id && n.state === 'OPEN' && (n.blockerKey === 'FIELD:exposure' || n.blockerKey === 'FIELD:requiredCapital' || n.requestKey === questionKey(id, 'exposure')));

  it('names both keys of the one quantity, the asked one first', () => {
    expect(quantityFields('exposure')).toEqual(['exposure', 'requiredCapital']);
    expect(quantityFields('requiredCapital')).toEqual(['exposure', 'requiredCapital']);
    expect(quantityFields('payer')).toEqual(['payer']);
  });

  it('still asks the exposure of an opening whose only capital figure is its route’s own hypothesis', async () => {
    const id = await opening('Mechanical service contracts', 2_500_000);
    await researchGoalPaths({ reading: reading(id), projectId, now: at, dryRun: false });
    expect((await capitalNeeds(id)).map((n) => n.requestKey)).toContain(questionKey(id, 'exposure'));
  });

  it('does not re-ask a peak cash out research already answered as requiredCapital', async () => {
    const id = await opening('Group purchasing rebates', 2_500_000);
    await recordCardFact({ projectId, opportunityId: id, field: 'requiredCapital', kind: 'EVIDENCE', value: '$0 goes out before the customer pays.', claimId: 'clm_capital', decidedBy: 'BRAIN' });
    const notes: string[] = [];
    await researchGoalPaths({ reading: reading(id), projectId, now: at, dryRun: false, trace: notes });
    expect(await capitalNeeds(id)).toHaveLength(0);
    expect(notes.some((n) => /exposure: already established/.test(n))).toBe(true);
    // The researched figure stays where goalScenario reads it over the route's hypothesis: nothing displaced it.
    expect((await getDb().get<{ kind: string }>(`SELECT kind FROM cash_card_facts WHERE opportunity_id = ? AND field = 'requiredCapital'`, [id]))?.kind).toBe('EVIDENCE');
  });

  it('still asks when the only capital fact is Brain’s own proposal', async () => {
    const id = await opening('Shared services bookkeeping');
    await recordCardFact({ projectId, opportunityId: id, field: 'requiredCapital', kind: 'RECOMMENDATION', value: 'About $200 out before payment.', decidedBy: 'BRAIN' });
    await researchGoalPaths({ reading: reading(id), projectId, now: at, dryRun: false });
    expect((await capitalNeeds(id)).map((n) => n.requestKey)).toContain(questionKey(id, 'exposure'));
  });

  it('counts a question another path raised as requiredCapital as an attempt on the exposure, and does not raise a second', async () => {
    const id = await opening('Bug bounty triage');
    const other = await raiseNeed({ projectId, opportunityId: id, actorRef: 'BRAIN', blockedAction: 'capital', whyItMatters: 'w', recommendedPath: 'How much goes out first?', setupEffort: 's', nextStep: 'How much goes out first?', completionCondition: 'c', requestKey: questionKey(id, 'requiredCapital'), blockerKey: parseBlockerKey('FIELD:requiredCapital') });
    if (!other.ok) throw new Error(other.reason);
    const history = await attemptHistory(id, 'exposure', questionKey(id, 'exposure'));
    expect(history.attempts.map((a) => a.needId)).toContain(other.value.id);
    // …and from the alias's side, the same.
    expect((await attemptHistory(id, 'requiredCapital', questionKey(id, 'requiredCapital'))).attempts.map((a) => a.needId)).toContain(other.value.id);
    await researchGoalPaths({ reading: reading(id), projectId, now: at, dryRun: false });
    expect((await capitalNeeds(id)).map((n) => n.id)).toEqual([other.value.id]);
  });
});
