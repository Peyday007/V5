/**
 * `npm run intent -- <command>` — the instruction-fidelity control plane on a terminal (§128).
 *
 *   snapshot              recompute the registry's digests from the owner release files (writes registry.json)
 *   verify                every registry version is verbatim in its pinned owner file and its digest recomputes
 *   corpus                run the historical regression corpus against the registry's intents (exit 1 on any miss)
 *   judge --file C.json   judge one claim against the governing intent (exit 1 on REFUSE)
 *   audit --file A.json   the independent intent audit: { requirements, artifact, completion } judged against the
 *                         governing intent's original words (exit 1 on FAIL). It accepts no implementer summary.
 *   finish-gate --ledger L.json [--intent-header H.json]
 *                         the finish checker's DONE gate: the registry verifies, the ledger's intent binding (if any)
 *                         is the governing version and digest, and no requirement asking for a production or live
 *                         outcome is closed by proxy evidence alone (tests, a PR, a deploy run, a file)
 *
 * No database is opened: the registry is the repository snapshot of the authoritative record, and production serves
 * the same digests (admin `intent show`, `brain_intent_status`).
 */
import fs from 'node:fs';
import { auditIntent, currentVersion, headerOf, judgeClaim, nextIntentVersion, type Claim, type EvidenceKind, type IntentHeader, type OwnerIntent } from '../server/domain/instructionFidelity.ts';
import { runCorpus } from '../server/domain/instructionFidelityCorpus.ts';
import { FIDELITY_INTENT, PLANNER_INTENT, REGISTRY_PATH, chainsFromRegistry, readRegistry } from '../server/services/intent/registry.ts';

const argv = process.argv.slice(2);
const cmd = argv[0] ?? 'verify';
const flag = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** A goal-scoped money intent fixture for the corpus's valid financial-probability control (never stored). */
export function moneyGoalFixture(): OwnerIntent {
  return nextIntentVersion({ intentId: 'INT-FIXTURE-MONEY-GOAL', verbatim: 'Reach $10,000 in net settled cash within 60 days, with at least a 90% probability of reaching the target.', sourceLocator: 'corpus fixture', actor: 'owner', actorKind: 'OWNER', createdAt: '2026-11-21T00:00:00.000Z', scope: { cycles: ['PLANNING'], goalId: 'goal-money' }, observableOutcome: 'the goal\'s target collected' }, null);
}

export function registryIntents(root = process.cwd()) {
  const { intents, problems } = chainsFromRegistry(readRegistry(root), root);
  return { intents, problems, planner: intents.filter((i) => i.intentId === PLANNER_INTENT), fidelity: intents.find((i) => i.intentId === FIDELITY_INTENT) ?? null };
}

/** The finish checker's evidence kinds, mapped to the gate's: only a production probe demonstrates a live outcome. */
const EVIDENCE_OF: Record<string, EvidenceKind> = { cmd: 'TESTS_PASSED', pr: 'MERGE', workflow: 'DEPLOYMENT', file: 'FILES_CREATED', http: 'PRODUCTION_DEMONSTRATION' };
const LIVE = /\bproduction\b|\blive\b|\bdemonstrat|\bresume\b|\bserves\b/i;
/** A command reads production when it reads the production host or a production workflow run's own output. */
const PRODUCTION_CMD = /fly\.dev|scripts\/intent-live-proof\.mjs/i;

