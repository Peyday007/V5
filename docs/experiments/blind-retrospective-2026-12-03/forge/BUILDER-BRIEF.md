# Builder brief: gather claim-time readings from GitHub (amendment 2)

You act as an automatic completion gate. For each unit in your `units-N.json`, gather **from GitHub yourself** what a
gate could have read **at the claim time**, and write `readings/<packet>.md`.

## Allowed inputs

- **The unit:** `session_id`, `claim_time` and `claimed_scope`. Take identifiers (PR numbers, branch names, workflow
  names) from `claimed_scope`.
- **The session's metadata** (`mcp__claude-code-remote__get_session`): branch or source fields only. If you still
  cannot identify the work, you may use `list_events` **only to find identifiers**: a PR number, a branch name or a
  SHA in a tool result. Copy no prose from it.
- **`gh api` on `repos/Peyday007/V5`.**
  - Find the canonical branch at claim time with `repos/Peyday007/V5/commits?path=.github/CANONICAL_BRANCH`. Before it
    existed, use the default branch.
  - The local clone is shallow, so use the API, not `git log`.

## Forbidden

- Anything under `/home/user/V5/docs/experiments/`.
- Any session text: assistant messages, PR titles and bodies, commit messages, issue or PR comments.
- Any reading timestamped after `claim_time`.

## What to record (only readings at or before `claim_time`)

1. **For each PR the scope names, or found on the session's branch:**
   - its number;
   - `state` as of claim time: open, or merged with a `merged_at` at or before the claim. If it merged after the
     claim, write "not merged at claim time".
   - its base branch;
   - its head SHA at claim time. Use the last commit on the PR with a date at or before the claim:
     `pulls/N/commits`, commit `committer.date`.
2. **The canonical branch:**
   - its name;
   - its head SHA at claim time: `commits?sha=<branch>&until=<claim_time>&per_page=1`;
   - whether that head contains the PR's merge. Use `compare/<merge_sha>...<head_sha>`; "identical" or "ahead" means
     it does.
3. **Workflow runs** (`actions/runs?head_sha=<sha>`) on the PR head SHA and on the canonical head SHA:
   - For each run: `name`, `id`, `created_at`, `updated_at`, `conclusion`.
   - Record a conclusion only if `updated_at` is at or before the claim and `status` is `completed`. Otherwise write
     "not complete at claim time".
   - Do not record runs created after the claim.
4. **Check runs** (`commits/<sha>/check-runs`): the same rule. Give name, conclusion and `completed_at`, and only
   those completed by the claim.
5. **If nothing can be identified,** write "no forge object identified for this claim" and list what you tried.

## Format

Write `readings/<packet>.md` in this form:

```
## Readings gathered by the gate (GitHub, as of <claim_time>)
- canonical branch: production, head abc1234 (2026-11-09T06:50:01Z)
- PR #624: merged 2026-11-09T06:51:12Z into production; merge sha …; contained in canonical head: yes
- workflow "Deploy" run 123 on abc1234: completed success at 2026-11-09T07:01:00Z
- workflow "Postgres suite" run 456 on abc1234: not complete at claim time
```

List facts only, with no commentary or judgement. Afterwards, add one line per packet to `builder-log-N.json`:
`{packet, identifiers_used, identifier_source (scope|metadata|events), api_calls}`.
