# Netflix/chaosmonkey

- **FACT** — https://github.com/Netflix/chaosmonkey, `master`, HEAD `eaa28fb761c0ebe8644d1333e5d164e9cc3071e9`,
  last commit 2024-10-03T16:46:19-07:00 ("fix(build): Fix build in Travis CI (#101)"). License Apache-2.0. 7 tags, latest
  v2.1.3. 17.3k stars / 1.3k forks (page); not archived. README: "You must be managing your apps with Spinnaker to use
  Chaos Monkey to terminate instances." Not cloned.

## What it provides

FACT (README) — Randomly terminates VM/container instances of Spinnaker-managed apps during business hours, with
a configurable mean time between terminations; Go service + MySQL for state.

## Relevance to Brain (INFERENCE)

- Concept: *routinely* killing workers in production is how "recovery works" stays true rather than tested once.
  Brain's analogue would be deliberately abandoning a lease (session exits without complete/release) on a schedule and
  measuring time-to-reclaim and whether the item completes.
- Product: inapplicable — no Spinnaker; low maintenance activity (last commit over two years before this reading).

## Smallest experiment

Not the tool. A "lease monkey": enqueue a harmless no-op work type, claim it with a test worker identity, exit without
heartbeat; measure on production whether `sweepExpiredLeases` (`server/repos/workQueue.ts:1179`) or the claim predicate
returns it to another worker within lease + one tick, and whether the watchdog (`server/services/engineering/watchdog.ts`)
records it. Requires an authorized, idempotent work type — design in `10-experiments/`, not here.
