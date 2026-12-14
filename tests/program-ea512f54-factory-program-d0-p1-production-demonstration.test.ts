/**
 * GOV-22-1 and GOV-11 must be demonstrated on production records. Review finding
 * (2026-11-13): nothing on production showed the capability comparison running,
 * no registered probe read `capabilitySupply`, and the newest-event reads behind
 * both passes took the oldest row, because `listFactoryEvents` answers oldest first.
 *
 * This pins: the comparison records a review of what it read — the scheduler's
 * comparison factors and the re-examination of every requirement it promoted —
 * whenever that changes; `checkCapabilityComparison` judges those production rows
 * and fails when the comparison or the demotion of a vanished need is missing;
 * the capability module registers no probe of its own, because a probe is the exam
 * a requirement is judged by and lives under the protected verification path
 * (§96); and the "latest" reads return the newest event.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { createNeed, listNeeds } from '../server/repos/cashPortfolio.ts';
import { createProject, listProjects } from '../server/repos/projects.ts';
import type { ProgramRequirement, RequirementMap, RequirementReading } from '../server/domain/factoryProgram.ts';
import type { CashNeed } from '../server/domain/types.ts';
import { PROTECTED_VERIFICATION_PATHS } from '../server/domain/factoryProgram.ts';
import {
  CAPABILITY_EVENT_KINDS,
  checkCapabilityComparison,
  comparisonEvidenceOnProduction,
  productionCapabilityPorts,
  reconcilePreparedCapabilities,
  type CapabilityPorts,
} from '../server/services/goals/capabilityPromotion.ts';
import { REGISTER_EVENT_KINDS, productionRegisterPorts } from '../server/services/goals/openQuestions.ts';
import { recordFactoryEvent } from '../server/repos/factoryFleet.ts';
import { freshProject } from './helpers.ts';

const requirement = (key: string, over: Partial<ProgramRequirement> = {}) =>
  ({ key, outputs: [], dependsOn: [], interactsWith: [], ...over }) as unknown as ProgramRequirement;

const supplier = requirement('pay', { prepared: true, paths: ['server/services/cash/providers/stripe.ts'] });
const unrelated = requirement('gov-22-1', { existing: { paths: ['server/services/factory/program/**'] } as ProgramRequirement['existing'] });
const map: RequirementMap = { requirements: [supplier, unrelated], context: [] };

const compared = (requirement: string, over: Record<string, unknown> = {}) => ({
  requirement,
  prepared: true,
  prerequisitesMet: true,
  urgency: { dueAt: null, blockedTransactions: 2 },
  netValueCents: 50_000,
  reuse: 1,
  buildCostCents: 0,
  workaroundCostCents: 12_000,
  uncertainty: 0,
  opportunityCostCents: 0,
  rank: 1,
  startable: true,
  promote: true,
  ...over,
});

const review = (over: Record<string, unknown> = {}) => ({
  kind: CAPABILITY_EVENT_KINDS.reviewed,
  detail: {
    programId: 'fpg',
    mapVersion: 3,
    openNeedsBlocked: {},
    unsupplied: {},
    prepared: ['pay'],
    parallelWorkers: 2,
    compared: [compared('pay')],
    demotionReview: [],
    ...over,
  } as Record<string, unknown>,
});

const SOURCE = 'server/services/goals/capabilityPromotion.ts';

describe('probe r01.gov-22-1 is not the implementer\'s own exam', () => {
  it('the capability module is outside the protected verification paths', () => {
    const covered = PROTECTED_VERIFICATION_PATHS.some((pattern) =>
      pattern.endsWith('/**') ? SOURCE.startsWith(pattern.slice(0, -2)) : SOURCE === pattern,
    );
    expect(covered).toBe(false);
  });

  it('registers no probe: neither imports registerProbe nor calls it', () => {
    expect(readFileSync(SOURCE, 'utf8')).not.toMatch(/\bregisterProbe\b/);
  });

  it('exports the production reads the verification owner\'s probe calls, and the goals tick still loads the module', () => {
    expect(typeof checkCapabilityComparison).toBe('function');
    expect(typeof comparisonEvidenceOnProduction).toBe('function');
    expect(readFileSync('server/services/goals/tick.ts', 'utf8')).toMatch(/from '\.\/capabilityPromotion\.ts'/);
  });
});

describe('checkCapabilityComparison judges production records', () => {
  it('fails when no program is installed', () => {
    expect(checkCapabilityComparison({ program: null, events: [] }).ok).toBe(false);
  });

  it('fails when no requirement of the installed map supplies a capability', () => {
    const out = checkCapabilityComparison({ program: { id: 'fpg', map: { requirements: [unrelated], context: [] }, mapVersion: 3 }, events: [review()] });
    expect(out.ok).toBe(false);
    expect(out.detail).toMatch(/no requirement supplies/);
  });

  it('fails until the running Brain has recorded a comparison of the installed map', () => {
    expect(checkCapabilityComparison({ program: { id: 'fpg', map, mapVersion: 3 }, events: [] }).detail).toMatch(/no comparison is recorded/);
    expect(checkCapabilityComparison({ program: { id: 'fpg', map, mapVersion: 3 }, events: [review({ mapVersion: 2 })] }).ok).toBe(false);
    expect(checkCapabilityComparison({ program: { id: 'fpg', map, mapVersion: 3 }, events: [review({ programId: 'other' })] }).ok).toBe(false);
  });

  it('fails when a demotion removed the requirement or a promotion carries no evidence', () => {
    const program = { id: 'fpg', map, mapVersion: 3 };
    expect(checkCapabilityComparison({ program, events: [{ kind: CAPABILITY_EVENT_KINDS.demoted, detail: { programId: 'fpg', requirement: 'gone', requirementRetained: true } }, review()] }).ok).toBe(false);
    expect(checkCapabilityComparison({ program, events: [{ kind: CAPABILITY_EVENT_KINDS.promoted, detail: { programId: 'fpg', requirement: 'pay', evidence: [] } }, review()] }).ok).toBe(false);
  });

  it('fails when the newest comparison does not record what it compared', () => {
    const program = { id: 'fpg', map, mapVersion: 3 };
    expect(checkCapabilityComparison({ program, events: [review({ compared: undefined })] }).detail).toMatch(/no value\/urgency\/reuse\/cost comparison/);
    expect(checkCapabilityComparison({ program, events: [review({ compared: [{ requirement: 'pay', rank: 1 }] })] }).detail).toMatch(/does not record prepared/);
    const { reuse: _dropped, ...noReuse } = compared('pay');
    expect(checkCapabilityComparison({ program, events: [review({ compared: [noReuse] })] }).detail).toMatch(/does not record reuse/);
    const noWorkers = review();
    delete noWorkers.detail.parallelWorkers;
    expect(checkCapabilityComparison({ program, events: [noWorkers] }).detail).toMatch(/parallel workers/);
  });

  it('fails when a promoted requirement whose need vanished was not demoted, or was not re-examined', () => {
    const program = { id: 'fpg', map, mapVersion: 3 };
    const promoted = { kind: CAPABILITY_EVENT_KINDS.promoted, detail: { programId: 'fpg', requirement: 'pay', evidence: ['2 blocked transactions'] } };
    expect(checkCapabilityComparison({ program, events: [review({ demotionReview: undefined })] }).detail).toMatch(/no re-examination/);
    expect(checkCapabilityComparison({ program, events: [promoted, review({ demotionReview: [] })] }).detail).toMatch(/did not re-examine whether its need still exists/);
    expect(
      checkCapabilityComparison({ program, events: [promoted, review({ demotionReview: [{ requirement: 'pay', needStillExists: false, demoted: false }] })] }).detail,
    ).toMatch(/left it promoted instead of demoting it/);
    // Still needed, or demoted in that pass: both hold.
    expect(checkCapabilityComparison({ program, events: [promoted, review({ demotionReview: [{ requirement: 'pay', needStillExists: true, demoted: false }] })] }).ok).toBe(true);
    expect(checkCapabilityComparison({ program, events: [promoted, review({ demotionReview: [{ requirement: 'pay', needStillExists: false, demoted: true }] })] }).ok).toBe(true);
  });

  it('passes with a supplier, a current comparison and retained transitions', () => {
    const out = checkCapabilityComparison({
      program: { id: 'fpg', map, mapVersion: 3 },
      events: [
        { kind: CAPABILITY_EVENT_KINDS.promoted, detail: { programId: 'fpg', requirement: 'pay', evidence: ['2 blocked transactions'] } },
        { kind: CAPABILITY_EVENT_KINDS.demoted, detail: { programId: 'fpg', requirement: 'pay', requirementRetained: true } },
        review({ openNeedsBlocked: { TAKE_A_PAYMENT: 1 } }),
      ],
    });
    expect(out.ok).toBe(true);
    expect(out.detail).toMatch(/TAKE_A_PAYMENT/);
  });
});

describe('the pass records what it compared, on a change only', () => {
  function ports(needs: CashNeed[], promoted: Set<string> = new Set(), programMap: RequirementMap = map) {
    const recorded: { kind: string; detail: Record<string, unknown> }[] = [];
    const p: CapabilityPorts = {
      async programs() {
        return [{ id: 'fpg', map: programMap, mapVersion: 3, readings: [{ key: 'pay', status: 'MAPPED' }, { key: 'gov-22-1', status: 'MAPPED' }] as RequirementReading[], edgesOf: () => [] }];
      },
      async openNeeds() { return needs; },
      async opportunity() { return null; },
      async promotedHere() { return promoted; },
      async proposeMap() { return { version: 4 }; },
      async record(kind, detail) { recorded.push({ kind, detail }); },
      async parallelWorkers() { return null; },
      async latestReview() {
        const last = recorded.filter((r) => r.kind === CAPABILITY_EVENT_KINDS.reviewed).at(-1);
        return last ? String(last.detail.fingerprint) : null;
      },
    };
    return { p, recorded };
  }

  it('records a review on a pass that moves nothing, and nothing when it repeats', async () => {
    const unsupplied = { id: 'n', projectId: 'prj', opportunityId: null, requestKey: 'capability:prj:PUBLISH_A_LISTING', state: 'OPEN' } as unknown as CashNeed;
    const { p, recorded } = ports([unsupplied]);
    await reconcilePreparedCapabilities(p);
    await reconcilePreparedCapabilities(p);
    expect(recorded.map((r) => r.kind)).toEqual([CAPABILITY_EVENT_KINDS.reviewed]);
    expect(recorded[0]?.detail).toMatchObject({
      programId: 'fpg',
      mapVersion: 3,
      requirementsSupplying: 1,
      supply: { TAKE_A_PAYMENT: ['pay'] },
      unsupplied: { PUBLISH_A_LISTING: 1 },
      prepared: ['pay'],
      promoted: [],
      parallelWorkers: null,
      demotionReview: [],
    });
    // The comparison itself is on the record: every factor the scheduler weighed for each requirement it read.
    const weighed = (recorded[0]?.detail.compared as Record<string, unknown>[]).find((c) => c.requirement === 'pay');
    for (const field of ['prepared', 'prerequisitesMet', 'urgency', 'netValueCents', 'reuse', 'buildCostCents', 'workaroundCostCents', 'uncertainty', 'opportunityCostCents', 'rank', 'startable']) {
      expect(weighed).toHaveProperty(field);
    }
    expect(checkCapabilityComparison({ program: { id: 'fpg', map, mapVersion: 3 }, events: recorded }).ok).toBe(true);
  });

  it('uses one transition snapshot for the approved programs and still records each review', async () => {
    const { p, recorded } = ports([]);
    const [first] = await p.programs();
    const direct = vi.spyOn(p, 'promotedHere');
    const snapshot = vi.fn(async () => new Map([['fpg', new Set<string>()], ['second', new Set<string>()]]));
    await reconcilePreparedCapabilities({
      ...p,
      programs: async () => [first!, { ...first!, id: 'second' }],
      promotedByProgram: snapshot,
    });
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(snapshot).toHaveBeenCalledWith(['fpg', 'second']);
    expect(direct).not.toHaveBeenCalled();
    expect(recorded.map((r) => [r.kind, r.detail.programId])).toEqual([
      [CAPABILITY_EVENT_KINDS.reviewed, 'fpg'],
      [CAPABILITY_EVENT_KINDS.reviewed, 'second'],
    ]);
  });

  it('demotes a requirement it promoted once no need is blocked on it, and records the re-examination', async () => {
    const live: RequirementMap = { requirements: [requirement('pay', { paths: ['server/services/cash/providers/stripe.ts'] }), unrelated], context: [] };
    const { p, recorded } = ports([], new Set(['pay']), live);
    await reconcilePreparedCapabilities(p);
    expect(recorded.map((r) => r.kind)).toEqual([CAPABILITY_EVENT_KINDS.demoted, CAPABILITY_EVENT_KINDS.reviewed]);
    expect(recorded[0]?.detail).toMatchObject({ requirement: 'pay', requirementRetained: true });
    expect(recorded[1]?.detail.demotionReview).toEqual([{ requirement: 'pay', needStillExists: false, demoted: true }]);
    const events = [{ kind: CAPABILITY_EVENT_KINDS.promoted, detail: { programId: 'fpg', requirement: 'pay', evidence: ['2 blocked transactions'] } }, ...recorded];
    expect(checkCapabilityComparison({ program: { id: 'fpg', map: live, mapVersion: 3 }, events }).ok).toBe(true);
  });
});

describe('capability reconciliation reads open needs', () => {
  it('reads the same open rows in project order without a round trip for each project', async () => {
    const { project } = await freshProject();
    const technical = await createProject({ name: 'Technical project', purpose: 'TECHNICAL' });
    await createProject({ name: 'Project without needs' });
    const db = getDb();
    await db.run('UPDATE projects SET created_at = ? WHERE id = ?', ['2026-10-01T00:00:00.000Z', project.id]);
    await db.run('UPDATE projects SET created_at = ? WHERE id = ?', ['2026-10-02T00:00:00.000Z', technical.id]);
    const create = (projectId: string, requestKey: string) => createNeed({
      projectId,
      requestKey,
      blockedAction: 'Complete a measured transaction',
      whyItMatters: 'A real capability is missing',
      recommendedPath: 'Compare projects and capabilities',
      setupEffort: 'Review the existing source',
      nextStep: 'Identify the blocking requirement',
      completionCondition: 'The needed capability has been demonstrated',
    });
    const older = await create(project.id, 'capability:older');
    const newer = await create(project.id, 'capability:newer');
    const other = await create(technical.id, 'capability:technical');
    const closed = await create(technical.id, 'capability:closed');
    await db.run('UPDATE cash_needs SET created_at = ? WHERE id = ?', ['2026-10-03T00:00:00.000Z', older.id]);
    await db.run('UPDATE cash_needs SET created_at = ? WHERE id = ?', ['2026-10-04T00:00:00.000Z', newer.id]);
    await db.run('UPDATE cash_needs SET created_at = ? WHERE id = ?', ['2026-10-05T00:00:00.000Z', other.id]);
    await db.run("UPDATE cash_needs SET state = 'WITHDRAWN' WHERE id = ?", [closed.id]);

    const expected: CashNeed[] = [];
    for (const { id } of await listProjects()) expected.push(...await listNeeds({ projectId: id, states: ['OPEN'] }));
    expect(expected.map(({ id }) => id)).toEqual([newer.id, older.id, other.id]);

    const ports = await productionCapabilityPorts();
    const reads = vi.spyOn(db, 'all');
    try {
      expect(await ports.openNeeds()).toEqual(expected);
      expect(reads).toHaveBeenCalledTimes(1);
    } finally {
      reads.mockRestore();
    }
  });
});

describe('newest-event reads on the real store', () => {
  beforeEach(async () => {
    await freshProject();
  });

  it('a later demotion overrides the promotion it follows', async () => {
    await recordFactoryEvent({ kind: CAPABILITY_EVENT_KINDS.promoted, evidenceClass: 'MEASURED', detail: { programId: 'fpg', requirement: 'pay' } });
    await recordFactoryEvent({ kind: CAPABILITY_EVENT_KINDS.demoted, evidenceClass: 'MEASURED', detail: { programId: 'fpg', requirement: 'pay' } });
    await recordFactoryEvent({ kind: CAPABILITY_EVENT_KINDS.promoted, evidenceClass: 'MEASURED', detail: { programId: 'fpg', requirement: 'other' } });
    const ports = await productionCapabilityPorts();
    expect([...(await ports.promotedHere('fpg'))]).toEqual(['other']);
  });

  it('the newest review and the newest register outcome are the ones read', async () => {
    await recordFactoryEvent({ kind: CAPABILITY_EVENT_KINDS.reviewed, evidenceClass: 'MEASURED', detail: { programId: 'fpg', fingerprint: 'old' } });
    await recordFactoryEvent({ kind: CAPABILITY_EVENT_KINDS.reviewed, evidenceClass: 'MEASURED', detail: { programId: 'fpg', fingerprint: 'new' } });
    expect(await (await productionCapabilityPorts()).latestReview?.('fpg')).toBe('new');
    await recordFactoryEvent({ kind: REGISTER_EVENT_KINDS.behind, evidenceClass: 'MEASURED', detail: { fingerprint: 'first' } });
    await recordFactoryEvent({ kind: REGISTER_EVENT_KINDS.current, evidenceClass: 'MEASURED', detail: { fingerprint: 'second' } });
    expect((await (await productionRegisterPorts()).latest())?.detail.fingerprint).toBe('second');
  });
  it('shares one transition scan across programs while keeping review reads live', async () => {
    const db = getDb();
    const at = '2026-10-04T00:00:00.000Z';
    const add = (id: string, kind: string, detail: unknown) => db.run(
      'INSERT INTO factory_events (id, kind, detail, at) VALUES (?, ?, ?, ?)',
      [id, kind, JSON.stringify(detail), at],
    );
    await add('picked-old-review', CAPABILITY_EVENT_KINDS.reviewed, { programId: 'picked', fingerprint: 'old' });
    await add('picked-promoted', CAPABILITY_EVENT_KINDS.promoted, { programId: 'picked', requirement: 'remaining' });
    await add('picked-toggle', CAPABILITY_EVENT_KINDS.promoted, { programId: 'picked', requirement: 'toggled' });
    await add('picked-demoted', CAPABILITY_EVENT_KINDS.demoted, { programId: 'picked', requirement: 'toggled' });
    await add('picked-nonstring', CAPABILITY_EVENT_KINDS.promoted, { programId: 'picked', requirement: 3 });
    await add('picked-new-review', CAPABILITY_EVENT_KINDS.reviewed, { programId: 'picked', fingerprint: 'new', evidence: 'embedded\u0000terminator' });
    for (const kind of [CAPABILITY_EVENT_KINDS.promoted, CAPABILITY_EVENT_KINDS.reviewed]) {
      await db.run(
        `INSERT INTO factory_events (id, kind, detail, at)
         SELECT 'unrelated-' || ? || '-' || n, ?, ?, ? FROM (
           WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 5200)
           SELECT n FROM numbers
         ) fixture`,
        [kind, kind, JSON.stringify({ programId: 'other', requirement: 'remaining', fingerprint: 'unrelated' }), at],
      );
    }
    await db.run('INSERT INTO factory_events (id, kind, detail, at) VALUES (?, ?, ?, ?)',
      ['bad-detail', CAPABILITY_EVENT_KINDS.reviewed, '{broken', at]);

    const native = await productionCapabilityPorts();
    const reads = vi.spyOn(db, 'all');
    try {
      expect([...(await native.promotedHere('picked'))]).toEqual(['remaining']);
      expect([...(await native.promotedHere('other'))]).toEqual(['remaining']);
      const direct = reads.mock.calls.length;
      reads.mockClear();

      const batch = await native.promotedByProgram?.(['picked', 'other']);
      expect(batch).toEqual(new Map([['picked', new Set(['remaining'])], ['other', new Set(['remaining'])]]));
      const batched = reads.mock.calls.length;
      expect(direct).toBe(22);
      expect(batched).toBe(11);
      expect(await native.latestReview?.('picked')).toBe('new');
      expect(await native.latestReview?.('other')).toBe('unrelated');
      await add('picked-later-demotion', CAPABILITY_EVENT_KINDS.demoted, { programId: 'picked', requirement: 'remaining' });
      expect([...(await native.promotedHere('picked'))]).toEqual([]);
    } finally {
      reads.mockRestore();
    }

  });

});
