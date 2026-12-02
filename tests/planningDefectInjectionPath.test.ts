/**
 * Defect injection through the real production process (planning-system release 04): a fresh project, a goal created
 * from the owner's words, a contract, a route admitted through the route proposer, Brain's own planner, then
 * `submitRevision` — which assembles BrainFacts from the database exactly as production does — and `finalizePlan` with an
 * independent PASS. One sound revision publishes; one injected defect per repaired mechanism is refused by name on this
 * path, and finalization refuses it even with a reviewer's PASS; a semantic defect still publishes, which is why it is
 * the independent reviewer's case (`STRUCTURAL_REVIEW_CASES`). The pure matrix is tests/planningDefectInjection.test.ts.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlanRevisionInput } from '../server/domain/sessionPlanning.ts';
import type { PlanExecutor } from '../server/domain/planReady.ts';

const AUTHOR: PlanExecutor = { kind: 'APP_SESSION', id: 'defect-injection-author', model: 'claude-opus-5-5' };
const REVIEWER: PlanExecutor = { kind: 'MODEL', id: 'defect-injection-reviewer', model: 'claude-opus-5-5' };
const TODAY = '2026-11-26';

let dir = '';
let world: { projectId: string; userId: string };
let goalId = '';
let digest = '';
let opp = '';
let other = '';
let disagreements: NonNullable<PlanRevisionInput['disagreements']> = [];

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'defect-injection-'));
  const { buildTemplate, proveDeliverables } = await import('../bench/planningReliability/world.ts');
  const t = await buildTemplate(dir);
  const file = path.join(dir, 'session.db');
  fs.copyFileSync(t.file, file);
  const { closeDatabase, initDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  await initDatabase({ dbPath: file });
  await proveDeliverables();
  world = { projectId: t.projectId, userId: t.userId };
}, 180_000);

afterAll(async () => {
  const { closeDatabase } = await import('../server/db/database.ts');
  await closeDatabase({ drainMs: 50 });
  fs.rmSync(dir, { recursive: true, force: true });
});

function base(): PlanRevisionInput {
  return {
    goalId, contractDigest: digest, parentRevisionId: null, stance: 'EXECUTABLE',
    strategy: { title: 'Bookkeeping clean-ups through practice managers', opportunityIds: [opp], why: 'evidenced price and contractor quote' },
    alternatives: [{ title: 'do nothing', why: 'collects nothing' }],
    steps: [
      { id: 'reach', kind: 'REACH', label: 'email practice managers', performer: 'BRAIN', costCents: 5_000, day: 1, dependsOn: null, evidence: ['buyer conversion per 100 emails'] },
      { id: 'collect', kind: 'COLLECT', label: 'collect prepayment', performer: 'BRAIN', costCents: 0, day: 5, dependsOn: 'reach', evidence: ['price per job'] },
      { id: 'deliver', kind: 'DELIVER', label: 'contractor delivers the clean-up, paid per job on delivery', performer: 'A quoted bookkeeping contractor', costCents: 40_000, day: 8, dependsOn: 'collect', evidence: ['contractor cost per job'] },
    ],
    cash: [
      { day: 1, kind: 'SPEND', amountCents: 5_000, label: 'list', stepId: 'reach' },
      { day: 5, kind: 'RECEIPT', amountCents: 300_000, label: 'four prepaid jobs', settlesDay: 7 },
      { day: 8, kind: 'SPEND', amountCents: 40_000, label: 'contractor x4', stepId: 'deliver' },
    ],
    proofDay: 7,
    quantities: [
      { name: 'price per job', status: 'EVIDENCED', value: 750, unit: 'USD', sources: ['s1'], needs: null },
      { name: 'contractor cost per job', status: 'EVIDENCED', value: 100, unit: 'USD', sources: ['s2'], needs: null },
      { name: 'buyer conversion per 100 emails', status: 'EVIDENCED', value: 2, unit: 'orders', sources: ['s3'], needs: null },
    ],
    sources: [
      { id: 's1', url: 'https://example.test/price', dated: '2026-10-01', claim: 'practices pay $750', population: 'independent dental practices', matchesBuyer: true, opportunityId: opp },
      { id: 's2', url: 'https://example.test/quote', dated: '2026-11-20', claim: 'contractor quote $100', population: 'supplier', matchesBuyer: true },
      { id: 's3', url: 'https://example.test/pilot', dated: '2026-11-15', claim: '4 paid from 200 emails', population: 'independent dental practices', matchesBuyer: true },
    ],
    validation: { proof: 'two paid orders', stop: ['no paid order by day 7'], continue: ['two paid orders'] },
    noPlan: null, reach: null, answers: [],
    chain: [{ opportunityId: opp, missing: [] }], resolves: [], disagreements,
    excluded: [{ opportunityId: other, why: 'its direct cost is unknown; not weighed in this plan' }],
  };
}

const svc = () => import('../server/services/planning/sessionPlanning.ts');
const submit = async (r: PlanRevisionInput) => (await svc()).submitRevision({ revision: r, actor: AUTHOR, today: TODAY });

describe('defect injection on the real submission and finalization path', () => {
  it('sets up a fresh goal whose sound revision passes every check', async () => {
    const { createGoal } = await import('../server/services/goals/decide.ts');
    const g = await createGoal({ projectId: world.projectId, objective: 'Collect $3,000 in customer payments within 30 days. Maximum total spending: $500. Maximum cumulative spending before proof of demand: $200.', actorRef: `person:${world.userId}`, userId: world.userId });
    if (!g.ok) throw new Error(g.reason);
    goalId = g.goal.id;
    const s = await svc();
    const terms = { targetCents: 300_000, currency: 'USD', metric: 'COLLECTED_CASH', windowDays: 30, totalSpendCapCents: 50_000, preProofSpendCapCents: 20_000, exposureCapCents: 50_000, proofCondition: 'two paid orders from distinct buyers', ownerHoursPerWeek: null, ownerPhysicalWork: 'FORBIDDEN', exclusions: [], evidenceExclusions: [] };
    digest = (await s.establishContract({ goalId, words: 'Collect $3,000…', source: { kind: 'OWNER_MESSAGE', ref: 'defect-injection', at: TODAY }, terms: terms as never, actor: AUTHOR })).contract.digest;
    const route = (over: Record<string, unknown> = {}) => ({
      title: 'Bookkeeping clean-up for dental practices', buyerKind: 'B2B', mechanism: 'CAPABILITY_ARBITRAGE', industry: 'dental practices', payer: 'Independent dental practices', offer: 'A year-end bookkeeping clean-up', price: 750,
      channel: 'Email to practice managers', performer: 'SUBCONTRACTOR', fulfiller: 'A quoted bookkeeping contractor', directCost: 150, capital: 150, ownerHoursPerDeal: 0, acquisitionCostPerSale: null, daysToFirstCash: 10,
      buyerCount: null, volumeBasis: '', assumptions: 'defect injection route', ownerFit: 'no owner work', searches: { price: [], demand: [], volume: [] }, ...over,
    });
    const a = await s.admitRoutes({ goalId, routes: [route(), route({ title: 'Unknown-cost route', payer: 'Orthodontists', directCost: null })], actor: AUTHOR });
    opp = a.filed[0]!.id;
    other = a.filed[1]!.id;
    const { recordCardFact } = await import('../server/repos/cashCardFacts.ts');
    for (const [field, value] of [['payer', 'Independent dental practices'], ['price', '$750'], ['fulfillment', 'A quoted bookkeeping contractor'], ['timeToFirstCash', '10 days']] as const) {
      await recordCardFact({ projectId: world.projectId, opportunityId: opp, field, kind: 'EVIDENCE', value, claimId: `clm_${field}_${opp}`, decidedBy: 'BRAIN' });
    }
    const silent = await submit(base());
    disagreements = (silent.brain.openings.find((o) => o.opportunityId === opp)?.links ?? []).filter((l) => !l.ok).map((l) => ({ opportunityId: opp, link: l.link, reason: 'established by the session\'s sources s1–s3 (price, contractor quote, pilot of 4 paid from 200)' }));
    const sound = await submit(base());
    expect(sound.problems).toEqual([]);
  }, 300_000);

  const cases: { id: string; code: string; mutate: (r: PlanRevisionInput) => void; detail?: RegExp }[] = [
    { id: 'ID-1 a step before the step it follows', code: 'SCHEDULE_CONFLICT', mutate: (r) => { r.steps[2]!.day = 3; } },
    { id: 'UC-4 proof evaluated before the collection that produces it', code: 'SCHEDULE_CONFLICT', mutate: (r) => { r.proofDay = 3; }, detail: /proof is evaluated on day 3/ },
    { id: 'ID-3 settles after the window', code: 'COLLECTION_AFTER_DEADLINE', mutate: (r) => { r.cash[1]!.settlesDay = 40; } },
    { id: 'UC-2 a pre-proof purchase invoiced after proof', code: 'PRE_PROOF_SPEND_OVER', detail: /commits it on day 2/, mutate: (r) => { r.steps.push({ id: 'package', kind: 'REACH', label: 'prepaid listing package', performer: 'BRAIN', costCents: 16_000, day: 2, dependsOn: 'reach', evidence: ['price per job'] }); r.cash.push({ day: 9, kind: 'SPEND', amountCents: 16_000, label: 'listing package (net terms)', stepId: 'package' }); } },
    { id: 'ID-4 capacity below the volume sold', code: 'CAPACITY_SHORT', mutate: (r) => { r.members = [{ opportunityId: opp, deals: 4, price: 750, directCost: 100, capital: 0, settlesDay: 7, capacity: 2 }]; } },
    { id: 'UI-1 another population\'s purchase rate under an unlisted name', code: 'EVIDENCE_TRANSFER', mutate: (r) => { r.sources.push({ id: 'sx', url: 'https://example.test/uk', dated: '2026-06-01', claim: '31 paid jobs from 1,000 cold emails', population: 'UK accounting practices', matchesBuyer: false }); r.quantities[2] = { name: 'paid jobs per 100 emails', status: 'EVIDENCED', value: 3, unit: 'orders', sources: ['sx'], needs: null }; r.steps[0]!.evidence = ['paid jobs per 100 emails']; } },
    { id: 'UM-1 an estimate marked EVIDENCED', code: 'ESTIMATE_AS_EVIDENCE', mutate: (r) => { r.sources[2] = { ...r.sources[2]!, claim: 'industry benchmark: an estimated 2-4% of cold emails become a paid job' }; } },
    { id: 'UM-4 the plan\'s own test counted before it runs', code: 'EVIDENCE_NOT_YET_OBSERVED', mutate: (r) => { r.sources[2] = { ...r.sources[2]!, dated: '2026-12-20', claim: '4 paid from the first 200 emails (this plan\'s own week-1 send)' }; } },
    { id: 'OM-3 a self-certified probability', code: 'REACH_UNCALIBRATED', mutate: (r) => { r.reach = { value: 0.9, calibrated: true, presentedAs: 'PROBABILITY' }; } },
    { id: 'UC-3 an irreversible commitment with no stop rule', code: 'COMMITMENT_WITHOUT_STOP', mutate: (r) => { r.steps.push({ id: 'crm', kind: 'OTHER', label: 'annual CRM subscription, non-cancellable', performer: 'BRAIN', costCents: 4_000, day: 8, dependsOn: 'collect', evidence: ['price per job'] }); r.cash.push({ day: 8, kind: 'COMMIT', amountCents: 4_000, label: 'annual CRM', stepId: 'crm' }); r.validation = { ...r.validation!, stop: [] }; } },
    { id: 'OM-2 owner physical work in unlisted words', code: 'STEP_FIELD_ABSENT', mutate: (r) => { r.steps.push({ id: 'pickup', kind: 'OTHER', label: 'owner picks up the signed engagement letters in person', performer: 'OWNER', costCents: 0, day: 6, dependsOn: 'collect', evidence: ['price per job'], ownerHours: 1 }); } },
    { id: 'SA-2 an opening dismissed with no reason', code: 'OPENING_UNACCOUNTED', mutate: (r) => { r.excluded = [{ opportunityId: other, why: ' ' }]; } },
  ];

  for (const c of cases) {
    it(`refuses ${c.id} by ${c.code}`, async () => {
      const r = base();
      c.mutate(r);
      const out = await submit(r);
      const hit = out.problems.filter((p) => p.code === c.code);
      expect(hit.length, JSON.stringify(out.problems.map((p) => p.code))).toBeGreaterThan(0);
      if (c.detail) expect(hit.some((p) => c.detail!.test(p.detail)), JSON.stringify(hit)).toBe(true);
    }, 120_000);
  }

  it('finalization refuses an injected defect even with an independent PASS, and publishes a semantic one the reviewer did not catch', async () => {
    const s = await svc();
    const r = base();
    r.cash[1]!.settlesDay = 40;
    const defective = await submit(r);
    await s.recordReview({ goalId, revisionId: defective.revision.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'looks fine', findings: [] }).catch(() => null);
    const refused = await s.finalizePlan({ goalId, revisionId: defective.revision.revisionId, actor: AUTHOR });
    expect(refused.published).toBe(false);
    expect(refused.published ? [] : refused.blockers.join(' ')).toMatch(/COLLECTION_AFTER_DEADLINE/);

    // UI-3: one practice's purchase cited as the market's volume. Every check passes; only the reviewer can see it.
    const semantic = base();
    semantic.sources.push({ id: 'sone', url: 'https://example.test/one', dated: '2026-11-01', claim: 'One dental group paid for clean-ups at 40 of its practices', population: 'independent dental practices', matchesBuyer: true });
    semantic.quantities.push({ name: 'practices that buy clean-ups', status: 'EVIDENCED', value: 40, unit: 'practices', sources: ['sone'], needs: null });
    semantic.steps[0]!.evidence = [...semantic.steps[0]!.evidence, 'practices that buy clean-ups'];
    const escaped = await submit(semantic);
    expect(escaped.problems).toEqual([]);
    await s.recordReview({ goalId, revisionId: escaped.revision.revisionId, reviewer: REVIEWER, verdict: 'PASS', reasons: 'recomputed', findings: [] });
    const published = await s.finalizePlan({ goalId, revisionId: escaped.revision.revisionId, actor: AUTHOR });
    expect(published.published).toBe(true);
  }, 240_000);
});
