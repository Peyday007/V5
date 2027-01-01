/**
 * The app-session planning adapter as MCP tools (sessionPlanning.ts). The owner's Claude app
 * session reaches them through the same connector and the same authorization as the operator
 * tools: reading a goal needs project READ; every write needs operator WRITE on the goal's
 * project. Planning authority is all these grant — no tool here spends, contacts a buyer,
 * resumes a goal or writes a verified fact; a refusal names the exact scope it lacks.
 */
import { authorize, MUTATING, READ_ONLY, optionalInteger, optionalString, requiredString, type McpTool } from './toolkit.ts';
import { decideProjectAccess } from '../services/identity/policy.ts';
import { invalidInput, notFoundError } from './errors.ts';
import { getWorkstream } from '../repos/register.ts';
import type { Principal } from '../domain/types.ts';
import type { PlanExecutor } from '../domain/planReady.ts';
import { REVISION_SCHEMA } from '../domain/sessionPlanning.ts';

export { REVISION_SCHEMA };

export async function goalProject(goalId: string): Promise<string> {
  const goal = await getWorkstream(goalId);
  if (!goal?.projectId) throw notFoundError();
  return goal.projectId;
}

/**
 * Planning WRITE on one goal: operator authority on its project, or the queue's grant — a live lease on that goal's
 * PLAN_CONTINUE item (the planning work a continuation queued), which authorizes this goal's planning writes and
 * nothing else (like a PLAN_REVIEW lease authorizes one review).
 */
export async function authorizePlanningWrite(principal: Principal, projectId: string, goalId: string): Promise<void> {
  if (decideProjectAccess(principal, projectId, 'WRITE', 'operator:act').allowed) return;
  await authorize(principal, projectId, 'WRITE', 'queue:complete');
  const { leasedContinuationFor } = await import('../services/planning/sessionPlanning.ts');
  if (!(await leasedContinuationFor(principal.id, goalId))) throw notFoundError();
}

/** The session executor: the connected principal plus the app session it speaks for. */
function sessionExecutor(principal: Principal, args: Record<string, unknown>): PlanExecutor {
  const session = requiredString(args, 'session_id');
  return { kind: 'APP_SESSION', id: `${principal.id}/${session}`, model: optionalString(args, 'model') };
}

function objectArg(args: Record<string, unknown>, field: string): Record<string, unknown> {
  const v = args[field];
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw invalidInput(`${field} must be an object.`);
  return v as Record<string, unknown>;
}

const SESSION = {
  session_id: { type: 'string', description: 'The app session this call speaks for (stable across a resumed session).' },
  model: { type: 'string', description: 'The model executing in that session, e.g. claude-opus-5-5.' },
} as const;

async function guarded(fn: () => Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    return (await fn()) as Record<string, unknown>;
  } catch (err) {
    const { PlanningRefusal } = await import('../services/planning/sessionPlanning.ts');
    if (err instanceof PlanningRefusal) return { ok: false, refused: true, reason: err.message, scope: err.scope };
    throw err;
  }
}

const contractTool: McpTool = {
  name: 'brain_planning_contract',
  title: 'Planning: establish the goal contract',
  description:
    "State the goal contract the session plans against: the owner's words verbatim, their source, and the interpreted " +
    'terms (target, window, total-spend cap, pre-proof cap, exposure cap, proof condition, owner hours and physical work, ' +
    'exclusions, evidence exclusions), all money in cents, null where the owner set none. Refused when a term differs ' +
    'from the goal Brain stored without an explanation. A changed contract invalidates revisions built on the old one.',
  inputSchema: {
    type: 'object',
    properties: {
      goal_id: { type: 'string' },
      words: { type: 'string' },
      source: { type: 'object' },
      terms: { type: 'object' },
      explanations: { type: 'object' },
      ...SESSION,
    },
    required: ['goal_id', 'words', 'source', 'terms', 'session_id'],
    additionalProperties: false,
  },
  annotations: { title: 'Planning: contract', ...MUTATING, idempotentHint: true },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    await authorize(principal, projectId, 'WRITE', 'operator:act');
    const { establishContract } = await import('../services/planning/sessionPlanning.ts');
    return {
      projectId,
      value: await guarded(() => establishContract({ goalId, words: requiredString(args, 'words'), source: objectArg(args, 'source') as never, terms: objectArg(args, 'terms') as never, explanations: (args['explanations'] ?? {}) as never, actor: sessionExecutor(principal, args) })),
    };
  },
};

/*
 * One context list alone, uncut and paged. A revision must place every mustAccount opening in `chain` or `excluded` and
 * name its parent, but the full context is fitted to the app's result budget and halves its longest lists until it fits
 * (production, 2026-12-16, goal wst_2e937999…: "mustAccount: only the first 81 of 162 shown", "revisions: only the first
 * 14 of 53 shown", the PLAN_CONTINUE parent absent), so no worker could build a complete revision and the item burned 5
 * of 6 attempts. A page is sized to fit the budget whole, so `fitted` never compacts it, and `nextOffset` reaches the end.
 */
