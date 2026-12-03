# Shared coordinator and owner communication (§130)

Scope: `objectives/programs/coordinator/` (release-01 2026-12-01, release-02 2026-12-01/02, intent `INT-COORDINATOR`
v1), `server/domain/coordinator.ts` (1,324 lines), `server/services/coordinator/` (734 lines), `brain_coordinator`,
`brain_owner_notices`, the owner-report scheduled task. Labels per `../CONVENTIONS.md`.

## 1. Problem and why chosen

- REPORTED (`coordinator/release-01.md`): "The owner must not manually shuttle prompts, reconcile conflicting session
  reports, retrieve every audit or repeatedly ask whether work is still running." One coordinator, routing findings,
  following disposition, verifying the workflow advances.
- REPORTED (`release-02.md`): the operations report's capacity numbers contradicted each other ("ROUTINES 0/12",
  "Idle or constrained: none" beside idle warnings, Hermes promising action without tools, an old plan assessment).
- REPORTED (§130, `docs/ARCHITECTURE-RECORD.md:18063-18090`): chosen as a derived view, not a second task database;
  findings route through failure memory.

## 2. What was implemented

| item | evidence |
|---|---|
| coordinator, derived handoffs, findings → failure memory, owner reports | FACT #1480 (`6a2953e27`, 2026-12-01 20:34Z); `c6d633e9f`, `3653fc159` |
| corrections after the independent evaluation; one escalation per episode; inactive-gap escalation bound | REPORTED #1496, #1502, #1505, #1508, #1513, #1523 (`coordinator/WORK-RECORD.md` §7–§9) |
| `brain_owner_latest_report`; `savedUtilization()` fallback in `watchdog.ts` | REPORTED #1490, and a repair made in the scheduling session's module after "No reply" |
| new owner-report conversation and delivery task (the old one had no Brain connector) | REPORTED §5: `trig_01PKTZnLBoLSjZruTHEErMbt` answered "tools aren't available in this session" at 19:16, 20:15, 21:15Z on 12-01; replaced by `session_01QF5Tk69LyLQTvY71zyqeDz` / `trig_0132Uefnherqr3nBMjNioER9` |
| DONE on a referee-judged subject with no verdict refused (DONE_UNREFEREED) | FACT `58b6a3b27` (2026-12-03, autonomous-engineering session) |
| vanished finding is CHECKED, not VERIFIED | FACT `46f23bf8f` (2026-12-03, autonomous-engineering session) |

## 3. Tests and claims

- REPORTED (§4): controlled SYNTHETIC tests on a throwaway database covering ordering, refusals, routing, restart,
  receipts, cadence. An independent evaluation found nine defects (hidden progress, routed findings never closed,
  escalation once per key forever, supervision inside the supervised tick, two competing reports, ineffective 30-min
  cadence); eight repaired, one kept deliberately.

## 4. Production record

- REPORTED (§7–§8): coordinator passes on production (admin runs 46804558585, 46826346970, 46832536901); owner delivery
  verified with receipts; a restart between generation and delivery read UNKNOWN then DELIVERED; one escalation per
  episode after `131712c`. These are real, observed improvements in owner visibility.
- REPORTED (§7 visibility incident): an Agents `operator-deploy` run rotated the Fly secret (`flyctl secrets import`,
  "fresh key every deploy") and restarted the Brain at 01:44:49Z, causing 503s and `source NONE` capacity reads; the
  capacity fallback was process memory. "Still open: … the Agents/operator deploy restarting the Brain on every run by
  rotating its key."
- REPORTED (§7): "Release starvation found while verifying: production served e4c6e36 from 01:36 … Deploys of 6a2953e,
  8962967, 408fe90 and ccc08c3 were each superseded by a newer merge before reaching Fly; 6031af5 was refused …
  #1480 … #1486 and #1487–#1492 were merged but not released."
- REPORTED (§7): a finding routed to the scheduling session at 02:27Z got "No reply"; the defect reproduced and the
  coordinator session repaired it in the other owner's module. INFERENCE: routing between sessions has no delivery
  guarantee; the coordinator's "route to owner" degrades to "do it yourself".
- REPORTED (§8, 07:25Z): coordinator reading "FREE_LANE idle 0 / waiting 5,325 'busy, not starved'" while the direct
  reading shows the lane "held by database contention". INFERENCE: the coordinator's classification treats a lane
  throttled by the dominant bottleneck as healthy.
- REPORTED (§8–§9): planning glass ball "no active executor; 1,004 [later 1,144, 1,154] routine intents BLOCKED on
  NO_SURFACE_SERVES_THIS_PROJECT — next transition: an operator write". REPORTED (`autonomous-engineering/
  REPORT-surge-2026-12-03T0400Z.md` §B): on 2026-12-03 04:12Z, 1,271 intents still blocked on the same cause.
  INFERENCE: the coordinator correctly named the blocker and escalated it, and the blocker persisted >24 h; reporting
  was fixed, the underlying handoff was not.
- REPORTED (§9): "Not demonstrated / unverified: a planning goal of the glass ball advancing to a new revision end to
  end (the routine surface is blocked); a 30-minute cadence in use … the scheduler refuses sub-hour crons."
- REPORTED (`autonomous-engineering/CONSOLIDATION-AUDIT-2026-12-03.md` §9; `AUDIT-consolidation…` §9): two
  autonomous-engineering sessions kept "separate report streams" and contradictory statuses (the watch "runs the loop
  unattended" vs "not demonstrated") on 2026-12-03, two days after the coordinator was built to prevent exactly that.

## 5. Verdict

**Changed manifestation.** Owner-facing visibility measurably improved (receipts, one escalation per episode, labelled
stale readings — REPORTED with run ids). The coordinator does not cause work to advance: the planning glass ball's
executor blockage, DB contention and release starvation all persisted while correctly reported. Conflicting session
reports recurred at the session level, which the coordinator does not govern. Introduced: a second VERIFIED
definition (vanish-as-verified) that another program reversed within ~29 h.
