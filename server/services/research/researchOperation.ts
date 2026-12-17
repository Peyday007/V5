/**
 * The research operation (research-system assignment §6, §10, §12–§14): continuous research allocation over every
 * live goal's discoveries, and the glass-ball research report — both read from the rows Brain already keeps.
 *
 * Nothing here is a second scheduler, queue, evidence store or reporting system:
 *
 *   * **Continuous research.** `runResearchFunnel` is a Russell pass (at most hourly per goal, read from its own
 *     `RESEARCH_FUNNEL_PASS` events like the discovery pass). It reads a goal's openings (`cash_opportunities`), the
 *     screen's current decisions (`cash_decisions`), the open research questions (`cash_needs`) and the plan's latest
 *     allocation (`goal_plan_readings`), runs the pure funnel (`domain/researchFunnel.ts`) and records the pass:
 *     what is advanced and why (decision value per minute), what is deferred with its reopen condition, what is
 *     rejected, what is ready for planning, and which rejected/deferred openings were sampled for a missed-opportunity
 *     audit. The audit and the reopening go through the existing reconsideration owner (`requestReconsideration`,
 *     idempotent by change ref), so the opening is re-examined by the same machinery that decided it.
 *   * **On-demand research** is the planning path's (`brain_planning_research`, `sendPortfolioNeeds` incl. the
 *     allocation remainder): the same `cash_needs`, the same evidence, the same records.
 *   * **The report** (`researchReport`) feeds those same rows to `domain/researchMeter.ts`.
 */
import { getDb, type SqlParam } from '../../db/database.ts';
import { recordWorkstreamEvent, workstreamEventsOfKind } from '../../repos/register.ts';
import { auditSample, reconsiderDeferred, runFunnel, type FunnelCandidate, type FunnelPass, type FunnelQuestion, type ScreeningOutcome } from '../../domain/researchFunnel.ts';
import { researchMeter, type ClaimRow, type DecisionRow, type FragmentRow, type FunnelPassRecord, type NeedRow, type OpportunityRow, type PlanReadingRecord } from '../../domain/researchMeter.ts';
import { marketCodeIn } from '../../domain/commercialKnowledge.ts';

export const FUNNEL_EVENT = 'RESEARCH_FUNNEL_PASS';
/** A pass the instruction referee held before dispatch (the reason is in its detail). */
export const FUNNEL_HELD_EVENT = 'RESEARCH_FUNNEL_HELD';
/** A goal's research resumed under a corrected objective; the superseded pass is history. */
export const FUNNEL_CORRECTED_EVENT = 'RESEARCH_FUNNEL_CORRECTED';
export const FUNNEL_EVERY_MS = 60 * 60_000;
/**
 * An unchanged referee hold (same code, same governing intent digest, same goal words) is not re-asked more often than
 * this: re-asking produces the same verdict and a fresh detection each time — activity without outcome
 * (M-NO-OUTCOME-PROGRESS). A changed goal word or intent digest is judged at once; this bounds only the unchanged case,
 * so a corrected referee is still consulted within a day.
 */
export const FUNNEL_HELD_RECHECK_MS = 24 * 60 * 60_000;
/** How often the Russell pass looks for due goals at all: the per-goal reads are not repeated every 30-second tick. */
export const FUNNEL_TICK_EVERY_MS = 5 * 60_000;
/** Audits per pass: a few re-examinations through the reconsideration owner, never a re-screen of everything. */
export const MAX_AUDITS_PER_PASS = 5;
let lastTickAt = 0;
const SINCE_EVER = '1970-01-01T00:00:00.000Z';
/** States a discovery is still being worked in. */
const LIVE = ['DISCOVERED', 'EVIDENCE_CARD', 'READY'];
/** Reached planning (READY: payer, offer, delivery and exposure credible) or went further into execution. */
const READY = new Set(['READY', 'EXECUTING', 'DELIVERING', 'COLLECTED']);
const ENDED = new Set(['ARCHIVED', 'DECLINED']);

const n = (x: unknown) => Number(x ?? 0) || 0;
const json = <T>(x: unknown, fallback: T): T => {
  if (x === null || x === undefined) return fallback;
  if (typeof x !== 'string') return x as T;
  try {
    return JSON.parse(x) as T;
  } catch {
    return fallback;
  }
};

async function goalProject(goalId: string): Promise<string | null> {
  const row = await getDb().get<{ target_project_id: string | null }>('SELECT target_project_id FROM workstreams WHERE id = ?', [goalId]);
  return row?.target_project_id ?? null;
}

type OpeningRow = OpportunityRow & {
  payer: string | null;
  priceCents: number | null;
  expiresAt: string | null;
  /** What a goal's terms are checked against: who performs it, what it needs, the most money out before any comes back. */
  offerScope: string | null;
  fulfillmentOwner: string | null;
  deliveryMethod: string | null;
  economicsNote: string | null;
  paymentTerms: string | null;
  peakFundingCents: number | null;
  /** The currency its price and costs are stated in: what the unit-economics reading reads figures in. */
  currency: string | null;
};

async function opportunitiesOf(projectId: string): Promise<OpeningRow[]> {
  const rows = await getDb().all<Record<string, unknown>>(
    `SELECT id, title, state, mechanism, industry, source, source_claim_id, duplicate_of_id, created_at, payer, price_cents, expires_at,
            offer_scope, fulfillment_owner, delivery_method, economics_note, payment_terms, peak_funding_cents, currency
       FROM cash_opportunities WHERE project_id = ? ORDER BY created_at DESC LIMIT 2000`,
    [projectId],
  );
  const text = (x: unknown) => (x as string | null | undefined) ?? null;
  return rows.map((r) => ({
    id: String(r['id']),
    title: String(r['title'] ?? ''),
    state: String(r['state']),
    mechanism: (r['mechanism'] as string | null) ?? null,
    industry: (r['industry'] as string | null) ?? null,
    source: (r['source'] as string | null) ?? null,
    sourceClaimId: (r['source_claim_id'] as string | null) ?? null,
    duplicateOfId: (r['duplicate_of_id'] as string | null) ?? null,
    createdAt: String(r['created_at']),
    payer: (r['payer'] as string | null) ?? null,
    priceCents: r['price_cents'] === null || r['price_cents'] === undefined ? null : n(r['price_cents']),
    expiresAt: (r['expires_at'] as string | null) ?? null,
    offerScope: text(r['offer_scope']),
    fulfillmentOwner: text(r['fulfillment_owner']),
    deliveryMethod: text(r['delivery_method']),
    economicsNote: text(r['economics_note']),
    paymentTerms: text(r['payment_terms']),
    peakFundingCents: r['peak_funding_cents'] === null || r['peak_funding_cents'] === undefined ? null : n(r['peak_funding_cents']),
    currency: text(r['currency']),
  }));
}

/**
 * The screen's current decisions. A decision is per (opening, goal) (`cash_decisions.goal_id`): with `goalId` only that
 * goal's are read, so one goal's verdict never decides another goal's selection (audit F-03).
 */
async function decisionsOf(projectId: string, goalId?: string): Promise<Array<DecisionRow & { goalId: string | null }>> {
  const rows = await getDb().all<Record<string, unknown>>(
    `SELECT id, opportunity_id, goal_id, verdict, reason, detail, reopen_condition, decided_at FROM cash_decisions WHERE project_id = ? AND is_current = 1${goalId ? ' AND goal_id = ?' : ''} ORDER BY decided_at DESC LIMIT 4000`,
    goalId ? [projectId, goalId] : [projectId],
  );
  return rows.map((r) => ({ id: String(r['id']), opportunityId: String(r['opportunity_id']), goalId: (r['goal_id'] as string | null) ?? null, verdict: String(r['verdict']), reason: String(r['reason']), detail: (r['detail'] as string | null) ?? null, reopenCondition: (r['reopen_condition'] as string | null) ?? null, decidedAt: String(r['decided_at']) }));
}

async function needsOf(projectId: string): Promise<Array<NeedRow & { occurrence: number; candidateId: string | null; blockerKey: string | null }>> {
  const rows = await getDb().all<Record<string, unknown>>(
    `SELECT id, opportunity_id, request_key, state, blocked_action, created_at, resolved_at, occurrence, candidate_id, blocker_key FROM cash_needs WHERE project_id = ? ORDER BY created_at DESC LIMIT 4000`,
    [projectId],
  );
  return rows.map((r) => ({ id: String(r['id']), opportunityId: (r['opportunity_id'] as string | null) ?? null, requestKey: (r['request_key'] as string | null) ?? null, state: String(r['state']), blockedAction: String(r['blocked_action'] ?? ''), createdAt: String(r['created_at']), resolvedAt: (r['resolved_at'] as string | null) ?? null, occurrence: n(r['occurrence']) || 1, candidateId: (r['candidate_id'] as string | null) ?? null, blockerKey: (r['blocker_key'] as string | null) ?? null }));
}

async function readingsOf(goalId: string): Promise<PlanReadingRecord[]> {
  const rows = await getDb().all<{ id: string; created_at: string; verdict: string; forecast: unknown }>(
    `SELECT id, created_at, verdict, forecast FROM goal_plan_readings WHERE workstream_id = ? ORDER BY created_at DESC LIMIT 30`,
    [goalId],
  );
  return rows.map((r) => {
    const f = json<Record<string, unknown>>(r.forecast, {});
    const allocation = (f['allocation'] as Record<string, unknown> | null | undefined) ?? null;
    const acceptance = (f['acceptance'] as { candidate?: { opportunityIds?: string[] } } | undefined) ?? undefined;
    const chosen = acceptance?.candidate?.opportunityIds ?? ((allocation?.['levels'] as Array<{ id: string }> | undefined) ?? []).map((l) => l.id);
    return { id: r.id, at: r.created_at, verdict: r.verdict, allocation, chosen };
  });
}