const CONTEXT_SECTIONS = ['mustAccount', 'revisions', 'fulfilers'] as const;
const SECTION_PAGE_MAX = 200;

async function contextSection(goalId: string, section: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!(CONTEXT_SECTIONS as readonly string[]).includes(section)) throw invalidInput(`section must be one of ${CONTEXT_SECTIONS.join(', ')}.`);
  const offset = optionalInteger(args, 'offset') ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw invalidInput('offset must be a nonnegative integer.');
  const limit = optionalInteger(args, 'limit') ?? SECTION_PAGE_MAX;
  if (!Number.isSafeInteger(limit) || limit < 1) throw invalidInput('limit must be a positive integer.');
  const svc = await import('../services/planning/sessionPlanning.ts');
  let all: unknown[];
  if (section === 'mustAccount') {
    all = await svc.accountForIds(goalId);
  } else if (section === 'fulfilers') {
    all = await svc.contextFulfilers(goalId);
  } else {
    const contract = await svc.currentContract(goalId);
    all = (await svc.revisions(goalId)).map((r) => ({ revisionId: r.revisionId, digest: r.digest, parentRevisionId: r.parentRevisionId ?? null, stance: r.stance, contractDigest: r.contractDigest, stale: r.contractDigest !== contract?.digest }));
  }
  const page = (n: number) => {
    const items = all.slice(offset, offset + n);
    const next = offset + items.length;
    return { goalId, section, total: all.length, offset, limit: n, items, nextOffset: next < all.length ? next : null };
  };
  // Shortened, never cut: halve the page until it fits the app's budget with room to spare, so `fitted` leaves it whole.
  let n = Math.min(limit, SECTION_PAGE_MAX);
  let out = page(n);
  while (n > 1 && Buffer.byteLength(JSON.stringify(out), 'utf8') > APP_RESULT_BUDGET_BYTES * 0.9) out = page((n = Math.ceil(n / 2)));
  return out;
}

const contextTool: McpTool = {
  name: 'brain_planning_context',
  title: 'Planning: the goal-scoped context',
  description:
    "The goal contract, the stored goal's terms, the goal-linked openings with their card facts, the exclusions, the " +
    'open check problems, the revision history (stale ones marked) and the last review — what the next decision needs. ' +
    '`fulfilers` gives each opening to account for its recorded fulfiller, never shortened: a DELIVER step names a ' +
    'provider exactly as it appears there. With `need_id`, only that research question and every claim submitted for it, ' +
    'whole: what a verifier judges, never cut to fit the full context. With `section` (`mustAccount`, `revisions` or `fulfilers`), only ' +
    'that list, uncut and paged: `items` from `offset` (default 0), at most `limit` per page, with `total` and `nextOffset` ' +
    '(null on the last page) — follow `nextOffset` to read every id a revision must account for, and every revision ' +
    '(revisionId, digest, parentRevisionId, stance, contractDigest, stale), and every recorded fulfiller (opportunityId, by, ' +
    'name, capability, capabilityState), whatever the full context had to compact or withhold.',
  inputSchema: {
    type: 'object',
    properties: {
      goal_id: { type: 'string' },
      need_id: { type: 'string', description: 'One research question (cnd_...): returns it with its submitted claims, uncut.' },
      section: { type: 'string', enum: [...CONTEXT_SECTIONS], description: 'One list alone, uncut and paged: the openings a revision must account for, the revision history, or each opening\'s recorded fulfiller.' },
      offset: { type: 'integer', minimum: 0, description: 'With `section`: the first item to return (default 0). Pass the previous page\'s `nextOffset`.' },
      limit: { type: 'integer', minimum: 1, maximum: SECTION_PAGE_MAX, description: `With \`section\`: items per page (default and maximum ${SECTION_PAGE_MAX}); a page is shortened, never cut, to fit one result.` },
    },
    required: ['goal_id'],
    additionalProperties: false,
  },
  annotations: { title: 'Planning: context', ...READ_ONLY },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    await authorize(principal, projectId, 'READ', 'project:read');
    const section = optionalString(args, 'section');
    if (section) return { projectId, value: await contextSection(goalId, section, args) };
    /*
     * A verifier's question, alone. The full context is fitted to the app's result budget and keeps only the first
     * questions, so a verifier reading it for a later question saw none of the claims it was to judge — production,
     * 2026-12-01: four sessions in a row released PLAN_VERIFY wki_883c… ("planning_context cuts questions to 17 … none
     * of its four claims can be read") and the bin used all six attempts.
     */
    const needId = typeof args['need_id'] === 'string' && args['need_id'] ? String(args['need_id']) : null;
    if (needId) {
      const { openQuestions } = await import('../services/planning/sessionPlanning.ts');
      const question = (await openQuestions(goalId)).find((q) => q.needId === needId) ?? null;
      return { projectId, value: { goalId, needId, question } };
    }
    const { planningContext, blindReviewOf } = await import('../services/planning/sessionPlanning.ts');
    const { reviewsVisibleTo } = await import('../domain/planReady.ts');
    const blind = await blindReviewOf(goalId, principal.id);
    return {
      projectId,
      value: await guarded(async () => {
        const ctx = await planningContext(goalId);
        // A reviewer holding a review it has not recorded does not see another reviewer's verdict on that revision.
        if (!blind || !ctx.lastReview) return ctx;
        const { reviews, withheld } = reviewsVisibleTo([ctx.lastReview], principal.id, blind);
        return { ...ctx, lastReview: reviews[0] ?? null, reviewsWithheld: withheld };
      }),
    };
  },
};

