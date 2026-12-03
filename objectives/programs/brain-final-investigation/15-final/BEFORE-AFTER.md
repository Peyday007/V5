# Before-and-after comparison (§80)

**Conditions.**
- *Before* is production at `b2cec43`/`53e70aa`. Readings: `../06-production-state/reading-2026-12-03T0712Z.md` (07:12Z) and the 07:45Z fi1203 stage-1 reading.
- *After* is production at `6c673655a` (fixes F1–F6 live about 11:09Z), read 11:12–11:20Z and at the 6 h point.
- Same production, same goals, same day. Where no comparable "before" exists, the cell says so and **no baseline is invented**.

| | Before | After | Comparable? |
|---|---|---|---|
| **Where the planning chain failed** | Stage 1, reader: weekly hours read as a total; non-cash terms dropped. Stage 2: non-cash goals receive no work. Cash goals: research → qualified opening. | Stage 1: weekly hours **read correctly** (F4, demonstrated). Non-cash terms still dropped. Stage 2: **unchanged** (3/5 untouched). Cash goals: **unchanged**, stalled at research. | Yes. The same sentence was re-read on production. |
| **Where the opportunity chain failed** | Prioritization: identical decision values; closed windows funded first. Handoff: evidence-complete openings deferred. Consumption 0. | Code fixed (F3). **Not observed**, because the funnel did not run after the deploy (see 6 h). Consumption still 0. | Not yet. Needs a post-deploy funnel pass. |
| **Mechanisms corrected** | — | M1 instance (routing admission), M2 instance (owner-report unknowns), M5 instance (hours reader), M6 instance (suspended workflows disabled, read back); **deployed, effect not measured:** M3 hottest read (F5), M4 test selection (F6) | n/a |
| **Historical failures contained** | MG-06: 1,192 intents blocked NO_SURFACE; Routines 0/12 running | **7** blocked; Routines **4/12 running** | **Yes. Demonstrated.** |
| | MG-10: owner report "NO / none" from unread sections (11:00Z report, old code) | 12:00Z report: see 6 h observation | Pending |
| **Outcomes independently demonstrated** | none in this operation | F1 (routing), F4 (reader), F7 (suspension enforced) | Yes |
| **Owner interventions** | Historically: the owner discovers deficiencies, commissions corrections, merges and reminds (`../03-corrective-attempts/meta-pattern.md`) | **0 in the window.** The session merged, re-ran the gate and verified on its own. | Partly. One window is not a rate. |
| **Interventions no longer necessary** | "Operator write" to fix NO_SURFACE (a membership grant) was requested by Brain for weeks | No longer requested for evaluation bins (7 remain) | Yes |
| **Deficiencies that remain** | — | J1–J8 (`J-remaining-deficiencies.md`) | — |

**Not claimed.**
- No improvement in plan production: 0 of 5 before and 0 of 5 after.
- No improvement in opportunity consumption: 0 before and 0 after.
- No improvement in database pressure: not measured after F5.
- Implementation activity is not counted as improvement.