/** Measured research minutes per question: completed research work items, last 30 days. */
async function researchQuestionMinutes(now: Date): Promise<{ median: number | null; workers: number }> {
  const from = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const week = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const rows = await getDb().all<{ leased_at: string | null; completed_at: string | null; worker_id: string | null }>(
    `SELECT leased_at, completed_at, worker_id FROM work_items WHERE work_type = 'RESEARCH_FRAGMENT' AND state = 'SUCCEEDED' AND completed_at >= ? AND leased_at IS NOT NULL ORDER BY completed_at DESC LIMIT 1000`,
    [from],
  );
  const mins = rows.map((r) => (Date.parse(r.completed_at!) - Date.parse(r.leased_at!)) / 60_000).filter((x) => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  const median = mins.length >= 3 ? mins[Math.floor(mins.length / 2)]! : null;
  return { median, workers: new Set(rows.filter((r) => (r.completed_at ?? '') >= week && r.worker_id).map((r) => r.worker_id)).size };
}

/** What a need's question resolves: value fields (price, payer, demand, volume) or fit (access, eligibility, capital). */
function resolvesOf(need: NeedRow): FunnelQuestion['resolves'] {
  const t = `${need.requestKey ?? ''} ${need.blockedAction}`.toLowerCase();
  if (/price|payer|demand|volume|scaling|remainder|buyer/.test(t)) return 'VALUE';
  if (/access|eligib|capital|licen|fulfil|deliver|capabilit/.test(t)) return 'FIT';
  return 'BOTH';
}

/** The allocation's per-opening value bounds from the latest plan reading, in minor units. */
function boundsFromReading(reading: PlanReadingRecord | null): Map<string, { low: number; high: number }> {
  const out = new Map<string, { low: number; high: number }>();
  const levels = (reading?.allocation?.['levels'] as Array<{ id: string; value: { low: number; high: number } }> | undefined) ?? [];
  for (const l of levels) out.set(l.id, { low: Math.round(l.value.low * 100), high: Math.round(l.value.high * 100) });
  return out;
}

/**
 * The goal's own terms as research selection applies them (audit F-03). Read through the existing readers: the goal
 * contract (`currentContract`, the session's interpretation of the owner's words, stand-ins already nulled) when one
 * exists, else the stored record (`storedTerms`: the target reader, `goalExclusions`, `readOwnerPhysicalWork`). A
 * dimension neither states is null / UNSTATED and constrains nothing; no other goal's numbers are ever read.
 */
export interface SelectionTerms {
  targetCents: number | null;
  windowDays: number | null;
  totalSpendCapCents: number | null;
  preProofSpendCapCents: number | null;
  ownerPhysicalWork: 'FORBIDDEN' | 'ALLOWED' | 'UNSTATED';
  /** The goal's own words offer the requester's labour (`goalOwnerLabour`), which lifts the physical-work refusal for it. */
  labourOffered: boolean;
  exclusions: string[];
  /** Which reader answered: the contract, the stored record, both, or none. */
  source: 'CONTRACT' | 'GOAL_RECORD' | 'CONTRACT+GOAL_RECORD' | 'NONE';
  /**
   * Readers that failed, each with its error (audit F-03). Empty when every reader answered — including when a reader
   * answered "this goal states no such term". Non-empty means the terms are NOT known, which is not the same as the goal
   * stating none: a pass is held rather than run unconstrained on terms that could not be read.
   */
  unreadable: string[];
}

export async function goalSelectionTerms(goalId: string, now: Date = new Date()): Promise<SelectionTerms> {
  const { storedTerms, currentContract } = await import('../planning/sessionPlanning.ts');
  const { getWorkstream } = await import('../../repos/register.ts');
  const { goalOwnerLabour } = await import('../../domain/operatingModel.ts');
  const unreadable: string[] = [];
  // A reader that throws could not read the terms; a reader that answers null states none. The two are kept apart.
  const failed = (reader: string) => (error: unknown) => {
    unreadable.push(`${reader}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    return null;
  };
  const [stored, contract, goal] = await Promise.all([storedTerms(goalId, now).catch(failed('stored goal terms')), currentContract(goalId).catch(failed('goal contract')), getWorkstream(goalId).catch(failed('goal record'))]);
  const c = contract?.terms ?? null;
  const source = c && stored ? 'CONTRACT+GOAL_RECORD' : c ? 'CONTRACT' : stored ? 'GOAL_RECORD' : 'NONE';
  return {
    targetCents: c ? c.targetCents : (stored?.targetCents ?? null),
    windowDays: c ? c.windowDays : (stored?.windowDays ?? null),
    totalSpendCapCents: c ? c.totalSpendCapCents : (stored?.capitalCeilingCents ?? null),
    preProofSpendCapCents: c ? c.preProofSpendCapCents : (stored?.capitalBeforeProofCents ?? null),
    ownerPhysicalWork: c ? c.ownerPhysicalWork : (stored?.ownerPhysicalWork ?? 'UNSTATED'),
    labourOffered: goal ? goalOwnerLabour(goal).offered : false,
    // A contract may add an exclusion to the goal's own words, never drop one.
    exclusions: [...new Set([...(stored?.exclusions ?? []), ...(c?.exclusions ?? [])])],
    source,
    unreadable,
  };
}

const dollars = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/**
 * What this goal's terms say about one opening: UNFIT with the reason when the goal excludes it, when it needs owner
 * physical work the goal forbids, or when its capital need exceeds the goal's total spending cap; STRETCH when it
 * exceeds the cap before proof of demand; otherwise nothing. Evidence about the opening is untouched — this is the
 * goal's relevance, not a fact about the opening, and an unknown capital need is never assumed to exceed a cap.
 */
export async function goalFitOf(
  o: Pick<OpeningRow, 'title' | 'payer' | 'industry' | 'mechanism' | 'offerScope' | 'fulfillmentOwner' | 'deliveryMethod' | 'economicsNote' | 'paymentTerms' | 'peakFundingCents'>,
  terms: SelectionTerms,
): Promise<{ fit: 'UNFIT' | 'STRETCH'; because: string } | null> {
  if (terms.exclusions.length) {
    const { excludedBy, exclusionLabel } = await import('../cash/exclusions.ts');
    const hit = excludedBy([o.title, o.payer, o.industry, o.offerScope].filter(Boolean).join(' '), terms.exclusions);
    if (hit) return { fit: 'UNFIT', because: `GOAL_EXCLUSION: it is ${exclusionLabel(hit)}, which this goal's terms exclude` };
  }
  if (terms.ownerPhysicalWork === 'FORBIDDEN' && !terms.labourOffered) {
    const { operatingFit, operatingFactsOf } = await import('../../domain/operatingModel.ts');
    const fit = operatingFit(operatingFactsOf(o));
    if (fit.kind === 'OWNER_PHYSICAL') return { fit: 'UNFIT', because: `OWNER_PHYSICAL_WORK: this goal forbids the owner's physical work, and ${fit.because}` };
  }
  if (o.peakFundingCents !== null && terms.totalSpendCapCents !== null && o.peakFundingCents > terms.totalSpendCapCents) {
    return { fit: 'UNFIT', because: `CAPITAL_ABOVE_GOAL_CAP: it needs ${dollars(o.peakFundingCents)} out before money comes back, above this goal's total spending cap of ${dollars(terms.totalSpendCapCents)}` };
  }
  if (o.peakFundingCents !== null && terms.preProofSpendCapCents !== null && o.peakFundingCents > terms.preProofSpendCapCents) {
    return { fit: 'STRETCH', because: `it needs ${dollars(o.peakFundingCents)} out, above this goal's ${dollars(terms.preProofSpendCapCents)} cap before proof of demand` };
  }
  return null;
}

/**
 * Whether research on this opening serves any goal it is meant for (instruction fidelity release 03, both glass balls).
 *
 * A research question is launched for an opening the goals that link it rely on; it is never launched when every one
 * of those goals rules the opening out by its own terms (an exclusion, owner physical work it forbids, capital above
 * its cap). An opening no goal links is shared discovery research — governed by the research objective, not by any
 * one goal — and is left to proceed. Terms that cannot be read hold the launch (compliance cannot be established);
 * the question stays open and is tried again when they can be read.
 */
export async function goalTermsRefusal(
  opportunity: { id: string } & Parameters<typeof goalFitOf>[0],
  now: Date = new Date(),
  only?: readonly string[],
): Promise<{ kind: 'EXCLUDED' | 'HELD'; reason: string; goals: string[] } | null> {
  const { workstreamsForRef, getWorkstream } = await import('../../repos/register.ts');
  const linked = only?.length ? [...only] : await workstreamsForRef('OPPORTUNITY', opportunity.id);
  const live: string[] = [];
  for (const id of linked) {
    const g = await getWorkstream(id).catch(() => null);
    if (g && !g.archivedAt && !g.cancelledAt) live.push(id);
  }
  if (!live.length) return null;
  const reasons: string[] = [];
  for (const goalId of live) {
    const terms = await goalSelectionTerms(goalId, now);
    if (terms.unreadable.length) return { kind: 'HELD', reason: `goal ${goalId}'s terms could not be read (${terms.unreadable.join('; ').slice(0, 240)}); the launch is held until they can be`, goals: [goalId] };
    const fit = await goalFitOf(opportunity, terms);
    if (!fit || fit.fit !== 'UNFIT') return null;
    reasons.push(`goal ${goalId}: ${fit.because}`);
  }
  return { kind: 'EXCLUDED', reason: `every goal it serves rules it out by its own terms — ${reasons.join('; ').slice(0, 600)}`, goals: live };
}

/** Records a goal-terms refusal as a prevented drift in the shared failure memory (M-INSTRUCTION-DRIFT), once per call. */
export async function recordGoalTermsRefusal(refusal: { kind: 'EXCLUDED' | 'HELD'; reason: string; goals: string[] }, ctx: { projectId: string; operation: string; workRef: string }): Promise<void> {
  const gate = await import('../intent/gate.ts');
  await gate.recordRefusal(
    { cycle: 'RESEARCH', entryPoint: 'ASSIGNMENT', operation: ctx.operation, projectId: ctx.projectId, goalId: refusal.goals[0] ?? null, workRef: ctx.workRef },
    [{ code: refusal.kind === 'HELD' ? 'GOAL_TERMS_UNREADABLE' : 'GOAL_TERMS_EXCLUDE', policyId: null, ownerText: null, detail: refusal.reason, routeTo: 'research selection (goal terms)' } as never],
    `${ctx.operation} ${ctx.workRef}`,
    gate.RESEARCH_INTENT,
  ).catch(() => null);
}

/** An opening's value to this goal: no opening contributes more to a goal than the goal's own target (pure). */
export function boundByTarget(value: { low: number | null; high: number | null }, targetCents: number | null): { low: number | null; high: number | null } {
  if (targetCents === null) return value;
  return { low: value.low === null ? null : Math.min(value.low, targetCents), high: value.high === null ? null : Math.min(value.high, targetCents) };
}

/** One recorded change to an opening's inputs: when it happened and what it was. */
export interface OpeningChange {
  at: string;
  why: string;
}

/** How far back a pass reads change records, at most: older than this, planning has re-derived its exhaustion anyway. */
export const CHANGE_WINDOW_MS = 30 * 86_400_000;
/** Rows read per change-record query and id chunk: a bound on one pass's reads, never reached in ordinary operation. */
const CHANGE_ROWS_PER_CHUNK = 2000;
const ID_CHUNK = 400;

/** Run one query per chunk of ids (`marks` is the chunk's placeholders), with `before` params ahead of the ids. */
async function perIdChunk<T>(ids: readonly string[], sql: (marks: string) => string, before: readonly SqlParam[], after: readonly SqlParam[] = []): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const part = ids.slice(i, i + ID_CHUNK);
    out.push(...(await getDb().all<T>(sql(part.map(() => '?').join(', ')), [...before, ...part, ...after])));
  }
  return out;
}

/**
 * What changed substantively about the given openings after `since`, read from the change records themselves (audit
 * F-07, F-06):
 *
 *  - card facts written or corrected — evidence, a person's or a recorded decision; never a RECOMMENDATION, which is
 *    Brain's own estimate and not new information about the opening;
 *  - a claim behind a card fact or behind the opening itself invalidated;
 *  - this goal's screening decision, only when its verdict or its cited evidence differs from the previous decision
 *    for the same goal and opening — a re-decision reaching the same verdict on the same evidence is not a change, and a
 *    decision recomputed in response to the funnel's own reconsideration (`funnel-*` change ref) never counts;
 *  - a reconsideration a distinct change requested (a saved source changing — `source-changed:` refs — or a person);
 *    the funnel's own audit and reopen requests are not evidence and are left out;
 *  - a research attempt on a new approach or a new evidence state (`CASH_RESEARCH_ATTEMPT`, the F-13 record: its link,
 *    method and evidence digest), not merely a new or reworded need — an attempt whose link, method and evidence digest
 *    an earlier attempt already recorded is the same attempt.
 *
 * Bounded (evaluator item 6): only the openings the pass is deciding (`opportunityIds`, in chunks of ID_CHUNK), only
 * after max(`since`, now − CHANGE_WINDOW_MS), each query newest first with LIMIT CHANGE_ROWS_PER_CHUNK. Within that
 * window the answer is exact; a change older than the window is not read (planning's exhaustion fingerprint has moved on
 * by then).
 */
export async function openingChangesSince(projectId: string, goalId: string, since: string, opportunityIds: readonly string[], now: Date = new Date()): Promise<Map<string, OpeningChange[]>> {
  const out = new Map<string, OpeningChange[]>();
  const ids = [...new Set(opportunityIds)];
  if (!ids.length) return out;
  const floor = new Date(now.getTime() - CHANGE_WINDOW_MS).toISOString();
  const from = since > floor ? since : floor;
  const add = (id: string | null, at: string | null, why: string) => {
    if (!id || !at) return;
    out.set(id, [...(out.get(id) ?? []), { at, why }]);
  };
  const lim = [CHANGE_ROWS_PER_CHUNK];
  const [facts, invalidated, sourceInvalidated, decisions, triggers, attempts] = await Promise.all([
    perIdChunk<{ opportunity_id: string; field: string; kind: string; at: string }>(ids, (m) => `SELECT opportunity_id, field, kind, updated_at AS at FROM cash_card_facts WHERE project_id = ? AND updated_at > ? AND kind <> 'RECOMMENDATION' AND opportunity_id IN (${m}) ORDER BY updated_at DESC LIMIT ?`, [projectId, from], lim).catch(() => []),
    perIdChunk<{ opportunity_id: string; field: string; at: string }>(ids, (m) => `SELECT f.opportunity_id, f.field, c.invalidation_met_at AS at FROM cash_card_facts f JOIN research_claims c ON c.id = f.claim_id WHERE f.project_id = ? AND c.invalidation_met_at > ? AND f.opportunity_id IN (${m}) ORDER BY c.invalidation_met_at DESC LIMIT ?`, [projectId, from], lim).catch(() => []),
    perIdChunk<{ id: string; at: string }>(ids, (m) => `SELECT o.id, c.invalidation_met_at AS at FROM cash_opportunities o JOIN research_claims c ON c.id = o.source_claim_id WHERE o.project_id = ? AND c.invalidation_met_at > ? AND o.id IN (${m}) ORDER BY c.invalidation_met_at DESC LIMIT ?`, [projectId, from], lim).catch(() => []),
    // This goal's decisions in the window; the one each replaced (possibly older than the window) is read below.
    perIdChunk<{ id: string; opportunity_id: string; verdict: string; reason: string; evidence_ids: string; change_ref: string; at: string }>(ids, (m) => `SELECT id, opportunity_id, verdict, reason, evidence_ids, change_ref, decided_at AS at FROM cash_decisions WHERE project_id = ? AND goal_id = ? AND decided_at > ? AND opportunity_id IN (${m}) ORDER BY decided_at DESC LIMIT ?`, [projectId, goalId, from], lim).catch(() => []),
    perIdChunk<{ opportunity_id: string; change_ref: string; at: string }>(ids, (m) => `SELECT opportunity_id, change_ref, created_at AS at FROM cash_reconsideration_triggers WHERE project_id = ? AND created_at > ? AND change_ref NOT LIKE 'funnel-%' AND opportunity_id IN (${m}) ORDER BY created_at DESC LIMIT ?`, [projectId, from], lim).catch(() => []),
    // Every attempt on these openings (not only the window's): whether one is a new approach is judged against all before it.
    perIdChunk<{ id: string; opportunity_id: string; detail: string; at: string }>(ids, (m) => `SELECT id, opportunity_id, detail, created_at AS at FROM cash_events WHERE kind = 'CASH_RESEARCH_ATTEMPT' AND opportunity_id IN (${m}) ORDER BY created_at DESC LIMIT ?`, [], lim).catch(() => []),
  ]);
  for (const f of facts) add(f.opportunity_id, f.at, `card fact "${f.field}" (${f.kind}) recorded`);
  for (const f of invalidated) add(f.opportunity_id, f.at, `the claim behind card fact "${f.field}" was invalidated`);
  for (const o of sourceInvalidated) add(o.id, o.at, 'the claim it was discovered from was invalidated');
  // A decision counts only when it differs from the one it replaced, in verdict or in the evidence it cites.
  const evidenceOf = (x: string | null | undefined) => JSON.stringify(json<unknown[]>(x ?? '[]', []).map(String).sort());
  const decided = decisions.filter((d) => !String(d.change_ref ?? '').startsWith('funnel-'));
  const touched = [...new Set(decided.map((d) => d.opportunity_id))];
  const priorRows = touched.length
    ? await perIdChunk<{ id: string; opportunity_id: string; verdict: string; evidence_ids: string; at: string }>(touched, (m) => `SELECT id, opportunity_id, verdict, evidence_ids, decided_at AS at FROM cash_decisions WHERE goal_id = ? AND opportunity_id IN (${m}) ORDER BY decided_at DESC LIMIT ?`, [goalId], [CHANGE_ROWS_PER_CHUNK]).catch(() => [])
    : [];
  for (const d of decided) {
    const before = priorRows.filter((p) => p.opportunity_id === d.opportunity_id && p.id !== d.id && p.at < d.at).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
    if (!before) add(d.opportunity_id, d.at, `a first ${d.verdict} decision for this goal (${d.reason})`);
    else if (before.verdict !== d.verdict) add(d.opportunity_id, d.at, `the decision changed from ${before.verdict} to ${d.verdict} (${d.reason})`);
    else if (evidenceOf(before.evidence_ids) !== evidenceOf(d.evidence_ids)) add(d.opportunity_id, d.at, `the ${d.verdict} decision now cites different evidence (${d.reason})`);
  }
  for (const t of triggers) add(t.opportunity_id, t.at, t.change_ref.startsWith('source-changed:') ? `a saved source it rests on changed (${t.change_ref})` : `reconsideration requested by a change (${t.change_ref})`);
  // A research attempt is a change only on a new approach or a new evidence state for its link (F-13's own record).
  const seen = new Set<string>();
  for (const a of [...attempts].sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : x.id < y.id ? -1 : 1))) {
    const d = json<{ field?: string; method?: string; evidenceDigest?: string }>(a.detail, {});
    const identity = `${a.opportunity_id}|${d.field ?? ''}|${d.method ?? ''}|${d.evidenceDigest ?? ''}`;
    const fresh = !seen.has(identity);
    seen.add(identity);
    if (fresh && a.at > from) add(a.opportunity_id, a.at, `research on its ${d.field ?? 'link'} took a new approach or ran on new evidence (${d.method ?? '?'}, evidence ${d.evidenceDigest ?? '?'})`);
  }
  for (const list of out.values()) list.sort((a, b) => (a.at < b.at ? 1 : -1));
  return out;
}

