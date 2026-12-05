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
 *                         outcome is closed by proxy evidence alone (tests, a PR, a deploy run, a file) — and the
 *                         instruction referee's verdict on the DONE claim: ACCEPTED, or REJECTED with its first divergence
 *   semantic --session S --evaluator E --verdict FAITHFUL|DIVERGES [--divergence T] [--intent ID] [--read-summary]
 *                         record an independent evaluator's semantic judgment of a session's work against the verbatim
 *                         intent (refused when the evaluator is the session itself)
 *
 * No database is opened: the registry is the repository snapshot of the authoritative record, and production serves
 * the same digests (admin `intent show`, `brain_intent_status`).
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditIntent, currentVersion, headerOf, judgeClaim, nextIntentVersion, refereeVerdict, type Claim, type EvidenceKind, type IntentHeader, type OwnerIntent } from '../server/domain/instructionFidelity.ts';
import { runCorpus } from '../server/domain/instructionFidelityCorpus.ts';
import { DISCOVERY_INTENT, FIDELITY_INTENT, PLANNER_INTENT, PLANNING_LOOP_INTENT, REGISTRY_PATH, chainsFromRegistry, readRegistry } from '../server/services/intent/registry.ts';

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
  const last = (id: string) => currentVersion(intents.filter((i) => i.intentId === id));
  return { intents, problems, planner: intents.filter((i) => i.intentId === PLANNER_INTENT), fidelity: intents.find((i) => i.intentId === FIDELITY_INTENT) ?? null, planningLoop: last(PLANNING_LOOP_INTENT), discovery: last(DISCOVERY_INTENT) };
}

/** The finish checker's evidence kinds, mapped to the gate's: only a production probe demonstrates a live outcome. */
const EVIDENCE_OF: Record<string, EvidenceKind> = { cmd: 'TESTS_PASSED', pr: 'MERGE', workflow: 'DEPLOYMENT', file: 'FILES_CREATED', http: 'PRODUCTION_DEMONSTRATION' };
/**
 * A command reads production when it requests the production host or runs the production workflow run's own proof.
 * Naming either is not reading it: until 2026-12-04 any command containing "fly.dev" or the proof script's path counted,
 * so `grep -q https://app.fly.dev docs/RESULT.md` or `test -f scripts/intent-live-proof.mjs` closed a production outcome.
 */
