/**
 * Planning glass ball: an owner's no-physical-work term refuses physical steps, never remote ones.
 *
 * Production, goal wst_ac38f085 (2026-12-03): the owner asked for remote grant-writing with "no physical work by the
 * owner", and the check refused step s4 "Write and deliver the grant proposal remotely" as physical work, because the
 * step kind DELIVER matched the pattern by itself. A planner cannot satisfy a check that refuses the very work the owner
 * asked for. The check runs here through `checkRevision` on a benchmark base whose owner forbids physical work.
 */
import { describe, expect, it } from 'vitest';
import type { PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import { checkRevision, stepIsPhysicalWork } from '../server/domain/sessionPlanning.ts';
import { bases, brainFactsFor } from '../bench/planningReliability/defectInjection.ts';
import { readingOfRevision } from '../server/services/intent/planning.ts';
import type { PlanRevision } from '../server/domain/sessionPlanning.ts';

const TODAY = '2026-12-05';
const PHYSICAL = 'the owner may do no physical work';

function withOwnerDelivery(label: string): { problems: string[]; requiresPhysicalWork: boolean | null } {
  const base = bases()[0]!;
  expect(base.contract.terms.ownerPhysicalWork).toBe('FORBIDDEN');
  const r: PlanRevisionInput = structuredClone(base.revision);
  const deliver = r.steps.find((s) => s.kind === 'DELIVER')!;
  deliver.performer = 'OWNER';
  deliver.label = label;
  const problems = checkRevision(base.contract, r, brainFactsFor(base, r), TODAY).filter((p) => p.at === deliver.id).map((p) => p.detail);
  // The finalise path reads the same revision for the referee's NO_PHYSICAL_WORK constraint; the two must agree.
  const rev: PlanRevision = { ...r, revisionId: 'rev_t', digest: 'd', author: { kind: 'APP_SESSION', id: 't', model: null } as never, createdAt: `${TODAY}T00:00:00Z` };
  const requiresPhysicalWork = readingOfRevision(rev, base.contract, { checkProblems: 0, reviewPassed: true }).requiresPhysicalWork ?? null;
  expect(requiresPhysicalWork).toBe(problems.some((d) => d.includes(PHYSICAL)));
  return { problems, requiresPhysicalWork };
}

describe('owner no-physical-work term', () => {
  it('passes an owner delivery the step says is remote', () => {
    expect(withOwnerDelivery('Write and deliver the grant proposal remotely').problems.join(' ')).not.toContain(PHYSICAL);
    expect(withOwnerDelivery('Email the finished audit PDF to the client').problems.join(' ')).not.toContain(PHYSICAL);
  });

  it('still refuses an owner delivery that is physical, or does not say it is remote', () => {
    expect(withOwnerDelivery('Deliver the boxes to each pharmacy').problems.join(' ')).toContain(PHYSICAL);
    expect(withOwnerDelivery('Install the shelving on site').problems.join(' ')).toContain(PHYSICAL);
    // Remote wording never excuses work that needs a body somewhere.
    expect(withOwnerDelivery('Drive to the client and present it remotely afterwards').problems.join(' ')).toContain(PHYSICAL);
    expect(withOwnerDelivery('Fulfil the order').problems.join(' ')).toContain(PHYSICAL);
    // The remote word must sit in the clause that delivers (merge judge, PR #1631).
    expect(withOwnerDelivery('Deliver the boxes to each pharmacy and email the receipt').problems.join(' ')).toContain(PHYSICAL);
    expect(withOwnerDelivery('Bring the boxes to the store, then email the receipt').problems.join(' ')).toContain(PHYSICAL);
  });

  it('classifies steps directly', () => {
    expect(stepIsPhysicalWork('Write the proposal remotely', 'DELIVER')).toBe(false);
    expect(stepIsPhysicalWork('Hand-deliver the report online version too', 'DELIVER')).toBe(true);
    expect(stepIsPhysicalWork('Pick up the lot from the seller', 'OTHER')).toBe(true);
    expect(stepIsPhysicalWork('Owner takes scoping calls by video', 'OTHER')).toBe(false);
    // Word-bounded: a drop folder, a dropbox, an upload or a relationship is not physical work.
    expect(stepIsPhysicalWork('Upload the files to the client Dropbox remotely', 'DELIVER')).toBe(false);
    expect(stepIsPhysicalWork('Build the relationship with the funder', 'OTHER')).toBe(false);
    expect(stepIsPhysicalWork('Drop off the samples', 'OTHER')).toBe(true);
    expect(stepIsPhysicalWork('Ship the order', 'OTHER')).toBe(true);
  });
});
