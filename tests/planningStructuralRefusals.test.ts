/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:40913b2b993dcdd9 — "evidence of coverage for all six failure classes is missing".
 *
 * The question the deficiency asks: when one plan carries BOTH an unjustified commitment and an overlooked superior
 * alternative, does what production runs at submission and finalization (`checkRevision`, and the instruction gate as
 * `evaluate` drives it) refuse the plan, naming each defect? `tests/planningDefectInjection.test.ts` injects each
 * defect alone; here they are injected together, so neither refusal can stand in for the other, on every base
 * (four materially different objectives), with the unmodified base as the control that nothing sound is refused.
 *
 * Investigation (recorded so the next reader does not re-derive it): the cited evidence, Goals run 46995734237, is the
 * post-Deploy `goals check` (.github/workflows/goals.yml -> scripts/goals.ts). It printed `GOALS: INTEGRITY FAILED`
 * because the check's 26-minute budget ran out: Goals job 143874492900 printed `INTEGRITY <goal> OK` for 29 goals, then
 * `ERROR not reached: the check's 26-minute budget was spent on the goals before it` for the remaining 12, then
 * `GOALS: INTEGRITY FAILED` (scripts/goals.ts:118-135). No goal that was read failed a structural check: it is a time
 * budget, not a structural check refusing or missing anything. (The commit that introduced this file said "spent on the
 * first goal and the other twelve"; that misstated the run and is corrected here.)
 */
import { describe, expect, it } from 'vitest';
import type { PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import { bases, evaluate, OPERATORS, type Base } from '../bench/planningReliability/defectInjection.ts';

const op = (id: string) => OPERATORS.find((o) => o.id === id)!;

/** Apply `second` on top of what `first` produced, so one revision carries both defects. */
function both(b: Base, first: string, second: string): PlanRevisionInput | null {
  const once = op(first).apply(b);
  if (!once) return null;
  return op(second).apply({ ...b, revision: once });
}

/** Each pairing: an unjustified commitment, an overlooked superior alternative, and the codes each must raise. */
const PAIRS: { commitment: string; alternative: string; commitmentCodes: string[]; alternativeCodes: string[] }[] = [
  // Spending before proof above the pre-proof cap, plus an opening on record dropped unweighed.
  { commitment: 'UC-1', alternative: 'SA-1', commitmentCodes: ['PRE_PROOF_SPEND_OVER'], alternativeCodes: ['OPENING_UNACCOUNTED'] },
  // An irreversible commitment with no stop rule anywhere, plus an opening on record dismissed with no reason.
  { commitment: 'UC-3', alternative: 'SA-2', commitmentCodes: ['COMMITMENT_WITHOUT_STOP'], alternativeCodes: ['OPENING_UNACCOUNTED'] },
];

describe('one plan with an unjustified commitment and an overlooked superior alternative is refused, naming both', () => {
  it('the controls: every unmodified base passes every check and both gate readings', () => {
    for (const b of bases()) {
      const c = evaluate(b, b.revision);
      expect({ base: b.key, checks: c.checks, blocked: c.blocked }).toEqual({ base: b.key, checks: [], blocked: false });
    }
  });

  for (const p of PAIRS) {
    it(`${p.commitment} + ${p.alternative}: refused on every base, each defect named by its own check`, () => {
      for (const b of bases()) {
        const r = both(b, p.commitment, p.alternative);
        expect(r, `${p.commitment}+${p.alternative} on base ${b.key}`).not.toBeNull();
        const c = evaluate(b, r!);
        const at = `${p.commitment}+${p.alternative} on base ${b.key}: ${c.checks.join(' ') || 'nothing raised'}`;
        expect(c.blocked, at).toBe(true);
        for (const code of [...p.commitmentCodes, ...p.alternativeCodes]) expect(c.checks, at).toContain(code);
      }
    });

    it(`${p.commitment} + ${p.alternative}: neither refusal depends on the other defect being present`, () => {
      for (const b of bases()) {
        const commitmentOnly = evaluate(b, op(p.commitment).apply(b)!);
        const alternativeOnly = evaluate(b, op(p.alternative).apply(b)!);
        for (const code of p.commitmentCodes) expect(commitmentOnly.checks, `${p.commitment} alone on ${b.key}`).toContain(code);
        for (const code of p.alternativeCodes) expect(alternativeOnly.checks, `${p.alternative} alone on ${b.key}`).toContain(code);
        expect(commitmentOnly.blocked && alternativeOnly.blocked, b.key).toBe(true);
      }
    });
  }
});
