import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { insertObjectiveReading } from '../server/repos/objectiveReadings.ts';
import { createProject } from '../server/repos/projects.ts';
import { createWorkstream } from '../server/repos/register.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { newId } from '../server/repos/util.ts';
import { freshProject, testDatabaseKind } from './helpers.ts';

it.skipIf(testDatabaseKind !== 'sqlite')('reports bounded stored grounding outcomes in the existing objective-only read', async () => {
  await freshProject();
  const producerCodeRevision = 'a'.repeat(40);
  const servingRevision = 'b'.repeat(40);
  const cases = {
    rejected: { provenance: { codeRevision: producerCodeRevision }, schedulerTurn: 'REGULAR', closedCaseGrounding: {
      outcome: 'REVIEW_NOT_ACCEPTED', round: 6, elapsedMs: 3200, revisionMs: 1200, critiqueMs: 1700,
      review: { verdict: 'INCOMPLETE', detail: 'unpublished-review-text', outputQuotes: ['unpublished-quote'] },
      rejectedDraft: { totalFindings: 11, totalRefuted: 0, findings: ['unpublished-finding'], refuted: [] },
    } },
    retry: { provenance: { codeRevision: 'invalid-revision' }, closedCaseGroundingRetry: {
      outcome: 'INPUT_OR_DRAFT_MISMATCH', round: 2, elapsedMs: 0, predecessor: 'unpublished-predecessor',
      pending: { revised: 'unpublished-pending-draft' },
    } },
    legacy: {},
  };
  for (const [kase, decision] of Object.entries(cases)) {
    const project = await createProject({ name: `Planning evaluation grounding ${kase}` });
    const goal = await createWorkstream({ projectId: project.id, title: 'Restore the exhibit',
      intent: 'Restore the exhibit before the museum opens.', purpose: 'CAPABILITY', createdByUserId: null });
    await insertObjectiveReading({ goalId: goal.id, readingKey: 'fixture', inputsDigest: 'fixture', verdict: 'NEEDS_EVIDENCE',
      chosenStrategy: 'S1', interpretation: {}, strategies: [], critique: [], decision, calls: {}, error: null,
      createdAt: new Date().toISOString() });
  }

  const file = (await getDb().all<{ file: string }>('PRAGMA database_list')).find((one) => one.file)!.file;
  const output = execFileSync(process.execPath,
    ['--import', 'tsx', 'scripts/planningEval.ts', 'read', '--run', 'grounding', '--objective-only'],
    { env: { ...process.env, BRAIN_DATABASE_PROVIDER: 'sqlite', BRAIN_DB_PATH: file, BRAIN_REVISION: servingRevision },
      encoding: 'utf8', timeout: 15_000 });
  const result = (kase: string) => {
    const prefix = `EVAL_OBJECTIVE ${kase} `;
    return JSON.parse(output.split('\n').find((line) => line.startsWith(prefix))!.slice(prefix.length));
  };
  expect(result('rejected').closedCaseGrounding).toEqual({
    outcome: 'REVIEW_NOT_ACCEPTED', round: 6, elapsedMs: 3200, revisionMs: 1200, critiqueMs: 1700,
    reviewVerdict: 'INCOMPLETE', rejectedDraft: { totalFindings: 11, totalRefuted: 0 },
  });
  expect(result('retry').closedCaseGroundingRetry).toEqual({ outcome: 'INPUT_OR_DRAFT_MISMATCH', round: 2, elapsedMs: 0 });
  expect(result('legacy')).not.toHaveProperty('closedCaseGrounding');
  expect(result('legacy')).not.toHaveProperty('closedCaseGroundingRetry');
  expect(output).not.toContain('unpublished-');
  expect(output).toContain(`SERVING_REVISION ${servingRevision}`);
  expect(result('rejected').producerCodeRevision).toBe(producerCodeRevision);
  expect(result('retry').producerCodeRevision).toBeNull();
  expect(result('legacy').producerCodeRevision).toBeNull();
});

it.skipIf(testDatabaseKind !== 'sqlite')('shows typed rejected-draft findings only for an explicitly selected objective case', async () => {
  await freshProject();
  const project = await createProject({ name: 'Planning evaluation bounded rejected' });
  const goal = await createWorkstream({ projectId: project.id, title: 'Restore the exhibit',
    intent: 'Restore the exhibit.', purpose: 'CAPABILITY', createdByUserId: null });
  await insertObjectiveReading({ goalId: goal.id, readingKey: 'fixture', inputsDigest: 'fixture', verdict: 'NEEDS_EVIDENCE',
    chosenStrategy: 'S1', interpretation: {}, strategies: [], critique: [], calls: {}, error: null, createdAt: new Date().toISOString(),
    decision: { closedCaseGrounding: { strategy: 'S1', outcome: 'REVIEW_NOT_ACCEPTED', rejectedDraft: { totalFindings: 3, findings: [
      { strategy: 'S1', kind: 'CONSTRAINT_CONFLICT', severity: 'MAJOR', by: 'MODEL', unknown: true, detail: 'unpublished-finding' },
      { strategy: 'S2', kind: 'INFEASIBLE_TIMING', severity: 'CRITICAL', by: 'CODE' },
      { strategy: 'S1', kind: 'unpublished-kind', severity: 'MAJOR', by: 'MODEL' },
    ] } } } });
  const file = (await getDb().all<{ file: string }>('PRAGMA database_list')).find((one) => one.file)!.file;
  const read = (...flags: string[]) => execFileSync(process.execPath,
    ['--import', 'tsx', 'scripts/planningEval.ts', 'read', '--run', 'bounded', '--objective-only', ...flags],
    { env: { ...process.env, BRAIN_DATABASE_PROVIDER: 'sqlite', BRAIN_DB_PATH: file }, encoding: 'utf8', timeout: 15_000 });
  expect(read()).not.toContain('EVAL_REJECTED_COMPLETION');
  const exact = read('--case', 'rejected');
  const marker = 'EVAL_REJECTED_COMPLETION rejected ';
  expect(JSON.parse(exact.split('\n').find((line) => line.startsWith(marker))!.slice(marker.length))).toEqual({
    strategy: 'S1', findings: [{ kind: 'CONSTRAINT_CONFLICT', severity: 'MAJOR', by: 'MODEL', unknown: true }],
  });
  expect(exact).not.toContain('unpublished-');
});

