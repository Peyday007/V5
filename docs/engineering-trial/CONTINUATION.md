# Continuing unfinished engineering assignments

Owner's final execution directive, 2026-12-04, item 5: *"Establish durable ownership and continuation of unfinished
engineering assignments."*

When a session claims DONE or BLOCKED, the finish hook records the claim on `engineering-trial-records`, with the
owner's words verbatim. The carrier (`CARRIER.md`) has a fresh judge rule on it.

An assignment is **unfinished** when its newest judged claim was not accepted, meaning the verdict is `REJECT` or
`INSUFFICIENT_EVIDENCE`, or the claim was `BLOCKED` and the stop was not legitimate. After a rejection, the original
session gets two hours to correct it itself. After that, a fresh session takes the assignment over, holding a
six-hour lease that only one session can hold. When that lease lapses, another session may take it.

The assignment stays unfinished until a claim made by any session working on it is accepted. Each continuing
session's own claims are recorded and judged the same way, so a takeover does not end the loop.

## Each run, in order

A scheduled task starts a fresh session in environment V1 every six hours.

1. Prepare the checkout:
   - `git fetch origin production && git checkout -q origin/production`
   - `npm ci --no-audit --no-fund`
2. Run `npm run -s trial -- continue`.
   - If it prints `nothing to continue`, say so in one line and stop.
   - Otherwise it prints the claim, the lease, and two files:
     - `ownerWords`: the owner's messages, verbatim;
     - `judgeFindings`: what the judge found unmet, and why.
3. Build the ledger from the owner's words, and from nothing else:
   `npm run finish -- init --claim <claimId>`
   - It reads the owner's words from the claim record on `engineering-trial-records`, not from a file, and only for
     the assignment whose continuation lease this session holds.
   - It replaces the ledger the `UserPromptSubmit` hook opened from the scheduled prompt, as long as that ledger is
     still untouched (no evidence, wait, block or commit). So run it before any other work.
   - `ownerWords` is for reading. `init --file` refuses to replace an open ledger.
4. Continue the work under `.claude/skills/finish-the-job/SKILL.md`:
   - The judge's findings come first. Each is a deficiency to correct, not a point to argue.
   - The assignment's branch (`branch` in the output) holds the earlier work. Continue on it, or rebase onto
     `production` if it has merged.
   - Every merge goes through the merge judge. A path the owner must review waits for the owner.
5. Take each finish check as the hook takes it. The claim this session makes is recorded and judged like any other.

## Rules

- Do not narrow the assignment to what is easy. The ledger holds every owner requirement.
- The owner's words are the ones in `ownerWords`, unchanged. Do not restate them.
- If the lease is about to lapse and the work is still going, run `npm run -s trial -- continue <origin>` again. It
  renews only a lease this session already holds.
