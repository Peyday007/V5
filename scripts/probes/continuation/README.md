# Probes: unattended continuation and the trial's acceptance conditions

Read-only forge probes for assignment 63517c4b (the overnight addendum and the 2026-12-03 trial authorization). The
finish checker runs them itself, so each one ends in an assertion on what it read.

| probe | proves |
|---|---|
| `unattended.sh` | fresh scheduled sessions other than the origin leased assignment 63517c4b; the work one did under its lease (af87acc1, 03:15Z) merged in #1628 and a Deploy containing it succeeded; on assignment 0f65e2ad two successive continuing sessions claimed, and a separate carrier session judged both claims |
| `conditions.sh` | the owner's seven initial acceptance conditions are in code, printed by `trial score` with the owner's words, the sample, 95% Wilson intervals on the rates, and the not-conclusive caveat |

What they do not prove: no claim that continued a rejected one has yet been accepted and adjudicated MET (conditions
A6 and A7 read `NOT_YET_EVALUABLE`).
