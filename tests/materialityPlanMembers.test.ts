/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:c8d28bf24aa7992c — goals rejected NEEDS_EVIDENCE
 * reading after reading, the same evidence missing each time.
 *
 * A goal's plan combines the openings it modelled (`combine_reach`, … in
 * goalScenario.ts), so a portfolio of several openings each under a tenth of
 * what remains is a plan. `recordMateriality` judged each one alone, and
 * `worthResearching` then screened every research question about it as
 * TOO_SMALL_FOR_GOAL — so the evidence the plan was missing was never asked
 * for, and the next reading said NEEDS_EVIDENCE again.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { clearMateriality, recordMateriality, tooSmallForGoals } from '../server/services/goals/materiality.ts';

afterEach(() => clearMateriality());

const NOW = Date.parse('2026-12-02T12:00:00.000Z');

function opening(opportunityId: string, modelled: boolean) {
  return { opportunityId, supportedReach: 0, potentialReach: 400, volumeEstablished: true, competitiveAward: false, paysOnce: false, modelled };
}

describe('materiality never screens research a goal plan stands on', () => {
  it('a portfolio member under the floor stays researchable (fails before the fix)', () => {
    // 10000 still needed: floor 1000; five openings of 400 together are the plan.
    const members = ['opp_a', 'opp_b', 'opp_c', 'opp_d', 'opp_e'].map((id) => opening(id, true));
    recordMateriality('goal_1', 10000, members, NOW);
    for (const one of members) expect(tooSmallForGoals(one.opportunityId, NOW)).toBeNull();
  });

  it('the gate holds: an opening under the floor that no plan stands on is still too small', () => {
    recordMateriality('goal_1', 10000, [opening('opp_left_out', false)], NOW);
    expect(tooSmallForGoals('opp_left_out', NOW)).toEqual({ potential: 400, floor: 1000 });
  });

  it('a member of one goal plan is researchable even when another goal judged it too small', () => {
    recordMateriality('goal_1', 10000, [opening('opp_shared', false)], NOW);
    recordMateriality('goal_2', 10000, [opening('opp_shared', true)], NOW);
    expect(tooSmallForGoals('opp_shared', NOW)).toBeNull();
  });

  it('a later reading that drops it from the plan screens it again', () => {
    recordMateriality('goal_1', 10000, [opening('opp_x', true)], NOW);
    recordMateriality('goal_1', 10000, [opening('opp_x', false)], NOW + 1000);
    expect(tooSmallForGoals('opp_x', NOW + 1000)).toEqual({ potential: 400, floor: 1000 });
  });
});
