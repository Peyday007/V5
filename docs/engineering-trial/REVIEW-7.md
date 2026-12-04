# Review 7: enforcement activation (PR #1580), 2026-12-04

Two independent reviewers looked at this change, each in a fresh context, and both verdicts were REJECT. Every
blocking finding below was corrected, except 7b.4. For that one the decision is stated and the limit remains open.

## 7a (head f1859dcc): REJECT

| # | finding | disposition |
|---|---|---|
| 1 | `environment: production` withholds only environment secrets; no step moved the repository secrets | `secrets-to-environment.yml`; OWNER-STEPS step 1 |
| 2 | `command verify-session` mints a Brain-administrator session for any dispatcher | owner-only, with `verify-end` |
| 3 | command bodies in `scripts/admin.ts`/`fleet.ts` are not code-owned | owned |
| 4 | secret-holding jobs run code nobody has to review | every merge now needs the independent merge judge; dependency and deploy files are owner-owned |
| 5 | a CODEOWNERS line had no owner (pattern glued to `@Peyday007`) | fixed; a test refuses an ownerless line |
| 6 | APPLY.md/OWNER-STEPS.md contradicted the JSON | rewritten; OWNER-STEPS.md is the single list |
| 7–15 | guard-test gaps, `ref_name` in `deploy.yml`, input class allowed spaces, step10 Fly secrets not owner-only, re-run actor, environment branch rule, records-ruleset naming, Factory stall, `pull_request_target` npm cache | all corrected, or documented in OWNER-STEPS |

## 7b (head 48349149): REJECT

| # | finding | disposition |
|---|---|---|
| 1 | the ruleset accepted any write-role approval; nothing required the judge | `*` catch-all names the judge as code owner; owner-only lines override it (last match wins); `protectedFiles` follows the same rule; OWNER-STEPS step 2.6 keeps Actions from approving PRs |
| 2 | a PR could make the judge read `/proc/self/environ` and post the token in a public review | `--restricted --disable-slash-commands`; same-repository PRs only; a review carrying a credential is withheld; CLI version pinned |
| 3 | `SECRETS_ADMIN_TOKEN` as a repository secret was readable by sessions | stored in the `production` environment; deleted from there |
| 4 | the trial's verdict files on `engineering-trial-records` can still be rewritten by a push-role session | **not closed** (decision below) |
| 5–12 | unnamed secrets left in place, Factory stall after approval, owner self-deadlock, empty diff or truncated file list, unowned governing paths, OWNER-STEPS gaps, lease edge cases, no continuation schedule | corrected (admin bypass by PR only; the judge dispatches Factory's pass; `/objectives/`, `/.claude/`, `.npmrc`, `.mcp.json` owned; brief makes a missing diff blocking; the continuation task is created at release) |

## Decision on 7b.4

The verdicts that decide whether work reaches production are the merge judge's GitHub reviews. Only the judge
account can post them, its token lives only in the `production` environment, and the ruleset requires them.

The trial's verdict files stay forgeable, because every trial writer is itself a session acting as `crashdummybot`:
the claim hook, the carrier and the continuation. Closing that gap means moving the trial judge into a
production-environment workflow that writes through a deploy key the records ruleset alone admits. That is a further
infrastructure build, and the owner's directive limits infrastructure to what directly blocks a glass-ball outcome.

Consequence: a session could forge an ACCEPT to drop its own assignment from continuation. It could not forge its way
into production.

## 7c (head b4a40250): APPROVE WITH CHANGES

The re-verification found every 7a and 7b disposition FIXED, except 7b.4, which stays open as decided above. It
tested `--restricted` with symlinks and with `/proc/self/environ`, and all three escapes were refused. New findings:

| # | finding | disposition |
|---|---|---|
| N1 | a cancelled run's review step (`always()`) could post an approval for a head already replaced by a new push; the case was read live, so it could mix commits | the review step runs only if the run was not cancelled; immediately before posting, the review re-reads the head and posts nothing if it moved; the case step stops if the head moved after the plan |
| N2 | `edited` with cancel-in-progress lets anyone cancel judgments | `edited` removed |
| N3 | file list capped at 3000 | already blocking through `truncated.txt`; GitHub still enforces code owners |

Also added from the session's own production reading: this repository's `pull_request_target` runs fail at startup
(Factory release, 75 runs since 2026-12-02 22:51, with an unchanged file). The judge therefore also runs on a
15-minute schedule, and on dispatch, judging every open pull request whose head it has not reviewed.