it.skipIf(testDatabaseKind !== 'sqlite')('reads just one native workstream and its stored unanswered needs without advancing it', async () => {
  const { project } = await freshProject();
  const create = (title: string) => createWorkstream({
    projectId: project.id, title, intent: title, purpose: 'CAPABILITY', createdByUserId: null,
  });
  const wanted = await create('Verify demand for the current workshop.');
  const unrelated = await create('Different workstream in the same project.');
  const at = new Date().toISOString();
  const privateText = 'fixture-owner-private-9cbfe6e';
  const providerError = 'fixture-provider-secret-1deca84';
  const store = (goalId: string, text: string) => insertObjectiveReading({
    goalId, readingKey: privateText, inputsDigest: privateText, verdict: 'NEEDS_EVIDENCE', chosenStrategy: null,
    interpretation: { objective: text }, strategies: [], critique: [{ round: 1, findings: [
      { kind: 'UNSUPPORTED_ASSUMPTION', severity: 'CRITICAL', by: 'MODEL', detail: text },
      { kind: privateText, severity: privateText, by: privateText, detail: providerError },
    ] }],
    decision: { questions: [text], reasons: [privateText], research: { asked: 1, refused: [providerError] },
      provenance: { codeRevision: 'a'.repeat(40), unsafe: privateText }, schedulerTurn: privateText },
    calls: { attempts: [{ error: providerError }] }, error: providerError, createdAt: at,
  });
  const { reading } = await store(wanted.id, privateText);
  await store(unrelated.id, 'other-goal-marker');
  const candidate = await createCandidate({ projectId: project.id, title: privateText, statement: providerError });
  await getDb().run("UPDATE russell_candidates SET state = 'PARKED', reason = ?, judgment = ? WHERE id = ?", [
    providerError, JSON.stringify({ blockedBy: privateText }), candidate.id,
  ]);
  const addNeed = async (goalId: string, state: string, candidateId: string | null = null) => {
    const id = newId('cnd');
    await getDb().run(
      `INSERT INTO cash_needs
         (id, project_id, blocked_action, why_it_matters, recommended_path, setup_effort, next_step, state, created_at, updated_at, candidate_id)
       VALUES (?, ?, ?, 'fixture', ?, 'fixture', 'fixture', ?, ?, ?, ?)`,
      [id, project.id, `Every answer in causal graph goal:${goalId}:objective that rests on a fixture`, privateText, state, at, at, candidateId],
    );
    return id;
  };
  const openNeed = await addNeed(wanted.id, 'OPEN', candidate.id);
  const answeredNeed = await addNeed(wanted.id, 'RESOLVED');
  const otherNeed = await addNeed(unrelated.id, 'OPEN');
  const snapshot = () => Promise.all([
    getDb().all('SELECT * FROM workstreams ORDER BY id'),
    getDb().all('SELECT * FROM goal_objective_readings ORDER BY id'),
    getDb().all('SELECT * FROM cash_needs ORDER BY id'),
    getDb().all('SELECT * FROM russell_candidates ORDER BY id'),
    getDb().all('SELECT * FROM work_items ORDER BY id'),
    getDb().all('SELECT * FROM workstream_events ORDER BY id'),
  ]);
  const before = await snapshot();
  const file = (await getDb().all<{ file: string }>('PRAGMA database_list')).find((one) => one.file)!.file;
  const output = execFileSync(process.execPath,
    ['--import', 'tsx', 'scripts/planningEval.ts', 'read', '--goal', wanted.id],
    { env: { ...process.env, BRAIN_DATABASE_PROVIDER: 'sqlite', BRAIN_DB_PATH: file }, encoding: 'utf8', timeout: 15_000 });
  for (const omitted of [privateText, providerError, otherNeed, answeredNeed, 'other-goal-marker', 'EVAL_OBJECTIVE_ORDER']) {
    expect(output).not.toContain(omitted);
  }
  const prefix = `EVAL_STORED_OBJECTIVE ${wanted.id} `;
  const result = JSON.parse(output.split('\n').find((line) => line.startsWith(prefix))!.slice(prefix.length));
  expect(result).toMatchObject({
    goal: wanted.id, project: project.id,
    reading: {
      id: reading.id, verdict: 'NEEDS_EVIDENCE', createdAt: at,
      questionCount: 1, schedulerTurn: null, hasError: true, codeRevision: 'a'.repeat(40),
      critique: [{ round: 1, findings: [
        { kind: 'UNSUPPORTED_ASSUMPTION', severity: 'CRITICAL', by: 'MODEL', count: 1 },
        { kind: 'OTHER', severity: null, by: null, count: 1 },
      ] }],
      research: { asked: 1, refusedCount: 1 },
    },
    openNeeds: [{ id: openNeed, candidateId: candidate.id, candidateState: 'PARKED', disposition: 'AUTHORITY_OR_PREREQUISITE' }],
    moreOpenNeeds: false,
  });
  expect(await snapshot()).toEqual(before);
});
