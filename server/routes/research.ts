/**
 * Staged research over HTTP.
 *
 * Starting a job returns immediately with the orchestration; the work happens on
 * the queue and the browser watches it over SSE. That split is deliberate: a
 * research assignment takes minutes to hours, and a request that waited for it
 * would time out somewhere in between and leave the user with no idea whether
 * their quota had been spent.
 *
 * Two readiness questions are answered separately, because they have different
 * answers and different remedies: whether the orchestration engine can run
 * (always), and whether the research worker on this machine can actually execute
 * a job (ask the probe). Collapsing them would be the "it says connected" lie
 * this whole checkpoint exists to avoid.
 */
import { Router } from 'express';
import type { Response } from 'express';
import { getProvider, listProviderStatuses } from '../providers/index.ts';
import { antigravityStatus } from '../providers/antigravity/runtime.ts';
import { getDocument } from '../repos/documents.ts';
import { getAudit } from '../repos/audits.ts';
import { getRun } from '../repos/runs.ts';
import {
  getOrchestration,
  getOrchestrationLineage,
  listClaims,
  listFragments,
  listOrchestrationsByLayer,
  listOrchestrationsByProject,
  listPasses,
  currentFragments,
} from '../repos/research.ts';
import { buildPlan } from '../services/planner.ts';
import {
  cancelArchiveImport,
  importReport,
  resumeArchiveImport,
  retryFailedFiles,
} from '../services/archive/import.ts';
import { summarize } from '../services/research/sources.ts';
import { startResearch } from '../services/research/orchestrator.ts';
import {
  cancelResearch,
  enqueueResearch,
  isRunning,
  onResearchProgress,
  researchQueueDepth,
  resumeRefusal,
  resumeResearch,
} from '../services/research/queue.ts';
import { applyReviewDecisions, buildReview } from '../services/research/review.ts';
import { progressSnapshot } from '../services/research/progress.ts';
import { getConnection, listJobs } from '../repos/jobs.ts';
import { ocrStatus } from '../services/documents/ocr.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID } from '../domain/systemCommercialScope.ts';
import {
  badRequest,
  bodyOf,
  conflict,
  handler,
  notFound,
  optionalBoolean,
  optionalString,
  optionalStringArray,
  pathId,
  requireImportJob,
  requireLayer,
  requireOrchestration,
  requirePerson,
  requireProject,
  requiredString,
  withRequestContext,
} from './helpers.ts';
import { decideProjectAccess } from '../services/identity/policy.ts';
import { createResearchGoal, getGoal, revokeGoal } from '../repos/russellAuthority.ts';
import { goalBudgetViewFor, listGoalBudgetViews } from '../services/research/goalBudgetView.ts';
import { researchIntelligenceView } from '../services/research/intelligence/view.ts';
import { researchOverview } from '../services/research/overview.ts';

/** A body field that has to be an object before it can be read as one. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const researchRouter = Router();

/** Everything one research job is, in the shape the UI renders. */
async function orchestrationView(orchestrationId: string) {
  // Authorizing here rather than in each caller: this is the shared reader for
  // almost every research route, and a research run is addressed by its own id
  // with no project anywhere in the path.
  const orchestration = await requireOrchestration(orchestrationId);

  const fragments = await listFragments(orchestration.id);
  const live = await currentFragments(orchestration.id);
  const claims = await listClaims(orchestration.id);
  const passes = await listPasses(orchestration.id);

  const byStatus: Record<string, number> = {};
  for (const fragment of live) byStatus[fragment.status] = (byStatus[fragment.status] ?? 0) + 1;

  return {
    orchestration,
    running: isRunning(orchestration.id),
    fragments: live,
    // Every attempt, so the failure history is visible rather than implied.
    attempts: fragments,
    passes,
    claims,
    ledger: summarize(claims),
    fragmentsByStatus: byStatus,
    synthesisReady:
      live.length > 0 && live.every((fragment) =>
        ['ACCEPTED', 'REJECTED', 'CANCELLED', 'NEEDS_HUMAN'].includes(fragment.status),
      ) && live.some((fragment) => fragment.status === 'ACCEPTED'),
    document: orchestration.documentId ? await getDocument(orchestration.documentId) : null,
    audit: orchestration.auditId ? await getAudit(orchestration.auditId) : null,
    run: await getRun(orchestration.runId),
    lineage: await getOrchestrationLineage(orchestration.id),
    jobs: await listJobs(orchestration.id),
    // The whole picture, read from persisted state rather than accumulated in
    // the browser: a panel that survives a refresh, a reconnect and a restart.
    progress: await progressSnapshot(orchestration.id),
  };
}

