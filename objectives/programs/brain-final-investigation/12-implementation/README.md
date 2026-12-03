# Section F: Corrective implementation (bounded operation, 2026-12-03)

All the fixes merged to `production` in **PR #1569 → `dacae7bf2`** at 08:18Z. Each fix:
- targets an established cause, with code evidence;
- has a test that fails without the fix (shown by reverting it);
- reuses existing mechanisms: no new service, queue, supervisor or table, and no migration.

Detail and history for each fix are in the linked `14-operation/*.md` file.

| # | Problem (production) | Established cause | Implementation | Files | Verification before merge | Deploy | Production outcome |
|---|---|---|---|---|---|---|---|
| F1 | ROUTINES 0 of 12 "unexplainedly idle" beside 1,192 intents blocked `NO_SURFACE_SERVES_THIS_PROJECT` | Since `3eee7672b`, every goal with an owner and a target counts as owner-directed. Evaluation persona goals are created in the administrator's name, so their play-research bins entered the Claude lane. The router correctly refused them because no routine worker is a project member. Earlier fixes treated the refusal, not the admission. | Exclude goals opened by the `planning-evaluation:` actor (a row, not a guess) | `server/domain/binPurpose.ts`, `scripts/planningEval.ts`, `tests/brainOnlyMode.test.ts` | Test fails without the fix | see `## Read-backs` | see `## Read-backs` |
| F2 | 11:00Z report (old code), 26 sections unread: "TOP 3 BOTTLENECKS: None the rows identify"; "MORE RESEARCH CAPACITY: NO"; "MORE AGENTS: NO" | 12:00Z report (first by the new code, recorded 12:21Z), 35 sections unread: "TOP 3 BOTTLENECKS: Ranking incomplete — not computed: its inputs were not read this hour (report goal, plan reading, …)"; MORE AGENTS / GPU / RESEARCH CAPACITY / FINANCIAL CAPITAL all "UNKNOWN — not computed: its inputs were not read" | **Demonstrated on production.** One conclusion still prints NO: "STRONGER MODEL: NO", which derives from Hermes' run failures, and those were read. |
| F3 | Identical research decision values (e.g. 3,480,133.724); closed openings funded first; evidence-complete openings never reaching planning | Openings outside the allocation were scored on the whole set's spread. The funding order put any window under one day first, including windows already closed, read with a separate date parser. Evidence-complete openings with no open question were deferred. The handoff ignored a payer held as a card fact. | Known price bounds the value; closed windows rejected as EXPIRED; evidence-complete openings handed to planning; card-fact payer accepted | `server/domain/researchFunnel.ts`, `server/services/research/researchOperation.ts`, `tests/researchFunnelOpportunityChain.test.ts` | 6 of 7 cases fail without the fix | | |
| F4 | "at most 5 hours of owner time per week" read as 5 hours in total | The pattern allowed one word between "of" and "per week" (`intent.ts:670`) | Allow 1–3 words. The evaluation printout now shows recurring, metric and weekly hours. | `server/services/goals/intent.ts`, `scripts/planningEval.ts`, `tests/objectiveScope.test.ts` | Fails without the fix (5 / null) | | |
| F5 | The owner report's read budget ran out on 26 sections at 10:00Z and at 11:00Z | 12:00Z: **35** sections unread, and the report was recorded 21 min after the hour (11:04Z the hour before). Capacity at 12:06Z: "Brain database saturated"; free-lane GPU 14/16 "holding until [connections] free up". | **No production improvement visible.** Database pressure was higher after the deploy than before. F5's effect cannot be separated from load (the free lane went from 4 to 16 running). |
| F6 | #1562 broke an unselected test; production went 2 h 17 min without a release | `test-impacted.mjs:155` only detected text reads under five directories | Select tests that read root-level files as text (`4c66d3172` from #1565) | `scripts/test-impacted.mjs`, `tests/testingWorkflow.test.ts` | Its own test | | |
| F7 | Suspended autonomous engineering still executing (engineering watch ticking, using the shared GPU) | Suspension was an instruction, not enforced | `engineering-watch.yml` and `engineering-incubation.yml` disabled through the GitHub API (reversible) | GitHub workflow state | `state: disabled_manually` read back 07:5x | n/a | **Done**: the workflows show `disabled_manually` |

