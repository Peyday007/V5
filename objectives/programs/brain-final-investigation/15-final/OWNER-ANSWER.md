# Owner answer: Brain final investigation (master packet §78)

Window: 2026-12-03 07:39:38Z → 15:39:38Z. Detail: sections A–N in this folder.

**1. What was actually causing Brain to repeatedly fail?**
- Work produced by one stage had no stage obliged and able to consume it (M1). Three instances today:
  - routine work went to workers that could not take it;
  - finished openings were never handed to planning;
  - non-cash goals were outside every planner.
- Under load, the one shared, small database sheds exactly the stages that move the chains (M3).
- Verification measured proxies and turned unknowns into "no" (M2).

**2. Why did previous attempts to fix those failures repeatedly fail?**
- They fixed the symptom where it surfaced (the refusal, the idle pool, the report line), not the admission or handoff that caused it.
- They were declared done on a component test or a deploy, never on the outcome read back on production.
- A slow, noisy release path (median 99 min merge → live) and parallel sessions meant corrections arrived late, were not measured, and were overtaken.

**3. Were the primary problems technical, architectural, verification-related, reasoning-related or mixed?**
- **Mixed.** Mainly architectural and technical: missing handoffs, cash-only planning, database contention. Verification compounded them. Model reasoning is a real but secondary limit.

**4. What did you actually correct?**
- Seven changes, all live on production:
  1. routing of evaluation work out of the Routine lane;
  2. the owner report stops reporting unknowns as "no";
  3. three opportunity-selection and handoff defects;
  4. the "hours per week" reader;
  5. the hottest database read;
  6. test selection;
  7. the evaluation can now see non-cash plans.
- Also: the suspended engineering workflows, which were still running, are now disabled.

**5. Which corrections were independently demonstrated?**
- On production:
  - **routing:** 1,192 blocked intents → 7; Routines 0 → 4 running;
  - **the owner report:** "UNKNOWN — not computed" replaces "NO / none";
  - **the hours reader:** 5 h/week now kept as weekly;
  - **the suspension:** workflows disabled, read back.
- **Not demonstrated:**
  - the opportunity fixes: the funnel never ran after the deploy;
  - the database read: no visible effect.

**6. Did complete planning task chains work?**
- **No.** 0 of 5 unfamiliar held-out objectives produced a plan in about 8 hours.
- The 3 non-cash ones never reached a planner that ran.
- The 2 cash ones stalled before any opening had a price.

**7. Did complete opportunity task chains work?**
- **No.** Discovery and research produce volume (1,348 openings).
- No opportunity was consumed by a plan: 0 of 55 handoffs in 24 h.

**8. What material failures remain?**
- Non-cash objectives are not planned.
- Chain stages are shed under database pressure.
- Opportunity → plan consumption is zero.
- The release path is noisy.
- Session-dependent continuation (it cost this operation 2 h 20 min).
- Model reasoning errors in commercial construction.
- 684 unsupported claims accepted as fact.

**9. Did the selected approach introduce new failures?**
- **None found.** One release was held 2 h 51 min by a pre-existing timing test, which passes locally. One evaluation read was killed by a deploy.

**10. How much owner intervention was required?**
- **None** during the window.

**11. Is continuing the current approach justified?**
- **Not as it has been run.** Small, verified corrections do reach production without you: three demonstrated today.
- But neither glass ball moved. The binding constraints are an owner-level scope decision and database capacity, not more fixes of the kind made so far.

**12. What is the final verdict?**
- **E: insufficient evidence.** Blocker: database pressure shed every chain stage that would show the corrections moving a chain.
- If those stages run and move, the verdict is **B**. If they run and do not move, it is **C**.

**Decisions only you can make:**
- whether non-cash objectives are in scope for the planner (J1);
- whether evaluation goals may take production capacity from your own goals, which today they share equally;
- whether a stronger paid model may be used for the reasoning role (J6).