const PRODUCTION_CMD = /(?:^|[\s;&|(`$])(?:curl|wget|http|https)\s[^;&|]*https?:\/\/[\w.-]+\.fly\.dev\b|(?:^|[\s;&|(`$])(?:node|tsx|npx\s+tsx)\s+(?:\.\/)?scripts\/intent-live-proof\.mjs\b/i;
/** A probe of this machine or a private network is a local test, whatever kind of evidence carries it. */
const LOCAL_URL = /^https?:\/\/(?:localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|[^/:?#]*\.(?:local|internal|localhost)(?=[/:?#]|$))/i;

/**
 * What a requirement asks for, for the evidence it needs.
 *
 * Until 2026-12-03 any requirement naming production, live, serving, a demonstration or a resumption had to be closed by
 * a production probe, which refused "Defer documentation-only production merges …" (an instruction NOT to act), a list
 * of what a report must distinguish, and a report heading, whatever evidence they carried. The owner's ruling
 * (2026-12-03T20:16Z): "Evidence requirements must follow the actual semantics of the requirement, not isolated words."
 *
 * Two attempts to read the semantics with word rules were rejected by independent review the same day: each exempted
 * sentences an owner could plainly mean as production demands ("Never skip the production deploy", "Report and fix any
 * production errors", "Do not declare it done without production evidence"). So the semantics are not guessed here.
 * The gate stays strict for every such sentence, exactly as before, and exempts only a sentence an independent
 * reviewer has judged, one by one, to be a constraint on the agent's own action or report content:
 * objectives/intents/evidence-exemptions.json, matched on the normalized sentence. That file is under CODEOWNERS, and
 * an entry is added only with the review recorded beside it. The correction never adds a kind of evidence.
 */
export type RequirementAsk = 'PRODUCTION' | 'OPERATIONAL' | 'REPORT' | 'CONSTRAINT' | 'NONE';
const PRODUCTION_WORDS = /\bproduction\b|\blive\b|\bserves?\b|\bserving\b/i;
const OPERATION_WORDS = /\bdemonstrat|\bresum(?:e|es|ed|ing)\b/i;
export const EXEMPTIONS_FILE = 'objectives/intents/evidence-exemptions.json';

/**
 * The digest of the reviewed exemption list. A list that differs is not used (no sentence is exempt) and the gate
 * refuses, so changing what the gate exempts takes a change to this line too — a reviewed code change, never a quiet
 * data edit by the session the gate judges (third independent review, 2026-12-03).
 */
export const EXEMPTIONS_SHA256 = '44327d69cf69bbc9266fc5fd993fe3b502d0afd4b4cf0de4d3209b927a8ed5c1';

/** The sentence as written: a list marker, spacing, case and final punctuation aside. A lead-in is part of it. */
export function exemptionKey(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '').toLowerCase().replace(/[.!?]+$/, '');
}

/** Resolved from this file, not from the working directory. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let exemptions: { map: Map<string, 'REPORT' | 'CONSTRAINT'>; problem: string | null } | null = null;
export function exemptionsOf(): { map: Map<string, 'REPORT' | 'CONSTRAINT'>; problem: string | null } {
  return (exemptions ??= loadExemptions(path.join(REPO_ROOT, EXEMPTIONS_FILE)));
}

/** Read an exemption list, and use it only at the reviewed digest: anything else exempts nothing and says why. */
export function loadExemptions(file: string, expected = EXEMPTIONS_SHA256): { map: Map<string, 'REPORT' | 'CONSTRAINT'>; problem: string | null } {
  if (!fs.existsSync(file)) return { map: new Map(), problem: `${EXEMPTIONS_FILE} is missing; no requirement is exempt` };
  const bytes = fs.readFileSync(file);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== expected) return { map: new Map(), problem: `${EXEMPTIONS_FILE} differs from its reviewed digest (${digest.slice(0, 12)} ≠ ${expected.slice(0, 12)}); no requirement is exempt until the change is reviewed and the digest in scripts/intent.ts updated` };
  const rows = (JSON.parse(bytes.toString('utf8')) as { exemptions: { text: string; ask: 'REPORT' | 'CONSTRAINT'; why: string }[] }).exemptions;
  return { map: new Map(rows.filter((r) => (r.ask === 'REPORT' || r.ask === 'CONSTRAINT') && r.why?.trim()).map((r) => [exemptionKey(r.text), r.ask])), problem: null };
}

export function requirementAsk(text: string): RequirementAsk {
  const prod = PRODUCTION_WORDS.test(text);
  if (!prod && !OPERATION_WORDS.test(text)) return 'NONE';
  const exempt = exemptionsOf().map.get(exemptionKey(text));
  if (exempt) return exempt;
  return prod ? 'PRODUCTION' : 'OPERATIONAL';
}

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

/** An independent evaluator's semantic judgment of a session's work, kept beside its finish ledger. */
export interface SemanticJudgment { session: string; evaluator: string; verdict: 'FAITHFUL' | 'DIVERGES'; divergence: string | null; readSummary: boolean; intent: IntentHeader | null; at: string; proof?: SemanticProof | null }
/**
 * What the evaluator's own transcript shows, read by the gate rather than taken from the judgment file: that a separate
 * agent (a subagent of the session, never the session itself) read the owner's release file, did not read the
 * implementer's work record, and ran the semantic command itself.
 */
export interface SemanticProof { transcript: string | null; readSource: boolean; readSummary: boolean; ranCommand: boolean }

/** Find the subagent transcript that recorded a session's semantic judgment, and what it read before recording it. */
export function semanticProof(root: string, session: string, intentSource: string | null, home = process.env['HOME'] ?? ''): SemanticProof {
  const none: SemanticProof = { transcript: null, readSource: false, readSummary: false, ranCommand: false };
  const dir = `${home}/.claude/projects/${root.replace(/[^A-Za-z0-9]/g, '-')}/${session}/subagents`;
  if (!fs.existsSync(dir)) return none;
  const base = intentSource ? intentSource.split('/').pop()!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : null;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
    const text = fs.readFileSync(`${dir}/${f}`, 'utf8');
    // Only the agent's own tool calls count — a Read of the file, or a shell command that reads it — never the prompt
    // it was given, which may name the same paths.
    const cmd = text.search(new RegExp(`"command":"[^"]*intent -- semantic[^"]*--session ${session}`));
    if (cmd < 0) continue;
    const before = text.slice(0, cmd);
    const read = (name: string) => new RegExp(`"(?:file_path":\\s*"[^"]*|command":"[^"]*)${name}`).test(before);
    return { transcript: f, readSource: !!base && read(base), readSummary: read('WORK-RECORD\\.md'), ranCommand: true };
  }
  return none;
}
export const semanticPath = (root: string, session: string) => `${root}/.claude/finish-job/${session}.semantic.json`;

