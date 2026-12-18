/**
 * Production evaluation (docs/COMPLETION-SPEC.md §114). Evaluators hold the
 * owner's requests outside the repository. Each request gets its own project
 * and goal. `create` is idempotent per run/case and uses `createGoal` with the
 * sole enabled admin so targeted goals enter the ordinary research sprint.
 * `update` uses the owner's normal writer. `retire` cancels through the regular
 * decision and keeps results for `reinstate`.
 * `read` and `stall` inspect stored plans and research. For scoped objective
 * results use `read --run R [--case C] --objective-only` (`--goal objective-only`
 * in the workflow). This does not recompute input keys or research queues.
 * `read --goal wst_...` reports public-safe receipts and counts for that
 * workstream's latest native reading and exact-scope open evidence requests.
 * The evaluator cannot approve, spend, contact or send.
 */
import { readFileSync } from 'node:fs';
import { closeDatabase, getDb, initDatabase } from '../server/db/database.ts';
import type { SqlParam } from '../server/db/driver.ts';
import { createProject, listProjects } from '../server/repos/projects.ts';
import { parseJson } from '../server/repos/util.ts';
import { listUsers } from '../server/repos/identity.ts';
import { createGoal } from '../server/services/goals/decide.ts';
import { listWorkstreams, recordWorkstreamEvent } from '../server/repos/register.ts';
import { EVALUATION_GOAL_ACTOR_PREFIX } from '../server/domain/binPurpose.ts';
import { CANDIDATE_PRIORITIES, CANDIDATE_STATES } from '../server/domain/types.ts';

const argv = process.argv.slice(2);
const command = argv[0] ?? '';
function flag(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}
function fail(message: string): never {
  console.error(`PLANNING_EVAL: FAILED ${message}`);
  process.exit(1);
}
const safeId = (value: string | undefined, what: string): string => {
  if (!value || !/^[A-Za-z0-9_-]{1,40}$/.test(value)) fail(`${what} must be 1-40 letters, digits, _ or -`);
  return value;
};
const words = (b64: string | undefined): string => {
  if (!b64) fail('--objective-b64 is required');
  const text = Buffer.from(b64, 'base64').toString('utf8').replace(/\s+/g, ' ').trim();
  if (!text) fail('the objective is empty');
  return text;
};
/** A batch, inline or (for one too large for a single command argument) from the file the workflow wrote it to. */
const batchB64 = (): string | undefined => {
  const file = flag('batch-file');
  if (file) {
    if (!/^\/tmp\/planning-eval-batch-[A-Za-z0-9_-]+\.b64$/.test(file)) fail('--batch-file must be a /tmp/planning-eval-batch-*.b64 file');
    return readFileSync(file, 'utf8').trim();
  }
  return flag('batch-b64');
};
const projectName = (run: string, kase: string) => `Planning evaluation ${run} ${kase}`;

function clip(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > 700 ? `${value.slice(0, 700)}…` : value;
  if (Array.isArray(value)) return value.slice(0, depth > 1 ? 6 : 12).map((one) => clip(one, depth + 1));
  if (value && typeof value === 'object') {
    if (depth > 4) return '[…]';
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, clip(v, depth + 1)]));
  }
  return value;
}

async function create(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  const batch = batchB64();
  if (batch) {
    // Several requests at once: base64 of a JSON list of {case, text}.
    const items = JSON.parse(Buffer.from(batch, 'base64').toString('utf8')) as { case: string; text: string }[];
    for (const item of items) await createOne(run, safeId(item.case, 'case'), item.text.replace(/\s+/g, ' ').trim());
    return;
  }
  await createOne(run, safeId(flag('case'), '--case'), words(flag('objective-b64')));
}

async function createOne(run: string, kase: string, objective: string): Promise<void> {
  const name = projectName(run, kase);
  const existing = (await listProjects()).find((one) => one.name === name);
  if (existing) {
    const goal = (await listWorkstreams()).find((one) => one.projectId === existing.id && !one.archivedAt);
    console.log(`EVAL ${run} ${kase} project=${existing.id} goal=${goal?.id ?? 'none'} (already created)`);
    return;
  }
  const admins = (await listUsers()).filter((user) => user.isBrainAdmin && !user.disabledAt && user.kind === 'PERSON');
  if (admins.length !== 1) fail(`an evaluation goal is set by the Brain's one enabled administrator; found ${admins.length}`);
  const admin = admins[0]!;
  const project = await createProject({ name, description: `A planning evaluation request (run ${run}, case ${kase}). Research only.` });
  // The actor prefix is the row that keeps a persona goal out of the owner-directed set (`ownerDirectedGoalIdsSql`).
  const result = await createGoal({ projectId: project.id, objective, actorRef: `${EVALUATION_GOAL_ACTOR_PREFIX}${run}`, userId: admin.id });
  const r = result.reading;
  console.log(`  read ${r.kind}${r.amount !== null ? ` ${r.amount} ${r.currency ?? '?'}` : ''}${r.deadline ? ` by ${r.deadline}` : ''}${r.capitalCeiling !== null ? ` capital<=${r.capitalCeiling}` : ''}${r.hoursCeiling !== null ? ` hours<=${r.hoursCeiling}` : ''}${r.hoursPerWeek !== null ? ` (${r.hoursPerWeek}/week)` : ''}${r.recurring ? ` recurring=${r.recurring}` : ''}${r.metric ? ` metric=${r.metric}` : ''}`);
  for (const u of r.unread) console.log(`  unread ${u}`);
  if (!result.ok) {
    console.log(`EVAL ${run} ${kase} project=${project.id} goal=none REFUSED ${result.reason}`);
    return;
  }
  console.log(`EVAL ${run} ${kase} project=${project.id} goal=${result.goal.id}`);
}

async function update(): Promise<void> {
  const goalId = safeId(flag('goal'), '--goal');
  const text = words(flag('objective-b64'));
  const goal = (await listWorkstreams()).find((one) => one.id === goalId);
  if (!goal) fail(`no goal ${goalId}`);
  const { readObjective } = await import('../server/services/industry/construction/intent.ts');
  const { setTargetLimits } = await import('../server/services/goals/target.ts');
  const reading = readObjective(text, new Date());
  if (!goal.target) fail('the goal has no target to change');
  const result = await setTargetLimits({
    goal,
    capitalCeilingCents: reading.capitalCeiling === null ? goal.target.capitalCeilingCents : Math.round(reading.capitalCeiling * 100),
    hoursCeiling: reading.hoursCeiling === null ? goal.target.hoursCeiling : Math.round(reading.hoursCeiling),
    // The owner's change in their own words stays on the goal beside what it had, so every
    // reader of the goal's resources (and the route proposer) sees it, not only the two figures.
    resources: [goal.target.resources, `Update: ${text}`].filter(Boolean).join(' ').slice(0, 2000),
  });
  if (!result.ok) fail(`not changed: ${result.reason}`);
  await recordWorkstreamEvent({ workstreamId: goal.id, kind: 'GOAL_TARGET_LIMITS_SET', summary: `The owner changed the limits mid-course: "${text.slice(0, 300)}"`, actorRef: 'planning-evaluation' });
  console.log(`EVAL update ${goalId}: limits now capital=${reading.capitalCeiling ?? 'unchanged'} hours=${reading.hoursCeiling ?? 'unchanged'}`);
}

async function retire(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  const { cancel } = await import('../server/services/goals/decide.ts');
  const { yieldStoppedGoalResearch } = await import('../server/services/goals/goalWork.ts');
  const prefix = `Planning evaluation ${run} `;
  const projects = new Set((await listProjects()).filter((one) => one.name.startsWith(prefix)).map((one) => one.id));
  let done = 0;
  for (const goal of await listWorkstreams()) {
    if (!goal.projectId || !projects.has(goal.projectId)) continue;
    const result = await cancel(goal.id, `Evaluation run ${run} retired: its answers were used to develop Brain, so it no longer measures unfamiliar goals.`, `planning-evaluation:${run}`);
    if (result.ok) done += 1;
    // A goal retired before cancellation yielded its research still holds the boost.
    const yielded = result.ok ? 0 : await yieldStoppedGoalResearch(goal.id);
    console.log(`EVAL retire ${run} ${goal.id}: ${result.ok ? 'cancelled' : `${result.reason} (${yielded} queued item(s) yielded)`}`);
  }
  console.log(`EVAL retire ${run}: ${done} goal(s) cancelled across ${projects.size} project(s)`);
}

/** An older reading keeps the revision that produced it, even after a new image serves. */
function producerCodeRevision(provenance: unknown): string | null {
  const revision = (provenance as { codeRevision?: unknown } | null | undefined)?.codeRevision;
  return typeof revision === 'string' && /^[a-f0-9]{40}$/i.test(revision) ? revision : null;
}

/** Report measured fields only. Stored drafts, review text and findings stay out of this summary. */
function groundingSummary(value: unknown) {
  if (!value || typeof value !== 'object') return undefined;
  const { outcome, round, elapsedMs, revisionMs, critiqueMs, review, rejectedDraft } = value as {
    outcome?: unknown; round?: unknown; elapsedMs?: unknown; revisionMs?: unknown; critiqueMs?: unknown;
    review?: { verdict?: unknown }; rejectedDraft?: { totalFindings?: unknown; totalRefuted?: unknown };
  };
  if (typeof outcome !== 'string' || ![
    'REVISION_UNAVAILABLE', 'REWRITE_NOT_ACCEPTED', 'CRITIQUE_UNAVAILABLE', 'REVIEW_NOT_ACCEPTED', 'ACCEPTED', 'INPUT_OR_DRAFT_MISMATCH',
  ].includes(outcome)) return undefined;
  const measured = (field: unknown) => typeof field === 'number' && Number.isSafeInteger(field) && field >= 0 ? field : undefined;
  const totalFindings = measured(rejectedDraft?.totalFindings);
  const totalRefuted = measured(rejectedDraft?.totalRefuted);
  return {
    outcome, round: measured(round), elapsedMs: measured(elapsedMs), revisionMs: measured(revisionMs), critiqueMs: measured(critiqueMs),
    reviewVerdict: review?.verdict === 'COMPLETE' || review?.verdict === 'INCOMPLETE' ? review.verdict : undefined,
    rejectedDraft: totalFindings !== undefined || totalRefuted !== undefined ? { totalFindings, totalRefuted } : undefined,
  };
}

/** A bounded view for exact structural evaluations with no research dependency. */
async function readObjectives(run: string, only: string | undefined): Promise<void> {
  const prefix = `Planning evaluation ${run} `;
  const projects = await getDb().all<{ id: string; name: string }>(
    only ? 'SELECT id, name FROM projects WHERE name = ?' :
      "SELECT id, name FROM projects WHERE name LIKE ? ESCAPE '!' ORDER BY name",
    [only ? projectName(run, only) : `${prefix.replaceAll('_', '!_')}%`],
  );
  const { latestObjectiveReading } = await import('../server/repos/objectiveReadings.ts');
  const { FINDING_KINDS, SEVERITIES, STRUCTURAL_CHECKS, OBJECTIVE_DEGRADED_RETRY_MS, repairDue } = await import('../server/services/goals/objectivePlan.ts');
  const { readObjectiveQueueOrder } = await import('../server/services/goals/objectiveQueueOrder.ts');
  const now = new Date();
  const orderFor = await readObjectiveQueueOrder(now);
  const counts = { noReading: 0, retryDue: 0, retryWaiting: 0, held: 0, inactive: 0, noObjective: 0 };
  for (const project of projects) {
    const kase = project.name.slice(prefix.length);
    const goal = await getDb().get<{
      id: string; intent: string; target_metric: string | null; created_at: string;
      archived_at: string | null; cancelled_at: string | null; paused_at: string | null;
    }>(
      `SELECT id, intent, target_metric, created_at, archived_at, cancelled_at, paused_at
         FROM workstreams WHERE project_id = ?
        ORDER BY CASE WHEN archived_at IS NULL THEN 0 ELSE 1 END, updated_at DESC, id DESC LIMIT 1`,
      [project.id],
    );
    if (!goal || goal.target_metric !== null || !goal.intent.trim()) {
      counts.noObjective += 1;
      console.log(`EVAL_OBJECTIVE ${kase} ${JSON.stringify({ project: project.id, goal: goal?.id ?? null, status: 'NO_OBJECTIVE' })}`);
      continue;
    }
    const reading = await latestObjectiveReading(goal.id);
    const retryAt = reading ? Date.parse(reading.createdAt) + OBJECTIVE_DEGRADED_RETRY_MS : null;
    const retries = reading && retryAt !== null &&
      (reading.verdict === 'DEGRADED' || repairDue(reading, new Date(retryAt)));
    let status;
    if (goal.archived_at || goal.cancelled_at || goal.paused_at) {
      counts.inactive += 1;
      status = 'INACTIVE';
    } else if (!reading) {
      counts.noReading += 1;
      status = 'NO_READING';
    } else if (retries && retryAt !== null) {
      if (retryAt <= now.getTime()) {
        counts.retryDue += 1;
        status = 'SAME_INPUT_RETRY_DUE';
      } else {
        counts.retryWaiting += 1;
        status = 'SAME_INPUT_RETRY_WAITING';
      }
    } else {
      counts.held += 1;
      status = 'SAME_INPUT_HELD';
    }
    const chosen = reading?.strategies.find((row) =>
      (row as { strategy?: { key?: string } } | null)?.strategy?.key === reading.chosenStrategy);
    console.log(`EVAL_OBJECTIVE ${kase} ${JSON.stringify({
      project: project.id, goal: goal.id, goalCreatedAt: goal.created_at, status,
      retryAt: status === 'SAME_INPUT_RETRY_WAITING' && retryAt !== null ? new Date(retryAt).toISOString() : null,
      id: reading?.id ?? null, verdict: reading?.verdict, chosenStrategy: reading?.chosenStrategy,
      producerCodeRevision: producerCodeRevision(reading?.decision.provenance),
      createdAt: reading?.createdAt, elapsedMs: reading?.decision.elapsedMs, failedRound: reading?.decision.failedRound,
      closedCaseGrounding: groundingSummary(reading?.decision.closedCaseGrounding),
      closedCaseGroundingRetry: groundingSummary(reading?.decision.closedCaseGroundingRetry),
      schedulerTurn: reading?.decision.schedulerTurn,
      modelAttempts: reading?.calls.attempts, error: reading?.error, chosen,
    })}`);
    // Exact-case review can diagnose a rejected completion without exposing rejected draft text or model claims.
    if (only && reading?.chosenStrategy) {
      const grounding = reading.decision.closedCaseGrounding as {
        outcome?: unknown; strategy?: unknown; rejectedDraft?: { findings?: unknown };
      } | undefined;
      if (grounding?.outcome === 'REVIEW_NOT_ACCEPTED' && grounding.strategy === reading.chosenStrategy &&
          Array.isArray(grounding.rejectedDraft?.findings)) {
        const findings = grounding.rejectedDraft.findings.slice(0, 8).flatMap((finding) => {
          if (finding?.strategy !== reading.chosenStrategy || !FINDING_KINDS.includes(finding.kind) ||
              !SEVERITIES.includes(finding.severity) || (finding.by !== 'CODE' && finding.by !== 'MODEL')) return [];
          return [{
            kind: finding.kind, severity: finding.severity, by: finding.by, unknown: finding.unknown === true,
            ...(STRUCTURAL_CHECKS.includes(finding.check) ? { check: finding.check } : {}),
          }];
        });
        console.log(`EVAL_REJECTED_COMPLETION ${kase} ${JSON.stringify({ strategy: reading.chosenStrategy, findings })}`);
      }
    }
    if (status !== 'INACTIVE') {
      console.log(`EVAL_OBJECTIVE_ORDER ${kase} ${JSON.stringify(orderFor(goal.id, reading?.createdAt))}`);
    }
    if (reading) {
      console.log(`EVAL_OBJECTIVE_DETAIL ${kase} ${JSON.stringify({
        objective: goal.intent, interpretation: reading.interpretation, critique: reading.critique,
      })}`);
    }
    if (Array.isArray(reading?.decision.iterations)) {
      for (const iteration of reading.decision.iterations) {
        const { round, elapsedMs, revisionMs, critiqueMs, found, fixed, introduced, stopped, revised, unparsed } = iteration;
        console.log(`EVAL_ITERATION ${kase} ${JSON.stringify({ round, elapsedMs, revisionMs, critiqueMs, found: found?.length, fixed: fixed?.length, introduced: introduced?.length, stopped })}`);
        console.log(`EVAL_ITERATION_DETAIL ${kase} ${JSON.stringify({ round, found, fixed, introduced, revised, unparsed })}`);
      }
    }
  }
  const cycle = await getDb().get<Record<string, unknown>>('SELECT * FROM russell_cycle LIMIT 1');
  console.log(`EVAL_CYCLE ${JSON.stringify(cycle ?? null)}`);
  const { readGoalPlanningRuntime } = await import('../server/services/infra/incidents.ts');
  console.log(`EVAL_OBJECTIVE_RUNTIME ${JSON.stringify(await readGoalPlanningRuntime(process.env['BRAIN_REVISION']))}`);
  console.log(`EVAL_OBJECTIVE_STATUS ${JSON.stringify({ run, case: only ?? null, sampledAt: now.toISOString(), ...counts })}`);
  console.log(`EVAL_READ ${run} ${projects.length} case(s)`);
}

