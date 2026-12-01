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
import { getDb } from '../../db/database.ts';
import { recordWorkstreamEvent, workstreamEventsOfKind } from '../../repos/register.ts';
import { auditSample, reconsiderDeferred, runFunnel, type FunnelCandidate, type FunnelPass, type FunnelQuestion, type ScreeningOutcome } from '../../domain/researchFunnel.ts';
import { researchMeter, type ClaimRow, type DecisionRow, type FragmentRow, type FunnelPassRecord, type NeedRow, type OpportunityRow, type PlanReadingRecord } from '../../domain/researchMeter.ts';

export const FUNNEL_EVENT = 'RESEARCH_FUNNEL_PASS';
/** A pass the instruction referee held before dispatch (the reason is in its detail). */
export const FUNNEL_HELD_EVENT = 'RESEARCH_FUNNEL_HELD';
/** A goal's research resumed under a corrected objective; the superseded pass is history. */
export const FUNNEL_CORRECTED_EVENT = 'RESEARCH_FUNNEL_CORRECTED';
export const FUNNEL_EVERY_MS = 60 * 60_000;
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

async function opportunitiesOf(projectId: string): Promise<Array<OpportunityRow & { payer: string | null; priceCents: number | null; expiresAt: string | null }>> {
  const rows = await getDb().all<Record<string, unknown>>(
    `SELECT id, title, state, mechanism, industry, source, source_claim_id, duplicate_of_id, created_at, payer, price_cents, expires_at
       FROM cash_opportunities WHERE project_id = ? ORDER BY created_at DESC LIMIT 2000`,
    [projectId],
  );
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
  }));
}

async function decisionsOf(projectId: string): Promise<DecisionRow[]> {
  const rows = await getDb().all<Record<string, unknown>>(
    `SELECT id, opportunity_id, verdict, reason, detail, reopen_condition, decided_at FROM cash_decisions WHERE project_id = ? AND is_current = 1 ORDER BY decided_at DESC LIMIT 4000`,
    [projectId],
  );
  return rows.map((r) => ({ id: String(r['id']), opportunityId: String(r['opportunity_id']), verdict: String(r['verdict']), reason: String(r['reason']), detail: (r['detail'] as string | null) ?? null, reopenCondition: (r['reopen_condition'] as string | null) ?? null, decidedAt: String(r['decided_at']) }));
}

