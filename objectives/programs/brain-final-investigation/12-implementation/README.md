# Section F: Corrective implementation (bounded operation, 2026-12-03)

All the fixes merged to `production` in **PR #1569 → `dacae7bf2`** at 08:18Z. Each fix:
- targets an established cause, with code evidence;
- has a test that fails without the fix (shown by reverting it);
- reuses existing mechanisms: no new service, queue, supervisor or table, and no migration.

Detail and history for each fix are in the linked `14-operation/*.md` file.

| # | Problem (production) | Established cause | Implementation | Files | Verification before merge | Deploy | Production outcome |
|---|---|---|---|---|---|---|---|
| F1 | ROUTINES 0 of 12 "unexplainedly idle" beside 1,192 intents blocked `NO_SURFACE_SERVES_THIS_PROJECT` | Since `3eee7672b`, every goal with an owner and a target counts as owner-directed. Evaluation persona goals are created in the administrator's name, so their play-research bins entered the Claude lane. The router correctly refused them because no routine worker is a project member. Earlier fixes treated the refusal, not the admission. | Exclude goals opened by the `planning-evaluation:` actor (a row, not a guess) | `server/domain/binPurpose.ts`, `scripts/planningEval.ts`, `tests/brainOnlyMode.test.ts` | Test fails without the fix | see `## Read-backs` | see `## Read-backs` |
| F2 | The hourly owner report concluded "no bottleneck / NO" from 35 unread sections | The conclusion code never consulted which reads were skipped (`operationsReport.ts:200,348`) | Each conclusion declares its inputs. An unread input gives UNKNOWN and names the section. | `server/domain/operationsReport.ts`, tests | 2 tests fail without the fix; 27/27 pass with it | | |
| F3 | Identical research decision values (e.g. 3,480,133.724); closed openings funded first; evidence-complete openings never reaching planning | Openings outside the allocation were scored on the whole set's spread. The funding order put any window under one day first, including windows already closed, read with a separate date parser. Evidence-complete openings with no open question were deferred. The handoff ignored a payer held as a card fact. | Known price bounds the value; closed windows rejected as EXPIRED; evidence-complete openings handed to planning; card-fact payer accepted | `server/domain/researchFunnel.ts`, `server/services/research/researchOperation.ts`, `tests/researchFunnelOpportunityChain.test.ts` | 6 of 7 cases fail without the fix | | |
| F4 | "at most 5 hours of owner time per week" read as 5 hours in total | The pattern allowed one word between "of" and "per week" (`intent.ts:670`) | Allow 1–3 words. The evaluation printout now shows recurring, metric and weekly hours. | `server/services/goals/intent.ts`, `scripts/planningEval.ts`, `tests/objectiveScope.test.ts` | Fails without the fix (5 / null) | | |
| F5 | Free lane held at "database saturated"; 132 of 162 statements per idle take were one verifier read | `verifierAdmission` re-read an append-only refusal on every take | Cache the refusal per (worker, fragment). A refusal never becomes an admission, so this cannot admit wrongly. Taken from the suspended surge's #1565 (`190a4dcac`). | `server/services/research/auditAdmission.ts`, `tests/verifierAdmissionReads.test.ts` | Local measurement 162 → 30 statements per idle take | | |
| F6 | #1562 broke an unselected test; production went 2 h 17 min without a release | `test-impacted.mjs:155` only detected text reads under five directories | Select tests that read root-level files as text (`4c66d3172` from #1565) | `scripts/test-impacted.mjs`, `tests/testingWorkflow.test.ts` | Its own test | | |
| F7 | Suspended autonomous engineering still executing (engineering watch ticking, using the shared GPU) | Suspension was an instruction, not enforced | `engineering-watch.yml` and `engineering-incubation.yml` disabled through the GitHub API (reversible) | GitHub workflow state | `state: disabled_manually` read back 07:5x | n/a | **Done**: the workflows show `disabled_manually` |

Not changed, by decision: the survey claim checker (B in `14-operation/verification-defects.md`).
- A real fix needs file-reading tools for the survey model, which changes cost and scheduling.
- The incubation it serves is suspended.

## Read-backs
(appended after deploy)
