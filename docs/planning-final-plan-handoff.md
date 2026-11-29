# Cumulative proactive planning patch — handoff

Base: production `b7b32e5` (PR #1389). PR #1388 and the first exact-revision integration are already merged. This patch REPLACES the earlier follow-up artifact and contains only the additional changes against that production base. Do not reapply either merged patch. Preserve any newer engineering work. The existing `goals/plan.ts:forecastRevision` remains the sole service entry point; it delegates fixed-execution arithmetic to the existing quant engine and shared worker pool through a specialized adapter.

## Implemented

- A submitted revision carries structured `execution.legs`, and the actual submitted prices, contacting dates/volume, order caps, cost reserves, delivery and bank dates enter the financial calculation. No optimizer may silently choose a different plan.
- The existing demand sampler, parameter uncertainty engine, evidence ladder, cash accounting, worker pool, six-role committee and independent fleet review are reused. Finite contacting schedules cannot generate more replies or orders than distinct people contacted.
- Sourced delivery capacity, payment fees, fixed operating costs and complete-order reliability are read from current accepted evidence, not from the author's claimed success probability. Recurring obligations and owner work are accounted for explicitly.
- A complete-order reliability figure is optional when its delivery, payment and refund components can instead be reconstructed from sourced evidence. The existing component engine is used; a conservative Bonferroni/union lower envelope replaces an invented independent joint distribution. Sources, lineage, material population differences, timing definitions, withdrawal and expiry remain material.
- The whole-plan lower bound combines the quantified financial and operational failure routes without assuming independent legs or independent order failures. Simulation count is not presented as the real evidence sample. Sources and traces remain available through the stored model identity, revision, check and role findings.
- The exact revision is assessed by the existing six-role committee. Configured specialist review is bound to that exact input and may block; NOT_RUN is never represented as six model reviews. Existing independent fleet review is still required for publication. The gross-receipts versus net-cash objective is retained in the committee's arithmetic.
- Missing operational evidence opens idempotent research questions through the existing needs/research path. Neither an author's label nor a software integration proves the deliverable's quality. No own-sale or paid-test prerequisite is imposed universally.
- Revisions are saved before forecasting. A call that exceeds its response budget returns `running: true` with the saved revision; calculation continues and records the completed check on the SAME revision. A later state/context read recovers a durable pending check after a process restart. Failed evaluation is explicit and never falls back to a global approval.
- The former #1389 positive fixture is now correctly held as incomplete because it lacks an execution schedule and operating evidence. Its mapper mutation controls are retained. A replacement positive service control supplies those inputs and passes real calculation, independent review and publication; no production probability is mocked.
- Changed plan numbers invalidate the old forecast. Changed selected records, comparable evidence, claim validity or execution capability block reuse of approval. Old checks without evidence snapshots require resubmission.
- A reviewer cannot erase another independent reviewer's REVISE with its own PASS; the next revision must answer all current conditions. Bare-principal/session aliases cannot independently verify their own work.

Local verification after integration: 251 tests across 15 focused files passed, TypeScript typecheck passed, and whitespace validation passed. No production write or deployment occurred here.

## Applying engineer: remaining release work

1. Inspect your current branch and production. Integrate the cumulative patch around any newer fixes. Preserve the unchanged commercial goal and all current work. Do not reapply PR #1388 or #1389.
2. Run the focused tests and typecheck, then repository-required Postgres CI against the final commit. The local validation record is in `docs/planning-exact-forecast.md`.
3. Review the supported shape and explicit limitations below. Do not claim unsupported structures are modelled. If your current plan requires another cashflow shape, implement that mapping in the existing engine and add a positive and a mutation control before claiming the plan qualifies.
4. Deploy through the existing release path and retry the SAME actual goal through the reconnected Brain app. Show that the exact checked/reviewed/published revision is financially qualifying, or return its specific unresolved evidence/model gap. A passing test suite is not commercial demand evidence.

## Goal and authority

Resume Cash Mode 2 `wst_2e937999ee3e4a83a7bb`: $10,000 customer cash within 30 days, $1,000 total spending including fees and customer-funded costs, $300 before paid proof, no owner physical work or routine selling/delivery, no Upwork/public freelance bidding. Preserve the older $2,000 goal. Keep the existing >=90% standard, including any higher configured requirement.

Research and justified comparable/component inference are authorized. Spending, buyer/supplier contact and external account creation remain unauthorized. Do not convert an experiment into a qualifying plan or insist that own sales are universally needed. Do not change the goal to make the test pass.

This patch does not establish actual commercial success or guarantee that a qualifying route exists. It implements and tests the mechanisms needed to decide properly for supported plans. It has not been merged, run on hosted Postgres or deployed by this ChatGPT session.
