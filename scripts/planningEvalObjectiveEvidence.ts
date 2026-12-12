import type { ObjectiveReadingRecord } from '../server/repos/objectiveReadings.ts';
import { workstreamEventsOfKind } from '../server/repos/register.ts';

const RECEIPT_LIMIT = 20;

/** The parser keeps aggregate counts only. Mixed or missing attempt records cannot isolate generation. */
export function objectiveGenerationLosses(calls: ObjectiveReadingRecord['calls']) {
  const { attempts, errors, refused, duplicate } = calls;
  if (!Array.isArray(attempts) || attempts.length === 0 || attempts.length !== calls.strategist ||
      !attempts.every((attempt) => attempt?.role === 'STRATEGIST' && attempt.outcome === 'ANSWERED') ||
      calls.critic !== 0 || calls.reviser !== 0 || !Array.isArray(errors) ||
      typeof refused !== 'number' || !Number.isSafeInteger(refused) ||
      typeof duplicate !== 'number' || !Number.isSafeInteger(duplicate) || duplicate < 0) return null;
  const rejectedEnvelopes = errors.filter((error) => error === 'STRATEGIST: answer refused (off-shape)').length;
  if (rejectedEnvelopes > attempts.length || rejectedEnvelopes > refused) return null;
  return { rejectedEnvelopes, rejectedCandidateRows: refused - rejectedEnvelopes, duplicateMechanisms: duplicate };
}

export async function objectiveEvidenceReceipt(reading: ObjectiveReadingRecord) {
  const events = await workstreamEventsOfKind(reading.goalId, 'OBJECTIVE_PLAN_READ', reading.createdAt, RECEIPT_LIMIT + 1);
  const completion = events.slice(0, RECEIPT_LIMIT).find((event) =>
    event.actorRef === 'BRAIN' && event.detail.readingId === reading.id);
  const turn = reading.decision.schedulerTurn;
  return {
    readingId: reading.id,
    schedulerTurn: turn === 'REGULAR' || turn === 'PREFERRED_REPAIR' ? turn : null,
    // For scheduler work this is the tick reference time, which precedes model admission and is not a queue duration.
    readingReferenceAt: reading.createdAt,
    completionEventId: completion?.id ?? null,
    completionRecordedAt: completion?.createdAt ?? null,
    receiptSampleTruncated: events.length > RECEIPT_LIMIT,
    originalProvenance: reading.decision.provenance ?? null,
    generationLosses: objectiveGenerationLosses(reading.calls),
  };
}

/** Counts of the recorded consequential defects, with no inferred quality score. */
export function objectiveDefectsBeforeAfter(previous: unknown, current: unknown): { before: number | null; after: number | null } {
  const count = (value: unknown): number | null => {
    if (!value || typeof value !== 'object' || !('found' in value) || !Array.isArray(value.found)) return null;
    return value.found.length;
  };
  return { before: count(previous), after: count(current) };
}
