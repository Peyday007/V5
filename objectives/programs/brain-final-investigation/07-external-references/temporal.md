# Temporal (temporalio/temporal + temporalio/sdk-typescript)

- **FACT** — https://github.com/temporalio/temporal, `main`, HEAD `17adf903465cf8851aacdc5a369a65e0a64b1de8`,
  2026-12-03T04:20:48Z. License MIT (© 2025 Temporal Technologies, © 2020 Uber). Latest stable tag v1.32.2; 610 tags;
  24.9k stars / 2.2k forks (page, 2026-12-03).
- **FACT** — https://github.com/temporalio/sdk-typescript, `main`, HEAD `4ae229651dc6fd7371304dea3110cf7e1b7b52e0`,
  2026-12-02T17:01:05-05:00. License MIT. Latest tag v1.27.0; npm `@temporalio/client` 1.27.0 (2026-11-25), 6,560,524
  downloads last week. README: officially supported on Node 20, 22, 24; `packages/workflow/package.json` engines `>= 20.3.0`.
- Not cloned (a server cluster, not comparable library code).

## What it is

REPORTED (Temporal docs, https://docs.temporal.io; not re-read line by line here) — A durable-execution service:
workflow code is replayed from an event history stored by the Temporal server, so it must be deterministic (the TS SDK
runs workflows in an isolated V8 context); side effects run as Activities with retry policies, start-to-close /
schedule-to-close timeouts and heartbeat timeouts; Schedules replace cron. The server needs a persistence store
(Cassandra, MySQL or PostgreSQL) or Temporal Cloud.

## Relevance to Brain's failures (INFERENCE)

- *Non-durable continuation that depends on a live session*: Temporal's model is exactly "the continuation is in the
  server's history, not in a worker". The relevant concept for Brain is **activity heartbeat timeout** — a worker that
  stops heartbeating is detected in seconds and the activity is retried elsewhere — which Brain approximates with lease
  expiry + `heartbeatWork` (`server/repos/workQueue.ts:805`, `DEFAULT_LEASE_MS = 5 min`, `:120`).
- *Cron drops*: Temporal Schedules have catch-up windows and overlap policies (REPORTED, docs) — the concept, not the
  product, is what Brain lacks for GitHub-cron-driven ticks (`.github/workflows/engineering-watch.yml:30-33`).

## Comparison with Brain

- **FACT** — Declined in §129 (`docs/ARCHITECTURE-RECORD.md:17999-18008`): "Temporal needs a cluster or a paid cloud
  account — infrastructure and spending this assignment does not authorize", and Brain's workers are remote sessions that
  claim work through MCP, which Temporal workers (long-polling processes running SDK code) are not.
- INFERENCE — Claude Code sessions cannot be Temporal workers without a shim process that holds the activity and relays
  to the session; that shim would reintroduce the live-session dependency.

## Licensing / security / compatibility

- MIT server and SDK. Self-hosting = Go server + persistence DB + operations burden; Cloud = spend (CLAUDE.md invariant 18/38).
- TS SDK uses native Rust core (`@temporalio/core-bridge`) — REPORTED from repo structure; native binaries on fly.io
  images are a compatibility check, UNKNOWN here.

## Smallest experiment

None worth running against Brain now (spend + infra). A paper experiment: for each of the last N stranded-work incidents
in `02-failures/`, classify whether a heartbeat-timeout + retry policy would have detected it within one lease, i.e. was
the stranding *undetected* (Temporal-shaped gap) or *detected and not re-routed* (routing gap Temporal would not fix).
