# Engineering claim trial

Authorized by the owner on 2026-12-03 at 12:54Z (item 1). It is a **non-blocking** judge of coding sessions' DONE and
BLOCKED claims, built on the existing claim judge (`judgeClaim`, §128). It blocks no merge, stop or deploy.

| part | where | independent of the claiming session because |
|---|---|---|
| capture | `.claude/hooks/finish-job.mjs` `captureClaim`: every distinct DONE/BLOCKED `finish check` | the owner's words come from the transcript (`humanMessages`), and only owner-sourced requirements are judged |
| readings | `npm run trial -- readings <id>` | the trial takes them itself from GitHub and production; the session's evidence never reaches a judge (`judgeInputs`) |
| verdict | `docs/engineering-trial/JUDGE-BRIEF.md` → `npm run trial -- verdict` → `gateVerdict` | a fresh subagent of the carrier, refused if its context is the claiming session; findings combine through `judgeClaim` into ACCEPT / REJECT / INSUFFICIENT_EVIDENCE |
| label | `docs/engineering-trial/ADJUDICATOR-BRIEF.md` → `npm run trial -- label` → `outcomeLabel` | ≥ 24 h after the claim; another context, refused if it is the judge; it takes its own readings, and never uses owner silence; MET / NOT_MET / BLOCKED_LEGITIMATE / UNDETERMINED |
| score | `npm run trial -- score` → `scoreTrial` | agreement, false accepts, false rejects, insufficient-evidence, and excluded legitimate blocks; **no pass mark** (the owner sets it) |
| carrier | `docs/engineering-trial/CARRIER.md`, run by a scheduled fresh cloud session | it runs with no conversation open; records go to the `engineering-trial-records` branch through the GitHub API |

**Legitimate blockers.** A block counts as legitimate only when its reason is a CLAUDE.md rule-11 reason and the judge
confirmed it was unavoidable. It is then set aside: it is neither completion nor failure. A claim made only of
legitimate blocks is never ACCEPT. A block that is not legitimate is a REJECT.

**Known limits (not hidden).**

- Judge and adjudicator are the same model family. Their independence is procedural: separate contexts, separate
  readings, and the adjudicator is not shown the verdict. They are not independent minds.
- The claim record is written from the session's container. A session that edits its own transcript before a check
  could change what is captured.
- Until the admin steps in `admin/APPLY.md` are applied, a session acting as the owner on GitHub could change this code.