const routesTool: McpTool = {
  name: 'brain_planning_admit_routes',
  title: 'Planning: submit candidate routes',
  description:
    'Submit candidate routes (the route proposer’s JSON shape: title, payer, offer, channel, mechanism, price, performer, ' +
    'fulfiller, directCost (null when unknown), capital, daysToFirstCash, buyerCount, assumptions, grounds…). Each goes ' +
    'through Brain’s own route parser and writer as a hypothesis; rejected routes return the parser’s reason.',
  inputSchema: {
    type: 'object',
    properties: { goal_id: { type: 'string' }, routes: { type: 'array', items: { type: 'object' } }, ...SESSION },
    required: ['goal_id', 'routes', 'session_id'],
    additionalProperties: false,
  },
  annotations: { title: 'Planning: admit routes', ...MUTATING, idempotentHint: true },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    await authorizePlanningWrite(principal, projectId, goalId);
    if (!Array.isArray(args['routes'])) throw invalidInput('routes must be an array.');
    const { admitRoutes } = await import('../services/planning/sessionPlanning.ts');
    return { projectId, value: await guarded(() => admitRoutes({ goalId, routes: args['routes'] as unknown[], actor: sessionExecutor(principal, args) })) };
  },
};

const brainTool: McpTool = {
  name: 'brain_planning_run_brain',
  title: 'Planning: run Brain’s planner on the goal',
  description: "Run Brain's real planner (readGoalPlan) on the goal and return its complete summary; a failure is returned as a failure. On a large project the planner can take longer than one call may wait: the answer is then `running: true` — the run keeps going and records its reading when it finishes; call again in a minute to get it.",
  inputSchema: { type: 'object', properties: { goal_id: { type: 'string' }, ...SESSION }, required: ['goal_id', 'session_id'], additionalProperties: false },
  annotations: { title: 'Planning: run Brain', ...MUTATING, idempotentHint: true },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    await authorizePlanningWrite(principal, projectId, goalId);
    const { runBrain, fitContext } = await import('../services/planning/sessionPlanning.ts');
    // Its reading is fitted like the context (production, 2026-11-28, Cash Mode 1: a finished run's reading of ~25
    // openings with their records came back "too large to return"); the full reading stays recorded for the checks.
    return { projectId, value: fitContext((await guarded(() => runBrain({ goalId, actor: sessionExecutor(principal, args) }))) as unknown as Record<string, unknown>) };
  },
};

const researchTool: McpTool = {
  name: 'brain_planning_research',
  title: 'Planning: submit research for an open question',
  description:
    'Submit sourced claims answering one open research question (the context lists them, parked ones marked): each with its claim, ' +
    'source URL, title, publisher, the date the source prints, the verbatim passage and where it is. They enter Brain\'s research ' +
    'packet for that question unaccepted; each claim\'s source validation comes back now, and only the evidence gate, on an ' +
    'independent verifier\'s reading (brain_planning_verify_research), can accept it. Or unanswered=true after a search that found nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      goal_id: { type: 'string' }, need_id: { type: 'string' }, method: { type: 'string' },
      claims: {
        type: 'array',
        items: {
          type: 'object', required: ['claim', 'sourceUrl', 'evidenceExcerpt', 'evidenceLocator'],
          properties: {
            claim: { type: 'string' }, sourceUrl: { type: 'string', description: 'The page the claim comes from.' },
            evidenceExcerpt: { type: 'string', description: 'The passage on that page, quoted.' }, evidenceLocator: { type: 'string', description: 'Where on the page (section, heading, row).' },
            sourceTitle: { type: 'string' }, sourcePublisher: { type: 'string' }, sourceDate: { type: 'string' }, primarySource: { type: 'boolean' },
          },
        },
      },
      unanswered: { type: 'boolean' }, ...SESSION,
    },
    required: ['goal_id', 'need_id', 'method', 'session_id'],
    additionalProperties: false,
  },
  annotations: { title: 'Planning: research', ...MUTATING, idempotentHint: false },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    await authorizePlanningWrite(principal, projectId, goalId);
    const { answerResearch } = await import('../services/planning/sessionPlanning.ts');
    const claims = Array.isArray(args['claims']) ? (args['claims'] as Record<string, unknown>[]).map(claimArg) : [];
    return { projectId, value: await guarded(() => answerResearch({ goalId, needId: requiredString(args, 'need_id'), actor: sessionExecutor(principal, args), method: requiredString(args, 'method'), claims, unanswered: args['unanswered'] === true })) };
  },
};

