/**
 * The instruction-fidelity control plane as MCP tools (§128). Same array as every other tool (`tools.ts`), same
 * authorization: reading needs `project:read` on a project the caller names, proposing a requirement needs
 * `operator:act` on it. There is deliberately no tool that creates or supersedes an OWNER intent: only an owner
 * instruction does, through the preserved owner release files the registry pins (`services/intent/gate.ts`).
 */
import { MUTATING, READ_ONLY, authorize, requiredString, type McpTool } from './toolkit.ts';
import { invalidInput } from './errors.ts';
import { REQUIREMENT_CLASSES, type Claim, type RequirementProposal } from '../domain/instructionFidelity.ts';

const PROJECT_ID = { type: 'string', description: 'A project you can read; the intents are Brain-wide, the authorization is per project.' };

const statusTool: McpTool = {
  name: 'brain_intent_status',
  title: 'Governing owner intent',
  description:
    'The owner intents that govern planning, research and engineering: id, version, digest, the owner\'s exact words, ' +
    'superseded versions, every requirement with its provenance and validity, every artifact bound to an intent with ' +
    'whether it is current or stale (and why), and the conflicts. Read it before claiming any outcome.',
  inputSchema: { type: 'object', properties: { project_id: PROJECT_ID }, required: ['project_id'], additionalProperties: false },
  annotations: { ...READ_ONLY, title: 'Governing owner intent' },
  async run(args, { principal }) {
    const projectId = requiredString(args, 'project_id');
    await authorize(principal, projectId, 'READ', 'project:read');
    const { fidelityStatus } = await import('../services/intent/gate.ts');
    return { projectId, value: (await fidelityStatus()) as unknown as Record<string, unknown> };
  },
};

const proposeTool: McpTool = {
  name: 'brain_intent_propose_requirement',
  title: 'Propose a requirement from an owner intent',
  description:
    'Propose one requirement derived from a governing owner intent. Brain validates its provenance and keeps it either ' +
    'way: OWNER only when the statement is the owner\'s words verbatim; DERIVED with a verbatim quotation and a ' +
    'derivation; HISTORICAL and EXAMPLE are recorded but never govern. A value it imposes must be stated, un-negated, ' +
    'in its quotation, and no forbidden proxy may be imposed. A refusal names the policy and where the repair goes.',
  inputSchema: {
    type: 'object',
    properties: {
      project_id: PROJECT_ID,
      requirement_id: { type: 'string' },
      intent_id: { type: 'string' },
      intent_version: { type: 'integer' },
      classification: { type: 'string', enum: [...REQUIREMENT_CLASSES] },
      statement: { type: 'string' },
      quotation: { type: 'string', description: 'The owner\'s words it rests on, verbatim.' },
      derivation: { type: 'string' },
      acceptance_evidence: { type: 'string' },
      forbidden_substitutes: { type: 'array', items: { type: 'string' } },
      affected_components: { type: 'array', items: { type: 'string' } },
      criterion: { type: 'object', description: '{ subject, kind, metric?, value?, placeholder?, sourceGoalId? }' },
      goal_id: { type: 'string' },
    },
    required: ['project_id', 'requirement_id', 'intent_id', 'intent_version', 'classification', 'statement', 'acceptance_evidence'],
    additionalProperties: false,
  },
  annotations: { ...MUTATING, title: 'Propose a requirement from an owner intent' },
  async run(args, { principal }) {
    const projectId = requiredString(args, 'project_id');
    await authorize(principal, projectId, 'WRITE', 'operator:act');
    const classification = requiredString(args, 'classification');
    if (!(REQUIREMENT_CLASSES as readonly string[]).includes(classification)) throw invalidInput(`"classification" must be one of ${REQUIREMENT_CLASSES.join(', ')}.`);
    const version = Number(args['intent_version']);
    if (!Number.isInteger(version) || version < 1) throw invalidInput('"intent_version" must be a positive integer.');
    const strings = (k: string) => (Array.isArray(args[k]) ? (args[k] as unknown[]).filter((x): x is string => typeof x === 'string') : []);
    const p: RequirementProposal = {
      requirementId: requiredString(args, 'requirement_id'),
      intentId: requiredString(args, 'intent_id'),
      intentVersion: version,
      classification: classification as RequirementProposal['classification'],
      statement: requiredString(args, 'statement'),
      quotation: typeof args['quotation'] === 'string' ? args['quotation'] : null,
      derivation: typeof args['derivation'] === 'string' ? args['derivation'] : null,
      acceptanceEvidence: requiredString(args, 'acceptance_evidence'),
      forbiddenSubstitutes: strings('forbidden_substitutes'),
      affectedComponents: strings('affected_components'),
      criterion: args['criterion'] && typeof args['criterion'] === 'object' ? (args['criterion'] as RequirementProposal['criterion']) : null,
      proposedBy: { kind: 'MODEL', id: `${principal.type}:${principal.id}` },
    };
    const { proposeRequirement } = await import('../services/intent/gate.ts');
    const r = await proposeRequirement(p, { cycle: 'ENGINEERING', goalId: typeof args['goal_id'] === 'string' ? args['goal_id'] : null });
    return { projectId, value: { id: r.id, ...r.decision } as unknown as Record<string, unknown> };
  },
};

