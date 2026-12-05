---
name: finish-the-job
description: Carry an owner's assignment to a verified DONE, or to a genuine WAITING or BLOCKED, under the mechanical completion check — use for every direct assignment (build, fix, ship, prove, research-to-outcome), when the FINISH-THE-JOB ledger appears in context, when Ralph Loop feeds "FINISH THE JOB" back, or after a compaction or resume. Covers attaching evidence, waiting on external results without stopping or polling, merging and deploying your own work, and the final report.
---

# Finish the Job

The owner's message is the contract, and a program — not you — decides when it is met.

## What is already running (you do not start it)

- **Ledger.** The `UserPromptSubmit` hook copies each list item of an assignment,
  verbatim, into `.claude/finish-job/<session>.json` as `R1…Rn`. Later owner
  messages with lists add requirements. `npm run finish -- status` shows it.
  If it is missing (an assignment without a list, or a fresh container), run
  `npm run finish -- init` — it reads the owner's words from the transcript.
- **The stop is refused.** The ledger arms the official **Ralph Loop** plugin
  (`.claude/ralph-loop.local.md`): its Stop hook refuses to end the turn and feeds
  the open list back, at most 20 times. Writing "DONE" does nothing. Only
  `npm run finish -- check` releases it.
- **The repository's own requirements** are added by `check`, from git and the
  GitHub API: `GIT-COMMIT`, `GIT-PUSH`, `MERGE` (into the branch in
  `.github/CANONICAL_BRANCH`), `CI` (the Postgres suite green on the merged
  commit) and `DEPLOY` (a successful Deploy containing it, when deployable
  files changed). You satisfy them by doing the work, not by attaching anything.

## The loop

1. Do the work for the next actionable requirement. Independent ones in parallel.
2. Attach evidence the checker can run **itself** — a claim you write is not evidence:
   ```
   npm run finish -- evidence R3 --cmd "npx vitest run tests/foo.test.ts"
   npm run finish -- evidence R4 --pr 455                       # merged into canonical
   npm run finish -- evidence R5 --workflow deploy.yml --pr 455   # released that merge
   npm run finish -- evidence R6 --http https://… --expect "…"
   npm run finish -- evidence R1 --covered R3,R4,R5             # a heading over its items
   ```
   A proof attached by mistake that fails: `npm run finish -- withdraw R3 --reason "…"`
   (only failing proofs; a passing one is never withdrawn).
   A command that cannot fail (`true`, `echo`, `… || true`) is refused. Results are
   cached per tree, so re-checking unchanged work costs nothing and repeats nothing.
   `--covered` closes only a title, a lead-in ending in `:`, a fragment of ≤5 words or a
   duplicate; an instruction needs a proof that tests its own words. A proof that only
   reads the checkout (a test run, a type check, `--file`) on an unmerged branch leaves
   its requirement in MERGE's state until the merge: a green test is not done.
3. `npm run finish -- check`. It prints one verdict:

| verdict | meaning | what you do |
|---|---|---|
| `CONTINUE` | something is actionable now | do it; the stop stays refused |
| `WAITING` | every open item waits on an armed wake | end the turn; the stop is released |
| `BLOCKED` | everything left has a rule-11 reason | final report: **NOT DONE**, each blocker |
| `CONTINUE — CHANGE STRATEGY` | the same failing state 3 checks in a row, the first time since progress | the stop stays refused: a different hypothesis, path or owner (Factory, or the maintainer route for a protected file); never the same attempt |
| `STALLED` | the same failing state again after a strategy change | final report: **NOT DONE**; never retry the same attempt |
| `DONE` | every requirement's evidence passed and the repository checks passed | final report: **DONE** |

## Waiting (the failure this exists for)

On 2026-11-03 the $10K session read the plan (NOT_VIABLE), merged a PR recording
the reading, scheduled a check-in six hours out, and stopped. A status read and a
scheduled check are not the objective. Here:

- A wait is recorded per requirement, naming what it waits on **and the wake you
  already armed**: `npm run finish -- wait R7 --on "Goals plan run" --wake run:41574598841`
  (`monitor:<id>`, `task:<id>`, `pr:<n>`, `run:<id>`, `trigger:<id>`). Arm the
  wake first — a Monitor or background task on the real process, a subscribed
  PR, or `send_later` only for what nothing can watch.
- While **anything** else is actionable the verdict is `CONTINUE`: keep working.
- A wait on a run or PR that has already ended stops counting — act on its result.
  So does (`WAIT REFUSED — …`) a wait on a PR or run that does not exist, on a
  background task the harness already reported finished, and on any other wake
  when the hook saw no wake armed in this session before the wait was recorded.
- `STALLED` counts failed attempts, not checks: a re-check with no tool call
  since the last one does not advance it.
- When everything open is waiting, `check` says `WAITING` and releases the stop.
  The ledger stays open. Your first tool call after the wake re-arms the loop, so
  the assignment resumes, not just the status read.