const publicEnum = (value: unknown, allowed: readonly string[]) =>
  typeof value === 'string' && allowed.includes(value) ? value : null;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const count = (value: unknown) => Array.isArray(value) ? value.length : null;
const measured = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const publicId = (value: unknown, pattern: RegExp) => typeof value === 'string' && pattern.test(value) ? value : null;
const publicTime = (value: unknown) => publicId(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
const PUBLIC_FINDINGS = [
  'UNSUPPORTED_ASSUMPTION', 'MISSING_DEPENDENCY', 'INFEASIBLE_TIMING', 'CONSTRAINT_CONFLICT', 'MISSING_COMMERCIAL_LINK',
  'LOSS_MAKING', 'INCOMPLETE_ECONOMICS', 'INCONSISTENT_CALCULATION', 'BROKEN_TRANSACTION_CHAIN', 'UNHANDLED_OBLIGATION', 'OTHER',
] as const;

function publicCritique(rounds: unknown) {
  if (!Array.isArray(rounds)) return null;
  return rounds.map((value) => {
    const round = record(value);
    const grouped = new Map<string, { kind: string; severity: string | null; by: string | null; count: number }>();
    for (const item of Array.isArray(round['findings']) ? round['findings'] : []) {
      const finding = record(item);
      const kind = publicEnum(finding['kind'], PUBLIC_FINDINGS) ?? 'OTHER';
      const severity = publicEnum(finding['severity'], ['CRITICAL', 'MAJOR', 'MINOR']);
      const by = publicEnum(finding['by'], ['CODE', 'MODEL']);
      const key = `${kind}:${severity}:${by}`;
      const existing = grouped.get(key);
      if (existing) existing.count += 1;
      else grouped.set(key, { kind, severity, by, count: 1 });
    }
    return { round: measured(round['round']), findings: [...grouped.values()], refutedCount: count(round['refuted']) };
  });
}

async function readStoredObjective(goalId: string): Promise<void> {
  if (!/^wst_[a-f0-9]{20}$/.test(goalId)) fail('--goal must be an exact workstream ID');
  const goal = await getDb().get<{ id: string; project_id: string | null; target_metric: string | null }>(
    'SELECT id, project_id, target_metric FROM workstreams WHERE id = ?', [goalId],
  );
  if (!goal || goal.target_metric !== null) fail(`no untargeted workstream ${goalId}`);

  const { latestObjectiveReading } = await import('../server/repos/objectiveReadings.ts');
  const reading = await latestObjectiveReading(goalId);
  const prefix = `Every answer in causal graph goal:${goalId}:objective `;
  const limit = 20;
  // The open-needs index starts with project and state. Match the complete
  // scope as text, so SQL wildcards in an ID cannot select a sibling goal.
  const needs = goal.project_id ? await getDb().all<{
    id: string; created_at: string; candidate_id: string | null; state: string | null; priority: string | null; judgment: string | null;
  }>(
    `SELECT n.id, n.created_at, c.id AS candidate_id, c.state, c.priority, c.judgment
       FROM cash_needs n
       LEFT JOIN russell_candidates c ON c.id = n.candidate_id AND c.project_id = n.project_id
      WHERE n.project_id = ? AND n.state = 'OPEN' AND SUBSTR(n.blocked_action, 1, LENGTH(?)) = ?
      ORDER BY n.created_at DESC, n.id DESC LIMIT ?`,
    [goal.project_id, prefix, prefix, limit + 1],
  ) : [];
  const research = record(reading?.decision.research);
  const failed = record(reading?.decision.failedRound);
  // Actions logs for this repository are public. Do not emit any free-text
  // fields, model routes/errors, or the input digest embedded in readingKey.
  console.log(`EVAL_STORED_OBJECTIVE ${goalId} ${JSON.stringify({
    goal: goalId, project: publicId(goal.project_id, /^prj_[a-f0-9]{20}$/),
    reading: reading ? {
      id: publicId(reading.id, /^gor_[a-f0-9]{20}$/),
      createdAt: publicTime(reading.createdAt),
      verdict: publicEnum(reading.verdict, ['PLAN_READY', 'NEEDS_EVIDENCE', 'NOT_SUPPORTED', 'DEGRADED']),
      hasChosenStrategy: Boolean(reading.chosenStrategy),
      critique: publicCritique(reading.critique),
      questionCount: count(reading.decision.questions),
      iterations: Array.isArray(reading.decision.iterations) ? reading.decision.iterations.map((item) => {
        const lap = record(item);
        return { round: measured(lap['round']), elapsedMs: measured(lap['elapsedMs']),
          revisionMs: measured(lap['revisionMs']), critiqueMs: measured(lap['critiqueMs']),
          found: count(lap['found']), fixed: count(lap['fixed']), introduced: count(lap['introduced']) };
      }) : null,
      failedRound: { stage: publicEnum(failed['stage'], ['initial-critique', 'revision', 're-critique']),
        round: measured(failed['round']) },
      research: {
        asked: measured(research['asked']), opened: measured(research['opened']),
        answers: measured(research['answers']), refusedCount: count(research['refused']),
      },
      schedulerTurn: publicEnum(reading.decision.schedulerTurn, ['REGULAR', 'PREFERRED_REPAIR']),
      codeRevision: publicId(record(reading.decision.provenance)['codeRevision'], /^[a-f0-9]{40}$/),
      hasError: Boolean(reading.error),
    } : null,
    openNeeds: needs.slice(0, limit).map((need) => {
      const candidateState = publicEnum(need.state, CANDIDATE_STATES);
      const judgment = record(parseJson<unknown>(need.judgment, {}));
      const disposition = candidateState !== 'PARKED' ? null
        : judgment['decidedBy'] === 'ARCHIVE' ? 'ARCHIVE_ANSWERED'
        : judgment['refusal'] ? 'COMPILER_REFUSAL'
        : judgment['blockedBy'] ? 'AUTHORITY_OR_PREREQUISITE' : 'OTHER';
      return {
        id: publicId(need.id, /^cnd_[a-f0-9]{20}$/), createdAt: publicTime(need.created_at),
        candidateId: publicId(need.candidate_id, /^rcn_[a-f0-9]{20}$/), candidateState,
        candidatePriority: publicEnum(need.priority, CANDIDATE_PRIORITIES), disposition,
      };
    }),
    moreOpenNeeds: needs.length > limit,
  })}`);
}

async function read(): Promise<void> {
  const only = flag('case');
  const goal = flag('goal');
  if (goal !== undefined && goal !== 'objective-only') {
    if (flag('run') !== undefined || only !== undefined || argv.includes('--objective-only')) {
      fail('an exact --goal read cannot be combined with --run, --case or --objective-only');
    }
    try {
      return await readStoredObjective(goal);
    } catch {
      fail('the exact stored objective could not be read');
    }
  }
  const run = safeId(flag('run'), '--run');
  if (argv.includes('--objective-only') || goal === 'objective-only') {
    return readObjectives(run, only === undefined ? undefined : safeId(only, '--case'));
  }
  const prefix = `Planning evaluation ${run} `;
  const projects = (await listProjects()).filter((one) => one.name.startsWith(prefix) && (!only || one.name === projectName(run, only)));
  const { readGoalPlan } = await import('../server/services/goals/plan.ts');
  const { listOpportunities } = await import('../server/repos/cashPortfolio.ts');
  const { cardFactsFor } = await import('../server/repos/cashCardFacts.ts');
  const { planningReport, planningReportLines } = await import('../server/services/goals/planningReport.ts');
  const goals = await listWorkstreams();
  for (const project of projects.sort((a, b) => a.name.localeCompare(b.name))) {
    const kase = project.name.slice(prefix.length);
    const goal = goals.find((one) => one.projectId === project.id && !one.archivedAt);
    if (!goal) {
      console.log(`EVAL_CASE ${kase} ${JSON.stringify({ project: project.id, goal: null })}`);
      continue;
    }
    const started = Date.now();
    const reading = await readGoalPlan({ goalId: goal.id, persist: false }).catch((error: unknown) => ({ error: String((error as Error)?.message ?? error) }));
    const openings = await listOpportunities({ projectId: project.id });
    const cards = [];
    for (const o of openings.slice(0, 15)) {
      const facts = await cardFactsFor(o.id);
      cards.push({
        id: o.id, title: o.title, mechanism: o.mechanism, state: o.state, payer: o.payer, price: o.priceCents === null ? null : o.priceCents / 100,
        channel: o.reachableChannel, signal: o.buyingSignal, fulfiller: o.fulfillmentOwner, validation: o.validationState,
        facts: facts.slice(0, 25).map((f) => ({ field: f.field, kind: f.kind, value: f.value.slice(0, 300) })),
      });
    }
    const research = await getDb().all<{ state: string; n: number }>(
      `SELECT o.status AS state, COUNT(*) AS n FROM research_orchestrations o WHERE o.project_id = ? GROUP BY o.status ORDER BY n DESC`,
      [project.id],
    );
    // What the goal's own loop recorded: route proposals and why, and the dives its openings started.
    const goalEvents = await getDb().all<{ kind: string; summary: string; created_at: string }>(
      `SELECT kind, summary, created_at FROM workstream_events WHERE workstream_id = ? ORDER BY created_at DESC LIMIT 25`,
      [goal.id],
    );
    const cashEvents = await getDb().all<{ kind: string; n: number }>(
      `SELECT kind, COUNT(*) AS n FROM cash_events WHERE project_id = ? GROUP BY kind ORDER BY n DESC LIMIT 20`,
      [project.id],
    ).catch(() => []);
    /*
     * The path from an idea to a launched packet, counted for this project:
     * captured → judged (a priority) → compiled (a missionSpec) → launched (a
     * mission) → a packet. A goal whose dives started and whose research is
     * empty stopped at one of these, and this says which.
     */
    const ideas = await getDb().all<{ state: string; judged: number; spec: number; missions: number; n: number }>(
      `SELECT c.state AS state,
              CASE WHEN c.priority IS NULL THEN 0 ELSE 1 END AS judged,
              CASE WHEN c.judgment LIKE '%"missionSpec"%' THEN 1 ELSE 0 END AS spec,
              CASE WHEN EXISTS (SELECT 1 FROM russell_missions m WHERE m.candidate_id = c.id) THEN 1 ELSE 0 END AS missions,
              COUNT(*) AS n
         FROM russell_candidates c WHERE c.project_id = ?
        GROUP BY 1, 2, 3, 4 ORDER BY n DESC`,
      [project.id],
    ).catch(() => []);
    const objectiveNeedPrefix = `Every answer in causal graph goal:${goal.id}:objective `;
    const parkedEvidence = await getDb().all<{ candidate: string; reason: string | null; judgment: string | null; updated_at: string }>(
      `SELECT DISTINCT c.id AS candidate, SUBSTR(c.reason, 1, 240) AS reason, c.judgment, c.updated_at
         FROM cash_needs n
         JOIN russell_candidates c ON c.id = n.candidate_id AND c.project_id = n.project_id
        WHERE n.project_id = ? AND SUBSTR(n.blocked_action, 1, LENGTH(?)) = ? AND c.state = 'PARKED'
        ORDER BY c.updated_at DESC, c.id LIMIT 20`,
      [project.id, objectiveNeedPrefix, objectiveNeedPrefix],
    ).then((rows) => rows.map(({ candidate, reason, judgment, updated_at: updatedAt }) => {
      const decision = parseJson<{ decidedBy?: string; refusal?: string; blockedBy?: string }>(judgment, {});
      let cause = 'OTHER';
      if (decision.decidedBy === 'ARCHIVE') cause = 'ARCHIVE_ANSWERED';
      else if (decision.refusal) cause = 'COMPILER_REFUSAL';
      else if (decision.blockedBy) cause = 'AUTHORITY_OR_PREREQUISITE';
      return { candidate, updatedAt, cause, reason };
    })).catch((error: unknown) => ({ error: String(error instanceof Error ? error.message : error).slice(0, 240) }));
    const missions = await getDb().all<{ state: string; n: number }>(
      `SELECT state, COUNT(*) AS n FROM russell_missions WHERE project_id = ? GROUP BY state ORDER BY n DESC`,
      [project.id],
    ).catch(() => []);
    // Each deep dive's idea, and when it was judged and launched — the latency the goal waits on.
    const dives = await getDb().all<{ id: string; state: string; priority: string | null; created_at: string; updated_at: string; mission_at: string | null; packet_at: string | null }>(
      `SELECT c.id, c.state, c.priority, c.created_at, c.updated_at,
              (SELECT MIN(m.created_at) FROM russell_missions m WHERE m.candidate_id = c.id) AS mission_at,
              (SELECT MIN(o.created_at) FROM russell_missions m JOIN research_orchestrations o ON o.id = m.orchestration_id WHERE m.candidate_id = c.id) AS packet_at
         FROM russell_candidates c
        WHERE c.id IN (SELECT op.candidate_id FROM cash_opportunities op WHERE op.project_id = ? AND op.candidate_id IS NOT NULL)
        ORDER BY c.created_at`,
      [project.id],
    ).catch(() => []);
    // The unjudged ideas, by goal tier and by what raised them (a dive, a need, a round, other).
    const { goalFirstSql: tierSql } = await import('../server/services/goals/goalWork.ts');
    const unjudged = await getDb().all<{ tier: number; kind: string; n: number; oldest: string }>(
      `SELECT ${tierSql('c')} AS tier,
              CASE WHEN c.id IN (SELECT op.candidate_id FROM cash_opportunities op WHERE op.candidate_id IS NOT NULL) THEN 'dive'
                   WHEN c.id IN (SELECT nd.candidate_id FROM cash_needs nd WHERE nd.candidate_id IS NOT NULL) THEN 'need'
                   WHEN c.id IN (SELECT rd.candidate_id FROM cash_discovery_rounds rd WHERE rd.candidate_id IS NOT NULL) THEN 'round'
                   ELSE 'other' END AS kind,
              COUNT(*) AS n, MIN(c.created_at) AS oldest
         FROM russell_candidates c
        WHERE c.project_id = ? AND c.priority IS NULL AND c.state <> 'MERGED'
        GROUP BY 1, 2 ORDER BY 1, 2`,
      [project.id],
    ).catch((error: unknown) => [{ error: String((error as Error)?.message ?? error) }]);
    const plan = reading && !('error' in reading) ? reading : null;
    const report = plan ? planningReportLines(planningReport(plan as never, goal.dueAt ?? null)) : [];
    // A goal with no cash target is planned by `goals/objectivePlan.ts` (G-1), not `readGoalPlan`: read its stored
    // reading too, as `readGoalPlanSummary` does, or an evaluation reports "no plan" for a goal that has one.
    const { latestObjectiveReading } = await import('../server/repos/objectiveReadings.ts');
    const objectiveReading = goal.target ? null : await latestObjectiveReading(goal.id).catch((error: unknown) => ({ error: String((error as Error)?.message ?? error) }));
    if (!goal.target) {
      if (!objectiveReading || !('id' in objectiveReading)) {
        console.log(`EVAL_OBJECTIVE ${kase} ${objectiveReading?.error ?? 'no stored reading'}`);
      } else {
        const { id, verdict, chosenStrategy, decision, createdAt } = objectiveReading;
        console.log(`EVAL_OBJECTIVE ${kase} ${JSON.stringify({
          id, verdict, chosenStrategy, createdAt, elapsedMs: decision.elapsedMs, failedRound: decision.failedRound,
          producerCodeRevision: producerCodeRevision(decision.provenance),
          closedCaseGrounding: groundingSummary(decision.closedCaseGrounding),
          closedCaseGroundingRetry: groundingSummary(decision.closedCaseGroundingRetry),
          modelAttempts: objectiveReading.calls.attempts, error: objectiveReading.error,
        })}`);
        const iterations = Array.isArray(decision.iterations) ? decision.iterations : [];
        for (const { round, elapsedMs, revisionMs, critiqueMs, found, fixed, introduced, stopped } of iterations) {
          console.log(`EVAL_ITERATION ${kase} ${JSON.stringify({ round, elapsedMs, revisionMs, critiqueMs, found: found?.length, fixed: fixed?.length, introduced: introduced?.length, stopped })}`);
        }
      }
    }
    const out = {
      project: project.id, goal: goal.id, objective: goal.intent || goal.title, resources: goal.target?.resources ?? null, limits: goal.target ? { capitalCeilingCents: goal.target.capitalCeilingCents, hoursCeiling: goal.target.hoursCeiling } : null, createdAt: goal.createdAt, readMs: Date.now() - started,
      error: reading && 'error' in reading ? reading.error : null,
      report,
      plan: plan
        ? clip({
            verdict: plan.verdict, summary: plan.summary, chosen: plan.chosen, refusal: plan.refusal, bestReach: plan.bestReach,
            acceptance: plan.acceptance, strategies: plan.strategies, nextTest: plan.nextTest, considered: plan.considered,
            marketTests: plan.marketTests, sales: plan.sales, executionPolicy: plan.executionPolicy,
            steps: (plan as unknown as Record<string, unknown>)['steps'] ?? (plan as unknown as Record<string, unknown>)['planSteps'] ?? null,
          })
        : null,
      objectivePlan: objectiveReading ? clip(objectiveReading) : null,
      openings: cards,
      research,
      ideas,
      missions,
      dives,
      unjudged,
      parkedEvidence,
      goalEvents: goalEvents.map((e) => ({ at: e.created_at, kind: e.kind, summary: e.summary.slice(0, 300) })),
      cashEvents,
    };
    console.log(`EVAL_CASE ${kase} ${JSON.stringify(out)}`);
  }
  /*
   * The Brain-wide queues every goal's ideas wait in: how many ideas are
   * unjudged (all, and in a live goal's tier), how many are launchable, and
   * how old the oldest of each is. Counts and timestamps only.
   */
  const { goalIdeaSql } = await import('../server/services/goals/goalWork.ts');
  const queue = await getDb().get<Record<string, unknown>>(
    `SELECT
        (SELECT COUNT(*) FROM russell_candidates c WHERE c.priority IS NULL AND c.state <> 'MERGED' AND c.project_id IS NOT NULL) AS unjudged,
        (SELECT COUNT(*) FROM russell_candidates c WHERE c.priority IS NULL AND c.state <> 'MERGED' AND c.project_id IS NOT NULL AND ${goalIdeaSql('c')}) AS unjudged_goal,
        (SELECT MIN(c.created_at) FROM russell_candidates c WHERE c.priority IS NULL AND c.state <> 'MERGED' AND c.project_id IS NOT NULL AND ${goalIdeaSql('c')}) AS oldest_unjudged_goal,
        (SELECT COUNT(*) FROM russell_candidates c WHERE c.state = 'QUEUED' AND c.judgment LIKE '%"missionSpec"%' AND NOT EXISTS (SELECT 1 FROM russell_missions m WHERE m.candidate_id = c.id)) AS compiled_never_launched,
        (SELECT COUNT(*) FROM russell_candidates c WHERE c.state = 'QUEUED' AND c.judgment LIKE '%"missionSpec"%' AND NOT EXISTS (SELECT 1 FROM russell_missions m WHERE m.candidate_id = c.id) AND ${goalIdeaSql('c')}) AS compiled_never_launched_goal`,
  ).catch((error: unknown) => ({ error: String((error as Error)?.message ?? error) }));
  console.log(`EVAL_QUEUE ${JSON.stringify(queue)}`);
  // Launch and judging throughput, Brain-wide, per ten minutes over the last three hours.
  const since = new Date(Date.now() - 3 * 3_600_000).toISOString();
  const launched = await getDb().all<{ at: string; n: number }>(
    `SELECT SUBSTR(created_at, 1, 15) AS at, COUNT(*) AS n FROM russell_missions WHERE created_at >= ? GROUP BY 1 ORDER BY 1`,
    [since],
  ).catch(() => []);
  console.log(`EVAL_LAUNCHES ${JSON.stringify(launched)}`);
  // Ideas judged, approximated by a judged idea's last update, and the live goal tier's share of them.
  const judged = await getDb().all<{ at: string; n: number; goal: number }>(
    `SELECT SUBSTR(c.updated_at, 1, 15) AS at, COUNT(*) AS n,
            SUM(CASE WHEN ${goalIdeaSql('c')} THEN 1 ELSE 0 END) AS goal
       FROM russell_candidates c WHERE c.priority IS NOT NULL AND c.updated_at >= ? GROUP BY 1 ORDER BY 1`,
    [since],
  ).catch(() => []);
  console.log(`EVAL_JUDGED ${JSON.stringify(judged)}`);
  // Who holds the live goal tier's unjudged backlog: per project, count and oldest.
  const holders = await getDb().all<{ project_id: string; n: number; oldest: string }>(
    `SELECT c.project_id, COUNT(*) AS n, MIN(c.created_at) AS oldest FROM russell_candidates c
      WHERE c.priority IS NULL AND c.state <> 'MERGED' AND c.project_id IS NOT NULL AND ${goalIdeaSql('c')}
      GROUP BY c.project_id ORDER BY n DESC LIMIT 30`,
  ).catch(() => []);
  console.log(`EVAL_GOAL_BACKLOG ${JSON.stringify(holders)}`);
  const cycle = await getDb().get<Record<string, unknown>>(`SELECT * FROM russell_cycle LIMIT 1`).catch(() => null);
  console.log(`EVAL_CYCLE ${JSON.stringify(cycle)}`);
  console.log(`EVAL_READ ${run} ${projects.length} case(s)`);
}

/** Locate each evaluation goal's research stall and show free-lane activity. */
async function stall(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  // `--run all` reads every evaluation run's goals together.
  const like = run === 'all' ? 'Planning evaluation %' : `Planning evaluation ${run} %`;
  const q = async (label: string, sql: string, params: SqlParam[] = []): Promise<void> => {
    const rows = await getDb().all<Record<string, unknown>>(sql, params).catch((error: unknown) => [{ error: String((error as Error)?.message ?? error).slice(0, 300) }]);
    console.log(`STALL ${label} ${JSON.stringify(rows)}`);
  };
  const ev = `SELECT id FROM projects WHERE name LIKE ?`;
  await q('missions', `SELECT state, waiting_on, terminal_reason, COUNT(*) AS n, MIN(created_at) AS first, MAX(updated_at) AS last FROM russell_missions WHERE project_id IN (${ev}) GROUP BY state, waiting_on, terminal_reason ORDER BY n DESC LIMIT 30`, [like]);
  await q('packets', `SELECT status, current_pass, provider, COUNT(*) AS n, MIN(created_at) AS first, MAX(heartbeat_at) AS beat, MAX(updated_at) AS last FROM research_orchestrations WHERE project_id IN (${ev}) GROUP BY status, current_pass, provider ORDER BY n DESC`, [like]);
  await q('fragments', `SELECT status, block_cause, COUNT(*) AS n, MIN(created_at) AS first, MAX(updated_at) AS last, MIN(next_retry_at) AS retry FROM research_fragments WHERE project_id IN (${ev}) GROUP BY status, block_cause ORDER BY n DESC`, [like]);
  await q('fragment_blocks', `SELECT SUBSTR(COALESCE(blocked_reason, ''), 1, 240) AS reason, COUNT(*) AS n FROM research_fragments WHERE project_id IN (${ev}) AND blocked_reason IS NOT NULL GROUP BY 1 ORDER BY n DESC LIMIT 10`, [like]);
  await q('items', `SELECT w.work_type, w.state, w.failure_category, (SELECT b.purpose FROM bins b WHERE b.id = w.bin_id OR (b.orchestration_id IS NOT NULL AND b.orchestration_id = w.orchestration_id) ORDER BY b.created_at DESC LIMIT 1) AS purpose, COUNT(*) AS n, MIN(w.priority) AS pmin, MAX(w.priority) AS pmax, MIN(w.available_at) AS avail, MAX(w.attempt_count) AS attempts, MIN(w.created_at) AS first, MAX(w.updated_at) AS last FROM work_items w WHERE w.project_id IN (${ev}) GROUP BY 1, 2, 3, 4 ORDER BY n DESC LIMIT 40`, [like]);
  await q('item_failures', `SELECT w.work_type, SUBSTR(COALESCE(w.result_summary, w.cancelled_reason, ''), 1, 240) AS why, COUNT(*) AS n FROM work_items w WHERE w.project_id IN (${ev}) AND w.state IN ('FAILED', 'CANCELLED') GROUP BY 1, 2 ORDER BY n DESC LIMIT 12`, [like]);
  await q('item_workers', `SELECT w.work_type, w.state, k.name AS worker, COUNT(*) AS n FROM work_items w LEFT JOIN workers k ON k.id = w.worker_id WHERE w.project_id IN (${ev}) AND w.worker_id IS NOT NULL GROUP BY 1, 2, 3 ORDER BY n DESC LIMIT 20`, [like]);
  await q('bins', `SELECT b.purpose, b.state, b.kind, COUNT(*) AS n FROM bins b WHERE b.project_id IN (${ev}) GROUP BY 1, 2, 3 ORDER BY n DESC LIMIT 20`, [like]);
  await q('claims', `SELECT c.accepted, c.validation_state, COUNT(*) AS n, MAX(c.created_at) AS last FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id WHERE o.project_id IN (${ev}) GROUP BY 1, 2 ORDER BY n DESC LIMIT 20`, [like]);
  const now = new Date().toISOString();
  const since = new Date(Date.now() - 3 * 3_600_000).toISOString();
  // Brain-wide: the free lane's claimable research, who holds its leases, and what finished lately — evaluation vs everything else.
  const cls = `CASE WHEN w.project_id IN (${ev}) THEN 'eval' WHEN w.project_id IN (SELECT id FROM projects WHERE name LIKE 'Planning evaluation %') THEN 'eval_other' ELSE 'other' END`;
  const types = `('RESEARCH_PLAN', 'RESEARCH_FRAGMENT', 'RESEARCH_VERIFY', 'RESEARCH_SYNTHESIZE', 'RESEARCH_AUDIT')`;
  await q('queued_all', `SELECT ${cls} AS cls, w.work_type, COUNT(*) AS n, MAX(w.priority) AS pmax, MIN(w.priority) AS pmin, MIN(w.available_at) AS oldest FROM work_items w WHERE w.state = 'QUEUED' AND w.available_at <= ? AND w.attempt_count < w.max_attempts AND w.work_type IN ${types} GROUP BY 1, 2 ORDER BY 1, 2`, [like, now]);
  await q('queued_future', `SELECT ${cls} AS cls, w.work_type, COUNT(*) AS n, MIN(w.available_at) AS next FROM work_items w WHERE w.state = 'QUEUED' AND w.available_at > ? AND w.work_type IN ${types} GROUP BY 1, 2 ORDER BY 1, 2`, [like, now]);
  await q('queued_exhausted', `SELECT ${cls} AS cls, w.work_type, COUNT(*) AS n FROM work_items w WHERE w.state = 'QUEUED' AND w.attempt_count >= w.max_attempts AND w.work_type IN ${types} GROUP BY 1, 2 ORDER BY 1, 2`, [like]);
  await q('leased', `SELECT ${cls} AS cls, w.work_type, k.name AS worker, COUNT(*) AS n, MIN(w.leased_at) AS oldest FROM work_items w LEFT JOIN workers k ON k.id = w.worker_id WHERE w.state = 'LEASED' AND w.work_type IN ${types} GROUP BY 1, 2, 3 ORDER BY n DESC LIMIT 30`, [like]);
  await q('finished_3h', `SELECT ${cls} AS cls, w.work_type, w.state, COUNT(*) AS n FROM work_items w WHERE w.completed_at >= ? AND w.work_type IN ${types} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`, [like, since]);
  await q('priority_hist', `SELECT ${cls} AS cls, w.priority, COUNT(*) AS n FROM work_items w WHERE w.state = 'QUEUED' AND w.available_at <= ? AND w.work_type IN ${types} GROUP BY 1, 2 ORDER BY 2 DESC, 1 LIMIT 40`, [like, now]);
  await q('claims_3h', `SELECT CASE WHEN o.project_id IN (${ev}) THEN 'eval' ELSE 'other' END AS cls, c.accepted, COUNT(*) AS n FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id WHERE c.created_at >= ? GROUP BY 1, 2`, [like, since]);
  const runOf = `SUBSTR(p.name, 21, 8)`;
  await q('by_run_items', `SELECT ${runOf} AS run, w.work_type, w.state, COUNT(*) AS n, MIN(w.created_at) AS first, MAX(w.completed_at) AS done FROM work_items w JOIN projects p ON p.id = w.project_id WHERE p.name LIKE 'Planning evaluation %' AND w.work_type IN ${types} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`);
  await q('by_run_claims', `SELECT ${runOf} AS run, c.accepted, COALESCE(c.validation_state, '') AS vs, COUNT(*) AS n, MAX(c.created_at) AS last FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id JOIN projects p ON p.id = o.project_id WHERE p.name LIKE 'Planning evaluation %' GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`);
  await q('by_run_packets', `SELECT ${runOf} AS run, o.status, COUNT(*) AS n, MAX(o.completed_at) AS done FROM research_orchestrations o JOIN projects p ON p.id = o.project_id WHERE p.name LIKE 'Planning evaluation %' GROUP BY 1, 2 ORDER BY 1, 2`);
  await q('by_run_fragments', `SELECT ${runOf} AS run, f.status, COUNT(*) AS n FROM research_fragments f JOIN projects p ON p.id = f.project_id WHERE p.name LIKE 'Planning evaluation %' GROUP BY 1, 2 ORDER BY 1, 2`);
  await q('by_run_missions', `SELECT ${runOf} AS run, m.state, COUNT(*) AS n, MAX(m.writeback_at) AS wb FROM russell_missions m JOIN projects p ON p.id = m.project_id WHERE p.name LIKE 'Planning evaluation %' GROUP BY 1, 2 ORDER BY 1, 2`);
  await q('rejections', `SELECT SUBSTR(COALESCE(c.rejection_reason, ''), 1, 160) AS why, COUNT(*) AS n FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id JOIN projects p ON p.id = o.project_id WHERE p.name LIKE 'Planning evaluation %' AND c.accepted = 0 GROUP BY 1 ORDER BY n DESC LIMIT 10`);
  // What the lane did per hour today, eval vs not: fragments finished and leased-then-expired.
  await q('lane_hourly', `SELECT SUBSTR(w.completed_at, 1, 13) AS hour, CASE WHEN p.name LIKE 'Planning evaluation %' THEN 'eval' ELSE 'other' END AS cls, w.work_type, w.state, COUNT(*) AS n FROM work_items w JOIN projects p ON p.id = w.project_id WHERE w.completed_at >= ? AND w.work_type IN ${types} GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`, [new Date(Date.now() - 10 * 3_600_000).toISOString()]);
  // Parked packets (NEEDS_HUMAN): why, whether a fragment or only claims were accepted, gap policy, grant, cards.
  const evp = `o.project_id IN (SELECT id FROM projects WHERE name LIKE ?)`;
  await q('parks', `SELECT SUBSTR(COALESCE(o.failure_reason, ''), 1, 200) AS why, o.current_pass AS pass, COALESCE(o.unresolved_gap_policy, '-') AS gap,
      CASE WHEN EXISTS (SELECT 1 FROM research_fragments f WHERE f.orchestration_id = o.id AND f.status = 'ACCEPTED') THEN 1 ELSE 0 END AS acc_frag,
      CASE WHEN EXISTS (SELECT 1 FROM research_claims c WHERE c.orchestration_id = o.id AND c.accepted = 1) THEN 1 ELSE 0 END AS acc_claim,
      CASE WHEN EXISTS (SELECT 1 FROM russell_goals g WHERE g.project_id = o.project_id AND g.purpose = 'STANDING' AND g.state = 'ACTIVE') THEN 1 ELSE 0 END AS grant_live,
      CASE WHEN EXISTS (SELECT 1 FROM russell_missions m JOIN russell_human_requests r ON r.mission_id = m.id WHERE m.orchestration_id = o.id AND r.state IN ('OPEN', 'ANSWERED')) THEN 1 ELSE 0 END AS card,
      (SELECT m.state FROM russell_missions m WHERE m.orchestration_id = o.id ORDER BY m.created_at DESC LIMIT 1) AS mission,
      COUNT(*) AS n, MIN(o.updated_at) AS oldest, MAX(o.updated_at) AS newest
     FROM research_orchestrations o WHERE o.status = 'NEEDS_HUMAN' AND ${evp} GROUP BY 1, 2, 3, 4, 5, 6, 7, 8 ORDER BY n DESC LIMIT 25`, [like]);
  // Blocked fragments: the lanes declared and the lanes their accepted / rejected claims named.
  await q('blocked_lanes', `SELECT f.block_cause AS cause, SUBSTR(COALESCE(f.required_evidence, ''), 1, 160) AS required, f.evidence_lane AS lane,
      (SELECT COUNT(*) FROM research_claims c WHERE c.fragment_id = f.id AND c.accepted = 1) AS acc,
      (SELECT COUNT(*) FROM research_claims c WHERE c.fragment_id = f.id) AS claims,
      (SELECT MIN(c.evidence_lane) || ' .. ' || MAX(c.evidence_lane) FROM research_claims c WHERE c.fragment_id = f.id) AS claim_lanes
     FROM research_fragments f WHERE f.status = 'BLOCKED' AND f.project_id IN (SELECT id FROM projects WHERE name LIKE ?) ORDER BY f.updated_at DESC LIMIT 25`, [like]);
  await q('blocked_summary', `SELECT f.block_cause AS cause,
      CASE WHEN EXISTS (SELECT 1 FROM research_claims c WHERE c.fragment_id = f.id AND c.accepted = 1) THEN 1 ELSE 0 END AS has_acc,
      CASE WHEN EXISTS (SELECT 1 FROM research_claims c WHERE c.fragment_id = f.id) THEN 1 ELSE 0 END AS has_claims,
      (SELECT o.status FROM research_orchestrations o WHERE o.id = f.orchestration_id) AS packet,
      COUNT(*) AS n FROM research_fragments f WHERE f.status = 'BLOCKED' AND f.project_id IN (SELECT id FROM projects WHERE name LIKE ?) GROUP BY 1, 2, 3, 4 ORDER BY n DESC`, [like]);
  // Packets finished with gaps: their mission, the idea, the opening it dives, and the card facts it filed.
  await q('filed', `SELECT o.id, o.status, o.completed_at, o.document_id IS NOT NULL AS doc, m.state AS mission, m.writeback_at, m.candidate_id,
      (SELECT op.id FROM cash_opportunities op WHERE op.candidate_id = m.candidate_id LIMIT 1) AS dive_of,
      (SELECT op.id FROM cash_opportunities op WHERE op.validation_orchestration_id = o.id LIMIT 1) AS validates,
      (SELECT nd.id FROM cash_needs nd WHERE nd.candidate_id = m.candidate_id LIMIT 1) AS need,
      (SELECT COUNT(*) FROM cash_card_facts cf WHERE cf.claim_id IN (SELECT c.id FROM research_claims c WHERE c.orchestration_id = o.id)) AS facts_from_claims,
      (SELECT COUNT(*) FROM research_claims c WHERE c.orchestration_id = o.id AND c.accepted = 1) AS acc
     FROM research_orchestrations o LEFT JOIN russell_missions m ON m.orchestration_id = o.id
    WHERE o.status IN ('COMPLETE', 'COMPLETE_WITH_GAPS') AND ${evp} ORDER BY o.completed_at DESC LIMIT 20`, [like]);
  /*
   * The claim → card fact → plan chain, per filed packet (read-only): which accepted
   * claims became which card facts and of which kind, which became construction
   * facts (a goal price question's route into the plan), and what each claim was.
   */
  const filedSql = `SELECT o.id FROM research_orchestrations o WHERE o.status IN ('COMPLETE', 'COMPLETE_WITH_GAPS') AND ${evp}`;
  await q('chain_facts', `SELECT c.orchestration_id AS orc, cf.opportunity_id AS op, cf.field, cf.kind, cf.decided_by AS by_, cf.need_id AS need, cf.claim_id AS claim, cf.updated_at AS at
     FROM cash_card_facts cf JOIN research_claims c ON c.id = cf.claim_id WHERE c.orchestration_id IN (${filedSql}) ORDER BY 1, 2, 3 LIMIT 80`, [like]);
  await q('chain_claims', `SELECT c.orchestration_id AS orc, COALESCE(c.evidence_lane, '-') AS lane, COALESCE(c.claim_type, '-') AS type, COALESCE(c.structural_subject, '-') AS subj,
      CASE WHEN c.structural_amount_cents IS NULL THEN 0 ELSE 1 END AS amount, CASE WHEN c.source_url IS NULL THEN 0 ELSE 1 END AS src, CASE WHEN c.source_date IS NULL THEN 0 ELSE 1 END AS dated,
      (SELECT f.status FROM research_fragments f WHERE f.id = c.fragment_id) AS frag,
      (SELECT COUNT(*) FROM cash_card_facts cf WHERE cf.claim_id = c.id) AS card,
      (SELECT COUNT(*) FROM construction_facts x WHERE x.source_claim_id = c.id) AS cons,
      COUNT(*) AS n
     FROM research_claims c WHERE c.accepted = 1 AND c.orchestration_id IN (${filedSql}) GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 ORDER BY 1, 2 LIMIT 120`, [like]);
  await q('chain_cons', `SELECT c.orchestration_id AS orc, x.fact_key, x.segment, x.status, x.low, x.high, x.created_at FROM construction_facts x JOIN research_claims c ON c.id = x.source_claim_id WHERE c.orchestration_id IN (${filedSql}) ORDER BY 1 LIMIT 40`, [like]);
  await q('chain_needs', `SELECT o.id AS orc, m.candidate_id AS cand, nd.id AS need, nd.request_key AS rk, nd.state, nd.opportunity_id AS op, SUBSTR(COALESCE(nd.resolution, ''), 1, 160) AS res,
      SUBSTR(k.title, 1, 140) AS title, SUBSTR(k.statement, 1, 160) AS stmt, (SELECT COUNT(*) FROM industry_nodes n WHERE n.project_id = o.project_id AND n.kind = 'BUYER_TYPE' AND n.retired_at IS NULL) AS buyer_types
     FROM research_orchestrations o JOIN russell_missions m ON m.orchestration_id = o.id LEFT JOIN cash_needs nd ON nd.candidate_id = m.candidate_id LEFT JOIN russell_candidates k ON k.id = m.candidate_id
    WHERE o.id IN (${filedSql}) ORDER BY 1 LIMIT 40`, [like]);
  await q('chain_claim_text', `SELECT c.orchestration_id AS orc, c.id, c.evidence_lane AS lane, c.claim_type AS type, c.structural_subject AS subj, c.structural_amount_cents AS cents, SUBSTR(COALESCE(c.structural_qualifier, ''), 1, 80) AS qual, SUBSTR(c.claim, 1, 200) AS claim
     FROM research_claims c WHERE c.accepted = 1 AND c.orchestration_id IN (${filedSql}) AND NOT EXISTS (SELECT 1 FROM cash_card_facts cf WHERE cf.claim_id = c.id) ORDER BY 1, 3 LIMIT 60`, [like]);
  // The workflow's `case` input carries the opening for `stall`.
  const opening = flag('opening') ?? flag('case');
  if (opening && /^cop_[a-f0-9]{1,40}$/.test(opening)) {
    await q('chain_opening', `SELECT op.*, p.name AS project_name FROM cash_opportunities op JOIN projects p ON p.id = op.project_id WHERE op.id = ?`, [opening]);
    await q('chain_opening_facts', `SELECT field, kind, claim_id, need_id, decided_by, created_at, updated_at, SUBSTR(value, 1, 140) AS value FROM cash_card_facts WHERE opportunity_id = ? ORDER BY updated_at`, [opening]);
    await q('chain_opening_events', `SELECT kind, created_at, SUBSTR(summary, 1, 160) AS summary FROM cash_events WHERE opportunity_id = ? ORDER BY created_at DESC LIMIT 30`, [opening]);
    const ws = await getDb().get<{ id: string }>(`SELECT w.id FROM workstreams w JOIN cash_opportunities op ON op.project_id = w.project_id WHERE op.id = ? AND w.archived_at IS NULL ORDER BY w.created_at LIMIT 1`, [opening]).catch(() => null);
    if (ws) {
      await q('chain_readings', `SELECT created_at, verdict, chosen_strategy, digest, LENGTH(strategies) AS slen, CASE WHEN strategies LIKE ? THEN 1 ELSE 0 END AS names_op FROM goal_plan_readings WHERE workstream_id = ? ORDER BY created_at DESC LIMIT 25`, [`%${opening}%`, ws.id]);
      try {
        const { readGoalPlan } = await import('../server/services/goals/plan.ts');
        const reading = await readGoalPlan({ goalId: ws.id, persist: false });
        const mine = reading?.considered.find((one) => one.opportunityId === opening) ?? null;
        console.log(`STALL chain_live ${JSON.stringify({ goal: ws.id, verdict: reading?.verdict, chosen: reading?.chosen ?? null, considered: reading?.considered.length, opening: mine, steps: clip((reading as unknown as Record<string, unknown> | null)?.['steps'] ?? null) })}`);
      } catch (error) {
        console.log(`STALL chain_live ${JSON.stringify({ error: String((error as Error)?.message ?? error).slice(0, 300) })}`);
      }
    }
  }
  await statedPriceProbe(like);
  await q('evidence_facts', `SELECT cf.kind, cf.field, COUNT(*) AS n FROM cash_card_facts cf JOIN cash_opportunities op ON op.id = cf.opportunity_id WHERE op.project_id IN (SELECT id FROM projects WHERE name LIKE ?) GROUP BY 1, 2 ORDER BY n DESC LIMIT 30`, [like]);
  await q('needs', `SELECT nd.state, COUNT(*) AS n FROM cash_needs nd WHERE nd.project_id IN (SELECT id FROM projects WHERE name LIKE ?) GROUP BY 1`, [like]);
  // What `answerUnaskedParks` selects Brain-wide (its own WHERE, without the grace), in its order, and what it decided lately.
  const unasked = `o.status = 'NEEDS_HUMAN' AND (o.unresolved_gap_policy IS NULL OR o.unresolved_gap_policy <> 'RECORD_GAPS')
        AND EXISTS (SELECT 1 FROM research_fragments f WHERE f.orchestration_id = o.id AND f.status = 'ACCEPTED')
        AND NOT EXISTS (SELECT 1 FROM russell_missions m JOIN russell_human_requests r ON r.mission_id = m.id WHERE m.orchestration_id = o.id AND r.state IN ('OPEN', 'ANSWERED'))
        AND EXISTS (SELECT 1 FROM russell_goals g WHERE g.project_id = o.project_id AND g.purpose = 'STANDING' AND g.state = 'ACTIVE' AND (g.expires_at IS NULL OR g.expires_at > ?))`;
  await q('unasked_all', `SELECT CASE WHEN o.project_id IN (SELECT id FROM projects WHERE name LIKE 'Planning evaluation %') THEN 'eval' ELSE 'other' END AS cls, COUNT(*) AS n, MIN(o.updated_at) AS oldest, MAX(o.updated_at) AS newest FROM research_orchestrations o WHERE ${unasked} GROUP BY 1`, [now]);
  await q('unasked_head', `SELECT o.id, o.updated_at, o.current_pass, o.verdict, SUBSTR(COALESCE(o.failure_reason, ''), 1, 140) AS why FROM research_orchestrations o WHERE ${unasked} ORDER BY o.updated_at ASC, o.id ASC LIMIT 8`, [now]);
  await q('routine_decisions_24h', `SELECT SUBSTR(e.created_at, 1, 13) AS hour, COUNT(*) AS n FROM project_events e WHERE e.event_type = 'RUSSELL_ROUTINE_DECISION' AND e.created_at >= ? GROUP BY 1 ORDER BY 1`, [new Date(Date.now() - 24 * 3_600_000).toISOString()]);
  await q('gap_authorized_24h', `SELECT COUNT(*) AS n, MAX(o.unresolved_gap_authorized_at) AS last FROM research_orchestrations o WHERE o.unresolved_gap_authorized_at >= ?`, [new Date(Date.now() - 24 * 3_600_000).toISOString()]);
  await q('cycle', `SELECT generation, state, last_ran_at, SUBSTR(COALESCE(last_error, ''), 1, 600) AS last_error FROM russell_cycle LIMIT 1`);
  await q('filed_needs', `SELECT nd.id, nd.state, nd.request_key, nd.opportunity_id, nd.updated_at FROM cash_needs nd WHERE nd.candidate_id IN (SELECT m.candidate_id FROM russell_missions m JOIN research_orchestrations o ON o.id = m.orchestration_id WHERE o.status IN ('COMPLETE', 'COMPLETE_WITH_GAPS') AND ${evp})`, [like]);
  // What `parkStoppedMissions` selects (its WHERE and ORDER), and the head of its window.
  await q('park_window', `SELECT m.state, COALESCE(o.unresolved_gap_policy, '-') AS gap, CASE WHEN o.project_id IN (SELECT id FROM projects WHERE name LIKE 'Planning evaluation %') THEN 'eval' ELSE 'other' END AS cls,
      CASE WHEN EXISTS (SELECT 1 FROM research_fragments f WHERE f.orchestration_id = o.id AND f.status = 'ACCEPTED') THEN 1 ELSE 0 END AS acc_frag,
      COUNT(*) AS n, MIN(m.updated_at) AS oldest, MAX(m.updated_at) AS newest
     FROM russell_missions m JOIN research_orchestrations o ON o.id = m.orchestration_id
    WHERE m.state IN ('PLANNED','LAUNCHING','RUNNING','WAITING','NEEDS_HUMAN') AND o.status = 'NEEDS_HUMAN' GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`);
  await q('park_head', `SELECT m.id, m.state, m.updated_at, COALESCE(o.unresolved_gap_policy, '-') AS gap, o.current_pass, SUBSTR(COALESCE(o.failure_reason, ''), 1, 120) AS why
     FROM russell_missions m JOIN research_orchestrations o ON o.id = m.orchestration_id
    WHERE m.state IN ('PLANNED','LAUNCHING','RUNNING','WAITING','NEEDS_HUMAN') AND o.status = 'NEEDS_HUMAN'
    ORDER BY CASE WHEN m.state = 'NEEDS_HUMAN' THEN 1 ELSE 0 END, m.updated_at LIMIT 6`);
  await q('park_events_6h', `SELECT e.event_type, COUNT(*) AS n, MAX(e.created_at) AS last FROM project_events e WHERE e.created_at >= ? AND e.event_type IN ('RUSSELL_MISSION_FAILED', 'RUSSELL_MISSION_PARKED', 'RUSSELL_ROUTINE_DECISION', 'RUSSELL_HUMAN_REQUESTED') GROUP BY 1`, [new Date(Date.now() - 6 * 3_600_000).toISOString()]);
  // Judge parks (PATCH / MORE_RESEARCH): what `assessJudgeRound` says of each, and the resume pass's room.
  try {
    const judge = await import('../server/services/research/judgeRound.ts');
    const readings = await judge.judgeParkReadings();
    const evalIds = new Set((await getDb().all<{ id: string }>(`SELECT o.id FROM research_orchestrations o WHERE o.status = 'NEEDS_HUMAN' AND ${evp}`, [like])).map((r) => r.id));
    const tally = new Map<string, number>();
    for (const { orchestration, assessed } of readings) {
      const why = assessed.kind === 'PERSON' || assessed.kind === 'CONTINUED_ELSEWHERE' ? assessed.reason.slice(0, 90) : assessed.kind === 'RESUME' ? `round ${assessed.round} followUps=${assessed.followUps.length} corrections=${assessed.corrections.length}` : '';
      const key = `${evalIds.has(orchestration.id) ? 'eval' : 'other'}|${orchestration.unresolvedGapPolicy ?? '-'}|${assessed.kind}|${why}`;
      tally.set(key, (tally.get(key) ?? 0) + 1);
    }
    console.log(`STALL judge_parks ${JSON.stringify([...tally].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n))}`);
    console.log(`STALL judge_cap ${JSON.stringify({ cap: await judge.liveJudgeRoundCap() })}`);
  } catch (error) {
    console.log(`STALL judge_parks ${JSON.stringify([{ error: String((error as Error)?.message ?? error).slice(0, 300) }])}`);
  }
  await q('judge_resumed', `SELECT o.status, COALESCE(o.current_pass, '-') AS pass, COUNT(*) AS n, MIN(e.created_at) AS first_resume, MAX(e.created_at) AS last_resume
     FROM project_events e JOIN research_orchestrations o ON e.payload LIKE '%' || o.id || '%'
    WHERE e.event_type = 'RESEARCH_ROUND_RESUMED' AND e.created_at >= ? GROUP BY 1, 2 ORDER BY n DESC`, [new Date(Date.now() - 7 * 24 * 3_600_000).toISOString()]);
  await q('judge_resumed_daily', `SELECT SUBSTR(e.created_at, 1, 10) AS day, COUNT(*) AS n FROM project_events e WHERE e.event_type = 'RESEARCH_ROUND_RESUMED' AND e.created_at >= ? GROUP BY 1 ORDER BY 1`, [new Date(Date.now() - 7 * 24 * 3_600_000).toISOString()]);
  await q('capacity', `SELECT model, target, stable_high, updated_at, SUBSTR(reason, 1, 200) AS reason FROM free_lane_capacity ORDER BY model`);
}

/**
 * The price a goal price answer states per a named unit, as branch
 * fix/price-question-filing reads it (`statedUnitPrice`, which the serving
 * revision does not have yet): USD figures, a range's unit applying to both
 * ends, an open upper end (`$250+`), only figures per a unit the text names,
 * only the first unit. A copy for measurement only; tests compare it.
 */
export function probeStatedUnitPrice(text: string): { low: number; high: number; unit: string } | null {
  const num = String.raw`\d[\d.,]*\d|\d`;
  const stop = '(?:for|at|in|on|with|and|or|to|of|from|by|when|if|per|plus|including|excluding|is|are|was|were|over|the|a|an|across|during|within|after|before|under|than|as|that|which|this|these|those|depending|based|vs|versus|via)\\b';
  const unitRe = new RegExp(String.raw`^\s*(?:\/\s*|per\s+|an?\s+|each\s+|for\s+(?:each|every|one|a|an)\s+)((?!${stop})[a-z][\w-]*(?:\s+(?!${stop})[a-z][\w-]*){0,2})`, 'i');
  const rangeRe = new RegExp(String.raw`^\s*(?:to|through|-|–|—)\s*(?:USD|US\$|\$)?\s?(?:${num})(?:\s?(?:USD|US\$|\$)\b)?\+?`, 'i');
  const found: { cents: number; unit: string }[] = [];
  const seen = new Set<number>();
  for (const re of [new RegExp(String.raw`(?:\bUSD\b|US\$|\$)\s?(${num})`, 'gi'), new RegExp(String.raw`(${num})\s?\bUSD\b`, 'gi')]) {
    for (const m of text.matchAll(re)) {
      const raw = (m[1] ?? '').replace(/,/g, '');
      if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) continue;
      const cents = Math.round(Number(raw) * 100);
      let rest = text.slice(m.index + m[0].length);
      if (/^[%kKmMbB]/.test(rest) || /^\s*(?:thousand|million|billion|bn|mn|mm|m|k)\b/i.test(rest) || cents <= 0 || seen.has(cents)) continue;
      if (/\p{L}$/u.test(text.slice(Math.max(0, m.index - 1), m.index)) && !/^USD/i.test(m[0])) continue;
      seen.add(cents);
      if (rest.startsWith('+')) rest = rest.slice(1);
      const range = rangeRe.exec(rest);
      const unit = unitRe.exec(range ? rest.slice(range[0].length) : rest)?.[1]?.toLowerCase();
      if (unit && !/^(?:words?|characters?|chars?|pages?|lines?|hours?|hrs?|hr|minutes?|mins?)$/.test(unit.split(' ')[0]!)) found.push({ cents, unit });
    }
  }
  found.sort((a, b) => a.cents - b.cents);
  const first = found[0]?.unit;
  if (!first) return null;
  const same = found.filter((one) => one.unit === first).map((one) => one.cents);
  return { low: Math.min(...same) / 100, high: Math.max(...same) / 100, unit: first };
}

