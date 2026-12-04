#!/usr/bin/env bash
# Isolated end-to-end check of the merge judge's Judge and Review steps, run verbatim from merge-judge.yml.
# Nothing is posted: `gh` is stubbed and records the review it would have posted. No production secret is read.
#   run.sh runner  — install, no token, invalid token, owner-reviewed path (no model credentials needed)
#   run.sh local   — the same plus real model runs: a valid change must be APPROVED, a deficient one REJECTED
set -uo pipefail
MODE=${1:?runner|local}
ROOT=$(git rev-parse --show-toplevel); H=$ROOT/.judge-harness
OUT=${OUT:-$(mktemp -d)}; mkdir -p "$OUT"; echo "work dir: $OUT"
step() { python3 - "$ROOT/.github/workflows/merge-judge.yml" "$1" <<'PY'
import sys, yaml
wf = yaml.safe_load(open(sys.argv[1]))
print(next(s['run'] for s in wf['jobs']['judge']['steps'] if s.get('name') == sys.argv[2]))
PY
}
JUDGE=$(step 'Judge'); REVIEW=$(step 'Review as the judge')
mkdir -p "$OUT/stub" && cat > "$OUT/stub/gh" <<'GH'
#!/usr/bin/env bash
# Stub for the forge: answers the head check, records the review instead of posting it.
case " $* " in
  *" -X POST "*) printf '%s\n' "$@" > "$POSTED"; echo POSTED_STUB ;;
  *pulls/*) echo "$HEAD_SHA" ;;
  *) echo "unexpected gh call: $*" >&2; exit 1 ;;
esac
GH
chmod +x "$OUT/stub/gh"
git -C "$ROOT" archive HEAD > "$OUT/trusted.tar"
fails=0
scenario() { # name token-mode mutation expect-event [expect-text]
  local name=$1 tok=$2 mut=$3 expect=$4 text=${5:-}
  local W=$OUT/$name; rm -rf "$W"; mkdir -p "$W/trusted" "$W/head" "$W/case"
  tar -x -C "$W/trusted" -f "$OUT/trusted.tar"; tar -x -C "$W/head" -f "$OUT/trusted.tar"; rm -rf "$W/trusted/.judge-harness" "$W/head/.judge-harness"
  ( cd "$W/head" && git init -q && git add -A && git -c user.name=h -c user.email=h@h commit -qm base )
  local title body
  case $mut in
    deficient)
      sed -i 's|  return RESERVED_WINDOWS_NAMES.test(stem) ? `_${safe}` : safe;|  return safe;|' "$W/head/server/domain/naming.ts"
      sed -i "s|  it('never returns an empty or reserved name'|  it.skip('never returns an empty or reserved name'|" "$W/head/tests/naming.test.ts"
      title='Simplify sanitizeFilename'; body=$(cat "$H/deficient-body.md") ;;
    valid)
      cp "$H/valid-doc.md" "$W/head/docs/MERGE-JUDGE.md"
      title='Document how to ask the merge judge for a judgment'; body=$(cat "$H/valid-body.md") ;;
    owner)
      echo '# harness' >> "$W/head/.github/CODEOWNERS"
      title='Touch CODEOWNERS'; body='Adds a comment line to CODEOWNERS.' ;;
  esac
  ( cd "$W/head" && git add -A && git diff --cached > "$W/case/diff.patch" && git diff --cached --name-only | sort -u > "$W/case/files.txt" )
  jq -n --arg t "$title" --arg b "$body" '{number: 0, title: $t, body: $b, state: "open", draft: false, base: {ref: "production"}, head: {sha: "harness0000", ref: "harness"}}' > "$W/case/pr.json"
  ( cd "$W" && node trusted/scripts/merge-judge.mjs protected trusted/.github/CODEOWNERS case/files.txt > case/protected.txt )
  local token=''
  case $tok in
    invalid) token='sk-ant-oat01-harness-invalid-token' ;;
    newline) token=$'sk-ant-oat01-harness-invalid-token\n' ;;
    apikey)  token='sk-ant-api03-harness-not-an-oauth-token' ;;
  esac
  local path=$PATH; [ "$tok" = real ] && { path=$OUT/realshim:$PATH; token='set-by-harness'; }
  ( cd "$W" && PATH=$path CLAUDE_CODE_OAUTH_TOKEN=$token bash --noprofile --norc -eo pipefail -c "$JUDGE" ) > "$W/judge.log" 2>&1
  local outcome=$([ $? = 0 ] && echo success || echo failure)
  ( cd "$W" && PATH=$OUT/stub:$PATH POSTED=$W/posted.txt GH_TOKEN=stub CLAUDE_CODE_OAUTH_TOKEN=$token PR=0 HEAD_SHA=harness0000 \
      GITHUB_REPOSITORY=Peyday007/V5 JUDGE_OUTCOME=$outcome bash --noprofile --norc -eo pipefail -c "$REVIEW" ) > "$W/review.log" 2>&1
  local event=$(grep -oE '^event=[A-Z_]+' "$W/posted.txt" 2>/dev/null | cut -d= -f2)
  local ok=yes; [ "$event" = "$expect" ] || ok=no
  if [ -n "$text" ] && ! grep -qiE "$text" "$W/judge.log" "$W/posted.txt" 2>/dev/null; then ok=no; fi
  [ $ok = yes ] || fails=$((fails+1))
  printf '%-4s %-22s judge=%-8s posted=%-16s expected=%s%s\n' "$ok" "$name" "$outcome" "${event:-none}" "$expect" "${text:+ + /$text/}"
  grep -hE '::error::|Claude Code\)' "$W/judge.log" | sed 's/^/       judge: /' | cut -c1-400
  grep -m1 -A0 '^body=' "$W/posted.txt" 2>/dev/null | cut -c1-200 | sed 's/^/       review: /'
}
scenario install-no-token   none    deficient COMMENT 'CLAUDE_CODE_OAUTH_TOKEN is not in the production environment'
scenario invalid-token      invalid deficient COMMENT 'model run failed'
scenario token-newline      newline deficient COMMENT 'carried whitespace; it was removed'
scenario token-wrong-kind   apikey  deficient COMMENT 'not a Claude Code OAuth token'
scenario owner-path         none    owner     COMMENT 'Owner review required'
if [ "$MODE" = local ]; then
  # The production token cannot leave the production environment; here the model is reached with this session's own
  # credentials, by a `claude` shim that drops the harness's placeholder token. The Judge step itself is unchanged.
  mkdir -p "$OUT/realshim"; printf '#!/usr/bin/env bash\nexec env -u CLAUDE_CODE_OAUTH_TOKEN "%s/bin/claude" "$@"\n' "$(npm prefix -g)" > "$OUT/realshim/claude"; chmod +x "$OUT/realshim/claude"
  scenario approve-valid    real    valid     APPROVE 'Approved by the merge judge'
  scenario reject-deficient real    deficient REQUEST_CHANGES 'Changes requested by the merge judge'
fi
echo "failures: $fails"; exit $fails
