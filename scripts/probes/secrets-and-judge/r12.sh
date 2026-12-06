#!/bin/bash
# "Do not pursue unrelated improvements." (owner, 2026-12-04T10:37Z) — every PR merged into production from the
# sessions holding this assignment (branches dreamy-carson / execution-repair-glass-balls-wyjmoh, and the continuation
# branches claude/judge-continuation-*) since that instruction is classified from its changed paths alone. A title
# never decides a class. The owner's scope after that message: the judge, the secrets migration and their enforcement
# (10:37, 11:11, 11:54, 20:53), and "Continue both glass-ball objectives" (20:53).
#   ENFORCEMENT  every non-test path is enforcement code (hooks, workflows, the judge, the finish checker, the trial,
#                the owner-ask gate, the engineering policy) or this assignment's probes;
#   GLASS-BALL   every non-test path is glass-ball code: the goal planner (GB1) and opportunity discovery (GB2) and
#                their records;
#   MIXED        every non-test path is in one of the two;
#   TEST-ONLY    only tests changed, and every module those tests import (at the PR's head) is in scope;
#   JUDGE-TRIAL  the named PRs the owner's "test the independent merge judge on a real pull request" was run on: each
#                must be test-only, one file, and carry both a CHANGES_REQUESTED and an APPROVED review by the judge;
#   GATE-REPAIR  at most two files, merged while one of the last three completed runs of the canonical gate
#                (Postgres suite or Deploy on production) before the merge had failed — a repair of a red gate the
#                in-scope work needed, read from the forge, never from the title.
# Anything else is UNRELATED and fails. Listings are paginated to the end; a truncated file list fails.
set -euo pipefail
python3 - <<'PY'
import base64, json, re, subprocess, sys
REPO, JUDGE = 'Peyday007/V5', 'tonycapecod'
def gh(p):
    return json.loads(subprocess.run(['gh', 'api', p], capture_output=True, text=True, check=True).stdout)
def pages(p):
    out, pg = [], 1
    while True:
        b = gh(f'{p}{"&" if "?" in p else "?"}per_page=100&page={pg}')
        out += b
        if len(b) < 100: return out
        pg += 1
ENF = re.compile(r'^(\.claude/|\.github/|scripts/(probes/secrets-and-judge/|merge-judge|finish|engineering-trial|intent\.ts)'
                 r'|docs/engineering-trial/|docs/MERGE-JUDGE\.md|docs/ARCHITECTURE-RECORD\.md|server/domain/(ownerAsk|engineering)'
                 r'|server/services/engineering/|server/mcp/engineeringTools)')
GB = re.compile(r'^(server/services/(goals|cash|knowledge|industry)/|server/domain/(commercialKnowledge|paymentNature)\.ts'
                r'|server/repos/(cashCardFacts|objectiveReadings)\.ts|server/services/operator/actions\.ts|scripts/goalsCli\.ts'
                r'|docs/(glass-balls|execution-repair)/|objectives/programs/(planning-system|research-system)/)')
JUDGE_TRIAL = {1607}
prs = [p for p in pages(f'repos/{REPO}/pulls?state=closed&base=production&sort=created&direction=desc')
       if p['merged_at'] and p['merged_at'] > '2026-12-04T10:37:37Z' and re.search(r'dreamy-carson|wyjmoh|judge-continuation', p['head']['ref'])]
assert prs, 'no merged PRs found'
def imports(path, sha):
    try: src = base64.b64decode(gh(f'repos/{REPO}/contents/{path}?ref={sha}')['content']).decode()
    except subprocess.CalledProcessError: return None
    return [re.sub(r'^(\.\./)+', '', m) for m in re.findall(r"from '(\.\./[^']+)'", src)]
gate = sorted((r for wf in ('postgres-suite.yml', 'deploy.yml')
               for r in gh(f'repos/{REPO}/actions/workflows/{wf}/runs?branch=production&status=completed&per_page=100')['workflow_runs']
               if r['conclusion'] != 'cancelled'), key=lambda r: r['created_at'], reverse=True)
def gate_red(at):
    before = [r for r in gate if r['created_at'] < at][:3]
    return len(before) == 3 and any(r['conclusion'] != 'success' for r in before)
bad = 0
for p in sorted(prs, key=lambda p: p['number']):
    n, fs = p['number'], [f['filename'] for f in pages(f'repos/{REPO}/pulls/{p["number"]}/files')]
    if len(fs) != gh(f'repos/{REPO}/pulls/{n}')['changed_files']:
        print(f'#{n} file list truncated'); sys.exit(1)
    code = [f for f in fs if not f.startswith('tests/')]
    if code and all(ENF.search(f) for f in code): c = 'ENFORCEMENT'
    elif code and all(GB.search(f) for f in code): c = 'GLASS-BALL'
    elif code and all(ENF.search(f) or GB.search(f) for f in code): c = 'MIXED'
    elif not code and n in JUDGE_TRIAL:
        st = {r['state'] for r in pages(f'repos/{REPO}/pulls/{n}/reviews') if r['user']['login'] == JUDGE}
        c = 'JUDGE-TRIAL' if len(fs) == 1 and {'CHANGES_REQUESTED', 'APPROVED'} <= st else 'UNRELATED'
    elif not code:
        mods = [imports(f, p['head']['sha']) for f in fs]
        ok = all(m is not None and m and all(ENF.search(x) or GB.search(x) for x in m) for m in mods)
        c = 'TEST-ONLY' if ok else 'UNRELATED'
    else: c = 'UNRELATED'
    if c == 'UNRELATED' and len(fs) <= 2 and gate_red(p['merged_at']): c = 'GATE-REPAIR'
    if c == 'UNRELATED':
        bad += 1; print(f'#{n} UNRELATED {p["title"]}: ' + ', '.join(f for f in code if not (ENF.search(f) or GB.search(f))) or 'tests')
    else: print(f'#{n} {c} ({len(fs)} files) {p["title"]}')
if bad: print(f'{bad} unrelated merge(s) above'); sys.exit(1)
print(f'{len(prs)} merged PRs, classified by path: enforcement, glass-ball, in-scope tests, the judge trial or a red-gate repair; none unrelated')
PY