const normLine = (t: string) => t.normalize('NFKC').replace(/^[^:]{0,80}:\s(?=[-\d])/, '').replace(/^\s*(?:[-*]|\d+\.)\s+/, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Which owner intent a ledger answers, read from its own words: the intent chain one of whose versions contains most of
 * the ledger's requirement texts. The ledger is bound to the LATEST version that contains them; if that is not the
 * chain's current version, the owner has superseded what the ledger was built from.
 */
export function ledgerIntent(ledger: { requirements: { text: string }[] }, intents: readonly OwnerIntent[]): { bound: OwnerIntent; current: OwnerIntent } | null {
  const texts = ledger.requirements.map((r) => normLine(r.text)).filter((t) => t.length > 12);
  if (!texts.length) return null;
  let best: { bound: OwnerIntent; current: OwnerIntent; hits: number } | null = null;
  for (const id of new Set(intents.map((i) => i.intentId))) {
    const chain = intents.filter((i) => i.intentId === id).sort((a, b) => a.version - b.version);
    for (const v of chain) {
      const body = v.verbatim.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
      const hits = texts.filter((t) => body.includes(t)).length;
      if (hits >= Math.ceil(texts.length / 2) && (!best || hits > best.hits || (hits === best.hits && v.intentId === best.bound.intentId && v.version > best.bound.version))) best = { bound: v, current: chain[chain.length - 1]!, hits };
    }
  }
  return best ? { bound: best.bound, current: best.current } : null;
}

export function finishGate(ledger: { requirements: { id: string; text: string; evidence: { kind: string; cmd?: string; run?: string; ids?: string[] }[] }[]; intent?: IntentHeader | null }, intents: readonly OwnerIntent[], problems: string[]) {
  const refusals: string[] = [...problems.map((p) => `registry: ${p}`)];
  // The intent the ledger answers: declared, or read from its own words.
  const found = ledgerIntent(ledger, intents);
  const declared = ledger.intent ?? (found ? headerOf(found.bound) : null);
  const chainId = declared?.intentId ?? null;
  const current = chainId ? [...intents].filter((i) => i.intentId === chainId).sort((a, b) => b.version - a.version)[0] ?? null : null;
  if (declared) {
    const d = judgeClaim({ kind: 'COMPLETION', subject: 'ENGINEERING_OUTCOME', intent: declared, evidence: [{ kind: 'PRODUCTION_DEMONSTRATION', ref: 'ledger' }], producer: 'finish checker' }, current);
    refusals.push(...d.violations.filter((v) => ['STALE_INTENT', 'WRONG_DIGEST', 'NO_GOVERNING_INTENT'].includes(v.code)).map((v) => `${v.code}: ${v.detail}`));
  }
  const kindsOf = (r: (typeof ledger.requirements)[number], seen = new Set<string>()): EvidenceKind[] => {
    if (seen.has(r.id)) return [];
    seen.add(r.id);
    return r.evidence.flatMap((e) => {
      if (e.kind === 'covered') return (e.ids ?? []).flatMap((id) => { const c = ledger.requirements.find((x) => x.id === id); return c ? kindsOf(c, seen) : []; });
      // The finish ledger stores a command's text as `run` (the CLI's `--cmd`).
      if (e.kind === 'cmd' && PRODUCTION_CMD.test(e.cmd ?? e.run ?? '')) return ['PRODUCTION_DEMONSTRATION' as EvidenceKind];
      return [EVIDENCE_OF[e.kind] ?? ('REPORT_PRODUCED' as EvidenceKind)];
    });
  };
  for (const r of ledger.requirements) {
    if (!LIVE.test(r.text)) continue;
    const kinds = kindsOf(r);
    if (kinds.length && !kinds.includes('PRODUCTION_DEMONSTRATION')) refusals.push(`${r.id}: asks for a production/live outcome but is closed only by ${[...new Set(kinds)].join(', ')} (Software deployment is not owner-outcome completion.)`);
  }
  // A ledger that asks for any production or live outcome is DONE only with production evidence somewhere in it.
  if (ledger.requirements.some((r) => LIVE.test(r.text)) && !ledger.requirements.some((r) => kindsOf(r).includes('PRODUCTION_DEMONSTRATION'))) refusals.push('the assignment asks for a production outcome and no requirement carries production evidence');
  return { verdict: refusals.length ? ('REFUSE' as const) : ('PASS' as const), intent: current ? headerOf(current) : declared, bound: declared, refusals };
}

function main(): number {
  const root = process.cwd();
  if (cmd === 'snapshot') {
    const reg = readRegistry(root);
    for (const decl of reg.intents) {
      let prev: OwnerIntent | null = null;
      for (const v of decl.versions) {
        const next = nextIntentVersion({ intentId: decl.intentId, verbatim: v.verbatim, sourceLocator: v.sourceLocator, actor: v.actor, actorKind: 'OWNER', createdAt: v.createdAt, scope: v.scope, observableOutcome: v.observableOutcome }, prev);
        v.digest = next.digest;
        prev = next;
      }
    }
    fs.writeFileSync(REGISTRY_PATH, `${JSON.stringify(reg, null, 2)}\n`);
    console.log(`${REGISTRY_PATH}: digests recomputed`);
    return 0;
  }
  const { intents, problems, planner, fidelity } = registryIntents(root);
  if (cmd === 'verify') {
    for (const i of intents) console.log(`${i.intentId} v${i.version} ${i.digest}${currentVersion(intents.filter((x) => x.intentId === i.intentId))!.version === i.version ? ' (governing)' : ' (superseded)'}`);
    for (const p of problems) console.log(`PROBLEM ${p}`);
    return problems.length ? 1 : 0;
  }
  if (cmd === 'corpus') {
    if (!fidelity || problems.length) {
      console.log(`registry does not verify: ${problems.join('; ')}`);
      return 1;
    }
    const rows = runCorpus({ planner, fidelity, moneyGoal: moneyGoalFixture() });
    for (const r of rows) console.log(`${r.ok ? 'ok  ' : 'MISS'} ${r.id} expect ${r.expect} got ${r.got} — ${r.title}${r.codes.length ? ` [${r.codes.join(', ')}]` : ''}`);
    return rows.every((r) => r.ok) ? 0 : 1;
  }
  const g = currentVersion(planner);
  if (cmd === 'judge') {
    const claim = JSON.parse(fs.readFileSync(flag('file')!, 'utf8')) as Claim;
    const d = judgeClaim(claim, g);
    console.log(JSON.stringify(d, null, 2));
    return d.verdict === 'PASS' ? 0 : 1;
  }
  if (cmd === 'audit') {
    const input = JSON.parse(fs.readFileSync(flag('file')!, 'utf8'));
    const id = (input.intentId as string | undefined) ?? PLANNER_INTENT;
    const intent = currentVersion(intents.filter((i) => i.intentId === id));
    if (!intent) return (console.log(`no intent ${id}`), 1);
    const r = auditIntent({ intent, requirements: input.requirements ?? [], artifact: input.artifact ?? { kind: 'IMPLEMENTATION', ref: 'unnamed', components: [] }, completion: input.completion ?? null });
    console.log(JSON.stringify(r, null, 2));
    return r.verdict === 'PASS' ? 0 : 1;
  }
  if (cmd === 'finish-gate') {
    const ledger = JSON.parse(fs.readFileSync(flag('ledger')!, 'utf8'));
    const header = flag('intent-header');
    if (header) ledger.intent = JSON.parse(fs.readFileSync(header, 'utf8'));
    const r = finishGate(ledger, intents, problems);
    console.log(JSON.stringify(r, null, 2));
    return r.verdict === 'PASS' ? 0 : 1;
  }
  console.log('usage: npm run intent -- snapshot | verify | corpus | judge --file C.json | audit --file A.json | finish-gate --ledger L.json [--intent-header H.json]');
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main());
