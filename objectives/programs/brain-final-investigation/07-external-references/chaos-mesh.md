# chaos-mesh/chaos-mesh

- **FACT** — https://github.com/chaos-mesh/chaos-mesh, `master`, HEAD `d15bc75bcd2d4021b1ea7221c3680075616d3139`,
  2026-12-01T03:41:59Z ("feat: add IPv6 and dual-stack support for NetworkChaos (#4966)"). License Apache-2.0.
  Latest tag v2.8.9; 176 tags; 8.0k stars / 1.1k forks; README: "a Cloud Native Computing Foundation (CNCF) incubating
  project", "Chaos Engineering platform for Kubernetes … uses Kubernetes custom resources". Not cloned.

## What it provides

FACT (README) — Fault injection declared as Kubernetes CRDs: pod kill/failure, network delay/loss/partition, IO faults,
time skew, stress, plus workflows of experiments.

## Relevance to Brain (INFERENCE)

- The *fault classes* match Brain's: DB connection loss/latency (pool saturation), process kill mid-lease (stranded
  work), clock skew (lease expiry arithmetic uses `queueNow()`, `server/repos/workQueue.ts:98`).
- The *platform* does not: Brain production runs on fly.io (CLAUDE.md task context) and Postgres via Supabase pooler
  (REPORTED, `docs/ARCHITECTURE-RECORD.md:4008`). Chaos Mesh cannot target either.

## Licensing / security / compatibility

Apache-2.0. Requires a Kubernetes cluster and privileged DaemonSet (REPORTED, project docs) — inapplicable to Brain's
deployment; usable only in a local kind/minikube lab, which Brain does not have.

## Smallest experiment

Do not adopt. Reuse its fault taxonomy as a checklist: for each class (kill, network delay, partition, IO error, clock
skew) record whether Brain has a test that injects it against the queue/effects path. A local equivalent for the
network class is `toxiproxy` or a container stop loop (see `dbos-transact-ts.md`, chaos-tests).