/**
 * Read-only: the OPEN goal price needs (Brain-wide and evaluation) whose idea's
 * research holds an accepted, sourced, undeclared answer with no construction
 * fact that the branch reader prices — under the same refusals the back-fill
 * applies (money paid to them, a non-purchase payment, a wrong-way price, a
 * population that is no buyer population). What the fix would answer.
 */
async function statedPriceProbe(like: string): Promise<void> {
  try {
    const { goalPriceQuestionOf } = await import('../server/services/goals/goalWork.ts');
    const { claimPaysPopulation } = await import('../server/services/industry/expand.ts');
    const { isNonPurchasePayment, wrongWayPrice } = await import('../server/domain/paymentNature.ts');
    const { namesABuyerPopulation } = await import('../server/domain/industry.ts');
    const rows = await getDb().all<{ need: string; project_id: string; eval: number; title: string; statement: string; claim_id: string | null; claim: string | null }>(
      `SELECT nd.id AS need, nd.project_id, CASE WHEN nd.project_id IN (SELECT id FROM projects WHERE name LIKE ?) THEN 1 ELSE 0 END AS eval, k.title, k.statement, c.id AS claim_id, c.claim
         FROM cash_needs nd JOIN russell_candidates k ON k.id = nd.candidate_id
         LEFT JOIN russell_missions m ON m.candidate_id = k.id
         LEFT JOIN research_claims c ON c.orchestration_id = m.orchestration_id AND c.accepted = 1 AND c.source_url IS NOT NULL
              AND NOT (COALESCE(c.structural_finding, '') = 'UNIT_ECONOMIC' AND c.structural_amount_cents IS NOT NULL)
              AND NOT EXISTS (SELECT 1 FROM construction_facts f WHERE f.source_claim_id = c.id)
        WHERE nd.state = 'OPEN' AND nd.request_key LIKE 'goal-price-%'`,
      [like],
    );
    const needs = new Map<string, { eval: number; claims: number; answered: string | null; refused: Record<string, number> }>();
    for (const row of rows) {
      const one = needs.get(row.need) ?? { eval: row.eval, claims: 0, answered: null, refused: {} };
      needs.set(row.need, one);
      if (!row.claim_id || !row.claim) continue;
      one.claims += 1;
      const asked = goalPriceQuestionOf({ title: row.title, statement: row.statement });
      const price = probeStatedUnitPrice(row.claim);
      const why = !asked ? 'not a price question' : !price ? 'no price per a named unit' : claimPaysPopulation(row.claim, asked.buyer) ? 'paid to them' : isNonPurchasePayment(row.claim) ? 'non-purchase' : wrongWayPrice(row.claim, asked.buyer) ? 'wrong way' : !namesABuyerPopulation(asked.buyer) ? 'no buyer population' : null;
      if (why) one.refused[why] = (one.refused[why] ?? 0) + 1;
      else one.answered ??= `${row.claim_id}: USD ${price!.low}–${price!.high} per ${price!.unit}`;
    }
    const sum = (evalOnly: boolean) => {
      const list = [...needs.values()].filter((one) => !evalOnly || one.eval === 1);
      return { open: list.length, withClaims: list.filter((one) => one.claims > 0).length, wouldAnswer: list.filter((one) => one.answered).length };
    };
    console.log(`STALL stated_price_needs ${JSON.stringify({ all: sum(false), eval: sum(true) })}`);
    console.log(`STALL stated_price_detail ${JSON.stringify([...needs].filter(([, one]) => one.answered).slice(0, 40).map(([need, one]) => ({ need, ...one })))}`);
  } catch (error) {
    console.log(`STALL stated_price_needs ${JSON.stringify({ error: String((error as Error)?.message ?? error).slice(0, 300) })}`);
  }
}

