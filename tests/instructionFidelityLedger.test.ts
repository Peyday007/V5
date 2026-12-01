/**
 * The instruction-fidelity assignment's ledger is checked by a program (assignment: "Preserve this entire assignment
 * verbatim in the repository before implementation. Map every requirement to its owner, enforcement point and
 * completion evidence."): the source is the owner's words verbatim and hash-pinned (also by the intent registry), every
 * source item is cited, every requirement names its owner, enforcement point and evidence, and the generated files
 * match the generator.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractSourceItems, sha256, uncoveredLines } from '../server/services/factory/program/spec.ts';
import { validateRequirementMap } from '../server/services/factory/program/map.ts';
import { DIR, ENTRIES, SOURCE, buildMap, ledgerMarkdown } from '../scripts/program-map-instruction-fidelity.ts';

const source = fs.readFileSync(SOURCE, 'utf8');
const items = extractSourceItems(source);
const map = buildMap(items);

describe('the instruction-fidelity ledger', () => {
  it('keeps the assignment verbatim, start to end, pinned by its hash in the map and in the intent registry', () => {
    expect(source.startsWith('ROOT ASSIGNMENT: PERMANENT INSTRUCTION-FIDELITY CONTROL PLANE\n')).toBe(true);
    expect(source.trimEnd().endsWith('Do not replace it with a shorter interpretation.')).toBe(true);
    const stored = JSON.parse(fs.readFileSync(`${DIR}/release-01.map.json`, 'utf8')) as { source: { sha256: string } };
    expect(stored.source.sha256).toBe(sha256(source));
    const reg = JSON.parse(fs.readFileSync('objectives/intents/registry.json', 'utf8')) as { intents: { versions: { source: string; sourceSha256: string }[] }[] };
    const pins = reg.intents.flatMap((i) => i.versions).filter((v) => v.source === SOURCE);
    expect(pins.length).toBeGreaterThan(0);
    for (const p of pins) expect(p.sourceSha256).toBe(sha256(source));
  });

  it('omits nothing: every line is in an item, every item is cited, and the §96 validator passes', () => {
    expect(uncoveredLines(source, items)).toEqual([]);
    const cited = new Set(map.requirements.flatMap((r) => r.source));
    expect(items.filter((i) => !cited.has(i.id)).map((i) => i.id)).toEqual([]);
    expect(validateRequirementMap(items, map).errors).toEqual([]);
    const normative = map.requirements.find((r) => r.source.some((id) => items.find((i) => i.id === id)?.normative))!;
    expect(validateRequirementMap(items, { ...map, requirements: map.requirements.filter((r) => r !== normative) }).errors.map((e) => e.code)).toContain('OMITTED_REQUIREMENT');
  });

  it('maps every requirement to an owner, an enforcement point and runnable or recorded completion evidence', () => {
    const keys = ENTRIES.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const e of ENTRIES) {
      expect(e.key).toMatch(/^IF-[A-Z0-9]+-[A-Z0-9]+$/);
      expect(e.owner.length).toBeGreaterThan(0);
      for (const o of e.owner) expect(fs.existsSync(o), `${e.key} owner ${o}`).toBe(true);
      expect(e.enforcement.trim().length).toBeGreaterThan(0);
      if (e.evidenceKind === 'IMPLEMENTED_TESTED') expect(e.evidence).toMatch(/npx vitest run tests\//);
      for (const file of e.evidence.matchAll(/tests\/[\w.-]+\.test\.ts/g)) expect(fs.existsSync(file[0])).toBe(true);
    }
    expect(ENTRIES.filter((e) => e.assessment === 'PREPARED').every((e) => e.evidenceKind !== 'DEMONSTRATED_RUN')).toBe(true);
  });

  it('the generated ledger matches the generator', () => {
    expect(fs.readFileSync(`${DIR}/LEDGER.md`, 'utf8')).toBe(ledgerMarkdown(source, map));
  });

  it('keeps a resumable work record, pointed to from the root instructions', () => {
    const record = fs.readFileSync(`${DIR}/WORK-RECORD.md`, 'utf8');
    for (const heading of ['## Revision', '## Root cause', '## Decisions', '## Completed', '## Unresolved', '## Evidence', '## Next actions', '## Resuming']) expect(record).toContain(heading);
    expect(fs.readFileSync('CLAUDE.md', 'utf8')).toContain('objectives/programs/instruction-fidelity/');
  });
});
