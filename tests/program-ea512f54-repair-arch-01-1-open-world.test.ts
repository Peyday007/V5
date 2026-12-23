/**
 * ARCH-01 repair: the probe failed on a pool checkout timeout, not on a missing
 * arrangement. `openWorld` solved every matching business again for every role
 * on every flow, in one synchronous call that could outlast the pool's checkout
 * timeout. These hold the repair: one solve per business, the same reading as
 * before, one read at a time, and other work let in between subjects — and
 * inside one: a subject's reading runs in slices, and its cost grows with the
 * subject rather than with its flows times its segments.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const probe = vi.hoisted(() => ({ solved: [] as unknown[], immediates: [] as number[], immediateRuns: 0, positionKeys: 0 }));

vi.mock('../server/services/industry/construction/economics.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../server/services/industry/construction/economics.ts')>();
  return {
    ...real,
    solveEconomics: (...args: Parameters<typeof real.solveEconomics>) => {
      probe.solved.push(args[0]);
      probe.immediates.push(probe.immediateRuns);
      return real.solveEconomics(...args);
    },
  };
});

vi.mock('../server/services/industry/construction/businesses.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../server/services/industry/construction/businesses.ts')>();
  return {
    ...real,
    positionKey: (...args: Parameters<typeof real.positionKey>) => {
      probe.positionKeys += 1;
      return real.positionKey(...args);
    },
  };
});

import { freshProject, teardown } from './helpers.ts';
import type { Fact, IndustryEvidence } from '../server/domain/construction.ts';
import type { IndustryNode } from '../server/domain/types.ts';
import { getDb } from '../server/db/database.ts';
import { createNode, listNodes } from '../server/repos/industry.ts';
import { constructBusinesses, positionKey, type Business } from '../server/services/industry/construction/businesses.ts';
import { solveEconomics, type BusinessEconomics } from '../server/services/industry/construction/economics.ts';
import { lastMileDelivery } from '../server/services/industry/construction/references.ts';
import { commercialRoles } from '../server/services/industry/construction/roles.ts';
import { viabilityRank } from '../server/services/industry/construction/strategy.ts';
import { assembleEvidence, evidenceFromMap } from '../server/services/industry/construction/service.ts';
import { adaptationToRecorded, inSlices, openWorld, openWorldHoldsOnRows, openWorldLensSeedsFor, represented, type HeldRecords } from '../server/services/industry/construction/openWorld.ts';

beforeEach(() => {
  probe.solved.length = 0;
  probe.immediates.length = 0;
  probe.immediateRuns = 0;
  probe.positionKeys = 0;
});
afterEach(() => vi.restoreAllMocks());
afterAll(teardown);

/** The selection as it was before the repair: every matching business solved again for each role. */
function reference(evidence: IndustryEvidence, held: HeldRecords) {
  const businesses = constructBusinesses(evidence);
  const representedRoles: string[] = [];
  const arrangements: { flowKey: string; roleId: string; business: string; viability: string; rank: number; contribution: number | null; days: number | null; capital: number | null; workers: number | null; unpriced: string[] }[] = [];
  for (const set of commercialRoles(evidence)) {
    for (const role of set.roles) {
      if (represented(role, held)) {
        representedRoles.push(role.key);
        continue;
      }
      if (role.occupiable.answer === 'NO') continue;
      const keys = new Set(role.positions.map((p) => positionKey(p.position)));
      let best: { b: Business; econ: BusinessEconomics } | null = null;
      for (const b of businesses) {
        if (b.excluded || !keys.has(positionKey(b.position))) continue;
        if (set.segmentId !== null && b.segment.actorId !== set.segmentId) continue;
        const econ = solveEconomics(b, evidence, { accounts: 3 });
        const r = best ? viabilityRank(econ) - viabilityRank(best.econ) : -1;
        if (!best || r < 0 || (r === 0 && (econ.mid?.contribution ?? -Infinity) > (best.econ.mid?.contribution ?? -Infinity))) best = { b, econ };
      }
      if (!best) continue;
      const mid = best.econ.mid;
      arrangements.push({
        flowKey: set.flowKey, roleId: role.roleId, business: best.b.key, viability: best.econ.viability, rank: viabilityRank(best.econ),
        contribution: mid?.contribution ?? null, days: mid?.firstCashDays ?? null, capital: mid?.workingCapital ?? null, workers: mid?.workers ?? null, unpriced: best.econ.unpriced,
      });
    }
  }
  arrangements.sort((a, b) => a.rank - b.rank || (b.contribution ?? -Infinity) - (a.contribution ?? -Infinity) || a.roleId.localeCompare(b.roleId));
  return { representedRoles, arrangements };
}

