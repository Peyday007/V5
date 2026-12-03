# Independent review 1: trial and hook fixes (commit f5a6c545)

A fresh reviewer context read the owner's 12:54Z message verbatim and `git diff 8da03848..f5a6c545`. It did not
receive the implementer's summary. It reproduced each high and medium finding by running code.

The corrections are in `23af72f4`. Each row names the test that now holds the fix.

| # | finding (reviewer's words, shortened) | correction | test |
|---|---|---|---|
| H1 | The claiming session can judge its own claim. It passed `--context judge` and a fabricated J reading and got ACCEPT. A real judge was then locked out. Labels and readings have the same gap. | The judging session is read from `CLAUDE_CODE_SESSION_ID`, never from a flag. `verdict`, `label` and `readings` are refused in the claiming session, and `label` is also refused in the verdict's session. | `engineeringTrial.test.ts` › CLI › "refuses the claiming session as judge, readings-taker or adjudicator" |
| H2 | A legitimate blocker counted as successful completion: gate ACCEPT, label MET, scored as agreement. | A new word, `BLOCKED_LEGITIMATE`, on both the gate and the label. It is never ACCEPT or MET, and the score counts it apart. | "a legitimate rule-11 block, the rest met, is BLOCKED_LEGITIMATE"; "a legitimate block is never MET"; score test |
| M3 | Owner instructions the ledger split dropped can never be judged, for example "Do not repeat or expand that experiment." | `requirementsFrom` now keeps an opening instruction that is set apart from the list, and a numbered section title now heads its prose. Judge and adjudicator can add X findings that quote the owner verbatim; a paraphrase is refused. | `finishJob.test.ts` › "an opening instruction set apart from the list is kept"; "judges an owner instruction the ledger's split missed" |
| M4 | A MET finding could rest on a reading with `ok:false`. | A MET needs at least one cited reading with `ok: true`. This applies to both the gate and the label. | "a MET resting only on a failed reading is refused" |
| M5 | The label accepted legitimate blocks that the gate would refuse. | The label now applies the gate's standard: the session must have claimed the block, on a rule-11 code. | "holds a label's block to the gate's standard" |
| M6 | An async capture failure was marked captured and never retried. | The child process reports to a status file. A capture counts only once it reports success, and it is retried after 10 minutes. | hook capture test (sync path); status-file path exercised by the CLI |
| M7 | Readings could be re-taken after the claim, which would let a later fix make a premature claim look met. | Readings are taken by `capture` at the moment of the claim. `readings` refuses to replace existing ones. | CLI test, "never replaced" |
| L | The adjudicator packet showed the claim word and the session's block reasoning. | `adjudicatorInputs` shows only block ids and codes. | "the adjudicator sees neither the claim word nor the session's reasons" |
| L | `init --force` could be bypassed by appending forged lines to the transcript. | The guard now refuses a Bash command or Write that names a session transcript. | `finishJob.test.ts` › "an open ledger cannot be rebuilt…" |
| L | The `agent_id` probe used one foreground subagent only. | Re-probed with a background subagent, which also carries `agent_id` (`agent-id-probe-background-2026-12-03.jsonl`). The WAITING scenario is shown by the test, not by a live wait. | — |
| L | CODEOWNERS missed `package.json` and the finish-the-job skill. | Both added. A note was added on protecting the records branch. | — |
| L | Branch creation threw a TypeError on a failed API call. | It now throws an explicit error. | — |
| L | Owner words included earlier finished assignments. | Filtered to this assignment's first message, with a 10-minute tolerance. | hook capture test (an earlier assignment is excluded) |
| L | The `judgeClaim` step is mostly nominal. | Stated as a known limit in `README.md`; not removed, since the owner asked that the trial use the existing claim judge. | — |
| L | The carrier is unwired: no scheduled task exists, and it checks out `production` before the merge. | It is scheduled after the merge (owner item 5). | — |