const verifyResearchTool: McpTool = {
  name: 'brain_planning_verify_research',
  title: 'Planning: verify submitted research through the evidence gate',
  description:
    'An independent verifier (never the researcher) reads each submitted claim\'s source and answers whether it supports the claim and ' +
    'whether its geography, timeframe, population and definitions match the question (MATCH, MISMATCH, UNKNOWN, NOT_APPLICABLE, UNSTATED), ' +
    'plus whether the research is SUFFICIENT. Brain\'s evidence gate decides each claim; an accepted one becomes the card\'s evidence and ' +
    'the planner reruns. Returns acceptance or each rejection reason and what changed in the planning input.',
  inputSchema: {
    type: 'object',
    properties: { goal_id: { type: 'string' }, need_id: { type: 'string' }, verdicts: { type: 'array', items: { type: 'object' } }, sufficiency: { type: 'string', enum: ['SUFFICIENT', 'INSUFFICIENT'] }, ...SESSION },
    required: ['goal_id', 'need_id', 'verdicts', 'sufficiency', 'session_id'],
    additionalProperties: false,
  },
  annotations: { title: 'Planning: verify research', ...MUTATING, idempotentHint: false },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    const { verifyResearch, leasedVerificationFor } = await import('../services/planning/sessionPlanning.ts');
    // Operator authority, or the queue's grant: a live lease on this question's PLAN_VERIFY item, not the researcher's.
    if (!decideProjectAccess(principal, projectId, 'WRITE', 'operator:act').allowed) {
      await authorize(principal, projectId, 'WRITE', 'queue:complete');
      if (!(await leasedVerificationFor(principal.id, requiredString(args, 'need_id')))) throw notFoundError();
    }
    return { projectId, value: await guarded(() => verifyResearch({ goalId, needId: requiredString(args, 'need_id'), verifier: sessionExecutor(principal, args), verdicts: verdictsArg(args) as never, sufficiency: sufficiencyArg(args) })) };
  },
};

/*
 * A verification is a judgement of every claim; a call without one is not a verdict of INSUFFICIENT (run 11, d01: a call
 * with no verdicts and no sufficiency was taken as one, blocked the fragment, and the verifier's real reading was then
 * refused as already judged). The schema already marks both required; the transport now refuses rather than defaults.
 */
/*
 * One research claim, read under the names callers use (production, 2026-11-28, Cash Mode 1: claims sent as
 * source_url / excerpt / locator / passage were recorded as NO_URL and NO_EVIDENCE although they carried both, because
 * only the camelCase names were read). A claim naming no source or no passage under any of them is refused by name.
 */
export function claimArg(o: Record<string, unknown>, i = 0) {
  const pick = (...keys: string[]): unknown => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null && String(v).trim() !== '');
  const text = (...keys: string[]) => { const v = pick(...keys); return v === undefined ? '' : String(v); };
  const opt = (...keys: string[]) => { const v = pick(...keys); return v === undefined ? null : String(v); };
  const out = {
    claim: text('claim', 'statement'),
    sourceUrl: text('sourceUrl', 'source_url', 'url', 'source'),
    sourceTitle: opt('sourceTitle', 'source_title', 'title'),
    sourcePublisher: opt('sourcePublisher', 'source_publisher', 'publisher'),
    sourceDate: opt('sourceDate', 'source_date', 'publishedDate', 'date'),
    evidenceExcerpt: text('evidenceExcerpt', 'evidence_excerpt', 'excerpt', 'quote', 'verbatim', 'passage'),
    evidenceLocator: text('evidenceLocator', 'evidence_locator', 'locator', 'where', 'location'),
    primarySource: (pick('primarySource', 'primary_source') === true) || pick('sourceClass') === 'PRIMARY',
    // How it was measured and what would withdraw it (W-11/W-12), carried to the gate as its other door carries them.
    invalidatedBy: opt('invalidatedBy', 'invalidated_by'),
    validUntil: opt('validUntil', 'valid_until'),
    measurementMethod: opt('measurementMethod', 'measurement_method', 'method'),
    sampleSize: Number.isSafeInteger(Number(pick('sampleSize', 'sample_size'))) && Number(pick('sampleSize', 'sample_size')) > 0 ? Number(pick('sampleSize', 'sample_size')) : null,
  };
  const missing = [!out.claim && 'claim', !out.sourceUrl && 'sourceUrl', !out.evidenceExcerpt && 'evidenceExcerpt (the quoted passage)', !out.evidenceLocator && 'evidenceLocator (where on the page)'].filter(Boolean);
  if (missing.length) throw invalidInput(`claims[${i}] needs ${missing.join(', ')}`);
  return out;
}