async function needsOf(projectId: string): Promise<NeedRow[]> {
  const rows = await getDb().all<Record<string, unknown>>(
    `SELECT id, opportunity_id, request_key, state, blocked_action, created_at, resolved_at FROM cash_needs WHERE project_id = ? ORDER BY created_at DESC LIMIT 4000`,
    [projectId],
  );
  return rows.map((r) => ({ id: String(r['id']), opportunityId: (r['opportunity_id'] as string | null) ?? null, requestKey: (r['request_key'] as string | null) ?? null, state: String(r['state']), blockedAction: String(r['blocked_action'] ?? ''), createdAt: String(r['created_at']), resolvedAt: (r['resolved_at'] as string | null) ?? null }));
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

export interface FunnelInputs {
  candidates: FunnelCandidate[];
  capacity: { minutes: number; planningSlots: number; medianQuestionMinutes: number | null; unfamiliarUsefulShare: number | null };
  outcomes: ScreeningOutcome[];
  previous: FunnelPassRecord | null;
}

/** Build the funnel's inputs for one goal from rows. */
export async function funnelInputs(goalId: string, now: Date = new Date()): Promise<FunnelInputs | null> {
  const projectId = await goalProject(goalId);
  if (!projectId) return null;
  const [opps, decisions, needs, readings, minutes, history] = await Promise.all([
    opportunitiesOf(projectId),
    decisionsOf(projectId),
    needsOf(projectId),
    readingsOf(goalId),
    researchQuestionMinutes(now),
    workstreamEventsOfKind(goalId, FUNNEL_EVENT, SINCE_EVER, 50),
  ]);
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
  const nowMs = now.getTime();
  const candidates: FunnelCandidate[] = opps
    .filter((o) => LIVE.includes(o.state) && !o.duplicateOfId)
    .map((o) => {
      const d = decisionOf.get(o.id);
      const b = bounds.get(o.id);
      const value = b ? { low: b.low, high: b.high } : { low: null, high: o.priceCents };
      const fit: FunnelCandidate['fit'] = d?.verdict === 'REJECT' ? 'UNFIT' : d?.verdict === 'PRIORITIZE' ? 'FITS' : READY.has(o.state) ? 'FITS' : 'UNKNOWN';
      const questions = openNeeds
        .filter((x) => x.opportunityId === o.id)
        .map((x) => ({ id: x.id, text: x.blockedAction.slice(0, 200), costMinutes: null, resolves: resolvesOf(x), reusedBy: Math.max(0, (sameShape.get(shape(x)) ?? 1) - 1) }));
      const closes = o.expiresAt ? (Date.parse(o.expiresAt) - nowMs) / 86_400_000 : null;
      return {
        id: o.id,
        signature: [o.payer ?? '', o.title, o.mechanism ?? '', o.industry ?? ''].join('|'),
        title: o.title,
        mechanisms: o.mechanism ? [o.mechanism] : [],
        markets: [],
        value,
        fit,
        unfitBecause: d?.verdict === 'REJECT' ? `${d.reason}${d.detail ? `: ${d.detail.slice(0, 160)}` : ''}` : null,
        evidence: READY.has(o.state) ? 'STRONG' : o.state === 'EVIDENCE_CARD' ? 'MODERATE' : d?.verdict === 'PRIORITIZE' ? 'WEAK' : 'NONE',
        questions,
        closesInDays: closes !== null && Number.isFinite(closes) ? closes : null,
        familiar: provenMechanisms.has(o.mechanism ?? ''),
        method: o.source ?? 'UNKNOWN',
        stage: READY.has(o.state) ? 'READY_FOR_PLANNING' : o.state === 'EVIDENCE_CARD' ? 'MODELED' : questions.length > 0 ? 'INVESTIGATING' : d ? 'SCREENED' : 'SIGNAL',
      } satisfies FunnelCandidate;
    });
  const passes = history.map((e) => e.detail as unknown as FunnelPassRecord & { at?: string }).map((d, i) => ({ ...d, at: d.at ?? history[i]!.createdAt }));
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
    previous: passes[0] ?? null,
  };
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
    /** Probe seams (Admin `research intent probe`): judge the pass against another objective, purpose or carried header. */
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
  const ctx = { cycle: 'RESEARCH' as const, entryPoint: 'ASSIGNMENT' as const, stage: 'BEFORE_WORK' as const, operation: 'research_funnel', goalId, projectId };
  const dispatch = await gate.transition(
    ctx,
    { kind: 'DISPATCH', subject: 'RESEARCH_OUTCOME', evidence: [{ kind: 'SOURCED_FACT', ref: `goal ${goalId}: its stored words and terms` }], producer: 'research funnel', ...(deps.carries !== undefined ? { intent: deps.carries } : {}) },
    intentId,
    { kind: 'RESEARCH', ref: `research:${goalId}:funnel`, optimizes: milestoneOf(purpose), ...(deps.carries !== undefined ? { carries: deps.carries } : {}) },
  );
  if (!dispatch.allowed) return held(goalId, dispatch, intentId);
  const header = dispatch.intent!;
  const inputs = await funnelInputs(goalId, now);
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
  const deferredBefore = (previous?.deferred ?? []).map((d) => ({ id: d.id, valueHigh: inputs.candidates.find((c) => c.id === d.id)?.value.high ?? null }));
  const changed = new Set(inputs.candidates.filter((c) => previous && !previous.deferred.some((d) => d.id === c.id) && !previous.rejected.some((r) => r.id === c.id)).map((c) => c.id));
  const reopen = reconsiderDeferred(deferredBefore, { cut: pass.cut, changedIds: changed }).map((r) => r.id);
  const reconsider =
    deps.reconsider ??
    (async (p: string, o: string, ref: string) => {
      const { requestReconsideration } = await import('../../repos/cashReconsideration.ts');
      return requestReconsideration({ projectId: p, opportunityId: o, changeRef: ref });
    });
  const reopened: string[] = [];
  for (const id of reopen) if (await reconsider(projectId, id, `funnel-reopen:${goalId}:${pass.cut ?? 'none'}`).catch(() => false)) reopened.push(id);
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
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: FUNNEL_EVENT,
    summary: `Research funnel: ${pass.shape.ADVANCE} advanced, ${pass.shape.WAIT} waiting, ${pass.shape.DEFER} deferred, ${pass.shape.REJECT} rejected, ${handoff.handed.length} handed to planning (${handoff.withheld.length} withheld); ${audit.length} audited, ${reopened.length} reopened`,
    detail: { ...record, cutBecause: pass.cutBecause, capacity: inputs.capacity, reopened, auditedReconsidered: audited, intent: header, withheld: handoff.withheld, handoffHeld: handoff.held, correctedFrom: corrected ? prevIntent : undefined } as unknown as Record<string, unknown>,
    actorRef: 'brain:research-funnel',
  });
  // Failure memory, MONITORING: passes that ready nothing new while rejected and deferred work grows (R29).
  const recent = (await workstreamEventsOfKind(goalId, FUNNEL_EVENT, SINCE_EVER, 10)).map((e) => ({ at: (e.detail as { at?: string }).at ?? e.createdAt, ready: ((e.detail['ready'] as string[] | undefined) ?? []), rejected: ((e.detail['rejected'] as unknown[] | undefined) ?? []), deferred: ((e.detail['deferred'] as unknown[] | undefined) ?? []) }));
  await memory.researchMonitoring(goalId, projectId, recent);
  await gate.bindArtifact('SPECIFICATION', `research:${goalId}`, [], intentId).catch(() => null);
  return { goalId, recorded: true, reason: corrected ? 'pass recorded under the corrected objective' : 'pass recorded', shape: pass.shape, reopened, audited, intent: header, handedOver: handoff.handed, withheld: handoff.withheld, corrected };
}

