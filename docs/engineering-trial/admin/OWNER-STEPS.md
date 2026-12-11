# Delegation amendment — routine workflow maintenance

Operational workflows use the existing independent merge judge, including their
existing named production credentials. The presence of an environment or credential
is no longer itself an owner-review requirement. The judge's existing rules still
reject credential disclosure, permission expansion and weakened verification.

The reviewer and its criteria, CODEOWNERS/rulesets, owner-intent records, credential
administration and access to the independent review credential remain owner-controlled.
An unreadable workflow or indirect/bulk secret access remains owner-controlled.
Existing independent code-owner approval, stale-review dismissal and last-push approval
remain required. Once the applicable review is obtained, the existing engineering
release owner performs the merge, release checks and outcome verification.

The December 4 record below is retained as history. Its blanket owner-review statements
about operational workflows are superseded by this amendment.

---

# What still needs the owner's administrative authority — the final list (2026-12-04, 20:30Z)

Governing message: the owner's final execution directive, 2026-12-04T05:23:51Z. This list was re-verified against
live state at 20:30Z, at the owner's 19:53Z request. Only steps 3 and 4 remain.

**Update, 21:50Z.** Step 3 is done: both rulesets are active (`28783475`, `28783476`). The session checks for steps 3
and 4 were run live and pass: `BYPASS-VERIFICATION-2026-12-04.md`. What remains of step 4 is the owner's own check
that no token minted earlier as `Peyday007` survives (4.1 and 4.3). A session cannot list that, and nothing a session
uses today acts as `Peyday007`.

**Done and verified; nothing to do:**
- **Sessions act as `crashdummybot`** (`admin: false, maintain: false, push: true` on `Peyday007/V5`).
- **Step 1, secrets moved into `production`.** Run 47309477962 (09:45Z) copied 10 secrets into the environment and
  then deleted the 10 repository-level copies and `SECRETS_ADMIN_TOKEN`. Deploys have released since.
- **Step 2, the merge judge.** The judge account is `tonycapecod`, named in `.github/CODEOWNERS`. `MERGE_JUDGE_TOKEN`
  and `CLAUDE_CODE_OAUTH_TOKEN` are in the environment.
  - The stored OAuth token kept the terminal's line break, so every model judgment failed until #1602 removed the
    whitespace before use. That was a session fix; you do not need to re-paste the token.
  - First real judgment: run 47414715974 posted CHANGES_REQUESTED on #1570 with its reasons.
  - Owner-path pull requests get an "Owner review required" comment, which is the intended behaviour.
- **Scheduled execution reaches the repository.** No access failure exists, so there is no separate access
  configuration to fix.
  - The carrier routine (`trig_015diqNKUBNYDCSoUgfrte5V`) last ran at 18:23Z. It completed and pushed a verdict and a
    label (`31f7e9e`, `ceb27d9`) to `engineering-trial-records`.
  - The 6-hourly continuation routine (`trig_01CseKLxgikoPCxM66vpLsGK`) last ran at 18:37Z. It completed and renewed
    its lease.
  - The 2.6 setting ("Allow GitHub Actions to create and approve pull requests") is not a precondition. An approval
    from `github-actions[bot]` is not a code owner's, so the step-3 ruleset ignores it whichever way it is set.

**Why a session cannot do steps 3 and 4:**
- **Step 3.** Creating a ruleset needs repository admin. The session identity has `admin: false`, and the session's
  GitHub proxy refuses the call outright: `POST repos/Peyday007/V5/rulesets` returned HTTP 403 "Write access to this
  GitHub API path is not permitted through this proxy" (20:00Z).
- **Step 4.** It revokes credentials on your own GitHub account (`github.com/settings/...`). No session can reach your
  account settings, and a session must not be the one to remove its own access.

---

## Step 3 — Turn on the two rulesets

Step 2's first judge review exists (run 47414715974), so this can be done now.

Run these on your computer, signed in to `gh` as `Peyday007`, from a checkout of `production`:

```bash
gh api -X POST repos/Peyday007/V5/rulesets --input docs/engineering-trial/admin/ruleset-production.json
gh api -X POST repos/Peyday007/V5/rulesets --input docs/engineering-trial/admin/ruleset-records.json
gh api repos/Peyday007/V5/rulesets --jq '.[] | [.id, .name, .enforcement] | @tsv'   # two active rulesets
```

What the `production` ruleset enforces:
- Changes arrive only by pull request.
- Every pull request needs **one approval from someone other than the last pusher**: the merge judge.
- On the code-owned paths in `.github/CODEOWNERS`, the approval must be **yours**. The judge never approves those
  paths, so a session cannot weaken the judge, the rules or the verdicts.
  - Owned paths: the hooks, workflows, the trial, the intent registry, the verification scripts, the credential
    commands, and the dependency and deploy files.