/**
 * Can research actually run here?
 *
 * The orchestration engine and the worker are reported separately, and the
 * worker's answer comes from the live probe rather than from a stored flag.
 */
researchRouter.get(
  '/research/readiness',
  handler(async () => {
    const probe = antigravityStatus();
    return {
      orchestration: {
        ready: true,
        queueDepth: researchQueueDepth(),
        detail:
          'The staged research engine is available: fragments, evidence gate, synthesis and audit ' +
          'all run locally against whichever provider is selected.',
      },
      worker: probe.status,
      providers: listProviderStatuses(),
      // Three subsystems, three separate answers. Running the engine against a
      // scripted provider proves the engine and proves nothing at all about the
      // tool on this machine, so the two are never reported as one number.
      subsystems: await subsystemStatus(),
    };
  }),
);

/**
 * What actually works here, said as three separate facts.
 *
 * The research engine can be READY while the real worker is UNVERIFIED, and
 * that is the ordinary state of a machine that has not run a live job yet. A
 * single "research: ready" would be true of the engine and false of the thing
 * the user cares about, so the two never share a status.
 */
async function subsystemStatus(): Promise<{
  researchEngine: { status: string; detail: string };
  archiveIngestion: { status: string; detail: string };
  realAntigravityWorker: { status: string; detail: string };
}> {
  const probe = antigravityStatus().status;
  const connection = await getConnection('antigravity');
  const ocr = ocrStatus();

  return {
    researchEngine: {
      status: 'READY',
      detail:
        'Fragmentation, the evidence gate, repair, reconciliation, synthesis and the audit all run ' +
        'locally and are covered by the test suite.',
    },
    archiveIngestion: {
      status: ocr.available ? 'READY' : 'INCOMPLETE',
      detail: ocr.available
        ? 'Folders of mixed documents are imported, extracted, classified and reconciled, and ' +
          'scanned pages can be read here.'
        : 'Import, extraction and classification work. Scanned pages cannot be read on this ' +
          'machine, so a scanned document is reported unreadable rather than treated as empty.',
    },
    realAntigravityWorker: {
      status: connection?.verifiedRunAt
        ? 'VERIFIED'
        : probe.installed && probe.authenticated && probe.automationReady
          ? 'UNVERIFIED'
          : 'BLOCKED',
      detail: connection?.verifiedRunAt
        ? `A real job ran here on ${connection.verifiedRunAt}. ${connection.verifiedRunDetail ?? ''}`.trim()
        : probe.installed && probe.authenticated && probe.automationReady
          ? 'The tool is installed, signed in and drivable, but no real job has run here yet. ' +
            'Press Test Connection, or start a real assignment — nothing else makes this VERIFIED.'
          : probe.message,
    },
  };
}

researchRouter.get(
  '/layers/:layerId/research',
  handler(async (req) => {
    const layer = await requireLayer(pathId(req, 'layerId'));
    return { orchestrations: await listOrchestrationsByLayer(layer.id) };
  }),
);

researchRouter.get(
  '/projects/:projectId/research',
  handler(async (req) => {
    const project = await requireProject(pathId(req, 'projectId'));
    return {
      orchestrations: await listOrchestrationsByProject(project.id),
      queueDepth: researchQueueDepth(),
    };
  }),
);