const judgeTool: McpTool = {
  name: 'brain_intent_judge_claim',
  title: 'Judge a claim against the governing intent',
  description:
    'Judge one completion, readiness, finalization, progress, release or forecast claim against the governing owner ' +
    'intent: its version and digest must be current, and deployment, queue clearance, research completion, reviewer ' +
    'approval, a benchmark score, a financial probability, a placeholder, an estimate or a conditional experiment never ' +
    'establishes the requested outcome. The decision is recorded in the shared failure memory.',
  inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, claim: { type: 'object' }, intent_id: { type: 'string' } }, required: ['project_id', 'claim'], additionalProperties: false },
  annotations: { ...MUTATING, title: 'Judge a claim against the governing intent' },
  async run(args, { principal }) {
    const projectId = requiredString(args, 'project_id');
    await authorize(principal, projectId, 'READ', 'project:read');
    const claim = args['claim'] as Claim | undefined;
    if (!claim || typeof claim !== 'object' || !Array.isArray(claim.evidence)) throw invalidInput('"claim" must be an object with kind, subject, evidence[] and producer.');
    const { intentGate, PLANNER_INTENT } = await import('../services/intent/gate.ts');
    const d = await intentGate({ cycle: 'ENGINEERING', entryPoint: 'COMPLETION', operation: 'judge_claim', projectId }, { ...claim, producer: claim.producer ?? `${principal.type}:${principal.id}` }, typeof args['intent_id'] === 'string' ? args['intent_id'] : PLANNER_INTENT);
    return { projectId, value: d as unknown as Record<string, unknown> };
  },
};

const auditTool: McpTool = {
  name: 'brain_intent_audit',
  title: 'Independent intent audit',
  description:
    'Audit derived requirements, an artifact and a completion claim against the governing owner intent\'s original ' +
    'words (read first, alone). Reports omitted requirements, unauthorized additions, proxy substitutions, conflicts, ' +
    'weakened requirements and unsupported completion claims, each routed to the owner of the defective interpretation. ' +
    'It accepts no implementer summary.',
  inputSchema: { type: 'object', properties: { project_id: PROJECT_ID, intent_id: { type: 'string' }, requirements: { type: 'array', items: { type: 'object' } }, artifact: { type: 'object' }, completion: { type: 'object' } }, required: ['project_id'], additionalProperties: false },
  annotations: { ...READ_ONLY, title: 'Independent intent audit' },
  async run(args, { principal }) {
    const projectId = requiredString(args, 'project_id');
    await authorize(principal, projectId, 'READ', 'project:read');
    const { governing, PLANNER_INTENT } = await import('../services/intent/gate.ts');
    const { auditIntent } = await import('../domain/instructionFidelity.ts');
    const intent = await governing(typeof args['intent_id'] === 'string' ? args['intent_id'] : PLANNER_INTENT);
    if (!intent) throw invalidInput('no governing owner intent with that id');
    const r = auditIntent({ intent, requirements: (args['requirements'] as RequirementProposal[] | undefined) ?? [], artifact: (args['artifact'] as Parameters<typeof auditIntent>[0]['artifact'] | undefined) ?? { kind: 'IMPLEMENTATION', ref: 'unnamed', components: [] }, completion: (args['completion'] as Claim | undefined) ?? null });
    return { projectId, value: r as unknown as Record<string, unknown> };
  },
};