/** The changes to one opening strictly after `t` (newest first). */
export const changesAfter = (changes: ReadonlyMap<string, readonly OpeningChange[]>, id: string, t: string): OpeningChange[] => (changes.get(id) ?? []).filter((c) => c.at > t);

/**
 * What planning recorded as exhausted for this goal (audit F-06): the latest PLANNING_CONTINUATION state lists each
 * exhausted action with its key — `evaluate:<opening>:<inputs>` (evaluating the opening ran to its end on unchanged
 * inputs) and `research:<need>:<asking>` (a question asked every way it may be). Read, never re-derived.
 */
async function planningExhausted(goalId: string): Promise<{ at: string | null; openings: Map<string, string>; needs: Map<string, string> }> {
  const events = await workstreamEventsOfKind(goalId, 'PLANNING_CONTINUATION', SINCE_EVER, 40).catch(() => []);
  const state = events.find((e) => (e.detail as { phase?: string }).phase === 'STATE');
  const openings = new Map<string, string>();
  const needs = new Map<string, string>();
  for (const x of (state?.detail as { exhausted?: Array<{ key?: string; kind?: string; why?: string }> } | undefined)?.exhausted ?? []) {
    const subject = String(x.key ?? '').split(':')[1];
    if (!subject) continue;
    if (x.kind === 'EVALUATE_OPENING') openings.set(subject, x.why ?? 'its evaluation ran to its end and is still unresolved');
    else if (x.kind === 'RESEARCH_QUESTION') needs.set(subject, x.why ?? 'asked every way it may be asked without an answer');
  }
  return { at: state?.createdAt ?? null, openings, needs };
}

/** The question a proposed field asks, in the path-research door's words (fields `linkOfField` maps to a link). */
const PROPOSED_ASKS: Record<string, { text: (title: string) => string; ask: string; resolves: FunnelQuestion['resolves'] }> = {
  payer: {
    text: (t) => `Payer for "${t}"`,
    ask: 'Name who pays for exactly this: the kind of organisation or person that is published as buying it, the role inside it that decides and pays, with a source and date for each.',
    resolves: 'VALUE',
  },
  revenueRange: {
    text: (t) => `Price buyers pay for "${t}"`,
    ask: 'Find what buyers are published as actually paying for this — a figure or a range, each with its source and date.',
    resolves: 'VALUE',
  },
  requiredCapital: {
    text: (t) => `Capital needed for "${t}"`,
    ask: 'State the most money that goes out before any comes back for one sale, and when it goes out, with its source.',
    resolves: 'FIT',
  },
};

export interface ProposedQuestion {
  opportunityId: string;
  field: string;
  title: string;
}

export interface FunnelInputs {
  candidates: FunnelCandidate[];
  capacity: { minutes: number; planningSlots: number; medianQuestionMinutes: number | null; unfamiliarUsefulShare: number | null };
  outcomes: ScreeningOutcome[];
  previous: FunnelPassRecord | null;
  /** The goal's own terms as selection applied them. */
  terms: SelectionTerms;
  /** Recorded changes per opening since the previous pass (or since the exhaustion read, if earlier), newest first. */
  changes: Map<string, OpeningChange[]>;
  /** Questions the funnel would ask where no open need asks the decisive link yet, by id (`proposed:<opening>:<field>`). */
  proposed: Map<string, ProposedQuestion>;
  /** Openings demoted as exhausted on unchanged evidence, and openings whose exhaustion a later change lifted. */
  exhaustion: { exhausted: Array<{ id: string; why: string }>; lifted: Array<{ id: string; why: string }> };
}

/** Build the funnel's inputs for one goal from rows. */
export async function funnelInputs(goalId: string, now: Date = new Date(), readTerms?: SelectionTerms): Promise<FunnelInputs | null> {
  const projectId = await goalProject(goalId);
  if (!projectId) return null;
  const [opps, decisions, needs, readings, minutes, history, terms, exhaustedByPlanning] = await Promise.all([
    opportunitiesOf(projectId),
    decisionsOf(projectId, goalId),
    needsOf(projectId),
    readingsOf(goalId),
    researchQuestionMinutes(now),
    workstreamEventsOfKind(goalId, FUNNEL_EVENT, SINCE_EVER, 50),
    readTerms ?? goalSelectionTerms(goalId, now),
    planningExhausted(goalId),
  ]);
  const passes = history.map((e) => e.detail as unknown as FunnelPassRecord & { at?: string }).map((d, i) => ({ ...d, at: d.at ?? history[i]!.createdAt }));
  const previous = passes[0] ?? null;
  // Change records since the earlier of the previous pass and the exhaustion read: one read serves both.
  const since = [previous?.at, exhaustedByPlanning.at].filter((x): x is string => !!x).sort()[0] ?? null;
  // Bounded to the openings this pass decides (live, not duplicates): nothing else's changes are read.
  const liveIds = opps.filter((x) => LIVE.includes(x.state) && !x.duplicateOfId).map((x) => x.id);
  const changes = since ? await openingChangesSince(projectId, goalId, since, liveIds, now) : new Map<string, OpeningChange[]>();
  const latest = readings[0] ?? null;
  const bounds = boundsFromReading(latest);
  const decisionOf = new Map(decisions.map((d) => [d.opportunityId, d]));
  const openNeeds = needs.filter((x) => x.state === 'OPEN');
  // Knowledge reuse: a question whose wording other openings' open questions share answers them too.
  const shape = (x: NeedRow) => x.blockedAction.replace(/"[^"]*"/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const sameShape = new Map<string, number>();
  for (const x of openNeeds) sameShape.set(shape(x), (sameShape.get(shape(x)) ?? 0) + 1);
  // Familiar = the mechanism already produced a ready opening here.
  const provenMechanisms = new Set(opps.filter((o) => READY.has(o.state)).map((o) => o.mechanism ?? ''));
  // Card fields already established (from a source or by a person): never proposed again.
  // Bounded to this pass's live openings and to the fields a proposal can ask (never the project's whole card history).
  const proposable = Object.keys(PROPOSED_ASKS);
  const { CORE_LINK_FIELDS, readinessStage } = await import('../../domain/openingReadiness.ts');
  const { unitLoss } = await import('../cash/engineCard.ts');
  // The core chain's fields, and the direct cost its unit economics is read against (`unitLoss`).
  const coreFields = [...Object.values(CORE_LINK_FIELDS).flatMap((groups) => groups.flatMap((g) => [...g.fields])), 'directCosts'];
  const readFields = [...new Set([...proposable, ...coreFields])];
  // One read serves both: which proposable fields are established, and each opening's core chain from its card facts.
  const factRows = await perIdChunk<{ opportunity_id: string; field: string; kind: string; value: string | null }>(liveIds, (m) => `SELECT opportunity_id, field, kind, value FROM cash_card_facts WHERE project_id = ? AND field IN (${readFields.map(() => '?').join(', ')}) AND opportunity_id IN (${m})`, [projectId, ...readFields]).catch(() => []);
  const established = new Set(factRows.filter((f) => f.kind !== 'RECOMMENDATION' && proposable.includes(f.field)).map((f) => `${f.opportunity_id}:${f.field}`));
  const coreFacts = new Map<string, Map<string, { key: string; kind: string; value: string | null }>>();
  for (const f of factRows) {
    if (!coreFields.includes(f.field) || !String(f.value ?? '').trim()) continue;
    const m = coreFacts.get(f.opportunity_id) ?? new Map<string, { key: string; kind: string; value: string | null }>();
    // A sourced fact or a person's decision outranks an estimate for the same field; nothing else establishes a link.
    const kind = f.kind === 'EVIDENCE' ? 'EVIDENCE' : f.kind === 'PERSON' ? 'DECISION' : 'RECOMMENDATION';
    if (!m.has(f.field) || m.get(f.field)!.kind === 'RECOMMENDATION') m.set(f.field, { key: f.field, kind, value: f.value });
    coreFacts.set(f.opportunity_id, m);
  }
  /*
   * The core chain read from sourced card facts alone (never an unsourced column, never a model's estimate): what
   * lets an opening with nothing left to ask go to planning instead of being deferred for a lower bound only a plan
   * supplies. The offer is Brain's own choice (`ownChoice`), so the opening's own offer scope answers it.
   */
  /*
   * And its unit economics, read from the same sourced facts: an established direct cost at or above an established
   * price loses money on every deal, which the planner refuses from every combination, so it is neither SUPPORTED
   * nor fit to hand to planning (independent evaluation, 2026-12-05). An unknown cost or price changes nothing.
   */
  const coreOf = (o: OpeningRow): { stage: 'SUPPORTED' | 'EXPLORATORY'; losesMoney: string | null } => {
    const entries = [...(coreFacts.get(o.id)?.values() ?? [])];
    if (o.offerScope?.trim() && !coreFacts.get(o.id)?.has('offer')) entries.push({ key: 'offer', kind: 'RECOMMENDATION', value: o.offerScope });
    const losesMoney = unitLoss(entries, o.currency);
    return { stage: readinessStage(entries, { losesMoney }).stage, losesMoney };
  };
  const { closingInstant } = await import('../cash/worthResearching.ts');
  const { MAX_ASKINGS, attemptHistory, nextApproach } = await import('../goals/pathResearch.ts');
  const { questionKey } = await import('../cash/conditions.ts');
  // A key answered, or asked every way it may be, is not proposed again: re-asking it is not a new approach.
  // Only a resolved question is spent; whether a repeat may run again is `nextApproach`'s decision (evidence state and
  // untried method), never a count of how often a key was raised (release 04, F-13).
  void MAX_ASKINGS;
  const spentKeys = new Set(needs.filter((x) => x.requestKey && x.state === 'RESOLVED').map((x) => x.requestKey!));
  // Attempt histories read per pass are bounded: each is several queries, and the database is the contended resource
  // (audit F-14). Beyond the budget a link with earlier attempts is not proposed this pass; the next pass asks again.
  let historyBudget = 25;
  const proposed = new Map<string, ProposedQuestion>();
  const exhaustion: FunnelInputs['exhaustion'] = { exhausted: [], lifted: [] };
  const nowMs = now.getTime();
  const candidates: FunnelCandidate[] = [];
  for (const o of opps.filter((x) => LIVE.includes(x.state) && !x.duplicateOfId)) {
    const d = decisionOf.get(o.id);
    const b = bounds.get(o.id);
    const value = boundByTarget(b ? { low: b.low, high: b.high } : { low: null, high: o.priceCents }, terms.targetCents);
    const goalFit = await goalFitOf(o, terms);
    const screened: FunnelCandidate['fit'] = d?.verdict === 'REJECT' ? 'UNFIT' : d?.verdict === 'PRIORITIZE' ? 'FITS' : READY.has(o.state) ? 'FITS' : 'UNKNOWN';
    const core = coreOf(o);
    const fit: FunnelCandidate['fit'] = screened === 'UNFIT' || goalFit?.fit === 'UNFIT' || core.losesMoney ? 'UNFIT' : goalFit?.fit === 'STRETCH' ? 'STRETCH' : screened;
    const unfitBecause = d?.verdict === 'REJECT' ? `${d.reason}${d.detail ? `: ${d.detail.slice(0, 160)}` : ''}` : goalFit?.fit === 'UNFIT' ? goalFit.because : core.losesMoney;
    // Exhaustion holds only on unchanged evidence: a change recorded after planning exhausted it lifts it.
    const lifted = exhaustedByPlanning.at ? changesAfter(changes, o.id, exhaustedByPlanning.at) : [];
    const questions: FunnelQuestion[] = openNeeds
      .filter((x) => x.opportunityId === o.id)
      .map((x) => {
        const spent = exhaustedByPlanning.needs.get(x.id);
        return { id: x.id, text: x.blockedAction.slice(0, 200), costMinutes: null, resolves: resolvesOf(x), reusedBy: Math.max(0, (sameShape.get(shape(x)) ?? 1) - 1), ...(spent && !lifted.length ? { exhausted: spent } : {}) };
      });
    const openingSpent = exhaustedByPlanning.openings.get(o.id);
    const exhausted = openingSpent && !lifted.length ? openingSpent : null;
    if ((openingSpent || openNeeds.some((x) => x.opportunityId === o.id && exhaustedByPlanning.needs.has(x.id))) && lifted.length) exhaustion.lifted.push({ id: o.id, why: lifted[0]!.why });
    /*
     * The decisive link no open need asks yet (an ADVANCE produces or connects to existing work). Where nothing asks it,
     * the funnel proposes the path-research question for it — who pays, what buyers pay, and (only when this goal caps
     * spending) the capital it needs; an advanced proposal is raised through `raiseNeed` by the pass.
     */
    if (questions.length === 0 && fit !== 'UNFIT' && !READY.has(o.state) && !exhausted) {
      const fields = [!o.payer ? 'payer' : null, value.high === null ? 'revenueRange' : null, terms.totalSpendCapCents !== null && o.peakFundingCents === null ? 'requiredCapital' : null].filter((f): f is string => !!f);
      for (const field of fields) {
        if (established.has(`${o.id}:${field}`) || spentKeys.has(questionKey(o.id, field))) continue;
        /*
         * F-13 on the funnel path: a link already researched (any earlier question on this opening's field, whatever its
         * words or key) is proposed again only when `nextApproach` finds an untried method or a new evidence state.
         * Every method exhausted on unchanged evidence is not proposed, so it stops consuming priority (F-06).
         */
        if (needs.some((x) => x.opportunityId === o.id && x.state !== 'RESOLVED' && (x.requestKey === questionKey(o.id, field) || x.blockerKey === `FIELD:${field}`))) {
          if (historyBudget <= 0) continue;
          historyBudget -= 1;
          const history = await attemptHistory(o.id, field, questionKey(o.id, field)).catch(() => null);
          if (!history || !nextApproach(history.attempts, history.evidence).method) continue;
        }
        const id = `proposed:${o.id}:${field}`;
        proposed.set(id, { opportunityId: o.id, field, title: o.title });
        questions.push({ id, text: PROPOSED_ASKS[field]!.text(o.title.slice(0, 120)), costMinutes: null, resolves: PROPOSED_ASKS[field]!.resolves, reusedBy: 0 });
      }
    }
    if (exhausted) exhaustion.exhausted.push({ id: o.id, why: exhausted });
    // The one reader of the free-text closing date (an ISO date closes at the end of that UTC day), as the screen reads it.
    const closesAt = closingInstant(o.expiresAt);
    const closes = closesAt === null ? null : (closesAt - nowMs) / 86_400_000;
    candidates.push({
      id: o.id,
      signature: [o.payer ?? '', o.title, o.mechanism ?? '', o.industry ?? ''].join('|'),
      title: o.title,
      mechanisms: o.mechanism ? [o.mechanism] : [],
      // The market the opening's own words name (GB2 finding 5); none stated is none, never a default country.
      markets: ((code) => (code ? [code] : []))(marketCodeIn([o.title, o.industry ?? '', o.payer ?? ''].join(' '))),
      value,
      fit,
      unfitBecause,
      evidence: READY.has(o.state) ? 'STRONG' : o.state === 'EVIDENCE_CARD' ? 'MODERATE' : d?.verdict === 'PRIORITIZE' ? 'WEAK' : 'NONE',
      questions,
      closesInDays: closes !== null && Number.isFinite(closes) ? closes : null,
      familiar: provenMechanisms.has(o.mechanism ?? ''),
      method: o.source ?? 'UNKNOWN',
      stage: READY.has(o.state) ? 'READY_FOR_PLANNING' : o.state === 'EVIDENCE_CARD' ? 'MODELED' : questions.length > 0 ? 'INVESTIGATING' : d ? 'SCREENED' : 'SIGNAL',
      core: core.stage,
      ...(exhausted ? { exhausted } : {}),
    } satisfies FunnelCandidate);
  }
  const outcomes = outcomesOf(passes, opps, decisions, needs, minutes.median);
  const planningSlots = latest?.allocation ? ((latest.allocation['levels'] as unknown[] | undefined)?.length ?? 0) + ((latest.allocation['notRun'] as unknown[] | undefined)?.length ?? 0) : 0;
  return {
    candidates,
    capacity: {
      // An hour's pass funds what the measured research workers can answer in the hour between passes.
      minutes: Math.max(minutes.workers, 1) * (FUNNEL_EVERY_MS / 60_000),
      planningSlots,
      medianQuestionMinutes: minutes.median,
      unfamiliarUsefulShare: screeningShare(outcomes),
    },
    outcomes,
    previous,
    terms,
    changes,
    proposed,
    exhaustion,
  };
}