/**
 * Start an assignment.
 *
 * Returns as soon as the job is queued. The provider is checked first, so an
 * unusable worker is refused here with the reason rather than failing three
 * minutes later inside a pass.
 */
researchRouter.post(
  '/layers/:layerId/research',
  handler(async (req) => {
    const layer = await requireLayer(pathId(req, 'layerId'));
    if (layer.projectId === SYSTEM_COMMERCIAL_PROJECT_ID) throw notFound('No such layer.');
    const body = bodyOf(req);
    const assignment = requiredString(body['assignment'], 'assignment');
    const title = optionalString(body['title'], 'title');
    const providerName = optionalString(body['provider'], 'provider');
    const model = optionalString(body['model'], 'model');
    const targetVersion = optionalString(body['targetVersion'], 'targetVersion');

    const provider = getProvider(providerName);
    const status = provider.getStatus();
    if (!status.capabilities.research || !status.available) {
      throw badRequest(`${provider.name} cannot run research right now: ${status.reason}`);
    }
    if (status.placeholder) {
      // Refused here rather than three passes in: the run would fail anyway, and
      // the useful thing to say is what the user has to set up, not that some
      // pass returned unparseable text.
      throw badRequest(
        `${provider.name} returns placeholder content, not research, so a staged research run ` +
          'against it would produce a report with invented citations. Connect a research worker ' +
          'and select it, or use COPY PROMPT and run the assignment yourself.',
      );
    }

    // Research costs the user's allowance and their afternoon, so the default
    // is to plan it, show the plan, and wait. Passing review: false is a
    // deliberate choice to skip that, not an accident of omission.
    const requireApproval = optionalBoolean(body['review'], 'review') ?? true;

    const orchestration = await startResearch({
      layerId: layer.id,
      assignment,
      requireApproval,
      ...(title ? { title } : {}),
      ...(providerName ? { providerName } : {}),
      ...(model ? { model } : {}),
      ...(targetVersion ? { targetVersion } : {}),
    });
    void enqueueResearch(orchestration.id);

    return { ...await orchestrationView(orchestration.id), plan: await buildPlan(layer.projectId) };
  }),
);

researchRouter.get(
  '/research/:orchestrationId',
  handler((req) => orchestrationView(pathId(req, 'orchestrationId'))),
);

/**
 * What Brain currently thinks the research is trying to answer, and where it is.
 *
 * Deliberately a separate address from the orchestration view rather than more
 * fields on it: this is the *mental* state — the reading of the objective, the
 * decisive unknowns, what changed the plan and why, whether a person is genuinely
 * needed — and the orchestration view is the *workflow* state. A page showing
 * one when it meant the other is §29's status-contradicting-the-control defect,
 * and keeping them apart is how the two stay legible.
 *
 * Read-only, and that is asserted rather than intended: nothing under
 * `researchIntelligenceView` enqueues, claims, cancels, reprioritises, moves a
 * disposition or writes a revision. `requireOrchestration` authorizes against
 * the project through the same resolver every other research route uses, so a
 * caller who may not have this packet gets the same 404 a missing one gives.
 */
researchRouter.get(
  '/research/:orchestrationId/intelligence',
  handler(async (req) =>
    researchIntelligenceView(await requireOrchestration(pathId(req, 'orchestrationId'))),
  ),
);

/**
 * What Brain proposes to do, before anything is spent doing it.
 *
 * The goal as it was understood, what the archive already answers, what is
 * stale or contradicted, the genuine gaps, the fragments planned for them and
 * the jobs they would be bundled into.
 */
researchRouter.get(
  '/research/:orchestrationId/review',
  handler(async (req) => {
    const orchestrationId = (await requireOrchestration(pathId(req, 'orchestrationId'))).id;
    return buildReview(orchestrationId);
  }),
);

/**
 * Approve the plan, or change it.
 *
 * Corrections are applied first and the plan is re-derived around them, so what
 * is approved is what will actually run. Approving is what releases the run;
 * until then nothing has been spent.
 */
