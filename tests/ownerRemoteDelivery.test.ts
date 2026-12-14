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

function withOwnerDelivery(label: string): { problems: string[] } {
  const base = bases()[0]!;
  expect(base.contract.terms.ownerPhysicalWork).toBe('FORBIDDEN');
  const r: PlanRevisionInput = structuredClone(base.revision);
  const deliver = r.steps.find((s) => s.kind === 'DELIVER')!;
  deliver.performer = 'OWNER';
  deliver.label = label;
  const problems = checkRevision(base.contract, r, brainFactsFor(base, r), TODAY).filter((p) => p.at === deliver.id).map((p) => p.detail);
  // The finalise path reads the same revision for the referee's NO_PHYSICAL_WORK constraint: the two must agree.
  const rev: PlanRevision = { ...r, revisionId: 'rev_t', digest: 'd', author: { kind: 'APP_SESSION', id: 't', model: null } as never, createdAt: `${TODAY}T00:00:00Z` };
  expect(readingOfRevision(rev, base.contract, { checkProblems: 0, reviewPassed: true }).requiresPhysicalWork).toBe(problems.some((d) => d.includes(PHYSICAL)));
  return { problems };
}

// The pattern this check used before the fix, kept here so the new one is tested against it.
const OLD_PHYSICAL = /deliver|install|drop|ship|visit|drive|on[- ]site|\bpick(?:s|ing|ed)?[- ]?up\b|\bin[- ]person\b|\bwarehouse\b|\bcarr(?:y|ies|ying)\b|\bload(?:s|ing)?\b|\bcourier\b/i;

describe('owner no-physical-work term', () => {
  it('refuses everything the old pattern refused, except deliveries the step says are remote and words that are not physical', () => {
    const corpus = [
      'Install the shelving', 'Reinstall the unit', 'Uninstall the rack', 'Drop off the samples', 'Dropship the order', 'Ship the order',
      'Book the shipper', 'Visit the client', 'Revisit the site', 'Drive to the store', 'Hire a driver', 'Work on-site', 'Pick up the lot',
      'Meet in person', 'Stock the warehouse', 'Carry the boxes', 'Load the van', 'Loading the truck', 'Book a courier', 'Deliver the boxes',
      'Upload the files', 'Save to Dropbox', 'Build the relationship', 'Renew the membership', 'Deliver the report by email', 'Write and deliver the proposal remotely',
    ];
    const exempt = (l: string) => /deliver/i.test(l) || /upload|dropbox|relationship|membership/i.test(l);
    for (const label of corpus) {
      if (OLD_PHYSICAL.test(label) && !exempt(label)) expect(stepIsPhysicalWork(label, 'OTHER'), label).toBe(true);
    }
    expect(stepIsPhysicalWork('Deliver the boxes', 'DELIVER')).toBe(true);
    for (const label of ['Upload the files', 'Save to Dropbox', 'Build the relationship', 'Renew the membership']) expect(stepIsPhysicalWork(label, 'OTHER'), label).toBe(false);
  });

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
    expect(withOwnerDelivery('Email the receipt, then bring the boxes to the pharmacy').problems.join(' ')).toContain(PHYSICAL);
    // A word describing the goods is not the delivery channel.
    expect(withOwnerDelivery("Deliver the online orders to each customer's door").problems.join(' ')).toContain(PHYSICAL);
    expect(withOwnerDelivery('Deliver the digital-print posters to the shops').problems.join(' ')).toContain(PHYSICAL);
  });

  it('classifies steps directly', () => {
    expect(stepIsPhysicalWork('Write the proposal remotely', 'DELIVER')).toBe(false);
    expect(stepIsPhysicalWork('Hand-deliver the report online version too', 'DELIVER')).toBe(true);
    expect(stepIsPhysicalWork('Pick up the lot from the seller', 'OTHER')).toBe(true);
    expect(stepIsPhysicalWork('Owner takes scoping calls by video', 'OTHER')).toBe(false);
    // Word-bounded: a drop folder, a dropbox, an upload or a relationship is not physical work.
    expect(stepIsPhysicalWork('Upload the files to the client Dropbox', 'DELIVER')).toBe(false);
    expect(stepIsPhysicalWork('Deliver the report by email', 'DELIVER')).toBe(false);
    expect(stepIsPhysicalWork('Deliver the findings over video call', 'DELIVER')).toBe(false);
    expect(stepIsPhysicalWork('Build the relationship with the funder', 'OTHER')).toBe(false);
    expect(stepIsPhysicalWork('Drop off the samples', 'OTHER')).toBe(true);
    // Every form the old substring pattern caught is still physical (merge judge, PR #1631).
    for (const label of ['Hire couriers', 'Stock the warehouses', 'Brief the couriers', 'Work onsite', 'Carried the boxes', 'Unload the pallets', 'Reinstall the unit', 'Uninstall the old rack', 'Hire a driver', 'Drove the stock over', 'Book the shipper', 'Dropship the order', 'Revisit the site', 'Offload the truck', 'Hand deliver the report by email', 'Hand-deliver the binder', 'Reship the order', 'Overship the pallets'])
      expect(stepIsPhysicalWork(label, 'OTHER'), label).toBe(true);
    // Remote wording in a different clause from the delivery does not clear it: the split is read conservatively.
    expect(stepIsPhysicalWork('Deliver the report, via the client portal', 'DELIVER')).toBe(true);
    expect(stepIsPhysicalWork('Deliver the report via the client portal', 'DELIVER')).toBe(false);
    expect(stepIsPhysicalWork('Ship the order', 'OTHER')).toBe(true);
  });
});
