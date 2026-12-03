# Section G: End-to-end planning results (§79-G, §66, §68)

**Held-out set:** `fi1203`.
- Five unfamiliar objectives, hashed before dispatch (`../14-operation/heldout-planning-set.json`, sha256 `17c27fea…`).
- Created on production at 07:45Z through Brain's own path (`planning-eval.yml` → `createGoal`).
- None of the five was used to develop any fix. F4 was found *from* waternews's stage-1 reading; it was verified on a separate throwaway goal, not by editing the case.
- Raw outputs:
  - `../14-operation/fi1203-create-output.txt`
  - `../14-operation/fi1203-read-1116Z.txt`
  - `../14-operation/fi1203-read-1226Z.txt` (the first read that can see the objective planner)
  - the readings and the 6 h point: `../14-operation/planning-eval-fi1203.md`

| Objective | Governing objective (owner's words, abridged) | Task-chain execution | Evidence produced | Plan produced | Independent evaluation | Technical failures | Reasoning failures | Corrective attempts | Final outcome |
|---|---|---|---|---|---|---|---|---|---|
| pottery | Tucson studio, 6 → 25 paying members in 60 d, ≤ $4,000 acquisition | Goal opened, terms set. 11:44: planning continuation ("a planning session is constructing the first one", 0 questions to research). Objective planner: **no reading** (shed under DB pressure, `loop.ts:4174`). | none | **none** | Nothing to grade | Reader: the member target is kept only as words. The reader sets a target only for money, so a **goal with no target is gated out** of the research sprint, discovery, the main planner and plan review (`russell/goalSprint.ts:66` `!goal.target`, `knowledge/discovery.ts:119`, `goals/plan.ts:2555`, `goals/planReady.ts:180`). It is meant to be served instead by the objective planner (`goals/objectivePlan.ts`), which wrote nothing in 4 h 41 min because it runs only on ticks without a read limit (`russell/loop.ts:4174`). | none observed. No model was asked. | #1573 made the objective planner's reading visible to the evaluation | **FAILED, technical/architectural (M5 + M3)** |
| saascost | Cloud bill $9,000 → < $5,000 in 45 d, uptime ≥ 99.9 % | Same pattern (continuation 11:47, no objective reading) | none | **none** | Nothing to grade | Same gate. Reader dropped both dollar figures and the uptime constraint. | none observed | none | **FAILED, technical/architectural** |
| ontbooks | Ontario bookkeeping + quarterly estimates before the next installment, < $50/month | Same pattern (continuation 11:49, no objective reading) | none | **none** | Nothing to grade | Same gate. Reader dropped the relative deadline and the cap. | none observed | none | **FAILED, technical/architectural** |
| ptde | $2,500 net profit in 21 d, Portugal → Germany resale, ≤ $1,500 | Discovery 07:57 (0 sourced candidates from 121 buyer populations). Sprint 08:05. Routes 08:07 (5 of 5 rejected). Plan read 08:27 (12 constructed estimates, best 46.1 % of worlds). Decision 08:35: NEEDS_EVIDENCE. Routes 09:05 (1 named, 4 rejected). Funnel 09:09 (1 advanced). | 1 opening (cork stoppers via eBay), every fact a model RECOMMENDATION, price null. 5 items in research. | **none** (NEEDS_EVIDENCE; the only step is "establish an offer and a price") | Nothing to grade | Research stage starved (M3): funnel and goal passes deferred under DB pressure after about 09:10 | **Fair-condition probe below.** The production model anchors on one product and makes domain errors. | F5 (DB read) deployed 11:09 | **NOT REACHED in window** |
| waternews | Paid newsletter, $1,000 MRR in 90 d, ≤ 5 h/week | Sprint 08:05. Routes 08:07 (5 named). Plan read 08:33 (nothing modelable). Decision 08:35. Funnel 09:10 (5 advanced, 5 questions). | 5 openings, all DISCOVERED, price null. **0 research started.** | **none** (NEEDS_EVIDENCE) | Nothing to grade | Same research-stage starvation. Reader stored 5 h as a total (fixed for new goals, F4). | Openings plausible but unpriced | F4 (demonstrated), F5 | **NOT REACHED in window** |

## Planning-chain verdict
- **0 of 5** held-out objectives produced a plan in the window (detail at the 6 h reading).
- 3 of 5 failed **before any reasoning**. The main chain is target-gated and the reader sets a target only for money (M5). The objective planner meant for these goals was shed under database pressure and never ran (M3). Even when it runs, its questions get no research (`../14-operation/objective-reader-and-noncash.md`).
- 2 of 5 ran but stalled at research → qualified opening, under database pressure (M3).
- Under §66, the complete planning task chain **did not work** on unfamiliar objectives.

## Intelligence under fair conditions (§68)

**Probe.**
- `planning-eval questions --run fi1203 --case ptde` (run 47095335171, 11:2xZ, raw: `../14-operation/fi1203-questions-ptde.txt`).
- Brain's production scouting framing (owner's words, date, limits, feasibility rules) went to the production model `gpu:openai/gpt-oss-20b`.
- The request completed in 32 s with full context. No database starvation and no truncation: it returned 30 complete questions.
- These are fair conditions for the role "decide what must be learned".

**Observed (FACT, from the output):**
- **Anchoring.** Every one of the 30 questions assumes one product (cork stoppers to German wine collectors), although the prompt says "Do not assume a strategy: cover several different possible ways".
  - UNKNOWN whether the framing exposed the existing cork-stopper opening. If it did, this is anchoring on context. If not, it is a fixation.
- **Domain errors:**
  - customs duties between two EU member states (Q4, Q22);
  - "VAT on imported goods" for an intra-EU sale (Q21);
  - USPS (a US carrier) for Portugal → Germany (Q28);
  - ePacket (a China-origin service) (Q20).
- **Redundancy:** shipping cost is asked in 4 forms (Q3, Q17, Q20, Q28), and ad cost in 3 (Q14, Q18, Q26).
- **Missing the binding question:** no question tests whether $2,500 of *net profit* in 21 days is reachable at the implied price (about $3 per stopper means thousands of units), which is the decision that invalidates the route.
- Only one of the two configured models answered. The free route's absence is UNKNOWN.

**INFERENCE.**
- On the reasoning role it is given, the production model shows the M7 weaknesses the fixed exam measured (14/30): shallow commercial reasoning and factual errors that a deterministic check would not catch.
- This is evidence of a **model-capability limit on the cash chain**.
- It is not evidence about the non-cash objectives, which never reached a model.
- It is one probe, not a measured rate.