export function verdictsArg(args: Record<string, unknown>): unknown[] {
  const v = args['verdicts'];
  if (!Array.isArray(v) || v.length === 0) throw invalidInput('`verdicts` is required: one verdict per submitted claim (see brain_planning_context)');
  // Each verdict in the shape the gate reads (run 15, fleet-2: a verdict sent its reasoning as `basis`, not `note`, and
  // the gate threw on every attempt, so the research could never be judged).
  v.forEach((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>;
    const scope = o['scopeMatch'] as Record<string, unknown> | undefined;
    const missing = [
      typeof o['claimId'] !== 'string' ? 'claimId' : null,
      typeof o['supportsClaim'] !== 'boolean' ? 'supportsClaim (true or false)' : null,
      typeof o['note'] !== 'string' ? 'note (what the source says, in your words)' : null,
      !scope || typeof scope !== 'object' || ['geography', 'timeframe', 'population', 'definitions'].some((k) => typeof scope[k] !== 'string') ? 'scopeMatch {geography, timeframe, population, definitions}' : null,
    ].filter(Boolean);
    if (missing.length) throw invalidInput(`verdicts[${i}] needs ${missing.join(', ')}`);
  });
  return v;
}
export function sufficiencyArg(args: Record<string, unknown>): 'SUFFICIENT' | 'INSUFFICIENT' {
  const s = args['sufficiency'];
  if (s !== 'SUFFICIENT' && s !== 'INSUFFICIENT') throw invalidInput('`sufficiency` is required: SUFFICIENT or INSUFFICIENT');
  return s;
}

/*
 * The revision's shape, stated to the caller. Production, 2026-11-28 (Cash Mode 1, the owner's Claude app): with the
 * revision declared only as `{type: 'object'}`, the app's model sent `strategy` as a sentence and `chain` as bare
 * opening ids on all three of its submits (req_nCcmZgPf0SDt, req_zqzWnNHfVlwa, req_I-7_5uk8sDO9) and again at 03:41Z,
 * because nothing it could read said otherwise. Guidance only: `shapeProblems` remains the refusal, by path.
 */

const revisionTool: McpTool = {
  name: 'brain_planning_submit_revision',
  title: 'Planning: submit a plan revision',
  description:
    'Submit a plan revision (stance, strategy, alternatives, steps, cash sequence, proof day, quantities with UNKNOWN as null, ' +
    'sources with population and buyer match (and `opportunityId` for a public source about an opening the session discovered), ' +
    'validation (for a conditional plan, `decides`: the chain link(s) whose measurement decides whether it goes on) or no-plan ' +
    'reasoning, reach with its calibration, answers to the last review). Every opening in the context\'s `mustAccount` goes in `chain` (weighed) or ' +
    '`excluded` (with why, e.g. outside a changed objective). A no-plan or conditional result states `members` for every opening ' +
    'it weighs: deals needed at its price, direct cost, capital per cycle and `settlesDay`, null exactly where that link is ' +
    'unestablished; a test that measures CONVERSION by selling also measures FULFILMENT where it is unestablished, and states ' +
    '`validation.threshold` {paid, of, reach} so passing it carries the target. Under an owner-hours limit each member states ' +
    '`ownerHours`. A quantity is EVIDENCED only on a source Brain\'s evidence gate did not reject. Brain checks ' +
    'it against the contract and its planner and returns every concrete problem to revise.',
  inputSchema: { type: 'object', properties: { revision: REVISION_SCHEMA, ...SESSION }, required: ['revision', 'session_id'], additionalProperties: false },
  annotations: { title: 'Planning: submit revision', ...MUTATING, idempotentHint: false },
  run: async (args, { principal }) => {
    const revision = objectArg(args, 'revision');
    const goalId = String(revision['goalId'] ?? '');
    const projectId = await goalProject(goalId);
    await authorizePlanningWrite(principal, projectId, goalId);
    const { submitRevision } = await import('../services/planning/sessionPlanning.ts');
    return { projectId, value: await guarded(() => submitRevision({ revision: revision as never, actor: sessionExecutor(principal, args) })) };
  },
};

