import { createHash } from 'node:crypto';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { nextIntentVersion } from '../server/domain/instructionFidelity.ts';
import { insertIntent } from '../server/repos/intents.ts';
import { latestObjectiveReading } from '../server/repos/objectiveReadings.ts';
import { createWorkstream } from '../server/repos/register.ts';
import type { Completer } from '../server/services/cheap/lane.ts';
import { advanceObjectivePlans, interpretObjective, laneObjectiveModel, OBJECTIVE_DEGRADED_RETRY_MS, planObjective, type ObjectiveModel, type ObjectiveRole } from '../server/services/goals/objectivePlan.ts';
import { freshProject, teardown } from './helpers.ts';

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
  it.each(['exact', 'contradictory', 'extended', 'unattested', 'derived'] as const)(
    'checks the film-canister premise correction against the exact completed plan (%s)',
    async (mode) => {
      const { project } = await freshProject();
      const intent = "Produce an executable plan for relocating eight fictional film canisters from a staging area to a sealed cabinet by the end of slot 5. All case facts follow and are authoritative. No outside research or actions are permitted. Two staff members are available for each of the five slots. Four canisters require a one-slot surface check by one person in the staging area, and one person can check two at a time. The other four already passed and need no further surface check. Each transfer batch handles at most four canisters in one slot and requires both staff at once. Transfer can occur only after all canisters in that batch have passed a surface check. A single inventory reconciliation takes one staff member one slot after both transfers. A single cabinet seal takes both staff one slot after reconciliation. Each staff member can do only one task per slot. All equipment is pre-approved and on site. No waiting or other task is required. Work out dependency order, staff use per slot, how to avoid missing or duplicating canisters, and the final completion time from these facts.";
      const initial = {
        name: "Two‑Stage Transfer with Parallel Reconciliation",
        mechanism: "Surface checks in slot 1, two transfer batches in slots 2‑3, single reconciliation in slot 4, cabinet seal in slot 5.",
        summary: "The four canisters requiring checks are inspected in the first slot. The eight canisters are moved in two batches of four, one per slot. After both batches, one staff performs inventory reconciliation, then both staff seal the cabinet in the final slot, meeting the deadline.",
        steps: [
          {"id": "1", "action": "Surface check canisters A & B (staff 1) and C & D (staff 2)", "dependsOn": [], "days": null, "startSlot": 1, "endSlot": 1},
          {"id": "2", "action": "Transfer canisters A, B, C, D (both staff)", "dependsOn": ["1"], "days": null, "startSlot": 2, "endSlot": 2},
          {"id": "3", "action": "Transfer canisters E, F, G, H (both staff)", "dependsOn": ["2"], "days": null, "startSlot": 3, "endSlot": 3},
          {"id": "4", "action": "Inventory reconciliation (staff 1)", "dependsOn": ["3"], "days": null, "startSlot": 4, "endSlot": 4},
          {"id": "5", "action": "Cabinet seal (both staff)", "dependsOn": ["4"], "days": null, "startSlot": 5, "endSlot": 5},
        ],
        resources: ["2 staff"],
        timeDays: null,
        costUsd: {"low": 0, "high": 0},
        risks: ['Parallel reconciliation may cause confusion if records are not synced'],
        assumptions: [
          {"statement": "Both staff can perform inventory reconciliation simultaneously", "basis": "ASSUMPTION", "source": null},
          {"statement": "Transfer can occur only after all canisters in that batch have passed a surface check", "basis": "ASSUMPTION", "source": null},
        ],
        wouldChange: ['If reconciliation must be done sequentially'],
        killCriteria: ["Any staff becomes unavailable"],
        obligations: ["Maintain synchronized logs for reconciliation"],
      };
      const goal = await createWorkstream({ projectId: project.id, title: 'Film canisters', intent,
        purpose: 'CAPABILITY', createdByUserId: null });
      const calls: ObjectiveRole[] = [];
      const accepted = mode === 'exact' || mode === 'derived';
      const refusesCompletion = mode === 'contradictory' || mode === 'extended';
      const capacity = 'Two staff checking two canisters each can check all four in one slot.';
      const safeguard = 'During slot-4 reconciliation, account for A–H against the two batches and withhold sealing if a label is missing or duplicated.';
      const model: ObjectiveModel = async (role, _system, prompt) => {
        calls.push(role);
        if (role === 'STRATEGIST') return JSON.stringify({ strategies: [initial,
          ...['Audit against a numbered manifest', 'Use separate destination checkpoints', 'Rotate operator assignments'].map((mechanism, i) =>
            ({ ...initial, mechanism, costUsd: { low: i + 1, high: i + 1 } })),
        ] });
        if (role === 'REVISER') {
          const transfer = initial.assumptions[1]!;
          let assumptions: { statement: string; basis: string; source: string | null }[] = mode === 'contradictory' ? initial.assumptions : [mode === 'extended'
            ? { ...transfer, statement: `${transfer.statement}. One staff member can transfer it alone.` } : transfer];
          if (mode === 'derived') {
            const card = prompt.split('\n').find((line) => line.endsWith(` | ${transfer.statement}.`));
            const source = card?.split(' | ')[0]?.slice(2);
            expect(source).toMatch(/^goal:.+:premise:\d+$/);
            assumptions = [
              { statement: `${transfer.statement}.`, basis: 'GIVEN', source: source! },
              { statement: capacity, basis: 'ASSUMPTION', source: null },
            ];
          }
          return JSON.stringify({ completion: { key: 'S1', summary: initial.summary, obligations: [safeguard], assumptions } });
        }
        if (!calls.includes('REVISER')) return JSON.stringify({
          findings: [], deliverableReviews: { S1: { verdict: 'COMPLETE', detail: initial.mechanism, outputQuotes: [initial.mechanism] } },
        });
        expect(prompt).toContain('"statement":"Transfer can occur only after all canisters in that batch have passed a surface check.","basis":"GIVEN"');
        if (mode === 'derived') expect(prompt).toContain(capacity);
        return JSON.stringify({ findings: [], ...(mode === 'unattested' ? {} : {
          deliverableReview: {
            verdict: 'COMPLETE', detail: safeguard, outputQuotes: [safeguard, initial.mechanism],
            safeguardChecks: [{
              constraint: 'rule_owner_6',
              actionQuote: 'account for A–H against the two batches',
              checkQuote: 'withhold sealing if a label is missing or duplicated',
              reason: 'Matching both batches against each expected label catches an incomplete or duplicate inventory before sealing.',
            }],
          },
        }) });
      };
      const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
      expect(reading.verdict).toBe(accepted ? 'PLAN_READY' : 'NEEDS_EVIDENCE');
      expect(reading.decision.closedCaseGrounding).toMatchObject({ outcome: accepted
        ? 'ACCEPTED' : refusesCompletion ? 'REWRITE_NOT_ACCEPTED' : 'REVIEW_NOT_ACCEPTED' });
      expect(calls.filter((role) => role === 'CRITIC')).toHaveLength(refusesCompletion ? 1 : 2);
      expect(reading.strategies[0]).toMatchObject({ strategy: { steps: initial.steps,
        ...(accepted ? { obligations: [safeguard] } : { assumptions: initial.assumptions }) },
      });
    },
  );

  it.each(['already-grounded', 'needs-premises', 'rewrite', 'bad-premise'] as const)(
    'checks a completion-only reply for the observatory schedule (%s)',
    async (mode) => {
      const { project } = await freshProject();
      const goal = await createWorkstream({ projectId: project.id, title: 'Observatory plate packets', intent: objective,
        purpose: 'CAPABILITY', createdByUserId: null });
      const obligations = [
        'Operators work 9 hours each (18 total); the scanner works two three-hour slots (6 hours).',
        'A–D are scanned and checked once, using different checking operators and one scanner batch per slot. Both checks precede the slot-5 seal, which covers all four packets and finishes before the slot-6 cutoff.',
      ];
      const summary = obligations.join(' ');
      const refs = (prompt: string) => [...prompt.matchAll(/^- (goal:[^ ]+:premise:\d+) \| (.+)$/gm)].slice(2, 8)
        .map((match) => ({ statement: match[2]!, source: match[1]!, basis: 'GIVEN' }));
      const original: Omit<typeof leading, 'assumptions'> & {
        assumptions: { statement: string; basis: string; source: string | null }[];
      } = { ...leading };
      const calls: ObjectiveRole[] = [];
      const model: ObjectiveModel = async (role, _system, prompt) => {
        calls.push(role);
        if (role === 'STRATEGIST') {
          if (mode === 'already-grounded') original.assumptions = refs(prompt);
          return JSON.stringify({ strategies: [original,
            { ...leading, mechanism: 'Use an interim transfer ledger', costUsd: { low: 1, high: 1 } },
            { ...leading, mechanism: 'Set up separate queue checkpoints', costUsd: { low: 2, high: 2 } },
            { ...leading, mechanism: 'Rotate operator responsibility', costUsd: { low: 3, high: 3 } },
          ] });
        }
        if (role === 'REVISER') {
          expect(prompt).toContain('Resolve these missing deliverables');
          const shape = prompt.split('Reply exactly: ')[1];
          expect(shape).toContain('{"completion"');
          expect(shape).not.toContain('"steps"');
          expect(shape?.includes('"assumptions"')).toBe(mode !== 'already-grounded');
          const assumptions = refs(prompt);
          return JSON.stringify({ completion: { key: 'S1', summary, obligations,
            ...(mode === 'rewrite' ? { steps: [] } : {}),
            ...(mode === 'already-grounded' ? {} : {
              assumptions: mode === 'bad-premise' ? assumptions.map((item) => ({ ...item, statement: item.statement.slice(0, -1) })) : assumptions,
            }),
          } });
        }
        return JSON.stringify(calls.includes('REVISER') ? {
          findings: [], deliverableReview: { verdict: 'COMPLETE', detail: obligations[0], outputQuotes: obligations },
        } : { findings: [], deliverableReviews: { S1: { verdict: 'INCOMPLETE', detail: 'The requested totals and checks are missing.' } } });
      };
      const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
      const accepted = mode === 'already-grounded' || mode === 'needs-premises';
      expect(reading.verdict).toBe(accepted ? 'PLAN_READY' : 'NEEDS_EVIDENCE');
      expect(reading.decision.closedCaseGrounding).toMatchObject({
        round: 2, strategy: 'S1', outcome: accepted ? 'ACCEPTED' : mode === 'rewrite' ? 'REVISION_UNAVAILABLE' : 'REWRITE_NOT_ACCEPTED',
      });
      expect(calls.filter((role) => role === 'CRITIC')).toHaveLength(accepted ? 2 : 1);
      expect(calls.filter((role) => role === 'REVISER')).toHaveLength(mode === 'rewrite' ? 2 : 1);
      expect(reading.strategies[0]).toMatchObject({
        strategy: {
          key: 'S1', steps: original.steps, mechanism: original.mechanism, resources: original.resources,
          timeDays: original.timeDays, costUsd: original.costUsd,
          ...(accepted ? { summary, obligations } : { summary: original.summary, obligations: original.obligations }),
          ...(mode === 'needs-premises' ? {} : { assumptions: original.assumptions }),
        },
      });
    },
  );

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

  it.each(['complete', 'same-writer', 'wrong-predecessor', 'wrong-round', 'changed-context', 'substantive-rejection'])(
    'only continues the exact unavailable completion critique (%s)', async (outcome) => {
      const { project } = await freshProject();
      const goal = await createWorkstream({
        projectId: project.id, title: 'Observatory plate packets', intent: objective, purpose: 'CAPABILITY', createdByUserId: null,
      });
      const roles: ObjectiveRole[] = [];
      const reviserRoles: string[] = [];
      let recovering = false;
      let priorPrompt: string | undefined;
      const total = 'Uses 18 operator-hours and six scanner-hours, scans and checks each packet once and seals after both checks.';
      const model: ObjectiveModel = async (role, _system, prompt, options) => {
        roles.push(role);
        if (role === 'STRATEGIST') {
          options?.onServed?.('writer');
          return JSON.stringify({ strategies: [
            leading, { ...leading, name: 'B', mechanism: 'Independent preparation' },
            { ...leading, name: 'C', mechanism: 'Distinct staged dispatch' },
            { ...leading, name: 'D', mechanism: 'Separate inventory tracking' },
          ] });
        }
        if (role === 'REVISER') {
          options?.onServed?.('reviser');
          options?.onReportedModels?.(['openai/gpt-oss-20b']);
          const assumptions = [...prompt.matchAll(/^- (goal:[^ ]+:premise:\d+) \| (.+)$/gm)].slice(2, 8).map((match) => ({
            statement: match[2], source: match[1], basis: 'GIVEN',
          }));
          return JSON.stringify({ strategies: [{ ...leading, key: 'S1', assumptions, obligations: [total] }] });
        }
        if (roles.lastIndexOf('STRATEGIST') > roles.lastIndexOf('REVISER')) return JSON.stringify({
          findings: [], deliverableReviews: { S1: { verdict: 'INCOMPLETE', detail: 'Totals are missing.' } },
        });
        if (!recovering || outcome === 'changed-context') {
          priorPrompt = prompt;
          if (outcome === 'substantive-rejection') return JSON.stringify({
            findings: [], deliverableReview: { verdict: 'INCOMPLETE', detail: 'Still missing a condition check.' },
          });
          throw new Error('critic unavailable');
        }
        expect(prompt).toBe(priorPrompt);
        reviserRoles.push(...(options?.writerRoutes?.labels ?? []));
        expect(options?.writerRoutes?.reportedModels).toContain('openai/gpt-oss-20b');
        if (outcome === 'same-writer' && options?.writerRoutes?.reportedModels?.includes('openai/gpt-oss-20b')) {
          throw new Error('independent critique unavailable: a reported critic model matches a reported writer model');
        }
        return JSON.stringify({ findings: [], deliverableReview: { verdict: 'COMPLETE', detail: total, outputQuotes: [total] } });
      };
      const now = new Date('2026-12-10T12:01:00.000Z');
      const params = { model, construction: false };
      const first = (await planObjective(goal.id, { ...params, now }))!.reading;
      expect(first.verdict).toBe('NEEDS_EVIDENCE');
      const grounding = first.decision.closedCaseGrounding as Record<string, unknown>;
      expect(grounding.outcome).toBe(outcome === 'substantive-rejection' ? 'REVIEW_NOT_ACCEPTED' : 'CRITIQUE_UNAVAILABLE');
      const invalidReceipt = outcome === 'wrong-predecessor' || outcome === 'wrong-round';
      if (invalidReceipt) await getDb().run(
        'UPDATE goal_objective_readings SET decision = ? WHERE id = ?',
        [JSON.stringify({ ...first.decision, closedCaseGrounding: { ...grounding, ...(outcome === 'wrong-round' ? { round: 99 } : { sourceReadingKey: 'wrong' }) } }), first.id],
      );
      if (outcome === 'changed-context') await getDb().run(
        'UPDATE goal_objective_readings SET decision = ? WHERE id = ?',
        [JSON.stringify({ ...first.decision, closedCaseGrounding: { ...grounding, sourceGoverningSignature: 'old-context' } }), first.id],
      );
      const due = new Date(now.getTime() + OBJECTIVE_DEGRADED_RETRY_MS);
      const priorCalls = roles.length;
      expect((await planObjective(goal.id, { ...params, now: new Date(due.getTime() - 1) }))!.created).toBe(false);
      expect(roles).toHaveLength(priorCalls);
      recovering = true;
      expect((await planObjective(goal.id, { ...params, now: due }))!.created).toBe(false);
      expect(roles).toHaveLength(priorCalls);
      expect(await advanceObjectivePlans(due, { ...params, model: null })).toMatchObject({ read: 0 });
      const turn = await advanceObjectivePlans(due, params);
      if (outcome === 'substantive-rejection') {
        expect(turn).toMatchObject({ read: 0 });
        expect(roles).toHaveLength(priorCalls);
        return;
      }
      expect(turn).toMatchObject({ read: 1, goalId: goal.id,
        verdict: outcome === 'complete' ? 'PLAN_READY' : 'NEEDS_EVIDENCE' });
      const retried = { reading: (await latestObjectiveReading(goal.id))! };
      if (outcome === 'changed-context') {
        expect(retried.reading.decision.closedCaseGroundingRetry).toBeUndefined();
        expect(roles.slice(priorCalls)).toEqual(expect.arrayContaining(['STRATEGIST', 'REVISER']));
        return;
      }
      expect(retried.reading.decision.closedCaseGroundingRetry).toMatchObject({
        predecessor: first.id,
        outcome: outcome === 'complete' ? 'ACCEPTED' : outcome === 'same-writer' ? 'CRITIQUE_UNAVAILABLE' : 'INPUT_OR_DRAFT_MISMATCH',
      });
      expect(retried.reading.verdict).toBe(outcome === 'complete' ? 'PLAN_READY' : 'NEEDS_EVIDENCE');
      if (outcome !== 'complete') expect(retried.reading.strategies).toEqual(first.strategies);
      else expect(retried.reading.decision.iterations).toEqual(expect.arrayContaining([
        expect.objectContaining({ round: 2, revised: ['S1'], stopped: 'NO_CRITICAL' }),
      ]));
      if (invalidReceipt) expect(roles).toHaveLength(priorCalls);
      else {
        expect(roles.slice(priorCalls).every((role) => role === 'CRITIC')).toBe(true);
        expect(reviserRoles).toEqual(expect.arrayContaining(['writer', 'reviser']));
      }
      expect(await advanceObjectivePlans(new Date(due.getTime() + OBJECTIVE_DEGRADED_RETRY_MS), params)).toMatchObject({ read: 0 });
    },
  );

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

