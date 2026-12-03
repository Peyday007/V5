/**
 * OPERATOR:CAPABILITY_BELOW_TARGET:577509819e0c6275 — "Missing-evidence cases are reported, but other
 * dependency types (e.g., external resource availability, regulatory constraints) are not surfaced."
 *
 * Investigation record. Through the real entry point (`readGoalPlan`), a goal whose chosen opening needs
 * external resources that are not in place reads them as the plan's unresolved execution dependencies:
 *
 *   - permissions nobody has granted (CONTACT_BUYER, QUOTE_AND_INVOICE, ACCEPT_PAYMENT: `missingPermissions`,
 *     server/services/goals/plan.ts) and providers not connected (messaging, a billing provider);
 *   - on every step that needs them (`PlanStep.execution`, `planSteps`), beside the missing-evidence gaps;
 *   - on the opening's transaction pathway the plan carries (`pathways.pathways[].permissionsMissing`);
 *   - and the opening the plan stands on is never screened away as too small to research while that holds
 *     (`tooSmallForGoals`, server/services/goals/materiality.ts: a modelled plan member is material).
 *
 * The regulatory kind too: an opening whose words name a licensed act (`licensedActIn`,
 * server/domain/operatingModel.ts) reads with that licence stated on the step that delivers it
 * (`PlanStep.licence`, set by `fulfilmentStep` in server/services/goals/arrangementSteps.ts), and an opening
 * that names none carries no licence.
 *
 * On the pinned base this passes: the failure class was not reproduced through `readGoalPlan`, and no server
 * file was changed. The case stays as the regression record of the exposure.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity, updateOpportunity } from '../server/repos/cashPortfolio.ts';
import { recordCardFact } from '../server/repos/cashCardFacts.ts';
import { createWorkstream, getWorkstream } from '../server/repos/register.ts';
import { setTerms } from '../server/services/goals/decide.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { missingPermissions, readGoalPlan } from '../server/services/goals/plan.ts';
import { tooSmallForGoals } from '../server/services/goals/materiality.ts';
import { CAPTURE_KEY } from '../server/services/cash/tier.ts';
import { proveCapabilities } from '../server/services/cash/deliverables/capabilities.ts';
import type { CashOpportunity } from '../server/domain/types.ts';

let projectId = '';
let userId = '';
let cashModeId = '';
const now = new Date();
const inDays = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString();

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `deps-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Maximize usable cash over the next few weeks.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
});

async function fact(o: CashOpportunity, field: string, value: string): Promise<void> {
  await recordCardFact({ projectId, opportunityId: o.id, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${o.id}`, decidedBy: 'BRAIN' });
}

/** A qualified, repeatable play with every evidence link but conversion filed. */
async function play(title = 'Monthly reports', offerScope = 'One monthly report'): Promise<CashOpportunity> {
  const o = await createOpportunity({
    projectId, cashModeId, ownerUserId: userId, title, mechanism: 'PRODUCTIZED_SERVICE', currency: 'USD',
    sourceClaimId: `clm_${Math.random().toString(36).slice(2, 12)}`, opportunitySignal: 'RECURRING_OUTSOURCED_WORK', source: 'A publisher',
    requiredCapabilities: ['PRODUCE_SPREADSHEET'],
  });
  await fact(o, CAPTURE_KEY, 'Sell a monthly report to each buyer.');
  await fact(o, 'payer', 'Property managers');
  await fact(o, 'delivery', 'A spreadsheet Brain produces.');
  await updateOpportunity(o.id, {
    payer: 'Property managers', price_cents: 400_000, offer_scope: offerScope,
    reachable_channel: 'Published business email addresses', buying_signal: 'Posted asking for this report', signal_observed_at: inDays(-3),
    peak_funding_cents: 0, human_hours: 3,
  });
  await fact(o, 'price', '$4000');
  await fact(o, 'timeToFirstCash', '7 days');
  await fact(o, 'directCosts', '$20');
  await fact(o, 'exposure', '$0');
  await fact(o, 'buyerVolume', '400 property managers are listed in the state directory; each orders monthly.');
  return o;
}

