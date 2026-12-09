import { expect, it } from 'vitest';
import { objectiveDefectsBeforeAfter, objectiveEvidenceReceipt } from '../scripts/planningEvalObjectiveEvidence.ts';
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
