/**
 * The research operation's glass-ball report (research-system assignment §13–§14), extending the planning meter
 * (`planningCycle.ts`) rather than standing beside it: the same `Figure` kinds (MEASURED / DERIVED / FORECAST /
 * UNKNOWN), the same forecast machinery (`deadlinePlan.schedule` via `forecastCompletion`'s rule of ≥3 measured
 * samples), the same GPU reading.
 *
 * Pure. Every number is computed from rows the caller read and says which rows; nothing is estimated where nothing
 * was measured. It answers the owner's questions directly — what is being researched and why, what was found, what
 * was rejected and why, what may have been missed, time and money consumed, which methods produce useful
 * discoveries, where the bottleneck is, what stops each opportunity, what is ready for planning, which research
 * changed a plan, which combinations were considered and why one was chosen, what a repair improved, what remains
 * unresolved, and what more compute would accomplish.
 *
 * The identifier chain the report preserves: source (url) → claim (claim id) → discovery (opportunity id) →
 * screening decision (decision id) → investigation (need / fragment id) → opportunity → portfolio (plan reading id)
 * → plan (goal id) → commercial outcome (outcome / deal id).
 */
import { epistemicStatusOf, type ClaimEvidence, type EpistemicStatus } from './researchIntegrity.ts';
import { FUNNEL_STAGES, screeningPerformance, type FunnelStage, type ScreeningOutcome } from './researchFunnel.ts';
import { derived as derivedFigure, measured as measuredFigure, unknown as unknownFigure, type Figure } from './planningCycle.ts';

export interface FragmentRow {
  id: string;
  orchestrationId: string;
  question: string;
  status: string;
  queuedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  acceptedAt: string | null;
  blockCause: string | null;
  attempt: number;
  repairReason: string | null;
}

export interface ClaimRow extends ClaimEvidence {
  fragment_id: string | null;
  claim: string;
  rejection_reason: string | null;
  opportunity_signal: string | null;
  monetization_method: string | null;
  created_at: string;
}

export interface OpportunityRow {
  id: string;
  title: string;
  state: string;
  mechanism: string | null;
  industry: string | null;
  source: string | null;
  sourceClaimId: string | null;
  duplicateOfId: string | null;
  createdAt: string;
}

export interface DecisionRow {
  id: string;
  opportunityId: string;
  verdict: string;
  reason: string;
  detail: string | null;
  reopenCondition: string | null;
  decidedAt: string;
}

