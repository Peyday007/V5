/**
 * What reading the goals costs, and what it must not grow with.
 *
 * `GET /api/goals` and `GET /api/goals/:id` derive every goal in the Brain, and
 * a Cash Mode goal links hundreds of openings, missions, ideas and packets.
 * Each mission, idea and packet link used to cost its own statements — about
 * 10,000 a briefing on a production-shaped Brain (12 goals, four linking 500
 * openings and 300 of each) — and against the hosted database every statement
 * is a round trip. The hosted verification waited 240 s for the briefing and
 * gave up, on four of five deploys (2026-11-29).
 *
 * So the kinds a goal links by the hundred are read one statement per kind.
 * The first test proves the batched reads say exactly what the per-link reads
 * say; the second that the statement count no longer follows the link count.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createUser } from '../server/repos/identity.ts';
import { createWorkstream, linkWorkstream, listAllLiveLinks } from '../server/repos/register.ts';
import {
  askHuman,
  getMission,
  getMissions,
  latestMissionForCandidate,
  latestMissionsForCandidates,
  launchMission,
  openRequestFor,
  openRequestsFor,
  transitionMission,
} from '../server/repos/russellMissions.ts';
import { createCandidate, getCandidate, getCandidates, recordJudgment } from '../server/repos/russellCandidates.ts';
import { createOrchestration, getOrchestration, getOrchestrations, updateOrchestration } from '../server/repos/research.ts';
import { createRun } from '../server/repos/runs.ts';
import { readLink, readLinks } from '../server/services/register/resolve.ts';
import { assembleGoals } from '../server/services/goals/model.ts';
import { goalBriefing } from '../server/services/goals/briefing.ts';
import { CANDIDATE_PRIORITIES, type Layer } from '../server/domain/types.ts';

const PRIORITY = CANDIDATE_PRIORITIES[0];

let projectId = '';
let layer: Layer;
let ownerId = '';

beforeEach(async () => {
  const made = await freshProject();
  projectId = made.project.id;
  layer = made.layers[0]!;
  ownerId = (
    await createUser({
      email: `reads-${Math.random().toString(36).slice(2, 10)}@example.test`,
      displayName: 'The owner',
      password: 'correct horse battery staple',
    })
  ).id;
});

async function statementsDuring<T>(work: () => Promise<T>): Promise<{ value: T; statements: number; ms: number }> {
  const db = getDb() as unknown as Record<'all' | 'get' | 'run', (...args: unknown[]) => unknown>;
  const originals = { all: db.all, get: db.get, run: db.run };
  let statements = 0;
  for (const method of ['all', 'get', 'run'] as const) {
    const original = originals[method];
    db[method] = (...args: unknown[]) => {
      statements += 1;
      return original.apply(db, args);
    };
  }
  const started = performance.now();
  try {
    const value = await work();
    return { value, statements, ms: performance.now() - started };
  } finally {
    Object.assign(db, originals);
  }
}

let serial = 0;
async function mission(candidateId: string | null = null, attempt = 1) {
  serial += 1;
  return (
    await launchMission({
      projectId,
      visibility: 'SHARED',
      objective: `Answer question ${serial}.`,
      whyNow: 'A goal pursues it.',
      idempotencyKey: `reads-${serial}`,
      candidateId,
      attempt,
    })
  ).mission;
}

async function packet() {
  const run = await createRun({ projectId, layerId: layer.id, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'a question' });
  return createOrchestration({ projectId, layerId: layer.id, runId: run.id, title: 'a question', assignment: 'where to look', provider: 'WORKER', autoApprove: false });
}

async function ask(missionId: string, key: string) {
  await askHuman({
    projectId,
    missionId,
    authorityNeeded: `Decide ${key}.`,
    whyNotRussell: 'Only a person can.',
    choices: [{ key: 'yes', label: 'Yes', consequence: 'It goes ahead.' }],
    resumeKey: key,
  });
}

describe('reading the goals', () => {
  it('says through the batched reads exactly what the per-link reads say', async () => {
    const goal = await createWorkstream({ projectId, title: 'Mixed', intent: 'x', purpose: 'REVENUE_DIRECT', createdByUserId: ownerId });
    const link = (kind: 'MISSION' | 'CANDIDATE' | 'PACKET' | 'OPPORTUNITY', ref: string, relation: 'PURSUES' | 'SOURCE' = 'PURSUES') =>
      linkWorkstream({ workstreamId: goal.id, kind, ref, relation, recordedBy: 'BRAIN' });

    // Missions in different states, one waiting on a person with an open request.
    const running = await mission();
    const parked = await mission();
    await transitionMission({ missionId: parked.id, from: 'PLANNED', to: 'NEEDS_HUMAN', waitingOn: 'a decision' });
    await ask(parked.id, 'parked-1');
    const done = await mission();
    await transitionMission({ missionId: done.id, from: 'PLANNED', to: 'DONE' });
    for (const one of [running, parked, done]) await link('MISSION', one.id);
    await link('MISSION', 'rms_gone');

    // Ideas: one with two attempts (the later one waiting on a person), one parked
    // after a round without a report, one parked for a reason, one never launched.
    const retried = await createCandidate({ title: 'retried', statement: 'an idea tried twice', projectId });
    await mission(retried.id, 1);
    const second = await mission(retried.id, 2);
    await ask(second.id, 'retried-2');
    const quiet = await createCandidate({ title: 'quiet', statement: 'an idea researched without a report', projectId });
    await recordJudgment({ candidateId: quiet.id, state: 'PARKED', priority: PRIORITY, reason: 'a round ended without a report', judgment: { researchedWithoutReport: true } });
    const stopped = await createCandidate({ title: 'stopped', statement: 'an idea parked for a reason', projectId });
    await recordJudgment({ candidateId: stopped.id, state: 'PARKED', priority: PRIORITY, reason: 'nobody can buy this yet' });
    const fresh = await createCandidate({ title: 'fresh', statement: 'an idea nothing launched', projectId });
    for (const one of [retried, quiet, stopped, fresh]) await link('CANDIDATE', one.id);
    await link('CANDIDATE', 'rcn_gone');
    await link('CANDIDATE', fresh.id, 'SOURCE');

    // Packets: queued, complete, failed, and one that is gone.
    const queued = await packet();
    const complete = await packet();
    await updateOrchestration(complete.id, { status: 'COMPLETE', completedAt: new Date().toISOString() });
    const failed = await packet();
    await updateOrchestration(failed.id, { status: 'FAILED', failureReason: 'the sources were unreachable' });
    for (const one of [queued, complete, failed]) await link('PACKET', one.id);
    await link('PACKET', 'orc_gone');
    await link('OPPORTUNITY', 'opp_free');

    const links = await listAllLiveLinks([goal.id]);
    const one: Awaited<ReturnType<typeof readLink>>[] = [];
    for (const each of links) one.push(await readLink(each));
    expect(await readLinks(links)).toEqual(one);

    // Each batched repository read answers what its single read answers.
    const missionIds = [running.id, parked.id, done.id, second.id, 'rms_gone'];
    const missions = await getMissions(missionIds);
    for (const id of missionIds) expect(missions.get(id) ?? null).toEqual(await getMission(id));
    const candidateIds = [retried.id, quiet.id, stopped.id, fresh.id, 'rcn_gone'];
    const candidates = await getCandidates(candidateIds);
    for (const id of candidateIds) expect(candidates.get(id) ?? null).toEqual(await getCandidate(id));
    const latest = await latestMissionsForCandidates(candidateIds);
    for (const id of candidateIds) expect(latest.get(id) ?? null).toEqual(await latestMissionForCandidate(id));
    expect(latest.get(retried.id)?.id).toBe(second.id);
    const requests = await openRequestsFor(missionIds);
    for (const id of missionIds) expect(requests.get(id) ?? null).toEqual(await openRequestFor(id));
    const packetIds = [queued.id, complete.id, failed.id, 'orc_gone'];
    const packets = await getOrchestrations(packetIds);
    for (const id of packetIds) expect(packets.get(id) ?? null).toEqual(await getOrchestration(id));

    // The goal view carries those readings and the decisions behind them, in link order.
    const view = (await assembleGoals({ projectIds: [projectId] })).goals.find((each) => each.id === goal.id)!;
    expect([...view.linked, ...view.sources].map((each) => each.linkId).sort()).toEqual(one.map((each) => each.linkId).sort());
    for (const reading of view.linked) expect(reading).toEqual(one.find((each) => each.linkId === reading.linkId));
    expect(view.decisions.map((each) => each.question)).toEqual(['Decide parked-1.', 'Decide retried-2.']);
  });

  it('costs statements per goal, not per link, on a production-shaped Brain', async () => {
    async function goalLinking(title: string, count: number, openings: number) {
      const goal = await createWorkstream({ projectId, title, intent: 'x', purpose: 'REVENUE_DIRECT', createdByUserId: ownerId });
      for (let i = 0; i < openings; i += 1) {
        await linkWorkstream({ workstreamId: goal.id, kind: 'OPPORTUNITY', ref: `opp_${title}_${i}`, relation: 'PURSUES', recordedBy: 'BRAIN' });
      }
      for (let i = 0; i < count; i += 1) {
        const idea = await createCandidate({ title: `${title} idea ${i}`, statement: `${title} idea ${i}`, projectId });
        await mission(idea.id);
        await linkWorkstream({ workstreamId: goal.id, kind: 'CANDIDATE', ref: idea.id, relation: 'PURSUES', recordedBy: 'BRAIN' });
        await linkWorkstream({ workstreamId: goal.id, kind: 'MISSION', ref: (await mission()).id, relation: 'PURSUES', recordedBy: 'BRAIN' });
        await linkWorkstream({ workstreamId: goal.id, kind: 'PACKET', ref: (await packet()).id, relation: 'PURSUES', recordedBy: 'BRAIN' });
      }
    }

    // Twelve goals; measured once small, then with four of them grown to
    // production's shape: 500 openings and 300 missions, ideas and packets each.
    for (let g = 0; g < 12; g += 1) await goalLinking(`g${g}`, 5, 5);
    const small = await statementsDuring(() => goalBriefing([projectId]));

    await getDb().run('BEGIN');
    for (let g = 0; g < 4; g += 1) await goalLinking(`big${g}`, 300, 500);
    await getDb().run('COMMIT');
    const large = await statementsDuring(() => goalBriefing([projectId]));
    const one = await statementsDuring(() =>
      assembleGoals({ projectIds: [projectId], includeArchived: true, onlyArchivedGoal: 'wst_none' }),
    );

    expect(large.value.goals).toHaveLength(16);
    expect(large.value.goals.filter((each) => each.linked.length === 1400)).toHaveLength(4);
    // Per link, this was ~10,000 statements; per kind, a few per goal, plus one
    // more per 200 ids a kind holds.
    expect(large.statements).toBeLessThan(small.statements + 4 * 20);
    expect(one.statements).toBeLessThan(400);
    // Generous: the per-link read was seconds on a local database and minutes hosted.
    expect(large.ms).toBeLessThan(15_000);
  }, 120_000);
});
