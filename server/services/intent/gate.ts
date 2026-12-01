/**
 * The instruction-fidelity gate (§128): the one service every planning, research and engineering decision point calls.
 *
 *  - `seedOwnerIntents` writes, at boot, each owner intent the registry (`objectives/intents/registry.json`) declares —
 *    but only when its verbatim text is found, byte for byte, in the preserved owner release file it cites and that
 *    file's sha256 is the one the registry pins. Model-written documents (a completion specification, an architecture
 *    record) are not owner release files, so nothing in them can become an OWNER intent. A new version supersedes the
 *    previous one: every artifact bound to the previous version is recorded INVALIDATED with the reason.
 *  - `governing` reads the chain and verifies every digest; a tampered chain governs nothing.
 *  - `intentGate` judges one claim (`judgeClaim`) and records the decision in the shared failure memory under
 *    M-INSTRUCTION-DRIFT, so a refusal is a first-class failure observation with its first blocked transition, and a
 *    detection is investigated and routed to engineering by the improvement loop like every other mechanism.
 *  - `proposeRequirement` validates and stores a requirement (refused proposals are kept with their refusal).
 *  - `bindArtifact` / `fidelityStatus` keep and read what depends on which intent version.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  bindingStates,
  currentVersion,
  headerOf,
  intentDigest,
  judgeClaim,
  validateRequirement,
  verifyChain,
  type Binding,
  type Claim,
  type GateDecision,
  type IntentHeader,
  type OwnerIntent,
  type RequirementDecision,
  type RequirementProposal,
} from '../../domain/instructionFidelity.ts';
import type { Cycle, EntryPoint } from '../../domain/failureMemory.ts';
import { insertBinding, insertIntent, insertRequirement, listBindings, listIntents, listRequirements } from '../../repos/intents.ts';

import { FIDELITY_INTENT, PLANNER_INTENT, REGISTRY_PATH, chainsFromRegistry, readRegistry } from './registry.ts';
export { FIDELITY_INTENT, PLANNER_INTENT, REGISTRY_PATH, chainsFromRegistry, readRegistry };

let cache: { at: number; intents: OwnerIntent[] } | null = null;
const CACHE_MS = 30_000;

/** Every stored intent version whose chain verifies. A broken chain is reported and excluded: it governs nothing. */
export async function storedIntents(): Promise<{ intents: OwnerIntent[]; broken: { intentId: string; version: number; reason: string }[] }> {
  const all = await listIntents();
  const ids = [...new Set(all.map((i) => i.intentId))];
  const intents: OwnerIntent[] = [];
  const broken: { intentId: string; version: number; reason: string }[] = [];
  for (const id of ids) {
    const chain = all.filter((i) => i.intentId === id);
    const v = verifyChain(chain);
    if (v.ok) intents.push(...chain);
    else broken.push(...v.broken.map((b) => ({ intentId: id, ...b })));
  }
  return { intents, broken };
}

async function intentsCached(): Promise<OwnerIntent[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.intents;
  const { intents } = await storedIntents();
  cache = { at: Date.now(), intents };
  return intents;
}
export function forgetIntentCache(): void {
  cache = null;
}

export async function governing(intentId: string = PLANNER_INTENT): Promise<OwnerIntent | null> {
  return currentVersion((await intentsCached()).filter((i) => i.intentId === intentId));
}

/** The header every report shows: the governing intent and the intent the policies come from. */
export async function intentHeaders(): Promise<{ governing: IntentHeader | null; policySource: IntentHeader | null }> {
  const [g, f] = await Promise.all([governing(PLANNER_INTENT), governing(FIDELITY_INTENT)]);
  return { governing: g ? headerOf(g) : null, policySource: f ? headerOf(f) : null };
}

/**
 * Write the registry's intents at boot. Idempotent: a version already stored is checked, never rewritten; a version
 * the database lacks is inserted after its chain verifies against the owner's file. Returns what it did.
 */
