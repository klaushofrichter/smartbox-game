#!/usr/bin/env bash
# Tests for already-tested.sh: a stub curl answers the GitHub API from files, a local repository stands in for
# games-service. Run: .github/scripts/already-tested.test.sh
set -euo pipefail
# Without jq the gate cannot read the API, so it always runs the full suite; there is nothing else to test.
command -v jq >/dev/null || { echo "::warning::already-tested.test.sh skipped: no jq on this runner"; exit 0; }
GATE="$(cd "$(dirname "$0")" && pwd)/already-tested.sh"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
export GIT_CONFIG_GLOBAL=/dev/null

# A stub curl: the answer for URL is $FIXTURES/<URL with every non-alphanumeric character as _>, with an optional
# .code file next to it (default 200); a missing answer is a 404.
mkdir -p "$WORK/bin"
cat > "$WORK/bin/curl" <<'EOF'
#!/usr/bin/env bash
# With -D, the answer goes to the headers file; with -f, a status of 400 or more fails as curl does (exit 22).
out=/dev/stdout url="" headers="" fail=0 write=0
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out=$2; shift 2 ;;
    -D) headers=$2; shift 2 ;;
    -w) write=1; shift 2 ;;
    -H | --max-time) shift 2 ;;
    -f* | -*f*) fail=1; shift ;;
    http*) url=$1; shift ;;
    *) shift ;;
  esac
done
key=$(printf '%s' "${url#https://api.github.com/}" | tr -c 'A-Za-z0-9' '_')
echo "$url" >> "$FIXTURES/.asked"
code=404 body='{"message":"Not Found"}'
if [ -f "$FIXTURES/$key" ]; then code=$(cat "$FIXTURES/$key.code" 2>/dev/null || echo 200); body=$(cat "$FIXTURES/$key"); fi
if [ -n "$headers" ]; then printf '%s\n' "$body" > "$headers"; else printf '%s\n' "$body" > "$out"; fi
[ "$fail" = 1 ] && [ "$code" -ge 400 ] && exit 22
[ "$write" = 1 ] && printf '%s' "$code"
exit 0
EOF
chmod +x "$WORK/bin/curl"
export PATH="$WORK/bin:$PATH"

# games-service, and the repository under test with a release merge commit checked out.
git init -q -b main "$WORK/gs" && git -C "$WORK/gs" commit -q --allow-empty -m one
GS_OLD=$(git -C "$WORK/gs" rev-parse HEAD)
git -C "$WORK/gs" commit -q --allow-empty -m two
GS=$(git -C "$WORK/gs" rev-parse HEAD)
git init -q -b main "$WORK/repo"
echo main > "$WORK/repo/games-service.ref"
git -C "$WORK/repo" add . && git -C "$WORK/repo" commit -q -m code
TREE=$(git -C "$WORK/repo" rev-parse 'HEAD^{tree}')
SHA=$(git -C "$WORK/repo" rev-parse HEAD)

R=repos/o/r
HEAD=1111111111111111111111111111111111111111 # the release PR's head: main's tip
PRHEAD=2222222222222222222222222222222222222222 # the head of the PR that became main's tip
OTHER=3333333333333333333333333333333333333333

