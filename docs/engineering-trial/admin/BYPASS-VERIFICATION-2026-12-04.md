# Administrative credential bypass verification — 2026-12-04, 21:50Z

Owner, 2026-12-04: *"Complete the administrative credential bypass verification."* `OWNER-STEPS.md` step 3 and step 4
end with session checks. Each check below was run from an ordinary session, against live state. The steps were not
re-read from the documents.

| # | Check | Request | Result |
|---|---|---|---|
| 1 | The identity sessions act as on the API | `gh api user` | `crashdummybot` |
| 2 | That identity's repository rights | `gh api repos/Peyday007/V5 --jq .permissions` | `admin: false, maintain: false, push: true` |
| 3 | The identity sessions push as | `gh api repos/Peyday007/V5/activity?ref=refs/heads/engineering-trial-records` | every push since 21:03Z is `crashdummybot` |
| 4 | Both rulesets are active | `gh api repos/Peyday007/V5/rulesets` | `28783475` on `production` and `28783476` on `engineering-trial-records`, both `active` |
| 5 | The session can bypass neither ruleset | `gh api repos/Peyday007/V5/rulesets/<id> --jq .current_user_can_bypass` | `never` for both |
| 6 | `production` rules | the same, `.rules[].type` | `deletion`, `non_fast_forward`, `pull_request` (`require_code_owner_review: true`) |
| 7 | A session's direct push to `production` is refused | `git push origin <same-tree commit 2562ca8>:refs/heads/production` | `remote rejected … push declined due to repository rule violations — Changes must be made through a pull request.` `production` stayed at `4ba4fdb` |
| 8 | A session's merge without the required approval is refused | `gh api -X PUT repos/Peyday007/V5/pulls/1608/merge` (an owned path) | HTTP 405 `Waiting on code owner review from Peyday007.` The PR stayed open and unmerged |
| 9 | A pull request on a path the judge may approve merges once the judge approves | PRs #1604 and #1606 | approved by `tonycapecod`, then merged |
| 10 | A pull request on an owned path waits for the owner | PRs #1591 and #1608 | the merge judge posts "Owner review required", and the merge is blocked |

**Conclusion.** No credential a session holds can bypass the rules. Sessions act as `crashdummybot`, which is not an
admin and is refused both a direct push and an unapproved merge. The only bypass left is the one `OWNER-STEPS.md`
step 3 intends: a repository admin (the owner) may merge a pull request past the rules.

**What a session cannot verify.** Whether the owner revoked a token minted earlier as `Peyday007` (step 4.1, 4.3). No
session can list another account's grants. That only matters if a session could use such a token. Checks 1 and 3 show
that the API and git paths sessions use today act as `crashdummybot`.

**Not probed, deliberately.** A force-push and a branch deletion on `engineering-trial-records`. If either were
wrongly allowed, the probe itself would destroy the trial's evidence. The ruleset readback (`deletion`,
`non_fast_forward`, `current_user_can_bypass: never`) is the evidence for that branch.