/**
 * Each advanced opening's decisive question connected to existing work (release 04 §5: "Funnel ADVANCE decisions must
 * produce or connect to appropriate existing work"). A question that is already an open need is linked as it stands
 * (with whether research has been started for it); a proposed one is raised through `raiseNeed` under the path-research
 * key `question:<opening>:<field>` — idempotent while open, so a second pass links the same need instead of adding
 * one — and `startDependentWork` turns it into research like every other question need.
 */
/** What became of one advanced opening's decisive question. */
export interface AdvancedWork {
  id: string;
  needId: string | null;
  created: boolean;
  researching: boolean;
  field: string | null;
  refused?: string;
  /** For a raised (or exhausted) proposal: the method chosen, the evidence state it runs on, and why it could succeed. */
  approach?: { method: string | null; evidenceDigest: string; why: string };
}

export async function connectAdvanced(
  projectId: string,
  goalId: string,
  pass: FunnelPass,
  inputs: Pick<FunnelInputs, 'proposed'>,
): Promise<AdvancedWork[]> {
  const out: AdvancedWork[] = [];
  const advanced = pass.entries.filter((e) => e.decision.kind === 'ADVANCE');
  if (!advanced.length) return out;
  const { raiseNeed, closeNeed } = await import('../cash/needs.ts');
  const { attemptHistory, nextApproach, differentMethod, linkOfField, RESEARCH_ATTEMPT_EVENT } = await import('../goals/pathResearch.ts');
  const { recordCashEvent } = await import('../../repos/cashMode.ts');
  const { questionKey } = await import('../cash/conditions.ts');
  const { parseBlockerKey } = await import('../../domain/types.ts');
  for (const e of advanced) {
    if (e.decision.kind !== 'ADVANCE') continue;
    const q = e.decision.question;
    const p = inputs.proposed.get(q.id);
    if (!p) {
      const row = await getDb().get<{ candidate_id: string | null; request_key: string | null }>('SELECT candidate_id, request_key FROM cash_needs WHERE id = ?', [q.id]).catch(() => undefined);
      const key = row?.request_key ?? '';
      out.push({ id: e.candidate.id, needId: q.id, created: false, researching: Boolean(row?.candidate_id), field: key.startsWith('question:') ? key.slice(key.lastIndexOf(':') + 1) : null });
      continue;
    }
    const ask = PROPOSED_ASKS[p.field]!;
    const key = questionKey(p.opportunityId, p.field);
    /*
     * The same attempt accounting the path-research door uses (F-13): every earlier question on this link of this
     * opening, whatever its words or key, and the evidence the link rests on. A method that ended without an answer on
     * unchanged evidence is not dispatched again; when every method is exhausted nothing is raised and the reason is
     * returned. An attempt is raised with its method's own instruction and recorded with why it could succeed.
     */
    const history = await attemptHistory(p.opportunityId, p.field, key).catch(() => null);
    if (!history) {
      out.push({ id: e.candidate.id, needId: null, created: false, researching: false, field: p.field, refused: 'its earlier attempts could not be read, so a new one cannot be shown to differ from them' });
      continue;
    }
    const live = history.attempts.find((a) => a.state === 'OPEN' && a.endedAt === null);
    if (live) {
      out.push({ id: e.candidate.id, needId: live.needId, created: false, researching: Boolean(live.candidateId), field: p.field });
      continue;
    }
    const approach = nextApproach(history.attempts, history.evidence);
    if (!approach.method) {
      out.push({ id: e.candidate.id, needId: null, created: false, researching: false, field: p.field, refused: `exhausted: ${approach.why}`, approach: { method: null, evidenceDigest: approach.digest, why: approach.why } });
      continue;
    }
    const lastReason = [...history.attempts].filter((a) => a.endedAt).sort((a, b) => (a.endedAt! < b.endedAt! ? -1 : 1)).pop()?.reason ?? null;
    const nextStep =
      approach.method === 'DIRECT'
        ? approach.newEvidence.length
          ? `${ask.ask} New evidence since the last attempt: ${approach.newEvidence.length} accepted finding(s) (${approach.newEvidence.slice(0, 5).join(', ')}); read it before searching again.`
          : ask.ask
        : differentMethod(ask.ask, approach.method === 'OTHER_SOURCES' ? 2 : 3, lastReason ?? 'it found nothing that settles it');
    // An earlier, ended attempt under this key is withdrawn first, so the new approach is its own need (not a re-count).
    for (const a of history.attempts.filter((x) => x.state === 'OPEN' && x.requestKey === key && x.endedAt !== null)) {
      await closeNeed({ needId: a.needId, to: 'WITHDRAWN', resolution: `Its research ended without an answer (${a.reason ?? 'no reason recorded'}); asked again: ${approach.why}.`, actorUserId: 'BRAIN' }).catch(() => null);
    }
    const r = await raiseNeed({
      projectId,
      opportunityId: p.opportunityId,
      actorRef: 'BRAIN',
      blockedAction: ask.text(p.title.slice(0, 120)),
      whyItMatters: `The research funnel for goal ${goalId} advanced this opening: its ${p.field} is the decisive open link, and an answer can change whether it is carried into planning.`,
      recommendedPath: nextStep,
      setupEffort: 'One bounded look.',
      nextStep,
      completionCondition: `The ${p.field} is recorded on this card.`,
      blocksState: 'EXECUTING',
      requestKey: key,
      blockerKey: parseBlockerKey(`FIELD:${p.field}`),
    }).catch((error: unknown) => ({ ok: false as const, reason: String((error as Error)?.message ?? error).slice(0, 200) }));
    if (!r.ok) {
      out.push({ id: e.candidate.id, needId: null, created: false, researching: false, field: p.field, refused: r.reason });
      continue;
    }
    const created = !/already raised/i.test(r.message ?? '');
    const record = { method: approach.method, evidenceDigest: approach.digest, why: approach.why };
    if (created) {
      await recordCashEvent({
        projectId,
        opportunityId: p.opportunityId,
        kind: RESEARCH_ATTEMPT_EVENT,
        actorRef: 'BRAIN',
        summary: `Research on the ${p.field} (${approach.method}), from the research funnel: ${approach.why.slice(0, 200)}`,
        detail: { needId: r.value.id, field: p.field, link: linkOfField(p.field), method: approach.method, evidenceDigest: approach.digest, evidenceItems: history.evidence.length, tried: approach.tried, newEvidence: approach.newEvidence, why: approach.why, by: 'research-funnel', goalId },
      }).catch(() => null);
    }
    out.push({ id: e.candidate.id, needId: r.value.id, created, researching: Boolean(r.value.candidateId), field: p.field, approach: record });
  }
  return out;
}

function screeningShare(outcomes: readonly ScreeningOutcome[]): number | null {
  const useful = outcomes.filter((o) => o.outcome === 'USEFUL');
  return useful.length >= 3 ? useful.filter((o) => !o.familiar).length / useful.length : null;
}

