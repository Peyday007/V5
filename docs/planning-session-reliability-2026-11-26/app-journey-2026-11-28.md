# App journey on the owner's production goal (2026-11-28)

**Goal:** `wst_5e3a85b8ae854e2a9cc4`, project `prj_22fb4fec295f403a8a22`. The objective is to collect $10,000 within 30 days with $2,000 of capital and minimal owner involvement.

**Production build:** 4435069. It is green on the Postgres suite and deployed.

**Author:** the owner's Claude app session `session_01QF5Tk8zpbfwqLznp77S5Mk`, working through the Brain connector's planning tools. Its principal is `wkr_1cdd82cfb2a54faf8edd`.

## Published result (read back from `brain_planning_state`, 18:05Z)

- **Published revision:** `final.revisionId` is `rev_e3767e8d2798_3a5b2b`, with digest `e3767e8d27982aac9fb4d076` and contract `7801f38caf354459580fec14`.
- **Brain's check:** `currentCheck` names the same revision and digest, with `problems: []`.
- **Independent review:** `final.review` covers revision digest `e3767e8d27982aac9fb4d076`.
  - Verdict: **PASS** at 2026-11-28T18:03:41Z, with no conditions.
  - Reviewer: fleet worker `wkr_1db1193323454ee69bb1/worker-04/…`, a different principal from the author.
- **Summary:** the published plan is the exact revision Brain checked and the independent fleet reviewed.
- **Stance:** CONDITIONAL. It is a capped, paid test of a $999 AI chat-assistant setup for US local service businesses.
  - The test is sold by cold email through the connected Instantly account and fulfilled on Chatbase.
  - It is decided by one $999 payment from 200 contacts by day 10, with stop rules on capacity, spend and cost per client.
  - It needs about 0.5 owner hours on day 1, to activate Stripe.

## The journey

| stage | what happened |
|---|---|
| research | The app filed claims through `brain_planning_research`, and the independent fleet verified them. One delivery claim was verified onto the card. |
| plan | `brain_planning_run_brain` read the 25 openings, and the app submitted revisions. |
| checks → corrections | Brain returned CASH_UNLINKED / STEP_COST_UNRECONCILED on 09:29Z's revision. The cause was the missing `cash.stepId` in the submit schema, fixed in PR #1374. Every later revision had zero problems. |
| independent review | There were four reviews by two fleet principals: REVISE with 4 conditions, REVISE with 3, REVISE with 2, then PASS. The app answered each condition in `answers` and revised. |
| publication | `brain_planning_finalize` published 18:05Z. |

## Notes for the record

- **No action by the owner.** The owner neither switched sessions nor relayed findings between components. The orchestrating session resumed the app session when it was archived and passed on the next instruction.
- **The permission rule.** Every `brain_planning_submit_revision` call raised a permission check with `decision_reason_rule_source: mcpServerPolicy` and `server_policy_ask_only: true`.
  - The owner's connector setting, Always allow, answered each one within seconds of a Claude client attaching to the session (10:20:16, 15:01:10, 18:01:26).
  - With no client attached, the 10:54Z request waited until 15:01Z.
  - Research and run-Brain calls carry identical annotations and raised no such check.
- **Limits.** Nothing was spent, no buyer or supplier was contacted, and no other goal changed.