export interface NeedRow {
  id: string;
  opportunityId: string | null;
  requestKey: string | null;
  state: string;
  blockedAction: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SourceHealthRow {
  sourceKey: string;
  status: string;
  consecutiveFailures: number;
  lastError: string | null;
  lastSuccessAt: string | null;
}

export interface FunnelPassRecord {
  at: string;
  cut: number | null;
  shape: Record<string, number>;
  advanced: Array<{ id: string; question: string; decisionValue: number; exploration: boolean }>;
  deferred: Array<{ id: string; why: string; reopenWhen: string }>;
  rejected: Array<{ id: string; why: string }>;
  ready: string[];
  audit: string[];
  /** As recorded by the pass (`RESEARCH_FUNNEL_PASS` detail); absent on a record written before they were. */
  cutBecause?: string;
  capacity?: { minutes: number; planningSlots: number; medianQuestionMinutes: number | null; unfamiliarUsefulShare: number | null };
  reopened?: string[];
  auditedReconsidered?: string[];
}

export interface PlanReadingRecord {
  id: string;
  at: string;
  verdict: string;
  allocation: Record<string, unknown> | null;
  /** Opportunity ids the reading's chosen arrangement uses. */
  chosen: string[];
}

export interface ResearchMeterInput {
  now: string;
  scope: { projectId: string; goalId: string | null };
  fragments: FragmentRow[];
  claims: ClaimRow[];
  opportunities: OpportunityRow[];
  decisions: DecisionRow[];
  needs: NeedRow[];
  sources: SourceHealthRow[];
  funnel: FunnelPassRecord[];
  readings: PlanReadingRecord[];
  outcomes: ScreeningOutcome[];
  /** Spend by its window (planning-system correction 2026-12-01): the calendar day (UTC) and the rolling 24 h are different readings. */
  gpu: { status: string; usdPerHour: number | null; calendarDayUsd: number | null; rolling24h: { dollars: number; samples: number } | null; storageUsdPerMonth: number | null; source: string } | null;
  /** Research improvement candidates and their measured effect (improvement loop rows). */
  repairs: Array<{ key: string; state: string; metric: string; before: number | null; after: number | null }>;
}

const minutesBetween = (a: string | null, b: string | null) => (a && b ? Math.max(0, (Date.parse(b) - Date.parse(a)) / 60_000) : null);
const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
// The planning meter's figures: an unmeasured value is UNKNOWN, never a default.
const measured = (value: number | null, source: string, unit = 'count'): Figure => (value === null ? unknownFigure(unit, `${source} (nothing measured it)`) : measuredFigure(value, unit, source));
const derived = (value: number | null, source: string, unit = 'count'): Figure => (value === null ? unknownFigure(unit, `${source} (an input is unmeasured)`) : derivedFigure(value, unit, source));

const ACTIVE_FRAGMENT = new Set(['RUNNING', 'IN_PROGRESS', 'LEASED', 'QUEUED', 'PENDING', 'READY', 'REPAIRING']);
const DONE_FRAGMENT = new Set(['ACCEPTED', 'COMPLETED', 'SUCCEEDED']);

export function researchMeter(input: ResearchMeterInput) {
  const now = input.now;
  // ---- Claims: qualification, per claim.
  const statusCounts: Record<EpistemicStatus, number> = { OBSERVED: 0, VERIFIED: 0, CALCULATED: 0, INFERRED: 0, ESTIMATE: 0, ASSUMPTION: 0, UNKNOWN: 0, DISCREDITED: 0, OUTDATED: 0 };
  const groups = new Map<string, Set<string>>();
  for (const c of input.claims) if (c.accepted) groups.set(c.claim.trim().toLowerCase(), new Set([...(groups.get(c.claim.trim().toLowerCase()) ?? []), c.source_group ?? c.source_url ?? c.id]));
  const statusOf = new Map<string, EpistemicStatus>();
  for (const c of input.claims) {
    const s = epistemicStatusOf(c, now, { independentSources: groups.get(c.claim.trim().toLowerCase())?.size ?? 1 });
    statusOf.set(c.id, s);
    statusCounts[s] += 1;
  }
  const rejectedReasons = new Map<string, number>();
  for (const c of input.claims) if (!c.accepted && c.rejection_reason) rejectedReasons.set(c.rejection_reason.split(':')[0]!.slice(0, 60), (rejectedReasons.get(c.rejection_reason.split(':')[0]!.slice(0, 60)) ?? 0) + 1);
  // Unsupported entries: accepted claims whose status is not one a selection decision may rest on.
  const weakAccepted = input.claims.filter((c) => c.accepted && ['ASSUMPTION', 'ESTIMATE', 'INFERRED', 'UNKNOWN'].includes(statusOf.get(c.id)!)).length;
  const stale = input.claims.filter((c) => c.accepted && statusOf.get(c.id) === 'OUTDATED').length;
  const contested = input.claims.filter((c) => c.contradiction_state === 'CONTESTED').length;

  // ---- Fragments: what is being researched, time.
  const active = input.fragments.filter((f) => ACTIVE_FRAGMENT.has(f.status));
  const done = input.fragments.filter((f) => DONE_FRAGMENT.has(f.status) || f.completedAt);
  const activeMin = done.map((f) => minutesBetween(f.startedAt, f.completedAt)).filter((x): x is number => x !== null);
  const queueMin = input.fragments.map((f) => minutesBetween(f.queuedAt, f.startedAt)).filter((x): x is number => x !== null);
  const repairs = input.fragments.filter((f) => f.attempt > 1 || f.repairReason).length;
  const blocked = input.fragments.filter((f) => f.blockCause);
  const blockCauses = new Map<string, number>();
  for (const f of blocked) blockCauses.set(f.blockCause!, (blockCauses.get(f.blockCause!) ?? 0) + 1);
  const totalActive = activeMin.reduce((s, x) => s + x, 0);

  // ---- Opportunities: discovery → screening → ready.
  const byId = new Map(input.opportunities.map((o) => [o.id, o]));
  const currentDecision = new Map<string, DecisionRow>();
  for (const d of [...input.decisions].sort((a, b) => (a.decidedAt < b.decidedAt ? -1 : 1))) currentDecision.set(d.opportunityId, d);
  const latestFunnel = input.funnel.length ? [...input.funnel].sort((a, b) => (a.at < b.at ? 1 : -1))[0]! : null;
  const readyIds = new Set([...(latestFunnel?.ready ?? []), ...input.opportunities.filter((o) => o.state === 'READY').map((o) => o.id)]);
  const openNeedsByOpp = new Map<string, NeedRow[]>();
  for (const n of input.needs) if (n.state === 'OPEN' && n.opportunityId) openNeedsByOpp.set(n.opportunityId, [...(openNeedsByOpp.get(n.opportunityId) ?? []), n]);
  const stoppedBy = input.opportunities
    .filter((o) => !readyIds.has(o.id) && !o.duplicateOfId && !['ARCHIVED', 'DECLINED', 'EXECUTING', 'DELIVERING', 'COLLECTED'].includes(o.state))
    .map((o) => {
      const d = currentDecision.get(o.id);
      const needs = openNeedsByOpp.get(o.id) ?? [];
      return {
        opportunityId: o.id,
        title: o.title,
        state: o.state,
        stoppedBy: d && d.verdict !== 'PRIORITIZE' ? `${d.verdict}: ${d.reason}${d.detail ? ` — ${d.detail.slice(0, 160)}` : ''}` : needs.length ? `open research: ${needs.map((n) => n.blockedAction.slice(0, 80)).slice(0, 3).join('; ')}` : 'nothing recorded — awaiting the next funnel pass',
        reopenWhen: d?.reopenCondition ?? null,
      };
    })
    .slice(0, 50);
  const rejected = [...currentDecision.values()]
    .filter((d) => d.verdict === 'REJECT')
    .map((d) => ({ opportunityId: d.opportunityId, decisionId: d.id, title: byId.get(d.opportunityId)?.title ?? null, reason: d.reason, detail: d.detail, reopenWhen: d.reopenCondition }))
    .slice(0, 50);
  const mechanisms = new Map<string, number>();
  for (const o of input.opportunities) mechanisms.set(o.mechanism ?? 'UNSTATED', (mechanisms.get(o.mechanism ?? 'UNSTATED') ?? 0) + 1);

  // ---- Screening performance (measured outcomes only).
  const perf = screeningPerformance(input.outcomes);
  const useful = input.outcomes.filter((o) => o.outcome === 'USEFUL').length;
  const qualified = readyIds.size;

  // ---- Planning links: research that changed a plan, combinations considered.
  const sortedReadings = [...input.readings].sort((a, b) => (a.at < b.at ? -1 : 1));
  const planChanges: Array<{ readingId: string; at: string; added: string[]; removed: string[]; resolvedBefore: string[] }> = [];
  for (let i = 1; i < sortedReadings.length; i++) {
    const prev = new Set(sortedReadings[i - 1]!.chosen);
    const cur = new Set(sortedReadings[i]!.chosen);
    const added = [...cur].filter((x) => !prev.has(x));
    const removed = [...prev].filter((x) => !cur.has(x));
    if (added.length === 0 && removed.length === 0) continue;
    const window = [sortedReadings[i - 1]!.at, sortedReadings[i]!.at];
    const resolvedBefore = input.needs
      .filter((n) => n.resolvedAt && n.resolvedAt > window[0]! && n.resolvedAt <= window[1]! && (n.opportunityId === null || added.includes(n.opportunityId) || removed.includes(n.opportunityId) || (n.requestKey ?? '').includes('allocation')))
      .map((n) => n.id);
    planChanges.push({ readingId: sortedReadings[i]!.id, at: sortedReadings[i]!.at, added, removed, resolvedBefore });
  }
  const latestReading = sortedReadings[sortedReadings.length - 1] ?? null;

  // ---- Coverage and retrieval failures.
  const failingSources = input.sources.filter((s) => s.consecutiveFailures > 0 || s.status === 'FAILED');
  const retrievalStates = new Map<string, number>();
  for (const c of input.claims) {
    const r = c.retrieval_state ?? 'RETRIEVED';
    if (r !== 'RETRIEVED') retrievalStates.set(r, (retrievalStates.get(r) ?? 0) + 1);
  }

  // ---- Bottleneck: the stage holding the most work, by measured queue vs active time.
  const queueMedian = median(queueMin);
  const activeMedian = median(activeMin);
  const openResearchNeeds = input.needs.filter((n) => n.state === 'OPEN').length;
  const bottleneck =
    queueMedian !== null && activeMedian !== null
      ? queueMedian > activeMedian
        ? { stage: 'RESEARCH_QUEUE', why: `research waits a median ${queueMedian.toFixed(1)} min for a worker against ${activeMedian.toFixed(1)} min of work: capacity binds` }
        : { stage: 'RESEARCH_WORK', why: `research work takes a median ${activeMedian.toFixed(1)} min against ${queueMedian.toFixed(1)} min queued: the work itself binds` }
      : blocked.length > 0
        ? { stage: 'BLOCKED_SOURCES', why: `${blocked.length} fragments are blocked (${[...blockCauses.keys()].join(', ')})` }
        : { stage: 'UNKNOWN', why: 'no fragment has both queue and active times recorded in scope' };

  const throughputPerHour = totalActive > 0 ? (useful / (totalActive / 60)) : null;
  const gpuHourly = input.gpu?.usdPerHour ?? null;

  return {
    scope: input.scope,
    at: now,
    idChain: 'source(url) → claim(research_claims.id) → discovery(cash_opportunities.id) → screening decision(cash_decisions.id) → investigation(cash_needs.id / research_fragments.id) → opportunity → portfolio(goal_plan_readings.id) → plan(goal id) → outcome',
    funnel: {
      passes: input.funnel.length,
      latest: latestFunnel
        ? {
            at: latestFunnel.at,
            cut: latestFunnel.cut,
            cutBecause: latestFunnel.cutBecause ?? null,
            capacity: latestFunnel.capacity ?? null,
            shape: latestFunnel.shape,
            reopened: latestFunnel.reopened ?? [],
            auditedThroughReconsideration: latestFunnel.auditedReconsidered ?? [],
          }
        : null,
      note: latestFunnel ? null : 'no RESEARCH_FUNNEL_PASS recorded for this goal yet',
    },
    researching: {
      now: active.slice(0, 25).map((f) => ({ fragmentId: f.id, orchestrationId: f.orchestrationId, question: f.question.slice(0, 240), status: f.status })),
      why: latestFunnel
        ? latestFunnel.advanced.slice(0, 25).map((a) => ({ opportunityId: a.id, title: byId.get(a.id)?.title ?? null, question: a.question, decisionValue: a.decisionValue, exploration: a.exploration }))
        : [],
      openQuestions: openResearchNeeds,
    },
    found: {
      opportunities: input.opportunities.length,
      byMechanism: [...mechanisms.entries()].map(([mechanism, count]) => ({ mechanism, count })).sort((a, b) => b.count - a.count),
      readyForPlanning: [...readyIds].map((id) => ({ opportunityId: id, title: byId.get(id)?.title ?? null })).slice(0, 50),
      claims: { total: input.claims.length, accepted: input.claims.filter((c) => c.accepted).length, byStatus: statusCounts },
    },
    rejected: {
      claims: [...rejectedReasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 20),
      opportunities: rejected,
      deferred: latestFunnel?.deferred.slice(0, 30) ?? [],
    },
    mayHaveMissed: {
      auditedThisPass: latestFunnel?.audit ?? [],
      auditMissRate: derived(perf.auditMissRate, 'screening outcomes: audited rejections later found valuable', 'share'),
      note: perf.auditMissRate === null ? 'no rejection has been audited to an outcome yet; the funnel samples them each pass' : null,
    },
    integrity: {
      unsupportedAcceptedAsFact: measured(weakAccepted, 'accepted claims whose own status is assumption, estimate, inference or unknown'),
      staleAccepted: measured(stale, 'accepted claims past valid_until or invalidated'),
      contested: measured(contested, 'claims in a CONTESTED contradiction'),
    },
    consumed: {
      activeMinutes: measured(done.length ? totalActive : null, 'research_fragments started_at → completed_at', 'min'),
      medianQueueMinutes: measured(queueMedian, 'research_fragments queued_at → started_at', 'min'),
      repairs: measured(repairs, 'research_fragments with attempt > 1 or a repair reason'),
      gpu: input.gpu
        ? { status: input.gpu.status, usdPerHour: measured(input.gpu.usdPerHour, input.gpu.source, 'USD/h'), calendarDayUtcUsd: measured(input.gpu.calendarDayUsd, `${input.gpu.source}: since 00:00 UTC`, 'USD'), rolling24hUsd: measured(input.gpu.rolling24h && input.gpu.rolling24h.samples > 0 ? input.gpu.rolling24h.dollars : null, 'RUNPOD_POD price samples, last 24 h', 'USD'), storageUsdPerMonth: measured(input.gpu.storageUsdPerMonth, 'runpod configuration', 'USD/month') }
        : null,
      subscription: 'a flat invoice, never divided per research item (planning meter rule)',
    },
    efficiency: {
      minutesPerUsefulDiscovery: derived(perf.minutesPerUseful, 'screening outcomes', 'min'),
      usefulPerActiveHour: derived(throughputPerHour, 'useful outcomes ÷ active research hours', 'per h'),
      costPerQualifiedOpportunity:
        gpuHourly !== null && qualified > 0 && totalActive > 0
          ? derived((gpuHourly * totalActive) / 60 / qualified, 'GPU $/h × active research hours ÷ qualified opportunities (upper bound: GPU time is shared)', 'USD')
          : derived(null, 'needs a GPU rate, active research time and a qualified opportunity'),
      advancePrecision: derived(perf.advancePrecision, 'advanced discoveries that turned out useful', 'share'),
      verificationEffort: measured(input.claims.filter((c) => c.accepted && statusOf.get(c.id) === 'VERIFIED').length, 'claims independently corroborated'),
      reuse: measured(input.claims.filter((c) => c.accepted).length - groups.size, 'accepted claims restating an already-held finding (knowledge reused rather than re-derived)'),
    },
    methods: perf.byMethod,
    bottleneck,
    blockers: { byCause: [...blockCauses.entries()].map(([cause, count]) => ({ cause, count })), stoppedOpportunities: stoppedBy },
    coverage: {
      sourcesFailing: failingSources.slice(0, 20).map((s) => ({ source: s.sourceKey, failures: s.consecutiveFailures, lastError: s.lastError?.slice(0, 160) ?? null })),
      claimsUnretrieved: [...retrievalStates.entries()].map(([state, count]) => ({ state, count })),
      caveat: 'access to search results is not knowledge of a market: coverage lists what was read and what failed, never a share of the economy',
    },
    planning: {
      latestReading: latestReading ? { readingId: latestReading.id, at: latestReading.at, verdict: latestReading.verdict, chosen: latestReading.chosen, allocation: latestReading.allocation } : null,
      researchThatChangedThePlan: planChanges.slice(-10),
    },
    repairs: input.repairs,
    progress: {
      // Separate tracks; the economy is never a finite task with a completion percentage.
      assignments: { done: done.length, active: active.length, blocked: blocked.length },
      qualification: { ready: readyIds.size, stopped: stoppedBy.length },
      knowledge: { acceptedClaims: input.claims.filter((c) => c.accepted).length, distinctFindings: groups.size, note: 'coverage of the global economy has no denominator and is not expressed as a percentage' },
      reliability: { advancePrecision: perf.advancePrecision, auditMissRate: perf.auditMissRate },
    },
    moreCompute: moreComputeOf({ queueMedian, activeMedian, waiting: (latestFunnel?.shape['WAIT'] ?? 0), gpuHourly, activeMedianMin: activeMedian }),
  };
}

/**
 * What additional compute would accomplish, from measurements only: when research waits on capacity, the waiting
 * questions that one more worker clears per hour (60 / median active minutes) and its cost at the measured GPU rate.
 * When the work itself binds, more compute does not help and the report says so.
 */
export function moreComputeOf(x: { queueMedian: number | null; activeMedian: number | null; waiting: number; gpuHourly: number | null; activeMedianMin: number | null }) {
  if (x.activeMedianMin === null || x.activeMedianMin <= 0) return { kind: 'UNKNOWN' as const, answer: 'no completed research has measured its duration; the smallest calibration is three completed fragments of the same kind' };
  const perWorkerPerHour = 60 / x.activeMedianMin;
  if (x.waiting === 0 && (x.queueMedian ?? 0) <= x.activeMedianMin) return { kind: 'DERIVED' as const, answer: 'nothing waits on capacity: more compute would idle', perWorkerPerHour };
  const hoursToClear = x.waiting > 0 ? x.waiting / perWorkerPerHour : null;
  return {
    kind: 'DERIVED' as const,
    answer: `each additional worker answers about ${perWorkerPerHour.toFixed(1)} questions an hour (measured median ${x.activeMedianMin.toFixed(1)} min each)` + (hoursToClear !== null ? `; ${x.waiting} waiting questions take ${hoursToClear.toFixed(1)} worker-hours` : ''),
    perWorkerPerHour,
    waiting: x.waiting,
    costPerWorkerHourUsd: x.gpuHourly,
  };
}

// ------------------------------------------------------------------ the agent toolkit in the glass ball (release 02)

/** One saved-source read (a SOURCE_READ project event's payload). */
export interface SourceReadRow {
  at: string;
  from?: 'SAVED' | 'NETWORK' | 'UNREADABLE';
  chars?: number;
  changed?: boolean;
  workItemId?: string | null;
  /** A brain_fetch_source call's summary (one per call). */
  batch?: { asked: number; fromSaved: number; fromNetwork: number; unreadable: number; charsAvailable: number; charsReturned: number; payloadChars: number; elapsedMs: number; query: boolean; contradictions: number };
}

/** One SAVED_SOURCE_CHANGED project event's payload. */
export interface SourceChangeRow {
  at: string;
  urlKey: string;
  retained: string[];
  invalidated: string[];
  unjudged: string[];
  reopened: Array<{ opportunityId: string }>;
}

/** The eleven structural links an opening must establish (or state unknown) before it is qualified (release 02, item 8). */
export const QUALIFYING_LINKS: ReadonlyArray<{ link: string; phrases: RegExp }> = [
  { link: 'payer', phrases: /who pays|payer/i },
  { link: 'reachable buyer', phrases: /reach|access|channel/i },
  { link: 'problem and demand', phrases: /demand|buying evidence|problem/i },
  { link: 'capture mechanism', phrases: /capture|mechanism/i },
  { link: 'offer and price', phrases: /the price|offer/i },
  { link: 'market volume', phrases: /volume|how many/i },
  { link: 'acquisition path', phrases: /acquisition|conversion/i },
  { link: 'fulfilment', phrases: /fulfil|deliver/i },
  { link: 'costs and capacity', phrases: /cost|capacity|capital required/i },
  { link: 'payment and settlement', phrases: /payment arrives|settle|cash date/i },
  { link: 'obligations and exposure', phrases: /obligation|exposure|refund/i },
];

/**
 * The toolkit's part of the research report: what was read and from where, what the reads cost in context, what
 * changed under Brain's feet and what that moved, why each open question is worth asking, which link stops each held
 * opening, and when decision-ready openings can be expected. Every figure names its rows.
 */
export function toolkitReading(input: {
  now: string;
  reads: readonly SourceReadRow[];
  changes: readonly SourceChangeRow[];
  needs: readonly NeedRow[];
  decisions: readonly DecisionRow[];
  claims: readonly ClaimRow[];
  /** Decision value per opening from the latest funnel pass. */
  decisionValue: ReadonlyMap<string, number>;
  /** Fields of each opening already answered by an accepted, live claim (cash_card_facts). */
  answered: ReadonlyMap<string, ReadonlySet<string>>;
  /** Openings ready for planning, with when they became so. */
  ready: ReadonlyArray<{ opportunityId: string; at: string }>;
  /** Fragments' active minutes (completed work), for time per task. */
  taskMinutes: readonly number[];
  /**
   * When an opening entered each funnel stage, where a caller has the rows that record it. Absent, the stages the
   * other inputs date are read from them (SCREENED: the screening decision; INVESTIGATING: the first question raised
   * on the opening; READY_FOR_PLANNING: the first pass that found it ready) and the rest are UNKNOWN.
   */
  stageEntries?: ReadonlyArray<{ opportunityId: string; stage: FunnelStage; at: string }>;
  /** How many openings sit at each stage now, where a caller has counted them. */
  atStage?: Partial<Record<FunnelStage, number>>;
}) {
  const single = input.reads.filter((r) => !r.batch);
  const batches = input.reads.filter((r) => r.batch).map((r) => r.batch!);
  const saved = single.filter((r) => r.from === 'SAVED').length;
  const network = single.filter((r) => r.from === 'NETWORK').length;
  const unreadable = single.filter((r) => r.from === 'UNREADABLE').length;
  const charsRead = single.reduce((n, r) => n + (r.chars ?? 0), 0);
  const charsReturned = batches.reduce((n, b) => n + b.charsReturned, 0);
  const charsAvailable = batches.reduce((n, b) => n + b.charsAvailable, 0);
  const tasks = new Set(single.map((r) => r.workItemId).filter(Boolean)).size;
  const median = (xs: readonly number[]): number | null => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)]!;
  };
  // Open questions, each with the five things a question must say (release 02, item 5).
  const latestVerdict = new Map<string, DecisionRow>();
  for (const d of [...input.decisions].sort((a, b) => a.decidedAt.localeCompare(b.decidedAt))) latestVerdict.set(d.opportunityId, d);
  const open = input.needs.filter((n) => n.state === 'OPEN' || n.state === 'IN_PROGRESS' || n.state === 'QUEUED');
  const questions = open.map((n) => {
    const field = n.requestKey?.split(':')[2] ?? null;
    const verdict = n.opportunityId ? latestVerdict.get(n.opportunityId) : undefined;
    const value = n.opportunityId ? (input.decisionValue.get(n.opportunityId) ?? null) : null;
    const answered = n.opportunityId && field ? input.answered.get(n.opportunityId)?.has(field) === true : false;
    return {
      needId: n.id,
      opportunityId: n.opportunityId,
      link: field,
      decision: verdict ? `screening verdict ${verdict.verdict} (${verdict.reason}) can change when ${field ?? 'this'} is established` : n.opportunityId ? 'its first screening verdict waits on this' : null,
      expectedValue: value,
      whyEvidenceInsufficient: answered ? 'an accepted claim answers it: the question is moot and may be closed' : field ? `no accepted, live claim establishes ${field} for this opening` : n.blockedAction.slice(0, 160),
      directed: Boolean(n.opportunityId && field),
    };
  });
  // Which link holds each held opening (from the screening decision's own words).
  const byLink = new Map<string, number>();
  for (const d of latestVerdict.values()) {
    if (!/HOLD|MISSING/i.test(`${d.verdict} ${d.reason}`)) continue;
    const words = `${d.reason} ${d.detail ?? ''}`;
    for (const l of QUALIFYING_LINKS) if (l.phrases.test(words)) byLink.set(l.link, (byLink.get(l.link) ?? 0) + 1);
  }
  const contested = input.claims.filter((c) => c.contradiction_state === 'CONTESTED').length;
  const rejected = input.claims.filter((c) => !c.accepted).length;
  const staleFromChange = input.changes.reduce((n, c) => n + c.invalidated.length, 0);
  // Decision-ready openings: the measured rate over the last 7 days. What it predicts is decided by `stageRates`,
  // which divides only a stage's own count by that stage's own measured rate (F-08).
  const weekAgo = Date.parse(input.now) - RATE_WINDOW_DAYS * 86_400_000;
  const recentReady = input.ready.filter((r) => Date.parse(r.at) >= weekAgo).length;
  const perDay = recentReady / RATE_WINDOW_DAYS;
  const rates = stageRates({ now: input.now, needs: input.needs, decisions: input.decisions, ready: input.ready, stageEntries: input.stageEntries, atStage: input.atStage });
  return {
    reads: {
      network: measured(network, 'SOURCE_READ rows read from the network'),
      saved: measured(saved, 'SOURCE_READ rows answered from a saved snapshot (no network read)'),
      unreadable: measured(unreadable, 'SOURCE_READ rows the page could not be read for'),
      reuseShare: derived(saved + network > 0 ? saved / (saved + network) : null, 'saved ÷ (saved + network) reads', 'share'),
      charsRead: measured(charsRead, 'characters of page text the reads produced', 'chars'),
      charsReturned: measured(batches.length ? charsReturned : null, 'characters brain_fetch_source returned to workers (query-directed excerpts)', 'chars'),
      charsAvailable: measured(batches.length ? charsAvailable : null, 'characters the same pages held in full', 'chars'),
      batchedCalls: measured(batches.length, 'brain_fetch_source calls'),
      medianCallMs: measured(median(batches.map((b) => b.elapsedMs)), 'brain_fetch_source elapsed per call', 'ms'),
      figureContradictions: measured(batches.length ? batches.reduce((n, b) => n + b.contradictions, 0) : null, 'figures flagged divergent across sources by compareFigures'),
      tasks: measured(tasks, 'research work items that read sources'),
    },
    timePerTaskMinutes: measured(median(input.taskMinutes), 'median active minutes per completed research fragment', 'min'),
    claims: {
      accepted: measured(input.claims.filter((c) => c.accepted).length, 'research_claims accepted'),
      rejected: measured(rejected, 'research_claims rejected by the gate'),
      contradicted: measured(contested, 'research_claims in a CONTESTED contradiction'),
      staleFromSourceChange: measured(staleFromChange, 'claims invalidated because their cited page changed'),
    },
    sourceChanges: input.changes.slice(0, 20).map((c) => ({ at: c.at, urlKey: c.urlKey, retained: c.retained.length, invalidated: c.invalidated.length, unjudged: c.unjudged.length, reopened: c.reopened.map((r) => r.opportunityId) })),
    questions: {
      open: questions.length,
      undirected: questions.filter((q) => !q.directed).length,
      list: [...questions].sort((a, b) => (b.expectedValue ?? -1) - (a.expectedValue ?? -1)).slice(0, 25),
    },
    stoppedByLink: [...byLink.entries()].map(([link, count]) => ({ link, count })).sort((a, b) => b.count - a.count),
    decisionReady: {
      ready: measured(input.ready.length, 'openings a research funnel pass found ready for planning'),
      perDayLast7: derived(input.ready.length ? perDay : null, 'openings first found ready in the last 7 days ÷ 7', 'per day'),
      forecastDaysForAdvancing: rates.forecastToReady,
    },
    rates,
  };
}

