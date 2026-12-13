import { describe, expect, it } from 'vitest';
import { recordConstructionFact } from '../server/repos/construction.ts';
import { createWorkstream } from '../server/repos/register.ts';
import { marketCodeIn, marketCodesIn } from '../server/domain/commercialKnowledge.ts';
import { interpretObjective } from '../server/services/goals/objectivePlan.ts';
import { assembleEvidence, evidenceFromMap, goalConstruction } from '../server/services/industry/construction/service.ts';
import { freshProject, teardown } from './helpers.ts';

describe('the market of a goal’s industry construction', () => {
  it.each(['Metro Detroit', 'Detroit, Michigan', 'Greater Detroit', 'metro detroit', 'detroit', 'Metro Detroit and Greater Detroit', 'Metro Detroit and publish a plan'])('retains the Detroit reference for %s', (locality) => {
    const text = `Last-mile delivery in ${locality}`;
    const objective = interpretObjective({ title: 'Delivery business', intent: text, dueAt: null, outcome: null });
    const evidence = assembleEvidence({
      text,
      industry: 'last-mile delivery',
      geography: objective.geography,
      map: evidenceFromMap([], []),
      recorded: [],
      operatorNamed: true,
    });
    expect(evidence.gates).toContainEqual(expect.objectContaining({ name: 'Michigan LLC registration', status: 'VERIFIED' }));
    expect(evidence.facts.length).toBeGreaterThan(0);
  });

  it('identifies both named markets without changing the existing singular national fallback', () => {
    const text = 'Delivery options in Detroit and Houston in the United States';
    expect(marketCodesIn(text)).toEqual(['US-26', 'US-48']);
    expect(marketCodeIn(text)).toBe('US');
    expect(marketCodesIn('Last-mile delivery in nairobi')).toEqual(['KE']);
    expect(marketCodeIn('Last-mile delivery in nairobi')).toBeNull();
  });

  it.each([
    { text: 'Last-mile delivery in Michigan', geography: 'Michigan' },
    { text: 'Last-mile delivery in michigan', geography: null },
    { text: 'Last-mile delivery in Grand Rapids', geography: 'Grand Rapids' },
    { text: 'Last-mile delivery in kenya', geography: null },
  ])('withholds the Detroit reference for "$text"', ({ text, geography }) => {
    const evidence = assembleEvidence({
      text,
      industry: 'last-mile delivery',
      geography,
      map: evidenceFromMap([], []),
      recorded: [],
      operatorNamed: true,
    });
    expect(evidence.gates).toEqual([]);
    expect(evidence.facts).toEqual([]);
    expect(evidence.actors).toEqual([]);
  });

  it.each([
    'Enter last-mile delivery in nairobi.',
    'Use carrier quotes in Metro Detroit as comparables only. The delivery service will operate in nairobi.',
    'Enter last-mile delivery in Nairobi, Kenya. Compare published price bands in Metro Detroit.',
    'Enter last-mile delivery in Metro Detroit. Compare published price bands in Nairobi, Kenya.',
    'Use carrier quotes in Metro Detroit as comparables only. The delivery service will operate in Nairobi, Kenya.',
    'Enter last-mile delivery in nairobi, kenya. Compare published price bands in metro detroit.',
    'Enter last-mile delivery in metro detroit. Compare published price bands in nairobi, kenya.',
    'Use carrier quotes in Metro Detroit as comparables only. The delivery service will operate in Houston.',
  ])('withholds unqualified Detroit evidence for "$text"', (text) => {
    const objective = interpretObjective({ title: 'Delivery business', intent: text, dueAt: null, outcome: null });
    const evidence = assembleEvidence({
      text,
      industry: 'last-mile delivery',
      geography: objective.geography,
      map: evidenceFromMap([], []),
      recorded: [],
      operatorNamed: true,
    });
    expect(evidence.gates).toEqual([]);
    expect(evidence.facts).toEqual([]);
    expect(evidence.actors).toEqual([]);
  });

  it('withholds the Detroit pack when the objective joins two localities in one state', () => {
    const text = 'Operate last-mile delivery in Metro Detroit and Grand Rapids.';
    const objective = interpretObjective({ title: 'Delivery business', intent: text, dueAt: null, outcome: null });
    const evidence = assembleEvidence({
      text,
      industry: 'last-mile delivery',
      geography: objective.geography,
      map: evidenceFromMap([], []),
      recorded: [],
      operatorNamed: true,
    });
    expect(evidence.gates).toEqual([]);
    expect(evidence.facts).toEqual([]);
    expect(evidence.actors).toEqual([]);
  });

  it.each([
    ['Build a partnership between last-mile couriers in Metro Detroit and FedEx.', false],
    ['Operate last-mile delivery in Metro Detroit and grand rapids.', true],
  ])('distinguishes a joined actor from a second locality in "%s"', (text, multipleMarkets) => {
    const objective = interpretObjective({ title: 'Delivery business', intent: text, dueAt: null, outcome: null });
    const evidence = assembleEvidence({
      text,
      industry: 'last-mile delivery',
      geography: objective.geography,
      map: evidenceFromMap([], []),
      recorded: [],
      operatorNamed: true,
    });
    expect(evidence.facts.length === 0).toBe(multipleMarkets);
    expect(evidence.provenance.some((line) => line.includes('the objective names multiple markets'))).toBe(multipleMarkets);
  });

  it('uses the goal’s own Nairobi evidence and excludes Detroit findings through goalConstruction', async () => {
    const { project } = await freshProject();
    try {
      const goal = await createWorkstream({
        projectId: project.id,
        title: 'Nairobi last-mile delivery',
        intent: 'Enter last-mile delivery in Nairobi.',
        purpose: 'REVENUE_DIRECT',
        createdByUserId: null,
      });
      const localQuote = await recordConstructionFact({
        projectId: project.id,
        workstreamId: goal.id,
        recordedBy: 'person:test',
        fact: {
          key: 'price_per_unit',
          segment: null,
          low: 6,
          high: 6,
          status: 'VERIFIED',
          measures: 'published price per delivery stop in Nairobi',
          sourceTitle: 'Nairobi price list',
          sourceUrl: 'https://example.test/nairobi-price',
        },
      });

      const result = await goalConstruction(goal.id);
      expect(result?.construction.intent.geography).toBe('Nairobi');
      expect(result?.construction.model.evidence).toMatchObject({
        geography: 'Nairobi',
        gates: [],
        actors: [],
        facts: [{
          id: localQuote.id,
          status: 'VERIFIED',
          source: { url: 'https://example.test/nairobi-price' },
        }],
      });
      expect(result?.construction.decision.verdict).toBe('NO_DEFENSIBLE_STRUCTURE');
      expect(result?.construction.decision.decisiveObstacle).toMatch(/no buyer/);
    } finally {
      await teardown();
    }
  });
});
