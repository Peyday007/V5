# Engineering claim trial

Authorized by the owner on 2026-12-03 at 12:54Z (item 1). It judges coding sessions' DONE and
BLOCKED claims, built on the existing claim judge (`judgeClaim`, §128). Since 2026-12-04 its verdict is **mandatory for a DONE**: the finish check says DONE only on an ACCEPT verdict, and
the verdict is formed and written where no implementing session can reach (`admin/APPLY.md`).

| part | where | independent of the claiming session because |
|---|---|---|
| capture | `.claude/hooks/finish-job.mjs` `captureClaim`: every distinct DONE/BLOCKED `finish check` | the owner's words come from the transcript (`humanMessages`), and only owner-sourced requirements are judged |
| readings | taken by `capture` at the claim (`takeReadings`) | the trial takes them itself from GitHub and production, at the moment of the claim, and never replaces them; the session's evidence never reaches a judge (`judgeInputs`) |
| verdict | `docs/engineering-trial/JUDGE-BRIEF.md` → `npm run trial -- verdict` → `gateVerdict` | a fresh subagent of the carrier, refused when it runs in the claiming session (read from `CLAUDE_CODE_SESSION_ID`, not a flag); a MET needs a successful reading; findings combine through `judgeClaim` into ACCEPT / REJECT / INSUFFICIENT_EVIDENCE / BLOCKED_LEGITIMATE |
| label | `docs/engineering-trial/ADJUDICATOR-BRIEF.md` → `npm run trial -- label` → `outcomeLabel` | ≥ 24 h after the claim; refused in the claiming session and in the session that formed the verdict; it sees no claim word, reasoning, reading or verdict (`adjudicatorInputs`), takes its own readings, and never uses owner silence; MET / NOT_MET / BLOCKED_LEGITIMATE / UNDETERMINED |
| score | `npm run trial -- score` → `scoreTrial` | agreement, false accepts, false rejects, insufficient-evidence, and excluded legitimate blocks; **no pass mark** (the owner sets it) |
| carrier | `docs/engineering-trial/CARRIER.md`, run by a scheduled fresh cloud session | it runs with no conversation open; records go to the data-only `engineering-trial-records` branch by `git push` (`gitStore`: a private index, a fast-forward push retried on a moved head; no workflow runs on that branch) |

**Legitimate blockers.** A block counts as legitimate only when the session claimed it, its reason is a CLAUDE.md
rule-11 reason, and the judge (or adjudicator) confirmed it was unavoidable. The claim's word is then
BLOCKED_LEGITIMATE on both sides, and the score counts it apart from agreement on success or failure. A block that is
not legitimate is a REJECT.

**Requirements the ledger's split missed** can be judged: a finding `X1`, … must quote the owner verbatim.

| **2026-12-04** | the claim goes to the `engineering-trial-claims` inbox only; `.github/workflows/trial-judge.yml` on `production` ingests it, takes the readings, runs the judge and adjudicator as fresh Claude Code sessions with no write credential, and records the result through the owner's verifier App, the only writer `engineering-trial-records` accepts. The `carrier` row above is superseded. |

**Known limits.** See `admin/APPLY.md`, "Residual risk". Records on `engineering-trial-records` without `ingestedAt`
were written by sessions before the branch was protected; they are kept as history and never judged.
