# Opportunity chain: the first deterministic defects between evidence and planning

Investigated 2026-12-03 in a worktree at base `493067d9c`; fixed in `a51998d19` (not pushed, not deployed). No
production query was made and no workflow was dispatched. Labels follow `../CONVENTIONS.md`. Line numbers marked
"base" are at `493067d9c`; "fixed" are at `a51998d19`. Paths are under `server/` unless stated.

Sources read first: `../05-task-chains/opportunity-chain.md` (S3, S9, H4, H5, H22), `../01-history/opportunity-glass-ball.md`,
`objectives/programs/research-system/ASSESSMENT-2026-12-02.md` (§4, §8, A1, A2, F5).

Test: `tests/researchFunnelOpportunityChain.test.ts` (7 cases: 5 pure, 2 on real services and a fresh database).
With the server changes reverted, 6 of 7 fail (FACT, run in the worktree); the seventh is a guard that a SUPPORTED
opening with a decisive open question is still researched. Reverting only the payer-fact clause makes the
real-services handoff case fail with `expected [] to include 'cop_…'` (FACT). `npm run typecheck` passes;
`npm run test:impacted` 12 files, 157 tests passed (FACT). `npm run test:pg` was not run (no persistence change;
the new reads are plain SQL already used on both backends: INFERENCE).

---

## Which defect is first

The chain from an evidence-backed opening to planning is: funnel inputs (`funnelInputs`) → funnel decision
(`runFunnel`) → `handoffTransition` → `RESEARCH_FUNNEL_PASS.ready` → `handedOpenings` / `recordHandoffDecisions`
(`services/planning/sessionPlanning.ts:2422`, `:2437`). FACT (code).

**The first material defect on that path is D3** (an opening whose core chain is established and has nothing left
to ask is deferred, never READY). D1 and D2 sit earlier in the chain (which question gets capacity) and decide
*what research is done*, not whether finished research reaches planning. All three were fixed because each is a
local, reversible change. INFERENCE (rests on the code path above).

---

## D1. Every question outside the plan's allocation got the same decision value (A1) — CONFIRMED, partly fixed

**REPORTED:** 3,480,133.724 on every listed Detroit question (run 46810485522); 1,217,906.267 on four of the top
five $10K questions (run 46810355214) (`ASSESSMENT-2026-12-02.md:184-188`).

**Immediate cause (FACT, base code).** `decisionValue = regret × (1 + reusedBy) / cost` (`domain/researchFunnel.ts:210`,
base). For a question on an opening outside the plan's allocation, all three factors are the same for every such
question:
- **regret**: the opening's value is `{low: null, high: price}` (`services/research/researchOperation.ts:507`, base),
  and `regretOf` returned the set's `spread` whenever either bound was null (`domain/researchFunnel.ts:191`, base) —
  the opening's own known upper bound was discarded.
- **cost**: every question is built with `costMinutes: null` (`researchOperation.ts:518`, `:545`, base), so
  `questionCost` falls to the median for all (`researchFunnel.ts:199`, base).
- **reuse**: `reusedBy` counts open needs whose wording matches after quoted text is stripped
  (`researchOperation.ts:479`, base). Need texts are templates such as `${field.label} for "${title}"`
  (`services/cash/operate.ts:864`), so every question of one template on any opening gets the same count.

INFERENCE: the Detroit figure is `spread × (1 + n) / median` for one template's questions; which `n` and median
produced exactly 3,480,133.724 is UNKNOWN without the production rows.

**Underlying cause.** A lower bound exists only for openings the latest plan reading allocated funds to
(`boundsFromReading`, `researchOperation.ts:157`; `allocationSummary` keeps `level > 0`,
`services/goals/allocationReading.ts:145`). Nothing measures cost per question. FACT (code).

**History (git log -S).** `return spread;`, `costMinutes: null, resolves: resolvesOf(x)` and the quote-stripping
shape all entered in `7c6ad4439` (#1411, 2026-11-30, the decision-value funnel). Unchanged until `a51998d19`. FACT.

**Fix (`a51998d19`).** `regretOf` (`domain/researchFunnel.ts:200`, fixed): with the upper bound known and the lower
unknown, regret is `min(spread, max(0, high − cut))` — the most the opening could be worth above the cut, which is
what the function's own comment says the spread stands for. A wholly unbounded opening keeps `spread` (never zero,
never infinite).

**Test.** "A1: … valued by that bound, not by the whole set's spread" (three priced openings get three ordered
values; the unpriced one keeps the spread) and "capacity funds the opening an answer could matter most for, not the
lowest id among ties". Both fail on the base code (`expected 1 to be 3`; `expected 'WAIT' to be 'ADVANCE'`). FACT.

**What remains.**
- Cost is still the median for every question. Questions on unpriced openings, or on openings with the same price,
  still tie. A per-question cost needs a measurement that does not exist (the assessment proposes lane history). FACT
  (code) / not fixed.
