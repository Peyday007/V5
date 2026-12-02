/**
 * Research-system release 04, F-11: a finished research mission is useful when the rows show a supported decision
 * impact — an uncertainty it resolved, an opportunity or decision it changed, a bad decision it prevented, or an
 * unchanged decision it justified — never because it filed a document. A mission whose output is linked to nothing a
 * row can follow is UNMEASURED, not useful and not useless.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshProject, teardown, type TestProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { createRun } from '../server/repos/runs.ts';
import { createOrchestration } from '../server/repos/research.ts';
import { createCandidate } from '../server/repos/russellCandidates.ts';
import { readResearchBacklog } from '../server/services/research/backlog.ts';

let t: TestProject;
let n = 0;
const at = () => new Date().toISOString();

beforeEach(async () => {
  t = await freshProject();
});
afterEach(async () => {
  await teardown();
});

async function orchestration(): Promise<string> {
  const layerId = t.layers[0]!.id;
  const run = await createRun({ projectId: t.project.id, layerId, runType: 'FOUNDATION', status: 'PLANNED', provider: 'WORKER', prompt: 'p' });
  return (await createOrchestration({ projectId: t.project.id, layerId, runId: run.id, title: 'q', assignment: 'q', provider: 'WORKER', autoApprove: false })).id;
}

async function claim(orchestrationId: string): Promise<string> {
  const id = `clm_${++n}`;
  await getDb().run(
    `INSERT INTO research_claims
       (id, orchestration_id, fragment_id, pass_id, pass_key, claim, source_url, retrieved_at, confidence, contradiction_state,
        validation_state, sourced, derived, derived_from, accepted, content_hash, created_at)
     VALUES (?, ?, NULL, NULL, 'RESEARCH', 'Buyers pay $40 a month.', 'https://example.test/p', ?, 0.9, 'UNCHALLENGED', 'VALID', 1, 0, '[]', 1, ?, ?)`,
    [id, orchestrationId, at(), `h_${id}`, at()],
  );
  return id;
}

async function mission(opts: { orchestrationId: string | null; documentId: string | null }): Promise<string> {
  const idea = await createCandidate({ title: `idea ${++n}`, statement: 's', projectId: t.project.id });
  await getDb().run(
    `INSERT INTO russell_missions (id, project_id, candidate_id, objective, why_now, state, orchestration_id, document_id, idempotency_key, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, 'o', 'w', 'DONE', ?, ?, ?, ?, ?, ?)`,
    [`rms_${n}`, t.project.id, idea.id, opts.orchestrationId, opts.documentId, `k_${n}`, at(), at(), at()],
  );
  return idea.id;
}

async function decision(opportunityId: string, verdict: string, evidence: string[], decidedAt: string, current: number) {
  await getDb().run(
    `INSERT INTO cash_decisions (id, project_id, opportunity_id, goal_id, verdict, reason, detail, missing_facts, evidence_ids, reopen_condition, change_ref, is_current, decided_at)
     VALUES (?, ?, ?, 'wst_g', ?, 'R', 'd', '[]', ?, 'r', ?, ?, ?)`,
    [`cdc_${++n}`, t.project.id, opportunityId, verdict, JSON.stringify(evidence), `chg_${n}`, current, decidedAt],
  );
}

function totals(reading: Awaited<ReturnType<typeof readResearchBacklog>>) {
  const sum = { done: 0, useful: 0, unmeasured: 0, resolvedUncertainty: 0, changedOpportunity: 0, preventedBadDecision: 0, justifiedUnchanged: 0 };
  for (const c of reading.categories) {
    const f = c.finished7d;
    sum.done += f.done;
    sum.useful += f.useful;
    sum.unmeasured += f.unmeasured;
    sum.resolvedUncertainty += f.impact.resolvedUncertainty;
    sum.changedOpportunity += f.impact.changedOpportunity;
    sum.preventedBadDecision += f.impact.preventedBadDecision;
    sum.justifiedUnchanged += f.impact.justifiedUnchanged;
  }
  return sum;
}

describe('research usefulness is a supported decision impact (F-11)', () => {
  it('a filed document is not useful; a card fact, a resolved question and a cited rejection are; an unlinked mission is unmeasured', async () => {
    // A: filed a document, its accepted claim reached nothing.
    await claim(await orchestration().then(async (o) => (await mission({ orchestrationId: o, documentId: 'doc_a' }), o)));
    // B: its accepted claim is the evidence on a card field (an uncertainty resolved).
    const ob = await orchestration();
    await mission({ orchestrationId: ob, documentId: 'doc_b' });
    const cb = await claim(ob);
    await getDb().run(
      `INSERT INTO cash_card_facts (id, project_id, opportunity_id, field, kind, value, claim_id, decided_by, created_at, updated_at) VALUES ('ccf_b', ?, 'cop_b', 'price', 'EVIDENCE', '$40', ?, 'BRAIN', ?, ?)`,
      [t.project.id, cb, at(), at()],
    );
    // C: its claim is the evidence a REJECT cites (a bad decision prevented); the opening was HOLD before.
    const oc = await orchestration();
    await mission({ orchestrationId: oc, documentId: null });
    const cc = await claim(oc);
    await decision('cop_c', 'HOLD', [], '2026-11-01T00:00:00.000Z', 0);
    await decision('cop_c', 'REJECT', [cc], at(), 1);
    // D: filed a document and recorded no orchestration: nothing links its output to a decision.
    await mission({ orchestrationId: null, documentId: 'doc_d' });
    // E: filed nothing, and the question it was launched for is RESOLVED.
    const ie = await mission({ orchestrationId: await orchestration(), documentId: null });
    await getDb().run(
      `INSERT INTO cash_needs (id, project_id, opportunity_id, blocked_action, why_it_matters, recommended_path, setup_effort, next_step, state, created_at, updated_at, candidate_id, request_key)
       VALUES ('need_e', ?, NULL, 'x', 'x', 'x', 'x', 'x', 'RESOLVED', ?, ?, ?, 'causal-e')`,
      [t.project.id, at(), at(), ie],
    );
    // F: its claim keeps a PRIORITIZE that was PRIORITIZE before (a justified unchanged decision).
    const of = await orchestration();
    await mission({ orchestrationId: of, documentId: null });
    const cf = await claim(of);
    await decision('cop_f', 'PRIORITIZE', [], '2026-11-01T00:00:00.000Z', 0);
    await decision('cop_f', 'PRIORITIZE', [cf], at(), 1);

    const sum = totals(await readResearchBacklog());
    expect(sum.done).toBe(6);
    // Useful: B, C, E, F. A filed a document and is not useful; D cannot be judged.
    expect(sum.useful).toBe(4);
    expect(sum.unmeasured).toBe(1);
    expect(sum.resolvedUncertainty).toBe(2);
    expect(sum.preventedBadDecision).toBe(1);
    expect(sum.changedOpportunity).toBe(1);
    expect(sum.justifiedUnchanged).toBe(1);
    const reading = await readResearchBacklog();
    expect(reading.limits.join(' ')).not.toMatch(/Useful = a mission that finished DONE and filed a document/);
    expect(reading.limits.join(' ')).toMatch(/plan revision/i);
  });

  it('a first decision or a REJECT counts only when it cites the mission\'s own claim as its evidence', async () => {
    // G: an opening's first decision, a REJECT, cites another claim — not the mission's. Nothing counts for G.
    const og = await orchestration();
    await mission({ orchestrationId: og, documentId: 'doc_g' });
    await claim(og);
    const other = await claim(await orchestration());
    await decision('cop_g', 'REJECT', [other], at(), 1);
    // H: an opening's first decision (PRIORITIZE) cites the mission's claim: it changed the opportunity, prevented nothing.
    const oh = await orchestration();
    await mission({ orchestrationId: oh, documentId: null });
    const ch = await claim(oh);
    await decision('cop_h', 'PRIORITIZE', [ch], at(), 1);
    // I: a first REJECT citing the mission's claim: changed the opportunity and prevented a bad decision.
    const oi = await orchestration();
    await mission({ orchestrationId: oi, documentId: null });
    const ci = await claim(oi);
    await decision('cop_i', 'REJECT', [ci], at(), 1);

    const sum = totals(await readResearchBacklog());
    expect(sum.done).toBe(3);
    expect(sum.useful).toBe(2);
    expect(sum.changedOpportunity).toBe(2);
    expect(sum.preventedBadDecision).toBe(1);
    expect(sum.justifiedUnchanged).toBe(0);
  });

  it('reads the decisions that can cite the claims (made after them), however many older decisions exist', async () => {
    const oj = await orchestration();
    await mission({ orchestrationId: oj, documentId: null });
    // Older decisions citing something are outside the window a claim made now can be cited in.
    for (let i = 0; i < 30; i += 1) await decision(`cop_old_${i}`, 'HOLD', ['clm_unrelated'], '2026-01-01T00:00:00.000Z', 1);
    const cj = await claim(oj);
    await decision('cop_j', 'REJECT', [cj], new Date(Date.now() + 1000).toISOString(), 1);
    const sum = totals(await readResearchBacklog());
    expect(sum.preventedBadDecision).toBe(1);
  });
});