/**
 * trace --run R --case C: the information flow of one evaluation goal, read
 * only — the pages its research found and read (the free lane's per-item
 * measures), the claims extracted and accepted, the EVIDENCE that reached its
 * openings, what its route asks were shown, the findings a route ask would be
 * shown now (verbatim) and the links its plan still lacks. Brain-wide: the
 * searches sent in the last day, by provider and outcome.
 */
async function trace(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  const kase = safeId(flag('case'), '--case');
  const project = (await listProjects()).find((one) => one.name === projectName(run, kase));
  if (!project) fail(`no project for ${run} ${kase}`);
  const goal = (await listWorkstreams()).find((one) => one.projectId === project.id && !one.archivedAt);
  const out = (label: string, value: unknown) => console.log(`TRACE ${label} ${JSON.stringify(value)}`);
  const q = (sql: string, params: SqlParam[]): Promise<Record<string, unknown>[]> => getDb().all<Record<string, unknown>>(sql, params).catch((error: unknown) => [{ error: String((error as Error)?.message ?? error).slice(0, 300) }] as Record<string, unknown>[]);
  out('goal', { project: project.id, goal: goal?.id ?? null, createdAt: goal?.createdAt ?? null });
  // 1–2. Pages: every free-lane research item this project ran, with what it searched and read.
  const items = await q(`SELECT outcome, reason, measures, at FROM bin_events WHERE event_type = 'FREE_LANE_ITEM' AND project_id = ? ORDER BY at`, [project.id]);
  const tally = { items: items.length, submitted: 0, failed: 0, released: 0, searched: 0, readFromSearch: 0, readFromModel: 0, itemsWithDiscovery: 0 };
  const reasons = new Map<string, number>();
  for (const row of items) {
    const outcome = String(row['outcome'] ?? '');
    if (outcome === 'SUBMITTED') tally.submitted += 1;
    else if (outcome.startsWith('RELEASED')) tally.released += 1;
    else tally.failed += 1;
    let m: Record<string, unknown> = {};
    try {
      m = JSON.parse(String(row['measures'] ?? '{}')) as Record<string, unknown>;
    } catch {
      m = {};
    }
    const d = m['discovery'] as { searched?: number; readFromSearch?: number; readFromModel?: number } | undefined;
    if (d) {
      tally.itemsWithDiscovery += 1;
      tally.searched += d.searched ?? 0;
      tally.readFromSearch += d.readFromSearch ?? 0;
      tally.readFromModel += d.readFromModel ?? 0;
    }
    if (outcome !== 'SUBMITTED') {
      const why = String(row['reason'] ?? '').replace(/^model [^:]+: /, '').replace(/\d+/g, 'N').slice(0, 140);
      reasons.set(why, (reasons.get(why) ?? 0) + 1);
    }
  }
  out('pages', tally);
  out('item_failures', [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([why, n]) => ({ why, n })));
  // Routines and other workers' submissions on this project, by type.
  out('work_items', await q(`SELECT work_type, state, COUNT(*) AS n FROM work_items WHERE project_id = ? GROUP BY 1, 2 ORDER BY n DESC LIMIT 30`, [project.id]));
  out('fragments', await q(`SELECT status, block_cause, COUNT(*) AS n FROM research_fragments WHERE project_id = ? GROUP BY 1, 2 ORDER BY n DESC`, [project.id]));
  // 3–4. Claims extracted, and those the gate accepted, with their sources.
  out('claims', await q(`SELECT c.accepted, COALESCE(c.retrieval_state, 'RETRIEVED') AS retrieval, COUNT(*) AS n, COUNT(DISTINCT c.source_url) AS sources FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id WHERE o.project_id = ? GROUP BY 1, 2 ORDER BY n DESC`, [project.id]));
  out('claims_by_lane', await q(`SELECT c.evidence_lane AS lane, c.accepted, COUNT(*) AS n FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id WHERE o.project_id = ? GROUP BY 1, 2 ORDER BY n DESC LIMIT 30`, [project.id]));
  out('claims_rejected_sample', await q(`SELECT c.evidence_lane AS lane, SUBSTR(c.claim, 1, 200) AS claim, c.source_url AS url, SUBSTR(COALESCE(c.validation_state, ''), 1, 40) AS state FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id WHERE o.project_id = ? AND c.accepted = 0 ORDER BY c.created_at DESC LIMIT 8`, [project.id]));
  out('claims_accepted', await q(`SELECT c.id, c.evidence_lane AS lane, SUBSTR(c.claim, 1, 240) AS claim, c.source_url AS url, c.source_date AS date FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id WHERE o.project_id = ? AND c.accepted = 1 ORDER BY c.created_at DESC LIMIT 40`, [project.id]));
  // 5. What reached the openings: card facts by kind, and every EVIDENCE fact with the claim it rests on.
  out('card_facts', await q(`SELECT f.kind, COUNT(*) AS n FROM cash_card_facts f WHERE f.project_id = ? GROUP BY 1`, [project.id]));
  out('evidence_facts', await q(`SELECT f.opportunity_id AS opening, f.field, SUBSTR(f.value, 1, 200) AS value, f.claim_id AS claim FROM cash_card_facts f WHERE f.project_id = ? AND f.kind = 'EVIDENCE' ORDER BY f.created_at`, [project.id]));
  // 6. What the route asks were shown, and what one would be shown now, verbatim.
  if (goal) {
    const asks = await q(`SELECT created_at AS at, summary, detail FROM workstream_events WHERE workstream_id = ? AND kind = 'GOAL_ROUTES_PROPOSED' ORDER BY created_at`, [goal.id]);
    out('route_asks', asks.map((row) => {
      let d: Record<string, unknown> = {};
      try {
        d = JSON.parse(String(row['detail'] ?? '{}')) as Record<string, unknown>;
      } catch {
        d = {};
      }
      return { at: row['at'], stage: d['stage'] ?? null, findingsSeen: d['findingsSeen'] ?? null, findingsShown: d['findingsShown'] ?? null, outcome: d['outcome'] ?? null, summary: String(row['summary'] ?? '').slice(0, 200) };
    }));
    const proposal = await import('../server/services/goals/routeProposal.ts');
    const { projectEvidenceClaims } = await import('../server/repos/research.ts');
    const findingsOf = (proposal as Record<string, unknown>)['findingsOf'] as ((claims: unknown[]) => { ref: string; lane: string | null; text: string; source: string; date: string | null }[]) | undefined;
    if (findingsOf) out('findings_now', findingsOf(await projectEvidenceClaims(project.id, 200)).map((one) => `${one.ref} [${one.lane}] ${one.text} (${one.source}, ${one.date ?? ''})`));
    // 7. The plan's own reading: what its best strategy still lacks.
    const { readGoalPlan } = await import('../server/services/goals/plan.ts');
    const reading = await readGoalPlan({ goalId: goal.id, persist: false }).catch((error: unknown) => ({ error: String((error as Error)?.message ?? error) }));
    if (reading && !('error' in reading)) {
      const r = reading as unknown as { verdict: string; chosen: string | null; strategies: { key: string; label: string; verdict: string; links: { link: string; ok: boolean; basis: string }[] }[] };
      const best = r.strategies.find((one) => one.key === r.chosen) ?? r.strategies[0];
      out('plan', { verdict: r.verdict, chosen: best?.label ?? null, missing: (best?.links ?? []).filter((one) => !one.ok).map((one) => `${one.link}: ${one.basis.slice(0, 140)}`) });
    } else out('plan', reading);
  }
  out('searches_24h', await q(`SELECT provider, outcome, COUNT(*) AS n FROM bin_events WHERE event_type = 'SOURCE_SEARCH' AND at > ? GROUP BY 1, 2 ORDER BY n DESC`, [new Date(Date.now() - 86_400_000).toISOString()]));
}