/**
 * What became of each discovery a past pass decided about — the measurement screening is judged by. Advanced and
 * now ready: USEFUL. Advanced and ended without reaching planning: WASTED. Audited and now ready: MISSED. Audited
 * and decided again (still rejected) after the audit: CONFIRMED. Anything else: PENDING.
 */
export function outcomesOf(
  passes: readonly FunnelPassRecord[],
  opps: ReadonlyArray<Pick<OpportunityRow, 'id' | 'state' | 'source' | 'mechanism'>>,
  decisions: readonly DecisionRow[],
  needs: readonly NeedRow[],
  medianMinutes: number | null,
): ScreeningOutcome[] {
  const state = new Map(opps.map((o) => [o.id, o]));
  const decided = new Map(decisions.map((d) => [d.opportunityId, d]));
  const answered = new Map<string, number>();
  for (const x of needs) if (x.resolvedAt && x.opportunityId) answered.set(x.opportunityId, (answered.get(x.opportunityId) ?? 0) + 1);
  const proven = new Set(opps.filter((o) => READY.has(o.state)).map((o) => o.mechanism ?? ''));
  const out = new Map<string, ScreeningOutcome>();
  for (const p of [...passes].sort((a, b) => (a.at < b.at ? -1 : 1))) {
    const base = (id: string) => {
      const o = state.get(id);
      return { id, method: o?.source ?? 'UNKNOWN', familiar: proven.has(o?.mechanism ?? ''), researchMinutes: (answered.get(id) ?? 0) * (medianMinutes ?? 0) };
    };
    for (const a of p.advanced) {
      const o = state.get(a.id);
      const outcome = o && READY.has(o.state) ? 'USEFUL' : o && ENDED.has(o.state) ? 'WASTED' : 'PENDING';
      out.set(a.id, { ...base(a.id), decision: 'ADVANCE', outcome });
    }
    for (const id of p.ready) out.set(id, { ...base(id), decision: 'READY', outcome: 'USEFUL' });
    for (const id of p.audit) {
      const o = state.get(id);
      const d = decided.get(id);
      const outcome = o && READY.has(o.state) ? 'MISSED' : d && d.decidedAt > p.at && d.verdict === 'REJECT' ? 'CONFIRMED' : 'PENDING';
      out.set(id, { ...base(id), decision: 'REJECT', outcome });
    }
  }
  return [...out.values()];
}

export function passRecord(pass: FunnelPass, audit: readonly string[], at: string): FunnelPassRecord {
  const advanced: FunnelPassRecord['advanced'] = [];
  const deferred: FunnelPassRecord['deferred'] = [];
  const rejected: FunnelPassRecord['rejected'] = [];
  const ready: string[] = [];
  for (const e of pass.entries) {
    const d = e.decision;
    if (d.kind === 'ADVANCE') advanced.push({ id: e.candidate.id, question: d.question.text.slice(0, 160), decisionValue: Math.round(d.decisionValue * 1000) / 1000, exploration: d.exploration });
    else if (d.kind === 'DEFER') deferred.push({ id: e.candidate.id, why: d.why.slice(0, 200), reopenWhen: d.reopenWhen });
    else if (d.kind === 'REJECT') rejected.push({ id: e.candidate.id, why: d.why.slice(0, 200) });
    else if (d.kind === 'READY') ready.push(e.candidate.id);
  }
  return { at, cut: pass.cut, shape: pass.shape, advanced: advanced.slice(0, 60), deferred: deferred.slice(0, 100), rejected: rejected.slice(0, 100), ready: ready.slice(0, 100), audit: [...audit] };
}

export interface FunnelPassResult {
  goalId: string;
  recorded: boolean;
  reason: string;
  shape?: FunnelPass['shape'];
  reopened?: string[];
  audited?: string[];
  /** The governing owner intent the pass answered (§128). */
  intent?: unknown;
  /** Why the referee held the pass (nothing was dispatched), when it did. */
  held?: { code: string | null; reason: string | null };
  handedOver?: string[];
  withheld?: { id: string; why: string }[];
  /** The previous pass answered another (or no) objective; this one re-derived its conclusions. */
  corrected?: boolean;
  /** Per handed-over opening: its readiness stage (EXPLORATORY / SUPPORTED) and its estimate and unknown links. */
  handoff?: HandoffStage[];
  /** Per advanced opening: the open need its decisive question is (raised this pass, or linked). */
  work?: Awaited<ReturnType<typeof connectAdvanced>>;
  /** Openings demoted as exhausted on unchanged evidence (their needs stay open). */
  exhausted?: Array<{ id: string; why: string }>;
}

/**
 * One goal's funnel pass: decide, audit a sample of what was rejected or deferred, reopen deferred openings whose
 * condition is now met (both through the reconsideration owner), and append the pass. Skips when the last pass is
 * younger than `FUNNEL_EVERY_MS` and nothing it read has changed.
 */