export async function seedOwnerIntents(root: string = process.cwd()): Promise<{ inserted: string[]; invalidated: number; problems: string[] }> {
  if (!fs.existsSync(path.join(root, REGISTRY_PATH))) return { inserted: [], invalidated: 0, problems: [`${REGISTRY_PATH} not present`] };
  const reg = readRegistry(root);
  const { intents, problems } = chainsFromRegistry(reg, root);
  const stored = await listIntents();
  const inserted: string[] = [];
  let invalidated = 0;
  for (const i of intents) {
    const have = stored.find((s) => s.intentId === i.intentId && s.version === i.version);
    if (have) {
      if (have.digest !== i.digest) problems.push(`${i.intentId} v${i.version}: stored digest ${have.digest.slice(0, 12)} differs from the registry's ${i.digest.slice(0, 12)}`);
      else if (intentDigest(have) !== have.digest) problems.push(`${i.intentId} v${i.version}: stored digest no longer recomputes from the stored row — it was edited outside Brain and governs nothing`);
      continue;
    }
    // Never write past a stored version that disagrees: a chain is extended only from a verified predecessor.
    if (problems.some((p) => p.startsWith(i.intentId))) continue;
    await insertIntent(i);
    inserted.push(`${i.intentId} v${i.version}`);
  }
  forgetIntentCache();
  // Registry bindings: the artifacts the repository records as depending on an intent version.
  const all = (await storedIntents()).intents;
  for (const b of reg.bindings) {
    const v = all.find((i) => i.intentId === b.intentId && i.version === b.version);
    if (v) await insertBinding({ artifactKind: b.artifactKind, artifactRef: b.artifactRef, intent: headerOf(v), requirementIds: b.requirementIds });
  }
  // Supersession: every binding on an earlier version is recorded INVALIDATED once, with why. History is kept.
  invalidated = await recordInvalidations();
  return { inserted, invalidated, problems };
}

/** Record INVALIDATED for every stale binding not yet recorded. Append-only; returns how many were newly recorded. */
export async function recordInvalidations(): Promise<number> {
  const { intents } = await storedIntents();
  const refused = new Set((await listRequirements()).filter((r) => r.decision === 'REFUSED').map((r) => r.proposal.requirementId));
  const states = bindingStates(await listBindings(), intents, refused).filter((s) => s.state === 'STALE');
  if (!states.length) return 0;
  const { getDb } = await import('../../db/database.ts');
  const { recordFailureEvent } = await import('../../repos/failureMemory.ts');
  let n = 0;
  for (const s of states) {
    const seen = await getDb().get<{ id: string }>(`SELECT id FROM failure_events WHERE kind = 'INVALIDATED' AND mechanism_id = 'M-INSTRUCTION-DRIFT' AND work_ref = ?`, [s.binding.id]);
    if (seen) continue;
    await recordFailureEvent({ mechanismId: 'M-INSTRUCTION-DRIFT', kind: 'INVALIDATED', cycle: 'SHARED', entryPoint: 'MONITORING', checkId: 'INTENT_SUPERSEDED', failureCode: 'STALE_INTENT', resourceRef: `${s.binding.artifactKind}:${s.binding.artifactRef}`, detail: `${s.binding.artifactKind} ${s.binding.artifactRef} no longer governs: ${s.reason}`, workRef: s.binding.id, causeStatus: 'CONFIRMED', signature: { intent: s.binding.intent } });
    n += 1;
  }
  return n;
}

export interface GateContext {
  cycle: Cycle;
  entryPoint: EntryPoint;
  operation: string;
  goalId?: string | null;
  projectId?: string | null;
  workRef?: string | null;
}

/**
 * Judge one claim against the governing intent and record the decision in the shared failure memory. Never throws for
 * a refusal: the caller decides (finalization blocks, a report shows it, dispatch holds). The claim's `intent` defaults
 * to the governing header, so a caller that binds nothing is judged against the current intent, and a caller that
 * carries an older header is refused as stale.
 */
