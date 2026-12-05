/**
 * Research glass ball: the referee's ACCEPTED verdicts under INT-RESEARCH-SYSTEM are the research glass ball's
 * verified progress, exactly as INT-PLANNING-SYSTEM's are planning's.
 *
 * Production, coordinator report 2026-12-05 06:00 UTC: planning listed four "referee ACCEPTED" lines as verified
 * progress, and research read "[FACT] Verified progress (24 h): none". The coordinator read every REFEREE verdict and
 * counted only the planning intent's, so research outcomes the referee accepted never reached the owner's report.
 */
import { describe, expect, it } from 'vitest';
import { EXISTING_OWNER_CADENCE, deriveView, type CoordinatorReadings } from '../server/domain/coordinator.ts';

const NOW = '2026-12-05T06:00:00.000Z';
const HOURS_AGO = (h: number) => new Date(Date.parse(NOW) - h * 3600_000).toISOString();
const verdict = (intentId: string, verdict: 'ACCEPTED' | 'REJECTED', ref: string, at = HOURS_AGO(2)) => ({ subjectKind: 'DISPATCH', subjectRef: ref, verdict, intentId, firstDivergence: null, at });
const readings = (verdicts: CoordinatorReadings['verdicts']): CoordinatorReadings => ({
  now: NOW,
  intents: [
    { intentId: 'INT-RESEARCH-SYSTEM', version: 1, digest: 'abcdef0123', observableOutcome: 'the research outcome', source: 'x' },
    { intentId: 'INT-PLANNING-SYSTEM', version: 2, digest: 'fedcba3210', observableOutcome: 'the planning outcome', source: 'y' },
  ],
  goals: [], verdicts, failures: [], statusEvents: [], pools: [], routed: {}, resumptions: {}, missing: [], lastPassAt: null, notices: [], cadence: EXISTING_OWNER_CADENCE,
});
const progressOf = (view: ReturnType<typeof deriveView>, cls: string) => view.objectives.find((o) => o.objectiveClass === cls)!.verifiedProgress;

describe('verified progress follows the intent the referee judged under', () => {
  it('a research verdict the referee accepted is research progress, and not planning progress', () => {
    const view = deriveView(readings([verdict('INT-RESEARCH-SYSTEM', 'ACCEPTED', 'opportunity:cop_a'), verdict('INT-PLANNING-SYSTEM', 'ACCEPTED', 'continue:wst_p:1')]));
    expect(progressOf(view, 'RESEARCH_SYSTEM')).toEqual([`referee ACCEPTED opportunity:cop_a ${HOURS_AGO(2)}`]);
    expect(progressOf(view, 'PLANNING_SYSTEM')).toEqual([`referee ACCEPTED continue:wst_p:1 ${HOURS_AGO(2)}`]);
  });

  it('a rejection, an old acceptance, or a commercial goal\'s intent is not research progress', () => {
    const view = deriveView(readings([
      verdict('INT-RESEARCH-SYSTEM', 'REJECTED', 'opportunity:cop_b'),
      verdict('INT-RESEARCH-SYSTEM', 'ACCEPTED', 'opportunity:cop_c', HOURS_AGO(30)),
      verdict('INT-FINANCIAL-90', 'ACCEPTED', 'plan:wst_m:1'),
    ]));
    expect(progressOf(view, 'RESEARCH_SYSTEM')).toEqual([]);
  });
});
