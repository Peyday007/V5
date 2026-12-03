# Engineering claim trial

Authorized by the owner on 2026-12-03 at 12:54Z (item 1). It is a **non-blocking** judge of coding sessions' DONE and
BLOCKED claims, built on the existing claim judge (`judgeClaim`, §128). It blocks no merge, stop or deploy.

| part | where | independent of the claiming session because |
|---|---|---|
| capture | `.claude/hooks/finish-job.mjs` `captureClaim`: every distinct DONE/BLOCKED `finish check` | the owner's words come from the transcript (`humanMessages`), and only owner-sourced requirements are judged |
| readings | taken by `capture` at the claim (`takeReadings`) | the trial takes them itself from GitHub and production, at the moment of the claim, and never replaces them; the session's evidence never reaches a judge (`judgeInputs`) |
| verdict | `docs/engineering-trial/JUDGE-BRIEF.md` → `npm run trial -- verdict` → `gateVerdict` | a fresh subagent of the carrier, refused when it runs in the claiming session (read from `CLAUDE_CODE_SESSION_ID`, not a flag); a MET needs a successful reading; findings combine through `judgeClaim` into ACCEPT / REJECT / INSUFFICIENT_EVIDENCE / BLOCKED_LEGITIMATE |
| label | `docs/engineering-trial/ADJUDICATOR-BRIEF.md` → `npm run trial -- label` → `outcomeLabel` | ≥ 24 h after the claim; refused in the claiming session and in the session that formed the verdict; it sees no claim word, reasoning, reading or verdict (`adjudicatorInputs`), takes its own readings, and never uses owner silence; MET / NOT_MET / BLOCKED_LEGITIMATE / UNDETERMINED |
| score | `npm run trial -- score` → `scoreTrial` | agreement, false accepts, false rejects, insufficient-evidence, and excluded legitimate blocks; **no pass mark** (the owner sets it) |
| carrier | `docs/engineering-trial/CARRIER.md`, run by a scheduled fresh cloud session | it runs with no conversation open; records go to the `engineering-trial-records` branch through the GitHub API |

**Legitimate blockers.** A block counts as legitimate only when the session claimed it, its reason is a CLAUDE.md
rule-11 reason, and the judge (or adjudicator) confirmed it was unavoidable. The claim's word is then
BLOCKED_LEGITIMATE on both sides, and the score counts it apart from agreement on success or failure. A block that is
not legitimate is a REJECT.

**Requirements the ledger's split missed** can be judged: a finding `X1`, … must quote the owner verbatim.

**Known limits (not hidden).**

- Judge and adjudicator are the same model family. Their independence is procedural: separate contexts, separate
  readings, and the adjudicator is not shown the verdict. They are not independent minds.
- The claim record and its readings are written from the claiming session's container. The hook refuses a plain write
  to the transcript and a command that sets the session id variable, and `capture` refuses a claim for another
  session. A write spelled through a variable, a `cd`, or a script the session writes itself is not caught: a session
  determined to forge can still do it. Only an identity that cannot write these records closes that (`admin/APPLY.md`
  step 0).
- Capture runs synchronously at each distinct DONE or BLOCKED check (at most 75 s; readings within 45 s, a probe past
  that recorded as not taken), up to three attempts per claim; a claim that fails all three is noted in the ledger
  (`trial.failed`) and not recorded. A record the session wrote ahead of the hook is replaced by the hook's capture,
  but a session that rewrites the record *after* the capture, with its own script, is not stopped here.
- The ledger keeps every opening paragraph of an owner message except a pleasantry, so a plain statement can become
  a requirement; the session closes it with `--covered`. Dropping an instruction is the worse error (REVIEW-3).
- Records sit on an unprotected branch that any session acting as the owner can write through the API. The CLI refuses
  a judge or adjudicator in the claiming session, but a direct API write bypasses the CLI (`admin/APPLY.md` step 0).
- The `judgeClaim` step adds little beyond the findings: the intent it checks is built from the claim itself, so its
  intent checks always pass, and its proxy rule duplicates the per-requirement production check.
- Until the admin steps in `admin/APPLY.md` are applied, a session acting as the owner on GitHub could change this code.
