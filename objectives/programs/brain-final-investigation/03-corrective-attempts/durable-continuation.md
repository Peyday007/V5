# Durable continuation: scheduled tasks, send_later, deadlines, watches, self-continuation, release-on-push

Scope: every mechanism meant to keep work moving when no person and no session is attending: the engineering-guard
`send_later` rule, Ralph Loop (`finish-the-job-ralph.md`), §112 deadline triggers, owner-report scheduled tasks,
the engineering watch clocks, `release-on-push.yml`, Russell/dispatch ticks. Labels per `../CONVENTIONS.md`.

## 1. Chronology of continuation failures and the mechanism added after each

| date | failure observed | mechanism added | source |
|---|---|---|---|
| ≤2026-09-26 | sessions scheduling short check-ins instead of watching | hook refuses `send_later` < 45 min | FACT `f9faefb33`; `engineering-guard.mjs:1-14` |
| 2026-09-26 → 10-13 | that refusal was unreachable (tool name mismatch) | fixed (FAC-8) | FACT `dd03c3366` |
| 2026-10-08..11-02 | sessions stalled 8.5 h on a permission prompt; ended on "YOU DO merge" | allow-list for `send_message` etc.; "merge it yourself" in CLAUDE.md | REPORTED 11-02 doc |
| 2026-11-03 | $10K session scheduled a 6-hour check-in and ended | Ralph Loop refuses every stop; WAITING needs a named armed wake; unchanged re-wait doubles the minimum delay | REPORTED 11-03 doc; FACT #455 |
| 2026-11-17 | owner deadlines treated as aims | §112: one-shot scheduled tasks fire at the deadline whatever the session is doing | FACT `04e402325` |
| 2026-12-01 | owner's hourly report task bound to a conversation without the Brain connector answered "tools aren't available" 3 times while Brain held the undelivered report; scheduler refused attaching a connector or editing the prompt from another conversation | new owner-report conversation + new hourly task; sub-hour cadence impossible ("the minimum interval is 1 hour") | REPORTED `coordinator/WORK-RECORD.md` §5 |
| 2026-12-02 | GitHub fired the engineering-watch cron 0 of 4 times; the cheap lane's schedule ran once in 24 h | second clock: `workflow_run` on the cheap lane, then on the Postgres suite | FACT `c9d56ba63`, `090a4ee0a`; `engineering-watch.yml:30-33` |
| 2026-12-03 ~03:15Z | container exit 137 killed a session's background "release-wait → merge → dispatch Deploy" job; ~20 min release delay | `release-on-push.yml`: a canonical push dispatches Deploy; third watch clock: `next-tick` self-dispatch | REPORTED `REPORT-surge…` §K.3; FACT `51ea7acba`, `release-on-push.yml:1-26` |
| 2026-12-03 | release-02's 12-hour report trigger `trig_01Pi6m…` would fire into the archived first session | re-registered as `trig_01VeqtjiZofxmFGcNqfFcuYF` in the consolidated session; old one disabled | REPORTED `autonomous-engineering/CONSOLIDATION.md` |
| 2026-12-03 | surge report due 04:00Z reached the session at ~04:20Z after the interruption; delivered ~04:35Z | none | REPORTED `REPORT-surge…` header |

## 2. Structural facts

- FACT (`release-on-push.yml:3-10`): "Until 2026-12-03 every Deploy was dispatched by hand, by whoever merged: a
  session ran 'release-wait && merge && dispatch Deploy' as a background process in its own container."
- FACT (`51ea7acba` message): "Brain's production server cannot be that clock: it holds no forge credential and
  forge.ts is read-only by design." The engineering loop's continuity therefore rests on GitHub Actions scheduling
  plus pushes, not on Brain.
- FACT (`engineering-watch.yml:144-147`): the watch now perpetuates itself ("Cancelling this run or disabling the
  workflow stops it; the cron and workflow_run above start it again").
- REPORTED (`coordinator/WORK-RECORD.md` §7–§8): Brain restarts on every Deploy and on every Agents operator-deploy run
  (secret rotation); ~76 deploys a day were cited (`autonomous-engineering/WORK-RECORD.md` §8.1). In-process state
  (capacity fallback, free-lane learned target, report generation) was repeatedly lost or reset by restarts.
- REPORTED (`execution-reliability/release-01.md`): "Continuation depending on one Claude session remaining alive" was
  a known pattern on 2026-12-01; the 2026-12-03 incidents show it still held for releases until `51ea7acba`.
- FACT (`.claude/finish-job/`, `.claude/ralph-loop.local.md`): obligations and the Ralph state are files inside the
  session's container; a scheduled task is bound to one conversation.

## 3. What worked

- REPORTED (`WORK-RECORD.md` §8.5): the first use of `release-on-push` dispatched Deploy 47042802741 with no session
  dispatching it; the new `Postgres (impacted)` check ran on #1562.
- REPORTED (coordinator §8): owner delivery with receipts survived a restart (UNKNOWN → DELIVERED).
- REPORTED (11-02 doc): background tasks armed before a turn ended "were resumed by notifications every time".

## 4. Analysis

- INFERENCE: each continuation mechanism was added after a specific carrier failed (session ends → Ralph; session
  dies → release-on-push; cron dropped → second clock; second clock silent → third clock). Each new carrier is a
  different platform (session hook, scheduled task, GitHub cron, workflow_run, self-dispatch), each with its own failure
  modes and none owned by Brain's own durable rows. The pattern is substitution of carriers, not a single durable owner.
- INFERENCE: self-perpetuating clocks make suspension an active act. The owner's suspension of autonomous engineering
  (`../release-01.md:63-67`) requires disabling a workflow; whether that was done is UNKNOWN from the repository.

## 5. Verdict

**Changed manifestation.** Specific carriers were hardened and some failures stopped (release dispatch). Continuation
still depends on session containers (ledgers, Ralph state, conversation-bound triggers) and on GitHub scheduling, and
the same category ("work stops when its carrier stops") recurred on 2026-12-03 in three separate forms.
