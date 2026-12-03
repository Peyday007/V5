# Independent review 4: the corrections in 8b68d8ad

A fourth fresh reviewer context checked REVIEW-3's rows against `git diff 9eaf5a16..8b68d8ad`, running each case.

| finding | correction | test |
|---|---|---|
| **H1.** The hook passed the ledger to the capture through a temp file with a predictable name. A background loop could rewrite its owner words before tsx read it. | The ledger goes over stdin, so there is no file to rewrite. | hook capture test (`engineeringTrial.test.ts` › "the finish hook records…") |
| **H2 (regression).** Stripping quoted text let `bash -c "VAR=… npm run trial"`, `eval` and `process.env.…=` reach the CLI as a different session. | The guard now refuses any Bash command that names the session variable, except one that only prints it (`printenv`, `echo $…`). | guard loops in `finishJob.test.ts` |
| **M1.** Readings the session wrote survived: an offline check, a retry, or a claim with nothing to read. | Every capture writes the claim and its readings whole. With nothing to read it writes `[]`. The `readings` command fills only an empty list, and only before a verdict. | "a session records only its own claim…" |
| **M2.** The retry comparison ignored `repo`, `branch` and `sessionEvidence`. | There is no comparison now: every capture rewrites the claim. | same |
| Transcript guard: write forms still missed (`1>`, `&>`, a directory target, `cp -t`). Reads that write elsewhere were refused. | **Decided:** a list of write forms is never complete, so the guard now lists read forms instead. A Bash command may name a path under `~/.claude/projects` only in a segment that starts with a reader (`cat`, `head`, `tail`, `jq`, `grep`, `rg`, `wc`, …), and it may not redirect into that directory. `cp T /tmp/x` is now refused; the Read tool does that job. | guard loops |
| L1. The attempt-before-spawn behaviour was untested. | The hook test asserts that the attempt is on the saved ledger. | hook capture test |

**Stated limit, not a defect to chase.** Four rounds show that a session can always write files in its own container
by a means no text guard sees: a path built at run time, or its own script. These guards stop the plain and accidental
forms. Independence from a determined session needs the records to be written by an identity the session does not hold
(`admin/APPLY.md` step 0). That is an owner action, and the guards are not presented as a substitute for it.
