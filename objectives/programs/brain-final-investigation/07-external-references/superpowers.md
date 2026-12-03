# obra/superpowers

- **FACT** — https://github.com/obra/superpowers, default branch `main`, HEAD `22f0b463e7a5e579904dd6211a520321035526f7`,
  committed 2026-11-03T14:17:07-08:00 ("Release v7.0.2 …"). License MIT (`LICENSE`, © 2025 Jesse Vincent). 39 tags, latest
  v7.0.2. 331.7k stars / 29.7k forks per github.com page (WebFetch 2026-12-03). Clone: `/home/user/external-refs/superpowers`.

## What it is

FACT — A Claude Code / Codex / Gemini plugin of Markdown "skills" plus a `SessionStart` hook (`hooks/hooks.json`,
`hooks/session-start`) that injects `skills/using-superpowers/SKILL.md` on startup, clear and compact. No runtime
enforcement: every rule is text the model is asked to follow.

## Mechanisms relevant to Brain (paths in the clone)

| Mechanism | File | Content (FACT, read at HEAD) |
|---|---|---|
| Root-cause-first debugging | `skills/systematic-debugging/SKILL.md` | "Iron Law: NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST" (line 14); four phases; instrument every component boundary in multi-component systems before proposing a fix; "If ≥ 3 [fixes failed]: STOP and question the architecture" (line 195, 231) |
| Backward call-chain tracing | `skills/systematic-debugging/root-cause-tracing.md` | trace symptom → immediate cause → caller → original trigger |
| Wait on conditions, not sleeps | `skills/systematic-debugging/condition-based-waiting.md` | replace arbitrary timeouts with polled conditions |
| Defense in depth | `skills/systematic-debugging/defense-in-depth.md` | validate at entry, business logic, environment guard, instrumentation |
| Evidence before completion claims | `skills/verification-before-completion/SKILL.md` | "NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE"; table: "Agent completed → VCS diff shows changes, not agent reports success"; "Requirements met → line-by-line checklist, not tests passing" |
| Reviewer gaps that a diff cannot show | `skills/subagent-driven-development/references/cannot-verify.md` | "Cannot verify from diff" items must be resolved by the coordinator before marking complete |
| Resumable progress ledger | `skills/subagent-driven-development/references/resuming.md` | `progress.md` ledger; tasks with `Task <N>: complete` are not re-dispatched |
| Pressure-test the skill itself | `tests/systematic-debugging/pressure-scenarios/` | scenarios that test whether the model abandons the process under time pressure |

## Comparison with Brain

- **FACT** — Brain already enables it at project scope: `.claude/settings.json:175` `"superpowers@claude-plugins-official": true`;
  recorded in `docs/ARCHITECTURE-RECORD.md:17803-17805` and `docs/AGENT-TOOLKIT.md:45`. The installed plugin version is UNKNOWN.
- **FACT** — Brain's completion control is mechanical, not textual: `.claude/hooks/finish-job.mjs` (header lines 1-30)
  runs the evidence, git and GitHub API itself and refuses stop via Ralph Loop until `check` passes.
- INFERENCE (rests on the two FACTs above) — superpowers adds nothing Brain lacks for *completion*; its value for this
  investigation is the debugging protocol (boundary instrumentation, "≥3 failed fixes ⇒ question the architecture"),
  which matches Brain's recurring pattern of repeated corrective attempts (see `03-corrective-attempts/`).
- INFERENCE — "Requirements met ≠ tests passing" and "agent report ≠ evidence" correspond directly to Brain's
  verification false-positive failure class; superpowers provides the norm, not a detector.

## Licensing / security / compatibility

- MIT; Markdown + shell. The `SessionStart` hook executes a bash script; already trusted by Brain's settings.
- Security INFERENCE: skills are prompt text that the model obeys — an upstream change alters agent behaviour without a
  code review in Brain. Pinning the plugin version is the control; whether Brain pins it is UNKNOWN.

## Smallest experiment

Take the three most-reopened Brain defects in `02-failures/`; for each, check whether the session transcript shows a
Phase-1 boundary instrumentation step before the first fix. Count fixes before root cause. If ≥3 fixes preceded root
cause in ≥2 of 3, the protocol is not being followed despite being enabled — a finding about *enforcement*, not about
the skill. No code; reads only.
