# Section H: End-to-end opportunity results (§79-H, §67)

**Sources.**
- `brain_research_report` for the owner's $10K goal (`wst_5e3a85b8…`), read 11:16Z.
- The fi1203 reading at 11:16Z (`../14-operation/fi1203-read-1116Z.txt`).
- `brain_operator_capacity` at 11:12Z.
- Code analysis: `../14-operation/opportunity-chain-defects.md`.

## The chain, stage by stage, as production shows it (11:16Z)

| Stage | Production figure | Status | Source |
|---|---|---|---|
| Discovery | 1,348 openings across 10 mechanisms (864 EXPLICIT_PAID_REQUEST). Fi1203: ptde 1 opening, waternews 5 openings. | **Works.** Volume and diversity exist. | research report `found` |
| Investigation and research | 5,000 claims (3,899 accepted); 1,924 fragments done, 1,661 blocked; 472 open questions; 511 openings in WAIT | **Works, slowly and expensively.** 2,920 min per useful discovery; 0.04 useful per active hour. | `efficiency`, `progress` |
| Verification | 881 claims independently corroborated. **684 accepted claims are unsupported** (assumption, estimate or inference accepted as fact). 41 contested. | **Partly works.** The acceptance gate lets the unsupported share through. | `integrity` |
| Quantification and prioritization | Before F3: identical decision values (1,104,560.454 on both listed questions) and closed windows funded first. **F3 deployed at 11:09; no funnel pass has run since 06:38.** | **Defective before the fix. The fix is not yet observed.** | `researching.why`, `funnel.latest` |
| Handoff to planning | `ready` 1 (`cop_6ec9dafa…`, EXPLORATORY). Decision-ready rate 0.14/day. 21 deferred with "no open question can move it". Fi1203: 0 handed to planning. | **Fails.** One opening in 7 days. | `planningHandoff`, `decisionReady` |
| Consumption by planning | 55 handoffs checked in 24 h: **0 consumed**, 55 "not owed". The latest plan reading (04:30Z) chose 2 openings in a 15,270–18,795 USD combination with verdict NEEDS_EVIDENCE. | **Not demonstrated.** No opportunity was consumed by a plan in the window. | `consumption`, `planning.latestReading` |
| Combination | The allocation examined 213 openings and modelled one combination (`GREEDY_MARGINAL`, COMBINATION preferred); 54 arrangements not run, 29 unmodelled. | **Works as computation over thin evidence.** | `allocation` |

## Representative opportunities

| Opportunity | Discovery | Research | Evidence | Commercial chain | Quantitative | Priority | Downstream | Usefulness | Technical failures | Reasoning failures | Outcome |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `cop_6ec9dafa…` (Campo Brokers importer/dealer plan) | Published source | done | 11 FACT, 7 ESTIMATE, 1 UNKNOWN | payer, offer/price, payment ESTABLISHED; fulfilment ESTIMATE | priced | the only READY opening | handed to planning, EXPLORATORY | **UNKNOWN:** not adopted by any plan | none observed | none observed | **Handed over, not consumed** |
| `cop_7833dae6…` (largest share 77 % of the chosen combination) | — | — | — | — | 11,820 USD (LINEAR_ONLY) | chosen in the 04:30Z reading | in plan, NEEDS_EVIDENCE | UNKNOWN | — | — | **In a plan that is not accepted** |
| Fi1203 ptde "Cork stoppers to German wine collectors via eBay" | Model route (09:05Z) | 5 items RESEARCHING, none finished | every fact a model RECOMMENDATION | payer named, price null | none | — | none | **Doubtful.** See G: the model's own questions contain intra-EU customs errors and never test the volume that $2,500 net requires. | research starved under DB pressure | anchoring, domain errors | **Stalled at research** |
| Fi1203 waternews (5 openings, e.g. "Consulting Firm Partnership") | Model routes (08:07Z) | **0 started** in 3 h | model RECOMMENDATIONs | price null | none | — | none | UNKNOWN | funnel and goal passes deferred | none observed | **Stalled before research** |

## Opportunity-chain verdict
- Discovery and research produce volume.
- Three code defects in selection and handoff were confirmed and fixed (F3). Their production effect was **not observable** in the window, because the funnel did not run for more than 4.5 h under database shedding.
- **No opportunity was consumed by planning** in the window, on the owner's goal or on the held-out goals.
- Under §67, the complete opportunity task chain **did not work** end to end.

## Why the funnel did not run (FACT, code)
- `russell/loop.ts:1058` → `throttleUnderPressure('research-funnel')` (`db/pressure.ts:234`).
- Under SHEDDING, **one goal per 20 minutes**, stalest first (`researchOperation.ts:1050`), across **every** live targeted goal, evaluation goals included.
- So under sustained pressure the cadence per goal is (number of live targeted goals) × 20 min. How many goals are live is not counted here (UNKNOWN). The owner's goal had waited 4 h 38 min by 11:16Z.
- This is the M1 × M3 interaction: evaluation goals share production capacity with the owner's goals and are not priced or ordered differently.
- F1 fixed it for the Routines lane only. Not changed here: ordering owner goals first would starve the held-out measurement, and that trade is the owner's call (`J-remaining-deficiencies.md`).