/**
 * probe --run R --case C [--batch-b64 facts]: one route ask for an evaluation
 * goal through Brain's own proposer code and production models, writing
 * nothing. Without facts it is shown the findings production holds (A); with
 * facts — sourced claims only, never a route — it is shown those through the
 * same findings interface (B). Prints the prompt's findings, each model's
 * reply and the routes the proposer's own parser and critic keep.
 */
async function probe(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  const kase = safeId(flag('case'), '--case');
  const factsB64 = batchB64();
  const project = (await listProjects()).find((one) => one.name === projectName(run, kase));
  if (!project) fail(`no project for ${run} ${kase}`);
  const goal = (await listWorkstreams()).find((one) => one.projectId === project.id && !one.archivedAt);
  if (!goal) fail('no goal');
  const out = (label: string, value: unknown) => console.log(`PROBE ${label} ${JSON.stringify(value)}`);
  const P = (await import('../server/services/goals/routeProposal.ts')) as unknown as Record<string, (...args: unknown[]) => unknown>;
  const { readTarget } = await import('../server/services/goals/target.ts');
  const target = await readTarget(goal, new Date());
  if (!target) fail('no target');
  let supplied: unknown[] | null = null;
  // The batch is a list of facts, or {facts, maxFindings} to measure what the proposer's cap on findings shown (FINDINGS_SHOWN) loses.
  let maxFindings: number | null = null;
  if (factsB64) {
    const batch = JSON.parse(Buffer.from(factsB64, 'base64').toString('utf8')) as unknown;
    const facts = (Array.isArray(batch) ? batch : ((batch as { facts: unknown[] }).facts ?? [])) as { claim: string; sourceUrl: string; sourceTitle?: string; sourceDate?: string | null; lane?: string }[];
    if (!Array.isArray(batch) && typeof (batch as { maxFindings?: unknown }).maxFindings === 'number') maxFindings = (batch as { maxFindings: number }).maxFindings;
    supplied = facts.map((one, i) => ({ id: `probe_${i + 1}`, claim: one.claim, sourceUrl: one.sourceUrl, sourceTitle: one.sourceTitle ?? null, sourcePublisher: null, sourceDate: one.sourceDate ?? null, evidenceLane: one.lane ?? null, retrievedAt: new Date().toISOString() }));
  }
  const deps = supplied ? { claims: async () => supplied } : {};
  const read = (await P['routeContext']!(goal, target, [], deps)) as { ctx: Record<string, unknown>; routes: unknown[] } | null;
  if (!read) fail('no context');
  const ctx = read.ctx;
  ctx['today'] = new Date().toISOString().slice(0, 10);
  if (supplied && maxFindings !== null) ctx['findings'] = P['findingsOf']!(supplied, maxFindings);
  const findings = (ctx['findings'] as unknown[] | undefined) ?? [];
  out('delivery', { supplied: supplied?.length ?? 0, shown: findings.length, cap: maxFindings ?? 'FINDINGS_SHOWN' });
  const scout = findings.length < 3;
  out('objective', { objective: ctx['objective'] ?? null, remaining: ctx['remaining'] ?? null, daysLeft: ctx['daysLeft'] ?? null, capitalLimit: ctx['capitalLimit'] ?? null, hoursLimit: ctx['hoursLimit'] ?? null, resources: ctx['resources'] ?? null });
  out('mode', { supplied: !!supplied, findings: findings.length, stage: scout ? 'SCOUT' : 'ROUTE' });
  out('findings', findings);
  const { modelsFor } = await import('../server/services/operator/run.ts');
  const { challengerModels } = await import('../server/services/operator/decisions.ts');
  const { chatFor } = await import('../server/services/cheap/modelBench.ts');
  // The production route ask's model set and budgets (`operatorChats`, `ROUTE_TOKENS`).
  const unfit = ((P as unknown as Record<string, unknown>)['ROUTE_UNFIT_MODEL_LABELS'] as readonly string[] | undefined) ?? [];
  const tokens = ((P as unknown as Record<string, unknown>)['ROUTE_TOKENS'] as { route: number; critique: number; direction: number } | undefined) ?? { route: 4000, critique: 3000, direction: 3500 };
  const models = challengerModels(await modelsFor()).filter((m) => !unfit.includes(m.label));
  out('models', models.map((m) => m.label));
  const prompt = String(scout ? P['directionPrompt']!(ctx) : P['routePrompt']!(ctx));
  // The exact ask, so a control can put the identical prompt to another model.
  out('prompt', prompt);
  const system = "You are Brain's commercial strategist. You read the owner first and propose whole, concrete routes to money built from what they have, inside their limits. Answer with exactly one JSON object.";
  for (const model of models) {
    const chat = chatFor({ label: model.label, url: model.baseUrl, key: model.apiKey, model: model.model, usdPerHour: null }, fetch, 300_000);
    const started = Date.now();
    // The production turn: an empty reply is retried with twice the budget, then an error (`askModel`).
    const r = await (P['askModel'] as unknown as (c: unknown, sys: string, content: string, max: number) => Promise<{ content: string; error?: string | null }>)(chat, system, prompt, scout ? tokens.direction : tokens.route);
    out('reply', { model: model.label, error: r.error ?? null, ms: Date.now() - started, content: String(r.content ?? '').slice(0, 9000) });
    if (r.error || !r.content) continue;
    const parsed = scout ? P['parseDirections']!(r.content, ctx) : P['parseRoutes']!(P['routesJson']!(r.content), ctx);
    out('parsed', parsed);
    if (!scout) {
      const routes = (parsed as { routes: unknown[] }).routes;
      const critic = await (P['askModel'] as unknown as (c: unknown, sys: string, content: string, max: number) => Promise<{ content: string; error?: string | null }>)(chat, "You are Brain's sceptical commercial reviewer. You judge whether each proposed route can really put money in this owner's hand inside their limits, repair what a changed field fixes, drop the rest and rank the survivors. Answer with exactly one JSON object.", String(P['critiquePrompt']!(ctx, routes, P['ownerProfileOf']!(r.content))), tokens.critique);
      const critique = critic.content ? P['critiqueJson']!(critic.content, routes.length) : null;
      out('critique', critique ? P['applyCritique']!(routes, critique, ctx) : { error: critic.error ?? 'unreadable' });
    }
    break;
  }
}

