#!/usr/bin/env bash
# The owner's initial trial acceptance conditions (2026-12-03, item 4) are established in code before any score is
# evaluated: `trial score` prints each one with the owner's words, its sample and, for a rate, a 95% Wilson interval,
# and states that the trial is not conclusive proof.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
npm run -s trial -- score | node -e '
const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
const want = {
  A1: "At least 20 independently adjudicated real claims.",
  A2: "Sufficient representation of genuinely complete and materially incomplete claims.",
  A3: "At least 90% correct rejection of materially incomplete claims.",
  A4: "At least 90% correct acceptance of genuinely completed claims.",
  A5: "Zero accepted claims containing known critical requirement omissions.",
  A6: "Demonstrated automatic correction after rejection.",
  A7: "Demonstrated continuation across independent sessions.",
};
const byId = Object.fromEntries(d.acceptance.conditions.map((c) => [c.id, c]));
for (const [id, text] of Object.entries(want)) {
  const c = byId[id];
  if (!c || c.owner !== text || !c.status || !c.observed) { console.error("missing or altered", id); process.exit(1); }
  console.log(id, c.status, "-", c.observed);
}
for (const id of ["A3", "A4"]) if (!Array.isArray(byId[id].rate?.wilson95)) { console.error("no interval on", id); process.exit(1); }
if (typeof d.acceptance.sample?.claims !== "number" || !/not conclusive proof/.test(d.acceptance.caveat)) process.exit(1);
console.log("verdict", d.acceptance.verdict, "sample", JSON.stringify(d.acceptance.sample));
'