const reviewTool: McpTool = {
  name: 'brain_planning_review',
  title: 'Planning: record an independent review',
  description:
    'Record a reviewer’s verdict (PASS, REVISE or UNAVAILABLE) on one revision, with reasons and findings. The reviewer is ' +
    'explicitly identified (reviewer_kind, reviewer_id, reviewer_model); the author reviewing itself is recorded and never certifies.',
  inputSchema: {
    type: 'object',
    properties: {
      goal_id: { type: 'string' }, revision_id: { type: 'string' },
      check_id: { type: 'string', description: 'For PASS, the exact currentCheck.checkId read from brain_planning_state and reviewed; do not substitute a newer check.' },
      reviewer_kind: { type: 'string', enum: ['APP_SESSION', 'OPERATOR', 'MODEL', 'PERSON'] }, reviewer_id: { type: 'string' }, reviewer_model: { type: 'string' },
      verdict: { type: 'string', enum: ['PASS', 'REVISE', 'UNAVAILABLE'] }, reasons: { type: 'string' }, findings: { type: 'array', items: { type: 'string' } }, resolution: { type: 'string' },
      stop_key: { type: 'string', description: 'A stop-review item only: the proposed stop (brain_planning_state continuation.stopKey) this verdict judges. PASS: nothing useful is left; REVISE: name what is.' },
      conditions: {
        type: 'array',
        description:
          'REVISE only: each condition you propose, that a chain link of an opening is not established. basis EVIDENCE cites the card fact ' +
          '(field) that shows it; MISSING_PREREQUISITE names a field no EVIDENCE fact on the card carries. A condition without either is refused.',
        items: {
          type: 'object',
          properties: { opportunityId: { type: 'string' }, link: { type: 'string' }, basis: { type: 'string', enum: ['EVIDENCE', 'MISSING_PREREQUISITE'] }, field: { type: 'string' }, why: { type: 'string' }, defect: { type: 'string', enum: ['PERSON_WORD', 'CONTRADICTED', 'NOT_A_PURCHASE'], description: 'Against a price Brain\u2019s planner establishes: the defect the record shows. Required there.' }, nonPurchase: { type: 'string', enum: ['REWARD', 'BOUNTY', 'GRANT', 'PRIZE', 'REBATE', 'SETTLEMENT', 'WAGE', 'ANOTHER_BUYERS_CLAIM'], description: 'With NOT_A_PURCHASE: what payment the figure is instead. A directly comparable offer\u2019s current price is an evidenced price, not one of these.' } },
          required: ['opportunityId', 'link', 'basis', 'field', 'why'],
          additionalProperties: false,
        },
      },
    },
    required: ['goal_id', 'revision_id', 'reviewer_kind', 'reviewer_id', 'verdict'],
    additionalProperties: false,
  },
  annotations: { title: 'Planning: review', ...MUTATING, idempotentHint: false },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    const { recordReview, leasedReviewFor, recordStopReview, leasedStopReviewFor } = await import('../services/planning/sessionPlanning.ts');
    const stopKey = optionalString(args, 'stop_key');
    if (stopKey) {
      // A proposed stop is challenged under the same authority: operator, or a live lease on this goal's stop-review item.
      if (!decideProjectAccess(principal, projectId, 'WRITE', 'operator:act').allowed) {
        await authorize(principal, projectId, 'WRITE', 'queue:complete');
        if (!(await leasedStopReviewFor(principal.id, goalId))) throw notFoundError();
      }
      return {
        projectId,
        value: await guarded(() => recordStopReview({
          goalId, stopKey,
          reviewer: { kind: requiredString(args, 'reviewer_kind') as PlanExecutor['kind'], id: `${principal.id}/${requiredString(args, 'reviewer_id')}`, model: optionalString(args, 'reviewer_model') },
          verdict: requiredString(args, 'verdict') as 'PASS' | 'REVISE',
          reasons: optionalString(args, 'reasons') ?? '',
          findings: Array.isArray(args['findings']) ? (args['findings'] as unknown[]).map(String) : [],
        })),
      };
    }
    // Operator authority on the project, or the queue's grant: a live lease on this exact revision's PLAN_REVIEW item,
    // held by a worker that is not its author. The lease authorizes this one review and nothing else.
    if (!decideProjectAccess(principal, projectId, 'WRITE', 'operator:act').allowed) {
      await authorize(principal, projectId, 'WRITE', 'queue:complete');
      if (!(await leasedReviewFor(principal.id, requiredString(args, 'revision_id')))) throw notFoundError();
    }
    const checkId = optionalString(args, 'check_id');
    if (requiredString(args, 'verdict') === 'PASS' && !checkId?.trim()) throw invalidInput('PASS requires check_id from the saved currentCheck you reviewed. Read planning state again.');
    return {
      projectId,
      value: await guarded(() => recordReview({
        goalId,
        checkId,
        revisionId: requiredString(args, 'revision_id'),
        // The reviewer is the authenticated caller: its id is bound to the principal that presented the credential,
        // so a review cannot be recorded in another executor's name, and the author's own credential and session is
        // recorded as self-review.
        reviewer: { kind: requiredString(args, 'reviewer_kind') as PlanExecutor['kind'], id: `${principal.id}/${requiredString(args, 'reviewer_id')}`, model: optionalString(args, 'reviewer_model') },
        verdict: requiredString(args, 'verdict') as 'PASS' | 'REVISE' | 'UNAVAILABLE',
        reasons: optionalString(args, 'reasons') ?? '',
        findings: Array.isArray(args['findings']) ? (args['findings'] as unknown[]).map(String) : [],
        conditions: Array.isArray(args['conditions']) ? (args['conditions'] as never[]) : [],
        resolution: optionalString(args, 'resolution'),
      })),
    };
  },
};