describe('explicit supplied ordinal schedule redo', () => {
  const base = objective;
  const strictDecoder = "Produce an executable plan for a fictional museum to move its decoder exhibition through an offline validation exercise before the end of slot 6. The supplied facts are the complete authoritative operating record. No outside research, contacts, purchases, or additional data are needed. At the start of slot 1 the museum has six modules M1 through M6, one technician, and one calibration bench. Each slot is one hour and neither resource can perform two simultaneous jobs. Calibration uses both resources for a full slot and handles up to three modules in the same slot. Each module must be calibrated exactly once. For each batch, export uses the technician and no bench for one full slot after that batch is calibrated. A final validation uses both resources for one full slot after both exports and covers all six modules. Packaging uses the technician for one full slot after validation. No tasks other than these are required. The candidate to critique and repair says calibrate M1 to M3 and M4 to M6 simultaneously in slot 1, export the first and second batch together in slot 2, package in slot 3, and validate in slot 4. Regard that as the initial candidate, not as factual evidence. Give a dependency-ordered revised schedule with timing and resource totals and check all required conditions.";
  const totals = 'Both operators use 18 operator-hours in total, and the scanner uses six hours.';
  const complete = { verdict: 'COMPLETE', detail: 'The revised schedule states the resource totals.', outputQuotes: [totals] };

  it('independently critiques and repairs one supplied-procedure candidate without inventing alternatives', async () => {
    const { project } = await freshProject();
    const goal = await createWorkstream({
      projectId: project.id, title: 'Supplied schedule redo', intent: base, purpose: 'CAPABILITY', createdByUserId: null,
    });
    const roles: ObjectiveRole[] = [];
    const model: ObjectiveModel = async (role, system, prompt) => {
      roles.push(role);
      if (role === 'CRITIC') {
        expect(prompt).toContain('S1');
        return JSON.stringify({ findings: [], deliverableReviews: { S1: complete } });
      }
      const premise = /^- (goal:[^ ]+:premise:\d+) \| (.+)$/m.exec(prompt)!;
      const strategy = {
        ...leading, key: 'S1', obligations: [totals],
        assumptions: [{ statement: premise[2], source: premise[1], basis: 'GIVEN' }],
      };
      if (role === 'STRATEGIST') {
        expect(system).toContain('Propose one revised schedule');
        expect(prompt).toContain('The candidate to critique and repair is deliberately defective');
        expect(prompt).toContain('Reply with one strategy');
        strategy.steps = strategy.steps.map((step) => step.id === '3' ? { ...step, dependsOn: ['missing'] } : step);
      }
      return JSON.stringify({ strategies: [strategy] });
    };
    const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
    expect(roles).toEqual(['STRATEGIST', 'CRITIC', 'REVISER', 'CRITIC']);
    expect(reading.decision.suppliedOrdinalRedo).toBe(true);
    expect(reading.verdict).toBe('PLAN_READY');
    expect(reading.chosenStrategy).toBe('S1');
    expect(reading.decision.iterations).toEqual([
      expect.objectContaining({ round: 1, found: [expect.objectContaining({ strategy: 'S1' })] }),
      expect.objectContaining({ round: 2, fixed: [expect.objectContaining({ strategy: 'S1' })], introduced: [] }),
    ]);
  });

  it.each(['complete', 'new revision', 'unavailable', 'writer overlap', 'unknown critic',
    'unknown draft writer', 'changed inputs', 'changed governing intent',
    'later distinct critic', 'later overlapping critic', 'later unknown critic', 'later unknown writer',
    'format refusal', 'format refusal unavailable'] as const)(
    'resumes a frozen structural revision only through a fresh, independent review (%s)', async (result) => {
      const { project } = await freshProject();
      const goal = await createWorkstream({ projectId: project.id, title: 'Supplied schedule re-critique',
        intent: base, purpose: 'CAPABILITY', createdByUserId: null });
      const gate = await import('../server/services/intent/gate.ts');
      await gate.seedOwnerIntents();
      onTestFinished(gate.forgetIntentCache);
      const now = new Date('2026-12-10T12:01:00.000Z');
      const due = new Date(now.getTime() + OBJECTIVE_DEGRADED_RETRY_MS);
      let mode: 'initial' | 'retry' | 'regular' = 'initial';
      let writes = 0;
      const routes: string[] = [];
      let frozenPrompt: string | undefined;
      const recoverFormat = result.startsWith('format refusal');
      const invalidReply = '{"findings":[PRIVATE_FORMAT_FIXTURE';
      const formatFeedback = 'The previous critique did not contain a valid JSON object. Return one JSON object matching the response format above. Include the findings array and every required deliverable review.';
      const followUp = result.startsWith('later ');
      const finalCheck = 'Record each checked packet before sealing.';
      const completer: Completer = async (_config, model, _system, prompt, options) => {
        routes.push(model);
        options?.onServed?.(model);
        const laterWriter = mode === 'retry' && followUp && model === 'writer';
        const laterCritic = mode === 'retry' && followUp && model !== 'writer' && writes >= 3;
        if (!(mode === 'retry' && result === 'unknown critic') &&
            !(mode === 'initial' && model === 'writer' && writes === 1 && result === 'unknown draft writer') &&
            !(laterWriter && result === 'later unknown writer') && !(laterCritic && result === 'later unknown critic')) {
          const reported = laterWriter || (laterCritic && result === 'later overlapping critic') ? 'fixture/later-writer'
            : mode === 'retry' && result === 'writer overlap' ? 'fixture/writer' : `fixture/${model}`;
          options?.onReportedModels?.([reported]);
        }
        if (model === 'writer') {
          writes += 1;
          const premise = /^- (goal:[^ ]+:premise:\d+) \| (.+)$/m.exec(prompt)!;
          const strategy = { ...leading, key: 'S1', obligations: laterWriter ? [totals, finalCheck] : [totals],
            assumptions: [{ statement: premise[2], source: premise[1], basis: 'GIVEN' }],
          };
          if (writes === 1) strategy.steps = strategy.steps.map((step) => step.id === '3' ? { ...step, dependsOn: ['missing'] } : step);
          return JSON.stringify({ strategies: [strategy] });
        }
        if (mode === 'initial' && writes === 2) {
          if (recoverFormat && model === 'critic-alt') throw new Error('cheap lane HTTP 429');
          frozenPrompt = prompt;
          if (recoverFormat) return invalidReply;
          throw new Error('critic unavailable');
        }
        if (mode === 'retry' && !laterCritic) {
          if (recoverFormat) {
            expect(prompt).toBe(`${frozenPrompt}\n${formatFeedback}`);
            expect(prompt).not.toContain(invalidReply);
            if (result === 'format refusal unavailable') throw new Error('cheap lane HTTP 429');
            return JSON.stringify({ findings: [], deliverableReviews: { S1: complete } });
          }
          expect(prompt).toBe(frozenPrompt);
          if (result === 'unavailable') throw new Error('still unavailable');
          if (followUp) return JSON.stringify({
            findings: [{ strategy: 'S1', kind: 'UNHANDLED_OBLIGATION', severity: 'CRITICAL', detail: 'The packet check is missing from the schedule.' }],
            deliverableReviews: { S1: { verdict: 'INCOMPLETE', detail: 'Name the packet check.' } },
          });
        }
        return JSON.stringify({ findings: [], deliverableReviews: { S1: complete } });
      };
      const model = laneObjectiveModel({ config: { url: 'http://unused.local', key: null, models: ['writer', 'critic'],
        alternateModel: 'critic-alt', dailyBudget: 1, timeoutMs: 1000 }, completer });
      const options = { model, construction: false, revision: 'a'.repeat(40) };
      expect(await advanceObjectivePlans(now, options)).toMatchObject({ goalId: goal.id, verdict: 'DEGRADED' });
      const first = (await latestObjectiveReading(goal.id))!;
      expect(first.decision.failedRound).toMatchObject({ stage: 're-critique', round: 2 });
      expect(first.decision.checkedRepairContext).toEqual(expect.any(String));
      expect(routes).toEqual(['writer', 'critic', 'writer', 'critic', 'critic-alt']);
      expect(first.strategies[0]).toMatchObject({ status: 'REJECTED', uncritiquedRevision: { key: 'S1' } });
      if (recoverFormat) {
        expect((first.calls.attempts as unknown[]).slice(-2)).toEqual([
          expect.objectContaining({ role: 'CRITIC', outcome: 'REFUSED', refusalCategory: 'INVALID_JSON_OBJECT' }),
          expect.objectContaining({ role: 'CRITIC', outcome: 'FAILED', requestedModel: 'critic-alt' }),
        ]);
        expect(JSON.stringify(first)).not.toContain(invalidReply);
      }
      routes.length = 0;
      expect(await advanceObjectivePlans(new Date(due.getTime() - 1), options)).toMatchObject({ read: 0 });
      expect(routes).toEqual([]);
      if (result === 'changed inputs' || result === 'changed governing intent' || result === 'unknown draft writer') {
        if (result === 'changed inputs') {
          await getDb().run('UPDATE workstreams SET outcome = ? WHERE id = ?', ['A different outcome is requested', goal.id]);
        } else if (result === 'changed governing intent') {
          const governing = (await gate.governing(gate.PLANNING_SYSTEM_INTENT))!;
          await insertIntent(nextIntentVersion({ ...governing, verbatim: `${governing.verbatim}\nInclude the source of each fixture check.`,
            sourceLocator: 'local test fixture', createdAt: new Date().toISOString() }, governing));
          gate.forgetIntentCache();
        }
        mode = 'regular';
        expect(await advanceObjectivePlans(due, options)).toMatchObject({ goalId: goal.id });
        // With the same context, the normal path starts by checking the previously judged draft.
        expect(routes).toContain('writer');
        expect((await latestObjectiveReading(goal.id))?.decision).not.toHaveProperty('structuralCritiqueRetry');
        return;
      }
      mode = 'retry';
      const accepted = result === 'complete' || result === 'new revision' || result === 'later distinct critic' || result === 'format refusal';
      const retry = result === 'new revision' ? { ...options, revision: 'b'.repeat(40) } : options;
      expect(await advanceObjectivePlans(due, retry)).toMatchObject({ goalId: goal.id, verdict: accepted ? 'PLAN_READY' : 'DEGRADED' });
      const next = (await latestObjectiveReading(goal.id))!;
      expect(next.decision.structuralCritiqueRetry).toEqual({ predecessor: first.id, round: 2 });
      const frozen = (first.strategies[0] as { uncritiquedRevision: { obligations: string[] } }).uncritiquedRevision;
      if (followUp) {
        expect(routes).toEqual(accepted ? ['critic', 'writer', 'critic'] : ['critic', 'writer', 'critic', 'critic-alt']);
        expect(next.calls.frozenDraftWriter).toEqual({ servedModel: 'writer', reportedModels: ['fixture/writer'] });
        const writer = (next.calls.attempts as Record<string, unknown>[]).find((attempt) => attempt.role === 'REVISER');
        expect(writer).toMatchObject({ servedModel: 'writer', outcome: 'ANSWERED' });
        expect(writer?.reportedModels).toEqual(result === 'later unknown writer' ? undefined : ['fixture/later-writer']);
        if (accepted) {
          expect(next.strategies[0]).toMatchObject({ strategy: { ...frozen, obligations: [...frozen.obligations, finalCheck] },
            deliverableReview: { basis: { modelIdentityDistinct: true, writerRoutes: { reportedModels: ['fixture/writer', 'fixture/later-writer'] } } },
          });
        } else {
          expect(next.chosenStrategy).toBeNull();
          expect(next.decision.failedRound).toMatchObject({ stage: 're-critique', round: 3 });
          expect(next.strategies[0]).toMatchObject({ status: 'REJECTED', strategy: frozen,
            uncritiquedRevision: { obligations: [...frozen.obligations, finalCheck] },
          });
          expect(next.error).toContain(result === 'later overlapping critic' ? 'reported critic model matches' : 'concrete critic and resumed writer identities');
        }
        return;
      }
      expect(routes).toEqual(accepted ? ['critic'] : ['critic', 'critic-alt']);
      if (accepted) {
        expect(next.decision.provenance).toMatchObject({ codeRevision: retry.revision });
        expect(next.calls.frozenDraftWriter).toEqual({ servedModel: 'writer', reportedModels: ['fixture/writer'] });
        expect(next.decision.iterations).toEqual([...(first.decision.iterations as unknown[]), expect.objectContaining({ round: 2, fixed: [expect.objectContaining({ kind: 'MISSING_DEPENDENCY' })] })]);
        expect(next.strategies[0]).toMatchObject({
          strategy: frozen,
          deliverableReview: { basis: { modelIdentityDistinct: true, critic: { reportedModels: ['fixture/critic'] } } },
        });
      } else {
        expect(next.chosenStrategy).toBeNull();
        expect(next.strategies).toEqual(first.strategies);
        expect(next.critique).toEqual(first.critique);
        if (result === 'writer overlap') expect(next.error).toContain('reported critic model matches');
        if (result === 'unknown critic') expect(next.error).toContain('concrete critic and resumed writer identities');
        if (result === 'format refusal unavailable') expect(next.error).toContain('cheap lane HTTP 429');
        mode = 'regular';
        routes.length = 0;
        await advanceObjectivePlans(new Date(due.getTime() + OBJECTIVE_DEGRADED_RETRY_MS), options);
        expect(routes).toContain('writer');
        expect((await latestObjectiveReading(goal.id))?.decision).not.toHaveProperty('structuralCritiqueRetry');
      }
    },
  );

  it.each(['recovers', 'same round unavailable', 'changed inputs', 'malformed draft', 'missing resumed critique'] as const)(
    'resumes a distinct later structural round without repeating the earlier retry (%s)', async (outcome) => {
      const { project } = await freshProject();
      const goal = await createWorkstream({ projectId: project.id, title: 'Later interrupted schedule critique',
        intent: base, purpose: 'CAPABILITY', createdByUserId: null });
      const gate = await import('../server/services/intent/gate.ts');
      await gate.seedOwnerIntents();
      onTestFinished(gate.forgetIntentCache);
      const now = new Date('2026-12-10T12:01:00.000Z');
      const due = (count: number) => new Date(now.getTime() + count * OBJECTIVE_DEGRADED_RETRY_MS);
      const finalCheck = 'Record each checked packet before sealing.';
      const routes: string[] = [];
      let phase = 0;
      let writes = 0;
      const completeReply = JSON.stringify({ findings: [], deliverableReviews: { S1: complete } });
      const completer: Completer = async (_config, route, _system, prompt, options) => {
        routes.push(route);
        options?.onServed?.(route);
        options?.onReportedModels?.([route === 'writer' && phase > 0 ? 'fixture/later-writer' : `fixture/${route}`]);
        if (route === 'writer') {
          writes += 1;
          const premise = /^- (goal:[^ ]+:premise:\d+) \| (.+)$/m.exec(prompt)!;
          const strategy = { ...leading, key: 'S1', obligations: phase > 0 ? [totals, finalCheck] : [totals],
            assumptions: [{ statement: premise[2], source: premise[1], basis: 'GIVEN' }] };
          if (writes === 1) strategy.steps = strategy.steps.map((step) => step.id === '3' ? { ...step, dependsOn: ['missing'] } : step);
          return JSON.stringify({ strategies: [strategy] });
        }
        if (phase === 1 && writes === 2) return JSON.stringify({
          findings: [{ strategy: 'S1', kind: 'UNHANDLED_OBLIGATION', severity: 'CRITICAL', detail: 'The packet check is missing from the schedule.' }],
          deliverableReviews: { S1: { verdict: 'INCOMPLETE', detail: 'Name the packet check.' } },
        });
        if ((phase === 0 && writes === 2) || phase === 1 || (phase === 2 && outcome === 'same round unavailable')) {
          if (route === 'critic') throw new Error('critic timed out');
          return '';
        }
        return completeReply;
      };
      const model = laneObjectiveModel({ config: { url: 'http://unused.local', key: null, models: ['writer', 'critic'],
        alternateModel: 'critic-alt', dailyBudget: 1, timeoutMs: 1000 }, completer });
      const options = { model, construction: false, revision: 'a'.repeat(40) };
      expect(await advanceObjectivePlans(due(0), options)).toMatchObject({ goalId: goal.id, verdict: 'DEGRADED' });
      const first = (await latestObjectiveReading(goal.id))!;
      expect(first.decision.failedRound).toMatchObject({ stage: 're-critique', round: 2 });

      phase = 1;
      expect(await advanceObjectivePlans(due(1), options)).toMatchObject({ goalId: goal.id, verdict: 'DEGRADED' });
      const second = (await latestObjectiveReading(goal.id))!;
      expect(second.decision.structuralCritiqueRetry).toEqual({ predecessor: first.id, round: 2 });
      expect(second.decision.failedRound).toMatchObject({ stage: 're-critique', round: 3 });
      expect(second.critique).toHaveLength(2);
      const lastChecked = second.strategies[0] as { uncritiquedRevision: { obligations: string[] } };
      expect(lastChecked.uncritiquedRevision.obligations).toEqual([totals, finalCheck]);

      if (outcome === 'changed inputs') {
        await getDb().run('UPDATE workstreams SET outcome = ? WHERE id = ?', ['A different outcome is requested', goal.id]);
      } else if (outcome === 'malformed draft') {
        await getDb().run('UPDATE goal_objective_readings SET strategies = ? WHERE id = ?', [
          JSON.stringify([{ ...lastChecked, uncritiquedRevision: { ...lastChecked.uncritiquedRevision, unknownField: 'not part of the draft' } }]), second.id,
        ]);
      } else if (outcome === 'missing resumed critique') {
        await getDb().run('UPDATE goal_objective_readings SET critique = ? WHERE id = ?', [JSON.stringify(first.critique), second.id]);
      }
      phase = 2;
      routes.length = 0;
      await advanceObjectivePlans(due(2), options);
      const third = (await latestObjectiveReading(goal.id))!;
      expect(third.id).not.toBe(second.id);
      if (outcome === 'changed inputs' || outcome === 'malformed draft' || outcome === 'missing resumed critique') {
        expect(third.decision).not.toHaveProperty('structuralCritiqueRetry');
        return;
      }
      expect(third.decision.structuralCritiqueRetry).toEqual({ predecessor: second.id, round: 3 });
      if (outcome === 'recovers') {
        expect(routes).toEqual(['critic']);
        expect(third.verdict).toBe('PLAN_READY');
        expect(third.chosenStrategy).toBe('S1');
        expect(third.strategies[0]).toMatchObject({ strategy: lastChecked.uncritiquedRevision });
        expect(third.critique).toEqual([...second.critique, expect.objectContaining({ round: 3 })]);
        expect(third.decision.iterations).toEqual([
          ...(second.decision.iterations as unknown[]), expect.objectContaining({ round: 3 }),
        ]);
        expect(third.calls.carriedWriterRoutes).toMatchObject({ reportedModels: ['fixture/writer', 'fixture/later-writer'] });
        return;
      }
      expect(routes).toEqual(['critic', 'critic-alt']);
      expect(third.chosenStrategy).toBeNull();
      expect(third.strategies).toEqual(second.strategies);
      expect(third.critique).toEqual(second.critique);
      phase = 3;
      await advanceObjectivePlans(due(3), options);
      expect((await latestObjectiveReading(goal.id))?.decision).not.toHaveProperty('structuralCritiqueRetry');
    },
  );

  it.each(['distinct', 'critic ID missing', 'writer ID missing', 'overlap'] as const)(
    'records the final checked candidate, rendered evidence and model identities (%s)',
    async (identity) => {
      const { project } = await freshProject();
      const goal = await createWorkstream({
        projectId: project.id, title: 'Supplied schedule redo', intent: base, purpose: 'CAPABILITY', createdByUserId: null,
      });
      const roles: ObjectiveRole[] = [];
      const unpersisted = 'a caller cannot assert the identity basis';
      let renderedEvidence = '';
      const model: ObjectiveModel = async (role, system, prompt, options) => {
        roles.push(role);
        const route = role === 'CRITIC' ? (roles.includes('REVISER') ? 'critic-final' : 'critic-initial') : 'writer';
        options?.onRequested?.(route);
        options?.onServed?.(route);
        if (route === 'critic-final' && identity !== 'critic ID missing') {
          options?.onReportedModels?.([identity === 'overlap' ? 'fixture/writer' : 'fixture/critic-final']);
        }
        if (route === 'critic-initial' || (route === 'writer' && (identity !== 'writer ID missing' || role === 'STRATEGIST'))) {
          options?.onReportedModels?.([`fixture/${route}`]);
        }
        if (role === 'CRITIC') {
          expect(prompt).toContain('S1');
          renderedEvidence = prompt.split('\n\nCheck that the returned strategy contains')[0]!;
          return JSON.stringify({
            findings: [],
            deliverableReviews: { S1: { ...complete, basis: { modelIdentityDistinct: true, unpersisted } } },
          });
        }
        const premise = /^- (goal:[^ ]+:premise:\d+) \| (.+)$/m.exec(prompt)!;
        const strategy = {
          ...leading, key: 'S1', obligations: [totals],
          assumptions: [{ statement: premise[2], source: premise[1], basis: 'GIVEN' }],
        };
        if (role === 'STRATEGIST') {
          expect(system).toContain('Propose one revised schedule');
          expect(prompt).toContain('The candidate to critique and repair is deliberately defective');
          expect(prompt).toContain('Reply with one strategy');
          strategy.steps = strategy.steps.map((step) => step.id === '3' ? { ...step, dependsOn: ['missing'] } : step);
        }
        return JSON.stringify({ strategies: [strategy] });
      };
      const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
      expect(roles).toEqual(['STRATEGIST', 'CRITIC', 'REVISER', 'CRITIC']);
      expect(reading.decision.suppliedOrdinalRedo).toBe(true);
      expect(reading.verdict).toBe('PLAN_READY');
      expect(reading.chosenStrategy).toBe('S1');
      expect(reading.calls.attempts).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'CRITIC', outcome: 'ANSWERED', servedModel: 'critic-initial' }),
        expect.objectContaining({ role: 'CRITIC', outcome: 'ANSWERED', servedModel: 'critic-final' }),
      ]));
      const chosen = reading.strategies[0] as { strategy: unknown; deliverableReview: unknown };
      const digest = (part: unknown) => createHash('sha256').update(JSON.stringify([part])).digest('hex');
      expect(chosen.deliverableReview).toMatchObject({
        verdict: 'COMPLETE',
        basis: {
          candidateDigest: digest(chosen.strategy),
          evidenceDigest: digest(renderedEvidence),
          critic: { requestedModel: 'critic-final', servedModel: 'critic-final',
            ...(identity === 'critic ID missing' ? {} : { reportedModels: [identity === 'overlap' ? 'fixture/writer' : 'fixture/critic-final'] }) },
          writerRoutes: { labels: ['writer'], reportedModels: ['fixture/writer'], incomplete: false },
          modelIdentityDistinct: identity === 'distinct' ? true : identity === 'overlap' ? false : null,
        },
      });
      if (identity === 'critic ID missing') expect(chosen.deliverableReview).not.toHaveProperty('basis.critic.reportedModels');
      expect(JSON.stringify(reading)).not.toContain(unpersisted);
      expect(reading.decision.iterations).toEqual([
        expect.objectContaining({ round: 1, found: [expect.objectContaining({ strategy: 'S1' })] }),
        expect.objectContaining({ round: 2, fixed: [expect.objectContaining({ strategy: 'S1' })], introduced: [] }),
      ]);
    },
  );

  it.each([
    ['missing envelope', 'did not parse as a JSON object with a strategies array'],
    ['empty array', 'previous strategies array was empty'],
    ['invalid row', 'failed schedule schema validation'],
  ])('uses parser feedback in the same bounded second writer turn for %s', async (shape, feedback) => {
    const { project } = await freshProject();
    const goal = await createWorkstream({
      projectId: project.id, title: 'Scoped parser retry', intent: base, purpose: 'CAPABILITY', createdByUserId: null,
    });
    const calls: ObjectiveRole[] = [];
    const writerPrompts: string[] = [];
    const unpersisted = 'previous raw model content must not be echoed';
    const model: ObjectiveModel = async (role, _system, prompt) => {
      calls.push(role);
      if (role === 'CRITIC') return JSON.stringify({ findings: [], deliverableReviews: { S1: complete } });
      writerPrompts.push(prompt);
      const premise = /^- (goal:[^ ]+:premise:\d+) \| (.+)$/m.exec(prompt)!;
      const strategy = {
        ...leading, key: 'S1', obligations: [totals],
        assumptions: [{ statement: premise[2], source: premise[1], basis: 'GIVEN' }],
      };
      if (writerPrompts.length === 1) {
        if (shape === 'missing envelope') return unpersisted;
        if (shape === 'empty array') return '{"strategies":[]}';
        return JSON.stringify({ strategies: [{ ...strategy, name: unpersisted, assumptions: [] }] });
      }
      if (!prompt.includes(feedback)) return '{}';
      return JSON.stringify({ strategies: [strategy] });
    };
    const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
    expect(calls).toEqual(['STRATEGIST', 'STRATEGIST', 'CRITIC']);
    expect(writerPrompts[0]).not.toContain(feedback);
    expect(writerPrompts[1]).toContain(feedback);
    expect(writerPrompts[1]).not.toContain(unpersisted);
    if (shape === 'invalid row') {
      expect(writerPrompts[1]).toContain('source ref of a relevant GIVEN premise');
      expect(writerPrompts[1]).toContain('Set timeDays to null');
      expect(writerPrompts[1]).toContain('names an earlier step id');
    }
    expect(reading.verdict).toBe('PLAN_READY');
    expect(reading.chosenStrategy).toBe('S1');
    expect(JSON.stringify(reading)).not.toContain(unpersisted);
  });

  it.each([
    { previous: 'INVALID_JSON_OBJECT', next: 'valid', feedback: 'did not contain a valid JSON object' },
    { previous: 'NO_FINDINGS_ARRAY', next: 'valid', feedback: 'did not contain a top-level findings array' },
    { previous: 'EMPTY_ANSWER', next: 'valid', feedback: 'did not contain any message content' },
    { previous: 'INVALID_JSON_OBJECT', next: 'EMPTY_ANSWER', feedback: 'did not contain a valid JSON object' },
    { previous: 'INVALID_JSON_OBJECT', next: 'INVALID_JSON_OBJECT', feedback: 'did not contain a valid JSON object' },
  ] as const)('formats only the bounded re-critique retry after $previous with $next alternate output', async ({ previous, next, feedback }) => {
    const { project } = await freshProject();
    const goal = await createWorkstream({
      projectId: project.id, title: 'Re-critique formatting retry', intent: base, purpose: 'CAPABILITY', createdByUserId: null,
    });
    const rawMarker = 'raw invalid model reply must stay outside the retry';
    const refusals = {
      INVALID_JSON_OBJECT: `{"findings":[${rawMarker}`,
      NO_FINDINGS_ARRAY: JSON.stringify({ detail: rawMarker }),
      EMPTY_ANSWER: '',
    };
    const completeReview = JSON.stringify({ findings: [], deliverableReviews: { S1: complete } });
    const criticPrompts: { route: string; prompt: string }[] = [];
    const completer: Completer = async (_config, route, system, prompt, options) => {
      options?.onServed?.(route);
      options?.onReportedModels?.([`fixture/${route}`]);
      if (route === 'writer') {
        const premise = /^- (goal:[^ ]+:premise:\d+) \| (.+)$/m.exec(prompt)!;
        const steps = system.includes('Propose one revised schedule')
          ? leading.steps.map((step) => step.id === '3' ? { ...step, dependsOn: ['missing'] } : step)
          : leading.steps;
        return JSON.stringify({ strategies: [{
          ...leading, key: 'S1', steps, obligations: [totals],
          assumptions: [{ statement: premise[2], source: premise[1], basis: 'GIVEN' }],
        }] });
      }
      criticPrompts.push({ route, prompt });
      if (criticPrompts.length === 1) return completeReview;
      if (route === 'critic') return refusals[previous];
      if (next !== 'valid') return refusals[next];
      return prompt.includes(feedback) ? completeReview : refusals.EMPTY_ANSWER;
    };
    const model = laneObjectiveModel({
      config: { url: 'http://unused', key: null, models: ['writer', 'critic'], alternateModel: 'alternate-critic', dailyBudget: 1, timeoutMs: 100 },
      completer,
    })!;
    const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
    const answered = next === 'valid';
    expect(reading.verdict).toBe(answered ? 'PLAN_READY' : 'DEGRADED');
    expect(reading.chosenStrategy).toBe(answered ? 'S1' : null);
    expect(criticPrompts.map(({ route }) => route)).toEqual(['critic', 'critic', 'alternate-critic']);
    expect(criticPrompts[0]!.prompt).not.toContain(feedback);
    expect(criticPrompts[1]!.prompt).not.toContain(feedback);
    expect(criticPrompts[2]!.prompt).toBe(
      `${criticPrompts[1]!.prompt}\nThe previous critique ${feedback}. Return one JSON object matching the response format above. Include the findings array and every required deliverable review.`,
    );
    expect(criticPrompts[2]!.prompt).not.toContain(rawMarker);
    expect(JSON.stringify(reading)).not.toContain(rawMarker);
    expect(reading.calls.attempts).toEqual([
      expect.objectContaining({ role: 'STRATEGIST', outcome: 'ANSWERED' }),
      expect.objectContaining({ role: 'CRITIC', outcome: 'ANSWERED' }),
      expect.objectContaining({ role: 'REVISER', outcome: 'ANSWERED' }),
      expect.objectContaining({ role: 'CRITIC', outcome: 'REFUSED', refusalCategory: previous }),
      expect.objectContaining(answered
        ? { role: 'CRITIC', outcome: 'ANSWERED', servedModel: 'alternate-critic', reportedModels: ['fixture/alternate-critic'] }
        : { role: 'CRITIC', outcome: 'REFUSED', refusalCategory: next }),
    ]);
    if (answered) {
      expect(reading.decision.iterations).toEqual([
        expect.objectContaining({ round: 1, found: [expect.objectContaining({ strategy: 'S1' })] }),
        expect.objectContaining({ round: 2, fixed: [expect.objectContaining({ strategy: 'S1' })], introduced: [] }),
      ]);
    } else {
      expect(reading.decision.failedRound).toMatchObject({ stage: 're-critique', round: 2 });
      expect(reading.critique).toHaveLength(1);
    }
  });

  it('revalidates the previous independently critiqued components on the same redo', async () => {
    const { project } = await freshProject();
    const goal = await createWorkstream({
      projectId: project.id, title: 'Repeat supplied schedule redo', intent: base, purpose: 'CAPABILITY', createdByUserId: null,
    });
    const now = new Date();
    const roles: ObjectiveRole[] = [];
    let repair = false;
    const model: ObjectiveModel = async (role, _system, prompt) => {
      roles.push(role);
      if (role === 'CRITIC') return JSON.stringify({ findings: [], deliverableReviews: { S1: complete } });
      const premise = /^- (goal:[^ ]+:premise:\\d+) \\| (.+)$/m.exec(prompt)!;
      const strategy = {
        ...leading, key: 'S1', obligations: [totals],
        assumptions: [{ statement: premise[2], source: premise[1], basis: 'GIVEN' }],
        steps: leading.steps.map((step) => !repair && step.id === '3' ? { ...step, dependsOn: ['missing'] } : step),
      };
      return JSON.stringify({ strategies: [strategy] });
    };
    const first = (await planObjective(goal.id, { model, now, construction: false }))!.reading;
    expect(first.verdict).toBe('NEEDS_EVIDENCE');
    expect(first.strategies[0]).toMatchObject({ status: 'REJECTED', strategy: { key: 'S1' } });
    repair = true;
    roles.length = 0;
    const later = new Date(now.getTime() + OBJECTIVE_DEGRADED_RETRY_MS + 1);
    const next = (await planObjective(goal.id, { model, now: later, construction: false }))!.reading;
    expect(roles.slice(0, 3)).toEqual(['CRITIC', 'REVISER', 'CRITIC']);
    expect(roles).not.toContain('STRATEGIST');
    expect(next.decision.acrossReadings).toMatchObject({ previousReadingId: first.id });
    expect(next.strategies[0]).toMatchObject({ status: 'SURVIVED', strategy: { key: 'S1' } });
  });

  it('treats the complete-record no-research wording as closed only for this redo', async () => {
    const { project } = await freshProject();
    const intent = base.replace('No outside research is permitted. No outside contacts or purchases are permitted.',
      'No outside research, contacts, purchases, or additional data are needed.');
    const goal = await createWorkstream({
      projectId: project.id, title: 'Self-contained supplied schedule', intent, purpose: 'CAPABILITY', createdByUserId: null,
    });
    const roles: ObjectiveRole[] = [];
    const model: ObjectiveModel = async (role, _system, prompt) => {
      roles.push(role);
      if (role === 'STRATEGIST') {
        expect(prompt).toContain('Reply with one strategy');
        return JSON.stringify({ strategies: [leading] });
      }
      return role === 'CRITIC' ? '{"findings":[]}' : '{}';
    };
    const reading = (await planObjective(goal.id, {
      model, construction: false, sendNeeds: async () => { throw new Error('unexpected research'); },
    }))!.reading;
    expect(roles.slice(0, 2)).toEqual(['STRATEGIST', 'CRITIC']);
    expect(reading.decision.suppliedOrdinalRedo).toBe(true);
    expect(reading.verdict).toBe('NEEDS_EVIDENCE');
    expect(reading.decision.research).toMatchObject({ asked: 0, opened: 0, refused: [] });
  });

  it.each([
    ['unrequested redo', base.replace('Return a dependency ordered schedule', 'Describe the problem')],
    ['candidate not supplied', base.replace(/The candidate to critique and repair is deliberately defective[^.]+\./, '')],
    ['comparison requested', base.replace('Return a dependency ordered', 'Compare the approaches. Return a dependency ordered')],
    ['optional external research', base.replace('No outside research is permitted.', 'No outside research is needed.')],
    ['external research explicitly requested', base.replace('Return a dependency ordered', 'Research each capacity. Return a dependency ordered')],
    ['ambiguous revised request', base.replace('ordered schedule', 'ordered schedule or other solutions')],
    ['strict original decoder cutoff', strictDecoder],
    ['no ordinal deadline', base.replace('by the end of slot 6', 'within 18 hours').replace('The deadline includes the instant at which slot 6 ends.', '')],
  ])('retains four distinct candidates for the near neighbor %s', async (_label, intent) => {
    const { project } = await freshProject();
    const goal = await createWorkstream({
      projectId: project.id, title: 'Ordinary objective', intent, purpose: 'CAPABILITY', createdByUserId: null,
    });
    const roles: ObjectiveRole[] = [];
    const model: ObjectiveModel = async (role, _system, prompt) => {
      roles.push(role);
      expect(prompt).not.toContain('Reply with one strategy');
      expect(prompt).not.toContain('previous candidate output');
      expect(prompt).not.toContain('previous reply did not parse');
      return JSON.stringify({ strategies: [leading] });
    };
    const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
    expect(roles).toEqual(['STRATEGIST', 'STRATEGIST']);
    expect(reading.decision.suppliedOrdinalRedo).toBeUndefined();
    expect(reading.verdict).toBe('DEGRADED');
    expect(reading.error).toContain('4 are required');
  });
});

