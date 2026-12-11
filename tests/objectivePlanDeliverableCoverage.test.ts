import { describe, expect, it } from 'vitest';
import { createWorkstream } from '../server/repos/register.ts';
import { planObjective, type ObjectiveModel, type ObjectiveRole } from '../server/services/goals/objectivePlan.ts';
import { freshProject } from './helpers.ts';

// Captured in 48835905433, reading gor_4730ac0b305045c5a1cc.
// Both fixtures replace the recorded assumptions with exact supplied premises
// so the unsupported-assumption gate cannot hide a false COMPLETE receipt.
const objective = "Produce an executable plan for relocating eight fictional film canisters from a staging area to a sealed cabinet by the end of slot 5. All case facts follow and are authoritative. No outside research or actions are permitted. Two staff members are available for each of the five slots. Four canisters require a one-slot surface check by one person in the staging area, and one person can check two at a time. The other four already passed and need no further surface check. Each transfer batch handles at most four canisters in one slot and requires both staff at once. Transfer can occur only after all canisters in that batch have passed a surface check. A single inventory reconciliation takes one staff member one slot after both transfers. A single cabinet seal takes both staff one slot after reconciliation. Each staff member can do only one task per slot. All equipment is pre-approved and on site. No waiting or other task is required. Work out dependency order, staff use per slot, how to avoid missing or duplicating canisters, and the final completion time from these facts.";
const captured = {
  "name": "Two‑Stage Transfer with Parallel Reconciliation",
  "mechanism": "Surface checks in slot 1, two transfer batches in slots 2‑3, single reconciliation in slot 4, cabinet seal in slot 5.",
  "summary": "The four canisters requiring checks are inspected in the first slot. The eight canisters are moved in two batches of four, one per slot. After both batches, one staff performs inventory reconciliation, then both staff seal the cabinet in the final slot, meeting the deadline.",
  "steps": [
    {
      "id": "1",
      "action": "Surface check canisters A & B (staff 1) and C & D (staff 2)",
      "dependsOn": [],
      "days": null,
      "startSlot": 1,
      "endSlot": 1
    },
    {
      "id": "2",
      "action": "Transfer canisters A, B, C, D (both staff)",
      "dependsOn": [
        "1"
      ],
      "days": null,
      "startSlot": 2,
      "endSlot": 2
    },
    {
      "id": "3",
      "action": "Transfer canisters E, F, G, H (both staff)",
      "dependsOn": [
        "2"
      ],
      "days": null,
      "startSlot": 3,
      "endSlot": 3
    },
    {
      "id": "4",
      "action": "Inventory reconciliation (staff 1)",
      "dependsOn": [
        "3"
      ],
      "days": null,
      "startSlot": 4,
      "endSlot": 4
    },
    {
      "id": "5",
      "action": "Cabinet seal (both staff)",
      "dependsOn": [
        "4"
      ],
      "days": null,
      "startSlot": 5,
      "endSlot": 5
    }
  ],
  "resources": [
    "2 staff"
  ],
  "timeDays": null,
  "costUsd": {
    "low": 0,
    "high": 0
  },
  "risks": [
    "Parallel reconciliation may cause confusion if records are not synced"
  ],
  "wouldChange": [
    "If reconciliation must be done sequentially"
  ],
  "killCriteria": [
    "Any staff becomes unavailable"
  ],
  "obligations": [
    "Maintain synchronized logs for reconciliation"
  ],
  "economics": {
    "buyer": "Internal",
    "priceUsd": {
      "low": 0,
      "high": 0
    },
    "volume": {
      "low": 0,
      "high": 0,
      "unit": "sales within the deadline"
    },
    "settlement": "none",
    "performer": "staff",
    "spendBeforePaymentUsd": {
      "low": 0,
      "high": 0
    },
    "directCostUsd": {
      "low": 0,
      "high": 0
    },
    "payoutUsd": {
      "low": 0,
      "high": 0
    },
    "costLines": []
  }
};
const capturedReview = {
  "verdict": "COMPLETE",
  "detail": "All requested outputs are present: surface checks, two transfer batches, inventory reconciliation, cabinet seal, and completion by end of slot 5.",
  "outputQuotes": [
    "Surface checks in slot 1, two transfer batches in slots 2‑3, single reconciliation in slot 4, cabinet seal in slot 5.",
    "The four canisters requiring checks are inspected in the first slot.",
    "The eight canisters are moved in two batches of four, one per slot.",
    "After both batches, one staff performs inventory reconciliation, then both staff seal the cabinet in the final slot, meeting the deadline."
  ]
};

const action = 'In slot 4, staff 1 reconciles the cabinet IDs against the expected A through H list, requiring every ID exactly once.';
const check = 'Do not seal if an ID is missing, unexpected, or repeated.';

