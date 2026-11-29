# Exact revision forecasting

## Path

`submitRevision` saves the immutable revision and pending check, then calls the existing `goals/plan.ts:forecastRevision` owner. That owner reads the live target and required confidence, and invokes `forecastExecutionRevision` for fixed execution arithmetic. The server loader composes only the selected opening models without running a new optimizer, refreshes quantitative evidence and reads current source validity/capacity. The existing evaluator pool computes the fixed execution plan. The completion appends its check, exact forecast binding, current evidence basis and six-role findings, then queues independent review for that same revision.

`planningState` can resume a saved pending check after restart. `finalizePlan` checks current evidence and capabilities and requires independent review. Financial qualification reads the server-produced whole-plan binding and the owner's threshold; changing the revision or contract cannot retain an older binding.

## Revision schema

`execution.legs` names each selected opening exactly once:

- `opportunityId`, `stepIds`: identify its actual steps. Steps cannot be double-counted or left unmapped.
- `startDay`, `lastContactDay`, `contactsPerDay`: distinct contacting schedule, within combined server-read capacity and evidenced buyer pools.
- `maxOrders`, `priceCents`, `targetCents`: enforce the actual order cap, evidenced price and target allocation.
- `deliveryDay`, `settlesDay`: latest delivery completion and money-in-bank dates. They must match the step/receipt schedule and fit the remaining deadline.

A receipt names its collection `stepId`. Its amount/order count, bank date and price must reconcile. Any provided `members` arithmetic must agree with the execution and source evidence; conflicting contacts, prices, capacity or dates are never dropped. OFFER/SELL steps carry `priceCents`; cash entries expose `settlesDay` in the tool schema. These fields are decisions, not evidence by themselves.

## Operational evidence

Current, accepted, sourced `EVIDENCE` card facts carry the following JSON values. These go through the existing research and independent-verification path; writing arbitrary JSON in a revision does not establish them. Missing or withdrawn evidence remains unknown. Counts refer to orders, not emails, signups, meetings or unreturned messages.

| field | value shape |
| --- | --- |
| `deliveryCapacity` | `{orders,withinDays,ownerHoursPerOrder,recurringCostAfterWindowCents,recurringPayer}`; payer is `OWNER`, `CLIENT` or `NONE` |
| `paymentFees` | `{basisPoints,fixedCents}`; an evidenced zero must be explicit |
| `executionFixedCosts` | `{costCents,maxContacts,windowDays}` covering the actual contacting volume and window |
| `executionSuccess` | `{successes,trials,unit:"ORDER",definition:"DELIVERED_ACCEPTED_SETTLED_NO_REFUND",withinDays,refundDays}` |

If no suitable joint outcome record exists, the existing quant engine can reconstruct the operational lower envelope from all three components:

| field | definition | timing |
| --- | --- | --- |
| `executionDelivery` | `DELIVERED_ACCEPTED_ON_TIME` | `withinDays` |
| `executionPayment` | `SETTLED_ON_TIME` | `withinDays` |
| `executionRefund` | `NO_REFUND` | `refundDays` |

Each component also states `successes`, `trials`, and `unit:"ORDER"`. Turnaround and refund observation windows must match the target definitions or a sourced transfer must justify the difference. Material mechanism/market/price/delivery/payment differences are not guessed away. Shared lineage is retained. A missing component is not replaced by 100% success. Operational counts do not receive the marketing-publication selection correction used specifically for demand-rate claims; they retain sampling error, transfer discounts and contradiction checks.

The component engine supplies the leaf estimates and trace. For operational reliability, per-component lower quantiles are allocated by the union bound, producing a conservative lower envelope for any dependence. This envelope is explicitly labelled; its centre is not advertised as the median of an observed joint population. Per-leg demand bounds, operational failure bounds and the final union bound similarly avoid invented diversification.

## Supported shape and limits

The adapter currently supports up to eight fixed-price, repeatable service legs with zero per-order upfront capital and a fixed contacting window, order cap and full-payment cash schedule. Gross collected/settled cash and net cash/profit are distinct objectives. It checks all plan cost reserves against total spend, pre-proof spend and exposure, including costs funded from customer receipts. Costs due before bank settlement require conservative reserves; the model does not presume that unsettled proceeds can fund them.

Nonzero per-order capital, one-offs, deposits, staged commitments/releases/refunds, purchased channels and reconstructed buyer-funded structures currently return explicit adapter gaps. Recurring owner obligations require explicit recurring-cost mapping. An omitted execution table, unsupported metric or cashflow shape never inherits the global optimizer's acceptance. These are model-support limits, not proof that a business is impossible. A current plan depending on them requires that mapping to be implemented and tested before release/qualification.

Existing specialist models are used only when configured. Their absence is recorded, not filled in with fabricated reviews. Independent fleet review remains required. No mechanism here authorizes money movement or communication.

## Interpretation and grounded blockers

The owner's words are read by Brain's own readers (`readContractTerms`: `readObjective`, `readOwnerPhysicalWork`, `exclusionsIn`), so equivalent wording gives equal terms. `establishContract` refuses terms the words or the stored goal contradict unless explained, keeps the version when only the wording changed, records every changed term (`GoalContract.changes`) and refuses a changed meaning under unchanged words without an explanation. Exclusions are structured classes (`FREELANCE_BIDDING` for "no Upwork or public freelance bidding") that the checker enforces (`OWNER_EXCLUSION`). The required probability is the highest configured (`requiredProbabilityFor`).

Every check problem, forecast gap (`grounds`), qualification reason (`blockers`) and committee blocker carries one basis: `OWNER_CONSTRAINT`, `ADVERSE_EVIDENCE` (with the records it cites; an uncited one is downgraded), `MISSING_EVIDENCE`, `SOFTWARE_LIMITATION` (always worded as a model-support limit) or `MISSING_AUTHORITY`. `blockerOutcome` asks for research, inference or engineering before the owner; only cited adverse evidence is a commercial finding (`commercialFailure`). A no-plan finding may not call missing evidence or a software limit a failed business, nor one route's failure the goal's (`FAILURE_UNGROUNDED`); an owner action names the research and engine reads already tried (`OWNER_ACTION_UNGROUNDED`). A reply is not a purchase and silence is not a refusal (`FUNNEL_STAGE_MISMATCH`; the quant reader skips negated rate sentences). Behavioural controls: `tests/planningInterpretation.test.ts`.

## Validation record

Positive controls run the real demand/parameter engine, operational reconstruction and exact financial gate. The app service control uses a migrated database, real submission/check/review/publication services and controlled evidence/connected-adapter fixtures; it does NOT fake the evaluated probability or manually add an approval digest. Reducing outreach recalculates the result and loses qualification. A deferred forecast control verifies the same saved revision completes after returning pending. Additional controls exercise source withdrawal, expiry, mismatched definitions, component reconstruction, bounded buyer counts, wrong costs/prices/dates, missing capacity, review dissent and worker-thread execution.

These controlled tests do not prove a real business will sell. The applying engineer must run the repository's Postgres checks and the actual production app goal after reconciling and deploying the patch.

Local verification after reconciling with production `b7b32e5` (2026-11-29): 15 focused test files, 251 tests passed; TypeScript typecheck passed using `NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck` (the default 2 GB Node heap was insufficient); `git diff --check` passed. These include the retained #1389 mapper controls and the stronger positive/negative exact-execution service controls. Hosted Postgres CI, deployment and the unchanged real goal remain release checks for the applying engineer.