Not changed, by decision: the survey claim checker (B in `14-operation/verification-defects.md`).
- A real fix needs file-reading tools for the survey model, which changes cost and scheduling.
- The incubation it serves is suspended.

## Read-backs

**Release path, FACT.**
- `dacae7bf2` (08:18Z) was superseded within 15 s by another session's merge, `6c673655a` (#1553, Factory release).
- That Deploy failed: the Postgres suite timed out on `tests/airynDurability.test.ts` (36 s against a 30 s limit, shard 1/8).
- The same test passes on local Postgres in 20.5 s at `6c673655a` and in 18.8 s at `82ec9a164`, the commit before the fix merge. So the failure is noise, not a regression.
- Recovery, with no test skipped and no timeout changed:
  - failed shard re-run at 10:4xZ: green;
  - Deploy gate job re-run: green;
  - **live about 11:09Z.**
- Merge to live took **2 h 51 min**. About 2 h 20 min of that was lost because this session's worker restarted at about 08:22Z and nothing woke it until the 3h trigger. That is M8 observed on the operation itself.

**Read-backs on production, 11:12–11:15Z** (`brain_operator_capacity`; the "before" figures are from `../06-production-state/reading-2026-12-03T0712Z.md`):

| Fix | Before | After | Verdict |
|---|---|---|---|
| F1 | ROUTINES 0 running of 12; **1,192** intents BLOCKED `NO_SURFACE_SERVES_THIS_PROJECT` | ROUTINES **4 running** of 12, 0 waiting; **7** intents `NO_SURFACE…` | **Demonstrated on production.** The stuck routine queue is gone. The remaining 7 are not evaluation bins (UNKNOWN which projects). |
| F2 | 11:00Z report, generated by the old code before the deploy: "TOP 3 BOTTLENECKS: None the rows identify" and "MORE RESEARCH CAPACITY: NO" while 26 sections were unread. That reproduces the defect. | the 12:00Z report is the first generated by the new code | see below |
| F3 | | | see below |
| F4 | "at most 5 hours of owner time per week" read as `hours ≤ 5` total (07:45Z) | the same sentence reads as `hours<=64 (5/week) recurring=MONTHLY` (11:20Z; throwaway goal created, then retired) | **Demonstrated on production.** |
| F5 | The owner report's read budget ran out on 26 sections at 10:00Z and at 11:00Z | | see below |
| F6 | | | Takes effect at the next test selection. No production read-back exists for it. |

**F3 at 11:16Z (`brain_research_report`, $10K goal `wst_5e3a85b8…`): not yet readable.**
- The latest research-funnel pass is **06:38:57Z**, from before the deploy. There have been 20 passes in total and **none in 4 h 38 min**.
- The two questions listed as being researched still carry one identical decision value (1,104,560.454). That is the old code.
- Other figures from that pass:
  - `ready` 1 (`cop_6ec9dafa…`, EXPLORATORY);
  - funnel shape WAIT 511 / DEFER 21 / REJECT 29;
  - decision-ready rate 0.14 per day over 7 days.
- The failure memory records the database "SHEDDING since 10:54Z" and `PRESSURE_DEFERRAL` (M3). The funnel pass is optional work, deferred under pressure (§63).
- **So the opportunity chain was stalled at its scoring stage for most of this window, independent of any fix.**

**Other production facts from the same reading:**
- **Non-cash goals:** three ACTIVE starter-plan goals on the main project ("bookkeeping clean-up", "grant-writing", "lab equipment resale") show `NOTHING_LINKED: no work is linked to this goal`. This is the M5 gate seen in production.
- **Opportunity consumption:** of 55 handoffs checked in 24 h, 0 were consumed and 55 were "not owed".
- **Free lane:** 5,631 items waiting, 4 slots.
- **Research:** 387 launchable ideas are held because the free lane is backing up.
