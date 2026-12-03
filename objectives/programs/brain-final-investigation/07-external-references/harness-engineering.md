# OpenAI — "Harness engineering: leveraging Codex in an agent-first world"

- **FACT** — https://openai.com/index/harness-engineering/ fetched 2026-12-03 via WebFetch (summarised by the fetch
  tool; the full text was not stored). Author Ryan Lopopolo (OpenAI, Member of the Technical Staff); dated 2026-02-11.
  An article, not code; no license for reuse beyond quotation.

## What it reports (REPORTED — one team's account, not independently verified)

- A product built over five months with no manually written code; engineers design environments, specify intent and
  build feedback loops; agents implement.
- **Agent legibility**: "anything it can't access in-context while running effectively doesn't exist" — knowledge must
  live in the repository.
- **Map, not manual**: a short AGENTS.md as table of contents; structured `docs/` (design docs, execution plans, quality
  grades) with linters/CI checking they stay current and cross-linked — "give Codex a map, not a 1,000-page instruction
  manual".
- **Mechanical invariants**: layered architecture with one-way dependencies enforced by custom linters and structural
  tests; lint messages carry the remediation so agents fix violations themselves.
- **Feedback loops**: agents get the running app, DevTools, screenshots and a per-worktree observability stack (logs,
  metrics, traces) to reproduce and validate.
- **Garbage collection**: agents copy existing patterns, including bad ones; recurring background agents scan for
  deviations from encoded "golden principles" and open small refactor PRs, many automerged.
- **Merge philosophy**: minimal blocking gates, short-lived PRs, follow-up runs for flaky tests.

## Comparison with Brain (INFERENCE unless FACT)

- **FACT** — Brain already follows "map not manual" in form: CLAUDE.md delegates §8–130 to `docs/ARCHITECTURE-RECORD.md`
  and is budget-tested (`tests/claudeMdBudget.test.ts`, named in CLAUDE.md "Finishing an assignment" rule 9). Brain's
  CLAUDE.md still carries 48 invariants and 123 section titles in every context.
- **FACT** — Brain enforces structure by tests (`tests/deploymentOwnership.test.ts`, `tests/factoryScopeBoundary.test.ts`,
  `tests/goalOwnership.test.ts`), not by an import-graph linter.
- INFERENCE — The article's "agents replicate bad patterns" mechanism is a plausible contributor to Brain's repeated
  defect classes (the same fix applied in many owners); its countermeasure — continuous, small, mechanically-detected
  cleanup — differs from Brain's per-incident architecture-record sections. Testable, not established.
- INFERENCE — "Per-worktree observability" corresponds to Brain's gap that sessions verify against tests rather than
  against production readings (CONVENTIONS rule 4; CLAUDE.md rule 5 "Done is the user's outcome").

## Smallest experiment

Count, from `docs/ARCHITECTURE-RECORD.md`, how many § sections describe a defect class that recurred after an earlier
section claimed to fix it, and for each whether a mechanical check (test/lint) now pins the invariant. A recurring class
with no mechanical pin is a candidate for the article's "golden principle + linter with remediation" pattern
(see `dependency-cruiser` in `additional.md`).
