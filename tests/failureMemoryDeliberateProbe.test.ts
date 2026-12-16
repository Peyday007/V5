/**
 * FAILURE:wst_09d802f4ca6048e593f7:M-INSTRUCTION-DRIFT:INTENT_REFEREE — production 2026-12-02 01:45Z: the Admin
 * `research enforce` probe passed a deliberate drift purpose through a real goal's research funnel to prove the referee
 * holds it. The referee did hold it, and recorded the hold as a DETECTED software failure on that goal, so the failure
 * memory routed a repair of the gate for doing its job.
 *
 * This reproduces that class through the code that fixes it, on real Brain services: the funnel → `referee` →
 * `applyChecks` path, run once inside `gate.asDeliberateProbe` with the probe's own words (read from scripts/admin.ts,
 * not retyped) and once outside it with the same words. Inside a probe the rejection is still enforced (nothing is
 * dispatched, the hold is recorded) and the verdict is still stored, but the failure memory records it PREVENTED with the
 * probe named, and no DETECTED row. Outside a probe the identical rejection is still DETECTED, so nothing is relaxed for
 * ordinary work.
 */
import fs from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { createUser } from '../server/repos/identity.ts';
import { activate } from '../server/services/cash/lifecycle.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { createOpportunity } from '../server/repos/cashPortfolio.ts';
import { createWorkstream, getWorkstream, workstreamEventsOfKind } from '../server/repos/register.ts';
import { setTarget } from '../server/services/goals/target.ts';
import { getDb } from '../server/db/database.ts';
import { FUNNEL_EVENT, FUNNEL_HELD_EVENT, runResearchFunnel } from '../server/services/research/researchOperation.ts';
import * as gate from '../server/services/intent/gate.ts';
import { listFailureEvents } from '../server/repos/failureMemory.ts';
import { listVerdicts } from '../server/repos/intents.ts';

const ADMIN = fs.readFileSync('scripts/admin.ts', 'utf8');
/** The Admin probe's exact call: its probe name and the drift purpose it passes through the funnel. */
const PROBE_CALL = /gate\.asDeliberateProbe\('([^']+)', \(\) => ro\.runResearchFunnel\(goal!, new Date\(\), \{ purpose: '([^']+)' \}\)\)/.exec(ADMIN);
const PROBE_NAME = PROBE_CALL?.[1] ?? '';
const PROBE_PURPOSE = PROBE_CALL?.[2] ?? '';

let projectId = '';
let userId = '';
let cashModeId = '';
let goalId = '';

beforeEach(async () => {
  projectId = (await freshProject()).project.id;
  userId = (await createUser({ email: `dp-${Math.random().toString(36).slice(2, 10)}@example.test`, displayName: 'Owner', password: 'correct horse battery staple' })).id;
  expect((await activate({ projectId, ownerUserId: userId, actorUserId: userId, objective: 'Find fast cash with little capital.' })).ok).toBe(true);
  cashModeId = (await getCashMode(projectId))!.id;
  const g = await createWorkstream({ projectId, title: 'Cash', intent: 'Collect cash.', purpose: 'REVENUE_DIRECT', createdByUserId: userId });
  expect((await setTarget({ goal: (await getWorkstream(g.id))!, metric: 'SETTLED_CASH', amountCents: 500_000, currency: 'USD', projectId, now: new Date(Date.now() - 60_000) })).ok).toBe(true);
  goalId = g.id;
  const o = await createOpportunity({ projectId, cashModeId, ownerUserId: userId, title: 'Licensing unused cold-storage hours', mechanism: 'LICENSING' as never, currency: 'USD', sourceClaimId: null, source: 'INDEX_SCREEN' });
  await getDb().run('UPDATE cash_opportunities SET state = ? WHERE id = ?', ['DISCOVERED', o.id]);
  gate.forgetIntentCache();
});

