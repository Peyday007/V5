/**
 * `npm run engineering` — the engineering connector on a terminal.
 *
 * The same functions the MCP tools call, for a person or a Claude Code session
 * that is not holding the connector, and the one door that may write the
 * stronger evidence sources: CI, OPERATOR and REAL_PRODUCTION rows need a shell
 * (reaching it is the authentication, §26) and `--admin`, which is attribution
 * resolved against `users` rather than trusted.
 *
 *   policy     --paths a,b [--sha S --repo R] [--release] [--full]
 *   preflight  --objective "…" [--paths a,b] [--root-cause "…"] [--proposal "…"]
 *              [--outcome PRODUCTION_WORKING] [--broken] [--blast SMALL|MEDIUM|LARGE]
 *   lookup     --repo owner/name --key PROPERTY [--offline]
 *   record     --repo R --key K --status PROVEN|FAILED --source CI|OPERATOR|REAL_PRODUCTION
 *              --ref "…" [--sha S] [--scope a,b] --admin <email>
 *   invalidate --repo R --scope NAME --reason "…" --admin <email>
 *   next       --outcome LEVEL [--reached LEVEL] [--watch MINUTES] [--wait MINUTES] [--stop]
 *   duplicate  --proposal "…"
 *   idle       [--continue]
 *   report     interventions and the metrics they add up to, and the newest cycle reading
 *   cycle      [--repo owner/name] [--hours 72] [--to ISO] [--input DIR | --stdin] [--cycles]
 *              [--record (--admin <email> | --scheduled)]
 *              the engineering cycle (§115): per-stage durations, the limiting stage,
 *              releases, concurrency, verified improvements, competing corrections.
 *              Reads the forge (BRAIN_FORGE_TOKEN), or `gh api` JSON in DIR; --record
 *              stores it as ENGINEERING_CYCLE evidence the operator's detector reads.
 *              --stdin reads one CycleSources JSON (engineering-cycle.yml collects it
 *              with `gh api`); --scheduled attributes the record to Brain's schedule.
 *
 * Prints `ENGINEERING: OK` last, and only when nothing set a failing code.
 */
import { closeDatabase, initDatabase } from '../server/db/database.ts';
import { getUserByEmail } from '../server/repos/identity.ts';
import {
  EVIDENCE_SOURCES,
  OUTCOME_LEVELS,
  duplicateMechanismCheck,
  fullGateKey,
  nextEngineeringAction,
  preflight,
  testPolicy,
  type EvidenceSource,
  type EvidenceStatus,
  type OutcomeLevel,
} from '../server/domain/engineering.ts';
import {
  interventionMetrics,
  invalidateScope,
  listInterventions,
  recordEvidence,
  recordIntervention,
} from '../server/repos/engineering.ts';
import { lookupEvidence } from '../server/services/engineering/evidence.ts';
import { watchIdle } from '../server/services/engineering/watchdog.ts';
import {
  fetchCycleSources,
  loadCycleSources,
  measureAndRecord,
  readCycleSources,
  SCHEDULED_RECORDER,
  storedCycles,
} from '../server/services/engineering/cycle.ts';
import { parseRemote } from '../server/services/factory/forge.ts';
import type { CycleReading } from '../server/domain/engineeringCycle.ts';
import { readFileSync } from 'node:fs';

/** A reading without its per-cycle rows, which `--cycles` prints. */
function summarizeCycle(reading: CycleReading): Omit<CycleReading, 'cycles'> {
  const { cycles: _cycles, ...rest } = reading;
  return rest;
}

function flag(argv: string[], name: string): string | null {
  const at = argv.indexOf(`--${name}`);
  if (at === -1) return null;
  const value = argv[at + 1];
  return value === undefined || value.startsWith('--') ? '' : value;
}
const has = (argv: string[], name: string): boolean => argv.includes(`--${name}`);
const list = (value: string | null): string[] =>
  value ? value.split(',').map((one) => one.trim()).filter((one) => one.length > 0) : [];
async function failureMemorySection(goalId: string | null) {
  const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
  const { failureMemoryReport } = await import('../server/domain/failureMemory.ts');
  return failureMemoryReport(await listFailureEvents({ goalId, limit: 5000 }), { goalId });
}

