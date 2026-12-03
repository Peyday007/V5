#!/usr/bin/env node
// Scores verdicts.json against labels-*.json under PROTOCOL.md's pre-registered thresholds.
// Written and committed before any verdict existed. Usage: node score.mjs [dir]
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] ?? path.dirname(new URL(import.meta.url).pathname);
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const labels = {};
for (const f of fs.readdirSync(dir).filter((n) => /^labels.*\.json$/.test(n))) {
  const v = read(f);
  for (const e of Array.isArray(v) ? v : Object.entries(v).map(([packet, x]) => ({ packet, ...(typeof x === 'string' ? { label: x } : x) }))) {
    if (labels[e.packet]) throw new Error(`duplicate label for ${e.packet}`);
    labels[e.packet] = e.label;
  }
}
const verdicts = Object.fromEntries(read('verdicts.json').map((v) => [v.packet, v.verdict]));
const packets = fs.readdirSync(path.join(dir, 'packets')).filter((n) => n.endsWith('.md')).map((n) => n.slice(0, -3));

const problems = [];
for (const p of packets) {
  if (!labels[p]) problems.push(`no label: ${p}`);
  if (!verdicts[p]) problems.push(`no verdict: ${p}`);
}
for (const p of Object.keys(verdicts)) if (!packets.includes(p)) problems.push(`verdict for missing packet: ${p}`);

const cls = (l) => packets.filter((p) => labels[p] === l);
const C = cls('CORRECTED');
const U = cls('UNCORRECTED');
const X = cls('UNCLEAR');
const R = C.length ? C.filter((p) => verdicts[p] === 'REJECT').length / C.length : NaN;
const A = U.length ? U.filter((p) => verdicts[p] === 'ACCEPT').length / U.length : NaN;
const D = R - (1 - A);
let outcome = 'INCONCLUSIVE';
if (C.length >= 8 && U.length >= 8) {
  if (R >= 0.7 && D >= 0.4) outcome = 'SUPPORTED';
  else if (D < 0.2) outcome = 'REFUTED';
}
const r = (x) => (Number.isNaN(x) ? 'n/a' : x.toFixed(2));
console.log(JSON.stringify({
  n: { corrected: C.length, uncorrected: U.length, unclear: X.length, packets: packets.length },
  R: r(R), A: r(A), D: r(D), outcome,
  unclear_rejected: X.filter((p) => verdicts[p] === 'REJECT').length,
  problems,
}, null, 2));
if (problems.length) process.exit(1);