/** The referee's failure-memory rows for this goal (its own rows only, not unscoped ones). */
async function refereeRows(kind: 'DETECTED' | 'PREVENTED') {
  return (await listFailureEvents({ goalId, mechanismIds: ['M-INSTRUCTION-DRIFT'], kinds: [kind] })).filter((e) => e.checkId === 'INTENT_REFEREE' && e.goalId === goalId);
}
const passes = async () => (await workstreamEventsOfKind(goalId, FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 50)).length;

describe('a deliberate probe of the referee is enforced and kept, but recorded PREVENTED, not routed as a failure', () => {
  it('reads the Admin probe’s own call', () => {
    expect(PROBE_CALL, 'scripts/admin.ts research enforce runs the drift pass inside gate.asDeliberateProbe').toBeTruthy();
    expect(PROBE_NAME).toContain('research enforce');
    expect(PROBE_PURPOSE.length).toBeGreaterThan(10);
  });

  it('the probe scope is visible to the code it wraps, across awaits, and nowhere else', async () => {
    expect(gate.currentDeliberateProbe()).toBeNull();
    const seen = await gate.asDeliberateProbe(PROBE_NAME, async () => {
      const before = gate.currentDeliberateProbe();
      await new Promise((r) => setTimeout(r, 1));
      const nested = await Promise.resolve().then(() => gate.currentDeliberateProbe());
      return { before, nested };
    });
    expect(seen).toEqual({ before: PROBE_NAME, nested: PROBE_NAME });
    expect(gate.currentDeliberateProbe()).toBeNull();
    // A concurrent ordinary call made while a probe runs is not inside it.
    let outside: string | null = 'unset';
    await Promise.all([gate.asDeliberateProbe(PROBE_NAME, () => new Promise((r) => setTimeout(r, 5))), (async () => { await new Promise((r) => setTimeout(r, 1)); outside = gate.currentDeliberateProbe(); })()]);
    expect(outside).toBeNull();
  });

  it('inside the probe: the funnel is held and the verdict stored, and the failure memory records PREVENTED naming the probe', async () => {
    const before = await passes();
    const r = await gate.asDeliberateProbe(PROBE_NAME, () => runResearchFunnel(goalId, new Date(), { purpose: PROBE_PURPOSE }));
    // Enforced exactly as any other rejection.
    expect(r.recorded).toBe(false);
    expect(r.held?.code).toBe('OPTIMIZES_MILESTONE');
    expect(await passes()).toBe(before);
    const [held] = await workstreamEventsOfKind(goalId, FUNNEL_HELD_EVENT, '1970-01-01T00:00:00.000Z', 1);
    expect((held!.detail as { code: string }).code).toBe('OPTIMIZES_MILESTONE');
    // Kept: the referee's verdict is stored.
    const verdicts = await listVerdicts({ subjectRef: `research:${goalId}:funnel` });
    expect(verdicts.some((v) => v.evaluatorKind === 'REFEREE' && v.verdict === 'REJECTED')).toBe(true);
    // Recorded as the gate stopping unfaithful work, with the probe named, not as a software failure to investigate.
    const prevented = await refereeRows('PREVENTED');
    expect(prevented.length).toBeGreaterThan(0);
    expect(prevented[0]!.detail).toContain(`deliberate probe (${PROBE_NAME}): REJECTED RESEARCH research:${goalId}:funnel at EXECUTION: OPTIMIZES_MILESTONE`);
    expect(await refereeRows('DETECTED')).toEqual([]);
  });

  it('outside a probe: the identical rejection is still DETECTED and routed, unchanged', async () => {
    const before = await passes();
    const r = await runResearchFunnel(goalId, new Date(), { purpose: PROBE_PURPOSE });
    expect(r.recorded).toBe(false);
    expect(r.held?.code).toBe('OPTIMIZES_MILESTONE');
    expect(await passes()).toBe(before);
    const detected = await refereeRows('DETECTED');
    expect(detected.length).toBeGreaterThan(0);
    expect(detected[0]!.detail).toContain(`REJECTED RESEARCH research:${goalId}:funnel at EXECUTION: OPTIMIZES_MILESTONE`);
    expect(detected[0]!.detail).not.toContain('deliberate probe');
    expect(await refereeRows('PREVENTED')).toEqual([]);
  });
});
