#!/usr/bin/env bash
# Prints the notes of a release of this repository, as the cluster's rule sets them (E-017, ge150pro-game E-042, games-service D-386):
# a summary of the commits since the previous release (as Tasker's scripts/release-notes.sh: each subject in bold with
# its message below it), a link comparing the two versions, then "Verified at release": what release.yml itself checked.
# `--title` prints the release's title instead: the tag and the game version(s).
# release.yml runs it on every push to production (a merged release PR). Render it locally with stub values:
#   TAG=v2026.12.05.1 PREV=origin/production~1 END=origin/production CHECKED_AT=2026-12-05T12:00:00Z GITHUB_RUN_ID=1 \
#   GITHUB_REPOSITORY=klaushofrichter/smartbox-game scripts/release-notes.sh
#
#   TAG                the new release's tag (required)
#   GITHUB_REPOSITORY  owner/repository (required)
#   CHECKED_AT, GITHUB_RUN_ID  when and by which run it was checked (required for the notes, not for --title)
#   END                the commit released (default HEAD: production's commit)
#   PREV               the previous release, a tag or a commit. Default: the newest release tag (vYYYY.MM.DD.N) before
#                      END; without one (the first release) BEFORE, else END's first parent: production before the merge
#   BEFORE             production's commit before this push (github.event.before)
#   PR_NUMBER, PR_HEAD the merged release PR and its head commit (empty: none found)
#   MAIN_SHA           main's commit when the release ran (default: origin/main, when there is one)
#   CHECKS             the check runs of the release PR's head, one "name=conclusion" per line (empty: none found)
#   GITHUB_SERVER_URL  default https://github.com
set -euo pipefail
: "${TAG:?}" "${GITHUB_REPOSITORY:?}"
SERVER="${GITHUB_SERVER_URL:-https://github.com}"
REPO_URL="$SERVER/$GITHUB_REPOSITORY"
cd "$(dirname "$0")/.."

end=$(git rev-parse --verify "${END:-HEAD}^{commit}")
first=""
prev=${PREV:-$(git tag --list 'v*' --sort=-v:refname --merged "$end" | grep -E '^v[0-9]{4}\.[0-9]{2}\.[0-9]{2}\.[0-9]+$' | grep -vx "$TAG" | head -1 || true)}
if [ -z "$prev" ]; then
  first=1
  if [ -n "${BEFORE:-}" ] && [ -z "$(printf '%s' "$BEFORE" | tr -d 0)" ]; then BEFORE=""; fi # a new branch: 000…0
  if [ -n "${BEFORE:-}" ] && git rev-parse -q --verify "$BEFORE^{commit}" >/dev/null && git merge-base --is-ancestor "$BEFORE" "$end"; then
    prev=$BEFORE
  else
    prev=$(git rev-parse --verify "$end^1")
  fi
fi
prev_sha=$(git rev-parse --verify "$prev^{commit}")
short() { git rev-parse --short "$1"; }

# The games: "<folder> <name> <version>" at a commit, one per line.
games_at() {
  local path
  git ls-tree -r --name-only "$1" -- games | grep -E '^games/[^/]+/manifest\.json$' | while read -r path; do
    git show "$1:$path" | jq -r --arg d "${path%/manifest.json}" '"\($d)\t\(.name)\t\(.version)"'
  done
}
now_games=$(games_at "$end")
before_games=$(games_at "$prev_sha" || true)
version_before() { printf '%s\n' "$before_games" | awk -F'\t' -v d="$1" '$1 == d { print $3 }'; }

if [ "${1:-}" = "--title" ]; then
  if [ "$(printf '%s\n' "$now_games" | grep -c .)" = 1 ]; then
    IFS=$'\t' read -r _ name version <<<"$now_games"
    printf '%s · %s %s\n' "$TAG" "$name" "$version"
  else
    changed=""
    while IFS=$'\t' read -r dir name version; do
      [ "$(version_before "$dir")" = "$version" ] || changed+="${changed:+, }$name $version"
    done <<<"$now_games"
    printf '%s · %s\n' "$TAG" "${changed:-no game changed}"
  fi
  exit 0
