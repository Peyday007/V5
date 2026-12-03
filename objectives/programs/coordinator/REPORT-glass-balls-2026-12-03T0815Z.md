# Glass-ball progress report: 2026-12-03, 08:15 UTC

This is the first report after the owner's "IMMEDIATE STRATEGIC PRIORITY CHANGE" (about 06:55 UTC). It replaces the autonomous-engineering reporting focus and is the delivery of the 08:15 report obligation.

Labels:
- [FACT] read from production or the repository;
- [DERIVED] a conclusion from facts;
- [UNKNOWN] not established.

## PLANNING GLASS BALL

**Demonstrated (existing evidence, `objectives/programs/planning-system/WORK-RECORD.md`):**
- [FACT] The deterministic structural checks catch injected defects much better than before:
  - 67 of 87 injected defects escaped before the release-04 repair; 11 escape now.
  - Ten new check codes cover these defects: SCHEDULE_CONFLICT, CAPACITY_SHORT, COMMITMENT_WITHOUT_STOP, ESTIMATE_AS_EVIDENCE, EVIDENCE_NOT_YET_OBSERVED, and five repaired matchers.
  - Every injected case is a permanent regression test.
- [FACT] On 12-02, three fresh, unfamiliar objectives went through the real production path. That run exposed six defects in the objective-to-plan path, and all six are repaired and live:
  - revenue misread as a capital ceiling;
  - lost limits;
  - starter goals recorded as failures;
  - no "construct the first plan" action;
  - "no more than $300" misread as a negation;
  - a CI timeout.

**Actual plans on production now (read 07:10 UTC):**
- **Grant-writing starter goal (`wst_ac38f085…`):** a first revision exists (`rev_0c9349b551d1_2c2203`, 06:47 UTC).
  - [FACT] Its substance is sound:
    - it preserves the exact objective;
    - it uses published price evidence ($500–$2,000 per proposal) and Upwork demand;
    - it complies with the GPA ethics ban on percentage pay;
    - it compares three alternatives with stated reasons;
    - it names its unknowns (bids to first hire: UNKNOWN; delivery hours: ASSUMED);
    - it sets explicit stop rules ($100 spent with no hire, or 30 bids with no interview).
  - [FACT] The checker correctly refused it:
    - The Upwork fee is booked on day 28, while the receipt settles on day 33, so cash dips to −$102. The fee is in fact deducted from the receipt.
    - The decisive unknowns CONVERSION and FULFILMENT are named but not marked missing in a chain.
    - There is no conversion threshold.
    - No route was admitted.
  - [DERIVED] These are genuine structural defects the plan's author must repair. The mechanical gate worked. **The plan is not yet accepted.**
- **The other two fresh goals (`wst_b3f29a77…`, `wst_df34a137…`):**
  - [FACT] No revision. Their "construct the first plan" items (`wki_0d7faf53…`, `wki_f2d8e468…`) have been QUEUED since 12-02 15:32–15:41 UTC, with 0 attempts, about 16 hours.
  - [FACT] Meanwhile Claude routines show 1 active against a target of 12 (`routines trace`, admin run 47054599582).
  - [DERIVED] This is the current planning blocker: planning work for unfamiliar objectives waits while planning-capable capacity is idle.

**Material deficiencies:**
1. Queued planning work does not reach the idle routines (above).
2. A plan's author still makes repairable structural errors that only the gate catches. The cash timing of fees and the decisive unknowns are the recurring ones.
3. [UNKNOWN] Whether the three judgment-only defect classes (UI-3, UI-4, SA-3) are caught by the independent reviewer on a real revision. No seeded case has been run yet.

**Current corrective work (rule 4A: it directly blocks planning).**
- [FACT] Cause found: brain-only mode hands a goal's planning work to a routine only when the goal is "owner-directed". `ownerDirectedGoalIdsSql` (`server/domain/binPurpose.ts`) requires an owner user **and a numeric target**.
- [FACT] The fresh starter goals have neither. #1518 queued their "construct the first plan" work, but the dispatch rule can never hand it to anyone.
- [FACT] This is the same failure as PLAN-REVIEW-DISPATCH-001 on 11-30, which was patched by hard-coding one goal id.
- Repair in progress: admit a live goal's planning work, and only its planning work, regardless of target, with a regression test that fails on the old code. A targetless goal's research packets stay restricted.

**Verified improvements this period:** none new on production since 12-02 (the six repairs above).

**Next meaningful outcome:** both fresh goals get a first revision through the real path, and the grant-writing revision is repaired to a check-clean state, then put to the independent reviewer.

## OPPORTUNITY GLASS BALL

**Demonstrated (`objectives/programs/research-system/ASSESSMENT-2026-12-02.md`, production inventory):**
- [FACT] 2,611 unique openings across 831 industry labels.
- [FACT] 78 have the core chain (payer, offer and price, fulfilment, payment) on evidence. 66 have demand, price, costs and acquisition on evidence. **31** are strictly plan-ready.
- [FACT] 1 is READY (Campo Brokers), and the planner deferred it as exploratory. **0** are executing. **0** are combined with another opening.
- [FACT] 849 accepted claims per 24 h.