- Every other path needs the approval of the merge judge (or you): `.github/CODEOWNERS` names the judge as code
  owner of every path. A session's own approval, or one from `github-actions[bot]`, does not count.
- An approval is dismissed when new commits are pushed.
- No force-push and no deletion.
- **One bypass:** a repository admin (you) may merge a pull request past the rules. You cannot approve your own pull
  request, so without this an owner-authored change to an owned path could never merge, and there would be no
  emergency path when production is broken. The bypass covers pull requests only: no one pushes to `production`
  directly. Step 4 keeps sessions from holding admin credentials.

What the records ruleset enforces on `engineering-trial-records`:
- No deletion and no force-push.
- It does not stop an ordinary new commit, so a session can still write a false trial verdict.
- The verdicts that decide merges are the merge judge's GitHub reviews. Only the judge's account can post those, and
  sessions cannot hold its token. The trial's records only measure.

**Session check afterwards:**
- A direct push to `production` is refused.
- A docs-only pull request merges after the judge approves it.
- A pull request that touches `.claude/hooks/` waits for you.

## Step 4 — Make sure no session keeps your administrator access

1. Open https://github.com/settings/apps/authorizations. Under **Claude**, choose **Revoke**.
   - Any token a session obtained as `Peyday007` before you switched the connection stops working.
   - Sessions you start from now on use `crashdummybot`.
2. Open https://github.com/settings/installations → **Claude** → **Configure**, and read the permissions it shows.
   - This is a check only; you cannot change an app's permissions here.
   - If they include *Administration* or *Secrets*, tell a session. Leave the repository access as it is.
3. Under **Personal access tokens** (classic and fine-grained), revoke any token you made for a Claude session.
   GitHub must never hold an admin token where a session can use it.

**Session check afterwards:** sessions already run as `crashdummybot` (`admin: false`). What the revocation removes,
a token minted earlier as you, cannot be listed from a session. So the check is the one that matters: with the
rulesets on, a session's direct push to `production`, and its merge without the judge, are refused.

---

**After step 4, nothing more is needed from you** to keep this enforcement running. The one exception: approving a
pull request that changes a code-owned path. The merge judge refuses those by design.

---

## Record: steps 1 and 2 as they were given (both done; nothing to do)

The top of this file supersedes this record: the judge account is `tonycapecod`, and setting 2.6 does not matter once
step 3's ruleset requires a code owner's approval.

### Step 1 — Move every Actions secret into the `production` environment

Until you do this, a session can read every secret by pushing a workflow on its own branch.

1. Create a one-time token at https://github.com/settings/personal-access-tokens/new:
   - **Fine-grained token.**
   - **Repository access:** Only select repositories → `Peyday007/V5`.
   - **Repository permissions:** Secrets → *Read and write*; Environments → *Read and write*.
   - **Expiration:** 7 days.
2. Store it in the **`production` environment**, not at repository level. At repository level, a session's
   workflow could read it. Either:
   - on https://github.com/Peyday007/V5/settings/environments → `production` → **Add environment secret**, named
     `SECRETS_ADMIN_TOKEN`; or
   - on your computer: `gh secret set SECRETS_ADMIN_TOKEN --env production --repo Peyday007/V5` (paste the token when
     asked).
3. Straight away, open https://github.com/Peyday007/V5/actions/workflows/secrets-to-environment.yml and choose **Run workflow**.
   Keep the branch `production` and "delete the repository-level copies" ticked.
   - The run copies every secret's value into the environment.
   - It checks that each one arrived, and deletes nothing if any did not.
   - It then deletes the repository-level copies, and then `SECRETS_ADMIN_TOKEN`.
   - No value is printed.
   - If it warns about secrets that no workflow uses, it cannot read them, but a session's workflow could. Delete them
     on https://github.com/Peyday007/V5/settings/secrets/actions. Nothing outside Actions uses an Actions secret.
4. Revoke the token at https://github.com/settings/personal-access-tokens.
5. Do **not** change the environment's **Deployment branches and tags** rule. It must stay a *selected-branch* rule
   naming only `production`, which is how the session found it.
   - "Protected branches only" would let the session-writable `engineering-trial-records` branch into the
     environment once step 3 protects that branch.

**Session checks afterwards:**
- `gh api repos/Peyday007/V5/actions/secrets --jq .total_count` returns `0`.
- Deploy still releases.

### Step 2 — Create the merge judge's account

