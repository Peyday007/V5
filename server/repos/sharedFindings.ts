/**
 * The promotion record behind one shared Brain.
 *
 * ---------------------------------------------------------------------------
 * Why this table holds no knowledge
 * ---------------------------------------------------------------------------
 *
 * `research_claims` already holds the statement, the canonical source, the
 * publisher, the date, the passage, the locator and the scope fields, and it
 * resolves to the fragment that gated it, the orchestration that produced it
 * and the pass that executed it. Copying any of that into a "shared knowledge"
 * table would be the mistake `knows.ts` refuses in its own opening paragraph: a
 * copy is a second place for the truth to live, it is the one nobody
 * reconciles, and it is precisely what loses a claim's evidence chain.
 *
 * So a row here is a pointer plus the two facts a claim row cannot carry — a
 * person's revocation, and an absolute horizon somebody declared. Everything
 * else about whether a finding may be reused is **re-derived on every read**
 * against the live claim and fragment. A claim that becomes contested, loses
 * its acceptance, or whose fragment leaves ACCEPTED, stops being eligible with
 * nothing written anywhere and no pass having to notice.
 *
 * ---------------------------------------------------------------------------
 * The rule, in one place
 * ---------------------------------------------------------------------------
 *
 * `ELIGIBLE_SQL` is the rule shared by promotion and retrieval. Retrieval
 * also checks whether the finding and its underlying claim are still current.
 */
import { afterCommit, getDb, inTransaction } from '../db/database.ts';
import { newId, nowIso } from './util.ts';
import type { SharedFinding, SharedFindingRow, SharedFindingState } from '../domain/types.ts';

/**
 * Which conditions admitted a finding, by name.
 *
 * Recorded on every row, because "Brain shared this" is auditable only if you
 * can tell which rule applied. A second rule is a code change somebody reviews,
 * never a row somebody edits.
 */
export const SHARED_PROMOTION_RULE = 'SHARED_PROMOTION_RULE_V1';

/**
 * The six conditions, as SQL over `research_claims c` and
 * `research_fragments fr`.
 *
 * 1. the claim cleared the seven-condition evidence gate
 * 2. it resolves to a canonical source that validated structurally
 * 3. nothing has contested or refuted it
 * 4. it is not a calculation resting on inputs that did not travel with it
 * 5. its fragment met its declared scope, lanes and independent-source minimum
 * 6. (in the join) it resolves to an orchestration, so its origin is never unknown
 *
 * **Condition 2 is redundant today and is kept deliberately**, which is worth
 * saying rather than leaving somebody to discover by deleting it and watching
 * the tests pass. The gate's own first condition is a canonical source URL, so
 * nothing can be `accepted` while `sourced` is 0 — removing either half of
 * condition 2 changes no behaviour a test can reach. It stays because it is
 * what *reusable as a fact about the world* means structurally: if acceptance
 * ever widened, this is the line that would still refuse working material, and
 * a rule that states its own reason is worth more than one that relies on a
 * property of a different module holding.
 */
const ELIGIBLE_SQL = `
      c.accepted = 1
  AND c.sourced = 1
  AND c.validation_state = 'SOURCED'
  AND c.source_url IS NOT NULL
  AND c.contradiction_state IN ('UNCHALLENGED','SUPPORTED')
  AND c.derived = 0
  AND fr.status = 'ACCEPTED'
`;

/** A claim's published date is inclusive, as in the research knowledge model. */
const LIVE_FINDING_SQL = `
      f.state = 'ACTIVE'
  AND (f.valid_until IS NULL OR f.valid_until > ?)
  AND c.invalidation_met_at IS NULL
  AND (c.valid_until IS NULL OR c.valid_until >= ?)
  AND ${ELIGIBLE_SQL}
`;

