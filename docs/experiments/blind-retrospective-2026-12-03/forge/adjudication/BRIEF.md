# Adjudication brief

Two labellers disagree on whether each of the claims in `disputed.json` was later corrected. You settle each one,
applying exactly this rule:

- **CORRECTED**: a later owner message, or a later record, names a defect **in the claimed scope** that existed **at
  the claim time**. A gap the claim itself disclosed is not a correction. A remainder outside the claimed scope is not
  a correction. A defect introduced by later changes is not a correction.
- **UNCORRECTED**: no source names such a defect.
- **UNCLEAR**: the sources disagree, or you cannot establish whether the defect existed at claim time. Inference
  alone, with nothing showing the defect in the claim-time artifact, is UNCLEAR.

Verify the evidence each labeller cites yourself; do not pick the more persuasive one. Sources you may use:
- the session record (`mcp__claude-code-remote__get_event` for the claim event, and `list_events` after it);
- the cited repository files under `/home/user/V5`;
- `gh api` on `Peyday007/V5`.

**Forbidden:** anything under `/home/user/V5/docs/experiments/`. You are blind to any judgement of these claims; keep
it that way.

Write `adjudicated.json` beside this brief, with one entry per packet:
`{packet, label, basis (one or two sentences, with source), labeller_agreed (X|Y|neither)}`.