export async function intentGate(ctx: GateContext, claim: Omit<Claim, 'intent'> & { intent?: IntentHeader | null }, intentId: string = PLANNER_INTENT): Promise<GateDecision> {
  const g = await governing(intentId).catch(() => null);
  const full: Claim = { ...claim, intent: claim.intent === undefined ? (g ? headerOf(g) : null) : claim.intent };
  const decision = judgeClaim(full, g);
  try {
    const { applyChecks } = await import('../failureMemory/guard.ts');
    await applyChecks(
      { cycle: ctx.cycle, entryPoint: ctx.entryPoint, goalId: ctx.goalId ?? null, projectId: ctx.projectId ?? null, operation: ctx.operation, workRef: ctx.workRef ?? null },
      [decision.verdict === 'PASS'
        ? { checkId: 'INTENT_GATE', mechanismId: 'M-INSTRUCTION-DRIFT', outcome: 'PASS', detail: `${claim.kind} ${claim.subject} judged against ${g?.intentId ?? 'no intent'} v${g?.version ?? '-'}` }
        : { checkId: 'INTENT_GATE', mechanismId: 'M-INSTRUCTION-DRIFT', outcome: 'PREVENTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `${claim.kind} ${claim.subject} by ${claim.producer}: ${decision.violations.map((v) => `${v.code} (${v.detail})`).join('; ').slice(0, 1500)}`, evidence: { intent: decision.intent, violations: decision.violations, setAside: decision.setAside, firstBlockedTransition: `${ctx.operation}@${ctx.entryPoint}` } }],
    );
  } catch (error) {
    console.warn(`instruction fidelity: recording ${ctx.operation}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
  return decision;
}

/** Validate a requirement against the stored intents and keep it, accepted or refused. */
export async function proposeRequirement(p: RequirementProposal, ctx: { goalId?: string | null; cycle: Cycle } = { cycle: 'ENGINEERING' }): Promise<{ decision: RequirementDecision; id: string }> {
  const { intents } = await storedIntents();
  const decision = validateRequirement(p, intents, { goalId: ctx.goalId ?? null });
  const stored = await insertRequirement(p, decision);
  if (decision.validity === 'REFUSED') {
    try {
      const { recordFailureEvent } = await import('../../repos/failureMemory.ts');
      await recordFailureEvent({ mechanismId: 'M-INSTRUCTION-DRIFT', kind: 'PREVENTED', cycle: ctx.cycle, entryPoint: 'ACCEPTANCE', checkId: 'REQUIREMENT_PROVENANCE', goalId: ctx.goalId ?? null, failureCode: decision.violations[0]?.code ?? 'REFUSED', detail: `${p.requirementId} (${p.classification}) refused: ${decision.violations.map((v) => `${v.code}: ${v.detail}`).join('; ').slice(0, 1500)}`, workRef: stored.id, causeStatus: 'CONFIRMED', signature: { requirementId: p.requirementId, routeTo: decision.violations[0]?.routeTo ?? null } });
    } catch (error) {
      console.warn(`instruction fidelity: recording a refused requirement: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  }
  return { decision, id: stored.id };
}

export async function bindArtifact(kind: Binding['artifactKind'], ref: string, requirementIds: string[] = [], intentId: string = PLANNER_INTENT): Promise<Binding | null> {
  const g = await governing(intentId);
  return g ? insertBinding({ artifactKind: kind, artifactRef: ref, intent: headerOf(g), requirementIds }) : null;
}

/** Everything a report or a person needs to see about intent fidelity right now, read from the rows. */
export async function fidelityStatus(filter: { artifactRef?: string } = {}) {
  const { intents, broken } = await storedIntents();
  const reqs = await listRequirements();
  const refused = new Set(reqs.filter((r) => r.decision === 'REFUSED').map((r) => r.proposal.requirementId));
  const bindings = bindingStates(await listBindings(filter.artifactRef ? { artifactRef: filter.artifactRef } : {}), intents, refused);
  const ids = [...new Set(intents.map((i) => i.intentId))];
  const governingNow = ids.map((id) => currentVersion(intents.filter((i) => i.intentId === id))!).filter(Boolean);
  return {
    governing: governingNow.map((i) => ({ ...headerOf(i), verbatim: i.verbatim, sourceLocator: i.sourceLocator, observableOutcome: i.observableOutcome, scope: i.scope, supersedesVersion: i.supersedesVersion })),
    superseded: intents.filter((i) => !governingNow.some((g) => g.intentId === i.intentId && g.version === i.version)).map((i) => ({ ...headerOf(i), sourceLocator: i.sourceLocator })),
    chainBroken: broken,
    requirements: reqs.map((r) => {
      const cur = governingNow.find((g) => g.intentId === r.proposal.intentId);
      const validity = r.decision === 'REFUSED' ? 'REFUSED' : cur && cur.version !== r.proposal.intentVersion ? 'STALE' : r.decision;
      return { requirementId: r.proposal.requirementId, classification: r.proposal.classification, intent: `${r.proposal.intentId} v${r.proposal.intentVersion}`, statement: r.proposal.statement.slice(0, 300), validity, governs: validity === 'VALID' && (r.proposal.classification === 'OWNER' || r.proposal.classification === 'DERIVED'), violations: r.violations, at: r.createdAt };
    }),
    bindings: bindings.map((b) => ({ kind: b.binding.artifactKind, ref: b.binding.artifactRef, intent: b.binding.intent, state: b.state, reason: b.reason })),
    conflicts: bindings.filter((b) => b.state === 'STALE').map((b) => ({ artifact: `${b.binding.artifactKind}:${b.binding.artifactRef}`, reason: b.reason })),
  };
}

/** The compact block every planning, research and engineering report carries. */
export async function reportIntentBlock(scopeRef?: string) {
  const headers = await intentHeaders().catch(() => ({ governing: null, policySource: null }));
  const status = await fidelityStatus(scopeRef ? { artifactRef: scopeRef } : {}).catch(() => null);
  const g = status?.governing.find((x) => x.intentId === PLANNER_INTENT) ?? null;
  return {
    ...headers,
    governingText: g?.verbatim ?? null,
    governingSource: g?.sourceLocator ?? null,
    conflicts: status?.conflicts ?? [],
    refusedRequirements: (status?.requirements ?? []).filter((r) => r.validity === 'REFUSED').slice(-10),
    note: 'the governing owner intent decides what this report may claim; a requirement or artifact bound to a superseded version governs nothing',
  };
}
