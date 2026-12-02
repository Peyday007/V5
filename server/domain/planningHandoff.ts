/**
 * Planning's decision on each opening research handed over (research-system release 04, item 5: "Planning must record
 * adoption, rejection, deferral or a justified unchanged decision").
 *
 * Research's funnel records the openings it hands to planning in each `RESEARCH_FUNNEL_PASS` event (`ready`). Before
 * this, nothing on the planning side said what became of them, so no report could show research changing a decision.
 * This reads the existing records only — the current revision's strategy, chain and `excluded`, and Brain's planner's
 * own exclusions — and states one decision per handed-over opening:
 *
 *  - ADOPTED — the current revision builds on it.
 *  - REJECTED — the revision sets it aside (`excluded`) or Brain's planner rules it out, with that reason.
 *  - UNCHANGED_JUSTIFIED — the revision weighed it (its chain) and kept another strategy, with the strategy's reason
 *    and the links it judged missing on this opening.
 *  - DEFERRED — no revision has weighed it yet; the continuation queues its evaluation (EVALUATE_OPENING).
 *
 * Idempotent: a decision is recorded only when it differs from the last one recorded for that opening (a new decision,
 * or the same decision on a different revision). Pure.
 */
import type { ReadinessStage } from './openingReadiness.ts';

export const HANDOFF_DECISIONS = ['ADOPTED', 'REJECTED', 'DEFERRED', 'UNCHANGED_JUSTIFIED'] as const;
export type HandoffDecisionKind = (typeof HANDOFF_DECISIONS)[number];

export interface HandoffDecision {
  opportunityId: string;
  decision: HandoffDecisionKind;
  reason: string;
  /** The revision the decision was read from; null when there is none yet. */
  revisionId: string | null;
  /** When research handed it over (the first funnel pass that did). */
  handedAt: string;
  /**
   * The readiness stage research handed it over at (the latest pass's `handoff[].stage`, read by `readinessStage` over
   * its engine card — the same definition planning applies). Null when the pass recorded none (before F-05).
   */
  stage: ReadinessStage | null;
}

export interface HandoffFacts {
  /** Each handed-over opening, once, with the first pass that handed it over. */
  handed: ReadonlyArray<{ opportunityId: string; at: string; stage?: ReadinessStage | null }>;
  current: {
    revisionId: string;
    strategy: { title: string; opportunityIds: readonly string[]; why: string };
    chain?: ReadonlyArray<{ opportunityId: string; missing: readonly string[] }>;
    excluded?: ReadonlyArray<{ opportunityId: string; why: string }>;
  } | null;
  /** Brain's planner's own exclusions, by opening, with its reason. */
  ruledOut: ReadonlyMap<string, string>;
  /** Decisions already recorded, oldest first. */
  recorded: ReadonlyArray<Pick<HandoffDecision, 'opportunityId' | 'decision' | 'revisionId'> & { stage?: ReadinessStage | null }>;
}

/**
 * Each handed-over opening once, at the first pass that handed it over, with the stage the latest pass that handed it
 * over recorded for it (pure).
 */
export function handedOver(
  passes: ReadonlyArray<{ at: string; ready?: readonly string[] | null; handoff?: ReadonlyArray<{ opportunityId: string; stage?: string | null }> | null }>,
): { opportunityId: string; at: string; stage: ReadinessStage | null }[] {
  const first = new Map<string, string>();
  const stage = new Map<string, { at: string; stage: ReadinessStage | null }>();
  for (const p of passes) {
    for (const id of p.ready ?? []) {
      if (!first.has(id) || Date.parse(p.at) < Date.parse(first.get(id)!)) first.set(id, p.at);
      const s = (p.handoff ?? []).find((h) => h.opportunityId === id)?.stage;
      const known = s === 'SUPPORTED' || s === 'EXPLORATORY' ? s : null;
      const prior = stage.get(id);
      if (!prior || Date.parse(p.at) > Date.parse(prior.at)) stage.set(id, { at: p.at, stage: known });
    }
  }
  return [...first].map(([opportunityId, at]) => ({ opportunityId, at, stage: stage.get(opportunityId)?.stage ?? null }));
}

/** The decision each handed-over opening has now, from the current records. */
export function handoffDecisionOf(h: { opportunityId: string; at: string; stage?: ReadinessStage | null }, f: Pick<HandoffFacts, 'current' | 'ruledOut'>): HandoffDecision {
  const r = f.current;
  const id = h.opportunityId;
  const base = { opportunityId: id, handedAt: h.at, revisionId: r?.revisionId ?? null, stage: h.stage ?? null };
  if (r?.strategy.opportunityIds.includes(id)) return { ...base, decision: 'ADOPTED', reason: `revision ${r.revisionId} builds on it ("${r.strategy.title.slice(0, 160)}")` };
  const setAside = r?.excluded?.find((x) => x.opportunityId === id && x.why.trim());
  if (setAside) return { ...base, decision: 'REJECTED', reason: `revision ${r!.revisionId} sets it aside: ${setAside.why.slice(0, 300)}` };
  const ruled = f.ruledOut.get(id);
  if (ruled?.trim()) return { ...base, decision: 'REJECTED', reason: `Brain's planner rules it out: ${ruled.slice(0, 300)}` };
  const weighed = r?.chain?.find((c) => c.opportunityId === id);
  if (r && weighed) {
    const missing = weighed.missing.length ? `it lacks ${weighed.missing.join(', ')}` : 'its chain is complete';
    return { ...base, decision: 'UNCHANGED_JUSTIFIED', reason: `weighed in revision ${r.revisionId} (${missing}) and the strategy "${r.strategy.title.slice(0, 120)}" kept: ${r.strategy.why.slice(0, 240)}` };
  }
  return { ...base, decision: 'DEFERRED', reason: r ? `revision ${r.revisionId} has not weighed it; its evaluation is queued` : 'no plan revision exists yet; its evaluation waits for the first' };
}

/** The decisions to record now: each handed-over opening whose decision differs from the last one recorded for it. */
export function handoffDecisions(f: HandoffFacts): HandoffDecision[] {
  const last = new Map<string, Pick<HandoffDecision, 'decision' | 'revisionId'> & { stage?: ReadinessStage | null }>();
  for (const d of f.recorded) last.set(d.opportunityId, d);
  const out: HandoffDecision[] = [];
  for (const h of f.handed) {
    const d = handoffDecisionOf(h, f);
    const prior = last.get(h.opportunityId);
    // A decision on an opening handed over at another stage (EXPLORATORY → SUPPORTED) is a new decision; a record made
    // before stages were carried (no stage) is not re-recorded for that alone.
    const sameStage = prior?.stage === undefined || prior.stage === null || d.stage === null || prior.stage === d.stage;
    if (prior && prior.decision === d.decision && (prior.revisionId ?? null) === d.revisionId && sameStage) continue;
    out.push(d);
  }
  return out;
}
