# asatarin/testing-distributed-systems

- **FACT** — https://github.com/asatarin/testing-distributed-systems, `main`, HEAD
  `918f4b5e50b43be873dac843e4932c058e2f38ac`, 2026-11-22T11:14:26-08:00. License CC-BY-4.0 (`LICENSE.txt`). ~2.7k stars
  (page). README sections: "Overview of Testing Approaches", "Specific Approaches in Different Distributed Systems",
  "Single Node Systems", "Tools". Not cloned (a curated link list; no code).

## What it provides

FACT — A maintained index of talks, papers and posts on testing distributed systems (Jepsen analyses, deterministic
simulation testing — FoundationDB, TigerBeetle, Antithesis — fault injection, model checking/TLA+, property-based testing).

## Relevance to Brain (INFERENCE)

Brain's hardest defects are interleavings across processes: lease expiry vs. late completion, dispatch intent vs.
session arrival, cron tick vs. concurrent tick. The list's DST and Jepsen sections are the literature for testing those
without production. The practical entries for a TS/Postgres system are Jepsen/Maelstrom (history checkers),
property-based testing (`fast-check` for TS — not verified here), and fault injection around Postgres.

## Smallest experiment

Reading task: from the "Overview of Testing Approaches" section pick the one technique that can check Brain's queue
invariant "no item completed by a stale generation; no item lost" against a recorded history; candidates are a
Jepsen-style history checker (Elle/Knossos) or a model-based property test. Record the choice in `10-experiments/`.