fi
: "${CHECKED_AT:?}" "${GITHUB_RUN_ID:?}"
# The summary (as Tasker's scripts/release-notes.sh): every commit since the previous release, oldest first, its
# subject in bold with its message below it; merge commits and the Co-Authored-By, Claude-Session and Signed-off-by
# lines left out (in any case: squash merges write "Co-authored-by"), and so are blank lines in a row and the "-----"
# a squash merge ends with. Commits that change games/ first.
section() { # $1 = title, $2 = "game" or "other"
  local out="" sha kind subject body
  while read -r sha; do
    [ -n "$sha" ] || continue
    if git diff-tree --no-commit-id --name-only -r "$sha" | grep -q '^games/'; then kind=game; else kind=other; fi
    [ "$kind" = "$2" ] || continue
    subject=$(git log -1 --format=%s "$sha")
    body=$(git log -1 --format=%b "$sha" | grep -viE '^(Co-Authored-By|Claude-Session|Signed-off-by):' | cat -s |
      awk '{ l[NR] = $0 } END { n = NR; while (n > 0 && l[n] ~ /^[[:space:]]*-*[[:space:]]*$/) n--; for (i = 1; i <= n; i++) print l[i] }' || true)
    out+="- **${subject}**"$'\n'
    if [ -n "$body" ]; then out+=$(printf '%s\n' "$body" | sed -e 's/^/  /' -e 's/^  $//')$'\n'; fi
  done < <(git log --no-merges --reverse --format=%H "$prev_sha..$end")
  if [ -n "$out" ]; then printf '### %s\n\n%s\n' "$1" "$out"; fi
  return 0
}
section "Changes to the game" game
section "Tests, documentation and development" other
if [ -z "$(git log --no-merges --format=%H "$prev_sha..$end" | head -1)" ]; then printf 'No commits since the previous release.\n\n'; fi
if [ -n "$first" ]; then
  printf 'First release: [compare with production before it, %s...%s](%s/compare/%s...%s)\n' "$(short "$prev_sha")" "$TAG" "$REPO_URL" "$prev_sha" "$TAG"
else
  printf '[Compare %s...%s](%s/compare/%s...%s)\n' "$prev" "$TAG" "$REPO_URL" "$prev" "$TAG"
fi

printf '\n### Verified at release\n\n'
main=${MAIN_SHA:-$(git rev-parse -q --verify origin/main || true)}
if [ -n "${PR_NUMBER:-}" ] && [ -n "${PR_HEAD:-}" ]; then
  line="- Production \`$(short "$end")\` is the merge of release PR [#$PR_NUMBER]($REPO_URL/pull/$PR_NUMBER)"
  if ! git rev-parse -q --verify "$PR_HEAD^{commit}" >/dev/null; then
    line+="; the PR's head \`${PR_HEAD:0:7}\` is not in this checkout, so the files were not compared"
  else
    if git diff --quiet "$PR_HEAD" "$end"; then
      line+="; its files are exactly those of the PR's merged head \`$(short "$PR_HEAD")\`"
    else
      line+="; **its files differ from the PR's merged head \`$(short "$PR_HEAD")\`**"
    fi
    if [ -z "$main" ]; then
      line+=" (main's commit not known)"
    elif [ "$(git rev-parse "$main")" = "$(git rev-parse "$PR_HEAD")" ]; then
      line+=", which is \`main\` at release time"
    else
      line+=", while \`main\` is at \`$(short "$main")\` at release time (it moved on after the merge)"
    fi
  fi
  printf '%s\n' "$line"
else
  printf -- '- No merged release PR found for production `%s`' "$(short "$end")"
  if git rev-parse -q --verify "$end^2" >/dev/null; then
    if git diff --quiet "$end^2" "$end"; then printf '; its files are exactly those of the merged `%s`' "$(short "$end^2")"
    else printf '; its files differ from the merged `%s`' "$(short "$end^2")"; fi
  fi
  printf '\n'
fi
while IFS=$'\t' read -r dir name version; do
  [ -n "$dir" ] || continue
  was=$(version_before "$dir")
  if [ -z "$was" ]; then state="new since the previous release"
  elif [ "$was" = "$version" ]; then state="unchanged"
  else state="changed from $was"; fi
  printf -- '- %s (`%s/manifest.json`): version %s, %s\n' "$name" "$dir" "$version" "$state"
done <<<"$now_games"
if [ -n "${PR_HEAD:-}" ] && [ -n "$(printf '%s' "${CHECKS:-}" | tr -d '[:space:]')" ]; then
  total=0 bad=""
  list=""
  while IFS='=' read -r name conclusion; do
    [ -n "$name" ] || continue
    total=$((total + 1))
    list+="${list:+, }\`$name\` $conclusion"
    case "$conclusion" in success | skipped | neutral) ;; *) bad+="${bad:+, }$name" ;; esac
  done < <(printf '%s\n' "$CHECKS" | sort -u)
  if [ -z "$bad" ]; then summary="all $total passed (or were skipped)"; else summary="**not all passed: $bad**"; fi
  printf -- '- Checks on the release PR'"'"'s head `%s`: %s: %s\n' "${PR_HEAD:0:7}" "$summary" "$list"
elif [ -n "${PR_HEAD:-}" ]; then
  printf -- '- Checks on the release PR'"'"'s head `%s`: none found\n' "${PR_HEAD:0:7}"
else
  printf -- '- Checks: none read, since no release PR was found\n'
fi
printf -- '- Checked at %s by [run %s](%s/actions/runs/%s)\n' "$CHECKED_AT" "$GITHUB_RUN_ID" "$REPO_URL" "$GITHUB_RUN_ID"
