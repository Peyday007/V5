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
import { auditIntent, currentVersion, headerOf, judgeClaim, nextIntentVersion, refereeVerdict, type Claim, type EvidenceKind, type IntentHeader, type OwnerIntent } from '../server/domain/instructionFidelity.ts';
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
/** A command reads production when it reads the production host or a production workflow run's own output. */
const PRODUCTION_CMD = /fly\.dev|scripts\/intent-live-proof\.mjs/i;

/**
 * What a requirement asks for, read from the role its words play in the sentence rather than from the words alone.
 *
 * Until 2026-12-03 any requirement that contained "production", "live", "demonstrat", "resume" or "serves" had to be
 * closed by a production probe. That refused "Defer documentation-only production merges" (an instruction NOT to do a
 * production action), "Distinguish production functionality, staged implementation and unverified claims" (what a
 * report must contain) and "What was independently demonstrated." (a report heading) whatever evidence they carried.
 * The owner's ruling (2026-12-03T20:16Z): "Evidence requirements must follow the actual semantics of the requirement,
 * not isolated words."
 *
 * The correction only ever EXEMPTS; it never adds a kind of evidence. Two shapes are exempt, and only in their plain
 * form:
 * - CONSTRAINT: a clause that forbids or defers the agent's own action ("Do not", "Never", "Avoid", "Defer", "Refrain
 *   from"), where every production word sits inside that action ("Defer documentation-only production merges until
 *   they can be included without unnecessary deployment activity"). It is not exempt when a production word follows a
 *   condition, a contrast, a second demand or a clause break ("Do not declare it done without production evidence",
 *   "Do not merely merge — it must be live"), nor when what it forbids is harm to production itself ("Never leave
 *   production broken", "Do not disrupt production"): that is a demand on production's state, which a probe shows.
 * - REPORT: a clause that a reporting verb leads (report, distinguish, list, describe, explain, summarize) or a listed
 *   question heading that names no production ("- What was independently demonstrated."), with no condition and no
 *   second demand in it
 *   ("Report when production serves the release" and "List the routes and verify each returns 200" stay strict).
 * Everything else that names production, live or serving is PRODUCTION, and a demonstration or a resumption is
 * OPERATIONAL; both need a production probe, exactly as before. A lead-in that names production ("Production
 * acceptance: …") makes its sentence PRODUCTION. Every exempt sentence of every program release file is pinned in
 * tests/fixtures/intent-exempt.json, so widening an exemption fails a test (independent review, 2026-12-03).
 * `npm run intent -- asks --ledger F` prints each call.
 */