function mapFinding(row: SharedFindingRow): SharedFinding {
  return {
    id: row.id,
    claimId: row.claim_id,
    originProjectId: row.origin_project_id,
    originOrchestrationId: row.origin_orchestration_id,
    originFragmentId: row.origin_fragment_id,
    originLayerId: row.origin_layer_id,
    originWorkerId: row.origin_worker_id,
    originSessionRef: row.origin_session_ref,
    ruleVersion: row.rule_version,
    state: row.state as SharedFindingState,
    validUntil: row.valid_until,
    revokedAt: row.revoked_at,
    revokedByUserId: row.revoked_by_user_id,
    revokedReason: row.revoked_reason,
    promotedAt: row.promoted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface PromotableRow {
  claim_id: string;
  origin_project_id: string;
  origin_orchestration_id: string;
  origin_fragment_id: string | null;
  origin_layer_id: string | null;
  origin_worker_id: string | null;
  origin_session_ref: string | null;
}

/**
 * Promote every claim the rule admits and nothing has promoted yet.
 *
 * A derivation over rows rather than a hook on the moment a fragment is
 * accepted — which is what lets it reach everything already written, survive a
 * tick that died halfway, and be run by two instances at once. The unique index
 * on `claim_id` is the arbiter; `ON CONFLICT DO NOTHING` means a loser is an
 * ordinary outcome rather than an error.
 *
 * Nothing here judges, scores or rewrites a claim. It reads rows and writes a
 * pointer.
 */
export async function promoteEligibleClaims(
  limit = 200,
  options: { quietReuseMs?: number } = {},
): Promise<string[]> {
  const db = getDb();
  /*
   * INF-6c, the tick's half. This anti-join walks every accepted claim, and the
   * Russell tick ran it first on every pass whether or not anything could have
   * become eligible. A claim becomes eligible when it is decided or a
   * fragment's status moves, and both go through `touchSharedFinding*`, which
   * bumps `generation`. So a caller that asks (`quietReuseMs`) skips the walk
   * when nothing has been decided in this process since the last walk, that
   * walk was not cut short by `limit`, and it is recent — the bound covering
   * a write this process did not see.
   */
  const seenGeneration = generation;
  const last = lastPromotion.get(db);
  if (
    options.quietReuseMs !== undefined &&
    last &&
    last.generation === seenGeneration &&
    !last.truncated &&
    Date.now() - last.at < options.quietReuseMs
  ) {
    return [];
  }
  const rows = await db.all<PromotableRow>(
    `SELECT c.id            AS claim_id,
            o.project_id    AS origin_project_id,
            o.id            AS origin_orchestration_id,
            fr.id           AS origin_fragment_id,
            fr.layer_id     AS origin_layer_id,
            p.executor_worker_id  AS origin_worker_id,
            p.executor_session_ref AS origin_session_ref
       FROM research_claims c
       JOIN research_fragments fr ON fr.id = c.fragment_id
       JOIN research_orchestrations o ON o.id = c.orchestration_id
       LEFT JOIN research_passes p ON p.id = c.pass_id
      WHERE ${ELIGIBLE_SQL}
        AND NOT EXISTS (SELECT 1 FROM shared_findings s WHERE s.claim_id = c.id)
      ORDER BY c.created_at, c.id
      LIMIT ?`,
    [limit] as never[],
  );

  const promoted: string[] = [];
  const now = nowIso();
  for (const row of rows) {
    const id = newId('shf');
    const result = await db.run(
      `INSERT INTO shared_findings
         (id, claim_id, origin_project_id, origin_orchestration_id, origin_fragment_id,
          origin_layer_id, origin_worker_id, origin_session_ref, rule_version, state,
          valid_until, revoked_at, revoked_by_user_id, revoked_reason,
          promoted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', NULL, NULL, NULL, NULL, ?, ?, ?)
       ON CONFLICT (claim_id) DO NOTHING`,
      [
        id,
        row.claim_id,
        row.origin_project_id,
        row.origin_orchestration_id,
        row.origin_fragment_id,
        row.origin_layer_id,
        row.origin_worker_id,
        row.origin_session_ref,
        SHARED_PROMOTION_RULE,
        now,
        now,
        now,
      ] as never[],
    );
    if ((result.changes ?? 0) > 0) promoted.push(id);
  }
  if (promoted.length > 0) invalidate();
  lastPromotion.set(db, {
    // The generation seen *before* the walk: a promotion (or any write that
    // landed during it) moves `generation`, so the next pass walks once more
    // and only a genuinely quiet pass is reused.
    generation: seenGeneration,
    truncated: rows.length >= limit,
    at: Date.now(),
  });
  return promoted;
}

/** When this process last walked the promotable claims, per database. */
const lastPromotion = new WeakMap<object, { generation: number; truncated: boolean; at: number }>();

/**
 * A finding as a reader needs it: the promotion row, plus the claim it points
 * at, read live.
 *
 * The claim fields are *joined*, never stored here. That is what makes a
 * correction to a claim reach every consumer immediately, and what makes this
 * table impossible to use as a second opinion about what a claim says.
 */
export interface SharedFindingEvidence {
  findingId: string;
  claimId: string;
  originProjectId: string;
  originOrchestrationId: string;
  originFragmentId: string | null;
  originLayerId: string | null;
  originWorkerId: string | null;
  originSessionRef: string | null;
  ruleVersion: string;
  state: SharedFindingState;
  validUntil: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  promotedAt: string;
  /** The source's validity ends at this UTC instant, when it named a day. */
  claimExpiresAt?: number;
  /** Whether the claim's recorded invalidating condition was met. */
  claimInvalidated?: boolean;
  /** Live from `research_claims`. */
  claim: string;
  claimType: string;
  sourceUrl: string | null;
  sourceTitle: string | null;
  sourcePublisher: string | null;
  sourceDate: string | null;
  evidenceExcerpt: string | null;
  evidenceLocator: string | null;
  retrievedAt: string | null;
  confidence: number;
  geography: string | null;
  timeframe: string | null;
  population: string | null;
  definition: string | null;
  contradictionState: string;
  contentHash: string;
}

/**
 * Snake case, always, and mapped in this module.
 *
 * Postgres folds an unquoted identifier to lower case, so `AS claimType` comes
 * back as `claimtype` and every camel-cased alias reads `undefined` — on the
 * backend production runs, while the SQLite suite passes. It cost eleven tests
 * here and it is the same shape as the `rowid`/`seq` tiebreak and the three
 * connect tables: **a repository layer over two databases is true or merely
 * compiling, and only the second backend can tell you which.** The repository
 * convention exists for exactly this: columns are snake case in SQL, view types
 * are camel case, and the mapper is the only place the two meet.
 */
const EVIDENCE_COLUMNS = `
  f.id                AS finding_id,
  f.claim_id          AS claim_id,
  f.origin_project_id AS origin_project_id,
  f.origin_orchestration_id AS origin_orchestration_id,
  f.origin_fragment_id AS origin_fragment_id,
  f.origin_layer_id   AS origin_layer_id,
  f.origin_worker_id  AS origin_worker_id,
  f.origin_session_ref AS origin_session_ref,
  f.rule_version      AS rule_version,
  f.state             AS state,
  f.valid_until       AS valid_until,
  f.revoked_at        AS revoked_at,
  f.revoked_reason    AS revoked_reason,
  f.promoted_at       AS promoted_at,
  c.valid_until       AS claim_valid_until,
  c.invalidation_met_at AS claim_invalidation_met_at,
  c.claim             AS claim,
  c.claim_type        AS claim_type,
  c.source_url        AS source_url,
  c.source_title      AS source_title,
  c.source_publisher  AS source_publisher,
  c.source_date       AS source_date,
  c.evidence_excerpt  AS evidence_excerpt,
  c.evidence_locator  AS evidence_locator,
  c.retrieved_at      AS retrieved_at,
  c.confidence        AS confidence,
  c.geography         AS geography,
  c.timeframe         AS timeframe,
  c.population        AS population,
  c.definition        AS definition,
  c.contradiction_state AS contradiction_state,
  c.content_hash      AS content_hash
`;

interface EvidenceRow {
  finding_id: string;
  claim_id: string;
  origin_project_id: string;
  origin_orchestration_id: string;
  origin_fragment_id: string | null;
  origin_layer_id: string | null;
  origin_worker_id: string | null;
  origin_session_ref: string | null;
  rule_version: string;
  state: string;
  valid_until: string | null;
  revoked_at: string | null;
  revoked_reason: string | null;
  promoted_at: string;
  claim_valid_until: string | null;
  claim_invalidation_met_at: string | null;
  claim: string;
  claim_type: string;
  source_url: string | null;
  source_title: string | null;
  source_publisher: string | null;
  source_date: string | null;
  evidence_excerpt: string | null;
  evidence_locator: string | null;
  retrieved_at: string | null;
  confidence: number;
  geography: string | null;
  timeframe: string | null;
  population: string | null;
  definition: string | null;
  contradiction_state: string;
  content_hash: string;
}

function mapEvidence(row: EvidenceRow): SharedFindingEvidence {
  // A source date holds through its whole UTC day.
  const validDay = row.claim_valid_until ? Date.parse(row.claim_valid_until) : NaN;
  return {
    findingId: row.finding_id,
    claimId: row.claim_id,
    originProjectId: row.origin_project_id,
    originOrchestrationId: row.origin_orchestration_id,
    originFragmentId: row.origin_fragment_id,
    originLayerId: row.origin_layer_id,
    originWorkerId: row.origin_worker_id,
    originSessionRef: row.origin_session_ref,
    ruleVersion: row.rule_version,
    state: row.state as SharedFindingState,
    validUntil: row.valid_until,
    revokedAt: row.revoked_at,
    revokedReason: row.revoked_reason,
    promotedAt: row.promoted_at,
    claimExpiresAt: Number.isFinite(validDay) ? validDay + 86_400_000 : undefined,
    claimInvalidated: row.claim_invalidation_met_at !== null,
    claim: row.claim,
    claimType: row.claim_type,
    sourceUrl: row.source_url,
    sourceTitle: row.source_title,
    sourcePublisher: row.source_publisher,
    sourceDate: row.source_date,
    evidenceExcerpt: row.evidence_excerpt,
    evidenceLocator: row.evidence_locator,
    retrievedAt: row.retrieved_at,
    // Postgres returns REAL as a number and SQLite does too, but a driver that
    // handed back a string would produce a confidence nothing could compare.
    confidence: Number(row.confidence),
    geography: row.geography,
    timeframe: row.timeframe,
    population: row.population,
    definition: row.definition,
    contradictionState: row.contradiction_state,
    contentHash: row.content_hash,
  };
}

/**
 * Every finding that may be reused right now.
 *
 * The finding must be active and within its reuse horizon. Its claim must
 * still be current and satisfy the eligibility rule with its live fragment.
 *
 * `excludeProjectId` leaves out the asking project's own findings, because they
 * already reach it through its own archive and counting them twice would make
 * one publisher look like two.
 *
 * Ordered by columns both dialects have. There is no `rowid` tiebreak here on
 * purpose: `dialect.ts` rewrites `rowid` to `seq`, and a tiebreak on a column
 * only one backend has is how an ORDER BY comes to be true in one dialect and
 * throw in the other.
 */
export async function eligibleFindings(input: {
  excludeProjectId?: string;
  now?: string;
  limit?: number;
}): Promise<SharedFindingEvidence[]> {
  const limit = Math.max(1, Math.min(1000, input.limit ?? 500));
  // An explicit clock is a caller asking about a particular moment; a cached
  // answer computed at another one cannot be reused for it. Inside a
  // transaction the rows may be uncommitted, and must not outlive a rollback.
  if (input.now !== undefined || inTransaction()) {
    return await readEligible(input.excludeProjectId ?? null, input.now ?? nowIso(), limit);
  }
  return await eligibleFromCache(input.excludeProjectId ?? null, limit);
}

async function readEligible(
  excludeProjectId: string | null,
  now: string,
  limit: number,
): Promise<SharedFindingEvidence[]> {
  const params: unknown[] = [now, now.slice(0, 10)];
  let exclusion = '';
  if (excludeProjectId) {
    exclusion = 'AND f.origin_project_id <> ?';
    params.push(excludeProjectId);
  }
  params.push(limit);

  return (await getDb().all<EvidenceRow>(
    `SELECT ${EVIDENCE_COLUMNS}
       FROM shared_findings f
       JOIN research_claims c ON c.id = f.claim_id
       JOIN research_fragments fr ON fr.id = c.fragment_id
      WHERE ${LIVE_FINDING_SQL}
        ${exclusion}
      ORDER BY f.promoted_at DESC, f.id DESC
      LIMIT ?`,
    params as never[],
  )).map(mapEvidence);
}

/*
 * INF-6c: the read above is a three-way join that re-derives the rule over
 * every promoted claim, and production called it 6,741 times in two and a half
 * hours at 470 ms mean (max 136 s) — once per archive check and once per
 * reconciliation, over a pool that changes a few times a day.
 *
 * So the answer is reused while nothing it depends on can have changed, and the
 * test for that is rows, not a timer alone:
 *
 *   * every write that can change it goes through this module — a promotion,
 *     a revocation, a horizon, and `touchSharedFinding*`, which `research.ts`
 *     calls when a claim's acceptance, contradiction or invalidation changes,
 *     or when a fragment's status moves. Each bumps
 *     `generation` in this process at once, and moves `updated_at`, which
 *     another process sees in the marker below;
 *   * the marker — the pool's row count and newest `updated_at` — is one
 *     aggregate over `shared_findings` alone, read on every call;
 *   * a horizon passing changes no row, so a cached answer expires at the
 *     earliest manual horizon or underlying claim's validity boundary;
 *   * and whatever none of those sees (a second process whose clock is behind,
 *     a write that bypassed this module) is bounded by `CACHE_TTL_MS`.
 *
 * Keyed by the database handle, so a test's fresh database never sees another
 * one's answer. It is a memo of one query, not a second source of truth: every
 * entry is the exact rows that query returned.
 */
const CACHE_TTL_MS = 60_000;
let generation = 0;

interface CachedAnswer {
  generation: number;
  marker: string;
  nextExpiry: number;
  computedAt: number;
  rows: SharedFindingEvidence[];
}

const caches = new WeakMap<object, Map<string, CachedAnswer>>();

/**
 * Note, in this process, that something the eligible pool depends on was
 * written: now, and again once the writer's transaction commits, so a read
 * that ran in between cannot keep the pre-write answer.
 */
function invalidate(): void {
  generation += 1;
  afterCommit(() => {
    generation += 1;
  });
}

async function eligibleFromCache(excludeProjectId: string | null, limit: number): Promise<SharedFindingEvidence[]> {
  const db = getDb();
  const now = nowIso();
  const seenGeneration = generation;
  const marker = await getDb().get<{ n: number; newest: string | null; next_expiry: string | null }>(
    `SELECT COUNT(*) AS n, MAX(updated_at) AS newest,
            MIN(CASE WHEN state = 'ACTIVE' AND valid_until > ? THEN valid_until END) AS next_expiry
       FROM shared_findings`,
    [now],
  );
  const markerText = `${Number(marker?.n ?? 0)}|${marker?.newest ?? ''}`;
  let byKey = caches.get(db);
  if (!byKey) {
    byKey = new Map();
    caches.set(db, byKey);
  }
  const key = `${excludeProjectId ?? ''}|${limit}`;
  const cached = byKey.get(key);
  if (
    cached &&
    cached.generation === seenGeneration &&
    cached.marker === markerText &&
    Date.now() - cached.computedAt < CACHE_TTL_MS &&
    Date.parse(now) < cached.nextExpiry
  ) {
    return cached.rows;
  }
  const rows = await readEligible(excludeProjectId, now, limit);
  let nextExpiry = marker?.next_expiry ? Date.parse(marker.next_expiry) : Infinity;
  // Only a finding already in this answer can affect it by expiring.
  for (const row of rows) {
    if (row.claimExpiresAt !== undefined) nextExpiry = Math.min(nextExpiry, row.claimExpiresAt);
  }
  // A write that landed while this read ran leaves the next call to read again.
  if (generation === seenGeneration) {
    byKey.set(key, {
      generation: seenGeneration,
      marker: markerText,
      nextExpiry,
      computedAt: Date.now(),
      rows,
    });
  }
  return rows;
}

/**
 * Every finding, eligible or not, for a person reading the pool.
 *
 * A revoked or expired finding is *shown* with its reason rather than hidden:
 * somebody asking "why is this not being reused" must be able to find out,
 * and a row that vanished answers nothing. It is `eligibleFindings` that
 * decides what Brain may actually reuse, and nothing here widens that.
 */
export async function listFindings(input: { limit?: number } = {}): Promise<SharedFindingEvidence[]> {
  const limit = Math.max(1, Math.min(1000, input.limit ?? 200));
  return (await getDb().all<EvidenceRow>(
    `SELECT ${EVIDENCE_COLUMNS}
       FROM shared_findings f
       JOIN research_claims c ON c.id = f.claim_id
      ORDER BY f.promoted_at DESC, f.id DESC
      LIMIT ?`,
    [limit] as never[],
  )).map(mapEvidence);
}

export async function getFinding(id: string): Promise<SharedFinding | null> {
  const row = await getDb().get<SharedFindingRow>(
    'SELECT * FROM shared_findings WHERE id = ?',
    [id],
  );
  return row ? mapFinding(row) : null;
}

/**
 * Withdraw a finding from the shared pool.
 *
 * Guarded on the state it is leaving, so two people pressing it produce one
 * revocation and one ordinary refusal. It destroys nothing: the row keeps its
 * id, its origin, its rule and — now — who withdrew it and why. The claim it
 * points at is not touched at all, because a finding being unsuitable for reuse
 * elsewhere is not the same fact as the evidence being wrong.
 */
export async function revokeFinding(input: {
  id: string;
  userId: string;
  reason: string;
}): Promise<SharedFinding | null> {
  const now = nowIso();
  const result = await getDb().run(
    `UPDATE shared_findings
        SET state = 'REVOKED', revoked_at = ?, revoked_by_user_id = ?,
            revoked_reason = ?, updated_at = ?
      WHERE id = ? AND state = 'ACTIVE'`,
    [now, input.userId, input.reason, now, input.id] as never[],
  );
  invalidate();
  if ((result.changes ?? 0) === 0) return null;
  return getFinding(input.id);
}

/**
 * Declare how long a finding is good for.
 *
 * Nothing derives this: an absolute horizon is a judgement about the world and
 * Brain has no row that states one. Staleness *relative to a question* is a
 * different fact and is already decided by the coverage classifier's own
 * timeframe verdict, which is why it is deliberately not duplicated here.
 */
export async function setFindingHorizon(input: {
  id: string;
  validUntil: string | null;
}): Promise<SharedFinding | null> {
  const result = await getDb().run(
    `UPDATE shared_findings SET valid_until = ?, updated_at = ?
      WHERE id = ? AND state = 'ACTIVE'`,
    [input.validUntil, nowIso(), input.id] as never[],
  );
  invalidate();
  if ((result.changes ?? 0) === 0) return null;
  return getFinding(input.id);
}

/**
 * Note that something reuse eligibility reads about a claim changed, so anything
 * keyed on the shared pool's `updated_at` (the continuation pass's archive
 * marker) sees it. One indexed write on the unique `claim_id`; a no-op for a
 * claim that was never promoted.
 */
export async function touchSharedFindingForClaim(claimId: string): Promise<void> {
  invalidate();
  await getDb().run('UPDATE shared_findings SET updated_at = ? WHERE claim_id = ?', [nowIso(), claimId]);
}

/** The same, for every finding whose claim belongs to a fragment (its status is read by `ELIGIBLE_SQL`). */
export async function touchSharedFindingsForFragment(fragmentId: string): Promise<void> {
  invalidate();
  await getDb().run(
    `UPDATE shared_findings SET updated_at = ?
      WHERE claim_id IN (SELECT id FROM research_claims WHERE fragment_id = ?)`,
    [nowIso(), fragmentId],
  );
}

/**
 * Which of these claims are eligible findings right now — promoted, active,
 * inside any horizon, and passing `ELIGIBLE_SQL` on the live claim — for a
 * reader that holds structured rows filed from claims (a construction fact)
 * and must reuse only the validated ones (§31). Read in chunks; the same rule
 * `eligibleFindings` applies, never a copy of it.
 */
export async function eligibleClaimIds(claimIds: readonly string[], now: string = nowIso()): Promise<Set<string>> {
  const out = new Set<string>();
  const unique = [...new Set(claimIds)];
  for (let i = 0; i < unique.length; i += 400) {
    const chunk = unique.slice(i, i + 400);
    const rows = await getDb().all<{ claim_id: string }>(
      `SELECT f.claim_id
         FROM shared_findings f
         JOIN research_claims c ON c.id = f.claim_id
         JOIN research_fragments fr ON fr.id = c.fragment_id
        WHERE f.claim_id IN (${chunk.map(() => '?').join(',')})
          AND ${LIVE_FINDING_SQL}`,
      [...chunk, now, now.slice(0, 10)] as never[],
    );
    for (const row of rows) out.add(row.claim_id);
  }
  return out;
}
