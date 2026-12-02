/**
 * The opportunity glass ball's commercial inventory, read from existing rows only (research-system release 06: the
 * production assessment). Read-only: plain aggregate SELECTs over `cash_opportunities`, `cash_card_facts`,
 * `cash_decisions`, `workstream_events`, `monetization_paths`, `research_fragments`, `research_claims` and `work_items`.
 * Nothing is written and no gate is run. Windows are counted from each row's own timestamp.
 *
 * Deduplication: an opportunity marked `duplicate_of_id` is not a separate opportunity; titles equal after case and
 * whitespace folding are reported as a further near-duplicate count (a variation of the same idea), never silently
 * merged. Fragments, claims and work items are never counted as opportunities.
 */
import { getDb } from '../../db/database.ts';

const H = 3_600_000;
export const WINDOWS = { '1h': H, '24h': 24 * H, '72h': 72 * H, '7d': 168 * H } as const;
type Win = keyof typeof WINDOWS;

const fold = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const parse = (s: unknown): Record<string, unknown> => {
  if (!s) return {};
  if (typeof s === 'object') return s as Record<string, unknown>;
  try { return JSON.parse(String(s)) as Record<string, unknown>; } catch { return {}; }
};
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };
const pct = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]!; };

interface OppRow {
  id: string; project_id: string; title: string; industry: string | null; mechanism: string | null; opportunity_signal: string | null; source: string | null;
  state: string; validation_state: string | null; duplicate_of_id: string | null; created_at: string; updated_at: string;
  payer: string | null; reachable_channel: string | null; offer_scope: string | null; price_cents: number | null; currency: string | null;
  fulfillment_owner: string | null; delivery_method: string | null; peak_funding_cents: number | null; human_hours: number | null;
  economics_note: string | null; declined_reason: string | null; archived_reason: string | null; exhausted_at: string | null; exhausted_reason: string | null;
  buying_signal: string | null; payment_terms: string | null; orchestration_id: string | null; validation_orchestration_id: string | null;
}

/** The card links readiness reads (`domain/openingReadiness.ts`), matched to stored card-fact fields. */
const CORE_FIELDS: Record<string, readonly string[]> = {
  PAYER: ['payer'],
  OFFER_AND_PRICE: ['price', 'revenueRange', 'priceCents', 'price_cents'],
  FULFILMENT: ['fulfillment', 'delivery', 'fulfilment', 'deliveryMethod'],
  PAYMENT: ['cashDates', 'timeToFirstCash', 'paymentTerms'],
  // Field names as production cards write them (2026-12-02 inventory run 46831827817: `access`, `buyingEvidence`,
  // `buyerVolume`, `directCosts`, `requiredCapital`, `conversionRates` carried the evidence the first mapping missed).
  ACQUISITION: ['access', 'channel', 'reachableChannel', 'acquisition', 'reach', 'conversionRates', 'conversion'],
  DEMAND: ['buyingEvidence', 'buyerVolume', 'demand', 'buyingSignal', 'volume', 'buyerCount'],
  COSTS: ['directCosts', 'requiredCapital', 'executionFixedCosts', 'directCost', 'costs', 'cost', 'capital', 'peakFunding'],
};