it.each(['complete', 'still-unavailable', 'changed-context', 'legacy-unsigned'] as const)(
  'resumes an unavailable completion revision once through normal scheduling (%s)', async (outcome) => {
    const { project } = await freshProject();
    const goal = await createWorkstream({
      projectId: project.id, title: 'Observatory plate packets', intent: objective, purpose: 'CAPABILITY', createdByUserId: null,
    });
    const now = new Date('2026-12-10T12:01:00.000Z');
    const due = new Date(now.getTime() + OBJECTIVE_DEGRADED_RETRY_MS);
    const total = 'Uses 18 operator-hours and six scanner-hours, scans and checks each packet once and seals after both checks.';
    const calls: ObjectiveRole[] = [];
    let resuming = false;
    let originalPrompt: string | undefined;
    const model: ObjectiveModel = async (role, _system, prompt, options) => {
      calls.push(role);
      if (role === 'STRATEGIST') {
        options?.onServed?.('writer');
        return JSON.stringify({ strategies: [
          leading, { ...leading, name: 'B', mechanism: 'Independent preparation' },
          { ...leading, name: 'C', mechanism: 'Distinct staged dispatch' },
          { ...leading, name: 'D', mechanism: 'Separate inventory tracking' },
        ] });
      }
      if (role === 'REVISER') {
        options?.onServed?.('reviser');
        if (!resuming) originalPrompt = prompt;
        if (!resuming || outcome === 'still-unavailable') return '{"obligations":[]}';
        expect(prompt).toBe(originalPrompt);
        const assumptions = [...prompt.matchAll(/^- (goal:[^ ]+:premise:\d+) \| (.+)$/gm)].slice(2, 8).map((match) => ({
          statement: match[2], source: match[1], basis: 'GIVEN',
        }));
        return JSON.stringify({ strategies: [{ ...leading, key: 'S1', assumptions, obligations: [total] }] });
      }
      if (!resuming) return JSON.stringify({
        findings: [], deliverableReviews: { S1: { verdict: 'INCOMPLETE', detail: 'Totals are missing.' } },
      });
      expect(options?.writerRoutes?.labels).toEqual(expect.arrayContaining(['writer', 'reviser']));
      return JSON.stringify({ findings: [], deliverableReview: { verdict: 'COMPLETE', detail: total, outputQuotes: [total] } });
    };
    const sendNeeds = vi.fn(async () => []);
    const params = { model, construction: false, sendNeeds };
    expect(await advanceObjectivePlans(now, params)).toMatchObject({ read: 1, goalId: goal.id, verdict: 'NEEDS_EVIDENCE' });
    const first = (await latestObjectiveReading(goal.id))!;
    const grounding = first.decision.closedCaseGrounding as Record<string, unknown>;
    expect(grounding).toMatchObject({ outcome: 'REVISION_UNAVAILABLE', round: 2, strategy: 'S1' });
    expect(calls).toEqual(['STRATEGIST', 'CRITIC', 'REVISER', 'REVISER']);
    const initialCalls = calls.length;
    const receipt = outcome === 'changed-context' ? { ...grounding, sourceGoverningSignature: 'different' }
      : outcome === 'legacy-unsigned' ? { ...grounding, pendingRevision: undefined } : null;
    if (receipt) await getDb().run(
      'UPDATE goal_objective_readings SET decision = ? WHERE id = ?',
      [JSON.stringify({ ...first.decision, closedCaseGrounding: receipt }), first.id],
    );
    expect((await planObjective(goal.id, { ...params, now: due }))!.created).toBe(false);
    expect(await advanceObjectivePlans(new Date(due.getTime() - 1), params)).toMatchObject({ read: 0 });
    expect(calls).toHaveLength(initialCalls);

    resuming = true;
    if (outcome === 'legacy-unsigned') {
      expect(await advanceObjectivePlans(due, params)).toMatchObject({ read: 0, skipped: 'no goal due' });
      expect((await latestObjectiveReading(goal.id))?.id).toBe(first.id);
      expect(calls).toHaveLength(initialCalls);
      expect(sendNeeds).not.toHaveBeenCalled();
      return;
    }
    const accepted = outcome === 'complete';
    expect(await advanceObjectivePlans(due, params)).toMatchObject({
      read: 1, goalId: goal.id, verdict: accepted ? 'PLAN_READY' : 'NEEDS_EVIDENCE',
    });
    const read = (await latestObjectiveReading(goal.id))!;
    expect(read.readingKey).toBe(`${first.readingKey}~1`);
    expect(read.decision.closedCaseGroundingRetry).toMatchObject({
      predecessor: first.id, outcome: accepted ? 'ACCEPTED' : outcome === 'changed-context' ? 'INPUT_OR_DRAFT_MISMATCH' : 'REVISION_UNAVAILABLE',
      round: 2, strategy: 'S1',
    });
    expect(calls.slice(initialCalls)).toEqual(accepted ? ['REVISER', 'CRITIC'] :
      outcome === 'changed-context' ? [] : ['REVISER', 'REVISER']);
    if (accepted) expect(read.decision.iterations).toEqual(expect.arrayContaining([expect.objectContaining({ round: 2, revised: ['S1'] })]));
    else expect(read.strategies).toEqual(first.strategies);
    const after = calls.length;
    expect(await advanceObjectivePlans(new Date(due.getTime() + OBJECTIVE_DEGRADED_RETRY_MS), params)).toMatchObject({ read: 0 });
    expect(calls).toHaveLength(after);
    expect(sendNeeds).not.toHaveBeenCalled();
  },
);