export async function runResearchFunnel(
  goalId: string,
  now: Date = new Date(),
  deps: {
    reconsider?: (projectId: string, opportunityId: string, changeRef: string) => Promise<boolean>;
    /** Probe seams (Admin `research enforce`): judge the pass against another objective, purpose or carried header. */
    intentId?: string;
    purpose?: string;
    carries?: import('../../domain/instructionFidelity.ts').IntentHeader | null;
  } = {},
): Promise<FunnelPassResult> {
  const projectId = await goalProject(goalId);
  if (!projectId) return { goalId, recorded: false, reason: 'the goal names no project' };
  const memory = await import('../failureMemory/cycles.ts');
  // Failure memory, ASSIGNMENT: research is allocated against the goal's own terms, never another goal's (R22).
  await memory.termsSourcedAtAssignment('RESEARCH', goalId, projectId, 'research_funnel');
  /*
   * Instruction fidelity (§128, research-system release 03): this glass ball's own objective governs the pass — the
   * research-system intent, not the planner's — and the referee's decision is enforced before the pass is dispatched.
   * A refusal, an unreadable objective or a referee that cannot answer holds this goal's pass with its reason; every
   * other goal's pass continues. What the pass optimizes is read from the goal's own words, so a goal whose stated end
   * is an intermediate milestone (clear a queue, finish research, a score) is held rather than optimized.
   */
  const gate = await import('../intent/gate.ts');
  const { milestoneOf } = await import('../../domain/instructionFidelity.ts');
  const intentId = deps.intentId ?? gate.RESEARCH_INTENT;
  const purpose = deps.purpose ?? (await goalWords(goalId));
  // An unchanged referee hold is not re-asked every tick (probe seams always ask): same code, intent and words → same verdict.
  const probe = deps.intentId !== undefined || deps.purpose !== undefined || deps.carries !== undefined;
  if (!probe) {
    const unchanged = await unchangedHold(goalId, intentId, purpose, now);
    if (unchanged) return unchanged;
  }
  const ctx = { cycle: 'RESEARCH' as const, entryPoint: 'ASSIGNMENT' as const, stage: 'BEFORE_WORK' as const, operation: 'research_funnel', goalId, projectId };
  const dispatch = await gate.transition(
    ctx,
    { kind: 'DISPATCH', subject: 'RESEARCH_OUTCOME', evidence: [{ kind: 'SOURCED_FACT', ref: `goal ${goalId}: its stored words and terms` }], producer: 'research funnel', ...(deps.carries !== undefined ? { intent: deps.carries } : {}) },
    intentId,
    { kind: 'RESEARCH', ref: `research:${goalId}:funnel`, optimizes: milestoneOf(purpose), ...(deps.carries !== undefined ? { carries: deps.carries } : {}) },
  );
  // A probe's hold is not stamped with the goal's words: it judged another objective or header, so the goal's own
  // next pass is never taken for the same, unchanged hold.
  if (!dispatch.allowed) return held(goalId, dispatch, intentId, probe ? undefined : purpose);
  const header = dispatch.intent!;
  // The referee now admits a pass it held: the held work was corrected and resumes. Close the hold's signature in the
  // failure memory (REPAIRED + RESUMED, once per hold), so its investigation is not left unactioned (INVESTIGATION_UNACTIONED).
  await closeRefereeHold(goalId, projectId, header).catch((error: unknown) => {
    console.warn(`research funnel: closing the referee hold on ${goalId}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  });
  /*
   * The goal's terms are read before anything is selected (audit F-03). A goal that states no term is unconstrained by
   * it; terms that could not be read are unknown, and selecting as if the goal stated none would research what its terms
   * may exclude. That pass is held with its reason (this goal only — every other goal's pass continues), and the next
   * due tick reads them again.
   */
  const terms = await goalSelectionTerms(goalId, now);
  if (terms.unreadable.length) return holdPass(goalId, 'GOAL_TERMS_UNREADABLE', `this goal's terms could not be read, so selection cannot apply them: ${terms.unreadable.join('; ')}`, intentId, header);
  const inputs = await funnelInputs(goalId, now, terms);
  if (!inputs) return { goalId, recorded: false, reason: 'no inputs' };
  if (inputs.candidates.length === 0) return { goalId, recorded: false, reason: 'no live discoveries' };
  /*
   * After an owner correction: the previous pass was produced under another instruction (or none). Its conclusions
   * (what it deferred, rejected and handed over) are not carried into this pass — this pass derives them again under
   * the governing objective — and the supersession is recorded once, with why. The superseded pass stays as history.
   */
  const prevIntent = ((inputs.previous as { intent?: { intentId?: string; version?: number; digest?: string } | null } | null)?.intent ?? null);
  const corrected = Boolean(inputs.previous) && (!prevIntent || prevIntent.intentId !== header.intentId || prevIntent.version !== header.version || prevIntent.digest !== header.digest);
  if (corrected) await recordCorrection(goalId, projectId, prevIntent, header, inputs.previous!.at);
  const previous = corrected ? null : inputs.previous;
  const pass = runFunnel(inputs.candidates, inputs.capacity);
  const at = now.toISOString();
  // The audit budget is what the pass left unspent, in questions: auditing never displaces decisive research.
  const perQuestion = inputs.capacity.medianQuestionMinutes ?? 1;
  const auditBudget = Math.max(1, Math.floor(Math.max(0, inputs.capacity.minutes - pass.spentMinutes) / perQuestion));
  // Seeded by the day, so the day's sample is stable and each audited opening is reconsidered at most once a day.
  const audit = auditSample(pass.entries, Math.min(auditBudget, MAX_AUDITS_PER_PASS), `${goalId}:${at.slice(0, 10)}`).map((e) => e.candidate.id);
  // Work planning declared exhausted is not reopened by a moving cut, only by a substantive change (release 04, F-06).
  const exhaustedBefore = new Set((((previous as { exhausted?: { id: string }[] } | null)?.exhausted) ?? []).map((x) => x.id));
  const deferredBefore = (previous?.deferred ?? []).filter((d) => !exhaustedBefore.has(d.id)).map((d) => ({ id: d.id, valueHigh: inputs.candidates.find((c) => c.id === d.id)?.value.high ?? null }));
  /*
   * Evidence changed (audit F-07): an opening the previous pass deferred is reopened when a change record about it
   * (a card fact, a claim, this goal's decision, a source change, a new question) is newer than that pass — read from
   * the records' own timestamps, never inferred from which list it was in.
   */
  const changedWhy = new Map<string, string>();
  const changedAt = new Map<string, string>();
  if (previous) {
    for (const d of previous.deferred) {
      const after = changesAfter(inputs.changes, d.id, previous.at);
      if (after.length) {
        changedWhy.set(d.id, after.map((c) => c.why).slice(0, 3).join('; '));
        changedAt.set(d.id, after[0]!.at);
      }
    }
  }
  const reopenWhy = reconsiderDeferred(deferredBefore, { cut: pass.cut, changedIds: new Set(changedWhy.keys()), changedWhy });
  const reconsider =
    deps.reconsider ??
    (async (p: string, o: string, ref: string) => {
      const { requestReconsideration } = await import('../../repos/cashReconsideration.ts');
      return requestReconsideration({ projectId: p, opportunityId: o, changeRef: ref });
    });
  const reopened: string[] = [];
  // The change ref names the change itself, so a later change reopens again while the same change never does twice.
  for (const { id } of reopenWhy) if (await reconsider(projectId, id, changedAt.has(id) ? `funnel-reopen:${goalId}:changed:${changedAt.get(id)}` : `funnel-reopen:${goalId}:${pass.cut ?? 'none'}`).catch(() => false)) reopened.push(id);
  const audited: string[] = [];
  for (const id of audit) if (await reconsider(projectId, id, `funnel-audit:${goalId}:${at.slice(0, 10)}`).catch(() => false)) audited.push(id);
  const record = passRecord(pass, audit, at);
  /*
   * Plan handoff (qualification → planning), enforced before it is recorded. Deterministic first: an opening with no
   * payer or no transaction mechanism is a signal, not a qualified opportunity, and is withheld with that reason. Then
   * the referee judges the handoff itself; if it refuses (or cannot answer), nothing is handed over this pass. Only
   * what is handed over enters the pass's `ready`, which is what the report, the forecast and planning read.
   */
  const handoff = await handoffTransition(goalId, projectId, record.ready, intentId);
  record.ready = handoff.handed;
  // Every advanced opening's decisive question is an open need research works from (raised here when none asked it).
  const work = await connectAdvanced(projectId, goalId, pass, inputs);
  const exhausted = pass.entries.filter((e) => e.decision.kind === 'DEFER' && e.decision.potential === 'EXHAUSTED').map((e) => ({ id: e.candidate.id, why: e.decision.kind === 'DEFER' ? e.decision.why.slice(0, 240) : '' }));
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: FUNNEL_EVENT,
    summary: `Research funnel: ${pass.shape.ADVANCE} advanced (${work.filter((w) => w.created).length} question(s) raised, ${work.filter((w) => w.needId && !w.created).length} linked), ${pass.shape.WAIT} waiting, ${pass.shape.DEFER} deferred (${exhausted.length} exhausted on unchanged evidence), ${pass.shape.REJECT} rejected, ${handoff.handed.length} handed to planning (${handoff.withheld.length} withheld); ${audit.length} audited, ${reopened.length} reopened`,
    detail: {
      ...record,
      cutBecause: pass.cutBecause,
      capacity: inputs.capacity,
      reopened,
      reopenedWhy: reopenWhy.filter((r) => reopened.includes(r.id)),
      auditedReconsidered: audited,
      intent: header,
      withheld: handoff.withheld,
      handoffHeld: handoff.held,
      // What planning reads per handed-over opening: its readiness stage and which links are estimates or unknown.
      handoff: handoff.stages,
      work,
      exhausted,
      exhaustionLifted: inputs.exhaustion.lifted,
      terms: inputs.terms,
      correctedFrom: corrected ? prevIntent : undefined,
    } as unknown as Record<string, unknown>,
    actorRef: 'brain:research-funnel',
  });
  // Failure memory, MONITORING: passes that ready nothing new while rejected and deferred work grows (R29).
  const recent = (await workstreamEventsOfKind(goalId, FUNNEL_EVENT, SINCE_EVER, 10)).map((e) => ({ at: (e.detail as { at?: string }).at ?? e.createdAt, ready: ((e.detail['ready'] as string[] | undefined) ?? []), rejected: ((e.detail['rejected'] as unknown[] | undefined) ?? []), deferred: ((e.detail['deferred'] as unknown[] | undefined) ?? []) }));
  await memory.researchMonitoring(goalId, projectId, recent);
  await gate.bindArtifact('SPECIFICATION', `research:${goalId}`, [], intentId).catch(() => null);
  return { goalId, recorded: true, reason: corrected ? 'pass recorded under the corrected objective' : 'pass recorded', shape: pass.shape, reopened, audited, intent: header, handedOver: handoff.handed, withheld: handoff.withheld, corrected, handoff: handoff.stages, work, exhausted };
}

/** The goal's own words: what the referee reads to judge what a pass would optimize. Never another goal's. */
async function goalWords(goalId: string): Promise<string> {
  const row = await getDb().get<{ title: string | null; intent: string | null }>('SELECT title, intent FROM workstreams WHERE id = ?', [goalId]).catch(() => undefined);
  return [row?.title, row?.intent].filter(Boolean).join(' — ');
}

const REFEREE = 'the instruction referee';

/** A pass the referee held: recorded on the goal with its reason, nothing dispatched; re-judged when its inputs change. */
async function held(goalId: string, t: import('../intent/gate.ts').TransitionDecision, intentId: string, purpose: string | undefined): Promise<FunnelPassResult> {
  return holdPass(goalId, t.code, t.reason, intentId, t.intent, REFEREE, purpose);
}

/** The goal's latest referee hold that no recorded pass has followed, or null. */
async function openRefereeHold(goalId: string) {
  const [h] = await workstreamEventsOfKind(goalId, FUNNEL_HELD_EVENT, SINCE_EVER, 1);
  if (!h) return null;
  const by = h.detail['by'] as string | undefined;
  // Holds recorded before `by` was stamped: every hold but the goal-terms one came from the referee.
  if (by ? by !== REFEREE : h.detail['code'] === 'GOAL_TERMS_UNREADABLE') return null;
  const [p] = await workstreamEventsOfKind(goalId, FUNNEL_EVENT, SINCE_EVER, 1);
  if (p && p.createdAt >= h.createdAt) return null;
  return h;
}

/**
 * The same hold, asked again with nothing changed: the code, the governing intent's digest and the goal's words are
 * those of the open hold, and it is younger than `FUNNEL_HELD_RECHECK_MS`. Returned as held without asking the referee
 * (nothing is dispatched either way) and without appending another held event.
 */
async function unchangedHold(goalId: string, intentId: string, purpose: string, now: Date): Promise<FunnelPassResult | null> {
  const h = await openRefereeHold(goalId).catch(() => null);
  if (!h || typeof h.detail['purpose'] !== 'string' || h.detail['purpose'] !== purpose || h.detail['intentId'] !== intentId) return null;
  if (now.getTime() - Date.parse(h.createdAt) >= FUNNEL_HELD_RECHECK_MS) return null;
  const { governing } = await import('../intent/gate.ts');
  const g = await governing(intentId).catch(() => null);
  const was = (h.detail['intent'] as { digest?: string } | null)?.digest;
  if (!g || !was || g.digest !== was) return null;
  const code = (h.detail['code'] as string | null) ?? null;
  const reason = `held by ${REFEREE}: ${code}: unchanged since ${h.createdAt}; reassessed when the goal's words or the governing intent change (or after ${FUNNEL_HELD_RECHECK_MS / 3_600_000} h)`;
  return { goalId, recorded: false, reason, held: { code, reason: (h.detail['reason'] as string | null) ?? null }, intent: h.detail['intent'] };
}

/** Whether the goal's open referee hold would be returned unchanged by its next pass (nothing to re-judge yet). */
async function heldUnchanged(goalId: string, now: Date): Promise<boolean> {
  const gate = await import('../intent/gate.ts');
  return !!(await unchangedHold(goalId, gate.RESEARCH_INTENT, await goalWords(goalId), now).catch(() => null));
}

/**
 * A pass the referee had held is now admitted: the held subject was corrected (its words, its terms or the governing
 * intent changed) and the work resumes. The hold's INTENT_REFEREE investigation for this goal gets its REPAIRED and
 * RESUMED rows, once per hold; VERIFIED stays with the failure memory's own check. Without them the investigation
 * reads as an ENGINEERING_REPAIR nobody delivered.
 */
async function closeRefereeHold(goalId: string, projectId: string, header: import('../../domain/instructionFidelity.ts').IntentHeader): Promise<void> {
  const h = await openRefereeHold(goalId);
  if (!h) return;
  const { recordFailureEvent, hasFailureEventFor } = await import('../../repos/failureMemory.ts');
  const workRef = `research:${goalId}:held:${h.id}`;
  if (await hasFailureEventFor('REPAIRED', 'research_funnel', workRef)) return;
  const inv = await getDb().get<{ id: string }>(
    `SELECT id FROM failure_events WHERE kind = 'INVESTIGATION' AND goal_id = ? AND failure_code = 'INTENT_REFEREE' AND operation = 'research_funnel' LIMIT 1`,
    [goalId],
  );
  if (!inv) return;
  const base = { mechanismId: 'M-INSTRUCTION-DRIFT', cycle: 'RESEARCH' as const, entryPoint: 'ASSIGNMENT', checkId: 'INTENT_REFEREE', goalId, projectId, operation: 'research_funnel', failureCode: 'INTENT_REFEREE', workRef };
  const code = String(h.detail['code'] ?? 'DIVERGES');
  await recordFailureEvent({ ...base, kind: 'REPAIRED', evidenceRef: `workstream_events ${h.id}`, detail: `the research pass held at ${h.createdAt} (${code}) was corrected: the instruction referee now admits it under ${header.intentId} v${header.version}` });
  await recordFailureEvent({ ...base, kind: 'RESUMED', detail: `research on the goal resumed after the ${code} hold of ${h.createdAt}` });
}

/** A held pass, recorded on the goal with its code and reason (`FUNNEL_HELD_EVENT`); nothing is dispatched. */
async function holdPass(goalId: string, code: string | null, reason: string | null, intentId: string, intent: unknown, by = 'its own checks', purpose?: string): Promise<FunnelPassResult> {
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: FUNNEL_HELD_EVENT,
    summary: `Research funnel held by ${by}: ${code}: ${(reason ?? '').slice(0, 300)}`,
    detail: { code, reason, intentId, intent, by, ...(purpose !== undefined ? { purpose } : {}), at: new Date().toISOString() } as Record<string, unknown>,
    actorRef: 'brain:research-funnel',
  }).catch(() => null);
  return { goalId, recorded: false, reason: `held by ${by}: ${code}: ${reason}`, held: { code, reason }, intent };
}