export async function researchInventory(now: Date = new Date()) {
  const db = getDb();
  const iso = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const within = (at: string | null | undefined, w: Win) => !!at && at >= iso(WINDOWS[w]);
  const windows = (ats: Array<string | null | undefined>) => Object.fromEntries((Object.keys(WINDOWS) as Win[]).map((w) => [w, ats.filter((a) => within(a, w)).length])) as Record<Win, number>;

  const opps = await db.all<OppRow>(
    `SELECT id, project_id, title, industry, mechanism, opportunity_signal, source, state, validation_state, duplicate_of_id, created_at, updated_at,
            payer, reachable_channel, offer_scope, price_cents, currency, fulfillment_owner, delivery_method, peak_funding_cents, human_hours,
            economics_note, declined_reason, archived_reason, exhausted_at, exhausted_reason, buying_signal, payment_terms, orchestration_id, validation_orchestration_id
       FROM cash_opportunities`,
  );
  const unique = opps.filter((o) => !o.duplicate_of_id);
  const titleGroups = new Map<string, OppRow[]>();
  for (const o of unique) { const k = fold(o.title); titleGroups.set(k, [...(titleGroups.get(k) ?? []), o]); }
  const distinctIdeas = titleGroups.size;

  // Card facts: kind per field per opportunity.
  const facts = await db.all<{ opportunity_id: string; field: string; kind: string; value: string | null; updated_at: string }>(
    `SELECT opportunity_id, field, kind, value, updated_at FROM cash_card_facts`,
  );
  const factsBy = new Map<string, Map<string, { kind: string; value: string | null; at: string }>>();
  for (const f of facts) {
    const m = factsBy.get(f.opportunity_id) ?? new Map();
    m.set(f.field, { kind: f.kind, value: f.value, at: f.updated_at });
    factsBy.set(f.opportunity_id, m);
  }
  const linkState = (o: OppRow) => {
    const m = factsBy.get(o.id) ?? new Map();
    const out: Record<string, 'ESTABLISHED' | 'ESTIMATE' | 'UNKNOWN'> = {};
    for (const [link, fields] of Object.entries(CORE_FIELDS)) {
      const present = fields.map((f) => m.get(f)).filter((x) => x && String(x.value ?? '').trim());
      out[link] = !present.length ? 'UNKNOWN' : present.some((x) => x!.kind === 'EVIDENCE' || x!.kind === 'PERSON') ? 'ESTABLISHED' : 'ESTIMATE';
    }
    return out;
  };

  // Current decisions per opportunity (any goal).
  const decisions = await db.all<{ opportunity_id: string; goal_id: string; verdict: string; reason: string | null; decided_at: string }>(
    `SELECT opportunity_id, goal_id, verdict, reason, decided_at FROM cash_decisions WHERE is_current = 1`,
  ).catch(() => [] as { opportunity_id: string; goal_id: string; verdict: string; reason: string | null; decided_at: string }[]);
  const decisionBy = new Map<string, typeof decisions>();
  for (const d of decisions) decisionBy.set(d.opportunity_id, [...(decisionBy.get(d.opportunity_id) ?? []), d]);

  // Funnel passes and planner events, across goals.
  const ev = async (kind: string) => db.all<{ workstream_id: string; detail: string; created_at: string }>(`SELECT workstream_id, detail, created_at FROM workstream_events WHERE kind = ?`, [kind]);
  const passes = await ev('RESEARCH_FUNNEL_PASS');
  const advancedEver = new Set<string>(); const readyEver = new Map<string, string>(); const rejectedEver = new Map<string, string>(); const deferredEver = new Set<string>();
  const handoffStage = new Map<string, string>(); const latestPassByGoal = new Map<string, { at: string; shape: unknown; cut: unknown }>();
  for (const p of passes) {
    const d = parse(p.detail);
    for (const a of (d['advanced'] as { id: string }[] | undefined) ?? []) advancedEver.add(a.id);
    for (const r of (d['ready'] as string[] | undefined) ?? []) if (!readyEver.has(r)) readyEver.set(r, p.created_at);
    for (const r of (d['rejected'] as { id: string; why: string }[] | undefined) ?? []) rejectedEver.set(r.id, r.why);
    for (const r of (d['deferred'] as { id: string }[] | undefined) ?? []) deferredEver.add(r.id);
    for (const h of (d['handoff'] as { opportunityId: string; stage?: string }[] | undefined) ?? []) if (h.stage) handoffStage.set(h.opportunityId, h.stage);
    const prev = latestPassByGoal.get(p.workstream_id);
    if (!prev || prev.at < p.created_at) latestPassByGoal.set(p.workstream_id, { at: p.created_at, shape: d['shape'], cut: d['cut'] });
  }
  const handoffDecisions = await ev('PLANNING_HANDOFF_DECISION');
  const handoffLatest = new Map<string, { decision: string; at: string; goal: string }>();
  for (const h of handoffDecisions) { const d = parse(h.detail); const id = String(d['opportunityId'] ?? ''); const prev = handoffLatest.get(id); if (!prev || prev.at < h.created_at) handoffLatest.set(id, { decision: String(d['decision']), at: h.created_at, goal: h.workstream_id }); }
  const revisions = await ev('PLANNING_REVISION');
  const inRevision = new Set<string>(); const combinations: { goal: string; ids: string[]; stance: string; at: string; title: string }[] = [];
  for (const r of revisions) {
    const rev = (parse(r.detail)['revision'] ?? {}) as { strategy?: { opportunityIds?: string[]; title?: string }; stance?: string };
    const ids = (rev.strategy?.opportunityIds ?? []).filter((x) => x.startsWith('cop_'));
    ids.forEach((i) => inRevision.add(i));
    if (ids.length > 1) combinations.push({ goal: r.workstream_id, ids, stance: String(rev.stance ?? ''), at: r.created_at, title: String(rev.strategy?.title ?? '') });
  }
  const finals = await ev('PLANNING_FINAL');
  const inFinal = new Set<string>();
  for (const f of finals) { const d = parse(f.detail); const plan = (d['plan'] ?? (d['revision'] as Record<string, unknown> | undefined)) as { strategy?: { opportunityIds?: string[] } } | undefined; for (const i of plan?.strategy?.opportunityIds ?? []) inFinal.add(i); }

  // Constructed arrangements (combinations Brain built rather than found).
  const constructed = await db.all<{ research_verdict: string | null; evaluated_count: number | null; last_evaluation_picked: number | null; created_at: string }>(
    `SELECT research_verdict, evaluated_count, last_evaluation_picked, created_at FROM monetization_paths WHERE origin = 'CONSTRUCTED'`,
  ).catch(() => [] as { research_verdict: string | null; evaluated_count: number | null; last_evaluation_picked: number | null; created_at: string }[]);

  // Research effort per opportunity (its orchestrations), and effort on opportunities already declined or archived.
  const fragRows = await db.all<{ orchestration_id: string; status: string; n: number; latest: string | null }>(
    `SELECT orchestration_id, status, COUNT(*) AS n, MAX(completed_at) AS latest FROM research_fragments GROUP BY orchestration_id, status`,
  );
  const fragBy = new Map<string, { total: number; done: number; open: number; latest: string | null }>();
  for (const f of fragRows) {
    const x = fragBy.get(f.orchestration_id) ?? { total: 0, done: 0, open: 0, latest: null };
    x.total += Number(f.n);
    if (/ACCEPTED|COMPLETE|DONE|SUCCEEDED/i.test(f.status)) x.done += Number(f.n);
    if (/PLANNED|QUEUED|RUNNING|LEASED|DISPATCHED|IN_PROGRESS|PENDING/i.test(f.status)) x.open += Number(f.n);
    if (f.latest && (!x.latest || f.latest > x.latest)) x.latest = f.latest;
    fragBy.set(f.orchestration_id, x);
  }
  const effortOf = (o: OppRow) => {
    const a = o.orchestration_id ? fragBy.get(o.orchestration_id) : undefined; const b = o.validation_orchestration_id ? fragBy.get(o.validation_orchestration_id) : undefined;
    return { total: (a?.total ?? 0) + (b?.total ?? 0), done: (a?.done ?? 0) + (b?.done ?? 0), open: (a?.open ?? 0) + (b?.open ?? 0) };
  };
  const fragmentStatus = await db.all<{ status: string; n: number }>(`SELECT status, COUNT(*) AS n FROM research_fragments GROUP BY status`);
  const dupQuestions = await db.all<{ n: number }>(
    `SELECT COUNT(*) AS n FROM research_fragments WHERE status IN ('PLANNED', 'QUEUED', 'DISPATCHED', 'RUNNING') GROUP BY orchestration_id, question HAVING COUNT(*) > 1`,
  ).catch(() => [] as { n: number }[]);
  const dupAcross = await db.all<{ n: number }>(
    `SELECT COUNT(*) AS n FROM research_fragments WHERE status IN ('PLANNED', 'QUEUED', 'DISPATCHED', 'RUNNING') GROUP BY question HAVING COUNT(*) > 1`,
  ).catch(() => [] as { n: number }[]);

  // Claims (research output) by window.
  const claims = await db.all<{ accepted: number; created_at: string; n: number }>(
    `SELECT accepted, SUBSTR(created_at, 1, 13) AS created_at, COUNT(*) AS n FROM research_claims GROUP BY accepted, SUBSTR(created_at, 1, 13)`,
  );
  const claimWin = (acc: boolean) => Object.fromEntries((Object.keys(WINDOWS) as Win[]).map((w) => [w, claims.filter((c) => !!Number(c.accepted) === acc && `${c.created_at}:59:59.999Z` >= iso(WINDOWS[w])).reduce((s, c) => s + Number(c.n), 0)])) as Record<Win, number>;
  const claimTotal = (acc: boolean) => claims.filter((c) => !!Number(c.accepted) === acc).reduce((s, c) => s + Number(c.n), 0);

  // Work items: research and planning queues.
  const work = await db.all<{ work_type: string; state: string; n: number; oldest: string | null }>(
    `SELECT work_type, state, COUNT(*) AS n, MIN(created_at) AS oldest FROM work_items WHERE work_type LIKE 'RESEARCH%' OR work_type LIKE 'PLAN%' GROUP BY work_type, state`,
  );
  const doneWindows = await db.all<{ work_type: string; state: string; at: string; n: number }>(
    `SELECT work_type, state, SUBSTR(completed_at, 1, 13) AS at, COUNT(*) AS n FROM work_items WHERE (work_type LIKE 'RESEARCH%' OR work_type LIKE 'PLAN%') AND completed_at IS NOT NULL AND completed_at >= ? GROUP BY work_type, state, SUBSTR(completed_at, 1, 13)`,
    [iso(WINDOWS['7d'])],
  );
  const queuedAges = await db.all<{ work_type: string; created_at: string }>(
    `SELECT work_type, created_at FROM work_items WHERE state = 'QUEUED' AND (work_type LIKE 'RESEARCH%' OR work_type LIKE 'PLAN%')`,
  );
  const ageBy = new Map<string, number[]>();
  for (const q of queuedAges) ageBy.set(q.work_type, [...(ageBy.get(q.work_type) ?? []), (now.getTime() - Date.parse(q.created_at)) / H]);

  // Qualification categories (criteria printed with the report).
  const live = unique.filter((o) => !['DECLINED', 'ARCHIVED'].includes(o.state));
  const rejected = unique.filter((o) => ['DECLINED', 'ARCHIVED'].includes(o.state) || (decisionBy.get(o.id) ?? []).some((d) => d.verdict === 'REJECT'));
  const screened = unique.filter((o) => decisionBy.has(o.id) || advancedEver.has(o.id) || rejectedEver.has(o.id) || deferredEver.has(o.id) || readyEver.has(o.id) || o.validation_state);
  const promising = live.filter((o) => (decisionBy.get(o.id) ?? []).some((d) => d.verdict === 'PRIORITIZE') || readyEver.has(o.id) || o.state === 'READY');
  const prelim = live.filter((o) => { const e = effortOf(o); return e.total > 0 && e.total <= 6; });
  const deep = live.filter((o) => effortOf(o).total > 6);
  const awaiting = live.filter((o) => effortOf(o).open > 0 || o.validation_state === 'RUNNING' || o.validation_state === 'PENDING');
  const established4 = live.filter((o) => { const l = linkState(o); return ['DEMAND', 'OFFER_AND_PRICE', 'COSTS', 'ACQUISITION'].every((k) => l[k] === 'ESTABLISHED'); });
  const supported = live.filter((o) => { const l = linkState(o); return ['PAYER', 'OFFER_AND_PRICE', 'FULFILMENT', 'PAYMENT'].every((k) => l[k] === 'ESTABLISHED'); });
  const planNow = live.filter((o) => handoffStage.get(o.id) === 'SUPPORTED' || supported.includes(o));
  const testing = live.filter((o) => o.state === 'READY');
  const executing = unique.filter((o) => ['EXECUTING', 'DELIVERING', 'COLLECTED'].includes(o.state));
  const combined = new Set(combinations.flatMap((c) => c.ids));
  const delivered = new Set([...readyEver.keys()]);
  const consumed = new Set([...[...handoffLatest.entries()].filter(([, v]) => v.decision === 'ADOPTED').map(([k]) => k), ...inRevision]);

  const cat = (rows: OppRow[]) => ({ n: rows.length, ...windows(rows.map((o) => o.created_at)) });
  const count = <T,>(xs: T[], key: (x: T) => string) => { const m = new Map<string, number>(); for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]); };

  const strength = (o: OppRow) => {
    const l = linkState(o); const est = Object.values(l).filter((s) => s === 'ESTABLISHED').length; const estm = Object.values(l).filter((s) => s === 'ESTIMATE').length;
    return est * 2 + estm + (o.state === 'READY' ? 3 : 0) + ((decisionBy.get(o.id) ?? []).some((d) => d.verdict === 'PRIORITIZE') ? 2 : 0) + (readyEver.has(o.id) ? 1 : 0);
  };
  const strongest = [...live].sort((a, b) => strength(b) - strength(a) || b.updated_at.localeCompare(a.updated_at)).slice(0, 25).map((o) => ({
    id: o.id, title: o.title, state: o.state, validation: o.validation_state, industry: o.industry, mechanism: o.mechanism, signal: o.opportunity_signal, source: o.source,
    payer: o.payer, channel: o.reachable_channel, offer: o.offer_scope, price: o.price_cents != null ? `${(o.price_cents / 100).toFixed(2)} ${o.currency ?? ''}`.trim() : null,
    fulfilment: o.fulfillment_owner ?? o.delivery_method, peakFunding: o.peak_funding_cents != null ? o.peak_funding_cents / 100 : null, humanHours: o.human_hours,
    economics: o.economics_note, buyingSignal: o.buying_signal, paymentTerms: o.payment_terms, links: linkState(o), effort: effortOf(o),
    decisions: (decisionBy.get(o.id) ?? []).map((d) => `${d.goal_id}:${d.verdict}${d.reason ? ` (${d.reason.slice(0, 120)})` : ''}`),
    handoff: handoffStage.get(o.id) ?? null, plannerDecision: handoffLatest.get(o.id)?.decision ?? null, inPlan: inRevision.has(o.id), created: o.created_at,
    facts: [...(factsBy.get(o.id)?.entries() ?? [])].map(([f, v]) => `${f}=${v.kind}:${String(v.value ?? '').slice(0, 80)}`),
  }));

  // Research histories: the opportunities with the most research, live and rejected, from discovery to their latest state.
  const passVerdicts = new Map<string, string[]>();
  for (const p of passes) {
    const d = parse(p.detail); const at = p.created_at.slice(0, 16);
    for (const a of (d['advanced'] as { id: string }[] | undefined) ?? []) passVerdicts.set(a.id, [...(passVerdicts.get(a.id) ?? []), `${at} ADVANCE`]);
    for (const a of (d['deferred'] as { id: string; why?: string }[] | undefined) ?? []) passVerdicts.set(a.id, [...(passVerdicts.get(a.id) ?? []), `${at} DEFER ${String(a.why ?? '').slice(0, 60)}`]);
    for (const a of (d['rejected'] as { id: string; why?: string }[] | undefined) ?? []) passVerdicts.set(a.id, [...(passVerdicts.get(a.id) ?? []), `${at} REJECT ${String(a.why ?? '').slice(0, 60)}`]);
    for (const a of (d['ready'] as string[] | undefined) ?? []) passVerdicts.set(a, [...(passVerdicts.get(a) ?? []), `${at} READY`]);
  }
  const historyOf = async (o: OppRow) => {
    const orcs = [o.orchestration_id, o.validation_orchestration_id].filter((x): x is string => !!x);
    const frags = orcs.length ? await db.all<{ question: string; status: string; created: string | null; completed_at: string | null }>(
      `SELECT question, status, queued_at AS created, completed_at FROM research_fragments WHERE orchestration_id IN (${orcs.map(() => '?').join(', ')}) ORDER BY queued_at`, orcs) : [];
    const claimsOf = orcs.length ? await db.all<{ accepted: number; n: number }>(`SELECT accepted, COUNT(*) AS n FROM research_claims WHERE orchestration_id IN (${orcs.map(() => '?').join(', ')}) GROUP BY accepted`, orcs) : [];
    const decs = await db.all<{ goal_id: string; verdict: string; reason: string | null; decided_at: string; is_current: number }>(
      `SELECT goal_id, verdict, reason, decided_at, is_current FROM cash_decisions WHERE opportunity_id = ? ORDER BY decided_at`, [o.id]).catch(() => [] as never[]);
    const v = passVerdicts.get(o.id) ?? [];
    return {
      id: o.id, title: o.title, created: o.created_at, state: o.state, validation: o.validation_state, links: linkState(o),
      fragments: { total: frags.length, byStatus: count(frags, (f) => f.status), first: frags.slice(0, 4).map((f) => `${(f.created ?? '').slice(0, 16)} ${f.status} ${f.question.slice(0, 140)}`), last: frags.slice(-4).map((f) => `${(f.created ?? '').slice(0, 16)} ${f.status} ${f.question.slice(0, 140)}`) },
      claims: Object.fromEntries(claimsOf.map((c) => [Number(c.accepted) ? 'accepted' : 'notAccepted', Number(c.n)])),
      decisions: decs.map((d) => `${d.decided_at.slice(0, 16)} ${d.goal_id} ${d.verdict}${Number(d.is_current) ? '*' : ''} ${String(d.reason ?? '').slice(0, 100)}`).slice(-8),
      funnel: { verdicts: v.length, first: v.slice(0, 3), last: v.slice(-4) },
      handoff: handoffStage.get(o.id) ?? null, plannerDecision: handoffLatest.get(o.id)?.decision ?? null, inPlan: inRevision.has(o.id),
      facts: [...(factsBy.get(o.id)?.entries() ?? [])].map(([f, x]) => `${f}=${x.kind}`),
    };
  };
  const histTargets = [
    ...[...live].sort((a, b) => effortOf(b).total - effortOf(a).total).slice(0, 4),
    ...[...rejected].sort((a, b) => effortOf(b).total - effortOf(a).total).slice(0, 2),
    ...[...live].filter((o) => readyEver.has(o.id)).slice(0, 2),
  ];
  const histories = [];
  for (const o of [...new Map(histTargets.map((x) => [x.id, x])).values()]) histories.push(await historyOf(o));

  const effortOnRejected = rejected.reduce((s, o) => s + effortOf(o).open, 0);
  const effortOnLive = live.reduce((s, o) => s + effortOf(o).open, 0);
  const industries = count(unique, (o) => fold(o.industry ?? '') || '(none)');
  const top5 = industries.slice(0, 5).reduce((s, [, n]) => s + n, 0);

  return {
    at: now.toISOString(),
    opportunities: { rows: opps.length, markedDuplicate: opps.length - unique.length, unique: unique.length, distinctTitles: distinctIdeas, nearDuplicateRows: unique.length - distinctIdeas, created: windows(unique.map((o) => o.created_at)) },
    byState: count(unique, (o) => o.state), byValidation: count(unique, (o) => o.validation_state ?? '(none)'),
    byMechanism: count(unique, (o) => o.mechanism ?? '(none)'), bySignal: count(unique, (o) => o.opportunity_signal ?? '(none)'), bySource: count(unique, (o) => (o.source ?? '(none)').slice(0, 40)).slice(0, 15),
    industries: { distinct: industries.length, top: industries.slice(0, 25), top5Share: unique.length ? top5 / unique.length : null },
    categories: {
      discovered: cat(unique), screened: cat(screened), rejected: cat(rejected), promising: cat(promising), preliminaryResearch: cat(prelim), deepResearch: cat(deep),
      awaitingEvidence: cat(awaiting), demandPriceCostAcquisitionEstablished: cat(established4), coreChainSupported: cat(supported), planNow: cat(planNow),
      strictPlanReady: cat(supported.filter((o) => established4.includes(o))),
      readyForTesting: cat(testing), executingOrBeyond: cat(executing), combinedInARevision: { n: [...combined].filter((id) => unique.some((o) => o.id === id)).length },
      deliveredToPlanner: { n: delivered.size, ...windows([...readyEver.values()]) }, consumedByPlanner: { n: consumed.size },
    },
    rejectionReasons: count(rejected, (o) => (o.declined_reason ?? o.archived_reason ?? (decisionBy.get(o.id) ?? []).find((d) => d.verdict === 'REJECT')?.reason ?? rejectedEver.get(o.id) ?? '(none)').slice(0, 90)).slice(0, 15),
    decisions: count(decisions, (d) => d.verdict), handoffDecisions: count([...handoffLatest.values()], (v) => v.decision), handoffStages: count([...handoffStage.values()], (s) => s),
    funnel: { passes: { total: passes.length, ...windows(passes.map((p) => p.created_at)) }, advancedEver: advancedEver.size, deferredEver: deferredEver.size, rejectedEver: rejectedEver.size, readyEver: readyEver.size, latestByGoal: [...latestPassByGoal.entries()].map(([g, v]) => ({ goal: g, ...v })) },
    planner: { revisions: revisions.length, revisionsWindow: windows(revisions.map((r) => r.created_at)), opportunitiesInRevisions: inRevision.size, multiOpportunityRevisions: combinations.length, combinations: combinations.slice(-10), finals: finals.length, opportunitiesInFinals: inFinal.size },
    constructed: { n: constructed.length, byVerdict: count(constructed, (c) => c.research_verdict ?? '(unjudged)'), evaluated: constructed.filter((c) => Number(c.evaluated_count ?? 0) > 0).length, picked: constructed.filter((c) => Number(c.last_evaluation_picked ?? 0) > 0).length, created: windows(constructed.map((c) => c.created_at)) },
    research: {
      fragmentsByStatus: fragmentStatus.map((f) => [f.status, Number(f.n)] as const),
      openFragmentDuplicates: { groupsWithinPacket: dupQuestions.length, excessWithinPacket: dupQuestions.reduce((s, d) => s + Number(d.n) - 1, 0), groupsAcrossPackets: dupAcross.length, excessAcrossPackets: dupAcross.reduce((s, d) => s + Number(d.n) - 1, 0) },
      openFragmentsOnRejected: effortOnRejected, openFragmentsOnLive: effortOnLive,
      claims: { accepted: claimTotal(true), notAccepted: claimTotal(false), acceptedWindow: claimWin(true), notAcceptedWindow: claimWin(false) },
      topEffort: [...unique].sort((a, b) => effortOf(b).total - effortOf(a).total).slice(0, 10).map((o) => ({ id: o.id, title: o.title.slice(0, 70), state: o.state, ...effortOf(o), links: linkState(o) })),
    },
    work: {
      byTypeState: work.map((w) => ({ type: w.work_type, state: w.state, n: Number(w.n), oldest: w.oldest })),
      completed: Object.fromEntries((Object.keys(WINDOWS) as Win[]).map((w) => [w, count(doneWindows.filter((d) => `${d.at}:59:59.999Z` >= iso(WINDOWS[w])).flatMap((d) => Array(Number(d.n)).fill(`${d.work_type}:${d.state}`)), (x) => x)])),
      queuedAgeHours: [...ageBy.entries()].map(([t, xs]) => ({ type: t, n: xs.length, median: median(xs), p90: pct(xs, 0.9) })),
    },
    strongest,
    histories,
  };
}