function read(evidence: IndustryEvidence, held: HeldRecords) {
  const r = openWorld(evidence, held);
  return {
    representedRoles: r.representedRoles,
    arrangements: r.arrangements.map((a) => ({
      flowKey: a.flowKey, roleId: a.roleId, business: a.business.key, viability: a.viability, rank: a.rank,
      contribution: a.midContribution, days: a.midFirstCashDays, capital: a.midWorkingCapital, workers: a.midWorkers, unpriced: a.unpriced,
    })),
  };
}

/** Three mapped subjects, each with buyers, a supplier and two transactions. */
async function mapThreeSubjects(projectId: string): Promise<void> {
  for (const name of ['commercial cleaning', 'freight brokerage', 'dental staffing']) {
    const root = await createNode({ projectId, parentId: null, kind: 'SECTOR', name, origin: 'SEED' });
    const buyer = await createNode({ projectId, parentId: root.node.id, kind: 'BUYER_TYPE', name: `${name} buyers`, origin: 'SEED' });
    await createNode({ projectId, parentId: root.node.id, kind: 'FULFILMENT_SOURCE', name: `${name} operators`, origin: 'SEED' });
    for (const kind of ['monthly', 'one-off']) {
      await createNode({ projectId, parentId: buyer.node.id, kind: 'TRANSACTION_TYPE', name: `${kind} ${name} contract`, description: 'paid per job', origin: 'SEED' });
    }
  }
}

/** Another caller's queued callbacks: each one that gets to run is counted. */
function queueOtherWork(): () => void {
  let live = true;
  const next = () => {
    if (!live) return;
    probe.immediateRuns += 1;
    setImmediate(next);
  };
  setImmediate(next);
  return () => { live = false; };
}

describe('one solve per business', () => {
  it('solves no business twice in one reading, though several roles and flows match it', () => {
    const e = lastMileDelivery();
    const reading = openWorld(e, { texts: [] });
    const solves = probe.solved.length;
    expect(solves).toBeGreaterThan(0);
    expect(new Set(probe.solved).size).toBe(solves);
    expect(solves).toBeLessThanOrEqual(constructBusinesses(e).length);
    // The evidence does make roles share businesses: re-solving per role costs more.
    probe.solved.length = 0;
    reference(e, { texts: [] });
    expect(probe.solved.length).toBeGreaterThan(solves);
    expect(reading.arrangements.length).toBeGreaterThan(0);
  });

  it('reads exactly what per-role solving read, priced, part-priced and with roles held', () => {
    const e = lastMileDelivery();
    expect(e.flows.length).toBeGreaterThan(1);
    expect(e.segments.length).toBeGreaterThan(1);
    const first = e.segments[0]!.actorId;
    // A price recorded for one segment only: some businesses are priced and others are not.
    const partPriced = { ...e, facts: e.facts.filter((f) => f.key !== 'price_per_unit').concat(e.facts.filter((f) => f.key === 'price_per_unit').slice(0, 1).map((f) => ({ ...f, segment: first }))) };
    for (const evidence of [e, partPriced]) {
      for (const held of [{ texts: [] }, { texts: ['freight broker network'] }]) {
        expect(read(evidence, held)).toEqual(reference(evidence, held));
      }
    }
    expect(read(e, { texts: [] }).arrangements.some((a) => a.contribution !== null)).toBe(true);
    const mixed = new Set(read(partPriced, { texts: [] }).arrangements.map((a) => a.contribution === null));
    expect(mixed.size).toBe(2);
  });
});

describe('the callers share the process and the pool', () => {
  it('the probe reader has one read in flight at a time, lets other work run between subjects, and hides no database error', async () => {
    const { project } = await freshProject();
    await mapThreeSubjects(project.id);
    const db = getDb();
    const all = db.all.bind(db);
    let inFlight = 0;
    let most = 0;
    let reads = 0;
    const spy = vi.spyOn(db, 'all').mockImplementation((async (...args: Parameters<typeof db.all>) => {
      inFlight += 1;
      reads += 1;
      most = Math.max(most, inFlight);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        return await all(...args);
      } finally {
        inFlight -= 1;
      }
    }) as typeof db.all);

    const stop = queueOtherWork();
    const answer = await openWorldHoldsOnRows();
    stop();
    expect(reads).toBeGreaterThanOrEqual(5);
    expect(most).toBe(1);
    expect(answer.ok).toBe(false);
    expect(answer.detail).toMatch(/no cash, demand, price, capacity or financing fact is recorded/);
    // Three subjects solved, with the other caller's work let in between them.
    expect(new Set(probe.immediates).size).toBeGreaterThanOrEqual(3);

    spy.mockRejectedValueOnce(new Error('The database pool had no free connection within 10000ms'));
    await expect(openWorldHoldsOnRows()).rejects.toThrow(/no free connection/);
  });

  it('goal discovery\'s lens seeds let other work run between subjects', async () => {
    const { project } = await freshProject();
    await mapThreeSubjects(project.id);
    const nodes = await listNodes(project.id);
    const stop = queueOtherWork();
    const seeds = await openWorldLensSeedsFor({ nodes, constraints: [], opportunities: [] });
    stop();
    expect(new Set(seeds.map((one) => one.subject)).size).toBe(3);
    expect(new Set(probe.immediates).size).toBeGreaterThanOrEqual(3);
  });
});

