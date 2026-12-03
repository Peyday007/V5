# Staged, not applied: `finish-job.mjs` subagent re-arm fix

`finish-job-subagent-rearm.patch` changes two files, `.claude/hooks/finish-job.mjs` and `tests/finishJob.test.ts`.

**The defect.** `hookPreTool` sets a WAITING ledger back to ACTIVE on any tool call that carries the session's
`session_id`. Background subagents' calls carry that id too. Observed overnight on 2026-12-03: while reviewers were
running, every stop was refused even after `check` said WAITING.

**The change.** When the hook input carries a non-empty `agent_id`, the call is a subagent's and does not re-arm the
ledger.

**Verified in a scratch worktree at the branch head (11:36Z):**
- With only the test change, `tests/finishJob.test.ts` fails 1 of 22: `expected 'ACTIVE' to be 'WAITING'`.
- With the patch, it passes 22 of 22.

**Not verified:** that Claude Code puts `agent_id` on PreToolUse input for subagent calls in this version. The test
supplies the field itself. Confirm it once, by logging one subagent's hook input, before relying on the fix.

**Why it is not applied:** the hook is the session's own verifier. Under the addendum, verifier configuration stays
staged until the owner authorizes it. Apply it with `git apply`.
