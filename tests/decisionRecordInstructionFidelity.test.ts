/**
 * Instruction fidelity at the decision/finalization transition (§128,
 * INT-INSTRUCTION-FIDELITY). A plan decision Brain recorded under a missing or
 * stale owner instruction — or whose recorded authority verdict refused it —
 * must never reach downstream as IN_FORCE.
 *
 * Before the fix, `deriveDecisionStates` re-judged every record against today's
 * policy by timestamp alone and ignored what the immutable record said at write
 * time. A record written POLICY_UNKNOWN or SUPERSEDED_BY_POLICY (authority
 * verdict UNKNOWN/STALE: refused) became IN_FORCE as soon as an owner policy
 * whose recorded time preceded the reading appeared — a backdated or
 * same-instant owner event — and a record produced under one owner decision was
 * read as in force under a different decision it never saw.
 */
import { describe, expect, it } from 'vitest';
import { governingFrom, policyVersions } from '../server/services/goals/ownerPolicy.ts';
import { buildDecisionRecord, deriveDecisionStates, type DecisionRecord, type PlanReadingRow } from '../server/services/goals/decisionRecord.ts';

const reading = (over: Partial<PlanReadingRow> = {}): PlanReadingRow => ({
  id: 'gpr_1',
  workstream_id: 'wst_g',
  digest: 'd',
  scenario_model_id: null,
  scenario_run_id: null,
  verdict: 'CANDIDATE',
  chosen_strategy: 'S1',
  strategies: JSON.stringify([{ key: 'S1', label: 'Sell the audit', verdict: 'CANDIDATE', opportunityIds: [], links: [], constraintsFailed: [], chainComplete: true }]),
  next_test: null,
  forecast: null,
  created_at: '2026-11-05T00:00:00.000Z',
  ...over,
});

const policy = (...events: Array<[id: string, createdAt: string]>) =>
  governingFrom(
    'wst_g',
    policyVersions(
      'wst_g',
      events.map(([id, createdAt]) => ({ id, workstreamId: 'wst_g', kind: 'GOAL_TERMS_SET', summary: '', detail: {}, actorRef: 'person:usr_owner', createdAt })),
    ),
  );

const facts = { opportunities: [], cashNeeds: [] };
const one = (record: DecisionRecord) => [{ eventId: `wse_gdr_${record.readingId}`, record }];
const inForce = (record: DecisionRecord, now: ReturnType<typeof policy>) => deriveDecisionStates(one(record), now).filter((s) => s.current === 'IN_FORCE');

describe('a decision made under a missing or stale owner instruction never reaches downstream in force', () => {
  it('a record written with no owner policy (POLICY_UNKNOWN) is not made IN_FORCE by a policy that appears later', () => {
    const record = buildDecisionRecord({ reading: reading(), facts, policy: policy(), pursued: [] });
    expect(record.status).toBe('POLICY_UNKNOWN');
    expect(record.authority.verdict).toBe('UNKNOWN');
    // An owner decision whose recorded time precedes the reading (backdated, imported or same-instant).
    const later = policy(['wse_p1', '2026-11-01T00:00:00.000Z']);
    const states = deriveDecisionStates(one(record), later);
    expect(states[0]!.current).not.toBe('IN_FORCE');
    expect(states[0]!.recordedStatus).toBe('POLICY_UNKNOWN');
  });

  it('a record written STALE (refused by its authority verdict) is never IN_FORCE, whatever the policy now reads', () => {
    const record = buildDecisionRecord({ reading: reading(), facts, policy: policy(['wse_p1', '2026-11-01T00:00:00.000Z'], ['wse_p2', '2026-11-06T00:00:00.000Z']), pursued: [] });
    expect(record.status).toBe('SUPERSEDED_BY_POLICY');
    expect(record.authority.verdict).toBe('STALE');
    // Read back against a policy history in which the newer decision is not visible.
    expect(inForce(record, policy(['wse_p1', '2026-11-01T00:00:00.000Z']))).toEqual([]);
  });

  it('a record produced under one owner decision is not in force under a different decision it never saw', () => {
    const record = buildDecisionRecord({ reading: reading(), facts, policy: policy(['wse_p1', '2026-11-01T00:00:00.000Z']), pursued: [] });
    expect(record.status).toBe('IN_FORCE');
    // A second owner decision stamped at the same instant becomes the governing version.
    const now = policy(['wse_p1', '2026-11-01T00:00:00.000Z'], ['wse_p2', '2026-11-01T00:00:00.000Z']);
    const states = deriveDecisionStates(one(record), now);
    expect(states[0]!.current).toBe('SUPERSEDED_BY_POLICY');
  });

  it('a refusal on the record cannot be read downstream as a decision, even if the status field claims IN_FORCE', () => {
    const record = buildDecisionRecord({ reading: reading(), facts, policy: policy(), pursued: [] });
    const tampered: DecisionRecord = { ...record, status: 'IN_FORCE' };
    expect(inForce(tampered, policy(['wse_p1', '2026-11-01T00:00:00.000Z']))).toEqual([]);
  });

  it('a record written in force under the governing decision stays in force (no gate lowered, none invented)', () => {
    const p1 = policy(['wse_p1', '2026-11-01T00:00:00.000Z']);
    const record = buildDecisionRecord({ reading: reading(), facts, policy: p1, pursued: [] });
    expect(inForce(record, p1).map((s) => s.record.readingId)).toEqual(['gpr_1']);
    // A newer owner decision still supersedes it, as before.
    expect(inForce(record, policy(['wse_p1', '2026-11-01T00:00:00.000Z'], ['wse_p2', '2026-11-06T00:00:00.000Z']))).toEqual([]);
  });
});
