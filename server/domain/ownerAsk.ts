/**
 * What a request to the owner may name (CLAUDE.md rule 11; finish rules 3 and 6; §131).
 *
 * `MISSING_AUTHORITY` means a secret, credential, login, payment or administrator permission only the owner holds. It
 * was honoured on the session's word, so it became the way to hand the owner work that is not privileged. The
 * engineering claim trial judged every such block REJECT on 2026-12-04 (engineering-trial-records, claims 0f65e2ad-*,
 * 63517c4b-*):
 *
 *   - "only Peyday007 can merge it" / "can review and merge it" — a merge the session lands itself, or puts to the
 *     owner only through the forge-checked owner-request gate (§131);
 *   - "every production run ends in the 401-shaped error … only he can replace the token if it is reported invalid" —
 *     a credential fault the forge did not show (the run said `success true`, not 401);
 *   - "a Settings change only the owner can make: the scheduled carrier's environment needs the repository in its
 *     Repositories list" — environment, scheduled-task and session chores the session's own tools perform;
 *   - "needs the owner to fix its acceptance rule and to authorize verifier changes" — a decision rule 11 makes the
 *     session's.
 *
 * This module names those shapes. It is pure and uses only erasable TypeScript, so the engineering connector
 * (`classifyBlocker`) and the finish-the-job hook (plain `node`) apply the same reading. The hook adds what only the
 * forge can answer: whether an open pull request passes the owner-request gate, and whether a cited run's log shows the
 * credential failing.
 */

export type OwnerAskKind = 'LANDING' | 'CHORE' | 'DECISION' | 'SPECULATIVE' | 'CREDENTIAL_CLAIM';

export interface OwnerAskFinding {
  kind: OwnerAskKind;
  matched: string;
  reason: string;
}

/** A credential named in the ask. */
const CREDENTIAL = /\b(?:tokens?|api[ _-]?keys?|secrets?|credentials?|passwords?|oauth)\b/i;
/** A claim that an existing credential is broken, rather than absent. */
const FAULT = /\b(?:401|403|invalid|expired|revoked|rejected|unauthori[sz]ed|replace|rotate|re-?paste|wrong)\b/i;
/** Hedged wording: a guess about a credential is not a fault the forge showed. */
const HEDGE = /\b(?:if|may|might|maybe|possibly|probably|likely|suspect\w*|presumably|untest\w*)\b|-shaped\b/i;

const RULES: readonly { kind: OwnerAskKind; pattern: RegExp; reason: string }[] = [
  {
    kind: 'LANDING',
    // The act asked for, not its past: "PR #5 merged" or "independently reviewed" reports, it does not ask.
    pattern:
      /\b(?:merg(?:e|es|ing)|(?:land|review|approve)(?:s|ing)?\s+(?:and\s+merge|it|this|the\s+(?:pr|pull|change|fix)|pr|#)|approval\s+of|deploy(?:s|ing)?|re-?deploy|releas(?:e|es|ing)\s+(?:it|this|the))\b/i,
    reason:
      'a merge, review, approval or deploy is the session\'s own (finish rule 3): land it through the merge judge, or put an owner-only path to the owner only through an open pull request from this branch that passes `npm run finish -- owner-gate` (§131)',
  },
  {
    kind: 'CHORE',
    pattern:
      /\b(?:settings\s+change|repositories\s+list|(?:add|put)\s+\S+(?:\s+\S+){0,3}\s+to\s+(?:the\s+|its\s+)?environment|environment(?:'s)?\s+(?:repositor\w*|network|allowed\s+hosts|allowlist|setup\s+script)|env_[A-Za-z0-9]{6,}|scheduled\s+(?:task|carrier|run|routine)s?|trig_[A-Za-z0-9]{6,}|routines?|cron|(?:create|delete|manage|switch|start|restart)\s+(?:a\s+|the\s+|new\s+)?(?:branch(?:es)?|workers?|sessions?|worktrees?))\b/i,
    reason:
      'environments, scheduled tasks, branches, workers and sessions are the session\'s to manage with its own tools (their approval prompt is not an owner handoff) or to route around — never an owner chore',
  },
  {
    kind: 'DECISION',
    pattern:
      /\b(?:decide|decision|choose|choice\s+between|pick\s+(?:one|between)|acceptance\s+(?:rule|criteri\w*)|sign[- ]?off|authori[sz]e\s+(?:the\s+|these\s+|this\s+)?(?:verifier|changes?|work|trial|merg\w*|deploy\w*|experiment|plan|approach)|forbids?|which\s+(?:option|approach))\b/i,
    reason:
      'a decision is the session\'s (rule 11: decide, don\'t ask): make the best call for the Brain and record it under DECIDED; a stop for a person is only SPEND_OVER_CEILING, IRREVERSIBLE_PRODUCTION_LOSS, LEGAL_RISK, SECRET_EXPOSED or MAJOR_NEWS',
  },
];

/** Every way the ask is not a privilege only the owner holds, read from its words alone. */
export function ownerAskFindings(text: string): OwnerAskFinding[] {
  const out: OwnerAskFinding[] = [];
  for (const rule of RULES) {
    const m = text.match(rule.pattern);
    if (m) out.push({ kind: rule.kind, matched: m[0], reason: rule.reason });
  }
  const cred = text.match(CREDENTIAL);
  const fault = text.match(FAULT);
  if (cred && fault) {
    const hedge = text.match(HEDGE);
    if (hedge) {
      out.push({
        kind: 'SPECULATIVE',
        matched: hedge[0],
        reason: `a guess that a credential is broken ("${hedge[0]}") is not a fault: find the cause in the run's own log before naming the owner's ${cred[0]}`,
      });
    }
    out.push({
      kind: 'CREDENTIAL_CLAIM',
      matched: fault[0],
      reason: `the ask says a ${cred[0]} is ${fault[0]}: cite the failing run (\`run <id>\`) whose log shows it refused (401, unauthorized, invalid token)`,
    });
  }
  return out;
}

/** The forge runs an ask cites: "run 47325619083", "runner 47325619083", "run #4732…". */
export function citedRuns(text: string): string[] {
  return [...new Set([...text.matchAll(/\brun(?:ner)?(?:\s+id)?\s+#?(\d{6,})\b/gi)].map((m) => m[1] ?? '').filter(Boolean))];
}

/** A job log line that shows a credential refused. */
export const AUTH_FAILURE =
  /\b(?:401|unauthori[sz]ed|authentication[_ ](?:error|failed)|invalid[_ ](?:api[_ ]key|x-api-key|token|credentials?|bearer)|bad credentials|token (?:has )?expired|revoked)\b/i;

/** The requirements an ask defers to: "needs R1", "Depends on R117", "Duplicate of R34". */
export function dependsOn(text: string): string[] {
  return [...new Set([...text.matchAll(/\b(?:needs|depends\s+on|duplicate\s+of|same\s+as|blocked\s+by)\s+(R\d+)\b/gi)].map((m) => m[1] ?? '').filter(Boolean))];
}
