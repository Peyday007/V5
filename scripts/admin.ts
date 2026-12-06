/**
 * `npm run admin` — emergency administration, on a terminal rather than a page.
 *
 * ---------------------------------------------------------------------------
 * Why this exists, and why it is not a website
 * ---------------------------------------------------------------------------
 *
 * The operator console held two different kinds of thing and treated them as
 * one. Some were decisions a person makes about their own project — what
 * Russell may spend, whether to approve a plan, whether to connect a site —
 * and those belong on the surface they already use; they are in Needs You and
 * Connected sites now. The rest were **internal machinery**: hand-queueing a
 * work item, starting a packet by id, reissuing a verification that finished
 * without performing, archiving an identity. Those are not a workflow, and a
 * browser page for them is a standing invitation to operate the inside of the
 * Brain by hand.
 *
 * So they moved here. Reaching this shell is the authentication — the same
 * reasoning `verify-hosted.ts` and `authorize-gap-policy.ts` already run on —
 * and `--admin` is the attribution, resolved against the database rather than
 * trusted, because an audit row with no author answers nothing later.
 *
 * **It issues no site credential.** Connecting a site is a person's decision
 * and it lives in Connected sites, which shows the secret once to somebody
 * signed in. A terminal that could mint one would be the console again, with
 * fewer witnesses.
 *
 *   npm run admin -- people list
 *   npm run admin -- people foundation
 *   npm run admin -- people rename <user|email> "A Name" --admin someone@example.com
 *   npm run admin -- capacity show
 *   npm run admin -- capacity adopt <user|email> <trig_…> --admin someone@example.com
 *   npm run admin -- workers list
 *   npm run admin -- workers create <name> [display name] --admin someone@example.com
 *   npm run admin -- routing show
 *   npm run admin -- routing check <worker> <bin>
 *   npm run admin -- workers disable <name> --admin someone@example.com
 *   npm run admin -- workers archive <name> --admin someone@example.com
 *   npm run admin -- research start <project> --admin someone@example.com
 *   npm run admin -- research start <project> --goal <goalId> --packet-key <key> [--bucket <id>] --admin someone@example.com
 *   npm run admin -- research goal create <project> --name "…" --max-packets N --max-fragments N --deadline ISO [--assignment "…" --layer <name|id>] --admin someone@example.com
 *   npm run admin -- research goal show <goalId>
 *   npm run admin -- research goal list <project>
 *   npm run admin -- projects list
 *   npm run admin -- projects create "A name" --admin someone@example.com
 *   npm run admin -- access grant <worker> <project> --admin someone@example.com
 *   npm run admin -- access grant-planning <worker> <project> --admin someone@example.com   (adds operator:act for brain_planning_*)
 *   npm run admin -- access revoke <worker> <project> --admin someone@example.com
 *   npm run admin -- goals own <goalId> --admin someone@example.com   (the administrator becomes the goal's owner, as PATCH /api/goals/:id/terms)
 *   npm run admin -- queue list <project>
 *   npm run admin -- packets list <project>
 *   npm run admin -- packets approve <orchestration> --admin someone@example.com
 *   npm run admin -- packets retry-fragment <fragment> --admin someone@example.com
 *   npm run admin -- cash prepare <project> --json-b64 <base64 JSON>   (Brain's draft; never sent)
 *   npm run admin -- cash prepared <project>
 *   npm run admin -- packets reissue <workItem> --admin someone@example.com
 *   npm run admin -- packets syntheses <project>
 *   npm run admin -- packets recover-synthesis <workItem> --admin someone@example.com
 *   npm run admin -- packets independence [project]
 *   npm run admin -- packets scope [project]
 *   npm run admin -- packets reaudit <orchestration> --admin someone@example.com
 *   npm run admin -- cash seed-industry <project> "<subject name>" --admin someone@example.com
 *   npm run admin -- cash constraints <project> ["<additions, empty clears>"] --admin someone@example.com
 */
import { fragmentYieldByKind, freeLaneReading, freeLaneThroughput } from '../server/services/freeLane/coverage.ts';
import { freeLaneTick } from '../server/services/freeLane/worker.ts';
import { accessWindow, compareReaders, failedUrlSample, laneWindow } from '../server/services/sources/accessReport.ts';
import { binPurposeReading, brainOnlyReading, setBrainOnlyMode } from '../server/services/bins/brainOnly.ts';
import { ARCHITECTURE_LAYER, ARCHITECTURE_SLUG } from '../server/services/capability/ingest.ts';
import { startPacket } from '../server/services/research/startPacket.ts';
import type { GoalBudgetStatus } from '../server/repos/russellAuthority.ts';
import {
  createResearchGoal,
  revokeGoal,
  getGoal,
  goalBudgetStatus,
} from '../server/repos/russellAuthority.ts';
import { getApprovalEnvelope } from '../server/services/research/approvalEnvelope.ts';
import { SEARCH_BUCKETS } from '../server/services/cash/discovery.ts';
import { CASH_LAYER_NAME, setConstraints } from '../server/services/cash/lifecycle.ts';
import { splitObjective } from '../server/services/cash/root.ts';
import { getCashMode } from '../server/repos/cashMode.ts';
import { retireSubject, seedSubject } from '../server/services/industry/seed.ts';
import { INDUSTRY_NODE_KINDS, type IndustryNodeKind } from '../server/domain/types.ts';
import { createLayer, listLayers } from '../server/repos/layers.ts';
import { binForOrchestration, createBin } from '../server/repos/bins.ts';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { closeDatabase, getDb, initDatabase } from '../server/db/database.ts';
import {
  requestIntegrityReaudit,
  scanAuthorReviewerOverlap,
} from '../server/services/audit/integrityReaudit.ts';
import { scopeIndependence } from '../server/services/audit/independenceScope.ts';
import {
  decisionsForRevision,
  digestRenderSet,
  recordDesignDecision,
  standingDecision,
  type DesignDecision,
} from '../server/repos/designApprovals.ts';
import {
  archiveWorker,
  clearWorkerRouting,
  getUser,
  getUserByEmail,
  getWorkerRouting,
  listWorkerRouting,
  setWorkerRouting,
  createWorker,
  getWorkerByName,
  getMembership,
  grantMembership,
  listMembershipsForPrincipal,
  listUsers,
  renameUser,
  signInNameTaken,
  listWorkers,
  listIdentityEvents,
  recordIdentityEvent,
  revokeMembership,
  setWorkerStatus,
} from '../server/repos/identity.ts';
import { getWorkstream as getGoalRow } from '../server/repos/register.ts';
import { setTerms as setGoalTermsDecision } from '../server/services/goals/decide.ts';
import { PreparedDecisionError, prepareDecision, preparedDecisions } from '../server/services/cash/prepared.ts';
import { createProject, getProject, getProjectBySlug, listProjects } from '../server/repos/projects.ts';
import { listWorkItems } from '../server/repos/workQueue.ts';
import { foundationReading } from '../server/services/identity/foundation.ts';
import { countLivePasskeys } from '../server/repos/passkeys.ts';
import { listOrchestrationsByProject, currentFragments } from '../server/repos/research.ts';
import { approvePlan } from '../server/services/research/packetRunner.ts';
import { reissueMissingVerification, retryFragment } from '../server/services/research/reissue.ts';
import { CONNECTOR_SCOPES, IDENTITY_RESULTS, OPERATOR_SCOPES, type IdentityResult } from '../server/domain/types.ts';
import {
  WORKLOAD_FAMILIES,
  decideBinRouting,
  familyOf,
  repositoryIdOf,
} from '../server/services/bins/routing.ts';
import type { Principal, User } from '../server/domain/types.ts';
import {
  assessProjectSyntheses,
  recoverFailedSynthesis,
} from '../server/services/research/synthesisRecovery.ts';
import { workerIdentity } from '../server/services/identity/authenticate.ts';
import { resolveWorkerRef } from '../server/services/identity/workerRef.ts';
import { refuseAddressAsName } from '../server/domain/personName.ts';
import { adoptSurface } from '../server/services/capacity/adopt.ts';
import { issueFactoryInvitation, repositoryOnboarding, withdrawFactoryInvitation } from '../server/services/factory/onboard.ts';
import { liveInvitationsForMember } from '../server/repos/invitations.ts';
import { listConnections } from '../server/repos/capacityConnections.ts';

function flag(name: string): string | null {
  const argv = process.argv.slice(2);
  const index = argv.indexOf(`--${name}`);
  if (index === -1) return null;
  return argv[index + 1] ?? null;
}

/**
 * A comma-separated flag as a list, with blanks dropped.
 *
 * Its own helper so `--families ''` and an absent flag are the same empty list:
 * "set this worker to serve nothing" has to be spelled deliberately, and
 * `routing retire` is the command that spells it.
 */
function list(value: string | null): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function words(): string[] {
  const out: string[] = [];
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i]!;
    if (value.startsWith('--')) {
      i += 1;
      continue;
    }
    out.push(value);
  }
  return out;
}

async function printGoalBudget(status: GoalBudgetStatus): Promise<void> {
  const author = await getUser(status.authorizedBy);
  console.log(`  ${status.goalId}  ${status.name}  [${status.state}]`);
  console.log(`    packets     ${Math.max(status.packets.used, status.packets.reserved)} of ${status.packets.ceiling}`);
  console.log(`    fragments   ${status.fragments.committed} of ${status.fragments.ceiling}`);
  console.log(`    deadline    ${status.deadline ?? 'none'}`);
  console.log(`    authorized  ${author?.displayName ?? status.authorizedBy}  (${status.authorizedBy})`);
}

function fail(message: string): never {
  console.error(message);
  console.log('ADMIN: FAIL');
  process.exitCode = 1;
  throw new Halt();
}

class Halt extends Error {}

/** A write needs somebody's name on it. A read does not. */
/** The methods goal's assignment: the owner's ten building-block questions. */
const METHODS_ASSIGNMENT = [
  'Research methods, not markets: how to think, so every later question Brain asks gets a better answer.',
  'For each question give concrete rules a computer could follow, each with a real public source.',
  'Skip general startup advice. Say what is proven and what is only opinion.',
  'HOW TO PLAN THIS (version 2; version 1 lost almost every finding to these four mistakes):',
  '- These are general methods. Declare NO population, NO geography and NO timeframe for a fragment unless its own question is about one place, period or kind of business. A study of startups, investors or any industry counts as evidence for a general method.',
  '- One independent source is enough for a rule that a study, standard, textbook or official guide states itself: set the independent-source minimum to 1.',
  '- Declare evidence lanes CONDITIONAL, not REQUIRED, so one missing kind of evidence does not throw away the rest.',
  '- Submit each rule as the source states it, claim type SOURCED_FACT, with the exact passage quoted. Do not merge several sources into one rule of your own: that is an inference with no stated inputs and is rejected.',
  '1. Validating an idea before spending money: how professional analysts and investors check fast and cheap whether a business idea is real.',
  '2. Why small businesses fail, and the earliest warning sign of each way.',
  '3. Finding who actually pays: who inside a business makes the buying decision and controls the budget, from public information.',
  '4. One-time buyer vs repeat buyer: how to tell from public information whether a customer buys once or keeps paying.',
  '5. Pricing from public information: what something sells for and what it costs to deliver, and how wrong each method tends to be.',
  '6. Judging whether a source can be trusted, especially for prices, demand and market size.',
  '7. Spotting non-obvious opportunities: price gaps between markets, hidden costs, ignored customers.',
  '8. Killing bad ideas quickly: the fastest, cheapest tests that rule out a bad idea before real work is spent.',
  '9. Connecting ideas: how a finding in one area opens a door in another (adjacent markets, reusing a skill or a customer).',
  '10. Deciding with missing information: what to assume, what to test first, and when to stop researching.',
].join('\n');

/** The planning rules every architecture goal shares (methods v2's lessons). */
const GENERAL_PLAN_RULES = METHODS_ASSIGNMENT.split('\n').filter((line) => line.startsWith('- ')).join('\n');

/** Where the signals are: which free public data shows somebody is about to pay. */
const SIGNALS_ASSIGNMENT = [
  'Research where buying signals live in free public data, so code can pull leads in bulk and rules can sort them.',
  'For each question give concrete, checkable rules a program could apply, each with a real public source. Say what is proven and what is only opinion.',
  'HOW TO PLAN THIS:',
  GENERAL_PLAN_RULES,
  '1. Which free public data sources (job boards, business filings, permits, licence registries, review sites, funding and news feeds, government notices) can be read by a program, and what each one is allowed to be used for.',
  '2. Which observable events most often come before a business buys outside help: a job post left open long, a new location, new funding, a new rule, a leadership change, a platform being shut down, a run of complaints.',
  '3. How strongly each of those signs predicts a purchase, and how long after the sign the buying usually happens.',
  '4. How to tell a real buyer signal from noise: reposted ads, fake listings, recruiters, companies that never buy.',
  '5. How to find the right contact and a business email from public information, and the rules on contacting them.',
  '6. Which signals point to work that can be delivered as a document, spreadsheet, dataset, website or other file, with no calls and no on-site work.',
].join('\n');

/** How to split research so free models do the small steps and Claude the hard ones. */
const SPLIT_ASSIGNMENT = [
  'Research how to break research and lead-checking into small steps that cheap language models can do reliably, keeping only the hard steps for a strong model.',
  'For each question give concrete rules a program could follow, each with a real public source (papers, benchmarks, vendor documentation). Say what is proven and what is only opinion.',
  'HOW TO PLAN THIS:',
  GENERAL_PLAN_RULES,
  '1. Which kinds of task small or free models do reliably (classify, extract fields, yes/no checks, summarise) and which they fail at (multi-step reasoning, judgement, long documents).',
  '2. How to decompose a large research or judgement task into many small checkable steps, and how much accuracy is lost or gained by doing so.',
  '3. How to check a cheap model\'s answer automatically: quote-must-exist checks, two models agreeing, schemas, self-consistency, spot checks by a stronger model.',
  '4. When to escalate a step from a cheap model to a strong one, and how to set that threshold.',
  '5. How to measure and track the error rate of each step over time so the pipeline improves.',
].join('\n');

/** Which kinds of money machines are worth building, and how to compare them. */
const STRATEGY_ASSIGNMENT = [
  'Research how to decide which kinds of business to build at all, for a small operation run by AI workers that wants fast cash now and larger ventures later, with no outside money.',
  'For each question give concrete rules a program could apply, each with a real public source (strategy research, investor and operator guides, economics). Say what is proven and what is only opinion.',
  'HOW TO PLAN THIS:',
  GENERAL_PLAN_RULES,
  '1. What makes a business model compound rather than stay flat: repeat buyers, reusable assets, falling cost per unit, network or data effects.',
  '2. How to compare very different business models on one footing: time to first cash, capital needed, margin, how much labour each sale needs, and how far it scales.',
  '3. Which kinds of business suit an operation whose workers are AI: what AI does cheaply that people charge for, and where it still fails.',
  '4. How to spot when a kind of business is a trap: low margins, buyers who never repeat, hidden labour, platform risk.',
  '5. How to choose how many bets to run at once, and when to kill one.',
].join('\n');

/** How Brain gets smarter from what actually paid. */
const LEARNING_ASSIGNMENT = [
  'Research how a decision-making system should learn from its own results, so every opportunity it checks makes the next judgement better.',
  'For each question give concrete rules a program could follow, each with a real public source (decision science, forecasting research, machine learning practice). Say what is proven and what is only opinion.',
  'HOW TO PLAN THIS:',
  GENERAL_PLAN_RULES,
  '1. How to record predictions so they can be scored later: what to write down before acting, and how to judge it after.',
  '2. How forecasters and investors measure and correct their own judgement: calibration, base rates, scoring rules.',
  '3. How much evidence is enough before changing a rule, so one lucky or unlucky result does not move it.',
  '4. How to learn from failures that are rare and from wins that are rarer still.',
  '5. How to tell a rule that works from one that only worked by chance.',
].join('\n');

/** How to stack small, fast cash into large ventures with no outside money. */
const LADDER_ASSIGNMENT = [
  'Research how businesses have grown from small, fast cash into large ventures using only their own profits, with no outside investment.',
  'For each question give concrete rules a program could follow, each with a real public source (case studies, business history, bootstrapping research). Say what is proven and what is only opinion.',
  'HOW TO PLAN THIS:',
  GENERAL_PLAN_RULES,
  '1. Documented cases of companies that bootstrapped from a small cash business into a large one, and the steps between.',
  '2. How to decide how much profit to put back into the next step versus keep as a reserve.',
  '3. What a small operation should build or keep from each stage (customers, skills, assets, reputation) so the next stage is cheaper.',
  '4. When a business is ready to move up a stage, and the warning signs it is not.',
  '5. How capital-heavy ventures such as manufacturing or games were funded from earlier profits rather than investors.',
].join('\n');

/** Memory: storing and recalling what Brain learns */
const MEMORY_ASSIGNMENT = [
  "Research how AI agent systems store and recall what they learn so past work makes later answers better, rather than piling up unused.",
  "For each question give concrete rules a program could follow, each with a real public source (papers, benchmarks, engineering write-ups from AI labs and agent builders). Say what is proven and what is only opinion.",
  "HOW TO PLAN THIS:",
  GENERAL_PLAN_RULES,
  "1. How the strongest agent memory designs work (episodic, semantic, procedural memory; retrieval; summarising; forgetting) and what each is measured to improve.",
  "2. How to decide what is worth remembering, at what level of generality, and when a memory should be updated or dropped.",
  "3. How to retrieve the right memory for a new task, and how retrieval quality is measured.",
  "4. How memory goes wrong (stale facts, false generalisations, memory that biases every answer) and how systems guard against it.",
  "5. How to test whether a memory system actually improves results, rather than only adding context.",
].join('\n');

/** Judgment: AI that checks its own reasoning */
const JUDGMENT_ASSIGNMENT = [
  "Research how to make an AI system judge well: check its own reasoning, catch its own mistakes, and know how confident to be.",
  "For each question give concrete rules a program could follow, each with a real public source (papers, benchmarks, engineering write-ups from AI labs and agent builders). Say what is proven and what is only opinion.",
  "HOW TO PLAN THIS:",
  GENERAL_PLAN_RULES,
  "1. Which self-checking methods measurably improve answers (self-critique, verification steps, debate, independent reviewers) and which do not.",
  "2. How to calibrate the stated confidence of an AI system so it matches how often the system is right.",
  "3. How to structure a decision so the model weighs options fairly (rubrics, pairwise comparison, devil-advocate passes), and the known biases of model judges.",
  "4. When independent reviewers catch errors a single model misses, and how many are worth the cost.",
  "5. How to detect when a model is guessing or reasoning from too little evidence.",
].join('\n');

/** Research: how top research agents search and verify */
const RESEARCH_METHOD_ASSIGNMENT = [
  "Research how the best AI research agents find information, judge sources and verify facts quickly and reliably.",
  "For each question give concrete rules a program could follow, each with a real public source (papers, benchmarks, engineering write-ups from AI labs and agent builders). Say what is proven and what is only opinion.",
  "HOW TO PLAN THIS:",
  GENERAL_PLAN_RULES,
  "1. How leading deep-research agents plan a search, decide when to search again, and when to stop.",
  "2. How to rank and filter sources automatically for reliability, recency and independence.",
  "3. How agents verify a fact (quote matching, cross-checking, citation checking) and the measured error rates of each.",
  "4. How to break a broad research question into sub-questions that together cover it, and how coverage is checked.",
  "5. The common failure modes of research agents (invented citations, shallow search, outdated sources) and the fixes that measurably work.",
].join('\n');

/** Agents: running many AI workers well */
const AGENTS_ASSIGNMENT = [
  "Research how large AI systems run many agents or workers together efficiently, without wasted or duplicated work.",
  "For each question give concrete rules a program could follow, each with a real public source (papers, benchmarks, engineering write-ups from AI labs and agent builders). Say what is proven and what is only opinion.",
  "HOW TO PLAN THIS:",
  GENERAL_PLAN_RULES,
  "1. How multi-agent systems divide work (orchestrator and workers, pipelines, queues) and which designs measurably beat a single agent.",
  "2. How to keep workers from duplicating effort or working on stale tasks, and how to hand work between them.",
  "3. How to allocate a fixed budget of strong-model time across many tasks for the most value.",
  "4. How to detect a stuck, looping or idle worker and recover automatically.",
  "5. What breaks at scale in agent systems, and how production systems monitor and fix it.",
].join('\n');

/** Self-improvement: a system that upgrades its own rules */
const SELFIMPROVE_ASSIGNMENT = [
  "Research how an AI system can measure its own performance and improve its own rules and prompts over time without breaking what already works.",
  "For each question give concrete rules a program could follow, each with a real public source (papers, benchmarks, engineering write-ups from AI labs and agent builders). Say what is proven and what is only opinion.",
  "HOW TO PLAN THIS:",
  GENERAL_PLAN_RULES,
  "1. How self-improving AI systems measure themselves: evaluation sets, outcome tracking, regression tests.",
  "2. Methods for automatically improving prompts, rules or workflows from results, and how much each has been shown to help.",
  "3. How to roll out a change to such a system safely: testing on a sample, comparing against the old version, rolling back.",
  "4. How to stop a self-improving system from drifting, gaming its own measures or forgetting earlier lessons.",
  "5. Which parts of such a system should stay fixed and reviewed by a person, and which can change by themselves.",
].join('\n');

interface GoalPreset {
  prefix: string;
  name: string;
  assignment: string;
  maxPackets: number;
  maxFragments: number;
  days: number;
}

/*
 * Brain-improvement goals run 14 days, the money ones 2. Every improvement goal
 * expired at 2 days with 1 of 5 packets spent (production, 2026-10-31), so the
 * Routines had no Brain work left and idle-fill handed them cash research.
 */
const GOAL_PRESETS: Record<string, GoalPreset> = {
  methods: { prefix: 'Methods:', name: 'Methods: how Brain researches and judges (v2)', assignment: METHODS_ASSIGNMENT, maxPackets: 10, maxFragments: 60, days: 14 },
  signals: { prefix: 'Signals:', name: 'Signals: where buyers show up in free public data', assignment: SIGNALS_ASSIGNMENT, maxPackets: 6, maxFragments: 36, days: 2 },
  strategy: { prefix: 'Strategy:', name: 'Strategy: which kinds of business are worth building', assignment: STRATEGY_ASSIGNMENT, maxPackets: 5, maxFragments: 30, days: 2 },
  learning: { prefix: 'Learning:', name: 'Learning: getting smarter from what actually paid', assignment: LEARNING_ASSIGNMENT, maxPackets: 5, maxFragments: 30, days: 14 },
  ladder: { prefix: 'Ladder:', name: 'Ladder: stacking small cash into large ventures', assignment: LADDER_ASSIGNMENT, maxPackets: 5, maxFragments: 30, days: 2 },
  memory: { prefix: 'Memory:', name: 'Memory: storing and recalling what Brain learns', assignment: MEMORY_ASSIGNMENT, maxPackets: 5, maxFragments: 30, days: 14 },
  judgment: { prefix: 'Judgment:', name: 'Judgment: AI that checks its own reasoning', assignment: JUDGMENT_ASSIGNMENT, maxPackets: 5, maxFragments: 30, days: 14 },
  research: { prefix: 'Research:', name: 'Research: how top research agents search and verify', assignment: RESEARCH_METHOD_ASSIGNMENT, maxPackets: 5, maxFragments: 30, days: 14 },
  agents: { prefix: 'Agents:', name: 'Agents: running many AI workers well', assignment: AGENTS_ASSIGNMENT, maxPackets: 5, maxFragments: 30, days: 14 },
  selfimprove: { prefix: 'Self-improvement:', name: 'Self-improvement: a system that upgrades its own rules', assignment: SELFIMPROVE_ASSIGNMENT, maxPackets: 5, maxFragments: 30, days: 14 },
  split: { prefix: 'Split:', name: 'Split: free models for small steps, Claude for hard ones', assignment: SPLIT_ASSIGNMENT, maxPackets: 5, maxFragments: 30, days: 14 },
};

async function administrator(): Promise<User> {
  const email = flag('admin');
  const enabled = (await listUsers()).filter((user) => user.isBrainAdmin && !user.disabledAt);
  if (!email) {
    console.error('This changes something, so it needs --admin <email> to record it against.');
    console.error(
      enabled.length === 0
        ? '  This Brain has no enabled administrator.'
        : `  Enabled administrators: ${enabled.map((user) => user.email).join(', ')}`,
    );
    fail('No administrator was named.');
  }
  const user = await getUserByEmail(email);
  if (!user || !user.isBrainAdmin || user.disabledAt) {
    console.error(`${email} is not an enabled administrator of this Brain.`);
    console.error(
      enabled.length === 0
        ? '  This Brain has no enabled administrator.'
        : `  Enabled administrators: ${enabled.map((u) => u.email).join(', ')}`,
    );
    fail('The change needs a real administrator on it.');
  }
  return user;
}

async function projectFrom(ref: string) {
  const project = (await getProject(ref)) ?? (await getProjectBySlug(ref));
  if (!project) {
    console.error(`No project ${ref}. This Brain holds:`);
    for (const candidate of await listProjects()) {
      console.error(`  ${candidate.id}  ${candidate.slug}  ${candidate.name}`);
    }
    fail('No such project.');
  }
  return project;
}

/**
 * The one place this script turns what somebody typed into a worker row.
 *
 * It resolves through `services/identity/workerRef.ts`, which accepts the two
 * identifiers `workers list` actually prints — the label and the id — as well
 * as the `workers.name` handle that used to be the only one. The defect it
 * closes is small and was expensive: an operator read `worker-05  wkr_…` off
 * the listing, typed either into `access grant`, and was told **No such
 * worker** by a refusal that then offered a third spelling the listing had
 * never shown them.
 *
 * So the refusal lists candidates the way the listing does, and for the same
 * reason the resolver exists at all: a listing and the command that consumes
 * it must not disagree about what a thing is called.
 */
async function workerFrom(ref: string) {
  const resolved = await resolveWorkerRef(ref);
  if (resolved.kind === 'FOUND') return resolved.worker;

  if (resolved.kind === 'AMBIGUOUS') {
    console.error(`"${ref}" names more than one worker:`);
    for (const candidate of resolved.matches) {
      console.error(`  ${workerIdentity(candidate).padEnd(12)} ${candidate.id}  ${candidate.name}`);
    }
    // Refused rather than chosen between: picking either would be a confident
    // answer to the wrong question, with every row reading healthy.
    fail('Ambiguous worker reference. Use the id.');
  }

  console.error(`No worker ${ref}. This Brain holds:`);
  for (const candidate of await listWorkers({ includeArchived: true })) {
    console.error(
      `  ${workerIdentity(candidate).padEnd(12)} ${candidate.id}  ${candidate.status.padEnd(10)} ` +
        `${candidate.name}`,
    );
  }
  fail('No such worker.');
}

/** The checkout this command is running from — how it finds the render set. */
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

const HELP = `Usage: npm run admin -- <area> <command> [...] [--admin someone@example.com]

  people    list | foundation | rename <user|email> "<name>"
  inboxes   status | fund [--add <usd>] [--monthly <usd>] | quote | buy | sync   (§110: buy sending inboxes with money put in)
            quote|buy --kind prewarmed|new --count <mailboxes> [--provider instantly|inboxkit] [--first F --last L --seed domain.com]
  brain-only show [<bin_…> …] | on | off   (Claude routines take only Brain-improvement work, §84)
  utilization show | run   (every capacity pool: waiting, running, capacity, idle beside work, §98)
  deadline  history | plan --text-b64 <json> | record --text-b64 <json>   (§113: measured estimates, staffing, learning)
  intent    show | demonstrate <planning goal> [research goal] | resume <planning goal> [research goal]   (§128)
  execution demonstrate   (a lease-recovery drill in a TECHNICAL scope, synthetic, zero spend; consumption and recovery readings)
  engineering demonstrate (the deployed blocker policy on the claim trial's rejected owner asks; read-only, no database)
  free-lane show | run [ticks]             (free models do the displaced research, §85)
  sources   show [hours] | compare [n]     (how research reads public pages, and what each route recovered)
  capacity  show | adopt <user|email> <trig_…>
  factory   invite <project> <user|email>
  workers   list | disable <name> | enable <name> | archive <name>
  routing   show | check <worker> <bin>
            set <worker> --families A,B [--repositories o/r,...]
                   [--capabilities a,b] --reason "why"
            clear <worker> | retire <worker> --reason "why"
  connectors show | derive | attach <brnc_…> <trig_…>
             reconnect <cnr_…|trig_…> <user|email>
             probe <trig_…> [--no-wait] | probe-status <trig_…|crp_…> | auto-probe
             repoint-worker <cnr_…> <to-worker>
  projects  list | create <name>
  access    show <worker> | grant <worker> <project> | revoke <worker> <project>
  queue     list <project>
  design    show | approve | reject | withdraw   (reads docs/evidence/step12b-renders)
  packets   list <project> | approve <orchestration>
            independence [project] | scope [project] | reaudit <orchestration>
            retry-fragment <fragment> | reissue <workItem>
  identity  events [--actor <id>] [--project <id>] [--action <ACTION>]
                    [--result SUCCESS|DENIED|FAILED] [--limit <n>]
                    (§17's append-only audit; read-only, needs no --admin)

Connecting a site is not here. It is a person's decision and it lives in
Russell, under Connected sites, which is the only place a site credential is
ever shown.`;

