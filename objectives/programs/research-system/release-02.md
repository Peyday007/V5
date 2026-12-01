# Research system — release 02: the Agent Toolkit Team in the research and opportunity glass ball

The owner's message of 2026-12-01, verbatim below the rule.

---

INTEGRATE THE AGENT TOOLKIT TEAM INTO THE RESEARCH AND OPPORTUNITY GLASS BALL

Work in Peyday007/V5 against the canonical production branch.

The Agent Toolkit Team already exists and is documented in docs/AGENT-TOOLKIT.md. It consists of:

- Superpowers for systematic debugging, test-first development, planning and verification.
- Context7 for current documentation matching installed library versions.
- Saved and versioned sources through readSourceSaved and brain_fetch_source.
- Query-directed excerpts and deterministic figure extraction/comparison.
- The reusable research-worker skill.
- The existing research-toolkit benchmark.

Integrate this toolkit into the research and opportunity glass ball. Reuse the existing research funnel, work queue, evidence gate, opportunity store and planning handoff. Do not create duplicate infrastructure.

PURPOSE

Use the toolkit to discover and qualify strong money-making arrangements efficiently, preserve evidence across tasks, detect changed or conflicting sources and deliver decision-ready opportunities to the planning glass ball.

The toolkit supplies research capability. It does not decide the governing objective, define commercial credibility, approve an opportunity or certify completion.

IMPLEMENTATION

1. Read docs/AGENT-TOOLKIT.md completely and run:

   npm run toolkit:check

2. Use Superpowers and Context7 during implementation and verification.

3. Route every web-reading research task through:

   - brain_fetch_source for Claude sessions;
   - readSourceSaved for server and free-lane workers;
   - the existing document pipeline for PDF, DOCX and OCR.

   Do not add another fetcher, cache, crawler or document converter.

4. Use the reusable research-worker skill as the standard worker template.

   The worker must:
   - claim an existing research fragment;
   - understand the decision the question supports;
   - batch relevant URLs where possible;
   - request query-directed excerpts;
   - extract mechanical figures with units;
   - submit sourced claims;
   - report retrieval failures and contradictions;
   - complete or honestly block the fragment.

5. Make research decision-driven.

   Every question must identify:
   - the opportunity or arrangement affected;
   - the decision it could change;
   - the structural or commercial link it addresses;
   - the expected value of resolving it;
   - why existing saved evidence is insufficient.

   Do not generate research merely because a topic is interesting.

6. Before downloading anything:

   - search accepted shared findings;
   - search saved-source snapshots;
   - inspect source freshness and scope;
   - reuse matching evidence;
   - fetch only what remains unanswered.

7. Preserve the evidence chain:

   source version → passage → claim → verification → opportunity field → screening decision → planning handoff → eventual commercial outcome.

8. Research must not promote a signal into a qualified opportunity without establishing or explicitly marking unknown:

   - payer;
   - reachable buyer;
   - customer problem and demand;
   - capture mechanism;
   - offer and price;
   - market volume;
   - acquisition path;
   - fulfillment;
   - costs and capacity;
   - payment and settlement;
   - material obligations and exposure.

9. Deterministic figure extraction may find prices, rates and percentages. It must preserve units, dates, populations and definitions. It must flag disagreement and never average conflicting figures automatically.

10. Independent verification remains mandatory. The research worker cannot approve its own findings.

11. Reuse evidence across opportunities only when geography, population, timeframe, definitions and mechanism match.

12. When a saved source changes:

   - preserve the prior version;
   - record the changed passage;
   - identify dependent claims, opportunities and plans;
   - invalidate, reopen or retain them according to the change;
   - notify the relevant planning handoff automatically.

13. Use the research funnel to prioritize:

   - questions most likely to change selection;
   - opportunities closest to becoming structurally usable;
   - high-value unknowns;
   - verification needed by an active plan;
   - audits of rejected opportunities to measure missed value.

   Prevent continuous discovery from starving qualification, verification or planning handoff.

14. Extend brain_research_report to show:

   - current research questions and why they matter;
   - evidence reused versus newly fetched;
   - network reads and saved reads;
   - context characters returned;
   - time per task;
   - accepted, rejected, contradicted and stale claims;
   - qualified opportunities;
   - opportunities stopped by each missing link;
   - research that changed a screening or planning decision;
   - bottlenecks;
   - missed-opportunity audits;
   - cost and compute;
   - the forecast for delivering decision-ready opportunities.

15. Route toolkit failures through the shared failure-memory and recovery system.

16. Carry the governing intent ID, version and digest once the instruction-fidelity control plane is available. Do not duplicate that system here.

VERIFICATION

Use real research fragments to demonstrate:

- first-read source saving;
- reuse without another download;
- batched query-directed reading;
- retained load-bearing passages;
- changed-page versioning;
- contradiction detection;
- scope-aware evidence reuse;
- independent verification;
- qualified-opportunity handoff to planning;
- rejection of a signal lacking a payer or transaction mechanism;
- updated research timeline and bottleneck reporting.

Compare the integrated path with the previous path using scripts/research-toolkit-bench.ts and record:

- network reads;
- saved reads;
- characters returned;
- elapsed time;
- important passages retained;
- verified claims;
- qualified opportunities;
- failures and regressions.

No customer contact, spending, account creation or paid GPU use is authorized.

DONE requires live production evidence of:

research question → Agent Toolkit Team → saved/versioned sources → verified claim → qualified opportunity or honest rejection → planning handoff → visible research report.

After verification, resume the research glass ball’s original opportunity-discovery and qualification goal.
