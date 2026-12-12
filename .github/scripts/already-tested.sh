#!/usr/bin/env bash
# "Don't test the same code twice": the first step of every gated check job in .github/workflows/checks.yml.
#
# Every run records what it tests, as a notice annotation on its check run:
#     Tested: tree=<git tree of the tested commit> setup=<input>=<version>[;...][;VAR=value...]
# The tree covers the code, workflows, lockfiles and pinned tool versions; the setup covers what a run fetches or
# chooses at run time: the external inputs (the games-service commit a game is tested against, a base image's digest,
# another repository's commit), resolved here and handed to the steps that fetch them so the run uses exactly what it
# records, and the workflow variables named in GATE_SETUP_VARS.
#
# On a release PR (GATE_RELEASE=true: a pull_request into production) it looks for runs that already passed on the
# same tree with the same setup: the PR head itself, the main commits with that tree, and the heads of the PRs that
# produced them (squash merges count, since the tree is compared). Only when every gated check (GATE_CHECKS) passed
# there, and the latest run of each on that code passed, does it print "already tested on <sha> with <input>
# <version> (run <link>)" to the job summary and set tested=true; the job then skips its remaining steps. Anything
# else (another tree, another input version, a variable that differs, a setup that was not recorded, a check that
# failed or was cancelled on that code, a required check of branch protection that it does not cover, any API error
# or doubt) leaves tested=false: the full suite runs, and the run records what it tests like any other.
#
# Inputs (environment):
#   GITHUB_TOKEN             contents, checks and pull-requests: read
#   GATE_RELEASE             "true" on release PRs; otherwise the run only records
#   GATE_CHECK               this job's check name (for the summary)
#   GATE_CHECKS              every gated check name (as GitHub shows it, e.g. "e2e (1/4)"), comma separated
#   GATE_RUNS_ANYWAY         required checks without a gate step of their own, comma separated: they run on release
#                            PRs and pass or fail there by themselves (codeql), or only collect gated jobs' results
#   GATE_SETUP_VARS          names of variables that change what a run tests (e.g. CI_DEPTH), space separated
#   GATE_UNPINNED            non-empty: inputs fetched at run time that no run records; never "already tested"
#   GATE_GAMES_SERVICE_URL   games-service's Git URL, for a game repository; its ref is GAMES_SERVICE_REF or
#                            games-service.ref (from "#" on, a comment); output games_service
#   GATE_INPUTS              further external inputs, one per line: "<name> git <url> <ref>" (a commit) or
#                            "<name> docker <image>:<tag>" (Docker Hub; the image index's digest); output <name> with
#                            every character but letters and digits as "_"
#   GATE_HEAD_SHA            the PR head; GATE_MAIN the branch releases come from; GATE_BASE the PR's base
#   GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_API_URL, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY as Actions sets them
# Needs bash, git, curl and jq; without them it cannot decide, so the full suite runs.
# Outputs: tested=true|false, and each input's version (empty when it could not be resolved). Always exits 0.
# Tests: .github/scripts/already-tested.test.sh
set -uo pipefail