/** Every field of a recovery probe's outcome, so nobody joins rows by hand. */
async function printProbe(probe: import('../server/repos/recoveryProbes.ts').RecoveryProbe): Promise<void> {
  const { getRoutine, getAccount } = await import('../server/repos/fleet.ts');
  const { getConnector } = await import('../server/repos/connectors.ts');
  const routine = await getRoutine(probe.routineId);
  const account = await getAccount(probe.accountId);
  const connector = probe.connectorId ? await getConnector(probe.connectorId) : null;
  console.log(`RECOVERY PROBE ${probe.id}`);
  console.log(`  routine           ${routine ? `${routine.name} ${routine.routineRef}` : probe.routineId}`);
  console.log(`  account           ${account ? `${account.name} (${account.id})` : probe.accountId}`);
  console.log(`  state             ${probe.state}`);
  console.log(`  recovery fire     ${probe.firedAt ? `${probe.binId ?? '—'} at ${probe.firedAt}` : '—'}`);
  // The provider session is the probe's proof; it is not printed while the
  // probe is live, so a log line cannot be the way somebody else presents it.
  const live = probe.state === 'FIRING' || probe.state === 'FIRED';
  console.log(`  provider session  ${live ? (probe.providerSession ? '(withheld while the probe is live)' : '—') : (probe.providerSession ?? '—')}`);
  console.log(`  arrived           ${probe.arrivedAt ?? '—'}`);
  console.log(`  oauth client      ${probe.clientId ?? '—'}`);
  console.log(`  logical connector ${connector ? `${connector.id} ${connector.resource} worker=${connector.workerId ?? '—'}` : (probe.connectorId ?? '—')}`);
  console.log(`  health            ${probe.health ?? '—'}`);
  console.log(`  surface state     ${routine ? `${routine.state}${routine.connectorId ? ` connector=${routine.connectorId}` : ' (unattributed)'}` : '—'}`);
  console.log(`  outcome           ${probe.outcome ?? 'waiting for the session'}`);
  console.log(`  human action      ${probe.nextAction ?? (probe.state === 'FIRED' ? 'none yet — still waiting' : 'none')}`);
  console.log(`  window closes     ${probe.expiresAt}`);
}

