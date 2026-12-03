# Section M: Final viability verdict (§79-M, §75), applying `../13-acceptance/DECISION-STANDARD.md` as written

DRAFT at 12:2xZ. Finalized after the 6 h reading. Any change after this draft is marked with its time.

## The five separate questions (§74)

| | Question | Answer | Evidence |
|---|---|---|---|
| A | Are the objectives technically feasible in principle? | **Yes.** Planning over unfamiliar objectives and opportunity discovery are done by people and by general-purpose agents. Nothing found today makes either impossible. | External practice (`../07-external-references/`). Not answered by Brain's record. |
| B | Can the current architecture support them? | **Opportunity: yes, with corrections. Planning: no, as built.** The implemented planning chain, its reader, research sprint, discovery, main planner and plan review, serves goals whose target is money from priced openings. 3 of 5 unfamiliar objectives received no work at all. | G; J1; gates at `goalSprint.ts:66`, `discovery.ts:119`, `plan.ts:2555`, `planReady.ts:180`, `target.ts:194` |
| C | Can the current development process implement corrections? | **Yes, slowly.** Six corrections went from diagnosis to production in one window with no owner action, and two were demonstrated on production. But merge → live took 2 h 51 min on noise, and the session lost 2 h 20 min to a worker restart. | F, I-1, I-2, L |
| D | Are the available models capable of their assigned reasoning? | **Bounded.** On a fair-condition probe, `gpt-oss-20b` anchored on one product and made basic trade and logistics errors. The fixed exam scored 14/30. Non-cash objectives never reached a model, so this is no evidence about them. | G (probe), REPORTED exam |
| E | Is the operation economically and operationally justified? | Owner involvement in the window: **0**. No new recurring cost. Time from correction to verified outcome: 3 h (F1), 3 h (F4). Neither glass ball produced its outcome. | L, BEFORE-AFTER |

## Verdict rules (§75), applied mechanically

- **A, Demonstrated.** Needs ≥ 3/5 sound plans, an opportunity consumed by planning, and every fix verified. → **0/5 plans, 0 consumed, F2, F3 and F5 not verified. A is not met.**
- **B, Credible, not demonstrated.** Needs all of:
  1. Each chain's first failing point identified with code evidence. → **Met.**
     - Planning, non-cash: the cash-only gates.
     - Planning, cash: research starved under throttling, then model quality.
     - Opportunity: selection and handoff defects, then the throttled funnel.
  2. At least one critical-path fix deployed and read back, showing the chain moved past it. → **Met narrowly.** F4: the planning chain's first stage now reads the weekly hours limit correctly on production. The chain then stops at the next stage.
  3. The remaining path is short and named, with estimates grounded in measured cycles. → **Not met for planning.** The planning glass ball's next failing point (J1) is not a defect in a working chain. It is the absence of a chain for most unfamiliar objectives. It needs a new target representation and six gates lifted, and the existing planner models only money from priced openings. That is a re-scoping of the planner, estimated in days plus 2–4 release cycles, with no measured precedent.
  4. No model ceiling blocking the path, or a named governance choice. → Named: authorize a stronger model for the reasoning role (J6), or accept the bound.
  5. The standard also says: **"Partial technical progress alone does not support A or B."**
  → **B is not met.**
- **C, Replace architecture or process.** Needs either (i) first failing points that sit in mechanisms which cannot be corrected without broad reconstruction, or (ii) corrections that do not reach the execution path, or that regress.
  - (i) holds **for the planning glass ball.** Brain's planning architecture represents "an objective" as a cash target served by commercial openings. Serving unfamiliar objectives (members for a studio, a cloud bill cut, a compliance process) needs a planner that represents those targets. That is reconstruction of the planning chain's scope, not a fix inside it.
  - (ii) does **not** hold. Corrections reached production and two were demonstrated.
  - → **C is met on (i), for planning.**
- **D, Discontinue.** Needs no credible bounded path. There is one for the opportunity chain (J2, J3), and the owner's involvement was zero. → **Not met.**
- **E, Insufficient evidence.** Only for a named blocker. None blocks the verdict. → **Not applicable.**

## Verdict (provisional, pending the 6 h reading)

**C: the current architecture cannot meet the planning glass ball as built; replace that part of it.**
- Narrowly, this means the planning chain's scope: what a goal's target can be, and the planner that serves it.
- It does **not** mean the execution substrate, queue, evidence store or deterministic plan checks. Those worked or were correctable today.
- The opportunity chain, taken alone, would be **B**. It has a named short path (J2, J3), but it was not demonstrated in the window.

---

## Revision at 12:3xZ, after an independent review and the 12:26Z reading

**Independent review (12:2xZ).**
- A subagent was given the decision standard and the evidence files, but not this verdict. It applied the rules and reached **E**, with B second and C third.
- Its factual corrections were applied to the evidence files.

**New evidence (12:26Z).** The objective planner, Brain's existing path for non-cash goals, wrote no reading for any of the three non-cash held-out goals. It is shed under database pressure (`russell/loop.ts:4174`). This weakens C prong (i):
- The non-cash failure is not "no planner exists".
- It is a target-gated main chain, plus a thin planner that is shed under pressure and given no research.
- The corrective path recorded in `../14-operation/objective-reader-and-noncash.md` is three small extensions of `objectivePlan.ts`, not a reconstruction.
- Calling it "broad reconstruction" was this session's overstatement. **Withdrawn.**

**Re-application of the rules:**
- **A:** not met (unchanged).
- **B:** not met.
  - Condition 2 is not met cleanly. F4 is read back, but waternews was not blocked by the hours misread. F1 is read back, but no chain was shown moving because of it. F3, the critical-path fix for the opportunity chain, has no production observation, because the funnel did not run after the deploy.
  - Condition 3 is not met for planning (J1: no measured estimate).
- **C:** prong (i) not established (see above). Prong (ii) not met: corrections reached production, and three were demonstrated (F1, F2, F4).
- **D:** not met.
- **E:** met.
  - **The named blocker:** every critical-path stage that would show a chain moving was shed under database pressure for the whole period after the deploy:
    - the research funnel (no pass since 06:38Z on the $10K goal, 09:09Z on the held-out goals);
    - the objective planner (never ran);
    - the evaluation's own queue read (statement timeout).
  - **Alternatives:** forcing those passes adds load to a saturated production database, which the packet forbids. A local run is not a production read-back.
  - **Removal changes the verdict:**
    - if the funnel and objective passes run and F3 moves openings into planning → B for the opportunity chain;
    - if they run and nothing moves → C prong (ii) for that chain.

**Verdict (12:3xZ, subject to the deadline reading): E, insufficient evidence.**
- The blocker is named: database pressure sheds the chain stages whose movement would demonstrate the corrections.
- E is not reassurance. The blocker is **itself the largest remaining deficiency (J3)**.
- If it persists, the standard's own weighting counts it against continuation: corrections that cannot reach a running path.