/**
 * questions --run R --case C [--count N] [--batch-b64 facts]: Brain's own
 * production models list the research questions a goal's planning needs
 * answered, framed exactly as the scouting ask frames a goal (the owner's
 * words, the date, the limits and the feasibility rules from `directionPrompt`),
 * with no direction, route or strategy supplied. With facts (sourced claims,
 * delivered through the same findings interface as `probe`) it lists only the
 * follow-up questions whose answer could still change the plan. Writes nothing.
 */
async function questions(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  const kase = safeId(flag('case'), '--case');
  const count = Math.max(1, Math.min(40, Number(flag('count') ?? '30') || 30));
  const factsB64 = batchB64();
  const project = (await listProjects()).find((one) => one.name === projectName(run, kase));
  if (!project) fail(`no project for ${run} ${kase}`);
  const goal = (await listWorkstreams()).find((one) => one.projectId === project.id && !one.archivedAt);
  if (!goal) fail('no goal');
  const out = (label: string, value: unknown) => console.log(`QUESTIONS ${label} ${JSON.stringify(value)}`);
  const P = (await import('../server/services/goals/routeProposal.ts')) as unknown as Record<string, (...args: unknown[]) => unknown>;
  const { readTarget } = await import('../server/services/goals/target.ts');
  const target = await readTarget(goal, new Date());
  if (!target) fail('no target');
  let supplied: unknown[] = [];
  let maxFindings: number | null = null;
  if (factsB64) {
    const batch = JSON.parse(Buffer.from(factsB64, 'base64').toString('utf8')) as unknown;
    const facts = (Array.isArray(batch) ? batch : ((batch as { facts: unknown[] }).facts ?? [])) as { claim: string; sourceUrl: string; sourceTitle?: string; sourceDate?: string | null; lane?: string }[];
    if (!Array.isArray(batch) && typeof (batch as { maxFindings?: unknown }).maxFindings === 'number') maxFindings = (batch as { maxFindings: number }).maxFindings;
    supplied = facts.map((one, i) => ({ id: `probe_${i + 1}`, claim: one.claim, sourceUrl: one.sourceUrl, sourceTitle: one.sourceTitle ?? null, sourcePublisher: null, sourceDate: one.sourceDate ?? null, evidenceLane: one.lane ?? null, retrievedAt: new Date().toISOString() }));
  }
  // Production's findings are deliberately not shown on a first pass: the questions come from the owner's words and limits alone.
  const read = (await P['routeContext']!(goal, target, [], { claims: async () => supplied })) as { ctx: Record<string, unknown> } | null;
  if (!read) fail('no context');
  const ctx = read.ctx;
  ctx['today'] = new Date().toISOString().slice(0, 10);
  if (supplied.length && maxFindings !== null) ctx['findings'] = P['findingsOf']!(supplied, maxFindings);
  const findings = (ctx['findings'] as unknown[] | undefined) ?? [];
  // The scouting ask's own framing — owner's words, date, limits, feasibility, findings — up to where it asks for directions.
  const framing = String(P['directionPrompt']!(ctx)).split('STEP 2 — DIRECTIONS TO CHECK.')[0]!.trim();
  const followUp = findings.length > 0;
  const ask = followUp
    ? `STEP 2 — WHAT IS STILL UNKNOWN. Read the findings above. List up to ${count} research questions that are still unanswered and whose answer could materially change how this owner reaches this objective: choose between strategies, invalidate one, or fix a price, a buyer, a channel, a cost, a fulfiller or when the money settles. Do not ask what a finding already answers. Do not ask a question whose answer could not change the decision. Each question is distinct; no two ask the same thing in other words.`
    : `STEP 2 — WHAT MUST BE LEARNED. Nothing has been researched for this goal yet, and no strategy has been chosen. Before choosing one, list ${count} distinct research questions whose answers this owner's planning needs from the real world — what you would have to find out to know which commercial routes can actually reach this objective inside the limits. Decide yourself which uncertainties matter for this owner; areas to consider (not a checklist) include who is buying now and why they pay, real prices and transaction values, channels that reach buyers in the window, competition, suppliers and subcontractors who could deliver, costs and capital, payment terms and time to collected cash, legal and operating constraints, alternative business models, financial feasibility, the owner's own constraints and capabilities, and risks that would invalidate an opportunity. Do not assume a strategy: cover several different possible ways of reaching the objective, including work the owner arranges or delegates rather than performs. No two questions ask the same thing in other words. Each must be answerable by reading public sources on the web.`;
  const prompt = [
    framing,
    ask,
    'Reply with exactly one JSON object and nothing else:',
    `{"owner":{"skills":["..."],"assets":["..."],"location":"...","hours":"...","capital":"...","refusals":["..."]},"questions":[{"id":"Q1","question":"the question, specific to this owner, place and time","area":"the uncertainty it addresses, in a few words","decision":"which decision its answer changes","invalidates":"what answer would rule an opportunity out, or null","searches":["web searches or sources that would answer it"]}]}`,
  ].join('\n\n');
  out('objective', { objective: ctx['objective'] ?? null, remaining: ctx['remaining'] ?? null, daysLeft: ctx['daysLeft'] ?? null, capitalLimit: ctx['capitalLimit'] ?? null, hoursLimit: ctx['hoursLimit'] ?? null, hoursPerWeek: ctx['hoursPerWeek'] ?? null, resources: ctx['resources'] ?? null });
  out('mode', { followUp, findings: findings.length, count });
  out('prompt_chars', prompt.length);
  const { modelsFor } = await import('../server/services/operator/run.ts');
  const { challengerModels } = await import('../server/services/operator/decisions.ts');
  const { chatFor } = await import('../server/services/cheap/modelBench.ts');
  const models = challengerModels(await modelsFor());
  out('models', models.map((m) => m.label));
  const system = "You are Brain's research director. You decide what must be learned from the real world before a commercial plan can be trusted. Answer with exactly one JSON object.";
  // A reply cut off mid-list still holds its complete questions; the rest are asked for in further rounds.
  const salvage = (text: string): Record<string, unknown>[] => {
    const found: Record<string, unknown>[] = [];
    // Pretty-printed or compact: every object that opens with its "id".
    for (const start of text.matchAll(/\{\s*"id"/g)) {
      const i = start.index ?? 0;
      let depth = 0;
      let inString = false;
      for (let j = i; j < text.length; j += 1) {
        const ch = text[j];
        if (inString) {
          if (ch === '\\') j += 1;
          else if (ch === '"') inString = false;
        } else if (ch === '"') inString = true;
        else if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            try {
              const one = JSON.parse(text.slice(i, j + 1).replace(/[\u0000-\u001f]+/g, ' ')) as Record<string, unknown>;
              if (typeof one['question'] === 'string') found.push(one);
            } catch {
              /* not a whole question */
            }
            break;
          }
        }
      }
    }
    return found;
  };
  const ownerOf = (text: string): unknown => {
    const m = /"owner"\s*:\s*(\{[^{}]*\})/.exec(text);
    try {
      return m ? JSON.parse(m[1]!.replace(/[\u0000-\u001f]+/g, ' ')) : null;
    } catch {
      return null;
    }
  };
  for (const model of models) {
    const chat = chatFor({ label: model.label, url: model.baseUrl, key: model.apiKey, model: model.model, usdPerHour: null }, fetch, 240_000);
    const got: Record<string, unknown>[] = [];
    let owner: unknown = null;
    for (let round = 1; round <= 4 && got.length < count; round += 1) {
      const more = got.length
        ? `\n\nALREADY LISTED (do not repeat these or ask them in other words; list only the remaining ${count - got.length}, numbered from Q${got.length + 1}):\n- ${got.map((one) => String(one['question'])).join('\n- ')}`
        : '';
      const r = await chat([{ role: 'system', content: system }, { role: 'user', content: prompt + more }], undefined, 8000);
      if (r.error || !r.content) {
        out('reply_error', { model: model.label, round, error: String(r.error ?? 'empty').slice(0, 200), ms: r.ms });
        break;
      }
      const text = String(r.content);
      owner = owner ?? ownerOf(text);
      const fresh = salvage(text);
      out('round', { model: model.label, round, ms: r.ms, chars: text.length, questions: fresh.length });
      if (fresh.length === 0) {
        out('reply_unparsed', { model: model.label, ms: r.ms, content: text.slice(0, 2000) });
        break;
      }
      const seen = new Set(got.map((one) => String(one['question']).toLowerCase()));
      for (const one of fresh) if (!seen.has(String(one['question']).toLowerCase()) && got.length < count) got.push(one);
    }
    if (got.length === 0) continue;
    out('model', { label: model.label, questions: got.length });
    out('owner', owner);
    got.forEach((one, i) => out('q', { ...one, id: `Q${i + 1}` }));
    return;
  }
  fail('no model answered with questions');
}

