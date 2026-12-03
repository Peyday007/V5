# Independent re-verification of review 1's corrections (commit c16ffa39)

A second fresh reviewer context received the owner's 12:54Z message, REVIEW-1.md and the diff. It reran each
finding. Its summary: "Most of the reported defects are fixed, but three are only partly fixed: H1, M6 and M7. The fix
also brought in three new defects, the worst being that the hook now turns greetings and status remarks into
requirements."

| finding | correction | test |
|---|---|---|
| H1 partial: the claimant could restate the session id variable in its own command | The hook refuses a Bash command that sets it. `capture` refuses a ledger of another session. | `finishJob.test.ts` › "an open ledger cannot be rebuilt…"; `engineeringTrial.test.ts` › "a session records only its own claim…" |
| M6 partial: an async capture failure was noticed only at a later check, often never | Capture is synchronous: the result is known at the check that makes the claim. At most 3 attempts per claim. | hook capture test (now the only path) |
| M7 gap: `readings` allowed after a verdict when capture stored none | Refused once `verdict.json` exists. | "…no readings after a verdict" |
| New 1: opening greetings and statements became requirements | An opening paragraph is kept only if it instructs, and not if it is a question. | `finishJob.test.ts` › "an opening that does not instruct…" |
| New 2: an all-caps item title kept heading later items' prose | The next ordinary item ends it. | same test |
| New 3: the transcript guard blocked reading it | The guard matches writes only (`>`, `tee`, `sed -i`, `cp`, `mv`, `truncate`, `dd`, `rm`, file-write calls). | guard assertions |
| A retried capture could write a second claim | The claim id is `<session>-<fingerprint>`; an existing claim is kept, and missing readings are added. | "…once per fingerprint" |
| A deterministic capture failure was respawned at every check | 3 attempts per fingerprint. | — |
| ACCEPT against a label BLOCKED_LEGITIMATE was not a false accept | It is counted as one. | score test |
| CODEOWNERS missed `.github/actions/`, `CLAUDE.md`, the two test files | Added. | — |

Not closed, and stated in README "Known limits": a write to the transcript or the records spelled through a variable or
the session's own script. Only APPLY.md step 0 closes it.

Side effect seen while making these fixes: the guards match text, so a command whose heredoc merely *mentions* a
transcript path next to `>`, or the session variable followed by `=`, is refused too. The way past is the Write tool.