fixture() { # fixture <url> <json> [code]
  local key
  key=$(printf '%s' "$1" | tr -c 'A-Za-z0-9' '_')
  printf '%s' "$2" > "$FIXTURES/$key"
  if [ $# -gt 2 ]; then printf '%s' "$3" > "$FIXTURES/$key.code"; fi
}
runs() { # runs <sha> <check> <id:conclusion>...
  local sha=$1 name=$2 items="" id c
  shift 2
  for r in "$@"; do
    id=${r%%:*} c=${r#*:}
    items="$items${items:+,}{\"id\":$id,\"status\":\"completed\",\"conclusion\":\"$c\",\"app\":{\"slug\":\"github-actions\"},\"html_url\":\"https://github.com/o/r/actions/runs/9$id/job/$id\"}"
  done
  fixture "$R/commits/$sha/check-runs?check_name=$name&filter=all&per_page=100" "{\"total_count\":$#,\"check_runs\":[$items]}"
}
annotated() { # annotated <id> <title> <message>
  fixture "$R/check-runs/$1/annotations?per_page=100" "[{\"title\":\"$2\",\"message\":\"$3\",\"annotation_level\":\"notice\"}]"
}
unannotated() { fixture "$R/check-runs/$1/annotations?per_page=100" "[]"; }

# The usual world: main's tip has the release tree and came from PR head $PRHEAD, where test and e2e passed with
# today's games-service.
base_world() {
  FIXTURES=$(mktemp -d "$WORK/fx.XXXX")
  export FIXTURES
  fixture "$R/branches/production" '{"protection":{"required_status_checks":{"contexts":["test","e2e","codeql"]}}}'
  fixture "$R/commits?sha=main&per_page=30" "[{\"sha\":\"$HEAD\",\"commit\":{\"tree\":{\"sha\":\"$TREE\"}}},{\"sha\":\"$OTHER\",\"commit\":{\"tree\":{\"sha\":\"0000000000000000000000000000000000000000\"}}}]"
  fixture "$R/commits/$HEAD/pulls?per_page=100" "[{\"number\":7,\"head\":{\"sha\":\"$PRHEAD\"}},{\"number\":8,\"head\":{\"sha\":\"$HEAD\"}}]"
  runs "$HEAD" test
  runs "$HEAD" e2e
  runs "$PRHEAD" test 101:success
  runs "$PRHEAD" e2e 102:success
  annotated 101 Tested "tree=$TREE setup=games-service=$GS"
  annotated 102 Tested "tree=$TREE setup=games-service=$GS"
}

run_gate() { # run_gate [release=true]; leaves the outputs in $OUTPUT and the summary in $SUMMARY_FILE
  OUTPUT=$(mktemp "$WORK/out.XXXX") SUMMARY_FILE=$(mktemp "$WORK/sum.XXXX")
  (cd "$WORK/repo" && env -u GAMES_SERVICE_REF GITHUB_OUTPUT="$OUTPUT" GITHUB_STEP_SUMMARY="$SUMMARY_FILE" GITHUB_REPOSITORY=o/r \
    GITHUB_SHA="$SHA" GITHUB_TOKEN=x GATE_RELEASE="${1:-true}" GATE_CHECK=test GATE_CHECKS="${CHECKS-test, e2e}" \
    GATE_RUNS_ANYWAY="${RUNS_ANYWAY-codeql}" GATE_HEAD_SHA="$HEAD" GATE_MAIN=main GATE_BASE=production \
    GATE_GAMES_SERVICE_URL="${GS_URL-$WORK/gs}" GATE_INPUTS="${INPUTS:-}" GATE_SETUP_VARS="${SETUP_VARS:-}" GATE_UNPINNED="${UNPINNED:-}" \
    CI_DEPTH="${CI_DEPTH:-}" bash "$GATE") > "$WORK/stdout"
}

fails=0
expect() { # expect <name> <tested> [text that stdout or the summary must contain]
  local got
  got=$(sed -n 's/^tested=//p' "$OUTPUT")
  if [ "$got" != "$2" ]; then
    echo "FAIL $1: tested=$got, expected $2"; cat "$WORK/stdout" "$SUMMARY_FILE"; fails=$((fails + 1)); return
  fi
  if [ -n "${3:-}" ] && ! grep -qF -- "$3" "$WORK/stdout" "$SUMMARY_FILE"; then
    echo "FAIL $1: no '$3' in"; cat "$WORK/stdout" "$SUMMARY_FILE"; fails=$((fails + 1)); return
  fi
  echo "ok   $1"
}

base_world; run_gate false
expect "a PR into main records what it tests" false "::notice title=Tested::tree=$TREE setup=games-service=$GS"
grep -qx "games_service=$GS" "$OUTPUT" || { echo "FAIL games_service output"; fails=$((fails + 1)); }
[ ! -s "$FIXTURES/.asked" ] || { echo "FAIL a PR into main asked the API"; fails=$((fails + 1)); }

base_world; run_gate
expect "same tree and setup passed: already tested" true \
  "already tested on $PRHEAD with games-service $GS (run https://github.com/o/r/actions/runs/9101)"
grep -qF "branch protection on production requires: test,e2e,codeql" "$SUMMARY_FILE" || { echo "FAIL the summary names the required checks"; fails=$((fails + 1)); }
grep -q "title=Tested::" "$WORK/stdout" && { echo "FAIL an already-tested run must not record a tested tree"; fails=$((fails + 1)); }

base_world
fixture "$R/commits?sha=main&per_page=30" "[{\"sha\":\"$OTHER\",\"commit\":{\"tree\":{\"sha\":\"0000000000000000000000000000000000000000\"}}}]"
fixture "$R/commits/$HEAD/pulls?per_page=100" "[{\"number\":8,\"head\":{\"sha\":\"$HEAD\"}}]"
run_gate
expect "a different tree: full suite" false "title=Full suite::no run passed"

base_world
annotated 101 Tested "tree=0000000000000000000000000000000000000000 setup=games-service=$GS"
run_gate
expect "runs on another tree say nothing: full suite" false "title=Full suite::no run passed"

base_world
runs "$PRHEAD" e2e 102:success 103:failure
annotated 103 Tested "tree=$TREE setup=games-service=$GS"
run_gate
expect "one check failed last on the same code: full suite" false "e2e failed or was cancelled"

base_world
runs "$PRHEAD" e2e 102:success 103:failure
unannotated 103
run_gate
expect "a newer failed run that recorded nothing: full suite" false "e2e failed or was cancelled"

base_world
runs "$PRHEAD" e2e 102:success 103:cancelled
annotated 103 Tested "tree=$TREE setup=games-service=$GS"
run_gate
expect "a newer run of the same code and setup, cancelled: full suite" false "e2e failed or was cancelled"

base_world
runs "$PRHEAD" e2e 102:success 103:cancelled
unannotated 103
run_gate
expect "a newer run cancelled before it recorded anything is passed over" true "already tested on $PRHEAD"

base_world
runs "$PRHEAD" e2e 102:success 104:success
annotated 104 "Already tested" "already tested on x"
run_gate
expect "runs that skipped as already tested are passed over" true "already tested on $PRHEAD"

base_world
fixture "$R/commits?sha=main&per_page=30" '{"message":"Server Error"}' 500
run_gate
expect "an API error: full suite" false "HTTP 500"

base_world
fixture "$R/check-runs/102/annotations?per_page=100" 'not json'
run_gate
expect "an unreadable answer: full suite" false "title=Full suite::"

base_world
annotated 101 Tested "tree=$TREE setup=games-service=$GS_OLD"
annotated 102 Tested "tree=$TREE setup=games-service=$GS_OLD"
run_gate
expect "same tree, another games-service commit: full suite" false "title=Tested::tree=$TREE setup=games-service=$GS"

base_world
unannotated 101
unannotated 102
run_gate
expect "setup not recorded: full suite" false "title=Full suite::no run passed"

base_world
SETUP_VARS=CI_DEPTH CI_DEPTH=full run_gate
expect "a variable of the setup differs (quick on main, full now): full suite" false "setup=games-service=$GS;CI_DEPTH=full"

base_world
annotated 101 Tested "tree=$TREE setup=games-service=$GS;CI_DEPTH=full"
annotated 102 Tested "tree=$TREE setup=games-service=$GS;CI_DEPTH=full"
SETUP_VARS=CI_DEPTH CI_DEPTH=full run_gate
expect "the same variables: already tested" true "already tested on $PRHEAD"

base_world
fixture "$R/branches/production" '{"protection":{"required_status_checks":{"contexts":["test","e2e","codeql","lint"]}}}'
run_gate
expect "a required check the gate does not cover: full suite" false "required check 'lint'"

base_world
fixture "$R/branches/production" '{"message":"Resource not accessible by integration"}' 403
run_gate
expect "branch protection unreadable: the workflow's list" true "not readable here (HTTP 403): the workflow's list"

base_world
UNPINNED="firmware packages" run_gate
expect "inputs fetched at run time that nobody records: full suite" false "firmware packages"

base_world
echo 'no-such-branch' > "$WORK/repo/games-service.ref"
run_gate
echo main > "$WORK/repo/games-service.ref"
expect "games-service's ref does not resolve: full suite" false "could not be resolved"

base_world
printf '%s\n# games-service v2026.12.08.1 (its production release), a comment\n' "$GS" > "$WORK/repo/games-service.ref"
run_gate
echo main > "$WORK/repo/games-service.ref"
expect "games-service.ref pins a commit, with a comment: that commit is the setup" true "with games-service $GS"

base_world
(cd "$WORK/repo" && git commit -q --allow-empty -m moved)
run_gate
(cd "$WORK/repo" && git reset -q --hard "$SHA")
expect "the checkout is not the commit under test: full suite" false "not the commit under test"

# games-service itself: no games-service, a check name with spaces, another repository's commit and a base image.
DIGEST=sha256:$(printf 'a%.0s' $(seq 64))
docker_world() {
  base_world
  fixture "https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/node:pull" '{"token":"t"}'
  fixture "https://registry-1.docker.io/v2/library/node/manifests/26-slim" "HTTP/1.1 200 OK"$'\r\n'"Docker-Content-Digest: $DIGEST"$'\r'
  fixture "$R/branches/production" '{"protection":{"required_status_checks":{"contexts":["test","e2e","codeql"]}}}'
  runs "$HEAD" "e2e%20%281%2F2%29"
  runs "$HEAD" "e2e%20%282%2F2%29"
  runs "$PRHEAD" "e2e%20%281%2F2%29" 102:success
  runs "$PRHEAD" "e2e%20%282%2F2%29" 103:success
  for id in 101 102 103; do annotated $id Tested "tree=$TREE setup=other=$GS;node=$DIGEST"; done
}
INPUTS="other git $WORK/gs main
node docker node:26-slim"
docker_world
GS_URL="" CHECKS="test, e2e (1/2),e2e (2/2)" RUNS_ANYWAY="codeql,e2e" run_gate
expect "no games-service; a commit, a base image and check names with spaces: already tested" true \
  "already tested on $PRHEAD with other $GS, node $DIGEST (run"
grep -qx "node=$DIGEST" "$OUTPUT" && grep -qx "other=$GS" "$OUTPUT" || { echo "FAIL the inputs' outputs"; fails=$((fails + 1)); }

docker_world
annotated 103 Tested "tree=$TREE setup=other=$GS;node=sha256:$(printf 'b%.0s' $(seq 64))"
GS_URL="" CHECKS="test, e2e (1/2),e2e (2/2)" RUNS_ANYWAY="codeql,e2e" run_gate
expect "same tree, another base image: full suite" false "no run passed"

docker_world
fixture "https://registry-1.docker.io/v2/library/node/manifests/26-slim" 'denied' 401
GS_URL="" CHECKS="test, e2e (1/2),e2e (2/2)" RUNS_ANYWAY="codeql,e2e" run_gate
expect "a base image that does not resolve: full suite" false "node could not be resolved"
grep -qx "node=" "$OUTPUT" || { echo "FAIL an unresolved input's output is empty"; fails=$((fails + 1)); }

docker_world
GS_URL="" CHECKS="test, e2e (1/2),e2e (2/2)" RUNS_ANYWAY="codeql" run_gate
expect "a required check that only collects gated jobs must be named: full suite" false "required check 'e2e'"
INPUTS=""

if [ "$fails" -gt 0 ]; then echo "$fails failure(s)"; exit 1; fi
echo "all passed"
