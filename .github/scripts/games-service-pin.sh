#!/usr/bin/env bash
# Keeps the games-service pin fresh (.github/workflows/games-service-pin.yml, daily). games-service.ref names the
# games-service commit every check is tested against (first line: a full commit, a games-service production release;
# lines from "#" on are comments). When games-service's latest release (a tag vYYYY.MM.DD.N on its production branch)
# is a newer commit than the pin, this pushes a branch ci/games-service-<tag> that moves the pin there and opens a pull
# request "ci: games-service <tag>" into main. It never merges: the pull request runs the full suite against the new
# games-service (its setup differs from every earlier run) and is merged like any other once green.
#
# Nothing happens when the pin is that commit already, when the pin is not behind it (a newer pin by hand), or when a
# pull request from that branch exists, open or closed (a closed one is an answer; the next release proposes again).
# A pull request opened with the workflow's token starts no workflow, so its checks are started by hand on its branch
# (workflow_dispatch of checks.yml); they report on the pull request's head under their usual names.
#
# Environment: GH_TOKEN (contents and pull-requests: write, actions: write), GITHUB_REPOSITORY, as Actions sets them;
# PIN_DRY_RUN=1 says what it would do and changes nothing. Needs git, gh and jq.
# Run by hand: GITHUB_REPOSITORY=<owner>/<repo> PIN_DRY_RUN=1 .github/scripts/games-service-pin.sh
# Tests: .github/scripts/games-service-pin.test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
GS=klaushofrichter/games-service
REPO=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is not set}
BASE=main
FILE=games-service.ref
DRY=${PIN_DRY_RUN:-}

pinned=$(sed 's/#.*//' "$FILE" | tr -d '[:space:]')
tags=$(gh api "repos/$GS/releases?per_page=50" --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name')
tag=$(grep -E '^v[0-9]{4}\.[0-9]{2}\.[0-9]{2}\.[0-9]+$' <<<"$tags" | sort -V | tail -n 1) || true
[ -n "$tag" ] || { echo "::error::games-service has no release vYYYY.MM.DD.N among its latest releases"; exit 1; }
sha=$(gh api "repos/$GS/commits/$tag" --jq .sha)
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::games-service $tag does not name a commit ('$sha')"; exit 1; }
# A release is a production commit; production contains it (identical, or production is ahead).
on=$(gh api "repos/$GS/compare/$sha...production" --jq .status)
[[ "$on" == identical || "$on" == ahead ]] || { echo "::error::games-service $tag ($sha) is not on its production branch ($on)"; exit 1; }

if [ "$sha" = "$pinned" ]; then echo "games-service.ref is games-service $tag ($sha) already"; exit 0; fi
if [[ "$pinned" =~ ^[0-9a-f]{40}$ ]]; then
  # Only forward: the release must be ahead of the pinned commit.
  rel=$(gh api "repos/$GS/compare/$pinned...$sha" --jq .status)
  [ "$rel" = ahead ] || { echo "games-service.ref ($pinned) is not behind games-service $tag ($sha): $rel; nothing to do"; exit 0; }
fi

branch="ci/games-service-$tag"
owner=${REPO%%/*}
n=$(gh api "repos/$REPO/pulls?state=all&head=$owner:$branch&per_page=100" --jq length)
[ "$n" = 0 ] || { echo "a pull request from $branch exists already; nothing to do"; exit 0; }
# A branch without a pull request is what a run leaves when it ended between the two (the API did not answer): that
# branch is used as it is, and its pull request is opened now (E-021).
pushed=""
if git ls-remote --exit-code origin "refs/heads/$branch" >/dev/null 2>&1; then
  git fetch -q origin "refs/heads/$branch"
  [ "$(git show "FETCH_HEAD:$FILE" | sed 's/#.*//' | tr -d '[:space:]')" = "$sha" ] \
    || { echo "::error::branch $branch exists without a pull request and does not pin $sha"; exit 1; }
  pushed=1
fi

{
  echo "$sha"
  echo "# games-service $tag (its production release). The commit every check tests the games against; a newer release"
  echo "# comes as a pull request from .github/workflows/games-service-pin.yml. GAMES_SERVICE_REF=<ref> overrides it for a run."
} > "$FILE.new"
title="ci: games-service $tag"
body="Moves the games-service pin (\`games-service.ref\`) from \`${pinned}\` to \`$sha\`, games-service's production release [$tag](https://github.com/$GS/releases/tag/$tag) ([changes](https://github.com/$GS/compare/${pinned}...$sha)).

Opened by \`.github/workflows/games-service-pin.yml\`, which never merges. The checks run the full suite against the new games-service, since no earlier run had this setup; merge once they are green, or close this pull request to stay on the old pin (the next release proposes again). Its checks were started by hand on the branch (a pull request opened by the workflow's token starts none); closing and reopening it runs them as a pull request."
if [ -n "$DRY" ]; then
  [ -n "$pushed" ] && echo "$branch is pushed already" || echo "would push $branch with:"; cat "$FILE.new"; rm -f "$FILE.new"
  echo "would open: $title"; echo "$body"
  exit 0
fi
if [ -n "$pushed" ]; then
  rm -f "$FILE.new"
else
  mv "$FILE.new" "$FILE"
  git config user.name "github-actions[bot]"
  git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
  git switch -q -c "$branch"
  git commit -q -m "$title" -m "games-service's production release $tag ($sha), by .github/workflows/games-service-pin.yml." -- "$FILE"
  git push -q origin "$branch"
fi
url=$(gh api "repos/$REPO/pulls" -f title="$title" -f head="$branch" -f base="$BASE" -f body="$body" --jq .html_url)
echo "opened $url"
gh api -X POST "repos/$REPO/actions/workflows/checks.yml/dispatches" -f ref="$branch" >/dev/null \
  || echo "::warning::could not start the checks on $branch; close and reopen $url to run them"
{ echo "### $title"; echo; echo "Opened $url; its checks were started on \`$branch\`."; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