/** Read-only: why a goal's queued research is or is not claimable by the free lane — its bins, items and the lane's memberships. */
async function items(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  const kase = safeId(flag('case'), '--case');
  const project = (await listProjects()).find((one) => one.name === projectName(run, kase));
  if (!project) fail(`no project for ${run} ${kase}`);
  const out = (label: string, value: unknown) => console.log(`ITEMS ${label} ${JSON.stringify(value)}`);
  const q = (sql: string, params: SqlParam[]): Promise<Record<string, unknown>[]> => getDb().all<Record<string, unknown>>(sql, params).catch((error: unknown) => [{ error: String((error as Error)?.message ?? error).slice(0, 300) }] as Record<string, unknown>[]);
  const now = new Date().toISOString();
  out('project', project.id);
  out('bins', await q(`SELECT id, purpose, state, orchestration_id, created_at FROM bins WHERE project_id = ? ORDER BY created_at`, [project.id]));
  out('orchestrations', await q(`SELECT id, status, created_at FROM research_orchestrations WHERE project_id = ? ORDER BY created_at`, [project.id]));
  out('work_items', await q(`SELECT id, work_type, state, priority, available_at, attempt_count, max_attempts, orchestration_id, bin_id, target_worker_id, required_scopes, created_at FROM work_items WHERE project_id = ? AND state IN ('QUEUED', 'LEASED') ORDER BY created_at LIMIT 20`, [project.id]));
  out('lane_memberships', await q(`SELECT k.name, m.revoked_at, m.granted_at FROM workers k LEFT JOIN project_memberships m ON m.principal_type = 'WORKER' AND m.principal_id = k.id AND m.project_id = ? WHERE k.name IN ('free-lane-a', 'free-lane-b')`, [project.id]));
  out('claimable_ahead', await q(`SELECT priority, COUNT(*) AS n, COUNT(DISTINCT project_id) AS projects FROM work_items WHERE state = 'QUEUED' AND available_at <= ? AND attempt_count < max_attempts AND work_type = 'RESEARCH_FRAGMENT' GROUP BY priority ORDER BY priority DESC`, [now]));
  out('fragment_starts_6h', await q(`SELECT COUNT(*) AS n, COUNT(DISTINCT project_id) AS projects FROM bin_events WHERE event_type = 'FREE_LANE_ITEM' AND at > ? AND reason LIKE '%RESEARCH_FRAGMENT%'`, [new Date(Date.now() - 6 * 3_600_000).toISOString()]));
}

/**
 * judging --run R: whether Brain's idea judge is reaching a run's ideas, read
 * only — the Russell cycle's last run and error, ideas judged Brain-wide by
 * hour, the run's unjudged ideas by kind and age, and where the run's first
 * unjudged ideas stand in the judge's own queue (`unjudgedGoalIdeas`).
 */