async function goal(amountCents: number): Promise<string> {
  const g = await createWorkstream({ projectId, title: 'Collect cash fast', intent: 'Collect settled cash within the window.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  await setTerms(g.id, { dueAt: inDays(30), ownerUserId: userId }, `person:${userId}`);
  const set = await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents, currency: 'USD', projectId, capitalCeilingCents: null, hoursCeiling: 200, now: new Date(now.getTime() - 60_000) });
  expect(set.ok).toBe(true);
  return g.id;
}

describe('a plan exposes unavailable external resources as unresolved dependencies, not only missing evidence', () => {
  it('lists every missing permission and provider on the steps that need them, and keeps the opening material', async () => {
    await proveCapabilities();
    const o = await play();
    const id = await goal(1_000_000);

    // The external resources this project does not have: nobody granted contact, invoicing or payment, and no
    // messaging or billing provider is connected.
    const missing = await missingPermissions(projectId);
    expect(missing).toEqual(expect.arrayContaining(['CONTACT_BUYER', 'QUOTE_AND_INVOICE', 'ACCEPT_PAYMENT', 'Instantly connected (messaging)', 'a billing provider']));

    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    // Missing evidence is still reported: conversion is unmeasured, so the plan is not accepted on it.
    expect(reading.acceptance.status).not.toBe('ACCEPTED');
    expect((reading.strategies.find((s) => s.key === reading.chosen)?.links ?? []).filter((l) => !l.ok).map((l) => l.link)).toContain('CONVERSION');

    // The external-resource dependencies are surfaced beside it, on the steps that need them.
    expect(reading.steps.length).toBeGreaterThan(0);
    const exposed = new Set(reading.steps.flatMap((s) => s.execution));
    expect([...exposed]).toEqual(expect.arrayContaining(['CONTACT_BUYER', 'Instantly connected (messaging)']));
    expect([...exposed].some((one) => one === 'QUOTE_AND_INVOICE' || one === 'ACCEPT_PAYMENT' || one === 'a billing provider')).toBe(true);
    // Every exposed item is one of the resources that is really missing: nothing invented, nothing held back as a person's task.
    for (const one of exposed) expect(missing).toContain(one);

    // The opening's transaction pathway, which the plan carries, names the same unavailable resources.
    const pathway = reading.pathways?.pathways.find((p) => p.opportunityId === o.id);
    expect(pathway).toBeTruthy();
    expect(pathway!.permissionsMissing).toEqual(expect.arrayContaining(missing));

    // An opening the plan stands on is never screened away as too small while its dependencies stand open.
    expect(tooSmallForGoals(o.id)).toBeNull();
  }, 120_000);

  it('states a regulatory constraint — a licensed act the opening names — on the step that delivers it', async () => {
    await proveCapabilities();
    const o = await play('Monthly reports with notarization', 'One monthly report, notarized by a commissioned notary public');
    const id = await goal(1_000_000);

    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    // The evidence gap is still reported beside it.
    expect(reading.acceptance.status).not.toBe('ACCEPTED');

    // The licence is a dependency of delivering, stated on the plan's own steps: which act, and on which step.
    const licensed = reading.steps.filter((s) => s.licence);
    expect(licensed.length).toBeGreaterThan(0);
    for (const s of licensed) {
      expect(s.licence).toMatch(/notar/i);
      expect(s.detail).toContain('Licence constraint');
    }
    // The external resources that are missing stay exposed in the same reading.
    expect(reading.steps.flatMap((s) => s.execution)).toContain('CONTACT_BUYER');
    expect(tooSmallForGoals(o.id)).toBeNull();
  }, 120_000);

  it('states no licence on a plan whose opening names no licensed act', async () => {
    await proveCapabilities();
    await play();
    const id = await goal(1_000_000);
    const reading = (await readGoalPlan({ goalId: id, evaluations: 2_000 }))!;
    expect(reading.steps.length).toBeGreaterThan(0);
    expect(reading.steps.filter((s) => s.licence)).toEqual([]);
  }, 120_000);
});
