# Final-plan reliability: guard patch and required integration

Base: production `27c937a` (PR #1388). This is a follow-up to the quantitative-transfer patch already merged there. Preserve any newer engineering work; do not apply the first patch again.

Local validation: 93 tests passed across `financialQualification`, `sessionPlanningPath`, `sessionPlanningChecks`, and `planReady`; TypeScript typecheck passed. The service tests use migrated SQLite, real planning/check/review/publication services, and controlled fixtures. They are not a live Claude app run, a Postgres CI run, or proof of commercial success. None of this follow-up patch has been merged or deployed by this session.

## Implemented here

1. **No borrowing a forecast merely because opening IDs match.** Financial qualification now requires a server-owned `FinancialAcceptance.revisionForecast` identifying the exact revision digest, contract digest, and whole-plan scope. TARGET_MET retains its existing ledger-based exemption; it still must pass all the other qualification conditions. Existing goal-level forecasts have no binding and cannot qualify a future plan.
2. **No checking one evidence state and publishing another.** Checks capture the goal/terms and the records of the openings the revision actually weighs or explicitly excludes. Changes during the asynchronous check cause a problem. Publication checks the captured basis again, rejects pre-snapshot checks until resubmission, and retains that same basis on the published record.
3. **Independent dissent is not erased by another reviewer's PASS.** Latest verdict per independent principal governs. A REVISE blocks publication until that reviewer changes its verdict on the exact revision, or a newly checked and reviewed revision answers it. Parent revision conditions aggregate across reviewers in stable order instead of reading only the last event. Readiness exposes dissent, and a new REVISE makes an already published revision stale. Author aliases do not count as independent reviewers.
4. **Historical labels are not perpetuated.** Current final records are requalified against the current checks when read; a previously stored `qualifies: true` cannot perpetuate an unbound forecast.

No client schema accepts `revisionForecast`; `summarize()` intentionally does not fabricate it from a goal-level search result. A trusted server evaluator must actually evaluate the revision before producing this binding.

## Important: this is not the completed forecasting integration

**Do not deploy this gate alone and call the mission finished.** On this base, the app service still runs a goal-level planner, not a financial evaluator of the exact submitted execution schedule. This patch deliberately makes that gap explicit. It does not add a new simulator or claim that a new digest proves forecast coverage.

The applying engineer must finish the following inside the existing owners, then merge/deploy the complete integration:

- Trace `submitRevision` -> `runBrain`/`readGoalPlan` -> `composeGoalModel` -> `evaluateGoalPortfolio`/the existing quantitative engine -> `judgeAcceptance`. Determine which final-revision execution inputs are already represented and which need structured mappings. Do not extract critical numbers from prose by guessing.
- Evaluate the **actual final revision** under its contract: offer and price, paid conversion and evidence transfer, distinct buyers and outreach allocation, start/stop schedule, delivery throughput and acceptance, all costs including fees and customer-funded expenditure, owner work, collection/settlement timing, and dependencies/refunds or other material failure routes. Keep uncertain inputs and correlations in the existing model. A sales-only success estimate is not whole-goal financial acceptance.
- Fill `revisionForecast` **only from that actual server-side evaluation**, with the financial result and its evidence/model identity retained for independent review. Never copy the global acceptance and append the current digest. If a material input cannot yet be represented or evidenced, return the specific gap rather than silently omitting it.
- Reuse the capability/fulfilment owners already present (`withExecutors`, `stepExecutor`, `recordFulfiller`, portfolio feasibility and committee). A functioning integration is evidence of access; it is not by itself proof that Brain can produce and obtain acceptance of the promised deliverable. Establish that using relevant recorded outcomes, an inspected work sample, or credible provider evidence as appropriate. Do not require an owner's own sale or a paid test universally. Do not certify a settlement-grade accessibility audit merely because axe-core and an AI model are available.
- Keep the six-role committee and existing independent fleet review. Substantiated serious objections must block; dissent is not a vote that a majority can outnumber. Conditions must be observable and sourced, not invented obstacles.

## Required integration evidence before deployment

- A positive service-path control: a genuinely supported executable revision, evaluated on its actual execution inputs by the existing engine, passes the financial standard and independent review. Manually adding `revisionForecast` in a test is only a guard unit control, not this proof.
- Mutate price, fees/costs, outreach volume, delivery timing/capacity, settlement date, and the contract independently. The prior financial approval must cease to qualify. Re-evaluating the changed revision must use its new inputs, not just write a new digest.
- Changing a real supplier/card fact between check and finalize blocks publication; resubmission and a fresh review are the recovery path. Older checks without evidence snapshots must request resubmission rather than receive a fabricated basis.
- Reviewer A requests revisions; reviewer B passes. Publication stays blocked, both reviewers' conditions reach the next revision, and readiness cannot return only B's pass. A later evidenced re-review by A, or a fresh independently passed revision resolving the conditions, can unblock it.
- Run focused tests, typecheck, the repository-required Postgres checks, then the production app journey on the same final revision. Do not substitute a synthetic benchmark pass for evidence that the commercial goal is likely.

## Existing goal and authorization

Resume Cash Mode 2 goal `wst_2e937999ee3e4a83a7bb`. Preserve the older $2,000 goal. Target: $10,000 customer cash in 30 days, $1,000 total spending including fees/customer-funded costs, $300 before paid proof, no owner physical work or routine selling/delivery, no Upwork/public freelance bidding. Retain the existing >=90% standard; do not weaken it or manufacture certainty.

Research and justified comparable/component forecasts are authorized. Spending, contacting buyers/suppliers, and creating outside accounts are not authorized. Retry the reconnected Brain connector before asking for authentication again. Do not repeat a failed call endlessly or stop all useful work for a routine internal milestone.

This patch does not establish a qualifying commercial plan, guarantee one exists, or claim that all possible defects are fixed.