export type RequirementAsk = 'PRODUCTION' | 'OPERATIONAL' | 'REPORT' | 'CONSTRAINT' | 'NONE';
const PRODUCTION_WORDS = /\bproduction\b|\blive\b|\bserves?\b|\bserving\b/i;
const OPERATION_WORDS = /\bdemonstrat|\bresum(?:e|es|ed|ing)\b/i;
const REPORT_VERB = /^(?:report|distinguish|list|describe|explain|summari[sz]e)\b/i;
const QUESTION_HEAD = /^(?:what|which|whether)\b/i;
const FORBID = /^(?:do not|don't|never|avoid|defer|refrain from)\b/i;
/** Anything after which a production word may be a demand: a condition, a contrast, a second demand, a clause break. */
// A word counts only standing alone: "documentation-only" is not "only".
const CONDITION_OR_DEMAND = String.raw`(?<![\w-])(?:until|unless|before|after|once|when|whenever|if|without|only|except|but|instead|rather|so that|then|verify|verified|ensure|confirm|check|prove|make sure|must|should|need|needs|keep|get)(?![\w-])`;
const STRICT_AFTER = new RegExp(String.raw`${CONDITION_OR_DEMAND}|[,:;—–]|\s-\s`, 'i');
/** A report clause may list with commas; a condition, a second demand or any other break makes it strict. */
const NOT_PLAIN = new RegExp(String.raw`${CONDITION_OR_DEMAND}|[:;—–]|\s-\s`, 'i');
/** What a forbidding clause forbids when it is harm to production's own state. */
const HARM = /\b(?:disrupt\w*|destruct\w*|break\w*|broke|broken|overload\w*|harm\w*|degrad\w*|damag\w*|leave|let|allow|regress\w*|outage|fail\w*|down)\b/i;

export function requirementAsk(text: string): RequirementAsk {
  let t = text.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (/^#/.test(t)) return 'NONE';
  const ENUM = /^(?:[-*•]|\d+[.)]|[A-Za-z][.)])\s+/;
  const listed = ENUM.test(t);
  t = t.replace(ENUM, '');
  // The lead-in the ledger carries before the owner's sentence ("Reviewers must actively identify: …", "Production
  // acceptance: …"). It never exempts; a lead that names production or a demonstration makes its sentence that demand.
  let lead = '';
  const m = /^([^:]{1,80}):\s+(.+)$/.exec(t);
  if (m && /^[A-Z0-9-]/.test(m[2]!)) {
    lead = m[1]!;
    t = m[2]!.replace(ENUM, '');
  }
  // Each sentence, and each clause after a semicolon or an item dash, is read on its own; the strictest reading wins.
  const clauses = t.split(/(?<=[.!?]["”’)]?)\s+(?=["“(]?[A-Z])|;\s+|\s+-\s+(?=[A-Z])/).filter((c) => c.trim());
  const asks = clauses.map((c) => askOfClause(c.trim(), listed && clauses.length === 1));
  const own: RequirementAsk = asks.includes('PRODUCTION') ? 'PRODUCTION' : asks.includes('OPERATIONAL') ? 'OPERATIONAL' : (asks.find((a) => a !== 'NONE') ?? 'NONE');
  if (lead && PRODUCTION_WORDS.test(lead) && own !== 'PRODUCTION') return 'PRODUCTION';
  if (lead && OPERATION_WORDS.test(lead) && own === 'NONE') return 'OPERATIONAL';
  return own;
}

function askOfClause(s: string, listed: boolean): RequirementAsk {
  const prod = PRODUCTION_WORDS.test(s);
  const strict: RequirementAsk = prod ? 'PRODUCTION' : 'OPERATIONAL';
  if (!prod && !OPERATION_WORDS.test(s)) return 'NONE';
  // Where a condition, contrast, second demand or break first appears: a production word at or after it may be a demand.
  const breakAt = (from: number) => {
    const i = s.slice(from).search(STRICT_AFTER);
    return i < 0 ? s.length : from + i;
  };
  const namedAfter = (at: number) => PRODUCTION_WORDS.test(s.slice(at)) || OPERATION_WORDS.test(s.slice(at));
  const f = FORBID.exec(s);
  if (f) {
    if (HARM.test(s) && prod) return 'PRODUCTION';
    return namedAfter(breakAt(f[0].length)) ? strict : 'CONSTRAINT';
  }
  const r = REPORT_VERB.exec(s);
  // "Distinguish production functionality, staged implementation and unverified claims": commas in a plain list are
  // allowed in a report clause; a condition or a second demand is not.
  const plainList = (from: number) => s.slice(from).search(NOT_PLAIN) < 0;
  if (r && plainList(r[0].length)) return 'REPORT';
  // A listed question heading is exempt only when it asks what was demonstrated; "- Which production routes work." may be
  // read as asking that they work, so a heading that names production stays strict.
  if (listed && !prod && QUESTION_HEAD.test(s) && plainList(0) && !/,/.test(s)) return 'REPORT';
  return strict;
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

export function finishGate(ledger: { sessionId?: string; requirements: { id: string; text: string; evidence: { kind: string; cmd?: string; run?: string; ids?: string[] }[] }[]; intent?: IntentHeader | null; semantic?: SemanticJudgment | null }, intents: readonly OwnerIntent[], problems: string[]) {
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