- HYPOTHESIS: the template reuse count overstates reuse for payer and price questions (an answer about one opening's
  payer does not answer another's) but is right for shared questions such as one processor's payout timing
  (assessment H-2). It was not changed: which effect dominates is UNKNOWN.
- A price per sale stands in for "net value over the horizon" (`researchOperation.ts:507`, base). This makes a cheap
  repeatable offer look small. That choice predates this fix. Its effect on ranking is UNKNOWN.

**Production reading that would show it worked.** On the next `RESEARCH_FUNNEL_PASS` for the Detroit persona goal and
the $10K goal after deploy, `detail.advanced[].decisionValue` takes at least 8 distinct values in the top 10 where the
openings carry different prices. `research report` no longer shows one value on every listed question.

---

## D2. Expired openings were funded first (A2) — CONFIRMED, fixed

**REPORTED:** the five highest-valued $10K questions were on openings already rejected EXPIRED (top 3,805,957, a
St. Louis bid). The Texas lot J12/J18 auction closed 2026-10-29, yet the funnel took it up again 21 times from 11-30 to
12-02 (`ASSESSMENT-2026-12-02.md:189-193`, `:217`).

**Immediate cause (FACT, base code).**
- The live set is `['DISCOVERED','EVIDENCE_CARD','READY']` (`researchOperation.ts:37`). A closed window leaves it only
  when **this goal's** screen decision is REJECT (`fit` from `cash_decisions`, `:509`, base). The screen's first rule
  is EXPIRED (`services/cash/screen.ts:84-85`), but a goal's decision may not exist yet: the screen is capped per
  tick (`services/cash/decisions.ts:233` `decisionOrder`, `:268` `pastCap`).
- `byValue` put any window `≤ 1` day first, so a negative `closesInDays` (already closed) sorted ahead of everything
  (`researchFunnel.ts:298-303`, base).
- `closesInDays` was `Date.parse(expiresAt)` (`researchOperation.ts:549`, base). A date-only value then closes at
  the *start* of its UTC day. `closingInstant` (`services/cash/worthResearching.ts:93`, `e94c70a29`, 2026-11-12)
  declares itself "the one reader … Every caller reads it here" and closes at the *end* of the day. The funnel
  bypassed it.

**Underlying cause.** The funnel did not apply a rule the screen applies first. It relied on a per-goal decision that
is capped and can lag. INFERENCE (rests on the code above).

**History.** `byValue` and the `Date.parse` line came from `7c6ad4439` (#1411, 2026-11-30). FACT (git log -S).

**Fix (`a51998d19`).** `runFunnel` rejects a candidate with `closesInDays < 0` as `REJECT` reason `EXPIRED` before
any other decision except UNFIT (`domain/researchFunnel.ts:246`, fixed). `byValue` treats only windows in `[0, 1]`
days as closing soon (`:323-330`, fixed). `funnelInputs` reads the date through `closingInstant` (`researchOperation.ts:573`,
fixed). `'EXPIRED'` is added to the REJECT reasons; `auditSample` already samples by reason, so expired rejections can be
audited.

**Test.** "A2: rejects an opening whose closing date has passed and funds a still-open one, soonest first"; the
real-services case checks that the pass records the rejection ("window closed") and does not advance it; "an ISO date
closes at the end of its UTC day". All fail on the base code. FACT.

**What remains.** Research already queued or running on expired openings (open fragments, packets) is not cancelled by
this change; whether `releaseUnworthyResearch` (`services/cash/retireListings.ts`) withdraws it is UNKNOWN. A
mis-dated `expires_at` now rejects in the funnel. A re-dated source reopens it through the existing
reconsideration and audit paths. INFERENCE.

**Production reading.** In passes after deploy, no `detail.advanced[].id` belongs to an opening whose `expires_at`
(read through `closingInstant`) is before the pass's `at`. `detail.rejected[]` carries "window closed … day(s) ago" for
the Texas lots and the St. Louis bid.

---

## D3. Evidence-supported openings never reached planning (F5) — CONFIRMED for one mechanism, fixed; count effect UNKNOWN

**REPORTED:** 78 openings with an evidence-backed core chain (inventory, after #1510), 1 handed over, 0 adopted
(`ASSESSMENT-2026-12-02.md:357-372`). The brief's "~67 of 68" is a different reading of the same gap. The assessment
gives 78 core-chain and 66 with demand, price, costs and acquisition. Which count the brief used is UNKNOWN.

**Who consumes, and the gate (FACT, code).** Planning reads only `RESEARCH_FUNNEL_PASS.detail.ready`
(`sessionPlanning.ts:2422-2430`). An opening is READY in `runFunnel` only when:
1. its state is READY/EXECUTING/… (`stage READY_FOR_PLANNING`, `researchFunnel.ts:233`, base). That state is set only by
   `markReady`, which requires the cash tier READY_TO_TEST or QUALIFIED (`services/cash/opportunities.ts:425-470`). That
   is a fuller execution check (eligibility, acquisition, fees, exposure) than the core chain. Or
2. `information === 'PROMISING'` with no decisive question (`researchFunnel.ts:269`, base). PROMISING needs **both**
   bounds (`informationOf`, `:176`), and the lower bound comes only from the plan's allocation (D1, underlying cause).

**Immediate cause.** An opening outside the allocation, with its payer and price known (so no question is proposed,
`researchOperation.ts:528`, base) and no open need, falls to `DEFER NO_DECISIVE_QUESTION` — "no open question can move
it across the cut" (`researchFunnel.ts:273-279`, base). This happens even when there is no cut. Research says
nothing is left to ask, and planning never sees it. The opening stays there until `markReady`'s tier passes. A second
block sat behind it: `handoffTransition` withheld any opening whose `payer` **column** was blank
(`researchOperation.ts:976`, base). A payer answered by a gated claim is written as a card fact beside a blank column.
The engine card's own comment says so (`services/cash/engineCard.ts:395-405`). FACT.

**Underlying cause.** Readiness for *planning* was tied to readiness for an *execution test* (`markReady`) or to a
bound that only planning produces. The two-stage definition in `domain/openingReadiness.ts:1-14` (EXPLORATORY may
enter planning; SUPPORTED when every core link is established) was used to label handoffs but not to make them.
INFERENCE.

**History.** The DEFER branch is from `7c6ad4439` (#1411, 2026-11-30). The payer-column check is from `c1086a287`
(#1477, 2026-12-01). `readinessStage` is from release 04 (#1486, `89629678c`). FACT (git log -S).

**Fix (`a51998d19`).**
- `funnelInputs` reads each live opening's core chain from `cash_card_facts` alone (`readinessStage` over EVIDENCE and
  PERSON facts; RECOMMENDATION stays an estimate; the offer, Brain's own choice, may come from `offer_scope`). The
  same query that already read the proposable fields serves both (`researchOperation.ts:487-512`, fixed;
  `core: coreOf(o)` `:590`). This is **stricter** than the engine card, which counts an unsourced column as FACT
  (`engineCard.ts:364-366`).
- `runFunnel` returns READY instead of DEFER when there is no live question, the core chain is SUPPORTED, and the
  opening's upper bound is not below the cut (`researchFunnel.ts:292-297`, fixed). An opening that still has a
  decisive question keeps being researched.
- `handoffTransition` accepts a non-RECOMMENDATION `payer` card fact as a payer (`researchOperation.ts:996-1008`,
  fixed). The mechanism check, the referee's RESEARCH_HANDOFF gate and the stage label are unchanged.

No evidence requirement was relaxed. The new READY path requires four core links established by a source or a
person, a higher bar than the existing state-READY path, which hands over EXPLORATORY openings (Campo).

**Test.** "F5: is READY when its core chain is SUPPORTED; an exploratory one with nothing to ask is still deferred",
plus the real-services case: an EVIDENCE_CARD opening with EVIDENCE facts for payer (column blank), price, fulfilment
and payment is handed over at stage SUPPORTED. The same chain with the price as a RECOMMENDATION is not handed over.
Fails on the base code. FACT.

**What remains.**
- How many of the 77/67 stranded openings have **no** open need is UNKNOWN. Any opening with an open need on any link
  (costs, acquisition, …) still WAITs or ADVANCEs and becomes READY only when those needs close. D1's remaining
  cost tie and the 9-per-pass advance cap (REPORTED) govern how fast that happens.
- The inventory's "core chain" (`services/research/inventory.ts:36-41`) is looser than `readinessStage`. It counts
  `paymentTerms` and `price_cents`, and it does not require an offer. So the fix may hand over fewer than 77. FACT
  (code) / UNKNOWN (count).
- Adoption (H24, 0 ADOPTED), DEFERRED openings re-handed every pass (H23; `recordHandoffDecisions` is idempotent,
  `sessionPlanning.ts:2481-2488`, so this adds no duplicate decisions), and combination (H25) are untouched.
- #1510 (`84a32549e`) changed only the inventory's field mapping (`buyingEvidence`, `buyerVolume`, `access`,
  `directCosts`, `requiredCapital`). The decision code (`validation.ts`, `engineCard.ts`, `tier.ts`, `answers.ts`)
  already uses those names (FACT, grep). The #1510 defect was a measurement defect. It changed the reported counts,
  not what Brain did.

**Production reading.** After deploy, for each live goal: `RESEARCH_FUNNEL_PASS.detail.ready` and `.handoff[]` include
openings at stage `SUPPORTED` other than `cop_6ec9dafa…`. `brain_research_report` `planningHandoff` / the inventory's
`deliveredToPlanner` rise above 1. `PLANNING_HANDOFF_DECISION` events appear for them (ADOPTED, REJECTED or DEFERRED,
each with a reason). If `ready` stays at 1, the stranded openings have open needs. The next step is then to read their
open `cash_needs` and why each WAITs.
