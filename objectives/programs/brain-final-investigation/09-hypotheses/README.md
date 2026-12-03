# Competing hypotheses: initial common-cause map (initialization draft, 2026-12-03)

These are **hypotheses, not conclusions** (owner, release-01 §11). Each lists:
- the evidence for it and the evidence against it;
- the code involved;
- the existing corrective mechanism;
- what remains uncertain;
- the **smallest experiment that distinguishes it from its competitors**.

No experiment has been run yet. Experiments run only after the master packet arrives (`../10-experiments/`).

## Source key

| Short form | Points to | Folder |
|---|---|---|
| PLAN-Mn | planning mechanisms in `../01-history/planning-glass-ball.md` §(b) | `01-history/` |
| OPP-M-x | opportunity mechanisms in `../01-history/opportunity-glass-ball.md` §7(b) | `01-history/` |
| SUB §n | `../04-architecture/execution-substrate.md` | `04-architecture/` |
| DB | `../04-architecture/database-contention.md` | `04-architecture/` |
| PROD | `../06-production-state/reading-2026-12-03T0712Z.md` | `06-production-state/` |
| DIAG-Fn | `docs/diagnosis/BRAIN-FAILURE-DIAGNOSIS-2026-11-17.md` | `docs/diagnosis/` |
| CHRON | `../02-failures/chronology.md` | `02-failures/` |
| MECH | `../02-failures/mechanism-groups.md` | `02-failures/` |
| CA | `../03-corrective-attempts/` | `03-corrective-attempts/` |

## The hypotheses

> **H1. Uncontrolled resource contention: one shared Postgres throttles every lane.**
> | | |
> |---|---|
> | **For** | Seven or more readings over a month name "database saturated / connections contended" as the binding limit (OPP-M-A). Production on 2026-12-03 07:06 shows the free lane at 10/5 and the GPU target held at 8 "database contended", while 5,604 items wait (PROD). The hourly owner report skipped 35 of its sections ("read budget ran out") and the coordinator read timed out at 60 s (PROD). Planning continuation was skipped under SHEDDING all day on 12-01 (PLAN-M12). |
> | **Against** | The GPU still accepted 317 claims in 24 h. Supervision is not stale (PROD). Some throughput limits were acceptance rather than capacity (DIAG-F4: 1 accepted claim/h with the GPU 0.28 busy). |
> | **Code** | `server/db/pressure.ts` (§63 shedding), `server/services/freeLane/capacity.ts`, the pool configuration (DB). |
> | **Existing correction** | §61 measurement, §63 deferral, PR #1565 "database read amplification" (open, surge session). |
> | **Uncertain** | Whether contention comes from the *volume* of useful work or from read amplification by supervisory and report loops: 43 mechanisms (SUB §8), several of which poll. |
> | **Smallest experiment** | One 24 h `pg_stat_statements` top-N by total time, or Brain's own §61 measurement if it already records it. Attribute load to useful work (claim filing, plan construction) versus supervision and reporting reads. If supervision and reports dominate, H1 reduces to H6 (excessive orchestration). |

