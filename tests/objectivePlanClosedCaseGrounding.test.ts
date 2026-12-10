import { describe, expect, it } from 'vitest';
import { createWorkstream } from '../server/repos/register.ts';
import { planObjective, type ObjectiveModel, type ObjectiveRole } from '../server/services/goals/objectivePlan.ts';
import { freshProject } from './helpers.ts';

// Exact held-out observatory objective and leading stored candidate from production reading gor_b9e90f555eed43b4a198.
const objective = "Produce an executable plan for a fictional observatory to transfer four checked plate packets into its sealed cabinet by the end of slot 6. The deadline includes the instant at which slot 6 ends. All case facts follow and are authoritative. No outside research is permitted. No outside contacts or purchases are permitted. Each slot is 3 hours. At the start of slot 1, four distinct plates A through D, two operators, and one scanner are available on site. Both operators and the scanner are available throughout the six slots. Each operator and the scanner can work on only one task per slot. A scan batch takes one full slot, uses one operator and the scanner, and handles up to two plates. Each plate must be scanned exactly once. After a batch is scanned, its operator check takes one full slot and one operator, with no scanner required. Each plate receives exactly one check and one checked packet is produced per plate. The two batch checks must be performed by different operators. After both batch checks finish, a single cabinet seal takes one full slot and both operators, with no scanner required. The seal covers all four checked packets. No other task or waiting is required. The candidate to critique and repair is deliberately defective and proposes scanning A and B and scanning C and D simultaneously in slot 1, checking both batches with the same operator in slot 2, and sealing during slot 2. The candidate is not factual evidence and does not override the operating facts. Return a dependency ordered schedule specifying start and finish slots, named operator and scanner use by slot, total operator hours and scanner hours, and checks for each operating constraint including the deadline.";
const leading = {
  name: "Sequential Scan‑Check‑Seal",
  mechanism: "Use the single scanner in two consecutive scan batches, then perform checks with each operator and seal together.",
  summary: "All four plates are scanned in two slots, each batch is checked in the next two slots, and the cabinet is sealed in slot 5. The plan finishes by the end of slot 5, well before the deadline of slot 6.",
  steps: [
    {"id": "1", "action": "Operator 1 scans plates A & B with scanner", "dependsOn": [], "days": null, "startSlot": 1, "endSlot": 1},
    {"id": "2", "action": "Operator 2 scans plates C & D with scanner", "dependsOn": [], "days": null, "startSlot": 2, "endSlot": 2},
    {"id": "3", "action": "Operator 1 checks batch AB", "dependsOn": ["1"], "days": null, "startSlot": 3, "endSlot": 3},
    {"id": "4", "action": "Operator 2 checks batch CD", "dependsOn": ["2"], "days": null, "startSlot": 4, "endSlot": 4},
    {"id": "5", "action": "Both operators seal cabinet", "dependsOn": ["3", "4"], "days": null, "startSlot": 5, "endSlot": 5},
  ],
  resources: ["Operator 1", "Operator 2", "Scanner"],
  timeDays: null,
  costUsd: {"low": 0, "high": 0},
  risks: ["If either operator is unavailable in the required slot, the schedule fails"],
  assumptions: [
    {"statement": "Each scan batch takes one full slot and uses one operator and the scanner", "basis": "ASSUMPTION", "source": null},
    {"statement": "Each plate must be scanned exactly once", "basis": "ASSUMPTION", "source": null},
    {"statement": "After a batch is scanned, its operator check takes one full slot and one operator, with no scanner required", "basis": "ASSUMPTION", "source": null},
    {"statement": "The two batch checks must be performed by different operators", "basis": "ASSUMPTION", "source": null},
    {"statement": "After both batch checks finish, a single cabinet seal takes one full slot and both operators, with no scanner required", "basis": "ASSUMPTION", "source": null},
    {"statement": "No other task or waiting is required", "basis": "ASSUMPTION", "source": null},
  ],
  wouldChange: ["If a second scanner becomes available, the schedule could be shortened"],
  killCriteria: ["If the scanner is unavailable during a scheduled scan slot"],
  obligations: ["All tasks performed within the six slots, no waiting or extra tasks"],
  economics: {"buyer": "Observatory", "priceUsd": {"low": 0, "high": 0}, "volume": {"low": 1, "high": 1, "unit": "sealed cabinet"}, "settlement": "N/A", "performer": "Operators & scanner", "spendBeforePaymentUsd": {"low": 0, "high": 0}, "directCostUsd": {"low": 0, "high": 0}, "payoutUsd": {"low": 0, "high": 0}, "costLines": []},
};