const finalizeTool: McpTool = {
  name: 'brain_planning_finalize',
  title: 'Planning: publish the plan',
  description: 'Publish the current revision. Refused, with every blocker, unless it passes every check and an independent review of that exact digest passed. Publishing is not meeting the goal: the result says `qualifies` true only when Brain’s own financial acceptance, recorded with this revision’s check, gives a defensible probability (ledger, all-evidence portfolio lower bound or Brain’s measured record) of at least 90% of reaching the target within every limit, for exactly this revision’s openings, with no test still deciding it and no step resting on an UNKNOWN or ASSUMED quantity. Otherwise it is published as an experiment that does NOT satisfy the goal, and must be reported to the owner as such. The revision’s own `reach` is never read.',
  inputSchema: { type: 'object', properties: { goal_id: { type: 'string' }, revision_id: { type: 'string' }, ...SESSION }, required: ['goal_id', 'revision_id', 'session_id'], additionalProperties: false },
  annotations: { title: 'Planning: finalize', ...MUTATING, idempotentHint: true },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    await authorize(principal, projectId, 'WRITE', 'operator:act');
    const { finalizePlan } = await import('../services/planning/sessionPlanning.ts');
    return { projectId, value: await guarded(() => finalizePlan({ goalId, revisionId: requiredString(args, 'revision_id'), actor: sessionExecutor(principal, args) })) };
  },
};

const stateTool: McpTool = {
  name: 'brain_planning_state',
  title: 'Planning: the saved planning state',
  description: 'Replay the goal’s saved planning record: contract, revisions, the current revision and its check, reviews, and the published plan — or, when the owner’s objective, the goal’s terms or a weighed opening’s record changed after publication, the stale one with `staleBecause` saying what changed, so the session plans the world as it now stands. `continuation` says what is still useful (status ACTIVE, WAITING, BLOCKED, STOP_PROPOSED or STOPPED, each action with what it resolves and any dependency): a NO_PLAN finding, a review or a published experiment is not the end of the work, and a stop is final only once an independent reviewer upheld it.',
  inputSchema: { type: 'object', properties: { goal_id: { type: 'string' } }, required: ['goal_id'], additionalProperties: false },
  annotations: { title: 'Planning: state', ...READ_ONLY },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    await authorize(principal, projectId, 'READ', 'project:read');
    const { planningState, planningContinuation } = await import('../services/planning/sessionPlanning.ts');
    // The goal's record is replayed once per request: the continuation reads the same replay the result returns (production,
    // 2026-12-16, goal wst_2e937999…: two replays of a 53-revision record per call, and the call timed out at 60 s).
    const state = await planningState(goalId);
    // What the goal's planning still has to do: a finding, a review or a publication is never read as the end of it.
    const continuation = await planningContinuation(goalId, state).then(({ facts: _f, projectId: _p, authorPrincipal: _a, ...rest }) => rest).catch(() => null);
    // Independent first findings: a reviewer holding a review it has not recorded sees no other verdict on that revision.
    const { blindReviewOf } = await import('../services/planning/sessionPlanning.ts');
    const { reviewsVisibleTo } = await import('../domain/planReady.ts');
    const blind = await blindReviewOf(goalId, principal.id);
    const visible = reviewsVisibleTo(state.reviews, principal.id, blind);
    return { projectId, value: { ...state, reviews: visible.reviews, ...(blind ? { reviewsWithheld: visible.withheld, reviewingBlind: blind } : {}), continuation } as unknown as Record<string, unknown> };
  },
};