/** Record once that a goal's earlier research answered a superseded (or no) objective; its rows stay as history. */
async function recordCorrection(goalId: string, projectId: string, from: unknown, to: import('../../domain/instructionFidelity.ts').IntentHeader, supersededAt: string): Promise<void> {
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: FUNNEL_CORRECTED_EVENT,
    summary: `Research resumed under ${to.intentId} v${to.version}: the previous pass (${supersededAt}) answered ${from ? `${(from as { intentId?: string }).intentId} v${(from as { version?: number }).version}` : 'no stamped objective'}; its conclusions are re-derived, not carried`,
    detail: { from, to, supersededPassAt: supersededAt },
    actorRef: 'brain:research-funnel',
  }).catch(() => null);
  try {
    const { recordFailureEvent } = await import('../../repos/failureMemory.ts');
    await recordFailureEvent({ mechanismId: 'M-INSTRUCTION-DRIFT', kind: 'INVALIDATED', cycle: 'RESEARCH', entryPoint: 'MONITORING', checkId: 'INTENT_SUPERSEDED', goalId, projectId, operation: 'research_funnel', failureCode: 'STALE_INTENT', resourceRef: `research:${goalId}:pass:${supersededAt}`, workRef: `research:${goalId}`, detail: `the research pass of ${supersededAt} answered ${from ? JSON.stringify(from).slice(0, 200) : 'no stamped objective'}; ${to.intentId} v${to.version} governs; its conclusions are re-derived` });
  } catch (error) {
    console.warn(`research funnel: recording a correction for ${goalId}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
}

/**
 * The qualification → planning handoff, held to its checks before it happens. Returns what is handed over and what is
 * withheld, each with why. A referee that refuses or cannot answer holds the whole handoff (nothing is handed over).
 */
export async function handoffTransition(goalId: string, projectId: string, ready: readonly string[], intentId: string): Promise<{ handed: string[]; withheld: { id: string; why: string }[]; held: string | null; stages: HandoffStage[] }> {
  if (!ready.length) return { handed: [], withheld: [], held: null, stages: [] };
  const rows = await getDb().all<{ id: string; payer: string | null; mechanism: string | null }>(`SELECT id, payer, mechanism FROM cash_opportunities WHERE id IN (${ready.map(() => '?').join(',')})`, [...ready]).catch(() => [] as { id: string; payer: string | null; mechanism: string | null }[]);
  // A payer answered by a gated claim is a card fact beside a blank column (`applyValidationAnswers`); it is a payer.
  const payerFacts = new Set(
    (await getDb().all<{ opportunity_id: string; value: string | null }>(`SELECT opportunity_id, value FROM cash_card_facts WHERE field = 'payer' AND kind <> 'RECOMMENDATION' AND opportunity_id IN (${ready.map(() => '?').join(',')})`, [...ready]).catch(() => [] as { opportunity_id: string; value: string | null }[]))
      .filter((f) => String(f.value ?? '').trim())
      .map((f) => f.opportunity_id),
  );
  const withheld: { id: string; why: string }[] = [];
  const eligible: string[] = [];
  for (const id of ready) {
    const r = rows.find((x) => x.id === id);
    if (!r) withheld.push({ id, why: 'its row cannot be read: not handed over' });
    else if (!r.payer?.trim() && !payerFacts.has(id)) withheld.push({ id, why: 'no payer is established or marked unknown: a signal, not a qualified opportunity' });
    else if (!r.mechanism?.trim()) withheld.push({ id, why: 'no transaction mechanism: a signal, not a qualified opportunity' });
    else eligible.push(id);
  }
  if (!eligible.length) return { handed: [], withheld, held: null, stages: [] };
  const gate = await import('../intent/gate.ts');
  const t = await gate.transition(
    { cycle: 'RESEARCH', entryPoint: 'COMPLETION', stage: 'COMPLETION', operation: 'plan_handoff', goalId, projectId },
    { kind: 'RESEARCH_HANDOFF', subject: 'RESEARCH_OUTCOME', evidence: eligible.slice(0, 20).map((i) => ({ kind: 'SOURCED_FACT' as const, ref: `opening ${i} READY on its evidence card` })), producer: 'research funnel handoff' },
    intentId,
  );
  if (!t.allowed) return { handed: [], withheld: [...withheld, ...eligible.map((id) => ({ id, why: `handoff held by the instruction referee: ${t.code}: ${t.reason}` }))], held: `${t.code}: ${t.reason}`, stages: [] };
  /*
   * What is handed over says which readiness stage it is at (audit F-05): SUPPORTED only when the core links (payer,
   * offer and price, fulfilment, payment) are ESTABLISHED from sourced facts; otherwise EXPLORATORY, with each ESTIMATE and UNKNOWN link listed, so
   * planning may explore it but never reads an estimate as established. A model that cannot be read is EXPLORATORY
   * with every link unknown — never presented as supported.
   */
  const latest = (await readingsOf(goalId).catch(() => []))[0] ?? null;
  const models = await modelsFor(eligible, latest).catch(() => []);
  const stages = eligible.map((id) => {
    const m = models.find((x) => x.opportunityId === id);
    const l = handoffLinks(m ?? { opportunityId: id, title: '', dimensions: [], readiness: null });
    return { opportunityId: id, stage: l.stage, established: l.establishedLinks, estimate: l.estimate, unknown: l.unknown, core: l.core };
  });
  return { handed: eligible, withheld, held: null, stages };
}

/** What a handed-over opening carries into planning: its readiness stage and the links that are not established. */
export interface HandoffStage {
  opportunityId: string;
  /** `readinessStage(...)` over the opening's engine card: the same reading planning and `markReady` make. */
  stage: ReadinessStage;
  /** The eleven descriptive links (detail; they do not decide the stage). */
  established: string[];
  estimate: string[];
  unknown: string[];
  /** The core links behind the stage, as `readinessStage` read them (estimated and unknown). */
  core: { estimates: string[]; unknowns: string[] };
}

/** The Russell pass: every live targeted goal whose last funnel pass is older than the interval. */
export async function researchFunnelTick(now: Date = new Date(), maxGoals = 3): Promise<FunnelPassResult[]> {
  if (now.getTime() - lastTickAt < FUNNEL_TICK_EVERY_MS) return [];
  lastTickAt = now.getTime();
  const goals = await getDb().all<{ id: string }>(
    `SELECT id FROM workstreams WHERE target_project_id IS NOT NULL AND archived_at IS NULL AND cancelled_at IS NULL AND paused_at IS NULL ORDER BY id`,
  );
  const due: Array<{ id: string; last: number }> = [];
  for (const g of goals) {
    // A held pass spaces the next one like a recorded pass does: a held goal (which records no pass) would otherwise be
    // due every tick, re-asked unchanged and always sorted first, taking the slots of goals that can make progress.
    const last = (await workstreamEventsOfKind(g.id, FUNNEL_EVENT, SINCE_EVER, 1))[0];
    const lastHeld = (await workstreamEventsOfKind(g.id, FUNNEL_HELD_EVENT, SINCE_EVER, 1))[0];
    const lastMs = Math.max(last ? Date.parse(last.createdAt) : 0, lastHeld ? Date.parse(lastHeld.createdAt) : 0);
    if (now.getTime() - lastMs < FUNNEL_EVERY_MS) continue;
    // An unchanged referee hold appends no event, so its age alone would make the goal due on every tick for the whole
    // recheck interval, sorted first (oldest) and taking a slot from a goal that can progress. It is due again only when
    // its words or the governing intent changed, or after FUNNEL_HELD_RECHECK_MS — the same test the pass itself applies.
    if (lastHeld && (!last || lastHeld.createdAt > last.createdAt) && (await heldUnchanged(g.id, now))) continue;
    due.push({ id: g.id, last: lastMs });
  }
  const out: FunnelPassResult[] = [];
  for (const g of due.sort((a, b) => a.last - b.last).slice(0, maxGoals)) {
    try {
      out.push(await runResearchFunnel(g.id, now));
    } catch (error) {
      // Failure memory, RECOVERY: a failed pass is investigated (familiar or not) and the other goals' passes go on;
      // the goal's next due pass resumes it with its recorded passes intact.
      const { reportFailure } = await import('../failureMemory/guard.ts');
      const inv = await reportFailure({ cycle: 'RESEARCH', entryPoint: 'RECOVERY', goalId: g.id, operation: 'research_funnel', message: String((error as Error)?.message ?? error) });
      out.push({ goalId: g.id, recorded: false, reason: `the pass failed (${inv?.classification ?? 'unclassified'}, ${inv?.route ?? 'not recorded'}): ${String((error as Error)?.message ?? error).slice(0, 200)}` });
    }
  }
  return out;
}

/** The glass-ball research report for one goal (its project's research, its plan's readings). */
export async function researchReport(goalId: string, now: Date = new Date()) {
  const projectId = await goalProject(goalId);
  if (!projectId) throw new Error(`no goal ${goalId}`);
  const db = getDb();
  const [fragments, claims, opps, decisions, needs, readings, funnelEvents, sources, minutes] = await Promise.all([
    db.all<Record<string, unknown>>(
      `SELECT id, orchestration_id, question, status, queued_at, started_at, completed_at, accepted_at, block_cause, attempt, repair_reason FROM research_fragments WHERE project_id = ? ORDER BY queued_at DESC LIMIT 2000`,
      [projectId],
    ),
    db.all<Record<string, unknown>>(
      `SELECT c.id, c.fragment_id, c.claim, c.claim_type, c.accepted, c.contradiction_state, c.retrieval_state, c.valid_until, c.invalidated_by, c.invalidation_met_at, c.derived, c.source_url, c.evidence_excerpt, c.source_date, c.retrieved_at, c.primary_source, c.source_group, c.rejection_reason, c.opportunity_signal, c.monetization_method, c.created_at
         FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id WHERE o.project_id = ? ORDER BY c.created_at DESC LIMIT 5000`,
      [projectId],
    ),
    opportunitiesOf(projectId),
    decisionsOf(projectId),
    needsOf(projectId),
    readingsOf(goalId),
    workstreamEventsOfKind(goalId, FUNNEL_EVENT, SINCE_EVER, 50),
    db.all<Record<string, unknown>>(`SELECT source_key, status, consecutive_failures, last_error, last_success_at FROM knowledge_sources ORDER BY consecutive_failures DESC LIMIT 200`).catch(() => []),
    researchQuestionMinutes(now),
  ]);
  const allPasses = funnelEvents.map((e) => ({ ...(e.detail as unknown as FunnelPassRecord & { intent?: { digest?: string } | null }), at: (e.detail as { at?: string }).at ?? e.createdAt }));
  /*
   * Only passes made under the governing research objective count toward what is ready, the rate and the forecast
   * (research-system release 03 §4: after a correction, conflicting derived conclusions are invalidated and their history
   * kept). A pass stamped with another objective — or, before release 03, with none — stays listed as superseded history.
   */
  const gate = await import('../intent/gate.ts');
  const researchHeader = (await gate.intentHeaders(gate.RESEARCH_INTENT).catch(() => ({ governing: null }))).governing;
  const passes = allPasses.filter((p) => researchHeader && p.intent?.digest === researchHeader.digest);
  const supersededPasses = allPasses.length - passes.length;
  /*
   * A fragment's timing as its work items measured it: created (queued), leased (started), completed — the last
   * attempt's. Production, 2026-11-30: research_fragments rows carried no started/completed times, so the report read
   * 0 active minutes over 1,924 finished fragments; the queue is where the timing actually lives.
   */
  const timing = new Map<string, { queuedAt: string | null; startedAt: string | null; completedAt: string | null }>();
  const items = await db.all<{ fragment_id: string; created_at: string; leased_at: string | null; completed_at: string | null }>(
    `SELECT fragment_id, created_at, leased_at, completed_at FROM work_items WHERE project_id = ? AND fragment_id IS NOT NULL ORDER BY created_at ASC LIMIT 20000`,
    [projectId],
  );
  for (const it of items) {
    const prev = timing.get(it.fragment_id);
    timing.set(it.fragment_id, { queuedAt: prev?.queuedAt ?? it.created_at, startedAt: it.leased_at ?? prev?.startedAt ?? null, completedAt: it.completed_at ?? prev?.completedAt ?? null });
  }
  const { gpuReading } = await import('../planning/planningMeter.ts');
  const repairs = await db
    .all<Record<string, unknown>>(`SELECT weakness_key, decision, metric_key, baseline, result FROM improvement_candidates WHERE weakness_key LIKE 'RESEARCH:%' ORDER BY updated_at DESC LIMIT 20`)
    .catch(() => []);
  const meter = researchMeter({
    now: now.toISOString(),
    scope: { projectId, goalId },
    fragments: fragments.map((f): FragmentRow => ({ id: String(f['id']), orchestrationId: String(f['orchestration_id']), question: String(f['question'] ?? ''), status: String(f['status']), queuedAt: (f['queued_at'] as string | null) ?? timing.get(String(f['id']))?.queuedAt ?? null, startedAt: (f['started_at'] as string | null) ?? timing.get(String(f['id']))?.startedAt ?? null, completedAt: (f['completed_at'] as string | null) ?? timing.get(String(f['id']))?.completedAt ?? null, acceptedAt: (f['accepted_at'] as string | null) ?? null, blockCause: (f['block_cause'] as string | null) ?? null, attempt: n(f['attempt']), repairReason: (f['repair_reason'] as string | null) ?? null })),
    claims: claims.map((c): ClaimRow => ({ id: String(c['id']), fragment_id: (c['fragment_id'] as string | null) ?? null, claim: String(c['claim'] ?? ''), claim_type: String(c['claim_type'] ?? 'SOURCED_FACT'), accepted: n(c['accepted']), contradiction_state: String(c['contradiction_state'] ?? 'UNCHALLENGED'), retrieval_state: (c['retrieval_state'] as string | null) ?? null, valid_until: (c['valid_until'] as string | null) ?? null, invalidated_by: (c['invalidated_by'] as string | null) ?? null, invalidation_met_at: (c['invalidation_met_at'] as string | null) ?? null, derived: n(c['derived']), source_url: (c['source_url'] as string | null) ?? null, evidence_excerpt: (c['evidence_excerpt'] as string | null) ?? null, source_date: (c['source_date'] as string | null) ?? null, retrieved_at: (c['retrieved_at'] as string | null) ?? null, primary_source: n(c['primary_source']), source_group: (c['source_group'] as string | null) ?? null, rejection_reason: (c['rejection_reason'] as string | null) ?? null, opportunity_signal: (c['opportunity_signal'] as string | null) ?? null, monetization_method: (c['monetization_method'] as string | null) ?? null, created_at: String(c['created_at']) })),
    opportunities: opps,
    decisions,
    needs,
    sources: sources.map((s) => ({ sourceKey: String(s['source_key']), status: String(s['status']), consecutiveFailures: n(s['consecutive_failures']), lastError: (s['last_error'] as string | null) ?? null, lastSuccessAt: (s['last_success_at'] as string | null) ?? null })),
    // History is read whole (a malformed record stays a visible defect); readiness is counted below from `passes`.
    funnel: allPasses,
    readings,
    outcomes: outcomesOf(allPasses, opps, decisions, needs, minutes.median),
    gpu: ((g) => (g ? { ...g, status: g.status ?? 'UNKNOWN' } : null))(await gpuReading()),
    repairs: repairs.map((r) => {
      const before = json<{ value?: number | null } | null>(r['baseline'], null);
      const after = json<{ value?: number | null; after?: { value?: number | null } } | null>(r['result'], null);
      return { key: String(r['weakness_key']), state: String(r['decision'] ?? 'OPEN'), metric: String(r['metric_key'] ?? ''), before: before?.value ?? null, after: after?.after?.value ?? after?.value ?? null };
    }),
  });
  // Failure memory, COMPLETION: a time figure that reads zero over finished work is a producer/consumer break (R07).
  const memory = await import('../failureMemory/cycles.ts');
  const finished = fragments.filter((f) => f['completed_at'] || timing.get(String(f['id']))?.completedAt).length;
  await memory.researchReportHonest(goalId, [{ name: 'consumed.activeMinutes', value: meter.consumed.activeMinutes.value, activity: finished }]);
  const { listFailureEvents } = await import('../../repos/failureMemory.ts');
  const { failureMemoryReport } = await import('../../domain/failureMemory.ts');
  const failureMemory = failureMemoryReport(await listFailureEvents({ goalId, limit: 5000 }).catch(() => []), { cycle: 'RESEARCH', goalId });
  /*
   * Instruction fidelity (§128, research-system release 03): this report answers the research system's own objective.
   * What it may claim is judged, not asserted: one goal's report is one example, so it cannot claim the research system
   * works (P13), finished work is activity, not a benefit to the objective (P14), and completed research is never a plan
   * (P03). The verdicts are computed from the same policies the referee enforces; the report states them instead of
   * making the claim. The latest held pass and any correction are shown with their reasons.
   */
  const { judgeClaim } = await import('../../domain/instructionFidelity.ts');
  const researchIntent = await gate.governing(gate.RESEARCH_INTENT).catch(() => null);
  const systemClaim = judgeClaim(
    { kind: 'PROGRESS', subject: 'RESEARCH_OUTCOME', intent: researchHeader, evidence: [{ kind: 'ACTIVITY_COUNT', ref: `${finished} finished fragments` }, { kind: 'RESEARCH_COMPLETED', ref: 'research completed on this goal' }], producer: 'research report', scope: { system: true, examples: [goalId] } },
    researchIntent,
  );
  // This goal's own progress claim, judged by the shared gate (and recorded): handed-over openings under the governing
  // objective are an observed outcome; activity alone is refused as progress (P14) and the report then claims none.
  const handedNow = readyFromPasses(passes).map((r) => r.opportunityId);
  const progress = await gate.intentGate(
    { cycle: 'RESEARCH', entryPoint: 'COMPLETION', operation: 'research_report', goalId, projectId },
    { kind: 'PROGRESS', subject: 'RESEARCH_OUTCOME', evidence: handedNow.length ? handedNow.slice(0, 20).map((id) => ({ kind: 'OUTCOME_OBSERVED' as const, ref: `opening ${id} handed to planning under ${researchHeader?.intentId ?? '?'}` })) : [{ kind: 'ACTIVITY_COUNT' as const, ref: `${finished} finished fragments` }], producer: 'research report', scope: { system: false, examples: [goalId] } },
    gate.RESEARCH_INTENT,
  ).catch(() => null);
  const [lastHeld] = await workstreamEventsOfKind(goalId, FUNNEL_HELD_EVENT, SINCE_EVER, 1).catch(() => []);
  const corrections = await workstreamEventsOfKind(goalId, FUNNEL_CORRECTED_EVENT, SINCE_EVER, 5).catch(() => []);
  const intent = {
    ...(await gate.reportIntentBlock(goalId, gate.RESEARCH_INTENT)),
    researchCompletionIsAPlan: false,
    passesUnderGoverningObjective: passes.length,
    supersededPasses,
    lastHeld: lastHeld ? { at: lastHeld.createdAt, ...(lastHeld.detail as Record<string, unknown>) } : null,
    corrections: corrections.map((e) => ({ at: e.createdAt, summary: e.summary })),
    reportClaims: {
      systemWorks: { verdict: systemClaim.verdict, refusedBecause: systemClaim.violations.map((v) => `${v.code}: ${v.detail}`), setAside: systemClaim.setAside },
      goalProgress: progress ? { verdict: progress.verdict, handedOver: handedNow.length, refusedBecause: progress.violations.map((v) => `${v.code}: ${v.detail}`) } : { verdict: 'UNJUDGED', handedOver: handedNow.length, refusedBecause: ['the gate could not answer: no progress is claimed'] },
    },
  };
  const toolkit = await toolkitOf(projectId, now, { needs, decisions, claims: meter, timing, passes });
  /*
   * A refused progress claim is not displayed as progress (release 03 §3: "a report field … is not enforcement"):
   * when the gate refuses this goal's progress claim, or cannot answer, the forecast and the ready rate are withheld
   * with the refusal as their reason, instead of being shown beside a verdict that says they do not stand.
   */
  if (!progress || progress.verdict !== 'PASS') {
    const why = progress ? progress.violations.map((v) => `${v.code}: ${v.detail}`).join('; ') : 'the gate could not answer';
    const withheld = { value: null, kind: 'UNKNOWN', source: `withheld: this goal's progress claim was refused (${why.slice(0, 300)})` };
    const dr = (toolkit as { decisionReady?: Record<string, unknown> }).decisionReady;
    if (dr) Object.assign(dr, { perDayLast7: withheld, forecastDaysForAdvancing: withheld });
  }
  const models = await opportunityModels(meter, readings[0] ?? null);
  // The planning handoff (release 02, item 8): each opening ready for planning carries all eleven structural links,
  // each ESTABLISHED (a sourced fact), ESTIMATE or explicitly UNKNOWN — never silently assumed.
  const readyIds = new Set(meter.found.readyForPlanning.map((r) => r.opportunityId));
  const planningHandoff = models.filter((m) => readyIds.has(m.opportunityId)).map((m) => handoffLinks(m));
  return { ...meter, opportunityModels: models, failureMemory, toolkit, planningHandoff, intent };
}