researchRouter.post(
  '/research/:orchestrationId/review',
  handler(async (req) => {
    const orchestration = await requireOrchestration(pathId(req, 'orchestrationId'));
    if (orchestration.projectId === SYSTEM_COMMERCIAL_PROJECT_ID) throw notFound(`No research run with id ${orchestration.id}.`);
    const orchestrationId = orchestration.id;
    const body = bodyOf(req);

    const outcome = await applyReviewDecisions(orchestrationId, {
      ...(isRecord(body['boundary']) ? { boundary: body['boundary'] as never } : {}),
      ...(Array.isArray(body['addRequirements'])
        ? { addRequirements: body['addRequirements'] as never }
        : {}),
      ...(optionalStringArray(body['removeFragments'], 'removeFragments')
        ? { removeFragments: optionalStringArray(body['removeFragments'], 'removeFragments')! }
        : {}),
      ...(optionalStringArray(body['supersedeClaims'], 'supersedeClaims')
        ? { supersedeClaims: optionalStringArray(body['supersedeClaims'], 'supersedeClaims')! }
        : {}),
      ...(optionalStringArray(body['forceReverify'], 'forceReverify')
        ? { forceReverify: optionalStringArray(body['forceReverify'], 'forceReverify')! }
        : {}),
      ...(optionalBoolean(body['approve'], 'approve') === undefined
        ? {}
        : { approve: optionalBoolean(body['approve'], 'approve')! }),
      ...(optionalBoolean(body['autoApprove'], 'autoApprove') === undefined
        ? {}
        : { autoApprove: optionalBoolean(body['autoApprove'], 'autoApprove')! }),
      ...(optionalString(body['note'], 'note') ? { note: optionalString(body['note'], 'note')! } : {}),
    });

    // Approval is what starts the work. Everything else only changes the plan.
    const approved = await getOrchestration(orchestrationId);
    if (approved && approved.approvedAt !== null && approved.status === 'AWAITING_APPROVAL') {
      void enqueueResearch(orchestrationId);
    }
    return outcome;
  }),
);

/** One fragment in full: its brief, its attempts, its claims and its verdict. */
researchRouter.get(
  '/research/:orchestrationId/fragments/:fragmentId',
  handler(async (req) => {
    const orchestrationId = (await requireOrchestration(pathId(req, 'orchestrationId'))).id;
    const fragmentId = pathId(req, 'fragmentId');
    const fragment = (await listFragments(orchestrationId)).find((entry) => entry.id === fragmentId);
    if (!fragment) throw notFound(`No fragment ${fragmentId} in this research run.`);
    const claims = (await listClaims(orchestrationId)).filter((claim) => claim.fragmentId === fragment.id);
    return {
      fragment,
      attempts: (await listFragments(orchestrationId)).filter(
        (entry) => entry.fragmentKey === fragment.fragmentKey,
      ),
      claims,
      ledger: summarize(claims),
      passes: (await listPasses(orchestrationId)).filter((pass) => pass.fragmentId === fragment.id),
    };
  }),
);

researchRouter.post(
  '/research/:orchestrationId/cancel',
  handler(async (req) => {
    const orchestrationId = (await requireOrchestration(pathId(req, 'orchestrationId'))).id;
    const reason = optionalString(bodyOf(req)['reason'], 'reason') ?? 'Cancelled from the browser.';
    const cancelled = await cancelResearch(orchestrationId, reason);
    if (!cancelled) throw notFound(`No research run with id ${orchestrationId}.`);
    return orchestrationView(orchestrationId);
  }),
);

