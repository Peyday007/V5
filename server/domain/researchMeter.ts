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
import { screeningPerformance, type ScreeningOutcome } from './researchFunnel.ts';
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