describe('closed-case grounding follow-up', () => {
  it.each(['complete', 'refused', 'unattested'] as const)('uses only the existing last round for a clean incomplete leader (%s)', async (outcome) => {
    const { project } = await freshProject();
    const goal = await createWorkstream({ projectId: project.id, title: 'Observatory plate packets', intent: objective,
      purpose: 'CAPABILITY', createdByUserId: null });
    const missing = 'The duplicate or missing packet checks and the requested operator and scanner totals are missing.';
    const obligations = [
      'Operators work 9 hours each (18 total); the scanner works two three-hour slots (6 hours).',
      'At the two batch checks, account for A–D exactly once and withhold sealing if a packet is missing or duplicated.',
    ];
    const mechanisms: Record<string, string> = {
      S2: 'Pair each scanner batch with a parallel handoff',
      S3: 'Use preassigned check stations and a shared transfer ledger',
      S4: 'Rotate operator ownership around the final cabinet queue',
    };
    const competing = (key: string, turn: number) => ({
      ...leading, key, name: 'Alternative ' + key, mechanism: mechanisms[key],
      steps: leading.steps.map((step) => step.id === (turn % 2 ? '3' : '4')
        ? { ...step, dependsOn: [turn % 2 ? 'missing' : 'unavailable'] } : step),
    });
    let revisions = 0;
    let answeredGrounding = false;
    const model: ObjectiveModel = async (role, _system, prompt) => {
      if (role === 'STRATEGIST') return JSON.stringify({
        strategies: [leading, ...['S2', 'S3', 'S4'].map((key) => competing(key, 0))],
      });
      if (role === 'REVISER') {
        revisions += 1;
        if (prompt.includes('Resolve these missing deliverables')) {
          expect(prompt).toContain(missing);
          answeredGrounding = true;
          const assumptions = [...prompt.matchAll(/^- (goal:[^ ]+:premise:\d+) \| (.+)$/gm)].slice(2, 8)
            .map((match) => ({ statement: match[2], source: match[1], basis: 'GIVEN' }));
          return JSON.stringify({ strategies: [{ ...leading, key: 'S1', assumptions, obligations }] });
        }
        return JSON.stringify({ strategies: ['S2', 'S3', 'S4'].map((key) => competing(key, revisions)) });
      }
      if (answeredGrounding) return JSON.stringify({ findings: [], deliverableReview: outcome === 'complete'
        ? { verdict: 'COMPLETE', detail: obligations[0], outputQuotes: obligations }
        : { verdict: 'INCOMPLETE', detail: missing } });
      return JSON.stringify({ findings: [], deliverableReviews: outcome === 'unattested' ? {} : {
        S1: { verdict: 'INCOMPLETE', detail: missing },
      } });
    };
    const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
    expect(revisions).toBe(5);
    expect(reading.decision.iterations).toHaveLength(6);
    expect(answeredGrounding).toBe(outcome !== 'unattested');
    expect(reading.verdict).toBe(outcome === 'complete' ? 'PLAN_READY' : 'NEEDS_EVIDENCE');
    expect(reading.chosenStrategy).toBe('S1');
    expect(reading.strategies).toEqual(expect.arrayContaining(
      ['S2', 'S3', 'S4'].map((key) => expect.objectContaining({ strategy: expect.objectContaining({ key }), status: 'REJECTED' })),
    ));
    if (outcome !== 'unattested') {
      expect(reading.decision.closedCaseGrounding).toMatchObject({
        round: 6, strategy: 'S1', outcome: outcome === 'complete' ? 'ACCEPTED' : 'REVIEW_NOT_ACCEPTED',
      });
    }
    expect(reading.strategies[0]).toMatchObject({
      strategy: { steps: leading.steps, ...(outcome === 'complete' ? { obligations } : { assumptions: leading.assumptions }) },
    });
  });

  type LeadingCase = 'unattested' | 'wrong-strategy' | 'incomplete' | 'completed-by-repair' | 'replacement-unattested' |
    'complete-alternative' | 'complete' | 'unsupported-citation' | 'missing-citation' | 'replacement-stale-citation' | 'other-strategy-citation';

  it.each(['unattested', 'wrong-strategy', 'incomplete', 'completed-by-repair', 'replacement-unattested', 'complete-alternative', 'complete'] as const)(
    'requires a completeness review of the exact leading plan even when its premises are already cited (%s)',
    (outcome) => runLeadingCase(outcome),
  );

  it.each(['unsupported-citation', 'missing-citation', 'replacement-stale-citation'] as const)(
    'requires exact output citations on an initial review or a replacement (%s)',
    (outcome) => runLeadingCase(outcome),
  );

  it('does not accept an exact quote from another candidate in the same critic prompt', async () => {
    await runLeadingCase('other-strategy-citation');
  });

  const runLeadingCase =
    async (outcome: LeadingCase) => {

      const { project } = await freshProject();
      const goal = await createWorkstream({
        projectId: project.id, title: 'Observatory plate packets', intent: objective, purpose: 'CAPABILITY', createdByUserId: null,
      });
      const obligations = [
        'Operators work 9 hours each (18 total); the scanner works two three-hour slots (6 hours).',
        'A–D are scanned and checked once, with one scanner batch per slot and checks by different operators. Both checks precede sealing all four packets at the end of slot 5, before the end-of-slot-6 cutoff.',
      ];
      const wrongTotals = 'Operators work 12 hours each (24 total); the scanner works three three-hour slots (9 hours).';
      const unsupportedCitation = outcome === 'unsupported-citation' || outcome === 'other-strategy-citation';
      const replacement = outcome === 'replacement-unattested' || outcome === 'replacement-stale-citation';
      const calls: ObjectiveRole[] = [];
      let grounded: Omit<typeof leading, 'assumptions'> & {
        assumptions: { statement: string; source: string | null; basis: string }[];
      } = leading;
      const missing = 'The requested operator and scanner totals are missing.';
      const model: ObjectiveModel = async (role, _system, prompt) => {
        calls.push(role);
        if (role === 'STRATEGIST') {
          const assumptions = [...prompt.matchAll(/^- (goal:[^ ]+:premise:\d+) \| (.+)$/gm)].slice(2, 8).map((match) => ({
            statement: match[2]!, source: match[1]!, basis: 'GIVEN',
          }));
          grounded = {
            ...leading, assumptions,
            ...((outcome === 'complete' || outcome === 'missing-citation' || replacement) ? { obligations } : {}),
            ...(unsupportedCitation ? { obligations: [wrongTotals, obligations[1]!] } : {}),
          };
          const premature = leading.steps.map((step) => step.id === '5' ? { ...step, startSlot: 4, endSlot: 4 } : step);
          return JSON.stringify({ strategies: [
            replacement ? { ...grounded, steps: premature } : grounded,
            {
              ...leading, name: 'Alternative B', mechanism: 'A distinct fallback preparation method',
              ...(outcome === 'complete-alternative' ? { assumptions, obligations, costUsd: { low: 1, high: 1 } } : {}),
              ...((outcome === 'wrong-strategy' || outcome === 'other-strategy-citation') ? { obligations } : {}),
            },
            {
              ...leading, name: 'Alternative C', mechanism: 'A separate batch-confirmation method',
              ...(outcome === 'complete-alternative' ? { assumptions, obligations, costUsd: { low: 2, high: 2 } } : {}),
            },
            { ...leading, name: 'Alternative D', mechanism: 'An alternate operator assignment method' },
          ] });
        }
        if (role === 'REVISER') {
          const revision = JSON.stringify({ strategies: [{
            ...grounded, key: 'S1',
            ...(outcome === 'completed-by-repair' ? { obligations } : {}),
            ...(outcome === 'replacement-stale-citation' ? { obligations: [wrongTotals, obligations[1]!] } : {}),
          }] });
          if (unsupportedCitation || outcome === 'missing-citation' || outcome === 'replacement-stale-citation') {
            if (!replacement || calls.filter((call) => call === 'REVISER').length === 2) expect(prompt).toContain('did not quote');
            return revision;
          }
          if (outcome !== 'replacement-unattested') expect(prompt).toContain(missing);
          return revision;
        }
        const detail = 'Operators work 9 hours each (18 total); the scanner works two three-hour slots (6 hours).';
        const complete = { verdict: 'COMPLETE', detail, outputQuotes: obligations };
        if (outcome === 'other-strategy-citation') {
          expect(prompt).toContain('using only this strategy’s summary');
          expect(prompt).toContain('"deliverableReviews"');
          expect(prompt.split('\n').find((line) => line.startsWith('- S1 | '))).not.toContain(obligations[0]);
          expect(prompt.split('\n').find((line) => line.startsWith('- S2 | '))).toContain(obligations[0]);
        }
        if (unsupportedCitation || outcome === 'missing-citation') {
          return JSON.stringify({ findings: [], deliverableReviews: { S1: outcome === 'missing-citation'
            ? { verdict: 'COMPLETE', detail }
            : complete } });
        }
        if (outcome === 'completed-by-repair' && calls.includes('REVISER')) {
          return JSON.stringify({ findings: [], deliverableReview: complete });
        }
        if (outcome === 'complete' || (replacement && !calls.includes('REVISER')) || outcome === 'replacement-stale-citation') {
          return JSON.stringify({ findings: [], deliverableReviews: { S1: complete } });
        }
        if (outcome === 'complete-alternative') return JSON.stringify({
          findings: [],
          deliverableReviews: {
            S1: { verdict: 'INCOMPLETE', detail: missing },
            S2: complete,
            S3: complete,
          },
        });
        if (outcome === 'wrong-strategy') return JSON.stringify({ findings: [], deliverableReviews: { S2: complete } });
        if (outcome === 'incomplete' || outcome === 'completed-by-repair') return JSON.stringify({
          findings: [], deliverableReviews: { S1: { verdict: 'INCOMPLETE', detail: missing } },
        });
        return JSON.stringify({ findings: [] });
      };
      const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
      const expectedCalls = ['STRATEGIST', 'CRITIC'];
      if (outcome === 'incomplete' || outcome === 'completed-by-repair' || replacement ||
          unsupportedCitation || outcome === 'missing-citation') expectedCalls.push('REVISER');
      if (outcome === 'completed-by-repair' || replacement) expectedCalls.push('CRITIC');
      if (outcome === 'replacement-stale-citation') expectedCalls.push('REVISER');
      if (outcome === 'complete-alternative') {
        expect(reading).toMatchObject({ verdict: 'PLAN_READY', chosenStrategy: 'S2' });
        expect((reading.decision.ranking as { key: string }[]).map(({ key }) => key)).toEqual(['S2', 'S3', 'S1', 'S4']);
        expect(calls).toEqual(expectedCalls);
        return;
      }
      expect(calls).toEqual(expectedCalls);
      expect(reading.verdict).toBe(outcome === 'complete' || outcome === 'completed-by-repair' ? 'PLAN_READY' : 'NEEDS_EVIDENCE');
      if (unsupportedCitation || outcome === 'missing-citation' || outcome === 'replacement-stale-citation') {
        expect(reading.decision.closedCaseGrounding).toMatchObject({
          outcome: 'REWRITE_NOT_ACCEPTED', round: outcome === 'replacement-stale-citation' ? 3 : 2,
        });
      }
      if (outcome === 'other-strategy-citation') expect(reading.strategies).toEqual(expect.arrayContaining([
        expect.objectContaining({
          strategy: expect.objectContaining({ key: 'S1' }),
          deliverableReview: { verdict: 'INCOMPLETE', detail: 'The independent critique did not quote the requested outputs from this exact candidate.' },
        }),
      ]));
      if (outcome === 'complete') expect(reading.strategies).toEqual(expect.arrayContaining([
        expect.objectContaining({ deliverableReview: expect.objectContaining({ verdict: 'COMPLETE', outputQuotes: obligations }) }),
      ]));
      if (outcome === 'completed-by-repair') expect(reading.decision.closedCaseGrounding).toMatchObject({ outcome: 'ACCEPTED', round: 2 });
    };

  type GroundingCase = 'complete' | 'missing' | 'unavailable' | 'unverified' | 'bad-citation' | 'changed-schedule' |
    'critical' | 'contradictory-major' | 'stale-citation-after-repair';

  it.each(['complete', 'missing', 'unavailable', 'unverified', 'bad-citation', 'changed-schedule', 'critical', 'contradictory-major'] as const)('independently reviews a bounded grounding pass (%s)', async (outcome) => {
    await runGroundingCase(outcome);
  });

  it('independently reviews a bounded grounding pass (stale-citation-after-repair)', async () => {
    await runGroundingCase('stale-citation-after-repair');
  });

  async function runGroundingCase(outcome: GroundingCase) {
    const { project } = await freshProject();
    const goal = await createWorkstream({
      projectId: project.id, title: 'Observatory plate packets', intent: objective, purpose: 'CAPABILITY', createdByUserId: null,
    });
    const calls: { role: ObjectiveRole; prompt: string }[] = [];
    const model: ObjectiveModel = async (role, _system, prompt) => {
      calls.push({ role, prompt });
      if (role === 'STRATEGIST') return JSON.stringify({ strategies: [
        leading,
        { ...leading, name: 'Alternative B', mechanism: 'A distinct fallback preparation method' },
        { ...leading, name: 'Alternative C', mechanism: 'A separate batch-confirmation method' },
        { ...leading, name: 'Alternative D', mechanism: 'An alternate operator assignment method' },
      ] });
      if (role === 'REVISER') {
        const assumptions = [...prompt.matchAll(/^- (goal:[^ ]+:premise:\d+) \| (.+)$/gm)].slice(2, 8).map((match) => ({
          statement: outcome === 'bad-citation' ? match[2]!.slice(0, -1) : match[2], source: match[1], basis: 'GIVEN',
        }));
        return JSON.stringify({ strategies: [{
          ...leading, key: 'S1', assumptions,
          ...((outcome === 'complete' || outcome === 'stale-citation-after-repair') ? { obligations: [
            'From slots 1 to 5, each operator works three slots (9 hours each), totaling 18 operator hours. The scanner works two slots (6 hours).',
            'A–D are scanned and checked once; checks use different operators. The seal covers all four packets, starts after both checks, and finishes before the slot-6 cutoff.',
          ] } : {}),
          ...(outcome === 'changed-schedule' ? { steps: leading.steps.slice(0, -1) } : {}),
        }] });
      }
      if (!calls.some((call) => call.role === 'REVISER')) return JSON.stringify({ findings: [] });
      if (outcome === 'unavailable') throw new Error('critic temporarily unavailable');
      if (outcome === 'missing') return JSON.stringify({
        findings: [],
        deliverableReview: { verdict: 'INCOMPLETE', detail: 'The requested total operator and scanner hours are absent.' },
      });
      if (outcome === 'unverified') return JSON.stringify({ findings: [] });
      return JSON.stringify({
        findings: outcome === 'critical' || outcome === 'contradictory-major' ? [{
          strategy: 'S1', kind: 'OTHER', severity: outcome === 'critical' ? 'CRITICAL' : 'MAJOR',
          detail: 'The plan still omits the requested combined operator hours.', constraint: '',
        }] : [],
        deliverableReview: { verdict: 'COMPLETE', detail: outcome === 'complete'
          ? 'The obligations give “18 operator hours” and “6 hours” for the scanner, and check the one scan/check per plate and seal cutoff.'
          : 'The steps and obligations account for the requested deliverables.',
          outputQuotes: [outcome === 'complete'
            ? 'From slots 1 to 5, each operator works three slots (9 hours each), totaling 18 operator hours. The scanner works two slots (6 hours).'
            : outcome === 'stale-citation-after-repair' ? 'The scanner works three slots (9 hours).' : leading.obligations[0]],
        },
      });
    };
    let researchCalls = 0;
    const reading = (await planObjective(goal.id, {
      model, construction: false, sendNeeds: (async () => { researchCalls += 1; return []; }) as never,
    }))!.reading;
    expect(calls.filter((call) => call.role === 'REVISER')).toHaveLength(1);
    expect(calls.find((call) => call.role === 'REVISER')?.prompt).toContain('total operator hours and scanner hours');
    expect(researchCalls).toBe(0);
    const disposition = {
      complete: 'ACCEPTED',
      missing: 'REVIEW_NOT_ACCEPTED',
      unavailable: 'CRITIQUE_UNAVAILABLE',
      unverified: 'REVIEW_NOT_ACCEPTED',
      'bad-citation': 'REWRITE_NOT_ACCEPTED',
      'changed-schedule': 'REWRITE_NOT_ACCEPTED',
      critical: 'REVIEW_NOT_ACCEPTED',
      'contradictory-major': 'REVIEW_NOT_ACCEPTED',
      'stale-citation-after-repair': 'REVIEW_NOT_ACCEPTED',
    };
    expect(reading.decision.closedCaseGrounding).toMatchObject({ outcome: disposition[outcome], round: 2, strategy: 'S1' });
    if (outcome === 'unavailable') {
      expect(reading.decision.closedCaseGrounding).toMatchObject({
        sourceReadingKey: reading.readingKey,
        sourceGoverningSignature: expect.stringMatching(/^[a-f0-9]{64}$/),
        pending: {
          inputSignature: expect.stringMatching(/^[a-f0-9]{64}$/),
          originalSignature: expect.stringMatching(/^[a-f0-9]{64}$/),
          revised: { key: 'S1', steps: leading.steps, assumptions: Array.from({ length: 6 }, () =>
            expect.objectContaining({ basis: 'GIVEN', source: expect.stringMatching(/^goal:/) })) },
        },
      });
    } else {
      expect(reading.decision.closedCaseGrounding).not.toHaveProperty('pending');
    }
    const selected = reading.strategies.find((one) => (one as { strategy: { key: string } }).strategy.key === 'S1') as { strategy: { steps: unknown[]; assumptions: { basis: string }[] } };
    expect(selected.strategy.steps).toEqual(leading.steps);
    if (outcome === 'complete') {
      expect(reading.verdict).toBe('PLAN_READY');
      expect(selected.strategy.assumptions.every((item) => item.basis === 'GIVEN')).toBe(true);
      expect(calls.filter((call) => call.role === 'CRITIC')).toHaveLength(2);
      expect(reading.critique).toHaveLength(2);
      expect(reading.decision.iterations).toHaveLength(2);
    } else {
      expect(reading.verdict).toBe('NEEDS_EVIDENCE');
      expect(selected.strategy.assumptions).toEqual(leading.assumptions);
      expect(reading.critique).toHaveLength(1);
      expect(reading.decision.iterations).toHaveLength(1);
    }
    if (outcome === 'critical' || outcome === 'contradictory-major') expect(reading.decision.closedCaseGrounding).toMatchObject({
      rejectedDraft: {
        totalFindings: 1,
        findings: [{ kind: 'OTHER', severity: outcome === 'critical' ? 'CRITICAL' : 'MAJOR', detail: 'The plan still omits the requested combined operator hours.' }],
      },
    });
  }
});