export function finishGate(ledger: { sessionId?: string; requirements: { id: string; text: string; evidence: { kind: string; cmd?: string; run?: string; ids?: string[]; url?: string }[] }[]; intent?: IntentHeader | null; semantic?: SemanticJudgment | null }, intents: readonly OwnerIntent[], problems: string[]) {
  const refusals: string[] = [...problems.map((p) => `registry: ${p}`)];
  const listProblem = exemptionsOf().problem;
  if (listProblem) refusals.push(`exemptions: ${listProblem}`);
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
      if (e.kind === 'http' && e.url && LOCAL_URL.test(e.url)) return ['TESTS_PASSED' as EvidenceKind];
      return [EVIDENCE_OF[e.kind] ?? ('REPORT_PRODUCED' as EvidenceKind)];
    });
  };
  for (const r of ledger.requirements) {
    const ask = requirementAsk(r.text);
    if (ask !== 'PRODUCTION' && ask !== 'OPERATIONAL') continue;
    const kinds = kindsOf(r);
    // Both are demonstrated only on production, as before the correction: it exempts plain constraints and report items
    // and adds no kind of evidence (independent review, 2026-12-03).
    if (kinds.length && !kinds.includes('PRODUCTION_DEMONSTRATION')) refusals.push(`${r.id}: asks for ${ask === 'PRODUCTION' ? 'a production/live outcome' : 'a behaviour demonstrated in operation'} but is closed only by ${[...new Set(kinds)].join(', ')} (Software deployment is not owner-outcome completion.)`);
  }
  // A ledger that asks for any production outcome is DONE only with production evidence somewhere in it.
  if (ledger.requirements.some((r) => ['PRODUCTION', 'OPERATIONAL'].includes(requirementAsk(r.text))) && !ledger.requirements.some((r) => kindsOf(r).includes('PRODUCTION_DEMONSTRATION'))) refusals.push('the assignment asks for a production outcome and no requirement carries production evidence');
  /*
   * The instruction referee on the DONE claim (release 02): the ledger must carry the governing intent, its evidence
   * must demonstrate the requested outcome (a deploy, a merge, tests or a file never does), and an evaluator that read
   * the verbatim intent — not this session's summary, and not this session — must have judged the work faithful. A
   * judgment of another intent version is not a judgment of this one.
   */
  let referee: ReturnType<typeof refereeVerdict> | null = null;
  if (declared) {
    // A judgment counts only when its evaluator's own transcript proves it: a separate agent, which read the owner's
    // release file before judging and ran the command itself. A judgment of another intent version is not one of this.
    const p = ledger.semantic?.proof ?? null;
    const proven = !!p && !!p.transcript && p.readSource && p.ranCommand;
    const s = ledger.semantic && proven && ledger.semantic.intent?.digest === current?.digest && ledger.semantic.evaluator !== ledger.sessionId ? { ...ledger.semantic, readSummary: ledger.semantic.readSummary || !!p?.readSummary } : null;
    const evidence = ledger.requirements.flatMap((r) => kindsOf(r)).map((kind) => ({ kind, ref: 'ledger' }));
    referee = refereeVerdict({ kind: 'DONE_CLAIM', ref: `ledger:${ledger.sessionId ?? 'session'}`, carries: declared, claim: { kind: 'COMPLETION', subject: 'ENGINEERING_OUTCOME', evidence, producer: `session ${ledger.sessionId ?? '?'}` }, semantic: s ? { verdict: s.verdict, divergence: s.divergence, evaluator: s.evaluator, readSummary: s.readSummary } : null, semanticRequired: true }, current);
    if (referee.verdict === 'REJECTED' && referee.firstDivergence) refusals.push(`REFEREE REJECTED at ${referee.firstDivergence.stage}: ${referee.firstDivergence.code} — ${referee.firstDivergence.detail}`);
  }
  return { verdict: refusals.length ? ('REFUSE' as const) : ('PASS' as const), intent: current ? headerOf(current) : declared, bound: declared, refusals, referee: referee ? { verdict: referee.verdict, firstDivergence: referee.firstDivergence } : null };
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
  const { intents, problems, planner, fidelity, planningLoop, discovery } = registryIntents(root);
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
    const rows = runCorpus({ planner, fidelity, moneyGoal: moneyGoalFixture(), planningLoop, discovery });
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
  if (cmd === 'asks') {
    // What the gate reads each requirement as asking for, so a reviewer can check every call it makes.
    const ledger = JSON.parse(fs.readFileSync(flag('ledger')!, 'utf8')) as { requirements: { id: string; text: string }[] };
    for (const r of ledger.requirements) console.log(`${requirementAsk(r.text).padEnd(11)} ${r.id} ${r.text.replace(/\s+/g, ' ').slice(0, 140)}`);
    return 0;
  }
  if (cmd === 'finish-gate') {
    const ledger = JSON.parse(fs.readFileSync(flag('ledger')!, 'utf8'));
    const header = flag('intent-header');
    if (header) ledger.intent = JSON.parse(fs.readFileSync(header, 'utf8'));
    if (ledger.sessionId && ledger.semantic === undefined && fs.existsSync(semanticPath(root, ledger.sessionId))) {
      const j = JSON.parse(fs.readFileSync(semanticPath(root, ledger.sessionId), 'utf8')) as SemanticJudgment;
      const source = readRegistry(root).intents.find((i) => i.intentId === j.intent?.intentId)?.versions.at(-1)?.source ?? null;
      ledger.semantic = { ...j, proof: semanticProof(root, ledger.sessionId, source) };
    }
    const r = finishGate(ledger, intents, problems);
    console.log(JSON.stringify(r, null, 2));
    return r.verdict === 'PASS' ? 0 : 1;
  }
  if (cmd === 'semantic') {
    const session = flag('session');
    const evaluator = flag('evaluator');
    const verdict = flag('verdict');
    if (!session || !evaluator || (verdict !== 'FAITHFUL' && verdict !== 'DIVERGES')) return (console.log('semantic needs --session, --evaluator and --verdict FAITHFUL|DIVERGES'), 2);
    if (evaluator === session) return (console.log('refused: the evaluator is the session whose work it judges; semantic fidelity is never self-certified'), 1);
    if (argv.includes('--read-summary')) return (console.log("refused: an evaluator that read the implementer's summary is not independent"), 1);
    const id = flag('intent') ?? FIDELITY_INTENT;
    const intent = currentVersion(intents.filter((i) => i.intentId === id));
    if (!intent) return (console.log(`no intent ${id}`), 1);
    const j: SemanticJudgment = { session, evaluator, verdict, divergence: flag('divergence') ?? null, readSummary: false, intent: headerOf(intent), at: new Date().toISOString() };
    fs.writeFileSync(semanticPath(root, session), `${JSON.stringify(j, null, 2)}\n`);
    console.log(JSON.stringify(j, null, 2));
    return 0;
  }
  console.log('usage: npm run intent -- snapshot | verify | corpus | judge --file C.json | audit --file A.json | finish-gate --ledger L.json [--intent-header H.json]');
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main());