OUT=${GITHUB_OUTPUT:-/dev/null}
SUMMARY=${GITHUB_STEP_SUMMARY:-/dev/null}
API=${GITHUB_API_URL:-https://api.github.com}
REPO=${GITHUB_REPOSITORY:-}
CHECK=${GATE_CHECK:-}
CHECKS=${GATE_CHECKS:-}
RUNS_ANYWAY=${GATE_RUNS_ANYWAY:-}
MAIN=${GATE_MAIN:-main}
BASE=${GATE_BASE:-production}
MAX_HEADS=10

reason="" required_from=""
evidence_head="" evidence_run="" evidence_jobs=""

# GET $API/$1 into $api_body; non-zero unless it answers 200 with JSON (the HTTP status is in $api_status).
api_status="" api_body=""
api() {
  local file
  api_body=""
  file=$(mktemp) || { api_status=tmp; return 1; }
  api_status=$(curl -sS -L --max-time 30 -o "$file" -w '%{http_code}' \
    -H "Authorization: Bearer ${GITHUB_TOKEN:-}" -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" "$API/$1" 2>/dev/null) || api_status="${api_status:-000} (curl failed)"
  if [ "$api_status" != 200 ] || ! jq -e . "$file" >/dev/null 2>&1; then rm -f "$file"; return 1; fi
  api_body=$(cat "$file")
  rm -f "$file"
}

urlencode() { jq -rn --arg s "$1" '$s|@uri'; }
has_word() { case " $2 " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
# in_list <item> <comma-separated list>, ignoring spaces around the commas.
in_list() {
  local item
  while IFS= read -r item; do [ "$item" = "$1" ] && return 0; done < <(split_list "$2")
  return 1
}
split_list() { tr ',' '\n' <<<"$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | grep -v '^$'; }

# The commit a Git ref ($2: branch, tag or commit) of repository $1 names right now.
resolve_git() {
  local url=$1 ref=$2 lines sha
  [ -n "$ref" ] && [ -n "$url" ] || return 1
  if [[ "$ref" =~ ^[0-9a-f]{40}$ ]]; then echo "$ref"; return 0; fi
  lines=$(git ls-remote "$url" "refs/heads/$ref" "refs/tags/$ref" "refs/tags/$ref^{}" 2>/dev/null) || return 1
  # A tag's peeled commit wins over the tag object; a branch and a tag of the same name are a doubt.
  sha=$(awk -v r="$ref" '$2=="refs/tags/"r"^{}"{print $1}' <<<"$lines")
  [ -n "$sha" ] || sha=$(awk -v r="$ref" '$2=="refs/tags/"r{print $1}' <<<"$lines")
  if awk -v r="$ref" '$2=="refs/heads/"r{f=1} END{exit !f}' <<<"$lines"; then
    [ -z "$sha" ] || return 1
    sha=$(awk -v r="$ref" '$2=="refs/heads/"r{print $1}' <<<"$lines")
  fi
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
  echo "$sha"
}

# The digest of a Docker Hub image index ($1: name:tag) right now (a HEAD request: no pull, no rate limit).
resolve_docker() {
  local image=${1%:*} tag=${1##*:} token headers digest
  [ "$image" != "$1" ] && [ -n "$tag" ] || return 1
  case "$image" in */*) ;; *) image="library/$image" ;; esac
  token=$(curl -fsS --max-time 30 "https://auth.docker.io/token?service=registry.docker.io&scope=repository:$image:pull" | jq -er .token) || return 1
  headers=$(mktemp) || return 1
  curl -fsS --max-time 30 -I -o /dev/null -D "$headers" -H "Authorization: Bearer $token" \
    -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json" \
    "https://registry-1.docker.io/v2/$image/manifests/$tag" || { rm -f "$headers"; return 1; }
  digest=$(tr -d '\r' < "$headers" | awk 'tolower($1) == "docker-content-digest:" {print $2}')
  rm -f "$headers"
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  echo "$digest"
}

# Resolves every input into $inputs ("name version" lines; version "unresolved" when it could not be resolved).
resolve_inputs() {
  local name kind a b v
  inputs=""
  if [ -n "${GATE_GAMES_SERVICE_URL:-}" ]; then
    v=$(resolve_git "$GATE_GAMES_SERVICE_URL" "${GAMES_SERVICE_REF:-$(sed 's/#.*//' games-service.ref 2>/dev/null | tr -d '[:space:]')}") || v=unresolved
    inputs="games-service $v"$'\n'
  fi
  while read -r name kind a b; do
    [ -n "$name" ] || continue
    case "$kind" in
      git) v=$(resolve_git "$a" "$b") || v=unresolved ;;
      docker) v=$(resolve_docker "$a") || v=unresolved ;;
      *) v=unresolved ;;
    esac
    inputs="$inputs$name $v"$'\n'
  done <<<"${GATE_INPUTS:-}"
}

# The latest decisive run of check $2 on commit $1, in $verdict: "pass <job url>", "fail <job url>" or "none"; non-zero
# on API errors.
# Runs that skipped as "already tested" or record another tree or setup say nothing about this code and are passed
# over, and so are runs that recorded nothing and were cancelled or skipped (e.g. superseded before their first step:
# they tested nothing). A run that recorded nothing and failed is a doubt, so it counts as a failure when it is newer
# than the matching run; a run that recorded this code and setup and was cancelled counts as a failure too.
decide() {
  local sha=$1 name=$2 runs total id conclusion url anns kind
  verdict=none
  api "repos/$REPO/commits/$sha/check-runs?check_name=$(urlencode "$name")&filter=all&per_page=100" || return 1
  runs=$api_body
  total=$(jq -r '.total_count' <<<"$runs") || return 1
  [ "$total" -le 100 ] 2>/dev/null || return 1
  while IFS=$'\t' read -r id conclusion url; do
    [ -n "$id" ] || continue
    api "repos/$REPO/check-runs/$id/annotations?per_page=100" || return 1
    anns=$api_body
    kind=$(jq -r --arg want "$want" '
      if any(.[]; .title == "Already tested") then "skip"
      elif any(.[]; .title == "Tested" and .message == $want) then "match"
      elif any(.[]; .title == "Tested") then "other"
      else "none" end' <<<"$anns") || return 1
    case "$kind" in
      skip | other) continue ;;
      match) if [ "$conclusion" = success ]; then verdict="pass $url"; else verdict="fail $url"; fi; return 0 ;;
      none) case "$conclusion" in success | cancelled | skipped) continue ;; *) verdict="fail $url"; return 0 ;; esac ;;
      *) return 1 ;;
    esac
  done < <(jq -r '.check_runs | map(select(.app.slug == "github-actions" and .status == "completed"))
                  | sort_by(.id) | reverse | .[] | [.id, (.conclusion // "none"), .html_url] | @tsv' <<<"$runs")
}

gate() {
  local required r commits candidates c heads h ok jobs first_url n=0 name v
  if [ -n "${GATE_UNPINNED:-}" ]; then
    reason="the checks fetch inputs at run time that no run records ($GATE_UNPINNED)"; return 1
  fi
  while read -r name v; do
    [ "$v" != unresolved ] || { reason="$name could not be resolved"; return 1; }
  done <<<"${inputs%$'\n'}"
  [ -n "$CHECKS" ] && [ -n "$REPO" ] && [ -n "${GATE_HEAD_SHA:-}" ] || { reason="the gate is missing its inputs"; return 1; }

  # Every check branch protection requires must be gated here or run on the release PR anyway.
  if api "repos/$REPO/branches/$BASE"; then
    required=$(jq -r '(.protection.required_status_checks.contexts // [])[]' <<<"$api_body") || { reason="unreadable branch protection"; return 1; }
    while IFS= read -r r; do
      [ -n "$r" ] || continue
      in_list "$r" "$CHECKS" || in_list "$r" "$RUNS_ANYWAY" || { reason="required check '$r' is not covered by the gate"; return 1; }
    done <<<"$required"
    required_from="branch protection on $BASE requires: $(paste -sd, - <<<"$required")"
  elif [ "$api_status" != 403 ] && [ "$api_status" != 404 ]; then
    reason="the API did not answer for branch $BASE (HTTP $api_status)"; return 1
  else
    required_from="branch protection on $BASE is not readable here (HTTP $api_status): the workflow's list"
  fi
  echo "Required checks: $required_from; gated: $CHECKS; never skipped: ${RUNS_ANYWAY:-none}"

  api "repos/$REPO/commits?sha=$(urlencode "$MAIN")&per_page=30" || { reason="the API did not answer for $MAIN's commits (HTTP $api_status)"; return 1; }
  commits=$api_body
  candidates="$GATE_HEAD_SHA $(jq -r --arg t "$tree" '.[] | select(.commit.tree.sha == $t) | .sha' <<<"$commits")" || { reason="unreadable commit list"; return 1; }
  heads=""
  for c in $candidates; do
    has_word "$c" "$heads" || heads="$heads $c"
    api "repos/$REPO/commits/$c/pulls?per_page=100" || { reason="the API did not answer for the PRs of $c (HTTP $api_status)"; return 1; }
    for h in $(jq -r '.[].head.sha' <<<"$api_body"); do has_word "$h" "$heads" || heads="$heads $h"; done
  done

  for h in $heads; do
    n=$((n + 1)); [ "$n" -le "$MAX_HEADS" ] || break
    ok=1 jobs="" first_url=""
    while IFS= read -r c; do
      decide "$h" "$c" || { reason="the API did not answer for the runs of $c on $h (HTTP $api_status)"; return 1; }
      case "$verdict" in
        fail\ *) reason="$c failed or was cancelled on the same code and setup at $h (${verdict#fail })"; return 1 ;;
        pass\ *) jobs="$jobs- \`$c\`: ${verdict#pass }"$'\n'; [ -n "$first_url" ] || first_url=${verdict#pass } ;;
        *) ok=0 ;;
      esac
    done < <(split_list "$CHECKS")
    if [ "$ok" = 1 ] && [ -z "$evidence_head" ]; then
      evidence_head=$h evidence_jobs=$jobs evidence_run=${first_url%%/job/*}
    fi
  done
  [ -n "$evidence_head" ] && return 0
  reason="no run passed every gated check ($CHECKS) on tree $tree with setup $setup"
  return 1
}

main() {
  local head name v with=""
  tree=$(git rev-parse 'HEAD^{tree}' 2>/dev/null) || tree=""
  head=$(git rev-parse HEAD 2>/dev/null) || head=""
  resolve_inputs
  setup=""
  while read -r name v; do
    [ -n "$name" ] || continue
    if [ "$v" = unresolved ]; then echo "$(tr -c 'A-Za-z0-9\n' _ <<<"$name")=" >> "$OUT"; else echo "$(tr -c 'A-Za-z0-9\n' _ <<<"$name")=$v" >> "$OUT"; fi
    setup="$setup;$name=$v"
    with="$with, $name $v"
  done <<<"$inputs"
  for v in ${GATE_SETUP_VARS:-}; do setup="$setup;$v=${!v:-}"; done
  setup=${setup#;}
  setup=${setup:-none}
  setup=${setup//[%$'\r\n']/}
  with=${with#, }
  want="tree=$tree setup=$setup"

  if [ "${GATE_RELEASE:-false}" = true ]; then
    if [ -z "$tree" ] || { [ -n "${GITHUB_SHA:-}" ] && [ "$head" != "$GITHUB_SHA" ]; }; then
      reason="the checkout is not the commit under test"
    elif gate; then
      local line="already tested on $evidence_head${with:+ with $with} (run $evidence_run)"
      echo "::notice title=Already tested::$line"
      {
        echo "### ${CHECK:-This check}: $line"
        echo
        echo "The same code (tree \`$tree\`) with the same setup (\`$setup\`) passed every gated check there:"
        echo
        printf '%s' "$evidence_jobs"
        echo
        echo "Gated: $CHECKS; always run on release PRs: ${RUNS_ANYWAY:-none}; ${required_from:-}."
        echo
        echo "The remaining steps of this job were skipped (\`.github/scripts/already-tested.sh\`)."
      } >> "$SUMMARY"
      echo "tested=true" >> "$OUT"
      return 0
    fi
    echo "::notice title=Full suite::$reason"
    echo "Full suite: $reason" >> "$SUMMARY"
  fi
  echo "::notice title=Tested::$want"
  echo "tested=false" >> "$OUT"
}

main || echo "tested=false" >> "$OUT"
exit 0
