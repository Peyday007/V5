# Idle routines beside 1,192 `NO_SURFACE_SERVES_THIS_PROJECT` intents — root cause and fix

Labels per `../CONVENTIONS.md`. Code citations are at the worktree base `493067d9c` unless marked "after the fix".

## 0. The reading being explained

- REPORTED (`06-production-state/reading-2026-12-03T0712Z.md:26,33,36`): ROUTINES 0 running of 12, "capacity is
  unexplainedly idle"; 1,192 routine intents BLOCKED `NO_SURFACE_SERVES_THIS_PROJECT` "waiting on an operator write",
  96 due; open recovery finding `dispatch_idle_with_executable_work`.

## 1. Immediate cause

- FACT: the router refuses a bin with `NO_SURFACE_SERVES_THIS_PROJECT` when no routable Routine's bound worker holds a
  live membership on the bin's project (`server/services/dispatch/router.ts:699-703`, refusal built at `:866-878`). A
  Routine's project set is the worker's live `project_memberships` (`server/services/dispatch/candidates.ts:880-883`).
  The refusal is classed `OPERATOR` (`router.ts:97`), so the intent is deferred for 6 h + spread
  (`server/services/dispatch/loop.ts:132-153`) and re-armed only by a fleet/routing/membership write
  (`server/repos/bins.ts:4579-4660`).
- REPORTED (`docs/RESEARCH-ROUTING-AND-RUNPOD-2026-11-30.md:20-26`; `objectives/programs/execution-reliability/WORK-RECORD.md:72-80`;
  comments at `server/repos/bins.ts:2015-2022`, `server/services/engineering/watchdog.ts:124-131`): the refused bins are
  the `PLAY_RESEARCH` bins of the thirty planning-evaluation persona projects `planning-evaluation-fm1126b-f01…f30`;
  no Routine's worker is a member of any of them (999 held at 01:46Z, 1,143 at 05:23Z on 12-02, 1,271 at 04:12Z 12-03).
- FACT: Claude routine surfaces do exist and serve projects: the same document reports three routine principals with
  memberships on the owner's goal project that claimed its items 93 times in 24 h (REPORTED,
  `docs/RESEARCH-ROUTING-AND-RUNPOD-2026-11-30.md:15-18`). So the intents are not addressed to a consumer that does not
  exist at all; they are addressed to the routine lane for projects it is (correctly) not authorized on.

## 2. Underlying cause (a code defect, category (a))

- FACT: under brain-only mode (§84) a `PLAY_RESEARCH` bin is claimable — and therefore dispatchable, and therefore gets
  a routine intent — only through the owner-directed exception (§118): `purposeAdmitsSql`
  (`server/repos/bins.ts:1633-1639`) → `ownerDirectedGoalBinSql` (`:1681-1684`) → `ownerDirectedGoalIdsSql`
  (`server/domain/binPurpose.ts:62-70` at base). `DISPATCHABLE_SQL` composes it (`bins.ts:1731`), and the dispatch
  tick creates an intent for every dispatchable bin (`server/services/dispatch/loop.ts:642-644`).
- FACT: since `3eee7672b` (2026-11-25 02:31Z, "Owner-directed goals are read from rows") the owner-directed set is
  *every* live goal with `owner_user_id`, `target_metric` and `target_set_at` set.
- FACT: `scripts/planningEval.ts:104-109` creates every evaluation persona goal with `userId: admin.id` (the one
  enabled Brain administrator — the owner) and `createGoal` sets the target and the owner from it
  (`server/services/goals/decide.ts:156-189`). The persona goals therefore satisfy the §119 row test, although the owner
  directed none of them.