/** Continue an interrupted or repairable job without re-running completed work. */
researchRouter.post(
  '/research/:orchestrationId/resume',
  handler(async (req) => {
    const orchestration = await requireOrchestration(pathId(req, 'orchestrationId'));
    if (orchestration.projectId === SYSTEM_COMMERCIAL_PROJECT_ID) throw notFound(`No research run with id ${orchestration.id}.`);
    const orchestrationId = orchestration.id;
    const refusal = resumeRefusal(orchestration);
    if (refusal) throw conflict(refusal);
    resumeResearch(orchestrationId).catch((error: unknown) => {
      console.error(`Resuming research run ${orchestrationId} failed:`, error instanceof Error ? error.message : error);
    });
    return orchestrationView(orchestrationId);
  }),
);

// ---------------------------------------------------------------------------
// Archive imports
//
// Mounted here rather than under /projects because the job outlives the request
// that started it: it is addressed by its own id from then on.
// ---------------------------------------------------------------------------

researchRouter.get(
  '/imports/:jobId',
  handler(async (req) => {
    const job = await requireImportJob(pathId(req, 'jobId'));
    const report = await importReport(job.id);
    if (!report) throw notFound(`No import job with id "${job.id}".`);
    return report;
  }),
);

researchRouter.post(
  '/imports/:jobId/resume',
  handler(async (req) => {
    const jobId = (await requireImportJob(pathId(req, 'jobId'))).id;
    void resumeArchiveImport(jobId);
    return importReport(jobId);
  }),
);

researchRouter.post(
  '/imports/:jobId/cancel',
  handler(async (req) => {
    const jobId = (await requireImportJob(pathId(req, 'jobId'))).id;
    const reason = optionalString(bodyOf(req)['reason'], 'reason') ?? 'Cancelled from the browser.';
    const cancelled = await cancelArchiveImport(jobId, reason);
    if (!cancelled) throw notFound(`No import job with id ${jobId}.`);
    return importReport(jobId);
  }),
);

/** Try the files that failed, and only those. */
researchRouter.post(
  '/imports/:jobId/retry',
  handler(async (req) => {
    const jobId = (await requireImportJob(pathId(req, 'jobId'))).id;
    void retryFailedFiles(jobId);
    return importReport(jobId);
  }),
);

function sseSend(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Live progress for one job.
 *
 * The current state is sent immediately on connect, so a browser that arrives
 * late — or reconnects — sees where the work is rather than waiting for the next
 * pass to start.
 */
researchRouter.get(
  '/research/:orchestrationId/stream',
  withRequestContext(async (req, res: Response) => {
  const orchestrationId = String(req.params['orchestrationId'] ?? '');
  // Authorized before a single header is written. After `text/event-stream`
  // there is no status code left to send, so a refusal would have to be
  // delivered as a successful subscription that immediately says no — which is
  // a subscription an unauthorized caller nonetheless holds open.
  try {
    await requireOrchestration(orchestrationId);
  } catch (error) {
    const status = typeof (error as { status?: unknown }).status === 'number'
      ? (error as { status: number }).status
      : 500;
    res.status(status).json({
      error: error instanceof Error ? error.message : 'No research run with that id.',
    });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  sseSend(res, 'state', await orchestrationView(orchestrationId));

  const unsubscribe = onResearchProgress(orchestrationId, async (progress) => {
    sseSend(res, 'progress', progress);
    // The state travels with each step: the panel stays correct without polling.
    sseSend(res, 'state', await orchestrationView(orchestrationId));
  });

  // A long research job outlives most proxies' idle timeouts.
  const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 15_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
    res.end();
  });
  }),
);

/*
 * Research goals: the budgets a person opens for bounded research.
 *
 * A goal's ceilings are derived into one stopping sentence by
 * `goalBudgetView.ts`; nothing here decides them. Reads are for any member who
 * may read the project, and opening or revoking one is ADMIN — asked of the
 * policy module directly, because the path-derived level for a POST under a
 * project is WRITE. A worker is refused by type, and a goal that is absent, in
 * another project, or not a research goal is one 404 with one body.
 */
