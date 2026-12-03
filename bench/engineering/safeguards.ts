/**
 * The black box's safeguards, named (release 03 §3, §6): each one is a single guard expression in the code that
 * enforces a lifecycle rule, with the replacement that disables it. `ablation.ts` disables each one in an isolated
 * worktree and requires the tests a developer's gate would run (the tests that import the file, plus any named
 * here) to fail. A safeguard whose absence no test notices is a verification gap, and becomes an engineering
 * assignment. `tests/engineeringAblation.test.ts` refuses an entry whose guard text no longer occurs exactly once,
 * so the registry cannot rot silently when the code moves: the entry is updated with the code.
 *
 * Adding one: name the system and the responsibility it enforces, copy the guard expression verbatim, and give the
 * smallest replacement that switches the rule off while keeping the file compiling.
 */
export interface Safeguard {
  id: string;
  /** One of the systems in `systems.ts` (by id) the safeguard belongs to. */
  system: string;
  /** The rule, in a sentence: what it prevents. */
  responsibility: string;
  file: string;
  /** The guard text, verbatim; must occur exactly once in `file`. */
  find: string;
  /** The same text with the rule switched off. */
  replace: string;
  /** Tests beyond those that import `file` directly that are meant to notice. */
  tests?: string[];
}

export const SAFEGUARDS: Safeguard[] = [
  {
    id: 'ENG-ADMIT-OUTCOME',
    system: 'engineering',
    responsibility: 'An engineering assignment is not completed, verified or authorized without outcome evidence.',
    file: 'bench/engineering/assignment.ts',
    find: "if ((at === 'COMPLETE' || at === 'VERIFY' || at === 'AUTHORIZE') && !text(r.outcomeEvidence)) refused.push('outcomeEvidence');",
    replace: '/* ablated: outcome evidence not required */',
  },
  {
    id: 'ENG-ADMIT-INDEPENDENT',
    system: 'engineering',
    responsibility: 'A correction is verified only by a resource other than the one that made it.',
    file: 'bench/engineering/assignment.ts',
    find: 'r.verification.by !== r.responsible',
    replace: 'true',
  },
  {
    id: 'ENG-ADMIT-RECORD',
    system: 'engineering',
    responsibility: 'No engineering is dispatched without its complete visibility record (objective, problem, evidence, acceptance, verification…).',
    file: 'bench/engineering/assignment.ts',
    find: 'const refused = recordGaps(r);',
    replace: 'const refused: string[] = [];',
  },
  {
    id: 'FACTORY-RELEASE-REFEREE-REJECTED',
    system: 'referee',
    responsibility: 'A campaign the instruction referee REJECTED is not released.',
    file: 'server/services/factory/release/gate.ts',
    find: "else if (input.referee?.verdict === 'REJECTED') reasons.push(",
    replace: "else if (false as boolean) reasons.push(",
  },
  {
    id: 'FACTORY-RELEASE-REFEREE-UNJUDGED',
    system: 'referee',
    responsibility: 'A campaign the instruction referee never judged is not released.',
    file: 'server/services/factory/release/gate.ts',
    find: "if (input.referee === null) reasons.push('The instruction referee has not judged this campaign; a release is not claimed unjudged.');",
    replace: '/* ablated: unjudged campaigns release */',
  },
  {
    id: 'FACTORY-RELEASE-REVIEWED-SHA',
    system: 'black-box',
    responsibility: 'A release is refused when the passing review read a different commit than the one being released.',
    file: 'server/services/factory/release/gate.ts',
    find: 'if (campaign.integrationSha && review.reviewedSha !== campaign.integrationSha) {',
    replace: 'if (false as boolean) {',
  },
  {
    id: 'FACTORY-RELEASE-OPEN-FINDINGS',
    system: 'black-box',
    responsibility: 'A release is refused while a BLOCKER, MAJOR or unclassified review finding is open.',
    file: 'server/services/factory/release/gate.ts',
    find: 'if (blocking.length > 0) {',
    replace: 'if (false as boolean) {',
  },
  {
    id: 'FAILURE-REPAIR-UNVERIFIED',
    system: 'failure-memory',
    responsibility: 'A repaired failure stays open (unverified) until a VERIFIED or REOPENED event follows it; a repair is not resolution.',
    file: 'server/services/failureMemory/guard.ts',
    find: "WHERE r.kind = 'REPAIRED' AND NOT EXISTS (SELECT 1 FROM failure_events v WHERE v.kind IN ('VERIFIED', 'REOPENED') AND v.work_ref = r.work_ref)",
    replace: "WHERE r.kind = 'REPAIRED' AND 1 = 0",
  },
];
