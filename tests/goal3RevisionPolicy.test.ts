import { describe, expect, it, vi } from 'vitest';
import { digestOf } from '../server/domain/sessionPlanning.ts';
import { OUTREACH_EVIDENCE_POLICY } from '../server/services/goals/evidenceAuthority.ts';
import { revisionEvidenceFingerprint } from '../server/services/planning/revisionModel.ts';

// The existing fingerprint reader is exercised with a controlled empty repository.
// This is a diagnostic of stale-forecast detection, not evidence of a live plan.
vi.mock('../server/repos/cashCardFacts.ts', () => ({ cardFactsForProject: async () => [] }));
vi.mock('../server/repos/research.ts', () => ({ claimSources: async () => new Map() }));
vi.mock('../server/db/database.ts', () => ({ getDb: () => { throw Error('no claims to query'); } }));

describe('outreach denominator policy changes the existing revision evidence identity', () => {
  it('invalidates a legacy fingerprint even if the underlying card facts have not changed', async () => {
    const historicalBasis = { facts: [], sources: [], validity: [], claims: [] };
    const old = digestOf(historicalBasis);
    const revised = await revisionEvidenceFingerprint('fixture-project');
    expect(revised).not.toEqual(old);
    expect(revised).not.toEqual(digestOf({ outreachPolicy: 'unique-mature-buyer-required-v1', ...historicalBasis }));
    expect(revised).not.toEqual(digestOf({ outreachPolicy: 'unique-mature-buyer-required-v2-fallback', ...historicalBasis }));
    expect(revised).toEqual(digestOf({ outreachPolicy: OUTREACH_EVIDENCE_POLICY, ...historicalBasis }));
    expect(await revisionEvidenceFingerprint('fixture-project')).toBe(revised);
  });
});