**Commercially useful findings (strongest, from the assessment):**
- Philadelphia lead-safe certification booking: a city mandate; 6,053 certificates in 3 months; a named fulfiller; $79–$99.
- Done-for-you email campaigns for small Shopify stores: $1,000.
- A weekly building-permit report for sub-trades: $99/month.
- IFTA fuel-tax filing from ELD data: $99/quarter, due 31 Jan 2027.
- Google Business Profile optimisation.

**Quality and depth of verification:**
- [FACT] 65% of openings come from Brain's own hypotheses, unsourced at creation.
- [FACT] Claims need a source URL, and the gate refuses unsourced claims.
- [FACT] Decision-changing output per day is **not measured** (E1).

**Material deficiencies (ranked by direct impact, all still open on the canonical branch):**
- **A2:** research money and slots go to expired and rejected openings. The top 5 questions on the $10K goal were on expired openings.
- **A1:** question values tie (one constant cost, the same maximum regret), so prioritisation is arbitrary.
- **A3:** the question tier funded first has the lowest measured decision impact (15% against 75%).
- **D1:** launches cannot fill idle capacity.
- **E1:** progress is measured as repairs, not as research that changed a decision.
- [DERIVED] "Are we discovering better opportunities than days ago?" The answer was **no measurable improvement** on 12-02, and nothing on the research side has shipped since.

**Current corrective work:**
1. **A2 repaired (commit ea5b2f3, in PR #1565, not yet on production).**
   - [FACT] Root cause: the live set never filtered by `expires_at`, and `byValue` counted a past close date (negative days) as the *most* urgent window. The report also read every goal's decisions, while the funnel read only this goal's.
   - Fix: closed openings leave the live set, a closed window has no deadline, and the report and funnel share one decision scope. No rows are deleted.
   - Two regression tests fail on the old code. 264 existing tests pass.
2. **A1 not repaired, deliberately.**
   - [FACT] No row records a close rate, and nothing links research minutes to a question's lane, so cost is `null` for every question.
   - [DERIVED] Breaking the ties needs a design decision on where close rate and per-lane cost come from. A constant prior would push research away from small repeatable openings (§81).
3. **The research-round treadmill:** goal rounds were retired after 6 h while their idea only waited in the launch queue, so rounds closed ABANDONED without reporting. 129 + 33 rounds in 7 days on two goals. The fix is in PR #1565. Its first gate run hit the 30-minute job limit with every test passing; the limit is now 60 minutes and the gate is re-running.

**Verified improvements this period:** none yet on production.

**Next meaningful outcome:** after A2 ships, the production `research report` shows no open question on an opening with a current REJECT or a past close date, and the top-10 question values are distinct.

## SUPPORTING INFRASTRUCTURE (only what blocks a glass ball or an essential safeguard)

| deficiency | glass ball affected | evidence | correction | expected effect |
|---|---|---|---|---|
| Database saturation | Both | [FACT] the free lane is held "Brain database saturated" (24 running against a target of 12; 5,588 waiting; 10 accepted in the last hour). Production reads of planning and research state time out at 60 s | PR #1565: a verification check re-read leases for every candidate on every take, 132 of 162 statements per take, measured locally; now −81% | More research items accepted per hour; planning and research state readable again |
| Planning items not reaching idle routines | Planning | above | diagnosis in progress | Fresh objectives get plans |
| Canonical red from my own change (fe20995) | Release safety | Postgres suite 47042760993 | Fixed in #1564 (4ddded9). The selector gap that let it through is fixed in #1565 | — |

## SUSPENDED WORK

- **Suspended:**
  - the autonomous engineering incubation (releases 01–03);
  - the engineering surge;
  - general infrastructure hardening.
- **Preserved:** every record, requirement and piece of evidence, in `objectives/programs/autonomous-engineering/` (exact state in `CONSOLIDATION.md`, "SUSPENDED").
- **Kept running** (existing safeguards, not expansion):
  - the engineering watch and ablation;
  - release-on-push;
  - the pre-merge Postgres check.
- **In-flight settlement:**
  - #1565 is merging, because it carries the database and research-round fixes.
  - The survey-memory investigation was stopped; its partial branch is kept, unverified.
  - Factory #1558 and #1559 are left as they were.
- **Redirected:** this session, and its parallel worker slots, now work on the glass balls (A2/A1 opportunity prioritisation; planning dispatch).

## OWNER ACTIONS (only what needs your hands)

- **The "GB-Plan" session (`session_01QF5Tk4m2X47Pop69aLbtXh`) is waiting on a permission prompt** ("Brain Planning Submit Revision"). It is the author of the grant-writing revision. Approving it lets it submit the repaired revision.
- **The grant-writing plan's execution needs CONTACT_BUYER authority** (an Upwork account and bidding). This is not needed for planning quality, only for execution.
- **Goal `wst_5e3a85b8…` has six open requests to raise its research deadline ceiling.**
