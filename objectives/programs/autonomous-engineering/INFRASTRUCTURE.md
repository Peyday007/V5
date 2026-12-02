# Engineering incubation — infrastructure and feasibility (2026-12-02)

Every line below was read from production (`brain_operator_capacity`, `brain_operator_integrations`,
`brain_operator_engineering` at 2026-12-02 ~09:40–09:50 UTC), the GitHub API, or the code at
`08fbbbb`. **V** = verified by a read; **D** = derived from verified facts; **U** = unknown.

Two sessions run this assignment in parallel (the owner submitted it twice). The split:
session_01QF5Tk97o3auVvvbRBtTrky owns imperative 2 (server-side engineering without Claude:
`bench/engineering/`, `.github/workflows/engineering-incubation.yml`) and the headless `claude -p`
delegation harness; session_01QF5Tk4jsothf6yMyf3C2JE wrote this inventory, the Factory delegation
audit (`evidence/factory-delegation-audit-2026-12-02.md`), PR #1515, and the live delegation
experiment on real defects through Brain's own pipeline (inventory `ENG-ROLLBACK-2`, `ENG-NOTMET-MERGE`).

## 1. What exists

| Area | What it is | State | |
|---|---|---|---|
| Server-side models | **RunPod GPU** (vLLM, recipe `gpt-oss-20b`, RTX A5000-class, $0.22/h) under the owner's standing `continuous` authorization of $0.50/h, floor $10, balance $162.38; 22.2 running h in the last 24 h, 327 accepted jobs. `server/services/cheap/runpod*.ts` | running | V |
| | **Free switchboard** OmniRoute (`northline-cheap.fly.dev`, route `auto/best-coding`, free providers only). `server/services/cheap/lane.ts`, `.github/workflows/cheap-lane.yml` | configured | V |
| | Paid Anthropic / OpenAI providers (`server/providers/`) | implemented, **not selected** (no key) | V |
| | `server/services/inference.ts` | not model inference — filename classification | V |
| GPU / free capacity | FREE_LANE: 5,355 items waiting, 10 running against 5 slots, held by "Brain database saturated" | saturated by research | V |
| GitHub | `admin`, `push` on `peyday007/v5`. Canonical branch `production`. The repository refuses PR creation by GitHub Actions (every Factory rollback 403s, §3) | | V |
| Execution environments | (a) GitHub Actions runners holding the model secrets (`RUNPOD_VLLM_*`, `OMNIROUTE_API_KEY`) — the isolated engineering server; (b) Claude Code Routine sessions (Factory, research); (c) direct Claude sessions; (d) the Fly machine `northline-brain` (no `.git`; reads the forge read-only) | | V |
| Claude dispatch | Routines fire API only (`server/services/dispatch/fire.ts`, beta `experimental-cc-routine-2026-04-01`); sends no text, the session checks in over MCP. No `claude-code-action`, no `CLAUDE_CODE_OAUTH_TOKEN` secret, no paid API | | V |
| | ROUTINES pool: target 12, **0 active**, 1 executable item idle; 1,152 intents BLOCKED `NO_SURFACE_SERVES_THIS_PROJECT`; surfaces Caleb 3-A..D failed 4 probes each (`NO_MCP`); Factory surface 1 `REAUTH_REQUIRED` (40 probes); Factory surface 3 `AMBIGUOUS` | degraded | V |
| Engineering agents | **Factory** (`server/services/factory/remote*.ts`): plan → implement → review (a different session, no write tools) → repair → integrate (judged from the repository). **Factory release** (`factory-release.yml`): typecheck, impacted tests, build, full Postgres suite on the merged tree, merge, Deploy, verify, rollback. **Operator "Hermes"** (`operator/server.py`, free lane / GPU model, Brain's operator tools only, no shell). **Engineering director** (`domain/engineeringDirector.ts`): picks an intervention per deficiency | wired | V |
| Scheduling | Dispatch tick, Russell tick (operator, improvement, coordinator), Factory remote loop, free-lane loop (`server/index.ts`) | wired; dispatch supervision read **stale** at 09:46 | V |
| Black-box evaluation | `evolution-eval.yml`: baseline and variants in a no-network container, harness copied in so a variant cannot change its scoring, hidden cases from the database. Suites: feasibility, planSpeed, mootRequests, planningReliability, researchReliability | wired | V |
| Independent referee | Intent referee (`services/intent/gate.ts`): REJECTED blocks finalization / release / DONE; refuses a verdict from the producer. It rejected Factory PRs #1494, #1498 today | wired, acting | V |
| Failure memory | `domain/failureMemory.ts` catalogue R01–R30, `failure_events` append-only, guard called from planning, research, dispatch | wired | V |
| Testing / deploy / verify | `postgres-suite.yml` (4 shards on canonical push), `deploy.yml` (SQLite suite, flyctl deploy, revision check, `hosted-verify.sh`), `production-guard.yml` hourly | wired; two Deploys of `08fbbbb` failed at 08:50, a third ran from 09:44 | V |
| Coordinator | `services/coordinator/` in the Russell and dispatch ticks; routes findings, resumes stalled planning, owner notices | wired | V |
| Engineering measurement | `engineering-cycle.yml` (first commit → verified release, every 6 h); `agentrx.yml` (AgentRx diagnoses failed trajectories into the inventory) | wired | V |

## 2. Can an independent engineering server do the cycle? (R16–R26)

"Server" = Brain's own machinery acting without a person: a model Brain runs (GPU / free lane) on an
Actions runner, or Brain's pipeline directing Claude Routines.

| Capability | Server-side model alone | Brain directing Claude (Factory) | |
|---|---|---|---|
| Read Brain's repositories | yes (runner checkout) | yes (Routine checkout; Brain reads via `forge.ts`) | V |
| Understand code and dependencies | demonstrated on small blind systems (run 46852838521 free lane: 12/12 diagnosed, 11/12 corrected; run 46853922425 GPU gpt-oss-20b: 10/10 corrected, $0.20) | 227 campaigns produced PRs against the real tree | V |
| Modify code in isolated branches | throwaway workspace; the peer's real-Brain run adds an `engineering/` branch + draft PR opened by the harness | yes, `factory/campaign/*` | V |
| Execute tests | yes | yes (implementer), and again in the release gate | V |
| Investigate failures | yes on the bench | **not when the cause was unknown**: the director routed those to web research (fixed by PR #1515) | V |
| Submit pull requests | only via the harness (the model holds no credential) | yes (the Routine opens it) | V |
| Inspect CI results | — | yes (`forge.ts`, release gate) | V |
| Evaluate actual changes | hidden acceptance tests (bench) | review session + integrate + release gate; but 101/130 merges carried NOT_MET conditions | V |
| Commission additional work | — | yes: 38 automatic follow-up attempts, 18 verified (47%) | V |
| Verify deployed behavior | — | only that the merged revision serves `/healthz`; the objective's outcome is not checked | V |
| Continue without prompt transfer | yes within a run | yes: 227 campaigns with no owner-written prompt; but 68 merges came from the owner's account (shared with sessions) | V |

## 3. Missing or broken, in order of consequence

1. **Rollback has never worked.** 9/9 automatic reverts failed with 403 "GitHub Actions is not
   permitted to create or approve pull requests"; four measured regressions (#1099, #1115, #1288,
   #1360) are still live with open revert PRs (#1119 dirty, #1176, #1310, #1380). Inventory
   `ENG-ROLLBACK-2`. Enabling that repository setting is a permission grant this session did not
   make (assignment §14); the fix belongs in the release path within existing permissions, or the
   owner decides the setting.
2. **Premature completion in the delegation pipeline.** Release does not read the acceptance record;
   "verified" is a liveness check. Inventory `ENG-NOTMET-MERGE`.
3. **Undiagnosed defects were never investigated in code** — routed to web method research
   (imp_cd90a819, imp_243041e3, imp_098fdd36, imp_0dae18e6, all REJECTED). PR #1515.
4. **Claude capacity is mostly idle or unreachable**: 0/12 routine slots active, Factory pool
   capacity 1, five surfaces failing probes; reconnection needs the account holders
   (`brain_operator_capacity.ownerInterventions`).
5. **The inventory register cannot clear an owner once set** (`pick()` in
   `server/services/operator/inventory.ts` treats an empty value as "keep"), and the director skips
   owned findings — a mis-set owner hides a finding from the server for good (seen on `ENG-ROLLBACK`).

Nothing here required a purchase or a paid API. The GPU runs under an existing standing authorization.
