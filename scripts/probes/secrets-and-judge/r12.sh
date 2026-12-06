#!/bin/bash
# "Do not pursue unrelated improvements." (owner, 2026-12-04T10:37Z) — every PR merged into production from the
# sessions holding this assignment (branches dreamy-carson / execution-repair-glass-balls-wyjmoh, and the continuation
# branches claude/judge-continuation-*) since that instruction, classified from its own title and changed paths and
# never from its branch name. The owner's scope after that message: the judge, the secrets migration and their
# enforcement (10:37, 11:11, 11:54, 20:53), and "Continue both glass-ball objectives" (20:53).
#   ENFORCEMENT  every changed path is enforcement code, or the title names it;
#   GLASS-BALL   the title names a glass ball, or most of its non-test paths are glass-ball code — the files the
#                title-named glass-ball PRs changed, or the goal/cash planner directories they live in;
#   RELEASE-GATE a test-only change, or a title that restores a red Deploy or release gate.
# Anything else is UNRELATED and fails the probe.
set -euo pipefail
python3 - <<'PY'
import json, re, subprocess, sys
REPO = 'Peyday007/V5'
gh = lambda p: json.loads(subprocess.run(['gh', 'api', p], capture_output=True, text=True, check=True).stdout)
prs = {}
for pg in (1, 2, 3):
    for p in gh(f'repos/{REPO}/pulls?state=closed&base=production&sort=updated&direction=desc&per_page=100&page={pg}'):
        if p['merged_at'] and p['merged_at'] > '2026-12-04T10:37:37Z' and re.search(r'dreamy-carson|wyjmoh|judge-continuation', p['head']['ref']):
            prs[p['number']] = p['title']
assert prs, 'no merged PRs found'
files = {n: [f['filename'] for f in gh(f'repos/{REPO}/pulls/{n}/files?per_page=100')] for n in prs}
ENF = re.compile(r'^(\.claude/|\.github/|scripts/(probes/|merge-judge|finish|engineering-trial|intent\.ts)|docs/engineering-trial/'
                 r'|docs/ARCHITECTURE-RECORD\.md|server/domain/(ownerAsk|engineering)|server/services/engineering/|server/mcp/engineeringTools'
                 r'|tests/(finishJob|engineering|mergeJudge|canonicalHooks|ownerDependence))')
GB_TITLE = re.compile(r'glass.ball|\bGB[12]\b|\b[GLM][0-9]+\b|free-form planner|§124', re.I)
GB_DIRS = re.compile(r'^(server/services/(goals|cash)/|docs/(glass-balls|execution-repair)/)')
gb_files = {f for n, t in prs.items() if GB_TITLE.search(t) for f in files[n] if not f.startswith('tests/')}
bad = 0
for n in sorted(prs):
    t, fs = prs[n], files[n]
    code = [f for f in fs if not f.startswith('tests/')]
    if all(ENF.search(f) for f in fs) or re.search(r'judge|enforce|finish|ruleset|codeowners|secret|continuation|owner.ask|hooks', t, re.I):
        c = 'ENFORCEMENT'
    elif GB_TITLE.search(t) or (code and sum(f in gb_files or bool(GB_DIRS.search(f)) for f in code) * 2 > len(code)):
        c = 'GLASS-BALL'
    elif not code or re.search(r'restores Deploy|release gate', t, re.I):
        c = 'RELEASE-GATE'
    else:
        c = 'UNRELATED'; bad += 1
    print(f'#{n} {c} ({len(fs)} files) {t}')
if bad: print(f'{bad} unrelated merge(s) above'); sys.exit(1)
print(f'{len(prs)} merged PRs: enforcement, glass-ball or release-gate work only; none unrelated')
PY