const refereeTool: McpTool = {
  name: 'brain_intent_referee',
  title: 'Instruction referee',
  description:
    'The instruction referee (§128, release 02). action "verdicts": the referee\'s verdicts for a subject (subject_ref, ' +
    'e.g. plan:<goal>:<revision>, campaign:<id>, planning-evaluator) — ACCEPTED, or REJECTED with the exact first ' +
    'divergence; a REJECTED latest verdict blocks finalization, release and DONE. action "record_semantic": record your ' +
    'independent semantic judgment (FAITHFUL or DIVERGES with the first divergence) of a subject against the governing ' +
    'owner intent\'s verbatim words, read by you directly — refused when you are its producer or read the implementer\'s ' +
    'summary. action "evaluator": whether the planning evaluator applies the owner-authorized structural standard. ' +
    'Nobody overrules a verdict through this tool; a correction is a new verdict.',
  inputSchema: {
    type: 'object',
    properties: {
      project_id: PROJECT_ID,
      action: { type: 'string', enum: ['verdicts', 'record_semantic', 'evaluator'] },
      subject_ref: { type: 'string' },
      subject_kind: { type: 'string', enum: ['PLAN', 'REVISION', 'REVIEW', 'TASK', 'SPECIFICATION', 'REPAIR', 'RELEASE', 'DONE_CLAIM', 'RESEARCH'] },
      producer: { type: 'string', description: 'Who produced the subject (its author principal).' },
      verdict: { type: 'string', enum: ['FAITHFUL', 'DIVERGES'] },
      divergence: { type: 'string', description: 'The first point where the work stops meaning what the owner said (required for DIVERGES).' },
      read_summary: { type: 'boolean', description: 'True if you read the implementer\'s summary of the intent instead of only its words.' },
      intent_id: { type: 'string' },
    },
    required: ['project_id', 'action'],
    additionalProperties: false,
  },
  annotations: { ...MUTATING, title: 'Instruction referee' },
  async run(args, { principal }) {
    const projectId = requiredString(args, 'project_id');
    const action = requiredString(args, 'action');
    const gate = await import('../services/intent/gate.ts');
    if (action === 'verdicts') {
      await authorize(principal, projectId, 'READ', 'project:read');
      const { listVerdicts } = await import('../repos/intents.ts');
      return { projectId, value: { verdicts: await listVerdicts({ subjectRef: requiredString(args, 'subject_ref'), limit: 50 }) } };
    }
    if (action === 'evaluator') {
      await authorize(principal, projectId, 'READ', 'project:read');
      return { projectId, value: (await gate.refereePlanningEvaluator()) as unknown as Record<string, unknown> };
    }
    if (action === 'record_semantic') {
      await authorize(principal, projectId, 'WRITE', 'operator:act');
      const verdict = requiredString(args, 'verdict');
      if (verdict !== 'FAITHFUL' && verdict !== 'DIVERGES') throw invalidInput('"verdict" is FAITHFUL or DIVERGES.');
      const divergence = typeof args['divergence'] === 'string' && args['divergence'].trim() ? args['divergence'] : null;
      if (verdict === 'DIVERGES' && !divergence) throw invalidInput('a DIVERGES judgment names its first divergence.');
      const r = await gate.recordSemanticVerdict({ subjectKind: (typeof args['subject_kind'] === 'string' ? args['subject_kind'] : 'TASK') as never, subjectRef: requiredString(args, 'subject_ref'), producer: requiredString(args, 'producer'), evaluator: principal.id, verdict, divergence, readSummary: args['read_summary'] === true }, typeof args['intent_id'] === 'string' ? args['intent_id'] : undefined);
      return { projectId, value: r as unknown as Record<string, unknown> };
    }
    throw invalidInput('"action" is verdicts, record_semantic or evaluator.');
  },
};

export const INTENT_TOOLS: readonly McpTool[] = [statusTool, proposeTool, judgeTool, auditTool, refereeTool];
