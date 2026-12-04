# Independent enforcement: what is in force and how the owner applies it

## Step 0 — sessions do not act as the owner (done 2026-12-04)

Sessions act on GitHub as `crashdummybot`: `pull, push, triage`; not `admin` or `maintain`. A session cannot change
settings, environments, secrets, rulesets or collaborators. Everything below rests on that.

## Why it is shaped this way (facts from GitHub's docs, `github/docs` source, 2026-12-04)

- `Peyday007/V5` is **public** and owned by a **user account**.
- **Push rulesets cannot be used.** Their "restrict file paths" rule is the only way to stop a session from pushing a
  workflow file to its own branch. The docs say: "You can create a push ruleset for private or internal repositories."
- **"Require workflows to pass" cannot be used.** It is set "in your organization settings", so it needs an organization.
- **Deploy keys cannot bypass a ruleset on github.com.** The docs list them for GitHub Enterprise Server only.
  GitHub Apps can.
- **A required check can be pinned to one GitHub App.** The docs say: "If the status is set by any other person or
  integration, merging won't be allowed."
- **A code owner's approval is required even when the required review count is 0.** The docs say: "any pull request
  that modifies content with a code owner must be approved by that code owner before the pull request can be merged".

**Consequence.** A session can push a workflow to its own branch. GitHub Actions then gives that workflow a token able
to post checks under the GitHub Actions app, so a check from GitHub Actions can be forged.

The only writer a session cannot impersonate is a **GitHub App the owner created**. Its key is kept in an environment
that deploys from `production` alone.

## What is enforced, once the steps below are applied

| threat | closed by |
|---|---|
| A session merges a change to the rules that judge it (hooks, workflows, the verifier, the trial, CODEOWNERS, gate config) | `.github/CODEOWNERS` with the production ruleset's `require_code_owner_review`, `require_last_push_approval` and no bypass actors |
| A session forges the required test check (a workflow on another branch posts a look-alike check) | The required check `Independent verification` must come from the verifier App. `scripts/verify-pr-evidence.mjs` posts it from `production` only after confirming the Postgres check is a real run of `postgres-impacted.yml` on the PR's own head, and that the PR did not change what that gate runs without the owner's approval. |
| A session reads `FLY_API_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` or any other secret, through a workflow pushed to or dispatched on its own branch, and deploys or writes production directly | Every secret moves to the `production` environment, which deploys from `production` only. Every job that uses a secret names that environment. A run of the same job from any other branch is refused. |
| A session writes, rewrites or deletes a verdict, a reading or a label | `engineering-trial-records` accepts writes only from the verifier App. The App's key is in the `verifier` environment, deployable from `production` only. A session can only submit a claim to the `engineering-trial-claims` inbox. |
| A session's own readings stand in for evidence | `trial-judge.yml` takes the readings in its `ingest` job: no model runs there and the session has no input to it. |
| The judge model is talked into writing a verdict | The `judge` job holds no credential that can write to the repository. Only its findings file leaves the job. A fresh runner turns it into a verdict through the existing gate, which requires every MET to rest on a successful reading. |
| A session reports DONE without independent confirmation | `npm run finish -- check` turns a DONE into WAITING until the verdict on the records branch is ACCEPT. Any other verdict reopens the work as CONTINUE. The owner's source of truth is the records branch, not the session's report. |
| `github-actions[bot]` approves a PR | Actions may not approve pull requests (`apply.sh environments`) |

**Residual risk, not hidden:**

- The owner's words in a claim come from the claiming session's own transcript. A session could submit a misquoted
  owner message. The judge compares the claim with the readings, not with the owner's actual words.
- The judge model reads text the session wrote, the claim, so a prompt injection could bias its findings. It still
  cannot write a record, and a MET still needs a successful reading.
- Anything a session merges to `production` outside the code-owned paths runs in production with production's
  secrets. That follows from the owner's standing order that sessions merge their own work. Review of that code is
  what code review is for. It is not something the verifier can replace.
- `calebjbaker0919` (Factory) is another identity with repository access. Its role could not be read from a session.

## The owner's steps, in order

On your own computer, signed in to `gh` as `Peyday007`, from a checkout of `production` after the PR is merged.

1. **Create the verifier App.**
   1. Open https://github.com/settings/apps/new.
   2. Name it, for example, `peyday-brain-verifier`. For the homepage URL, use the repository URL.
   3. Untick **Webhook → Active**.
   4. Set these repository permissions:
      - **Checks:** Read and write
      - **Contents:** Read and write
      - **Pull requests:** Read
      - **Actions:** Read
      - **Metadata:** Read
   5. Under **Where can this app be installed**, choose **Only on this account**, then create the App.
   6. Note its **App ID**. Choose **Generate a private key**; a `.pem` file downloads.
   7. Choose **Install App**, then **Only select repositories** → `Peyday007/V5`.
2. **Environments and token defaults:** `bash docs/engineering-trial/admin/apply.sh environments`
3. **Move the secrets:** `bash docs/engineering-trial/admin/apply.sh secrets`. It asks for each value. GitHub never
   reveals a stored secret, so paste each from your password manager, or rotate it at the provider. Rotating is the
   safer choice: until today every session acted as you, with full access to every secret.
4. **Store the App's credentials:** `bash docs/engineering-trial/admin/apply.sh verifier <APP_ID> <path-to.pem>`,
   then delete the `.pem` file.
5. **Wait for a session to report that `Independent verification` has posted on one PR.** GitHub only offers an app
   as a check's required source after that app has submitted a check run.
6. **The rulesets:** `bash docs/engineering-trial/admin/apply.sh rulesets <APP_ID>`. Its output must show three
   active rulesets and, for `production`: `deletion, non_fast_forward, pull_request, required_status_checks`.

## Verification after step 6 (a session does it; no owner action)

- A docs-only PR merges once both checks pass, with no owner involvement.
- A PR touching `.claude/hooks/finish-job.mjs` is refused until the owner approves.
- `git push origin HEAD:production` is refused.
- `git push origin <sha>:engineering-trial-records` from a session is refused.
- A check named `Independent verification`, posted by a workflow on a session's branch, does not satisfy the ruleset.
- A claim submitted to the inbox gets a verdict on `engineering-trial-records`, written by the App, within about
  20 minutes.
