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
  type Violation,
} from '../../domain/instructionFidelity.ts';
import type { Cycle, EntryPoint } from '../../domain/failureMemory.ts';
import { insertBinding, insertIntent, insertRequirement, listBindings, listIntents, listRequirements } from '../../repos/intents.ts';

import { DISCOVERY_INTENT, FIDELITY_INTENT, GLASS_BALL_DEFINITION, PLANNER_INTENT, PLANNING_LOOP_INTENT, PLANNING_SYSTEM_INTENT, REGISTRY_PATH, RESEARCH_INTENT, chainsFromRegistry, readRegistry } from './registry.ts';
export { DISCOVERY_INTENT, FIDELITY_INTENT, GLASS_BALL_DEFINITION, PLANNER_INTENT, PLANNING_LOOP_INTENT, PLANNING_SYSTEM_INTENT, REGISTRY_PATH, RESEARCH_INTENT, chainsFromRegistry, readRegistry };

/** The binding-ref prefix a research fragment is stamped under when it is dispatched. */
export const FRAGMENT_STAMP = 'research-fragment:';

let cache: { at: number; intents: OwnerIntent[] } | null = null;
const CACHE_MS = 30_000;

/** Every stored intent version whose chain verifies. A broken chain is reported and excluded: it governs nothing. */
export async function storedIntents(intentId?: string): Promise<{ intents: OwnerIntent[]; broken: { intentId: string; version: number; reason: string }[] }> {
  const all = await listIntents(intentId);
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

let seeding: Promise<unknown> | null = null;
async function intentsCached(): Promise<OwnerIntent[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.intents;
  // A read while a seed is writing would see part of the registry (four of eight intents, in a test) and cache it:
  // a governing objective would then read as absent for the cache's lifetime. Wait for the seed to finish first.
  if (inFlightSeed) await inFlightSeed.catch(() => null);
  const began = generation;
  let { intents } = await storedIntents();
  // A database that never ran the boot seed (a bench, a test, a fresh restore) is seeded from the registry once:
  // the same verified path as boot, never a default.
  if (intents.length === 0) {
    seeding ??= seedOwnerIntents().catch(() => null);
    await seeding;
    seeding = null;
    ({ intents } = await storedIntents());
  }
  // A read that began before an owner correction (`forgetIntentCache`) must not put the superseded versions back: the
  // next transition would carry the old instruction for the cache's lifetime (release 03, found by its own probe).
  if (generation === began) cache = { at: Date.now(), intents };
  return intents;
}
/** Bumped by every forget: a load is cached only when no forget happened while it read. */
let generation = 0;
export function forgetIntentCache(): void {
  generation += 1;
  cache = null;
}

export async function governing(intentId: string = PLANNER_INTENT): Promise<OwnerIntent | null> {
  return currentVersion((await intentsCached()).filter((i) => i.intentId === intentId));
}

/** The header every report shows: the governing intent and the intent the policies come from. */
export async function intentHeaders(intentId: string = PLANNER_INTENT): Promise<{ governing: IntentHeader | null; policySource: IntentHeader | null }> {
  const [g, f] = await Promise.all([governing(intentId), governing(FIDELITY_INTENT)]);
  return { governing: g ? headerOf(g) : null, policySource: f ? headerOf(f) : null };
}

/**
 * Write the registry's intents at boot. Idempotent: a version already stored is checked, never rewritten; a version
 * the database lacks is inserted after its chain verifies against the owner's file. Returns what it did.
 */
let inFlightSeed: Promise<unknown> | null = null;

export async function seedOwnerIntents(root: string = process.cwd()): Promise<{ inserted: string[]; invalidated: number; problems: string[] }> {
  const run = seedOwnerIntentsOnce(root);
  inFlightSeed = run;
  try {
    return await run;
  } finally {
    if (inFlightSeed === run) inFlightSeed = null;
    forgetIntentCache();
  }
}

async function seedOwnerIntentsOnce(root: string): Promise<{ inserted: string[]; invalidated: number; problems: string[] }> {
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
  // The interpretations the registry records (the 0.90 reading of the financial 90%) are judged once and kept with
  // their decision, so what rests on a refused interpretation is stale for that reason too.
  const have = new Set((await listRequirements()).map((r) => r.proposal.requirementId));
  for (const r of reg.requirements ?? []) if (!have.has(r.requirementId)) await proposeRequirement(r, { cycle: 'PLANNING' });
  // Stored work made from the 0.90 target (evolution experiments on planningReliability opened as
  // CAPABILITY_BELOW_TARGET) rests on the refused interpretation: bound to it, so it is invalidated with the reason.
  const v1 = all.find((i) => i.intentId === PLANNER_INTENT && i.version === 1);
  if (v1) {
    const { getDb } = await import('../../db/database.ts');
    const rows = await getDb().all<{ id: string }>(`SELECT id FROM evolution_experiments WHERE suite = 'planningReliability'`).catch(() => [] as { id: string }[]);
    for (const r of rows) await insertBinding({ artifactKind: 'READINESS_RESULT', artifactRef: `evolution_experiments:${r.id} (planningReliability below the 0.9 target)`, intent: headerOf(v1), requirementIds: ['HIST-PLANNER-RELIABILITY-090'] });
  }
  // Supersession: every binding on an earlier version is recorded INVALIDATED once, with why. History is kept.
  invalidated = await recordInvalidations();
  return { inserted, invalidated, problems };
}

/** Record INVALIDATED for every stale binding not yet recorded. Append-only; returns how many were newly recorded. */
export async function recordInvalidations(): Promise<number> {
  const { intents } = await storedIntents();
  const refused = new Set((await listRequirements()).filter((r) => r.decision === 'REFUSED').map((r) => r.proposal.requirementId));
  // A research fragment's stamp is enforced where its evidence is accepted (a stale stamp holds acceptance), so it is
  // not swept here: a supersession must not write one event per in-flight fragment.
  const states = bindingStates((await listBindings()).filter((b) => !b.artifactRef.startsWith(FRAGMENT_STAMP)), intents, refused).filter((s) => s.state === 'STALE');
  if (!states.length) return 0;
  const { getDb } = await import('../../db/database.ts');
  const { recordFailureEvent } = await import('../../repos/failureMemory.ts');
  let n = 0;
  for (const s of states) {
    const seen = await getDb().get<{ id: string }>(`SELECT id FROM failure_events WHERE kind = 'INVALIDATED' AND mechanism_id = 'M-INSTRUCTION-DRIFT' AND work_ref = ?`, [s.binding.id]);
    if (seen) continue;
    // The goal the artifact belongs to resumes against the corrected intent (its next pass re-derives what it needs).
    const goal = /(?:final|goal-contract|planning|research):(wst_[a-z0-9]+)/.exec(s.binding.artifactRef)?.[1];
    if (goal) {
      if (s.binding.artifactRef.startsWith('research:')) void import('../research/researchOperation.ts').then((m) => m.runResearchFunnel(goal)).catch(() => null);
      else void import('../planning/sessionPlanning.ts').then((m) => m.continuePlanning(goal)).catch(() => null);
    }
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

/**
 * A lifecycle transition held to the referee's decision before it happens (research-system release 03 §3). The one
 * enforcing entry point both glass balls use: the claim is judged by `intentGate` (and, when a subject is given, by the
 * referee), and the caller proceeds only on `allowed`. A refusal, an unreadable governing objective, or a gate that
 * cannot answer all hold the transition — a held transition is recorded in the failure memory with its reason, and the
 * caller records it on its own subject too. Nothing here throws: other independent work continues.
 */
export interface TransitionDecision {
  allowed: boolean;
  /** Why it was held (the first divergence), or null when allowed. */
  reason: string | null;
  code: string | null;
  intent: IntentHeader | null;
  decision: GateDecision | null;
  verdict: import('../../domain/instructionFidelity.ts').RefereeVerdict | null;
}

export async function transition(
  ctx: GateContext & { stage: import('../../domain/instructionFidelity.ts').LifecycleStage },
  claim: Omit<Claim, 'intent'> & { intent?: IntentHeader | null },
  intentId: string,
  subject?: Omit<import('../../domain/instructionFidelity.ts').RefereeSubject, 'carries'> & { carries?: IntentHeader | null },
): Promise<TransitionDecision> {
  try {
    const g = await governing(intentId).catch(() => null);
    if (!g) {
      const reason = `the governing objective ${intentId} cannot be read: the transition is held`;
      await recordHold(ctx, 'NO_GOVERNING_INTENT', reason);
      return { allowed: false, reason, code: 'NO_GOVERNING_INTENT', intent: null, decision: null, verdict: null };
    }
    const decision = await intentGate(ctx, claim, intentId);
    const verdict = subject ? await referee(ctx, { ...subject, carries: subject.carries === undefined ? (claim.intent === undefined ? headerOf(g) : claim.intent) : subject.carries }, intentId) : null;
    const first = decision.verdict === 'REFUSE' ? decision.violations[0] : verdict?.verdict === 'REJECTED' ? verdict.firstDivergence : null;
    if (!first) return { allowed: true, reason: null, code: null, intent: headerOf(g), decision, verdict };
    return { allowed: false, reason: first.detail, code: first.code, intent: headerOf(g), decision, verdict };
  } catch (error) {
    const reason = `the instruction referee could not answer (${String((error as Error)?.message ?? error).slice(0, 160)}): the transition is held`;
    await recordHold(ctx, 'REFEREE_UNAVAILABLE', reason).catch(() => null);
    return { allowed: false, reason, code: 'REFEREE_UNAVAILABLE', intent: null, decision: null, verdict: null };
  }
}

async function recordHold(ctx: GateContext, code: string, detail: string): Promise<void> {
  try {
    const { applyChecks } = await import('../failureMemory/guard.ts');
    await applyChecks(
      { cycle: ctx.cycle, entryPoint: ctx.entryPoint, goalId: ctx.goalId ?? null, projectId: ctx.projectId ?? null, operation: ctx.operation, workRef: ctx.workRef ?? null },
      [{ checkId: 'INTENT_GATE', mechanismId: 'M-INSTRUCTION-DRIFT', outcome: 'PREVENTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `${ctx.operation} held: ${code}: ${detail}`.slice(0, 1500) }],
    );
  } catch (error) {
    console.warn(`instruction fidelity: recording a hold on ${ctx.operation}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
  }
}

/**
 * The independent audit (E), run where an outcome is claimed: it reads the governing intent's own words first, then the
 * stored requirements, the artifact and the claim. Each finding except an omission (which is about requirement coverage,
 * reported) is DETECTED in the failure memory, which investigates it and routes the repair to the improvement loop.
 */
export async function auditAndRoute(ctx: GateContext, input: { kind: 'IMPLEMENTATION' | 'PLAN' | 'RESEARCH' | 'REPORT'; ref: string; components: string[]; claim: Omit<Claim, 'intent'> }, intentId: string = PLANNER_INTENT) {
  const { auditIntent } = await import('../../domain/instructionFidelity.ts');
  const g = await governing(intentId);
  if (!g) return null;
  const reqs = (await listRequirements(intentId)).filter((r) => r.decision === 'VALID' && r.proposal.intentVersion === g.version).map((r) => r.proposal);
  const result = auditIntent({ intent: g, requirements: reqs, artifact: { kind: input.kind, ref: input.ref, components: input.components, plan: input.claim.plan ?? null, constraints: input.claim.constraints ?? [] }, completion: { ...input.claim, intent: headerOf(g) } });
  const routed = result.findings.filter((f) => f.kind !== 'OMITTED');
  if (routed.length) {
    const { applyChecks } = await import('../failureMemory/guard.ts');
    await applyChecks(
      { cycle: ctx.cycle, entryPoint: ctx.entryPoint, goalId: ctx.goalId ?? null, projectId: ctx.projectId ?? null, operation: ctx.operation, workRef: ctx.workRef ?? null },
      [{ checkId: 'INTENT_AUDIT', mechanismId: 'M-INSTRUCTION-DRIFT', outcome: 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `${input.ref}: ${routed.map((f) => `${f.kind} → ${f.routeTo}: ${f.detail}`).join('; ').slice(0, 1500)}`, evidence: { intent: result.intent, findings: routed } }],
    );
  }
  return result;
}

/** Record a refusal a caller enforced itself (e.g. a contract term with no owner source) as a prevented drift. */
export async function recordRefusal(ctx: GateContext, violations: readonly Violation[], producer: string, intentId: string = PLANNER_INTENT): Promise<void> {
  const g = await governing(intentId).catch(() => null);
  const { applyChecks } = await import('../failureMemory/guard.ts');
  await applyChecks(
    { cycle: ctx.cycle, entryPoint: ctx.entryPoint, goalId: ctx.goalId ?? null, projectId: ctx.projectId ?? null, operation: ctx.operation, workRef: ctx.workRef ?? null },
    [{ checkId: 'INTENT_GATE', mechanismId: 'M-INSTRUCTION-DRIFT', outcome: 'PREVENTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `${producer}: ${violations.map((v) => `${v.code} (${v.detail})`).join('; ').slice(0, 1500)}`, evidence: { intent: g ? headerOf(g) : null, violations, firstBlockedTransition: `${ctx.operation}@${ctx.entryPoint}` } }],
  );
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
  // FINAL is append-only history. Its postcommit continuation may await work while
  // the owner supersedes the governing intent. Binding the intent at *this* call
  // would freshly bless the older publication and defeat supersession reporting.
  if (kind === 'PLAN' && ref.startsWith('final:')) {
    const [, goalId, revisionId, extra] = ref.split(':');
    if (!goalId || !revisionId || extra !== undefined) return null;
    const { allWorkstreamEventsOfKind } = await import('../../repos/register.ts');
    const matching = (await allWorkstreamEventsOfKind(goalId, 'PLANNING_FINAL'))
      .filter((e) => e.detail['revisionId'] === revisionId);
    const revisions = (await allWorkstreamEventsOfKind(goalId, 'PLANNING_REVISION'))
      .filter((e) => (e.detail['revision'] as { revisionId?: string } | undefined)?.revisionId === revisionId);
    if (!matching.length || revisions.length !== 1) return null;
    const saved = revisions[0]!.detail;
    const stamp = saved['intent'] as IntentHeader | undefined;
    const revision = saved['revision'] as { goalId?: string; revisionId?: string; digest?: string; contractDigest?: string };
    if (!stamp || stamp.intentId !== intentId || !Number.isSafeInteger(stamp.version) || stamp.version < 1 || !stamp.digest ||
        revision.goalId !== goalId || !revision.digest || !revision.contractDigest) return null;
    const consistent = matching.every(({ detail }) => {
      const final = detail['intent'] as IntentHeader | undefined;
      const plan = detail['plan'] as typeof revision | undefined;
      return final?.intentId === stamp.intentId && final.version === stamp.version && final.digest === stamp.digest &&
        detail['digest'] === revision.digest && detail['contractDigest'] === revision.contractDigest &&
        plan?.goalId === goalId && plan.revisionId === revisionId && plan.digest === revision.digest && plan.contractDigest === revision.contractDigest;
    });
    if (!consistent) return null;
    const { intents } = await storedIntents(intentId);
    const exact = intents.find((i) => i.version === stamp.version && i.digest === stamp.digest && i.intentId === stamp.intentId);
    return exact ? insertBinding({ artifactKind: kind, artifactRef: ref, intent: headerOf(exact), requirementIds }) : null;
  }
  const g = await governing(intentId);
  return g ? insertBinding({ artifactKind: kind, artifactRef: ref, intent: headerOf(g), requirementIds }) : null;
}

/** Everything a report or a person needs to see about intent fidelity right now, read from the rows. */
export async function fidelityStatus(filter: { artifactRef?: string } = {}) {
  const { intents, broken } = await storedIntents();
  const reqs = await listRequirements();
  const refused = new Set(reqs.filter((r) => r.decision === 'REFUSED').map((r) => r.proposal.requirementId));
  const allBindings = await listBindings(filter.artifactRef ? { artifactRef: filter.artifactRef } : {});
  // Per-fragment stamps are counted, not listed (there is one per research fragment whose assignment was read).
  const stamps = bindingStates(allBindings.filter((b) => b.artifactRef.startsWith(FRAGMENT_STAMP)), intents, refused);
  const bindings = bindingStates(filter.artifactRef ? allBindings : allBindings.filter((b) => !b.artifactRef.startsWith(FRAGMENT_STAMP)), intents, refused);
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
    fragmentStamps: { current: stamps.filter((b) => b.state !== 'STALE').length, stale: stamps.filter((b) => b.state === 'STALE').length },
  };
}

/** The compact block every planning, research and engineering report carries. */
export async function reportIntentBlock(scopeRef?: string, intentId: string = PLANNER_INTENT) {
  // The glass ball's own governing intent (release 03): a planning report names INT-PLANNING-SYSTEM, not a default.
  const headers = await Promise.all([governing(intentId), governing(FIDELITY_INTENT)])
    .then(([gv, f]) => ({ governing: gv ? headerOf(gv) : null, policySource: f ? headerOf(f) : null }))
    .catch(() => ({ governing: null, policySource: null }));
  const status = await fidelityStatus().catch(() => null);
  const g = status?.governing.find((x) => x.intentId === intentId) ?? null;
  // The owner's definition of this glass ball (GB1 / GB2, 2026-12-05), carried whole beside its goal: the referee's
  // policies P15 and P16 enforce it at every transition, and a report shows which words they come from.
  const defId = GLASS_BALL_DEFINITION[intentId];
  const def = defId ? (status?.governing.find((x) => x.intentId === defId) ?? null) : null;
  // This goal's own work bound to an intent version: what it actually answers, not only the Brain-wide header.
  const mine = scopeRef ? (status?.bindings ?? []).filter((b) => b.ref.includes(scopeRef)) : [];
  return {
    ...headers,
    bound: mine.map((b) => ({ kind: b.kind, ref: b.ref, intent: b.intent, state: b.state, reason: b.reason })),
    governingText: g?.verbatim ?? null,
    governingSource: g?.sourceLocator ?? null,
    definition: def ? { intentId: def.intentId, version: def.version, digest: def.digest, verbatim: def.verbatim, source: def.sourceLocator } : null,
    conflicts: status?.conflicts ?? [],
    refusedRequirements: (status?.requirements ?? []).filter((r) => r.validity === 'REFUSED').slice(-10),
    // The referee (release 02): its latest verdicts on this goal's work, and whether the planning evaluator applies the
    // owner-authorized structural standard. A REJECTED verdict here blocks finalization and DONE.
    referee: await refereeBlock(scopeRef).catch(() => null),
    note: 'the governing owner intent decides what this report may claim; a requirement or artifact bound to a superseded version governs nothing',
  };
}

// ------------------------------------------------------------------------------------------------ the referee (release 02)

/** Subject refs the referee judges, one convention across cycles so a verdict is found where the transition reads it. */
export const refereeRef = {
  plan: (goalId: string, revisionId: string) => `plan:${goalId}:${revisionId}`,
  campaign: (campaignId: string) => `campaign:${campaignId}`,
  ledger: (program: string) => `ledger:${program}`,
};

/**
 * The referee at a lifecycle transition. It judges the subject against the governing intent (`refereeVerdict`), keeps
 * the verdict (append-only), and acts on a rejection: a stale or different intent reruns the affected goal's work
 * against the current one; any other divergence is DETECTED in the failure memory, so it is investigated and routed to
 * the component that owns the defective interpretation. The verdict is returned for the caller to enforce.
 */
export async function referee(ctx: GateContext & { stage: import('../../domain/instructionFidelity.ts').LifecycleStage }, subject: import('../../domain/instructionFidelity.ts').RefereeSubject, intentId: string = PLANNER_INTENT) {
  const { refereeVerdict } = await import('../../domain/instructionFidelity.ts');
  const { insertVerdict, listVerdicts } = await import('../../repos/intents.ts');
  const g = await governing(intentId);
  // The latest independent semantic judgment of this subject, when the caller did not bring one.
  let semantic = subject.semantic ?? null;
  if (!semantic) {
    const s = (await listVerdicts({ subjectRef: subject.ref, limit: 20 }).catch(() => [])).find((v) => v.evaluatorKind === 'SEMANTIC' && (!g || v.intent?.digest === g.digest));
    if (s) semantic = { verdict: s.verdict as 'FAITHFUL' | 'DIVERGES', divergence: (s.firstDivergence as { detail?: string } | null)?.detail ?? null, evaluator: s.evaluator, readSummary: false };
  }
  const v = refereeVerdict({ ...subject, semantic }, g);
  await insertVerdict({ subjectKind: subject.kind, subjectRef: subject.ref, stage: ctx.stage, evaluatorKind: 'REFEREE', evaluator: 'instruction-fidelity referee', intent: v.intent, verdict: v.verdict, firstDivergence: v.firstDivergence, divergences: v.divergences }).catch(() => null);
  if (v.verdict === 'REJECTED' && v.firstDivergence) {
    const first = v.firstDivergence;
    const rerun = first.code === 'STALE_INTENT' || first.code === 'WRONG_DIGEST' || first.code === 'UNBOUND_ARTIFACT';
    try {
      const { applyChecks } = await import('../failureMemory/guard.ts');
      await applyChecks(
        { cycle: ctx.cycle, entryPoint: ctx.entryPoint, goalId: ctx.goalId ?? null, projectId: ctx.projectId ?? null, operation: ctx.operation, workRef: ctx.workRef ?? null },
        [{ checkId: 'INTENT_REFEREE', mechanismId: 'M-INSTRUCTION-DRIFT', outcome: rerun ? 'PREVENTED' : 'DETECTED', classification: 'BROKEN_SOFTWARE_OR_HANDOFF', detail: `REJECTED ${subject.kind} ${subject.ref} at ${first.stage}: ${first.code} — ${first.detail} (route: ${first.routeTo})`.slice(0, 1500), evidence: { verdict: v, firstBlockedTransition: `${ctx.operation}@${ctx.entryPoint}` } }],
      );
    } catch (error) {
      console.warn(`instruction referee: recording ${subject.ref}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
    // After a correction: the work produced against a superseded intent is rerun against the governing one.
    if (rerun && ctx.goalId && Date.now() - (rerunAt.get(ctx.goalId) ?? 0) > RERUN_SPACING_MS) {
      rerunAt.set(ctx.goalId, Date.now());
      void import('../planning/sessionPlanning.ts').then((m) => m.continuePlanning(ctx.goalId!)).catch(() => null);
    }
  }
  return v;
}

/** One rerun per goal per spacing: a finalization the rerun reaches is judged again, and must not loop on itself. */
const rerunAt = new Map<string, number>();
const RERUN_SPACING_MS = 10 * 60_000;

/** The latest referee verdict for a subject (null: never judged). A REJECTED one blocks its transition. */
export async function latestRefereeVerdict(subjectRef: string) {
  const { listVerdicts } = await import('../../repos/intents.ts');
  return (await listVerdicts({ subjectRef, limit: 20 }).catch(() => [])).find((v) => v.evaluatorKind === 'REFEREE') ?? null;
}

/**
 * An independent semantic judgment of a subject, recorded for the referee. Refused when the evaluator is the subject's
 * producer, or says it read the implementer's summary: semantic fidelity is never self-certified.
 */
export async function recordSemanticVerdict(input: { subjectKind: import('../../domain/instructionFidelity.ts').RefereeSubject['kind']; subjectRef: string; producer: string; evaluator: string; verdict: 'FAITHFUL' | 'DIVERGES'; divergence: string | null; readSummary: boolean }, intentId: string = PLANNER_INTENT) {
  const principal = (id: string) => (id.includes('/') ? id.slice(0, id.indexOf('/')) : id);
  // A plan's producer is read from the revision itself, never taken from the caller.
  const m = /^plan:([^:]+):(.+)$/.exec(input.subjectRef);
  if (m) {
    const rev = (await (await import('../planning/sessionPlanning.ts')).revisions(m[1]!).catch(() => [])).find((r) => r.revisionId === m[2]);
    if (!rev) return { recorded: false as const, reason: `no revision ${m[2]} on goal ${m[1]}` };
    input = { ...input, producer: rev.author.id };
  }
  if (principal(input.evaluator) === principal(input.producer)) return { recorded: false as const, reason: 'the evaluator is the producer: semantic fidelity is never self-certified' };
  if (input.readSummary) return { recorded: false as const, reason: "an evaluator that read the implementer's summary is not independent" };
  const g = await governing(intentId);
  const { insertVerdict } = await import('../../repos/intents.ts');
  const row = await insertVerdict({ subjectKind: input.subjectKind, subjectRef: input.subjectRef, stage: 'COMPLETION', evaluatorKind: 'SEMANTIC', evaluator: input.evaluator, intent: g ? headerOf(g) : null, verdict: input.verdict, firstDivergence: input.divergence ? { stage: 'COMPLETION', code: 'SEMANTIC_DIVERGENCE', detail: input.divergence, routeTo: input.producer } : null, divergences: [] });
  return { recorded: true as const, id: row.id };
}

async function refereeBlock(scopeRef?: string) {
  const { listVerdicts } = await import('../../repos/intents.ts');
  const goalId = scopeRef?.replace(/^(?:planning|research):/, '') ?? null;
  const recent = goalId ? (await listVerdicts({ limit: 200 })).filter((v) => v.subjectRef.includes(goalId)).slice(0, 10) : [];
  const evaluator = await refereePlanningEvaluator({ record: false });
  return {
    evaluator: { verdict: evaluator.verdict, firstDivergence: evaluator.firstDivergence },
    verdicts: recent.map((v) => ({ subject: `${v.subjectKind} ${v.subjectRef}`, stage: v.stage, evaluator: v.evaluatorKind, verdict: v.verdict, firstDivergence: v.firstDivergence, intent: v.intent, at: v.createdAt })),
  };
}

/** The planning evaluator, judged by the referee: does it apply the owner-authorized definition of structural soundness? */
export async function refereePlanningEvaluator(opts: { record?: boolean } = {}) {
  const { evaluatorConformance } = await import('../../domain/instructionFidelity.ts');
  const cycle = await import('../../domain/planningCycle.ts');
  const { EVOLUTION_SUITES } = await import('../../domain/evolutionSuites.ts');
  const criteria = cycle.planReadiness({
    now: new Date().toISOString(), contract: null, current: null, checkProblems: null, review: null, openings: [], questions: [],
    research: { resolvedMin: [], answered: 0, exhausted: 0, reaskHours: 24, maxAskings: 3 }, cycle: { revisionToReviewMin: [], evidenceToRevisionMin: [] },
    planner: { result: null, hiddenCases: 0 }, linkOfField: () => null,
  }).criteria.map((c) => c.text).join(' | ');
  const v = evaluatorConformance({ evaluatorGoalText: cycle.PLANNING_GOAL, evaluatorGoalSource: cycle.PLANNING_GOAL_SOURCE, suiteTarget: EVOLUTION_SUITES.find((s) => s.name === 'planningReliability')?.target ?? null, superseded: cycle.SUPERSEDED_READINESS, readinessCriteriaText: criteria }, await governing('INT-PLANNING-SYSTEM'));
  const { insertVerdict } = await import('../../repos/intents.ts');
  if (opts.record !== false) await insertVerdict({ subjectKind: 'SPECIFICATION', subjectRef: 'planning-evaluator', stage: 'REVIEW', evaluatorKind: 'REFEREE', evaluator: 'instruction-fidelity referee', intent: v.intent, verdict: v.verdict, firstDivergence: v.firstDivergence, divergences: v.divergences }).catch(() => null);
  return v;
}