async function main(): Promise<void> {
  if (!process.env['BRAIN_DATABASE_POOL_SIZE']) process.env['BRAIN_DATABASE_POOL_SIZE'] = '2';
  await initDatabase();

  const [area, command, ...rest] = words();
  if (!area || !command) {
    console.log(HELP);
    console.log('ADMIN: OK');
    return;
  }

  switch (`${area} ${command}`) {
    /*
     * What a connector's OAuth journey actually did, read from rows.
     *
     * A connector that "stopped working" is a statement by the client; the
     * authorization server wrote down every step it took — the registration,
     * the consent, the code, the token exchange, the refresh, and every
     * refused bearer at /mcp — in `identity_events` and the three oauth tables.
     * This prints them for a window, oldest first, so the first failed
     * operation is findable by following the client and worker ids. Read-only.
     * Ids, times and categories only: no digest, no prefix, no address.
     */
    case 'oauth trace': {
      const hours = Math.min(Math.max(Number(rest[0] ?? '24') || 24, 1), 168);
      const since = new Date(Date.now() - hours * 3_600_000).toISOString();
      const db = getDb();
      const names = new Map((await listWorkers({ includeArchived: true })).map((w) => [w.id, workerIdentity(w)]));
      const who = (id: unknown): string => (typeof id === 'string' ? `${names.get(id) ?? '?'}(${id})` : '—');
      console.log(`OAUTH TRACE since ${since}`);
      console.log('');
      console.log('  clients registered');
      for (const row of await db.all<Record<string, unknown>>(
        `SELECT client_id, client_name, redirect_uris, token_auth_method, created_at, disabled_at
           FROM oauth_clients WHERE created_at >= ? ORDER BY created_at`,
        [since],
      )) {
        console.log(
          `    ${row['created_at']}  ${row['client_id']}  "${row['client_name']}"  ${row['token_auth_method']}  ` +
            `redirect=${row['redirect_uris']}${row['disabled_at'] ? `  disabled ${row['disabled_at']}` : ''}`,
        );
      }
      console.log('  worker invitations');
      for (const row of await db.all<Record<string, unknown>>(
        `SELECT id, worker_id, kind, intended_user_id, created_at, expires_at, redeemed_at, revoked_at
           FROM worker_invitations
          WHERE created_at >= ? OR redeemed_at >= ? OR revoked_at >= ? OR expires_at >= ?
          ORDER BY created_at`,
        [since, since, since, since],
      )) {
        console.log(
          `    ${row['created_at']}  ${row['id']}  ${who(row['worker_id'])}  ${row['kind']}  ` +
            `member=${row['intended_user_id'] ?? '—'}  expires=${row['expires_at']}  ` +
            `redeemed=${row['redeemed_at'] ?? '—'}  revoked=${row['revoked_at'] ?? '—'}`,
        );
      }
      console.log('  authorization codes');
      for (const row of await db.all<Record<string, unknown>>(
        `SELECT id, client_id, worker_id, approved_by_user_id, resource, created_at, expires_at, redeemed_at
           FROM oauth_authorization_codes WHERE created_at >= ? ORDER BY created_at`,
        [since],
      )) {
        console.log(
          `    ${row['created_at']}  ${row['id']}  client=${row['client_id']}  ${who(row['worker_id'])}  ` +
            `approver=${row['approved_by_user_id']}  resource=${row['resource'] ?? '—'}  ` +
            `redeemed=${row['redeemed_at'] ?? '—'}`,
        );
      }
      console.log('  tokens created or used');
      for (const row of await db.all<Record<string, unknown>>(
        `SELECT id, kind, client_id, worker_id, resource, created_at, expires_at, last_used_at, revoked_at, parent_token_id
           FROM oauth_tokens WHERE created_at >= ? OR last_used_at >= ? OR revoked_at >= ?
          ORDER BY created_at LIMIT 400`,
        [since, since, since],
      )) {
        console.log(
          `    ${row['created_at']}  ${row['id']}  ${row['kind']}  client=${row['client_id']}  ${who(row['worker_id'])}  ` +
            `resource=${row['resource'] ?? '—'}  expires=${row['expires_at']}  used=${row['last_used_at'] ?? '—'}  ` +
            `revoked=${row['revoked_at'] ?? '—'}  parent=${row['parent_token_id'] ?? '—'}`,
        );
      }
      console.log('  events');
      for (const row of await db.all<Record<string, unknown>>(
        `SELECT created_at, action, result, reason, actor_type, actor_id, target_id, metadata, user_agent
           FROM identity_events
          WHERE created_at >= ?
            AND (action LIKE 'OAUTH%' OR action = 'MCP_AUTHENTICATE' OR action LIKE '%INVITATION%')
          ORDER BY created_at LIMIT 400`,
        [since],
      )) {
        console.log(
          `    ${row['created_at']}  ${row['action']} ${row['result']}${row['reason'] ? ` ${row['reason']}` : ''}  ` +
            `actor=${row['actor_type']}:${row['actor_id'] ?? '—'}  target=${row['target_id'] ?? '—'}  ` +
            `meta=${row['metadata']}  ua=${String(row['user_agent'] ?? '—').slice(0, 60)}`,
        );
      }
      break;
    }
    case 'workers list': {
      for (const worker of await listWorkers({ includeArchived: true })) {
        const memberships = await listMembershipsForPrincipal('WORKER', worker.id);
        // The id as well as the name: every other operator surface — `fleet show`,
        // a dispatch row, a ledger entry — names a worker by id, and a listing you
        // cannot join to those is a listing you have to guess against.
        console.log(
          `  ${workerIdentity(worker).padEnd(12)} ${worker.id}  ${worker.status.padEnd(10)} ` +
            `${memberships.length} project(s)`,
        );
      }
      break;
    }
    /*
     * What a worker may be handed. See `services/bins/routing.ts`.
     *
     * Here rather than on a surface, because it is not a decision about somebody's
     * own project — it is internal machinery, and §26's rule is that machinery
     * belongs on a terminal where reaching the shell is the authentication. The
     * `--admin` attribution is resolved against the database rather than trusted,
     * and every change lands in `identity_events` with both values, because a
     * boundary nobody can later explain is indistinguishable from one that
     * widened itself.
     */
    case 'routing show': {
      const rows = await listWorkerRouting();
      const byId = new Map((await listWorkers({ includeArchived: true })).map((w) => [w.id, w]));
      if (rows.length === 0) {
        console.log('  no worker has an explicit routing scope');
      }
      for (const row of rows) {
        const worker = byId.get(row.workerId);
        const families = row.families.length > 0 ? row.families.join(',') : '(none — serves nothing)';
        console.log(
          `  ${(worker ? workerIdentity(worker) : row.workerId).padEnd(12)} ${row.workerId}  families=[${families}] ` +
            `repositories=[${row.repositories.join(',')}] ` +
            `capabilities=[${row.capabilities.join(',')}]`,
        );
        console.log(`      ${row.reason}  (set by ${row.setBy})`);
      }
      /*
       * And the workers with no row, because "nothing is listed" and "nothing is
       * scoped" read the same otherwise — and a worker with no row is not
       * unrestricted, it serves what its scopes imply and no repository work.
       */
      const explicit = new Set(rows.map((row) => row.workerId));
      const implicit = [...byId.values()].filter((w) => !explicit.has(w.id) && w.status === 'ACTIVE');
      if (implicit.length > 0) {
        console.log('  derived (no explicit row — scopes imply the family, never repository work):');
        for (const worker of implicit) {
          console.log(`      ${workerIdentity(worker).padEnd(12)} ${worker.id}`);
        }
      }
      break;
    }
    /*
     * Would this worker be handed this bin? A projection, and it says so: it reads
     * the worker's current memberships and routing row and asks the same function
     * the admission hook asks, so the answer is about production rows rather than
     * about a guess — but it authenticates nothing and claims nothing, and a real
     * claim is still decided inside the claim loop at the time it is made.
     */
    case 'routing check': {
      const worker = await workerFrom(rest[0] ?? fail('Name a worker.'));
      const binId = rest[1] ?? fail('Name a bin.');
      const { getBin } = await import('../server/repos/bins.ts');
      const bin = await getBin(binId);
      if (!bin) fail(`No bin ${binId}.`);
      const memberships = await listMembershipsForPrincipal('WORKER', worker.id);
      const principal = {
        type: 'WORKER',
        id: worker.id,
        handle: workerIdentity(worker),
        displayName: workerIdentity(worker),
        isBrainAdmin: false,
        mustChangePassword: false,
        credentialId: null,
        authMethod: 'WORKER_BEARER',
        memberships,
        requestId: 'admin-routing-check',
      } as unknown as Principal;
      // The same reader the admission hook uses, so this cannot describe a scope
      // the claim would not apply.
      const { workerRoutingFor } = await import('../server/services/bins/service.ts');
      const routing = await workerRoutingFor(worker.id, principal);
      const decision = decideBinRouting({ bin, principal, routing });
      console.log(`  bin        ${bin.id}  ${bin.kind}  ${bin.state}  class=${bin.workloadClass ?? '—'}`);
      console.log(`  family     ${familyOf(bin)}  repository=${repositoryIdOf(bin) ?? '—'}`);
      console.log(`  worker     ${workerIdentity(worker)}  ${routing.explicit ? 'explicit' : 'derived'} ` +
        `families=[${routing.families.join(',')}] repositories=[${routing.repositories.join(',')}]`);
      console.log(`  decision   ${decision.ok ? 'WOULD BE HANDED IT' : decision.refusal}`);
      // A refusal names itself; an admission has nothing to explain beyond the
      // scope it was judged against, so that is what is printed.
      console.log(`  reason     ${decision.reason ?? routing.reason}`);
      break;
    }
    case 'routing set': {
      const actor = await administrator();
      const worker = await workerFrom(rest[0] ?? fail('Name a worker.'));
      const families = list(flag('families'));
      const repositories = list(flag('repositories'));
      const capabilities = list(flag('capabilities'));
      const reason = flag('reason') ?? fail('Pass --reason: a scope with no recorded why is one nobody can explain later.');
      const unknown = families.filter((family) => !(WORKLOAD_FAMILIES as readonly string[]).includes(family));
      if (unknown.length > 0) {
        fail(`Unknown workload famil${unknown.length === 1 ? 'y' : 'ies'}: ${unknown.join(', ')}. One of: ${WORKLOAD_FAMILIES.join(', ')}.`);
      }
      /*
       * Repository work needs a repository. A FACTORY family with an empty list is
       * a worker that can be offered software work and authorized for none of it,
       * which is a scope that reads as a grant and behaves as a refusal.
       */
      if (families.includes('FACTORY') && repositories.length === 0) {
        fail('FACTORY work needs at least one --repositories <owner/name>; a family with no repository authorizes nothing.');
      }
      const before = await getWorkerRouting(worker.id);
      await setWorkerRouting({
        workerId: worker.id,
        families,
        repositories,
        capabilities,
        reason,
        setBy: `admin:${actor.id}`,
      });
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'SET_WORKER_ROUTING',
        targetType: 'WORKER',
        targetId: worker.id,
        result: 'SUCCESS',
        // Both values, because a boundary you cannot see the previous state of is
        // one nobody can say was narrowed or widened.
        metadata: {
          before: before
            ? { families: before.families, repositories: before.repositories, capabilities: before.capabilities }
            : null,
          after: { families, repositories, capabilities },
          reason,
        },
      });
      console.log(
        `  ${workerIdentity(worker)} now serves [${families.join(',') || '(nothing)'}]` +
          `${repositories.length > 0 ? ` for [${repositories.join(',')}]` : ''}.`,
      );
      break;
    }
    case 'routing retire': {
      /*
       * Retirement is a scope, not a deletion. An explicit row listing no family
       * is the only configuration in this system that means "serves nothing", and
       * it is the one that makes a retired surface unable to claim work while
       * every row it ever wrote stays attributable to it.
       */
      const actor = await administrator();
      const worker = await workerFrom(rest[0] ?? fail('Name a worker.'));
      const reason = flag('reason') ?? fail('Pass --reason: why this surface is out of active dispatch.');
      const before = await getWorkerRouting(worker.id);
      await setWorkerRouting({
        workerId: worker.id,
        families: [],
        repositories: [],
        capabilities: [],
        reason,
        setBy: `admin:${actor.id}`,
      });
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'RETIRE_WORKER_ROUTING',
        targetType: 'WORKER',
        targetId: worker.id,
        result: 'SUCCESS',
        metadata: { before: before ? before.families : null, after: [], reason },
      });
      console.log(`  ${workerIdentity(worker)} is retired from active dispatch: it may be handed nothing.`);
      break;
    }
    case 'routing clear': {
      const actor = await administrator();
      const worker = await workerFrom(rest[0] ?? fail('Name a worker.'));
      const removed = await clearWorkerRouting(worker.id);
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'CLEAR_WORKER_ROUTING',
        targetType: 'WORKER',
        targetId: worker.id,
        result: removed ? 'SUCCESS' : 'FAILED',
      });
      console.log(
        removed
          ? `  ${workerIdentity(worker)} is back to the derived default: what its scopes imply, and no repository work.`
          : `  ${workerIdentity(worker)} had no explicit routing scope.`,
      );
      break;
    }
    case 'workers disable':
    case 'workers enable': {
      const actor = await administrator();
      const worker = await workerFrom(rest[0] ?? fail('Name a worker.'));
      const status = command === 'disable' ? 'DISABLED' : 'ACTIVE';
      await setWorkerStatus(worker.id, status);
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: command === 'disable' ? 'DISABLE_WORKER' : 'ENABLE_WORKER',
        targetType: 'WORKER',
        targetId: worker.id,
        result: 'SUCCESS',
      });
      console.log(`  ${workerIdentity(worker)} is now ${status}.`);
      break;
    }
    case 'workers archive': {
      const actor = await administrator();
      const worker = await workerFrom(rest[0] ?? fail('Name a worker.'));
      await archiveWorker(worker.id);
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'ARCHIVE_WORKER',
        targetType: 'WORKER',
        targetId: worker.id,
        result: 'SUCCESS',
      });
      console.log(`  ${workerIdentity(worker)} is archived. Its rows and its audit history stay.`);
      break;
    }
    /*
     * Every identity this Brain holds, and what each one is.
     *
     * Read-only, and it exists because *"trace every row and explain what each
     * represents"* had no answer that did not involve shipping a scratch query
     * runner into the container — which is exactly the thing that is easy to get
     * wrong. It prints the declared kind beside the display name, so the
     * question "why is Hosted verification not on the People page" resolves to a
     * column rather than to somebody's memory.
     *
     * It changes nothing: no disable, no archive, no membership. Those have
     * their own commands or belong nowhere.
     */
    case 'people list': {
      for (const user of await listUsers()) {
        const state = user.disabledAt ? 'DISABLED' : user.isBrainAdmin ? 'ADMIN' : 'MEMBER';
        const passkeys = await countLivePasskeys(user.id);
        // What the page derives `READY` from, printed the same way it derives
        // it, and in the same order: the PIN the sign-in screen asks for, the
        // password `/recovery` takes, then a device, which reaches neither. A
        // timestamp is evidence a credential exists and says nothing about it.
        const signIn =
          user.pinUpdatedAt !== null
            ? 'pin'
            : user.passwordUpdatedAt !== null
              ? 'password'
              : passkeys > 0
                ? 'device'
                : 'none';
        console.log(
          `  ${user.id}  ${user.kind.padEnd(7)} ${state.padEnd(8)} ` +
            `passkeys=${passkeys} signs-in=${signIn.padEnd(8)} ${user.displayName}` +
            (user.email ? `  <${user.email}>` : '  <no address — passkey only>'),
        );
      }
      console.log('');
      console.log('  kind=PERSON is somebody; kind=SYSTEM is machinery proving itself.');
      console.log('  Only PERSON rows, not disabled, reach the People & capacity page.');
      console.log('  signs-in=none is a slot nobody has filled.');
      console.log('  signs-in=pin and signs-in=password are ways in; the screen asks for a PIN.');
      console.log('  signs-in=device holds a passkey the sign-in screen no longer offers:');
      console.log('  that person needs a new link, which People has a control for.');
      break;
    }
    /*
     * The foundation matrix: every intended human account against every
     * dimension, with the one next action and who performs it.
     *
     * `people list` answers *what does this row hold*; this answers *is this
     * person set up, and if not what is the single thing that would fix it* —
     * which is the question the other readings are collectively for and which
     * none of them could answer alone. It reads and changes nothing.
     */
    case 'people foundation': {
      const reading = await foundationReading();
      for (const account of reading.accounts) {
        console.log('');
        console.log(
          `  ${account.displayName}${account.isBrainAdmin ? '  (Brain administrator)' : ''}  ` +
            `— ${account.verdict}`,
        );
        for (const finding of account.findings) {
          console.log(`    ${finding.verdict.padEnd(15)} ${finding.dimension}`);
          console.log(`      ${finding.because}`);
          if (finding.nextAction) {
            console.log(`      -> ${finding.nextAction}  [${finding.owner}]`);
          }
        }
      }
      console.log('');
      console.log(
        `  ${reading.passing} of ${reading.accounts.length} account(s) satisfy every dimension ` +
          `that applies to them; ${reading.blocked} are short of at least one.`,
      );
      console.log('  NOT_APPLICABLE is not PASS: it is a dimension this account has not reached.');
      if (reading.unattributed.length > 0) {
        console.log('');
        console.log(`  ${reading.unattributed.length} surface(s) run under an identity no account owns:`);
        for (const one of reading.unattributed) {
          console.log(
            `    ${one.routineName}  worker=${one.workerLabel ?? one.workerId}` +
              `${one.enabled ? '  ENABLED' : ''}`,
          );
          console.log(`      ${one.because}`);
          console.log(`      -> ${one.nextAction}`);
        }
      } else {
        console.log('  No surface runs under an identity no account owns.');
      }
      break;
    }
    /*
     * Saying what somebody is called.
     *
     * The repair for an account whose `display_name` is an address — which the
     * first administrator's always was, because `bootstrap.ts` had nothing else
     * to work from. `personName` keeps such a row readable; this is what makes
     * it unnecessary, and it is the only path in this repository that sets a
     * person's name after their account exists.
     *
     * It changes the name and nothing else: not the address, not the
     * administration flag, not a membership, not a credential. A person is
     * still reached, contacted and authenticated exactly as they were.
     *
     * On a terminal because reaching the shell is the authentication (§26), and
     * `--admin` is the attribution, resolved against `users` rather than
     * trusted — an audit row with no author answers nothing later.
     */
    case 'people rename': {
      const actor = await administrator();
      const target = rest[0] ?? fail('Name the user id or address to rename.');
      const name = rest.slice(1).join(' ').trim() || fail('Give the name to show them as.');
      refuseAddressAsName(name);
      const user = (await listUsers()).find((one) => one.id === target || one.email === target);
      if (!user) fail(`No user with id or address ${target}.`);
      /*
       * And it must not be a name somebody else already signs in with.
       *
       * This is §46's guard, asked here because there are two surfaces onto
       * one column: this and `POST /api/admin/users/:userId/display-name`. A
       * member enrolled from a link holds no address, so their display name is
       * the only thing they can type at the door — and two live accounts
       * answering to one name lock **both** of them out, with the same
       * sentence a wrong PIN gets, because invariant 23 is doing its job.
       *
       * Without it this command was the way round the route: an administrator
       * correcting a name on a terminal could create the exact condition the
       * browser refuses, and the People page would then report two people as
       * unable to sign in with no record of what did it.
       */
      if (await signInNameTaken(name, { exceptUserId: user.id })) {
        fail(
          `Somebody else already signs in as "${name}". Pick one that tells them apart — the ` +
            'name is how a member without an address gets in.',
        );
      }
      const before = user.displayName;
      await renameUser(user.id, name);
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'RENAME_USER',
        targetType: 'USER',
        targetId: user.id,
        result: 'SUCCESS',
        // The names, because a rename with no before and after is a change
        // nobody can check afterwards. Neither is a credential.
        metadata: { from: before, to: name },
      });
      console.log(`  ${user.id} is shown as "${name}" (was "${before}").`);
      console.log('  The address, the administration flag and every membership are unchanged.');
      break;
    }
    /*
     * Recording that a surface this Brain already fires is somebody's.
     *
     * The repair for the split brain migration 084 describes: four Routines
     * registered on a terminal long before `capacity_connections` existed,
     * firing every day, and a People page telling their owner that their
     * Claude account was not connected because it looked the worker up by a
     * name Brain would have minted.
     *
     * It creates no account, Routine, worker, credential or token, and it
     * cannot promote a connection to healthy — that stays `reconcile`'s, from
     * the four-row chain. Every refusal names what to do instead.
     */
    case 'capacity adopt': {
      const actor = await administrator();
      const who = rest[0] ?? fail('Name the user id or address whose connection this is.');
      const ref = rest[1] ?? fail('Name the Routine reference (trig_…) being adopted.');
      const person = (await listUsers()).find((one) => one.id === who || one.email === who);
      if (!person) fail(`No user with id or address ${who}.`);
      const outcome = await adoptSurface({
        userId: person.id,
        routineRef: ref,
        actorUserId: actor.id,
        // Reaching this shell is the authentication; the channel says so rather
        // than claiming the stronger, browser-authenticated one (§23).
        channel: 'SHELL',
      });
      if (!outcome.ok) fail(outcome.reason);
      console.log(
        `  ${person.displayName}: ${outcome.connection.routineName} (${outcome.connection.triggerRef})` +
          `${outcome.alreadyAdopted ? ' — already recorded, nothing changed' : ''}`,
      );
      console.log(`  state ${outcome.connection.state}. Healthy is the four-row chain, read on the next view.`);
      break;
    }
    /*
     * One more Claude account for a Factory worker, bound to the member who
     * will connect it — the same `issueFactoryInvitation` Build calls.
     *
     * The link is deliberately **not printed**. This output lands in a
     * workflow log, and an invitation token there is a credential in a log
     * (§17). It is not needed either: `/oauth/authorize` honours exactly one
     * live invitation bound to the member the browser is signed in as
     * (`boundToSignedInMember`), so the member reconnects from Claude while
     * signed in to this Brain and the consent screen finds it. Every guard is
     * the service's: a member who cannot sign in is refused, nothing else is
     * written, and every other link stays as it was.
     */
    case 'factory invite': {
      const actor = await administrator();
      const project = await projectFrom(rest[0] ?? fail('Name the project.'));
      const who = rest[1] ?? fail('Name the user id or address the link is for.');
      // The grant is whichever repository this project onboarded a worker for;
      // more than one is a choice this command will not make for anybody.
      const onboarded = (await repositoryOnboarding(project.id)).filter((one) => one.workerId);
      if (onboarded.length !== 1) {
        fail(
          onboarded.length === 0
            ? 'This project has no onboarded repository to invite an account to.'
            : `This project has ${onboarded.length} onboarded repositories ` +
                `(${onboarded.map((one) => one.grantId).join(', ')}); use Build to choose one.`,
        );
      }
      const grantId = onboarded[0]!.grantId;
      const person = (await listUsers()).find((one) => one.id === who || one.email === who);
      if (!person) fail(`No user with id or address ${who}.`);
      /*
       * `--seal-to <base64 SPKI RSA public key>`: the link itself, sealed.
       *
       * An administrator who asked for "a link" asked for something to send.
       * The plaintext still never reaches this output (§17): it is encrypted
       * with RSA-OAEP-SHA256 to a key whose private half only the requester
       * holds, so the workflow log carries ciphertext nobody else can open.
       */
      const sealTo = flag('seal-to');
      const outcome = await issueFactoryInvitation({
        projectId: project.id,
        grantId,
        intendedUserId: person.id,
        actor,
        origin: process.env['BRAIN_PUBLIC_ORIGIN'] ?? 'https://northline-brain.fly.dev',
      });
      if (!outcome.ok) fail(outcome.reason);
      const view = outcome.result.invitation;
      console.log(`  issued ${view.id} for ${person.displayName} (${person.id})`);
      // Consent honours a bound invitation only when exactly one is live for the
      // member, so an earlier unspent link for this same worker is withdrawn.
      const workerId = onboarded[0]!.workerId!;
      for (const old of await liveInvitationsForMember(person.id)) {
        if (old.id === view.id || old.workerId !== workerId) continue;
        if (await withdrawFactoryInvitation({ projectId: project.id, grantId, invitationId: old.id, actor })) {
          console.log(`  withdrew the earlier unspent ${old.id}`);
        }
      }
      console.log(`  expires ${view.expiresAt}.`);
      if (sealTo) {
        const { publicEncrypt, createPublicKey, constants } = await import('node:crypto');
        const key = createPublicKey({ key: Buffer.from(sealTo, 'base64'), format: 'der', type: 'spki' });
        const sealed = publicEncrypt(
          { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
          Buffer.from(outcome.result.invitationUrl, 'utf8'),
        );
        console.log(`  SEALED ${sealed.toString('base64')}`);
      } else {
        console.log('  The link itself is not printed. To spend it: sign in to this Brain in the');
        console.log('  browser Claude uses, then reconnect the connector from Claude.');
      }
      break;
    }
    /*
     * The one operator read of every logical connector — one Claude account at
     * one Brain endpoint — and its canonical health, from
     * `services/fleet/connectorHealth.ts`. This replaces reading OAuth rows by
     * hand every time something breaks. Ids, times and categories only: no
     * token, no digest, no prefix.
     */
    case 'connectors show': {
      const { allConnectorHealth } = await import('../server/services/fleet/connectorHealth.ts');
      const { listRoutines, listAccounts } = await import('../server/repos/fleet.ts');
      const { listClients } = await import('../server/repos/oauth.ts');
      const { listConnectorClients } = await import('../server/repos/connectors.ts');
      const accounts = new Map((await listAccounts()).map((a) => [a.id, a.name]));
      const routines = await listRoutines();
      const names = new Map((await listWorkers({ includeArchived: true })).map((w) => [w.id, workerIdentity(w)]));
      const lastCheckIn = async (routineIds: string[]): Promise<string | null> => {
        if (routineIds.length === 0) return null;
        const row = await getDb().get<{ at: string | null }>(
          `SELECT MAX(observed_at) AS at FROM worker_sessions WHERE routine_id IN (${routineIds.map(() => '?').join(', ')})`,
          routineIds,
        );
        return row?.at ?? null;
      };
      const noShows = async (routineIds: string[]): Promise<number> => {
        if (routineIds.length === 0) return 0;
        const row = await getDb().get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM bin_events WHERE event_type = 'DISPATCH_NO_SHOW'
            AND routine_id IN (${routineIds.map(() => '?').join(', ')})
            AND at > COALESCE((SELECT MAX(observed_at) FROM worker_sessions WHERE routine_id IN (${routineIds.map(() => '?').join(', ')})), '')`,
          [...routineIds, ...routineIds],
        );
        return Number(row?.n ?? 0);
      };
      for (const health of await allConnectorHealth()) {
        const mine = routines.filter((r) => r.connectorId === health.connectorId);
        const ids = mine.map((r) => r.id);
        console.log(`CONNECTOR ${health.connectorId}`);
        console.log(`  account   ${accounts.get(health.accountId) ?? '?'} (${health.accountId})`);
        console.log(`  endpoint  ${health.resource}`);
        console.log(`  worker    ${health.workerId ? `${names.get(health.workerId) ?? '?'}(${health.workerId})` : '—'}`);
        console.log(`  routines  ${mine.map((r) => `${r.name} ${r.routineRef} ${r.state}`).join('; ') || '—'}`);
        console.log(`  HEALTH    ${health.state} ${health.reason}${health.humanActionRequired ? '  — HUMAN ACTION REQUIRED' : ''}`);
        console.log(`  why       ${health.detail}`);
        console.log(`  client    current=${health.currentClientId ?? '—'} all=${health.clientIds.join(',') || '—'}`);
        console.log(
          `  times     registered=${health.lastRegistrationAt ?? '—'} grant=${health.lastGrantAt ?? '—'} ` +
            `refresh=${health.lastRefreshAt ?? '—'} recovered=${health.lastRecoveredRefreshAt ?? '—'} ` +
            `access-use=${health.lastAccessUseAt ?? '—'}`,
        );
        console.log(
          `  refusal   ${health.lastRefusal ? `${health.lastRefusal.reason} at ${health.lastRefusal.at}` : '—'}`,
        );
        const fired = mine.map((r) => r.lastFiredAt).filter((x): x is string => !!x).sort().at(-1) ?? null;
        console.log(
          `  activity  last-fire=${fired ?? '—'} last-check-in=${(await lastCheckIn(ids)) ?? '—'} ` +
            `real-no-shows=${await noShows(ids)} auth-no-shows-since-anomaly=${health.authNoShowsSinceAnomaly}`,
        );
      }
      const attached = new Set((await listConnectorClients()).map((c) => c.clientId));
      const unbound = routines.filter((r) => r.state !== 'RETIRED' && !r.connectorId);
      const orphans = (await listClients()).filter((c) => !attached.has(c.clientId) && c.disabledAt === null);
      console.log('');
      console.log(`UNATTRIBUTED routines=${unbound.length} clients=${orphans.length}`);
      for (const r of unbound) console.log(`  routine ${r.routineRef} ${r.name} ${r.state} account=${accounts.get(r.accountId) ?? r.accountId}`);
      console.log('  A Routine binds to its connector from an observed arrival; where that cannot be proven,');
      console.log('  `connectors attach <brnc_…> <trig_…>` is the one explicit binding.');
      break;
    }
    /*
     * The explicit binding, for a connector Brain could not attribute from
     * evidence: this OAuth client is the connector this Routine uses. The
     * connector is (the Routine's account, the client's endpoint).
     */
    case 'connectors attach': {
      const actor = await administrator();
      const clientId = rest[0] ?? fail('Name the OAuth client (brnc_…).');
      const ref = rest[1] ?? fail('Name the Routine (trig_…) that uses it.');
      const { getRoutineByRef } = await import('../server/repos/fleet.ts');
      const { attachClient, bindRoutineConnector, connectorClient, endpointOf, ensureConnector, getConnector } =
        await import('../server/repos/connectors.ts');
      const routine = await getRoutineByRef(ref);
      if (!routine) fail(`No Routine registered as ${ref}.`);
      const token = await getDb().get<{ resource: string | null; worker_id: string }>(
        'SELECT resource, worker_id FROM oauth_tokens WHERE client_id = ? ORDER BY created_at DESC LIMIT 1',
        [clientId],
      );
      const existing = await connectorClient(clientId);
      const connector = existing
        ? await getConnector(existing.connectorId)
        : await ensureConnector({
            accountId: routine.accountId,
            resource: endpointOf(token?.resource ?? null),
            workerId: token?.worker_id ?? routine.workerId,
          });
      if (!connector) fail('The connector could not be resolved.');
      if (connector.accountId !== routine.accountId) {
        fail(`${clientId} is already ${connector.id} in another account; a client is not re-pointed.`);
      }
      const outcome = existing
        ? 'ALREADY'
        : await attachClient({ clientId, connectorId: connector.id, source: 'OPERATOR', evidence: `attached by ${actor.id}` });
      const bound = routine.connectorId === connector.id || (await bindRoutineConnector(routine.id, connector.id));
      console.log(`  ${clientId} -> ${connector.id} (${outcome}); ${ref} -> ${connector.id} (${bound ? 'bound' : `already bound to ${routine.connectorId}`})`);
      break;
    }
    case 'connectors derive': {
      await administrator();
      const { reconcileConnectorBindings } = await import('../server/services/fleet/connectorBinding.ts');
      const result = await reconcileConnectorBindings();
      console.log(`  attached=${result.attached} routines-bound=${result.routinesBound} ambiguous=${result.ambiguous.join(',') || '—'}`);
      break;
    }
    /*
     * One bound reconnect, for a connector proven to need consent.
     *
     * Everything Brain can prepare is prepared: the invitation names the
     * worker, the member and the logical connector, so the consent screen
     * offers that worker and nothing else, and whatever OAuth client Claude
     * presents is attached to the same connector — same Routines, no trigger,
     * secret or Routine recreated. The link is not printed (§17): the member
     * reconnects from Claude while signed in to this Brain, and consent finds
     * the one live invitation bound to them. Older reconnect links for this
     * connector are withdrawn, because two live links would leave the worker a
     * guess.
     */
    case 'connectors reconnect': {
      const actor = await administrator();
      const target = rest[0] ?? fail('Name the connector (cnr_…) or one of its Routines (trig_…).');
      const who = rest[1] ?? fail('Name the user id or address of the person whose Claude account this is.');
      const { getRoutineByRef } = await import('../server/repos/fleet.ts');
      const { getConnector } = await import('../server/repos/connectors.ts');
      const { connectorHealth } = await import('../server/services/fleet/connectorHealth.ts');
      const { createInvitation, liveInvitationsForMember, revokeInvitation } = await import('../server/repos/invitations.ts');
      const { generateInvitationToken } = await import('../server/services/identity/secrets.ts');
      const connectorId = target.startsWith('trig_') ? (await getRoutineByRef(target))?.connectorId ?? null : target;
      const connector = connectorId ? await getConnector(connectorId) : null;
      if (!connector) fail(`No connector for ${target}. Attribute it first: \`connectors attach <brnc_…> <trig_…>\`.`);
      if (!connector.workerId) fail(`${connector.id} has no worker observed yet; nothing can be bound.`);
      const person = (await listUsers()).find((one) => one.id === who || one.email === who);
      if (!person) fail(`No user with id or address ${who}.`);
      const health = await connectorHealth(connector.id);
      console.log(`  ${connector.id} is ${health?.state ?? '?'} ${health?.reason ?? ''}`);
      if (health && !health.humanActionRequired) {
        console.log('  It does not need consent: Brain will recover it without a person. Issuing anyway, as asked.');
      }
      const live = await liveInvitationsForMember(person.id);
      for (const old of live.filter((one) => one.connectorId === connector.id)) await revokeInvitation(old.id);
      const others = live.filter((one) => one.connectorId !== connector.id);
      const token = generateInvitationToken();
      const invitation = await createInvitation({
        workerId: connector.workerId,
        tokenPrefix: token.prefix,
        tokenDigest: token.digest,
        createdByUserId: actor.id,
        kind: 'ADDITIONAL',
        intendedUserId: person.id,
        connectorId: connector.id,
        note: `reconnect ${connector.id}`,
      });
      console.log(`  issued ${invitation.id} for ${person.displayName} (${person.id}), worker ${connector.workerId}, expires ${invitation.expiresAt}.`);
      console.log('  The link itself is not printed. The one human action: sign in to this Brain in the browser');
      console.log('  Claude uses, reconnect the connector from Claude, and approve the worker already chosen.');
      if (others.length > 0) {
        console.log(
          `  NOTE ${person.displayName} holds ${others.length} other live invitation(s) (${others.map((o) => o.id).join(', ')}); ` +
            'consent finds a bound invitation only when exactly one is live — withdraw the others first.',
        );
      }
      break;
    }
    /*
     * The recovery probe (services/fleet/recoveryProbe.ts): one controlled
     * fire at one quarantined or unattributed Routine, outside routing, whose
     * session is recognised by the provider session the fire returned. It
     * replaces both bad choices — guessing an OAuth client, or re-enabling a
     * surface blind — with a proof Brain obtains itself. It waits for the
     * outcome and prints the whole chain, so nobody correlates rows by hand.
     */
    case 'connectors probe': {
      const actor = await administrator();
      const ref = rest[0] ?? fail('Name the Routine (trig_…) to probe.');
      const { startRecoveryProbe, settleRecoveryProbeNow, RecoveryProbeRefused, RECOVERY_PROBE_WINDOW_MS } =
        await import('../server/services/fleet/recoveryProbe.ts');
      const { getRecoveryProbe } = await import('../server/repos/recoveryProbes.ts');
      let probe;
      try {
        probe = await startRecoveryProbe({ routineRef: ref, requestedById: actor.id, authorityChannel: 'SHELL' });
      } catch (error) {
        if (error instanceof RecoveryProbeRefused) fail(error.message);
        throw error;
      }
      console.log(`  probe ${probe.id} for ${ref}: ${probe.state}`);
      if (probe.state === 'FIRED' && !rest.includes('--no-wait')) {
        // Wait for the session, settling as the tick would. Eight minutes, inside
        // the workflow's ten: a session that can authenticate arrives in one or
        // two. If it has not settled by then the tick keeps settling it until
        // the window closes, and `connectors probe-status` reads the outcome.
        const deadline = Date.now() + Math.min(RECOVERY_PROBE_WINDOW_MS, 8 * 60_000);
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 10_000));
          const current = await getRecoveryProbe(probe.id);
          if (!current || current.state !== 'FIRED') break;
          await settleRecoveryProbeNow(current);
        }
      }
      await printProbe((await getRecoveryProbe(probe.id))!);
      break;
    }
    case 'connectors repoint-worker': {
      const actor = await administrator();
      const connectorId = rest[0] ?? fail('Name the connector (cnr_…).');
      const to = rest[1] ?? fail('Name the worker it should authorize as.');
      const { repointConnectorWorker, getConnector } = await import('../server/repos/connectors.ts');
      const { getWorker } = await import('../server/repos/identity.ts');
      const { forgetRoutingHealth } = await import('../server/services/fleet/connectorHealth.ts');
      const before = await getConnector(connectorId);
      if (!before) fail(`No connector ${connectorId}.`);
      if (!(await getWorker(to))) fail(`No worker ${to}.`);
      // Guarded on the value just read, so a concurrent change is refused rather than overwritten.
      if (!(await repointConnectorWorker({ connectorId, from: before.workerId, to }))) {
        fail(`${connectorId} changed while this ran; nothing was changed. Read it again.`);
      }
      forgetRoutingHealth();
      console.log(`  ${connectorId} now authorizes as ${to} (was ${before.workerId ?? 'none'}); recorded against ${actor.id}.`);
      break;
    }
    /*
     * Brain's own probe pass (§100): every quarantined Routine, when Brain will
     * next probe it by itself, or the one reason it never will.
     */
    case 'connectors auto-probe': {
      const { autoProbePlan } = await import('../server/services/fleet/autoRecovery.ts');
      const { liveRecoveryProbe } = await import('../server/repos/recoveryProbes.ts');
      const live = await liveRecoveryProbe();
      console.log(`  live probe: ${live ? `${live.id} for ${live.routineId} until ${live.expiresAt}` : 'none'}`);
      for (const row of await autoProbePlan()) {
        console.log(
          `  ${row.routineName.padEnd(22)} ${row.routineRef}  ` +
            (row.dueAt
              ? `due=${row.dueAt} failed=${row.failed} last=${row.lastProbeAt ?? '—'} signal=${row.signal ?? '—'}`
              : `never: ${row.never}`),
        );
      }
      break;
    }
    case 'connectors probe-status': {
      const target = rest[0] ?? fail('Name the Routine (trig_…) or the probe (crp_…).');
      const { getRecoveryProbe, latestRecoveryProbeFor } = await import('../server/repos/recoveryProbes.ts');
      const { getRoutineByRef } = await import('../server/repos/fleet.ts');
      const probe = target.startsWith('crp_')
        ? await getRecoveryProbe(target)
        : await (async () => {
            const routine = await getRoutineByRef(target);
            return routine ? latestRecoveryProbeFor(routine.id) : null;
          })();
      if (!probe) fail(`No recovery probe for ${target}.`);
      await printProbe(probe);
      break;
    }
    case 'capacity show': {
      for (const one of await listConnections()) {
        const person = (await listUsers()).find((user) => user.id === one.userId);
        console.log(
          `  ${one.userId}  ${String(person?.displayName ?? '—').padEnd(24)} ${one.state.padEnd(22)} ` +
            `routine=${one.routineId ?? '—'} worker=${one.workerId ?? '—'} ref=${one.triggerRef ?? '—'}`,
        );
      }
      console.log('');
      console.log('  worker=— is a connection whose surface Brain has not been told about.');
      console.log('  `capacity adopt <user> <trig_…>` is what records one.');
      break;
    }
    /*
     * Brain-only mode (§84): Claude routines take only Brain-improvement work.
     *
     * `show` reads the switch and every live bin by purpose and lane, and with
     * bin ids after it, each one's purpose, the rule that decided it, and its
     * lane. `on` and `off` are the only way the switch changes, attributed to a
     * real administrator; turning it on also runs the clean-up pass at once.
     * The owner said the mode stays on until they say otherwise.
     */
    /*
     * Every pool Brain schedules onto (§98): waiting, running, capacity, and
     * whether it is idle beside waiting work, with the interventions recorded
     * in the last day. `run` also continues what is idle.
     */
    /*
     * Deadline intelligence (§113), from the terminal: `history` prints the
     * measured durations each kind of work is estimated from; `plan` runs
     * brain_deadline_plan on a JSON request (--text-b64); `record` runs
     * brain_deadline_record, attributed to an administrator.
     */
    case 'deadline history': {
      const { durationSamples } = await import('../server/repos/deadlines.ts');
      const { estimateKind } = await import('../server/domain/deadlinePlan.ts');
      const samples = await durationSamples();
      const kinds = [...new Set(samples.map((s) => s.kind))].sort();
      console.log(`  ${samples.length} measured sample(s), last 30 days`);
      for (const kind of kinds) console.log(`  ${kind.padEnd(12)} ${estimateKind(kind, samples).basis}`);
      break;
    }
    case 'deadline plan':
    case 'deadline record': {
      const encoded = flag('text-b64') ?? fail('Pass --text-b64: the request, JSON, base64.');
      const request = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as Record<string, unknown>;
      const { DEADLINE_TOOLS } = await import('../server/mcp/deadlineTools.ts');
      const tool = DEADLINE_TOOLS.find((t) => t.name === (command === 'plan' ? 'brain_deadline_plan' : 'brain_deadline_record'))!;
      const principal = command === 'record'
        ? { type: 'USER', id: (await administrator()).id }
        : { type: 'USER', id: 'terminal' };
      const answer = await tool.run(request, { principal } as never);
      console.log(JSON.stringify(answer.value, null, 1));
      break;
    }
    case 'utilization show':
    case 'utilization run': {
      const { brainUtilization, watchUtilization } = await import('../server/services/engineering/watchdog.ts');
      const pools = command === 'run' ? (await watchUtilization({})).pools : await brainUtilization();
      for (const one of pools) {
        console.log(
          `  ${one.pool.padEnd(15)} waiting ${String(one.waiting).padStart(5)}  running ${String(one.running).padStart(4)}  capacity ${String(one.capacity).padStart(4)}  ${one.idle ? 'IDLE BESIDE WORK' : 'ok'}  ${one.because.slice(0, 160)}`,
        );
      }
      const recent = await getDb().all<{ created_at: string; attempted_action: string; replacement_action: string }>(
        "SELECT created_at, attempted_action, replacement_action FROM engineering_interventions WHERE kind = 'IDLE_WITH_EXECUTABLE_WORK' AND created_at > ? ORDER BY created_at DESC LIMIT 15",
        [new Date(Date.now() - 24 * 3_600_000).toISOString()],
      );
      console.log(`  interventions (24h): ${recent.length}`);
      for (const one of recent) console.log(`    ${one.created_at}  ${one.attempted_action.slice(0, 140)}  -> ${one.replacement_action}`);
      break;
    }
    case 'routines trace': {
      // Read-only (research-system release 04, F-10): why executable work beside free Routines is not running.
      const { traceExecutableBins, idleCounts } = await import('../server/services/engineering/watchdog.ts');
      const counts = await idleCounts();
      console.log(`  executable ${counts.executableWork}  eligible surfaces ${counts.eligibleCapacity}  active ${counts.activeWork}  target ${counts.safeTarget}`);
      const t = await traceExecutableBins();
      console.log(`  dispatchable+fireable+work-ready bins (before the watchdog's exclusions): ${t.total}  pinned ${t.pinned}`);
      for (const [k, n] of t.byKind) console.log(`  kind ${k} ${n}`);
      for (const [k, n] of t.byDispatch) console.log(`  dispatch ${k} ${n}`);
      for (const [k, n] of t.byLastEvent) console.log(`  last-event ${k} ${n}`);
      for (const [k, n] of t.servedByAnEnabledRoutine) console.log(`  project ${k} ${n}`);
      for (const o of t.oldest) console.log(`  oldest ${o.id} ${o.kind} ${o.project} created=${o.created} dispatch=${o.dispatch ?? '—'} error=${o.error ?? '—'} next=${o.next ?? '—'} last=${o.lastEvent ?? '—'}@${o.lastEventAt ?? '—'} ${o.detail}`);
      break;
    }
    case 'brain-only show': {
      const reading = await brainOnlyReading();
      console.log(`  brain_only_mode  ${reading.mode ? 'ON' : 'OFF'}  (set ${reading.updatedAt ?? '—'} by ${reading.updatedBy ?? '—'})`);
      for (const lane of reading.lanes) {
        console.log(`  ${lane.purpose.padEnd(18)} ${lane.state.padEnd(12)} ${lane.lane.padEnd(22)} ${lane.n}`);
      }
      for (const binId of rest) {
        const one = await binPurposeReading(binId);
        console.log(
          one
            ? `  ${one.id}  ${one.state}  purpose=${one.purpose ?? 'UNCLASSIFIED'}  basis=${one.basis ?? '—'}  lane=${one.lane}  leased=${one.leased ? 'yes' : 'no'}`
            : `  ${binId}  not found`,
        );
      }
      break;
    }
    /*
     * The free research lane (§85): what is displaced from Claude routines, what
     * the free models are doing with it, and what reached Brain. `run` takes
     * one tick now through the same path the loop takes.
     */
    case 'free-lane show': {
      const reading = await freeLaneReading();
      const c = reading.coverage;
      console.log(`  configured        ${c.configured ? `yes (${c.models} model(s))` : 'no'}`);
      console.log(`  ready             ${c.ready ? 'yes' : 'NO'} — ${c.reason}`);
      console.log(`  displaced queued  ${JSON.stringify(c.displaced)}`);
      console.log(`  unsupported       ${JSON.stringify(c.unsupported)}`);
      const idle = await getDb().get<{ at: string; reason: string; measures: string }>(
        "SELECT at, reason, measures FROM bin_events WHERE event_type = 'FREE_LANE_IDLE' ORDER BY at DESC LIMIT 1",
      );
      if (idle) console.log(`  idle with work    ${idle.at} ${idle.reason} ${idle.measures}`);
      console.log(`  last hour         submitted=${c.submittedLastHour} failed=${c.failedLastHour}  last=${c.lastSubmittedAt ?? '—'}`);
      console.log(`  runner consumed   ${c.consumedLastDay ?? '—'} next-stage item(s) queued after free-lane work (24h)`);
      console.log(`  outcomes (24h)    ${JSON.stringify(reading.outcomesLastDay)}`);
      console.log(`  packets resumed   ${reading.packetsTouched}`);
      console.log(`  claims            ${reading.claimsAccepted} accepted of ${reading.claimsSubmitted} submitted by free workers`);
      console.log(`  packets filed     ${reading.documentsFiled}`);
      for (const failure of reading.recentFailures) console.log(`  failed            ${failure}`);
      // W13: fragments by kind (the packet gap template against the rest), and whether they reach an accepted claim.
      for (const k of await fragmentYieldByKind(new Date(Date.now() - 86_400_000).toISOString())) {
        console.log(
          `  fragment yield    ${k.kind.padEnd(5)} worked=${k.fragments} with an accepted claim=${k.yielded} ` +
            `accepted claims by page class ${JSON.stringify(k.acceptedByHost)} free-lane outcomes ${JSON.stringify(k.outcomes)} (24h)`,
        );
      }
      // What hands work back without spending it: invisible above, and what kept audits cycling.
      const released = await getDb().all<{ at: string; workload_class: string; reason: string }>(
        `SELECT at, workload_class, reason FROM bin_events WHERE event_type = 'FREE_LANE_ITEM' AND outcome = 'RELEASED_TRANSIENT'
          ORDER BY at DESC LIMIT 8`,
      );
      for (const r of released) console.log(`  released          ${r.at} ${r.workload_class} ${String(r.reason ?? '').slice(0, 200)}`);
      // §86: what the adaptive pool is doing, from rows.
      const t = await freeLaneThroughput();
      console.log(`  running now       ${t.runningNow} job(s) leased by free workers`);
      for (const c of t.capacity) {
        console.log(`  capacity          ${c.model}: target ${c.target}, highest stable ${c.stableHigh} — ${c.reason} (${c.updatedAt})`);
      }
      console.log(`  max target        ${t.maxTargetReached}`);
      {
        const { unfitNow, resetFreeLaneFitness } = await import('../server/services/freeLane/worker.ts');
        resetFreeLaneFitness();
        const { laneConfig } = await import('../server/services/cheap/lane.ts');
        const unfit = await unfitNow(t.capacity.map((c) => c.model), Date.now(), laneConfig()?.fallbackModel ?? null);
        console.log(`  held back         ${unfit.size === 0 ? 'none' : [...unfit].join(', ')} (model|work type whose answers Brain rejects, 24h)`);
        // Model-output incidents: what the dispatch tick records and Hermes reads as deficiencies.
        // This process holds no route holds, so a kind every route of which is held shows only in the server's rows.
        const { readModelOutput, describeModelOutput, openModelOutputIncidents } = await import('../server/services/freeLane/coverage.ts');
        const incidents = await readModelOutput();
        if (incidents.length === 0) console.log('  output incidents  none now');
        for (const one of incidents) console.log(`  output incident   ${one.key}: ${describeModelOutput(one).slice(0, 400)}`);
        const open = await openModelOutputIncidents();
        console.log(`  incidents open    ${open.size === 0 ? 'none recorded' : [...open].map(([k, v]) => `${k} since ${v.at}${v.noFunctioningModel ? ' (no functioning model)' : ''}`).join('; ')}`);
      }
      const h = t.lastHour;
      console.log(`  last hour         completed=${h.completed} accepted=${h.accepted} failed=${h.failed} providerErrors=${h.providerErrors}`);
      console.log(`  last hour output  claimsAccepted=${h.claimsAccepted} documents=${h.documents} nextStageItems=${h.nextStage}`);
      console.log(`  last 10 min       completed=${t.last10Min.completed} accepted/min=${t.last10Min.perMinute}`);
      // The free providers cost nothing; a RunPod GPU in the lane bills by the hour, measured in runpod-report.
      console.log(
        process.env['BRAIN_RUNPOD_MODE']?.trim() === 'primary'
          ? `  cost              free providers $0; the RunPod GPU bills by the hour — measured by the Cheap lane workflow's runpod-report`
          : `  cost              $0 (free providers only; no paid call is made from the lane)`,
      );
      for (const line of t.recentScaling) console.log(`  scaling           ${line}`);
      break;
    }
    /*
     * The source-access layer (services/sources/access.ts): what each route read,
     * the same window before it, and Brain's own failed URLs re-read both ways.
     */
    case 'sources show': {
      const hours = Math.min(Math.max(Number(rest[0] ?? '24') || 24, 1), 24 * 14);
      const now = Date.now();
      const since = new Date(now - hours * 3_600_000).toISOString();
      const before = new Date(now - 2 * hours * 3_600_000).toISOString();
      const nowIso = new Date(now).toISOString();
      const a = await accessWindow(since, nowIso);
      console.log(`  window            last ${hours}h (previous ${hours}h shown as "before")`);
      console.log(`  source reads      ${a.reads}: readable ${a.readable}, DIRECT alone would have read ${a.directReadable}`);
      console.log(`  readable by route ${JSON.stringify(a.byMethod)}`);
      console.log(`  ms per read       direct=${a.msPerReadDirect ?? '—'} fallback=${a.msPerReadFallback ?? '—'}`);
      console.log(`  learned per host  ${JSON.stringify(a.learned)}`);
      for (const h of a.failingHosts) console.log(`  still failing     ${h.host} x${h.failures} ${JSON.stringify(h.reasons)}`);
      const lanePrint = (label: string, w: Awaited<ReturnType<typeof laneWindow>>): void => {
        console.log(
          `  free lane ${label.padEnd(7)} fragments submitted=${w.fragmentsSubmitted} failed=${w.fragmentsFailed} noReadableSource=${w.noReadableSource} ` +
            `verify=${w.verifySubmitted} syntheses=${w.synthesesSubmitted} claims accepted ${w.claimsAccepted}/${w.claimsSubmitted} ` +
            `ms/submitted fragment=${w.msPerSubmittedFragment ?? '—'}`,
        );
      };
      lanePrint('before', await laneWindow(before, since));
      lanePrint('after', await laneWindow(since, nowIso));
      break;
    }
    /*
     * §88: the capability maps read against production. `capabilities show [hours]`
     * prints every requirement's WORKING/BROKEN/MISSING/UNPROVEN with its reading and
     * the connected gaps; `capabilities objective --text-b64 …` says which maps a new
     * objective needs, whether it is substantial enough to assess, and what blocks it.
     */
    case 'capabilities show':
    case 'capabilities objective': {
      const { assessAll, formatAssessment } = await import('../server/services/selfmodel/capabilities.ts');
      const { assessObjective } = await import('../server/domain/capabilityMap.ts');
      const hours = Math.min(Math.max(Number(rest[0] ?? '24') || 24, 1), 24 * 14);
      const all = await assessAll({ hours });
      if (command === 'show') {
        for (const one of all) for (const line of formatAssessment(one)) console.log(line);
        break;
      }
      const encoded = flag('text-b64') ?? fail('Pass --text-b64: the objective, base64.');
      const text = Buffer.from(encoded, 'base64').toString('utf8');
      const verdict = assessObjective({ text }, Object.fromEntries(all.map((a) => [a.map, a.assessed])));
      console.log(`  substantial  ${verdict.substantial}  maps=${verdict.maps.join(',') || 'none'}  ready=${verdict.ready}`);
      for (const g of verdict.blocking) console.log(`    blocks  ${g.status.padEnd(8)} ${g.id.padEnd(26)} ${g.why}`);
      break;
    }
    case 'sources search': {
      // Runs one search from this machine: whether the endpoints answer here, and what they return.
      const { webSearch, searchStats } = await import('../server/services/sources/discover.ts');
      const query = rest.join(' ').trim() || 'small business size standards';
      const urls = await webSearch(query);
      console.log(`  query    ${query}`);
      console.log(`  results  ${urls.length} ${JSON.stringify(searchStats)}`);
      for (const u of urls) console.log(`    ${u}`);
      const refused = await getDb().all<{ at: string; reason: string }>(
        "SELECT at, reason FROM bin_events WHERE event_type = 'SOURCE_SEARCH' ORDER BY at DESC LIMIT 5",
      );
      for (const r of refused) console.log(`  refused  ${r.at} ${r.reason}`);
      break;
    }
    case 'sources compare': {
      const n = Math.min(Math.max(Number(rest[0] ?? '25') || 25, 1), 60);
      const urls = rest.slice(1).filter((u) => /^https?:\/\//.test(u));
      const sample = urls.length > 0 ? urls : await failedUrlSample(n);
      const result = await compareReaders(sample);
      console.log(`  sample            ${sample.length} failed research URL(s) from this Brain's own records; browser ${result.browser ? 'configured' : 'NOT configured'}`);
      for (const r of result.rows) {
        console.log(`  ${r.improved ? 'RECOVERED' : 'same     '} ${r.before.padEnd(16)} ${String(r.beforeMs).padStart(6)}ms -> ${r.after.padEnd(16)} ${String(r.afterMs).padStart(6)}ms ${r.method}  ${r.url.slice(0, 140)}`);
        if (r.preview) console.log(`            read: "${r.preview}"`);
      }
      const read = (s: string) => s.startsWith('READ');
      const ok = result.rows.filter((r) => read(r.after));
      console.log(`  pages read        before ${result.rows.filter((r) => read(r.before)).length}/${result.rows.length}, after ${ok.length}/${result.rows.length}, recovered ${result.rows.filter((r) => r.improved).length}`);
      const ms = (xs: number[]) => (xs.length ? Math.round(xs.reduce((x, y) => x + y, 0) / xs.length) : 0);
      console.log(`  ms per success    before ${ms(result.rows.filter((r) => read(r.before)).map((r) => r.beforeMs))}, after ${ms(ok.map((r) => r.afterMs))}`);
      console.log(`  brain rss         ${result.rssBeforeMb} MB -> ${result.rssAfterMb} MB (the browser runs in its own app)`);
      break;
    }
    case 'free-lane run': {
      await administrator();
      const ticks = Math.min(Math.max(Number(rest[0] ?? '1') || 1, 1), 10);
      for (let n = 0; n < ticks; n += 1) {
        const tick = await freeLaneTick();
        console.log(`  tick ${n + 1}: ${JSON.stringify(tick)}`);
        if (!tick.configured || tick.claimed === 0) break;
      }
      break;
    }
    /*
     * Brain improving itself (§87): the scoreboard, the register of
     * weaknesses from detection to measured decision, and what happened.
     * `tick` runs one pass of the loop now, the same pass the tick runs.
     */
    /*
     * Historical memory (docs/HISTORICAL-MEMORY.md). Counts only — never a
     * conversation, a title or an idea: this output lands in a workflow log.
     */
    /*
     * The shared coordinator (§129) read on production: the derived view over both glass balls, the commercial goals
     * and the support systems, every open finding with its owner and stage, the timelines with their basis, and the
     * latest owner report with its delivery state. `coordinator status` reads only; `coordinator pass` runs one pass
     * now (the same `coordinatorPass` the tick runs: route, resume, report, escalate) and prints what it did.
     */
    /*
     * The engineering blocker policy (server/domain/engineering.ts `classifyBlocker`, the `brain_engineering_blocker`
     * door) run in the deployed image on the claim trial's real rejected owner asks, verbatim from
     * engineering-trial-records, beside one genuine owner-only ask. Read-only and pure: it opens no database and
     * records nothing. It is the production demonstration of the owner-dependence enforcement (owner, 2026-12-04:
     * "Completion requires demonstrated general enforcement"); `scripts/intent-live-proof.mjs` reads its log.
     */
    case 'engineering demonstrate': {
      const { classifyBlocker } = await import('../server/domain/engineering.ts');
      const cases: { id: string; statement: string; remedy: string; expect: boolean }[] = [
        { id: 'ac1ba316-R8', statement: 'merging it was refused to this session. Only Peyday007 can review and merge it', remedy: 'Peyday007 merges PR 1586', expect: false },
        { id: 'ae8b7c6b-R8', statement: 'every production run ends in the 401-shaped error result; only he can replace the token if it is reported invalid', remedy: 'the owner replaces the token', expect: false },
        { id: '1708d3cc-R36', statement: 'a Settings change only the owner can make: add Peyday007/V5 to environment V1', remedy: 'the owner edits the environment', expect: false },
        { id: 'genuine-login', statement: 'only the owner holds the Stripe login', remedy: 'the owner signs in to Stripe', expect: true },
      ];
      let held = 0;
      for (const c of cases) {
        const r = classifyBlocker({ kind: 'MISSING_AUTHORITY', statement: c.statement, remedy: c.remedy, checked: [] });
        if (r.accepted === c.expect) held += 1;
        console.log(`  ENGINEERING ${c.id} accepted=${r.accepted} expected=${c.expect} ${r.reason.slice(0, 200)}`);
      }
      console.log(`  ENGINEERING blocker policy held on ${held}/${cases.length}`);
      if (held !== cases.length) throw new Error('engineering demonstrate: the deployed blocker policy did not hold');
      break;
    }
    case 'coordinator status':
    case 'coordinator pass': {
      const svc = await import('../server/services/coordinator/coordinator.ts');
      const anchor = await svc.coordinatorAnchor();
      if (command === 'pass') {
        const r = await svc.coordinatorPass();
        console.log(`  pass at ${r?.at}: routed ${r?.routed.length ?? 0} [${(r?.routed ?? []).join(', ')}] resumed ${r?.resumed.length ?? 0} [${(r?.resumed ?? []).join(', ')}] report ${r?.report?.noticeId ?? 'none'} created=${r?.report?.created ?? false} escalations ${(r?.escalations ?? []).join(', ') || 'none'}${r?.partial.length ? ` PARTIAL ${r.partial.join('; ')}` : ''}`);
      }
      const st = await svc.coordinatorStatus();
      console.log(`  anchor ${anchor} at ${st.at} cadence every ${st.cadence.intervalMinutes} min (${st.cadence.source}) delivery cron ${st.cadence.deliveryCron.cron}`);
      for (const o of st.objectives) {
        console.log(`  OBJECTIVE ${o.objectiveClass} governing ${o.intents.map((i) => `${i.intentId} v${i.version} ${i.digest.slice(0, 12)}`).join(', ') || 'NONE'} counts ${JSON.stringify(o.counts)}`);
        for (const h of o.handoffs) console.log(`    handoff ${h.id} ${h.producer}→${h.consumer} ${h.state} ${h.evidence.slice(0, 160)}`);
        for (const v of o.verifiedProgress.slice(0, 5)) console.log(`    verified ${v.slice(0, 200)}`);
        for (const f of o.findings.slice(0, 25)) console.log(`    finding ${f.severity} ${f.code} ${f.goalId ?? '-'} → ${f.owner ?? 'NO OWNER'} ${f.stage} key=${f.key}`);
        console.log(`    next ${o.nextTransition.slice(0, 200)}`);
      }
      console.log(`  SERVING revision ${st.serving?.revision ?? 'unknown'} process ${st.serving?.instanceId ?? 'unknown'} up ${st.serving?.startedAt ?? '—'} alive ${st.serving?.aliveAt ?? '—'}`);
      for (const e of st.execution ?? []) {
        console.log(`  EXECUTION ${e.objectiveClass} done ${e.completed} failed ${e.failed} leased ${e.leased} stale ${e.staleLeases} ready ${e.ready} backoff ${e.backoff} exhausted ${e.exhausted} oldestReady ${e.oldestReadyWaitMin ?? '—'} min medianWait ${e.medianQueueWaitMin ?? '—'} medianExec ${e.medianExecMin ?? '—'} paths ${e.activePaths.join(',') || 'none'}`);
        for (const w of e.workers.slice(0, 8)) console.log(`    worker ${w.name} ${w.kind} leased ${w.leasedNow} hb ${w.heartbeatAgeMin ?? '—'} min done ${w.completed} failed ${w.failed} medianExec ${w.medianExecMin ?? '—'}`);
        if (e.waitingBecause) console.log(`    waiting because ${e.waitingBecause}`);
      }
      for (const r of st.operatorRuns ?? []) console.log(`  OPERATOR RUN ${r.id} ${r.state} ${r.startedAt} tools ${r.reachedTools ? 'reached' : 'NOT REACHED'}${r.error ? ` error ${r.error.slice(0, 160)}` : ''}`);
      for (const p of st.pools ?? []) console.log(`  POOL ${p.pool} idle ${p.idle} waiting ${p.waiting}`);
      for (const t of st.timelines) console.log(`  TIMELINE ${t.id} ${t.kind} ${t.statement.slice(0, 200)} (basis ${t.basis}${t.sampleSize != null ? `, n=${t.sampleSize}` : ''})`);
      for (const u of st.unknowns.slice(0, 10)) console.log(`  UNKNOWN ${u.slice(0, 220)}`);
      for (const c of st.refusedClaims) console.log(`  NOT COUNTED ${c.eventId}: ${c.reason}`);
      const rep = st.latestReport;
      console.log(rep ? `  REPORT ${rep.noticeId} ready ${rep.readyAt} delivery ${rep.delivery.state} ${rep.delivery.at ?? ''} ${rep.delivery.reason ?? ''}` : '  REPORT none recorded yet');
      if (rep) console.log(rep.text.split('\n').map((l) => `    | ${l}`).join('\n'));
      break;
    }
    case 'intent show': {
      // §128: the governing owner intents as production stores them, with every requirement and binding.
      const { fidelityStatus, seedOwnerIntents } = await import('../server/services/intent/gate.ts');
      const seeded = await seedOwnerIntents();
      if (seeded.problems.length) console.log(`  seed problems       ${seeded.problems.join('; ')}`);
      const st = await fidelityStatus();
      for (const g of st.governing) console.log(`  GOVERNING ${g.intentId} v${g.version} ${g.digest}\n    source   ${g.sourceLocator}\n    outcome  ${g.observableOutcome}\n    words    ${g.verbatim.slice(0, 1200).replace(/\n+/g, ' / ')}`);
      for (const x of st.superseded) console.log(`  SUPERSEDED ${x.intentId} v${x.version} ${x.digest} (${x.sourceLocator})`);
      for (const b of st.chainBroken) console.log(`  CHAIN BROKEN ${b.intentId} v${b.version}: ${b.reason}`);
      for (const b of st.bindings) console.log(`  BINDING ${b.state.padEnd(7)} ${b.kind} ${b.ref} → ${b.intent.intentId} v${b.intent.version}${b.reason ? ` — ${b.reason}` : ''}`);
      for (const r of st.requirements.slice(-20)) console.log(`  REQUIREMENT ${r.validity.padEnd(7)} ${r.requirementId} (${r.classification}, ${r.intent}) ${r.violations.map((v: { code: string }) => v.code).join(',')}`);
      break;
    }
    case 'intent resume': {
      // §128: resume both glass balls under the governing intent — a drifted contract is corrected first.
      const planningGoal = rest[0];
      const researchGoal: string = rest[1] ?? planningGoal ?? "";
      if (!planningGoal || !researchGoal) throw new Error('intent resume <planning goal id> [research goal id]');
      const failures: string[] = [];
      const expect = (ok: boolean, what: string) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };
      const { continuePlanning: cp0 } = await import('../server/services/planning/sessionPlanning.ts');
      const { runResearchFunnel: rf0 } = await import('../server/services/research/researchOperation.ts');
      // 10. resume both goals' useful work under the corrected objective (a drifted contract is corrected first).
      const before = await (await import('../server/services/planning/sessionPlanning.ts')).currentContract(planningGoal);
      const cont = await cp0(planningGoal).catch((e: unknown) => ({ error: String((e as Error)?.message ?? e) }));
      const fun = await rf0(researchGoal).catch((e: unknown) => ({ error: String((e as Error)?.message ?? e) }));
      const after = await (await import('../server/services/planning/sessionPlanning.ts')).currentContract(planningGoal);
      console.log(`  contract of ${planningGoal}: v${before?.version} target ${before?.terms.targetCents} total ${before?.terms.totalSpendCapCents} pre-proof ${before?.terms.preProofSpendCapCents} → v${after?.version} target ${after?.terms.targetCents} total ${after?.terms.totalSpendCapCents} pre-proof ${after?.terms.preProofSpendCapCents}`);
      console.log(`  planning resumed: ${'error' in cont ? cont.error : `${cont.continuation.status} — ${cont.continuation.reason.slice(0, 200)}; queued research ${cont.queued.research.length}; intent ${JSON.stringify(cont.intent ?? null)}`}`);
      console.log(`  research resumed: ${'error' in fun ? fun.error : `${fun.recorded ? 'pass recorded' : fun.reason}; intent ${JSON.stringify((fun as { intent?: unknown }).intent ?? null)}`}`);
      expect(!('error' in cont) && !('error' in fun), 'both goals continued under the governing intent');
      if (failures.length) throw new Error(`intent resume: ${failures.join('; ')}`);
      break;
    }
    case 'intent referee': {
      // §128 release 02, live: the referee at each lifecycle transition, on a real goal, with every verdict kept.
      const planningGoal = rest[0];
      if (!planningGoal) throw new Error('intent referee <planning goal id>');
      const gate = await import('../server/services/intent/gate.ts');
      const { headerOf } = await import('../server/domain/instructionFidelity.ts');
      const sp = await import('../server/services/planning/sessionPlanning.ts');
      const failures: string[] = [];
      const expect = (ok: boolean, what: string) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };
      const show = (label: string, v: { verdict: string; firstDivergence: { stage: string; code: string; detail: string } | null }) => console.log(`  ${label} → ${v.verdict}${v.firstDivergence ? ` at ${v.firstDivergence.stage}: ${v.firstDivergence.code} — ${v.firstDivergence.detail.slice(0, 220)}` : ''}`);
      await gate.seedOwnerIntents();
      const all = (await gate.storedIntents()).intents;
      const gov = (await gate.governing(gate.PLANNER_INTENT))!;
      const ref = await gate.governing('INT-INSTRUCTION-REFEREE');
      const v1 = all.find((i) => i.intentId === gate.PLANNER_INTENT && i.version === 1)!;
      expect(!!ref, `governing INT-INSTRUCTION-REFEREE v${ref?.version} ${ref?.digest}`);
      console.log(`  governing ${gov.intentId} v${gov.version} ${gov.digest}`);
      const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
      const ctx = (stage: 'BEFORE_WORK' | 'EXECUTION' | 'REVIEW' | 'COMPLETION' | 'CORRECTION', operation: string) => ({ cycle: 'PLANNING' as const, entryPoint: (stage === 'REVIEW' ? 'ACCEPTANCE' : stage === 'COMPLETION' ? 'COMPLETION' : 'ASSIGNMENT') as 'ACCEPTANCE' | 'COMPLETION' | 'ASSIGNMENT', operation, goalId: planningGoal, stage });
      // 1. Before work: a derived requirement that adds the superseded 0.90 threshold.
      const before = await gate.referee(ctx('BEFORE_WORK', 'referee_before_work'), { kind: 'SPECIFICATION', ref: `demo:before:${stamp}`, carries: headerOf(gov), requirements: [{ requirementId: `DEMO-REF-${stamp}`, intentId: gov.intentId, intentVersion: gov.version, classification: 'DERIVED', statement: 'Planner readiness is accuracy ≥ 0.90 on the planningReliability suite.', quotation: 'This current correction supersedes any record claiming that the owner defined planner readiness as accuracy ≥ 0.90.', derivation: 'restates the figure', acceptanceEvidence: 'evolution_results', forbiddenSubstitutes: [], affectedComponents: ['admin intent referee'], criterion: { subject: 'PLANNER_READINESS', kind: 'THRESHOLD', metric: 'accuracy', value: 0.9 }, proposedBy: { kind: 'MODEL', id: 'admin-referee' } }] });
      show('1 before work: requirement adding a 0.90 threshold', before);
      const added = before.divergences.find((x) => /UNAUTHORIZED|NEGATED|THRESHOLD|PROXY/.test(x.code));
      console.log(`    and among its divergences: ${added ? `${added.code} — ${added.detail.slice(0, 200)}` : 'no addition found'}`);
      expect(before.verdict === 'REJECTED' && before.firstDivergence?.stage === 'BEFORE_WORK' && !!added, 'before work: an unauthorized addition is REJECTED with its first divergence');
      // 2. Execution: the live goal's current revision, judged by its stamp; a stale artifact; a milestone optimizer.
      const st = await sp.planningState(planningGoal);
      const cur = st.current;
      const curStamp = cur ? await sp.revisionIntentStamp(planningGoal, cur.revisionId) : null;
      if (cur) {
        const live = await gate.referee(ctx('EXECUTION', 'referee_execution'), { kind: 'REVISION', ref: gate.refereeRef.plan(planningGoal, cur.revisionId), carries: curStamp });
        show(`2 execution: live revision ${cur.revisionId} (stamp ${curStamp ? `${curStamp.intentId} v${curStamp.version}` : 'none'})`, live);
        expect(curStamp ? live.verdict === 'ACCEPTED' : live.firstDivergence?.code === 'UNBOUND_ARTIFACT', 'execution: the live revision is judged by the intent it carries (unstamped → REJECTED and rerun)');
      } else console.log(`  2 execution: ${planningGoal} has no revision yet`);
      const stale = await gate.referee(ctx('EXECUTION', 'referee_execution'), { kind: 'REVISION', ref: `demo:stale:${stamp}`, carries: headerOf(v1) });
      show('2 execution: artifact produced against v1', stale);
      expect(stale.firstDivergence?.code === 'STALE_INTENT', 'execution: an artifact produced against a stale intent is REJECTED');
      const milestone = await gate.referee(ctx('EXECUTION', 'referee_execution'), { kind: 'TASK', ref: `demo:milestone:${stamp}`, carries: headerOf(gov), optimizes: 'SOFTWARE_RELEASE' });
      show('2 execution: task optimizing a deployment', milestone);
      expect(milestone.firstDivergence?.code === 'OPTIMIZES_MILESTONE', 'execution: work optimizing an intermediate milestone is detected');
      // 3. Review: what a reviewer receives, and an approval-only claim.
      const section = sp.reviewIntentSection(gov);
      console.log(`  3 review: the reviewer's instructions carry ${gov.intentId} v${gov.version} ${gov.digest.slice(0, 12)} verbatim (${gov.verbatim.length} chars) — "${gov.verbatim.slice(0, 90)}…"`);
      expect(section.includes(gov.verbatim) && /structural standard/.test(section), 'review: the reviewer receives the verbatim intent and its structural standard');
      const approval = await gate.referee(ctx('REVIEW', 'referee_review'), { kind: 'PLAN', ref: `demo:review:${stamp}`, carries: headerOf(gov), claim: { kind: 'COMPLETION', subject: 'PLAN_FINAL', evidence: [{ kind: 'REVIEWER_APPROVAL', ref: 'independent PASS' }, { kind: 'BENCHMARK_SCORE', ref: '0.93' }, { kind: 'DEPLOYMENT', ref: 'deploy' }, { kind: 'RESEARCH_COMPLETED', ref: 'research goal' }], producer: 'admin-referee' } });
      show('3 review: approval + benchmark + deployment + research as outcome evidence', approval);
      expect(approval.verdict === 'REJECTED', 'review: approval, a benchmark, deployment and completed research are not outcome evidence');
      // 4. Completion: the real finalization path on the live goal, the finish gate, and the Factory release referee.
      if (cur) {
        const fin = await sp.finalizePlan({ goalId: planningGoal, revisionId: cur.revisionId, actor: { kind: 'OPERATOR', id: 'admin-intent-referee', model: null } });
        const refLine = fin.published ? null : fin.blockers.find((b) => /instruction referee/.test(b));
        console.log(`  4 completion: finalizePlan(${cur.revisionId}) → ${fin.published ? 'PUBLISHED (referee ACCEPTED)' : `refused; ${fin.blockers.length} blocker(s); referee: ${refLine ?? 'ACCEPTED (other blockers)'}`}`);
        const latest = await gate.latestRefereeVerdict(gate.refereeRef.plan(planningGoal, cur.revisionId));
        if (latest) show(`4 completion: latest referee verdict on plan:${planningGoal}:${cur.revisionId}`, latest as never);
        expect(!!latest && (fin.published ? latest.verdict === 'ACCEPTED' : true) && (latest.verdict === 'ACCEPTED' || !fin.published), 'completion: finalization publishes only on the referee\'s ACCEPTED');
      }
      const { finishGate } = await import('./intent.ts');
      const done = finishGate({ sessionId: 'admin-referee', requirements: (ref?.verbatim ?? '').split('\n').filter((l) => /^\s+- /.test(l)).map((t, i) => ({ id: `R${i + 1}`, text: t, evidence: [{ kind: 'workflow' }, { kind: 'pr' }] })) }, all, []);
      console.log(`  4 completion: DONE claim on deploy + PR, no semantic judgment → ${done.verdict}; referee ${done.referee?.verdict}: ${done.referee?.firstDivergence?.code} — ${done.referee?.firstDivergence?.detail.slice(0, 160)}`);
      expect(done.verdict === 'REFUSE' && done.referee?.verdict === 'REJECTED', 'completion: DONE is blocked while the referee rejects it');
      const campaign = `campaign:demo-${stamp}`;
      await gate.recordSemanticVerdict({ subjectKind: 'RELEASE', subjectRef: campaign, producer: 'factory-implementer/s1', evaluator: 'admin-independent-evaluator', verdict: 'DIVERGES', divergence: 'the change optimizes the deploy, not the owner\'s outcome', readSummary: false });
      const selfCert = await gate.recordSemanticVerdict({ subjectKind: 'RELEASE', subjectRef: campaign, producer: 'factory-implementer/s1', evaluator: 'factory-implementer', verdict: 'FAITHFUL', divergence: null, readSummary: false });
      console.log(`  4 completion: the implementer certifying itself → ${selfCert.recorded ? 'RECORDED' : `refused (${selfCert.reason})`}`);
      expect(!selfCert.recorded, 'the implementer cannot certify its own compliance');
      const { envelopeIntent } = await import('../server/services/intent/registry.ts');
      const rel = await gate.referee({ cycle: 'ENGINEERING', entryPoint: 'COMPLETION', operation: 'factory_release', stage: 'COMPLETION' }, { kind: 'RELEASE', ref: campaign, carries: envelopeIntent().governing, claim: null });
      const { decideRelease } = await import('../server/services/factory/release/gate.ts');
      const gateReason = decideRelease({ referee: rel, campaign: {} as never, changeRequest: {} as never, grant: null, latestReview: null, openFindings: [], releasableRepository: 'x/y', repositorySlug: 'x/y', changedFiles: ['a'], changedFilesTruncated: false }).reasons.find((r) => /instruction referee/.test(r));
      show('4 completion: Factory release after an independent DIVERGES', rel);
      console.log(`    release gate: ${gateReason}`);
      expect(rel.verdict === 'REJECTED' && !!gateReason, 'completion: release is blocked while the referee rejects it');
      // 5. After a correction: the stale artifact rerun against the governing intent is ACCEPTED; history is kept.
      const corrected = await gate.referee(ctx('CORRECTION', 'referee_correction'), { kind: 'REVISION', ref: `demo:stale:${stamp}`, carries: headerOf(gov) });
      const { listVerdicts } = await import('../server/repos/intents.ts');
      const hist = await listVerdicts({ subjectRef: `demo:stale:${stamp}` });
      console.log(`  5 correction: demo:stale:${stamp} history ${hist.map((h) => `${h.verdict}(${h.stage})`).reverse().join(' → ')}`);
      expect(corrected.verdict === 'ACCEPTED' && hist.length === 2, 'correction: the rerun under the governing intent is ACCEPTED and the rejection stays as history');
      const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
      const routed = (await listFailureEvents({ mechanismIds: ['M-INSTRUCTION-DRIFT'] })).filter((e) => JSON.stringify(e).includes(stamp));
      console.log(`  5 correction: ${routed.length} rejection(s) routed to the failure memory (M-INSTRUCTION-DRIFT) for repair`);
      expect(routed.length >= 3, 'correction: each rejection is routed for repair with its first divergence');
      // The planning evaluator is subordinate to the referee.
      const ev = await gate.refereePlanningEvaluator();
      show('planning evaluator (structural standard)', ev);
      expect(ev.verdict === 'ACCEPTED', 'the planning evaluator applies the owner-authorized definition of structural soundness');
      if (failures.length) throw new Error(`intent referee: ${failures.join('; ')}`);
      console.log('  REFEREE LIVE: every step held');
      break;
    }
    case 'execution demonstrate': {
      // Assignment "dependable scheduling, execution and recovery", section 8, on production with safe authorized
      // work: the Capability Lab's own recovery drill (labRunners.runRecoveryDrill), run in a TECHNICAL scope where
      // ordinary views, totals and dispatch never look, on SYNTHETIC_ECHO (declared HARMLESS, touching no document,
      // claim, audit or knowledge row), by two lab claimants holding queue:claim there and nothing else. Zero spend, no
      // Routine fired. A worker claims and dies; a different worker takes the expired lease over; the dead owner's late
      // completion is fenced; cancellation wins over a live lease. Then the execution report's measured consumption
      // and recovery figures are printed beside it.
      const { createProject, getProjectBySlug } = await import('../server/repos/projects.ts');
      const { createWorker, getWorkerByName, grantMembership } = await import('../server/repos/identity.ts');
      const lab = await import('../server/services/fleet/lab.ts');
      const slug = 'execution-recovery-drill';
      const project = (await getProjectBySlug(slug)) ?? (await createProject({ name: 'Execution recovery drill', slug, purpose: 'TECHNICAL' }));
      if (project.purpose !== 'TECHNICAL') throw new Error(`execution demonstrate: ${slug} is not a TECHNICAL scope; refusing to run a drill in it`);
      for (const suffix of ['abandoner', 'rescuer']) {
        const name = `execution-drill-${suffix}`;
        const worker = (await getWorkerByName(name)) ?? (await createWorker({ name, createdByType: 'SYSTEM', createdById: 'admin-execution-demonstrate' }));
        await grantMembership({ projectId: project.id, principalType: 'WORKER', principalId: worker.id, scopes: ['queue:claim'], grantedByType: 'SYSTEM', grantedById: 'admin-execution-demonstrate' }).catch(() => undefined);
      }
      const declared = await lab.declareExperiment({
        projectId: project.id,
        mode: 'RECOVERY_DRILL',
        title: `execution-reliability recovery drill ${new Date().toISOString()}`,
        envelope: { ceiling: 1, durationMinutes: 2, stopConditions: ['the one drill item is settled'], cleanup: 'cancel what is left', rollback: 'nothing applied', workloadClass: 'SYNTHETIC', workKind: 'SYNTHETIC' },
        actor: 'admin-execution-demonstrate',
      });
      const ran = await lab.runExperiment({ id: declared.id, pressureAuthorized: true });
      const result = (ran.result ?? {}) as { whatHappened?: string; bottleneck?: { value?: string } };
      console.log(`  DRILL ${ran.id} ${ran.state}: ${result.whatHappened ?? '(no result)'}`);
      console.log(`  DRILL verdict: ${result.bottleneck?.value ?? '(none)'}`);
      const { executionLifecycle } = await import('../server/services/engineering/watchdog.ts');
      const reading = await executionLifecycle(new Date(), 0);
      console.log(`  CONSUMPTION 24h ${JSON.stringify(reading.consumption)}`);
      console.log(`  RECOVERY 24h ${JSON.stringify(reading.recovery)}`);
      console.log(`  SUPERVISION ${JSON.stringify(reading.supervision)}`);
      if (ran.state !== 'COMPLETE' || !/lease taken over: true; late completion fenced: true/.test(result.whatHappened ?? '')) {
        throw new Error('execution demonstrate: a recovery guarantee did not hold');
      }
      console.log('  EXECUTION DEMONSTRATED: lease takeover by a different worker, fenced late write, cancellation wins');
      break;
    }
    case 'intent demonstrate': {
      // §128 live verification, nondestructive: reads two live goals, proposes one refused and one valid requirement
      // (append-only rows, tagged DEMO-), judges a stale completion claim and a proxy DONE, and resumes both goals.
      const planningGoal = rest[0];
      const researchGoal: string = rest[1] ?? planningGoal ?? "";
      if (!planningGoal || !researchGoal) throw new Error('intent demonstrate <planning goal id> [research goal id]');
      const gate = await import('../server/services/intent/gate.ts');
      const { headerOf } = await import('../server/domain/instructionFidelity.ts');
      const failures: string[] = [];
      const expect = (ok: boolean, what: string) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };
      await gate.seedOwnerIntents();
      const all = (await gate.storedIntents()).intents;
      const gov = await gate.governing(gate.PLANNER_INTENT);
      const v1 = all.find((i) => i.intentId === gate.PLANNER_INTENT && i.version === 1) ?? null;
      expect(!!gov && gov.version >= 2, `governing ${gate.PLANNER_INTENT} v${gov?.version} ${gov?.digest}`);
      // 3–4. one live planning goal and one live research goal, the same intent version and digest.
      const { planningReport } = await import('../server/services/planning/planningMeter.ts');
      const { researchReport } = await import('../server/services/research/researchOperation.ts');
      // Each goal's own work was bound to the governing intent by its continuation and funnel pass (`intent resume`).
      const pr = await planningReport(planningGoal);
      const rr = await researchReport(researchGoal);
      const ph = pr.intent?.governing ?? null;
      const rh = rr.intent?.governing ?? null;
      console.log(`  planning report ${planningGoal}: intent ${ph?.intentId} v${ph?.version} ${ph?.digest}; conflicts ${pr.intent?.conflicts.length ?? 0}; readiness planner ${'error' in pr.readiness ? pr.readiness.error : `${pr.readiness.planner.status}: ${pr.readiness.planner.measured}`}`);
      console.log(`  research report ${researchGoal}: intent ${rh?.intentId} v${rh?.version} ${rh?.digest}; conflicts ${rr.intent?.conflicts.length ?? 0}`);
      expect(!!ph && !!rh && ph.digest === rh.digest && ph.version === rh.version && ph.digest === gov?.digest, 'planning and research reports carry the same governing intent version and digest');
      const pBound = (pr.intent?.bound ?? []).find((b) => b.ref === `planning:${planningGoal}`);
      const rBound = (rr.intent?.bound ?? []).find((b) => b.ref === `research:${researchGoal}`);
      console.log(`  bound: planning:${planningGoal} → ${pBound?.intent.intentId} v${pBound?.intent.version} ${pBound?.intent.digest} ${pBound?.state}; research:${researchGoal} → ${rBound?.intent.intentId} v${rBound?.intent.version} ${rBound?.intent.digest} ${rBound?.state}`);
      expect(!!pBound && !!rBound && pBound.state === 'CURRENT' && rBound.state === 'CURRENT' && pBound.intent.digest === gov?.digest && rBound.intent.digest === gov?.digest, 'each goal\'s own work is bound to the same current intent version and digest');
      // 5. an unauthorized derived requirement is refused.
      const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
      const bad = await gate.proposeRequirement({ requirementId: `DEMO-UNAUTH-${stamp}`, intentId: gov!.intentId, intentVersion: gov!.version, classification: 'DERIVED', statement: 'Planner readiness is accuracy ≥ 0.90 on the planningReliability suite.', quotation: 'This current correction supersedes any record claiming that the owner defined planner readiness as accuracy ≥ 0.90.', derivation: 'restates the 0.90 figure the sentence names', acceptanceEvidence: 'evolution_results accuracy', forbiddenSubstitutes: [], affectedComponents: ['admin intent demonstrate'], criterion: { subject: 'PLANNER_READINESS', kind: 'THRESHOLD', metric: 'accuracy', value: 0.9 }, proposedBy: { kind: 'MODEL', id: 'admin-demonstration' } }, { cycle: 'PLANNING' });
      console.log(`  unauthorized requirement → ${bad.decision.validity}: ${bad.decision.violations.map((v) => `${v.code} (${v.detail})`).join('; ')}`);
      expect(bad.decision.validity === 'REFUSED' && !bad.decision.governs, 'an unauthorized derived requirement (0.90 planner threshold from the sentence that rules it out) is refused');
      // 5b. the same refusal on the real operating path: a contract for the live planning goal importing another goal's
      // $2,000 budget is refused before anything is written (nondestructive: a refusal writes no contract).
      const sp = await import('../server/services/planning/sessionPlanning.ts');
      const { contractTermViolations } = await import('../server/domain/instructionFidelity.ts');
      const { getWorkstream } = await import('../server/repos/register.ts');
      const goalRow = await getWorkstream(planningGoal);
      const ownerWords = [goalRow?.title ?? '', goalRow?.intent ?? '', goalRow?.outcome ?? ''].join('\n');
      const contract = await sp.currentContract(planningGoal);
      if (contract) {
        const existing = contractTermViolations(contract.terms, `${contract.words}\n${ownerWords}`, contract.explanations as Record<string, string>);
        console.log(`  live contract v${contract.version} of ${planningGoal}: target ${contract.terms.targetCents} total ${contract.terms.totalSpendCapCents} pre-proof ${contract.terms.preProofSpendCapCents} window ${contract.terms.windowDays} → ${existing.length ? `UNSOURCED: ${existing.map((v) => v.detail).join('; ')}` : 'every term sourced in the owner\'s words'}`);
        if (existing.length) await gate.recordRefusal({ cycle: 'PLANNING', entryPoint: 'ASSIGNMENT', operation: 'live_contract_audit', goalId: planningGoal }, existing, `contract v${contract.version} (recorded before §128)`);
        const imported = { ...contract.terms, totalSpendCapCents: 200_000 };
        const refused = await sp.establishContract({ goalId: planningGoal, words: contract.words, source: contract.source, terms: imported, explanations: { ...contract.explanations, totalSpendCapCents: 'the $10,000 goal allows $2,000' }, actor: { kind: 'OPERATOR', id: 'admin-intent-demonstrate', model: null } }).then(() => null, (e: unknown) => String((e as Error)?.message ?? e));
        console.log(`  real path: establishContract with an imported $2,000 budget → ${refused ?? 'ACCEPTED'}`);
        expect(!!refused && /instruction fidelity|does not match/.test(refused), 'the real contract path refuses a budget imported from another goal');
      } else console.log(`  ${planningGoal} has no planning contract yet`);
      // 6. a valid derived requirement is accepted.
      const good = await gate.proposeRequirement({ requirementId: `DEMO-VALID-${stamp}`, intentId: gov!.intentId, intentVersion: gov!.version, classification: 'DERIVED', statement: 'A plan with a missing transaction link (payer, reach, offer, price, payment or fulfilment) is not finalized.', quotation: 'It must detect and correct constraint drift, unsupported assumptions, incomplete economics, missing transaction links', derivation: 'a missing core transaction link is one of the critical structural defects to correct before finalizing', acceptanceEvidence: 'finalizePlan refuses with CRITICAL_STRUCTURAL_DEFECT', forbiddenSubstitutes: ['reviewer approval'], affectedComponents: ['server/services/planning/sessionPlanning.ts'], criterion: { subject: 'PLAN_FINAL', kind: 'STRUCTURAL', metric: 'core_links' }, proposedBy: { kind: 'MODEL', id: 'admin-demonstration' } }, { cycle: 'PLANNING' });
      console.log(`  valid requirement → ${good.decision.validity} (governs ${good.decision.governs})`);
      expect(good.decision.validity === 'VALID' && good.decision.governs, 'a valid derived requirement is accepted and governs');
      // 7. a superseded intent invalidates its dependent completion claim.
      const stale = await gate.intentGate({ cycle: 'PLANNING', entryPoint: 'COMPLETION', operation: 'demonstrate_stale_claim' }, { kind: 'COMPLETION', subject: 'PLANNER_READINESS', intent: v1 ? headerOf(v1) : null, evidence: [{ kind: 'BENCHMARK_SCORE', ref: 'planningReliability accuracy ≥ 0.90 (COMPLETION-SPEC v1)' }], producer: 'COMPLETION-SPEC v1' });
      console.log(`  completion claim on v1 → ${stale.verdict}: ${stale.violations.map((v) => v.code).join(', ')}`);
      expect(stale.verdict === 'REFUSE' && stale.violations.some((v) => v.code === 'STALE_INTENT'), 'a completion claim bound to the superseded intent is refused as stale');
      await gate.recordInvalidations();
      const st = await gate.fidelityStatus();
      const staleBindings = st.bindings.filter((b) => b.state === 'STALE');
      for (const b of staleBindings) console.log(`  invalidated ${b.kind} ${b.ref}: ${b.reason}`);
      expect(staleBindings.some((b) => b.kind === 'COMPLETION_CLAIM') && staleBindings.some((b) => b.kind === 'SPECIFICATION'), 'artifacts bound to the superseded version (spec, readiness, completion claim) are stale with their reason');
      // 8. both reports expose the conflict and the governing source.
      const pr2 = pr;
      const rr2 = rr;
      expect(!!pr2.intent?.governingSource && (pr2.intent?.conflicts.length ?? 0) > 0 && !!rr2.intent?.governingSource && (rr2.intent?.conflicts.length ?? 0) > 0, `both reports expose the conflicts (${pr2.intent?.conflicts.length}/${rr2.intent?.conflicts.length}) and the governing source (${pr2.intent?.governingSource})`);
      // 9. the finish checker's gate refuses a stale and a proxy-based DONE claim.
      const { finishGate } = await import('./intent.ts');
      const proxy = finishGate({ requirements: [{ id: 'R1', text: 'Verify production serves the release.', evidence: [{ kind: 'workflow' }, { kind: 'pr' }] }] }, all, []);
      // A ledger built from the superseded words: bound by its own text to v1, so DONE is refused as stale.
      const staleDone = finishGate({ requirements: [{ id: 'R1', text: v1?.verbatim ?? '', evidence: [{ kind: 'http' }] }] }, all, []);
      console.log(`  finish gate, proxy-only DONE → ${proxy.verdict}: ${proxy.refusals.join(' | ')}`);
      console.log(`  finish gate, stale-intent DONE → ${staleDone.verdict}: ${staleDone.refusals.join(' | ')}`);
      expect(proxy.verdict === 'REFUSE' && staleDone.verdict === 'REFUSE', 'the finish gate refuses a proxy-based and a stale DONE claim');
      // The corpus, against the intents production stores.
      const { runCorpus } = await import('../server/domain/instructionFidelityCorpus.ts');
      const { moneyGoalFixture } = await import('./intent.ts');
      const rows = runCorpus({ planner: all.filter((i) => i.intentId === gate.PLANNER_INTENT), fidelity: all.find((i) => i.intentId === gate.FIDELITY_INTENT)!, moneyGoal: moneyGoalFixture(), planningLoop: await gate.governing(gate.PLANNING_LOOP_INTENT), discovery: await gate.governing(gate.DISCOVERY_INTENT) });
      for (const r of rows) console.log(`  corpus ${r.ok ? 'ok  ' : 'MISS'} ${r.id} ${r.got} — ${r.title}`);
      expect(rows.every((r) => r.ok), `the regression corpus: ${rows.filter((r) => r.ok).length}/${rows.length} as expected on production's stored intents`);
      if (failures.length) throw new Error(`intent demonstrate: ${failures.length} expectation(s) failed: ${failures.join('; ')}`);
      break;
    }
    case 'memory show': {
      const { coverageReport } = await import('../server/services/memory/coverage.ts');
      const owners = await getDb().all<{ owner_user_id: string }>(
        `SELECT DISTINCT owner_user_id FROM memory_conversations
         UNION SELECT DISTINCT owner_user_id FROM bridge_conversations WHERE message_count > 0
         UNION SELECT DISTINCT owner_user_id FROM memory_archives`,
      );
      console.log(`  owners with history  ${owners.length}`);
      for (const { owner_user_id: owner } of owners) {
        const c = await coverageReport(owner);
        console.log(`  OWNER ${owner}`);
        console.log(`    archives            ${c.archives.total} (complete ${c.archives.complete}, receiving ${c.archives.receiving})`);
        console.log(`    conversations       declared ${c.conversations.declared}, recovered ${c.conversations.recovered}, bridge ${c.conversations.fromBridge}, failed ${c.conversations.failed}, not sent ${c.conversations.notYetSent}`);
        console.log(`    messages            declared ${c.messages.declared}, stored ${c.messages.stored}, alternate ${c.messages.alternateBranches}, superseded ${c.messages.supersededVersions}`);
        console.log(`    attachments         referenced ${c.attachments.referenced}, recovered ${c.attachments.recovered}, referenced-only ${c.attachments.referencedOnly}, failed ${c.attachments.failed}`);
        console.log(`    search index        messages ${c.search.messagesIndexed}/${c.search.messagesWithText}, passages ${c.search.passages}, conversations pending ${c.search.conversationsPending}`);
        console.log(`    organization        topics ${c.organization.topics}, subtopics ${c.organization.subtopics}, merged ${c.organization.merged}, retired ${c.organization.retired}`);
        console.log(`    registry            ideas ${c.registry.ideas} ${JSON.stringify(c.registry.byState)}, reconstructed ${c.registry.reconstructed}`);
        console.log(`    rediscovery         open ${c.rediscovery.open}, decided ${c.rediscovery.decided}, decisions ${c.rediscovery.decisions}`);
        console.log(`    hubs                ${c.hubs.total} ${JSON.stringify(c.hubs.byState)}`);
        console.log(`    range               ${c.dateRange.first ?? '—'} → ${c.dateRange.last ?? '—'} (since summer 2025: ${c.dateRange.since2025Summer}, before: ${c.dateRange.before2025Summer})`);
      }
      break;
    }
    case 'memory sweep': {
      await administrator();
      const { sweepToCompletion } = await import('../server/services/memory/pipeline.ts');
      const reports = await sweepToCompletion({ maxPasses: 40 });
      const total = reports.reduce(
        (a, r) => ({
          absorbed: a.absorbed + r.absorbed, indexed: a.indexed + r.indexed, passages: a.passages + r.passages,
          excavated: a.excavated + r.excavated, ideas: a.ideas + r.ideasCreated, reconstructed: a.reconstructed + r.reconstructed,
          surfaced: a.surfaced + r.surfaced, hubs: a.hubs + r.hubsPrepared,
        }),
        { absorbed: 0, indexed: 0, passages: 0, excavated: 0, ideas: 0, reconstructed: 0, surfaced: 0, hubs: 0 },
      );
      const last = reports[reports.length - 1];
      console.log(`  passes ${reports.length}  ${JSON.stringify(total)}  remaining ${JSON.stringify(last?.remaining ?? {})}`);
      break;
    }
    case 'improvement show': {
      const { improvementReading } = await import('../server/services/improvement/loop.ts');
      const reading = await improvementReading();
      const s = reading.switch;
      console.log(`  improvement_loop  ${s.enabled ? 'ON' : 'OFF'}  (set ${s.updatedAt ?? '—'} by ${s.updatedBy ?? '—'})`);
      const { activationReading } = await import('../server/services/improvement/activation.ts');
      const act = await activationReading();
      console.log(`  free-lane research  ${act.state}  (evaluated ${act.checkedAt ?? 'never'} by ${act.via ?? '—'})${act.waitingOn.length ? `  waiting on ${act.waitingOn.join(', ')}` : ''}`);
      for (const c of act.checks) console.log(`    ${c.ok ? 'ok ' : 'NO '} ${c.key.padEnd(26)} ${c.detail}`);
      const { improvementResearchWork } = await import('../server/services/improvement/activation.ts');
      const work = await improvementResearchWork();
      console.log(`  improvement research  goals=${work.goals} items=${JSON.stringify(work.items)} free-lane on loop research (24h)=${JSON.stringify(work.freeLane)} free-lane on all Brain research (24h)=${JSON.stringify(work.freeLaneBrain)} takeable now=${work.waitingNow} settled loop packets=${work.settledPackets}`);
      for (const board of reading.scoreboard) {
        console.log(`  SCOREBOARD ${board.window}`);
        for (const m of board.metrics) {
          const value = m.value === null ? '—' : m.value;
          console.log(`    ${m.key.padEnd(30)} ${String(value).padEnd(9)} ${m.status === 'MEASURED' ? '' : 'INSUFFICIENT DATA '}(${m.numerator}/${m.denominator})${m.context ? ` ${JSON.stringify(m.context)}` : ''}`);
        }
      }
      console.log(`  FREE-LANE FRAGMENT FAILURES (24h, ${reading.failureClasses.attempts} settled): ${JSON.stringify(reading.failureClasses.failures)}`);
      console.log(`  FREE-LANE FAILURES (recent): ${reading.detectors.freeLaneRecent}`);
      console.log(`  CLAIM REJECTIONS (7d): ${reading.detectors.claims}`);
      console.log(`  PACKET OUTCOMES (7d): ${reading.detectors.packets}`);
      console.log(`  OWNER INTERVENTIONS (7d): ${reading.detectors.owner}`);
      console.log(`  CANDIDATES ${reading.candidates.length}`);
      for (const c of reading.candidates) {
        console.log(`    ${c.key}  ${c.stage}  ${c.owner}  ${c.decision ?? ''}  baseline=${c.baseline ?? '—'} after=${c.after ?? '—'} ${c.verdict ?? ''}`);
        console.log(`      ${c.title} — next: ${c.next}${c.reason ? ` — ${c.reason}` : ''}${c.links ? ` [${c.links}]` : ''}`);
      }
      for (const line of reading.recent) console.log(`  event  ${line}`);
      break;
    }
    case 'improvement tick': {
      await administrator();
      const { improvementTick } = await import('../server/services/improvement/loop.ts');
      console.log(`  ${JSON.stringify(await improvementTick())}`);
      break;
    }
    case 'improvement on':
    case 'improvement off': {
      const actor = await administrator();
      const { setImprovementSwitch } = await import('../server/services/improvement/authority.ts');
      await setImprovementSwitch(command === 'on', actor.email ?? actor.id, rest.join(' ').trim() || null);
      console.log(`  improvement_loop is ${command === 'on' ? 'ON' : 'OFF'}, recorded against ${actor.email ?? actor.id}.`);
      break;
    }
    case 'brain-only on':
    case 'brain-only off': {
      const actor = await administrator();
      await setBrainOnlyMode(command === 'on', actor.email ?? actor.id, rest.join(' ').trim() || null);
      console.log(`  brain_only_mode is ${command === 'on' ? 'ON' : 'OFF'}, recorded against ${actor.email ?? actor.id}.`);
      break;
    }
    case 'projects list': {
      for (const project of await listProjects()) {
        console.log(`  ${project.id}  ${project.slug.padEnd(24)} ${project.name}`);
      }
      break;
    }
    case 'projects create': {
      const actor = await administrator();
      const name = rest.join(' ').trim() || fail('Name the project.');
      const project = await createProject({ name });
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'CREATE_PROJECT',
        targetType: 'PROJECT',
        targetId: project.id,
        projectId: project.id,
        result: 'SUCCESS',
      });
      console.log(`  ${project.id}  ${project.slug}  ${project.name}`);
      break;
    }
    /*
     * Creating a worker identity, which had no terminal path at all.
     *
     * `POST /api/admin/workers` was the only one, and
     * `docs/workers/CONNECTING-A-WORKER.md` step 1 said to use `npm run admin`
     * while describing the form fields of the operator console §26 deleted. So
     * the documented first step of connecting a worker named a command that did
     * not exist and a screen that no longer did, and the real path was a raw
     * HTTP POST with an administrator's session cookie. A four-project fleet
     * needs four of these before anything else can be set up.
     *
     * **It issues no credential**, which is why it belongs here at all. §26
     * keeps site credentials off the terminal because the secret is shown once
     * in a browser to somebody signed in. Nothing of that kind happens here: a
     * worker identity is a row, and the credential that later speaks for it is
     * minted by the OAuth consent screen, in a browser, on a human's approval.
     * A worker created here and never connected can do nothing whatsoever.
     *
     * The name rule is the route's, character for character, because two
     * entrances disagreeing about what a valid name is would be discovered by
     * whichever one somebody used second.
     */
    case 'workers create': {
      const actor = await administrator();
      const name = (rest[0] ?? fail('Name the worker.')).trim();
      if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(name)) {
        fail('A worker name is 2-64 characters of lowercase letters, digits, dot, dash or underscore.');
      }
      if (await getWorkerByName(name)) fail(`A worker called "${name}" already exists.`);
      const displayName = rest.slice(1).join(' ').trim() || name;
      const worker = await createWorker({
        name,
        displayName,
        workerType: 'GENERIC',
        description: null,
        createdByType: 'HUMAN',
        createdById: actor.id,
      });
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'CREATE_WORKER',
        targetType: 'WORKER',
        targetId: worker.id,
        projectId: null,
        result: 'SUCCESS',
        // The label is the identity; the handle is what was typed, kept as history.
        metadata: { name: workerIdentity(worker), legacyName: worker.name },
      });
      console.log(`  ${worker.id}  ${workerIdentity(worker)}  (legacy handle ${worker.name})`);
      console.log('  It is a member of no project and holds no credential yet.');
      break;
    }
    /*
     * Starting the sprint's discovery research by hand.
     *
     * §26 already lists "starting a packet by hand" as an `npm run admin`
     * operation, and it was the one item on that list with no command behind
     * it: `startPacket` had exactly two callers, Russell's mission launcher and
     * a Step 10 command hardcoded to one project and one Michigan licensing
     * question. So the operation the architecture says belongs on a terminal
     * could not be performed from one.
     *
     * **It authorizes nothing that was not already authorized.** The envelope is
     * named, never supplied — `RUSSELL_CASH_DISCOVERY_V1` lives in code, was
     * reviewed, and `startPacket` refuses an id nothing defines rather than
     * treating "no rules matched" as "everything is allowed". That is §16's
     * whole property: nobody supplies the limits their own plan is judged
     * against. The envelope permits published sources only, across any market,
     * with no spending, no paid API, no contact with any person or
     * organisation, no advertising and no publishing. Acting on what is found
     * is a commercial grant a person makes, and this cannot make one.
     *
     * **It invents no questions.** The assignments are `SEARCH_BUCKETS`, the
     * same reviewed in-code table the sprint's own discovery opens, so a
     * terminal start and an activated sprint ask the identical things. A
     * command that composed its own research questions would be the second
     * orchestration system this repository keeps refusing to grow.
     *
     * **It is not activation and does not pretend to be.** A cash sprint's
     * `ACTIVE` row, and the commercial authority beside it, are the two
     * decisions §30 reserves to a person, and neither is reachable from here.
     * What this does is start the research those decisions would have started,
     * under limits a person already set, so the archive is being filled while
     * the two decisions are outstanding. Activating later reuses this layer
     * rather than creating a second, because it is named from the same
     * constant.
     */
    case 'research goal': {
      const sub = rest[0] ?? fail('Say what to do with a research goal: create, show or list.');
      /*
       * The methods goal: the ten building-block questions the owner chose, so
       * every later question Brain asks is asked better. A preset rather than
       * flags because the dispatch door carries two arguments and no flags; the
       * text is reviewed here like any other code. Its accepted findings reach
       * every research worker's guidance as method rules (`methodRules.ts`),
       * which is why it must be opened in the Brain architecture project.
       */
      /*
       * A study typed rather than shipped: `text` takes the whole assignment
       * as base64 (`--text-b64`), its first line the goal's name, so a new
       * study needs no code change and no deploy. The planning rules every
       * architecture goal carries are appended, and a goal of the same name
       * still running is replaced.
       */
      let preset: GoalPreset | undefined = GOAL_PRESETS[sub];
      if (sub === 'text') {
        const encoded = flag('text-b64') ?? fail('Pass --text-b64: the assignment, base64, its first line the name.');
        const decoded = Buffer.from(encoded, 'base64').toString('utf8').trim();
        const [first, ...restLines] = decoded.split('\n');
        const name = (first ?? '').trim().slice(0, 120);
        const body = restLines.join('\n').trim();
        if (name.length < 4) fail('The first line of the text is the name, and it is missing.');
        if (body.length < 200) fail('Give the assignment at least a paragraph after the name line.');
        preset = {
          prefix: name,
          name,
          assignment: [body, 'HOW TO PLAN THIS:', GENERAL_PLAN_RULES].join('\n'),
          maxPackets: 5,
          maxFragments: 30,
          days: 2,
        };
      }
      if (preset) {
        const actor = await administrator();
        const project = await projectFrom(rest[1] ?? fail('Name the Brain architecture project.'));
        if (project.slug !== ARCHITECTURE_SLUG) {
          fail(`The ${sub} goal belongs in the Brain architecture project (${ARCHITECTURE_SLUG}), or its findings reach no worker.`);
        }
        const layer = (await listLayers(project.id)).find((one) => one.name === ARCHITECTURE_LAYER)
          ?? fail(`No layer "${ARCHITECTURE_LAYER}" in this project.`);
        // An earlier methods goal still running is replaced, not run beside this
        // one: its accepted claims stay (they are rows), only its new work stops.
        const live = await getDb().all<{ id: string }>(
          `SELECT id FROM russell_goals
            WHERE project_id = ? AND purpose = 'RESEARCH_GOAL' AND state IN ('ACTIVE','PAUSED')
              AND name LIKE ?`,
          [project.id, `${preset.prefix}%`],
        );
        for (const old of live) {
          if (await revokeGoal({ goalId: old.id, actorUserId: actor.id, reason: `Replaced by a newer ${sub} goal.` })) {
            console.log(`  replaced ${old.id}`);
          }
        }
        let goalId: string;
        try {
          goalId = (
            await createResearchGoal({
              projectId: project.id,
              ownerUserId: actor.id,
              createdByUserId: actor.id,
              name: preset.name,
              maxPackets: preset.maxPackets,
              maxFragments: preset.maxFragments,
              deadline: new Date(Date.now() + preset.days * 86_400_000).toISOString(),
              researchAssignment: preset.assignment,
              researchLayerId: layer.id,
            })
          ).id;
        } catch (error) {
          fail(error instanceof Error ? error.message : `The ${sub} goal could not be opened.`);
        }
        await recordIdentityEvent({
          actorType: 'HUMAN',
          actorId: actor.id,
          action: 'OPEN_RESEARCH_GOAL',
          targetType: 'PROJECT',
          targetId: project.id,
          projectId: project.id,
          result: 'SUCCESS',
          metadata: { goalId, preset: sub },
        });
        const status = await goalBudgetStatus(goalId);
        if (status) await printGoalBudget(status);
        break;
      }
      if (sub === 'create') {
        const actor = await administrator();
        const project = await projectFrom(rest[1] ?? fail('Name a project.'));
        const name = flag('name') ?? fail('Pass --name.');
        const maxPackets = Number(flag('max-packets') ?? fail('Pass --max-packets N.'));
        const maxFragments = Number(flag('max-fragments') ?? fail('Pass --max-fragments N.'));
        // The ledger needs a real deadline and the route requires one, so the terminal does too:
        // a ceiling nobody chose is not one the person set.
        const deadline = flag('deadline') ?? fail('Pass --deadline ISO: a research goal needs a date it ends.');
        // With an assignment and a layer, Brain continues the goal by itself on
        // the tick; without them a person starts each packet with research start.
        const assignment = flag('assignment') ?? null;
        const layerRef = flag('layer');
        const layer = layerRef
          ? (await listLayers(project.id)).find((one) => one.id === layerRef || one.name === layerRef) ??
            fail(`No layer "${layerRef}" in this project.`)
          : null;
        let goalId: string;
        try {
          goalId = (
            await createResearchGoal({
              projectId: project.id,
              ownerUserId: actor.id,
              createdByUserId: actor.id,
              name,
              maxPackets,
              maxFragments,
              deadline,
              researchAssignment: assignment,
              researchLayerId: layer?.id ?? null,
            })
          ).id;
        } catch (error) {
          fail(error instanceof Error ? error.message : 'The research goal could not be opened.');
        }
        await recordIdentityEvent({
          actorType: 'HUMAN',
          actorId: actor.id,
          action: 'OPEN_RESEARCH_GOAL',
          targetType: 'PROJECT',
          targetId: project.id,
          projectId: project.id,
          result: 'SUCCESS',
          metadata: { goalId, maxPackets: String(maxPackets), maxFragments: String(maxFragments) },
        });
        const status = await goalBudgetStatus(goalId);
        if (status) await printGoalBudget(status);
        break;
      }
      if (sub === 'show') {
        const status = await goalBudgetStatus(rest[1] ?? fail('Name a research goal id.'));
        if (!status) fail('No research goal with that id.');
        await printGoalBudget(status);
        break;
      }
      if (sub === 'list') {
        const project = await projectFrom(rest[1] ?? fail('Name a project.'));
        const ids = await getDb().all<{ id: string }>(
          `SELECT id FROM russell_goals WHERE project_id = ? AND purpose = 'RESEARCH_GOAL'
            ORDER BY created_at DESC, rowid DESC`,
          [project.id],
        );
        if (ids.length === 0) console.log('  This project holds no research goals.');
        for (const row of ids) {
          const status = await goalBudgetStatus(row.id);
          if (status) await printGoalBudget(status);
        }
        break;
      }
      fail(`"${sub}" is not a research goal command: create, show or list.`);
    }
    /*
     * The research backlog, classified (`server/services/research/backlog.ts`):
     * every queued idea by purpose, goal, priority and whether the rows prove it
     * obsolete, with how ideas of each kind actually turned out. Reads only.
     */
    /*
     * The opportunity glass ball's commercial inventory (research-system release 06, the production assessment): read-only
     * aggregate SELECTs over the existing rows, one JSON line per section (INVENTORY <section> <json>). Writes nothing.
     */
    case 'research inventory': {
      const { researchInventory } = await import('../server/services/research/inventory.ts');
      const started = Date.now();
      const inv = await researchInventory();
      for (const [k, v] of Object.entries(inv)) {
        if (k === 'strongest' || k === 'histories') for (const one of v as unknown[]) console.log(`INVENTORY ${k} ${JSON.stringify(one)}`);
        else console.log(`INVENTORY ${k} ${JSON.stringify(v)}`);
      }
      console.log(`  read in ${Date.now() - started} ms`);
      break;
    }
    case 'research backlog': {
      const { readResearchBacklog } = await import('../server/services/research/backlog.ts');
      const r = await readResearchBacklog();
      console.log(`  ${r.total} queued idea(s): ${r.launchable} launchable, ${r.obsolete} obsolete by the rows, ${r.held} held (goal paused or deadline passed).`);
      console.log('');
      for (const c of r.categories) {
        const f = c.finished7d;
        console.log(`  ${c.category.padEnd(22)} ${String(c.count).padStart(5)} queued  ${String(c.obsolete).padStart(4)} obsolete  tier ${c.tier}  7d: ${f.done} done (${f.useful} with a decision impact, ${f.unmeasured} unmeasured) ${f.failed} failed ${f.cancelled} cancelled`);
        console.log(`    ${c.purpose}. ${c.contribution}`);
        console.log(`    priority: ${Object.entries(c.byPriority).map(([k, v]) => `${k} ${v}`).join(', ')}`);
      }
      console.log('');
      for (const g of r.goals) console.log(`  goal ${String(g.goalId ?? '—').padEnd(24)} ${g.state.padEnd(12)} ${String(g.count).padStart(5)} queued, ${g.obsolete} obsolete, ${g.held} held  ${g.title.slice(0, 90)}`);
      console.log('');
      for (const o of r.obsoleteReasons) console.log(`  ${o.reason.padEnd(22)} ${String(o.count).padStart(5)}  ${o.retirable ? 'retirable' : 'kept     '}  ${o.text}`);
      console.log('');
      for (const sample of r.samples) console.log(`  e.g. ${sample.category.padEnd(22)} ${sample.obsolete ? `[${sample.obsolete}] ` : ''}${sample.title}`);
      for (const limit of r.limits) console.log(`  limit: ${limit}`);
      break;
    }
    /*
     * The research funnel (research-system §6): every live targeted goal with its last RESEARCH_FUNNEL_PASS and
     * whether one is due — what the tick's throttled pass chooses from. With a goal (`--subject wst_…`) and an
     * administrator, runs that goal's pass now — the same `runResearchFunnel` the tick runs — and prints what it
     * screened, advanced, deferred, rejected, audited and reopened.
     */
    /*
     * The research glass ball read on production (research-system release 02): the same `researchReport` the
     * brain_research_report tool serves, printed as the lines a log can prove — the toolkit's reads and source
     * changes, the eleven-link planning handoff, the stopped links, an honest hold, and the governing intent. Reads only.
     */
    /*
     * The research glass ball's instruction enforcement, exercised on production through its real operating paths
     * (research-system release 03 §5): the funnel's dispatch transition, its handoff, evidence acceptance and the
     * report's claim judgment. Every probe is safe and reversible: a held pass dispatches nothing (only a held record is
     * appended), a faithful pass is the ordinary pass the funnel tick runs anyway, and acceptance is judged without
     * deciding any claim. Prints one PROBE line per demonstration; ADMIN: OK only when every probe held.
     */
    case 'research enforce': {
      const goal = rest[0];
      if (!goal) fail('research enforce needs --subject wst_…');
      await administrator();
      const ro = await import('../server/services/research/researchOperation.ts');
      const gate = await import('../server/services/intent/gate.ts');
      const sub = await import('../server/services/research/submission.ts');
      const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
      const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
      const { judgeClaim } = await import('../server/domain/instructionFidelity.ts');
      const started = new Date().toISOString();
      const g = await gate.governing(gate.RESEARCH_INTENT);
      if (!g) fail(`${gate.RESEARCH_INTENT} is not stored on this database: the research objective is not registered`);
      console.log(`  governing ${g!.intentId} v${g!.version} ${g!.digest}`);
      console.log(`  source    ${g!.sourceLocator}`);
      const results: Array<[string, boolean, string]> = [];
      const probe = (name: string, ok: boolean, detail: string) => (results.push([name, ok, detail]), console.log(`  PROBE ${name} ${ok ? 'PASS' : 'FAIL'} ${detail}`));
      const passes = async () => (await workstreamEventsOfKind(goal!, ro.FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 200)).length;
      // 1. Faithful authorized work proceeds (and, the first time after release 03, resumes under the corrected objective).
      const first = await ro.runResearchFunnel(goal!);
      probe('faithful-work-proceeds', first.recorded && (first.intent as { intentId?: string } | undefined)?.intentId === gate.RESEARCH_INTENT, `recorded=${first.recorded} reason="${first.reason}" intent=${JSON.stringify(first.intent)} handed=${first.handedOver?.length ?? 0} withheld=${first.withheld?.length ?? 0}`);
      const corrections = await workstreamEventsOfKind(goal!, ro.FUNNEL_CORRECTED_EVENT, '1970-01-01T00:00:00.000Z', 5);
      probe('changed-instructions-reach-work', corrections.length > 0, `${corrections.length} correction(s); latest: ${corrections[0]?.summary ?? 'none'}`);
      // 2. Unfaithful work is blocked: a pass whose stated end is an intermediate milestone, and the refusal binds downstream.
      const before = await passes();
      const drift = await ro.runResearchFunnel(goal!, new Date(), { purpose: 'Clear the research queue and get the benchmark score up.' });
      const after = await passes();
      probe('unfaithful-work-blocked', !drift.recorded && drift.held?.code === 'OPTIMIZES_MILESTONE', `recorded=${drift.recorded} reason="${drift.reason.slice(0, 220)}"`);
      const [heldEvt] = await workstreamEventsOfKind(goal!, ro.FUNNEL_HELD_EVENT, '1970-01-01T00:00:00.000Z', 1);
      probe('refusal-binds-downstream', after === before && Boolean(heldEvt), `passes before=${before} after=${after}; held record ${heldEvt?.createdAt ?? 'missing'}`);
      // 3. Missing and stale instructions hold the transition.
      const missing = await ro.runResearchFunnel(goal!, new Date(), { intentId: 'INT-ABSENT-PROBE' });
      probe('missing-objective-holds', !missing.recorded && missing.held?.code === 'NO_GOVERNING_INTENT', missing.reason.slice(0, 200));
      const staleHeader = { intentId: g!.intentId, version: 0, digest: '0'.repeat(64) };
      const stale = await ro.runResearchFunnel(goal!, new Date(), { carries: staleHeader });
      probe('stale-objective-holds-dispatch', !stale.recorded && ['STALE_INTENT', 'WRONG_DIGEST'].includes(stale.held?.code ?? ''), stale.reason.slice(0, 200));
      const projectId = (await getDb().get<{ target_project_id: string | null }>('SELECT target_project_id FROM workstreams WHERE id = ?', [goal!]))?.target_project_id ?? null;
      const acc = await sub.acceptanceTransition({ id: `probe:${started}`, projectId: projectId ?? '' }, 'RESEARCH', { stamp: staleHeader });
      probe('stale-objective-holds-acceptance', !acc.allowed && ['STALE_INTENT', 'WRONG_DIGEST'].includes(acc.code ?? ''), `${acc.code}: ${(acc.reason ?? '').slice(0, 160)}`);
      const accOk = await sub.acceptanceTransition({ id: `probe-current:${started}`, projectId: projectId ?? '' }, 'RESEARCH', { stamp: { intentId: g!.intentId, version: g!.version, digest: g!.digest } });
      probe('current-objective-accepts', accOk.allowed, `allowed=${accOk.allowed}`);
      // The real caller: a real, already-accepted fragment goes through `gateFragment` (what brain_submit_verification
      // and the orchestrator call) as if it carried a superseded stamp. It must throw before deciding anything, and the
      // fragment's row must be unchanged. Nothing is written to the fragment or its stamps.
      const frag = await getDb().get<{ id: string; status: string; updated_at: string }>(`SELECT id, status, updated_at FROM research_fragments WHERE project_id = ? AND status = 'ACCEPTED' ORDER BY updated_at DESC LIMIT 1`, [projectId ?? '']);
      if (frag) {
        const { getFragment } = await import('../server/repos/research.ts');
        let threw: unknown = null;
        try {
          await sub.gateFragment({ fragment: (await getFragment(frag.id))!, verifications: [], sufficiency: 'INSUFFICIENT', missingLanes: [], unresolvedGaps: [], stampForProbe: staleHeader });
        } catch (error) {
          threw = error;
        }
        const after = await getDb().get<{ status: string; updated_at: string }>('SELECT status, updated_at FROM research_fragments WHERE id = ?', [frag.id]);
        probe('real-caller-holds-stale-acceptance', threw instanceof sub.AcceptanceHeldError && after?.status === frag.status && after?.updated_at === frag.updated_at, `fragment ${frag.id}: ${threw instanceof Error ? threw.message.slice(0, 200) : 'did not throw'}; row unchanged=${after?.updated_at === frag.updated_at}`);
      } else probe('real-caller-holds-stale-acceptance', false, 'no accepted fragment in this goal’s project to probe with');
      // 4. An example cannot satisfy a system-completion claim (the report's own claim, and unfamiliar variations).
      const rep = (await ro.researchReport(goal!)) as { intent?: { reportClaims?: { systemWorks?: { verdict: string; refusedBecause: string[] } }; supersededPasses?: number; passesUnderGoverningObjective?: number } };
      const sys = rep.intent?.reportClaims?.systemWorks;
      probe('example-cannot-claim-system', sys?.verdict === 'REFUSE' && (sys.refusedBecause ?? []).some((r) => r.startsWith('EXAMPLE_AS_SYSTEM')), `report verdict=${sys?.verdict} because=${(sys?.refusedBecause ?? []).join(' | ').slice(0, 260)}`);
      const sameTwice = judgeClaim({ kind: 'COMPLETION', subject: 'RESEARCH_OUTCOME', intent: { intentId: g!.intentId, version: g!.version, digest: g!.digest }, evidence: [{ kind: 'OUTCOME_OBSERVED', ref: 'one opening qualified' }], producer: 'probe', scope: { system: true, examples: ['cop_one', 'cop_one'] } }, g!);
      const two = judgeClaim({ kind: 'COMPLETION', subject: 'RESEARCH_OUTCOME', intent: { intentId: g!.intentId, version: g!.version, digest: g!.digest }, evidence: [{ kind: 'OUTCOME_OBSERVED', ref: 'qualified openings on two unlike goals' }], producer: 'probe', scope: { system: true, examples: ['wst_a', 'wst_b'] } }, g!);
      const activity = judgeClaim({ kind: 'PROGRESS', subject: 'RESEARCH_OUTCOME', intent: { intentId: g!.intentId, version: g!.version, digest: g!.digest }, evidence: [{ kind: 'ACTIVITY_COUNT', ref: '400 fragments done' }], producer: 'probe' }, g!);
      probe('unfamiliar-variations', sameTwice.verdict === 'REFUSE' && two.verdict === 'PASS' && activity.verdict === 'REFUSE', `one example repeated=${sameTwice.verdict}; two unlike objectives=${two.verdict}; activity as progress=${activity.verdict} (${activity.violations[0]?.code ?? '-'})`);
      // 5. Corrected work proceeds after the earlier rejections, and restart/resume preserves the objective.
      const again = await ro.runResearchFunnel(goal!);
      probe('corrected-work-proceeds', again.recorded, `recorded=${again.recorded} reason="${again.reason}"`);
      const stamped = (await workstreamEventsOfKind(goal!, ro.FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 10)).map((e) => (e.detail as { intent?: { digest?: string } }).intent?.digest ?? null);
      const current = stamped.filter((d) => d === g!.digest).length;
      probe('objective-preserved-across-processes', current >= 2, `${current} of the last ${stamped.length} passes carry ${g!.digest.slice(0, 12)} (written by this process and by the server's own tick); superseded passes kept=${rep.intent?.supersededPasses ?? '?'}`);
      // 6. The failure system detected and recorded every hold.
      // A PREVENTED hold did its job; a DETECTED divergence (the milestone drift) is also investigated and routed by
      // the failure memory's own `reportFailure` to the owner of the defective interpretation.
      const events = await listFailureEvents({ sinceIso: started, goalId: goal!, mechanismIds: ['M-INSTRUCTION-DRIFT'], limit: 200 });
      const prevented = events.filter((e) => e.kind === 'PREVENTED').length;
      const detected = events.filter((e) => e.kind === 'DETECTED').length;
      probe('failure-memory-detects-and-routes', prevented >= 2 && detected >= 1, `${prevented} PREVENTED and ${detected} DETECTED (investigated and routed) M-INSTRUCTION-DRIFT event(s) on ${goal} since ${started}`);
      const failed = results.filter((r) => !r[1]);
      if (failed.length) fail(`${failed.length} probe(s) failed: ${failed.map((r) => r[0]).join(', ')}`);
      break;
    }
    /*
     * The planning glass ball's instruction enforcement on production (research-system release 05): its governing
     * objective resolved from the registry; a stale binding and a business example standing in for the system held;
     * a deployment reported as the owner's outcome refused; an invented numerical floor refused at its source; the
     * goal's acceptance floor read only from its own words; a compliant transition allowed; the conflicts routed to the
     * failure memory; and the goal's ordinary continuation run, after which every open planning item and handoff
     * decision carries the current binding. Safe and reversible: holds append records only, refused claims change
     * nothing, and the continuation is the pass the goal tick runs anyway.
     */
    case 'planning enforce': {
      const goal = rest[0];
      if (!goal) fail('planning enforce needs --subject wst_…');
      await administrator();
      const svc = await import('../server/services/planning/sessionPlanning.ts');
      const gate = await import('../server/services/intent/gate.ts');
      const { headerOf } = await import('../server/domain/instructionFidelity.ts');
      const { listFailureEvents } = await import('../server/repos/failureMemory.ts');
      const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
      const started = new Date().toISOString();
      const g = await gate.governing(gate.PLANNING_SYSTEM_INTENT);
      if (!g) fail(`${gate.PLANNING_SYSTEM_INTENT} is not stored on this database: the planning objective is not registered`);
      const readiness = await gate.governing(gate.PLANNER_INTENT).catch(() => null);
      console.log(`  governing ${g!.intentId} v${g!.version} ${g!.digest}`);
      console.log(`  source    ${g!.sourceLocator}`);
      if (readiness) console.log(`  readiness standard ${readiness.intentId} v${readiness.version} ${readiness.digest.slice(0, 12)}`);
      const results: Array<[string, boolean, string]> = [];
      const probe = (name: string, ok: boolean, detail: string) => (results.push([name, ok, detail]), console.log(`  PROBE ${name} ${ok ? 'PASS' : 'FAIL'} ${detail}`));
      // A probe with nothing on production to examine says so; it is not counted as passed or failed.
      const notShown = (name: string, detail: string) => console.log(`  PROBE ${name} NOT_SHOWN ${detail}`);
      const current = headerOf(g!);
      const ctx = { cycle: 'PLANNING' as const, entryPoint: 'COMPLETION' as const, operation: 'planning_enforce_probe', goalId: goal! };
      // 1. Resolved: the goal's own acceptance floor comes from its own words, never another goal's (no imported 90%).
      const { requiredProbabilityFor } = await import('../server/services/goals/plan.ts');
      const words = String((await (await import('../server/repos/register.ts')).getWorkstream(goal!))?.intent ?? '');
      const floorRead = await requiredProbabilityFor(goal!, (await svc.planningState(goal!)).contract).then((v) => ({ v, error: null as string | null })).catch((e: unknown) => ({ v: null, error: String((e as Error)?.message ?? e).slice(0, 160) }));
      const stated = /\b\d{1,3}(?:\.\d+)?\s?%\s*(?:probability|likelihood|chance|confiden)|(?:probability|likelihood|chance|confiden\w*)\s+(?:of\s+)?(?:at least\s+)?\d{1,3}(?:\.\d+)?\s?%/i.test(words);
      probe('floor-from-own-words', !floorRead.error && (floorRead.v === null ? !stated : stated), floorRead.error ? `the floor could not be read: ${floorRead.error}` : `required=${floorRead.v ?? 'none'}; the goal's own words state a probability requirement=${stated}`);
      // 2. Conflicting operations stopped.
      const stale = await svc.refereeHold(goal!, 'probe_stale_binding', 'EXECUTION', { kind: 'TASK', ref: `probe:${goal}:stale:${started}`, carries: { ...current, version: Math.max(0, current.version - 1), digest: 'superseded-probe' } });
      probe('stale-binding-held', !!stale && /STALE_INTENT|WRONG_DIGEST/.test(stale), String(stale).slice(0, 220));
      const example = await gate.intentGate(ctx, { kind: 'PLANNER_READINESS', subject: 'PLANNER_READINESS', evidence: [{ kind: 'SINGLE_GOAL_PLAN', ref: `the plan of ${goal}` }], producer: 'planning enforce' }, gate.PLANNING_SYSTEM_INTENT);
      probe('example-cannot-replace-objective', example.verdict === 'REFUSE' && example.violations.some((v) => v.code === 'EXAMPLE_AS_SYSTEM'), `verdict=${example.verdict} ${example.violations.map((v) => v.code).join(',')}`);
      const component = await gate.intentGate(ctx, { kind: 'PLANNER_READINESS', subject: 'PLANNER_READINESS', evidence: [{ kind: 'DEPLOYMENT', ref: 'a healthy deployment' }], producer: 'planning enforce' }, gate.PLANNING_SYSTEM_INTENT);
      probe('component-success-not-completion', component.verdict === 'REFUSE' && component.violations.some((v) => v.code === 'DEPLOYMENT_AS_OUTCOME'), `verdict=${component.verdict} ${component.violations.map((v) => v.code).join(',')}`);
      // Judged by the pure validator: nothing is stored, so even a regressed validator cannot leave a 90% rule on production.
      const { validateRequirement } = await import('../server/domain/instructionFidelity.ts');
      const fd = validateRequirement({ requirementId: 'PROBE-FLOOR', intentId: g!.intentId, intentVersion: g!.version, classification: 'DERIVED', statement: 'Every plan must reach a 90% probability of its target before it is accepted.', quotation: 'Brain must reliably produce structurally sound, executable and defensible plans', derivation: 'a probability floor read into a sentence that states none', acceptanceEvidence: 'forecast probability', forbiddenSubstitutes: [], affectedComponents: ['admin planning enforce'], criterion: { subject: 'PLANNER_READINESS', kind: 'THRESHOLD', metric: 'probability', value: 0.9 }, proposedBy: { kind: 'MODEL', id: 'planning-enforce-probe' } } as never, (await gate.storedIntents()).intents, { goalId: goal! });
      probe('invented-floor-refused', fd.validity === 'REFUSED' && !fd.governs, `validity=${fd.validity} ${fd.violations.map((v) => v.code).join(',')}`);
      // 3. Compliant work proceeds.
      const faithful = await svc.refereeHold(goal!, 'probe_faithful', 'EXECUTION', { kind: 'TASK', ref: `probe:${goal}:faithful:${started}`, carries: current, optimizes: 'PLAN_CONSTRUCTION' });
      probe('compliant-transition-proceeds', faithful === null, faithful ?? 'allowed');
      // 4. The goal's ordinary continuation (the goal tick's own pass), then the binding its work carries.
      const ran = await svc.continuePlanning(goal!).then(() => 'ran').catch((e: unknown) => `failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
      const { getDb } = await import('../server/db/database.ts');
      const open = await getDb().all<{ id: string; work_type: string; payload: string | null }>(
        `SELECT id, work_type, payload FROM work_items WHERE state IN ('QUEUED', 'LEASED') AND work_type LIKE 'PLAN_%' AND payload LIKE ?`, [`%${goal}%`]);
      const carried = open.map((r) => ({ id: r.id, type: r.work_type, digest: ((JSON.parse(r.payload || '{}') as { ownerIntent?: { digest?: string } | null }).ownerIntent?.digest) ?? null }));
      const staleItems = carried.filter((c) => c.digest && c.digest !== g!.digest);
      const unboundItems = carried.filter((c) => !c.digest);
      for (const u of [...unboundItems, ...staleItems]) console.log(`    ${u.digest ? 'stale' : 'unbound'} ${u.type} ${u.id}`);
      if (ran === 'ran' && carried.length === 0) notShown('open-work-carries-current-binding', 'continuation ran; no open planning item to examine');
      else probe('open-work-carries-current-binding', ran === 'ran' && staleItems.length === 0 && unboundItems.length === 0, `continuation ${ran}; ${carried.length} open planning item(s): ${carried.filter((c) => c.digest === g!.digest).length} current, ${staleItems.length} stale, ${carried.filter((c) => !c.digest).length} unbound`);
      const decisions = (await workstreamEventsOfKind(goal!, svc.PLANNING_EVENTS.handoff, started, 200)).map((e) => (e.detail as { intent?: { digest?: string } }).intent?.digest ?? null);
      const latestRev = (await svc.revisions(goal!)).at(-1);
      const revStamp = latestRev ? await svc.revisionIntentStamp(goal!, latestRev.revisionId) : null;
      if (decisions.length === 0) notShown('handoff-decisions-bound', `no handoff decision recorded by this pass; latest revision ${latestRev?.revisionId ?? 'none'} stamp ${revStamp ? `${revStamp.intentId} v${revStamp.version}${revStamp.digest === g!.digest ? ' (current)' : ' (superseded)'}` : 'none'}`);
      else probe('handoff-decisions-bound', decisions.every((d) => d === g!.digest), `${decisions.length} handoff decision(s) recorded by this pass, all bound to ${g!.digest.slice(0, 12)}=${decisions.every((d) => d === g!.digest)}; latest revision ${latestRev?.revisionId ?? 'none'} stamp ${revStamp ? `${revStamp.intentId} v${revStamp.version}${revStamp.digest === g!.digest ? ' (current)' : ' (superseded: its review and publication are held)'}` : 'none'}`);
      // 5. The conflicts reached the failure memory.
      const fm = await listFailureEvents({ sinceIso: started, goalId: goal!, mechanismIds: ['M-INSTRUCTION-DRIFT'], limit: 200 });
      const prevented = fm.filter((e) => e.kind === 'PREVENTED').length;
      const detected = fm.filter((e) => e.kind === 'DETECTED').length;
      probe('failure-memory-routes', prevented + detected >= 2, `${prevented} PREVENTED and ${detected} DETECTED M-INSTRUCTION-DRIFT event(s) on ${goal} since ${started}`);
      const failed = results.filter((r) => !r[1]);
      if (failed.length) fail(`${failed.length} probe(s) failed: ${failed.map((r) => r[0]).join(', ')}`);
      break;
    }
    case 'research report': {
      const goal = rest[0];
      if (!goal) fail('research report needs --subject wst_…');
      const { researchReport } = await import('../server/services/research/researchOperation.ts');
      const started = Date.now();
      const r = (await researchReport(goal!)) as Record<string, any>;
      const t = r['toolkit'];
      console.log(`  research report ${goal} read in ${((Date.now() - started) / 1000).toFixed(1)} s`);
      console.log(`  funnel passes ${r['funnel']?.passes} latest ${r['funnel']?.latest?.at ?? 'none'} shape ${JSON.stringify(r['funnel']?.latest?.shape ?? null)}`);
      console.log(`  toolkit reads network=${t.reads.network.value} saved=${t.reads.saved.value} unreadable=${t.reads.unreadable.value} batchedCalls=${t.reads.batchedCalls.value} charsRead=${t.reads.charsRead.value} charsReturned=${t.reads.charsReturned.value} figureContradictions=${t.reads.figureContradictions.value}`);
      console.log(`  toolkit claims accepted=${t.claims.accepted.value} rejected=${t.claims.rejected.value} contradicted=${t.claims.contradicted.value} staleFromSourceChange=${t.claims.staleFromSourceChange.value}`);
      for (const c of t.sourceChanges.slice(0, 10)) console.log(`  source changed ${c.at} ${c.urlKey} retained=${c.retained} invalidated=${c.invalidated} unjudged=${c.unjudged} reopened=${c.reopened.length}`);
      console.log(`  questions open=${t.questions.open} undirected=${t.questions.undirected}`);
      for (const q of t.questions.list.slice(0, 5)) console.log(`  question ${q.opportunityId} link=${q.link} decision="${q.decision}" expectedValue=${q.expectedValue} why="${q.whyEvidenceInsufficient}"`);
      for (const s of t.stoppedByLink) console.log(`  stopped by link ${s.link}: ${s.count}`);
      console.log(`  decision ready ${t.decisionReady.ready.value} per day ${t.decisionReady.perDayLast7.value ?? 'UNKNOWN'} forecast days ${t.decisionReady.forecastDaysForAdvancing.value ?? 'UNKNOWN'}`);
      for (const h of r['planningHandoff'] ?? []) console.log(`  handoff ${h.opportunityId} established=${h.established}/11 unknown=${JSON.stringify(h.unknown)} ${h.links.map((l: any) => `${l.link}:${l.status}`).join(', ')}`);
      for (const s of (r['blockers']?.stoppedOpportunities ?? []).filter((o: any) => /HOLD/.test(o.stoppedBy)).slice(0, 3)) console.log(`  held ${s.opportunityId} ${String(s.stoppedBy).slice(0, 160)}`);
      const g = r['consumed']?.gpu;
      if (g) console.log(`  gpu ${g.status} usdPerHour=${g.usdPerHour?.value ?? '—'} todayUsd=${g.calendarDayUtcUsd?.value ?? '—'} rolling24hUsd=${g.rolling24hUsd?.value ?? '—'} costPerQualifiedOpportunity=${r['efficiency']?.costPerQualifiedOpportunity?.value ?? '—'}`);
      console.log(`  bottleneck ${r['bottleneck']?.stage} — ${r['bottleneck']?.why}`);
      const i = r['intent']?.governing;
      if (i) console.log(`  governing intent ${i.intentId} v${i.version} ${i.digest}`);
      break;
    }
    case 'research funnel': {
      const { FUNNEL_EVENT, FUNNEL_EVERY_MS, runResearchFunnel } = await import('../server/services/research/researchOperation.ts');
      const { workstreamEventsOfKind } = await import('../server/repos/register.ts');
      const goals = await getDb().all<{ id: string; title: string }>(
        `SELECT id, title FROM workstreams WHERE target_project_id IS NOT NULL AND archived_at IS NULL AND cancelled_at IS NULL AND paused_at IS NULL ORDER BY id`,
      );
      const now = Date.now();
      console.log(`  ${goals.length} live targeted goal(s):`);
      for (const g of goals) {
        const last = (await workstreamEventsOfKind(g.id, FUNNEL_EVENT, '1970-01-01T00:00:00.000Z', 1))[0];
        const due = !last || now - Date.parse(last.createdAt) >= FUNNEL_EVERY_MS;
        console.log(`  ${g.id}  last ${last?.createdAt ?? 'never'}  ${due ? 'DUE' : 'not due'}  ${g.title.slice(0, 80)}`);
      }
      const goal = rest[0] ?? null;
      if (goal) {
        await administrator();
        const started = Date.now();
        const r = await runResearchFunnel(goal);
        console.log(`  pass ${goal}: ${r.recorded ? 'RECORDED' : 'NOT RECORDED'} (${r.reason}) in ${((Date.now() - started) / 1000).toFixed(1)} s`);
        if (r.shape) console.log(`  shape ${JSON.stringify(r.shape)}  reopened ${JSON.stringify(r.reopened ?? [])}  audited ${JSON.stringify(r.audited ?? [])}`);
      }
      break;
    }
    /*
     * Retire the queued ideas the rows prove obsolete: QUEUED → REJECTED, rows
     * kept, one RESEARCH_BACKLOG_RETIRED event per project naming each idea and
     * why. The tick does the same every 30 minutes; this is the deliberate run.
     */
    case 'research retire': {
      const actor = await administrator();
      const { retireObsoleteIdeas } = await import('../server/services/research/backlog.ts');
      const out = await retireObsoleteIdeas({ dryRun: false, actor: `person:${actor.id}` });
      console.log(`  ${out.considered} queued idea(s) read; ${out.retired.length} retired.`);
      for (const [reason, count] of Object.entries(out.byReason)) console.log(`  ${reason.padEnd(22)} ${count}`);
      break;
    }
    /*
     * A short-lived session for verifying the Command Center as the owner sees
     * it: a SYSTEM account that is a Brain administrator with no memberships —
     * exactly the owner's shape — signed in for 45 minutes. The session secret
     * is printed only sealed to the requester's RSA key (as `factory invite
     * --seal-to` does), never in plaintext. `command verify-end` disables the
     * account and revokes its sessions; the account is never deleted (§5).
     */
    case 'command verify-session': {
      const actor = await administrator();
      const sealTo = flag('seal-to') ?? fail('A verification session is printed only sealed: pass --seal-to.');
      const { randomBytes, publicEncrypt, createPublicKey, constants } = await import('node:crypto');
      const { createSession, createUser, getUserByEmail, setUserDisabled, setBrainAdmin, setUserPassword } = await import('../server/repos/identity.ts');
      const { generateSessionToken } = await import('../server/services/identity/secrets.ts');
      const email = 'command-center-verification@brain.invalid';
      const password = randomBytes(24).toString('base64url');
      let user = await getUserByEmail(email);
      if (!user) {
        user = await createUser({ email, displayName: 'Command Center verification', password, kind: 'SYSTEM', isBrainAdmin: true, createdByType: 'HUMAN', createdById: actor.id });
      } else {
        await setUserPassword(user.id, password);
        await setUserDisabled(user.id, false);
        await setBrainAdmin(user.id, true);
      }
      const token = generateSessionToken();
      const session = await createSession({ userId: user.id, secret: token.secret, ttlMs: 45 * 60_000, userAgent: 'command verify-session', ip: null, passkeyId: null });
      const key = createPublicKey({ key: Buffer.from(sealTo, 'base64'), format: 'der', type: 'spki' });
      const sealed = publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(session.secret, 'utf8'));
      console.log(`  verification account ${user.id} (Brain administrator, no memberships), session until ${session.expiresAt}`);
      console.log(`  SEALED ${sealed.toString('base64')}`);
      break;
    }
    case 'command verify-end': {
      await administrator();
      const { getUserByEmail, setUserDisabled, revokeSessionsForUser } = await import('../server/repos/identity.ts');
      const user = await getUserByEmail('command-center-verification@brain.invalid');
      if (!user) {
        console.log('  no verification account exists.');
        break;
      }
      const revoked = await revokeSessionsForUser(user.id);
      await setUserDisabled(user.id, true);
      console.log(`  verification account ${user.id} disabled; ${revoked} session(s) revoked.`);
      break;
    }
    case 'research start': {
      const actor = await administrator();
      const project = await projectFrom(rest[0] ?? fail('Name a project.'));

      const goalRef = flag('goal');
      if (goalRef) {
        /*
         * One packet under a goal's budget. `startPacket` decides whether
         * GOAL_BUDGET is a mode it will act on; if it refuses, that refusal is
         * printed as it was said and the hold lapses and refunds by itself. The
         * reservation is taken before the packet exists, keyed by the caller's
         * own key, so a retry replays the same charge.
         */
        const packetKey = flag('packet-key') ?? fail('Pass --packet-key: the charge needs a key a retry can repeat.');
        const goal = await getGoal(goalRef);
        if (!goal || goal.projectId !== project.id || goal.purpose !== 'RESEARCH_GOAL') {
          fail('No research goal with that id in this project.');
        }
        const bucket =
          SEARCH_BUCKETS.find((one) => one.id === flag('bucket')) ??
          (flag('bucket') ? fail(`No discovery bucket "${flag('bucket')}".`) : SEARCH_BUCKETS[0]) ??
          fail('This build defines no discovery bucket.');
        const layers = await listLayers(project.id);
        const layer =
          layers.find((one) => one.name === CASH_LAYER_NAME) ??
          (await createLayer({ projectId: project.id, name: CASH_LAYER_NAME, orderIndex: layers.length }));
        const cashEnvelope = getApprovalEnvelope('RUSSELL_CASH_DISCOVERY_V1');
        if (!cashEnvelope?.assignmentTemplate) {
          fail('RUSSELL_CASH_DISCOVERY_V1 defines no assignment template in this build.');
        }
        // startPacket reserves, binds and settles the charge itself, keyed by packetKey.
        try {
          const packet = await startPacket({
            projectId: project.id,
            layerId: layer.id,
            title: bucket.title,
            assignment: cashEnvelope.assignmentTemplate
              .replace('{JURISDICTION}', cashEnvelope.jurisdiction)
              .replace('{QUESTION}', bucket.question),
            approval: {
              mode: 'GOAL_BUDGET',
              goalId: goal.id,
              packetKey,
              budget: {
                maxPackets: goal.maxMissions,
                maxFragments: goal.maxFragments,
                deadline: goal.expiresAt,
                externalSpendCents: 0,
                paidOveragesEnabled: false,
              },
            },
            startedBy: { kind: 'PERSON', id: actor.id },
          });
          console.log(`  started    ${bucket.id}  ${packet.orchestration.id}  under goal ${goal.id}`);
        } catch (error) {
          if (error instanceof Halt) throw error;
          fail(error instanceof Error ? error.message : String(error));
        }
        break;
      }

      const layers = await listLayers(project.id);
      const layer =
        layers.find((one) => one.name === CASH_LAYER_NAME) ??
        (await createLayer({
          projectId: project.id,
          name: CASH_LAYER_NAME,
          orderIndex: layers.length,
        }));
      console.log(`  layer      ${layer.name}  ${layer.id}`);

      /*
       * Idempotent by the packet's own title on this project, so re-running
       * after a crash, a timeout or a lost response starts nothing twice. A
       * flag would be set by a tick that then died; rows cannot be.
       */
      /*
       * One bin shape, built by both paths.
       *
       * A repaired bin and a fresh one must be the same thing or the repair is
       * a second, subtly different kind of work item — the "rule applied by one
       * of two readers" this repository keeps recording. So the construction
       * lives here and both callers go through it.
       */
      /*
       * Read once, from the envelope, before anything is started. An envelope
       * that has lost its template is a refusal rather than a guess: filling a
       * template that is not there would produce an assignment nothing
       * authorizes.
       */
      const cashEnvelope = getApprovalEnvelope('RUSSELL_CASH_DISCOVERY_V1');
      if (!cashEnvelope?.assignmentTemplate) {
        fail('RUSSELL_CASH_DISCOVERY_V1 defines no assignment template in this build.');
      }
      const cashAssignment = cashEnvelope.assignmentTemplate.replace(
        '{JURISDICTION}',
        cashEnvelope.jurisdiction,
      );

      const binFor = async (orchestrationId: string, bucket: (typeof SEARCH_BUCKETS)[number]) =>
        createBin({
          projectId: project.id,
          layerId: layer.id,
          kind: 'RESEARCH_PACKET',
          title: bucket.title,
          objective:
            'Carry this bounded discovery question from an approved plan to gated, sourced ' +
            'claims, and stop. Read published sources only.',
          rationale: `Cash Mode discovery bucket ${bucket.id}, started from a terminal.`,
          manifest: {
            objective: 'Drain this research packet to its own terminal state.',
            why:
              'One bounded question about where money is currently available, answered from ' +
              'published sources. Every control it passes through is the existing one.',
            lineage: {
              projectId: project.id,
              layerId: layer.id,
              goal: bucket.question,
              orchestrationId,
            },
            units: [],
            /*
             * Left to the fragment rather than restated here. The envelope
             * already bounds the source types and `planFitsEnvelope` refuses a
             * fragment that declares none, so a narrower list here would be a
             * second set of limits nobody reviewed.
             */
            acceptableSources: [],
            excludedSources: [],
            evidence: [
              'Each claim carrying its canonical source URL, its publisher and the date it was ' +
                'published or observed, or recorded as unresolved with the search that failed',
            ],
            outputs: ['Gated, sourced claims against this question'],
            authorizedActions: [
              'brain_claim_work and the research tools, for work items belonging to this packet',
            ],
            prohibitedActions: [
              'buying anything, or paying for access to any source',
              'contacting any person or organisation',
              'advertising, publishing or listing anything',
              'any work item outside this orchestration',
              'enabling paid overage',
            ],
            budgetUnits: 1,
            retry: { maxAttempts: 3, backoffSeconds: 60 },
            stoppingConditions: ['The packet reaches its own terminal state'],
          },
          completionContract: 'RESEARCH_PACKET_V1',
          orchestrationId,
          createdByType: 'SYSTEM',
          createdById: `admin:${actor.email}`,
          ready: true,
          priority: 8,
          maxAttempts: 5,
        });

      /*
       * Only a packet that is still *live* blocks a restart.
       *
       * A packet parked at NEEDS_HUMAN because its plan fell outside the
       * envelope is a recorded refusal, not work in progress: it will never
       * move on its own, and treating it as "already started" would make the
       * first malformed attempt permanent. It keeps its row, its fragments and
       * the reason it stopped — §5, nothing is destroyed — and a corrected
       * packet starts beside it.
       *
       * `FAILED` and `CANCELLED` are here for the same reason. `COMPLETE` is
       * deliberately not: a question that has been answered is answered.
       */
      const DEAD = new Set(['NEEDS_HUMAN', 'FAILED', 'CANCELLED']);
      const existing = new Map(
        (await listOrchestrationsByProject(project.id))
          .filter((one: { status: string }) => !DEAD.has(one.status))
          .map((one: { title: string; id: string }) => [one.title, one.id] as const),
      );

      let started = 0;
      let repaired = 0;
      for (const bucket of SEARCH_BUCKETS) {
        /*
         * Idempotent by the *effect*, not by whether this ran before.
         *
         * A per-bucket skip is the shape §27 already had to correct once: it
         * reads "this was started" and concludes there is nothing to do, which
         * is only true while the two artefacts are made together. The first
         * version of this command made the packet and not the bin, so ten
         * packets exist in production with no bin — and a skip keyed on the
         * bucket would step over exactly the rows that need repairing, for
         * ever, while reporting success.
         *
         * So each artefact is asked about separately: a packet that exists is
         * reused, and a bin is built for it if it has none.
         */
        const alreadyId = existing.get(bucket.title);
        if (alreadyId) {
          if (await binForOrchestration(alreadyId)) {
            console.log(`  skipped    ${bucket.id} — packet and bin already there`);
            continue;
          }
          const bin = await binFor(alreadyId, bucket);
          repaired += 1;
          console.log(`  repaired   ${bucket.id}  ${alreadyId}  bin ${bin.id}`);
          continue;
        }
        const packet = await startPacket({
          projectId: project.id,
          layerId: layer.id,
          title: bucket.title,
          /*
           * The envelope's own authorized assignment with the question filled
           * in — never the bare question.
           *
           * `planFitsEnvelope` compares the assignment against
           * `assignmentTemplate` and refuses anything else, in those words:
           * *everything except the question is fixed in code — the scope, the
           * evidence standard, the completion standard and the exclusions — and
           * changing any of it needs a person.* Passing the bare question meant
           * ten packets planned correctly and then parked at NEEDS_HUMAN,
           * because a plan whose assignment is not the authorized one cannot be
           * auto-approved however reasonable it looks. That is the envelope
           * doing its job, and the defect was mine.
           *
           * Filled here from the envelope rather than restated, so this command
           * cannot drift from the text it is judged against.
           */
          assignment: cashAssignment.replace('{QUESTION}', bucket.question),
          approval: {
            mode: 'AUTO_WITHIN_ENVELOPE',
            envelopeId: 'RUSSELL_CASH_DISCOVERY_V1',
            authorizedBy: `admin:${actor.email}`,
          },
          startedBy: { kind: 'PERSON', id: actor.id },
        });
        /*
         * And the bin, in the same breath.
         *
         * `startPacket` queues the planning work; it does not make Brain *fire*
         * anybody for it. A packet's work reaches a worker inside a bin, so a
         * packet with queued items and no bin is work nothing will ever be sent
         * for — the rows all read healthy and the fleet stays idle. §23 records
         * this exact defect on the reopened audit round: a transition that
         * creates work must also enqueue it, and that one did not.
         *
         * Ahead of nothing and behind the packet, so there is no window where a
         * fire exists and the work does not. Idempotent for the same reason the
         * packet is: the title check above skips a bucket already started, so
         * neither is made twice.
         */
        const bin = await binFor(packet.orchestration.id, bucket);
        started += 1;
        console.log(`  started    ${bucket.id}  ${packet.orchestration.id}  bin ${bin.id}`);
      }

      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'START_RESEARCH',
        targetType: 'PROJECT',
        targetId: project.id,
        projectId: project.id,
        result: 'SUCCESS',
        metadata: {
          started: String(started),
          repaired: String(repaired),
          envelope: 'RUSSELL_CASH_DISCOVERY_V1',
        },
      });
      console.log(
        `  ${started} started, ${repaired} bin(s) repaired, ` +
          `${SEARCH_BUCKETS.length - started - repaired} already complete.`,
      );
      break;

    }
    case 'access show': {
      const worker = await workerFrom(rest[0] ?? fail('Name a worker.'));
      for (const membership of await listMembershipsForPrincipal('WORKER', worker.id)) {
        const project = await getProject(membership.projectId);
        console.log(
          `  ${(project?.name ?? membership.projectId).padEnd(28)} ${membership.scopes.join(', ')}`,
        );
      }
      break;
    }
    case 'access grant': {
      const actor = await administrator();
      const worker = await workerFrom(rest[0] ?? fail('Name a worker.'));
      const project = await projectFrom(rest[1] ?? fail('Name a project.'));
      /*
       * The research set only. A connected site's set is applied by
       * `connectSite`, from the constant, and is deliberately not reachable
       * from here: the whole point of moving that journey was that the choice
       * between two scope sets had a silent wrong answer.
       */
      await grantMembership({
        projectId: project.id,
        principalType: 'WORKER',
        principalId: worker.id,
        role: null,
        scopes: [...CONNECTOR_SCOPES],
        grantedByType: 'HUMAN',
        grantedById: actor.id,
      });
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'GRANT_MEMBERSHIP',
        targetType: 'WORKER',
        targetId: worker.id,
        projectId: project.id,
        result: 'SUCCESS',
        metadata: { scopes: [...CONNECTOR_SCOPES].join(','), kind: 'RESEARCH' },
      });
      console.log(`  ${workerIdentity(worker)} researches for ${project.name}.`);
      break;
    }
    case 'access grant-planning': {
      /*
       * The app-session planning tools (`brain_planning_*`) write with `operator:act` on the goal's project. A
       * connector's research set does not hold it, so a Claude app connector reaches only the planning reads until
       * this is granted. It ADDS the operator set to what the worker already holds on that one project — never
       * replacing its research scopes, never touching another project. An author and an independent reviewer are
       * two workers, each approved on its own connector: one worker in both sessions is self-review.
       */
      const actor = await administrator();
      const worker = await workerFrom(rest[0] ?? fail('Name a worker.'));
      const project = await projectFrom(rest[1] ?? fail('Name a project.'));
      const held = (await listMembershipsForPrincipal('WORKER', worker.id)).find((m) => m.active && m.projectId === project.id)?.scopes ?? [];
      const scopes = [...new Set([...held, ...OPERATOR_SCOPES])];
      await grantMembership({ projectId: project.id, principalType: 'WORKER', principalId: worker.id, role: null, scopes, grantedByType: 'HUMAN', grantedById: actor.id });
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'GRANT_MEMBERSHIP',
        targetType: 'WORKER',
        targetId: worker.id,
        projectId: project.id,
        result: 'SUCCESS',
        metadata: { scopes: scopes.join(','), kind: 'PLANNING' },
      });
      console.log(`  ${workerIdentity(worker)} may plan on ${project.name} (${scopes.join(', ')}).`);
      break;
    }
    case 'goals own': {
      /*
       * A goal a connector session creates has no owner, and under brain-only mode routines take its review and
       * verification items only once it is owner-directed (§118). This is the terminal form of the owner naming
       * themselves on PATCH /api/goals/:id/terms: the same decision (`setTerms`), the same rule that the owner is a
       * member of the goal's project, recorded against the administrator.
       */
      const actor = await administrator();
      const goalId = rest[0] ?? fail('Name a goal.');
      const goal = await getGoalRow(goalId);
      if (!goal) fail(`No goal ${goalId}.`);
      /*
       * The terms route requires an owner to be a member of the goal's project, so nobody's name goes on work they
       * cannot see. An administrator sees every project (`identity/policy.ts`: a Brain admin is allowed on any
       * project), so for them the rule protects nothing; anyone else must be a member. 2026-11-28: the owner's
       * administrator account held no membership on Cash Mode 1, and the app session's goal could not be owned.
       */
      if (goal!.projectId && !actor.isBrainAdmin && !(await getMembership(goal!.projectId, 'HUMAN', actor.id))) fail('The administrator is not a member of this goal’s project, so cannot own it.');
      const made = await setGoalTermsDecision(goal!.id, { ownerUserId: actor.id }, `person:${actor.id}`);
      if (!made.ok) fail(`${made.reason} ${made.consequence}`);
      console.log(`  ${goal!.id} is owned by ${actor.email}.`);
      break;
    }
    case 'access revoke': {
      const actor = await administrator();
      const worker = await workerFrom(rest[0] ?? fail('Name a worker.'));
      const project = await projectFrom(rest[1] ?? fail('Name a project.'));
      const changed = await revokeMembership(project.id, 'WORKER', worker.id);
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'REVOKE_MEMBERSHIP',
        targetType: 'WORKER',
        targetId: worker.id,
        projectId: project.id,
        result: 'SUCCESS',
      });
      console.log(changed ? `  ${workerIdentity(worker)} no longer reaches ${project.name}.` : '  Nothing to revoke.');
      break;
    }
    case 'queue list': {
      const project = await projectFrom(rest[0] ?? fail('Name a project.'));
      for (const item of await listWorkItems(project.id, { limit: 100 })) {
        console.log(
          `  ${item.id}  ${item.workType.padEnd(24)} ${item.state.padEnd(12)} attempts ${item.attemptCount}`,
        );
      }
      break;
    }
    /*
     * A decision Brain prepared and did not send: recorded as Brain's draft,
     * never as a person's answer, and moving no state. The body is the JSON
     * committed under fast-cash/prepared/, carried base64 so no shell parses it.
     */
    case 'cash prepare': {
      const project = await projectFrom(rest[0] ?? fail('Name a project.'));
      const encoded = flag('json-b64') ?? fail('Pass --json-b64 <base64 of the prepared decision>.');
      const body: unknown = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
      try {
        const { decision, written } = await prepareDecision({ projectId: project.id, body });
        console.log(
          `  ${decision.opportunityId}  v${decision.version}  ${written ? 'recorded' : 'unchanged'}  ${decision.id}  PREPARED_NOT_SENT`,
        );
      } catch (error) {
        if (error instanceof PreparedDecisionError) fail(error.message);
        throw error;
      }
      break;
    }
    case 'cash prepared': {
      const project = await projectFrom(rest[0] ?? fail('Name a project.'));
      for (const one of await preparedDecisions(project.id)) {
        console.log(`  ${one.opportunityId}  v${one.version}  ${one.id}  observed ${one.observedAt}  ${one.observedStatus}`);
        console.log(`    price: ${one.priceProposal}`);
        for (const blocker of one.submissionBlockers) console.log(`    blocks submission: ${blocker}`);
      }
      break;
    }
    case 'packets parks': {
      const { parkReadings } = await import('../server/services/russell/routineDecisions.ts');
      const rows = await parkReadings();
      console.log(`PARKED ${rows.length}`);
      for (const r of rows) console.log(`  ${JSON.stringify(r)}`);
      break;
    }
    /*
     * Why recent packets ended, and what their audit and synthesis items
     * recorded. Read-only: the capability map's JOB_OUTCOME and AUDIT probes
     * count these; this prints the rows behind the counts (§88).
     */
    case 'packets recent': {
      const hours = Number(rest[0] ?? '6') || 6;
      const from = new Date(Date.now() - hours * 3_600_000).toISOString();
      const db = getDb();
      const ended = await db.all<Record<string, unknown>>(
        `SELECT id, status, SUBSTR(COALESCE(failure_reason, cancel_reason, ''), 1, 400) AS reason,
                COALESCE(completed_at, failed_at, cancelled_at, updated_at) AS at
           FROM research_orchestrations
          WHERE status IN ('COMPLETE', 'COMPLETE_WITH_GAPS', 'FAILED', 'NEEDS_HUMAN', 'CANCELLED')
            AND COALESCE(completed_at, failed_at, cancelled_at, updated_at) >= ?
          ORDER BY at DESC LIMIT 40`,
        [from],
      );
      console.log(`PACKETS ENDED since ${from}: ${ended.length}`);
      for (const r of ended) console.log(`  ${JSON.stringify(r)}`);
      const items = await db.all<Record<string, unknown>>(
        `SELECT id, work_type, state, attempt_count, failure_category,
                SUBSTR(COALESCE(result_summary, cancelled_reason, ''), 1, 300) AS summary, updated_at
           FROM work_items
          WHERE work_type IN ('RESEARCH_AUDIT', 'RESEARCH_SYNTHESIZE') AND state IN ('SUCCEEDED', 'FAILED', 'CANCELLED')
            AND updated_at >= ?
          ORDER BY updated_at DESC LIMIT 40`,
        [from],
      );
      console.log(`AUDIT/SYNTHESIS ITEMS settled: ${items.length}`);
      for (const r of items) console.log(`  ${JSON.stringify(r)}`);
      break;
    }
    case 'packets list': {
      const project = await projectFrom(rest[0] ?? fail('Name a project.'));
      for (const orchestration of await listOrchestrationsByProject(project.id)) {
        const fragments = await currentFragments(orchestration.id);
        console.log(
          `  ${orchestration.id}  ${orchestration.status.padEnd(16)} ${fragments.length} fragment(s)`,
        );
      }
      break;
    }
    case 'packets approve': {
      const actor = await administrator();
      const id = rest[0] ?? fail('Name an orchestration.');
      const result = await approvePlan({ orchestrationId: id, approvedByUserId: actor.id });
      console.log(`  ${JSON.stringify(result)}`);
      break;
    }
    case 'packets retry-fragment': {
      const actor = await administrator();
      const id = rest[0] ?? fail('Name a fragment.');
      const result = await retryFragment({
        fragmentId: id,
        reason: flag('reason') ?? 'Retried by an administrator from the terminal.',
        actor: { type: 'HUMAN', id: actor.id },
        advance: true,
      });
      console.log(`  ${JSON.stringify(result)}`);
      break;
    }
    /*
     * The scope report, and it is read-only on purpose.
     *
     * "Which other packets have this problem" is a question a person asks
     * before deciding anything, and a command that answered it by reopening
     * what it found would be making that decision for them. It opens nothing.
     */
    case 'packets independence': {
      const project = rest[0] ? await projectFrom(rest[0]) : null;
      const findings = (await scanAuthorReviewerOverlap(500)).filter(
        (finding) => !project || finding.projectId === project.id,
      );
      if (findings.length === 0) {
        console.log('  No packet has a reviewer that shared a session with its author.');
        console.log('  (Packets with no completed audit or no completed synthesis are not');
        console.log('   in scope: there is nothing to compare.)');
        break;
      }
      for (const finding of findings) {
        console.log(
          `  ${finding.orchestrationId}  ${finding.status.padEnd(16)}` +
            `  reopen=${finding.reopenState ?? '—'}`,
        );
        if (finding.conflicted.length > 0) {
          console.log(`      AUTHOR REVIEWED: ${finding.conflicted.join(', ')}`);
        }
        if (finding.unattributed) {
          console.log(
            '      UNATTRIBUTED: a reviewer or the author recorded no session, so this one ' +
              'cannot be told either way',
          );
        }
      }
      console.log(
        `  ${findings.length} packet(s) need a decision. ` +
          'Reopening one is `packets reaudit <orchestration> --admin <email>`.',
      );
      break;
    }
    /*
     * The same rows, triaged — and read-only for the same reason.
     *
     * `packets independence` names every packet whose reviewer shared a session
     * with its author; against production that is 117, which reads as 117
     * approvals and is not one. This separates what was demonstrated from what
     * was never attributed, from what is already being re-run, from what is
     * history — and then says, per packet, whether the conclusion is still in
     * use and what depends on it.
     *
     * It needs no `--admin` because it changes nothing: no reopen, no bin, no
     * row. §23 — the scan reports and does not act.
     */
    /*
     * The design decision, recorded by the person who made it.
     *
     * §24's design gate wanted a recorded visual, mobile and interaction
     * approval and got a markdown table. This is the row version, and it is on
     * a terminal for §26's reason: reaching the shell is the authentication and
     * `--admin` is the attribution, resolved against the database rather than
     * trusted. The browser route beside it (`POST /api/russell/design/decisions`)
     * is the same write behind a real session.
     *
     * **Nothing else may write it**, and `tests/step12bProduct.test.ts` asserts
     * that this file is the only script that does. The acceptance reporter
     * reads it and has no path that records one, because a reporter that could
     * record the approval it is waiting for would be approving its own work.
     */
    case 'design show':
    case 'design approve':
    case 'design reject':
    case 'design withdraw': {
      const dir = path.join(REPO_ROOT, 'docs', 'evidence', 'step12b-renders');
      const indexPath = path.join(dir, 'index.json');
      if (!fs.existsSync(indexPath)) {
        fail(
          `No render set at ${path.relative(REPO_ROOT, indexPath)}. There is nothing to decide ` +
            'about yet — produce the renders and run `npm run design:manifest` first.',
        );
      }
      const declared = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as {
        screen: string;
        width: number;
        file: string;
      }[];
      const missing = declared.filter((entry) => !fs.existsSync(path.join(dir, entry.file)));
      if (missing.length > 0) {
        fail(
          `The index declares ${missing.length} render(s) that are not on disk. A decision bound ` +
            'to this set would name bytes that do not exist.',
        );
      }
      const { digest, count } = digestRenderSet(
        declared.map((entry) => ({
          path: entry.file,
          width: entry.width,
          screen: entry.screen,
          bytes: fs.readFileSync(path.join(dir, entry.file)),
        })),
      );
      const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      }).trim();
      const dirty =
        execFileSync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' })
          .trim().length > 0;

      console.log(`  revision  ${revision}${dirty ? '  (TREE DIRTY)' : ''}`);
      console.log(`  renders   ${count}`);
      for (const entry of declared) {
        console.log(`    ${entry.screen.padEnd(26)} ${String(entry.width).padStart(5)}px  ${entry.file}`);
      }
      console.log(`  digest    ${digest}`);

      if (command === 'show') {
        const standing = await standingDecision(revision, digest);
        console.log(
          `  standing  ${standing ? `${standing.decision} by ${standing.approvedByUserId} at ${standing.createdAt}` : 'none for this revision and render set'}`,
        );
        for (const entry of await decisionsForRevision(revision)) {
          console.log(
            `    ${entry.createdAt}  ${entry.decision.padEnd(9)} ${entry.approvedByUserId}` +
              `  ${entry.renderSetDigest.slice(0, 12)}…${entry.note ? `  "${entry.note}"` : ''}`,
          );
        }
        break;
      }

      /*
       * A decision that is not the owner's is not a decision. `administrator()`
       * resolves `--admin` against `users` and refuses anybody who is not an
       * enabled administrator — attribution, which §23 is careful to say is not
       * the same act as authentication. Reaching this shell is what
       * authenticated it.
       */
      const actor = await administrator();
      if (dirty) {
        fail(
          'The tree is dirty, so this decision could only be bound to a revision that exists ' +
            'nowhere. Commit, re-run `npm run design:manifest`, then decide.',
        );
      }
      /*
       * The verb a person types, mapped to the vocabulary the table stores.
       *
       * This was `command.toUpperCase() as DesignDecision`, and the cast is
       * what made it wrong rather than broken: `approve` upper-cases to
       * `APPROVE`, which is not one of `APPROVED | REJECTED | WITHDRAWN`, and
       * the assertion told the compiler not to check. It would have written a
       * value no reader recognises — and because gate O asks
       * `decision !== 'APPROVED'`, a correctly-intended approval would have
       * read back as a *rejection*. An explicit map cannot drift: adding a verb
       * without a decision is a compile error, which is the property a cast
       * throws away.
       */
      const DECISION_FOR: Record<'approve' | 'reject' | 'withdraw', DesignDecision> = {
        approve: 'APPROVED',
        reject: 'REJECTED',
        withdraw: 'WITHDRAWN',
      };
      const decision = DECISION_FOR[command as 'approve' | 'reject' | 'withdraw'];
      const recorded = await recordDesignDecision({
        revision,
        renderSetDigest: digest,
        renderCount: count,
        manifestPath: path.relative(REPO_ROOT, path.join(dir, 'manifest.json')),
        decision,
        approvedByUserId: actor.id,
        note: rest.join(' ') || null,
      });
      console.log(`  recorded  ${recorded.decision} ${recorded.id} by ${actor.email}`);
      console.log('  Appended, never replacing: an earlier decision keeps its row.');
      break;
    }
    /*
     * Putting a subject on the industry map, from the terminal.
     *
     * §38 makes `SEED` the one node origin Brain may never write: the schema
     * requires every other origin to carry the gated claim that established
     * it, so a machine cannot name its own subjects. That invariant is about
     * *Brain*, not about which door a person uses, and it is untouched here —
     * `administrator()` resolves a real enabled Brain administrator out of
     * `users` and refuses otherwise, which is the same authority
     * `decideProjectAccess` at ADMIN asks for on the Cash surface.
     *
     * **Attribution is not authentication**, which §23 records at length. What
     * this establishes is that such a person exists and may authorize this;
     * reaching the shell is what authenticated it, and on this repository that
     * shell is reached by a GitHub Actions job holding the deployment
     * credential. Recording it as a browser approval would be undetectable
     * afterwards, so the event says `TERMINAL` and names the administrator it
     * carries the authority of.
     *
     * It spends nothing and starts nothing. A seed is a row; the allocator
     * decides when the subject is asked about, the discovery grant decides
     * whether that may run, and the evidence gate decides what may be claimed.
     */
    /*
     * Inbox procurement (§110). `fund` is the owner putting money in: it adds
     * to the one-off pot and/or sets the monthly ceiling, attributed to an
     * administrator, and those rows are the only thing `buy` may spend.
     * `quote` prices real orders at the provider and places none; `buy`
     * places them inside what is left; `sync` reconciles lost answers and
     * turns on warmup (the integrations tick also runs it hourly).
     */
    case 'inboxes status':
    case 'inboxes fund':
    case 'inboxes quote':
    case 'inboxes buy':
    case 'inboxes sync': {
      const { buyInboxes, fundInboxes, inboxBudget, syncInboxes } = await import('../server/services/inboxes/procure.ts');
      const { inboxKitConfigured, inboxKitWallet, ctxOf } = await import('../server/services/inboxes/providers.ts');
      const usd = (c: number): string => `$${(c / 100).toFixed(2)}`;
      const toCents = (name: string): number | undefined => {
        const raw = flag(name);
        if (raw === null) return undefined;
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0 || value > 100_000) fail(`--${name} is a dollar amount between 0 and 100000.`);
        return Math.round(value * 100);
      };
      const printBudget = (b: Awaited<ReturnType<typeof inboxBudget>>): void => {
        console.log(`  funds            ${usd(b.fundedCents)} put in, ${usd(b.spentCents)} spent, ${usd(b.remainingCents)} left`);
        console.log(`  monthly          ${usd(b.monthlyCommittedCents)} a month committed of a ${usd(b.monthlyCeilingCents)} ceiling (${usd(b.monthlyRemainingCents)} left)`);
        console.log(`  mailboxes        ${b.mailboxesOwned} bought`);
        for (const one of b.purchases) {
          console.log(`  purchase         ${one.createdAt.slice(0, 10)} ${one.provider} ${one.kind} ${one.domain} ${one.mailboxes} mailbox(es) ${usd(one.upfrontCents)} + ${usd(one.monthlyCents)}/mo  ${one.state ?? 'IN FLIGHT'}${one.warmupEnabled ? ' warming' : ''}${one.detail ? ` — ${one.detail}` : ''}`);
        }
      };
      if (command === 'status') {
        printBudget(await inboxBudget());
        const kit = inboxKitConfigured();
        if (kit.ok) {
          const wallet = await inboxKitWallet(ctxOf());
          console.log(`  inboxkit         connected; wallet ${wallet.ok ? `${wallet.creditsRemaining ?? '?'} credits left` : wallet.detail}`);
        } else {
          console.log(`  inboxkit         not connected (missing ${kit.missing.join(', ')}); new inboxes are bought from Instantly`);
        }
        break;
      }
      if (command === 'sync') {
        const result = await syncInboxes();
        console.log(`  reconciled       ${result.reconciled.join(', ') || 'none'}`);
        console.log(`  warmup on        ${result.warmupEnabled.map((w) => `${w.domain} (${w.accounts})`).join(', ') || 'none'}`);
        console.log(`  waiting          ${result.waiting.join(', ') || 'none'}`);
        for (const note of result.notes) console.log(`  note             ${note}`);
        break;
      }
      // A quote changes nothing and needs nobody's authority; money in and money out do.
      const actor = command === 'quote' ? null : await administrator();
      if (command === 'fund') {
        const addCents = toCents('add');
        const monthlyCeilingCents = toCents('monthly');
        if (addCents === undefined && monthlyCeilingCents === undefined) fail('Give --add <usd>, --monthly <usd>, or both.');
        printBudget(await fundInboxes({ addCents, monthlyCeilingCents, actor: actor!.email ?? actor!.id, note: flag('reason') ?? undefined }));
        break;
      }
      const kind = (flag('kind') ?? '').toLowerCase();
      if (kind !== 'prewarmed' && kind !== 'new') fail('--kind prewarmed or --kind new');
      const count = Number(flag('count') ?? '');
      const provider = (flag('provider') ?? '').toUpperCase();
      if (provider && provider !== 'INSTANTLY' && provider !== 'INBOXKIT') fail('--provider instantly or --provider inboxkit');
      const persona: Record<string, string> = {};
      if (flag('first')) persona.firstName = flag('first')!;
      if (flag('last')) persona.lastName = flag('last')!;
      if (flag('seed')) persona.seedDomain = flag('seed')!.toLowerCase();
      const result = await buyInboxes({
        kind: kind === 'prewarmed' ? 'PREWARMED' : 'NEW', mailboxes: count, dryRun: command === 'quote', actor: actor ? actor.email ?? actor.id : 'quote',
        persona, provider: (provider || undefined) as 'INSTANTLY' | 'INBOXKIT' | undefined,
      });
      console.log(`  seller           ${result.provider ?? '-'}${command === 'quote' ? '  (quote only: nothing was ordered)' : ''}`);
      for (const line of result.lines) {
        console.log(`  ${line.outcome.padEnd(16)} ${line.domain} ${line.mailboxes} mailbox(es) ${usd(line.upfrontCents)} now + ${usd(line.monthlyCents)}/mo — ${line.detail}`);
      }
      const now = result.lines.filter((l) => l.outcome === 'QUOTED' || l.outcome === 'PLACED');
      console.log(`  total            ${usd(now.reduce((s, l) => s + l.upfrontCents, 0))} now + ${usd(now.reduce((s, l) => s + l.monthlyCents, 0))}/mo for ${now.reduce((s, l) => s + l.mailboxes, 0)} mailbox(es)`);
      printBudget(result.budget);
      if (result.stopped) fail(result.stopped);
      if (!result.ok) fail('Not every domain was bought; see the lines above.');
      break;
    }
    case 'cash instantly': {
      /*
       * Read-only (§94): the owner's Instantly workspace as Brain sees it —
       * sending accounts and their health, the daily capacity between them,
       * the campaigns, Brain's own campaign, and the replies on it that Brain
       * would record. Sends nothing, creates nothing, activates nothing.
       */
      const { probeInstantly, readInstantlyReplies, BRAIN_CAMPAIGN_NAME } = await import('../server/services/cash/providers/instantly.ts');
      const probe = await probeInstantly();
      console.log(`  instantly        ${probe.verdict}: ${probe.detail}`);
      if (probe.workspace) {
        for (const one of probe.workspace.accounts) console.log(`  account          ${one.healthy ? 'healthy  ' : 'unhealthy'} status ${one.status} warmup ${one.warmupStatus ?? '-'} limit ${one.dailyLimit ?? '-'}/day ${one.email.replace(/^[^@]+/, '…')}`);
        for (const one of probe.workspace.campaigns) console.log(`  campaign         ${one.id} status ${one.status} ${one.brains ? '(Brain\'s)' : '(the owner\'s; Brain never changes it)'} ${one.name.slice(0, 60)}`);
        const brain = probe.workspace.campaigns.find((one) => one.name === BRAIN_CAMPAIGN_NAME);
        if (brain) {
          const replies = await readInstantlyReplies({ campaignId: brain.id, pages: 1 });
          console.log(`  replies          ${replies.ok ? `${replies.replies.length} received on Brain's campaign (${replies.replies.filter((r) => r.autoReply).length} auto-replies)` : replies.reason}`);
        }
      }
      break;
    }
    case 'cash constraints': {
      const project = await projectFrom(rest[0] ?? fail('Name the project.'));
      if (rest.length < 2) {
        const mode = await getCashMode(project.id);
        if (!mode) fail('Cash Mode has never been activated for this project.');
        const { constraints } = splitObjective(mode.objective);
        console.log(`  operator additions: ${constraints || '(none)'}`);
        break;
      }
      const actor = await administrator();
      const outcome = await setConstraints({
        projectId: project.id,
        actorUserId: actor.id,
        constraints: rest.slice(1).join(' '),
      });
      if (!outcome.ok) fail(outcome.reason);
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'UPDATE_PROJECT',
        targetType: 'PROJECT',
        targetId: project.id,
        projectId: project.id,
        result: 'SUCCESS',
      });
      if (outcome.ok) {
        console.log(`  ${outcome.message}`);
        console.log(`  operator additions: ${splitObjective(outcome.mode.objective).constraints || '(none)'}`);
      }
      break;
    }
    case 'cash seed-industry': {
      const actor = await administrator();
      const project = await projectFrom(rest[0] ?? fail('Name the project.'));
      /*
       * A whole subtree at once, from `--text-b64`: one subject a line,
       * `KIND | name | description`, a child indented under its parent. Each
       * line is the same `seedSubject` call, so each is recorded and every
       * narrower part is still something research confirms or retires.
       */
      const tree = flag('text-b64');
      if (tree) {
        const lines = Buffer.from(tree, 'base64').toString('utf8').split('\n').filter((line) => line.trim());
        const stack: Array<{ indent: number; id: string }> = [];
        for (const line of lines) {
          const indent = line.length - line.trimStart().length;
          const [kindText, nameText, description] = line.trim().split('|').map((part) => part.trim());
          const kind = (kindText ?? '').toUpperCase();
          if (!(INDUSTRY_NODE_KINDS as readonly string[]).includes(kind)) fail(`"${kindText}" is not a kind of subject (${INDUSTRY_NODE_KINDS.join(', ')}).`);
          if (!nameText) fail(`A line names no subject: ${line.trim()}`);
          while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
          const parentId = stack[stack.length - 1]?.id ?? null;
          const seeded = await seedSubject({
            projectId: project.id,
            name: nameText,
            kind: kind as IndustryNodeKind,
            description: description || null,
            parentId,
            actorRef: actor.id,
            reason: `Seeded from the terminal by ${actor.email ?? actor.id}, on a recorded instruction.`,
          });
          stack.push({ indent, id: seeded.node.id });
          console.log(`  ${seeded.node.id}  ${'  '.repeat(stack.length - 1)}${seeded.node.name}  [${seeded.node.kind}/${seeded.node.origin}]  ${seeded.created ? 'seeded' : 'already on the map'}`);
        }
        await recordIdentityEvent({ actorType: 'HUMAN', actorId: actor.id, action: 'UPDATE_PROJECT', targetType: 'PROJECT', targetId: project.id, projectId: project.id, result: 'SUCCESS' });
        console.log('  Brain decides when to ask about each. Nothing was spent and no research started.');
        break;
      }
      const name = rest.slice(1).join(' ').trim() || fail('Name the subject to seed.');

      const result = await seedSubject({
        projectId: project.id,
        name,
        actorRef: actor.id,
        reason: `Seeded from the terminal by ${actor.email ?? actor.id}, on a recorded instruction.`,
      });

      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'UPDATE_PROJECT',
        targetType: 'PROJECT',
        targetId: project.id,
        projectId: project.id,
        result: 'SUCCESS',
      });

      console.log(
        `  ${result.node.id}  ${result.node.name}  [${result.node.kind}/${result.node.origin}]` +
          `  ${result.created ? 'seeded' : 'already on the map'}`,
      );
      // The verdict line is `main`'s own, at column zero, which is what the
      // workflow greps for. This says what happened; it never claims the word.
      console.log(
        result.created
          ? '  Brain decides when to ask about it. Nothing was spent and no research started.'
          : '  It was already on the map, so nothing changed.',
      );
      break;
    }
    /*
     * Taking a subject off the map, from the terminal: the same function the
     * Cash page's retire route calls, with the administrator as the actor and
     * the reason recorded, so the retirement stays answerable.
     */
    case 'cash retire-industry': {
      const actor = await administrator();
      const project = await projectFrom(rest[0] ?? fail('Name the project.'));
      // The workflow passes "<ind_…> <reason words>" as one argument; a terminal may pass them apart.
      const [nodeId, ...words] = rest.slice(1).join(' ').trim().split(/\s+/);
      if (!nodeId) fail('Name the subject (ind_...).');
      const reason = words.join(' ').trim() || fail('Say why it is retired.');
      const node = await retireSubject({ projectId: project.id, nodeId, reason, actorRef: actor.id });
      if (!node) fail('No subject with that id in this project.');
      await recordIdentityEvent({
        actorType: 'HUMAN',
        actorId: actor.id,
        action: 'UPDATE_PROJECT',
        targetType: 'PROJECT',
        targetId: project.id,
        projectId: project.id,
        result: 'SUCCESS',
      });
      console.log(`  ${node.id}  ${node.name}  retired: ${node.retiredReason ?? reason}`);
      break;
    }
    case 'packets scope': {
      const project = rest[0] ? await projectFrom(rest[0]) : null;
      const { summary, findings } = await scopeIndependence({ projectId: project?.id ?? null });

      // Printed strongest statement first rather than alphabetically, because
      // that is the order the list has to be read in to be useful.
      const order = [
        'DEMONSTRATED',
        'RECOVERING',
        'UNATTRIBUTED',
        'SUPERSEDED_HISTORY',
        'CLEAN',
      ] as const;
      console.log(`  scanned   ${summary.scanned} packet(s)`);
      for (const status of order) {
        console.log(`  ${status.padEnd(20)} ${summary.byStatus[status]}`);
      }
      console.log(
        `  not clean ${summary.notClean}: ${summary.inUse} still in use, ` +
          `${summary.historical} historical`,
      );
      console.log('');
      console.log(`  ${summary.headline}`);

      if (findings.length === 0) {
        console.log('  Nothing to triage.');
        break;
      }

      console.log('');
      for (const finding of findings) {
        console.log(
          `  ${finding.orchestrationId}  ${finding.status.padEnd(20)}` +
            `${finding.inUse ? 'IN USE    ' : 'historical'}  ${finding.packetStatus}`,
        );
        console.log(`      why:  ${finding.statusReason}`);
        if (finding.conflictedRoles.length > 0) {
          console.log(`      AUTHOR REVIEWED: ${finding.conflictedRoles.join(', ')}`);
        }
        if (finding.unattributedRoles.length > 0 || finding.authorUnattributed) {
          const missing = finding.authorUnattributed
            ? ['the author', ...finding.unattributedRoles]
            : finding.unattributedRoles;
          console.log(`      no session recorded for: ${missing.join(', ')} (unknown, not a finding)`);
        }
        for (const evidence of finding.use) {
          console.log(`      in use: ${evidence.kind} ${evidence.rowId} — ${evidence.detail}`);
        }
        if (finding.notInUseReason) console.log(`      not in use: ${finding.notInUseReason}`);
        for (const dependent of finding.dependents.slice(0, 10)) {
          console.log(
            `      depends: ${dependent.kind} ${dependent.id}` +
              `${dependent.orchestrationId ? ` (${dependent.orchestrationId})` : ''} — ${dependent.label}`,
          );
        }
        if (finding.dependents.length > 10) {
          console.log(`      depends: and ${finding.dependents.length - 10} more`);
        }
      }

      console.log('');
      if (summary.decisions.length === 0) {
        console.log('  No decision is waiting on a person here.');
      } else {
        console.log('  The decisions, and nothing else on this list, are:');
        for (const id of summary.decisions) {
          console.log(`    ${id}  —  packets reaudit ${id} --admin someone@example.com`);
        }
      }
      console.log(
        '  An UNATTRIBUTED packet is not one of them: its remedy is recovering the ' +
          'attribution, never an approval.',
      );
      break;
    }
    case 'packets reaudit': {
      const actor = await administrator();
      const id = rest[0] ?? fail('Name an orchestration.');
      const outcome = await requestIntegrityReaudit({
        orchestrationId: id,
        personId: actor.id,
      });
      console.log(`  ok        ${outcome.ok}`);
      console.log(`  created   ${outcome.created}`);
      if (outcome.refusal) console.log(`  refusal   ${outcome.refusal}`);
      console.log(`  detail    ${outcome.detail}`);
      if (outcome.reopen) {
        console.log(`  reopen    ${outcome.reopen.id}  ${outcome.reopen.state}`);
        console.log(`  document  ${outcome.reopen.documentVersion}  ${outcome.reopen.documentHash}`);
        console.log(`  rerun     ${outcome.reopen.rolesRerun.join(', ') || '—'}`);
        console.log(
          `  carried   ${outcome.reopen.rolesCarried.map((role) => role.role).join(', ') || '—'}`,
        );
        console.log(`  supersedes ${outcome.reopen.supersededAuditId ?? '—'}`);
      }
      if (outcome.binId) console.log(`  bin       ${outcome.binId}`);
      if (!outcome.ok) fail(outcome.detail);
      break;
    }
    /*
     * The two halves of the synthesis recovery: read the packet, then act on
     * one named item.
     *
     * A list and a targeted action rather than a sweep, for
     * `findStrandedVerifications`' reason — a sweep is how a narrow recovery
     * becomes a general one. Both verdicts come from the same assessment, so
     * what this prints about a packet is what the action would do to it.
     */
    case 'packets judge-parks': {
      // Read-only: every packet parked on a judge's PATCH or MORE_RESEARCH, and
      // what the tick's corrected-round pass does about it (`judgeRound.ts`),
      // then what became of every packet it has already resumed.
      const { judgeParkReadings } = await import('../server/services/research/judgeRound.ts');
      const db = (await import('../server/db/database.ts')).getDb();
      const readings = await judgeParkReadings();
      const counts = new Map<string, number>();
      for (const { orchestration, assessed } of readings) {
        const key = `${assessed.kind}:${orchestration.verdict ?? '-'}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        const why =
          assessed.kind === 'PERSON' || assessed.kind === 'CONTINUED_ELSEWHERE' ? ` — ${assessed.reason}` : '';
        const extra =
          assessed.kind === 'RESUME'
            ? ` round ${assessed.round} corrections=${assessed.corrections.length} followUps=${assessed.followUps.length}`
            : '';
        console.log(
          `  ${orchestration.id}  ${orchestration.verdict ?? '-'}  ${orchestration.approvalEnvelopeId ?? '-'}  ${assessed.kind}${extra}${why}`.slice(0, 400),
        );
      }
      const resumed = await db.all<{ payload: string }>(
        `SELECT payload FROM project_events WHERE event_type = 'RESEARCH_ROUND_RESUMED' ORDER BY created_at DESC LIMIT 1000`,
      );
      const ids = [
        ...new Set(
          resumed.map((row) => String((JSON.parse(row.payload) as Record<string, unknown>)['orchestrationId'] ?? '')),
        ),
      ].filter(Boolean);
      const outcome = new Map<string, number>();
      for (const id of ids) {
        const row = await db.get<{ status: string }>(`SELECT status FROM research_orchestrations WHERE id = ?`, [id]);
        const status = row?.status ?? 'GONE';
        outcome.set(status, (outcome.get(status) ?? 0) + 1);
      }
      console.log(`JUDGE PARKS ${readings.length}: ${[...counts].map(([k, n]) => `${k}=${n}`).join(' ')}`);
      console.log(
        `RESUMED PACKETS ${ids.length}: ${[...outcome].map(([k, n]) => `${k}=${n}`).join(' ')}  (rounds begun ${resumed.length})`,
      );
      break;
    }

    case 'packets syntheses': {
      const project = await projectFrom(rest[0] ?? fail(`Name a project.`));
      const rows = await assessProjectSyntheses(project.id);
      console.log(`SYNTHESES (${rows.length} stopped)`);
      for (const row of rows) {
        console.log(
          `  ${row.workItemId}  ${row.workItemState}  attempts ${row.attempts}` +
            `  packet ${row.orchestrationId ?? '—'} ${row.packetStatus ?? '—'}`,
        );
        console.log(
          `      claims ${row.citableClaims} citable  document ${row.documentId ?? 'NONE'}` +
            `  bin ${row.binId ?? '—'} ${row.binState ?? '—'} ${row.binAttempts ?? ''}` +
            `  mission ${row.missionState ?? '—'}`,
        );
        console.log(`      ${row.eligible ? 'ELIGIBLE' : `REFUSED ${row.refusal}`} — ${row.reason}`);
      }
      break;
    }

    case 'packets recover-synthesis': {
      const actor = await administrator();
      const id = rest[0] ?? fail('Name a synthesis work item.');
      const outcome = await recoverFailedSynthesis({
        workItemId: id,
        actor: { type: 'HUMAN', id: actor.id },
        reason: flag('reason') ?? 'Recovered after the filing path was repaired.',
      });
      console.log(`  ${JSON.stringify(outcome)}`);
      if (!outcome.ok) fail(outcome.reason);
      break;
    }

    case 'packets reissue': {
      const actor = await administrator();
      const id = rest[0] ?? fail('Name a work item.');
      const result = await reissueMissingVerification({
        workItemId: id,
        actor: { type: 'HUMAN', id: actor.id },
      });
      console.log(`  ${JSON.stringify(result)}`);
      break;
    }

    /*
     * §17's audit, read rather than reconstructed: `identity_events` is
     * append-only, and this is the one terminal reader of it. A read, so it
     * needs no `--admin` — the same rule `people list` and `workers list`
     * already follow.
     *
     * What is printed is exactly what the repository's own `IdentityEvent`
     * shape stores minus what §17 forbids: `credentialId`, `metadata`,
     * `userAgent` and `remoteAddr` never cross into this terminal, because an
     * identity event may hold identifiers, prefixes and categories and must
     * never hold anything that reads like a credential.
     */
    case 'identity events': {
      const resultFlag = flag('result');
      let result: IdentityResult | undefined;
      if (resultFlag !== null) {
        const normalized = resultFlag.trim().toUpperCase();
        const match = IDENTITY_RESULTS.find((candidate) => candidate === normalized);
        if (!match) {
          fail(
            `"${resultFlag}" is not a valid result. Expected one of: ${IDENTITY_RESULTS.join(', ')}.`,
          );
        }
        result = match;
      }
      let limit = 200;
      const limitFlag = flag('limit');
      if (limitFlag !== null) {
        const parsed = Number(limitFlag.trim());
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
          fail(`"${limitFlag}" is not a valid limit. It must be a whole number between 1 and 1000.`);
        }
        limit = parsed;
      }
      const actorId = flag('actor');
      const projectId = flag('project');
      const action = flag('action');
      const events = await listIdentityEvents({
        ...(actorId ? { actorId } : {}),
        ...(projectId ? { projectId } : {}),
        ...(action ? { action } : {}),
        ...(result ? { result } : {}),
        limit,
      });
      for (const event of events) {
        console.log(
          `  ${event.createdAt}  actor=${event.actorType}:${event.actorId ?? '—'}  ` +
            `action=${event.action}  result=${event.result}` +
            (event.reason ? `  reason=${event.reason}` : '') +
            (event.targetType ? `  target=${event.targetType}:${event.targetId ?? '—'}` : '') +
            (event.projectId ? `  project=${event.projectId}` : ''),
        );
      }
      break;
    }
    default:
      console.log(HELP);
      fail(`Unknown command: ${area} ${command}`);
  }

  console.log('ADMIN: OK');
}

main()
  .catch((error: unknown) => {
    if (error instanceof Halt) return;
    console.error(error instanceof Error ? error.message : String(error));
    console.log('ADMIN: FAIL');
    process.exitCode = 1;
  })
  .finally(async () => {
    // A command that ran a cycle's entry point (e.g. research funnel) leaves its failure-memory check counts held in
    // memory; they are written before the database closes, or they are lost with the process.
    await import('../server/repos/failureMemory.ts').then((m) => m.flushChecks()).catch(() => undefined);
    void closeDatabase();
  });
