/**
 * The planning report's research handoff (planning-system release 03): the existing owners' rows read together — the
 * goal's research questions (`cash_needs`, raised by path research), what the research assessment says of each
 * (`assessResearch`), the missions that ran them and the claims they returned (`research_claims`, judged by the
 * evidence gate), and the saved sources those claims rest on (`source_snapshots`, §126). Read-only; no new store.
 */
import { getDb } from '../../db/database.ts';
import { researchHandoff, type HandoffClaim, type HandoffQuestion, type HandoffTaskState } from '../../domain/planningCycle.ts';

const parse = (p: unknown): unknown => (typeof p === 'string' ? JSON.parse(p || 'null') : p);

export async function readResearchHandoff(input: {
  goalId: string;
  projectId: string | null;
  now: Date;
  revisions: readonly { revisionId: string; createdAt: string; strategy: { opportunityIds: readonly string[] }; chain?: readonly { opportunityId: string; missing: readonly string[] }[] }[];
  openingIds: readonly string[];
  linksMissing: readonly { opportunityId: string; links: readonly string[] }[];
  exhaustedNeeds: ReadonlySet<string>;
}) {
  const { linkOfField, MAX_ASKINGS } = await import('../goals/pathResearch.ts');
  const ids = new Set(input.openingIds);
  const rows = input.projectId
    ? (await getDb().all<{ id: string; opportunity_id: string | null; request_key: string | null; state: string; occurrence: number | string; created_at: string; resolved_at: string | null; candidate_id: string | null; next_step: string | null }>(
        `SELECT id, opportunity_id, request_key, state, occurrence, created_at, resolved_at, candidate_id, next_step FROM cash_needs WHERE project_id = ? AND request_key LIKE 'question:%'`,
        [input.projectId],
      ).catch(() => [])).filter((n) => n.opportunity_id && ids.has(n.opportunity_id))
    : [];
  // What the research assessment says of each open question (the same read `applyResearchAnswers` acts on).
  const assessed = new Map<string, string>();
  if (input.projectId && rows.some((r) => r.state === 'OPEN')) {
    const { assessResearch } = await import('../cash/answers.ts');
    for (const a of await assessResearch(input.projectId).catch(() => [])) assessed.set(a.need.id, a.state);
  }
  const taskOf = (r: (typeof rows)[number]): HandoffTaskState => {
    if (r.state === 'RESOLVED') return 'ANSWERED';
    if (r.state === 'WITHDRAWN') return Number(r.occurrence) >= MAX_ASKINGS || input.exhaustedNeeds.has(r.id) ? 'EXHAUSTED' : 'WAITING';
    if (input.exhaustedNeeds.has(r.id)) return 'EXHAUSTED';
    const a = assessed.get(r.id);
    return a === 'ANSWERED' ? 'ANSWERED' : a === 'NO_SUPPORT' ? 'REJECTED' : a === 'RUNNING' ? 'RUNNING' : a === 'FAILED' ? 'FAILED' : 'WAITING';
  };
  const questions: HandoffQuestion[] = rows.map((r) => {
    const field = (r.request_key ?? '').slice((r.request_key ?? '').lastIndexOf(':') + 1);
    return { needId: r.id, opportunityId: r.opportunity_id!, field, link: linkOfField(field), question: r.next_step, task: taskOf(r), asking: Number(r.occurrence) || 1, createdAt: r.created_at, resolvedAt: r.resolved_at };
  });

  // The claims each question's research returned: its candidate's missions → their orchestrations → the gate's claims.
  const { missionsForRounds } = await import('../russell/roundMissions.ts');
  const byCandidate = await missionsForRounds(rows.map((r) => r.candidate_id).filter((c): c is string => !!c)).catch(() => new Map());
  const needOfOrchestration = new Map<string, string>();
  for (const r of rows) for (const o of (r.candidate_id ? byCandidate.get(r.candidate_id)?.orchestrationIds : null) ?? []) needOfOrchestration.set(o, r.id);
  const orchestrations = [...needOfOrchestration.keys()];
  const claimRows = orchestrations.length
    ? await getDb().all<{ id: string; orchestration_id: string; source_url: string | null; evidence_excerpt: string | null; evidence_locator: string | null; source_date: string | null; population: string | null; geography: string | null; timeframe: string | null; definition: string | null; accepted: number | string; rejection_reason: string | null; contradiction_state: string | null; retrieval_state: string | null; valid_until: string | null; invalidated_by: string | null; created_at: string }>(
        `SELECT id, orchestration_id, source_url, evidence_excerpt, evidence_locator, source_date, population, geography, timeframe, definition, accepted, rejection_reason, contradiction_state, retrieval_state, valid_until, invalidated_by, created_at
           FROM research_claims WHERE orchestration_id IN (${orchestrations.map(() => '?').join(',')}) ORDER BY created_at LIMIT 2000`,
        orchestrations,
      ).catch(() => [])
    : [];
  // The saved sources those claims rest on, every version of each page.
  const { urlKeyOf } = await import('../sources/snapshots.ts');
  const keys = [...new Set(claimRows.map((c) => (c.source_url ? urlKeyOf(c.source_url) : null)).filter((k): k is string => !!k))];
  const snaps = keys.length
    ? await getDb().all<{ id: string; url_key: string; retrieved_at: string; superseded_at: string | null }>(
        `SELECT id, url_key, retrieved_at, superseded_at FROM source_snapshots WHERE url_key IN (${keys.map(() => '?').join(',')}) ORDER BY retrieved_at`,
        keys,
      ).catch(() => [])
    : [];
  const readRows = input.projectId
    ? await getDb().all<{ entity_id: string | null; payload: string }>(`SELECT entity_id, payload FROM project_events WHERE project_id = ? AND event_type = 'SOURCE_READ' ORDER BY created_at DESC LIMIT 5000`, [input.projectId]).catch(() => [])
    : [];
  const readCounts: Record<string, number> = {};
  const savedBySnapshot = new Map<string, number>();
  for (const r of readRows) {
    const from = String((parse(r.payload) as { from?: unknown } | null)?.from ?? '');
    readCounts[from] = (readCounts[from] ?? 0) + 1;
    if (from === 'SAVED' && r.entity_id) savedBySnapshot.set(r.entity_id, (savedBySnapshot.get(r.entity_id) ?? 0) + 1);
  }
  const versionsOf = new Map<string, typeof snaps>();
  for (const s of snaps) versionsOf.set(s.url_key, [...(versionsOf.get(s.url_key) ?? []), s]);
  const { figuresIn, compareFigures } = await import('../sources/excerpts.ts');
  const claims: HandoffClaim[] = claimRows.map((c) => {
    const key = c.source_url ? urlKeyOf(c.source_url) : null;
    const versions = key ? (versionsOf.get(key) ?? []) : [];
    // The version the claim was read from: the newest saved before the claim was submitted.
    const read = [...versions].reverse().find((v) => v.retrieved_at <= c.created_at) ?? versions[0] ?? null;
    return {
      id: c.id,
      needId: needOfOrchestration.get(c.orchestration_id)!,
      url: c.source_url,
      snapshot: read ? { id: read.id, retrievedAt: read.retrieved_at, superseded: !!read.superseded_at, versions: versions.length, servedCount: savedBySnapshot.get(read.id) ?? 0 } : null,
      passage: c.evidence_excerpt,
      locator: c.evidence_locator,
      sourceDate: c.source_date,
      scope: { population: c.population, geography: c.geography, timeframe: c.timeframe, definition: c.definition },
      figures: c.evidence_excerpt ? figuresIn([c.evidence_excerpt]).map((f) => ({ value: f.value, unit: f.unit, per: f.per ?? null, raw: f.raw })) : [],
      accepted: Number(c.accepted) === 1,
      rejectionReason: c.rejection_reason,
      contradiction: c.contradiction_state,
      retrieval: c.retrieval_state,
      validUntil: c.valid_until,
      invalidatedBy: c.invalidated_by,
      createdAt: c.created_at,
    };
  });
  // Divergent figures among one question's accepted claims, reported apart and never averaged.
  const conflicts: { needId: string; unit: string; low: number; high: number; urls: string[] }[] = [];
  for (const needId of new Set(claims.map((c) => c.needId))) {
    const own = claims.filter((c) => c.needId === needId && c.accepted && c.url && c.passage);
    if (own.length < 2) continue;
    for (const cmp of compareFigures(own.map((c) => ({ url: c.url!, figures: figuresIn([c.passage!]) })))) {
      if (cmp.divergent) conflicts.push({ needId, unit: cmp.unit, low: cmp.low, high: cmp.high, urls: [...new Set(cmp.sources.map((s) => s.url))] });
    }
  }
  // Reads on this goal's project, as `readSourceSaved` records each one (SOURCE_READ: SAVED, NETWORK or UNREADABLE).
  const network = readCounts.NETWORK ?? 0;
  const saved = readCounts.SAVED ?? 0;
  const unreadable = (readCounts.UNREADABLE ?? 0) + claims.filter((c) => c.retrieval !== null && c.retrieval !== 'RETRIEVED').length;
  return researchHandoff({
    now: input.now.toISOString(),
    goalId: input.goalId,
    revisions: input.revisions.map((r) => ({ revisionId: r.revisionId, createdAt: r.createdAt, opportunityIds: r.strategy.opportunityIds, chain: r.chain ?? [] })),
    linksMissing: input.linksMissing,
    questions,
    claims,
    reads: { network, saved, unreadable },
    conflicts,
  });
}

export { parse as _parseForTests };