const RESEARCH_GOAL_FIELDS = new Set(['name', 'maxPackets', 'maxFragments', 'deadline', 'assignment', 'layerId']);
const REFUSED_MONEY_FIELDS = new Set([
  'externalSpendCents',
  'paidOveragesEnabled',
  'maxExternalSpend',
  'paidOverages',
]);

async function requireProjectAdmin(projectId: string): Promise<{ projectId: string; userId: string }> {
  const principal = requirePerson();
  const project = await requireProject(projectId);
  if (!decideProjectAccess(principal, project.id, 'ADMIN').allowed) throw notFound('No project with that id.');
  return { projectId: project.id, userId: principal.id };
}

function wholeNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw badRequest(`"${field}" is required and must be a positive whole number.`);
  }
  return value;
}

/**
 * The Research destination's one reading: goals, their budgets, the packets
 * under each and what came back, every packet placed in one of six plain kinds.
 * Person-only for the reason `/research-goals` is: a budget is a person's
 * decision about their own project. See `services/research/overview.ts`.
 */
researchRouter.get(
  '/projects/:projectId/research/overview',
  handler(async (req) => {
    requirePerson();
    const project = await requireProject(pathId(req, 'projectId'));
    return { overview: await researchOverview(project.id) };
  }),
);

researchRouter.get(
  '/projects/:projectId/research-goals',
  handler(async (req) => {
    requirePerson();
    const project = await requireProject(pathId(req, 'projectId'));
    return { goals: await listGoalBudgetViews(project.id) };
  }),
);

researchRouter.post(
  '/projects/:projectId/research-goals',
  handler(async (req) => {
    const { projectId, userId } = await requireProjectAdmin(pathId(req, 'projectId'));
    const body = bodyOf(req);
    for (const key of Object.keys(body)) {
      if (REFUSED_MONEY_FIELDS.has(key)) {
        throw badRequest(`"${key}" is refused: a research goal cannot carry external spend or paid overages.`);
      }
      if (!RESEARCH_GOAL_FIELDS.has(key)) throw badRequest(`"${key}" is not a field a research goal takes.`);
    }
    const name = requiredString(body['name'], 'name');
    const maxPackets = wholeNumber(body['maxPackets'], 'maxPackets');
    const maxFragments = wholeNumber(body['maxFragments'], 'maxFragments');
    const deadline = requiredString(body['deadline'], 'deadline');
    // What the goal researches, and where it files. Both or neither: with both,
    // Brain continues the goal on its own inside the ceilings; with neither, a
    // person starts each packet. Which layer is checked against this project.
    const assignment = body['assignment'] === undefined ? null : requiredString(body['assignment'], 'assignment');
    const layerId = body['layerId'] === undefined ? null : requiredString(body['layerId'], 'layerId');
    let goalId: string;
    try {
      const goal = await createResearchGoal({
        projectId,
        ownerUserId: userId,
        createdByUserId: userId,
        name,
        maxPackets,
        maxFragments,
        deadline,
        researchAssignment: assignment,
        researchLayerId: layerId,
      });
      goalId = goal.id;
    } catch (error) {
      throw badRequest(error instanceof Error ? error.message : 'The research goal could not be opened.');
    }
    const view = await goalBudgetViewFor(goalId);
    return { goal: view };
  }),
);

researchRouter.post(
  '/projects/:projectId/research-goals/:goalId/revoke',
  handler(async (req) => {
    const { projectId, userId } = await requireProjectAdmin(pathId(req, 'projectId'));
    const goal = await getGoal(pathId(req, 'goalId'));
    if (!goal || goal.projectId !== projectId || goal.purpose !== 'RESEARCH_GOAL') {
      throw notFound('No research goal with that id.');
    }
    const reason = optionalString(bodyOf(req)['reason'], 'reason') ?? 'Revoked by a person.';
    if (!(await revokeGoal({ goalId: goal.id, actorUserId: userId, reason }))) {
      throw conflict('This research goal is no longer live, so there is nothing to revoke.');
    }
    return { goal: await goalBudgetViewFor(goal.id) };
  }),
);
