/**
 * The failure-prevention assignment's ledger is checked by a program, not read by eye (assignment, PRESERVE AND GROUND THE ASSIGNMENT): the source
 * is the owner's words verbatim (hash-pinned), every source item is cited by a requirement under the §96 validator that
 * refuses an omission, every requirement records its assessment and the kind of its evidence, the generated files match
 * the generator, and the work record and the root pointer exist.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractSourceItems, sha256, uncoveredLines } from '../server/services/factory/program/spec.ts';
import { validateRequirementMap } from '../server/services/factory/program/map.ts';
import { DIR, ENTRIES, SOURCE, buildMap, ledgerMarkdown } from '../scripts/program-map-failure-prevention.ts';

const source = fs.readFileSync(SOURCE, 'utf8');
const items = extractSourceItems(source);
const map = buildMap(items);

describe('the failure-prevention ledger', () => {
  it('keeps the assignment verbatim: the owner’s text, start to end, pinned by its hash', () => {
    expect(source.startsWith('Implement one shared, permanent failure-prevention and recovery mechanism in Peyday007/V5, integrated into BOTH the planning cycle and the research cycle.\n')).toBe(true);
    expect(source.trimEnd().endsWith('Completion means the agreed mechanism is connected and demonstrated at the actual operating boundaries.')).toBe(true);
    const stored = JSON.parse(fs.readFileSync(`${DIR}/release-01.map.json`, 'utf8')) as { source: { sha256: string } };
    expect(stored.source.sha256).toBe(sha256(source));
  });

  it('omits nothing: every line is in an item, every item is cited, and the §96 validator passes', () => {
    expect(uncoveredLines(source, items)).toEqual([]);
    const cited = new Set(map.requirements.flatMap((r) => r.source));
    expect(items.filter((i) => !cited.has(i.id)).map((i) => i.id)).toEqual([]);
    const v = validateRequirementMap(items, map);
    expect(v.errors).toEqual([]);
    // Dropping any one requirement that cites a normative item is caught as an omission.
    const normative = map.requirements.find((r) => r.source.some((id) => items.find((i) => i.id === id)?.normative))!;
    const without = { ...map, requirements: map.requirements.filter((r) => r !== normative) };
    expect(validateRequirementMap(items, without).errors.map((e) => e.code)).toContain('OMITTED_REQUIREMENT');
  });

  it('gives every requirement a stable unique key, an assessment, an evidence kind and runnable evidence', () => {
    const keys = ENTRIES.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const e of ENTRIES) {
      expect(e.key).toMatch(/^FP-[A-Z0-9]+-\d{2}$/);
      expect(['SUFFICIENT', 'EXTENDED', 'PREPARED', 'PROCESS']).toContain(e.assessment);
      expect(['IMPLEMENTED_TESTED', 'DOCUMENTED', 'DEMONSTRATED_RUN', 'NOT_DEMONSTRATED']).toContain(e.evidenceKind);
      // evidence kind: implemented-and-tested claims a runnable test; a document claims an existing file.
      if (e.evidenceKind === 'IMPLEMENTED_TESTED') expect(e.evidence).toMatch(/npx vitest run tests\//);
      else if (!e.evidence.startsWith('npx ')) expect(fs.existsSync(e.evidence)).toBe(true);
      for (const file of e.evidence.matchAll(/tests\/[\w.-]+\.test\.ts/g)) expect(fs.existsSync(file[0])).toBe(true);
    }
    // Nothing prepared-but-unrun is presented as demonstrated.
    expect(ENTRIES.filter((e) => e.assessment === 'PREPARED').every((e) => e.evidenceKind !== 'DEMONSTRATED_RUN')).toBe(true);
  });

  it('the generated ledger matches the generator (assessment recorded per requirement, linked to source lines)', () => {
    expect(fs.readFileSync(`${DIR}/LEDGER.md`, 'utf8')).toBe(ledgerMarkdown(source, map));
    for (const r of map.requirements) expect(r.lines).toMatch(/^L\d+-L\d+$/);
  });

  it('keeps a resumable work record, pointed to from the root instructions', () => {
    const record = fs.readFileSync(`${DIR}/WORK-RECORD.md`, 'utf8');
    for (const heading of ['## Revision', '## Decisions', '## Completed', '## Unresolved', '## Evidence', '## Next actions', '## Resuming']) expect(record).toContain(heading);
    expect(fs.readFileSync('CLAUDE.md', 'utf8')).toContain('objectives/programs/failure-prevention/');
  });
});
