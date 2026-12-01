/**
 * The shared coordinator's door (§129): the owner — or any team — asks about either glass ball or the whole operation
 * here and is answered from the same records the owner report reads. Every action is an ordinary authorized operation
 * on the owner's anchor project (invariant 28): reading needs `project:read`; posting a team status or setting the
 * cadence appends a row and needs `checkpoints:write`. A project other than the anchor is answered exactly as one that
 * does not exist (invariant 30).
 */
import { invalidInput, notFoundError } from './errors.ts';
import { MUTATING, authorize, optionalString, requiredString, type McpTool } from './toolkit.ts';

async function anchorFor(projectId: string): Promise<string> {
  const { coordinatorAnchor } = await import('../services/coordinator/coordinator.ts');
  const anchor = await coordinatorAnchor();
  if (!anchor || anchor !== projectId) throw notFoundError();
  return anchor;
}

const coordinatorTool: McpTool = {
  name: 'brain_coordinator',
  title: 'Shared coordinator: status, report, audit, cadence, team status',
  description:
    'The one coordinated account of the planning and research glass balls, the individual commercial goals (each under its own terms) ' +
    'and the support systems, derived afresh from Brain\'s own rows. Actions: "status" (optionally objective PLANNING | RESEARCH | ' +
    'COMMERCIAL | SUPPORT) — workflows running/waiting/stalled, verified progress, open problems with their responsible owner and stage, ' +
    'next transitions, timelines with their basis, unknowns; "report" — the latest owner report and its delivery state; "audit" — every ' +
    'finding with evidence, route and lifecycle, conflicts, ignored duplicate or out-of-order events, refused claims; "finding" (key) — one ' +
    'finding and its whole failure-memory chain; "set_cadence" (interval_minutes, e.g. 30 or 60) — the owner\'s reporting interval; ' +
    '"post_status" (event, schema coordination.status/v1) — a team reports status or a finding through the versioned interface.',
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'string', description: "The owner's project (the one brain_owner_notices reads)." },
      action: { type: 'string', enum: ['status', 'report', 'audit', 'finding', 'set_cadence', 'post_status'] },
      objective: { type: 'string', description: 'status: PLANNING, RESEARCH, COMMERCIAL or SUPPORT; omit for the whole operation.' },
      key: { type: 'string', description: 'finding: the finding key from status or audit.' },
      interval_minutes: { type: 'integer', description: 'set_cadence: 15-1440 minutes (30 = every half hour, 60 = hourly).' },
      basis: { type: 'string', description: "set_cadence: the owner's words asking for it." },
      event: { type: 'object', description: 'post_status: a coordination.status/v1 event.' },
    },
    required: ['project_id', 'action'],
    additionalProperties: false,
  },
  annotations: { title: 'Shared coordinator', ...MUTATING, idempotentHint: true },
  run: async (args, { principal }) => {
    const projectId = requiredString(args, 'project_id');
    const action = requiredString(args, 'action');
    const svc = await import('../services/coordinator/coordinator.ts');
    if (action === 'status' || action === 'report' || action === 'audit' || action === 'finding') {
      await authorize(principal, projectId, 'READ', 'project:read');
      const anchor = await anchorFor(projectId);
      if (action === 'status') return { projectId, value: { status: await svc.coordinatorStatus({ objective: optionalString(args, 'objective') }) } };
      if (action === 'report') return { projectId, value: { report: await svc.latestReport(anchor) } };
      if (action === 'audit') return { projectId, value: { audit: await svc.coordinatorAudit() } };
      const found = await svc.coordinatorFinding(requiredString(args, 'key'));
      if (!found) throw notFoundError();
      return { projectId, value: { finding: found } };
    }
    if (action === 'set_cadence' || action === 'post_status') {
      await authorize(principal, projectId, 'WRITE', 'checkpoints:write');
      await anchorFor(projectId);
      const by = `${principal.type}:${principal.id}`;
      if (action === 'set_cadence') {
        const r = await svc.setCadence({ intervalMinutes: args['interval_minutes'], setBy: by, basis: optionalString(args, 'basis') ?? 'set through brain_coordinator' });
        if ('refused' in r) throw invalidInput(r.refused);
        return { projectId, value: { cadence: r.cadence, deliveryCron: r.deliveryCron, deliveryAction: r.deliveryAction } };
      }
      const r = await svc.postTeamStatus(args['event'], by);
      if ('refused' in r) throw invalidInput(`status refused: ${r.refused.join('; ')}`);
      return { projectId, value: { stored: r.stored, duplicate: r.duplicate, eventId: r.event.eventId } };
    }
    throw invalidInput('action must be status, report, audit, finding, set_cadence or post_status');
  },
};

export const COORDINATOR_TOOLS: readonly McpTool[] = [coordinatorTool];
