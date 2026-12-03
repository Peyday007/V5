# Investigation toolkit (verified 2026-12-03, this container)

The container is ephemeral. The "Re-establish" column gives the command to restore each tool in a new session.

| Need | Tool | Verified | Re-establish |
|---|---|---|---|
| Repository and history inspection | `git`, with the full history fetched by `git fetch --unshallow`: 5,883 commits, from 2026-08-18 to now | FACT | `git fetch --unshallow origin`. A cloud clone is shallow by default. |
| Code search and navigation | `rg` (ripgrep), the Grep/Glob tools, `jq` | FACT | preinstalled |
| TypeScript execution and typecheck | `node v22.23.5`, `tsx`, `npm run typecheck` | FACT after `npm ci` | `npm ci --no-audit --no-fund`. `node_modules` was absent at session start. |
| Test execution | `npm run test:impacted`; `npx vitest run <files>`; `npm run test:pg` (throwaway local Postgres, `psql` present) | FACT, binaries present | as above. Rule 3: never run the full suite on an intermediate commit. The `engineering-guard` hook enforces this. |
| GitHub history (PRs, workflow runs, deploys) | `gh api` (REST only; GraphQL and porcelain are refused) | FACT | preinstalled, proxy-authenticated |
| Brain's own operational reads | `cloud_brain` MCP: `brain_operator_capacity` (served cached), `brain_owner_latest_report` (cheap, stored rows), `brain_coordinator` (**timed out at 60 s on 2026-12-03 07:13**), `brain_operator_*`, `brain_planning_*`, `brain_evidence_lookup` | FACT. The principal is `worker-05`. It holds `operator:act` on `prj_22fb4fec295f403a8a22` and `prj_630132c1875545548727`, and read/queue scopes on 8 other projects. | MCP server configured for the session |
| Brain's own engineering policy | `npm run engineering -- preflight / lookup / policy / duplicate / next / report` | present (script in package.json) | |
| Completion checking | `npm run finish -- status / check / evidence`, together with the Ralph Loop plugin | FACT: active ledger, 389 requirements, auto-split from the owner's message | |
| Systematic root-cause method | **Superpowers 7.0.2** (obra/superpowers) Claude Code plugin. Skills: `systematic-debugging` (with `root-cause-tracing.md`, `defense-in-depth.md`, `condition-based-waiting.md`, `find-polluter.sh`), `verification-before-completion`, `dispatching-parallel-agents`, `writing-plans`, `receiving-code-review`, `requesting-code-review`, `test-driven-development` | FACT. Installed this session with `claude plugin install superpowers@claude-plugins-official`. `.claude/settings.json` already listed it as enabled, but it was **not installed** in the container before this. | the same command, at user scope |
| Structured reasoning | Evidence labels (`../CONVENTIONS.md`); hypothesis tables with for/against/smallest experiment (`../09-hypotheses/README.md`); Superpowers `brainstorming` and `writing-plans` skills | FACT (files in this workspace; plugin installed) | the files are in git; plugin as above |
| Independent verification | Claude subagents (Agent tool) given the code and not the conclusion; the `code-review` skill | FACT, available | |
| Mutation testing | **not installed**. StrykerJS reference: `07-external-references/` | — | `npx stryker` would need `@stryker-mutator/core` and `@stryker-mutator/vitest-runner`. Do not add these to `package.json` before the master packet. |
| Dependency and architecture analysis | **not installed** (dependency-cruiser, madge). `scripts/` contains repo-map tooling: `docs/REPOSITORY-MAP.md` | — | `npx --yes dependency-cruiser@<ver>`, run ad hoc in the scratchpad |
| Failure injection | no chaos tooling. Brain's own `rehearsal` script (§125: the real pipeline against a synthetic outside world) is the in-repo candidate | present (`npm run rehearsal`) | |
| Production database | **no direct access, deliberately**. Rule: do not add load while measuring contention. Reads go through Brain's MCP tools or existing workflow reports. | — | |

## Toolkit observations

These are FACTs observed while setting up the toolkit, and they are evidence for the investigation:

1. **The `engineering-guard` hook gives false positives.** It refused a read-only `grep -E '…|vitest|…' package.json` as "a full suite on an intermediate commit".
   - Cause: the hook splits a command on `|` (`.claude/hooks/engineering-guard.mjs:161`), so the regex alternation produced a segment that was only `vitest`.
   - Effect: it blocks harmless commands. This is a small, real case of an enforcement mechanism blocking legitimate work.
2. **An enabled plugin was not installed.** `.claude/settings.json` enables `superpowers@claude-plugins-official`, but in a fresh cloud container only `ralph-loop` was in the plugin cache.
   - INFERENCE: earlier sessions that the owner believed were using Superpowers may not have had it.
3. **The checker treats every heading as a requirement.** The finish-the-job ledger split the owner's message into 389 "requirements". These include `==================================================` separator lines and section headings, each as its own requirement (for example R10).
   - Effect: the check meant to stop scope narrowing also inflates scope with noise.
4. **The cloud checkout carries partial history.** A cloud checkout is shallow (261 commits visible) until it is unshallowed.
   - INFERENCE: any earlier "historical" analysis run in a cloud session without unshallowing saw about 4% of the history.
