# Probes: unattended continuation and the trial's acceptance conditions

Read-only forge probes for assignment 63517c4b (the overnight addendum and the 2026-12-03 trial authorization). They
are run on demand, as evidence attached with `npm run finish -- evidence <R> --cmd scripts/probes/continuation/<probe>`;
nothing runs them on a schedule. Each one ends in an assertion on what it read, and each needs `gh` and network access.

`unattended.sh` is a point-in-time check of these specific cases (the leases on 63517c4b, PR #1628 and its merge
commit, the two continuation claims on 0f65e2ad), not a reusable test: it names them on purpose, so that it reads the
records it is evidence for.

| probe | proves |
|---|---|
| `unattended.sh` | fresh scheduled sessions other than the origin leased assignment 63517c4b; the work one did under its lease (af87acc1, 03:15Z) merged in #1628 and a Deploy containing it succeeded; on assignment 0f65e2ad two successive continuing sessions claimed, and a separate carrier session judged both claims |
| `conditions.sh` | the owner's seven initial acceptance conditions are in code, printed by `trial score` with the owner's words, the sample, 95% Wilson intervals on the rates, and the not-conclusive caveat |

What they do not prove: no claim that continued a rejected one has yet been accepted and adjudicated MET (conditions
A6 and A7 read `NOT_YET_EVALUABLE`).