/** One mapped subject with `buyers` buyers, each paying its own supplier in two transactions. */
function largeSubject(buyers: number): ReturnType<typeof evidenceFromMap> {
  const nodes: IndustryNode[] = [];
  const add = (id: string, parentId: string | null, kind: IndustryNode['kind'], name: string, more: Partial<IndustryNode> = {}) =>
    nodes.push({ id, parentId, kind, name, description: name, retiredAt: null, sourceClaimId: null, payer: null, supplier: null, ...more } as IndustryNode);
  add('root', null, 'SECTOR', 'logistics');
  for (let i = 0; i < buyers; i++) {
    add(`b${i}`, 'root', 'BUYER_TYPE', `purchaser ${i}.`);
    add(`s${i}`, 'root', 'FULFILMENT_SOURCE', `source ${i}.`);
    for (const kind of ['monthly', 'one-off']) add(`t${i}${kind}`, `b${i}`, 'TRANSACTION_TYPE', `${kind} deal ${i}`, { payer: `purchaser ${i}.`, supplier: `source ${i}.` });
  }
  return evidenceFromMap(nodes, []);
}

const subject = (map: ReturnType<typeof evidenceFromMap>, recorded: Fact[] = []) => ({ text: 'logistics', industry: 'logistics', geography: null, map, recorded });
const quoted: Fact = { key: 'price_per_unit', segment: null, low: 40, high: 55, status: 'OBSERVED', measures: 'a quote', source: { title: 'buyer quote', url: null, kind: 'OUTCOME' } };

/** A clock on which every step takes longer than a slice, so what can yield does — whatever machine runs this. */
function everyStepIsSlow(): void {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 1_000));
}

/** The most solves done without other queued work getting a turn. */
function longestHold(): number {
  const runs = new Map<number, number>();
  for (const at of probe.immediates) runs.set(at, (runs.get(at) ?? 0) + 1);
  return Math.max(0, ...runs.values());
}

describe('one large subject does not hold the process', () => {
  it('looks a role\'s businesses up: twice the subject costs about twice, not four times', () => {
    const cost = (buyers: number) => {
      const evidence = assembleEvidence(subject(largeSubject(buyers)));
      probe.positionKeys = 0;
      openWorld(evidence, { texts: [] });
      return probe.positionKeys;
    };
    const small = cost(8);
    expect(small).toBeGreaterThan(0);
    expect(cost(16) / small).toBeLessThan(2.5);
  });

  it('reads the same in slices as whole, and lets other work in throughout', async () => {
    const evidence = assembleEvidence(subject(largeSubject(6)));
    const whole = openWorld(evidence, { texts: ['source 1. broker'] });
    expect(whole.arrangements.length).toBeGreaterThan(0);
    expect(read(evidence, { texts: ['source 1. broker'] })).toEqual(reference(evidence, { texts: ['source 1. broker'] }));

    probe.solved.length = 0;
    probe.immediates.length = 0;
    everyStepIsSlow();
    const stop = queueOtherWork();
    const sliced = await inSlices.openWorld(evidence, { texts: ['source 1. broker'] });
    stop();
    expect(sliced).toEqual(whole);
    expect(probe.solved.length).toBeGreaterThan(20);
    expect(longestHold()).toBe(1);
  });

  it('both readings of a subject with recorded facts are sliced, and say what the whole comparison says', async () => {
    const { geography: _none, ...input } = subject(largeSubject(4), [quoted]);
    const whole = adaptationToRecorded(input, assembleEvidence, { texts: [] });
    expect(whole.changed).toBe(true);
    const solves = probe.solved.length;

    probe.immediates.length = 0;
    everyStepIsSlow();
    const stop = queueOtherWork();
    const sliced = await inSlices.adaptationToRecorded(input, assembleEvidence, { texts: [] });
    stop();
    expect(sliced).toEqual(whole);
    expect(probe.immediates.length).toBe(solves);
    expect(longestHold()).toBe(1);
  });

  it('the probe reader and goal discovery read a subject in slices', async () => {
    const { project } = await freshProject();
    await mapThreeSubjects(project.id);
    const nodes = await listNodes(project.id);
    everyStepIsSlow();
    const stop = queueOtherWork();
    await openWorldHoldsOnRows();
    expect(probe.immediates.length).toBeGreaterThan(3);
    expect(longestHold()).toBe(1);

    probe.immediates.length = 0;
    await openWorldLensSeedsFor({ nodes, constraints: [], opportunities: [] });
    stop();
    expect(probe.immediates.length).toBeGreaterThan(3);
    expect(longestHold()).toBe(1);
  });
});