- Re-waiting on an unchanged state doubles the minimum `send_later` delay
  (45 → 90 → 180 min…, enforced by the hook). Watch the event instead of polling.

## Deadlines (owner's permanent rule, §112)

A deadline the owner names is enforced, not aimed at. The hook detects it
(`DEADLINE UNSET` in the ledger) and refuses other work until it is registered:

1. `npm run finish -- deadline set --at <ISO> --deliverable "<final deliverable>" --accept R1,R2`
2. `npm run finish -- deadline status` prints the `create_trigger` calls — make them
   exactly (the deadline, and an early warning), then
   `npm run finish -- deadline register --trigger trig_… --at <ISO> --warn trig_… --warn-at <ISO>`.
3. Keep estimates honest (`deadline estimate R3 --min 45`). When the critical path
   exceeds the time left, work is refused until `deadline escalate --note "…"` and a
   PushNotification tell the owner. `deadline defer R7 --reason …` drops nonessential
   work from the path (never an acceptance criterion).
4. At the deadline only `npm run finish -- deadline deliver` runs. Send its report —
   completed, unfinished, failed acceptance criteria — as the final message, even if
   the work is incomplete. Never extend the deadline, never move or delete its
   scheduled tasks, never keep engineering instead of delivering. Only an owner
   message naming a new deadline unlocks a later one.

## Blocked

Only the rule-11 reasons (`SPEND_OVER_CEILING`, `IRREVERSIBLE_PRODUCTION_LOSS`,
`LEGAL_RISK`, `SECRET_EXPOSED`, `MAJOR_NEWS`, `MISSING_AUTHORITY`):
`npm run finish -- block R9 --code MISSING_AUTHORITY --detail "needs the Square login"`.
A merge, a deploy or a routine decision is never a blocker — it is yours.
One decision (`ownerAskRefusal`) refuses it where you record it and again at every check (`BLOCK REFUSED — …`, the
item stays actionable): a `MISSING_AUTHORITY` that is a merge, a chore, a decision or an unproven credential fault
(server/domain/ownerAsk.ts), or whose detail names no
secret, credential, token, login, account, payment or signature (a Settings change, an approval, an earlier
instruction or a wait is not one); one that asks for a merge the gate below did not pass for that PR; one on a
requirement that asks for a report; and one resting on another requirement (`needs R3`) that is not itself
legitimately blocked.

**Asking the owner to land a protected change is gated (§131).** While your branch has an open PR into the
canonical branch, a `MISSING_AUTHORITY` block (or a wait on that PR) counts only if the forge shows: every executable
owner-only file in the PR was run, at exactly the PR's content, by a successful isolated run on your branch (no
`production` environment, no secrets; e.g. a branch-only harness workflow that runs the file); the latest such run
passed; CODEOWNERS on the canonical branch makes a changed path the owner's alone; and your owner asks name one open
PR. Otherwise the check returns the requirement for correction (`RETURNED FOR CORRECTION — …`) and you keep working:
test it in isolation, fold the asks into one PR, or land it through the merge judge. Remove a branch-only harness
before the PR; its runs stay on the forge.
Every merge into the canonical branch needs the merge judge's approval of the head you merge (ruleset `production`): a merge refused with "Waiting on code owner review" is not a blocker. Each push to the PR asks for the judgment (`postgres-impacted.yml`); if no review by the judge account is on your head after ~10 minutes, ask yourself: `gh workflow run merge-judge.yml --ref production -f pr=<n>` (over the API: `gh api -X POST repos/<owner>/<repo>/actions/workflows/merge-judge.yml/dispatches -f ref=production -f 'inputs[pr]=<n>'`). Changes requested: fix them and push; the new head is judged again. Only a PR touching a path CODEOWNERS gives the owner alone waits for the owner, and then only through the gate above.

Run `npm run release-wait` immediately before merging into the canonical branch: it holds (≤75 min, never cancels) while a Deploy of the tip is in its gate, so your merge does not supersede it, and it exits 4 while your PR's `Postgres (impacted)` check is red — fix the branch, never merge past it. Do not dispatch Deploy yourself: the merge's push does (`release-on-push.yml`). Never run the merge as a background process of this session; after release-wait says GO, merge directly so it does not depend on this container.

## Rules the checker cannot see, so you keep them

- Evidence must prove the requirement it is attached to. A test of something
  else, or a probe of the wrong URL, passes the checker and is a lie.
- Never narrow a requirement: `npm run finish -- add "<text>"` adds work you
  discover; nothing removes the owner's.
- The owner ends an assignment early by saying "stop" or "cancel"; nothing else does.
- `dismiss --reason` exists only for a message that was not an assignment
  (first 15 minutes, before any evidence or commit).

## Final report

The verdict word is the report's first word: `DONE` only after a `DONE` check in
this turn; otherwise **NOT DONE** with every open, waiting or blocked item and its
reason as `check` printed it. Then DECIDED / YOU DO / BIG NEWS per CLAUDE.md.