describe('closed-case independent deliverable coverage', () => {
  it.each([
    { receiptMode: 'complete', verdict: 'PLAN_READY' },
    { receiptMode: 'recovered', verdict: 'PLAN_READY' },
    { receiptMode: 'missing', verdict: 'NEEDS_EVIDENCE' },
    { receiptMode: 'stale', verdict: 'NEEDS_EVIDENCE' },
    { receiptMode: 'wrong-rule', verdict: 'NEEDS_EVIDENCE' },
    { receiptMode: 'unrelated-objective', verdict: 'PLAN_READY' },
  ] as const)('checks candidate-local evidence for an explicit safeguard ($receiptMode)', async ({ receiptMode, verdict }) => {
    const { project } = await freshProject();
    const hasSafeguardRequest = receiptMode !== 'unrelated-objective';
    const intent = hasSafeguardRequest ? objective : objective.replace('how to avoid missing or duplicating canisters, ', '');
    const goal = await createWorkstream({ projectId: project.id, title: 'Film canisters', intent,
      purpose: 'CAPABILITY', createdByUserId: null });
    const calls: ObjectiveRole[] = [];
    const suppliedSafeguard = receiptMode === 'complete' || receiptMode === 'wrong-rule';
    const obligations = suppliedSafeguard ? [...captured.obligations, action, check] : captured.obligations;
    const completedObligations = [...captured.obligations, action, check];
    const receipt = receiptMode === 'missing' || receiptMode === 'unrelated-objective' ? capturedReview : {
      ...capturedReview,
      detail: `${capturedReview.detail} The plan verifies every expected canister ID once before sealing.`,
      outputQuotes: suppliedSafeguard || receiptMode === 'recovered'
        ? [...capturedReview.outputQuotes, action, check] : capturedReview.outputQuotes,
      safeguardChecks: [{
        constraint: receiptMode === 'wrong-rule' ? 'rule_owner_4' : 'rule_owner_6',
        actionQuote: action,
        checkQuote: check,
        reason: 'Matching the cabinet contents to every expected ID exposes omitted and duplicate canisters before the seal.',
      }],
    };
    const model: ObjectiveModel = async (role, _system, prompt) => {
      calls.push(role);
      if (role === 'STRATEGIST') {
        const given = [...prompt.matchAll(/^- (goal:[^ ]+:premise:\d+) \| (.+)$/gm)]
          .find((match) => match[2] === 'Transfer can occur only after all canisters in that batch have passed a surface check.');
        expect(given).toBeDefined();
        const candidate = {
          ...captured, obligations, assumptions: [{ statement: given![2], source: given![1], basis: 'GIVEN' }],
        };
        return JSON.stringify({ strategies: [
          candidate,
          { ...candidate, name: 'Checked batch first', mechanism: 'Finish the freshly checked batch before moving the cleared batch.', costUsd: { low: 10, high: 10 } },
          { ...candidate, name: 'Sequential batch handoff', mechanism: 'Pass cabinets between a staging lead and a receiving lead in order.', costUsd: { low: 20, high: 20 } },
          { ...candidate, name: 'Batch checkpoint', mechanism: 'Use successive checkpoints for the inventory handover.', costUsd: { low: 30, high: 30 } },
        ] });
      }
      if (role === 'REVISER') {
        if (receiptMode !== 'recovered') return '{}';
        expect(prompt).toContain('Resolve these missing deliverables from the independent critique');
        expect(prompt).toContain('The independent critique did not ground each requested safeguard action and check');
        expect(prompt).toContain('how to avoid missing or duplicating canisters');
        return JSON.stringify({
          completion: { key: 'S1', summary: captured.summary, obligations: completedObligations },
        });
      }
      if (hasSafeguardRequest) {
        expect(prompt).toContain(`[rule_owner_6] the owner's words: "how to avoid missing or duplicating canisters"`);
        expect(prompt).toContain('"safeguardChecks"');
      } else expect(prompt).not.toContain('"safeguardChecks"');
      const review = receiptMode === 'recovered' && !calls.includes('REVISER') ? capturedReview : receipt;
      return JSON.stringify({ findings: [], deliverableReviews: { S1: review }, deliverableReview: review });
    };

    const reading = (await planObjective(goal.id, { model, construction: false }))!.reading;
    const ranking = reading.decision.ranking as { key: string; assumptionShare: number }[];
    expect(ranking?.[0], reading.error ?? undefined).toMatchObject({ key: 'S1', assumptionShare: 0 });
    expect(reading.verdict).toBe(verdict);
    expect(reading.strategies[0]).toMatchObject({
      deliverableReview: { verdict: verdict === 'PLAN_READY' ? 'COMPLETE' : 'INCOMPLETE' },
    });
    if (receiptMode === 'complete' || receiptMode === 'recovered') expect(reading.strategies[0]).toMatchObject({
      deliverableReview: { safeguardChecks: [{ constraint: 'rule_owner_6', actionQuote: action, checkQuote: check }] },
    });
    if (receiptMode === 'recovered') {
      expect(reading.decision.closedCaseGrounding).toMatchObject({ outcome: 'ACCEPTED', strategy: 'S1' });
      expect(reading.strategies[0]).toMatchObject({
        strategy: { steps: captured.steps, obligations: completedObligations },
        original: { steps: captured.steps, obligations: captured.obligations },
      });
      expect(calls).toEqual(['STRATEGIST', 'CRITIC', 'REVISER', 'CRITIC']);
    } else if (verdict === 'PLAN_READY') expect(calls).toEqual(['STRATEGIST', 'CRITIC']);
  });
});