> **H2. Incomplete handoff semantics: produced work is not consumed at the next boundary.**
> | | |
> |---|---|
> | **For** | OPP-M-C:<br>• 709 accepted claims inside BLOCKED fragments<br>• F6 answers dropped at filing<br>• parked rounds never re-synthesized<br>• 77 core-chain openings never handed to planning<br>• 1 handed over, 0 adopted<br>• 49 contradictions never acted on<br><br>PLAN-M6: review and verify items unclaimed; continuation skipped.<br><br>PROD: consumption reads 0 consumed of 67 checked; 6 packets wait for a plan approval nobody is assigned to give. |
> | **Against** | Some handoffs were repaired and stayed repaired, for example the F6 lane-id fix (#1023, landed). Its *effect* was never measured (OPP U-1). |
> | **Code** | `server/services/research/packetRunner.ts`, `goals/plan.ts`, `planning/sessionPlanning.ts`, and the research→planning handoff (funnel READY gate). |
> | **Existing correction** | Coordinator (§130), consumption accounting, planning continuation, idle-packet sweep. |
> | **Uncertain** | Whether each loss is a distinct bug or one missing invariant: "every produced artifact has exactly one consumer with a lease". |
> | **Smallest experiment** | Pick 20 recent produced artifacts of each kind (accepted claim, synthesized packet, READY opening, plan revision). Trace each to its consumer using rows only. Count consumed, stranded and no-consumer-exists. Read-only, done from existing reports or one batched query off-peak. |

> **H3. Work routed to a consumer that does not exist or cannot take it (scheduling and eligibility).**
> | | |
> |---|---|
> | **For** | OPP-M-B. PROD: 1,192 intents `NO_SURFACE_SERVES_THIS_PROJECT`; ROUTINES 0 of 12 "unexplainedly idle" beside waiting work; Factory surface on `REAUTH_REQUIRED` for 14 h after 40 failed probes. PLAN-M7: goals created by tool fall outside brain-only admission; a starter goal had its id hard-coded in `binPurpose.ts:34-42`. |
> | **Against** | The free lane and GPU are routed and busy. |
> | **Code** | `server/services/dispatch/router.ts`, `dispatch/surfaceEligibility.ts`, `brainOnly.ts`, `binPurpose.ts`. |
> | **Existing correction** | Re-arm pass, watchdog "idle capacity is a defect" (§98, §118), coordinator. |
> | **Uncertain** | Whether the 1,192 blocked intents are valuable work or legacy residue. Whether routines are idle by policy (§84) or by defect. |
> | **Smallest experiment** | Sample 20 of the 1,192 blocked intents and classify each by project, age and purpose. Run the eligibility function offline against the current fleet rows. |

> **H4. Session-dependent continuation: engineering and planning progress depends on a live Claude session.**
> | | |
> |---|---|
> | **For** | Every "real" planning output to date was written by a Claude session (planning agent: Brain's own planner 0/46, 0/12, 0/30, 0/3 on objective-only tests). The consolidation audit records an in-container ship job with no durable record, re-armed by hand, and cron runs that do not fire. Two engineering sessions worked from different instructions (CONSOLIDATION-AUDIT §9). The 11-17 diagnosis shows a repair session stalled on its own permission prompt. |
> | **Against** | The dispatch, Russell and planning-continuation loops are in-process and not stale (PROD). |
> | **Code** | `.claude/hooks/*`, `server/services/planning/sessionPlanning.ts`, the routine dispatch. |
> | **Existing correction** | Finish-the-job/Ralph Loop, triggers, release-on-push, self-dispatch watch clock (CA). |
> | **Uncertain** | Planning-agent U5: whether the session path works with ROUTINES = 0. |
> | **Smallest experiment** | Run a fresh objective with no Claude session attached and with routines at their actual availability. Record how far it gets and where it stops. |

> **H5. Inadequate or misdirected verification: proxies are accepted as outcomes, valid work is rejected, and fixes are never read back.**
> | | |
> |---|---|
> | **For** | PLAN-M1 (proxy substituted for outcome), PLAN-M10 (reviewer approves incomplete plans), OPP-M-E (proxy measured as progress), OPP-M-H (fix claimed, production effect never read back). The planning-system ledger has 0 of 104 requirements backed by a production run, and research has 1 of 121. The hourly report concludes "no constraint" from 35 unread sections (PROD). DIAG-F1: the GO signal could not move at any research volume. The engineering-guard hook gives false positives (`../10-experiments/TOOLKIT.md`). |
> | **Against** | The research gate is enforced and holds acceptance on refusal (OPP §7a). The structural checks reduced planted-flaw escapes from 67/87 to 11/87 on bench cases. |
> | **Code** | `server/services/research/gate.ts`, the planning review and judge, the report generator, `server/services/intent/gate.ts`. |
> | **Existing correction** | Referee, hidden-case judge, §128 intent registry, finish-the-job check. |
> | **Uncertain** | Precision and recall of the verifiers (OPP U-5, PLAN U8). |
> | **Smallest experiment** | Mutation testing (StrykerJS) on one verifier module, for example `research/gate.ts`. Also run a labelled adversarial set through the real gate. Both are offline. |

> **H6. Excessive custom orchestration: each failure added a watcher, clock or re-drive instead of removing a cause, and the layers now interact.**
> | | |
> |---|---|
> | **For** | **43 orchestration mechanisms** (SUB §8). Duplicated clocks: three for engineering watch, three or four for factory-release. 533,649 lines of server TypeScript; 170 + 161 migrations; an 18,191-line architecture record. §129 explicitly chose "retain and repair; adopt no workflow engine" (2026-12-01). |
> | **Against** | No measurement shows that a smaller substrate fails less (SUB §8). Several mechanisms address real, different needs. |
> | **Code** | SUB §8 table. |
> | **Existing correction** | None: the policy (rule 6, "extend the existing owner") tends toward adding. |
> | **Uncertain** | Large: this is the hardest to test. |
> | **Smallest experiment** | For the last 30 days of incidents (CHRON), mark which mechanism *caused or masked* each one and which *caught* it. If mechanisms cause or mask more incidents than they catch, H6 gains support. Read-only analysis. |

> **H7. Non-durable execution and missing transactional guarantees at stage boundaries.**
> | | |
> |---|---|
> | **For** | Restart lapse in planning continuation (PLAN-M6, 12-02). Boot redrive exists (`server/index.ts:830-1040`, SUB §8 #28), which implies work is lost across restarts unless re-driven. The serving process booted 05:27 although a deploy succeeded at 06:43 (PROD; cause unknown). |
> | **Against** | Queue ownership is single-statement CAS (§19, SUB §3). Effects carry idempotency keys (§20). |
> | **Code** | `server/repos/workQueue.ts`, `bins.ts`, `effects/`, boot redrive. |
> | **Existing correction** | §19, §20, §129. |
> | **Uncertain** | Whether the losses are at the queue (unlikely given the CAS) or *between* queues: stage A completes, stage B's item is never enqueued, with no shared transaction. |
> | **Smallest experiment** | For each handoff in both chain maps, check in code whether "complete A" and "enqueue B" happen in **one transaction**. A code-reading table; zero production load. Compare with DBOS step semantics (`../07-external-references/dbos-transact-ts.md`). |

> **H8. Conflicting engineering ownership: parallel sessions, Factory, Hermes and the surge change the same areas under different instructions.**
> | | |
> |---|---|
> | **For** | CONSOLIDATION-AUDIT §9: two sessions edited the same survey tooling under different governing instructions. 48 open Factory PRs, including 5 unclosed "Revert the Brain improvement" PRs. The surge session was still pushing after the suspension (PROD §4). Git statistics on parallel merges are in `../02-failures/git-and-deploy-statistics.md`. |
> | **Against** | Canonical-branch and release-wait discipline exists (§28, §36). |
> | **Uncertain** | How many incidents trace to a conflict between owners. |
> | **Smallest experiment** | Over the last 30 days, list Deploy failures and reverts. For each, record whether the breaking commit and the commit it broke came from different sessions or owners. Uses git and the GitHub API only. |

> **H9. Release pipeline as bottleneck: engineering work does not reach production promptly or reliably.**
> | | |
> |---|---|
> | **For** | Deploys since 2026-11-26: 52 success, 35 failure, 12 cancelled (PROD). The last 12 runs include 5 failures. The Postgres suite failed or was cancelled on recent tips. Factory-release shows `startup_failure` on every PR run in the last hour. |
> | **Against** | Deploys do succeed several times a day. |
> | **Smallest experiment** | Classify the 35 failed deploys by cause: flaky test, real regression, infrastructure, or timeout. Uses GitHub logs only. |

> **H10. Incorrect governing instructions: objectives, thresholds or completion standards were wrong or misread, so correct work was judged a failure or wrong work a success.**
> | | |
> |---|---|
> | **For** | The 0.90 threshold was a model's reading labelled as the owner's and governed runs 6–16 until 12-01 (planning agent §2; §114→§128). PLAN-M2: owner words misread at intake. DIAG-F1: an acceptance rule that could not move. The ledger split the owner's message into 389 "requirements", including separator lines (TOOLKIT). |
> | **Against** | Corrected on 12-01 (`INT-PLANNER-READINESS` v2). |
> | **Smallest experiment** | Re-grade the last planning acceptance run against the v2 structural standard only. Check whether the pass/fail set changes. |

> **H11. Genuine model reasoning deficiency on the autonomous path (category G), separate from infrastructure.**
> | | |
> |---|---|
> | **For** | Model exam (11-26): gpt-oss 14/30; fallback 1/30 (PLAN-M4). Brain's own planner scored 0 usable on every objective-only test. The router served `gemini-3.1-flash-lite` with 52% unsupported claims (CONSOLIDATION-AUDIT §6–7). Free-model output fails Brain's checks (OPP-M-F). PLAN-M5: economics that do not reconcile, such as a $34.5M median and a bounty counted as a price. |
> | **Against** | The Claude-session path (a stronger model) does publish plans and scored 0.69–0.94 on its acceptance runs. This suggests the deficiency is partly *which model is allowed*, a governance and cost choice: the stronger route is off without a paid key, which the owner forbade. |
> | **Uncertain** | Whether a strong model under Brain's actual execution conditions (incomplete records, failing reads) would also fail. |
> | **Smallest experiment** | The same 10 unfamiliar objectives, run on the same frozen SHA, under three conditions: (a) the autonomous route; (b) a strong model with *clean* inputs; (c) a strong model with the *production-degraded* inputs. (b) vs (c) isolates technical degradation; (a) vs (b) isolates model capability. |

> **H12. Genuine commercial or quantitative deficiency (category H): the opportunity space Brain is permitted to act in cannot produce what the goal asks.**
> | | |
> |---|---|
> | **For** | 1 READY opening on 10-18 and still 1 on 12-02, and that one loses money (OPP agent). The 11 openings reach at most $265 of $10,000 (DIAG). No two opportunities have ever been combined. |
> | **Against** | Selection defects make this impossible to read today. Expired openings are funded first, every question gets the same value score, and there is no country field (OPP-M-D). The pool is filtered by broken machinery, so its poverty is not yet evidence about the world. |
> | **Smallest experiment** | Fix nothing. Hand-construct, from existing accepted claims only, the best 5 opportunities a competent analyst would pick. If they are materially better than Brain's ranked set, the deficiency is selection (technical), not the world. |

> **H13. Incorrect implementation process: fixes are designed against code and synthetic tests, not against the production journey.**
> | | |
> |---|---|
> | **For** | The ledgers: planning 0 of 104 and research 1 of 121 requirements have production evidence. "REPAIRED, NOT YET RELEASED" dispositions. No read-back of F6. The claim audit refuted claims (CA). PLAN-M11: each new path breaks on the next special case. |
> | **Against** | CLAUDE.md rules 1–5 already demand production-journey verification. |
> | **Smallest experiment** | Over the last 50 merged fix PRs, measure the share with a recorded post-deploy production read-back, and the recurrence of the same mechanism within 14 days with and without one. Uses git, PR text and work records. |

> **H14. Incorrect architectural boundaries: the Brain process does serving, supervision, reporting, research orchestration and planning on one event loop and one pool.**
> | | |
> |---|---|
> | **For** | The event-loop stall instrumentation in `server/index.ts` exists because of stalls. The report and coordinator reads compete with work (PROD). Only one fly app exists (SUB §1). |
> | **Against** | Unknown until the substrate file's topology section is checked against incidents. |
> | **Smallest experiment** | Overlay the times of event-loop stalls and connection saturation on the schedules of the in-process loops. A correlation would support H14 and H1. |

> **H15. Missing enforcement at execution boundaries versus over-enforcement in sessions.**
> | | |
> |---|---|
> | **For** | Enforcement is concentrated in *session hooks*: the finish ledger, the engineering guard and Ralph. These govern the agent, not Brain's runtime. Runtime boundaries such as "an artifact without a consumer" are not enforced (H2). The guard misfires. The plugin was enabled but not installed (TOOLKIT). |
> | **Smallest experiment** | List every invariant in CLAUDE.md §7 (48 of them). For each, mark it as enforced in runtime code, enforced only by tests, enforced by session hooks, or not enforced. Code reading only. |

## The owner's working hypothesis

> "Technical execution failures are the primary obstacle."

Classified evidence is in `../08-findings/technical-vs-intelligence.md`.

Initial reading (INFERENCE, to be tested by H11's experiment):
- Technical and handoff failures (A, B, D, E) are **pervasive and sufficient on their own** to stop both chains today.
- A model-capability gap (G) is **also documented** on the autonomous route.
- On the commercial side, whether the world offers enough (H) **cannot yet be read**, because selection and handoff defects stand in front of it (H12).

## Owner's §11 candidate areas → hypotheses

| Area | Hypothesis | Note |
|---|---|---|
| Unreliable task ownership | H7, H3 | The claim/lease core is a single-statement CAS (`../04-architecture/execution-substrate.md` §3); ownership failures observed are lease expiry with lost results (H7) and work owned by no consumer (H3) |
| Non-durable execution | H7, H4 | |
| Incomplete state transitions | H2, H7 | Parked rounds never re-driven; results lost on lease expiry |
| Excessive shared infrastructure | H1, H14 | |
| Missing transactional guarantees | H7 | |
| Incomplete handoff semantics | H2 | |
| Excessive custom orchestration | H6 | |
| Inadequate verification | H5 | |
| Incorrect architectural boundaries | H14 | |
| Uncontrolled resource contention | H1 | |
| Incorrect dependency management | H2, H9 | No separate hypothesis: the evidence found concerns *task* dependencies (producer→consumer, MG-05) and the release pipeline's test/deploy dependencies, not package dependencies. UNKNOWN whether package/toolchain dependencies contribute; no incident in `../02-failures/` points to it |
| Missing enforcement at execution boundaries | H15 | |
| Session-dependent continuation | H4 | |
| Conflicting engineering ownership | H8 | |
| Incorrect implementation process | H13 | |