const reportTool: McpTool = {
  name: 'brain_planning_report',
  title: 'Planning: progress, time, cost and forecast',
  description:
    'One goal’s planning report, read from Brain’s rows. `errors` names anything unreadable (an unreadable continuation is an ' +
    'error, never an empty list). `progress`: readiness (ACHIEVED, NOT_ACHIEVED or EXPERIMENT_PUBLISHED_NOT_ACHIEVED), workflow ' +
    '(ADVANCING, STALLED, IDLE, STOPPED) and general reliability (the latest planningReliability bench row) kept apart; requirements ' +
    'satisfied (with the revision that resolved them), unresolved, exhausted (an approach spent on unchanged inputs — its requirement ' +
    'still open), waiting and blocked; failed or cancelled work. `time`: elapsed, worker-held and waiting per stage from lease ' +
    'history (active compute is UNKNOWN). `compute`: each pool’s current capacity (KNOWN, ZERO or UNKNOWN), GPU spend for the ' +
    'calendar day and the rolling 24 h, retained storage, the flat subscription. `forecast`: `knownWork` (drain of the schedulable ' +
    'work listed now, on the scheduler with current pool capacity and dependencies) apart from `outcome` (the requested planning ' +
    'outcome: a measured base rate or UNKNOWN), external waits, the calibration that would make an UNKNOWN known, and `whatIf` per ' +
    'real resource change (another session, more GPU concurrency, another GPU, another card or model, CPU) with its incremental cost. ' +
    'Every figure says whether it is MEASURED, DERIVED, FORECAST or UNKNOWN, and its source. ' +
    'With objective_reading_id, read the stored checked objective receipt instead. Small receipts return a JSON object in data. ' +
    'For a base64-utf8-json export, start at byte_offset 0 and follow nextByteOffset, decoding and concatenating data before parsing UTF-8 JSON. ' +
    'Use the same sha256 across pages. Citation refs are not source snapshots.',
  inputSchema: {
    type: 'object',
    properties: {
      goal_id: { type: 'string' },
      objective_reading_id: { type: 'string', pattern: '^gor_[a-f0-9]{20}$' },
      byte_offset: { type: 'integer', minimum: 0 },
    },
    required: ['goal_id'],
    additionalProperties: false,
  },
  annotations: { title: 'Planning: report', ...READ_ONLY },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    await authorize(principal, projectId, 'READ', 'project:read');
    // Within the connector's 60 s: past 45 s the last completed report is returned with its age while the read finishes.
    const { boundedPlanningReport, readCheckedObjectiveReceipt } = await import('../services/planning/planningMeter.ts');
    if (args['objective_reading_id'] !== undefined || args['byte_offset'] !== undefined) {
      const readingId = requiredString(args, 'objective_reading_id');
      if (!/^gor_[a-f0-9]{20}$/.test(readingId)) throw invalidInput('objective_reading_id must be an objective reading ID.');
      const offset = optionalInteger(args, 'byte_offset') ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0) throw invalidInput('byte_offset must be a nonnegative safe integer.');
      const receipt = await readCheckedObjectiveReceipt(projectId, goalId, readingId, offset);
      if (!receipt) throw notFoundError();
      if ('outOfRange' in receipt) throw invalidInput('byte_offset is beyond the stored receipt.');
      return { projectId, value: { objectiveReceipt: receipt } };
    }
    return { projectId, value: (await boundedPlanningReport(goalId)) as unknown as Record<string, unknown> };
  },
};

const researchReportTool: McpTool = {
  name: 'brain_research_report',
  title: 'Research: what Brain is researching, found, rejected and missed',
  description:
    'The glass-ball report of one goal’s research operation, read from Brain’s rows (research fragments and claims, ' +
    'discoveries, screening decisions, open questions, funnel passes, plan readings, knowledge-source health, GPU samples, ' +
    'research repairs). Answers: what Brain is researching and why (decision value per minute, exploration), what useful ' +
    'information it found (claims by epistemic status: observed, verified, calculated, inferred, estimate, assumption, ' +
    'unknown, discredited, outdated), what was rejected and why, what may have been missed (audited rejections), time and ' +
    'money consumed, which discovery methods produce useful discoveries, the bottleneck stage, what stops each ' +
    'opportunity, what is ready for planning, which research changed the plan, the combinations considered (the plan’s ' +
    'marginal allocation: extent per opportunity, single vs combined, remainder), what research repairs improved, what ' +
    'remains unresolved, and what more compute would accomplish. Every figure says whether it is MEASURED, DERIVED, ' +
    'FORECAST or UNKNOWN, and its source; the identifier chain runs source → claim → discovery → decision → ' +
    'investigation → portfolio → plan → outcome.',
  inputSchema: { type: 'object', properties: { goal_id: { type: 'string' } }, required: ['goal_id'], additionalProperties: false },
  annotations: { title: 'Research: report', ...READ_ONLY },
  run: async (args, { principal }) => {
    const goalId = requiredString(args, 'goal_id');
    const projectId = await goalProject(goalId);
    await authorize(principal, projectId, 'READ', 'project:read');
    const { researchReport } = await import('../services/research/researchOperation.ts');
    return { projectId, value: (await researchReport(goalId)) as unknown as Record<string, unknown> };
  },
};

/*
 * What one call returns must fit what the Claude app reads in one tool result (about 25k tokens), not only Brain's own
 * 256 KB transport cap (production, 2026-11-28, Cash Mode 1: brain_planning_context returned 158,464 characters, which
 * the app saved to a file instead of reading, and brain_planning_state and brain_planning_submit_revision hit the
 * 256 KB cap). Every planning tool's value is fitted to that budget (40 KB: JSON runs about 3 characters a token, and 72K characters were still refused), each cut named in `compacted`; the records stay
 * whole in Brain, which the checks read.
 */
export const APP_RESULT_BUDGET_BYTES = 40 * 1024;
export const fitted = (tool: McpTool): McpTool => ({
  ...tool,
  run: async (args, ctx) => {
    const out = await tool.run(args, ctx);
    if (!out || typeof out !== 'object' || !('value' in out)) return out;
    const { fitContext } = await import('../services/planning/sessionPlanning.ts');
    const value = (out as { value: unknown }).value;
    return value && typeof value === 'object' && !Array.isArray(value) ? { ...out, value: fitContext(value as Record<string, unknown>, APP_RESULT_BUDGET_BYTES) } : out;
  },
});
export const PLANNING_TOOLS: readonly McpTool[] = [contractTool, contextTool, routesTool, brainTool, researchTool, verifyResearchTool, revisionTool, reviewTool, finalizeTool, stateTool, reportTool, researchReportTool].map(fitted);