Every merge into `production` will need one approving review from someone other than the author. Sessions cannot
approve their own pull requests. `.github/workflows/merge-judge.yml` judges each pull request in a fresh model
context and approves or requests changes **as this account**. Its token lives only in the `production` environment,
so no session can use it.

1. Sign out of GitHub, or use a private window. Create an account at https://github.com/signup named
   **`brain-merge-judge`**, with an email address you control.
   - If that name is taken, pick another and change `@brain-merge-judge` on the first rule line of
     `.github/CODEOWNERS` to it. Do this in the GitHub web editor, on `production`, before step 3.
2. As `Peyday007`, open https://github.com/Peyday007/V5/settings/access → **Add people** → add the new account.
3. As the new account, accept at https://github.com/Peyday007/V5/invitations.
4. Still as the new account, create a **classic** token at https://github.com/settings/tokens/new:
   - **Scope:** `public_repo` only.
   - **Expiration:** 1 year. When it expires, nothing can merge until you replace it. Make the replacement the same
     way and store it under the same name.
   - A fine-grained token cannot reach a repository owned by another user, which is why this one is classic.
   - `public_repo` is enough while the repository is public. If you ever make it private, the token needs `repo`.
5. As `Peyday007`, store the token **in the environment, not the repository**. Either:
   - on https://github.com/Peyday007/V5/settings/environments → `production` → **Add environment secret**, named
     `MERGE_JUDGE_TOKEN`; or
   - `gh secret set MERGE_JUDGE_TOKEN --env production --repo Peyday007/V5`.

6. Open https://github.com/Peyday007/V5/settings/actions → **Workflow permissions**. Make sure **"Allow GitHub
   Actions to create and approve pull requests"** is **unticked**. It is unticked today, which is why Factory's
   revert pull requests are refused. If it were ticked, a workflow a session wrote could approve its own pull request.

7. The judge tries GitHub Models with the Actions token and `models: read`, then runs the pinned
   local Qwen model without credentials. Keyless review declines changes that remove test cases or
   assertions. Approval requires a verdict on the complete diff. The optional `MERGE_JUDGE_CODEX_API_KEY` in
   `production` allows `gpt-5.4` through the Responses API if both earlier backends fail to return
   a verdict. A PR stays unapproved if no backend returns a usable approval.

**Session check afterwards:** the next pull request receives a review from the new account.

---

## Addendum, 2026-12-06 — registering your instructions without your GitHub approval

Your message of 2026-12-06T00:26Z (`objectives/programs/instruction-fidelity/release-04.md`). The facts and the design
are in `objectives/programs/instruction-fidelity/WORK-RECORD.md`, "Release 04".

**One approval.** The pull request that adds this addendum changes the judge, its brief, `CODEOWNERS` and the judge's
workflow, and carries #1669's content. It needs your review once. After it, a pull request that only registers an
instruction you typed is reviewed by the merge judge, which reads your message from the session transcript itself.

**Possibly one credential, and only if the first run says so.** The judge reads the transcript with the
`CLAUDE_CODE_OAUTH_TOKEN` already in the `production` environment. A session cannot see whether that token may read
your sessions. The step "The owner's messages, from the authenticated source" prints the status of each request. If it
prints 401 or 403, the token cannot read sessions: registrations then keep waiting for you exactly as before, and the
remedy is a token for your Claude account that can, stored under the same name. Nothing else changes.

**What stays yours:** the judge and its brief, `CODEOWNERS`, the rulesets, credentials and every workflow that holds
one, `evidence-exemptions.json`, any edit to an
existing registry entry, binding or source record, and any instruction that would relax independent review.

**Addendum to the addendum, 2026-12-06 01:32Z** (`release-05.md`: Claude and Codex). The same approval now also covers
a provider-neutral reader and the review backends. Referee and enforcement repairs require the judge’s review under the same no-weakening criteria as other engineering PRs. The source credentials apply only to instruction registration:

| secret | what it is for | minimum it needs |
|---|---|---|
| `OWNER_SOURCE_ANTHROPIC_TOKEN` | reading your Claude Code messages, if the judge's own token cannot | read your sessions |
| `OWNER_SOURCE_OPENAI_TOKEN` | reading messages you type in Codex, once a Codex adapter exists | read your own conversation records (the exact scope OpenAI offers is unverified) |
| `MERGE_JUDGE_CODEX_API_KEY` | optional API fallback when GitHub Models cannot judge | run the model |

Adding a Codex adapter later is a pull request the merge judge reviews, not you. Changing the list of providers and
hosts, the Anthropic adapter, the brief or the workflow stays yours.
