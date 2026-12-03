# PrimeFoldTools/andon

- **FACT** — https://github.com/PrimeFoldTools/andon, `main`, HEAD `427569ea9880b7496d39702df2cebebfa5e4ede4`,
  2026-12-02T10:33:05-05:00 (dependabot bump). License MIT (© 2026 Collin Nerdahl). Tags v0.1.0, v0.1.2. 172 stars / 13
  forks (page). Young, single-maintainer project. Clone: `/home/user/external-refs/andon`.

## What it is

FACT (README, source) — A "Lean quality system" kit for Claude Code / Codex: Markdown templates plus stdlib-only Python
hooks; a Defect Ledger in which each recurring agent defect gets root cause → countermeasure → result, with a verdict and
a control status. Hooks ship in warn mode by default.

## Mechanisms (paths in the clone)

| Mechanism | Where | Content (FACT) |
|---|---|---|
| Stop hook on done-claims | `hooks/claim_check_hook.py` (1,689 lines), registered `hooks/hooks.json` with `CLAIM_CHECK_ENFORCE_MODE=warn` | blocks turn end if the final message claims done/shipped/verified without a fresh, same-session evidence entry bound to the claim by token overlap; modes `warn`/`block`/`off`; evidence `log`/`tool`/`both`; fails CLOSED on internal error in tool/both mode |
| Evidence logging | `hooks/log_claim.py`, `bin/andon-log-claim` | appends to `~/.claude/state/claim_checks/log.jsonl` with session id |
| Documented bypasses | `hooks/claim_check_hook.py` header "KNOWN LIMITS" | topical (token) binding is not proof; subjectless "Done." degrades to freshness; agent Bash can forge transcript evidence |
| Context restore on prompt | `hooks/auto_orient.py` (UserPromptSubmit) | injects project memory/orientation |
| Bash pipe guard | `hooks/pipe_guard_hook.py` (PreToolUse) | blocks pipelines that hide failing exit codes |
| Defect ledger with control lifecycle | `DEFECT_LEDGER.md` | `Verdict: confirmed/needs_validation/rejected`; `Control: experimental/test/stable` with `review_by` dates |
| Incident: "configured is not running" | `incidents/001-configured-is-not-running.md` | hooks configured as direct commands lacked the execute bit; 72 invocation failures in one session; tests invoked via interpreter so stayed green |
| Mutation check of the detector | `scripts/mutation_check_tool_evidence.py` | mutates the evidence detector to confirm tests catch it |

## Comparison with Brain

- **FACT** — Brain's equivalents: `.claude/hooks/finish-job.mjs` (requirements copied verbatim from the owner's message,
  `check` runs evidence/git/GitHub itself, Ralph Loop refuses stop), `.claude/hooks/restore-objective.mjs` (re-inject
  owner words after compaction), `.claude/hooks/engineering-guard.mjs`; failure memory in
  `objectives/programs/failure-prevention/`.
- INFERENCE — Brain's check is stronger than andon's (it re-runs evidence rather than matching claim tokens), so andon is
  not a replacement. Two transferable items: (1) andon's incident 001 is a precise instance of Brain's "configured is not
  a fact" rule (§18) — a hook/cron/worker can be configured, tested green, and never execute; Brain should have a
  production *fired* reading for each hook and each scheduled workflow, not a config check. (2) The control lifecycle
  (`experimental → test → stable`, `review_by`) is a way to stop counting an unmeasured countermeasure as a fix.

## Licensing / security / compatibility

MIT; Python 3 stdlib only; would run beside Brain's Node hooks. Not to be installed (task rule). Its own README states
the hooks are a forcing function, not a guarantee.

## Smallest experiment

Read-only: for each hook in Brain's `.claude/settings.json` and each `schedule:` workflow (11 files, `.github/workflows/`),
find one production record that it *fired* in the last 7 days (hook log line / workflow run id). Any configured-but-never-
fired item is andon's incident 001 in Brain.
