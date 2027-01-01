#!/usr/bin/env bash
# Tests for games-service-pin.sh: a stub gh answers the GitHub API from files, a local bare repository stands in for
# origin. Run: .github/scripts/games-service-pin.test.sh
set -euo pipefail
command -v jq >/dev/null || { echo "::warning::games-service-pin.test.sh skipped: no jq on this runner"; exit 0; }
PIN="$(cd "$(dirname "$0")" && pwd)/games-service-pin.sh"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
export GIT_CONFIG_GLOBAL=/dev/null

# A stub gh: "gh api [-X METHOD] <path> [-f k=v]... [--jq expr]" answers from $FIXTURES/<METHOD path with every
# non-alphanumeric character as _>; a missing answer fails as gh does. Every call goes to $FIXTURES/.calls.
mkdir -p "$WORK/bin"
cat > "$WORK/bin/gh" <<'EOF'
#!/usr/bin/env bash
[ "$1" = api ] || exit 2
shift
method=GET path="" jqx="" fields=0
while [ $# -gt 0 ]; do
  case "$1" in
    -X) method=$2; shift 2 ;;
    -f) fields=1; shift 2 ;;
    --jq) jqx=$2; shift 2 ;;
    *) path=$1; shift ;;
  esac
done
[ "$fields" = 1 ] && [ "$method" = GET ] && method=POST
echo "$method $path" >> "$FIXTURES/.calls"
key=$(printf '%s %s' "$method" "$path" | tr -c 'A-Za-z0-9' '_')
[ -f "$FIXTURES/$key" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
if [ -n "$jqx" ]; then jq -r "$jqx" "$FIXTURES/$key"; else cat "$FIXTURES/$key"; fi
EOF
chmod +x "$WORK/bin/gh"
export PATH="$WORK/bin:$PATH"

OLD=1111111111111111111111111111111111111111
NEW=2222222222222222222222222222222222222222
TAG=v2026.12.10.1
GS=repos/klaushofrichter/games-service
R=repos/o/r

fixture() { # fixture <METHOD path> <json>
  printf '%s' "$2" > "$FIXTURES/$(printf '%s' "$1" | tr -c 'A-Za-z0-9' '_')"
}
# The usual world: a repository pinned to $OLD; games-service's latest release $TAG is $NEW, on production, ahead of it.
world() {
  rm -rf "$WORK/origin.git" "$WORK/repo"
  git init -q --bare "$WORK/origin.git"
  git init -q -b main "$WORK/repo"
  mkdir -p "$WORK/repo/.github/scripts"
  cp "$PIN" "$WORK/repo/.github/scripts/"
  printf '%s\n# games-service v2026.12.08.1 (its production release).\n' "${1:-$OLD}" > "$WORK/repo/games-service.ref"
  git -C "$WORK/repo" add . && git -C "$WORK/repo" commit -q -m code
  git -C "$WORK/repo" remote add origin "$WORK/origin.git"
  git -C "$WORK/repo" push -q origin main
  FIXTURES=$(mktemp -d "$WORK/fx.XXXX")
  export FIXTURES
  touch "$FIXTURES/.calls"
  fixture "GET $GS/releases?per_page=50" "[{\"tag_name\":\"v2026.12.09.2\",\"draft\":true,\"prerelease\":false},{\"tag_name\":\"local-table\",\"draft\":false,\"prerelease\":false},{\"tag_name\":\"v2026.12.10.0\",\"draft\":false,\"prerelease\":true},{\"tag_name\":\"$TAG\",\"draft\":false,\"prerelease\":false},{\"tag_name\":\"v2026.12.09.10\",\"draft\":false,\"prerelease\":false},{\"tag_name\":\"v2026.12.09.9\",\"draft\":false,\"prerelease\":false}]"
  fixture "GET $GS/commits/$TAG" "{\"sha\":\"$NEW\"}"
  fixture "GET $GS/compare/$NEW...production" '{"status":"identical"}'
  fixture "GET $GS/compare/$OLD...$NEW" '{"status":"ahead"}'
  fixture "GET $R/pulls?state=all&head=o:ci/games-service-$TAG&per_page=100" '[]'
  fixture "POST $R/pulls" '{"html_url":"https://github.com/o/r/pull/9"}'
  fixture "POST $R/actions/workflows/checks.yml/dispatches" '{}'
}
run_pin() { # leaves the exit status in $code and the output in $WORK/out
  code=0
  (cd "$WORK/repo" && GITHUB_REPOSITORY=o/r GITHUB_STEP_SUMMARY=/dev/null bash .github/scripts/games-service-pin.sh) > "$WORK/out" 2>&1 || code=$?
}

fails=0
expect() { # expect <name> <exit status> <text the output must contain>
  if [ "$code" != "$2" ] || ! grep -qF -- "$3" "$WORK/out"; then
    echo "FAIL $1: exit $code (expected $2), output:"; cat "$WORK/out"; fails=$((fails + 1)); return
  fi
  echo "ok   $1"
}
no_push() { # no_push <name>: origin has main only, and nothing was posted
  if [ "$(git -C "$WORK/origin.git" for-each-ref --format='%(refname)' refs/heads)" != refs/heads/main ] || grep -q '^POST' "$FIXTURES/.calls"; then
    echo "FAIL $1: pushed or posted"; fails=$((fails + 1))
  fi
}

world; run_pin
expect "a newer release: a branch and a pull request" 0 "opened https://github.com/o/r/pull/9"
got=$(git -C "$WORK/origin.git" show "ci/games-service-$TAG:games-service.ref")
[ "$(sed 's/#.*//' <<<"$got" | tr -d '[:space:]')" = "$NEW" ] || { echo "FAIL the branch pins $NEW: $got"; fails=$((fails + 1)); }
grep -qF "# games-service $TAG " <<<"$got" || { echo "FAIL the pin names its tag: $got"; fails=$((fails + 1)); }
[ "$(git -C "$WORK/origin.git" log -1 --format=%s "ci/games-service-$TAG")" = "ci: games-service $TAG" ] || { echo "FAIL commit subject"; fails=$((fails + 1)); }
[ "$(git -C "$WORK/origin.git" rev-parse main)" = "$(git -C "$WORK/repo" rev-parse main)" ] || { echo "FAIL main moved"; fails=$((fails + 1)); }
grep -qx "POST $R/pulls" "$FIXTURES/.calls" || { echo "FAIL no pull request"; fails=$((fails + 1)); }
grep -qx "POST $R/actions/workflows/checks.yml/dispatches" "$FIXTURES/.calls" || { echo "FAIL checks not started"; fails=$((fails + 1)); }
grep -q "merge" "$FIXTURES/.calls" && { echo "FAIL it must never merge"; fails=$((fails + 1)); }

world "$NEW"; run_pin
expect "pinned to the latest release already: nothing" 0 "already"
no_push "pinned already"

world
fixture "GET $R/pulls?state=all&head=o:ci/games-service-$TAG&per_page=100" '[{"number":8,"state":"closed"}]'
run_pin
expect "a pull request for that release exists (closed too): nothing" 0 "exists already"
no_push "pull request exists"

world
rm "$FIXTURES/$(printf '%s' "POST $R/pulls" | tr -c 'A-Za-z0-9' '_')"
run_pin
expect "the pull request cannot be opened: an error" 1 "Not Found"
git -C "$WORK/repo" switch -q main
fixture "POST $R/pulls" '{"html_url":"https://github.com/o/r/pull/9"}'
run_pin
expect "the next run opens it from the branch left behind" 0 "opened https://github.com/o/r/pull/9"

world
fixture "GET $GS/compare/$OLD...$NEW" '{"status":"behind"}'
run_pin
expect "the pin is newer than the release: nothing" 0 "is not behind"
no_push "pin newer"

world
fixture "GET $GS/compare/$NEW...production" '{"status":"diverged"}'
run_pin
expect "a release that is not on production: an error" 1 "not on its production branch"
no_push "not on production"

world
fixture "GET $GS/releases?per_page=50" '[{"tag_name":"local-table","draft":false,"prerelease":false}]'
run_pin
expect "no release tagged with a version: an error" 1 "has no release vYYYY.MM.DD.N"
no_push "bad tag"

world
rm "$FIXTURES/$(printf '%s' "GET $GS/releases?per_page=50" | tr -c 'A-Za-z0-9' '_')"
run_pin
expect "the API does not answer: an error" 1 "Not Found"
no_push "API error"

world main; run_pin
expect "a branch name as the pin (before this workflow): a pull request" 0 "opened https://github.com/o/r/pull/9"

[ "$fails" = 0 ] || { echo "$fails failed"; exit 1; }
echo "all passed"