async function judging(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  const out = (label: string, value: unknown) => console.log(`JUDGING ${label} ${JSON.stringify(value)}`);
  const q = (sql: string, params: SqlParam[] = []): Promise<Record<string, unknown>[]> => getDb().all<Record<string, unknown>>(sql, params).catch((error: unknown) => [{ error: String((error as Error)?.message ?? error).slice(0, 300) }] as Record<string, unknown>[]);
  const projects = (await listProjects()).filter((one) => one.name.startsWith(`Planning evaluation ${run} `)).map((one) => one.id);
  const marks = projects.map(() => '?').join(',') || "''";
  out('cycle', await q(`SELECT state, pause_reason, last_ran_at, SUBSTR(COALESCE(last_error, ''), 1, 4000) AS last_error, max_launches_per_cycle, lease_expires_at FROM russell_cycle`));
  const since = new Date(Date.now() - 6 * 3_600_000).toISOString();
  out('judged_by_hour', await q(`SELECT SUBSTR(updated_at, 1, 13) AS hour, COUNT(*) AS n FROM russell_candidates WHERE priority IS NOT NULL AND updated_at > ? GROUP BY 1 ORDER BY 1`, [since]));
  out('run_ideas', await q(`SELECT state, CASE WHEN priority IS NULL THEN 'unjudged' ELSE priority END AS judged, COUNT(*) AS n, MIN(created_at) AS oldest FROM russell_candidates WHERE project_id IN (${marks}) GROUP BY 1, 2 ORDER BY n DESC`, projects));
  const { unjudgedGoalIdeas } = await import('../server/services/russell/loop.ts');
  const started = Date.now();
  const head = await unjudgedGoalIdeas(400).catch((error: unknown) => [{ id: `error: ${String((error as Error)?.message ?? error).slice(0, 200)}` }]);
  out('goal_queue', { ms: Date.now() - started, length: head.length, runIdeasInFirst40: head.slice(0, 40).filter((one) => projects.length && false).length });
  const ids = head.map((one) => one.id);
  const runSet = new Set((await q(`SELECT id FROM russell_candidates WHERE project_id IN (${marks})`, projects)).map((row) => String(row['id'])));
  out('goal_queue_head', await q(`SELECT c.id, c.project_id, c.state, c.priority, c.created_at, c.updated_at, SUBSTR(c.title, 1, 80) AS title FROM russell_candidates c WHERE c.id IN (${ids.slice(0, 30).map(() => '?').join(',') || "''"})`, ids.slice(0, 30)));
  out('goal_queue_positions', { firstRunIdeaAt: ids.findIndex((id) => runSet.has(id)), runIdeasInQueue: ids.filter((id) => runSet.has(id)).length, queueProjects: (await q(`SELECT COUNT(DISTINCT project_id) AS n FROM russell_candidates WHERE id IN (${ids.slice(0, 200).map(() => '?').join(',') || "''"})`, ids.slice(0, 200)))[0] });
}

/**
 * launching --run R: why a run's judged ideas do or do not become missions, read
 * only — each project's launchable ideas beside its research grant's slots
 * (`launchableByProject`, the reading the launch pass and the capacity reader
 * share), where the run's ideas fall in the launch window (`nextLaunchable`),
 * and the run's queued ideas that carry no compiled specification.
 */
async function launching(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  const out = (label: string, value: unknown) => console.log(`LAUNCHING ${label} ${JSON.stringify(value)}`);
  const q = (sql: string, params: SqlParam[] = []): Promise<Record<string, unknown>[]> => getDb().all<Record<string, unknown>>(sql, params).catch((error: unknown) => [{ error: String((error as Error)?.message ?? error).slice(0, 300) }] as Record<string, unknown>[]);
  const projects = (await listProjects()).filter((one) => one.name.startsWith(`Planning evaluation ${run} `)).map((one) => one.id);
  const runSet = new Set(projects);
  const marks = projects.map(() => '?').join(',') || "''";
  const loop = await import('../server/services/russell/loop.ts');
  const { researchMissionSlots } = await import('../server/services/russell/launch.ts');
  const byProject = await loop.launchableByProject().catch((error: unknown) => [{ error: String((error as Error)?.message ?? error).slice(0, 300) }] as unknown as Awaited<ReturnType<typeof loop.launchableByProject>>);
  const mine = byProject.filter((one) => runSet.has(one.projectId));
  out('brain_wide', { projects: byProject.length, waiting: byProject.reduce((n, one) => n + (one.waiting ?? 0), 0), free: byProject.reduce((n, one) => n + (one.free ?? 0), 0) });
  out('run_launchable', { projects: mine.length, waiting: mine.reduce((n, one) => n + one.waiting, 0), free: mine.reduce((n, one) => n + one.free, 0), noGrant: mine.filter((one) => !one.slots).length });
  const slots: Record<string, unknown>[] = [];
  for (const id of projects.slice(0, 30)) slots.push({ project: id, slots: await researchMissionSlots(id).catch((error: unknown) => ({ error: String((error as Error)?.message ?? error).slice(0, 200) })) });
  out('run_slots', slots);
  const window = await loop.nextLaunchable(200).catch(() => []);
  const ids = window.map((one) => one.candidateId);
  const owners = new Map((await q(`SELECT id, project_id FROM russell_candidates WHERE id IN (${ids.map(() => '?').join(',') || "''"})`, ids)).map((row) => [String(row['id']), String(row['project_id'])]));
  out('launch_window', { length: window.length, runIdeas: window.filter((one) => runSet.has(owners.get(one.candidateId) ?? '')).length, firstRunAt: window.findIndex((one) => runSet.has(owners.get(one.candidateId) ?? '')), fitting: window.filter((one) => one.fitsFreeSlot).length });
  out('run_queued', await q(`SELECT CASE WHEN judgment LIKE '%"missionSpec"%' THEN 'spec' ELSE 'no_spec' END AS spec, COUNT(*) AS n FROM russell_candidates WHERE project_id IN (${marks}) AND state = 'QUEUED' GROUP BY 1`, projects));
  out('run_missions', await q(`SELECT state, COUNT(*) AS n, MAX(created_at) AS last FROM russell_missions WHERE project_id IN (${marks}) GROUP BY 1`, projects));
  out('grants', await q(`SELECT project_id, purpose, state, max_concurrent FROM russell_goals WHERE project_id IN (${marks}) LIMIT 40`, projects));
  const since = new Date(Date.now() - 12 * 3_600_000).toISOString();
  out('missions_by_hour', await q(`SELECT SUBSTR(created_at, 1, 13) AS hour, COUNT(*) AS n, COUNT(DISTINCT project_id) AS projects FROM russell_missions WHERE created_at > ? GROUP BY 1 ORDER BY 1`, [since]));
  out('cycle', await q(`SELECT state, last_ran_at, lease_expires_at, SUBSTR(COALESCE(last_error, ''), 1, 1500) AS last_error FROM russell_cycle`));
  out('launch_events', await q(`SELECT event_type AS kind, COUNT(*) AS n, MAX(created_at) AS last FROM project_events WHERE created_at > ? AND (event_type LIKE '%LAUNCH%' OR event_type LIKE 'RUSSELL_MISSION%') GROUP BY 1 ORDER BY n DESC LIMIT 20`, [since]));
  out('run_events', await q(`SELECT event_type AS kind, COUNT(*) AS n, MAX(created_at) AS last FROM project_events WHERE project_id IN (${marks}) AND created_at > ? AND (event_type LIKE '%LAUNCH%' OR event_type LIKE '%MISSION%' OR event_type LIKE '%REFUS%' OR event_type LIKE '%PARK%') GROUP BY 1 ORDER BY n DESC LIMIT 20`, [...projects, since]));
}

/**
 * judge-one --run R: the experiment that settles why a run's ideas sit unjudged —
 * Brain's own judgment of the run's oldest unjudged idea, exactly as the tick's
 * judge pass makes it (`judgeCandidate`), with the archive read timed apart.
 * Judging spends nothing; it is the decision the tick would record.
 */
async function judgeOne(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  const projects = (await listProjects()).filter((one) => one.name.startsWith(`Planning evaluation ${run} `)).map((one) => one.id);
  const marks = projects.map(() => '?').join(',') || "''";
  const rows = await getDb().all<{ id: string; title: string }>(`SELECT id, title FROM russell_candidates WHERE project_id IN (${marks}) AND priority IS NULL AND state = 'CAPTURED' ORDER BY created_at LIMIT 1`, projects);
  if (!rows[0]) fail('no unjudged idea in this run');
  const { getCandidate } = await import('../server/repos/russellCandidates.ts');
  const { askArchive, judgeCandidate } = await import('../server/services/russell/planning.ts');
  const candidate = await getCandidate(rows[0].id);
  let t = Date.now();
  const archive = await askArchive(candidate!).catch((error: unknown) => ({ error: String((error as Error)?.message ?? error) }));
  console.log(`JUDGE archive ${JSON.stringify({ ms: Date.now() - t, claimsConsidered: (archive as { claimsConsidered?: number }).claimsConsidered ?? null, error: (archive as { error?: string }).error ?? null })}`);
  t = Date.now();
  const outcome = await judgeCandidate(rows[0].id).catch((error: unknown) => ({ error: String((error as Error)?.message ?? error) }));
  console.log(`JUDGE judged ${JSON.stringify({ id: rows[0].id, title: rows[0].title.slice(0, 100), ms: Date.now() - t, outcome })}`);
}

/**
 * judge-pass: one run of the tick's own 'judge-unjudged' goal loop, outside the
 * tick, timed per idea — the experiment that separates "the pass fails on the
 * head of its queue" from "the tick never executes the pass".
 */
async function judgePass(): Promise<void> {
  const loop = await import('../server/services/russell/loop.ts');
  const { judgeCandidate } = await import('../server/services/russell/planning.ts');
  const { databasePressure } = await import('../server/db/pressure.ts').catch(() => ({ databasePressure: () => ({ state: 'UNKNOWN' }) }));
  const pressure = (databasePressure as () => { state: string })().state;
  const goalMax = pressure === 'SHEDDING' ? loop.GOAL_JUDGMENTS_PER_TICK : loop.GOAL_JUDGMENTS_MAX_PER_TICK;
  let t = Date.now();
  const ideas = await loop.unjudgedGoalIdeas(goalMax);
  console.log(`PASS queue ${JSON.stringify({ pressure, goalMax, ideas: ideas.length, ms: Date.now() - t })}`);
  const started = Date.now();
  let judged = 0;
  for (const idea of ideas) {
    if (judged >= loop.GOAL_JUDGMENTS_PER_TICK && Date.now() - started >= loop.GOAL_JUDGING_BUDGET_MS) break;
    t = Date.now();
    const outcome = await judgeCandidate(idea.id).catch((error: unknown) => ({ threw: String((error as Error)?.message ?? error).slice(0, 200) }));
    console.log(`PASS idea ${JSON.stringify({ id: idea.id, ms: Date.now() - t, outcome })}`);
    judged += 1;
  }
  console.log(`PASS done ${JSON.stringify({ judged, ms: Date.now() - started })}`);
}

/**
 * focus --run R / unfocus: the owner's priority override (2026-11-26, "PRIORITY
 * OVERRIDE — BRAIN INTELLIGENCE COMPLETION MISSION"): every live goal outside
 * evaluation run R is paused so its bins stop taking research slots and model
 * capacity, through the ordinary pause decision (nothing cancelled; resuming
 * continues it). A goal owed to a customer is never paused. The decision is the
 * owner's, recorded as his with the instruction it came from; `unfocus` resumes
 * exactly the goals this paused, read from their own GOAL_PAUSED events.
 */
const FOCUS_REASON = "Paused by the owner's priority override of 2026-11-26 (Brain intelligence completion mission is priority #1; the backlog is deferred, not deleted). Executed by the mission's coordinating session; `planningEval unfocus` resumes it.";
async function focus(): Promise<void> {
  const run = safeId(flag('run'), '--run');
  const { pause } = await import('../server/services/goals/decide.ts');
  const admins = (await listUsers()).filter((user) => user.isBrainAdmin && !user.disabledAt && user.kind === 'PERSON');
  if (admins.length !== 1) fail(`the override is the owner's; found ${admins.length} enabled administrators`);
  const keep = new Set((await listProjects()).filter((one) => one.name.startsWith(`Planning evaluation ${run} `)).map((one) => one.id));
  let paused = 0;
  for (const goal of await listWorkstreams()) {
    if (goal.archivedAt || goal.cancelledAt || goal.pausedAt) continue;
    if (goal.projectId && keep.has(goal.projectId)) continue;
    if (goal.commitment === 'CUSTOMER') {
      console.log(`EVAL focus kept ${goal.id} (owed to a customer)`);
      continue;
    }
    if (!goal.target) continue;
    const r = await pause(goal.id, FOCUS_REASON, `person:${admins[0]!.id}`);
    console.log(`EVAL focus ${goal.id} ${r.ok ? 'paused' : `not paused: ${r.reason}`} ${goal.title.slice(0, 80)}`);
    if (r.ok) paused += 1;
  }
  console.log(`EVAL focus: ${paused} goal(s) paused; run ${run} keeps its capacity`);
}
async function unfocus(): Promise<void> {
  const { resume } = await import('../server/services/goals/decide.ts');
  const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
  let resumed = 0;
  for (const goal of await listWorkstreams()) {
    if (!goal.pausedAt || goal.archivedAt || goal.cancelledAt) continue;
    const events = await workstreamEventsOfKind(goal.id, 'GOAL_PAUSED', new Date(0).toISOString(), 5);
    if (!events[0] || !String(events[0].summary ?? '').startsWith("Paused by the owner's priority override of 2026-11-26")) continue;
    const r = await resume(goal.id, 'planning-evaluation:unfocus');
    console.log(`EVAL unfocus ${goal.id} ${r.ok ? 'resumed' : `not resumed: ${r.reason}`}`);
    if (r.ok) resumed += 1;
  }
  console.log(`EVAL unfocus: ${resumed} goal(s) resumed`);
}

console.log(`SERVING_REVISION ${process.env['BRAIN_REVISION'] ?? '<unstamped>'}`);
await initDatabase();
try {
  if (command === 'create') await create();
  else if (command === 'read') await read();
  else if (command === 'update') await update();
  else if (command === 'stall') await stall();
  else if (command === 'retire') await retire();
  else if (command === 'trace') await trace();
  else if (command === 'probe') await probe();
  else if (command === 'items') await items();
  else if (command === 'questions') await questions();
  else if (command === 'focus') await focus();
  else if (command === 'judging') await judging();
  else if (command === 'launching') await launching();
  else if (command === 'judge-one') await judgeOne();
  else if (command === 'judge-pass') await judgePass();
  else if (command === 'unfocus') await unfocus();
  else fail('command must be create | read | update | stall');
  console.log('PLANNING_EVAL: OK');
} finally {
  await closeDatabase();
}
