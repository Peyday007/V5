/**
 * The owner's conversation reads Brain's notices here (owner, 2026-11-13: "notify me DIRECTLY
 * IN THIS ORIGINAL CLAUDE CODE CONVERSATION").
 *
 * A scheduled task bound to the owner's Claude Code conversation calls `brain_owner_notices`
 * with the goal's project, announces each undelivered notice verbatim, and records it with
 * `brain_owner_notice_delivered`, so a notice is announced once however often the check runs.
 * Both are ordinary authorized operations on the project's own event log (invariant 28): read
 * needs `project:read`; recording delivery appends a receipt and needs `checkpoints:write`.
 */
import { withProjectExistence } from '../services/stateEngine.ts';
import { invalidInput, notFoundError } from './errors.ts';
import { READ_ONLY, MUTATING, authorize, requiredString, type McpTool } from './toolkit.ts';

const noticesTool: McpTool = {
  name: 'brain_owner_notices',
  title: 'Owner notices waiting to be announced',
  description:
    "Notices Brain recorded for the owner and not yet announced in the owner's conversation: a cash goal's plan that " +
    'passed every evidence and feasibility requirement (kind PLAN_READY, text beginning with its completion header), and ' +
    'a verified self-improvement (kind IMPROVEMENT). Each carries the exact text to announce. Empty when nothing qualified.',
  inputSchema: {
    type: 'object',
    properties: { project_id: { type: 'string', description: "The goal's project id." } },
    required: ['project_id'],
    additionalProperties: false,
  },
  annotations: { title: 'Owner notices', ...READ_ONLY },
  run: async (args, { principal }) => {
    const projectId = requiredString(args, 'project_id');
    await authorize(principal, projectId, 'READ', 'project:read');
    const { undeliveredOwnerNotices } = await import('../services/ownerNotices.ts');
    const notices = await withProjectExistence(projectId, () => undeliveredOwnerNotices([projectId]));
    // The coordinator's notices record that the owner's delivery task read them (SUBMITTED): a receipt of the read,
    // so a read with no delivery receipt afterwards is UNKNOWN rather than assumed delivered (§129, invariant 26).
    const { markOwnerNoticesOffered } = await import('../services/ownerNotices.ts');
    await markOwnerNoticesOffered(notices, `${principal.type}:${principal.id}`).catch(() => undefined);
    return {
      projectId,
      value: { notices: notices.map((n) => ({ noticeId: n.noticeId, kind: n.kind, readyAt: n.readyAt, subject: n.subject, text: n.text })) },
    };
  },
};

const deliveredTool: McpTool = {
  name: 'brain_owner_notice_delivered',
  title: 'Record that a notice was announced',
  description:
    "Record that an owner notice was announced in the owner's conversation, so it is never announced twice. Idempotent.",
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'string' },
      notice_id: { type: 'string', description: 'The noticeId from brain_owner_notices.' },
      where: { type: 'string', description: 'Where it was announced, e.g. the Claude Code session id.' },
      status: { type: 'string', enum: ['DELIVERED', 'FAILED'], description: 'DELIVERED (default) once announced; FAILED when it could not be announced.' },
      reason: { type: 'string', description: 'FAILED: why it could not be announced.' },
    },
    required: ['project_id', 'notice_id', 'where'],
    additionalProperties: false,
  },
  annotations: { title: 'Record a notice announced', ...MUTATING },
  run: async (args, { principal }) => {
    const projectId = requiredString(args, 'project_id');
    await authorize(principal, projectId, 'WRITE', 'checkpoints:write');
    const noticeId = requiredString(args, 'notice_id');
    if (!/^(plan-ready|owner-improvement|ops-report|coord-report|coord-escalation)\.[A-Za-z0-9_.:-]{1,140}$/.test(noticeId)) throw invalidInput('notice_id is not an owner notice id.');
    const { readOwnerNotice, markOwnerNoticeDelivered, markOwnerNoticeFailed } = await import('../services/ownerNotices.ts');
    const notice = await readOwnerNotice(noticeId);
    // A notice in another project is answered exactly as one that does not exist (invariant 30).
    if (!notice || notice.projectId !== projectId) throw notFoundError();
    if (args['status'] === 'FAILED') {
      const failed = await markOwnerNoticeFailed({ noticeId, reportedBy: `${principal.type}:${principal.id}`, reason: String(args['reason'] ?? 'no reason given') });
      return { projectId, value: { noticeId, deliveredAt: failed?.deliveredAt ?? null, failedAt: failed?.failedAt ?? null } };
    }
    const done = await markOwnerNoticeDelivered({ noticeId, deliveredBy: `${principal.type}:${principal.id}`, where: requiredString(args, 'where') });
    return { projectId, value: { noticeId, deliveredAt: done?.deliveredAt ?? null } };
  },
};

/**
 * The latest saved hourly report on demand, read-only. It never builds a report and never marks anything read or
 * delivered: it serves what is recorded with its age and delivery state, and where this hour's generation stands, so
 * a reader can tell "late" from "failed" from "recorded but not yet delivered" without a second, expensive read.
 */
const latestReportTool: McpTool = {
  name: 'brain_owner_latest_report',
  title: "The latest saved hourly report",
  description:
    "The latest recorded hourly operations report(s) for the goal's project, delivered or not, from stored rows only: " +
    'each with when it was recorded, its age, when it was delivered, and the sections it could not read. Also where the ' +
    "current hour's report stands: recorded or not, generating since, last failure, next retry, and when this process booted. " +
    'Cheap: it reads saved rows and never builds or re-reads a report.',
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'string', description: "The goal's project id." },
      limit: { type: 'number', description: 'How many recent reports (1-24, default 1).' },
    },
    required: ['project_id'],
    additionalProperties: false,
  },
  annotations: { title: 'Latest saved report', ...READ_ONLY },
  run: async (args, { principal }) => {
    const projectId = requiredString(args, 'project_id');
    await authorize(principal, projectId, 'READ', 'project:read');
    const raw = args['limit'];
    if (raw !== undefined && (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 24)) throw invalidInput('limit must be an integer from 1 to 24');
    const { recordedReportsFor, reportGenerationStatus } = await import('../services/operator/operationsReport.ts');
    const reports = await withProjectExistence(projectId, () => recordedReportsFor(projectId, typeof raw === 'number' ? raw : 1));
    const generation = await reportGenerationStatus();
    return { projectId, value: { reports, generation } };
  },
};

export const OWNER_NOTICE_TOOLS: readonly McpTool[] = [noticesTool, deliveredTool, latestReportTool];
