/**
 * The registry of owner intents (`objectives/intents/registry.json`): the repository snapshot of the authoritative
 * `owner_intents` record. No database here, so CI, the finish checker and the CLI read it without one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { nextIntentVersion, sha256, type Binding, type OwnerIntent, type RequirementProposal } from '../../domain/instructionFidelity.ts';

/** The intent that governs what "a good plan" and "planner readiness" mean, in all three cycles. */
export const PLANNER_INTENT = 'INT-PLANNER-READINESS';
/**
 * The planning glass ball's own goal (planning-system release 02, "the sole goal of this planning glass ball"): every
 * planning transition is judged against it, so a correction to that goal reaches planning work (release 03).
 */
export const PLANNING_SYSTEM_INTENT = 'INT-PLANNING-SYSTEM';
/** The intent the proxy policies and this control plane are sourced from. */
export const FIDELITY_INTENT = 'INT-INSTRUCTION-FIDELITY';
/** The research glass ball's own objective (research-system release 01 §1): what research is for, distinct from the planner's. */
export const RESEARCH_INTENT = 'INT-RESEARCH-SYSTEM';
/**
 * The owner's definitions of the two glass balls (2026-12-05: planning-system release 05, research-system release 07).
 * Each is its own intent beside the glass ball's goal, not a new version of it: the definitions add to the goals and
 * remove none of their words ("Preserve the original general-purpose objectives"), so the goals keep governing, their
 * digests do not move, and nothing bound to them — a published plan, a stamped research fragment — is invalidated.
 * The definitions are enforced by the referee's policies P15 and P16, judged at every planning and research transition.
 */
export const PLANNING_LOOP_INTENT = 'INT-PLANNING-LOOP';
export const DISCOVERY_INTENT = 'INT-RESEARCH-DISCOVERY-ENGINE';
/** Each glass ball's goal → the owner's definition of that glass ball, carried beside it in every report. */
export const GLASS_BALL_DEFINITION: Readonly<Record<string, string>> = { [PLANNING_SYSTEM_INTENT]: PLANNING_LOOP_INTENT, [RESEARCH_INTENT]: DISCOVERY_INTENT };
export const REGISTRY_PATH = 'objectives/intents/registry.json';

export interface RegistryVersion {
  source: string;
  sourceSha256: string;
  verbatim: string;
  actor: string;
  createdAt: string;
  sourceLocator: string;
  observableOutcome: string;
  scope: OwnerIntent['scope'];
  digest: string;
}
export interface Registry {
  note: string;
  intents: { intentId: string; versions: RegistryVersion[] }[];
  bindings: { artifactKind: Binding['artifactKind']; artifactRef: string; intentId: string; version: number; requirementIds: string[] }[];
  /** Interpretations recorded so the gate judges them: the 0.90 reading the correction names is one (it is refused). */
  requirements?: RequirementProposal[];
}

export function readRegistry(root: string = process.cwd()): Registry {
  return JSON.parse(fs.readFileSync(path.join(root, REGISTRY_PATH), 'utf8')) as Registry;
}

/** Build each intent's chain from the registry, verifying every version against its owner release file. Pure over files. */
export function chainsFromRegistry(reg: Registry, root: string = process.cwd()): { intents: OwnerIntent[]; problems: string[] } {
  const intents: OwnerIntent[] = [];
  const problems: string[] = [];
  for (const decl of reg.intents) {
    let prev: OwnerIntent | null = null;
    for (const v of decl.versions) {
      if (!/^objectives\/programs\/[^/]+\/release-\d+\.md$/.test(v.source)) {
        problems.push(`${decl.intentId}: source ${v.source} is not a preserved owner release file`);
        break;
      }
      const file = path.join(root, v.source);
      if (!fs.existsSync(file)) {
        problems.push(`${decl.intentId}: ${v.source} is missing`);
        break;
      }
      const body = fs.readFileSync(file, 'utf8');
      if (sha256(body) !== v.sourceSha256) problems.push(`${decl.intentId}: ${v.source} changed since it was pinned (sha256 ${sha256(body).slice(0, 12)} ≠ ${v.sourceSha256.slice(0, 12)}); an owner release file is immutable`);
      if (!body.includes(v.verbatim)) {
        problems.push(`${decl.intentId} v${(prev?.version ?? 0) + 1}: its verbatim text is not in ${v.source}; only the owner's words are an intent`);
        break;
      }
      const next: OwnerIntent = nextIntentVersion({ intentId: decl.intentId, verbatim: v.verbatim, sourceLocator: v.sourceLocator, actor: v.actor, actorKind: 'OWNER', createdAt: v.createdAt, scope: v.scope, observableOutcome: v.observableOutcome }, prev);
      if (next.digest !== v.digest) problems.push(`${decl.intentId} v${next.version}: registry digest ${v.digest.slice(0, 12)} ≠ computed ${next.digest.slice(0, 12)}`);
      intents.push(next);
      prev = next;
    }
  }
  return { intents, problems };
}


/**
 * The governing intents as the registry states them, read synchronously with no database: what a Factory envelope,
 * a Factory prompt and the finish checker carry. Production serves the same digests from `owner_intents`.
 */
export function registryGoverning(root: string = process.cwd()): { planner: OwnerIntent | null; fidelity: OwnerIntent | null; problems: string[] } {
  try {
    const { intents, problems } = chainsFromRegistry(readRegistry(root), root);
    const last = (id: string) => intents.filter((i) => i.intentId === id).sort((a, b) => b.version - a.version)[0] ?? null;
    return { planner: last(PLANNER_INTENT), fidelity: last(FIDELITY_INTENT), problems };
  } catch (error) {
    return { planner: null, fidelity: null, problems: [`registry unreadable: ${String((error as Error)?.message ?? error)}`] };
  }
}

/** The intent section of an engineering envelope: headers, the governing words, and the proxies that never count. */
export function envelopeIntent(root: string = process.cwd()) {
  const g = registryGoverning(root);
  const h = (i: OwnerIntent | null) => (i ? { intentId: i.intentId, version: i.version, digest: i.digest } : null);
  return {
    governing: h(g.planner),
    policySource: h(g.fidelity),
    governingText: g.planner?.verbatim ?? null,
    rule: 'Judge the work against the owner\'s words, not a summary of them. Deployment, a merged PR, passing tests, a ledger with no omissions, a report, queue clearance, research completion, a reviewer\'s approval and a benchmark score are never the requested outcome (§128).',
    problems: g.problems,
  };
}
