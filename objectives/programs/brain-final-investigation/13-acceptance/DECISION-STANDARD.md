# Decision standard, fixed before results are interpreted (master packet §74–§77)

Written 2026-12-03 ~08:05Z. At that time:
- the held-out evaluation `fi1203` had only its stage-1 reading;
- no corrective fix had been merged in the operation.

This standard is not edited after results arrive. Any later clarification is appended below with its time.

## The five separate questions (§74)
| | Question | What counts as evidence |
|---|---|---|
| A | Are the objectives technically feasible in principle? | External practice and literature. Not answered by Brain's own record. |
| B | Can the current **architecture** support them? | Whether representative chains complete on production once the first failing point is fixed. Whether corrections reach the execution path. |
| C | Can the current **development process** implement the corrections? | Whether a correction made in this operation reaches production and is measured within the window. Whether it introduces an equivalent failure. |
| D | Are the available models capable of their assigned reasoning? | Only measured on requests that completed with adequate context: the fixed exam results, and fi1203 outputs that reached a model with evidence. |
| E | Is the operation economically and operationally justified? | Owner involvement required; time from correction to verified outcome; recurring cost. |

## Verdict rules (§75), applied mechanically

**A — Demonstrated.** Requires all of:
- at least 3 of 5 fi1203 objectives produce a plan an independent grader calls structurally sound, inside the window;
- at least one opportunity reaches planning and is consumed;
- every fix made in the operation is verified on production.

**B — Credible, not demonstrated.** Requires all of:
- each chain's first failing point is identified with code evidence;
- at least one fix on the critical path is deployed **and** read back on production, showing the chain moved past that point;
- the remaining path is a short, named list with acceptance conditions and an estimate grounded in measured cycle times;
- no evidence of a model-capability ceiling that blocks the remaining path, or a named governance choice that removes it.

**C — Replace architecture or process.** Requires either:
- that the first failing points sit in mechanisms that cannot be corrected without broad reconstruction; or
- that corrections made in the operation do not reach the execution path or regress something equivalent, i.e. the process reproduces its failure pattern under observation.

**D — Discontinue.** Requires:
- no credible bounded path; and
- either that model capability under fair conditions is insufficient for the reasoning role with no authorized alternative, or that owner involvement cannot be reduced.

**E — Insufficient evidence.** Only for a named blocker that alternatives cannot resolve and whose removal would change the verdict.

## Weights
- **Against continuation:** the conditions listed in §76, in particular recurrence after a properly verified correction made **in this operation**, and corrections failing to reach execution paths.
- **For continuation:** the conditions listed in §77, in particular a correction made in this operation that moves a real chain on production with **no owner action**.
- **Partial technical progress alone does not support A or B.**