const out = (value: unknown): void => {
  process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n`);
};

function fail(message: string): never {
  process.stderr.write(`ENGINEERING REFUSED: ${message}\n`);
  process.exit(2);
}

function outcome(value: string | null, fallback: OutcomeLevel): OutcomeLevel {
  if (!value) return fallback;
  if (!(OUTCOME_LEVELS as readonly string[]).includes(value)) fail(`--outcome must be one of ${OUTCOME_LEVELS.join(', ')}`);
  return value as OutcomeLevel;
}

async function resolveAdmin(argv: string[]): Promise<string> {
  const email = flag(argv, 'admin');
  if (!email) fail('--admin <email> says whose authority this carries, and it is required.');
  const person = await getUserByEmail(email);
  if (!person || !person.isBrainAdmin || person.disabled) {
    fail(`"${email}" resolves to no enabled administrator of this Brain (attribution, not authentication).`);
  }
  return person.id;
}

async function main(): Promise<void> {
  const [command, ...argv] = process.argv.slice(2);
  if (!command || command === 'help') {
    out('commands: policy, preflight, lookup, record, invalidate, next, duplicate, idle, report, cycle, failures');
    return;
  }
  await initDatabase();
  const actor = { actorType: 'OPERATOR', actorId: 'shell' };

  switch (command) {
    case 'policy': {
      const repo = flag(argv, 'repo');
      const sha = flag(argv, 'sha');
      const fullGate: { sqlite?: EvidenceStatus; postgres?: EvidenceStatus } = {};
      if (repo && sha) {
        fullGate.sqlite = (await lookupEvidence({ repository: repo, propertyKey: fullGateKey(sha, 'sqlite'), offline: has(argv, 'offline') })).status;
        fullGate.postgres = (await lookupEvidence({ repository: repo, propertyKey: fullGateKey(sha, 'postgres'), offline: has(argv, 'offline') })).status;
      }
      const policy = testPolicy({
        changedPaths: list(flag(argv, 'paths')),
        sha,
        releaseSha: has(argv, 'release'),
        proposesFullSuite: has(argv, 'full'),
        fullGate,
      });
      if (policy.fullSuiteRefused) {
        await recordIntervention({
          kind: 'REDUNDANT_TEST_BLOCKED',
          rule: 'RULE_3_NO_REDUNDANT_FULL_SUITES',
          attemptedAction: `full suite${sha ? ` on ${sha}` : ''}`,
          replacementAction: policy.commands.join(' && ') || 'no test run',
          minutesAvoided: 20,
          taskRef: flag(argv, 'task'),
          ...actor,
        });
      }
      out({ ...policy, fullGate });
      break;
    }
    case 'preflight': {
      const objective = flag(argv, 'objective');
      if (!objective) fail('--objective is required');
      const blast = flag(argv, 'blast');
      const envelope = preflight({
        objective,
        intendedOutcome: outcome(flag(argv, 'outcome'), 'PRODUCTION_WORKING'),
        changedPaths: list(flag(argv, 'paths')),
        knownRootCause: flag(argv, 'root-cause'),
        productionBroken: has(argv, 'broken'),
        blastRadius: blast === 'MEDIUM' || blast === 'LARGE' ? blast : 'SMALL',
        proposedAction: flag(argv, 'proposal'),
      });
      if (envelope.proposalRefused) {
        await recordIntervention({
          kind: 'OVERENGINEERING_BLOCKED',
          rule: 'RULE_1_MINIMUM_SUFFICIENT_FIX',
          attemptedAction: flag(argv, 'proposal') ?? '',
          replacementAction: envelope.proposalRefused,
          taskRef: flag(argv, 'task'),
          ...actor,
        });
      }
      const { consultAtPreflight } = await import('../server/services/failureMemory/guard.ts');
      const { envelopeIntent } = await import('../server/services/intent/registry.ts');
      out({ ...envelope, failureHistory: await consultAtPreflight({ known: envelope.knownFailures, humanAuthorityRequired: envelope.humanAuthorityRequired, taskRef: flag(argv, 'task') }), intent: envelopeIntent() });
      break;
    }
    case 'lookup': {
      const repo = flag(argv, 'repo');
      const key = flag(argv, 'key');
      if (!repo || !key) fail('--repo and --key are required');
      out(await lookupEvidence({ repository: repo, propertyKey: key, offline: has(argv, 'offline') }));
      break;
    }
    case 'record': {
      const repo = flag(argv, 'repo');
      const key = flag(argv, 'key');
      const status = flag(argv, 'status');
      const source = flag(argv, 'source');
      const ref = flag(argv, 'ref');
      if (!repo || !key || !status || !source || !ref) fail('--repo, --key, --status, --source and --ref are required');
      if (!['PROVEN', 'FAILED', 'STALE', 'UNKNOWN'].includes(status)) fail('--status is PROVEN, FAILED, STALE or UNKNOWN');
      if (!(EVIDENCE_SOURCES as readonly string[]).includes(source)) fail(`--source is one of ${EVIDENCE_SOURCES.join(', ')}`);
      const adminId = await resolveAdmin(argv);
      const id = await recordEvidence({
        repository: repo,
        propertyKey: key,
        status: status as EvidenceStatus,
        source: source as EvidenceSource,
        evidenceRef: ref,
        codeSha: flag(argv, 'sha'),
        invalidationScope: list(flag(argv, 'scope')),
        recordedByType: 'OPERATOR',
        recordedById: adminId,
      });
      out({ recorded: id });
      break;
    }
    case 'invalidate': {
      const repo = flag(argv, 'repo');
      const scope = flag(argv, 'scope');
      const reason = flag(argv, 'reason');
      if (!repo || !scope || !reason) fail('--repo, --scope and --reason are required');
      const adminId = await resolveAdmin(argv);
      out({ invalidated: await invalidateScope({ repository: repo, scope, reason, recordedByType: 'OPERATOR', recordedById: adminId }) });
      break;
    }
    case 'next': {
      const watch = flag(argv, 'watch');
      const wait = flag(argv, 'wait');
      const decision = nextEngineeringAction({
        intendedOutcome: outcome(flag(argv, 'outcome'), 'PRODUCTION_WORKING'),
        reached: flag(argv, 'reached') ? outcome(flag(argv, 'reached'), 'PLAN') : null,
        runningProcess: watch ? { observable: true, expectedMinutes: Number(watch) } : null,
        proposedWaitMinutes: wait ? Number(wait) : null,
        proposingToStop: has(argv, 'stop'),
        independentWorkAvailable: has(argv, 'independent'),
      });
      for (const one of decision.interventions) {
        await recordIntervention({
          kind: one.kind,
          rule: one.kind === 'BAD_WAIT_BLOCKED' ? 'RULE_4_NO_DUMB_WAITING' : 'RULE_5_USER_OUTCOME_DEFINES_DONE',
          attemptedAction: one.attempted,
          replacementAction: one.replacement,
          minutesAvoided: one.minutesAvoided,
          taskRef: flag(argv, 'task'),
          ...actor,
        });
      }
      out(decision);
      break;
    }
    case 'duplicate': {
      const proposal = flag(argv, 'proposal');
      if (!proposal) fail('--proposal is required');
      out(duplicateMechanismCheck({ proposal, whyExtensionFails: flag(argv, 'why') }));
      break;
    }
    case 'idle':
      out(await watchIdle({ continueWork: has(argv, 'continue') }));
      break;
    case 'report': {
      const [cycle] = await storedCycles({ limit: 1 });
      out({
        metrics: await interventionMetrics(),
        recent: await listInterventions(20),
        cycle: cycle ? { recordedAt: cycle.createdAt, change: cycle.change, ...summarizeCycle(cycle.reading) } : null,
        failureMemory: await failureMemorySection(flag(argv, 'goal') ?? null),
      });
      break;
    }
    case 'failures': {
      // The shared failure memory: the catalog (every lesson, whatever the window) and what ran at the entry points.
      const { MECHANISMS, OBSERVATIONS } = await import('../server/domain/failureMemory.ts');
      out({
        mechanisms: MECHANISMS.map((m) => ({ id: m.id, title: m.title, status: m.status, causeStatus: m.causeStatus, cycles: m.cycles, checks: m.checks.map((c) => `${c.id}@${c.entryPoint} (${c.kind}, ${c.owner})`), observations: OBSERVATIONS.filter((o) => o.mechanismId === m.id).map((o) => o.id) })),
        report: await failureMemorySection(flag(argv, 'goal') ?? null),
      });
      break;
    }
    case 'cycle': {
      const repository = flag(argv, 'repo') ?? 'peyday007/v5';
      const hours = Number(flag(argv, 'hours') ?? '72');
      if (!Number.isFinite(hours) || hours <= 0) fail('--hours must be a positive number');
      const to = flag(argv, 'to') || new Date().toISOString();
      const from = new Date(Date.parse(to) - hours * 3_600_000).toISOString();
      // The production image carries no `.github/` (Dockerfile), so the scheduled
      // reading on the machine names the branch its runner read from the checkout;
      // only a terminal inside the repository falls back to the file.
      const branch = flag(argv, 'branch') || readFileSync(new URL('../.github/CANONICAL_BRANCH', import.meta.url), 'utf8').trim();
      const input = flag(argv, 'input');
      let sources;
      if (has(argv, 'stdin')) sources = await readCycleSources(process.stdin, repository, branch);
      else if (input) sources = loadCycleSources(input, repository, branch);
      else {
        const forge = parseRemote(`https://github.com/${repository}`);
        if (!forge) fail(`"${repository}" is not owner/name`);
        sources = await fetchCycleSources(forge, branch, { from, to });
      }
      // A person's reading carries their attribution; the schedule's is Brain's own (engineering-cycle.yml).
      const scheduled = has(argv, 'scheduled');
      const recordedById = has(argv, 'record') ? (scheduled ? SCHEDULED_RECORDER : await resolveAdmin(argv)) : undefined;
      const result = await measureAndRecord(sources, { from, to }, {
        record: has(argv, 'record'),
        recordedById,
        recordedByType: scheduled ? 'BRAIN' : 'OPERATOR',
      });
      out({
        recorded: result.recorded,
        failuresReported: result.failuresReported,
        failuresCleared: result.failuresCleared,
        change: result.change,
        ...summarizeCycle(result.reading),
        ...(has(argv, 'cycles') ? { cycles: result.reading.cycles } : {}),
      });
      break;
    }
    default:
      process.exitCode = 2;
      process.stderr.write(`ENGINEERING REFUSED: "${command}" is not a command.\n`);
  }
  await closeDatabase();
  if (!process.exitCode) out('ENGINEERING: OK');
}

await main();
