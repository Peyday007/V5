import { expect, it } from 'vitest';
import { objectiveDefectsBeforeAfter, objectiveEvidenceReceipt, objectiveGenerationLosses } from '../scripts/planningEvalObjectiveEvidence.ts';
import { insertObjectiveReading } from '../server/repos/objectiveReadings.ts';
import { createWorkstream, recordWorkstreamEvent } from '../server/repos/register.ts';
import { freshProject } from './helpers.ts';

it('reports only the persisted completion event for the exact reading and separates the scheduler clock', async () => {
  const { project } = await freshProject();
  const workstream = await createWorkstream({
    projectId: project.id, title: 'Fixture', intent: 'Measure the exact reading.', purpose: 'CAPABILITY', createdByUserId: null,
  });
  const at = '2026-12-09T10:00:00.000Z';
  const ended = '2026-12-09T10:00:10.000Z';
  const provenance = { governingIntent: null, codeRevision: 'a'.repeat(40) };
  const { reading } = await insertObjectiveReading({
    goalId: workstream.id, readingKey: 'fixture', inputsDigest: 'fixture', verdict: 'PLAN_READY',
    chosenStrategy: 'strategy', interpretation: {}, strategies: [], critique: [], calls: {}, error: null, createdAt: at,
    decision: { schedulerTurn: 'PREFERRED_REPAIR', provenance },
  });
  const event = { workstreamId: workstream.id, kind: 'OBJECTIVE_PLAN_READ', summary: 'fixture', actorRef: 'BRAIN', at: ended };
  await recordWorkstreamEvent({ ...event, detail: { readingId: 'other' } });
  await recordWorkstreamEvent({ ...event, actorRef: 'person:fixture', detail: { readingId: reading.id } });
  expect(await objectiveEvidenceReceipt(reading)).toMatchObject({
    readingId: reading.id, schedulerTurn: 'PREFERRED_REPAIR', readingReferenceAt: at,
    completionEventId: null, completionRecordedAt: null, originalProvenance: provenance,
  });
  const completion = await recordWorkstreamEvent({ ...event, detail: { readingId: reading.id } });
  expect(await objectiveEvidenceReceipt(reading)).toMatchObject({
    completionEventId: completion.id, completionRecordedAt: ended, receiptSampleTruncated: false,
  });
});

it('keeps unobserved defect counts distinct from a completed round with no remaining reported defects', () => {
  expect(objectiveDefectsBeforeAfter(undefined, { found: [{}] })).toEqual({ before: null, after: 1 });
  expect(objectiveDefectsBeforeAfter({ found: [{}] }, { found: [] })).toEqual({ before: 1, after: 0 });
  expect(objectiveDefectsBeforeAfter({ found: [] }, {})).toEqual({ before: 0, after: null });
});

it('recovers only isolated aggregate strategist losses from fully answered attempts', () => {
  const answered = { role: 'STRATEGIST', outcome: 'ANSWERED' };
  const calls = {
    attempts: [answered, answered], strategist: 2, critic: 0, reviser: 0,
    errors: ['STRATEGIST: answer refused (off-shape)'], refused: 3, duplicate: 1,
  };
  expect(objectiveGenerationLosses(calls)).toEqual({ rejectedEnvelopes: 1, rejectedCandidateRows: 2, duplicateMechanisms: 1 });
  expect(objectiveGenerationLosses({ ...calls, refused: 0 })).toBeNull();
  expect(objectiveGenerationLosses({ ...calls, critic: 1 })).toBeNull();
  expect(objectiveGenerationLosses({ ...calls, attempts: [...calls.attempts.slice(0, 1), { ...answered, outcome: 'REFUSED' }] })).toBeNull();
});
