# Engineering connector, engineering-guard hook, preflight / test policy

Scope: `server/domain/engineering.ts` (950 lines), `.claude/hooks/engineering-guard.mjs` (189 lines), the
`brain_engineering_*` MCP tools, `npm run engineering`, CLAUDE.md rules 1–11, migration
`server/db/migrations/099_engineering_evidence.sql` (`engineering_interventions`). Labels per `../CONVENTIONS.md`.

## 1. Problem and why chosen

- FACT (`f9faefb33`, 2026-09-26, "Add the engineering connector: one shared policy for every coding worker"): one
  deterministic policy for every coding session — risk tier, test policy, evidence lookup, duplicate-mechanism check,
  next action, blocker classification.
- REPORTED (hook header, `engineering-guard.mjs:1-25`): the hook enforces only "the two behaviours a prompt kept
  failing to stop": a full suite on an intermediate commit, and a `send_later` check-in under 45 minutes.
- FACT: rule 11 "Decide, don't ask" added 2026-10-30 (`940cf4a80`, #346).

## 2. Implementation record

| item | evidence |
|---|---|
| connector created | FACT `f9faefb33` 2026-09-26 |
| "a push is not a delivery" evidence rule | FACT `137a68711` 2026-09-27 |
| hook's send_later branch unreachable, full-suite regex bypassable (FAC-8, FAC-9), fixed | FACT `dd03c3366` 2026-10-13; header `engineering-guard.mjs:17-24`: the branch compared against `mcp__Claude_Code_Remote__send_later` while the tool was `mcp__claude-code-remote__send_later` |
| commits touching `engineering.ts` | FACT: 9 in total |
| `MECHANISM_OWNERS` (duplicate-mechanism table) | FACT: all 60 lines (`engineering.ts:306-365`) are from `f9faefb33`; never updated |

## 3. What it covers and what it does not

- FACT: the duplicate-mechanism check is a keyword match against a static table of 10 responsibilities
  (`engineering.ts:306-376`), with a free-text `whyExtensionFails` that makes a new mechanism "justified". The table
  does not name failure memory, the instruction referee, the coordinator, the improvement loop, the evolution
  evaluator, `bench/engineering`, Factory's release gate or `.claude/hooks`, all of which were created after it.
- FACT: no hook requires calling `preflight` or `duplicate`; `grep preflight .claude/hooks/*.mjs` returns nothing.
  The only enforced edges are the two in the hook.
- INFERENCE: the engineering watch (`.github/workflows/engineering-watch.yml`) is a periodic scheduler with three
  clocks (cron, `workflow_run` on the Postgres suite, and a self-dispatching `next-tick` job) outside Russell and the
  dispatch loop, which the table names as the scheduler owners. Whether `brain_duplicate_mechanism_check` was called
  for it is UNKNOWN (rows in `engineering_interventions` were not read; production was not queried).

## 4. Rule 3 ("no redundant full suites") and its side effects

- FACT (CLAUDE.md "Checks before you call a change done"): developers run `typecheck` + `test:impacted`; the full
  gate runs once, post-merge, in CI.
- REPORTED (`autonomous-engineering/WORK-RECORD.md` §8.3–8.4): two canonical reds on 2026-12-03 were caused because
  `test:impacted` (a) ignored tests that read a changed file as source text, and (b) runs SQLite only, so a
  Postgres-dependent expectation surfaced only after merge — "twice this release". Each red cost "~50 min Deploy
  cycle" (`REPORT-surge…` §A row 3).
- FACT: fixes `b2125e1c8` (source-text selection) and `552422ea2` / #1562 (pre-merge `Postgres (impacted)` check),
  2026-12-03.
- REPORTED (`failure-prevention/WORK-RECORD.md` Evidence): "The broad `test:impacted` selection (183 files) was
  stopped after 25 min at 3 files on 4 cores". REPORTED (`REPORT-surge…` §K.3): the container restart (exit 137) is
  attributed (DERIVED there) to "a subagent ran a 135-file selection beside Postgres and vitest". The hook refuses
  only a vitest run that names no file; a 135- or 183-file selection passes it.
- INFERENCE: the rule moved verification cost from before merge to after merge. Failures that a pre-merge gate would
  catch became canonical reds that block every session's Deploy (shared release lane), and broad "impacted"
  selections still overloaded containers. The release queue then measured as the largest stage of the engineering
  cycle: 72% of critical path, median 166 min (REPORTED, `REPORT-surge…` §A row 3, Brain's forge reading over 72 h).

## 5. Rule 11 ("Decide, don't ask") in practice

- REPORTED (`factory-delegation-audit-2026-12-02.md`): Factory PRs stalled with "Merging and deploying is a person's
  decision" and FACTORY_PLAN bins "waiting for a person" (WORK-RECORD §1 Factory record: #1434, #1494, #1498, #1504);
  #1558 held as "a person's decision" though the session judged it its own (WORK-RECORD §8.5).
- INFERENCE: rule 11 constrains sessions that read CLAUDE.md; Factory and Brain-side code paths carry their own
  "person's decision" holds, so the rule's intent was not propagated into the executing machinery.

## 6. Production record

- UNKNOWN: count of `engineering_interventions` rows, and whether `preflight` was called by most sessions (not read).
- REPORTED (11-02 doc, "Not causes"): the hook caused "one rule-4 refusal, worked around" in the sessions studied.

## 7. Verdict

**Suppressed / changed manifestation.** The hook's two edges hold (after a 17-day period where one was unreachable).
The policy layer is advisory, its duplicate table is frozen at 2026-09-26, and rule 3 shifted defects to the shared
post-merge lane, where they became cross-session release blockers. Same category recurred (redundant mechanisms,
gate gaps): YES.
