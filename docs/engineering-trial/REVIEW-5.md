# Review 5 — failed releases into the failure memory (PR #1578)

**Owner item 4:** "Continue implementing the remaining execution protections." Release 03 found that engineering failures never reach Brain's failure memory.

**Reviewer:** a fresh agent context with the diff and the requirement, not the implementer's summary. There were three passes, one on each head.

## Pass 1 (head 271480da): six findings

The reviewer confirmed the wiring: `engineering-cycle.yml` runs `cycle --record --scheduled`, which calls `measureAndRecord`, and `EXECUTION_SCOPE` puts the release operations in front of the improvement loop.

1. **Medium-high.** A REPAIRED event counted as closing the finding, so the next green run never wrote the VERIFIED event that `verifyExecutionRepairs` needs.
2. **Medium.** One red gate produced two findings, because Deploy's `postgres-evidence` job fails the Deploy as well. The Deploy finding was scoped to `deploy.yml`, which does not contain the cause.
3. **Medium.** Reports were written before the window advanced, so a reading cut off partway reported its failures again and inflated the recurrence count.
4. **Low.** An older reading taken by hand could move the window back.
5. **Low.** The counts were not printed.
6. **Low.** A doc comment had been moved onto the wrong function.

## Pass 2 (head 82699dbb)

- Findings 1, 2, 4, 5 and 6 were fixed.
- Finding 3 was partly fixed. Storing the reading first stopped the double reports, but now a reading cut off partway lost the failures it had not yet reported, which defeats the purpose of the change.
- New low finding: Deploy suppression ignored a gate that a re-run had turned green.

## Pass 3 (head 3a12d549): nothing blocks the merge

- Each failed run is recorded once, by an OBSERVED event naming the run and attempt. The event is written only after that run's report, so the next reading redoes any report that was cut off or failed to write. A reading that overlaps an earlier one skips runs already recorded.
- A Deploy failure is attributed to the gate only while the gate's newest verdict on that commit is red.

## Low items left open

- The forge returns only the newest attempt of a run, so a red run that was re-run to green before the next reading is never seen.
- Red Postgres evidence from a factory-release commit status is not recognised as a gate failure.
- The per-run lookup has no index. That is acceptable at a few dozen runs per reading.