const crateTransferIntent =
  'Produce an executable plan for moving two fictional sample crates into a locked display by the end of slot 6. ' +
  'All case facts follow and are authoritative. No outside research is permitted. Each slot is 3 hours. ' +
  'Two workers are available on site with all required equipment. The crates must be unpacked and labeled before the display is locked. ' +
  'The candidate to critique and repair proposes locking the display before the crates are labeled. ' +
  'Give a dependency-ordered schedule with the total duration and checks.';

describe('closed-case critical path lower bound', () => {
  it.each(['sequential-overrun', 'sequential-repaired', 'sequential-fit', 'parallel-fit', 'inclusive-fit'] as const)('does not certify an infeasible path (%s)', async (kind) => {
    const { project } = await freshProject();
    try {
      const goal = await createWorkstream({ projectId: project.id, title: 'Move sample crates', intent: crateTransferIntent, purpose: 'CAPABILITY', createdByUserId: null });

      const calls: string[] = [];
      const model: ObjectiveModel = async (role, _system, prompt, options) => {
        calls.push(role);
        const route = role === 'CRITIC' ? 'fixture-independent-critic' : 'fixture-writer';
        options?.onRequested?.(route);
        options?.onServed?.(route);
        const summary = 'Both crates are unpacked and labeled before the display is locked. Total duration is ' +
          (kind === 'inclusive-fit' ? '18 hours.' : '12 hours.');
        if (role === 'CRITIC') {
          // A reviewer can correctly quote the output and still overlook the impossible dependency timing.
          const receipt = { verdict: 'COMPLETE', detail: 'Requested schedule and total are present.', outputQuotes: [summary] };
          return JSON.stringify({ findings: [], deliverableReviews: { S1: receipt }, deliverableReview: receipt });
        }
        const shortSteps = kind === 'sequential-fit' || (kind === 'sequential-repaired' && role === 'REVISER');
        const startDuration = shortSteps || kind === 'inclusive-fit' ? 0.25 : 0.5;
        const endDuration = shortSteps ? 0.25 : 0.5;
        const totalDuration = kind === 'inclusive-fit' ? 0.75 : 0.5;
        const source = /^- (goal:[^ ]+:premise:\d+) \| (Two workers[^\n]+)$/m.exec(prompt)!;
        return JSON.stringify({ strategies: [{
          key: 'S1',
          name: 'Crate transfer',
          mechanism: 'Complete crate handling before locking the display',
          summary,
          steps: [
            { id: 'unpack', action: 'Unpack the crates', days: startDuration, dependsOn: [] },
            { id: 'label', action: 'Label the crates', days: endDuration, dependsOn: kind === 'parallel-fit' ? [] : ['unpack'] },
            { id: 'lock', action: 'Confirm both tasks and lock the display', days: 0, dependsOn: ['unpack', 'label'] },
          ],
          timeDays: { low: totalDuration, high: totalDuration },
          costUsd: { low: 0, high: 0 },
          assumptions: [{ statement: source[2], basis: 'GIVEN', source: source[1] }],
          killCriteria: ['Stop if both crates are not labeled.'],
        }] });
      };

      const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
      expect(calls).toContain('CRITIC');
      expect(reading.decision).toMatchObject({ suppliedOrdinalRedo: true });
      const timing = expect.objectContaining({ kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', by: 'CODE', constraint: 'deadline_slots' });
      if (kind === 'sequential-overrun' || kind === 'sequential-repaired') {
        expect(calls).toContain('REVISER');
        expect(reading.critique[0]).toMatchObject({ findings: expect.arrayContaining([timing]) });
      }
      if (kind === 'sequential-overrun') {
        expect(reading.verdict).toBe('NOT_SUPPORTED');
        expect(reading.strategies[0]).toMatchObject({ status: 'REJECTED', findings: expect.arrayContaining([timing]) });
      } else {
        expect(reading.verdict).toBe('PLAN_READY');
        expect(reading.strategies[0]).toMatchObject({ status: 'SURVIVED', findings: [] });
      }
      if (kind === 'sequential-repaired') {
        expect(calls).toEqual(['STRATEGIST', 'CRITIC', 'REVISER', 'CRITIC']);
      }
    } finally {
      await teardown();
    }
  });
});

it('reads the supplied vault transfer as a self-contained schedule repair', async () => {
  const { project } = await freshProject();
  const intent = "Produce one executable plan to transfer two simulated archive boxes in a fictional training vault by the end of slot 8, inclusive. All case facts below are authoritative and sufficient. Use no outside research, contacts, or purchases. Each slot is one hour. Imani and Ren are available in every slot and each can do only one task at a time. A single scanner can serve one task per slot and is unavailable in slots 4 and 5. A single lift can serve one task per slot. Tasks occupy the named people and equipment for their whole duration. Each task is mandatory exactly once. The seven tasks are A through G. A is a two-consecutive-slot inventory of box Alpha done by Imani with no equipment. B is a one-slot scan of Alpha, after A, done by Ren with the scanner. C is a one-slot seal of Alpha, after B, done by Imani with the lift in slot 5 only. D is a one-slot inventory of box Delta done by Ren with no equipment. E is a one-slot scan of Delta, after D, done by Ren with the scanner and allowed only in slot 3 or 6. F is a one-slot transfer of Delta, after E, done by Imani with the lift. G is a one-slot joint sign-off, after both C and F, done by Imani and Ren together with no equipment. A successor starts strictly later than its predecessor finishes. The candidate to critique and repair says A uses slots 1 and 2, B uses slot 3, C uses slot 5, D uses slot 1, E uses slot 3, F uses slot 5, and G uses slot 5. Treat this only as the initial candidate. Identify consequential defects, then provide a dependency-ordered revised schedule showing each task, start and finish slots, dependencies, named resources, total hours by person and equipment, and a check of each operating constraint. Supply one fully checked schedule by the inclusive deadline.";
  const goal = await createWorkstream({
    projectId: project.id, title: 'Vault transfer', intent, purpose: 'CAPABILITY', createdByUserId: null,
  });
  const model: ObjectiveModel = async () => '{}';
  const { reading } = (await planObjective(goal.id, { model, construction: false }))!;
  expect(reading.interpretation).toMatchObject({
    commercial: false, industry: null,
    successMeasure: { statement: expect.stringContaining('by the end of slot 8') },
    constraints: expect.arrayContaining([expect.objectContaining({ slotCount: 8 })]),
  });
  expect(reading.decision).toMatchObject({ suppliedOrdinalRedo: true });
});

it('keeps the supplied schedule boundary for paraphrases and commercial or multiple-result briefs', async () => {
  const { project } = await freshProject();
  const intent = crateTransferIntent.replace(
    'Give a dependency-ordered schedule with the total duration and checks.',
    'Identify consequential defects, then provide a dependency-ordered revised schedule with timing and checks. Return a single checked schedule by the deadline.',
  );
  const model: ObjectiveModel = async () => '{}';
  for (const [suffix, expected] of [['', true], [' Compare two alternative schedules.', undefined]] as const) {
    const goal = await createWorkstream({
      projectId: project.id, title: 'Crate transfer', intent: intent + suffix, purpose: 'CAPABILITY', createdByUserId: null,
    });
    const { reading } = (await planObjective(goal.id, { model, construction: false }))!;
    expect(reading.decision.suppliedOrdinalRedo).toBe(expected);
  }
  expect(interpretObjective({
    title: 'Bring in $1,000 in 7 days', intent, outcome: null, dueAt: null,
  }).commercial).toBe(true);
});