/** The goal's own words: what the referee reads to judge what a pass would optimize. Never another goal's. */
async function goalWords(goalId: string): Promise<string> {
  const row = await getDb().get<{ title: string | null; intent: string | null }>('SELECT title, intent FROM workstreams WHERE id = ?', [goalId]).catch(() => undefined);
  return [row?.title, row?.intent].filter(Boolean).join(' — ');
}

/** A pass the referee held: recorded on the goal with its reason, nothing dispatched; the next tick asks again. */
async function held(goalId: string, t: import('../intent/gate.ts').TransitionDecision, intentId: string): Promise<FunnelPassResult> {
  await recordWorkstreamEvent({
    workstreamId: goalId,
    kind: FUNNEL_HELD_EVENT,
    summary: `Research funnel held by the instruction referee: ${t.code}: ${(t.reason ?? '').slice(0, 300)}`,
    detail: { code: t.code, reason: t.reason, intentId, intent: t.intent, at: new Date().toISOString() },
    actorRef: 'brain:research-funnel',
  }).catch(() => null);
  return { goalId, recorded: false, reason: `held by the instruction referee: ${t.code}: ${t.reason}`, held: { code: t.code, reason: t.reason }, intent: t.intent };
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
export async function handoffTransition(goalId: string, projectId: string, ready: readonly string[], intentId: string): Promise<{ handed: string[]; withheld: { id: string; why: string }[]; held: string | null }> {
  if (!ready.length) return { handed: [], withheld: [], held: null };
  const rows = await getDb().all<{ id: string; payer: string | null; mechanism: string | null }>(`SELECT id, payer, mechanism FROM cash_opportunities WHERE id IN (${ready.map(() => '?').join(',')})`, [...ready]).catch(() => [] as { id: string; payer: string | null; mechanism: string | null }[]);
  const withheld: { id: string; why: string }[] = [];
  const eligible: string[] = [];
  for (const id of ready) {
    const r = rows.find((x) => x.id === id);
    if (!r) withheld.push({ id, why: 'its row cannot be read: not handed over' });
    else if (!r.payer?.trim()) withheld.push({ id, why: 'no payer is established or marked unknown: a signal, not a qualified opportunity' });
    else if (!r.mechanism?.trim()) withheld.push({ id, why: 'no transaction mechanism: a signal, not a qualified opportunity' });
    else eligible.push(id);
  }
  if (!eligible.length) return { handed: [], withheld, held: null };
  const gate = await import('../intent/gate.ts');
  const t = await gate.transition(
    { cycle: 'RESEARCH', entryPoint: 'COMPLETION', stage: 'COMPLETION', operation: 'plan_handoff', goalId, projectId },
    { kind: 'RESEARCH_HANDOFF', subject: 'RESEARCH_OUTCOME', evidence: eligible.slice(0, 20).map((i) => ({ kind: 'SOURCED_FACT' as const, ref: `opening ${i} READY on its evidence card` })), producer: 'research funnel handoff' },
    intentId,
  );
  if (!t.allowed) return { handed: [], withheld: [...withheld, ...eligible.map((id) => ({ id, why: `handoff held by the instruction referee: ${t.code}: ${t.reason}` }))], held: `${t.code}: ${t.reason}` };
  return { handed: eligible, withheld, held: null };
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
    const last = (await workstreamEventsOfKind(g.id, FUNNEL_EVENT, SINCE_EVER, 1))[0];
    const lastMs = last ? Date.parse(last.createdAt) : 0;
    if (now.getTime() - lastMs >= FUNNEL_EVERY_MS) due.push({ id: g.id, last: lastMs });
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

export function handoffLinks(model: { opportunityId: string; title: string; dimensions: Array<{ key: string; status: string; resolveBy: string | null }> }) {
  const byKey = new Map(model.dimensions.map((d) => [d.key, d]));
  const links = LINK_DIMENSIONS.map(([link, keys]) => {
    const dims = keys.map((k) => byKey.get(k)).filter((d): d is NonNullable<typeof d> => Boolean(d));
    const status = dims.length === 0 || dims.some((d) => d.status === 'UNKNOWN') ? 'UNKNOWN' : dims.every((d) => d.status === 'FACT') ? 'ESTABLISHED' : 'ESTIMATE';
    return { link, status, resolveBy: dims.find((d) => d.status !== 'FACT')?.resolveBy ?? null };
  });
  return { opportunityId: model.opportunityId, title: model.title, links, unknown: links.filter((l) => l.status === 'UNKNOWN').map((l) => l.link), established: links.filter((l) => l.status === 'ESTABLISHED').length };
}

async function opportunityModels(meter: ReturnType<typeof researchMeter>, reading: PlanReadingRecord | null) {
  const ids = [...new Set([...meter.found.readyForPlanning.map((r) => r.opportunityId), ...meter.researching.why.map((w) => w.opportunityId)])].slice(0, 12);
  if (ids.length === 0) return [];
  const { getOpportunity } = await import('../../repos/cashPortfolio.ts');
  const { cardFactsForMany } = await import('../../repos/cashCardFacts.ts');
  const { cashEngineCard } = await import('../cash/engineCard.ts');
  const { opportunityModelOf } = await import('../../domain/opportunityModel.ts');
  const facts = await cardFactsForMany(ids);
  const levels = new Map(((reading?.allocation?.['levels'] as Array<{ id: string; level: number; units: number; value: { low: number; high: number }; curve: string; limitedBy: string }> | undefined) ?? []).map((l) => [l.id, l]));
  const out = [];
  for (const id of ids) {
    const opportunity = await getOpportunity(id);
    if (!opportunity) continue;
    const card = cashEngineCard({ opportunity, facts: facts.get(id) ?? [] });
    out.push({ title: opportunity.title, ...opportunityModelOf(id, card.entries, levels.get(id) ?? null) });
  }
  return out;
}