/** Each opening the funnel found ready, once, at the first pass that found it so (pure). */
export function readyFromPasses(passes: ReadonlyArray<{ at: string; ready?: string[] }>): Array<{ opportunityId: string; at: string }> {
  const first = new Map<string, string>();
  for (const p of passes) for (const id of p.ready ?? []) if (!first.has(id) || Date.parse(p.at) < Date.parse(first.get(id)!)) first.set(id, p.at);
  return [...first].map(([opportunityId, at]) => ({ opportunityId, at }));
}

/**
 * The agent toolkit's part of the report (release 02, item 14), read from rows: SOURCE_READ and SAVED_SOURCE_CHANGED
 * project events, the open needs, the screening decisions, the claims and the card facts.
 */
async function toolkitOf(
  projectId: string,
  now: Date,
  ctx: { needs: NeedRow[]; decisions: DecisionRow[]; claims: unknown; timing: Map<string, { queuedAt: string | null; startedAt: string | null; completedAt: string | null }>; passes: FunnelPassRecord[] },
) {
  const { toolkitReading } = await import('../../domain/researchMeter.ts');
  const db = getDb();
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const events = await db
    .all<{ event_type: string; payload: string; created_at: string }>(
      `SELECT event_type, payload, created_at FROM project_events WHERE project_id = ? AND event_type IN ('SOURCE_READ', 'SAVED_SOURCE_CHANGED') AND created_at >= ? ORDER BY created_at DESC LIMIT 20000`,
      [projectId, since],
    )
    .catch(() => []);
  const reads = events.filter((e) => e.event_type === 'SOURCE_READ').map((e) => ({ at: e.created_at, ...json<Record<string, unknown>>(e.payload, {}) }));
  const changes = events
    .filter((e) => e.event_type === 'SAVED_SOURCE_CHANGED')
    .map((e) => {
      const p = json<Record<string, unknown>>(e.payload, {});
      return { at: e.created_at, urlKey: String(p['urlKey'] ?? ''), retained: (p['retained'] as string[]) ?? [], invalidated: (p['invalidated'] as string[]) ?? [], unjudged: (p['unjudged'] as string[]) ?? [], reopened: (p['reopened'] as Array<{ opportunityId: string }>) ?? [] };
    });
  const claimRows = await db
    .all<Record<string, unknown>>(
      `SELECT c.accepted, c.contradiction_state FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id WHERE o.project_id = ? ORDER BY c.created_at DESC LIMIT 5000`,
      [projectId],
    )
    .catch(() => []);
  const facts = await db
    .all<{ opportunity_id: string; field: string }>(
      `SELECT f.opportunity_id, f.field FROM cash_card_facts f JOIN research_claims c ON c.id = f.claim_id WHERE f.project_id = ? AND f.kind = 'EVIDENCE' AND c.accepted = 1 AND c.invalidation_met_at IS NULL`,
      [projectId],
    )
    .catch(() => []);
  const answered = new Map<string, Set<string>>();
  for (const f of facts) answered.set(f.opportunity_id, (answered.get(f.opportunity_id) ?? new Set()).add(f.field));
  const latest = ctx.passes[0];
  const decisionValue = new Map<string, number>((latest?.advanced ?? []).map((a) => [a.id, a.decisionValue] as [string, number]));
  // Readiness is what the funnel records (a pass's `ready` list), not a screening verdict — screening says PRIORITIZE,
  // HOLD or REJECT and never READY. Each opening counts once, at the first pass that found it ready (production,
  // 2026-12-01: the verdict read gave 0 beside a report listing one opening ready for planning).
  const ready = readyFromPasses(ctx.passes);
  const taskMinutes = [...ctx.timing.values()]
    .filter((t) => t.startedAt && t.completedAt)
    .map((t) => (Date.parse(t.completedAt!) - Date.parse(t.startedAt!)) / 60_000)
    .filter((m) => Number.isFinite(m) && m >= 0);
  return toolkitReading({
    now: now.toISOString(),
    reads: reads as never,
    changes,
    needs: ctx.needs,
    decisions: ctx.decisions,
    claims: claimRows.map((c) => ({ accepted: Number(c['accepted'] ?? 0), contradiction_state: String(c['contradiction_state'] ?? 'UNCHALLENGED') })) as never,
    decisionValue,
    answered,
    ready,
    taskMinutes,
  });
}

/**
 * §8: the structured model of the opportunities planning reads now — those ready for planning and those the funnel
 * is advancing — each dimension read off its engine card, with how it scales from the plan's allocation. Bounded so
 * the report stays readable; every other opening's model is the same read on demand.
 */
/** The eleven links (release 02, item 8) read from an opportunity model's own dimensions. */
const LINK_DIMENSIONS: ReadonlyArray<[string, string[]]> = [
  ['payer', ['payer']],
  ['reachable buyer', ['access']],
  ['problem and demand', ['why']],
  ['capture mechanism', ['monetize']],
  ['offer and price', ['payment']],
  ['market volume', ['capacity']],
  ['acquisition path', ['acquisition']],
  ['fulfilment', ['fulfilment']],
  ['costs and capacity', ['costs', 'capital']],
  ['payment and settlement', ['timeToPayment']],
  ['obligations and exposure', ['obligations', 'exposure']],
];

/**
 * The readiness stages a handoff states (research-system release 04, F-05). EXPLORATORY: ready for exploratory planning,
 * with every ESTIMATE and UNKNOWN link listed explicitly — useful work for planning before every commercial uncertainty
 * is gone. SUPPORTED: every core link ESTABLISHED from a sourced fact. An estimate never counts as established.
 */
import type { OpeningReadiness, ReadinessStage } from '../../domain/openingReadiness.ts';
export type { ReadinessStage };
export type LinkStatus = 'ESTABLISHED' | 'ESTIMATE' | 'UNKNOWN';
/**
 * One definition of the stages for both glass balls (audit F-05): the stage is `readinessStage(...)` over the opening's
 * engine card entries (`cashEngineCard(...).entries`) — exactly what planning (`readinessOfCard` in sessionPlanning.ts)
 * and `markReady` read — passed in as `model.readiness`. The eleven links below are read from the opportunity model's
 * dimensions and listed as descriptive detail only; they never decide the stage, so one opening cannot be SUPPORTED in
 * one reader and EXPLORATORY in the other. A model with no readiness reading (its card could not be read) is EXPLORATORY.
 */
export function handoffLinks(model: { opportunityId: string; title: string; dimensions: Array<{ key: string; status: string; resolveBy: string | null }>; readiness: OpeningReadiness | null }) {
  const byKey = new Map(model.dimensions.map((d) => [d.key, d]));
  const links = LINK_DIMENSIONS.map(([link, keys]) => {
    const dims = keys.map((k) => byKey.get(k)).filter((d): d is NonNullable<typeof d> => Boolean(d));
    const status: LinkStatus = dims.length === 0 || dims.some((d) => d.status === 'UNKNOWN') ? 'UNKNOWN' : dims.every((d) => d.status === 'FACT') ? 'ESTABLISHED' : 'ESTIMATE';
    return { link, status, resolveBy: dims.find((d) => d.status !== 'FACT')?.resolveBy ?? null };
  });
  const of = (s: LinkStatus) => links.filter((l) => l.status === s).map((l) => l.link);
  const establishedLinks = of('ESTABLISHED');
  const stage: ReadinessStage = model.readiness?.stage ?? 'EXPLORATORY';
  const core = { estimates: [...(model.readiness?.estimates ?? [])] as string[], unknowns: model.readiness ? ([...model.readiness.unknowns] as string[]) : ['PAYER', 'OFFER_AND_PRICE', 'FULFILMENT', 'PAYMENT'] };
  return {
    opportunityId: model.opportunityId,
    title: model.title,
    stage,
    core,
    links,
    establishedLinks,
    estimate: of('ESTIMATE'),
    unknown: of('UNKNOWN'),
    established: establishedLinks.length,
    stageMeans: model.readiness
      ? `${model.readiness.summary}${of('ESTIMATE').length + of('UNKNOWN').length ? `; of the eleven links, ${of('ESTIMATE').length} rest on estimates and ${of('UNKNOWN').length} are unknown, listed` : ''}`
      : 'ready for exploratory planning only: its card could not be read, so no core link is established',
  };
}

/** The structured model of each opening (its engine card read as dimensions), with the plan's allocation scale. */
async function modelsFor(ids: readonly string[], reading: PlanReadingRecord | null) {
  if (ids.length === 0) return [];
  const { getOpportunity } = await import('../../repos/cashPortfolio.ts');
  const { cardFactsForMany } = await import('../../repos/cashCardFacts.ts');
  const { cashEngineCard } = await import('../cash/engineCard.ts');
  const { opportunityModelOf } = await import('../../domain/opportunityModel.ts');
  const { engineCardReadiness } = await import('../cash/engineCard.ts');
  const facts = await cardFactsForMany([...ids]);
  const levels = new Map(((reading?.allocation?.['levels'] as Array<{ id: string; level: number; units: number; value: { low: number; high: number }; curve: string; limitedBy: string }> | undefined) ?? []).map((l) => [l.id, l]));
  const out = [];
  for (const id of ids) {
    const opportunity = await getOpportunity(id);
    if (!opportunity) continue;
    const card = cashEngineCard({ opportunity, facts: facts.get(id) ?? [] });
    // The readiness stage from the same card entries planning reads (`readinessOfCard`): one definition (F-05).
    out.push({ title: opportunity.title, ...opportunityModelOf(id, card.entries, levels.get(id) ?? null), readiness: engineCardReadiness(card, opportunity.currency) });
  }
  return out;
}

async function opportunityModels(meter: ReturnType<typeof researchMeter>, reading: PlanReadingRecord | null) {
  const ids = [...new Set([...meter.found.readyForPlanning.map((r) => r.opportunityId), ...meter.researching.why.map((w) => w.opportunityId)])].slice(0, 12);
  return modelsFor(ids, reading);
}
