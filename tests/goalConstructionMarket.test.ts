import { describe, expect, it } from 'vitest';
import { recordConstructionFact } from '../server/repos/construction.ts';
import { createWorkstream } from '../server/repos/register.ts';
import { assembleEvidence, evidenceFromMap, goalConstruction } from '../server/services/industry/construction/service.ts';
import { freshProject, teardown } from './helpers.ts';

describe('the market of a goal’s industry construction', () => {
  it('retains the Detroit reference when the owner names that locality', () => {
    const evidence = assembleEvidence({
      text: 'Last-mile delivery in Metro Detroit',
      industry: 'last-mile delivery',
      geography: 'Metro Detroit',
      map: evidenceFromMap([], []),
      recorded: [],
      operatorNamed: true,
    });
    expect(evidence.gates).toContainEqual(expect.objectContaining({ name: 'Michigan LLC registration', status: 'VERIFIED' }));
    expect(evidence.facts.length).toBeGreaterThan(0);
  });

  it.each([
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