/** The window every stage rate is measured over. */
export const RATE_WINDOW_DAYS = 7;
/** The planning meter's rule (`forecastCompletion`): no forecast from fewer than three measured samples. */
export const MIN_RATE_SAMPLES = 3;

type StageFigure = Figure;
const unknownStage = (why: string): StageFigure => unknownFigure('per day', why);

/**
 * Stage-specific measured rates (research-system release 04, F-08). The old forecast divided every opening with a
 * PRIORITIZE, ADVANCE or HOLD verdict by the 7-day rate at which openings became ready — a count from one population
 * over a rate from another, which read 3,542 days on production. Here three things are kept apart and labelled:
 *
 *  - **queue processing** — research questions closed per day (work done, never openings qualified);
 *  - **decision-ready openings** — openings first found READY_FOR_PLANNING per day;
 *  - **system readiness** — not forecastable from either: it is judged against the owner's objective, not throughput.
 *
 * Each funnel stage reports the transitions into it measured over the window, with the sample size, or UNKNOWN naming
 * the measurement that is missing. A forecast exists only for the stage before READY_FOR_PLANNING, as that stage's own
 * count over its own measured exit rate, and only with ≥3 samples. No completion date is ever derived from an average
 * interval between passes. Pure.
 */
export function stageRates(input: {
  now: string;
  needs: readonly NeedRow[];
  decisions: readonly DecisionRow[];
  ready: ReadonlyArray<{ opportunityId: string; at: string }>;
  stageEntries?: ReadonlyArray<{ opportunityId: string; stage: FunnelStage; at: string }> | undefined;
  atStage?: Partial<Record<FunnelStage, number>> | undefined;
}) {
  const since = Date.parse(input.now) - RATE_WINDOW_DAYS * 86_400_000;
  // First entry per opening per stage, from the caller's rows or the ones the other inputs date.
  const firstEntry = new Map<FunnelStage, Map<string, string>>();
  const sourceOf = new Map<FunnelStage, string>();
  const enter = (stage: FunnelStage, id: string, at: string) => {
    const m = firstEntry.get(stage) ?? new Map<string, string>();
    if (!m.has(id) || at < m.get(id)!) m.set(id, at);
    firstEntry.set(stage, m);
  };
  if (input.stageEntries) {
    for (const e of input.stageEntries) enter(e.stage, e.opportunityId, e.at);
    for (const s of FUNNEL_STAGES) if (firstEntry.has(s)) sourceOf.set(s, 'recorded stage entries');
  } else {
    for (const d of input.decisions) enter('SCREENED', d.opportunityId, d.decidedAt);
    if (input.decisions.length) sourceOf.set('SCREENED', 'cash_decisions.decided_at (current decisions: a re-screened opening counts at its latest screening)');
    for (const n of input.needs) if (n.opportunityId) enter('INVESTIGATING', n.opportunityId, n.createdAt);
    if (input.needs.some((n) => n.opportunityId)) sourceOf.set('INVESTIGATING', 'cash_needs.created_at: the first question raised on the opening');
    for (const r of input.ready) enter('READY_FOR_PLANNING', r.opportunityId, r.at);
    if (input.ready.length) sourceOf.set('READY_FOR_PLANNING', 'RESEARCH_FUNNEL_PASS ready lists: the first pass that found the opening ready');
  }
  const missing: Record<FunnelStage, string> = {
    SIGNAL: 'no row read here records when an opening was discovered (cash_opportunities.created_at is not in this reading)',
    SCREENED: 'no screening decision is in this reading',
    INVESTIGATING: 'no question raised on an opening is in this reading',
    MODELED: 'no row records when an opening entered MODELED (its evidence card became complete); smallest calibration: record the stage entry time on the funnel pass',
    READY_FOR_PLANNING: 'no funnel pass has found an opening ready',
  };
  const stages = FUNNEL_STAGES.map((stage, i) => {
    const from = i > 0 ? FUNNEL_STAGES[i - 1]! : null;
    const entries = firstEntry.get(stage);
    const source = sourceOf.get(stage);
    if (!entries || !source) return { stage, from, transitions: null as number | null, sample: 0, perDay: unknownStage(`${stage}: ${missing[stage]}`) };
    const n = [...entries.values()].filter((at) => Date.parse(at) >= since).length;
    return { stage, from, transitions: n, sample: n, perDay: measuredFigure(n / RATE_WINDOW_DAYS, 'per day', `transitions ${from ?? 'discovery'} → ${stage} in the last ${RATE_WINDOW_DAYS} days ÷ ${RATE_WINDOW_DAYS} (n = ${n}; ${source})`) };
  });
  const ready = stages.find((s) => s.stage === 'READY_FOR_PLANNING')!;
  const before = 'MODELED' as const;
  const waiting = input.atStage?.[before];
  let forecastToReady: Figure;
  if (ready.transitions === null) forecastToReady = unknownFigure('days', `no forecast: the ${before} → READY_FOR_PLANNING rate is unmeasured (${missing.READY_FOR_PLANNING})`);
  else if (waiting === undefined || !firstEntry.has(before)) forecastToReady = unknownFigure('days', `no forecast: ${missing[before]}, so neither how many openings wait at ${before} nor their exit rate is measured; held or prioritized verdicts are not openings advancing`);
  else if (ready.sample < MIN_RATE_SAMPLES) forecastToReady = unknownFigure('days', `no forecast: ${ready.sample} measured ${before} → READY_FOR_PLANNING transition(s) in ${RATE_WINDOW_DAYS} days; ${MIN_RATE_SAMPLES} are needed`);
  else forecastToReady = { value: Math.round((waiting / ready.perDay.value!) * 10) / 10, unit: 'days', kind: 'FORECAST', source: `${waiting} openings at ${before} ÷ ${ready.perDay.value!.toFixed(2)} per day into READY_FOR_PLANNING (${ready.sample} measured transitions, ${RATE_WINDOW_DAYS} days): when the openings already modeled are handed over at the measured rate — a stage drain, not a system readiness date` };

  const closed = input.needs.filter((n) => n.resolvedAt && Date.parse(n.resolvedAt) >= since).length;
  const everClosed = input.needs.some((n) => n.resolvedAt);
  return {
    windowDays: RATE_WINDOW_DAYS,
    stages,
    queueProcessing: {
      label: 'queue processing: research questions closed per day (work done, not openings qualified)',
      sample: closed,
      perDay: everClosed || input.needs.length ? measuredFigure(closed / RATE_WINDOW_DAYS, 'per day', `cash_needs resolved in the last ${RATE_WINDOW_DAYS} days ÷ ${RATE_WINDOW_DAYS} (n = ${closed})`) : unknownStage('no research question is in this reading'),
    },
    decisionReady: {
      label: 'decision-ready openings: openings first found READY_FOR_PLANNING per day',
      sample: ready.sample,
      perDay: ready.transitions === null ? unknownStage(missing.READY_FOR_PLANNING) : ready.perDay,
    },
    systemReadiness: {
      label: 'system readiness',
      value: null,
      kind: 'UNKNOWN' as const,
      source: 'not forecastable from queue or stage rates: readiness is judged against the owner objective\'s requirements (INT-PLANNER-READINESS), and an average interval between funnel passes establishes no expected or conservative completion date',
    },
    forecastToReady,
  };
}
