# Independent review 3: the corrections in 9eaf5a16

A third fresh reviewer context ran `git diff c16ffa39..9eaf5a16` against REVIEW-2's rows. Of the ten rows it found 4
closed, 4 partly closed and 2 open. It also found 6 new defects, 1 of them high. Each was corrected in the next commit.

| finding | correction | test |
|---|---|---|
| **High.** The session could pre-write its own claim at the fingerprint's id, and the hook's capture then kept it, so the judge read forged owner words. | A record already at the id is kept only on the hook's own retry (`--attempt` > 1) and only when it is identical. Otherwise the hook replaces it, and its readings too. The branch history keeps what was replaced. | `engineeringTrial.test.ts` › "a session records only its own claim…" |
| `unset` of the session variable skipped capture's session check. | Capture refuses when the variable is absent. The guard refuses `unset`, `env -u`, `export`, `declare -x`, `typeset` and `VAR=` (outside quotes). | same, and the guard loops in `finishJob.test.ts` |
| A Bash timeout during capture lost `trial.attempts`, so the 3-attempt cap never bit. The capture could also outrun Bash's 120 s. | The ledger is saved before the capture, and the attempt is saved before the spawn. The capture runs under `timeout -k 5 75`, which signals the whole process group so no grandchild keeps writing. | hook capture test |
| Slow owner URLs could make the readings time out on every attempt. | Readings have a 45 s budget: curl `-m 10`, `gh` 15 s, at most 3 owner URLs. A probe past the budget is recorded as not taken (`ok: false`), so readings are always written and no MET can rest on them. | "readings past their budget…" |
| The opening-instruction regex dropped real instructions, such as "Get production back up today.", "No more partial fixes." and questions. | Reversed. Every opening paragraph is kept except a pure pleasantry ("Thanks.", "Looks good so far, thanks."). **Decided:** a statement kept by mistake costs the session one `--covered`. An owner instruction dropped by a keyword list is the failure this ledger exists to stop. Review 2's "statements become requirements" is therefore accepted as the lesser error. | "only a pleasantry opening is dropped…" |
| An item title's heading ended at its first sub-bullet. | It ends at the next numbered item. | same |
| The transcript guard refused reads (`2>/dev/null`, `2>&1`, `cp T /tmp/x`, `=>`, any `rm`) and missed `ln -sf`, `perl -pi`, `install` and `rsync`. | A write is matched only where the transcript is the target: a redirect into it, `tee` onto it, an in-place edit, the last operand of `cp`/`mv`/`ln`/`install`/`rsync`/`dd`/`truncate`/`rm`/`shred`, or a file-writing call. | the read/write loops in `finishJob.test.ts` |
| Score: ACCEPT against BLOCKED_LEGITIMATE was not decisive and was double-counted. | It is decisive and is counted once, as a false accept. | score test |
| `printenv` and commit messages mentioning the variable were refused. | Quoted text is ignored, and `printenv` no longer matches. | guard loops |

Still open, and stated in README "Known limits": a write spelled through a variable or through the session's own
script.