- INFERENCE (from the three FACTs + REPORTED project list): the thirty `fm1126b` persona goals (created 2026-11-26
  06:24Z, `docs/PLANNING-FAILURE-MAP.md:1066`, i.e. after `3eee7672b`) were read as owner-directed. Brain-only mode
  admitted their `PLAY_RESEARCH` bins to the Claude lane; the dispatcher made a routine intent for each; the router
  correctly refused each for lack of a membership. The persona goals keep generating research bins, so the BLOCKED
  count grows (999 → 1,143 → 1,192/1,271). The "operator write" the refusal asks for (a membership grant) is the wrong
  remedy: those bins were never meant for the routine lane (§84/§85 — play research is the free lane's, which already
  serves these projects' work items, `execution-reliability/WORK-RECORD.md:80`).
- FACT: `docs/RESEARCH-ROUTING-AND-RUNPOD-2026-11-30.md:23-24` already stated the mechanism ("Their goals carry an owner
  and a target, so the owner-directed exception admits them") but no change was made to the predicate.

## 3. Previous fixes and why they did not hold (MG-06)

| change | what it did | why the pattern persisted |
|---|---|---|
| `3eee7672b` (11-25) | owner-directed read from rows instead of a hard-coded list | introduced the over-wide set; any admin-owned target goal qualifies (INFERENCE) |
| watchdog exclusions (`watchdog.ts:104-150`, 11-30 → 12-03) | stop counting operator-held / deferred / arriving bins as executable | treats the refusal as a legitimate wait; the intents keep being created and re-asked (REPORTED counts rise) |
| `SCOPE_DEFER_MS` 10 min → 6 h; backstop spread (`loop.ts:132-153`, `90d6e93b0`) | fewer re-asks of operator-held intents | reduces load, not the cause |
| `onlyWithoutIntent` page (`bins.ts:2008-2038`) | the ~1,000 held bins no longer crowd the intent page | stops the starvation of other bins; the held intents remain |
| execution-reliability program (`WORK-RECORD.md:72-80`) | classified the block as "an allocation across objectives — the coordinator's and the owner's choice" | INFERENCE: the premise (that these goals are the owner's objectives competing for routines) was wrong; the coordinator in turn labelled it "an operator write" (`03-corrective-attempts/execution-reliability.md:49-54`). The blocker fell between owners. |

INFERENCE: each earlier change treated the refusal's own remedy text ("grant a membership") as the truth and worked on
its consequences (re-ask rate, idle accounting, page crowding). None asked why a bin no routine may serve was put in the
routine lane at all.

## 4. The fix (implemented)

- `server/domain/binPurpose.ts` (after the fix, `EVALUATION_GOAL_ACTOR_PREFIX` and `ownerDirectedGoalIdsSql`): a goal
  whose `WORKSTREAM_OPENED` event has `actor_ref LIKE 'planning-evaluation:%'` is not owner-directed. The exclusion is
  a `NOT EXISTS` correlated only on the goal row (served by `idx_workstream_events_stream`), so the set remains
  uncorrelated with `bins` and is built once per statement (the 2026-11-24 120 s timeout constraint holds; the existing
  scaled test still passes). No schema change, no migration, no data write: the marker is a row every evaluation goal
  already has (`planningEval.ts` has used `actorRef: planning-evaluation:${run}` since `92c08f1b7`, 2026-11-24).
- `scripts/planningEval.ts`: uses the shared constant, so the writer and the reader cannot drift.
- Consequences, all through existing code: the persona bins stop being `DISPATCHABLE`, no new routine intents are made,
  and `supersedeStaleIntents` (`server/repos/bins.ts:4736`, run every tick) retires the existing PENDING intents as
  `SUPERSEDED`. Their research stays with the free lane (§85), unchanged. Persona `PLAN_REVIEW`/`PLAN_VERIFY` items are
  no longer admitted to routines either (`server/services/bins/brainOnly.ts:91-101` reads the same set) — they were
  unclaimable by routines before (no membership), so nothing executable is lost.
- Test: `tests/brainOnlyMode.test.ts` › "does not treat a planning-evaluation persona goal as owner-directed, so its
  play bins get no routine intent (production 2026-12-03: 1,192 NO_SURFACE_SERVES_THIS_PROJECT)". FACT: it fails with
  the exclusion disabled (the persona bin is admitted) and passes with it; the rest of the file (21 tests) passes.
  `npm run typecheck` clean; `npm run test:impacted` 5 files, 112 tests passed (SQLite); also run: projectRouting, brainUtilization, goalOwnership, freeLane — 117 passed. `npm run test:pg` not run: no Postgres binaries in this environment (UNKNOWN on Postgres; the SQL is a plain `NOT EXISTS` + `LIKE`). Code commit `92d018533`.

## 5. What remains

- UNKNOWN: whether any of the 1,192 intents belong to projects other than the thirty `fm1126b` projects. The reports
  name only those; a residue after deploy would be a different cause.
- UNKNOWN: whether ROUTINES then runs, i.e. whether owner-directed / Brain-improvement bins are executable at that
  moment. The reading lists "waiting 1" for ROUTINES; if executable Brain-improvement work is small, routines will be
  idle *correctly* (§84), and the capacity report must then say "no admitted work", not "unexplainedly idle".
- HYPOTHESIS: the planning review/verify items unclaimed for 600+ minutes include persona goals' items (admitted by the
  same over-wide set, unclaimable for lack of membership). After the fix those read as held by brain-only mode. If the
  owner's own goal's PLAN_REVIEW is among them, that is a separate cause (no bin drives a fire for bin-less items) and
  is not addressed here.
- Not done, deliberately: granting routine workers membership on evaluation projects. §84 reserves routines for Brain
  improvement; spending them on 30 persona goals would need a decision that the evaluation itself is Brain improvement
  and would compete with the owner's goal (`execution-reliability/WORK-RECORD.md:76-79`).

## 6. Verification on production after deploy

1. `dispatch-diagnose.yml` (or `scripts/diagnose-readings.ts:1128`): `SELECT COUNT(DISTINCT d.bin_id) FROM bin_dispatch d
   WHERE d.state = 'PENDING' AND d.last_error_kind = 'NO_SURFACE_SERVES_THIS_PROJECT'` falls from ~1,192 to ~0 within a
   few dispatch ticks of the release (superseded, not fired).
2. `admin brain-only show` / capacity report: the deferred line "N routine dispatch intent(s) BLOCKED on
   NO_SURFACE_SERVES_THIS_PROJECT" disappears; ROUTINES no longer reads "unexplainedly idle" over those bins.
3. For one persona bin: `bin-gates <bin>` reports the purpose as not admitted under brain-only mode (no owner-directed
   link); `admin free-lane show` still reports free-lane submissions for those projects.
4. The recovery finding `dispatch_idle_with_executable_work` closes, or its remaining executable bins are not in a
   `planning-evaluation-*` project.
